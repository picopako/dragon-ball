"""体积云离线烘焙（纯 numpy，不需要显卡，结果可复现）。

1. sea.webp      可平铺云海：团块堆叠的高度场。R 高度，G 太阳直射（含自阴影与透光），B 谷底遮蔽，A 薄云 fbm。
2. puff_a/b.webp 八朵积云的面片图集。先用“大团上长小团”的球群加噪声侵蚀得到三维密度，
                 再沿六个轴向累积透光率（六向光照）。a: 右 / 左 / 上 / 透明度，b: 前 / 后 / 下。
                 运行时按太阳在面片坐标系里的方向混合六张光照，朝哪边看、逆光还是顺光都成立。
"""
import math
import os
import sys

import numpy as np

from textures import blur, fbm, noise, step, warp

PI, TAU = math.pi, math.tau
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'public', 'textures')
N_SEA = 1024
SPAN = 900.0                      # 云海贴图一张覆盖的米数
SUN = np.array([.52, .46])        # 与 src/core/config.ts 的 SUN_DIR 水平方向一致（three 的 x, z）
SUN_SLOPE = .55                   # 烘焙时把太阳压低，团块的明暗才拉得开
CELL = 512
COLS, ROWS = 4, 2


def save(name, a, quality=92):
    import bpy
    os.makedirs(OUT, exist_ok=True)
    h, w = a.shape[:2]
    im = bpy.data.images.new(name, w, h, alpha=a.shape[2] == 4, is_data=True)
    px = np.ones((h, w, 4), np.float32)
    px[..., :a.shape[2]] = np.clip(a, 0, 1)
    im.alpha_mode = 'CHANNEL_PACKED'
    im.pixels.foreach_set(px.ravel())
    im.filepath_raw, im.file_format = os.path.join(OUT, f'{name}.webp'), 'WEBP'
    im.save(quality=quality)
    print(f'[clouds] {name}.webp {os.path.getsize(im.filepath_raw) / 1024:.0f} KB', flush=True)


# ---------------------------------------------------------------- 云海
def sea():
    n, rng = N_SEA, np.random.default_rng(31)
    px = n / SPAN
    h = np.full((n, n), -40.0, np.float32)

    def ball(x, y, z, r, k=1.0):
        R = int(r * px) + 2
        ci, cj = int(math.floor(x * px)), int(math.floor(y * px))
        jj, ii = np.mgrid[-R:R + 1, -R:R + 1]
        d2 = (r * px) ** 2 - (ii - (x * px - ci)) ** 2 - (jj - (y * px - cj)) ** 2
        top = np.where(d2 > 0, z + k * np.sqrt(np.maximum(d2, 0)) / px, -1e3)
        idx = np.ix_((jj[:, 0] + cj) % n, (ii[0] + ci) % n)
        h[idx] = np.maximum(h[idx], top)

    # 三级球团：大云垛 → 隆起 → 花椰菜状小团。大云垛沿双臂螺线排成 4 个涡旋（向心抬高，臂间留出宽谷），再用散团填涡旋以外
    big = []
    for cx, cy, size, turn, spin in ((.25, .27, 1.0, .4, 1), (.76, .22, .80, 2.1, -1), (.68, .72, 1.06, 1.2, 1), (.20, .77, .84, 3.0, -1)):
        big.append((cx * SPAN, cy * SPAN, 34, 50 * size))
        for arm in range(2):
            for k in range(15):
                t = k / 14
                a, d = turn + PI * arm + spin * t * 5.6, (56 + 158 * t) * size
                big.append(((cx * SPAN + d * math.cos(a)) % SPAN, (cy * SPAN + d * math.sin(a)) % SPAN, 30 - 36 * t, (41 - 14 * t) * size))
    for _ in range(4000):
        if len(big) == 175:
            break
        p, r = rng.random(2) * SPAN, rng.uniform(30, 62)
        d = np.array([np.hypot(*((p - q[:2] + SPAN / 2) % SPAN - SPAN / 2)) - .86 * (r + q[3]) for q in big])
        if d.min() > 0:
            big.append((*p, rng.uniform(-40, -14), r))   # 涡旋以外压低，臂才显得出来
    for x, y, z, r in big:
        ball(x, y, z - r * .3, r, .82)
        for _ in range(22):
            a, t = rng.uniform(0, TAU), rng.uniform(.12, 1.25)
            s = r * rng.uniform(.28, .5)
            X, Y, Z = x + r * .88 * math.sin(t) * math.cos(a), y + r * .88 * math.sin(t) * math.sin(a), z - r * .3 + .82 * r * .88 * math.cos(t)
            ball(X, Y, Z, s)
            for _ in range(9):
                b, u = rng.uniform(0, TAU), rng.uniform(.1, 1.35)
                q = s * rng.uniform(.22, .45)
                ball(X + s * .9 * math.sin(u) * math.cos(b), Y + s * .9 * math.sin(u) * math.sin(b), Z + s * .9 * math.cos(u), q)
    base = fbm(n, 5, 6, rng, .55)
    h = np.maximum(h, -46 + 44 * blur(base, 6))
    # 域扭曲：把正圆的团块揉成自然的轮廓
    k = 12 * px
    h = warp(h, (fbm(n, 7, 4, rng) - .5) * 2 * k, (fbm(n, 7, 4, rng) - .5) * 2 * k)
    h = warp(h, (fbm(n, 36, 4, rng) - .5) * 9 * px, (fbm(n, 36, 4, rng) - .5) * 9 * px)
    h = blur(h, 2) + (fbm(n, 60, 3, rng) - .5) * 5
    # 直射光：法线 + 沿太阳方向步进的软阴影
    s = SUN / np.hypot(*SUN)
    dx = (np.roll(h, -1, 1) - np.roll(h, 1, 1)) * .5 * px
    dz = (np.roll(h, -1, 0) - np.roll(h, 1, 0)) * .5 * px
    ndl = (-(dx * s[0] + dz * s[1]) + SUN_SLOPE) / np.sqrt(dx * dx + dz * dz + 1) / math.sqrt(1 + SUN_SLOPE ** 2)
    hang = np.full_like(h, -99)
    for m in np.geomspace(2.5, 190, 26):
        far = warp(h, np.full_like(h, s[0] * m * px), np.full_like(h, s[1] * m * px))
        hang = np.maximum(hang, (far - h - SUN_SLOPE * m) / (4 + m * .28))
    shadow = 1 - step(-.35, .75, hang)
    direct = step(-.25, .85, ndl) * shadow
    direct = direct * .72 + blur(direct, 7) * .28                # 云内散射让明暗交界发软
    open_ = sum(np.clip(.5 + (h - blur(h, r)) / (r / px * 1.3), 0, 1) * w for r, w in ((8, .3), (26, .35), (70, .35)))
    lo, hi = np.percentile(h, .2), h.max()
    print(f'[clouds] sea height {lo:.1f}..{hi:.1f} m')
    wisp = fbm(n, 4, 7, rng, .56)
    save('sea', np.stack([(h - lo) / (hi - lo), direct, open_, wisp], -1))


