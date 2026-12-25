import { DynamicDrawUsage, InstancedMesh, Matrix4, Vector3, type BufferGeometry, type Material } from 'three';

/** 各类实例的 LOD 切换距离与剔除距离（米，High 档）。未列出的只做视野剔除。 */
const RANGES: Record<string, readonly [lod: number, cull: number]> = {
  baluster_plaster: [16, 170], railpost_plaster: [Infinity, 420], shrub_leaf: [22, 260], palm_leaf: [48, Infinity],
  topiary_leaf: [30, 420], pot_plaster: [Infinity, 260], lamp_plaster: [Infinity, 260], lamp_glow: [Infinity, 420],
  towerband_plaster: [40, 700], towerrelief_plaster: [Infinity, 320], towerpost_plaster: [16, 130],
  cypress_leaf: [34, Infinity], fern_leaf: [Infinity, 190], tuft_leaf: [Infinity, 62], flower_leaf: [Infinity, 80], bush_leaf: [Infinity, 260],
  annexware_plaster: [9, 48], annexware_wood: [9, 48], annexware_porcelain: [9, 48], annexware_matte: [9, 48],
  pine_leaf: [70, 1100], oak_leaf: [75, 1100],
};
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
  readonly count: number;

  constructor(name: string, geometry: BufferGeometry, material: Material, matrices: Matrix4[], lowGeometry?: BufferGeometry) {
    this.count = matrices.length;
    [this.lod, this.cull] = RANGES[name] ?? [Infinity, Infinity];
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

  /** 重绘静态阴影的那一帧需要全部实例。 */
  showAll() {
    (this.near.instanceMatrix.array as Float32Array).set(this.source);
    this.commit(this.near, this.count);
    if (this.far) this.commit(this.far, 0);
  }

  update(eye: Vector3, forward: Vector3, halfAngle: number, reach: number) {
    const { source, spheres, near, far } = this;
    const nearArray = near.instanceMatrix.array as Float32Array;
    const farArray = far?.instanceMatrix.array as Float32Array | undefined;
    const lod = this.lod * reach, cull = this.cull * reach;
    const cos = Math.cos(Math.min(Math.PI, halfAngle + MARGIN));
    const sin = Math.sin(Math.min(Math.PI, halfAngle + MARGIN));
    let n = 0, f = 0;
    for (let i = 0; i < this.count; i++) {
      const k = i * 4, r = spheres[k + 3];
      const x = spheres[k] - eye.x, y = spheres[k + 1] - eye.y, z = spheres[k + 2] - eye.z;
      const d2 = x * x + y * y + z * z;
      if (d2 > cull * cull) continue;
      if (d2 > r * r) {
        // 球与视锥（圆锥近似）求交
        const along = x * forward.x + y * forward.y + z * forward.z;
        const side = Math.sqrt(Math.max(0, d2 - along * along));
        if (side * cos - along * sin > r) continue;
      }
      // 近远切换留 12% 回差，来回走动时不闪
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
