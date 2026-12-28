// 烘焙光照体积：在每处场景里铺一张空间网格，每个点向四周发射光线，记下「看得到多少天空」与「周围表面反弹来什么颜色的光」。
// 运行时（src/world/light.ts）用它代替到处一样亮的环境光。结果写进 public/light/*.bin（gzip）。
// 用法：node tools/light.mjs [lookout tower timechamber]，改过模型后重跑。
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { gzipSync } from 'node:zlib';
import { buildTree, makeTracer } from './bvh.mjs';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
/** 场景局部坐标（与 GLB 相同，Y 朝上）里的范围与格距（米）。sun 与 sky 是辐照度，和 sky.ts 的强度一致。 */
const STAGES = {
  lookout: { low: [-64, -1.5, -64], high: [64, 28.5, 64], cell: 1, toSun: [0.52, 0.72, 0.46], sun: [4.1, 3.55, 2.65], sky: [1.5, 1.6, 1.8] },
  tower: { low: [-13, 299, -13], high: [13, 311, 13], cell: 0.5, toSun: [0.52, 0.72, 0.46], sun: [4.1, 3.55, 2.65], sky: [1.5, 1.6, 1.8] },
  timechamber: { low: [-19, -0.5, -17], high: [19, 18.5, 33], cell: 0.6, toSun: [-0.62, 0.62, 0.48], sun: [3.4, 2.95, 2.2], sky: [2.6, 2.5, 2.3] },
};
/** 第一遍只为第二遍提供间接光，少发些光线。 */
const FULL = 192, ROUGH = 48, REACH = 90, LAMP = 8;
/** 反弹光的存储上限，开方后存 8 位。src/world/light.ts 用同一个数。 */
const PEAK = 3;
const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);

/** 在单位球面上均匀铺开的方向，每个点再整体转一个角度，把条纹打散成噪声。 */
const sphere = (rays) => Array.from({ length: rays }, (_, i) => {
  const y = 1 - (2 * i + 1) / rays, r = Math.sqrt(1 - y * y), a = i * 2.399963;
  return [r * Math.cos(a), y, r * Math.sin(a)];
});

function bake({ tree, color, kind, stage, size, slice, before }) {
  const RAYS = before ? FULL : ROUGH, SPHERE = sphere(RAYS);
  const { trace, hit } = makeTracer(tree), { low, cell, sun, sky } = stage, { tri } = tree;
  const long = Math.hypot(...stage.toSun), S = stage.toSun.map((v) => v / long), [nx, ny, nz] = size, out = [];
  /** 上一遍的结果，用来算第二次反弹；第一遍当作只有天光的一半。 */
  const again = (x, y, z, n, c) => {
    if (!before) return sky[c] * 0.4;
    const i = Math.min(nx - 1, Math.max(0, Math.round((x - low[0]) / cell - 0.5))), j = Math.min(ny - 1, Math.max(0, Math.round((y - low[1]) / cell - 0.5))), k = Math.min(nz - 1, Math.max(0, Math.round((z - low[2]) / cell - 0.5)));
    const o = (i + nx * (j + ny * k)) * 7, open = Math.min(1, Math.max(0, before[o + 3] + 2 * (before[o] * n[0] + before[o + 1] * n[1] + before[o + 2] * n[2])));
    return sky[c] * open + Math.PI * before[o + 4 + c] * (1 - open);
  };
  for (const k of slice) {
    const plane = new Float32Array(nx * ny * 8);
    for (let j = 0, o = 0; j < ny; j++) {
      for (let i = 0; i < nx; i++, o += 8) {
        const x = low[0] + (i + 0.5) * cell, y = low[1] + (j + 0.5) * cell, z = low[2] + (k + 0.5) * cell;
        const turn = ((i * 7 + j * 13 + k * 29) % 16) * 0.3927, c = Math.cos(turn), s = Math.sin(turn);
        let inside = 0, struck = 0;
        for (const [a, dy, b] of SPHERE) {
          const dx = a * c - b * s, dz = a * s + b * c;
          let px = x, py = y, pz = z, pass = 1, left = REACH;
          for (let bounce = 0; pass > 0.1 && bounce < 6; bounce++) {
            const t = trace(px, py, pz, dx, dy, dz, left);
            if (t < 0) break;
            const leafy = kind[t] === 1, take = pass * (leafy ? 0.4 : 1), dist = hit.t, back = hit.back;
            px += dx * dist; py += dy * dist; pz += dz * dist;
            left -= dist;
            pass -= take;
            if (back && !leafy) { inside++; struck += take; break; } // 打在背面：这个点多半在实体里
            const q = t * 9, ux = tri[q + 3] - tri[q], uy = tri[q + 4] - tri[q + 1], uz = tri[q + 5] - tri[q + 2], vx = tri[q + 6] - tri[q], vy = tri[q + 7] - tri[q + 1], vz = tri[q + 8] - tri[q + 2];
            let n = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
            const m = Math.hypot(...n) || 1, side = n[0] * dx + n[1] * dy + n[2] * dz > 0 ? -1 : 1;
            n = n.map((v) => (v / m) * side);
            struck += take;
            if (kind[t] === 2) { for (let e = 0; e < 3; e++) plane[o + 4 + e] += take * color[t * 3 + e] * LAMP; continue; }
            const face = Math.max(0, n[0] * S[0] + n[1] * S[1] + n[2] * S[2]), ex = px + n[0] * 0.02, ey = py + n[1] * 0.02, ez = pz + n[2] * 0.02;
            const lit = face > 0 && trace(ex, ey, ez, S[0], S[1], S[2], 200, true) < 0 ? face : 0;
            for (let e = 0; e < 3; e++) plane[o + 4 + e] += (take * color[t * 3 + e] * (sun[e] * lit + again(px + n[0] * cell * 0.7, py + n[1] * cell * 0.7, pz + n[2] * cell * 0.7, n, e))) / Math.PI;
          }
          plane[o] += (pass * dx) / RAYS;
          plane[o + 1] += (pass * dy) / RAYS;
          plane[o + 2] += (pass * dz) / RAYS;
          plane[o + 3] += pass / RAYS;
        }
        for (let e = 0; e < 3; e++) plane[o + 4 + e] /= Math.max(1, struck);
        plane[o + 7] = inside / RAYS > 0.12 ? 0 : 1;
      }
    }
    parentPort.postMessage({ k, plane }, [plane.buffer]);
  }
  parentPort.postMessage({ done: true });
}

