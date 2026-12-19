// AreaData → three.js シーングラフ
import * as THREE from 'three';
import type { AreaData, Polyline, XZ } from './data';
import { dominantBearing } from './data';
import type { PlateauMesh } from './plateau';
import {
  buildingMaterial, edgeMaterial, pointMaterial, terrainMaterial, ribbonMaterial, ringMaterial, mallMaterial, mallEdgeMaterial, popMaterial, sectionPlaneMaterial, type Uniforms,
} from './shaders';

export interface AreaStats {
  count: number;
  maxH: number;
  p90H: number;
  density: number; // 建物数 / km²
  bearing: number; // 卓越街路方位
  tallest: THREE.Vector3; // 最も高い建物（オービットのランドマーク候補）
  station: THREE.Vector3 | null; // 中心に最も近い駅
  stationName: string;
  undergroundCount: number;
  railLength: number;
  /** 地下表現のデータ段階：1=PLATEAU 地下街（実測）2=OSM 地下通路・地下鉄（深さは推定）3=地下データなし */
  tier: 1 | 2 | 3;
  mallCenter: THREE.Vector3 | null;
  mallLevels: number[]; // 地下街の床高さ（ローカル）
  mallExtent: number;
  mallBox: THREE.Box3 | null;
  walkPath: THREE.CatmullRomCurve3 | null; // 地下街の一人称ウォークスルー経路
  walkLevel: number;
  /** 学校モード：学校の位置・名前、駅→学校の通学路（道路に沿った最短経路。道路が無ければ直線） */
  school: THREE.Vector3 | null;
  schoolName: string;
  route: THREE.CatmullRomCurve3 | null;
  routeLength: number; // m
  routeOnRoads: boolean;
}

/** 学校モードで指定する地点（ローカル座標） */
export interface Poi { school?: { x: number; z: number; name: string }; station?: { x: number; z: number; name: string } }

export interface City {
  group: THREE.Group;
  layers: { buildings: THREE.Object3D[]; rail: THREE.Object3D[]; underground: THREE.Object3D[]; terrain: THREE.Object3D[]; markers: THREE.Object3D[]; pop: THREE.Object3D[] };
  stats: AreaStats;
  data: AreaData;
  groundAt: (x: number, z: number) => number;
  target: THREE.Vector3; // ブリーフィングのターゲット座標
  sectionPlane: THREE.Mesh | null;
  edges: THREE.LineSegments;
  points: THREE.Points;
  /** 稜線を長い順に並べ替えてから、先頭 frac だけ描く（軽量化） */
  setEdgeFraction: (frac: number) => void;
  dispose: () => void;
}

function signedArea(r: XZ[]) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return a / 2;
}

