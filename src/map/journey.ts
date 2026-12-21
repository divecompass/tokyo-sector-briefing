// TOKYO SCHOOL MAP の道のり：竹芝（海から）→ 歩いて大門駅 → 都営大江戸線 → 青山一丁目で東京メトロ半蔵門線 → 渋谷駅
// → 渋谷の地下街を歩く → 地上へ出て歩いて学校。座標はすべてターゲット側エリア（渋谷・青山）のローカル座標。
import * as THREE from 'three';
import type { AreaData, XZ } from '../data';
import type { LocalFrame } from '../geo';
import { planRoute } from '../route';
import { buildWalkPath } from '../city';
import type { loadN02 } from '../rail';
import type { WalkNet } from './datasets';
import { subwayInfo } from '../rail';
import type { RailSeg } from './railnet';

export const DEPTH_X = 2; // 地下の縦強調（DEPTH ×2）

/** 地下鉄・鉄道の 1 区間（乗る駅 → 降りる駅） */
export interface RailLeg {
  line: string; op: string; code: string; en: string; ja: string;
  from: { n: string; en: string }; to: { n: string; en: string };
  depth: number; subway: boolean;
  /** 経路探索で決めた線路（経緯度）。無ければ同じ路線の線をたどる */
  path?: [number, number][];
}
/** シナリオ：目標の学校・入口・乗り継ぎ。既定は YouTube のリファレンスと同じ流れ（海から竹芝に入って、歩いて、電車に乗って、地下街を歩く） */
export interface Scenario {
  demo: boolean;
  school: string; schoolEn: string; sector: string; sectorJa: string;
  /** 海から入る（竹芝）。null = 出発駅から */
  sea: { lat: number; lng: number; name: string; ja: string } | null;
  entry: { lat: number; lng: number; name: string; ja: string };
  legs: RailLeg[];
  published: { n: string; en: string; line: string; depth: number; source: string }[];
  op: string;
}

// 公表されている駅の深さ（都営地下鉄：六本木駅 大江戸線ホーム 42.3m。都営で最も深い駅）。推定値には数値を出さない
export const PUBLISHED = [{ n: '六本木', en: 'ROPPONGI', line: '12号線大江戸線', depth: 42.3, source: 'TOEI (PUBLISHED)' }];
export const TAKESHIBA = {
  sea: { lat: 35.6205, lng: 139.7905, name: 'TOKYO BAY', ja: '東京湾' },
  entry: { lat: 35.6536, lng: 139.7632, name: 'TAKESHIBA', ja: '竹芝' },
  board: '大門',
};

export const SCENARIO: Scenario = {
  demo: true, op: 'SCH-AGJH',
  school: '青山学院中等部', schoolEn: 'AOYAMA GAKUIN JUNIOR HIGH',
  sector: 'SHIBUYA', sectorJa: '渋谷',
  sea: TAKESHIBA.sea, entry: TAKESHIBA.entry,
  legs: [
    { line: '12号線大江戸線', op: '東京都', code: 'E', en: 'TOEI OEDO LINE', ja: '都営大江戸線', from: { n: '大門', en: 'DAIMON' }, to: { n: '青山一丁目', en: 'AOYAMA-ITCHOME' }, depth: 34, subway: true },
    { line: '11号線半蔵門線', op: '東京地下鉄', code: 'Z', en: 'TOKYO METRO HANZOMON LINE', ja: '半蔵門線', from: { n: '青山一丁目', en: 'AOYAMA-ITCHOME' }, to: { n: '渋谷', en: 'SHIBUYA' }, depth: 25, subway: true },
  ],
  published: PUBLISHED,
};

/** 路線の日本語の呼び名（JR 中央線、東京メトロ銀座線、都営大江戸線 など） */
export function lineJa(line: string, op: string) {
  const sw = subwayInfo(line, op);
  if (sw) return op === '東京都' ? `都営${sw.name}` : op === '東京地下鉄' ? `東京メトロ${sw.name}` : sw.name;
  const short = line.replace(/^\d+号線/, '');
  if (/旅客鉄道/.test(op)) return `JR${short}`;
  return `${op.replace(/(電鉄|電気鉄道|鉄道|株式会社)$/, '')}${short}`;
}

