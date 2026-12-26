"""植被：贴叶片图集的面片组成树冠，法线从树冠中心向外，受光像一整团叶子而不是一堆纸片。"""
import math
import random

from mathutils import Vector

from common import PI, TAU, Builder


def _basis(d, roll):
    d = Vector(d).normalized()
    ref = Vector((0, 0, 1)) if abs(d.z) < .9 else Vector((1, 0, 0))
    x = ref.cross(d).normalized()
    y = d.cross(x)
    return x * math.cos(roll) + y * math.sin(roll), y * math.cos(roll) - x * math.sin(roll)


def crown(b, c, r, cards, size, seed, tint=(1, 1, 1), cell='cluster', core=(.055, .13, .035), low=.42):
    """椭球树冠：内部一个暗色实心核挡住天空，外面铺叶片团面片。"""
    rnd = random.Random(seed)
    c, r = Vector(c), Vector(r if not isinstance(r, (int, float)) else (r, r, r))
    b.ball('leaf', c, tuple(r * .74), *((8, 6) if cards > 12 else (5, 4)), color=lambda v: core)
    for i in range(cards):
        z = 1 - 2 * (i + .5) / cards
        a = i * 2.39996 + rnd.uniform(-.3, .3)
        s = math.sqrt(1 - z * z)
        d = Vector((s * math.cos(a), s * math.sin(a), z))
        p = c + Vector((d.x * r.x, d.y * r.y, d.z * r.z)) * rnd.uniform(.74, 1.0)
        face = (d + Vector((rnd.uniform(-.5, .5), rnd.uniform(-.5, .5), rnd.uniform(-.2, .6)))).normalized()
        u, w = _basis(face, rnd.uniform(0, TAU))
        k = size * rnd.uniform(.8, 1.2)
        n = (d * .8 + Vector((0, 0, .45))).normalized()
        shade = (low + (1.12 - low) * (z * .5 + .5) ** .8) * rnd.uniform(.86, 1.12)
        q = [p - u * k - w * k, p + u * k - w * k, p + u * k + w * k, p - u * k + w * k]
        b.card(cell, *q, color=lambda v, s=shade: tuple(t * s for t in tint), normals=[n] * 4, flip=i % 2 == 1)


def strip(b, cell, spine, sides, half, color, fold=0.0, along='v', normal=None):
    """沿脊线的叶片长条，左右两半可沿中脉折起。spine: 位置，sides: 横向单位向量，half: 各处半宽。"""
    from textures import CELLS
    u0, v0, u1, v1 = CELLS[cell]
    n = len(spine)
    verts, faces, uvs, normals = [], [], [], []
    for k, (p, s, h) in enumerate(zip(spine, sides, half)):
        p, s = Vector(p), Vector(s)
        t = (Vector(spine[min(k + 1, n - 1)]) - Vector(spine[max(k - 1, 0)])).normalized()
        up = s.cross(t).normalized()
        if up.z < 0:
            up = -up
        verts += [p - s * h + up * fold * h, p, p + s * h + up * fold * h]
        nn = (up + Vector((0, 0, .8))).normalized() if normal is None else Vector(normal)
        normals += [nn - s * .35, nn, nn + s * .35]
    for k in range(n - 1):
        for e in (0, 1):
            o = k * 3 + e
            faces.append((o, o + 1, o + 4, o + 3))
            q = []
            for i, j in ((e, k), (e + 1, k), (e + 1, k + 1), (e, k + 1)):
                a, c = i / 2, j / (n - 1)
                q.append((u0 + (u1 - u0) * (a if along == 'v' else c), v0 + (v1 - v0) * (c if along == 'v' else a)))
            uvs.append(q)
    b.add('leaf', verts, faces, color, None, uvs, normals)


