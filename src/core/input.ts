import { DEBUG, TOUCH } from './config';

export type Action = 'interact' | 'nimbus' | 'view' | 'skip' | 'help';
const ACTIONS: Record<string, Action> = {
  KeyE: 'interact', KeyF: 'nimbus', KeyV: 'view', Enter: 'skip', KeyH: 'help',
};

/** 键鼠（PointerLock，失败时退化为拖拽）与触屏输入的统一入口。 */
export class Input {
  /** 本帧视角增量（弧度），由游戏读取后清零。 */
  lookX = 0;
  lookY = 0;
  private readonly keys = new Set<string>();
  private readonly actions = new Set<Action>();
  private readonly stick = { x: 0, y: 0 };
  private dragging = false;
  private enabled = false;

  constructor(private readonly canvas: HTMLCanvasElement) {
    addEventListener('keydown', (e) => {
      if (!this.enabled || e.metaKey || e.altKey) return;
      if (['Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.code)) e.preventDefault();
      this.keys.add(e.code);
      const action = ACTIONS[e.code];
      if (action && !e.repeat) this.actions.add(action);
    });
    addEventListener('keyup', (e) => this.keys.delete(e.code));
    addEventListener('blur', () => this.reset());
    document.addEventListener('pointerlockchange', () => { if (!this.locked) this.reset(); });
    canvas.addEventListener('mousedown', () => {
      if (!this.enabled) return;
      this.dragging = true;
      this.lock();
    });
    addEventListener('mouseup', () => (this.dragging = false));
    addEventListener('mousemove', (e) => {
      if (!this.enabled || !(this.locked || this.dragging)) return;
      // 个别浏览器在锁定瞬间会上报巨大的位移，直接丢弃
      if (Math.abs(e.movementX) > 300 || Math.abs(e.movementY) > 300) return;
      this.lookX -= e.movementX * 0.0021;
      this.lookY -= e.movementY * 0.0021;
    });
    if (TOUCH) this.bindTouch();
  }

  get locked() {
    return document.pointerLockElement === this.canvas;
  }

  enable() {
    this.enabled = true;
    this.canvas.focus();
    this.lock();
  }

  private lock() {
    if (TOUCH || DEBUG || this.locked) return;
    // 部分环境（iframe、刚按过 Esc）会拒绝锁定，此时仍可按住拖拽转动视角
    Promise.resolve(this.canvas.requestPointerLock()).catch(() => undefined);
  }

  private reset() {
    this.keys.clear();
    this.dragging = false;
    this.stick.x = this.stick.y = 0;
  }

  held(...codes: string[]) {
    return codes.some((c) => this.keys.has(c));
  }

  /** 供触屏按钮与自动化测试使用。 */
  press(code: string, down: boolean) {
    if (down) this.keys.add(code);
    else this.keys.delete(code);
  }

  trigger(action: Action) {
    this.actions.add(action);
  }

  /** 读取并消费一次性动作。 */
  take(action: Action) {
    return this.actions.delete(action);
  }

  endFrame() {
    this.actions.clear();
    this.lookX = this.lookY = 0;
  }

  /** x：右为正；y：前为正。 */
  get move() {
    const x = +this.held('KeyD', 'ArrowRight') - +this.held('KeyA', 'ArrowLeft') + this.stick.x;
    const y = +this.held('KeyW', 'ArrowUp') - +this.held('KeyS', 'ArrowDown') + this.stick.y;
    const n = Math.max(1, Math.hypot(x, y));
    return { x: x / n, y: y / n };
  }

  get lift() {
    return +this.held('Space') - +this.held('KeyC', 'ControlLeft');
  }

  get boost() {
    return this.held('ShiftLeft', 'ShiftRight');
  }

  /** 左半屏虚拟摇杆，右半屏滑动转视角。 */
  private bindTouch() {
    const owners = new Map<number, { side: 'move' | 'look'; x: number; y: number }>();
    this.canvas.addEventListener('touchstart', (e) => {
      for (const t of e.changedTouches) {
        owners.set(t.identifier, { side: t.clientX < innerWidth * 0.4 ? 'move' : 'look', x: t.clientX, y: t.clientY });
      }
    }, { passive: true });
    this.canvas.addEventListener('touchmove', (e) => {
      e.preventDefault();
      if (!this.enabled) return;
      for (const t of e.changedTouches) {
        const o = owners.get(t.identifier);
        if (!o) continue;
        if (o.side === 'move') {
          this.stick.x = Math.max(-1, Math.min(1, (t.clientX - o.x) / 55));
          this.stick.y = Math.max(-1, Math.min(1, (o.y - t.clientY) / 55));
        } else {
          this.lookX -= (t.clientX - o.x) * 0.005;
          this.lookY -= (t.clientY - o.y) * 0.005;
          o.x = t.clientX;
          o.y = t.clientY;
        }
      }
    }, { passive: false });
    const end = (e: TouchEvent) => {
      for (const t of e.changedTouches) {
        if (owners.get(t.identifier)?.side === 'move') this.stick.x = this.stick.y = 0;
        owners.delete(t.identifier);
      }
    };
    this.canvas.addEventListener('touchend', end);
    this.canvas.addEventListener('touchcancel', end);
  }
}
