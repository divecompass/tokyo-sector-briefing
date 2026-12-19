// Project PLATEAU（国土交通省）の建築物モデル 3D Tiles を読み込み、
// 既存の発光シェーダーで描ける頂点配列（ローカル座標）に変換する。
//
// 配信: PLATEAU 配信サービス（データカタログ API で区市町村ごとの tileset.json を取得）
// 形式: 3D Tiles 1.0 / b3dm / glTF 2.0（KHR_draco_mesh_compression, CESIUM_RTC）, refine=REPLACE
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import type { LocalFrame } from './geo';
import type { DEM, Progress } from './data';
import INDEX from './plateau-index.json';

interface IndexEntry { code: string; city: string; lod1: string; lod2?: string; year: number; region: number[]; ubld?: string; ubldRegion?: number[] }
const index = INDEX as IndexEntry[];

/** 建物メッシュ（ローカル座標, Y-up, エリア最低地盤 = 0） */
export interface PlateauMesh {
  pos: Float32Array; // xyz
  nrm: Int8Array; // xyz * 127
  rel: Uint8Array; // 0..255（0=建物の底, 255=屋上）
  h: Uint16Array; // 建物高さ * 10
  idx: Uint32Array;
  edges: Float32Array; // 輪郭線 xyz ペア
  eRel: Uint8Array;
  eH: Uint16Array;
  heights: number[]; // 建物ごとの高さ
  tallest: [number, number, number];
  count: number;
  cities: string[];
  lod: number;
  year: number;
  shift?: number; // 楕円体高 → ローカル高さの差
  lod2Count?: number;
  type?: Uint8Array; // 地下街：面の種類（0=床 1=壁 2=天井 3=その他）
  levels?: number[]; // 地下街：床の高さ（ローカル, 上から順）
}

const DEG = Math.PI / 180;

// ---------- 座標変換（WGS84 / JGD2011 楕円体） ----------
const A = 6378137, F = 1 / 298.257222101, E2 = F * (2 - F);
function ecef(latDeg: number, lngDeg: number, h: number): [number, number, number] {
  const la = latDeg * DEG, lo = lngDeg * DEG;
  const N = A / Math.sqrt(1 - E2 * Math.sin(la) ** 2);
  return [(N + h) * Math.cos(la) * Math.cos(lo), (N + h) * Math.cos(la) * Math.sin(lo), (N * (1 - E2) + h) * Math.sin(la)];
}

class Enu {
  o: [number, number, number];
  r: number[]; // 3x3 ECEF→ENU
  constructor(lat: number, lng: number) {
    this.o = ecef(lat, lng, 0);
    const la = lat * DEG, lo = lng * DEG;
    const sl = Math.sin(la), cl = Math.cos(la), so = Math.sin(lo), co = Math.cos(lo);
    this.r = [-so, co, 0, -sl * co, -sl * so, cl, cl * co, cl * so, sl];
  }
  /** ECEF 差分ベクトル → three 座標 (x=東, y=上, z=南) */
  vec(dx: number, dy: number, dz: number, out: number[] | Float32Array, o: number) {
    const r = this.r;
    const e = r[0] * dx + r[1] * dy + r[2] * dz;
    const n = r[3] * dx + r[4] * dy + r[5] * dz;
    const u = r[6] * dx + r[7] * dy + r[8] * dz;
    out[o] = e; out[o + 1] = u; out[o + 2] = -n;
  }
}

// ---------- 3D Tiles の走査 ----------
interface TileNode { boundingVolume: { region?: number[] }; content?: { uri?: string; url?: string }; children?: TileNode[] }

function regionHits(r: number[] | undefined, b: BBox) {
  if (!r) return true;
  const w = r[0] / DEG, s = r[1] / DEG, e = r[2] / DEG, n = r[3] / DEG;
  return !(e < b.w || w > b.e || n < b.s || s > b.n);
}

function collectLeaves(node: TileNode, b: BBox, base: string, out: string[]) {
  if (!regionHits(node.boundingVolume.region, b)) return;
  const kids = node.children ?? [];
  if (kids.length) for (const k of kids) collectLeaves(k, b, base, out);
  else {
    const uri = node.content?.uri ?? node.content?.url;
    if (uri) out.push(new URL(uri, base).toString());
  }
}

