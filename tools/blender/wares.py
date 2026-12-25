"""室内近景陈设：旋制器皿、倒角木板、经卷架与架上器物、石块墙面。

面数按屏幕覆盖率分配：人能凑到 1 m 内看的东西才用这里的高段数。detail=1 为近景（圆周 ≥32 段），
detail=.5 为 LOD1。近景 Builder 要设 near=24，圆周段数不够时 Builder.lathe 直接报错，构建失败。
器皿共用 `porcelain` 材质：贴图下部是青花纹样，顶端一条是空白釉面，素色器皿取那里再乘顶点色。
"""
import math
import random

from mathutils import Matrix, Vector

from common import PI, TAU, srgb
from figure import spline

BLANK = .95                                       # 贴图里空白釉面的 v
QING, ZHE, MI, HONG = '#5b8c8c', '#b0703c', '#eadfc6', '#8a3329'      # 青 / 赭 / 米白 / 暗红
WOOD, WOOD_DARK = '#fbe3c4', '#d9b08a'          # 乘在木纹贴图上的色调


def turned(b, profile, th, seg, color=None, local=None, reps=0, steps=3, depth=.12):
    """旋制器皿。profile: 外轮廓 [(r, z)] 自足底到口沿，至少七圈。

    自动补：内凹的底足、足沿与口沿各 3 段圆角（宽约器高 1%）、厚 th 的内壁一直到 depth 高度的内底。
    reps>0 时外壁贴青花纹样并绕圆周重复 reps 次，否则用空白釉面。
    """
    assert len(profile) >= 7, '器皿轮廓至少七圈'
    h = profile[-1][1] - profile[0][1]
    e = max(.0025, h * .012)
    outer = spline(profile, steps)
    (r0, z0), (r1, z1) = outer[0], outer[-1]
    foot = [(1e-7, z0 + e * 1.6), (r0 - e * 3.2, z0 + e * 1.6), (r0 - e * 2.6, z0)] + [(r0 - e + e * math.sin(q), z0 + e - e * math.cos(q)) for q in (0, PI / 6, PI / 3)]
    lip = [(r1 - th / 2 + th / 2 * math.cos(q), z1 + th / 2 * math.sin(q)) for q in (PI / 5, PI * 2 / 5, PI * 3 / 5, PI * 4 / 5)]
    inner = [(max(.004, r - th), z) for r, z in reversed(outer[1::2]) if z > z0 + h * depth]      # 内壁看不清，圈数减半
    body = [(r, max(z, z0 + e)) for r, z in outer]
    rows = foot + body + lip + inner + [(1e-7, inner[-1][1] - e)]
    if seg < 28:                                  # 远景：口沿收成一圈，内壁只留一段
        foot, lip, inner = [], [], [(max(.004, r1 - th), z1), (max(.004, r1 - th), z1 - h * .25)]
        rows = body + inner + [(1e-7, z1 - h * .3)]
    arc = [0.0]
    for p, q in zip(body, body[1:]):
        arc.append(arc[-1] + math.hypot(q[0] - p[0], q[1] - p[1]))
    vs = [.004] * len(foot) + [.004 + .872 * a / arc[-1] for a in arc] + [BLANK] * (len(lip) + len(inner) + 1) if reps else [BLANK] * len(rows)
    b.check(seg, max(r for r, _ in rows))
    verts, faces, uvs = [], [], []
    for r, z in rows:
        verts += [(r * math.cos(TAU * k / seg), r * math.sin(TAU * k / seg), z) for k in range(seg)]
    for j in range(len(rows) - 1):
        for k in range(seg):
            m = (k + 1) % seg
            faces.append((j * seg + k, j * seg + m, (j + 1) * seg + m, (j + 1) * seg + k))
            u0, u1 = k / seg * max(1, reps), (k + 1) / seg * max(1, reps)
            uvs.append([(u0, vs[j]), (u1, vs[j]), (u1, vs[j + 1]), (u0, vs[j + 1])])
    b.add('porcelain', verts, faces, color, local, uvs)


