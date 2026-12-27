import { PCFShadowMap, PerspectiveCamera, Scene, WebGLRenderer, type Camera } from 'three';
import './shadows';
import { Perf, type BothEyes } from './perf';
import { EXPOSURE, Post, TONE_MAPPING } from './post';
import { BUDGET, Governor, type Quality } from './quality';

/** 渲染器与主循环。High 档多一个全屏 pass；其余档位与头显内在材质着色器里完成色调映射。 */
export class Engine {
  readonly renderer: WebGLRenderer;
  readonly scene = new Scene();
  readonly camera = new PerspectiveCamera(62, 1, 0.1, 6000);
  readonly perf: Perf;
  private readonly post: Post | null;
  /** 按帧间隔调整画质，网页与头显共用。 */
  readonly governor: Governor;
  private readonly warmup: number[] = [];
  /** 网页模式估出的刷新率；退出全空间后按它重新开始统计。 */
  webHz: number = BUDGET.hz;
  /** 画面是否正被白幕遮住，且还没到最白：此时换材质看不出停顿。 */
  covered: () => boolean = () => false;
  /** 自动降档之后调用，message 如实说明改了什么。升回来不提示。 */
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
    // 头显支持时一次绘制同时画两只眼，绘制次数减半（tools/three-multiview.mjs）；?multiview=0 关掉，用来在真机上对比
    (this.renderer.xr as BothEyes).multiview = new URLSearchParams(location.search).get('multiview') !== '0';
    this.perf = new Perf(this.renderer);
    this.post = quality.now.post ? new Post(this.renderer, quality.now) : null;
    this.governor = new Governor(quality, (level) => this.shift(level), () => this.covered());
    this.resize();
    addEventListener('resize', () => this.resize());
  }

  /** 换到某一级画质。注视点渲染与积云、远景即时生效；阴影、环境光、材质要重编译，由 onRestyle 用白闪遮住。 */
  private shift(level: number) {
    const { quality, renderer } = this, { isPresenting } = renderer.xr, heavy = quality.heavy(level);
    const cut = quality.apply(level, isPresenting);
    if (isPresenting) renderer.xr.setFoveation(quality.now.foveation);
    else this.resize();
    if (heavy) this.onRestyle();
    if (cut.length) this.onDowngrade(`为保持流畅，已${cut.join('、')}`);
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
      if (this.renderer.xr.isPresenting) this.governor.sample(raw, busy());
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
        this.webHz = Math.min(BUDGET.hz, Math.max(60, 1000 / median));
        this.governor.start(this.webHz);
      }
      return;
    }
    this.governor.sample(raw, busy || document.hidden);
  }
}
