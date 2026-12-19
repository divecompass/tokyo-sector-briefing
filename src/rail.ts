// 国土数値情報 鉄道データ（N02, 令和6年）を東京周辺だけに絞った同梱ファイルから、
// エリア内の路線・駅を取り出す。地下鉄は公式の路線カラーと「推定」の深さを付ける。
import type { AreaData, Polyline, Station } from './data';

interface N02Line { t: number; l: string; o: string; c: [number, number][] }
interface N02Station { n: string; l: string; o: string; c: [number, number] }
interface N02 { source: string; lines: N02Line[]; stations: N02Station[] }

let cache: Promise<N02 | null> | null = null;
export function loadN02(): Promise<N02 | null> {
  cache ??= fetch(new URL('./static/rail-n02-tokyo.json', document.baseURI))
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);
  return cache;
}

// 地下鉄の路線カラー（各事業者の公式色）と、深さの目安（m）。
// 深さは路線ごとの代表値で、実際の区間ごとの深さではない → 画面では破線で「推定」と示す
const SUBWAY: Record<string, { color: string; depth: number; label: string }> = {
  銀座線: { color: '#f39700', depth: 9, label: 'G' },
  丸ノ内線: { color: '#e60012', depth: 11, label: 'M' },
  日比谷線: { color: '#9caeb7', depth: 13, label: 'H' },
  東西線: { color: '#00a7db', depth: 15, label: 'T' },
  千代田線: { color: '#009944', depth: 20, label: 'C' },
  有楽町線: { color: '#c1a470', depth: 22, label: 'Y' },
  半蔵門線: { color: '#8f76d6', depth: 25, label: 'Z' },
  南北線: { color: '#00ada9', depth: 26, label: 'N' },
  副都心線: { color: '#9c5e31', depth: 30, label: 'F' },
  浅草線: { color: '#e85298', depth: 13, label: 'A' },
  三田線: { color: '#0079c2', depth: 18, label: 'I' },
  新宿線: { color: '#6cbb5a', depth: 20, label: 'S' },
  大江戸線: { color: '#b6007a', depth: 34, label: 'E' },
};

export function subwayInfo(line: string, op: string) {
  const isSubway = op === '東京地下鉄' || (op === '東京都' && /号線/.test(line)) || (op === '横浜市' && /号線/.test(line));
  if (!isSubway) return null;
  const key = Object.keys(SUBWAY).find((k) => line.includes(k));
  return key ? { ...SUBWAY[key], name: key } : { color: '#39ff88', depth: 20, label: '?', name: line };
}

/** エリアの鉄道・駅を N02 に置き換える（N02 が読めなければ OSM のまま） */
export async function applyN02(a: AreaData, log: (m: string) => void): Promise<boolean> {
  const d = await loadN02();
  if (!d) { log('N02 RAIL DATA UNAVAILABLE → OSM RAIL'); return false; }
  const b = a.frame.bbox(a.radius * 1.15);
  const inb = (c: [number, number]) => c[1] >= b.s && c[1] <= b.n && c[0] >= b.w && c[0] <= b.e;
  const rails: Polyline[] = [];
  const subs: Polyline[] = [];
  for (const l of d.lines) {
    if (!l.c.some(inb)) continue;
    const pts = l.c.map(([lng, lat]) => a.frame.project(lat, lng));
    const sw = subwayInfo(l.l, l.o);
    if (sw) subs.push({ pts, kind: 'subway', depth: sw.depth, name: sw.name, color: sw.color, estimated: true });
    else rails.push({ pts, kind: l.t === 1 ? 'shinkansen' : 'rail', depth: 0, name: `${l.o} ${l.l}`, color: l.t === 1 ? '#7dd3fc' : undefined });
  }
  const seen = new Set<string>();
  const stations: Station[] = [];
  for (const s of d.stations) {
    if (!inb(s.c) || seen.has(s.n)) continue;
    seen.add(s.n);
    const [x, z] = a.frame.project(s.c[1], s.c[0]);
    stations.push({ x, z, name: s.n + '駅' });
  }
  // OSM の地下通路（駅構内）は残し、OSM の地下鉄・鉄道は N02 に置き換え
  a.rails = rails;
  a.underground = [...a.underground.filter((u) => u.kind === 'passage'), ...subs];
  if (stations.length) a.stations = stations;
  a.railSource = 'n02';
  log(`N02 RAIL // LINES ${rails.length} / SUBWAY ${subs.length} / STATIONS ${stations.length}`);
  return true;
}

export interface StationHit { name: string; lat: number; lng: number; lines: string[] }

/** 駅名を国土数値情報（同梱）から探す。同名の駅が複数あれば near に近いもの */
export async function findStation(query: string, near: { lat: number; lng: number }): Promise<StationHit | null> {
  const d = await loadN02();
  if (!d) return null;
  const q = query.trim().replace(/駅$/, '').replace(/\s+/g, '');
  if (!q) return null;
  const exact = d.stations.filter((s) => s.n === q);
  const list = exact.length ? exact : d.stations.filter((s) => s.n.includes(q) || q.includes(s.n));
  return pickNearest(list, near);
}

/** near に一番近い駅（駅名が空欄のとき） */
export async function nearestStation(near: { lat: number; lng: number }): Promise<StationHit | null> {
  const d = await loadN02();
  return d ? pickNearest(d.stations, near) : null;
}

function pickNearest(list: N02Station[], near: { lat: number; lng: number }): StationHit | null {
  if (!list.length) return null;
  const dist = (s: N02Station) => Math.hypot((s.c[1] - near.lat) * 111000, (s.c[0] - near.lng) * 91000);
  const best = [...list].sort((a, b) => dist(a) - dist(b))[0];
  // 同じ駅名の別路線（JR と私鉄など）はまとめて 1 駅として扱い、位置は平均
  const same = list.filter((s) => s.n === best.n && dist(s) - dist(best) < 400);
  const lat = same.reduce((a, s) => a + s.c[1], 0) / same.length;
  const lng = same.reduce((a, s) => a + s.c[0], 0) / same.length;
  return { name: best.n + '駅', lat, lng, lines: [...new Set(same.map((s) => (/^(本線|.{0,2}線)$/.test(s.l) ? s.o + s.l : s.l)))] };
}
