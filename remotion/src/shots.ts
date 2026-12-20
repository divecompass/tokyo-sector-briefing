// アプリと同じショット構成から長さを計算する（アプリ側 src/sequence.ts を共有）
import { DEMO_SHOTS, localShots, type Shot } from '../../src/sequence';
import { DURATION as MAP_DURATION } from '../../src/map/timeline';

export interface BriefingProps {
  /** アプリの URL（vite preview なら http://localhost:4173/ 、公開版なら GitHub Pages の URL） */
  appUrl: string;
  /** 'demo'（東京5エリア）または 'school'（あなたの学校と駅） */
  playlist: 'demo' | 'school';
  /** 学校名と位置（アプリの共有リンクの school / slat / slng と同じ） */
  school?: string;
  slat?: number;
  slng?: number;
  /** 駅名と位置（共有リンクの station / tlat / tlng と同じ） */
  station?: string;
  tlat?: number;
  tlng?: number;
  /** 学校まわりの地下データの段階（1=PLATEAU 地下街あり 2=OSM のみ 3=なし）。アプリの HUD に出る TIER と同じ */
  tier?: 1 | 2 | 3;
  /** TOKYO SCHOOL MAP を書き出すときは 'map.html'（このとき school に学校名を入れる。空ならデモの学校） */
  page?: string;
  /** public/ に置いた音声ファイル（npm run audio で作る）。空なら無音 */
  audio?: string;
  [key: string]: unknown;
}

export function shotsFor(p: BriefingProps): Shot[] {
  if (p.playlist === 'school') return localShots('school', p.tier ?? 3, true);
  return DEMO_SHOTS;
}

export function durationSec(p: BriefingProps): number {
  if (p.page === 'map.html') return MAP_DURATION;
  return shotsFor(p).reduce((a, s) => a + s.duration, 0);
}

export function captureQuery(p: BriefingProps): string {
  const q = new URLSearchParams({ capture: '1' });
  if (p.page === 'map.html') { if (p.school) q.set('school', p.school); return q.toString(); }
  if (p.playlist === 'school' && p.slat != null && p.slng != null && p.tlat != null && p.tlng != null) {
    q.set('school', p.school ?? '学校');
    q.set('slat', String(p.slat));
    q.set('slng', String(p.slng));
    q.set('station', p.station ?? '駅');
    q.set('tlat', String(p.tlat));
    q.set('tlng', String(p.tlng));
  } else q.set('demo', '1');
  return q.toString();
}
