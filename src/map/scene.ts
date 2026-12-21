// TOKYO SCHOOL MAP の 3D シーン。データをジオメトリに変換し（Stage 02）、演出レシピの素材を付ける（Stage 03）。
import * as THREE from 'three';
import type { AreaData, XZ } from '../data';
import type { LocalFrame } from '../geo';
import { mat, col, PALETTE, type U } from './materials';
import { wardOf, type Wide } from './datasets';
import { DEPTH_X, type AreaIn, type Journey } from './journey';
import type { Corridor } from './corridor';

export { DEPTH_X };
export const VEX = 3; // 等高線の縦強調（ALT ×3）
export const POP_M = 0.12; // 人口柱の高さ（m / 人）

export interface Target {
  school: { name: string; ward: string; kind: string; address: string; en: string; addressEn: string; lat: number; lng: number; x: number; z: number; idx: number };
  station: { name: string; lat: number; lng: number; x: number; z: number; lines: string[] };
}

/** エリアごとの出し入れ（竹芝・渋谷青山） */
export function areaU() {
  return {
    uCenter: { value: new THREE.Vector2() }, uEdgeR: { value: 0 }, uFaceR: { value: 0 }, uCityA: { value: 0 },
    uGroundA: { value: 0 }, uRoadA: { value: 0 }, uDotsA: { value: 0 }, uSubA: { value: 0 }, uMallA: { value: 0 },
  };
}
export type AreaU = ReturnType<typeof areaU>;
export interface BuiltArea { key: string; group: THREE.Group; u: AreaU; buildings: number; lod2: number; edges: number; roads: number; mallLevels: number; mallBox: THREE.Box3 | null; subwayNames: string[]; dots: number }

export interface Built {
  root: THREE.Group;
  wide: THREE.Group;
  journeyG: THREE.Group;
  areas: BuiltArea[];
  clipFront: THREE.Plane;
  runner: THREE.Mesh;
  wards: { name: string; count: number }[];
  wardIdx: number; topWardIdx: number;
  heatPeak: { x: number; y: number; z: number; name: string; v: number } | null;
  /** 目標の駅（到着駅）の乗降客数の山。地図の PEAK はこれを出す */
  heatTarget: { x: number; y: number; z: number; name: string; v: number } | null;
  /** 目標のそば（2km 以内）でいちばん乗降の多い駅の熱の山（「熱の山のふもとが目標」） */
  heatNear: { x: number; y: number; z: number; name: string; v: number } | null;
  counts: { contourSeg: number; popCells: number; popTotal: number; railLines: number; subwayLines: number; riders: number; schools: number; crowd: number; crowdOnRoute: number; structures: number; cells: number; netLinks: number; crossings: number };
  ground: (x: number, z: number) => number;
}

const hash = (n: number) => { let x = n | 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 4294967295; };

function lines(pos: number[], extra: Record<string, { a: number[]; n: number }> = {}) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  for (const [k, v] of Object.entries(extra)) g.setAttribute(k, new THREE.Float32BufferAttribute(v.a, v.n));
  return g;
}

