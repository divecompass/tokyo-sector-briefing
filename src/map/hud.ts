// 計器（HUD）を 1920×1080 のキャンバスに描く。英大文字・等幅・板を敷かない（Recipe 06）。
// 読みにくい文字の背後は、地図側だけを局所的に暗く落とす（放射グラデーション）。
// 強調色（橙）は 1 画面 4 か所まで：accent() が数え、5 か所目からは白で描く（Recipe 05）。
import { PALETTE } from './materials';
import type { Aerial } from './aerial';

export const W = 1920, H = 1080;
const FONT = "'Share Tech Mono', ui-monospace, monospace";
const JP = "'Noto Sans JP', sans-serif";

export interface Label { x: number; y: number; text: string; sub?: string; accent?: boolean; lock?: boolean; size?: number; jp?: string }
export interface Waypoint { label: string; jp?: string; status: 'CLEAR' | 'LOCK' | '----' }
export interface HudFrame {
  t: number; frame: number;
  phase: string; op: string; vision: string;
  src: string[];
  tel: string[]; // 右上のテレメトリ（実測値）
  scale: { kind: 'ALT' | 'DEPTH'; value: number; max: number; note: string };
  waypoints: Waypoint[];
  cam: { rng: number; tilt: number; hdg: number };
  rx: string; rxT: number; // 通信ログ（英語）と表示開始からの秒
  sub?: { text: string; t: number; a?: number }; // 日本語字幕（ナレーション）と表示開始からの秒・濃さ（計器を畳んだあとも出せる）
  labels: Label[];
  title?: { a: number; lines: string[]; jp?: string };
  fold: number; // 1=全部表示 0=計器を畳み終えた
  sceneAccents?: number; // 3D 側で使っている強調色の数（通学路など）
  dash?: Dash; dashT?: number;
  /** 「Found it.」の紹介場面（目標の学校：大きな名前・SPECTRAL ID の窓・TGT LOCK の行） */
  objective?: {
    t: number; a: number; en: string; address: string; code: string; src: string;
    /** いまのページの判子（MUST TRY のような枠つきの文字） */
    stamp?: { text: string; t: number; k: number }; stamps?: string[]; seed?: number;
    aerial: Aerial | null; views: HTMLCanvasElement[]; radar: number[]; radarLabels: string[];
    contour: [number, number, number, number][]; contourR: number;
    site: { k: string; v: number; max: number; unit: string }[]; waypoints: Waypoint[];
  };
  /** 画面左のパネルに計器の文字を出すとき（地図の上には目印と字幕だけ描く） */
  panel?: boolean;
  chart?: { a: number; rows: { name: string; jp: string; v: number; target?: boolean; top?: boolean }[]; title: string };
}

export interface Dash {
  title: string; jp: string;
  views: HTMLCanvasElement[]; // 真上・斜め・寄り
  edge: HTMLCanvasElement;
  hist: number[]; palette: string[];
  heights: number[]; // 建物の高さの度数（10m 刻み）
  radar: number[]; radarLabels: string[];
  riders: { name: string; v: number; d: number }[];
  profile: number[]; profileLen: number;
  contour: [number, number, number, number][]; contourR: number;
  cloud: [number, number][];
  thermal: { n: number; v: number[] };
  density: { r: number; n: number }[];
  card: [string, string][];
}

let accentUsed = 0;
function accent() { return accentUsed++ < 4 ? PALETTE.accent : PALETTE.line; }

function shade(g: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, a = 0.7) {
  // 文字の背後の地図だけを暗くする（枠・板は描かない）
  const r = Math.max(w, h) * 0.75;
  const gr = g.createRadialGradient(x, y, 0, x, y, r);
  gr.addColorStop(0, `rgba(0,0,0,${a})`);
  gr.addColorStop(1, 'rgba(0,0,0,0)');
  g.save();
  g.translate(x, y); g.scale(1, h / Math.max(w, h) * 1.6); g.translate(-x, -y);
  g.fillStyle = gr;
  g.fillRect(x - r, y - r, r * 2, r * 2);
  g.restore();
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, size = 18, color: string = PALETTE.line, align: CanvasTextAlign = 'left', a = 1) {
  g.font = `${size}px ${FONT}`;
  g.textAlign = align;
  g.textBaseline = 'alphabetic';
  g.globalAlpha = a;
  g.fillStyle = color;
  g.fillText(s, x, y);
  g.globalAlpha = 1;
}
function jp(g: CanvasRenderingContext2D, s: string, x: number, y: number, size = 16, color: string = PALETTE.dim, align: CanvasTextAlign = 'left', a = 1) {
  g.font = `${size}px ${JP}`;
  g.textAlign = align;
  g.globalAlpha = a;
  g.fillStyle = color;
  g.fillText(s, x, y);
  g.globalAlpha = 1;
}

const pad2 = (n: number) => String(Math.round(n)).padStart(2, '0');
export const fmtInt = (n: number) => Math.round(n).toLocaleString('en-US');

