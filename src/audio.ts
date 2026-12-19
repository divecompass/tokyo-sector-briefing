// Web Audio API による手続き生成 BGM（120BPM）・SE・地下ローパス
import { BPM, BAR, underAt, type Shot } from './sequence';

export class BriefingAudio {
  ctx: BaseAudioContext | null = null;
  private master!: GainNode;
  private music!: GainNode;
  private sfx!: GainNode;
  private lowpass!: BiquadFilterNode;
  private drone!: { osc: OscillatorNode[]; filter: BiquadFilterNode; gain: GainNode };
  private noiseBuf!: AudioBuffer;
  private nextBeatTime = 0;
  private beat = 0;
  private timer = 0;
  enabled = true;
  playing = false;
  streamDest: MediaStreamAudioDestinationNode | null = null;

  async init(given?: BaseAudioContext) {
    if (this.ctx) return;
    const ctx = given ?? new AudioContext();
    this.ctx = ctx;
    this.lowpass = ctx.createBiquadFilter();
    this.lowpass.type = 'lowpass';
    this.lowpass.frequency.value = 18000;
    this.lowpass.Q.value = 0.8;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    comp.attack.value = 0.005;
    comp.release.value = 0.15;
    // 書き出し時のピーク対策（-1 dBTP 付近を目安にした簡易リミッター）
    const limiter = ctx.createDynamicsCompressor();
    limiter.threshold.value = -2;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.001;
    limiter.release.value = 0.05;
    this.master = ctx.createGain();
    this.master.gain.value = 0.8;
    this.music = ctx.createGain();
    this.sfx = ctx.createGain();
    this.music.connect(this.lowpass);
    this.sfx.connect(this.lowpass);
    this.lowpass.connect(comp).connect(limiter).connect(this.master).connect(ctx.destination);
    if (typeof AudioContext !== 'undefined' && ctx instanceof AudioContext) {
      this.streamDest = ctx.createMediaStreamDestination();
      this.master.connect(this.streamDest);
    }

    const len = ctx.sampleRate * 1;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;

    // 低音ドローン（A1 + 5度 + デチューン）
    const dg = ctx.createGain();
    dg.gain.value = 0;
    const df = ctx.createBiquadFilter();
    df.type = 'lowpass';
    df.frequency.value = 220;
    df.Q.value = 6;
    const oscs = [55, 55.4, 82.4].map((f, i) => {
      const o = ctx.createOscillator();
      o.type = i === 2 ? 'triangle' : 'sawtooth';
      o.frequency.value = f;
      o.connect(df);
      o.start();
      return o;
    });
    const lfo = ctx.createOscillator();
    const lg = ctx.createGain();
    lfo.frequency.value = 0.07;
    lg.gain.value = 140;
    lfo.connect(lg).connect(df.frequency);
    lfo.start();
    df.connect(dg).connect(this.music);
    this.drone = { osc: oscs, filter: df, gain: dg };
  }

