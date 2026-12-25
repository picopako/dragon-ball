"""建模公共库：几何累积器、材质表、程序化贴图、GLB 导出。

坐标约定：Blender 内 Z 朝上、单位为米；导出 glTF 后变为 Y 朝上，
即 Blender (x, y, z) -> three.js (x, z, -y)。模型“正面”朝 Blender 的 -Y。

命名约定（运行时 src/world/assets.ts 依赖它们）：
  COL_*     只用于碰撞的低模，不渲染
  LOD1_*    同名实例的远景低模
  ANCHOR_*  空物体，标记出生点、传送门、NPC 站位等
  共享同一 mesh 数据的物体会在运行时自动合并为 InstancedMesh
"""
import json
import math
import os
import random

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'public', 'models')
TAU = math.tau
PI = math.pi
# RAW=1 时不压缩，供 verify.py 回读检查
RAW = os.environ.get('RAW') == '1'
if RAW:
    OUT = os.path.join(ROOT, 'node_modules', '.models-raw')


def srgb(hex_color):
    """'#rrggbb' -> 线性 RGB。"""
    c = [int(hex_color[i:i + 2], 16) / 255 for i in (1, 3, 5)]
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


# 名称: (颜色, 粗糙度, 金属度, 额外选项)
PALETTE = {
    'wall': ('#fbf6ec', .82, 0, {}),
    'white': ('#fffaf0', .7, 0, {}),
    'tile': ('#ffffff', .55, 0, {'tex': 'tile'}),
    'terracotta': ('#b8795a', .7, 0, {}),
    'sand': ('#e3d3b4', .8, 0, {}),
    'trim': ('#d9bf86', .8, 0, {}),          # 铺装里的浅金线
    'blush': ('#e2c0a4', .8, 0, {}),
    'teal': ('#3f8ea6', .5, 0, {}),
    'foam': ('#d8effa', .4, 0, {}),
    'gold': ('#cc9c48', .32, .75, {}),
    'dome': ('#66b8cc', .42, .1, {}),        # 概念图 03 的青绿琉璃
    'grass': ('#6fae3c', 1, 0, {}),
    'stone': ('#ffffff', .9, 0, {'tex': 'stone'}),
    'glass': ('#40566e', .15, .1, {'double': True}),
    'dark': ('#3a2d28', .8, 0, {}),
    'wood': ('#8a5a34', .8, 0, {}),
    'red': ('#c23b2c', .75, 0, {}),
    'blue': ('#4272b4', .6, 0, {}),
    'leaf': ('#ffffff', .75, 0, {'double': True}),
    'soil': ('#6a4a32', 1, 0, {}),
    'lamp': ('#fff1c4', .5, 0, {'emit': 3.0}),
    'portal': ('#ffffff', .5, 0, {'emit': 4.0}),
    'water': ('#5cc4e8', .08, 0, {}),
    'paint': ('#ffffff', .85, 0, {}),       # 颜色全部来自顶点色
    'cloud': ('#ffffff', 1, 0, {}),
    'ground': ('#ffffff', 1, 0, {}),
    'crystal': ('#e4f3ff', .05, 0, {'alpha': .2}),
    'cloth': ('#ffffff', .9, 0, {'double': True}),
}


# 性能约定：纯色哑光材质全部并入 matte（颜色写进顶点色），运行时只剩 8 种场景材质：
# matte / tile / stone / gold / glow / leaf / crystal / cloud
TARGET = {k: 'matte' for k in ('wall', 'white', 'trim', 'blush', 'teal', 'foam', 'terracotta', 'sand', 'dome', 'glass', 'dark', 'wood', 'red', 'blue',
                               'soil', 'grass', 'water', 'paint', 'ground', 'cloth')}
TARGET.update(lamp='glow', portal='glow')
PALETTE['matte'] = ('#ffffff', .8, 0, {})
PALETTE['glow'] = ('#ffffff', .5, 0, {})
TINTED = ('matte', 'leaf', 'glow', 'cloud')      # 颜色来自顶点色，导出时必须带 COLOR_0


def reset():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    random.seed(7)


