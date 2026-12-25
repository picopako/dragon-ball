import {
  BackSide, Color, DirectionalLight, FogExp2, HemisphereLight, Mesh, PMREMGenerator, Scene,
  ShaderMaterial, SphereGeometry, Vector3, type Texture, type WebGLRenderer,
} from 'three';
import { SUN_DIR } from '../core/config';
import { lerp } from '../core/math';

const HORIZON = new Color('#cfe5f2');
const WHITE = new Color('#fbfaf6');
const FOG_DENSITY = 0.00042;
const SUN = 2.55;
const AMBIENT = 1.1;
/** 室内没有点光源，改为提高半球光。 */
const INDOOR = 2.1;

/** 天空渐变、太阳、环境光照与雾。whiteness=1 时整个天穹化为纯白（精神时间屋）。 */
export class Sky {
  readonly sun = new DirectionalLight('#ffe6c0', SUN);
  private readonly hemi = new HemisphereLight('#bcdcff', '#ecd3a8', AMBIENT);
  private readonly fog = new FogExp2(HORIZON.getHex(), FOG_DENSITY);
  /** 只给金色材质使用；哑光材质不做环境采样。 */
  readonly environment: Texture;
  private readonly dome: Mesh<SphereGeometry, ShaderMaterial>;

  constructor(scene: Scene, private readonly renderer: WebGLRenderer, shadowSize: number) {
    const material = new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { uSun: { value: SUN_DIR }, uWhite: { value: 0 }, uHorizon: { value: HORIZON }, uPaper: { value: WHITE } },
      vertexShader: /* glsl */ `
        varying vec3 vDir;
        void main() {
          vDir = position;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }`,
      fragmentShader: /* glsl */ `
        uniform vec3 uSun, uHorizon, uPaper;
        uniform float uWhite;
        varying vec3 vDir;
        void main() {
          vec3 d = normalize(vDir);
          float h = max(d.y, 0.0);
          // 天顶深蓝 → 中段天蓝 → 地平线暖白
          vec3 col = mix(uHorizon, vec3(0.16, 0.45, 0.86), smoothstep(0.0, 0.32, h));
          col = mix(col, vec3(0.025, 0.17, 0.60), smoothstep(0.22, 0.95, h));
          float s = max(dot(d, uSun), 0.0);
          col += vec3(1.0, 0.82, 0.55) * (0.10 * pow(s, 6.0) + 0.35 * pow(s, 90.0));
          col = mix(col, vec3(1.9, 1.75, 1.45), smoothstep(0.9992, 0.9996, s));
          col += vec3(0.10, 0.06, 0.0) * exp(-h * 14.0);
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
    this.fog.density = inVoid ? 0.02 : lerp(FOG_DENSITY, 0.045, cloud * cloud);
    this.hemi.intensity = inVoid ? 2.4 : lerp(AMBIENT, INDOOR, indoor);
    this.sun.intensity = inVoid ? 1.1 : SUN;
  }
}
