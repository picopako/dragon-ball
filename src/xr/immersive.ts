import {
  BackSide, CanvasTexture, Euler, Group, LinearFilter, Mesh, MeshBasicMaterial, PlaneGeometry, Quaternion,
  SphereGeometry, SRGBColorSpace, Vector3,
} from 'three';
import type { Engine } from '../core/engine';
import type { Input } from '../core/input';
import { damp } from '../core/math';
import { Governor } from '../core/quality';
import type { Caption, Hud } from '../ui/hud';
import type { View, World } from '../world/world';
import { createGloves } from './gloves.mjs';
import { installXR, type XRInputMode, type XRState } from './pico.mjs';
import { WorldInteract, type WorldInteractContext } from './world-interact';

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

const MODE_BANNER: Record<XRInputMode, string> = {
  hand: '手势模式 · 捏合选中 · 翻掌 1 秒开菜单 · 食指指向前进',
  controller: '手柄模式 · 扳机选中/前进 · 摇杆移动 · 按住侧键瞬移 · A/X 开菜单',
  gaze: '注视模式 · 凝视目标或地面 1 秒选中/瞬移 · 看右下角徽记开菜单',
  head: '头瞄模式 · 凝视目标或地面 1 秒选中/瞬移 · 看右下角徽记开菜单',
};

/** 全空间模式：会话、降级链（手势→手柄→注视）、世界交互与瞬移、头显内字幕和统计面板。 */
export class Immersive {
  readonly state: XRState;
  readonly interact: WorldInteract;
  private readonly overlay = new Group();
  private readonly mist: Mesh<SphereGeometry, MeshBasicMaterial>;
  /** 字幕位于视线下方 1.75 m，水平归零平滑跟随，不糊脸也不倾斜。 */
  private readonly caption = new Slate(1024, 300, 1.18, new Vector3(0, -0.50, -1.75));
  private readonly status = new Slate(1024, 108, 1.05, new Vector3(0, 0.48, -1.75));
  private readonly stats = new Slate(640, 480, 0.62, new Vector3(-0.46, 0.44, -1.6));
  private readonly facing = new Quaternion();
  private readonly targetFacing = new Quaternion();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly view: View = { position: new Vector3(), forward: new Vector3(), halfAngle: HALF_ANGLE };
  private lastMode: XRInputMode | null = null;
  private statusUntil = 0;
  /** 首次从标题页进入全空间时展示 3D 欢迎/模式选择面板（对齐 starflight）。 */
  choosing = false;
  private walkMode = false;

