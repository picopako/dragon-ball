"""天神殿：碗形浮岛、三层广场、主殿、两座配殿、拱廊、精神时间屋外观、植被与装饰。

原点为外圈平台中心，z=0 是外圈地面。主广场高 1.2 m，主殿台基高 2.4 m。
"""
import math
import random

import bpy  # noqa: F401  独立 bpy 模块需先导入它，mathutils 才可用
from mathutils import Matrix, Vector

import foliage
import wares
from common import (PI, TAU, Builder, anchor, belvedere, drop, export, link_copy, lod, material,
                    reset, spire, srgb)

R_RIM = 62.0        # 平台半径
R_MAIN = 47.0       # 主广场半径
Z_MAIN = 1.2
PALACE = (0.0, 27.0)
Z_POD = 2.4
CHAMBER = (26.0, -9.0)
ANNEX = [(-30.0, 19.0), (30.0, 19.0)]
FRONT = -PI / 2
DARK = '#a89e92'      # 碗底分层的深色石环
# 小尖塔（x, y, 缩放）：主殿背后两座最高，向两翼逐级降低，左右不对称
MINARETS = [(-9.5, 44.5, 1.34), (11.0, 44.0, 1.16), (-35.5, 27.5, .92), (36.0, 26.5, .78), (-17.0, 37.5, 1.02), (38.6, -2.0, .60), (-38.4, 3.0, .66)]


def bowl(b, c):
    """浮岛底部（概念图 03）：大理石厚檐 → 浮雕金带 → 白石碗 → 第二道金带 → 收束的吊座。"""
    # 檐口自上而下四层：挑出的压顶、凹槽、整圈石块、内收的托座
    b.lathe('white', [(59.8, -6.0), (61.0, -5.7), (61.0, -4.9), (61.6, -4.7), (62.3, -4.3), (62.3, -1.35), (62.0, -1.25),
                      (62.0, -1.0), (63.3, -.75), (63.3, 0), (R_RIM, 0)], 128)
    b.lathe('gold', [(61.0, -5.62), (61.22, -5.56), (61.22, -5.2), (61.0, -5.14)], 96)
    # 檐口立面分三层：上下两道凸线脚夹一条浮雕金带，下缘一圈齿饰
    b.lathe('white', [(62.3, -1.95), (62.62, -1.85), (62.70, -1.62), (62.62, -1.40), (62.3, -1.32)], 128)
    b.lathe('gold', [(62.30, -3.26), (62.46, -3.24)], 128)
    b.lathe('gold', [(62.46, -3.24), (62.46, -2.16)], 128, band=1)
    b.lathe('gold', [(62.46, -2.16), (62.30, -2.14)], 128)
    b.lathe('white', [(62.3, -3.86), (62.60, -3.78), (62.66, -3.60), (62.58, -3.42), (62.3, -3.34)], 128)
    for i in range(160):
        a = TAU * i / 160
        b.box('white', 61.72 * math.cos(a), 61.72 * math.sin(a), -5.02, .9, 1.25, .62, a)
    for i in range(32):                              # 石块接缝：压顶与立面错缝
        a = TAU * i / 32
        b.box('trim', 62.3 * math.cos(a), 62.3 * math.sin(a), -4.3, .1, .22, 2.95, a)
        a += TAU / 64
        b.box('trim', 63.3 * math.cos(a), 63.3 * math.sin(a), -.75, .1, .16, .76, a)
    at = lambda t, k=0.0: ((59.4 + k) * math.cos(t) ** 1.2, -5.8 - (32 + k * .6) * math.sin(t))
    T = PI / 2 * .80
    b.lathe('stone', [at(T * i / 18) for i in range(18, -1, -1)], 128, size=15)
    # 两道金带：上下线脚 + 半圆浮雕
    for t0, t1, n, k in ((.012, .135, 40, .5), (.46, .545, 28, .45), (.70, .745, 0, .4)):
        b.lathe('gold', [at(t1), at(t1, k)], 128)
        b.lathe('gold', [at(t1, k), at((t0 + t1) / 2, k), at(t0, k)], 128, band=1)
        b.lathe('gold', [at(t0, k), at(t0)], 128)
        for t in (t0, t1):
            r, z = at(t, k)
            b.lathe('gold', [(r - .1, z - .28), (r + .28, z - .2), (r + .28, z + .2), (r - .1, z + .28)], 96)
        for i in range(n):                          # 饰带上等距的金钉
            a = TAU * i / n
            r, z = at((t0 + t1) / 2, k + .02)
            b.ball('gold', (r * math.cos(a), r * math.sin(a), z), .6, 8, 5)
            if t0 < .1 and i % 2 == 0:                # 饰带上的半圆浮雕（概念图 03）
                for rad in (.066, .048):
                    pts = []
                    for q in range(9):
                        u = PI * q / 8
                        rr, zz = at(t1 - .012 - (t1 - t0 - .03) * rad / .066 * math.sin(u), k + .06)
                        d = a - rad * math.cos(u)
                        pts.append((rr * math.cos(d), rr * math.sin(d), zz))
                    b.tube('gold', pts, .16, 4)
    # 金带上下再各压一道石线脚，侧光下能看出层次
    for t in (.155, .325, .378, .430, .57, .60, .685, .765):
        r, z = at(t)
        b.lathe('white', [(r - .2, z - .5), (r + .5, z - .3), (r + .55, z + .25), (r - .2, z + .5)], 96)
    # 碗身凸起的石板：20 块为一圈，四边留缝，侧光下缝里是暗的；金线收上下边
    for t0, t1, n in ((.200, .275, 20), (.615, .672, 20)):
        for i in range(n):
            a0, a1 = TAU * (i + .035) / n, TAU * (i + .965) / n
            grid = lambda t, k, e=0.0: [((r := at(t, k))[0] * math.cos(a), r[0] * math.sin(a), r[1]) for a in (a0 + e + (a1 - a0 - 2 * e) * q / 8 for q in range(9))]
            d = .006
            v = grid(t0, 0) + grid(t0 + d, .42, d) + grid((t0 + t1) / 2, .42, d) + grid(t1 - d, .42, d) + grid(t1, 0)
            f = [(j * 9 + q + 9, j * 9 + q + 10, j * 9 + q + 1, j * 9 + q) for j in range(4) for q in range(8)]
            f += [(9, 0, 18, 9)[:0] or (0, 9, 18, 27, 36), (44, 35, 26, 17, 8)]
            b.add('stone', v, f)
    for t in (.185, .290):
        r, z = at(t, .3)
        b.lathe('gold', [(r - .2, z - .16), (r + .16, z - .1), (r + .16, z + .1), (r - .2, z + .16)], 96)
    # 两道金带之间的三圈深色石环，外挑 0.7 m，与浅色线脚相间：全景机位（compare-03）看得到的分层
    for t0, t1 in ((.300, .318), (.334, .370), (.386, .422)):
        b.lathe('stone', [at(t1), at(t1, .7), at(t0, .7), at(t0)], 128, color=DARK)
    # 碗身石板接缝与半圆刻线
    for i in range(20):
        a = TAU * i / 20
        pts = []
        for q in range(12):
            r, z = at(.165 + (.285 - .165) * q / 11, .02)
            pts.append((r * math.cos(a), r * math.sin(a), z))
        b.tube('sand', pts, .11, 4)
        for rad in (.05, .032):
            pts = []
            for q in range(9):
                u = PI * q / 8
                r, z = at(.168 + rad * 1.5 * math.sin(u), .03)
                d = a - rad * math.cos(u)
                pts.append((r * math.cos(d), r * math.sin(d), z))
            b.tube('sand', pts, .1, 4)
    # 第二道金带以下（概念图 03）：深浅相间的石环，一圈比一圈缩进，到碗底只剩 14.5 m
    for q in range(5):
        t0, t1 = .80 + .09 * q, .845 + .09 * q
        r0, z0 = at(t0)
        r1, z1 = at(t1)
        b.lathe('stone', [(r1 - .3, z1 - .3), (r1 + .45, z1 - .25), (r0 + .45, z0 - .1), (r0 - .3, z0 + .1)], 96, color=DARK)
    # 收窄的吊座：四级内收的石阶，级间是深色凹槽，最下为金尖；总高 27 m，全景机位才看得到
    r, z = at(T)
    b.lathe('gold', [(r - 1, z - 1.2), (r + .7, z - 1), (r + .7, z + .3), (r - .2, z + .5)], 64)
    for r0, r1, z0, z1 in ((14.6, 12.8, -.9, -6.4), (11.8, 9.6, -7.6, -12.2), (8.6, 6.2, -13.4, -17.4), (5.2, 2.6, -18.4, -22.4)):
        b.lathe('stone', [(r1 - .8, z + z1 - 1.3), (r1 - .5, z + z1 - 1.1), (r1 - .4, z + z1)], 48, color=DARK)
        b.lathe('white', [(r1 - .5, z + z1 - .2), (r1, z + z1), (r1 + .3, z + z1 + .7), (r0, z + z0 - .5), (r0 - .2, z + z0)], 48)
        b.lathe('gold', [(r1 + .2, z + z1 + .7), (r1 + .75, z + z1 + .8), (r1 + .8, z + z1 + 1.4), (r1 + .3, z + z1 + 1.5)], 48)
    b.lathe('gold', [(0, z - 27), (.9, z - 26.4), (1.3, z - 24.6), (2.2, z - 23.2)], 24)
    c.lathe('COL', [(0, -63), (14, -38), (42, -28), (61, -9), (63, 0), (49, 0), (R_MAIN, Z_MAIN), (0, Z_MAIN)], 48)
    anchor('pole_top', 0, 0, z - 26.8)