let loader: GLTFLoader | null = null;
function gltfLoader() {
  if (loader) return loader;
  const draco = new DRACOLoader();
  draco.setDecoderPath(new URL('./draco/', document.baseURI).toString());
  loader = new GLTFLoader();
  loader.setDRACOLoader(draco);
  return loader;
}

interface RawTile { pos: Float32Array; nrm: Float32Array; batch: Float32Array; idx: ArrayLike<number> | null; rtc: [number, number, number]; types?: string[] }

async function fetchB3dm(url: string): Promise<RawTile[]> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`PLATEAU ${res.status}`);
  const buf = await res.arrayBuffer();
  const dv = new DataView(buf);
  const magic = String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3));
  let glbStart = 0;
  let rtc: [number, number, number] = [0, 0, 0];
  let types: string[] | undefined;
  if (magic === 'b3dm') {
    const ftJ = dv.getUint32(12, true), ftB = dv.getUint32(16, true), btJ = dv.getUint32(20, true), btB = dv.getUint32(24, true);
    const ft = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 28, ftJ)) || '{}');
    if (Array.isArray(ft.RTC_CENTER)) rtc = ft.RTC_CENTER;
    if (btJ) {
      try {
        const bt = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 28 + ftJ + ftB, btJ)));
        if (Array.isArray(bt.feature_type)) types = bt.feature_type;
      } catch { /* バッチテーブルが読めなくても形状は使える */ }
    }
    glbStart = 28 + ftJ + ftB + btJ + btB;
  }
  const glb = buf.slice(glbStart);
  // glTF JSON から CESIUM_RTC を読む（GLTFLoader は無視するため）
  const g = new DataView(glb);
  const jl = g.getUint32(12, true);
  const gj = JSON.parse(new TextDecoder().decode(new Uint8Array(glb, 20, jl)));
  if (gj.extensions?.CESIUM_RTC?.center) rtc = gj.extensions.CESIUM_RTC.center;
  const gltf = await gltfLoader().parseAsync(glb, '');
  const out: RawTile[] = [];
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh) return;
    const geo = m.geometry.clone();
    geo.applyMatrix4(m.matrixWorld); // ノード変換（通常は単位行列）
    const p = geo.getAttribute('position');
    if (!p) return;
    if (!geo.getAttribute('normal')) geo.computeVertexNormals();
    const bat = geo.getAttribute('_batchid') ?? geo.getAttribute('_feature_id_0');
    out.push({
      pos: Float32Array.from(p.array as ArrayLike<number>),
      nrm: Float32Array.from(geo.getAttribute('normal').array as ArrayLike<number>),
      batch: bat ? batchIds(bat, p.count) : new Float32Array(p.count),
      idx: geo.index ? geo.index.array : null,
      rtc,
      types,
    });
  });
  return out;
}

/** Draco 復号後の _BATCHID は、1頂点あたり複数バイトの配列で返ることがあるため頂点数に合わせて読む */
function batchIds(attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, count: number): Float32Array {
  const a = attr.array as ArrayLike<number>;
  const out = new Float32Array(count);
  if (a.length === count) { for (let i = 0; i < count; i++) out[i] = a[i]; return out; }
  const stride = Math.round(a.length / count);
  if (a instanceof Uint8Array && stride === 4) {
    const u32 = new Uint32Array(a.buffer.slice(a.byteOffset, a.byteOffset + count * 4));
    const f32 = new Float32Array(u32.buffer);
    // 整数か浮動小数かを判定して読む
    const asFloat = Array.from(f32.slice(0, Math.min(count, 50))).every((v) => Number.isInteger(v) && v >= 0 && v < 1e6) && f32.some((v) => v !== 0);
    for (let i = 0; i < count; i++) out[i] = asFloat ? f32[i] : u32[i];
    return out;
  }
  for (let i = 0; i < count; i++) out[i] = a[i * stride];
  return out;
}

async function pool<T, R>(items: T[], n: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}

