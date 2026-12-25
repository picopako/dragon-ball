import { CatmullRomCurve3, Vector3 } from 'three';
import type { Input } from '../core/input';
import { clamp, damp, smoothstep, wrapAngle } from '../core/math';
import type { Nimbus } from './nimbus';

/** 升空航线：塔底起飞 → 绕塔盘旋 → 掠过卡林仙人 → 穿云 → 俯瞰天神殿 → 降落。 */
const PATH = [
  [0, 1.6, 96], [-1, 3.2, 78], [6, 10, 46], [32, 30, 8], [36, 70, -30], [-6, 122, -46], [-44, 172, -14], [-38, 226, 34],
  [-6, 276, 44], [22, 303, 26], [44, 326, 6], [72, 362, 36], [98, 420, 84], [96, 500, 132], [58, 592, 158],
  [10, 646, 142], [0, 638, 104], [0, 614, 74], [0, 603.2, 58], [0, 601.3, 54],
].map(([x, y, z]) => new Vector3(x, y, z));

/** 阶段一的导轨飞行。自动前进，玩家可调速并在航线周围小范围机动。 */
export class Ascent {
  readonly curve = new CatmullRomCurve3(PATH, false, 'centripetal');
  readonly length = this.curve.getLength();
  distance = 0;
  private speed = 0;
  private readonly offset = { x: 0, y: 0 };
  private readonly tangent = new Vector3();

  get progress() {
    return this.distance / this.length;
  }

  reset() {
    this.distance = this.speed = this.offset.x = this.offset.y = 0;
  }

  /** @returns 是否抵达终点 */
  update(dt: number, input: Input, nimbus: Nimbus, slow: boolean) {
    const { x, y } = input.move;
    let target = input.boost ? 50 : 24 + y * 9;
    if (slow && !input.boost) target *= 0.5;
    const left = this.length - this.distance;
    target = Math.min(target, 2.5 + left * 0.42); // 进场减速
    this.speed += (target - this.speed) * damp(1.4, dt);
    this.distance = Math.min(this.length, this.distance + this.speed * dt);

    const u = this.progress;
    // 起降阶段收回横向偏移
    const room = smoothstep(0, 0.06, u) * (1 - smoothstep(0.86, 0.97, u));
    this.offset.x += (x * 6 * room - this.offset.x) * damp(1.8, dt);
    this.offset.y += (input.lift * 4 * room - this.offset.y) * damp(1.8, dt);

    this.curve.getTangentAt(clamp(u, 0, 1), this.tangent);
    const p = this.curve.getPointAt(clamp(u, 0, 1));
    const yaw = Math.hypot(this.tangent.x, this.tangent.z) > 0.12
      ? Math.atan2(-this.tangent.x, -this.tangent.z) : nimbus.yaw;
    nimbus.yaw += wrapAngle(yaw - nimbus.yaw) * damp(3.2, dt);
    p.x += Math.cos(nimbus.yaw) * this.offset.x;
    p.z -= Math.sin(nimbus.yaw) * this.offset.x;
    p.y += this.offset.y;
    nimbus.position.copy(p);
    nimbus.velocity.copy(this.tangent).multiplyScalar(this.speed);
    return left < 0.35;
  }
}
