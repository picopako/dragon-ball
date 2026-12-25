import {
  CircleGeometry, Color, DataTexture, DoubleSide, Group, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, Matrix4,
  Mesh, MeshLambertMaterial, Quaternion, RepeatWrapping, RGFormat, ShaderMaterial, Vector3,
} from 'three';
import { CLOUD_HALF, CLOUD_Y, SUN_DIR } from '../core/config';
import { clamp, seeded, smoothstep } from '../core/math';
import { TIERS, type Tier } from '../core/quality';

/**
 * 可平铺的云贴图：R 为厚度，G 为朝阳方向的坡度（受光）。
 * 受光预先算好，片元里只需两次采样。
 */
function cloudTexture(size = 512) {
  const rnd = seeded(42);
  const field = new Float32Array(size * size);
  for (const [cells, amp] of [[4, 0.36], [8, 0.27], [16, 0.18], [32, 0.1], [64, 0.06], [128, 0.03]]) {
    const grid = Float32Array.from({ length: cells * cells }, rnd);
    for (let y = 0; y < size; y++) {
      const gy = (y / size) * cells, iy = Math.floor(gy), sy = smoothstep(0, 1, gy - iy);
      const a = iy * cells, b = ((iy + 1) % cells) * cells;
      for (let x = 0; x < size; x++) {
        const gx = (x / size) * cells, ix = Math.floor(gx), sx = smoothstep(0, 1, gx - ix), jx = (ix + 1) % cells;
        const top = grid[a + ix] * (1 - sx) + grid[a + jx] * sx;
        const low = grid[b + ix] * (1 - sx) + grid[b + jx] * sx;
        field[y * size + x] += amp * (top * (1 - sy) + low * sy);
      }
    }
  }
  const data = new Uint8Array(size * size * 2);
  const dx = Math.round(SUN_DIR.x * 14), dy = Math.round(SUN_DIR.z * 14), wrap = size - 1;
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const v = field[y * size + x];
      const toward = field[((y + dy) & wrap) * size + ((x + dx) & wrap)];
      data[(y * size + x) * 2] = clamp(v * 255, 0, 255);
      data[(y * size + x) * 2 + 1] = clamp((0.5 + (v - toward) * 2.4) * 255, 0, 255);
    }
  }
  const tex = new DataTexture(data, size, size, RGFormat);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

/**
 * 云只用少量大面片加着色器，不用粒子：
 *  1. 一到三层噪声云板，构成一望无际的云海；
 *  2. Blender 生成的积云网格，提供近景体积与剪影。
 * 层数与数量随画质档位变化，降档时实时减少。
 */
export class Clouds {
  readonly group = new Group();
  private readonly sheets: Mesh[] = [];
  private readonly puffs: InstancedMesh[] = [];
  private readonly shared = {
    uNoise: { value: cloudTexture() },
    uTime: { value: 0 },
    /** 0=从下方看（疏朗），1=从上方看（厚实云海）。 */
    uCover: { value: 1 },
    uHaze: { value: new Color('#cfe5f2') },
  };

  constructor(models: Group, private readonly tier: Tier) {
    this.addSheets(tier.sheets);
    this.addCumulus(models, TIERS.high.cumulus);
  }