export function drawHud(g: CanvasRenderingContext2D, f: HudFrame) {
  accentUsed = f.sceneAccents ?? 0;
  g.clearRect(0, 0, W, H);
  if (f.dash) drawDash(g, f.dash, f.dashT ?? 0, f);
  const obj = !!f.objective && f.objective.a > 0.5;
  if (f.objective && f.objective.a > 0) drawObjective(g, f.objective, f.frame);
  const A = f.fold;
  // ---- 地図上のラベル ----
  if (!f.dash && !obj)
    for (const l of f.labels) {
      const size = l.size ?? 17;
      g.font = `${size}px ${FONT}`;
      const w = g.measureText(l.text).width;
      shade(g, l.x + 14 + w / 2, l.y - 4, w + 40, 46, 0.55 * A);
      const c = l.accent ? accent() : PALETTE.line;
      g.globalAlpha = A;
      g.strokeStyle = c; g.lineWidth = 1.5;
      if (l.lock) {
        const s = 22;
        for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
          g.beginPath();
          g.moveTo(l.x + sx * s, l.y + sy * (s - 8)); g.lineTo(l.x + sx * s, l.y + sy * s); g.lineTo(l.x + sx * (s - 8), l.y + sy * s);
          g.stroke();
        }
      } else {
        g.beginPath(); g.arc(l.x, l.y, 3, 0, Math.PI * 2); g.fillStyle = c; g.fill();
      }
      g.beginPath(); g.moveTo(l.x + 6, l.y - 6); g.lineTo(l.x + 12, l.y - 12); g.stroke();
      g.globalAlpha = 1;
      text(g, l.text, l.x + 14, l.y - 14, size, c, 'left', A);
      if (l.jp) jp(g, l.jp, l.x + 14 + w + 10, l.y - 14, size - 3, PALETTE.dim, 'left', A);
      if (l.sub) text(g, l.sub, l.x + 14, l.y + 6, size - 4, PALETTE.dim, 'left', A);
    }

  // ---- タイトル ----
  if (f.title && f.title.a > 0) {
    const a = f.title.a;
    shade(g, W / 2, H / 2 - 20, 900, 260, 0.75 * a);
    text(g, f.title.lines[0], W / 2, H / 2 - 30, 76, PALETTE.line, 'center', a);
    if (f.title.jp) jp(g, f.title.jp, W / 2, H / 2 + 12, 20, PALETTE.dim, 'center', a);
    f.title.lines.slice(1).forEach((s, i) => text(g, s, W / 2, H / 2 + 52 + i * 30, 20, i === 0 ? PALETTE.pale : PALETTE.dim, 'center', a));
  }

  if (A <= 0) { drawSub(g, f); return; }
  const M = 44;
  if (f.panel) {
    drawSub(g, f);
    if (f.chart && f.chart.a > 0 && !f.dash) drawChart(g, f.chart);
    return;
  }
  if (obj) {
    // 紹介場面：計器は紹介の画面が持つので、字幕と通信ログだけ
    const subH = drawSub(g, f);
    if (f.rx) text(g, `■ RX  ${f.rx.slice(0, Math.floor(f.rxT * 48))}`, W / 2, H - M - 8 - subH, 17, PALETTE.pale, 'center', A);
    return;
  }
  if (f.dash) {
    // 解析画面：四隅の計器は畳み、出典と字幕だけ残す
    f.src.forEach((s, i) => text(g, s, W / 2, M + 10 + i * 22, 15, PALETTE.dim, 'center', A));
    const subH = drawSub(g, f);
    if (f.rx) text(g, `■ RX  ${f.rx.slice(0, Math.floor(f.rxT * 48))}`, W / 2, H - M - 8 - subH, 17, PALETTE.pale, 'center', A);
    return;
  }
  // ---- 左上：フェーズ・作戦コード・ビジョン ----
  shade(g, M + 160, M + 40, 380, 110, 0.5 * A);
  g.globalAlpha = A; g.fillStyle = accent(); g.fillRect(M, M + 2, 10, 26); g.globalAlpha = 1;
  text(g, f.phase, M + 22, M + 26, 30, PALETTE.line, 'left', A);
  text(g, `OP ${f.op}`, M, M + 58, 17, PALETTE.pale, 'left', A);
  text(g, `// VISION ${f.vision}`, M, M + 82, 17, PALETTE.dim, 'left', A);

  // ---- 上端中央：出典 ----
  f.src.forEach((s, i) => {
    g.font = `15px ${FONT}`;
    const w = g.measureText(s).width;
    shade(g, W / 2, M + 4 + i * 22, w + 60, 30, 0.6 * A);
    text(g, s, W / 2, M + 10 + i * 22, 15, i ? PALETTE.dim : PALETTE.line, 'center', A);
  });

  // ---- 右上：時刻・テレメトリ・高度/深度スケール ----
  const rx = W - M - 46;
  shade(g, rx - 140, M + 70, 340, 200, 0.5 * A);
  text(g, 'JST --:--:--', rx, M + 26, 26, PALETTE.line, 'right', A);
  f.tel.forEach((s, i) => text(g, s, rx, M + 56 + i * 23, 16, i ? PALETTE.dim : PALETTE.pale, 'right', A));
  {
    const x = W - M - 14, y0 = M + 10, h = 300;
    g.globalAlpha = A;
    g.strokeStyle = PALETTE.dim; g.lineWidth = 1;
    g.beginPath(); g.moveTo(x, y0); g.lineTo(x, y0 + h); g.stroke();
    for (let i = 0; i <= 10; i++) { g.beginPath(); g.moveTo(x - (i % 5 ? 5 : 10), y0 + (h * i) / 10); g.lineTo(x, y0 + (h * i) / 10); g.stroke(); }
    const v = Math.min(1, Math.max(0, f.scale.value / f.scale.max));
    const yy = f.scale.kind === 'ALT' ? y0 + h * (1 - v) : y0 + h * v;
    g.fillStyle = PALETTE.line;
    g.beginPath(); g.moveTo(x - 4, yy); g.lineTo(x - 16, yy - 6); g.lineTo(x - 16, yy + 6); g.fill();
    g.globalAlpha = 1;
    text(g, f.scale.kind, x, y0 + h + 22, 15, PALETTE.pale, 'right', A);
    text(g, f.scale.note, x, y0 + h + 42, 13, PALETTE.dim, 'right', A);
  }

  // ---- 左下：ウェイポイント ----
  {
    const y0 = H - M - f.waypoints.length * 24 - 60; // 下の日本語字幕とぶつからないように上げる
    shade(g, M + 200, y0 + f.waypoints.length * 12, 460, f.waypoints.length * 24 + 60, 0.5 * A);
    text(g, 'WAYPOINTS', M, y0 - 12, 15, PALETTE.pale, 'left', A);
    f.waypoints.forEach((w, i) => {
      const y = y0 + 14 + i * 24;
      text(g, '--:--:--', M, y, 15, PALETTE.dim, 'left', A);
      text(g, w.label, M + 96, y, 16, PALETTE.line, 'left', A);
      g.font = `16px ${FONT}`;
      const lw = g.measureText(w.label).width;
      if (w.jp) jp(g, w.jp, M + 104 + lw, y, 14, PALETTE.dim, 'left', A);
      text(g, w.status, M + 430, y, 15, w.status === 'LOCK' ? PALETTE.line : PALETTE.dim, 'right', A);
    });
  }

  // ---- 右下：カメラ ----
  shade(g, W - M - 110, H - M - 40, 280, 110, 0.5 * A);
  text(g, `RNG ${f.cam.rng >= 10000 ? (f.cam.rng / 1000).toFixed(1) + 'KM' : fmtInt(f.cam.rng) + 'M'}`, W - M, H - M - 56, 17, PALETTE.line, 'right', A);
  text(g, `TILT ${pad2(f.cam.tilt)}°`, W - M, H - M - 32, 17, PALETTE.line, 'right', A);
  text(g, `HDG ${String(Math.round(((f.cam.hdg % 360) + 360) % 360)).padStart(3, '0')}°`, W - M, H - M - 8, 17, PALETTE.line, 'right', A);

  // ---- 下部中央：日本語字幕（ナレーション）。打ち出さずにふわっと出す ----
  const subH = drawSub(g, f);
  // ---- その上：通信ログ（英語・打ち出し） ----
  if (f.rx) {
    const n = Math.min(f.rx.length, Math.floor(f.rxT * 48));
    const s = `■ RX  ${f.rx.slice(0, n)}${n < f.rx.length && f.frame % 8 < 4 ? '_' : ''}`;
    g.font = `20px ${FONT}`;
    const w = g.measureText(`■ RX  ${f.rx}`).width;
    const y = H - M - 8 - subH;
    shade(g, W / 2, y - 6, w + 80, 46, 0.6 * A);
    text(g, s, W / 2 - w / 2, y, subH ? 17 : 20, subH ? PALETTE.pale : PALETTE.line, 'left', A);
  }

  // ---- エピローグのグラフ ----
  if (f.chart && f.chart.a > 0) drawChart(g, f.chart);
}

