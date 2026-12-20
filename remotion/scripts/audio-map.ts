// TOKYO SCHOOL MAP の書き出し用音声を WAV で作る（ブラウザと同じ ../src/map/audio.ts を Node の Web Audio で動かす）
//   npm run audio:map → public/school-map.wav
import { writeFileSync, mkdirSync } from 'node:fs';
import { OfflineAudioContext } from 'node-web-audio-api';

const { renderSoundtrack } = await import('../../src/map/audio');
const { encodeWav } = await import('../../src/audio');
const buf = await renderSoundtrack(OfflineAudioContext as unknown as new (c: number, l: number, r: number) => globalThis.OfflineAudioContext, 48000);
const wav = encodeWav(buf as unknown as AudioBuffer);
mkdirSync(new URL('../public/', import.meta.url), { recursive: true });
writeFileSync(new URL('../public/school-map.wav', import.meta.url), Buffer.from(await wav.arrayBuffer()));
console.log(`public/school-map.wav  ${(buf.length / buf.sampleRate).toFixed(1)}s`);
