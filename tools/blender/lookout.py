"""天神殿：碗形浮岛、三层广场、主殿、两座配殿、拱廊、精神时间屋外观、植被与装饰。

原点为外圈平台中心，z=0 是外圈地面。主广场高 1.2 m，主殿台基高 2.4 m。
"""
import math
import random

import bpy  # noqa: F401  独立 bpy 模块需先导入它，mathutils 才可用
from mathutils import Matrix

from common import (PI, TAU, Builder, anchor, drop, export, link_copy, lod, material,
                    reset, srgb)

R_RIM = 62.0        # 平台半径
R_MAIN = 47.0       # 主广场半径
Z_MAIN = 1.2
PALACE = (0.0, 27.0)
Z_POD = 2.4
CHAMBER = (26.0, -9.0)
ANNEX = [(-30.0, 19.0), (30.0, 19.0)]
FRONT = -PI / 2


def bowl(b, c):
    """浮岛底部：檐口 → 半球碗 → 收束的吊座。"""
    b.lathe('white', [(60.5, -4.2), (62.4, -3.4), (62.4, -1.2), (63, -.8), (63, 0), (R_RIM, 0)], 128)
    b.lathe('gold', [(62.4, -2.7), (62.75, -2.6), (62.75, -1.9), (62.4, -1.8)], 128)
    prof = [(58.5 * math.cos(t), -5 - 36 * math.sin(t)) for t in (PI / 2 * .84 * i / 16 for i in range(17))]
    b.lathe('stone', prof[::-1] + [(60.5, -4.2)], 96)
    r, z = prof[-1]
    b.lathe('gold', [(r - 1, z - 1.4), (r + .6, z - 1.2), (r + .6, z + .3), (r, z + .4)], 64)
    b.lathe('white', [(0, z - 12), (3, z - 11.6), (7.5, z - 9), (r - 1, z - 4), (r - 1, z - 1.4)], 48)
    b.lathe('gold', [(0, z - 15), (1.2, z - 14.6), (1.6, z - 12.4), (3.2, z - 11.5)], 24)
    # 碗身经线肋与圆形舷窗
    for i in range(24):
        a = TAU * i / 24
        pts = [((58.9 * math.cos(t)) * math.cos(a), (58.9 * math.cos(t)) * math.sin(a), -5 - 36.4 * math.sin(t))
               for t in (PI / 2 * .84 * k / 12 for k in range(13))]
        b.tube('sand', pts, .45, 6)
        a += TAU / 48
        t = .42
        p = (58.6 * math.cos(t) * math.cos(a), 58.6 * math.cos(t) * math.sin(a), -5 - 36 * math.sin(t))
        b.ball('gold', p, (1.7, 1.7, 1.7), 14, 8)
        q = tuple(v * 1.012 for v in p[:2]) + (p[2] - .35,)
        b.ball('glass', q, 1.45, 14, 8)
    c.lathe('COL', [(0, -56), (22, -40), (46, -26), (62, -6), (63, 0), (49, 0), (R_MAIN, Z_MAIN), (0, Z_MAIN)], 48)
    anchor('pole_top', 0, 0, z - 14.8)


def floors(b):
    """同心铺装：色带与方砖交替，圆弧台阶环绕主广场。"""
    b.lathe('sand', [(R_RIM, 0), (59.6, 0)], 128)
    b.lathe('tile', [(59.6, 0), (52, 0)], 128)
    b.lathe('terracotta', [(52, 0), (51, 0)], 128)
    b.lathe('tile', [(51, 0), (49, 0)], 128)
    steps = [(49, 0)]
    for i in range(4):
        r = 49 - i * .5
        steps += [(r, .3 * (i + 1)), (r - .5, .3 * (i + 1))]
    b.lathe('white', steps, 128)
    rings = [(47, 45.6, 'sand'), (45.6, 45, 'terracotta'), (45, 24, 'tile'), (24, 23.2, 'terracotta'),
             (23.2, 22, 'sand'), (22, 21.2, 'terracotta'), (21.2, 9, 'tile'), (9, 8.4, 'terracotta'),
             (8.4, 7, 'sand'), (7, 0, 'white')]
    for r0, r1, m in rings:
        b.lathe(m, [(r0, Z_MAIN), (r1, Z_MAIN)], 96)
    # 中心八芒星与中轴引道嵌线
    for i in range(8):
        a = TAU * i / 8
        for m, ln, w, h in (('terracotta', 6.4, 1.5, .02), ('gold', 4.4, .9, .035)):
            v = [(0, 0, Z_MAIN + h)] + [(r * math.cos(a + d), r * math.sin(a + d), Z_MAIN + h)
                                      for r, d in ((w * 1.25, -PI / 8), (ln, 0), (w * 1.25, PI / 8))]
            b.add(m, v, [(0, 1, 2), (0, 2, 3)])
    for x in (-3.4, 3.4):
        for y0, y1 in ((-44.5, -24.4), (-20.8, -9.3)):
            b.box('terracotta', x, (y0 + y1) / 2, Z_MAIN, .35, y1 - y0, .02)


