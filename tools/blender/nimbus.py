"""筋斗云：多级非对称卷云团絮体素融合 → 连通域净化 → 减面，烘焙真实 BVH AO 与暖金顶点色渐变。"""
import math
import random

import bmesh
import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

from common import PI, TAU, export, material, reset, srgb


def _keep_largest_component(mesh):
    """移除体素重建/减面可能产生的孤立小碎块，保证尾尖绝无悬浮孤点。"""
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bm.verts.ensure_lookup_table()
    visited = set()
    components = []
    for v in bm.verts:
        if v.index in visited:
            continue
        stack = [v]
        comp = []
        visited.add(v.index)
        while stack:
            cur = stack.pop()
            comp.append(cur)
            for e in cur.link_edges:
                nxt = e.other_vert(cur)
                if nxt.index not in visited:
                    visited.add(nxt.index)
                    stack.append(nxt)
        components.append(comp)
    if len(components) > 1:
        components.sort(key=len, reverse=True)
        drop_verts = [v for comp in components[1:] for v in comp]
        bmesh.ops.delete(bm, geom=drop_verts, context='VERTS')
        bm.to_mesh(mesh)
    bm.free()
    mesh.update()


def _bake_cloud_colors(mesh, deep_hex, mid_hex, high_hex, reach=0.95, rays=28):
    """BVH 半球环境光遮蔽 + 高度/法线/尾尖提亮，烘出卷云折缝暖琥珀与顶缘奶白高光。"""
    verts = [v.co.copy() for v in mesh.vertices]
    faces = [tuple(p.vertices) for p in mesh.polygons]
    tree = BVHTree.FromPolygons(verts, faces)

    k = np.arange(rays) + 0.5
    z = 1.0 - k / rays * 0.94
    a = k * 2.399963
    dirs = [Vector(d) for d in np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)]

    deep, mid, high = srgb(deep_hex), srgb(mid_hex), srgb(high_hex)
    zs = [v.co.z for v in mesh.vertices]
    z0, z1 = min(zs), max(zs)
    span_z = max(z1 - z0, 1e-4)

    col = mesh.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
    mesh.update()

    for i, v in enumerate(mesh.vertices):
        q = v.normal.to_track_quat('Z', 'Y').to_matrix()
        hit = 0.0
        for d in dirs:
            w = q @ d
            dist = tree.ray_cast(v.co + w * 0.015, w, reach)[3]
            if dist is not None:
                hit += 1.0 - dist / reach
        ao = max(0.0, min(1.0, 1.0 - hit / rays))

        hz = max(0.0, min(1.0, (v.co.z - z0) / span_z))
        up = v.normal.z * 0.5 + 0.5
        # 强化折缝 AO 与底部暖琥珀深度，避免整体发白发平；尾尖适度提亮衔接光带
        tail_glow = max(0.0, min(1.0, (v.co.y - 1.65) / 1.95)) * 0.14
        lit = 0.50 * (ao ** 1.65) + 0.28 * hz + 0.22 * up + tail_glow
        lit = max(0.0, min(1.0, lit))

        # 三段浓郁筋斗云暖金曲线：折缝深琥珀橙 → 饱满筋斗云金黄 → 顶缘暖阳亮金
        if lit < 0.52:
            t = lit / 0.52
            t = t * t * (3.0 - 2.0 * t)
            c = tuple(a_ + (b_ - a_) * t for a_, b_ in zip(deep, mid))
        else:
            t = (lit - 0.52) / 0.48
            t = t * t * (3.0 - 2.0 * t)
            c = tuple(a_ + (b_ - a_) * t for a_, b_ in zip(mid, high))
        col.data[i].color = (*c, 1.0)

    mesh.color_attributes.active_color = col
    mesh.color_attributes.render_color_index = 0


