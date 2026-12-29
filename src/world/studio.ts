import { ExternalTexture, SRGBColorSpace, type WebGLRenderer } from 'three';
import { MOBILE } from '../core/config';
import { levels, type Family, type Kind } from '../surface/pack';
import type { PaintName } from '../surface/paint';
import type { Job, Result } from '../surface/worker';

/** 开场先用的边长：每张约几十毫秒，随模型下载一起画完。 */
const PREVIEW = 512;
/** 高清版的边长。内存小于 8 GB 的手机减半，画一张 2048 的临时内存约 200 MB。 */
const FULL = !MOBILE || ((navigator as { deviceMemory?: number }).deviceMemory ?? 4) >= 8 ? 2048 : 1024;
/** 每帧最多上传的字节数，一张 2048 的材质分约 30 帧传完，不占用绘制时间。 */
const SLICE = 256 * 1024;

const KINDS = (name: PaintName): Kind[] => (name === 'grain' || name === 'trowel' || name === 'crag' ? ['normal', 'tone'] : ['albedo', 'normal']);
const NAMES: readonly PaintName[] = ['tile', 'relief', 'plaster', 'stone', 'grain', 'trowel', 'roof', 'gold', 'rock', 'grass', 'crag', 'wood'];
/** 各区域先画眼前最多的材质，其余随后补齐。 */
const FIRST: Record<string, readonly PaintName[]> = {
  ground: ['grass', 'crag', 'rock', 'relief', 'stone', 'grain', 'wood'],
  tower: ['relief', 'grain', 'tile', 'roof', 'gold'],
  lookout: ['tile', 'grain', 'plaster', 'trowel', 'stone', 'relief'],
  void: ['stone', 'grain', 'plaster', 'trowel', 'gold'],
};

/** 一张贴图：外壳不变，显存里的内容先是预览版，画好后换成高清版，所以材质不用改。 */
class Slot {
  readonly texture = new ExternalTexture();
  bytes = 0;

  constructor(name: PaintName, readonly kind: Kind) {
    this.texture.name = `${name}_${kind}`;
    if (kind === 'albedo') this.texture.colorSpace = SRGBColorSpace;
  }
}

interface Upload {
  slot: Slot;
  n: number;
  data: Uint8Array<ArrayBuffer>;
  handle: WebGLTexture | null;
  level: number;
  row: number;
}

/**
 * 材质贴图在本机现画：公式只有几十 KB，比下载成品小得多，清晰度也不受下载体积限制。
 * 开场先画小图；进入后由一个后台线程逐张画高清版，存进浏览器缓存，再分帧传给显卡。下次打开直接读缓存。
 */
export class Studio {
  private readonly slots = {} as Record<PaintName, Slot[]>;
  readonly means = {} as Record<PaintName, [number, number, number]>;
  private readonly sizes = {} as Record<PaintName, number>;
  private readonly family: Family;
  private readonly gl: WebGL2RenderingContext;
  private readonly sharp: number;
  private readonly store = `surface-${__PAINT__}`;
  private readonly uploads: Upload[] = [];
  private worker: Worker | null = null;
  private drawing: PaintName | null = null;
  private failed = false;
  private since = 0;