/** 读 GLB，摊平成世界坐标的三角形，并算出每个三角形的平均颜色。 */
async function read(name, means) {
  globalThis.self = globalThis;
  const { Vector3 } = await import('three');
  const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
  const { MeshoptDecoder } = await import('three/addons/libs/meshopt_decoder.module.js');
  await MeshoptDecoder.ready;
  const file = await readFile(at(`public/models/${name}.glb`));
  const { scene } = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).parseAsync(file.buffer.slice(file.byteOffset, file.byteOffset + file.length), '');
  scene.updateMatrixWorld(true);
  const tri = [], color = [], kind = [], v = new Vector3();
  scene.traverse((o) => {
    if (!o.isMesh || /^(COL|LOD1)_/.test(o.name) || o.parent?.name.startsWith('COL_') || o.parent?.name.startsWith('LOD1_') || o.material.name === 'crystal') return;
    const { position, uv, color: tint, index } = Object.assign({}, o.geometry.attributes, { index: o.geometry.index }), mean = means[o.material.name] ?? [1, 1, 1];
    const lamp = o.material.name === 'glow', leaf = o.material.name === 'leaf', count = index?.count ?? position.count;
    for (let i = 0; i < count; i += 3) {
      const c = [0, 0, 0];
      for (let k = 0; k < 3; k++) {
        const at = index ? index.getX(i + k) : i + k;
        v.fromBufferAttribute(position, at).applyMatrix4(o.matrixWorld);
        tri.push(v.x, v.y, v.z);
        if (tint) [tint.getX(at), tint.getY(at), tint.getZ(at)].forEach((t, e) => { c[e] += t / 3; });
        else c.forEach((_, e) => { c[e] += 1 / 3; });
      }
      color.push(...c.map((t, e) => Math.min(lamp ? 1 : 0.9, t * mean[e])));
      // 枝干与叶片同一种材质，取的是图集里的纯白格：枝干是实体，只有叶片半透光
      const u = leaf ? uv.getX(index ? index.getX(i) : i) : 0, w = leaf ? uv.getY(index ? index.getX(i) : i) : 0, wood = u > 0.42 && u < 0.46 && w > 0.04 && w < 0.12;
      if (wood) for (let e = 1; e <= 3; e++) color[color.length - e] = Math.min(0.9, c[3 - e]);
      kind.push(lamp ? 2 : leaf && !wood ? 1 : 0);
    }
  });
  return { tri: new Float32Array(tri), color, kind };
}

