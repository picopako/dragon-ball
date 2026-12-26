import { DEBUG, TOUCH } from '../core/config';
import type { Action, Input } from '../core/input';
import { OBJECTIVES, type ObjectiveId } from '../story';
import './style.css';

/** 头显内字幕：说话人、正文、操作提示。 */
export interface Caption {
  who: string;
  line: string;
  more: string;
}

type Hint = readonly [key: string, label: string];

const TIER_OPTIONS = '<option value="auto">自动</option><option value="high">High</option><option value="medium">Medium</option><option value="low">Low</option>';

/** 所有 DOM 界面：开场、目标、按键提示、对话、穿云白闪。 */
export class Hud {
  onStart: () => void = () => undefined;
  /** 支持 WebXR 的设备上点击主按钮「筋斗云！」优先进入全空间会话，不再误锁鼠标。 */
  onEnterXR: (() => void) | null = null;
  /** 关闭暂停面板时调用。 */
  onResume: () => void = () => undefined;
  private readonly el: Record<string, HTMLElement> = {};
  private readonly done = new Set<ObjectiveId>();
  private hintKey = '';
  private toastTimer = 0;
  private readonly spoken = { who: '', line: '', toast: '', bubble: '', prompt: '' };
  showStats = DEBUG || new URLSearchParams(location.search).has('stats');
  statsText = '';

  private readonly root: HTMLElement;
  private xrBtn: HTMLButtonElement | null = null;
  private xrLoadingBtn: HTMLButtonElement | null = null;
  private xrReady = false;
  private assetsReady = false;

  constructor(root: HTMLElement, private readonly input: Input) {
    this.root = root;
    root.innerHTML = `
      <div data-el="mist" class="mist"></div>
      <section data-el="title" class="title">
        <p class="kicker">圣地卡林 · 云海之上</p>
        <h1>天神殿</h1>
        <p class="lede">乘筋斗云沿卡林塔直上云霄，落在神殿广场，推开精神与时间的房子。</p>
        <div class="cta-row">
          <div data-el="xrPrimary" class="xr-primary"></div>
          <button data-el="start" class="start" disabled><span data-el="startLabel">正在召唤筋斗云 0%</span></button>
          <button data-el="desktopStart" class="secondary-start" hidden>桌面窗口预览</button>
        </div>
        <p data-el="note" class="note">${TOUCH ? '支持触屏与头显全空间体验；当前已切换为触屏简化画质。' : '桌面浏览器使用键鼠操作，头显浏览器支持全空间手势 / 手柄 / 注视'}</p>
        <label class="tier">画质 <select data-el="tier">
          ${TIER_OPTIONS}
        </select><span data-el="tierNow"></span></label>
      </section>
      <div data-el="xr" class="xr"></div>
      <aside data-el="goals" class="goals" hidden><h2>旅程</h2><ol>${OBJECTIVES.map(([id, text]) => `<li data-goal="${id}">${text}</li>`).join('')}</ol></aside>
      <div data-el="meter" class="meter" hidden><strong data-el="alt">0</strong><span>米</span><em data-el="place"></em></div>
      <div data-el="reticle" class="reticle" hidden></div>
      <button data-el="prompt" class="prompt" hidden></button>
      <div data-el="bubble" class="bubble" hidden></div>
      <div data-el="talk" class="talk" role="status" aria-live="polite" hidden><b data-el="who"></b><p data-el="line"></p><i data-el="more"></i></div>
      <div data-el="toast" class="toast" role="status"></div>
      <div data-el="keys" class="keys" hidden></div>
      <div data-el="pause" class="pause" role="dialog" aria-modal="true" aria-labelledby="pause-title" hidden><div class="card">
        <h2 id="pause-title">已暂停</h2>
        <label class="tier">画质 <select data-el="pauseTier">${TIER_OPTIONS}</select></label>
        <p data-el="pauseNow"></p>
        <p data-el="pauseNote" class="note" hidden>刷新以应用新画质，会回到开场画面。</p>
        <div class="row"><button data-el="apply" class="apply" hidden>刷新以应用</button><button data-el="resume">继续</button></div>
      </div></div>
      <pre data-el="stats" class="stats" ${this.showStats ? '' : 'hidden'}></pre>`;
    root.querySelectorAll<HTMLElement>('[data-el]').forEach((e) => (this.el[e.dataset.el!] = e));
    // 支持 XR 的设备上点击主按钮「筋斗云！」优先进入全空间，避免误锁鼠标
    this.el.start.addEventListener('click', () => {
      if (this.xrReady && this.onEnterXR) this.onEnterXR();
      else this.onStart();
    });
    this.el.desktopStart.addEventListener('click', () => this.onStart());
    this.el.resume.addEventListener('click', () => this.onResume());
    this.el.pause.addEventListener('click', (e) => { if (e.target === this.el.pause) this.onResume(); }); // 点面板以外也继续
    this.el.prompt.addEventListener('click', () => input.trigger('interact'));
    if (TOUCH) this.addTouchButtons(root);
  }

