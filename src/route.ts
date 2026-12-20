// 通学路：駅の出入口（改札を出た先）から学校の門まで、歩ける道（OSM の道路・歩道・小道・階段）をたどる最短経路。
// 出入口・門は OSM に登録されたものを使う。正門（entrance=main / 名前に「正門」）があれば正門を目指す。
import type { AreaData, Entrance, XZ } from './data';

export interface RoutePlan {
  path: XZ[];
  onRoads: boolean;
  /** 出発点：駅の出入口（名前が無ければ「出入口」）。出入口が登録されていない駅は null */
  exit: { x: number; z: number; name: string } | null;
  /** 到着点：学校の門。門が登録されていない学校は、敷地の縁で道に接するところ（estimated） */
  gate: { x: number; z: number; name: string; main: boolean; estimated: boolean } | null;
  /** 門から校舎（学校の点）まで、敷地の中を歩く部分 */
  inside: XZ[] | null;
  /** 道順の出典（登録済みの道順を使ったとき） */
  source?: string;
}

const NO_WALK = /^(motorway|trunk|motorway_link|trunk_link)$/;

class Graph {
  nodes: XZ[] = [];
  adj: Array<Array<[number, number]>> = [];
  private ids = new Map<string, number>();
  private grid = new Map<string, number[]>();
  constructor(data: AreaData) {
    for (const r of data.roads) {
      if (NO_WALK.test(r.kind)) continue;
      let prev = -1;
      for (const p of r.pts) {
        const id = this.id(p);
        if (prev >= 0 && prev !== id) {
          const w = Math.hypot(p[0] - this.nodes[prev][0], p[1] - this.nodes[prev][1]);
          this.adj[prev].push([id, w]);
          this.adj[id].push([prev, w]);
        }
        prev = id;
      }
    }
    this.bridgeDeadEnds();
  }
  /** 別々のデータ（国土地理院の車道と OSM の歩道）の行き止まりを、近くの点とつなぐ */
  bridgeDeadEnds(maxD = 10) {
    const n = this.nodes.length;
    for (let i = 0; i < n; i++) {
      if (this.adj[i].length > 1) continue;
      const p = this.nodes[i];
      const gx = Math.floor(p[0] / 50), gz = Math.floor(p[1] / 50);
      let bj = -1, bd = maxD;
      for (let dx = -1; dx <= 1; dx++)
        for (let dz = -1; dz <= 1; dz++)
          for (const j of this.grid.get(`${gx + dx},${gz + dz}`) ?? []) {
            if (j === i || this.adj[i].some(([k]) => k === j)) continue;
            const d = Math.hypot(this.nodes[j][0] - p[0], this.nodes[j][1] - p[1]);
            if (d < bd) { bd = d; bj = j; }
          }
      if (bj >= 0) { this.adj[i].push([bj, bd]); this.adj[bj].push([i, bd]); }
    }
  }
  private id(p: XZ) {
    const k = `${Math.round(p[0])},${Math.round(p[1])}`;
    let i = this.ids.get(k);
    if (i == null) {
      i = this.nodes.length;
      this.ids.set(k, i);
      this.nodes.push(p);
      this.adj.push([]);
      const g = `${Math.floor(p[0] / 50)},${Math.floor(p[1] / 50)}`;
      (this.grid.get(g) ?? this.grid.set(g, []).get(g)!).push(i);
    }
    return i;
  }
  /** p に一番近い道の点（maxD m 以内） */
  nearest(p: XZ, maxD: number): { i: number; d: number } | null {
    let bi = -1, bd = Infinity;
    const r = Math.ceil(maxD / 50);
    const gx = Math.floor(p[0] / 50), gz = Math.floor(p[1] / 50);
    for (let dx = -r; dx <= r; dx++)
      for (let dz = -r; dz <= r; dz++)
        for (const i of this.grid.get(`${gx + dx},${gz + dz}`) ?? []) {
          const d = Math.hypot(this.nodes[i][0] - p[0], this.nodes[i][1] - p[1]);
          if (d < bd) { bd = d; bi = i; }
        }
    return bi >= 0 && bd <= maxD ? { i: bi, d: bd } : null;
  }
  /** a から b までの道沿いの最短経路（両端は snap m 以内の道の点につなぐ）。つながらなければ null */
  shortest(a: XZ, b: XZ, snap: number): XZ[] | null {
    const s = this.nearest(a, snap), t = this.nearest(b, snap);
    if (!s || !t) return null;
    const { dist, prev } = this.dijkstra(s.i, new Set([t.i]));
    if (!isFinite(dist[t.i])) return null;
    const out: XZ[] = [b];
    for (let k = t.i; k >= 0; k = prev[k]) out.push(this.nodes[k]);
    out.push(a);
    out.reverse();
    // 道のりが直線の 3 倍を超える大回りは信用しない
    if (len(out) > 3 * Math.hypot(b[0] - a[0], b[1] - a[1]) + 150) return null;
    return out;
  }
  /** start からの最短距離（ダイクストラ）。targets が全部決まったら打ち切る */
  dijkstra(start: number, targets: Set<number>) {
    const dist = new Float64Array(this.nodes.length).fill(Infinity);
    const prev = new Int32Array(this.nodes.length).fill(-1);
    dist[start] = 0;
    const heap: Array<[number, number]> = [[0, start]];
    let left = targets.size;
    const push = (e: [number, number]) => { heap.push(e); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
    const pop = () => { const top = heap[0]; const last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
    while (heap.length && left > 0) {
      const [d, k] = pop();
      if (d > dist[k]) continue;
      if (targets.has(k)) left--;
      for (const [n, w] of this.adj[k]) {
        const nd = d + w;
        if (nd < dist[n]) { dist[n] = nd; prev[n] = k; push([nd, n]); }
      }
    }
    return { dist, prev };
  }
}

function inRing(p: XZ, ring: XZ[]) {
  let c = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, zi] = ring[i], [xj, zj] = ring[j];
    if (zi > p[1] !== zj > p[1] && p[0] < ((xj - xi) * (p[1] - zi)) / (zj - zi) + xi) c = !c;
  }
  return c;
}
function distToRing(p: XZ, ring: XZ[]) {
  let best = Infinity;
  for (let i = 1; i < ring.length; i++) {
    const [ax, az] = ring[i - 1], [bx, bz] = ring[i];
    const dx = bx - ax, dz = bz - az;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(p[0] - ax - t * dx, p[1] - az - t * dz));
  }
  return best;
}
const len = (path: XZ[]) => path.reduce((a, p, i) => (i ? a + Math.hypot(p[0] - path[i - 1][0], p[1] - path[i - 1][1]) : 0), 0);

