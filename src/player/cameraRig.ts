import { Euler, Matrix4, PerspectiveCamera, Quaternion, Vector3 } from 'three';
import { REDUCED_MOTION } from '../core/config';
import { clamp, damp, lookDir, wrapAngle } from '../core/math';
import type { World } from '../world/world';
import type { Nimbus } from './nimbus';

const UP = new Vector3(0, 1, 0);

/**
 * 每种模式只负责算出“理想机位”，由 Rig 统一做模式之间的平滑过渡，
 * 这样第三人称 → 第一人称不会出现跳切。
 */
export class CameraRig {
  readonly position = new Vector3();
  readonly rotation = new Quaternion();
  /** 第三人称下由鼠标控制的环绕偏移。 */
  orbitYaw = 0;
  orbitPitch = 0;
  private readonly fromPosition = new Vector3();
  private readonly fromRotation = new Quaternion();
  private blend = 1;
  private duration = 1;
  private readonly matrix = new Matrix4();
  private readonly chase = new Vector3();
  private chaseReady = false;
  private followYaw = 0;
  private followReady = false;

  constructor(private readonly camera: PerspectiveCamera, private readonly world: World) {}

  /** 0..1，1 表示过渡完成。 */
  get progress() {
    return this.blend;
  }

  /** 从当前画面开始，向之后的目标机位过渡。 */
  transition(seconds: number) {
    this.fromPosition.copy(this.camera.position);
    this.fromRotation.copy(this.camera.quaternion);
    this.blend = REDUCED_MOTION ? 1 : 0;
    this.duration = seconds;
  }

  cut() {
    this.blend = 1;
    this.chaseReady = this.followReady = false;
  }

  lookAt(eye: Vector3, target: Vector3) {
    this.position.copy(eye);
    this.rotation.setFromRotationMatrix(this.matrix.lookAt(eye, target, UP));
  }

  firstPerson(eye: Vector3, yaw: number, pitch: number) {
    this.position.copy(eye);
    this.rotation.setFromEuler(new Euler(pitch, yaw, 0, 'YXZ'));
    this.chaseReady = false;
  }

  /** 跟随在云后上方；鼠标可环绕，松手后回正。遇遮挡自动拉近。 */
  thirdPerson(dt: number, nimbus: Nimbus, yaw: number, pitch: number, distance = 8.2) {
    const focus = nimbus.position.clone().addScaledVector(UP, 1.35);
    const dir = lookDir(yaw, clamp(pitch - 0.2, -1.3, 1.1));
    const wish = focus.clone().addScaledVector(dir, -distance).addScaledVector(UP, 0.7);
    if (!this.chaseReady) this.chase.copy(wish).sub(focus);
    this.chaseReady = true;
    this.chase.lerp(wish.sub(focus), damp(6, dt));
    const arm = this.chase.clone();
    const length = arm.length();
    const hit = this.world.raycast(focus, arm.normalize(), length + 0.4);
    const reach = hit ? Math.max(1.6, hit.distance - 0.4) : length;
    const eye = focus.clone().addScaledVector(arm, reach);
    this.lookAt(eye, focus.clone().addScaledVector(lookDir(yaw, pitch), 5));
  }

  /** 头显专用跟随：水平朝向限速转动，不做俯仰和遮挡拉近，减少眩晕。 */
  follow(dt: number, nimbus: Nimbus, turn: number) {
    if (!this.followReady) this.followYaw = nimbus.yaw;
    this.followReady = true;
    const limit = 0.35 * dt;
    this.followYaw += clamp(wrapAngle(nimbus.yaw - this.followYaw) * dt, -limit, limit) + turn;
    const back = lookDir(this.followYaw, 0).multiplyScalar(-6.5);
    this.firstPerson(nimbus.position.clone().add(back).addScaledVector(UP, 2.4), this.followYaw, 0);
  }

  update(dt: number) {
    if (this.blend < 1) {
      this.blend = Math.min(1, this.blend + dt / this.duration);
      const t = this.blend;
      const e = t * t * t * (t * (t * 6 - 15) + 10);
      this.camera.position.lerpVectors(this.fromPosition, this.position, e);
      this.camera.quaternion.slerpQuaternions(this.fromRotation, this.rotation, e);
    } else {
      this.camera.position.copy(this.position);
      this.camera.quaternion.copy(this.rotation);
    }
    this.camera.updateMatrixWorld();
  }
}
