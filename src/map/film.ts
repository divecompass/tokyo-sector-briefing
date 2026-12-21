// TOKYO SCHOOL MAP の本編：時刻 t（秒）を与えると、その瞬間の 1 フレームを決定的に描く（No AI Video Rerolls）。
// 流れは YouTube のリファレンスと同じ：目標宣言 → 4 つの層（地形・人口・建物・人の動き）→ 薄い筋 → 入口（竹芝）→ 歩く → 駅のホーム → 地下鉄 → 駅の地下を上がる → 地上を走って学校。
// ナレーションは日本語字幕（subtitle）にして、HUD の下に出す。
// カメラ・レイヤーの出し入れ・HUD・解析ウィンドウはすべて t の関数で、同じ t なら同じ絵になる。
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { LocalFrame } from '../geo';
import { createU, PALETTE } from './materials';
import { buildScene, DEPTH_X, POP_M, VEX, type Built, type BuiltArea, type Target } from './scene';
import { journeyAt, type AreaIn, type Journey, type Leg, type Stop } from './journey';
import { finalShader } from './post';
import { drawHud, fmtInt, W, H, type HudFrame, type Label, type Dash, type Waypoint } from './hud';
import { PHASES, PACE, phaseAt, FPS, DURATION } from './timeline';
import { wardEn, type Wide } from './datasets';
import type { Corridor } from './corridor';
import type { Aerial } from './aerial';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ss = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpLog = (a: number, b: number, t: number) => Math.exp(lerp(Math.log(a), Math.log(b), t));
/** a〜b の間で 0→1→0（両端 f 秒でフェード） */
const win = (t: number, a: number, b: number, f = 0.6) => Math.min(ss(a, a + f, t), 1 - ss(b - f, b, t));
const H2V = (h: number) => new THREE.Vector3(Math.sin((h * Math.PI) / 180), 0, -Math.cos((h * Math.PI) / 180));

interface Cam { c: THREE.Vector3; rng: number; tilt: number; hdg: number }

