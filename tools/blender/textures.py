"""构建时画好、随站点下载的两张贴图：青花釉面与叶片图集，纯 numpy 计算、结果可复现。

其余材质由 src/surface/paint.ts 在用户设备上现画，不在这里。这里只产出原始像素，压缩成 KTX2 由 tools/textures.mjs 完成。
数组约定：形状 (n, n, c)，第 0 行为 v=0（图像底部），与 Blender 的像素顺序一致。
"""
import math

import numpy as np

PI, TAU = math.pi, math.tau


# ---------------------------------------------------------------- 基础工具
def noise(n, cells, rng):
    """可平铺的平滑值噪声，0..1。"""
    g = rng.random((cells, cells)).astype(np.float32)
    t = np.arange(n) * cells / n
    i = t.astype(int)
    f = (t - i).astype(np.float32)
    f = f * f * (3 - 2 * f)
    a, b = g[i % cells], g[(i + 1) % cells]
    row = a * (1 - f)[:, None] + b * f[:, None]
    return row[:, i % cells] * (1 - f) + row[:, (i + 1) % cells] * f


def fbm(n, cells, octaves, rng, gain=.5):
    out, amp, total = np.zeros((n, n), np.float32), 1.0, 0.0
    for _ in range(octaves):
        if cells > n // 2:
            break
        out += noise(n, cells, rng) * amp
        total += amp
        amp *= gain
        cells *= 2
    return out / total


def grid(n):
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) / n
    return x, y


def step(a, b, v):
    t = np.clip((v - a) / (b - a), 0, 1)
    return t * t * (3 - 2 * t)


def mix(a, b, k):
    k = k[..., None] if np.ndim(k) == 2 and k.shape[-1] != 1 else k
    return np.asarray(a) * (1 - k) + np.asarray(b) * k


def rgb(hex_color):
    return np.array([int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)], np.float32)


# ---------------------------------------------------------------- 青花
def porcelain(n=1024):
    """青花釉面，圆周方向循环。v 0–.88 自足底到口沿：回纹线、莲瓣、缠枝花、深色肩带、口沿线；v > .9 为空白釉。"""
    rng = np.random.default_rng(23)
    x, y = grid(n)
    t = y / .88
    soft = lambda d, w: 1 - step(w * .6, w * 1.4, np.abs(d))
    ink = np.zeros((n, n))
    for z, w in ((.030, .006), (.050, .0025), (.262, .003), (.276, .0055), (.742, .0055), (.757, .0025), (.905, .004), (.985, .012)):
        ink = np.maximum(ink, soft(t - z, w))
    u = (x * 10) % 1 * 2 - 1                       # 十片莲瓣，双勾线 + 瓣心
    petal = .065 + .175 * (1 - np.abs(u) ** 2.4)
    inside = (t > .06) & (t < .25)
    ink = np.maximum(ink, soft(t - petal, .005) * inside)
    ink = np.maximum(ink, soft(t - petal + .030, .0022) * inside * (t > .075))
    ink = np.maximum(ink, .75 * (1 - step(.75, 1, ((u / .34) ** 2 + ((t - .125) / .042) ** 2))))
    vine = .51 + .085 * np.sin(TAU * 2 * x)        # 缠枝：一条主藤，波峰波谷各一朵花，藤侧小叶
    mid = (t > .29) & (t < .73)
    ink = np.maximum(ink, soft(t - vine, .0055) * mid)
    ratio = 1.15                                   # 贴图一周对应的弧长与高度之比，花才是圆的
    for k in range(4):
        cx, cz = (k * .5 + .25) / 2, .51 + (-.075 if k % 2 == 0 else .075)
        dx, dz = ((x - cx + .5) % 1 - .5) * ratio, t - cz
        d, a = np.hypot(dx, dz), np.arctan2(dz, dx)
        edge = .088 * (.80 + .22 * np.sqrt(np.abs(np.cos(3.5 * a))))
        ink = np.where(d < edge * 1.18, 0, ink)
        ink = np.maximum(ink, soft(d - edge, .0045))
        ink = np.maximum(ink, .62 * (1 - step(.80, .92, d / edge)) * step(.032, .040, d))
        ink = np.maximum(ink, 1 - step(.017, .022, d))
    for k in range(16):
        cx = (k + .5) / 16
        side = 1 if k % 2 else -1
        base = .51 + .085 * np.sin(TAU * 2 * cx)
        dx, dz = ((x - cx + .5) % 1 - .5) * ratio, t - base - side * .040
        p, q = dx * .55 + dz * side * .83, -dx * .83 + dz * side * .55
        ink = np.maximum(ink, .85 * (1 - step(.7, 1, (p / .034) ** 2 + (q / (.0125 * np.clip(1.2 - p / .05, .3, 2))) ** 2)))
    band = step(.772, .778, t) * (1 - step(.884, .890, t))      # 肩部深色带，留白如意头
    v = (x * 12) % 1 * 2 - 1
    ruyi = 1 - step(.78, .98, (v / .55) ** 2 + ((t - .828) / .030) ** 2)
    ink = np.maximum(ink * (1 - band), band * (1 - ruyi) * 1.1)
    ink = np.maximum(ink, band * .9 * (1 - step(.7, 1, (v / .2) ** 2 + ((t - .828) / .012) ** 2)))
    ink = np.clip(ink * (.86 + .22 * fbm(n, 24, 3, rng)), 0, 1) * (y < .885)      # 发色浓淡不匀
    glaze = mix(rgb('#f1f3ec'), rgb('#dfe8e6'), fbm(n, 5, 4, rng) * .6)
    blank = step(.89, .90, y)[..., None] if step(.89, .90, y).ndim == 2 else step(.89, .90, y)
    col = mix(glaze, rgb('#1d4691'), ink)
    col = col * (1 - blank) + (.94 + .06 * fbm(n, 9, 3, rng))[..., None] * blank
    return col


