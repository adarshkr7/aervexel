import type { GridSize } from '../types/simulation';
import { createFloatTexture } from './glContext';
import {
  bindTexture,
  createFullscreenVao,
  createGlProgram,
  drawFullscreen,
  uniform,
} from './glProgram';
import reduce4x4 from './shaders/reduce4x4.frag.glsl?raw';
import fullscreenVert from './shaders/fullscreen.vert.glsl?raw';

interface ReductionLevel {
  readonly texture: WebGLTexture;
  readonly framebuffer: WebGLFramebuffer;
  readonly width: number;
  readonly height: number;
}

export interface ForceReadback {
  readonly fx: number;
  readonly fy: number;
  readonly nuTurbSum: number;
  readonly nuTurbMax: number;
}

export interface ForceSubmitMeta {
  readonly settleSteps: number;
  readonly inletSpeed: number;
  readonly chord: number;
  readonly front: number;
}

export interface AsyncForceSample extends ForceReadback {
  readonly steps: number;
  readonly meta?: ForceSubmitMeta;
}

interface PboSlot {
  readonly buffer: WebGLBuffer;
  fence: WebGLSync | null;
  steps: number;
  seq: number;
  meta?: ForceSubmitMeta;
}

/**
 * Collapses the full-grid ForceTex through three 4×4 box-sum passes into a
 * 6×3 RGBA32F target (288 bytes) and packs it asynchronously via double-buffered
 * PIXEL_PACK_BUFFER + fenceSync (zero pipeline stalls).
 */
