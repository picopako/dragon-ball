import { Box3, DynamicDrawUsage, InstancedMesh, Matrix4, Vector3, type BufferGeometry, type Material } from 'three';
import { quantizeAttributes, type FrustumSet } from '../core/cull';
import type { Impostors } from './impostors';

/**
 * 各类实例的 LOD 切换距离、剔除距离与换成贴片的距离（米，High 档）。未列出的只做视野剔除。
 * 三个距离都乘以当前档位的 reach：降档后树更早换成贴片，但不会消失。
 */
export const RANGES: Record<string, readonly [lod: number, cull: number, card?: number]> = {
  baluster_plaster: [16, 170], railpost_plaster: [Infinity, 420], shrub_leaf: [18, 260], palm_leaf: [30, Infinity],
  topiary_leaf: [30, 420], pot_plaster: [Infinity, 260], lamp_plaster: [Infinity, 260], lamp_glow: [Infinity, 420],
  towerband_plaster: [40, 700], towerrelief_plaster: [Infinity, 320], towerpost_plaster: [16, 130],
  cypress_leaf: [34, Infinity], fern_leaf: [Infinity, 190], tuft_leaf: [Infinity, 62], flower_leaf: [Infinity, 80],
  annexware_plaster: [9, 48], annexware_wood: [9, 48], annexware_porcelain: [9, 48], annexware_matte: [9, 48],
  sedge_leaf: [Infinity, 60], reed_leaf: [Infinity, 75], dandelion_leaf: [Infinity, 32], thicket_leaf: [Infinity, 260], bush_leaf: [32, 300],
  oak_leaf: [60, Infinity, 140], elm_leaf: [60, Infinity, 140], poplar_leaf: [60, Infinity, 140], pine_leaf: [55, Infinity],
  grove_leaf: [Infinity, Infinity, 110],
};

/** 平行光阴影的覆盖范围：以 center 为轴心、沿 direction 的圆柱。 */
export interface Casters {
  center: Vector3;
  direction: Vector3;
  radius: number;
}

function casts({ center, direction, radius }: Casters, spheres: Float32Array, k: number) {
  const x = spheres[k] - center.x, y = spheres[k + 1] - center.y, z = spheres[k + 2] - center.z;
  const along = x * direction.x + y * direction.y + z * direction.z;
  const reach = radius * Math.SQRT2 + spheres[k + 3];
  return x * x + y * y + z * z - along * along < reach * reach;
}

const BLOCK = 8;
/** 匹配 World.cull 的 1 m / 0.1 rad 回差窗口，留足安全余量以免窗口内边缘个体闪烁，同时省去每帧重复上传实例矩阵。 */
const PAD_POS = 1.25;
const PAD_SIN = 0.13;
const _tmpBox = new Box3();

/**
 * 一种带 LOD 或远景贴片切换的实例化物件：
 *  - 构建时按三维空间格重排个体并预计算紧致世界 AABB 与 8 个体空间块；
 *  - 仅在相机跨过 MOVE/TURN 回差阈值时走带余量的六平面视锥两级筛选，避免每帧重复上传动态实例缓冲。
 */
export class InstanceField {
  readonly near: InstancedMesh;
  readonly far: InstancedMesh | null;
  private readonly source: Float32Array;
  private readonly spheres: Float32Array;
  private readonly boxes: Float32Array;
  private readonly isFar: Uint8Array;
  private readonly blockCount: number;
  private readonly blockSpheres: Float32Array;
  private readonly blockBoxes: Float32Array;
  private readonly lod: number;
  private readonly cull: number;
  private readonly card: number;
  private cards: Impostors | null = null;
  private row = 0;
  readonly count: number;