def floors(b):
    """浅色混铺方砖，中轴用双线石带与菱形拼花引向主殿（概念图 04）。"""
    b.lathe('white', [(R_RIM, 0), (59.6, 0)], 128)
    b.lathe('tile', [(59.6, 0), (52, 0)], 128)
    b.lathe('sand', [(52, 0), (51.2, 0)], 128)
    b.lathe('tile', [(51.2, 0), (49, 0)], 128)
    steps = [(49, 0)]
    for i in range(4):
        r = 49 - i * .5
        steps += b.nosing(r, .3 * i, .3 * (i + 1))
    steps.append((47, Z_MAIN))
    b.lathe('white', steps, 96)
    for r0, r1, m in ((47, 45.6, 'white'), (45.6, 9, 'tile'), (9, 8.4, 'sand'), (8.4, 0, 'tile')):
        b.lathe(m, [(r0, Z_MAIN), (r1, Z_MAIN)], 96)
    for x in (-4.6, 4.6):
        b.box('white', x, -17.8, Z_MAIN, .55, 54, .02)
    b.box('white', 0, -49.8, 0, 9.8, .5, .02)

    def diamond(y, hx, hy, h):
        for m, k, dz in (('trim', 1, 0), ('white', .7, .03)):
            b.add(m, [(-hx * k, y, h + dz), (0, y - hy * k, h + dz), (hx * k, y, h + dz), (0, y + hy * k, h + dz)], [(0, 1, 2, 3)])
    for y in range(-41, 0, 8):
        diamond(y, 2.3, 2.3, Z_MAIN + .03)
        for sx in (-1, 1):
            b.add('blush', [(sx * 3.3 - .7, y + 4, Z_MAIN + .02), (sx * 3.3, y + 3.3, Z_MAIN + .02),
                            (sx * 3.3 + .7, y + 4, Z_MAIN + .02), (sx * 3.3, y + 4.7, Z_MAIN + .02)], [(0, 1, 2, 3)])
    for a in range(24):                              # 外圈的菱形拼花
        t = TAU * (a + .5) / 24
        x, y = 55.4 * math.cos(t), 55.4 * math.sin(t)
        ux, uy = math.cos(t), math.sin(t)
        for m, k, dz in (('trim', 1, .03), ('white', .68, .06)):
            b.add(m, [(x + ux * 2 * k, y + uy * 2 * k, dz), (x - uy * 3 * k, y + ux * 3 * k, dz),
                      (x - ux * 2 * k, y - uy * 2 * k, dz), (x + uy * 3 * k, y - ux * 3 * k, dz)], [(0, 1, 2, 3)])


def balustrade(b, c):
    """外缘栏杆：立柱实例化，扶手为整圈旋转体。"""
    r = 60.6
    b.lathe('white', [(r + .28, 0), (r + .28, .18), (r - .28, .18), (r - .28, 0)], 96)
    b.lathe('white', [(r + .22, .92), (r + .28, 1.0), (r + .2, 1.12), (r - .2, 1.12), (r - .28, 1.0),
                      (r - .22, .92), (r + .22, .92)], 96)
    p = Builder('baluster')
    p.lathe('white', [(.09, .18), (.15, .32), (.13, .45), (.06, .62), (.09, .78), (.11, .92)], 8)
    baluster = p.build()
    far = Builder('LOD1_baluster')
    far.lathe('white', [(.11, .18), (.09, .92)], 4)
    far.build()
    n = 264
    for i in range(n):
        a = TAU * i / n
        if i % 11:
            link_copy(baluster, r * math.cos(a), r * math.sin(a), 0, a)
    q = Builder('railpost')
    q.lathe('white', [(.42, 0), (.42, 1.3), (.5, 1.34), (.5, 1.46), (0, 1.46)], 12)
    q.ball('gold', (0, 0, 1.74), .32, 8, 5)
    proto = q.build(into='plaster')
    for i in range(24):
        a = TAU * i / 24
        link_copy(proto, r * math.cos(a), r * math.sin(a))
    drop(proto)
    c.ring('COL', r - .3, r + .6, 0, 1.15, 64)
    return baluster


def rotunda(b, c, r, h, door_w, door_h, dome_mat, windows=6, thick=.6, ribs=12, rise=.92, inner=.85):
    """通用圆殿：带拱门的圆墙 + 檐口 + 内外双层穹顶。正门朝 -Y，局部 z=0 为室内地面。"""
    ops = [(FRONT, door_w, 0, door_h)]
    span = 1.5 * PI / max(1, windows - 1)
    wins = [FRONT + PI / 4 + span * i for i in range(windows)]
    wins = [a if a <= PI / 2 else a - TAU for a in wins]
    # 背面 90° 是墙的接缝，窗洞错开它
    wins = [a for a in wins if abs(abs(a) - PI / 2) > .25 and abs(a + 1.5 * PI) > .25]
    ops += [(a, r * .075, h * .36, h * .62) for a in wins]
    b.round_wall('wall', r, r - thick, 0, h, ops)
    c.round_wall('COL', r, r - thick, 0, h, [ops[0]], step=2.2)
    for a in wins:
        u = (-math.sin(a), math.cos(a))
        w, z0, z1 = r * .08, h * .35, h * .62 + r * .08
        # 玻璃靠外侧，室内看得到 0.4 m 深的窗洞侧壁与窗台；内面是透进来的天光色
        for rr, face, mat in ((r - thick * .18, (0, 1, 2, 3), 'glass'), (r - thick * .22, (3, 2, 1, 0), 'pane')):
            cx, cy = rr * math.cos(a), rr * math.sin(a)
            q = [(cx - u[0] * w, cy - u[1] * w, z0), (cx + u[0] * w, cy + u[1] * w, z0),
                 (cx + u[0] * w, cy + u[1] * w, z1), (cx - u[0] * w, cy - u[1] * w, z1)]
            b.add(mat, q, [face])
        b.box('gold', (r + .08) * math.cos(a), (r + .08) * math.sin(a), h * .36 - .25, .5, w * 2.5, .2, a)
    # 墙裙与檐口（墙裙避开门洞）
    gap = (door_w + .35) / r
    b.ring('sand', r - .05, r + .18, 0, .55, 48, FRONT + gap, FRONT + TAU - gap)
    b.lathe('white', [(r, h - .9), (r + .25, h - .7), (r + .25, h - .45), (r + .7, h - .1), (r + .7, h + .25),
                      (r * .96, h + .25)], 64)
    b.lathe('gold', [(r + .7, h - .12), (r + .82, h - .1)], 64)
    b.lathe('gold', [(r + .82, h - .1), (r + .82, h + .22)], 64, band=1)
    b.lathe('gold', [(r + .82, h + .22), (r + .7, h + .24)], 64)
    b.dome(dome_mat, r * .98, h + .25, r * rise, 64, 14, .03)
    b.dome('white', r - thick * .7, h - .2, r * inner, 64, 10, inside=True)
    for i in range(ribs):
        a = TAU * (i + .5) / ribs
        pts = []
        for k in range(11):
            t = PI / 2 * k / 10
            rr = r * .99 * (math.cos(t) + .03 * math.sin(2 * t))
            pts.append((rr * math.cos(a), rr * math.sin(a), h + .25 + r * (rise + .01) * math.sin(t)))
        b.tube('gold', pts, r * .009, 4)
    # 门套
    door_frame(b, r, door_w, door_h, thick)