def plank(b, m, L, W, T, color=WOOD, bevel=.008, strip=0, mat='wood', end=.68):
    """倒角木板，中心在原点，长边沿 X。木纹沿长边拉伸，端面颜色略深。strip 选贴图里的哪一条板。"""
    half = (L / 2, W / 2, T / 2)
    c = min(bevel, T * .3, W * .3)
    verts, idx, cols = [], {}, []
    base = srgb(color)
    for sx in (-1, 1):
        for sy in (-1, 1):
            for sz in (-1, 1):
                for ax in range(3):
                    p = [s * (h if i == ax else h - c) for i, (s, h) in enumerate(zip((sx, sy, sz), half))]
                    idx[sx, sy, sz, ax] = len(verts)
                    verts.append(Vector(p))
                    cols.append(tuple(q * (end if ax == 0 else 1.0) for q in base))
    faces = []
    for ax in range(3):
        u, w = [i for i in range(3) if i != ax]
        for s in (-1, 1):
            f = []
            for a, d in ((-1, -1), (1, -1), (1, 1), (-1, 1)):
                k = [0, 0, 0]
                k[ax], k[u], k[w] = s, a, d
                f.append(idx[*k, ax])
            faces.append(f)
            for t in (-1, 1):                    # 与 ax 相邻的棱，每条只做一次
                if u > ax or w > ax:
                    for o, other in ((u, w), (w, u)):
                        if o < ax:
                            continue
                        k0, k1 = [0, 0, 0], [0, 0, 0]
                        k0[ax] = k1[ax] = s
                        k0[o] = k1[o] = t
                        k0[other], k1[other] = -1, 1
                        faces.append([idx[*k0, ax], idx[*k1, ax], idx[*k1, o], idx[*k0, o]])
    faces += [[idx[sx, sy, sz, i] for i in range(3)] for sx in (-1, 1) for sy in (-1, 1) for sz in (-1, 1)]
    out, uvs, seen = [], [], set()
    for f in faces:
        if frozenset(f) in seen:
            continue
        seen.add(frozenset(f))
        a, d, e = (verts[i] for i in f[:3])
        n = (d - a).cross(e - a)
        if n.dot(sum((verts[i] for i in f), Vector())) < 0:
            f, n = f[::-1], -n
        cross = (lambda p: p.y / W) if abs(n.z) >= max(abs(n.x), abs(n.y)) * .9 else (lambda p: p.z / max(T, .05) * .4)
        if abs(n.x) > max(abs(n.y), abs(n.z)):   # 端面：横截年轮，取很短的一段
            uv = [((strip % 4 + .5) / 4 + verts[i].y / W * .19, verts[i].z * .5) for i in f]
        else:
            uv = [((strip % 4 + .5) / 4 + cross(verts[i]) * .19, verts[i].x * .55 + strip * .37) for i in f]
        out.append(f)
        uvs.append(uv)
    lut = {tuple(v): q for v, q in zip(verts, cols)}
    b.add(mat, verts, out, lambda v: lut[tuple(v)], m, uvs if mat == 'wood' else None)


def rod(b, a, c, r, seg, color, mat='porcelain', knob=0.0):
    """两端圆角的圆棒；knob>0 时两端带轴头。"""
    a, c = Vector(a), Vector(c)
    d = c - a
    L = d.length
    m = Matrix.Translation(a) @ d.to_track_quat('Z', 'Y').to_matrix().to_4x4()
    e = min(r * .3, .006)
    rows = [(1e-7, 0), (r - e, 0), (r - e * .3, e * .3), (r, e), (r, L - e), (r - e * .3, L - e * .3), (r - e, L), (1e-7, L)]
    if knob:
        k = knob
        rows = [(1e-7, -k * 2.2), (k * .7, -k * 2.1), (k, -k * 1.5), (k * .8, -k * .8), (k * .55, 0)] + rows[1:-1] + \
               [(k * .55, L), (k * .8, L + k * .8), (k, L + k * 1.5), (k * .7, L + k * 2.1), (1e-7, L + k * 2.2)]
    b.check(seg, r)
    verts = [(q * math.cos(TAU * k / seg), q * math.sin(TAU * k / seg), z) for q, z in rows for k in range(seg)]
    faces = [(j * seg + k, j * seg + (k + 1) % seg, (j + 1) * seg + (k + 1) % seg, (j + 1) * seg + k) for j in range(len(rows) - 1) for k in range(seg)]
    b.add(mat, verts, faces, color, m, [[(k, BLANK)] * 4 for k in range(len(faces))])


