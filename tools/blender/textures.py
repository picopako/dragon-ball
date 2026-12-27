"""程序化贴图：每种材质输出 albedo / normal / ORM（G 为粗糙度）三张，全部可平铺，纯 numpy 计算、结果可复现。

模型文件只写材质名，运行时按名字取用，避免重复下载。这里只产出原始像素，压缩成 KTX2 由 tools/textures.mjs 完成。
提高分辨率时图案不变：随机数的抽取次数与 n 无关，以像素计的强度和半径都按 n 与基准尺寸之比缩放。
数组约定：形状 (n, n, c)，第 0 行为 v=0（图像底部），与 Blender 的像素顺序一致。
画法参考概念图：手绘感的色块 + 深褐色勾缝，而不是照片质感。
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


def warp(img, dx, dy):
    """按像素位移做可平铺的双线性采样。"""
    n = img.shape[0]
    y, x = np.mgrid[0:n, 0:n].astype(np.float32)
    x, y = (x + dx) % n, (y + dy) % n
    i, j = np.floor(x).astype(int) % n, np.floor(y).astype(int) % n
    fx, fy = x - np.floor(x), y - np.floor(y)
    k, m = (i + 1) % n, (j + 1) % n
    return (img[j, i] * (1 - fx) + img[j, k] * fx) * (1 - fy) + (img[m, i] * (1 - fx) + img[m, k] * fx) * fy


def blur(a, r):
    """可平铺的盒式模糊，做两遍近似高斯。"""
    if r < 1:
        return a
    for _ in range(2):
        for ax in (0, 1):
            pad = np.concatenate([a.take(range(-r, 0), ax), a, a.take(range(0, r + 1), ax)], ax)
            c = np.cumsum(np.concatenate([np.zeros_like(pad.take([0], ax)), pad], ax), ax, dtype=np.float64)
            w = 2 * r + 1
            n = a.shape[ax]
            a = ((c.take(range(w, w + n), ax) - c.take(range(0, n), ax)) / w).astype(np.float32)
    return a


def normal_map(h, strength):
    """高度（以像素为单位乘 strength）→ 切线空间法线。"""
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * .5 * strength
    dy = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * .5 * strength
    v = np.stack([-dx, -dy, np.ones_like(h)], -1)
    return v / np.linalg.norm(v, axis=-1, keepdims=True) * .5 + .5


def cavity(h, r, k):
    """低于周围的地方压暗，等效于小尺度环境光遮蔽。"""
    return np.clip(1 - np.clip(blur(h, r) - h, 0, 1) * k, .35, 1)


class Canvas:
    """画线条用的距离场画布（周期边界）。value 为各处线条强度的最大值。"""

    def __init__(self, n, w=1.0, h=1.0):
        self.n, self.w, self.h = n, w, h            # 画布覆盖 w x h 个单位
        self.a = np.zeros((n, n), np.float32)

    def stroke(self, pts, width, height=1.0, round_=True):
        n = self.n
        sx, sy = n / self.w, n / self.h
        for (x0, y0), (x1, y1) in zip(pts, pts[1:]):
            m = width * 1.2
            i0, i1 = int(math.floor((min(x0, x1) - m) * sx)), int(math.ceil((max(x0, x1) + m) * sx)) + 1
            j0, j1 = int(math.floor((min(y0, y1) - m) * sy)), int(math.ceil((max(y0, y1) + m) * sy)) + 1
            jj, ii = np.mgrid[j0:j1, i0:i1]
            px, py = ii / sx, jj / sy
            dx, dy = x1 - x0, y1 - y0
            t = np.clip(((px - x0) * dx + (py - y0) * dy) / max(dx * dx + dy * dy, 1e-9), 0, 1)
            d = np.hypot(px - x0 - dx * t, py - y0 - dy * t) / width
            v = np.sqrt(np.clip(1 - d * d, 0, 1)) if round_ else np.clip((1 - d) * 4, 0, 1)
            view = self.a[np.ix_(np.arange(j0, j1) % n, np.arange(i0, i1) % n)]
            self.a[np.ix_(np.arange(j0, j1) % n, np.arange(i0, i1) % n)] = np.maximum(view, v * height)
        return self

    def arc(self, x, y, r, a0, a1, width, height=1.0, r1=None, seg=20):
        r1 = r if r1 is None else r1
        pts = [(x + (r + (r1 - r) * k / seg) * math.cos(a0 + (a1 - a0) * k / seg),
                y + (r + (r1 - r) * k / seg) * math.sin(a0 + (a1 - a0) * k / seg)) for k in range(seg + 1)]
        return self.stroke(pts, width, height)

    def scroll(self, x, y, r, a0, turn, width, height=1.0):
        """卷草：向内收的螺线，末端带一颗珠子。"""
        self.arc(x, y, r, a0, a0 + turn, width, height, r * .18, 30)
        return self.stroke([(x, y), (x + 1e-4, y)], width * 1.7, height)


# ---------------------------------------------------------------- 各材质
def tile(n=2048):
    """4 米一张：混铺石板 + 深色勾缝 + 磨损污渍（概念图 04 的庭院）。"""
    rng = np.random.default_rng(11)
    x, y = grid(n)
    wx, wy = (fbm(n, 6, 4, rng) - .5) * .03, (fbm(n, 6, 4, rng) - .5) * .03
    # 不规则方砖：先分行，每行错缝，行内宽窄不一
    rows = np.array([0, 1.0, 2.05, 2.95, 4.0]) / 4
    cuts = [np.array(c) / 4 for c in ([0, .95, 2.1, 3.1, 4], [-.5, .55, 1.5, 2.6, 3.5], [0, 1.15, 2.0, 3.05, 4], [-.45, .5, 1.6, 2.5, 3.55])]
    X, Y = (x + wx * .35) % 1, (y + wy * .35) % 1
    edge, ident = np.full((n, n), 9, np.float32), np.zeros((n, n), int)
    for j in range(4):
        inside = (Y >= rows[j]) & (Y < rows[j + 1])
        c = cuts[j]
        for i in range(4):
            a, b = c[i], c[i + 1]
            for s in (0, 1):
                m = inside & (X >= a + s) & (X < b + s)
                if m.any():
                    e = np.minimum(np.minimum(X - a - s, b + s - X), np.minimum(Y - rows[j], rows[j + 1] - Y))
                    edge[m] = e[m]
                    ident[m] = j * 4 + i
    tones = np.stack([rgb(c) for c in ('#f3ead6', '#ead9b8', '#f7f1e4', '#dfc09a', '#efe2c6', '#e6cdaa', '#f1e6d2', '#e9dcc4')])
    pick = np.array([0, 1, 2, 4, 6, 3, 0, 7, 2, 4, 5, 6, 1, 0, 2, 3])
    base = tones[pick[ident]]
    f1, f2 = fbm(n, 5, 6, rng, .6), fbm(n, 16, 4, rng)
    tilt = rng.random(16)[ident]
    col = base * (.86 + .2 * f1 + .06 * tilt)[..., None]
    col = mix(col, col * rgb('#d8b98c'), step(.52, .74, f1) * .55)                  # 水渍
    ridge = 1 - np.abs(fbm(n, 4, 5, rng, .55) - .5) * 2
    crack = step(.985, .998, ridge) * step(.45, .6, f2)
    col = mix(col, rgb('#a8906c'), crack * .7)
    grout = 1 - step(.0022, .0052, edge)
    worn = 1 - step(.004, .02, edge)
    col = mix(col, col * rgb('#cfb68e'), worn * .55)
    col = mix(col, rgb('#7d6a50'), grout * .92)
    h = step(.0015, .009, edge) * 5 + f1 * 2.2 + f2 * 1.2 + tilt * .8 - crack * 1.5
    rough = np.clip(.5 + .28 * f1 + .35 * grout, 0, 1)
    return col, normal_map(h, .55 * 2), rough


def stone(n=1024):
    """6 米一张：3 米见方的大理石板，细灰金纹理、接缝与雨痕。"""
    rng = np.random.default_rng(12)
    x, y = grid(n)
    f = fbm(n, 4, 7, rng, .58)
    g = fbm(n, 8, 5, rng)
    vein = np.zeros((n, n), np.float32)
    for k, (cells, wide) in enumerate(((3, .012), (5, .008), (9, .006))):
        r = np.abs(fbm(n, cells, 6, rng, .58) - .5)
        vein = np.maximum(vein, (1 - step(0, wide, r)) * step(.42, .62, fbm(n, 4, 3, rng)) * (1 - .25 * k))
    streak = np.repeat(fbm(n, 24, 5, rng).mean(0, keepdims=True), n, 0)
    streak = step(.5, .62, streak * .5 + noise(n, 48, rng)[:1] * .5) * fbm(n, 5, 4, rng)
    Y2 = (y * 2) % 1
    X2 = (x * 2) % 1
    edge = np.minimum(np.minimum(X2, 1 - X2), np.minimum(Y2, 1 - Y2)) / 2
    shade = rng.random(4)[(np.floor(y * 2) * 2 + np.floor(x * 2) % 2).astype(int)]
    col = mix(rgb('#ece5d8'), rgb('#fbf8f0'), step(.3, .7, f)) * (.95 + .05 * shade)[..., None]
    col = mix(col, rgb('#c9c2b8'), step(.55, .8, g) * .35)
    col = mix(col, rgb('#9a9088'), vein * .55)
    col = mix(col, rgb('#cbb994'), streak * .35)
    seam = 1 - step(.0012, .003, edge)
    col = mix(col, col * rgb('#d9cbb2'), (1 - step(.002, .016, edge)) * .5)
    col = mix(col, rgb('#8b7d68'), seam * .9)
    h = step(.001, .006, edge) * 4 + f * 2 + g - vein * .6
    return col, normal_map(h, .5), np.clip(.34 + .3 * f + .1 * vein + .4 * seam, 0, 1)


def plaster(n=1024):
    """4 米一张：手抹白灰墙，斑驳、细裂纹与淡淡的水痕；颜色由顶点色决定。"""
    rng = np.random.default_rng(13)
    f, g = fbm(n, 4, 7, rng, .6), fbm(n, 12, 5, rng)
    ridge = 1 - np.abs(fbm(n, 3, 6, rng, .6) - .5) * 2
    crack = step(.985, .999, ridge) * step(.56, .7, fbm(n, 4, 3, rng))
    col = mix(rgb('#f2ece1'), rgb('#ffffff'), step(.28, .62, f))
    col = mix(col, rgb('#efe2cb'), step(.55, .78, g) * .28)
    col = mix(col, rgb('#b5a894'), crack * .55)
    h = f * 3 + g * 1.6 - crack * 1.6
    return col, normal_map(h, .55 * 2), np.clip(.62 + .3 * g, 0, 1)


def roof(n=1024):
    """2 米一张：8 行鱼鳞琉璃瓦，每片中鼓、下沿有厚度和阴影。灰度，颜色由顶点色决定。"""
    rng = np.random.default_rng(14)
    x, y = grid(n)
    rows, cols = 8, 8
    best = np.zeros((n, n), np.float32)
    tone = np.zeros((n, n), np.float32)
    lip = np.zeros((n, n), np.float32)
    tones = rng.random((rows, cols))
    done = np.zeros((n, n), bool)
    # 上排压在下排之上还是反过来都行；这里每片瓦的圆弧下沿盖住下面一排
    for k in range(rows + 2, -2, -1):
        cx = x * cols + .5 * (k % 2)
        u = (cx % 1) - .5
        v = y * rows - k                         # 0 为本片下沿最低点
        arc = .5 - np.sqrt(np.clip(.25 - u * u, 0, 1))
        inside = (v > arc * .9) & ~done & (v < 2.2)
        d = v - arc * .9
        body = np.cos(u * PI) * .75 + .25
        best[inside] = (body * .8 + 1.0 - np.clip(d, 0, 1.2) * .75)[inside]
        tone[inside] = tones[k % rows, np.floor(cx).astype(int) % cols][inside]
        lip[inside] = (1 - step(.02, .1, d))[inside]
        # 自下而上画：先画下面的行再由上面的行覆盖；用 done 实现“上面的在前”
        done |= inside & (d < 1.05)
    f = fbm(n, 6, 5, rng)
    shade = .62 + .3 * step(.4, 1.5, best) + .16 * tone + .08 * f
    col = np.repeat(np.clip(shade, 0, 1)[..., None], 3, -1)
    col = mix(col, col * rgb('#e8fff6'), tone)
    seam = (1 - step(.02, .3, cavity(best, 6, 2.5) - .55))
    col = mix(col, col * .5, np.clip(lip * .75 + seam * .3, 0, 1))
    return col, normal_map(best * 6 + f, .62 * 2), np.clip(.26 + .22 * f + .3 * lip, 0, 1)


def gold(n=1024):
    """上半张是卷草浮雕饰带（沿 u 重复 2 组），下半张是素金。"""
    rng = np.random.default_rng(15)
    c = Canvas(n, 2, 2)
    for k in range(2):
        x, up = k + .5, 1 if k % 2 == 0 else -1
        c.stroke([(x - .5 + t / 24, 1.5 + up * .17 * math.sin(PI * t / 24)) for t in range(25)], .034)     # 主茎
        c.scroll(x - .02, 1.5 - up * .10, .17, up * PI * .75, -up * TAU * 1.15, .03)
        c.scroll(x + .33, 1.5 + up * .17, .11, -up * PI * .5, up * TAU, .024)
        c.scroll(x - .31, 1.5 + up * .22, .085, up * PI * .1, up * TAU, .02)
        for s in range(3):                                                                                  # 叶片
            a = up * (.5 + s * .5)
            c.stroke([(x + .06 + s * .03, 1.5 - up * .02), (x + .06 + .17 * math.cos(a), 1.5 + .17 * math.sin(a))], .026, .8)
    for y0, w in ((1.07, .035), (1.93, .035), (1.14, .012), (1.86, .012)):
        c.stroke([(0, y0), (2, y0)], w, 1)
    for k in range(24):
        for y0 in (1.105, 1.895):
            c.stroke([((k + .5) / 12, y0), ((k + .5) / 12 + 1e-4, y0)], .02, .9)
    h = c.a
    f = fbm(n, 8, 5, rng)
    x, y = grid(n)
    plain = y < .5
    ink = step(.02, .28, h)
    top = mix(rgb('#bba888'), rgb('#fffaf0'), np.clip(ink * .75 + h * .25, 0, 1))
    col = np.where(plain[..., None], mix(rgb('#ece0c8'), rgb('#fffaf0'), f), top * (.88 + .2 * f)[..., None])
    return np.clip(col, 0, 1), normal_map(np.where(plain, f * 1.2, h * 5 + f * .5 * 2), .8), np.clip(np.where(plain, .3 + .22 * f, .62 - .36 * ink), 0, 1)


def relief(n=2048):
    """塔身浮雕：2x2 单位，两条饰带加两组拱形花格，刻痕带深色积灰（概念图 01 / 02）。"""
    rng = np.random.default_rng(16)
    c = Canvas(n, 4, 4)
    for y0 in (0, .12, .78, .9, 2.0, 2.12, 2.78, 2.9):                                   # 横线脚
        c.stroke([(0, y0), (4, y0)], .035)
    for k in range(4):                                                                  # 卷草带
        for y0, up in ((.45, 1), (2.45, -1)):
            s = up if k % 2 else -up
            c.stroke([(k + t / 20, y0 + s * .15 * math.sin(PI * t / 20)) for t in range(21)], .034)
            c.scroll(k + .5, y0 - s * .07, .17, s * PI * .75, -s * TAU * 1.1, .03)
            c.scroll(k + .12, y0 - s * .14, .08, 0, s * TAU, .02)
            c.scroll(k + .88, y0 - s * .14, .08, PI, -s * TAU, .02)
    for k in range(4):                                                                  # 拱形花格
        x = k + .5
        for r, w in ((.42, .03), (.34, .018)):
            c.stroke([(x - r, 1.02), (x - r, 1.5)], w).stroke([(x + r, 1.02), (x + r, 1.5)], w)
            c.arc(x, 1.5, r, 0, PI, w)
        for a in range(8):
            t = TAU * a / 8
            c.stroke([(x + .06 * math.cos(t), 1.42 + .06 * math.sin(t)), (x + .2 * math.cos(t), 1.42 + .2 * math.sin(t))], .034, .9)
        c.arc(x, 1.42, .24, 0, TAU, .016).arc(x, 1.42, .05, 0, TAU, .04)
        c.stroke([(x - .24, 1.08), (x, 1.16), (x + .24, 1.08)], .022)
        # 菱格
        for s in (1, .62):
            c.stroke([(x - .4 * s, 3.45), (x, 3.45 + .42 * s), (x + .4 * s, 3.45), (x, 3.45 - .42 * s), (x - .4 * s, 3.45)], .026)
        c.arc(x, 3.45, .1, 0, TAU, .04)
        for s in (-1, 1):
            c.scroll(x + .5, 3.45 + s * .27, .11, -s * PI / 2, s * TAU, .022)
    h = c.a
    f, g = fbm(n, 5, 7, rng, .58), fbm(n, 20, 4, rng)
    dust = cavity(h, 14, 1.0)
    col = mix(rgb('#d8cdb9'), rgb('#f6f1e6'), np.clip(.35 + .65 * step(.0, .5, h) + (f - .5) * .7, 0, 1))
    col = mix(col, col * rgb('#a8947a'), 1 - dust)
    outline = step(.02, .1, h) * (1 - step(.12, .4, h))
    col = mix(col, rgb('#8d7a62'), outline * .7)
    col = mix(col, col * rgb('#dccbaa'), step(.55, .75, g) * .4)
    return col, normal_map(h * 9 + f * 1.8 + g * .8, .6 * 2), np.clip(.66 + .2 * f, 0, 1)


def wood(n=1024):
    """1 米一张：四块竖木板。"""
    rng = np.random.default_rng(17)
    x, y = grid(n)
    # 三种尺度：细纤维、年轮条纹、宽色带，都沿板长方向拉伸，再由低频场推弯
    grain = warp(np.repeat(noise(n, 200, rng)[:1] * .25 + noise(n, 96, rng)[:1] * .40 + noise(n, 28, rng)[:1] * .35, n, 0), (fbm(n, 3, 4, rng) - .5) * 120, 0)
    plank = (x * 4) % 1
    edge = np.minimum(plank, 1 - plank)
    tone = rng.random(4)[(x * 4).astype(int)]
    col = mix(rgb('#94683f'), rgb('#f4d6a8'), np.clip((grain - .5) * 1.7 + .45 + (tone - .5) * .3, 0, 1))
    seam = 1 - step(.01, .035, edge)
    col = mix(col, rgb('#4b321d'), seam * .9)
    return col, normal_map(step(.0, .07, edge) * 4 + grain * 1.5, .6 * 2), np.clip(.55 + .3 * grain, 0, 1)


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
    return col, normal_map(fbm(n, 6, 3, rng) * 2 + ink * .25, .25), .22 + .08 * fbm(n, 12, 3, rng)


def rock(n=1024):
    """8 米一张：带横向层理与竖向裂隙的岩壁。"""
    rng = np.random.default_rng(18)
    x, y = grid(n)
    f, g = fbm(n, 4, 7, rng, .6), fbm(n, 10, 5, rng, .6)
    d = (fbm(n, 3, 3, rng) - .5) * 120
    layer = warp(np.repeat(noise(n, 10, rng)[:, :1] * .55 + noise(n, 28, rng)[:, :1] * .45, n, 1), 0, d)
    column = warp(np.repeat(noise(n, 12, rng)[:1] * .6 + noise(n, 34, rng)[:1] * .4, n, 0), (g - .5) * 140, 0)
    h = layer * 4 + column * 6 + f * 5
    k = np.clip(layer * .35 + column * .45 + f * .3, 0, 1)
    col = mix(rgb('#c0a68c'), rgb('#fff1d8'), step(.25, .75, k))
    col = mix(col, rgb('#6d5a4a'), step(.62, .9, 1 - column) * step(.45, .7, g) * .8)
    return col, normal_map(h, .7 * 2), np.full((n, n), .9, np.float32)


def grass(n=1024):
    """6 米一张：一簇簇手绘草叶笔触，明暗两层；整体色相由顶点色决定。"""
    rng = np.random.default_rng(19)
    f = fbm(n, 4, 5, rng)
    col = mix(rgb('#b9cf8a'), rgb('#dcecA8'.lower()), step(.3, .7, f))
    h = np.zeros((n, n), np.float32)
    count = 7000
    px, py = rng.random(count) * n, rng.random(count) * n
    order = np.arange(count) / count
    for k in range(count):
        ln, w = rng.uniform(12, 30), rng.uniform(1.6, 3.2)
        a = PI / 2 + rng.normal(0, .55)
        i0, j0 = int(px[k] - 34), int(py[k] - 8)
        jj, ii = np.mgrid[j0:j0 + 46, i0:i0 + 68]
        dx, dy = ii - px[k], jj - py[k]
        u = (dx * math.cos(a) + dy * math.sin(a)) / ln
        v = -dx * math.sin(a) + dy * math.cos(a) - 5 * u * u * math.cos(a)
        m = (u > 0) & (u < 1) & (np.abs(v) < w * (1 - u))
        if not m.any():
            continue
        r, c = jj[m] % n, ii[m] % n
        tone = .68 + .34 * order[k] + rng.uniform(-.08, .08)
        c0 = rgb('#8fb356') * tone + rgb('#f4f7b4') * np.maximum(0, tone - .72)
        col[r, c] = c0 * (.72 + .4 * u[m])[:, None]
        h[r, c] = u[m] * 1.6 + order[k] * 2
    return np.clip(col, 0, 1), normal_map(blur(h, 1), .7), np.full((n, n), .95, np.float32)


# ---------------------------------------------------------------- 近景细节（多种材质共用，约 0.8 米一张）
def cells(n, count, rng):
    """可平铺的 Worley 噪声：到最近点的距离（以格宽计）与所在格的随机值。"""
    px, py, tone = rng.random((count, count)), rng.random((count, count)), rng.random((count, count))
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) * count / n
    ci, cj = np.floor(x).astype(int), np.floor(y).astype(int)
    best, ident = np.full((n, n), 9, np.float32), np.zeros((n, n), np.float32)
    for dj in (-1, 0, 1):
        for di in (-1, 0, 1):
            i, j = (ci + di) % count, (cj + dj) % count
            d = np.hypot(ci + di + px[j, i] - x, cj + dj + py[j, i] - y)
            m = d < best
            best[m], ident[m] = d[m], tone[j, i][m]
    return best, ident


def detail(h, tone, strength):
    """RG 为法线，B 为颜色起伏（0.5 不变）。去掉大于约 3 厘米的起伏：大块斑驳由主贴图管，这里留着会显脏，还看得出重复。"""
    n = h.shape[0]
    h, tone = h - blur(h, n // 24), tone - blur(tone, n // 40)
    nm = normal_map(h, strength)
    return np.stack([nm[..., 0], nm[..., 1], np.clip(.5 + tone - tone.mean(), 0, 1)], -1)


def grain(n=1024):
    """石材：晶粒、针眼小孔，加几道打磨留下的浅划痕。"""
    rng = np.random.default_rng(41)
    _, crystal = cells(n, 110, rng)
    d, big = cells(n, 26, rng)
    pit = (1 - step(.05, .20, d)) * step(.55, .75, big)
    small, keep = cells(n, 70, rng)
    pit = np.maximum(pit, (1 - step(.08, .26, small)) * step(.72, .85, keep) * .7)
    f = fbm(n, 12, 6, rng, .62)
    c = Canvas(n)
    for _ in range(70):
        x, y, a, ln = rng.random(), rng.random(), rng.normal(.5, .5), rng.uniform(.05, .22)
        c.stroke([(x, y), (x + ln * math.cos(a), y + ln * math.sin(a))], rng.uniform(.0008, .0018), rng.uniform(.3, .9))
    h = f * 5 + blur(crystal, 1) * .8 - pit * 3.2 - c.a * 1.1
    return detail(h, (f - .5) * .34 + (crystal - .5) * .07 - pit * .22 - c.a * .05, .42)


def trowel(n=1024):
    """灰泥：一道道抹刀弧痕，边缘略鼓，夹细砂。"""
    rng = np.random.default_rng(42)
    h = np.zeros((n, n), np.float32)
    y, x = np.mgrid[0:n, 0:n].astype(np.float32) / n
    for _ in range(90):
        cx, cy, a, ln, w = rng.random(), rng.random(), rng.uniform(0, PI), rng.uniform(.10, .24), rng.uniform(.025, .06)
        dx, dy = (x - cx + .5) % 1 - .5, (y - cy + .5) % 1 - .5
        u, v = (dx * math.cos(a) + dy * math.sin(a)) / ln, (-dx * math.sin(a) + dy * math.cos(a)) / w
        v = v + u * u * .8
        m = step(1, .75, np.abs(u)) * step(1, .9, np.abs(v))
        h = h * (1 - m) + (v * .5 + rng.random() * .5 + .25 * v ** 4) * m
    f = fbm(n, 14, 6, rng, .6)
    sand, keep = cells(n, 90, rng)
    speck = (1 - step(.1, .3, sand)) * step(.6, .8, keep)
    return detail(blur(h, 1) * 3.4 + f * 4 + speck * 1.1, (h - .5) * .08 + (f - .5) * .30 - speck * .07, .42)


def crag(n=1024):
    """岩面：棱脊、碎裂的小面和裂缝。"""
    rng = np.random.default_rng(43)
    ridge = 1 - np.abs(fbm(n, 6, 6, rng, .55) - .5) * 4
    d, tone = cells(n, 16, rng)
    e, fine = cells(n, 44, rng)
    f = fbm(n, 10, 6, rng, .62)
    crack = step(.80, .97, ridge)
    h = (tone * .8 - d) * 7 + (fine * .6 - e) * 2.4 + f * 7 - crack * 4
    return detail(blur(h, 1), (f - .5) * .6 + (tone - .5) * .13 + (.4 - d) * .10 - crack * .24, .5)


DETAILS = {'grain': grain, 'trowel': trowel, 'crag': crag}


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


SURFACES = {'tile': tile, 'stone': stone, 'plaster': plaster, 'roof': roof, 'gold': gold, 'relief': relief,
            'porcelain': porcelain, 'wood': wood, 'rock': rock, 'grass': grass}

if __name__ == '__main__':          # 预览：python tools/blender/textures.py 输出目录
    import sys
    import bpy
    names = sys.argv[2:] or [*SURFACES, *DETAILS, 'leaf']
    for name in names:
        maps = SURFACES[name]() if name in SURFACES else (DETAILS[name]() if name in DETAILS else leaf_atlas(),)
        for tag, a in zip(('albedo', 'normal', 'rough'), maps):
            a = np.repeat(a[..., None], 3, -1) if a.ndim == 2 else a
            if a.shape[2] == 4:
                a = a[..., :3] * a[..., 3:] + (1 - a[..., 3:]) * .35
            im = bpy.data.images.new(name + tag, a.shape[1], a.shape[0])
            im.pixels.foreach_set(np.concatenate([a, np.ones((*a.shape[:2], 1))], -1).astype(np.float32).ravel())
            im.filepath_raw, im.file_format = f'{sys.argv[1]}/{name}_{tag}.png', 'PNG'
            im.save()
