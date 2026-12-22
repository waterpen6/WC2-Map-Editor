export const AREA_EFFECTS_VERTEX_SHADER = `#version 300 es
const vec2 POSITIONS[3] = vec2[3](
  vec2(-1.0, -1.0),
  vec2(3.0, -1.0),
  vec2(-1.0, 3.0)
);

void main() {
  gl_Position = vec4(POSITIONS[gl_VertexID], 0.0, 1.0);
}
`;

export const AREA_EFFECTS_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;

uniform sampler2D uSource;
uniform highp isampler2D uAreaIds;
uniform sampler2D uEffects;
uniform ivec2 uSize;
uniform ivec2 uOutputSize;
uniform int uEffectRows;
uniform vec2 uCellOrigin;
uniform float uCellStep;
uniform int uOverrideTexel;
uniform int uOverrideComponent;
uniform float uOverrideValue;
out vec4 outColor;

ivec2 sourceCell(ivec2 cell) {
  return ivec2(floor((vec2(cell) - uCellOrigin) / uCellStep));
}

int areaIdAt(ivec2 cell) {
  ivec2 sampleCell = sourceCell(cell);
  if (sampleCell.x < 0 || sampleCell.y < 0 || sampleCell.x >= uSize.x || sampleCell.y >= uSize.y) return -1;
  return texelFetch(uAreaIds, sampleCell, 0).r;
}

vec4 sourcePixel(ivec2 cell) {
  return texelFetch(uSource, clamp(sourceCell(cell), ivec2(0), uSize - 1), 0);
}

vec4 effectAt(int areaId, int parameter) {
  return texelFetch(uEffects, ivec2(areaId / uEffectRows * 6 + parameter, areaId % uEffectRows), 0);
}

vec4 sourceAt(ivec2 cell, int areaId, ivec2 fallbackCell) {
  if (areaIdAt(cell) != areaId) return sourcePixel(fallbackCell);
  return sourcePixel(cell);
}

float randomValue(ivec2 cell, int seed) {
  return fract(sin(dot(vec3(vec2(cell), float(seed)), vec3(12.9898, 78.233, 37.719))) * 43758.5453);
}

vec3 neighborhoodAverage(ivec2 center, int areaId, int radius) {
  vec3 sum = vec3(0.0);
  float count = 0.0;
  for (int y = -3; y <= 3; y += 1) {
    for (int x = -3; x <= 3; x += 1) {
      if (abs(x) > radius || abs(y) > radius) continue;
      ivec2 candidate = center + ivec2(x, y);
      if (areaIdAt(candidate) != areaId) continue;
      sum += sourcePixel(candidate).rgb;
      count += 1.0;
    }
  }
  return count > 0.0 ? sum / count : sourcePixel(center).rgb;
}

vec3 neighborhoodAverageRadiusOne(ivec2 center, int areaId) {
  vec3 sum = vec3(0.0);
  float count = 0.0;
  for (int y = -1; y <= 1; y += 1) {
    for (int x = -1; x <= 1; x += 1) {
      ivec2 candidate = center + ivec2(x, y);
      if (areaIdAt(candidate) != areaId) continue;
      sum += sourcePixel(candidate).rgb;
      count += 1.0;
    }
  }
  return count > 0.0 ? sum / count : sourcePixel(center).rgb;
}

ivec2 transformedCell(ivec2 cell, int areaId, vec4 distortion, vec4 boundsAndStretch, float stretch) {
  if (dot(abs(distortion), vec4(1.0)) <= 0.0001 && abs(stretch) <= 0.0001) return cell;
  vec2 center = (boundsAndStretch.xy + boundsAndStretch.zw) * 0.5;
  vec2 source = vec2(cell);
  source.x = center.x + (source.x - center.x) / max(0.2, 1.0 + stretch * 0.75);
  source.y = center.y + (source.y - center.y) / max(0.2, 1.0 - distortion.z * 0.72);
  source.x += sin(float(cell.y) * 0.42) * distortion.x * 5.0;
  float distanceToCenter = distance(vec2(cell), center);
  source += vec2(sin(distanceToCenter * 0.7), cos(distanceToCenter * 0.7)) * distortion.y * 4.0;
  source.x += (randomValue(cell, areaId) - 0.5) * distortion.w * 7.0;
  source.y += (randomValue(cell.yx, areaId + 17) - 0.5) * distortion.w * 7.0;
  ivec2 candidate = ivec2(round(source));
  return areaIdAt(candidate) == areaId ? candidate : cell;
}

