import { CylinderGeometry, Group, Matrix4, Mesh, MeshLambertMaterial, Ray, Scene, Sphere, Vector3, type Material, type WebGLRenderer } from 'three';
import type { Capsule } from 'three/addons/math/Capsule.js';
import type { Octree } from 'three/addons/math/Octree.js';
import { CLOUD_Y, DECK_Y, LOOKOUT_Y, VOID_ORIGIN } from '../core/config';
import { clamp } from '../core/math';
import type { Tier } from '../core/quality';
import { Actor } from './actor';
import { buildStage, duplicate, type Anchor, type Materials, type ModelName, type Stage } from './assets';
import { Clouds } from './clouds';
import { Impostors } from './impostors';
import type { Sky } from './sky';
import type { BakedLight } from './light';
import { lightSpill } from './spill';
import type { Casters } from './instances';
import type { CloudMaps } from './textures';

export type Region = 'ground' | 'tower' | 'lookout' | 'void';

/** 本帧视点。双眼共用一份，halfAngle 需覆盖两眼视野的对角线。 */
export interface View {
  position: Vector3;
  forward: Vector3;
  halfAngle: number;
}

/** 时间屋的主光从左前方斜照殿门，把立面和拱洞的层次拉开。 */
const VOID_SUN = new Vector3(-0.62, 0.62, 0.48).normalize();

/** 移动超过 1 米或转动超过约 6° 才重新筛选实例；裁剪锥的余量大于这个角度。 */
const MOVE = 1;
const TURN = Math.cos(0.1);

/** 组合所有场景、角色与碰撞体，并负责按区域裁剪可见内容。 */
export class World {
  readonly anchors: Record<string, Anchor>;
  readonly clouds: Clouds;
  readonly korin: Actor;
  readonly upa: Actor;
  readonly kami: Actor;
  region: Region = 'lookout';
  private readonly outdoors = new Group();
  private readonly stages: Record<'lookout' | 'tower' | 'sanctuary' | 'timechamber', Stage>;
  private readonly colliders: Octree[];
  private readonly interiors: Vector3[];
  private readonly ray = new Ray();
  private readonly down = new Vector3(0, -1, 0);
  private readonly seen: View = { position: new Vector3(), forward: new Vector3(), halfAngle: 0 };
  private seenReach = 0;
  /** 圣地远景树的贴片，所有树种合成一次绘制。 */
  private readonly cards: Impostors;
  private shadowDirty = true;

  constructor(private readonly scene: Scene, private readonly sky: Sky, models: Record<ModelName, Group>, private readonly materials: Materials, private readonly tier: Tier, maps: CloudMaps, renderer: WebGLRenderer, mirrored: boolean, private readonly light: BakedLight) {
    this.stages = {
      lookout: buildStage(models.lookout, new Vector3(0, LOOKOUT_Y, 0), materials),
      tower: buildStage(models.tower, new Vector3(), materials),
      sanctuary: buildStage(models.sanctuary, new Vector3(), materials),
      timechamber: buildStage(models.timechamber, VOID_ORIGIN, materials),
    };
    const { lookout, tower, sanctuary, timechamber } = this.stages;
    lookout.simplify(!tier.surface);
    this.anchors = Object.assign({}, ...Object.values(this.stages).map((s) => s.anchors));
    this.colliders = [lookout, tower, sanctuary, timechamber].map((s) => s.collider);
    this.clouds = new Clouds(maps, tier);
    const wooded = sanctuary.fields.filter((f) => f.wantsCards);
    this.cards = new Impostors(renderer, wooded.map(({ near }) => ({ name: near.name, geometry: near.geometry, material: near.material as Material })),
      wooded.reduce((n, f) => n + f.count, 0), tier.msaa && !tier.post);
    for (const f of wooded) f.useCards(this.cards, f.near.name);
    sanctuary.root.add(this.cards.mesh);
    sky.shoot(this.cards);
    for (const m of [models.korin, models.upa, models.kami]) materials.dress(m);

    const a = this.anchors;
    this.korin = new Actor(models.korin, 0.77).place(a.korin.position, a.korin.heading);
    this.upa = new Actor(models.upa, 1.5, 2).place(a.upa.position, a.upa.heading);
    this.kami = new Actor(models.kami, 2.2, 4).place(a.kami.position, a.kami.heading);

    this.outdoors.add(lookout.root, lookout.far!, tower.root, sanctuary.root, this.clouds.group, this.pole(),
      this.korin.root, this.upa.root, this.kami.root);
    scene.add(this.outdoors, timechamber.root);
    this.outdoors.add(lightSpill(a.portal));
    timechamber.root.add(lightSpill(a.void_portal));
    timechamber.root.visible = false;
    // 前景拱门正挡在主光来路上，投影会盖住半个画面（概念图 05 的地面是亮的）
    timechamber.root.traverse((o) => { if (o.name.startsWith('gateway')) o.castShadow = false; });
    if (mirrored) this.mirror(timechamber.root);
    this.interiors = [
      a.palace_hall.position.clone().setY(a.palace_hall.position.y + 5),
      a.chamber_lamp.position, a.annex_0.position, a.annex_1.position,
      new Vector3(0, DECK_Y + 4.6, 0),
    ];
  }

