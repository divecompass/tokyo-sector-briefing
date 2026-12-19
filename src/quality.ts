// スマホ・低スペック PC 向けの画質調整。
// 「自動」は端末の目安で初期値を決め、再生中のフレームレートが低ければ一段ずつ下げる。
export type QualityLevel = 'high' | 'medium' | 'low';
export type QualitySetting = 'auto' | QualityLevel;

export interface QualityParams {
  pixelRatio: number; // 描画解像度の上限（devicePixelRatio に対する上限）
  bloom: boolean; // 光のにじみ（ポストエフェクト）
  points: boolean; // 屋上の点群
  edges: number; // 建物の稜線を残す割合（長い稜線から残す）
}

export const QUALITY: Record<QualityLevel, QualityParams> = {
  high: { pixelRatio: 1.75, bloom: true, points: true, edges: 1 },
  medium: { pixelRatio: 1, bloom: true, points: true, edges: 0.55 },
  low: { pixelRatio: 0.75, bloom: false, points: false, edges: 0.3 },
};

export const QUALITY_LABEL: Record<QualityLevel, string> = { high: 'HIGH', medium: 'MED', low: 'LOW' };

/** 端末の目安から初期画質を決める */
export function guessQuality(): QualityLevel {
  const nav = navigator as Navigator & { deviceMemory?: number };
  const coarse = matchMedia('(pointer: coarse)').matches;
  const small = Math.min(screen.width, screen.height) < 700;
  const cores = nav.hardwareConcurrency ?? 8;
  const mem = nav.deviceMemory ?? 8;
  if ((coarse && small && (mem <= 4 || cores <= 4)) || mem <= 2) return 'low';
  if (coarse || small || cores <= 4 || mem <= 4) return 'medium';
  return 'high';
}

/** 直近数秒の平均フレームレートを見て、重すぎれば「下げて」と知らせる */
export class FpsWatch {
  private acc = 0;
  private frames = 0;
  private cooldown = 0;
  /** dt: 前フレームからの秒数。下げるべきなら true */
  push(dt: number, active: boolean): boolean {
    if (!active) { this.acc = 0; this.frames = 0; return false; }
    if (this.cooldown > 0) { this.cooldown -= dt; return false; }
    this.acc += dt;
    this.frames++;
    if (this.acc < 4) return false;
    const fps = this.frames / this.acc;
    this.acc = 0;
    this.frames = 0;
    if (fps < 26) { this.cooldown = 3; return true; }
    return false;
  }
}

export function loadSetting(): QualitySetting {
  try {
    const v = localStorage.getItem('briefing.quality');
    if (v === 'auto' || v === 'high' || v === 'medium' || v === 'low') return v;
  } catch { /* 保存できない環境 */ }
  return 'auto';
}
export function saveSetting(v: QualitySetting) {
  try { localStorage.setItem('briefing.quality', v); } catch { /* 無視 */ }
}
