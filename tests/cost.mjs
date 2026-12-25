// 单项成本归因：双眼 High 下逐项改动，报告每项省下的毫秒数。
// 每轮轮换先后顺序（先跑的会吃亏），每帧耗时取 25 分位，再取各轮的中位数，尽量排除后台负载。
// 用法：node tests/cost.mjs post:0 surface:1 shadow:0 …（多项同时改用逗号连接）
// 环境变量 VIEWS=4,6 选机位（序号见 src/core/bench.ts），ROUNDS 为轮数；SIZE=1728 改每眼边长
import { open } from './browser.mjs';
const views = process.env.VIEWS ?? '4,6', rounds = +(process.env.ROUNDS ?? 4), size = +(process.env.SIZE ?? 1920);
const variants = ['', ...process.argv.slice(2)];
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const runs = variants.map(() => []);
try {
  const page = await browser.newPage({ viewport: { width: size * 2, height: size } });
  for (let round = 0; round < rounds; round++) {
    for (let k = 0; k < variants.length; k++) {
      const i = (k + round) % variants.length;
      await page.goto(`${url}?bench&quality=high&stereo&views=${views}&passes=1&tweak=${variants[i]}`);
      await page.waitForFunction(() => window.__bench?.done, null, { timeout: 60000 });
      runs[i].push(await page.evaluate(() => window.__bench.results.map((r) => r.passes[0].costP25)));
    }
  }
} finally { await close(); }
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor((a.length - 1) / 2)];
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const cost = runs.map((r) => r[0].map((_, v) => median(r.map((x) => x[v]))));
console.table(variants.map((v, i) => ({
  改动: v || '（基准）', 各机位ms: cost[i].map((x) => x.toFixed(2)).join(' / '), 平均省: +(mean(cost[0]) - mean(cost[i])).toFixed(2),
  各轮: runs[i].map((r) => mean(r).toFixed(1)).join(' '),
})));
