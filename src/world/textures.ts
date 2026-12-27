import { Color, NoColorSpace, RepeatWrapping, SRGBColorSpace, type CompressedTexture, type Texture, type WebGLRenderer } from 'three';
import { KTX2Loader } from 'three/addons/loaders/KTX2Loader.js';
import { Studio } from './studio';

/** 离线烘焙的云贴图，内容说明见 tools/blender/sky_clouds.py。 */
export interface CloudMaps {
  /** R 高度，G 直射光，B 谷底遮蔽，A 薄云。 */
  sea: Texture;
  /** 六向光照：a 为 右 / 左 / 上 / 透明度，b 为 前 / 后 / 下。 */
  puffA: Texture;
  puffB: Texture;
}

const PAINTED = ['tile', 'stone', 'plaster', 'roof', 'gold', 'relief', 'wood', 'rock', 'grass'] as const;
export type SurfaceName = (typeof PAINTED)[number] | 'porcelain' | 'leaf';

/** 一种材质的贴图。average 是颜色贴图的平均色，最低一级去掉贴图后用它保持色调。 */
export interface Surface {
  map: Texture;
  /** 只有 x、y 两个分量，z 在着色器里还原。 */
  normalMap?: Texture;
  /** G 粗糙度、B 金属度，只有金色有。 */
  ormMap?: Texture;
  average: Color;
}

/** 近景细节，多种材质共用：normal 为凹凸，tone 为明暗起伏（0.5 不变）。 */
export type DetailName = 'grain' | 'trowel' | 'crag';
export type Detail = Record<'normal' | 'tone', Texture>;

export interface Textures {
  surfaces: Record<SurfaceName, Surface>;
  details: Record<DetailName, Detail>;
  clouds: CloudMaps;
  studio: Studio;
}

/** 能用公式表达的材质在本机画（studio.ts）；叶片、青花、金饰粗糙度与云仍下载 KTX2，在显存里同样保持压缩。 */
export async function loadTextures(renderer: WebGLRenderer, anisotropy: number, onProgress: (ratio: number) => void): Promise<Textures> {
  const base = import.meta.env.BASE_URL, studio = new Studio(renderer, anisotropy);
  const loader = new KTX2Loader().setTranscoderPath(`${base}basis/`).detectSupport(renderer), files = 6;
  let done = 0, drawn = 0;
  const report = () => onProgress((done / files + drawn) / 2);
  const load = async (name: string, color = false, sharp = 1): Promise<CompressedTexture> => {
    const t = await loader.loadAsync(`${base}textures/${name}.ktx2`);
    t.name = name;
    t.wrapS = t.wrapT = RepeatWrapping;
    t.colorSpace = color ? SRGBColorSpace : NoColorSpace;
    t.anisotropy = sharp;
    done++;
    report();
    return t;
  };
  const [leaf, porcelain, ormMap, sea, puffA, puffB] = await Promise.all([
    load('leaf_albedo', true, anisotropy), load('porcelain_albedo', true, anisotropy), load('gold_orm'), load('sea', false, 2), load('puff_a', false, 2), load('puff_b', false, 2),
    studio.open((r) => { drawn = r; report(); }),
  ]);
  loader.dispose();
  const surfaces = { leaf: { map: leaf, average: new Color() }, porcelain: { map: porcelain, average: new Color() } } as Partial<Record<SurfaceName, Surface>> as Record<SurfaceName, Surface>;
  for (const name of PAINTED) {
    surfaces[name] = { map: studio.texture(name, 'albedo'), normalMap: studio.texture(name, 'normal'), average: new Color().setRGB(...studio.means[name], SRGBColorSpace) };
  }
  surfaces.gold.ormMap = ormMap;
  const detail = (name: DetailName): Detail => ({ normal: studio.texture(name, 'normal'), tone: studio.texture(name, 'tone') });
  return { surfaces, details: { grain: detail('grain'), trowel: detail('trowel'), crag: detail('crag') }, clouds: { sea, puffA, puffB }, studio };
}
