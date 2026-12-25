"""精神与时间的房子（内部）：纯白虚空中的起居殿、双沙漏与渐隐的地砖。

原点为传送门落点，访客面朝 -Y 走向虚空；起居殿在其身后与两侧。
"""
import math

import bpy  # noqa: F401
from mathutils import Matrix

from common import PI, TAU, Builder, anchor, belvedere, export, reset

FRONT = -PI / 2


def hourglass(b, c, x, y):
    """蓝金巨型沙漏，高约 9.5 m。"""
    m = Matrix.Translation((x, y, 0))
    for z0 in (0, 8.6):
        b.lathe('blue', [(0, z0), (2.3, z0), (2.45, z0 + .2), (2.45, z0 + .55), (2.2, z0 + .8), (0, z0 + .8)], 32, local=m)
        b.lathe('gold', [(2.47, z0 + .16), (2.52, z0 + .18), (2.52, z0 + .58), (2.47, z0 + .6)], 32, local=m, band=1)
    # 加宽的双层底座与冠檐（概念图 05）
    for z0, k in ((0, 1), (9.4, -1)):
        q = lambda rr, dz: (rr, z0 + k * dz)
        seq = [q(3.0, 0), q(3.0, .16), q(2.78, .24), q(2.78, .66), q(2.5, .76)]
        b.lathe('blue', seq if k > 0 else seq[::-1], 32, local=m)
        ln = [q(2.79, .28), q(2.81, .29), q(2.81, .62), q(2.79, .63)]
        b.lathe('gold', ln if k > 0 else ln[::-1], 32, local=m, band=1)
        ln = [q(3.0, .02), q(3.08, .05), q(3.08, .15), q(3.0, .18)]
        b.lathe('gold', ln if k > 0 else ln[::-1], 32, local=m)
    for i in range(8):
        a = TAU * i / 8
        b.ball('gold', (x + 2.75 * math.cos(a), y + 2.75 * math.sin(a), 9.55), (.2, .2, .32), 8, 6)
    prof = [(1.75, .8), (1.85, 1.6), (1.7, 2.8), (1.15, 3.8), (.42, 4.5), (.22, 4.7), (.42, 4.9), (1.15, 5.6),
            (1.7, 6.6), (1.85, 7.8), (1.75, 8.6)]
    b.lathe('crystal', prof, 32, local=m)
    b.lathe('paint', [(1.66, .85), (1.75, 1.5), (1.62, 1.85), (1.3, 2.25), (.85, 2.62), (.4, 2.88), (0, 3.0)], 28, color='#ffb521', local=m)
    b.lathe('paint', [(0, 4.72), (.18, 4.74), (.38, 4.95), (.72, 5.24), (1.08, 5.6), (1.42, 6.1), (1.6, 6.5), (1.2, 6.42), (.6, 6.22), (0, 6.1)], 28, color='#ffb521', local=m)
    b.cyl('paint', .035, .035, 2.8, 4.75, 6, x, y, '#ffb521')
    for i in range(4):
        a = PI / 4 + TAU * i / 4
        px, py = x + 2.05 * math.cos(a), y + 2.05 * math.sin(a)
        b.cyl('blue', .19, .19, .8, 8.6, 10, px, py)
        for z in (1.0, 3.2, 6.2, 8.4):
            b.ball('gold', (px, py, z), (.3, .3, .22), 10, 8)
    b.lathe('cobalt', [(2.2 * math.cos(t), 9.4 + 1.3 * math.sin(t)) for t in (PI / 2 * k / 8 for k in range(8))] + [(0, 10.7)], 32, local=m)
    b.lathe('gold', [(.5, 10.6), (.3, 11), (.42, 11.3), (.12, 11.7), (0, 12.4)], 16, local=m)
    c.cyl('COL', 2.6, 2.5, 0, 9.4, 12, x, y)