  constructor(
    private readonly engine: Engine,
    world: World,
    private readonly input: Input,
    private readonly hud: Hud,
    onEnter: () => boolean,
    onLeave: () => void,
    onChooseMode: (mode: 'ascent' | 'walk') => void,
    onPortalShortcut?: () => void,
    onSkipOrStats?: () => void,
  ) {
    const { quality, scene, renderer, camera } = engine;
    this.interact = new WorldInteract(world);
    this.mist = new Mesh(new SphereGeometry(0.6, 16, 12),
      new MeshBasicMaterial({ color: '#fdfbf5', side: BackSide, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }));
    this.mist.frustumCulled = false;
    this.mist.renderOrder = 9000;
    this.overlay.add(this.mist, this.caption.mesh, this.status.mesh, this.stats.mesh, this.interact.group);
    this.state = installXR(renderer, scene, camera, {
      title: '天神殿',
      colors: ['#132a52', '#ffb545', '#fff8e8'],
      sides: 32,
      icon: 'M-30 12 Q-44 -8 -22 -12 Q-14 -32 6 -24 Q24 -30 28 -10 Q46 -4 34 12 Z',
      hint: '捏合选中或瞬移 · 翻掌 1 秒开菜单 · 右手食指指向前进',
      controllerHint: '左摇杆移动 · 扳机选中/前进 · 侧键瞬移 · B/Y 交谈 · 摇杆按下唤云',
      gazeHint: '凝视目标或地面 1 秒选中/瞬移 · 看右下角徽记开菜单',
      actions: [
        ['筋斗云\n召唤 / 下云', () => input.trigger('nimbus')],
        ['精神时光屋\n进入 / 返回', () => onPortalShortcut?.()],
        ['跳到神殿\n或帧率面板', () => (onSkipOrStats ? onSkipOrStats() : input.trigger('skip'))],
      ],
      choosing: () => this.choosing,
      page: () => (this.choosing ? {
        title: '天神殿 · 全空间体验',
        choice: [
          '乘筋斗云沿卡林塔盘旋升空，途经卡林仙人抵达神殿',
          '直接落在天神殿广场，1:1 漫步、瞬移与进出时光屋',
        ],
        actions: [
          ['筋斗云启程', () => { this.choosing = false; onChooseMode('ascent'); }],
          ['直达天神殿', () => { this.choosing = false; onChooseMode('walk'); }],
          ['', () => undefined],
        ],
      } : {
        title: '天神殿',
        actions: [
          ['筋斗云\n召唤 / 下云', () => input.trigger('nimbus')],
          ['精神时光屋\n进入 / 返回', () => onPortalShortcut?.()],
          ['跳到神殿\n或帧率面板', () => (onSkipOrStats ? onSkipOrStats() : input.trigger('skip'))],
        ],
      }),
      entryParent: hud.xrSlot,
      gloves: createGloves(),
      quality: quality.now,
      onAvailable: (btn) => hud.xrAvailable(btn),
      watch: (_, apply) => new Governor([
        ...quality.below.map((name) => () => {
          const message = engine.drop(name);
          apply.foveation(name === 'low' ? 1 : Math.max(0.8, quality.now.foveation));
          return message + (quality.remember(name) ? '。分辨率下次进入时降低' : '');
        }),
        // 到底就停：不降刷新率，如实告诉玩家
        () => {
          apply.foveation(1);
          return '已到最低画质，不会再降';
        },
      ], (message) => engine.onDowngrade(message)),
      dismiss: () => true,
      enter: () => {
        scene.add(this.overlay);
        hud.setImmersive(true);
        engine.perf.reset();
        engine.perf.restart();
        this.samples = null;
        this.lastMode = null;
        this.statusUntil = performance.now() + 7000;
        this.choosing = onEnter();
      },
      leave: () => {
        this.choosing = false;
        this.overlay.removeFromParent();
        this.interact.reset();
        hud.setImmersive(false);
        this.release();
        engine.perf.reset();
        quality.settleScale();
        onLeave();
        setTimeout(() => engine.resize());
      },
      release: () => this.release(),
    });
  }

  get active() {
    return this.state.active;
  }

  get eyeHeight() {
    return this.state.eyeHeight;
  }

  get inputMode() {
    return this.state.inputMode;
  }

  private release() {
    this.input.drive = null;
    this.interact.reset();
  }

