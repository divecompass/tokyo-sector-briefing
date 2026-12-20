import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { createUniforms } from './shaders';
import { loadArea, loadBaked, serializeArea, LOD2_RADIUS } from './data';
import { packPlateau, loadPlateau, loadUnderground, type PlateauMesh } from './plateau';
import { buildCity, type City } from './city';
import { fmtLat, fmtLng } from './geo';
import { nearestStation } from './rail';
import { loadSchools, searchSchools, decideSchool, loadAccess, type School } from './schools';
import { PRESETS, DEMO_SHOTS, localShots, evalShot, revealAt, walkMinutes, BAR, type AreaSpec, type Place, type Shot, type CamState } from './sequence';
import { BriefingAudio, encodeWav } from './audio';
import { SERVICE } from './service';
import { Hud, type HudState } from './hud';
import { Recorder } from './recorder';
import { applyN02 } from './rail';
import { cacheGet, cachePut } from './cache';
import { LoadPanel } from './loading';
import { QUALITY, QUALITY_LABEL, guessQuality, FpsWatch, loadSetting, saveSetting, type QualityLevel, type QualitySetting } from './quality';
import { loadPopCells } from './popmesh';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;

// ---------------- three.js 基盤 ----------------
const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 1.75));
renderer.setSize(innerWidth, innerHeight);
renderer.setClearColor('#030712');
$('#stage').appendChild(renderer.domElement);

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 1, 30000);
camera.position.set(0, 3000, 2000);
const u = createUniforms();

const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.6, 0.45, 0.22);
composer.addPass(bloom);
composer.addPass(new OutputPass());

const controls = new OrbitControls(camera, renderer.domElement);
controls.enabled = false;
controls.enableDamping = true;
controls.maxDistance = 6000;

/**
 * 左のパネルで隠れる分だけ、映像の中心を右へずらす（Google マップと同じく、見えている地図の真ん中に対象が来る）。
 * パネルが無いとき（スマホ・ブラウザ録画中）はずらさない
 */
let panelShift = -1;
function fitView(force = false) {
  const el = document.getElementById('panel');
  const r = el && getComputedStyle(el).display !== 'none' && innerWidth > 720 ? el.getBoundingClientRect() : null;
  const shift = r ? Math.round(r.right) : 0;
  if (!force && shift === panelShift) return;
  panelShift = shift;
  const W = innerWidth, H = innerHeight;
  if (shift > 0) {
    camera.aspect = (W + shift) / H;
    camera.setViewOffset(W + shift, H, 0, 0, W, H);
  } else {
    camera.aspect = W / H;
    camera.clearViewOffset();
  }
  camera.updateProjectionMatrix();
}
addEventListener('resize', () => {
  renderer.setSize(innerWidth, innerHeight);
  composer.setSize(innerWidth, innerHeight);
  fitView(true);
});

// ---------------- 状態 ----------------
const hud = new Hud();
const audio = new BriefingAudio();
const recorder = new Recorder();
const cities = new Map<string, City>();
const loading = new Map<string, Promise<City>>();
const specs = new Map<string, AreaSpec>(PRESETS.map((p) => [p.key, p]));

type Mode = 'idle' | 'play' | 'free' | 'done';
let mode: Mode = 'idle';
let shots: Shot[] = [];
let current: City | null = null;
let startClock = 0; // シーケンス開始時刻（clock 基準）
let offset = 0; // データ待ちで止めた合計時間
let holdSince: number | null = null;
let holdRelease: number | null = null;
let lastShotIdx = -1;
let lastBar = -1;
let lastCam: CamState | null = null;
let playlistKey = ''; // 'demo' | エリア key
const layerOn = { buildings: true, rail: true, underground: true, pop: false, scan: true, audio: true };

const clock = () => audio.now() ?? performance.now() / 1000;
const log = (m: string) => hud.log(m);
const msg = (m: string) => ($('#msg').textContent = m);

function credits(): string[] {
  // 実際に使っているデータソースの出典を表示（消去不可）
  const d = current?.data;
  const out: string[] = [];
  const n02 = d?.railSource === 'n02';
  if (d?.plateau) out.push(`3D都市モデル（Project PLATEAU）（国土交通省）を加工して作成${d.mall ? '（建築物・地下街）' : ''}`);
  const schoolMode = playlistKey.startsWith('school:') && current === cities.get(playlistKey);
  if (n02 || schoolMode) out.push(`出典：国土数値情報（${[n02 ? '鉄道データ' : '', schoolMode ? '学校データ' : ''].filter(Boolean).join('・')}）（国土交通省）を加工して作成`);
  out.push(`出典：国土地理院（標高タイル${d?.gsiRoads ? '・道路中心線' : ''}を加工して作成）`);
  if (d?.osm !== false) {
    const osm = [d?.plateau ? null : '建物', n02 ? null : '鉄道・駅', d?.gsiRoads ? '歩道・駅の出口・校門' : '道路', '地下通路'].filter(Boolean).join('・');
    out.push(`© OpenStreetMap contributors（${osm}）`);
  }
  if (d?.pop?.length) out.push('出典：政府統計の総合窓口(e-Stat)「令和2年国勢調査」500mメッシュ（総務省統計局）を加工して作成');
  return out;
}
hud.setCredits(credits());

