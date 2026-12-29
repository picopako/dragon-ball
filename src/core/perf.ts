import type { WebGLRenderer, WebGLRenderTarget } from 'three';
import { BUDGET } from './quality';

/** tools/three-multiview.mjs 给 renderer.xr 加的两个字段。 */
export type BothEyes = WebGLRenderer['xr'] & { multiview: boolean; bothEyes: { samples: number } | null };

const SIZE = 180;

export interface PerfReport {
  fps: number; ms: number; p95: number;
  /** 单帧完整耗时（CPU + 等待 GPU 画完），仅 sync 模式有值。 */
  cost: number; costP50: number; costP95: number;
  /** 25 分位：后台负载只会让帧变慢，较快的帧更接近真实成本。只用于归因，不用于判定达标。 */
  costP25: number;
  /** calls / segments / triangles 取统计窗口内的最大值。 */
  logic: number; cpu: number; gpu: number | null; calls: number; segments: number; triangles: number;
  textures: number; slow: number;
}

/** 帧时间、CPU / GPU 耗时、draw call、实际提交段数与三角面统计。GPU 计时依赖浏览器扩展，不支持时为 null。 */
export class Perf {
  private readonly frames: number[] = [];
  private readonly logics: number[] = [];
  private readonly cpus: number[] = [];
  private readonly gpus: number[] = [];
  private readonly costs: number[] = [];
  private readonly calls: number[] = [];
  private readonly segments: number[] = [];
  private readonly triangles: number[] = [];
  private readonly pixel = new Uint8Array(4);
  /** 每帧等 GPU 完成再计时，只用于 benchmark；正常运行会拖慢流水线。 */
  sync = false;
  /** benchmark 画进离屏目标时从这里回读，否则读画布。 */
  target: WebGLRenderTarget | null = null;
  private last = 0;
  private begun = 0;
  private logic = 0;
  private readonly gl: WebGL2RenderingContext;
  private readonly timer: { TIME_ELAPSED_EXT: number; GPU_DISJOINT_EXT: number } | null;
  private query: WebGLQuery | null = null;
  private readonly pending: WebGLQuery[] = [];
  /** 仅在面板或 benchmark 开启时做 GPU 计时。 */
  timing = false;

  /** 整段累计（打开面板或进入头显时清零）：帧间隔直方图，每格 0.5 ms，最后一格收 100 ms 以上。 */
  private readonly bins = new Uint32Array(201);
  private total = 0;
  private hitches = 0;

  /** 重新开始累计。 */
  restart() {
    this.bins.fill(0);
    this.total = this.hitches = 0;
  }

  private tally(ms: number) {
    this.bins[Math.min(200, Math.floor(ms * 2))]++;
    this.total += ms;
    if (ms > 2.5 * BUDGET.frameMs) this.hitches++; // 连丢两帧以上，肉眼可见的卡顿
  }

  private get summary() {
    const n = this.bins.reduce((s, v) => s + v, 0);
    let left = n * 0.05, i = 200;
    while (i > 0 && (left -= this.bins[i]) > 0) i--;
    return n ? `累计 ${(this.total / 1000).toFixed(0)}s  ${(1000 * n / this.total).toFixed(1)} FPS  P95 ${((i + 1) / 2).toFixed(1)}  卡顿 ${this.hitches}` : '累计 —';
  }

  constructor(private readonly renderer: WebGLRenderer) {
    this.gl = renderer.getContext() as WebGL2RenderingContext;
    this.timer = this.gl.getExtension('EXT_disjoint_timer_query_webgl2');
    renderer.info.autoReset = false; // 双眼与阴影 pass 需要累加
  }

  private push(list: number[], v: number) {
    list.push(v);
    if (list.length > SIZE) list.shift();
  }

  reset() {
    this.costs.length = this.calls.length = this.segments.length = this.triangles.length = 0;
    this.frames.length = this.logics.length = this.cpus.length = this.gpus.length = 0;
    this.last = 0;
  }

