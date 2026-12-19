// GLSL シェーダー群。全マテリアルが同じ uniforms オブジェクトを共有し、
// スキャン波・ビルドアップ・地下透過・フォグを一括制御する。
import * as THREE from 'three';

export function createUniforms() {
  return {
    uTime: { value: 0 },
    uScanOrigin: { value: new THREE.Vector3() },
    uScanRadius: { value: -1000 },
    uScanWidth: { value: 26 },
    uScanWy: { value: 0.35 }, // 高さ方向の重み w_y
    // ビルドアップ段階（0→1）：x=地形グリッド y=鉄道 z=建物ワイヤー w=建物ソリッド
    uReveal: { value: new THREE.Vector4(1, 1, 1, 1) },
    uRevealRadius: { value: 1500 },
    uUnder: { value: 0 }, // 0=地上, 1=地下透過
    uFogDensity: { value: 0.00055 },
    uFogColor: { value: new THREE.Color('#030712') },
    uEdgeColor: { value: new THREE.Color('#00f0ff') },
    uFaceColor: { value: new THREE.Color('#0a192f') },
    uAccent: { value: new THREE.Color('#ff3b30') },
    uAmber: { value: new THREE.Color('#f59e0b') },
    uMaxH: { value: 100 },
    uLayerScan: { value: 1 },
    uPopVis: { value: 1 },
    // 断面図：uClip.xyz・world + uClip.w > 0 の側を切り取る（uClipOn=1 のとき）
    uClip: { value: new THREE.Vector4(0, 0, 1, -1e9) },
    uClipOn: { value: 0 },
    // 一人称ウォークスルー中（1）は近くの面を薄くし、歩いている階を強調する
    uWalk: { value: 0 },
    uWalkY: { value: 0 },
  };
}
export type Uniforms = ReturnType<typeof createUniforms>;

const common = /* glsl */ `
uniform float uTime;
uniform vec3 uScanOrigin;
uniform float uScanRadius;
uniform float uScanWidth;
uniform float uScanWy;
uniform vec4 uReveal;
uniform float uRevealRadius;
uniform float uUnder;
uniform float uFogDensity;
uniform vec3 uFogColor;
uniform vec3 uEdgeColor;
uniform vec3 uFaceColor;
uniform vec3 uAccent;
uniform vec3 uAmber;
uniform float uMaxH;
uniform float uLayerScan;
uniform vec4 uClip;
uniform float uClipOn;
uniform float uWalk;
uniform float uWalkY;
bool clipped(vec3 wp) { return uClipOn > 0.5 && dot(uClip.xyz, wp) + uClip.w > 0.0; }

// 中心からの距離に応じて段階的に出現させる（0→1）
float revealAt(float stage, vec3 wp) {
  float d = length(wp.xz);
  return clamp((stage * (uRevealRadius + 260.0) - d) / 220.0, 0.0, 1.0);
}
// スキャン帯 |d - R| < width の発光強度
float scanBand(vec3 wp) {
  vec3 dd = wp - uScanOrigin;
  float d = sqrt(dd.x * dd.x + dd.z * dd.z + uScanWy * dd.y * dd.y);
  float x = (d - uScanRadius) / uScanWidth;
  float band = exp(-x * x * 2.0);
  float trail = (d < uScanRadius) ? exp(-(uScanRadius - d) / (uScanWidth * 4.0)) * 0.12 : 0.0;
  // 発生直後（ターゲットのすぐ近く）は光らせない：近いカメラだと画面全体が白飛びするため
  return (band + trail) * uLayerScan * smoothstep(30.0, 160.0, uScanRadius);
}
float fogF(float depth) {
  float f = uFogDensity * depth;
  return 1.0 - clamp(exp(-f * f), 0.0, 1.0);
}
`;

// ---- 建物の面 ----
const buildingVert = /* glsl */ `
${common}
attribute float aRel;   // 0=底面, 1=屋上
attribute float aH;     // 建物の高さ
varying vec3 vWorld;
varying vec3 vNormal;
varying float vRel;
varying float vH;
varying float vDepth;
void main() {
  vec3 p = position;
  float g = revealAt(uReveal.w, p);
  p.y -= aRel * aH * (1.0 - g);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vNormal = normal;
  vRel = aRel;
  vH = aH;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const buildingFrag = /* glsl */ `