/** 日本語字幕（下部中央）。描いた高さ（RX 行をその上に置くため）を返す */
function drawSub(g: CanvasRenderingContext2D, f: HudFrame) {
  if (!f.sub || !f.sub.text) return 0;
  const a = Math.min(1, f.sub.t / 0.25) * (f.sub.a ?? 1);
  if (a <= 0) return 0;
  const size = 34, y = H - 58;
  g.font = `700 ${size}px ${JP}`;
  const w = g.measureText(f.sub.text).width;
  shade(g, W / 2, y - 12, w + 160, 70, 0.8 * a);
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.globalAlpha = a;
  g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,0.85)';
  g.strokeText(f.sub.text, W / 2, y);
  g.fillStyle = '#f4f7fa';
  g.fillText(f.sub.text, W / 2, y);
  g.globalAlpha = 1;
  return 52;
}

function drawChart(g: CanvasRenderingContext2D, c: NonNullable<HudFrame['chart']>) {
  const x0 = W - 760, y0 = 300, bw = 420, rh = 34;
  const max = Math.max(...c.rows.map((r) => r.v));
  shade(g, x0 + 260, y0 + (c.rows.length * rh) / 2, 700, c.rows.length * rh + 160, 0.7 * c.a);
  text(g, c.title, x0, y0 - 24, 18, PALETTE.pale, 'left', c.a);
  c.rows.forEach((r, i) => {
    const y = y0 + i * rh;
    const p = Math.min(1, Math.max(0, c.a * 1.6 - i * 0.05));
    const col = r.target ? accent() : r.top ? PALETTE.line : PALETTE.dim;
    text(g, r.name, x0, y + 20, 16, col, 'left', c.a);
    g.globalAlpha = c.a;
    g.fillStyle = col;
    g.fillRect(x0 + 130, y + 8, (bw * r.v * p) / max, r.target || r.top ? 14 : 8);
    g.globalAlpha = 1;
    text(g, String(r.v), x0 + 140 + (bw * r.v * p) / max, y + 21, 15, col, 'left', c.a);
  });
}