def door_frame(b, r, w, spring, thick, mat='gold'):
    """沿拱门轮廓的门套线脚，贴合圆墙。"""
    n = 16
    outline = [(-w - .12, 0), (-w - .12, spring)]
    outline += [(-(w + .12) * math.cos(PI * i / n), spring + (w + .12) * math.sin(PI * i / n)) for i in range(1, n)]
    outline += [(w + .12, spring), (w + .12, 0)]
    for off in (.1, -thick - .02):
        rr = r + off
        b.tube(mat, [(rr * math.sin(u / rr), -rr * math.cos(u / rr), z) for u, z in outline], .2, 6)


def column(b, x, y, z, h, r=.42, mat='white'):
    b.lathe(mat, [(r * 1.5, z), (r * 1.5, z + .25), (r * 1.1, z + .42), (r, z + .6), (r * .86, z + h - .6),
                  (r * 1.1, z + h - .45), (r * 1.5, z + h - .2), (r * 1.5, z + h)], 14,
            local=Matrix.Translation((x, y, 0)))
    b.lathe('gold', [(r * .9, z + h - .75), (r * 1.08, z + h - .68), (r * 1.08, z + h - .58), (r * .9, z + h - .5)], 14,
            local=Matrix.Translation((x, y, 0)))


def palace(b, c):
    px, py = PALACE
    # 台基与环形台阶
    b.at(px, py, 0)
    c.at(px, py, 0)
    st = [(18, Z_MAIN)]
    for i in range(4):
        r = 18 - i * .5
        st += b.nosing(r, Z_MAIN + .3 * i, Z_MAIN + .3 * (i + 1))
    st.append((16, Z_POD))
    b.lathe('white', st, 96)
    b.lathe('sand', [(16, Z_POD), (15.2, Z_POD)], 96)
    b.lathe('tile', [(15.2, Z_POD), (9.4, Z_POD)], 96)
    b.lathe('sand', [(9.4, Z_POD), (9, Z_POD)], 64)
    b.lathe('white', [(9, Z_POD), (3.4, Z_POD)], 64)
    b.lathe('gold', [(3.4, Z_POD), (3, Z_POD)], 48)
    b.lathe('trim', [(3, Z_POD), (0, Z_POD)], 48)
    c.lathe('COL', [(18, Z_MAIN - .1), (18, Z_MAIN), (16, Z_POD), (0, Z_POD)], 48)

    # 主殿
    b.at(px, py, Z_POD)
    c.at(px, py, Z_POD)
    r, h = 11.5, 8.4
    rotunda(b, c, r, h, 2.1, 3.6, 'wall', windows=9, ribs=0, rise=.66, inner=.38)
    # 白色缓肩 → 拱窗鼓座 → 青绿大圆顶（概念图 03 / 04 共同的三段式）
    belvedere(b, 8.6, h + 4.6, 8.8, 16, rise=1.10, ribs=16, tip=2.3, seg=64, lucarnes=8)
    b.ball('gold', (0, -r - .25, h - .1), (1, .2, 1), 20, 8)
    c.lathe('COL', [(12.2, h), (11, h + 4), (9.4, h + 5.6), (9.6, h + 14), (6.5, h + 21), (0, h + 25)], 16)

    # 四座角楼：白色塔身、敞窗小亭、青绿圆顶；后排高出前排一截，全景里才错落
    for i in range(4):
        a = PI / 4 + PI / 2 * i
        x, y = 13.6 * math.cos(a), 13.6 * math.sin(a)
        m = Matrix.Translation((x, y, 0))
        top = (21.6, 17.2, 11.6, 13.0)[i]                 # 后右最高，前左最矮
        b.lathe('wall', [(1.9, 0), (1.9, .7), (1.65, .9), (1.65, top - .8), (2, top - .4), (2, top), (1.6, top)], 24, local=m)
        for z in (.9, 7.9, top - 2):
            b.lathe('gold', [(1.65, z), (1.82, z + .05), (1.82, z + .3), (1.65, z + .35)], 24, local=m)
        belvedere(b, 1.6, top, 3, 6, ribs=6, tip=.65, seg=24, lucarnes=0, x=x, y=y)
        c.cyl('COL', 1.9, 1.8, 0, top + 5.6, 8, x, y)

    # 门廊：大拱门 + 双柱 + 青绿筒拱顶 + 金色浮雕山花
    flat = lambda u, k: (u, -15.4 + .7 * k)
    b.wall('relief', flat, -4.7, 4.7, 0, 7, [(0, 2.7, 0, 3.7)], .8)
    for sx in (-1, 1):
        b.box('wall', sx * 4.4, -12.9, 0, .6, 4.4, 7)
        c.box('COL', sx * 4.4, -13.3, 0, .8, 5, 7)
        column(b, sx * 3.45, -16, 0, 5.6, .38)
        c.cyl('COL', .5, .5, 0, 5.6, 8, sx * 3.45, -16)
    arch = [(-2.8, -15.5, 0), (-2.8, -15.5, 3.7)]
    arch += [(-2.8 * math.cos(PI * i / 14), -15.5, 3.7 + 2.8 * math.sin(PI * i / 14)) for i in range(1, 14)]
    arch += [(2.8, -15.5, 3.7), (2.8, -15.5, 0)]
    b.tube('gold', arch, .17, 6)
    b.box('gold', 0, -15.45, 6.95, 10, .3, .3)
    b.box('white', 0, -13.2, 7, 10, 5.2, .25)
    n = 16
    for m, rad, y0, y1, face in (('dome', 4.9, -15.9, -10.5, False), ('gold', 4.45, -15.95, -15.5, True)):
        v, f = [], []
        for i in range(n + 1):
            t = PI * i / n
            for y in (y0, y1):
                v.append((rad * math.cos(t), y, 7.2 + rad * .78 * math.sin(t)))
        for i in range(n):
            f.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1)[::-1])
        if face:
            f.append(tuple(2 * i for i in range(n + 1)))
        b.add(m, v, f)
    b.add('wall', [(4.9 * math.cos(PI * i / n), -15.9, 7.2 + 3.82 * math.sin(PI * i / n)) for i in range(n + 1)],
          [tuple(range(n + 1))])
    for k, rad in enumerate((3.5, 2.3)):              # 山花上的同心浮雕
        b.tube('sand', [(rad * math.cos(PI * i / 14), -16, 7.4 + rad * .74 * math.sin(PI * i / 14)) for i in range(15)], .1, 4)
    b.ball('gold', (0, -16, 8.5), (.8, .2, .8), 16, 8)

    # 室内：列柱、壁幔、神座、吊灯
    for i in range(8):
        a = TAU * (i + .5) / 8
        column(b, 8.3 * math.cos(a), 8.3 * math.sin(a), 0, h - .2, .4)
        c.cyl('COL', .5, .5, 0, h, 8, 8.3 * math.cos(a), 8.3 * math.sin(a))
    for a in (PI * .25, PI * .75, 0, PI):
        drape(b, 10.75, a, 6.6, 3.8, 1.5)
    b.box('red', 0, -3.2, 0, 2.6, 13.6, .03)
    for x in (-1.36, 1.36):
        b.box('gold', x, -3.2, 0, .12, 13.6, .035)
    m = Matrix.Translation((0, 7.4, 0))
    b.lathe('white', [(3, 0), (3, .25), (2.5, .25), (2.5, .5), (0, .5)], 32, local=m)
    c.lathe('COL', [(3.4, 0), (2.5, .5), (0, .5)], 16, local=m)
    b.box('white', 0, 8, .5, 1.7, 1.2, .6)
    b.box('red', 0, 7.9, 1.1, 1.4, 1, .12)
    b.box('white', 0, 8.6, .5, 1.9, .3, 2.7)
    b.ball('gold', (0, 8.55, 3.25), (.95, .2, .6), 18, 8)
    for x in (-.95, .95):
        b.box('gold', x, 8, .5, .22, 1.2, 1)
        b.ball('gold', (x, 7.4, 1.6), .2, 10, 8)
    c.box('COL', 0, 8.2, .5, 2.2, 1.2, 2.6)
    b.lathe('gold', [(2.55, 6.2), (2.7, 6.3), (2.7, 6.42), (2.55, 6.5), (2.4, 6.35), (2.55, 6.2)], 32)
    for i in range(10):
        a = TAU * i / 10
        x, y = 2.55 * math.cos(a), 2.55 * math.sin(a)
        b.ball('lamp', (x, y, 6.72), .22, 10, 8)
        if i % 2 == 0:
            b.tube('gold', [(x, y, 6.4), (0, 0, 9.4), (0, 0, 12.3)], .035, 5)
    b.at()
    c.at()
    anchor('palace_hall', px, py, Z_POD)
    anchor('kami', -3.2, 3, Z_MAIN, 0)