${common}
varying vec3 vWorld;
varying vec3 vNormal;
varying float vRel;
varying float vH;
varying float vDepth;
void main() {
  if (clipped(vWorld)) discard;
  float g = revealAt(uReveal.w, vWorld);
  if (g <= 0.001) discard;
  vec3 n = normalize(vNormal);
  float lambert = 0.45 + 0.55 * max(dot(n, normalize(vec3(0.4, 0.8, 0.3))), 0.0);
  float hN = clamp(vH / uMaxH, 0.0, 1.0);
  vec3 col = uFaceColor * lambert * (0.8 + 0.6 * hN);
  // 窓のような水平スリット（高い建物ほど目立つ）
  float floors = fract(vWorld.y / 3.6);
  col += uEdgeColor * 0.05 * smoothstep(0.92, 1.0, floors) * step(0.5, 1.0 - abs(n.y)) * hN;
  // 屋上近くをわずかに発光
  col += uEdgeColor * 0.06 * smoothstep(0.85, 1.0, vRel);
  float s = scanBand(vWorld);
  col += mix(uEdgeColor, vec3(1.0), 0.3) * s * 0.3 * (1.0 - 0.7 * uUnder);
  float alpha = mix(0.82, 0.08, uUnder) * g;
  col = mix(col, uFogColor, fogF(vDepth));
  gl_FragColor = vec4(col, alpha);
}`;

// ---- 建物の輪郭線 / 線ジオメトリ（汎用） ----
const lineVert = /* glsl */ `
${common}
attribute float aRel;
attribute float aH;
varying vec3 vWorld;
varying float vDepth;
varying float vRel;
uniform float uStageW;   // 0=ワイヤー(建物) 1=その他
void main() {
  vec3 p = position;
  float g = revealAt(uReveal.z, p);
  p.y -= aRel * aH * (1.0 - g);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vRel = aRel;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const lineFrag = /* glsl */ `
${common}
varying vec3 vWorld;
varying float vDepth;
varying float vRel;
uniform float uOpacity;
void main() {
  if (clipped(vWorld)) discard;
  float g = revealAt(uReveal.z, vWorld);
  if (g <= 0.001) discard;
  float s = scanBand(vWorld);
  vec3 col = uEdgeColor * (0.55 + 0.45 * vRel) + vec3(1.0) * s * 0.3;
  float a = uOpacity * g * (0.5 + 0.5 * vRel) + s * 0.15;
  a *= mix(1.0, 0.22, uUnder);
  float f = fogF(vDepth);
  gl_FragColor = vec4(col * (1.0 - f), a * (1.0 - f));
}`;

// ---- 点群（建物頂点） ----
const pointVert = /* glsl */ `
${common}
attribute float aRel;
attribute float aH;
varying vec3 vWorld;
varying float vDepth;
void main() {
  vec3 p = position;
  // 点群は「ワイヤー出現の少し前」に現れ、ソリッド化で消えていく
  float g = revealAt(min(uReveal.z * 1.35, 1.0), p);
  p.y -= aRel * aH * (1.0 - g);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_PointSize = clamp(900.0 / vDepth, 1.0, 4.0);
  gl_Position = projectionMatrix * mv;
}`;
const pointFrag = /* glsl */ `
${common}
varying vec3 vWorld;
varying float vDepth;
void main() {
  if (clipped(vWorld)) discard;
  float g = revealAt(min(uReveal.z * 1.35, 1.0), vWorld);
  float fade = 1.0 - smoothstep(0.0, 1.0, uReveal.w);
  float a = g * (0.35 + 0.65 * fade) * (1.0 - fogF(vDepth));
  if (a < 0.01) discard;
  gl_FragColor = vec4(uEdgeColor * 1.2, a * 0.8);
}`;

// ---- 地形グリッド ----
const terrainVert = /* glsl */ `
${common}
varying vec3 vWorld;
varying float vDepth;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const terrainFrag = /* glsl */ `
${common}
varying vec3 vWorld;
varying float vDepth;
float gridLine(float v, float spacing, float w) {
  float c = abs(fract(v / spacing - 0.5) - 0.5) * spacing;
  float fw = fwidth(v) * w;
  return 1.0 - smoothstep(0.0, fw, c);
}
void main() {
  if (clipped(vWorld)) discard;
  float g = revealAt(uReveal.x, vWorld);
  if (g <= 0.001) discard;
  float l1 = max(gridLine(vWorld.x, 50.0, 1.2), gridLine(vWorld.z, 50.0, 1.2));
  float l2 = max(gridLine(vWorld.x, 250.0, 1.8), gridLine(vWorld.z, 250.0, 1.8));
  float contour = gridLine(vWorld.y, 2.0, 1.0);
  float edge = 1.0 - smoothstep(uRevealRadius * 0.82, uRevealRadius, max(abs(vWorld.x), abs(vWorld.z)));
  float s = scanBand(vWorld);
  vec3 base = vec3(0.012, 0.03, 0.06);
  vec3 col = base + vec3(0.0, 0.35, 0.45) * l1 * 0.35 + vec3(0.0, 0.6, 0.75) * l2 * 0.4 + vec3(0.1, 0.45, 0.5) * contour * 0.25;
  col += uEdgeColor * s * 0.55;
  float f = fogF(vDepth);
  col = mix(col, uFogColor, f);
  float a = g * edge * mix(1.0, 0.25, uUnder);
  gl_FragColor = vec4(col, a);
}`;

// ---- 鉄道・地下通路・道路のリボン（流れるパルス付き） ----
const ribbonVert = /* glsl */ `
${common}
attribute float aDist;
attribute float aSide;
varying vec3 vWorld;
varying float vDist;
varying float vSide;
varying float vDepth;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vDist = aDist;
  vSide = aSide;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const ribbonFrag = /* glsl */ `
${common}
uniform vec3 uColor;
uniform float uOpacity;
uniform float uIsUnder;  // 1=地下レイヤー
uniform float uFlow;     // パルス速度
uniform float uDashed;   // 1=破線（深度が推定値のデータ）
varying vec3 vWorld;
varying float vDist;
varying float vSide;
varying float vDepth;
void main() {
  if (clipped(vWorld)) discard;
  float stage = uReveal.y;
  float g = revealAt(stage, vec3(vWorld.x, 0.0, vWorld.z));
  if (g <= 0.001) discard;
  // 推定値（OSM の地下通路・地下鉄の深さ）は破線、実測（PLATEAU）は実線で描き分ける
  if (uDashed > 0.5 && fract(vDist / 9.0) > 0.55) discard;
  float core = 1.0 - smoothstep(0.0, 1.0, abs(vSide));
  float pulse = pow(fract(vDist / 180.0 - uTime * uFlow), 8.0);
  float vis = mix(1.0, mix(0.1, 1.0, uUnder), uIsUnder);
  float s = scanBand(vWorld);
  vec3 col = uColor * (0.5 + 0.8 * core) + vec3(1.0) * pulse * 0.9 * core + uColor * s * 0.5;
  float a = uOpacity * g * vis * (0.35 + 0.65 * core + pulse * 0.6);
  float f = fogF(vDepth) * (1.0 - 0.6 * uIsUnder * uUnder);
  a *= mix(1.0, 0.5 * smoothstep(10.0, 90.0, vDepth), uWalk);
  gl_FragColor = vec4(col * (1.0 - f), a * (1.0 - f));
}`;

// ---- ターゲットのリング波紋 ----
const ringVert = /* glsl */ `
varying vec2 vUv;
void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const ringFrag = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uOpacity;
uniform float uSpeed;
varying vec2 vUv;
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  float waves = 0.0;
  for (int i = 0; i < 3; i++) {
    float ph = fract(uTime * uSpeed + float(i) / 3.0);
    waves += smoothstep(0.035, 0.0, abs(r - ph)) * (1.0 - ph);
  }
  float rim = smoothstep(0.02, 0.0, abs(r - 0.18)) + smoothstep(0.012, 0.0, abs(r - 0.98)) * 0.5;
  float ticks = step(0.985, fract(atan(p.y, p.x) / 6.2831 * 36.0)) * smoothstep(0.86, 0.9, r) * (1.0 - smoothstep(0.95, 0.97, r));
  float a = (waves + rim + ticks * 0.8) * uOpacity;
  gl_FragColor = vec4(uColor, a);
}`;

// ---- PLATEAU 地下街（LOD4）：床・壁・天井を描き分ける ----
const mallVert = /* glsl */ `
${common}
attribute float aType;
varying vec3 vWorld;
varying vec3 vNormal;
varying float vType;
varying float vDepth;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorld = wp.xyz;
  vNormal = normal;
  vType = aType;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const mallFrag = /* glsl */ `
${common}
uniform vec3 uMallColor;
uniform float uMallMin;  // 地上でもうっすら見せる割合
varying vec3 vWorld;
varying vec3 vNormal;
varying float vType;
varying float vDepth;
float gridLine(float v, float spacing) {
  float c = abs(fract(v / spacing - 0.5) - 0.5) * spacing;
  return 1.0 - smoothstep(0.0, fwidth(v) * 1.2, c);
}
void main() {
  if (clipped(vWorld)) discard;
  float vis = mix(uMallMin, 1.0, uUnder);
  if (vis < 0.01) discard;
  float s = scanBand(vWorld);
  vec3 col;
  float a;
  if (vType < 0.5) {
    // 床：誘導用ブロック風の 0.3m グリッドと 3m グリッド
    float g1 = max(gridLine(vWorld.x, 3.0), gridLine(vWorld.z, 3.0));
    // 近くでは 0.3m の細かい目地（誘導用ブロック程度の寸法）を見せる
    float g2 = max(gridLine(vWorld.x, 0.3), gridLine(vWorld.z, 0.3)) * (1.0 - smoothstep(6.0, 18.0, vDepth))
             * (1.0 - smoothstep(0.04, 0.12, max(fwidth(vWorld.x), fwidth(vWorld.z))));
    col = uMallColor * (0.12 + g1 * 0.5 + g2 * 0.35);
    a = 0.16 + g2 * 0.1;
  } else if (vType < 1.5) {
    // 壁：高さ方向にフェードする半透明
    col = uMallColor * 0.25;
    a = 0.05;
  } else if (vType < 2.5) {
    // 天井：ほぼ透明（中が見えるように）
    col = uMallColor * 0.2;
    a = 0.015;
  } else {
    col = uMallColor * 0.25;
    a = 0.04;
  }
  col += vec3(1.0) * s * 0.15;
  float f = fogF(vDepth) * 0.5;
  float onLevel = 1.0 - smoothstep(2.5, 4.5, abs(vWorld.y - uWalkY));
  a *= mix(1.0, smoothstep(0.6, 5.0, vDepth) * mix(0.2, 0.8, onLevel), uWalk);
  gl_FragColor = vec4(col * (1.0 - f), (a + s * 0.05 * (1.0 - uWalk)) * vis * (1.0 - f));
}`;
const mallEdgeFrag = /* glsl */ `
${common}
uniform vec3 uMallColor;
uniform float uMallMin;
varying vec3 vWorld;
varying float vDepth;
varying float vRel;
void main() {
  if (clipped(vWorld)) discard;
  float vis = mix(uMallMin, 1.0, uUnder);
  if (vis < 0.01) discard;
  float s = scanBand(vWorld);
  float f = fogF(vDepth) * 0.5;
  float onLevel = 1.0 - smoothstep(3.0, 6.0, abs(vWorld.y - uWalkY));
  float w = mix(1.0, smoothstep(0.5, 4.0, vDepth) * mix(0.25, 1.0, onLevel), uWalk);
  gl_FragColor = vec4((uMallColor * 0.9 + vec3(1.0) * s * 0.3) * (1.0 - f), (0.28 + s * 0.15) * vis * w * (1.0 - f));
}`;

// ---- 断面図の基準面：5m ごとの深度目盛り ----
const sectionVert = /* glsl */ `
varying vec3 vWorld;
void main() { vec4 wp = modelMatrix * vec4(position, 1.0); vWorld = wp.xyz; gl_Position = projectionMatrix * viewMatrix * wp; }`;
const sectionFrag = /* glsl */ `
uniform float uGround;
uniform float uClipOn;
varying vec3 vWorld;
void main() {
  if (uClipOn < 0.5) discard;
  float y = vWorld.y - uGround;
  float c5 = abs(fract(y / 5.0 + 0.5) - 0.5) * 5.0;
  float l5 = 1.0 - smoothstep(0.0, fwidth(y) * 1.5, c5);
  float gl = 1.0 - smoothstep(0.0, fwidth(y) * 2.5, abs(y));
  float under = step(y, 0.0);
  vec3 col = mix(vec3(0.0, 0.5, 0.6), vec3(0.2, 1.0, 0.55), under) * (0.25 * l5) + vec3(1.0, 0.45, 0.2) * gl;
  float a = 0.04 + 0.25 * l5 + 0.8 * gl;
  gl_FragColor = vec4(col, a);
}`;
export function sectionPlaneMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: { uGround: { value: 0 }, uClipOn: u.uClipOn }, vertexShader: sectionVert, fragmentShader: sectionFrag,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

export function mallMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uMallColor: { value: new THREE.Color('#39ff88') }, uMallMin: { value: 0.0 } },
    vertexShader: mallVert, fragmentShader: mallFrag,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}
export function mallEdgeMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uMallColor: { value: new THREE.Color('#39ff88') }, uMallMin: { value: 0.0 }, uOpacity: { value: 1 }, uStageW: { value: 1 } },
    vertexShader: lineVert, fragmentShader: mallEdgeFrag,
    transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending,
  });
}

// ---- e-Stat 人口メッシュ：地面のヒートタイル＋光柱 ----
const popVert = /* glsl */ `
${common}
attribute float aPop;
attribute float aTop;
attribute vec2 aUv;
varying vec3 vWorld;
varying float vPop;
varying float vTop;
varying float vDepth;
varying vec2 vUv;
void main() {
  vUv = aUv;
  vec3 p = position;
  // 光柱はビルドアップに合わせて伸びる
  if (aTop >= 0.0) p.y = mix(p.y, p.y, 1.0);
  vec4 wp = modelMatrix * vec4(p, 1.0);
  vWorld = wp.xyz;
  vPop = aPop;
  vTop = aTop;
  vec4 mv = viewMatrix * wp;
  vDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;
const popFrag = /* glsl */ `
${common}
uniform float uPopVis;
varying vec3 vWorld;
varying float vPop;
varying float vTop;
varying float vDepth;
varying vec2 vUv;
vec3 heat(float t) {
  // 紫 → マゼンタ → アンバー → 赤（建物のシアンと混ざらない配色）
  vec3 a = vec3(0.25, 0.08, 0.55), b = vec3(0.75, 0.15, 0.75), c = vec3(0.96, 0.62, 0.04), d = vec3(1.0, 0.23, 0.19);
  return t < 0.33 ? mix(a, b, t / 0.33) : t < 0.66 ? mix(b, c, (t - 0.33) / 0.33) : mix(c, d, (t - 0.66) / 0.34);
}
void main() {
  if (clipped(vWorld)) discard;
  float g = revealAt(uReveal.x, vWorld);
  if (g <= 0.001 || uPopVis <= 0.001) discard;
  vec3 col = heat(clamp(vPop, 0.0, 1.0));
  float a;
  if (vTop < 0.0) {
    // 地面のタイル：面はごく薄く、500m メッシュの枠線をはっきり
    vec2 e = min(vUv, 1.0 - vUv);
    float edge = 1.0 - smoothstep(0.0, 0.012, min(e.x, e.y));
    a = 0.07 + 0.2 * vPop + edge * (0.6 + 0.4 * vPop);
  }
  else a = (0.5 - 0.45 * vTop) * (0.25 + 0.75 * vPop); // 光柱（上ほど薄く）
  a *= g * uPopVis * mix(1.0, 0.3, uUnder) * (1.0 - uWalk) * (1.0 - 0.5 * fogF(vDepth));
  gl_FragColor = vec4(col, a);
}`;
export function popMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uPopVis: u.uPopVis }, vertexShader: popVert, fragmentShader: popFrag,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, side: THREE.DoubleSide,
  });
}

