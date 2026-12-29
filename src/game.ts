import { Vector3 } from 'three';
import { CLOUD_Y, LOOKOUT_Y, REDUCED_MOTION, TOUCH } from './core/config';
import type { Engine } from './core/engine';
import type { Input } from './core/input';
import { clamp, damp, lookDir, smoothstep, wrapAngle } from './core/math';
import { Ascent } from './player/ascent';
import { CameraRig } from './player/cameraRig';
import type { Nimbus } from './player/nimbus';
import { Walker } from './player/walker';
import { DIALOGUE, KORIN_HAIL, NPC_NAMES, type NpcId } from './story';
import type { Hud } from './ui/hud';
import type { Actor } from './world/actor';
import type { View, World } from './world/world';
import type { Immersive } from './xr/immersive';

/** title 开场 → ascent 导轨升空 → walk 步行 ⇄ ride 骑云（summon 为召唤途中） */
export type Mode = 'title' | 'ascent' | 'walk' | 'summon' | 'ride';

const RIDER_EYE = 1.5;
const LOOKOUT_VIEW = new Vector3(0, LOOKOUT_Y - 4, 0);

/** 玩法状态机：串联载具、步行、镜头、对话与目标。 */
export class Game {
  mode: Mode = 'title';
  /** 骑乘时是否第一人称。 */
  firstPersonRide = true;
  readonly walker: Walker;
  readonly rig: CameraRig;
  readonly ascent = new Ascent();
  private time = 0;
  private talking: { id: NpcId; index: number } | null = null;
  private hail = 0;
  private hailed = false;
  /** 传送时的闪白：phase 0→1 变白，执行 action，再 1→0。 */
  private flash: { level: number; rising: boolean; action: () => void } | null = null;
  private mist = 0;
  private summonFrom = new Vector3();
  private summonT = 0;
  private insideSeconds = 0;
  private statsAt = 0;
  /** 统计面板里的贴图进度。 */
  textures: () => string = () => '';
  /** 头显会话；未进入全空间时 active 为 false。 */
  xr: Immersive | null = null;
  /** 按头显的宽视野裁剪（基准测试模拟双眼时使用）。 */
  wide = false;

  constructor(
    private readonly engine: Engine, private readonly world: World, readonly nimbus: Nimbus,
    private readonly input: Input, private readonly hud: Hud,
  ) {
    this.walker = new Walker(world);
    this.rig = new CameraRig(engine.camera, world);
    nimbus.root.visible = false;
    world.setRegion('lookout', true);
    hud.onStart = () => this.start();
  }

  /** 传送与过渡期间的停顿不计入降档判断。 */
  get busy() {
    return !!this.flash || this.mode === 'title';
  }

  /** 白幕正在合上：此刻排进去的重编译会在全白时执行。 */
  get covered() {
    return !!this.flash?.rising;
  }

  private get immersive() {
    return !!this.xr?.active;
  }

  /** 基准测试：直接进入骑乘，由 Bench 摆放机位。 */
  benchmark() {
    this.hud.begin();
    this.mode = 'ride';
    this.nimbus.root.visible = true;
    this.rig.cut();
    this.engine.setNear(0.2);
  }

  /** 打开或关闭暂停面板。标题页与头显内没有这个面板。 */
  menu(on: boolean) {
    if (on && (this.mode === 'title' || this.immersive)) return;
    const { quality, level } = this.engine;
    const status = `当前实际：${quality.describe()}，${level ? `自适应第 ${level} 级（0 最好）` : '全部效果'}`;
    this.input.reset();
    this.hud.pause(on, status);
    if (on) document.exitPointerLock?.(); // 菜单里要用鼠标
    else this.input.lock();
  }

  /** 进入全空间：若仍在标题页返回 true 以弹出 3D 欢迎/模式面板，否则从当前位置继续。 */
  enterXR(): boolean {
    this.hud.pause(false);
    this.firstPersonRide = true;
    this.rig.cut();
    return this.mode === 'title';
  }

