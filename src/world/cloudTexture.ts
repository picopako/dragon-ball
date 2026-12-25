import { DataTexture, LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, RGBAFormat } from 'three';
import { clamp, seeded, smoothstep } from '../core/math';

const SIZE = 512;

/** 由许多半球堆成的“花菜”高度场：每个像素取附近最高的球面。 */
function billow(cells: number, rnd: () => number) {
  const n = cells * cells;
  const px = Float32Array.from({ length: n }, rnd), py = Float32Array.from({ length: n }, rnd);
  const pr = Float32Array.from({ length: n }, () => 0.5 + rnd() * 0.42);
  const out = new Float32Array(SIZE * SIZE);
  for (let y = 0; y < SIZE; y++) {
    const gy = (y / SIZE) * cells, iy = Math.floor(gy);
    for (let x = 0; x < SIZE; x++) {
      const gx = (x / SIZE) * cells, ix = Math.floor(gx);
      let best = 0;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const k = ((iy + j + cells) % cells) * cells + ((ix + i + cells) % cells);
          const dx = ix + i + px[k] - gx, dy = iy + j + py[k] - gy, r = pr[k];
          const h = 1 - (dx * dx + dy * dy) / (r * r);
          if (h > 0) best = Math.max(best, Math.sqrt(h) * r);
        }
      }
      out[y * SIZE + x] = best;
    }
  }
  return out;
}

function fbm(rnd: () => number) {
  const out = new Float32Array(SIZE * SIZE);
  for (const [cells, amp] of [[4, 0.36], [8, 0.27], [16, 0.18], [32, 0.1], [64, 0.06], [128, 0.03]]) {
    const grid = Float32Array.from({ length: cells * cells }, rnd);
    for (let y = 0; y < SIZE; y++) {
      const gy = (y / SIZE) * cells, iy = Math.floor(gy), sy = smoothstep(0, 1, gy - iy);
      const a = iy * cells, b = ((iy + 1) % cells) * cells;
      for (let x = 0; x < SIZE; x++) {
        const gx = (x / SIZE) * cells, ix = Math.floor(gx), sx = smoothstep(0, 1, gx - ix), jx = (ix + 1) % cells;
        const top = grid[a + ix] * (1 - sx) + grid[a + jx] * sx;
        const low = grid[b + ix] * (1 - sx) + grid[b + jx] * sx;
        out[y * SIZE + x] += amp * (top * (1 - sy) + low * sy);
      }
    }
  }
  return out;
}

/** 可平铺的云贴图：R 团状高度，GB 高度的坡度，A 柔和 fbm（薄云与卷云）。启动时算一次。 */
function build() {
  const rnd = seeded(42);
  const layers = [[billow(5, rnd), 0.72], [billow(11, rnd), 0.32], [billow(25, rnd), 0.1]] as const;
  const soft = fbm(rnd);
  const height = new Float32Array(SIZE * SIZE);
  for (const [layer, amp] of layers) for (let i = 0; i < height.length; i++) height[i] += layer[i] * amp;
  const data = new Uint8Array(SIZE * SIZE * 4);
  const wrap = SIZE - 1;
  for (let y = 0; y < SIZE; y++) {
    for (let x = 0; x < SIZE; x++) {
      const at = (dx: number, dy: number) => height[((y + dy) & wrap) * SIZE + ((x + dx) & wrap)];
      const o = (y * SIZE + x) * 4;
      data[o] = clamp(at(0, 0) * 255, 0, 255);
      data[o + 1] = clamp((0.5 + (at(1, 0) - at(-1, 0)) * 5) * 255, 0, 255);
      data[o + 2] = clamp((0.5 + (at(0, 1) - at(0, -1)) * 5) * 255, 0, 255);
      data[o + 3] = clamp(soft[y * SIZE + x] * 255, 0, 255);
    }
  }
  const tex = new DataTexture(data, SIZE, SIZE, RGBAFormat);
  tex.wrapS = tex.wrapT = RepeatWrapping;
  tex.magFilter = LinearFilter;
  tex.minFilter = LinearMipmapLinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

let shared: DataTexture | null = null;
export const cloudTexture = () => (shared ??= build());
