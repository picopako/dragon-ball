"""圣地卡林：塔底草原、林带、乌帕的帐篷与远山。原点为塔底中心，z=0 为地面。"""
import math
import random

import bpy  # noqa: F401
from mathutils import noise, Vector

import foliage
from common import PI, TAU, Builder, anchor, drop, export, link_copy, reset


CRAGS = ((62, -46, 17, 12, 20), (84, -30, 22, 16, 30), (-66, -40, 15, 11, 15), (-92, -18, 24, 18, 26),
         (120, 40, 30, 24, 40), (-130, 60, 34, 26, 44), (60, 140, 30, 24, 36))      # 岩崖：x, y, 半宽, 半深, 高
BOULDERS = ((-13, -84, 1.5), (-15, -82, .8), (-3, -75, 1.1), (18, -96, 1.7), (20.5, -95, .9), (27, -78, 1.8), (-22, -95, 1.2), (30, -90, 1),
            (8.6, -95.4, 1.35), (-9.5, -98.5, 1.7), (9.5, -102, 1.5))      # 末三块在起飞点两侧，背后有灌木
SEG = 144                        # 地面极坐标网格的方位分段
RADII = [0, 14, 24, 34, 45, 56, 68, 80] + [80 * 1.125 ** i for i in range(1, 31)]
SOLID = 30                       # 前 30 圈（到 1067 m）参与碰撞；筋斗云最远飞到 900 m


def ease(a, b, v):
    t = min(1, max(0, (v - a) / (b - a)))        # b < a 时为递减
    return t * t * (3 - 2 * t)


def fbm(x, y, size, seed):
    return noise.noise(Vector((x / size, y / size, seed))) + .45 * noise.noise(Vector((x / size * 2.8, y / size * 2.8, seed + 6)))


def lay(x, y):
    """不含崖脚的地形：塔底 70 m 内平坦，之外缓坡；340 m 起是连绵的山丘，挡住笔直的地平线。"""
    d = math.hypot(x, y)
    n = fbm(x, y, 170, 3)
    hills = ease(330, 620, d) * (1 - .55 * ease(1100, 1900, d)) * max(0, .42 + fbm(x, y, 260, 21)) * 92
    return ease(70, 330, d) * (n * 20 + 5) + hills + ease(900, 1800, d) * 26 * (1 + n)


def height(x, y):
    """岩崖脚下堆起草坡，把石墩和草地接起来：只抬高已有的地面网格，不加面。"""
    skirt = 0
    for cx, cy, w, d, h in CRAGS:
        q = math.hypot((x - cx) / (w + 4), (y - cy) / (d + 4))
        if q < 2.1:
            a = math.atan2(y - cy, x - cx)
            skirt = max(skirt, h * (.30 + .12 * math.sin(a * 3 + cx)) * ease(2.1, .85, q))
    return lay(x, y) + skirt


def ground(x, y):
    """地面网格上的实际高度：远处网格格距几十米，直接用 height() 摆树会悬空或埋住。"""
    d, a = math.hypot(x, y), math.atan2(y, x) % TAU / TAU * SEG
    j = min(len(RADII) - 2, max(k for k, r in enumerate(RADII) if r <= d))
    i, u, v = int(a), a - int(a), (d - RADII[j]) / (RADII[j + 1] - RADII[j])
    h = lambda r, s: height(r * math.cos(TAU * s / SEG), r * math.sin(TAU * s / SEG))
    return (1 - v) * ((1 - u) * h(RADII[j], i) + u * h(RADII[j], i + 1)) + v * ((1 - u) * h(RADII[j + 1], i) + u * h(RADII[j + 1], i + 1))


def trail(y):
    """小径中线的 x。着色在运行时的地面材质里完成（src/world/assets.ts 的 TRAIL，两处须一致）。"""
    s = abs(y)
    return 3 * math.sin(s / 14) - math.copysign(1, y) * 30 * ease(70, 260, s) * math.sin(s / 60)


def wood(x, y):
    """林地密度 0..1：大片林团叠加小林隙。塔、营地、起飞航线与小径两侧留空。"""
    d = math.hypot(x, y)
    open_ = min(ease(34, 48, d), max(ease(24, 40, abs(x - 4)), ease(-118, -134, y), ease(-8, 6, y)))
    if d < 430:
        open_ = min(open_, ease(4, 10, abs(x - trail(y))))
    return open_ * ease(.02, .34, fbm(x, y, 105, 7) + .08)


def inside_crag(x, y):
    return any(math.hypot((x - q[0]) / q[2], (y - q[1]) / q[3]) < 1.15 for q in CRAGS)


