// TOKYO SCHOOL MAP：オープンデータだけで描く「SF 作戦ブリーフィング」風の学校マップ映像。
// TOKYO SCHOOL ROUTE とデータ・コード（学校一覧・鉄道・人口・PLATEAU・通学路探索）を共有し、サービスとしては別ページ。
// 画面は Google マップにならい、左にパネル（上：検索、真ん中：フェーズ、下：そのほかの文字と操作）、右に映像。
import '../style.css';
import './map.css';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { loadArea, loadBaked, type AreaData } from '../data';
import { applyN02, loadN02, subwayInfo } from '../rail';
import { encodeWav } from '../audio';
import { MAP_SERVICE } from '../service';
import { cacheGet, cachePut } from '../cache';
import { inTokyo } from '../geo';
import { loadAerial } from './aerial';
import { loadSchools, searchSchools, norm, type School } from '../schools';
import { loadWide, wardOf, wardEn } from './datasets';
import { Film } from './film';
import { renderSoundtrack } from './audio';
import { DURATION, FPS, PHASES, phaseAt } from './timeline';
import type { Target } from './scene';
import { buildCorridor } from './corridor';
import { routeRail } from './railnet';
import { loadDemGrid } from './demgrid';
import { SCENARIO, TAKESHIBA, buildJourney, customScenario, type AreaIn, type DemGrid, type Scenario } from './journey';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const params = new URLSearchParams(location.search);
const captureMode = params.has('capture');

const SIZES = { high: [1920, 1080], medium: [1600, 900], low: [1280, 720] } as const;
type Q = keyof typeof SIZES;
const guessQ = (): Q => (matchMedia('(pointer: coarse)').matches || innerWidth < 900 ? 'low' : innerWidth * devicePixelRatio < 2200 ? 'medium' : 'high');
let quality: Q = captureMode ? 'high' : ((localStorage.getItem('tsm-quality') as Q) || guessQ());

const canvas = $<HTMLCanvasElement>('#film');
let film: Film | null = null;
let soundtrack: AudioBuffer | null = null;
let actx: AudioContext | null = null;
let src: AudioBufferSourceNode | null = null;
let gain: GainNode | null = null;
let recDest: MediaStreamAudioDestinationNode | null = null;
let playing = false;
let freeCam = false;
let t0 = 0; // 再生開始時の (音声時計 - 映像時刻)
let tNow = 0;
let muted = false;
let credits: string[] = [];
let busy = false;
let prepJob = 0, preparing = false;
/** いま映像にしている組み合わせ（共有リンク用） */
let current: { school: string; from: string } = { school: SCENARIO.school, from: '' };

const status = (m: string) => { $('#status').textContent = m; };
const dur = () => film?.duration ?? DURATION;

// ---------------- 画面のレイアウト：映像は右側の空いたところに 16:9 で収める ----------------
function fit() {
  const box = captureMode ? { width: innerWidth, height: innerHeight } : $('#screen').getBoundingClientRect();
  const s = Math.min(box.width / 16, box.height / 9);
  canvas.style.width = `${Math.floor(s * 16)}px`;
  canvas.style.height = `${Math.floor(s * 9)}px`;
}
addEventListener('resize', fit);
fit();

// ---------------- データ ----------------
/** ブラウザに保存したエリアがあれば使い、なければ取得して保存する（TOKYO SCHOOL ROUTE と同じ保存場所） */
async function areaAt(center: { lat: number; lng: number }, radius: number, log: (m: string) => void): Promise<AreaData> {
  const hit = await cacheGet(center.lat, center.lng, radius);
  if (hit) { log(`CACHE HIT // SAVED ${new Date(hit.savedAt).toISOString().slice(0, 10)}`); return hit.data; }
  const data = await loadArea(center, radius, log);
  cachePut(`map:${center.lat.toFixed(5)},${center.lng.toFixed(5)},${radius}`, data).catch(() => {});
  return data;
}

/** 同じ名前の駅（路線ちがい）の位置の平均 */
function stationLL(n02: NonNullable<Awaited<ReturnType<typeof loadN02>>>, name: string) {
  const list = n02.stations.filter((s) => s.n === name);
  if (!list.length) return null;
  return { lat: list.reduce((a, s) => a + s.c[1], 0) / list.length, lng: list.reduce((a, s) => a + s.c[0], 0) / list.length, lines: [...new Set(list.map((s) => s.l))] };
}

