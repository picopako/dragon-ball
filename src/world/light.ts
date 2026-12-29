import { Data3DTexture, LinearFilter, MeshLambertMaterial, MeshStandardMaterial, RGBAFormat, Vector3, type Material } from 'three';
import { LOOKOUT_Y, VOID_ORIGIN } from '../core/config';
import { fetchPacked } from './fetch';
import type { Region } from './world';

/** 与 tools/light.mjs 的 PEAK 一致。 */
const PEAK = 3;
/** ?light=0 关掉，用来对比画面与帧率。 */
const OFF = new URLSearchParams(location.search).get('light') === '0';
/** 卡林塔的网格只包住观景台，草原上没有，那里按完全露天处理。 */
const STAGES = { lookout: new Vector3(0, LOOKOUT_Y, 0), tower: new Vector3(), timechamber: VOID_ORIGIN } as const;
type Name = keyof typeof STAGES;

interface Volume {
  /** RGB 为天空的方向，A 为天空的可见比例。 */
  sky: Data3DTexture;
  /** 周围表面反弹来的平均颜色（紧凑 RGB8，开方存储）。 */
  bounce: Data3DTexture;
  low: Vector3;
  size: Vector3;
}

function texture(data: Uint8Array<ArrayBuffer>, [x, y, z]: number[], name: string) {
  const t = new Data3DTexture(data, x, y, z);
  t.format = RGBAFormat;
  t.minFilter = t.magFilter = LinearFilter;
  t.name = name;
  t.needsUpdate = true;
  return t;
}

async function load(name: Name): Promise<Volume> {
  const data = await fetchPacked(`light/${name}.bin`), head = new Float32Array(data, 0, 8), size = [...head.subarray(0, 3)], n = size[0] * size[1] * size[2];
  const bytes = new Uint8Array(data, 32);
  for (let i = 1; i < bytes.length; i++) bytes[i] += bytes[i - 1]; // 文件里存的是相邻差值
  const mix = (from: number, channels: number) => {
    const out = new Uint8Array(n * 4);
    for (let c = 0; c < channels; c++) for (let i = 0, o = c, s = (from + c) * n; i < n; i++, o += 4) out[o] = bytes[s + i];
    return out;
  };
  return {
    sky: texture(mix(0, 4), size, `${name}_sky`), bounce: texture(mix(4, 3), size, `${name}_bounce`),
    low: new Vector3().fromArray(head, 3).add(STAGES[name]), size: new Vector3(...size).multiplyScalar(head[6]),
  };
}

/**
 * 烘焙的间接光（tools/light.mjs）：代替到处一样亮的环境光。屋檐下、拱廊里会暗下来，并染上旁边地面与墙的颜色。
 * 体素盒外直接零采样跳过；露天全亮像素（open == 1）跳过第二次反弹光三维采样；顶点世界坐标与片元世界法线复用前序阶段计算结果。
 */
export class BakedLight {
  private readonly uniforms: Record<'uSky' | 'uBounce' | 'uLightLow' | 'uLightSize' | 'uLightGain', { value: unknown }>;

  private constructor(private readonly volumes: Record<Name, Volume>) {
    this.uniforms = { uSky: { value: null }, uBounce: { value: null }, uLightLow: { value: null }, uLightSize: { value: null }, uLightGain: { value: 1 } };
    this.enter('lookout');
  }

  static async load(onProgress: (ratio: number) => void) {
    const names = Object.keys(STAGES) as Name[];
    let done = 0;
    const list = await Promise.all(names.map(async (n) => {
      const v = await load(n);
      onProgress(++done / names.length);
      return [n, v] as const;
    }));
    return new BakedLight(Object.fromEntries(list) as Record<Name, Volume>);
  }

  /** 显存占用。 */
  get bytes() {
    return Object.values(this.volumes).reduce((n, v) => n + v.sky.image.data!.byteLength + v.bounce.image.data!.byteLength, 0);
  }

  enter(region: Region) {
    const v = this.volumes[region === 'lookout' ? 'lookout' : region === 'void' ? 'timechamber' : 'tower'], u = this.uniforms;
    u.uSky.value = v.sky;
    u.uBounce.value = v.bounce;
    u.uLightLow.value = v.low;
    u.uLightSize.value = v.size;
  }

  /** 眼睛适应：走进室内时反弹光整体提亮。 */
  set gain(value: number) {
    this.uniforms.uLightGain.value = value;
  }

  /**
   * 让一种受光材质改用烘焙的间接光。
   * @param on 每次编译时再问要不要用：角色与树的材质换档时不重做，只重新编译。
   */
  apply(m: Material, on: () => boolean) {
    if (OFF || !(m instanceof MeshLambertMaterial || m instanceof MeshStandardMaterial)) return m;
    const inner = m.onBeforeCompile;
    m.onBeforeCompile = (shader, renderer) => {
      inner.call(m, shader, renderer);
      // 换档后可能直接复用以前编译好的着色器，那时不会再走到这里，所以不用烘焙光时也先把贴图登记上
      Object.assign(shader.uniforms, this.uniforms);
      if (!on()) return;
      shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vPlace;')
        .replace('#include <worldpos_vertex>', /* glsl */ `#include <worldpos_vertex>
          #if defined( USE_ENVMAP ) || defined( DISTANCE ) || defined( USE_SHADOWMAP ) || defined( USE_TRANSMISSION ) || NUM_SPOT_LIGHT_COORDS > 0
            vPlace = worldPosition.xyz;
          #else
            vec4 place = vec4(transformed, 1.0);
            #ifdef USE_INSTANCING
              place = instanceMatrix * place;
            #endif
            vPlace = (modelMatrix * place).xyz;
          #endif`);
      shader.fragmentShader = shader.fragmentShader.replace('#include <common>', /* glsl */ `#include <common>
          varying vec3 vPlace;
          uniform sampler3D uSky, uBounce;
          uniform vec3 uLightLow, uLightSize;
          uniform float uLightGain;`)
        .replace('#include <lights_fragment_maps>', /* glsl */ `#include <lights_fragment_maps>
          #if defined( USE_ENVMAP ) && defined( ENVMAP_TYPE_PMREM ) && defined( RE_IndirectDiffuse )
            vec3 outward = iblWorldNormal;
          #else
            vec3 outward = inverseTransformDirection(geometryNormal, viewMatrix);
          #endif
          // 往外挪半米再取，免得取到墙另一侧
          vec3 cellAt = (vPlace + outward * 0.5 - uLightLow) / uLightSize, inset = min(cellAt, 1.0 - cellAt) * uLightSize;
          float covered = saturate(min(min(inset.x, inset.y), inset.z) * 0.5);
          if (covered > 0.0) {
            vec4 skyward = texture(uSky, cellAt);
            float open = mix(1.0, max(0.12, saturate(skyward.a + 2.0 * dot(skyward.rgb - 0.5, outward))), covered);
            irradiance *= open;
            if (open < 1.0) {
              vec3 bounced = texture(uBounce, cellAt).rgb;
              irradiance += bounced * bounced * (PI * ${PEAK}.0 * uLightGain * (1.0 - open));
            }
            #if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )
              radiance *= mix(0.3, 1.0, open);
            #endif
          }`);
    };
    // three 按 onBeforeCompile 的源码区分着色器；套了一层后源码都一样，要把里层的算进去
    m.customProgramCacheKey = () => `${on() ? 'baked' : 'plain'}|${inner.toString()}`;
    return m;
  }
}