  /** 读取头显姿态并写入统一输入。返回 false 表示本帧没有有效姿态。 */
  begin(now: number, frame?: XRFrame) {
    const { state, input } = this;
    if (!state.begin(now, frame)) return false;
    if (state.inputMode !== this.lastMode) {
      this.lastMode = state.inputMode;
      this.statusUntil = now + 6000;
    }
    input.lookX += state.turn;
    state.turn = state.pitch = 0;
    const d = state.rayDirection;
    // 步行模式下手柄扳机专用于世界射线选中（移动靠左摇杆、瞬移靠侧键），不再误触前冲；
    // 骑云模式下若瞄准世界可交互物同样抑制前冲。
    const suppressThrust = state.inputMode === 'controller' && state.triggerHeld && (this.walkMode || this.interact.aimingInteractable);
    input.drive = {
      x: state.steer,
      y: suppressThrust ? 0 : state.thrust,
      lift: state.lift,
      boost: state.grip,
      yaw: Math.atan2(-d.x, -d.z),
      pitch: Math.asin(Math.max(-1, Math.min(1, d.y))),
    };
    if (state.pressed && !this.interact.aimed) input.trigger('interact');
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

  /** 更新场景可交互物体射线拾取、注视停留选中与地面瞬移。 */
  updateInteract(now: number, ctx: WorldInteractContext) {
    this.walkMode = ctx.mode === 'walk';
    this.interact.update(now, this.state, ctx);
  }

  /** 更新头显内的字幕、输入模式提示、白雾与统计面板。 */
  present(dt: number, now: number, mist: number) {
    const { state, hud } = this;
    // 水平归零（z=0），避免歪头导致字幕斜着糊在眼前
    this.euler.setFromQuaternion(state.orientation, 'YXZ');
    this.euler.z = 0;
    this.euler.x = Math.max(-0.45, Math.min(0.45, this.euler.x));
    this.targetFacing.setFromEuler(this.euler);
    this.facing.slerp(this.targetFacing, damp(7, dt));

    this.mist.position.copy(state.head);
    this.mist.material.opacity = mist;
    this.mist.visible = mist > 0.01;
    this.caption.place(state.head, this.facing);
    this.status.place(state.head, this.facing);
    this.stats.place(state.head, this.facing);

    const keyHint = state.inputMode === 'controller' ? '按扳机或 B/Y '
      : state.inputMode === 'hand' ? '捏合' : '凝视 1 秒';
    const c = state.menu ? null : hud.caption(keyHint);
    this.caption.show(c ? `${c.who}|${c.line}|${c.more}` : '', (g) => paintCaption(g, c!));

    const showStatus = !state.menu && now < this.statusUntil;
    const banner = showStatus ? MODE_BANNER[state.inputMode] : '';
    this.status.show(banner, (g) => paintStatus(g, banner));

    const text = hud.showStats ? hud.statsText : '';
    this.stats.show(text, (g) => paintStats(g, text));
  }

  private samples: number | null = null;

  draw = () => {
    this.state.draw();
    if (this.samples !== null || !this.active) return;
    const gl = this.engine.renderer.getContext() as WebGL2RenderingContext;
    this.samples = gl.getParameter(gl.SAMPLES);
  };

  layerText() {
    const { renderer, quality } = this.engine;
    const layer = renderer.xr.getBaseLayer() as Partial<XRWebGLLayer & XRProjectionLayer> | null;
    if (!layer) return '图层 —';
    const projection = layer.textureWidth !== undefined;
    const level = layer.fixedFoveation;
    const direct = renderer.getContext().getExtension('WEBGL_multisampled_render_to_texture');
    return `${projection ? '投影层' : 'GL层'} ${layer.textureWidth ?? layer.framebufferWidth}x${layer.textureHeight ?? layer.framebufferHeight} AA${this.samples ?? '—'}${projection ? (direct ? ' 片上解析' : ' 显式解析') : ''}`
      + `\n空间 ${this.state.referenceSpaceType} · 输入 ${this.state.inputMode} · 注视点 ${level === null || level === undefined ? '无' : level.toFixed(2)}/${quality.now.foveation}`;
  }

  watch(ms: number, busy: boolean) {
    this.state.governor?.sample(ms, busy);
  }

  get level() {
    return this.state.governor?.level ?? 0;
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
  g.fillStyle = 'rgba(19, 42, 82, 0.88)';
  g.beginPath();
  g.roundRect(4, 4, 1016, Math.min(292, height), 28);
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = 'rgba(255, 181, 69, 0.7)';
  g.stroke();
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

function paintStatus(g: CanvasRenderingContext2D, text: string) {
  g.fillStyle = 'rgba(19, 42, 82, 0.84)';
  g.beginPath();
  g.roundRect(8, 8, 1008, 92, 46);
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = '#ffb545';
  g.stroke();
  g.fillStyle = '#fff8e8';
  g.font = '600 32px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 512, 54, 960);
}

function paintStats(g: CanvasRenderingContext2D, text: string) {
  g.fillStyle = 'rgba(10, 22, 46, 0.82)';
  g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#fff8e8';
  g.font = '30px ui-monospace, monospace';
  g.textBaseline = 'top';
  text.split('\n').forEach((l, i) => g.fillText(l, 20, 18 + i * 44, 600));
}