  /** 3D 欢迎面板选定模式后开始体验（头显内绝不调用 requestPointerLock）。 */
  chooseXRMode(choice: 'ascent' | 'walk') {
    if (choice === 'ascent') {
      this.start(true);
    } else {
      this.hud.begin();
      this.land(new Vector3(0, LOOKOUT_Y, 50.8), 0, 0.2);
    }
  }

  leaveXR() {
    this.walker.eyeHeight = 1.6;
    this.rig.cut();
  }

  /** 全空间射线/注视直接与指定 NPC 交谈或推进对话。 */
  interactNpc(id: NpcId) {
    if (this.inVoid || (this.mode !== 'walk' && this.mode !== 'ride')) return;
    if (!this.talking || this.talking.id !== id) {
      this.talking = { id, index: 0 };
      this.aim = 1;
    } else if (++this.talking.index >= DIALOGUE[id].length) {
      this.endTalk();
    }
    if (id !== 'upa') this.hud.complete(id);
    if (this.talking) {
      const { id: who, index } = this.talking;
      const last = index === DIALOGUE[who].length - 1;
      this.hud.talk(NPC_NAMES[who], DIALOGUE[who][index], TOUCH ? '' : last ? 'E 结束' : 'E 继续');
    }
  }

  /** 全空间射线/注视/菜单快捷进入或离开精神与时间的房子。 */
  triggerPortal() {
    if (this.flash) return;
    if (this.mode === 'ascent') {
      this.land(new Vector3(0, LOOKOUT_Y, 50.8), 0, 0.2);
    }
    const a = this.world.anchors;
    if (this.inVoid) {
      this.whiteout(() => {
        this.world.setRegion('lookout', true);
        this.walker.heavy = false;
        this.mode = 'walk';
        this.walker.teleport(a.portal_exit.position, a.portal_exit.heading + Math.PI);
        this.hud.toast(`你在里面待了 ${Math.round(this.insideSeconds)} 秒，外界只过去 ${(this.insideSeconds / 365).toFixed(2)} 秒。`, 6);
      });
    } else {
      this.whiteout(() => {
        this.insideSeconds = 0;
        this.world.setRegion('void', true);
        this.walker.heavy = true;
        this.mode = 'walk';
        this.nimbus.root.visible = false;
        this.walker.teleport(a.void_exit.position, a.void_exit.heading + Math.PI);
        this.hud.complete('chamber');
        this.hud.toast('精神与时间的房子：重力更强，四周是无边的纯白。身后的光门可以返回。', 7);
      });
    }
  }

  /** 全空间瞬移：短白闪后落在目标处，下一帧由碰撞检测确认站稳。 */
  teleportTo(point: Vector3) {
    if (this.mode !== 'walk' || this.flash) return;
    const dest = point.clone();
    this.walker.teleport(dest, this.walker.yaw, this.walker.pitch);
    this.rig.cut();
    this.flash ??= { level: 0.45, rising: false, action: () => undefined };
  }

  /** 网页里平滑推镜；头显里镜头插值会引起眩晕，改为一次短白闪。 */
  private glide(seconds: number) {
    if (!this.immersive) return this.rig.transition(seconds);
    this.rig.cut();
    this.flash ??= { level: 1, rising: false, action: () => undefined };
  }

  get inVoid() {
    return this.world.region === 'void';
  }

  start(immersive = false) {
    if (this.mode !== 'title' || this.flash) return;
    if (!immersive) this.input.enable();
    this.hud.begin();
    this.whiteout(() => {
      this.mode = 'ascent';
      this.ascent.reset();
      this.nimbus.root.visible = true;
      this.nimbus.yaw = 0;
      this.nimbus.position.copy(this.ascent.curve.getPointAt(0));
      this.nimbus.rider.waving = 1;
      this.rig.cut();
      this.engine.setNear(0.4);
      this.hud.toast('筋斗云会沿卡林塔自动上升，抓稳了！', 5);
    });
  }

