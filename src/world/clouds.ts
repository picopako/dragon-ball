import {
  BufferGeometry, CatmullRomCurve3, CircleGeometry, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Group, InstancedBufferGeometry,
  InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, PlaneGeometry, ShaderMaterial, Vector3,
} from 'three';
import { CLOUD_HALF, CLOUD_Y, LOOKOUT_Y, SUN_DIR } from '../core/config';
import { seeded, smoothstep } from '../core/math';
import type { Tier } from '../core/quality';
import { HORIZON } from './sky';
import type { CloudMaps } from './textures';

/** 云海底面高度；贴图高度加上去后云顶约在 530 m，贴着神殿碗底。 */
const SEA_BASE = CLOUD_Y - 62;

/** 塔顶脚下那层云海的底面，云顶约在 200 m，远低于观景台，俯看才像云而不是雪山。 */
const DECK_SEA_BASE = 130;

/** 云的统一配色（线性 HDR）：暗部淡紫灰，亮部奶油白，逆光边缘偏金。 */
const PALETTE = /* glsl */ `
  const vec3 SHADE = vec3(0.40, 0.345, 0.38);
  const vec3 WARM = vec3(0.92, 0.68, 0.40);
  const vec3 LIGHT = vec3(1.75, 1.52, 1.12);
  const vec3 HAZE = vec3(${HORIZON.toArray().map((v) => v.toFixed(3)).join(', ')}); // 与天空地平线同色
  vec3 cloudColor(float light, float warmth) {
    vec3 low = mix(SHADE, WARM, warmth);
    return mix(mix(low, WARM * 1.12, smoothstep(0.0, 0.45, light) * 0.75), LIGHT, smoothstep(0.18, 0.95, light));
  }`;

/** 云海漩涡：以神殿为中心的三条对数螺旋臂，角度 = 臂序号 × 120° + TWIST × ln(离中心距离 / 100)，臂与圆周夹角 atan(1/2) ≈ 27°；再小看着就是一道道横条。云垛与云海起伏共用这组数。 */
const ARMS = 3, TWIST = 2;

/** 云海表面：高度与漩涡强弱。云垛也用它算脚下的高度，才能贴着云面。 */
const SEA_SHAPE = /* glsl */ `
  // x：臂脊为 1、沟底为 0；y：漩涡的作用强度，碗底正下方与远处渐弱
  vec2 vortex(vec2 p, float ripple) {
    float d = max(length(p), 1.0);
    float phase = ${ARMS.toFixed(1)} * (atan(p.y, p.x) - ${TWIST.toFixed(2)} * log(d / 100.0)) + (ripple - 0.5) * 1.6;
    return vec2(0.5 + 0.5 * cos(phase), smoothstep(60.0, 150.0, d) * (1.0 - smoothstep(1800.0, 3200.0, d)));
  }`;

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

/** 环绕碗体的筋斗云带（概念图 03）：从正前方向左量的角度°、离中心距离、相对平台的高度、粗细（米）。左前沿起，绕过碗身，翻上正前沿。 */
const RIBBON = [
  [58, 60, 0.6, 1.3], [61, 65, -0.5, 2.2], [59, 69, -3, 3.2], [52, 71, -6.5, 4.0], [43, 71, -9.5, 4.5], [33, 70, -11, 4.6],
  [23, 69, -10.5, 4.4], [15, 68.5, -8, 4.0], [10, 67.5, -4.5, 3.4], [8, 65.5, -0.5, 2.8], [10, 62.5, 2.2, 2.1], [14, 59.5, 2.8, 1.3],
] as const;

interface Puff { x: number; y: number; z: number; size: number; cell: number; alpha: number; /** 1 = 只在塔顶高度附近出现 */ high: number; /** 0 普通积云；1 筋斗云带：偏金色，离得近也不淡出；2 漩涡臂：y 相对云面 */ kind?: number }

/** 一组朝向镜头的积云面片：六向光照贴图按太阳方向混合，远处先画。 */
class PuffField {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly data: Float32Array;
  private readonly buffer: InstancedInterleavedBuffer;
  private readonly last = new Vector3(Infinity, 0, 0);
  private lastCount = -1;

