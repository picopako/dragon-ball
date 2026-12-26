import type { Group, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';

export type XRInputMode = 'hand' | 'controller' | 'gaze' | 'head';

export interface XRState {
  active: boolean;
  available: boolean;
  menu: boolean;
  referenceSpaceType: 'local-floor' | 'local';
  eyeHeight: number;
  /** 优先级：手柄 → 手势 → 注视 / 头瞄（只能选中，不能移动） */
  inputMode: XRInputMode;
  source: 'head' | 'gaze' | 'controller' | 'select';
  handTracked: boolean;
  /** 食指指向的世界射线；at 为最近一次有效的时刻（毫秒）。只在步行时更新。 */
  handAim: { origin: Vector3; direction: Vector3; at: number };
  steer: number;
  thrust: number;
  lift: number;
  grip: boolean;
  pressed: boolean;
  quick: boolean;
  triggerHeld: boolean;
  triggerEdge: boolean;
  squeezeHeld: boolean;
  squeezeEdge: boolean;
  squeezeReleased: boolean;
  pinchHeld: boolean;
  pinchEdge: boolean;
  turn: number;
  pitch: number;
  head: Vector3;
  look: Vector3;
  orientation: Quaternion;
  rayOrigin: Vector3;
  rayDirection: Vector3;
  governor?: { start(hz: number): void; rate(hz: number): void; sample(ms: number, busy?: boolean): void; level: number };
  begin(now: number, frame?: XRFrame): boolean;
  /** 基准相机移动后重新摆放双眼。 */
  settle(): void;
  /** 取走头部相对基准的水平位移，并把基准移到头部正下方。 */
  absorb(): Vector3;
  enter(): void;
  openMenu(): void;
  pulse(strength?: number, ms?: number): void;
  setExternalCursor(visible: boolean, progress?: number, distance?: number): void;
  draw(): void;
}

export interface XROptions {
  title: string;
  icon: string;
  colors: [dark: string, ink: string, light: string];
  sides?: number;
  hint: string;
  controllerHint?: string;
  gazeHint?: string;
  actions: [label: string, run: () => void][];
  choosing?(): boolean;
  page?(): { title?: string; hint?: string; choice?: [string, string]; actions: [label: string, run: () => void][] } | null;
  entryParent?: HTMLElement;
  gloves?: { group: Group };
  quality: { scale: number; foveation: number };
  watch(quality: unknown, apply: { foveation(k: number): void }): XRState['governor'];
  onAvailable?(button: HTMLButtonElement): void;
  /** 选中前三个按钮后是否收起菜单。 */
  dismiss?(): boolean;
  /** 正在步行：食指指向用来瞄准瞬移，不推进也不带动转身。 */
  walking?(): boolean;
  /** 右摇杆平滑转身；默认分段，每次 30°。 */
  smoothTurn?(): boolean;
  enter?(): void;
  leave?(): void;
  release?(): void;
}

export function installXR(renderer: WebGLRenderer, scene: Scene, base: PerspectiveCamera, options: XROptions): XRState;