  /** 换阴影、环境光、材质会重编译着色器，借短白闪遮住那一下停顿。白幕正在合上就搭它的车。 */
  restyle() {
    const f = this.flash;
    if (f?.rising) {
      const { action } = f;
      f.action = () => { action(); this.world.restyle(); };
    } else if (f) { // 白幕已在退场：先合回全白再换，否则停顿露在眼前
      f.rising = true;
      f.action = () => this.world.restyle();
    }
    else this.flash = { level: 0.3, rising: true, action: () => this.world.restyle() };
  }

  private whiteout(action: () => void) {
    if (this.flash) return;
    this.flash = { level: 0, rising: true, action };
  }

  /** 玩家当前所在位置（用于 NPC 与触发判定）。 */
  get player() {
    return this.mode === 'walk' || this.mode === 'summon' ? this.walker.feet : this.nimbus.position;
  }

  update(dt: number, now: number) {
    const { input } = this;
    if (input.take('menu')) this.menu(true);
    if (this.hud.paused) { // 暂停时画面照常绘制，世界停住
      input.endFrame();
      return;
    }
    this.time += dt;
    if (input.take('help')) this.hud.toggleGoals();
    if (input.take('stats')) {
      this.hud.toggleStats();
      this.engine.perf.restart();
    }
    this.engine.perf.timing = this.hud.showStats;
    // 传送途中冻结操作，避免画面全白时走位
    if (!this.flash?.rising) {
      if (this.mode === 'title') this.updateTitle();
      else if (this.mode === 'ascent') this.updateAscent(dt);
      else if (this.mode === 'walk') this.updateWalk(dt);
      else if (this.mode === 'summon') this.updateSummon(dt);
      else this.updateRide(dt);
    }
    if (this.mode !== 'title') this.updateTalk(dt);

    // 从第三人称推入第一人称时，镜头贴近后再隐藏小悟空
    const inside = this.mode === 'ride' && this.firstPersonRide;
    this.nimbus.rider.root.visible = this.mode === 'ascent' || (this.mode === 'ride' && !inside)
      || ((this.mode === 'walk' || inside) && this.rig.progress < 0.45 && this.hideRiderLater);
    if (this.rig.progress >= 0.45) this.hideRiderLater = false;
    this.nimbus.pose(dt, this.time);
    this.rig.update(dt);
    this.nimbus.rider.detail(this.nimbus.position.distanceTo(this.engine.camera.position));

    const cloud = this.world.update(dt, this.time, this.view(), this.player);
    if (this.immersive) {
      this.xr!.updateInteract(now, {
        mode: this.mode,
        inVoid: this.inVoid,
        player: this.player,
        nimbusVisible: this.nimbus.root.visible,
        nimbusPosition: this.nimbus.position,
        interactNpc: (id) => this.interactNpc(id),
        triggerPortal: () => this.triggerPortal(),
        toggleNimbus: () => this.input.trigger('nimbus'),
        teleportTo: (point) => this.teleportTo(point),
      });
    }
    this.updateFlash(dt, now, this.mode === 'title' ? 0 : cloud);
    this.updateHud(now);
    input.endFrame();
  }
  private hideRiderLater = false;

  private readonly sight: View = { position: new Vector3(), forward: new Vector3(), halfAngle: 0 };
  private view(): View {
    if (this.immersive) return this.xr!.settle();
    const { camera } = this.engine;
    this.sight.position.copy(camera.position);
    camera.getWorldDirection(this.sight.forward);
    this.sight.halfAngle = this.wide ? 1.15 : Math.atan(Math.tan((camera.fov * Math.PI) / 360) * Math.hypot(1, camera.aspect));
    return this.sight;
  }

  // ------------------------------------------------------------ 各模式
  private updateTitle() {
    const a = REDUCED_MOTION ? 0.5 : 0.5 + this.time * 0.035;
    const eye = new Vector3(Math.sin(a) * 118, LOOKOUT_Y + 46, Math.cos(a) * 118);
    // 目标点偏左，让主体落在标题右侧
    const side = new Vector3(-Math.cos(a), 0, Math.sin(a)).multiplyScalar(innerWidth > innerHeight ? 24 : 0);
    this.rig.lookAt(eye, side.setY(LOOKOUT_Y - 6));
    this.engine.setNear(0.5);
  }