def drape(b, r, a, z_top, length, width, mat='red'):
    """挂幔：带金边的下垂织物，底部收尖。"""
    u = (-math.sin(a), math.cos(a))
    cx, cy = r * math.cos(a), r * math.sin(a)
    n = 8
    for m, w, off, extra in (('gold', width + .16, 0, .12), (mat, width, .05, 0)):
        v = []
        for j in (0, 1):
            for i in range(n + 1):
                s = i / n * 2 - 1
                dip = length + extra - (.6 * abs(s) if j else 0)
                k = off + .07 * math.sin(i * PI / 1.5)
                v.append((cx + u[0] * s * w / 2 - math.cos(a) * k, cy + u[1] * s * w / 2 - math.sin(a) * k,
                          z_top - (dip if j else 0)))
        f = [(i, i + 1, n + 2 + i, n + 1 + i) for i in range(n)]
        b.add(m, v, f)
        b.add(m, v, [q[::-1] for q in f])


RACKS = (math.radians(36), math.radians(144))      # 配殿经卷架的方位，避开 9°/63°/117°/171° 的窗


def annex_ware(detail):
    """配殿室内的近景陈设：石块贴面、墙裙、窗套与窗棂、经卷架、青花大罐。detail<1 时生成 LOD1。"""
    b = Builder('annexware' if detail >= 1 else 'LOD1_annexware')
    b.near = 24 if detail >= 1 else 0
    full = detail >= 1
    r, z0 = 5.9, .45
    wins = [math.radians(d) for d in (-45, 9, 63, 117, 171, 225)]
    hw, sill, spring = 6.5 * .075 / 6.5 + .012, 5.4 * .36, 5.4 * .62        # 窗洞半宽（弧度）、窗台、起拱
    top = spring + .52
    levels = [z0 + .72 + (sill - z0 - .72) * k / 2 for k in range(2)] + [sill + (top - sill) * k / 5 for k in range(5)] + [top + (5.04 - top) * k / 3 for k in range(4)]
    wares.blockwork(b, r, levels, [(FRONT, 1.52 / 6.5, 0, 3.88)] + [(a, hw, sill, top) for a in wins], detail)
    gap = 1.62 / 6.5
    arc = (FRONT + gap, FRONT + TAU - gap)
    n = 96 if full else 48
    # 墙裙：踢脚深线、裙板、圆线脚压顶；墙顶一圈叠涩线脚与深色接缝。内壁剖面自上而下，法线朝里
    b.lathe('sand', [(r, 1.17), (r - .07, 1.17), (r - .085, 1.155), (r - .09, 1.13), (r - .085, 1.105), (r - .05, 1.09), (r - .05, .62), (r - .075, .60), (r - .08, .59), (r - .08, .485)], n, *arc)
    b.lathe('soil', [(r - .055, .485), (r - .055, .45)], n, *arc)
    b.lathe('white', [(r, 5.36), (r - .24, 5.36), (r - .25, 5.34), (r - .25, 5.26), (r - .20, 5.22), (r - .14, 5.18), (r - .12, 5.12), (r - .06, 5.08), (r - .05, 5.05), (r, 5.04)], n)
    b.lathe('soil', [(r - .10, 5.385), (r - .235, 5.36)], n)
    for a in wins:
        m = Matrix.Rotation(a - PI / 2, 4, 'Z') @ Matrix.Translation((0, r, 0))     # 局部 -Y 朝室内
        w = .50
        wares.plank(b, m @ Matrix.Translation((0, .10, sill - .035)), 1.26, .44, .07, '#efe6d8', .010, mat='white', end=.94)
        k = 14 if full else 7
        path = [(-w - .07, sill)] + [(-(w + .07) * math.cos(PI * q / k), spring + (w + .07) * math.sin(PI * q / k)) for q in range(k + 1)] + [(w + .07, sill)]
        b.tube('white', [m @ Vector((x, -.035, z)) for x, z in path], .055, 10 if full else 5)
        rr, wide, arch = r - .03, hw * r, []         # 拱肩：窗拱上方两角补成平整石面
        for q in range(2 * k + 1):
            x = -wide + 2 * wide * q / (2 * k)
            u = a - x / r
            z = min(top, spring + math.sqrt(max(0, .5 ** 2 - x * x)))
            arch += [(rr * math.cos(u), rr * math.sin(u), z), (rr * math.cos(u), rr * math.sin(u), top)]
        b.add('wall', arch, [(2 * q, 2 * q + 2, 2 * q + 3, 2 * q + 1) for q in range(2 * k)], '#efe6d8')
        for x in (-.17, .17):                     # 窗棂
            wares.plank(b, m @ Matrix.Translation((x, .40, (sill + spring + .45) / 2)) @ Matrix.Rotation(-PI / 2, 4, 'Y'), spring - sill + .43, .036, .036, wares.WOOD_DARK, .005)
        for q in (.28, .56, .84):
            wares.plank(b, m @ Matrix.Translation((0, .40, sill + (spring - sill) * q)), .98, .034, .034, wares.WOOD_DARK, .005, 1)
    for k, a in enumerate(RACKS):
        wares.rack(b, Matrix.Rotation(a - PI / 2, 4, 'Z') @ Matrix.Translation((0, 5.5, z0)), detail, 3 + k)
    wares.great_jar(b, Matrix.Translation((0, 4.4, z0)), detail)
    return b.build(ao=.5 if full else 0)


def annexes(c):
    """两侧配殿共用一套网格。室内陈设单独成组（annexware），按距离换 LOD1、远处剔除。"""
    b = Builder('annex')
    dummy = Builder('annex_col')
    rotunda(b, dummy, 6.5, 5.4, 1.4, 2.5, 'dome', windows=6, ribs=0, rise=.42, inner=.34)
    belvedere(b, 4.3, 7, 4.4, 10, ribs=8, tip=1, lucarnes=4)
    b.lathe('white', [(8.4, -.0), (8.4, .3), (7.9, .3), (7.9, .45), (0, .45)], 48)
    b.lathe('tile', [(5.8, .46), (0, .46)], 48)
    b.tube('gold', [(0, 0, 7.2), (0, 0, 5.2)], .035, 5)
    b.ball('lamp', (0, 0, 4.95), .36, 32, 18)
    proto = b.build(ao=1.4) + annex_ware(1.0)
    annex_ware(.5)
    for i, (x, y) in enumerate(ANNEX):
        anchor(f'annex_{i}', x, y, Z_MAIN + 4)
        rot = math.atan2(y + 6, x) - PI / 2      # 正门朝向广场中前部
        link_copy(proto, x, y, Z_MAIN, rot)
        c.at(x, y, Z_MAIN, rot)
        c.lathe('COL', [(8.9, 0), (7.9, .45), (0, .45)], 24)
        c.round_wall('COL', 6.5, 5.9, 0, 5.4, [(FRONT, 1.4, 0, 2.5)], step=1.8)
        c.lathe('COL', [(7.2, 5.4), (4.8, 7.4), (4.8, 12), (0, 16)], 12)
        for a in RACKS:
            c.box('COL', 5.5 * math.cos(a), 5.5 * math.sin(a), .4, .5, 2.2, 2.4, a)
        c.cyl('COL', .8, .8, .4, 1.8, 8, 0, 4.4)
    c.at()
    drop(proto)


