// 三个测试脚本共用：启动 dist/ 预览服务与系统 Chrome。
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { fileURLToPath } from 'node:url';

export async function open(extra = []) {
  const root = fileURLToPath(new URL('..', import.meta.url));
  const server = await preview({ root, preview: { port: 4199, strictPort: false, host: '127.0.0.1' }, logLevel: 'error' });
  const browser = await chromium.launch({
    ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
    headless: true,
    args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio', ...extra],
  });
  return { browser, url: server.resolvedUrls.local[0], close: async () => { await browser.close(); await server.close(); } };
}

/** 停掉绘制，专心等本机现画的高清贴图全部就位（页面须带 ?debug）；比边画边等快。之后由调用方自己驱动绘制。 */
export async function sharpen(page) {
  await page.evaluate(() => {
    const { studio, engine, world } = window.__game;
    engine.renderer.setAnimationLoop(null);
    const timer = setInterval(() => {
      const wanted = engine.quality.now.surface > 0;
      studio.tick(world.region, wanted);
      if (studio.busy(wanted)) return;
      clearInterval(timer);
      window.__sharp = true;
    }, 4);
  });
  await page.waitForFunction(() => window.__sharp, null, { timeout: 120000 });
}

export function checker() {
  let failed = 0;
  return {
    check(name, ok, detail = '') {
      if (!ok) failed++;
      console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
    },
    finish() {
      console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
      process.exit(failed ? 1 : 0);
    },
  };
}