/** 学校にいちばん近い駅（直線） */
function nearestStationName(n02: NonNullable<Awaited<ReturnType<typeof loadN02>>>, lat: number, lng: number) {
  let best = n02.stations[0], bd = Infinity;
  for (const s of n02.stations) { const d = Math.hypot((s.c[1] - lat) * 111000, (s.c[0] - lng) * 91000); if (d < bd) { bd = d; best = s; } }
  return { name: best.n, d: bd };
}

// ---------------- 道のり（入口 → 歩く → 鉄道 → 地下街 → 学校）を組み立てて、映像を用意する ----------------
async function prepare(opt: { school?: string; from?: string } = {}) {
  // 読み込みの記録は準備中だけ出す（裏で続く取り直しの記録が、準備のあとに残らないように）
  const job = ++prepJob;
  const log = (m: string) => { if (job === prepJob && preparing) status(m); };
  preparing = true;
  status('データを読み込んでいます…');
  const wide = await loadWide(log);
  const schoolName = opt.school || SCENARIO.school;
  const from = (opt.from ?? '').replace(/駅$/, '').trim();
  const school = wide.schools.find((s) => s.n === schoolName);
  if (!school) throw new Error(`「${schoolName}」が学校一覧にありません`);
  const lat = school.c[1], lng = school.c[0];
  const n02 = await loadN02();
  if (!n02) throw new Error('鉄道データを読み込めません');
  const demo = schoolName === SCENARIO.school && !from;
  let sc: Scenario, start: AreaData | null, goal: AreaData | null, dem: DemGrid | null, goalSt: string;
  if (demo) {
    // 先行デモ：竹芝 → 大門 → 大江戸線 → 青山一丁目 → 半蔵門線 → 渋谷（同梱データ）
    sc = SCENARIO;
    goalSt = SCENARIO.legs[1].to.n;
    [goal, start, dem] = await Promise.all([
      loadBaked('./data/aoyama.json', log), loadBaked('./data/takeshiba.json', log),
      fetch('./static/dem-journey.json').then((r) => (r.ok ? (r.json() as Promise<DemGrid>) : null)).catch(() => null),
    ]);
  } else {
    const near = nearestStationName(n02, lat, lng);
    if (near.d > 2600) throw new Error(`${schoolName}から一番近い駅（${near.name}駅）まで約${(near.d / 1000).toFixed(1)}km あり、歩ける範囲に駅がありません`);
    goalSt = near.name;
    const board = from || TAKESHIBA.board;
    if (from && !n02.stations.some((s) => s.n === from)) throw new Error(`「${from}駅」が鉄道データにありません`);
    if (board === goalSt) throw new Error(`出発駅と、${schoolName}の最寄り駅（${goalSt}駅）が同じです。別の駅を選んでください`);
    status(`${board}駅 → ${goalSt}駅 の乗り継ぎを探しています…`);
    const segs = routeRail(n02, board, goalSt);
    if (!segs) throw new Error(`${board}駅から${goalSt}駅までの線路がつながりません`);
    const bl = stationLL(n02, board)!;
    const ward = wardOf(school.a);
    sc = customScenario({ school: schoolName, schoolEn: school.e ? `${school.e} ${(school.ek ?? '').replace('Junior High School', 'Junior High')}`.trim().toUpperCase() : 'TARGET SCHOOL', ward, wardEn: wardEn(ward), idx: Math.max(0, wide.schools.indexOf(school)), sea: !from, entryName: board, entry: { lat: segs[0].path[0][1], lng: segs[0].path[0][0] }, segs });
    const gl = { lat: segs[segs.length - 1].path[segs[segs.length - 1].path.length - 1][1], lng: segs[segs.length - 1].path[segs[segs.length - 1].path.length - 1][0] };
    const d = Math.hypot((lat - gl.lat) * 111000, (lng - gl.lng) * 91000);
    const gCenter = { lat: (lat + gl.lat) / 2, lng: (lng + gl.lng) / 2 };
    const gR = Math.round(Math.min(1500, Math.max(500, d / 2 + 400)) / 50) * 50;
    const sCenter = from ? { lat: bl.lat, lng: bl.lng } : null;
    // 鉄道の通り道を含む範囲の地表（標高タイル z12）
    const all = [...segs.flatMap((x) => x.path), [lng, lat] as [number, number], ...(from ? [] : [[TAKESHIBA.entry.lng, TAKESHIBA.entry.lat] as [number, number]])];
    const pad = 0.02;
    const bb = { w: Math.min(...all.map((c) => c[0])) - pad, e: Math.max(...all.map((c) => c[0])) + pad, s: Math.min(...all.map((c) => c[1])) - pad, n: Math.max(...all.map((c) => c[1])) + pad };
    status(`${schoolName}のまわりのデータを読み込んでいます…（初めての場所は1分ほどかかります）`);
    [goal, start, dem] = await Promise.all([
      areaAt(gCenter, gR, (m) => log(`${goalSt}: ${m}`)),
      sCenter ? areaAt(sCenter, 450, (m) => log(`${board}: ${m}`)) : loadBaked('./data/takeshiba.json', log),
      loadDemGrid(bb, log).catch(() => null),
    ]);
  }
  if (!goal || !start) throw new Error('エリアのデータを読み込めません');
  for (const a of [goal, start]) { try { await applyN02(a, log); } catch (e) { log(`N02 SKIP ${(e as Error).message}`); } }
  // 世界座標は目標側（到着駅と学校）のエリアに合わせ、高さは 2 エリアの低いほうの地盤を 0 にする
  const frame = goal.frame;
  const worldMin = Math.min(goal.dem.min, start.dem.min);
  const [tx, tz] = frame.project(start.center.lat, start.center.lng);
  const areas: AreaIn[] = [
    { key: 'start', data: start, offset: new THREE.Vector3(tx, 0, tz) },
    { key: 'goal', data: goal, offset: new THREE.Vector3(0, 0, 0) },
  ];
  const [sx, sz] = frame.project(lat, lng);
  const gs = stationLL(n02, goalSt);
  const sbLat = gs ? gs.lat : goal.center.lat, sbLng = gs ? gs.lng : goal.center.lng;
  const [bx, bz] = frame.project(sbLat, sbLng);
  const target: Target = {
    school: { name: school.n, ward: wardOf(school.a), kind: school.k, address: school.a, en: school.e ?? '', addressEn: school.ea ?? '', lat, lng, x: sx, z: sz, idx: Math.max(0, wide.schools.findIndex((s) => s.n === school.n)) },
    station: { name: `${goalSt}駅`, lat: sbLat, lng: sbLng, x: bx, z: bz, lines: gs?.lines ?? [] },
  };
  status('道のりを組み立てています…');
  const journey = buildJourney(frame, worldMin, areas, dem, n02, [sx, sz], sc, sc.sea ? wide.walknet : null);
  // 4 つの層を重ねて、学校から入口までの「薄い筋」を探す
  const corridor = buildCorridor(frame, wide, journey.ground, [sx, sz], [journey.entry.x, journey.entry.z]);
  status('3D を組み立てています…');
  film?.dispose();
  const [w, h] = SIZES[quality];
  film = new Film(canvas, frame, areas, wide, target, journey, corridor, worldMin, { plateau: !!goal.plateau, mall: !!goal.mall, gsiRoads: !!goal.gsiRoads }, { w, h });
  film.hudMode = captureMode ? 'full' : 'panel';
  status('学校の空中写真を読み込んでいます…');
  film.aerial = await loadAerial(lat, lng).catch(() => null);
  film.prepareDash();
  const pub = sc.published[0];
  credits = [
    '出典：国土地理院（標高タイル・道路中心線・ベクトルタイルの建築物を加工して作成）',
    ...(journey.walknet ? ['出典：「歩行空間ネットワークデータ（大門駅周辺）」（国土交通省、G空間情報センター）を加工して作成'] : []),
    `3D都市モデル（Project PLATEAU）（国土交通省）を加工して作成（建築物${goal.mall ? '・地下街' : ''}）`,
    ...(goal.osm !== undefined && !goal.plateau ? ['© OpenStreetMap contributors（ODbL）'] : []),
    '出典：国土数値情報（鉄道データ・駅別乗降客数データ・学校データ）（国土交通省）を加工して作成',
    '出典：政府統計の総合窓口(e-Stat)「令和2年国勢調査」500mメッシュ（総務省統計局）を加工して作成',
    pub ? `六本木駅（大江戸線）の深さ ${pub.depth}m は東京都交通局の公表値です。ほかの地下鉄の深さは推定のため数値を出していません。` : '地下鉄の深さは路線ごとの推定のため数値を出していません。',
    '乗り継ぎは線路の長さと乗り換えの回数から選んだもので、時刻表や所要時間は使っていません。',
    '人の点・乗降客数の熱の山・4つの層を重ねた点数は実測ではなく見立て（SIM）です。',
    '駅の構内（改札・通路）のデータと時刻表は見つからなかったため、ホームは推定の箱で描き、時計は --:-- のままにしています。',
  ];
  $('#credits-list').innerHTML = credits.map((c) => `<li>${esc(c)}</li>`).join('');
  status('音を作っています…');
  soundtrack = holdAudio(cutAudio(await renderSoundtrack(), film.skip), film.holdStart(), film.hold[1]);
  document.title = `${MAP_SERVICE.name} — ${sc.school}`;
  current = { school: schoolName, from };
  showRoute(sc, journey.total, goalSt);
  buildPhaseList();
  preparing = false;
  status('');
  tNow = 0;
  seekEl.max = String(dur());
  film.render(0);
  updatePanel(true);
  return film;
}

