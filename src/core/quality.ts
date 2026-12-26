// 画质分档与自动降档。移植自 starflight/quality.js 与 taohuayuan-pico/quality.mjs，
// 机型判断与“只降不升”的策略保持一致；档名按本项目需求改为 High / Medium / Low。

export type TierName = 'high' | 'medium' | 'low';

export interface Tier {
  label: string;
  /** 头显每眼分辨率，相对系统推荐值。瓶颈在像素填充（像素减半约省三成），所以这是最有效的一根杠杆。 */
  scale: number;
  /** 固定注视点渲染强度 0..1。 */
  foveation: number;
  msaa: boolean;
  /** 网页模式的像素比上限。 */
  dpr: number;
  /** 网页模式的分辨率系数，乘在像素比上；头显用 scale，两者互不影响。 */
  web: number;
  /** 阴影贴图边长；0 表示不开阴影。 */
  shadow: number;
  /** 天光环境贴图（所有材质的环境补光）与塔下云海。 */
  ibl: boolean;
  /** 材质：2 = PBR（反照率 + 法线 + 粗糙度），1 = Lambert（反照率 + 法线），0 = 顶点色；金属始终是 PBR。
   * High 用 1：双眼下比 2 省约 1.5~3 ms，画面几乎无差别；2 只留给 ?tweak=surface:2 对比。 */
  surface: 0 | 1 | 2;
  /** 单 pass 后处理（泛光、墨线、色调映射、暗角）。 */
  post: boolean;
  /** 后处理的三个成本项：离屏目标的多重采样数（双眼约 4.8 ms，故为 0，由合成 pass 内的 FXAA 代替）、泛光（mipmap 生成 + 采样）、墨线（深度解析 + 采样）。 */
  samples: number;
  bloom: boolean;
  ink: boolean;
  anisotropy: number;
  /** 积云面片数量，相对 High 档的比例。 */
  puffs: number;
  /** LOD 切换距离与剔除距离的倍率。 */
  reach: number;
}

export const TIERS: Record<TierName, Tier> = {
  low: { label: 'Low', scale: 0.72, foveation: 0.8, msaa: false, dpr: 1, web: 1, shadow: 0, ibl: false, surface: 0, post: false, samples: 0, bloom: false, ink: false, anisotropy: 2, puffs: 0.3, reach: 0.6 },
  medium: { label: 'Medium', scale: 0.8, foveation: 0.6, msaa: true, dpr: 1.25, web: 1, shadow: 1024, ibl: false, surface: 1, post: false, samples: 0, bloom: false, ink: false, anisotropy: 4, puffs: 0.6, reach: 0.8 },
  high: { label: 'High', scale: 0.85, foveation: 0.5, msaa: true, dpr: 1.5, web: 0.9, shadow: 2048, ibl: true, surface: 1, post: true, samples: 0, bloom: true, ink: true, anisotropy: 8, puffs: 0.8, reach: 1 },
};

/**
 * 双眼合计的帧预算；统计面板与 benchmark 都以此判定是否达标。
 * 后三项按实测峰值留约一成余量：基准最高 99 次 / 727k 面 / 104 MB，第三人称的小悟空另加约 26 次 / 152k 面。
 */
export const BUDGET = {
  hz: 90, frameMs: 1000 / 90, logicMs: 1.5, cpuMs: 4, gpuMs: 8, calls: 140, triangles: 900_000, textureMB: 112,
} as const;

const KEY = 'dragon-ball.quality';

export function detectTier(userAgent: string, mobile: boolean, gpu: string): TierName {
  if (!mobile) return 'high';
  if (/PICO\s*Space\s*Pro/i.test(userAgent)) return 'high';
  if (/PICO\s*4\s*Ultra|Quest\s*3/i.test(userAgent)) return 'medium';
  if (/PICO\s*(4|Neo|G3)|Quest\s*(2|Pro)/i.test(userAgent)) return 'low';
  // 未登记的头显按 GPU 代际归档，认不出的一律从最低档起步
  const adreno = +(/Adreno\D*(\d{3})/i.exec(gpu)?.[1] ?? 0);
  const headset = /PICO|Quest|\bVR\b|XR|X11; Linux/i.test(userAgent);
  if (adreno >= 800) return headset ? 'high' : 'medium';
  return adreno >= 700 ? 'medium' : 'low';
}

