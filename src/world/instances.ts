import type { Impostors } from './impostors';
import { DynamicDrawUsage, InstancedMesh, Matrix4, Vector3, type BufferGeometry, type Material } from 'three';

/**
 * 各类实例的 LOD 切换距离、剔除距离与换成贴片的距离（米，High 档）。未列出的只做视野剔除。
 * 三个距离都乘以当前档位的 reach：降档后树更早换成贴片，但不会消失。
 */
const RANGES: Record<string, readonly [lod: number, cull: number, card?: number]> = {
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

/** 裁剪锥比镜片宽一圈，快速转头时边缘不缺画（做法来自 taohuayuan-pico/stereo.mjs）。 */
const MARGIN = 0.3;

/**
 * 一种实例化物件：按距离分到近景 / 远景两个网格，并剔除视野外的个体。
 * 双眼共用一份结果，只在镜头移动或转动够多时重算。
 */
export class InstanceField {
  readonly near: InstancedMesh;
  readonly far: InstancedMesh | null;
  private readonly source: Float32Array;
  private readonly spheres: Float32Array;
  private readonly isFar: Uint8Array;
  private readonly lod: number;
  private readonly cull: number;
  private readonly card: number;
  private cards: Impostors | null = null;
  private row = 0;
  readonly count: number;

  constructor(name: string, geometry: BufferGeometry, material: Material, matrices: Matrix4[], lowGeometry?: BufferGeometry) {
    this.count = matrices.length;
    [this.lod, this.cull, this.card = Infinity] = RANGES[name] ?? [Infinity, Infinity];
    this.source = new Float32Array(this.count * 16);
    this.spheres = new Float32Array(this.count * 4);
    this.isFar = new Uint8Array(this.count);
    geometry.computeBoundingSphere();
    const c = new Vector3();
    matrices.forEach((m, i) => {
      m.toArray(this.source, i * 16);
      c.copy(geometry.boundingSphere!.center).applyMatrix4(m).toArray(this.spheres, i * 4);
      this.spheres[i * 4 + 3] = geometry.boundingSphere!.radius * m.getMaxScaleOnAxis();
    });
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
  update(eye: Vector3, forward: Vector3, halfAngle: number, reach: number, casters: Casters | null = null) {
    const { source, spheres, near, far } = this;
    const nearArray = near.instanceMatrix.array as Float32Array;
    const farArray = far?.instanceMatrix.array as Float32Array | undefined;
    const lod = this.lod * reach, cull = this.cull * reach, card = this.cards ? this.card * reach : Infinity;
    const { cards } = this;
    const cos = Math.cos(Math.min(Math.PI, halfAngle + MARGIN));
    const sin = Math.sin(Math.min(Math.PI, halfAngle + MARGIN));
    let n = 0, f = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * 4, r = spheres[k + 3];
      const x = spheres[k] - eye.x, y = spheres[k + 1] - eye.y, z = spheres[k + 2] - eye.z;
      const d2 = x * x + y * y + z * z;
      if (casters && casts(casters, spheres, k)) {
        for (let j = 0; j < 16; j++) nearArray[n * 16 + j] = source[i * 16 + j];
        n++;
        continue;
      }
      if (d2 > cull * cull) continue;
      if (d2 > r * r) {
        // 球与视锥（圆锥近似）求交
        const along = x * forward.x + y * forward.y + z * forward.z;
        const side = Math.sqrt(Math.max(0, d2 - along * along));
        if (side * cos - along * sin > r) continue;
      }
      // 各级切换留 12% 回差，来回走动时不闪
      if (cards) {
        const edge = card * (this.isFar[i] === 2 ? 0.94 : 1.06);
        if (d2 > edge * edge) {
          this.isFar[i] = 2;
          cards.push(spheres[k], spheres[k + 1], spheres[k + 2], r, this.row);
          continue;
        }
      }
      const limit = lod * (this.isFar[i] ? 0.94 : 1.06);
      const toFar = d2 > limit * limit;
      this.isFar[i] = +toFar;
      const out = toFar && farArray ? farArray : nearArray;
      const at = (toFar && farArray ? f++ : n++) * 16, from = i * 16;
      for (let j = 0; j < 16; j++) out[at + j] = source[from + j];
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
