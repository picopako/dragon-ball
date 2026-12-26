"""圣地卡林：塔底草原、林带、乌帕的帐篷与远山。原点为塔底中心，z=0 为地面。"""
import math
import random

import bpy  # noqa: F401
from mathutils import noise, Vector

import foliage
from common import PI, TAU, Builder, anchor, drop, export, link_copy, reset


def height(x, y):
    d = math.hypot(x, y)
    k = min(1, max(0, (d - 70) / 260))
    k = k * k * (3 - 2 * k)
    n = noise.noise(Vector((x / 170, y / 170, 3))) + .45 * noise.noise(Vector((x / 60, y / 60, 9)))
    far = min(1, max(0, (d - 900) / 900))
    return k * (n * 20 + 5) + far * 26 * (1 + n)


def terrain(b, c):
    """极坐标网格：近处细、远处粗。"""
    radii = [0, 14, 28, 45, 62, 80] + [80 * 1.19 ** i for i in range(1, 22)]
    seg = 96
    v = [(0, 0, 0)]
    for r in radii[1:]:
        for i in range(seg):
            a = TAU * i / seg
            v.append((r * math.cos(a), r * math.sin(a), height(r * math.cos(a), r * math.sin(a))))
    f = [(0, 1 + i, 1 + (i + 1) % seg) for i in range(seg)]
    for j in range(len(radii) - 2):
        for i in range(seg):
            n = (i + 1) % seg
            p, q = 1 + j * seg, 1 + (j + 1) * seg
            f.append((p + i, q + i, q + n, p + n))

    def color(p):
        n = noise.noise(Vector((p.x / 38, p.y / 38, 1))) * .5 + .5
        m = noise.noise(Vector((p.x / 9, p.y / 9, 5))) * .5 + .5
        g = [.30 + .26 * n + .10 * m, .50 + .18 * n + .08 * m, .13 + .08 * n]
        d = math.hypot(p.x, p.y)
        path = max(0, 1 - abs(p.x + 3 * math.sin(p.y / 14)) / 5) * (p.y < -8) * max(0, 1 + p.y / 130)
        near = max(0, 1 - max(0, d - 13) / 12, 1 - math.hypot(p.x - 7, p.y + 82) / 11)
        k = min(1, max(path, near) * 1.3)
        return tuple(a * (1 - k) + s * k for a, s in zip(g, (.95, .66, .42)))

    b.add('ground', v, f, color)
    keep = 1 + 13 * seg                      # 碰撞只需可飞行范围
    c.add('COL', v[:keep], [q for q in f if max(q) < keep])


def clear(x, y):
    """塔、营地与起飞航线附近不长树。"""
    return math.hypot(x, y) < 40 or (abs(x - 4) < 34 and -128 < y < 0)


def forest():
    rnd = random.Random(4)
    pine, oak = foliage.conifer(), foliage.tree()
    foliage.conifer('LOD1_pine', False)
    foliage.tree('LOD1_oak', False)
    n = 0
    while n < 560:
        a, d = rnd.uniform(0, TAU), 44 + 620 * rnd.random() ** 1.3
        x, y = d * math.cos(a), d * math.sin(a)
        if clear(x, y) or noise.noise(Vector((x / 90, y / 90, 7))) < -.12:
            continue
        link_copy(pine if rnd.random() < .22 else oak, x, y, height(x, y), rnd.uniform(0, TAU), rnd.uniform(.8, 1.6))
        n += 1
    for x, y, k in ((-24, -72, 1.05), (-33, -86, 1.3), (38, -70, 1.1)):     # 营地两侧的近景大树
        link_copy(oak, x, y, height(x, y), x, k)
    drop(pine + oak)


UPA = (3.5, -95)                 # 乌帕站在起飞点右前方，出发时正好在画面里


