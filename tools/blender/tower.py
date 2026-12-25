"""卡林塔：300 m 细塔（分段浮雕环带）+ 塔顶球形观景台，以及连接天神殿的如意棒。

原点为塔底中心；观景台地面 z = DECK。
"""
import math

import bpy  # noqa: F401
from mathutils import Matrix

from common import PI, TAU, Builder, anchor, drop, export, link_copy, lod, reset

DECK = 300.0


def shaft(b, c):
    # 塔基：三级圆台
    b.lathe('white', [(12, -2), (12, .5), (10.5, .5), (10.5, 1.1), (9, 1.1), (9, 1.8), (7, 1.8)], 64)
    b.lathe('sand', [(7, 1.8), (6.6, 3), (5.4, 6), (4.7, 12), (4.4, 20)], 48)
    b.lathe('stone', [(4.4, 20), (3.7, 150), (3.4, 282)], 48)
    c.lathe('COL', [(12.4, -2), (12, .5), (9, 1.8), (7, 1.8), (4.8, 10), (4.4, 20), (3.4, 282)], 16)
    # 每 13 m 一道环带，红白相间；间隔处加图腾菱形浮雕
    ring = Builder('towerband')
    ring.lathe('white', [(1, -1.1), (1.09, -.9), (1.09, .9), (1, 1.1)], 40)
    ring.lathe('terracotta', [(1.09, -.45), (1.13, -.4), (1.13, .4), (1.09, .45)], 40)
    for i in range(12):
        a = TAU * i / 12
        ring.ball('gold', (1.12 * math.cos(a), 1.12 * math.sin(a), 0), (.045, .045, .26), 8, 6)
    proto = ring.build(into='matte')
    lod(proto, 'towerband_matte', .12)
    relief = Builder('towerrelief')
    for i in range(6):
        a = TAU * i / 6
        m = Matrix.Rotation(a, 4, 'Z')
        relief.add('terracotta', [(1.0, 0, -2.6), (1.0, .28, 0), (1.0, 0, 2.6), (1.0, -.28, 0), (1.07, 0, 0)],
                   [(0, 1, 4), (1, 2, 4), (2, 3, 4), (3, 0, 4)], local=m)
    proto2 = relief.build()
    z = 20
    while z < 284:
        r = 4.4 - (z - 20) / 262
        for o in proto + proto2:
            k = bpy.data.objects.new(o.name, o.data)
            up = z if o in proto else z + 6.5
            if up > 278:
                continue
            k.matrix_world = Matrix.Translation((0, 0, up)) @ Matrix.Diagonal((r, r, 1, 1))
            bpy.context.scene.collection.objects.link(k)
        z += 13
    drop(proto + proto2)


def deck(b, c):
    """球形观景台：下半碗 + 环形围栏 + 八柱 + 穹顶。"""
    b.at(0, 0, DECK)
    c.at(0, 0, DECK)
    b.lathe('white', [(3.4, -18), (4.2, -16), (4.4, -15), (6.5, -11.5), (9.8, -6.5), (11.8, -2.4), (12.4, -.8),
                      (12.4, .1), (11.9, .1), (11.9, 0)], 64)
    b.lathe('terracotta', [(12.4, -.62), (12.6, -.55), (12.6, -.15), (12.4, -.08)], 64)
    b.lathe('gold', [(4.4, -15.2), (4.9, -15), (4.9, -14.2), (4.7, -14)], 32)
    for i in range(16):
        a = TAU * i / 16
        b.ball('terracotta', (10.2 * math.cos(a), 10.2 * math.sin(a), -5.6), (.6, .6, .9), 10, 8)
    b.lathe('sand', [(11.9, 0), (10.6, 0)], 64)
    b.lathe('tile', [(10.6, 0), (4.2, 0)], 64)
    b.lathe('terracotta', [(4.2, 0), (3.8, 0)], 48)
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
    for i in range(8):
        a = TAU * (i + .5) / 8
        x, y = 10.6 * math.cos(a), 10.6 * math.sin(a)
        m = Matrix.Translation((x, y, 0))
        b.lathe('white', [(.6, 0), (.6, .4), (.42, .7), (.36, 5.3), (.6, 5.8), (.6, 6.2)], 14, local=m)
        b.lathe('terracotta', [(.4, 2.4), (.48, 2.45), (.48, 2.9), (.4, 2.95)], 14, local=m)
        c.cyl('COL', .5, .5, 0, 6.2, 8, x, y)
    # 穹顶
    b.ring('white', 9.4, 12, 6.2, 6.9, 64)
    b.ring('gold', 11.95, 12.15, 6.4, 6.65, 64)
    b.dome('dome', 11.6, 6.9, 8.2, 64, 16, .04)
    b.dome('white', 9.5, 6.3, 6.6, 48, 12, inside=True)
    for i in range(16):
        a = TAU * i / 16
        pts = [(11.75 * (math.cos(t) + .04 * math.sin(2 * t)) * math.cos(a),
                11.75 * (math.cos(t) + .04 * math.sin(2 * t)) * math.sin(a), 6.9 + 8.3 * math.sin(t))
               for t in (PI / 2 * .93 * k / 10 for k in range(11))]
        b.tube('gold', pts, .13, 5)
    b.lathe('white', [(2.2, 14.6), (2.2, 16), (1.6, 16.6), (1, 17.4), (1, 18.2), (0, 18.2)], 24)
    b.lathe('gold', [(2.2, 15.2), (2.35, 15.25), (2.35, 15.6), (2.2, 15.65)], 24)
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