/** 区市町村の索引が古くなった（404 等）ときは、データカタログ API から最新 URL を引き直す */
async function refreshUrl(code: string, type: 'bldg' | 'ubld', lod: string): Promise<string | null> {
  const res = await fetch('https://api.plateauview.mlit.go.jp/datacatalog/plateau-datasets');
  if (!res.ok) return null;
  const j = await res.json();
  const hit = (j.datasets as Array<Record<string, unknown>>)
    .filter((x) => x.city_code === code && x.type_en === type && x.lod === lod && x.format === '3D Tiles' && (type === 'ubld' || lod === '1' || x.texture === false))
    .sort((a, b) => Number(b.year) - Number(a.year))[0];
  return (hit?.url as string) ?? null;
}

async function fetchTileset(url: string, code: string, type: 'bldg' | 'ubld', lod: string, log: Progress): Promise<{ url: string; root: TileNode } | null> {
  let res = await fetch(url).catch(() => null);
  if (!res || !res.ok) {
    log(`PLATEAU: REFRESH CATALOG (${code})`);
    const fresh = await refreshUrl(code, type, lod).catch(() => null);
    if (!fresh) return null;
    url = fresh;
    res = await fetch(url).catch(() => null);
    if (!res || !res.ok) return null;
  }
  const ts = await res.json();
  return { url, root: ts.root as TileNode };
}

export function plateauCovers(lat: number, lng: number) {
  return index.some((e) => lng >= e.region[0] && lng <= e.region[2] && lat >= e.region[1] && lat <= e.region[3]);
}

type BBox = { s: number; n: number; w: number; e: number };
const hits = (r: number[], b: BBox) => !(r[2] < b.w || r[0] > b.e || r[3] < b.s || r[1] > b.n);

interface Leaf { url: string; city: string; lod: number }
interface Feat { minY: number; maxY: number; sx: number; sz: number; n: number; lod: number; city: string; type: number }
interface Part { p: Float32Array; n: Float32Array; fid: Int32Array; idx: ArrayLike<number> | null }

/** 地下街（ubld LOD4）の面の種類：0=床 1=壁 2=天井 3=その他 */
function surfaceType(t: string | undefined) {
  if (!t) return 3;
  if (/Floor/i.test(t)) return 0;
  if (/Wall|Closure/i.test(t)) return 1;
  if (/Roof|Ceiling/i.test(t)) return 2;
  return 3;
}

/** タイル群を取得してローカル座標に変換し、建物（batch）単位の情報を集める */
async function decodeLeaves(leaves: Leaf[], frame: LocalFrame, log: Progress, label: string) {
  const enu = new Enu(frame.origin.lat, frame.origin.lng);
  const ox = enu.o[0], oy = enu.o[1], oz = enu.o[2];
  let done = 0;
  const tiles = await pool(leaves, 6, async (l) => {
    const r = await fetchB3dm(l.url).catch((e) => { log(`PLATEAU TILE ERROR ${(e as Error).message}`); return [] as RawTile[]; });
    if (++done % 10 === 0 || done === leaves.length) log(`${label} DECODE ${done}/${leaves.length}`);
    return { leaf: l, meshes: r };
  });
  const parts: Part[] = [];
  const feats: Feat[] = [];
  const tmp = [0, 0, 0];
  for (const { leaf, meshes } of tiles)
    for (const t of meshes) {
      const count = t.pos.length / 3;
      const p = new Float32Array(count * 3), n = new Float32Array(count * 3), fid = new Int32Array(count);
      const local = new Map<number, number>();
      for (let i = 0; i < count; i++) {
        // glTF(Y-up) → 3D Tiles(Z-up): (x, y, z) → (x, -z, y)
        const gx = t.pos[i * 3], gy = t.pos[i * 3 + 1], gz = t.pos[i * 3 + 2];
        enu.vec(gx + t.rtc[0] - ox, -gz + t.rtc[1] - oy, gy + t.rtc[2] - oz, tmp, 0);
        p[i * 3] = tmp[0]; p[i * 3 + 1] = tmp[1]; p[i * 3 + 2] = tmp[2];
        enu.vec(t.nrm[i * 3], -t.nrm[i * 3 + 2], t.nrm[i * 3 + 1], n, i * 3);
        const bid = t.batch[i];
        let f = local.get(bid);
        if (f === undefined) {
          f = feats.length;
          local.set(bid, f);
          feats.push({ minY: Infinity, maxY: -Infinity, sx: 0, sz: 0, n: 0, lod: leaf.lod, city: leaf.city, type: surfaceType(t.types?.[bid]) });
        }
        fid[i] = f;
        const ft = feats[f];
        if (tmp[1] < ft.minY) ft.minY = tmp[1];
        if (tmp[1] > ft.maxY) ft.maxY = tmp[1];
        ft.sx += tmp[0]; ft.sz += tmp[2]; ft.n++;
      }
      parts.push({ p, n, fid, idx: t.idx });
    }
  return { parts, feats };
}