def towers(c):
    """概念图 03 的穹顶群：主殿后方两座圆塔（一高一矮）、拱廊四端的小穹顶。"""
    b = Builder('bigtower')
    b.lathe('wall', [(4.5, 0), (4.5, .9), (4.1, 1.2), (3.8, 1.3)], 32)
    n = 8
    b.round_wall('wall', 3.8, 3.35, 1.3, 14.2, [(-1.5 * PI + TAU * (i + .5) / n, .5, 9.6, 11.6) for i in range(n)], step=1.2)
    b.lathe('glass', [(3.3, 9), (3.3, 12.8)], 24)
    for z in (1.3, 8.4, 13.0):
        b.lathe('gold', [(3.8, z), (4.0, z + .06), (4.0, z + .36), (3.8, z + .42)], 32)
    b.lathe('white', [(3.8, 13.6), (4.5, 14.4), (4.5, 14.9), (3.4, 14.9)], 32)
    b.lathe('gold', [(4.5, 14.46), (4.62, 14.5), (4.62, 14.8), (4.5, 14.84)], 32)
    belvedere(b, 3.6, 14.9, 4.4, 10, rise=1.0, ribs=8, tip=1.1, seg=32, lucarnes=4)
    proto = b.build(ao=1.4)
    for x, y, k in ((-24, 36, .74), (24.4, 36, 1.22)):
        link_copy(proto, x, y, Z_MAIN, PI / 8, k)
        c.cyl('COL', 4.6 * k, 3.6 * k, Z_MAIN, Z_MAIN + 24 * k, 12, x, y)
    drop(proto)
    b = Builder('cupola')                            # 骑在拱廊坡顶上，不占走道
    b.lathe('wall', [(2.75, 0), (2.75, 2.7), (3.0, 2.95), (3.0, 3.25), (2.3, 3.25)], 24)
    b.lathe('gold', [(2.75, 2.2), (2.86, 2.24), (2.86, 2.46), (2.75, 2.5)], 24)
    belvedere(b, 2.3, 3.25, 2.7, 8, rise=1.0, ribs=6, tip=.75, seg=24, lucarnes=0)
    proto = b.build(ao=1.2)
    for deg, k in ((210, 1.30), (170, .66), (-30, 1.05), (10, .80)):
        a = math.radians(deg)
        x, y = 41.5 * math.cos(a), 41.5 * math.sin(a)
        link_copy(proto, x, y, Z_MAIN + 6.6, a, k)
        c.cyl('COL', 2.9 * k, 2 * k, Z_MAIN + 6.7, Z_MAIN + 6.6 + 9 * k, 8, x, y)
    drop(proto)
    b = Builder('minaret')                           # 小尖塔：细塔身、挑台、敞亭、尖锥顶
    b.lathe('wall', [(1.35, 0), (1.35, .8), (1.05, 1.1), (.92, 14.6), (1.35, 15.3), (1.35, 15.7), (.86, 15.7), (.86, 18.1)], 24)
    for z in (6.0, 11.0):
        b.lathe('gold', [(.96, z), (1.16, z + .05), (1.16, z + .3), (.96, z + .35)], 24)
    for i in range(6):                               # 亭窗只有 0.5 m 宽，用贴面暗窗，不开真洞
        a = TAU * (i + .5) / 6
        b.box('glass', .84 * math.cos(a), .84 * math.sin(a), 16.1, .08, .46, 1.35, a)
    b.lathe('gold', [(.86, 18.0), (1.14, 18.1), (1.14, 18.35), (.9, 18.4)], 24)
    b.lathe('dome', [(1.06, 18.36), (.80, 19.9), (.46, 21.1), (0, 22.6)], 24)
    b.lathe('gold', [(.2, 22.3), (.2, 22.8), (0, 24.2)], 8)
    proto = b.build(ao=1.0)
    for x, y, k in MINARETS:
        link_copy(proto, x, y, Z_MAIN, 0, k)
        c.cyl('COL', 1.35 * k, 1.0 * k, Z_MAIN, Z_MAIN + 23 * k, 8, x, y)
    drop(proto)


def terrace(b, c, baluster, shrub):
    """主广场台沿的矮栏杆与外侧灌木篱：把庭院和外圈分成两层（概念图 03）。正面与背面留口。"""
    r = 46.3
    for a0, a1 in ((FRONT + math.radians(30), FRONT + math.radians(158)), (FRONT - math.radians(158), FRONT - math.radians(30))):
        b.lathe('white', [(r + .22, Z_MAIN + .92), (r + .28, Z_MAIN + 1.0), (r + .2, Z_MAIN + 1.12), (r - .2, Z_MAIN + 1.12),
                          (r - .28, Z_MAIN + 1.0), (r - .22, Z_MAIN + .92), (r + .22, Z_MAIN + .92)], 48, a0, a1)
        c.ring('COL', r - .3, r + .3, Z_MAIN - .1, Z_MAIN + 1.15, 24, a0, a1)
        n = 84
        for i in range(n + 1):
            a = a0 + (a1 - a0) * i / n
            x, y = r * math.cos(a), r * math.sin(a)
            if i % 12:
                link_copy(baluster, x, y, Z_MAIN, a)
            else:
                b.lathe('white', [(.4, 0), (.4, 1.3), (.48, 1.34), (.48, 1.46), (0, 1.5)], 8, local=Matrix.Translation((x, y, Z_MAIN)))
        for i in range(34):                          # 台阶外的灌木篱，避开灯柱
            a = a0 + (a1 - a0) * (i + .5) / 34
            if min(abs((a - FRONT) / TAU * 10 - .5 - q) for q in range(-6, 7)) > .12:
                link_copy(shrub, 50.2 * math.cos(a), 50.2 * math.sin(a), -.05, a * 5, .82 + .12 * (i % 3))