/** 飛ばす区間（出発駅から入るときの 37〜46 秒）を音からも抜く。つなぎ目は 30ms で重ねる */
function cutAudio(buf: AudioBuffer, skip: [number, number] | null): AudioBuffer {
  if (!skip) return buf;
  const r = buf.sampleRate, a = Math.floor(skip[0] * r), b = Math.floor(skip[1] * r), x = Math.floor(0.03 * r);
  const out = new AudioBuffer({ length: buf.length - (b - a), numberOfChannels: buf.numberOfChannels, sampleRate: r });
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const s = buf.getChannelData(ch), o = out.getChannelData(ch);
    o.set(s.subarray(0, a));
    o.set(s.subarray(b), a);
    for (let i = 0; i < x && a - x + i >= 0; i++) { const f = i / x; o[a - x + i] = s[a - x + i] * (1 - f) + s[b - x + i] * f; }
  }
  return out;
}

/** 学校紹介を延ばした区間の音：止める直前の 2 秒をくり返して差し込む（つなぎ目は 50ms で重ねる） */
function holdAudio(buf: AudioBuffer, at: number, len: number): AudioBuffer {
  const r = buf.sampleRate, a = Math.floor(at * r), n = Math.floor(len * r), seg = Math.floor(2 * r), x = Math.floor(0.05 * r);
  const out = new AudioBuffer({ length: buf.length + n, numberOfChannels: buf.numberOfChannels, sampleRate: r });
  for (let ch = 0; ch < buf.numberOfChannels; ch++) {
    const s = buf.getChannelData(ch), o = out.getChannelData(ch);
    o.set(s.subarray(0, a));
    for (let i = 0; i < n; i++) {
      const p = i % seg, v = s[a - seg + p] ?? 0;
      const f = p < x ? p / x : 1;
      o[a + i] = p < x ? v * f + (s[a - x + p] ?? 0) * (1 - f) : v;
    }
    o.set(s.subarray(a), a + n);
  }
  return out;
}

