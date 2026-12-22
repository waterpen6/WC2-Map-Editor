import { createGpuProgram } from "./gpu-boundary-program";
import { BOUNDARY_FIELD_VERTEX_SHADER } from "./gpu-boundary-field-program";

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D u_stroke;
out vec4 outputColor;
void main() {
  outputColor = texelFetch(u_stroke, ivec2(gl_FragCoord.xy), 0);
}
`;

 
export class GpuBoundaryStrokeCompositor {
  private readonly program: WebGLProgram;
  private readonly vertexArray: WebGLVertexArrayObject;
  private readonly sampler: WebGLUniformLocation;
  private texture: WebGLTexture | null = null;
  private framebuffer: WebGLFramebuffer | null = null;
  private width = 0;
  private height = 0;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createGpuProgram(gl, BOUNDARY_FIELD_VERTEX_SHADER, FRAGMENT_SHADER);
    const vertexArray = gl.createVertexArray();
    const sampler = gl.getUniformLocation(this.program, "u_stroke");
    if (!vertexArray || sampler === null) throw new Error("Cannot allocate boundary stroke compositor");
    this.vertexArray = vertexArray;
    this.sampler = sampler;
  }

  get bytes(): number { return this.width * this.height * 4; }

  prepare(width: number, height: number, target: WebGLFramebuffer | null): void {
    if (this.width === width && this.height === height) return;
    const { gl } = this;
    gl.activeTexture(gl.TEXTURE2);
    this.texture ??= gl.createTexture();
    this.framebuffer ??= gl.createFramebuffer();
    if (!this.texture || !this.framebuffer) throw new Error("Cannot allocate boundary stroke surface");
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
    if (this.width !== width || this.height !== height) {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.framebufferTexture2D(gl.DRAW_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, this.texture, 0);
      if (gl.checkFramebufferStatus(gl.DRAW_FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
        throw new Error("Boundary stroke framebuffer is incomplete");
      }
      this.width = width;
      this.height = height;
    }
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
  }

  begin(width: number, height: number, target: WebGLFramebuffer | null): void {
    this.prepare(width, height, target);
    const { gl } = this;
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, this.framebuffer);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    
    
    gl.blendEquation(gl.MAX);
  }

  composite(target: WebGLFramebuffer | null): void {
    const { gl } = this;
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, target);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertexArray);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.sampler, 2);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  release(): void {
    this.gl.deleteTexture(this.texture);
    this.gl.deleteFramebuffer(this.framebuffer);
    this.texture = null;
    this.framebuffer = null;
    this.width = this.height = 0;
  }

  dispose(): void {
    this.release();
    this.gl.deleteVertexArray(this.vertexArray);
    this.gl.deleteProgram(this.program);
  }
}