// ---------------- エリア読み込み ----------------
function ensureCity(key: string): Promise<City> {
  const have = cities.get(key);
  if (have) return Promise.resolve(have);
  const pending = loading.get(key);
  if (pending) return pending;
  const spec = specs.get(key)!;
  const p = (async () => {
    inflight++;
    try {
    log(`ACQUIRE SECTOR ${spec.sector} (${spec.name}) R=${spec.radius}m`);
    const lg = (m: string) => { log(`${spec.sector}: ${m}`); if (panelKey === key) panel.onLog(m); };
    // デモの5エリアは同梱データを優先（無ければその場で取得）
    const preset = PRESETS.some((p) => p.key === key);
    let data = preset ? await loadBaked(`./data/${key}.json`, lg) : null;
    // 学校と駅のエリア：以前に読み込んだ場所ならブラウザ内の保存データを使う
    if (!data && !preset) {
      const hit = await cacheGet(spec.center.lat, spec.center.lng, spec.radius);
      if (hit) { data = hit.data; lg(`CACHE HIT // SAVED ${new Date(hit.savedAt).toISOString().slice(0, 10)}`); }
      else {
        data = await loadArea(spec.center, spec.radius, lg);
        // 鉄道の置き換え前の状態を保存する（serializeArea は同期的に読み終える）
        cachePut(key, data).then(() => log(`${spec.sector}: SAVED TO BROWSER CACHE`));
      }
      // 道路（OSM）を省略したときは、裏で取り直して次回のために保存し直す
      if (data.osm === false) {
        const { plateau, mall } = data;
        loadArea(spec.center, spec.radius, () => {}, 1, false, false)
          .then((o) => cachePut(key, { ...o, plateau, mall, osm: true }))
          .then(() => log(`${spec.sector}: OSM RETRIEVED IN BACKGROUND // CACHE UPDATED FOR NEXT TIME`))
          .catch(() => log(`${spec.sector}: OSM BACKGROUND RETRY FAILED`));
      }
    }
    if (!data) data = await loadArea(spec.center, spec.radius, lg);
    // 鉄道は国土数値情報（N02）に置き換え、人口メッシュを重ねる（どちらも同梱の東京都分）
    try { await applyN02(data, lg); } catch (e) { lg(`N02 SKIP: ${(e as Error).message}`); }
    try { data.pop = await loadPopCells(data.frame, data.radius); lg(`E-STAT ${data.pop.length} MESH`); } catch (e) { lg(`E-STAT SKIP: ${(e as Error).message}`); }
    // 学校と駅は、検索で決めた位置をそのまま 3D 上の目印にする（画面の表示と必ず一致させる）
    const pt = (p: Place) => { const [x, z] = data!.frame.project(p.lat, p.lng); return { x, z, name: p.name }; };
    const access = spec.access ? { source: spec.access.source, points: spec.access.points.map((p) => ({ ...p, ...pt(p) })) } : null;
    const city = buildCity(data, u, spec.school ? { school: pt(spec.school), station: spec.station ? pt(spec.station) : undefined, access } : {});
    city.group.visible = false;
    scene.add(city.group);
    applyLayers(city);
    cities.set(key, city);
    log(`${spec.sector} READY // ${data.plateau ? 'PLATEAU LOD' + data.plateau.lod : 'OSM'} ${city.stats.count} STRUCTURES, MAX H ${city.stats.maxH.toFixed(0)}m`);
    return city;
    } finally { inflight--; }
  })();
  loading.set(key, p);
  p.catch(() => loading.delete(key));
  return p;
}

/** 順番に読み込む（Overpass の同時接続制限に配慮） */
async function preloadSequential(keys: string[]) {
  for (const k of keys) {
    try { await ensureCity(k); } catch (e) { log(`ERROR ${k}: ${(e as Error).message}`); msg(`データ取得に失敗しました：${(e as Error).message}`); }
  }
}

function showCity(c: City) {
  if (current === c) return;
  for (const x of cities.values()) x.group.visible = false;
  c.group.visible = true;
  current = c;
  u.uRevealRadius.value = c.data.radius;
  u.uMaxH.value = Math.max(60, c.stats.p90H * 2.5);
  u.uFogDensity.value = 0.42 / (c.data.radius * 1.6);
  hud.setCredits(credits());
}

function applyLayers(c: City) {
  c.layers.buildings.forEach((o) => (o.visible = layerOn.buildings));
  c.layers.rail.forEach((o) => (o.visible = layerOn.rail));
  c.layers.underground.forEach((o) => (o.visible = layerOn.underground));
  c.layers.pop.forEach((o) => (o.visible = layerOn.pop));
  qualityCity(c);
  u.uLayerScan.value = layerOn.scan ? 1 : 0;
}

// ---------------- 再生制御 ----------------
async function play(list: Shot[], key: string) {
  $('#intro').hidden = true;
  $('#endcard').hidden = true;
  shots = list;
  playlistKey = key;
  setFree(false);
  mode = 'play';
  syncPlayButton();
  document.body.classList.add('playing');
  lastShotIdx = -1;
  lastBar = -1;
  offset = 0;
  holdSince = null;
  holdRelease = null;
  msg('');
  if (layerOn.audio) await audio.start().catch(() => {});
  startClock = clock();
  updateShareUrl();
}

// 書き出し（Remotion）用：時刻を外から指定してフレームを決定的に描く
let fixedTime: number | null = null;
const captureMode = new URLSearchParams(location.search).has('capture');

// ---------------- 画質（軽量化）----------------
let qSetting: QualitySetting = captureMode ? 'high' : loadSetting();
let qLevel: QualityLevel = qSetting === 'auto' ? guessQuality() : qSetting;
let inflight = 0; // 読み込み中のエリア数（読み込み中の重さで画質を下げないため）
const fpsWatch = new FpsWatch();
function qualityCity(c: City) {
  const q = QUALITY[qLevel];
  c.setEdgeFraction(q.edges);
  c.points.visible = layerOn.buildings && q.points;
}
function applyQuality() {
  const q = QUALITY[qLevel];
  const pr = Math.min(devicePixelRatio, q.pixelRatio);
  renderer.setPixelRatio(pr);
  composer.setPixelRatio(pr);
  bloom.enabled = q.bloom;
  for (const c of cities.values()) qualityCity(c);
  const sel = document.querySelector<HTMLSelectElement>('#quality');
  if (sel) {
    sel.value = qSetting;
    const ja = { high: '高', medium: '中', low: '低' } as const;
    sel.options[0].textContent = `画質：自動（${ja[qLevel]}）`;
  }
}
function sequenceTime() {
  if (fixedTime != null) return fixedTime;
  return clock() - startClock - offset;
}

function totalDuration() { return shots.reduce((a, s) => a + s.duration, 0); }

function locate(t: number) {
  let acc = 0;
  for (let i = 0; i < shots.length; i++) {
    if (t < acc + shots[i].duration) return { i, local: t - acc, start: acc };
    acc += shots[i].duration;
  }
  return null;
}