def chamber_house(b, c):
    """精神与时间的房子（外观 + 可进入的门厅，尽头是通往纯白空间的光门）。"""
    x, y = CHAMBER
    rot = math.atan2(-9 - y, 0 - x) + PI / 2     # -Y 正门转向广场中轴
    b.at(x, y, Z_MAIN, rot)
    c.at(x, y, Z_MAIN, rot)
    r, h = 6.8, 5.2
    b.lathe('white', [(8.8, 0), (8.8, .15), (8.3, .15), (8.3, .3), (0, .3)], 48)
    c.lathe('COL', [(9.3, 0), (8.3, .3), (0, .3)], 24)
    b.lathe('tile', [(6.2, .31), (0, .31)], 48)
    ops = [(FRONT, 1.5, 0, 2.7)]
    b.round_wall('white', r, r - .6, 0, h, ops)
    c.round_wall('COL', r, r - .6, 0, h, ops, step=1.8)
    c.lathe('COL', [(7.4, h), (6, 9.5), (0, 12.5)], 12)
    door_frame(b, r, 1.5, 2.7, .6)
    b.lathe('white', [(r, h - .5), (r + .5, h - .1), (r + .5, h + .2), (r * .9, h + .2)], 64)
    b.lathe('gold', [(r + .5, h - .02), (r + .6, h), (r + .6, h + .14), (r + .5, h + .16)], 64)
    b.dome('white', r * .99, h + .2, r * .98, 64, 18, .02)
    b.dome('white', r - .4, h - .2, r * .9, 64, 12, inside=True)
    spire(b, h + r * .98, .4, 4)
    for i in range(4):                             # 四个卫星小圆顶
        a = PI / 4 + PI / 2 * i
        m = Matrix.Translation((7.4 * math.cos(a), 7.4 * math.sin(a), 0))
        b.lathe('white', [(1.1, .3), (1.1, 3.4), (1.3, 3.5), (1.3, 3.7), (1.1, 3.7)], 20, local=m)
        b.lathe('white', [(1.1 * math.cos(t), 3.7 + 1.2 * math.sin(t)) for t in (PI / 2 * k / 8 for k in range(8))]
                + [(0, 4.9)], 20, local=m)
        b.ball('gold', (7.4 * math.cos(a), 7.4 * math.sin(a), 5.05), .2, 10, 8)
        c.cyl('COL', 1.2, 1.2, .2, 4.6, 8, 7.4 * math.cos(a), 7.4 * math.sin(a))
    # 门楣时钟：象征“一日如一年”
    b.ball('gold', (0, -r - .12, 4.95), (.72, .16, .72), 24, 8)
    b.ball('white', (0, -r - .2, 4.95), (.58, .14, .58), 24, 8)
    b.box('dark', 0, -r - .36, 4.95, .06, .04, .42)
    b.box('dark', .13, -r - .36, 4.93, .28, .04, .06)
    # 推开的双扇雕花门
    for s in (-1, 1):
        hx, hy = s * 1.5, -r - .05
        b.at(x, y, Z_MAIN, rot)
        m = Matrix.Translation((hx, hy, .3)) @ Matrix.Rotation(s * math.radians(68), 4, 'Z')
        keep = b.m.copy()
        b.m = b.m @ m
        b.box('wood', s * .72, 0, 0, 1.4, .14, 3)
        for zz in (.35, 1.65):
            b.box('gold', s * .72, 0, zz, 1.05, .2, .9)
            b.box('wood', s * .72, 0, zz + .12, .82, .24, .66)
        b.ball('gold', (s * 1.2, -.16, 1.5), .1, 8, 6)
        b.m = keep
    # 室内：壁灯、长椅、光门
    for i in range(6):
        a = FRONT + PI / 4 + 1.5 * PI * (i + .5) / 6
        lx, ly = 5.95 * math.cos(a), 5.95 * math.sin(a)
        b.box('gold', lx, ly, 2.4, .2, .3, .5, a)
        b.ball('lamp', (lx * .965, ly * .965, 3.1), .2, 10, 8)
    for s in (-1, 1):
        b.box('white', s * 4.7, .4, .3, .8, 3.2, .5)
        b.box('blue', s * 4.7, .4, .8, .74, 3.1, .1)
        c.box('COL', s * 4.7, .4, .3, .9, 3.3, .65)
    frame = [(-1.55, 5.1, .3), (-1.55, 5.1, 2.9)]
    frame += [(-1.55 * math.cos(PI * i / 12), 5.1, 2.9 + 1.55 * math.sin(PI * i / 12)) for i in range(1, 12)]
    frame += [(1.55, 5.1, 2.9), (1.55, 5.1, .3)]
    b.tube('gold', frame, .2, 8)
    door = [(p[0] * .96, 5.12, p[2]) for p in frame]
    b.add('portal', door[::-1], [tuple(range(len(door)))])
    c.box('COL', 0, 5.9, .3, 3.6, .9, 4.4)
    w = Matrix.Translation((x, y, Z_MAIN)) @ Matrix.Rotation(rot, 4, 'Z')
    for name, p in (('portal', (0, 4.6, .3)), ('portal_exit', (0, .5, .3)), ('chamber_door', (0, -9.5, 0)),
                    ('chamber_lamp', (0, 0, 4.2))):
        q = w @ Matrix.Translation(p)
        anchor(name, *q.translation, rot)
    b.at()
    c.at()


def arcades(b, c):
    """广场东西两侧的弧形拱廊，拱心悬灯。"""
    for a0, a1 in ((math.radians(166), math.radians(214)), (math.radians(-34), math.radians(14))):
        n = 9
        for ro, ri in ((43.7, 43.1), (39.9, 39.3)):
            pitch = (a1 - a0) / n
            ops = [(a0 + pitch * (i + .5), pitch * ro * .5 - .42, Z_MAIN, Z_MAIN + 2.7) for i in range(n)]
            b.round_wall('wall', ro, ri, Z_MAIN, Z_MAIN + 6.2, ops, a0, a1, 1.2)
            for i in range(n + 1):
                a = a0 + pitch * i
                rr = (ro + ri) / 2
                b.lathe('gold', [(.58, 3.75), (.7, 3.8), (.7, 3.95), (.58, 4)], 12,
                        local=Matrix.Translation((rr * math.cos(a), rr * math.sin(a), 0)))
                c.box('COL', rr * math.cos(a), rr * math.sin(a), Z_MAIN, .7, .9, 6.2, a)
        b.ring('white', 38.8, 44.2, Z_MAIN + 6.2, Z_MAIN + 6.7, 24, a0 - .012, a1 + .012)
        b.ring('gold', 38.7, 38.8, Z_MAIN + 6.35, Z_MAIN + 6.55, 24, a0 - .012, a1 + .012)
        c.ring('COL', 38.8, 44.2, Z_MAIN + 6.2, Z_MAIN + 6.7, 10, a0, a1)
        # 连续的青绿坡顶，内外檐各一道金线
        roof = [(44.5, Z_MAIN + 6.7)] + [(41.5 + 3 * math.cos(PI * k / 10), Z_MAIN + 6.7 + 1.9 * math.sin(PI * k / 10)) for k in range(11)]
        b.lathe('dome', roof[1:], 30, a0 - .012, a1 + .012)
        for k in range(n * 2 + 1):
            a = a0 + (a1 - a0) * k / (n * 2)
            b.tube('gold' if k % 2 == 0 else 'teal', [(r * math.cos(a), r * math.sin(a), z + .03) for r, z in roof[1:]], .07, 4)
        for a, flip in ((a0 - .012, 1), (a1 + .012, 0)):
            v = [(r * math.cos(a), r * math.sin(a), z) for r, z in roof[1:]]
            b.add('wall', v[::-1] if flip else v, [tuple(range(len(v)))])
        for i in range(n):
            a = a0 + (a1 - a0) * (i + .5) / n
            x, y = 41.5 * math.cos(a), 41.5 * math.sin(a)
            b.tube('gold', [(x, y, Z_MAIN + 6.2), (x, y, Z_MAIN + 5)], .025, 4)
            b.ball('lamp', (x, y, Z_MAIN + 4.75), .3, 10, 8)