/** 経路探索の結果から、任意の学校・出発駅のシナリオを作る（英語の駅名は持っていないので、駅名は日本語のまま） */
export function customScenario(o: { school: string; schoolEn: string; ward: string; wardEn: string; idx: number; sea: boolean; entryName: string; entry: { lat: number; lng: number }; segs: RailSeg[] }): Scenario {
  const legs: RailLeg[] = o.segs.map((s) => {
    const sw = subwayInfo(s.line, s.op);
    const ja = lineJa(s.line, s.op);
    return { line: s.line, op: s.op, code: sw?.label ?? '', en: ja, ja, from: { n: s.from.n, en: s.from.n }, to: { n: s.to.n, en: s.to.n }, depth: sw?.depth ?? 0, subway: !!sw, path: s.path };
  });
  const passes = (n: string, line: string) => o.segs.some((s) => s.line === line && (s.from.n === n || s.to.n === n || s.via.some((v) => v.n === n)));
  return {
    demo: false, op: `SCH-${String(o.idx).padStart(4, '0')}`,
    school: o.school, schoolEn: o.schoolEn, sector: o.wardEn, sectorJa: o.ward,
    sea: o.sea ? TAKESHIBA.sea : null,
    entry: o.sea ? TAKESHIBA.entry : { ...o.entry, name: `${o.entryName}`, ja: `${o.entryName}駅` },
    legs, published: PUBLISHED.filter((p) => passes(p.n, p.line)),
  };
}

export type LegMode = 'sea' | 'walk' | 'down' | 'rail' | 'up' | 'mall';
export interface Leg { mode: LegMode; pts: THREE.Vector3[]; cum: number[]; len: number; s0: number; name: string; ri?: number }
export type StopRole = 'entry' | 'board' | 'deep' | 'transfer' | 'arrive' | 'mall' | 'target';
export interface Stop { name: string; ja: string; p: THREE.Vector3; s: number; depth?: number; role: StopRole; ri?: number }
export interface Platform { name: string; ja: string; ri: number; line: string; p: THREE.Vector3; dir: THREE.Vector3; ground: number; published?: number; role: StopRole }
export interface Journey {
  sc: Scenario;
  legs: Leg[]; total: number; stops: Stop[]; ground: (x: number, z: number) => number;
  /** 入口（竹芝、または出発駅）の地上の位置 */
  entry: THREE.Vector3;
  /** 駅のホーム（線路の深さに置く推定の箱。公表値のある六本木だけ深さの数値を持つ） */
  platforms: Platform[];
  /** 徒歩区間で使った歩行空間ネットワーク（横断歩道などの区別つき）。null = 国土地理院の道路で代用 */
  walknet: { pts: [number, number][]; s: number }[] | null;
  /** 地下鉄区間の地表線（断面図用） */
  surfaceLine: THREE.Vector3[];
  roppongi: { p: THREE.Vector3; ground: number; depth: number } | null;
}

export interface DemGrid { north: number; south: number; west: number; east: number; rows: number; cols: number; h: number[] }

export interface AreaIn { key: string; data: AreaData; offset: THREE.Vector3 }

/** 世界座標（ターゲット側エリアの原点、高さはターゲット側エリアの最低地盤 = 0）での地表の高さ */
export function makeGround(world: LocalFrame, worldMin: number, areas: AreaIn[], dem: DemGrid | null) {
  return (x: number, z: number) => {
    for (const a of areas) {
      const lx = x - a.offset.x, lz = z - a.offset.z, R = a.data.radius;
      if (Math.abs(lx) <= R && Math.abs(lz) <= R) return a.data.dem.at(lx, lz) + a.data.dem.min - worldMin;
    }
    if (dem) {
      const p = world.unproject(x, z);
      const u = ((p.lng - dem.west) / (dem.east - dem.west)) * (dem.cols - 1);
      const v = ((dem.north - p.lat) / (dem.north - dem.south)) * (dem.rows - 1);
      if (u >= 0 && v >= 0 && u <= dem.cols - 1 && v <= dem.rows - 1) {
        const i = Math.min(Math.floor(u), dem.cols - 2), j = Math.min(Math.floor(v), dem.rows - 2), fu = u - i, fv = v - j;
        const H = (a: number, b: number) => dem.h[b * dem.cols + a];
        return (H(i, j) * (1 - fu) + H(i + 1, j) * fu) * (1 - fv) + (H(i, j + 1) * (1 - fu) + H(i + 1, j + 1) * fu) * fv - worldMin;
      }
    }
    return -worldMin;
  };
}

