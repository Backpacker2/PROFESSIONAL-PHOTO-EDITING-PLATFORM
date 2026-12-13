/**
 * GLSL ES 3.00 shaders of the WebGL2 renderer.
 *
 * Each pass is a translation of the matching TypeScript function in ../pipeline:
 *   geometryLinear  ← cpuRenderer.geometryAndLinearPass (geometry.ts, pixelOps.linearStage)
 *   noiseReduction  ← cpuRenderer.noiseReductionPass
 *   darkDownsample  ← cpuRenderer.darkChannel (block minimum)
 *   lumaDownsample  ← filters.downsampleLuma
 *   blurPlane       ← filters.gaussianBlurPlane (one direction per draw)
 *   tone            ← pixelOps.toneStage
 *   color           ← pixelOps.colorStage
 *   maskComponent   ← maskOps.componentWeight + combineWeight (one draw per component)
 *   localAdjust     ← maskOps.maskWeight + localAdjust (one draw per mask)
 *   final           ← pixelOps.finalStage (+ noise.ts)
 *   lightDown/blurRgb/creative ← creative.ts
 *   backgroundDown/background  ← background.ts
 *   display         ← convert.encodedWorkingTo8 colour conversion
 * All neighbourhood reads use texelFetch with explicit clamping, so results do not depend on
 * GPU texture filtering.
 */

export const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
out vec2 v_uv;
void main() {
  v_uv = a_position * 0.5 + 0.5;
  gl_Position = vec4(a_position, 0.0, 1.0);
}`;

const HEADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
out vec4 outColor;
`;

const COMMON = `
// Window renders (GlRenderer.render with a window): the targets hold the output pixels from
// u_origin on. Passes read their own texels by window position and add u_origin wherever the
// position in the whole image counts (geometry, masks, vignette, grain, light leak, flare).
// Downsampled planes are cut into blocks counted from the image's corner, so a window holds
// the same blocks as the whole image there: away from its edges a window renders exactly what
// the whole image shows. 0 for whole-image renders.
uniform ivec2 u_origin;

const vec3 LUMA = vec3(0.2627, 0.678, 0.0593);
float luma(vec3 c) { return dot(c, LUMA); }

float encode1(float v) {
  float a = abs(v);
  float e = a <= 0.0031308 ? a * 12.92 : 1.055 * pow(a, 1.0 / 2.4) - 0.055;
  return v < 0.0 ? -e : e;
}
float decode1(float v) {
  float a = abs(v);
  float l = a <= 0.04045 ? a / 12.92 : pow((a + 0.055) / 1.055, 2.4);
  return v < 0.0 ? -l : l;
}
vec3 encode3(vec3 v) { return vec3(encode1(v.r), encode1(v.g), encode1(v.b)); }
vec3 decode3(vec3 v) { return vec3(decode1(v.r), decode1(v.g), decode1(v.b)); }

float smoothstep1(float e0, float e1, float x) {
  float t = clamp((x - e0) / (e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

ivec2 clampPx(ivec2 p, ivec2 size) { return clamp(p, ivec2(0), size - 1); }

// Bilinear read of channel .r of a plane at continuous pixel coordinates (centres at i + 0.5).
float samplePlane(sampler2D tex, vec2 pos) {
  ivec2 size = textureSize(tex, 0);
  vec2 p = clamp(pos - 0.5, vec2(0.0), vec2(size - 1));
  ivec2 i0 = ivec2(floor(p));
  ivec2 i1 = min(i0 + 1, size - 1);
  vec2 f = p - vec2(i0);
  float a = texelFetch(tex, i0, 0).r;
  float b = texelFetch(tex, ivec2(i1.x, i0.y), 0).r;
  float c = texelFetch(tex, ivec2(i0.x, i1.y), 0).r;
  float d = texelFetch(tex, i1, 0).r;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// First block of a plane downsampled by 'factor' that the window holds. Integer division, as in
// the downsample shaders: float division may be off by an ulp on some GPUs and floor one block low.
vec2 firstBlock(float factor) {
  return vec2(u_origin / int(factor + 0.5));
}
// Plane that was downsampled by 'factor', read at full-resolution pixel 'px'.
float sampleDownsampled(sampler2D tex, float factor, vec2 px) {
  return samplePlane(tex, (px + vec2(u_origin) + 0.5) / factor - firstBlock(factor));
}
`;

// Output pixel → lens-distorted source position, normalised by the half-diagonal R and
// relative to the source centre (geometry.ts mapOutputToSource without the CA scale).
const GEOMETRY = `
uniform vec2 u_outSize;
uniform vec2 u_cropCenter;
uniform vec2 u_cropSize;
// (cos, sin) of the straighten angle, computed on the CPU: GPU sin/cos can be imprecise.
uniform vec2 u_cropRotation;
uniform float u_invH[9];
uniform float u_distK;

vec2 distortedPosition(vec2 o, vec2 srcSize) {
  float R = 0.5 * length(srcSize);
  vec2 c = srcSize * 0.5;
  vec2 l = (o + 0.5 - u_outSize * 0.5) * (u_cropSize / u_outSize);
  float cs = u_cropRotation.x;
  float sn = u_cropRotation.y;
  vec2 t = (u_cropCenter + vec2(cs * l.x - sn * l.y, sn * l.x + cs * l.y) - c) / R;
  float hw = u_invH[6] * t.x + u_invH[7] * t.y + u_invH[8];
  vec2 u = vec2(u_invH[0] * t.x + u_invH[1] * t.y + u_invH[2], u_invH[3] * t.x + u_invH[4] * t.y + u_invH[5]) / hw;
  float dist = 1.0 + u_distK * dot(u, u);
  return u * dist;
}
`;

