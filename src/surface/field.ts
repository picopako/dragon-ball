// 程序化贴图的基础工具：可平铺的噪声、模糊、法线与线条画布。浏览器工作线程和 Node 构建脚本共用这份代码。
// 约定：场是 n×n 的一维数组，第 0 行为 v=0；分辨率只影响清晰度，不改变图案。

export type Field = Float32Array;
export type Rgb = readonly [number, number, number];

export const { PI } = Math, TAU = PI * 2;
export const clip = (v: number, a = 0, b = 1) => (v < a ? a : v > b ? b : v);
export const mod = (a: number, n: number) => ((a % n) + n) % n;
export const step = (a: number, b: number, v: number) => {
  const t = clip((v - a) / (b - a));
  return t * t * (3 - 2 * t);
};
export const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as unknown as Rgb;

/** 一种材质的随机数种子：PCG64 的初始状态与增量，来自 numpy.random.default_rng(序号)，这样图案与最初用 numpy 画的一致。 */
export type Seed = readonly [state: bigint, inc: bigint];
const MULTIPLIER = 0x2360ed051fc65da44385df649fccf645n, WORD = (1n << 64n) - 1n;

export class Rng {
  private state: bigint;
  private readonly inc: bigint;

  constructor([state, inc]: Seed) {
    this.state = state;
    this.inc = inc;
  }

  /** 0..1 */
  random() {
    this.state = BigInt.asUintN(128, this.state * MULTIPLIER + this.inc);
    const x = (this.state >> 64n) ^ (this.state & WORD), turn = this.state >> 122n;
    return Number(BigInt.asUintN(64, (x >> turn) | (x << (64n - turn))) >> 11n) * 2 ** -53;
  }

  uniform(a: number, b: number) {
    return a + (b - a) * this.random();
  }

  normal(mean: number, sd: number) {
    return mean + sd * Math.sqrt(-2 * Math.log(1 - this.random())) * Math.cos(TAU * this.random());
  }

  list(count: number) {
    const out = new Float32Array(count);
    for (let i = 0; i < count; i++) out[i] = this.random();
    return out;
  }
}

/** 每个像素落在哪一格、格内的平滑权重。 */
function spread(n: number, cells: number) {
  const at = new Int32Array(n), f = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const t = (k * cells) / n, i = Math.floor(t), s = t - i;
    at[k] = i % cells;
    f[k] = s * s * (3 - 2 * s);
  }
  return { at, f };
}

/** 把一层格点噪声乘 amp 后加到 out 上。 */
function lay(out: Field, n: number, cells: number, g: Float32Array, amp: number) {
  const { at, f } = spread(n, cells), line = new Float32Array(cells + 1);
  for (let y = 0; y < n; y++) {
    const a = at[y] * cells, b = ((at[y] + 1) % cells) * cells, t = f[y];
    for (let c = 0; c < cells; c++) line[c] = (g[a + c] * (1 - t) + g[b + c] * t) * amp;
    line[cells] = line[0];
    for (let x = 0, o = y * n; x < n; x++, o++) {
      const i = at[x], s = f[x];
      out[o] += line[i] * (1 - s) + line[i + 1] * s;
    }
  }
}

/** 噪声的第 0 行（along = 'x'）或第 0 列，用来画沿一个方向拉长的条纹。 */
export function streak(n: number, cells: number, rng: Rng, along: 'x' | 'y') {
  const g = rng.list(cells * cells), { at, f } = spread(n, cells), k = along === 'x' ? 1 : cells, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = g[at[i] * k] * (1 - f[i]) + g[((at[i] + 1) % cells) * k] * f[i];
  return out;
}

/**
 * 多层噪声叠加，0..1。
 * 格子比像素还密的层只消耗随机数、不画；fine 是分辨率足够时额外加的更细的层，用独立的随机数，不影响后面的图案；裂纹与石纹不要加，会变得毛糙。
 */