# ---------------------------------------------------------------- 贴图与材质
def _noise(n, cells, rng):
    """可平铺的双线性值噪声。"""
    g = rng.random((cells, cells))
    t = np.arange(n) * cells / n
    i = t.astype(int)
    f = t - i
    f = f * f * (3 - 2 * f)
    a, b = g[i % cells], g[(i + 1) % cells]
    row = a * (1 - f)[:, None] + b * f[:, None]
    return row[:, i % cells] * (1 - f) + row[:, (i + 1) % cells] * f


def make_texture(kind, n=512):
    rng = np.random.default_rng(11)
    fbm = sum(_noise(n, c, rng) * w for c, w in ((4, .4), (8, .3), (32, .2), (128, .1)))
    y, x = np.mgrid[0:n, 0:n] / n
    if kind == 'tile':          # 4x4 米一张，1 米方砖，奶白 / 米黄 / 浅粉随机混铺（概念图 04）
        tones = np.array([[.97, .945, .89], [.95, .90, .81], [.985, .965, .925], [.91, .82, .69], [.96, .92, .85], [.94, .85, .76]])
        pick = rng.choice(6, (4, 4), p=[.28, .2, .27, .09, .12, .04])
        base = tones[pick[(y * 4).astype(int), (x * 4).astype(int)]]
        qx, qy = (x * 4) % 1, (y * 4) % 1
        edge = np.minimum(np.minimum(qx, 1 - qx), np.minimum(qy, 1 - qy))
        col = base * (.93 + .13 * fbm[..., None])
        col = np.where((edge < .018)[..., None], np.array([.74, .67, .57]), col)
    else:                       # 大理石板：6 米一张，3 米见方，细灰纹
        warp = np.abs(((x + y * .6) * 2 + fbm * 2.6) % 1 - .5)
        vein = np.clip(1 - warp / .022, 0, 1) * np.clip(fbm * 2.4 - .8, 0, 1)
        qx, qy = (x * 2) % 1, (y * 2) % 1
        edge = np.minimum(np.minimum(qx, 1 - qx), np.minimum(qy, 1 - qy))
        col = np.array([.965, .95, .92]) * (.90 + .16 * fbm)[..., None]
        col = col * (1 - .16 * vein[..., None])
        col = np.where((edge < .0065)[..., None], col * .74, col)
    img = bpy.data.images.new(kind, n, n, alpha=False)
    px = np.ones((n, n, 4), dtype=np.float32)
    px[..., :3] = np.clip(col, 0, 1)
    img.pixels.foreach_set(px.ravel())
    img.pack()
    return img


