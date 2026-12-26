import type { Group, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';

export type XRInputMode = 'hand' | 'controller' | 'gaze' | 'head';

export interface XRState {
  active: boolean;
  available: boolean;
  menu: boolean;
  referenceSpaceType: 'local-floor' | 'local';
  eyeHeight: number;
  /** 显式降级层级：手势 → 手柄 → 注视 → 头瞄 */
  inputMode: XRInputMode;
  source: 'head' | 'gaze' | 'controller' | 'select';
  handTracked: boolean;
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
  watch(quality: unknown, apply: { foveation(k: number): void; frameRate(hz: number): void }): XRState['governor'];
  onAvailable?(button: HTMLButtonElement): void;
  dismiss?(): boolean;
  enter?(): void;
  leave?(): void;
  release?(): void;
}

export function installXR(renderer: WebGLRenderer, scene: Scene, base: PerspectiveCamera, options: XROptions): XRState;