/** 駅の出入口の候補：駅の位置から 350m 以内の出入口（無ければ駅の位置そのもの） */
function exitCandidates(es: Entrance[], st: XZ) {
  const near = (e: Entrance, r: number) => Math.hypot(e.x - st[0], e.z - st[1]) <= r;
  return es.filter((e) => e.kind === 'exit' && near(e, 350));
}

function ringArea(r: XZ[]) {
  let a = 0;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) a += (r[j][0] - r[i][0]) * (r[j][1] + r[i][1]);
  return Math.abs(a / 2);
}

/**
 * 学校の門の候補。学園（小中高が同じ敷地）では、学校の点を含むいちばん外側の敷地を「学校の敷地」とみなし、
 * その縁にある門を使う。正門（entrance=main・名前に「正門」）があれば正門だけ。
 */
function gateCandidates(data: AreaData, sc: XZ) {
  const all = data.schoolAreas ?? [];
  const containing = all.filter((a) => inRing(sc, a.ring));
  const near = all.map((a) => ({ a, d: distToRing(sc, a.ring) })).filter((x) => x.d <= 80).sort((p, q) => p.d - q.d).map((x) => x.a);
  const first = containing.sort((p, q) => ringArea(q.ring) - ringArea(p.ring))[0] ?? near[0] ?? null;
  if (!first) return { area: null, gates: [] as Entrance[] };
  // 同じ学園の隣り合う敷地（「成城学園」と「成城学園高等学校」など）はひとつの敷地として扱う
  const stem = (n: string) => n.normalize('NFKC').replace(/\s/g, '').replace(/^(私立|国立|.{1,4}?[都区市]立)/, '').slice(0, 4);
  const area = { name: first.name, rings: [first.ring] };
  for (let grown = true; grown; ) {
    grown = false;
    for (const a of all) {
      if (area.rings.includes(a.ring) || !a.name || stem(a.name) !== stem(first.name)) continue;
      const touch = area.rings.some((r) => a.ring.some((p) => distToRing(p, r) <= 20) || r.some((p) => distToRing(p, a.ring) <= 20));
      if (touch) { area.rings.push(a.ring); grown = true; }
    }
  }
  const edge = (p: XZ) => Math.min(...area.rings.map((r) => distToRing(p, r)));
  const gates = (data.entrances ?? []).filter((e) => (e.kind === 'gate' || e.kind === 'door') && edge([e.x, e.z]) <= 12);
  const main = gates.filter((g) => g.main);
  return { area, gates: main.length ? main : gates.filter((g) => g.kind === 'gate').length ? gates.filter((g) => g.kind === 'gate') : gates };
}

