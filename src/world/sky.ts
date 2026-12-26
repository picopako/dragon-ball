import {
  BackSide, CircleGeometry, Color, DirectionalLight, FogExp2, HemisphereLight, Mesh, MeshBasicMaterial, PMREMGenerator, Scene,
  ShaderMaterial, SphereGeometry, Vector3, type Texture, type WebGLRenderer,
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

/** 天空渐变、太阳、环境光照与雾。whiteness=1 时整个天穹化为纯白（精神时间屋）。 */
export class Sky {
  readonly sun = new DirectionalLight('#ffefd2', SUN);
  /** 当前阴影覆盖范围，供实例筛选投影者。 */
  readonly casters: Casters = { center: new Vector3(), direction: new Vector3(), radius: 0 };
  private readonly hemi = new HemisphereLight('#dfe8ff', '#fff0dc', AMBIENT);
  private readonly fog = new FogExp2(HORIZON.getHex(), FOG_DENSITY);
  /** 只给金色材质使用；哑光材质不做环境采样。 */
  readonly environment: Texture;
  private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;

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
    if (ibl) scene.environment = this.environment;
  }

  /** 降档：关掉天光补光，缩小或关掉阴影。阴影贴图由下一次 redrawShadow 重画。 */
  restyle(shadowSize: number, ibl: boolean) {
    this.ibl = ibl;
    this.scene.environment = ibl ? this.environment : null;
    const { shadow } = this.sun;
    this.sun.castShadow = this.renderer.shadowMap.enabled = shadowSize > 0;
    shadow.mapSize.setScalar(shadowSize || 1);
    shadow.map?.dispose();
    shadow.map = null;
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
