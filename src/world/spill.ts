import { AdditiveBlending, BufferGeometry, DoubleSide, Float32BufferAttribute, Mesh, ShaderMaterial } from 'three';
import type { Anchor } from './assets';

/**
 * 光门溢出的光：地面光斑、门洞辉光与几道斜射光束合成一个网格，一次绘制。
 * 用加法混合的渐变面片代替点光源，不会让全场材质多算一盏灯。
 */
export function lightSpill({ position, heading }: Anchor) {
  const at: number[] = [], uv: number[] = [], kind: number[] = [];
  const quad = (type: number, a: number[], b: number[], c: number[], d: number[]) => {
    const p = [a, b, c, a, c, d], t = [[0, 0], [1, 0], [1, 1], [0, 0], [1, 1], [0, 1]];
    p.forEach((v, i) => { at.push(...v); uv.push(...t[i]); kind.push(type); });
  };
  // 局部坐标：门在 z = -0.45，+z 朝屋内，y = 0 为地面
  quad(0, [-1.7, 0.05, -0.4], [1.7, 0.05, -0.4], [4.4, 0.05, 6.4], [-4.4, 0.05, 6.4]);
  quad(1, [-4, -0.6, -0.2], [4, -0.6, -0.2], [4, 6, -0.2], [-4, 6, -0.2]);
  for (const x of [-1.05, -0.45, 0.2, 0.85]) {
    quad(2, [x, 3.6 - Math.abs(x) * 0.7, -0.3], [x, 0.1, -0.3], [x * 2.6, 0.1, 5.2], [x * 2.6, 2.6, 5.2]);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(at, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.setAttribute('kind', new Float32BufferAttribute(kind, 1));
  const mesh = new Mesh(g, new ShaderMaterial({
    transparent: true, depthWrite: false, side: DoubleSide, blending: AdditiveBlending,
    vertexShader: /* glsl */ `
      attribute float kind;
      varying vec2 vUv;
      varying float vKind;
      void main() { vUv = uv; vKind = kind; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
    fragmentShader: /* glsl */ `
      varying vec2 vUv;
      varying float vKind;
      void main() {
        // 多重采样会在三角形边缘外插，先截断，否则 pow 的负底数得到 NaN 并被泛光扩散
        vec2 uv = clamp(vUv, 0.0, 1.0);
        float x = abs(uv.x - 0.5) * 2.0, a;
        if (vKind < 0.5) a = pow(1.0 - uv.y, 1.7) * (1.0 - smoothstep(0.35, 1.0, x)) * 1.1;
        else if (vKind < 1.5) { float r = length((uv - vec2(0.5, 0.42)) * vec2(1.0, 0.9)) * 2.0; a = pow(max(1.0 - r, 0.0), 2.6) * 0.42; }
        else a = pow(1.0 - uv.y, 1.4) * smoothstep(0.0, 0.25, uv.x) * (1.0 - smoothstep(0.7, 1.0, uv.x)) * 0.16;
        gl_FragColor = vec4(vec3(1.0, 0.93, 0.76) * a, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  }));
  mesh.name = 'spill';
  mesh.position.copy(position);
  mesh.rotation.y = heading;
  mesh.renderOrder = 130;
  return mesh;
}
