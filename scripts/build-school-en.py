"""中学校の一覧（schools-jhs-tokyo.json）に英語名・英語住所・郵便番号を足す。

使い方: python3 scripts/build-school-en.py public/static/schools-jhs-tokyo.json
  - 郵便番号と地名・市区町村の読みは jpostcode-data（日本郵便の郵便番号データを JSON にしたもの,
    https://github.com/kufu/jpostcode-data）から取る。学校の住所と同じ住所の事業所番号があればそれを使う
  - 地名にない部分の読みは pykakasi の自動ローマ字（読み違いがありうる）
  - 読みを直したい学校は public/static/school-en-fix.json に {"学校名": {"e": "...", "ea": "..."}} で書く
出力フィールド: e=英語名（「中学校」などを除いた本体）, ek=種別の英語, ea=英語住所, z=郵便番号
"""
import json, re, sys, unicodedata, urllib.request
import pykakasi

dst = sys.argv[1]
KK = pykakasi.kakasi()
KANJI_NUM = {'一': 1, '二': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9, '十': 10}


def roma(kana_or_kanji: str) -> str:
    """ヘボン式。長音は書かない（トウキョウ→tokyo）"""
    s = ''.join(x['hepburn'] for x in KK.convert(kana_or_kanji))
    s = s.replace('ou', 'o').replace('uu', 'u').replace('oo', 'o')
    return s


def cap(s: str) -> str:
    return '-'.join(w[:1].upper() + w[1:] for w in s.split('-'))


# ---- 郵便番号データ（東京都） ----
post = []
for p in range(100, 210):
    try:
        with urllib.request.urlopen(f'https://raw.githubusercontent.com/kufu/jpostcode-data/master/data/json/{p}.json') as r:
            d = json.load(r)
    except Exception:
        continue
    for k, v in d.items():
        for x in (v if isinstance(v, list) else [v]):
            if x['prefecture'] == '東京都':
                post.append(x)
print(len(post), 'postal rows')

N = lambda s: unicodedata.normalize('NFKC', s or '').replace('−', '-').replace('ー', '-') if s else ''


def street_key(s: str) -> str:
    """「4丁目4-25」「４丁目４−２５」「4-4-25」を 4-4-25 にそろえる"""
    s = N(s)
    s = re.sub(r'([一二三四五六七八九十]+)丁目', lambda m: str(sum(KANJI_NUM[c] for c in m.group(1))) + '-', s)
    s = re.sub(r'丁目|番地の?|番|の', '-', s).replace('号', '')
    return re.sub(r'-+', '-', s).strip('-')


cities = {}   # 渋谷区 -> シブヤク
towns = {}    # (city, town) -> (kana, zip)
words = {}    # 地名の漢字 -> カナ（学校名の読みに使う）
offices = {}  # (city, town, street) -> zip
for x in post:
    city, town = N(x['city']), re.sub(r'（.*', '', N(x['town']))
    cities[city] = N(x['city_kana'])
    if x['office_name']:
        offices[(city, town, street_key(x['street'] or ''))] = x['postcode']
        continue
    tk = re.sub(r'\(.*', '', N(x['town_kana']))
    if town and (city, town) not in towns:
        towns[(city, town)] = (tk, x['postcode'])
    if town and len(town) >= 2 and re.fullmatch(r'[\u4e00-\u9fff]+', town):
        words.setdefault(town, tk)
    if (city, '') not in towns:
        towns[(city, '')] = ('', x['postcode'][:3] + '0000')

SUFFIX = {'中学校': 'Junior High School', '中等部': 'Junior High School', '中学': 'Junior High School',
          '中等教育学校': 'Secondary School', '義務教育学校': 'Compulsory Education School'}


def city_en(city: str) -> tuple[str, str]:
    """渋谷区 -> ('Shibuya', 'Shibuya-ku')。郡はとる"""
    kana = cities.get(city, '')
    c = re.sub(r'^.*郡', '', city)
    if '郡' in city:
        kana = kana.split('グン', 1)[-1]
    for kj, ks, en in (('区', 'ク', 'ku'), ('市', 'シ', 'shi'), ('町', 'マチ', 'machi'), ('町', 'チョウ', 'cho'), ('村', 'ムラ', 'mura'), ('村', 'ソン', 'son')):
        if c.endswith(kj) and kana.endswith(ks):
            base = cap(roma(kana[: -len(ks)]))
            return base, f'{base}-{en}'
    base = cap(roma(kana or c))
    return base, base