def meadow():
    """起飞点附近的草簇与野花，远处交给地面贴图。"""
    rnd = random.Random(12)
    grass = foliage.tuft('tuft', width=.75, height=.55, tint=(.95, 1.02, .75))
    flower = foliage.tuft('flower', 'flower', .95, .85, 2)
    bush = foliage.shrub('bush', 24, .5)
    n = 0
    while n < 3400:
        a, d = rnd.uniform(0, TAU), 62 * rnd.random() ** .72
        x, y = 2 + d * math.cos(a), -84 + d * math.sin(a)
        if math.hypot(x, y) < 17 or math.hypot(x - 7, y + 82) < 4.5 or noise.noise(Vector((x / 7, y / 7, 2))) < -.28:
            continue
        patch = noise.noise(Vector((x / 11, y / 11, 5)))
        kind, rot, k = flower if patch > .04 and rnd.random() < .5 else grass, rnd.uniform(0, TAU), rnd.uniform(.65, 1.3)
        n += 1
        if math.hypot(x - UPA[0], y - UPA[1]) > 1.5:     # 脚边留空；先抽完随机数，其余草的位置不变
            link_copy(kind, x, y, height(x, y) - .03, rot, k)
    for x, y, k in ((-15, -91, 1.1), (-17, -88, .8), (15.5, -94, 1.2), (18, -92.5, .9), (25, -85, 1.3), (-26, -80, 1.2)):
        link_copy(bush, x, y, height(x, y) - .1, x, k)
    drop(grass + flower + bush)


def crag(b, c, x, y, w, d, h, seed, seg=40, rows=12):
    """层状岩崖：侧壁沿噪声进退，顶上铺草。"""
    base = height(x, y) - 2
    prof = []
    for j in range(rows + 1):
        t = j / rows
        ring = []
        for i in range(seg):
            a = TAU * i / seg
            u = Vector((math.cos(a) * 1.6 + seed, math.sin(a) * 1.6, t * 1.3))
            ledge = .10 * math.sin(t * 17 + 2 * noise.noise(u * 2))
            k = 1 - .30 * t ** 1.5 + .34 * noise.noise(u) + .13 * noise.noise(u * 3.1) + ledge * (.4 + .6 * t)
            top = h * (1 + .28 * noise.noise(Vector((math.cos(a) * 1.2, math.sin(a) * 1.2, seed + 5))))
            ring.append((x + w * k * math.cos(a), y + d * k * math.sin(a), base + top * t))
        prof.append(ring)
    v = [p for ring in prof for p in ring]
    f = [(j * seg + i, j * seg + (i + 1) % seg, (j + 1) * seg + (i + 1) % seg, (j + 1) * seg + i) for j in range(rows) for i in range(seg)]
    b.add('rock', v, f, lambda p: tuple(q * (.72 + .34 * min(1, (p.z - base) / h)) for q in (.86, .66, .50)))
    top = prof[-1]
    mid = tuple(sum(p[k] for p in top) / seg for k in range(3))
    lip = [(p[0] + (p[0] - mid[0]) * .05, p[1] + (p[1] - mid[1]) * .05, p[2] - h * .035) for p in top]
    inner = [tuple(mid[k] + (p[k] - mid[k]) * .8 for k in (0, 1)) + (p[2] + h * .05,) for p in top]
    b.add('ground', lip + inner + [(mid[0], mid[1], mid[2] + h * .09)],
          [(i, (i + 1) % seg, seg + (i + 1) % seg, seg + i) for i in range(seg)] + [(seg + i, seg + (i + 1) % seg, 2 * seg) for i in range(seg)],
          lambda p: (.42, .62, .16))
    c.cyl('COL', w, w * .8, base, base + h, 10, x, y)