export const GEOMETRY_LINEAR_SHADER = `${HEADER}${COMMON}${GEOMETRY}
// u_src holds the source from u_srcOrigin on (all of it, or the part a window needs);
// u_srcSize is the size of the whole source.
uniform sampler2D u_src;
uniform vec2 u_srcSize;
uniform vec2 u_srcOrigin;
uniform float u_caR;
uniform float u_caB;
uniform float u_lensVig;
uniform float u_linear[9];

float sampleChannel(vec2 pos, int c) {
  ivec2 size = textureSize(u_src, 0);
  vec2 s = vec2(size);
  vec2 p = clamp(pos - u_srcOrigin - 0.5, vec2(0.0), s - 1.0);
  ivec2 i0 = ivec2(floor(p));
  ivec2 i1 = min(i0 + 1, size - 1);
  vec2 f = p - vec2(i0);
  float a = texelFetch(u_src, i0, 0)[c];
  float b = texelFetch(u_src, ivec2(i1.x, i0.y), 0)[c];
  float d = texelFetch(u_src, ivec2(i0.x, i1.y), 0)[c];
  float e = texelFetch(u_src, i1, 0)[c];
  return mix(mix(a, b, f.x), mix(d, e, f.x), f.y);
}

void main() {
  vec2 o = floor(gl_FragCoord.xy) + vec2(u_origin);
  vec2 srcSize = u_srcSize;
  float R = 0.5 * length(srcSize);
  vec2 c = srcSize * 0.5;
  vec2 d = distortedPosition(o, srcSize);
  float gain = max(0.0, 1.0 + u_lensVig * dot(d, d) * 0.8);
  // Green decides whether the pixel shows the photo; red and blue (shifted by the CA
  // correction) are clamped to the edge, as in cpuRenderer.ts.
  vec2 g = d * R + c;
  bool outside = g.x < -0.5 || g.y < -0.5 || g.x > srcSize.x + 0.5 || g.y > srcSize.y + 0.5;
  vec3 rgb = outside ? vec3(0.0) : vec3(
    sampleChannel(d * u_caR * R + c, 0),
    sampleChannel(g, 1),
    sampleChannel(d * u_caB * R + c, 2)) * gain;
  vec3 lin = vec3(
    u_linear[0] * rgb.r + u_linear[1] * rgb.g + u_linear[2] * rgb.b,
    u_linear[3] * rgb.r + u_linear[4] * rgb.g + u_linear[5] * rgb.b,
    u_linear[6] * rgb.r + u_linear[7] * rgb.g + u_linear[8] * rgb.b);
  outColor = vec4(encode3(max(lin, 0.0)), 1.0);
}`;

