// 画质分档与动态自适应。默认按实测帧间隔上下调整，机型判断只决定从哪一级起步。
// 分档参数移植自 starflight/quality.js 与 taohuayuan-pico/quality.mjs。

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

/**
 * 自适应的级别，0 最好。先动看不太出来的（注视点渲染、积云、远景），再动阴影与环境光，最后才换简化材质。
 * 每一级的参数是上限，与所选档位取较低者。shrink 只用于网页的像素比；头显的分辨率会话中途不改。
 */
const RUNGS: readonly (Pick<Tier, 'foveation' | 'puffs' | 'reach' | 'ibl' | 'shadow' | 'surface'> & { shrink: number })[] = [
  { foveation: 0, puffs: 1, reach: 1, ibl: true, shadow: 4096, surface: 2, shrink: 1 },
  { foveation: 0.8, puffs: 1, reach: 1, ibl: true, shadow: 4096, surface: 2, shrink: 0.85 },
  { foveation: 1, puffs: 0.6, reach: 0.8, ibl: true, shadow: 4096, surface: 2, shrink: 0.85 },
  { foveation: 1, puffs: 0.6, reach: 0.8, ibl: false, shadow: 1024, surface: 2, shrink: 0.72 },
  { foveation: 1, puffs: 0.3, reach: 0.6, ibl: false, shadow: 1024, surface: 2, shrink: 0.72 },
  { foveation: 1, puffs: 0.3, reach: 0.6, ibl: false, shadow: 0, surface: 0, shrink: 0.61 },
];
const WORST = RUNGS.length - 1;

/** 头显每眼分辨率可选的系数。只在两次进入全空间之间换，手动选档时不超过该档的值。 */
const SCALES = [0.72, 0.8, 0.85, 1] as const;

/** 机型提示对应的起步级别。头显都从中间起步：先保证流畅，跑得动再往上加。 */
const START = { high: 2, medium: 3, low: WORST } as const;

const KEY = 'dragon-ball.quality';
/** 自动模式下，上次头显会话稳定下来的级别与下次该用的分辨率。 */
const LEARNED = 'dragon-ball.adaptive';
const NAMES: readonly TierName[] = ['high', 'medium', 'low'];

