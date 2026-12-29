// 性能归因与回归：基准与各项改动逐轮交替跑，只比倍率，不拿桌面绝对值判定达标（达标看真机，见 docs/PICO_VALIDATION.md）。
// 每轮轮换先后顺序；每帧耗时取 25 分位（后台负载只会让帧变慢），倍率按同一轮成对计算再取中位数。
// 用法：node tests/cost.mjs scale:0.8 shadow:1024 …（多项同时改用逗号连接）；npm run regress 为 High ÷ 全关下限
// 特殊改动：floor 全关画质项；empty 空场景（只清屏）；aa:2 离屏目标的采样数
// 环境变量：VIEWS=4,6 机位（序号见 src/core/bench.ts）  ROUNDS 轮数  SIZE 每眼边长  TIER 档位  BASE 基准的公共改动
//           WEB=1 改测网页路径：单眼 1920×1080 网页画布，含后处理（此时 BASE 默认为空）
//           CANVAS=1 改画到网页画布（默认画进与头显一致的离屏目标，不含浏览器合成）
import { execSync } from 'node:child_process';
import { open } from './browser.mjs';
const FLOOR = 'shadow:0,ibl:0,surface:0,puffs:0,msaa:0';
const { VIEWS = '5,6', ROUNDS = 5, SIZE = 1920, TIER = 'high', WEB, BASE = WEB ? '' : 'post:0', CANVAS } = process.env;
const variants = ['', ...process.argv.slice(2)];
const address = (v) => {
  const items = v.replace('floor', FLOOR).split(',').filter(Boolean);
  const aa = items.find((x) => x.startsWith('aa:'));
  return `?bench&quality=${TIER}${WEB ? '' : '&stereo'}&views=${VIEWS}&passes=1${CANVAS || WEB ? '' : `&eye=${SIZE}`}${items.includes('empty') ? '&empty' : ''}${aa ? `&aa=${aa.slice(3)}` : ''}`
    + `&tweak=${[BASE, ...items.filter((x) => x !== 'empty' && x !== aa)].filter(Boolean)}`;
};
const top = () => execSync('ps -Ao %cpu,comm -r | head -5', { encoding: 'utf8' }).trim().split('\n').slice(1).map((l) => l.trim().replace(/^(\S+)\s+.*\//, '$1% ')).join('，');
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const mean = (a) => a.reduce((s, v) => s + v, 0) / a.length;

console.log(`测前负载：${top()}`);
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const runs = variants.map(() => []);
const errors = new Set();
let config;
try {
  const page = await browser.newPage({ viewport: WEB ? { width: 1920, height: 1080 } : CANVAS ? { width: SIZE * 2, height: +SIZE } : { width: 640, height: 360 } });
  page.on('console', (m) => { if (/GL_INVALID|THREE\./.test(m.text())) errors.add(m.text()); });
  for (let round = 0; round < ROUNDS; round++) {
    for (let k = 0; k < variants.length; k++) {
      const i = (k + round) % variants.length;
      await page.goto(url + address(variants[i]));
      await page.waitForFunction(() => window.__bench?.done, null, { timeout: 60000 });
      if (!i) config ??= await page.evaluate(() => window.__bench.config());
      runs[i].push(await page.evaluate(() => window.__bench.results.map((r) => ({ view: r.view, ...r.passes[0] }))));
    }
  }
} finally { await close(); }
console.log(`测后负载：${top()}\n基准配置：${Object.entries(config).map((x) => x.join(' ')).join(' | ')} | BASE ${BASE || '无'} | 机位 ${VIEWS} | 轮数 ${ROUNDS}`);
const slow = runs[0].flat().reduce((a, p) => (p.costP95 > a.costP95 ? p : a));
console.log(`基准最慢一次：${slow.view} P50 ${slow.costP50.toFixed(1)} P95 ${slow.costP95.toFixed(1)} ms`);
const p25 = runs.map((r) => r.map((round) => mean(round.map((p) => p.costP25))));
console.table(variants.map((v, i) => ({
  改动: v || '（基准）', 'P25 ms': +median(p25[i]).toFixed(2), '相对基准': `${median(p25[i].map((x, r) => x / p25[0][r])).toFixed(2)}×`,
  'P25 各轮': p25[i].map((x) => x.toFixed(1)).join(' '), 'P50 中位': +median(runs[i].map((r) => mean(r.map((p) => p.costP50)))).toFixed(1), 'P95 中位': +median(runs[i].map((r) => mean(r.map((p) => p.costP95)))).toFixed(1),
  'P95 各轮': runs[i].map((r) => mean(r.map((p) => p.costP95)).toFixed(1)).join(' '), 'CPU ms': +median(runs[i].map((r) => mean(r.map((p) => p.cpu)))).toFixed(2),
  calls: Math.max(...runs[i].flat().map((p) => p.calls)), 段数: Math.max(...runs[i].flat().map((p) => p.segments ?? p.calls)), 三角面k: Math.round(Math.max(...runs[i].flat().map((p) => p.triangles)) / 1000),
})));
if (errors.size) { console.error([...errors].join('\n')); process.exit(1); }
const f = variants.indexOf('floor');
if (f > 0) console.log(`High ÷ 全关下限 = ${median(p25[0].map((x, r) => x / p25[f][r])).toFixed(2)}×（各轮 ${p25[0].map((x, r) => (x / p25[f][r]).toFixed(2)).join(' ')}）`);