  /** 时间屋的抛光地面：把建筑沿地面镜像一份放在半透明大理石之下，省去反射 pass。 */
  private mirror(root: Group) {
    const flipped = new Group();
    for (const o of [...root.children] as Mesh[]) {
      if (o.name === 'spill') continue;
      if (o.name.endsWith('_stone')) {
        const m = duplicate(o.material as Material);
        Object.assign(m, { transparent: true, opacity: 0.86 });
        o.material = m;
        o.renderOrder = 120; // 天穹之后，叠在倒影之上
        o.castShadow = false;
        continue;
      }
      const copy = new Mesh(o.geometry, o.material);
      copy.applyMatrix4(new Matrix4().makeScale(1, -1, 1).multiply(o.matrixWorld));
      flipped.add(copy);
    }
    root.add(flipped);
    flipped.traverse((o) => { o.updateMatrix(); o.matrixAutoUpdate = false; });
    flipped.updateMatrixWorld(true);
    // 镜像物不受父级矩阵影响：根节点矩阵为单位阵
  }

  /** 如意棒：从卡林塔顶直通天神殿底座。 */
  private pole() {
    const from = this.anchors.pole_bottom.position.y, to = this.anchors.pole_top.position.y;
    const group = new Group();
    const red = new MeshLambertMaterial({ color: '#c8321f' });
    const gold = new MeshLambertMaterial({ color: '#e3a72f' });
    const rod = new Mesh(new CylinderGeometry(0.55, 0.55, to - from, 16), red);
    rod.position.y = (from + to) / 2;
    group.add(rod);
    for (const y of [from + 0.5, to - 0.5]) {
      const cap = new Mesh(new CylinderGeometry(0.75, 0.75, 1, 16), gold);
      cap.position.y = y;
      group.add(cap);
    }
    return group;
  }

  /** 自适应换级后按 tier 的新参数切换环境光、阴影、材质与低模。会触发着色器重编译，须在白闪遮住画面时调用。 */
  restyle() {
    this.sky.restyle(this.tier.shadow, this.tier.ibl);
    this.materials.restyle(this.scene);
    this.stages.lookout.simplify(!this.tier.surface);
    this.sky.shoot(this.cards);
    this.setRegion(this.region, true);
  }

  /** 阴影贴图占用的显存。 */
  get shadowBytes() {
    return this.tier.shadow ** 2 * 4;
  }

  /** 烘焙间接光占用的显存。 */
  get lightBytes() {
    return this.light.bytes;
  }

  setRegion(region: Region, force = false) {
    if (region === this.region && !force) return;
    this.region = region;
    this.shadowDirty = true;
    this.light.enter(region);
    const inVoid = region === 'void';
    this.outdoors.visible = !inVoid;
    this.stages.timechamber.root.visible = inVoid;
    if (inVoid) this.sky.focusShadow(VOID_ORIGIN, 34, VOID_SUN);
    else if (region === 'lookout') this.sky.focusShadow(new Vector3(0, LOOKOUT_Y + 4, 0), 68);
    else if (region === 'tower') this.sky.focusShadow(new Vector3(0, DECK_Y + 4, 0), 22);
    else this.sky.focusShadow(new Vector3(4, 4, 66), 58);
  }

  /** 户外按高度划分区域。 */
  private regionAt(y: number): Region {
    // 边界留 6 米回差，避免悬停时反复重绘阴影
    const top = CLOUD_Y + (this.region === 'lookout' ? -6 : 0), mid = 170 + (this.region === 'ground' ? 6 : 0);
    return y > top ? 'lookout' : y > mid ? 'tower' : 'ground';
  }

