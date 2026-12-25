import { Vector3 } from 'three';

/** 世界布局（米，Y 朝上）。圣地地面为 0，卡林塔观景台约 300，云海约 405，天神殿 600。 */
export const LOOKOUT_Y = 600;
export const CLOUD_Y = 405;
export const CLOUD_HALF = 24;
export const DECK_Y = 300;
/** 精神与时间的房子内部是独立空间，放在远处，与外界互不可见。 */
export const VOID_ORIGIN = new Vector3(8000, 0, 0);

export const SUN_DIR = new Vector3(0.52, 0.72, 0.46).normalize();

const params = new URLSearchParams(location.search);
export const DEBUG = params.has('debug');
export const TOUCH = matchMedia('(pointer: coarse)').matches;
/** 移动端或头显浏览器（判断方式同 starflight）。 */
export const MOBILE = /PICO|Android|Mobile|Quest/i.test(navigator.userAgent) || TOUCH || !!(navigator.xr && /Linux/.test(navigator.userAgent));
export const REDUCED_MOTION = matchMedia('(prefers-reduced-motion: reduce)').matches;