function finish() {
  mode = 'done';
  syncPlayButton();
  document.body.classList.remove('playing');
  audio.end();
  audio.stop();
  const name = playlistKey === 'demo' ? 'TOKYO 5 SECTORS' : specs.get(playlistKey)?.name ?? '';
  $('#end-title').textContent = name;
  $('#endcard').hidden = false;
  if (recorder.active) stopRecording();
}

// ---------------- 自由カメラ ----------------
/** 再生ボタンの表示を今の状態に合わせる */
function syncPlayButton() {
  $('#btn-play').textContent = mode === 'play' ? '■ 停止' : '▶ 再生';
}
/** 再生を止めて、その場から自由カメラで見られるようにする */
function stopPlayback() {
  if (mode !== 'play') return;
  if (recorder.active) stopRecording();
  audio.stop();
  holdSince = null;
  holdRelease = null;
  setFree(true);
  log('PLAYBACK STOPPED // FREE CAMERA');
}

function setFree(on: boolean) {
  if (on && mode === 'play') { audio.stop(); holdSince = null; holdRelease = null; }
  controls.enabled = on;
  $('#btn-free').setAttribute('aria-pressed', String(on));
  if (on) {
    mode = 'free';
    document.body.classList.remove('playing');
    $('#endcard').hidden = true;
    if (lastCam) controls.target.copy(lastCam.look);
    controls.update();
  }
  syncPlayButton();
}

// ---------------- 毎フレーム ----------------
const tmpV = new THREE.Vector3();
let prevFrame = performance.now();
let hudAccum = 0;
let hudState: HudState | null = null;

/** 断面図：clipZ より手前を切り取り、切断位置に縦グリッドの面を置く */
function applyClip(c: City, clipZ: number | undefined) {
  const sp = c.sectionPlane;
  if (clipZ == null) {
    u.uClipOn.value = 0;
    if (sp) sp.visible = false;
    return;
  }
  u.uClipOn.value = 1;
  u.uClip.value.set(0, 0, 1, -clipZ);
  if (sp) {
    const st = c.stats;
    const cx = st.walkPath ? st.walkPath.getPointAt(0.5).x : st.mallCenter?.x ?? 0;
    const w = 300;
    const g = c.groundAt(cx, clipZ);
    const deep = st.mallLevels.length ? Math.min(...st.mallLevels) - 15 : g - 40;
    const top = g + Math.max(60, st.p90H * 1.5);
    sp.position.set(cx, (top + deep) / 2, clipZ - 0.05);
    sp.scale.set(w, top - deep, 1);
    sp.visible = true;
    ((sp.material as THREE.ShaderMaterial).uniforms.uGround.value = g);
  }
}

function frame() {
  if (fixedTime != null) return; // 書き出し中は seek() でだけ描く
  requestAnimationFrame(frame);
  step();
}
function step() {
  fitView();
  const nowMs = performance.now();
  const dt = fixedTime != null ? 0 : Math.min(0.1, (nowMs - prevFrame) / 1000);
  prevFrame = nowMs;
  if (fixedTime != null) u.uTime.value = fixedTime; else u.uTime.value += dt;
  // 画質「自動」：再生中に重ければ一段ずつ下げる
  const watching = qSetting === 'auto' && qLevel !== 'low' && fixedTime == null && !recorder.active && inflight === 0
    && !document.hidden && ((mode === 'play' && holdSince == null) || mode === 'free');
  if (fpsWatch.push(dt, watching)) {
    qLevel = qLevel === 'high' ? 'medium' : 'low';
    applyQuality();
    log(`QUALITY AUTO -> ${QUALITY_LABEL[qLevel]} (LOW FPS)`);
  }

  let shot: Shot | null = null;
  let local = 0;
  if (mode === 'play') {
    const t = sequenceTime();
    const loc = locate(t);
    if (!loc) { finish(); }
    else {
      shot = shots[loc.i];
      local = loc.local;
      const city = cities.get(shot.area);
      if (!city) {
        // データ待ち：時間を止めて小節頭で再開
        if (holdSince == null) { holdSince = clock(); log(`HOLD // AWAITING ${specs.get(shot.area)?.sector}`); ensureCity(shot.area).catch(() => {}); }
        offset = clock() - startClock - loc.start;
        local = 0;
      } else {
        if (holdSince != null) {
          // 小節の頭まで待ってから再開し、カットとビートを揃え直す
          if (holdRelease == null) holdRelease = startClock + Math.ceil((clock() - startClock) / BAR) * BAR;
          if (clock() < holdRelease) { offset = clock() - startClock - loc.start; local = 0; }
          else { offset = holdRelease - startClock - loc.start; holdSince = null; holdRelease = null; local = sequenceTime() - loc.start; }
        }
        showCity(city);
        if (loc.i !== lastShotIdx) {
          lastShotIdx = loc.i;
          if (fixedTime == null) cut();
          log(`CUT ${loc.i + 1}/${shots.length} // ${specs.get(shot.area)?.sector} // ${shot.label}`);
        }
        const cam = evalShot(shot.kind, Math.max(0, local) / shot.duration, city);
        lastCam = cam;
        camera.position.copy(cam.pos);
        camera.lookAt(cam.look);
        if (Math.abs(camera.fov - cam.fov) > 0.01) { camera.fov = cam.fov; camera.updateProjectionMatrix(); }
        revealAt(shot.reveal, local, u.uReveal.value);
        u.uUnder.value = cam.under;
        audio.setUnder(cam.under);
        applyClip(city, cam.clipZ);
        u.uWalk.value = shot.kind === 'walk' && city.stats.walkPath ? 1 : 0;
        u.uWalkY.value = city.stats.walkLevel;
        // スキャン波：小節ごとに発生（ビート同期）
        const tt = loc.start + local;
        const bar = Math.floor(tt / BAR);
        const phase = (tt % BAR) / BAR;
        u.uScanOrigin.value.copy(cam.focus);
        u.uScanRadius.value = (1 - (1 - phase) ** 2) * city.data.radius * 1.45;
        if (bar !== lastBar) { lastBar = bar; if (fixedTime == null && layerOn.scan && u.uReveal.value.w > 0.3) audio.scan(); }
      }
    }
  } else if (mode === 'free' || mode === 'done') {
    controls.update();
    // 自由カメラ中もスキャン波は回し続ける
    const phase = (u.uTime.value % BAR) / BAR;
    if (current) u.uScanRadius.value = (1 - (1 - phase) ** 2) * current.data.radius * 1.45;
    u.uReveal.value.set(1, 1, 1, 1);
    if (current) applyClip(current, undefined);
    u.uWalk.value = 0;
    if (mode === 'free') { u.uUnder.value = Math.max(0, Math.min(1, -camera.position.y / 30 + 0.2)); audio.setUnder(u.uUnder.value); }
  }

  // 地下では加算面が重なるので光のにじみを弱める
  bloom.strength = (0.6 - 0.3 * u.uUnder.value) * (1 - 0.5 * u.uWalk.value);
  composer.render();

  hudAccum += dt;
  if (hudAccum > 1 / 20 || !hudState || fixedTime != null) {
    hudAccum = 0;
    hudState = buildHud(shot, local);
    hud.update(hudState);
  }
  if (recorder.active && hudState) recorder.frame(renderer.domElement, hudState, hud.logText);
}