void main() {
  ivec2 outputCell = ivec2(int(gl_FragCoord.x), uOutputSize.y - 1 - int(gl_FragCoord.y));
  vec2 sourcePosition = (vec2(outputCell) + 0.5) * vec2(uSize) / vec2(uOutputSize) - 0.5;
  ivec2 cell = ivec2(floor(uCellOrigin + (sourcePosition + 0.5) * uCellStep));
  int areaId = areaIdAt(cell);
  if (areaId < 0) {
    outColor = sourcePixel(cell);
    return;
  }

  vec4 basic = effectAt(areaId, 0);
  vec4 detail = effectAt(areaId, 1);
  vec4 artistic = effectAt(areaId, 2);
  vec4 distortion = effectAt(areaId, 3);
  vec4 transform = effectAt(areaId, 4);
  if (transform.a > 0.5) {
    if (uOverrideTexel == 0) basic[uOverrideComponent] = uOverrideValue;
    else if (uOverrideTexel == 1) detail[uOverrideComponent] = uOverrideValue;
    else if (uOverrideTexel == 2) artistic[uOverrideComponent] = uOverrideValue;
    else if (uOverrideTexel == 3) distortion[uOverrideComponent] = uOverrideValue;
    else if (uOverrideTexel == 4) transform[uOverrideComponent] = uOverrideValue;
  }
  vec4 bounds = effectAt(areaId, 5);
  ivec2 sampledCell = transformedCell(cell, areaId, distortion, bounds, transform.r);
  vec4 sampled = sourcePixel(sampledCell);
  vec3 color = sampled.rgb;
  int blurRadius = min(3, int(floor(basic.w / 8.0 + 0.5)));
  if (blurRadius > 0) color = neighborhoodAverage(sampledCell, areaId, blurRadius);

  if (detail.x > 0.0 || artistic.y > 0.0 || detail.w > 0.0 || artistic.z > 0.0) {
    vec3 neighbors = neighborhoodAverageRadiusOne(sampledCell, areaId);
    vec3 edgeDetail = color - neighbors;
    color += edgeDetail * detail.x * 2.2;
    color = mix(color, vec3(0.5) + edgeDetail * 2.0, artistic.y);
    vec3 offset = sourceAt(sampledCell + ivec2(-1, -1), areaId, sampledCell).rgb;
    float embossed = 0.5 + dot(color - offset, vec3(0.333333));
    color = mix(color, vec3(embossed), detail.w);
    float edge = min(1.0, dot(abs(edgeDetail), vec3(1.0)) / 0.2824);
    float levels = 4.0 + round((1.0 - artistic.z) * 12.0);
    vec3 posterized = round(color * levels) / levels * (1.0 - edge * 0.25);
    color = mix(color, posterized, artistic.z);
  }

  color *= exp2(basic.z);
  color = (color - 0.5) * basic.y + 0.5;
  if (detail.y > 0.0 || detail.z > 0.0) {
    float grain = randomValue(cell, areaId) - 0.5;
    color += grain * detail.y * 0.3765;
    if (detail.z > 0.0 && abs(grain) > 0.48 - detail.z * 0.22) {
      color = mix(color, vec3(grain > 0.0 ? 0.902 : 0.133), detail.z * 0.8);
    }
  }
  if (artistic.x > 0.0) {
    float spacing = 2.0 + round(artistic.x * 5.0);
    float centerDistance = length(mod(vec2(cell), spacing) - spacing * 0.5);
    float dotValue = centerDistance <= spacing * 0.32 ? 1.12 : 0.82;
    color = mix(color, color * dotValue, artistic.x);
  }
  if (artistic.w > 0.0) {
    vec3 offset = sourceAt(sampledCell + ivec2(-2, 2), areaId, sampledCell).rgb;
    color = mix(color, offset * 0.72, artistic.w * 0.65);
  }
  outColor = vec4(clamp(color, 0.0, 1.0), sampled.a * basic.x);
}
`;