def material(name):
    mat = bpy.data.materials.get(name)
    if mat:
        return mat
    color, rough, metal, opt = PALETTE[name]
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    p = nodes.get('Principled BSDF')
    p.inputs['Base Color'].default_value = (*srgb(color), 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    if 'tex' in opt:
        t = nodes.new('ShaderNodeTexImage')
        t.image = make_texture(opt['tex'])
        mat.node_tree.links.new(t.outputs['Color'], p.inputs['Base Color'])
    if 'emit' in opt:
        p.inputs['Emission Color'].default_value = (*srgb(color), 1)
        p.inputs['Emission Strength'].default_value = opt['emit']
    if 'alpha' in opt:
        p.inputs['Alpha'].default_value = opt['alpha']
        mat.surface_render_method = 'BLENDED'
    mat.use_backface_culling = not opt.get('double', False)
    return mat


# ---------------------------------------------------------------- 几何累积器
class Builder:
    """按材质累积几何，build() 时每种材质只产出一个网格（即一个 draw call）。"""

    def __init__(self, name):
        self.name = name
        self.parts = {}
        self.m = Matrix.Identity(4)

    def at(self, x=0, y=0, z=0, rot=0, scale=1):
        """设置后续几何的局部坐标系（绝对，不累积）。"""
        self.m = Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, 'Z') @ Matrix.Scale(scale, 4)
        return self

    def add(self, mat, verts, faces, color=None, local=None):
        p = self.parts.setdefault(mat, {'v': [], 'f': [], 'c': []})
        base = len(p['v'])
        m = self.m @ local if local else self.m
        for v in verts:
            v = Vector(v)
            c = color(v) if callable(color) else (srgb(color) if color else (1, 1, 1))
            p['c'].append((*c, 1))
            p['v'].append(m @ v)
        p['f'].extend(tuple(base + i for i in f) for f in faces)

    # ---- 基本体 ----
    def lathe(self, mat, profile, seg=64, a0=0.0, a1=TAU, color=None, local=None):
        """绕 Z 旋转剖面 [(r, z)...]。剖面方向：外侧自下而上、顶面由外向内时法线朝外。"""
        full = abs(a1 - a0 - TAU) < 1e-6
        cols = seg if full else seg + 1
        verts, idx = [], []
        for r, z in profile:
            if r < 1e-6:
                idx.append([len(verts)] * cols)
                verts.append((0, 0, z))
            else:
                idx.append(list(range(len(verts), len(verts) + cols)))
                for i in range(cols):
                    a = a0 + (a1 - a0) * i / seg
                    verts.append((r * math.cos(a), r * math.sin(a), z))
        faces = []
        for j in range(len(profile) - 1):
            for i in range(seg):
                k = (i + 1) % cols
                q = [idx[j][i], idx[j][k], idx[j + 1][k], idx[j + 1][i]]
                q = list(dict.fromkeys(q))
                if len(q) > 2:
                    faces.append(q)
        self.add(mat, verts, faces, color, local)

    def cyl(self, mat, r0, r1, z0, z1, seg=16, x=0, y=0, color=None):
        self.lathe(mat, [(0, z0), (r0, z0), (r1, z1), (0, z1)], seg, color=color,
                   local=Matrix.Translation((x, y, 0)))

    def ring(self, mat, r_in, r_out, z0, z1, seg=64, a0=0.0, a1=TAU):
        """矩形截面圆环 / 弧段；弧段带端面。"""
        self.lathe(mat, [(r_out, z0), (r_out, z1), (r_in, z1), (r_in, z0), (r_out, z0)], seg, a0, a1)
        if abs(a1 - a0 - TAU) > 1e-6:
            for a, flip in ((a0, False), (a1, True)):
                c, s = math.cos(a), math.sin(a)
                q = [(r * c, r * s, z) for r, z in ((r_in, z0), (r_out, z0), (r_out, z1), (r_in, z1))]
                self.add(mat, q[::-1] if flip else q, [(0, 1, 2, 3)])

    def box(self, mat, x, y, z, sx, sy, sz, rot=0.0, color=None):
        """中心在 (x, y)、底面在 z 的长方体。"""
        hx, hy = sx / 2, sy / 2
        v = [(-hx, -hy, 0), (hx, -hy, 0), (hx, hy, 0), (-hx, hy, 0),
             (-hx, -hy, sz), (hx, -hy, sz), (hx, hy, sz), (-hx, hy, sz)]
        f = [(3, 2, 1, 0), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
        self.add(mat, v, f, color, Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, 'Z'))

    def ball(self, mat, c, r, seg=16, rings=10, rot=None, color=None):
        """椭球；r 可为数或三元组，rot 为 Euler 角 (x, y, z)。"""
        r = (r, r, r) if isinstance(r, (int, float)) else r
        prof = [(max(0, math.cos(t)), math.sin(t))
                for t in (-PI / 2 + PI * j / rings for j in range(rings + 1))]
        prof[0], prof[-1] = (0, -1), (0, 1)
        m = Matrix.Translation(c)
        if rot:
            m = m @ Matrix.Rotation(rot[2], 4, 'Z') @ Matrix.Rotation(rot[1], 4, 'Y') @ Matrix.Rotation(rot[0], 4, 'X')
        self.lathe(mat, prof, seg, color=color, local=m @ Matrix.Diagonal((*r, 1)))

    def tube(self, mat, pts, radii, seg=8, color=None):
        """沿折线的变径圆管，两端封口。"""
        pts = [Vector(p) for p in pts]
        if isinstance(radii, (int, float)):
            radii = [radii] * len(pts)
        verts, faces = [], []
        ref = Vector((0, 0, 1)) if abs((pts[-1] - pts[0]).normalized().z) < .9 else Vector((1, 0, 0))
        for i, p in enumerate(pts):
            d = (pts[min(i + 1, len(pts) - 1)] - pts[max(i - 1, 0)]).normalized()
            u = d.cross(ref).normalized()
            w = d.cross(u)
            for k in range(seg):
                a = TAU * k / seg
                verts.append(p + (u * math.cos(a) + w * math.sin(a)) * max(radii[i], 1e-3))
        for i in range(len(pts) - 1):
            for k in range(seg):
                n = (k + 1) % seg
                faces.append((i * seg + k, i * seg + n, (i + 1) * seg + n, (i + 1) * seg + k))
        faces.append(tuple(range(seg))[::-1])
        faces.append(tuple((len(pts) - 1) * seg + k for k in range(seg)))
        self.add(mat, verts, faces, color)

    def dome(self, mat, r, z, height=None, seg=48, rings=14, bulge=0.0, inside=False):
        """半球（可压扁/鼓出）。inside=True 时法线朝内，用作室内天花。"""
        height = height or r
        prof = [(r * (math.cos(t) + bulge * math.sin(2 * t)), z + height * math.sin(t))
                for t in (PI / 2 * j / rings for j in range(rings + 1))]
        prof[-1] = (0, z + height)
        self.lathe(mat, prof[::-1] if inside else prof, seg)

    def wall(self, mat, fmap, u0, u1, z0, z1, openings=(), step=.5):
        """带拱形门窗洞的实体墙。

        fmap(u, k) -> (x, y)：u 为沿墙长度（米），k=0 外表面、k=1 内表面。
        openings: [(中心 u, 半宽, 洞底 z, 起拱 z)]，拱高等于半宽。
        """
        us = {u0, u1}
        n = max(1, round((u1 - u0) / step))
        us.update(u0 + (u1 - u0) * i / n for i in range(n + 1))
        for c, hw, _, _ in openings:
            us.update(c + hw * math.sin(PI / 2 * t / 6) for t in range(-6, 7))
        us = sorted(us)
        us = [u for i, u in enumerate(us) if i == 0 or u - us[i - 1] > 1e-4]

        def quad(a, b, c, d):
            self.add(mat, [a, b, c, d], [(0, 1, 2, 3)])

        def slab(ua, ub, lo_a, lo_b, hi):
            p = lambda u, k, z: (*fmap(u, k), z)
            quad(p(ua, 0, lo_a), p(ub, 0, lo_b), p(ub, 0, hi), p(ua, 0, hi))
            quad(p(ub, 1, lo_b), p(ua, 1, lo_a), p(ua, 1, hi), p(ub, 1, hi))
            quad(p(ua, 0, hi), p(ub, 0, hi), p(ub, 1, hi), p(ua, 1, hi))
            quad(p(ub, 0, lo_b), p(ua, 0, lo_a), p(ua, 1, lo_a), p(ub, 1, lo_b))

        def jamb(u, lo, hi, flip):
            q = [(*fmap(u, 0), lo), (*fmap(u, 1), lo), (*fmap(u, 1), hi), (*fmap(u, 0), hi)]
            quad(*(q[::-1] if flip else q))

        for ua, ub in zip(us, us[1:]):
            mid = (ua + ub) / 2
            hit = next((o for o in openings if abs(mid - o[0]) < o[1]), None)
            if not hit:
                slab(ua, ub, z0, z0, z1)
                continue
            c, hw, sill, spring = hit
            arch = lambda u: spring + math.sqrt(max(0, hw * hw - (u - c) ** 2))
            slab(ua, ub, arch(ua), arch(ub), z1)
            if sill > z0:
                slab(ua, ub, z0, z0, sill)
        for c, hw, sill, spring in openings:
            jamb(c - hw, sill, spring, False)
            jamb(c + hw, sill, spring, True)
        jamb(u0, z0, z1, True)
        jamb(u1, z0, z1, False)

    def round_wall(self, mat, r_out, r_in, z0, z1, openings=(), a0=-1.5 * PI, a1=.5 * PI, step=.6):
        """圆筒墙。openings 用角度给中心：[(角度, 半宽米, 洞底, 起拱)]；-90° 为正面。"""
        f = lambda u, k: ((r_in if k else r_out) * math.cos(u / r_out),
                          (r_in if k else r_out) * math.sin(u / r_out))
        self.wall(mat, f, a0 * r_out, a1 * r_out, z0, z1,
                  [(a * r_out, w, s, t) for a, w, s, t in openings], step)

    # ---- 输出 ----
    def build(self, smooth_angle=38, into=None, ao=0.0, name=None):
        """每种目标材质产出一个网格。

        into: 把除发光体外的所有部件并入同一材质（实例化原型用，保证一种物件一次绘制）。
        ao:   >0 时按此半径（米）烘焙环境光遮蔽到顶点色。
        """
        name = name or self.name
        groups = {}
        for mat, p in self.parts.items():
            target = 'COL' if mat == 'COL' else TARGET.get(mat, mat)
            if into and target not in ('glow', 'COL'):
                target = into
            # 先在同材质内焊接顶点，再合并；不同颜色的部件之间不焊接，避免串色
            bm = bmesh.new()
            layer = bm.verts.layers.float_color.new('Col')
            base = srgb(PALETTE[mat][0]) if mat != 'COL' and target in TINTED else (1, 1, 1)
            vs = []
            for v, c in zip(p['v'], p['c']):
                bv = bm.verts.new(v)
                bv[layer] = (c[0] * base[0], c[1] * base[1], c[2] * base[2], 1)
                vs.append(bv)
            for f in p['f']:
                try:
                    bm.faces.new([vs[i] for i in f])
                except ValueError:
                    pass
            bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-4)
            bmesh.ops.dissolve_degenerate(bm, edges=bm.edges, dist=1e-5)
            bm.verts.index_update()
            g = groups.setdefault(target, ([], [], []))
            off = len(g[0])
            g[0].extend(v.co.copy() for v in bm.verts)
            g[1].extend(tuple(off + v.index for v in f.verts) for f in bm.faces)
            g[2].extend(tuple(v[layer]) for v in bm.verts)
            bm.free()
        objs = []
        for target, (verts, faces, colors) in groups.items():
            label = f'COL_{name}' if target == 'COL' else f'{name}_{target}'
            mesh = bpy.data.meshes.new(label)
            mesh.from_pydata(verts, [], faces)
            mesh.shade_smooth()
            mesh.set_sharp_from_angle(angle=math.radians(smooth_angle))
            if target != 'COL':
                mesh.materials.append(material(target))
                tex = PALETTE[target][3].get('tex')
                if tex:
                    box_uv(mesh, 4.0 if tex == 'tile' else 6.0)
                if target in TINTED or (ao and target == 'stone'):
                    layer = mesh.color_attributes.new('Col', 'FLOAT_COLOR', 'POINT')
                    layer.data.foreach_set('color', np.array(colors, dtype=np.float32).ravel())
                    mesh.color_attributes.active_color = layer
                    mesh.color_attributes.render_color_index = 0   # 导出器只认“渲染用”颜色层
            obj = bpy.data.objects.new(label, mesh)
            bpy.context.scene.collection.objects.link(obj)
            objs.append(obj)
        if ao:
            occlude([o for o in objs if not o.name.startswith('COL_')], ao)
        return objs