function cut() {
  const f = $('#flash');
  f.classList.remove('cut');
  void f.offsetWidth;
  f.classList.add('cut');
  audio.cut();
}

function timecode(t: number) {
  const fps = 30;
  const f = Math.floor(t * fps);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(Math.floor(f / (fps * 3600)))}:${p(Math.floor(f / (fps * 60)) % 60)}:${p(Math.floor(f / fps) % 60)}:${p(f % fps)}`;
}

function buildHud(shot: Shot | null, local: number): HudState {
  const c = current;
  const spec = c ? [...specs.values()].find((s) => cities.get(s.key) === c) : null;
  const ll = c ? c.data.frame.unproject(camera.position.x, camera.position.z) : null;
  const baseElev = c ? c.data.dem.min : 0;
  const altAbs = camera.position.y + baseElev;
  const dir = camera.getWorldDirection(tmpV);
  const heading = ((Math.atan2(dir.x, -dir.z) * 180) / Math.PI + 360) % 360;
  const t = mode === 'play' ? Math.max(0, sequenceTime()) : 0;
  const st = c?.stats;
  const status = mode === 'play' ? (holdSince != null ? 'ACQUIRING' : 'ONLINE') : mode === 'free' ? 'MANUAL' : mode === 'done' ? 'COMPLETE' : 'STANDBY';

  const tl = [
    `SYS.STATUS: ${status}`,
    `MODE: ${playlistKey === 'demo' ? 'DEMO // TOKYO 5 SECTORS' : playlistKey ? 'SCHOOL // STATION // ROUTE' : '---'}`,
    `SHOT: ${shot ? `${shots.indexOf(shot) + 1}/${shots.length} ${shot.label}` : mode === 'free' ? 'FREE CAMERA' : '---'}`,
  ];
  if (st) tl.push(`STRUCT: ${st.count}  MAX.H: ${st.maxH.toFixed(0)}m  DENS: ${st.density.toFixed(0)}/km²`);
  if (st?.school) tl.push(`ROUTE: ${st.routeSource ? st.routeSource : 'OSM・国土地理院の道から自動計算'}`);

  const tr = [
    `LAT ${ll ? fmtLat(ll.lat) : '---'}`,
    `LNG ${ll ? fmtLng(ll.lng) : '---'}`,
    `ALT ${altAbs.toFixed(1).padStart(7, ' ')}m`,
    `TC  ${timecode(t)}`,
    `BPM 120  BAR ${String(Math.floor(t / BAR) + 1).padStart(3, '0')}`,
  ];

  const depth = u.uUnder.value > 0.05 && c ? -Math.round(15 * u.uUnder.value + Math.max(0, -camera.position.y)) : camera.position.y;
  if (st && u.uUnder.value > 0.05) {
    const tierText = st.tier === 1 ? 'TIER 1 // PLATEAU 地下街 LOD4（実測・実線）' : st.tier === 2 ? 'TIER 2 // OSM 地下通路・地下鉄（深さ推定・破線）' : 'TIER 3 // 地下データなし';
    tl.push(tierText);
    if (st.tier === 1 && st.mallLevels.length) {
      const g = c!.groundAt(st.mallCenter!.x, st.mallCenter!.z);
      tl.push('LEVELS ' + st.mallLevels.map((y, i) => `${y < g - 1 ? 'B' + (i + 1 - st.mallLevels.filter((v) => v >= g - 1).length) : 'GL'} ${(y - g).toFixed(1)}m`).join('  '));
    }
  }
  const br = [
    `HDG ${heading.toFixed(0).padStart(3, '0')}°`,
    `FOV ${camera.fov.toFixed(0)}°`,
    u.uUnder.value > 0.05 ? `DEPTH: ${depth}m` : `SCAN R ${Math.max(0, u.uScanRadius.value).toFixed(0)}m`,
  ];

  const locks: HudState['locks'] = [];
  const toScreen = (v: THREE.Vector3) => {
    const p = v.clone().project(camera);
    return { x: ((p.x + 1) / 2) * innerWidth, y: ((1 - p.y) / 2) * innerHeight, on: p.z < 1 && Math.abs(p.x) < 0.92 && Math.abs(p.y) < 0.85 };
  };
  if (c && lastCam && mode === 'play') {
    const p = toScreen(lastCam.focus);
    const dist = camera.position.distanceTo(lastCam.focus);
    locks.push({
      x: p.x, y: p.y,
      visible: p.on && local > 0.6,
      label: `TARGET LOCK // ${lastCam.focusLabel}`,
      role: spec?.school ? lastCam.role : 'station',
      sub: `DIST ${dist.toFixed(0)}m${u.uUnder.value > 0.5 ? '  ANALYSIS COMPLETE' : ''}`,
    });
  } else if (c && spec?.school && (mode === 'free' || mode === 'done')) {
    // 自由カメラ：学校と駅の両方に TARGET LOCK を出したままにする
    const both: [THREE.Vector3 | null, string, string][] = [
      [c.pois.station, 'station', `STATION // ${c.stats.stationName || spec.station?.name || ''}`],
      [c.pois.school, 'school', `SCHOOL // ${spec.school.name}`],
    ];
    for (const [v, role, label] of both) {
      if (!v) continue;
      const p = toScreen(v);
      locks.push({ x: p.x, y: p.y, visible: p.on, role, label: `TARGET LOCK // ${label}`, sub: `DIST ${camera.position.distanceTo(v).toFixed(0)}m` });
    }
  }
  // 鉄道・川の名前（線と同じ色で小さく）。地下に潜っている間と、鉄道を消しているときは出さない
  const tags: HudState['tags'] = [];
  if (c && (mode === 'play' || mode === 'free' || mode === 'done') && u.uUnder.value < 0.5) {
    for (const l of c.labels) {
      if (l.kind === 'rail' && !layerOn.rail) continue;
      const p = toScreen(l.pos);
      if (!p.on || camera.position.distanceTo(l.pos) > 2600) continue;
      if (locks.some((k) => k.visible && Math.abs(k.x - p.x) < 60 && Math.abs(k.y - p.y) < 50)) continue;
      tags.push({ x: p.x, y: p.y, text: l.text, color: l.color });
    }
  }
  const layers = Object.entries(layerOn).map(([k, v]) => `${v ? '■' : '□'}${k.toUpperCase()}`);
  layers.push(`Q:${QUALITY_LABEL[qLevel]}`);
  return {
    tl, tr, br, heading,
    altNorm: Math.max(0, camera.position.y) / 2500,
    depth: u.uUnder.value > 0.05 ? depth : camera.position.y,
    locks, tags, credits: credits(), layers,
    target: spec ? targetFor(spec, st, shot) : null,
  };
}

