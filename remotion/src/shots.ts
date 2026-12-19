// アプリと同じショット構成から長さを計算する（アプリ側 src/sequence.ts を共有）
import { DEMO_SHOTS, localShots, type Shot } from '../../src/sequence';

export interface BriefingProps {
  /** アプリの URL（vite preview なら http://localhost:4173/ 、公開版なら GitHub Pages の URL） */
  appUrl: string;
  /** 'demo'（東京5エリア）または地元エリア */
  playlist: 'demo' | 'local';
  lat?: number;
  lng?: number;
  r?: number;
  name?: string;
  /** 地元エリアの地下データの段階（1=PLATEAU 地下街あり 2=OSM のみ 3=なし）。アプリの HUD に出る TIER と同じ */
  tier?: 1 | 2 | 3;
  /** public/ に置いた音声ファイル（npm run audio で作る）。空なら無音 */
  audio?: string;
  [key: string]: unknown;
}

export function shotsFor(p: BriefingProps): Shot[] {
  if (p.playlist === 'local') return localShots('local', p.tier ?? 3);
  return DEMO_SHOTS;
}

export function durationSec(p: BriefingProps): number {
  return shotsFor(p).reduce((a, s) => a + s.duration, 0);
}

export function captureQuery(p: BriefingProps): string {
  const q = new URLSearchParams({ capture: '1' });
  if (p.playlist === 'local' && p.lat != null && p.lng != null) {
    q.set('lat', String(p.lat));
    q.set('lng', String(p.lng));
    q.set('r', String(p.r ?? 800));
    if (p.name) q.set('name', p.name);
  } else q.set('demo', '1');
  return q.toString();
}
