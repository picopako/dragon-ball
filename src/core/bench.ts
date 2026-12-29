import { ArrayCamera, ExternalTexture, Mesh, PerspectiveCamera, SRGBColorSpace, Texture, UnsignedShort4444Type, Vector4, WebGLRenderTarget, type Material } from 'three';
import type { Game } from '../game';
import type { Studio } from '../world/studio';
import type { World } from '../world/world';
import type { Engine } from './engine';
import type { PerfReport } from './perf';

/** 固定机位：名称、位置、朝向、俯仰。覆盖动线上的主要重负载画面。 */
const VIEWS: readonly [name: string, x: number, y: number, z: number, yaw: number, pitch: number][] = [
  ['圣地起飞', -4, 5, 52, 0, 0.3],
  ['绕塔盘旋', 36, 70, -30, 2.3, 0.1],
  ['卡林塔观景台', 9, 303, 22, 0.39, -0.12],
  ['云层之中', 98, 412, 84, 0.86, 0.3],
  ['神殿全景', 58, 640, 150, 0.37, -0.25],
  ['神殿俯瞰', 0, 690, 90, 0, -0.75],
  ['广场', 0, 603, 48, 0, 0],
  ['主殿前', 0, 603.4, 4, 0, 0.1],
  ['东侧回望', 48, 603, 20, 1.2, 0],
];
const SAMPLES = 120;
/** 所有机位轮流测多轮：后台负载只会让某几轮变慢，不会让结果变快。 */
const query = new URLSearchParams(location.search);
const PASSES = +(query.get('passes') ?? 5);
/** 预热：每个机位计时前先空跑 warm 帧；load 为这段时间里每帧额外重画的遍数，只为把 GPU 推到稳定频率，计时开始前停止。 */
const WARM = +(query.get('warm') ?? 60);
const LOAD = +(query.get('load') ?? 0);

export interface BenchResult {
  view: string;
  /** 每轮一份。 */
  passes: PerfReport[];
}

/**
 * ?bench 基准：依次停在固定机位并左右摆头，运行真实的游戏逻辑与绘制。
 * ?bench&stereo 用左右并排的双相机模拟双眼，draw call 与三角面按双眼合计。
 * ?eye=1920 再把双眼画进离屏目标（每眼 1920 × 档位 scale，按档位开 4x MSAA），与头显一致：不经过网页画布，也就没有浏览器合成的开销。
 */
export class Bench {
  /** ?views=0,4,7 只测部分机位，用于快速归因。 */
  private readonly views = (query.get('views')?.split(',').map((i) => VIEWS[+i])) ?? VIEWS;
  readonly results: BenchResult[] = this.views.map(([view]) => ({ view, passes: [] }));
  done = false;
  private index = 0;
  private frame = 0;
  private readonly pair: ArrayCamera | null;

  constructor(private readonly engine: Engine, private readonly game: Game, private readonly world: World, stereo: boolean, private readonly studio: Studio) {
    game.benchmark();
    engine.perf.sync = true;
    engine.perf.timing = query.has('gpu');
    engine.scene.visible = !query.has('empty'); // 空场景：量出测量方法本身的固定开销
    this.pair = stereo ? new ArrayCamera([new PerspectiveCamera(), new PerspectiveCamera()]) : null;
    if (stereo) game.wide = true;
    const eye = Math.round(+(query.get('eye') ?? 0) * engine.quality.now.scale);
    if (eye) {
      const target = new WebGLRenderTarget(eye * 2, eye, { samples: +(query.get('aa') ?? (engine.quality.now.msaa ? 4 : 0)), colorSpace: SRGBColorSpace });
      target.texture.internalFormat = 'RGBA8'; // 与多重采样缓冲同格式，否则解析失败、画面为空
      // 与 WebXRManager 建的目标同一标记：照常做色调映射与 sRGB 输出
      engine.perf.target = Object.assign(target, { isXRRenderTarget: true });
    }
  }

  /** 每帧逻辑之前调用：摆放机位。 */
  before() {
    if (this.done) return;
    if (this.studio.busy(this.engine.quality.now.surface > 0)) this.frame = 0; // 等高清贴图全部就位再开始计时
    const { nimbus } = this.game;
    const [, x, y, z, yaw, pitch] = this.views[this.index % this.views.length];
    nimbus.position.set(x, y, z);
    nimbus.velocity.set(0, 0, 0);
    nimbus.yaw = yaw + Math.sin(this.frame * 0.05) * 0.6;
    nimbus.pitch = pitch;
  }

