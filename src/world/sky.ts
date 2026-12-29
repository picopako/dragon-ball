import {
  BackSide, BufferAttribute, BufferGeometry, CircleGeometry, Color, DirectionalLight, FogExp2, HemisphereLight,
  Matrix4, Mesh, MeshBasicMaterial, NoToneMapping, OrthographicCamera, PMREMGenerator, Scene,
  ShaderChunk, ShaderMaterial, SphereGeometry, Vector3, WebGLRenderTarget, type Texture, type WebGLRenderer,
} from 'three';
import { CLOUD_Y, SUN_DIR } from '../core/config';
import { lerp, smoothstep } from '../core/math';
import type { Impostors } from './impostors';
import type { Casters } from './instances';

/** 地平线颜色：天空、云海远端与雾共用，接缝处才看不出边界。 */
export const HORIZON = new Color(0.46, 0.68, 0.93);
const DEEP = new Color('#6fa6cf');
/** 纯白虚空：超过 1，色调映射后才是真正的白。 */
const WHITE = new Color(2.6, 2.55, 2.42);
const FOG_DENSITY = 0.00042;
/** 贴近地面时雾加浓到 1.8 倍：600 m 外的树林明显发蓝，远山融进天际。 */
const HAZE = 0.8;
const SUN = 4.1;
const AMBIENT = 1.9;
/** 有环境贴图时半球光只作少量补充。 */
const IBL_AMBIENT = 0.35;
/** 室内没有点光源，改为提高半球光。 */
const INDOOR = 2.9;

// Three.js r188 在开启 PMREM 环境光时，仍对所有 MeshLambertMaterial 定义死代码 ENV_WORLDPOS（多插值一组 vWorldPosition 并在片元内多做一次法线逆变换与 reflect，最后因非 ENVMAP_TYPE_CUBE 直接丢弃）
ShaderChunk.envmap_pars_vertex = ShaderChunk.envmap_pars_vertex.replace(
  '#if defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT )',
  '#if defined( ENVMAP_TYPE_CUBE ) && ( defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT ) )',
);
ShaderChunk.envmap_pars_fragment = ShaderChunk.envmap_pars_fragment.replace(
  '#if defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT )',
  '#if defined( ENVMAP_TYPE_CUBE ) && ( defined( USE_BUMPMAP ) || defined( USE_NORMALMAP ) || defined( PHONG ) || defined( LAMBERT ) )',
);
ShaderChunk.envmap_vertex = `#ifdef ENVMAP_TYPE_CUBE\n${ShaderChunk.envmap_vertex}\n#endif`;
ShaderChunk.envmap_fragment = `#ifdef ENVMAP_TYPE_CUBE\n${ShaderChunk.envmap_fragment}\n#endif`;

const ORIG_ENV_PHYSICAL = ShaderChunk.envmap_physical_pars_fragment;

/**
 * 直接从 GPU 烘焙完的 PMREM 环境贴图最高粗糙度漫反射级（ENVMAP_MAX_LOD）回读 32×16 球面采样，
 * 投影为精确二阶球谐多项式（9 项乘加，0 次运行时立方体贴图读取），并把已算好的世界法线缓存到 iblWorldNormal 供 BakedLight 复用。
 */
