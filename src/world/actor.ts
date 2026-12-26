import { BackSide, Group, Mesh, Object3D, ShaderMaterial, Vector3 } from 'three';
import { damp, smoothstep, wrapAngle } from '../core/math';

/** 描边在这段距离内按宽度收到零（米），不硬切，所以看不到描边突然消失。 */
const EDGE_FADE = [14, 22] as const;

/** 描边：沿法线外扩的背面。线宽随距离增长，远近看都是一条细线；uEdge 是渐隐用的宽度倍率。 */
const outline = () => new ShaderMaterial({
  side: BackSide,
  uniforms: { uEdge: { value: 1 } },
  vertexShader: /* glsl */ `
    uniform float uEdge;
    void main() {
      vec4 p = modelViewMatrix * vec4(position, 1.0);
      p.xyz += normalize(normalMatrix * normal) * clamp(-p.z * 0.0011, 0.0016, 0.016) * uEdge;
      gl_Position = projectionMatrix * p;
    }`,
  fragmentShader: 'void main() { gl_FragColor = vec4(0.035, 0.022, 0.018, 1.0); }',
});

/**
 * 角色：没有骨骼，靠部件绕枢轴转动。部件约定见 tools/blender/characters.py：
 * _body 根部件，_head / _eyes / _arm（挥手）/ _armb（另一只手）/ _tail / _sash 都可缺省。
 */
export class Actor {
  readonly root = new Group();
  /** 目标朝向（绕 Y，0 表示面向 +Z）。 */
  heading = 0;
  waving = 0;
  /** 正在说话：嘴部开合。 */
  talking = false;
  private readonly parts: Partial<Record<'body' | 'head' | 'eyes' | 'mouth' | 'lips' | 'fine' | 'arm' | 'armb' | 'tail' | 'sash', Object3D>> = {};
  private wave = 0;
  private readonly detailed: Mesh[] = [];
  private readonly distant: Mesh[] = [];
  private readonly lines: Mesh[] = [];
  private readonly edge = outline();
  private far = false;

  /** @param range 换成减面网格的距离（米，按镜头算） */
  constructor(model: Group, readonly height: number, private readonly phase = 0, private readonly range = 16) {
    this.root.add(model);
    const meshes: Mesh[] = [];
    model.traverse((o) => {
      if (o instanceof Mesh) meshes.push(o);
      else {
        const part = /_(body|head|eyes|mouth|lips|fine|armb|arm|tail|sash)$/.exec(o.name)?.[1];
        if (part) this.parts[part as keyof typeof this.parts] = o;
      }
    });
    for (const mesh of meshes) {
      const low = mesh.name.endsWith('_far');
      mesh.visible = !low;
      mesh.castShadow = mesh.receiveShadow = true;
      (low ? this.distant : this.detailed).push(mesh);
      if ([this.parts.eyes, this.parts.mouth, this.parts.lips, this.parts.fine].includes(mesh.parent!)) continue;
      const line = new Mesh(mesh.geometry, this.edge);
      this.lines.push(line);
      mesh.add(line);
    }
  }

  place(position: Vector3, heading: number, scale = 1) {
    this.root.position.copy(position);
    this.root.scale.setScalar(scale);
    this.heading = this.root.rotation.y = heading;
    return this;
  }

  private tilt = 0;
  private nod = 0;

  headPosition(out: Vector3) {
    return out.copy(this.root.position).setY(this.root.position.y + this.height * this.root.scale.y);
  }

  /** 按镜头距离选网格（留 6% 回差）并渐隐描边。减面网格也带描边，切换的一刻轮廓线不变。 */
  detail(distance: number) {
    this.far = this.distant.length > 0 && distance > this.range * (this.far ? 0.94 : 1.06);
    for (const o of this.detailed) o.visible = !this.far;
    for (const o of this.distant) o.visible = this.far;
    const edge = this.edge.uniforms.uEdge.value = 1 - smoothstep(EDGE_FADE[0], EDGE_FADE[1], distance);
    for (const o of this.lines) o.visible = edge > 0.02;
  }

  /** 身体转向目标，头再抬起或低下看它的脸（俯仰夹在 -0.2～0.5 弧度，约 -11°～29°）。target 为脚底位置。 */
  faceTo(target: Vector3, eyes = 1.6) {
    const { x, y, z } = this.root.position;
    const dx = target.x - x, dz = target.z - z;
    this.heading = Math.atan2(dx, dz);
    const rise = target.y + eyes - (y + this.height * 0.8);
    this.tilt = Math.max(-0.2, Math.min(0.5, Math.atan2(rise, Math.hypot(dx, dz))));
  }

  update(dt: number, time: number) {
    const t = time + this.phase;
    const { body, head, eyes, mouth, lips, arm, armb, tail, sash } = this.parts;
    const breath = Math.sin(t * 2.1);
    this.root.rotation.y += wrapAngle(this.heading - this.root.rotation.y) * damp(4, dt);
    this.wave += (this.waving - this.wave) * damp(5, dt);
    body?.scale.set(1 + breath * 0.006, 1 + breath * 0.010, 1 + breath * 0.012);
    // 头比胸口慢半拍，偶尔歪一下
    this.nod += (this.tilt - this.nod) * damp(4, dt);
    head?.rotation.set(Math.sin(t * 2.1 - 0.7) * 0.018 - this.nod, Math.sin(t * 0.37) * 0.10, Math.sin(t * 0.53 + 1) * 0.045);
    // 每 3.7 秒眨一次眼，历时约 0.16 秒
    const blink = Math.abs(((t % 3.7) - 0.08) / 0.08);
    if (eyes) eyes.scale.y = blink < 1 ? Math.max(0.01, blink) : 1;
    // 说话时两个不同频率叠加，开合才不机械
    const speak = this.talking ? Math.abs(Math.sin(t * 9) * 0.65 + Math.sin(t * 14.3) * 0.35) : 0;
    if (mouth) mouth.scale.y = this.talking ? 0.2 + 0.8 * speak : 1;
    if (lips) lips.scale.y = Math.max(0.01, speak);
    // 哪只手挥取决于模型（卡林仙人右手拄杖），转向按枢轴所在的一侧取反
    if (arm) arm.rotation.z = -Math.sign(arm.position.x) * (breath * 0.02 + this.wave * (0.12 + Math.sin(t * 7) * 0.28));
    if (armb) armb.rotation.set(breath * 0.03, 0, -breath * 0.025);
    if (tail) tail.rotation.set(Math.sin(t * 1.3) * 0.10, Math.sin(t * 1.9) * 0.30, 0);
    if (sash) sash.rotation.set(-0.10 + Math.sin(t * 2.6) * 0.12, 0, Math.sin(t * 1.7) * 0.14);
  }
}
