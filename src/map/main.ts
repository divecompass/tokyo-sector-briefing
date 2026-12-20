// TOKYO SCHOOL MAP：オープンデータだけで描く「SF 作戦ブリーフィング」風の学校マップ映像。
// TOKYO SCHOOL ROUTE とデータ・コード（学校一覧・鉄道・人口・PLATEAU・通学路探索）を共有し、サービスとしては別ページ。
import '../style.css';
import './map.css';
import * as THREE from 'three';
import { loadBaked } from '../data';
import { applyN02, loadN02 } from '../rail';
import { encodeWav } from '../audio';
import { MAP_SERVICE } from '../service';
import { loadWide, wardOf } from './datasets';
import { Film } from './film';
import { renderSoundtrack } from './audio';
import { DURATION, FPS, phaseAt } from './timeline';
import type { Target } from './scene';
import { buildCorridor } from './corridor';
import { SCENARIO, buildJourney, type AreaIn, type DemGrid } from './journey';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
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
let t0 = 0; // 再生開始時の (音声時計 - 映像時刻)
let tNow = 0;
let muted = false;
let credits: string[] = [];

const status = (m: string) => { $('#status').textContent = m; };

function fit() {
  // 16:9 のまま画面に収める（レターボックス）
  const s = Math.min(innerWidth / 16, (innerHeight - (captureMode ? 0 : 0)) / 9);
  canvas.style.width = `${Math.floor(s * 16)}px`;
  canvas.style.height = `${Math.floor(s * 9)}px`;
}
addEventListener('resize', fit);
fit();

// ---------------- 道のり（竹芝 → 歩く → 地下鉄 → 地下街 → 青山学院中等部）----------------
async function prepare() {
  const log = (m: string) => status(m);
  status('データを読み込んでいます…');
  const wide = await loadWide(log);
  const school = wide.schools.find((s) => s.n === SCENARIO.school);
  if (!school) throw new Error(`「${SCENARIO.school}」が学校一覧にありません`);
  const [ao, tk, dem, n02] = await Promise.all([
    loadBaked('./data/aoyama.json', log), loadBaked('./data/takeshiba.json', log),
    fetch('./static/dem-journey.json').then((r) => (r.ok ? (r.json() as Promise<DemGrid>) : null)).catch(() => null),
    loadN02(),
  ]);
  if (!ao || !tk) throw new Error('同梱のエリアデータを読み込めません');
  for (const a of [ao, tk]) { try { await applyN02(a, log); } catch (e) { log(`N02 SKIP ${(e as Error).message}`); } }
  // 世界座標はターゲット側（渋谷・青山）のエリアに合わせ、高さは 2 エリアの低いほうの地盤を 0 にする
  const frame = ao.frame;
  const worldMin = Math.min(ao.dem.min, tk.dem.min);
  const [tx, tz] = frame.project(tk.center.lat, tk.center.lng);
  const areas: AreaIn[] = [
    { key: 'takeshiba', data: tk, offset: new THREE.Vector3(tx, 0, tz) },
    { key: 'aoyama', data: ao, offset: new THREE.Vector3(0, 0, 0) },
  ];
  const lat = school.c[1], lng = school.c[0];
  const [sx, sz] = frame.project(lat, lng);
  const sb = n02?.stations.find((x) => x.n === SCENARIO.legs[1].to.n && x.l === SCENARIO.legs[1].line);
  const sbLat = sb ? sb.c[1] : ao.center.lat, sbLng = sb ? sb.c[0] : ao.center.lng;
  const [bx, bz] = frame.project(sbLat, sbLng);
  const target: Target = {
    school: { name: school.n, ward: wardOf(school.a), kind: school.k, address: school.a, lat, lng, x: sx, z: sz, idx: Math.max(0, wide.schools.findIndex((s) => s.n === school.n)) },
    station: { name: `${SCENARIO.legs[1].to.n}駅`, lat: sbLat, lng: sbLng, x: bx, z: bz, lines: [SCENARIO.legs[1].line] },
  };
  status('道のりを組み立てています…');
  const journey = buildJourney(frame, worldMin, areas, dem, n02, [sx, sz], wide.walknet);
  // 4 つの層を重ねて、学校から竹芝までの「薄い筋」を探す
  const corridor = buildCorridor(frame, wide, journey.ground, [sx, sz], [journey.stops[0].p.x, journey.stops[0].p.z]);
  status('3D を組み立てています…');
  film?.dispose();
  const [w, h] = SIZES[quality];
  film = new Film(canvas, frame, areas, wide, target, journey, corridor, worldMin, { plateau: !!ao.plateau, mall: !!ao.mall, gsiRoads: !!ao.gsiRoads }, { w, h });
  film.prepareDash();
  credits = [
    '出典：国土地理院（標高タイル・道路中心線・ベクトルタイルの建築物を加工して作成）',
    ...(wide.walknet ? ['出典：「歩行空間ネットワークデータ（大門駅周辺）」（国土交通省、G空間情報センター）を加工して作成'] : []),
    `3D都市モデル（Project PLATEAU）（国土交通省）を加工して作成（建築物${ao.mall ? '・地下街' : ''}）`,
    '出典：国土数値情報（鉄道データ・駅別乗降客数データ・学校データ）（国土交通省）を加工して作成',
    '出典：政府統計の総合窓口(e-Stat)「令和2年国勢調査」500mメッシュ（総務省統計局）を加工して作成',
    `六本木駅（大江戸線）の深さ ${SCENARIO.published[0].depth}m は東京都交通局の公表値です。ほかの地下鉄の深さは推定のため数値を出していません。`,
    '人の点・乗降客数の熱の山・4つの層を重ねた点数は実測ではなく見立て（SIM）です。',
    '駅の構内（改札・通路）のデータと時刻表は見つからなかったため、ホームは推定の箱で描き、時計は --:-- のままにしています。',
  ];
  $('#credits-list').innerHTML = credits.map((c) => `<li>${c.replace(/</g, '&lt;')}</li>`).join('');
  status('音を作っています…');
  soundtrack = await renderSoundtrack();
  document.title = `${MAP_SERVICE.name} — ${SCENARIO.school}`;
  status('');
  tNow = 0;
  film.render(0);
  return film;
}