export function buildCity(data: AreaData, u: Uniforms, poi: Poi = {}): City {
  const group = new THREE.Group();
  const R = data.radius;
  const dem = data.dem;
  const groundAt = (x: number, z: number) => dem.at(x, z);
  const inside = (x: number, z: number) => Math.abs(x) <= R && Math.abs(z) <= R;

  // ---------- 建物 ----------
  const pos: number[] = [], nrm: number[] = [], rel: number[] = [], hh: number[] = [], idx: number[] = [];
  const ePos: number[] = [], eRel: number[] = [], eH: number[] = [];
  const pPos: number[] = [], pRel: number[] = [], pH: number[] = [];
  const heights: number[] = [];
  let maxH = 0;
  const tallest = new THREE.Vector3();
  let count = 0;

  const P = data.plateau;
  if (!P) for (const b of data.buildings) {
    let ring = b.ring.slice();
    const f = ring[0], l = ring[ring.length - 1];
    if (f[0] === l[0] && f[1] === l[1]) ring.pop();
    if (ring.length < 3) continue;
    let cx = 0, cz = 0;
    for (const p of ring) { cx += p[0]; cz += p[1]; }
    cx /= ring.length; cz /= ring.length;
    if (!inside(cx, cz)) continue;
    // three.js 座標（z 南向き）で上から見て反時計回りに揃える
    if (signedArea(ring) > 0) ring = ring.reverse();
    const base = groundAt(cx, cz) + b.minHeight;
    const h = Math.max(2, b.height - b.minHeight);
    heights.push(b.height);
    count++;
    if (b.height > maxH) { maxH = b.height; tallest.set(cx, base + h, cz); }

    const top = base + h;
    // 屋根（三角形分割）
    const contour = ring.map((p) => new THREE.Vector2(p[0], p[1]));
    let tris: number[][] = [];
    try { tris = THREE.ShapeUtils.triangulateShape(contour, []); } catch { tris = []; }
    const start = pos.length / 3;
    for (const p of ring) { pos.push(p[0], top, p[1]); nrm.push(0, 1, 0); rel.push(1); hh.push(h); }
    for (const t of tris) idx.push(start + t[0], start + t[2], start + t[1]);
    // 壁
    const n = ring.length;
    for (let i = 0; i < n; i++) {
      const a = ring[i], c = ring[(i + 1) % n];
      const dx = c[0] - a[0], dz = c[1] - a[1];
      const len = Math.hypot(dx, dz) || 1;
      const nx = dz / len, nz = -dx / len;
      const s = pos.length / 3;
      pos.push(a[0], base, a[1], c[0], base, c[1], c[0], top, c[1], a[0], top, a[1]);
      for (let k = 0; k < 4; k++) nrm.push(nx, 0, nz);
      rel.push(0, 0, 1, 1);
      hh.push(h, h, h, h);
      idx.push(s, s + 1, s + 2, s, s + 2, s + 3);
      // 輪郭線：屋上の辺＋縦の稜線（短い辺の稜線は省略して軽量化）
      ePos.push(a[0], top, a[1], c[0], top, c[1]);
      eRel.push(1, 1); eH.push(h, h);
      if (len > 3 || n <= 6) {
        ePos.push(a[0], base, a[1], a[0], top, a[1]);
        eRel.push(0, 1); eH.push(h, h);
      }
      pPos.push(a[0], top, a[1]);
      pRel.push(1); pH.push(h);
    }
  }

  const bGeo = new THREE.BufferGeometry();
  const eGeo = new THREE.BufferGeometry();
  const pGeo = new THREE.BufferGeometry();
  if (P) {
    // PLATEAU 建築物モデル（LOD1/LOD2 の実形状）
    const h10 = (a: Uint16Array) => Float32Array.from(a, (v) => v / 10);
    bGeo.setAttribute('position', new THREE.BufferAttribute(P.pos, 3));
    bGeo.setAttribute('normal', new THREE.BufferAttribute(P.nrm, 3, true));
    bGeo.setAttribute('aRel', new THREE.BufferAttribute(P.rel, 1, true));
    bGeo.setAttribute('aH', new THREE.BufferAttribute(h10(P.h), 1));
    bGeo.setIndex(new THREE.BufferAttribute(P.idx, 1));
    eGeo.setAttribute('position', new THREE.BufferAttribute(P.edges, 3));
    eGeo.setAttribute('aRel', new THREE.BufferAttribute(P.eRel, 1, true));
    eGeo.setAttribute('aH', new THREE.BufferAttribute(h10(P.eH), 1));
    // 点群：屋上付近の稜線頂点
    const pp: number[] = [], pr: number[] = [], ph: number[] = [];
    for (let i = 0; i < P.eRel.length; i += 2) if (P.eRel[i] > 240) { pp.push(P.edges[i * 3], P.edges[i * 3 + 1], P.edges[i * 3 + 2]); pr.push(1); ph.push(P.eH[i] / 10); }
    pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pp, 3));
    pGeo.setAttribute('aRel', new THREE.Float32BufferAttribute(pr, 1));
    pGeo.setAttribute('aH', new THREE.Float32BufferAttribute(ph, 1));
    heights.push(...P.heights);
    count = P.count;
    for (const h of P.heights) if (h > maxH) maxH = h;
    tallest.set(P.tallest[0], P.tallest[1], P.tallest[2]);
  } else {
  bGeo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  bGeo.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  bGeo.setAttribute('aRel', new THREE.Float32BufferAttribute(rel, 1));
  bGeo.setAttribute('aH', new THREE.Float32BufferAttribute(hh, 1));
  bGeo.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  eGeo.setAttribute('position', new THREE.Float32BufferAttribute(ePos, 3));
  eGeo.setAttribute('aRel', new THREE.Float32BufferAttribute(eRel, 1));
  eGeo.setAttribute('aH', new THREE.Float32BufferAttribute(eH, 1));
  pGeo.setAttribute('position', new THREE.Float32BufferAttribute(pPos, 3));
  pGeo.setAttribute('aRel', new THREE.Float32BufferAttribute(pRel, 1));
  pGeo.setAttribute('aH', new THREE.Float32BufferAttribute(pH, 1));
  }
  const bMesh = new THREE.Mesh(bGeo, buildingMaterial(u));
  bMesh.renderOrder = 2;
  bMesh.frustumCulled = false;

  // LOD2 は稜線が多く加算で白飛びしやすいので、少し薄くする
  const edges = new THREE.LineSegments(eGeo, edgeMaterial(u, P && (P.lod2Count ?? 0) > 0 ? 0.38 : 0.5));
  edges.renderOrder = 3;
  edges.frustumCulled = false;

  const points = new THREE.Points(pGeo, pointMaterial(u));
  points.renderOrder = 4;
  points.frustumCulled = false;
  group.add(bMesh, edges, points);

  // ---------- 地形 ----------
  const tSeg = 128;
  const tGeo = new THREE.PlaneGeometry(2 * R, 2 * R, tSeg, tSeg);
  tGeo.rotateX(-Math.PI / 2);
  const tp = tGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < tp.count; i++) tp.setY(i, groundAt(tp.getX(i), tp.getZ(i)) - 0.3);
  tGeo.computeVertexNormals();
  const terrain = new THREE.Mesh(tGeo, terrainMaterial(u));
  terrain.renderOrder = 0;

  // 道路（地面に沿った細い線）
  const rPos: number[] = [];
  for (const r of data.roads) {
    const major = /motorway|trunk|primary|secondary/.test(r.kind);
    for (let i = 1; i < r.pts.length; i++) {
      const a = r.pts[i - 1], b = r.pts[i];
      if (!inside(a[0], a[1]) && !inside(b[0], b[1])) continue;
      rPos.push(a[0], groundAt(a[0], a[1]) + (major ? 0.4 : 0.2), a[1], b[0], groundAt(b[0], b[1]) + (major ? 0.4 : 0.2), b[1]);
    }
  }
  const roadGeo = new THREE.BufferGeometry();
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(rPos, 3));
  roadGeo.setAttribute('aRel', new THREE.Float32BufferAttribute(new Float32Array(rPos.length / 3).fill(0.55), 1));
  roadGeo.setAttribute('aH', new THREE.Float32BufferAttribute(new Float32Array(rPos.length / 3), 1));
  const roadMat = edgeMaterial(u, 0.22);
  roadMat.uniforms.uEdgeColor = { value: new THREE.Color('#1f6f9f') };
  const roads = new THREE.LineSegments(roadGeo, roadMat);
  roads.renderOrder = 1;

  // 水域（隅田川など）
  const waterGeo = ribbonGeometry(data.water, 14, groundAt, inside, 0.6);
  const water = new THREE.Mesh(waterGeo, ribbonMaterial(u, '#1d4ed8', 0.35, false, 0.05));
  water.renderOrder = 1;
  group.add(terrain, roads, water);

  // ---------- 鉄道（地上） ----------
  // 色ごとにまとめて描く（新幹線・JR/私鉄・地下鉄の公式路線カラー）
  const byColor = (lines: Polyline[], def: string) => {
    const m = new Map<string, Polyline[]>();
    for (const l of lines) { const c = l.color ?? def; if (!m.has(c)) m.set(c, []); m.get(c)!.push(l); }
    return m;
  };
  const railObjs: THREE.Mesh[] = [];
  for (const [color, ls] of byColor(data.rails, '#ff2bd6')) {
    const m = new THREE.Mesh(ribbonGeometry(ls, 7, groundAt, inside, 1.2), ribbonMaterial(u, color, 0.95, false, 0.35));
    m.renderOrder = 5;
    railObjs.push(m);
    group.add(m);
  }

  // ---------- 地下（地下鉄・駅構内通路） ----------
  // 深さが推定値のもの（N02 の地下鉄・OSM の地下通路）は破線
  const subObjs: THREE.Mesh[] = [];
  const subLines = data.underground.filter((p) => p.kind !== 'passage');
  const passages = data.underground.filter((p) => p.kind === 'passage');
  for (const [color, ls] of byColor(subLines, '#39ff88')) {
    const m = new THREE.Mesh(ribbonGeometry(ls, 8, groundAt, inside, 0), ribbonMaterial(u, color, 0.9, true, 0.45, true));
    m.renderOrder = 6;
    subObjs.push(m);
    group.add(m);
  }
  const pasGeo = ribbonGeometry(passages, 4, groundAt, inside, 0);
  const pas = new THREE.Mesh(pasGeo, ribbonMaterial(u, '#a3ff3a', 0.85, true, 0.6, true));
  pas.renderOrder = 6;
  subObjs.push(pas);

  // ---------- e-Stat 人口メッシュ（500m） ----------
  const popObjs: THREE.Object3D[] = [];
  if (data.pop?.length) {
    const pos: number[] = [], val: number[] = [], top: number[] = [], uv: number[] = [];
    const POPMAX = 15000;
    for (const c of data.pop) {
      const x0 = Math.max(c.x0, -R), x1 = Math.min(c.x1, R), z0 = Math.max(c.z0, -R), z1 = Math.min(c.z1, R);
      if (x1 <= x0 || z1 <= z0) continue;
      const v = Math.min(1, c.pop / POPMAX);
      const ins = 6;
      const ax = x0 + ins, bx = x1 - ins, az = z0 + ins, bz = z1 - ins;
      const g = (x: number, z: number) => groundAt(x, z) + 0.8;
      // 地面のタイル
      pos.push(ax, g(ax, az), az, bx, g(bx, az), az, bx, g(bx, bz), bz, ax, g(ax, az), az, bx, g(bx, bz), bz, ax, g(ax, bz), bz);
      for (let k = 0; k < 6; k++) { val.push(v); top.push(-1); }
      uv.push(0, 0, 1, 0, 1, 1, 0, 0, 1, 1, 0, 1);
      // 中心の光柱（高さ = 人口に比例）
      const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, w = 7, h = 8 + (c.pop / POPMAX) * 260, y0 = groundAt(cx, cz);
      for (const [dx, dz] of [[1, 0], [0, 1]]) {
        const ex = dx * w, ez = dz * w;
        pos.push(cx - ex, y0, cz - ez, cx + ex, y0, cz + ez, cx + ex, y0 + h, cz + ez, cx - ex, y0, cz - ez, cx + ex, y0 + h, cz + ez, cx - ex, y0 + h, cz - ez);
        val.push(v, v, v, v, v, v);
        top.push(0, 0, 1, 0, 1, 1);
        uv.push(0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('aPop', new THREE.Float32BufferAttribute(val, 1));
    g.setAttribute('aTop', new THREE.Float32BufferAttribute(top, 1));
    g.setAttribute('aUv', new THREE.Float32BufferAttribute(uv, 2));
    const pm = new THREE.Mesh(g, popMaterial(u));
    pm.renderOrder = 4; // 建物の後に描いて道路の隙間から見せる
    pm.frustumCulled = false;
    group.add(pm);
    popObjs.push(pm);
  }
  group.add(pas);

  // ---------- PLATEAU 地下街（実測・実線） ----------
  const mallObjs: THREE.Object3D[] = [];
  let mallCenter: THREE.Vector3 | null = null;
  let mallExtent = 0;
  let mallBox: THREE.Box3 | null = null;
  let walkPath: THREE.CatmullRomCurve3 | null = null;
  let walkLevel = 0;
  let sectionPlane: THREE.Mesh | null = null;
  const M = data.mall;
  if (M && M.idx.length) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(M.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(M.nrm, 3, true));
    g.setAttribute('aType', new THREE.BufferAttribute(Float32Array.from(M.type ?? new Uint8Array(M.pos.length / 3).fill(3)), 1));
    g.setIndex(new THREE.BufferAttribute(M.idx, 1));
    const mesh = new THREE.Mesh(g, mallMaterial(u));
    const eg = new THREE.BufferGeometry();
    eg.setAttribute('position', new THREE.BufferAttribute(M.edges, 3));
    eg.setAttribute('aRel', new THREE.BufferAttribute(new Float32Array(M.edges.length / 3).fill(1), 1));
    eg.setAttribute('aH', new THREE.BufferAttribute(new Float32Array(M.edges.length / 3), 1));
    const edgesM = new THREE.LineSegments(eg, mallEdgeMaterial(u));
    mesh.renderOrder = 8; edgesM.renderOrder = 9;
    mesh.frustumCulled = edgesM.frustumCulled = false;
    group.add(mesh, edgesM);
    mallObjs.push(mesh, edgesM);
    g.computeBoundingBox();
    const bb = g.boundingBox!;
    mallCenter = new THREE.Vector3((bb.min.x + bb.max.x) / 2, groundAt((bb.min.x + bb.max.x) / 2, (bb.min.z + bb.max.z) / 2), (bb.min.z + bb.max.z) / 2);
    mallExtent = Math.max(bb.max.x - bb.min.x, bb.max.z - bb.min.z);
    mallBox = bb.clone();
    const wp = buildWalkPath(M);
    if (wp) { walkPath = wp.curve; walkLevel = wp.level; }
    // 断面図用の基準面（縦のグリッド。uClipOn のときだけ見える）
    const sp = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), sectionPlaneMaterial(u));
    sp.renderOrder = 10;
    sp.frustumCulled = false;
    sp.visible = false;
    sp.name = 'sectionPlane';
    group.add(sp);
    sectionPlane = sp;
  }

  // ---------- 駅マーカー・ターゲット ----------
  const markers: THREE.Object3D[] = [];
  let station: THREE.Vector3 | null = null;
  let stationName = '';
  let best = Infinity;
  for (const s of data.stations) {
    if (!inside(s.x, s.z)) continue;
    const d = Math.hypot(s.x, s.z);
    const y = groundAt(s.x, s.z);
    if (d < best) { best = d; station = new THREE.Vector3(s.x, y, s.z); stationName = s.name; }
    const ring = new THREE.Mesh(new THREE.PlaneGeometry(70, 70), ringMaterial(u, '#ff2bd6', 0.35, 0.55));
    ring.rotation.x = -Math.PI / 2;
    ring.position.set(s.x, y + 1.5, s.z);
    markers.push(ring);
  }
  // 学校モード：利用者が選んだ駅を「駅」とし、学校をメインのターゲットにする
  if (poi.station) {
    station = new THREE.Vector3(poi.station.x, groundAt(poi.station.x, poi.station.z), poi.station.z);
    stationName = poi.station.name;
  }
  let school: THREE.Vector3 | null = null;
  let route: THREE.CatmullRomCurve3 | null = null;
  let routeLength = 0;
  let routeOnRoads = false;
  const routeObjs: THREE.Object3D[] = [];
  if (poi.school) {
    school = new THREE.Vector3(poi.school.x, groundAt(poi.school.x, poi.school.z), poi.school.z);
    if (station) {
      const r = findRoute(data.roads, [station.x, station.z], [school.x, school.z]);
      routeOnRoads = !!r;
      const pts2 = r ?? [[station.x, station.z], [school.x, school.z]] as XZ[];
      // 直線のときは途中にも点を置き、地形に沿わせる
      const dense: XZ[] = [];
      for (let i = 0; i < pts2.length; i++) {
        if (i > 0) {
          const [ax, az] = pts2[i - 1], [bx, bz] = pts2[i];
          const n = Math.ceil(Math.hypot(bx - ax, bz - az) / 20);
          for (let k = 1; k < n; k++) dense.push([ax + ((bx - ax) * k) / n, az + ((bz - az) * k) / n]);
        }
        dense.push(pts2[i]);
      }
      for (let i = 1; i < dense.length; i++) routeLength += Math.hypot(dense[i][0] - dense[i - 1][0], dense[i][1] - dense[i - 1][1]);
      route = new THREE.CatmullRomCurve3(dense.map(([x, z]) => new THREE.Vector3(x, groundAt(x, z), z)), false, 'centripetal');
      const rm = new THREE.Mesh(
        ribbonGeometry([{ pts: dense, kind: 'route', depth: 0 }], 9, groundAt, () => true, 2.2),
        ribbonMaterial(u, '#f59e0b', 1, false, 0.8, !routeOnRoads),
      );
      rm.renderOrder = 8;
      routeObjs.push(rm);
      group.add(rm);
    }
  }
  const target = school ? school.clone() : station ? station.clone() : new THREE.Vector3(0, groundAt(0, 0), 0);
  if (!school && station && best > R * 0.6) target.set(0, groundAt(0, 0), 0);
  const tRing = new THREE.Mesh(new THREE.PlaneGeometry(260, 260), ringMaterial(u, school ? '#f59e0b' : '#ff3b30', 0.45, 1));
  tRing.rotation.x = -Math.PI / 2;
  tRing.position.copy(target).add(new THREE.Vector3(0, 2, 0));
  const pin = makePin(u, school ? '#f59e0b' : '#ff3b30');
  pin.position.copy(target);
  markers.push(tRing, pin);
  if (school && station) {
    // 利用者の駅にも目印（赤）
    const sRing = new THREE.Mesh(new THREE.PlaneGeometry(150, 150), ringMaterial(u, '#ff3b30', 0.6, 0.9));
    sRing.rotation.x = -Math.PI / 2;
    sRing.position.copy(station).add(new THREE.Vector3(0, 2, 0));
    const sPin = makePin(u, '#ff3b30', 0.55);
    sPin.position.copy(station);
    markers.push(sRing, sPin);
  }
  for (const m of markers) { m.renderOrder = 7; group.add(m); }

  heights.sort((a, b) => a - b);
  const p90H = heights.length ? heights[Math.floor(heights.length * 0.9)] : 10;
  let railLength = 0;
  for (const r of data.rails) for (let i = 1; i < r.pts.length; i++) railLength += Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]);

  const stats: AreaStats = {
    count,
    maxH: Math.max(maxH, 10),
    p90H,
    density: count / ((2 * R * 2 * R) / 1e6),
    bearing: dominantBearing(data.roads),
    tallest,
    station,
    stationName,
    undergroundCount: data.underground.length,
    railLength,
    tier: mallCenter ? 1 : data.underground.length ? 2 : 3,
    mallCenter,
    mallLevels: M?.levels ?? [],
    mallExtent,
    mallBox,
    walkPath,
    walkLevel,
    school,
    schoolName: poi.school?.name ?? '',
    route,
    routeLength,
    routeOnRoads,
  };

  const layers = {
    buildings: [bMesh, edges, points],
    rail: railObjs,
    underground: [...subObjs, ...mallObjs],
    pop: popObjs,
    terrain: [terrain, roads, water],
    markers: [...markers, ...routeObjs],
  };

  let sorted = false;
  const setEdgeFraction = (frac: number) => {
    const g = edges.geometry;
    const n = g.attributes.position.count / 2;
    if (frac < 1 && !sorted) { sortSegmentsByLength(g); sorted = true; }
    g.setDrawRange(0, frac >= 1 ? Infinity : Math.max(2, Math.floor(n * frac) * 2));
  };

  return {
    group, layers, stats, data, groundAt, target, sectionPlane, edges, points, setEdgeFraction,
    dispose() {
      group.traverse((o) => {
        const m = o as THREE.Mesh;
        if (m.geometry) m.geometry.dispose();
        const mat = m.material as THREE.Material | THREE.Material[] | undefined;
        if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
        else mat?.dispose();
      });
    },
  };
}

