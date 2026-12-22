import type { MapDocument, Point } from "@wc2/domain";
import { t } from "@wc2/i18n";
import type { BoundaryDistanceFields } from "./boundary-distance-field";
import {
  BOUNDARY_FIELD_FRAGMENT_SHADER,
  BOUNDARY_FIELD_VERTEX_SHADER
} from "./gpu-boundary-field-program";
import { createBoundaryFieldTexture, uploadBoundaryFieldTexture } from "./gpu-boundary-field-texture";
import { coastEffectRenderMetrics } from "./coast-effect-render-metrics";
import { createGpuProgram, parseBoundaryColor } from "./gpu-boundary-program";

interface FieldUniforms {
  coastField: WebGLUniformLocation;
  landField: WebGLUniformLocation;
  seaField: WebGLUniformLocation;
  viewport: WebGLUniformLocation;
  mapSize: WebGLUniformLocation;
  pan: WebGLUniformLocation;
  zoom: WebGLUniformLocation;
  dpr: WebGLUniformLocation;
  colors: WebGLUniformLocation;
  widths: WebGLUniformLocation;
  opacities: WebGLUniformLocation;
  enabled: WebGLUniformLocation;
  effectSides: WebGLUniformLocation;
  effectOffsets: WebGLUniformLocation;
  effectGradients: WebGLUniformLocation;
  internalDash: WebGLUniformLocation;
  dashed: WebGLUniformLocation;
  clipInternal: WebGLUniformLocation;
}

export class GpuBoundaryFieldPass {
  private readonly program: WebGLProgram;
  private readonly vertexArray: WebGLVertexArrayObject;
  private readonly uniforms: FieldUniforms;
  private coastTexture: WebGLTexture;
  private landTexture: WebGLTexture;
  private seaTexture: WebGLTexture;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.program = createGpuProgram(gl, BOUNDARY_FIELD_VERTEX_SHADER, BOUNDARY_FIELD_FRAGMENT_SHADER);
    const vertexArray = gl.createVertexArray();
    if (!vertexArray) throw new Error(t("error.boundaryFieldVertexArray"));
    this.vertexArray = vertexArray;
    this.uniforms = createUniforms(gl, this.program);
    this.coastTexture = createBoundaryFieldTexture(gl);
    this.landTexture = createBoundaryFieldTexture(gl);
    this.seaTexture = createBoundaryFieldTexture(gl);
  }

  setGeometry(fields: BoundaryDistanceFields): void {
    uploadBoundaryFieldTexture(this.gl, this.coastTexture, fields.coast);
    uploadBoundaryFieldTexture(this.gl, this.landTexture, fields.land);
    uploadBoundaryFieldTexture(this.gl, this.seaTexture, fields.sea);
  }

  draw(map: MapDocument, zoom: number, pan: Point, viewport: { width: number; height: number }, dpr: number): void {
    const { gl, uniforms } = this;
    const style = map.style;
    const coastEffects = coastEffectRenderMetrics(style, zoom);
    const layerOpacity = 1;
    const colors = [
      parseBoundaryColor(style.coastShadowColor, 1),
      parseBoundaryColor(style.coastGlowColor, 1),
      parseBoundaryColor(style.coastGlowColor, 1),
      parseBoundaryColor(style.borderColor, 1),
      parseBoundaryColor(style.seaBorderColor, 1),
      parseBoundaryColor(style.coastColor, 1)
    ].flat();
    const widths = [
      coastEffects.shadowDiameter,
      coastEffects.glowWideDiameter,
      coastEffects.glowDiameter,
      style.borderWidth,
      style.seaBorderWidth,
      style.coastWidth
    ];
    const opacities = [
      style.coastShadowOpacity * layerOpacity,
      style.coastGlowOpacity * 0.6 * layerOpacity,
      style.coastGlowOpacity * layerOpacity,
      0.62 * layerOpacity,
      0.62 * layerOpacity,
      0.96 * layerOpacity
    ];
    const enabled = [
      style.coastShadowEnabled ? 1 : 0,
      style.coastGlowEnabled ? 1 : 0,
      style.coastGlowEnabled ? 1 : 0,
      1,
      1,
      1
    ];
    const glowSide = style.coastGlowPlacement === "inner" ? 1 : -1;
    const effectSides = [-1, glowSide, glowSide];
    const effectOffsets = [coastEffects.shadowOffset, coastEffects.glowOffset, coastEffects.glowOffset];
    const gradient = style.coastEffectMode === "gradient" ? 1 : 0;

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vertexArray);
    bindTexture(gl, this.coastTexture, uniforms.coastField, 0);
    bindTexture(gl, this.landTexture, uniforms.landField, 1);
    bindTexture(gl, this.seaTexture, uniforms.seaField, 2);
    gl.uniform2f(uniforms.viewport, viewport.width, viewport.height);
    gl.uniform2f(uniforms.mapSize, map.width, map.height);
    gl.uniform2f(uniforms.pan, pan.x, pan.y);
    gl.uniform1f(uniforms.zoom, zoom);
    gl.uniform1f(uniforms.dpr, dpr);
    gl.uniform1f(uniforms.clipInternal, map.nativeVisuals ? 0 : 1);
    gl.uniform4fv(uniforms.colors, colors);
    gl.uniform1fv(uniforms.widths, widths);
    gl.uniform1fv(uniforms.opacities, opacities);
    gl.uniform1fv(uniforms.enabled, enabled);
    gl.uniform1fv(uniforms.effectSides, effectSides);
    gl.uniform1fv(uniforms.effectOffsets, effectOffsets);
    gl.uniform1fv(uniforms.effectGradients, [gradient, gradient, gradient]);
    gl.uniform4f(
      uniforms.internalDash,
      style.internalDashLength,
      style.internalDashGap,
      style.seaInternalDashLength,
      style.seaInternalDashGap
    );
    gl.uniform3f(
      uniforms.dashed,
      style.borderLineStyle === "dashed" ? 1 : 0,
      style.seaBorderLineStyle === "dashed" ? 1 : 0,
      style.coastLineStyle === "dashed" ? 1 : 0
    );
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.gl.deleteTexture(this.coastTexture);
    this.gl.deleteTexture(this.landTexture);
    this.gl.deleteTexture(this.seaTexture);
    this.gl.deleteVertexArray(this.vertexArray);
    this.gl.deleteProgram(this.program);
  }
}

