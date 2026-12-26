"""角色造型工具：样条放样、贴合曲面的五官贴片、发束、手与靴，以及带层级的部件导出。

思路是“立体的大形 + 平面的脸”：头和衣服是真实几何，眼、眉、嘴是投影到头部曲面上的薄片，
边缘锐利、不穿模，近看像赛璐珞动画而不是一堆小球。
"""
import math

import bpy
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

from common import PI, TAU, Builder, export, occlude, srgb

FRONT = Vector((0, -1, 0))


def spline(rows, steps=4):
    """Catmull-Rom 插值；rows 为任意长度的等长元组。"""
    out = []
    for i in range(len(rows) - 1):
        p0, p1, p2, p3 = rows[max(i - 1, 0)], rows[i], rows[i + 1], rows[min(i + 2, len(rows) - 1)]
        for k in range(steps):
            t = k / steps
            out.append(tuple(.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
                             for a, b, c, d in zip(p0, p1, p2, p3)))
    return out + [tuple(rows[-1])]


def loft(b, rows, color, seg=14, steps=4, front=FRONT, caps=(1, 1), fold=None, local=None):
    """沿样条放样椭圆截面。rows: [(x, y, z, 半宽[, 半厚])]，半厚沿 front 方向。

    caps: 两端圆头的饱满程度，0 为平口。fold(t, a): 半径倍率，用来做衣褶。
    """
    rows = spline([r if len(r) == 5 else (*r, r[3]) for r in rows], steps)
    pts = [Vector(r[:3]) for r in rows]
    n = len(pts)
    rings, w = [], Vector(front)
    for i, r in enumerate(rows):
        d = (pts[min(i + 1, n - 1)] - pts[max(i - 1, 0)]).normalized()
        w = w - d * w.dot(d)                     # 平行移动标架，肢体弯曲时截面不打转
        w.normalize()
        rings.append((pts[i], d, d.cross(w), w, max(r[3], 1e-4), max(r[4], 1e-4), i / (n - 1)))

    def cap(ring, sign, full):
        c, d, u, v, ru, rv, t = ring
        h = min(ru, rv) * full
        return [(c + d * sign * h * math.sin(q), d, u, v, max(ru * math.cos(q), 2e-4), max(rv * math.cos(q), 2e-4), t)
                for q in (PI / 2 * k / 4 for k in range(1, 5))]
    full = (cap(rings[0], -1, caps[0])[::-1] if caps[0] else []) + rings + (cap(rings[-1], 1, caps[1]) if caps[1] else [])
    verts, faces = [], []
    for c, _, u, v, ru, rv, t in full:
        for k in range(seg):
            a = TAU * k / seg
            f = fold(t, a) if fold else 1
            verts.append(c + (u * math.cos(a) * ru - v * math.sin(a) * rv) * f)   # a=-90° 为 front
    for i in range(len(full) - 1):
        for k in range(seg):
            m = (k + 1) % seg
            faces.append((i * seg + k, i * seg + m, (i + 1) * seg + m, (i + 1) * seg + k))
    faces.append(tuple(range(seg))[::-1])
    faces.append(tuple((len(full) - 1) * seg + k for k in range(seg)))
    # d × w 与 -w 组成的截面若为顺时针，整体翻面
    c, d, u, v, *_ = full[0]
    if u.cross(-v).dot(d) < 0:
        faces = [f[::-1] for f in faces]
    b.add('paint', verts, faces, color, local)
    return verts, faces


def folds(n=3, k=.05, twist=2.0, start=0.0):
    """衣褶：绕圈的浅沟，越往末端越深。"""
    return lambda t, a: 1 + k * (start + (1 - start) * t) * math.sin(n * a + twist * TAU * t)


def tree_of(*parts):
    verts, faces = [], []
    for v, f in parts:
        n = len(verts)
        verts += [Vector(p) for p in v]
        faces += [tuple(n + i for i in q) for q in f]
    return BVHTree.FromPolygons(verts, faces)