# ---------------------------------------------------------------- 积云面片
def lattice(shape, cells, rng):
    """三维值噪声（不需平铺）。"""
    g = rng.random([c + 2 for c in cells]).astype(np.float32)
    for ax in range(3):
        t = np.linspace(0, cells[ax], shape[ax], dtype=np.float32)
        i = np.minimum(t.astype(int), cells[ax])
        f = t - i
        f = (f * f * (3 - 2 * f)).reshape([-1 if a == ax else 1 for a in range(3)])
        g = g.take(i, ax) * (1 - f) + g.take(i + 1, ax) * f
    return g


def puff(index):
    """返回 (CELL, CELL, 7)：右 左 上 透明度 前 后 下。网格轴序 [y, x, z]，z 朝观众。"""
    rng = np.random.default_rng(50 + index)
    nx, ny, nz = 256, 256, 176                        # 体素；最后放大到 CELL
    wide, tall, lumps = [(1, .8, 8), (.85, 1, 8), (1, .55, 9), (1, .95, 9), (.8, .7, 6), (1, .4, 8), (.9, 1, 9), (.8, .45, 6)][index]
    field = np.full((ny, nx, nz), -9, np.float32)

    def ball(c, r):
        lo = [max(0, int(c[a] - r - 9)) for a in range(3)]
        hi = [min((ny, nx, nz)[a], int(c[a] + r + 10)) for a in range(3)]
        if any(b <= a for a, b in zip(lo, hi)):
            return
        ax = [np.arange(lo[a], hi[a], dtype=np.float32) - c[a] for a in range(3)]
        d = r - np.sqrt(ax[0][:, None, None] ** 2 + ax[1][None, :, None] ** 2 + ax[2][None, None, :] ** 2)
        s = tuple(slice(a, b) for a, b in zip(lo, hi))
        field[s] = np.maximum(field[s], d)

    base = 44.0
    half = nx * .47 * wide
    for k in range(lumps):
        u = (k + .5) / lumps * 2 - 1
        r = (1 - .55 * abs(u) ** 1.6) * rng.uniform(.75, 1.1) * nx * .145
        top = base + (ny * .74 * tall) * (1 - abs(u) ** 2.8) * rng.uniform(.5, 1)
        x, z = nx / 2 + u * half * .82, nz / 2 + rng.uniform(-.14, .14) * nz
        y = base + r * .45
        while True:                                   # 一根根云柱，越高越窄
            f = (y - base) / max(top - base, 1)
            q = r * (1.05 - .42 * f)
            c = (y, x + rng.normal(0, 5), z + rng.normal(0, 6))
            ball(c, q)
            for _ in range(20):
                v = rng.normal(size=3)
                v /= np.linalg.norm(v)
                if v[0] < -.35:
                    continue
                s = q * rng.uniform(.26, .5)
                p = np.array(c) + v * q * .9
                ball(p, s)
                for _ in range(7):
                    w = rng.normal(size=3)
                    w /= np.linalg.norm(w)
                    ball(p + w * s * .88, s * rng.uniform(.25, .46))
            y += q * .8
            if y > top:
                break
    y = np.arange(ny, dtype=np.float32)[:, None, None]
    soft = lattice(field.shape, (14, 14, 10), rng) * .5 + lattice(field.shape, (34, 34, 24), rng) * .3 + lattice(field.shape, (80, 80, 55), rng) * .2
    ragged = 5 + 15 * step(30, 0, y - base + 14)      # 底部侵蚀得更碎，散成薄雾
    field += (soft - .56) * ragged - 14 * step(12, -22, y - base)
    rho = np.clip(field / 5.5 + .1, 0, 1)
    del field, soft
    sigma = .22

    def reach(ax, flip):
        """沿某轴射入的光到达各体素的强度：主项 + 多次散射的宽尾。"""
        a = np.flip(rho, ax) if flip else rho
        c = np.cumsum(a, ax) * sigma
        c = np.flip(c, ax) if flip else c
        return np.exp(-c * .55) * .62 + np.exp(-c * .10) * .38

    # 视线从 +z 看向 -z
    c = np.flip(np.cumsum(np.flip(rho, 2), 2), 2) * sigma * 1.5
    trans = np.exp(-(c - rho * sigma * 1.5))
    weight = trans * (1 - np.exp(-rho * sigma * 1.5))
    alpha = weight.sum(2)
    lights = [(1, True), (1, False), (0, True), None, (2, True), (2, False), (0, False)]
    out = []
    for item in lights:
        out.append(alpha if item is None else (weight * reach(*item)).sum(2) / np.maximum(alpha, 1e-3))
    a = np.stack(out, -1)
    for _ in range(8):                                # 光照值向透明区外扩，避免边缘发黑
        known = a[..., 3] > .02
        for d, ax in ((1, 0), (-1, 0), (1, 1), (-1, 1)):
            m = ~known & np.roll(known, d, ax)
            r = np.roll(a, d, ax)
            for q in (0, 1, 2, 4, 5, 6):
                a[..., q][m] = r[..., q][m]
            known |= m
    k = CELL // nx                                    # 双线性放大，再叠一层细碎边缘
    t = (np.arange(CELL) + .5) / k - .5
    i = np.clip(np.floor(t).astype(int), 0, nx - 2)
    f = np.clip(t - i, 0, 1).astype(np.float32)
    a = a[i] * (1 - f)[:, None, None] + a[i + 1] * f[:, None, None]
    a = a[:, i] * (1 - f)[None, :, None] + a[:, i + 1] * f[None, :, None]
    fine = fbm(CELL, 40, 3, rng) - .5
    a[..., 3] = np.clip(a[..., 3] + fine * .5 * (a[..., 3] * (1 - a[..., 3]) * 4), 0, 1)
    a[..., [0, 1, 2, 4, 5, 6]] *= (1 + fine * .16)[..., None]
    rim = np.minimum.outer(np.minimum(np.arange(CELL), CELL - 1 - np.arange(CELL)), np.full(CELL, 9999))
    rim = np.minimum(rim, np.minimum(np.arange(CELL), CELL - 1 - np.arange(CELL))[None])
    a[..., 3] *= step(1, 16, rim)
    return a


def assemble(cells):
    a = np.zeros((ROWS * CELL, COLS * CELL, 7), np.float32)
    for k, c in enumerate(cells):
        j, i = divmod(k, COLS)
        a[j * CELL:(j + 1) * CELL, i * CELL:(i + 1) * CELL] = c
    # 六个方向共用一组归一化范围，保留“正面受光整体亮、背光整体暗”的差别
    lit = a[..., [0, 1, 2, 4, 5, 6]][a[..., 3] > .5]
    lo, hi = np.percentile(lit, 2), np.percentile(lit, 99.5)
    print('[clouds] 各向平均', np.round((lit.mean(0) - lo) / (hi - lo), 2))
    a[..., [0, 1, 2, 4, 5, 6]] = np.clip((a[..., [0, 1, 2, 4, 5, 6]] - lo) / (hi - lo), 0, 1)
    save('puff_a', a[..., :4])
    save('puff_b', a[..., 4:7])


def build():
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(4) as pool:           # numpy 运算会释放 GIL；每朵约占 0.6 GB 内存
        cells = list(pool.map(puff, range(COLS * ROWS)))
    assemble(cells)
    sea()


if __name__ == '__main__':
    sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
    build()
