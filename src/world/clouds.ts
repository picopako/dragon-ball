import {
  BufferAttribute, BufferGeometry, CatmullRomCurve3, CircleGeometry, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, Group, InstancedBufferGeometry,
  InstancedInterleavedBuffer, InterleavedBufferAttribute, Mesh, ShaderMaterial, Vector3,
} from 'three';
import { CLOUD_HALF, CLOUD_Y, LOOKOUT_Y, SUN_DIR } from '../core/config';
import type { FrustumSet } from '../core/cull';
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

/**
 * puff_a.ktx2（4×2 共 8 格）实测非零透明度像素的保守紧致凸八边形（外扩 6 纹素安全余量，逆时针序）。
 * 平均面积仅为原正方形面片的 43.1%，在零裁剪任何云体像素的前提下直接省去 56.9% 的透明空白光栅化与纹理采样。
 */
const PUFF_HULL_GLSL = /* glsl */ `
  const vec2 PUFF_HULL[64] = vec2[64](
    vec2(0.4251, -0.3067), vec2(0.4251, -0.0194), vec2(0.0802, 0.3255), vec2(-0.1993, 0.3255), vec2(-0.4641, 0.0606), vec2(-0.4641, -0.2989), vec2(-0.3770, -0.3860), vec2(0.3458, -0.3860),
    vec2(0.3860, -0.3067), vec2(0.3860, 0.1915), vec2(0.1075, 0.4700), vec2(-0.0977, 0.4700), vec2(-0.3724, 0.1954), vec2(-0.3724, -0.3204), vec2(-0.3145, -0.3782), vec2(0.3145, -0.3782),
    vec2(0.4641, -0.3145), vec2(0.4641, -0.1620), vec2(0.2266, 0.0755), vec2(-0.2032, 0.0755), vec2(-0.4485, -0.1698), vec2(-0.4485, -0.3067), vec2(-0.3731, -0.3821), vec2(0.3966, -0.3821),
    vec2(0.4251, -0.2911), vec2(0.4251, 0.0724), vec2(0.1446, 0.3528), vec2(-0.1700, 0.3528), vec2(-0.4700, 0.0528), vec2(-0.4700, -0.2794), vec2(-0.3712, -0.3782), vec2(0.3380, -0.3782),
    vec2(0.3938, -0.3087), vec2(0.3938, -0.0937), vec2(0.1036, 0.1966), vec2(-0.0118, 0.1966), vec2(-0.3333, -0.1249), vec2(-0.3333, -0.3048), vec2(-0.2599, -0.3782), vec2(0.3243, -0.3782),
    vec2(0.4563, -0.2989), vec2(0.4563, -0.2265), vec2(0.1817, 0.0481), vec2(-0.1466, 0.0481), vec2(-0.4095, -0.2148), vec2(-0.4095, -0.3067), vec2(-0.3321, -0.3841), vec2(0.3712, -0.3841),
    vec2(0.4173, -0.2833), vec2(0.4173, 0.1056), vec2(0.0802, 0.4427), vec2(-0.1427, 0.4427), vec2(-0.3860, 0.1993), vec2(-0.3860, -0.3067), vec2(-0.3145, -0.3782), vec2(0.3224, -0.3782),
    vec2(0.3645, -0.3087), vec2(0.3645, -0.1230), vec2(0.2130, 0.0286), vec2(-0.1876, 0.0286), vec2(-0.3313, -0.1151), vec2(-0.3313, -0.3087), vec2(-0.2579, -0.3821), vec2(0.2911, -0.3821)
  );`;

const SEA_SECTORS = 8;

interface SeaMesh extends Mesh<BufferGeometry, ShaderMaterial> {
  _multiDrawStarts: Int32Array;
  _multiDrawCounts: Int32Array;
  _multiDrawCount: number;
  sectorBoxes: Float32Array; // [minX, minZ, maxX, maxZ] * 8
  sectorStarts: Int32Array;
  sectorCounts: Int32Array;
  bytesPerIndex: number;
}

