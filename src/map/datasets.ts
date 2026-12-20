// TOKYO SCHOOL MAP の広域データ（すべて public/static に同梱した東京周辺の公開データ）
//  - 等高線：国土地理院 標高タイル（scripts/build-contours.py）
//  - 駅別乗降客数：国土数値情報 S12（scripts/build-ridership.py）
//  - 中学校：国土数値情報 P29（TOKYO SCHOOL ROUTE と共有）
//  - 人口：e-Stat 500m メッシュ（共有）
//  - 鉄道：国土数値情報 N02（共有）
import { loadN02 } from '../rail';
import { loadSchools, type School } from '../schools';
import { meshSW } from '../popmesh';

const url = (p: string) => new URL(p, document.baseURI);
const json = <T>(p: string): Promise<T | null> => fetch(url(p)).then((r) => (r.ok ? r.json() : null)).catch(() => null);

export interface Contours { origin: { lat: number; lng: number }; unit: number; levels: { h: number; major: number; n: number }[]; segments: number; seg: Int16Array }
export interface Rider { n: string; v: number; ops: number; c: [number, number] }
export interface PopRow { lat: number; lng: number; pop: number; old: number; code: number }

export interface Structures { unit: number; count: number; p: number[] } // [lng, lat, 面積 m²] × count（経緯度は unit 単位の整数）
export interface WalkNet { unit: number; source: string; links: { c: number[]; s: number; w: number; f: number; r: number }[] }

export interface Wide {
  structures: Structures | null;
  walknet: WalkNet | null;
  contours: Contours | null;
  riders: Rider[];
  riderYear: number;
  schools: School[];
  pop: PopRow[];
  n02: Awaited<ReturnType<typeof loadN02>>;
}

let wide: Promise<Wide> | null = null;
export function loadWide(log: (m: string) => void): Promise<Wide> {
  wide ??= (async () => {
    const [c, r, schools, p, n02, structures, walknet] = await Promise.all([
      json<{ origin: Contours['origin']; unit: number; levels: Contours['levels']; segments: number; data: string }>('./static/contours-kanto.json'),
      json<{ year: number; stations: Rider[] }>('./static/ridership-s12-tokyo.json'),
      loadSchools(),
      json<{ rows: [number, number, number][] }>('./static/pop-mesh500-tokyo.json'),
      loadN02(),
      json<Structures>('./static/structures-journey.json'),
      json<WalkNet>('./static/walknet-daimon.json'),
    ]);
    let contours: Contours | null = null;
    if (c) {
      const bin = Uint8Array.from(atob(c.data), (ch) => ch.charCodeAt(0));
      contours = { origin: c.origin, unit: c.unit, levels: c.levels, segments: c.segments, seg: new Int16Array(bin.buffer) };
      log(`GSI DEM CONTOURS // ${c.segments.toLocaleString('en-US')} SEG`);
    }
    const pop: PopRow[] = (p?.rows ?? []).map(([code, pop, old]) => {
      const sw = meshSW(code);
      return { lat: sw.lat + 7.5 / 3600, lng: sw.lng + 11.25 / 3600, pop, old, code };
    });
    log(`E-STAT 500M MESH // ${pop.length} CELLS`);
    log(`S12 RIDERSHIP // ${r?.stations.length ?? 0} STATIONS`);
    log(`P29 SCHOOLS // ${schools.length}`);
    log(`GSI BUILDINGS // ${structures?.count ?? 0}`);
    return { structures, walknet, contours, riders: r?.stations ?? [], riderYear: r?.year ?? 0, schools, pop, n02 };
  })();
  return wide;
}

// 区市町村名（住所の先頭）。23 区は英字の表記も持つ
export const WARDS_EN: Record<string, string> = {
  千代田区: 'CHIYODA', 中央区: 'CHUO', 港区: 'MINATO', 新宿区: 'SHINJUKU', 文京区: 'BUNKYO', 台東区: 'TAITO', 墨田区: 'SUMIDA', 江東区: 'KOTO',
  品川区: 'SHINAGAWA', 目黒区: 'MEGURO', 大田区: 'OTA', 世田谷区: 'SETAGAYA', 渋谷区: 'SHIBUYA', 中野区: 'NAKANO', 杉並区: 'SUGINAMI',
  豊島区: 'TOSHIMA', 北区: 'KITA', 荒川区: 'ARAKAWA', 板橋区: 'ITABASHI', 練馬区: 'NERIMA', 足立区: 'ADACHI', 葛飾区: 'KATSUSHIKA', 江戸川区: 'EDOGAWA',
};
export function wardOf(address: string): string {
  const w = address.match(/^(.{1,3}?区)/);
  if (w && WARDS_EN[w[1]]) return w[1];
  const c = address.match(/^(.+?市)/) ?? address.match(/^(.+?郡.+?[町村])/) ?? address.match(/^(.+?[町村])/);
  return c ? c[1] : '';
}
export const wardEn = (w: string) => WARDS_EN[w] ?? w;