def _make_halo(source_obj, name, tris, deep_hex, high_hex):
    """基于同一体素融合云体生成 ~2200 面低模膨胀外晕壳，保持零孤岛与平滑法线。"""
    dup = bpy.data.objects.new(name, source_obj.data.copy())
    bpy.context.scene.collection.objects.link(dup)

    s = dup.modifiers.new('smooth', 'SMOOTH')
    s.factor, s.iterations = 0.5, 5
    dg = bpy.context.evaluated_depsgraph_get()
    # source_obj 已由主体 decimate 三角化，polygons 数量即三角面数（不再 ×2）
    n = len(dup.evaluated_get(dg).data.polygons)
    d = dup.modifiers.new('decimate', 'DECIMATE')
    d.ratio = min(1.0, tris / max(n, 1))

    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(dup.evaluated_get(dg))
    dup.modifiers.clear()
    dup.data = mesh
    mesh.name = name

    _keep_largest_component(mesh)
    mesh.shade_smooth()
    mesh.update()

    # 沿平滑法线柔和外扩：主体云瓣外扩 ~11 cm，尾尖渐收至 ~5 cm，悟空脚底站立区收薄不糊靴子
    deep, high = srgb(deep_hex), srgb(high_hex)
    zs = [v.co.z for v in mesh.vertices]
    z0, z1 = min(zs), max(zs)
    span_z = max(z1 - z0, 1e-4)
    col = mesh.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')

    for i, v in enumerate(mesh.vertices):
        tail_t = max(0.0, min(1.0, (v.co.y - 1.35) / 2.25))
        r_xy = math.hypot(v.co.x, v.co.y + 0.05)
        foot_mask = 1.0
        if v.co.z > 0.02 and r_xy < 0.72:
            foot_mask = 0.18 + 0.82 * max(0.0, (r_xy - 0.30) / 0.42)
        inflate = (0.115 * (1.0 - 0.52 * tail_t)) * foot_mask
        v.co = v.co + v.normal * inflate

        hz = max(0.0, min(1.0, (v.co.z - z0) / span_z))
        t = 0.55 * hz + 0.45 * (v.normal.z * 0.5 + 0.5)
        t = max(0.0, min(1.0, t))
        col.data[i].color = (*(a_ + (b_ - a_) * t for a_, b_ in zip(deep, high)), 1.0)

    mesh.color_attributes.active_color = col
    mesh.color_attributes.render_color_index = 0
    mesh.update()
    mesh.materials.append(material('cloud'))
    return dup


def puff(name, balls, voxel, tris, deep, mid, high, smooth=3, halo_tris=1950):
    """balls: [(x, y, z, r, 垂直压缩)]。返回 (主体网格, 低模外晕壳)。"""
    bm = bmesh.new()
    bmesh.ops.create_icosphere(bm, subdivisions=3, radius=1)
    unit = [tuple(v.co) for v in bm.verts]
    tris3 = [[v.index for v in f.verts] for f in bm.faces]
    bm.free()

    me = bpy.data.meshes.new(name)
    me.from_pydata(
        [(x + r * a, y + r * b, z + r * k * c) for x, y, z, r, k in balls for a, b, c in unit],
        [],
        [[i * len(unit) + j for j in f] for i in range(len(balls)) for f in tris3],
    )
    o = bpy.data.objects.new(name, me)
    bpy.context.scene.collection.objects.link(o)

    r = o.modifiers.new('remesh', 'REMESH')
    r.mode, r.voxel_size = 'VOXEL', voxel
    s = o.modifiers.new('smooth', 'SMOOTH')
    s.factor, s.iterations = 0.42, smooth

    dg = bpy.context.evaluated_depsgraph_get()
    n = len(o.evaluated_get(dg).data.polygons) * 2
    d = o.modifiers.new('decimate', 'DECIMATE')
    d.ratio = min(1.0, tris / max(n, 1))

    dg = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(dg))
    o.modifiers.clear()
    o.data = mesh
    mesh.name = name

    _keep_largest_component(mesh)
    _bake_cloud_colors(mesh, deep, mid, high)
    mesh.shade_smooth()
    mesh.materials.append(material('cloud'))

    halo = _make_halo(o, f'{name}_halo', halo_tris, '#ffaa1e', '#fff0a6') if halo_tris else None
    return o, halo


