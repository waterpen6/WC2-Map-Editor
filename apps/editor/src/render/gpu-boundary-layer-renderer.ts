import { createMapDocument, type MapDocument, type Point } from "@wc2/domain";
import { t } from "@wc2/i18n";
import { BOUNDARY_INSTANCE_STRIDE, type BoundaryInstanceGeometry, type PreparedBoundaryGeometry } from "./boundary-instance-geometry";
import { GpuBoundaryFieldPass } from "./gpu-boundary-field-pass";
import { GpuBoundaryVectorPass } from "./gpu-boundary-vector-pass";
import { renderPixelRatio } from "./render-pixel-ratio";

const VECTOR_ENTER_ZOOM = 0.45;
const VECTOR_EXIT_ZOOM = 0.36;
const MAX_FIELD_TEXEL_DEVICE_PIXELS = 1;
const SURFACE_PIXELS = 2 * 1024 * 1024;

export class GpuBoundaryLayerRenderer {
  initialize(canvas:HTMLCanvasElement):void {
    const width=Math.max(1,canvas.parentElement?.clientWidth??canvas.clientWidth)*1.5;
    const height=Math.max(1,canvas.parentElement?.clientHeight??canvas.clientHeight)*1.5;
    const dpr=renderPixelRatio(width,height,SURFACE_PIXELS);
    canvas.width=Math.round(width*dpr);canvas.height=Math.round(height*dpr);
    const gl=this.ensureContext(canvas);
    if(!gl||!this.vectorPass)return;
    gl.viewport(0, 0, canvas.width, canvas.height);
    this.vectorPass.prepareStrokeSurface(canvas.width, canvas.height);
    const map=createMapDocument(1,'',256,256);
    const segments=new Float32Array(1024*BOUNDARY_INSTANCE_STRIDE);
    for(let i=0;i<1024;i++){const x=i%32*8,y=Math.floor(i/32)*8;segments.set([x,y,x+8,y+4,0,15,Math.hypot(8,4)],i*BOUNDARY_INSTANCE_STRIDE);}
    this.vectorPass.setGeometry({coast:segments,land:segments,sea:segments},256,256);
    this.vectorPass.setTerrainCoast(new Float32Array([0,0,8,0,0,0,-1,8,0,8,8,8,0,-1,8,8,0,0,16,0,-1]));
    this.vectorPass.draw(map,.04,{x:0,y:0},{width:128,height:128},1);
    gl.clearColor(0,0,0,0);gl.clear(gl.COLOR_BUFFER_BIT);gl.finish();
  }
  private gl: WebGL2RenderingContext | null = null;
  private fieldPass: GpuBoundaryFieldPass | null = null;
  private vectorPass: GpuBoundaryVectorPass | null = null;
  private renderMode: "field" | "vector" = "field";
  private vectorGeometryKey = "";
  private vectorMapUid = "";
  private vectorGeometry: BoundaryInstanceGeometry | null = null;
  private vectorTerrainCoast: Float32Array | null = null;
  private fieldGeometryKey = "";
  private fieldMapUnitsPerTexel = Number.POSITIVE_INFINITY;
  private duration = 0;
  private backend: "webgl2" | "unavailable" = "unavailable";
  private diagnostic = t("status.boundaryRendererIdle");
  private surface: {
    mapUid: string; revision: number; styleRevision: number; prepared: PreparedBoundaryGeometry | null;
    zoom: number; pan: Point; width: number; height: number; dpr: number;
  } | null = null;