/** 以镜头为中心的极坐标网格：按方位角分成 8 个 45° 扇区，剔除镜头背后的扇区后用 WEBGL_multi_draw 一次画完。 */
function segmentedPolarGrid(rings: number, segments: number, inner: number, outer: number) {
  const position = [0, 0, 0];
  for (let j = 0; j < rings; j++) {
    const r = inner * (outer / inner) ** (j / (rings - 1));
    for (let i = 0; i < segments; i++) {
      const a = ((i + (j % 2) * 0.5) / segments) * Math.PI * 2;
      position.push(Math.cos(a) * r, 0, Math.sin(a) * r);
    }
  }

  const sectorTris: number[][] = Array.from({ length: SEA_SECTORS }, () => []);
  const sectorBoxes = new Float32Array(SEA_SECTORS * 4);
  for (let s = 0; s < SEA_SECTORS; s++) {
    sectorBoxes[s * 4] = sectorBoxes[s * 4 + 1] = Infinity;
    sectorBoxes[s * 4 + 2] = sectorBoxes[s * 4 + 3] = -Infinity;
  }

  const expand = (s: number, vi: number) => {
    const x = position[vi * 3], z = position[vi * 3 + 2];
    const o = s * 4;
    if (x < sectorBoxes[o]) sectorBoxes[o] = x;
    if (z < sectorBoxes[o + 1]) sectorBoxes[o + 1] = z;
    if (x > sectorBoxes[o + 2]) sectorBoxes[o + 2] = x;
    if (z > sectorBoxes[o + 3]) sectorBoxes[o + 3] = z;
  };
  const pushTri = (s: number, a: number, b: number, c: number) => {
    sectorTris[s].push(a, b, c);
    expand(s, a); expand(s, b); expand(s, c);
  };

  for (let i = 0; i < segments; i++) {
    const s = Math.min(SEA_SECTORS - 1, Math.floor((i / segments) * SEA_SECTORS));
    pushTri(s, 0, 1 + ((i + 1) % segments), 1 + i);
  }
  for (let j = 0; j < rings - 1; j++) {
    for (let i = 0; i < segments; i++) {
      const s = Math.min(SEA_SECTORS - 1, Math.floor((i / segments) * SEA_SECTORS));
      const n = (i + 1) % segments, a = 1 + j * segments, b = a + segments;
      pushTri(s, a + i, a + n, b + i);
      pushTri(s, a + n, b + n, b + i);
    }
  }

  const totalIndices = sectorTris.reduce((n, l) => n + l.length, 0);
  const use32 = position.length / 3 > 65535;
  const indices = use32 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);
  const bytesPerIndex = use32 ? 4 : 2;
  const sectorStarts = new Int32Array(SEA_SECTORS);
  const sectorCounts = new Int32Array(SEA_SECTORS);

  let cursor = 0;
  for (let s = 0; s < SEA_SECTORS; s++) {
    const list = sectorTris[s];
    sectorStarts[s] = cursor * bytesPerIndex;
    sectorCounts[s] = list.length;
    indices.set(list, cursor);
    cursor += list.length;
  }

  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(position, 3));
  g.setIndex(new BufferAttribute(indices, 1));
  return { geometry: g, sectorBoxes, sectorStarts, sectorCounts, bytesPerIndex, totalIndices };
}

/** 环绕碗体的筋斗云带（概念图 03）：从正前方向左量的角度°、离中心距离、相对平台的高度、粗细（米）。左前沿起，绕过碗身，翻上正前沿。 */
const RIBBON = [
  [58, 60, 0.6, 1.3], [61, 65, -0.5, 2.2], [59, 69, -3, 3.2], [52, 71, -6.5, 4.0], [43, 71, -9.5, 4.5], [33, 70, -11, 4.6],
  [23, 69, -10.5, 4.4], [15, 68.5, -8, 4.0], [10, 67.5, -4.5, 3.4], [8, 65.5, -0.5, 2.8], [10, 62.5, 2.2, 2.1], [14, 59.5, 2.8, 1.3],
] as const;