def floor(b, c):
    # 大理石地面一直铺远，由白雾把它融进虚空（概念图 05）
    b.lathe('stone', [(r, 0) for r in (150, 100, 66, 44, 30, 20, 12, 6, 0)], 48)
    # 虚空地面只有碰撞，没有可见几何
    c.add('COL', [(-600, -600, 0), (600, -600, 0), (600, 600, 0), (-600, 600, 0)], [(0, 1, 2, 3)])


def lantern(b, x, y, z, nx, ny):
    """金框壁灯，(nx, ny) 为墙面朝外的方向。"""
    a = math.atan2(ny, nx)
    b.box('gold', x + nx * .16, y + ny * .16, z + .62, .34, .07, .07, a)
    m = Matrix.Translation((x + nx * .32, y + ny * .32, z))
    b.lathe('gold', [(0, -.12), (.1, -.04), (.17, 0), (.17, .06)], 6, local=m)
    b.lathe('lamp', [(.13, .06), (.17, .42)], 6, local=m)
    b.lathe('gold', [(.17, .42), (.24, .44), (.1, .6), (.04, .66), (0, .84)], 6, local=m)


def doorway(b, r, da, w, spring, lamps=True):
    """圆墙拱门的门套：双圈金线、卷草拱券、拱心石、两侧壁灯。"""
    keep, n = b.m.copy(), 18
    b.m = b.m @ Matrix.Rotation(da, 4, 'Z')
    p = lambda u, z, off: ((r + off) * math.sin(u / r), -(r + off) * math.cos(u / r), z)
    path = lambda e: [(-w - e, 0), (-w - e, spring)] + [(-(w + e) * math.cos(PI * i / n), spring + (w + e) * math.sin(PI * i / n)) for i in range(1, n)] + [(w + e, spring), (w + e, 0)]
    for e, t in ((.06, .08), (.46, .1)):
        b.tube('gold', [p(u, z, .1) for u, z in path(e)], t, 5)
    v, f, uv, s = [], [], [], 0
    lo, hi = path(.06), path(.46)
    for i, (q0, q1) in enumerate(zip(lo, hi)):
        v += [p(*q0, .07), p(*q1, .07)]
        if i:
            d = math.dist(hi[i - 1], q1) * .8
            f.append((2 * i - 2, 2 * i, 2 * i + 1, 2 * i - 1)[::-1])
            uv.append([(s, .5), (s + d, .5), (s + d, 1), (s, 1)][::-1])
            s += d
    b.add('gold', v, f, uvs=uv)
    x, y, z = p(0, spring + w + .4, .14)
    b.ball('gold', (x, y, z), (.24, .16, .36), 10, 8)
    if lamps:
        for s in (-1, 1):
            a = -PI / 2 + s * (w + .95) / r
            lantern(b, r * math.cos(a), r * math.sin(a), spring - .5, math.cos(a), math.sin(a))
    b.m = keep


