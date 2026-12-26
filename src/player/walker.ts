import { Vector3 } from 'three';
import { Capsule } from 'three/addons/math/Capsule.js';
import type { Input } from '../core/input';
import { clamp, damp } from '../core/math';
import type { World } from '../world/world';

const RADIUS = 0.35;
const HEIGHT = 1.7;
const EYE = 1.6;
const STEPS = 5;

/** 第一人称步行：胶囊体 + 八叉树碰撞。 */
export class Walker {
  readonly velocity = new Vector3();
  yaw = 0;
  pitch = 0;
  grounded = false;
  /** 重力倍率。精神时间屋里更沉重，走得慢、跳得低。 */
  heavy = false;
  /** 眼高（米）；桌面与 local 模式默认 1.6，local-floor 全空间同步真实身高与下蹲。 */
  eyeHeight = EYE;
  private readonly body = new Capsule(new Vector3(), new Vector3(0, 1, 0), RADIUS);
  private bob = 0;
  private bobAmount = 0;

  constructor(private readonly world: World) {}

  teleport(feet: Vector3, yaw: number, pitch = 0) {
    this.body.start.copy(feet).y += RADIUS + 0.02;
    this.body.end.copy(feet).y += HEIGHT - RADIUS + 0.02;
    this.velocity.set(0, 0, 0);
    this.yaw = yaw;
    this.pitch = pitch;
    this.grounded = false; // 由下一帧的碰撞检测确认是否站稳
  }

  get feet() {
    return this.body.start.clone().setY(this.body.start.y - RADIUS);
  }

  eye(out: Vector3) {
    out.copy(this.body.start);
    out.y += this.eyeHeight - RADIUS + Math.sin(this.bob * 2) * 0.035 * this.bobAmount;
    return out;
  }

  look(input: Input) {
    this.yaw += input.lookX;
    this.pitch = clamp(this.pitch + input.lookY, -1.5, 1.5);
  }

  /** 大空间走动：把头部的真实位移同步给碰撞体，遇墙会被推回。 */
  shift(offset: Vector3) {
    const steps = Math.ceil(offset.length() / 0.2);
    const still = new Vector3();
    for (let i = 0; i < steps; i++) {
      this.body.translate(still.copy(offset).divideScalar(steps));
      this.world.pushCapsule(this.body, still.set(0, 0, 0));
    }
    if (steps) this.grounded = false; // 走出边缘后由下一次更新判断是否下落
  }

  update(dt: number, input: Input) {
    const { x, y } = input.move;
    const speed = (input.boost ? 9.5 : 5.2) * (this.heavy ? 0.7 : 1);
    const yaw = input.drive?.yaw ?? this.yaw;
    const sin = Math.sin(yaw), cos = Math.cos(yaw);
    const tx = (cos * x - sin * y) * speed;
    const tz = (-sin * x - cos * y) * speed;
    const k = damp(this.grounded ? 14 : 3, dt);
    this.velocity.x += (tx - this.velocity.x) * k;
    this.velocity.z += (tz - this.velocity.z) * k;
    if (this.grounded && input.held('Space')) {
      this.velocity.y = this.heavy ? 4.6 : 7;
      this.grounded = false;
    }

    const walked = this.grounded;
    const h = dt / STEPS;
    const gravity = this.heavy ? 28 : 19;
    const idle = this.grounded && !x && !y && Math.hypot(this.velocity.x, this.velocity.z) < 0.15;
    if (!idle) {
      let floor = -1;
      for (let i = 0; i < STEPS; i++) {
        this.velocity.y -= gravity * h;
        this.body.translate(this.velocity.clone().multiplyScalar(h));
        floor = Math.max(floor, this.world.pushCapsule(this.body, this.velocity));
      }
      this.grounded = floor > 0.5;
      // 走上 31° 的台阶后会带着向上的速度冲出台沿，不清掉会腾空约 0.13 m，头显里就是颠一下
      if (walked && !this.grounded && this.velocity.y > 0) this.velocity.y = 0;
    }
    const moving = this.grounded && !input.drive ? Math.hypot(this.velocity.x, this.velocity.z) : 0;
    this.bob += moving * dt * 1.15;
    this.bobAmount += (Math.min(1, moving / 4) - this.bobAmount) * damp(8, dt);
  }
}