/** 学校の公式案内などで確かめた道順（ローカル座標）。あれば OSM より優先 */
export interface AccessPoint { x: number; z: number; name: string; role?: 'exit' | 'gate'; bridge?: boolean }
export interface Access { points: AccessPoint[]; source: string }

/** 登録済みの道順：点から点へ歩ける道でつなぐ（bridge の区間は歩道橋として直線）。門から校舎までは構内の道 */
function plannedRoute(g: Graph, a: Access, school: XZ): RoutePlan | null {
  const pts = a.points;
  const exit = pts.find((p) => p.role === 'exit') ?? pts[0];
  const gate = [...pts].reverse().find((p) => p.role === 'gate') ?? pts[pts.length - 1];
  const path: XZ[] = [[pts[0].x, pts[0].z]];
  for (let i = 1; i < pts.length; i++) {
    const A: XZ = [pts[i - 1].x, pts[i - 1].z], B: XZ = [pts[i].x, pts[i].z];
    // 登録した点どうしは近いので、道沿いの経路が直線より 25% 以上長ければ（中央線への吸着で
    // 行ったり来たりしている）直線でつなぐ。歩道橋（bridge）は直線で渡る
    const seg = pts[i].bridge ? null : g.shortest(A, B, 40);
    const straight = Math.hypot(B[0] - A[0], B[1] - A[1]);
    path.push(...(seg && len(seg) <= straight * 1.25 + 10 ? seg.slice(1) : [B]));
  }
  const viaRoads = g.shortest([gate.x, gate.z], school, 60);
  const direct = Math.hypot(school[0] - gate.x, school[1] - gate.z);
  const inside = viaRoads && len(viaRoads) <= direct * 1.6 + 20 ? viaRoads : null;
  return {
    path, onRoads: true,
    exit: { x: exit.x, z: exit.z, name: exit.name },
    gate: { x: gate.x, z: gate.z, name: gate.name, main: true, estimated: false },
    inside: Math.hypot(school[0] - gate.x, school[1] - gate.z) > 15 ? inside ?? [[gate.x, gate.z], school] : null,
    source: a.source,
  };
}

