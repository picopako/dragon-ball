import {
  BufferAttribute, BufferGeometry, CanvasTexture, DoubleSide, DynamicDrawUsage, Group, LinearFilter, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SRGBColorSpace, Vector3,
} from 'three';
import type { NpcId } from '../story';
import type { World } from '../world/world';
import type { XRState } from './pico.mjs';
import { cast, type Arc } from './teleport';

export interface WorldTarget {
  id: string;
  label: string;
  actionHint: string;
  position: Vector3;
  radius: number;
  distance: number;
  kind: 'npc' | 'portal' | 'nimbus' | 'teleport';
  npc?: NpcId;
  run: () => void;
}

export interface WorldInteractContext {
  mode: 'title' | 'ascent' | 'walk' | 'summon' | 'ride';
  inVoid: boolean;
  player: Vector3;
  nimbusVisible: boolean;
  nimbusPosition: Vector3;
  interactNpc: (id: NpcId) => void;
  triggerPortal: () => void;
  toggleNimbus: () => void;
  teleportTo: (point: Vector3) => void;
}

const DWELL_MS = 1000;
/** 食指放开后弧线再保留多久：捏合时食指必然弯曲，指向会先丢失。 */
const HAND_HOLD_MS = 700;
/** 捏合确认时取这么久之前的指向，避开手指弯曲带偏的最后几帧。 */
const HAND_LAG_MS = 100;
const ARC_POINTS = 48;
const OK = '#76f5de', BAD = '#ff7a5c';

/**
 * 全空间世界交互：
 * 1. 射线选中场景内的人物、光门与筋斗云：手柄扳机 / 手势捏合 / 注视停留 1 秒。
 * 2. 步行时的抛物线瞬移：手柄按住扳机瞄准、松开传送；手势食指指向、捏合传送。注视不能移动。
 */
export class WorldInteract {
  readonly group = new Group();
  /** 当前命中的世界目标（含瞬移点），供测试与 HUD 诊断 */
  aimed: WorldTarget | null = null;
  /** 本帧是否命中了可交互物体（用于屏蔽手柄扳机误前进） */
  aimingInteractable = false;
  /** 正在瞄准瞬移时的弧线与落点。 */
  arc: Arc | null = null;
  /** 手柄扳机按住期间在瞄准瞬移。 */
  private armed = false;
  private readonly aims: { at: number; origin: Vector3; direction: Vector3 }[] = [];

  private dwellKey: string | null = null;
  private dwellStart = 0;
  private dwellFired = false;

  private readonly ring: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly fill: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly ribbon: Mesh<BufferGeometry, MeshBasicMaterial>;
  private readonly badge: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly badgeCtx: CanvasRenderingContext2D;
  private badgeKey = '';
  private readonly tmpDir = new Vector3();
  private readonly tmpTo = new Vector3();

