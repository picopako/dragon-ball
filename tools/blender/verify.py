"""模型自检：从多个观察点向 GLB 发射射线，统计首个命中面是否为背面。

背面在运行时会被剔除（看起来像破洞），因此这里能在不出图的情况下发现翻面/缺口。
先用 RAW=1 生成未压缩版本：RAW=1 npm run models
用法: RAW=1 python verify.py lookout.glb "x,y,z;x,y,z"   （Blender 坐标）
"""
import collections
import math
import os
import sys

import bpy
from mathutils import Vector
from mathutils.bvhtree import BVHTree

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from common import OUT  # noqa: E402


def check(filename, eyes, rays=6000):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=os.path.join(OUT, filename))
    bpy.context.view_layer.update()
    verts, tris, mats = [], [], []
    for o in bpy.data.objects:
        if o.type != 'MESH' or o.name.startswith(('COL_', 'LOD1_')) or not o.data.materials:
            continue
        m = o.data.materials[0]
        base = len(verts)
        verts += [o.matrix_world @ v.co for v in o.data.vertices]
        o.data.calc_loop_triangles()
        for t in o.data.loop_triangles:
            tris.append(tuple(base + i for i in t.vertices))
            mats.append((m.name.split('.')[0], m.use_backface_culling))
    tree = BVHTree.FromPolygons(verts, tris)
    bad, total = collections.Counter(), 0
    where = {}
    for e in eyes:
        for i in range(rays):
            z = 1 - 2 * (i + .5) / rays
            a = i * 2.399963
            s = math.sqrt(1 - z * z)
            d = Vector((s * math.cos(a), s * math.sin(a), z))
            p, n, idx, _ = tree.ray_cast(Vector(e), d)
            if p is None:
                continue
            total += 1
            if mats[idx][1] and n.dot(d) > .02:
                bad[mats[idx][0]] += 1
                where.setdefault((mats[idx][0], e), tuple(round(v, 1) for v in p))
    pct = 100 * sum(bad.values()) / max(1, total)
    print(f'[verify] {filename}: {len(tris)} tris, backface {pct:.2f}% {dict(bad)}')
    for k, v in list(where.items())[:12]:
        print('   ', k, '->', v)
    return pct


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else sys.argv[1:]
    check(args[0], [tuple(float(v) for v in p.split(',')) for p in args[1].split(';')])
