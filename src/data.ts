// オープンデータ取得（ブラウザから直接フェッチ）
//  - OpenStreetMap（Overpass API）：建物フットプリント・鉄道・駅・道路・地下通路・水域
//  - 国土地理院 標高タイル（dem_png）：地形の起伏
import { LocalFrame, type LatLng } from './geo';
import { loadPlateau, loadUnderground, plateauCovers, loadPackedJson, type PlateauMesh } from './plateau';

/** 中心からこの距離（m, 正方形の半辺）以内は PLATEAU LOD2（屋根形状あり） */
export const LOD2_RADIUS = 300;

export type XZ = [number, number];

export interface Building { ring: XZ[]; height: number; minHeight: number; id: number }
export interface Polyline { pts: XZ[]; kind: string; depth: number; name?: string; color?: string; estimated?: boolean }
export interface Station { x: number; z: number; name: string }
/** 駅の出入口（改札を出た先）・門・建物の入口（OSM） */
export interface Entrance { x: number; z: number; kind: 'exit' | 'gate' | 'door'; name?: string; main?: boolean }
/** 学校の敷地（OSM amenity=school） */
export interface SchoolArea { ring: XZ[]; name: string }

export interface AreaData {
  center: LatLng;
  radius: number;
  frame: LocalFrame;
  buildings: Building[];
  rails: Polyline[]; // 地上・高架の鉄道
  underground: Polyline[]; // 地下鉄・地下通路（depth > 0）
  roads: Polyline[];
  water: Polyline[];
  stations: Station[];
  dem: DEM;
  plateau?: PlateauMesh | null; // PLATEAU 建築物モデル（あれば OSM 建物の代わりに使う）
  mall?: PlateauMesh | null; // PLATEAU 地下街モデル（LOD4）
  osm?: boolean; // false = OpenStreetMap を取得できず省略した
  gsiRoads?: boolean; // 道路を国土地理院の道路中心線から取った
  railSource?: 'osm' | 'n02';
  pop?: import('./popmesh').PopCell[];
  entrances?: Entrance[];
  schoolAreas?: SchoolArea[];
}

export type Progress = (msg: string) => void;

const OVERPASS = [
  'https://overpass-api.de/api/interpreter',
  'https://overpass.kumi.systems/api/interpreter',
  'https://maps.mail.ru/osm/tools/overpass/api/interpreter',
];

interface OsmEl {
  type: 'node' | 'way' | 'relation';
  id: number;
  lat?: number;
  lon?: number;
  tags?: Record<string, string>;
  geometry?: { lat: number; lon: number }[];
  members?: { type: string; role: string; geometry?: { lat: number; lon: number }[] }[];
}