  async start() {
    await this.init();
    const ctx = this.ctx!;
    if (ctx.state !== 'running') await (ctx as AudioContext).resume();
    this.playing = true;
    this.beat = 0;
    this.nextBeatTime = ctx.currentTime + 0.05;
    this.drone.gain.gain.setTargetAtTime(this.enabled ? 0.22 : 0, ctx.currentTime, 0.8);
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.schedule(), 25);
  }

  stop() {
    this.playing = false;
    clearInterval(this.timer);
    if (this.ctx) this.drone.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.3);
  }

  setEnabled(on: boolean) {
    this.enabled = on;
    if (!this.ctx) return;
    this.master.gain.setTargetAtTime(on ? 0.8 : 0, this.ctx.currentTime, 0.05);
    if (on && this.playing) this.drone.gain.gain.setTargetAtTime(0.22, this.ctx.currentTime, 0.4);
  }

  /** 0=地上 1=地下：ローパスでくぐもらせる */
  setUnder(v: number, at?: number) {
    if (!this.ctx) return;
    const f = 18000 * Math.pow(420 / 18000, v);
    const t = at ?? this.ctx.currentTime;
    this.lowpass.frequency.setTargetAtTime(f, t, 0.08);
    this.lowpass.Q.setTargetAtTime(0.8 + v * 4, t, 0.1);
  }

  /** 音声時計（秒）。音声が無いときは null */
  now(): number | null {
    return this.ctx && this.ctx.state === 'running' ? this.ctx.currentTime : null;
  }

  private schedule(until?: number) {
    const ctx = this.ctx!;
    const spb = 60 / BPM;
    while (this.nextBeatTime < (until ?? ctx.currentTime + 0.12)) {
      const t = this.nextBeatTime;
      const b = this.beat;
      this.kick(t, b % 4 === 0 ? 1 : 0.75);
      this.hat(t + spb / 2, 0.18);
      if (b % 2 === 1) this.hat(t, 0.08);
      if (b % 4 === 2) this.snare(t, 0.22);
      if (b % 8 === 7) this.hat(t + spb * 0.75, 0.12);
      this.bass(t, b);
      this.nextBeatTime += spb;
      this.beat++;
    }
  }

  private kick(t: number, v: number) {
    const ctx = this.ctx!;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.setValueAtTime(140, t);
    o.frequency.exponentialRampToValueAtTime(38, t + 0.18);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.9 * v, t + 0.005);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.42);
    o.connect(g).connect(this.music);
    o.start(t);
    o.stop(t + 0.45);
  }

  private hat(t: number, v: number) {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = 7500;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    s.connect(f).connect(g).connect(this.music);
    s.start(t);
    s.stop(t + 0.06);
  }

  private snare(t: number, v: number) {
    const ctx = this.ctx!;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.value = 1800;
    f.Q.value = 0.7;
    const g = ctx.createGain();
    g.gain.setValueAtTime(v, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);
    s.connect(f).connect(g).connect(this.music);
    s.start(t);
    s.stop(t + 0.25);
  }

  private bass(t: number, b: number) {
    const ctx = this.ctx!;
    const notes = [55, 55, 65.4, 49];
    const f = notes[Math.floor(b / 8) % notes.length];
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = f;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(600, t + 0.25);
    lp.frequency.exponentialRampToValueAtTime(120, t + 0.48);
    const g = ctx.createGain();
    const st = t + 0.25; // 裏拍
    g.gain.setValueAtTime(0.0001, st);
    g.gain.exponentialRampToValueAtTime(0.16, st + 0.01);
    g.gain.exponentialRampToValueAtTime(0.0001, st + 0.22);
    o.connect(lp).connect(g).connect(this.music);
    o.start(st);
    o.stop(st + 0.25);
  }

  /** スキャン波 SE（下降スイープ） */
  scan(at?: number) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = at ?? ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(2400, t);
    o.frequency.exponentialRampToValueAtTime(180, t + 0.9);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(0.08, t + 0.02);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
    o.connect(g).connect(this.sfx);
    o.start(t);
    o.stop(t + 1.05);
  }

  /** カット切替のホワイトノイズ・ライザー＋ロック音 */
  cut(at?: number) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = at ?? ctx.currentTime;
    const s = ctx.createBufferSource();
    s.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = 'bandpass';
    f.frequency.setValueAtTime(600, t);
    f.frequency.exponentialRampToValueAtTime(6000, t + 0.25);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.2, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.3);
    s.connect(f).connect(g).connect(this.sfx);
    s.start(t);
    s.stop(t + 0.32);
    this.beep(t + 0.08, 1320, 0.05);
    this.beep(t + 0.16, 1760, 0.05);
  }

  beep(t?: number, freq = 1200, dur = 0.06) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, st = t ?? ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'square';
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05, st);
    g.gain.exponentialRampToValueAtTime(0.0001, st + dur);
    o.connect(g).connect(this.sfx);
    o.start(st);
    o.stop(st + dur + 0.01);
  }

  /** 終結音 */
  end(at?: number) {
    if (!this.ctx || !this.enabled) return;
    const ctx = this.ctx, t = at ?? ctx.currentTime;
    [110, 164.8, 220].forEach((fq) => {
      const o = ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.value = fq;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.06, t + 0.05);
      g.gain.exponentialRampToValueAtTime(0.0001, t + 2.5);
      o.connect(g).connect(this.sfx);
      o.start(t);
      o.stop(t + 2.6);
    });
  }

  /** 書き出し用：シーケンス全体の音を OfflineAudioContext で一括生成する（実時間を待たない） */
  static async renderOffline(shots: Shot[], opts: { scan?: boolean; tail?: number; sampleRate?: number } = {}): Promise<AudioBuffer> {
    const total = shots.reduce((a, s) => a + s.duration, 0);
    const tail = opts.tail ?? 2.6;
    const sr = opts.sampleRate ?? 48000;
    const ctx = new OfflineAudioContext(2, Math.ceil((total + tail) * sr), sr);
    const a = new BriefingAudio();
    await a.init(ctx);
    a.playing = true;
    a.beat = 0;
    a.nextBeatTime = 0.05;
    a.master.gain.value = 0.7; // 書き出しはピークに余裕を持たせる
    a.drone.gain.gain.setTargetAtTime(0.22, 0, 0.8);
    a.schedule(total);
    let acc = 0;
    for (const s of shots) {
      a.cut(acc);
      // 地下ローパスは 0.1 秒刻みでなぞる
      for (let t = 0; t < s.duration; t += 0.1) a.setUnder(underAt(s.kind, t / s.duration), acc + t);
      if (opts.scan !== false) for (let b = BAR; b < s.duration; b += BAR) a.scan(acc + b);
      acc += s.duration;
    }
    a.drone.gain.gain.setTargetAtTime(0, total, 0.3);
    a.end(total);
    return ctx.startRendering();
  }
}

/** AudioBuffer → 16bit PCM WAV */
export function encodeWav(buf: AudioBuffer): Blob {
  const ch = buf.numberOfChannels, n = buf.length, sr = buf.sampleRate;
  const out = new DataView(new ArrayBuffer(44 + n * ch * 2));
  const w = (o: number, str: string) => { for (let i = 0; i < str.length; i++) out.setUint8(o + i, str.charCodeAt(i)); };
  w(0, 'RIFF'); out.setUint32(4, 36 + n * ch * 2, true); w(8, 'WAVE'); w(12, 'fmt ');
  out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, ch, true);
  out.setUint32(24, sr, true); out.setUint32(28, sr * ch * 2, true); out.setUint16(32, ch * 2, true); out.setUint16(34, 16, true);
  w(36, 'data'); out.setUint32(40, n * ch * 2, true);
  const data = Array.from({ length: ch }, (_, c) => buf.getChannelData(c));
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < ch; c++) { const v = Math.max(-1, Math.min(1, data[c][i])); out.setInt16(o, v < 0 ? v * 0x8000 : v * 0x7fff, true); o += 2; }
  return new Blob([out.buffer], { type: 'audio/wav' });
}
