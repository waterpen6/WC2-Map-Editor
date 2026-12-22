import { t } from "@wc2/i18n";
import { COAST_EFFECT_MASK_OVERLAP_PX } from "./coast-effect-render-metrics";

export const BOUNDARY_VERTEX_SHADER = `#version 300 es
precision highp float;

layout(location = 0) in vec2 a_corner;
layout(location = 1) in vec2 a_start;
layout(location = 2) in vec2 a_end;
layout(location = 3) in float a_along;
layout(location = 4) in float a_endpointFlags;
layout(location = 5) in float a_pathLength;

uniform vec2 u_viewport;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_width;
uniform float u_side;
uniform float u_offset;

out vec2 v_local;
flat out float v_length;
flat out float v_along;
flat out vec2 v_startMap;
flat out vec2 v_endMap;
flat out float v_endpointFlags;
flat out float v_pathLength;

void main() {
  vec2 start = a_start * u_zoom + u_pan;
  vec2 end = a_end * u_zoom + u_pan;
  vec2 delta = end - start;
  float segmentLength = max(length(delta), 0.0001);
  vec2 direction = delta / segmentLength;
  vec2 normal = vec2(-direction.y, direction.x);
  float padding = u_width * 0.5 + abs(u_offset) + 1.5;
  float localX = mix(-padding, segmentLength + padding, a_corner.x);
  float localY = a_corner.y * padding;
  vec2 screen = start + direction * localX + normal * localY;
  vec2 ndc = vec2(screen.x / u_viewport.x * 2.0 - 1.0, 1.0 - screen.y / u_viewport.y * 2.0);
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_local = vec2(localX, localY);
  v_length = segmentLength;
  v_along = a_along * u_zoom;
  v_startMap = a_start;
  v_endMap = a_end;
  v_endpointFlags = a_endpointFlags;
  v_pathLength = a_pathLength * u_zoom;
}
`;

export const BOUNDARY_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform vec4 u_color;
uniform float u_width;
uniform float u_side;
uniform float u_offset;
uniform float u_gradient;
uniform sampler2D u_coastField;
uniform sampler2D u_terrainMask;
uniform vec4 u_terrainMaskBounds;
uniform vec2 u_viewport;
uniform vec2 u_mapSize;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_hasCoastField;
uniform float u_hasTerrainMask;
uniform float u_dashLength;
uniform float u_dashGap;
uniform float u_dashed;
uniform float u_dpr;
uniform float u_clipTerrain;

in vec2 v_local;
flat in float v_length;
flat in float v_along;
flat in vec2 v_startMap;
flat in vec2 v_endMap;
flat in float v_endpointFlags;
flat in float v_pathLength;
out vec4 outputColor;

