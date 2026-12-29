import {
  BufferAttribute, Matrix4, type ArrayCamera, type BufferGeometry, type Camera,
} from 'three';

const _projScreen = new Matrix4();

export interface OccluderDisk {
  readonly cx: number;
  readonly y: number;
  readonly cz: number;
  readonly r2: number;
}

export interface OccluderCylinder {
  readonly cx: number;
  readonly cz: number;
  /** 内部完全不透光的实心内切半径（扣除门套内凹厚度与墙体开口）。 */
  readonly r: number;
  /** 建筑外包围半径：视点与被遮挡物均须严格在此半径之外，绝不误伤建筑自身立面或门洞内景。 */
  readonly rOuter: number;
  readonly minY: number;
  readonly maxY: number;
}

/**
 * 仅靠单扇正门采光的封闭圆殿（主殿、东西配殿、精神时间屋门厅；所有窗洞均为不透明贴面几何体）：
 * 当视点位于殿外（dist² >= rOuter2）时，殿内（r² <= rInner2 且 y ∈ [minY, maxY]）
 * 只有穿过正门矩形窗（4 条门框边与视点张成的四棱锥视束）的宏块才可能被看见，其余 100% 精确遮挡剔除。
 */
export interface OccluderRoom {
  readonly cx: number;
  readonly cz: number;
  readonly rInner2: number;
  readonly rOuter2: number;
  readonly minY: number;
  readonly maxY: number;
  readonly px: number;
  readonly pz: number;
  readonly nx: number;
  readonly nz: number;
  readonly tx: number;
  readonly tz: number;
  readonly halfW: number;
  readonly doorMinY: number;
  readonly doorMaxY: number;
}

/** 从投影×视图矩阵提取 6 个归一化裁剪平面 [nx, ny, nz, d]，满足 nx*x + ny*y + nz*z + d >= 0 为视锥内。 */
function extractPlanes(m: Matrix4, out: Float32Array, offset: number) {
  const e = m.elements;
  const m0 = e[0], m1 = e[1], m2 = e[2], m3 = e[3];
  const m4 = e[4], m5 = e[5], m6 = e[6], m7 = e[7];
  const m8 = e[8], m9 = e[9], m10 = e[10], m11 = e[11];
  const m12 = e[12], m13 = e[13], m14 = e[14], m15 = e[15];

  const set = (k: number, x: number, y: number, z: number, w: number) => {
    const inv = 1 / (Math.hypot(x, y, z) || 1);
    const o = offset + k * 4;
    out[o] = x * inv;
    out[o + 1] = y * inv;
    out[o + 2] = z * inv;
    out[o + 3] = w * inv;
  };

  set(0, m3 - m0, m7 - m4, m11 - m8, m15 - m12); // Right
  set(1, m3 + m0, m7 + m4, m11 + m8, m15 + m12); // Left
  set(2, m3 + m1, m7 + m5, m11 + m9, m15 + m13); // Bottom
  set(3, m3 - m1, m7 - m5, m11 - m9, m15 - m13); // Top
  set(4, m3 - m2, m7 - m6, m11 - m10, m15 - m14); // Far
  set(5, m3 + m2, m7 + m6, m11 + m10, m15 + m14); // Near
}

function sphereInPlanes(p: Float32Array, offset: number, cx: number, cy: number, cz: number, r: number): boolean {
  for (let i = offset, end = offset + 24; i < end; i += 4) {
    if (p[i] * cx + p[i + 1] * cy + p[i + 2] * cz + p[i + 3] < -r) return false;
  }
  return true;
}

function boxInPlanes(
  p: Float32Array, offset: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  pad: number,
): boolean {
  for (let i = offset, end = offset + 24; i < end; i += 4) {
    const nx = p[i], ny = p[i + 1], nz = p[i + 2];
    const px = nx >= 0 ? maxX : minX;
    const py = ny >= 0 ? maxY : minY;
    const pz = nz >= 0 ? maxZ : minZ;
    if (nx * px + ny * py + nz * pz + p[i + 3] < -pad) return false;
  }
  return true;
}

