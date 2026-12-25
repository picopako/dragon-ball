import {
  FrontSide, Group, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Object3D,
  Quaternion, Vector3, type BufferGeometry, type Texture,
} from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Octree } from 'three/addons/math/Octree.js';
import { InstanceField } from './instances';

const FILES = [
  'lookout', 'tower', 'sanctuary', 'timechamber', 'nimbus', 'clouds', 'korin', 'goku', 'upa', 'kami',
] as const;
export type ModelName = (typeof FILES)[number];

export interface Anchor {
  position: Vector3;
  /** 与 Blender 中绕 Z 的朝向一致；0 表示面向 +Z。 */
  heading: number;
}

/** 一个放置到世界中的静态场景：可见网格、实例集合、碰撞八叉树与锚点。 */
export interface Stage {
  root: Group;
  /** 整座建筑的远景替身（可选）。 */
  far: Mesh | null;
  fields: InstanceField[];
  collider: Octree;
  anchors: Record<string, Anchor>;
}

/**
 * 全场景共用的材质表。GLB 里的同名材质都换成这里的一份：
 * 哑光面用 Lambert（做法来自 starflight/guanghan.js），只有金色保留带环境反射的 PBR。
 */
export class Materials {
  private readonly table = new Map<string, Material>();

  constructor(private readonly anisotropy: number, private readonly environment: Texture) {}

  /** 角色等非静态模型也换用共享材质。 */
  dress(model: Object3D) {
    model.traverse((o) => { if (o instanceof Mesh) o.material = this.get(o.material as MeshStandardMaterial); });
    return model;
  }

  get(source: MeshStandardMaterial): Material {
    let m = this.table.get(source.name);
    if (m) {
      if (source.map && source.map !== (m as MeshLambertMaterial).map) source.map.dispose();
      return m;
    }
    m = this.make(source);
    m.name = source.name;
    this.table.set(source.name, m);
    return m;
  }

  get size() {
    return this.table.size;
  }

  private make(s: MeshStandardMaterial): Material {
    if (s.name === 'gold') {
      s.side = FrontSide;
      s.envMap = this.environment;
      s.envMapIntensity = 0.55;
      return s;
    }
    // 发光体颜色直接来自顶点色，不参与光照
    if (s.name === 'glow') return new MeshBasicMaterial({ vertexColors: true, fog: true });
    if (s.map) s.map.anisotropy = this.anisotropy;
    const m = new MeshLambertMaterial({ map: s.map, color: s.color, side: s.side, vertexColors: s.name !== 'tile' && s.name !== 'crystal' });
    if (s.name === 'crystal') Object.assign(m, { transparent: true, opacity: 0.34, depthWrite: false });
    return m;
  }
}

export async function loadModels(onProgress: (ratio: number) => void) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let done = 0;
  const entries = await Promise.all(FILES.map(async (name) => {
    const gltf = await loader.loadAsync(`${import.meta.env.BASE_URL}models/${name}.glb`);
    onProgress(++done / FILES.length);
    return [name, gltf.scene] as const;
  }));
  return Object.fromEntries(entries) as Record<ModelName, Group>;
}

/** 去掉导出时追加的序号，得到建模脚本里的原名。 */
const baseName = (o: Object3D) => o.name.replace(/[._]?\d+$/, '');

/** 按 Blender 脚本的命名约定拆分 GLB 场景。 */
export function buildStage(source: Group, position: Vector3, materials: Materials): Stage {
  source.position.copy(position);
  source.updateMatrixWorld(true);
  const colliders = new Group();
  const anchors: Record<string, Anchor> = {};
  const buckets = new Map<BufferGeometry, Mesh[]>();
  const lods = new Map<string, Mesh>();
  const found: Object3D[] = [];

  source.traverse((o) => {
    if (o.name.startsWith('ANCHOR_')) {
      const f = new Vector3(0, 0, 1).applyQuaternion(o.getWorldQuaternion(new Quaternion()));
      anchors[o.name.slice(7)] = { position: o.getWorldPosition(new Vector3()), heading: Math.atan2(f.x, f.z) };
    } else if (o.name.startsWith('COL_')) {
      found.push(o);
    } else if (o instanceof Mesh && !isCollider(o)) {
      if (o.name.startsWith('LOD1_')) lods.set(baseName(o).slice(5), o);
      else {
        const list = buckets.get(o.geometry);
        if (list) list.push(o);
        else buckets.set(o.geometry, [o]);
      }
    }
  });

  // 碰撞体脱离原层级，用世界矩阵还原后再建八叉树
  for (const o of found) {
    const world = o.matrixWorld.clone();
    o.removeFromParent();
    world.decompose(o.position, o.quaternion, o.scale);
    colliders.add(o);
  }
  const collider = new Octree();
  collider.fromGraphNode(colliders);

  const root = new Group();
  const fields: InstanceField[] = [];
  for (const [geometry, meshes] of buckets) {
    const name = baseName(meshes[0]);
    const material = materials.get(meshes[0].material as MeshStandardMaterial);
    const lit = !(material instanceof MeshBasicMaterial) && !material.transparent;
    if (meshes.length > 1) {
      const low = lods.get(name) ?? lods.get(name.replace(/_[a-z]+$/, ''));
      const field = new InstanceField(name, geometry, material, meshes.map((m) => m.matrixWorld.clone()), low?.geometry);
      for (const mesh of [field.near, field.far]) {
        if (!mesh) continue;
        mesh.castShadow = lit && mesh === field.near;
        mesh.receiveShadow = lit;
        root.add(mesh);
      }
      fields.push(field);
    } else {
      const mesh = place(meshes[0], material);
      mesh.castShadow = lit;
      mesh.receiveShadow = lit;
      root.add(mesh);
    }
  }
  const whole = lods.get('lookout');
  const far = whole ? place(whole, materials.get(whole.material as MeshStandardMaterial)) : null;
  for (const o of far ? [root, far] : [root]) {
    o.traverse((c) => { c.updateMatrix(); c.matrixAutoUpdate = false; });
    o.updateMatrixWorld(true);
    o.matrixWorldAutoUpdate = false; // 静态内容不再逐帧重算矩阵
  }
  return { root, far, fields, collider, anchors };
}

function place(mesh: Mesh, material: Material) {
  const out = new Mesh(mesh.geometry, material);
  mesh.matrixWorld.decompose(out.position, out.quaternion, out.scale);
  out.name = mesh.name;
  return out;
}

function isCollider(o: Object3D) {
  for (let p: Object3D | null = o; p; p = p.parent) if (p.name.startsWith('COL_')) return true;
  return false;
}