def balustrade(b, c):
    """外缘栏杆：立柱实例化，扶手为整圈旋转体。"""
    r = 60.6
    b.lathe('white', [(r + .28, 0), (r + .28, .18), (r - .28, .18), (r - .28, 0)], 128)
    b.lathe('white', [(r + .22, .92), (r + .28, 1.0), (r + .2, 1.12), (r - .2, 1.12), (r - .28, 1.0),
                      (r - .22, .92), (r + .22, .92)], 128)
    p = Builder('baluster')
    p.lathe('white', [(.09, .18), (.15, .32), (.13, .45), (.06, .62), (.09, .78), (.11, .92)], 8)
    proto = p.build()
    far = Builder('LOD1_baluster')
    far.lathe('white', [(.11, .18), (.09, .92)], 4)
    far.build()
    n = 264
    for i in range(n):
        a = TAU * i / n
        if i % 11:
            link_copy(proto, r * math.cos(a), r * math.sin(a), 0, a)
    drop(proto)
    q = Builder('railpost')
    q.lathe('white', [(.42, 0), (.42, 1.3), (.5, 1.34), (.5, 1.46), (0, 1.46)], 12)
    q.ball('gold', (0, 0, 1.74), .32, 12, 8)
    proto = q.build(into='matte')
    for i in range(24):
        a = TAU * i / 24
        link_copy(proto, r * math.cos(a), r * math.sin(a))
    drop(proto)
    c.ring('COL', r - .3, r + .6, 0, 1.15, 64)


def rotunda(b, c, r, h, door_w, door_h, dome_mat, windows=6, thick=.6, ribs=12):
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
        for rr, face in ((r - thick * .45, (0, 1, 2, 3)), (r - thick * .55, (3, 2, 1, 0))):   # 内外各一面
            cx, cy = rr * math.cos(a), rr * math.sin(a)
            q = [(cx - u[0] * w, cy - u[1] * w, z0), (cx + u[0] * w, cy + u[1] * w, z0),
                 (cx + u[0] * w, cy + u[1] * w, z1), (cx - u[0] * w, cy - u[1] * w, z1)]
            b.add('glass', q, [face])
        b.box('gold', (r + .08) * math.cos(a), (r + .08) * math.sin(a), h * .36 - .25, .5, w * 2.5, .2, a)
    # 墙裙与檐口（墙裙避开门洞）
    gap = (door_w + .35) / r
    b.ring('sand', r - .05, r + .18, 0, .55, 48, FRONT + gap, FRONT + TAU - gap)
    b.lathe('white', [(r, h - .9), (r + .25, h - .7), (r + .25, h - .45), (r + .7, h - .1), (r + .7, h + .25),
                      (r * .96, h + .25)], 64)
    b.lathe('gold', [(r + .7, h - .02), (r + .82, h), (r + .82, h + .16), (r + .7, h + .18)], 64)
    b.dome(dome_mat, r * .98, h + .25, r * .92, 64, 18, .03)
    b.dome('white', r - thick * .7, h - .2, r * .85, 64, 12, inside=True)
    for i in range(ribs):
        a = TAU * (i + .5) / ribs
        pts = []
        for k in range(11):
            t = PI / 2 * k / 10
            rr = r * .99 * (math.cos(t) + .03 * math.sin(2 * t))
            pts.append((rr * math.cos(a), rr * math.sin(a), h + .25 + r * .93 * math.sin(t)))
        b.tube('gold', pts, r * .012, 5)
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