def palm(name='palm', near=True):
    """椰子树：带环纹的弯曲细干 + 三层下垂羽叶。"""
    b = Builder(name)
    fronds, seg = (22, 7) if near else (11, 4)
    top = 8.2
    n = 14 if near else 5
    pts, radii = [], []
    for k in range(n):
        t = k / (n - 1)
        pts.append((.9 * t ** 2, .15 * math.sin(t * 3), top * t))
        radii.append(.30 - .15 * t + (.03 if k % 2 else 0) + .12 * max(0, 1 - t * 8))
    bark = lambda v: tuple(q * (.75 + .25 * math.sin(v.z * 9)) for q in (.42, .29, .17))
    b.tube('paint', pts, radii, 9 if near else 5, bark)
    tip = Vector(pts[-1])
    rnd = random.Random(3)
    for i in range(fronds):
        a = i * 2.39996 + rnd.uniform(-.1, .1)
        layer = i / fronds                              # 0 顶部直立，1 底部下垂
        ln = 3.9 - .5 * abs(layer - .5) + rnd.uniform(-.2, .2)
        lift, sag = 1.35 - 1.5 * layer, 1.5 + 1.5 * layer
        out = Vector((math.cos(a), math.sin(a), 0))
        side = Vector((-math.sin(a), math.cos(a), 0))
        spine = []
        for k in range(seg):
            t = k / (seg - 1)
            spine.append(tip + out * ln * (t - .16 * t ** 3) + Vector((0, 0, .1 + lift * ln * .42 * t - sag * t ** 2.2)))
        tone = (1.12 - .42 * layer) * rnd.uniform(.9, 1.08)
        strip(b, 'frond', spine, [side] * seg, [.78] * seg,
              lambda v, tone=tone: tuple(q * tone * (.62 + .13 * (v - tip).length) for q in (1.02, 1.05, .8)), -.5, 'u')
    if near:
        for i in range(5):
            a = TAU * i / 5
            b.ball('paint', tuple(tip + Vector((.24 * math.cos(a), .24 * math.sin(a), -.22))), .17, 8, 6, color='#8a6a34')
    return b.build(60, into='leaf')


