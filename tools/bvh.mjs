// 三角形求交的加速结构（按表面积代价划分的包围盒树），供离线烘焙用。数据都放在共享内存里，各线程直接读同一份。
const shared = (Type, n) => new Type(new SharedArrayBuffer(n * Type.BYTES_PER_ELEMENT));

/** tri 为每个三角形 9 个数。返回按树的顺序重排后的三角形、节点与原序号。 */
export function buildTree(tri) {
  const count = tri.length / 9, order = Uint32Array.from({ length: count }, (_, i) => i), mid = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) for (let c = 0; c < 3; c++) mid[i * 3 + c] = (tri[i * 9 + c] + tri[i * 9 + 3 + c] + tri[i * 9 + 6 + c]) / 3;
  const box = shared(Float32Array, count * 2 * 6), link = shared(Int32Array, count * 2 * 2); // link：叶子为 [起点, 个数]，内部为 [右子, 0]，左子紧跟其后
  let nodes = 0;
  const BINS = 16, bins = new Float64Array(BINS * 7), right = new Float64Array(BINS);
  const area = (b) => { const x = b[3] - b[0], y = b[4] - b[1], z = b[5] - b[2]; return x < 0 ? 0 : x * y + y * z + z * x; };
  const join = (b, at) => { for (let c = 0; c < 3; c++) { b[c] = Math.min(b[c], bins[at + c]); b[c + 3] = Math.max(b[c + 3], bins[at + c + 3]); } b[6] += bins[at + 6]; };
  const fresh = () => [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity, 0];
  /** 把三角形分进 16 个桶，挑两侧「表面积 × 个数」之和最小的切法。 */
  const split = (from, to, low, size, longest) => {
    let best = Infinity, axis = longest, cut = 0;
    for (let c = 0; c < 3; c++) {
      if (size[c] < 1e-6) continue;
      for (let i = 0; i < BINS; i++) bins.set(fresh(), i * 7);
      for (let i = from; i < to; i++) {
        const t = order[i], at = Math.min(BINS - 1, Math.floor(((mid[t * 3 + c] - low[c]) / size[c]) * BINS)) * 7;
        for (let k = 0; k < 9; k++) {
          const v = tri[t * 9 + k], e = k % 3;
          if (v < bins[at + e]) bins[at + e] = v;
          if (v > bins[at + e + 3]) bins[at + e + 3] = v;
        }
        bins[at + 6]++;
      }
      let b = fresh();
      for (let i = BINS - 1; i > 0; i--) { join(b, i * 7); right[i] = area(b) * b[6]; }
      b = fresh();
      for (let i = 1; i < BINS; i++) {
        join(b, (i - 1) * 7);
        const cost = area(b) * b[6] + right[i];
        if (b[6] && b[6] < to - from && cost < best) { best = cost; axis = c; cut = i; }
      }
    }
    let i = from, j = to - 1;
    while (i <= j) {
      if (cut && Math.min(BINS - 1, Math.floor(((mid[order[i] * 3 + axis] - low[axis]) / size[axis]) * BINS)) < cut) i++;
      else { const t = order[i]; order[i] = order[j]; order[j--] = t; }
    }
    return i > from && i < to ? i : (from + to) >> 1;
  };
  const grow = (from, to) => {
    const at = nodes++, low = [Infinity, Infinity, Infinity], high = [-Infinity, -Infinity, -Infinity], a = [...low], b = [...high];
    for (let i = from; i < to; i++) {
      const t = order[i];
      for (let k = 0; k < 9; k++) {
        const v = tri[t * 9 + k], c = k % 3;
        if (v < low[c]) low[c] = v;
        if (v > high[c]) high[c] = v;
      }
      for (let c = 0; c < 3; c++) {
        a[c] = Math.min(a[c], mid[t * 3 + c]);
        b[c] = Math.max(b[c], mid[t * 3 + c]);
      }
    }
    box.set([...low, ...high], at * 6);
    const size = b.map((v, c) => v - a[c]), axis = size.indexOf(Math.max(...size));
    if (to - from <= 4 || size[axis] < 1e-6) {
      link.set([from, to - from], at * 2);
      return at;
    }
    const half = split(from, to, a, size, axis);
    grow(from, half);
    link.set([grow(half, to), 0], at * 2);
    return at;
  };
  grow(0, count);
  const sorted = shared(Float32Array, count * 9);
  order.forEach((t, i) => sorted.set(tri.subarray(t * 9, t * 9 + 9), i * 9));
  return { box, link, tri: sorted, order };
}

/** 最近的交点：返回三角形序号（没有为 -1），距离写在 hit.t，背面击中时 hit.back 为真。 */
export function makeTracer({ box, link, tri }) {
  const stack = new Int32Array(256), hit = { t: 0, back: false };
  /** any 为真时碰到任意一个就返回，用来判断有没有被挡住。 */
  const trace = (ox, oy, oz, dx, dy, dz, reach, any = false) => {
    const ix = 1 / dx, iy = 1 / dy, iz = 1 / dz;
    let top = 0, best = reach, found = -1;
    stack[top++] = 0;
    while (top) {
      const n = stack[--top], b = n * 6;
      const x0 = (box[b] - ox) * ix, x1 = (box[b + 3] - ox) * ix, y0 = (box[b + 1] - oy) * iy, y1 = (box[b + 4] - oy) * iy, z0 = (box[b + 2] - oz) * iz, z1 = (box[b + 5] - oz) * iz;
      const near = Math.max(Math.min(x0, x1), Math.min(y0, y1), Math.min(z0, z1), 0), far = Math.min(Math.max(x0, x1), Math.max(y0, y1), Math.max(z0, z1), best);
      if (near > far) continue;
      const count = link[n * 2 + 1], at = link[n * 2];
      if (!count) {
        // 先走离起点近的一侧，早些找到交点就能跳过远处
        const l = (n + 1) * 6, r = at * 6;
        const d = (box[l] + box[l + 3] - box[r] - box[r + 3]) * dx + (box[l + 1] + box[l + 4] - box[r + 1] - box[r + 4]) * dy + (box[l + 2] + box[l + 5] - box[r + 2] - box[r + 5]) * dz;
        stack[top++] = d < 0 ? at : n + 1;
        stack[top++] = d < 0 ? n + 1 : at;
        continue;
      }
      for (let i = at; i < at + count; i++) {
        const k = i * 9, ax = tri[k], ay = tri[k + 1], az = tri[k + 2];
        const ex = tri[k + 3] - ax, ey = tri[k + 4] - ay, ez = tri[k + 5] - az, fx = tri[k + 6] - ax, fy = tri[k + 7] - ay, fz = tri[k + 8] - az;
        const px = dy * fz - dz * fy, py = dz * fx - dx * fz, pz = dx * fy - dy * fx, det = ex * px + ey * py + ez * pz;
        if (Math.abs(det) < 1e-12) continue;
        const inv = 1 / det, tx = ox - ax, ty = oy - ay, tz = oz - az, u = (tx * px + ty * py + tz * pz) * inv;
        if (u < 0 || u > 1) continue;
        const qx = ty * ez - tz * ey, qy = tz * ex - tx * ez, qz = tx * ey - ty * ex, v = (dx * qx + dy * qy + dz * qz) * inv;
        if (v < 0 || u + v > 1) continue;
        const t = (fx * qx + fy * qy + fz * qz) * inv;
        if (t > 1e-4 && t < best) {
          best = t;
          found = i;
          hit.back = det < 0;
          if (any) return i;
        }
      }
    }
    hit.t = best;
    return found;
  };
  return { trace, hit };
}
