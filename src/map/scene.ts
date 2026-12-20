// TOKYO SCHOOL MAP の 3D シーン。データをジオメトリに変換し（Stage 02）、演出レシピの素材を付ける（Stage 03）。
import * as THREE from 'three';
import type { AreaData, XZ } from '../data';
import type { LocalFrame } from '../geo';
import type { RoutePlan } from '../route';
import { mat, col, PALETTE, type U } from './materials';
import { wardOf, type Wide } from './datasets';

export const VEX = 3; // 等高線の縦強調（ALT ×3）
export const DEPTH_X = 2; // 地下の縦強調（DEPTH ×2）
export const POP_M = 0.12; // 人口柱の高さ（m / 人）

export interface Target {
  school: { name: string; ward: string; kind: string; address: string; lat: number; lng: number; x: number; z: number; idx: number };
  station: { name: string; lat: number; lng: number; x: number; z: number; lines: string[] };
}

export interface Built {
  root: THREE.Group;
  wide: THREE.Group;
  area: THREE.Group;
  clipFront: THREE.Plane;
  route: { pts: THREE.Vector3[]; cum: number[]; len: number };
  wards: { name: string; count: number }[];
  wardIdx: number; topWardIdx: number;
  heatPeak: { x: number; y: number; z: number; name: string; v: number } | null;
  counts: {
    contourSeg: number; popCells: number; popTotal: number; railLines: number; subwayLines: number; riders: number; schools: number;
    buildings: number; edges: number; roads: number; crowd: number; crowdOnRoute: number; mallLevels: number; dots: number; lod2: number;
  };
  ground: (x: number, z: number) => number;
  mallBox: THREE.Box3 | null;
  subwayNames: string[];
  sectionZ: number;
}

const hash = (n: number) => { let x = n | 0; x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); x = Math.imul(x ^ (x >>> 16), 0x45d9f3b); return ((x ^ (x >>> 16)) >>> 0) / 4294967295; };

function lines(pos: number[], extra: Record<string, { a: number[]; n: number }> = {}) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  for (const [k, v] of Object.entries(extra)) g.setAttribute(k, new THREE.Float32BufferAttribute(v.a, v.n));
  return g;
}

