import {
  BufferGeometry, CanvasTexture, DoubleSide, Group, Line, LineBasicMaterial, LinearFilter, Mesh, MeshBasicMaterial,
  PlaneGeometry, RingGeometry, SRGBColorSpace, Vector3,
} from 'three';
import type { NpcId } from '../story';
import type { World } from '../world/world';
import type { XRState } from './pico.mjs';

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

const DWELL_OBJECT_MS = 1000;
const DWELL_TELEPORT_MS = 1150;
const TELEPORT_MIN = 1.6;
const TELEPORT_MAX = 22;

/**
 * 全空间世界交互系统：
 * 1. 射线拾取场景内可交互物体（NPC、精神与时间的房子光门、筋斗云）
 * 2. 步行模式下的地面瞬移（手柄侧键 / 手势捏合 / 注视停留 1.15s）
 * 3. 可见的 3D 悬停标签、地面落点环与舒适瞬移弧线
 */
export class WorldInteract {
  readonly group = new Group();
  /** 当前命中的世界目标（含瞬移点），供测试与 HUD 诊断 */
  aimed: WorldTarget | null = null;
  /** 本帧是否命中了可交互物体（用于屏蔽手柄扳机误前进） */
  aimingInteractable = false;
  /** 瞬移预瞄状态（手柄按住侧键时显示抛物线，松手传送） */
  private teleportArmed = false;
  private teleportPoint = new Vector3();
  private hasTeleportPoint = false;

  private dwellKey: string | null = null;
  private dwellStart = 0;
  private dwellFired = false;
  private dwellAnchor = new Vector3();

  private readonly ring: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly fill: Mesh<RingGeometry, MeshBasicMaterial>;
  private readonly arc: Line<BufferGeometry, LineBasicMaterial>;
  private readonly badge: Mesh<PlaneGeometry, MeshBasicMaterial>;
  private readonly badgeCtx: CanvasRenderingContext2D;
  private badgeKey = '';
  private readonly tmpDir = new Vector3();
  private readonly tmpTo = new Vector3();
  private readonly arcPoints: Vector3[] = Array.from({ length: 17 }, () => new Vector3());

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

    this.arc = new Line(
      new BufferGeometry().setFromPoints(this.arcPoints),
      new LineBasicMaterial({ color: '#76f5de', transparent: true, opacity: 0.85, depthWrite: false, fog: false }),
    );
    this.arc.frustumCulled = false;
    this.arc.renderOrder = 9301;
    this.arc.visible = false;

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