  private addSheets(count: number) {
    const geometry = new CircleGeometry(4800, 64).rotateX(-Math.PI / 2);
    for (let i = 0; i < count; i++) {
      const t = count > 1 ? i / (count - 1) : 0.35;
      const material = new ShaderMaterial({
        transparent: true,
        depthWrite: false,
        side: DoubleSide,
        uniforms: { ...this.shared, uLayer: { value: t } },
        vertexShader: /* glsl */ `
          varying vec3 vPos;
          void main() {
            vec4 w = modelMatrix * vec4(position, 1.0);
            vPos = w.xyz;
            gl_Position = projectionMatrix * viewMatrix * w;
          }`,
        fragmentShader: /* glsl */ `
          uniform sampler2D uNoise;
          uniform float uTime, uCover, uLayer;
          uniform vec3 uHaze;
          varying vec3 vPos;
          void main() {
            vec2 w = vec2(uTime * 1.6, uTime * 0.7);
            vec2 big = texture2D(uNoise, (vPos.xz + w) / 1900.0 + uLayer * 0.31).rg;
            vec2 small = texture2D(uNoise, (vPos.xz - w * 0.6) / 420.0 + 0.37).rg;
            float dist = distance(vPos, cameraPosition);
            float n = big.r * 0.64 + small.r * 0.36;
            // 越高的云板越稀疏，叠起来形成隆起的云顶
            float th = mix(0.56, mix(0.22, 0.50, uLayer), uCover);
            float a = smoothstep(th, th + 0.16, n);
            a *= mix(0.42, mix(1.0, 0.8, uLayer), uCover);
            // 靠近相机所在高度的云板淡出，避免穿越时出现硬切线
            a *= smoothstep(1.0, 16.0, abs(cameraPosition.y - vPos.y));
            a *= 1.0 - smoothstep(3600.0, 4700.0, dist);
            if (a < 0.004) discard;
            // 预存的坡度给出受光面，低洼处透出蓝灰阴影
            float lit = clamp((big.g - 0.5) * 1.5 + (small.g - 0.5) * 0.9 + 0.42 + uLayer * 0.4, 0.0, 1.0);
            lit *= mix(0.72, 1.0, smoothstep(0.30, 0.62, n));
            vec3 col = mix(vec3(0.33, 0.48, 0.74), vec3(0.98, 0.93, 0.83), lit);
            col = mix(col, uHaze, smoothstep(900.0, 4200.0, dist) * 0.8);
            gl_FragColor = vec4(col, a);
            #include <tonemapping_fragment>
            #include <colorspace_fragment>
          }`,
      });
      const mesh = new Mesh(geometry, material);
      mesh.position.y = CLOUD_Y - CLOUD_HALF + t * CLOUD_HALF * 1.7;
      mesh.renderOrder = 1 + i;
      this.sheets.push(mesh);
      this.group.add(mesh);
    }
  }

  private addCumulus(models: Group, count: number) {
    const sources: Mesh[] = [];
    models.traverse((o) => { if (o instanceof Mesh) sources.push(o); });
    const rnd = seeded(17);
    const material = new MeshLambertMaterial({ vertexColors: true, transparent: true, emissive: '#8fa6c4', emissiveIntensity: 0.28 });
    // 轮廓处与贴近相机处渐隐，消除硬边
    material.onBeforeCompile = (shader) => {
      shader.fragmentShader = shader.fragmentShader.replace('#include <opaque_fragment>', /* glsl */ `
        float facing = abs(dot(normalize(vNormal), normalize(vViewPosition)));
        diffuseColor.a *= smoothstep(0.05, 0.55, facing) * smoothstep(5.0, 45.0, length(vViewPosition));
        #include <opaque_fragment>`);
    };
    const per = Math.ceil(count / sources.length);
    const q = new Quaternion(), up = new Vector3(0, 1, 0), p = new Vector3(), scale = new Vector3();
    sources.forEach((source, k) => {
      const mesh = new InstancedMesh(source.geometry, material, per);
      for (let i = 0; i < per; i++) {
        const low = i % 3 === 0; // 三分之一散布在塔身周围，其余堆在云海上
        const a = rnd() * Math.PI * 2;
        const d = low ? 85 + rnd() * 330 : 170 + 1700 * rnd() ** 1.4;
        const s = low ? 0.9 + rnd() * 1.3 : 2 + rnd() * 3.5 + d / 420;
        p.set(Math.cos(a) * d, low ? 110 + rnd() * 215 : CLOUD_Y + 6 + rnd() * 14, Math.sin(a) * d);
        q.setFromAxisAngle(up, rnd() * 6.28);
        mesh.setMatrixAt(i, new Matrix4().compose(p, q, scale.set(s, s * (0.8 + rnd() * 0.3), s)));
      }
      mesh.computeBoundingSphere();
      mesh.renderOrder = 8 + k * 0.1;
      this.puffs.push(mesh);
      this.group.add(mesh);
    });
  }

  /** 相机处于云层内部的程度（0..1），用于白雾与闪白。 */
  static density(y: number) {
    const d = (y - CLOUD_Y) / CLOUD_HALF;
    return Math.exp(-d * d * 1.3);
  }

  update(time: number, cameraY: number) {
    this.sheets.forEach((m, i) => (m.visible = i < this.tier.sheets));
    for (const m of this.puffs) m.count = Math.min(m.instanceMatrix.count, Math.ceil(this.tier.cumulus / this.puffs.length));
    this.shared.uTime.value = time;
    this.shared.uCover.value = smoothstep(CLOUD_Y - 35, CLOUD_Y + 5, cameraY);
  }
}