for city in list(cities):
    base_kj = re.sub(r'^.*郡', '', city)[:-1]
    if len(base_kj) >= 2:
        k = cities[city].split('グン', 1)[-1]
        words.setdefault(base_kj, k[:-1] if k.endswith(('ク', 'シ')) else k[:-2] if k.endswith(('マチ', 'ムラ', 'ソン')) else k[:-3] if k.endswith('チョウ') else k)


def name_en(name: str, city: str) -> tuple[str, str]:
    core = re.sub(r'^(.{1,5}?[区市町村]立|都立|国立|私立)', '', name)
    kind = ''
    for s in sorted(SUFFIX, key=len, reverse=True):
        if core.endswith(s):
            core, kind = core[: -len(s)], SUFFIX[s]
            break
    if not kind:
        kind = 'Junior High School'
    # 学院・学園・大学・附属・女子・第〇 の前で区切る
    parts = [p for p in re.split(r'(東京|学院|学園|大学|附属|女子|高等学校|第[一二三四五六七八九十]+|分校)', core) if p]
    out = []
    for p in parts:
        if re.fullmatch(r'第[一二三四五六七八九十]+', p):
            v = p[1:]
            n = (KANJI_NUM[v[0]] if v[0] != '十' else 1) * (10 if '十' in v and v[0] != '十' else 1) if '十' in v else KANJI_NUM[v]
            if '十' in v and not v.endswith('十'):
                n = n + KANJI_NUM[v[-1]]
            if not out:
                out.append(city_en(city)[0])
            out.append(f'No. {n}')
            continue
        while p:
            hit = next((w for w in sorted(words, key=len, reverse=True) if p.startswith(w)), None)
            if hit:
                out.append(cap(roma(words[hit]))); p = p[len(hit):]
            else:
                m = re.match(r'[^\u4e00-\u9fff]+|[\u4e00-\u9fff]+', p)
                seg = m.group(0); p = p[len(seg):]
                # 残りの漢字に地名が含まれていれば、そこまでを切る
                cut = next((i for i in range(1, len(seg)) if any(seg[i:].startswith(w) for w in words)), None)
                if cut:
                    p = seg[cut:] + p; seg = seg[:cut]
                out.append(cap(roma(seg)))
    return ' '.join(o for o in out if o), kind


def addr_en(addr: str) -> tuple[str, str]:
    a = N(addr)
    city = next((c for c in sorted(cities, key=len, reverse=True) if a.startswith(c)), None)
    if not city:
        return '', ''
    rest = a[len(city):]
    m = re.match(r'(.*?)([一二三四五六七八九十]+丁目.*|\d.*)?$', rest)
    town, num = (m.group(1), m.group(2) or '') if m else (rest, '')
    town = town.strip()
    num = street_key(num)
    _, city_full = city_en(city)
    tk, z = towns.get((city, town), ('', None)) if town else ('', None)
    if not z:
        z = towns.get((city, ''), ('', ''))[1]
    zo = offices.get((city, town, num))
    if zo:
        z = zo
    town_en = cap(roma(tk or town)) if town else ''
    head = ' '.join(x for x in (num, town_en) if x)
    zip_s = f' {z[:3]}-{z[3:]}' if z else ''
    return f'{head}, {city_full}, Tokyo{zip_s}, Japan'.lstrip(', '), (f'{z[:3]}-{z[3:]}' if z else '')


try:
    fix = json.load(open(dst.replace('schools-jhs-tokyo.json', 'school-en-fix.json'), encoding='utf-8'))
except FileNotFoundError:
    fix = {}
data = json.load(open(dst, encoding='utf-8'))
for s in data['schools']:
    city = next((c for c in sorted(cities, key=len, reverse=True) if s['a'].startswith(c)), '')
    s['e'], s['ek'] = name_en(s['n'], city)
    s['ea'], s['z'] = addr_en(s['a'])
    for k, v in fix.get(s['n'], {}).items():
        s[k] = v
data['sourceEn'] = '郵便番号: 日本郵便 郵便番号データ（jpostcode-data）／ 英語名・英語住所の読みは地名データと自動ローマ字'
json.dump(data, open(dst, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
for s in data['schools'][::40]:
    print(s['n'], '|', s['e'], '|', s['ea'])