export const NOISE_REDUCTION_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform int u_radius;
uniform float u_lumaSigma;
uniform float u_colorSigma;
uniform float u_lumaMix;
uniform float u_colorMix;
uniform float u_colorSpread;
void main() {
  ivec2 size = textureSize(u_img, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(u_img, p, 0).rgb;
  float yc = luma(c);
  float r = float(u_radius);
  float spatial = 2.0 * (r * 0.6 + 0.5) * (r * 0.6 + 0.5);
  float colorSpatial = 2.0 * (r * u_colorSpread + 0.5) * (r * u_colorSpread + 0.5);
  float sy = 0.0, wy = 0.0, wc = 0.0;
  vec3 sc = vec3(0.0);
  for (int dy = -4; dy <= 4; dy++) {
    if (dy < -u_radius || dy > u_radius) continue;
    for (int dx = -4; dx <= 4; dx++) {
      if (dx < -u_radius || dx > u_radius) continue;
      vec3 n = texelFetch(u_img, clampPx(p + ivec2(dx, dy), size), 0).rgb;
      float yn = luma(n);
      float d2 = float(dx * dx + dy * dy);
      float ws = exp(-d2 / spatial);
      float diff = yn - yc;
      float wl = ws * exp(-(diff * diff) / (2.0 * u_lumaSigma * u_lumaSigma));
      float wcol = exp(-d2 / colorSpatial) * exp(-(diff * diff) / (2.0 * u_colorSigma * u_colorSigma));
      sy += yn * wl; wy += wl;
      sc += (n - yn) * wcol; wc += wcol;
    }
  }
  float yOut = yc + (sy / wy - yc) * u_lumaMix;
  vec3 chroma = c - yc;
  outColor = vec4(yOut + chroma + (sc / wc - chroma) * u_colorMix, 1.0);
}`;

export const DARK_DOWNSAMPLE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform int u_factor;
uniform vec3 u_atm;
void main() {
  ivec2 size = textureSize(u_img, 0);
  ivec2 b = ivec2(gl_FragCoord.xy);
  float m = 1e20;
  for (int y = 0; y < 256; y++) {
    if (y >= u_factor) break;
    int yy = (b.y + u_origin.y / u_factor) * u_factor + y - u_origin.y;
    if (yy < 0) continue;
    if (yy >= size.y) break;
    for (int x = 0; x < 256; x++) {
      if (x >= u_factor) break;
      int xx = (b.x + u_origin.x / u_factor) * u_factor + x - u_origin.x;
      if (xx < 0) continue;
      if (xx >= size.x) break;
      vec3 v = decode3(texelFetch(u_img, ivec2(xx, yy), 0).rgb) / u_atm;
      m = min(m, min(v.r, min(v.g, v.b)));
    }
  }
  outColor = vec4(clamp(m, 0.0, 1.0), 0.0, 0.0, 1.0);
}`;

export const LUMA_DOWNSAMPLE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform int u_factor;
void main() {
  ivec2 size = textureSize(u_img, 0);
  ivec2 b = ivec2(gl_FragCoord.xy);
  float sum = 0.0;
  float n = 0.0;
  for (int y = 0; y < 256; y++) {
    if (y >= u_factor) break;
    int yy = (b.y + u_origin.y / u_factor) * u_factor + y - u_origin.y;
    if (yy < 0) continue;
    if (yy >= size.y) break;
    for (int x = 0; x < 256; x++) {
      if (x >= u_factor) break;
      int xx = (b.x + u_origin.x / u_factor) * u_factor + x - u_origin.x;
      if (xx < 0) continue;
      if (xx >= size.x) break;
      sum += luma(texelFetch(u_img, ivec2(xx, yy), 0).rgb);
      n += 1.0;
    }
  }
  outColor = vec4(sum / n, 0.0, 0.0, 1.0);
}`;

export const BLUR_PLANE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_plane;
uniform ivec2 u_dir;
uniform int u_radius;
uniform float u_kernel[49];
void main() {
  ivec2 size = textureSize(u_plane, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  float s = 0.0;
  for (int i = -24; i <= 24; i++) {
    if (i < -u_radius || i > u_radius) continue;
    s += texelFetch(u_plane, clampPx(p + u_dir * i, size), 0).r * u_kernel[i + u_radius];
  }
  outColor = vec4(s, 0.0, 0.0, 1.0);
}`;

export const TONE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_lut;
uniform sampler2D u_dark;
uniform float u_darkFactor;
uniform float u_dehaze;
uniform vec3 u_atm;
const int LUT_SIZE = 4096;
const float MASTER_DOMAIN = 4.0;

float sampleLut(int row, float x, float domain) {
  float pos = clamp(x / domain, 0.0, 1.0) * float(LUT_SIZE - 1);
  int i0 = int(floor(pos));
  int i1 = min(i0 + 1, LUT_SIZE - 1);
  float f = pos - float(i0);
  float a = texelFetch(u_lut, ivec2(i0, row), 0).r;
  float b = texelFetch(u_lut, ivec2(i1, row), 0).r;
  return a + (b - a) * f;
}

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec3 c = texelFetch(u_img, ivec2(px), 0).rgb;
  if (u_dehaze != 0.0) {
    vec3 lin = decode3(c);
    vec3 o;
    if (u_dehaze > 0.0) {
      float dark = sampleDownsampled(u_dark, u_darkFactor, px);
      float t = max(0.15, 1.0 - 0.95 * u_dehaze * dark);
      o = (lin - u_atm) / t + u_atm;
    } else {
      o = lin + (u_atm - lin) * (-u_dehaze * 0.6);
    }
    c = encode3(max(o, 0.0));
  }
  vec3 t = vec3(sampleLut(0, c.r, MASTER_DOMAIN), sampleLut(0, c.g, MASTER_DOMAIN), sampleLut(0, c.b, MASTER_DOMAIN));
  outColor = vec4(sampleLut(1, t.r, 1.0), sampleLut(2, t.g, 1.0), sampleLut(3, t.b, 1.0), 1.0);
}`;

export const COLOR_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_clarityPlane;
uniform sampler2D u_texturePlane;
uniform float u_clarityFactor;
uniform float u_textureFactor;
uniform float u_clarity;
uniform float u_texture;
uniform bool u_hslActive;
uniform float u_hslHue[8];
uniform float u_hslSat[8];
uniform float u_hslLum[8];
// Point Color: 9 floats per swatch (see packPointColors in glRenderer.ts): picked hue,
// saturation, value; hue, saturation and value widths; hue shift (degrees), saturation and
// luminance shift (-1..1).
uniform int u_pointCount;
uniform float u_point[72];
uniform bool u_bw;
uniform float u_bwMix[8];
uniform float u_saturation;
uniform float u_vibrance;
uniform bool u_gradeActive;
uniform vec4 u_gradeS;
uniform vec4 u_gradeM;
uniform vec4 u_gradeH;
uniform vec4 u_gradeG;
uniform float u_gradePivot;
uniform float u_gradeWidth;
uniform float u_shadowTint;

const float BAND_HUES[8] = float[8](0.0, 30.0, 60.0, 120.0, 180.0, 240.0, 270.0, 300.0);

/** Mirrors applyPointColors in pointColor.ts. */
vec3 applyPointColors(vec3 hsv) {
  for (int i = 0; i < 8; i++) {
    if (i >= u_pointCount) break;
    int o = i * 9;
    float dh = abs(mod(hsv.x - u_point[o] + 540.0, 360.0) - 180.0);
    float wh = 1.0 - smoothstep1(u_point[o + 3] * 0.5, u_point[o + 3], dh);
    float ws = 1.0 - smoothstep1(u_point[o + 4] * 0.5, u_point[o + 4], abs(hsv.y - u_point[o + 1]));
    float wv = 1.0 - smoothstep1(u_point[o + 5] * 0.5, u_point[o + 5], abs(hsv.z - u_point[o + 2]));
    float w = wh * ws * wv * smoothstep1(0.03, 0.1, hsv.y);
    hsv.x = mod(hsv.x + w * u_point[o + 6], 360.0);
    hsv.y = clamp(hsv.y * (1.0 + w * u_point[o + 7]), 0.0, 1.0);
    hsv.z = max(0.0, hsv.z * (1.0 + w * u_point[o + 8] * 0.6));
  }
  return hsv;
}

vec3 rgbToHsv(vec3 c) {
  float mx = max(c.r, max(c.g, c.b));
  float mn = min(c.r, min(c.g, c.b));
  float d = mx - mn;
  float h = 0.0;
  if (d > 1e-7) {
    if (mx == c.r) h = (c.g - c.b) / d;
    else if (mx == c.g) h = (c.b - c.r) / d + 2.0;
    else h = (c.r - c.g) / d + 4.0;
    h *= 60.0;
    if (h < 0.0) h += 360.0;
  }
  float s = mx > 1e-7 ? d / mx : 0.0;
  return vec3(h, s, mx);
}

vec3 hsvToRgb(float h, float s, float v) {
  float hh = mod(mod(h, 360.0) + 360.0, 360.0) / 60.0;
  float c = v * s;
  float x = c * (1.0 - abs(mod(hh, 2.0) - 1.0));
  float m = v - c;
  vec3 rgb;
  if (hh < 1.0) rgb = vec3(c, x, 0.0);
  else if (hh < 2.0) rgb = vec3(x, c, 0.0);
  else if (hh < 3.0) rgb = vec3(0.0, c, x);
  else if (hh < 4.0) rgb = vec3(0.0, x, c);
  else if (hh < 5.0) rgb = vec3(x, 0.0, c);
  else rgb = vec3(c, 0.0, x);
  return rgb + m;
}

void bandWeights(float hue, out float w[8]) {
  for (int i = 0; i < 8; i++) w[i] = 0.0;
  bool found = false;
  for (int i = 0; i < 8; i++) {
    float a = BAND_HUES[i];
    float b = i + 1 < 8 ? BAND_HUES[i + 1] : 360.0;
    if (!found && hue >= a && hue < b) {
      float t = (hue - a) / (b - a);
      w[i] = 1.0 - t;
      w[(i + 1) % 8] += t;
      found = true;
    }
  }
  if (!found) w[0] = 1.0;
}

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec3 rgb = texelFetch(u_img, ivec2(px), 0).rgb;

  if (u_clarity != 0.0 || u_texture != 0.0) {
    float y = luma(rgb);
    float mid = 1.0 - (2.0 * y - 1.0) * (2.0 * y - 1.0);
    float cb = u_clarity != 0.0 ? sampleDownsampled(u_clarityPlane, u_clarityFactor, px) : 0.0;
    float tb = u_texture != 0.0 ? sampleDownsampled(u_texturePlane, u_textureFactor, px) : 0.0;
    float y2 = max(0.0, y + u_clarity * (y - cb) * 1.5 * mid + u_texture * (y - tb) * 1.2);
    rgb = y > 1e-4 ? rgb * (y2 / y) : vec3(y2);
  }

  vec3 hsv = rgbToHsv(rgb);
  float w[8];
  bandWeights(hsv.x, w);
  float satWeight = smoothstep1(0.0, 0.25, hsv.y);

  if (u_bw) {
    float y = luma(rgb);
    float mixAmount = 0.0;
    for (int i = 0; i < 8; i++) mixAmount += w[i] * u_bwMix[i];
    rgb = vec3(max(0.0, y * (1.0 + mixAmount * hsv.y * 0.8)));
  } else {
    if (u_hslActive) {
      float dh = 0.0, sf = 1.0, lf = 0.0;
      for (int i = 0; i < 8; i++) {
        dh += w[i] * u_hslHue[i];
        sf += w[i] * u_hslSat[i];
        lf += w[i] * u_hslLum[i];
      }
      float s2 = clamp(hsv.y * sf, 0.0, 1.0);
      float v2 = max(0.0, hsv.z * (1.0 + lf * 0.6 * satWeight * min(1.0, hsv.y * 2.0)));
      rgb = hsvToRgb(hsv.x + dh * satWeight, s2, v2);
    }
    if (u_pointCount > 0) {
      vec3 p = applyPointColors(rgbToHsv(rgb));
      rgb = hsvToRgb(p.x, p.y, p.z);
    }
    if (u_saturation != 0.0 || u_vibrance != 0.0) {
      float y = luma(rgb);
      float sat = max(rgb.r, max(rgb.g, rgb.b)) - min(rgb.r, min(rgb.g, rgb.b));
      float skin = w[1] + w[0] * 0.5;
      float vib = u_vibrance > 0.0
        ? u_vibrance * (1.0 - min(1.0, sat)) * (1.0 - 0.5 * skin)
        : u_vibrance * (1.0 - 0.5 * min(1.0, sat));
      float k = max(0.0, (1.0 + u_saturation) * (1.0 + vib));
      rgb = y + (rgb - y) * k;
    }
  }

  if (u_gradeActive || u_shadowTint != 0.0) {
    float y = luma(rgb);
    float hi = smoothstep1(u_gradePivot - u_gradeWidth, u_gradePivot + u_gradeWidth, y);
    float mid = 1.0 - abs(2.0 * smoothstep1(u_gradePivot - u_gradeWidth * 1.6, u_gradePivot + u_gradeWidth * 1.6, y) - 1.0);
    float wS = (1.0 - hi) * (1.0 - mid * 0.5);
    float wH = hi * (1.0 - mid * 0.5);
    if (u_gradeActive) {
      rgb += (u_gradeS.rgb + u_gradeS.a) * wS;
      rgb += (u_gradeM.rgb + u_gradeM.a) * mid;
      rgb += (u_gradeH.rgb + u_gradeH.a) * wH;
      rgb += (u_gradeG.rgb + u_gradeG.a);
    }
    if (u_shadowTint != 0.0) rgb.g *= 1.0 - u_shadowTint * 0.12 * (1.0 - hi);
  }
  outColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;

export const FINAL_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_sharpPlane;
uniform float u_sharpFactor;
uniform float u_sharpAmount;
uniform float u_sharpDetail;
uniform float u_sharpMasking;
uniform vec2 u_outSize;
uniform float u_vigAmount;
uniform float u_vigMidpoint;
uniform float u_vigRoundness;
uniform float u_vigFeather;
uniform float u_vigHighlights;
uniform float u_grainAmount;
uniform float u_grainSize;
uniform float u_grainRoughness;

float hash2(int x, int y, int seed) {
  uint h = (uint(x) * 0x27d4eb2du) ^ (uint(y) * 0x165667b1u) ^ (uint(seed) * 0x9e3779b9u);
  h = (h ^ (h >> 15u)) * 0x85ebca6bu;
  h = (h ^ (h >> 13u)) * 0xc2b2ae35u;
  h = h ^ (h >> 16u);
  return float(h) / 4294967296.0;
}
float valueNoise(vec2 p, float cell, int seed) {
  vec2 g = p / cell;
  vec2 i = floor(g);
  float fx = smoothstep1(0.0, 1.0, g.x - i.x);
  float fy = smoothstep1(0.0, 1.0, g.y - i.y);
  int ix = int(i.x), iy = int(i.y);
  float a = hash2(ix, iy, seed), b = hash2(ix + 1, iy, seed);
  float c = hash2(ix, iy + 1, seed), d = hash2(ix + 1, iy + 1, seed);
  return (a + (b - a) * fx) * (1.0 - fy) + (c + (d - c) * fx) * fy;
}
float grainNoise(vec2 px, float size, float roughness) {
  float fine = valueNoise(px + 0.5, size, 17);
  float coarse = valueNoise(px + 0.5, size * 2.3, 29);
  float n = fine + (coarse - fine) * (1.0 - roughness) * 0.6;
  return (n - 0.5) * 2.0;
}
float vignetteShape(vec2 px) {
  vec2 q = abs(((px + 0.5) / u_outSize - 0.5) * 2.0);
  float aspect = u_outSize.x / u_outSize.y;
  float ax = 1.0 + (aspect - 1.0) * max(0.0, u_vigRoundness);
  float power = u_vigRoundness < 0.0 ? 2.0 - u_vigRoundness * 6.0 : 2.0;
  float corner = pow(pow(ax, power) + 1.0, 1.0 / power);
  float d = pow(pow(q.x * ax, power) + pow(q.y, power), 1.0 / power) / corner;
  float start = 0.15 + u_vigMidpoint * 0.75;
  float width = 0.05 + u_vigFeather * 0.6;
  return smoothstep1(start - width * 0.5, start + width * 0.5, d);
}

void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec3 rgb = texelFetch(u_img, ivec2(px), 0).rgb;

  if (u_sharpAmount > 0.0) {
    float l = luma(rgb);
    float d = l - sampleDownsampled(u_sharpPlane, u_sharpFactor, px);
    d *= u_sharpDetail + (1.0 - u_sharpDetail) / (1.0 + abs(d) * 30.0);
    float mask = 1.0;
    if (u_sharpMasking > 0.0) {
      float gx = sampleDownsampled(u_sharpPlane, u_sharpFactor, px + vec2(1.0, 0.0)) - sampleDownsampled(u_sharpPlane, u_sharpFactor, px - vec2(1.0, 0.0));
      float gy = sampleDownsampled(u_sharpPlane, u_sharpFactor, px + vec2(0.0, 1.0)) - sampleDownsampled(u_sharpPlane, u_sharpFactor, px - vec2(0.0, 1.0));
      mask = smoothstep1(u_sharpMasking * 0.06, u_sharpMasking * 0.06 + 0.03, length(vec2(gx, gy)));
    }
    rgb += d * u_sharpAmount * mask;
  }

  if (u_vigAmount != 0.0) {
    float t = vignetteShape(px + vec2(u_origin));
    float l = luma(rgb);
    if (u_vigAmount < 0.0) {
      float k = 1.0 + u_vigAmount * t;
      k += (1.0 - k) * u_vigHighlights * smoothstep1(0.5, 1.0, l);
      rgb *= k;
    } else {
      rgb += (1.0 - rgb) * (u_vigAmount * t * 0.8);
    }
  }

  if (u_grainAmount > 0.0) {
    float l = luma(rgb);
    float weight = 0.3 + 0.7 * 4.0 * l * (1.0 - l);
    rgb += grainNoise(px + vec2(u_origin), u_grainSize, u_grainRoughness) * u_grainAmount * 0.09 * weight;
  }
  outColor = vec4(clamp(rgb, 0.0, 1.0), 1.0);
}`;