/** 左上の大きなターゲット表示。画面中央の TARGET LOCK と同じ対象（lastCam.role）を出す */
function targetFor(spec: AreaSpec, st: City['stats'] | undefined, shot: Shot | null): HudState['target'] {
  const no = shot ? `${String(shots.indexOf(shot) + 1).padStart(2, '0')}/${String(shots.length).padStart(2, '0')}` : '';
  if (!spec.school) return { kicker: 'TARGET LOCK', en: spec.sector, ja: spec.sector !== spec.name ? spec.name : '', sub: '', shot: no };
  const school = spec.school.name;
  const station = st?.stationName || spec.station?.name || '';
  const len = st?.routeLength ?? 0;
  const walk = len ? `${Math.round(len)}m・徒歩約${walkMinutes(len)}分` : '';
  const role = mode === 'play' && lastCam ? lastCam.role : 'school';
  const t = targetBody(role, school, station, st, walk, no);
  return t ? { ...t, role: role === 'other' ? 'station' : role } : t;
}
function targetBody(role: string, school: string, station: string, st: City['stats'] | undefined, walk: string, no: string): HudState['target'] {
  const exit = st?.routeExit ? `${station} ${st.routeExit}` : station;
  const gate = st?.routeGate ? `${school} ${st.routeGate}` : school;
  if (role === 'station') return { kicker: 'TARGET LOCK // STATION', en: station, ja: '', sub: `${st?.routeExit ? st.routeExit + ' から ' : ''}${gate}まで ${walk}`, shot: no };
  if (role === 'route') return { kicker: 'TARGET LOCK // ROUTE', en: '通学路', ja: '', sub: `${exit} → ${gate}　${walk}${st?.routeOnRoads === false ? '（道路データなし・直線）' : ''}`, shot: no };
  if (role === 'other') {
    const lbl = lastCam?.focusLabel ?? '';
    const ja = lbl === 'CROSS SECTION' ? '地下の断面図' : lbl === 'WALKTHROUGH' ? '地下街ウォークスルー' : '地下の通路';
    return { kicker: `TARGET LOCK // ${lbl || 'SUBSURFACE'}`, en: station, ja, sub: '', shot: no };
  }
  return { kicker: 'TARGET LOCK // SCHOOL', en: school, ja: '', sub: walk ? `最寄り駅 ${exit} から ${walk}` : '', shot: no };
}

// ---------------- あなたの学校と駅 ----------------
const panel = new LoadPanel($('#loadpanel'));
let panelKey = '';
/** 学校と駅の 2 点から、両方が入る範囲を決める */
function schoolSpec(school: Place, station: Place): AreaSpec {
  const d = Math.hypot((school.lat - station.lat) * 111000, (school.lng - station.lng) * 91000);
  const center = { lat: (school.lat + station.lat) / 2, lng: (school.lng + station.lng) / 2 };
  const radius = Math.round(Math.min(1500, Math.max(500, d / 2 + 400)) / 50) * 50;
  const key = `school:${school.lat.toFixed(5)},${school.lng.toFixed(5)}|${station.lat.toFixed(5)},${station.lng.toFixed(5)}`;
  return { key, name: school.name, sector: school.name, center, radius, school, station };
}

/** 学校が決まったら、最寄り駅は国土数値情報の駅から自動で決める */
async function stationFor(school: Place): Promise<Place & { lines: string[]; dist: number }> {
  const hit = await nearestStation(school);
  if (!hit) throw new Error('近くの駅が見つかりません');
  const dist = Math.hypot((school.lat - hit.lat) * 111000, (school.lng - hit.lng) * 91000);
  return { lat: hit.lat, lng: hit.lng, name: hit.name, lines: hit.lines, dist };
}

function showStation(text: string) {
  $('#q-station .st-text').textContent = text;
  // 駅は入力欄ではないので、学校を選ぶまでは出さない
  document.querySelectorAll<HTMLElement>('#search .st-only').forEach((el) => (el.hidden = !text));
}