def skull(b, center, r, color, shape, seg=40, rows=28, lats=None, lons=None):
    """头部：对单位球逐点变形。shape(x, y, z) 收单位方向，返回以 r 为单位的位置。

    lats / lons：自定经纬线的弧度，用来在五官和皱纹处加密网格（-90° 经线为正面）。
    """
    verts, faces = [], []
    lats = lats or [-PI / 2 + PI * j / rows for j in range(rows + 1)]
    lons = lons or [TAU * i / seg for i in range(seg)]
    rows, seg = len(lats) - 1, len(lons)
    for t in lats:
        for a in lons:
            x, y, z = math.cos(t) * math.cos(a), math.cos(t) * math.sin(a), math.sin(t)
            verts.append(Vector(center) + Vector(shape(x, y, z)) * r)
    for j in range(rows):
        for i in range(seg):
            k = (i + 1) % seg
            faces.append((j * seg + i, j * seg + k, (j + 1) * seg + k, (j + 1) * seg + i))
    b.add('paint', verts, faces, color)
    return verts, faces


class Face:
    """把平面图形投影到曲面上。坐标为正视图的 (x, z)；back=True 时从背后投，yaw 把投影方向绕竖轴再转一个角度（弧度）。

    rings: shape / oval 由中心向外的圈数；曲率小的贴片用 3～4 圈就贴得住。
    """

    def __init__(self, b, tree, back=False, yaw=0.0, rings=7):
        self.b, self.tree, self.s, self.rings = b, tree, 1 if back else -1, rings
        self.turn = Matrix.Rotation(yaw, 3, 'Z')

    def hit(self, x, z, off):
        p, n, *_ = self.tree.ray_cast(self.turn @ Vector((x, self.s * 2, z)), self.turn @ Vector((0, -self.s, 0)))
        if p is None:
            raise ValueError(f'贴片超出曲面: {x:.3f}, {z:.3f}')
        return p + n * off, n

    def grid(self, rows, color, off):
        """rows: 等长的点列，相邻两列连成面。"""
        verts, normals, faces, w = [], [], [], len(rows[0])
        for r in rows:
            for x, z in r:
                p, n = self.hit(x, z, off)
                verts.append(p)
                normals.append(n)
        for i in range(len(rows) - 1):
            for k in range(w - 1):
                f = (i * w + k, i * w + k + 1, (i + 1) * w + k + 1, (i + 1) * w + k)
                a, c, d = verts[f[0]], verts[f[1]], verts[f[2]]
                m = (c - a).cross(d - a)
                faces.append(f if m.dot(normals[f[0]]) >= 0 else f[::-1])
        self.b.add('paint', verts, faces, color, normals=normals)

    def shape(self, outline, color, off=.002, center=None):
        """星形区域：由中心向外铺 rings 圈。"""
        cx, cz = center or (sum(p[0] for p in outline) / len(outline), sum(p[1] for p in outline) / len(outline))
        ring = [*outline, outline[0]]
        self.grid([[(cx + (x - cx) * t, cz + (z - cz) * t) for x, z in ring] for t in
                   ((.001, .15, .3, .45, .6, .75, .88, 1) if self.rings == 7 else (.001, *((k + 1) / self.rings for k in range(self.rings))))], color, off)

    def oval(self, x, z, rx, rz, color, off=.002, tilt=0.0, n=24):
        c, s = math.cos(tilt), math.sin(tilt)
        q = [(rx * math.cos(TAU * i / n), rz * math.sin(TAU * i / n)) for i in range(n)]
        self.shape([(x + u * c - v * s, z + u * s + v * c) for u, v in q], color, off, (x, z))

    def stroke(self, pts, color, off=.003, steps=5):
        """变宽线条。pts: [(x, z, 半宽)]"""
        pts = spline(pts, steps)
        rows = []
        for i, (x, z, w) in enumerate(pts):
            a, c = pts[max(i - 1, 0)], pts[min(i + 1, len(pts) - 1)]
            dx, dz = c[0] - a[0], c[1] - a[1]
            m = math.hypot(dx, dz) or 1
            rows.append([(x - dz / m * w * k, z + dx / m * w * k) for k in (-1, 0, 1)])
        self.grid(rows, color, off)


def mirror(pts, s):
    return [(s * p[0], *p[1:]) for p in pts]


def lock(b, base, tip, width, color, bend=(0, 0, 0), thick=.55, front=FRONT, seg=10):
    """一缕发束：根部饱满、尖端锋利，沿 bend 弯曲。"""
    p, q = Vector(base), Vector(tip)
    m = (p + q) / 2 + Vector(bend)
    rows = []
    for k in range(10):
        t = k / 9
        c = p * (1 - t) ** 2 + m * 2 * t * (1 - t) + q * t * t
        w = width * (1 - t ** 1.7) * (.82 + .5 * t * (1 - t)) + .0012
        rows.append((*c, w, w * thick))
    loft(b, rows, color, seg, 1, front, (1, 0))


