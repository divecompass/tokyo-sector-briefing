// カメラワーク（5種類のショット文法）とブリーフィング・シーケンス定義
import * as THREE from 'three';
import type { City } from './city';
import type { LatLng } from './geo';

export type ShotKind = 'dive' | 'track' | 'dolly' | 'orbit' | 'under' | 'section' | 'walk' | 'route' | 'overview';

export interface Place extends LatLng { name: string }
/** school と station があれば「学校と駅」モード */
export interface AccessPlace extends Place { role?: 'exit' | 'gate'; bridge?: boolean }
export interface AreaSpec {
  key: string; name: string; sector: string; center: LatLng; radius: number; school?: Place; station?: Place;
  /** 学校の公式案内などで確かめた道順（駅の出口 → 門） */
  access?: { source: string; points: AccessPlace[] } | null;
}

/** 徒歩の分数（80m/分、不動産表示と同じ目安） */
export const walkMinutes = (m: number) => Math.max(1, Math.ceil(m / 80));
export interface Shot { area: string; kind: ShotKind; duration: number; label: string; reveal: 'slow' | 'fast' | 'none' }

export const BPM = 120;
export const BAR = (60 / BPM) * 4; // 2 秒

export const PRESETS: AreaSpec[] = [
  { key: 'shinjuku', name: '新宿', sector: 'SHINJUKU', center: { lat: 35.6905, lng: 139.6995 }, radius: 650 },
  { key: 'kabukicho', name: '歌舞伎町', sector: 'KABUKICHO', center: { lat: 35.6947, lng: 139.7025 }, radius: 600 },
  { key: 'ginza', name: '銀座', sector: 'GINZA', center: { lat: 35.6717, lng: 139.765 }, radius: 700 },
  { key: 'asakusa', name: '浅草', sector: 'ASAKUSA', center: { lat: 35.7128, lng: 139.7975 }, radius: 750 },
  { key: 'shibuya', name: '渋谷', sector: 'SHIBUYA', center: { lat: 35.6585, lng: 139.7013 }, radius: 650 },
];

export const DEMO_SHOTS: Shot[] = [
  { area: 'shinjuku', kind: 'dive', duration: 4 * BAR, label: 'WIDE AREA DESCENT', reveal: 'slow' },
  { area: 'shinjuku', kind: 'section', duration: 5 * BAR, label: 'UNDERGROUND MALL CROSS SECTION', reveal: 'none' },
  { area: 'kabukicho', kind: 'track', duration: 5 * BAR, label: 'SURFACE SCAN / TARGET TRACK', reveal: 'fast' },
  { area: 'ginza', kind: 'dolly', duration: 5 * BAR, label: 'GRID DOLLY / LAYER ANALYSIS', reveal: 'fast' },
  { area: 'asakusa', kind: 'orbit', duration: 5 * BAR, label: 'LANDMARK ORBIT', reveal: 'fast' },
  { area: 'shibuya', kind: 'under', duration: 5 * BAR, label: 'SUBSURFACE PENETRATION', reveal: 'fast' },
  { area: 'shibuya', kind: 'walk', duration: 5 * BAR, label: 'UNDERGROUND WALKTHROUGH', reveal: 'none' },
];

export function localShots(key: string, tier: 1 | 2 | 3 = 3, school = false): Shot[] {
  const base: Shot[] = school
    ? [
      // 学校と駅：学校へ降下 → 駅をロック → 駅から学校まで通学路を飛ぶ → 学校を一周
      { area: key, kind: 'dive', duration: 4 * BAR, label: 'SCHOOL APPROACH', reveal: 'slow' },
      { area: key, kind: 'track', duration: 4 * BAR, label: 'STATION LOCK', reveal: 'none' },
      { area: key, kind: 'route', duration: 6 * BAR, label: 'COMMUTE ROUTE', reveal: 'none' },
      { area: key, kind: 'orbit', duration: 5 * BAR, label: 'SCHOOL ORBIT', reveal: 'none' },
    ]
    : [
      { area: key, kind: 'dive', duration: 4 * BAR, label: 'WIDE AREA DESCENT', reveal: 'slow' },
      { area: key, kind: 'track', duration: 5 * BAR, label: 'STATION SURFACE SCAN', reveal: 'none' },
      { area: key, kind: 'dolly', duration: 5 * BAR, label: 'MAIN STREET TRACKING', reveal: 'none' },
      { area: key, kind: 'orbit', duration: 5 * BAR, label: 'LANDMARK ORBIT', reveal: 'none' },
    ];
  // 地下街のある駅（TIER 1）は断面図・潜行・ウォークスルーまで見せる
  if (tier === 1)
    return [...base,
      { area: key, kind: 'section', duration: 4 * BAR, label: 'UNDERGROUND MALL CROSS SECTION', reveal: 'none' },
      { area: key, kind: 'under', duration: 5 * BAR, label: 'SUBSURFACE PENETRATION', reveal: 'none' },
      { area: key, kind: 'walk', duration: 5 * BAR, label: 'UNDERGROUND WALKTHROUGH', reveal: 'none' }];
  // 学校モードで地下街の無い駅は、地下へは潜らず、上空から通学路の全体を見せて締める
  if (school) return [...base, { area: key, kind: 'overview', duration: 5 * BAR, label: 'COMMUTE OVERVIEW', reveal: 'none' }];
  return [...base, { area: key, kind: 'under', duration: 8 * BAR, label: 'RAIL / SUBSURFACE LAYER', reveal: 'none' }];
}