def porch(b, c):
    """正门前的门廊：双柱、蓝筒拱顶、金色卷草山花与台阶（概念图 05）。"""
    y0, y1, w = -7.2, -10.4, 3.3
    b.box('white', 0, -9.7, -.36, 7.6, 2.4, .36)
    for k in range(2):
        b.box('white', 0, -11.1 - k * .4, -.36, 6.6 + k * .5, .5, .24 - k * .12)
    # 台阶的碰撞体是斜坡：垂直的 0.36 m 台沿玩家迈不上去
    c.add('COL', [(-3.8, -8, 0), (3.8, -8, 0), (3.8, -10.95, 0), (-3.8, -10.95, 0), (-4.6, -8, -.37), (4.6, -8, -.37), (4.6, -11.9, -.37), (-4.6, -11.9, -.37)],
          [(3, 2, 1, 0), (7, 6, 2, 3), (6, 5, 1, 2), (4, 7, 3, 0)])
    b.wall('white', lambda u, k: (u, y1 + .6 * k), -w, w, 0, 5.4, [(0, 2.0, 0, 2.7)], .7)
    keep = b.m.copy()                               # 平墙：把圆墙门套的半径放得极大即可
    b.m = b.m @ Matrix.Translation((0, 400 + y1 - .02, 0))
    doorway(b, 400, 0, 2.0, 2.7, False)
    b.m = keep
    for s in (-1, 1):
        lantern(b, s * 2.92, y1, 2.3, 0, -1)
        b.box('white', s * (w - .2), (y0 + y1) / 2 + .3, 0, .4, y0 - y1 - .6, 5.4)
        c.box('COL', s * (w - .45), y1 + .3, 0, 1.3, .7, 5.4)
        c.box('COL', s * (w - .2), (y0 + y1) / 2, 0, .5, y0 - y1, 5.4)
        x = s * (w + .12)                            # 门廊两角的金箍圆柱
        m = Matrix.Translation((x, y1 - .22, 0))
        b.lathe('white', [(.42, 0), (.42, .3), (.3, .45), (.25, 4.5), (.4, 4.8), (.4, 5.05), (0, 5.05)], 12, local=m)
        for z in (.45, 4.35):
            b.lathe('gold', [(.27, z), (.36, z + .05), (.36, z + .16), (.27, z + .2)], 12, local=m)
        b.ball('gold', (x, y1 - .1, 6.0), (.2, .2, .34), 10, 8)
    b.box('blue', 0, y1 + .24, 4.92, 2 * w + .3, .8, .42)
    for z in (4.86, 5.34):
        b.box('gold', 0, y1 + .2, z, 2 * w + .56, 1.0, .1)
    n, v, f, uv = 12, [], [], []                     # 蓝筒拱顶
    for k in range(n + 1):
        t = PI * k / n
        for y in (y1 + .1, y0 + 1.2):
            v.append((3.35 * math.cos(t), y, 5.44 + 2.1 * math.sin(t)))
    for k in range(n):
        f.append((2 * k, 2 * k + 2, 2 * k + 3, 2 * k + 1)[::-1])
        uv.append([(0, k * .35), (0, (k + 1) * .35), (2, (k + 1) * .35), (2, k * .35)][::-1])
    b.add('cobalt', v, f, uvs=uv)
    yf = y1 - .12                                    # 三段折线山花
    out = [(-3.4, 5.44), (-3.4, 5.9), (-2.3, 7.0), (0, 8.5), (2.3, 7.0), (3.4, 5.9), (3.4, 5.44)]
    b.add('white', [(x, yf + .1, z) for x, z in out], [tuple(range(7))])
    b.add('white', [(x, yf + .5, z) for x, z in out][::-1], [tuple(range(7))])
    b.tube('gold', [(x, yf, z) for x, z in out + out[:1]], .13, 6)
    b.tube('gold', [(x * .8, yf + .05, 5.62 + (z - 5.44) * .8) for x, z in out + out[:1]], .06, 5)
    for k, rad in enumerate((.86, .62)):             # 山花圆章与两侧卷草
        b.tube('gold', [(rad * math.cos(TAU * i / 20), yf + .04, 6.6 + rad * math.sin(TAU * i / 20)) for i in range(21)], .07 - .02 * k, 5)
    b.ball('gold', (0, yf + .05, 6.6), (.36, .12, .36), 12, 8)
    for s in (-1, 1):
        b.tube('gold', [(s * (1.1 + .95 * t), yf + .04, 5.95 + .34 * math.sin(t * 5.5) * (1 - t * .5)) for t in (i / 10 for i in range(11))], .07, 5)
        b.ball('gold', (s * 2.3, yf + .1, 7.25), (.17, .17, .3), 8, 6)
    b.ball('gold', (0, yf + .1, 8.95), (.22, .22, .42), 10, 8)