function leg(mode: LegMode, pts: THREE.Vector3[], name: string, ri?: number): Leg {
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
  return { mode, pts, cum, len: cum[cum.length - 1] || 1, s0: 0, name, ri };
}

export function legAt(l: Leg, u: number, out = new THREE.Vector3()) {
  const s = Math.min(Math.max(u, 0), 1) * l.len;
  let i = 1;
  while (i < l.cum.length - 1 && l.cum[i] < s) i++;
  const f = (s - l.cum[i - 1]) / ((l.cum[i] - l.cum[i - 1]) || 1);
  return out.copy(l.pts[i - 1]).lerp(l.pts[Math.min(i, l.pts.length - 1)], Math.min(Math.max(f, 0), 1));
}

/** 線をなめらかに細かく（surface の道路の上に乗せる） */
function densify(path: XZ[], step: number, y: (x: number, z: number) => number, lift: number) {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i < path.length; i++) {
    if (i) {
      const a = path[i - 1], b = path[i];
      const L = Math.hypot(b[0] - a[0], b[1] - a[1]);
      for (let s = step; s < L; s += step) { const f = s / L, x = a[0] + (b[0] - a[0]) * f, z = a[1] + (b[1] - a[1]) * f; out.push(new THREE.Vector3(x, y(x, z) + lift, z)); }
    }
    out.push(new THREE.Vector3(path[i][0], y(path[i][0], path[i][1]) + lift, path[i][1]));
  }
  return out;
}

/** 国土数値情報（N02）の同じ路線の線分をつないで、駅から駅までの線路をたどる */
function railPath(n02: NonNullable<Awaited<ReturnType<typeof loadN02>>>, line: string, op: string, a: [number, number], b: [number, number]): [number, number][] {
  const key = (c: [number, number]) => `${c[0].toFixed(5)},${c[1].toFixed(5)}`;
  const nodes = new Map<string, [number, number]>();
  const adj = new Map<string, [string, number][]>();
  const link = (p: [number, number], q: [number, number]) => {
    const kp = key(p), kq = key(q);
    nodes.set(kp, p); nodes.set(kq, q);
    const d = Math.hypot((p[0] - q[0]) * 91000, (p[1] - q[1]) * 111000);
    (adj.get(kp) ?? adj.set(kp, []).get(kp)!).push([kq, d]);
    (adj.get(kq) ?? adj.set(kq, []).get(kq)!).push([kp, d]);
  };
  for (const l of n02.lines) if (l.l === line && l.o === op) for (let i = 1; i < l.c.length; i++) link(l.c[i - 1], l.c[i]);
  // 端どうしが少し離れている区間（駅の前後で線が分かれている）を 30m 以内ならつなぐ
  const ends = [...adj.entries()].filter(([, e]) => e.length === 1).map(([k]) => k);
  for (const k of ends) for (const j of ends) if (k < j) { const p = nodes.get(k)!, q = nodes.get(j)!; if (Math.hypot((p[0] - q[0]) * 91000, (p[1] - q[1]) * 111000) < 30) link(p, q); }
  const nearest = (c: [number, number]) => { let best = '', bd = Infinity; for (const [k, p] of nodes) { const d = Math.hypot((p[0] - c[0]) * 91000, (p[1] - c[1]) * 111000); if (d < bd) { bd = d; best = k; } } return best; };
  const s = nearest(a), t = nearest(b);
  const dist = new Map<string, number>([[s, 0]]), prev = new Map<string, string>();
  const done = new Set<string>();
  while (true) {
    let u = '', ud = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < ud) { ud = d; u = k; }
    if (!u || u === t) break;
    done.add(u);
    for (const [v, w] of adj.get(u) ?? []) if (ud + w < (dist.get(v) ?? Infinity)) { dist.set(v, ud + w); prev.set(v, u); }
  }
  const path: [number, number][] = [];
  for (let k: string | undefined = t; k; k = prev.get(k)) path.push(nodes.get(k)!);
  return path.reverse();
}

