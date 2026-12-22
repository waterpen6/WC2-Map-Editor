import type { Point, Rect } from "@wc2/domain";
import { t } from "@wc2/i18n";
import type { PaintIconRenderInstance } from "@wc2/render-primitives";

export interface PaintIconBatchTransform {
  scale: number;
  offsetX: number;
  offsetY: number;
  visible: Rect;
}

export interface PaintIconViewport {
  width: number;
  height: number;
  pixelRatio: number;
  zoom: number;
  pan: Point;
  mapWidth: number;
  mapHeight: number;
}

interface PaintIconBatch {
  id: string;
  texture: WebGLTexture | null;
  buffer: WebGLBuffer | null;
  raster: WebGLTexture;
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
  rasterScale: number;
  transform: PaintIconBatchTransform;
  opacity: number;
  floatCount: number;
}

const FLOATS_PER_VERTEX = 4;
const VERTICES_PER_INSTANCE = 6;
const FLOATS_PER_INSTANCE = FLOATS_PER_VERTEX * VERTICES_PER_INSTANCE;
const PREVIEW_PIXEL_BUDGET = 8 * 1024 * 1024;

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
in vec2 a_uv;
uniform vec2 u_origin;
uniform float u_scale;
uniform vec2 u_extent;
uniform vec2 u_viewport;
out vec2 v_uv;
out vec2 v_screen;

void main() {
  vec2 screen = u_origin + a_position * u_extent * u_scale;
  vec2 clip = vec2(
    screen.x / u_viewport.x * 2.0 - 1.0,
    1.0 - screen.y / u_viewport.y * 2.0
  );
  gl_Position = vec4(clip, 0.0, 1.0);
  v_uv = a_uv;
  v_screen = screen;
}`;

const FRAGMENT_SHADER = `#version 300 es
precision mediump float;
uniform sampler2D u_texture;
uniform float u_opacity;
uniform float u_premultiplied;
uniform vec4 u_clip_rect;
in vec2 v_uv;
in vec2 v_screen;
out vec4 out_color;