def boulder(b, x, y, r, seed):
    v, f, seg, rows = [], [], 14, 9
    z = height(x, y)
    for j in range(rows + 1):
        t = -PI / 2 + PI * j / rows
        for i in range(seg):
            a = TAU * i / seg
            d = Vector((math.cos(t) * math.cos(a), math.cos(t) * math.sin(a), math.sin(t)))
            k = r * (1 + .32 * noise.noise(d * 1.4 + Vector((seed, 0, 0))) + .1 * noise.noise(d * 4))
            v.append((x + d.x * k * 1.25, y + d.y * k, z + r * .3 + d.z * k * .72))
    f = [(j * seg + i, j * seg + (i + 1) % seg, (j + 1) * seg + (i + 1) % seg, (j + 1) * seg + i) for j in range(rows) for i in range(seg)]
    b.add('rock', v, f, lambda p: tuple(q * (.6 + .5 * min(1, max(0, (p.z - z) / r))) for q in (.82, .76, .68)))


def rocks(b, c):
    for k, (x, y, w, d, h) in enumerate(((62, -46, 17, 12, 20), (84, -30, 22, 16, 30), (-66, -40, 15, 11, 15), (-92, -18, 24, 18, 26),
                                         (120, 40, 30, 24, 40), (-130, 60, 34, 26, 44), (60, 140, 30, 24, 36))):
        crag(b, c, x, y, w, d, h, k * 3.7)
    for k, (x, y, r) in enumerate(((-13, -84, 1.5), (-15, -82, .8), (-3, -75, 1.1), (18, -96, 1.7), (20.5, -95, .9), (27, -78, 1.8), (-22, -95, 1.2), (30, -90, 1))):
        boulder(b, x, y, r, k * 2.3)


def camp(b, c):
    """乌帕家的圆锥帐篷、图腾柱与篝火。"""
    x, y = 14, -80
    b.at(x, y, 0, -.45)
    c.at(x, y, 0, -.45)
    hide = lambda v: tuple(q * (.86 + .1 * math.sin(math.atan2(v.y, v.x) * 7) + .05 * math.sin(v.z * 9)) for q in (.88, .72, .50))
    cone = lambda z: 3.6 - 3.25 * z / 6.4
    seams = 16                                       # 兽皮篷面：相邻两幅略微凹陷，露出缝线与撑杆
    v, f = [], []
    rows = [0, .5, 1.0, 1.5, 2.2, 3.0, 3.8, 4.4, 4.9, 5.7, 6.4]
    for z in rows:
        for i in range(seams * 2):
            a = TAU * i / (seams * 2)
            k = cone(z) * (1 if i % 2 == 0 else .955)
            v.append((k * math.cos(a), k * math.sin(a), z))
    m = seams * 2
    for j in range(len(rows) - 1):
        for i in range(m):
            f.append((j * m + i, j * m + (i + 1) % m, (j + 1) * m + (i + 1) % m, (j + 1) * m + i))
    b.add('white', v, f, hide)
    for i in range(seams * 2):                       # 彩色锯齿饰带
        a0, a1 = TAU * i / (seams * 2), TAU * (i + 1) / (seams * 2)
        am = (a0 + a1) / 2
        at = lambda a, z, o=.05: ((cone(z) + o) * math.cos(a), (cone(z) + o) * math.sin(a), z)
        for z, h, c0, c1 in ((.55, .75, '#b8432e', '#e0a43a'), (3.0, .6, '#2f7d86', '#b8432e')):
            b.add('white', [at(a0, z), at(a1, z), at(am, z + h)], [(0, 1, 2)], c0)
            b.add('white', [at(a0, z + h), at(am, z + h), at(a0, z + h * .45)], [(1, 0, 2)], c1)
            b.add('white', [at(a0, z - .2), at(a1, z - .2), at(a1, z - .06), at(a0, z - .06)], [(0, 1, 2, 3)], '#7a3b26')
        b.add('white', [at(a0, 5.3), at(a1, 5.3), at(a1, 5.6), at(a0, 5.6)], [(0, 1, 2, 3)], '#b8432e')
    b.add('dark', [(-1.1, -3.72, .02), (1.1, -3.72, .02), (.12, -2.02, 3.3), (-.12, -2.02, 3.3)], [(0, 1, 2, 3)])
    for s in (-1, 1):                                # 掀开的门帘
        q = [(s * 1.1, -3.78, .02), (s * 2.0, -3.5, .05), (s * .5, -2.05, 3.3), (s * .12, -2.06, 3.3)]
        b.add('white', q, [(0, 1, 2, 3), (3, 2, 1, 0)], '#d8b888')
    for k in range(5):
        b.tube('wood', [(-.28, -1.98 + .32 * k * .5, 3.5 + k * .34), (.28, -1.98 + .32 * k * .5, 3.5 + k * .34)], .03, 4)
    for i in range(9):
        a = TAU * i / 9 + .2
        b.tube('wood', [(.42 * math.cos(a), .42 * math.sin(a), 5.7), (-.75 * math.cos(a), -.75 * math.sin(a), 8.1 + .3 * math.sin(i * 3))], .06, 5)
    c.cyl('COL', 3.7, .4, 0, 6.4, 12)
    b.at(7.6, -76.5)
    c.at(7.6, -76.5)
    for k, col in enumerate(('#a8552f', '#c08a3e', '#8a5a34', '#a8552f')):
        z = k * 1.5
        b.lathe('paint', [(.75, z), (.85, z + .2), (.8, z + 1.3), (.7, z + 1.5)], 10, color=col)
        for s in (-1, 1):
            b.ball('paint', (s * .3, -.74, z + .95), (.17, .1, .2), 10, 6, color='#fff6e4')
            b.ball('paint', (s * .3, -.83, z + .95), (.08, .05, .1), 8, 5, color='#17130f')
        b.box('paint', 0, -.8, z + .35, .7, .14, .16, color='#fff6e4')
        spike = [(0, -.75, z + .75), (0, -1.15, z + .62)]
        b.tube('paint', spike, [.14, .02], 6, '#e3a72f')
    for s in (-1, 1):
        b.box('paint', s * 1.6, 0, 4.9, 2, .16, .7, color='#9a5a34')
    b.lathe('paint', [(.75, 6), (0, 6.02)], 10, color='#b5552f')
    c.cyl('COL', .95, .95, 0, 6, 8)
    b.at(9.5, -88)
    for i in range(9):
        a = TAU * i / 9
        b.ball('stone', (.95 * math.cos(a), .95 * math.sin(a), .1), (.28, .24, .2), 8, 6)
    for i in range(4):
        a = PI * i / 4
        b.tube('wood', [(.7 * math.cos(a), .7 * math.sin(a), .08), (-.5 * math.cos(a), -.5 * math.sin(a), .42)], .08, 6)
    b.at()
    c.at()
    anchor('upa', *UPA, 0)
    anchor('takeoff', 0, -96, 0)