/** 歩行空間ネットワーク（国土交通省）の上で、2 点間の最短の歩道をたどる */
function walkNetRoute(net: WalkNet, world: LocalFrame, from: XZ, to: XZ) {
  const key = (x: number, z: number) => `${Math.round(x * 10)},${Math.round(z * 10)}`;
  const nodes = new Map<string, XZ>();
  const adj = new Map<string, [string, number][]>();
  const links: { pts: [number, number][]; s: number }[] = [];
  for (const l of net.links) {
    const pts: [number, number][] = [];
    for (let i = 0; i < l.c.length; i += 2) pts.push(world.project(l.c[i + 1] * net.unit, l.c[i] * net.unit));
    links.push({ pts, s: l.s });
    for (let i = 1; i < pts.length; i++) {
      const a = key(...pts[i - 1]), b = key(...pts[i]);
      nodes.set(a, pts[i - 1]); nodes.set(b, pts[i]);
      const d = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      (adj.get(a) ?? adj.set(a, []).get(a)!).push([b, d]);
      (adj.get(b) ?? adj.set(b, []).get(b)!).push([a, d]);
    }
  }
  const near = (p: XZ) => { let best = '', bd = Infinity; for (const [k, q] of nodes) { const d = Math.hypot(q[0] - p[0], q[1] - p[1]); if (d < bd) { bd = d; best = k; } } return best; };
  const s = near(from), t = near(to);
  const dist = new Map<string, number>([[s, 0]]), prev = new Map<string, string>(), done = new Set<string>();
  for (;;) {
    let u = '', ud = Infinity;
    for (const [k, d] of dist) if (!done.has(k) && d < ud) { ud = d; u = k; }
    if (!u || u === t) break;
    done.add(u);
    for (const [v, w] of adj.get(u) ?? []) if (ud + w < (dist.get(v) ?? Infinity)) { dist.set(v, ud + w); prev.set(v, u); }
  }
  const path: XZ[] = [];
  for (let k: string | undefined = t; k; k = prev.get(k)) path.push(nodes.get(k)!);
  return { path: path.reverse(), links };
}