  private addTouchButtons(root: HTMLElement) {
    const pad = document.createElement('div');
    pad.className = 'pad';
    const add = (label: string, code: string, action?: Action) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.addEventListener('touchstart', (e) => {
        e.preventDefault();
        if (action) this.input.trigger(action);
        else this.input.press(code, true);
      }, { passive: false });
      const up = () => { if (!action) this.input.press(code, false); };
      b.addEventListener('touchend', up);
      b.addEventListener('touchcancel', up);
      pad.append(b);
    };
    add('云', '', 'nimbus');
    add('视角', '', 'view');
    add('加速', 'ShiftLeft');
    add('升', 'Space');
    add('降', 'KeyC');
    add('菜单', '', 'menu');
    pad.hidden = true;
    this.el.pad = pad;
    root.append(pad);
  }

  /** 进入全空间按钮的容器，不随标题一起淡出。 */
  get xrSlot() {
    return this.el.xr;
  }

  /** 启动阶段（19.9 MB 资源加载期）立即呈现可见的全空间入口按钮与说明。 */
  xrDetected() {
    this.xrReady = true;
    this.el.note.textContent = '检测到全空间头显：支持手势、手柄与注视交互，加载完成后点击即可进入全空间';
    if (!this.xrBtn && !this.xrLoadingBtn) {
      const placeholder = document.createElement('button');
      placeholder.type = 'button';
      placeholder.className = 'pico-enter pico-enter-loading';
      placeholder.disabled = true;
      placeholder.textContent = '进入全空间（加载中 0%）';
      this.xrLoadingBtn = placeholder;
      this.el.xrPrimary.append(placeholder);
    }
  }

  /** 把真正的进入全空间按钮放在主操作区（标题页显眼位置），开始 2D 预览后保留在右上浮层。 */
  xrAvailable(button: HTMLButtonElement) {
    this.xrLoadingBtn?.remove();
    this.xrLoadingBtn = null;
    this.xrBtn = button;
    this.xrReady = true;
    this.el.note.textContent = '全空间已就绪：手势（捏合/翻掌）→ 手柄（摇杆/扳机/侧键瞬移）→ 注视停留 1 秒';
    if (!this.el.title.classList.contains('gone')) {
      this.el.xrPrimary.append(button);
      if (this.assetsReady) this.el.desktopStart.hidden = false;
    } else {
      this.el.xr.append(button);
    }
    if (this.assetsReady) button.focus();
  }

  /** 进入全空间后隐藏 2D DOM 界面（参照 starflight），退出后恢复。 */
  setImmersive(active: boolean) {
    this.root.hidden = active;
  }

  /** 显示当前画质；抗锯齿与阴影在启动时确定，因此切换后刷新页面。 */
  tier(mode: string, label: string, onChange: (mode: string) => void) {
    const select = this.el.tier as HTMLSelectElement;
    select.value = mode;
    this.el.tierNow.textContent = mode === 'auto' ? `当前 ${label}` : '';
    select.addEventListener('change', () => onChange(select.value));
    // 游戏中途换画质不立即刷新，等玩家确认
    const inGame = this.el.pauseTier as HTMLSelectElement;
    inGame.value = mode;
    inGame.addEventListener('change', () => { this.el.apply.hidden = this.el.pauseNote.hidden = inGame.value === mode; });
    this.el.apply.addEventListener('click', () => onChange(inGame.value));
  }

  toggleStats() {
    this.showStats = !this.showStats;
    this.el.stats.hidden = !this.showStats;
  }

  /** 头显内一次只显示一条，按重要程度取。 */
  caption(key: string): Caption | null {
    const { who, line, toast, bubble, prompt } = this.spoken;
    if (who) return { who, line, more: `${key}继续` };
    if (toast) return { who: '', line: toast, more: '' };
    if (prompt) return { who: '', line: prompt, more: key };
    return bubble ? { who: '', line: bubble, more: '' } : null;
  }

  progress(ratio: number) {
    const pct = Math.round(ratio * 100);
    this.el.startLabel.textContent = `正在召唤筋斗云 ${pct}%`;
    if (this.xrLoadingBtn) this.xrLoadingBtn.textContent = `进入全空间（加载中 ${pct}%）`;
  }

  ready() {
    this.assetsReady = true;
    (this.el.start as HTMLButtonElement).disabled = false;
    this.el.startLabel.textContent = '筋斗云！';
    if (this.xrReady) this.el.desktopStart.hidden = false;
    if (this.xrBtn) this.xrBtn.focus();
    else this.el.start.focus();
  }

  fail(message: string) {
    this.el.startLabel.textContent = message;
  }

  begin() {
    this.el.title.classList.add('gone');
    this.el.desktopStart.hidden = true;
    if (this.xrBtn) this.el.xr.append(this.xrBtn);
    (this.el.start as HTMLButtonElement).disabled = true;
    for (const k of ['goals', 'meter', 'keys', 'pad']) if (this.el[k]) this.el[k].hidden = false;
  }

  complete(id: ObjectiveId) {
    if (this.done.has(id)) return;
    this.done.add(id);
    this.el.goals.querySelector(`[data-goal="${id}"]`)?.classList.add('done');
    if (this.done.size === OBJECTIVES.length) this.toast('旅程完成。天神殿随时欢迎你回来，继续自由漫游吧。', 7);
  }

  isDone(id: ObjectiveId) {
    return this.done.has(id);
  }

  toggleGoals() {
    this.el.goals.hidden = !this.el.goals.hidden;
  }

  /** 按键提示仅在内容变化时重建 DOM。 */
  hints(list: readonly Hint[]) {
    const key = list.join('|');
    if (key === this.hintKey) return;
    this.hintKey = key;
    this.el.keys.innerHTML = list.map(([k, l]) => `<span><kbd>${k}</kbd>${l}</span>`).join('');
  }

  altitude(y: number | null, place: string) {
    this.el.alt.textContent = y === null ? '∞' : String(Math.max(0, Math.round(y)));
    this.el.place.textContent = place;
  }

  prompt(text: string | null) {
    this.el.prompt.hidden = !text;
    this.spoken.prompt = text ?? '';
    if (text) this.el.prompt.innerHTML = `<kbd>E</kbd>${text}`;
  }

  reticle(on: boolean) {
    this.el.reticle.hidden = !on;
  }

  /** NPC 头顶气泡；x/y 为屏幕像素。 */
  bubble(text: string | null, x = 0, y = 0) {
    this.el.bubble.hidden = !text;
    this.spoken.bubble = text ?? '';
    if (!text) return;
    this.el.bubble.textContent = text;
    this.el.bubble.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -100%)`;
  }

  talk(who: string | null, line = '', more = '') {
    this.el.talk.hidden = !who;
    this.spoken.who = who ?? '';
    this.spoken.line = line;
    if (!who) return;
    this.el.who.textContent = who;
    this.el.line.textContent = line;
    this.el.more.textContent = more;
  }

  toast(text: string, seconds = 3.6) {
    clearTimeout(this.toastTimer);
    this.el.toast.textContent = this.spoken.toast = text;
    this.el.toast.classList.add('on');
    this.toastTimer = window.setTimeout(() => {
      this.el.toast.classList.remove('on');
      this.spoken.toast = '';
    }, seconds * 1000);
  }

  /** 白雾 / 闪白遮罩强度 0..1。 */
  mist(v: number) {
    this.el.mist.style.opacity = v.toFixed(3);
  }

  get paused() {
    return !this.el.pause.hidden;
  }

  /** 暂停面板。status 为当前实际画质的说明。 */
  pause(on: boolean, status = '') {
    this.el.pause.hidden = !on;
    this.el.pauseNow.textContent = status;
    if (on) this.el.resume.focus();
  }

  stats(text: string) {
    this.el.stats.textContent = this.statsText = text;
  }
}