/** 地下透過の度合い（ショット種別と進行度だけで決まる。音声の書き出しでも使う） */
export function underAt(kind: ShotKind, t: number): number {
  switch (kind) {
    case 'under': return smooth(0.32, 0.62, t);
    case 'section': return smooth(0.0, 0.25, t);
    case 'walk': return 1;
    default: return 0;
  }
}

export interface CamState {
  pos: THREE.Vector3;
  look: THREE.Vector3;
  fov: number;
  under: number;
  focus: THREE.Vector3; // スキャン原点＆ターゲットロック対象
  focusLabel: string;
  /** 照準が何を指しているか（左上の大きな表示と中央の照準をそろえるため） */
  role: 'school' | 'station' | 'route' | 'other';
  clipZ?: number; // 断面図：この z より手前（+z 側）を切り取る
}

const ease = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const easeOut = (t: number) => 1 - (1 - t) ** 3;
const clamp = (v: number, a: number, b: number) => Math.min(Math.max(v, a), b);
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (a: number, b: number, t: number) => { const x = clamp((t - a) / (b - a), 0, 1); return x * x * (3 - 2 * x); };

/** エリアの建物高さ・密度からカメラ高度などを自動調整して、ショットのカメラ状態を返す */
export function evalShot(kind: ShotKind, t: number, city: City): CamState {
  const R = city.data.radius;
  const st = city.stats;
  const T = city.target;
  // 低層の住宅地では高度を下げて画面を詰め、高層街では引く
  const hRef = clamp(st.p90H, 12, 120);
  const sparse = clamp(1 - st.density / 2500, 0, 1); // 密度が低いほど 1
  const fovBase = lerp(42, 50, sparse);
  const pos = new THREE.Vector3();
  const look = new THREE.Vector3();
  let fov = fovBase;
  let under = 0;
  let focus = T.clone();
  const schoolMode = !!st.school;
  const S = schoolMode && st.station ? st.station : T; // 駅（学校モード）
  let role: CamState['role'] = schoolMode ? 'school' : 'other';
  let focusLabel = schoolMode ? `SCHOOL // ${st.schoolName}` : st.stationName || 'AREA CENTER';
  const stationLabel = () => { role = 'station'; focusLabel = `STATION // ${st.stationName}`; };

  switch (kind) {
    case 'dive': {
      const e = ease(clamp(t / 0.8, 0, 1));
      const a = -2.3 + t * 1.25;
      const r = lerp(R * 2.4, R * 0.62, e);
      const alt = lerp(R * 3.4 + 600, Math.max(st.maxH * 2.1, 170 + hRef), e);
      pos.set(T.x + Math.cos(a) * r, alt, T.z + Math.sin(a) * r);
      look.set(T.x, lerp(0, T.y + hRef * 0.4, e), T.z);
      fov = lerp(30, fovBase, e);
      break;
    }
    case 'track': {
      const dirA = st.bearing + Math.PI * 0.25;
      const d = new THREE.Vector3(Math.cos(dirA), 0, Math.sin(dirA));
      const side = new THREE.Vector3(-d.z, 0, d.x);
      const e = easeOut(t);
      const alt = clamp(hRef * 1.35, 45, 150) + (1 - e) * 40;
      const dist = lerp(R * 0.85, R * 0.16, e);
      pos.copy(S).addScaledVector(d, dist).addScaledVector(side, lerp(-60, 90, t));
      pos.y = city.groundAt(pos.x, pos.z) + alt;
      look.copy(S).add(new THREE.Vector3(0, hRef * 0.3, 0));
      fov = lerp(fovBase, fovBase - 10, t);
      if (schoolMode) { focus = S.clone(); stationLabel(); }
      break;
    }
    case 'dolly': {
      const b = st.bearing;
      const d = new THREE.Vector3(Math.cos(b), 0, Math.sin(b));
      const side = new THREE.Vector3(-d.z, 0, d.x);
      const c = new THREE.Vector3(T.x * 0.5, 0, T.z * 0.5);
      const alt = clamp(hRef * 1.6, 45, 160);
      pos.copy(c).addScaledVector(d, lerp(-R * 0.62, R * 0.5, t)).addScaledVector(side, 30);
      pos.y = city.groundAt(pos.x, pos.z) + alt;
      look.copy(pos).addScaledVector(d, 260).addScaledVector(side, -60 * Math.sin(t * Math.PI));
      look.y = city.groundAt(look.x, look.z) + alt * 0.35;
      focus = look.clone();
      focusLabel = 'GRID AXIS ' + Math.round((b * 180) / Math.PI).toString().padStart(3, '0') + '°';
      break;
    }
    case 'orbit': {
      const L = schoolMode ? T.clone() : st.tallest.length() < R * 0.7 ? st.tallest.clone() : T.clone();
      const r = schoolMode ? 260 + hRef * 2 : 240 + st.maxH * 0.9;
      const a = 0.6 + t * Math.PI * 0.9;
      const alt = schoolMode ? lerp(320, 140 + hRef, ease(t)) : lerp(Math.max(380, st.maxH * 3), Math.max(200, st.maxH * 1.6), ease(t));
      pos.set(L.x + Math.cos(a) * r, alt, L.z + Math.sin(a) * r);
      look.set(L.x, L.y * 0.55, L.z);
      focus = new THREE.Vector3(L.x, city.groundAt(L.x, L.z), L.z);
      if (!schoolMode) focusLabel = `LANDMARK H=${Math.round(st.maxH)}m`;
      break;
    }
    case 'under': {
      under = smooth(0.32, 0.62, t);
      const a = 0.9 + t * 1.6;
      const hover = smooth(0, 0.28, t);
      const dive = smooth(0.28, 0.66, t);
      if (st.mallCenter) {
        // Tier 1：PLATEAU 地下街の中心へ潜行し、最下層の床を見下ろす
        const C = st.mallCenter;
        const deepest = st.mallLevels.length ? Math.min(...st.mallLevels) : C.y - 12;
        const r = lerp(lerp(R * 0.75, 320, hover), Math.max(90, st.mallExtent * 0.55), dive);
        const alt = lerp(lerp(R * 0.9, 380, hover), Math.max(18, st.mallExtent * 0.25), dive);
        pos.set(C.x + Math.cos(a) * r, C.y + alt, C.z + Math.sin(a) * r);
        look.set(C.x, lerp(C.y, deepest, dive), C.z);
        focus = new THREE.Vector3(C.x, deepest, C.z);
        if (schoolMode) stationLabel();
        focusLabel = under > 0.5 ? 'PLATEAU UNDERGROUND MALL' : focusLabel;
        if (under > 0.5) role = 'other';
      } else {
        const r = lerp(lerp(R * 0.75, 340, hover), 230, dive);
        const alt = lerp(lerp(R * 0.9, 430, hover), -14, dive);
        pos.set(S.x + Math.cos(a) * r, S.y + alt, S.z + Math.sin(a) * r);
        look.set(S.x, S.y - lerp(0, 26, dive), S.z);
        focus = S.clone();
        if (schoolMode) stationLabel();
        focusLabel = under > 0.5 ? 'SUBSURFACE NETWORK' : focusLabel;
        if (under > 0.5) role = 'other';
      }
      fov = lerp(fovBase, fovBase + 10, dive);
      break;
    }
    case 'section': {
      // 断面図：地下街の主通路付近を斜め前から見て、切断面を手前から奥へ動かす
      const C = st.walkPath ? st.walkPath.getPointAt(0.5) : st.mallCenter ?? T;
      const half = 110;
      const clipZ = lerp(C.z + half * 0.9, C.z, ease(clamp(t / 0.7, 0, 1)));
      const deepest = st.mallLevels.length ? Math.min(...st.mallLevels) : C.y - 25;
      const g = city.groundAt(C.x, C.z);
      const midY = (g + deepest) / 2;
      fov = 30;
      const dist = (half * 1.25) / Math.tan((fov * Math.PI) / 360);
      const yaw = 0.35 + Math.sin(t * Math.PI) * 0.12;
      pos.set(C.x + Math.sin(yaw) * dist, midY + dist * 0.22, clipZ + Math.cos(yaw) * dist);
      look.set(C.x, midY - 4, clipZ);
      under = smooth(0.0, 0.25, t);
      focus = new THREE.Vector3(C.x, deepest, clipZ);
      focusLabel = 'CROSS SECTION';
      return { pos, look, fov, under, focus, focusLabel, role: 'other', clipZ };
    }
    case 'walk': {
      // 地下街の一人称ウォークスルー（目の高さ 1.6m）
      const path = st.walkPath;
      if (!path) return evalShot('under', 0.9 + t * 0.1, city);
      // 通路の中央付近を約 90m だけ歩く（全長を 10 秒で走ると速すぎるため）
      const span = Math.min(0.96, 90 / Math.max(1, path.getLength()));
      const u0 = clamp(0.5 - span / 2 + t * span, 0, 0.97);
      const p = path.getPointAt(u0);
      const ahead = path.getPointAt(Math.min(1, u0 + 0.03));
      pos.set(p.x, p.y + 1.6, p.z);
      look.set(ahead.x, ahead.y + 1.4, ahead.z);
      fov = 75;
      under = 1;
      focus = new THREE.Vector3(p.x, p.y, p.z);
      focusLabel = 'WALKTHROUGH';
      role = 'other';
      break;
    }
    case 'route': {
      // 駅から学校まで、通学路の少し後ろ上空を追いかける
      const path = st.route;
      if (!path) return evalShot('track', t, city);
      const u0 = clamp(ease(clamp(t / 0.92, 0, 1)), 0, 1);
      const p = path.getPointAt(u0);
      const back = path.getPointAt(Math.max(0, u0 - 0.08));
      const ahead = path.getPointAt(Math.min(1, u0 + 0.12));
      const dir = new THREE.Vector3().subVectors(ahead, back).setY(0);
      if (dir.lengthSq() < 1) dir.set(0, 0, -1);
      dir.normalize();
      // 建物の間に入って白飛びしないよう、高い建物より上から見下ろす
      const alt = clamp(Math.max(hRef * 1.7, st.routeLength * 0.45), 120, 340);
      pos.copy(p).addScaledVector(dir, -alt * 0.9).add(new THREE.Vector3(-dir.z * 40, alt, dir.x * 40));
      look.copy(ahead).add(new THREE.Vector3(0, 6, 0));
      fov = fovBase + 6;
      focus = p.clone();
      role = 'route';
      focusLabel = `ROUTE // ${Math.round(st.routeLength)}m・徒歩約${walkMinutes(st.routeLength)}分`;
      break;
    }
    case 'overview': {
      // 通学路の全体を真上近くから。ゆっくり回りながら少しずつ上がる
      const path = st.route;
      if (!path) return evalShot('orbit', t, city);
      const box = new THREE.Box3().setFromPoints(path.points);
      const c = box.getCenter(new THREE.Vector3());
      const size = Math.max(box.max.x - box.min.x, box.max.z - box.min.z, 150);
      const alt = lerp(size * 0.95 + 100, size * 1.25 + 150, ease(t));
      // 南側から北を向いて見下ろす（地図と同じ向き）。少しだけ回す
      const a = Math.PI / 2 - 0.2 + t * 0.4;
      pos.set(c.x + Math.cos(a) * alt * 0.35, alt, c.z + Math.sin(a) * alt * 0.35);
      // 手前（南）側が画面の外に切れないよう、見る点を少し手前へ
      look.copy(c).add(new THREE.Vector3(Math.cos(a) * size * 0.12, 0, Math.sin(a) * size * 0.12));
      fov = fovBase;
      focus = c.clone();
      role = 'route';
      focusLabel = `ROUTE // ${Math.round(st.routeLength)}m・徒歩約${walkMinutes(st.routeLength)}分`;
      break;
    }
  }
  return { pos, look, fov, under, focus, focusLabel, role };
}

/** 各ショット内のビルドアップ段階（x=地形 y=鉄道 z=ワイヤー w=ソリッド） */
export function revealAt(mode: Shot['reveal'], tSec: number, out: THREE.Vector4) {
  if (mode === 'none') return out.set(1, 1, 1, 1);
  const k = mode === 'slow' ? 1 : 0.42;
  return out.set(
    smooth(0.2 * k, 1.6 * k, tSec),
    smooth(1.0 * k, 2.8 * k, tSec),
    smooth(2.0 * k, 4.2 * k, tSec),
    smooth(3.6 * k, 6.4 * k, tSec),
  );
}
