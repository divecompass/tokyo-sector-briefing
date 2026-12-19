// 取得済みエリアをブラウザ内（IndexedDB）に保存して再利用する。
// 同じ場所をもう一度開くと、地図サービスに問い合わせずにすぐ表示できる。最新 MAX 件だけ残す。
import { serializeArea, areaFromJson, type AreaData } from './data';
import { packPlateau, unpackPlateau } from './plateau';

const DB = 'tokyo-briefing';
const STORE = 'areas';
const MAX = 6;
const VERSION = 2; // データ形式を変えたら上げる（古いキャッシュは使わない）

interface Rec { key: string; v: number; lat: number; lng: number; radius: number; savedAt: number; usedAt: number; json: string; plateau?: ArrayBuffer; mall?: ArrayBuffer }

let dbp: Promise<IDBDatabase> | null = null;
function db(): Promise<IDBDatabase> {
  return (dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE, { keyPath: 'key' });
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  }));
}
function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return db().then((d) => new Promise<T>((resolve, reject) => {
    const req = fn(d.transaction(STORE, mode).objectStore(STORE));
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}

/** 中心が 40m 以内・同じ半径の保存済みエリアを探す */
export async function cacheGet(lat: number, lng: number, radius: number): Promise<{ data: AreaData; savedAt: number } | null> {
  try {
    const all = (await tx('readonly', (s) => s.getAll())) as Rec[];
    const near = all.find((r) => r.v === VERSION && r.radius === radius
      && Math.hypot((r.lat - lat) * 111000, (r.lng - lng) * 91000) < 40);
    if (!near) return null;
    near.usedAt = Date.now();
    tx('readwrite', (s) => s.put(near)).catch(() => {});
    const data = areaFromJson(JSON.parse(near.json), near.plateau ? unpackPlateau(near.plateau) : null, near.mall ? unpackPlateau(near.mall) : null);
    return { data, savedAt: near.savedAt };
  } catch {
    return null;
  }
}

export async function cachePut(key: string, a: AreaData): Promise<void> {
  try {
    const rec: Rec = {
      key, v: VERSION, lat: a.center.lat, lng: a.center.lng, radius: a.radius, savedAt: Date.now(), usedAt: Date.now(),
      json: serializeArea(a),
      plateau: a.plateau ? await packPlateau(a.plateau).arrayBuffer() : undefined,
      mall: a.mall ? await packPlateau(a.mall).arrayBuffer() : undefined,
    };
    await tx('readwrite', (s) => s.put(rec));
    // 古いものから消す
    const all = ((await tx('readonly', (s) => s.getAll())) as Rec[]).sort((x, y) => y.usedAt - x.usedAt);
    for (const r of all.slice(MAX)) await tx('readwrite', (s) => s.delete(r.key));
  } catch {
    /* 容量不足・プライベートモードなどでは保存しない */
  }
}

export async function cacheClear(): Promise<void> {
  try { await tx('readwrite', (s) => s.clear()); } catch { /* 無視 */ }
}