def wings(b, c):
    """主殿两侧通往角塔的连廊：敞拱、上层栏杆与青绿顶。"""
    for s in (-1, 1):
        p0, p1 = (s * 11.6, 28.4), (s * 25.4, 22)
        ln = math.hypot(p1[0] - p0[0], p1[1] - p0[1])
        rot = math.atan2(p1[1] - p0[1], p1[0] - p0[0])
        b.at((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, Z_MAIN, rot)
        c.at((p0[0] + p1[0]) / 2, (p0[1] + p1[1]) / 2, Z_MAIN, rot)
        half, n = ln / 2, 5
        for side in (-1, 1):
            face = lambda u, k, side=side: (u * (-side), side * (2.6 - .5 * k))
            pitch = ln / n
            ops = [(-half + pitch * (i + .5), pitch * .5 - .4, 0, 3.6) for i in range(n)]
            b.wall('wall', face, -half, half, 0, 6.4, ops, .9)
        b.box('white', 0, 0, 6.4, ln, 5.8, .4)
        for y in (-2.95, 2.95):
            b.box('gold', 0, y, 6.48, ln, .12, .22)
        v, f = [], []
        for k in range(11):
            t = PI * k / 10
            for x in (-half, half):
                v.append((x, 2.9 * math.cos(t), 6.8 + 2 * math.sin(t)))
        f = [(2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2)[::-1] for k in range(10)]
        b.add('dome', v, f)
        c.box('COL', 0, 0, 0, ln, 5.6, 8.6)
    b.at()
    c.at()


def kiosks(c):
    """拱廊前端的双层凉亭（概念图 03 前景左右两座）。"""
    b = Builder('kiosk')
    b.lathe('white', [(6.2, 0), (6.2, .2), (5.8, .2), (5.8, .4), (0, .4)], 48)
    n = 8
    for i in range(n):
        a = TAU * i / n                              # 与拱券错开半跨
        column(b, 4.7 * math.cos(a), 4.7 * math.sin(a), .4, 2.75, .24)
    ops = [(-1.5 * PI + TAU * (i + 1) / n - TAU / n * .5, PI * 4.95 / n * .84, 3.0, 3.05, 7) for i in range(n)]
    b.round_wall('wall', 4.95, 4.4, 3.0, 6.2, ops, step=1.4)
    rail = PI * 4.7 / n * .82                        # 柱间矮栏杆，朝中轴与背面各留一个口
    for i in range(n):
        if i in (0, 7, 3, 4):
            continue
        a = TAU * (i + .5) / n
        m = Matrix.Translation((4.55 * math.cos(a), 4.55 * math.sin(a), .4)) @ Matrix.Rotation(a + PI / 2, 4, 'Z')
        b.add('white', [(sx * rail, sy * .16, sz) for sz in (.86, 1.0) for sy in (-1, 1) for sx in (-1, 1)],
              [(0, 1, 5, 4), (3, 2, 6, 7), (4, 5, 7, 6), (1, 0, 2, 3)], local=m)
        for q in range(5):
            b.lathe('white', [(.07, 0), (.12, .2), (.05, .5), (.09, .86)], 6, local=m @ Matrix.Translation(((q - 2) * rail * .38, 0, 0)))
    b.lathe('white', [(4.95, 5.9), (5.5, 6.1), (5.5, 6.4), (4.4, 6.4), (4.4, 6.2)], 48)
    b.lathe('gold', [(5.02, 5.02), (5.05, 5.04)], 48)
    b.lathe('gold', [(5.05, 5.04), (5.05, 5.78)], 48, band=1)
    b.lathe('gold', [(5.05, 5.78), (4.95, 5.8)], 48)
    b.lathe('gold', [(5.5, 6.14), (5.62, 6.16), (5.62, 6.34), (5.5, 6.36)], 48)
    b.dome('wall', 4.4, 4.9, 1.5, 40, 6, inside=True)
    b.dome('dome', 5.3, 6.4, 3.3, 48, 12, .03)          # 单层矮圆顶：高约为半径的 0.62，从 03 机位看压在主殿之下
    for i in range(12):
        a = TAU * (i + .5) / 12
        b.tube('gold', [(5.36 * (math.cos(t) + .03 * math.sin(2 * t)) * math.cos(a), 5.36 * (math.cos(t) + .03 * math.sin(2 * t)) * math.sin(a), 6.4 + 3.32 * math.sin(t))
                        for t in (PI / 2 * k / 8 for k in range(9))], .06, 4)
    spire(b, 9.6, .3, 2.6)
    proto = b.build(ao=1.2)
    for x, y in ((-12.5, -37.5), (12.5, -37.5)):     # 中轴两侧，从庭院望去正好成为画框（概念图 04）
        a = 0
        link_copy(proto, x, y, Z_MAIN, a, .98)
        c.at(x, y, Z_MAIN, a, .98)
        c.lathe('COL', [(6.4, 0), (5.8, .4), (0, .4)], 16)
        for i in range(n):
            t = TAU * i / n
            c.cyl('COL', .45, .45, .4, 6, 6, 4.7 * math.cos(t), 4.7 * math.sin(t))
        c.lathe('COL', [(5.6, 5.9), (4.6, 8), (2.6, 9.4), (0, 10.4)], 12)
    c.at()
    drop(proto)


def gardens(b, c, shrub):
    """喷泉花圃：草地、矮栏杆、灌木镶边与双层水盘（概念图 03 中庭）。"""
    g = Builder('garden')
    g.lathe('white', [(6.4, 0), (6.4, .5), (5.9, .5), (5.9, .34)], 48)
    g.lathe('grass', [(5.9, .34), (2.7, .4)], 40)
    g.lathe('white', [(2.7, .3), (2.7, .85), (2.3, .85), (2.3, .6)], 32)
    g.lathe('water', [(2.3, .66), (0, .7)], 32)
    g.lathe('white', [(.5, .6), (.28, 1), (.24, 1.7), (1.15, 2), (1.2, 2.14), (1, 2.14), (0, 2.02)], 24)
    g.lathe('water', [(1.02, 2.1), (0, 2.12)], 20)
    for i in range(8):                               # 水柱抛物线
        a = TAU * i / 8
        g.tube('foam', [(k * .3 * math.cos(a), k * .3 * math.sin(a), 2.1 + 1.5 * math.sin(PI * (.32 + k * .22)) - .1 * k)
                        for k in range(4)] + [(1.5 * math.cos(a), 1.5 * math.sin(a), .7)], [.02, .03, .03, .03, .02], 4)
    g.tube('foam', [(0, 0, 2.1), (0, 0, 3.7)], [.12, .03], 6)
    g.ring('white', 6.05, 6.3, 1.18, 1.32, 40)
    for i in range(40):
        a = TAU * i / 40
        g.lathe('white', [(.08, .5), (.13, .72), (.06, .95), (.09, 1.18)], 5, local=Matrix.Translation((6.17 * math.cos(a), 6.17 * math.sin(a), 0)))
    proto = g.build(into='plaster', ao=.8)
    for x, y in ((-25, -26.5), (25, -27.5), (-25, -8)):
        link_copy(proto, x, y, Z_MAIN)
        c.cyl('COL', 6.45, 6.45, Z_MAIN - .1, Z_MAIN + 1.32, 20, x, y)
        for i in range(14):
            a = TAU * i / 14
            link_copy(shrub, x + 4.9 * math.cos(a), y + 4.9 * math.sin(a), Z_MAIN + .3, a * 3, .7 + .1 * (i % 3))
    drop(proto)


def greenery(b, c, baluster):
    tree = foliage.palm()
    foliage.palm('LOD1_palm', False)
    shrub = foliage.shrub()
    foliage.shrub('LOD1_shrub', 8, .8)
    round_tree = foliage.topiary()
    foliage.topiary('LOD1_topiary', False)
    cypress = foliage.cypress()
    foliage.cypress('LOD1_cypress', False)
    p = Builder('pot')                               # 赤陶大花盆（概念图 04）
    p.lathe('terracotta', [(.55, 0), (.62, .05), (.9, .45), (1, .85), (.92, 1.2), (.74, 1.42), (.86, 1.5), (.86, 1.62), (.7, 1.62), (.68, 1.5)], 24)
    p.lathe('blush', [(.985, .93), (1.02, .95), (1.0, 1.05), (.955, 1.08)], 24)
    p.lathe('soil', [(.7, 1.5), (0, 1.53)], 16)
    pot = p.build(into='plaster', ao=.6)
    fern = foliage.broadleaf()                       # 盆里的大叶植物
    grass = foliage.tuft('tuft', width=.55, height=.42)
    d = Builder('planter')                           # 外缘白石花槽
    d.box('white', 0, 0, 0, 1.9, 7, .75)
    d.box('white', 0, 0, .75, 2.15, 7.25, .14)
    d.box('sand', 0, 0, .3, 1.96, 7.06, .1)
    d.box('soil', 0, 0, .8, 1.6, 6.7, .12)
    planter = d.build(into='plaster', ao=.5)
    rnd = random.Random(5)

    # 中轴两侧：白石花坛、草地、棕榈与灌木
    for x in (-10.5, 10.5):
        for y in (-25.6, -12):
            b.box('white', x, y, Z_MAIN, 4.4, 9.6, .34)
            b.box('grass', x, y, Z_MAIN + .3, 3.8, 9, .08)
            c.box('COL', x, y, Z_MAIN - .2, 4.4, 9.6, .54)
            link_copy(tree, x, y, Z_MAIN + .36, rnd.uniform(0, TAU), rnd.uniform(1.15, 1.25))
            c.cyl('COL', .4, .35, Z_MAIN, Z_MAIN + 8, 6, x, y)
            for q in range(7):
                link_copy(shrub, x + (-1, 1)[q % 2] * .95, y - 3.9 + q * 1.3, Z_MAIN + .32, rnd.uniform(0, TAU), rnd.uniform(.75, 1.05))
            for q in range(34):
                link_copy(grass, x + rnd.uniform(-1.8, 1.8), y + rnd.uniform(-4.4, 4.4), Z_MAIN + .36, rnd.uniform(0, TAU), rnd.uniform(.7, 1.1))
        for y in (-31.2, -18.8, -5.4):
            sx = 7.4 if x > 0 else -7.6
            link_copy(pot, sx, y, Z_MAIN)
            link_copy(fern, sx, y, Z_MAIN + 1.45, rnd.uniform(0, TAU), 1.15)
            c.cyl('COL', 1, 1, Z_MAIN, Z_MAIN + 1.6, 10, sx, y)
    # 外圈：花槽（灌木 / 柏树）与棕榈组交替，正前方留出降落区
    for i in range(18):
        a = FRONT + TAU * (i + .5) / 18
        if min(i, 17 - i) < 1:
            continue
        x, y = 57 * math.cos(a), 57 * math.sin(a)
        ux, uy = -math.sin(a), math.cos(a)
        link_copy(planter, x, y, 0, a)
        c.box('COL', x, y, 0, 2.1, 7.2, .9, a)
        for q in range(-2, 3):
            tall = i % 3 == 0 and abs(q) != 1
            link_copy(cypress if tall else shrub, x + ux * q * 1.35, y + uy * q * 1.35, .86, rnd.uniform(0, TAU),
                      rnd.uniform(.9, 1.15) if tall else .82)
        low = .66 if min(i, 17 - i) < 4 else 1           # 前沿压低，不挡宫殿群
        # 一高一矮成对，树高约 10～18 m（前沿约 7～12 m）；柏树槽只在正中立一株高的
        for q, k in ((0, 2.0),) if i % 3 == 0 else ((-1.9, 2.05), (1.7, 1.35)) if i % 2 else ((-1.7, 1.45), (1.9, 2.15)):
            link_copy(tree, x + ux * q, y + uy * q, .8, rnd.uniform(0, TAU), k * low * rnd.uniform(.94, 1.06))
    for i in range(18):                              # 花槽之间再补一株，外圈连成一排
        if 2 <= i <= 16:
            a = FRONT + TAU * i / 18
            x, y = 57.4 * math.cos(a), 57.4 * math.sin(a)
            b.lathe('white', [(1.2, 0), (1.2, .55), (1.0, .55), (1.0, .42)], 16, local=Matrix.Translation((x, y, 0)))
            b.lathe('soil', [(1.0, .44), (0, .48)], 12, local=Matrix.Translation((x, y, 0)))
            link_copy(tree, x, y, .4, rnd.uniform(0, TAU), (1.75, 1.3, 1.55)[i % 3] * (.7 if min(i, 18 - i) < 5 else 1) * rnd.uniform(.95, 1.05))
            c.cyl('COL', 1.2, 1.2, 0, .55, 8, x, y)
    # 殿后与拱廊外侧再补几株，从正面看树冠会露在屋顶之间
    for deg, r, k in ((62, 44.6, 1.7), (118, 44.6, 1.55), (100, 43, 1.35), (80, 43, 1.5), (24, 45, 1.45), (156, 45, 1.6), (-44, 44.4, 1.5), (224, 44.4, 1.6)):
        a = math.radians(deg)
        x, y = r * math.cos(a), r * math.sin(a)
        b.lathe('white', [(1.3, 0), (1.3, .5), (1.1, .5), (1.1, .4)], 16, local=Matrix.Translation((x, y, Z_MAIN)))
        b.lathe('soil', [(1.1, .42), (0, .46)], 12, local=Matrix.Translation((x, y, Z_MAIN)))
        link_copy(tree, x, y, Z_MAIN + .4, rnd.uniform(0, TAU), k)
        c.cyl('COL', 1.3, 1.3, Z_MAIN - .1, Z_MAIN + .5, 8, x, y)
    # 降落区两侧的盆栽（概念图 03 前沿）
    for x, y in ((-15.5, -55.2), (15.5, -55.2)):
        link_copy(pot, x, y, 0)
        link_copy(fern, x, y, 1.45, rnd.uniform(0, TAU), 1.25)
        c.cyl('COL', 1, 1, 0, 1.6, 10, x, y)
    # 殿前与时间屋旁的点缀
    for x, y in ((-20, 8), (20, 8), (-6.8, 8.2), (6.8, 8.2), (-14, 41), (14, 41), (17, -20)):
        big = abs(x) > 10
        link_copy(pot, x, y, Z_MAIN)
        c.cyl('COL', 1, 1, Z_MAIN, Z_MAIN + 1.6, 10, x, y)
        link_copy(round_tree if big else cypress, x, y, Z_MAIN + 1.4, rnd.uniform(0, TAU), 1 if big else .95)
    gardens(b, c, shrub)
    terrace(b, c, baluster, shrub)
    for o in (tree, shrub, round_tree, pot, cypress, fern, planter, grass, baluster):
        drop(o)


def lamps(c):
    b = Builder('lamp')
    b.lathe('white', [(.4, 0), (.4, .3), (.16, .5), (.1, 2.6), (.24, 2.8), (.24, 2.9), (0, 2.9)], 12)
    b.lathe('gold', [(.24, 2.86), (.32, 2.95), (.3, 3.05), (0, 3.05)], 12)
    b.ball('lamp', (0, 0, 3.36), .34, 14, 10)
    b.lathe('gold', [(.36, 3.55), (.2, 3.75), (.05, 3.85), (0, 4.15)], 12)
    proto = b.build(into='plaster')
    pts = [(s * 5.6, y, Z_MAIN) for s in (-1, 1) for y in (-28, 4)]
    pts += [(50.4 * math.cos(a), 50.4 * math.sin(a), 0) for a in (FRONT + TAU * (i + .5) / 10 for i in range(10))]
    for x, y, z in pts:
        link_copy(proto, x, y, z)
        c.cyl('COL', .4, .3, z, z + 3, 6, x, y)
    drop(proto)


def far_look(body):
    """把全部材质并成一个哑光低模；贴图材质取其平均色。"""
    tint = {'tile': srgb('#f1e8d8'), 'gold': srgb('#d8a63c')}
    verts, faces, colors = [], [], []
    for o in body:
        mat = o.data.materials[0].name
        if mat == 'glow':
            continue
        layer = o.data.color_attributes.get('Col')
        n = len(verts)
        verts += [v.co.copy() for v in o.data.vertices]
        faces += [tuple(n + i for i in p.vertices) for p in o.data.polygons]
        colors += [(*tint[mat], 1) if mat in tint else tuple(c.color) for c in layer.data] if layer else \
            [(*tint[mat], 1)] * len(o.data.vertices)
    mesh = bpy.data.meshes.new('whole')
    mesh.from_pydata(verts, [], faces)
    layer = mesh.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    for c, v in zip(layer.data, colors):
        c.color = v
    mesh.materials.append(material('matte'))
    mesh.shade_smooth()
    o = bpy.data.objects.new('whole', mesh)
    bpy.context.scene.collection.objects.link(o)
    lod([o], 'lookout', .07)
    drop([o])


def build():
    reset()
    b, c = Builder('lookout'), Builder('lookout')
    bowl(b, c)
    floors(b)
    baluster = balustrade(b, c)
    palace(b, c)
    annexes(c)
    towers(c)
    chamber_house(b, c)
    arcades(b, c)
    wings(b, c)
    kiosks(c)
    greenery(b, c, baluster)
    lamps(c)
    body = b.build(ao=1.8)
    # 从地面仰望时替换整座神殿的远景模型
    far_look(body)
    # Low 档的低模：这两块各是整块网格，不能按视野剔除，单眼原有 73k 与 38k 面
    for o in body:
        if o.name in ('lookout_plaster', 'lookout_gold'):
            lod([o], o.name, .35)
    c.build()
    anchor('landing', 0, -54, 0)
    export('lookout.glb')


if __name__ == '__main__':
    build()
