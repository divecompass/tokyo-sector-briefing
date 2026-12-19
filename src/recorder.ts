// MediaRecorder による動画書き出し（WebGL 映像 + HUD + 出典クレジット + 音声）
import { drawHud, type HudState } from './hud';

export class Recorder {
  private canvas = document.createElement('canvas');
  private g = this.canvas.getContext('2d')!;
  private rec: MediaRecorder | null = null;
  private chunks: Blob[] = [];
  mime = '';
  get active() { return !!this.rec && this.rec.state === 'recording'; }

  static supported() {
    return typeof MediaRecorder !== 'undefined' && 'captureStream' in HTMLCanvasElement.prototype;
  }

  start(width: number, height: number, audio: MediaStream | null) {
    // 偶数サイズ・最大 1920px（エンコーダの制約）
    const s = Math.min(1, 1920 / width);
    this.canvas.width = Math.floor((width * s) / 2) * 2;
    this.canvas.height = Math.floor((height * s) / 2) * 2;
    const stream = this.canvas.captureStream(30);
    audio?.getAudioTracks().forEach((t) => stream.addTrack(t));
    const cands = [
      'video/mp4;codecs=avc1.640028,mp4a.40.2',
      'video/mp4;codecs=avc1,mp4a.40.2',
      'video/mp4',
      'video/webm;codecs=vp9,opus',
      'video/webm;codecs=vp8,opus',
      'video/webm',
    ];
    this.mime = cands.find((m) => MediaRecorder.isTypeSupported(m)) || '';
    this.chunks = [];
    this.rec = new MediaRecorder(stream, { mimeType: this.mime || undefined, videoBitsPerSecond: 12_000_000, audioBitsPerSecond: 192_000 });
    this.rec.ondataavailable = (e) => e.data.size && this.chunks.push(e.data);
    this.rec.start(500);
  }

  frame(src: HTMLCanvasElement, hud: HudState, log: string[]) {
    if (!this.active) return;
    const { width: w, height: h } = this.canvas;
    this.g.drawImage(src, 0, 0, w, h);
    drawHud(this.g, w, h, hud, log);
  }

  stop(): Promise<{ blob: Blob; ext: string }> {
    return new Promise((resolve) => {
      if (!this.rec) return resolve({ blob: new Blob(), ext: 'webm' });
      const r = this.rec;
      r.onstop = () => {
        const type = this.mime.split(';')[0] || 'video/webm';
        resolve({ blob: new Blob(this.chunks, { type }), ext: type.includes('mp4') ? 'mp4' : 'webm' });
        this.rec = null;
      };
      r.stop();
    });
  }
}