// ---------------- オチ：解析ウィンドウ 15 枚（Recipe 12） ----------------
function drawDash(g: CanvasRenderingContext2D, d: Dash, t: number, f: HudFrame) {
  g.fillStyle = PALETTE.bg;
  g.globalAlpha = Math.min(1, t * 4);
  g.fillRect(0, 0, W, H);
  g.globalAlpha = 1;
  const cols = 5, rows = 3, mx = 40, top = 150, gap = 14;
  const cw = (W - mx * 2 - gap * (cols - 1)) / cols, ch = (H - top - 120 - gap * (rows - 1)) / rows;
  const wins: [string, (x: number, y: number, w: number, h: number, p: number) => void][] = [
    ['VIEW 01 // TOP', (x, y, w, h) => img(g, d.views[0], x, y, w, h)],
    ['VIEW 02 // OBLIQUE', (x, y, w, h) => img(g, d.views[1], x, y, w, h)],
    ['VIEW 03 // CLOSE', (x, y, w, h) => img(g, d.views[2], x, y, w, h)],
    ['EDGE EXTRACT // SOBEL', (x, y, w, h) => img(g, d.edge, x, y, w, h)],
    ['LUMA HISTOGRAM', (x, y, w, h, p) => bars(g, d.hist, x, y, w, h, p, false)],
    ['PALETTE // VIEW 02', (x, y, w, h, p) => {
      d.palette.forEach((c, i) => { const bw = w / d.palette.length; g.globalAlpha = p; g.fillStyle = c; g.fillRect(x + i * bw + 2, y + 10, bw - 4, h - 44); g.globalAlpha = 1; text(g, c.toUpperCase(), x + i * bw + bw / 2, y + h - 12, 11, PALETTE.dim, 'center'); });
    }],
    ['BLDG HEIGHT // 10M BIN', (x, y, w, h, p) => { bars(g, d.heights, x, y, w, h - 16, p, true); text(g, `N=${fmtInt(d.heights.reduce((a, b) => a + b, 0))}`, x + w, y + h - 2, 12, PALETTE.dim, 'right'); }],
    ['POP RADAR // 500M MESH', (x, y, w, h, p) => radar(g, d.radar, d.radarLabels, x, y, w, h, p)],
    ['RIDERSHIP // S12 2023', (x, y, w, h, p) => {
      const max = Math.max(...d.riders.map((r) => r.v), 1);
      d.riders.forEach((r, i) => {
        const yy = y + 8 + i * ((h - 10) / d.riders.length);
        jp(g, r.name, x, yy + 14, 13, PALETTE.line);
        g.globalAlpha = p; g.fillStyle = PALETTE.pale; g.fillRect(x + 92, yy + 4, ((w - 170) * r.v) / max * p, 10); g.globalAlpha = 1;
        text(g, fmtInt(r.v), x + w, yy + 14, 12, PALETTE.dim, 'right');
      });
    }],
    ['SURFACE ELEV // JOURNEY', (x, y, w, h, p) => {
      const pr = d.profile; if (pr.length < 2) return;
      const mn = Math.min(...pr), mxv = Math.max(...pr, mn + 1);
      g.strokeStyle = PALETTE.line; g.lineWidth = 1.5; g.beginPath();
      const n = Math.max(2, Math.floor(pr.length * p));
      for (let i = 0; i < n; i++) { const xx = x + (w * i) / (pr.length - 1), yy = y + h - 20 - ((pr[i] - mn) / (mxv - mn)) * (h - 40); i ? g.lineTo(xx, yy) : g.moveTo(xx, yy); }
      g.stroke();
      text(g, `${fmtInt(d.profileLen)}M  Δ${(mxv - mn).toFixed(1)}M`, x + w, y + h - 2, 12, PALETTE.dim, 'right');
    }],
    ['CONTOUR // GSI DEM', (x, y, w, h, p) => {
      g.strokeStyle = PALETTE.pale; g.lineWidth = 1; g.globalAlpha = 0.8 * p; g.beginPath();
      const s = Math.min(w, h) / (2 * d.contourR);
      for (const [a, b, c2, e] of d.contour) { g.moveTo(x + w / 2 + a * s, y + h / 2 + b * s); g.lineTo(x + w / 2 + c2 * s, y + h / 2 + e * s); }
      g.stroke(); g.globalAlpha = 1;
      g.strokeStyle = PALETTE.line; g.beginPath(); g.arc(x + w / 2, y + h / 2, 4, 0, Math.PI * 2); g.stroke();
    }],
    ['POINT CLOUD // CROWD SIM', (x, y, w, h, p) => {
      g.fillStyle = PALETTE.line; g.globalAlpha = 0.7;
      const n = Math.floor(d.cloud.length * p);
      for (let i = 0; i < n; i++) g.fillRect(x + w / 2 + d.cloud[i][0] * w / 2, y + h / 2 + d.cloud[i][1] * h / 2, 1.5, 1.5);
      g.globalAlpha = 1;
    }],
    ['THERMAL // POP 5KM', (x, y, w, h, p) => {
      const n = d.thermal.n, mxv = Math.max(...d.thermal.v, 1);
      const cs = Math.min(w, h) / n;
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
        const v = d.thermal.v[j * n + i] / mxv;
        g.globalAlpha = p; g.fillStyle = thermalColor(v); g.fillRect(x + (w - cs * n) / 2 + i * cs, y + j * cs, cs - 1, cs - 1);
      }
      g.globalAlpha = 1;
    }],
    ['SCHOOL DENSITY // P29', (x, y, w, h, p) => {
      d.density.forEach((r, i) => {
        const yy = y + 20 + i * ((h - 20) / d.density.length);
        text(g, `R ${r.r}KM`, x, yy + 10, 15, PALETTE.line);
        text(g, String(Math.round(r.n * p)), x + w, yy + 10, 28, PALETTE.line, 'right');
      });
    }],
    ['TARGET ID', (x, y, w, h) => {
      d.card.forEach(([k, v], i) => {
        const yy = y + 18 + i * 22;
        text(g, k, x, yy, 13, PALETTE.dim);
        if (/[^\x00-\x7f]/.test(v)) jp(g, v, x + 92, yy, 14, PALETTE.line); else text(g, v, x + 92, yy, 15, PALETTE.line);
      });
    }],
  ];
  text(g, 'TARGET ANALYSIS', mx, 76, 40, PALETTE.line);
  text(g, d.title, mx, 112, 20, PALETTE.pale);
  jp(g, d.jp, mx + 20 + (g.measureText(d.title).width || 0), 112, 18, PALETTE.dim);
  wins.forEach(([name, paint], i) => {
    const appear = (t - 0.4 - i * 0.42) / 0.5;
    if (appear <= 0) return;
    const a = Math.min(1, appear);
    const x = mx + (i % cols) * (cw + gap), y = top + Math.floor(i / cols) * (ch + gap);
    g.globalAlpha = a;
    g.strokeStyle = PALETTE.dim; g.lineWidth = 1;
    g.strokeRect(x + 0.5, y + 0.5, cw - 1, ch - 1);
    g.strokeStyle = PALETTE.line;
    for (const [sx, sy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const cx = x + sx * cw, cy = y + sy * ch, dx = sx ? -12 : 12, dy = sy ? -12 : 12;
      g.beginPath(); g.moveTo(cx + dx, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + dy); g.stroke();
    }
    g.globalAlpha = 1;
    text(g, `${String(i + 1).padStart(2, '0')} ${name}`, x + 10, y + 22, 13, PALETTE.pale, 'left', a);
    g.save();
    g.beginPath(); g.rect(x + 8, y + 30, cw - 16, ch - 38); g.clip();
    g.globalAlpha = a;
    paint(x + 10, y + 32, cw - 20, ch - 42, Math.min(1, Math.max(0, (t - 0.4 - i * 0.42) / 1.6)));
    g.restore();
    g.globalAlpha = 1;
  });
  // スタンプ枠（強調色）
  if (t > 8.2) {
    const a = Math.min(1, (t - 8.2) * 3);
    const s = 1 + Math.max(0, 0.25 - (t - 8.2)) * 2;
    const c = accent();
    g.save();
    g.translate(W - 330, 90); g.rotate(-0.08); g.scale(s, s);
    g.globalAlpha = a; g.strokeStyle = c; g.lineWidth = 4;
    g.strokeRect(-190, -42, 380, 84);
    text(g, 'TARGET LOCKED', 0, 14, 40, c, 'center', a);
    g.restore();
  }
  void f;
}

