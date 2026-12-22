import type { AreaEffectOverride, MapDocument } from "@wc2/domain";
import { AREA_EFFECTS_FRAGMENT_SHADER, AREA_EFFECTS_VERTEX_SHADER } from "./gpu-area-effects-shaders";
import type { AreaEffectRegion } from "./area-effect-source";

const PARAMETER_TEXELS = 6;
const EFFECT_PARAMETER_INDEX: Record<AreaEffectOverride["key"], number> = {
  opacity: 0,
  contrast: 1,
  exposure: 2,
  gaussianBlur: 3,
  sharpen: 4,
  noise: 5,
  dustAndScratches: 6,
  emboss: 7,
  pointillize: 8,
  highPass: 9,
  stylize: 10,
  extrude: 11,
  wave: 12,
  ripple: 13,
  squeeze: 14,
  distort: 15,
  stretch: 16
};

export interface GpuEffectVersion {
  geometry: number;
  terrain: number;
  source: number;
  effects: number;
  preview: number;
  resolution: number;
  region: AreaEffectRegion;
}

interface GpuResources {
  canvas: HTMLCanvasElement;
  gl: WebGL2RenderingContext;
  program: WebGLProgram;
  sourceTexture: WebGLTexture;
  idTexture: WebGLTexture;
  effectsTexture: WebGLTexture;
  vertexArray: WebGLVertexArrayObject;
  maxTextureSize: number;
}

export class GpuAreaEffectsRenderer {
  private resources: GpuResources | null = null;
  private sourceKey = "";
  private geometryKey = "";
  private effectsKey = "";
  private overrideTargets: ReadonlySet<number> | null = null;
  private failureReason = "idle";
  private unavailable = false;

  render(
    source: HTMLCanvasElement,
    map: MapDocument,
    version: GpuEffectVersion,
    areaIds: Int16Array = map.areaIds,
    override: AreaEffectOverride | null = null
  ): HTMLCanvasElement | null {
    if (this.unavailable) return null;
    const resources = this.resources ?? this.initialize();
    if (!resources) return null;
    const { canvas, gl, program, sourceTexture, idTexture, effectsTexture, vertexArray } = resources;
    const width = source.width;
    const height = source.height;
    const outputWidth = Math.max(1, Math.round(width * version.resolution));
    const outputHeight = Math.max(1, Math.round(height * version.resolution));
    const maxTextureSize = resources.maxTextureSize;
    const areaIdKeys = Object.keys(map.areas).map(Number);
    const maxAreaId = Math.max(0, ...areaIdKeys);
    if (Math.max(width, height, outputWidth, outputHeight) > maxTextureSize) {
      this.failureReason = `texture-limit:${width}x${height}:${maxAreaId + 1}/${maxTextureSize}`;
      return null;
    }
    this.failureReason = "ready";
    if (canvas.width !== outputWidth || canvas.height !== outputHeight) {
      canvas.width = outputWidth;
      canvas.height = outputHeight;
    }

    const sourceKey = `${map.uid}:${version.terrain}:${version.source}:${version.region.key}`;
    const geometryKey = `${map.uid}:${version.geometry}:${version.terrain}:${version.region.key}`;
    const effectsKey = `${map.uid}:${version.geometry}:${version.effects}`;
    const uniformOverride = override ? effectParameterLocation(override.key) : null;
    const effectRows = Math.min(1024, maxAreaId + 1);
    const uploaded = this.sourceKey !== sourceKey || this.geometryKey !== geometryKey ||
      this.effectsKey !== effectsKey || this.overrideTargets !== (override?.targetAreaIds ?? null);
    if (this.sourceKey !== sourceKey) {
      uploadCanvas(gl, sourceTexture, 0, source);
      this.sourceKey = sourceKey;
    }
    if (this.geometryKey !== geometryKey) {
      uploadAreaIds(gl, idTexture, areaIds, width, height);
      this.geometryKey = geometryKey;
    }
    if (this.effectsKey !== effectsKey || this.overrideTargets !== (override?.targetAreaIds ?? null)) {
      uploadEffects(gl, effectsTexture, map, maxAreaId, effectRows, override?.targetAreaIds ?? null);
      this.effectsKey = effectsKey;
      this.overrideTargets = override?.targetAreaIds ?? null;
    }

    gl.viewport(0, 0, outputWidth, outputHeight);
    gl.useProgram(program);
    gl.bindVertexArray(vertexArray);
    bindSampler(gl, program, "uSource", sourceTexture, 0);
    bindSampler(gl, program, "uAreaIds", idTexture, 1);
    bindSampler(gl, program, "uEffects", effectsTexture, 2);
    gl.uniform2i(gl.getUniformLocation(program, "uSize"), width, height);
    gl.uniform2i(gl.getUniformLocation(program, "uOutputSize"), outputWidth, outputHeight);
    gl.uniform1i(gl.getUniformLocation(program, "uEffectRows"), effectRows);
    gl.uniform2f(gl.getUniformLocation(program, "uCellOrigin"),
      version.region.bounds.x / map.gridSize, version.region.bounds.y / map.gridSize);
    gl.uniform1f(gl.getUniformLocation(program, "uCellStep"), version.region.step / map.gridSize);
    gl.uniform1i(gl.getUniformLocation(program, "uOverrideTexel"), uniformOverride?.texel ?? -1);
    gl.uniform1i(gl.getUniformLocation(program, "uOverrideComponent"), uniformOverride?.component ?? 0);
    gl.uniform1f(gl.getUniformLocation(program, "uOverrideValue"), override?.value ?? 0);
    gl.disable(gl.BLEND);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.flush();
    const error = uploaded ? gl.getError() : gl.NO_ERROR;
    if (error !== gl.NO_ERROR) {
      this.failureReason = `webgl-error:${error}`;
      this.unavailable = true;
      return null;
    }
    return canvas;
  }