  constructor(name: string, geometry: BufferGeometry, material: Material, matrices: Matrix4[], lowGeometry?: BufferGeometry) {
    this.count = matrices.length;
    [this.lod, this.cull, this.card = Infinity] = RANGES[name] ?? [Infinity, Infinity];

    quantizeAttributes(geometry);
    if (lowGeometry) quantizeAttributes(lowGeometry);
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    const localBox = geometry.boundingBox!;

    const c = new Vector3();
    const order = matrices.map((m) => {
      c.copy(geometry.boundingSphere!.center).applyMatrix4(m);
      const r = geometry.boundingSphere!.radius * m.getMaxScaleOnAxis();
      _tmpBox.copy(localBox).applyMatrix4(m);
      const gx = (Math.floor(c.x * 0.125) + 1024) & 2047;
      const gy = (Math.floor(c.y * 0.125) + 1024) & 2047;
      const gz = (Math.floor(c.z * 0.125) + 1024) & 2047;
      return {
        m, x: c.x, y: c.y, z: c.z, r,
        minX: _tmpBox.min.x, minY: _tmpBox.min.y, minZ: _tmpBox.min.z,
        maxX: _tmpBox.max.x, maxY: _tmpBox.max.y, maxZ: _tmpBox.max.z,
        key: (gx * 2048 + gy) * 2048 + gz,
      };
    }).sort((a, b) => a.key - b.key);

    this.source = new Float32Array(this.count * 16);
    this.spheres = new Float32Array(this.count * 4);
    this.boxes = new Float32Array(this.count * 6);
    this.isFar = new Uint8Array(this.count);

    order.forEach((item, i) => {
      item.m.toArray(this.source, i * 16);
      this.spheres[i * 4] = item.x;
      this.spheres[i * 4 + 1] = item.y;
      this.spheres[i * 4 + 2] = item.z;
      this.spheres[i * 4 + 3] = item.r;
      const bo = i * 6;
      this.boxes[bo] = item.minX; this.boxes[bo + 1] = item.minY; this.boxes[bo + 2] = item.minZ;
      this.boxes[bo + 3] = item.maxX; this.boxes[bo + 4] = item.maxY; this.boxes[bo + 5] = item.maxZ;
    });

    this.blockCount = Math.ceil(this.count / BLOCK);
    this.blockSpheres = new Float32Array(this.blockCount * 4);
    this.blockBoxes = new Float32Array(this.blockCount * 6);

    for (let b = 0; b < this.blockCount; b++) {
      const start = b * BLOCK, end = Math.min(this.count, start + BLOCK);
      let minX = Infinity, minY = Infinity, minZ = Infinity;
      let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
      for (let i = start; i < end; i++) {
        const bo = i * 6;
        if (this.boxes[bo] < minX) minX = this.boxes[bo];
        if (this.boxes[bo + 1] < minY) minY = this.boxes[bo + 1];
        if (this.boxes[bo + 2] < minZ) minZ = this.boxes[bo + 2];
        if (this.boxes[bo + 3] > maxX) maxX = this.boxes[bo + 3];
        if (this.boxes[bo + 4] > maxY) maxY = this.boxes[bo + 4];
        if (this.boxes[bo + 5] > maxZ) maxZ = this.boxes[bo + 5];
      }
      const cx = (minX + maxX) * 0.5, cy = (minY + maxY) * 0.5, cz = (minZ + maxZ) * 0.5;
      let br = 0;
      for (let i = start; i < end; i++) {
        const k = i * 4;
        const d = Math.hypot(this.spheres[k] - cx, this.spheres[k + 1] - cy, this.spheres[k + 2] - cz) + this.spheres[k + 3];
        if (d > br) br = d;
      }
      this.blockSpheres[b * 4] = cx;
      this.blockSpheres[b * 4 + 1] = cy;
      this.blockSpheres[b * 4 + 2] = cz;
      this.blockSpheres[b * 4 + 3] = br;
      this.blockBoxes[b * 6] = minX; this.blockBoxes[b * 6 + 1] = minY; this.blockBoxes[b * 6 + 2] = minZ;
      this.blockBoxes[b * 6 + 3] = maxX; this.blockBoxes[b * 6 + 4] = maxY; this.blockBoxes[b * 6 + 5] = maxZ;
    }

    const make = (g: BufferGeometry) => {
      const mesh = new InstancedMesh(g, material, this.count);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = name;
      return mesh;
    };
    this.near = make(geometry);
    this.far = lowGeometry && this.lod < Infinity ? make(lowGeometry) : null;
    if (!this.far) this.lod = Infinity;
    this.showAll();
  }

  /** 会换成贴片的树种交出近景网格供拍摄。 */
  get wantsCards() {
    return this.card < Infinity;
  }

