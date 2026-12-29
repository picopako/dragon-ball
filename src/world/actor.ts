import {
  BackSide, BufferAttribute, BufferGeometry, Group, Matrix4, Mesh, MeshDepthMaterial, Object3D, ShaderMaterial, Sphere, Vector3,
  type Material,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { quantizeAttributes } from '../core/cull';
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
      #include <beginnormal_vertex>
      #include <begin_vertex>
      vec4 p = modelViewMatrix * vec4(transformed, 1.0);
      p.xyz += normalize(normalMatrix * objectNormal) * clamp(-p.z * 0.0011, 0.0016, 0.016) * uEdge;
      gl_Position = projectionMatrix * p;
    }`,
  fragmentShader: 'void main() { gl_FragColor = vec4(0.035, 0.022, 0.018, 1.0); }',
});

function makePosed<T extends Material>(source: T, uParts: { value: Matrix4[] }, count: number): T {
  const m = source.clone() as T;
  m.name = source.name;
  m.onBeforeCompile = (shader, renderer) => {
    source.onBeforeCompile(shader, renderer);
    shader.uniforms.uParts = uParts;
    shader.vertexShader = `attribute float part;\nuniform mat4 uParts[${count}];\n${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nobjectNormal = mat3(uParts[int(part)]) * objectNormal;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\ntransformed = (uParts[int(part)] * vec4(transformed, 1.0)).xyz;');
  };
  m.customProgramCacheKey = () => `fuse${count}|${source.customProgramCacheKey()}`;
  return m;
}

/**
 * 把近景或远景版的各部件并成一张网格：顶点记住自己属于哪个部件，着色器按部件矩阵摆放，
 * 动作与拆开时完全一致，全身绘制从十余次降为 1 次（描边再加 1 次）。
 */
function fuse(lined: Mesh[], plain: Mesh[], edge: ShaderMaterial, height: number) {
  const parts = [...lined, ...plain];
  const geometry = mergeGeometries(parts.map((mesh, id) => {
    const g = mesh.geometry.clone();
    return g.setAttribute('part', new BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(id), 1));
  }));
  quantizeAttributes(geometry);

  const border = new BufferGeometry();
  for (const [name, a] of Object.entries(geometry.attributes)) border.setAttribute(name, a);
  const count = lined.reduce((sum, mesh) => sum + mesh.geometry.index!.count, 0);
  border.setIndex(new BufferAttribute(geometry.index!.array.slice(0, count), 1));
  geometry.boundingSphere = border.boundingSphere = new Sphere(new Vector3(0, height / 2, 0), height * 1.15);

  const uParts = { value: parts.map(() => new Matrix4()) };
  const mesh = new Mesh(geometry, makePosed(parts[0].material as Material, uParts, parts.length));
  const line = new Mesh(border, makePosed(edge, uParts, parts.length));
  line.material.uniforms.uEdge = edge.uniforms.uEdge;
  mesh.customDepthMaterial = makePosed(new MeshDepthMaterial(), uParts, parts.length);
  mesh.castShadow = mesh.receiveShadow = true;

  const inverse = new Matrix4();
  let updatedFrame = -1;
  const syncParts = (renderer: { info: { render: { frame: number } } }) => {
    const f = renderer.info.render.frame;
    if (f === updatedFrame) return;
    updatedFrame = f;
    inverse.copy(mesh.matrixWorld).invert();
    for (let i = 0; i < parts.length; i++) uParts.value[i].multiplyMatrices(inverse, parts[i].matrixWorld);
  };
  mesh.onBeforeRender = line.onBeforeRender = mesh.onBeforeShadow = syncParts;
  for (const part of parts) part.visible = false;
  return { mesh, line };
}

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
    const bare = (mesh: Mesh) => [this.parts.eyes, this.parts.mouth, this.parts.lips, this.parts.fine].includes(mesh.parent!);
    const low = meshes.filter((mesh) => mesh.name.endsWith('_far'));
    const near = meshes.filter((mesh) => !low.includes(mesh));

    if (near.length) {
      const { mesh, line } = fuse(near.filter((m) => !bare(m)), near.filter(bare), this.edge, height);
      mesh.name = near[0].name;
      this.detailed.push(mesh);
      this.lines.push(line);
      mesh.add(line);
      this.root.add(mesh);
    }
    if (low.length) {
      const { mesh, line } = fuse(low.filter((m) => !bare(m)), low.filter(bare), this.edge, height);
      mesh.name = low[0].name;
      this.distant.push(mesh);
      this.lines.push(line);
      mesh.add(line);
      mesh.visible = false;
      this.root.add(mesh);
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
    this.nod += (this.tilt - this.nod) * damp(4, dt);
    head?.rotation.set(Math.sin(t * 2.1 - 0.7) * 0.018 - this.nod, Math.sin(t * 0.37) * 0.10, Math.sin(t * 0.53 + 1) * 0.045);
    const blink = Math.abs(((t % 3.7) - 0.08) / 0.08);
    if (eyes) eyes.scale.y = blink < 1 ? Math.max(0.01, blink) : 1;
    const speak = this.talking ? Math.abs(Math.sin(t * 9) * 0.65 + Math.sin(t * 14.3) * 0.35) : 0;
    if (mouth) mouth.scale.y = this.talking ? 0.2 + 0.8 * speak : 1;
    if (lips) lips.scale.y = Math.max(0.01, speak);
    if (arm) arm.rotation.z = -Math.sign(arm.position.x) * (breath * 0.02 + this.wave * (0.12 + Math.sin(t * 7) * 0.28));
    if (armb) armb.rotation.set(breath * 0.03, 0, -breath * 0.025);
    if (tail) tail.rotation.set(Math.sin(t * 1.3) * 0.10, Math.sin(t * 1.9) * 0.30, 0);
    if (sash) sash.rotation.set(-0.10 + Math.sin(t * 2.6) * 0.12, 0, Math.sin(t * 1.7) * 0.14);
  }
}