/**
 * Converts encoded working values to the display/output space. Optionally flips Y for canvases.
 * Transparent parts (removed background) are shown over a checkerboard (convert.ts encodedWorkingTo8).
 */
export const DISPLAY_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform float u_toOutput[9];
uniform bool u_flipY;
uniform float u_checkerCell;
// The part of u_img drawn (all of it, or the middle of a padded window).
uniform ivec2 u_rectOrigin;
uniform ivec2 u_rectSize;
void main() {
  ivec2 p = ivec2(gl_FragCoord.xy);
  if (u_flipY) p.y = u_rectSize.y - 1 - p.y;
  p += u_rectOrigin;
  vec4 texel = texelFetch(u_img, p, 0);
  vec3 l = decode3(texel.rgb);
  vec3 o = vec3(
    u_toOutput[0] * l.r + u_toOutput[1] * l.g + u_toOutput[2] * l.b,
    u_toOutput[3] * l.r + u_toOutput[4] * l.g + u_toOutput[5] * l.b,
    u_toOutput[6] * l.r + u_toOutput[7] * l.g + u_toOutput[8] * l.b);
  if (texel.a < 1.0) {
    float a = clamp(texel.a, 0.0, 1.0);
    vec2 cell = floor(vec2(p) / u_checkerCell);
    float grey = decode1(mod(cell.x + cell.y, 2.0) < 0.5 ? 1.0 : 0.8);
    o = clamp(o, 0.0, 1.0) * a + grey * (1.0 - a);
  }
  outColor = vec4(clamp(encode3(o), 0.0, 1.0), 1.0);
}`;


export const MASK_COMPONENT_SHADER = `${HEADER}${COMMON}${GEOMETRY}
uniform sampler2D u_prev;
uniform sampler2D u_img;
uniform sampler2D u_brush;
uniform vec2 u_srcSize;
uniform vec2 u_aspect;
uniform int u_type;
uniform int u_mode;
uniform bool u_invert;
uniform vec4 u_p0;
uniform vec4 u_p1;