# ---------------------------------------------------------------- 架上器物：每类 3–4 个变体
VASES = [                                         # 细颈瓶：(轮廓, 颜色, 青花重复次数)
    ([(.046, 0), (.050, .012), (.082, .070), (.098, .135), (.074, .205), (.030, .262), (.023, .330), (.026, .385), (.046, .412)], None, 3),
    ([(.040, 0), (.043, .010), (.066, .060), (.074, .120), (.062, .185), (.034, .240), (.026, .300), (.036, .345)], QING, 0),
    ([(.050, 0), (.054, .012), (.100, .060), (.108, .105), (.080, .155), (.032, .195), (.022, .260), (.021, .330), (.032, .360)], ZHE, 0),
    ([(.038, 0), (.040, .010), (.052, .080), (.064, .160), (.066, .215), (.044, .262), (.024, .295), (.024, .340), (.040, .372)], HONG, 0),
]
BOWLS = [                                         # 敞口碗
    ([(.042, 0), (.044, .014), (.048, .020), (.090, .042), (.122, .076), (.138, .108), (.146, .122)], None, 4),
    ([(.038, 0), (.040, .016), (.044, .022), (.076, .036), (.112, .056), (.142, .072), (.158, .080)], QING, 0),
    ([(.045, 0), (.047, .012), (.052, .018), (.088, .046), (.106, .084), (.110, .116), (.116, .130)], MI, 0),
]
CROCKS = [                                        # 双耳小陶罐
    ([(.062, 0), (.066, .012), (.104, .060), (.122, .120), (.108, .176), (.076, .208), (.070, .226), (.086, .246)], ZHE, .118),
    ([(.054, 0), (.058, .010), (.084, .046), (.098, .092), (.090, .140), (.066, .170), (.062, .188), (.078, .204)], MI, .094),
    ([(.058, 0), (.062, .012), (.088, .080), (.104, .160), (.100, .214), (.072, .246), (.066, .262), (.080, .280)], HONG, .100),
]


def vase(b, m, i, seg):
    prof, color, reps = VASES[i % len(VASES)]
    turned(b, prof, .006, seg, color, m, reps, 3 if seg >= 24 else 1, .3)


def bowl(b, m, i, seg):
    prof, color, reps = BOWLS[i % len(BOWLS)]
    turned(b, prof, .006, seg, color, m, reps, 3 if seg >= 24 else 1, .22)


def crock(b, m, i, seg):
    prof, color, r = CROCKS[i % len(CROCKS)]
    dark = tuple(q * .45 for q in srgb(color))
    h = prof[-1][1]
    turned(b, prof, .009, seg, lambda v: dark if .52 * h < v.z < .60 * h and math.hypot(v.x, v.y) > r * .9 else srgb(color), m, 0, 4 if seg >= 24 else 1, .1)
    n = 9 if seg >= 24 else 5
    for s in (-1, 1):                             # 耳：半圆把手
        pts = [m @ Vector((s * (r * .86 + .034 * math.sin(PI * k / (n - 1))), 0, h * (.80 - .30 * k / (n - 1)))) for k in range(n)]
        b.tube('glaze', pts, .0085, 10 if seg >= 24 else 5, color)


def scroll(b, m, i, seg):
    """卷轴：纸卷 + 两端轴头 + 系带。"""
    paper, tie = [(MI, HONG), ('#e2d2ae', QING), ('#efe6d2', ZHE), ('#dccaa2', HONG)][i % 4]
    if seg < 24 and i > 3:
        return                                    # 远景只留每堆最上面一卷
    seg = min(seg, 24)
    L, r = .34 + .03 * (i % 3), .030 + .004 * (i % 2)
    rod(b, m @ Vector((-L / 2, 0, r)), m @ Vector((L / 2, 0, r)), r, seg, paper, knob=.016)
    for x in (-.06, .06) if i % 2 else (0,):
        rod(b, m @ Vector((x - .010, 0, r)), m @ Vector((x + .010, 0, r)), r + .0018, seg, tie)


