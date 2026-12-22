import type { MapDocument, Point, Rect } from "@wc2/domain";
import { t } from "@wc2/i18n";
import {
  BOUNDARY_INSTANCE_STRIDE,
  type BoundaryInstanceGeometry
} from "./boundary-instance-geometry";
import type { BoundaryDistanceField } from "./boundary-distance-field";
import {
  boundaryVisiblePaddingInMap,
  coastEffectRenderMetrics
} from "./coast-effect-render-metrics";
import { createBoundaryFieldTexture, uploadBoundaryFieldTexture } from "./gpu-boundary-field-texture";
import { createBoundaryProgram, parseBoundaryColor } from "./gpu-boundary-program";
import { GpuBoundaryStrokeCompositor } from "./gpu-boundary-stroke-compositor";
import { createPathFromBoundaryInstances } from "./terrain-clip-cache";
import { packBoundaryGeometry, visibleBoundaryRanges, type BoundaryGeometryBatch, type BoundarySpatialIndex } from "./boundary-geometry-batches";

interface VectorUniforms {
  viewport: WebGLUniformLocation;
  pan: WebGLUniformLocation;
  zoom: WebGLUniformLocation;
  width: WebGLUniformLocation;
  side: WebGLUniformLocation;
  clipTerrain: WebGLUniformLocation;
  offset: WebGLUniformLocation;
  gradient: WebGLUniformLocation;
  coastField: WebGLUniformLocation;
  terrainMask: WebGLUniformLocation;
  terrainMaskBounds: WebGLUniformLocation;
  mapSize: WebGLUniformLocation;
  hasCoastField: WebGLUniformLocation;
  hasTerrainMask: WebGLUniformLocation;
  color: WebGLUniformLocation;
  dashLength: WebGLUniformLocation;
  dashGap: WebGLUniformLocation;
  dashed: WebGLUniformLocation;
  dpr: WebGLUniformLocation;
}

interface VisibleGeometry {
  source: Float32Array;
  batches: BoundaryGeometryBatch[];
  ranges: Array<{ offset: number; count: number }>;
  vao: WebGLVertexArrayObject;
  buffer: WebGLBuffer;
  visibleKey: string;
  visibleCount: number;
}

const DIRECT_GPU_SEGMENT_LIMIT = 16_384;

