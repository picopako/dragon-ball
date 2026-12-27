import { defineConfig } from 'vite';
import { threeMultiview } from './tools/three-multiview.mjs';

// 相对路径：Cloudflare Pages 根域名、预览域名或子目录都能直接部署
export default defineConfig({
  base: './',
  plugins: [threeMultiview()],
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
});