interface Puff { x: number; y: number; z: number; size: number; cell: number; alpha: number; /** 1 = 只在塔顶高度附近出现 */ high: number; /** 0 普通积云；1 筋斗云带：偏金色，离得近也不淡出；2 漩涡臂：y 相对云面 */ kind?: number }

/** 一组朝向镜头的积云面片：六向光照贴图按太阳方向混合，精确视锥裁剪后由远及近零分配排序绘制。 */
class PuffField {
  readonly mesh: Mesh<InstancedBufferGeometry, ShaderMaterial>;
  private readonly raw: Float32Array;     // 扁平原始数据 [x, y, z, size, cell, alpha, high, kind] * N
  private readonly spheres: Float32Array; // 预计算保守包围球 [cx, cy, cz, radius] * N
  private readonly data: Float32Array;
  private readonly buffer: InstancedInterleavedBuffer;
  private readonly visIdx: Int32Array;
  private readonly visDist: Float32Array;
  private readonly total: number;
  private lastEx = Infinity;
  private lastEy = 0;
  private lastEz = 0;
  private lastNx = 0;
  private lastNy = 0;
  private lastNz = 0;
  private lastLimit = -1;
  private lastHigh = false;
  private lastHidden = false;

  /** @param fixed 排在最前的几朵不随档位减少 */
  constructor(puffs: Puff[], material: ShaderMaterial, private readonly fixed = 0) {
    this.total = puffs.length;
    this.raw = new Float32Array(this.total * 8);
    this.spheres = new Float32Array(this.total * 4);
    this.visIdx = new Int32Array(this.total);
    this.visDist = new Float32Array(this.total);

    for (let i = 0; i < this.total; i++) {
      const p = puffs[i], kind = p.kind ?? 0;
      const o = i * 8;
      this.raw[o] = p.x; this.raw[o + 1] = p.y; this.raw[o + 2] = p.z; this.raw[o + 3] = p.size;
      this.raw[o + 4] = p.cell; this.raw[o + 5] = p.alpha; this.raw[o + 6] = p.high; this.raw[o + 7] = kind;
      // 漩涡臂积云（kind==2）在顶点着色器里会加上云海高度（SEA_BASE + [-20, 150]），包围球须包住完整起伏与飘移范围
      const cy = kind === 2 ? p.y + SEA_BASE + 65 + p.size * 0.3 : p.y + p.size * 0.3;
      const r = kind === 2 ? p.size * 1.15 + 135 : p.size * 1.15;
      const so = i * 4;
      this.spheres[so] = p.x; this.spheres[so + 1] = cy; this.spheres[so + 2] = p.z; this.spheres[so + 3] = r;
    }

    const g = new InstancedBufferGeometry();
    // 8 顶点凸多边形面片（6 个三角形组成的三角扇），顶点实际坐标在着色器里按各自图集子格查 PUFF_HULL
    g.setAttribute('aCorner', new Float32BufferAttribute([0, 1, 2, 3, 4, 5, 6, 7], 1));
    g.setAttribute('position', new Float32BufferAttribute(new Float32Array(8 * 3), 3));
    g.setIndex([0, 1, 2, 0, 2, 3, 0, 3, 4, 0, 4, 5, 0, 5, 6, 0, 6, 7]);
    this.data = new Float32Array(this.total * 8);
    this.data.set(this.raw);
    this.buffer = new InstancedInterleavedBuffer(this.data, 8, 1).setUsage(DynamicDrawUsage) as InstancedInterleavedBuffer;
    g.setAttribute('aPlace', new InterleavedBufferAttribute(this.buffer, 4, 0));
    g.setAttribute('aLook', new InterleavedBufferAttribute(this.buffer, 4, 4));
    g.instanceCount = this.total;
    this.mesh = new Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 200; // 天空之后，叠在云海与远景之上
  }

