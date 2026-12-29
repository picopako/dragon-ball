import {
  BackSide, CircleGeometry, Color, DirectionalLight, FogExp2, HemisphereLight, Matrix4, Mesh, MeshBasicMaterial, PMREMGenerator, Scene,
  ShaderMaterial, SphereGeometry, Vector3, type Texture, type WebGLRenderer,
} from 'three';
import { SUN_DIR } from '../core/config';
import { lerp, smoothstep } from '../core/math';
import type { Impostors } from './impostors';
import type { Casters } from './instances';

export const HORIZON = new Color('#b9d6ff');
const ZENITH = new Color('#163879');
const MID = new Color('#4d86dc');
const VOID = new Color('#ffffff');

const FOG_DENSITY = 0.00018;
const SUN = 2.9;
const AMBIENT = 1.05;
/** 有环境贴图补光时压低半球光，避免两套漫反射天光叠成过曝。 */
const IBL_AMBIENT = 0.35;
/** 室内没有点光源，改为提高半球光。 */
const INDOOR = 2.9;

/** 天空渐变、太阳、环境光照与雾。whiteness=1 时整个天穹化为纯白（精神时间屋）。 */
export class Sky {
  readonly sun = new DirectionalLight('#ffefd2', SUN);
  /** 当前阴影相机覆盖的圆柱范围，供实例筛选使用。 */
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
      uniforms: {
        uZenith: { value: ZENITH },
        uMid: { value: MID },
        uHorizon: { value: HORIZON },
        uSun: { value: SUN_DIR },
        uWhite: { value: 0 },
        uNoise: { value: noise },
      },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uZenith, uMid, uHorizon, uSun;
        uniform float uWhite;
        uniform sampler2D uNoise;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = clamp(d.y, 0.0, 1.0);
          vec3 col = mix(uHorizon, uMid, smoothstep(0.0, 0.28, h));
          col = mix(col, uZenith, smoothstep(0.22, 0.88, h));
          float wisp = texture2D(uNoise, d.xz / (d.y + 0.22) * 0.16 + vec2(0.4, 0.1)).a;
          float band = smoothstep(0.04, 0.26, h) * (1.0 - smoothstep(0.26, 0.62, h));
          col = mix(col, vec3(1.18, 1.16, 1.14), smoothstep(0.55, 0.80, wisp) * band * 0.42);
          float s = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.9, 0.7) * (pow(s, 900.0) * 3.0 + pow(s, 24.0) * 0.22);
          col = mix(col, vec3(1.25), uWhite);
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    this.dome = new Mesh(new SphereGeometry(5400, 32, 20), material);
    this.dome.frustumCulled = false;
    this.dome.renderOrder = 100;

    this.sun.castShadow = shadowSize > 0;
    this.sun.shadow.mapSize.set(shadowSize || 1, shadowSize || 1);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;
    this.environment = this.bakeEnvironment();
    if (ibl) scene.environment = this.environment;

    scene.fog = this.fog;
    scene.add(this.dome, this.sun, this.sun.target, this.hemi);
  }

  /** 降档：关掉天光补光，缩小或关掉阴影，清空已缓存的各区域静态阴影贴图。 */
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

  get cachedShadowTargets() {
    const activeInCache = this.sun.shadow.map ? [...this.shadowCache.values()].some((e) => e.map === this.sun.shadow.map) : true;
    return Math.max(1, this.shadowCache.size + (activeInCache ? 0 : 1));
  }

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
    const env = new Scene();
    const sky = new Mesh(new SphereGeometry(50, 24, 14), this.dome.material);
    const ground = new Mesh(new CircleGeometry(60, 24).rotateX(-Math.PI / 2), new MeshBasicMaterial({ color: '#d8c9ae' }));
    ground.position.y = -2;
    env.add(sky, ground);
    const pmrem = new PMREMGenerator(this.renderer);
    const tex = pmrem.fromScene(env, 0, 0.1, 100).texture;
    pmrem.dispose();
    sky.geometry.dispose();
    ground.geometry.dispose();
    ground.material.dispose();
    return tex;
  }

  /** 用当前这套太阳、半球光与天光环境把远景树拍成贴片。 */
  shoot(cards: Impostors) {
    this.sun.position.copy(SUN_DIR).multiplyScalar(200);
    this.sun.target.position.set(0, 0, 0);
    this.hemi.intensity = this.ibl ? IBL_AMBIENT : AMBIENT;
    this.sun.intensity = SUN;
    cards.bake([this.sun.clone(), this.hemi.clone()], this.ibl ? this.environment : null, AMBIENT);
  }

  /** 切换区域后把静态阴影框在当前场景上，只重画一帧。 */
  focusShadow(center: Vector3, extent: number, dir = SUN_DIR) {
    const { camera } = this.sun.shadow;
    camera.left = camera.bottom = -extent;
    camera.right = camera.top = extent;
    camera.near = 10;
    camera.far = extent * 4 + 80;
    camera.updateProjectionMatrix();
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(dir, extent * 2 + 30);
    this.sun.target.updateMatrixWorld();
    this.sun.updateMatrixWorld();
    this.casters.center.copy(center);
    this.casters.direction.copy(dir);
    this.casters.radius = extent;
  }

  redrawShadow() {
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** @param cloud 处于云层中的浓度（0..1）；@param indoor 靠近建筑内部的程度（0..1） */
  update(camera: Vector3, inVoid: boolean, cloud: number, indoor: number) {
    this.dome.position.copy(camera);
    const white = inVoid ? 1 : smoothstep(0, 0.85, cloud);
    this.dome.material.uniforms.uWhite.value = white;
    this.fog.color.copy(HORIZON).lerp(VOID, white);
    const base = inVoid ? 0.0007 : lerp(0.00038, FOG_DENSITY, smoothstep(80, 260, camera.y));
    this.fog.density = lerp(base, 0.012, cloud);
    const base2 = this.ibl ? IBL_AMBIENT : AMBIENT;
    this.hemi.intensity = inVoid ? 1.55 : lerp(base2, INDOOR, indoor);
    this.sun.intensity = inVoid ? 2.1 : SUN;
  }
}
