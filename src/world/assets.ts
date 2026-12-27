import {
  Color, DoubleSide, Group, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Object3D,
  Quaternion, ShaderChunk, SRGBColorSpace, Vector3, type BufferGeometry, type Texture,
} from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Octree } from 'three/addons/math/Octree.js';
import type { Tier } from '../core/quality';
import { GROUND_TOP, TRAIL, TREE_TINT } from './foliage';
import { InstanceField } from './instances';

const FILES = [
  'materials', 'lookout', 'tower', 'sanctuary', 'timechamber', 'nimbus', 'korin', 'goku', 'upa', 'kami',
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
  /** 换上低模（顶点色材质那一档用）。只有整块网格需要，实例化物件靠距离切换。 */
  simplify(on: boolean): void;
  collider: Octree;
  anchors: Record<string, Anchor>;
}

/** 叶片面片用自定义法线表示整团树冠的朝向，正反面不应翻转。 */
const LEAF_NORMAL = ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0');

/** 明暗交界收窄成一条软边，亮面与暗面各自平整。 */
const TOON_LIGHT = ShaderChunk.lights_lambert_pars_fragment.replace(
  'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
  'float dotNL = 0.80 * smoothstep( 0.02, 0.16, dot( geometryNormal, directLight.direction ) );',
);

/**
 * 全场景共用的材质表。模型文件只带材质名，贴图统一来自 materials.glb。
 * 分档：High 为 PBR（反照率 + 法线 + 粗糙度 + 天光反射）；Medium 为 Lambert + 反照率 + 法线；
 * Low 回到顶点色，只保留地砖与叶片这两张不可缺少的贴图。
 */
export class Materials {
  private readonly table = new Map<string, Material>();
  private readonly library = new Map<string, MeshStandardMaterial>();