export function planRoute(data: AreaData, station: XZ, school: XZ, access?: Access | null): RoutePlan {
  const g = new Graph(data);
  if (access?.points.length) { const r = plannedRoute(g, access, school); if (r) return r; }
  const es = data.entrances ?? [];
  const exits = exitCandidates(es, station);
  const { area, gates } = gateCandidates(data, school);
  type End = { p: XZ; e: Entrance | null; est?: boolean };
  const from: End[] = exits.length ? exits.map((e) => ({ p: [e.x, e.z] as XZ, e })) : [{ p: station, e: null }];
  let to: End[];
  if (gates.some((e) => e.main)) to = gates.filter((e) => e.main).map((e) => ({ p: [e.x, e.z] as XZ, e }));
  else {
    // 正門が分からない学校：登録された門と、敷地の縁で道に接する点（推定）を候補にし、
    // 「駅からの道のり＋門から校舎まで」が一番短いところを入口とみなす
    to = gates.filter((e) => e.kind === 'gate').map((e) => ({ p: [e.x, e.z] as XZ, e, est: true }));
    if (area)
      for (let i = 0; i < g.nodes.length; i++)
        if (g.adj[i].length && area.rings.some((r) => distToRing(g.nodes[i], r) <= 20) && !area.rings.some((r) => inRing(g.nodes[i], r)))
          to.push({ p: g.nodes[i], e: { x: g.nodes[i][0], z: g.nodes[i][1], kind: 'gate', name: '敷地の入口（推定）' }, est: true });
  }
  if (!to.length)
    // 敷地のデータも無い学校：学校の点から 80m 以内の道の点を候補にし、「道のり＋そこから学校まで」が一番短いところを入口とみなす
    for (let i = 0; i < g.nodes.length; i++)
      if (g.adj[i].length && Math.hypot(g.nodes[i][0] - school[0], g.nodes[i][1] - school[1]) <= 80)
        to.push({ p: g.nodes[i], e: { x: g.nodes[i][0], z: g.nodes[i][1], kind: 'gate', name: '学校の入口（推定）' }, est: true });
  if (!to.length) to = [{ p: school, e: null }];
  const snapTo = to.map((t) => ({ ...t, n: g.nearest(t.p, t.e ? 60 : 200) }));
  const targets = new Set(snapTo.filter((t) => t.n).map((t) => t.n!.i));
  let best: { path: XZ[]; cost: number; f: (typeof from)[number]; t: (typeof to)[number] } | null = null;
  for (const f of from) {
    const s = g.nearest(f.p, f.e ? 80 : 250);
    if (!s || !targets.size) continue;
    const { dist, prev } = g.dijkstra(s.i, targets);
    for (const t of snapTo) {
      if (!t.n || !isFinite(dist[t.n.i])) continue;
      // 推定の入口は、そこから校舎までの敷地内の距離も足して比べる（遠回りな入口を選ばない）
      const cost = s.d + dist[t.n.i] + t.n.d + (t.est ? Math.hypot(school[0] - t.p[0], school[1] - t.p[1]) : 0);
      if (best && cost >= best.cost) continue;
      const path: XZ[] = [t.p];
      for (let k = t.n.i; k >= 0; k = prev[k]) path.push(g.nodes[k]);
      path.push(f.p);
      path.reverse();
      best = { path, cost, f, t };
    }
  }
  const straight = Math.hypot(school[0] - station[0], school[1] - station[1]);
  const ok = best && len(best.path) <= 3 * straight + 400;
  const f = ok ? best!.f : from[0], t = ok ? best!.t : to[0];
  const exit = f.e ? { x: f.p[0], z: f.p[1], name: f.e.name ? (/口$/.test(f.e.name) ? f.e.name : f.e.name + '出口') : '出口' } : null;
  const gate = t.e && (ok || !t.est) ? { x: t.p[0], z: t.p[1], name: t.e.name || (t.e.main ? '正門' : '門'), main: !!t.e.main, estimated: !!t.est } : null;
  const inside: XZ[] | null = gate && Math.hypot(school[0] - gate.x, school[1] - gate.z) > 15 ? g.shortest([gate.x, gate.z], school, 60) ?? [[gate.x, gate.z], school] : null;
  return { path: ok ? best!.path : [f.p, gate ? t.p : school], onRoads: !!ok, exit, gate, inside };
}
