import { GRID_PRESETS, type GridSize } from '../types/simulation';

/**
 * WebGL2 boot contract for Aervexel.
 *
 * Non-negotiable invariants enforced here:
 *  - A real WebGL2 context, not WebGL1 and never WebGPU.
 *  - EXT_color_buffer_float present before any RGBA32F target is allocated.
 *  - 4 color attachments + 4 draw buffers (Tex0, Tex1, Tex2, ForceTex).
 *  - A 4-attachment RGBA32F framebuffer is asserted FRAMEBUFFER_COMPLETE.
 *  - Every RGBA32F texture uses NEAREST min/mag filtering. LINEAR on float
 *    textures silently renders black without OES_texture_float_linear.
 *
 * EXT_float_blend is detected for diagnostics only and is never relied upon.
 */

export const REQUIRED_MRT_ATTACHMENTS = 4;

export interface GlCapabilities {
  readonly vendor: string;
  readonly renderer: string;
  readonly glVersion: string;
  readonly glslVersion: string;
  readonly maxTextureSize: number;
  readonly maxDrawBuffers: number;
  readonly maxColorAttachments: number;
  readonly maxViewportDims: readonly [number, number];
  readonly supportsColorBufferFloat: boolean;
  readonly supportsFloatLinear: boolean;
  readonly supportsFloatBlend: boolean;
}

export type FloatReadbackState = 'ok' | 'unsupported' | 'error';

export interface GlProbe {
  readonly grid: GridSize;
  readonly attachmentCount: number;
  readonly framebufferComplete: boolean;
  readonly framebufferStatusCode: number;
  readonly framebufferStatusText: string;
  readonly floatReadback: FloatReadbackState;
  readonly readbackSample: readonly [number, number, number, number] | null;
}

export type GlBootResult =
  | {
      readonly ok: true;
      readonly canvas: HTMLCanvasElement;
      readonly gl: WebGL2RenderingContext;
      readonly caps: GlCapabilities;
      readonly probe: GlProbe;
    }
  | {
      readonly ok: false;
      readonly failures: readonly string[];
      readonly caps: GlCapabilities | null;
      readonly probe: GlProbe | null;
    };

export interface GlBootOptions {
  readonly grid?: GridSize;
  readonly canvas?: HTMLCanvasElement;
}

export interface FramebufferBundle {
  readonly framebuffer: WebGLFramebuffer;
  readonly status: number;
  readonly complete: boolean;
}

const CONTEXT_ATTRIBUTES: WebGLContextAttributes = {
  alpha: false,
  depth: false,
  stencil: false,
  antialias: false,
  premultipliedAlpha: false,
  preserveDrawingBuffer: false,
  powerPreference: 'high-performance',
  desynchronized: false,
  failIfMajorPerformanceCaveat: false,
};

interface DebugRendererInfo {
  readonly UNMASKED_VENDOR_WEBGL: number;
  readonly UNMASKED_RENDERER_WEBGL: number;
}

export function bootGlContext(options: GlBootOptions = {}): GlBootResult {
  const grid = options.grid ?? GRID_PRESETS.standard;
  const canvas = options.canvas ?? document.createElement('canvas');
  canvas.width = grid.width;
  canvas.height = grid.height;

  const gl = canvas.getContext('webgl2', CONTEXT_ATTRIBUTES);
  if (!gl) {
    return {
      ok: false,
      failures: [
        'WebGL2 context creation failed. Aervexel needs a current Chrome, Edge, Firefox, or Safari build with hardware acceleration enabled.',
      ],
      caps: null,
      probe: null,
    };
  }

  const caps = readCapabilities(gl);
  const failures: string[] = [];

  if (!caps.supportsColorBufferFloat) {
    failures.push(
      'EXT_color_buffer_float is unavailable; RGBA32F render targets cannot be created on this device.',
    );
  }
  if (caps.maxColorAttachments < REQUIRED_MRT_ATTACHMENTS) {
    failures.push(
      `MAX_COLOR_ATTACHMENTS is ${caps.maxColorAttachments}; the solver needs ${REQUIRED_MRT_ATTACHMENTS}.`,
    );
  }
  if (caps.maxDrawBuffers < REQUIRED_MRT_ATTACHMENTS) {
    failures.push(
      `MAX_DRAW_BUFFERS is ${caps.maxDrawBuffers}; the solver needs ${REQUIRED_MRT_ATTACHMENTS}.`,
    );
  }
  if (grid.width > caps.maxTextureSize || grid.height > caps.maxTextureSize) {
    failures.push(
      `Grid ${grid.width}×${grid.height} exceeds MAX_TEXTURE_SIZE ${caps.maxTextureSize}.`,
    );
  }

  const probe = probeFloatMrt(gl, grid);
  if (!probe.framebufferComplete) {
    failures.push(
      `The 4-attachment RGBA32F framebuffer is not complete (${probe.framebufferStatusText}); floating-point rendering is not usable.`,
    );
  }

  if (failures.length > 0) {
    return { ok: false, failures, caps, probe };
  }

  return { ok: true, canvas, gl, caps, probe };
}