/** 中学校（一覧から決まったもの）で生成。preset は共有リンクから */
async function runSchool(pick: School | null, preset?: { school: Place; station: Place }) {
  msg('');
  document.body.classList.remove('playing');
  const name = preset?.school.name ?? pick?.n ?? '';
  panel.start(name);
  $('#intro').hidden = true;
  try {
    let school: Place, station: Place;
    if (preset) ({ school, station } = preset);
    else if (pick) {
      school = { lat: pick.c[1], lng: pick.c[0], name: pick.n };
      panel.found('school', `${pick.n}（${pick.a}）・国土数値情報`);
      const st = await stationFor(school);
      station = st;
      panel.found('station', `${st.name}（学校から直線 約${Math.round(st.dist)}m）・${st.lines.slice(0, 3).join('／')}`);
    } else throw new Error('中学校を候補から選んでください');
    const d = Math.hypot((school.lat - station.lat) * 111000, (school.lng - station.lng) * 91000);
    if (d > 2600) throw new Error(`${school.name}から一番近い駅（${station.name}）まで約${(d / 1000).toFixed(1)}km あり、歩ける範囲に駅がありません`);
    const spec = schoolSpec(school, station);
    spec.access = await loadAccess(school.name);
    if (spec.access) log(`ACCESS // ${spec.access.source}`);
    specs.set(spec.key, spec);
    for (const c of combos) c.set(school.name);
    showStation(`${station.name}（最寄り駅・自動）`);
    panel.setName(`${school.name} ／ 最寄り駅 ${station.name}（範囲 半径${spec.radius}m）`);
    panelKey = spec.key;
    const c = cities.get(spec.key) ?? (await ensureCity(spec.key));
    panel.done();
    log(`ROUTE ${station.name} ${c.stats.routeExit || '(NO EXIT DATA)'} → ${school.name} ${c.stats.routeGate || '(NO GATE DATA)'} ${Math.round(c.stats.routeLength)}m ${c.stats.routeOnRoads ? 'ON ROADS' : 'STRAIGHT (NO ROAD DATA)'}`);
    await play(localShots(spec.key, c.stats.tier, true), spec.key);
  } catch (e) {
    const m = (e as Error).message || String(e);
    panel.fail(m);
    log(`ERROR ${m}`);
  }
}

// ---------------- 中学校名の入力（候補から選ぶ）----------------
const esc = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
class SchoolCombo {
  picked: School | null = null;
  private hits: School[] = [];
  private active = -1;
  constructor(private input: HTMLInputElement, private list: HTMLUListElement, private onSubmit: (s: School) => void) {
    input.addEventListener('input', () => { this.picked = null; this.update(); });
    input.addEventListener('focus', () => { if (input.value && !this.picked) this.update(); });
    input.addEventListener('blur', () => setTimeout(() => this.close(), 150));
    input.addEventListener('keydown', (e) => {
      if (this.list.hidden || !this.hits.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + this.hits.length) % this.hits.length;
        this.render();
      } else if (e.key === 'Enter' && this.active >= 0) {
        e.preventDefault();
        this.choose(this.hits[this.active], true);
      } else if (e.key === 'Escape') this.close();
    });
    // pointerdown にすると blur より先に選べる（スマホでも同じ）
    list.addEventListener('pointerdown', (e) => {
      const li = (e.target as HTMLElement).closest('li[data-i]') as HTMLElement | null;
      if (!li) return;
      e.preventDefault();
      this.choose(this.hits[+li.dataset.i!], false);
    });
  }
  set(name: string) { this.input.value = name; this.close(); }
  private async update() {
    const q = this.input.value;
    const all = await loadSchools().catch(() => [] as School[]);
    if (q !== this.input.value) return;
    this.hits = searchSchools(all, q);
    this.active = -1;
    this.render(q.trim() ? `「${q.trim()}」に合う東京都内の中学校が見つかりません` : '');
  }
  private render(empty = '') {
    const l = this.list;
    if (!this.hits.length) {
      l.innerHTML = empty ? `<li class="empty">${esc(empty)}</li>` : '';
      l.hidden = !empty;
    } else {
      l.innerHTML = this.hits
        .map((h, i) => `<li role="option" data-i="${i}" aria-selected="${i === this.active}"><span>${esc(h.n)}</span><small>${esc(h.a.replace(/[0-9０-９].*$/, ''))}</small></li>`)
        .join('');
      l.hidden = false;
    }
    this.input.setAttribute('aria-expanded', String(!l.hidden));
  }
  close() { this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); }
  private async choose(s: School, go: boolean) {
    this.picked = s;
    for (const c of combos) { c.input.value = s.n; c.picked = s; c.close(); }
    showStation('最寄り駅を探しています…');
    const st = await stationFor({ lat: s.c[1], lng: s.c[0], name: s.n }).catch(() => null);
    if (this.picked === s) showStation(st ? `${st.name}（最寄り駅・自動）` : '最寄り駅が見つかりません');
    if (go) this.onSubmit(s);
  }
  /** 生成ボタン：選んだ学校、なければ入力から 1 校に決まればその学校。決まらなければ候補を出す */
  async resolve(): Promise<School | null> {
    if (this.picked && this.picked.n === this.input.value) return this.picked;
    const all = await loadSchools();
    const hits = searchSchools(all, this.input.value);
    const one = decideSchool(hits);
    if (one) { await this.choose(one, false); return one; }
    this.hits = hits;
    this.render(this.input.value.trim() ? `「${this.input.value.trim()}」に合う東京都内の中学校が見つかりません` : '中学校名を入力してください');
    this.input.focus();
    return null;
  }
}
const combos: SchoolCombo[] = [];

async function runDemo() {
  $('#intro').hidden = true;
  panel.done();
  msg('東京5エリアのデータを読み込んでいます…（最初の再生まで少しお待ちください）');
  const keys = PRESETS.map((p) => p.key);
  const first = ensureCity(keys[0]);
  preloadSequential(keys).catch(() => {});
  try {
    await first;
  } catch (e) {
    msg(`データ取得に失敗しました：${(e as Error).message}`);
    return;
  }
  msg('');
  await play(DEMO_SHOTS, 'demo');
}

