/**
 * Thin WebGL2 program/quad helpers shared by every simulation pass.
 *
 * Shaders are strict GLSL ES 3.00: `#version 300 es` must be the first line of
 * each source file. Compilation failures throw with the driver log and label so
 * a broken shader can never degrade into a silent black canvas.
 */

export interface GlProgram {
  readonly program: WebGLProgram;
  readonly uniforms: Readonly<Record<string, WebGLUniformLocation | null>>;
  readonly label: string;
}

export function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string,
  label: string,
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) {
    throw new Error(`gl.createShader() returned null for ${label}`);
  }
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? '(no compiler log)';
    gl.deleteShader(shader);
    throw new Error(`Shader compile failed for ${label}:\n${log}`);
  }
  return shader;
}

export function createGlProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string,
  label: string,
): GlProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource, `${label}.vert`);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource, `${label}.frag`);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vertex);
    gl.deleteShader(fragment);
    throw new Error(`gl.createProgram() returned null for ${label}`);
  }

  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? '(no linker log)';
    gl.deleteProgram(program);
    throw new Error(`Program link failed for ${label}:\n${log}`);
  }

  const uniforms: Record<string, WebGLUniformLocation | null> = {};
  const count = Number(gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS));
  for (let index = 0; index < count; index += 1) {
    const info = gl.getActiveUniform(program, index);
    if (!info) continue;
    const name = info.name.replace(/\[0\]$/, '');
    uniforms[name] = gl.getUniformLocation(program, name);
  }

  return { program, uniforms, label };
}

export function useProgram(gl: WebGL2RenderingContext, program: GlProgram): void {
  gl.useProgram(program.program);
}

export function uniform(
  program: GlProgram,
  name: string,
): WebGLUniformLocation | null {
  return program.uniforms[name] ?? null;
}

/** Bind a texture unit and sampler uniform in one call. */
export function bindTexture(
  gl: WebGL2RenderingContext,
  program: GlProgram,
  name: string,
  unit: number,
  texture: WebGLTexture,
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(uniform(program, name), unit);
}

/**
 * Empty VAO for the attributeless fullscreen triangle. WebGL2 requires *some*
 * VAO to be bound for drawArrays, even when the shader reads gl_VertexID only.
 */
export function createFullscreenVao(gl: WebGL2RenderingContext): WebGLVertexArrayObject {
  const vao = gl.createVertexArray();
  if (!vao) {
    throw new Error('gl.createVertexArray() returned null for the fullscreen triangle');
  }
  return vao;
}

export function drawFullscreen(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void {
  gl.bindVertexArray(vao);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.bindVertexArray(null);
}