// ---------------- 左パネル ----------------
function showRoute(sc: Scenario, total: number, goalSt: string) {
  const el = $('#mp-target');
  const lines = sc.legs.map((l) => `<li><b>${esc(l.ja)}</b> ${esc(l.from.n)} → ${esc(l.to.n)}</li>`).join('');
  el.innerHTML = `<div class="tgt-kicker">TARGET LOCK // SCHOOL</div>
    <div class="tgt-name">${esc(sc.school)}</div>
    <div class="tgt-sub">${sc.sea ? '入口 竹芝（東京湾から上陸）→ 歩いて大門駅' : `出発 ${esc(sc.entry.ja)}`} ／ 到着 ${esc(goalSt)}駅 ／ 道のり ${(total / 1000).toFixed(1)}km</div>
    <ol class="tgt-lines">${lines}</ol>`;
  el.hidden = false;
}

function buildPhaseList() {
  const ol = $('#phase-list');
  const f = film;
  ol.innerHTML = PHASES.map((p) => {
    const skipped = f?.skip && p.from >= f.skip[0] && p.from < f.skip[1];
    const at = f ? f.playT(p.from) : p.from;
    const name = f ? f.phaseName(p.key, p.name) : p.name;
    return skipped ? '' : `<li><button type="button" data-t="${at}" data-key="${p.key}"><span class="ph-name">${name}</span><span class="ph-t">${fmt(at)}</span></button></li>`;
  }).join('');
}
$('#phase-list').addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest('button[data-t]') as HTMLElement | null;
  if (!b || !film) return;
  seekTo(+b.dataset.t! + 0.05);
});