  private updateAscent(dt: number) {
    const korin = this.world.korin.root.position;
    const near = this.nimbus.position.distanceTo(korin) < 48;
    if (near && !this.hailed) {
      this.hailed = true;
      this.hail = 6;
    }
    const arrived = this.ascent.update(dt, this.input, this.nimbus, near);
    this.rig.orbitYaw = clamp(this.rig.orbitYaw + this.input.lookX, -2.6, 2.6);
    this.rig.orbitPitch = clamp(this.rig.orbitPitch + this.input.lookY, -0.8, 0.8);
    if (!this.input.lookX && !this.input.lookY) {
      this.rig.orbitYaw *= 1 - damp(0.7, dt);
      this.rig.orbitPitch *= 1 - damp(0.7, dt);
    }
    // 默认沿航向微微仰视；经过卡林仙人与环绕神殿时，镜头主动看向它们
    const u = this.ascent.progress;
    const view = { yaw: this.nimbus.yaw, pitch: 0.16 * (1 - smoothstep(0.93, 1, u)) };
    this.gaze(view, korin, 0.7 * smoothstep(0.37, 0.42, u) * (1 - smoothstep(0.45, 0.5, u)));
    this.gaze(view, LOOKOUT_VIEW, 0.92 * smoothstep(0.6, 0.72, u) * (1 - smoothstep(0.94, 0.99, u)));
    if (this.immersive) this.rig.follow(dt, this.nimbus, this.input.lookX);
    else this.rig.thirdPerson(dt, this.nimbus, view.yaw + this.rig.orbitYaw, view.pitch + this.rig.orbitPitch);
    if (this.input.take('skip') && this.ascent.progress < 0.9) {
      this.whiteout(() => {
        this.ascent.distance = this.ascent.length * 0.93;
        this.nimbus.yaw = 0;
        this.rig.cut();
      });
    }
    if (arrived) this.land(new Vector3(0, LOOKOUT_Y, 50.8), 0, 2.6);
  }

  /** 把视角按权重转向某个兴趣点。 */
  private gaze(view: { yaw: number; pitch: number }, target: Vector3, weight: number) {
    const d = target.clone().sub(this.nimbus.position);
    const flat = Math.hypot(d.x, d.z);
    view.yaw += wrapAngle(Math.atan2(-d.x, -d.z) - view.yaw) * weight;
    view.pitch += (clamp(Math.atan2(d.y, flat), -0.9, 0.9) - view.pitch) * weight;
  }

  private land(feet: Vector3, yaw: number, seconds: number) {
    this.nimbus.velocity.set(0, 0, 0);
    this.nimbus.rider.waving = 0;
    this.hideRiderLater = this.nimbus.rider.root.visible;
    this.walker.teleport(feet, yaw, 0.02);
    this.walker.heavy = false;
    this.mode = 'walk';
    this.rig.orbitYaw = this.rig.orbitPitch = 0;
    this.glide(seconds);
    this.engine.setNear(0.1);
    if (feet.y > LOOKOUT_Y - 1 && !this.hud.isDone('arrive')) {
      this.hud.complete('arrive');
      this.hud.toast('抵达天神殿。四处走走，天神在主殿前等你。', 5);
    }
  }

  private updateWalk(dt: number) {
    const { walker, input } = this;
    walker.look(input);
    if (this.immersive) {
      walker.eyeHeight = this.xr!.eyeHeight;
      walker.shift(this.xr!.absorb());
    } else {
      walker.eyeHeight = 1.6;
    }
    if (this.rig.progress > 0.7) walker.update(dt, input);
    this.rig.firstPerson(walker.eye(new Vector3()), walker.yaw, walker.pitch);
    this.checkPortals(dt);
    if (this.flash) return;

    if (input.take('nimbus')) {
      if (this.inVoid) this.hud.toast('筋斗云进不了这片空间。先从身后的光门回去。');
      else this.summon();
    } else if (!this.inVoid && walker.velocity.y < -21) {
      this.hud.toast('筋斗云接住了你！');
      this.summon(true);
    }
  }