  /** 按回差阈值筛选视锥内积云并由远及近排序：仅在镜头位移 ≥ 2 m 或转角 ≥ 5.7° 时重传实例缓冲，避免每帧 bufferSubData 开销。 */
  cull(frustum: FrustumSet, share: number, uWhite: number, headY: number) {
    const hidden = 1.0 - uWhite * 0.9 < 0.004;
    if (hidden) {
      this.mesh.geometry.instanceCount = 0;
      this.lastHidden = true;
      return;
    }
    const limit = this.fixed + Math.ceil((this.total - this.fixed) * share);
    const ex = frustum.cx, ey = frustum.cy, ez = frustum.cz;
    const showHigh = headY > 185.0;
    // 取近裁剪面（plane 5）的法线即相机前向单位向量
    const nx = frustum.planes[20], ny = frustum.planes[21], nz = frustum.planes[22];
    const move2 = (ex - this.lastEx) ** 2 + (ey - this.lastEy) ** 2 + (ez - this.lastEz) ** 2;
    const cosTurn = nx * this.lastNx + ny * this.lastNy + nz * this.lastNz;
    if (!this.lastHidden && limit === this.lastLimit && showHigh === this.lastHigh && move2 < 4.0 && cosTurn > 0.995) {
      return;
    }
    this.lastHidden = false;
    this.lastEx = ex; this.lastEy = ey; this.lastEz = ez;
    this.lastNx = nx; this.lastNy = ny; this.lastNz = nz;
    this.lastLimit = limit;
    this.lastHigh = showHigh;

    const { raw, spheres, visIdx, visDist, data } = this;
    let n = 0;
    for (let i = 0; i < limit; i++) {
      const ro = i * 8;
      if (raw[ro + 6] > 0.5 && !showHigh) continue;
      const so = i * 4;
      const sx = spheres[so], sy = spheres[so + 1], sz = spheres[so + 2], sr = spheres[so + 3];
      const dx = sx - ex, dy = sy - ey, dz = sz - ez;
      const d2 = dx * dx + dy * dy + dz * dz;
      const kind = raw[ro + 7];
      if (kind !== 1 && d2 + 1e-3 < Math.max(0, 19.5 - sr) ** 2) continue;
      const pad = 2.5 + Math.sqrt(d2) * 0.14;
      if (!frustum.intersectsSphere(sx, sy, sz, sr + pad)) continue;

      const pdx = raw[ro] - ex, pdy = raw[ro + 1] - ey, pdz = raw[ro + 2] - ez;
      visIdx[n] = i;
      visDist[n] = pdx * pdx + pdy * pdy + pdz * pdz;
      n++;
    }

    // 零分配原地快速排序（按距离从远到近：visDist 降序）
    if (n > 1) sortDescending(visIdx, visDist, 0, n - 1);

    for (let k = 0; k < n; k++) {
      const from = visIdx[k] * 8, to = k * 8;
      data[to] = raw[from]; data[to + 1] = raw[from + 1]; data[to + 2] = raw[from + 2]; data[to + 3] = raw[from + 3];
      data[to + 4] = raw[from + 4]; data[to + 5] = raw[from + 5]; data[to + 6] = raw[from + 6]; data[to + 7] = raw[from + 7];
    }

    this.mesh.geometry.instanceCount = n;
    if (n > 0) {
      this.buffer.clearUpdateRanges();
      this.buffer.addUpdateRange(0, n * 8);
      this.buffer.needsUpdate = true;
    }
  }
}

function sortDescending(idx: Int32Array, key: Float32Array, lo: number, hi: number) {
  while (hi - lo > 16) {
    const mid = (lo + hi) >> 1;
    const pivot = key[mid];
    let i = lo, j = hi;
    while (i <= j) {
      while (key[i] > pivot) i++;
      while (key[j] < pivot) j--;
      if (i <= j) {
        const tk = key[i]; key[i] = key[j]; key[j] = tk;
        const ti = idx[i]; idx[i] = idx[j]; idx[j] = ti;
        i++; j--;
      }
    }
    if (j - lo < hi - i) {
      if (lo < j) sortDescending(idx, key, lo, j);
      lo = i;
    } else {
      if (i < hi) sortDescending(idx, key, i, hi);
      hi = j;
    }
  }
  for (let i = lo + 1; i <= hi; i++) {
    const k = key[i], id = idx[i];
    let j = i - 1;
    while (j >= lo && key[j] < k) {
      key[j + 1] = key[j];
      idx[j + 1] = idx[j];
      j--;
    }
    key[j + 1] = k;
    idx[j + 1] = id;
  }
}