def shrub(name='shrub', cards=30, size=.42, puffs=4):
    """带小花的圆灌木。"""
    b = Builder(name)
    for k, (x, y, r) in enumerate(((0, 0, .8), (.62, .25, .56), (-.5, .4, .6), (.1, -.55, .56))[:puffs]):
        crown(b, (x, y, r * .72), (r, r, r * .9), cards if k == 0 else cards * 2 // 3, size, 3 + k, (1.0, 1.06, .86))
    rnd = random.Random(8)
    if cards > 12:
        for k in range(12):
            a, z = k * 2.4, rnd.uniform(.35, .95)
            p = Vector((.95 * math.cos(a) * math.sqrt(1.05 - z * z * .8), .85 * math.sin(a) * math.sqrt(1.05 - z * z * .8), .25 + z * .95))
            b.ball('paint', p, .08, 4, 3, color=('#f3697e', '#fff3c0', '#f6a52c')[k % 3])
    return b.build(60, into='leaf')


# 树形：每团树冠的 (x, y, z, 半径)。第一团在主干顶上，其余从分叉处伸出
SHAPES = {
    'oak': [(0, 0, 6.6, 2.5), (2.1, .3, 5.3, 1.8), (-2.1, .6, 5.6, 1.9), (.3, -2.0, 5.2, 1.75), (-.4, 2.0, 5.4, 1.7), (.7, .2, 8.2, 1.6)],
    # 伞形：主干高、冠幅约 9.5 m，层次横向铺开
    'elm': [(0, .2, 6.9, 2.0), (3.0, .5, 5.9, 1.75), (-2.9, .9, 6.3, 1.85), (.7, -2.9, 5.7, 1.7), (-.6, 2.9, 6.1, 1.7), (1.3, .9, 7.9, 1.45)],
    # 直立：高约 12 m，窄冠
    'poplar': [(0, 0, 6.2, 1.75), (.35, .2, 4.2, 1.45), (-.3, -.1, 8.3, 1.55), (.1, .1, 10.2, 1.1)],
}
TINTS = {'oak': (1.42, 1.38, .92), 'elm': (2.05, 1.72, .78), 'poplar': (1.12, 1.36, 1.0)}
BARK = '#76604a'


def tree(name='oak', near=True, seed=1, height=9.0, shape='oak', b=None, at=(0, 0, 0)):
    """阔叶树：粗干分叉，四到六团层叠的树冠（概念图 01）。给出 b 时只累积几何，用来拼成树丛。"""
    own = b is None
    b = b or Builder(name)
    rnd = random.Random(seed)
    k, o = height / 9, Vector(at)
    put = lambda pts: [tuple(o + Vector(p)) for p in pts]
    fork = 3.6 if shape != 'poplar' else 5.5
    b.tube('paint', put([(0, 0, -.8), (.1, 0, .4), (.28, .1, 1.9), (.1, .2, fork * k)]), [.75, .5, .4, .3], 8 if near else 4, BARK)
    if near:                                         # 露出地面的板根
        for i in range(5):
            a = TAU * i / 5 + rnd.uniform(-.3, .3)
            c, s = math.cos(a), math.sin(a)
            b.tube('paint', put([(.3 * c, .3 * s, .95), (.62 * c, .62 * s, .3), (1.25 * c, 1.25 * s, -.12)]), [.2, .2, .06], 5, BARK)
    puffs = SHAPES[shape]
    for i, (x, y, z, r) in enumerate(puffs if near else puffs[:5]):
        c = Vector((x, y, z)) * k + Vector((rnd.uniform(-.3, .3), rnd.uniform(-.3, .3), rnd.uniform(-.2, .2)))
        if near and 0 < i < 5 and shape != 'poplar':
            b.tube('paint', put([(.2, .15, 2.4 * k), tuple(c * .6 + Vector((0, 0, 1.2 * k))), tuple(c)]), [.22, .15, .06], 5, BARK)
        crown(b, o + c, (r * k, r * k, r * (.82 if shape != 'poplar' else 1.15) * k), 34 if near else 12, (.92 if near else 1.3) * k, seed * 9 + i,
              TINTS[shape] if near else tuple(1.18 * q for q in TINTS[shape]),    # 低模面片少，内核露得多，都要提亮才和近景接得上
              core=(.09, .20, .055) if near else (.17, .33, .09))
    return b.build(60, into='leaf') if own else None


def grove():
    """树丛：七棵树拼成一团，340 m 外用它代替单棵；110 m 以外换成贴片，飞近了才画网格。"""
    b = Builder('grove')
    rnd = random.Random(31)
    for i in range(7):
        a, d = i * 2.39996, 3.4 * math.sqrt(i) + rnd.uniform(-.6, .6)
        shape = ('oak', 'elm', 'oak', 'poplar', 'oak', 'elm', 'oak')[i]
        tree(shape=shape, near=False, seed=40 + i, height=(10.5 if i < 3 else 8.5) * rnd.uniform(.85, 1.15), b=b, at=(d * math.cos(a), d * math.sin(a), 0))
    return b.build(60, into='leaf')


def conifer(name='pine', near=True):
    b = Builder(name)
    b.tube('paint', [(0, 0, -1), (0, 0, 6)], [.36, .16], 6 if near else 4, '#6b4a30')
    layers = 7 if near else 3
    for j in range(layers):
        t = j / layers
        z, r = 1.6 + 8 * t, 2.9 * (1 - t) ** .85 + .25
        n = max(5, int((13 if near else 6) * (1 - t * .6)))
        for i in range(n):
            a = TAU * i / n + j * .7
            o, s = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
            p0, p1 = Vector((0, 0, z + 1.5 * (1.1 - t))), o * r * 1.12 + Vector((0, 0, z - .5))
            w = r * TAU / n * .62 + .25
            nn = (o + Vector((0, 0, .9))).normalized()
            g = (.62 + .5 * t) * (1 + .1 * math.sin(i * 7))
            b.card('needle', p1 - s * w, p1 + s * w, p0 + s * w * .5, p0 - s * w * .5, color=lambda v, g=g: (g * .8, g * .95, g * .8), normals=[nn] * 4)
    return b.build(60, into='leaf')


def cypress(name='cypress', near=True):
    b = Builder(name)
    b.tube('paint', [(0, 0, 0), (0, 0, .8)], [.16, .12], 5, '#6d4a2c')
    rings = 7 if near else 3
    b.ball('leaf', (0, 0, 2.5), (.5, .5, 2.0), 7, 6, color=lambda v: (.04, .11, .045))
    for j in range(rings):
        t = j / (rings - 1)
        z, r = .75 + 3.3 * t, .82 * math.sin(PI * (.28 + .6 * t)) + .05
        n = 8 if near else 5
        for i in range(n):
            a = TAU * i / n + j * .45
            o, s = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
            h, w = (.75 if near else 1.3), r * PI / n * 1.5
            p = o * r * .88 + Vector((0, 0, z))
            g = (.62 + .55 * t) * (1 + .12 * math.sin(i * 5 + j))
            b.card('needle', p - s * w - Vector((0, 0, h * .6)) + o * .06, p + s * w - Vector((0, 0, h * .6)) + o * .06,
                   p * .92 + s * w * .7 + Vector((0, 0, h * .95 + z * .08)), p * .92 - s * w * .7 + Vector((0, 0, h * .95 + z * .08)),
                   color=lambda v, g=g: (g * .82, g, g * .82), normals=[(o + Vector((0, 0, .35))).normalized()] * 4)
    return b.build(60, into='leaf')


def topiary(name='topiary', near=True):
    b = Builder(name)
    b.tube('paint', [(0, 0, 0), (.08, 0, 1), (0, 0, 2.3)], [.17, .12, .1], 7, '#7a563a')
    crown(b, (0, 0, 3.1), (1.35, 1.35, 1.2), 60 if near else 12, .55 if near else 1.05, 5, (1.0, 1.04, .84))
    return b.build(60, into='leaf')


def broadleaf():
    """盆栽大叶植物（概念图 04 前景的蕉叶）。"""
    b = Builder('fern')
    rnd = random.Random(6)
    for i in range(14):
        a, lean = i * 2.39996, .10 + .95 * (i / 13) ** 1.1
        ln = 2.9 - .9 * lean + rnd.uniform(-.15, .15)
        out, side = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
        spine = [out * ln * lean * t ** 1.25 + Vector((0, 0, ln * (t - .5 * lean * t ** 2.4))) for t in (k / 6 for k in range(7))]
        tone = .72 + .42 * (1 - lean) + rnd.uniform(-.06, .1)
        strip(b, 'broad', spine, [side] * 7, [.44 * (1.15 - .3 * lean)] * 7, lambda v, g=tone: tuple(q * g * (.7 + .16 * v.z) for q in (1, 1.05, .85)), .28)
    return b.build(60)


def tuft(name='tuft', cell='tuft', width=.8, height=.62, n=3, tint=(1, 1, .9)):
    """交叉面片草簇；法线全部朝上，与地面同亮。"""
    b = Builder(name)
    for i in range(n):
        a = PI * i / n + .3
        s = Vector((math.cos(a), math.sin(a), 0)) * width
        lean = Vector((-math.sin(a), math.cos(a), 0)) * .12 * (-1) ** i
        top = Vector((0, 0, height)) + lean
        b.card(cell, -s, s, s + top, -s + top, color=lambda v: tuple(q * (.62 + .5 * v.z / height) for q in tint), normals=[(0, 0, 1)] * 4)
    return b.build(60)
