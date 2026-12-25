import type { Group, PerspectiveCamera, Quaternion, Scene, Vector3, WebGLRenderer } from 'three';

export interface XRState {
  active: boolean;
  menu: boolean;
  source: 'head' | 'gaze' | 'controller' | 'select';
  steer: number;
  thrust: number;
  lift: number;
  grip: boolean;
  pressed: boolean;
  quick: boolean;
  turn: number;
  pitch: number;
  head: Vector3;
  look: Vector3;
  orientation: Quaternion;
  rayDirection: Vector3;
  governor?: { start(hz: number): void; rate(hz: number): void; sample(ms: number, busy?: boolean): void; level: number };
  begin(now: number, frame?: XRFrame): boolean;
  /** 基准相机移动后重新摆放双眼。 */
  settle(): void;
  /** 取走头部相对基准的水平位移，并把基准移到头部正下方。 */
  absorb(): Vector3;
  draw(): void;
}

export interface XROptions {
  title: string;
  icon: string;
  colors: [dark: string, ink: string, light: string];
  sides?: number;
  hint: string;
  controllerHint?: string;
  actions: [label: string, run: () => void][];
  entryParent?: HTMLElement;
  gloves?: { group: Group };
  quality: { scale: number; foveation: number };
  watch(quality: unknown, apply: { foveation(k: number): void; frameRate(hz: number): void }): XRState['governor'];
  dismiss?(): boolean;
  enter?(): void;
  leave?(): void;
  release?(): void;
}

export function installXR(renderer: WebGLRenderer, scene: Scene, base: PerspectiveCamera, options: XROptions): XRState;
