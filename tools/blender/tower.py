"""卡林塔：300 m 细塔（分段浮雕环带）+ 塔顶球形观景台，以及连接天神殿的如意棒。

原点为塔底中心；观景台地面 z = DECK。
"""
import math

import bpy  # noqa: F401
from mathutils import Matrix

from common import PI, TAU, Builder, anchor, drop, export, link_copy, lod, reset

DECK = 300.0


def shaft(b, c):
    """白石塔身：带壁柱的宽大塔基、浮雕环带与挑出的环形阳台（概念图 01）。"""
    b.lathe('white', [(15, -2), (15, .5), (13.8, .5), (13.8, 1), (12.6, 1), (12.6, 1.6), (9.5, 1.6)], 64)
    b.lathe('stone', [(9.8, 1.6), (9.4, 7), (8.6, 7.4)], 48)
    b.lathe('relief', [(8.6, 7.4), (8.2, 13), (7.3, 13.6), (6.4, 20), (5.6, 24)], 48)
    for i in range(16):                              # 塔基一圈尖顶壁柱
        a = TAU * (i + .5) / 16
        for r, h, w in ((10.4, 9.5, 1.5), (8.7, 15.5, 1.2)):
            x, y = r * math.cos(a), r * math.sin(a)
            b.box('white', x, y, 1.6, w, w * .8, h - 1.6, a)
            b.lathe('sand', [(w * .72, h), (w * .72, h + .3), (0, h + 1.5)], 4, local=Matrix.Translation((x, y, 0)) @ Matrix.Rotation(a + PI / 4, 4, 'Z'))
    b.box('white', 0, -10.4, 1.6, 4.6, 2.4, 8)
    door = [(-1.4, -11.65, 1.7), (1.4, -11.65, 1.7)] + [(1.4 * math.cos(PI * i / 10), -11.65, 5.6 + 1.7 * math.sin(PI * i / 10)) for i in range(11)]
    b.add('dark', door, [tuple(range(len(door)))])
    b.tube('sand', [(-1.6, -11.7, 1.7)] + [(-1.6 * math.cos(PI * i / 10), -11.7, 5.6 + 1.9 * math.sin(PI * i / 10)) for i in range(11)] + [(1.6, -11.7, 1.7)], .18, 5)
    b.lathe('relief', [(5.6, 24), (5, 87), (4.4, 150), (4.15, 217), (3.9, 284)], 48)
    c.lathe('COL', [(15.4, -2), (15, .5), (12.6, 1.6), (11, 1.6), (9.6, 15), (5.8, 24), (4.5, 150), (4, 284)], 16)
    ring = Builder('towerband')
    ring.lathe('white', [(1, -1.2), (1.07, -1), (1.07, 1), (1, 1.2)], 40)
    ring.lathe('sand', [(1.07, -.62), (1.1, -.55), (1.1, .55), (1.07, .62)], 40)
    for i in range(20):
        a = TAU * i / 20
        ring.ball('white', (1.095 * math.cos(a), 1.095 * math.sin(a), 0), (.03, .1, .42), 8, 6, (0, 0, a))
    proto = ring.build(into='plaster')
    lod(proto, 'towerband_plaster', .12)
    relief = Builder('towerrelief')                  # 两层带间的菱形 / 方框浮雕
    for i in range(10):
        m = Matrix.Rotation(TAU * i / 10, 4, 'Z')
        frame = [(1.0, -.26, -2.4), (1.0, .26, -2.4), (1.0, .26, 2.4), (1.0, -.26, 2.4), (1.03, -.2, -2), (1.03, .2, -2), (1.03, .2, 2), (1.03, -.2, 2)]
        relief.add('sand', frame, [(0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)], local=m)
        relief.add('white', [(1.02, 0, -1.7), (1.02, .17, 0), (1.02, 0, 1.7), (1.02, -.17, 0), (1.07, 0, 0)],
                   [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)], local=m)
    proto2 = relief.build()
    radius = lambda z: 5.6 - (z - 24) / 126 * 1.2 if z < 150 else 4.4 - (z - 150) / 134 * .5
    z = 27
    while z < 280:
        for o in proto + proto2:
            up = z if o in proto else z + 5
            if up > 276:
                continue
            k = bpy.data.objects.new(o.name, o.data)
            r = radius(up)
            k.matrix_world = Matrix.Translation((0, 0, up)) @ Matrix.Diagonal((r, r, 1, 1))
            bpy.context.scene.collection.objects.link(k)
        z += 10
    drop(proto + proto2)
    for z in (62, 112, 182):                         # 环形阳台与其上的一圈拱窗
        r = radius(z)
        b.lathe('white', [(r, z - 3), (r + .5, z - 2.2), (r + 1.9, z - .6), (r + 2.1, z), (r + 2.1, z + 1.3), (r + 1.8, z + 1.3), (r + 1.8, z + .2), (r, z + .2)], 40)
        b.lathe('sand', [(r + 2.1, z + .1), (r + 2.2, z + .15), (r + 2.2, z + .45), (r + 2.1, z + .5)], 40)
        for i in range(10):
            a = TAU * i / 10
            b.ball('dark', (r * math.cos(a), r * math.sin(a), z + 2.7), (.14, .55, 1.3), 8, 8, (0, 0, a))


