// 国土数値情報 鉄道データ（N02）の線路をつないだ網の上で、出発駅から到着駅までの乗り継ぎを探す。
// 線路の長さ + 乗り換え 1 回ごとに 1.5km 分の手間を足した値が一番小さい経路を選ぶ（時刻表は使わない）。
import type { loadN02 } from '../rail';

type N02 = NonNullable<Awaited<ReturnType<typeof loadN02>>>;
type LL = [number, number]; // [lng, lat]

export interface RailSeg {
  line: string; op: string;
  /** 線路をたどった経緯度の列（乗る駅 → 降りる駅） */
  path: LL[];
  from: { n: string; c: LL }; to: { n: string; c: LL };
  /** 途中で通る駅（乗る駅・降りる駅を除く） */
  via: { n: string; c: LL }[];
}

const TRANSFER = 1500; // 乗り換えの手間（m 相当）
const md = (a: LL, b: LL) => Math.hypot((a[0] - b[0]) * 91000, (a[1] - b[1]) * 111000);

class Heap {
  private k: number[] = []; private v: number[] = [];
  get size() { return this.k.length; }
  push(key: number, val: number) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) { const p = (i - 1) >> 1; if (k[p] <= k[i]) break; [k[p], k[i]] = [k[i], k[p]]; [v[p], v[i]] = [v[i], v[p]]; i = p; }
  }
  pop(): [number, number] {
    const k = this.k, v = this.v;
    const top: [number, number] = [k[0], v[0]];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk; v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]]; [v[m], v[i]] = [v[i], v[m]]; i = m;
      }
    }
    return top;
  }
}

interface Net {
  pos: LL[]; line: number[]; // ノードの位置と路線番号
  adj: [number, number][][]; // [相手, 長さ]（負の長さ = 乗り換え）
  lines: { l: string; o: string }[];
  stn: { n: string; c: LL; node: number; line: number }[];
}

let netCache: { d: N02; net: Net } | null = null;

function build(d: N02): Net {
  const lines: Net['lines'] = [];
  const lineIdx = new Map<string, number>();
  const pos: LL[] = [], line: number[] = [], adj: Net['adj'] = [];
  const nodeIdx = new Map<string, number>();
  const node = (li: number, c: LL) => {
    const k = `${li}|${c[0].toFixed(5)},${c[1].toFixed(5)}`;
    let i = nodeIdx.get(k);
    if (i === undefined) { i = pos.length; nodeIdx.set(k, i); pos.push(c); line.push(li); adj.push([]); }
    return i;
  };
  const link = (a: number, b: number, w: number) => { adj[a].push([b, w]); adj[b].push([a, w]); };
  for (const l of d.lines) {
    if (l.t === 1) continue; // 新幹線は使わない
    const key = `${l.o}|${l.l}`;
    let li = lineIdx.get(key);
    if (li === undefined) { li = lines.length; lineIdx.set(key, li); lines.push({ l: l.l, o: l.o }); }
    for (let i = 1; i < l.c.length; i++) link(node(li, l.c[i - 1]), node(li, l.c[i]), md(l.c[i - 1], l.c[i]));
  }
  // 同じ路線で端どうしが 30m 以内なら（駅の前後で線が切れている）つなぐ
  const byLine = new Map<number, number[]>();
  adj.forEach((e, i) => { if (e.length === 1) (byLine.get(line[i]) ?? byLine.set(line[i], []).get(line[i])!).push(i); });
  for (const ends of byLine.values()) for (let a = 0; a < ends.length; a++) for (let b = a + 1; b < ends.length; b++) {
    const w = md(pos[ends[a]], pos[ends[b]]);
    if (w < 30) link(ends[a], ends[b], w);
  }
  // 駅：その路線の一番近いノード
  const stn: Net['stn'] = [];
  for (const s of d.stations) {
    const li = lineIdx.get(`${s.o}|${s.l}`);
    if (li === undefined) continue;
    let best = -1, bd = Infinity;
    for (let i = 0; i < pos.length; i++) if (line[i] === li) { const w = md(pos[i], s.c); if (w < bd) { bd = w; best = i; } }
    if (best >= 0 && bd < 400) stn.push({ n: s.n, c: s.c, node: best, line: li });
  }
  // 乗り換え：同じ駅名か 250m 以内の別路線の駅
  for (let a = 0; a < stn.length; a++) for (let b = a + 1; b < stn.length; b++) {
    const A = stn[a], B = stn[b];
    if (A.line === B.line) continue;
    const w = md(A.c, B.c);
    if (A.n === B.n ? w < 1500 : w < 250) { adj[A.node].push([B.node, -(TRANSFER + w)]); adj[B.node].push([A.node, -(TRANSFER + w)]); }
  }
  return { pos, line, adj, lines, stn };
}

/** 駅名（「駅」なし）から駅名（「駅」なし）まで。見つからなければ null */
export function routeRail(d: N02, from: string, to: string): RailSeg[] | null {
  if (!netCache || netCache.d !== d) netCache = { d, net: build(d) };
  const N = netCache.net;
  const src = N.stn.filter((s) => s.n === from), dst = new Set(N.stn.filter((s) => s.n === to).map((s) => s.node));
  if (!src.length || !dst.size) return null;
  const dist = new Float64Array(N.pos.length).fill(Infinity);
  const prev = new Int32Array(N.pos.length).fill(-1);
  const h = new Heap();
  for (const s of src) { dist[s.node] = 0; h.push(0, s.node); }
  let end = -1;
  while (h.size) {
    const [du, u] = h.pop();
    if (du > dist[u]) continue;
    if (dst.has(u)) { end = u; break; }
    for (const [v, w] of N.adj[u]) {
      const nd = du + Math.abs(w);
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; h.push(nd, v); }
    }
  }
  if (end < 0) return null;
  const chain: number[] = [];
  for (let k = end; k >= 0; k = prev[k]) chain.push(k);
  chain.reverse();
  // 路線ごとに切る
  const stnAt = new Map<number, { n: string; c: LL }>();
  for (const s of N.stn) if (!stnAt.has(s.node)) stnAt.set(s.node, { n: s.n, c: s.c });
  const segs: RailSeg[] = [];
  let cur: number[] = [chain[0]];
  const flush = () => {
    if (cur.length < 2) { cur = []; return; }
    const li = N.line[cur[0]];
    const a = stnAt.get(cur[0]) ?? { n: from, c: N.pos[cur[0]] };
    const b = stnAt.get(cur[cur.length - 1]) ?? { n: to, c: N.pos[cur[cur.length - 1]] };
    const via: RailSeg['via'] = [];
    for (const k of cur.slice(1, -1)) { const s = stnAt.get(k); if (s && s.n !== a.n && s.n !== b.n && !via.some((x) => x.n === s.n)) via.push(s); }
    segs.push({ line: N.lines[li].l, op: N.lines[li].o, path: cur.map((k) => N.pos[k]), from: a, to: b, via });
    cur = [];
  };
  for (let i = 1; i < chain.length; i++) {
    if (N.line[chain[i]] !== N.line[chain[i - 1]]) { flush(); cur = [chain[i]]; } else cur.push(chain[i]);
  }
  flush();
  return segs.length ? segs : null;
}