  begin(now: number) {
    if (this.last && now > this.last && now - this.last < 1000) {
      this.push(this.frames, now - this.last);
      this.tally(now - this.last);
    }
    this.last = now;
    this.begun = performance.now();
    this.renderer.info.reset();
    // 一次画双眼时，规范不允许同时做 GPU 计时，绘制会直接报错
    if (this.timing && this.timer && this.pending.length < 4 && !(this.renderer.xr as BothEyes).bothEyes) {
      this.query = this.gl.createQuery();
      this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT, this.query);
    }
  }

  /** 逻辑结束、开始提交绘制。 */
  mark() {
    this.logic = performance.now() - this.begun;
  }

  end() {
    const infoRender = this.renderer.info.render as { calls: number; segments?: number; triangles: number };
    this.push(this.logics, this.logic);
    this.push(this.cpus, performance.now() - this.begun);
    this.push(this.calls, infoRender.calls);
    this.push(this.segments, infoRender.segments ?? infoRender.calls);
    this.push(this.triangles, infoRender.triangles);
    if (this.sync) {
      const { gl } = this;
      if (this.target) this.renderer.readRenderTargetPixels(this.target, 0, 0, 1, 1, this.pixel);
      else gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.pixel);
      this.push(this.costs, performance.now() - this.begun);
    }
    if (!this.timer) return;
    if (this.query) {
      this.gl.endQuery(this.timer.TIME_ELAPSED_EXT);
      this.pending.push(this.query);
      this.query = null;
    }
    const q = this.pending[0];
    if (q && this.gl.getQueryParameter(q, this.gl.QUERY_RESULT_AVAILABLE)) {
      if (!this.gl.getParameter(this.timer.GPU_DISJOINT_EXT)) {
        this.push(this.gpus, this.gl.getQueryParameter(q, this.gl.QUERY_RESULT) / 1e6);
      }
      this.gl.deleteQuery(q);
      this.pending.shift();
    }
  }

  report(): PerfReport {
    const mean = (a: number[]) => (a.length ? a.reduce((s, v) => s + v, 0) / a.length : 0);
    const at = (a: number[], q: number) => [...a].sort((x, y) => x - y)[Math.floor(a.length * q)] ?? 0;
    const p95 = (a: number[]) => at(a, 0.95);
    const { memory } = this.renderer.info;
    const ms = mean(this.frames);
    return {
      fps: ms ? 1000 / ms : 0, ms, p95: p95(this.frames), cost: mean(this.costs), costP50: at(this.costs, 0.5), costP95: p95(this.costs), costP25: at(this.costs, 0.25),
      logic: mean(this.logics), cpu: mean(this.cpus), gpu: this.gpus.length ? mean(this.gpus) : null,
      calls: Math.max(0, ...this.calls), segments: Math.max(0, ...this.segments), triangles: Math.max(0, ...this.triangles), textures: memory.textures,
      slow: this.frames.filter((v) => v >= 50).length,
    };
  }

  /** 面板文本；超出预算的行带“超”字。 */
  text(tail: string) {
    const r = this.report();
    const over = (v: number, max: number) => (v > max ? ' 超' : '');
    return [
      `${r.fps.toFixed(0)} FPS   ${r.ms.toFixed(1)} ms   P95 ${r.p95.toFixed(1)}`,
      this.summary,
      `CPU ${r.cpu.toFixed(2)} ms（逻辑 ${r.logic.toFixed(2)}）${over(r.cpu, BUDGET.cpuMs)}`,
      `GPU ${r.gpu === null ? '—' : `${r.gpu.toFixed(2)} ms${over(r.gpu, BUDGET.gpuMs)}`}`,
      `draw calls ${r.calls}（${r.segments} 段） / ${BUDGET.calls}${over(r.calls, BUDGET.calls)}`,
      `triangles ${(r.triangles / 1000).toFixed(0)}k / ${BUDGET.triangles / 1000}k${over(r.triangles, BUDGET.triangles)}`,
      tail,
    ].join('\n');
  }
}
