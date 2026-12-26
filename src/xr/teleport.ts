import { Vector3 } from 'three';
import type { World } from '../world/world';

/** 抛物线：出手 9.5 m/s，重力 9.8 m/s²。平举约落在 5 m 外，仰 30° 约 10 m。与视线高低无关，坐着也能抛上高台。 */
const SPEED = 9.5, GRAVITY = 9.8, STEP = 0.05, SEGMENTS = 44;
/** 法线 y ≥ 0.9（约 26° 以内）算平地；台阶的碰撞体是 31° 的斜坡，法线 y 为 0.86。 */
const FLAT = 0.9;
/** 法线 y 小于 0.7（约 45°）的面站不住。 */
const STEEP = 0.7;
/** 打在坡面或立面时，最多向上找 1.6 m（一组台阶高 1.2 m）、向里找 3 m（台阶进深 2 m）。 */
const CLIMB = 1.6, REACH = 3;
/** 落点离顶边的距离，略大于角色半径 0.35 m。 */
const INSET = 0.45;
const DOWN = new Vector3(0, -1, 0), UP = new Vector3(0, 1, 0);

export interface Arc {
  /** 弧线经过的点：到命中处为止；命中台阶立面时再接到落点。最多 SEGMENTS + 3 个。 */
  readonly path: Vector3[];
  /** 可站立的落点；没有则为 null。 */
  landing: Vector3 | null;
}

/** 四周 0.5 m 内不能是空的：栏杆顶（宽 0.9 m）、花坛沿都站不住人；贴着墙则可以。头顶留 1.7 m。 */
function standable(world: World, p: Vector3) {
  const chest = p.clone().setY(p.y + 0.6), side = new Vector3();
  if (world.raycast(p.clone().setY(p.y + 0.1), UP, 1.7)) return false;
  for (let i = 0; i < 4; i++) {
    side.set(Math.cos((i * Math.PI) / 2), 0, Math.sin((i * Math.PI) / 2));
    if (world.raycast(chest, side, 0.5)) continue;
    const ground = world.raycast(chest.clone().addScaledVector(side, 0.5), DOWN, 1.1);
    if (!ground || ground.normal.y < STEEP) return false;
  }
  return true;
}

/** 命中坡面或立面：越过它的顶边，取里侧的平地。中间有更高的墙挡着就不算。 */
function beyond(world: World, hit: Vector3, normal: Vector3, aim: Vector3) {
  const inward = new Vector3(-normal.x, 0, -normal.z).normalize();
  const downhill = normal.y > STEEP && aim.dot(inward) < 0;
  if (downhill) inward.copy(aim); // 站在台上往下抛：落到坡脚外的平地
  const start = hit.clone().addScaledVector(inward, downhill ? 0 : -0.15).setY(hit.y + CLIMB);
  const wall = world.raycast(start, inward, REACH + INSET + 0.15);
  const free = wall ? wall.distance - 0.15 : Infinity;
  const ground = (s: number) => {
    if (s > free) return null;
    const g = world.raycast(hit.clone().addScaledVector(inward, s).setY(hit.y + CLIMB), DOWN, CLIMB + (downhill ? 2.5 : 0.1));
    return g && g.normal.y >= FLAT ? g.point : null;
  };
  for (let s = 0.1; s <= REACH; s += 0.1) {
    if (!ground(s)) continue;
    const p = ground(s + INSET);
    return p && standable(world, p) ? p : null;
  }
  return null;
}

/** 从手柄或指尖抛出弧线，求落点。 */
export function cast(world: World, origin: Vector3, direction: Vector3): Arc {
  const path = [origin.clone()], v = direction.clone().normalize().multiplyScalar(SPEED);
  const aim = new Vector3(direction.x, 0, direction.z).normalize(), way = new Vector3();
  for (let i = 0; i < SEGMENTS; i++) {
    const from = path[path.length - 1];
    way.copy(v).multiplyScalar(STEP);
    v.y -= GRAVITY * STEP;
    const length = way.length(), hit = world.raycast(from, way.divideScalar(length), length);
    if (!hit) {
      path.push(from.clone().addScaledVector(way, length));
      continue;
    }
    path.push(hit.point);
    if (hit.normal.y >= FLAT) return { path, landing: standable(world, hit.point) ? hit.point : null };
    let landing = beyond(world, hit.point, hit.normal, aim);
    if (!landing && hit.normal.y > STEEP && standable(world, hit.point)) landing = hit.point; // 天然山坡没有顶边，直接站上去
    if (landing && landing !== hit.point) {
      // 命中立面时弧线先直着升过台沿再落到圈里，否则线停在台阶上、圈在台面上，看不出是一回事
      path.push(hit.point.clone().setY(Math.max(hit.point.y, landing.y) + 0.12), landing);
    }
    return { path, landing };
  }
  return { path, landing: null };
}

/** 菜单里的「向前一步」：沿水平方向找 3 m 以内最远的可站立处，能上下一组台阶。 */
export function stride(world: World, feet: Vector3, facing: Vector3) {
  const forward = new Vector3(facing.x, 0, facing.z).normalize();
  const wall = world.raycast(feet.clone().setY(feet.y + CLIMB), forward, 3.4);
  for (let s = Math.min(3, (wall?.distance ?? 9) - 0.4); s >= 0.6; s -= 0.2) {
    const g = world.raycast(feet.clone().addScaledVector(forward, s).setY(feet.y + CLIMB), DOWN, CLIMB * 2);
    if (g && g.normal.y >= STEEP && standable(world, g.point)) return g.point;
  }
  return null;
}
