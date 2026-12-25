import { ArrayCamera, Mesh, PerspectiveCamera, Texture, Vector4, type Material } from 'three';
import type { Game } from '../game';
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
const WARM = 30;
const SAMPLES = 60;
/** 所有机位轮流测多轮：后台负载只会让某几轮变慢，不会让结果变快。 */
const PASSES = +(new URLSearchParams(location.search).get('passes') ?? 4);

export interface BenchResult {
  view: string;
  /** 每轮一份。 */
  passes: PerfReport[];
}

/**
 * ?bench 基准：依次停在固定机位并左右摆头，运行真实的游戏逻辑与绘制。
 * ?bench&stereo 用左右并排的双相机模拟双眼，draw call 与三角面按双眼合计。
 */
export class Bench {
  /** ?views=0,4,7 只测部分机位，用于快速归因。 */
  private readonly views = (new URLSearchParams(location.search).get('views')?.split(',').map((i) => VIEWS[+i])) ?? VIEWS;
  readonly results: BenchResult[] = this.views.map(([view]) => ({ view, passes: [] }));
  done = false;
  private index = 0;
  private frame = 0;
  private readonly pair: ArrayCamera | null;

  constructor(private readonly engine: Engine, private readonly game: Game, private readonly world: World, stereo: boolean) {
    game.benchmark();
    engine.perf.sync = true;
    this.pair = stereo ? new ArrayCamera([new PerspectiveCamera(), new PerspectiveCamera()]) : null;
    if (stereo) game.wide = true;
  }

  /** 每帧逻辑之前调用：摆放机位。 */
  before() {
    if (this.done) return;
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
    const w = renderer.domElement.width / 2, h = renderer.domElement.height;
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
    this.engine.draw(pair, 2);
  };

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
    let bytes = this.world.shadowBytes;
    for (const t of seen) {
      const { width = 0, height = 0 } = (t.image ?? {}) as { width?: number; height?: number };
      bytes += width * height * 4 * (t.generateMipmaps ? 4 / 3 : 1);
    }
    return bytes / 2 ** 20;
  }
}
