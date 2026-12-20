// TOKYO SCHOOL MAP：オープンデータだけで描く「SF 作戦ブリーフィング」風の学校マップ映像。
// TOKYO SCHOOL ROUTE とデータ・コード（学校一覧・鉄道・人口・PLATEAU・通学路探索）を共有し、サービスとしては別ページ。
import '../style.css';
import './map.css';
import { loadBaked, loadArea, type AreaData } from '../data';
import { applyN02, nearestStation, findStation } from '../rail';
import { searchSchools, loadAccess, type School } from '../schools';
import { cacheGet, cachePut } from '../cache';
import { LocalFrame } from '../geo';
import { planRoute } from '../route';
import { PRESETS } from '../sequence';
import { encodeWav } from '../audio';
import { MAP_SERVICE } from '../service';
import { loadWide, wardOf } from './datasets';
import { Film } from './film';
import { renderSoundtrack } from './audio';
import { DURATION, FPS, phaseAt } from './timeline';
import type { Target } from './scene';

const $ = <T extends HTMLElement = HTMLElement>(s: string) => document.querySelector(s) as T;
const params = new URLSearchParams(location.search);
const captureMode = params.has('capture');
export const DEMO_SCHOOL = '渋谷区立鉢山中学校';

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

// ---------------- 対象（学校 → 最寄り駅 → エリア） ----------------
async function resolve(school: School, schools: School[], log: (m: string) => void) {
  const access = await loadAccess(school.n);
  const near = { lat: school.c[1], lng: school.c[0] };
  const hit = (access ? await findStation(access.station, near) : null) ?? (await nearestStation(near));
  if (!hit) throw new Error('近くの駅が見つかりません');
  const d = Math.hypot((near.lat - hit.lat) * 111000, (near.lng - hit.lng) * 91000);
  if (d > 2600) throw new Error('2.6km 以内に駅がありません');
  // 同梱の 5 エリアに学校と駅の両方が入っていれば、それを使う（すぐ表示できる）
  let data: AreaData | null = null;
  for (const p of PRESETS) {
    const f = new LocalFrame(p.center);
    const inside = (lat: number, lng: number) => { const [x, z] = f.project(lat, lng); return Math.abs(x) < p.radius - 40 && Math.abs(z) < p.radius - 40; };
    if (inside(near.lat, near.lng) && inside(hit.lat, hit.lng)) { data = await loadBaked(`./data/${p.key}.json`, log); if (data) { log(`BAKED SECTOR ${p.sector}`); break; } }
  }
  if (!data) {
    const center = { lat: (near.lat + hit.lat) / 2, lng: (near.lng + hit.lng) / 2 };
    const radius = Math.round(Math.min(1500, Math.max(600, d / 2 + 450)) / 50) * 50;
    const hitc = await cacheGet(center.lat, center.lng, radius);
    if (hitc) { data = hitc.data; log('CACHE HIT'); }
    else {
      data = await loadArea(center, radius, log);
      cachePut(`map:${school.n}`, data).catch(() => {});
    }
  }
  try { await applyN02(data, log); } catch (e) { log(`N02 SKIP ${(e as Error).message}`); }
  const [sx, sz] = data.frame.project(near.lat, near.lng);
  const [tx, tz] = data.frame.project(hit.lat, hit.lng);
  const target: Target = {
    school: { name: school.n, ward: wardOf(school.a), kind: school.k, address: school.a, lat: near.lat, lng: near.lng, x: sx, z: sz, idx: Math.max(0, schools.findIndex((s) => s.n === school.n)) },
    station: { name: hit.name, lat: hit.lat, lng: hit.lng, x: tx, z: tz, lines: hit.lines },
  };
  const acc = access ? { source: access.source, points: access.points.map((p) => { const [x, z] = data!.frame.project(p.lat, p.lng); return { ...p, x, z }; }) } : null;
  const plan = planRoute(data, [tx, tz], [sx, sz], acc);
  return { data, target, plan, access };
}

