import {
  BackSide, CanvasTexture, Group, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion, SphereGeometry,
  SRGBColorSpace, Vector3,
} from 'three';
import type { Engine } from '../core/engine';
import type { Input } from '../core/input';
import { damp } from '../core/math';
import { Governor } from '../core/quality';
import type { Caption, Hud } from '../ui/hud';
import type { View } from '../world/world';
import { createGloves } from './gloves.mjs';
import { installXR, type XRState } from './pico.mjs';

/** 两眼视野合并后的半对角线，取常见头显的上限。 */
const HALF_ANGLE = 1.15;

/** 头显内的画布面片：固定尺寸，内容变化时才重绘。 */
class Slate {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly context: CanvasRenderingContext2D;
  private key = '';

  constructor(readonly width: number, readonly height: number, metres: number, private readonly offset: Vector3) {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    this.context = canvas.getContext('2d')!;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.generateMipmaps = false;
    map.minFilter = LinearFilter;
    this.mesh = new Mesh(new PlaneGeometry(metres, (metres * height) / width),
      new MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9500;
    this.mesh.visible = false;
  }

  show(key: string, paint: (c: CanvasRenderingContext2D) => void) {
    this.mesh.visible = key !== '';
    if (!key || key === this.key) return;
    this.key = key;
    this.context.clearRect(0, 0, this.width, this.height);
    paint(this.context);
    this.mesh.material.map!.needsUpdate = true;
  }

  place(head: Vector3, facing: Quaternion) {
    this.mesh.quaternion.copy(facing);
    this.mesh.position.copy(this.offset).applyQuaternion(facing).add(head);
  }
}

/** 全空间模式：会话与手势来自移植的 pico.mjs，这里负责输入映射、字幕、白雾与统计面板。 */
export class Immersive {
  readonly state: XRState;
  private readonly overlay = new Group();
  private readonly mist: Mesh<SphereGeometry, MeshBasicMaterial>;
  private readonly caption = new Slate(1024, 300, 1.15, new Vector3(0, -0.54, -1.55));
  private readonly stats = new Slate(640, 392, 0.62, new Vector3(-0.42, 0.42, -1.5));
  private readonly facing = new Quaternion();
  private readonly view: View = { position: new Vector3(), forward: new Vector3(), halfAngle: HALF_ANGLE };

