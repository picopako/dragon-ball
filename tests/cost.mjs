// 单项成本归因：双眼 High 下逐项关闭，轮流交替测量，报告每项省下的毫秒数。
// 用法：node tests/cost.mjs post:0 surface:1 shadow:0 …（多项同时改用逗号连接）
import { open } from './browser.mjs';
const variants = ['', ...process.argv.slice(2)];
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const best = variants.map(() => null);
try {
  for (let round = 0; round < 2; round++) {
    for (const [i, tweak] of variants.entries()) {
      const page = await browser.newPage({ viewport: { width: 3840, height: 1920 } });
      await page.goto(`${url}?bench&quality=high&stereo&views=4,7&passes=2&tweak=${tweak}`);
      await page.waitForFunction(() => window.__bench?.done, null, { timeout: 60000 });
      const ms = await page.evaluate(() => window.__bench.results.map((r) => Math.min(...r.passes.map((p) => p.cost))));
      best[i] = best[i] ? best[i].map((v, k) => Math.min(v, ms[k])) : ms;
      await page.close();
    }
  }
} finally { await close(); }
console.table(variants.map((v, i) => ({ 改动: v || '（基准）', 神殿全景: +best[i][0].toFixed(2), 主殿前: +best[i][1].toFixed(2), 平均省: +(best[0].reduce((s, b, k) => s + b - best[i][k], 0) / 2).toFixed(2) })));