  constructor(source: Group, private readonly tier: Tier, private readonly environment: Texture) {
    source.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const m = o.material as MeshStandardMaterial;
      this.library.set(m.name, m);
      for (const t of [m.map, m.normalMap, m.roughnessMap]) if (t) t.anisotropy = t === m.roughnessMap ? 1 : tier.anisotropy;
    });
  }

  /** 角色等非静态模型也换用共享材质。 */
  dress(model: Object3D) {
    model.traverse((o) => { if (o instanceof Mesh) o.material = this.get(o.material as MeshStandardMaterial); });
    return model;
  }

  /**
   * 自适应换级：按当前参数重做材质，并把场景里正在用的旧材质换掉。
   * 环境光与阴影开关会改变着色器，所以没换的材质也要重新编译。
   */
  restyle(scene: Object3D) {
    const swap = new Map<Material, Material>();
    for (const [name, old] of this.table) {
      if (['glow', 'crystal', 'toon', 'leaf'].includes(name)) continue; // 这几种不分档
      const source = this.library.get(name) ?? ({ name } as MeshStandardMaterial);
      const next = this.make(source);
      next.name = name;
      this.table.set(name, next);
      swap.set(old, next);
    }
    scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      const old = o.material as Material;
      let next = swap.get(old);
      const fresh = this.table.get(old.name);
      if (!next && fresh && !['glow', 'crystal', 'toon', 'leaf'].includes(old.name) && old !== fresh) {
        // 时间屋的半透明地面是单独复制的一份，保留它的透明设置
        next = fresh.clone();
        Object.assign(next, { transparent: old.transparent, opacity: old.opacity });
      }
      if (next) {
        o.material = next;
        old.dispose();
      } else old.needsUpdate = true;
    });
  }

  get(source: MeshStandardMaterial): Material {
    let m = this.table.get(source.name);
    if (!m) {
      m = this.make(source);
      m.name = source.name;
      this.table.set(source.name, m);
    }
    return m;
  }

  private make(s: MeshStandardMaterial): Material {
    // 发光体颜色直接来自顶点色，不参与光照；乘到 1 以上才能触发泛光
    if (s.name === 'glow') return new MeshBasicMaterial({ vertexColors: true, fog: true, color: new Color(2.2, 2.0, 1.7) });
    if (s.name === 'crystal') {
      // 玻璃：正对处几乎全透，不给沙子蒙灰；越靠轮廓越实，瓶身才看得出来
      const glass = new MeshStandardMaterial({ color: '#8fc4ec', roughness: 0.04, envMap: this.environment, envMapIntensity: 0.8, transparent: true, opacity: 1, depthWrite: false });
      glass.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
          'diffuseColor.a = mix(0.05, 0.62, pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.2));\n#include <opaque_fragment>');
      };
      return glass;
    }
    if (s.name === 'toon') return this.toon();
    const { surface } = this.tier;
    const t = this.library.get(s.name);
    if (s.name === 'leaf') return this.leaf(t!.map!);
    if (s.name === 'gold') {
      return new MeshStandardMaterial({
        color: '#eebd62', vertexColors: true, roughness: 0.9, metalness: 1, envMap: this.environment, envMapIntensity: 1.15,
        ...(surface ? { map: t!.map, normalMap: t!.normalMap, roughnessMap: t!.roughnessMap, metalnessMap: t!.metalnessMap } : { roughness: 0.4, metalness: 0.75 }),
      });
    }
    if (s.name === 'porcelain') {                  // 釉面：低粗糙度，高光来自天光环境贴图
      if (!surface) return new MeshLambertMaterial({ vertexColors: true, map: t!.map });
      const m = this.tier.ibl ? new MeshStandardMaterial({ vertexColors: true, map: t!.map, roughness: 0.25, envMap: this.environment, envMapIntensity: 1.0 })
        : new MeshLambertMaterial({ vertexColors: true, map: t!.map });
      // 殿内没有直射光，补一个来自头顶吊灯方向的高光点，釉面才亮
      m.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', `
          vec3 lampHalf = normalize(normalize(vViewPosition) + normalize((viewMatrix * vec4(-0.45, 0.85, 0.35, 0.0)).xyz));
          float glint = max(dot(normal, lampHalf), 0.0);
          outgoingLight += vec3(1.0, 0.95, 0.84) * (pow(glint, 420.0) * 0.9 + pow(glint, 46.0) * 0.14);
          #include <opaque_fragment>`);
      };
      return m;
    }
    if (!t) return surface === 2 ? new MeshStandardMaterial({ vertexColors: true, roughness: 0.75 }) : new MeshLambertMaterial({ vertexColors: true });
    if (s.name === 'grass') return this.grass(t);
    if (surface === 2) return new MeshStandardMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap });
    if (surface === 1) return new MeshLambertMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap });
    return new MeshLambertMaterial({ vertexColors: true, ...(s.name === 'tile' ? { map: t.map } : { color: average(t.map!) }) });
  }

  /** 角色：两段式赛璐珞明暗，天光仍走环境贴图，所以和场景在同一光照里。 */
  private toon() {
    const m = new MeshLambertMaterial({ vertexColors: true });
    m.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <lights_lambert_pars_fragment>', TOON_LIGHT);
    };
    return m;
  }

  /** 草地：天神殿的草坪照常，圣地地面另加小径与远处淡出（见 foliage.ts）。 */
  private grass(t: MeshStandardMaterial) {
    const { surface } = this.tier;
    const m = surface === 2 ? new MeshStandardMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap, roughnessMap: t.roughnessMap })
      : surface === 1 ? new MeshLambertMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap })
        : new MeshLambertMaterial({ vertexColors: true, color: average(t.map!) });
    const plain = average(t.map!);
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uPlain = { value: plain };
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vGround;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvGround = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec3 vGround;\nuniform vec3 uPlain;\n${TRAIL}`)
        .replace('#include <map_fragment>', /* glsl */ `
          float away = 0.0, rough = 0.5;
          #ifdef USE_MAP
            away = smoothstep(10.0, 65.0, length(vViewPosition)) * step(vGround.y, ${GROUND_TOP}.0);
            vec3 blade = texture2D(map, vMapUv).rgb;
            rough = clamp(0.5 + (blade.g / uPlain.g - 1.0) * 0.6, 0.0, 1.0);
            float broad = texture2D(map, vMapUv * 0.043).g / uPlain.g;
            diffuseColor.rgb *= mix(blade, uPlain * mix(1.0, broad, 0.3), away);
          #endif`)
        .replace('#include <color_fragment>', /* glsl */ `#include <color_fragment>
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.52, 0.34, 0.17) * (0.8 + 0.4 * rough), trail(vGround, rough) * 0.9);`)
        .replace('#include <normal_fragment_maps>', ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', 'mapN.xy *= normalScale * (1.0 - away);'));
    };
    return m;
  }

  private leaf(map: Texture) {
    const m = new MeshLambertMaterial({ map, vertexColors: true, side: DoubleSide, alphaTest: 0.42, envMapIntensity: 1.1 });
    m.alphaToCoverage = this.tier.msaa && !this.tier.post;
    m.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\n${TREE_TINT}`).replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING
          if (instanceMatrix[3].y < ${GROUND_TOP}.0) vColor.rgb *= treeTint(instanceMatrix[3].xz);
        #endif`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', LEAF_NORMAL);
    };
    return m;
  }
}

/** 贴图的平均色：低档去掉贴图后用它保持整体色调。 */
function average(map: Texture) {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const c = canvas.getContext('2d')!;
  c.imageSmoothingQuality = 'high';
  c.drawImage(map.image as CanvasImageSource, 0, 0, 1, 1);
  const [r, g, b] = c.getImageData(0, 0, 1, 1).data;
  return new Color().setRGB(r / 255, g / 255, b / 255, SRGBColorSpace);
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
  const simpler: [Mesh, BufferGeometry, BufferGeometry][] = [];
  for (const [geometry, meshes] of buckets) {
    const name = baseName(meshes[0]);
    const material = materials.get(meshes[0].material as MeshStandardMaterial);
    const lit = !(material instanceof MeshBasicMaterial) && !material.transparent;
    if (meshes.length > 1) {
      const low = lods.get(name) ?? lods.get(name.replace(/_[a-z]+$/, ''));
      const field = new InstanceField(name, geometry, material, meshes.map((m) => m.matrixWorld.clone()), low?.geometry);
      for (const mesh of [field.near, field.far]) {
        if (!mesh) continue;
        mesh.castShadow = lit && mesh === field.near && !name.startsWith('annexware'); // 殿内陈设本就在穹顶阴影里
        mesh.receiveShadow = lit;
        root.add(mesh);
      }
      fields.push(field);
    } else {
      const mesh = place(meshes[0], material);
      const low = lods.get(name);
      if (low) simpler.push([mesh, mesh.geometry, low.geometry]);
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
  const simplify = (on: boolean) => { for (const [mesh, full, low] of simpler) mesh.geometry = on ? low : full; };
  return { root, far, fields, simplify, collider, anchors };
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