/** ポリラインを水平リボン（帯）に変換。depth>0 は地下、<0 は高架 */
function ribbonGeometry(lines: Polyline[], width: number, groundAt: (x: number, z: number) => number, inside: (x: number, z: number) => boolean, lift: number) {
  const pos: number[] = [], dist: number[] = [], side: number[] = [], idx: number[] = [];
  for (const l of lines) {
    const pts = l.pts;
    if (pts.length < 2) continue;
    if (!pts.some((p) => inside(p[0], p[1]))) continue;
    let acc = 0;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      const prev = pts[Math.max(0, i - 1)], next = pts[Math.min(pts.length - 1, i + 1)];
      let dx = next[0] - prev[0], dz = next[1] - prev[1];
      const len = Math.hypot(dx, dz) || 1;
      dx /= len; dz /= len;
      if (i > 0) acc += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      const nx = -dz * width * 0.5, nz = dx * width * 0.5;
      const y = groundAt(p[0], p[1]) - l.depth + lift;
      const s = pos.length / 3;
      pos.push(p[0] + nx, y, p[1] + nz, p[0] - nx, y, p[1] - nz);
      dist.push(acc, acc);
      side.push(-1, 1);
      if (i > 0) idx.push(s - 2, s - 1, s, s - 1, s + 1, s);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aDist', new THREE.Float32BufferAttribute(dist, 1));
  g.setAttribute('aSide', new THREE.Float32BufferAttribute(side, 1));
  g.setIndex(pos.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(idx, 1) : new THREE.Uint16BufferAttribute(idx, 1));
  return g;
}

/** ターゲットピン：細い光柱＋浮遊する逆三角形 */
function makePin(u: Uniforms, color = '#ff3b30', scale = 1) {
  const g = new THREE.Group();
  const H = 320 * scale;
  const beamGeo = new THREE.CylinderGeometry(0.8, 0.8, H, 6, 1, true);
  beamGeo.translate(0, H / 2, 0);
  const beam = new THREE.Mesh(beamGeo, new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.55, blending: THREE.AdditiveBlending, depthWrite: false }));
  const cone = new THREE.Mesh(new THREE.ConeGeometry(9 * scale, 22 * scale, 4), new THREE.MeshBasicMaterial({ color, wireframe: true, transparent: true, opacity: 0.95 }));
  cone.rotation.x = Math.PI;
  cone.position.y = H + 20 * scale;
  g.add(beam, cone);
  g.onBeforeRender = () => { cone.rotation.y = u.uTime.value * 1.5; };
  // onBeforeRender は Group では呼ばれないため cone 側にも設定
  cone.onBeforeRender = () => { cone.rotation.y = u.uTime.value * 1.5; };
  return g;
}

