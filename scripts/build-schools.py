"""国土数値情報 学校データ（P29, 2023年度, 東京都）から中学校の一覧を作る。
使い方: python3 scripts/build-schools.py P29-23_13.geojson public/static/schools-jhs-tokyo.json
出典: 国土数値情報（学校データ）（国土交通省）
"""
import json, sys, unicodedata

# P29_003 学校分類: 16002 中学校 / 16003 中等教育学校 / 16014 義務教育学校
KINDS = {'16002': '中学校', '16003': '中等教育学校', '16014': '義務教育学校'}
src, dst = sys.argv[1], sys.argv[2]
d = json.load(open(src, encoding='utf-8'))
out = []
for f in d['features']:
    p = f['properties']
    if p['P29_003'] not in KINDS:
        continue
    lng, lat = f['geometry']['coordinates']
    addr = unicodedata.normalize('NFKC', p['P29_005'] or '').replace('東京都', '', 1)
    out.append({'n': unicodedata.normalize('NFKC', p['P29_004']).strip(), 'a': addr,
                'k': KINDS[p['P29_003']], 'c': [round(lng, 6), round(lat, 6)]})
out.sort(key=lambda s: s['n'])
json.dump({'source': '国土数値情報（学校データ）令和5年度', 'schools': out}, open(dst, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'schools')