export class GpuBoundaryVectorPass {
  private readonly program: WebGLProgram;
  private readonly cornerBuffer: WebGLBuffer;
  private readonly coastFieldTexture: WebGLTexture;
  private readonly terrainMaskTexture: WebGLTexture;
  private readonly terrainMaskCanvas = document.createElement("canvas");
  private readonly uniforms: VectorUniforms;
  private readonly strokeCompositor: GpuBoundaryStrokeCompositor;
  private strokeWidth = 0;
  private strokeHeight = 0;
  private hasCoastField = false;
  private terrainMaskPath: Path2D | null = null;
  private terrainMaskKey = "";
  private terrainMaskBounds: Rect | null = null;
  private terrainMaskDensity = 0;
  private terrainMaskTextureWidth = 1;
  private terrainMaskTextureHeight = 1;
  private coast: VisibleGeometry | null = null;
  private land: VisibleGeometry | null = null;
  private sea: VisibleGeometry | null = null;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createBoundaryProgram(gl);
    const cornerBuffer = gl.createBuffer();
    if (!cornerBuffer) throw new Error(t("error.boundaryVectorBuffer"));
    this.cornerBuffer = cornerBuffer;
    gl.bindBuffer(gl.ARRAY_BUFFER, cornerBuffer);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, -1, 1, -1, 0, 1, 1, 1]), gl.STATIC_DRAW);
    this.coastFieldTexture = createBoundaryFieldTexture(gl);
    this.terrainMaskTexture = createTerrainMaskTexture(gl);
    this.uniforms = createUniforms(gl, this.program);
    this.strokeCompositor = new GpuBoundaryStrokeCompositor(gl);
  }

  setGeometry(geometry: BoundaryInstanceGeometry, mapWidth: number, mapHeight: number): void {
    this.deleteGeometry();
    this.coast = this.createVisibleGeometry(geometry.coast, mapWidth, mapHeight, geometry.spatial?.coast);
    this.land = this.createVisibleGeometry(geometry.land, mapWidth, mapHeight, geometry.spatial?.land);
    this.sea = this.createVisibleGeometry(geometry.sea, mapWidth, mapHeight, geometry.spatial?.sea);
  }

  setCoastField(field: BoundaryDistanceField | null): void {
    this.hasCoastField = field !== null;
    if (field) {
      uploadBoundaryFieldTexture(this.gl, this.coastFieldTexture, field);
    }
  }

  setTerrainCoast(source: Float32Array | null): void {
    this.terrainMaskPath = source && source.length > 0 ? createPathFromBoundaryInstances(source) : null;
    this.terrainMaskKey = "";
    this.terrainMaskBounds = null;
  }

  draw(
    map: MapDocument,
    zoom: number,
    pan: Point,
    viewport: { width: number; height: number },
    dpr: number,
    interactive = false,
    surface?: { width: number; height: number; target: WebGLFramebuffer | null }
  ): void {
    const style = map.style;
    const coastEffects = coastEffectRenderMetrics(style, zoom);
    const padding = boundaryVisiblePaddingInMap(style, zoom, map.gridSize, coastEffects.mapExtent);
    const visible = alignedVisibleRect(map, zoom, pan, viewport, padding);
    this.prepareVisible(this.coast, visible);
    this.prepareVisible(this.land, visible);
    this.prepareVisible(this.sea, visible);

    const { gl, uniforms } = this;
    const layerOpacity = 1;
    const clipInternal = map.nativeVisuals ? 0 : 1;
    const hasTerrainMask = (style.coastShadowEnabled || style.coastGlowEnabled
      || Boolean(clipInternal && (this.land?.visibleCount || this.sea?.visibleCount)))
      && this.prepareTerrainMask(zoom, pan, viewport, dpr, interactive);
    gl.useProgram(this.program);
    gl.uniform2f(uniforms.viewport, viewport.width, viewport.height);
    gl.uniform2f(uniforms.pan, pan.x, pan.y);
    gl.uniform1f(uniforms.zoom, zoom);
    gl.uniform1f(uniforms.dpr, dpr);
    gl.uniform2f(uniforms.mapSize, map.width, map.height);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.coastFieldTexture);
    gl.uniform1i(uniforms.coastField, 0);
    gl.uniform1f(uniforms.hasCoastField, this.hasCoastField ? 1 : 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.terrainMaskTexture);
    gl.uniform1i(uniforms.terrainMask, 1);
    gl.uniform1f(uniforms.hasTerrainMask, hasTerrainMask ? 1 : 0);
    const mask = this.terrainMaskBounds;
    gl.uniform4f(uniforms.terrainMaskBounds, mask?.x ?? 0, mask?.y ?? 0, mask?.width ?? 1, mask?.height ?? 1);
    const glowSide = style.coastGlowPlacement === "inner" ? 1 : -1;
    const gradient = style.coastEffectMode === "gradient";
    gl.blendEquation(gl.MAX);
    if (style.coastShadowEnabled) {
      this.drawKind(this.coast, coastEffects.shadowDiameter, style.coastShadowColor, style.coastShadowOpacity * layerOpacity, false, style.internalDashLength, style.internalDashGap, -1, coastEffects.shadowOffset, gradient);
    }
    if (style.coastGlowEnabled) {
      this.drawKind(this.coast, coastEffects.glowWideDiameter, style.coastGlowColor, style.coastGlowOpacity * 0.6 * layerOpacity, false, style.internalDashLength, style.internalDashGap, glowSide, coastEffects.glowOffset, gradient);
      this.drawKind(this.coast, coastEffects.glowDiameter, style.coastGlowColor, style.coastGlowOpacity * layerOpacity, false, style.internalDashLength, style.internalDashGap, glowSide, coastEffects.glowOffset, gradient);
    }
    gl.blendEquation(gl.FUNC_ADD);
    
    const target = surface ? surface.target : gl.getParameter(gl.DRAW_FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
    const rasterViewport = surface ? null : gl.getParameter(gl.VIEWPORT) as Int32Array;
    this.strokeWidth = surface?.width ?? rasterViewport![2]!;
    this.strokeHeight = surface?.height ?? rasterViewport![3]!;
    this.drawKind(this.land, style.borderWidth, style.borderColor, 0.62 * layerOpacity, style.borderLineStyle === "dashed", style.internalDashLength, style.internalDashGap, 0, 0, false, clipInternal, target);
    this.drawKind(this.sea, style.seaBorderWidth, style.seaBorderColor, 0.62 * layerOpacity, style.seaBorderLineStyle === "dashed", style.seaInternalDashLength, style.seaInternalDashGap, 0, 0, false, -clipInternal, target);
    this.drawKind(this.coast, style.coastWidth, style.coastColor, 0.96 * layerOpacity, style.coastLineStyle === "dashed", style.internalDashLength, style.internalDashGap, 0, 0, false, 0, target);
    gl.bindVertexArray(null);
  }

  dispose(): void {
    this.deleteGeometry();
    this.strokeCompositor.dispose();
    this.gl.deleteTexture(this.coastFieldTexture);
    this.gl.deleteTexture(this.terrainMaskTexture);
    this.gl.deleteBuffer(this.cornerBuffer);
    this.gl.deleteProgram(this.program);
    this.terrainMaskCanvas.width = 0;
    this.terrainMaskCanvas.height = 0;
  }

  get strokeSurfaceBytes(): number { return this.strokeCompositor.bytes; }

  prepareStrokeSurface(width: number, height: number): void {
    this.strokeCompositor.prepare(width, height, null);
  }

  releaseStrokeSurface(): void { this.strokeCompositor.release(); }

  private prepareTerrainMask(
    zoom: number,
    pan: Point,
    viewport: { width: number; height: number },
    dpr: number,
    interactive: boolean
  ): boolean {
    if (!this.terrainMaskPath) return false;
    const visible = { x: -pan.x / zoom, y: -pan.y / zoom, width: viewport.width / zoom, height: viewport.height / zoom };
    const retained = this.terrainMaskBounds;
    const coverage = 1.5;
    const rasterScale = Math.min(dpr, Math.sqrt(2 * 1024 * 1024 / (viewport.width * viewport.height * coverage ** 2)));
    const density = zoom * rasterScale;
    if (retained && (interactive || this.terrainMaskDensity >= density * 0.8 && this.terrainMaskDensity <= density * 1.5)
      && retained.x <= visible.x && retained.y <= visible.y
      && retained.x + retained.width >= visible.x + visible.width
      && retained.y + retained.height >= visible.y + visible.height) return true;
    const width = Math.max(1, Math.round(viewport.width * coverage * rasterScale));
    const height = Math.max(1, Math.round(viewport.height * coverage * rasterScale));
    const key = `${width}:${height}:${zoom}:${pan.x}:${pan.y}`;
    if (this.terrainMaskKey === key) return true;
    if (this.terrainMaskCanvas.width !== width || this.terrainMaskCanvas.height !== height) {
      this.terrainMaskCanvas.width = width;
      this.terrainMaskCanvas.height = height;
    }
    const context = this.terrainMaskCanvas.getContext("2d", { alpha: true });
    if (!context) return false;
    context.setTransform(1, 0, 0, 1, 0, 0);
    context.clearRect(0, 0, width, height);
    const bounds = { x: visible.x - visible.width * 0.25, y: visible.y - visible.height * 0.25,
      width: visible.width * coverage, height: visible.height * coverage };
    const scaleX = width / bounds.width;
    const scaleY = height / bounds.height;
    context.setTransform(scaleX, 0, 0, scaleY, -bounds.x * scaleX, -bounds.y * scaleY);
    context.fillStyle = "#ffffff";
    context.fill(this.terrainMaskPath, "evenodd");

    const { gl } = this;
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, this.terrainMaskTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, true);
    if (this.terrainMaskTextureWidth !== width || this.terrainMaskTextureHeight !== height) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.terrainMaskCanvas);
      this.terrainMaskTextureWidth = width;
      this.terrainMaskTextureHeight = height;
    } else {
      gl.texSubImage2D(
        gl.TEXTURE_2D,
        0,
        0,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        this.terrainMaskCanvas
      );
    }
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    this.terrainMaskKey = key;
    this.terrainMaskBounds = bounds;
    this.terrainMaskDensity = density;
    return true;
  }

  private createVisibleGeometry(source: Float32Array, mapWidth: number, mapHeight: number, spatial?: BoundarySpatialIndex): VisibleGeometry {
    const { gl } = this;
    const vao = gl.createVertexArray();
    const buffer = gl.createBuffer();
    if (!vao || !buffer) throw new Error(t("error.boundaryVisibleBuffer"));
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.cornerBuffer);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    const stride = BOUNDARY_INSTANCE_STRIDE * Float32Array.BYTES_PER_ELEMENT;
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, 0);
    gl.vertexAttribDivisor(1, 1);
    gl.enableVertexAttribArray(2);
    gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, 2 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(2, 1);
    gl.enableVertexAttribArray(3);
    gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, 4 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(3, 1);
    gl.enableVertexAttribArray(4);
    gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, 5 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(4, 1);
    gl.enableVertexAttribArray(5);
    gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, 6 * Float32Array.BYTES_PER_ELEMENT);
    gl.vertexAttribDivisor(5, 1);
    const segmentCount = source.length / BOUNDARY_INSTANCE_STRIDE;
    if (segmentCount <= DIRECT_GPU_SEGMENT_LIMIT) {
      gl.bufferData(gl.ARRAY_BUFFER, source, gl.STATIC_DRAW);
      return {
        source,
        batches: [],
        ranges: [{ offset: 0, count: segmentCount }],
        vao,
        buffer,
        visibleKey: "direct",
        visibleCount: segmentCount
      };
    }
    const packed = packBoundaryGeometry(source, mapWidth, mapHeight, spatial);
    gl.bufferData(gl.ARRAY_BUFFER, packed.data, gl.STATIC_DRAW);
    return {
      source,
      batches: packed.batches,
      ranges: [],
      vao,
      buffer,
      visibleKey: "",
      visibleCount: 0
    };
  }

  private prepareVisible(geometry: VisibleGeometry | null, visible: Rect): void {
    if (!geometry || geometry.batches.length === 0) return;
    const key = `${visible.x}:${visible.y}:${visible.width}:${visible.height}`;
    if (geometry.visibleKey === key) return;
    geometry.ranges = visibleBoundaryRanges(geometry.batches, visible);
    geometry.visibleKey = key;
    geometry.visibleCount = geometry.ranges.reduce((sum, range) => sum + range.count, 0);
  }

  private drawKind(
    geometry: VisibleGeometry | null,
    width: number,
    color: string,
    opacity: number,
    dashed: boolean,
    dashLength: number,
    dashGap: number,
    side = 0,
    offset = 0,
    gradient = false,
    clipTerrain = 0,
    strokeTarget?: WebGLFramebuffer | null
  ): void {
    if (!geometry || geometry.visibleCount === 0 || width <= 0 || opacity <= 0) return;
    const { gl, uniforms } = this;
    if (strokeTarget !== undefined) this.strokeCompositor.begin(this.strokeWidth, this.strokeHeight, strokeTarget);
    gl.uniform1f(uniforms.width, width);
    gl.uniform1f(uniforms.side, side);
    gl.uniform1f(uniforms.clipTerrain, clipTerrain);
    gl.uniform1f(uniforms.offset, offset);
    gl.uniform1f(uniforms.gradient, gradient ? 1 : 0);
    gl.uniform4fv(uniforms.color, parseBoundaryColor(color, opacity));
    gl.uniform1f(uniforms.dashLength, dashLength);
    gl.uniform1f(uniforms.dashGap, dashGap);
    gl.uniform1f(uniforms.dashed, dashed ? 1 : 0);
    gl.bindVertexArray(geometry.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, geometry.buffer);
    const stride = BOUNDARY_INSTANCE_STRIDE * Float32Array.BYTES_PER_ELEMENT;
    for (const range of geometry.ranges) {
      const offset = range.offset * stride;
      gl.vertexAttribPointer(1, 2, gl.FLOAT, false, stride, offset);
      gl.vertexAttribPointer(2, 2, gl.FLOAT, false, stride, offset + 8);
      gl.vertexAttribPointer(3, 1, gl.FLOAT, false, stride, offset + 16);
      gl.vertexAttribPointer(4, 1, gl.FLOAT, false, stride, offset + 20);
      gl.vertexAttribPointer(5, 1, gl.FLOAT, false, stride, offset + 24);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, range.count);
    }
    if (strokeTarget !== undefined) {
      this.strokeCompositor.composite(strokeTarget);
      gl.useProgram(this.program);
    }
  }

  private deleteGeometry(): void {
    for (const geometry of [this.coast, this.land, this.sea]) {
      if (!geometry) continue;
      this.gl.deleteVertexArray(geometry.vao);
      this.gl.deleteBuffer(geometry.buffer);
    }
    this.coast = null;
    this.land = null;
    this.sea = null;
  }
}