export class ForceReducer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: ReturnType<typeof createGlProgram>;
  private readonly vao: WebGLVertexArrayObject;
  private readonly levels: ReductionLevel[] = [];
  private readonly sample: Float32Array;
  private readonly sampleSize: number;
  private readonly slots: [PboSlot, PboSlot] | null;
  private nextSeq = 1;
  private droppedCount = 0;

  private constructor(gl: WebGL2RenderingContext, grid: GridSize) {
    this.gl = gl;
    this.program = createGlProgram(gl, fullscreenVert, reduce4x4, 'reduce4x4');
    this.vao = createFullscreenVao(gl);

    let width = grid.width;
    let height = grid.height;
    for (let pass = 0; pass < 3; pass += 1) {
      width = Math.max(1, Math.ceil(width / 4));
      height = Math.max(1, Math.ceil(height / 4));
      const texture = createFloatTexture(gl, width, height);
      const framebuffer = gl.createFramebuffer();
      if (!framebuffer) {
        throw new Error('gl.createFramebuffer() returned null in ForceReducer');
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(
        gl.FRAMEBUFFER,
        gl.COLOR_ATTACHMENT0,
        gl.TEXTURE_2D,
        texture,
        0,
      );
      gl.drawBuffers([gl.COLOR_ATTACHMENT0]);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        throw new Error(`ForceReducer FBO ${pass} is incomplete at ${width}×${height}`);
      }
      this.levels.push({ texture, framebuffer, width, height });
    }
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    const final = this.levels[this.levels.length - 1];
    this.sampleSize = final.width * final.height * 4;
    this.sample = new Float32Array(this.sampleSize);

    const pboA = gl.createBuffer();
    const pboB = gl.createBuffer();
    if (pboA && pboB) {
      const byteLen = this.sampleSize * 4;
      for (const buf of [pboA, pboB]) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, buf);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, byteLen, gl.STREAM_READ);
      }
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      this.slots = [
        { buffer: pboA, fence: null, steps: 0, seq: 0 },
        { buffer: pboB, fence: null, steps: 0, seq: 0 },
      ];
    } else {
      if (pboA) gl.deleteBuffer(pboA);
      if (pboB) gl.deleteBuffer(pboB);
      this.slots = null;
    }
  }

  static create(gl: WebGL2RenderingContext, grid: GridSize): ForceReducer {
    return new ForceReducer(gl, grid);
  }

  isAsyncPbo(): boolean {
    return this.slots !== null;
  }

  getDroppedCount(): number {
    return this.droppedCount;
  }

  /** Clears any in-flight PBO fences (e.g., on flow flush or grid reset). */
  reset(): void {
    this.droppedCount = 0;
    if (!this.slots) return;
    for (const slot of this.slots) {
      if (slot.fence) {
        this.gl.deleteSync(slot.fence);
        slot.fence = null;
      }
      slot.steps = 0;
      slot.seq = 0;
      slot.meta = undefined;
    }
  }

  /**
   * Runs the 3-pass 4×4 reduction and queues an async PBO DMA + fenceSync.
   * Returns an immediate ForceReadback only when PBOs are unavailable.
   */
  submit(forceTexture: WebGLTexture, stepStamp: number, meta?: ForceSubmitMeta): AsyncForceSample | null {
    const gl = this.gl;
    gl.useProgram(this.program.program);
    gl.bindVertexArray(this.vao);

    let source = forceTexture;
    let sourceWidth = this.levels[0].width * 4;
    let sourceHeight = this.levels[0].height * 4;

    this.levels.forEach((level) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, level.framebuffer);
      gl.viewport(0, 0, level.width, level.height);
      bindTexture(gl, this.program, 'uSrc', 0, source);
      gl.uniform2i(uniform(this.program, 'uSrcSize'), sourceWidth, sourceHeight);
      drawFullscreen(gl, this.vao);

      source = level.texture;
      sourceWidth = level.width;
      sourceHeight = level.height;
    });
    gl.bindVertexArray(null);

    const final = this.levels[this.levels.length - 1];
    if (!this.slots) {
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, final.framebuffer);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.readPixels(0, 0, final.width, final.height, gl.RGBA, gl.FLOAT, this.sample);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
      return { ...this.sumSample(), steps: stepStamp, meta };
    }

    const freeSlot = this.slots.find((slot) => slot.fence === null);
    if (!freeSlot) {
      // Both PBO slots are still in flight on the GPU; track dropped sample.
      this.droppedCount += 1;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      return null;
    }

    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, final.framebuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, freeSlot.buffer);
    gl.readPixels(0, 0, final.width, final.height, gl.RGBA, gl.FLOAT, 0);
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null);

    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    if (!fence) {
      // Sync creation failed; fall back to immediate read.
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, freeSlot.buffer);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.sample);
      gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
      return { ...this.sumSample(), steps: stepStamp, meta };
    }

    freeSlot.fence = fence;
    freeSlot.steps = stepStamp;
    freeSlot.seq = this.nextSeq++;
    freeSlot.meta = meta;
    gl.flush();
    return null;
  }

  /**
   * Non-blocking poll (`timeout = 0`) of the oldest completed PBO readback.
   * Returns null if GPU work is still pending.
   */
  poll(): AsyncForceSample | null {
    if (!this.slots) return null;
    const gl = this.gl;

    // Order pending slots oldest-first so force timestamps remain monotonic.
    const pending = this.slots
      .filter((slot) => slot.fence !== null)
      .sort((a, b) => a.seq - b.seq);

    for (const slot of pending) {
      const fence = slot.fence;
      if (!fence) continue;
      const status = gl.clientWaitSync(fence, 0, 0);
      if (status === gl.ALREADY_SIGNALED || status === gl.CONDITION_SATISFIED) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, slot.buffer);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, this.sample);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(fence);
        slot.fence = null;
        const steps = slot.steps;
        const meta = slot.meta;
        slot.meta = undefined;
        return { ...this.sumSample(), steps, meta };
      }
      // Preserve order: do not overtake an older unready slot.
      break;
    }

    return null;
  }

  private sumSample(): ForceReadback {
    let fx = 0;
    let fy = 0;
    let nuTurbSum = 0;
    let nuTurbMax = 0;
    for (let index = 0; index < this.sampleSize; index += 4) {
      fx += this.sample[index];
      fy += this.sample[index + 1];
      nuTurbSum += this.sample[index + 2];
      if (this.sample[index + 3] > nuTurbMax) {
        nuTurbMax = this.sample[index + 3];
      }
    }
    return { fx, fy, nuTurbSum, nuTurbMax };
  }

  destroy(): void {
    const gl = this.gl;
    this.reset();
    if (this.slots) {
      for (const slot of this.slots) {
        gl.deleteBuffer(slot.buffer);
      }
    }
    for (const level of this.levels) {
      gl.deleteFramebuffer(level.framebuffer);
      gl.deleteTexture(level.texture);
    }
    this.levels.length = 0;
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program.program);
  }
}
