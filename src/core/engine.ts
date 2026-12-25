import { NeutralToneMapping, PCFShadowMap, PerspectiveCamera, Scene, WebGLRenderer } from 'three';
import './shadows';
import { Perf } from './perf';
import { BUDGET, Governor, type Quality } from './quality';

/** 渲染器与主循环。没有后处理 pass：色调映射在材质着色器内完成。 */
export class Engine {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.1, 6000);
  readonly perf: Perf;
  /** 网页模式的降档器；头显内由 XR 会话自带的降档器接管。 */
  private readonly governor: Governor;
  private readonly warmup: number[] = [];
  /** 头显内的帧间隔交给 XR 自己的降档器。 */
  onXRFrame: (ms: number, busy: boolean) => void = () => undefined;

  constructor(canvas: HTMLCanvasElement, readonly quality: Quality) {
    this.renderer = new WebGLRenderer({ canvas, antialias: quality.now.msaa, powerPreference: 'high-performance', alpha: false });
    this.renderer.toneMapping = NeutralToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // 场景静态，只在切换区域时重绘阴影
    this.perf = new Perf(this.renderer);
    const shrink = (k: number) => () => { quality.now.dpr = Math.max(0.6, Math.min(devicePixelRatio, quality.now.dpr) * k); this.resize(); };
    this.governor = new Governor([shrink(0.85), () => quality.thin(), shrink(0.85), () => quality.thin(), shrink(0.8)]);
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  resize() {
    if (this.renderer.xr.isPresenting) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.quality.now.dpr));
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.camera.aspect = innerWidth / innerHeight;
    // 竖屏时放宽视角，避免画面过窄
    this.camera.fov = this.camera.aspect < 1 ? 78 : 62;
    this.camera.updateProjectionMatrix();
  }

  /** 近裁剪面随场景切换：飞行时放远可减少远景闪烁。 */
  setNear(near: number) {
    if (this.camera.near === near) return;
    this.camera.near = near;
    this.camera.updateProjectionMatrix();
  }

  get level() {
    return this.governor.level;
  }

  /**
   * @param update 每帧逻辑；返回自定义绘制函数时（头显双眼）由它负责提交，返回 false 跳过本帧
   */
  start(update: (dt: number, now: number, frame?: XRFrame) => (() => void) | boolean | void, busy: () => boolean) {
    let last = 0;
    this.renderer.setAnimationLoop((now, frame) => {
      const raw = last ? now - last : 1000 / BUDGET.hz;
      last = now;
      if (this.renderer.xr.isPresenting) this.onXRFrame(raw, busy());
      else this.watch(raw, busy());
      this.perf.begin(now);
      const draw = update(Math.min(raw / 1000, 0.1), now, frame);
      this.perf.mark();
      if (typeof draw === 'function') draw();
      else if (draw !== false) this.renderer.render(this.scene, this.camera);
      this.perf.end();
    });
  }

  /** 先用前 60 帧估出显示器刷新率：目标是 90，屏幕只有 60Hz 时以 60 为准。 */
  private watch(raw: number, busy: boolean) {
    if (this.warmup.length < 60) {
      this.warmup.push(raw);
      if (this.warmup.length === 60) {
        const median = [...this.warmup].sort((a, b) => a - b)[30];
        this.governor.start(Math.min(BUDGET.hz, Math.max(60, 1000 / median)));
      }
      return;
    }
    this.governor.sample(raw, busy || document.hidden);
  }
}