def occlude(objs, reach, rays=20, floor=.55):
    """把环境光遮蔽烘进顶点色，省掉 SSAO 与额外贴图（做法来自 starflight 的广寒宫）。"""
    verts, faces = [], []
    for o in objs:
        n = len(verts)
        verts += [v.co.copy() for v in o.data.vertices]
        faces += [tuple(n + i for i in p.vertices) for p in o.data.polygons]
    tree = BVHTree.FromPolygons(verts, faces)
    k = np.arange(rays) + .5
    z = 1 - k / rays * .95
    a = k * 2.399963
    dirs = [Vector(d) for d in np.stack([np.sqrt(1 - z * z) * np.cos(a), np.sqrt(1 - z * z) * np.sin(a), z], 1)]
    for o in objs:
        layer = o.data.color_attributes.get('Col')
        if layer is None or o.data.materials[0].name == 'glow':
            continue
        for v, c in zip(o.data.vertices, layer.data):
            q = v.normal.to_track_quat('Z', 'Y').to_matrix()
            hit = 0.0
            for d in dirs:
                w = q @ d
                dist = tree.ray_cast(v.co + w * .015, w, reach)[3]
                if dist is not None:
                    hit += 1 - dist / reach
            k = floor + (1 - floor) * (1 - hit / rays) ** 1.15
            r, g, b, _ = c.color
            c.color = (r * k, g * k, b * k, 1)