  constructor(private readonly engine: Engine, private readonly input: Input, private readonly hud: Hud, onEnter: () => void, onLeave: () => void) {
    const { quality, scene, renderer, camera } = engine;
    this.mist = new Mesh(new SphereGeometry(0.6, 16, 12),
      new MeshBasicMaterial({ color: '#fdfbf5', side: BackSide, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.mist.frustumCulled = false;
    this.mist.renderOrder = 9000;
    this.overlay.add(this.mist, this.caption.mesh, this.stats.mesh);
    this.state = installXR(renderer, scene, camera, {
      title: '天神殿',
      colors: ['#132a52', '#ffb545', '#fff8e8'],
      sides: 32,
      icon: 'M-30 12 Q-44 -8 -22 -12 Q-14 -32 6 -24 Q24 -30 28 -10 Q46 -4 34 12 Z',
      hint: '抬右手食指指向前进 · 左手捏合交谈',
      controllerHint: '左摇杆移动 · 扳机前进 · B/Y 交谈 · 按下摇杆召唤筋斗云',
      actions: [
        ['筋斗云\n召唤 / 下云', () => input.trigger('nimbus')],
        ['跳到神殿\n升空途中', () => input.trigger('skip')],
        ['帧率面板\n显示 / 隐藏', () => input.trigger('stats')],
      ],
      entryParent: hud.xrSlot,
      gloves: createGloves(),
      quality: quality.now,
      watch: (_, apply) => new Governor([
        () => { quality.thin(); apply.foveation(Math.max(0.8, quality.now.foveation)); },
        () => { quality.thin(); apply.foveation(1); },
        () => apply.frameRate(72),
      ], engine.downgraded(true)),
      dismiss: () => true,
      enter: () => {
        scene.add(this.overlay);
        engine.perf.reset();
        engine.perf.restart();
        this.samples = null;
        onEnter();
      },
      leave: () => {
        this.overlay.removeFromParent();
        this.release();
        engine.perf.reset();
        onLeave();
        setTimeout(() => engine.resize()); // 等 three 先恢复画布
      },
      release: () => this.release(),
    });
  }

  get active() {
    return this.state.active;
  }

  private release() {
    this.input.drive = null;
  }

  /** 读取头显姿态并写入统一输入。返回 false 表示本帧没有有效姿态。 */
  begin(now: number, frame?: XRFrame) {
    const { state, input } = this;
    if (!state.begin(now, frame)) return false;
    // 转身量并入角色朝向；俯仰只由真实头部决定，减少眩晕
    input.lookX += state.turn;
    state.turn = state.pitch = 0;
    const d = state.rayDirection;
    input.drive = {
      x: state.steer, y: state.thrust, lift: state.lift, boost: state.grip,
      yaw: Math.atan2(-d.x, -d.z), pitch: Math.asin(Math.max(-1, Math.min(1, d.y))),
    };
    if (state.pressed) input.trigger('interact');
    if (state.quick) input.trigger('nimbus');
    return true;
  }

  /** 头部走动的水平位移（世界坐标）。 */
  absorb() {
    return this.state.absorb();
  }

  /** 角色移动之后调用：摆放双眼并返回本帧视点。 */
  settle(): View {
    this.state.settle();
    this.view.position.copy(this.state.head);
    this.view.forward.copy(this.state.look);
    return this.view;
  }

  /** 更新头显内的字幕、白雾与统计面板。 */
  present(dt: number, mist: number) {
    const { state, hud } = this;
    this.facing.slerp(state.orientation, damp(7, dt));
    this.mist.position.copy(state.head);
    this.mist.material.opacity = mist;
    this.mist.visible = mist > 0.01;
    this.caption.place(state.head, this.facing);
    this.stats.place(state.head, this.facing);
    const c = state.menu ? null : hud.caption(state.source === 'controller' ? '按 B / Y' : '左手捏合');
    this.caption.show(c ? `${c.who}|${c.line}|${c.more}` : '', (g) => paintCaption(g, c!));
    const text = hud.showStats ? hud.statsText : '';
    this.stats.show(text, (g) => paintStats(g, text));
  }

  /** 会话图层的采样数，画过一帧后读一次；null 表示还没读到。 */
  private samples: number | null = null;

  draw = () => {
    this.state.draw();
    if (this.samples !== null || !this.active) return;
    const gl = this.engine.renderer.getContext() as WebGL2RenderingContext;
    this.samples = gl.getParameter(gl.SAMPLES);
  };

  /**
   * 图层实际值。注视点必须直接读图层的 fixedFoveation：three 的 getFoveation() 只会返回请求值，
   * 浏览器不支持时照样报数。图层属性为 null / undefined 即未生效。
   */
  layerText() {
    const { renderer, quality } = this.engine;
    const layer = renderer.xr.getBaseLayer() as Partial<XRWebGLLayer & XRProjectionLayer> | null;
    if (!layer) return '图层 —';
    const projection = layer.textureWidth !== undefined;
    const level = layer.fixedFoveation;
    const direct = renderer.getContext().getExtension('WEBGL_multisampled_render_to_texture');
    return `${projection ? '投影层' : 'GL层'} ${layer.textureWidth ?? layer.framebufferWidth}x${layer.textureHeight ?? layer.framebufferHeight} AA${this.samples ?? '—'}${projection ? (direct ? ' 片上解析' : ' 显式解析') : ''}`
      + `\n注视点 实际 ${level === null || level === undefined ? '无（未生效）' : level.toFixed(2)} / 请求 ${quality.now.foveation}`;
  }

  watch(ms: number, busy: boolean) {
    this.state.governor?.sample(ms, busy);
  }

  get level() {
    return this.state.governor?.level ?? 0;
  }

  get tierLabel() {
    return this.engine.quality.now.label;
  }
}

function paintCaption(g: CanvasRenderingContext2D, { who, line, more }: Caption) {
  const lines: string[] = [];
  g.font = '600 44px system-ui, sans-serif';
  let row = '';
  for (const ch of line) {
    if (g.measureText(row + ch).width > 900) {
      lines.push(row);
      row = '';
    }
    row += ch;
  }
  if (row) lines.push(row);
  const top = who ? 74 : 24;
  const height = top + lines.length * 58 + (more ? 50 : 16);
  g.fillStyle = 'rgba(19, 42, 82, 0.86)';
  g.beginPath();
  g.roundRect(4, 4, 1016, Math.min(292, height), 28);
  g.fill();
  g.textBaseline = 'top';
  g.textAlign = 'center';
  if (who) {
    g.fillStyle = '#ffb545';
    g.font = '600 36px system-ui, sans-serif';
    g.fillText(who, 512, 24);
  }
  g.fillStyle = '#fff8e8';
  g.font = '600 44px system-ui, sans-serif';
  lines.slice(0, 3).forEach((l, i) => g.fillText(l, 512, top + i * 58));
  if (more) {
    g.fillStyle = '#ffd98c';
    g.font = '30px system-ui, sans-serif';
    g.fillText(more, 512, top + Math.min(3, lines.length) * 58 + 2);
  }
}

function paintStats(g: CanvasRenderingContext2D, text: string) {
  g.fillStyle = 'rgba(10, 22, 46, 0.82)';
  g.fillRect(0, 0, 640, 392);
  g.fillStyle = '#fff8e8';
  g.font = '30px ui-monospace, monospace';
  g.textBaseline = 'top';
  text.split('\n').forEach((l, i) => g.fillText(l, 20, 18 + i * 44, 600));
}
