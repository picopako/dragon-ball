"""筋斗云与积云：多球体素融合 → 平滑 → 减面，顶点色烘焙明暗渐变。"""
import math
import random

import bmesh
import bpy

from common import TAU, export, material, reset, srgb


def puff(name, balls, voxel, tris, low, high, smooth=6):
    """balls: [(x, y, z, r, 垂直压缩)]。low/high 为底部与顶部颜色。"""
    bm = bmesh.new()
    for x, y, z, r, k in balls:
        g = bmesh.ops.create_icosphere(bm, subdivisions=3, radius=r)
        bmesh.ops.scale(bm, vec=(1, 1, k), verts=g['verts'])
        bmesh.ops.translate(bm, vec=(x, y, z), verts=g['verts'])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)
    r = o.modifiers.new('remesh', 'REMESH')
    r.mode, r.voxel_size = 'VOXEL', voxel
    s = o.modifiers.new('smooth', 'SMOOTH')
    s.factor, s.iterations = .5, smooth
    dg = bpy.context.evaluated_depsgraph_get()
    n = len(o.evaluated_get(dg).data.polygons) * 2
    d = o.modifiers.new('decimate', 'DECIMATE')
    d.ratio = min(1, tris / n)
    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    o.modifiers.clear()
    o.data = mesh
    mesh.name = name
    lo, hi = srgb(low), srgb(high)
    zs = [v.co.z for v in mesh.vertices]
    z0, z1 = min(zs), max(zs)
    col = mesh.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    mesh.update()
    for i, v in enumerate(mesh.vertices):
        # 高度 + 法线朝向共同决定明暗，凹陷处自然偏暗
        t = .55 * (v.co.z - z0) / (z1 - z0) + .45 * (v.normal.z * .5 + .5)
        t = t * t * (3 - 2 * t)
        col.data[i].color = (*(a + (b - a) * t for a, b in zip(lo, hi)), 1)
    mesh.color_attributes.active_color = col
    mesh.shade_smooth()
    mesh.materials.append(material('cloud'))
    return o


def nimbus():
    """筋斗云：扁平中段可站立，边缘团絮，尾部渐细上翘。朝 -Y 前进。"""
    reset()
    rnd = random.Random(2)
    balls = [(0, 0, -.18, .95, .42), (0, .55, -.18, .8, .45), (0, -.5, -.18, .75, .45)]
    for i in range(16):
        a = TAU * i / 16
        r = rnd.uniform(.34, .5)
        balls.append((.98 * math.cos(a), 1.28 * math.sin(a), rnd.uniform(-.2, -.04), r, .82))
    for i in range(10):
        a = TAU * i / 10 + .3
        balls.append((.6 * math.cos(a), .85 * math.sin(a), -.42, rnd.uniform(.3, .42), .7))
    for k in range(8):          # 尾迹
        t = k / 7
        balls.append((.26 * math.sin(k * 1.4), 1.6 + 1.7 * t, -.18 + .42 * t * t, .44 * (1 - t) ** .8 + .07, .85))
    for s in (-1, 1):
        for k in range(4):
            t = k / 3
            balls.append((s * (.62 + .1 * t), 1.2 + .95 * t, -.2 + .18 * t, .27 * (1 - t) + .07, .8))
    puff('nimbus', balls, .06, 3600, '#e9b13c', '#fff3a6', 4)
    export('nimbus.glb')


def cumulus():
    reset()
    for idx, (n, spread, tall) in enumerate(((34, 1.0, 1.25), (44, 1.7, .8), (30, .8, 2.1))):
        rnd = random.Random(20 + idx)
        balls = []
        for _ in range(n):
            a, d = rnd.uniform(0, TAU), rnd.random() ** .6
            r = rnd.uniform(1.5, 3.9) * (1.15 - .5 * d)
            balls.append((d * 8 * spread * math.cos(a), d * 5.5 * math.sin(a), (1 - d) * 5 * tall * rnd.random() + r * .25, r, .9))
        balls.append((0, 0, 0, 5 * spread, .35))
        puff(f'cumulus_{idx}', balls, .34, 2200, '#93a3c4', '#ffffff', 4)
    export('clouds.glb')


def build():
    nimbus()
    cumulus()


if __name__ == '__main__':
    build()