def deck(b, c):
    """球形观景台：下半碗 + 环形围栏 + 八柱 + 穹顶。"""
    b.at(0, 0, DECK)
    c.at(0, 0, DECK)
    b.lathe('white', [(3.9, -17), (4.6, -16), (4.8, -14.6), (4.4, -14), (4.9, -11.5)], 64)
    b.lathe('relief', [(4.9, -11.5), (5.7, -10.2), (6.6, -9), (7.8, -7.6), (9, -6.2), (10, -4.7), (11, -3.2)], 96, size=5)
    b.lathe('white', [(11, -3.2), (12, -1.2), (12.5, -.9), (12.5, .1), (11.9, .1), (11.9, 0)], 96)
    b.lathe('sand', [(12.5, -.66), (12.64, -.6), (12.64, -.2), (12.5, -.14)], 64)
    b.lathe('sand', [(4.8, -15.4), (5, -15.2), (5, -14.9), (4.8, -14.7)], 32)
    for i in range(18):                              # 碗底两圈叶形浮雕
        a = TAU * i / 18
        for r, z, h in ((10.2, -4.4, 1.7), (7.3, -8.1, 1.4)):
            k = math.radians(20) * .42
            pts = [((r + 1.5 * (q / 8 - .5) ** 2) * math.cos(a + k * math.cos(PI * q / 8)), (r + 1.5 * (q / 8 - .5) ** 2) * math.sin(a + k * math.cos(PI * q / 8)),
                    z - h * math.sin(PI * q / 8) + h * .9) for q in range(9)]
            rr = lambda z: 9 + (z + 6.2) * .667 if z > -6.2 else 6.6 + (z + 9) * .857
            pts = [(rr(p[2]) * p[0] / math.hypot(p[0], p[1]) * 1.012, rr(p[2]) * p[1] / math.hypot(p[0], p[1]) * 1.012, p[2]) for p in pts]
            b.tube('sand', pts, .11, 4)
    b.lathe('sand', [(11.9, 0), (10.6, 0)], 64)
    b.lathe('tile', [(10.6, 0), (4.2, 0)], 64)
    b.lathe('sand', [(4.2, 0), (3.8, 0)], 48)
    b.lathe('white', [(3.8, 0), (0, 0)], 48)
    c.lathe('COL', [(3.4, -18), (12.4, -.8), (12.4, 0), (0, 0)], 24)
    # 围栏：矮墙式，四面留出视野
    b.ring('white', 11.3, 11.8, .0, .12, 64)
    b.ring('white', 11.25, 11.85, .95, 1.12, 64)
    c.ring('COL', 11.2, 11.9, 0, 1.12, 24)
    p = Builder('towerpost')
    p.lathe('white', [(.12, .1), (.17, .35), (.08, .65), (.13, .95)], 8)
    proto = p.build()
    far = Builder('LOD1_towerpost')
    far.lathe('white', [(.13, .1), (.12, .95)], 4)
    far.build()
    for i in range(72):
        a = TAU * i / 72
        link_copy(proto, 11.55 * math.cos(a), 11.55 * math.sin(a), DECK)
    drop(proto)
    n = 12                                           # 十二柱连拱
    for i in range(n):
        a = PI / 2 + TAU * i / n
        x, y = 10.6 * math.cos(a), 10.6 * math.sin(a)
        m = Matrix.Translation((x, y, 0))
        b.lathe('white', [(.6, 0), (.6, .4), (.44, .7), (.36, 3.3), (.6, 3.7), (.6, 4)], 14, local=m)
        b.lathe('sand', [(.4, 3.1), (.47, 3.15), (.47, 3.35), (.42, 3.4)], 14, local=m)
        c.cyl('COL', .5, .5, 0, 6.2, 8, x, y)
    ops = [(-1.5 * PI + TAU * (i + .5) / n, 2.3, 3.95, 4) for i in range(n)]
    b.round_wall('relief', 11, 10.3, 3.95, 7, ops, step=1.2)
    for i in range(n):                               # 拱肩圆形浮雕
        a = PI / 2 + TAU * i / n
        b.ball('sand', (11 * math.cos(a), 11 * math.sin(a), 6), (.14, .42, .42), 12, 8, (0, 0, a))
    # 素白穹顶 + 环形圆窗
    b.ring('white', 9.8, 11.9, 6.9, 7.35, 64)
    b.ring('sand', 11.85, 12, 7.02, 7.22, 64)
    b.dome('white', 11.4, 7.35, 8.6, 96, 24, .03)
    b.lathe('relief', [(11.44 * (math.cos(t) + .03 * math.sin(2 * t)), 7.35 + 8.63 * math.sin(t)) for t in (.02, .08, .14, .2)], 96)
    b.lathe('relief', [(11.44 * (math.cos(t) + .03 * math.sin(2 * t)), 7.35 + 8.63 * math.sin(t)) for t in (.74, .82, .9, .98)], 96)
    b.dome('white', 10.3, 6.8, 6.4, 48, 12, inside=True)
    for i in range(10):
        a = -PI / 2 + TAU * i / 10
        t = .43
        r = 11.4 * (math.cos(t) + .03 * math.sin(2 * t))
        p = Matrix.Translation((r * math.cos(a), r * math.sin(a), 7.35 + 8.6 * math.sin(t))) @ Matrix.Rotation(a, 4, 'Z') @ Matrix.Rotation(PI / 2 - .55, 4, 'Y')
        for mat, prof in (('white', [(1.55, -.4), (1.55, .32), (1.3, .38)]), ('sand', [(1.3, .38), (1.05, .3)]),
                          ('white', [(1.05, .3), (.95, .42), (.72, .42), (.72, .26)]), ('dark', [(.74, .27), (0, .27)])):
            b.lathe(mat, prof, 32, local=p)
    for i in range(20):                              # 顶部放射状石棱
        a = TAU * i / 20
        pts = [(11.45 * (math.cos(t) + .03 * math.sin(2 * t)) * math.cos(a), 11.45 * (math.cos(t) + .03 * math.sin(2 * t)) * math.sin(a), 7.38 + 8.62 * math.sin(t))
               for t in (.98 + .44 * k / 4 for k in range(5))]
        b.tube('sand', pts, .07, 4)
    b.lathe('white', [(2.6, 15.2), (2.6, 16.1), (1.9, 16.5), (1.2, 17), (1.2, 18.2), (0, 18.2)], 24)
    b.lathe('sand', [(2.6, 15.6), (2.7, 15.65), (2.7, 15.9), (2.6, 15.95)], 24)
    c.lathe('COL', [(12, 6.2), (12, 7), (9.5, 12), (4, 15), (1, 18), (.5, 18)], 16)

    # 室内陈设：超神水坛、仙豆罐、蒲团、矮桌
    m = Matrix.Translation((0, 0, 0))
    b.lathe('white', [(1.9, 0), (1.9, .25), (1.4, .25), (1.4, .5), (.5, .7), (.4, 1.1), (.7, 1.3), (0, 1.3)], 24, local=m)
    b.lathe('blue', [(.3, 1.3), (.62, 1.6), (.66, 1.95), (.36, 2.25), (.42, 2.4), (.3, 2.4), (.28, 2.2), (0, 2.2)], 24, local=m)
    b.lathe('gold', [(.64, 1.72), (.68, 1.75), (.68, 1.85), (.65, 1.88)], 24, local=m)
    c.lathe('COL', [(2, 0), (1.4, .5), (.8, 1.3), (.6, 2.4), (0, 2.4)], 12)
    for k, (x, y, s) in enumerate(((-7.6, 3.2, 1), (-6.7, 4.6, .8), (-8, 1.6, .7))):
        m = Matrix.Translation((x, y, 0)) @ Matrix.Scale(s, 4)
        b.lathe('terracotta' if k % 2 else 'sand', [(.5, 0), (.9, .6), (.85, 1.2), (.5, 1.6), (.6, 1.75), (.45, 1.75),
                                                    (.4, 1.5), (0, 1.5)], 18, local=m)
        c.cyl('COL', .8 * s, .8 * s, 0, 1.7 * s, 8, x, y)
    for x, y in ((6, 4.6), (7.6, 3)):
        b.lathe('red', [(.7, 0), (.8, .1), (.7, .22), (0, .25)], 20, local=Matrix.Translation((x, y, 0)))
    b.box('wood', 6, 3, .35, 1.3, .9, .1, .75)
    for dx, dy in ((.4, .3), (-.4, .3), (.4, -.3), (-.4, -.3)):
        b.box('wood', 6 + dx, 3 + dy, 0, .1, .1, .36)
    for i in range(7):
        b.ball('paint', (6 + .14 * math.cos(i * 2.4) * (i % 3), 3 + .1 * math.sin(i * 2.4), .5), .055, 8, 6, color='#6f9a3c')
    for i in range(4):
        a = TAU * i / 4
        x, y = 7 * math.cos(a), 7 * math.sin(a)
        b.tube('gold', [(x, y, 9), (x, y, 4.9)], .03, 5)
        b.ball('lamp', (x, y, 4.6), .32, 12, 8)
    b.at()
    c.at()
    anchor('korin', 1.5, -5.4, DECK, 0)
    anchor('korin_landing', 5.5, -7, DECK)
    anchor('pole_bottom', 0, 0, DECK + 18)


def build():
    reset()
    b, c = Builder('tower'), Builder('tower')
    shaft(b, c)
    deck(b, c)
    b.build(ao=1.6)
    c.build()
    export('tower.glb')


if __name__ == '__main__':
    build()