def spire(b, z, r, h):
    """塔尖：珠串 + 尖锥。"""
    b.lathe('gold', [(r * 1.5, z), (r * 1.6, z + .3), (r * .7, z + .8), (r * .6, z + 1.3)], 16)
    b.ball('gold', (0, 0, z + 1.3 + r), r, 16, 10)
    b.lathe('gold', [(r * .45, z + 1.2 + r * 1.9), (0, z + h)], 12)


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
        st += [(r, Z_MAIN + .3 * (i + 1)), (r - .5, Z_MAIN + .3 * (i + 1))]
    b.lathe('white', st, 96)
    b.lathe('sand', [(16, Z_POD), (15.2, Z_POD)], 96)
    b.lathe('tile', [(15.2, Z_POD), (9.4, Z_POD)], 96)
    b.lathe('terracotta', [(9.4, Z_POD), (9, Z_POD)], 64)
    b.lathe('white', [(9, Z_POD), (3.4, Z_POD)], 64)
    b.lathe('gold', [(3.4, Z_POD), (3, Z_POD)], 48)
    b.lathe('terracotta', [(3, Z_POD), (0, Z_POD)], 48)
    c.lathe('COL', [(18, Z_MAIN - .1), (18, Z_MAIN), (16, Z_POD), (0, Z_POD)], 48)

    # 主殿
    b.at(px, py, Z_POD)
    c.at(px, py, Z_POD)
    r, h = 11.5, 8.4
    rotunda(b, c, r, h, 2.1, 3.6, 'dome', windows=9, ribs=16)
    top = h + .25 + r * .92
    b.lathe('white', [(2.9, top - .7), (2.7, top + 2.2), (3.1, top + 2.5), (3.1, top + 2.8), (2.6, top + 2.8)], 32)
    b.lathe('gold', [(3.1, top + 2.55), (3.2, top + 2.6), (3.2, top + 2.72), (3.1, top + 2.76)], 32)
    for i in range(8):
        a = TAU * i / 8
        b.ball('glass', (2.72 * math.cos(a), 2.72 * math.sin(a), top + 1.2), (.35, .35, .7), 10, 8)
    b.dome('dome', 2.7, top + 2.8, 2.9, 32, 10, .05)
    spire(b, top + 5.6, .55, 7)
    c.lathe('COL', [(12.2, h), (11, h + 5), (6, h + 9.6), (3, h + 11), (3, h + 13.5), (0, h + 17)], 16)

    # 四座宣礼塔
    for i in range(4):
        a = PI / 4 + PI / 2 * i
        x, y = 14.1 * math.cos(a), 14.1 * math.sin(a)
        m = Matrix.Translation((x, y, 0))
        b.lathe('wall', [(1.35, 0), (1.35, .6), (1.1, .8), (.95, 11.6), (1.7, 12.4), (1.7, 12.9), (1.1, 12.9),
                         (1.0, 15.4), (1.35, 15.7), (1.35, 16), (1.1, 16)], 20, local=m)
        for z in (4.2, 8.2, 15.75):
            rr = 1.18 if z < 10 else 1.4
            b.lathe('gold', [(rr - .2, z), (rr, z + .05), (rr, z + .25), (rr - .2, z + .3)], 20, local=m)
        b.lathe('dome', [(1.15, 16), (1.5, 16.6), (1.45, 17.2), (.9, 18.3), (.35, 19.2), (.1, 20)], 20, local=m)
        b.ball('gold', (x, y, 20.2), .28, 10, 8)
        b.lathe('gold', [(.09, 20.3), (0, 21.8)], 8, local=m)
        for k in range(4):
            t = TAU * k / 4 + a
            b.ball('glass', (x + .98 * math.cos(t), y + .98 * math.sin(t), 14.1), (.28, .28, .6), 8, 6)
        c.cyl('COL', 1.4, 1.2, 0, 19, 8, x, y)

    # 门廊：双柱 + 带拱顶的檐板
    for sx in (-1, 1):
        for y in (-12.7, -14.9):
            column(b, sx * 3.5, y, 0, 5.8, .45)
            c.cyl('COL', .6, .6, 0, 5.8, 8, sx * 3.5, y)
    b.box('white', 0, -13.3, 5.8, 9.2, 5.2, .5)
    b.box('gold', 0, -15.95, 5.95, 9.3, .14, .2)
    n = 14
    v, f = [], []
    for i in range(n + 1):
        t = PI * i / n
        for y in (-15.8, -11.2):
            v.append((3.4 * math.cos(t), y, 6.3 + 2.1 * math.sin(t)))
    for i in range(n):
        f.append((2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1)[::-1])
    f.append(tuple(2 * i for i in range(n + 1)))
    b.add('dome', v, f)
    b.ball('gold', (0, -15.8, 7.3), (.75, .2, .75), 16, 8)
    b.ball('red', (0, -15.95, 7.3), (.5, .15, .5), 14, 8)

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
            b.tube('gold', [(x, y, 6.4), (0, 0, 10.5), (0, 0, 17.5)], .035, 5)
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