  /** 每帧逻辑之后调用：统计，并在模拟双眼时返回绘制函数。 */
  after() {
    this.frame++;
    if (this.frame === WARM) this.engine.perf.reset();
    if (this.frame < WARM) for (let i = 0; i < LOAD; i++) (this.pair ? this.drawPair : () => this.engine.draw())();
    if (this.frame === WARM + SAMPLES && !this.done) {
      this.results[this.index % this.views.length].passes.push(this.engine.perf.report());
      this.frame = 0;
      this.done = ++this.index === this.views.length * PASSES;
    }
    return this.pair ? this.drawPair : undefined;
  }

  private readonly drawPair = () => {
    const { renderer, camera } = this.engine;
    const pair = this.pair!;
    const { target } = this.engine.perf;
    const w = (target ?? renderer.domElement).width / 2, h = (target ?? renderer.domElement).height;
    pair.cameras.forEach((eye, i) => {
      eye.fov = 100;
      eye.aspect = w / h;
      eye.near = camera.near;
      eye.far = camera.far;
      eye.updateProjectionMatrix();
      eye.viewport = new Vector4(i * w, 0, w, h);
      eye.quaternion.copy(camera.quaternion);
      eye.position.set(i ? 0.032 : -0.032, 0, 0).applyQuaternion(camera.quaternion).add(camera.position);
      eye.updateMatrixWorld();
    });
    pair.projectionMatrix.copy(pair.cameras[0].projectionMatrix);
    pair.matrixWorld.copy(camera.matrixWorld);
    pair.matrixWorldInverse.copy(camera.matrixWorldInverse);
    pair.position.copy(camera.position);
    pair.matrixAutoUpdate = pair.matrixWorldAutoUpdate = false;
    renderer.setRenderTarget(target);
    this.engine.draw(pair, 2);
    renderer.setRenderTarget(null);
  };

  /** 本次测量的实际配置，报告必须与数字写在一起。 */
  config() {
    const { renderer, quality, perf } = this.engine, { target } = perf, { now } = quality;
    const size = target ?? renderer.domElement;
    return {
      TIER: quality.tier,
      分辨率系数: target ? `scale ${now.scale}` : `网页 ${now.web}，实际像素比 ${renderer.getPixelRatio()}（上限 ${now.dpr}）`,
      viewport: this.pair ? `${size.width / 2}×${size.height} ×2 眼` : `${size.width}×${size.height}`,
      画到: target ? `离屏目标 ${target.samples}x MSAA` : '网页画布',
      预热: `${WARM} 帧${LOAD ? `，每帧多画 ${LOAD} 遍` : ''}`,
      画质: `post ${+now.post} bloom ${+(now.post && now.bloom)} ink ${+(now.post && now.ink)} shadow ${now.shadow} ibl ${+now.ibl} surface ${now.surface} puffs ${now.puffs} reach ${now.reach}`,
    };
  }

  /** 估算显存中的纹理体积（含 mipmap、阴影贴图与环境贴图）。 */
  textureMB() {
    const seen = new Set<Texture>();
    this.engine.scene.traverse((o) => {
      if (!(o instanceof Mesh)) return;
      for (const m of ([] as Material[]).concat(o.material)) {
        const values = [...Object.values(m), ...Object.values((m as { uniforms?: object }).uniforms ?? {}).map((u) => (u as { value: unknown }).value)];
        for (const v of values) if (v instanceof Texture) seen.add(v);
      }
    });
    let bytes = this.world.shadowBytes + this.world.lightBytes + this.studio.bytes;
    for (const t of seen) {
      if (t instanceof ExternalTexture) continue; // 本机画的贴图已由 studio 计入
      const { mipmaps } = t as { mipmaps?: { data?: { byteLength: number } }[] };
      if ((t as { isCompressedTexture?: boolean }).isCompressedTexture) { // 显存里保持压缩，按各级实际字节数算
        bytes += mipmaps!.reduce((n, m) => n + (m.data?.byteLength ?? 0), 0);
        continue;
      }
      const { width = 0, height = 0 } = (t.image ?? {}) as { width?: number; height?: number };
      const texel = t.type === UnsignedShort4444Type ? 2 : 4;
      bytes += width * height * texel * (t.generateMipmaps ? 4 / 3 : 1);
    }
    return bytes / 2 ** 20;
  }
}