# ---------------------------------------------------------------- 叶片图集（带透明）
# 各单元的 uv 范围 (u0, v0, u1, v1)，建模脚本据此布置面片
CELLS = {
    'cluster': (0, 0, .5, .5), 'broad': (.5, 0, .75, .5), 'needle': (.75, 0, 1, .5),
    'frond': (0, .5, .5, .75), 'tuft': (.5, .5, 1, .75), 'flower': (.5, .75, 1, 1), 'fern': (0, .75, .375, 1),
    'white': (.42, .88, .46, .96),
}


def leaf_atlas(n=1024):
    rng = np.random.default_rng(20)
    col = np.zeros((n, n, 3), np.float32) + rgb('#4d7f2c')
    alpha = np.zeros((n, n), np.float32)
    nrm = np.zeros((n, n), np.float32)

    def leaf(cx, cy, ln, wd, a, tone, dark='#2f6a24', light='#a9d65a', bend=0.0, power=.8, rib=True, ink=.55):
        """一片叶：两侧明暗不同、带中脉和描边。单位为像素。"""
        r = int(ln + wd + 4)
        i0, i1, j0, j1 = max(0, int(cx) - r), min(n, int(cx) + r), max(0, int(cy) - r), min(n, int(cy) + r)
        if i1 <= i0 or j1 <= j0:
            return
        jj, ii = np.mgrid[j0:j1, i0:i1]
        dx, dy = ii + .5 - cx, jj + .5 - cy
        u = (dx * math.cos(a) + dy * math.sin(a)) / ln
        v = -dx * math.sin(a) + dy * math.cos(a) - bend * ln * u * u
        w = wd * np.clip(np.sin(PI * np.clip(u, 0, 1) ** power), 0, 1)
        m = (u > 0) & (u < 1) & (np.abs(v) <= w)
        if not m.any():
            return
        k = tone + .22 * np.sign(v[m]) * (.6 + .4 * np.abs(v[m]) / np.maximum(w[m], .5)) + .22 * u[m]
        c0 = mix(np.tile(rgb(dark), (k.size, 1)), rgb(light), np.clip(k, 0, 1)[:, None])
        if rib:
            c0 = np.where((np.abs(v[m]) < max(.7, wd * .06))[:, None], c0 * 1.25 + .05, c0)
        edge = (w[m] - np.abs(v[m])) < max(.9, wd * .09)
        c0 = np.where(edge[:, None], c0 * (1 - ink * .6), c0)
        ys, xs = jj[m], ii[m]
        col[ys, xs] = np.clip(c0, 0, 1)
        alpha[ys, xs] = 1
        nrm[ys, xs] = u[m]

    # 阔叶团：由暗到亮、由内到外叠约 150 片
    c, R = n * .25, n * .235
    count = 330
    for k in range(count):
        t = k / count
        a, d = rng.uniform(0, TAU), R * math.sqrt(rng.random()) * (.93 - .12 * t)
        x, y = c + d * math.cos(a), c + d * math.sin(a) * .95
        up = (y - c) / R * .28
        b, ln = a + rng.normal(0, .7), rng.uniform(32, 50)
        leaf(x - ln * .5 * math.cos(b), y - ln * .5 * math.sin(b), ln, rng.uniform(9, 14), b, -.05 + .62 * t + up + rng.uniform(-.1, .1))
    # 芭蕉类大叶：竖直一片
    leaf(n * .625, 4, n * .49, n * .078, PI / 2, .42, '#2c6d2a', '#8fcb4e', power=.72)
    j, i = np.mgrid[0:n // 2, n // 2:n * 3 // 4]
    vein = (np.abs(((j - np.abs(i - n * .625) * .9) / 22) % 1 - .5) < .07) & (alpha[0:n // 2, n // 2:n * 3 // 4] > 0)
    col[0:n // 2, n // 2:n * 3 // 4][vein] *= .78
    # 针叶 / 柏枝
    for k in range(420):
        t = k / 420
        y = rng.uniform(.02, .46) * n
        half = n * .115 * (1 - (y / n / .5) ** 2 * .75)
        x = n * .875 + rng.uniform(-1, 1) * half
        leaf(x, y, rng.uniform(26, 46), rng.uniform(4, 7), PI / 2 + (x / n - .875) * 5 + rng.normal(0, .25), .02 + .6 * t, '#1f5530', '#7fbf5c', rib=False, ink=.4)
    # 棕榈羽叶：主轴水平，两侧长羽片
    y0 = n * .625
    for layer in range(2):
        for k in range(46):
            t = (k + .5 * layer) / 46
            x = n * (.012 + .43 * t)
            ln = n * .108 * (.42 + .58 * math.sin(PI * min(1, .18 + t * .72))) * (1 - .35 * t ** 4)
            for s in (-1, 1):
                a = s * (1.12 - .72 * t) + rng.normal(0, .05)
                leaf(x, y0, ln * rng.uniform(.92, 1.08), n * .0075, a, .18 + .35 * layer + rng.uniform(-.1, .12), '#256a2c', '#a6d84f', bend=-s * .16, power=.62, rib=False)
    leaf(2, y0, n * .485, 4.5, 0, .85, '#8a8a3a', '#d8d47a', rib=False, ink=.2)
    # 草簇
    for k in range(70):
        t = k / 70
        x = n * (.75 + rng.normal(0, .075))
        x = min(max(x, n * .53), n * .97)
        leaf(x, n * .5 + 1, n * rng.uniform(.10, .235), rng.uniform(3.5, 6.5), PI / 2 - (x / n - .75) * 3.2 + rng.normal(0, .16), .15 + .6 * t, '#4d8a2c', '#d3e66c', bend=rng.normal(0, .1), power=.5, rib=False, ink=.35)
    # 野花簇
    for k in range(34):
        x = min(max(n * (.75 + rng.normal(0, .085)), n * .54), n * .96)
        leaf(x, n * .75 + 1, n * rng.uniform(.07, .17), rng.uniform(3, 5), PI / 2 - (x / n - .75) * 2.6 + rng.normal(0, .2), .2 + .5 * k / 34, '#4d8a2c', '#c4de62', power=.5, rib=False, ink=.35)
    petals = (('#fff7ea', '#ffffff'), ('#ee6f8e', '#ffc0cf'), ('#f7b733', '#ffe58a'), ('#8d79dc', '#cfc4ff'), ('#fff7ea', '#ffffff'), ('#f08a3c', '#ffd08a'))
    for k in range(16):
        x, y = n * rng.uniform(.56, .94), n * rng.uniform(.83, .965)
        leaf(x, n * .75, y - n * .75, 2, PI / 2, .3, rib=False)
        p = petals[k % 6]
        r = rng.uniform(17, 25)
        for q in range(6):
            leaf(x, y, r, r * .42, TAU * q / 6 + k, .6, p[0], p[1], rib=False, ink=.3)
        leaf(x - 6, y, 12, 6, 0, .8, '#d08a1c', '#ffd84a', rib=False, ink=.2)
    # 蕨叶（盆栽细叶）
    for k in range(20):
        t = k / 20
        for s in (-1, 1):
            leaf(n * .1875, n * (.755 + .21 * t), n * .15 * math.sin(PI * (.2 + .72 * (1 - t))) + 6, n * .011, PI / 2 - s * (1.15 - .5 * t), .3 + .3 * rng.random(), power=.7)
    leaf(n * .1875, n * .752, n * .235, 4, PI / 2, .7, rib=False)
    u0, v0, u1, v1 = (round(v * n) for v in CELLS['white'])
    col[v0 - 12:v1 + 12, u0 - 12:u1 + 12] = 1
    alpha[v0 - 12:v1 + 12, u0 - 12:u1 + 12] = 1
    # 把颜色向透明区扩散，避免 mipmap 带出杂色边
    known, fill = alpha > 0, col.copy()
    for _ in range(12):
        s, w = np.zeros_like(fill), np.zeros_like(alpha)
        for d, ax in ((1, 0), (-1, 0), (1, 1), (-1, 1)):
            k = np.roll(known, d, ax)
            s += np.roll(fill, d, ax) * k[..., None]
            w += k
        new = ~known & (w > 0)
        fill[new] = (s[new] / w[new][:, None])
        known |= new
    return np.concatenate([fill, alpha[..., None]], -1)