async function prepare(name: string) {
  const log = (m: string) => status(m);
  status('データを読み込んでいます…');
  const wide = await loadWide(log);
  const school = wide.schools.find((s) => s.n === name);
  if (!school) throw new Error(`「${name}」が学校一覧にありません`);
  const r = await resolve(school, wide.schools, log);
  status('3D を組み立てています…');
  film?.dispose();
  const [w, h] = SIZES[quality];
  film = new Film(canvas, r.data, wide, r.target, r.plan, { plateau: !!r.data.plateau, mall: !!r.data.mall, gsiRoads: !!r.data.gsiRoads, access: r.access?.source }, { w, h });
  film.prepareDash();
  credits = [
    '出典：国土地理院（標高タイル' + (r.data.gsiRoads ? '・道路中心線' : '') + 'を加工して作成）',
    r.data.plateau ? `3D都市モデル（Project PLATEAU）（国土交通省）を加工して作成${r.data.mall ? '（建築物・地下街）' : ''}` : '',
    '出典：国土数値情報（鉄道データ・駅別乗降客数データ・学校データ）（国土交通省）を加工して作成',
    '出典：政府統計の総合窓口(e-Stat)「令和2年国勢調査」500mメッシュ（総務省統計局）を加工して作成',
    `© OpenStreetMap contributors（${r.data.plateau ? '' : '建物・'}道路・歩道・駅の出口・地下通路）`,
    r.access ? `道順：${r.access.source}` : '',
    '人の点・乗降客数の熱の山は実測ではなく見立て（SIM）です。地下鉄の深さは推定のため数値を出していません。',
  ].filter(Boolean);
  $('#credits-list').innerHTML = credits.map((c) => `<li>${c.replace(/</g, '&lt;')}</li>`).join('');
  status('音を作っています…');
  soundtrack = await renderSoundtrack();
  document.title = `${MAP_SERVICE.name} — ${name}`;
  history.replaceState(null, '', `?school=${encodeURIComponent(name)}${captureMode ? '&capture=1' : ''}`);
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
$('#btn-pick').addEventListener('click', () => { pause(); $('#intro').hidden = false; });
$('#end-replay').addEventListener('click', () => { $('#endcard').hidden = true; play(0); });
$('#end-pick').addEventListener('click', () => { $('#endcard').hidden = true; $('#intro').hidden = false; });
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

// ---------------- 学校の選択（TOKYO SCHOOL ROUTE と同じ一覧） ----------------
const qIn = $<HTMLInputElement>('#map-q');
const qList = $<HTMLUListElement>('#map-list');
let picked: School | null = null;
qIn.addEventListener('input', async () => {
  picked = null;
  const { schools } = await loadWide(() => {});
  const hits = qIn.value.trim() ? searchSchools(schools, qIn.value) : [];
  qList.innerHTML = '';
  for (const h of hits) {
    const li = document.createElement('li');
    li.role = 'option';
    li.innerHTML = `<b></b><small></small>`;
    li.querySelector('b')!.textContent = h.n;
    li.querySelector('small')!.textContent = h.a;
    li.addEventListener('mousedown', (e) => { e.preventDefault(); picked = h; qIn.value = h.n; qList.hidden = true; });
    qList.appendChild(li);
  }
  qList.hidden = !hits.length;
});
qIn.addEventListener('blur', () => setTimeout(() => (qList.hidden = true), 150));

async function start(name: string) {
  $('#intro').hidden = true;
  $('#endcard').hidden = true;
  pause();
  try {
    await prepare(name);
    await play(0);
  } catch (e) {
    status(`読み込みに失敗しました：${(e as Error).message}`);
    $('#intro').hidden = false;
  }
}
$('#map-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const { schools } = await loadWide(() => {});
  const name = picked?.n ?? schools.find((s) => s.n === qIn.value.trim())?.n;
  if (!name) { $('#map-msg').textContent = '候補の中から学校を選んでください'; return; }
  $('#map-msg').textContent = '';
  start(name);
});
$('#map-demo').addEventListener('click', () => start(DEMO_SCHOOL));
const shared = params.get('school');
if (shared && !captureMode) {
  $('#map-demo').textContent = `▶ ${shared} のブリーフィングを再生`;
  $('#map-demo').replaceWith($('#map-demo').cloneNode(true));
  $('#map-demo').addEventListener('click', () => start(shared));
}

// ---------------- 書き出しモード（Remotion 用。TOKYO SCHOOL ROUTE と同じ合図） ----------------
if (captureMode) {
  document.body.classList.add('capture');
  $('#intro').hidden = true;
  let ready: Promise<number> | null = null;
  const go = () => (ready ??= document.fonts.ready.then(() => prepare(shared ?? DEMO_SCHOOL)).then(() => DURATION));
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
