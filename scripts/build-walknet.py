"""国土交通省「歩行空間ネットワークデータ」（G空間情報センター、東京都 大門駅周辺 2018年3月版仕様適用）を、
TOKYO SCHOOL MAP の徒歩区間（竹芝 → 大門）用の小さな JSON にする。
リンク = 経緯度の線（0.000001 度単位の整数）+ 構造種別 rt_struct（3=横断歩道 など）+ 幅員 width + 階層 floor。
使い方: python3 scripts/build-walknet.py daimonekilink.geojson daimoneki-node.geojson public/static/walknet-daimon.json
"""
import json, sys

def main(link_path, node_path, out):
    nodes = {f["properties"]["node_id"]: f["properties"] for f in json.load(open(node_path, encoding="utf-8"))["features"]}
    links = []
    for f in json.load(open(link_path, encoding='utf-8'))['features']:
        p, g = f['properties'], f['geometry']
        if g['type'] != 'LineString':
            continue
        a, b = nodes.get(p['start_id']), nodes.get(p['end_id'])
        fl = max((a or {}).get('floor') or 0, (b or {}).get('floor') or 0)
        links.append({'c': [v for xy in g['coordinates'] for v in (round(xy[0] * 1e6), round(xy[1] * 1e6))], 's': p.get('rt_struct'), 'w': p.get('width'), 'f': fl, 'r': p.get('route_type')})
    json.dump({'source': '歩行空間ネットワークデータ（国土交通省、G空間情報センター）を加工して作成', 'area': '東京都 大門駅周辺（2018年3月版仕様適用）', 'unit': 1e-6, 'links': links}, open(out, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    print(len(links), 'links')

if __name__ == '__main__':
    main(*sys.argv[1:4])