let panelTick = 0;
function updatePanel(force = false) {
  if (!film?.last || (!force && panelTick++ % 4)) return;
  const f = film.last;
  const key = phaseAt(film.storyT(tNow)).key;
  document.querySelectorAll<HTMLElement>('#phase-list button').forEach((b) => b.classList.toggle('on', b.dataset.key === key));
  $('#mp-phase').textContent = `${f.phase}  //  OP ${f.op}  //  VISION ${f.vision}`;
  $('#mp-tel').textContent = ['JST --:--:--', ...f.tel, `${f.scale.kind} ${Math.round(f.scale.value)} M (${f.scale.note})`, `RNG ${f.cam.rng >= 10000 ? (f.cam.rng / 1000).toFixed(1) + 'KM' : Math.round(f.cam.rng) + 'M'}  TILT ${Math.round(f.cam.tilt)}°  HDG ${String(Math.round(((f.cam.hdg % 360) + 360) % 360)).padStart(3, '0')}°`].join('\n');
  $('#mp-wp').innerHTML = f.waypoints.map((w) => `<li class="${w.status === 'LOCK' ? 'wp-lock' : w.status === 'CLEAR' ? 'wp-clear' : ''}"><span>${esc(w.label)}</span><small>${esc(w.jp ?? '')}</small><em>${w.status}</em></li>`).join('');
  $('#mp-rx').textContent = f.rx ? `■ RX  ${f.rx}` : '';
  $('#mp-src').textContent = f.src.join('\n');
}

// ---------------- 再生 ----------------
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
function ensureAudio() {
  if (!actx) {
    actx = new AudioContext();
    gain = actx.createGain();
    gain.connect(actx.destination);
    recDest = actx.createMediaStreamDestination();
    gain.connect(recDest);
  }
  gain!.gain.value = muted ? 0 : 1;
  return actx;
}
function startAudio(at: number) {
  stopAudio();
  if (!soundtrack) return;
  const ctx = ensureAudio();
  src = ctx.createBufferSource();
  src.buffer = soundtrack;
  src.connect(gain!);
  src.start(0, Math.min(at, soundtrack.duration - 0.01));
}
function stopAudio() { try { src?.stop(); } catch { /* 既に止まっている */ } src = null; }

async function play(from = tNow) {
  if (!film) return;
  if (freeCam) setFree(false);
  if (from >= dur() - 0.05) from = 0;
  const ctx = ensureAudio();
  await ctx.resume();
  startAudio(from);
  t0 = ctx.currentTime - from;
  playing = true;
  document.body.classList.add('playing');
  $('#btn-play').textContent = '❚❚ 一時停止';
}
function pause() {
  playing = false;
  stopAudio();
  document.body.classList.remove('playing');
  $('#btn-play').textContent = '▶ 再生';
}
function seekTo(t: number) {
  tNow = Math.min(Math.max(0, t), dur() - 1e-3);
  if (playing) play(tNow); else { film?.render(tNow); updatePanel(true); }
  seekEl.value = String(tNow);
  $('#time').textContent = `${fmt(tNow)} / ${fmt(dur())}`;
}