function img(g: CanvasRenderingContext2D, c: HTMLCanvasElement | undefined, x: number, y: number, w: number, h: number) {
  if (!c) return;
  const s = Math.max(w / c.width, h / c.height);
  g.drawImage(c, x + (w - c.width * s) / 2, y + (h - c.height * s) / 2, c.width * s, c.height * s);
}
function bars(g: CanvasRenderingContext2D, v: number[], x: number, y: number, w: number, h: number, p: number, gaps: boolean) {
  const max = Math.max(...v, 1);
  const bw = w / v.length;
  g.fillStyle = PALETTE.pale;
  v.forEach((n, i) => { const bh = ((h - 6) * Math.sqrt(n / max)) * p; g.fillRect(x + i * bw, y + h - bh, Math.max(1, bw - (gaps ? 2 : 0)), bh); });
}
function radar(g: CanvasRenderingContext2D, v: number[], labels: string[], x: number, y: number, w: number, h: number, p: number) {
  const cx = x + w / 2, cy = y + h / 2 + 4, r = Math.min(w, h) / 2 - 18;
  const max = Math.max(...v, 1);
  g.strokeStyle = PALETTE.dim; g.lineWidth = 1;
  for (const k of [0.33, 0.66, 1]) { g.beginPath(); for (let i = 0; i <= v.length; i++) { const a = (i / v.length) * Math.PI * 2 - Math.PI / 2; const px = cx + Math.cos(a) * r * k, py = cy + Math.sin(a) * r * k; i ? g.lineTo(px, py) : g.moveTo(px, py); } g.stroke(); }
  g.strokeStyle = PALETTE.line; g.lineWidth = 1.5; g.beginPath();
  for (let i = 0; i <= v.length; i++) { const a = (i / v.length) * Math.PI * 2 - Math.PI / 2; const k = (v[i % v.length] / max) * p; const px = cx + Math.cos(a) * r * k, py = cy + Math.sin(a) * r * k; i ? g.lineTo(px, py) : g.moveTo(px, py); }
  g.stroke();
  labels.forEach((s, i) => { const a = (i / labels.length) * Math.PI * 2 - Math.PI / 2; text(g, s, cx + Math.cos(a) * (r + 10), cy + Math.sin(a) * (r + 10) + 4, 10, PALETTE.dim, 'center'); });
}
export function thermalColor(v: number) {
  const st = [[5, 5, 30], [90, 15, 115], [242, 77, 26], [255, 235, 90]];
  const x = Math.min(1, Math.max(0, v)) * 3, i = Math.min(2, Math.floor(x)), f = x - i;
  const c = st[i].map((a, k) => Math.round(a + (st[i + 1][k] - a) * f));
  return `rgb(${c[0]},${c[1]},${c[2]})`;
}

/** 目標の紹介：YouTube のリファレンス（OBJECTIVE ＋ 名前 ＋ SPECTRAL ID の窓 ＋ TGT LOCK）と同じ組み方。中身はすべてオープンデータの実際の 3D とデータ */
/** 判子の置き場所：学校ごとの乱数で散らし、たがいに重ならず、中央の名前・下の字幕にもかからない位置を探す（結果は覚えておく） */
const layoutCache = new Map<string, [number, number][]>();
function stampLayout(g: CanvasRenderingContext2D, labels: string[], seed: number): [number, number][] {
  const key = seed + '|' + labels.join('|');
  const hit = layoutCache.get(key);
  if (hit) return hit;
  let s = (seed * 9301 + 49297) % 233280 || 1;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  g.font = `700 28px ${FONT}`;
  const size = (l: string) => [[...l].reduce((p, c) => p + g.measureText(c).width + 6, -6) + 42 + 24, 52 + 24] as const; // 余白込み
  const keepOut = [[600, 200, 1400, 520], [W / 2 - 420, H / 2 - 90, W / 2 + 420, H / 2 + 90], [560, 940, 1360, H]]; // 名前・中央の判子・字幕
  const placed: [number, number, number, number][] = [];
  const out: [number, number][] = [];
  for (const l of labels) {
    const [w, h] = size(l);
    let best: [number, number] = [W / 2, H - 200];
    for (let tries = 0; tries < 400; tries++) {
      const cx = 60 + w / 2 + rnd() * (W - 120 - w), cy = 170 + h / 2 + rnd() * (900 - 170 - h);
      const r = [cx - w / 2, cy - h / 2, cx + w / 2, cy + h / 2];
      const hitAny = [...placed, ...keepOut].some((q) => r[0] < q[2] && r[2] > q[0] && r[1] < q[3] && r[3] > q[1]);
      if (!hitAny) { best = [cx, cy]; placed.push(r as [number, number, number, number]); break; }
    }
    out.push(best);
  }
  layoutCache.set(key, out);
  return out;
}

