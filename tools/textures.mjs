// 把 .cache/textures 里的原始像素压缩成 public/textures/*.ktx2。只有几张随站点下载，其余材质由 src/surface 在用户设备上现画。
// 颜色用 ETC1S（每像素 4 位），云与带透明度的用 UASTC（8 位）；加载时转成显卡支持的压缩格式。
// 用法：npm run models 会自动调用；只压几张：node tools/textures.mjs leaf_albedo sea
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import { paint } from '../src/surface/paint.ts';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const RAW = at('.cache/textures/'), OUT = at('public/textures/');

async function pack(file) {
  const [name, size] = file.split('.'), [width, height] = size.split('x').map(Number);
  const data = await readFile(RAW + file);
  const color = /_albedo$/.test(name), block = !color || name === 'leaf_albedo';
  const { encodeToKTX2 } = await import('ktx2-encoder');
  const out = await encodeToKTX2(new Uint8Array(data), {
    imageDecoder: async (d) => ({ width, height, data: d }),
    isKTX2File: true, generateMipmap: true, isPerceptual: color, isSetKTX2SRGBTransferFunc: color,
    ...(block ? { isUASTC: true, uastcLDRQualityLevel: 2, enableRDO: true, rdoQualityLevel: 1, needSupercompression: true }
      : { isUASTC: false, qualityLevel: 230, compressionLevel: 2 }),
  });
  await writeFile(`${OUT}${name}.ktx2`, out);
  return { name, bytes: out.length };
}

if (isMainThread) {
  const only = process.argv.slice(2);
  // 金饰的粗糙度（G）与金属度（B），与运行时的金色图案同一份画法；变化平缓，512 足够
  const { n, rough } = paint('gold', 512), orm = new Uint8Array(n * n * 4);
  for (let i = 0; i < n * n; i++) orm.set([255, rough[i], 191, 255], i * 4);
  await mkdir(RAW, { recursive: true });
  await writeFile(`${RAW}gold_orm.${n}x${n}.rgba`, orm);
  const files = (await readdir(RAW)).filter((f) => f.endsWith('.rgba') && (!only.length || only.includes(f.split('.')[0])));
  // 大图先压，免得最后只剩一个线程在忙
  const sized = await Promise.all(files.map(async (f) => [f, (await stat(RAW + f)).size]));
  const queue = sized.sort((a, b) => b[1] - a[1]).map(([f]) => f), done = [];
  await mkdir(OUT, { recursive: true });
  await Promise.all(Array.from({ length: Math.min(4, Math.max(1, availableParallelism() - 2), queue.length) }, async () => {
    for (let file; (file = queue.shift());) {
      const result = await new Promise((resolve, reject) => {
        new Worker(new URL(import.meta.url), { workerData: file, stdout: true }).once('message', resolve).once('error', reject);
      });
      done.push(result);
      console.log(`[ktx2] ${result.name} ${(result.bytes / 1024).toFixed(0)} KB`);
    }
  }));
  await mkdir(at('public/basis'), { recursive: true });
  for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) await copyFile(at(`node_modules/three/examples/jsm/libs/basis/${f}`), at(`public/basis/${f}`));
  console.log(`[ktx2] 合计 ${(done.reduce((n, r) => n + r.bytes, 0) / 2 ** 20).toFixed(1)} MB`);
} else {
  parentPort.postMessage(await pack(workerData));
}