def mountains(b):
    """远山剪影环，交给雾融进天际线。"""
    for ring, (r, h, col) in enumerate(((1750, 210, (.16, .27, .30)), (2500, 380, (.24, .36, .46)))):
        seg = 180
        v = []
        for i in range(seg):
            a = TAU * i / seg
            n = noise.noise(Vector((math.cos(a) * 5, math.sin(a) * 5, ring * 7)))
            n2 = noise.noise(Vector((math.cos(a) * 17, math.sin(a) * 17, ring * 7 + 2)))
            top = h * max(.12, .5 + n * .9 + n2 * .35)
            v += [((r - 260) * math.cos(a), (r - 260) * math.sin(a), -20), (r * math.cos(a), r * math.sin(a), top)]
        f = []
        for i in range(seg):
            n = (i + 1) % seg
            f.append((2 * i, 2 * i + 1, 2 * n + 1, 2 * n))
        b.add('ground', v, f, lambda p, col=col, h=h: tuple(c + (.9 - c) * max(0, p.z / h - .72) * 2 for c in col))


def build():
    reset()
    b, c = Builder('sanctuary'), Builder('sanctuary')
    terrain(b, c)
    forest()
    meadow()
    rocks(b, c)
    camp(b, c)
    mountains(b)
    b.build(70, ao=.9)
    c.build()
    export('sanctuary.glb')


if __name__ == '__main__':
    build()
