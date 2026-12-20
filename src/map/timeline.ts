// TOKYO SCHOOL MAP の構成（秒）。リファレンスの YouTube（ランチのブリーフィング）の 15 場面をそのままなぞる：
// 目標宣言 → 4 つの層を重ねる → 薄い筋と熱の山 → 入口（竹芝）→ 桟橋から大門まで歩く → 大門駅でホームへ →
// 地下鉄（六本木が最深部）→ 渋谷駅の地下を上がる → 地上を走る → 目標を見つけて解析 → 比較 → 終了。
// three.js を読み込まないので、Remotion 側からも長さの計算に使える。
export const FPS = 30;

export const PHASES = [
  { key: 'boot', name: 'BOOT', from: 0, to: 3 },
  { key: 'macro', name: 'TARGET', from: 3, to: 9 },
  { key: 'overlay', name: 'OVERLAY', from: 9, to: 21 },
  { key: 'corridor', name: 'ROUTE SCAN', from: 21, to: 31 },
  { key: 'sea', name: 'ENTRY', from: 31, to: 37 },
  { key: 'walk', name: 'ON FOOT', from: 37, to: 46 },
  { key: 'down', name: 'DESCENT', from: 46, to: 52 },
  { key: 'tunnel', name: 'TUNNEL RUN', from: 52, to: 66 },
  { key: 'mall', name: 'SUB-SURFACE', from: 66, to: 76 },
  { key: 'run', name: 'SURFACE RUN', from: 76, to: 88 },
  { key: 'punch', name: 'ANALYSIS', from: 88, to: 100 },
  { key: 'epi', name: 'EPILOGUE', from: 100, to: 108 },
  { key: 'off', name: 'SHUTDOWN', from: 108, to: 113 },
] as const;

export type PhaseKey = (typeof PHASES)[number]['key'];
export const DURATION = PHASES[PHASES.length - 1].to;
export const T = Object.fromEntries(PHASES.map((p) => [p.key, p.from])) as Record<PhaseKey, number>;

export function phaseAt(t: number) {
  const p = PHASES.find((x) => t < x.to) ?? PHASES[PHASES.length - 1];
  return { ...p, local: t - p.from, len: p.to - p.from, u: Math.min(1, Math.max(0, (t - p.from) / (p.to - p.from))) };
}

/** 道のりの進み方：時刻 → どの区間を進むか（区間は journey.ts の legs の mode の並び） */
export const PACE: { mode: 'sea' | 'walk' | 'down' | 'rail' | 'mall' | 'surface'; from: number; to: number }[] = [
  { mode: 'sea', from: 31, to: 37 },
  { mode: 'walk', from: 37, to: 45.6 },
  { mode: 'down', from: 48.5, to: 52 },
  { mode: 'rail', from: 52, to: 65.6 },
  { mode: 'mall', from: 66, to: 75.6 },
  { mode: 'surface', from: 76, to: 87 },
];

/** 映像の中の出来事（音の合図に使う） */
export const CUES: { t: number; kind: 'cut' | 'beep' | 'lock' | 'scan' | 'vision' | 'down' | 'up' | 'off' }[] = [
  { t: 0.2, kind: 'beep' }, { t: 3, kind: 'cut' }, { t: 3.4, kind: 'lock' }, { t: 4.4, kind: 'scan' },
  { t: 9, kind: 'beep' }, { t: 11.5, kind: 'beep' }, { t: 14, kind: 'beep' }, { t: 16.5, kind: 'beep' }, { t: 19, kind: 'lock' },
  { t: 21, kind: 'scan' }, { t: 25.5, kind: 'lock' }, { t: 31, kind: 'cut' }, { t: 37, kind: 'beep' },
  { t: 46, kind: 'beep' }, { t: 48.5, kind: 'down' }, { t: 52, kind: 'cut' },
  { t: 66, kind: 'cut' }, { t: 67, kind: 'up' }, { t: 75.6, kind: 'up' },
  { t: 76, kind: 'cut' }, { t: 80.5, kind: 'vision' }, { t: 83, kind: 'vision' }, { t: 85.5, kind: 'vision' }, { t: 87, kind: 'lock' },
  { t: 88, kind: 'cut' }, { t: 88.6, kind: 'lock' }, { t: 94, kind: 'scan' }, { t: 100, kind: 'cut' }, { t: 108, kind: 'beep' }, { t: 111.2, kind: 'off' },
];