/**
 * 地下街の床から歩ける経路を作る：いちばん広い階の床を 2m グリッドに塗り、
 * つながった最大の領域の中で最も離れた 2 点を結ぶ（グラフの直径の近似）。
 */
function buildWalkPath(M: PlateauMesh): { curve: THREE.CatmullRomCurve3; level: number } | null {
  if (!M.type || !M.levels?.length) return null;
  const pos = M.pos, idx = M.idx, type = M.type;
  // 階ごとの床面積（三角形数）で主階を選ぶ
  let best = M.levels[0], bestN = -1;
  for (const L of M.levels) {
    let n = 0;
    for (let t = 0; t < idx.length; t += 3) if (type[idx[t]] === 0 && Math.abs(pos[idx[t] * 3 + 1] - L) < 1.2) n++;
    if (n > bestN) { bestN = n; best = L; }
  }
  const C = 2;
  const cells = new Map<string, [number, number]>();
  const key = (i: number, j: number) => i + ',' + j;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    if (type[idx[t]] !== 0) continue;
    a.fromArray(pos, idx[t] * 3); b.fromArray(pos, idx[t + 1] * 3); c.fromArray(pos, idx[t + 2] * 3);
    if (Math.abs(a.y - best) > 1.2) continue;
    const minX = Math.min(a.x, b.x, c.x), maxX = Math.max(a.x, b.x, c.x), minZ = Math.min(a.z, b.z, c.z), maxZ = Math.max(a.z, b.z, c.z);
    for (let x = Math.floor(minX / C) * C + C / 2; x <= maxX; x += C)
      for (let z = Math.floor(minZ / C) * C + C / 2; z <= maxZ; z += C) {
        const d = (b.z - c.z) * (a.x - c.x) + (c.x - b.x) * (a.z - c.z);
        if (Math.abs(d) < 1e-6) continue;
        const l1 = ((b.z - c.z) * (x - c.x) + (c.x - b.x) * (z - c.z)) / d;
        const l2 = ((c.z - a.z) * (x - c.x) + (a.x - c.x) * (z - c.z)) / d;
        if (l1 >= -0.05 && l2 >= -0.05 && 1 - l1 - l2 >= -0.05) cells.set(key(Math.floor(x / C), Math.floor(z / C)), [Math.floor(x / C), Math.floor(z / C)]);
      }
  }
  if (cells.size < 20) return null;
  const bfs = (start: string) => {
    const prev = new Map<string, string | null>([[start, null]]);
    const q = [start];
    let last = start;
    while (q.length) {
      const k = q.shift()!;
      last = k;
      const [i, j] = cells.get(k)!;
      for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nk = key(i + di, j + dj);
        if (cells.has(nk) && !prev.has(nk)) { prev.set(nk, k); q.push(nk); }
      }
    }
    return { last, prev };
  };
  // 最大連結成分の中で直径を求める
  let startKey = cells.keys().next().value as string, compSize = 0;
  const visited = new Set<string>();
  for (const k of cells.keys()) {
    if (visited.has(k)) continue;
    const r = bfs(k);
    for (const v of r.prev.keys()) visited.add(v);
    if (r.prev.size > compSize) { compSize = r.prev.size; startKey = k; }
  }
  const A = bfs(startKey).last;
  const Bres = bfs(A);
  const path: THREE.Vector3[] = [];
  for (let k: string | null | undefined = Bres.last; k; k = Bres.prev.get(k)) {
    const [i, j] = cells.get(k)!;
    path.push(new THREE.Vector3((i + 0.5) * C, best, (j + 0.5) * C));
  }
  if (path.length < 15) return null;
  // 間引いてなめらかにする
  const pts = path.filter((_, i) => i % 4 === 0);
  if (pts.length < 4) return null;
  return { curve: new THREE.CatmullRomCurve3(pts, false, 'centripetal'), level: best };
}