export function fbm(n: number, cells: number, octaves: number, rng: Rng, gain = 0.5, fine = 0): Field {
  const out = new Float32Array(n * n), total = (1 - gain ** octaves) / (1 - gain);
  let amp = 1 / total, flat = 0;
  for (let k = 0; k < octaves; k++, cells *= 2, amp *= gain) {
    const g = rng.list(cells * cells);
    if (cells <= n / 2) lay(out, n, cells, g, amp);
    else flat += amp / 2;
  }
  for (let k = 0; k < fine && cells <= n * 0.4; k++, cells *= 2, amp *= gain) {
    const g = new Float32Array(cells * cells);
    let s = cells * 7919 + 1;
    for (let i = 0; i < g.length; i++) {
      s = (s + 0x6d2b79f5) | 0;
      let t = Math.imul(s ^ (s >>> 15), 1 | s);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      g[i] = ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
    }
    lay(out, n, cells, g, amp);
    flat -= amp / 2;
  }
  if (flat) for (let i = 0; i < out.length; i++) out[i] += flat;
  return out;
}

/** 每一列的平均值，只用来画竖向水痕，所以直接在格点上算。 */
export function fbmColumns(n: number, cells: number, octaves: number, rng: Rng) {
  const out = new Float32Array(n), total = 2 - 2 ** (1 - octaves);
  for (let k = 0, amp = 1 / total; k < octaves; k++, cells *= 2, amp /= 2) {
    const g = rng.list(cells * cells), mean = new Float32Array(cells + 1), { at, f } = spread(n, cells);
    for (let i = 0; i < g.length; i++) mean[i % cells] += (g[i] / cells) * amp;
    mean[cells] = mean[0];
    for (let x = 0; x < n; x++) out[x] += mean[at[x]] * (1 - f[x]) + mean[at[x] + 1] * f[x];
  }
  return out;
}

/** 一维循环线性取样。 */
export function sample(line: Float32Array, at: number) {
  const n = line.length, i = Math.floor(at), f = at - i, a = mod(i, n);
  return line[a] * (1 - f) + line[a + 1 === n ? 0 : a + 1] * f;
}

/** 可平铺的盒式模糊，做两遍近似高斯。 */
export function blur(a: Field, n: number, r: number): Field {
  if (r < 1) return a;
  const w = 2 * r + 1, mask = n - 1;
  let from = a;
  for (let pass = 0; pass < 2; pass++) {
    const mid = new Float32Array(n * n), to = new Float32Array(n * n), sum = new Float64Array(n);
    for (let y = -r; y <= r; y++) for (let x = 0, o = (y & mask) * n; x < n; x++) sum[x] += from[o + x];
    for (let y = 0; y < n; y++) {
      const o = y * n, add = ((y + r + 1) & mask) * n, cut = ((y - r) & mask) * n;
      for (let x = 0; x < n; x++) {
        mid[o + x] = sum[x] / w;
        sum[x] += from[add + x] - from[cut + x];
      }
    }
    for (let y = 0; y < n; y++) {
      const o = y * n;
      let s = 0;
      for (let x = -r; x <= r; x++) s += mid[o + (x & mask)];
      for (let x = 0; x < n; x++) {
        to[o + x] = s / w;
        s += mid[o + ((x + r + 1) & mask)] - mid[o + ((x - r) & mask)];
      }
    }
    from = to;
  }
  return from;
}

/** 低于周围的地方压暗，等效于小尺度环境光遮蔽。 */
export function cavity(h: Field, n: number, r: number, k: number): Field {
  const soft = blur(h, n, r), out = new Float32Array(n * n);
  for (let i = 0; i < out.length; i++) out[i] = clip(1 - clip(soft[i] - h[i]) * k, 0.35, 1);
  return out;
}

/** 法线一个分量的取值范围，对应 -1..1；比 8 位细，平缓处不出色阶。 */
export const FINE = 2047;

