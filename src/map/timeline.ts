// TOKYO SCHOOL MAP の構成（秒）。仕様書の Video Structure（9 フェーズ）に合わせる。
// three.js を読み込まないので、Remotion 側からも長さの計算に使える。
export const FPS = 30;

export const PHASES = [
  { key: 'boot', name: 'BOOT', from: 0, to: 3 },
  { key: 'macro', name: 'AREA', from: 3, to: 10 },
  { key: 'layers', name: 'LAYERS', from: 10, to: 24 },
  { key: 'approach', name: 'VECTOR', from: 24, to: 34 },
  { key: 'sub', name: 'SUB-SURFACE', from: 34, to: 45 },
  { key: 'run', name: 'SURFACE RUN', from: 45, to: 57 },
  { key: 'punch', name: 'TARGET', from: 57, to: 69 },
  { key: 'epi', name: 'EPILOGUE', from: 69, to: 79 },
  { key: 'off', name: 'SHUTDOWN', from: 79, to: 85 },
] as const;

export type PhaseKey = (typeof PHASES)[number]['key'];
export const DURATION = PHASES[PHASES.length - 1].to;

export function phaseAt(t: number) {
  const p = PHASES.find((x) => t < x.to) ?? PHASES[PHASES.length - 1];
  return { ...p, local: t - p.from, len: p.to - p.from, u: Math.min(1, Math.max(0, (t - p.from) / (p.to - p.from))) };
}

/** 映像の中の出来事（音と字幕の合図に使う） */
export const CUES: { t: number; kind: 'cut' | 'beep' | 'lock' | 'scan' | 'vision' | 'down' | 'up' | 'off' }[] = [
  { t: 0.2, kind: 'beep' }, { t: 3, kind: 'cut' }, { t: 3.2, kind: 'scan' },
  { t: 10, kind: 'beep' }, { t: 13, kind: 'beep' }, { t: 16, kind: 'beep' }, { t: 19, kind: 'beep' }, { t: 22, kind: 'lock' },
  { t: 24, kind: 'cut' }, { t: 30, kind: 'beep' }, { t: 34, kind: 'down' }, { t: 42.5, kind: 'up' },
  { t: 45, kind: 'cut' }, { t: 49, kind: 'vision' }, { t: 52, kind: 'vision' }, { t: 55, kind: 'vision' }, { t: 56, kind: 'lock' },
  { t: 57, kind: 'cut' }, { t: 69, kind: 'cut' }, { t: 79, kind: 'beep' }, { t: 83.2, kind: 'off' },
];
