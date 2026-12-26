import { BufferAttribute, BufferGeometry, DoubleSide, DynamicDrawUsage, Mesh, ShaderMaterial, Vector3 } from 'three';

const POINTS = 72;
/** 相邻两点的间距（米）；总长约 100 m，绕塔时正好拖出大半圈。 */
const STEP = 1.4;

/** 筋斗云身后的金色光带（概念图 02）：朝向镜头的条带，越远越细越淡，一次绘制。 */
export class Trail {
  readonly mesh: Mesh<BufferGeometry, ShaderMaterial>;
  private readonly points = Array.from({ length: POINTS }, () => new Vector3());
  private readonly center = new Float32Array(POINTS * 6);
  private readonly along = new Float32Array(POINTS * 6);
  private count = 0;

  constructor() {
    const g = new BufferGeometry(), index: number[] = [];
    const look = new Float32Array(POINTS * 4);
    for (let i = 0; i < POINTS; i++) {
      look.set([i / (POINTS - 1), -1, i / (POINTS - 1), 1], i * 4);
      if (i) index.push(i * 2 - 2, i * 2 - 1, i * 2, i * 2 - 1, i * 2 + 1, i * 2);
    }
    g.setAttribute('position', new BufferAttribute(this.center, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('aAlong', new BufferAttribute(this.along, 3).setUsage(DynamicDrawUsage));
    g.setAttribute('aLook', new BufferAttribute(look, 2));
    g.setIndex(index);
    this.mesh = new Mesh(g, new ShaderMaterial({
      transparent: true, depthWrite: false, side: DoubleSide,
      vertexShader: /* glsl */ `
        attribute vec3 aAlong;
        attribute vec2 aLook;
        varying vec2 vLook;
        varying float vFade;
        void main() {
          vLook = aLook;
          vec4 p = viewMatrix * vec4(position, 1.0);
          vec3 t = (viewMatrix * vec4(aAlong, 0.0)).xyz;
          vec3 s = cross(t, -p.xyz);
          p.xyz += s / max(length(s), 1e-4) * aLook.y * mix(0.75, 0.12, aLook.x);
          vFade = smoothstep(3.0, 9.0, -p.z); // 骑在云上回头看时不糊住镜头
          gl_Position = projectionMatrix * p;
        }`,
      fragmentShader: /* glsl */ `
        varying vec2 vLook;
        varying float vFade;
        void main() {
          float e = 1.0 - abs(vLook.y);
          float a = (smoothstep(0.0, 0.9, e) * 0.55 + smoothstep(0.6, 1.0, e) * 0.6) * pow(1.0 - vLook.x, 1.2) * smoothstep(0.0, 0.03, vLook.x) * vFade;
          gl_FragColor = vec4(mix(vec3(1.25, 0.72, 0.16), vec3(2.2, 1.75, 0.8), smoothstep(0.55, 1.0, e)), min(a, 1.0)); // 白云背景上加法混合看不见，用普通混合
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    }));
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 210;
    this.mesh.visible = false;
  }

  /** 每帧传入云尾位置；瞬移（跳转、重新召唤）时清空。 */
  update(tail: Vector3) {
    const { points } = this;
    if (!this.count || points[0].distanceTo(tail) > 40) {
      for (const p of points) p.copy(tail);
      this.count = 2;
    }
    if (points[1].distanceTo(tail) > STEP) {
      points.unshift(points.pop()!);
      this.count = Math.min(this.count + 1, POINTS);
      for (let i = this.count; i < POINTS; i++) points[i].copy(points[this.count - 1]);
    }
    points[0].copy(tail);
    for (let i = 0; i < POINTS; i++) {
      const p = points[i], a = points[Math.max(i - 1, 0)], b = points[Math.min(i + 1, POINTS - 1)];
      for (let k = 0; k < 2; k++) {
        const o = i * 6 + k * 3;
        this.center[o] = p.x; this.center[o + 1] = p.y; this.center[o + 2] = p.z;
        this.along[o] = a.x - b.x; this.along[o + 1] = a.y - b.y; this.along[o + 2] = a.z - b.z;
      }
    }
    const { position, aAlong } = this.mesh.geometry.attributes;
    position.needsUpdate = aAlong.needsUpdate = true;
    this.mesh.visible = this.count > 4;
  }
}