  /** 走入光门即闪白传送。 */
  private checkPortals(dt: number) {
    const a = this.world.anchors;
    const feet = this.walker.feet;
    if (this.inVoid) {
      this.insideSeconds += dt;
      if (feet.distanceTo(a.void_portal.position) < 0.95) {
        this.whiteout(() => {
          this.world.setRegion('lookout', true);
          this.walker.heavy = false;
          this.walker.teleport(a.portal_exit.position, a.portal_exit.heading + Math.PI);
          this.hud.toast(`你在里面待了 ${Math.round(this.insideSeconds)} 秒，外界只过去 ${(this.insideSeconds / 365).toFixed(2)} 秒。`, 6);
        });
      }
    } else if (feet.distanceTo(a.portal.position) < 0.95) {
      this.whiteout(() => {
        this.insideSeconds = 0;
        this.world.setRegion('void', true);
        this.walker.heavy = true;
        this.walker.teleport(a.void_exit.position, a.void_exit.heading + Math.PI);
        this.hud.complete('chamber');
        this.hud.toast('精神与时间的房子：重力更强，四周是无边的纯白。身后的光门可以返回。', 7);
      });
    }
  }

  /** 召唤筋斗云：从侧后方飞来，随后直接骑乘。 */
  private summon(catching = false) {
    const target = this.walker.feet;
    if (catching || this.nimbus.position.distanceTo(target) > 60) {
      const back = lookDir(this.walker.yaw + 0.9, 0).multiplyScalar(catching ? 6 : 26);
      this.nimbus.position.copy(target).add(back).setY(target.y + (catching ? -4 : 12));
    }
    this.summonFrom.copy(this.nimbus.position);
    this.summonT = 0;
    this.nimbus.root.visible = true;
    this.mode = 'summon';
    this.hud.prompt(null);
    this.endTalk();
  }

  private updateSummon(dt: number) {
    const { walker, nimbus } = this;
    walker.look(this.input);
    // 自由落体中继续下坠，云追上来
    if (!walker.grounded) walker.update(dt, this.input);
    this.rig.firstPerson(walker.eye(new Vector3()), walker.yaw, walker.pitch);
    this.summonT = Math.min(1, this.summonT + dt / (walker.grounded ? 1.1 : 0.45));
    const t = this.summonT, e = 1 - (1 - t) ** 3;
    const goal = walker.feet.setY(walker.feet.y + 0.9);
    const p = this.summonFrom.clone().lerp(goal, e);
    p.y += Math.sin(t * Math.PI) * 3;
    nimbus.velocity.copy(p).sub(nimbus.position).divideScalar(Math.max(dt, 1e-3)).clampLength(0, 30);
    const d = goal.clone().sub(this.summonFrom);
    nimbus.yaw = t < 0.6 && Math.hypot(d.x, d.z) > 0.5 ? Math.atan2(-d.x, -d.z)
      : nimbus.yaw + wrapAngle(walker.yaw - nimbus.yaw) * damp(8, dt);
    nimbus.position.copy(p);
    if (t < 1) return;
    nimbus.yaw = walker.yaw;
    nimbus.pitch = clamp(walker.pitch, -0.5, 0.5);
    nimbus.velocity.set(0, walker.grounded ? 4 : 0, 0);
    this.mode = 'ride';
    this.glide(0.8);
    this.engine.setNear(0.2);
  }

