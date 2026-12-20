// TOKYO SCHOOL MAP の本編：時刻 t（秒）を与えると、その瞬間の 1 フレームを決定的に描く（No AI Video Rerolls）。
// カメラ・レイヤーの出し入れ・HUD・解析ウィンドウはすべて t の関数で、同じ t なら同じ絵になる。
import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import type { AreaData } from '../data';
import type { RoutePlan } from '../route';
import { createU, PALETTE } from './materials';
import { buildScene, routeAt, DEPTH_X, POP_M, VEX, type Built, type Target } from './scene';
import { finalShader } from './post';
import { drawHud, fmtInt, W, H, type HudFrame, type Label, type Dash, type Waypoint } from './hud';
import { PHASES, phaseAt, FPS, DURATION } from './timeline';
import { wardEn, type Wide } from './datasets';

const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
const ss = (a: number, b: number, x: number) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const lerpLog = (a: number, b: number, t: number) => Math.exp(lerp(Math.log(a), Math.log(b), t));
/** a〜b の間で 0→1→0（両端 f 秒でフェード） */
const win = (t: number, a: number, b: number, f = 0.6) => Math.min(ss(a, a + f, t), 1 - ss(b - f, b, t));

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
  private routeHdg: number[] = [];
  private wardCentroid = new Map<number, THREE.Vector3>();
  private contourCum: { h: number; n: number }[] = [];
  readonly duration = DURATION;

  constructor(
    canvas: HTMLCanvasElement,
    readonly data: AreaData,
    readonly wide: Wide,
    readonly target: Target,
    readonly plan: RoutePlan,
    readonly sources: { plateau: boolean; mall: boolean; gsiRoads: boolean; access?: string },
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

    this.b = buildScene(data, data.frame, wide, target, plan, this.u);
    this.scene.add(this.b.root);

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

    // ルートの向き（前後 40m の平均で滑らかに）
    const N = 200;
    const p = new THREE.Vector3(), q = new THREE.Vector3();
    for (let i = 0; i <= N; i++) {
      const s = i / N, d = 40 / this.b.route.len;
      routeAt(this.b, s - d, p); routeAt(this.b, s + d, q);
      this.routeHdg.push(Math.atan2(q.x - p.x, -(q.z - p.z)) * (180 / Math.PI));
    }
    for (let i = 1; i < this.routeHdg.length; i++) {
      while (this.routeHdg[i] - this.routeHdg[i - 1] > 180) this.routeHdg[i] -= 360;
      while (this.routeHdg[i] - this.routeHdg[i - 1] < -180) this.routeHdg[i] += 360;
    }
    // 区ごとの学校の重心（エピローグ用）
    const acc = new Map<number, { x: number; z: number; n: number }>();
    for (const s of wide.schools) {
      const w = this.b.wards.findIndex((x) => s.a.startsWith(x.name));
      if (w < 0) continue;
      const [x, z] = data.frame.project(s.c[1], s.c[0]);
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

  // ---------------- カメラ ----------------
  private hdgAt(s: number) {
    const i = clamp01(s) * (this.routeHdg.length - 1);
    const a = Math.floor(i), f = i - a;
    return lerp(this.routeHdg[a], this.routeHdg[Math.min(a + 1, this.routeHdg.length - 1)], f);
  }

  private runProgress(t: number) { return ss(45.3, 56.2, t) * 0.7 + clamp01((t - 45.3) / 10.9) * 0.3; }

  private camAt(t: number): Cam {
    const S = new THREE.Vector3(this.target.station.x, this.b.ground(this.target.station.x, this.target.station.z), this.target.station.z);
    const Sc = new THREE.Vector3(this.target.school.x, this.b.ground(this.target.school.x, this.target.school.z), this.target.school.z);
    const mid = S.clone().lerp(Sc, 0.5);
    const O = this.wide.contours ? new THREE.Vector3(...((p) => [p[0], 0, p[1]] as const)(this.data.frame.project(this.wide.contours.origin.lat, this.wide.contours.origin.lng))) : S.clone();
    if (t < 3) return { c: mid, rng: lerp(2900, 2400, t / 3), tilt: 36, hdg: lerp(-35, -22, t / 3) };
    if (t < 10) {
      const k = ss(5.2, 9.8, t);
      return { c: O.clone().lerp(S, k), rng: lerpLog(115000, 22000, k), tilt: lerp(60, 50, k), hdg: lerp(0, 10, k) };
    }
    if (t < 24) { const k = ss(10, 24, t); return { c: S.clone(), rng: lerpLog(22000, 8000, k), tilt: lerp(50, 42, k), hdg: lerp(10, 40, k) }; }
    if (t < 30) { const k = ss(24, 30, t); return { c: S.clone().lerp(mid, k), rng: lerpLog(8000, 1700, k), tilt: lerp(42, 34, k), hdg: lerp(40, 70, k) }; }
    if (t < 34) { const k = ss(30, 34, t); return { c: mid.clone(), rng: lerp(1700, 1150, k), tilt: lerp(34, 27, k), hdg: lerp(70, 100, k) }; }
    if (t < 38) {
      const k = ss(34, 38, t);
      return { c: mid.clone().lerp(S, k).add(new THREE.Vector3(0, -30 * k, 0)), rng: lerp(1150, 560, k), tilt: lerp(27, 17, k), hdg: lerp(100, 175, k) };
    }
    if (t < 42.5) {
      // 真横からの断面図（TILT 14°）。手前（南）を切り取る
      const k = ss(38, 39.2, t);
      const drift = (t - 38) * 6;
      return { c: S.clone().add(new THREE.Vector3(drift, -28, 0)), rng: lerp(560, 640, k), tilt: lerp(17, 14, k), hdg: lerp(175, 180, k) };
    }
    if (t < 45) {
      const k = ss(42.5, 45, t);
      const r0 = routeAt(this.b, 0);
      return { c: S.clone().add(new THREE.Vector3(0, -28, 0)).lerp(r0, k), rng: lerpLog(640, 190, k), tilt: lerp(14, 12, k), hdg: lerp(180, this.hdgAt(0) + 360 * Math.round((180 - this.hdgAt(0)) / 360), k) };
    }
    if (t < 57) {
      const s = this.runProgress(t);
      const lock = ss(55.8, 57, t);
      return { c: routeAt(this.b, s).lerp(Sc, lock * 0.6), rng: lerp(190, 280, lock), tilt: lerp(12, 20, lock), hdg: this.hdgAt(s) };
    }
    if (t < 69) return { c: mid, rng: 1200, tilt: 30, hdg: 80 };
    if (t < 79) {
      const k = ss(69, 74, t);
      const top = this.wardCentroid.get(this.b.topWardIdx) ?? S;
      const mine = this.wardCentroid.get(this.b.wardIdx) ?? S;
      const c = mine.clone().lerp(top, 0.5);
      return { c: S.clone().lerp(c, k), rng: lerpLog(9000, 32000, k), tilt: lerp(40, 52, k), hdg: lerp(10, 25, clamp01((t - 69) / 10)) };
    }
    const k = clamp01((t - 79) / 6);
    return { c: mid, rng: lerp(2600, 2200, k), tilt: 34, hdg: lerp(20, 45, k) };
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
    this.camera.near = Math.max(0.5, c.rng / 2000);
    this.camera.far = Math.max(60000, c.rng * 8);
    this.camera.updateProjectionMatrix();
  }

  // ---------------- レイヤーの出し入れ ----------------
  private scanH(t: number) {
    // Recipe 01：平野（0〜120m）に 40 フレームをかけ、その後で山へ
    const a = 3.4, b = a + 40 / FPS, c = 9.2;
    if (t < a) return -10;
    if (t < b) return lerp(0, 120, (t - a) / (b - a));
    if (t < c) return lerp(120, 3800, Math.pow((t - b) / (c - b), 2.2));
    return 3800;
  }

  private layers(t: number) {
    const u = this.u;
    u.uTime.value = t;
    u.uScanH.value = this.scanH(t);
    u.uContourA.value = t < 3 ? 0 : t < 24 ? lerp(1, 0.45, ss(10, 13, t)) * (1 - ss(24, 27.5, t)) : t >= 69 && t < 83 ? 0.35 * ss(69, 71, t) * (1 - ss(82, 83, t)) : 0;
    if (t >= 24 && t < 28) u.uContourA.value = 0.45 * (1 - ss(24, 27.5, t));
    u.uPopGrow.value = ss(10, 12.5, t);
    u.uPopA.value = win(t, 10, 27.5, 1.2) * 0.9;
    u.uRailA.value = win(t, 13, 32, 1) * 0.9 + (t > 69 && t < 79 ? 0.25 * win(t, 69, 79) : 0);
    u.uSchoolA.value = win(t, 16, 28, 1) + win(t, 69, 80, 1);
    u.uWard.value = this.b.wardIdx; u.uWard2.value = this.b.topWardIdx;
    u.uWardA.value = win(t, 72, 80, 1) + (t >= 22 && t < 28 ? win(t, 22, 28, 0.6) * 0.8 : 0);
    if (t >= 22 && t < 28) u.uWard2.value = -1;
    u.uHeatGrow.value = ss(19, 21.5, t);
    u.uHeatA.value = win(t, 19, 27.5, 1);
    // エリア
    const boot = t < 3.2;
    const R = this.data.radius * 1.5;
    const er = boot ? R : t < 24 ? 0 : t < 79 ? lerp(0, R, ss(25, 29.5, t)) : R;
    u.uEdgeR.value = er;
    u.uFaceR.value = boot ? R : t < 24 ? 0 : t < 79 ? lerp(0, R, ss(26.2, 30.8, t)) : R; // 面は辺から 1.2 秒遅れて
    u.uCityA.value = boot ? 0.8 * (1 - ss(2.8, 3.1, t)) : t >= 24 && t < 57 ? 1 : t >= 79 ? 1 : 0;
    u.uCityY.value = t < 80.5 ? 1 : lerp(1, 0.002, ss(80.5, 82, t));
    u.uGroundA.value = boot ? 0.8 : (t >= 24.5 && t < 57) ? ss(24.5, 26, t) : t >= 79 ? 1 - ss(82, 83, t) : 0;
    u.uRoadA.value = boot ? 0.6 * (1 - ss(2.8, 3.1, t)) : (t >= 26 && t < 57) ? ss(26, 28, t) : t >= 79 ? 0.6 * (1 - ss(82, 83, t)) : 0;
    u.uDotsA.value = win(t, 26, 34, 1);
    u.uSubA.value = win(t, 32.5, 57, 1) * (t > 45 ? 0.6 : 1);
    u.uXray.value = t >= 34 && t < 45 ? 0.34 : 0.2;
    u.uMallA.value = win(t, 33.5, 57, 1) * (t > 45 ? 0.6 : 1);
    u.uRouteA.value = boot ? 1 - ss(2.8, 3.1, t) : (t >= 30 && t < 57) ? 1 : t >= 79 ? 1 - ss(80.5, 81.5, t) : 0;
    u.uRouteP.value = boot ? 1 : t < 45 ? ss(30.2, 33.2, t) : 1;
    u.uCrowdA.value = win(t, 45, 57, 0.5);
    u.uCut.value = t >= 42.5 && t < 57 ? 90 : 0;
    routeAt(this.b, this.runProgress(t), u.uRunner.value);
    this.b.clipFront.constant = t >= 38 && t < 42.5 ? -this.b.sectionZ : 1e9;
    this.b.wide.visible = (t >= 3 && t < 33) || (t >= 69 && t < 84);
    this.b.area.visible = t < 3.2 || (t >= 24 && t < 57) || t >= 79;
  }

  private vision(t: number): [number, number, number, string] {
    const th = win(t, 49, 52, 0.12), nv = win(t, 52, 55, 0.12);
    return [1 - th - nv, th, nv, nv > 0.5 ? 'NIGHT' : th > 0.5 ? 'THERMAL' : 'FUI'];
  }

  // ---------------- 1 フレーム描画 ----------------
  render(t: number) {
    t = Math.min(Math.max(t, 0), this.duration - 1e-3);
    const frame = Math.floor(t * FPS);
    this.layers(t);
    const cam = this.camAt(t);
    this.placeCamera(cam);
    const [f1, f2, f3, vname] = this.vision(t);
    const fu = this.final.uniforms;
    fu.uVision.value.set(f1, f2, f3);
    fu.uFrame.value = frame;
    fu.uCrt.value = clamp01((t - 83.2) / 1.8);
    let gl = 0;
    for (const c of [3, 24, 45, 57, 69, 49, 52, 55]) gl = Math.max(gl, 1 - Math.abs(t - c) / 0.22);
    fu.uGlitch.value = clamp01(gl);
    fu.uSceneA.value = t >= 57.4 && t < 69 ? 0 : 1;
    fu.uHudA.value = 1;
    drawHud(this.hudCtx, this.hudFrame(t, frame, cam, vname));
    this.hudTex.needsUpdate = true;
    this.scene.visible = !(t >= 57.4 && t < 69);
    this.composer.render();
  }

  // ---------------- HUD の中身（すべて実測値） ----------------
  private project(v: THREE.Vector3): { x: number; y: number } | null {
    const p = v.clone().project(this.camera);
    if (p.z > 1 || p.z < -1 || Math.abs(p.x) > 1.1 || Math.abs(p.y) > 1.1) return null;
    return { x: (p.x * 0.5 + 0.5) * W, y: (-p.y * 0.5 + 0.5) * H };
  }

  private hudFrame(t: number, frame: number, cam: Cam, vision: string): HudFrame {
    const ph = phaseAt(t);
    const b = this.b, c = b.counts, T = this.target;
    const routeM = Math.round(b.route.len);
    const labels: Label[] = [];
    const L = (v: THREE.Vector3, l: Omit<Label, 'x' | 'y'>) => { const p = this.project(v); if (p) labels.push({ ...p, ...l }); };
    const g = (x: number, z: number, y = 0) => new THREE.Vector3(x, b.ground(x, z) + y, z);
    const school = g(T.school.x, T.school.z), station = g(T.station.x, T.station.z);
    const wardEN = wardEn(T.school.ward);
    let src: string[] = [], tel: string[] = [], rx = '';
    const plateau = this.sources.plateau ? 'PLATEAU 3D CITY MODEL (MLIT)' : 'OSM BUILDINGS';
    switch (ph.key) {
      case 'boot':
        src = [`■ SRC ${plateau} // GSI ROAD CENTERLINE // OSM — PROCESSED`];
        tel = [`BLDG ${fmtInt(c.buildings)}`, `ROUTE ${fmtInt(routeM)} M`];
        rx = `OPERATION SCH-${String(T.school.idx + 1).padStart(3, '0')} // OBJECTIVE: MAP TARGET SCHOOL FROM OPEN DATA`;
        break;
      case 'macro': {
        const h = this.u.uScanH.value;
        const seg = this.contourCum.filter((x) => x.h <= h).pop()?.n ?? 0;
        src = ['■ SRC GSI ELEVATION TILE (DEM_PNG Z9) — CONTOURS GENERATED'];
        tel = [`SEG ${fmtInt(seg)} / ${fmtInt(c.contourSeg)}`, `SCAN ≤ ${fmtInt(Math.max(0, h))} M`, 'MAJOR 25M // MINOR 5M', `ALT ×${VEX}`];
        rx = `KANTO DEM SCAN // ${fmtInt(c.contourSeg)} SEG // PLAINS FIRST`;
        if (t > 7.5) L(station, { text: 'SECTOR TOKYO', sub: `${T.school.lat.toFixed(4)}N ${T.school.lng.toFixed(4)}E`, lock: true, accent: true });
        break;
      }
      case 'layers': {
        src = ['■ SRC E-STAT CENSUS 2020 500M MESH // MLIT KSJ N02 RAIL // P29 SCHOOLS // S12 RIDERSHIP 2023', '— PROCESSED // HEAT = SIM'];
        tel = [`POP CELLS ${fmtInt(c.popCells)}`, `POP ${fmtInt(c.popTotal)}`, `RAIL ${fmtInt(c.railLines)} / SUBWAY ${fmtInt(c.subwayLines)}`, `SCHOOLS ${fmtInt(c.schools)}`, `S12 STN ${fmtInt(c.riders)}`];
        const step = t < 13 ? `E-STAT ${fmtInt(c.popCells)} CELLS // 1 M = ${(1 / POP_M).toFixed(1)} PERSONS` : t < 16 ? `N02 ${fmtInt(c.railLines + c.subwayLines)} LINES` : t < 19 ? `P29 ${fmtInt(c.schools)} JUNIOR HIGH SCHOOLS` : t < 22 ? `S12 ${fmtInt(c.riders)} STATIONS // R 300 M // SIM HEAT` : `TARGET WARD ${wardEN} // ${b.wards[b.wardIdx]?.count ?? 0} SCHOOLS`;
        rx = step;
        if (t > 19.5 && b.heatPeak) L(new THREE.Vector3(b.heatPeak.x, b.heatPeak.y * this.u.uHeatGrow.value, b.heatPeak.z), { text: `PEAK ${fmtInt(b.heatPeak.v)} /DAY`, jp: `${b.heatPeak.name}`, sub: 'S12 2023 // SIM' });
        if (t > 16) L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        if (t > 22) { const w = this.wardCentroid.get(b.wardIdx); if (w) L(w, { text: `WARD ${wardEN}`, jp: T.school.ward, sub: `${b.wards[b.wardIdx].count} SCHOOLS` }); }
        break;
      }
      case 'approach':
        src = [`■ SRC ${plateau}${c.lod2 ? ' LOD2/LOD1' : ''} // GSI DEM // GSI ROAD + OSM — PROCESSED`];
        tel = [`BLDG ${fmtInt(c.buildings)}${c.lod2 ? ` (LOD2 ${fmtInt(c.lod2)})` : ''}`, `EDGES ${fmtInt(c.edges)}`, `ROADS ${fmtInt(c.roads)}`, `DOTS ${fmtInt(c.dots)} // 20M`, `ROUTE ${fmtInt(routeM)} M`];
        rx = t < 30 ? `BUILD-UP ${fmtInt(c.buildings)} STRUCTURES // EDGE → FACE` : `VECTOR ${fmtInt(routeM)} M // WALK ${Math.max(1, Math.ceil(routeM / 80))} MIN @ 80 M/MIN`;
        L(station, { text: 'STATION', jp: T.station.name });
        L(school, { text: 'SCHOOL', jp: T.school.name, lock: true, accent: true });
        break;
      case 'sub': {
        const subs = b.subwayNames.length;
        src = [`■ SRC MLIT KSJ N02 RAIL (DEPTH EST)${this.sources.mall ? ' // PLATEAU UNDERGROUND MALL LOD4' : ''} // OSM PASSAGES — PROCESSED`];
        tel = [`SUBWAY LINES ${subs}`, this.sources.mall ? `MALL LEVELS ${c.mallLevels}` : 'MALL ----', `DEPTH ×${DEPTH_X} // EST`, `X-RAY 2-PASS`];
        rx = t < 38 ? `SUB-SURFACE // ${subs} SUBWAY LINES // DEPTH TEST ON → X-RAY` : t < 42.5 ? `SECTION // DEPTH ×${DEPTH_X} // ESTIMATED — NO VALUES SHOWN` : 'ASCEND TO EXIT';
        L(station, { text: 'STATION', jp: T.station.name, sub: subs ? `${subs} SUBWAY // EST` : undefined });
        if (b.mallBox && t < 42.5) L(new THREE.Vector3((b.mallBox.min.x + b.mallBox.max.x) / 2, b.mallBox.min.y, (b.mallBox.min.z + b.mallBox.max.z) / 2), { text: 'UNDERGROUND MALL', sub: `PLATEAU LOD4 // ${c.mallLevels} LEVELS` });
        break;
      }
      case 'run': {
        const s = this.runProgress(t);
        src = [`■ SRC ${this.sources.access ? 'SCHOOL ACCESS GUIDE // ' : ''}GSI ROAD CENTERLINE // OSM FOOTWAY — CROWD = SIM`];
        tel = [`DIST ${fmtInt(s * routeM)} / ${fmtInt(routeM)} M`, `CROWD ${fmtInt(c.crowd)} // SIM`, `ON ROUTE ${fmtInt(c.crowdOnRoute)}`, 'SPREAD R 120 M'];
        rx = t < 49 ? `SURFACE RUN // ${fmtInt(routeM)} M // CROWD POINTS ARE SIMULATED` : t < 55 ? `VISION ${vision}` : `TARGET ${T.school.kind === '中学校' ? 'JUNIOR HIGH' : 'SCHOOL'} // LOCK`;
        if (this.plan.exit && t < 50) L(g(this.plan.exit.x, this.plan.exit.z), { text: 'EXIT', jp: this.plan.exit.name });
        if (this.plan.gate) L(g(this.plan.gate.x, this.plan.gate.z), { text: this.plan.gate.estimated ? 'GATE (EST)' : 'GATE', jp: this.plan.gate.name });
        L(school, { text: 'TARGET', jp: T.school.name, lock: true, accent: true });
        break;
      }
      case 'punch':
        src = ['■ SRC ALL LAYERS ABOVE — ANALYSIS COMPUTED IN-BROWSER'];
        tel = ['WINDOWS 15', `VIEWS 3`];
        rx = 'TARGET ANALYSIS // 15 WINDOWS // ALL VALUES FROM OPEN DATA';
        break;
      case 'epi': {
        const top = b.wards[b.topWardIdx], mine = b.wards[b.wardIdx];
        src = ['■ SRC MLIT KSJ P29 SCHOOL DATA (FY2023) — JUNIOR HIGH / SECONDARY / COMPULSORY'];
        tel = [`SCHOOLS ${fmtInt(c.schools)}`, `23 WARDS ${b.wards.filter((w) => wardEn(w.name) !== w.name).reduce((a, w) => a + w.count, 0)}`];
        rx = mine && top ? `${wardEn(mine.name)} ${mine.count} SCHOOLS // MAX ${wardEn(top.name)} ${top.count}` : 'SCHOOL DISTRIBUTION';
        for (const [i, k] of [[b.wardIdx, 'TARGET WARD'], [b.topWardIdx, 'MAX']] as const) {
          const w = this.wardCentroid.get(i);
          if (w && t > 72 && (i !== b.topWardIdx || k === 'MAX') && !(k === 'MAX' && i === b.wardIdx)) L(w.clone().setY(420), { text: `${k} ${wardEn(b.wards[i].name)}`, jp: b.wards[i].name, sub: `${b.wards[i].count} SCHOOLS`, accent: k !== 'MAX' });
        }
        break;
      }
      case 'off':
        src = ['■ SRC GSI // MLIT PLATEAU / KSJ // E-STAT // OSM CONTRIBUTORS'];
        tel = ['BRIEFING END'];
        rx = 'END OF BRIEFING // SIGNAL OFF';
        L(school, { text: 'SCHOOL', jp: T.school.name });
        break;
    }
    // ウェイポイント
    const st = (a: number, b2: number): Waypoint['status'] => (t >= b2 ? 'CLEAR' : t >= a ? 'LOCK' : '----');
    const waypoints: Waypoint[] = [
      { label: 'SECTOR TOKYO', status: st(3, 10) },
      { label: `WARD ${wardEN}`, jp: wardEN !== T.school.ward ? T.school.ward : undefined, status: st(10, 24) },
      { label: 'STATION', jp: T.station.name, status: st(24, 45) },
      { label: this.plan.exit ? 'EXIT' : 'STATION EXIT', jp: this.plan.exit?.name, status: st(45, 46.5) },
      { label: 'SCHOOL', jp: T.school.name, status: t >= 46.5 ? 'LOCK' : '----' },
    ];
    const camH = this.camera.position.y;
    const sub = ph.key === 'sub';
    return {
      t, frame, phase: ph.name, op: `SCH-${String(T.school.idx + 1).padStart(3, '0')}`, vision,
      src, tel, rx, rxT: t - ph.from, labels,
      scale: sub ? { kind: 'DEPTH', value: Math.max(0, -cam.c.y + 40), max: 120, note: `×${DEPTH_X} EST` } : { kind: 'ALT', value: camH, max: camH > 5000 ? 120000 : 3000, note: camH > 5000 ? '0–120 KM' : '0–3 KM' },
      waypoints, cam: { rng: cam.rng, tilt: cam.tilt, hdg: cam.hdg },
      title: t < 3.2 ? { a: Math.min(ss(0.2, 0.8, t), 1 - ss(2.6, 3.0, t)), lines: [document.title.split('—')[0].trim() || 'TOKYO SCHOOL MAP', `OPERATION SCH-${String(T.school.idx + 1).padStart(3, '0')} // TARGET LOCK`, 'OPEN DATA ONLY // ALL FRAMES RENDERED BY CODE'], jp: `${T.school.name} ／ ${T.station.name}` } : undefined,
      fold: t < 79.5 ? 1 : 1 - ss(79.5, 80.5, t),
      dash: ph.key === 'punch' && this.dash ? this.dash : undefined, dashT: t - 57,
      chart: ph.key === 'epi' ? this.chart(t) : undefined,
      sceneAccents: this.u.uRouteA.value > 0.05 && this.b.area.visible ? 1 : 0,
    } as HudFrame;
  }

  private chart(t: number): HudFrame['chart'] {
    const b = this.b;
    const wards = b.wards.map((w, i) => ({ ...w, i })).filter((w) => wardEn(w.name) !== w.name).sort((a, c) => c.count - a.count);
    const rows = wards.slice(0, 10);
    if (!rows.some((w) => w.i === b.wardIdx) && b.wardIdx >= 0 && wardEn(b.wards[b.wardIdx].name) !== b.wards[b.wardIdx].name) rows.push(wards.find((w) => w.i === b.wardIdx)!);
    if (b.wardIdx >= 0 && wardEn(b.wards[b.wardIdx].name) === b.wards[b.wardIdx].name) rows.push({ ...b.wards[b.wardIdx], i: b.wardIdx });
    return {
      a: ss(70, 71.2, t) * (1 - ss(78.4, 79, t)),
      title: '23 WARDS // JUNIOR HIGH SCHOOLS (P29 FY2023)',
      rows: rows.map((w) => ({ name: wardEn(w.name), jp: w.name, v: w.count, target: w.i === b.wardIdx, top: w.i === b.topWardIdx })),
    };
  }

  // ---------------- オチの解析ウィンドウ（読み込み後に 1 回だけ計算） ----------------
  prepareDash(): Dash {
    const b = this.b, T = this.target, data = this.data;
    // 3 アングル：真上・斜め・寄り（実際のシーンから描画）
    this.layers(30.9);
    const u = this.u;
    u.uCityA.value = 1; u.uEdgeR.value = u.uFaceR.value = data.radius * 1.5; u.uRouteA.value = 1; u.uRouteP.value = 1; u.uCrowdA.value = 0; u.uDotsA.value = 0;
    u.uGroundA.value = 1; u.uRoadA.value = 1; u.uSubA.value = 0; u.uMallA.value = 0;
    b.wide.visible = false; b.area.visible = true; b.clipFront.constant = 1e9;
    const Sc = new THREE.Vector3(T.school.x, b.ground(T.school.x, T.school.z), T.school.z);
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
    // 建物の高さ（10m 刻み・0〜200m）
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
    // ルートの標高断面
    const profile: number[] = [];
    const p = new THREE.Vector3();
    for (let i = 0; i <= 80; i++) { routeAt(b, i / 80, p); profile.push(data.dem.at(p.x, p.z) + data.dem.min); }
    // 学校まわり 8km の等高線
    const contour: Dash['contour'] = [];
    const C = this.wide.contours;
    if (C) {
      const [ox, oz] = data.frame.project(C.origin.lat, C.origin.lng);
      for (let k = 0; k < C.segments && contour.length < 6000; k++) {
        const o = k * 4;
        const ax = C.seg[o] * C.unit + ox - T.school.x, az = C.seg[o + 1] * C.unit + oz - T.school.z;
        if (Math.abs(ax) > 8000 || Math.abs(az) > 8000) continue;
        contour.push([ax, az, C.seg[o + 2] * C.unit + ox - T.school.x, C.seg[o + 3] * C.unit + oz - T.school.z]);
      }
    }
    // 群衆の点群（見立て）
    const cloud: [number, number][] = [];
    const crowdObj = b.area.children.find((o) => o instanceof THREE.Points && (o.geometry as THREE.BufferGeometry).getAttribute('aB')) as THREE.Points | undefined;
    if (crowdObj) {
      const pa = crowdObj.geometry.getAttribute('position') as THREE.BufferAttribute;
      let ext = 1;
      for (let i = 0; i < pa.count; i += 7) ext = Math.max(ext, Math.abs(pa.getX(i) - T.school.x), Math.abs(pa.getZ(i) - T.school.z));
      for (let i = 0; i < pa.count; i += 4) cloud.push([(pa.getX(i) - T.school.x) / ext, (pa.getZ(i) - T.school.z) / ext]);
    }
    // 人口の熱分布（11×11 の 500m メッシュ）
    const n = 11, tv = new Array(n * n).fill(0);
    for (const c of this.wide.pop) {
      const i = Math.round((c.lng - T.school.lng) * 91000 / 500) + 5, j = Math.round(-(c.lat - T.school.lat) * 111000 / 500) + 5;
      if (i >= 0 && j >= 0 && i < n && j < n) tv[j * n + i] = Math.max(tv[j * n + i], c.pop);
    }
    // 学校の密度
    const density = [1, 2, 3].map((r) => ({ r, n: this.wide.schools.filter((s) => s.n !== T.school.name && dist(s.c) <= r * 1000).length }));
    const card: [string, string][] = [
      ['NAME', T.school.name], ['KIND', T.school.kind], ['WARD', T.school.ward], ['LAT', T.school.lat.toFixed(5)], ['LNG', T.school.lng.toFixed(5)],
      ['STATION', T.station.name], ['ROUTE', `${fmtInt(b.route.len)} M`], ['WALK', `${Math.max(1, Math.ceil(b.route.len / 80))} MIN @80M`],
    ];
    this.dash = {
      title: `OP SCH-${String(T.school.idx + 1).padStart(3, '0')} // ${wardEn(T.school.ward)}`, jp: T.school.name,
      views, edge, hist, palette, heights, radar, radarLabels: dirs, riders, profile, profileLen: b.route.len,
      contour, contourR: 8000, cloud, thermal: { n, v: tv }, density, card,
    };
    return this.dash;
  }

  dispose() {
    this.renderer.dispose();
    this.scene.traverse((o) => { const m = o as THREE.Mesh; m.geometry?.dispose?.(); (m.material as THREE.Material | undefined)?.dispose?.(); });
  }
}

export { PHASES };
