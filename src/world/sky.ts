import {
  BackSide, Color, DirectionalLight, FogExp2, HemisphereLight, Mesh, PMREMGenerator, Scene,
  ShaderMaterial, SphereGeometry, Vector3, type Texture, type WebGLRenderer,
} from 'three';
import { SUN_DIR } from '../core/config';
import { lerp } from '../core/math';
import { cloudTexture } from './cloudTexture';

const HORIZON = new Color('#cfe5f2');
const WHITE = new Color('#fbfaf6');
const FOG_DENSITY = 0.00042;
const SUN = 2.75;
const AMBIENT = 1.75;
/** 室内没有点光源，改为提高半球光。 */
const INDOOR = 2.5;

/** 天空渐变、太阳、环境光照与雾。whiteness=1 时整个天穹化为纯白（精神时间屋）。 */
export class Sky {
  readonly sun = new DirectionalLight('#fff4e0', SUN);
  private readonly hemi = new HemisphereLight('#dfe8ff', '#fff0dc', AMBIENT);
  private readonly fog = new FogExp2(HORIZON.getHex(), FOG_DENSITY);
  /** 只给金色材质使用；哑光材质不做环境采样。 */
  readonly environment: Texture;
  private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;

  constructor(scene: Scene, private readonly renderer: WebGLRenderer, shadowSize: number) {
    const material = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { uSun: { value: SUN_DIR }, uWhite: { value: 0 }, uHorizon: { value: HORIZON }, uPaper: { value: WHITE }, uNoise: { value: cloudTexture() } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun, uHorizon, uPaper;
        uniform float uWhite;
        uniform sampler2D uNoise;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          // 天顶深蓝 → 中段天蓝 → 地平线暖白
          vec3 col = mix(uHorizon, vec3(0.075, 0.34, 0.80), smoothstep(-0.05, 0.13, h));
          col = mix(col, vec3(0.008, 0.105, 0.50), smoothstep(0.08, 0.6, h));
          // 高空卷云：沿一个方向拉长的薄丝
          vec2 p = d.xz / (h + 0.22);
          float wisp = texture2D(uNoise, vec2(p.x * 0.16 + p.y * 0.07, p.y * 0.62 - p.x * 0.24)).a * 0.6 + texture2D(uNoise, p * 0.11 + 0.4).a * 0.4;
          col = mix(col, vec3(0.95, 0.98, 1.0), smoothstep(0.54, 0.80, wisp) * 0.6 * smoothstep(0.03, 0.22, h));
          float s = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.82, 0.55) * (0.10 * pow(s, 6.0) + 0.35 * pow(s, 90.0));
          col = mix(col, vec3(1.9, 1.75, 1.45), smoothstep(0.9992, 0.9996, s));
          col += vec3(0.10, 0.06, 0.0) * exp(-h * 18.0);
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

    this.sun.castShadow = true;
    this.sun.shadow.mapSize.setScalar(shadowSize);
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.06;
    this.environment = this.bakeEnvironment();
  }

  /** 用天空本身生成环境贴图，让金色金属有东西可反射。 */
  private bakeEnvironment() {
    const temp = new Scene();
    const dome = this.dome.clone();
    dome.scale.setScalar(0.01);
    temp.add(dome);
    const pmrem = new PMREMGenerator(this.renderer);
    const { texture } = pmrem.fromScene(temp, 0.02);
    pmrem.dispose();
    return texture;
  }

  /** 把阴影范围对准某区域，重绘由 redrawShadow 触发。 */
  focusShadow(center: Vector3, radius: number) {
    const cam = this.sun.shadow.camera;
    this.sun.target.position.copy(center);
    this.sun.position.copy(center).addScaledVector(SUN_DIR, 220);
    cam.left = cam.bottom = -radius;
    cam.right = cam.top = radius;
    cam.near = 20;
    cam.far = 420;
    cam.updateProjectionMatrix();
    this.sun.target.updateMatrixWorld();
  }

  redrawShadow() {
    this.renderer.shadowMap.needsUpdate = true;
  }

  /** @param inVoid 是否在精神时间屋；@param cloud 0..1 穿云程度；@param indoor 0..1 */
  update(camera: Vector3, inVoid: boolean, cloud: number, indoor: number) {
    this.dome.position.copy(camera);
    this.dome.material.uniforms.uWhite.value = inVoid ? 1 : cloud;
    this.fog.color.copy(inVoid ? WHITE : HORIZON).lerp(WHITE, cloud);
    this.fog.density = inVoid ? 0.0125 : lerp(FOG_DENSITY, 0.045, cloud * cloud);
    this.hemi.color.set(inVoid ? '#fbfcff' : '#dfe8ff');
    this.hemi.intensity = inVoid ? 2.4 : lerp(AMBIENT, INDOOR, indoor);
    this.sun.intensity = inVoid ? 1.1 : SUN;
  }
}