vec3 chroma(vec3 c) {
  float l = luma(c);
  return (c - l) / (l + 0.1);
}

float componentWeight(vec2 P, vec2 uv, vec3 rgb) {
  float w = 0.0;
  if (u_type == 0) {
    vec2 d = u_p0.zw - u_p0.xy;
    float t = dot(P - u_p0.xy, d) / max(dot(d, d), 1e-8);
    w = 1.0 - smoothstep1(0.0, 1.0, t);
  } else if (u_type == 1) {
    vec2 q = P - u_p0.xy;
    float rx = (u_p1.x * q.x + u_p1.y * q.y) / u_p0.z;
    float ry = (-u_p1.y * q.x + u_p1.x * q.y) / u_p0.w;
    w = 1.0 - smoothstep1(1.0 - u_p1.z, 1.0, length(vec2(rx, ry)));
  } else if (u_type == 2) {
    if (uv.x >= 0.0 && uv.x <= 1.0 && uv.y >= 0.0 && uv.y <= 1.0) w = samplePlane(u_brush, uv * vec2(textureSize(u_brush, 0)));
  } else if (u_type == 3) {
    float d = length(chroma(rgb) - chroma(u_p0.rgb)) + 0.5 * abs(luma(rgb) - luma(u_p0.rgb));
    float r = u_p0.a;
    w = 1.0 - smoothstep1(r * 0.4, r * 0.4 + 0.05 + r * 0.25, d);
  } else {
    float l = clamp(luma(rgb), 0.0, 1.0);
    w = smoothstep1(u_p0.x - u_p0.z, u_p0.x, l) * (1.0 - smoothstep1(u_p0.y, u_p0.y + u_p0.z, l));
  }
  return u_invert ? 1.0 - w : w;
}

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec2 d = distortedPosition(floor(gl_FragCoord.xy) + vec2(u_origin), u_srcSize);
  vec2 uv = (d * 0.5 * length(u_srcSize) + u_srcSize * 0.5) / u_srcSize;
  float w = componentWeight(uv * u_aspect, uv, texelFetch(u_img, px, 0).rgb);
  float prev = texelFetch(u_prev, px, 0).r;
  float outW = w;
  if (u_mode == 1) outW = max(prev, w);
  else if (u_mode == 2) outW = prev * (1.0 - w);
  else if (u_mode == 3) outW = prev * w;
  outColor = vec4(outW, 0.0, 0.0, 1.0);
}`;

export const LOCAL_ADJUST_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_weight;
uniform sampler2D u_blurPlane;
uniform float u_blurFactor;
uniform bool u_invert;
uniform float u_opacity;
uniform vec3 u_wb;
uniform float u_exposure;
uniform float u_contrast;
uniform float u_highlights;
uniform float u_shadows;
uniform float u_whites;
uniform float u_blacks;
uniform float u_clarity;
uniform float u_saturation;
uniform bool u_overlay;
uniform vec3 u_overlayColor;
uniform float u_overlayStrength;

void main() {
  ivec2 px = ivec2(gl_FragCoord.xy);
  vec3 c = texelFetch(u_img, px, 0).rgb;
  float combined = texelFetch(u_weight, px, 0).r;
  float w = (u_invert ? 1.0 - combined : combined) * u_opacity;
  if (w > 0.0) {
    float ev = exp2(u_exposure * w);
    c = encode3(max(decode3(c) * pow(u_wb, vec3(w)) * ev, 0.0));
    float l = luma(c);
    float delta =
      u_highlights * 0.25 * smoothstep1(0.45, 1.0, l) +
      u_shadows * 0.25 * (1.0 - smoothstep1(0.0, 0.55, l)) +
      u_whites * 0.15 * smoothstep1(0.7, 1.0, l) +
      u_blacks * 0.12 * (1.0 - smoothstep1(0.0, 0.3, l)) +
      (l - 0.5) * u_contrast * 0.5;
    if (u_clarity != 0.0) {
      float blur = sampleDownsampled(u_blurPlane, u_blurFactor, vec2(px));
      delta += (l - blur) * u_clarity * 1.2 * (0.3 + 2.8 * l * (1.0 - l));
    }
    c += delta * w;
    if (u_saturation != 0.0) {
      float l2 = luma(c);
      c = l2 + (c - l2) * max(0.0, 1.0 + u_saturation * w);
    }
    if (u_overlay) c = mix(c, u_overlayColor, u_overlayStrength * w);
  }
  outColor = vec4(c, 1.0);
}`;