/** 選んだ建物（keep）だけを 1 つの頂点配列にまとめる */
function assemble(parts: Part[], feats: Feat[], keep: (f: Feat) => boolean, shift: number, perBuilding: boolean) {
  let vCount = 0, iCount = 0;
  for (const pt of parts) {
    const c = pt.p.length / 3;
    const tri = pt.idx ?? Array.from({ length: c }, (_, i) => i);
    for (let k = 0; k < tri.length; k += 3) if (keep(feats[pt.fid[tri[k]]])) iCount += 3;
    vCount += c;
  }
  const pos = new Float32Array(vCount * 3), nrm = new Int8Array(vCount * 3), rel = new Uint8Array(vCount), hh = new Uint16Array(vCount), type = new Uint8Array(vCount);
  const idx = new Uint32Array(iCount);
  let vo = 0, io = 0;
  for (const pt of parts) {
    const c = pt.p.length / 3;
    for (let i = 0; i < c; i++) {
      const f = feats[pt.fid[i]];
      const h = Math.max(0.5, f.maxY - f.minY);
      const y = pt.p[i * 3 + 1];
      pos[(vo + i) * 3] = pt.p[i * 3];
      pos[(vo + i) * 3 + 1] = y - shift;
      pos[(vo + i) * 3 + 2] = pt.p[i * 3 + 2];
      nrm[(vo + i) * 3] = Math.round(pt.n[i * 3] * 127);
      nrm[(vo + i) * 3 + 1] = Math.round(pt.n[i * 3 + 1] * 127);
      nrm[(vo + i) * 3 + 2] = Math.round(pt.n[i * 3 + 2] * 127);
      rel[vo + i] = perBuilding ? Math.round(((y - f.minY) / h) * 255) : 255;
      hh[vo + i] = Math.min(65535, Math.round(h * 10));
      type[vo + i] = f.type;
    }
    const tri = pt.idx ?? Array.from({ length: c }, (_, i) => i);
    for (let k = 0; k < tri.length; k += 3)
      if (keep(feats[pt.fid[tri[k]]])) { idx[io++] = tri[k] + vo; idx[io++] = tri[k + 1] + vo; idx[io++] = tri[k + 2] + vo; }
    vo += c;
  }
  // 使われない頂点を詰めて軽くする
  const remap = new Int32Array(vCount).fill(-1);
  let nv = 0;
  for (let k = 0; k < idx.length; k++) { const v = idx[k]; if (remap[v] < 0) remap[v] = nv++; idx[k] = remap[v]; }
  const P = new Float32Array(nv * 3), N = new Int8Array(nv * 3), Rl = new Uint8Array(nv), H = new Uint16Array(nv), T = new Uint8Array(nv);
  for (let v = 0; v < vCount; v++) {
    const r = remap[v];
    if (r < 0) continue;
    P[r * 3] = pos[v * 3]; P[r * 3 + 1] = pos[v * 3 + 1]; P[r * 3 + 2] = pos[v * 3 + 2];
    N[r * 3] = nrm[v * 3]; N[r * 3 + 1] = nrm[v * 3 + 1]; N[r * 3 + 2] = nrm[v * 3 + 2];
    Rl[r] = rel[v]; H[r] = hh[v]; T[r] = type[v];
  }
  return { pos: P, nrm: N, rel: Rl, h: H, type: T, idx };
}

/**
 * 建築物モデルを読み込む。中心から innerRadius 以内は LOD2（屋根形状あり）、その外は LOD1。
 * LOD2 が無い区市町村は全域 LOD1。
 */