/** 高度 → 切线空间法线的 x、y，交错存放；z 在着色器里还原。 */
export function normals(h: Field, n: number, strength: number) {
  const out = new Uint16Array(n * n * 2), mask = n - 1, k = strength / 2;
  for (let y = 0, o = 0; y < n; y++) {
    const row = y * n, up = ((y + 1) & mask) * n, down = ((y - 1) & mask) * n;
    for (let x = 0; x < n; x++) {
      const dx = (h[row + ((x + 1) & mask)] - h[row + ((x - 1) & mask)]) * k, dy = (h[up + x] - h[down + x]) * k;
      const s = 0.5 / Math.sqrt(dx * dx + dy * dy + 1);
      out[o++] = (0.5 - dx * s) * FINE + 0.5;
      out[o++] = (0.5 - dy * s) * FINE + 0.5;
    }
  }
  return out;
}

type Point = readonly [number, number];

/** 画线条用的距离场画布（四边循环），覆盖 size×size 个单位；a 为各处线条强度的最大值。 */
export class Canvas {
  readonly a: Field;
  private readonly n: number;
  private readonly scale: number;

  constructor(n: number, size = 1) {
    this.n = n;
    this.scale = n / size;
    this.a = new Float32Array(n * n);
  }

  stroke(pts: readonly Point[], width: number, height = 1) {
    const { n, a, scale } = this, m = width * 1.2;
    for (let k = 0; k + 1 < pts.length; k++) {
      const [x0, y0] = pts[k], [x1, y1] = pts[k + 1], dx = x1 - x0, dy = y1 - y0, long = Math.max(dx * dx + dy * dy, 1e-9);
      const i0 = Math.floor((Math.min(x0, x1) - m) * scale), i1 = Math.ceil((Math.max(x0, x1) + m) * scale);
      const j0 = Math.floor((Math.min(y0, y1) - m) * scale), j1 = Math.ceil((Math.max(y0, y1) + m) * scale);
      for (let j = j0; j <= j1; j++) {
        const py = j / scale - y0, row = mod(j, n) * n;
        for (let i = i0; i <= i1; i++) {
          const px = i / scale - x0, t = clip((px * dx + py * dy) / long);
          const ex = px - dx * t, ey = py - dy * t, d = (ex * ex + ey * ey) / (width * width);
          if (d >= 1) continue;
          const v = Math.sqrt(1 - d) * height, o = row + mod(i, n);
          if (v > a[o]) a[o] = v;
        }
      }
    }
    return this;
  }

  arc(x: number, y: number, r: number, from: number, to: number, width: number, height = 1, end = r, seg = 20) {
    const pts = Array.from({ length: seg + 1 }, (_, k): Point => {
      const q = r + ((end - r) * k) / seg, a = from + ((to - from) * k) / seg;
      return [x + q * Math.cos(a), y + q * Math.sin(a)];
    });
    return this.stroke(pts, width, height);
  }

  /** 卷草：向内收的螺线，末端带一颗珠子。 */
  scroll(x: number, y: number, r: number, from: number, turn: number, width: number) {
    return this.arc(x, y, r, from, from + turn, width, 1, r * 0.18, 30).stroke([[x, y], [x + 1e-4, y]], width * 1.7);
  }
}

/** 可平铺的 Worley 噪声：到最近点的距离（以格宽计）与所在格的随机值。 */
export function cells(n: number, count: number, rng: Rng) {
  const px = rng.list(count * count), py = rng.list(count * count), tone = rng.list(count * count);
  const near = new Float32Array(n * n), ident = new Float32Array(n * n);
  for (let j = 0, o = 0; j < n; j++) {
    const y = (j * count) / n, cj = Math.floor(y);
    for (let i = 0; i < n; i++, o++) {
      const x = (i * count) / n, ci = Math.floor(x);
      let best = 81, pick = 0;
      for (let dj = -1; dj <= 1; dj++) {
        const row = ((cj + dj + count) % count) * count;
        for (let di = -1; di <= 1; di++) {
          const c = row + ((ci + di + count) % count), ex = ci + di + px[c] - x, ey = cj + dj + py[c] - y, d = ex * ex + ey * ey;
          if (d < best) { best = d; pick = c; }
        }
      }
      near[o] = Math.sqrt(best);
      ident[o] = tone[pick];
    }
  }
  return { near, ident };
}