// Creative looks (pipeline/creative.ts is the reference).

/** Light buffer, step 1: the spread part of each pixel (linear light), averaged over factor × factor blocks. */
export const LIGHT_DOWNSAMPLE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform int u_factor;
uniform int u_kind; // 0 glow, 1 halation, 2 all
uniform float u_threshold;
vec3 spread(vec3 lin) {
  if (u_kind == 2) return lin;
  float l = luma(lin);
  float k = u_kind == 0 ? smoothstep1(u_threshold * 0.8, u_threshold * 1.25 + 0.01, l) : smoothstep1(0.45, 0.9, l);
  return lin * k;
}
void main() {
  ivec2 size = textureSize(u_img, 0);
  ivec2 b = ivec2(gl_FragCoord.xy);
  vec3 sum = vec3(0.0);
  float n = 0.0;
  for (int y = 0; y < 256; y++) {
    if (y >= u_factor) break;
    int yy = (b.y + u_origin.y / u_factor) * u_factor + y - u_origin.y;
    if (yy < 0) continue;
    if (yy >= size.y) break;
    for (int x = 0; x < 256; x++) {
      if (x >= u_factor) break;
      int xx = (b.x + u_origin.x / u_factor) * u_factor + x - u_origin.x;
      if (xx < 0) continue;
      if (xx >= size.x) break;
      sum += spread(decode3(texelFetch(u_img, ivec2(xx, yy), 0).rgb));
      n += 1.0;
    }
  }
  outColor = vec4(sum / n, 1.0);
}`;

/** Light buffer, step 2: separable Gaussian blur of all four channels, edge-clamped (creative.ts blurBuffer). */
export const BLUR_RGB_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_plane;
uniform ivec2 u_dir;
uniform int u_radius;
uniform float u_kernel[49];
void main() {
  ivec2 size = textureSize(u_plane, 0);
  ivec2 p = ivec2(gl_FragCoord.xy);
  vec4 s = vec4(0.0);
  for (int i = -24; i <= 24; i++) {
    if (i < -u_radius || i > u_radius) continue;
    s += texelFetch(u_plane, clampPx(p + u_dir * i, size), 0) * u_kernel[i + u_radius];
  }
  outColor = s;
}`;

