// 四隅のテレメトリ HUD（DOM）と、動画書き出し用の Canvas 描画
export interface Lock { x: number; y: number; visible: boolean; label: string; sub: string; role?: string }

export interface HudState {
  tl: string[];
  tr: string[];
  br: string[];
  heading: number; // 度
  altNorm: number; // 0..1 高度インジケーター
  depth: number; // m（負=地下）
  /** role は色分け用：school=オレンジ（学校の目印）、station=赤（駅の目印）、route=緑（通学路） */
  locks: Lock[];
  /** 鉄道・川の名前（画面座標） */
  tags: { x: number; y: number; text: string; color: string }[];
  credits: string[];
  layers: string[];
  /** 左上の大きなターゲット表示。画面中央のロック表示と同じ対象を指す */
  target: { kicker: string; en: string; ja: string; sub: string; shot: string; role?: string } | null;
}

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;

export class Hud {
  private tl = $('#hud-tl');
  private tgt = $('#hud-target');
  private tgtEn = $('#tgt-en');
  private tgtJa = $('#tgt-ja');
  private tgtShot = $('#tgt-shot');
  private tgtKicker = $('#tgt-kicker');
  private tgtSub = $('#tgt-sub');
  private tr = $('#hud-tr');
  private br = $('#hud-br-text');
  private credits = $('#credits');
  private compass = $('#compass-needle');
  private altBar = $('#alt-fill');
  private altLabel = $('#alt-label');
  private locks: HTMLElement[] = [$('#lock')];
  private tagBox = $('#tags');
  private tagEls: HTMLElement[] = [];
  private logEl = $('#log');
  private logLines: string[] = [];
  private creditLines: string[] = [];

  constructor() {
    // 出典クレジットは消去不可：DOM から消されたり隠されたりしたら即座に復元する
    const guard = new MutationObserver(() => this.ensureCredits());
    guard.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['style', 'class', 'hidden'] });
  }

  setCredits(lines: string[]) {
    this.creditLines = lines;
    this.renderCredits();
  }
  private renderCredits() {
    const html = this.creditLines.map((l) => `<div>${esc(l)}</div>`).join('');
    if (this.credits.innerHTML !== html) this.credits.innerHTML = html;
  }
  private ensureCredits() {
    let c = document.getElementById('credits');
    if (!c) {
      c = document.createElement('div');
      c.id = 'credits';
      document.getElementById('hud-br')?.appendChild(c) ?? document.body.appendChild(c);
      this.credits = c;
      this.renderCredits();
    }
    if (c.hidden) c.hidden = false;
    if (c.style.display === 'none' || c.style.visibility === 'hidden' || c.style.opacity === '0') c.removeAttribute('style');
    if (!c.innerHTML.trim() && this.creditLines.length) this.renderCredits();
  }

  log(msg: string) {
    const t = new Date();
    const ts = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    this.logLines.push(`[${ts}] ${msg}`);
    if (this.logLines.length > 9) this.logLines.shift();
    this.logEl.textContent = this.logLines.join('\n');
  }
  clearLog() { this.logLines = []; this.logEl.textContent = ''; }
  get logText() { return this.logLines; }

  update(s: HudState) {
    setText(this.tl, s.tl.join('\n'));
    this.tgt.hidden = !s.target;
    if (s.target) {
      if (this.tgtEn.textContent !== s.target.en || this.tgtKicker.textContent !== s.target.kicker) {
        // 対象が変わったときだけ、ロックオン風に一瞬光らせる
        this.tgt.classList.remove('acquire');
        void this.tgt.offsetWidth;
        this.tgt.classList.add('acquire');
      }
      setRole(this.tgt, s.target.role);
      setText(this.tgtEn, s.target.en);
      setText(this.tgtJa, s.target.ja);
      setText(this.tgtKicker, s.target.kicker);
      setText(this.tgtSub, s.target.sub);
      this.tgtSub.hidden = !s.target.sub;
      setText(this.tgtShot, s.target.shot ? `SHOT ${s.target.shot}` : '');
    }
    setText(this.tr, s.tr.join('\n'));
    setText(this.br, s.br.join('\n'));
    this.compass.style.transform = `rotate(${-s.heading}deg)`;
    this.altBar.style.height = `${Math.round(Math.min(Math.max(s.altNorm, 0), 1) * 100)}%`;
    setText(this.altLabel, s.depth < 0 ? `DEPTH ${s.depth.toFixed(0)}m` : `ALT ${s.depth.toFixed(0)}m`);
    const shown = s.locks.filter((l) => l.visible);
    while (this.locks.length < shown.length) {
      const el = this.locks[0].cloneNode(true) as HTMLElement;
      el.removeAttribute('id');
      this.locks[0].after(el);
      this.locks.push(el);
    }
    this.locks.forEach((el, i) => {
      const l = shown[i];
      if (!l) { el.style.display = 'none'; return; }
      el.style.display = 'block';
      el.style.transform = `translate(${l.x}px, ${l.y}px)`;
      setRole(el, l.role);
      setText(el.querySelector('.lock-label') as HTMLElement, l.label);
      setText(el.querySelector('.lock-sub') as HTMLElement, l.sub);
    });
    while (this.tagEls.length < s.tags.length) {
      const el = document.createElement('div');
      el.className = 'tag';
      this.tagBox.appendChild(el);
      this.tagEls.push(el);
    }
    this.tagEls.forEach((el, i) => {
      const t = s.tags[i];
      if (!t) { el.style.display = 'none'; return; }
      el.style.display = 'block';
      el.style.transform = `translate(${Math.round(t.x)}px, ${Math.round(t.y)}px) translate(-50%, -50%)`;
      if (el.style.getPropertyValue('--tc') !== t.color) el.style.setProperty('--tc', t.color);
      setText(el, t.text);
    });
  }
}