export async function loadPlateau(frame: LocalFrame, radius: number, dem: DEM, log: Progress, innerRadius = 0): Promise<PlateauMesh | null> {
  const b = frame.bbox(radius);
  const bi = frame.bbox(innerRadius);
  const cands = index.filter((e) => hits(e.region, b));
  if (!cands.length) { log('PLATEAU: NO COVERAGE'); return null; }
  log(`PLATEAU // ${cands.map((c) => c.city).join(' + ')}${innerRadius ? ` // LOD2 R<${innerRadius}m` : ''}`);

  const leaves: Leaf[] = [];
  const lod2Cities = new Set<string>();
  const usedCities = new Set<string>();
  let year = 0;
  for (const c of cands) {
    if (innerRadius > 0 && c.lod2 && hits(c.region, bi)) {
      const ts = await fetchTileset(c.lod2, c.code, 'bldg', '2', log);
      if (ts) {
        const out: string[] = [];
        collectLeaves(ts.root, bi, ts.url, out);
        if (out.length) { lod2Cities.add(c.code); out.forEach((u) => leaves.push({ url: u, city: c.code, lod: 2 })); }
      }
    }
    const ts = await fetchTileset(c.lod1, c.code, 'bldg', '1', log);
    if (!ts) continue;
    const out: string[] = [];
    collectLeaves(ts.root, b, ts.url, out);
    out.forEach((u) => leaves.push({ url: u, city: c.code, lod: 1 }));
    if (out.length) { usedCities.add(c.city); year = Math.max(year, c.year); }
  }
  if (!leaves.length) { log('PLATEAU: NO TILES IN AREA'); return null; }
  log(`PLATEAU TILES: LOD1 ${leaves.filter((l) => l.lod === 1).length} / LOD2 ${leaves.filter((l) => l.lod === 2).length}`);

  const { parts, feats } = await decodeLeaves(leaves, frame, log, 'PLATEAU');
  const cx = (f: Feat) => f.sx / f.n, cz = (f: Feat) => f.sz / f.n;
  const inBox = (f: Feat, r: number) => Math.abs(cx(f)) <= r && Math.abs(cz(f)) <= r;
  // LOD2 を読めた区では、内側の LOD1 を捨てて LOD2 に置き換える
  const keep = (f: Feat) =>
    f.n > 0 && (f.lod === 2 ? inBox(f, innerRadius) : inBox(f, radius) && !(lod2Cities.has(f.city) && inBox(f, innerRadius)));

  // 高さ基準の補正：建物の底面と国土地理院 DEM を突き合わせる（楕円体高→標高の差 ≒ ジオイド高）
  const diffs: number[] = [];
  for (const f of feats) if (keep(f) && f.lod === 1) diffs.push(f.minY - (dem.at(cx(f), cz(f)) + dem.min));
  diffs.sort((a, c) => a - c);
  const geoid = diffs.length ? diffs[Math.floor(diffs.length / 2)] : 36.5;
  const shift = geoid + dem.min;
  log(`PLATEAU HEIGHT DATUM OFFSET ${geoid.toFixed(2)}m`);

  const m = assemble(parts, feats, keep, shift, true);
  const heights: number[] = [];
  let tallest: [number, number, number] = [0, 0, 0], tallH = 0, n2 = 0;
  for (const f of feats) {
    if (!keep(f)) continue;
    const h = f.maxY - f.minY;
    heights.push(h);
    if (f.lod === 2) n2++;
    if (h > tallH) { tallH = h; tallest = [cx(f), f.maxY - shift, cz(f)]; }
  }
  const e = featureEdges(m.pos, m.idx, m.rel, m.h);
  log(`PLATEAU READY // ${heights.length} BUILDINGS (LOD2 ${n2}) ${[...usedCities].join(', ')}`);
  return {
    pos: m.pos, nrm: m.nrm, rel: m.rel, h: m.h, idx: m.idx, edges: e.pos, eRel: e.rel, eH: e.h,
    heights, tallest, count: heights.length, cities: [...usedCities], lod: n2 ? 2 : 1, year, shift, lod2Count: n2,
  };
}

/** PLATEAU 地下街モデル（ubld LOD4）。床・壁・天井の面ごとに種類を持たせる */
export async function loadUnderground(frame: LocalFrame, radius: number, shift: number, log: Progress): Promise<PlateauMesh | null> {
  const b = frame.bbox(radius);
  const seen = new Set<string>();
  const cands = index.filter((e) => e.ubld && e.ubldRegion && hits(e.ubldRegion, b) && !seen.has(e.ubldRegion.join()) && seen.add(e.ubldRegion.join()));
  if (!cands.length) return null;
  log(`PLATEAU UNDERGROUND MALL // ${cands.map((c) => c.city).join(' + ')}`);
  const leaves: Leaf[] = [];
  for (const c of cands) {
    const ts = await fetchTileset(c.ubld!, c.code, 'ubld', '4', log);
    if (!ts) continue;
    const out: string[] = [];
    collectLeaves(ts.root, b, ts.url, out);
    out.forEach((u) => leaves.push({ url: u, city: c.code, lod: 4 }));
  }
  if (!leaves.length) return null;
  const { parts, feats } = await decodeLeaves(leaves, frame, log, 'UNDERGROUND');
  const keep = (f: Feat) => f.n > 0 && Math.abs(f.sx / f.n) <= radius && Math.abs(f.sz / f.n) <= radius;
  const m = assemble(parts, feats, keep, shift, false);
  if (!m.idx.length) return null;
  // 床の高さから階層（B1, B2…）を推定
  const floorYs: number[] = [];
  for (let v = 0; v < m.type.length; v++) if (m.type[v] === 0) floorYs.push(Math.round(m.pos[v * 3 + 1] * 2) / 2);
  const hist = new Map<number, number>();
  for (const y of floorYs) hist.set(y, (hist.get(y) ?? 0) + 1);
  const levels = [...hist.entries()].filter(([, c]) => c > floorYs.length * 0.04).map(([y]) => y).sort((a, c) => c - a);
  const merged: number[] = [];
  for (const y of levels) if (!merged.length || Math.abs(merged[merged.length - 1] - y) > 2.5) merged.push(y);
  const e = featureEdges(m.pos, m.idx, m.rel, m.h);
  let sx = 0, sz = 0;
  for (let v = 0; v < m.pos.length; v += 3) { sx += m.pos[v]; sz += m.pos[v + 2]; }
  const nv = m.pos.length / 3;
  log(`UNDERGROUND READY // ${feats.filter(keep).length} SURFACES, LEVELS ${merged.map((y) => y.toFixed(1)).join(' / ')}`);
  return {
    pos: m.pos, nrm: m.nrm, rel: m.rel, h: m.h, idx: m.idx, edges: e.pos, eRel: e.rel, eH: e.h, type: m.type,
    heights: [], tallest: [sx / nv, 0, sz / nv], count: feats.filter(keep).length, cities: cands.map((c) => c.city), lod: 4, year: cands[0].year,
    shift, levels: merged,
  };
}

/** 隣接面の角度が 30° 以上の辺（＝建物の稜線）だけを取り出す。属性（aRel/aH）も保持 */
function featureEdges(pos: Float32Array, idx: Uint32Array, rel: Uint8Array, hh: Uint16Array) {
  const cos = Math.cos(30 * DEG);
  const key = (i: number) => `${Math.round(pos[i * 3] * 20)},${Math.round(pos[i * 3 + 1] * 20)},${Math.round(pos[i * 3 + 2] * 20)}`;
  const vk: string[] = new Array(pos.length / 3);
  for (let i = 0; i < vk.length; i++) vk[i] = key(i);
  const map = new Map<string, { a: number; b: number; nx: number; ny: number; nz: number; done: boolean }>();
  const out: number[] = [], oRel: number[] = [], oH: number[] = [];
  const push = (a: number, b: number) => {
    out.push(pos[a * 3], pos[a * 3 + 1], pos[a * 3 + 2], pos[b * 3], pos[b * 3 + 1], pos[b * 3 + 2]);
    oRel.push(rel[a], rel[b]); oH.push(hh[a], hh[b]);
  };
  const v0 = new THREE.Vector3(), v1 = new THREE.Vector3(), v2 = new THREE.Vector3(), n = new THREE.Vector3();
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    v0.fromArray(pos, a * 3); v1.fromArray(pos, b * 3); v2.fromArray(pos, c * 3);
    n.subVectors(v2, v1).cross(v1.clone().sub(v0)).normalize();
    if (!Number.isFinite(n.x)) continue;
    for (const [p, q] of [[a, b], [b, c], [c, a]]) {
      const k1 = vk[p], k2 = vk[q];
      if (k1 === k2) continue;
      const k = k1 < k2 ? k1 + '|' + k2 : k2 + '|' + k1;
      const prev = map.get(k);
      if (!prev) map.set(k, { a: p, b: q, nx: n.x, ny: n.y, nz: n.z, done: false });
      else if (!prev.done) {
        prev.done = true;
        if (prev.nx * n.x + prev.ny * n.y + prev.nz * n.z <= cos) push(prev.a, prev.b);
      }
    }
  }
  for (const e of map.values()) if (!e.done) push(e.a, e.b); // 境界辺
  return { pos: new Float32Array(out), rel: new Uint8Array(oRel), h: new Uint16Array(oH) };
}