  /** @param fixed 排在最前的几朵不随档位减少 */
  constructor(private readonly puffs: Puff[], material: ShaderMaterial, private readonly fixed = 0) {
    const g = new InstancedBufferGeometry();
    const quad = new PlaneGeometry(1, 1);
    g.setAttribute('position', quad.attributes.position);
    g.setIndex(quad.index);
    this.data = new Float32Array(puffs.length * 8);
    this.buffer = new InstancedInterleavedBuffer(this.data, 8, 1).setUsage(DynamicDrawUsage) as InstancedInterleavedBuffer;
    g.setAttribute('aPlace', new InterleavedBufferAttribute(this.buffer, 4, 0));
    g.setAttribute('aLook', new InterleavedBufferAttribute(this.buffer, 4, 4));
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 200; // 天空之后，叠在云海与远景之上
  }

  /** 只在镜头移动较多时重新排序；数量按档位截取，前面的是最重要的几朵。 */
  update(camera: Vector3, share: number) {
    const count = this.fixed + Math.ceil((this.puffs.length - this.fixed) * share);
    if (count === this.lastCount && this.last.distanceToSquared(camera) < 9) return;
    this.last.copy(camera);
    this.lastCount = count;
    const d2 = (p: Puff) => (p.x - camera.x) ** 2 + (p.y - camera.y) ** 2 + (p.z - camera.z) ** 2;
    this.puffs.slice(0, count).sort((a, b) => d2(b) - d2(a)).forEach((p, i) => {
      this.data.set([p.x, p.y, p.z, p.size, p.cell, p.alpha, p.high, p.kind ?? 0], i * 8);
    });
    this.buffer.needsUpdate = true;
    this.mesh.geometry.instanceCount = count;
  }
}

/**
 * 云分三部分，明暗全部来自离线烘焙，运行时没有光线步进：
 *  1. 云海：不透明的起伏网格，团块高度、自阴影、谷底遮蔽都在贴图里，两种尺度叠加出近高远平的层次；
 *  2. 积云：体积云渲染成的面片，立在云海上打破轮廓，云下则环绕塔身；
 *  3. 薄云：从云下仰望时的一层半透明面片。
 */
export class Clouds {
  readonly group = new Group();
  private readonly sea: Mesh;
  private readonly sheet: Mesh;
  private readonly above: PuffField;
  private readonly below: PuffField;
  /** 只在有墨线的档位绘制：盖住云带背后的墨线，见 post.ts。 */
  private readonly mask: PuffField | null;
  private readonly shared;

  constructor(maps: CloudMaps, private readonly tier: Tier) {
    this.shared = {
      uSea: { value: maps.sea }, uA: { value: maps.puffA }, uB: { value: maps.puffB },
      uTime: { value: 0 }, uSun: { value: SUN_DIR }, uHead: { value: new Vector3() },
      /** 穿云程度，越大越白。 */
      uWhite: { value: 0 },
      /** 云海之上暗部偏暖（概念图 03），云下偏蓝（概念图 01 / 02）。 */
      uWarm: { value: 1 },
      /** 云海不透明度：云上为 1；塔顶高度的脚下云层随高度淡入。 */
      uSolid: { value: 1 },
    };
    this.sea = this.makeSea();
    this.sheet = this.makeSheet();
    const material = this.puffMaterial();
    const ribbon = this.ribbon();
    this.above = new PuffField([...ribbon, ...this.scatterAbove()], material, ribbon.length);
    this.below = new PuffField(this.scatterBelow(140), material);
    this.mask = tier.post && tier.ink ? new PuffField(ribbon, this.maskMaterial(material)) : null;
    if (this.mask) {
      this.mask.mesh.renderOrder = 900; // 所有半透明物体之后，不影响它们的深度测试
      this.group.add(this.mask.mesh);
    }
    this.group.add(this.sea, this.sheet, this.above.mesh, this.below.mesh);
  }