def annexes(c):
    """两侧配殿共用一套网格。"""
    b = Builder('annex')
    dummy = Builder('annex_col')
    rotunda(b, dummy, 6.5, 5.4, 1.4, 2.5, 'white', windows=6, ribs=8)
    b.lathe('white', [(8.4, -.0), (8.4, .3), (7.9, .3), (7.9, .45), (0, .45)], 48)
    b.lathe('tile', [(5.8, .46), (0, .46)], 48)
    top = 5.65 + 6.5 * .92
    spire(b, top - .15, .38, 4.2)
    # 室内陈设：经卷架、水缸、吊灯
    for a in (PI * .28, PI * .72):
        x, y = 4.9 * math.cos(a), 4.9 * math.sin(a)
        for k in range(4):
            b.box('wood', x, y, .45 + k * .7, .5, 2, .08, a)
            for s in range(5):
                if k < 3:
                    t = (s - 2) * .36
                    b.ball(['red', 'gold', 'blue'][(s + k) % 3], (x - math.sin(a) * t, y + math.cos(a) * t, .64 + k * .7),
                           (.3, .11, .11), 8, 6, (0, 0, a))
    b.lathe('blue', [(.4, .45), (.75, .9), (.8, 1.3), (.5, 1.75), (.6, 1.85), (.45, 1.85), (.42, 1.6), (0, 1.6)], 20,
            local=Matrix.Translation((0, 4.4, 0)))
    b.tube('gold', [(0, 0, 11), (0, 0, 5.2)], .035, 5)
    b.ball('lamp', (0, 0, 4.95), .36, 14, 10)
    proto = b.build(ao=1.4)
    for i, (x, y) in enumerate(ANNEX):
        anchor(f'annex_{i}', x, y, Z_MAIN + 4)
        rot = math.atan2(y + 6, x) - PI / 2      # 正门朝向广场中前部
        link_copy(proto, x, y, Z_MAIN, rot)
        c.at(x, y, Z_MAIN, rot)
        c.lathe('COL', [(8.9, 0), (7.9, .45), (0, .45)], 24)
        c.round_wall('COL', 6.5, 5.9, 0, 5.4, [(FRONT, 1.4, 0, 2.5)], step=1.8)
        c.lathe('COL', [(7.2, 5.4), (6, 9), (0, 12)], 12)
        for a in (PI * .28, PI * .72):
            c.box('COL', 4.9 * math.cos(a), 4.9 * math.sin(a), .4, .7, 2.1, 2.4, a)
        c.cyl('COL', .8, .8, .4, 1.8, 8, 0, 4.4)
    c.at()
    drop(proto)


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
    """广场东西两侧的弧形拱廊，拱心悬挂风铃。"""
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
        for i in range(n):
            a = a0 + (a1 - a0) * (i + .5) / n
            x, y = 41.5 * math.cos(a), 41.5 * math.sin(a)
            b.lathe('dome', [(1.5 * math.cos(t), Z_MAIN + 6.7 + 1.2 * math.sin(t)) for t in (PI / 2 * k / 6 for k in range(6))]
                    + [(0, Z_MAIN + 7.9)], 16, local=Matrix.Translation((x, y, 0)))
            b.ball('gold', (x, y, Z_MAIN + 8.05), .18, 8, 6)
            b.tube('gold', [(x, y, Z_MAIN + 6.2), (x, y, Z_MAIN + 5)], .025, 4)
            b.lathe('gold', [(0, Z_MAIN + 4.55), (.3, Z_MAIN + 4.55), (.22, Z_MAIN + 4.75), (.16, Z_MAIN + 5), (0, Z_MAIN + 5.05)], 12,
                    local=Matrix.Translation((x, y, 0)))
            b.box('red', x, y, Z_MAIN + 3.95, .02, .16, .6, a)
            b.box('red', x, y, Z_MAIN + 3.95, .16, .02, .6, a)


