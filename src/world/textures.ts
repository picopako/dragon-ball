import { Color, NoColorSpace, RepeatWrapping, SRGBColorSpace, type CompressedTexture, type Texture, type WebGLRenderer } from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import MEANS from './surfaces.json';

/** 离线烘焙的云贴图，内容说明见 tools/blender/sky_clouds.py。 */
export interface CloudMaps {
  /** R 高度，G 直射光，B 谷底遮蔽，A 薄云。 */
  sea: Texture;
  /** 六向光照：a 为 右 / 左 / 上 / 透明度，b 为 前 / 后 / 下。 */
  puffA: Texture;
  puffB: Texture;
}

export type SurfaceName = keyof typeof MEANS;

/** 一种材质的贴图。average 是颜色贴图的平均色，最低一级去掉贴图后用它保持色调。 */
export interface Surface {
  map: Texture;
  normalMap?: Texture;
  /** G 粗糙度、B 金属度，只有金色有。 */
  ormMap?: Texture;
  average: Color;
}

/** 近景细节：多种材质共用，RG 法线、B 颜色起伏（0.5 不变）。 */
export type DetailName = 'grain' | 'trowel' | 'crag';

export interface Textures {
  surfaces: Record<SurfaceName, Surface>;
  details: Record<DetailName, Texture>;
  clouds: CloudMaps;
}

/** 全部贴图都是 KTX2：在显存里保持压缩，体积是未压缩的 1/4～1/8，所以能用更高的分辨率。 */
export async function loadTextures(renderer: WebGLRenderer, onProgress: (ratio: number) => void): Promise<Textures> {
  const base = import.meta.env.BASE_URL;
  const loader = new KTX2Loader().setTranscoderPath(`${base}basis/`).detectSupport(renderer);
  let done = 0, total = 0;
  const load = async (name: string, color = false): Promise<CompressedTexture> => {
    total++;
    const t = await loader.loadAsync(`${base}textures/${name}.ktx2`);
    t.name = name;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = color ? SRGBColorSpace : NoColorSpace;
    onProgress(++done / total);
    return t;
  };
  const surface = async (name: SurfaceName): Promise<[SurfaceName, Surface]> => {
    const [map, normalMap, ormMap] = await Promise.all([
      load(`${name}_albedo`, true),
      name === 'porcelain' || name === 'leaf' ? undefined : load(`${name}_normal`),
      name === 'gold' ? load('gold_orm') : undefined,
    ]);
    const [r, g, b] = MEANS[name];
    return [name, { map, normalMap, ormMap, average: new Color().setRGB(r, g, b, SRGBColorSpace) }];
  };
  const [surfaces, grain, trowel, crag, sea, puffA, puffB] = await Promise.all([
    Promise.all((Object.keys(MEANS) as SurfaceName[]).map(surface)),
    load('grain_detail'), load('trowel_detail'), load('crag_detail'), load('sea'), load('puff_a'), load('puff_b'),
  ]);
  loader.dispose();
  for (const t of [sea, puffA, puffB]) t.anisotropy = 2;
  return { surfaces: Object.fromEntries(surfaces) as Record<SurfaceName, Surface>, details: { grain, trowel, crag }, clouds: { sea, puffA, puffB } };
}