// ---------------- 再生 ----------------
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
  if (from >= DURATION - 0.05) from = 0;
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

const seekEl = $<HTMLInputElement>('#seek');
function loop() {
  if (film && playing && actx) {
    tNow = actx.currentTime - t0;
    if (tNow >= DURATION) { tNow = DURATION - 1e-3; pause(); finishRecording(); $('#endcard').hidden = false; }
    film.render(tNow);
    seekEl.value = String(tNow);
    const ph = phaseAt(tNow);
    $('#time').textContent = `${fmt(tNow)} / ${fmt(DURATION)}  ${ph.name}`;
  }
  requestAnimationFrame(loop);
}
const fmt = (t: number) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

seekEl.max = String(DURATION);
seekEl.step = String(1 / FPS);
seekEl.addEventListener('input', () => {
  tNow = +seekEl.value;
  if (playing) play(tNow); else film?.render(tNow);
  $('#time').textContent = `${fmt(tNow)} / ${fmt(DURATION)}  ${phaseAt(tNow).name}`;
});
$('#btn-play').addEventListener('click', () => (playing ? pause() : play()));
$('#btn-mute').addEventListener('click', () => {
  muted = !muted;
  if (gain) gain.gain.value = muted ? 0 : 1;
  $('#btn-mute').textContent = muted ? '音：オフ' : '音：オン';
});
$('#end-replay').addEventListener('click', () => { $('#endcard').hidden = true; play(0); });
$('#btn-share').addEventListener('click', async () => {
  await navigator.clipboard?.writeText(location.href).catch(() => {});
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
  if ((e.target as HTMLElement).tagName === 'INPUT' && (e.target as HTMLInputElement).type === 'text') return;
  if (e.key === ' ') { e.preventDefault(); if (playing) pause(); else play(); }
});

// ---------------- 書き出し（ブラウザで実時間録画） ----------------
let rec: MediaRecorder | null = null;
let chunks: Blob[] = [];
$('#btn-rec').addEventListener('click', async () => {
  if (!film) return;
  if (rec) { pause(); finishRecording(); return; }
  if (typeof MediaRecorder === 'undefined') { status('このブラウザは動画書き出しに対応していません'); return; }
  ensureAudio();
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
    $('#endcard').hidden = false;
  };
  r.stop();
  $('#btn-rec').textContent = '● 動画書き出し';
  document.body.classList.remove('rec');
}

async function start() {
  $('#intro').hidden = true;
  $('#endcard').hidden = true;
  pause();
  try {
    await prepare();
    await play(0);
  } catch (e) {
    status(`読み込みに失敗しました：${(e as Error).message}`);
    $('#intro').hidden = false;
  }
}
$('#map-demo').addEventListener('click', () => start());

// ---------------- 書き出しモード（Remotion 用。TOKYO SCHOOL ROUTE と同じ合図） ----------------
if (captureMode) {
  document.body.classList.add('capture');
  $('#intro').hidden = true;
  let ready: Promise<number> | null = null;
  const go = () => (ready ??= document.fonts.ready.then(() => prepare()).then(() => DURATION));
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
  requestAnimationFrame(loop);
}

// デバッグ・自動テスト用
(window as unknown as Record<string, unknown>).__map = { prepare, render: (t: number) => film?.render(t), get film() { return film; }, DURATION };