def palm(name='palm', near=True):
    b = Builder(name)
    fronds, seg, step = (13, 8, 1) if near else (8, 3, 3)
    pts = [(.55 * (k / 9) ** 2, 0, 7 * k / 9) for k in range(10)]
    bark = lambda v: (.36 + .1 * math.sin(v.z * 9), .22 + .06 * math.sin(v.z * 9), .11)
    radii = [.34 - .016 * k + (.05 if k % 2 else 0) for k in range(10)]
    b.tube('paint', pts[::step], radii[::step], 8 if near else 4, bark)
    tip = pts[-1]
    rnd = random.Random(3)
    for i in range(fronds):
        a = TAU * i / fronds + rnd.uniform(-.12, .12)
        ln, up = rnd.uniform(3, 3.8), rnd.uniform(.5, 1.5)
        spine = []
        for k in range(seg):
            t = k / (seg - 1)
            spine.append((tip[0] + math.cos(a) * ln * t, tip[1] + math.sin(a) * ln * t,
                          tip[2] + up * math.sin(t * 2.2) - 1.9 * t * t))
        sx, sy = -math.sin(a), math.cos(a)
        g = rnd.uniform(.85, 1.15)
        col = lambda v, g=g: (.10 * g, (.30 + .05 * (v.z - 5)) * g, .07 * g)
        v, f = [], []
        for k in range(seg):                     # 两侧羽片下垂成 V 形
            t = k / (seg - 1)
            w = .75 * math.sin(PI * (.12 + .86 * t)) + .03
            p = spine[k]
            o = len(v)
            v += [p, (p[0] + sx * w, p[1] + sy * w, p[2] - w * .55), (p[0] - sx * w, p[1] - sy * w, p[2] - w * .55)]
            if k:
                q = o - 3
                # 羽片只占节段的一部分，形成锯齿叶缘
                f += [(q, o, o + 1), (q, q + 1, o + 1) if k % 2 else (q, o, q + 1),
                      (o, q, o + 2), (q + 2, q, o + 2) if k % 2 else (o, q, q + 2)]
        b.add('leaf', v, f, col)
    for i in range(4 if near else 0):
        a = TAU * i / 4
        b.ball('paint', (tip[0] + .3 * math.cos(a), .3 * math.sin(a), tip[2] - .25), .2, 8, 6, color='#8a5a2a')
    return b.build(60, into='leaf')


def blob(b, mat, c, r, seed, color, seg=14, rings=9, amp=.16):
    """表面起伏的球状树冠。"""
    rnd = random.Random(seed)
    ph = [rnd.uniform(0, TAU) for _ in range(3)]
    verts, faces = [], []
    for j in range(rings + 1):
        t = -PI / 2 + PI * j / rings
        for i in range(seg):
            a = TAU * i / seg
            d = (math.cos(t) * math.cos(a), math.cos(t) * math.sin(a), math.sin(t))
            k = 1 + amp * math.sin(d[0] * 5 + ph[0]) * math.sin(d[1] * 5 + ph[1]) + amp * .6 * math.sin(d[2] * 7 + ph[2])
            verts.append(tuple(c[n] + r[n] * d[n] * k for n in range(3)))
    for j in range(rings):
        for i in range(seg):
            n = (i + 1) % seg
            faces.append((j * seg + i, j * seg + n, (j + 1) * seg + n, (j + 1) * seg + i))
    lo, hi = c[2] - r[2], c[2] + r[2]
    b.add(mat, verts, faces, lambda v: tuple(x * (.5 + .7 * (v.z - lo) / (hi - lo)) for x in color))