  private makeSea() {
    const material = new ShaderMaterial({
      uniforms: this.shared,
      vertexShader: /* glsl */ `
        uniform sampler2D uSea;
        uniform float uTime, uWarm;
        uniform vec3 uHead;
        varying vec3 vPos;
        ${SEA_SHAPE}
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          float dist = length(position.xz);
          float lod = clamp(log2(max(dist, 1.0) * 0.034) + 1.6, 1.6, 5.5);
          vec2 drift = vec2(uTime * 1.1, uTime * 0.45);
          float near = textureLod(uSea, (w.xz + drift) / 900.0, lod).r;
          float wide = textureLod(uSea, (w.xz + drift) / 3100.0 + 0.37, 5.0).r;
          w.y += (near * mix(64.0, 50.0, uWarm) * (1.0 - 0.35 * smoothstep(900.0, 3800.0, dist)) + wide * mix(120.0, 70.0, uWarm)) * mix(0.3, 1.0, uWarm); // 塔下那层压平，否则俯看像雪山
          vec2 swirl = vortex(w.xz, wide);
          w.y += uWarm * swirl.y * (swirl.x - 0.55) * 34.0;
          // 镜头附近压低云面，贴着云飞时不会钻进网格里
          w.y = min(w.y, uHead.y - 9.0 + dist * 0.16);
          vPos = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSea;
        uniform float uTime, uWhite, uSolid, uWarm;
        uniform vec3 uSun, uHead;
        varying vec3 vPos;
        ${PALETTE}
        ${SEA_SHAPE}
        void main() {
          vec2 drift = vec2(uTime * 1.1, uTime * 0.45);
          vec2 p = vPos.xz + drift;
          vec4 near = texture2D(uSea, p / 900.0, 1.8);
          vec4 wide = textureLod(uSea, p / 3100.0 + 0.37, 5.0);
          vec3 view = vPos - uHead;
          float dist = length(view);
          view /= max(dist, 1.0);
          // 500～1600 m 渐换成模糊的明暗，远处不剩碎斑，只看得见臂
          float light = mix(near.g, textureLod(uSea, p / 900.0, 4.0).g, smoothstep(500.0, 1600.0, dist)) * mix(0.75, 1.25, wide.g);
          float open = near.b;
          // 小一号的同类团块骑在大团上，花椰菜状的层次由它给（概念图 03）
          vec4 fine = texture2D(uSea, p / 171.0 + 0.21, 1.6);
          float curl = uWarm * (1.0 - smoothstep(500.0, 1500.0, dist));
          light = light * 0.72 + open * 0.36 - 0.02; // 受光与背光拉开，云海才有团块感
          light += curl * ((fine.g - 0.42) * 0.32 + (fine.b - 0.5) * 0.30);
          light = mix(light, smoothstep(0.16, 0.92, light), 0.9 * uWarm);
          // 团块之间的沟压暗、偏冷，亮面才有前后层次（概念图 03）
          float soft = textureLod(uSea, p / 900.0, 4.2).r;
          float gap = uWarm * (1.0 - smoothstep(0.16, 0.50, soft * 0.65 + near.r * 0.35));
          // 漩涡：臂脊提亮，沟谷压暗
          vec2 swirl = vortex(vPos.xz, wide.r);
          float groove = uWarm * swirl.y * (1.0 - smoothstep(0.15, 0.75, swirl.x));
          // 臂面整片受光、沟谷整片入影，碎斑才不会盖过旋臂的走向
          light = mix(light, mix(light * 0.12, max(light, 0.55) + 0.08, smoothstep(0.30, 0.68, swirl.x)), 0.8 * uWarm * swirl.y);
          gap = max(gap * (1.0 - 0.7 * swirl.y * swirl.x), groove);
          // 神殿投在云上的影子
          vec2 fall = (vPos.xz + uSun.xz / uSun.y * (${LOOKOUT_Y.toFixed(1)} - vPos.y)) / 66.0;
          light *= mix(1.0, mix(0.42, 1.0, smoothstep(0.72, 1.25, length(fall))), uWarm);
          vec3 col = cloudColor(light, 0.25 + 0.5 * wide.r) * mix(0.84, 1.0, smoothstep(0.1, 0.6, open));
          col *= mix(vec3(0.97, 0.98, 1.0), vec3(1.04, 0.94, 0.74), uWarm); // 云上午后暖光（概念图 03 的奶油金），塔顶偏白
          col *= mix(vec3(1.0), vec3(0.52, 0.50, 0.66), gap * (1.0 - 0.6 * smoothstep(700.0, 2600.0, dist)));
          // 逆光看去，薄的云顶透出金边
          float back = pow(max(dot(view, normalize(uSun * vec3(1.0, 0.35, 1.0))), 0.0), 3.0);
          col += vec3(0.95, 0.66, 0.34) * back * smoothstep(0.45, 0.85, near.r) * (1.0 - near.g) * 0.5;
          col = mix(col, vec3(1.02, 0.90, 0.70), smoothstep(900.0, 3400.0, dist) * 0.30);
          col = mix(col, HAZE, smoothstep(2600.0, 4800.0, dist));
          col = mix(col, vec3(1.15, 1.13, 1.08), uWhite * smoothstep(0.0, 70.0, dist));
          // 塔顶看下去，云谷处露出蓝色大地（概念图 02）
          float solid = mix(smoothstep(0.40, 0.80, near.r * 0.7 + wide.r * 0.7) * uSolid * 0.94, 1.0, uWarm);
          gl_FragColor = vec4(col, solid);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new Mesh(polarGrid(92, 136, 10, 4950), material);
    mesh.position.y = SEA_BASE;
    mesh.frustumCulled = false;
    mesh.renderOrder = 50;
    return mesh;
  }

  private puffMaterial() {
    return new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: this.shared,
      vertexShader: /* glsl */ `
        attribute vec4 aPlace, aLook;
        uniform sampler2D uSea;
        uniform vec3 uSun, uHead;
        uniform float uTime;
        varying vec2 vUv, vCellUv;
        varying vec3 vSun, vWorld;
        varying float vAlpha, vFlip, vGold;
        ${SEA_SHAPE}
        void main() {
          vGold = 1.0 - step(1.5, aLook.w) - step(aLook.w, 0.5);
          vec3 c = aPlace.xyz;
          if (aLook.w > 1.5) { // 漩涡臂上的云垛贴着云面
            vec2 drift = vec2(uTime * 1.1, uTime * 0.45);
            float wide = textureLod(uSea, (c.xz + drift) / 3100.0 + 0.37, 5.0).r;
            vec2 swirl = vortex(c.xz, wide);
            c.y += ${SEA_BASE.toFixed(1)} + textureLod(uSea, (c.xz + drift) / 900.0, 4.0).r * 50.0 + wide * 70.0 + swirl.y * (swirl.x - 0.55) * 34.0;
          }
          c.xz += vec2(sin(uTime * 0.013 + c.x), cos(uTime * 0.011 + c.z)) * aPlace.w * 0.05;
          vec3 f = normalize(uHead - c);
          vec3 r = normalize(cross(vec3(0.0, 1.0, 0.0), f));
          vec3 u = normalize(mix(vec3(0.0, 1.0, 0.0), cross(f, r), 0.75));
          vec3 w = c + (r * position.x + u * (position.y + 0.30)) * aPlace.w;
          vWorld = w;
          vUv = position.xy + 0.5;
          float cell = mod(aLook.x, 8.0);
          vFlip = step(7.5, aLook.x);
          vec2 q = vUv;
          if (vFlip > 0.5) q.x = 1.0 - q.x;
          vCellUv = (vec2(mod(cell, 4.0), floor(cell / 4.0)) + clamp(q, 0.004, 0.996)) / vec2(4.0, 2.0);
          vSun = vec3(dot(uSun, r), dot(uSun, u), dot(uSun, f));
          vAlpha = aLook.y * mix(1.0, smoothstep(185.0, 270.0, uHead.y), aLook.z);
          gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uA, uB;
        uniform vec3 uHead, uSun;
        uniform float uWhite, uWarm;
        varying vec2 vUv, vCellUv;
        varying vec3 vSun, vWorld;
        varying float vAlpha, vFlip, vGold;
        ${PALETTE}
        void main() {
          vec4 a = texture2D(uA, vCellUv);
          float dist = distance(vWorld, uHead);
          float alpha = a.a * vAlpha * smoothstep(mix(22.0, 5.0, vGold), mix(110.0, 16.0, vGold), dist) * (1.0 - uWhite * 0.9);
          if (alpha < 0.004) discard;
          vec3 b = texture2D(uB, vCellUv).rgb;
          float side = (vSun.x > 0.0) == (vFlip < 0.5) ? a.r : a.g;
          // 压低正面分量：正午顺光也保留侧光的体积感
          vec3 k = vSun * vSun * vec3(1.0, 1.0, 0.45);
          k /= k.x + k.y + k.z;
          float light = side * k.x + (vSun.y > 0.0 ? a.b : b.b) * k.y + (vSun.z > 0.0 ? b.r : b.g) * k.z;
          light = light * 0.86 + a.b * 0.16;
          light = smoothstep(mix(0.10, 0.20, uWarm), 1.02, light);
          // 积云的暗面映着天光，偏淡蓝紫；受光面是奶油白（概念图 02）
          vec3 col = mix(uWarm > 0.5 ? vec3(0.47, 0.355, 0.27) : vec3(0.44, 0.50, 0.68), mix(vec3(1.0, 0.80, 0.56), vec3(0.98, 0.72, 0.42), uWarm), smoothstep(0.0, 0.5, light));
          col = mix(col, LIGHT, smoothstep(0.3, 0.95, light));
          if (uWarm > 0.5) col *= vec3(1.04, 0.95, 0.76);
          // 云底落在云海的影子里，积云才立得起来
          col *= mix(mix(vec3(1.0), vec3(0.62, 0.55, 0.56), uWarm), vec3(1.0), smoothstep(0.12, 0.62, vUv.y));
          // 光穿过薄处：逆光时整圈透亮，侧光时朝阳一侧的边缘也泛出暖色
          float back = pow(max(-vSun.z, 0.0), 1.5) + 0.35 * side * k.x;
          col += vec3(1.25, 0.98, 0.66) * back * (1.0 - smoothstep(0.25, 0.95, a.a)) * 0.75;
          col = mix(col, uWarm > 0.5 ? vec3(0.95, 0.86, 0.74) : HAZE * 1.12, smoothstep(900.0, 4200.0, dist) * 0.55);
          col = mix(col, (col * 1.06 + 0.10) * vec3(1.16, 0.95, 0.54), vGold);
          gl_FragColor = vec4(col, alpha);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
  }

  private maskMaterial(puff: ShaderMaterial) {
    return new ShaderMaterial({
      transparent: true,
      colorWrite: false,
      uniforms: this.shared,
      vertexShader: puff.vertexShader,
      fragmentShader: /* glsl */ `
        uniform sampler2D uA;
        varying vec2 vCellUv;
        void main() {
          if (texture2D(uA, vCellUv).a < 0.45) discard;
          gl_FragDepth = 0.0;
        }`,
    });
  }

  /** 云带：主团沿曲线排成一条，粗细随机起伏；外侧再散一圈小团，把轮廓打碎。 */
  private ribbon() {
    const rnd = seeded(41), puffs: Puff[] = [], steps = 64;
    const curve = new CatmullRomCurve3(RIBBON.map(([a, d, y]) => new Vector3(-Math.sin((a * Math.PI) / 180) * d, LOOKOUT_Y + y, Math.cos((a * Math.PI) / 180) * d)));
    const add = (p: Vector3, size: number, alpha: number) => puffs.push({ x: p.x, y: p.y - size * 0.3, z: p.z, size, cell: Math.floor(rnd() * 16), alpha, high: 0, kind: 1 });
    for (let i = 0; i <= steps; i++) {
      const u = i / steps, k = Math.min(Math.floor(u * (RIBBON.length - 1)), RIBBON.length - 2), f = u * (RIBBON.length - 1) - k;
      const p = curve.getPoint(u), wide = (RIBBON[k][3] * (1 - f) + RIBBON[k + 1][3] * f) * (0.8 + rnd() * 0.6);
      const off = (r: number) => p.clone().add(new Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5).multiplyScalar(2 * r));
      add(off(wide * 0.12), wide * 2.0, 1);
      add(off(wide * 0.55), wide * (0.7 + rnd() * 0.6), 0.95);
      if (i % 3 === 0) add(off(wide * 0.95), wide * (0.4 + rnd() * 0.4), 0.7);
    }
    return puffs;
  }

  /** 云上：漩涡臂上的小云垛、天际云墙、碗底附近的几缕薄云。交错排列，低档截取前若干朵时三类都有。 */
  private scatterAbove() {
    const rnd = seeded(17), arms: Puff[] = [], rest: Puff[] = [];
    const cell = () => Math.floor(rnd() * 16);
    // 沿臂按距离的固定比例取点，近密远疏；云垛面片约 32～490 m，近小远大，近处太高会挡住后面的沟谷
    for (let arm = 0; arm < ARMS; arm++) {
      for (let d = 105; d < 2600; d *= 1.0138) {
        const a = (arm * 2 * Math.PI) / ARMS + TWIST * Math.log(d / 100) + (rnd() - 0.5) * 0.12, out = d * (1 + (rnd() - 0.5) * 0.13);
        const size = (34.0 + out * 0.12) * (0.7 + rnd() * 0.65);
        arms.push({ x: Math.cos(a) * out, y: -size * 0.16, z: Math.sin(a) * out, size, cell: cell(), alpha: 1, high: 0, kind: 2 });
      }
    }
    for (let i = 0; i < 70; i++) {
      const a = i * 2.39996 + rnd() * 0.9;
      const [d, size, y, alpha] = i % 3 ? [1900 + rnd() * 2200, 260 + rnd() * 380, SEA_BASE + 84, 1] : [84 + rnd() * 60, 40 + rnd() * 34, 508 + rnd() * 30, 0.85];
      rest.push({ x: Math.cos(a) * d, y, z: Math.sin(a) * d, size, cell: cell(), alpha, high: 0 });
    }
    // 打乱后按比例交错，截取任意前段时各臂都均匀变疏
    for (let i = arms.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arms[i], arms[j]] = [arms[j], arms[i]];
    }
    const total = arms.length + rest.length;
    return Array.from({ length: total }, (_, i) => (Math.floor(((i + 1) * rest.length) / total) > Math.floor((i * rest.length) / total) ? rest.shift()! : arms.shift()!));
  }

  /** 云下：天际积云、绕塔云朵，以及只在塔顶高度出现的脚下云层。 */
  private scatterBelow(count: number) {
    const rnd = seeded(23);
    return Array.from({ length: count }, (_, i): Puff => {
      const kind = i % 6, a = rnd() * Math.PI * 2;
      const [d, size, y, high] = kind < 2 ? [1100 + rnd() * 1500, 420 + rnd() * 620, 60 + rnd() * 90, 0]
        : kind === 2 ? [190 + rnd() * 620, 70 + rnd() * 120, 200 + rnd() * 120, 0]
          : this.floor(rnd() ** 1.4 * 1250, rnd);
      return { x: Math.cos(a) * d, y, z: Math.sin(a) * d, size, cell: Math.floor(rnd() * 16), alpha: 1, high };
    });
  }

  /** 塔顶脚下的云层：越远越大，云顶低于观景台。 */
  private floor(out: number, rnd: () => number) {
    const size = 75 + out * 0.17 + rnd() * 70;
    return [80 + out, size, 250 - size * 0.62 - rnd() * 60, 1];
  }

  private makeSheet() {
    const material = new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: DoubleSide,
      uniforms: this.shared,
      vertexShader: /* glsl */ `
        varying vec3 vPos;
        void main() {
          vec4 w = modelMatrix * vec4(position, 1.0);
          vPos = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uSea;
        uniform float uTime;
        uniform vec3 uHead;
        varying vec3 vPos;
        void main() {
          vec2 w = vec2(uTime * 1.6, uTime * 0.7);
          float n = texture2D(uSea, (vPos.xz + w) / 2300.0).a * 0.62 + texture2D(uSea, (vPos.xz - w * 0.6) / 620.0 + 0.37).a * 0.38;
          float dist = distance(vPos, uHead);
          float a = smoothstep(0.53, 0.68, n) * 0.6;
          a *= smoothstep(1.0, 16.0, abs(uHead.y - vPos.y)) * (1.0 - smoothstep(1500.0, 3600.0, dist));
          if (a < 0.004) discard;
          gl_FragColor = vec4(mix(vec3(1.25, 1.22, 1.15), vec3(0.72, 0.78, 0.92), smoothstep(0.6, 0.8, n)), a);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const mesh = new Mesh(new CircleGeometry(4200, 64).rotateX(-Math.PI / 2), material);
    mesh.position.y = CLOUD_Y - CLOUD_HALF;
    mesh.renderOrder = 150;
    return mesh;
  }

  /** 相机处于云层内部的程度（0..1），用于白雾与闪白。 */
  static density(y: number) {
    const d = (y - CLOUD_Y) / CLOUD_HALF;
    return Math.exp(-d * d * 1.3);
  }

  update(time: number, camera: Vector3, high: boolean) {
    // 塔顶高度也铺一层较低的云海；只在 High 档，且低于云层时完全不画
    const deck = high ? 1 : this.tier.ibl ? smoothstep(222, 288, camera.y) : 0;
    this.above.mesh.visible = high;
    if (this.mask) {
      this.mask.mesh.visible = high;
      if (high) this.mask.update(camera, 1);
    }
    this.sea.visible = deck > 0;
    this.shared.uSolid.value = deck;
    this.sea.position.y = high ? SEA_BASE : DECK_SEA_BASE;
    // 不透明时在天空之前画，被它遮住的天空不着色；半透明时必须在天空之后
    this.sea.renderOrder = high ? 50 : 140;
    (this.sea.material as ShaderMaterial).transparent = !high;
    this.sheet.visible = this.below.mesh.visible = !high;
    this.sea.position.x = camera.x;
    this.sea.position.z = camera.z;
    (high ? this.above : this.below).update(camera, this.tier.puffs);
    this.shared.uWarm.value = +high;
    this.shared.uTime.value = time;
    this.shared.uHead.value.copy(camera);
    this.shared.uWhite.value = smoothstep(0, 0.8, Clouds.density(camera.y));
  }
}
