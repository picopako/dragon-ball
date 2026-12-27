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


def crown(b, c, r, cards, size, seed, tint=(1, 1, 1), cell='cluster', core=(.055, .13, .035), low=.42, hold=.74):
    """椭球树冠：内部一个暗色实心核挡住天空，外面铺叶片团面片。"""
    rnd = random.Random(seed)
    c, r = Vector(c), Vector(r if not isinstance(r, (int, float)) else (r, r, r))
    if hold:
        b.ball('leaf', c, tuple(r * hold), *((8, 6) if cards > 24 else (5, 4)), color=lambda v: core)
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
    rings = 17                                       # 落叶留下的一节节鳞环：每节上沿外翻，再缩回去
    pts, radii = [], []
    for t in ((k + f) / rings for k in range(rings) for f in (0, .78, .97)) if near else (0, .1, .4, .7, 1):
        pts.append((.9 * t ** 2, .15 * math.sin(t * 3), top * t))
        radii.append(.30 - .15 * t + .12 * max(0, 1 - t * 8) + ((t * rings) % 1) * .055)
    if near:
        pts.append((.9, .15 * math.sin(3), top))
        radii.append(.15)

    def bark(v):                                     # 凹处深、外沿浅，绕圈再带一点深浅不一
        k = (v.z / top * rings + 1e-3) % 1 if near else .6
        a = math.atan2(v.y, v.x - .9 * (v.z / top) ** 2)
        tone = .52 + .62 * k + .10 * math.sin(a * 5 + int(v.z / top * rings) * 2.3)
        return tuple(q * tone for q in (.43, .31, .19))
    b.tube('paint', pts, radii, 10 if near else 5, bark)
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


def blossom(b, c, d, r, tint):
    """五瓣小花：每瓣一个菱形，花心亮黄，瓣尖略向后翻。"""
    u = d.orthogonal().normalized()
    w = d.cross(u)
    out = lambda a, k, h: c + (u * math.cos(a) + w * math.sin(a)) * r * k + d * r * h
    verts, faces = [c + d * r * .25], []
    for i in range(5):
        a = TAU * i / 5
        n = len(verts)
        verts += [out(a - .5, .62, .22), out(a, 1.0, .02), out(a + .5, .62, .22)]
        faces.append((0, n, n + 1, n + 2))
    b.add('paint', verts, faces, lambda v: (1.0, .66, .08) if (v - verts[0]).length < 1e-4 else tuple(q * (.55 + .45 * (v - c).length / r) for q in tint))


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
            blossom(b, p, Vector((p.x, p.y, p.z - .1)).normalized(), .12, ((.90, .14, .21), (1.0, .88, .55), (.92, .38, .03))[k % 3])
    return b.build(60, into='leaf')


# 树形：主干折线，以及每团叶子的 (x, y, z, 半径, 从主干第几个点伸出枝条；None 为不画枝)。
# 叶团大小悬殊、左右不对称，之间留空，让枝条露出来（概念图 01 左侧那棵）。
SHAPES = {
    'oak': ([(0, 0, -.8), (.05, 0, .5), (.38, .1, 1.9), (.25, .3, 3.3), (-.25, .1, 4.8), (-.1, 0, 6.6)],
            [(-.3, .1, 7.7, 2.05, 5), (1.7, -.5, 6.9, 1.5, 4), (3.1, .5, 5.0, 1.55, 3), (-2.3, -.9, 6.0, 1.7, 4),
             (-3.3, .9, 4.4, 1.15, 3), (.7, 2.3, 5.7, 1.6, 4), (.2, -2.6, 4.7, 1.4, 3), (-1.2, 2.2, 7.0, 1.25, None)]),
    # 伞形：分叉低，冠幅约 10 m，几层叶盘错开
    'elm': ([(0, 0, -.8), (-.1, 0, .5), (-.45, .1, 1.8), (-.1, .1, 3.2), (.5, 0, 4.6), (.8, .1, 6.2)],
            [(1.0, .2, 7.2, 1.8, 5), (3.4, .3, 6.2, 1.5, 4), (-2.0, .9, 6.3, 1.65, 3), (-3.9, -.3, 5.2, 1.2, 3),
             (.4, -2.7, 5.9, 1.5, 4), (1.6, 2.8, 5.5, 1.45, 3), (-.7, -.9, 7.6, 1.2, None)]),
    # 直立：高约 12 m，窄冠，枝条上举
    'poplar': ([(0, 0, -.8), (0, 0, .6), (.12, 0, 2.6), (-.1, .1, 5.0), (.1, 0, 7.6), (0, 0, 9.8)],
               [(.55, .1, 4.3, 1.15, 2), (-.6, .2, 5.7, 1.3, 2), (.4, -.45, 7.2, 1.35, 3), (-.25, .35, 8.7, 1.2, 4), (.15, 0, 10.5, .95, None)]),
}
TINTS = {'oak': (1.42, 1.38, .92), 'elm': (2.05, 1.72, .78), 'poplar': (1.12, 1.36, 1.0)}
BARK = '#76604a'