def build():
    """筋斗云：非对称大中小卷云团絮 + 起伏厚实云腹 + 连续上扬收锋 S 尾。朝 -Y 前进。"""
    reset()
    rnd = random.Random(17)

    # 1. 中央站立核心枕（保证悟空脚底稳踏在 z≈0.14..0.22，不浮空也不深陷）
    balls = [
        (0.00, -0.05, -0.22, 0.88, 0.44),
        (-0.18, 0.45, -0.24, 0.74, 0.46),
        (0.16, -0.48, -0.22, 0.72, 0.45),
        (0.05, 0.05, -0.40, 0.76, 0.52),
    ]

    def cumulus_lobe(x, y, z, r, sub_count, k_main=0.86, curl_bias=0.22):
        """主云瓣 + 若干错落外翻小卷絮，营造概念图 01/02 的花椰菜状层叠卷云。"""
        balls.append((x, y, z, r, k_main))
        base_ang = math.atan2(y, x)
        for j in range(sub_count):
            # 外翻偏置：让小云絮沿着主瓣外缘和上缘错落鼓起，而非均匀包一圈
            da = (j / max(sub_count, 1) - 0.5) * 2.5 + rnd.uniform(-0.35, 0.35)
            ang = base_ang + da
            elev = rnd.uniform(-0.32, 0.78) + curl_bias
            elev = max(-0.55, min(0.92, elev))
            horiz = math.sqrt(max(0.05, 1.0 - elev * elev))
            q = r * rnd.uniform(0.36, 0.60)
            dist = r * rnd.uniform(0.58, 0.80)
            balls.append((
                x + dist * horiz * math.cos(ang),
                y + dist * horiz * math.sin(ang),
                z + dist * 0.64 * elev,
                q,
                rnd.uniform(0.80, 0.98),
            ))

    # 2. 外圈 12 组非对称主卷云瓣（大小错落、外缘带多层卷絮，消除等角圆环与大光球感）
    hero_lobes = [
        # (x, y, z, r, sub_count, k_main) — 朝 -Y 前进
        (-0.56, -1.14, -0.06, 0.52, 6, 0.88),  # 左前大卷云头
        (0.14,  -1.24, -0.15, 0.42, 5, 0.84),  # 正前略低错落云额
        (0.72,  -0.96, -0.03, 0.50, 6, 0.90),  # 右前饱满外翻云瓣
        (1.20,  -0.32, -0.13, 0.52, 6, 0.86),  # 右侧前大团絮
        (1.08,   0.44, -0.05, 0.55, 6, 0.90),  # 右侧后高翘云瓣
        (0.66,   1.04, -0.16, 0.45, 5, 0.84),  # 右后肩衔接尾根
        (-0.56,  1.10, -0.10, 0.48, 5, 0.88),  # 左后肩大团絮
        (-1.12,  0.52, -0.18, 0.50, 6, 0.84),  # 左侧后外扩团絮
        (-1.24, -0.22, -0.07, 0.56, 6, 0.92),  # 左侧主大卷云瓣（左右故意不等大）
        (-0.88, -0.78, -0.22, 0.38, 4, 0.82),  # 左前下层补絮
        (0.84,   0.08,  0.04, 0.35, 4, 0.82),  # 右中上层小翘云
        (-0.82,  0.14,  0.03, 0.32, 4, 0.80),  # 左中上层小卷云
    ]
    for x, y, z, r, n, k in hero_lobes:
        cumulus_lobe(x, y, z, r, n, k)

    # 3. 立体起伏云腹（错落深浅的底部卷云肚，彻底告别侧面一条直底线）
    belly_lobes = [
        (-0.52, -0.68, -0.46, 0.46, 0.88),
        (0.38,  -0.72, -0.56, 0.48, 0.92),  # 前腹深垂圆云肚
        (-0.82,  0.02, -0.52, 0.44, 0.86),
        (0.06,  -0.06, -0.62, 0.52, 0.84),  # 中央最低饱满主云腹
        (0.76,   0.18, -0.48, 0.42, 0.86),
        (-0.34,  0.66, -0.56, 0.48, 0.90),  # 后腹深垂云瓣
        (0.36,   0.78, -0.42, 0.40, 0.84),
        (-0.12,  1.20, -0.36, 0.38, 0.84),
    ]
    for x, y, z, r, k in belly_lobes:
        balls.append((x, y, z, r, k))
        # 每块云腹配 2 个小下缘团絮，刻画概念图底部的波浪状折缝
        for _ in range(2):
            a = rnd.uniform(0, TAU)
            balls.append((
                x + r * 0.60 * math.cos(a),
                y + r * 0.60 * math.sin(a),
                z - r * rnd.uniform(0.10, 0.28),
                r * rnd.uniform(0.40, 0.54),
                0.88,
            ))

    # 4. 纤细灵动 S 形上扬收锋长尾（高密度重叠球链，零断尾、零牛角粗钝感）
    tail_steps = 48
    for i in range(tail_steps):
        t = i / (tail_steps - 1)
        y = 0.92 + 2.72 * t
        x = 0.32 * math.sin(t * 3.55 - 0.35) * (0.18 + 0.82 * t)
        # 先略微沉弧再优雅上翘收锋，呼应概念图 01/02 的书法撇尾动势
        z = -0.22 - 0.10 * math.sin(t * PI) + 0.54 * (t ** 1.75)
        # 更快收细成灵动云尾尖，尾端半径 0.068 > 2.1 * voxel_size(0.032) 保证连通不截断
        rad = 0.44 * ((1.0 - t) ** 1.05) + 0.068
        balls.append((x, y, z, rad, 0.82 - 0.14 * t))

        # 尾根至中段两侧点缀错落小卷云瓣（深度嵌入主干 >58%），打破光滑圆锥感
        if i in (2, 5, 8, 12, 16, 20, 25, 30):
            side = 1.0 if (i % 2 == 0) else -1.0
            sr = rad * rnd.uniform(0.62, 0.84)
            balls.append((
                x + side * rad * 0.56,
                y - rad * 0.12,
                z + rad * rnd.uniform(-0.22, 0.38),
                sr,
                0.88,
            ))

    puff('nimbus', balls, voxel=0.032, tris=15200, deep='#b84e04', mid='#ffab14', high='#ffe25a', smooth=2)
    export('nimbus.glb')


if __name__ == '__main__':
    build()

