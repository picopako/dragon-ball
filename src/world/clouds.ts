import {
  BufferGeometry, CircleGeometry, Color, DoubleSide, Float32BufferAttribute, Group, InstancedMesh, Matrix4, Mesh,
  MeshLambertMaterial, Quaternion, ShaderMaterial, Vector3,
} from 'three';
import { CLOUD_HALF, CLOUD_Y, SUN_DIR } from '../core/config';
import { seeded, smoothstep } from '../core/math';
import { TIERS, type Tier } from '../core/quality';
import { cloudTexture } from './cloudTexture';

const CREAM = new Color('#fff3da');

/** 以镜头为中心的极坐标网格：近处细、远处粗，直达地平线。 */
function polarGrid(rings: number, segments: number, inner: number, outer: number) {
  const position = [0, 0, 0], index: number[] = [];
  for (let j = 0; j < rings; j++) {
    const r = inner * (outer / inner) ** (j / (rings - 1));
    for (let i = 0; i < segments; i++) {
      const a = ((i + (j % 2) * 0.5) / segments) * Math.PI * 2;
      position.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
  }
  for (let i = 0; i < segments; i++) index.push(0, 1 + ((i + 1) % segments), 1 + i);
  for (let j = 0; j < rings - 1; j++) {
    for (let i = 0; i < segments; i++) {
      const n = (i + 1) % segments, a = 1 + j * segments, b = a + segments;
      index.push(a + i, a + n, b + i, a + n, b + n, b + i);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setIndex(index);
  return g;
}

/**
 * 云不用粒子，分三部分：
 *  1. 云海：一张不透明的起伏网格，只在云上可见，没有半透明叠加的填充开销；
 *  2. 薄云：从云下仰望时的一两层半透明面片；
 *  3. 积云：Blender 生成的网格，云上半沉在云海里并堆成天际云墙，云下环绕塔身。
 */
export class Clouds {
  readonly group = new Group();
  private readonly sea: Mesh;
  private readonly sheets: Mesh[] = [];
  private readonly above: InstancedMesh[] = [];
  private readonly below: InstancedMesh[] = [];
  private readonly shared = {
    uNoise: { value: cloudTexture() },
    uTime: { value: 0 },
    uSun: { value: SUN_DIR },
    /** 穿云程度，越大越白。 */
    uWhite: { value: 0 },
  };

  constructor(models: Group, private readonly tier: Tier) {
    this.sea = this.makeSea();
    this.group.add(this.sea);
    this.addSheets(tier.sheets);
    this.addCumulus(models, TIERS.high.cumulus);
  }

  private makeSea() {
    const material = new ShaderMaterial({
      uniforms: this.shared,
      vertexShader: /* glsl */ `
        uniform sampler2D uNoise;
        uniform float uTime;
        varying vec3 vPos;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          float dist = length(position.xz);
          float lod = clamp(log2(max(dist, 1.0) * 0.02), 0.0, 5.0);
          vec2 drift = vec2(uTime * 1.2, uTime * 0.5);
          float big = textureLod(uNoise, (w.xz + drift) / 820.0, lod).r;
          float small = textureLod(uNoise, (w.xz - drift * 0.4) / 290.0 + 0.37, lod + 1.0).r;
          w.y += big * 92.0 + small * 26.0;
          // 镜头附近压低云面，贴着云飞时不会钻进网格里
          w.y = min(w.y, cameraPosition.y - 9.0 + dist * 0.16);
          vPos = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uNoise;
        uniform float uTime, uWhite;
        uniform vec3 uSun;
        varying vec3 vPos;
        void main() {
          vec2 drift = vec2(uTime * 1.2, uTime * 0.5);
          vec4 big = texture2D(uNoise, (vPos.xz + drift) / 820.0, 1.6);
          vec4 small = texture2D(uNoise, (vPos.xz - drift * 0.4) / 290.0 + 0.37, 1.2);
          vec2 slope = (big.gb - 0.5) * 3.0 + (small.gb - 0.5) * 1.7;
          vec3 n = normalize(vec3(-slope.x, 1.0, -slope.y));
          float height = big.r * 0.78 + small.r * 0.22;
          // 低谷被周围云团遮挡，压暗；云顶全亮，拉开团块
          float lit = smoothstep(0.1, 0.95, dot(n, uSun)) * smoothstep(0.10, 0.52, height);
          // 谷底透出暖灰与淡紫，云顶是带奶油色的亮白（概念图 03）
          vec3 shade = mix(vec3(0.30, 0.26, 0.30), vec3(0.66, 0.54, 0.42), smoothstep(0.08, 0.58, height));
          vec3 light = mix(vec3(0.84, 0.70, 0.49), vec3(1.0, 0.94, 0.78), smoothstep(0.25, 0.62, height));
          vec3 col = mix(shade, light, lit);
          float dist = distance(vPos, cameraPosition);
          col = mix(col, vec3(0.86, 0.80, 0.70), smoothstep(900.0, 4600.0, dist) * 0.7);
          col = mix(col, vec3(0.97, 0.96, 0.92), uWhite * smoothstep(0.0, 70.0, dist));
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new Mesh(polarGrid(84, 132, 10, 4900), material);
    mesh.position.y = CLOUD_Y - 52;
    mesh.frustumCulled = false;
    mesh.renderOrder = 50; // 建筑之后、天空之前，被遮住的部分不着色
    return mesh;
  }

  private addSheets(count: number) {
    const geometry = new CircleGeometry(4800, 64).rotateX(-Math.PI / 2);
    for (let i = 0; i < count; i++) {
      const material = new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { ...this.shared, uLayer: { value: i } },
        vertexShader: /* glsl */ `
          varying vec3 vPos;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vPos = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D uNoise;
          uniform float uTime, uLayer;
          varying vec3 vPos;
          void main() {
            vec2 w = vec2(uTime * 1.6, uTime * 0.7);
            float n = texture2D(uNoise, (vPos.xz + w) / 2100.0 + uLayer * 0.31).a * 0.62
                    + texture2D(uNoise, (vPos.xz - w * 0.6) / 520.0 + 0.37).a * 0.38;
            float dist = distance(vPos, cameraPosition);
            float a = smoothstep(0.53, 0.70, n) * 0.62;
            a *= smoothstep(1.0, 16.0, abs(cameraPosition.y - vPos.y));
            a *= 1.0 - smoothstep(1800.0, 4000.0, dist);
            if (a < 0.004) discard;
            gl_FragColor = vec4(mix(vec3(0.98, 0.98, 0.98), vec3(0.72, 0.80, 0.92), smoothstep(0.64, 0.82, n)), a);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      });
      const mesh = new Mesh(geometry, material);
      mesh.position.y = CLOUD_Y - CLOUD_HALF + i * 30;
      mesh.renderOrder = 1 + i;
      this.sheets.push(mesh);
      this.group.add(mesh);
    }
  }

  private addCumulus(models: Group, count: number) {
    const sources: Mesh[] = [];
    models.traverse((o) => { if (o instanceof Mesh) sources.push(o); });
    const rnd = seeded(17);
    const material = new MeshLambertMaterial({ vertexColors: true, transparent: true, fog: false, emissive: '#b9c4dc', emissiveIntensity: 0.3 });
    // 用云贴图的坡度扰动法线，补出团絮细节；贴近镜头时淡出
    material.onBeforeCompile = (shader) => {
      shader.uniforms.uNoise = this.shared.uNoise;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocal;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocal = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\nuniform sampler2D uNoise;\nvarying vec3 vLocal;')
        .replace('#include <normal_fragment_maps>', /* glsl */ `#include <normal_fragment_maps>
          vec4 pa = texture2D(uNoise, vLocal.xy * 0.034);
          vec4 pb = texture2D(uNoise, vLocal.zy * 0.034 + 0.43);
          vec2 bump = (pa.gb - 0.5) + (pb.gb - 0.5);
          normal = normalize(normal + vec3(-bump.x, bump.y, 0.0) * 0.8);
          diffuseColor.rgb *= mix(vec3(0.70, 0.75, 0.86), vec3(1.04), smoothstep(0.22, 0.62, (pa.r + pb.r) * 0.5));`)
        .replace('#include <opaque_fragment>', /* glsl */ `
          diffuseColor.a *= smoothstep(5.0, 45.0, length(vViewPosition));
          #include <opaque_fragment>`);
    };
    const per = Math.ceil(count / sources.length);
    const q = new Quaternion(), up = new Vector3(0, 1, 0), p = new Vector3(), scale = new Vector3();
    const scatter = (source: Mesh, order: number, high: boolean) => {
      const mesh = new InstancedMesh(source.geometry, material, per);
      for (let i = 0; i < per; i++) {
        const bank = i % 2 === 0; // 一半堆在天际，一半散在近处
        const a = rnd() * Math.PI * 2;
        const d = high ? (bank ? 1700 + rnd() * 1500 : 260 + rnd() * 700) : bank ? 950 + rnd() * 800 : 210 + rnd() * 360;
        const s = high ? (bank ? 15 + rnd() * 16 : 4.5 + rnd() * 6) : bank ? 15 + rnd() * 17 : 3.6 + rnd() * 4.6;
        const y = high ? CLOUD_Y + (bank ? 20 : -2) + rnd() * 18 : bank ? 70 + rnd() * 170 : 150 + rnd() * 140;
        p.set(Math.cos(a) * d, y, Math.sin(a) * d);
        q.setFromAxisAngle(up, rnd() * 6.28);
        mesh.setMatrixAt(i, new Matrix4().compose(p, q, scale.set(s, s * (0.85 + rnd() * 0.3), s)));
        if (high) mesh.setColorAt(i, CREAM);
        else mesh.setColorAt(i, new Color('#ffffff'));
      }
      mesh.frustumCulled = false;
      mesh.renderOrder = order;
      (high ? this.above : this.below).push(mesh);
      this.group.add(mesh);
    };
    sources.forEach((source, k) => {
      scatter(source, 8 + k * 0.1, true);
      scatter(source, 8 + k * 0.1, false);
    });
  }

  /** 相机处于云层内部的程度（0..1），用于白雾与闪白。 */
  static density(y: number) {
    const d = (y - CLOUD_Y) / CLOUD_HALF;
    return Math.exp(-d * d * 1.3);
  }

  update(time: number, camera: Vector3, high: boolean) {
    this.sea.visible = high;
    this.sea.position.x = camera.x;
    this.sea.position.z = camera.z;
    this.sheets.forEach((m, i) => (m.visible = !high && i < this.tier.sheets));
    for (const [set, on] of [[this.above, high], [this.below, !high]] as const) {
      for (const m of set) {
        m.visible = on;
        m.count = Math.min(m.instanceMatrix.count, Math.ceil(this.tier.cumulus / set.length));
      }
    }
    this.shared.uTime.value = time;
    this.shared.uWhite.value = smoothstep(0, 0.8, Clouds.density(camera.y));
  }
}