export const CREATIVE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_glow;
uniform sampler2D u_hal;
uniform sampler2D u_soft;
uniform sampler2D u_tiltNear;
uniform sampler2D u_tiltFar;
uniform float u_glowFactor;
uniform float u_halFactor;
uniform float u_softFactor;
uniform float u_tiltNearFactor;
uniform float u_tiltFarFactor;
uniform float u_tiltOn;
uniform vec2 u_tiltCenter;
uniform vec2 u_tiltNormal;
uniform float u_tiltHalf;
uniform float u_tiltRamp;
uniform vec2 u_outSize;
uniform float u_glowAmount;
uniform float u_halAmount;
uniform float u_softAmount;
uniform float u_leakAmount;
uniform vec3 u_leakColor;
uniform vec2 u_leakDir;
uniform float u_flareAmount;
uniform vec2 u_flareCenter;
uniform float u_duoAmount;
uniform vec3 u_duoShadow;
uniform vec3 u_duoHighlight;
const vec3 HALATION_COLOR = vec3(1.0, 0.35, 0.12);
const vec3 FLARE_COLOR = vec3(1.0, 0.92, 0.8);
// Bilinear RGB read of a downsampled buffer at full-resolution pixel px.
vec3 sampleLight(sampler2D tex, float factor, vec2 px) {
  ivec2 size = textureSize(tex, 0);
  vec2 p = clamp((px + vec2(u_origin) + 0.5) / factor - 0.5 - firstBlock(factor), vec2(0.0), vec2(size - 1));
  ivec2 i0 = ivec2(floor(p));
  ivec2 i1 = min(i0 + 1, size - 1);
  vec2 f = p - vec2(i0);
  vec3 a = texelFetch(tex, i0, 0).rgb;
  vec3 b = texelFetch(tex, ivec2(i1.x, i0.y), 0).rgb;
  vec3 c = texelFetch(tex, ivec2(i0.x, i1.y), 0).rgb;
  vec3 d = texelFetch(tex, i1, 0).rgb;
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec3 lin = decode3(texelFetch(u_img, ivec2(px), 0).rgb);
  if (u_tiltOn > 0.0) {
    // creative.ts tiltWeight: sharp → weaker blur → strongest blur with distance from the band.
    float longSide = max(u_outSize.x, u_outSize.y);
    vec2 d = (px + vec2(u_origin) + 0.5 - u_tiltCenter * u_outSize) / longSide;
    float w = smoothstep1(u_tiltHalf, u_tiltHalf + u_tiltRamp, abs(dot(d, u_tiltNormal)));
    vec3 near = sampleLight(u_tiltNear, u_tiltNearFactor, px);
    vec3 far = sampleLight(u_tiltFar, u_tiltFarFactor, px);
    lin = w < 0.5 ? mix(lin, near, 2.0 * w) : mix(near, far, 2.0 * w - 1.0);
  }
  if (u_glowAmount > 0.0) lin += 2.0 * u_glowAmount * sampleLight(u_glow, u_glowFactor, px);
  if (u_halAmount > 0.0) lin += 2.0 * u_halAmount * luma(sampleLight(u_hal, u_halFactor, px)) * HALATION_COLOR;
  if (u_softAmount > 0.0) {
    vec3 s = sampleLight(u_soft, u_softFactor, px);
    lin += 0.8 * u_softAmount * (max(lin, s) - lin);
  }
  vec2 ap = px + vec2(u_origin);
  vec2 uv = (ap + 0.5) / u_outSize - 0.5;
  if (u_leakAmount > 0.0) {
    float e = dot(uv, u_leakDir) + 0.5;
    float w = u_leakAmount * smoothstep1(0.35, 1.15, e);
    vec3 screened = 1.0 - (1.0 - lin) * (1.0 - w * u_leakColor);
    lin = mix(screened, lin, step(1.0, lin));
  }
  if (u_flareAmount > 0.0) {
    float longSide = max(u_outSize.x, u_outSize.y);
    vec2 d = (ap + 0.5 - u_flareCenter * u_outSize) / longSide;
    float r2 = dot(d, d);
    float ring = (sqrt(r2) - 0.22) / 0.012;
    float f = 1.6 * exp(-r2 / (2.0 * 0.015 * 0.015)) + 0.35 * exp(-r2 / (2.0 * 0.12 * 0.12)) + 0.12 * exp(-ring * ring);
    lin += u_flareAmount * f * FLARE_COLOR;
  }
  vec3 outc = encode3(lin);
  if (u_duoAmount > 0.0) {
    float t = clamp(luma(outc), 0.0, 1.0);
    float k = 3.6 * t * (1.0 - t);
    vec3 duo = vec3(t) + k * mix(u_duoShadow, u_duoHighlight, t);
    outc = mix(outc, duo, u_duoAmount);
  }
  outColor = vec4(outc, 1.0);
}`;

// Background replacement (pipeline/background.ts is the reference).

/** Background buffer, step 1: linear colour × weight and the weight (1 − coverage)^4, averaged over factor × factor blocks. */
export const BACKGROUND_DOWNSAMPLE_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_cover;
uniform int u_factor;
void main() {
  ivec2 size = textureSize(u_img, 0);
  ivec2 b = ivec2(gl_FragCoord.xy);
  vec4 sum = vec4(0.0);
  float n = 0.0;
  for (int y = 0; y < 256; y++) {
    if (y >= u_factor) break;
    int yy = (b.y + u_origin.y / u_factor) * u_factor + y - u_origin.y;
    if (yy < 0) continue;
    if (yy >= size.y) break;
    for (int x = 0; x < 256; x++) {
      if (x >= u_factor) break;
      int xx = (b.x + u_origin.x / u_factor) * u_factor + x - u_origin.x;
      if (xx < 0) continue;
      if (xx >= size.x) break;
      float back = pow(1.0 - texelFetch(u_cover, ivec2(xx, yy), 0).r, 4.0);
      sum += vec4(decode3(texelFetch(u_img, ivec2(xx, yy), 0).rgb) * back, back);
      n += 1.0;
    }
  }
  outColor = sum / n;
}`;