  /** 把球体推出所有碰撞体，返回是否发生碰撞。 */
  pushSphere(sphere: Sphere, velocity?: Vector3) {
    let hit = false;
    for (const c of this.colliders) {
      const r = c.sphereIntersect(sphere);
      if (!r) continue;
      hit = true;
      sphere.center.addScaledVector(r.normal, r.depth);
      if (velocity) velocity.addScaledVector(r.normal, -Math.min(0, r.normal.dot(velocity)));
    }
    return hit;
  }

  /** 把胶囊体推出碰撞体，返回最“朝上”的接触法线 y（无接触为 -1）。 */
  pushCapsule(capsule: Capsule, velocity: Vector3) {
    let floor = -1;
    for (const c of this.colliders) {
      const r = c.capsuleIntersect(capsule);
      if (!r) continue;
      floor = Math.max(floor, r.normal.y);
      capsule.translate(r.normal.clone().multiplyScalar(r.depth));
      velocity.addScaledVector(r.normal, -Math.min(0, r.normal.dot(velocity)));
    }
    return floor;
  }

  raycast(origin: Vector3, direction: Vector3, max: number) {
    this.ray.origin.copy(origin);
    this.ray.direction.copy(direction);
    let best: { distance: number; point: Vector3; normal: Vector3 } | null = null;
    for (const c of this.colliders) {
      const r = c.rayIntersect(this.ray);
      if (r && r.distance < (best?.distance ?? max)) {
        best = { distance: r.distance, point: r.position.clone(), normal: r.triangle.getNormal(new Vector3()) };
      }
    }
    return best;
  }

  /** 正下方可站立的落点。 */
  groundBelow(p: Vector3, max: number) {
    const hit = this.raycast(p, this.down, max);
    return hit && hit.normal.y > 0.6 ? hit.point : null;
  }

  update(dt: number, time: number, view: View, player: Vector3) {
    const camera = view.position;
    const inVoid = this.region === 'void';
    if (!inVoid) this.setRegion(this.regionAt(camera.y));
    const cloud = inVoid ? 0 : Clouds.density(camera.y);
    if (!inVoid) this.clouds.update(time, camera, this.region === 'lookout');

    // 云海把世界分成上下两半：在白雾最浓时切换，另一半不提交绘制
    const above = this.region === 'lookout';
    const { lookout, tower, sanctuary } = this.stages;
    lookout.root.visible = above;
    lookout.far!.visible = !above;
    tower.root.visible = sanctuary.root.visible = !above;

    for (const actor of [this.korin, this.upa, this.kami]) {
      const d = actor.root.position.distanceTo(player);
      actor.root.visible = !inVoid && d < 100 * this.tier.reach && above === (actor === this.kami);
      if (!actor.root.visible) continue;
      actor.detail(actor.root.position.distanceTo(camera));
      actor.waving = d < 60 && d > 3.2 ? 1 : 0;
      if (d < 60) actor.faceTo(player);
      actor.update(dt, time);
    }

    let near = Infinity;
    for (const p of this.interiors) near = Math.min(near, p.distanceTo(camera));
    const indoor = clamp((16 - near) / 5, 0, 1);
    this.sky.update(camera, inVoid, cloud, indoor);
    const deep = inVoid ? clamp((11 - this.anchors.void_exit.position.distanceTo(camera)) / 5, 0, 1) : indoor;
    this.light.gain = 1 + 0.8 * deep;
    this.cull(view);
    return cloud;
  }

  /** 重新筛选可见实例。阴影需要重绘的那一帧另外放出投影范围内的全部实例，下一帧恢复裁剪。 */
  private cull(view: View) {
    const { seen, tier } = this;
    const stages = Object.values(this.stages).filter((s) => s.root.visible);
    if (this.shadowDirty) {
      this.shadowDirty = false;
      this.select(stages, view, this.sky.casters);
      this.sky.redrawShadow();
      this.seenReach = 0;
      return;
    }
    if (seen.position.distanceToSquared(view.position) < MOVE * MOVE && seen.forward.dot(view.forward) > TURN
      && seen.halfAngle === view.halfAngle && this.seenReach === tier.reach) return;
    seen.position.copy(view.position);
    seen.forward.copy(view.forward);
    seen.halfAngle = view.halfAngle;
    this.seenReach = tier.reach;
    this.select(stages, view, null);
  }

  private select(stages: Stage[], { position, forward, halfAngle }: View, casters: Casters | null) {
    this.cards.begin();
    for (const s of stages) for (const f of s.fields) f.update(position, forward, halfAngle, this.tier.reach, casters);
    this.cards.commit();
  }
}
