"""筋斗云：多球体素融合 → 平滑 → 减面，顶点色烘焙明暗渐变。"""
import math
import random

import bmesh
import bpy

from common import TAU, export, material, reset, srgb


def puff(name, balls, voxel, tris, low, high, smooth=6):
    """balls: [(x, y, z, r, 垂直压缩)]。low/high 为底部与顶部颜色。"""
    # 球很多时逐个往 bmesh 里加会越来越慢，这里复用一个模板球一次建成
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
    unit, tris3 = [tuple(v.co) for v in bm.verts], [[v.index for v in f.verts] for f in bm.faces]
    bm.free()
    me = bpy.data.meshes.new(name)
    me.from_pydata([(x + r * a, y + r * b, z + r * k * c) for x, y, z, r, k in balls for a, b, c in unit], [],
                   [[i * len(unit) + j for j in f] for i in range(len(balls)) for f in tris3])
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


def build():
    """筋斗云：扁平中段可站立，边缘团絮，尾部渐细上翘。朝 -Y 前进。"""
    reset()
    rnd = random.Random(2)
    balls = [(0, 0, -.2, .95, .42), (0, .55, -.2, .8, .45), (0, -.5, -.2, .75, .45)]

    def lump(x, y, z, r, n):
        """一个团子外面再长一圈小团子，形成概念图里花椰菜状的边缘。"""
        balls.append((x, y, z, r, .88))
        for _ in range(n):
            a, t = rnd.uniform(0, TAU), rnd.uniform(-.5, 1.0)
            c = math.sqrt(1 - t * t)
            q = r * rnd.uniform(.38, .58)
            balls.append((x + r * .8 * c * math.cos(a), y + r * .8 * c * math.sin(a), z + r * .62 * t, q, .92))
    for i in range(13):
        a = TAU * i / 13
        lump(1.02 * math.cos(a), 1.3 * math.sin(a), rnd.uniform(-.24, -.1), rnd.uniform(.36, .52), 7)
    for i in range(8):
        a = TAU * i / 8 + .3
        lump(.62 * math.cos(a), .9 * math.sin(a), -.44, rnd.uniform(.3, .42), 4)
    for k in range(11):         # 尾迹：越来越细、向上卷起
        t = k / 10
        lump(.3 * math.sin(k * .8), 1.6 + 2.3 * t, -.2 + .55 * t * t, .42 * (1 - t) ** .85 + .06, 4 if k < 8 else 1)
    puff('nimbus', balls, .045, 11000, '#e8a030', '#ffeb94', 2)
    export('nimbus.glb')


if __name__ == '__main__':
    build()