export const BACKGROUND_SHADER = `${HEADER}${COMMON}
uniform sampler2D u_img;
uniform sampler2D u_cover;
uniform sampler2D u_edge;
uniform sampler2D u_blur;
uniform float u_edgeFactor;
uniform float u_blurFactor;
uniform int u_mode; // 1 remove, 2 colour, 3 blur
uniform vec3 u_color;
// Bilinear RGBA read of a downsampled buffer at full-resolution pixel px (creative.ts sampleBuffer).
vec4 sampleBuffer(sampler2D tex, float factor, vec2 px) {
  ivec2 size = textureSize(tex, 0);
  vec2 p = clamp((px + vec2(u_origin) + 0.5) / factor - 0.5 - firstBlock(factor), vec2(0.0), vec2(size - 1));
  ivec2 i0 = ivec2(floor(p));
  ivec2 i1 = min(i0 + 1, size - 1);
  vec2 f = p - vec2(i0);
  vec4 a = texelFetch(tex, i0, 0);
  vec4 b = texelFetch(tex, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(tex, ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(tex, i1, 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// The pixel's own colour counts with weight 0.02 (background.ts OWN_WEIGHT).
vec3 backgroundColor(sampler2D tex, float factor, vec2 px, vec3 own) {
  vec4 v = sampleBuffer(tex, factor, px);
  return (v.rgb + 0.02 * own) / (v.a + 0.02);
}
void main() {
  vec2 px = floor(gl_FragCoord.xy);
  vec3 rgb = texelFetch(u_img, ivec2(px), 0).rgb;
  float a = texelFetch(u_cover, ivec2(px), 0).r;
  if (a >= 1.0) {
    outColor = vec4(rgb, 1.0);
    return;
  }
  vec3 lin = decode3(rgb);
  vec3 subject = clamp(lin - (1.0 - a) * backgroundColor(u_edge, u_edgeFactor, px, lin), 0.0, a);
  if (u_mode == 1) {
    outColor = a < 1e-3 ? vec4(0.0, 0.0, 0.0, max(a, 0.0)) : vec4(encode3(subject / a), a);
    return;
  }
  vec3 back = u_mode == 3 ? backgroundColor(u_blur, u_blurFactor, px, lin) : u_color;
  outColor = vec4(encode3(clamp(subject + (1.0 - a) * back, 0.0, 1.0)), 1.0);
}`;
