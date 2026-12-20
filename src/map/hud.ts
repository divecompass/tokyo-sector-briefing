// 計器（HUD）を 1920×1080 のキャンバスに描く。英大文字・等幅・板を敷かない（Recipe 06）。
// 読みにくい文字の背後は、地図側だけを局所的に暗く落とす（放射グラデーション）。
// 強調色（橙）は 1 画面 4 か所まで：accent() が数え、5 か所目からは白で描く（Recipe 05）。
import { PALETTE } from './materials';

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
  objective?: { t: number; a: number; name: string; en?: string; views: HTMLCanvasElement[]; lock: string[]; card: [string, string][] };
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
  if (f.objective && f.objective.a > 0) drawObjective(g, f.objective, f.frame);
  const A = f.fold;
  // ---- 地図上のラベル ----
  if (!f.dash)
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
function drawObjective(g: CanvasRenderingContext2D, o: NonNullable<HudFrame['objective']>, frame: number) {
  const a = o.a, t = o.t;
  // 背景の 3D を暗く落とす
  g.globalAlpha = 0.55 * a; g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.globalAlpha = 1;
  // 中央：O B J E C T I V E と学校名（字間を広げて 1 文字ずつ出す）
  const spaced = (s: string, x: number, y: number, size: number, font: string, color: string, gap: number, n: number) => {
    g.font = `${font === 'jp' ? '700 ' : ''}${size}px ${font === 'jp' ? JP : FONT}`;
    const chars = [...s];
    const ws = chars.map((c) => g.measureText(c).width);
    const total = ws.reduce((p, w) => p + w, 0) + gap * (chars.length - 1);
    let xx = x - total / 2;
    g.textAlign = 'left'; g.textBaseline = 'alphabetic'; g.fillStyle = color;
    chars.forEach((c, i) => { if (i < n) { g.globalAlpha = a; g.fillText(c, xx, y); } xx += ws[i] + gap; });
    g.globalAlpha = 1;
    return total;
  };
  const cx = W / 2 + 120;
  spaced('OBJECTIVE', cx, 410, 40, 'mono', accent(), 26, Math.floor(t * 14));
  const nn = [...o.name].length;
  const size = nn > 12 ? 48 : 60;
  shade(g, cx, 470, 1000, 140, 0.6 * a);
  spaced(o.name, cx, 490, size, 'jp', '#f4f7fa', nn > 12 ? 10 : 18, Math.floor(Math.max(0, t - 0.5) * 12));
  if (o.en) spaced(o.en, cx, 540, 20, 'mono', PALETTE.pale, 10, Math.floor(Math.max(0, t - 1.2) * 30));
  // 左：SPECTRAL ID の窓（実際の 3D から撮った 3 アングルを順に映す）
  const x = 70, y = 250, w = 580, h = 380;
  const k = Math.min(o.views.length - 1, Math.floor(t / 1.8) % Math.max(1, o.views.length));
  const open = Math.min(1, Math.max(0, (t - 0.2) * 3));
  g.save();
  g.beginPath(); g.rect(x, y + (h * (1 - open)) / 2, w, h * open); g.clip();
  g.globalAlpha = a; g.fillStyle = '#05080c'; g.fillRect(x, y, w, h);
  img(g, o.views[k], x, y, w, h);
  // 走査線と、上から下へ動く読み取りの線
  g.globalAlpha = 0.18 * a; g.fillStyle = '#000';
  for (let yy = y + ((frame >> 1) % 4); yy < y + h; yy += 4) g.fillRect(x, yy, w, 1);
  const sy = y + ((t * 160) % h);
  g.globalAlpha = 0.5 * a; g.fillStyle = PALETTE.line; g.fillRect(x, sy, w, 1.5);
  g.restore();
  g.globalAlpha = a; g.strokeStyle = PALETTE.line; g.lineWidth = 1.5; g.strokeRect(x, y, w, h);
  // 寄っていく四角（ロック）
  const lk = Math.min(1, Math.max(0, (t - 0.8) / 1.2));
  const bw = w * (0.9 - 0.45 * lk), bh = h * (0.9 - 0.45 * lk);
  g.strokeStyle = accent(); g.lineWidth = 2;
  g.strokeRect(x + w / 2 - bw / 2 + 40 * lk, y + h / 2 - bh / 2 - 20 * lk, bw, bh);
  g.globalAlpha = 1;
  text(g, 'SPECTRAL ID', x + 10, y + 22, 15, PALETTE.line, 'left', a);
  text(g, `VIEW 0${k + 1} // ${['TOP', 'OBLIQUE', 'CLOSE'][k] ?? ''}`, x + w - 10, y + 22, 13, PALETTE.pale, 'right', a);
  // 窓の下：データの行
  o.card.forEach(([kk, v], i) => {
    const yy = y + h + 34 + i * 26;
    const on = Math.min(1, Math.max(0, (t - 1 - i * 0.25) * 4)) * a;
    text(g, kk, x, yy, 14, PALETTE.dim, 'left', on);
    jp(g, v, x + 120, yy, 16, PALETTE.line, 'left', on);
  });
  // 右：TGT LOCK
  const rx = W - 120;
  shade(g, rx - 160, 390, 420, 200, 0.5 * a);
  o.lock.forEach((s2, i) => {
    const on = Math.min(1, Math.max(0, (t - 0.6 - i * 0.3) * 4)) * a;
    if (i === 0) text(g, s2, rx, 330, 20, accent(), 'right', on);
    else if (/[^\x00-\x7f]/.test(s2)) jp(g, s2, rx, 330 + i * 30, 18, PALETTE.line, 'right', on);
    else text(g, s2, rx, 330 + i * 30, 18, PALETTE.line, 'right', on);
  });
}
