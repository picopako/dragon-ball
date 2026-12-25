import { Group, Mesh, Object3D, Vector3 } from 'three';
import { damp, wrapAngle } from '../core/math';

/** 低模角色：呼吸起伏、挥手、摆尾与转身。节点命名见 tools/blender/characters.py。 */
export class Actor {
  readonly root = new Group();
  /** 目标朝向（绕 Y，0 表示面向 +Z）。 */
  heading = 0;
  waving = 0;
  private readonly arm?: Object3D;
  private readonly tail?: Object3D;
  private readonly model: Group;
  private wave = 0;

  constructor(model: Group, readonly height: number, private readonly phase = 0) {
    this.model = model;
    this.root.add(model);
    model.traverse((o) => {
      if (o instanceof Mesh) o.castShadow = true;
    });
    this.arm = model.children.find((o) => o.name.endsWith('_arm'));
    this.tail = model.children.find((o) => o.name.endsWith('_tail'));
  }

  place(position: Vector3, heading: number, scale = 1) {
    this.root.position.copy(position);
    this.root.scale.setScalar(scale);
    this.heading = this.root.rotation.y = heading;
    return this;
  }

  headPosition(out: Vector3) {
    return out.copy(this.root.position).setY(this.root.position.y + this.height * this.root.scale.y);
  }

  faceTo(target: Vector3) {
    this.heading = Math.atan2(target.x - this.root.position.x, target.z - this.root.position.z);
  }

  update(dt: number, time: number) {
    const t = time + this.phase;
    this.model.scale.y = 1 + Math.sin(t * 2.1) * 0.008;
    this.root.rotation.y += wrapAngle(this.heading - this.root.rotation.y) * damp(4, dt);
    this.wave += (this.waving - this.wave) * damp(5, dt);
    if (this.arm) this.arm.rotation.z = this.wave * (0.12 + Math.sin(t * 7) * 0.32);
    if (this.tail) this.tail.rotation.set(Math.sin(t * 1.3) * 0.08, Math.sin(t * 1.9) * 0.28, 0);
  }
}
