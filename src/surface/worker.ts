// 后台线程：画贴图、压缩、存进浏览器缓存。不碰主线程和显卡，所以画的时候不影响帧率。
import { bytes, pack, type Family, type Kind } from './pack.ts';
import { paint, type PaintName } from './paint.ts';

export interface Job {
  name: PaintName;
  /** 高清版的边长。 */
  n: number;
  family: Family;
  /** 高清版没有缓存时，改为现画这个尺寸的先用着；0 表示直接画高清版。 */
  preview: number;
  kinds: Kind[];
  /** 缓存的名字，由画法代码的指纹决定：画法没变，发版后照样能用。 */
  store: string;
}

export interface Result {
  n: number;
  /** 颜色贴图的平均色（sRGB，0..1）。 */
  mean: [number, number, number];
  parts: Partial<Record<Kind, Uint8Array<ArrayBuffer>>>;
}

const address = ({ name, n, family }: Job) => new URL(`/surface/${family}-${n}-${name}`, location.origin).href;

/** 隐私模式、非安全地址或空间不足时没有缓存，每次现画即可。 */
async function recall(job: Job): Promise<Result | null> {
  try {
    const hit = await (await caches.open(job.store)).match(address(job));
    if (!hit) return null;
    const all = await hit.arrayBuffer(), parts: Result['parts'] = {};
    let at = 0;
    for (const kind of job.kinds) {
      const size = bytes(job.n, kind, job.family);
      parts[kind] = new Uint8Array(all.slice(at, at + size));
      at += size;
    }
    return at === all.byteLength ? { n: job.n, mean: JSON.parse(hit.headers.get('x-mean')!), parts } : null;
  } catch {
    return null;
  }
}

async function keep(job: Job, { mean, parts }: Result) {
  try {
    const body = new Blob(job.kinds.map((k) => parts[k]!));
    await (await caches.open(job.store)).put(address(job), new Response(body, { headers: { 'x-mean': JSON.stringify(mean) } }));
  } catch { /* 存不下就下次再画 */ }
}

function draw(job: Job, n: number): Result {
  const art = paint(job.name, n), sum = [0, 0, 0], parts: Result['parts'] = {};
  if (art.albedo) for (let i = 0; i < art.albedo.length; i += 3) for (let c = 0; c < 3; c++) sum[c] += art.albedo[i + c];
  for (const kind of job.kinds) parts[kind] = pack(art[kind]!, n, kind, job.family);
  return { n, mean: sum.map((v) => v / (n * n) / 255) as Result['mean'], parts };
}

self.onmessage = async ({ data: job }: MessageEvent<Job>) => {
  try {
    let result = await recall(job);
    if (!result) {
      result = draw(job, job.preview || job.n);
      if (!job.preview) await keep(job, result);
    }
    self.postMessage(result, { transfer: job.kinds.map((k) => result.parts[k]!.buffer) });
  } catch (error) {
    self.postMessage({ error: String(error) });
  }
};
