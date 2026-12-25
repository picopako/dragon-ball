import type { Tier } from './quality';
import {
  ACESFilmicToneMapping, BufferAttribute, BufferGeometry, Camera, DepthTexture, LinearFilter, LinearMipmapLinearFilter, Mesh,
  RGBFormat, Scene, ShaderMaterial, UnsignedInt101111Type, UnsignedIntType, Vector2, WebGLRenderTarget, type PerspectiveCamera, type WebGLRenderer,
} from 'three';

/** 全项目统一的色调映射：有后处理时在合成 pass 里做，没有时由各材质在着色器内完成，两条路径观感一致。 */
export const TONE_MAPPING = ACESFilmicToneMapping;
export const EXPOSURE = 0.86;

/**
 * High 档唯一的全屏 pass，一次绘制完成四件事：
 *  - 泛光：场景缩到 1/4 边长后生成 mipmap，各级就是逐级模糊，直接取几级相加，不需要模糊 pass
 *    （整屏生成 mipmap 在双眼分辨率下要 2 ms，先缩小几乎免费）；
 *  - 墨线：对深度缓冲求二阶差分，只在轮廓与折角处出线，平面上恒为零（对应概念图的动画描边）；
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
      minFilter: LinearFilter, magFilter: LinearFilter,
    });
    this.small = bloom ? new WebGLRenderTarget(1, 1, {
      depthBuffer: false, format: RGBFormat, type: UnsignedInt101111Type,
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
        void main() {
          vec3 col = textureLod(uColor, vUv, 0.0).rgb;
          #ifdef INK
          float c = inv(vec2(0.0)), z = 1.0 / c;
          float w = clamp(26.0 / z, 0.75, 1.35);
          float a = inv(vec2(w, 0.0)) + inv(vec2(-w, 0.0)) - 2.0 * c, b = inv(vec2(0.0, w)) + inv(vec2(0.0, -w)) - 2.0 * c;
          // 只取负值：线画在前景物体的边缘内侧，不会在后方物体上再描一道
          float edge = max(max(-a, -b), 0.35 * max(a, b)) / c;
          float ink = smoothstep(0.006, 0.05, edge) * uInk * (1.0 - smoothstep(170.0, 420.0, z));
          col = mix(col, col * vec3(0.30, 0.22, 0.20), ink * 0.72);
          #endif
          #ifdef BLOOM
          vec3 soft = glow(0.5) * 0.45 + glow(2.0) * 0.33 + glow(3.5) * 0.22;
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