async function overpass(query: string, log: Progress): Promise<OsmEl[]> {
  let lastErr: unknown;
  // 混雑時（429/504）は待ってから同じサーバーに再試行し、だめなら別のミラーへ
  for (const ep of OVERPASS) {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        log(`QUERY ${new URL(ep).host}${attempt ? ` (RETRY ${attempt})` : ''}`);
        const res = await fetch(ep, {
          method: 'POST',
          body: 'data=' + encodeURIComponent(query),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        });
        if (res.status === 429 || res.status === 504) {
          lastErr = new Error(`Overpass ${res.status}（混雑中）`);
          log(`BUSY ${res.status} // WAIT ${5 * (attempt + 1)}s`);
          await new Promise((r) => setTimeout(r, 5000 * (attempt + 1)));
          continue;
        }
        if (!res.ok) throw new Error(`Overpass ${res.status}`);
        const json = await res.json();
        return json.elements as OsmEl[];
      } catch (e) {
        // 429 応答は CORS ヘッダが無く「Failed to fetch」に見えることがあるため、待って再試行する
        lastErr = e;
        log(`LINK ERROR (${String((e as Error).message || e)}) // WAIT ${8 * (attempt + 1)}s`);
        await new Promise((r) => setTimeout(r, 8000 * (attempt + 1)));
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Overpass 取得失敗');
}

function parseLevel(v?: string): number | null {
  if (!v) return null;
  const n = parseFloat(v.split(/[;,]/)[0]);
  return Number.isFinite(n) ? n : null;
}

function hash(n: number) {
  let x = n | 0;
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  x = Math.imul(x ^ (x >>> 16), 0x45d9f3b);
  return ((x ^ (x >>> 16)) >>> 0) / 4294967295;
}

function buildingHeight(t: Record<string, string>, id: number): number {
  const h = parseFloat(t.height || t['building:height'] || '');
  if (Number.isFinite(h) && h > 0) return h;
  const lv = parseFloat(t['building:levels'] || '');
  if (Number.isFinite(lv) && lv > 0) return lv * 3.4 + (t['roof:levels'] ? parseFloat(t['roof:levels']) * 2.5 : 0);
  // 階数タグのない建物は種別から推定し、少し揺らぎを入れる
  const b = t.building;
  const r = hash(id);
  if (b === 'house' || b === 'detached' || b === 'hut' || b === 'shed' || b === 'garage') return 6 + r * 3;
  if (b === 'apartments' || b === 'residential') return 10 + r * 14;
  if (b === 'commercial' || b === 'office' || b === 'retail' || b === 'hotel') return 14 + r * 22;
  if (b === 'temple' || b === 'shrine') return 12 + r * 6;
  return 7 + r * 9;
}

/** 事前に保存したエリアデータ（デモ用プリセット）を読み込む */
export async function loadBaked(url: string, log: Progress): Promise<AreaData | null> {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const j = await res.json();
    log(`CACHED SECTOR DATA // OSM ${j.osmTimestamp ?? ''}`);
    let plateau: PlateauMesh | null = null;
    if (j.plateau) {
      plateau = await loadPackedJson(url.replace(/\.json$/, '.plateau.json')).catch(() => null);
      if (plateau) log(`CACHED PLATEAU // ${plateau.count} BUILDINGS (LOD2 ${plateau.lod2Count ?? 0})`);
    }
    let mall: PlateauMesh | null = null;
    if (j.mall) {
      mall = await loadPackedJson(url.replace(/\.json$/, '.mall.json')).catch(() => null);
      if (mall) log(`CACHED PLATEAU UNDERGROUND MALL // LEVELS ${(mall.levels ?? []).join(' / ')}`);
    }
    return areaFromJson(j, plateau, mall);
  } catch {
    return null;
  }
}

/** serializeArea の JSON（解析済み）から AreaData を復元 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function areaFromJson(j: any, plateau: PlateauMesh | null, mall: PlateauMesh | null): AreaData {
  const frame = new LocalFrame(j.center);
  const dem = new DEM(frame, j.radius, j.dem.n, Float32Array.from(j.dem.data as number[]), j.dem.min, j.dem.max);
  return { ...j, frame, dem, plateau, mall } as AreaData;
}

/** AreaData を JSON 化（座標は 0.1m 単位に丸めて軽量化） */
export function serializeArea(a: AreaData) {
  const r = (v: number) => Math.round(v * 10) / 10;
  const pts = (p: XZ[]) => p.map(([x, z]) => [r(x), r(z)]);
  const pl = (l: Polyline[]) => l.map((x) => ({ ...x, pts: pts(x.pts) }));
  return JSON.stringify({
    center: a.center, radius: a.radius, gsiRoads: !!a.gsiRoads, osmTimestamp: new Date().toISOString().slice(0, 10), plateau: !!a.plateau, mall: !!a.mall,
    buildings: a.buildings.map((b) => ({ ...b, ring: pts(b.ring), height: r(b.height) })),
    rails: pl(a.rails), underground: pl(a.underground), roads: pl(a.roads), water: pl(a.water),
    stations: a.stations.map((s) => ({ ...s, x: r(s.x), z: r(s.z) })),
    entrances: (a.entrances ?? []).map((e) => ({ ...e, x: r(e.x), z: r(e.z) })),
    schoolAreas: (a.schoolAreas ?? []).map((s) => ({ ...s, ring: pts(s.ring) })),
    dem: { n: a.dem.n, min: a.dem.min, max: a.dem.max, data: Array.from(a.dem.data, (v) => Math.round(v * 100) / 100) },
  });
}