export function buildScene(frame: LocalFrame, demMin: number, areasIn: AreaIn[], wideData: Wide, target: Target, journey: Journey, corridor: Corridor, u: U): Built {
  const root = new THREE.Group();
  const wide = new THREE.Group();
  const journeyG = new THREE.Group();
  root.add(wide, journeyG);
  const ground = journey.ground;
  const clipFront = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e9); // 断面図のとき手前（カメラ側）を切る
  const clip = [clipFront];

  // ---------- 等高線（Recipe 01） ----------
  let contourSeg = 0;
  const C = wideData.contours;
  if (C) {
    const [ox, oz] = frame.project(C.origin.lat, C.origin.lng);
    const n = C.segments;
    const pos = new Float32Array(n * 6), h = new Float32Array(n * 2), mj = new Float32Array(n * 2);
    let k = 0;
    for (const lv of C.levels) {
      const y = (lv.h - demMin) * VEX;
      for (let i = 0; i < lv.n; i++, k++) {
        const s = C.seg, o = k * 4;
        pos.set([s[o] * C.unit + ox, y, s[o + 1] * C.unit + oz, s[o + 2] * C.unit + ox, y, s[o + 3] * C.unit + oz], k * 6);
        h[k * 2] = h[k * 2 + 1] = lv.h;
        mj[k * 2] = mj[k * 2 + 1] = lv.major;
      }
    }
    contourSeg = n;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aH', new THREE.BufferAttribute(h, 1));
    g.setAttribute('aMajor', new THREE.BufferAttribute(mj, 1));
    const m = mat({
      uniforms: { uScanH: u.uScanH, uA: u.uContourA, uC: { value: col(PALETTE.pale) }, uW: { value: col(PALETTE.line) } },
      vsHead: 'attribute float aH; attribute float aMajor; varying float vH; varying float vM;',
      vs: 'vH = aH; vM = aMajor; vec3 transformed = position;',
      fsHead: 'uniform float uScanH; uniform float uA; uniform vec3 uC; uniform vec3 uW; varying float vH; varying float vM;',
      fs: `if (vH > uScanH || uA <= 0.0) discard;
        float front = 1.0 - smoothstep(0.0, max(8.0, uScanH * 0.12), uScanH - vH);
        float base = vH < 0.5 ? 1.0 : (vM > 0.5 ? 0.62 : 0.2);
        gl_FragColor = vec4(mix(uC, uW, max(front, vH < 0.5 ? 1.0 : 0.0)), (base + front * 0.7) * uA);`,
      blending: THREE.AdditiveBlending,
    });
    const o = new THREE.LineSegments(g, m);
    o.frustumCulled = false;
    o.renderOrder = 1;
    wide.add(o);
  }

  // ---------- 人口メッシュ柱（e-Stat） ----------
  {
    const pos: number[] = [], top: number[] = [], dd: number[] = [];
    let total = 0;
    for (const c of wideData.pop) {
      if (c.pop <= 0) continue;
      const [x, z] = frame.project(c.lat, c.lng);
      const hgt = c.pop * POP_M;
      const d = Math.hypot(x - target.station.x, z - target.station.z);
      pos.push(x, 0, z, x, hgt, z);
      top.push(0, 1);
      dd.push(d, d);
      total += c.pop;
    }
    const g = lines(pos, { aTop: { a: top, n: 1 }, aD: { a: dd, n: 1 } });
    const vs = 'aTopV = aTop; vec3 transformed = position; transformed.y *= uGrow * clamp((uGrow * 60000.0 - aD) / 3000.0, 0.0, 1.0);';
    const head = 'attribute float aTop; attribute float aD; uniform float uGrow; varying float aTopV;';
    const ln = new THREE.LineSegments(g, mat({
      uniforms: { uGrow: u.uPopGrow, uA: u.uPopA, uC: { value: col(PALETTE.pale) } },
      vsHead: head, vs, fsHead: 'uniform float uA; uniform vec3 uC; varying float aTopV;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * (0.06 + 0.4 * aTopV));', blending: THREE.AdditiveBlending,
    }));
    const tp = new THREE.Points(g, mat({
      uniforms: { uGrow: u.uPopGrow, uA: u.uPopA, uPx: u.uPx, uC: { value: col(PALETTE.line) } },
      vsHead: head + ' uniform float uPx;', vs: vs + ' gl_PointSize = 3.0 * uPx * aTop;',
      fsHead: 'uniform float uA; uniform vec3 uC; varying float aTopV;',
      fs: 'if (uA <= 0.0 || aTopV < 0.5) discard; gl_FragColor = vec4(uC, uA * 0.8);', blending: THREE.AdditiveBlending,
    }));
    ln.frustumCulled = tp.frustumCulled = false;
    wide.add(ln, tp);
    (wide.userData as Record<string, number>).popTotal = total;
  }

  // ---------- 鉄道（国土数値情報 N02）。路線色は地下鉄の芯の 1 本だけ、彩度を落とす ----------
  let railLines = 0, subwayLines = 0;
  if (wideData.n02) {
    const pos: number[] = [], cc: number[] = [];
    const gray = col(PALETTE.dim);
    const tmp = new THREE.Color();
    const SUBWAY_COLORS: Record<string, string> = { 銀座線: '#f39700', 丸ノ内線: '#e60012', 日比谷線: '#9caeb7', 東西線: '#00a7db', 千代田線: '#009944', 有楽町線: '#c1a470', 半蔵門線: '#8f76d6', 南北線: '#00ada9', 副都心線: '#9c5e31', 浅草線: '#e85298', 三田線: '#0079c2', 新宿線: '#6cbb5a', 大江戸線: '#b6007a' };
    for (const l of wideData.n02.lines) {
      const key = Object.keys(SUBWAY_COLORS).find((k) => l.l.includes(k));
      const sub = !!key && (l.o === '東京地下鉄' || l.o === '東京都');
      if (sub) { subwayLines++; tmp.set(SUBWAY_COLORS[key!]).lerp(gray, 0.55); } else { railLines++; tmp.copy(gray); }
      for (let i = 1; i < l.c.length; i++) {
        const [ax, az] = frame.project(l.c[i - 1][1], l.c[i - 1][0]);
        const [bx, bz] = frame.project(l.c[i][1], l.c[i][0]);
        pos.push(ax, 3, az, bx, 3, bz);
        cc.push(tmp.r, tmp.g, tmp.b, tmp.r, tmp.g, tmp.b);
      }
    }
    const o = new THREE.LineSegments(lines(pos, { aC: { a: cc, n: 3 } }), mat({
      uniforms: { uA: u.uRailA }, vsHead: 'attribute vec3 aC; varying vec3 vC;', vs: 'vC = aC; vec3 transformed = position;',
      fsHead: 'uniform float uA; varying vec3 vC;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(vC * 1.25, uA);', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    wide.add(o);
  }

  // ---------- 中学校（国土数値情報 P29） ----------
  const wardMap = new Map<string, number>();
  for (const s of wideData.schools) { const w = wardOf(s.a); wardMap.set(w, (wardMap.get(w) ?? 0) + 1); }
  const wards = [...wardMap.entries()].map(([name, count]) => ({ name, count }));
  const wardIdx = wards.findIndex((w) => w.name === target.school.ward);
  let topWardIdx = -1;
  wards.forEach((w, i) => { if (/区$/.test(w.name) && (topWardIdx < 0 || w.count > wards[topWardIdx].count)) topWardIdx = i; });
  {
    const pos: number[] = [], wi: number[] = [];
    const cpos: number[] = [], cw: number[] = [];
    for (const s of wideData.schools) {
      if (s.n === target.school.name) continue;
      const [x, z] = frame.project(s.c[1], s.c[0]);
      const w = wards.findIndex((q) => q.name === wardOf(s.a));
      pos.push(x, 6, z); wi.push(w);
      cpos.push(x, 0, z, x, 420, z); cw.push(w, w);
    }
    const head = 'attribute float aW; uniform float uWard; uniform float uWard2; uniform float uWardA; varying float vHi;';
    const hi = 'vHi = (abs(aW - uWard) < 0.5 || abs(aW - uWard2) < 0.5) ? uWardA : 0.0;';
    const pts = new THREE.Points(lines(pos, { aW: { a: wi, n: 1 } }), mat({
      uniforms: { uA: u.uSchoolA, uPx: u.uPx, uWard: u.uWard, uWard2: u.uWard2, uWardA: u.uWardA, uC: { value: col(PALETTE.line) } },
      vsHead: head + ' uniform float uPx;', vs: hi + ' vec3 transformed = position; gl_PointSize = (3.0 + 2.0 * vHi) * uPx;',
      fsHead: 'uniform float uA; uniform vec3 uC; uniform float uWardA; varying float vHi;',
      fs: 'if (uA <= 0.0) discard; vec2 q = gl_PointCoord - 0.5; if (dot(q,q) > 0.25) discard; gl_FragColor = vec4(uC, uA * (0.75 - 0.5 * uWardA + vHi * 0.75));',
      blending: THREE.AdditiveBlending,
    }));
    const cols = new THREE.LineSegments(lines(cpos, { aW: { a: cw, n: 1 } }), mat({
      uniforms: { uWard: u.uWard, uWard2: u.uWard2, uWardA: u.uWardA, uC: { value: col(PALETTE.line) } },
      vsHead: head, vs: hi + ' vec3 transformed = position; transformed.y *= vHi;',
      fsHead: 'uniform vec3 uC; varying float vHi;', fs: 'if (vHi <= 0.01) discard; gl_FragColor = vec4(uC, 0.55 * vHi);', blending: THREE.AdditiveBlending,
    }));
    pts.frustumCulled = cols.frustumCulled = false;
    wide.add(pts, cols);
  }

  // ---------- 駅別乗降客数の「熱の山」（S12。見立て = SIM） ----------
  let heatPeak: Built['heatPeak'] = null, heatNear: Built['heatNear'] = null, heatTarget: Built['heatTarget'] = null;
  {
    const cell = 250, NX = 220, NZ = 180, sig = 300;
    const x0 = target.station.x - (NX * cell) / 2, z0 = target.station.z - (NZ * cell) / 2;
    const heat = new Float32Array(NX * NZ);
    for (const s of wideData.riders) {
      const [sx, sz] = frame.project(s.c[1], s.c[0]);
      const ci = Math.round((sx - x0) / cell), cj = Math.round((sz - z0) / cell);
      for (let j = cj - 4; j <= cj + 4; j++)
        for (let i = ci - 4; i <= ci + 4; i++) {
          if (i < 0 || j < 0 || i >= NX || j >= NZ) continue;
          const dx = x0 + i * cell - sx, dz = z0 + j * cell - sz;
          heat[j * NX + i] += s.v * Math.exp(-(dx * dx + dz * dz) / (2 * sig * sig));
        }
    }
    let max = 0, mi = 0;
    heat.forEach((v, i) => { if (v > max) { max = v; mi = i; } });
    const H = (i: number, j: number) => heat[j * NX + i] / (max || 1);
    const pos: number[] = [], al: number[] = [];
    for (let j = 0; j < NZ; j++)
      for (let i = 0; i < NX; i++) {
        const a = H(i, j);
        const push = (i2: number, j2: number) => {
          const b = H(i2, j2);
          if (a < 0.004 && b < 0.004) return;
          pos.push(x0 + i * cell, a * 1600, z0 + j * cell, x0 + i2 * cell, b * 1600, z0 + j2 * cell);
          al.push(Math.sqrt(a), Math.sqrt(b));
        };
        if (i + 1 < NX) push(i + 1, j);
        if (j + 1 < NZ) push(i, j + 1);
      }
    const o = new THREE.LineSegments(lines(pos, { aA: { a: al, n: 1 } }), mat({
      uniforms: { uA: u.uHeatA, uGrow: u.uHeatGrow, uC: { value: col(PALETTE.pale) }, uW: { value: col(PALETTE.line) } },
      vsHead: 'attribute float aA; uniform float uGrow; varying float vA;', vs: 'vA = aA; vec3 transformed = position; transformed.y *= uGrow;',
      fsHead: 'uniform float uA; uniform vec3 uC; uniform vec3 uW; varying float vA;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(mix(uC, uW, vA), uA * (0.05 + 0.75 * vA));', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    wide.add(o);
    if (max > 0) {
      const px = x0 + (mi % NX) * cell, pz = z0 + Math.floor(mi / NX) * cell;
      let best = wideData.riders[0], bd = Infinity;
      for (const s of wideData.riders) { const [sx, sz] = frame.project(s.c[1], s.c[0]); const d = Math.hypot(sx - px, sz - pz); if (d < bd) { bd = d; best = s; } }
      heatPeak = { x: px, y: 1600, z: pz, name: best.n, v: best.v };
      let nb: (typeof wideData.riders)[number] | null = null;
      for (const s of wideData.riders) { const [sx, sz] = frame.project(s.c[1], s.c[0]); if (Math.hypot(sx - target.school.x, sz - target.school.z) < 2000 && (!nb || s.v > nb.v)) nb = s; }
      // 到着駅：同じ名前の駅を優先し、なければ到着駅に一番近い駅（800m 以内）
      const stName = target.station.name.replace(/駅$/, '');
      let ts: (typeof wideData.riders)[number] | null = null, td = Infinity;
      for (const s of wideData.riders) {
        const [sx, sz] = frame.project(s.c[1], s.c[0]);
        const d = Math.hypot(sx - target.station.x, sz - target.station.z) - (s.n.replace(/駅$/, '') === stName ? 1e6 : 0);
        if (d < td) { td = d; ts = s; }
      }
      if (ts && (td < 800 || td < -1e5)) {
        const [sx, sz] = frame.project(ts.c[1], ts.c[0]);
        const i = Math.min(NX - 1, Math.max(0, Math.round((sx - x0) / cell))), j = Math.min(NZ - 1, Math.max(0, Math.round((sz - z0) / cell)));
        heatTarget = { x: sx, y: H(i, j) * 1600, z: sz, name: ts.n, v: ts.v };
      }
      if (nb) {
        const [sx, sz] = frame.project(nb.c[1], nb.c[0]);
        const i = Math.min(NX - 1, Math.max(0, Math.round((sx - x0) / cell))), j = Math.min(NZ - 1, Math.max(0, Math.round((sz - z0) / cell)));
        heatNear = { x: sx, y: H(i, j) * 1600, z: sz, name: nb.n, v: nb.v };
      }
    }
  }

  // ---------- 建物（国土地理院 ベクトルタイルの建物 10 万棟を点で。面積が大きいほど大きく）----------
  let structures = 0;
  if (wideData.structures) {
    const S = wideData.structures;
    const pos: number[] = [], ar: number[] = [];
    for (let k = 0; k < S.count; k++) {
      const [x, z] = frame.project(S.p[k * 3 + 1] * S.unit, S.p[k * 3] * S.unit);
      pos.push(x, ground(x, z) + 1, z); ar.push(S.p[k * 3 + 2]);
    }
    structures = S.count;
    const o = new THREE.Points(lines(pos, { aA: { a: ar, n: 1 } }), mat({
      uniforms: { uA: u.uBldA, uPx: u.uPx, uC: { value: col(PALETTE.line) } },
      vsHead: 'attribute float aA; uniform float uPx; varying float vA;', vs: 'vA = aA; vec3 transformed = position; gl_PointSize = clamp(sqrt(aA) / 14.0, 1.0, 4.0) * uPx;',
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vA;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * clamp(0.18 + sqrt(vA) / 90.0, 0.18, 0.7));', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    wide.add(o);
  }

  // ---------- 4 層を重ねた混み具合（100m 格子・見立て）と、薄い筋（学校 → 竹芝）----------
  {
    const C = corridor;
    const pos: number[] = [], cv: number[] = [];
    for (let j = 0; j < C.nz; j++) for (let i = 0; i < C.nx; i++) {
      const x = C.x0 + (i + 0.5) * C.cell, z = C.z0 + (j + 0.5) * C.cell;
      pos.push(x, ground(x, z) + 4, z); cv.push(C.cost[j * C.nx + i]);
    }
    const o = new THREE.Points(lines(pos, { aV: { a: cv, n: 1 } }), mat({
      uniforms: { uA: u.uCostA, uPx: u.uPx, uC: { value: col(PALETTE.line) }, uP: { value: col(PALETTE.pale) } },
      vsHead: 'attribute float aV; uniform float uPx; varying float vV;', vs: 'vV = aV; vec3 transformed = position; gl_PointSize = (2.0 + 5.0 * aV) * uPx;',
      fsHead: 'uniform float uA; uniform vec3 uC; uniform vec3 uP; varying float vV;',
      fs: 'if (uA <= 0.0) discard; vec2 q = gl_PointCoord - 0.5; if (max(abs(q.x), abs(q.y)) > 0.42) discard; gl_FragColor = vec4(mix(uP, uC, vV), uA * (0.06 + 0.8 * vV * vV));', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    wide.add(o);
    // 薄い筋（橙の破線の帯。幅 40m。描き進める）
    const pp: number[] = [], pa: number[] = [], idx: number[] = [];
    let acc = 0;
    const P = C.path;
    for (let i = 1; i < P.length; i++) {
      const a = P[i - 1], b = P[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const nx = (-(b[1] - a[1]) / L) * 20, nz = ((b[0] - a[0]) / L) * 20;
      const ya = ground(a[0], a[1]) + 12, yb = ground(b[0], b[1]) + 12, k = pp.length / 3;
      pp.push(a[0] + nx, ya, a[1] + nz, a[0] - nx, ya, a[1] - nz, b[0] + nx, yb, b[1] + nz, b[0] - nx, yb, b[1] - nz);
      pa.push(acc, acc, acc + L, acc + L); acc += L;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const pg = lines(pp, { aS: { a: pa.map((v) => v / (acc || 1)), n: 1 }, aM: { a: pa, n: 1 } });
    pg.setIndex(idx);
    const path = new THREE.Mesh(pg, mat({
      uniforms: { uA: u.uPathA, uP: u.uPathP, uC: { value: col(PALETTE.accent) } },
      vsHead: 'attribute float aS; attribute float aM; varying float vS; varying float vM;', vs: 'vS = aS; vM = aM; vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform float uP; uniform vec3 uC; varying float vS; varying float vM;',
      fs: 'if (uA <= 0.0 || vS > uP || fract(vM / 160.0) > 0.62) discard; gl_FragColor = vec4(uC * 1.3, uA * 0.95);', depthTest: false, side: THREE.DoubleSide,
    }));
    path.frustumCulled = false;
    path.renderOrder = 40;
    wide.add(path);
  }

    // ---------- エリア（竹芝・渋谷青山）：地面・建物・道路・高さドット・地下鉄・地下街 ----------
  const areas: BuiltArea[] = areasIn.map((a) => buildArea(a, demMin, u, clip));
  for (const a of areas) root.add(a.group);

  // ---------- 道のり：海路・徒歩は地表の帯（橙・強調 1）、地下は深度テスト ON の 2 パス ----------
  // 帯にする区間：海・徒歩・地下街は水平の帯、地下鉄は縦の帯（真横の断面図で太く見えるように）
  const ribbonLegs = journey.legs.filter((l) => l.mode === 'sea' || l.mode === 'walk' || l.mode === 'mall' || l.mode === 'rail');
  {
    const pos: number[] = [], ss: number[] = [], id: number[] = [], rr: number[] = [];
    for (const l of ribbonLegs) {
      const pts = l.pts;
      const w = l.mode === 'sea' ? 5 : l.mode === 'rail' ? 3.5 : l.mode === 'mall' ? 1.4 : 1.9;
      const base = pos.length / 3;
      for (let i = 0; i < pts.length; i++) {
        let nx = 0, ny = 0, nz = 0;
        if (l.mode === 'rail') ny = w;
        else {
          const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
          const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
          nx = (-dz / L) * w; nz = (dx / L) * w;
        }
        pos.push(pts[i].x + nx, pts[i].y + ny, pts[i].z + nz, pts[i].x - nx, pts[i].y - ny, pts[i].z - nz);
        ss.push(l.s0 + l.cum[i], l.s0 + l.cum[i]);
        rr.push(l.mode === 'rail' ? 1 : 0, l.mode === 'rail' ? 1 : 0);
        if (i) { const k = base + i * 2; id.push(k - 2, k - 1, k, k - 1, k + 1, k); }
      }
    }
    const g = lines(pos, { aS: { a: ss, n: 1 }, aR: { a: rr, n: 1 } });
    g.setIndex(id);
    const o = new THREE.Mesh(g, mat({
      uniforms: { uA: u.uRouteA, uP: u.uRouteP, uFar: u.uRouteFar, uRailA: u.uRailRibbonA, uC: { value: col(PALETTE.accent) } },
      vsHead: 'attribute float aS; attribute float aR; varying float vS; varying float vD; varying float vR;', vs: 'vS = aS; vR = aR; vD = distance(position, cameraPosition); vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform float uP; uniform float uFar; uniform float uRailA; uniform vec3 uC; varying float vS; varying float vD; varying float vR;',
      fs: 'if (uA <= 0.0 || vS > uP) discard; float far = 1.0 - smoothstep(uFar, uFar * 2.0, vD); float k = uA * far * mix(1.0, uRailA, vR); if (k <= 0.0) discard; float head = 1.0 - smoothstep(0.0, 60.0, uP - vS); gl_FragColor = vec4(uC * (1.0 + 0.6 * head), k);',
      side: THREE.DoubleSide, depthTest: false,
    }));
    o.renderOrder = 30;
    o.frustumCulled = false;
    journeyG.add(o);
  }
  {
    // 地下の区間（大門で潜る → 大江戸線 → 半蔵門線 → 地下街 → 出口）：芯 1 本（橙）+ 縁 2 本
    const pos: number[] = [], ss: number[] = [], cc: number[] = [];
    const acc = col(PALETTE.accent), pale = col(PALETTE.pale);
    for (const l of journey.legs.filter((x) => x.mode !== 'sea' && x.mode !== 'walk')) {
      const offs = l.mode === 'rail' ? [-5, 0, 5] : [0];
      for (const o of offs) {
        for (let i = 1; i < l.pts.length; i++) {
          const a = l.pts[i - 1], b = l.pts[i];
          const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
          const nx = (-dz / L) * o, nz = (dx / L) * o;
          pos.push(a.x + nx, a.y, a.z + nz, b.x + nx, b.y, b.z + nz);
          ss.push(l.s0 + l.cum[i - 1], l.s0 + l.cum[i]);
          const c = o === 0 ? acc : pale.clone().multiplyScalar(0.4);
          cc.push(c.r, c.g, c.b, c.r, c.g, c.b);
        }
      }
    }
    const g = lines(pos, { aS: { a: ss, n: 1 }, aC: { a: cc, n: 3 } });
    const mk = (pass2: boolean) => {
      const o = new THREE.LineSegments(g, mat({
        uniforms: { uA: u.uRouteA, uP: u.uRouteP, uX: u.uXray, uFar: u.uRouteFar },
        vsHead: 'attribute float aS; attribute vec3 aC; varying float vS; varying vec3 vC; varying float vD;', vs: 'vS = aS; vC = aC; vD = distance(position, cameraPosition); vec3 transformed = position;',
        fsHead: 'uniform float uA; uniform float uP; uniform float uX; uniform float uFar; varying float vS; varying vec3 vC; varying float vD;',
        fs: `if (uA <= 0.0 || vS > uP) discard; float far = 1.0 - smoothstep(uFar, uFar * 2.0, vD); if (far <= 0.0) discard; float head = 1.0 - smoothstep(0.0, 120.0, uP - vS); gl_FragColor = vec4(vC * (0.9 + 0.5 * head), far * uA * ${pass2 ? 'uX * 1.6' : '1.0'});`,
        blending: THREE.AdditiveBlending, depthFunc: pass2 ? THREE.GreaterDepth : THREE.LessEqualDepth,
      }));
      o.frustumCulled = false;
      o.renderOrder = pass2 ? 22 : 7;
      return o;
    };
    journeyG.add(mk(false), mk(true));
    // 地下鉄区間の地表線（断面図で地面の高さが分かるように）
    const sp: number[] = [];
    for (let i = 1; i < journey.surfaceLine.length; i++) {
      const a = journey.surfaceLine[i - 1], b = journey.surfaceLine[i];
      if (a.distanceTo(b) > 80) continue;
      sp.push(a.x, a.y, a.z, b.x, b.y, b.z);
    }
    const surf = new THREE.LineSegments(lines(sp), mat({
      uniforms: { uA: u.uSurfA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.55 * uA);', depthTest: false,
    }));
    surf.frustumCulled = false;
    journeyG.add(surf);
    // 六本木：地表からホームまでの縦線（公表値のある駅だけ）
    if (journey.roppongi) {
      const r = journey.roppongi;
      const v = new THREE.LineSegments(lines([r.p.x, r.ground, r.p.z, r.p.x, r.p.y, r.p.z]), mat({
        uniforms: { uA: u.uSurfA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
        fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA);', depthTest: false,
      }));
      v.frustumCulled = false;
      journeyG.add(v);
    }
  }

  // ---------- 道のりの地形（国土地理院 DEM z14）：エリアの外の地表を薄い格子で。断面図で地面の高さが分かるように ----------
  {
    const xs = journey.legs.flatMap((l) => l.mode === 'sea' ? [] : l.pts.map((p) => p.x)), zs = journey.legs.flatMap((l) => l.mode === 'sea' ? [] : l.pts.map((p) => p.z));
    const pad = 900, cell = 60;
    const x0 = Math.min(...xs) - pad, x1 = Math.max(...xs) + pad, z0 = Math.min(...zs) - pad, z1 = Math.max(...zs) + pad;
    const inArea = (x: number, z: number) => areasIn.some((a) => Math.abs(x - a.offset.x) < a.data.radius - 5 && Math.abs(z - a.offset.z) < a.data.radius - 5);
    const pos: number[] = [];
    const seg = (ax: number, az: number, bx: number, bz: number) => {
      if (inArea(ax, az) && inArea(bx, bz)) return;
      pos.push(ax, ground(ax, az), az, bx, ground(bx, bz), bz);
    };
    for (let z = z0; z <= z1; z += cell) for (let x = x0; x + cell <= x1; x += cell) seg(x, z, x + cell, z);
    for (let x = x0; x <= x1; x += cell * 2) for (let z = z0; z + cell <= z1; z += cell) seg(x, z, x, z + cell);
    const o = new THREE.LineSegments(lines(pos), mat({
      uniforms: { uA: u.uTerrA, uC: { value: col(PALETTE.dim) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.16 * uA);', blending: THREE.AdditiveBlending,
    }));
    o.material.clippingPlanes = clip;
    o.frustumCulled = false;
    o.renderOrder = 2;
    journeyG.add(o);
  }

  // ---------- 歩行空間ネットワーク（国土交通省）：歩道は細線、横断歩道は白い島 ----------
  let netLinks = 0, crossings = 0;
  if (journey.walknet) {
    const lp: number[] = [], cp: number[] = [], cid: number[] = [];
    for (const l of journey.walknet) {
      netLinks++;
      const cross = l.s === 3;
      if (cross) crossings++;
      for (let i = 1; i < l.pts.length; i++) {
        const a = l.pts[i - 1], b = l.pts[i];
        if (!cross) { lp.push(a[0], ground(a[0], a[1]) + 0.7, a[1], b[0], ground(b[0], b[1]) + 0.7, b[1]); continue; }
        const L = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1, nx = (-(b[1] - a[1]) / L) * 2.2, nz = ((b[0] - a[0]) / L) * 2.2;
        const k = cp.length / 3;
        cp.push(a[0] + nx, ground(a[0], a[1]) + 0.8, a[1] + nz, a[0] - nx, ground(a[0], a[1]) + 0.8, a[1] - nz, b[0] + nx, ground(b[0], b[1]) + 0.8, b[1] + nz, b[0] - nx, ground(b[0], b[1]) + 0.8, b[1] - nz);
        cid.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
      }
    }
    const ln = new THREE.LineSegments(lines(lp), mat({
      uniforms: { uA: u.uNetA, uC: { value: col(PALETTE.pale) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.5 * uA);', blending: THREE.AdditiveBlending,
    }));
    const cg = lines(cp); cg.setIndex(cid);
    const cr = new THREE.Mesh(cg, mat({
      uniforms: { uA: u.uNetA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.55 * uA);', side: THREE.DoubleSide, blending: THREE.AdditiveBlending,
    }));
    ln.frustumCulled = cr.frustumCulled = false;
    ln.renderOrder = cr.renderOrder = 8;
    journeyG.add(ln, cr);
  }

  // ---------- 駅のホームと縦の通路（推定の箱は破線。公表値のある六本木だけ実線）----------
  {
    const pos: number[] = [], dd: number[] = [], solid: number[] = [];
    const seg = (a: THREE.Vector3, b: THREE.Vector3, sol: number) => { pos.push(a.x, a.y, a.z, b.x, b.y, b.z); dd.push(0, a.distanceTo(b)); solid.push(sol, sol); };
    for (const pf of journey.platforms) {
      const sol = pf.published ? 1 : 0;
      const d = pf.dir, n = new THREE.Vector3(-d.z, 0, d.x);
      const L = 80, Wd = 7, Hh = 4;
      const c = (sl: number, sw: number, sh: number) => pf.p.clone().addScaledVector(d, sl * L).addScaledVector(n, sw * Wd).add(new THREE.Vector3(0, sh * Hh, 0));
      for (const sh of [-1, 1]) for (const sw of [-1, 1]) seg(c(-1, sw, sh), c(1, sw, sh), sol);
      for (const sl of [-1, 1]) for (const sw of [-1, 1]) seg(c(sl, sw, -1), c(sl, sw, 1), sol);
      for (const sl of [-1, 1]) for (const sh of [-1, 1]) seg(c(sl, -1, sh), c(sl, 1, sh), sol);
      // 縦の通路（ホームの中央から地上まで）
      const top = pf.p.clone().setY(pf.ground);
      for (const [a, b] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        const o = new THREE.Vector3().addScaledVector(d, a * 6).addScaledVector(n, b * 6);
        seg(pf.p.clone().add(o).setY(pf.p.y + Hh), top.clone().add(o), sol);
      }
    }
    const g = lines(pos, { aD: { a: dd, n: 1 }, aSol: { a: solid, n: 1 } });
    const o = new THREE.LineSegments(g, mat({
      uniforms: { uA: u.uPlatA, uC: { value: col(PALETTE.line) } },
      vsHead: 'attribute float aD; attribute float aSol; varying float vD; varying float vSol;', vs: 'vD = aD; vSol = aSol; vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vD; varying float vSol;',
      fs: 'if (uA <= 0.0) discard; if (vSol < 0.5 && fract(vD / 6.0) > 0.55) discard; gl_FragColor = vec4(uC, uA * (vSol > 0.5 ? 0.9 : 0.6));', depthTest: false, blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    o.renderOrder = 26;
    journeyG.add(o);
  }

  // ---------- 見立ての群衆（SIM）：徒歩区間から 120m 以内の道に 14,000 点、うち路上 2,600（Recipe 08） ----------
  let crowd = 0, crowdOnRoute = 0;
  {
    const A: number[] = [], B: number[] = [], S: number[] = [];
    let k = 0;
    const add = (a: THREE.Vector3, b: THREE.Vector3) => { A.push(a.x, a.y, a.z); B.push(b.x, b.y, b.z); S.push(hash(k * 3 + 1), (0.4 + hash(k * 7 + 2)) * (hash(k) > 0.5 ? 1 : -1)); k++; };
    const legs = journey.legs.filter((l) => l.mode === 'walk');
    const totalLen = legs.reduce((s, l) => s + l.len, 0) || 1;
    for (const l of legs) {
      const share = l.len / totalLen;
      const ar = areasIn.find((a) => Math.abs(l.pts[l.pts.length - 1].x - a.offset.x) <= a.data.radius && Math.abs(l.pts[l.pts.length - 1].z - a.offset.z) <= a.data.radius);
      if (!ar) continue;
      const near = (x: number, z: number) => { let best = Infinity; for (let i = 0; i < l.pts.length; i += 4) { const d = Math.hypot(l.pts[i].x - x, l.pts[i].z - z); if (d < best) best = d; } return best; };
      const cand: { a: XZ; b: XZ; foot: boolean }[] = [];
      for (const r of ar.data.roads) {
        const foot = /footway|path|pedestrian|steps|living_street/.test(r.kind);
        for (let i = 1; i < r.pts.length; i++) {
          const a: XZ = [r.pts[i - 1][0] + ar.offset.x, r.pts[i - 1][1] + ar.offset.z], b: XZ = [r.pts[i][0] + ar.offset.x, r.pts[i][1] + ar.offset.z];
          if (near((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) < 120) cand.push({ a, b, foot });
        }
      }
      const weights = cand.map((w) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) * (w.foot ? 2.2 : 1));
      const tot = weights.reduce((x, y) => x + y, 0) || 1;
      const N = Math.round(11400 * share);
      cand.forEach((w, i) => {
        const n = Math.round((weights[i] / tot) * N);
        const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1;
        const nx = -(w.b[1] - w.a[1]) / L, nz = (w.b[0] - w.a[0]) / L;
        for (let j = 0; j < n; j++) {
          const off = (hash(k * 13 + 5) - 0.5) * (w.foot ? 4 : 9);
          add(new THREE.Vector3(w.a[0] + nx * off, ground(w.a[0], w.a[1]) + 1, w.a[1] + nz * off), new THREE.Vector3(w.b[0] + nx * off, ground(w.b[0], w.b[1]) + 1, w.b[1] + nz * off));
        }
      });
      const M = Math.round(2600 * share);
      for (let j = 0; j < M && l.pts.length > 1; j++) {
        const i = Math.floor(hash(k * 17 + 3) * (l.pts.length - 1));
        const off = (hash(k * 19 + 1) - 0.5) * 6;
        const a = l.pts[i].clone(), b = l.pts[i + 1].clone();
        const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
        a.x += (-dz / L) * off; a.z += (dx / L) * off; b.x += (-dz / L) * off; b.z += (dx / L) * off;
        add(a, b);
        crowdOnRoute++;
      }
    }
    crowd = k;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(A, 3));
    g.setAttribute('aB', new THREE.Float32BufferAttribute(B, 3));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 2));
    const o = new THREE.Points(g, mat({
      uniforms: { uA: u.uCrowdA, uPx: u.uPx, uTime: u.uTime, uRunner: u.uRunner, uFar: u.uRouteFar, uC: { value: col(PALETTE.line) } },
      vsHead: 'attribute vec3 aB; attribute vec2 aS; uniform float uPx; uniform float uTime; uniform vec3 uRunner; uniform float uFar; varying float vNear; varying float vFar;',
      vs: `float L = max(distance(position, aB), 1.0);
        float f = fract(aS.x + uTime * aS.y * 1.3 / L);
        vec3 transformed = mix(position, aB, f);
        vec2 d = transformed.xz - uRunner.xz; float r = length(d);
        float push = (1.0 - smoothstep(6.0, 22.0, r)) * 10.0;
        transformed.xz += normalize(d + vec2(0.001)) * push;
        vNear = 1.0 - smoothstep(10.0, 34.0, r);
        gl_PointSize = (2.6 + vNear * 1.6) * uPx;
        vFar = 1.0 - smoothstep(uFar, uFar * 2.0, distance(transformed, cameraPosition));`,
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vNear; varying float vFar;',
      fs: 'if (uA <= 0.0 || vFar <= 0.0) discard; gl_FragColor = vec4(uC, uA * vFar * (0.75 + 0.25 * vNear));', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    o.renderOrder = 25;
    o.name = 'crowd';
    journeyG.add(o);
  }

  // ---------- 目印：ターゲットの学校（白い柱と輪。ロック枠は HUD 側で橙）と、歩く人・電車の位置（白い輪） ----------
  {
    const y = ground(target.school.x, target.school.z);
    const ring = new THREE.Mesh(new THREE.RingGeometry(18, 20, 64).rotateX(-Math.PI / 2), mat({
      uniforms: { uA: u.uMarkA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.9);', side: THREE.DoubleSide, depthTest: false,
    }));
    ring.position.set(target.school.x, y + 1.5, target.school.z);
    ring.renderOrder = 31;
    const pole = new THREE.LineSegments(lines([target.school.x, y, target.school.z, target.school.x, y + 160, target.school.z]), mat({
      uniforms: { uA: u.uMarkA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.7);', depthTest: false,
    }));
    journeyG.add(ring, pole);
  }
  const runner = new THREE.Mesh(new THREE.RingGeometry(9, 10.5, 48).rotateX(-Math.PI / 2), mat({
    uniforms: { uA: u.uRunnerA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
    fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA);', side: THREE.DoubleSide, depthTest: false,
  }));
  runner.renderOrder = 32;
  runner.frustumCulled = false;
  journeyG.add(runner);

  return {
    root, wide, journeyG, areas, clipFront, runner, wards, wardIdx, topWardIdx, heatPeak, heatNear, heatTarget, ground,
    counts: { contourSeg, popCells: wideData.pop.length, popTotal: (wide.userData as Record<string, number>).popTotal ?? 0, railLines, subwayLines, riders: wideData.riders.length, schools: wideData.schools.length, crowd, crowdOnRoute, structures, cells: corridor.nx * corridor.nz, netLinks, crossings },
  };
}

// ---------------- 1 エリア分 ----------------
function buildArea(a: AreaIn, worldMin: number, u: U, clip: THREE.Plane[]): BuiltArea {
  const data: AreaData = a.data;
  const au = areaU();
  const group = new THREE.Group();
  const yOff = data.dem.min - worldMin;
  group.position.set(a.offset.x, yOff, a.offset.z);
  const R = data.radius;
  const ground = (x: number, z: number) => data.dem.at(x, z);
  const W = 'vec4 wp = modelMatrix * vec4(transformed, 1.0);';

  // 地面：黒い面で地下を隠す
  {
    const n = 48;
    const g = new THREE.PlaneGeometry(2 * R, 2 * R, n, n);
    g.rotateX(-Math.PI / 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setY(i, ground(p.getX(i), p.getZ(i)) - 0.4);
    const face = new THREE.Mesh(g, mat({
      uniforms: { uA: au.uGroundA }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(vec3(0.006, 0.009, 0.013), 1.0);', transparent: false, depthWrite: true, polygonOffset: 2,
    }));
    face.material.clippingPlanes = clip;
    face.renderOrder = 2;
    const grid = new THREE.LineSegments(new THREE.WireframeGeometry(g), mat({
      uniforms: { uA: au.uGroundA, uC: { value: col(PALETTE.dim) } }, vs: 'vec3 transformed = position; transformed.y += 0.3;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.09 * uA);', blending: THREE.AdditiveBlending,
    }));
    grid.material.clippingPlanes = clip;
    group.add(face, grid);
  }

  // 建物：黒い不透明面 + 辺。出現は辺が先、面が後（Recipe 03）
  let buildings = 0, edges = 0, lod2 = 0;
  {
    let pos: Float32Array, idx: Uint32Array | number[], ePos: Float32Array;
    if (data.plateau) {
      pos = data.plateau.pos; idx = data.plateau.idx; ePos = data.plateau.edges;
      buildings = data.plateau.count; lod2 = data.plateau.lod2Count ?? 0;
    } else {
      const p: number[] = [], id: number[] = [], e: number[] = [];
      for (const b of data.buildings) {
        const ring = b.ring;
        if (ring.length < 3) continue;
        let cx = 0, cz = 0; for (const q of ring) { cx += q[0]; cz += q[1]; } cx /= ring.length; cz /= ring.length;
        const base = ground(cx, cz) + b.minHeight, top = ground(cx, cz) + b.height;
        const s = p.length / 3;
        for (const q of ring) p.push(q[0], top, q[1]);
        try { for (const t of THREE.ShapeUtils.triangulateShape(ring.map((q) => new THREE.Vector2(q[0], q[1])), [])) id.push(s + t[0], s + t[2], s + t[1]); } catch { /* 屋根なし */ }
        for (let i = 0; i < ring.length; i++) {
          const q0 = ring[i], q1 = ring[(i + 1) % ring.length];
          const w = p.length / 3;
          p.push(q0[0], base, q0[1], q1[0], base, q1[1], q1[0], top, q1[1], q0[0], top, q0[1]);
          id.push(w, w + 1, w + 2, w, w + 2, w + 3);
          e.push(q0[0], top, q0[1], q1[0], top, q1[1], q0[0], base, q0[1], q0[0], top, q0[1]);
        }
        buildings++;
      }
      pos = new Float32Array(p); idx = id; ePos = new Float32Array(e);
    }
    edges = ePos.length / 6;
    const head = 'uniform vec2 uCenter; uniform float uR; uniform float uY; varying float vD; varying float vY; varying vec3 vP; varying float vZ;';
    const vs = `vec3 transformed = position; transformed.y *= uY; ${W} vD = length(wp.xz - uCenter); vY = position.y; vP = wp.xyz; vZ = -(viewMatrix * wp).z;`;
    // 視線の切り抜き：カメラから見ている点までの線の近く（uCut m 以内）の建物を消す。見ている点のそばは残す
    const cut = 'uniform vec3 uCam; uniform vec3 uTgt; uniform float uCut; varying vec3 vP; varying float vZ;';
    const cutFs = 'if (uCut > 0.0) { vec3 ab = uTgt - uCam; float h = clamp(dot(vP - uCam, ab) / max(dot(ab, ab), 1.0), 0.0, 0.85); if (distance(vP, uCam + ab * h) < uCut * (0.5 + h)) discard; }';
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    fg.setIndex(Array.isArray(idx) ? idx : new THREE.BufferAttribute(idx, 1));
    fg.computeVertexNormals();
    const faces = new THREE.Mesh(fg, mat({
      uniforms: { uCenter: au.uCenter, uR: au.uFaceR, uY: u.uCityY, uA: au.uCityA, uCam: u.uCam, uTgt: u.uTgt, uCut: u.uCut },
      vsHead: head + ' varying float vN;', vs: vs + ' vN = normal.y;',
      fsHead: 'uniform float uR; uniform float uA; varying float vD; varying float vY; varying float vN; ' + cut,
      fs: cutFs + ' if (vD > uR || uA <= 0.0) discard; gl_FragColor = vec4(vec3(0.010, 0.013, 0.018) + vec3(0.012) * max(vN, 0.0), 1.0);',
      transparent: false, depthWrite: true, polygonOffset: 1, side: THREE.DoubleSide,
    }));
    faces.material.clippingPlanes = clip;
    faces.renderOrder = 3;
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(ePos, 3));
    const edgeM = new THREE.LineSegments(eg, mat({
      uniforms: { uCenter: au.uCenter, uR: au.uEdgeR, uY: u.uCityY, uA: au.uCityA, uC: { value: col(PALETTE.line) }, uP: { value: col(PALETTE.pale) }, uCam: u.uCam, uTgt: u.uTgt, uCut: u.uCut },
      vsHead: head, vs,
      fsHead: 'uniform float uR; uniform float uA; uniform vec3 uC; uniform vec3 uP; varying float vD; varying float vY; ' + cut,
      fs: `${cutFs} if (vD > uR || uA <= 0.0) discard;
        float front = 1.0 - smoothstep(0.0, 70.0, uR - vD);
        float far = mix(1.0, 0.32, smoothstep(500.0, 3000.0, vZ));
        gl_FragColor = vec4(mix(uP, uC, clamp(vY / 120.0, 0.0, 1.0)) + front * 0.4, uA * far * (0.42 + 0.4 * front));`,
    }));
    edgeM.material.clippingPlanes = clip;
    faces.frustumCulled = edgeM.frustumCulled = false;
    edgeM.renderOrder = 4;
    group.add(faces, edgeM);
  }

  // 道路（国土地理院 道路中心線 / OSM）
  {
    const pos: number[] = [], br: number[] = [];
    for (const r of data.roads) {
      const foot = /footway|path|pedestrian|steps|living_street/.test(r.kind);
      for (let i = 1; i < r.pts.length; i++) {
        const p0 = r.pts[i - 1], p1 = r.pts[i];
        pos.push(p0[0], ground(p0[0], p0[1]) + 0.5, p0[1], p1[0], ground(p1[0], p1[1]) + 0.5, p1[1]);
        br.push(foot ? 1 : 0.6, foot ? 1 : 0.6);
      }
    }
    const o = new THREE.LineSegments(lines(pos, { aB: { a: br, n: 1 } }), mat({
      uniforms: { uA: au.uRoadA, uC: { value: col(PALETTE.dim) } }, vsHead: 'attribute float aB; varying float vB;', vs: 'vB = aB; vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vB;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.55 * vB);', blending: THREE.AdditiveBlending,
    }));
    o.material.clippingPlanes = clip;
    o.frustumCulled = false;
    group.add(o);
  }

  // 高さドット柱（Recipe 02：3px・縦 20m・80%）
  let dots = 0;
  {
    const pos: number[] = [];
    for (let x = -R + 125; x <= R; x += 250)
      for (let z = -R + 125; z <= R; z += 250)
        for (let y = 20; y <= 200; y += 20) { pos.push(x, ground(x, z) + y, z); dots++; }
    const o = new THREE.Points(lines(pos), mat({
      uniforms: { uA: au.uDotsA, uPx: u.uPx, uC: { value: col(PALETTE.line) } }, vsHead: 'uniform float uPx;', vs: 'vec3 transformed = position; gl_PointSize = 3.0 * uPx;',
      fsHead: 'uniform float uA; uniform vec3 uC;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.8 * uA);',
    }));
    o.frustumCulled = false;
    group.add(o);
  }

  // まわりの地下鉄（国土数値情報。深さは推定）：2 パス
  const subwayNames: string[] = [];
  {
    const pos: number[] = [], cc: number[] = [];
    const gray = col(PALETTE.pale), tmp = new THREE.Color();
    for (const l of data.underground) {
      const passage = l.kind === 'passage';
      if (!passage && l.name && !subwayNames.includes(l.name)) subwayNames.push(l.name);
      tmp.set(l.color ?? PALETTE.pale).lerp(gray, 0.55);
      for (let i = 1; i < l.pts.length; i++) {
        const p0 = l.pts[i - 1], p1 = l.pts[i];
        const d = Math.max(passage ? 3 : 8, l.depth) * DEPTH_X;
        pos.push(p0[0], ground(p0[0], p0[1]) - d, p0[1], p1[0], ground(p1[0], p1[1]) - d, p1[1]);
        cc.push(tmp.r * 0.8, tmp.g * 0.8, tmp.b * 0.8, tmp.r * 0.8, tmp.g * 0.8, tmp.b * 0.8);
      }
    }
    const g = lines(pos, { aC: { a: cc, n: 3 } });
    const mk = (pass2: boolean) => {
      const o = new THREE.LineSegments(g, mat({
        uniforms: { uA: au.uSubA, uX: u.uXray }, vsHead: 'attribute vec3 aC; varying vec3 vC;', vs: 'vC = aC; vec3 transformed = position;',
        fsHead: 'uniform float uA; uniform float uX; varying vec3 vC;',
        fs: `if (uA <= 0.0) discard; gl_FragColor = vec4(vC * 1.3, uA * ${pass2 ? 'uX' : '1.0'});`,
        blending: THREE.AdditiveBlending, depthFunc: pass2 ? THREE.GreaterDepth : THREE.LessEqualDepth,
      }));
      o.frustumCulled = false;
      o.renderOrder = pass2 ? 20 : 5;
      return o;
    };
    group.add(mk(false), mk(true));
  }

  // 地下街（PLATEAU LOD4）：階ごとの黒い床で下の階を隠す
  let mallBox: THREE.Box3 | null = null, mallLevels = 0;
  if (data.mall && data.mall.idx.length) {
    const M = data.mall;
    mallLevels = M.levels?.length ?? 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    g.setAttribute('aType', new THREE.BufferAttribute(Float32Array.from(M.type ?? new Uint8Array(M.pos.length / 3).fill(3)), 1));
    g.setIndex(new THREE.BufferAttribute(M.idx, 1));
    g.computeBoundingBox();
    // 地下街の縦の強調は、道のり（journey.ts）と同じくエリア中心の地表を基準にする
    const gy = ground(0, 0);
    mallBox = g.boundingBox!.clone();
    mallBox.min.y = gy + (mallBox.min.y - gy) * DEPTH_X + yOff; mallBox.max.y = gy + yOff;
    mallBox.min.x += a.offset.x; mallBox.max.x += a.offset.x; mallBox.min.z += a.offset.z; mallBox.max.z += a.offset.z;
    const head = 'uniform float uGy; varying float vT;';
    const vs = `vec3 transformed = position; transformed.y = uGy + (position.y - uGy) * ${DEPTH_X.toFixed(1)};`;
    const faces = new THREE.Mesh(g, mat({
      uniforms: { uA: au.uMallA, uGy: { value: gy } }, vsHead: head + ' attribute float aType;', vs: vs + ' vT = aType;',
      fsHead: 'uniform float uA; varying float vT;',
      fs: 'if (uA <= 0.0 || vT > 1.5) discard; gl_FragColor = vec4(vT < 0.5 ? vec3(0.03, 0.04, 0.05) : vec3(0.012, 0.015, 0.02), 1.0);',
      transparent: false, depthWrite: true, polygonOffset: 1, side: THREE.DoubleSide,
    }));
    faces.material.clippingPlanes = clip;
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(M.edges, 3));
    const mk = (pass2: boolean) => {
      const o = new THREE.LineSegments(eg, mat({
        uniforms: { uA: au.uMallA, uGy: { value: gy }, uX: u.uXray, uC: { value: col(PALETTE.pale) }, uW: { value: col(PALETTE.line) }, uLevelY: u.uLevelY },
        vsHead: head + ' varying float vWy;', vs: vs + ' vWy = (modelMatrix * vec4(transformed, 1.0)).y;',
        fsHead: 'uniform float uA; uniform float uX; uniform vec3 uC; uniform vec3 uW; uniform float uLevelY; varying float vWy;',
        // いま歩いている階（uLevelY の ±数 m）の線だけ明るく。階を上がるたびに明るい階が上へ移る
        fs: `if (uA <= 0.0) discard; float hi = 1.0 - smoothstep(3.0, 9.0, abs(vWy - uLevelY)); gl_FragColor = vec4(mix(uC, uW, hi), uA * (${pass2 ? 'uX * 0.45' : '0.3'} + hi * 0.55));`,
        blending: THREE.AdditiveBlending, depthFunc: pass2 ? THREE.GreaterDepth : THREE.LessEqualDepth,
      }));
      o.material.clippingPlanes = clip;
      o.frustumCulled = false;
      o.renderOrder = pass2 ? 21 : 6;
      return o;
    };
    faces.frustumCulled = false;
    faces.renderOrder = 3;
    group.add(faces, mk(false), mk(true));
  }

  return { key: a.key, group, u: au, buildings, lod2, edges, roads: data.roads.length, mallLevels, mallBox, subwayNames, dots };
}