def casket(b, m, i, seg):
    """木盒：盒身、出沿的盒盖（中间留一道缝）、铜扣与提钮。"""
    L, W, H = [(.30, .19, .13), (.24, .20, .17), (.36, .17, .10)][i % 3]
    color = ['#d99a68', '#f0c08c', '#b8694a'][i % 3]
    plank(b, m @ Matrix.Translation((0, 0, H / 2)), L, W, H, color, .006, i, end=.8)
    plank(b, m @ Matrix.Translation((0, 0, H + .021)), L + .016, W + .016, .034, color, .007, i + 1, end=.8)
    plank(b, m @ Matrix.Translation((0, -W / 2 - .004, H + .002)), .034, .010, .044, '#c89a45', .003, 0, 'glaze', 1)
    rod(b, m @ Vector((0, 0, H + .036)), m @ Vector((0, 0, H + .060)), .014, seg, '#c89a45')


# 每层从左到右：(做法, 变体, 沿架位置)
TIERS = [
    [(casket, 0, -.76), (crock, 0, -.40), (crock, 1, -.10), (casket, 1, .26), (crock, 2, .66)],
    [(vase, 0, -.80), (bowl, 0, -.48), (vase, 1, -.18), (bowl, 1, .16), (vase, 2, .48), (vase, 3, .78)],
    [(scroll, 0, -.68), (casket, 2, -.20), (bowl, 2, .22), (scroll, 1, .68)],
    [(crock, 1, -.62), (scroll, 2, -.05), (vase, 1, .62)],
]


def rack(b, m, detail=1.0, seed=3):
    """经卷架：长 2 m、深 0.40 m。四根立柱、四层各两块拼板、板下横枨与斜托架。架底在 z=0，正面朝 -Y。"""
    rnd = random.Random(seed)
    seg = 32 if detail >= 1 else 8
    at = lambda *p: m @ Matrix.Translation(p)
    up = Matrix.Rotation(-PI / 2, 4, 'Y')         # 木板长边竖起来
    levels = [.12, .80, 1.48, 2.16]
    for x in (-1.0, 1.0):
        for y in (-.17, .17):
            plank(b, at(x, y, 1.13) @ up, 2.26, .055, .055, WOOD_DARK, .007, int(x > 0) + 1)
        plank(b, at(x, 0, 2.235) @ Matrix.Rotation(PI / 2, 4, 'Z'), .44, .060, .040, WOOD_DARK, .006, 2)
    for k, z in enumerate(levels):
        for j, y in enumerate((-.101, .101)):     # 两块拼板之间留 3 mm 缝
            plank(b, at(0, y, z), 2.08, .199, .034, WOOD, .007, k * 2 + j)
        if detail >= 1:
            for y in (-.17, .17):
                plank(b, at(0, y, z - .037), 1.94, .030, .040, WOOD_DARK, .005, k)
            for x in (-1, 1):                     # 斜托架
                plank(b, at(x * .905, -.17, z - .094) @ Matrix.Rotation(x * PI / 4, 4, 'Y'), .19, .026, .026, WOOD_DARK, .004, k)
        for make, i, x in TIERS[k]:
            turn = rnd.uniform(-.28, .28) if make in (scroll, casket) else rnd.uniform(0, TAU)
            tilt = 0 if make in (scroll, casket) else math.radians(rnd.uniform(-1.4, 1.4))
            p = at(x + rnd.uniform(-.02, .02), rnd.uniform(-.045, .02), z + .0175) @ Matrix.Rotation(turn, 4, 'Z') @ Matrix.Rotation(tilt, 4, 'X')
            make(b, p, i, seg)
            if make is scroll:                    # 卷轴码成小堆
                for dy, dz in ((.072, 0), (.036, .060)):
                    make(b, p @ Matrix.Translation((rnd.uniform(-.02, .02), dy - .036, dz)) @ Matrix.Rotation(rnd.uniform(-.05, .05), 4, 'Z'), i + (2 if dz else 1), seg)