def quarters(b, c):
    """起居殿：开放式前廊 + 中央穹顶 + 左寝右膳。"""
    b.lathe('white', [(10.2, 0), (10.2, .12), (9.8, .12), (9.8, .24), (9.4, .24), (9.4, .36), (0, .36)], 64, local=Matrix.Translation((0, 6, 0)))
    c.lathe('COL', [(10.4, 0), (9.4, .36), (0, .36)], 32, local=Matrix.Translation((0, 6, 0)))
    b.at(0, 6, .36)
    c.at(0, 6, .36)
    b.lathe('tile', [(8.4, .01), (0, .01)], 64)
    r, h = 8, 6
    ops = [(FRONT, 2.2, 0, 3.0), (FRONT - .72, 1.6, 0, 2.6), (FRONT + .72, 1.6, 0, 2.6)]
    b.round_wall('white', r, r - .6, 0, h, ops)
    c.round_wall('COL', r, r - .6, 0, h, ops, step=2)
    b.lathe('white', [(r, h - .5), (r + .6, h - .1), (r + .6, h + .25), (r * .9, h + .25)], 64)
    b.lathe('gold', [(r + .6, h - .14), (r + .7, h - .12)], 64)
    b.lathe('gold', [(r + .7, h - .12), (r + .7, h + .24)], 64, band=1)
    b.lathe('blue', [(r + .04, h - 1.15), (r + .12, h - 1.1), (r + .12, h - .6), (r + .04, h - .55)], 64)
    for z in (h - 1.17, h - .55):                   # 蓝腰线：上下金线 + 菱形金钉
        b.lathe('gold', [(r + .1, z - .03), (r + .19, z), (r + .19, z + .07), (r + .1, z + .1)], 64)
    for i in range(44):
        a = TAU * i / 44
        b.ball('gold', ((r + .13) * math.cos(a), (r + .13) * math.sin(a), h - .84), (.06, .17, .13), 4, 4, (0, 0, a))
    # 门：中门接门廊，两侧各一座带壁灯的卷草拱门
    doorway(b, r, -.72, 1.6, 2.6)
    doorway(b, r, .72, 1.6, 2.6)
    porch(b, c)
    # 墙裙浮雕与壁柱，避开三个门洞
    for a0, a1 in ((FRONT + 1.02, FRONT + TAU - 1.02), (FRONT + .36, FRONT + .43), (FRONT - .43, FRONT - .36)):
        k = 40 if a1 - a0 > 1 else 2
        b.ring('relief', r - .05, r + .09, .25, 1.35, k, a0, a1)
        for z in (.2, 1.33):
            b.ring('gold', r - .05, r + .14, z, z + .08, k, a0, a1)
    for da in (.40, 1.08, 1.32, 1.86, 2.35, 2.85):
        for s in (-1, 1):
            a = FRONT + s * da
            q = lambda rr: (rr * math.cos(a), rr * math.sin(a))
            b.box('white', *q(r + .06), 0, .34, .5, h - 1.2, a)
            b.box('gold', *q(r + .08), h - 1.62, .42, .6, .16, a)
            b.box('gold', *q(r + .08), .1, .42, .6, .14, a)
    # 穹顶下的一圈矮鼓座，每面三联小窗
    up = 1.75
    ops = [(-1.5 * PI + TAU * (i + .5) / 10 + d, .26, h + .7, h + 1.3) for i in range(10) for d in (-.13, 0, .13)]
    b.round_wall('white', 7.5, 7.1, h + .25, h + up + .1, ops, step=.8)
    b.lathe('glass', [(7.05, h + .3), (7.05, h + up)], 48)
    b.lathe('white', [(7.5, h + up - .1), (7.85, h + up + .06), (7.85, h + up + .24), (7.2, h + up + .24)], 64)
    b.lathe('gold', [(7.85, h + up + .07), (7.94, h + up + .1), (7.94, h + up + .2), (7.85, h + up + .23)], 64)
    b.dome('white', 7.4, h + up + .2, r * .48, 64, 12, .03)
    b.dome('white', r - .4, h - .2, r * .4, 64, 10, inside=True)
    belvedere(b, 5.0, h + up + 2.4, 3.3, 12, 'white', rise=.94, ribs=8, tip=1.2, seg=48, lucarnes=4)
    for i in range(4):
        a = PI / 4 + PI / 2 * i
        b.lathe('white', [(2.0, h + up + .9), (2.0, h + up + 2.1), (1.65, h + up + 2.4)], 20, local=Matrix.Translation((5.3 * math.cos(a), 5.3 * math.sin(a), 0)))
        belvedere(b, 1.5, h + up + 2.3, 2.0, 6, 'white', ribs=0, tip=.5, seg=20, lucarnes=0, x=5.3 * math.cos(a), y=5.3 * math.sin(a))
    for i in range(3):
        a = FRONT + (i - 1) * .72
        b.ball('blue', ((r + .05) * math.cos(a), (r + .05) * math.sin(a), 5.35), (.32, .32, .32), 12, 8)
    # 两翼：蓝色筒拱顶、小圆窗（概念图 05）
    for s in (-1, 1):
        x0, x1 = s * 7.95, s * 15.5
        cx, ln = (x0 + x1) / 2, abs(x1 - x0)
        b.box('white', cx, 4, -.36, ln, 5, 4.4)
        b.box('gold', cx, 4, 3.86, ln + .2, 5.24, .14)
        b.box('blue', cx, 4, 3.5, ln + .06, 5.08, .36)
        v, f, uv = [], [], []
        for k in range(13):
            t = PI * k / 12
            for x in (min(x0, x1) - .1, max(x0, x1) + .1):
                v.append((x, 4 - 2.7 * math.cos(t), 4 + 1.9 * math.sin(t)))
        for k in range(12):
            f.append((2 * k, 2 * k + 1, 2 * k + 3, 2 * k + 2))
            uv.append([(0, k * .3), (ln / 2, k * .3), (ln / 2, (k + 1) * .3), (0, (k + 1) * .3)])
        b.add('cobalt', v, f, uvs=uv)
        end = [v[2 * k + (1 if s > 0 else 0)] for k in range(13)]
        b.add('white', end if s > 0 else end[::-1], [tuple(range(13))])
        for k in range(5):                           # 筒拱顶的金肋
            x = min(x0, x1) + ln * k / 4
            b.tube('gold', [(x, 4 - 2.73 * math.cos(PI * q / 10), 4 + 1.93 * math.sin(PI * q / 10)) for q in range(11)], .07, 4)
        for z in (3.44, 3.8):
            b.box('gold', cx, 4, z, ln + .14, 5.18, .08)
        for k in range(12):
            b.ball('gold', (cx + (k - 5.5) * ln / 12, 1.44, 3.66), (.16, .05, .1), 4, 4)
        b.box('relief', cx, 1.48, .1, ln, .12, .85)
        b.box('gold', cx, 1.47, .95, ln, .18, .08)
        for k in range(4):                           # 窗间壁柱
            x = cx + (k - 1.5) * 2.3
            b.box('white', x, 1.46, -.36, .46, .3, 3.8)
            b.box('gold', x, 1.46, 3.12, .56, .36, .14)
        for k in range(3):
            wx = cx + (k - 1) * 2.3
            b.box('white', wx, 1.42, 1.02, 1.15, .34, .14)       # 窗台
            b.box('gold', wx, 1.41, 1.2, .05, .06, 1.7)          # 窗格
            for z in (1.62, 2.05, 2.48):
                b.box('gold', wx, 1.41, z, .8, .06, .045)
            b.box('glass', wx, 1.48, 1.2, .8, .1, 1.3)
            b.ball('glass', (wx, 1.5, 2.5), (.4, .07, .4), 12, 6)
            b.tube('gold', [(wx - .46, 1.44, 1.15), (wx - .46, 1.44, 2.5)] + [(wx - .46 * math.cos(PI * q / 8), 1.44, 2.5 + .46 * math.sin(PI * q / 8)) for q in range(1, 8)]
                   + [(wx + .46, 1.44, 2.5), (wx + .46, 1.44, 1.15), (wx - .46, 1.44, 1.15)], .06, 5)
        c.box('COL', cx, 4, -.36, ln, 5, 6)
    # 寝具
    for y in (.6, 3.0):
        b.box('white', -5.2, y, 0, 2.7, 1.6, .4)
        b.box('blue', -5.0, y, .4, 2.3, 1.54, .14)
        b.ball('white', (-6.2, y, .62), (.28, .55, .15), 12, 8)
        c.box('COL', -5.2, y, 0, 2.7, 1.6, .55)
    # 餐桌与粮罐
    b.lathe('white', [(.5, 0), (.25, .3), (.25, .65), (1.25, .78), (1.25, .88), (0, .88)], 28, local=Matrix.Translation((4.6, 1.2, 0)))
    c.cyl('COL', 1.2, 1.2, 0, .9, 10, 4.6, 1.2)
    for i in range(3):
        a = TAU * i / 3
        b.lathe('wood', [(.34, 0), (.34, .46), (0, .5)], 14, local=Matrix.Translation((4.6 + 1.9 * math.cos(a), 1.2 + 1.9 * math.sin(a), 0)))
        b.lathe('gold', [(.1, .88), (.2, 1.0), (.17, 1.0), (0, .92)], 12, local=Matrix.Translation((4.6 + .7 * math.cos(a), 1.2 + .7 * math.sin(a), 0)))
    for k in range(3):
        b.lathe('sand', [(.4, 0), (.6, .4), (.55, 1), (.35, 1.2), (.42, 1.3), (0, 1.32)], 16, local=Matrix.Translation((3.4 + k * 1.15, 4.6, 0)))
    c.box('COL', 4.5, 4.7, 0, 3.6, 1.2, 1.3)
    # 返回的光门
    frame = [(-1.5, 6.6, 0), (-1.5, 6.6, 2.6)]
    frame += [(-1.5 * math.cos(PI * i / 12), 6.6, 2.6 + 1.5 * math.sin(PI * i / 12)) for i in range(1, 12)]
    frame += [(1.5, 6.6, 2.6), (1.5, 6.6, 0)]
    b.tube('gold', frame, .2, 8)
    door = [(p[0] * .96, 6.62, p[2]) for p in frame]
    b.add('portal', door[::-1], [tuple(range(len(door)))])
    c.box('COL', 0, 7.4, 0, 3.6, .9, 4.2)
    for s in (-1, 1):
        for y in (-3.2, 3.6):
            b.lathe('gold', [(.3, 0), (.12, .2), (.07, 1.9), (.25, 2.1), (0, 2.12)], 12, local=Matrix.Translation((s * 2.6, y, 0)))
            b.ball('lamp', (s * 2.6, y, 2.34), .24, 12, 8)
            c.cyl('COL', .3, .3, 0, 2.4, 6, s * 2.6, y)
    b.at()
    c.at()
    anchor('void_portal', 0, 12.1, .36)
    anchor('void_exit', 0, 7.5, .36)