/** PLATEAU が揃ってから OSM をこれ以上待たない時間 */
export const OSM_GRACE_MS = 45000;

export async function loadArea(center: LatLng, radius: number, log: Progress, split = 1, usePlateau = true, osmBuildings?: boolean): Promise<AreaData> {
  // PLATEAU で建物が取れる場所では、OSM の建物（いちばん重い部分）は取らない → 道路などが速く確実に届く
  const covered = plateauCovers(center.lat, center.lng);
  const wantBuildings = osmBuildings ?? !(usePlateau && covered);
  const frame = new LocalFrame(center);
  const b = frame.bbox(radius);
  // split>1 のときは範囲を split×split に分けて順に取得（重いエリアのタイムアウト対策）
  const boxes: string[] = [];
  for (let i = 0; i < split; i++)
    for (let j = 0; j < split; j++) {
      const s0 = b.s + ((b.n - b.s) * i) / split, s1 = b.s + ((b.n - b.s) * (i + 1)) / split;
      const w0 = b.w + ((b.e - b.w) * j) / split, w1 = b.w + ((b.e - b.w) * (j + 1)) / split;
      boxes.push(`${s0.toFixed(6)},${w0.toFixed(6)},${s1.toFixed(6)},${w1.toFixed(6)}`);
    }
  const buildingQuery = `
  way["building"];
  relation["building"]["type"="multipolygon"];`;
  const query = (bb: string, buildingsToo = wantBuildings) => `[out:json][timeout:180][bbox:${bb}];
(${buildingsToo ? buildingQuery : ''}
  way["railway"~"^(rail|subway|light_rail|monorail|narrow_gauge|tram)$"];
  node["railway"="station"];
  node["public_transport"="station"];
  way["highway"~"^(motorway|trunk|primary|secondary|tertiary|unclassified|residential|pedestrian|living_street)$"];
  way["highway"~"^(service|footway|path|steps|cycleway|track)$"];
  node["railway"~"^(subway_entrance|train_station_entrance)$"];
  node["entrance"];
  node["barrier"~"^(gate|entrance)$"];
  way["amenity"="school"];
  relation["amenity"="school"];
  way["highway"~"^(footway|corridor|steps|path)$"]["level"];
  way["highway"~"^(footway|corridor|steps|path)$"]["tunnel"];
  way["highway"~"^(footway|corridor|steps)$"]["indoor"];
  way["indoor"="corridor"];
  way["natural"="water"];
  relation["natural"="water"];
  way["waterway"~"^(river|canal)$"];
);
out geom qt;`;

  log('FETCH OSM // BUILDINGS + RAIL + PASSAGES');
  const gsiPromise = loadGsiRoads(frame, radius, log).catch((e) => { log(`GSI ROADS UNAVAILABLE (${(e as Error).message})`); return [] as Polyline[]; });
  const demPromise = loadDEM(frame, radius, log).catch((e) => {
    log(`DEM UNAVAILABLE (${(e as Error).message}) → FLAT`);
    return DEM.flat(frame, radius);
  });
  // PLATEAU は標高データが揃ってから（高さ基準の補正に使う）、OSM と並行して取得
  const plateauPromise: Promise<PlateauMesh | null> = usePlateau && covered
    ? demPromise.then((dem) => loadPlateau(frame, radius, dem, log, LOD2_RADIUS)).catch((e) => { log(`PLATEAU FAILED (${(e as Error).message}) → OSM BUILDINGS`); return null; })
    : Promise.resolve(null);
  const fetchOsm = async () => {
    const seen = new Set<string>();
    const out: OsmEl[] = [];
    for (const bb of boxes)
      for (const el of await overpass(query(bb), log)) {
        const id = el.type + el.id;
        if (!seen.has(id)) { seen.add(id); out.push(el); }
      }
    return out;
  };
  // OSM（道路・地下通路など）は混雑で遅れやすい。PLATEAU の建物が揃っていれば、
  // 一定時間待っても来ないときは OSM なしで先に進む（鉄道は国土数値情報で補う）
  const osmPromise = fetchOsm();
  osmPromise.catch(() => {});
  let els: OsmEl[] = [];
  let osmOk = true;
  const giveUp = plateauPromise.then((pl) => (pl ? new Promise<'timeout'>((r) => setTimeout(() => r('timeout'), OSM_GRACE_MS)) : new Promise<never>(() => {})));
  try {
    const r = await Promise.race([osmPromise, giveUp]);
    if (r === 'timeout') { osmOk = false; log(`OSM TIMEOUT // CONTINUE WITHOUT ROADS (${OSM_GRACE_MS / 1000}s)`); }
    else els = r;
  } catch (e) {
    if (!(await plateauPromise)) throw e;
    osmOk = false;
    log(`OSM UNAVAILABLE // CONTINUE WITH PLATEAU ONLY`);
  }
  log(`OSM ELEMENTS: ${els.length}`);

  const buildings: Building[] = [];
  const rails: Polyline[] = [];
  const underground: Polyline[] = [];
  const roads: Polyline[] = [];
  const water: Polyline[] = [];
  const stations: Station[] = [];
  const entrances: Entrance[] = [];
  const schoolAreas: SchoolArea[] = [];
  const seenStation = new Set<string>();

  const proj = (g: { lat: number; lon: number }[]): XZ[] => g.map((p) => frame.project(p.lat, p.lon));

  for (const el of els) {
    const t = el.tags || {};
    if (el.type === 'node') {
      if (el.lat == null || el.lon == null) continue;
      // 駅の出入口・門・入口
      const isExit = /^(subway_entrance|train_station_entrance)$/.test(t.railway || '') || t.entrance === 'exit' || t.public_transport === 'entrance';
      if (isExit || t.barrier || (t.entrance && t.railway !== 'station')) {
        const [x, z] = frame.project(el.lat, el.lon);
        const nm = t.name || t.ref || t['name:ja'] || '';
        const kind: Entrance['kind'] = isExit ? 'exit' : t.barrier ? 'gate' : 'door';
        entrances.push({ x, z, kind, name: nm || undefined, main: t.entrance === 'main' || /正門|表門/.test(nm) || undefined });
        continue;
      }
      const name = t.name || t['name:en'] || '';
      if (!name || seenStation.has(name)) continue;
      seenStation.add(name);
      const [x, z] = frame.project(el.lat, el.lon);
      stations.push({ x, z, name });
      continue;
    }
    if (t.amenity === 'school') {
      const rings = el.geometry ? [el.geometry] : (el.members || []).filter((m) => m.role === 'outer' && m.geometry).map((m) => m.geometry!);
      for (const r of rings) if (r.length >= 4) schoolAreas.push({ ring: proj(r), name: t.name || '' });
      if (!t.building || !wantBuildings) continue;
    }
    if (t.building || t['building:part']) {
      const rings: { lat: number; lon: number }[][] = [];
      if (el.type === 'way' && el.geometry) rings.push(el.geometry);
      else if (el.type === 'relation' && el.members)
        for (const m of el.members) if (m.role === 'outer' && m.geometry) rings.push(m.geometry);
      const lv = parseLevel(t.level) ?? 0;
      if (t.location === 'underground' || lv < 0) continue;
      const h = buildingHeight(t, el.id);
      const mh = parseFloat(t.min_height || '') || 0;
      for (const r of rings) if (r.length >= 4) buildings.push({ ring: proj(r), height: h, minHeight: mh, id: el.id });
      continue;
    }
    if (!el.geometry && !el.members) continue;
    const geoms: { lat: number; lon: number }[][] = el.geometry
      ? [el.geometry]
      : (el.members || []).filter((m) => m.geometry).map((m) => m.geometry!);

    const level = parseLevel(t.level);
    const layer = parseLevel(t.layer);
    const isTunnel = t.tunnel === 'yes' || t.tunnel === 'building_passage' || t.location === 'underground';
    const isUnder = (level != null && level < 0) || (layer != null && layer < 0 && isTunnel) || (isTunnel && t.railway === 'subway') || (t.railway === 'subway' && !t.bridge);

    if (t.railway) {
      for (const g of geoms) {
        const pl: Polyline = { pts: proj(g), kind: t.railway, depth: 0, name: t.name };
        if (isUnder || isTunnel) {
          pl.depth = t.railway === 'subway' ? 24 + Math.abs(layer ?? 1) * 6 : 14;
          underground.push(pl);
        } else {
          pl.depth = t.bridge === 'yes' || t.bridge === 'viaduct' || (layer != null && layer > 0) ? -8 : 0; // 高架は負の深さ＝地上より上
          rails.push(pl);
        }
      }
      continue;
    }
    if (t.highway || t.indoor) {
      const passage = t.highway === 'footway' || t.highway === 'corridor' || t.highway === 'steps' || t.highway === 'path' || t.indoor === 'corridor';
      if (passage) {
        if (isUnder || (isTunnel && passage)) {
          const d = level != null && level < 0 ? Math.abs(level) * 6 : 8;
          for (const g of geoms) underground.push({ pts: proj(g), kind: 'passage', depth: d });
        } else if (!t.indoor && t.highway !== 'corridor' && t.access !== 'private' && t.access !== 'no') {
          // 地上の歩道・小道・階段（通学路の計算に使う）
          for (const g of geoms) roads.push({ pts: proj(g), kind: t.highway === 'steps' ? 'steps' : 'footway', depth: 0 });
        }
        continue;
      }
      if (t.access === 'private' || t.access === 'no') continue;
      if (isTunnel) continue;
      for (const g of geoms) roads.push({ pts: proj(g), kind: t.highway || 'road', depth: 0 });
      continue;
    }
    if (t.natural === 'water' || t.waterway) {
      for (const g of geoms) water.push({ pts: proj(g), kind: t.waterway || 'water', depth: 0, name: t.name });
    }
  }

  log(`BLDG ${buildings.length} / RAIL ${rails.length} / SUB ${underground.length} / STN ${stations.length}`);
  const dem = await demPromise;
  const plateau = await plateauPromise;
  // 地下街（あるエリアだけ）。高さ基準は建物で求めた補正値を共有
  const mall = usePlateau
    ? await loadUnderground(frame, radius, plateau?.shift ?? 36.5 + dem.min, log).catch((e) => { log(`UNDERGROUND MALL FAILED (${(e as Error).message})`); return null; })
    : null;
  // PLATEAU が取れなかったときだけ、OSM の建物を取りにいく
  if (!plateau && !wantBuildings && osmOk) {
    log('PLATEAU MISSING // FETCH OSM BUILDINGS');
    for (const bb of boxes)
      for (const el of await overpass(`[out:json][timeout:180][bbox:${bb}];(${buildingQuery});out geom qt;`, log)) {
        const t = el.tags || {};
        const rings: { lat: number; lon: number }[][] = [];
        if (el.type === 'way' && el.geometry) rings.push(el.geometry);
        else if (el.type === 'relation' && el.members) for (const m of el.members) if (m.role === 'outer' && m.geometry) rings.push(m.geometry);
        if (t.location === 'underground' || (parseLevel(t.level) ?? 0) < 0) continue;
        const h = buildingHeight(t, el.id);
        const mh = parseFloat(t.min_height || '') || 0;
        for (const r of rings) if (r.length >= 4) buildings.push({ ring: proj(r), height: h, minHeight: mh, id: el.id });
      }
  }
  log(`ENTRANCES ${entrances.filter((e) => e.kind === 'exit').length} EXITS / ${entrances.filter((e) => e.kind === 'gate').length} GATES // SCHOOL GROUNDS ${schoolAreas.length}`);
  // 車道は国土地理院の道路中心線を使い、OSM からは歩道・路地・構内の道など国土地理院に無いものだけ足す
  const gsi = await gsiPromise;
  const merged = gsi.length ? [...gsi, ...roads.filter((r) => /^(footway|steps|path|pedestrian|service|track|cycleway|living_street)$/.test(r.kind))] : roads;
  return { center, radius, frame, buildings, rails, underground, roads: merged, water, stations, entrances, schoolAreas, dem, plateau, mall, osm: osmOk, gsiRoads: gsi.length > 0 };
}