  useCards(cards: Impostors, name: string) {
    this.cards = cards;
    this.row = cards.row(name);
  }

  private showAll() {
    (this.near.instanceMatrix.array as Float32Array).set(this.source);
    this.commit(this.near, this.count);
    if (this.far) this.commit(this.far, 0);
  }

  /** @param casters 本帧要重绘静态阴影时给出投影范围：范围内的个体一律画近景网格，不做剔除。 */
  update(frustum: FrustumSet, reach: number, casters: Casters | null = null) {
    const { source, spheres, boxes, near, far, blockSpheres, blockBoxes } = this;
    const nearArray = near.instanceMatrix.array as Float32Array;
    const farArray = far?.instanceMatrix.array as Float32Array | undefined;
    const lod = this.lod * reach, cull = this.cull * reach, card = this.cards ? this.card * reach : Infinity;
    const cull2 = (cull + PAD_POS) * (cull + PAD_POS);
    const { cards } = this;
    const ex = frustum.cx, ey = frustum.cy, ez = frustum.cz;

    let n = 0, f = 0;
    for (let b = 0; b < this.blockCount; b++) {
      const bo = b * 4;
      const bx = blockSpheres[bo], by = blockSpheres[bo + 1], bz = blockSpheres[bo + 2], br = blockSpheres[bo + 3];
      const dx = bx - ex, dy = by - ey, dz = bz - ez;
      const bd2 = dx * dx + dy * dy + dz * dz;

      if (!casters) {
        if (cull < 1e8 && bd2 > (cull + br + PAD_POS) * (cull + br + PAD_POS)) continue;
        const bPad = PAD_POS + Math.sqrt(bd2) * PAD_SIN;
        if (!frustum.intersectsSphere(bx, by, bz, br + bPad)) continue;
        const xo = b * 6;
        if (!frustum.intersectsBox(blockBoxes[xo], blockBoxes[xo + 1], blockBoxes[xo + 2], blockBoxes[xo + 3], blockBoxes[xo + 4], blockBoxes[xo + 5], bPad)) continue;
      }

      const start = b * BLOCK, end = Math.min(this.count, start + BLOCK);
      for (let i = start; i < end; i++) {
        const k = i * 4, r = spheres[k + 3];
        const sx = spheres[k], sy = spheres[k + 1], sz = spheres[k + 2];
        if (casters && casts(casters, spheres, k)) {
          nearArray.set(source.subarray(i * 16, i * 16 + 16), n * 16);
          n++;
          continue;
        }
        const idx = sx - ex, idy = sy - ey, idz = sz - ez;
        const d2 = idx * idx + idy * idy + idz * idz;
        if (d2 > cull2) continue;
        const iPad = PAD_POS + Math.sqrt(d2) * PAD_SIN;
        if (!frustum.intersectsSphere(sx, sy, sz, r + iPad)) continue;
        const xo = i * 6;
        if (!frustum.intersectsBox(boxes[xo], boxes[xo + 1], boxes[xo + 2], boxes[xo + 3], boxes[xo + 4], boxes[xo + 5], iPad)) continue;

        if (cards) {
          const edge = card * (this.isFar[i] === 2 ? 0.94 : 1.06);
          if (d2 > edge * edge) {
            this.isFar[i] = 2;
            cards.push(sx, sy, sz, r, this.row);
            continue;
          }
        }
        const limit = lod * (this.isFar[i] ? 0.94 : 1.06);
        const toFar = d2 > limit * limit;
        this.isFar[i] = +toFar;
        const out = toFar && farArray ? farArray : nearArray;
        const at = (toFar && farArray ? f++ : n++) * 16;
        out.set(source.subarray(i * 16, i * 16 + 16), at);
      }
    }

    this.commit(near, n);
    if (far) this.commit(far, f);
  }

  private commit(mesh: InstancedMesh, count: number) {
    mesh.count = count;
    mesh.visible = count > 0;
    if (!count) return;
    mesh.instanceMatrix.clearUpdateRanges();
    mesh.instanceMatrix.addUpdateRange(0, count * 16);
    mesh.instanceMatrix.needsUpdate = true;
  }
}
