import { ShaderChunk } from 'three';

// 移植自 starflight/shadows.js，适配 three r188 的 sampler2DShadow。
// 默认滤波每像素做 5 次旋转采样并带噪点；硬件比较采样自带 2x2 双线性，
// 这里用固定的 4 次采样得到同等柔和且无噪点的边缘；背向太阳的面完全不采样。
const PARS = 'shadowmap_pars_fragment';
const LIGHTS = 'lights_fragment_begin';

const start = ShaderChunk[PARS].indexOf('vec2 texelSize = vec2( 1.0 ) / shadowMapSize;');
const end = ShaderChunk[PARS].indexOf(') * 0.2;', start);
if (start > 0 && end > start) {
  ShaderChunk[PARS] = `${ShaderChunk[PARS].slice(0, start)}
    vec2 t = 0.75 / shadowMapSize;
    shadow = ( texture( shadowMap, vec3( shadowCoord.xy + vec2( -t.x, -t.y ), shadowCoord.z ) )
             + texture( shadowMap, vec3( shadowCoord.xy + vec2(  t.x, -t.y ), shadowCoord.z ) )
             + texture( shadowMap, vec3( shadowCoord.xy + vec2( -t.x,  t.y ), shadowCoord.z ) )
             + texture( shadowMap, vec3( shadowCoord.xy + vec2(  t.x,  t.y ), shadowCoord.z ) ) ) * 0.25;
  ${ShaderChunk[PARS].slice(end + ') * 0.2;'.length)}`;
}
ShaderChunk[LIGHTS] = ShaderChunk[LIGHTS].replaceAll(
  '( directLight.visible && receiveShadow )',
  '( directLight.visible && receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 )',
);