/**
 * 云分三部分，明暗全部来自离线烘焙，运行时没有光线步进：
 *  1. 云海：不透明的起伏网格，8 扇区视锥剔除 + WEBGL_multi_draw 单次绘制；
 *  2. 积云：按子格紧致八边形裁剪后的面片，精确视锥剔除掉镜头外 ~70% 的云团；
 *  3. 薄云：从云下仰望时的一层半透明面片。
 */
export class Clouds {
  readonly group = new Group();
  private readonly sea: SeaMesh;
  private readonly sheet: Mesh;
  private readonly above: PuffField;
  private readonly below: PuffField;
  /** 只在有墨线的档位绘制：盖住云带背后的墨线，见 post.ts。 */
  private readonly mask: PuffField | null;
  private readonly shared;
  private high = true;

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
    this.mask = tier.post && tier.ink ? new PuffField(ribbon, this.maskMaterial(material), ribbon.length) : null;
    if (this.mask) {
      this.mask.mesh.renderOrder = 900; // 所有半透明物体之后，不影响它们的深度测试
      this.group.add(this.mask.mesh);
    }
    this.group.add(this.sea, this.sheet, this.above.mesh, this.below.mesh);
  }

  private makeSea(): SeaMesh {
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
          vec2 fineCoord = p / 171.0 + 0.21;
          // 在分支外算好导数，供 1500 m 内高频细节采样使用（2^1.6 ≈ 3.031433，等价于原 bias 1.6）
          vec2 fineDx = dFdx(fineCoord) * 3.031433, fineDy = dFdy(fineCoord) * 3.031433;
          vec3 view = vPos - uHead;
          float dist = length(view);
          if (dist >= 4800.0 && uWarm >= 1.0 && uWhite <= 0.0) {
            gl_FragColor = vec4(HAZE, 1.0);
          } else {
            vec4 near = texture2D(uSea, p / 900.0, 1.8);
            vec4 wide = textureLod(uSea, p / 3100.0 + 0.37, 5.0);
            view /= max(dist, 1.0);
            // 500～1600 m 渐换成模糊的明暗，远处不剩碎斑，只看得见臂
            float light = mix(near.g, textureLod(uSea, p / 900.0, 4.0).g, smoothstep(500.0, 1600.0, dist)) * mix(0.75, 1.25, wide.g);
            float open = near.b;
            float curl = uWarm * (1.0 - smoothstep(500.0, 1500.0, dist));
            light = light * 0.72 + open * 0.36 - 0.02;
            // 1500 m 外或塔下云海（uWarm==0）curl 恒为 0，省去整次高频纹理读取
            if (curl > 0.0) {
              vec4 fine = textureGrad(uSea, fineCoord, fineDx, fineDy);
              light += curl * ((fine.g - 0.42) * 0.32 + (fine.b - 0.5) * 0.30);
            }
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
            col *= mix(vec3(0.97, 0.98, 1.0), vec3(1.04, 0.94, 0.74), uWarm);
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
          }
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const { geometry, sectorBoxes, sectorStarts, sectorCounts, bytesPerIndex, totalIndices } = segmentedPolarGrid(92, 136, 10, 4950);
    const starts = new Int32Array(SEA_SECTORS), counts = new Int32Array(SEA_SECTORS);
    starts[0] = 0;
    counts[0] = totalIndices;
    const mesh = Object.assign(new Mesh(geometry, material), {
      _multiDrawStarts: starts,
      _multiDrawCounts: counts,
      _multiDrawCount: 1,
      sectorBoxes,
      sectorStarts,
      sectorCounts,
      bytesPerIndex,
    }) as SeaMesh;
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
        attribute float aCorner;
        attribute vec4 aPlace, aLook;
        uniform sampler2D uSea;
        uniform vec3 uSun, uHead;
        uniform float uTime;
        varying vec2 vUv, vCellUv;
        varying vec3 vSun, vWorld;
        varying float vAlpha, vFlip, vGold;
        ${SEA_SHAPE}
        ${PUFF_HULL_GLSL}
        void main() {
          vGold = 1.0 - step(1.5, aLook.w) - step(aLook.w, 0.5);
          float cell = mod(aLook.x, 8.0);
          vFlip = step(7.5, aLook.x);
          int corner = vFlip > 0.5 ? (7 - int(aCorner + 0.5)) : int(aCorner + 0.5);
          vec2 hull = PUFF_HULL[int(cell + 0.5) * 8 + corner];
          if (vFlip > 0.5) hull.x = -hull.x;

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
          vec3 w = c + (r * hull.x + u * (hull.y + 0.30)) * aPlace.w;
          vWorld = w;
          vUv = hull + 0.5;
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
    for (let i = arms.length - 1; i > 0; i--) {
      const j = Math.floor(rnd() * (i + 1));
      [arms[i], arms[j]] = [arms[j], arms[i]];
    }
    const total = arms.length + rest.length;
    return Array.from({ length: total }, (_, i) => (Math.floor(((i + 1) * rest.length) / total) > Math.floor((i * rest.length) / total) ? (rest.shift() ?? arms.shift()!) : (arms.shift() ?? rest.shift()!)));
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
    this.high = high;
    const deck = high ? 1 : this.tier.ibl ? smoothstep(222, 288, camera.y) : 0;
    this.above.mesh.visible = high;
    if (this.mask) this.mask.mesh.visible = high;
    this.sea.visible = deck > 0;
    this.shared.uSolid.value = deck;
    this.sea.position.y = high ? SEA_BASE : DECK_SEA_BASE;
    this.sea.renderOrder = high ? 50 : 140;
    (this.sea.material as ShaderMaterial).transparent = !high;
    this.sheet.visible = this.below.mesh.visible = !high;
    this.sea.position.x = camera.x;
    this.sea.position.z = camera.z;
    this.shared.uWarm.value = +high;
    this.shared.uTime.value = time;
    this.shared.uHead.value.copy(camera);
    this.shared.uWhite.value = smoothstep(0, 0.8, Clouds.density(camera.y));
  }

  /** 在每次实际绘制前按当前相机（单眼或双眼并集视锥）剔除镜头外的云海扇区与积云面片。 */
  cullRender(frustum: FrustumSet) {
    const { sea, high } = this;
    if (sea.visible) {
      const sx = sea.position.x, sy = sea.position.y, sz = sea.position.z;
      const minY = Math.min(sy - 30, frustum.cy - 15), maxY = sy + 170;
      const { sectorBoxes, sectorStarts, sectorCounts, _multiDrawStarts: starts, _multiDrawCounts: counts, bytesPerIndex } = sea;
      let out = 0;
      for (let s = 0; s < SEA_SECTORS; s++) {
        const o = s * 4;
        if (!frustum.intersectsBox(sx + sectorBoxes[o], minY, sz + sectorBoxes[o + 1], sx + sectorBoxes[o + 2], maxY, sz + sectorBoxes[o + 3])) {
          continue;
        }
        const st = sectorStarts[s], ct = sectorCounts[s];
        if (out > 0 && starts[out - 1] + counts[out - 1] * bytesPerIndex === st) counts[out - 1] += ct;
        else {
          starts[out] = st;
          counts[out] = ct;
          out++;
        }
      }
      sea._multiDrawCount = out;
    }

    const uWhite = this.shared.uWhite.value;
    const headY = this.shared.uHead.value.y;
    if (high) {
      this.above.cull(frustum, this.tier.puffs, uWhite, headY);
      if (this.mask?.mesh.visible) this.mask.cull(frustum, 1, uWhite, headY);
    } else {
      this.below.cull(frustum, this.tier.puffs, uWhite, headY);
    }
  }
}
