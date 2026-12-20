// 「地形・人口・建物・人の動き」の 4 つの層を 100m の格子に重ねて、混み具合の点数を出す（YouTube の「4 つを重ねる」）。
// 点数の低い（人も熱も薄い）格子をたどって、目標（学校）から入口（竹芝）までの「薄い筋」を探す。
// 点数の重みは見立て（SIM）なので、画面では点数そのものは出さず、層の数と格子の数だけを出す。
import type { LocalFrame } from '../geo';
import type { Wide } from './datasets';

export interface Corridor {
  x0: number; z0: number; cell: number; nx: number; nz: number;
  /** 各層（0〜1）と合計の点数（0〜1） */
  layers: { terrain: Float32Array; pop: Float32Array; bld: Float32Array; heat: Float32Array };
  cost: Float32Array;
  path: [number, number][]; // 学校 → 竹芝（世界座標 x, z）
  thin: number; // 薄い（下位 25%）格子の数
}

const W = { terrain: 0.1, pop: 0.3, bld: 0.25, heat: 0.35 };

function normalize(a: Float32Array) {
  const s = [...a].filter((v) => v > 0).sort((p, q) => p - q);
  const hi = s[Math.floor(s.length * 0.95)] || 1;
  for (let i = 0; i < a.length; i++) a[i] = Math.min(1, a[i] / hi);
}

export function buildCorridor(frame: LocalFrame, wide: Wide, ground: (x: number, z: number) => number, school: [number, number], entry: [number, number]): Corridor {
  const cell = 100, pad = 1500;
  const x0 = Math.min(school[0], entry[0]) - pad, x1 = Math.max(school[0], entry[0]) + pad;
  const z0 = Math.min(school[1], entry[1]) - pad, z1 = Math.max(school[1], entry[1]) + pad;
  const nx = Math.ceil((x1 - x0) / cell), nz = Math.ceil((z1 - z0) / cell), N = nx * nz;
  const at = (x: number, z: number) => { const i = Math.floor((x - x0) / cell), j = Math.floor((z - z0) / cell); return i < 0 || j < 0 || i >= nx || j >= nz ? -1 : j * nx + i; };
  const terrain = new Float32Array(N), pop = new Float32Array(N), bld = new Float32Array(N), heat = new Float32Array(N);
  // 地形：勾配（国土地理院 DEM）
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const x = x0 + (i + 0.5) * cell, z = z0 + (j + 0.5) * cell;
    terrain[j * nx + i] = Math.hypot(ground(x + 50, z) - ground(x - 50, z), ground(x, z + 50) - ground(x, z - 50)) / 100;
  }
  // 人口：国勢調査 500m メッシュ（格子の中心を含むメッシュの値）
  for (const c of wide.pop) {
    const [cx, cz] = frame.project(c.lat, c.lng);
    for (let dz = -250; dz < 250; dz += cell) for (let dx = -250; dx < 250; dx += cell) { const k = at(cx + dx + 1, cz + dz + 1); if (k >= 0) pop[k] = Math.max(pop[k], c.pop); }
  }
  // 建物：国土地理院の建物の面積の合計（建て込み具合）
  const S = wide.structures;
  if (S) for (let k = 0; k < S.count; k++) {
    const [x, z] = frame.project(S.p[k * 3 + 1] * S.unit, S.p[k * 3] * S.unit);
    const q = at(x, z);
    if (q >= 0) bld[q] += S.p[k * 3 + 2];
  }
  // 人の動き：駅別乗降客数を 300m でにじませた熱（見立て）
  const sig = 300;
  for (const r of wide.riders) {
    const [sx, sz] = frame.project(r.c[1], r.c[0]);
    if (sx < x0 - 1200 || sx > x1 + 1200 || sz < z0 - 1200 || sz > z1 + 1200) continue;
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const dx = x0 + (i + 0.5) * cell - sx, dz = z0 + (j + 0.5) * cell - sz;
      if (Math.abs(dx) > 1200 || Math.abs(dz) > 1200) continue;
      heat[j * nx + i] += r.v * Math.exp(-(dx * dx + dz * dz) / (2 * sig * sig));
    }
  }
  for (const a of [terrain, pop, bld, heat]) normalize(a);
  const cost = new Float32Array(N);
  for (let k = 0; k < N; k++) cost[k] = W.terrain * terrain[k] + W.pop * pop[k] + W.bld * bld[k] + W.heat * heat[k];
  // 海（地面が 0m 以下で建物も人もいない格子）は通れない
  const sea = (k: number) => ground(x0 + ((k % nx) + 0.5) * cell, z0 + (Math.floor(k / nx) + 0.5) * cell) <= ground(entry[0], entry[1]) - 1.5 && bld[k] === 0 && pop[k] === 0;
  // 学校 → 竹芝の最小コスト経路（8 近傍のダイクストラ）
  const s = at(school[0], school[1]), t = at(entry[0], entry[1]);
  const dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[s] = 0;
  // 簡単な二分ヒープ
  const heap: [number, number][] = [[0, s]];
  const push = (d: number, k: number) => { heap.push([d, k]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][0] <= heap[i][0]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop1 = () => { const top = heap[0], last = heap.pop()!; if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = i * 2 + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][0] < heap[m][0]) m = l; if (r < heap.length && heap[r][0] < heap[m][0]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  while (heap.length) {
    const [d, k] = pop1();
    if (done[k]) continue;
    done[k] = 1;
    if (k === t) break;
    const i = k % nx, j = Math.floor(k / nx);
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if (!di && !dj) continue;
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= nx || b >= nz) continue;
      const q = b * nx + a;
      if (done[q] || (q !== t && sea(q))) continue;
      const w = (0.06 + (cost[k] + cost[q]) / 2) * Math.hypot(di, dj);
      if (d + w < dist[q]) { dist[q] = d + w; prev[q] = k; push(dist[q], q); }
    }
  }
  const raw: [number, number][] = [];
  for (let k = t; k >= 0; k = prev[k]) raw.push([x0 + ((k % nx) + 0.5) * cell, z0 + (Math.floor(k / nx) + 0.5) * cell]);
  raw.reverse(); // 学校 → 竹芝
  // 角を丸める（3 点の移動平均を 2 回）
  let path = raw;
  for (let r = 0; r < 2; r++) path = path.map((p, i) => (i === 0 || i === path.length - 1 ? p : [(path[i - 1][0] + p[0] + path[i + 1][0]) / 3, (path[i - 1][1] + p[1] + path[i + 1][1]) / 3] as [number, number]));
  const sorted = [...cost].sort((a, b) => a - b);
  const q25 = sorted[Math.floor(sorted.length * 0.25)];
  return { x0, z0, cell, nx, nz, layers: { terrain, pop, bld, heat }, cost, path, thin: cost.filter((v) => v <= q25).length };
}
