// 学校と駅のエリア読み込み中の進み具合パネル。各データの取得状況と経過時間を表示する。
type State = 'wait' | 'run' | 'done' | 'skip';
interface Step { id: string; label: string; state: State; detail: string; t0: number; t1: number }

const STEPS: [string, string][] = [
  ['school', '学校を検索'],
  ['station', '駅を探す（国土数値情報）'],
  ['dem', '標高（国土地理院）'],
  ['plateau', '建物の3Dモデル（PLATEAU）'],
  ['road', '道路（国土地理院 道路中心線）'],
  ['osm', '歩道・駅の出口・校門（OpenStreetMap）'],
  ['mall', '地下街（PLATEAU）'],
  ['build', '3D表示を生成'],
];

export class LoadPanel {
  private steps: Step[] = [];
  private t0 = 0;
  private timer = 0;
  private name = '';
  private cached = false;
  constructor(private el: HTMLElement) {}

  start(name: string) {
    this.name = name;
    this.cached = false;
    this.t0 = performance.now();
    this.steps = STEPS.map(([id, label]) => ({ id, label, state: 'wait', detail: '', t0: 0, t1: 0 }));
    this.set('school', 'run');
    this.el.hidden = false;
    clearInterval(this.timer);
    this.timer = window.setInterval(() => this.render(), 500);
    this.render();
  }
  get active() { return !this.el.hidden; }

  setName(name: string) { this.name = name; this.set('school', 'done'); this.set('station', 'done'); }
  /** 学校・駅の検索結果を表示 */
  found(id: 'school' | 'station', detail: string) {
    this.set(id, 'done', detail);
    if (id === 'school') this.set('station', 'run');
  }

  private set(id: string, state: State, detail?: string) {
    const s = this.steps.find((x) => x.id === id);
    if (!s) return;
    if (state === 'run' && s.state === 'wait') s.t0 = performance.now();
    if ((state === 'done' || state === 'skip') && s.state !== 'done' && s.state !== 'skip') {
      if (!s.t0) s.t0 = performance.now();
      s.t1 = performance.now();
    }
    if (s.state === 'done' && state !== 'done') return; // 完了したものは戻さない
    s.state = state;
    if (detail != null) s.detail = detail;
    this.render();
  }

  /** HUD ログの 1 行を受け取り、該当する手順の状態を更新 */
  onLog(m: string) {
    let x: RegExpMatchArray | null;
    if (m.includes('CACHE HIT')) {
      this.cached = true;
      for (const id of ['dem', 'plateau', 'road', 'osm', 'mall']) this.set(id, 'done', '保存済みデータ');
      this.set('build', 'run');
    } else if (m.includes('FETCH GSI DEM')) this.set('dem', 'run');
    else if (m.includes('DEM ELEV')) this.set('dem', 'done');
    else if (m.includes('DEM UNAVAILABLE')) this.set('dem', 'skip', '取得できず（平らな地面で代用）');
    else if (m.startsWith('PLATEAU //')) this.set('plateau', 'run');
    else if ((x = m.match(/^GSI ROADS (\d+)/))) this.set('road', +x[1] ? 'done' : 'skip', +x[1] ? `${x[1]} 本` : 'データなし');
    else if (m.startsWith('GSI ROADS UNAVAILABLE')) this.set('road', 'skip', '取得できず');
    else if ((x = m.match(/^PLATEAU DECODE (\d+)\/(\d+)/))) this.set('plateau', 'run', `${x[1]} / ${x[2]} タイル`);
    else if (m.startsWith('PLATEAU READY')) this.set('plateau', 'done', (m.match(/(\d+) BUILDINGS/)?.[1] ?? '') + ' 棟');
    else if (/PLATEAU FAILED|PLATEAU: NO/.test(m)) this.set('plateau', 'skip', '対象外（OpenStreetMap の建物で代用）');
    else if (m.startsWith('FETCH OSM')) { this.set('osm', 'run'); this.set('road', 'run'); }
    else if ((x = m.match(/^QUERY (\S+)(?: \(RETRY (\d+)\))?/))) this.set('osm', 'run', x[2] ? `再試行 ${x[2]} 回目（${x[1]}）` : `問い合わせ中（${x[1]}）`);
    else if ((x = m.match(/^BUSY \d+ \/\/ WAIT (\d+)s/))) this.set('osm', 'run', `サーバー混雑のため ${x[1]} 秒待って再試行`);
    else if ((x = m.match(/^LINK ERROR .* WAIT (\d+)s/))) this.set('osm', 'run', `接続できず ${x[1]} 秒後に再試行`);
    else if (m.startsWith('OSM ELEMENTS')) this.set('osm', 'done');
    else if (m.startsWith('OSM TIMEOUT')) this.set('osm', 'skip', '混雑のため省略（道路は国土地理院で表示。裏で取り直し）');
    else if (m.startsWith('OSM UNAVAILABLE')) this.set('osm', 'skip', '取得できず省略（建物・鉄道は表示）');
    else if (m.startsWith('PLATEAU UNDERGROUND MALL //')) this.set('mall', 'run');
    else if ((x = m.match(/^UNDERGROUND DECODE (\d+)\/(\d+)/))) this.set('mall', 'run', `${x[1]} / ${x[2]} タイル`);
    else if (m.startsWith('UNDERGROUND READY')) this.set('mall', 'done');
    else if (m.startsWith('UNDERGROUND MALL FAILED')) this.set('mall', 'skip', '取得できず');
    else if (m.startsWith('BLDG ')) this.set('build', 'run');
    else if (m.includes(' READY // ')) {
      const mall = this.steps.find((s) => s.id === 'mall')!;
      if (mall.state === 'wait') this.set('mall', 'skip', 'このエリアにはデータなし');
      this.set('build', 'done');
    }
  }

  done() {
    clearInterval(this.timer);
    this.el.hidden = true;
  }
  fail(msg: string) {
    clearInterval(this.timer);
    this.render(msg);
  }

  private render(error?: string) {
    const now = performance.now();
    const sec = (ms: number) => `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)}秒`;
    const icon: Record<State, string> = { wait: '・', run: '▶', done: '✓', skip: '－' };
    const rows = this.steps.map((s) => {
      const t = s.state === 'run' ? sec(now - s.t0) : s.t1 ? sec(s.t1 - s.t0) : '';
      return `<li class="${s.state}"><span class="i">${icon[s.state]}</span><span class="l">${s.label}</span><span class="d">${esc(s.detail)}</span><span class="t">${t}</span></li>`;
    }).join('');
    const total = now - this.t0;
    const note = error
      ? `<div class="err">${esc(error)}</div>`
      : this.cached
        ? '<div class="note">保存済みのデータを使っています</div>'
        : `<div class="note">はじめての場所は30秒〜1分ほどかかります。一度読み込んだ場所は、次から保存済みデータですぐ表示します。</div>`;
    this.el.innerHTML = `<div class="head"><span>${esc(this.name || '読み込み中')}</span><span>経過 ${sec(total)}</span></div><ul>${rows}</ul>${note}`;
  }
}

function esc(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
}