const seekEl = $<HTMLInputElement>('#seek');
function loop() {
  if (film && playing && actx) {
    tNow = actx.currentTime - t0;
    if (tNow >= dur()) { tNow = dur() - 1e-3; pause(); finishRecording(); }
    film.render(tNow);
    seekEl.value = String(tNow);
    $('#time').textContent = `${fmt(tNow)} / ${fmt(dur())}`;
    updatePanel();
  } else if (film && freeCam) {
    controls?.update();
    film.render(tNow);
    updatePanel();
  }
  requestAnimationFrame(loop);
}

seekEl.max = String(DURATION);
seekEl.step = String(1 / FPS);
seekEl.addEventListener('input', () => seekTo(+seekEl.value));
$('#btn-play').addEventListener('click', () => (playing ? pause() : play()));
$('#btn-mute').addEventListener('click', () => {
  muted = !muted;
  if (gain) gain.gain.value = muted ? 0 : 1;
  $('#btn-mute').textContent = muted ? '音：オフ' : '音：オン';
});
$('#btn-share').addEventListener('click', async () => {
  const url = shareUrl();
  await navigator.clipboard?.writeText(url).catch(() => {});
  status('共有リンクをコピーしました');
  setTimeout(() => status(''), 2000);
});
const qSel = $<HTMLSelectElement>('#quality');
qSel.value = quality;
qSel.addEventListener('change', () => {
  quality = qSel.value as Q;
  localStorage.setItem('tsm-quality', quality);
  const [w, h] = SIZES[quality];
  film?.setSize(w, h);
  film?.render(tNow);
});
addEventListener('keydown', (e) => {
  if ((e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else play(); }
});

// ---------------- 自由カメラ（一時停止して、ドラッグで回す・右ドラッグで動かす・ホイールで寄る） ----------------
let controls: OrbitControls | null = null;
function setFree(on: boolean) {
  if (!film) return;
  freeCam = on;
  $('#btn-free').setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('free', on);
  if (on) {
    pause();
    const c = film.cameraNow();
    controls?.dispose();
    controls = new OrbitControls(film.camera, canvas);
    controls.target.copy(c.target);
    controls.screenSpacePanning = false;
    controls.maxDistance = 200000;
    controls.minDistance = 20;
    controls.enableDamping = true;
    controls.update();
    film.free = { pos: film.camera.position, target: controls.target };
    status('自由カメラ：ドラッグで回す／右ドラッグで動かす／ホイールで寄る。再生ボタンで映像にもどります');
    setTimeout(() => status(''), 4000);
  } else {
    controls?.dispose();
    controls = null;
    film.free = null;
    film.render(tNow);
  }
}
$('#btn-free').addEventListener('click', () => setFree(!freeCam));

// ---------------- 書き出し（ブラウザで実時間録画。計器も映像に入れる） ----------------
let rec: MediaRecorder | null = null;
let chunks: Blob[] = [];
$('#btn-rec').addEventListener('click', async () => {
  if (!film) return;
  if (rec) { pause(); finishRecording(); return; }
  if (typeof MediaRecorder === 'undefined') { status('このブラウザは動画書き出しに対応していません'); return; }
  ensureAudio();
  film.hudMode = 'full';
  const stream = canvas.captureStream(FPS);
  recDest!.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
  const mime = ['video/mp4;codecs=avc1.640028,mp4a.40.2', 'video/mp4', 'video/webm;codecs=vp9,opus', 'video/webm'].find((m) => MediaRecorder.isTypeSupported(m)) ?? '';
  chunks = [];
  rec = new MediaRecorder(stream, { mimeType: mime || undefined, videoBitsPerSecond: 16_000_000 });
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.start(500);
  $('#btn-rec').textContent = '■ 書き出し中（押すと停止）';
  document.body.classList.add('rec');
  play(0);
});
function finishRecording() {
  const r = rec;
  if (!r) return;
  rec = null;
  r.onstop = () => {
    const type = (r.mimeType || 'video/webm').split(';')[0];
    const a = $<HTMLAnchorElement>('#download');
    a.href = URL.createObjectURL(new Blob(chunks, { type }));
    a.download = `${MAP_SERVICE.slug}.${type.includes('mp4') ? 'mp4' : 'webm'}`;
    a.hidden = false;
  };
  r.stop();
  if (film) film.hudMode = 'panel';
  $('#btn-rec').textContent = '● 動画書き出し';
  document.body.classList.remove('rec');
}

// ---------------- 検索：中学校名・出発駅（どちらも入力すると候補が出る） ----------------
interface Item { name: string; sub: string; value: string }
class Combo {
  picked: Item | null = null;
  private hits: Item[] = [];
  private active = -1;
  constructor(readonly input: HTMLInputElement, private list: HTMLUListElement, private search: (q: string) => Promise<Item[]>, private empty: (q: string) => string) {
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
        this.choose(this.hits[this.active]);
      } else if (e.key === 'Escape') this.close();
    });
    list.addEventListener('pointerdown', (e) => {
      const li = (e.target as HTMLElement).closest('li[data-i]') as HTMLElement | null;
      if (!li) return;
      e.preventDefault();
      this.choose(this.hits[+li.dataset.i!]);
    });
  }
  set(v: string) { this.input.value = v; this.picked = v ? { name: v, sub: '', value: v } : null; this.close(); }
  private async update() {
    const q = this.input.value;
    const hits = await this.search(q).catch(() => [] as Item[]);
    if (q !== this.input.value) return;
    this.hits = hits;
    this.active = -1;
    this.render(q.trim() ? this.empty(q.trim()) : '');
  }
  private render(empty = '') {
    const l = this.list;
    if (!this.hits.length) {
      l.innerHTML = empty ? `<li class="empty">${esc(empty)}</li>` : '';
      l.hidden = !empty;
    } else {
      l.innerHTML = this.hits.map((h, i) => `<li role="option" data-i="${i}" aria-selected="${i === this.active}"><span>${esc(h.name)}</span><small>${esc(h.sub)}</small></li>`).join('');
      l.hidden = false;
    }
    this.input.setAttribute('aria-expanded', String(!l.hidden));
  }
  close() { this.list.hidden = true; this.input.setAttribute('aria-expanded', 'false'); }
  private choose(h: Item) { this.picked = h; this.input.value = h.name; this.close(); }
  /** 候補を選んでいなくても、入力から 1 つに決まればそれ */
  async resolve(): Promise<Item | null> {
    if (this.picked && this.picked.name === this.input.value) return this.picked;
    const q = this.input.value.trim();
    if (!q) return null;
    const hits = await this.search(q);
    const exact = hits.find((h) => norm(h.name) === norm(q) || norm(h.value) === norm(q));
    if (exact || hits.length === 1) return exact ?? hits[0];
    this.hits = hits; this.active = -1; this.render(this.empty(q)); this.input.focus();
    return null;
  }
}