def greenery(b, c):
    tree = palm()
    palm('LOD1_palm', False)
    s = Builder('shrub')
    green = (.13, .36, .08)
    for k, (x, y, r) in enumerate(((0, 0, .75), (.6, .25, .5), (-.5, .35, .55), (.1, -.5, .5))):
        blob(s, 'leaf', (x, y, r * .7), (r, r, r * .85), k, green, 10, 7)
    for k in range(9):
        a = k * 2.4
        s.ball('paint', (.62 * math.cos(a), .62 * math.sin(a), .75 + .2 * math.sin(k)), .09, 6, 4,
               color=('#f3697e', '#fff3c0', '#f6a52c')[k % 3])
    shrub = s.build(60, into='leaf')
    lod(shrub, 'shrub_leaf', .16)
    t = Builder('topiary')
    t.tube('paint', [(0, 0, 0), (.05, 0, 1), (0, 0, 2.2)], [.2, .14, .12], 8, '#6d4a2c')
    blob(t, 'leaf', (0, 0, 3.1), (1.35, 1.35, 1.25), 5, (.16, .42, .1), 18, 12, .08)
    round_tree = t.build(60, into='leaf')
    lod(round_tree, 'topiary_leaf', .22)
    p = Builder('pot')
    p.lathe('white', [(.9, 0), (1.1, .1), (1.3, .9), (1.45, .95), (1.45, 1.1), (1.2, 1.1), (1.2, .95)], 24)
    p.lathe('gold', [(1.2, .6), (1.3, .62), (1.33, .75), (1.22, .77)], 24)
    p.lathe('soil', [(1.2, .95), (0, 1.0)], 16)
    pot = p.build(into='matte', ao=.6)
    rnd = random.Random(5)

    # 中轴两侧条形花坛
    for x in (-10.5, 10.5):
        for y in (-31, -15.5):
            for m, dx, dy, h in (('white', 3.4, 12.4, .55), ('gold', 3.5, 12.5, .1)):
                z = Z_MAIN + (0 if m == 'white' else .42)
                b.box(m, x, y, z, dx, dy, h)
            b.box('white', x, y, Z_MAIN + .5, 3.7, 12.7, .12)
            b.box('soil', x, y, Z_MAIN + .55, 3, 12, .12)
            c.box('COL', x, y, Z_MAIN - .2, 3.7, 12.7, .85)
            for k in (-1, 0, 1):
                link_copy(tree, x, y + k * 4.3, Z_MAIN + .6, rnd.uniform(0, TAU), rnd.uniform(.85, 1.1))
                c.cyl('COL', .35, .3, Z_MAIN, Z_MAIN + 7, 6, x, y + k * 4.3)
            for k in range(6):
                link_copy(shrub, x + rnd.uniform(-.7, .7), y - 5 + k * 2, Z_MAIN + .62, rnd.uniform(0, TAU), rnd.uniform(.7, 1))
    # 外圈盆栽：棕榈与球形树交替，正前方留出降落区
    for i in range(20):
        a = FRONT + TAU * (i + .5) / 20
        if min(i, 19 - i) < 1:
            continue
        x, y = 55.5 * math.cos(a), 55.5 * math.sin(a)
        link_copy(pot, x, y)
        c.cyl('COL', 1.4, 1.4, 0, 1.1, 10, x, y)
        link_copy(tree if i % 2 else round_tree, x, y, .9, rnd.uniform(0, TAU), .82 if i % 2 else 1.1)
    # 殿前与时间屋旁的点缀
    for x, y in ((-20, 6), (20, 6), (-24, -10), (-24, -17), (33.5, -17), (17.5, -20), (-14, 41), (14, 41)):
        link_copy(pot, x, y, Z_MAIN)
        c.cyl('COL', 1.4, 1.4, Z_MAIN, Z_MAIN + 1.1, 10, x, y)
        link_copy(round_tree, x, y, Z_MAIN + .9, rnd.uniform(0, TAU), 1.05)
    for o in (tree, shrub, round_tree, pot):
        drop(o)


def lamps(c):
    b = Builder('lamp')
    b.lathe('white', [(.4, 0), (.4, .3), (.16, .5), (.1, 2.6), (.24, 2.8), (.24, 2.9), (0, 2.9)], 12)
    b.lathe('gold', [(.24, 2.86), (.32, 2.95), (.3, 3.05), (0, 3.05)], 12)
    b.ball('lamp', (0, 0, 3.36), .34, 14, 10)
    b.lathe('gold', [(.36, 3.55), (.2, 3.75), (.05, 3.85), (0, 4.15)], 12)
    proto = b.build(into='matte')
    pts = [(s * 6.2, y, Z_MAIN) for s in (-1, 1) for y in (-38, -23.2, -7.8, 4)]
    pts += [(50.4 * math.cos(a), 50.4 * math.sin(a), 0) for a in (FRONT + TAU * (i + .5) / 10 for i in range(10))]
    for x, y, z in pts:
        link_copy(proto, x, y, z)
        c.cyl('COL', .4, .3, z, z + 3, 6, x, y)
    drop(proto)


def far_look(body):
    """把全部材质并成一个哑光低模；贴图材质取其平均色。"""
    tint = {'tile': srgb('#dccfb4'), 'stone': srgb('#cbb48e'), 'gold': srgb('#e3a72f')}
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
    balustrade(b, c)
    palace(b, c)
    annexes(c)
    chamber_house(b, c)
    arcades(b, c)
    greenery(b, c)
    lamps(c)
    body = b.build(ao=1.8)
    # 从地面仰望时替换整座神殿的远景模型
    far_look(body)
    c.build()
    anchor('landing', 0, -54, 0)
    export('lookout.glb')


if __name__ == '__main__':
    build()
