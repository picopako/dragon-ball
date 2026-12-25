"""圣地卡林：塔底草原、林带、乌帕的帐篷与远山。原点为塔底中心，z=0 为地面。"""
import math
import random

import bpy  # noqa: F401
from mathutils import noise, Vector

from common import PI, TAU, Builder, anchor, drop, export, link_copy, lod, reset


def height(x, y):
    d = math.hypot(x, y)
    k = min(1, max(0, (d - 70) / 260))
    k = k * k * (3 - 2 * k)
    n = noise.noise(Vector((x / 170, y / 170, 3))) + .45 * noise.noise(Vector((x / 60, y / 60, 9)))
    far = min(1, max(0, (d - 900) / 900))
    return k * (n * 20 + 5) + far * 26 * (1 + n)


def terrain(b, c):
    """极坐标网格：近处细、远处粗。"""
    radii = [0, 14, 28, 45, 62, 80] + [80 * 1.19 ** i for i in range(1, 22)]
    seg = 96
    v = [(0, 0, 0)]
    for r in radii[1:]:
        for i in range(seg):
            a = TAU * i / seg
            v.append((r * math.cos(a), r * math.sin(a), height(r * math.cos(a), r * math.sin(a))))
    f = [(0, 1 + i, 1 + (i + 1) % seg) for i in range(seg)]
    for j in range(len(radii) - 2):
        for i in range(seg):
            n = (i + 1) % seg
            p, q = 1 + j * seg, 1 + (j + 1) * seg
            f.append((p + i, q + i, q + n, p + n))

    def color(p):
        n = noise.noise(Vector((p.x / 38, p.y / 38, 1))) * .5 + .5
        m = noise.noise(Vector((p.x / 9, p.y / 9, 5))) * .5 + .5
        g = [.17 + .17 * n + .06 * m, .36 + .13 * n + .06 * m, .06 + .04 * n]
        d = math.hypot(p.x, p.y)
        path = max(0, 1 - abs(p.x + 3 * math.sin(p.y / 14)) / 5) * (p.y < -8) * max(0, 1 + p.y / 130)
        near = max(0, 1 - max(0, d - 13) / 12)
        k = min(1, max(path, near) * 1.3)
        return tuple(a * (1 - k) + s * k for a, s in zip(g, (.55, .40, .22)))

    b.add('ground', v, f, color)
    keep = 1 + 13 * seg                      # 碰撞只需可飞行范围
    c.add('COL', v[:keep], [q for q in f if max(q) < keep])


def forest():
    rnd = random.Random(4)
    p = Builder('pine')
    p.tube('paint', [(0, 0, -1), (0, 0, 3.2)], [.42, .3], 7, '#5d4028')
    for k in range(4):
        z, r = 2.2 + k * 2.1, 2.9 - k * .62
        g = .75 + .14 * k
        p.lathe('leaf', [(0, z + .5), (r, z), (r * .45, z + 1.7), (0, z + 3.1)], 9,
                color=lambda v, g=g: (.08 * g, .25 * g, .08 * g))
    pine = p.build(30, into='leaf')
    far = Builder('LOD1_pine')
    for z, r, h in ((1.4, 2.7, 5), (5.2, 1.7, 5)):
        far.lathe('leaf', [(r, z), (0, z + h)], 5, color=(lambda v: (.045, .18, .065)))
    far.build(30)
    o = Builder('oak')
    o.tube('paint', [(0, 0, -1), (.1, 0, 2), (0, 0, 4)], [.5, .34, .25], 7, '#6b4a2e')
    for x, y, z, r in ((0, 0, 6, 2.7), (1.6, .5, 5, 1.8), (-1.5, .8, 5.2, 1.9), (.2, -1.5, 5, 1.8)):
        o.ball('leaf', (x, y, z), (r, r, r * .85), 10, 7,
               color=lambda v: tuple(s * (.75 + .3 * v.z) for s in (.21, .42, .10)))
    oak = o.build(60, into='leaf')
    lod(oak, 'oak_leaf', .13)
    n = 0
    while n < 620:
        a, d = rnd.uniform(0, TAU), 60 + 620 * rnd.random() ** 1.3
        x, y = d * math.cos(a), d * math.sin(a)
        if noise.noise(Vector((x / 90, y / 90, 7))) < -.12 or (abs(x) < 34 and y < 0 and d < 170):
            continue
        s = rnd.uniform(.8, 1.7)
        link_copy(pine if rnd.random() < .3 else oak, x, y, height(x, y), rnd.uniform(0, TAU), s)
        n += 1
    drop(pine + oak)