function boxOccludedByDiskFromEye(
  ex: number, ey: number, ez: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  disk: OccluderDisk,
): boolean {
  const diskY = disk.y;
  const above = ey > diskY + 0.06;
  const below = ey < diskY - 0.06;
  if (!above && !below) return false;
  if (above && maxY >= diskY - 0.02) return false;
  if (below && minY <= diskY + 0.02) return false;

  const t0 = (diskY - ey) / (minY - ey);
  const t1 = (diskY - ey) / (maxY - ey);
  if (t0 <= 0 || t0 >= 1 || t1 <= 0 || t1 >= 1) return false;

  const lex = ex - disk.cx, lez = ez - disk.cz;
  const lMinX = minX - disk.cx, lMaxX = maxX - disk.cx;
  const lMinZ = minZ - disk.cz, lMaxZ = maxZ - disk.cz;

  for (let k = 0; k < 2; k++) {
    const t = k === 0 ? t0 : t1;
    const x0 = lex + t * (lMinX - lex), x1 = lex + t * (lMaxX - lex);
    const z0 = lez + t * (lMinZ - lez), z1 = lez + t * (lMaxZ - lez);
    if (Math.max(x0 * x0, x1 * x1) + Math.max(z0 * z0, z1 * z1) > disk.r2) return false;
  }
  return true;
}

function boxOccludedByCylinderFromEye(
  ex: number, ey: number, ez: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  cyl: OccluderCylinder,
): boolean {
  const dx = cyl.cx - ex, dz = cyl.cz - ez;
  const de2 = dx * dx + dz * dz, r2 = cyl.r * cyl.r;
  if (de2 <= cyl.rOuter * cyl.rOuter) return false;
  const de = Math.sqrt(de2);
  const ux = dx / de, uz = dz / de;
  const tangentLen = Math.sqrt(de2 - r2);
  const dChord = (de2 - r2) / de;
  const tanGamma = cyl.r / tangentLen;
  const minBehind = de + cyl.rOuter;

  let minS = Infinity;
  for (let xi = 0; xi < 2; xi++) {
    const px = (xi ? maxX : minX) - ex;
    for (let zi = 0; zi < 2; zi++) {
      const pz = (zi ? maxZ : minZ) - ez;
      const s = px * ux + pz * uz;
      if (s <= minBehind) return false;
      const w = Math.abs(-px * uz + pz * ux);
      if (w > s * tanGamma * 0.98) return false;
      if (s < minS) minS = s;
    }
  }

  for (let xi = 0; xi < 2; xi++) {
    const px = (xi ? maxX : minX) - ex;
    for (let zi = 0; zi < 2; zi++) {
      const s = px * ux + ((zi ? maxZ : minZ) - ez) * uz;
      const t0 = dChord / s, t1 = de / s;
      const yLo0 = ey + t0 * (minY - ey), yHi0 = ey + t0 * (maxY - ey);
      if (yLo0 < cyl.minY + 0.05 || yHi0 > cyl.maxY - 0.05) return false;
      const yLo1 = ey + t1 * (minY - ey), yHi1 = ey + t1 * (maxY - ey);
      if (yLo1 < cyl.minY + 0.05 || yHi1 > cyl.maxY - 0.05) return false;
    }
  }
  return minS < Infinity;
}

const _cX = new Float32Array(4);
const _cY = new Float32Array(4);
const _cZ = new Float32Array(4);