def terrain(b, c):
    """极坐标网格：近处细、远处粗。"""
    v = [(0, 0, 0)]
    for r in RADII[1:]:
        for i in range(SEG):
            x, y = r * math.cos(TAU * i / SEG), r * math.sin(TAU * i / SEG)
            v.append((x, y, height(x, y)))
    f = [(0, 1 + i, 1 + (i + 1) % SEG) for i in range(SEG)]
    for j in range(len(RADII) - 2):
        for i in range(SEG):
            n = (i + 1) % SEG
            p, q = 1 + j * SEG, 1 + (j + 1) * SEG
            f.append((p + i, q + i, q + n, p + n))

    def color(p):
        n = ease(-.55, .55, fbm(p.x, p.y, 64, 1))               # 嫩黄绿与青绿成片交替
        m = noise.noise(Vector((p.x / 15, p.y / 15, 5)))
        g = Vector((.27, .50, .13)).lerp(Vector((.60, .72, .20)), n) * (1 + .10 * m)
        g = g.lerp(Vector((.15, .30, .085)), .72 * wood(p.x, p.y))   # 林下阴影
        near = max(0, 1 - max(0, math.hypot(p.x, p.y) - 13) / 10, 1 - math.hypot(p.x - 7, p.y + 82) / 11)
        return tuple(g.lerp(Vector((.95, .66, .42)), min(1, near * 1.3)))

    b.add('ground', v, f, color)
    keep = 1 + (SOLID - 1) * SEG
    c.add('COL', v[:keep], [q for q in f if max(q) < keep])


