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
}

/**
 * Collapses the full-grid ForceTex through up to three 4×4 box-sum passes and
 * reads back the tiny final level. This is the spec's 5 Hz `readPixels`
 * fallback path; PBO + fenceSync can be added later without touching callers.
 */
export class ForceReducer {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: ReturnType<typeof createGlProgram>;
  private readonly vao: WebGLVertexArrayObject;
  private readonly levels: ReductionLevel[] = [];
  private readonly sample: Float32Array;
  private readonly sampleSize: number;

  private constructor(gl: WebGL2RenderingContext, grid: GridSize) {
    this.gl = gl;
    this.program = createGlProgram(gl, fullscreenVert, reduce4x4, 'reduce4x4');
    this.vao = createFullscreenVao(gl);

    let width = grid.width;
    let height = grid.height;
    for (let pass = 0; pass < 3; pass += 1) {
      width = Math.max(1, Math.floor(width / 4));
      height = Math.max(1, Math.floor(height / 4));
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
  }

  static create(gl: WebGL2RenderingContext, grid: GridSize): ForceReducer {
    return new ForceReducer(gl, grid);
  }

  /** Runs all three passes. Leaves the final level bound to its framebuffer. */
  run(forceTexture: WebGLTexture): void {
    const gl = this.gl;
    gl.useProgram(this.program.program);
    gl.bindVertexArray(this.vao);

    let source = forceTexture;
    let sourceWidth = this.levels[0].width * 4;
    let sourceHeight = this.levels[0].height * 4;

    this.levels.forEach((level, index) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, level.framebuffer);
      gl.viewport(0, 0, level.width, level.height);
      bindTexture(gl, this.program, 'uSrc', 0, source);
      gl.uniform2i(uniform(this.program, 'uSrcSize'), sourceWidth, sourceHeight);
      drawFullscreen(gl, this.vao);

      source = level.texture;
      sourceWidth = level.width;
      sourceHeight = level.height;
      if (index === this.levels.length - 1) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, level.framebuffer);
      }
    });

    gl.bindVertexArray(null);
  }

  read(): ForceReadback {
    const gl = this.gl;
    const final = this.levels[this.levels.length - 1];
    gl.bindFramebuffer(gl.FRAMEBUFFER, final.framebuffer);
    gl.readBuffer(gl.COLOR_ATTACHMENT0);
    gl.readPixels(0, 0, final.width, final.height, gl.RGBA, gl.FLOAT, this.sample);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    let fx = 0;
    let fy = 0;
    for (let index = 0; index < this.sampleSize; index += 4) {
      fx += this.sample[index];
      fy += this.sample[index + 1];
    }
    return { fx, fy };
  }

  destroy(): void {
    const gl = this.gl;
    for (const level of this.levels) {
      gl.deleteFramebuffer(level.framebuffer);
      gl.deleteTexture(level.texture);
    }
    this.levels.length = 0;
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program.program);
  }
}