def great_jar(b, m, detail=1.0, k=1.0):
    """青花大罐，高 1.40 m、最大直径 1.60 m：底足 → 足墙 → 下腹 → 最大径 → 肩 → 颈 → 外翻口沿。"""
    prof = [(.40, 0), (.41, .05), (.44, .10), (.62, .32), (.77, .62), (.80, .84), (.72, 1.06), (.54, 1.20), (.47, 1.27), (.49, 1.34), (.58, 1.40)]
    turned(b, prof, .035, 64 if detail >= 1 else 24, None, m @ Matrix.Scale(k, 4), 3, 5 if detail >= 1 else 2, .06)


def blockwork(b, r, levels, openings, detail=1.0, cols=40, thick=.030, seed=9):
    """圆墙内壁的石块贴面：错缝砌筑，块间留深色凹缝，相邻石块亮度 ±3%。levels: 各皮石块的分界高度。

    openings: [(角度, 半宽弧度, 底, 顶)]，与洞口相交的石块裁到洞边。
    """
    r -= .010                                     # 墙是折面，弦高约 6 mm，贴面整体浮出一点
    rnd = random.Random(seed)
    base, joint = srgb('#efe6d8'), srgb('#6f6154')
    for j, (lo, hi) in enumerate(zip(levels, levels[1:])):
        cuts = [(a, w) for a, w, q0, q1 in openings if q0 < hi - .02 and q1 > lo + .02]
        for i in range(cols):
            a0 = -PI / 2 + TAU * (i + (.5 if j % 2 else 0) - .5) / cols
            spans = [(a0, a0 + TAU / cols)]
            for a, w in cuts:
                nxt = []
                for s, e in spans:
                    mid = (s + e) / 2
                    c = a + TAU * round((mid - a) / TAU)
                    if e <= c - w or s >= c + w:
                        nxt.append((s, e))
                        continue
                    nxt += [q for q in ((s, c - w), (c + w, e)) if q[1] - q[0] > .02]
                spans = nxt
            tone = 1 + rnd.uniform(-.03, .03)
            face = tuple(q * tone for q in base)
            for s, e in spans:
                n = 3 if detail >= 1 else 1
                g, c = .001, .013
                du, dv = rnd.random(), rnd.random()
                rings = [(r, g, joint), (r - thick + c, g, joint), (r - thick, g + c, face)] if detail >= 1 else [(r - thick, .006, face)]
                verts, cols_, tex = [], [], []
                for rr, inset, color in rings:
                    for z in (lo + inset, hi - inset):
                        for k in range(n + 1):
                            a = s + inset / r + (e - s - 2 * inset / r) * k / n
                            verts.append((rr * math.cos(a), rr * math.sin(a), z))
                            cols_.append(color)
                            tex.append((a * r / 4 + du, z / 4 + dv))
                w = n + 1
                last = (len(rings) - 1) * 2 * w
                faces = [(last + k + 1, last + k, last + w + k, last + w + k + 1) for k in range(n)]
                loop = list(range(w)) + list(range(2 * w - 1, w - 1, -1))
                for q in range(len(rings) - 1):
                    o, p = q * 2 * w, (q + 1) * 2 * w
                    faces += [(o + loop[(k + 1) % (2 * w)], p + loop[(k + 1) % (2 * w)], p + loop[k], o + loop[k]) for k in range(2 * w)]
                mid = Vector(((r - .012) * math.cos((s + e) / 2), (r - .012) * math.sin((s + e) / 2), (lo + hi) / 2))
                for q, f in enumerate(faces):     # 一律朝石块外
                    p0, p1, p2 = (Vector(verts[i]) for i in f[:3])
                    if (p1 - p0).cross(p2 - p0).dot(sum((Vector(verts[i]) for i in f), Vector()) / 4 - mid) < 0:
                        faces[q] = f[::-1]
                lut = {tuple(Vector(v)): q for v, q in zip(verts, cols_)}
                b.add('wall', verts, faces, lambda v: lut[tuple(v)], uvs=[[tex[i] for i in f] for f in faces])