// ---------- 国土地理院 標高タイル ----------

export class DEM {
  constructor(
    public readonly frame: LocalFrame,
    public readonly radius: number,
    public readonly n: number,
    public readonly data: Float32Array,
    public readonly min: number,
    public readonly max: number,
  ) {}
  static flat(frame: LocalFrame, radius: number) {
    return new DEM(frame, radius, 2, new Float32Array(4), 0, 0);
  }
  /** ローカル (x, z) の標高（エリア内の最低点を 0 とした相対値, m） */
  at(x: number, z: number): number {
    const n = this.n;
    const u = Math.min(Math.max((x + this.radius) / (2 * this.radius), 0), 1) * (n - 1);
    const v = Math.min(Math.max((z + this.radius) / (2 * this.radius), 0), 1) * (n - 1);
    const i = Math.min(Math.floor(u), n - 2);
    const j = Math.min(Math.floor(v), n - 2);
    const fu = u - i;
    const fv = v - j;
    const d = this.data;
    const a = d[j * n + i], b = d[j * n + i + 1], c = d[(j + 1) * n + i], e = d[(j + 1) * n + i + 1];
    return (a * (1 - fu) + b * fu) * (1 - fv) + (c * (1 - fu) + e * fu) * fv - this.min;
  }
  get relief() { return this.max - this.min; }
}

