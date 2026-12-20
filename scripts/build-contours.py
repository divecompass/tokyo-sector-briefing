"""国土地理院 標高タイル（dem_png）から、関東の等高線（線分）を作る。TOKYO SCHOOL MAP の冒頭スキャン用。
使い方: python3 scripts/build-contours.py public/static/contours-kanto.json
出典: 国土地理院 標高タイル（dem_png, 基盤地図情報 数値標高モデルから作成）
レシピ01「平野を細かく、山を間引く」: 0〜60m は 5m ごと、60〜120m は 10m ごと、120〜500m は 50m ごと、500m より上は 100m ごと。
25m の倍数（主線）と海岸線（0m）は major=1 として明るく描く。
"""
import base64, io, json, math, sys, time, urllib.request
import numpy as np
from PIL import Image

Z = 9
W, E, S, N = 138.6, 140.9, 34.85, 36.9
ORIGIN = (35.681236, 139.767125)  # 東京駅。アプリ側で対象エリアの原点へずらす


def tile_xy(lat, lng):
    n = 2 ** Z
    x = (lng + 180) / 360 * n
    y = (1 - math.log(math.tan(math.radians(lat)) + 1 / math.cos(math.radians(lat))) / math.pi) / 2 * n
    return x, y


def fetch(x, y):
    url = f'https://cyberjapandata.gsi.go.jp/xyz/dem_png/{Z}/{x}/{y}.png'
    for i in range(4):
        try:
            with urllib.request.urlopen(url, timeout=30) as r:
                return np.asarray(Image.open(io.BytesIO(r.read())).convert('RGB'), dtype=np.int64)
        except urllib.error.HTTPError as e:
            if e.code == 404:
                return None  # 海だけのタイル
            time.sleep(2 * (i + 1))
        except Exception:
            time.sleep(2 * (i + 1))
    raise RuntimeError(url)


x0, y0 = map(int, map(math.floor, tile_xy(N, W)))
x1, y1 = map(int, map(math.floor, tile_xy(S, E)))
tw, th = x1 - x0 + 1, y1 - y0 + 1
grid = np.full((th * 256, tw * 256), -5.0)
for ty in range(y0, y1 + 1):
    for tx in range(x0, x1 + 1):
        img = fetch(tx, ty)
        if img is None:
            continue
        v = img[..., 0] * 65536 + img[..., 1] * 256 + img[..., 2]
        h = np.where(v < 2 ** 23, v * 0.01, (v - 2 ** 24) * 0.01)
        h = np.where(v == 2 ** 23, -5.0, h)  # 無効値（海）
        grid[(ty - y0) * 256:(ty - y0 + 1) * 256, (tx - x0) * 256:(tx - x0 + 1) * 256] = h
print('grid', grid.shape, 'max', grid.max())

# ピクセル中心 → 緯度経度 → 東京駅原点のローカル m（geo.ts の LocalFrame と同じ式）
n = 2 ** Z
px = (np.arange(grid.shape[1]) + 0.5) / 256 + x0
py = (np.arange(grid.shape[0]) + 0.5) / 256 + y0
lng = px / n * 360 - 180
lat = np.degrees(np.arctan(np.sinh(np.pi * (1 - 2 * py / n))))
phi = math.radians(ORIGIN[0])
my = 111132.92 - 559.82 * math.cos(2 * phi) + 1.175 * math.cos(4 * phi)
mx = 111412.84 * math.cos(phi) - 93.5 * math.cos(3 * phi)
X = (lng - ORIGIN[1]) * mx
Zc = -(lat - ORIGIN[0]) * my

levels = [0.0] + list(range(5, 61, 5)) + list(range(70, 121, 10)) + list(range(150, 501, 50)) + list(range(600, int(grid.max()) + 1, 100))

# marching squares の場合分け（角: a=左上 b=右上 c=右下 d=左下、辺: 0=上 1=右 2=下 3=左）
CASES = {1: [(3, 2)], 2: [(2, 1)], 3: [(3, 1)], 4: [(0, 1)], 5: [(3, 0), (2, 1)], 6: [(0, 2)], 7: [(3, 0)],
         8: [(3, 0)], 9: [(0, 2)], 10: [(0, 1), (3, 2)], 11: [(0, 1)], 12: [(3, 1)], 13: [(2, 1)], 14: [(3, 2)]}

a, b, c, d = grid[:-1, :-1], grid[:-1, 1:], grid[1:, 1:], grid[1:, :-1]
xs, xe = X[:-1], X[1:]
zs, ze = Zc[:-1], Zc[1:]
out, meta = [], []
for lv in levels:
    k = (a > lv) * 8 + (b > lv) * 4 + (c > lv) * 2 + (d > lv) * 1
    segs = []
    for case, pairs in CASES.items():
        jj, ii = np.nonzero(k == case)
        if not len(jj):
            continue
        A, B, C, D = a[jj, ii], b[jj, ii], c[jj, ii], d[jj, ii]
        x_l, x_r, z_t, z_b = xs[ii], xe[ii], zs[jj], ze[jj]
        f = lambda p, q: np.clip((lv - p) / np.where(q - p == 0, 1e-9, q - p), 0, 1)
        edge = {0: (x_l + (x_r - x_l) * f(A, B), z_t), 1: (x_r, z_t + (z_b - z_t) * f(B, C)),
                2: (x_l + (x_r - x_l) * f(D, C), z_b), 3: (x_l, z_t + (z_b - z_t) * f(A, D))}
        for e1, e2 in pairs:
            segs.append(np.stack([edge[e1][0], edge[e1][1], edge[e2][0], edge[e2][1]], 1))
    if not segs:
        continue
    s = np.concatenate(segs)
    q = np.round(s / 10).astype(np.int16)  # 10m 単位
    out.append(q)
    meta.append({'h': lv, 'major': int(lv == 0 or lv % 25 == 0), 'n': int(len(q))})
    print(lv, len(q))

data = np.concatenate(out).ravel()
json.dump({'source': '国土地理院 標高タイル（dem_png）z9 を加工して作成', 'origin': {'lat': ORIGIN[0], 'lng': ORIGIN[1]}, 'unit': 10,
           'levels': meta, 'segments': int(sum(m['n'] for m in meta)),
           'data': base64.b64encode(data.astype('<i2').tobytes()).decode()},
          open(sys.argv[1], 'w'), separators=(',', ':'))
print('total segments', sum(m['n'] for m in meta))
