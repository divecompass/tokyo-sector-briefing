// 書き出し用の音声（BGM・SE・地下ローパス）を WAV で作る。
// ブラウザと同じ音声コード（../src/audio.ts）を、Node 用の Web Audio 実装で動かす。
//   npm run audio                       → 東京5エリアのデモ
//   npm run audio -- --school --tier 1  → あなたの学校と駅（TIER はアプリの HUD 表示に合わせる）
import { writeFileSync, mkdirSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';
(globalThis as Record<string, unknown>).OfflineAudioContext = OfflineAudioContext;

const { BriefingAudio, encodeWav } = await import('../../src/audio');
const { shotsFor } = await import('../src/shots');

const args = process.argv.slice(2);
const school = args.includes('--school');
const tierArg = args.indexOf('--tier');
const tier = (tierArg >= 0 ? Number(args[tierArg + 1]) : 3) as 1 | 2 | 3;
const shots = shotsFor({ appUrl: '', playlist: school ? 'school' : 'demo', tier });

const buf = await BriefingAudio.renderOffline(shots, { sampleRate: 48000 });
const wav = encodeWav(buf as unknown as AudioBuffer);
mkdirSync(new URL('../public/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/briefing.wav', import.meta.url), Buffer.from(await wav.arrayBuffer()));
console.log(`public/briefing.wav  ${(buf.length / buf.sampleRate).toFixed(1)}s`);
