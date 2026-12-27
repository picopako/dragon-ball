// 构建时把 dist/models/*.glb 换成 gzip 过的内容，文件名不变。很多静态托管（包括 Cloudflare）不会替 .glb 压缩。
// 加载时按开头两个字节判断要不要解压（src/world/assets.ts），所以开发模式直接用原文件。
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';

const squeeze = promisify(gzip);

export function shrinkModels() {
  let dir = '';
  return {
    name: 'shrink-models',
    apply: 'build',
    configResolved(config) { dir = `${config.root}/${config.build.outDir}/models/`; },
    async closeBundle() {
      let before = 0, after = 0;
      await Promise.all((await readdir(dir)).filter((f) => f.endsWith('.glb')).map(async (f) => {
        const raw = await readFile(dir + f);
        if (raw[0] === 0x1f && raw[1] === 0x8b) return;
        const small = await squeeze(raw, { level: 9 });
        before += raw.length;
        after += small.length;
        await writeFile(dir + f, small);
      }));
      console.log(`模型 ${(before / 1e6).toFixed(1)} MB → ${(after / 1e6).toFixed(1)} MB`);
    },
  };
}