async function run(name) {
  const stage = STAGES[name], started = performance.now(), size = stage.low.map((v, i) => Math.round((stage.high[i] - v) / stage.cell)), [nx, ny, nz] = size;
  const { paint } = await import('../src/surface/paint.ts');
  const means = { leaf: [0.3696, 0.5452, 0.2292].map(linear) };
  for (const m of ['tile', 'stone', 'plaster', 'roof', 'gold', 'relief', 'wood', 'rock', 'grass']) {
    const { albedo } = paint(m, 256), sum = [0, 0, 0];
    for (let i = 0; i < albedo.length; i++) sum[i % 3] += linear(albedo[i] / 255);
    means[m] = sum.map((v) => (v * 3) / albedo.length);
  }
  const { tri, color, kind } = await read(name, means), tree = buildTree(tri);
  const tint = new Float32Array(new SharedArrayBuffer(color.length * 4)), sort = new Uint8Array(new SharedArrayBuffer(kind.length));
  tree.order.forEach((t, i) => { sort[i] = kind[t]; for (let e = 0; e < 3; e++) tint[i * 3 + e] = color[t * 3 + e]; });
  const { order: _, ...shared } = tree, crew = Math.max(1, Math.min(5, availableParallelism() - 3));
  let before = null, valid;
  for (let pass = 0; pass < 2; pass++) {
    const all = new Float32Array(new SharedArrayBuffer(nx * ny * nz * 7 * 4));
    valid = new Uint8Array(nx * ny * nz);
    await Promise.all(Array.from({ length: crew }, (_, w) => new Promise((resolve, reject) => {
      const slice = Array.from({ length: nz }, (_, k) => k).filter((k) => k % crew === w);
      new Worker(new URL(import.meta.url), { workerData: { tree: shared, color: tint, kind: sort, stage, size, slice, before } }).on('error', reject).on('message', ({ done, k, plane }) => {
        if (done) return resolve();
        for (let i = 0; i < nx * ny; i++) {
          all.set(plane.subarray(i * 8, i * 8 + 7), (k * nx * ny + i) * 7);
          valid[k * nx * ny + i] = plane[i * 8 + 7];
        }
        if (process.stdout.isTTY || process.env.PROGRESS) process.stdout.write('.');
      });
    })));
    spread(all, valid, size);
    before = all;
  }
  const n = nx * ny * nz, bytes = new Uint8Array(n * 7);
  for (let i = 0; i < n; i++) {
    for (let e = 0; e < 3; e++) bytes[n * e + i] = Math.round((Math.min(0.5, Math.max(-0.5, before[i * 7 + e])) + 0.5) * 255);
    bytes[n * 3 + i] = Math.round(Math.min(1, before[i * 7 + 3]) * 255);
    for (let e = 4; e < 7; e++) bytes[n * e + i] = Math.round(Math.sqrt(Math.min(1, before[i * 7 + e] / PEAK)) * 255);
  }
  for (let i = bytes.length - 1; i > 0; i--) bytes[i] -= bytes[i - 1]; // 存相邻差值，平缓的地方更好压
  const head = new Float32Array([...size, ...stage.low, stage.cell, 0]);
  const packed = gzipSync(Buffer.concat([Buffer.from(head.buffer), bytes]), { level: 9 });
  await mkdir(at('public/light'), { recursive: true });
  await writeFile(at(`public/light/${name}.bin`), packed);
  console.log(`[light] ${name} ${size.join('×')}，${tri.length / 9 | 0} 面，实体内 ${(100 - valid.reduce((s, v) => s + v, 0) / n * 100).toFixed(1)}%，${(packed.length / 1024).toFixed(0)} KB，${((performance.now() - started) / 1000).toFixed(1)} 秒`);
}

/** 实体内部的点取附近有效点的平均，否则插值会把墙里的黑色带到墙面上。 */
function spread(all, valid, [nx, ny, nz]) {
  let known = valid;
  for (let round = 0; round < 3; round++) {
    const next = known.slice();
    for (let k = 0, o = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++, o++) {
      if (known[o]) continue;
      const sum = new Float64Array(7);
      let n = 0;
      for (let c = -1; c <= 1; c++) for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        if (i + a < 0 || i + a >= nx || j + b < 0 || j + b >= ny || k + c < 0 || k + c >= nz) continue;
        const p = o + a + nx * (b + ny * c);
        if (!known[p]) continue;
        const w = 1 / (a * a + b * b + c * c);
        for (let e = 0; e < 7; e++) sum[e] += all[p * 7 + e] * w;
        n += w;
      }
      if (!n) continue;
      for (let e = 0; e < 7; e++) all[o * 7 + e] = sum[e] / n;
      next[o] = 1;
    }
    known = next;
  }
}

if (isMainThread) for (const name of process.argv[2] ? process.argv.slice(2) : Object.keys(STAGES)) await run(name);
else bake(workerData);