/** 按机型猜一个起步档位，只作提示，之后以实测帧率为准。认不出的头显按中档起步。 */
export function hintTier(userAgent: string, mobile: boolean, gpu: string): TierName {
  if (!mobile) return 'high';
  // PICO OS 6 的浏览器标识写作「PICO 6 OS6.0.0 like Quest」，不含设备名
  if (/PICO\s*(Space|6\b)/i.test(userAgent)) return 'high';
  if (/PICO\s*(4(?!\s*Ultra)|Neo|G3)|Quest\s*(2|Pro)/i.test(userAgent)) return 'low';
  if (/PICO|Quest|\bVR\b|XR|X11; Linux/i.test(userAgent)) return 'medium';
  const adreno = +(/Adreno\D*(\d{3})/i.exec(gpu)?.[1] ?? 0);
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
  /** 允许达到的最高档：自动时为 High，手动时为所选档位。 */
  readonly tier: TierName;
  /** 会随自适应变化的当前参数。 */
  readonly now: Tier;
  readonly mode: TierName | 'auto';
  /** 当前级别，0 为该档全部效果。 */
  level = 0;
  /** 不降级时的参数。 */
  readonly best: Tier;

  constructor(mobile: boolean) {
    const asked = new URLSearchParams(location.search).get('quality');
    let saved: string | null = null;
    try { saved = localStorage.getItem(KEY); } catch { /* 隐私模式 */ }
    this.mode = [asked, saved].find((v): v is TierName | 'auto' => v === 'auto' || (!!v && v in TIERS)) ?? 'auto';
    const auto = this.mode === 'auto';
    this.tier = this.mode === 'auto' ? 'high' : this.mode;
    this.best = { ...TIERS[this.tier] };
    let start = 0;
    if (auto && mobile) {
      const hint = hintTier(navigator.userAgent, mobile, probeGpu()), learned = this.learned();
      start = learned?.level ?? START[hint];
      this.best.scale = learned?.scale ?? TIERS[hint].scale;
      this.best.anisotropy = TIERS[hint].anisotropy;
      this.best.msaa = this.best.scale > SCALES[0]; // 抗锯齿在建立画布时就定死，只有最低分辨率才关
    }
    // 头显由 XR 会话直接画进系统缓冲（保留原生 MSAA 与注视点渲染），不走离屏后处理
    if (mobile) this.best.post = false;
    // 性能归因用：?tweak=post:0,surface:1 单独改动某几项参数
    for (const pair of new URLSearchParams(location.search).get('tweak')?.split(',') ?? []) {
      const [key, value] = pair.split(':') as [keyof Tier, string];
      if (key in this.best) Object.assign(this.best, { [key]: typeof this.best[key] === 'boolean' ? value === '1' : Number(value) });
    }
    this.now = { ...this.best };
    this.apply(start);
  }

  get worst() {
    return WORST;
  }

  private at(level: number) {
    const { best } = this, r = RUNGS[level];
    return {
      foveation: Math.max(best.foveation, r.foveation), puffs: Math.min(best.puffs, r.puffs), reach: Math.min(best.reach, r.reach),
      ibl: best.ibl && r.ibl, shadow: Math.min(best.shadow, r.shadow), surface: Math.min(best.surface, r.surface) as Tier['surface'],
      dpr: level ? Math.max(0.6, Math.min(devicePixelRatio, best.dpr) * r.shrink) : best.dpr,
    };
  }

  /** 换到该级是否要重编译着色器（会停顿一下，需要白闪遮住）。 */
  heavy(level: number) {
    const to = this.at(level), { now } = this;
    return to.ibl !== now.ibl || to.shadow !== now.shadow || to.surface !== now.surface;
  }

  /** 换到该级，返回真正变差的项目。 */
  apply(level: number, immersive = false) {
    const was = { ...this.now }, to = this.at(level);
    Object.assign(this.now, to);
    this.level = level;
    return [
      was.ibl && !to.ibl && '关闭环境光', to.shadow < was.shadow && (to.shadow ? '缩小阴影' : '关闭阴影'), to.surface < was.surface && '换用简化材质',
      to.puffs < was.puffs && '减少积云', to.reach < was.reach && '缩短远景', immersive ? to.foveation > was.foveation && '降低边缘清晰度' : to.dpr < was.dpr && '降低清晰度',
    ].filter((x): x is string => !!x);
  }

  /** 保存选择；MSAA 等需重建上下文，由调用方刷新页面。重新选择时清掉头显学到的档位。 */
  static save(mode: string) {
    try { localStorage.setItem(KEY, mode); localStorage.removeItem(LEARNED); } catch { /* 隐私模式 */ }
  }

  /** 所选档以下的档位，从高到低。 */
  private get below(): TierName[] {
    return NAMES.slice(NAMES.indexOf(this.tier) + 1);
  }

  /**
   * 当前画面实际达到的档位：每一项参数都不高于某一档，才算到了那一档。
   * 头显里分辨率与 MSAA 在会话建立时固定，所以会话中途降档后通常仍是原档加「已降」说明。
   */
  actual(immersive = false): TierName {
    const { now } = this;
    const sharp = (t: Tier) => (immersive ? t.scale : Math.min(devicePixelRatio, t.dpr) * t.web);
    const met = (t: Tier) => now.puffs <= t.puffs && now.reach <= t.reach && now.shadow <= t.shadow && +now.ibl <= +t.ibl
      && now.surface <= t.surface && +now.msaa <= +t.msaa && (immersive || +now.post <= +t.post) && sharp(now) <= sharp(t);
    return this.below.filter((name) => met(TIERS[name])).at(-1) ?? this.tier;
  }

  /** 如「High」；降档后逐项列出真实变化，如「High（已降：环境光关、阴影关…）」。 */
  describe(immersive = false) {
    const { now, best: from } = this, label = TIERS[this.actual(immersive)].label;
    const cut = [
      !now.ibl && from.ibl && '环境光关',
      now.shadow < from.shadow && (now.shadow ? `阴影 ${now.shadow}` : '阴影关'),
      now.surface < from.surface && '简化材质',
      now.puffs < from.puffs && `积云 ${Math.round(now.puffs * 100)}%`,
      now.reach < from.reach && `远景 ${Math.round(now.reach * 100)}%`,
      immersive && now.foveation > from.foveation && '边缘清晰度降低',
      immersive ? now.scale < from.scale && `分辨率 ${now.scale}` : now.dpr < from.dpr && `像素比上限 ${now.dpr.toFixed(2)}`,
    ].filter(Boolean);
    return cut.length ? `${label}（已降：${cut.join('、')}）` : label;
  }

  private learned() {
    try {
      const { level, scale } = JSON.parse(localStorage.getItem(LEARNED) ?? '') as { level: number; scale: number };
      return Number.isInteger(level) && level in RUNGS && SCALES.includes(scale as never) ? { level, scale } : null;
    } catch { return null; }
  }

  /**
   * 头显会话离开时调用：按最后稳定的级别定下次的分辨率，自动模式下存起来。会话中途不改分辨率。
   * @param roomy 全部效果都开着，且已经连续流畅了一段时间
   */
  settle(roomy: boolean) {
    const at = SCALES.filter((x) => x <= this.now.scale).length - 1, top = this.mode === 'auto' ? SCALES[SCALES.length - 1] : TIERS[this.tier].scale;
    const next = this.level === WORST ? 0 : this.level >= 3 ? at - 1 : roomy && !this.level ? at + 1 : at;
    this.now.scale = Math.min(top, SCALES[Math.max(0, Math.min(SCALES.length - 1, next))]);
    if (this.mode !== 'auto') return;
    try { localStorage.setItem(LEARNED, JSON.stringify({ level: this.level, scale: this.now.scale })); } catch { /* 隐私模式 */ }
  }
}

