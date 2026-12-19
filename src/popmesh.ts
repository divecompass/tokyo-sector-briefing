// e-Stat 令和2年国勢調査 4次メッシュ（500m）人口を、エリア内のセルとして取り出す
import type { LocalFrame } from './geo';

export interface PopCell { x0: number; z0: number; x1: number; z1: number; pop: number; old: number; code: number }
interface PopFile { rows: [number, number, number][] }

let cache: Promise<PopFile | null> | null = null;
function loadFile() {
  cache ??= fetch(new URL('./static/pop-mesh500-tokyo.json', document.baseURI)).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return cache;
}

/** 4次メッシュコード → 南西端の緯度経度 */
export function meshSW(code: number) {
  const c = String(code);
  let lat = +c.slice(0, 2) / 1.5 + +c[4] * (5 / 60) + +c[6] * (30 / 3600);
  let lng = +c.slice(2, 4) + 100 + +c[5] * (7.5 / 60) + +c[7] * (45 / 3600);
  if (c[8] === '3' || c[8] === '4') lat += 15 / 3600;
  if (c[8] === '2' || c[8] === '4') lng += 22.5 / 3600;
  return { lat, lng };
}

export async function loadPopCells(frame: LocalFrame, radius: number): Promise<PopCell[]> {
  const f = await loadFile();
  if (!f) return [];
  const b = frame.bbox(radius);
  const out: PopCell[] = [];
  for (const [code, pop, old] of f.rows) {
    const sw = meshSW(code);
    const n = sw.lat + 15 / 3600, e = sw.lng + 22.5 / 3600;
    if (n < b.s || sw.lat > b.n || e < b.w || sw.lng > b.e) continue;
    const [x0, z0] = frame.project(sw.lat, sw.lng);
    const [x1, z1] = frame.project(n, e);
    out.push({ x0, z0: z1, x1, z1: z0, pop, old, code });
  }
  return out;
}