  private updateRide(dt: number) {
    const { nimbus, input } = this;
    nimbus.look(input);
    nimbus.fly(dt, input);
    if (input.take('view') && !this.immersive) {
      this.firstPersonRide = !this.firstPersonRide;
      this.hideRiderLater = this.firstPersonRide;
      this.rig.transition(0.9);
    }
    if (this.firstPersonRide) {
      this.rig.firstPerson(nimbus.position.clone().setY(nimbus.position.y + RIDER_EYE), nimbus.yaw, nimbus.pitch);
    } else {
      this.rig.thirdPerson(dt, nimbus, nimbus.yaw, nimbus.pitch);
    }
    const p = nimbus.position;
    if (p.y > LOOKOUT_Y + 45 && Math.hypot(p.x, p.z) < 260 && !this.hud.isDone('overlook')) {
      this.hud.complete('overlook');
      this.hud.toast('整座天神殿尽收眼底。向下穿过云海，就能到卡林塔。', 5);
    }
    if (p.y < CLOUD_Y - 45 && !this.hud.isDone('dive')) {
      this.hud.complete('dive');
      this.hud.toast('穿出云层。塔顶观景台上，卡林仙人正在挥手。', 5);
    }
    if (input.take('nimbus')) {
      const ground = this.world.groundBelow(p, 9);
      if (ground) this.land(ground, nimbus.yaw, 0.9);
      else this.hud.toast('脚下没有落脚点，靠近平台或地面再下云。');
    }
  }

  // ------------------------------------------------------------ 对话
  private actor(id: NpcId): Actor {
    return this.world[id];
  }

  private nearest(): NpcId | null {
    if (this.inVoid || (this.mode !== 'walk' && this.mode !== 'ride')) return null;
    const reach = this.mode === 'ride' ? 15 : 4.5;
    const p = this.player;
    let best: NpcId | null = null, min = reach;
    for (const id of ['korin', 'upa', 'kami'] as const) {
      const d = this.actor(id).root.position.distanceTo(p);
      if (d < min) {
        min = d;
        best = id;
      }
    }
    return best;
  }

  /** 正在开口的角色与已说了多久；说话时长按字数估算，说完闭嘴。 */
  private dt = 0;
  private speaking: NpcId | null = null;
  private spoken = '';
  private spokenFor = 0;

  private speak(id: NpcId | null, text = '') {
    this.spokenFor = id === this.speaking && text === this.spoken ? this.spokenFor + this.dt : 0;
    this.speaking = id;
    this.spoken = text;
    for (const who of ['korin', 'upa', 'kami'] as const) this.actor(who).talking = who === id && this.spokenFor < 0.4 + text.length * 0.13;
  }

  private updateTalk(dt: number) {
    this.dt = dt;
    let line: [NpcId, string] | null = null;
    const near = this.nearest();
    if (this.talking) {
      const talkReach = this.immersive ? 20 : this.mode === 'ride' ? 16 : 6;
      const dist = this.actor(this.talking.id).root.position.distanceTo(this.player);
      if (this.inVoid || dist > talkReach) this.endTalk();
    }
    if (near && this.input.take('interact')) {
      if (!this.talking) {
        this.talking = { id: near, index: 0 };
        this.aim = 1;
      } else if (++this.talking.index >= DIALOGUE[near].length) this.endTalk();
      if (near !== 'upa') this.hud.complete(near);
    }
    this.hud.prompt(near && !this.talking ? `和${NPC_NAMES[near]}打招呼` : null);

    this.lookAtSpeaker(dt);
    if (this.talking) {
      const { id, index } = this.talking;
      const last = index === DIALOGUE[id].length - 1;
      this.hud.talk(NPC_NAMES[id], DIALOGUE[id][index], TOUCH ? '' : last ? 'E 结束' : 'E 继续');
      line = [id, DIALOGUE[id][index]];
      if (TOUCH) this.hud.prompt(last ? '结束' : '继续');
    }
    // 头顶气泡：升空途中的招呼，以及靠近时的问候
    this.hail = Math.max(0, this.hail - dt);
    const bubble: [NpcId, string] | null = this.hail > 0 ? ['korin', KORIN_HAIL]
      : this.mode === 'ascent' && this.ascent.progress < 0.05 ? ['upa', DIALOGUE.upa[0]]
        : near && !this.talking ? [near, near === 'korin' ? '哟！' : '你好呀！'] : null;
    if (bubble) this.showBubble(...bubble);
    else this.hud.bubble(null);
    line ??= bubble;
    this.speak(line?.[0] ?? null, line?.[1]);
  }