const blendAdd = {
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
};

export function buildingMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: u, vertexShader: buildingVert, fragmentShader: buildingFrag,
    transparent: true, depthWrite: true, side: THREE.DoubleSide,
  });
}
export function edgeMaterial(u: Uniforms, opacity = 0.75) {
  return new THREE.ShaderMaterial({
    uniforms: { ...u, uOpacity: { value: opacity }, uStageW: { value: 0 } },
    vertexShader: lineVert, fragmentShader: lineFrag, ...blendAdd,
  });
}
export function pointMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({ uniforms: u, vertexShader: pointVert, fragmentShader: pointFrag, ...blendAdd });
}
export function terrainMaterial(u: Uniforms) {
  return new THREE.ShaderMaterial({
    uniforms: u, vertexShader: terrainVert, fragmentShader: terrainFrag,
    transparent: true, depthWrite: true,
  });
}
export function ribbonMaterial(u: Uniforms, color: string, opacity: number, isUnder: boolean, flow = 0.25, dashed = false) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...u,
      uDashed: { value: dashed ? 1 : 0 },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
      uIsUnder: { value: isUnder ? 1 : 0 },
      uFlow: { value: flow },
    },
    vertexShader: ribbonVert, fragmentShader: ribbonFrag, ...blendAdd, side: THREE.DoubleSide,
    depthTest: !isUnder,
  });
}
export function ringMaterial(u: Uniforms, color: string, speed = 0.5, opacity = 1) {
  return new THREE.ShaderMaterial({
    uniforms: { uTime: u.uTime, uColor: { value: new THREE.Color(color) }, uOpacity: { value: opacity }, uSpeed: { value: speed } },
    vertexShader: ringVert, fragmentShader: ringFrag, ...blendAdd, side: THREE.DoubleSide,
  });
}