/** LineSegments の線分を長い順に並べ替える（間引いても輪郭や高層部の稜線が残るように） */
function sortSegmentsByLength(g: THREE.BufferGeometry) {
  const pos = g.attributes.position;
  const n = pos.count / 2;
  const len = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const dx = pos.getX(2 * i + 1) - pos.getX(2 * i), dy = pos.getY(2 * i + 1) - pos.getY(2 * i), dz = pos.getZ(2 * i + 1) - pos.getZ(2 * i);
    // 高い位置の稜線（屋上の輪郭）を少し優先
    len[i] = Math.sqrt(dx * dx + dy * dy + dz * dz) * (1 + Math.max(pos.getY(2 * i), pos.getY(2 * i + 1)) / 150);
  }
  const order = Uint32Array.from({ length: n }, (_, i) => i).sort((a, b) => len[b] - len[a]);
  for (const name of Object.keys(g.attributes)) {
    const attr = g.attributes[name] as THREE.BufferAttribute;
    const k = attr.itemSize, src = attr.array;
    const dst = new (src.constructor as new (n: number) => THREE.TypedArray)(src.length);
    for (let j = 0; j < n; j++) {
      const from = order[j] * 2 * k, to = j * 2 * k;
      for (let c = 0; c < 2 * k; c++) dst[to + c] = src[from + c];
    }
    g.setAttribute(name, new THREE.BufferAttribute(dst, k, attr.normalized));
  }
}

