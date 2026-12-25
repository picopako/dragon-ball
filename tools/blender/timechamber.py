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
    prof = [(1.75, .8), (1.85, 1.6), (1.7, 2.8), (1.15, 3.8), (.42, 4.5), (.22, 4.7), (.42, 4.9), (1.15, 5.6),
            (1.7, 6.6), (1.85, 7.8), (1.75, 8.6)]
    b.lathe('crystal', prof, 32, local=m)
    b.lathe('paint', [(1.6, .85), (1.62, 1.5), (1.1, 2.1), (0, 2.9)], 28, color='#ffae1c', local=m)
    b.lathe('paint', [(0, 4.72), (.18, 4.72), (.95, 5.6), (1.35, 6.3), (.8, 6.15), (0, 5.8)], 28, color='#ffae1c', local=m)
    b.cyl('paint', .035, .035, 2.8, 4.75, 6, x, y, '#ffae1c')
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


def quarters(b, c):
    """起居殿：开放式前廊 + 中央穹顶 + 左寝右膳。"""
    b.lathe('white', [(9.4, 0), (9.4, .18), (9, .18), (9, .36), (0, .36)], 64, local=Matrix.Translation((0, 6, 0)))
    c.lathe('COL', [(9.9, 0), (9, .36), (0, .36)], 32, local=Matrix.Translation((0, 6, 0)))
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
    b.dome('white', r, h + .2, r * .48, 64, 12, .03)
    b.dome('white', r - .4, h - .2, r * .4, 64, 10, inside=True)
    belvedere(b, 5.2, h + 2.5, 3.2, 12, 'white', rise=.9, ribs=8, tip=1.1, seg=48, lucarnes=4)
    for i in range(4):
        a = PI / 4 + PI / 2 * i
        b.lathe('white', [(1.7, h + 2.5), (1.7, h + 2.7), (1.5, h + 2.9)], 20, local=Matrix.Translation((5.3 * math.cos(a), 5.3 * math.sin(a), 0)))
        belvedere(b, 1.35, h + 2.8, 1.8, 6, 'white', ribs=0, tip=.5, seg=20, lucarnes=0, x=5.3 * math.cos(a), y=5.3 * math.sin(a))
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
        for k in range(3):
            wx = cx + (k - 1) * 2.3
            b.box('glass', wx, 1.48, 1.2, .8, .1, 1.3)
            b.ball('glass', (wx, 1.5, 2.5), (.4, .07, .4), 12, 6)
            b.tube('gold', [(wx - .46, 1.44, 1.15), (wx - .46, 1.44, 2.5)] + [(wx - .46 * math.cos(PI * q / 8), 1.44, 2.5 + .46 * math.sin(PI * q / 8)) for q in range(1, 8)]
                   + [(wx + .46, 1.44, 2.5), (wx + .46, 1.44, 1.15), (wx - .46, 1.44, 1.15)], .06, 5)
        c.box('COL', cx, 4, -.36, ln, 5, 6)
    # 正门山花
    b.add('gold', [(-3, -8.55, 5.9), (3, -8.55, 5.9), (2.2, -8.55, 7.1), (0, -8.55, 8.3), (-2.2, -8.55, 7.1)], [(0, 1, 2, 3, 4)], uvs=[[(0, .55), (1, .55), (.86, .78), (.5, .98), (.14, .78)]])
    b.tube('gold', [(-3.1, -8.5, 5.85), (-2.3, -8.5, 7.15), (0, -8.5, 8.45), (2.3, -8.5, 7.15), (3.1, -8.5, 5.85), (-3.1, -8.5, 5.85)], .14, 6)
    b.add('white', [(-3, -8.5, 5.9), (-2.2, -8.5, 7.1), (0, -8.5, 8.3), (2.2, -8.5, 7.1), (3, -8.5, 5.9), (-3, -5, 5.9), (-2.2, -5, 7.1), (0, -5, 8.3), (2.2, -5, 7.1), (3, -5, 5.9)],
          [(0, 1, 6, 5), (1, 2, 7, 6), (2, 3, 8, 7), (3, 4, 9, 8)])
    b.ball('gold', (0, -8.5, 8.8), .3, 12, 8)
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
    b.wall('white', lambda u, k: (u, -.55 + 1.1 * k), -5.4, 5.4, 0, 8.6, [(0, w, 0, spring)], .8)
    n = 28
    for y0, flip in ((-.6, 0), (.6, 1)):             # 正反两面各一条卷草拱券
        v, f, uv = [], [], []
        for i in range(n + 1):
            a = PI * i / n
            for r in (w + .06, w + .78):
                v.append((-r * math.cos(a), y0, spring + r * math.sin(a)))
        for i in range(n):
            q = (2 * i, 2 * i + 1, 2 * i + 3, 2 * i + 2)
            t = [(i / n * 10, .5), (i / n * 10, 1), ((i + 1) / n * 10, 1), ((i + 1) / n * 10, .5)]
            f.append(q if flip else q[::-1])
            uv.append(t if flip else t[::-1])
        b.add('gold', v, f, uvs=uv)
        for r in (w + .02, w + .84):
            b.tube('gold', [(-r * math.cos(PI * i / n), y0, spring + r * math.sin(PI * i / n)) for i in range(n + 1)], .07, 6)
    for s in (-1, 1):
        px = s * (w + .8)
        b.box('white', px, 0, 0, 2.1, 1.6, .9)
        b.box('white', px, 0, .9, 1.9, 1.4, .16)
        b.box('white', px, 0, spring - .3, 1.95, 1.45, .2)
        b.box('gold', px, 0, spring - .1, 2.0, 1.5, .1)
        b.box('white', px, 0, spring, 2.1, 1.6, .22)
        for y0 in (-.72, .72):                       # 柱身镶板的金线框
            q = [(px - .55, y0 * .8, 1.3), (px + .55, y0 * .8, 1.3), (px + .55, y0 * .8, spring - .6), (px - .55, y0 * .8, spring - .6), (px - .55, y0 * .8, 1.3)]
            b.tube('gold', q, .045, 4)
        c.box('COL', px, 0, 0, 2.1, 1.6, 8)
    b.box('white', 0, 0, 8.6, 11.2, 1.6, .5)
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
