import {
  Color, DataTexture, DataUtils, Float32BufferAttribute, HalfFloatType, InstancedBufferAttribute, InstancedBufferGeometry, LinearFilter, LinearMipmapLinearFilter,
  Mesh, MeshBasicMaterial, OrthographicCamera, RGBAFormat, Scene, UnsignedShort4444Type, WebGLRenderTarget,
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

function clipHalfPlane(poly: [number, number][], a: number, b: number, c: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < poly.length; i++) {
    const p = poly[i], q = poly[(i + 1) % poly.length];
    const dp = a * p[0] + b * p[1] - c, dq = a * q[0] + b * q[1] - c;
    if (dp <= 0) out.push(p);
    if ((dp < 0 && dq > 0) || (dp > 0 && dq < 0)) {
      const t = dp / (dp - dq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

/**
 * 远景树贴片：启动时用真实模型和同一套光照拍成一张图集，之后所有树种合成一次 draw call。
 * 烘焙后自动扫描图集非透明像素的紧致凸八边形包络，裁掉卡片四角空白像素，零画质损失省去无效填充。
 */
export class Impostors {
  readonly mesh: Mesh<InstancedBufferGeometry, MeshBasicMaterial>;
  private readonly trees: InstancedBufferAttribute;
  private readonly rows: InstancedBufferAttribute;
  private readonly posAttr: Float32BufferAttribute;
  private readonly uvAttr: Float32BufferAttribute;
  private count = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly kinds: readonly Kind[], capacity: number, coverage: boolean) {
    const g = new InstancedBufferGeometry();
    const initPos = [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0, -1, 1, 0, -1, 1, 0, -1, 1, 0, -1, 1, 0];
    const initUv = [0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1];
    g.setAttribute('position', this.posAttr = new Float32BufferAttribute(initPos, 3));
    g.setAttribute('uv', this.uvAttr = new Float32BufferAttribute(initUv, 2));
    g.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]);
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
    this.mesh.renderOrder = 10;
    this.commit();
  }

  /** 用当前光照重拍图集。启动时与降档改变光照后各调用一次。 */
  bake(lights: readonly Light[], environment: Texture | null, intensity: number) {
    const { renderer } = this, map = this.mesh.material.map as DataTexture;
    const { width, height } = map.image;
    if (!width || !height) return;
    const target = new WebGLRenderTarget(width, height, { type: HalfFloatType, samples: 4, stencilBuffer: false });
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

    // 同步统计所有贴片子格中有效像素（alpha >= 2/15）的八向凸包络，留 3 纹素双线性滤波余量
    let minX = 1, maxX = -1, minY = 1, maxY = -1;
    let maxSum = -2, minSum = 2, maxDiff = -2, minDiff = 2;
    let hasOpaque = false;

    for (let i = 0; i < width * height; i++) {
      const x = i % width, y = (i / width) | 0, dither = ([0.125, 0.625, 0.875, 0.375][(x & 1) + (y & 1) * 2] ?? 0.5);
      let packed = 0, alphaLevel = 0;
      for (let c = 0; c < 4; c++) {
        const v = Math.max(0, DataUtils.fromHalfFloat(half[i * 4 + c]));
        const level = c < 3 ? Math.floor(Math.sqrt(Math.min(1, v)) * 15 + dither) : Math.round(Math.min(1, v) * 15);
        const clamped = Math.min(15, level);
        if (c === 3) alphaLevel = clamped;
        packed = (packed << 4) | clamped;
      }
      out[i] = packed;
      if (alphaLevel >= 2) {
        hasOpaque = true;
        const u = ((x % CELL) + 0.5) / CELL * 2 - 1;
        const v = ((y % CELL) + 0.5) / CELL * 2 - 1;
        if (u < minX) minX = u; if (u > maxX) maxX = u;
        if (v < minY) minY = v; if (v > maxY) maxY = v;
        if (u + v > maxSum) maxSum = u + v; if (u + v < minSum) minSum = u + v;
        if (u - v > maxDiff) maxDiff = u - v; if (u - v < minDiff) minDiff = u - v;
      }
    }

    if (hasOpaque) {
      const pad = (3 / CELL) * 2;
      let poly: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
      poly = clipHalfPlane(poly, 1, 0, Math.min(1, maxX + pad));
      poly = clipHalfPlane(poly, -1, 0, Math.min(1, -minX + pad));
      poly = clipHalfPlane(poly, 0, 1, Math.min(1, maxY + pad));
      poly = clipHalfPlane(poly, 0, -1, Math.min(1, -minY + pad));
      poly = clipHalfPlane(poly, 1, 1, maxSum + pad * Math.SQRT2);
      poly = clipHalfPlane(poly, -1, -1, -minSum + pad * Math.SQRT2);
      poly = clipHalfPlane(poly, 1, -1, maxDiff + pad * Math.SQRT2);
      poly = clipHalfPlane(poly, -1, 1, -minDiff + pad * Math.SQRT2);
      if (poly.length >= 3) {
        while (poly.length < 8) poly.push(poly[poly.length - 1]);
        for (let k = 0; k < 8; k++) {
          const [px, py] = poly[k];
          this.posAttr.setXYZ(k, px, py, 0);
          this.uvAttr.setXY(k, px * 0.5 + 0.5, py * 0.5 + 0.5);
        }
        this.posAttr.needsUpdate = this.uvAttr.needsUpdate = true;
      }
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