// ---------------- 共有 URL ----------------
function shareUrl() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  if (playlistKey && playlistKey !== 'demo') {
    for (const [k, v] of Object.entries(placeParams(specs.get(playlistKey)!))) url.searchParams.set(k, v);
  } else url.searchParams.set('demo', '1');
  return url.toString();
}
function placeParams(s: AreaSpec): Record<string, string> {
  if (!s.school || !s.station) return {};
  return {
    school: s.school.name, slat: s.school.lat.toFixed(5), slng: s.school.lng.toFixed(5),
    station: s.station.name, tlat: s.station.lat.toFixed(5), tlng: s.station.lng.toFixed(5),
  };
}
/** ?school=&slat=&slng=&station=&tlat=&tlng= を読む */
function placesFromParams(p: URLSearchParams): { school: Place; station: Place } | null {
  const n = (k: string) => { const v = p.get(k); return v != null && v !== '' && isFinite(+v) ? +v : null; };
  const slat = n('slat'), slng = n('slng'), tlat = n('tlat'), tlng = n('tlng');
  if (slat == null || slng == null || tlat == null || tlng == null) return null;
  return {
    school: { lat: slat, lng: slng, name: p.get('school') || '学校' },
    station: { lat: tlat, lng: tlng, name: p.get('station') || '駅' },
  };
}
function updateShareUrl() {
  try { history.replaceState(null, '', shareUrl()); } catch { /* sandbox 等 */ }
}
async function copyShare() {
  const url = shareUrl();
  try {
    await navigator.clipboard.writeText(url);
    msg('共有リンクをコピーしました');
  } catch {
    msg(url);
  }
}

// ---------------- 動画書き出し ----------------
async function startRecording() {
  if (!Recorder.supported()) { msg('このブラウザは動画書き出しに対応していません'); return; }
  if (!shots.length) { msg('先にデモか学校と駅を再生してください'); return; }
  // 書き出しは頭から。データを全部読み込んでから開始してカクつきを防ぐ
  const keys = [...new Set(shots.map((s) => s.area))];
  msg('書き出し準備中（データ読み込み）…');
  await preloadSequential(keys);
  if (!keys.every((k) => cities.has(k))) { msg('データが揃わないため書き出せませんでした'); return; }
  await audio.init();
  document.body.classList.add('clean');
  $('#btn-rec').classList.add('rec');
  $('#btn-rec').textContent = '■ 書き出し停止';
  $('#download').hidden = true;
  await play(shots, playlistKey);
  recorder.start(renderer.domElement.width, renderer.domElement.height, layerOn.audio ? audio.streamDest?.stream ?? null : null);
  msg('');
}
async function stopRecording() {
  const { blob, ext } = await recorder.stop();
  document.body.classList.remove('clean');
  $('#btn-rec').classList.remove('rec');
  $('#btn-rec').textContent = '● 動画書き出し';
  if (!blob.size) return;
  const a = $<HTMLAnchorElement>('#download');
  const name = playlistKey === 'demo' ? 'tokyo-5-sectors' : (specs.get(playlistKey)?.name ?? 'sector');
  a.href = URL.createObjectURL(blob);
  a.download = `${SERVICE.slug}-${name}.${ext}`;
  a.textContent = `動画をダウンロード（${ext.toUpperCase()}・${(blob.size / 1e6).toFixed(1)}MB）`;
  a.hidden = false;
  $('#endcard').hidden = false;
}

// ---------------- UI ----------------
const topCombo = new SchoolCombo($<HTMLInputElement>('#q'), $<HTMLUListElement>('#q-list'), (s) => runSchool(s));
const introCombo = new SchoolCombo($<HTMLInputElement>('#intro-q'), $<HTMLUListElement>('#intro-list'), (s) => runSchool(s));
combos.push(topCombo, introCombo);
loadSchools().catch(() => {}); // 候補をすぐ出せるよう先に読む
for (const [form, combo] of [['#search', topCombo], ['#intro-search', introCombo]] as const) {
  $(form).addEventListener('submit', async (e) => {
    e.preventDefault();
    const s = await combo.resolve().catch(() => null);
    if (s) runSchool(s);
    else if (form === '#search') msg('候補の中から中学校を選んでください');
  });
}
$('#intro-demo').addEventListener('click', runDemo);
$('#btn-demo').addEventListener('click', runDemo);
$('#btn-play').addEventListener('click', () => {
  if (mode === 'play') return stopPlayback();
  if (!shots.length) return runDemo();
  play(shots, playlistKey);
});
$('#end-replay').addEventListener('click', () => play(shots, playlistKey));
$('#btn-free').addEventListener('click', () => setFree(!controls.enabled));
$('#end-free').addEventListener('click', () => setFree(true));
$('#btn-share').addEventListener('click', copyShare);
$('#end-share').addEventListener('click', copyShare);
$('#btn-rec').addEventListener('click', () => (recorder.active ? stopRecording() : startRecording()));
document.querySelectorAll<HTMLButtonElement>('#layers button').forEach((b) =>
  b.addEventListener('click', () => {
    const k = b.dataset.layer as keyof typeof layerOn;
    layerOn[k] = !layerOn[k];
    b.classList.toggle('on', layerOn[k]);
    b.setAttribute('aria-pressed', String(layerOn[k]));
    if (k === 'audio') {
      audio.setEnabled(layerOn.audio);
      if (layerOn.audio && mode === 'play' && !audio.playing) audio.start().catch(() => {});
    }
    for (const c of cities.values()) applyLayers(c);
  }),
);
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'f') setFree(!controls.enabled);
  if (e.key === 'Escape') stopPlayback();
  if (e.key === ' ' && shots.length) { e.preventDefault(); if (mode === 'play') stopPlayback(); else play(shots, playlistKey); }
});

// URL パラメータ：?school=&slat=&slng=&station=&tlat=&tlng= で学校と駅、?demo=1 でデモ
const params = new URLSearchParams(location.search);
const shared = placesFromParams(params);
// 初期画面：共有リンク・書き出しで開いたとき以外は、まずサービスを選んでもらう
const portal = $('#portal');
portal.hidden = !!shared || params.has('capture') || params.has('demo') || params.has('q');
$('#portal-route').addEventListener('click', () => { portal.hidden = true; $<HTMLInputElement>('#intro-q').focus(); });
$('#intro-portal').addEventListener('click', () => { portal.hidden = false; });
if (shared) {
  for (const c of combos) c.set(shared.school.name);
  showStation(`${shared.station.name}（最寄り駅・自動）`);
  // 音声の自動再生制限があるため、ボタン押下で開始
  $('#intro-demo').textContent = `▶ ${shared.school.name} のブリーフィングを再生`;
  $('#intro-demo').replaceWith($('#intro-demo').cloneNode(true));
  $('#intro-demo').addEventListener('click', () => runSchool(null, shared));
} else if (params.get('q')) {
  $<HTMLInputElement>('#intro-q').value = params.get('q')!;
}