def gateway(b, c):
    """虚空边缘的大理石拱门：金色卷草拱券、镶板壁柱（概念图 05 的前景）。"""
    dx, dy = 17 / 32.8, 28 / 32.8                    # 朝向起居殿
    x, y = -19 + dx * 4.5 + dy * .6, -30 + dy * 4.5 - dx * .6
    rot = math.atan2(-dx, dy)
    b.at(x, y, 0, rot)
    c.at(x, y, 0, rot)
    w, spring = 3.8, 3.7
    b.wall('wall', lambda u, k: (u, -1.05 + 2.1 * k), -7.6, 7.6, 0, 9.4, [(0, w, 0, spring)], .8)
    n = 28
    for y0, flip in ((-1.1, 0), (1.1, 1)):             # 正反两面各一条卷草拱券
        v, f, uv = [], [], []
        for i in range(n + 1):
            a = PI * i / n
            for r in (w + .06, w + 1.16):
                v.append((-r * math.cos(a), y0, spring + r * math.sin(a)))
        for i in range(n):
            q = (2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2)
            t = [(i / n * 10, .5), (i / n * 10, 1), ((i + 1) / n * 10, 1), ((i + 1) / n * 10, .5)]
            f.append(q if flip else q[::-1])
            uv.append(t if flip else t[::-1])
        b.add('gold', v, f, uvs=uv)
        for r, t in ((w + .02, .1), (w + 1.2, .13), (w + 1.52, .05)):
            b.tube('gold', [(-r * math.cos(PI * i / n), y0, spring + r * math.sin(PI * i / n)) for i in range(n + 1)], t, 6)
    for s in (-1, 1):
        px = s * (w + 1.25)                          # 贴在墙前的厚壁柱
        for z, bw, d, hh in ((0, 2.9, 3.1, .75), (.75, 2.7, 2.9, .2), (.95, 2.4, 2.6, spring - 1.45),
                             (spring - .5, 2.6, 2.8, .16), (spring - .26, 2.75, 2.95, .2), (spring - .06, 2.95, 3.15, .26)):
            b.box('wall', px, 0, z, bw, d, hh)
        b.box('gold', px, 0, spring - .35, 2.66, 2.86, .1)
        x0 = s * (w + 3.1)
        b.box('wall', x0, 0, 0, 1.5, 2.6, .95)      # 外侧墙裙
        for y0 in (-1, 1):
            for cx, bw, z0, z1, y in ((px, .85, 1.2, spring - .75, 1.33), (s * (w + 3.15), .62, 2.0, 8.2, 1.08)):
                for e, t in ((0, .06), (.16, .028)):  # 镶板：倒角金框，内外两道
                    g, k = bw - e, .16
                    lo, hi = z0 + e, z1 - e
                    q = [(-g + k, lo), (g - k, lo), (g, lo + k), (g, hi - k), (g - k, hi), (-g + k, hi), (-g, hi - k), (-g, lo + k), (-g + k, lo)]
                    b.tube('gold', [(cx + u, y0 * y, z) for u, z in q], t, 4)
            b.box('gold', x0, y0 * 1.33, .2, 1.2, .06, .58)
            for a in range(8):                       # 墙裙金牌上的八瓣花
                t = TAU * a / 8
                b.ball('gold', (x0 + .15 * math.cos(t), y0 * 1.38, .49 + .15 * math.sin(t)), (.11, .04, .05), 6, 4, (0, -t, 0))
        for z in (1.35, 2.0, 2.65):                  # 门洞内侧的菱形金饰
            b.ball('gold', (px - s * 1.2, 0, z), (.05, .3, .24), 4, 4)
        c.box('COL', px, 0, 0, 2.9, 3.1, 8)
        c.box('COL', s * (w + 3), 0, 0, 1.8, 2.2, 8)
    v, f, uv = [], [], []                            # 拱腹中央的卷草带
    for i in range(n + 1):
        a = PI * i / n
        for y0 in (-.55, .55):
            v.append((-(w - .03) * math.cos(a), y0, spring + (w - .03) * math.sin(a)))
    for i in range(n):
        f.append((2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2))
        uv.append([(i / n * 8, .5), (i / n * 8, 1), ((i + 1) / n * 8, 1), ((i + 1) / n * 8, .5)])
    b.add('gold', v, f, uvs=uv)
    b.add('gold', v, [q[::-1] for q in f], uvs=[q[::-1] for q in uv])
    b.ball('gold', (0, 0, spring + w + .6), (.5, 1.3, .75), 14, 10)
    b.box('white', 0, 0, 9.4, 15.6, 2.7, .3)
    b.box('gold', 0, 0, 9.7, 15.8, 2.9, .14)
    b.box('white', 0, 0, 9.84, 16.2, 3.2, .4)
    b.at()
    c.at()


def build():
    reset()
    b, c = Builder('timechamber'), Builder('timechamber')
    floor(b, c)
    quarters(b, c)
    hourglass(b, c, -11.2, -4.5)
    hourglass(b, c, 11.2, -4.5)
    b.build(ao=1.4)
    g = Builder('gateway')
    gateway(g, c)
    g.build(ao=1.4)
    c.build()
    export('timechamber.glb')


if __name__ == '__main__':
    build()