/** MSAA 在主上下文创建时就固定了，因此用一次性上下文查询 GPU。 */
function probeGpu() {
  try {
    const gl = document.createElement('canvas').getContext('webgl2')!;
    const info = gl.getExtension('WEBGL_debug_renderer_info');
    const name = gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER);
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return String(name);
  } catch {
    return '';
  }
}

export class Quality {
  readonly tier: TierName;
  /** 会随降档变化的当前参数。 */
  readonly now: Tier;
  readonly mode: TierName | 'auto';

  constructor(mobile: boolean) {
    const asked = new URLSearchParams(location.search).get('quality');
    let saved: string | null = null;
    try { saved = localStorage.getItem(KEY); } catch { /* 隐私模式 */ }
    this.mode = [asked, saved].find((v): v is TierName | 'auto' => v === 'auto' || (!!v && v in TIERS)) ?? 'auto';
    this.tier = this.mode === 'auto' ? detectTier(navigator.userAgent, mobile, mobile ? probeGpu() : '') : this.mode;
    this.now = { ...TIERS[this.tier] };
    // 头显由 XR 会话直接画进系统缓冲（保留原生 MSAA 与注视点渲染），不走离屏后处理
    if (mobile) this.now.post = false;
    // 性能归因用：?tweak=post:0,surface:1 单独改动某几项参数
    for (const pair of new URLSearchParams(location.search).get('tweak')?.split(',') ?? []) {
      const [key, value] = pair.split(':') as [keyof Tier, string];
      if (key in this.now) Object.assign(this.now, { [key]: typeof this.now[key] === 'boolean' ? value === '1' : Number(value) });
    }
  }

  /** 保存选择；MSAA 等需重建上下文，由调用方刷新页面。 */
  static save(mode: string) {
    try { localStorage.setItem(KEY, mode); } catch { /* 隐私模式 */ }
  }

  /**
   * 自动降档后的画面大致相当于哪一档：清晰度、积云与远景距离都不高于某一档时才算到了那一档。
   * 阴影、材质与抗锯齿在启动时固定，不随降档改变。头显不降分辨率，只比较内容。
   */
  actual(immersive = false): TierName {
    const { now } = this, sharp = (t: Tier) => Math.min(devicePixelRatio, t.dpr) * t.web;
    const names: TierName[] = ['high', 'medium', 'low'];
    let found = this.tier;
    for (const name of names.slice(names.indexOf(this.tier) + 1)) {
      const t = TIERS[name];
      if (now.puffs <= t.puffs && now.reach <= t.reach && (immersive || sharp(now) <= sharp(t))) found = name;
    }
    return found;
  }

  /** 如「High」，降档后为「High → Medium」。 */
  describe(immersive = false) {
    const after = this.actual(immersive);
    return after === this.tier ? this.now.label : `${this.now.label} → ${TIERS[after].label}`;
  }

  /** 减少画面内容（积云、远处植被），不影响清晰度。 */
  thin() {
    this.now.puffs = this.now.puffs * 0.6;
    this.now.reach *= 0.7;
  }
}

/**
 * 观察真实帧间隔，连续两个窗口都有超过两成的迟到帧才执行下一步。
 * 只降不升，避免画质来回跳动。
 */
export class Governor {
  level = 0;
  private period = BUDGET.frameMs;
  private count = 0;
  private late = 0;
  private strikes = 0;
  private settle = 180;

  /** @param onStep 每次降档之后调用 */
  constructor(private readonly steps: readonly (() => void)[], private readonly onStep: () => void = () => undefined) {}

  start(hz: number) {
    this.period = 1000 / (hz || BUDGET.hz);
    this.count = this.late = this.strikes = 0;
    this.settle = 180;
  }

  rate(hz: number) {
    if (hz) this.period = 1000 / hz;
  }

  /** @param busy 加载、传送等瞬时停顿，不代表稳定负载 */
  sample(ms: number, busy = false) {
    if (this.level >= this.steps.length) return;
    if (busy || !(ms > 0) || ms > 250) {
      this.settle = 90;
      this.count = this.late = 0;
      return;
    }
    if (this.settle > 0) { this.settle--; return; }
    this.count++;
    if (ms > this.period * 1.4) this.late++;
    if (this.count < 120) return;
    this.strikes = this.late > this.count * 0.2 ? this.strikes + 1 : 0;
    this.count = this.late = 0;
    if (this.strikes < 2) return;
    this.steps[this.level++]();
    this.onStep();
    this.strikes = 0;
    this.settle = 120;
  }
}