    this.group.add(this.ring, this.fill, this.arc, this.badge);
  }

  reset() {
    this.aimed = null;
    this.aimingInteractable = false;
    this.teleportArmed = false;
    this.hasTeleportPoint = false;
    this.dwellKey = null;
    this.dwellFired = false;
    this.ring.visible = this.fill.visible = this.arc.visible = this.badge.visible = false;
  }

  update(now: number, state: XRState, ctx: WorldInteractContext) {
    if (!state.active || state.menu || ctx.mode === 'title' || ctx.mode === 'summon') {
      this.reset();
      return;
    }

    const origin = state.rayOrigin;
    const dir = this.tmpDir.copy(state.rayDirection).normalize();
    const isController = state.inputMode === 'controller';
    const isHand = state.inputMode === 'hand';
    const isGaze = state.inputMode === 'gaze' || state.inputMode === 'head';

    // 1. 先检测场景内可交互物体（NPC、精神时光屋光门、筋斗云）
    const hitObj = this.pickInteractable(origin, dir, ctx);
    this.aimingInteractable = !!hitObj;

    // 2. 步行模式下检测地面瞬移落点
    let groundHit: { point: Vector3; distance: number } | null = null;
    if (!hitObj && ctx.mode === 'walk') {
      // 注视/手势/手柄指向下方可站立地面时给出落点
      if (dir.y < -0.05) {
        const hit = this.world.raycast(origin, dir, TELEPORT_MAX);
        if (hit && hit.normal.y > 0.7 && hit.distance >= TELEPORT_MIN && hit.distance <= TELEPORT_MAX) {
          groundHit = { point: hit.point, distance: hit.distance };
        }
      }
    }

    // 手柄按住侧键（squeeze）进入瞬移瞄准，松手传送
    if (isController && ctx.mode === 'walk') {
      if (state.squeezeHeld && !hitObj) {
        this.teleportArmed = true;
        if (groundHit) {
          this.teleportPoint.copy(groundHit.point);
          this.hasTeleportPoint = true;
        } else {
          this.hasTeleportPoint = false;
        }
      } else if (state.squeezeReleased && this.teleportArmed) {
        this.teleportArmed = false;
        if (this.hasTeleportPoint) {
          const dest = this.teleportPoint.clone();
          this.hasTeleportPoint = false;
          state.pulse(0.28, 35);
          ctx.teleportTo(dest);
          this.reset();
          return;
        }
      } else if (!state.squeezeHeld) {
        this.teleportArmed = false;
      }
    } else {
      this.teleportArmed = false;
    }

    // 组装本帧目标
    let target: WorldTarget | null = hitObj;
    if (!target && groundHit && (this.teleportArmed || isGaze || isHand)) {
      target = {
        id: 'teleport',
        label: '瞬移到此处',
        actionHint: isController ? '松开侧键传送' : isHand ? '捏合或凝视传送' : '凝视 1 秒瞬移',
        position: groundHit.point,
        radius: 0.45,
        distance: groundHit.distance,
        kind: 'teleport',
        run: () => ctx.teleportTo(groundHit!.point),
      };
    }
    this.aimed = target;

    // 3. 确认逻辑：手柄扳机/侧键 | 手势捏合 | 注视停留（dwell）
    let dwellProgress = 0;
    let activated = false;

    if (target) {
      if (isController) {
        // 手柄指向可交互物体时，按扳机或侧键直接选中
        if (target.kind !== 'teleport' && (state.triggerEdge || state.squeezeEdge)) {
          state.pulse(0.32, 30);
          target.run();
          activated = true;
        }
      } else {
        // 手势或注视模式：更新停留计时；手势捏合可立即确认
        const duration = target.kind === 'teleport' ? DWELL_TELEPORT_MS : DWELL_OBJECT_MS;
        const movedSpot = target.kind === 'teleport' && this.dwellKey === 'teleport'
          && this.dwellAnchor.distanceTo(target.position) > 0.7;
        if (this.dwellKey !== target.id || movedSpot || now < this.dwellStart) {
          this.dwellKey = target.id;
          this.dwellStart = now;
          this.dwellFired = false;
          this.dwellAnchor.copy(target.position);
        }
        dwellProgress = Math.min(1, (now - this.dwellStart) / duration);
        const instantPinch = isHand && state.pinchEdge;
        const dwellDone = !this.dwellFired && (instantPinch || dwellProgress >= 1);
        if (dwellDone) {
          this.dwellFired = true;
          target.run();
          activated = true;
        }
      }
    } else {
      this.dwellKey = null;
      this.dwellFired = false;
    }

    if (activated) {
      this.dwellKey = null;
      dwellProgress = 0;
    }

    // 4. 更新视觉反馈：光标进度环、地面瞬移环与弧线、3D 悬停名牌
    state.setExternalCursor(!!target, dwellProgress, target ? target.distance : 3.2);

    const showRing = !!groundHit && (this.teleportArmed || isGaze || isHand) && !hitObj;
    this.ring.visible = showRing;
    this.fill.visible = showRing;
    if (showRing && groundHit) {
      this.ring.position.set(groundHit.point.x, groundHit.point.y + 0.04, groundHit.point.z);
      this.fill.position.set(groundHit.point.x, groundHit.point.y + 0.035, groundHit.point.z);
      const scale = this.teleportArmed ? 1 : Math.max(0.15, dwellProgress);
      this.fill.scale.setScalar(scale);
    }

    this.arc.visible = this.teleportArmed && this.hasTeleportPoint;
    if (this.arc.visible) {
      const mid = origin.clone().lerp(this.teleportPoint, 0.5);
      mid.y += Math.min(2.2, origin.distanceTo(this.teleportPoint) * 0.22);
      const pos = this.arc.geometry.attributes.position;
      for (let i = 0; i < this.arcPoints.length; i++) {
        const t = i / (this.arcPoints.length - 1);
        const u = 1 - t;
        const x = u * u * origin.x + 2 * u * t * mid.x + t * t * this.teleportPoint.x;
        const y = u * u * origin.y + 2 * u * t * mid.y + t * t * this.teleportPoint.y;
        const z = u * u * origin.z + 2 * u * t * mid.z + t * t * this.teleportPoint.z;
        pos.setXYZ(i, x, y, z);
      }
      pos.needsUpdate = true;
    }

    this.badge.visible = !!hitObj;
    if (hitObj) {
      const hint = isController ? '按扳机确认' : isHand ? '捏合或凝视 1 秒' : '凝视 1 秒确认';
      this.paintBadge(hitObj.label, hint, dwellProgress);
      this.badge.position.copy(hitObj.position);
      this.badge.position.y += hitObj.radius * 0.85 + 0.35;
      this.badge.lookAt(state.head);
      const s = Math.max(0.75, Math.min(2.4, hitObj.distance * 0.18));
      this.badge.scale.setScalar(s);
    }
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