export function buildScene(data: AreaData, frame: LocalFrame, wideData: Wide, target: Target, plan: RoutePlan, u: U): Built {
  const root = new THREE.Group();
  const wide = new THREE.Group();
  const area = new THREE.Group();
  root.add(wide, area);
  const R = data.radius;
  const ground = (x: number, z: number) => (Math.abs(x) <= R && Math.abs(z) <= R ? data.dem.at(x, z) : 0);
  const demMin = data.dem.min;
  u.uCenter.value.set(target.station.x, target.station.z);
  const clipFront = new THREE.Plane(new THREE.Vector3(0, 0, 1), 1e9); // 断面図のとき手前（北側＝カメラ側）を切る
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
  let heatPeak: Built['heatPeak'] = null;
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
    }
  }

  // ---------- 地面（標高）：黒い面で地下を隠す ----------
  {
    const n = 48;
    const g = new THREE.PlaneGeometry(2 * R, 2 * R, n, n);
    g.rotateX(-Math.PI / 2);
    const p = g.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < p.count; i++) p.setY(i, ground(p.getX(i), p.getZ(i)) - 0.4);
    const face = new THREE.Mesh(g, mat({
      uniforms: { uA: u.uGroundA }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(vec3(0.006, 0.009, 0.013), 1.0);', transparent: false, depthWrite: true, polygonOffset: 2,
    }));
    face.material.clippingPlanes = clip;
    face.renderOrder = 2;
    const grid = new THREE.LineSegments(new THREE.WireframeGeometry(g), mat({
      uniforms: { uA: u.uGroundA, uC: { value: col(PALETTE.dim) } }, vs: 'vec3 transformed = position; transformed.y += 0.3;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.09 * uA);', blending: THREE.AdditiveBlending,
    }));
    grid.material.clippingPlanes = clip;
    area.add(face, grid);
  }

  // ---------- 建物：黒い不透明面 + 発光する辺。出現は辺が先、面が後（Recipe 03） ----------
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
        try { for (const t of THREE.ShapeUtils.triangulateShape(ring.map((q) => new THREE.Vector2(q[0], q[1])), [])) id.push(s + t[0], s + t[2], s + t[1]); } catch { /* skip roof */ }
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i], c = ring[(i + 1) % ring.length];
          const w = p.length / 3;
          p.push(a[0], base, a[1], c[0], base, c[1], c[0], top, c[1], a[0], top, a[1]);
          id.push(w, w + 1, w + 2, w, w + 2, w + 3);
          e.push(a[0], top, a[1], c[0], top, c[1], a[0], base, a[1], a[0], top, a[1]);
        }
        buildings++;
      }
      pos = new Float32Array(p); idx = id; ePos = new Float32Array(e);
    }
    edges = ePos.length / 6;
    const head = 'uniform vec2 uCenter; uniform float uR; uniform float uY; varying float vD; varying float vY; varying vec3 vP; varying float vZ;';
    const vs = 'vec3 transformed = position; vD = length(position.xz - uCenter); vY = position.y; transformed.y *= uY; vP = transformed; vZ = -(modelViewMatrix * vec4(transformed, 1.0)).z;';
    const cut = 'uniform vec3 uCam; uniform float uCut; varying vec3 vP; varying float vZ;';
    const cutFs = 'if (uCut > 0.0 && distance(vP, uCam) < uCut) discard;';
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    fg.setIndex(Array.isArray(idx) ? idx : new THREE.BufferAttribute(idx, 1));
    fg.computeVertexNormals();
    const faces = new THREE.Mesh(fg, mat({
      uniforms: { uCenter: u.uCenter, uR: u.uFaceR, uY: u.uCityY, uA: u.uCityA, uCam: u.uCam, uCut: u.uCut },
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
      uniforms: { uCenter: u.uCenter, uR: u.uEdgeR, uY: u.uCityY, uA: u.uCityA, uC: { value: col(PALETTE.line) }, uP: { value: col(PALETTE.pale) }, uCam: u.uCam, uCut: u.uCut },
      vsHead: head, vs,
      fsHead: 'uniform float uR; uniform float uA; uniform vec3 uC; uniform vec3 uP; varying float vD; varying float vY; ' + cut,
      fs: `${cutFs} if (vD > uR || uA <= 0.0) discard;
        float front = 1.0 - smoothstep(0.0, 70.0, uR - vD);
        float far = mix(1.0, 0.32, smoothstep(500.0, 3000.0, vZ)); // 引きの絵で線が重なって白飛びしないように
        gl_FragColor = vec4(mix(uP, uC, clamp(vY / 120.0, 0.0, 1.0)) + front * 0.4, uA * far * (0.42 + 0.4 * front));`,
    }));
    edgeM.material.clippingPlanes = clip;
    faces.frustumCulled = edgeM.frustumCulled = false;
    edgeM.renderOrder = 4;
    area.add(faces, edgeM);
  }

  // ---------- 道路（国土地理院 道路中心線 / OSM） ----------
  const walk: { a: XZ; b: XZ; foot: boolean }[] = [];
  {
    const pos: number[] = [], br: number[] = [];
    for (const r of data.roads) {
      const foot = /footway|path|pedestrian|steps|living_street/.test(r.kind);
      for (let i = 1; i < r.pts.length; i++) {
        const a = r.pts[i - 1], b = r.pts[i];
        pos.push(a[0], ground(a[0], a[1]) + 0.5, a[1], b[0], ground(b[0], b[1]) + 0.5, b[1]);
        br.push(foot ? 1 : 0.6, foot ? 1 : 0.6);
        walk.push({ a, b, foot });
      }
    }
    const o = new THREE.LineSegments(lines(pos, { aB: { a: br, n: 1 } }), mat({
      uniforms: { uA: u.uRoadA, uC: { value: col(PALETTE.dim) } }, vsHead: 'attribute float aB; varying float vB;', vs: 'vB = aB; vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vB;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.55 * vB);', blending: THREE.AdditiveBlending,
    }));
    o.material.clippingPlanes = clip;
    o.frustumCulled = false;
    area.add(o);
  }

  // ---------- 高さドット柱（Recipe 02：3px・縦 20m・80%） ----------
  let dots = 0;
  {
    const pos: number[] = [];
    for (let x = -R + 125; x <= R; x += 250)
      for (let z = -R + 125; z <= R; z += 250)
        for (let y = 20; y <= 200; y += 20) { pos.push(x, ground(x, z) + y, z); dots++; }
    const o = new THREE.Points(lines(pos), mat({
      uniforms: { uA: u.uDotsA, uPx: u.uPx, uC: { value: col(PALETTE.line) } }, vsHead: 'uniform float uPx;', vs: 'vec3 transformed = position; gl_PointSize = 3.0 * uPx;',
      fsHead: 'uniform float uA; uniform vec3 uC;', fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, 0.8 * uA);',
    }));
    o.frustumCulled = false;
    area.add(o);
  }

  // ---------- 地下鉄・地下通路：深度テスト ON の 2 パス（Recipe 04）。縁 2 本 + 芯 1 本 ----------
  const subwayNames: string[] = [];
  {
    const pos: number[] = [], cc: number[] = [];
    const gray = col(PALETTE.pale), tmp = new THREE.Color();
    for (const l of data.underground) {
      const passage = l.kind === 'passage';
      if (!passage && l.name && !subwayNames.includes(l.name)) subwayNames.push(l.name);
      tmp.set(l.color ?? PALETTE.pale).lerp(gray, 0.5);
      const off = passage ? [0] : [-4, 0, 4];
      for (const o of off) {
        for (let i = 1; i < l.pts.length; i++) {
          const a = l.pts[i - 1], b = l.pts[i];
          const dx = b[0] - a[0], dz = b[1] - a[1], L = Math.hypot(dx, dz) || 1;
          const nx = (-dz / L) * o, nz = (dx / L) * o;
          const d = Math.max(passage ? 3 : 8, l.depth) * DEPTH_X;
          pos.push(a[0] + nx, ground(a[0], a[1]) - d, a[1] + nz, b[0] + nx, ground(b[0], b[1]) - d, b[1] + nz);
          const c = o === 0 && !passage ? tmp : gray;
          const k = o === 0 ? 1 : 0.55;
          cc.push(c.r * k, c.g * k, c.b * k, c.r * k, c.g * k, c.b * k);
        }
      }
    }
    const g = lines(pos, { aC: { a: cc, n: 3 } });
    const mk = (pass2: boolean) => {
      const m = mat({
        uniforms: { uA: u.uSubA, uX: u.uXray }, vsHead: 'attribute vec3 aC; varying vec3 vC;', vs: 'vC = aC; vec3 transformed = position;',
        fsHead: 'uniform float uA; uniform float uX; varying vec3 vC;',
        fs: `if (uA <= 0.0) discard; gl_FragColor = vec4(vC * 1.3, uA * ${pass2 ? 'uX' : '1.0'});`,
        blending: THREE.AdditiveBlending, depthFunc: pass2 ? THREE.GreaterDepth : THREE.LessEqualDepth,
      });
      const o = new THREE.LineSegments(g, m);
      o.frustumCulled = false;
      o.renderOrder = pass2 ? 20 : 5;
      return o;
    };
    area.add(mk(false), mk(true));
  }

  // ---------- 地下街（PLATEAU LOD4）：階ごとの黒い床で下の階を隠す ----------
  let mallBox: THREE.Box3 | null = null;
  let mallLevels = 0;
  if (data.mall && data.mall.idx.length) {
    const M = data.mall;
    mallLevels = M.levels?.length ?? 0;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    g.setAttribute('aType', new THREE.BufferAttribute(Float32Array.from(M.type ?? new Uint8Array(M.pos.length / 3).fill(3)), 1));
    g.setIndex(new THREE.BufferAttribute(M.idx, 1));
    g.computeBoundingBox();
    mallBox = g.boundingBox!.clone();
    const gy = ground((mallBox.min.x + mallBox.max.x) / 2, (mallBox.min.z + mallBox.max.z) / 2);
    const scaleY = (y: number) => gy + (y - gy) * DEPTH_X;
    mallBox.min.y = scaleY(mallBox.min.y); mallBox.max.y = Math.min(gy, scaleY(mallBox.max.y));
    const head = `uniform float uGy; varying float vT;`;
    const vs = `vec3 transformed = position; transformed.y = uGy + (position.y - uGy) * ${DEPTH_X.toFixed(1)};`;
    const faces = new THREE.Mesh(g, mat({
      uniforms: { uA: u.uMallA, uGy: { value: gy } }, vsHead: head + ' attribute float aType;', vs: vs + ' vT = aType;',
      fsHead: 'uniform float uA; varying float vT;',
      fs: 'if (uA <= 0.0 || vT > 1.5) discard; gl_FragColor = vec4(vT < 0.5 ? vec3(0.03, 0.04, 0.05) : vec3(0.012, 0.015, 0.02), 1.0);',
      transparent: false, depthWrite: true, polygonOffset: 1, side: THREE.DoubleSide,
    }));
    faces.material.clippingPlanes = clip;
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(M.edges, 3));
    const mk = (pass2: boolean) => {
      const o = new THREE.LineSegments(eg, mat({
        uniforms: { uA: u.uMallA, uGy: { value: gy }, uX: u.uXray, uC: { value: col(PALETTE.pale) } }, vsHead: head, vs,
        fsHead: 'uniform float uA; uniform float uX; uniform vec3 uC;',
        fs: `if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * ${pass2 ? 'uX * 0.45' : '0.3'});`,
        blending: THREE.AdditiveBlending, depthFunc: pass2 ? THREE.GreaterDepth : THREE.LessEqualDepth,
      }));
      o.material.clippingPlanes = clip;
      o.frustumCulled = false;
      o.renderOrder = pass2 ? 21 : 6;
      return o;
    };
    faces.frustumCulled = false;
    faces.renderOrder = 3;
    area.add(faces, mk(false), mk(true));
  }

  // ---------- 通学路（橙・強調 1） ----------
  const path: XZ[] = [...plan.path, ...(plan.inside ?? []).slice(1)];
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i < path.length; i++) {
    if (i) {
      const a = path[i - 1], b = path[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = 6; s < L; s += 6) { const f = s / L; const x = a[0] + (b[0] - a[0]) * f, z = a[1] + (b[1] - a[1]) * f; pts.push(new THREE.Vector3(x, ground(x, z) + 1.2, z)); }
    }
    pts.push(new THREE.Vector3(path[i][0], ground(path[i][0], path[i][1]) + 1.2, path[i][1]));
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  const routeLen = cum[cum.length - 1] || 1;
  {
    // 幅 3.5m の帯
    const pos: number[] = [], ss: number[] = [], id: number[] = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      const nx = (-dz / L) * 1.75, nz = (dx / L) * 1.75;
      pos.push(pts[i].x + nx, pts[i].y, pts[i].z + nz, pts[i].x - nx, pts[i].y, pts[i].z - nz);
      ss.push(cum[i], cum[i]);
      if (i) { const k = i * 2; id.push(k - 2, k - 1, k, k - 1, k + 1, k); }
    }
    const g = lines(pos, { aS: { a: ss, n: 1 } });
    g.setIndex(id);
    const o = new THREE.Mesh(g, mat({
      uniforms: { uA: u.uRouteA, uP: u.uRouteP, uL: { value: routeLen }, uC: { value: col(PALETTE.accent) } },
      vsHead: 'attribute float aS; varying float vS;', vs: 'vS = aS; vec3 transformed = position;',
      fsHead: 'uniform float uA; uniform float uP; uniform float uL; uniform vec3 uC; varying float vS;',
      fs: 'if (uA <= 0.0 || vS > uP * uL) discard; float head = 1.0 - smoothstep(0.0, 40.0, uP * uL - vS); gl_FragColor = vec4(uC * (1.0 + head), uA);',
      side: THREE.DoubleSide, depthTest: false,
    }));
    o.renderOrder = 30;
    o.frustumCulled = false;
    area.add(o);
  }

  // ---------- 見立ての群衆（SIM）：ルートから 120m 以内の道に 14,000 点、うち路上 2,600（Recipe 08） ----------
  let crowd = 0, crowdOnRoute = 0;
  {
    const near = (p: XZ) => { let best = Infinity; for (let i = 0; i < pts.length; i += 3) { const d = Math.hypot(pts[i].x - p[0], pts[i].z - p[1]); if (d < best) best = d; } return best; };
    const cand = walk.filter((w) => near([(w.a[0] + w.b[0]) / 2, (w.a[1] + w.b[1]) / 2]) < 120);
    const A: number[] = [], B: number[] = [], S: number[] = [];
    const add = (a: THREE.Vector3, b: THREE.Vector3, k: number) => { A.push(a.x, a.y, a.z); B.push(b.x, b.y, b.z); S.push(hash(k * 3 + 1), (0.4 + hash(k * 7 + 2)) * (hash(k) > 0.5 ? 1 : -1)); };
    const weights = cand.map((w) => Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) * (w.foot ? 2.2 : 1));
    const tot = weights.reduce((a, b) => a + b, 0);
    const N = cand.length ? 11400 : 0;
    let k = 0;
    if (tot > 0)
      cand.forEach((w, i) => {
        const n = Math.round((weights[i] / tot) * N);
        const L = Math.hypot(w.b[0] - w.a[0], w.b[1] - w.a[1]) || 1;
        const nx = -(w.b[1] - w.a[1]) / L, nz = (w.b[0] - w.a[0]) / L;
        for (let j = 0; j < n; j++, k++) {
          const off = (hash(k * 13 + 5) - 0.5) * (w.foot ? 4 : 9);
          const a = new THREE.Vector3(w.a[0] + nx * off, ground(w.a[0], w.a[1]) + 1, w.a[1] + nz * off);
          const b = new THREE.Vector3(w.b[0] + nx * off, ground(w.b[0], w.b[1]) + 1, w.b[1] + nz * off);
          add(a, b, k);
        }
      });
    crowd = k;
    for (let j = 0; j < 2600 && pts.length > 1; j++, k++) {
      const i = Math.floor(hash(k * 17 + 3) * (pts.length - 1));
      const off = (hash(k * 19 + 1) - 0.5) * 6;
      const a = pts[i].clone(), b = pts[i + 1].clone();
      const dx = b.x - a.x, dz = b.z - a.z, L = Math.hypot(dx, dz) || 1;
      a.x += (-dz / L) * off; a.z += (dx / L) * off; b.x += (-dz / L) * off; b.z += (dx / L) * off;
      add(a, b, k);
      crowdOnRoute++;
    }
    crowd = k;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(A, 3));
    g.setAttribute('aB', new THREE.Float32BufferAttribute(B, 3));
    g.setAttribute('aS', new THREE.Float32BufferAttribute(S, 2));
    const o = new THREE.Points(g, mat({
      uniforms: { uA: u.uCrowdA, uPx: u.uPx, uTime: u.uTime, uRunner: u.uRunner, uC: { value: col(PALETTE.line) } },
      vsHead: 'attribute vec3 aB; attribute vec2 aS; uniform float uPx; uniform float uTime; uniform vec3 uRunner; varying float vNear;',
      vs: `float L = max(distance(position, aB), 1.0);
        float f = fract(aS.x + uTime * aS.y * 1.3 / L);
        vec3 transformed = mix(position, aB, f);
        vec2 d = transformed.xz - uRunner.xz; float r = length(d);
        float push = (1.0 - smoothstep(6.0, 22.0, r)) * 10.0;
        transformed.xz += normalize(d + vec2(0.001)) * push;
        vNear = 1.0 - smoothstep(10.0, 34.0, r);
        gl_PointSize = (2.6 + vNear * 1.6) * uPx;`,
      fsHead: 'uniform float uA; uniform vec3 uC; varying float vNear;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * (0.75 + 0.25 * vNear));', blending: THREE.AdditiveBlending,
    }));
    o.frustumCulled = false;
    o.renderOrder = 25;
    area.add(o);
  }

  // ---------- 学校・駅の目印（白。ロック枠は HUD 側で橙） ----------
  for (const p of [target.school, target.station]) {
    const y = ground(p.x, p.z);
    const ring = new THREE.Mesh(new THREE.RingGeometry(18, 20, 64).rotateX(-Math.PI / 2), mat({
      uniforms: { uA: u.uRoadA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.9);', side: THREE.DoubleSide, depthTest: false,
    }));
    ring.position.set(p.x, y + 1.5, p.z);
    ring.renderOrder = 31;
    const pole = new THREE.LineSegments(lines([p.x, y, p.z, p.x, y + 160, p.z]), mat({
      uniforms: { uA: u.uRoadA, uC: { value: col(PALETTE.line) } }, vs: 'vec3 transformed = position;', fsHead: 'uniform float uA; uniform vec3 uC;',
      fs: 'if (uA <= 0.0) discard; gl_FragColor = vec4(uC, uA * 0.7);', depthTest: false,
    }));
    area.add(ring, pole);
  }

  // 断面図の切断位置（駅を通る東西の面）
  const sectionZ = target.station.z;

  return {
    root, wide, area, clipFront, route: { pts, cum, len: routeLen }, wards, wardIdx, topWardIdx, heatPeak, ground, mallBox, subwayNames, sectionZ,
    counts: {
      contourSeg, popCells: wideData.pop.length, popTotal: (wide.userData as Record<string, number>).popTotal ?? 0, railLines, subwayLines,
      riders: wideData.riders.length, schools: wideData.schools.length, buildings, edges, roads: data.roads.length, crowd, crowdOnRoute, mallLevels, dots, lod2,
    },
  };
}

/** ルート上の位置（0..1） */
export function routeAt(b: Built, p: number, out = new THREE.Vector3()) {
  const { pts, cum, len } = b.route;
  const s = Math.min(Math.max(p, 0), 1) * len;
  let i = 1;
  while (i < cum.length - 1 && cum[i] < s) i++;
  const f = (s - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1);
  return out.copy(pts[i - 1]).lerp(pts[Math.min(i, pts.length - 1)], Math.min(Math.max(f, 0), 1));
}
