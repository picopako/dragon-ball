// 单项成本归因：双眼 High 下逐项关闭，轮流交替测量，报告每项省下的毫秒数。
// 用法：node tests/cost.mjs post:0 surface:1 shadow:0 …（多项同时改用逗号连接）
import { open } from './browser.mjs';
const views = process.env.VIEWS ?? '6,7'; // 机位序号见 src/core/bench.ts，例如 VIEWS=4,5
const variants = ['', ...process.argv.slice(2)];
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const best = variants.map(() => null);
try {
  for (let round = 0; round < 2; round++) {
    for (const [i, tweak] of variants.entries()) {
      const page = await browser.newPage({ viewport: { width: 3840, height: 1920 } });
      await page.goto(`${url}?bench&quality=high&stereo&views=${views}&passes=2&tweak=${tweak}`);
      await page.waitForFunction(() => window.__bench?.done, null, { timeout: 60000 });
      const ms = await page.evaluate(() => window.__bench.results.map((r) => Math.min(...r.passes.map((p) => p.cost))));
      best[i] = best[i] ? best[i].map((v, k) => Math.min(v, ms[k])) : ms;
      await page.close();
    }
  }
} finally { await close(); }
const mean = (list) => list.reduce((s, v) => s + v, 0) / list.length;
console.table(variants.map((v, i) => ({ 改动: v || '（基准）', 各机位ms: best[i].map((x) => x.toFixed(2)).join(' / '), 平均省: +(mean(best[0]) - mean(best[i])).toFixed(2) })));