function installPMREMSh9(renderer: WebGLRenderer, envTex: Texture) {
  const W = 32, H = 16;
  const maxLod = (envTex as { mipmaps?: unknown[] }).mipmaps?.length
    ? (envTex as { mipmaps: unknown[] }).mipmaps.length - 1
    : 8;
  const rt = new WebGLRenderTarget(W, H, { depthBuffer: false, stencilBuffer: false });
  const quadGeo = new BufferGeometry();
  quadGeo.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  const quadMat = new ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { tEnv: { value: envTex }, uMaxLod: { value: maxLod } },
    vertexShader: /* glsl */ `
      varying vec2 vUv;
      void main() {
        vUv = position.xy * 0.5 + 0.5;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }`,
    fragmentShader: /* glsl */ `
      uniform samplerCube tEnv;
      uniform float uMaxLod;
      varying vec2 vUv;
      void main() {
        float theta = (1.0 - vUv.y) * 3.141592653589793;
        float phi = (vUv.x - 0.5) * 6.283185307179586;
        float st = sin(theta);
        vec3 dir = vec3(st * cos(phi), cos(theta), st * sin(phi));
        vec3 irr = 3.141592653589793 * textureLod(tEnv, dir, uMaxLod).rgb;
        gl_FragColor = vec4(clamp(irr * 0.25, 0.0, 1.0), 1.0);
      }`,
  });
  const quadScene = new Scene();
  quadScene.add(new Mesh(quadGeo, quadMat));
  const prevTarget = renderer.getRenderTarget();
  const prevTone = renderer.toneMapping;
  renderer.toneMapping = NoToneMapping;
  renderer.setRenderTarget(rt);
  renderer.render(quadScene, new OrthographicCamera(-1, 1, 1, -1, 0, 1));
  const pixels = new Uint8Array(W * H * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, W, H, pixels);
  renderer.setRenderTarget(prevTarget);
  renderer.toneMapping = prevTone;
  rt.dispose();
  quadGeo.dispose();
  quadMat.dispose();

  // 正交归一化实球谐基系数 Y_k(ω) = k_m * P_m(ω)，c_k = ∫ E(ω) Y_k(ω) dω，重建 E(n) = ∑ (c_k * k_m) * P_m(n)
  const k0 = 0.28209479177387814;
  const k1 = 0.4886025119029199;
  const k2 = 1.0925484305920792;
  const k3 = 0.31539156525252005;
  const k4 = 0.5462742152960396;
  const km2 = [k0 * k0, k1 * k1, k1 * k1, k1 * k1, k2 * k2, k2 * k2, k2 * k2, k3 * k3, k4 * k4];
  const sh = Array.from({ length: 9 }, () => [0, 0, 0]);
  const dTheta = Math.PI / H;
  const dPhi = (2 * Math.PI) / W;

  for (let iy = 0; iy < H; iy++) {
    const v = (iy + 0.5) / H;
    const theta = (1 - v) * Math.PI;
    const st = Math.sin(theta), ct = Math.cos(theta);
    const dOmega = st * dTheta * dPhi;
    for (let ix = 0; ix < W; ix++) {
      const u = (ix + 0.5) / W;
      const phi = (u - 0.5) * 2 * Math.PI;
      const x = st * Math.cos(phi), y = ct, z = st * Math.sin(phi);
      const o = (iy * W + ix) * 4;
      const r = (pixels[o] / 255) * 4;
      const g = (pixels[o + 1] / 255) * 4;
      const b = (pixels[o + 2] / 255) * 4;
      const poly = [1, x, y, z, x * y, y * z, z * x, 3 * z * z - 1, x * x - y * y];
      for (let m = 0; m < 9; m++) {
        const w = poly[m] * km2[m] * dOmega;
        sh[m][0] += r * w;
        sh[m][1] += g * w;
        sh[m][2] += b * w;
      }
    }
  }

  const v3 = (k: number) => `vec3(${sh[k].map((val) => val.toFixed(5)).join(', ')})`;
  const shExpr = `( ${v3(0)} + ${v3(1)} * rotN.x + ${v3(2)} * rotN.y + ${v3(3)} * rotN.z`
    + ` + ${v3(4)} * (rotN.x * rotN.y) + ${v3(5)} * (rotN.y * rotN.z) + ${v3(6)} * (rotN.z * rotN.x)`
    + ` + ${v3(7)} * (3.0 * rotN.z * rotN.z - 1.0) + ${v3(8)} * (rotN.x * rotN.x - rotN.y * rotN.y) ) * envMapIntensity`;

  ShaderChunk.envmap_physical_pars_fragment = ORIG_ENV_PHYSICAL.replace(
    'vec3 getIBLIrradiance( const in vec3 normal ) {',
    'vec3 iblWorldNormal;\n\tvec3 getIBLIrradiance( const in vec3 normal ) {',
  ).replace(
    `vec3 worldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );\n\t\t\tvec4 envMapColor = textureLod( envMap, envMapRotation * worldNormal, ENVMAP_MAX_LOD );\n\t\t\treturn PI * envMapColor.rgb * envMapIntensity;`,
    `iblWorldNormal = transformNormalByInverseViewMatrix( normal, viewMatrix );\n\t\t\tvec3 rotN = envMapRotation * iblWorldNormal;\n\t\t\treturn max( vec3( 0.0 ), ${shExpr} );`,
  );
}

