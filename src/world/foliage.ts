/** 圣地里每棵树、每丛草的色调：同一片林子相近，相邻两棵也略有深浅。只由位置决定，真树与贴片取到同一个值。 */
export const TREE_TINT = /* glsl */ `
vec3 treeTint(vec2 p) {
  float patchy = sin(p.x * 0.021 + 1.7) * sin(p.y * 0.026 + 0.4);
  float own = fract(sin(dot(floor(p * 4.0), vec2(12.9898, 78.233))) * 43758.5453) - 0.5;
  return mix(vec3(0.62, 0.84, 0.82), vec3(1.46, 1.20, 0.66), clamp(0.5 + 0.34 * patchy + 0.62 * own, 0.0, 1.0));
}`;

/** 云海之下才是圣地；天神殿的棕榈与草坪不受影响。 */
export const GROUND_TOP = 300;

/**
 * 圣地地面。远处淡出 6 m 一格的草地贴图，免得俯瞰时连成格子，换成大尺度的明暗；
 * 小径在这里按位置着色，顶点间距十几米画不出 3 m 宽的路。中线与 tools/blender/sanctuary.py 的 trail() 一致（那边 y = -z）。
 */
export const TRAIL = /* glsl */ `
float trail(vec3 p, float rough) {
  float s = abs(p.z);
  float middle = 3.0 * sin(s / 14.0) + sign(p.z) * 30.0 * smoothstep(70.0, 260.0, s) * sin(s / 60.0);
  float bend = 0.21 * cos(s / 14.0);
  float away = abs(p.x - middle) / sqrt(1.0 + bend * bend);
  return (1.0 - smoothstep(0.9, 1.9, away + (rough - 0.5) * 1.6)) * (1.0 - smoothstep(330.0, 420.0, s)) * step(12.0, s) * step(p.y, ${GROUND_TOP}.0);
}`;
