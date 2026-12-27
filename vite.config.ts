import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { shrinkModels } from './tools/shrink.mjs';
import { threeMultiview } from './tools/three-multiview.mjs';

// 画贴图的代码的指纹，用作浏览器缓存的名字：画法没变，发版后不用重画
const paint = createHash('sha256');
for (const name of ['field', 'paint', 'pack']) paint.update(readFileSync(new URL(`./src/surface/${name}.ts`, import.meta.url)));

// 相对路径：Cloudflare Pages 根域名、预览域名或子目录都能直接部署
export default defineConfig({
  base: './',
  define: { __PAINT__: JSON.stringify(paint.digest('hex').slice(0, 12)) },
  worker: { format: 'es' },
  plugins: [threeMultiview(), shrinkModels()],
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