def lod(objs, name, ratio):
    """减面得到远景版本，命名 LOD1_*，运行时按距离替换。"""
    out = []
    for o in objs:
        c = bpy.data.objects.new('tmp', o.data.copy())
        bpy.context.scene.collection.objects.link(c)
        m = c.modifiers.new('d', 'DECIMATE')
        m.ratio = ratio
        mesh = bpy.data.meshes.new_from_object(c.evaluated_get(bpy.context.evaluated_depsgraph_get()))
        bpy.data.objects.remove(c)
        mesh.name = f'LOD1_{name}'
        layer = mesh.color_attributes.get('Col')
        if layer:
            mesh.color_attributes.active_color = layer
            mesh.color_attributes.render_color_index = 0
        e = bpy.data.objects.new(mesh.name, mesh)
        bpy.context.scene.collection.objects.link(e)
        out.append(e)
    return out


def box_uv(mesh, size):
    """按面法线做盒式投影，贴图密度以米计。"""
    uv = mesh.uv_layers.new(name='UVMap').data
    for poly in mesh.polygons:
        n = poly.normal
        for li in poly.loop_indices:
            v = mesh.vertices[mesh.loops[li].vertex_index].co
            if abs(n.z) > .6:
                uv[li].uv = (v.x / size, v.y / size)
            else:           # 侧面沿水平切向展开，适配圆柱
                t = Vector((-n.y, n.x, 0)).normalized()
                a = math.atan2(poly.center.y, poly.center.x)
                r = math.hypot(poly.center.x, poly.center.y)
                uv[li].uv = ((v - poly.center).dot(t) / size + round(a * r / size * 64) / 64, v.z / size)


