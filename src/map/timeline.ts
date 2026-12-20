// TOKYO SCHOOL MAP の構成（秒）。YouTube のリファレンス映像の流れに合わせる：
// ターゲット宣言 → 地形・データ → 入口（竹芝）→ 海から上陸 → 歩く → 地下鉄 → 地下街 → 地上を歩いて学校 → 解析 → 終了。
// three.js を読み込まないので、Remotion 側からも長さの計算に使える。
export const FPS = 30;

export const PHASES = [
  { key: 'boot', name: 'BOOT', from: 0, to: 3 },
  { key: 'macro', name: 'TARGET', from: 3, to: 10 },
  { key: 'layers', name: 'LAYERS', from: 10, to: 20 },
  { key: 'sea', name: 'ENTRY', from: 20, to: 25 },
  { key: 'walk', name: 'ON FOOT', from: 25, to: 34 },
  { key: 'down', name: 'DESCENT', from: 34, to: 38 },
  { key: 'tunnel', name: 'TUNNEL RUN', from: 38, to: 52 },
  { key: 'mall', name: 'SUB-SURFACE', from: 52, to: 62 },
  { key: 'run', name: 'SURFACE RUN', from: 62, to: 72 },
  { key: 'punch', name: 'ANALYSIS', from: 72, to: 84 },
  { key: 'epi', name: 'EPILOGUE', from: 84, to: 92 },
  { key: 'off', name: 'SHUTDOWN', from: 92, to: 98 },
] as const;

export type PhaseKey = (typeof PHASES)[number]['key'];
export const DURATION = PHASES[PHASES.length - 1].to;

export function phaseAt(t: number) {
  const p = PHASES.find((x) => t < x.to) ?? PHASES[PHASES.length - 1];
  return { ...p, local: t - p.from, len: p.to - p.from, u: Math.min(1, Math.max(0, (t - p.from) / (p.to - p.from))) };
}

/** 道のりの進み方：時刻 → どの区間の何割まで進んだか（区間は journey.ts の legs の mode の並び） */
export const PACE: { mode: 'sea' | 'walk' | 'down' | 'rail' | 'mall' | 'surface'; from: number; to: number }[] = [
  { mode: 'sea', from: 20, to: 25 },
  { mode: 'walk', from: 25, to: 33.6 },
  { mode: 'down', from: 34, to: 38 },
  { mode: 'rail', from: 38, to: 51.6 },
  { mode: 'mall', from: 52, to: 61.6 },
  { mode: 'surface', from: 62, to: 71 },
];

/** 映像の中の出来事（音と字幕の合図に使う） */
export const CUES: { t: number; kind: 'cut' | 'beep' | 'lock' | 'scan' | 'vision' | 'down' | 'up' | 'off' }[] = [
  { t: 0.2, kind: 'beep' }, { t: 3, kind: 'cut' }, { t: 3.4, kind: 'lock' }, { t: 5, kind: 'scan' },
  { t: 10, kind: 'beep' }, { t: 12.5, kind: 'beep' }, { t: 15, kind: 'beep' }, { t: 17.5, kind: 'lock' },
  { t: 20, kind: 'cut' }, { t: 25, kind: 'beep' }, { t: 34, kind: 'down' }, { t: 38, kind: 'cut' },
  { t: 52, kind: 'cut' }, { t: 61.6, kind: 'up' },
  { t: 62, kind: 'cut' }, { t: 65, kind: 'vision' }, { t: 67.5, kind: 'vision' }, { t: 70, kind: 'vision' }, { t: 71, kind: 'lock' },
  { t: 72, kind: 'cut' }, { t: 84, kind: 'cut' }, { t: 92, kind: 'beep' }, { t: 96.2, kind: 'off' },
];