  /** 开口的头一秒把视线缓缓抬到对方脸上（卡林仙人 2.7 m 高，平视只看得到胸口）；玩家自己转头就放手，头显里从不代转。 */
  private aim = 0;

  private lookAtSpeaker(dt: number) {
    const { input, walker } = this;
    if (input.lookX || input.lookY) this.aim = 0;
    if (this.aim <= 0 || !this.talking || this.mode !== 'walk' || this.immersive) return;
    this.aim -= dt;
    const actor = this.actor(this.talking.id);
    const d = actor.headPosition(new Vector3()).sub(walker.eye(new Vector3()));
    d.y -= actor.height * 0.24;
    const k = damp(6, dt);
    walker.yaw += wrapAngle(Math.atan2(-d.x, -d.z) - walker.yaw) * k;
    walker.pitch += (clamp(Math.atan2(d.y, Math.hypot(d.x, d.z)), -0.6, 0.7) - walker.pitch) * k;
  }

  private endTalk() {
    this.talking = null;
    this.hud.talk(null);
  }

  private showBubble(id: NpcId, text: string) {
    if (this.immersive) return this.hud.bubble(`${NPC_NAMES[id]}：${text}`);
    const p = this.actor(id).headPosition(new Vector3()).project(this.engine.camera);
    if (p.z > 1 || Math.abs(p.x) > 1.05 || Math.abs(p.y) > 1.05) this.hud.bubble(null);
    else this.hud.bubble(text, clamp((p.x + 1) / 2, 0.12, 0.88) * innerWidth, clamp((1 - p.y) / 2, 0.14, 1) * innerHeight - 14);
  }

  // ------------------------------------------------------------ 遮罩与界面
  private updateFlash(dt: number, now: number, cloud: number) {
    const f = this.flash;
    if (f) {
      f.level = clamp(f.level + (f.rising ? dt / 0.45 : -dt / 0.9), 0, 1);
      if (f.rising && f.level === 1) {
        f.rising = false;
        f.action();
      } else if (!f.rising && f.level === 0) this.flash = null;
    }
    this.mist += (cloud * 0.72 - this.mist) * damp(6, dt);
    const white = Math.max(this.mist, this.flash?.level ?? 0);
    this.hud.mist(white);
    if (this.immersive) this.xr!.present(dt, now, white);
  }

  private updateHud(now: number) {
    if (this.mode === 'title') return;
    const { hud } = this;
    const y = this.player.y;
    const place = this.inVoid ? '精神与时间的房子' : y > LOOKOUT_Y - 60 ? '天神殿' : y > CLOUD_Y - 30 ? '云海'
      : y > 200 ? '卡林塔' : '圣地卡林';
    hud.altitude(this.inVoid ? null : y, place);
    hud.reticle(this.mode === 'walk');
    if (this.mode === 'ascent') {
      hud.hints([['A D', '左右'], ['W S', '快慢'], ['Space C', '升降'], ['Shift', '加速'], ['鼠标', '环视'], ['Enter', '跳到神殿']]);
    } else if (this.mode === 'ride') {
      hud.hints([['W S', '沿视线飞行'], ['A D', '侧移'], ['Space C', '升降'], ['Shift', '加速'], ['V', '切换视角'], ['F', '下云'], ['H', '目标']]);
    } else if (this.inVoid) {
      hud.hints([['WASD', '行走'], ['Shift', '奔跑'], ['Space', '跳跃'], ['鼠标', '环视']]);
    } else {
      hud.hints([['WASD', '行走'], ['Shift', '奔跑'], ['Space', '跳跃'], ['E', '交谈'], ['F', '召唤筋斗云'], ['H', '目标']]);
    }
    if (hud.showStats && now - this.statsAt > 500) {
      this.statsAt = now;
      const { quality, level } = this.engine;
      hud.stats(this.engine.perf.text(`画质 ${quality.describe(this.immersive)}  自适应 ${level}/${quality.worst}  ${this.textures()}${this.immersive ? `\n${this.xr!.layerText()}` : ''}`));
    }
  }
}
