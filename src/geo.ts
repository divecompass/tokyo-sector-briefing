// 座標変換とジオコーディング
// エリア中心 (lat0, lng0) を原点とするローカル ENU（東=+X, 北=-Z, 上=+Y, 単位 m）へ変換する。
// 半径 2km 程度なら等距円筒近似で十分（誤差 < 0.1%）で、浮動小数点ジッターも出ない。

export interface LatLng { lat: number; lng: number }

export class LocalFrame {
  readonly mx: number;
  readonly my: number;
  constructor(public readonly origin: LatLng) {
    const phi = (origin.lat * Math.PI) / 180;
    // WGS84 楕円体での 1 度あたりの距離
    this.my = 111132.92 - 559.82 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
    this.mx = 111412.84 * Math.cos(phi) - 93.5 * Math.cos(3 * phi);
  }
  /** 経緯度 → ローカル (x, z) */
  project(lat: number, lng: number): [number, number] {
    return [(lng - this.origin.lng) * this.mx, -(lat - this.origin.lat) * this.my];
  }
  /** ローカル (x, z) → 経緯度 */
  unproject(x: number, z: number): LatLng {
    return { lat: this.origin.lat - z / this.my, lng: this.origin.lng + x / this.mx };
  }
  bbox(radius: number) {
    const dLat = radius / this.my;
    const dLng = radius / this.mx;
    return {
      s: this.origin.lat - dLat,
      n: this.origin.lat + dLat,
      w: this.origin.lng - dLng,
      e: this.origin.lng + dLng,
    };
  }
}

// 東京都（島しょ部を除く）のおおよその範囲
export const TOKYO_BOUNDS = { s: 35.49, n: 35.9, w: 138.94, e: 139.93 };
export function inTokyo(p: LatLng) {
  return p.lat > TOKYO_BOUNDS.s && p.lat < TOKYO_BOUNDS.n && p.lng > TOKYO_BOUNDS.w && p.lng < TOKYO_BOUNDS.e;
}

export interface GeocodeResult extends LatLng { name: string; source: string }

/** 駅名・地名・住所 → 緯度経度。OSM Nominatim（駅や施設に強い）→ 国土地理院 住所検索の順に試す */
export async function geocode(query: string): Promise<GeocodeResult> {
  const q = query.trim();
  if (!q) throw new Error('地名を入力してください');

  // 1) 「35.68,139.76」のような座標入力
  const m = q.match(/^\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*$/);
  if (m) {
    const p = { lat: +m[1], lng: +m[2] };
    if (!inTokyo(p)) throw new Error('東京都内の座標を指定してください');
    return { ...p, name: `${p.lat.toFixed(4)},${p.lng.toFixed(4)}`, source: 'coord' };
  }

  const tries: Array<() => Promise<GeocodeResult | null>> = [
    () => nominatim(q),
    () => (/駅$/.test(q) ? Promise.resolve(null) : nominatim(q + '駅')),
    () => gsi(q),
  ];
  let lastErr: unknown = null;
  let answered = false;
  for (const t of tries) {
    try {
      const r = await t();
      answered = true;
      if (r) return r;
    } catch (e) {
      lastErr = e;
    }
  }
  if (lastErr) console.warn(lastErr);
  if (!answered)
    throw new Error('地図サービスに接続できませんでした。ネット接続を確認してください（Claude のプレビュー画面など外部通信が制限された場所では地元検索は使えません）');
  throw new Error(`「${q}」を東京都内で見つけられませんでした`);
}

/** 学校名 → 緯度経度。学校（amenity=school/university/college など）を優先して探す */
export async function geocodeSchool(query: string): Promise<GeocodeResult> {
  const q = query.trim();
  if (!q) throw new Error('学校名を入力してください');
  let answered = false;
  for (const t of [() => nominatim(q, 'school'), () => gsi(q)]) {
    try {
      const r = await t();
      answered = true;
      if (r) return r;
    } catch { /* 次へ */ }
  }
  if (!answered)
    throw new Error('地図サービスに接続できませんでした。ネット接続を確認してください（Claude のプレビュー画面など外部通信が制限された場所では使えません）');
  throw new Error(`「${q}」を東京都内で見つけられませんでした。正式な学校名（例：○○区立△△中学校）で試してください`);
}

async function nominatim(q: string, prefer: 'station' | 'school' = 'station'): Promise<GeocodeResult | null> {
  const b = TOKYO_BOUNDS;
  const url =
    'https://nominatim.openstreetmap.org/search?format=jsonv2&limit=10&countrycodes=jp&accept-language=ja&bounded=1' +
    `&viewbox=${b.w},${b.n},${b.e},${b.s}&q=${encodeURIComponent(q)}`;
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('Nominatim ' + res.status);
  const list = (await res.json()) as Array<{ lat: string; lon: string; name?: string; display_name: string; category?: string; type?: string }>;
  // 駅を優先
  const sorted = [...list].sort((a, b) => score(b) - score(a));
  for (const r of sorted) {
    const p = { lat: +r.lat, lng: +r.lon };
    if (inTokyo(p)) return { ...p, name: r.name || r.display_name.split(',')[0], source: 'OpenStreetMap Nominatim' };
  }
  return null;
  function score(r: { category?: string; type?: string }) {
    if (prefer === 'school') {
      if (r.category === 'amenity' && /^(school|university|college|kindergarten)$/.test(r.type ?? '')) return 4;
      if (r.category === 'building' && /school|university|college/.test(r.type ?? '')) return 3;
      if (r.type === 'station' || r.category === 'railway') return 0;
      return 1;
    }
    if (r.type === 'station' || r.category === 'railway') return 3;
    if (r.category === 'place' || r.category === 'boundary') return 2;
    return 1;
  }
}

async function gsi(q: string): Promise<GeocodeResult | null> {
  const res = await fetch('https://msearch.gsi.go.jp/address-search/AddressSearch?q=' + encodeURIComponent(q));
  if (!res.ok) throw new Error('GSI ' + res.status);
  const list = (await res.json()) as Array<{ geometry: { coordinates: [number, number] }; properties: { title: string } }>;
  for (const r of list) {
    const p = { lat: r.geometry.coordinates[1], lng: r.geometry.coordinates[0] };
    if (inTokyo(p) && r.properties.title.includes('東京都')) return { ...p, name: q, source: '国土地理院 住所検索' };
  }
  for (const r of list) {
    const p = { lat: r.geometry.coordinates[1], lng: r.geometry.coordinates[0] };
    if (inTokyo(p)) return { ...p, name: q, source: '国土地理院 住所検索' };
  }
  return null;
}

export function fmtLat(v: number) {
  return (v >= 0 ? 'N' : 'S') + Math.abs(v).toFixed(5).padStart(9, '0');
}
export function fmtLng(v: number) {
  return (v >= 0 ? 'E' : 'W') + Math.abs(v).toFixed(5).padStart(9, '0');
}