/** 天空渐变、太阳、环境光照与雾。whiteness=1 时整个天穹化为纯白（精神时间屋）。 */
export class Sky {
  readonly sun = new DirectionalLight('#ffefd2', SUN);
  /** 当前阴影覆盖范围，供实例筛选投影者。 */
  readonly casters: Casters = { center: new Vector3(), direction: new Vector3(), radius: 0 };
  private readonly hemi = new HemisphereLight('#dfe8ff', '#fff0dc', AMBIENT);
  private readonly fog = new FogExp2(HORIZON.getHex(), FOG_DENSITY);
  readonly environment: Texture;
  private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;
  private readonly shadowCache = new Map<string, { map: NonNullable<DirectionalLight['shadow']['map']>; matrix: Matrix4 }>();
  private activeShadowKey = '';

  /** @param ibl 是否用天空环境贴图给所有材质补光（High 档） */
  constructor(private readonly scene: Scene, private readonly renderer: WebGLRenderer, shadowSize: number, noise: Texture, private ibl: boolean) {
    const material = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { uSun: { value: SUN_DIR }, uWhite: { value: 0 }, uSoft: { value: 0 }, uHorizon: { value: HORIZON }, uPaper: { value: WHITE }, uNoise: { value: noise } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun, uHorizon, uPaper;
        uniform float uWhite, uSoft;
        uniform sampler2D uNoise;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          // 天顶深蓝 → 中段天蓝 → 地平线暖白
          vec3 col = mix(uHorizon, vec3(0.13, 0.43, 0.94), smoothstep(0.0, 0.045, h));
          col = mix(col, vec3(0.012, 0.125, 0.58), smoothstep(0.0, 0.25, h));
          // 高空卷云：沿一个方向拉长的薄丝
          vec2 p = d.xz / (h + 0.22);
          float wisp = texture2D(uNoise, vec2(p.x * 0.16 + p.y * 0.07, p.y * 0.62 - p.x * 0.24)).a * 0.6 + texture2D(uNoise, p * 0.11 + 0.4).a * 0.4;
          col = mix(col, vec3(0.95, 0.98, 1.0), smoothstep(0.54, 0.80, wisp) * 0.6 * smoothstep(0.03, 0.22, h));
          float s = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.86, 0.62) * (0.16 * pow(s, 5.0) + 0.55 * pow(s, 60.0));
          col = mix(col, vec3(1.9, 1.75, 1.45), smoothstep(0.9992, 0.9996, s));
          // 烘焙环境光时压低饱和度：阴影应是淡紫灰，不是湛蓝
          col = mix(col, vec3(0.62, 0.62, 0.72) * (0.55 + 0.9 * dot(col, vec3(0.3, 0.55, 0.15))), uSoft);
          gl_FragColor = vec4(mix(col, uPaper, uWhite), 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new Mesh(new SphereGeometry(5200, 48, 24), material);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 100; // 不透明物之后再画，被遮住的像素不着色
    scene.add(this.dome, this.hemi, this.sun, this.sun.target);
    scene.fog = this.fog;

    this.sun.castShadow = shadowSize > 0;
    this.sun.shadow.mapSize.setScalar(shadowSize || 1);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;
    this.environment = this.bakeEnvironment();
    installPMREMSh9(renderer, this.environment);
    if (ibl) scene.environment = this.environment;
  }

  /** 降档：关掉天光补光，缩小或关掉阴影。清空已缓存的各区域静态阴影贴图。 */
  restyle(shadowSize: number, ibl: boolean) {
    this.ibl = ibl;
    this.scene.environment = ibl ? this.environment : null;
    const { shadow } = this.sun;
    this.sun.castShadow = this.renderer.shadowMap.enabled = shadowSize > 0;
    shadow.mapSize.setScalar(shadowSize || 1);
    const disposed = new Set<NonNullable<DirectionalLight['shadow']['map']>>();
    for (const { map } of this.shadowCache.values()) {
      map.depthTexture?.dispose();
      map.dispose();
      disposed.add(map);
    }
    this.shadowCache.clear();
    this.activeShadowKey = '';
    if (shadow.map && !disposed.has(shadow.map)) {
      shadow.map.depthTexture?.dispose();
      shadow.map.dispose();
    }
    shadow.map = null;
  }

  /** 当前已分配的阴影贴图数量（至少计 1 份供基准估算）。 */
  get cachedShadowTargets() {
    const activeInCache = this.sun.shadow.map ? [...this.shadowCache.values()].some((e) => e.map === this.sun.shadow.map) : true;
    return Math.max(1, this.shadowCache.size + (activeInCache ? 0 : 1));
  }

  /**
   * 尝试复用目标区域已烘焙好的静态阴影贴图与投影矩阵（上下穿越云海与卡林塔时零重绘开销）。
   * force=true（如初始化、画质重编译或显式强制刷新）时丢弃该区域旧缓存并重新烘焙。
   */
  useCachedShadow(key: string, force: boolean): boolean {
    const { shadow } = this.sun;
    if (!this.sun.castShadow) return true;
    if (this.activeShadowKey && shadow.map) {
      this.shadowCache.set(this.activeShadowKey, { map: shadow.map, matrix: shadow.matrix.clone() });
    }
    if (force) {
      const old = this.shadowCache.get(key);
      if (old) {
        old.map.depthTexture?.dispose();
        old.map.dispose();
        this.shadowCache.delete(key);
      }
      shadow.map = null;
      this.activeShadowKey = key;
      return false;
    }
    const hit = this.shadowCache.get(key);
    this.activeShadowKey = key;
    if (hit) {
      shadow.map = hit.map;
      shadow.matrix.copy(hit.matrix);
      return true;
    }
    shadow.map = null;
    return false;
  }

  /** 用天空本身生成环境贴图，让金色金属有东西可反射。 */
  private bakeEnvironment() {
    const temp = new Scene();
    const dome = this.dome.clone();
    dome.scale.setScalar(0.01);
    temp.add(dome);
    // 天空之下是被阳光照亮的云海，给建筑底部暖白的反光
    const floor = new Mesh(new CircleGeometry(40, 32).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: new Color(1.05, 0.92, 0.74) }));
    floor.position.y = -4;
    temp.add(floor);
    const pmrem = new PMREMGenerator(this.renderer);
    this.dome.material.uniforms.uSoft.value = 0.75;
    const { texture } = pmrem.fromScene(temp, 0.02);
    this.dome.material.uniforms.uSoft.value = 0;
    pmrem.dispose();
    return texture;
  }

  /** 把阴影范围对准某区域，重绘由 redrawShadow 触发。 */
  focusShadow(center: Vector3, radius: number, direction = SUN_DIR) {
    this.casters.center.copy(center);
    this.casters.direction.copy(direction).normalize();
    this.casters.radius = radius;
    const cam = this.sun.shadow.camera;
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(direction, 220);
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.near = 20;
    cam.far = 420;
    cam.updateProjectionMatrix();
    this.sun.target.updateMatrixWorld();
  }

  /** 用户外白天的光照给远景树拍贴片。 */
  shoot(cards: Impostors) {
    const sun = this.sun.clone(), hemi = this.hemi.clone();
    sun.position.copy(SUN_DIR);
    sun.target.position.set(0, 0, 0);
    sun.intensity = SUN;
    hemi.color.set('#dfe8ff');
    hemi.intensity = this.ibl ? IBL_AMBIENT : AMBIENT;
    cards.bake([sun, hemi], this.ibl ? this.environment : null, 0.56);
  }

  redrawShadow() {
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** @param inVoid 是否在精神时间屋；@param cloud 0..1 穿云程度；@param indoor 0..1 */
  update(camera: Vector3, inVoid: boolean, cloud: number, indoor: number) {
    this.dome.position.copy(camera);
    this.dome.material.uniforms.uWhite.value = inVoid ? 1 : cloud;
    // 塔顶高度俯瞰时大地没入蓝色空气（概念图 02）
    const tower = camera.y < CLOUD_Y ? smoothstep(190, 285, camera.y) : 0;
    this.fog.color.copy(inVoid ? WHITE : HORIZON).lerp(DEEP, tower).lerp(WHITE, cloud);
    this.fog.density = inVoid ? 0.006 : lerp(FOG_DENSITY * (1 + 3.2 * tower + HAZE * (1 - smoothstep(60, 240, camera.y))), 0.045, cloud * cloud);
    this.hemi.color.set(inVoid ? '#fff3dc' : '#dfe8ff');
    const ambient = this.ibl ? IBL_AMBIENT : AMBIENT;
    this.hemi.intensity = inVoid ? (this.ibl ? 0.45 : 2.8) : lerp(ambient, ambient + INDOOR - AMBIENT, indoor);
    this.scene.environmentIntensity = inVoid ? 0.45 : 0.56;
    this.sun.intensity = inVoid ? 3.4 : SUN;
  }
}