// ---------- 同梱データ用のバイナリ（デモ5エリア） ----------
export function packPlateau(m: PlateauMesh): Blob {
  // 輪郭線は読み込み時に再計算するので保存しない
  const meta = { heights: m.heights.map((h) => Math.round(h * 10) / 10), tallest: m.tallest, count: m.count, cities: m.cities, lod: m.lod, year: m.year,
    shift: m.shift, lod2Count: m.lod2Count, levels: m.levels, hasType: !!m.type, sizes: [m.pos.length, m.idx.length] };
  const q = (a: Float32Array) => Int16Array.from(a, (v) => Math.round(v * 20)); // 5cm 単位
  const metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  const pad = (n: number) => new Uint8Array((4 - (n % 4)) % 4);
  const head = new Uint32Array([metaBytes.length]);
  const parts: BlobPart[] = [head, metaBytes, pad(metaBytes.length)];
  for (const a of [q(m.pos), m.nrm, m.rel, m.h, m.idx, ...(m.type ? [m.type] : [])]) {
    const bytes = new Uint8Array(a.buffer as ArrayBuffer, a.byteOffset, a.byteLength);
    parts.push(bytes, pad(bytes.length));
  }
  return new Blob(parts);
}

export function unpackPlateau(buf: ArrayBuffer): PlateauMesh {
  const ml = new Uint32Array(buf, 0, 1)[0];
  const meta = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, ml)));
  let o = 4 + ml;
  o += (4 - (o % 4)) % 4;
  const [np, ni] = meta.sizes as number[];
  const take = <T>(C: new (b: ArrayBuffer, o: number, n: number) => T, n: number, bpe: number): T => {
    const v = new C(buf, o, n);
    o += n * bpe;
    o += (4 - (o % 4)) % 4;
    return v;
  };
  const pos = Float32Array.from(take(Int16Array, np, 2), (v) => v / 20);
  const nrm = take(Int8Array, np, 1);
  const rel = take(Uint8Array, np / 3, 1);
  const h = take(Uint16Array, np / 3, 2);
  const idx = take(Uint32Array, ni, 4);
  const type = meta.hasType ? take(Uint8Array, np / 3, 1) : undefined;
  const e = featureEdges(pos, idx, rel, h);
  return { pos, nrm, rel, h, idx, edges: e.pos, eRel: e.rel, eH: e.h, type, heights: meta.heights, tallest: meta.tallest, count: meta.count, cities: meta.cities,
    lod: meta.lod, year: meta.year, shift: meta.shift, lod2Count: meta.lod2Count, levels: meta.levels };
}

/** 同梱ファイルは配信できる形式（JSON）にするため、バイナリを base64 で包む */
export async function loadPackedJson(url: string): Promise<PlateauMesh | null> {
  const res = await fetch(url);
  if (!res.ok) return null;
  const j = (await res.json()) as { format: string; data: string };
  const bin = Uint8Array.from(atob(j.data), (c) => c.charCodeAt(0));
  return unpackPlateau(bin.buffer);
}