/** 每个统计窗口的帧数，90 Hz 下约半秒。 */
const WINDOW = 45;
/** 升级前要连续流畅的窗口数（约 8 秒），试升失败就翻倍，最多约 4 分钟。 */
const PATIENCE = 16, STUBBORN = 512;
/** 升级后这么多个窗口（约 10 秒）内又掉帧，算试升失败。 */
const TRIAL = 20;

/**
 * 按真实帧间隔上下调整级别，流畅优先：掉帧时一两个窗口内就降，流畅很久才试着升一级。
 * 垂直同步下看不出还剩多少余量，只能试；某一级试升失败后等待时间翻倍，画质不会来回跳。
 */
export class Governor {
  private period = BUDGET.frameMs;
  private count = 0;
  private late = 0;
  private strikes = 0;
  private settle = 90;
  /** 连续流畅的窗口数。 */
  private calm = 0;
  /** 最近一次升级后经过的窗口数；没有在试升时为无穷大。 */
  private trial = Infinity;
  private readonly wait: number[];

  /**
   * @param move 执行换级
   * @param covered 画面是否正被白幕遮住；升到要重编译着色器的级别时优先等这种时机
   */
  constructor(private readonly quality: Quality, private readonly move: (level: number) => void, private readonly covered: () => boolean = () => false) {
    this.wait = Array(quality.worst + 1).fill(PATIENCE);
  }

  get level() {
    return this.quality.level;
  }

  /** 全部效果都开着且连续流畅约 30 秒，可以考虑提高分辨率。 */
  get roomy() {
    return !this.level && this.calm >= 60;
  }

  start(hz: number) {
    this.period = 1000 / (hz || BUDGET.hz);
    this.count = this.late = this.strikes = this.calm = 0;
    this.trial = Infinity;
    this.settle = 90;
  }

  /** 头显刷新率确定后更新判断标准。 */
  rate(hz: number) {
    if (hz) this.period = 1000 / hz;
  }

  /** @param busy 加载、传送等瞬时停顿，不代表稳定负载 */
  sample(ms: number, busy = false) {
    if (this.ready && this.covered()) this.raise();
    if (busy || !(ms > 0) || ms > 250) {
      this.settle = 45;
      this.count = this.late = 0;
      return;
    }
    if (this.settle > 0) { this.settle--; return; }
    this.count++;
    if (ms > this.period * 1.4) this.late++;
    if (this.count < WINDOW) return;
    const share = this.late / this.count;
    this.count = this.late = 0;
    this.trial++;
    if (share > 0.2) {
      this.calm = 0;
      this.strikes += share > 0.6 ? 2 : 1;
      if (this.strikes >= 2) this.lower();
      return;
    }
    this.strikes = 0;
    this.calm = share > 0.05 ? 0 : this.calm + 1;
    // 要重编译的级别先等传送之类的白幕，等满三倍时间还没有就自己借一次短白闪
    if (this.ready && (!this.quality.heavy(this.level - 1) || this.calm >= this.wait[this.level - 1] * 3)) this.raise();
  }

  private get ready() {
    return this.level > 0 && this.calm >= this.wait[this.level - 1];
  }

  private lower() {
    this.strikes = 0;
    if (this.level >= this.quality.worst) return;
    if (this.trial <= TRIAL) this.wait[this.level] = Math.min(STUBBORN, this.wait[this.level] * 2);
    this.trial = Infinity;
    this.settle = 45;
    this.move(this.level + 1);
  }

  private raise() {
    this.calm = this.trial = 0;
    this.settle = 45;
    this.move(this.level - 1);
  }
}
