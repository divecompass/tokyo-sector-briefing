// 学校の写真：国土地理院の空中写真（シームレス空中写真タイル）を学校を中心に切り出す。
// 「OBJECTIVE」の紹介場面で、倍率違いの写真と、その写真から計算した解析窓（エッジ・網点・色・輝度）に使う。
// 写真から読み取った値（色・緑の割合・輝度）は、実際の画素から数えたものだけを出す。

const URL_ = (z: number, x: number, y: number) => `https://cyberjapandata.gsi.go.jp/xyz/seamlessphoto/${z}/${x}/${y}.jpg`;

export interface Aerial {
  /** z18（約 0.5m/画素）・z17・z16 の写真。どれも学校が真ん中 */
  z18: HTMLCanvasElement; z17: HTMLCanvasElement; z16: HTMLCanvasElement;
  /** z18 の真ん中を 4 倍に拡大 */
  mag: HTMLCanvasElement;
  edge: HTMLCanvasElement; halftone: HTMLCanvasElement; grain: HTMLCanvasElement; segment: HTMLCanvasElement;
  /** 写真の多い色（暗い順）と、緑っぽい画素の割合 */
  palette: string[]; dominant: string; green: number;
  /** 輝度のヒストグラム（64 階級）と平均 */
  hist: number[]; mean: number;
  /** 区画ごとの目印（segment 窓の上、0..1） */
  marks: [number, number][];
  /** 1 画素の地上の大きさ（m, z18） */
  mpp: number;
}