def link_copy(objs, x, y, z=0, rot=0.0, scale=1.0, tilt=0.0):
    """放置共享网格数据的副本（运行时自动实例化）。"""
    for o in objs:
        c = bpy.data.objects.new(o.name, o.data)
        c.matrix_world = (Matrix.Translation((x, y, z)) @ Matrix.Rotation(rot, 4, 'Z')
                          @ Matrix.Rotation(tilt, 4, 'X') @ Matrix.Scale(scale, 4))
        bpy.context.scene.collection.objects.link(c)


def drop(objs):
    """移除原型物体本身，只保留其副本。"""
    for o in objs:
        bpy.data.objects.remove(o)


def anchor(name, x, y, z, rot=0.0):
    e = bpy.data.objects.new(f'ANCHOR_{name}', None)
    e.location = (x, y, z)
    e.rotation_euler = (0, 0, rot)
    bpy.context.scene.collection.objects.link(e)
    return e


def check_colors(path):
    """确认顶点色真的写进了 GLB，否则草地与角色会变成纯白。"""
    with open(path, 'rb') as f:
        data = f.read()
    doc = json.loads(data[20:20 + int.from_bytes(data[12:16], 'little')])
    names = [m['name'] for m in doc.get('materials', [])]
    for mesh in doc['meshes']:
        for p in mesh['primitives']:
            if 'material' in p and names[p['material']] in TINTED:
                assert 'COLOR_0' in p['attributes'], f"{path}: {mesh['name']} 缺少顶点色"


