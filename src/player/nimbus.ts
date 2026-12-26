import { Group, Mesh, ShaderMaterial, Sphere, UniformsLib, UniformsUtils, Vector3 } from 'three';
import { SUN_DIR } from '../core/config';
import type { Input } from '../core/input';
import { clamp, damp, lookDir, wrapAngle } from '../core/math';
import type { Actor } from '../world/actor';
import type { World } from '../world/world';
import { Trail } from './trail';

const BOUNDS = 900;
const CEILING = 900;
/** 尾迹起点沿飞行反方向的偏移（米）：埋入收锋云尾内部，让淡入段正好从尾尖无缝衔出。 */
const TRAIL_OFFSET = -1.45;
const TRAIL_HEIGHT = 0.24;

/** 筋斗云专用不透明云着色器：保留顶点色基调，叠加柔边 Fresnel、内部暖金次表面感与低频顶点流动。 */
function cloudMaterial() {
  return new ShaderMaterial({
    fog: true,
    vertexColors: true,
    uniforms: UniformsUtils.merge([
      UniformsLib.fog,
      {
        uTime: { value: 0 },
        uSun: { value: SUN_DIR },
      },
    ]),
    vertexShader: /* glsl */ `
      #include <color_pars_vertex>
      #include <fog_pars_vertex>
      uniform float uTime;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        #include <color_vertex>
        // 仅 2 次 sin：沿云尾方向低频流动波纹 + 云瓣外缘柔和呼吸（脚底站立区压平）
        float tailT = clamp((-position.z - 0.35) / 3.2, 0.0, 1.0);
        float edgeMask = smoothstep(0.32, 0.88, length(position.xz));
        float flow = sin(position.z * 2.15 + uTime * 3.1 + position.x * 1.1);
        float breath = sin(uTime * 2.25 + position.x * 1.8 + position.y * 2.3);
        vec3 transformed = position + normal * ((0.018 * breath + 0.011 * flow) * edgeMask);
        transformed.x += flow * 0.085 * tailT * tailT;
        transformed.y += breath * 0.055 * tailT;

        vec4 worldPosition = modelMatrix * vec4(transformed, 1.0);
        vec4 mvPosition = viewMatrix * worldPosition;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        vViewDir = cameraPosition - worldPosition.xyz;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: /* glsl */ `
      #include <color_pars_fragment>
      #include <fog_pars_fragment>
      uniform vec3 uSun;
      varying vec3 vNormalW;
      varying vec3 vViewDir;
      void main() {
        vec3 N = normalize(vNormalW);
        vec3 V = normalize(vViewDir);
        float NdotV = clamp(dot(N, V), 0.0, 1.0);
        float NdotL = dot(N, uSun);

        // 保留烘焙顶点色（折缝深琥珀 → 金黄 → 顶缘亮金），控住曝光避免 ACES 把金黄压白
        vec3 base = vColor.rgb;
        float wrap = clamp((NdotL + 0.52) / 1.52, 0.0, 1.0);
        float hemi = N.y * 0.5 + 0.5;
        vec3 lit = base * (0.42 + 0.54 * wrap + 0.10 * hemi);

        // 轻量伪次表面：视线掠射 + 背光方向叠一层内部暖琥珀透光
        float graze = pow(1.0 - NdotV, 1.65);
        float back = 0.55 + 0.45 * clamp(-dot(V, uSun) * 0.5 + 0.5, 0.0, 1.0);
        vec3 sss = base * vec3(1.28, 0.58, 0.10) * graze * (1.0 - wrap * 0.50) * back * 0.55;

        // 边缘 Fresnel 柔边暖金光晕（主体保持不透明，避免头显透明排序穿帮）
        float fresnel = pow(1.0 - NdotV, 2.55);
        vec3 rim = mix(base, vec3(1.0, 0.86, 0.34), 0.42) * fresnel * (0.52 + 0.36 * wrap);

        gl_FragColor = vec4(lit + sss + rim, 1.0);
        #include <fog_fragment>
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

/** 筋斗云载具：自由飞行、碰撞、倾侧姿态，以及骑在上面的小悟空。 */
export class Nimbus {
  readonly root = new Group();
  readonly velocity = new Vector3();
  readonly trail = new Trail();
  private readonly tail = new Vector3();
  private readonly cloudMat = cloudMaterial();
  yaw = 0;
  pitch = 0;
  private readonly model: Group;
  private readonly hull = new Sphere(new Vector3(), 1.35);
  private bank = 0;
  private tilt = 0;
  private lastYaw = 0;

  constructor(model: Group, readonly rider: Actor, private readonly world: World) {
    this.model = model;
    model.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      o.material = this.cloudMat;
    });
    // 云比骑手大太多会把人衬得很小；概念图里云宽约为身高的 1.6 倍
    for (const o of model.children) o.scale.multiplyScalar(0.74);
    rider.root.position.set(0, 0.09, 0.1);
    model.add(rider.root);
    this.root.add(model);
  }

  get position() {
    return this.root.position;
  }

  forward(out = new Vector3()) {
    return lookDir(this.yaw, 0, out);
  }

  look(input: Input) {
    this.yaw += input.lookX;
    this.pitch = clamp(this.pitch + input.lookY, -1.35, 1.35);
  }

  /** 自由飞行：朝视线方向推进，Space / C 垂直升降。 */
  fly(dt: number, input: Input) {
    const { x, y } = input.move;
    const speed = input.boost ? 58 : 24;
    const yaw = input.drive?.yaw ?? this.yaw;
    const dir = lookDir(yaw, input.drive?.pitch ?? this.pitch);
    const wish = dir.multiplyScalar(y * (y < 0 ? 0.5 : 1));
    wish.x += Math.cos(yaw) * x * 0.7;
    wish.z -= Math.sin(yaw) * x * 0.7;
    wish.y += input.lift * 0.7;
    if (wish.lengthSq() > 1) wish.normalize();
    this.velocity.lerp(wish.multiplyScalar(speed), damp(wish.lengthSq() ? 2.4 : 1.8, dt));

    // 细分步进，保证高速下也不会穿过平台
    const steps = Math.max(1, Math.ceil((this.velocity.length() * dt) / 0.6));
    this.hull.center.copy(this.position);
    for (let i = 0; i < steps; i++) {
      this.hull.center.addScaledVector(this.velocity, dt / steps);
      this.world.pushSphere(this.hull, this.velocity);
    }
    this.position.copy(this.hull.center);
    const r = Math.hypot(this.position.x, this.position.z);
    if (r > BOUNDS) {
      this.position.x *= BOUNDS / r;
      this.position.z *= BOUNDS / r;
    }
    this.position.y = clamp(this.position.y, 1, CEILING);
  }

  /** 更新姿态：转弯倾侧、升降俯仰、悬停浮动。 */
  pose(dt: number, time: number) {
    const turn = wrapAngle(this.yaw - this.lastYaw) / Math.max(dt, 1e-3);
    this.lastYaw = this.yaw;
    const side = this.velocity.x * Math.cos(this.yaw) - this.velocity.z * Math.sin(this.yaw);
    this.bank += (clamp(turn * 0.22 - side * 0.02, -0.55, 0.55) - this.bank) * damp(5, dt);
    this.tilt += (clamp(-this.velocity.y * 0.016, -0.4, 0.4) - this.tilt) * damp(4, dt);
    this.root.rotation.set(0, this.yaw + Math.PI, 0);
    this.model.rotation.set(this.tilt, 0, -this.bank);
    this.model.position.y = Math.sin(time * 2.2) * 0.07;
    const puff = 1 + Math.sin(time * 3.1) * 0.012;
    this.model.scale.set(puff, 2 - puff, puff);
    this.cloudMat.uniforms.uTime.value = time;
    this.rider.update(dt, time);
    this.forward(this.tail).multiplyScalar(TRAIL_OFFSET).add(this.position);
    this.tail.y += TRAIL_HEIGHT + this.model.position.y;
    this.trail.update(this.tail);
    // 第一人称时不画：召唤路线会像光柱一样挡在眼前
    this.trail.mesh.visible &&= this.root.visible && this.rider.root.visible;
  }
}
