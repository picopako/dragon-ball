// 把画好的贴图逐级缩小并压成显卡直接支持的格式。头显用 ETC2 / EAC，没有它的桌面显卡用 BC。
// 颜色每像素 4 位；法线只存 x、y，每像素 8 位；明暗起伏单通道 4 位。两种都不支持时（几乎遇不到）不压缩，显存占用为 4～6 倍。
import { FINE } from './field.ts';

export type Family = 'etc' | 'bc' | 'raw';
export type Kind = 'albedo' | 'normal' | 'tone';

const CHANNELS: Record<Kind, number> = { albedo: 3, normal: 2, tone: 1 };

/** 各级的边长、起始位置、每行字节数与行数；压缩格式的一行是 4 个像素高。 */
export function levels(n: number, kind: Kind, family: Family) {
  const list: { size: number; at: number; stride: number; rows: number }[] = [];
  for (let size = n, at = 0; size >= 1; size /= 2) {
    const rows = family === 'raw' ? size : Math.max(1, size / 4), stride = family === 'raw' ? size * CHANNELS[kind] : rows * (kind === 'normal' ? 16 : 8);
    list.push({ size, at, stride, rows });
    at += stride * rows;
  }
  return list;
}
export const bytes = (n: number, kind: Kind, family: Family) => {
  const last = levels(n, kind, family).at(-1)!;
  return last.at + last.stride * last.rows;
};

const LINEAR = Float32Array.from({ length: 256 }, (_, i) => (i <= 10 ? i / 255 / 12.92 : ((i / 255 + 0.055) / 1.055) ** 2.4));
const encode = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055) * 255;
const SRGB = Uint8Array.from({ length: 4097 }, (_, i) => encode(i / 4096) + 0.5);