def export(filename):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, filename)
    bpy.context.view_layer.update()
    bpy.ops.export_scene.gltf(
        filepath=path, export_format='GLB', export_yup=True, export_apply=False,
        export_animations=False, export_cameras=False, export_lights=False,
        export_vertex_color='ACTIVE', export_all_vertex_colors=False,
        export_image_format='WEBP', export_image_quality=88,
        export_meshopt_compression_enable=not RAW, export_meshopt_extension='EXT_meshopt_compression')
    check_colors(path)
    tris = 0
    for o in bpy.data.objects:
        if o.type == 'MESH' and not o.name.startswith('COL_'):
            o.data.calc_loop_triangles()
            tris += len(o.data.loop_triangles)
    print(f'[models] {filename}: {os.path.getsize(path) / 1024:.0f} KB, {tris} tris, '
          f'{len(bpy.data.objects)} objects', flush=True)


# ---------------------------------------------------------------- 共用建筑构件
def spire(b, z, r, h):
    """塔尖：珠串 + 尖锥。"""
    b.lathe('gold', [(r * 1.5, z), (r * 1.6, z + .3), (r * .7, z + .8), (r * .6, z + 1.3)], 16)
    b.ball('gold', (0, 0, z + 1.3 + r), r, 16, 10)
    b.lathe('gold', [(r * .45, z + 1.2 + r * 1.9), (0, z + h)], 12)


def belvedere(b, r, z, h, n, dome='dome', rise=.92, ribs=8, tip=1.0, seg=40, lucarnes=4, x=0, y=0):
    """拱窗鼓座 + 金檐 + 圆顶 + 塔尖。概念图里主殿、角塔、凉亭共用这一形制。"""
    keep = b.m.copy()
    b.m = b.m @ Matrix.Translation((x, y, 0))
    b.lathe('gold', [(r, z - .02), (r * 1.05, z), (r * 1.05, z + h * .07), (r, z + h * .09)], seg)
    w = min(PI * r / n * .64, h * .3)
    ops = [(-1.5 * PI + TAU * (i + .5) / n, w, z + h * .2, z + h * .82 - w) for i in range(n)]
    b.round_wall('wall', r, r * .86, z, z + h, ops, step=TAU * r / n / 2)
    b.lathe('glass', [(r * .8, z + .02), (r * .8, z + h)], seg)          # 鼓座内部的暗面
    b.lathe('wall', [(r, z + h * .9), (r * 1.09, z + h * .97), (r * 1.09, z + h * 1.04), (r, z + h * 1.06)], seg)
    b.lathe('gold', [(r * 1.09, z + h * .975), (r * 1.12, z + h * .985), (r * 1.12, z + h * 1.03), (r * 1.09, z + h * 1.04)], seg)
    base = z + h * 1.05
    b.dome(dome, r * 1.03, base, r * rise, seg, 10, .035)
    for i in range(ribs):
        a = TAU * (i + .5) / ribs
        pts = []
        for k in range(7):
            t = PI / 2 * k / 6
            rr = r * 1.04 * (math.cos(t) + .035 * math.sin(2 * t))
            pts.append((rr * math.cos(a), rr * math.sin(a), base + r * rise * 1.005 * math.sin(t)))
        b.tube('gold', pts, r * .014, 4)
    for i in range(lucarnes):                                            # 圆顶脚下的小老虎窗
        a = -PI / 2 + TAU * i / lucarnes
        c, s, k = math.cos(a), math.sin(a), r * .1
        b.ball('wall', (r * 1.0 * c, r * 1.0 * s, base + k * 1.2), (k * .9, k * 1.15, k * 1.9), 12, 8, (0, 0, a))
        b.ball('gold', (r * 1.045 * c, r * 1.045 * s, base + k * 1.2), (k * .6, k * .78, k * 1.35), 12, 8, (0, 0, a))
        b.ball('glass', (r * 1.075 * c, r * 1.075 * s, base + k * 1.15), (k * .42, k * .52, k * 1.0), 10, 6, (0, 0, a))
    spire(b, base + r * rise - .1 * tip, .42 * tip, 4.2 * tip)
    b.m = keep
