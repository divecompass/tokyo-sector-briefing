"""国土数値情報 駅別乗降客数データ（S12, 令和6年度版＝2023年の値）から、東京周辺の駅ごとの乗降客数を作る。TOKYO SCHOOL MAP 用。
使い方: python3 scripts/build-ridership.py S12-24_NumberOfPassengers.geojson public/static/ridership-s12-tokyo.json
出典: 国土数値情報（駅別乗降客数データ）（国土交通省）
- S12_057 が 2023 年の乗降客数。重複コード S12_054=2 の行は他の行に含まれている（値 0）ので数えない。
- 同じ駅名で 600m 以内の行（JR・私鉄・地下鉄）は 1 駅にまとめ、乗降客数を合計する。位置は駅区間の中点の平均。
"""
import json, math, sys

W, E, S, N = 139.0, 140.0, 35.45, 35.92
d = json.load(open(sys.argv[1], encoding='utf-8'))
rows = []
for f in d['features']:
    p = f['properties']
    c = f['geometry']['coordinates']
    lng = sum(x for x, _ in c) / len(c)
    lat = sum(y for _, y in c) / len(c)
    if not (W <= lng <= E and S <= lat <= N):
        continue
    v = p.get('S12_057') or 0
    if p.get('S12_054') == 2:
        v = 0
    rows.append({'n': p['S12_001'], 'o': p['S12_002'], 'l': p['S12_003'], 'v': int(v), 'c': (lng, lat)})

groups = []
for r in rows:
    for g in groups:
        if g['n'] == r['n'] and math.hypot((g['c'][0] - r['c'][0]) * 91000, (g['c'][1] - r['c'][1]) * 111000) < 600:
            g['rows'].append(r)
            break
    else:
        groups.append({'n': r['n'], 'c': r['c'], 'rows': [r]})

out = []
for g in groups:
    v = sum(r['v'] for r in g['rows'])
    if v <= 0:
        continue
    lng = sum(r['c'][0] for r in g['rows']) / len(g['rows'])
    lat = sum(r['c'][1] for r in g['rows']) / len(g['rows'])
    out.append({'n': g['n'], 'v': v, 'ops': len({r['o'] for r in g['rows']}), 'c': [round(lng, 6), round(lat, 6)]})
out.sort(key=lambda s: -s['v'])
json.dump({'source': '国土数値情報（駅別乗降客数データ）令和6年度（2023年値）', 'year': 2023, 'stations': out},
          open(sys.argv[2], 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
print(len(out), 'stations; top', [(s['n'], s['v']) for s in out[:5]])