def _keyed(b, verts, faces, values, color):
    """按顶点上的标量上色：color(q) 返回线性 RGB。"""
    lut = {tuple(round(c, 5) for c in v): q for v, q in zip(verts, values)}
    b.add('paint', verts, faces, lambda v: color(lut[tuple(round(c, 5) for c in v)]))


def _mix(a, c):
    lo, hi = srgb(a), srgb(c)
    return lambda q: tuple(x + (y - x) * q for x, y in zip(lo, hi))


def tuft(b, path, color, gloss=None, thick=.7, front=FRONT, seg=9, steps=3, at=None):
    """厚发瓣：path 为 [(x, y, z, 半宽)]，末点收尖。gloss 为沿瓣身中段的一条高光色，不加几何；at 为高光所在的边序号。"""
    rows = [(*q, q[3] * thick) for q in path]
    v, f = loft(Builder('tmp'), rows, color, seg, steps, front, (.6, 0))
    if not gloss:
        b.add('paint', v, f, color)
        return
    n = len(v) // seg
    at = round(seg * .72) if at is None else at
    _keyed(b, v, f, [math.sin(PI * min(1, max(0, (i // seg / (n - 1) - .22) / .62))) if i % seg == at else 0 for i in range(len(v))],
           _mix(color, gloss))


def cloth(b, rows, lit, dark, seg=22, steps=4, n=5, k=.08, twist=.6, phase=0.0, amp=lambda t: 1, front=FRONT, caps=(1, 1)):
    """布料：窄谷宽脊的褶，谷底同时压暗。amp(t) 为沿长度的褶深。返回 (verts, faces)。"""
    deep = []

    def fold(t, a):
        q = max(0, math.sin(n * a + twist * TAU * t + phase)) ** 3 * amp(t)
        deep.append(min(1, q))
        return 1 + k * (.3 * amp(t) - q)
    v, f = loft(Builder('tmp'), rows, lit, seg, steps, front, caps, fold)
    _keyed(b, v, f, deep, _mix(lit, dark))
    return v, f


def fringe(b, strips, color, tip=None):
    """流苏：每根一条三棱片（6 点 5 面）。strips: [(根, 尖, 外法线, 半宽)]"""
    for p, q, n, w in strips:
        p, q, n = Vector(p), Vector(q), Vector(n).normalized()
        u = (q - p).cross(n).normalized() * w
        v = [p - u, p + u, p + n * w * 1.1, q - u * .7, q + u * .7, q + n * w * .8]
        f = [(0, 3, 5, 2), (2, 5, 4, 1), (1, 4, 3, 0), (3, 4, 5), (0, 2, 1)]
        c = sum(v, Vector()) / 6
        o = []
        for g in f:
            a = (v[g[1]] - v[g[0]]).cross(v[g[2]] - v[g[0]])
            m = sum((v[i] for i in g), Vector()) / len(g)
            o.append(g if a.dot(m - c) > 0 else g[::-1])
        b.add('paint', v, o, color)


def hand(b, m, color, pose='open', s=1, k=1.0):
    """手。局部坐标：+Z 指尖方向，-Y 为掌心，拇指在 s 侧。m 为 4x4 变换，k 为缩放。"""
    m = m @ Matrix.Scale(k, 4)
    if pose == 'open':
        loft(b, [(0, 0, -.012, .026, .02), (0, 0, .02, .04, .021), (0, 0, .055, .043, .018)], color, 14, 3, local=m)
        for i, (x, h) in enumerate(((-.031, .046), (-.0105, .058), (.0105, .056), (.031, .044))):
            x *= -s
            loft(b, [(x, 0, .052, .0115), (x * 1.22, -.002, .06 + h * .5, .0115), (x * 1.42, -.004, .06 + h, .0095)], color, 8, 3, local=m)
        loft(b, [(s * .028, -.004, .008, .015), (s * .057, -.009, .032, .013), (s * .072, -.012, .06, .0105)], color, 8, 3, local=m)
        return
    loft(b, [(0, 0, -.014, .028, .026), (0, -.003, .018, .043, .036), (0, -.004, .05, .041, .036)], color, 14, 3, local=m)
    for i in range(4):                            # 握拳：四节指背 + 压在外面的拇指
        x = (i - 1.5) * .0205
        loft(b, [(x, .02, .062, .0125), (x, -.018, .073, .0125), (x, -.041, .05, .012), (x, -.036, .026, .011)], color, 8, 3, (1, 0, 0), local=m)
    loft(b, [(s * .036, -.012, .018, .014), (s * .03, -.043, .032, .0125), (-s * .002, -.053, .037, .011)], color, 8, 3, local=m)


def pointing(p, direction, palm):
    """手的变换：+Z 指向 direction，掌心朝 palm。"""
    z = Vector(direction).normalized()
    y = -Vector(palm)
    y = (y - z * y.dot(z)).normalized()
    x = y.cross(z)
    return Matrix.Translation(p) @ Matrix((x, y, z)).transposed().to_4x4()


def band(b, tree, path, width, color, th=.008):
    """贴着身体绕行的带子。path: [(角度, z)]，-90° 为正面。"""
    rows = []
    for a, z in spline(path, 3 if len(path) > 3 else 5):
        d = Vector((math.cos(a), math.sin(a), 0))
        p, n, *_ = tree.ray_cast(d * 2 + Vector((0, 0, z)), -d)
        rows.append((p, n))
    verts, faces = [], []
    for i, (p, n) in enumerate(rows):
        t = (rows[min(i + 1, len(rows) - 1)][0] - rows[max(i - 1, 0)][0]).normalized()
        side = n.cross(t).normalized() * width / 2
        verts += [p - side - n * .01, p - side + n * th, p + side + n * th, p + side - n * .01]
    for i in range(len(rows) - 1):
        for k in range(3):
            q = (i * 4 + k, i * 4 + k + 1, i * 4 + k + 5, i * 4 + k + 4)
            m = (verts[q[1]] - verts[q[0]]).cross(verts[q[3]] - verts[q[0]])
            out = (verts[q[0]] + verts[q[2]]) / 2 - (rows[i][0] - rows[i][1] * .004)
            faces.append(q if m.dot(out) > 0 else q[::-1])
    b.add('paint', verts, faces, color)


def finish(name, parts, ao=.16, far=.2, scale=1.0):
    """parts: {部件: (Builder, 枢轴[, 父部件])}。枢轴为角色坐标；子部件跟随父部件一起动。

    far: 每个部件另存一份按此比例减面的 `<网格名>_far`，挂在同一枢轴上，由 actor.ts 按镜头距离换用；0 为不要。
    """
    empties, meshes = {}, []
    parts = {q: (b, Vector(pivot) * scale, *rest) for q, (b, pivot, *rest) in parts.items()}      # 几何已由 Builder.at(scale=) 缩放
    for part, (b, pivot, *parent) in parts.items():
        e = bpy.data.objects.new(f'{name}_{part}', None)
        bpy.context.scene.collection.objects.link(e)
        up = empties[parent[0]] if parent else None
        e.location = Vector(pivot) - (up[1] if up else Vector())
        e.parent = up[0] if up else None
        empties[part] = (e, Vector(pivot))
        meshes += [(o, e, Vector(pivot)) for o in b.build(75, into='toon')]
    occlude([o for o, _, _ in meshes], ao * scale, floor=.72)
    for o, e, pivot in meshes:
        o.data.transform(Matrix.Translation(-pivot))
        o.parent = e
        if far:
            low = o.copy()
            low.data = o.data.copy()
            low.name = low.data.name = f'{o.name}_far'
            bpy.context.scene.collection.objects.link(low)
            mod = low.modifiers.new('far', 'DECIMATE')
            mod.ratio = far
            low.data = bpy.data.meshes.new_from_object(low.evaluated_get(bpy.context.evaluated_depsgraph_get()))
            low.data.name = low.name
            low.modifiers.clear()
    export(f'{name}.glb')


def shade(low, high, z0, z1):
    """竖直渐变色。"""
    lo, hi = srgb(low), srgb(high)
    return lambda v: tuple(a + (c - a) * min(1, max(0, (v.z - z0) / (z1 - z0))) for a, c in zip(lo, hi))