/**
 * 道路（OSM）のつながりから、駅→学校の最短経路を探す（ダイクストラ法）。
 * 道路の頂点を 1m 単位で同一視して交差点をつなぐ。駅・学校から最寄りの道路頂点までは直線で結ぶ。
 * 道路データが無い・つながっていないときは null（呼び出し側で直線にする）。
 */
function findRoute(roads: Polyline[], from: XZ, to: XZ): XZ[] | null {
  const walkable = roads.filter((r) => r.kind !== 'motorway' && r.kind !== 'trunk');
  if (!walkable.length) return null;
  const key = (p: XZ) => `${Math.round(p[0])},${Math.round(p[1])}`;
  const nodes = new Map<string, XZ>();
  const adj = new Map<string, Array<[string, number]>>();
  const link = (a: string, b: string, w: number) => {
    if (!adj.has(a)) adj.set(a, []);
    if (!adj.has(b)) adj.set(b, []);
    adj.get(a)!.push([b, w]);
    adj.get(b)!.push([a, w]);
  };
  for (const r of walkable)
    for (let i = 0; i < r.pts.length; i++) {
      const k = key(r.pts[i]);
      nodes.set(k, r.pts[i]);
      if (i > 0) link(key(r.pts[i - 1]), k, Math.hypot(r.pts[i][0] - r.pts[i - 1][0], r.pts[i][1] - r.pts[i - 1][1]));
    }
  const nearest = (p: XZ) => {
    let bk = '', bd = Infinity;
    for (const [k, q] of nodes) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; bk = k; } }
    return { k: bk, d: bd };
  };
  const s = nearest(from), t = nearest(to);
  if (!s.k || !t.k || s.d > 250 || t.d > 250) return null;
  // ダイクストラ（二分ヒープ）
  const dist = new Map<string, number>([[s.k, 0]]);
  const prev = new Map<string, string>();
  const heap: Array<[number, string]> = [[0, s.k]];
  const push = (e: [number, string]) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d, k] = pop();
    if (k === t.k) break;
    if (d > (dist.get(k) ?? Infinity)) continue;
    for (const [n, w] of adj.get(k) ?? []) {
      const nd = d + w;
      if (nd < (dist.get(n) ?? Infinity)) { dist.set(n, nd); prev.set(n, k); push([nd, n]); }
    }
  }
  if (!dist.has(t.k)) return null;
  const path: XZ[] = [to];
  for (let k: string | undefined = t.k; k; k = prev.get(k)) path.push(nodes.get(k)!);
  path.push(from);
  path.reverse();
  // 直線距離の 3 倍を超える大回りは信用しない
  const len = path.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0), 0);
  if (len > 3 * Math.hypot(to[0] - from[0], to[1] - from[1]) + 300) return null;
  return path;
}