const schoolCombo = new Combo($<HTMLInputElement>('#q-school'), $<HTMLUListElement>('#q-school-list'), async (q) => {
  const all = await loadSchools();
  return searchSchools(all, q).map((s: School) => ({ name: s.n, sub: s.a.replace(/[0-9０-９].*$/, ''), value: s.n }));
}, (q) => `「${q}」に合う東京都内の中学校が見つかりません`);

let stationIndex: { n: string; key: string; lines: string[] }[] | null = null;
async function stations() {
  if (stationIndex) return stationIndex;
  const d = await loadN02();
  const m = new Map<string, { n: string; key: string; lines: Set<string> }>();
  for (const s of d?.stations ?? []) {
    if (!inTokyo({ lat: s.c[1], lng: s.c[0] })) continue;
    const e = m.get(s.n) ?? m.set(s.n, { n: s.n, key: norm(s.n), lines: new Set() }).get(s.n)!;
    const sw = subwayInfo(s.l, s.o);
    e.lines.add(sw ? sw.name : /旅客鉄道/.test(s.o) ? `JR${s.l}` : s.l);
  }
  stationIndex = [...m.values()].map((x) => ({ n: x.n, key: x.key, lines: [...x.lines] }));
  return stationIndex;
}
const fromCombo = new Combo($<HTMLInputElement>('#q-from'), $<HTMLUListElement>('#q-from-list'), async (q) => {
  const k = norm(q.replace(/駅$/, ''));
  if (!k) return [];
  const list = await stations();
  const hit = list.map((s) => ({ s, sc: s.key === k ? 100 : s.key.startsWith(k) ? 80 : s.key.includes(k) ? 50 : 0 })).filter((x) => x.sc).sort((a, b) => b.sc - a.sc || a.s.n.length - b.s.n.length).slice(0, 8);
  return hit.map(({ s }) => ({ name: `${s.n}駅`, sub: s.lines.slice(0, 3).join('・') + (s.lines.length > 3 ? ' ほか' : ''), value: s.n }));
}, (q) => `「${q}」という駅が東京都内に見つかりません`);