async function loadDEM(frame: LocalFrame, radius: number, log: Progress): Promise<DEM> {
  // 5m メッシュ（z15）を優先し、取れなければ 10m メッシュ（z14）
  try {
    return await loadDEMLayer(frame, radius, log, 15, 'dem5a_png');
  } catch {
    return await loadDEMLayer(frame, radius, log, 14, 'dem_png');
  }
}

async function loadDEMLayer(frame: LocalFrame, radius: number, log: Progress, z: number, layer: string): Promise<DEM> {
  const b = frame.bbox(radius);
  const tx = (lng: number) => ((lng + 180) / 360) * 2 ** z;
  const ty = (lat: number) => ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) * 2 ** z;
  const x0 = Math.floor(tx(b.w)), x1 = Math.floor(tx(b.e));
  const y0 = Math.floor(ty(b.n)), y1 = Math.floor(ty(b.s));
  log(`FETCH GSI DEM z${z} (${(x1 - x0 + 1) * (y1 - y0 + 1)} tiles)`);

  const tiles = new Map<string, Float32Array | null>();
  const jobs: Promise<void>[] = [];
  for (let x = x0; x <= x1; x++)
    for (let y = y0; y <= y1; y++)
      jobs.push(
        fetchDemTile(z, x, y, layer)
          .then((d) => void tiles.set(`${x}/${y}`, d))
          .catch(() => void tiles.set(`${x}/${y}`, null)),
      );
  await Promise.all(jobs);

  const N = 129;
  const out = new Float32Array(N * N);
  let min = Infinity, max = -Infinity, ok = 0;
  for (let j = 0; j < N; j++)
    for (let i = 0; i < N; i++) {
      const lx = -radius + (2 * radius * i) / (N - 1);
      const lz = -radius + (2 * radius * j) / (N - 1);
      const ll = frame.unproject(lx, lz);
      const fx = tx(ll.lng), fy = ty(ll.lat);
      const t = tiles.get(`${Math.floor(fx)}/${Math.floor(fy)}`);
      let h = NaN;
      if (t) {
        const px = Math.min(255, Math.floor((fx % 1) * 256));
        const py = Math.min(255, Math.floor((fy % 1) * 256));
        h = t[py * 256 + px];
      }
      out[j * N + i] = h;
      if (Number.isFinite(h)) { ok++; min = Math.min(min, h); max = Math.max(max, h); }
    }
  if (ok < out.length * 0.3) throw new Error('no elevation');
  // 欠測（水面など）は最小値で埋める
  for (let k = 0; k < out.length; k++) if (!Number.isFinite(out[k])) out[k] = min;
  log(`DEM ELEV ${min.toFixed(1)}m – ${max.toFixed(1)}m`);
  return new DEM(frame, radius, N, out, min, max);
}

