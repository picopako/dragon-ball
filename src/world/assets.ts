import {
  Color, DoubleSide, Group, Material, Mesh, MeshBasicMaterial, MeshLambertMaterial, MeshStandardMaterial, Object3D,
  Quaternion, ShaderChunk, Vector2, Vector3, type BufferGeometry, type Texture,
} from 'three';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Octree } from 'three/addons/math/Octree.js';
import type { Tier } from '../core/quality';
import { fetchPacked } from './fetch';
import { GROUND_TOP, TRAIL, TREE_TINT } from './foliage';
import { InstanceField } from './instances';
import type { BakedLight } from './light';
import type { DetailName, Surface, SurfaceName, Textures } from './textures';

const FILES = [
  'lookout', 'tower', 'sanctuary', 'timechamber', 'nimbus', 'korin', 'goku', 'upa', 'kami',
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

// 法线贴图只存 x、y（压缩后更清楚），z 一律由长度为 1 还原
ShaderChunk.normal_fragment_maps = ShaderChunk.normal_fragment_maps.replace('#if defined( USE_PACKED_NORMALMAP )', '#if 1');

/** 叶片面片用自定义法线表示整团树冠的朝向，正反面不应翻转。 */
const LEAF_NORMAL = ShaderChunk.normal_fragment_begin.replace('gl_FrontFacing ? 1.0 : - 1.0', '1.0');

/** 明暗交界收窄成一条软边，亮面与暗面各自平整。 */
const TOON_LIGHT = ShaderChunk.lights_lambert_pars_fragment.replace(
  'float dotNL = saturate( dot( geometryNormal, directLight.direction ) );',
  'float dotNL = 0.80 * smoothstep( 0.02, 0.16, dot( geometryNormal, directLight.direction ) );',
);

/** 近景细节与日光高光的参数。 */
interface Finish {
  /** 近处叠加的细节贴图；repeat 是它相对主贴图的重复次数，取整数以保证圆周接缝对得上。 */
  detail?: { name: DetailName; repeat: number; tint: number; bump: number };
  /** 高光强度与集中程度：石材抛光，琉璃瓦上釉，灰泥与岩石几乎没有。 */
  gloss: number;
  tight: number;
}

/** repeat 按「主贴图覆盖的米数 ÷ 约 0.85 米」取，近处约 1200 像素每米，接近头显中心在 2 米处能分辨的极限。 */
const FINISH: Partial<Record<SurfaceName, Finish>> = {
  tile: { detail: { name: 'grain', repeat: 5, tint: 0.8, bump: 0.7 }, gloss: 0.22, tight: 50 },
  stone: { detail: { name: 'grain', repeat: 7, tint: 0.7, bump: 0.6 }, gloss: 0.35, tight: 60 },
  relief: { detail: { name: 'grain', repeat: 5, tint: 1, bump: 0.8 }, gloss: 0.1, tight: 24 },
  plaster: { detail: { name: 'trowel', repeat: 5, tint: 0.9, bump: 0.8 }, gloss: 0.05, tight: 16 },
  rock: { detail: { name: 'crag', repeat: 9, tint: 1.1, bump: 1.1 }, gloss: 0.04, tight: 12 },
  roof: { gloss: 0.85, tight: 70 },
  wood: { gloss: 0.12, tight: 24 },
};
/** 细节层在这个距离（米）之间淡出：再远就小于一个像素，只剩主贴图。 */
const DETAIL_NEAR = 4, DETAIL_FAR = 14;

/** 漫反射之外加一层日光高光；方向光颜色已乘过阴影，所以影子里没有高光。 */
const SHEEN = ShaderChunk.lights_lambert_pars_fragment.replace(
  'reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );',
  `reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
  vec3 halfway = normalize( directLight.direction + geometryViewDir );
  float facing = 1.0 - saturate( dot( geometryViewDir, halfway ) );
  reflectedLight.directDiffuse += irradiance * pow( saturate( dot( geometryNormal, halfway ) ), uSheen.y ) * uSheen.x * ( 0.35 + 0.65 * facing * facing );`,
);

/**
 * 全场景共用的材质表。模型文件只带材质名，贴图来自 textures.ts。
 * surface 为 2 或 1 时：反照率 + 法线 + 近景细节 + 日光高光；为 0 时回到顶点色，只保留地砖与叶片这两张不可缺少的贴图。
 */
export class Materials {
  private readonly table = new Map<string, Material>();

  constructor(private readonly textures: Textures, private readonly tier: Tier, private readonly environment: Texture, private readonly light: BakedLight) {}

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
      if (['glow', 'crystal', 'toon', 'leaf'].includes(name)) continue; // 这几种不分档，只重新编译
      const next = this.make(name);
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
        next = duplicate(fresh);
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
      m = this.make(source.name);
      m.name = source.name;
      this.table.set(source.name, m);
    }
    return m;
  }

  /** 除最低一级外，受光的材质都用烘焙的间接光。 */
  private make(name: string): Material {
    const m = this.paint(name);
    return name === 'crystal' ? m : this.light.apply(m, () => this.tier.surface > 0);
  }

  private paint(name: string): Material {
    // 发光体颜色直接来自顶点色，不参与光照；乘到 1 以上才能触发泛光
    if (name === 'glow') return new MeshBasicMaterial({ vertexColors: true, fog: true, color: new Color(2.2, 2.0, 1.7) });
    if (name === 'crystal') {
      // 玻璃：正对处几乎全透，不给沙子蒙灰；越靠轮廓越实，瓶身才看得出来
      const glass = new MeshStandardMaterial({ color: '#8fc4ec', roughness: 0.04, envMap: this.environment, envMapIntensity: 0.8, transparent: true, opacity: 1, depthWrite: false });
      glass.onBeforeCompile = (shader) => {
        shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>',
          'diffuseColor.a = mix(0.05, 0.62, pow(1.0 - abs(dot(normal, normalize(vViewPosition))), 2.2));\n#include <opaque_fragment>');
      };
      return glass;
    }
    if (name === 'toon') return this.toon();
    const { surface } = this.tier;
    const t = (this.textures.surfaces as Partial<Record<string, Surface>>)[name];
    if (name === 'leaf') return this.leaf(t!.map);
    if (name === 'gold') {
      return new MeshStandardMaterial({
        color: '#eebd62', vertexColors: true, roughness: 0.9, metalness: 1, envMap: this.environment, envMapIntensity: 1.15,
        ...(surface ? { map: t!.map, normalMap: t!.normalMap, roughnessMap: t!.ormMap, metalnessMap: t!.ormMap } : { roughness: 0.4, metalness: 0.75 }),
      });
    }
    if (name === 'porcelain') {                  // 釉面：低粗糙度，高光来自天光环境贴图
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
    if (name === 'grass') return this.grass(t);
    if (surface === 2) return this.finish(new MeshStandardMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap, roughness: 0.75 }), name);
    if (surface === 1) return this.finish(new MeshLambertMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap }), name);
    return new MeshLambertMaterial({ vertexColors: true, ...(name === 'tile' ? { map: t.map } : { color: t.average }) });
  }

  /** 近处叠加细节，并给漫反射材质加日光高光。差异全走 uniform 与 defines，着色器按有无细节只编译两种。 */
  private finish(m: MeshLambertMaterial | MeshStandardMaterial, name: string) {
    const look = FINISH[name as SurfaceName];
    if (!look) return m;
    const { detail, gloss, tight } = look;
    if (detail) m.defines = { ...m.defines, FINE: '' };
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uSheen = { value: new Vector2(gloss, tight) };
      if (detail) {
        shader.uniforms.uFine = { value: this.textures.details[detail.name].normal };
        shader.uniforms.uTone = { value: this.textures.details[detail.name].tone };
        shader.uniforms.uFineLook = { value: new Vector3(detail.repeat, detail.tint, detail.bump) };
      }
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', /* glsl */ `#include <common>
          uniform vec2 uSheen;
          #ifdef FINE
            uniform sampler2D uFine, uTone;
            uniform vec3 uFineLook;
          #endif`)
        .replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
          #ifdef FINE
            vec2 fineUv = vMapUv * uFineLook.x;
            vec3 fine = (vec3(texture2D(uFine, fineUv).rg, texture2D(uTone, fineUv).r) - 0.5) * (1.0 - smoothstep(${DETAIL_NEAR}.0, ${DETAIL_FAR}.0, length(vViewPosition)));
            diffuseColor.rgb *= 1.0 + 2.0 * fine.b * uFineLook.y;
          #endif`)
        .replace('#include <normal_fragment_maps>', ShaderChunk.normal_fragment_maps.replace('mapN.xy *= normalScale;', /* glsl */ `mapN.xy *= normalScale;
          #ifdef FINE
            mapN.xy += 2.0 * fine.rg * uFineLook.z;
          #endif`))
        .replace('#include <lights_lambert_pars_fragment>', SHEEN);
    };
    return m;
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
  private grass(t: Surface) {
    const { surface } = this.tier;
    const m = surface === 2 ? new MeshStandardMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap, roughness: 0.95 })
      : surface === 1 ? new MeshLambertMaterial({ vertexColors: true, map: t.map, normalMap: t.normalMap })
        : new MeshLambertMaterial({ vertexColors: true, color: t.average });
    const plain = t.average;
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
      shader.uniforms.uFine = { value: this.textures.details.crag.normal };
      shader.uniforms.uTone = { value: this.textures.details.crag.tone };
      shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>\nvarying vec3 vBark;\n${TREE_TINT}`)
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBark = position;').replace('#include <color_vertex>', `#include <color_vertex>
        #ifdef USE_INSTANCING
          if (instanceMatrix[3].y < ${GROUND_TOP}.0) vColor.rgb *= treeTint(instanceMatrix[3].xz);
        #endif`);
      // 枝干取图集里的纯白格：只有这些像素去采样细节贴图，竖向拉长成树皮的纤维
      shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_begin>', LEAF_NORMAL)
        .replace('#include <common>', '#include <common>\nvarying vec3 vBark;\nuniform sampler2D uFine, uTone;')
        .replace('#include <map_fragment>', /* glsl */ `#include <map_fragment>
          vec2 barkUv = vec2((vBark.x + vBark.z) * 1.7, vBark.y * 0.45), barkX = dFdx(barkUv), barkY = dFdy(barkUv);
          if (all(greaterThan(vMapUv, vec2(0.42, 0.04))) && all(lessThan(vMapUv, vec2(0.46, 0.12)))) {
            float bark = 3.2 * (textureGrad(uTone, barkUv, barkX, barkY).r - 0.5) + 1.1 * (textureGrad(uFine, barkUv, barkX, barkY).r - 0.5);
            diffuseColor.rgb *= max(0.3, 1.0 + bark * (1.0 - smoothstep(8.0, 25.0, length(vViewPosition))));
          }`);
    };
    return m;
  }
}

/** 复制材质。clone 不带 onBeforeCompile 与它的区分标记，要自己补上，否则细节与高光会丢。 */
export function duplicate(m: Material) {
  const copy = m.clone();
  copy.onBeforeCompile = m.onBeforeCompile;
  copy.customProgramCacheKey = m.customProgramCacheKey;
  return copy;
}

export async function loadModels(onProgress: (ratio: number) => void) {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  let done = 0;
  const entries = await Promise.all(FILES.map(async (name) => {
    const data = await fetchPacked(`models/${name}.glb`);
    const gltf = await loader.parseAsync(data, '');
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
