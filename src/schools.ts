// 東京都の中学校一覧（国土数値情報 学校データ P29 令和5年度から作った同梱ファイル）。
// 学校名は地図検索サービスではなく、この一覧から決める（別の学校に化けないようにするため）。

/** e=英語名（「中学校」などを除いた本体）, ek=種別の英語, ea=英語住所, z=郵便番号（scripts/build-school-en.py） */
export interface School { n: string; a: string; k: string; c: [number, number]; e?: string; ek?: string; ea?: string; z?: string }
interface SchoolFile { source: string; schools: School[] }

let cache: Promise<School[]> | null = null;
export function loadSchools(): Promise<School[]> {
  cache ??= fetch(new URL('./static/schools-jhs-tokyo.json', document.baseURI))
    .then((r) => (r.ok ? (r.json() as Promise<SchoolFile>) : Promise.reject(new Error('学校一覧を読み込めませんでした'))))
    .then((d) => d.schools);
  cache.catch(() => (cache = null));
  return cache;
}

/** 表記ゆれを吸収（全角半角・空白・ヶ/ケ・旧字の一部） */
export function norm(s: string) {
  return s
    .normalize('NFKC')
    .replace(/\s+/g, '')
    .replace(/[ヶケヵカ]/g, 'ケ')
    .replace(/[・･]/g, '')
    .toLowerCase();
}
/** 「中学校」「中学」「中等部」などの語尾を外した核の部分 */
function core(s: string) {
  return s.replace(/(中学校|中等教育学校|義務教育学校|中学|中等部|中学部|学校)$/, '');
}
/** 「世田谷区立」「都立」などの頭を外す */
function stripOwner(s: string) {
  return s.replace(/^(.{1,5}?[区市町村都]立|国立|私立)/, '');
}

export interface SchoolHit extends School { score: number }

/** 入力に合う中学校を、合っている順に返す */
export function searchSchools(list: School[], query: string, limit = 8): SchoolHit[] {
  const q = norm(query);
  if (!q) return [];
  const qc = core(stripOwner(q));
  const hits: SchoolHit[] = [];
  for (const s of list) {
    const n = norm(s.n);
    const bare = stripOwner(n);
    let score = 0;
    if (n === q || bare === q) score = 100;
    else if (core(bare) === qc && qc) score = 95;
    else if (bare.startsWith(q) || n.startsWith(q)) score = 80;
    else if (n.includes(q)) score = 60;
    else if (qc.length >= 2 && n.includes(qc)) score = 45;
    else if (q.length >= 2 && norm(s.a).includes(q)) score = 20; // 区や町名でも探せる
    if (score) hits.push({ ...s, score });
  }
  hits.sort((a, b) => b.score - a.score || a.n.length - b.n.length || a.n.localeCompare(b.n, 'ja'));
  return hits.slice(0, limit);
}

/** 生成ボタンを押したとき：候補を選ばずに押しても、1校に決まるならその学校 */
export function decideSchool(hits: SchoolHit[]): SchoolHit | null {
  if (!hits.length) return null;
  if (hits.length === 1) return hits[0];
  const [a, b] = hits;
  if (a.score >= 95 && b.score < a.score) return a;
  return null;
}

/** 学校ごとに登録した道順（school-access.json）。学校の公式案内などで確かめたものだけ */
export interface SchoolAccess {
  station: string;
  source: string;
  points: Array<{ role?: 'exit' | 'gate'; name: string; lat: number; lng: number; bridge?: boolean }>;
}
let accessCache: Promise<Record<string, SchoolAccess>> | null = null;
export function loadAccess(name: string): Promise<SchoolAccess | null> {
  accessCache ??= fetch(new URL('./static/school-access.json', document.baseURI))
    .then((r) => (r.ok ? r.json() : { schools: {} }))
    .then((j: { schools: Record<string, SchoolAccess> }) => j.schools)
    .catch(() => ({}));
  return accessCache.then((m) => m[name] ?? null);
}
