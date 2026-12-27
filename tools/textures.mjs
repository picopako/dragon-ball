// 把 .cache/textures 里的原始像素压缩成 public/textures/*.ktx2，并写出 src/world/surfaces.json。
// 颜色用 ETC1S（每像素 4 位），法线、细节与带透明度的用 UASTC（8 位）；加载时转成显卡支持的压缩格式。
// 用法：npm run models 会自动调用；只压几张：node tools/textures.mjs tile_albedo sea
import { copyFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';

const at = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const RAW = at('.cache/textures/'), OUT = at('public/textures/'), TABLE = at('src/world/surfaces.json');

async function pack(file) {
  const [name, size] = file.split('.'), [width, height] = size.split('x').map(Number);
  const data = await readFile(RAW + file);
  const color = /_albedo$/.test(name), normal = /_normal$/.test(name), block = !color || name === 'leaf_albedo';
  const { encodeToKTX2 } = await import('ktx2-encoder');
  const out = await encodeToKTX2(new Uint8Array(data), {
    imageDecoder: async (d) => ({ width, height, data: d }),
    isKTX2File: true, generateMipmap: true, isPerceptual: color, isSetKTX2SRGBTransferFunc: color, isNormalMap: normal,
    ...(block ? { isUASTC: true, uastcLDRQualityLevel: 2, enableRDO: true, rdoQualityLevel: normal ? 1.5 : 1, needSupercompression: true }
      : { isUASTC: false, qualityLevel: 230, compressionLevel: 2 }),
  });
  await writeFile(`${OUT}${name}.ktx2`, out);
  let mean = null;
  if (color) {
    const sum = [0, 0, 0];
    for (let i = 0; i < data.length; i += 4) for (let c = 0; c < 3; c++) sum[c] += data[i + c];
    mean = sum.map((v) => +(v / (data.length / 4) / 255).toFixed(4));
  }
  return { name, bytes: out.length, mean };
}

if (isMainThread) {
  const only = process.argv.slice(2);
  const files = (await readdir(RAW)).filter((f) => f.endsWith('.rgba') && (!only.length || only.includes(f.split('.')[0])));
  // 大图先压，免得最后只剩一个线程在忙
  const sized = await Promise.all(files.map(async (f) => [f, (await stat(RAW + f)).size]));
  const queue = sized.sort((a, b) => b[1] - a[1]).map(([f]) => f), done = [];
  await mkdir(OUT, { recursive: true });
  await Promise.all(Array.from({ length: Math.min(4, availableParallelism() - 2, queue.length) }, async () => {
    for (let file; (file = queue.shift());) {
      const result = await new Promise((resolve, reject) => {
        new Worker(new URL(import.meta.url), { workerData: file, stdout: true }).once('message', resolve).once('error', reject);
      });
      done.push(result);
      console.log(`[ktx2] ${result.name} ${(result.bytes / 1024).toFixed(0)} KB`);
    }
  }));
  // 每种颜色贴图的平均色：最低一级去掉贴图后用它保持色调
  const table = JSON.parse(await readFile(TABLE, 'utf8').catch(() => '{}'));
  for (const { name, mean } of done) if (mean) table[name.slice(0, -7)] = mean;
  await writeFile(TABLE, `${JSON.stringify(Object.fromEntries(Object.entries(table).sort()), null, 1).replace(/\n\s{2,}/g, ' ').replace(/\n \]/g, ' ]')}\n`);
  await mkdir(at('public/basis'), { recursive: true });
  for (const f of ['basis_transcoder.js', 'basis_transcoder.wasm']) await copyFile(at(`node_modules/three/examples/jsm/libs/basis/${f}`), at(`public/basis/${f}`));
  console.log(`[ktx2] 合计 ${(done.reduce((n, r) => n + r.bytes, 0) / 2 ** 20).toFixed(1)} MB`);
} else {
  parentPort.postMessage(await pack(workerData));
}