def forest():
    """成簇的树林：林团中间高大密集，边缘矮小并接灌木，林间是空地。340 m 外改用整丛的树。"""
    rnd = random.Random(4)
    kinds = {'oak': foliage.tree(), 'elm': foliage.tree('elm', seed=2, shape='elm'), 'poplar': foliage.tree('poplar', seed=3, shape='poplar'),
             'pine': foliage.conifer(), 'bush': foliage.shrub('bush', 24, .5), 'grove': foliage.grove()}
    foliage.tree('LOD1_oak', False)
    foliage.tree('LOD1_elm', False, seed=2, shape='elm')
    foliage.tree('LOD1_poplar', False, seed=3, shape='poplar')
    foliage.conifer('LOD1_pine', False)
    foliage.shrub('LOD1_bush', 7, .85, 3)
    taken = {}

    def free(x, y, gap):
        i, j = int(x // 30), int(y // 30)
        if any(math.hypot(x - u, y - w) < max(gap, g) for p in (-1, 0, 1) for q in (-1, 0, 1) for u, w, g in taken.get((i + p, j + q), ())):
            return False
        taken.setdefault((i, j), []).append((x, y, gap))
        return True

    def put(kind, x, y, k):
        link_copy(kinds[kind], x, y, ground(x, y) - (1.6 * k if kind == 'grove' else .05), rnd.uniform(0, TAU), k)

    count = dict.fromkeys(kinds, 0)
    for x, y, k in ((-24, -72, 1.05), (-33, -86, 1.3), (38, -70, 1.1)):     # 营地两侧的近景大树
        put('oak', x, y, k)
        free(x, y, 6)
    for _ in range(16000):
        a, d = rnd.uniform(0, TAU), 340 * math.sqrt(rnd.uniform(.012, 1))
        x, y = d * math.cos(a), d * math.sin(a)
        w = wood(x, y)
        if w < .12 or inside_crag(x, y):
            continue
        edge = w < .5
        if rnd.random() < (.55 if edge else .16):
            if free(x, y, 2.4 + d / 90):
                put('bush', x, y, rnd.uniform(.9, 2.0))
                count['bush'] += 1
            continue
        if not free(x, y, (4.6 if w > .8 else 5.8) + d / 42):
            continue
        dry = noise.noise(Vector((x / 80, y / 80, 33)))           # 同一片林子以一两种树为主
        r = rnd.random()
        kind = ('pine' if r < .7 else 'poplar') if dry > .3 else ('elm' if r < .6 else 'oak') if dry < -.12 else ('oak' if r < .72 else 'poplar' if r < .86 else 'elm')
        put(kind, x, y, (rnd.uniform(.6, .95) if edge else rnd.uniform(.9, 1.45)) * (1 + d / 1500))
        count[kind] += 1
    for _ in range(26000):
        a, d = rnd.uniform(0, TAU), rnd.uniform(345, 1250)
        x, y = d * math.cos(a), d * math.sin(a)
        if wood(x, y) > .22 and free(x, y, 12.5 + d / 110):
            put('grove', x, y, rnd.uniform(.85, 1.35) * (1 + d / 2400))
            count['grove'] += 1
    sedge = foliage.tuft('sedge', width=.85, height=.6, n=4, tint=(.95, 1.3, .85))
    for _ in range(7000):                            # 林下的深绿草丛
        a, d = rnd.uniform(0, TAU), 300 * math.sqrt(rnd.uniform(.015, 1))
        x, y = d * math.cos(a), d * math.sin(a)
        if wood(x, y) > .25 and not inside_crag(x, y) and noise.noise(Vector((x / 9, y / 9, 41))) > .05:
            link_copy(sedge, x, y, ground(x, y) - .05, rnd.uniform(0, TAU), rnd.uniform(.7, 1.5))
    drop(sedge)
    print('[forest]', count)
    for o in kinds.values():
        drop(o)


UPA = (3.5, -95)                 # 乌帕站在起飞点右前方，出发时正好在画面里


def meadow():
    """起飞点附近的草簇与野花，远处交给地面贴图。"""
    rnd = random.Random(12)
    grass = foliage.tuft('tuft', width=.75, height=.55, tint=(1.5, 1.5, 1.0))
    flower = foliage.tuft('flower', 'flower', .95, .85, 2)
    bush = foliage.shrub('thicket', 24, .5)
    n = 0
    while n < 4200:
        a, d = rnd.uniform(0, TAU), 70 * rnd.random() ** .72
        x, y = 2 + d * math.cos(a), -84 + d * math.sin(a)
        if math.hypot(x, y) < 17 or math.hypot(x - 7, y + 82) < 4.5 or noise.noise(Vector((x / 7, y / 7, 2))) < -.28 or abs(x - trail(y)) < 1.9:
            continue
        patch = noise.noise(Vector((x / 11, y / 11, 5)))
        kind, rot, k = flower if patch > .04 and rnd.random() < .5 else grass, rnd.uniform(0, TAU), rnd.uniform(.65, 1.3)
        n += 1
        if math.hypot(x - UPA[0], y - UPA[1]) > 1.5:     # 脚边留空；先抽完随机数，其余草的位置不变
            link_copy(kind, x, y, ground(x, y) - .03, rot, k)
    n = 0
    while n < 2600:                                  # 营地之外的空地：一片一片的草与花，不进树林
        a, d = rnd.uniform(0, TAU), 230 * math.sqrt(rnd.random())
        x, y = d * math.cos(a), d * math.sin(a)
        patch = fbm(x, y, 26, 14)
        if d < 20 or math.hypot(x - 2, y + 84) < 70 or patch < .12 or wood(x, y) > .3 or abs(x - trail(y)) < 2.2 or inside_crag(x, y):
            continue
        n += 1
        link_copy(flower if patch > .34 and rnd.random() < .5 else grass, x, y, ground(x, y) - .03, rnd.uniform(0, TAU), rnd.uniform(.7, 1.4))
    for x, y, k in ((-15, -91, 1.1), (-17, -88, .8), (15.5, -94, 1.2), (18, -92.5, .9), (25, -85, 1.3), (-26, -80, 1.2)):
        link_copy(bush, x, y, height(x, y) - .1, x, k)
    reed, puff = foliage.reed(), foliage.dandelion()
    tall = [(-3.6, -91.5, 7), (-6.2, -96.5, 9), (-4.2, -101, 8), (7.6, -92.2, 8), (6.6, -100.4, 8)]       # 起飞点四周的近景框
    tall += [(x, y, 3) for x, y, r in BOULDERS] + [(rnd.uniform(-34, 34), rnd.uniform(-118, -52), 3) for _ in range(26)]
    for x, y, m in tall:
        for i in range(m):
            a, d = i * 2.39996, .55 * math.sqrt(i) + (1.5 if m == 3 else 0)
            u, w = x + d * math.cos(a), y + d * math.sin(a)
            if abs(u - trail(w)) > 2.1 and math.hypot(u - UPA[0], w - UPA[1]) > 1.6:
                link_copy(reed, u, w, ground(u, w) - .03, rnd.uniform(0, TAU), rnd.uniform(.75, 1.25) * (1.45 if m > 3 else 1))
    for x, y in ((-4.6, -93.4), (-3.9, -98.2), (-7.4, -93.0), (6.0, -91.2), (8.8, -98.0), (-9, -89), (11, -91), (-6, -85), (9, -72), (-12, -78), (-5.4, -103), (5.2, -103)):
        for i in range(3):
            u, w = x + rnd.uniform(-.9, .9), y + rnd.uniform(-.9, .9)
            link_copy(puff, u, w, ground(u, w), rnd.uniform(0, TAU), rnd.uniform(.8, 1.25))
    for x, y, r in BOULDERS[-3:]:                    # 大石背后压着灌木
        link_copy(bush, x + r * 1.25, y + r * .5, ground(x, y) - .15, x, r * .62)
        link_copy(bush, x - r * .5, y + r * 1.2, ground(x, y) - .15, y, r * .5)
    drop(grass + flower + bush + reed + puff)


def crag(b, c, x, y, w, d, h, seed, seg=40, rows=12):
    """层状岩崖：侧壁沿噪声进退，顶上铺草。"""
    base = lay(x, y) - 2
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
    for k, (x, y, w, d, h) in enumerate(CRAGS):
        crag(b, c, x, y, w, d, h, k * 3.7)
    for k, (x, y, r) in enumerate(BOULDERS):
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
