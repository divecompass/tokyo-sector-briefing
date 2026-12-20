// TOKYO SCHOOL MAP の本編：時刻 t（秒）を与えると、その瞬間の 1 フレームを決定的に描く（No AI Video Rerolls）。
// 流れは YouTube のリファレンスと同じ：ターゲット宣言 → 地形とデータ → 入口（竹芝）→ 歩く → 地下鉄 → 地下街 → 地上を歩いて学校。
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
import { SCENARIO, journeyAt, type AreaIn, type Journey, type Leg } from './journey';
import { finalShader } from './post';
import { drawHud, fmtInt, W, H, type HudFrame, type Label, type Dash, type Waypoint } from './hud';
import { PHASES, PACE, phaseAt, FPS, DURATION } from './timeline';
import { wardEn, type Wide } from './datasets';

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
  private hdgTab: number[] = []; // 通し距離 10m ごとの進行方向（度）
  private pace: { t0: number; t1: number; s0: number; s1: number; mode: string }[] = [];
  private wardCentroid = new Map<number, THREE.Vector3>();
  private contourCum: { h: number; n: number }[] = [];
  private tk: BuiltArea; // 竹芝
  private ao: BuiltArea; // 渋谷・青山（ターゲット側）
  private entry: THREE.Vector3;
  private shibuya: THREE.Vector3;
  private stopS: Record<string, number> = {};
  readonly duration = DURATION;

  constructor(
    canvas: HTMLCanvasElement,
    readonly frame: LocalFrame,
    readonly areasIn: AreaIn[],
    readonly wide: Wide,
    readonly target: Target,
    readonly journey: Journey,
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

    this.b = buildScene(frame, worldMin, areasIn, wide, target, journey, this.u);
    this.scene.add(this.b.root);
    this.tk = this.b.areas.find((a) => a.key === 'takeshiba')!;
    this.ao = this.b.areas.find((a) => a.key === 'aoyama')!;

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
    for (const st of J.stops) this.stopS[st.name] = st.s;
    this.entry = J.stops[0].p.clone();
    const sh = J.stops.find((x) => x.name.startsWith('SHIBUYA'));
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
    const r = this.stopS['ROPPONGI'];
    if (r === undefined) return 0;
    return Math.exp(-((s - r) ** 2) / (2 * 450 * 450));
  }

  // ---------------- カメラ ----------------
  private camAt(t: number): Cam {
    const J = this.journey, T = this.target;
    const Sc = new THREE.Vector3(T.school.x, J.ground(T.school.x, T.school.z), T.school.z);
    const O = this.wide.contours ? new THREE.Vector3(...((p) => [p[0], 0, p[1]] as const)(this.frame.project(this.wide.contours.origin.lat, this.wide.contours.origin.lng))) : Sc.clone();
    const seaH = this.hdgAt(0);
    if (t < 3) return { c: Sc, rng: lerp(2900, 2400, t / 3), tilt: 36, hdg: lerp(-35, -22, t / 3) };
    if (t < 10) {
      const k = ss(5.2, 9.8, t);
      return { c: O.clone().lerp(Sc, k), rng: lerpLog(115000, 22000, k), tilt: lerp(60, 50, k), hdg: lerp(0, 10, k) };
    }
    if (t < 20) {
      // データの層を重ねたあと、入口（竹芝）へ。最後は海側から見る向きにそろえる
      const k = ss(10, 17, t), m = ss(17.2, 20, t);
      const c = Sc.clone().lerp(this.entry, m);
      return { c, rng: lerpLog(lerpLog(22000, 12000, k), 3400, m), tilt: lerp(lerp(50, 44, k), 36, m), hdg: lerp(lerp(10, 25, k), seaH, m) };
    }
    const s = this.sAt(t);
    const { p: R, leg } = journeyAt(J, s, new THREE.Vector3());
    const hd = this.hdgAt(s);
    if (t < 25) {
      // 海から：はじめは入口（竹芝）と自分の両方が入る位置から、上陸に合わせて自分に寄る
      const k = ss(20, 25, t), m = ss(22.5, 25, t);
      return { c: R.clone().lerp(this.entry, 0.5 * (1 - m)), rng: lerpLog(6500, 380, k), tilt: lerp(40, 24, k), hdg: hd + 20 * (1 - m) };
    }
    if (t < 34) return { c: R, rng: lerp(380, 260, ss(25, 26.5, t)), tilt: 22, hdg: hd };
    // 大門で潜る：引きながら真横（断面図）に回り込む
    const side = this.hdgAt(this.pace.find((p) => p.mode === 'rail')?.s0 ?? s) - 90;
    if (t < 38) {
      const k = ss(34, 37.8, t);
      return { c: R, rng: lerp(260, 900, k), tilt: lerp(22, 9, k), hdg: lerp(hd, side + 360 * Math.round((hd - side) / 360), k) };
    }
    if (t < 52) {
      // 地下鉄：真横から追う（進行方向が画面の右）。六本木（公表値のある最深部）では寄る
      const near = this.nearRoppongi(s);
      const k = ss(50.6, 52, t);
      const rail = { c: R.clone(), rng: lerp(1000, 560, near), tilt: lerp(9, 6, near), hdg: hd - 90 };
      if (k <= 0) return rail;
      const h2 = this.hdgAt(this.sAt(52.4));
      return { c: R, rng: lerp(rail.rng, 240, k), tilt: lerp(rail.tilt, 26, k), hdg: lerp(rail.hdg, h2 - 35 + 360 * Math.round((rail.hdg - h2 + 35) / 360), k) };
    }
    if (t < 62) {
      // 地下街：斜め後ろから。手前の地面と建物は断面で切る
      return { c: R, rng: 220, tilt: 26, hdg: hd - 35 };
    }
    if (t < 72) {
      const k = ss(61.6, 62.8, t);
      const lock = ss(70.6, 72, t);
      const c = R.clone().lerp(Sc, lock * 0.7);
      return { c, rng: lerp(lerp(220, 300, k), 360, lock), tilt: lerp(lerp(26, 30, k), 32, lock), hdg: hd - 35 * (1 - k) };
    }
    if (t < 84) return { c: Sc, rng: 1200, tilt: 30, hdg: 80 };
    if (t < 92) {
      const k = ss(84, 89, t);
      const top = this.wardCentroid.get(this.b.topWardIdx) ?? Sc;
      const mine = this.wardCentroid.get(this.b.wardIdx) ?? Sc;
      const c = mine.clone().lerp(top, 0.5);
      return { c: Sc.clone().lerp(c, k), rng: lerpLog(9000, 32000, k), tilt: lerp(40, 52, k), hdg: lerp(10, 25, clamp01((t - 84) / 8)) };
    }
    // 終わり：竹芝から学校までの道のり全体を見渡す
    const k = clamp01((t - 92) / 6);
    const mid = this.entry.clone().lerp(Sc, 0.5);
    void leg;
    return { c: mid, rng: lerp(8200, 7400, k), tilt: 38, hdg: lerp(-20, 5, k) };
  }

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
    // 等高線：関東のスキャン → 層の下敷き → 海から上陸するあいだは海岸線の手がかりとして薄く残す
    u.uContourA.value = t < 3 ? 0 : t < 20 ? lerp(1, 0.45, ss(10, 13, t)) : t < 25 ? lerp(0.45, 0.3, ss(19, 21, t)) * (1 - ss(23.5, 25, t)) : t >= 84 && t < 93 ? 0.35 * ss(84, 86, t) * (1 - ss(92, 93, t)) : 0;
    u.uPopGrow.value = ss(10, 12.5, t);
    u.uPopA.value = win(t, 10, 21, 1.2) * 0.9;
    u.uRailA.value = win(t, 12, 21, 1) * 0.9 + (t > 84 && t < 93 ? 0.25 * win(t, 84, 93) : 0);
    u.uSchoolA.value = win(t, 14, 21, 1) + win(t, 84, 93, 1);
    u.uWard.value = this.b.wardIdx; u.uWard2.value = this.b.topWardIdx;
    u.uWardA.value = win(t, 87, 93, 1);
    u.uHeatGrow.value = ss(16, 17.5, t);
    u.uHeatA.value = win(t, 16, 20.5, 1);
    this.b.wide.visible = (t >= 3 && t < 25) || (t >= 84 && t < 93);

    // 道のり
    const s = this.sAt(t);
    const runner = journeyAt(J, s, u.uRunner.value);
    const boot = t < 3.2, end = t >= 92;
    u.uRouteA.value = boot ? 0 : (t >= 20 && t < 72.4) ? 1 : end ? 1 - ss(95, 96, t) : 0;
    u.uRouteP.value = end ? J.total * ss(92, 94.5, t) : s;
    u.uSurfA.value = win(t, 35, 52.4, 1);
    // 道のりの帯：歩き・地下街では遠くの区間（海や反対側）を消す。地下鉄と全体を見渡すときは全部
    u.uRailRibbonA.value = t >= 51 && t < 72.4 ? lerp(1, 0.12, ss(51, 53, t)) : 1;
    u.uRouteFar.value = (t >= 24 && t < 34.5) || (t >= 52 && t < 72.4) ? 1400 : 1e7;
    u.uTerrA.value = win(t, 20, 72.4, 1.5) * (t >= 34 && t < 52.4 ? 1 : 0.45) + (end ? 1 - ss(95, 96, t) : 0);
    u.uMarkA.value = boot ? 1 - ss(2.8, 3.1, t) : t >= 46 && t < 72.4 ? 1 : end ? 1 - ss(95, 96, t) : 0;
    u.uRunnerA.value = t >= 20 && t < 71.4 ? 1 - ss(70.6, 71.4, t) : 0;
    this.b.runner.position.copy(runner.p).add(new THREE.Vector3(0, 0.6, 0));
    u.uCrowdA.value = win(t, 24.5, 34.5, 0.8) + win(t, 61.6, 72.4, 0.6);
    u.uCut.value = (t >= 24 && t < 34.5) || (t >= 52 && t < 72.4) ? 45 : 0;
    u.uXray.value = t >= 34 && t < 62 ? 0.34 : 0.2;
    u.uCityY.value = t < 94.5 ? 1 : lerp(1, 0.002, ss(94.5, 95.8, t));

    // エリア：竹芝（海から上陸すると入口から建物が立ち上がる）、渋谷・青山（地下鉄の終盤に渋谷駅から）
    const tkR = this.areasIn.find((a) => a.key === 'takeshiba')!.data.radius * 1.7;
    const aoR = this.areasIn.find((a) => a.key === 'aoyama')!.data.radius * 1.7;
    const fadeEnd = end ? 1 - ss(95.6, 96.4, t) : 1;
    this.area(this.tk, {
      on: (t >= 20 && t < 52.4) || end, center: this.entry, r: tkR,
      edge: end ? 1 : ss(21, 24.4, t), face: end ? 1 : ss(22.2, 25.6, t), a: fadeEnd,
      road: (end ? 0.6 : ss(23, 25, t)) * fadeEnd, dots: win(t, 24, 30, 1), sub: win(t, 33.5, 52.4, 1) * 0.7,
    });
    this.area(this.ao, {
      on: boot || (t >= 46 && t < 72.4) || end, center: boot ? this.shibuya : this.shibuya, r: aoR,
      edge: boot || end ? 1 : ss(46.5, 50.5, t), face: boot || end ? 1 : ss(47.7, 51.7, t), a: boot ? 0.8 * (1 - ss(2.8, 3.1, t)) : fadeEnd,
      road: boot ? 0.6 * (1 - ss(2.8, 3.1, t)) : end ? 0.6 * fadeEnd : ss(48, 50, t), sub: win(t, 46, 72.4, 1) * (t > 62 ? 0.5 : t < 52 ? 0.4 : 0.8),
      mall: win(t, 48, 72.4, 1) * (t > 62 ? 0.5 : t < 52 ? lerp(0.35, 1, ss(50.5, 52.5, t)) : 1),
    });
    // 断面：大門で潜ってから地下街を出るまで、カメラ側の地面と建物を切る
    const sect = t >= 35.2 && t < 61.8;
    if (sect) {
      const dir = H2V(cam.hdg);
      const keep = runner.p.clone().addScaledVector(dir, t < 52 ? -60 : -45);
      this.b.clipFront.normal.copy(dir);
      this.b.clipFront.constant = -dir.dot(keep);
    } else {
      this.b.clipFront.normal.set(0, 0, 1);
      this.b.clipFront.constant = 1e9;
    }
  }

  private vision(t: number): [number, number, number, string] {
    const th = win(t, 65, 67.5, 0.12), nv = win(t, 67.5, 70, 0.12);
    return [1 - th - nv, th, nv, nv > 0.5 ? 'NIGHT' : th > 0.5 ? 'THERMAL' : 'FUI'];
  }

  // ---------------- 1 フレーム描画 ----------------
  render(t: number) {
    t = Math.min(Math.max(t, 0), this.duration - 1e-3);
    const frame = Math.floor(t * FPS);
    const cam = this.camAt(t);
    this.placeCamera(cam);
    this.layers(t, cam);
    const [f1, f2, f3, vname] = this.vision(t);
    const fu = this.final.uniforms;
    fu.uVision.value.set(f1, f2, f3);
    fu.uFrame.value = frame;
    fu.uCrt.value = clamp01((t - 96.2) / 1.8);
    let gl = 0;
    for (const c of [3, 20, 25, 34, 38, 52, 62, 72, 84, 65, 67.5, 70]) gl = Math.max(gl, 1 - Math.abs(t - c) / 0.22);
    fu.uGlitch.value = clamp01(gl);
    const dashOn = t >= 72.4 && t < 84;
    fu.uSceneA.value = dashOn ? 0 : 1;
    fu.uHudA.value = 1;
    drawHud(this.hudCtx, this.hudFrame(t, frame, cam, vname));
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
    const b = this.b, c = b.counts, T = this.target, J = this.journey, S = SCENARIO;
    const labels: Label[] = [];
    const L = (v: THREE.Vector3, l: Omit<Label, 'x' | 'y'>) => { const p = this.project(v); if (p) labels.push({ ...p, ...l }); };
    const g = (x: number, z: number, y = 0) => new THREE.Vector3(x, J.ground(x, z) + y, z);
    const school = g(T.school.x, T.school.z);
    const stop = (n: string) => J.stops.find((x) => x.name.startsWith(n));
    const s = this.sAt(t);
    const { p: R, leg } = journeyAt(J, s, new THREE.Vector3());
    const bldg = b.areas.reduce((a, x) => a + x.buildings, 0);
    const lod2 = b.areas.reduce((a, x) => a + x.lod2, 0);
    const walk1 = this.legLen('walk', 0), walk2 = this.legLen('walk', 1), mallM = this.legLen('mall');
    const railM = J.legs.filter((l) => l.mode === 'rail').reduce((a, l) => a + l.len, 0);
    const oedoM = this.legLen('rail', 0), hanzoM = this.legLen('rail', 1);
    const km = (m: number) => (m / 1000).toFixed(1);
    const op = 'SCH-AGJH';
    const dist = `DIST ${fmtInt(s)} / ${fmtInt(J.total)} M`;
    let src: string[] = [], tel: string[] = [], rxl: [number, string][] = [];
    const plateau = this.sources.plateau ? 'PLATEAU 3D CITY MODEL (MLIT)' : 'OSM BUILDINGS';
    const tgt = `TARGET: ${S.schoolEn} // SECTOR ${S.sector}`;
    const dm = stop('DAIMON'), rp = stop('ROPPONGI'), ai = stop('AOYAMA'), sb = stop('SHIBUYA'), ml = stop('UNDERGROUND');
    const tR = rp ? this.tOfS(rp.s) : 45, tA = ai ? this.tOfS(ai.s) : 48;
    switch (ph.key) {
      case 'boot':
        src = [`■ SRC ${plateau} // GSI DEM // MLIT KSJ — PROCESSED`];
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
      case 'layers': {
        src = ['■ SRC E-STAT CENSUS 2020 500M MESH // MLIT KSJ N02 RAIL // P29 SCHOOLS // S12 RIDERSHIP 2023', '— PROCESSED // HEAT = SIM'];
        tel = [`POP CELLS ${fmtInt(c.popCells)}`, `POP ${fmtInt(c.popTotal)}`, `RAIL ${fmtInt(c.railLines)} / SUBWAY ${fmtInt(c.subwayLines)}`, `SCHOOLS ${fmtInt(c.schools)}`, `S12 STN ${fmtInt(c.riders)}`];
        rxl = [
          [10, `E-STAT ${fmtInt(c.popCells)} CELLS // 1 M = ${(1 / POP_M).toFixed(1)} PERSONS`], [12, `N02 ${fmtInt(c.railLines + c.subwayLines)} LINES`],
          [14, `P29 ${fmtInt(c.schools)} JUNIOR HIGH SCHOOLS`], [16, `S12 ${fmtInt(c.riders)} STATIONS // R 300 M // SIM HEAT`],
          [17.4, `OUR ENTRY POINT: ${S.entry.name}`],
        ];
        if (t > 16.5 && t < 17.4 && b.heatPeak) L(new THREE.Vector3(b.heatPeak.x, b.heatPeak.y * this.u.uHeatGrow.value, b.heatPeak.z), { text: `PEAK ${fmtInt(b.heatPeak.v)} /DAY`, jp: `${b.heatPeak.name}`, sub: 'S12 2023 // SIM' });
        if (t > 14) L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        if (t > 17.4) L(this.entry, { text: `ENTRY ${S.entry.name}`, jp: S.entry.ja, lock: true, accent: true });
        break;
      }
      case 'sea':
        src = [`■ SRC GSI DEM // ${plateau}${lod2 ? ' LOD2/LOD1' : ''} — PROCESSED`];
        tel = [dist, `BLDG ${fmtInt(this.tk.buildings)}${this.tk.lod2 ? ` (LOD2 ${fmtInt(this.tk.lod2)})` : ''}`, `EDGES ${fmtInt(this.tk.edges)}`];
        rxl = [[20, `OUR ENTRY POINT: ${S.entry.name} // FROM ${S.sea.name}`], [22.4, `BUILD-UP ${fmtInt(this.tk.buildings)} STRUCTURES // EDGE → FACE`]];
        L(this.entry, { text: S.entry.name, jp: S.entry.ja, lock: true, accent: true });
        break;
      case 'walk':
        src = [`■ SRC ${plateau} // GSI ROAD CENTERLINE — CROWD = SIM`];
        tel = [dist, `WALK ${fmtInt(walk1)} M`, `ROADS ${fmtInt(this.tk.roads)}`, `CROWD ${fmtInt(c.crowd)} // SIM`];
        rxl = [[25, `ON FOOT // ${S.entry.name} → ${S.legs[0].from.en} STN // ${fmtInt(walk1)} M`], [29.6, 'CROWD POINTS ARE SIMULATED // NOT MEASURED']];
        if (dm) L(g(dm.p.x, dm.p.z), { text: `${S.legs[0].from.en} STN`, jp: dm.ja, sub: S.legs[0].en, lock: true, accent: true });
        break;
      case 'down':
        src = ['■ SRC MLIT KSJ N02 RAIL — DEPTH ESTIMATED ×2'];
        tel = [dist, `LINE ${S.legs[0].code} // ${S.legs[0].en}`, `DEPTH ×${DEPTH_X} // EST`, 'X-RAY 2-PASS'];
        rxl = [[34, `DESCEND // ${S.legs[0].from.en} STN // ${S.legs[0].en}`], [36, `SECTION VIEW // DEPTH ×${DEPTH_X} // ESTIMATED — NO VALUES SHOWN`]];
        if (dm) L(g(dm.p.x, dm.p.z), { text: `${S.legs[0].from.en} STN`, jp: dm.ja });
        break;
      case 'tunnel': {
        const onOedo = !ai || s < ai.s;
        const Lg = onOedo ? S.legs[0] : S.legs[1];
        src = ['■ SRC MLIT KSJ N02 RAIL // DEPTH EST ×2', `ROPPONGI ${S.published[0].depth} M = ${S.published[0].source}`];
        tel = [dist, `LINE ${Lg.code} // ${Lg.en}`, `${Lg.from.en} → ${Lg.to.en}`, `RAIL ${km(railM)} KM`, `DEPTH ×${DEPTH_X} // EST`];
        rxl = [
          [38, `${S.legs[0].en} // ${S.legs[0].from.en} → ${S.legs[0].to.en} // ${km(oedoM)} KM`],
          [Math.max(39, tR - 1.6), `${S.published[0].en} // DEEPEST TOEI STATION // -${S.published[0].depth} M (PUBLISHED)`],
          [Math.max(41, tA - 0.6), `TRANSFER ${S.legs[1].from.en} // ${S.legs[1].en} → ${S.legs[1].to.en} // ${km(hanzoM)} KM`],
        ];
        if (rp && J.roppongi) {
          L(rp.p, { text: `${S.published[0].en} -${S.published[0].depth} M`, jp: rp.ja, sub: `${S.legs[0].code} // TOEI PUBLISHED`, accent: true });
          L(g(rp.p.x, rp.p.z), { text: 'GROUND', sub: 'GSI DEM' });
        }
        if (ai) L(ai.p, { text: S.legs[1].from.en, jp: ai.ja, sub: `TRANSFER ${S.legs[0].code} → ${S.legs[1].code}` });
        if (sb) L(sb.p, { text: `${S.legs[1].to.en} STN`, jp: sb.ja, sub: S.legs[1].code });
        if (dm && t < 41) L(dm.p, { text: S.legs[0].from.en, jp: dm.ja });
        break;
      }
      case 'mall':
        src = [`■ SRC PLATEAU UNDERGROUND MALL LOD4 (MLIT) — PROCESSED // DEPTH ×${DEPTH_X}`];
        tel = [dist, `MALL WALK ${fmtInt(mallM)} M`, `MALL LEVELS ${this.ao.mallLevels}`, 'X-RAY 2-PASS'];
        rxl = [[52, `SUB-SURFACE // ${S.sector} UNDERGROUND MALL // PLATEAU LOD4`], [56.5, `WALK UNDERGROUND // ${fmtInt(mallM)} M // ${this.ao.mallLevels} LEVELS`]];
        if (ml) L(ml.p, { text: 'UNDERGROUND MALL', jp: ml.ja, sub: 'PLATEAU LOD4' });
        L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        break;
      case 'run':
        src = [`■ SRC GSI ROAD CENTERLINE // ${plateau} — CROWD = SIM`];
        tel = [dist, `TO TARGET ${fmtInt(Math.max(0, J.total - s))} M`, `CROWD ${fmtInt(c.crowd)} // SIM`, `ON ROUTE ${fmtInt(c.crowdOnRoute)}`];
        rxl = [[62, `SURFACE RUN // ${fmtInt(walk2)} M TO TARGET // CROWD = SIM`], [65, `VISION ${'THERMAL'}`], [67.5, 'VISION NIGHT'], [70, `TARGET ${S.schoolEn} // LOCK`]];
        L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        break;
      case 'punch':
        src = ['■ SRC ALL LAYERS ABOVE — ANALYSIS COMPUTED IN-BROWSER'];
        tel = ['WINDOWS 15', 'VIEWS 3'];
        rxl = [[72, 'TARGET ANALYSIS // 15 WINDOWS // ALL VALUES FROM OPEN DATA']];
        break;
      case 'epi': {
        const top = b.wards[b.topWardIdx], mine = b.wards[b.wardIdx];
        src = ['■ SRC MLIT KSJ P29 SCHOOL DATA (FY2023) — JUNIOR HIGH / SECONDARY / COMPULSORY'];
        tel = [`SCHOOLS ${fmtInt(c.schools)}`, `23 WARDS ${b.wards.filter((w) => wardEn(w.name) !== w.name).reduce((a, w) => a + w.count, 0)}`];
        rxl = [[84, mine && top ? `${wardEn(mine.name)} ${mine.count} SCHOOLS // MAX ${wardEn(top.name)} ${top.count}` : 'SCHOOL DISTRIBUTION']];
        for (const [i, k] of [[b.wardIdx, 'TARGET WARD'], [b.topWardIdx, 'MAX']] as const) {
          const w = this.wardCentroid.get(i);
          if (w && t > 87 && !(k === 'MAX' && i === b.wardIdx)) L(w.clone().setY(420), { text: `${k} ${wardEn(b.wards[i].name)}`, jp: b.wards[i].name, sub: `${b.wards[i].count} SCHOOLS`, accent: k !== 'MAX' });
        }
        break;
      }
      case 'off':
        src = ['■ SRC GSI // MLIT PLATEAU / KSJ // E-STAT'];
        tel = [`JOURNEY ${km(J.total)} KM`, 'BRIEFING END'];
        rxl = [[92, `${S.entry.name} → ${S.sector} // WALK · TRAIN · UNDERGROUND // ${km(J.total)} KM`], [94.6, 'END OF BRIEFING // SIGNAL OFF']];
        L(this.entry, { text: S.entry.name, jp: S.entry.ja });
        L(school, { text: 'TARGET', jp: T.school.name, accent: true });
        break;
    }
    const [rx, rxT] = this.rx(t, rxl);
    // ウェイポイント（道のりの立ち寄り地点。通り過ぎたら CLEAR、次の 1 つが LOCK）
    const going = t >= 20 && t < 72.4;
    let lockSet = false;
    const waypoints: Waypoint[] = J.stops.map((st) => {
      let status: Waypoint['status'] = '----';
      if (t >= 72.4) status = 'CLEAR';
      else if (going) {
        if (s >= st.s - 1) status = 'CLEAR';
        else if (!lockSet) { status = 'LOCK'; lockSet = true; }
      } else if (st.name === 'TARGET' && t >= 3) status = 'LOCK';
      else if (st.name === S.entry.name && t >= 17.4) status = 'LOCK';
      const label = st.name === 'ROPPONGI' ? `ROPPONGI -${S.published[0].depth}M` : st.name;
      return { label, jp: st.ja, status };
    });
    const camH = this.camera.position.y;
    const under = leg.mode !== 'sea' && leg.mode !== 'walk' && t >= 34 && t < 62;
    const depth = J.ground(R.x, R.z) - R.y;
    return {
      t, frame, phase: ph.name, op, vision,
      src, tel, rx, rxT, labels,
      scale: under ? { kind: 'DEPTH', value: Math.max(0, depth), max: 100, note: `×${DEPTH_X} EST` } : { kind: 'ALT', value: camH, max: camH > 5000 ? 120000 : 3000, note: camH > 5000 ? '0–120 KM' : '0–3 KM' },
      waypoints, cam: { rng: cam.rng, tilt: cam.tilt, hdg: cam.hdg },
      title: t < 3.2 ? { a: Math.min(ss(0.2, 0.8, t), 1 - ss(2.6, 3.0, t)), lines: [document.title.split('—')[0].trim() || 'TOKYO SCHOOL MAP', tgt, 'OPEN DATA ONLY // ALL FRAMES RENDERED BY CODE'], jp: `${S.school} ／ ${S.sectorJa}` } : undefined,
      fold: t < 92.5 ? 1 : 1 - ss(92.5, 93.5, t),
      dash: ph.key === 'punch' && this.dash ? this.dash : undefined, dashT: t - 72,
      chart: ph.key === 'epi' ? this.chart(t) : undefined,
      sceneAccents: this.u.uRouteA.value > 0.05 && !(t >= 72.4 && t < 84) ? 1 : 0,
    } as HudFrame;
  }

  private chart(t: number): HudFrame['chart'] {
    const b = this.b;
    const wards = b.wards.map((w, i) => ({ ...w, i })).filter((w) => wardEn(w.name) !== w.name).sort((a, c) => c.count - a.count);
    const rows = wards.slice(0, 10);
    if (!rows.some((w) => w.i === b.wardIdx) && b.wardIdx >= 0 && wardEn(b.wards[b.wardIdx].name) !== b.wards[b.wardIdx].name) rows.push(wards.find((w) => w.i === b.wardIdx)!);
    return {
      a: ss(85, 86.2, t) * (1 - ss(91.4, 92, t)),
      title: '23 WARDS // JUNIOR HIGH SCHOOLS (P29 FY2023)',
      rows: rows.map((w) => ({ name: wardEn(w.name), jp: w.name, v: w.count, target: w.i === b.wardIdx, top: w.i === b.topWardIdx })),
    };
  }

  // ---------------- オチの解析ウィンドウ（読み込み後に 1 回だけ計算） ----------------
  prepareDash(): Dash {
    const b = this.b, T = this.target, J = this.journey;
    const aoIn = this.areasIn.find((a) => a.key === 'aoyama')!;
    // 3 アングル：真上・斜め・寄り（実際のシーンから描画。学校側のエリアだけ）
    const cam0: Cam = { c: new THREE.Vector3(), rng: 1, tilt: 30, hdg: 0 };
    this.layers(66, cam0);
    const u = this.u;
    u.uRunnerA.value = 0; u.uCrowdA.value = 0; u.uCut.value = 0; u.uRouteP.value = J.total;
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
    const S = SCENARIO;
    const card: [string, string][] = [
      ['NAME', T.school.name], ['WARD', T.school.ward], ['LAT', T.school.lat.toFixed(5)], ['LNG', T.school.lng.toFixed(5)],
      ['ENTRY', `${S.entry.ja}（${S.entry.name}）`], ['LINES', `${S.legs[0].code} → ${S.legs[1].code}`], ['JOURNEY', `${fmtInt(J.total)} M`],
      ['WALK', `${fmtInt(J.legs.filter((l) => l.mode === 'walk' || l.mode === 'mall').reduce((a, l) => a + l.len, 0))} M`],
    ];
    this.dash = {
      title: `OP SCH-AGJH // ${wardEn(T.school.ward)}`, jp: T.school.name,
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
