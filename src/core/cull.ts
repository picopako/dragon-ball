import {
  BufferAttribute, Matrix4, type ArrayCamera, type BufferGeometry, type Camera,
} from 'three';

const _projScreen = new Matrix4();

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

/**
 * 零堆分配单眼/双眼并集视锥裁剪器。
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
