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
import { stride } from './teleport';
import { WorldInteract, type WorldInteractContext } from './world-interact';

/** 两眼视野合并后的半对角线，取常见头显的上限。 */
const HALF_ANGLE = 1.15;

/** 头显内的画布面片：固定尺寸，内容变化时才重绘。 */
class Slate {
  readonly mesh: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly context: CanvasRenderingContext2D;
  private key = '';

  constructor(readonly width: number, readonly height: number, metres: number, readonly offset: Vector3) {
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

/** 头显内常驻的一行说明：当前输入方式 + 此刻可用的操作。 */
function guide(input: XRInputMode, mode: WorldInteractContext['mode'], smooth: boolean) {
  const turn = smooth ? '右摇杆转身' : '右摇杆转身 30°';
  if (input === 'controller') {
    return mode === 'walk' ? `手柄 · 左摇杆走 · ${turn} · 扳机瞬移 · 侧键加速 · A/X 菜单`
      : mode === 'ascent' ? '手柄 · 左摇杆调整航向 · 右摇杆转身 · 侧键加速 · A/X 菜单'
        : `手柄 · 左摇杆飞 · ${turn}、上下升降 · 扳机前进 · 按下摇杆下云`;
  }
  if (input === 'hand') {
    return mode === 'walk' ? '手势 · 食指指地面、捏合瞬移 · 握拳拖动转身 · 翻掌开菜单'
      : '手势 · 食指指向飞行 · 抬左手加速 · 握拳拖动转身 · 翻掌开菜单';
  }
  return '注视 · 只能选中目标 · 移动请拿起手柄，或抬手用食指指地面';
}

/** 切换输入方式时说明放大显示的时长。 */
const GUIDE_LARGE_MS = 6000;
const GUIDE_HIGH = new Vector3(0, 0.46, -1.75), GUIDE_LOW = new Vector3(0, -0.84, -1.75);
const TURN_KEY = 'dragon-ball.smooth-turn';

/** 全空间模式：会话、输入优先级（手柄 → 手势 → 注视只选中）、世界交互与瞬移、头显内字幕和统计面板。 */
export class Immersive {
  readonly state: XRState;
  readonly interact: WorldInteract;
  private readonly overlay = new Group();
  private readonly mist: Mesh<SphereGeometry, MeshBasicMaterial>;
  /** 字幕位于视线下方 1.75 m，水平归零平滑跟随，不糊脸也不倾斜。 */
  private readonly caption = new Slate(1024, 300, 1.18, new Vector3(0, -0.50, -1.75));
  private readonly status = new Slate(1280, 108, 1.3, GUIDE_HIGH.clone());
  private readonly stats = new Slate(640, 480, 0.62, new Vector3(-0.46, 0.44, -1.6));
  private readonly facing = new Quaternion();
  private readonly targetFacing = new Quaternion();
  private readonly euler = new Euler(0, 0, 0, 'YXZ');
  private readonly view: View = { position: new Vector3(), forward: new Vector3(), halfAngle: HALF_ANGLE };
  private lastMode: XRInputMode | null = null;
  private largeUntil = 0;
  /** 首次从标题页进入全空间时展示 3D 欢迎/模式选择面板（对齐 starflight）。 */
  choosing = false;
  private mode: WorldInteractContext['mode'] = 'title';
  /** 菜单当前页。 */
  private settings = false;
  private turned = false;
  /** 右摇杆平滑转身；默认分段，每次 30°，不容易晕。 */
  smoothTurn = false;
  private heading = 0;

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
    try { this.smoothTurn = localStorage.getItem(TURN_KEY) === '1'; } catch { /* 隐私模式 */ }
    const skipOrStats = () => (onSkipOrStats ? onSkipOrStats() : input.trigger('skip'));
    const turnPage = (on: boolean) => () => { this.settings = on; this.turned = true; };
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
      hint: '食指指地面、捏合瞬移 · 捏合选中 · 握拳拖动转身 · 骑云时食指指向飞行',
      controllerHint: '左摇杆走 · 右摇杆转身 · 扳机瞬移/选中 · 侧键加速 · B/Y 交谈 · 按下摇杆唤云',
      gazeHint: '注视只能选中目标 · 移动请拿起手柄或抬手 · 看右下角徽记开菜单',
      actions: [
        ['筋斗云\n召唤 / 下云', () => input.trigger('nimbus')],
        ['精神时光屋\n进入 / 返回', () => onPortalShortcut?.()],
        ['移动与设置\n转身方式 / 帧率', turnPage(true)],
      ],
      walking: () => this.mode === 'walk',
      smoothTurn: () => this.smoothTurn,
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
      } : this.settings ? {
        title: '移动与设置',
        actions: [
          [`转身方式\n${this.smoothTurn ? '平滑' : '分段 30°'}`, () => {
            this.smoothTurn = !this.smoothTurn;
            this.turned = true;
            try { localStorage.setItem(TURN_KEY, this.smoothTurn ? '1' : '0'); } catch { /* 隐私模式 */ }
          }],
          ['向前一步\n约 3 米', () => {
            const to = this.mode === 'walk' ? stride(world, this.feet, this.state.look) : null;
            if (to) this.hop(to);
            else hud.toast('前方没有落脚点');
          }],
          [this.mode === 'ascent' ? '跳到神殿' : '帧率面板', skipOrStats],
          ['返回', turnPage(false)],
        ],
      } : {
        title: '天神殿',
        actions: [
          ['筋斗云\n召唤 / 下云', () => input.trigger('nimbus')],
          ['精神时光屋\n进入 / 返回', () => onPortalShortcut?.()],
          ['移动与设置\n转身方式 / 帧率', turnPage(true)],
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
      dismiss: () => {
        const stay = this.turned;
        this.turned = false;
        return !stay;
      },
      enter: () => {
        scene.add(this.overlay);
        hud.setImmersive(true);
        engine.perf.reset();
        engine.perf.restart();
        this.samples = null;
        this.lastMode = null;
        this.settings = false;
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
      this.largeUntil = now + GUIDE_LARGE_MS;
    }
    input.lookX += state.turn;
    state.turn = state.pitch = 0;
    if (!state.menu) this.settings = false;
    const d = state.rayDirection, walking = this.mode === 'walk', stick = state.inputMode === 'controller';
    // 步行跟着头的朝向走；低头看脚下时水平分量太小，沿用之前的朝向
    if (Math.hypot(state.look.x, state.look.z) > 0.25) this.heading = Math.atan2(-state.look.x, -state.look.z);
    // 步行时只有摇杆能推着走：扳机与食指用来瞬移和选中。骑云时扳机瞄着可选中的目标也不前冲
    const suppressThrust = stick ? state.triggerHeld && (walking || this.interact.aimingInteractable) : walking;
    input.drive = {
      x: state.steer,
      y: suppressThrust ? 0 : state.thrust,
      lift: state.lift,
      boost: state.grip,
      yaw: walking ? this.heading : Math.atan2(-d.x, -d.z),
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

  /** 更新目标选中与抛物线瞬移。 */
  updateInteract(now: number, ctx: WorldInteractContext) {
    this.mode = ctx.mode;
    this.feet.copy(ctx.player);
    this.hop = ctx.teleportTo;
    this.interact.update(now, this.state, ctx);
  }

  private readonly feet = new Vector3();
  private hop: (to: Vector3) => void = () => undefined;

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
    // 常驻小字在视线下方；刚切换输入方式时放大到上方
    const large = now < this.largeUntil;
    this.status.offset.copy(large ? GUIDE_HIGH : GUIDE_LOW);
    if (large && hud.showStats) this.status.offset.y += 0.32; // 让开左上的统计面板
    this.status.mesh.scale.setScalar(large ? 1.2 : 0.9);
    this.status.place(state.head, this.facing);
    this.stats.place(state.head, this.facing);

    const keyHint = state.inputMode === 'controller' ? '按扳机或 B/Y '
      : state.inputMode === 'hand' ? '捏合' : '凝视 1 秒';
    const c = state.menu ? null : hud.caption(keyHint);
    this.caption.show(c ? `${c.who}|${c.line}|${c.more}` : '', (g) => paintCaption(g, c!));

    const banner = state.menu || this.mode === 'title' ? '' : guide(state.inputMode, this.mode, this.smoothTurn);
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
  g.roundRect(8, 8, 1264, 92, 46);
  g.fill();
  g.lineWidth = 3;
  g.strokeStyle = '#ffb545';
  g.stroke();
  g.fillStyle = '#fff8e8';
  g.font = '600 38px system-ui, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.fillText(text, 640, 54, 1216);
}

function paintStats(g: CanvasRenderingContext2D, text: string) {
  g.fillStyle = 'rgba(10, 22, 46, 0.82)';
  g.fillRect(0, 0, 640, 480);
  g.fillStyle = '#fff8e8';
  g.font = '30px ui-monospace, monospace';
  g.textBaseline = 'top';
  text.split('\n').forEach((l, i) => g.fillText(l, 20, 18 + i * 44, 600));
}