function createUniforms(gl: WebGL2RenderingContext, program: WebGLProgram): FieldUniforms {
  return {
    coastField: requireUniform(gl, program, "u_coastField"),
    landField: requireUniform(gl, program, "u_landField"),
    seaField: requireUniform(gl, program, "u_seaField"),
    viewport: requireUniform(gl, program, "u_viewport"),
    mapSize: requireUniform(gl, program, "u_mapSize"),
    pan: requireUniform(gl, program, "u_pan"),
    zoom: requireUniform(gl, program, "u_zoom"),
    dpr: requireUniform(gl, program, "u_dpr"),
    colors: requireUniform(gl, program, "u_colors[0]"),
    widths: requireUniform(gl, program, "u_widths[0]"),
    opacities: requireUniform(gl, program, "u_opacities[0]"),
    enabled: requireUniform(gl, program, "u_enabled[0]"),
    effectSides: requireUniform(gl, program, "u_effectSides[0]"),
    effectOffsets: requireUniform(gl, program, "u_effectOffsets[0]"),
    effectGradients: requireUniform(gl, program, "u_effectGradients[0]"),
    internalDash: requireUniform(gl, program, "u_internalDash"),
    dashed: requireUniform(gl, program, "u_dashed"),
    clipInternal: requireUniform(gl, program, "u_clipInternal")
  };
}

function bindTexture(
  gl: WebGL2RenderingContext,
  texture: WebGLTexture,
  location: WebGLUniformLocation,
  unit: number
): void {
  gl.activeTexture(gl.TEXTURE0 + unit);
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.uniform1i(location, unit);
}

function requireUniform(gl: WebGL2RenderingContext, program: WebGLProgram, name: string): WebGLUniformLocation {
  const location = gl.getUniformLocation(program, name);
  if (location === null) throw new Error(t("error.boundaryUniformMissing", { name }));
  return location;
}