function alignedVisibleRect(
  map: MapDocument,
  zoom: number,
  pan: Point,
  viewport: { width: number; height: number },
  padding: number
): Rect {
  const chunk = map.gridSize * 32;
  const left = -pan.x / zoom - padding;
  const top = -pan.y / zoom - padding;
  const right = (viewport.width - pan.x) / zoom + padding;
  const bottom = (viewport.height - pan.y) / zoom + padding;
  const x = Math.floor(left / chunk) * chunk;
  const y = Math.floor(top / chunk) * chunk;
  const alignedRight = Math.ceil(right / chunk) * chunk;
  const alignedBottom = Math.ceil(bottom / chunk) * chunk;
  return { x, y, width: alignedRight - x, height: alignedBottom - y };
}

function createUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): VectorUniforms {
  return {
    viewport: requireUniform(gl, program, "u_viewport"),
    pan: requireUniform(gl, program, "u_pan"),
    zoom: requireUniform(gl, program, "u_zoom"),
    width: requireUniform(gl, program, "u_width"),
    side: requireUniform(gl, program, "u_side"),
    clipTerrain: requireUniform(gl, program, "u_clipTerrain"),
    offset: requireUniform(gl, program, "u_offset"),
    gradient: requireUniform(gl, program, "u_gradient"),
    coastField: requireUniform(gl, program, "u_coastField"),
    terrainMask: requireUniform(gl, program, "u_terrainMask"),
    terrainMaskBounds: requireUniform(gl, program, "u_terrainMaskBounds"),
    mapSize: requireUniform(gl, program, "u_mapSize"),
    hasCoastField: requireUniform(gl, program, "u_hasCoastField"),
    hasTerrainMask: requireUniform(gl, program, "u_hasTerrainMask"),
    color: requireUniform(gl, program, "u_color"),
    dashLength: requireUniform(gl, program, "u_dashLength"),
    dashGap: requireUniform(gl, program, "u_dashGap"),
    dashed: requireUniform(gl, program, "u_dashed"),
    dpr: requireUniform(gl, program, "u_dpr")
  };
}

function createTerrainMaskTexture(gl: WebGL2RenderingContext): WebGLTexture {
  const texture = gl.createTexture();
  if (!texture) throw new Error(t("error.boundaryFieldTexture"));
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
  return texture;
}

function requireUniform(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (location === null) throw new Error(t("error.boundaryUniformMissing", { name }));
  return location;
}