def camp(b, c):
    """乌帕家的圆锥帐篷、图腾柱与篝火。"""
    x, y = -19, -22
    b.at(x, y, 0, .7)
    c.at(x, y, 0, .7)
    b.lathe('paint', [(3.6, 0), (.35, 6.4)], 12, color=lambda v: (.78, .62, .40) if v.z < 3 else (.70, .5, .3))
    for z, col in ((1.0, '#c23b2c'), (1.5, '#2f62b8'), (4.4, '#c23b2c')):
        r = 3.63 - 3.25 * z / 6.4
        b.lathe('paint', [(r + .03, z), (r - .13, z + .3)], 12, color=col)
    b.add('dark', [(-.9, -3.66, .02), (.9, -3.66, .02), (0, -2.35, 2.8)], [(0, 1, 2)])
    for i in range(6):
        a = TAU * i / 6
        b.tube('wood', [(.3 * math.cos(a), .3 * math.sin(a), 6), (-.6 * math.cos(a), -.6 * math.sin(a), 7.6)], .06, 5)
    c.cyl('COL', 3.7, .4, 0, 6.4, 12)
    b.at(14, -20)
    c.at(14, -20)
    for k, col in enumerate(('#c23b2c', '#d9a23a', '#2f7a6b', '#b5552f')):
        z = k * 1.5
        b.lathe('paint', [(.75, z), (.85, z + .2), (.8, z + 1.3), (.7, z + 1.5)], 10, color=col)
        for s in (-1, 1):
            b.ball('paint', (s * .3, -.74, z + .95), (.17, .1, .2), 10, 6, color='#fff6e4')
            b.ball('paint', (s * .3, -.83, z + .95), (.08, .05, .1), 8, 5, color='#17130f')
        b.box('paint', 0, -.8, z + .35, .7, .14, .16, color='#fff6e4')
        spike = [(0, -.75, z + .75), (0, -1.15, z + .62)]
        b.tube('paint', spike, [.14, .02], 6, '#e3a72f')
    for s in (-1, 1):
        b.box('paint', s * 1.6, 0, 4.9, 2, .16, .7, color='#c23b2c')
    b.lathe('paint', [(.75, 6), (0, 6.02)], 10, color='#b5552f')
    c.cyl('COL', .95, .95, 0, 6, 8)
    b.at(-9, -27)
    for i in range(9):
        a = TAU * i / 9
        b.ball('stone', (.95 * math.cos(a), .95 * math.sin(a), .1), (.28, .24, .2), 8, 6)
    for i in range(4):
        a = PI * i / 4
        b.tube('wood', [(.7 * math.cos(a), .7 * math.sin(a), .08), (-.5 * math.cos(a), -.5 * math.sin(a), .42)], .08, 6)
    b.at()
    c.at()
    anchor('upa', -5.2, -29, 0)
    anchor('takeoff', 0, -34, 0)


def mountains(b):
    """远山剪影环，交给雾融进天际线。"""
    for ring, (r, h, col) in enumerate(((1750, 210, (.16, .27, .30)), (2500, 380, (.24, .36, .46)))):
        seg = 180
        v = []
        for i in range(seg):
            a = TAU * i / seg
            n = noise.noise(Vector((math.cos(a) * 5, math.sin(a) * 5, ring * 7)))
            n2 = noise.noise(Vector((math.cos(a) * 17, math.sin(a) * 17, ring * 7 + 2)))
            top = h * max(.12, .5 + n * .9 + n2 * .35)
            v += [((r - 260) * math.cos(a), (r - 260) * math.sin(a), -20), (r * math.cos(a), r * math.sin(a), top)]
        f = []
        for i in range(seg):
            n = (i + 1) % seg
            f.append((2 * i, 2 * i + 1, 2 * n + 1, 2 * n))
        b.add('ground', v, f, lambda p, col=col, h=h: tuple(c + (.9 - c) * max(0, p.z / h - .72) * 2 for c in col))


def build():
    reset()
    b, c = Builder('sanctuary'), Builder('sanctuary')
    terrain(b, c)
    forest()
    camp(b, c)
    mountains(b)
    b.build(70, ao=.9)
    c.build()
    export('sanctuary.glb')


if __name__ == '__main__':
    build()