  constructor(private readonly world: World) {
    this.ring = new Mesh(
      new RingGeometry(0.32, 0.44, 32),
      new MeshBasicMaterial({ color: '#ffb545', side: DoubleSide, transparent: true, opacity: 0.9, depthWrite: false, fog: false, toneMapped: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.renderOrder = 9300;
    this.ring.visible = false;

    this.fill = new Mesh(
      new RingGeometry(0.05, 0.30, 32),
      new MeshBasicMaterial({ color: '#76f5de', side: DoubleSide, transparent: true, opacity: 0.45, depthWrite: false, fog: false, toneMapped: false }),
    );
    this.fill.rotation.x = -Math.PI / 2;
    this.fill.renderOrder = 9299;
    this.fill.visible = false;

    // 弧线画成朝向镜头的窄带：头显里 1 像素宽的线几乎看不见
    const strip = new BufferGeometry();
    strip.setAttribute('position', new BufferAttribute(new Float32Array(ARC_POINTS * 6), 3).setUsage(DynamicDrawUsage));
    strip.setIndex(Array.from({ length: ARC_POINTS - 1 }, (_, i) => [0, 1, 2, 2, 1, 3].map((k) => i * 2 + k)).flat());
    this.ribbon = new Mesh(strip, new MeshBasicMaterial({ color: OK, side: DoubleSide, transparent: true, opacity: 0.85, depthWrite: false, fog: false, toneMapped: false }));
    this.ribbon.frustumCulled = false;
    this.ribbon.renderOrder = 9301;
    this.ribbon.visible = false;

    const canvas = document.createElement('canvas');
    canvas.width = 512;
    canvas.height = 128;
    this.badgeCtx = canvas.getContext('2d')!;
    const map = new CanvasTexture(canvas);
    map.colorSpace = SRGBColorSpace;
    map.generateMipmaps = false;
    map.minFilter = LinearFilter;
    this.badge = new Mesh(
      new PlaneGeometry(0.95, 0.24),
      new MeshBasicMaterial({ map, transparent: true, depthTest: false, depthWrite: false, fog: false, toneMapped: false }),
    );
    this.badge.frustumCulled = false;
    this.badge.renderOrder = 9400;
    this.badge.visible = false;

    this.group.add(this.ring, this.fill, this.ribbon, this.badge);
  }

  reset() {
    this.aimed = this.arc = null;
    this.aimingInteractable = this.armed = false;
    this.aims.length = 0;
    this.dwellKey = null;
    this.dwellFired = false;
    this.ring.visible = this.fill.visible = this.ribbon.visible = this.badge.visible = false;
  }

  update(now: number, state: XRState, ctx: WorldInteractContext) {
    if (!state.active || state.menu || ctx.mode === 'title' || ctx.mode === 'summon') {
      this.reset();
      return;
    }
    const isController = state.inputMode === 'controller';
    const isHand = state.inputMode === 'hand';
    const walking = ctx.mode === 'walk';
    const pointed = isHand && walking ? this.handRay(now, state) : null;
    const origin = pointed?.origin ?? state.rayOrigin;
    const dir = this.tmpDir.copy(pointed?.direction ?? state.rayDirection).normalize();

    // 1. 场景内可选中的目标。扳机已经在瞄准瞬移时不再改选别的
    const hitObj = this.armed ? null : this.pickInteractable(origin, dir, ctx);
    this.aimingInteractable = !!hitObj;

    // 2. 瞬移：手柄按住扳机，或食指指着地面。注视没有这条路
    if (!isController || !walking) this.armed = false;
    else if (state.triggerEdge && !hitObj) this.armed = true;
    this.arc = this.armed || (pointed && !hitObj) ? cast(this.world, origin, dir) : null;
    const landing = this.arc?.landing ?? null;

    let target: WorldTarget | null = hitObj;
    if (!target && landing) {
      target = {
        id: 'teleport', label: '瞬移到此处', actionHint: isController ? '松开扳机传送' : '捏合传送',
        position: landing, radius: 0.45, distance: origin.distanceTo(landing), kind: 'teleport',
        run: () => ctx.teleportTo(landing),
      };
    }
    this.aimed = target;

    // 3. 确认
    let progress = 0;
    if (this.armed && !state.triggerHeld) {
      this.armed = false;
      if (target?.kind === 'teleport') return this.confirm(state, target);
    } else if (target && isController) {
      if (target.kind !== 'teleport' && state.triggerEdge) return this.confirm(state, target);
    } else if (target?.kind === 'teleport') {
      if (state.pinchEdge) return this.confirm(state, target);
    } else if (target) {
      // 人物、光门、筋斗云：捏合立即确认，也可停留 1 秒
      if (this.dwellKey !== target.id || now < this.dwellStart) {
        this.dwellKey = target.id;
        this.dwellStart = now;
        this.dwellFired = false;
      }
      progress = Math.min(1, (now - this.dwellStart) / DWELL_MS);
      if (!this.dwellFired && ((isHand && state.pinchEdge) || progress >= 1)) {
        this.dwellFired = true;
        target.run();
        this.dwellKey = null;
        progress = 0;
      }
    }
    if (!hitObj) {
      this.dwellKey = null;
      this.dwellFired = false;
    }

    // 4. 视觉反馈：光标进度环、落点环与弧线、名牌
    state.setExternalCursor(!!hitObj, progress, hitObj ? hitObj.distance : 3.2);
    this.ring.visible = this.fill.visible = !!landing && !hitObj;
    if (landing) {
      this.ring.position.copy(landing).y += 0.04;
      this.fill.position.copy(landing).y += 0.035;
    }
    this.drawArc(state.head);
    this.badge.visible = !!hitObj;
    if (hitObj) {
      const hint = isController ? '按扳机确认' : isHand ? '捏合或凝视 1 秒' : '凝视 1 秒确认';
      this.paintBadge(hitObj.label, hint, progress);
      this.badge.position.copy(hitObj.position);
      this.badge.position.y += hitObj.radius * 0.85 + 0.35;
      this.badge.lookAt(state.head);
      this.badge.scale.setScalar(Math.max(0.75, Math.min(2.4, hitObj.distance * 0.18)));
    }
  }

  private confirm(state: XRState, target: WorldTarget) {
    state.pulse(0.3, 32);
    target.run();
    this.reset();
  }

  /** 食指的指向；放开后保留 0.7 秒，并退回弯曲手指之前的那一刻。 */
  private handRay(now: number, state: XRState) {
    const { aims } = this, { origin, direction, at } = state.handAim;
    if (at > (aims.at(-1)?.at ?? -Infinity)) aims.push({ at, origin: origin.clone(), direction: direction.clone() });
    while (aims.length && now - aims[0].at > HAND_HOLD_MS) aims.shift();
    if (!aims.length) return null;
    const pointing = now - at < 50;
    return pointing ? aims[aims.length - 1] : [...aims].reverse().find((a) => a.at <= at - HAND_LAG_MS) ?? aims[0];
  }

  private drawArc(head: Vector3) {
    this.ribbon.visible = !!this.arc;
    if (!this.arc) return;
    const { path, landing } = this.arc, position = this.ribbon.geometry.attributes.position;
    const side = new Vector3(), n = Math.min(path.length, ARC_POINTS);
    for (let i = 0; i < n; i++) {
      const p = path[i], a = path[Math.max(0, i - 1)], b = path[Math.min(n - 1, i + 1)];
      side.subVectors(b, a).cross(this.tmpTo.subVectors(head, p)).normalize().multiplyScalar(0.008 + 0.0015 * i);
      position.setXYZ(i * 2, p.x + side.x, p.y + side.y, p.z + side.z);
      position.setXYZ(i * 2 + 1, p.x - side.x, p.y - side.y, p.z - side.z);
    }
    position.needsUpdate = true;
    this.ribbon.geometry.setDrawRange(0, (n - 1) * 6);
    this.ribbon.material.color.set(landing ? OK : BAD);
  }

  private pickInteractable(origin: Vector3, dir: Vector3, ctx: WorldInteractContext): WorldTarget | null {
    const candidates: Omit<WorldTarget, 'distance'>[] = [];
    const { world } = this;

    // NPC（天神、卡林仙人、乌帕）
    if (!ctx.inVoid && (ctx.mode === 'walk' || ctx.mode === 'ride')) {
      const npcs: readonly [NpcId, string, { root: { visible: boolean; position: Vector3 }; height: number }][] = [
        ['kami', '天神 · 交谈', world.kami],
        ['korin', '卡林仙人 · 交谈', world.korin],
        ['upa', '乌帕 · 打招呼', world.upa],
      ];
      for (const [id, label, actor] of npcs) {
        if (!actor.root.visible) continue;
        const pos = actor.root.position.clone();
        pos.y += actor.height * 0.55;
        if (pos.distanceTo(origin) > 18) continue;
        candidates.push({
          id: `npc:${id}`,
          label,
          actionHint: '交谈',
          position: pos,
          radius: Math.max(0.75, actor.height * 0.5),
          kind: 'npc',
          npc: id,
          run: () => ctx.interactNpc(id),
        });
      }
    }

    // 精神与时间的房子光门（进入或返回）
    if (ctx.mode === 'walk') {
      const portalAnchor = ctx.inVoid ? world.anchors.void_portal : world.anchors.portal;
      if (portalAnchor) {
        const pos = portalAnchor.position.clone();
        pos.y += 1.3;
        if (pos.distanceTo(origin) <= 22) {
          candidates.push({
            id: ctx.inVoid ? 'portal:exit' : 'portal:enter',
            label: ctx.inVoid ? '光门 · 返回天神殿' : '进入精神与时间的房子',
            actionHint: '进入',
            position: pos,
            radius: 1.45,
            kind: 'portal',
            run: () => ctx.triggerPortal(),
          });
        }
      }
    }

    // 筋斗云实体（若可见且在步行状态）
    if (!ctx.inVoid && ctx.mode === 'walk' && ctx.nimbusVisible) {
      const pos = ctx.nimbusPosition.clone();
      pos.y += 0.6;
      if (pos.distanceTo(origin) <= 22) {
        candidates.push({
          id: 'nimbus:board',
          label: '召唤 / 乘坐筋斗云',
          actionHint: '乘云',
          position: pos,
          radius: 1.4,
          kind: 'nimbus',
          run: () => ctx.toggleNimbus(),
        });
      }
    }

    let best: WorldTarget | null = null;
    for (const c of candidates) {
      this.tmpTo.subVectors(c.position, origin);
      const along = this.tmpTo.dot(dir);
      if (along <= 0.3 || along > 24) continue;
      const perpSq = this.tmpTo.lengthSq() - along * along;
      if (perpSq > c.radius * c.radius) continue;
      if (!best || along < best.distance) {
        best = { ...c, distance: along };
      }
    }
    return best;
  }

  private paintBadge(title: string, subtitle: string, prog: number) {
    const step = Math.round(prog * 20);
    const key = `${title}|${subtitle}|${step}`;
    if (this.badgeKey === key) return;
    this.badgeKey = key;
    const g = this.badgeCtx;
    g.clearRect(0, 0, 512, 128);
    g.fillStyle = 'rgba(19, 42, 82, 0.9)';
    g.beginPath();
    g.roundRect(6, 6, 500, 116, 26);
    g.fill();
    g.lineWidth = 4;
    g.strokeStyle = '#ffb545';
    g.stroke();
    if (prog > 0) {
      g.fillStyle = 'rgba(118, 245, 222, 0.35)';
      g.beginPath();
      g.roundRect(10, 10, Math.max(20, 492 * prog), 108, 22);
      g.fill();
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = '#fff8e8';
    g.font = '700 38px system-ui, sans-serif';
    g.fillText(title, 256, 48, 470);
    g.fillStyle = '#ffd98c';
    g.font = '600 26px system-ui, sans-serif';
    g.fillText(subtitle, 256, 92, 470);
    this.badge.material.map!.needsUpdate = true;
  }
}