/** 缩小一半。颜色在线性空间平均；法线直接平均，凹凸互相抵消的地方自然变平。 */
function half(from: Uint8Array | Uint16Array, n: number, channels: number, color: boolean) {
  const m = n / 2, out = color ? new Uint8Array(m * m * channels) : new Uint16Array(m * m * channels), line = n * channels;
  for (let y = 0, o = 0; y < m; y++) {
    for (let x = 0; x < m; x++) {
      for (let c = 0, i = (y * 2 * n + x * 2) * channels; c < channels; c++, i++, o++) {
        const a = from[i], b = from[i + channels], d = from[i + line], e = from[i + line + channels];
        out[o] = color ? SRGB[((LINEAR[a] + LINEAR[b] + LINEAR[d] + LINEAR[e]) * 1024 + 0.5) | 0] : (a + b + d + e + 2) >> 2;
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------- ETC：每块两个基色，像素只存明暗偏移
const ETC = [[2, 8], [5, 17], [9, 29], [13, 42], [18, 60], [24, 80], [33, 106], [47, 183]];
/** 两种切法（左右、上下）下每个像素属于哪一半。像素序号按列排。 */
const SIDES = [0, 1].map((flip) => Uint8Array.from({ length: 16 }, (_, i) => ((flip ? i & 3 : i >> 2) >> 1)));
const luma = new Float32Array(16);

/** 给一半选明暗表。亮度偏移同时作用于三个通道，所以误差只取决于各像素与基色之差的平均值。 */
function shade(px: Float32Array, side: Uint8Array, half: number, r: number, g: number, b: number) {
  let best = Infinity, table = 0, fixed = 0;
  for (let i = 0; i < 16; i++) {
    if (side[i] !== half) continue;
    const dr = px[i * 3] - r, dg = px[i * 3 + 1] - g, db = px[i * 3 + 2] - b, d = (dr + dg + db) / 3;
    luma[i] = d;
    fixed += dr * dr + dg * dg + db * db - 3 * d * d;
  }
  for (let t = 0; t < 8; t++) {
    const [low, high] = ETC[t];
    let error = 0;
    for (let i = 0; i < 16; i++) {
      if (side[i] !== half) continue;
      const d = Math.abs(luma[i]), e = d < (low + high) / 2 ? d - low : d - high;
      error += e * e;
    }
    if (error < best) { best = error; table = t; }
  }
  return { error: best * 3 + fixed, table };
}

function etc(px: Float32Array, out: Uint8Array, o: number) {
  let best = Infinity;
  for (let flip = 0; flip < 2; flip++) {
    const side = SIDES[flip], sum = [0, 0, 0, 0, 0, 0];
    for (let i = 0; i < 16; i++) for (let c = 0; c < 3; c++) sum[side[i] * 3 + c] += px[i * 3 + c] / 8;
    const five = sum.map((v) => Math.round((v * 31) / 255)), near = [0, 1, 2].every((c) => five[c + 3] - five[c] >= -4 && five[c + 3] - five[c] <= 3);
    const q = near ? five : sum.map((v) => Math.round((v * 15) / 255)), base = q.map((v) => (near ? (v << 3) | (v >> 2) : v * 17));
    const a = shade(px, side, 0, base[0], base[1], base[2]), b = shade(px, side, 1, base[3], base[4], base[5]);
    if (a.error + b.error >= best) continue;
    best = a.error + b.error;
    for (let c = 0; c < 3; c++) out[o + c] = near ? (q[c] << 3) | ((q[c + 3] - q[c]) & 7) : (q[c] << 4) | q[c + 3];
    out[o + 3] = (a.table << 5) | (b.table << 2) | (near ? 2 : 0) | flip;
    let minus = 0, far = 0;
    for (let i = 0; i < 16; i++) {
      const [low, high] = ETC[side[i] ? b.table : a.table];
      if (luma[i] < 0) minus |= 1 << i;
      if (Math.abs(luma[i]) >= (low + high) / 2) far |= 1 << i;
    }
    out[o + 4] = minus >> 8;
    out[o + 5] = minus;
    out[o + 6] = far >> 8;
    out[o + 7] = far;
  }
}

// ---------------------------------------------------------------- EAC：单通道，8 个档位，精度 11 位
/** 规范里 16 张偏移表中较均匀、覆盖面不同的几张；其余的几乎不会更好。 */
const EAC: readonly (readonly [index: number, offsets: readonly number[]])[] = [
  [15, [-3, -5, -7, -9, 2, 4, 6, 8]], [4, [-3, -6, -8, -12, 2, 5, 7, 11]], [9, [-2, -5, -8, -10, 1, 4, 7, 9]], [13, [-1, -2, -3, -10, 0, 1, 2, 9]],
];
const pick = new Uint8Array(16), chosen = new Uint8Array(16);

function eac(v: Float32Array, out: Uint8Array, o: number) {
  let low = FINE, high = 0, best = Infinity;
  for (let i = 0; i < 16; i++) {
    if (v[i] < low) low = v[i];
    if (v[i] > high) high = v[i];
  }
  for (const [index, offsets] of EAC) {
    const span = offsets[7] - offsets[3], scale = Math.min(15, Math.max(1, Math.round((high - low) / 8 / span)));
    const base = Math.min(255, Math.max(0, Math.round(((low + high) / 2 - 4) / 8 + scale / 2)));
    let error = 0;
    for (let i = 0; i < 16; i++) {
      const d = (v[i] - base * 8 - 4) / 8 / scale;
      let near = Infinity, at = 0;
      for (let k = d < -0.5 ? 0 : 4, end = k + 4; k < end; k++) {
        const e = Math.abs(d - offsets[k]);
        if (e < near) { near = e; at = k; }
      }
      pick[i] = at;
      error += (near * scale) ** 2;
      if (error >= best) break;
    }
    if (error >= best) continue;
    best = error;
    chosen.set(pick);
    out[o] = base;
    out[o + 1] = (scale << 4) | index;
  }
  for (let k = 0; k < 2; k++) { // 每 8 个像素正好 24 位
    let bits = 0;
    for (let i = 0; i < 8; i++) bits = (bits << 3) | chosen[k * 8 + i];
    out[o + 2 + k * 3] = bits >> 16;
    out[o + 3 + k * 3] = bits >> 8;
    out[o + 4 + k * 3] = bits;
  }
}

// ---------------------------------------------------------------- BC：两个端点之间插值。像素按行排
function bc4(v: Float32Array, out: Uint8Array, o: number) {
  let low = FINE, high = 0;
  for (let i = 0; i < 16; i++) {
    if (v[i] < low) low = v[i];
    if (v[i] > high) high = v[i];
  }
  const a = Math.min(255, Math.max(1, Math.round((high * 255) / FINE))), b = Math.min(a - 1, Math.round((low * 255) / FINE));
  out[o] = a;
  out[o + 1] = b;
  for (let k = 0; k < 2; k++) {
    let bits = 0;
    for (let i = 0; i < 8; i++) {
      const p = v[(i & 3) * 4 + k * 2 + (i >> 2)], t = Math.min(7, Math.max(0, Math.round(((a - (p * 255) / FINE) / (a - b)) * 7)));
      bits |= (t === 0 ? 0 : t === 7 ? 1 : t + 1) << (i * 3);
    }
    out[o + 2 + k * 3] = bits;
    out[o + 3 + k * 3] = bits >> 8;
    out[o + 4 + k * 3] = bits >> 16;
  }
}

function bc1(px: Float32Array, out: Uint8Array, o: number) {
  const mean = [0, 0, 0], low = [255, 255, 255], high = [0, 0, 0];
  for (let i = 0; i < 48; i++) {
    const c = i % 3;
    mean[c] += px[i] / 16;
    low[c] = Math.min(low[c], px[i]);
    high[c] = Math.max(high[c], px[i]);
  }
  // 沿颜色变化最大的方向取两端
  let axis = [high[0] - low[0], high[1] - low[1], high[2] - low[2]];
  for (let pass = 0; pass < 2; pass++) {
    const next = [0, 0, 0];
    for (let i = 0; i < 48; i += 3) {
      const r = px[i] - mean[0], g = px[i + 1] - mean[1], b = px[i + 2] - mean[2], d = r * axis[0] + g * axis[1] + b * axis[2];
      next[0] += r * d;
      next[1] += g * d;
      next[2] += b * d;
    }
    const long = Math.hypot(...next);
    if (long < 1e-6) break;
    axis = next.map((v) => v / long);
  }
  const long = Math.hypot(...axis) || 1, [ax, ay, az] = axis.map((v) => v / long);
  let from = 0, to = 0;
  for (let i = 0; i < 48; i += 3) {
    const d = (px[i] - mean[0]) * ax + (px[i + 1] - mean[1]) * ay + (px[i + 2] - mean[2]) * az;
    from = Math.min(from, d);
    to = Math.max(to, d);
  }
  const pack = (d: number) => {
    const at = (c: number, k: number, top: number) => Math.min(top, Math.max(0, Math.round(((mean[c] + k * d) * top) / 255)));
    return (at(0, ax, 31) << 11) | (at(1, ay, 63) << 5) | at(2, az, 31);
  };
  const p = pack(from), q = pack(to), a = Math.max(p, q), b = Math.min(p, q);
  const open = (v: number) => [((v >> 11) * 255) / 31, (((v >> 5) & 63) * 255) / 63, ((v & 31) * 255) / 31];
  const A = open(a), B = open(b), D = [A[0] - B[0], A[1] - B[1], A[2] - B[2]], size = D[0] ** 2 + D[1] ** 2 + D[2] ** 2;
  let bits = 0;
  for (let i = 0; size && i < 16; i++) {
    const k = ((i & 3) * 4 + (i >> 2)) * 3; // 按行取
    const t = Math.round((((px[k] - B[0]) * D[0] + (px[k + 1] - B[1]) * D[1] + (px[k + 2] - B[2]) * D[2]) / size) * 3);
    bits |= (t <= 0 ? 1 : t >= 3 ? 0 : t === 2 ? 2 : 3) << (i * 2);
  }
  for (let k = 0; k < 4; k++) out[o + 4 + k] = bits >> (k * 8);
  out[o] = a;
  out[o + 1] = a >> 8;
  out[o + 2] = b;
  out[o + 3] = b >> 8;
}

// ---------------------------------------------------------------- 整张贴图
/** 返回全部缩小级别首尾相接的数据，布局见 levels。 */
export function pack(source: Uint8Array | Uint16Array, n: number, kind: Kind, family: Family) {
  const channels = CHANNELS[kind], color = kind === 'albedo', data = new Uint8Array(bytes(n, kind, family));
  const px = new Float32Array(16 * channels), one = new Float32Array(16), solid = family === 'etc' ? etc : bc1, plain = family === 'etc' ? eac : bc4;
  let level = source;
  for (const { size: m, at } of levels(n, kind, family)) {
    if (m < n) level = half(level, m * 2, channels, color);
    if (family === 'raw') {
      for (let i = 0; i < level.length; i++) data[at + i] = color ? level[i] : (level[i] * 255) / FINE + 0.5;
      continue;
    }
    for (let y = 0, o = at; y < m; y += 4) {
      for (let x = 0; x < m; x += 4) {
        // 像素按列排，与 ETC 一致；不足 4 的小级别重复取
        for (let i = 0, k = 0; i < 4; i++) for (let j = 0; j < 4; j++) for (let c = 0, s = (((y + j) % m) * m + ((x + i) % m)) * channels; c < channels; c++) px[k++] = level[s + c];
        if (color) {
          solid(px, data, o);
          o += 8;
          continue;
        }
        for (let c = 0; c < channels; c++, o += 8) {
          for (let i = 0; i < 16; i++) one[i] = px[i * channels + c];
          plain(one, data, o);
        }
      }
    }
  }
  return data;
}