// ---------- 国土地理院 道路中心線（ベクトルタイル）----------
// 細い道（幅3m未満）や構内の道（庭園路）まで入っていて、OSM より安定して取れる。通学路の計算の土台にする。
const GSI_ROAD_KIND: Record<string, string> = { 高速自動車国道等: 'motorway', 国道: 'primary', 都道府県道: 'secondary' };
export async function loadGsiRoads(frame: LocalFrame, radius: number, log: Progress): Promise<Polyline[]> {
  const z = 16;
  const b = frame.bbox(radius);
  const tx = (lng: number) => Math.floor(((lng + 180) / 360) * 2 ** z);
  const ty = (lat: number) => { const r = (lat * Math.PI) / 180; return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * 2 ** z); };
  const jobs: Promise<Polyline[]>[] = [];
  for (let x = tx(b.w); x <= tx(b.e); x++)
    for (let y = ty(b.n); y <= ty(b.s); y++)
      jobs.push(
        fetch(`https://cyberjapandata.gsi.go.jp/xyz/experimental_rdcl/${z}/${x}/${y}.geojson`)
          .then((r) => (r.ok ? r.json() : r.status === 404 ? { features: [] } : Promise.reject(new Error('rdcl ' + r.status))))
          .then((j: { features: Array<{ properties: Record<string, string | number>; geometry: { type: string; coordinates: number[][] | number[][][] } }> }) => {
            const out: Polyline[] = [];
            for (const f of j.features) {
              const p = f.properties;
              if (p.state === 'トンネル' || p.motorway === 1) continue;
              const kind = GSI_ROAD_KIND[p.rdCtg as string] ?? (p.type === '庭園路' ? 'footway' : p.rnkWidth === '3m未満' ? 'path' : 'residential');
              const lines = f.geometry.type === 'MultiLineString' ? (f.geometry.coordinates as number[][][]) : [f.geometry.coordinates as number[][]];
              for (const l of lines) out.push({ pts: l.map(([lng, lat]) => frame.project(lat, lng)), kind, depth: 0 });
            }
            return out;
          }),
      );
  const all = (await Promise.allSettled(jobs)).flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  log(`GSI ROADS ${all.length} (${jobs.length} TILES)`);
  return all;
}

