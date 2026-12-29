import type { Tier } from './quality';
import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, Camera, DepthTexture, LinearFilter, LinearMipmapLinearFilter, Mesh,
  RGBFormat, Scene, ShaderMaterial, UnsignedInt101111Type, UnsignedIntType, Vector2, WebGLRenderTarget, type PerspectiveCamera, type WebGLRenderer,
} from 'three';

/** 全项目统一的色调映射：有后处理时在合成 pass 里做，没有时由各材质在着色器内完成，两条路径观感一致。 */
export const TONE_MAPPING = ACESFilmicToneMapping;
export const EXPOSURE = 0.86;

/**
 * High 档唯一的全屏 pass，一次绘制完成五件事：
 *  - 泛光：场景缩到 1/4 边长后生成 mipmap，各级就是逐级模糊，直接取几级相加，不需要模糊 pass
 *    （整屏生成 mipmap 在双眼分辨率下要 2 ms，先缩小几乎免费）；
 *  - 墨线：对深度缓冲求二阶差分，只在轮廓与折角处出线，平面上恒为零（天空与 420 m 外像素零损耗早退，省去 4 次深度采样）；
 *  - 抗锯齿（FXAA）：多重采样的离屏目标在双眼分辨率下要多花近 5 ms；
 *  - 色调映射与极轻的暗角。
 */
export class Post {
  private readonly target: WebGLRenderTarget;
  private readonly small: WebGLRenderTarget | null;
  private readonly scene = new Scene();
  private readonly camera = new Camera();
  private readonly material: ShaderMaterial;
  private readonly size = new Vector2();