export class Film {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, W / H, 0.5, 400000);
  readonly u = createU();
  readonly hudCanvas = document.createElement('canvas');
  private hudCtx: CanvasRenderingContext2D;
  private hudTex: THREE.CanvasTexture;
  private composer: EffectComposer;
  private final: ShaderPass;
  b: Built;
  dash: Dash | null = null;
  /** 学校の空中写真（国土地理院）。読めなかったときは null（3D の絵だけで紹介する） */
  aerial: Aerial | null = null;
  /** 紹介場面の SITE MATRIX（学校のまわりの実データ） */
  site: { k: string; v: number; max: number; unit: string }[] = [];
  private hdgTab: number[] = []; // 通し距離 10m ごとの進行方向（度）
  private pace: { t0: number; t1: number; s0: number; s1: number; mode: string }[] = [];
  private wardCentroid = new Map<number, THREE.Vector3>();
  private contourCum: { h: number; n: number }[] = [];
  private tk: BuiltArea; // 入口側（竹芝 / 出発駅）
  private ao: BuiltArea; // 目標側（到着駅と学校）
  private entry: THREE.Vector3;
  private shibuya: THREE.Vector3; // 到着駅（地上）
  /** 出発駅から入るときは「海から上陸して歩く」区間（37〜46 秒）を飛ばす */
  readonly skip: [number, number] | null;
  readonly duration: number;
  /** 学校紹介の延長：物語の時刻 HOLD_AT で止め、その間に紹介のナレーションを何ページか流す（再生時刻で HOLD_LEN 秒） */
  readonly hold: [number, number] = [93.5, 15.5];
  private holdT = 0;
  /** 学校紹介のナレーション（日本語字幕・英語の RX・判子）。prepareDash で学校ごとの実データから作る */
  pages: { ja: string; en: string; stamp: string }[] = [];
  /** 入口と目標の距離に合わせた広域カメラの倍率（竹芝〜渋谷 = 1） */
  private wideK = 1;
  hudMode: 'full' | 'panel' = 'full';
  last: HudFrame | null = null;
  free: { pos: THREE.Vector3; target: THREE.Vector3 } | null = null;

  constructor(
    canvas: HTMLCanvasElement,
    readonly frame: LocalFrame,
    readonly areasIn: AreaIn[],
    readonly wide: Wide,
    readonly target: Target,
    readonly journey: Journey,
    readonly corridor: Corridor,
    worldMin: number,
    readonly sources: { plateau: boolean; mall: boolean; gsiRoads: boolean },
    size: { w: number; h: number },
  ) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, logarithmicDepthBuffer: true, preserveDrawingBuffer: true, powerPreference: 'high-performance' });
    this.renderer.setPixelRatio(1);
    this.renderer.setSize(size.w, size.h, false);
    this.renderer.setClearColor(PALETTE.bg);
    this.renderer.localClippingEnabled = true;
    this.u.uPx.value = size.h / 1080;
    this.hudCanvas.width = W; this.hudCanvas.height = H;
    this.hudCtx = this.hudCanvas.getContext('2d')!;
    this.hudTex = new THREE.CanvasTexture(this.hudCanvas);
    this.hudTex.colorSpace = THREE.NoColorSpace;
    this.hudTex.minFilter = THREE.LinearFilter;
    this.hudTex.generateMipmaps = false;

    this.b = buildScene(frame, worldMin, areasIn, wide, target, journey, corridor, this.u);
    this.scene.add(this.b.root);
    this.tk = this.b.areas.find((a) => a.key === 'start')!;
    this.ao = this.b.areas.find((a) => a.key === 'goal')!;
    this.skip = journey.sc.sea ? null : [37, 46];
    this.duration = DURATION - (this.skip ? this.skip[1] - this.skip[0] : 0) + this.hold[1];

    this.composer = new EffectComposer(this.renderer);
    this.composer.setPixelRatio(1);
    this.composer.setSize(size.w, size.h);
    this.composer.addPass(new RenderPass(this.scene, this.camera));
    this.composer.addPass(new UnrealBloomPass(new THREE.Vector2(size.w, size.h), 0.42, 0.35, 0.32));
    this.composer.addPass(new OutputPass());
    this.final = new ShaderPass(finalShader(this.hudTex));
    this.final.uniforms.uRes.value.set(size.w, size.h);
    this.final.uniforms.tHud.value = this.hudTex; // ShaderPass はユニフォームを複製するので、元のテクスチャを付け直す
    this.composer.addPass(this.final);

    const J = journey;
    // 進行方向（区間ごとに前後の幅を変えて滑らかに：電車は 400m、海は 250m、歩きは 40m）
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (let s = 0; s <= J.total + 10; s += 10) {
      const { leg } = journeyAt(J, s, p);
      const w = leg.mode === 'rail' ? 400 : leg.mode === 'sea' ? 250 : leg.mode === 'mall' ? 30 : 45;
      journeyAt(J, Math.max(0, s - w), p); journeyAt(J, Math.min(J.total, s + w), q);
      const h = Math.hypot(q.x - p.x, q.z - p.z) > 1 ? Math.atan2(q.x - p.x, -(q.z - p.z)) * (180 / Math.PI) : this.hdgTab[this.hdgTab.length - 1] ?? 0;
      this.hdgTab.push(h);
    }
    for (let i = 1; i < this.hdgTab.length; i++) {
      while (this.hdgTab[i] - this.hdgTab[i - 1] > 180) this.hdgTab[i] -= 360;
      while (this.hdgTab[i] - this.hdgTab[i - 1] < -180) this.hdgTab[i] += 360;
    }
    // 時刻 → 通し距離（timeline.ts の PACE を legs に割り当てる）
    const L = J.legs;
    const idx = (m: string) => L.findIndex((l) => l.mode === m);
    const lastRail = L.map((l) => l.mode).lastIndexOf('rail');
    const mallI = idx('mall');
    const groups: Record<string, [number, number]> = {
      sea: [0, 0], walk: [1, 1], down: [2, 2], rail: [idx('rail'), lastRail],
      mall: [lastRail + 1, mallI >= 0 ? mallI : lastRail + 1], surface: [(mallI >= 0 ? mallI : lastRail + 1) + 1, L.length - 1],
    };
    for (const pc of PACE) {
      const [a, b] = groups[pc.mode];
      if (a < 0 || b < a || !L[a] || !L[b]) continue;
      this.pace.push({ t0: pc.from, t1: pc.to, s0: L[a].s0, s1: L[b].s0 + L[b].len, mode: pc.mode });
    }
    this.entry = J.entry.clone();
    this.wideK = Math.max(1, Math.hypot(target.school.x - this.entry.x, target.school.z - this.entry.z) / 5500);
    const sh = J.stops.find((x) => x.role === 'arrive');
    this.shibuya = sh ? new THREE.Vector3(sh.p.x, J.ground(sh.p.x, sh.p.z), sh.p.z) : new THREE.Vector3(target.station.x, 0, target.station.z);

    // 区ごとの学校の重心（エピローグ用）
    const acc = new Map<number, { x: number; z: number; n: number }>();
    for (const s of wide.schools) {
      const w = this.b.wards.findIndex((x) => s.a.startsWith(x.name));
      if (w < 0) continue;
      const [x, z] = frame.project(s.c[1], s.c[0]);
      const a = acc.get(w) ?? { x: 0, z: 0, n: 0 };
      a.x += x; a.z += z; a.n++;
      acc.set(w, a);
    }
    for (const [k, a] of acc) this.wardCentroid.set(k, new THREE.Vector3(a.x / a.n, 0, a.z / a.n));
    let n = 0;
    for (const lv of wide.contours?.levels ?? []) { n += lv.n; this.contourCum.push({ h: lv.h, n }); }
  }

  setSize(w: number, h: number) {
    this.renderer.setSize(w, h, false);
    this.composer.setSize(w, h);
    this.final.uniforms.uRes.value.set(w, h);
    this.u.uPx.value = h / 1080;
  }

  // ---------------- 道のりの進み方 ----------------
  /** 時刻 t での通し距離（m） */
  sAt(t: number) {
    const P = this.pace;
    if (!P.length || t <= P[0].t0) return 0;
    for (let i = 0; i < P.length; i++) {
      const p = P[i];
      if (t < p.t0) return P[i - 1]?.s1 ?? 0; // 区間のあいだ（乗り換えの間）は止まる
      if (t <= p.t1) {
        const x = (t - p.t0) / (p.t1 - p.t0);
        // 電車は加速・減速、歩き・海はほぼ一定
        const k = p.mode === 'rail' ? ss(0, 1, x) * 0.65 + x * 0.35 : p.mode === 'down' ? ss(0, 1, x) : ss(0, 1, x) * 0.2 + x * 0.8;
        return lerp(p.s0, p.s1, k);
      }
    }
    return P[P.length - 1].s1;
  }

  private hdgAt(s: number) {
    const i = Math.min(Math.max(s / 10, 0), this.hdgTab.length - 1);
    const a = Math.floor(i), f = i - a;
    return lerp(this.hdgTab[a], this.hdgTab[Math.min(a + 1, this.hdgTab.length - 1)], f);
  }

  private runnerAt(t: number) { return journeyAt(this.journey, this.sAt(t), new THREE.Vector3()); }

  /** 地下鉄で六本木のそばにいる度合い（0〜1） */
  private nearRoppongi(s: number) {
    const r = this.journey.stops.find((x) => x.role === 'deep')?.s;
    if (r === undefined) return 0;
    return Math.exp(-((s - r) ** 2) / (2 * 450 * 450));
  }

  // ---------------- カメラ ----------------
  /** 薄い筋（学校 → 竹芝）の上の点。k = 0 学校、1 竹芝 */
  private pathAt(k: number) {
    const P = this.corridor.path;
    if (P.length < 2) return this.entry.clone();
    let tot = 0;
    const cum = [0];
    for (let i = 1; i < P.length; i++) { tot += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]); cum.push(tot); }
    const d = clamp01(k) * tot;
    let i = 1;
    while (i < P.length - 1 && cum[i] < d) i++;
    const f = (d - cum[i - 1]) / Math.max(1e-6, cum[i] - cum[i - 1]);
    const x = lerp(P[i - 1][0], P[i][0], f), z = lerp(P[i - 1][1], P[i][1], f);
    return new THREE.Vector3(x, this.journey.ground(x, z), z);
  }

  private camAt(t: number): Cam {
    const J = this.journey, T = this.target;
    const Sc = new THREE.Vector3(T.school.x, J.ground(T.school.x, T.school.z), T.school.z);
    const O = this.wide.contours ? new THREE.Vector3(...((p) => [p[0], 0, p[1]] as const)(this.frame.project(this.wide.contours.origin.lat, this.wide.contours.origin.lng))) : Sc.clone();
    const seaH = this.hdgAt(0);
    const mid = Sc.clone().lerp(this.entry, 0.5);
    if (t < 3) return { c: Sc, rng: lerp(2900, 2400, t / 3), tilt: 36, hdg: lerp(-35, -22, t / 3) };
    if (t < 9) {
      // 目標宣言：関東全体から目標へ寄る
      const k = ss(4.2, 8.8, t);
      return { c: O.clone().lerp(Sc, k), rng: lerpLog(115000, 18000, k), tilt: lerp(60, 50, k), hdg: lerp(0, 10, k) };
    }
    if (t < 21) {
      // 4 つの層を重ねる：目標と入口の両方が入る高さで、ゆっくり回る
      const k = ss(9, 12, t);
      return { c: Sc.clone().lerp(mid, k), rng: lerpLog(18000, 11000 * this.wideK, ss(9, 20.5, t)), tilt: lerp(50, 56, k), hdg: lerp(10, 24, clamp01((t - 9) / 12)) };
    }
    if (t < 31) {
      // 薄い筋：上から格子を見て → 熱の山のふもと（目標）に寄る → 筋をたどって海へ
      const a = ss(21, 22.5, t), z = ss(25.5, 27.8, t), m = ss(28, 30.8, t);
      const base = { c: mid, rng: lerpLog(11000 * this.wideK, 9000 * this.wideK, a), tilt: lerp(56, 68, a), hdg: 24 };
      if (z <= 0) return base;
      const near = { c: mid.clone().lerp(Sc, z), rng: lerpLog(base.rng, 4200, z), tilt: lerp(base.tilt, 46, z), hdg: lerp(24, 30, z) };
      if (m <= 0) return near;
      return { c: this.pathAt(m), rng: lerpLog(4200, 3400, m), tilt: lerp(46, 36, m), hdg: lerp(30, seaH + 360 * Math.round((30 - seaH) / 360), m) };
    }
    const s = this.sAt(t);
    const { p: R } = journeyAt(J, s, new THREE.Vector3());
    const hd = this.hdgAt(s);
    if (t < 37) {
      // 海から：はじめは入口（竹芝）と自分の両方が入る位置から、上陸に合わせて自分に寄る
      const k = ss(31, 36, t), m = ss(33.5, 36, t);
      return { c: R.clone().lerp(this.entry, 0.5 * (1 - m)), rng: lerpLog(6500, 380, k), tilt: lerp(40, 24, k), hdg: hd + 20 * (1 - m) };
    }
    if (t < 46) return { c: R, rng: lerp(380, 260, ss(36, 37.5, t)), tilt: lerp(22, 30, ss(38, 40, t)), hdg: hd };
    // 大門で潜る：引きながら真横（断面図）に回り込む
    const side = this.hdgAt(this.pace.find((p) => p.mode === 'rail')?.s0 ?? s) - 90;
    if (t < 52) {
      const k = ss(46, 49, t);
      return { c: R, rng: lerp(260, 480, k), tilt: lerp(30, 10, k), hdg: lerp(hd, side + 360 * Math.round((hd - side) / 360), k) };
    }
    if (t < 66) {
      // 地下鉄：真横から追う（進行方向が画面の右）。六本木（公表値のある最深部）では寄る
      const near = this.nearRoppongi(s);
      const k = ss(64.6, 66, t);
      const rail = { c: R.clone(), rng: lerp(lerp(480, 1000, ss(52, 54.5, t)), 560, near), tilt: lerp(lerp(10, 9, ss(52, 54.5, t)), 6, near), hdg: hd - 90 };
      if (k <= 0) return rail;
      const h2 = this.hdgAt(this.sAt(66.4));
      return { c: R, rng: lerp(rail.rng, 240, k), tilt: lerp(rail.tilt, 22, k), hdg: lerp(rail.hdg, h2 - 35 + 360 * Math.round((rail.hdg - h2 + 35) / 360), k) };
    }
    if (t < 76) {
      // 渋谷駅の地下：斜め後ろから。階を上がるので少し低い角度。手前は断面で切る
      return { c: R, rng: 230, tilt: 22, hdg: hd - 35 };
    }
    if (t < 88) {
      const k = ss(75.6, 76.8, t);
      const lock = ss(86.6, 88, t);
      const c = R.clone().lerp(Sc, lock * 0.7);
      return { c, rng: lerp(lerp(230, 300, k), 360, lock), tilt: lerp(lerp(22, 30, k), 32, lock), hdg: hd - 35 * (1 - k) };
    }
    // 「Found it.」：目標の学校のまわりをゆっくり回る（その上に紹介の窓を重ねる）
    if (t < 94) return { c: Sc, rng: lerp(560, 400, ss(88, 94, t)), tilt: 30, hdg: 60 + (t - 88) * 7 };
    if (t < 100) return { c: Sc, rng: 1200, tilt: 30, hdg: 80 };
    if (t < 108) {
      const k = ss(100, 105, t);
      const top = this.wardCentroid.get(this.b.topWardIdx) ?? Sc;
      const mine = this.wardCentroid.get(this.b.wardIdx) ?? Sc;
      const c = mine.clone().lerp(top, 0.5);
      return { c: Sc.clone().lerp(c, k), rng: lerpLog(9000, 32000, k), tilt: lerp(40, 52, k), hdg: lerp(10, 25, clamp01((t - 100) / 8)) };
    }
    // 終わり：竹芝から学校までの道のり全体を見渡す
    const k = clamp01((t - 108) / 5);
    return { c: mid, rng: lerp(8200, 7400, k) * this.wideK, tilt: 38, hdg: lerp(-20, 5, k) };
  }

  /** 自由カメラ：位置と注視点から、カメラと HUD 用の Cam を作る */
  private placeFree(pos: THREE.Vector3, tgt: THREE.Vector3): Cam {
    const d = tgt.clone().sub(pos);
    const rng = Math.max(1, d.length());
    this.camera.position.copy(pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(tgt);
    this.camera.near = Math.max(0.5, rng / 2000);
    this.camera.far = Math.max(60000, rng * 8);
    this.camera.updateProjectionMatrix();
    this.camera.updateMatrixWorld(true);
    this.u.uCam.value.copy(pos);
    this.u.uTgt.value.copy(tgt);
    return { c: tgt.clone(), rng, tilt: (Math.asin(Math.min(1, Math.max(-1, -d.y / rng))) * 180) / Math.PI, hdg: (Math.atan2(d.x, -d.z) * 180) / Math.PI };
  }

  /** いまの絵のカメラ（自由カメラを始めるときの初期値） */
  cameraNow() { return { pos: this.camera.position.clone(), target: this.u.uTgt.value.clone() }; }

  private placeCamera(c: Cam) {
    const h = (c.hdg * Math.PI) / 180, tl = (c.tilt * Math.PI) / 180;
    const dir = new THREE.Vector3(Math.sin(h), 0, -Math.cos(h));
    const pos = c.c.clone().addScaledVector(dir, -c.rng * Math.cos(tl)).add(new THREE.Vector3(0, c.rng * Math.sin(tl), 0));
    this.camera.position.copy(pos);
    this.camera.up.set(0, 1, 0);
    this.camera.lookAt(c.c);
    this.camera.updateMatrixWorld(true); // HUD のラベル位置をこのフレームのカメラで計算するため
    this.u.uCam.value.copy(pos);
    this.u.uTgt.value.copy(c.c);
    this.camera.near = Math.max(0.5, c.rng / 2000);
    this.camera.far = Math.max(60000, c.rng * 8);
    this.camera.updateProjectionMatrix();
  }

  // ---------------- レイヤーの出し入れ ----------------
  private scanH(t: number) {
    // Recipe 01：平野（0〜120m）に 40 フレームをかけ、その後で山へ
    const a = 4.4, b = a + 40 / FPS, c = 9.6;
    if (t < a) return -10;
    if (t < b) return lerp(0, 120, (t - a) / (b - a));
    if (t < c) return lerp(120, 3800, Math.pow((t - b) / (c - b), 2.2));
    return 3800;
  }

  private area(a: BuiltArea, o: { on: boolean; center: THREE.Vector3; r: number; edge: number; face: number; a?: number; road?: number; dots?: number; sub?: number; mall?: number }) {
    const u = a.u;
    a.group.visible = o.on;
    u.uCenter.value.set(o.center.x, o.center.z);
    u.uEdgeR.value = o.edge * o.r;
    u.uFaceR.value = o.face * o.r;
    u.uCityA.value = o.a ?? 1;
    u.uGroundA.value = o.on ? (o.a ?? 1) : 0;
    u.uRoadA.value = o.road ?? 0;
    u.uDotsA.value = o.dots ?? 0;
    u.uSubA.value = o.sub ?? 0;
    u.uMallA.value = o.mall ?? 0;
  }

  private layers(t: number, cam: Cam) {
    const u = this.u, J = this.journey;
    u.uTime.value = t;
    u.uScanH.value = this.scanH(t);
    // 層 1 地形（等高線）：関東のスキャン → 4 層の下敷き → 薄い筋の場面まで薄く → 上陸で消す
    u.uContourA.value = t < 3 ? 0 : t < 21 ? lerp(1, 0.45, ss(9, 11, t)) : t < 37 ? lerp(0.45, 0.3, ss(21, 22, t)) * (1 - ss(34.5, 36.5, t)) : t >= 100 && t < 109 ? 0.35 * ss(100, 102, t) * (1 - ss(108, 109, t)) : 0;
    // 層 2 人口（国勢調査 500m メッシュ）
    u.uPopGrow.value = ss(11.5, 13.5, t);
    u.uPopA.value = win(t, 11.5, 22.5, 1.2) * 0.9;
    // 層 3 建物（国土地理院の建物 10 万棟の点）
    u.uBldA.value = win(t, 14, 22.5, 1.2) * 0.9;
    // 層 4 人の動き（駅の乗降客数から見立てた熱）
    u.uHeatGrow.value = ss(16.5, 18, t);
    u.uHeatA.value = win(t, 16.5, 29, 1);
    u.uRailA.value = win(t, 19, 31, 1) * 0.5 + (t > 100 && t < 109 ? 0.25 * win(t, 100, 109) : 0);
    u.uSchoolA.value = win(t, 100, 109, 1);
    u.uWard.value = this.b.wardIdx; u.uWard2.value = this.b.topWardIdx;
    u.uWardA.value = win(t, 103, 108, 1);
    // 4 層を重ねた混み具合と、薄い筋
    u.uCostA.value = win(t, 19.5, 26, 1.2);
    u.uPathA.value = win(t, 21, 31.5, 0.6);
    u.uPathP.value = ss(21.5, 25, t);
    this.b.wide.visible = (t >= 3 && t < 37) || (t >= 100 && t < 109);

    // 道のり
    const s = this.sAt(t);
    const runner = journeyAt(J, s, u.uRunner.value);
    const boot = t < 3.2, end = t >= 108;
    u.uRouteA.value = boot ? 0 : (t >= 31 && t < 88.4) ? 1 : end ? 1 - ss(111, 112, t) : 0;
    u.uRouteP.value = end ? J.total * ss(108, 110.5, t) : s;
    u.uSurfA.value = win(t, 49, 66.4, 1);
    u.uRailRibbonA.value = t >= 65 && t < 88.4 ? lerp(1, 0.12, ss(65, 67, t)) : 1;
    u.uRouteFar.value = (t >= 36 && t < 46.5) || (t >= 66 && t < 88.4) ? 1400 : 1e7;
    u.uTerrA.value = win(t, 31, 88.4, 1.5) * (t >= 46 && t < 66.4 ? 1 : 0.45) + (end ? 1 - ss(111, 112, t) : 0);
    u.uMarkA.value = boot ? 1 - ss(2.8, 3.1, t) : t >= 60 && t < 94 ? 1 : end ? 1 - ss(111, 112, t) : 0;
    u.uRunnerA.value = t >= 31 && t < 87.4 ? 1 - ss(86.6, 87.4, t) : 0;
    this.b.runner.position.copy(runner.p).add(new THREE.Vector3(0, 0.6, 0));
    u.uCrowdA.value = win(t, 36.5, 46.5, 0.8) + win(t, 75.6, 88.4, 0.6);
    u.uCut.value = (t >= 36 && t < 46.5) || (t >= 66 && t < 88.4) ? 45 : 0;
    u.uXray.value = t >= 46 && t < 76 ? 0.34 : 0.2;
    u.uCityY.value = t < 110.5 ? 1 : lerp(1, 0.002, ss(110.5, 111.8, t));
    // 歩行空間ネットワーク（桟橋 → 大門。横断歩道は白い帯）と駅のホーム・縦の通路
    u.uNetA.value = win(t, 34, 46.5, 1) * 0.9;
    u.uPlatA.value = win(t, 44, 76.4, 1);
    u.uLevelY.value = t >= 66 && t < 76 ? runner.p.y : -1e6;

    // エリア：竹芝（海から上陸すると入口から建物が立ち上がる）、渋谷・青山（地下鉄の終盤に渋谷駅から）
    const tkR = this.areasIn.find((a) => a.key === 'start')!.data.radius * 1.7;
    const aoR = this.areasIn.find((a) => a.key === 'goal')!.data.radius * 1.7;
    const fadeEnd = end ? 1 - ss(111.6, 112.4, t) : 1;
    this.area(this.tk, {
      on: (t >= 31 && t < 66.4) || end, center: this.entry, r: tkR,
      edge: end ? 1 : ss(32, 35.4, t), face: end ? 1 : ss(33.2, 36.6, t), a: fadeEnd,
      road: (end ? 0.6 : ss(34, 36, t)) * fadeEnd, dots: win(t, 35, 41, 1), sub: win(t, 45.5, 66.4, 1) * 0.7,
    });
    this.area(this.ao, {
      on: boot || (t >= 60 && t < 94) || end, center: this.shibuya, r: aoR,
      edge: boot || end ? 1 : ss(60.5, 64.5, t), face: boot || end ? 1 : ss(61.7, 65.7, t), a: boot ? 0.8 * (1 - ss(2.8, 3.1, t)) : fadeEnd,
      road: boot ? 0.6 * (1 - ss(2.8, 3.1, t)) : end ? 0.6 * fadeEnd : ss(62, 64, t), sub: win(t, 60, 88.4, 1) * (t > 76 ? 0.5 : t < 66 ? 0.4 : 0.8),
      mall: win(t, 62, 88.4, 1) * (t > 76 ? 0.5 : t < 66 ? lerp(0.35, 1, ss(64.5, 66.5, t)) : 1),
    });
    // 断面：大門で潜ってから地下を出るまで、カメラ側の地面と建物を切る
    const sect = t >= 47.2 && t < 75.8;
    if (sect) {
      const dir = H2V(cam.hdg);
      const keep = runner.p.clone().addScaledVector(dir, t < 66 ? -60 : -45);
      this.b.clipFront.normal.copy(dir);
      this.b.clipFront.constant = -dir.dot(keep);
    } else {
      this.b.clipFront.normal.set(0, 0, 1);
      this.b.clipFront.constant = 1e9;
    }
  }

  private vision(t: number): [number, number, number, string] {
    const th = win(t, 80.5, 83, 0.12), nv = win(t, 83, 85.5, 0.12);
    return [1 - th - nv, th, nv, nv > 0.5 ? 'NIGHT' : th > 0.5 ? 'THERMAL' : 'FUI'];
  }

  static readonly PAGE0 = 4.4; // Found it. の長さ
  static readonly PAGE = 2.3; // 1 ページの長さ
  private stampAt(oT: number) {
    const k = Math.floor((oT - Film.PAGE0) / Film.PAGE);
    if (k < 0 || k >= this.pages.length) return undefined;
    return { text: this.pages[k].stamp, t: oT - Film.PAGE0 - k * Film.PAGE, k };
  }

  // ---------------- 1 フレーム描画 ----------------
  /** 再生時刻 → 物語の時刻（飛ばす区間を足す） */
  storyT(tau: number) {
    const hs = this.holdStart();
    if (tau >= hs + this.hold[1]) tau -= this.hold[1];
    else if (tau >= hs) return this.hold[0];
    return this.skip && tau >= this.skip[0] ? tau + this.skip[1] - this.skip[0] : tau;
  }
  /** 物語の時刻 → 再生時刻 */
  playT(t: number) {
    const p = this.skip && t >= this.skip[0] ? Math.max(this.skip[0], t - (this.skip[1] - this.skip[0])) : t;
    return t > this.hold[0] ? p + this.hold[1] : p;
  }
  /** 止める区間が始まる再生時刻 */
  holdStart() { return this.skip ? this.hold[0] - (this.skip[1] - this.skip[0]) : this.hold[0]; }
  /** 止めている間の経過秒（0〜HOLD_LEN） */
  holdOf(tau: number) { return Math.min(this.hold[1], Math.max(0, tau - this.holdStart())); }

  render(tau: number) {
    tau = Math.min(Math.max(tau, 0), this.duration - 1e-3);
    const frame = Math.floor(tau * FPS);
    const t = this.storyT(tau);
    this.holdT = this.holdOf(tau);
    let cam = this.camAt(t);
    if (this.free) cam = this.placeFree(this.free.pos, this.free.target);
    else this.placeCamera(cam);
    this.layers(t, cam);
    const [f1, f2, f3, vname] = this.vision(t);
    const fu = this.final.uniforms;
    fu.uVision.value.set(f1, f2, f3);
    fu.uFrame.value = frame;
    fu.uCrt.value = clamp01((t - 111.2) / 1.8);
    let gl = 0;
    for (const c of [3, 21, 31, 37, 46, 52, 66, 76, 88, 100, 80.5, 83, 85.5]) gl = Math.max(gl, 1 - Math.abs(t - c) / 0.22);
    fu.uGlitch.value = clamp01(gl);
    const dashOn = t >= 94 && t < 100;
    fu.uSceneA.value = dashOn ? 0 : 1;
    fu.uHudA.value = 1;
    const hf = this.hudFrame(t, frame, cam, vname);
    hf.panel = this.hudMode === 'panel';
    this.last = hf;
    drawHud(this.hudCtx, hf);
    this.hudTex.needsUpdate = true;
    this.scene.visible = !dashOn;
    this.composer.render();
  }

  // ---------------- HUD の中身（すべて実測値か公表値） ----------------
  private project(v: THREE.Vector3): { x: number; y: number } | null {
    const p = v.clone().project(this.camera);
    if (p.z > 1 || p.z < -1 || Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1) return null;
    return { x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H };
  }

  /** 字幕：[開始秒, 文] の並びから、今の 1 行と打ち出し開始からの秒 */
  private rx(t: number, list: [number, string][]): [string, number] {
    let cur: [number, string] = [t, ''];
    for (const x of list) if (t >= x[0]) cur = x;
    return [cur[1], t - cur[0]];
  }

  /** ある通し距離に達する時刻 */
  private tOfS(s: number) {
    for (const p of this.pace) if (s <= p.s1 + 1e-6) {
      let lo = p.t0, hi = p.t1;
      for (let i = 0; i < 30; i++) { const m = (lo + hi) / 2; if (this.sAt(m) < s) lo = m; else hi = m; }
      return hi;
    }
    return this.pace[this.pace.length - 1]?.t1 ?? 0;
  }

  private legLen(mode: Leg['mode'], nth = 0) { return this.journey.legs.filter((l) => l.mode === mode)[nth]?.len ?? 0; }

  private hudFrame(t: number, frame: number, cam: Cam, vision: string): HudFrame {
    const ph = phaseAt(t);
    const b = this.b, c = b.counts, T = this.target, J = this.journey, S = J.sc;
    const labels: Label[] = [];
    const L = (v: THREE.Vector3, l: Omit<Label, 'x' | 'y'>) => { const p = this.project(v); if (p) labels.push({ ...p, ...l }); };
    const g = (x: number, z: number, y = 0) => new THREE.Vector3(x, J.ground(x, z) + y, z);
    const school = g(T.school.x, T.school.z);
    const role = (r: Stop['role']) => J.stops.find((x) => x.role === r);
    const s = this.sAt(t);
    const { p: R, leg } = journeyAt(J, s, new THREE.Vector3());
    const bldg = b.areas.reduce((a, x) => a + x.buildings, 0);
    const lod2 = b.areas.reduce((a, x) => a + x.lod2, 0);
    const walk1 = S.sea ? this.legLen('walk', 0) : 0, walk2 = this.legLen('walk', 1), mallM = this.legLen('mall');
    const railLegs = J.legs.filter((l) => l.mode === 'rail');
    const railM = railLegs.reduce((a, l) => a + l.len, 0);
    const km = (m: number) => (m / 1000).toFixed(1);
    const op = S.op;
    const dist = `DIST ${fmtInt(s)} / ${fmtInt(J.total)} M`;
    let src: string[] = [], tel: string[] = [], rxl: [number, string][] = [];
    const plateau = this.sources.plateau ? 'PLATEAU 3D CITY MODEL (MLIT)' : 'OSM BUILDINGS';
    const tgt = `TARGET: ${S.schoolEn} // SECTOR ${S.sector}`;
    const L0 = S.legs[0], LZ = S.legs[S.legs.length - 1];
    const board = role('board'), deep = role('deep'), arrive = role('arrive'), ml = role('mall');
    const transfers = J.stops.filter((x) => x.role === 'transfer');
    const pub = S.published[0];
    const tR = deep ? this.tOfS(deep.s) : 0;
    const net = !!J.walknet;
    const Cr = this.corridor;
    const allSub = S.legs.every((x) => x.subway);
    const platLabel = (r: Stop['role'], ground: string, accent = false, ri?: number) => {
      const p = J.platforms.find((x) => x.role === r && (ri === undefined || x.ri === ri));
      if (!p) return;
      const sw = S.legs[p.ri]?.subway;
      L(p.p, { text: p.published ? `${p.name} -${p.published} M` : `${p.name} PLATFORM`, jp: p.ja, sub: p.published ? `${p.line} // TOEI PUBLISHED` : sw ? `${p.line ? p.line + ' // ' : ''}DEPTH EST — NO VALUE` : S.legs[p.ri]?.ja, accent });
      if (ground) L(p.p.clone().setY(p.ground), { text: ground, sub: 'GSI DEM' });
    };
    const curRi = leg.mode === 'rail' ? leg.ri ?? 0 : (railLegs.filter((l) => l.s0 <= s).pop()?.ri ?? 0);
    switch (ph.key) {
      case 'boot':
        src = [`■ SRC ${plateau} // GSI DEM // GSI BUILDINGS // MLIT KSJ — PROCESSED`];
        tel = [`BLDG ${fmtInt(bldg)}`, `JOURNEY ${km(J.total)} KM`, `LEGS ${J.legs.length}`];
        rxl = [[0.3, 'BRIEFING START // OPEN DATA ONLY']];
        break;
      case 'macro': {
        const h = this.u.uScanH.value;
        const seg = this.contourCum.filter((x) => x.h <= h).pop()?.n ?? 0;
        src = ['■ SRC GSI ELEVATION TILE (DEM_PNG Z9) — CONTOURS GENERATED'];
        tel = [`SEG ${fmtInt(seg)} / ${fmtInt(c.contourSeg)}`, `SCAN ≤ ${fmtInt(Math.max(0, h))} M`, 'MAJOR 25M // MINOR 5M', `ALT ×${VEX}`];
        rxl = [[3, tgt], [6.6, `KANTO DEM SCAN // ${fmtInt(c.contourSeg)} SEG // PLAINS FIRST`]];
        if (t > 7.5) L(school, { text: `SECTOR ${S.sector}`, jp: S.sectorJa, sub: `${T.school.lat.toFixed(4)}N ${T.school.lng.toFixed(4)}E`, lock: true, accent: true });
        break;
      }
      case 'overlay': {
        src = ['■ SRC GSI DEM // E-STAT CENSUS 2020 500M MESH // GSI VECTOR TILE BUILDINGS // MLIT KSJ S12 RIDERSHIP 2023', '— PROCESSED // FOOT TRAFFIC = SIM FROM RIDERSHIP'];
        const n = (t >= 9 ? 1 : 0) + (t >= 11.5 ? 1 : 0) + (t >= 14 ? 1 : 0) + (t >= 16.5 ? 1 : 0);
        tel = [`LAYERS ${n} / 4`, `TERRAIN ${fmtInt(c.contourSeg)} SEG`];
        if (t >= 11.5) tel.push(`POP ${fmtInt(c.popTotal)} // ${fmtInt(c.popCells)} CELLS`);
        if (t >= 14) tel.push(`STRUCTURES ${fmtInt(c.structures)}`);
        if (t >= 16.5) tel.push(`FOOT TRAFFIC ${fmtInt(c.riders)} STN // SIM`);
        rxl = [
          [9, 'LAYER 1 // TERRAIN // GSI DEM'], [11.5, `LAYER 2 // POPULATION // ${fmtInt(c.popCells)} CELLS // 1 M = ${(1 / POP_M).toFixed(1)} PERSONS`],
          [14, `LAYER 3 // STRUCTURES // ${fmtInt(c.structures)} BUILDINGS`], [16.5, `LAYER 4 // FOOT TRAFFIC // ${fmtInt(c.riders)} STATIONS // R 300 M // SIM`],
          [19.5, `OVERLAY 4 LAYERS // ${fmtInt(c.cells)} CELLS × 100 M`],
        ];
        if (t > 17 && b.heatPeak) L(new THREE.Vector3(b.heatPeak.x, b.heatPeak.y * this.u.uHeatGrow.value, b.heatPeak.z), { text: `PEAK ${fmtInt(b.heatPeak.v)} /DAY`, jp: `${b.heatPeak.name}`, sub: 'S12 2023 // SIM' });
        if (t > 9.5) L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        break;
      }
      case 'corridor': {
        src = ['■ SRC 4 LAYERS ABOVE — LOW-DENSITY PATH COMPUTED IN-BROWSER (WEIGHTS = SIM)'];
        tel = [`CELLS ${fmtInt(c.cells)}`, `THIN ${fmtInt(Cr.thin)} (LOWEST 25%)`, `PATH ${km(this.pathLen())} KM`];
        rxl = [[21, `LOW-DENSITY PATH // ${fmtInt(Cr.thin)} THIN CELLS`], [25.5, 'TARGET AT THE FOOT OF THE HEAT PEAK // NO FRONT ENTRY'], [28, `PATH LEADS TO ${S.sea ? 'THE SEA' : 'THE ENTRY'} // OUR ENTRY POINT: ${S.entry.name}`]];
        const hp = b.heatNear ?? b.heatPeak;
        if (hp && t > 25.5 && t < 29) L(new THREE.Vector3(hp.x, hp.y * this.u.uHeatGrow.value, hp.z), { text: `HEAT PEAK ${fmtInt(hp.v)} /DAY`, jp: hp.name, sub: 'S12 2023 // SIM' });
        L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        if (t > 26) L(this.entry, { text: `ENTRY ${S.entry.name}`, jp: S.entry.ja, lock: true, accent: true });
        break;
      }
      case 'sea':
        src = [`■ SRC GSI DEM // ${plateau}${lod2 ? ' LOD2/LOD1' : ''} — PROCESSED`];
        tel = [dist, `BLDG ${fmtInt(this.tk.buildings)}${this.tk.lod2 ? ` (LOD2 ${fmtInt(this.tk.lod2)})` : ''}`, `EDGES ${fmtInt(this.tk.edges)}`];
        rxl = [[31, `OUR ENTRY POINT: ${S.entry.name}${S.sea ? ` // FROM ${S.sea.name}` : ''}`], [33.4, `BUILD-UP ${fmtInt(this.tk.buildings)} STRUCTURES // EDGE → FACE`]];
        L(this.entry, { text: S.entry.name, jp: S.entry.ja, lock: true, accent: true });
        break;
      case 'walk':
        src = [net ? '■ SRC MLIT PEDESTRIAN NETWORK (G-SPATIAL INFO CENTER) // ' + plateau + ' — CROWD = SIM' : `■ SRC ${plateau} // GSI ROAD CENTERLINE — CROWD = SIM`];
        tel = [dist, `WALK ${fmtInt(walk1)} M`, net ? `LINKS ${fmtInt(c.netLinks)} // CROSSWALK ${fmtInt(c.crossings)}` : `ROADS ${fmtInt(this.tk.roads)}`, `CROWD ${fmtInt(c.crowd)} // SIM`];
        rxl = [[37, `ON FOOT // ${S.entry.name} → ${L0.from.en} STN // ${fmtInt(walk1)} M`], [41, net ? `PEDESTRIAN NETWORK // ${fmtInt(c.crossings)} CROSSWALKS // CROWD = SIM` : 'CROWD POINTS ARE SIMULATED // NOT MEASURED']];
        if (board) L(g(board.p.x, board.p.z), { text: `${L0.from.en} STN`, jp: board.ja, sub: L0.en, lock: true, accent: true });
        break;
      case 'down':
        src = [`■ SRC MLIT KSJ N02 RAIL — ${L0.subway ? 'PLATFORM DEPTH ESTIMATED // ' : ''}NO STATION INTERIOR DATA`];
        tel = [dist, `LINE ${L0.code ? L0.code + ' // ' : ''}${L0.en}`, L0.subway ? `DEPTH ×${DEPTH_X} // EST` : 'SURFACE LINE', 'DEPARTURE --:--'];
        rxl = [[46, `${L0.from.en} STN // ${L0.en} // TIMETABLE N/A`], [49, L0.subway ? `SECTION VIEW // DEPTH ×${DEPTH_X} // ESTIMATED — NO VALUES SHOWN` : 'PLATFORM // SURFACE LINE']];
        platLabel('board', 'GROUND');
        break;
      case 'tunnel': {
        const Lg = S.legs[curRi] ?? L0;
        src = ['■ SRC MLIT KSJ N02 RAIL' + (allSub ? ` // DEPTH EST ×${DEPTH_X}` : ' // SUBWAY DEPTH EST'), ...(pub ? [`${pub.en} ${pub.depth} M = ${pub.source}`] : [])];
        tel = [dist, `LINE ${Lg.code ? Lg.code + ' // ' : ''}${Lg.en}`, `${Lg.from.en} → ${Lg.to.en}`, `RAIL ${km(railM)} KM // ${S.legs.length} LINES`, Lg.subway ? `DEPTH ×${DEPTH_X} // EST` : 'SURFACE LINE'];
        rxl = [[52, `${L0.en} // ${L0.from.en} → ${L0.to.en} // ${km(railLegs[0]?.len ?? 0)} KM`]];
        if (deep && pub) rxl.push([Math.max(53, tR - 1.6), `${pub.en} // DEEPEST TOEI STATION // -${pub.depth} M (PUBLISHED)`]);
        for (const tr of transfers) {
          const Lt = S.legs[tr.ri!];
          rxl.push([Math.max(53, this.tOfS(tr.s) - 0.6), `TRANSFER ${Lt.from.en} // ${Lt.en} → ${Lt.to.en} // ${km(railLegs.find((l) => l.ri === tr.ri)?.len ?? 0)} KM`]);
        }
        rxl.sort((a, z) => a[0] - z[0]);
        if (deep && Math.abs(s - deep.s) < 1600) platLabel('deep', 'GROUND', true);
        for (const tr of transfers) if (Math.abs(s - tr.s) < 1600) platLabel('transfer', '', false, tr.ri);
        if (arrive && arrive.s - s < 1600) platLabel('arrive', '');
        if (t < 55) platLabel('board', '');
        break;
      }
      case 'mall':
        src = [ml ? `■ SRC PLATEAU UNDERGROUND MALL LOD4 (MLIT) — PROCESSED // DEPTH ×${DEPTH_X}` : '■ SRC MLIT KSJ N02 RAIL // GSI DEM — NO STATION INTERIOR DATA'];
        tel = [dist, ml ? `MALL WALK ${fmtInt(mallM)} M` : `TO TARGET ${fmtInt(Math.max(0, J.total - s))} M`, ...(ml ? [`MALL LEVELS ${this.ao.mallLevels}`] : []), `LEVEL ${leg.mode === 'up' ? 'CLIMB' : ml ? 'MALL' : 'GROUND'}`];
        rxl = ml ? [[66, `${LZ.to.en} STN // CLIMB ${this.ao.mallLevels} LEVELS // PLATEAU LOD4`], [70, `SUB-SURFACE WALK // ${fmtInt(mallM)} M`]] : [[66, `${LZ.to.en} STN // EXIT TO SURFACE`]];
        if (ml) L(ml.p, { text: 'UNDERGROUND MALL', jp: ml.ja, sub: 'PLATEAU LOD4' });
        else if (arrive) L(g(arrive.p.x, arrive.p.z), { text: `${LZ.to.en} STN`, jp: arrive.ja, sub: 'EXIT' });
        L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        break;
      case 'run': {
        const rem = Math.max(0, J.total - s);
        src = [`■ SRC GSI ROAD CENTERLINE // ${plateau} — CROWD = SIM`];
        tel = [dist, `TO TARGET ${fmtInt(rem)} M`, `CROWD ${fmtInt(c.crowd)} // SIM`, `ON ROUTE ${fmtInt(c.crowdOnRoute)}`];
        rxl = [[76, `SURFACE RUN // ${fmtInt(walk2)} M TO TARGET // CROWD = SIM`], [80.5, 'VISION THERMAL // AVOID HEAT'], [83, 'VISION NIGHT'], [86.6, `TARGET ${S.schoolEn} // LOCK`]];
        L(school, { text: 'TARGET', jp: T.school.name, sub: `${fmtInt(rem)} M`, lock: true, accent: true });
        break;
      }
      case 'punch':
        if (t < 94) {
          src = [`■ SRC MLIT KSJ P29 SCHOOL DATA (FY2023) // ${plateau} — PROCESSED`];
          tel = ['TGT LOCK', `WALK ${fmtInt(walk2)} M`, `JOURNEY ${km(J.total)} KM`];
          rxl = [[88.3, `OBJECTIVE // ${S.schoolEn}`]];
        } else {
          src = ['■ SRC ALL LAYERS ABOVE — ANALYSIS COMPUTED IN-BROWSER'];
          tel = ['WINDOWS 15', 'VIEWS 3'];
          rxl = [[94, 'TARGET ANALYSIS // 15 WINDOWS // ALL VALUES FROM OPEN DATA']];
        }
        break;
      case 'epi': {
        const top = b.wards[b.topWardIdx], mine = b.wards[b.wardIdx];
        src = ['■ SRC MLIT KSJ P29 SCHOOL DATA (FY2023) — JUNIOR HIGH / SECONDARY / COMPULSORY'];
        tel = [`SCHOOLS ${fmtInt(c.schools)}`, `23 WARDS ${b.wards.filter((w) => wardEn(w.name) !== w.name).reduce((a, w) => a + w.count, 0)}`];
        rxl = [[100, mine && top ? `${wardEn(mine.name)} ${mine.count} SCHOOLS // MAX ${wardEn(top.name)} ${top.count}` : 'SCHOOL DISTRIBUTION']];
        for (const [i, k] of [[b.wardIdx, 'TARGET WARD'], [b.topWardIdx, 'MAX']] as const) {
          const w = this.wardCentroid.get(i);
          if (w && t > 103 && !(k === 'MAX' && i === b.wardIdx)) L(w.clone().setY(420), { text: `${k} ${wardEn(b.wards[i].name)}`, jp: b.wards[i].name, sub: `${b.wards[i].count} SCHOOLS`, accent: k !== 'MAX' });
        }
        break;
      }
      case 'off':
        src = ['■ SRC GSI // MLIT PLATEAU / KSJ / PEDESTRIAN NETWORK // E-STAT'];
        tel = [`JOURNEY ${km(J.total)} KM`, 'BRIEFING END'];
        rxl = [[108, `${S.entry.name} → ${S.sector} // ${S.sea ? 'WALK · ' : ''}TRAIN · ${ml ? 'UNDERGROUND · ' : ''}ON FOOT // ${km(J.total)} KM`], [110.6, 'END OF BRIEFING // SIGNAL OFF']];
        L(this.entry, { text: S.entry.name, jp: S.entry.ja });
        L(school, { text: 'TARGET', jp: T.school.name, accent: true });
        break;
    }
    let [rx, rxT] = this.rx(t, rxl);
    let sub = this.subtitle(t, { walk1, rem: Math.max(0, J.total - s) });
    if (ph.key === 'punch' && t < 94 && this.pages.length) {
      // 学校紹介：Found it. のあと、ページごとに字幕と RX を差し替える
      const oT = t - 88.4 + this.holdT, k = Math.floor((oT - Film.PAGE0) / Film.PAGE);
      if (k >= 0 && k < this.pages.length) {
        const a0 = Film.PAGE0 + k * Film.PAGE, pt = oT - a0;
        sub = { text: this.pages[k].ja, t: pt, a: 1 - ss(Film.PAGE - 0.2, Film.PAGE, pt) };
        rx = this.pages[k].en; rxT = pt;
      } else if (k >= this.pages.length) sub = undefined;
    }
    // ウェイポイント（道のりの立ち寄り地点。通り過ぎたら CLEAR、次の 1 つが LOCK）
    const going = t >= 31 && t < 88.4;
    let lockSet = false;
    const waypoints: Waypoint[] = J.stops.map((st) => {
      let status: Waypoint['status'] = '----';
      if (t >= 88.4) status = st.role === 'target' && t < 94 ? 'LOCK' : 'CLEAR';
      else if (going) {
        if (s >= st.s - 1) status = 'CLEAR';
        else if (!lockSet) { status = 'LOCK'; lockSet = true; }
      } else if (st.role === 'target' && t >= 3) status = 'LOCK';
      else if ((st.role === 'entry' || (!S.sea && st.role === 'board')) && t >= 26) status = 'LOCK';
      const label = st.role === 'deep' && st.depth ? `${st.name} -${st.depth}M` : st.name;
      return { label, jp: st.ja, status };
    });
    const camH = this.camera.position.y;
    const under = leg.mode !== 'sea' && leg.mode !== 'walk' && t >= 46 && t < 76 && J.ground(R.x, R.z) - R.y > 2;
    const depth = J.ground(R.x, R.z) - R.y;
    return {
      t, frame, phase: ph.key === 'punch' && t < 94 ? 'OBJECTIVE' : this.phaseName(ph.key, ph.name), op, vision,
      src, tel, rx, rxT, labels, sub,
      scale: under ? { kind: 'DEPTH', value: Math.max(0, depth), max: 100, note: `×${DEPTH_X} EST` } : { kind: 'ALT', value: camH, max: camH > 5000 ? 120000 : 3000, note: camH > 5000 ? '0–120 KM' : '0–3 KM' },
      waypoints, cam: { rng: cam.rng, tilt: cam.tilt, hdg: cam.hdg },
      title: t < 3.2 ? { a: Math.min(ss(0.2, 0.8, t), 1 - ss(2.6, 3.0, t)), lines: [document.title.split('—')[0].trim() || 'TOKYO SCHOOL MAP', tgt, 'OPEN DATA ONLY // ALL FRAMES RENDERED BY CODE'], jp: `${S.school} ／ ${S.sectorJa}` } : undefined,
      fold: t < 108.5 ? 1 : 1 - ss(108.5, 109.3, t),
      dash: ph.key === 'punch' && t >= 94 && this.dash ? this.dash : undefined, dashT: t - 94,
      objective: ph.key === 'punch' && t < 94 && this.dash ? {
        t: t - 88.4 + this.holdT, a: ss(88.4, 88.9, t) * (1 - ss(93.6, 94, t)), stamp: this.stampAt(t - 88.4 + this.holdT), stamps: this.pages.map((x) => x.stamp),
        en: (T.school.en || S.schoolEn).toUpperCase(),
        address: (T.school.addressEn || T.school.address).toUpperCase(),
        code: `JHS-${String(T.school.idx + 1).padStart(3, '0')}`,
        src: `■ SRC GSI SEAMLESS AERIAL PHOTO // ${plateau} // MLIT KSJ P29 // JAPAN POST ZIP — PROCESSED`,
        aerial: this.aerial, views: this.dash.views, radar: this.dash.radar, radarLabels: this.dash.radarLabels,
        contour: this.dash.contour, contourR: this.dash.contourR, site: this.site, waypoints,
      } : undefined,
      chart: ph.key === 'epi' ? this.chart(t) : undefined,
      sceneAccents: this.u.uRouteA.value > 0.05 && !(t >= 88.4 && t < 100) ? 1 : 0,
    } as HudFrame;
  }

  /** フェーズの表示名（地上の鉄道だけのときは TUNNEL ではなく RAIL） */
  phaseName(key: string, name: string) {
    const S = this.journey.sc;
    if (key === 'tunnel' && !S.legs.every((l) => l.subway)) return 'RAIL RUN';
    if (key === 'down' && !S.legs[0]?.subway) return 'PLATFORM';
    if (key === 'mall' && !this.journey.legs.some((l) => l.mode === 'mall')) return 'EXIT';
    return name;
  }

  private pathLen() {
    const P = this.corridor.path;
    let L = 0;
    for (let i = 1; i < P.length; i++) L += Math.hypot(P[i][0] - P[i - 1][0], P[i][1] - P[i - 1][1]);
    return L;
  }

  /** 日本語字幕（YouTube のナレーションを、このサービスの道のりに置き換えたもの） */
  private subtitle(t: number, v: { walk1: number; rem: number }): HudFrame['sub'] {
    const b = this.b, J = this.journey, S = J.sc;
    const top = b.wards[b.topWardIdx], mine = b.wards[b.wardIdx];
    const r10 = (m: number) => fmtInt(Math.round(m / 10) * 10);
    const L0 = S.legs[0], LZ = S.legs[S.legs.length - 1];
    const hasMall = J.legs.some((l) => l.mode === 'mall');
    // 地下鉄（52〜66 秒）の字幕：乗った路線 → 最深部（公表値があれば）→ 乗り換えごとに 1 行
    const rail: [number, string][] = [[52.3, `${L0.subway ? '地上には出ないわ。' : ''}${L0.ja}で${L0.to.n}へ。`]];
    const deep = J.stops.find((x) => x.role === 'deep');
    if (deep && S.published[0]) rail.push([this.tOfS(deep.s) - 1.6, `一番深いのは${S.published[0].n}、地下${S.published[0].depth}m。都営の公表値よ。`]);
    for (const tr of J.stops.filter((x) => x.role === 'transfer')) {
      const L = S.legs[tr.ri!];
      rail.push([this.tOfS(tr.s) - 0.6, `${L.from.n}で${L.ja}に乗り換えて、${L.to.n}へ。`]);
    }
    rail.sort((a, z) => a[0] - z[0]);
    const railRows: [number, number, string][] = rail.map(([a, x], i) => [Math.max(52.3, a), i + 1 < rail.length ? Math.max(52.5, rail[i + 1][0] - 0.2) : 65.8, x]);
    const list: [number, number, string][] = [
      [3.2, 8.8, `作戦領域、東京。目標は${S.sectorJa}、${S.school}。`],
      [9.2, 20.8, '地形、人口、建物、人の動き。4つを重ねるわ。'],
      [21.2, 25.3, '人も熱も薄い筋は、ここ。'],
      [25.5, 30.8, `熱の山のふもとが目標。正面からは入らないわ。この筋は${S.sea ? '海' : S.entry.ja}へ続く。`],
      [31.2, 36.8, S.sea ? `入り口は${S.entry.ja}。船で${S.entry.ja}桟橋に着けるわ。` : `入り口は${S.entry.ja}。ここから乗るわ。`],
      ...(S.sea ? [[37.2, 45.8, `桟橋から${L0.from.n}駅までは歩く。${r10(v.walk1)}m。`] as [number, number, string]] : []),
      [46.2, 48.8, `${L0.from.n}から${L0.ja}。発車時刻はデータにないわ。時計は横棒のまま。`],
      [49.0, 51.9, `${L0.from.n}駅、ホームへ${L0.subway ? '降りる' : '上がる'}わ。`],
      ...railRows,
      [66.2, 75.8, hasMall ? `${LZ.to.n}駅。地下の階を上がって、地上へ。` : `${LZ.to.n}駅。${LZ.subway ? 'ホームから地上へ上がるわ。' : '改札を出て、地上へ。'}`],
      [76.2, 80.3, '後は走るわ。人だらけね。避けながら行くわ。'],
      [80.5, 82.9, 'Crowd everywhere.'],
      [83.0, 84.8, 'Weaving through.'],
      [85.0, 88.1, `目標まで、あと${r10(v.rem)}m。`],
      [88.3, 88.4 + Film.PAGE0 - 0.1, `Found it. ${S.school}.`],
      [94, 99.8, '解析の窓は15枚。数字はすべてオープンデータから。'],
      [100.3, 107.9, mine && top ? `${mine.name}の中学校は${mine.count}校。一番多いのは${top.name}の${top.count}校。` : '23区の中学校の数を比べるわ。'],
      [108.2, 112.4, '以上。いってらっしゃい。'],
    ];
    for (const [a, z, text] of list) if (t >= a && t < z) return { text, t: t - a, a: 1 - ss(z - 0.25, z, t) };
    return undefined;
  }

  private chart(t: number): HudFrame['chart'] {
    const b = this.b;
    const wards = b.wards.map((w, i) => ({ ...w, i })).filter((w) => wardEn(w.name) !== w.name).sort((a, c) => c.count - a.count);
    const rows = wards.slice(0, 10);
    if (!rows.some((w) => w.i === b.wardIdx) && b.wardIdx >= 0 && wardEn(b.wards[b.wardIdx].name) !== b.wards[b.wardIdx].name) rows.push(wards.find((w) => w.i === b.wardIdx)!);
    return {
      a: ss(101, 102.2, t) * (1 - ss(107.4, 108, t)),
      title: '23 WARDS // JUNIOR HIGH SCHOOLS (P29 FY2023)',
      rows: rows.map((w) => ({ name: wardEn(w.name), jp: w.name, v: w.count, target: w.i === b.wardIdx, top: w.i === b.topWardIdx })),
    };
  }

  // ---------------- オチの解析ウィンドウ（読み込み後に 1 回だけ計算） ----------------
  prepareDash(): Dash {
    const b = this.b, T = this.target, J = this.journey;
    const aoIn = this.areasIn.find((a) => a.key === 'goal')!;
    // 3 アングル：真上・斜め・寄り（実際のシーンから描画。学校側のエリアだけ）
    const cam0: Cam = { c: new THREE.Vector3(), rng: 1, tilt: 30, hdg: 0 };
    this.layers(80, cam0);
    const u = this.u;
    u.uRunnerA.value = 0; u.uCrowdA.value = 0; u.uCut.value = 0; u.uRouteP.value = J.total; u.uPlatA.value = 0; u.uNetA.value = 0;
    this.tk.group.visible = false;
    this.area(this.ao, { on: true, center: this.shibuya, r: 1e6, edge: 1, face: 1, road: 1 });
    b.wide.visible = false; b.clipFront.constant = 1e9; b.clipFront.normal.set(0, 0, 1);
    const Sc = new THREE.Vector3(T.school.x, J.ground(T.school.x, T.school.z), T.school.z);
    const views = ([[Sc, 700, 89.5, 0], [Sc, 560, 32, 135], [Sc, 190, 24, 220]] as const).map(([c, rng, tilt, hdg]) => {
      this.placeCamera({ c, rng, tilt, hdg });
      const w = 480, h = 300;
      const rt = new THREE.WebGLRenderTarget(w, h, { samples: 4 });
      this.renderer.setRenderTarget(rt);
      this.renderer.setClearColor(PALETTE.bg);
      this.renderer.clear();
      this.renderer.render(this.scene, this.camera);
      const px = new Uint8Array(w * h * 4);
      this.renderer.readRenderTargetPixels(rt, 0, 0, w, h, px);
      this.renderer.setRenderTarget(null);
      rt.dispose();
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const id = new ImageData(w, h);
      for (let y = 0; y < h; y++) id.data.set(px.subarray((h - 1 - y) * w * 4, (h - y) * w * 4), y * w * 4);
      for (let i = 3; i < id.data.length; i += 4) id.data[i] = 255;
      cv.getContext('2d')!.putImageData(id, 0, 0);
      return cv;
    });
    // エッジ抽出（Sobel）
    const src = views[2].getContext('2d')!.getImageData(0, 0, 480, 300);
    const lum = (i: number) => (src.data[i * 4] * 0.299 + src.data[i * 4 + 1] * 0.587 + src.data[i * 4 + 2] * 0.114);
    const edge = document.createElement('canvas'); edge.width = 480; edge.height = 300;
    const eo = new ImageData(480, 300);
    for (let y = 1; y < 299; y++) for (let x = 1; x < 479; x++) {
      const i = y * 480 + x;
      const gx = -lum(i - 481) - 2 * lum(i - 1) - lum(i + 479) + lum(i - 479) + 2 * lum(i + 1) + lum(i + 481);
      const gy = -lum(i - 481) - 2 * lum(i - 480) - lum(i - 479) + lum(i + 479) + 2 * lum(i + 480) + lum(i + 481);
      const m = Math.min(255, Math.hypot(gx, gy));
      eo.data.set([m, m, m, 255], i * 4);
    }
    edge.getContext('2d')!.putImageData(eo, 0, 0);
    // 輝度ヒストグラム（3 枚の合計, 48 階級）とパレット（斜めの絵, 4bit 量子化で多い色）
    const hist = new Array(48).fill(0);
    const pal = new Map<number, number>();
    views.forEach((v, k) => {
      const d = v.getContext('2d')!.getImageData(0, 0, 480, 300).data;
      for (let i = 0; i < d.length; i += 16) {
        const l = d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114;
        if (l > 6) hist[Math.min(47, Math.floor(l / 256 * 48))]++;
        if (k === 1 && l > 14) { const q = ((d[i] >> 4) << 8) | ((d[i + 1] >> 4) << 4) | (d[i + 2] >> 4); pal.set(q, (pal.get(q) ?? 0) + 1); }
      }
    });
    const palette = [...pal.entries()].sort((a, c) => c[1] - a[1]).slice(0, 6).map(([q]) => '#' + [q >> 8, (q >> 4) & 15, q & 15].map((v) => (v * 17).toString(16).padStart(2, '0')).join(''));
    // 建物の高さ（10m 刻み・0〜200m。学校側のエリア）
    const data = aoIn.data;
    const hs = data.plateau ? data.plateau.heights : data.buildings.map((x) => x.height);
    const heights = new Array(20).fill(0);
    for (const h of hs) heights[Math.min(19, Math.floor(h / 10))]++;
    // 人口：学校のまわり 8 方位の 500m メッシュ
    const near = (lat: number, lng: number) => {
      let best = 0, bd = Infinity;
      for (const c of this.wide.pop) { const d = Math.hypot((c.lat - lat) * 111000, (c.lng - lng) * 91000); if (d < bd) { bd = d; best = c.pop; } }
      return bd < 400 ? best : 0;
    };
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    const radar = dirs.map((_, i) => { const a = (i / 8) * Math.PI * 2; return near(T.school.lat + (Math.cos(a) * 500) / 111000, T.school.lng + (Math.sin(a) * 500) / 91000); });
    // 近い駅の乗降客数
    const dist = (c: [number, number]) => Math.hypot((c[1] - T.school.lat) * 111000, (c[0] - T.school.lng) * 91000);
    const riders = [...this.wide.riders].sort((a, c) => dist(a.c) - dist(c.c)).slice(0, 5).map((r) => ({ name: r.n, v: r.v, d: dist(r.c) }));
    // 道のりの地表の標高（国土地理院 DEM。地下の深さは推定なので入れない）
    const profile: number[] = [];
    const p = new THREE.Vector3();
    const worldMin = this.worldMinOf();
    for (let i = 0; i <= 120; i++) { journeyAt(J, (J.legs[1]?.s0 ?? 0) + ((J.total - (J.legs[1]?.s0 ?? 0)) * i) / 120, p); profile.push(J.ground(p.x, p.z) + worldMin); }
    // 学校まわり 8km の等高線
    const contour: Dash['contour'] = [];
    const C = this.wide.contours;
    if (C) {
      const [ox, oz] = this.frame.project(C.origin.lat, C.origin.lng);
      for (let k = 0; k < C.segments && contour.length < 6000; k++) {
        const o = k * 4;
        const ax = C.seg[o] * C.unit + ox - T.school.x, az = C.seg[o + 1] * C.unit + oz - T.school.z;
        if (Math.abs(ax) > 8000 || Math.abs(az) > 8000) continue;
        contour.push([ax, az, C.seg[o + 2] * C.unit + ox - T.school.x, C.seg[o + 3] * C.unit + oz - T.school.z]);
      }
    }
    // 群衆の点群（見立て）。学校側の徒歩区間だけ
    const cloud: [number, number][] = [];
    const crowdObj = b.journeyG.getObjectByName('crowd') as THREE.Points | undefined;
    if (crowdObj) {
      const pa = crowdObj.geometry.getAttribute('position') as THREE.BufferAttribute;
      const R = aoIn.data.radius;
      const pts: [number, number][] = [];
      for (let i = 0; i < pa.count; i += 2) {
        const dx = pa.getX(i) - T.school.x, dz = pa.getZ(i) - T.school.z;
        if (Math.abs(pa.getX(i) - aoIn.offset.x) <= R && Math.abs(pa.getZ(i) - aoIn.offset.z) <= R) pts.push([dx, dz]);
      }
      let ext = 1;
      for (const [x, z] of pts) ext = Math.max(ext, Math.abs(x), Math.abs(z));
      for (const [x, z] of pts) cloud.push([x / ext, z / ext]);
    }
    // 人口の熱分布（11×11 の 500m メッシュ）
    const n = 11, tv = new Array(n * n).fill(0);
    for (const c of this.wide.pop) {
      const i = Math.round((c.lng - T.school.lng) * 91000 / 500) + 5, j = Math.round(-(c.lat - T.school.lat) * 111000 / 500) + 5;
      if (i >= 0 && j >= 0 && i < n && j < n) tv[j * n + i] = Math.max(tv[j * n + i], c.pop);
    }
    // 学校の密度
    const density = [1, 2, 3].map((r) => ({ r, n: this.wide.schools.filter((s) => s.n !== T.school.name && dist(s.c) <= r * 1000).length }));
    const popHere = near(T.school.lat, T.school.lng);
    const sorted = [...hs].sort((a, c) => a - c);
    const elev = J.ground(T.school.x, T.school.z) + this.worldMinOf();
    this.site = [
      { k: 'BLDG', v: hs.length, max: Math.max(hs.length, 4000), unit: '' },
      { k: 'H MED', v: sorted[Math.floor(sorted.length / 2)] ?? 0, max: 60, unit: 'M' },
      { k: 'H MAX', v: sorted[sorted.length - 1] ?? 0, max: 250, unit: 'M' },
      { k: 'POP 500M', v: popHere, max: Math.max(popHere, 20000), unit: '' },
      { k: 'JHS 1KM', v: density[0].n, max: Math.max(density[0].n, 12), unit: '' },
      { k: 'ELEV', v: elev, max: Math.max(elev, 80), unit: 'M' },
      ...(this.aerial ? [{ k: 'GREEN PX', v: this.aerial.green * 100, max: 100, unit: '%' }] : []),
    ];
    {
      const Sx = J.sc, LZ = Sx.legs[Sx.legs.length - 1];
      const nm = T.school.name;
      const kind = /^(.{1,5}?[区市町村]立|都立)/.test(nm) ? 'PUBLIC' : /^(国立|筑波大学|東京学芸大学|お茶の水女子大学|東京大学|東京工業大学)/.test(nm) ? 'NATIONAL' : 'PRIVATE';
      const owner = nm.match(/^(.{1,5}?[区市町村]立|都立)/)?.[1] ?? '';
      const kindJa = kind === 'PUBLIC' ? `${owner}の公立中学校` : kind === 'NATIONAL' ? '国立大学の附属中学校' : '私立の中学校';
      const town = T.school.address.replace(T.school.ward, '').replace(/[\d０-９一二三四五六七八九十].*$/, '');
      const w2 = Math.round((this.legLen('walk', 1) || this.legLen('walk', 0)) / 10) * 10;
      const r = (x: number) => fmtInt(Math.round(x));
      const cand: ({ ja: string; en: string; stamp: string } | null)[] = [
        { ja: `${T.school.ward}${town}。${LZ.to.n}駅から歩いて${fmtInt(w2)}m。`, en: `${(T.school.addressEn.split(',')[1] ?? wardEn(T.school.ward)).trim().toUpperCase()} // ${fmtInt(w2)} M FROM ${LZ.to.en.toUpperCase()} STN.`, stamp: `${fmtInt(w2)}M WALK` },
        { ja: `${kindJa}よ。`, en: `${kind} JUNIOR HIGH SCHOOL.`, stamp: kind },
        hs.length ? { ja: `まわりの建物は${fmtInt(hs.length)}棟。一番高いのは${r(sorted[sorted.length - 1])}m。`, en: `${fmtInt(hs.length)} BUILDINGS AROUND. TALLEST ${r(sorted[sorted.length - 1])} M.`, stamp: `BLDG ${fmtInt(hs.length)}` } : null,
        popHere > 0 ? { ja: `学校のある500m四方に、${fmtInt(popHere)}人が暮らしているわ。`, en: `${fmtInt(popHere)} PEOPLE LIVE IN THIS 500 M MESH.`, stamp: `POP ${fmtInt(popHere)}` } : null,
        this.aerial ? { ja: `空から見ると、緑は${(this.aerial.green * 100).toFixed(1)}%。`, en: `GREEN ${(this.aerial.green * 100).toFixed(1)}% FROM ABOVE.`, stamp: `GREEN ${(this.aerial.green * 100).toFixed(1)}%` } : null,
        { ja: `1km以内に、ほかの中学校が${density[0].n}校。`, en: `${density[0].n} OTHER JUNIOR HIGHS WITHIN 1 KM.`, stamp: `JHS ${density[0].n} / 1KM` },
        { ja: `標高${r(elev)}m。${Sx.entry.ja}から${(J.total / 1000).toFixed(1)}km。ここがゴールよ。`, en: `ELEV ${r(elev)} M. ${(J.total / 1000).toFixed(1)} KM FROM ${Sx.entry.name.toUpperCase()}. ROUTE COMPLETE.`, stamp: 'ROUTE COMPLETE' },
      ];
      this.pages = cand.filter((x): x is { ja: string; en: string; stamp: string } => !!x);
    }
    const S = J.sc;
    const card: [string, string][] = [
      ['NAME', T.school.name], ['WARD', T.school.ward], ['LAT', T.school.lat.toFixed(5)], ['LNG', T.school.lng.toFixed(5)],
      ['ENTRY', S.entry.ja === S.entry.name ? S.entry.ja : `${S.entry.ja}（${S.entry.name}）`], ['LINES', S.legs.map((l) => l.ja).join(' → ')], ['JOURNEY', `${fmtInt(J.total)} M`],
      ['WALK', `${fmtInt(J.legs.filter((l) => l.mode === 'walk' || l.mode === 'mall').reduce((a, l) => a + l.len, 0))} M`],
    ];
    this.dash = {
      title: `OP ${S.op} // ${wardEn(T.school.ward)}`, jp: T.school.name,
      views, edge, hist, palette, heights, radar, radarLabels: dirs, riders, profile, profileLen: J.total - (J.legs[1]?.s0 ?? 0),
      contour, contourR: 8000, cloud, thermal: { n, v: tv }, density, card,
    };
    return this.dash;
  }

  private worldMinOf() { return Math.min(...this.areasIn.map((a) => a.data.dem.min)); }

  dispose() {
    this.renderer.dispose();
    this.scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); (m.material as THREE.Material | undefined)?.dispose?.(); });
  }
}

export { PHASES };
