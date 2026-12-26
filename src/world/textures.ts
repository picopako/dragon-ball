import { LinearFilter, LinearMipmapLinearFilter, RepeatWrapping, TextureLoader, type Texture } from 'three';

/** 离线烘焙的云贴图，内容说明见 tools/blender/sky_clouds.py。 */
export interface CloudMaps {
  /** R 高度，G 直射光，B 谷底遮蔽，A 薄云。 */
  sea: Texture;
  /** 六向光照：a 为 右 / 左 / 上 / 透明度，b 为 前 / 后 / 下。 */
  puffA: Texture;
  puffB: Texture;
}

export async function loadCloudMaps(): Promise<CloudMaps> {
  const loader = new TextureLoader();
  const [sea, puffA, puffB] = await Promise.all(['sea', 'puff_a', 'puff_b'].map((n) => loader.loadAsync(`${import.meta.env.BASE_URL}textures/${n}.webp`)));
  for (const t of [sea, puffA, puffB]) {
    t.minFilter = LinearMipmapLinearFilter;
    t.magFilter = LinearFilter;
    t.anisotropy = 2;
  }
  sea.wrapS = sea.wrapT = RepeatWrapping;
  sea.flipY = false; // 行方向与世界 +Z 一致，烘焙的光照方向才对得上
  return { sea, puffA, puffB };
}