  constructor(private readonly renderer: WebGLRenderer, { samples, bloom, ink }: Tier) {
    const depthTexture = ink ? new DepthTexture(1, 1, UnsignedIntType) : null;
    this.target = new WebGLRenderTarget(1, 1, {
      samples, ...(depthTexture && { depthTexture }), format: RGBFormat, type: UnsignedInt101111Type, // 每像素 4 字节的 HDR，带宽与普通颜色相同
      stencilBuffer: false,
      minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.small = bloom ? new WebGLRenderTarget(1, 1, {
      depthBuffer: false, stencilBuffer: false, format: RGBFormat, type: UnsignedInt101111Type,
      generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
    }) : null;
    this.material = new ShaderMaterial({
      defines: { ...(bloom && { BLOOM: '' }), ...(ink && { INK: '' }) },
      depthTest: false,
      depthWrite: false,
      uniforms: {
        uColor: { value: this.target.texture }, uGlow: { value: this.small?.texture ?? null }, uDepth: { value: depthTexture }, uTexel: { value: new Vector2() },
        uRange: { value: new Vector2() }, uEyes: { value: 1 }, uInk: { value: 1 },
      },
      vertexShader: 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: /* glsl */ `
        uniform sampler2D uColor, uGlow;
        uniform highp sampler2D uDepth;
        uniform vec2 uTexel, uRange;
        uniform float uEyes, uInk;
        varying vec2 vUv;
        // 深度换成 1/z：它在屏幕空间对任何平面都是线性的，二阶差分只会留下轮廓和折角
        float inv(vec2 o) {
          float d = texture2D(uDepth, vUv + o * uTexel).r;
          return mix(1.0 / uRange.x, 1.0 / uRange.y, d);
        }
        vec3 glow(float level) {
          vec2 r = uTexel * exp2(level) * 2.4;
          return 0.25 * (textureLod(uGlow, vUv + vec2(r.x, r.y), level).rgb + textureLod(uGlow, vUv + vec2(-r.x, r.y), level).rgb
                       + textureLod(uGlow, vUv + vec2(r.x, -r.y), level).rgb + textureLod(uGlow, vUv - r, level).rgb);
        }
        vec3 tap(vec2 o) { return textureLod(uColor, vUv + o * uTexel, 0.0).rgb; }
        float luma(vec3 c) { float l = dot(c, vec3(0.3, 0.59, 0.11)); return l / (1.0 + l); }
        vec3 smoothed() {
          vec3 m = tap(vec2(0.0));
          float lm = luma(m), a = luma(tap(vec2(-1.0, -1.0))), b = luma(tap(vec2(1.0, -1.0))), c = luma(tap(vec2(-1.0, 1.0))), d = luma(tap(vec2(1.0)));
          float lo = min(lm, min(min(a, b), min(c, d))), hi = max(lm, max(max(a, b), max(c, d)));
          if (hi - lo < max(0.02, hi * 0.08)) return m;
          vec2 dir = vec2((c + d) - (a + b), (a + c) - (b + d));
          dir = clamp(dir / (min(abs(dir.x), abs(dir.y)) + max((a + b + c + d) * 0.03, 0.008)), -6.0, 6.0);
          vec3 near = 0.5 * (tap(dir * -0.1667) + tap(dir * 0.1667));
          vec3 wide = near * 0.5 + 0.25 * (tap(dir * -0.5) + tap(dir * 0.5));
          float l = luma(wide);
          return l < lo || l > hi ? near : wide;
        }
        void main() {
          vec3 col = smoothed();
          #ifdef INK
          float c = inv(vec2(0.0)), z = 1.0 / c;
          // 420 m 之外（天空、云海、远景）墨线衰减恒为 0，云带遮罩处（深度 0）也恒为 0：直接省去 4 次邻域深度读取
          if (z < 420.0 && c <= 0.99 / uRange.x) {
            float w = clamp(26.0 / z, 0.75, 1.35);
            float e = inv(vec2(w, 0.0)), f = inv(vec2(-w, 0.0)), g = inv(vec2(0.0, w)), h = inv(vec2(0.0, -w));
            float a = e + f - 2.0 * c, b = g + h - 2.0 * c;
            // 只取负值：线画在前景物体的边缘内侧，不会在后方物体上再描一道
            float edge = max(max(-a, -b), 0.35 * max(a, b)) / c;
            float ink = smoothstep(0.006, 0.05, edge) * uInk * (1.0 - smoothstep(170.0, 420.0, z));
            // 云带把深度写成 0 当作标记：半透明的云后面不该透出墨线
            ink *= step(max(max(e, f), max(g, h)), 0.99 / uRange.x);
            col = mix(col, col * vec3(0.30, 0.22, 0.20), ink * 0.72);
          }
          #endif
          #ifdef BLOOM
          // 近层取四点；远层本身已足够模糊，各取一点（双眼 740 万像素，每次采样都算钱）
          vec3 soft = glow(0.8) * 0.45 + textureLod(uGlow, vUv, 2.4).rgb * 0.33 + textureLod(uGlow, vUv, 3.8).rgb * 0.22;
          col += max(soft - 0.85, 0.0) * 0.28 + soft * 0.035;
          #endif
          vec2 q = vec2(fract(vUv.x * uEyes), vUv.y) - 0.5;
          col *= 1.0 - dot(q, q) * 0.24;
          gl_FragColor = vec4(col, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
    });
    const triangle = new BufferGeometry();
    triangle.setAttribute('position', new BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
    const quad = new Mesh(triangle, this.material);
    quad.frustumCulled = false;
    this.scene.add(quad);
  }

  render(scene: Scene, camera: Camera, lens: PerspectiveCamera, eyes = 1) {
    const { renderer, size, target } = this;
    const u = this.material.uniforms;
    renderer.getDrawingBufferSize(size);
    if (target.width !== size.x || target.height !== size.y) {
      target.setSize(size.x, size.y);
      this.small?.setSize(Math.ceil(size.x / 4), Math.ceil(size.y / 4));
    }
    u.uTexel.value.set(1 / size.x, 1 / size.y);
    u.uRange.value.set(lens.near, lens.far);
    u.uEyes.value = eyes;
    renderer.setRenderTarget(target);
    renderer.render(scene, camera);
    if (this.small) this.shrink(this.small);
    renderer.setRenderTarget(null);
    renderer.render(this.scene, this.camera);
  }

  /** 用 blitFramebuffer 缩小场景并生成 mipmap，不产生绘制调用。 */
  private shrink(small: WebGLRenderTarget) {
    const { renderer, target } = this;
    renderer.initRenderTarget(small);
    const gl = renderer.getContext() as WebGL2RenderingContext;
    const of = (o: object) => renderer.properties.get(o) as { __webglFramebuffer: WebGLFramebuffer; __webglTexture: WebGLTexture };
    renderer.setRenderTarget(null); // 触发多重采样解析
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, of(target).__webglFramebuffer);
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, of(small).__webglFramebuffer);
    gl.blitFramebuffer(0, 0, target.width, target.height, 0, 0, small.width, small.height, gl.COLOR_BUFFER_BIT, gl.LINEAR);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
    renderer.state.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null);
    renderer.state.bindTexture(gl.TEXTURE_2D, of(small.texture).__webglTexture);
    gl.generateMipmap(gl.TEXTURE_2D);
    renderer.state.unbindTexture();
  }
}