/** 目印の色（地図上の柱・円・ルートと同じ色） */
export const LOCK_COLORS: Record<string, { line: string; text: string; sub: string }> = {
  school: { line: '#f59e0b', text: '#ffb84d', sub: 'rgba(255,220,170,0.9)' },
  station: { line: '#ff3b30', text: '#ff6b5e', sub: 'rgba(255,200,190,0.85)' },
  route: { line: '#3dff5a', text: '#8dff9a', sub: 'rgba(200,255,205,0.9)' },
};
function setRole(el: HTMLElement, role?: string) {
  const r = role && LOCK_COLORS[role] ? role : 'station';
  if (el.dataset.role !== r) el.dataset.role = r;
}
function setText(el: HTMLElement, t: string) { if (el.textContent !== t) el.textContent = t; }
function esc(s: string) { return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`); }

/** 書き出し用：HUD をそのまま 2D Canvas に描く（DOM は動画に写らないため） */
export function drawHud(g: CanvasRenderingContext2D, w: number, h: number, s: HudState, logLines: string[]) {
  const k = h / 720;
  const pad = 22 * k;
  const fs = Math.round(13 * k);
  g.save();
  g.textBaseline = 'top';
  g.font = `${fs}px "Share Tech Mono", "Noto Sans JP", monospace`;
  g.shadowColor = 'rgba(0,240,255,0.6)';
  g.shadowBlur = 6 * k;
  const lh = fs * 1.45;
  const cyan = '#7df9ff';
  // 四隅のブラケット
  g.strokeStyle = 'rgba(0,240,255,0.55)';
  g.lineWidth = 1.5 * k;
  const L = 28 * k, m = 12 * k;
  for (const [x, y, sx, sy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]] as const) {
    g.beginPath(); g.moveTo(x, y + sy * L); g.lineTo(x, y); g.lineTo(x + sx * L, y); g.stroke();
  }
  g.fillStyle = cyan;
  g.textAlign = 'left';
  let ty = pad;
  if (s.target) {
    g.fillStyle = '#f59e0b';
    g.font = `${Math.round(11 * k)}px "Share Tech Mono", monospace`;
    g.fillText(`${s.target.kicker}${s.target.shot ? '   SHOT ' + s.target.shot : ''}`, pad + 10 * k, ty);
    ty += 16 * k;
    g.fillStyle = '#ffffff';
    g.shadowBlur = 14 * k;
    const big = Math.round(34 * k);
    g.font = `${big}px "Share Tech Mono", "Noto Sans JP", monospace`;
    g.fillText(s.target.en, pad + 10 * k, ty);
    const wEn = g.measureText(s.target.en).width;
    if (s.target.ja) {
      g.font = `700 ${Math.round(20 * k)}px "Noto Sans JP", sans-serif`;
      g.fillStyle = '#7df9ff';
      g.fillText(s.target.ja, pad + 10 * k + wEn + 14 * k, ty + big * 0.38);
    }
    let barH = 16 * k + big;
    if (s.target.sub) {
      g.font = `700 ${Math.round(15 * k)}px "Noto Sans JP", sans-serif`;
      g.fillStyle = '#ffd38a';
      g.fillText(s.target.sub, pad + 10 * k, ty + big + 8 * k);
      barH += 26 * k;
    }
    g.fillStyle = '#f59e0b';
    g.shadowBlur = 0;
    g.fillRect(pad, pad + 2 * k, 3 * k, barH);
    g.shadowBlur = 6 * k;
    ty += barH - 6 * k;
    g.font = `${fs}px "Share Tech Mono", "Noto Sans JP", monospace`;
    g.fillStyle = cyan;
  }
  s.tl.forEach((l, i) => g.fillText(l, pad, ty + i * lh));
  g.textAlign = 'right';
  s.tr.forEach((l, i) => g.fillText(l, w - pad, pad + i * lh));
  // 左下：レイヤー状態とログ
  g.textAlign = 'left';
  g.fillStyle = 'rgba(125,249,255,0.75)';
  const bl = [...logLines.slice(-3), s.layers.join('  ')];
  bl.forEach((l, i) => g.fillText(l, pad, h - pad - (bl.length - i) * lh));
  // 右下：テキスト＋コンパス＋クレジット
  g.textAlign = 'right';
  g.fillStyle = cyan;
  const cfs = Math.round(11 * k);
  const credH = s.credits.length * cfs * 1.4;
  s.br.forEach((l, i) => g.fillText(l, w - pad - 70 * k, h - pad - credH - 8 * k - (s.br.length - i) * lh));
  const cx = w - pad - 28 * k, cy = h - pad - credH - 8 * k - 30 * k, r = 24 * k;
  g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
  g.save(); g.translate(cx, cy); g.rotate((-s.heading * Math.PI) / 180);
  g.beginPath(); g.moveTo(0, -r + 4 * k); g.lineTo(5 * k, 0); g.lineTo(-5 * k, 0); g.closePath();
  g.fillStyle = '#ff3b30'; g.fill(); g.restore();
  g.font = `${cfs}px "Noto Sans JP", sans-serif`;
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(220,240,255,0.92)';
  s.credits.forEach((l, i) => g.fillText(l, w - pad, h - pad - (s.credits.length - i) * cfs * 1.4));
  // 鉄道・川の名前
  g.font = `600 ${Math.round(11 * k)}px "Noto Sans JP", sans-serif`;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  for (const t of s.tags) {
    g.shadowColor = '#000'; g.shadowBlur = 4 * k;
    g.fillStyle = t.color;
    g.fillText(t.text, t.x, t.y);
  }
  g.textBaseline = 'top';
  g.shadowBlur = 6 * k;
  // ターゲットロック
  for (const lk of s.locks) {
    if (!lk.visible) continue;
    const { x, y } = lk;
    const b = 34 * k, c = 12 * k;
    const lc = LOCK_COLORS[lk.role ?? ''] ?? LOCK_COLORS.station;
    g.strokeStyle = lc.line;
    g.lineWidth = 2 * k;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      g.beginPath(); g.moveTo(x + sx * b, y + sy * (b - c)); g.lineTo(x + sx * b, y + sy * b); g.lineTo(x + sx * (b - c), y + sy * b); g.stroke();
    }
    g.font = `${fs}px "Share Tech Mono", "Noto Sans JP", monospace`;
    g.textAlign = 'left';
    g.fillStyle = lc.text;
    g.fillText(lk.label, x + b + 8 * k, y - b);
    g.fillStyle = lc.sub;
    g.fillText(lk.sub, x + b + 8 * k, y - b + lh);
  }
  g.restore();
}
