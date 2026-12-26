import { PCFShadowMap, PerspectiveCamera, Scene, WebGLRenderer, type Camera } from 'three';
import './shadows';
import { Perf } from './perf';
import { EXPOSURE, Post, TONE_MAPPING } from './post';
import { BUDGET, Governor, TIERS, type Quality, type TierName } from './quality';

/** 渲染器与主循环。High 档多一个全屏 pass；其余档位与头显内在材质着色器里完成色调映射。 */
export class Engine {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.1, 6000);
  readonly perf: Perf;
  private readonly post: Post | null;
  /** 网页模式的降档器；头显内由 XR 会话自带的降档器接管。 */
  private readonly governor: Governor;
  private readonly warmup: number[] = [];
  /** 头显内的帧间隔交给 XR 自己的降档器。 */
  onXRFrame: (ms: number, busy: boolean) => void = () => undefined;

  /** 自动降档之后调用，message 如实说明改了什么。 */
  onDowngrade: (message: string) => void = () => undefined;
  /** 画面内容换档：参数已写入 quality.now，由它把材质、阴影与环境光真正切换过去。 */
  onRestyle: () => void = () => undefined;

  constructor(canvas: HTMLCanvasElement, readonly quality: Quality) {
    this.renderer = new WebGLRenderer({ canvas, antialias: quality.now.msaa && !(quality.now.post), powerPreference: 'high-performance', alpha: false });
    this.renderer.toneMapping = TONE_MAPPING;
    this.renderer.toneMappingExposure = EXPOSURE;
    this.renderer.shadowMap.enabled = quality.now.shadow > 0;
    this.renderer.shadowMap.type = PCFShadowMap;
    this.renderer.shadowMap.autoUpdate = false; // 场景静态，只在切换区域时重绘阴影
    this.perf = new Perf(this.renderer);
    this.post = quality.now.post ? new Post(this.renderer, quality.now) : null;
    const dpr = Math.min(devicePixelRatio, quality.now.dpr);
    const shrink = (k: number) => () => {
      quality.now.dpr = Math.max(0.6, Math.min(devicePixelRatio, quality.now.dpr) * k);
      this.resize();
      return `画面跟不上，已把清晰度降到 ${Math.round((quality.now.dpr / dpr) * 100)}%`;
    };
    const drops = quality.below.map((name) => () => this.drop(name));
    this.governor = new Governor([shrink(0.85), ...drops.flatMap((d) => [d, shrink(0.85)])], (m) => this.onDowngrade(m));
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  /** 画面内容降到某一档，返回给玩家看的说明。 */
  drop(name: TierName) {
    this.quality.content(name);
    this.onRestyle();
    const { shadow, surface } = TIERS[name];
    return `画面跟不上，已关闭环境光${shadow ? '、缩小阴影' : '和阴影'}${surface ? '' : '，换用简化材质'}，并减少积云与远景`;
  }

  resize() {
    if (this.renderer.xr.isPresenting) return;
    this.renderer.setPixelRatio(Math.min(devicePixelRatio, this.quality.now.dpr) * this.quality.now.web);
    this.renderer.setSize(innerWidth, innerHeight, false);
    this.camera.aspect = innerWidth / innerHeight;
    // 竖屏时放宽视角，避免画面过窄
    this.camera.fov = this.camera.aspect < 1 ? 78 : 62;
    this.camera.updateProjectionMatrix();
  }

  /** 绘制一帧。eyes 为并排的眼数（基准测试模拟双眼时为 2）。 */
  draw(camera: Camera = this.camera, eyes = 1) {
    if (this.post && this.quality.now.post) this.post.render(this.scene, camera, this.camera, eyes);
    else this.renderer.render(this.scene, camera);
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
      else if (draw !== false) this.draw();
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
