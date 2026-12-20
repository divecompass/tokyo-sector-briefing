// 入口と目標のあいだの地表の高さ（国土地理院 標高タイル z12 ≒ 1 画素 30m）。
// 同梱の dem-journey.json は竹芝〜渋谷だけなので、ほかの出発駅・学校ではその場で取る。
import { fetchDemTile } from '../data';
import type { DemGrid } from './journey';

export async function loadDemGrid(b: { s: number; n: number; w: number; e: number }, log: (m: string) => void): Promise<DemGrid | null> {
  const z = 12;
  const tx = (lng: number) => ((lng + 180) / 360) * 2 ** z;
  const ty = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
  const x0 = Math.floor(tx(b.w)), x1 = Math.floor(tx(b.e)), y0 = Math.floor(ty(b.n)), y1 = Math.floor(ty(b.s));
  if ((x1 - x0 + 1) * (y1 - y0 + 1) > 36) return null;
  log(`FETCH GSI DEM z${z} (${(x1 - x0 + 1) * (y1 - y0 + 1)} tiles)`);
  const tiles = new Map<string, Float32Array | null>();
  await Promise.all(
    Array.from({ length: (x1 - x0 + 1) * (y1 - y0 + 1) }, (_, k) => {
      const x = x0 + (k % (x1 - x0 + 1)), y = y0 + Math.floor(k / (x1 - x0 + 1));
      return fetchDemTile(z, x, y, 'dem_png').then((d) => void tiles.set(`${x}/${y}`, d)).catch(() => void tiles.set(`${x}/${y}`, null));
    }),
  );
  const cols = Math.min(400, Math.ceil((b.e - b.w) * 91000 / 30)), rows = Math.min(400, Math.ceil((b.n - b.s) * 111000 / 30));
  const h: number[] = new Array(rows * cols).fill(0);
  let ok = 0;
  for (let j = 0; j < rows; j++)
    for (let i = 0; i < cols; i++) {
      const lng = b.w + ((b.e - b.w) * i) / (cols - 1), lat = b.n - ((b.n - b.s) * j) / (rows - 1);
      const fx = tx(lng), fy = ty(lat);
      const t = tiles.get(`${Math.floor(fx)}/${Math.floor(fy)}`);
      const v = t ? t[Math.min(255, Math.floor((fx % 1) * 256)) + Math.min(255, Math.floor((fy % 1) * 256)) * 256] : NaN;
      if (Number.isFinite(v)) { h[j * cols + i] = v; ok++; }
    }
  if (ok < h.length * 0.3) return null;
  return { north: b.n, south: b.s, west: b.w, east: b.e, rows, cols, h };
}
