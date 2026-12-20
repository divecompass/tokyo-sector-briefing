"""国土地理院 ベクトルタイル（experimental_bvmap z16）の建物を、竹芝〜渋谷のまわりで集めて「建物の点」にする。
1 棟 = 重心（経緯度を 0.00001 度単位の整数）と面積（m²）。TOKYO SCHOOL MAP の「4 つを重ねる」の建物の層に使う。
使い方: python3 scripts/build-structures.py public/static/structures-journey.json
要: pip install mapbox-vector-tile
"""
import json, math, sys, urllib.request, concurrent.futures as cf
import mapbox_vector_tile as mvt

WEST, EAST, SOUTH, NORTH = 139.680, 139.790, 35.640, 35.693
Z = 16

def tile_xy(lat, lng):
    n = 2 ** Z
    x = int((lng + 180) / 360 * n)
    y = int((1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n)
    return x, y

def tile_lnglat(x, y):
    n = 2 ** Z
    lng = x / n * 360 - 180
    lat = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y / n))))
    return lng, lat

def fetch(xy):
    x, y = xy
    url = f'https://cyberjapandata.gsi.go.jp/xyz/experimental_bvmap/{Z}/{x}/{y}.pbf'
    try:
        with urllib.request.urlopen(url, timeout=60) as r:
            return xy, r.read()
    except Exception:
        return xy, None

def main(out):
    x0, y1 = tile_xy(SOUTH, WEST)
    x1, y0 = tile_xy(NORTH, EAST)
    tiles = [(x, y) for x in range(x0, x1 + 1) for y in range(y0, y1 + 1)]
    pts = []
    with cf.ThreadPoolExecutor(8) as ex:
        for (x, y), buf in ex.map(fetch, tiles):
            if not buf:
                continue
            d = mvt.decode(buf, default_options={'y_coord_down': True})
            b = d.get('building')
            if not b:
                continue
            ext = b.get('extent', 4096)
            lw, ln = tile_lnglat(x, y)
            le, ls = tile_lnglat(x + 1, y + 1)
            for f in b['features']:
                g = f['geometry']
                polys = [g['coordinates']] if g['type'] == 'Polygon' else g['coordinates'] if g['type'] == 'MultiPolygon' else []
                for poly in polys:
                    ring = poly[0]
                    if len(ring) < 3:
                        continue
                    # 面積と重心（タイル座標 → m）
                    mx = (le - lw) / ext * 111320 * math.cos(math.radians(ln))
                    my = (ln - ls) / ext * 110950
                    a = cx = cy = 0.0
                    for i in range(len(ring)):
                        (px, py), (qx, qy) = ring[i], ring[(i + 1) % len(ring)]
                        c = px * qy - qx * py
                        a += c; cx += (px + qx) * c; cy += (py + qy) * c
                    if abs(a) < 1e-9:
                        continue
                    cx /= 3 * a; cy /= 3 * a
                    area = abs(a) / 2 * mx * my
                    if not (0 <= cx <= ext and 0 <= cy <= ext):
                        continue
                    lng = lw + (le - lw) * cx / ext
                    lat = ln + (ls - ln) * cy / ext
                    if WEST <= lng <= EAST and SOUTH <= lat <= NORTH:
                        pts.append((round(lng * 1e5), round(lat * 1e5), min(65535, round(area))))
    pts.sort()
    flat = [v for p in pts for v in p]
    json.dump({'source': '国土地理院 ベクトルタイル（建物）を加工して作成', 'bbox': [WEST, SOUTH, EAST, NORTH], 'unit': 1e-5, 'count': len(pts), 'p': flat}, open(out, 'w'), separators=(',', ':'))
    print(len(tiles), 'tiles', len(pts), 'buildings')

if __name__ == '__main__':
    main(sys.argv[1])