const tileXY = (lat: number, lng: number, z: number) => {
  const n = 2 ** z * 256;
  const s = Math.sin((lat * Math.PI) / 180);
  return [((lng + 180) / 360) * n, (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * n];
};

async function tile(z: number, x: number, y: number): Promise<ImageBitmap | null> {
  try {
    const r = await fetch(URL_(z, x, y));
    if (!r.ok) return null;
    return await createImageBitmap(await r.blob());
  } catch {
    return null;
  }
}

/** 学校を真ん中にして w×h の写真を切り出す（足りないタイルは黒） */
async function crop(lat: number, lng: number, z: number, w: number, h: number): Promise<HTMLCanvasElement | null> {
  const [px, py] = tileXY(lat, lng, z);
  const x0 = px - w / 2, y0 = py - h / 2;
  const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.fillStyle = '#000'; g.fillRect(0, 0, w, h);
  const jobs: Promise<boolean>[] = [];
  for (let ty = Math.floor(y0 / 256); ty <= Math.floor((y0 + h) / 256); ty++)
    for (let tx = Math.floor(x0 / 256); tx <= Math.floor((x0 + w) / 256); tx++)
      jobs.push(tile(z, tx, ty).then((b) => { if (b) g.drawImage(b, tx * 256 - x0, ty * 256 - y0); return !!b; }));
  const ok = await Promise.all(jobs);
  return ok.some(Boolean) ? cv : null;
}

const canvas = (w: number, h: number) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
const lumOf = (d: Uint8ClampedArray, i: number) => d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;

export async function loadAerial(lat: number, lng: number): Promise<Aerial | null> {
  const [z18, z17, z16] = await Promise.all([crop(lat, lng, 18, 960, 600), crop(lat, lng, 17, 640, 400), crop(lat, lng, 16, 640, 400)]);
  if (!z18 || !z17 || !z16) return null;
  const W = 480, H = 300;
  // 拡大（真ん中 240×150 を 4 倍。画素が見える拡大）
  const mag = canvas(W * 2, H * 2);
  { const g = mag.getContext('2d')!; g.imageSmoothingEnabled = false; g.drawImage(z18, 360, 225, 240, 150, 0, 0, W * 2, H * 2); }
  // 縮小した z18 から解析
  const small = canvas(W, H);
  small.getContext('2d')!.drawImage(z18, 0, 0, W, H);
  const src = small.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H).data;
  const L = new Float32Array(W * H);
  for (let i = 0; i < W * H; i++) L[i] = lumOf(src, i * 4);
  // エッジ（Sobel）
  const edge = canvas(W, H);
  { const o = new ImageData(W, H);
    for (let y = 1; y < H - 1; y++) for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      const gx = -L[i - W - 1] - 2 * L[i - 1] - L[i + W - 1] + L[i - W + 1] + 2 * L[i + 1] + L[i + W + 1];
      const gy = -L[i - W - 1] - 2 * L[i - W] - L[i - W + 1] + L[i + W - 1] + 2 * L[i + W] + L[i + W + 1];
      const m = Math.min(255, Math.hypot(gx, gy) * 1.4);
      o.data.set([m, m, m, 255], i * 4);
    }
    edge.getContext('2d')!.putImageData(o, 0, 0); }
  // 網点（z17 の輝度を点の大きさに）
  const halftone = canvas(W, H);
  { const s2 = canvas(W / 6, H / 6); s2.getContext('2d')!.drawImage(z17, 0, 0, W / 6, H / 6);
    const d = s2.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W / 6, H / 6).data;
    const g = halftone.getContext('2d')!; g.fillStyle = '#05080c'; g.fillRect(0, 0, W, H); g.fillStyle = '#d8dee6';
    for (let y = 0; y < H / 6; y++) for (let x = 0; x < W / 6; x++) {
      const r = (lumOf(d, (y * (W / 6) + x) * 4) / 255) * 3.2;
      if (r > 0.3) { g.beginPath(); g.arc(x * 6 + 3, y * 6 + 3, r, 0, Math.PI * 2); g.fill(); }
    } }
  // 粒子（z16 の輝度を強いコントラストで 2 値に近く）
  const grain = canvas(W, H);
  { const s2 = canvas(W, H); s2.getContext('2d')!.drawImage(z16, 0, 0, W, H);
    const d = s2.getContext('2d', { willReadFrequently: true })!.getImageData(0, 0, W, H);
    let seed = 7;
    for (let i = 0; i < W * H; i++) {
      seed = (seed * 16807) % 2147483647;
      const l = lumOf(d.data, i * 4), v = l + ((seed / 2147483647) - 0.5) * 90 > 110 ? 200 : 20;
      d.data.set([v, v, v, 255], i * 4);
    }
    grain.getContext('2d')!.putImageData(d, 0, 0); }
  // 区画（輝度を 4 段に分け、区画ごとのばらつきが大きい所に目印）
  const segment = canvas(W, H);
  const marks: [number, number][] = [];
  { const o = new ImageData(W, H);
    for (let i = 0; i < W * H; i++) { const v = [16, 70, 140, 220][Math.min(3, Math.floor(L[i] / 64))]; o.data.set([v, v, v, 255], i * 4); }
    segment.getContext('2d')!.putImageData(o, 0, 0);
    const cells: { x: number; y: number; v: number }[] = [];
    for (let cy = 0; cy < 5; cy++) for (let cx = 0; cx < 8; cx++) {
      let s = 0, s2 = 0, n = 0;
      for (let y = cy * 60; y < cy * 60 + 60; y += 2) for (let x = cx * 60; x < cx * 60 + 60; x += 2) { const l = L[y * W + x]; s += l; s2 += l * l; n++; }
      cells.push({ x: (cx + 0.5) / 8, y: (cy + 0.5) / 5, v: s2 / n - (s / n) ** 2 });
    }
    cells.sort((a, b) => b.v - a.v).slice(0, 8).forEach((c) => marks.push([c.x, c.y])); }
  // 色・緑・輝度
  const pal = new Map<number, number>();
  const hist = new Array(64).fill(0);
  let green = 0, sum = 0;
  for (let i = 0; i < W * H; i++) {
    const r = src[i * 4], gg = src[i * 4 + 1], b = src[i * 4 + 2];
    const q = ((r >> 5) << 6) | ((gg >> 5) << 3) | (b >> 5);
    pal.set(q, (pal.get(q) ?? 0) + 1);
    if (gg > r + 6 && gg > b + 4) green++;
    hist[Math.min(63, Math.floor(L[i] / 4))]++;
    sum += L[i];
  }
  const hex = (q: number) => '#' + [q >> 6, (q >> 3) & 7, q & 7].map((v) => (v * 32 + 16).toString(16).padStart(2, '0')).join('');
  const top = [...pal.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([q]) => q);
  const lq = (q: number) => (q >> 6) * 0.299 + ((q >> 3) & 7) * 0.587 + (q & 7) * 0.114;
  const palette = [...top].sort((a, b) => lq(a) - lq(b)).map(hex);
  const mpp = (156543.03392 * Math.cos((lat * Math.PI) / 180)) / 2 ** 18;
  return { z18, z17, z16, mag, edge, halftone, grain, segment, palette, dominant: hex(top[0]), green: green / (W * H), hist, mean: sum / (W * H), marks, mpp };
}