  invalidate(): void {
    const resources = this.resources;
    if (resources) {
      const { gl } = resources;
      gl.deleteTexture(resources.sourceTexture);
      gl.deleteTexture(resources.idTexture);
      gl.deleteTexture(resources.effectsTexture);
      gl.deleteVertexArray(resources.vertexArray);
      gl.deleteProgram(resources.program);
      resources.canvas.width = 0;
      resources.canvas.height = 0;
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      this.resources = null;
    }
    this.sourceKey = "";
    this.geometryKey = "";
    this.effectsKey = "";
    this.overrideTargets = null;
    this.unavailable = false;
  }

  get diagnostic(): string {
    return this.failureReason;
  }

  private initialize(): GpuResources | null {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2", {
      alpha: true,
      antialias: false,
      depth: false,
      preserveDrawingBuffer: true,
      premultipliedAlpha: false
    });
    if (!gl) {
      this.failureReason = "webgl2-unavailable";
      this.unavailable = true;
      return null;
    }
    const program = createProgram(gl, AREA_EFFECTS_VERTEX_SHADER, AREA_EFFECTS_FRAGMENT_SHADER);
    const sourceTexture = createTexture(gl);
    const idTexture = createTexture(gl);
    const effectsTexture = createTexture(gl);
    const vertexArray = gl.createVertexArray();
    if (!program || !sourceTexture || !idTexture || !effectsTexture || !vertexArray) {
      this.failureReason = !program ? "shader-program" : "resource-allocation";
      this.unavailable = true;
      gl.deleteProgram(program);
      gl.deleteTexture(sourceTexture);
      gl.deleteTexture(idTexture);
      gl.deleteTexture(effectsTexture);
      gl.deleteVertexArray(vertexArray);
      gl.getExtension("WEBGL_lose_context")?.loseContext();
      return null;
    }
    const resources = { canvas, gl, program, sourceTexture, idTexture, effectsTexture, vertexArray,
      maxTextureSize: gl.getParameter(gl.MAX_TEXTURE_SIZE) as number };
    this.resources = resources;
    this.failureReason = "ready";
    this.sourceKey = "";
    this.geometryKey = "";
    this.effectsKey = "";
    this.overrideTargets = null;
    canvas.addEventListener("webglcontextlost", (event) => {
      event.preventDefault();
      if (this.resources?.canvas === canvas) this.resources = null;
      this.failureReason = "context-lost";
    });
    return resources;
  }
}

function createShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader | null {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return shader;
  gl.deleteShader(shader);
  return null;
}

function createProgram(gl: WebGL2RenderingContext, vertexSource: string, fragmentSource: string): WebGLProgram | null {
  const vertex = createShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = createShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  if (!vertex || !fragment) return null;
  const program = gl.createProgram();
  if (!program) return null;
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (gl.getProgramParameter(program, gl.LINK_STATUS)) return program;
  gl.deleteProgram(program);
  return null;
}

function createTexture(gl: WebGL2RenderingContext): WebGLTexture | null {
  const texture = gl.createTexture();
  if (!texture) return null;
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return texture;
}

function uploadCanvas(gl: WebGL2RenderingContext, texture: WebGLTexture, unit: number, source: HTMLCanvasElement): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
  gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
  gl.texImage2D(
    gl.TEXTURE_2D,
    0,
    gl.RGBA8,
    gl.RGBA,
    gl.UNSIGNED_BYTE,
    source
  );
}

function uploadAreaIds(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  areaIds: Int16Array,
  width: number,
  height: number
): void {
  gl.activeTexture(gl.TEXTURE1);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16I, width, height, 0, gl.RED_INTEGER, gl.SHORT, areaIds);
}

function uploadEffects(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  map: MapDocument,
  maxAreaId: number,
  height: number,
  targets: ReadonlySet<number> | null
): void {
  const width = PARAMETER_TEXELS * Math.ceil((maxAreaId + 1) / height);
  const values = new Float32Array(width * height * 4);
  for (const area of Object.values(map.areas)) {
    const base = (area.id % height * width + Math.floor(area.id / height) * PARAMETER_TEXELS) * 4;
    const effects = area.effects;
    values[base] = effects.opacity;
    values[base + 1] = effects.contrast;
    values[base + 2] = effects.exposure;
    values[base + 3] = effects.gaussianBlur;
    values[base + 4] = effects.sharpen;
    values[base + 5] = effects.noise;
    values[base + 6] = effects.dustAndScratches;
    values[base + 7] = effects.emboss;
    values[base + 8] = effects.pointillize;
    values[base + 9] = effects.highPass;
    values[base + 10] = effects.stylize;
    values[base + 11] = effects.extrude;
    values[base + 12] = effects.wave;
    values[base + 13] = effects.ripple;
    values[base + 14] = effects.squeeze;
    values[base + 15] = effects.distort;
    values[base + 16] = effects.stretch;
    values[base + 19] = targets?.has(area.id) ? 1 : 0;
    values[base + 20] = area.bounds.x / map.gridSize;
    values[base + 21] = area.bounds.y / map.gridSize;
    values[base + 22] = (area.bounds.x + area.bounds.width) / map.gridSize;
    values[base + 23] = (area.bounds.y + area.bounds.height) / map.gridSize;
  }
  gl.activeTexture(gl.TEXTURE2);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, width, height, 0, gl.RGBA, gl.FLOAT, values);
}


function effectParameterLocation(key: AreaEffectOverride["key"]): { texel: number; component: number } {
  const index = EFFECT_PARAMETER_INDEX[key];
  return { texel: Math.floor(index / 4), component: index % 4 };
}


function bindSampler(
  gl: WebGL2RenderingContext,
  program: WebGLProgram,
  name: string,
  texture: WebGLTexture,
  unit: number
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(gl.getUniformLocation(program, name), unit);
}