export async function fetchDemTile(z: number, x: number, y: number, layer: string): Promise<Float32Array> {
  const res = await fetch(`https://cyberjapandata.gsi.go.jp/xyz/${layer}/${z}/${x}/${y}.png`);
  if (!res.ok) throw new Error('dem ' + res.status);
  const bmp = await createImageBitmap(await res.blob());
  const c = new OffscreenCanvas(256, 256);
  const g = c.getContext('2d', { willReadFrequently: true })!;
  g.drawImage(bmp, 0, 0);
  const px = g.getImageData(0, 0, 256, 256).data;
  const out = new Float32Array(256 * 256);
  for (let k = 0; k < out.length; k++) {
    const r = px[k * 4], gg = px[k * 4 + 1], bl = px[k * 4 + 2];
    const v = r * 65536 + gg * 256 + bl;
    // 国土地理院 PNG 標高タイル仕様：2^23 は無効値、2^23 超は負値
    out[k] = v === 8388608 ? NaN : (v < 8388608 ? v : v - 16777216) * 0.01;
  }
  return out;
}

/** 道路網の卓越方位（0〜90°, ラジアン）を求める。銀座のような格子街路に沿ってドリーするため */
export function dominantBearing(roads: Polyline[]): number {
  const bins = new Float32Array(18);
  for (const r of roads)
    for (let i = 1; i < r.pts.length; i++) {
      const dx = r.pts[i][0] - r.pts[i - 1][0], dz = r.pts[i][1] - r.pts[i - 1][1];
      const len = Math.hypot(dx, dz);
      let a = Math.atan2(dz, dx);
      a = ((a % (Math.PI / 2)) + Math.PI / 2) % (Math.PI / 2);
      bins[Math.min(17, Math.floor((a / (Math.PI / 2)) * 18))] += len;
    }
  let best = 0;
  for (let i = 1; i < 18; i++) if (bins[i] > bins[best]) best = i;
  return ((best + 0.5) / 18) * (Math.PI / 2);
}
