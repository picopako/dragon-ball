import {
  Color, DataTexture, Float32BufferAttribute, HalfFloatType, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, LinearMipmapLinearFilter,
  Mesh, MeshBasicMaterial, OrthographicCamera, RGBAFormat, Scene, DataUtils, UnsignedShort4444Type, WebGLRenderTarget,
  type BufferGeometry, type Light, type Material, type Texture, type WebGLRenderer,
} from 'three';
import { TREE_TINT } from './foliage';

/** 每种树从 8 个方位、3 个仰角各拍一张；方位按世界方向取，贴片上的受光面才与真树一致。 */
const TURNS = 8, LIFTS = [5, 32, 62], CELL = 88;

export interface Kind {
  name: string;
  geometry: BufferGeometry;
  material: Material;
}

/**
 * 远景树贴片：启动时用真实模型和同一套光照拍成一张图集，之后所有树种合成一次 draw call，每棵两个三角形。
 * 图集用 16 位色（sqrt 编码加抖动），4 种 × 24 张连同 mipmap 约 2 MB。
 */
export class Impostors {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshBasicMaterial>;
  private readonly trees: InstancedBufferAttribute;
  private readonly rows: InstancedBufferAttribute;
  private count = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly kinds: readonly Kind[], capacity: number, coverage: boolean) {
    const g = new InstancedBufferGeometry();
    g.setAttribute('position', new Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    g.setAttribute('uv', new Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.setAttribute('aTree', this.trees = new InstancedBufferAttribute(new Float32Array(capacity * 4), 4));
    g.setAttribute('aRow', this.rows = new InstancedBufferAttribute(new Float32Array(capacity), 1));
    const size = [CELL * TURNS, CELL * LIFTS.length * kinds.length] as const;
    const map = new DataTexture(new Uint16Array(size[0] * size[1]), ...size, RGBAFormat, UnsignedShort4444Type);
    map.minFilter = LinearMipmapLinearFilter;
    map.magFilter = LinearFilter;
    map.generateMipmaps = true;
    const material = new MeshBasicMaterial({ map, alphaTest: 0.4 });
    material.alphaToCoverage = coverage;
    material.onBeforeCompile = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\nattribute vec4 aTree;\nattribute float aRow;\nvarying vec3 vTint;\n${TREE_TINT}`)
        .replace('#include <uv_vertex>', /* glsl */ `
          vec3 toEye = normalize(cameraPosition - aTree.xyz);
          vec3 sideways = normalize(vec3(toEye.z, 0.0, -toEye.x));
          float turn = mod(floor(atan(toEye.x, toEye.z) * ${(TURNS / (2 * Math.PI)).toFixed(6)} + 0.5), ${TURNS}.0);
          float row = aRow * ${LIFTS.length}.0 + step(0.317, toEye.y) + step(0.731, toEye.y);
          vMapUv = (vec2(turn, row) + uv) / vec2(${TURNS}.0, ${(LIFTS.length * kinds.length).toFixed(1)});
          vTint = treeTint(aTree.xz);`)
        .replace('#include <begin_vertex>', 'vec3 transformed = aTree.xyz + (sideways * position.x + cross(toEye, sideways) * position.y) * aTree.w;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vTint;')
        .replace('#include <map_fragment>', 'vec4 leafy = texture2D(map, vMapUv);\ndiffuseColor = vec4(leafy.rgb * leafy.rgb * vTint, leafy.a);');
    };
    this.mesh = new Mesh(g, material);
    this.mesh.name = 'impostor';
    this.mesh.frustumCulled = false;
    this.commit();
  }

  /** 用当前光照重拍图集。启动时与降档改变光照后各调用一次。 */
  bake(lights: readonly Light[], environment: Texture | null, intensity: number) {
    const { renderer } = this, map = this.mesh.material.map as DataTexture;
    const { width, height } = map.image;
    const target = new WebGLRenderTarget(width, height, { type: HalfFloatType, samples: 4 });
    const scene = new Scene(), camera = new OrthographicCamera(), back = new Color(), before = { alpha: renderer.getClearAlpha(), auto: renderer.autoClear, shadow: renderer.shadowMap.enabled, update: renderer.shadowMap.needsUpdate };
    renderer.getClearColor(back);
    scene.environment = environment;
    scene.environmentIntensity = intensity;
    for (const l of lights) {
      const c = l.clone();
      c.castShadow = false;
      c.position.copy(l.position);
      scene.add(c);
      const from = (l as { target?: Mesh }).target, to = (c as { target?: Mesh }).target;
      if (from && to) {
        to.position.copy(from.position);
        scene.add(to);
      }
    }
    const tree = new Mesh<BufferGeometry, Material>();
    scene.add(tree);
    renderer.setRenderTarget(target);
    renderer.shadowMap.needsUpdate = false;
    renderer.autoClear = false;
    renderer.setClearColor(new Color(0.05, 0.1, 0.03), 0); // 边缘与暗绿混合，不出黑边
    renderer.clear();
    this.kinds.forEach(({ geometry, material }, k) => {
      const { center, radius } = geometry.boundingSphere!;
      tree.geometry = geometry;
      tree.material = material;
      Object.assign(camera, { left: -radius, right: radius, top: radius, bottom: -radius, near: 0, far: radius * 4 });
      camera.updateProjectionMatrix();
      LIFTS.forEach((lift, r) => {
        for (let t = 0; t < TURNS; t++) {
          const a = (t / TURNS) * Math.PI * 2, e = (lift * Math.PI) / 180;
          camera.position.set(Math.sin(a) * Math.cos(e), Math.sin(e), Math.cos(a) * Math.cos(e)).multiplyScalar(radius * 2).add(center);
          camera.lookAt(center);
          target.viewport.set(t * CELL, (k * LIFTS.length + r) * CELL, CELL, CELL);
          renderer.setRenderTarget(target);
          renderer.render(scene, camera);
        }
      });
    });
    const half = new Uint16Array(width * height * 4), out = map.image.data as unknown as Uint16Array;
    renderer.readRenderTargetPixels(target, 0, 0, width, height, half);
    for (let i = 0; i < width * height; i++) {
      // 2×2 有序抖动：每通道只有 16 级，抖开后看不出色阶
      const x = i % width, y = (i / width) | 0, dither = ([0.125, 0.625, 0.875, 0.375][(x & 1) + (y & 1) * 2] ?? 0.5);
      let packed = 0;
      for (let c = 0; c < 4; c++) {
        const v = Math.max(0, DataUtils.fromHalfFloat(half[i * 4 + c]));
        const level = c < 3 ? Math.floor(Math.sqrt(Math.min(1, v)) * 15 + dither) : Math.round(Math.min(1, v) * 15);
        packed = (packed << 4) | Math.min(15, level);
      }
      out[i] = packed;
    }
    map.needsUpdate = true;
    renderer.setRenderTarget(null);
    renderer.setClearColor(back, before.alpha);
    renderer.autoClear = before.auto;
    renderer.shadowMap.needsUpdate = before.update;
    target.dispose();
  }

  row(name: string) {
    return this.kinds.findIndex((k) => k.name === name);
  }

  begin() {
    this.count = 0;
  }

  push(x: number, y: number, z: number, radius: number, row: number) {
    const i = this.count++, a = this.trees.array as Float32Array;
    a[i * 4] = x;
    a[i * 4 + 1] = y;
    a[i * 4 + 2] = z;
    a[i * 4 + 3] = radius;
    this.rows.array[i] = row;
  }

  commit() {
    const { count, mesh } = this;
    mesh.geometry.instanceCount = count;
    mesh.visible = count > 0;
    if (!count) return;
    for (const a of [this.trees, this.rows]) {
      a.clearUpdateRanges();
      a.addUpdateRange(0, count * a.itemSize);
      a.needsUpdate = true;
    }
  }
}