  render(
    canvas: HTMLCanvasElement,
    map: MapDocument,
    geometryRevision: number,
    zoom: number,
    pan: Point,
    prepared: PreparedBoundaryGeometry | null,
    viewportInteractive: boolean,
    styleRevision = 0
  ): void {
    const startedAt = performance.now();
    const gl = this.ensureContext(canvas);
    if (!gl || !this.fieldPass || !this.vectorPass) return;
    const host = canvas.parentElement;
    const viewWidth = Math.max(1, host?.clientWidth ?? canvas.clientWidth);
    const viewHeight = Math.max(1, host?.clientHeight ?? canvas.clientHeight);
    const retained = this.surface;
    
    if (viewportInteractive && retained?.mapUid === map.uid && retained.revision === geometryRevision
      && retained.styleRevision === styleRevision && retained.prepared === prepared
      && retained.zoom === zoom
      && retained.dpr === renderPixelRatio(retained.width, retained.height, SURFACE_PIXELS)) {
      const left = Math.max(0, -pan.x / zoom), top = Math.max(0, -pan.y / zoom);
      const right = Math.min(map.width, (viewWidth - pan.x) / zoom);
      const bottom = Math.min(map.height, (viewHeight - pan.y) / zoom);
      if (right <= left || bottom <= top ||
        -retained.pan.x / retained.zoom <= left && -retained.pan.y / retained.zoom <= top
        && (retained.width - retained.pan.x) / retained.zoom >= right
        && (retained.height - retained.pan.y) / retained.zoom >= bottom) {
        this.positionSurface(canvas, zoom, pan);
        this.duration = performance.now() - startedAt;
        return;
      }
    }
    const viewport = { width: viewWidth * 1.5, height: viewHeight * 1.5 };
    const surfacePan = { x: pan.x + viewWidth * 0.25, y: pan.y + viewHeight * 0.25 };
    const dpr = renderPixelRatio(viewport.width, viewport.height, SURFACE_PIXELS);
    const targetWidth = Math.round(viewport.width * dpr);
    const targetHeight = Math.round(viewport.height * dpr);
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) {
      canvas.width = targetWidth;
      canvas.height = targetHeight;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    
    
    this.vectorPass.prepareStrokeSurface(canvas.width, canvas.height);
    this.applyGeometry(map, geometryRevision, prepared);
    const geometryKey = `${map.uid}:${geometryRevision}`;
    const hasCurrentGeometry = this.vectorGeometryKey === geometryKey;
    const hasSameMapGeometry = this.vectorMapUid === map.uid && this.vectorGeometryKey !== "";
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!hasCurrentGeometry && !hasSameMapGeometry) {
      this.surface = null;
      this.duration = performance.now() - startedAt;
      return;
    }
    const vectorEnterZoom = Math.min(
      VECTOR_ENTER_ZOOM,
      MAX_FIELD_TEXEL_DEVICE_PIXELS / (this.fieldMapUnitsPerTexel * dpr)
    );
    const vectorExitZoom = Math.min(VECTOR_EXIT_ZOOM, vectorEnterZoom * 0.8);
    if (this.renderMode === "field" && zoom >= vectorEnterZoom) this.renderMode = "vector";
    else if (this.renderMode === "vector" && zoom <= vectorExitZoom) this.renderMode = "field";
    if (!hasCurrentGeometry || this.renderMode === "vector" || this.fieldGeometryKey !== geometryKey) {
      this.vectorPass.draw(map, zoom, surfacePan, viewport, dpr, viewportInteractive,
        { width: canvas.width, height: canvas.height, target: null });
    }
    else this.fieldPass.draw(map, zoom, surfacePan, viewport, dpr);
    this.surface = { mapUid: map.uid, revision: geometryRevision, styleRevision, prepared,
      zoom, pan: surfacePan, width: viewport.width, height: viewport.height, dpr };
    this.positionSurface(canvas, zoom, pan);
    this.duration = performance.now() - startedAt;
  }

  invalidate(): void {
    this.surface = null;
    const gl = this.gl;
    this.fieldPass?.dispose();
    this.vectorPass?.dispose();
    this.fieldPass = null;
    this.vectorPass = null;
    this.renderMode = "field";
    this.vectorGeometryKey = "";
    this.vectorMapUid = "";
    this.vectorGeometry = null;
    this.vectorTerrainCoast = null;
    this.fieldGeometryKey = "";
    this.fieldMapUnitsPerTexel = Number.POSITIVE_INFINITY;
    this.backend = "unavailable";
    this.diagnostic = t("status.boundaryRendererIdle");
    gl?.canvas.removeEventListener("webglcontextlost", this.onContextLost);
  }

  dispose(): void {
    const gl = this.gl;
    this.invalidate();
    this.gl = null;
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
  }

  get lastRenderDuration(): number {
    return this.duration;
  }

  get activeBackend(): "webgl2" | "unavailable" {
    return this.backend;
  }

  get activeMode(): "field" | "vector" {
    return this.renderMode;
  }

  get backendDiagnostic(): string {
    return this.diagnostic;
  }

  private ensureContext(canvas: HTMLCanvasElement): WebGL2RenderingContext | null {
    if (this.gl && this.fieldPass && this.vectorPass) return this.gl;
    try {
      const gl = this.gl ?? canvas.getContext("webgl2", {
        alpha: true,
        antialias: false,
        premultipliedAlpha: true,
        preserveDrawingBuffer: false,
        powerPreference: "high-performance"
      });
      if (!gl) {
        this.diagnostic = t("error.boundaryWebglUnavailable");
        return null;
      }
      this.gl = gl;
      this.fieldPass = new GpuBoundaryFieldPass(gl);
      this.vectorPass = new GpuBoundaryVectorPass(gl);
      gl.disable(gl.DEPTH_TEST);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      this.backend = "webgl2";
      this.diagnostic = t("status.boundaryRendererReady");
      canvas.addEventListener("webglcontextlost", this.onContextLost, { once: true });
      return gl;
    } catch (error) {
      this.backend = "unavailable";
      this.diagnostic = error instanceof Error ? error.message : String(error);
      return null;
    }
  }

  private applyGeometry(
    map: MapDocument,
    geometryRevision: number,
    prepared: PreparedBoundaryGeometry | null
  ): void {
    const key = `${map.uid}:${geometryRevision}`;
    if (
      !this.fieldPass ||
      !this.vectorPass ||
      prepared?.mapUid !== map.uid ||
      prepared.revision !== geometryRevision
    ) return;
    if (this.vectorGeometryKey !== key || this.vectorGeometry !== prepared.geometry) {
      this.vectorPass.setGeometry(prepared.geometry, map.width, map.height);
      if (!prepared.fields) this.vectorPass.setCoastField(null);
      this.vectorGeometryKey = key;
      this.vectorMapUid = map.uid;
      this.vectorGeometry = prepared.geometry;
    }
    const terrainCoast = prepared.terrainCoast ?? null;
    if (this.vectorTerrainCoast !== terrainCoast) {
      this.vectorPass.setTerrainCoast(terrainCoast);
      this.vectorTerrainCoast = terrainCoast;
    }
    if (prepared.fields && this.fieldGeometryKey !== key) {
      this.fieldPass.setGeometry(prepared.fields);
      this.vectorPass.setCoastField(prepared.fields.coast);
      this.fieldGeometryKey = key;
      this.fieldMapUnitsPerTexel = Math.max(
        map.width / prepared.fields.coast.width,
        map.height / prepared.fields.coast.height
      );
    }
  }

  private readonly onContextLost = (event: Event): void => {
    event.preventDefault();
    this.fieldPass = null;
    this.vectorPass = null;
    this.renderMode = "field";
    this.gl = null;
    this.vectorGeometryKey = "";
    this.vectorMapUid = "";
    this.vectorGeometry = null;
    this.vectorTerrainCoast = null;
    this.fieldGeometryKey = "";
    this.fieldMapUnitsPerTexel = Number.POSITIVE_INFINITY;
    this.backend = "unavailable";
    this.diagnostic = t("status.boundaryRendererContextLost");
    this.surface = null;
  };

  private positionSurface(canvas: HTMLCanvasElement, zoom: number, pan: Point): void {
    const surface = this.surface;
    if (!surface) return;
    const ratio = zoom / surface.zoom;
    const scale = ratio / surface.dpr;
    canvas.style.width = `${canvas.width}px`;
    canvas.style.height = `${canvas.height}px`;
    canvas.style.transformOrigin = "0 0";
    canvas.style.transform = `matrix(${scale},0,0,${scale},${pan.x - surface.pan.x * ratio},${pan.y - surface.pan.y * ratio})`;
  }
}