def tree(name='oak', near=True, seed=1, height=9.0, shape='oak', b=None, at=(0, 0, 0)):
    """阔叶树：弯曲的主干、露在外面的枝条、大小不一的叶团。给出 b 时只累积几何，用来拼成树丛。"""
    own = b is None
    b = b or Builder(name)
    rnd = random.Random(seed)
    k, o = height / 9, Vector(at)
    put = lambda pts: [tuple(o + Vector(p) * k) for p in pts]
    trunk, puffs = SHAPES[shape]
    if near:
        b.tube('paint', put(trunk), [.72, .52, .40, .31, .21, .09], 7, BARK)
        for i in range(4):                           # 露出地面的板根
            a = TAU * i / 4 + rnd.uniform(-.4, .4)
            c, s = math.cos(a), math.sin(a)
            b.tube('paint', put([(.3 * c, .3 * s, .95), (.62 * c, .62 * s, .3), (1.25 * c, 1.25 * s, -.12)]), [.2, .2, .06], 4, BARK)
    else:
        b.tube('paint', put([trunk[0], trunk[2], trunk[4]]), [.62, .4, .22], 4, BARK)
    top = max(p[2] + p[3] for p in puffs)
    floor = min(p[2] - p[3] for p in puffs)
    tint = TINTS[shape]
    if not near:                                     # 低模只留一个内核挡光，叶团本身不再各带一个
        x, y, z, r, _ = puffs[0]
        b.ball('leaf', tuple(o + Vector((x * .5, y * .5, z - .8)) * k), (r * .9 * k, r * .9 * k, r * .7 * k), 5, 4, color=lambda v: (.15, .29, .08))
    for i, (x, y, z, r, joint) in enumerate(puffs):
        c = Vector((x, y, z)) + Vector((rnd.uniform(-.2, .2), rnd.uniform(-.2, .2), rnd.uniform(-.15, .15)))
        if joint is not None and (near or i in (2, 4)) and shape != 'poplar':
            p = Vector(trunk[joint - 1])
            mid = p.lerp(c, .55) + Vector((0, 0, -.35))
            b.tube('paint', put([p, mid, c] if near else [p, c]), [.2, .13, .05] if near else [.18, .06], 4 if near else 3, BARK)
        up = (z - floor) / (top - floor)             # 受光：顶上的叶团亮黄绿，压在下面的叶团沉到暗绿
        g = (.66 + .52 * up) * (1 if near else 1.12)
        warm = (tint[0] * (.86 + .2 * up) * g, tint[1] * g, tint[2] * (1.12 - .24 * up) * g)
        flat = .74 if shape != 'poplar' else 1.2
        crown(b, o + c * k, (r * rnd.uniform(1.0, 1.22) * k, r * rnd.uniform(.9, 1.1) * k, r * flat * k), 23 if near else 13,
              (.62 * r ** .5 if near else .62 * r) * k, seed * 9 + i, warm, low=.26, core=(.11, .22, .06), hold=.52 if near else 0)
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


def reed(name='reed', blades=15):
    """前景的深色长草：一丛弯垂的叶片，每片 5 个三角形，不用贴图。"""
    b = Builder(name)
    rnd = random.Random(17)
    for i in range(blades):
        a = i * 2.39996
        out, side = Vector((math.cos(a), math.sin(a), 0)), Vector((-math.sin(a), math.cos(a), 0))
        ln, lean, w = rnd.uniform(.75, 1.35), rnd.uniform(.25, .75), rnd.uniform(.035, .055)
        root = out * rnd.uniform(.02, .22)
        at = lambda t: root + out * ln * lean * t ** 1.8 + Vector((0, 0, ln * (t - .38 * lean * t ** 3) - .06))
        v = [q for t, k in ((0, .7), (.38, 1), (.74, .7)) for q in (at(t) - side * w * k, at(t) + side * w * k)] + [at(1)]
        tone = rnd.uniform(.8, 1.2)
        b.add('paint', v, [(0, 1, 3, 2), (2, 3, 5, 4), (4, 5, 6)],
              lambda p, g=tone: tuple(q * g * (.55 + .75 * max(0, p.z)) for q in (.12, .30, .07)), None, None, [(0, 0, 1)] * 7)
    return b.build(60, into='leaf')


def dandelion(name='dandelion'):
    """蒲公英：细茎加绒球，绒球由放射的细三角拼成。"""
    b = Builder(name)
    for j, (x, y, h, r) in enumerate(((0, 0, .78, .15), (.26, .12, .56, .12), (-.17, .22, .42, .11))):
        c = Vector((x, y, h))
        b.tube('paint', [(x * .6, y * .6, -.05), tuple(c)], [.012, .009], 3, '#7f9a4a')
        b.ball('paint', tuple(c), r * .66, 6, 5, color=lambda v, c=c: tuple(q * (.62 + 1.6 * max(-.1, min(.2, v.z - c.z))) for q in (.90, .92, .84)))
        for i in range(44):
            z = 1 - 2 * (i + .5) / 44
            a, s = i * 2.39996 + j, math.sqrt(1 - z * z)
            d = Vector((s * math.cos(a), s * math.sin(a), z))
            u, _ = _basis(d, i * 1.3)
            b.add('paint', [c + d * r * .2, c + d * r - u * r * .1, c + d * r + u * r * .1], [(0, 1, 2)], '#f6f7f2', None, None, [(0, 0, 1)] * 3)
    return b.build(60, into='leaf')