void main() {
  float centerX = clamp(v_local.x, 0.0, v_length);
  vec2 screen = vec2(gl_FragCoord.x / u_dpr, u_viewport.y - gl_FragCoord.y / u_dpr);
  vec2 mapPoint = (screen - u_pan) / u_zoom;
  if (mapPoint.x < 0.0 || mapPoint.y < 0.0 || mapPoint.x > u_mapSize.x || mapPoint.y > u_mapSize.y) discard;
  float boundaryTerrainMask = 1.0;
  if (abs(u_clipTerrain) > 0.5) {
    if (u_hasTerrainMask > 0.5) {
      vec2 maskUv = (mapPoint - u_terrainMaskBounds.xy) / u_terrainMaskBounds.zw;
      maskUv.y = 1.0 - maskUv.y;
      float landMask = texture(u_terrainMask, maskUv).a;
      boundaryTerrainMask = u_clipTerrain > 0.0 ? landMask : 1.0 - landMask;
    } else if (u_hasCoastField > 0.5) {
      float coastDistance = texture(u_coastField, mapPoint / u_mapSize).r * u_zoom;
      float coastEdge = max(fwidth(coastDistance), 0.7 / u_dpr);
      boundaryTerrainMask = smoothstep(-coastEdge, coastEdge, coastDistance * u_clipTerrain);
    }
  }
  float terrainSideMask = 1.0;
  if (abs(u_side) > 0.5) {
    if (u_hasTerrainMask > 0.5) {
      vec2 screen = vec2(gl_FragCoord.x / u_dpr, u_viewport.y - gl_FragCoord.y / u_dpr);
      vec2 mapPoint = (screen - u_pan) / u_zoom;
      vec2 maskUv = (mapPoint - u_terrainMaskBounds.xy) / u_terrainMaskBounds.zw;
      maskUv.y = 1.0 - maskUv.y;
      float landMask = texture(u_terrainMask, maskUv).a;
      float requestedSideMask = u_side > 0.0 ? landMask : 1.0 - landMask;
      terrainSideMask = smoothstep(0.02, 0.5, requestedSideMask);
    } else if (u_hasCoastField > 0.5) {
      vec2 screen = vec2(gl_FragCoord.x / u_dpr, u_viewport.y - gl_FragCoord.y / u_dpr);
      vec2 mapPoint = (screen - u_pan) / u_zoom;
      if (mapPoint.x < 0.0 || mapPoint.y < 0.0 || mapPoint.x > u_mapSize.x || mapPoint.y > u_mapSize.y) discard;
      float lineRatio = clamp(centerX / max(v_length, 0.0001), 0.0, 1.0);
      vec2 lineMapPoint = mix(v_startMap, v_endMap, lineRatio);
      float fieldDistance = texture(u_coastField, mapPoint / u_mapSize).r;
      float lineFieldDistance = texture(u_coastField, lineMapPoint / u_mapSize).r;
      float correctedFieldSideDistance = (fieldDistance - lineFieldDistance) * u_side;
      float localSideDistance = v_local.y * u_side / max(u_zoom, 0.0001);
      vec2 fieldSize = vec2(textureSize(u_coastField, 0));
      float fieldTexelScreenSize = max(u_mapSize.x / fieldSize.x, u_mapSize.y / fieldSize.y) * u_zoom;
      float fieldBlendStart = max(2.0, u_width * 0.5);
      float fieldBlendEnd = max(4.0, u_width);
      float fieldWeight = 1.0 - smoothstep(fieldBlendStart, fieldBlendEnd, fieldTexelScreenSize);
      float terrainSideDistance = mix(
        localSideDistance,
        min(correctedFieldSideDistance, localSideDistance),
        fieldWeight
      );
      float fieldEdge = max(fwidth(terrainSideDistance), 0.7 / (u_dpr * max(u_zoom, 0.0001)));
      float fieldMaskEdge = -${COAST_EFFECT_MASK_OVERLAP_PX} / (u_dpr * max(u_zoom, 0.0001));
      terrainSideMask = smoothstep(fieldMaskEdge - fieldEdge, fieldMaskEdge + fieldEdge, terrainSideDistance);
    } else {
      float localSideDistance = v_local.y * u_side;
      float localSideEdge = max(fwidth(localSideDistance), 0.7 / u_dpr);
      float localMaskEdge = -${COAST_EFFECT_MASK_OVERLAP_PX} / u_dpr;
      terrainSideMask = smoothstep(localMaskEdge - localSideEdge, localMaskEdge + localSideEdge, localSideDistance);
    }
  }
  float distanceToLine = length(v_local - vec2(centerX, u_side * u_offset));
  float edge = max(fwidth(distanceToLine), 0.7 / u_dpr);
  float strokeAlpha = 1.0 - smoothstep(u_width * 0.5 - edge, u_width * 0.5 + edge, distanceToLine);
  float alpha = boundaryTerrainMask * terrainSideMask * strokeAlpha;
  if (u_gradient > 0.5 && abs(u_side) > 0.5) {
    float distanceToCoast = length(v_local - vec2(centerX, 0.0));
    float outerEdge = max(0.0001, u_offset + u_width * 0.5);
    alpha = terrainSideMask * (1.0 - smoothstep(0.0, outerEdge, distanceToCoast));
  }
  if (u_dashed > 0.5) {
    float period = max(1.0, u_dashLength + u_dashGap);
    float phase = mod(v_along + centerX, period);
    float dashEdge = max(fwidth(phase), 0.7 / u_dpr);
    float dashMask = 1.0 - smoothstep(u_dashLength - dashEdge, u_dashLength + dashEdge, phase);
    float endpointMask = 0.0;
    float terminalLength = max(u_width, u_dashGap + u_width * 0.5);
    if (v_pathLength >= 0.0) {
      float along = v_along + centerX;
      float terminalDistance = v_pathLength + terminalLength;
      if (mod(floor(v_endpointFlags / 4.0), 2.0) > 0.5) terminalDistance = min(terminalDistance, along);
      if (mod(floor(v_endpointFlags / 8.0), 2.0) > 0.5) terminalDistance = min(terminalDistance, v_pathLength - along);
      endpointMask = 1.0 - smoothstep(terminalLength - edge, terminalLength + edge, terminalDistance);
    }
    if (mod(v_endpointFlags, 2.0) > 0.5) {
      float startDistance = length(v_local - vec2(0.0, u_side * u_offset));
      endpointMask = max(endpointMask, 1.0 - smoothstep(u_width * 0.5 - edge, u_width * 0.5 + edge, startDistance));
      endpointMask = max(endpointMask, 1.0 - smoothstep(terminalLength - edge, terminalLength + edge, centerX));
    }
    if (mod(floor(v_endpointFlags / 2.0), 2.0) > 0.5) {
      float endDistance = length(v_local - vec2(v_length, u_side * u_offset));
      endpointMask = max(endpointMask, 1.0 - smoothstep(u_width * 0.5 - edge, u_width * 0.5 + edge, endDistance));
      endpointMask = max(endpointMask, 1.0 - smoothstep(terminalLength - edge, terminalLength + edge, v_length - centerX));
    }
    alpha *= max(dashMask, endpointMask);
  }
  if (alpha <= 0.001) discard;
  float finalAlpha = u_color.a * alpha;
  outputColor = vec4(u_color.rgb * finalAlpha, finalAlpha);
}
`;

export function createBoundaryProgram(gl: WebGL2RenderingContext): WebGLProgram {
  return createGpuProgram(gl, BOUNDARY_VERTEX_SHADER, BOUNDARY_FRAGMENT_SHADER);
}

export function createGpuProgram(
  gl: WebGL2RenderingContext,
  vertexSource: string,
  fragmentSource: string
): WebGLProgram {
  const vertex = compileShader(gl, gl.VERTEX_SHADER, vertexSource);
  const fragment = compileShader(gl, gl.FRAGMENT_SHADER, fragmentSource);
  const program = gl.createProgram();
  if (!program) throw new Error(t("error.boundaryProgramCreate"));
  gl.attachShader(program, vertex);
  gl.attachShader(program, fragment);
  gl.linkProgram(program);
  gl.deleteShader(vertex);
  gl.deleteShader(fragment);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const detail = gl.getProgramInfoLog(program) || "unknown";
    gl.deleteProgram(program);
    throw new Error(t("error.boundaryProgramLink", { detail }));
  }
  return program;
}

export function parseBoundaryColor(value: string, alpha: number): [number, number, number, number] {
  const normalized = value.replace("#", "");
  const expanded = normalized.length === 3
    ? normalized.split("").map((part) => `${part}${part}`).join("")
    : normalized;
  const parsed = Number.parseInt(expanded, 16);
  if (!Number.isFinite(parsed)) return [0.5, 0.5, 0.5, alpha];
  return [((parsed >> 16) & 255) / 255, ((parsed >> 8) & 255) / 255, (parsed & 255) / 255, alpha];
}

function compileShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(t("error.boundaryShaderCreate"));
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const detail = gl.getShaderInfoLog(shader) || "unknown";
    gl.deleteShader(shader);
    throw new Error(t("error.boundaryShaderCompile", { detail }));
  }
  return shader;
}