function boxOccludedByRoomFromEye(
  ex: number, ey: number, ez: number,
  minX: number, minY: number, minZ: number,
  maxX: number, maxY: number, maxZ: number,
  room: OccluderRoom,
): boolean {
  const edx = ex - room.cx, edz = ez - room.cz;
  if (edx * edx + edz * edz < room.rOuter2) return false;

  const side = (ex - room.px) * room.nx + (ez - room.pz) * room.nz;
  if (side <= 0.02) return true;

  const hw = room.halfW;
  const xL = room.px - room.tx * hw - ex, zL = room.pz - room.tz * hw - ez;
  const xR = room.px + room.tx * hw - ex, zR = room.pz + room.tz * hw - ez;
  const yB = room.doorMinY - ey, yT = room.doorMaxY - ey;

  _cX[0] = xL; _cY[0] = yB; _cZ[0] = zL;
  _cX[1] = xR; _cY[1] = yB; _cZ[1] = zR;
  _cX[2] = xR; _cY[2] = yT; _cZ[2] = zR;
  _cX[3] = xL; _cY[3] = yT; _cZ[3] = zL;

  const mx = room.px - ex, my = 0.5 * (room.doorMinY + room.doorMaxY) - ey, mz = room.pz - ez;
  const bMinX = minX - ex, bMinY = minY - ey, bMinZ = minZ - ez;
  const bMaxX = maxX - ex, bMaxY = maxY - ey, bMaxZ = maxZ - ez;

  for (let i = 0; i < 4; i++) {
    const j = (i + 1) & 3;
    const ax = _cX[i], ay = _cY[i], az = _cZ[i];
    const bx = _cX[j], by = _cY[j], bz = _cZ[j];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    if (nx * mx + ny * my + nz * mz < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }
    const sx = nx >= 0 ? bMaxX : bMinX;
    const sy = ny >= 0 ? bMaxY : bMinY;
    const sz = nz >= 0 ? bMaxZ : bMinZ;
    if (nx * sx + ny * sy + nz * sz < 0) return true;
  }
  return false;
}

/**
 * 零堆分配单眼/双眼并集视锥与门洞/遮挡裁剪器。
 */
export class FrustumSet {
  readonly planes = new Float32Array(48);
  eyes = 1;
  ex0 = 0; ey0 = 0; ez0 = 0;
  ex1 = 0; ey1 = 0; ez1 = 0;
  cx = 0; cy = 0; cz = 0;

  setFromCamera(camera: Camera): this {
    const arrayCam = camera as ArrayCamera;
    if (arrayCam.isArrayCamera && arrayCam.cameras.length >= 2) {
      const c0 = arrayCam.cameras[0], c1 = arrayCam.cameras[1];
      this.eyes = 2;
      _projScreen.multiplyMatrices(c0.projectionMatrix, c0.matrixWorldInverse);
      extractPlanes(_projScreen, this.planes, 0);
      _projScreen.multiplyMatrices(c1.projectionMatrix, c1.matrixWorldInverse);
      extractPlanes(_projScreen, this.planes, 24);
      const e0 = c0.matrixWorld.elements, e1 = c1.matrixWorld.elements;
      this.ex0 = e0[12]; this.ey0 = e0[13]; this.ez0 = e0[14];
      this.ex1 = e1[12]; this.ey1 = e1[13]; this.ez1 = e1[14];
      this.cx = (this.ex0 + this.ex1) * 0.5;
      this.cy = (this.ey0 + this.ey1) * 0.5;
      this.cz = (this.ez0 + this.ez1) * 0.5;
    } else {
      this.eyes = 1;
      _projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      extractPlanes(_projScreen, this.planes, 0);
      const e = camera.matrixWorld.elements;
      this.cx = this.ex0 = this.ex1 = e[12];
      this.cy = this.ey0 = this.ey1 = e[13];
      this.cz = this.ez0 = this.ez1 = e[14];
    }
    return this;
  }

  intersectsSphere(x: number, y: number, z: number, r: number): boolean {
    if (sphereInPlanes(this.planes, 0, x, y, z, r)) return true;
    return this.eyes > 1 && sphereInPlanes(this.planes, 24, x, y, z, r);
  }