export function readCapabilities(gl: WebGL2RenderingContext): GlCapabilities {
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info') as DebugRendererInfo | null;
  const vendor = debugInfo
    ? String(gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL))
    : String(gl.getParameter(gl.VENDOR));
  const renderer = debugInfo
    ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL))
    : String(gl.getParameter(gl.RENDERER));
  const viewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;

  return {
    vendor,
    renderer,
    glVersion: String(gl.getParameter(gl.VERSION)),
    glslVersion: String(gl.getParameter(gl.SHADING_LANGUAGE_VERSION)),
    maxTextureSize: Number(gl.getParameter(gl.MAX_TEXTURE_SIZE)),
    maxDrawBuffers: Number(gl.getParameter(gl.MAX_DRAW_BUFFERS)),
    maxColorAttachments: Number(gl.getParameter(gl.MAX_COLOR_ATTACHMENTS)),
    maxViewportDims: [viewportDims[0], viewportDims[1]],
    supportsColorBufferFloat: gl.getExtension('EXT_color_buffer_float') !== null,
    supportsFloatLinear: gl.getExtension('OES_texture_float_linear') !== null,
    supportsFloatBlend: gl.getExtension('EXT_float_blend') !== null,
  };
}

/**
 * Builds a throwaway 4-attachment RGBA32F framebuffer, asserts completeness,
 * and performs a 1-pixel float clear/readback diagnostic. Resources are always
 * deleted before returning.
 */
export function probeFloatMrt(gl: WebGL2RenderingContext, grid: GridSize): GlProbe {
  const textures: WebGLTexture[] = [];
  let framebuffer: WebGLFramebuffer | null = null;
  let status = 0;
  let complete = false;
  let statusText = 'probe did not run';
  let floatReadback: FloatReadbackState = 'unsupported';
  let readbackSample: [number, number, number, number] | null = null;

  try {
    for (let index = 0; index < REQUIRED_MRT_ATTACHMENTS; index += 1) {
      textures.push(createFloatTexture(gl, grid.width, grid.height));
    }

    const bundle = createFramebuffer(gl, textures, grid.width, grid.height);
    framebuffer = bundle.framebuffer;
    status = bundle.status;
    complete = bundle.complete;
    statusText = complete
      ? 'FRAMEBUFFER_COMPLETE'
      : `INCOMPLETE (0x${status.toString(16).toUpperCase()})`;

    if (complete) {
      gl.clearBufferfv(gl.COLOR, 0, [0.25, 0.5, 0.75, 1.0]);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);

      const readType = Number(gl.getParameter(gl.IMPLEMENTATION_COLOR_READ_TYPE));
      if (readType === gl.FLOAT) {
        const sample = new Float32Array(4);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.FLOAT, sample);
        if (gl.getError() !== gl.NO_ERROR) {
          floatReadback = 'error';
        } else {
          floatReadback = 'ok';
          readbackSample = [sample[0], sample[1], sample[2], sample[3]];
        }
      }
    }
  } catch (error) {
    statusText = error instanceof Error ? error.message : String(error);
  } finally {
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    for (const texture of textures) {
      gl.deleteTexture(texture);
    }
    if (framebuffer) {
      gl.deleteFramebuffer(framebuffer);
    }
  }

  return {
    grid,
    attachmentCount: textures.length,
    framebufferComplete: complete,
    framebufferStatusCode: status,
    framebufferStatusText: statusText,
    floatReadback,
    readbackSample,
  };
}

/**
 * RGBA32F texture with NEAREST filtering on both axes.
 * Never change these filters: RGBA32F is incomplete for sampling with LINEAR
 * unless OES_texture_float_linear is present, and unbound float filtering
 * commonly produces silent black output.
 */
export function createFloatTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('gl.createTexture() returned null while allocating an RGBA32F texture');
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA32F,
    width,
    height,
    0,
    gl.RGBA,
    gl.FLOAT,
    null,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);

  return texture;
}

/**
 * RGBA8 texture used for MaskTex (R=currSolid, G=prevSolid, B=safeZone,
 * A=pinnedA) and other byte textures. NEAREST keeps mask edges cell-exact.
 */
export function createMaskTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('gl.createTexture() returned null while allocating an RGBA8 texture');
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);

  return texture;
}

/**
 * RGBA8 display-only mask with LINEAR filtering. R = smoothed solid coverage,
 * A = smoothed Baseline A coverage. The physics mask stays NEAREST/binary; this
 * copy only exists so native-resolution compositing can draw a continuous
 * silhouette contour instead of the lattice's stair steps.
 */
export function createDisplayMaskTexture(
  gl: WebGL2RenderingContext,
  width: number,
  height: number,
): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) {
    throw new Error('gl.createTexture() returned null while allocating the display mask texture');
  }

  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    width,
    height,
    0,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    null,
  );
  gl.bindTexture(gl.TEXTURE_2D, null);

  return texture;
}

/**
 * Binds a fresh framebuffer and wires every texture as COLOR_ATTACHMENT0..N.
 * Returns the completeness status so callers can assert it explicitly.
 */
export function createFramebuffer(
  gl: WebGL2RenderingContext,
  attachments: readonly WebGLTexture[],
  width: number,
  height: number,
): FramebufferBundle {
  const framebuffer = gl.createFramebuffer();
  if (!framebuffer) {
    throw new Error('gl.createFramebuffer() returned null');
  }

  gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
  const drawBuffers: number[] = [];

  attachments.forEach((texture, index) => {
    const attachment = gl.COLOR_ATTACHMENT0 + index;
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attachment, gl.TEXTURE_2D, texture, 0);
    drawBuffers.push(attachment);
  });

  gl.drawBuffers(drawBuffers);
  gl.viewport(0, 0, width, height);

  const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);

  return {
    framebuffer,
    status,
    complete: status === gl.FRAMEBUFFER_COMPLETE,
  };
}
