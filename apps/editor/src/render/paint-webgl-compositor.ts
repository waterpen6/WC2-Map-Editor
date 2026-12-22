import type { Point } from "@wc2/domain";
import { t } from "@wc2/i18n";
import type { PaintIconTileBatch, PaintTileContent } from "@/workers/paint-raster-protocol";
import { PAINT_TILE_PIXELS, type PaintTileAddress } from "./paint-tile-layout";

export interface PaintTextureViewport {
  width: number;
  height: number;
  pixelRatio: number;
  zoom: number;
  pan: Point;
  mapWidth: number;
  mapHeight: number;
  interactive?: boolean;
}

interface SharedTexture { texture: WebGLTexture; references: number }
interface IconBatch extends Omit<PaintIconTileBatch, "instances"> {
  buffer: WebGLBuffer;
  count: number;
  source: CanvasImageSource;
  texture: WebGLTexture;
}
export interface PaintGpuTile {
  address: PaintTileAddress;
  texture: WebGLTexture | null;
  batches: IconBatch[];
  bytes: number;
}

const VERTEX = `#version 300 es
layout(location=0) in vec2 a_corner;
uniform vec4 u_rect;
uniform vec2 u_viewport;
out vec2 v_uv;
out vec2 v_screen;
void main() {
  v_screen = u_rect.xy + a_corner * u_rect.zw;
  gl_Position = vec4(v_screen.x / u_viewport.x * 2.0 - 1.0, 1.0 - v_screen.y / u_viewport.y * 2.0, 0.0, 1.0);
  v_uv = a_corner;
}`;
const FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
uniform bool u_empty;
uniform vec4 u_clip;
in vec2 v_uv;
in vec2 v_screen;
out vec4 out_color;
void main() {
  if (v_screen.x < u_clip.x || v_screen.y < u_clip.y || v_screen.x >= u_clip.z || v_screen.y >= u_clip.w) discard;
  vec4 color = u_empty ? vec4(0.0) : texture(u_texture, (v_uv * ${PAINT_TILE_PIXELS}.0 + 2.0) / ${PAINT_TILE_PIXELS + 4}.0);
  out_color = vec4(color.rgb * color.a, color.a);
}`;
const ICON_VERTEX = `#version 300 es
layout(location=0) in vec2 a_corner;
layout(location=1) in vec4 a_instance;
layout(location=2) in float a_angle;
uniform vec4 u_rect;
uniform vec2 u_viewport;
out vec2 v_uv;
out vec2 v_screen;
void main() {
  vec2 local = (a_corner - 0.5) * a_instance.zw;
  float c = cos(a_angle), s = sin(a_angle);
  vec2 point = a_instance.xy + vec2(local.x * c - local.y * s, local.x * s + local.y * c);
  v_screen = u_rect.xy + point * u_rect.zw / ${PAINT_TILE_PIXELS}.0;
  gl_Position = vec4(v_screen.x / u_viewport.x * 2.0 - 1.0, 1.0 - v_screen.y / u_viewport.y * 2.0, 0.0, 1.0);
  v_uv = a_corner;
}`;
const ICON_FRAGMENT = `#version 300 es
precision highp float;
uniform sampler2D u_texture;
uniform vec4 u_clip;
uniform vec4 u_color;
uniform float u_tint;
in vec2 v_uv;
in vec2 v_screen;
out vec4 out_color;
void main() {
  if (v_screen.x < u_clip.x || v_screen.y < u_clip.y || v_screen.x >= u_clip.z || v_screen.y >= u_clip.w) discard;
  vec4 color = texture(u_texture, v_uv);
  float alpha = color.a * u_color.a;
  out_color = vec4(mix(color.rgb, u_color.rgb, u_tint) * alpha, alpha);
}`;

interface Program {
  program: WebGLProgram;
  rect: WebGLUniformLocation;
  viewport: WebGLUniformLocation;
  clip: WebGLUniformLocation;
  texture: WebGLUniformLocation;
}

export class PaintWebglCompositor {
  private readonly gl: WebGL2RenderingContext;
  private readonly raster: Program;
  private readonly icons: Program;
  private readonly empty: WebGLUniformLocation;
  private readonly color: WebGLUniformLocation;
  private readonly tint: WebGLUniformLocation;
  private readonly corners: WebGLBuffer;
  private readonly blank: WebGLTexture;
  private readonly textures = new Map<CanvasImageSource, SharedTexture>();

  static create(canvas: HTMLCanvasElement): PaintWebglCompositor | null {
    const gl = canvas.getContext("webgl2", { alpha: true, antialias: false, depth: false,
      desynchronized: true, premultipliedAlpha: true, preserveDrawingBuffer: true, stencil: false });
    return gl ? new PaintWebglCompositor(gl) : null;
  }

  private constructor(gl: WebGL2RenderingContext) {
    this.gl = gl;
    this.raster = createProgram(gl, VERTEX, FRAGMENT);
    this.icons = createProgram(gl, ICON_VERTEX, ICON_FRAGMENT);
    this.empty = uniform(gl, this.raster.program, "u_empty");
    this.color = uniform(gl, this.icons.program, "u_color");
    this.tint = uniform(gl, this.icons.program, "u_tint");
    const corners = gl.createBuffer();
    if (!corners) throw new Error(t("error.paintGeometry"));
    this.corners = corners;
    gl.bindBuffer(gl.ARRAY_BUFFER, corners);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]), gl.STATIC_DRAW);
    this.blank = this.createTexture();
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  }

  upload(address: PaintTileAddress, content: PaintTileContent, images: ReadonlyMap<string, CanvasImageSource>): PaintGpuTile {
    const gl = this.gl;
    const tile: PaintGpuTile = { address, texture: null, batches: [], bytes: 0 };
    try {
      if (content.kind === "raster") {
        tile.texture = this.createTexture();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, content.bitmap);
        tile.bytes = content.bitmap.width * content.bitmap.height * 4;
      } else {
        for (const batch of content.batches) {
          if (batch.instances.length === 0) continue;
          const source = images.get(batch.assetId);
          if (!source) continue;
          let shared = this.textures.get(source);
          if (!shared) {
            const texture = this.createTexture();
            try {
              gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source as TexImageSource);
            } catch (error) { gl.deleteTexture(texture); throw error; }
            shared = { texture, references: 0 };
            this.textures.set(source, shared);
          }
          const buffer = gl.createBuffer();
          if (!buffer) throw new Error(t("error.paintIconGeometry"));
          gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
          gl.bufferData(gl.ARRAY_BUFFER, batch.instances, gl.STATIC_DRAW);
          shared.references += 1;
          tile.batches.push({ assetId: batch.assetId, color: batch.color, tintMode: batch.tintMode,
            opacity: batch.opacity, source, texture: shared.texture, buffer, count: batch.instances.length / 5 });
          tile.bytes += batch.instances.byteLength;
        }
      }
      return tile;
    } catch (error) {
      this.releaseTile(tile);
      for (const [source, shared] of this.textures) {
        if (shared.references > 0) continue;
        gl.deleteTexture(shared.texture);
        this.textures.delete(source);
      }
      throw error;
    }
  }

  render(canvas: HTMLCanvasElement, tiles: readonly PaintGpuTile[], viewport: PaintTextureViewport): boolean {
    const gl = this.gl;
    const width = Math.max(1, Math.round(viewport.width * viewport.pixelRatio));
    const height = Math.max(1, Math.round(viewport.height * viewport.pixelRatio));
    if (canvas.width !== width || canvas.height !== height) { canvas.width = width; canvas.height = height; }
    gl.viewport(0, 0, width, height);
    gl.disable(gl.SCISSOR_TEST);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.activeTexture(gl.TEXTURE0);
    for (const tile of tiles) this.drawTile(tile, viewport);
    return tiles.length > 0;
  }

  private drawTile(tile: PaintGpuTile, viewport: PaintTextureViewport): void {
    const gl = this.gl;
    const bounds = tile.address.bounds;
    const x = viewport.pan.x + bounds.x * viewport.zoom;
    const y = viewport.pan.y + bounds.y * viewport.zoom;
    const size = bounds.width * viewport.zoom;
    const clip = [Math.max(x, viewport.pan.x), Math.max(y, viewport.pan.y),
      Math.min(x + size, viewport.pan.x + viewport.mapWidth * viewport.zoom),
      Math.min(y + size, viewport.pan.y + viewport.mapHeight * viewport.zoom)] as const;
    const setup = (program: Program) => {
      gl.useProgram(program.program);
      gl.uniform4f(program.rect, x, y, size, size);
      gl.uniform2f(program.viewport, viewport.width, viewport.height);
      gl.uniform4f(program.clip, ...clip);
      gl.uniform1i(program.texture, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.corners);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      gl.vertexAttribDivisor(0, 0);
    };
    
    setup(this.raster);
    gl.disable(gl.BLEND);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    gl.bindTexture(gl.TEXTURE_2D, tile.texture ?? this.blank);
    gl.uniform1i(this.empty, tile.texture ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    if (tile.batches.length === 0) return;
    setup(this.icons);
    gl.enable(gl.BLEND);
    gl.blendEquation(gl.FUNC_ADD);
    gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
    gl.enableVertexAttribArray(1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribDivisor(1, 1);
    gl.vertexAttribDivisor(2, 1);
    for (const batch of tile.batches) {
      const rgb = Number.parseInt(batch.color.slice(1), 16);
      gl.uniform4f(this.color, (rgb >> 16 & 255) / 255, (rgb >> 8 & 255) / 255, (rgb & 255) / 255, batch.opacity);
      gl.uniform1f(this.tint, batch.tintMode === "colorize" ? 1 : batch.tintMode === "tint" ? 0.72 : 0);
      gl.bindTexture(gl.TEXTURE_2D, batch.texture);
      gl.bindBuffer(gl.ARRAY_BUFFER, batch.buffer);
      gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 20, 0);
      gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 20, 16);
      gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, batch.count);
    }
  }

  releaseTile(tile: PaintGpuTile): void {
    if (tile.texture) this.gl.deleteTexture(tile.texture);
    for (const batch of tile.batches) {
      this.gl.deleteBuffer(batch.buffer);
      const shared = this.textures.get(batch.source);
      if (shared && --shared.references === 0) {
        this.gl.deleteTexture(shared.texture);
        this.textures.delete(batch.source);
      }
    }
  }

  dispose(): void {
    for (const shared of this.textures.values()) this.gl.deleteTexture(shared.texture);
    this.textures.clear();
    this.gl.deleteTexture(this.blank);
    this.gl.deleteBuffer(this.corners);
    this.gl.deleteProgram(this.raster.program);
    this.gl.deleteProgram(this.icons.program);
  }

  private createTexture(): WebGLTexture {
    const gl = this.gl;
    const texture = gl.createTexture();
    if (!texture) throw new Error(t("error.paintTexture"));
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    return texture;
  }
}

function uniform(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (!location) throw new Error(t("error.paintShaderUniform", { name }));
  return location;
}

function createProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram();
  if (!program) throw new Error(t("error.paintProgram"));
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type);
    if (!shader) throw new Error(t("error.paintShader"));
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
      const message = gl.getShaderInfoLog(shader) ?? "Paint shader compilation failed";
      gl.deleteShader(shader);
      gl.deleteProgram(program);
      throw new Error(message);
    }
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const message = gl.getProgramInfoLog(program) ?? t("error.paintShaderLink");
    gl.deleteProgram(program);
    throw new Error(message);
  }
  return { program, rect: uniform(gl, program, "u_rect"), viewport: uniform(gl, program, "u_viewport"),
    clip: uniform(gl, program, "u_clip"), texture: uniform(gl, program, "u_texture") };
}