  constructor(private readonly renderer: WebGLRenderer, private readonly anisotropy: number) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    const has = (name: string) => !!this.gl.getExtension(name), asked = new URLSearchParams(location.search).get('textures');
    const formats: Family[] = ['raw'];
    if (has('WEBGL_compressed_texture_s3tc_srgb') && has('EXT_texture_compression_rgtc')) formats.unshift('bc');
    if (has('WEBGL_compressed_texture_etc')) formats.unshift('etc'); // 头显走这条，桌面有就优先用，测到的才是同一条路
    this.family = formats.find((f) => f === asked) ?? formats[0];
    this.sharp = has('EXT_texture_filter_anisotropic') ? renderer.capabilities.getMaxAnisotropy() : 0;
    for (const name of NAMES) this.slots[name] = KINDS(name).map((kind) => new Slot(name, kind));
  }

  texture(name: PaintName, kind: Kind) {
    return this.slots[name].find((s) => s.kind === kind)!.texture;
  }

  private job(name: PaintName, preview: number): Job {
    return { name, n: FULL, family: this.family, preview, kinds: KINDS(name), store: this.store };
  }

  private hire() {
    return new Worker(new URL('../surface/worker.ts', import.meta.url), { type: 'module' });
  }

  private ask(worker: Worker, job: Job) {
    return new Promise<Result>((resolve, reject) => {
      worker.onmessage = ({ data }: MessageEvent<Result & { error?: string }>) => (data.error ? reject(new Error(data.error)) : resolve(data));
      worker.onerror = (e) => reject(new Error(e.message || '贴图线程启动失败'));
      worker.postMessage(job);
    });
  }

  /** 开场：有缓存就直接用高清版，否则画小图。和模型下载同时进行，多开几个线程。 */
  async open(onProgress: (ratio: number) => void) {
    const queue = [...NAMES], crew = Math.max(1, Math.min(3, (navigator.hardwareConcurrency || 4) - 2));
    let done = 0;
    await Promise.all(Array.from({ length: crew }, async () => {
      const worker = this.hire();
      try {
        for (let name; (name = queue.shift());) {
          this.take(name, await this.ask(worker, this.job(name, PREVIEW)));
          onProgress(++done / NAMES.length);
        }
      } finally {
        worker.terminate();
      }
    }));
    while (this.uploads.length) this.push(Infinity);
  }

  private take(name: PaintName, { n, mean, parts }: Result) {
    this.sizes[name] = n;
    this.means[name] = mean;
    for (const slot of this.slots[name]) this.uploads.push({ slot, n, data: parts[slot.kind]!, handle: null, level: 0, row: 0 });
  }

  /** 高清版还没全部就位。画不了只能停在小图，或 wanted 为假不需要高清版时，不算忙。 */
  busy(wanted: boolean) {
    return this.uploads.length > 0 || (wanted && !this.failed && NAMES.some((n) => this.sizes[n] !== FULL));
  }

  /** 显存占用。 */
  get bytes() {
    return Object.values(this.slots).flat().reduce((n, s) => n + s.bytes, 0);
  }

  /** 如「高清贴图 7/12」；全部就位后附上从打开页面算起的秒数，几秒内就位说明用上了缓存。 */
  describe() {
    const ready = NAMES.filter((n) => this.sizes[n] === FULL).length;
    return `高清贴图 ${ready}/${NAMES.length}${this.failed ? '（未画成）' : this.since ? `（${this.since} 秒）` : ''}`;
  }

  /** 每帧调用。wanted 为假（最低一级不用这些贴图）时不开工。 */
  tick(region: string, wanted: boolean) {
    if (this.uploads.length) this.push(SLICE);
    if (this.uploads.length < 3 && wanted && !this.drawing && !this.failed) void this.next(region);
  }

  private async next(region: string) {
    const name = [...FIRST[region] ?? [], ...NAMES].find((n) => this.sizes[n] !== FULL);
    if (!name) {
      if (!this.uploads.length) this.since ||= Math.round(performance.now() / 1000);
      this.retire();
      return;
    }
    this.drawing = name;
    try {
      this.take(name, await this.ask(this.worker ??= this.hire(), this.job(name, 0)));
    } catch (error) {
      console.warn('高清贴图没有画成，继续用小图：', error);
      this.failed = true;
      this.retire();
    }
    this.drawing = null;
  }

  /** 全部画完：关掉线程，清掉旧画法留下的缓存。 */
  private retire() {
    if (!this.worker) return;
    this.worker.terminate();
    this.worker = null;
    if ('caches' in globalThis) {
      void caches.keys().then((all) => Promise.all(all.filter((k) => k.startsWith('surface-') && k !== this.store).map((k) => caches.delete(k)))).catch(() => undefined);
    }
  }

  /** 传一部分数据；整张传完才换上，中途画面仍用旧图。 */
  private push(budget: number) {
    const { gl, family } = this, up = this.uploads[0], { slot, n, data } = up, list = levels(n, slot.kind, family);
    // 借用 three 的绑定缓存，免得它以为原来的贴图还绑着
    const bind = (h: WebGLTexture) => this.renderer.state.bindTexture(gl.TEXTURE_2D, h);
    const [inner, outer] = this.format(slot.kind);
    if (!up.handle) {
      bind(up.handle = gl.createTexture());
      gl.texStorage2D(gl.TEXTURE_2D, list.length, inner, n, n);
      for (const [key, value] of [[gl.TEXTURE_WRAP_S, gl.REPEAT], [gl.TEXTURE_WRAP_T, gl.REPEAT], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
      if (this.sharp) gl.texParameterf(gl.TEXTURE_2D, 0x84fe, Math.min(this.sharp, this.anisotropy));
    } else bind(up.handle);
    // 查询显卡状态会让主线程停下来等它，压缩格式用不着，只在不压缩时查
    const raw = family === 'raw', was = raw ? [gl.UNPACK_ALIGNMENT, gl.UNPACK_FLIP_Y_WEBGL].map((k) => gl.getParameter(k) as number) : [];
    if (raw) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    }
    while (budget > 0 && up.level < list.length) {
      const { size, at, stride, rows } = list[up.level], count = Math.min(rows - up.row, Math.max(1, Math.floor(budget / stride)));
      const part = data.subarray(at + up.row * stride, at + (up.row + count) * stride);
      if (raw) gl.texSubImage2D(gl.TEXTURE_2D, up.level, 0, up.row, size, count, outer, gl.UNSIGNED_BYTE, part);
      else gl.compressedTexSubImage2D(gl.TEXTURE_2D, up.level, 0, up.row * 4, size, Math.min(size, count * 4), inner, part);
      budget -= part.length;
      if ((up.row += count) === rows) {
        up.row = 0;
        up.level++;
      }
    }
    if (raw) {
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, was[0]);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, was[1]);
    }
    if (up.level < list.length) return;
    this.uploads.shift();
    const old = slot.texture.sourceTexture as WebGLTexture | null;
    slot.texture.sourceTexture = up.handle;
    slot.bytes = data.length;
    if (old) gl.deleteTexture(old);
  }

  /** 显存格式与原始数据的通道。 */
  private format(kind: Kind): [inner: number, outer: number] {
    const { gl } = this;
    if (this.family === 'etc') return [{ albedo: 0x9275, normal: 0x9272, tone: 0x9270 }[kind], 0];
    if (this.family === 'bc') return [{ albedo: 0x8c4c, normal: 0x8dbd, tone: 0x8dbb }[kind], 0];
    return { albedo: [gl.SRGB8, gl.RGB], normal: [gl.RG8, gl.RG], tone: [gl.R8, gl.RED] }[kind] as [number, number];
  }
}