export function buildJourney(world: LocalFrame, worldMin: number, areas: AreaIn[], dem: DemGrid | null, n02: Awaited<ReturnType<typeof loadN02>>, school: XZ, S: Scenario, walknet: WalkNet | null = null): Journey {
  const ground = makeGround(world, worldMin, areas, dem);
  const P = (lat: number, lng: number) => world.project(lat, lng);
  const st = (n: string, line: string) => { const s = n02?.stations.find((x) => x.n === n && x.l === line); return s ? (s.c as [number, number]) : null; };
  const legs: Leg[] = [];
  const stops: Stop[] = [];
  const entry = P(S.entry.lat, S.entry.lng);
  const start = areas.find((a) => a.key === 'start')!;
  const loc = (p: XZ, a: AreaIn): XZ => [p[0] - a.offset.x, p[1] - a.offset.z];
  // 乗る駅（最初の区間の出発駅）
  const L0 = S.legs[0];
  const boardLL = L0.path ? L0.path[0] : st(L0.from.n, L0.line);
  if (!boardLL) throw new Error(`${L0.from.n}駅が鉄道データにありません`);
  const dmW = P(boardLL[1], boardLL[0]);
  let netLinks: Journey['walknet'] = null;
  if (S.sea) {
    // 1. 海から竹芝へ → 2. 竹芝から乗る駅まで歩く（歩行空間ネットワーク、なければ国土地理院の道路で最短経路）
    const sea = P(S.sea.lat, S.sea.lng);
    legs.push(leg('sea', densify([sea, entry], 40, () => -worldMin, 0.5), 'SEA LANE'));
    let walk1: XZ[];
    if (walknet) {
      const r = walkNetRoute(walknet, world, entry, dmW);
      walk1 = r.path; netLinks = r.links;
    } else {
      const plan1 = planRoute(start.data, loc(dmW, start), loc(entry, start));
      walk1 = [...plan1.path].reverse().map((p) => [p[0] + start.offset.x, p[1] + start.offset.z] as XZ);
    }
    legs.push(leg('walk', densify([entry, ...walk1, dmW], 5, ground, 1.2), 'WALK'));
  } else {
    // 出発駅から：海と徒歩の区間は駅前の 1m だけ（映像ではこの区間を飛ばす）
    const g = ground(dmW[0], dmW[1]) + 1.2;
    legs.push(leg('sea', [new THREE.Vector3(dmW[0] - 1, g, dmW[1]), new THREE.Vector3(dmW[0] - 0.5, g, dmW[1])], 'ENTRY'));
    legs.push(leg('walk', [new THREE.Vector3(dmW[0] - 0.5, g, dmW[1]), new THREE.Vector3(dmW[0], g, dmW[1])], 'ENTRY'));
  }
  // 3. 鉄道：地下鉄は路線ごとの推定の深さ（六本木だけ公表値）。地上の鉄道は地面から少し上
  const surfaceLine: THREE.Vector3[] = [];
  let roppongi: Journey['roppongi'] = null;
  S.legs.forEach((L, ri) => {
    let path = L.path;
    if (!path) {
      const a = st(L.from.n, L.line), b = st(L.to.n, L.line);
      if (!a || !b || !n02) return;
      path = railPath(n02, L.line, L.op, a, b);
    }
    const flat = densify(path.map((c) => P(c[1], c[0]) as XZ), 25, () => 0, 0);
    const pub = S.published.filter((p) => p.line === L.line).map((p) => { const c = st(p.n, L.line); if (!c) return null; const w = P(c[1], c[0]); return { ...p, x: w[0], z: w[1] }; }).filter((x) => !!x) as (Scenario['published'][number] & { x: number; z: number })[];
    const depthAt = (x: number, z: number) => {
      let d: number = L.depth;
      for (const p of pub) { const r = Math.hypot(x - p.x, z - p.z); d = d + (p.depth - d) * Math.exp(-(r * r) / (2 * 260 * 260)); }
      return d;
    };
    const pts = flat.map((p) => new THREE.Vector3(p.x, L.subway ? ground(p.x, p.z) - depthAt(p.x, p.z) * DEPTH_X : ground(p.x, p.z) + 6, p.z));
    if (L.subway) for (const p of flat) surfaceLine.push(new THREE.Vector3(p.x, ground(p.x, p.z), p.z));
    if (ri === 0) {
      // 乗る駅：地上から縦に降りて（改札・コンコース）、ホームの端へ
      const g0 = ground(dmW[0], dmW[1]);
      const mid = L.subway ? pts[0].y + 8 : pts[0].y;
      legs.push(leg('down', [new THREE.Vector3(dmW[0], g0 + 1.2, dmW[1]), new THREE.Vector3(dmW[0], mid, dmW[1]), pts[0].clone()], 'DESCENT'));
    } else {
      // 乗り換え：前の区間の終わりから、この区間のはじめへ
      const prev = legs[legs.length - 1];
      pts.unshift(prev.pts[prev.pts.length - 1].clone());
    }
    legs.push(leg('rail', pts, L.en, ri));
    for (const p of pub) {
      const g = ground(p.x, p.z);
      roppongi = { p: new THREE.Vector3(p.x, g - p.depth * DEPTH_X, p.z), ground: g, depth: p.depth };
    }
  });
  if (!legs.some((l) => l.mode === 'rail')) throw new Error('鉄道の経路を作れませんでした');
  // 4. 到着駅：地下街があれば（PLATEAU 地下街）一番長く歩ける通路を歩く
  const ao = areas.find((a) => a.key === 'goal')!;
  const lastRail = legs[legs.length - 1];
  const railEnd = lastRail.pts[lastRail.pts.length - 1];
  let mallEnd = railEnd.clone();
  const yOff = ao.data.dem.min - worldMin;
  if (ao.data.mall) {
    const wp = buildWalkPath(ao.data.mall);
    if (wp) {
      const gy = ao.data.dem.at(0, 0);
      let pts = wp.curve.getSpacedPoints(Math.max(20, Math.round(wp.curve.getLength() / 4))).map((p) => new THREE.Vector3(p.x + ao.offset.x, gy + (p.y - gy) * DEPTH_X + 1.6 + yOff, p.z + ao.offset.z));
      if (pts[0].distanceTo(railEnd) > pts[pts.length - 1].distanceTo(railEnd)) pts = pts.reverse();
      // ホームから縦に上がって地下街の階へ
      legs.push(leg('up', [railEnd.clone(), new THREE.Vector3(railEnd.x, pts[0].y, railEnd.z), pts[0].clone()], 'CLIMB'));
      legs.push(leg('mall', pts, 'UNDERGROUND MALL'));
      mallEnd = pts[pts.length - 1].clone();
    }
  }
  if (!legs.some((l) => l.mode === 'mall')) {
    // 地下街が無い駅：ホームから縦に地上へ
    const g = ground(railEnd.x, railEnd.z) + 1.2;
    legs.push(leg('up', [railEnd.clone(), new THREE.Vector3(railEnd.x, g, railEnd.z + 0.01)], 'CLIMB'));
    mallEnd = new THREE.Vector3(railEnd.x, g, railEnd.z + 0.01);
  }
  // 5. 地上に出て学校まで歩く
  const exitXZ: XZ = [mallEnd.x, mallEnd.z];
  const plan2 = planRoute(ao.data, loc(exitXZ, ao), loc(school, ao));
  let walk2 = [...plan2.path, ...(plan2.inside ?? []).slice(1)].map((p) => [p[0] + ao.offset.x, p[1] + ao.offset.z] as XZ);
  // 出口から道路網へ入るとき、いったん後ろへ戻るひげ（最寄りの交点が後ろにある）を落とす
  {
    const suf = new Array(walk2.length).fill(0);
    for (let i = walk2.length - 2; i >= 0; i--) suf[i] = suf[i + 1] + Math.hypot(walk2[i + 1][0] - walk2[i][0], walk2[i + 1][1] - walk2[i][1]);
    let best = 0, bc = Infinity;
    for (let j = 0; j < Math.min(walk2.length - 1, 12); j++) {
      const d = Math.hypot(walk2[j][0] - exitXZ[0], walk2[j][1] - exitXZ[1]);
      if (d < 80 && d + suf[j] < bc) { bc = d + suf[j]; best = j; }
    }
    walk2 = walk2.slice(best);
  }
  const w2 = densify([exitXZ, ...walk2], 5, ground, 1.2);
  legs.push(leg('up', [mallEnd.clone(), w2[0].clone()], 'EXIT'));
  legs.push(leg('walk', w2, 'SURFACE RUN'));
  // 通し距離
  let s = 0;
  for (const l of legs) { l.s0 = s; s += l.len; }
  const railLegs = legs.filter((l) => l.mode === 'rail');
  // 駅のホーム：線路の上でいちばん近い点に、進行方向へ向けて置く
  const platforms: Platform[] = [];
  const plat = (n: string, en: string, ri: number, role: StopRole, published?: number) => {
    const l = railLegs.find((x) => x.ri === ri);
    const L = S.legs[ri];
    if (!l || !L) return;
    const c = (role === 'board' || (role === 'transfer' && n === L.from.n)) && L.path ? L.path[0] : role === 'arrive' && L.path ? L.path[L.path.length - 1] : st(n, L.line);
    if (!c) return;
    const w = P(c[1], c[0]);
    let bi = 0, bd = Infinity;
    l.pts.forEach((p, i) => { const d = Math.hypot(p.x - w[0], p.z - w[1]); if (d < bd) { bd = d; bi = i; } });
    const a = l.pts[Math.max(0, bi - 1)], q = l.pts[Math.min(l.pts.length - 1, bi + 1)];
    const dir = new THREE.Vector3(q.x - a.x, 0, q.z - a.z).normalize();
    const p = l.pts[bi].clone();
    platforms.push({ name: en, ja: `${n}駅`, ri, line: L.code, p, dir, ground: ground(p.x, p.z), published, role });
  };
  plat(L0.from.n, L0.from.en, 0, 'board');
  for (const pb of S.published) { const ri = S.legs.findIndex((L) => L.line === pb.line); if (ri >= 0) plat(pb.n, pb.en, ri, 'deep', pb.depth); }
  for (let ri = 1; ri < S.legs.length; ri++) plat(S.legs[ri].from.n, S.legs[ri].from.en, ri, 'transfer');
  const LL = S.legs[S.legs.length - 1];
  plat(LL.to.n, LL.to.en, S.legs.length - 1, 'arrive');
  // 立ち寄り地点
  const down = legs.find((l) => l.mode === 'down')!;
  if (S.sea) stops.push({ name: S.entry.name, ja: S.entry.ja, p: legs[1].pts[0], s: legs[1].s0, role: 'entry' });
  stops.push({ name: `${L0.from.en} STN`, ja: `${L0.from.n}駅`, p: down.pts[0], s: down.s0, role: 'board', ri: 0 });
  const rp = roppongi as Journey['roppongi'];
  if (rp) {
    const r0 = railLegs.find((l) => S.legs[l.ri!].line === S.published[0]?.line);
    let best = 0, bd = Infinity;
    r0?.pts.forEach((p, i) => { const d = Math.hypot(p.x - rp.p.x, p.z - rp.p.z); if (d < bd) { bd = d; best = i; } });
    stops.push({ name: S.published[0].en, ja: `${S.published[0].n}駅`, p: rp.p, s: (r0?.s0 ?? 0) + (r0?.cum[best] ?? 0), depth: rp.depth, role: 'deep' });
  }
  for (const l of railLegs) if (l.ri! > 0) stops.push({ name: S.legs[l.ri!].from.en, ja: `${S.legs[l.ri!].from.n}駅`, p: l.pts[0], s: l.s0, role: 'transfer', ri: l.ri });
  const lr = railLegs[railLegs.length - 1];
  stops.push({ name: `${LL.to.en} STN`, ja: `${LL.to.n}駅`, p: lr.pts[lr.pts.length - 1], s: lr.s0 + lr.len, role: 'arrive', ri: lr.ri });
  const ml = legs.find((l) => l.mode === 'mall');
  if (ml) stops.push({ name: 'UNDERGROUND MALL', ja: `${LL.to.n}の地下街`, p: ml.pts[0], s: ml.s0, role: 'mall' });
  const last = legs[legs.length - 1];
  stops.push({ name: 'TARGET', ja: S.school, p: last.pts[last.pts.length - 1], s, role: 'target' });
  stops.sort((a, b) => a.s - b.s);
  const eg = S.sea ? entry : dmW;
  return { sc: S, legs, total: s, stops, ground, entry: new THREE.Vector3(eg[0], ground(eg[0], eg[1]), eg[1]), surfaceLine, roppongi, platforms, walknet: netLinks };
}

/** 通し距離 s（m）の位置 */
export function journeyAt(j: Journey, s: number, out = new THREE.Vector3()): { p: THREE.Vector3; leg: Leg; i: number } {
  let i = 0;
  while (i < j.legs.length - 1 && j.legs[i].s0 + j.legs[i].len < s) i++;
  const l = j.legs[i];
  legAt(l, (s - l.s0) / l.len, out);
  return { p: out, leg: l, i };
}