async function generate(school: string, from: string) {
  if (busy) return;
  busy = true;
  pause();
  if (freeCam) setFree(false);
  $('#map-form').classList.add('busy');
  $('#hint').hidden = true;
  try {
    await prepare({ school, from });
    updateUrl();
    await play(0);
  } catch (e) {
    preparing = false;
    status(`作れませんでした：${(e as Error).message}`);
  } finally {
    busy = false;
    $('#map-form').classList.remove('busy');
  }
}

$('#map-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const s = await schoolCombo.resolve().catch(() => null);
  if (!s) { status(schoolCombo.input.value.trim() ? '中学校を候補から選んでください' : 'あなたの中学校名を入力してください'); return; }
  let from = '';
  if (fromCombo.input.value.trim()) {
    const f = await fromCombo.resolve().catch(() => null);
    if (!f) { status('出発駅を候補から選んでください'); return; }
    from = f.value;
  }
  generate(s.value, from);
});
$('#map-demo').addEventListener('click', () => { schoolCombo.set(SCENARIO.school); fromCombo.set(''); generate(SCENARIO.school, ''); });

// ---------------- 共有 URL（?school=学校名&from=出発駅） ----------------
function shareUrl() {
  const url = new URL(location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('school', current.school);
  if (current.from) url.searchParams.set('from', current.from);
  return url.toString();
}
function updateUrl() { try { history.replaceState(null, '', shareUrl()); } catch { /* sandbox など */ } }

// ---------------- 書き出しモード（Remotion 用。TOKYO SCHOOL ROUTE と同じ合図） ----------------
if (captureMode) {
  document.body.classList.add('capture');
  let ready: Promise<number> | null = null;
  const go = () => (ready ??= document.fonts.ready.then(() => prepare({ school: params.get('school') ?? undefined, from: params.get('from') ?? undefined })).then(() => dur()));
  addEventListener('message', async (e) => {
    const m = e.data as { type?: string; t?: number; id?: number };
    const reply = (x: object) => (e.source as Window | null)?.postMessage(x, '*');
    if (m?.type === 'briefing:hello') {
      try { reply({ type: 'briefing:ready', duration: await go() }); } catch (err) { reply({ type: 'briefing:error', message: (err as Error).message }); }
    } else if (m?.type === 'briefing:seek') {
      await go();
      film!.render(m.t ?? 0);
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      reply({ type: 'briefing:seeked', id: m.id });
    } else if (m?.type === 'briefing:audio') {
      await go();
      reply({ type: 'briefing:audio', id: m.id, wav: encodeWav(soundtrack!) });
    }
  });
  go().then((d) => window.parent !== window && window.parent.postMessage({ type: 'briefing:ready', duration: d }, '*')).catch((e) => status(String(e)));
} else {
  loadWide(() => {}).catch(() => {});
  loadSchools().catch(() => {});
  buildPhaseList();
  // 共有リンクから開いたときは、入力欄を埋めて読み込みまで済ませる（音は再生ボタンで）
  const ps = params.get('school');
  if (ps) {
    schoolCombo.set(ps);
    fromCombo.set(params.get('from') ? `${params.get('from')}駅` : '');
    busy = true;
    $('#hint').hidden = true;
    prepare({ school: ps, from: params.get('from') ?? '' })
      .then(() => status('準備ができました。「▶ 再生」で始まります'))
      .catch((e) => { preparing = false; status(`作れませんでした：${(e as Error).message}`); })
      .finally(() => { busy = false; });
  }
  requestAnimationFrame(loop);
}

// デバッグ・自動テスト用
(window as unknown as Record<string, unknown>).__map = { prepare, render: (t: number) => film?.render(t), get film() { return film; }, get DURATION() { return dur(); } };
