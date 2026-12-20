// TOKYO SCHOOL MAP の音：ミニマルな電子音を、映像と同じ時刻表（timeline.ts の CUES）から手続きで作る。
// 先に全体を 1 本の音声に書き出してから再生するので、映像と音が必ず揃い、書き出し（WAV）にも同じ音が入る。
import { CUES, DURATION, PHASES } from './timeline';

type OfflineCtor = new (ch: number, len: number, rate: number) => OfflineAudioContext;

export async function renderSoundtrack(Offline: OfflineCtor = OfflineAudioContext, rate = 44100): Promise<AudioBuffer> {
  const tail = 1.5;
  const ctx = new Offline(2, Math.ceil((DURATION + tail) * rate), rate);
  const out = ctx.createGain();
  out.gain.value = 0.8;
  const comp = ctx.createDynamicsCompressor();
  out.connect(comp).connect(ctx.destination);

  // ドローン（2 本の鋸歯をローパスで丸める）。地下では低くこもらせ、最後に消す
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass';
  lp.frequency.setValueAtTime(420, 0);
  const down = PHASES.find((p) => p.key === 'down')!, mall = PHASES.find((p) => p.key === 'mall')!;
  lp.frequency.setValueAtTime(420, down.from);
  lp.frequency.linearRampToValueAtTime(160, down.from + 1.5);
  lp.frequency.setValueAtTime(160, mall.to - 1.5);
  lp.frequency.linearRampToValueAtTime(420, mall.to);
  // 電車の走行音（地下鉄区間だけ、低いうなりを足す）
  const tunnel = PHASES.find((p) => p.key === 'tunnel')!;
  {
    const o = ctx.createOscillator();
    o.type = 'triangle'; o.frequency.value = 41;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0, tunnel.from); g.gain.linearRampToValueAtTime(0.22, tunnel.from + 1.5);
    g.gain.setValueAtTime(0.22, tunnel.to - 1.5); g.gain.linearRampToValueAtTime(0, tunnel.to);
    o.connect(g).connect(out); o.start(tunnel.from); o.stop(tunnel.to + 0.1);
  }
  const dg = ctx.createGain();
  dg.gain.setValueAtTime(0, 0);
  dg.gain.linearRampToValueAtTime(0.16, 2);
  dg.gain.setValueAtTime(0.16, DURATION - 3);
  dg.gain.linearRampToValueAtTime(0, DURATION - 0.6);
  lp.connect(dg).connect(out);
  for (const f of [55, 55.4, 82.5]) {
    const o = ctx.createOscillator();
    o.type = 'sawtooth';
    o.frequency.value = f;
    const g = ctx.createGain();
    g.gain.value = f > 60 ? 0.25 : 0.5;
    o.connect(g).connect(lp);
    o.start(0); o.stop(DURATION);
  }

  // 拍（120BPM の柔らかいクリック）。オチとエピローグでは控えめに
  for (let t = 0.5; t < DURATION - 4; t += 0.5) {
    const beat = Math.round(t * 2) % 8;
    const punch = PHASES.find((p) => p.key === 'punch')!, epi = PHASES.find((p) => p.key === 'epi')!;
    const quiet = t >= punch.from && t < epi.to;
    blip(ctx, out, t, beat % 2 ? 2400 : 1600, 0.012, quiet ? 0.015 : beat % 2 ? 0.025 : 0.05);
  }

  // 出来事ごとの音
  for (const c of CUES) {
    if (c.kind === 'beep') { blip(ctx, out, c.t, 1320, 0.08, 0.12); blip(ctx, out, c.t + 0.1, 1760, 0.06, 0.08); }
    if (c.kind === 'lock') for (let i = 0; i < 3; i++) blip(ctx, out, c.t + i * 0.09, 2200, 0.05, 0.1);
    if (c.kind === 'cut' || c.kind === 'vision') noise(ctx, out, c.t - 0.05, 0.22, c.kind === 'cut' ? 0.22 : 0.14);
    if (c.kind === 'scan') sweep(ctx, out, c.t, 6, 180, 1400, 0.06);
    if (c.kind === 'down') sweep(ctx, out, c.t, 2.5, 600, 90, 0.12);
    if (c.kind === 'up') sweep(ctx, out, c.t, 2, 120, 700, 0.1);
    if (c.kind === 'off') { sweep(ctx, out, c.t, 1.6, 900, 40, 0.16); blip(ctx, out, c.t + 1.7, 3000, 0.02, 0.12); }
  }
  // 解析ウィンドウが開く音（15 枚）
  const p0 = PHASES.find((p) => p.key === 'punch')!.from;
  for (let i = 0; i < 15; i++) blip(ctx, out, p0 + 0.4 + i * 0.42, 900 + i * 60, 0.04, 0.07);
  blip(ctx, out, p0 + 8.2, 660, 0.25, 0.16);
  return ctx.startRendering();
}

function blip(ctx: BaseAudioContext, dst: AudioNode, t: number, f: number, d: number, v: number) {
  const o = ctx.createOscillator();
  o.type = 'sine';
  o.frequency.value = f;
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + 0.004);
  g.gain.exponentialRampToValueAtTime(0.0001, t + d);
  o.connect(g).connect(dst);
  o.start(t); o.stop(t + d + 0.02);
}

function sweep(ctx: BaseAudioContext, dst: AudioNode, t: number, d: number, f0: number, f1: number, v: number) {
  const o = ctx.createOscillator();
  o.type = 'triangle';
  o.frequency.setValueAtTime(f0, t);
  o.frequency.exponentialRampToValueAtTime(f1, t + d);
  const g = ctx.createGain();
  g.gain.setValueAtTime(0, t);
  g.gain.linearRampToValueAtTime(v, t + d * 0.2);
  g.gain.linearRampToValueAtTime(0, t + d);
  o.connect(g).connect(dst);
  o.start(t); o.stop(t + d + 0.05);
}

function noise(ctx: BaseAudioContext, dst: AudioNode, t: number, d: number, v: number) {
  const n = Math.ceil(ctx.sampleRate * d);
  const buf = ctx.createBuffer(1, n, ctx.sampleRate);
  const ch = buf.getChannelData(0);
  let s = 12345;
  for (let i = 0; i < n; i++) { s = (s * 1103515245 + 12345) & 0x7fffffff; ch[i] = (s / 0x7fffffff) * 2 - 1; }
  const src = ctx.createBufferSource();
  src.buffer = buf;
  const hp = ctx.createBiquadFilter();
  hp.type = 'bandpass'; hp.frequency.value = 2400; hp.Q.value = 0.7;
  const g = ctx.createGain();
  g.gain.setValueAtTime(v, Math.max(0, t));
  g.gain.exponentialRampToValueAtTime(0.0001, Math.max(0, t) + d);
  src.connect(hp).connect(g).connect(dst);
  src.start(Math.max(0, t));
}