void main() {
  if (
    v_screen.x < u_clip_rect.x || v_screen.y < u_clip_rect.y
    || v_screen.x > u_clip_rect.z || v_screen.y > u_clip_rect.w
  ) discard;
  vec4 color = texture(u_texture, v_uv);
  float alpha = color.a * u_opacity;
  out_color = vec4(color.rgb * mix(alpha, u_opacity, u_premultiplied), alpha);
}`;

export class PaintIconWebglCompositor {
  private readonly gl: WebGL2RenderingContext;
  private readonly program: WebGLProgram;
  private readonly positionLocation: number;
  private readonly uvLocation: number;
  private readonly originLocation: WebGLUniformLocation;
  private readonly scaleLocation: WebGLUniformLocation;
  private readonly viewportLocation: WebGLUniformLocation;
  private readonly opacityLocation: WebGLUniformLocation;
  private readonly clipRectLocation: WebGLUniformLocation;
  private readonly textureLocation: WebGLUniformLocation;
  private readonly extentLocation: WebGLUniformLocation;
  private readonly premultipliedLocation: WebGLUniformLocation;
  private readonly quad: WebGLBuffer;
  private readonly batches = new Map<string, PaintIconBatch>();

  static create(canvas: HTMLCanvasElement): PaintIconWebglCompositor | null {
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      desynchronized: true,
      premultipliedAlpha: true,
      preserveDrawingBuffer: true,
      stencil: true
    });
    if (!gl) return null;
    try {
      return new PaintIconWebglCompositor(gl);
    } catch {
      return null;
    }
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.program = createProgram(gl, VERTEX_SHADER, FRAGMENT_SHADER);
    this.positionLocation = gl.getAttribLocation(this.program, "a_position");
    this.uvLocation = gl.getAttribLocation(this.program, "a_uv");
    const originLocation = gl.getUniformLocation(this.program, "u_origin");
    const scaleLocation = gl.getUniformLocation(this.program, "u_scale");
    const viewportLocation = gl.getUniformLocation(this.program, "u_viewport");
    const opacityLocation = gl.getUniformLocation(this.program, "u_opacity");
    const clipRectLocation = gl.getUniformLocation(this.program, "u_clip_rect");
    const textureLocation = gl.getUniformLocation(this.program, "u_texture");
    if (
      this.positionLocation < 0 || this.uvLocation < 0
      || !originLocation || !scaleLocation || !viewportLocation
      || !opacityLocation || !clipRectLocation || !textureLocation
    ) throw new Error(t("error.paintShaderInterface"));
    this.originLocation = originLocation;
    this.scaleLocation = scaleLocation;
    this.viewportLocation = viewportLocation;
    this.opacityLocation = opacityLocation;
    this.clipRectLocation = clipRectLocation;
    this.textureLocation = textureLocation;
    const extent = gl.getUniformLocation(this.program, "u_extent");
    const premultiplied = gl.getUniformLocation(this.program, "u_premultiplied");
    const quad = gl.createBuffer();
    if (!extent || !premultiplied || !quad) throw new Error(t("error.paintPreviewSurface"));
    this.extentLocation = extent; this.premultipliedLocation = premultiplied; this.quad = quad;
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 0, 1, 1, 0, 1, 1, 0, 1, 0, 0,
      0, 1, 0, 0, 1, 0, 1, 1, 1, 1, 1, 0]), gl.STATIC_DRAW);
  }

  resetBatch(
    id: string,
    source: CanvasImageSource,
    transform: PaintIconBatchTransform,
    opacity: number
  ): boolean {
    this.removeBatch(id);
    if (typeof SVGImageElement !== "undefined" && source instanceof SVGImageElement) return false;
    const textureSource = source as TexImageSource;
    const gl = this.gl;
    const texture = gl.createTexture();
    const buffer = gl.createBuffer();
    const raster = gl.createTexture();
    const framebuffer = gl.createFramebuffer();
    if (!texture || !buffer || !raster || !framebuffer) {
      if (texture) gl.deleteTexture(texture);
      if (buffer) gl.deleteBuffer(buffer);
      if (raster) gl.deleteTexture(raster);
      if (framebuffer) gl.deleteFramebuffer(framebuffer);
      return false;
    }
    try {
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, textureSource);
      const fullWidth = Math.max(1, Math.ceil(transform.visible.width * transform.scale));
      const fullHeight = Math.max(1, Math.ceil(transform.visible.height * transform.scale));
      const rasterScale = Math.min(1, Math.sqrt(PREVIEW_PIXEL_BUDGET / 2 / (fullWidth * fullHeight)));
      const width = Math.max(1, Math.floor(fullWidth * rasterScale));
      const height = Math.max(1, Math.floor(fullHeight * rasterScale));
      this.fitPreviewBudget(width * height);
      gl.bindTexture(gl.TEXTURE_2D, raster);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, raster, 0);
      gl.viewport(0, 0, width, height);
      gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
      this.batches.set(id, {
        id,
        texture,
        buffer,
        raster, framebuffer, width, height, rasterScale,
        transform: { ...transform },
        opacity: Math.max(0, Math.min(1, opacity)),
        floatCount: 0
      });
      return true;
    } catch {
      gl.deleteTexture(texture);
      gl.deleteBuffer(buffer);
      gl.deleteTexture(raster);
      gl.deleteFramebuffer(framebuffer);
      return false;
    } finally { gl.bindFramebuffer(gl.FRAMEBUFFER, null); }
  }

  appendInstances(id: string, instances: readonly PaintIconRenderInstance[]): boolean {
    const batch = this.batches.get(id);
    if (!batch || !batch.texture || !batch.buffer || instances.length === 0) return Boolean(batch);
    const appended = encodeInstances(instances);
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, batch.framebuffer);
    gl.disable(gl.STENCIL_TEST);
    gl.viewport(0, 0, batch.width, batch.height);
    gl.useProgram(this.program);
    gl.enable(gl.BLEND); gl.blendEquation(gl.FUNC_ADD); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, batch.texture);
    gl.uniform1i(this.textureLocation, 0);
    gl.uniform2f(this.viewportLocation, batch.width, batch.height);
    gl.uniform2f(this.originLocation, 0, 0); gl.uniform1f(this.scaleLocation, batch.rasterScale);
    gl.uniform2f(this.extentLocation, 1, 1); gl.uniform1f(this.premultipliedLocation, 0);
    gl.uniform1f(this.opacityLocation, batch.opacity);
    gl.uniform4f(this.clipRectLocation, 0, 0, batch.width, batch.height);
    gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
    gl.bufferData(gl.ARRAY_BUFFER, appended, gl.STREAM_DRAW);
    this.bindVertices();
    gl.drawArrays(gl.TRIANGLES, 0, appended.length / FLOATS_PER_VERTEX);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    batch.floatCount += appended.length;
    return true;
  }

  hasBatch(id: string): boolean {
    return this.batches.has(id);
  }

  sealBatch(id: string): void {
    const batch = this.batches.get(id);
    if (!batch) return;
    this.gl.deleteTexture(batch.texture); this.gl.deleteBuffer(batch.buffer);
    batch.texture = null; batch.buffer = null;
  }

  removeBatch(id: string): void {
    const batch = this.batches.get(id);
    if (!batch) return;
    this.gl.deleteTexture(batch.texture);
    this.gl.deleteBuffer(batch.buffer);
    this.gl.deleteTexture(batch.raster);
    this.gl.deleteFramebuffer(batch.framebuffer);
    this.batches.delete(id);
  }

  removeBatches(ids: Iterable<string>): void {
    for (const id of ids) this.removeBatch(id);
  }

  render(canvas: HTMLCanvasElement, viewport: PaintIconViewport,
    presentation?: { coverage: readonly Rect[]; committed: ReadonlySet<string> }): boolean {
    const width = Math.max(1, Math.round(viewport.width * viewport.pixelRatio));
    const height = Math.max(1, Math.round(viewport.height * viewport.pixelRatio));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    const gl = this.gl;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, width, height);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (this.batches.size === 0) return false;
    const clipLeft = Math.max(0, viewport.pan.x);
    const clipTop = Math.max(0, viewport.pan.y);
    const clipRight = Math.min(viewport.width, viewport.pan.x + viewport.mapWidth * viewport.zoom);
    const clipBottom = Math.min(viewport.height, viewport.pan.y + viewport.mapHeight * viewport.zoom);
    if (clipRight <= clipLeft || clipBottom <= clipTop) return false;
    gl.useProgram(this.program);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1i(this.textureLocation, 0);
    gl.uniform2f(this.viewportLocation, viewport.width, viewport.height);
    gl.uniform4f(this.clipRectLocation, clipLeft, clipTop, clipRight, clipBottom);
    gl.uniform1f(this.premultipliedLocation, 1);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    this.bindVertices();
    const masked = Boolean(presentation?.coverage.length && presentation.committed.size);
    if (masked) {
      gl.stencilMask(0xff); gl.clearStencil(0); gl.clear(gl.STENCIL_BUFFER_BIT);
      gl.enable(gl.STENCIL_TEST); gl.stencilFunc(gl.ALWAYS, 1, 0xff); gl.stencilOp(gl.KEEP, gl.KEEP, gl.REPLACE);
      gl.colorMask(false, false, false, false);
      gl.bindTexture(gl.TEXTURE_2D, this.batches.values().next().value!.raster);
      gl.uniform1f(this.opacityLocation, 1); gl.uniform1f(this.scaleLocation, 1);
      for (const rect of presentation!.coverage) {
        gl.uniform2f(this.originLocation, viewport.pan.x + rect.x * viewport.zoom, viewport.pan.y + rect.y * viewport.zoom);
        gl.uniform2f(this.extentLocation, rect.width * viewport.zoom, rect.height * viewport.zoom);
        gl.drawArrays(gl.TRIANGLES, 0, 6);
      }
      gl.colorMask(true, true, true, true); gl.stencilMask(0);
      gl.stencilOp(gl.KEEP, gl.KEEP, gl.KEEP); gl.stencilFunc(gl.EQUAL, 0, 0xff);
    }
    let rendered = false;
    for (const batch of this.batches.values()) {
      if (batch.floatCount === 0 || batch.transform.scale <= 0 || batch.opacity <= 0) continue;
      const scale = viewport.zoom / (batch.transform.scale * batch.rasterScale);
      if (masked && presentation!.committed.has(batch.id)) gl.enable(gl.STENCIL_TEST);
      else gl.disable(gl.STENCIL_TEST);
      gl.bindTexture(gl.TEXTURE_2D, batch.raster);
      gl.uniform2f(this.extentLocation, batch.width, batch.height);
      gl.uniform2f(
        this.originLocation,
        viewport.pan.x - batch.transform.offsetX * batch.rasterScale * scale,
        viewport.pan.y - batch.transform.offsetY * batch.rasterScale * scale
      );
      gl.uniform1f(this.scaleLocation, scale);
      gl.uniform1f(this.opacityLocation, 1);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      rendered = true;
    }
    gl.disable(gl.STENCIL_TEST); gl.stencilMask(0xff);
    return rendered;
  }

  get retainedBytes(): number {
    let bytes = 0;
    for (const batch of this.batches.values()) bytes += batch.width * batch.height * 4;
    return bytes;
  }

  private bindVertices(): void {
    const gl = this.gl;
    gl.enableVertexAttribArray(this.positionLocation); gl.enableVertexAttribArray(this.uvLocation);
    gl.vertexAttribPointer(this.positionLocation, 2, gl.FLOAT, false, 16, 0);
    gl.vertexAttribPointer(this.uvLocation, 2, gl.FLOAT, false, 16, 8);
  }

  private fitPreviewBudget(incomingPixels: number): void {
    while (this.retainedBytes / 4 + incomingPixels > PREVIEW_PIXEL_BUDGET) {
      const batch = [...this.batches.values()].filter((entry) => entry.width > 1 || entry.height > 1)
        .sort((a, b) => b.width * b.height - a.width * a.height)[0];
      if (!batch) break;
      const gl = this.gl, width = Math.max(1, Math.floor(batch.width / 2)), height = Math.max(1, Math.floor(batch.height / 2));
      const texture = gl.createTexture();
      if (!texture) throw new Error(t("error.paintPreviewCompact"));
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, batch.framebuffer);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      gl.viewport(0, 0, width, height); gl.disable(gl.BLEND); gl.disable(gl.STENCIL_TEST);
      gl.useProgram(this.program); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, batch.raster);
      gl.uniform1i(this.textureLocation, 0); gl.uniform1f(this.opacityLocation, 1); gl.uniform1f(this.premultipliedLocation, 1);
      gl.uniform2f(this.viewportLocation, width, height); gl.uniform2f(this.originLocation, 0, 0);
      gl.uniform2f(this.extentLocation, width, height); gl.uniform1f(this.scaleLocation, 1);
      gl.uniform4f(this.clipRectLocation, 0, 0, width, height);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.quad); this.bindVertices(); gl.drawArrays(gl.TRIANGLES, 0, 6);
      gl.deleteTexture(batch.raster); batch.raster = texture; batch.width = width; batch.height = height; batch.rasterScale *= 0.5;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
  }

  clear(): void {
    for (const id of [...this.batches.keys()]) this.removeBatch(id);
  }

  dispose(): void {
    this.clear();
    this.gl.deleteProgram(this.program);
    this.gl.deleteBuffer(this.quad);
  }
}

function encodeInstances(instances: readonly PaintIconRenderInstance[]): Float32Array {
  const values = new Float32Array(instances.length * FLOATS_PER_INSTANCE);
  let offset = 0;
  for (const instance of instances) {
    const cosine = Math.cos(instance.angle);
    const sine = Math.sin(instance.angle);
    const halfWidth = instance.width / 2;
    const halfHeight = instance.height / 2;
    const corners = [
      [-halfWidth, -halfHeight, 0, 0],
      [halfWidth, -halfHeight, 1, 0],
      [-halfWidth, halfHeight, 0, 1],
      [-halfWidth, halfHeight, 0, 1],
      [halfWidth, -halfHeight, 1, 0],
      [halfWidth, halfHeight, 1, 1]
    ] as const;
    for (const [x, y, u, v] of corners) {
      values[offset++] = instance.x + x * cosine - y * sine;
      values[offset++] = instance.y + x * sine + y * cosine;
      values[offset++] = u;
      values[offset++] = v;
    }
  }
  return values;
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error(t("error.paintProgram"));
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? t("error.paintShaderLink");
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return program;
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(t("error.paintShader"));
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const message = gl.getShaderInfoLog(shader) ?? t("error.paintShaderCompile");
    gl.deleteShader(shader);
    throw new Error(message);
  }
  return shader;
}