  intersectsBox(minX: number, minY: number, minZ: number, maxX: number, maxY: number, maxZ: number, pad = 0): boolean {
    if (boxInPlanes(this.planes, 0, minX, minY, minZ, maxX, maxY, maxZ, pad)) return true;
    return this.eyes > 1 && boxInPlanes(this.planes, 24, minX, minY, minZ, maxX, maxY, maxZ, pad);
  }

  isOccluded(
    minX: number, minY: number, minZ: number,
    maxX: number, maxY: number, maxZ: number,
    disks: readonly OccluderDisk[],
    cylinders: readonly OccluderCylinder[],
    rooms: readonly OccluderRoom[] = [],
  ): boolean {
    for (let i = 0; i < rooms.length; i++) {
      const rm = rooms[i];
      if (minY < rm.minY || maxY > rm.maxY) continue;
      const dxMax = Math.max(Math.abs(minX - rm.cx), Math.abs(maxX - rm.cx));
      const dzMax = Math.max(Math.abs(minZ - rm.cz), Math.abs(maxZ - rm.cz));
      if (dxMax * dxMax + dzMax * dzMax > rm.rInner2) continue;
      if (!boxOccludedByRoomFromEye(this.ex0, this.ey0, this.ez0, minX, minY, minZ, maxX, maxY, maxZ, rm)) continue;
      if (this.eyes === 1 || boxOccludedByRoomFromEye(this.ex1, this.ey1, this.ez1, minX, minY, minZ, maxX, maxY, maxZ, rm)) return true;
    }
    for (let i = 0; i < disks.length; i++) {
      const d = disks[i];
      if (!boxOccludedByDiskFromEye(this.ex0, this.ey0, this.ez0, minX, minY, minZ, maxX, maxY, maxZ, d)) continue;
      if (this.eyes === 1 || boxOccludedByDiskFromEye(this.ex1, this.ey1, this.ez1, minX, minY, minZ, maxX, maxY, maxZ, d)) return true;
    }
    for (let i = 0; i < cylinders.length; i++) {
      const c = cylinders[i];
      if (!boxOccludedByCylinderFromEye(this.ex0, this.ey0, this.ez0, minX, minY, minZ, maxX, maxY, maxZ, c)) continue;
      if (this.eyes === 1 || boxOccludedByCylinderFromEye(this.ex1, this.ey1, this.ez1, minX, minY, minZ, maxX, maxY, maxZ, c)) return true;
    }
    return false;
  }
}

const quantized = new WeakSet<BufferGeometry>();

export function quantizeAttributes(geometry: BufferGeometry): BufferGeometry {
  if (quantized.has(geometry)) return geometry;
  quantized.add(geometry);

  const normal = geometry.getAttribute('normal');
  if (normal && normal instanceof BufferAttribute && normal.array instanceof Float32Array && normal.itemSize === 3) {
    const src = normal.array;
    const dst = new Int16Array(src.length);
    for (let i = 0; i < src.length; i++) {
      const v = Math.max(-1, Math.min(1, src[i]));
      dst[i] = Math.round(v * 32767);
    }
    geometry.setAttribute('normal', new BufferAttribute(dst, 3, true));
  }

  const color = geometry.getAttribute('color');
  if (color && color instanceof BufferAttribute && color.array instanceof Float32Array) {
    const src = color.array;
    let inUnitRange = true;
    for (let i = 0; i < src.length; i++) {
      if (src[i] < 0 || src[i] > 1.0001) {
        inUnitRange = false;
        break;
      }
    }
    if (inUnitRange) {
      const dst = new Uint16Array(src.length);
      for (let i = 0; i < src.length; i++) dst[i] = Math.round(Math.max(0, Math.min(1, src[i])) * 65535);
      geometry.setAttribute('color', new BufferAttribute(dst, color.itemSize, true));
    }
  }
  return geometry;
}
