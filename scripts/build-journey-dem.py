"""TOKYO SCHOOL MAP の道のり（竹芝〜渋谷）の地表の標高グリッドを、国土地理院 標高タイル（dem_png z14）から作る。
地下鉄の深さ（地表からの深さ）を、実際の地表の高さから測って置くために使う。
使い方: python3 scripts/build-journey-dem.py public/static/dem-journey.json
出典: 国土地理院 標高タイル（dem_png）
"""
import io, json, math, sys, time, urllib.request
import numpy as np
from PIL import Image

Z = 14
W, E, S, N = 139.690, 139.775, 35.640, 35.682
STEP = 4  # ピクセルを 4 つおきに間引く（z14 で約 1 ピクセル 7.5m → 約 30m 間隔）


def tile(lat, lng):
    n = 2 ** Z
    return (lng + 180) / 360 * n, (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n


def fetch(x, y):
    for i in range(4):
        try:
            with urllib.request.urlopen(f'https://cyberjapandata.gsi.go.jp/xyz/dem_png/{Z}/{x}/{y}.png', timeout=30) as r:
                return np.asarray(Image.open(io.BytesIO(r.read())).convert('RGB'), dtype=np.int64)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None
            time.sleep(2)
    raise RuntimeError((x, y))


x0, y0 = map(int, map(math.floor, tile(N, W)))
x1, y1 = map(int, map(math.floor, tile(S, E)))
g = np.zeros(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256))
for ty in range(y0, y1 + 1):
    for tx in range(x0, x1 + 1):
        img = fetch(tx, ty)
        if img is None:
            continue
        v = img[..., 0] * 65536 + img[..., 1] * 256 + img[..., 2]
        h = np.where(v < 2 ** 23, v * 0.01, (v - 2 ** 24) * 0.01)
        h = np.where(v == 2 ** 23, 0.0, h)
        g[(ty - y0) * 256:(ty - y0 + 1) * 256, (tx - x0) * 256:(tx - x0 + 1) * 256] = h
g = g[::STEP, ::STEP]
n = 2 ** Z
lng0 = x0 / n * 360 - 180
lng1 = (x1 + 1) / n * 360 - 180
lat0 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * y0 / n))))
lat1 = math.degrees(math.atan(math.sinh(math.pi * (1 - 2 * (y1 + 1) / n))))
json.dump({'source': '国土地理院 標高タイル（dem_png z14）を加工して作成', 'north': lat0, 'south': lat1, 'west': lng0, 'east': lng1,
           'rows': g.shape[0], 'cols': g.shape[1], 'h': [round(float(v), 1) for v in g.ravel()]},
          open(sys.argv[1], 'w'), separators=(',', ':'))
print(g.shape, g.min(), g.max())