function drawObjective(g: CanvasRenderingContext2D, o: NonNullable<HudFrame['objective']>, frame: number) {
  const a = o.a, t = o.t, ae = o.aerial;
  const on = (d: number, k = 4) => Math.min(1, Math.max(0, (t - d) * k)) * a;
  // 背景：3D をほぼ落とし、英語名の頭文字を大きな輪郭文字で敷く
  g.globalAlpha = 0.86 * a; g.fillStyle = '#03060a'; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
  {
    const big = o.en.replace(/[^A-Z]/g, '').slice(0, 3);
    g.font = `700 760px ${JP}`; g.textAlign = 'center'; g.textBaseline = 'alphabetic';
    g.globalAlpha = 0.07 * a; g.strokeStyle = PALETTE.line; g.lineWidth = 2;
    g.strokeText(big, W / 2 + Math.sin(t * 0.3) * 20, H - 120);
    g.globalAlpha = 1;
  }
  // 窓：薄い枠＋四隅のかぎ＋見出し。中身は開きながら出す
  const win = (x: number, y: number, w: number, h: number, name: string, num: string, d: number, paint: (x: number, y: number, w: number, h: number, p: number) => void) => {
    const p = on(d, 3);
    if (p <= 0) return;
    g.globalAlpha = p * 0.6; g.strokeStyle = PALETTE.dim; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    g.globalAlpha = p; g.strokeStyle = PALETTE.line;
    for (const [sx, sy] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
      const cx = x + sx * w, cy = y + sy * h, dx = sx ? -10 : 10, dy = sy ? -10 : 10;
      g.beginPath(); g.moveTo(cx + dx, cy); g.lineTo(cx, cy); g.lineTo(cx, cy + dy); g.stroke();
    }
    g.save();
    const oh = h * Math.min(1, p * 1.2);
    g.beginPath(); g.rect(x + 1, y + (h - oh) / 2, w - 2, oh); g.clip();
    g.globalAlpha = p;
    paint(x, y, w, h, Math.min(1, Math.max(0, (t - d) / 1.4)));
    // 走査線
    g.globalAlpha = 0.16 * p; g.fillStyle = '#000';
    for (let yy = y + ((frame >> 1) % 3); yy < y + h; yy += 3) g.fillRect(x, yy, w, 1);
    // 見出しの帯（写真の上でも読めるように）
    g.globalAlpha = 0.72 * p; g.fillStyle = '#03060a'; g.fillRect(x, y, w, 24);
    g.restore();
    g.globalAlpha = 1;
    text(g, name, x + 9, y + 17, 12, PALETTE.pale, 'left', p);
    if (num) text(g, num, x + w - 9, y + 17, 12, PALETTE.dim, 'right', p);
  };
  const photo = (c: HTMLCanvasElement | undefined, x: number, y: number, w: number, h: number) => { if (c) img(g, c, x, y, w, h); };
  const cross = (cx: number, cy: number, r: number, color: string) => {
    g.strokeStyle = color; g.lineWidth = 1.5;
    g.beginPath(); g.arc(cx, cy, r, 0, Math.PI * 2); g.stroke();
    g.beginPath(); g.moveTo(cx - r * 1.6, cy); g.lineTo(cx + r * 1.6, cy); g.moveTo(cx, cy - r * 1.6); g.lineTo(cx, cy + r * 1.6); g.stroke();
  };
  const views3d = o.views;
  const A1 = accent(); // OBJECTIVE
  const A2 = accent(); // 写真のロック枠
  const A3 = accent(); // VISUAL のロック枠
  const A4 = accent(); // いまのページの判子

  // ---- 上端：出典 ----
  text(g, o.src, 80, 50, 14, PALETTE.dim, 'left', on(0));
  // ---- 左上：TARGET と番号 ----
  text(g, 'TARGET', 80, 92, 18, PALETTE.pale, 'left', on(0.05));
  text(g, o.code, 80, 140, 50, '#f4f7fa', 'left', on(0.1));

  // ---- 左：SPECTRAL ID（空中写真 z18。上に倍率違いの写真の列） ----
  win(36, 160, 580, 400, 'SPECTRAL ID', ae ? `Z18 // ${ae.mpp.toFixed(2)} M/PX` : 'PLATEAU 3D', 0.1, (x, y, w, h, p) => {
    g.fillStyle = '#05080c'; g.fillRect(x, y, w, h);
    photo(ae ? ae.z18 : views3d[0], x, y, w, h);
    // 上の列：倍率違いの写真と 3D（順に光る）
    const thumbs = [ae?.z16, ae?.z17, views3d[0], views3d[1], views3d[2]].filter(Boolean) as HTMLCanvasElement[];
    const tw = (w - 20) / thumbs.length, th = 64;
    const k = Math.floor(t / 0.8) % thumbs.length;
    thumbs.forEach((c, i) => {
      const xx = x + 10 + i * tw, yy = y + 28;
      g.globalAlpha = a * Math.min(1, p * 3);
      photo(c, xx + 2, yy, tw - 4, th);
      g.strokeStyle = i === k ? '#f4f7fa' : PALETTE.dim; g.lineWidth = i === k ? 2 : 1; g.strokeRect(xx + 2, yy, tw - 4, th);
    });
    g.globalAlpha = a;
    // 学校（写真の真ん中）に寄っていくロック枠
    const lk = Math.min(1, Math.max(0, (t - 0.6) / 1.1));
    const bw = w * (0.7 - 0.45 * lk), bh = (h - 110) * (0.7 - 0.4 * lk);
    const cx = x + w / 2, cy = y + h / 2; // 写真は学校が真ん中
    g.strokeStyle = A2; g.lineWidth = 2; g.strokeRect(cx - bw / 2, cy - bh / 2, bw, bh);
    cross(cx, cy, 16, A2);
    // 上から下へ動く読み取りの線
    g.globalAlpha = 0.45 * a; g.fillStyle = PALETTE.line; g.fillRect(x, y + 110 + ((t * 140) % (h - 110)), w, 1.5);
  });

  // ---- 上中央：PALETTE（写真の多い色）と HALFTONE ----
  win(640, 64, 340, 130, 'PALETTE', ae ? `${ae.palette.length} TONES` : '', 0.3, (x, y, w, h, p) => {
    if (!ae) return;
    const bw = (w - 20) / ae.palette.length;
    ae.palette.forEach((c, i) => { g.fillStyle = c; g.fillRect(x + 10 + i * bw, y + 28, bw - 3, (h - 62) * Math.min(1, p * 2 - i * 0.08)); });
    text(g, `DOMINANT ${ae.dominant.toUpperCase()}  GREEN ${(ae.green * 100).toFixed(1)}%`, x + 10, y + h - 12, 12, PALETTE.dim);
  });
  win(1000, 64, 360, 130, 'HALFTONE', 'Z17', 0.4, (x, y, w, h) => photo(ae ? ae.halftone : views3d[0], x, y, w, h));

  // ---- 中央：OBJECTIVE ／ 英語名（大きく）／ 住所（小さく） ----
  {
    const cx = 1000, x0 = 640, x1 = 1360, mw = x1 - x0;
    const spaced = (s: string, y: number, size: number, font: string, color: string, gap: number, n: number, al: number) => {
      g.font = font.replace('$', String(size));
      const chars = [...s];
      const ws = chars.map((c) => g.measureText(c).width);
      const total = ws.reduce((p2, w2) => p2 + w2, 0) + gap * (chars.length - 1);
      let xx = cx - total / 2;
      g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = color;
      chars.forEach((c, i) => { if (i < n) { g.globalAlpha = al; g.fillText(c, xx, y); } xx += ws[i] + gap; });
      g.globalAlpha = 1;
      return total;
    };
    const fit = (s: string, size: number, font: string, gap: number) => { g.font = font.replace('$', String(size)); return g.measureText(s).width + gap * ([...s].length - 1); };
    shade(g, cx, 330, 900, 260, 0.7 * a);
    spaced('OBJECTIVE', 250, 34, `$px ${FONT}`, A1, 18, Math.floor(t * 16), a);
    // 名前は 1 行で入る大きさに。長いときは 2 行に折る
    const F = `700 $px ${JP}`;
    const words = o.en.split(' ');
    let lines = [o.en], size = 112;
    while (size > 56 && fit(o.en, size, F, size * 0.08) > mw) size -= 4;
    if (size <= 56 && words.length > 1) {
      let best = 1, bd = Infinity;
      for (let i = 1; i < words.length; i++) { const d = Math.abs(words.slice(0, i).join(' ').length - words.slice(i).join(' ').length); if (d < bd) { bd = d; best = i; } }
      lines = [words.slice(0, best).join(' '), words.slice(best).join(' ')];
      size = 100;
      while (size > 40 && Math.max(...lines.map((l) => fit(l, size, F, size * 0.08))) > mw) size -= 4;
    }
    const n = Math.floor(Math.max(0, t - 0.35) * 22);
    let used = 0;
    const lh = size * 1.05, y0 = 380 - ((lines.length - 1) * lh) / 2;
    lines.forEach((l, i) => { spaced(l, y0 + i * lh, size, F, '#f4f7fa', size * 0.08, Math.max(0, n - used), a); used += [...l].length; });
    // 住所（小さく、字間を広げて。長いときは 2 行）
    const AF = `$px ${FONT}`;
    let as = 20, al = [o.address];
    if (fit(o.address, as, AF, 4) > mw) { const k = o.address.indexOf(', ', Math.floor(o.address.length / 2) - 6); al = k > 0 ? [o.address.slice(0, k + 1), o.address.slice(k + 2)] : [o.address]; }
    while (as > 13 && Math.max(...al.map((l) => fit(l, as, AF, 4))) > mw) as--;
    const ay = y0 + (lines.length - 1) * lh + 56;
    al.forEach((l, i) => spaced(l, ay + i * (as + 10), as, AF, PALETTE.pale, 4, Math.floor(Math.max(0, t - 0.9) * 70), a));
  }

  // ---- 右上：VISUAL（PLATEAU の 3D。3 アングルを順に） ----
  {
    const k = Math.floor(t / 1.6) % Math.max(1, views3d.length);
    win(1380, 64, 500, 310, 'VISUAL', `PLATEAU 3D // VIEW 0${k + 1}`, 0.25, (x, y, w, h) => {
      g.fillStyle = '#05080c'; g.fillRect(x, y, w, h);
      photo(views3d[k], x, y, w, h);
      const lk = Math.min(1, Math.max(0, (t - 1) / 1));
      const bw = w * (0.7 - 0.3 * lk), bh = h * (0.7 - 0.3 * lk);
      g.strokeStyle = A3; g.lineWidth = 2; g.strokeRect(x + w / 2 - bw / 2, y + h / 2 - bh / 2, bw, bh);
      cross(x + w / 2, y + h / 2, 12, A3);
    });
  }

  // ---- 右中：POP VECTOR（8 方位の人口）と SITE MATRIX（実データの行） ----
  win(1380, 390, 240, 230, 'POP VECTOR', '500M MESH', 0.6, (x, y, w, h, p) => radar(g, o.radar, o.radarLabels, x + 10, y + 26, w - 20, h - 34, p));
  win(1636, 390, 244, 230, 'SITE MATRIX', '', 0.7, (x, y, w, h, p) => {
    const rh = (h - 34) / Math.max(1, o.site.length);
    o.site.forEach((r, i) => {
      const yy = y + 34 + i * rh;
      text(g, r.k, x + 10, yy + 10, 11, PALETTE.line);
      g.fillStyle = PALETTE.dim; g.fillRect(x + 92, yy + 4, 100, 5);
      g.fillStyle = PALETTE.pale; g.fillRect(x + 92, yy + 4, 100 * Math.min(1, r.v / r.max) * p, 5);
      const v = r.unit === '%' ? r.v.toFixed(1) : fmtInt(Math.round(r.v));
      text(g, `${v}${r.unit}`, x + w - 8, yy + 10, 11, PALETTE.dim, 'right');
    });
  });

  // ---- 左下：MAG ×4（写真の真ん中を拡大） ----
  win(36, 580, 250, 300, 'MAG x4', ae ? 'Z18' : '', 0.8, (x, y, w, h) => {
    g.fillStyle = '#05080c'; g.fillRect(x, y, w, h);
    photo(ae ? ae.mag : views3d[2], x, y, w, h);
    cross(x + w / 2, y + h / 2, 22, PALETTE.line);
  });
  // ---- 下中央：EDGE / 3D CLOSE / GRAIN / SURFACE ----
  win(306, 580, 310, 300, 'SEGMENT', ae ? `${ae.marks.length} REGIONS` : '', 0.9, (x, y, w, h) => {
    if (!ae) return;
    photo(ae.segment, x, y, w, h);
    const s = Math.max(w / 480, h / 300), ox = x + (w - 480 * s) / 2, oy = y + (h - 300 * s) / 2;
    g.fillStyle = PALETTE.pale;
    ae.marks.forEach(([mx, my], i) => { if (t > 1.2 + i * 0.12) { g.globalAlpha = a * 0.85; g.fillRect(ox + mx * 480 * s - 7, oy + my * 300 * s - 7, 14, 14); } });
    g.globalAlpha = a;
  });
  win(640, 590, 350, 210, 'EDGE // SOBEL', 'Z18', 1.0, (x, y, w, h) => photo(ae ? ae.edge : views3d[2], x, y, w, h));
  win(1010, 590, 350, 210, 'DEPTH // PLATEAU 3D', 'CLOSE', 1.1, (x, y, w, h) => { g.fillStyle = '#05080c'; g.fillRect(x, y, w, h); photo(views3d[2], x, y, w, h); });
  win(640, 816, 350, 140, 'GRAIN MAP', 'Z16', 1.2, (x, y, w, h) => photo(ae ? ae.grain : views3d[0], x, y, w, h));
  win(1010, 816, 350, 140, 'SURFACE', 'Z16', 1.3, (x, y, w, h) => photo(ae ? ae.z16 : views3d[1], x, y, w, h));
  // ---- 右下：HIST LUMA と CONTOUR ----
  win(1380, 640, 500, 170, 'HIST LUMA', ae ? `MEAN ${ae.mean.toFixed(0)}` : '', 1.4, (x, y, w, h, p) => {
    if (!ae) return;
    bars(g, ae.hist, x + 10, y + 28, w - 20, h - 40, p, true);
    const mx = x + 10 + ((w - 20) * ae.mean) / 256;
    g.strokeStyle = '#f4f7fa'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(mx, y + 28); g.lineTo(mx, y + h - 10); g.stroke();
  });
  win(1380, 826, 500, 130, 'CONTOUR // GSI DEM', `R ${o.contourR / 1000}KM`, 1.5, (x, y, w, h, p) => {
    g.strokeStyle = PALETTE.pale; g.lineWidth = 1; g.globalAlpha = 0.8 * p * a; g.beginPath();
    const s = Math.max(w, h) / (2 * o.contourR);
    for (const [p1, p2, p3, p4] of o.contour) { g.moveTo(x + w / 2 + p1 * s, y + h / 2 + p2 * s); g.lineTo(x + w / 2 + p3 * s, y + h / 2 + p4 * s); }
    g.stroke(); g.globalAlpha = a;
    cross(x + w / 2, y + h / 2, 5, PALETTE.line);
  });

  // ---- 左下：WAYPOINTS ----
  {
    const wp = o.waypoints.slice(-5), y0 = 920;
    text(g, 'WAYPOINTS', 80, y0 - 14, 15, PALETTE.pale, 'left', on(0.5));
    wp.forEach((w, i) => {
      const y = y0 + 10 + i * 22, al = on(0.6 + i * 0.1);
      text(g, '--:--', 80, y, 14, PALETTE.dim, 'left', al);
      text(g, w.label.slice(0, 22), 140, y, 14, PALETTE.line, 'left', al);
      text(g, w.status, 600, y, 13, w.status === 'LOCK' ? PALETTE.line : PALETTE.dim, 'right', al);
    });
  }
  // ---- 判子：ページごとに 1 つ。重ならないように学校ごとの乱数で散らし、出したものは最後まで残す。
  //      最後の 1 つ（ROUTE COMPLETE）だけは画面中央の最前面に大きく ----
  if (o.stamp && o.stamps) {
    const n = o.stamps.length, last = n - 1;
    const boxes = stampLayout(g, o.stamps.slice(0, last), o.seed ?? 1);
    const draw = (label: string, cx: number, cy: number, size: number, cur: boolean, st: number) => {
      const pop = 1 + Math.max(0, 0.18 - st) * 1.6;
      const flick = cur && st < 0.25 && frame % 3 === 0 ? 0.4 : 1;
      g.save();
      g.translate(cx, cy); g.scale(pop, pop);
      g.font = `700 ${size}px ${FONT}`;
      const gap = size * 0.22;
      const tw = [...label].reduce((p2, c) => p2 + g.measureText(c).width + gap, -gap);
      const bw = tw + size * 1.5, bh = size * 1.85;
      g.globalAlpha = 0.9 * a * flick; g.fillStyle = '#03060a'; g.fillRect(-bw / 2, -bh / 2, bw, bh);
      g.globalAlpha = a * flick; g.strokeStyle = cur ? A4 : PALETTE.line; g.lineWidth = size > 40 ? 4 : 3; g.strokeRect(-bw / 2, -bh / 2, bw, bh);
      g.fillStyle = cur ? A4 : '#f4f7fa'; g.textAlign = 'left'; g.textBaseline = 'middle';
      let xx = -tw / 2;
      for (const c of label) { g.fillText(c, xx, size * 0.06); xx += g.measureText(c).width + gap; }
      g.restore();
    };
    for (let j = 0; j <= Math.min(o.stamp.k, last - 1); j++) {
      const cur = j === o.stamp.k;
      draw(o.stamps[j], boxes[j][0], boxes[j][1], 28, cur, cur ? o.stamp.t : 9);
    }
    if (o.stamp.k >= last) {
      // 中央の最前面：まわりを少し落としてから大きく押す
      g.globalAlpha = 0.35 * a; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
      draw(o.stamps[last], W / 2, H / 2, 64, true, o.stamp.t);
    }
    g.globalAlpha = 1; g.textBaseline = 'alphabetic';
  }
}