// ---------------- 書き出しモード（Remotion 用）----------------
// ?capture=1 で開くと UI を隠し、親ウィンドウからの seek 要求に合わせて 1 フレームずつ描く。
// 例：?capture=1&demo=1 / ?capture=1&school=..&slat=..&slng=..&station=..&tlat=..&tlng=..
async function prepareCapture(p: URLSearchParams): Promise<number> {
  let list: Shot[];
  let key = 'demo';
  const places = placesFromParams(p);
  if (places) {
    const spec = schoolSpec(places.school, places.station);
    spec.access = await loadAccess(places.school.name);
    specs.set(spec.key, spec);
    key = spec.key;
    const c = await ensureCity(key);
    list = localShots(key, c.stats.tier, true);
  } else list = DEMO_SHOTS;
  for (const k of new Set(list.map((s) => s.area))) await ensureCity(k);
  shots = list;
  playlistKey = key;
  setFree(false);
  mode = 'play';
  lastShotIdx = -1;
  offset = 0;
  fixedTime = 0;
  $('#intro').hidden = true;
  $('#endcard').hidden = true;
  document.body.classList.add('playing', 'clean', 'capture');
  return totalDuration();
}
async function seek(t: number) {
  fixedTime = Math.max(0, Math.min(t, totalDuration() - 1e-3));
  step();
  await new Promise((r) => requestAnimationFrame(() => r(null)));
}
async function renderAudioWav(): Promise<Blob> {
  return encodeWav(await BriefingAudio.renderOffline(shots, { scan: layerOn.scan }));
}
if (captureMode) {
  $('#intro').hidden = true;
  document.body.classList.add('capture', 'clean');
  const zoom = () => document.body.style.setProperty('--hud-zoom', String(Math.max(1, innerWidth / 1280)));
  zoom();
  addEventListener('resize', zoom);
  let ready: Promise<number> | null = null;
  const start = () => (ready ??= prepareCapture(params));
  window.addEventListener('message', async (e) => {
    const m = e.data as { type?: string; t?: number; id?: number };
    const reply = (x: object) => (e.source as Window | null)?.postMessage(x, '*');
    if (m?.type === 'briefing:hello') {
      try { reply({ type: 'briefing:ready', duration: await start() }); }
      catch (err) { reply({ type: 'briefing:error', message: (err as Error).message }); }
    } else if (m?.type === 'briefing:seek') {
      await start();
      await seek(m.t ?? 0);
      reply({ type: 'briefing:seeked', id: m.id });
    } else if (m?.type === 'briefing:audio') {
      await start();
      const wav = await renderAudioWav();
      reply({ type: 'briefing:audio', id: m.id, wav });
    }
  });
  start().then((d) => window.parent !== window && window.parent.postMessage({ type: 'briefing:ready', duration: d }, '*'))
    .catch((err) => log(`CAPTURE ERROR ${(err as Error).message}`));
}

$<HTMLSelectElement>('#quality').addEventListener('change', (e) => {
  qSetting = (e.target as HTMLSelectElement).value as QualitySetting;
  saveSetting(qSetting);
  qLevel = qSetting === 'auto' ? guessQuality() : qSetting;
  applyQuality();
  log(`QUALITY ${qSetting.toUpperCase()} -> ${QUALITY_LABEL[qLevel]}`);
});
applyQuality();

// 3D 画面の上でのピンチ操作で「ページ全体」が拡大されてボタンが画面外に出ないようにする
// （トラックパッドのピンチは ctrl+ホイールとして届く。3D の拡大縮小は自由カメラ側で受ける）
const stage = $('#stage');
stage.addEventListener('wheel', (e) => { if (e.ctrlKey) e.preventDefault(); }, { passive: false });
for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) stage.addEventListener(ev, (e) => e.preventDefault(), { passive: false });

// マウスを動かしている間は、再生中でも操作ボタンをはっきり表示する
let pointerTimer = 0;
addEventListener('pointermove', () => {
  document.body.classList.add('pointer-active');
  clearTimeout(pointerTimer);
  pointerTimer = window.setTimeout(() => document.body.classList.remove('pointer-active'), 2500);
});

log(`SYSTEM BOOT // ${SERVICE.name}`);
log('DATA: PLATEAU 3D TILES + OSM OVERPASS + GSI DEM // CLIENT-SIDE FETCH');
if (!captureMode) frame();

// デバッグ・自動テスト用フック
(window as unknown as Record<string, unknown>).__briefing = {
  bake: async (key: string, split = 3, reuseOsm = false) => {
    const s = specs.get(key)!;
    // reuseOsm: 同梱済みの OSM・標高データはそのままに、PLATEAU だけ取り直す
    const cached = reuseOsm ? await loadBaked(`./data/${key}.json`, log) : null;
    let a = cached ?? (await loadArea(s.center, s.radius, log, split));
    if (cached) {
      const plateau = await loadPlateau(cached.frame, cached.radius, cached.dem, log, LOD2_RADIUS);
      const mall = await loadUnderground(cached.frame, cached.radius, plateau?.shift ?? 36.5 + cached.dem.min, log);
      a = { ...cached, plateau, mall };
    }
    const b64 = async (m: PlateauMesh | null | undefined) => {
      if (!m) return '';
      const bytes = new Uint8Array(await packPlateau(m).arrayBuffer());
      let str = '';
      for (let i = 0; i < bytes.length; i += 0x8000) str += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
      return btoa(str);
    };
    return { json: serializeArea(a), bin: await b64(a.plateau), mall: await b64(a.mall) };
  },
  playArea: async (key: string) => { const c = await ensureCity(key); await play(localShots(key, c.stats.tier, !!specs.get(key)?.school), key); },
  startRecording, stopRecording, recorder, prepareCapture, seek, renderAudioWav,
  setLayer: (k: keyof typeof layerOn, on: boolean) => { layerOn[k] = on; for (const c of cities.values()) applyLayers(c); },
  scene, camera, cities, u, ensureCity, specs, runDemo, runSchool, setFree };
