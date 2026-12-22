import { COAST_EFFECT_MASK_OVERLAP_PX } from "./coast-effect-render-metrics";

export const BOUNDARY_FIELD_VERTEX_SHADER = `#version 300 es
precision highp float;

const vec2 POSITIONS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2(3.0, -1.0),
  vec2(-1.0, 3.0)
);

void main() {
  gl_Position = vec4(POSITIONS[gl_VertexID], 0.0, 1.0);
}
`;

export const BOUNDARY_FIELD_FRAGMENT_SHADER = `#version 300 es
precision highp float;

uniform sampler2D u_coastField;
uniform sampler2D u_landField;
uniform sampler2D u_seaField;
uniform vec2 u_viewport;
uniform vec2 u_mapSize;
uniform vec2 u_pan;
uniform float u_zoom;
uniform float u_dpr;
uniform vec4 u_colors[6];
uniform float u_widths[6];
uniform float u_opacities[6];
uniform float u_enabled[6];
uniform float u_effectSides[3];
uniform float u_effectOffsets[3];
uniform float u_effectGradients[3];
uniform vec4 u_internalDash;
uniform vec3 u_dashed;
uniform float u_clipInternal;

out vec4 outputColor;

float lineAlpha(float distanceInMap, float width) {
  float distanceInScreen = distanceInMap * u_zoom;
  float edge = max(fwidth(distanceInScreen), 0.7 / u_dpr);
  return 1.0 - smoothstep(width * 0.5 - edge, width * 0.5 + edge, distanceInScreen);
}

float coastEffectAlpha(float signedDistanceInMap, float width, float offset, float side, float gradient) {
  float signedDistanceInScreen = signedDistanceInMap * u_zoom * side;
  float sideEdge = max(fwidth(signedDistanceInScreen), 0.7 / u_dpr);
  float maskEdge = -${COAST_EFFECT_MASK_OVERLAP_PX} / u_dpr;
  float sideMask = smoothstep(maskEdge - sideEdge, maskEdge + sideEdge, signedDistanceInScreen);
  float distanceFromCenter = abs(signedDistanceInScreen - offset);
  float edge = max(fwidth(distanceFromCenter), 0.7 / u_dpr);
  float band = 1.0 - smoothstep(width * 0.5 - edge, width * 0.5 + edge, distanceFromCenter);
  float outerEdge = max(0.0001, offset + width * 0.5);
  float outwardFade = 1.0 - smoothstep(0.0, outerEdge, max(0.0, signedDistanceInScreen));
  return sideMask * mix(band, outwardFade, gradient);
}

float dashAlpha(float alongInMap, float dashed, vec2 dash) {
  if (dashed < 0.5) return 1.0;
  if (alongInMap < 0.0) return 1.0;
  float period = max(1.0, dash.x + dash.y);
  float phase = mod(alongInMap * u_zoom, period);
  float edge = max(fwidth(phase), 0.7 / u_dpr);
  return 1.0 - smoothstep(dash.x - edge, dash.x + edge, phase);
}

void composite(inout vec4 target, vec3 color, float alpha) {
  target.rgb = color * alpha + target.rgb * (1.0 - alpha);
  target.a = alpha + target.a * (1.0 - alpha);
}

void main() {
  vec2 screen = vec2(gl_FragCoord.x / u_dpr, u_viewport.y - gl_FragCoord.y / u_dpr);
  vec2 mapPoint = (screen - u_pan) / u_zoom;
  if (mapPoint.x < 0.0 || mapPoint.y < 0.0 || mapPoint.x > u_mapSize.x || mapPoint.y > u_mapSize.y) discard;
  vec2 uv = mapPoint / u_mapSize;
  vec2 coast = texture(u_coastField, uv).rg;
  vec2 land = texture(u_landField, uv).rg;
  vec2 sea = texture(u_seaField, uv).rg;
  float coastDistance = coast.r * u_zoom;
  float coastEdge = max(fwidth(coastDistance), 0.7 / u_dpr);
  float landMask = smoothstep(-coastEdge, coastEdge, coastDistance);
  vec4 result = vec4(0.0);

  float alpha = coastEffectAlpha(coast.r, u_widths[0], u_effectOffsets[0], u_effectSides[0], u_effectGradients[0]) * u_opacities[0] * u_enabled[0];
  composite(result, u_colors[0].rgb, alpha);
  alpha = coastEffectAlpha(coast.r, u_widths[1], u_effectOffsets[1], u_effectSides[1], u_effectGradients[1]) * u_opacities[1] * u_enabled[1];
  composite(result, u_colors[1].rgb, alpha);
  alpha = coastEffectAlpha(coast.r, u_widths[2], u_effectOffsets[2], u_effectSides[2], u_effectGradients[2]) * u_opacities[2] * u_enabled[2];
  composite(result, u_colors[2].rgb, alpha);
  alpha = mix(1.0, landMask, u_clipInternal) * lineAlpha(land.r, u_widths[3]) * dashAlpha(land.g, u_dashed.x, u_internalDash.xy) * u_opacities[3] * u_enabled[3];
  composite(result, u_colors[3].rgb, alpha);
  alpha = mix(1.0, 1.0 - landMask, u_clipInternal) * lineAlpha(sea.r, u_widths[4]) * dashAlpha(sea.g, u_dashed.y, u_internalDash.zw) * u_opacities[4] * u_enabled[4];
  composite(result, u_colors[4].rgb, alpha);
  alpha = lineAlpha(abs(coast.r), u_widths[5]) * dashAlpha(coast.g, u_dashed.z, u_internalDash.xy) * u_opacities[5] * u_enabled[5];
  composite(result, u_colors[5].rgb, alpha);

  if (result.a <= 0.001) discard;
  outputColor = result;
}
`;
