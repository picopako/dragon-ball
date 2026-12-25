// 帧率基准：解除刷新率上限，在固定机位运行真实逻辑与绘制，每帧等 GPU 画完再计时，
// 报告整帧耗时（CPU + GPU 串行，偏保守）、CPU、draw call 与三角面。
// 每个机位轮测 4 轮，取第二快的一轮判定，另列最慢一轮，用来识别后台负载的干扰。
// 用法: npm run build && npm run bench
// 双眼模式为左右并排的模拟（每眼 1920x1920），用来核对预算；头显实际帧率必须在真机测。
import { checker, open } from './browser.mjs';

const BUDGET = { frame: 1000 / 90, cpu: 4, calls: 140, triangles: 900_000, textureMB: 112 };
const RUNS = [
  { name: '网页 High 1920x1080', query: 'quality=high', width: 1920, height: 1080 },
  { name: '模拟双眼 High 2x1920x1920', query: 'quality=high&stereo', width: 3840, height: 1920 },
  { name: '模拟双眼 High 头显路径 2x1920x1920', query: 'quality=high&stereo&tweak=post:0', width: 3840, height: 1920 },
  { name: '模拟双眼 Medium 2x1728x1728', query: 'quality=medium&stereo', width: 3456, height: 1728 },
  { name: '模拟双眼 Low 2x1555x1555', query: 'quality=low&stereo', width: 3110, height: 1555 },
];
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const { check, finish } = checker();
try {
  const only = process.argv.slice(2); // 可只测其中几项，例如 npm run bench -- 双眼 High
  for (const run of RUNS.filter((r) => only.every((k) => r.name.includes(k)))) {
    const page = await browser.newPage({ viewport: { width: run.width, height: run.height } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`${url}?bench&${run.query}`);
    await page.waitForFunction(() => window.__bench?.done, null, { timeout: 90000 });
    const { rows, textures } = await page.evaluate(() => ({
      rows: window.__bench.results.map(({ view, passes }) => {
        const sorted = [...passes].sort((a, b) => a.cost - b.cost);
        // 取较快的第二轮，并保留最慢一轮作对照
        return { view, ...sorted[1], worst: sorted.at(-1).costP95, calls: Math.max(...passes.map((p) => p.calls)), triangles: Math.max(...passes.map((p) => p.triangles)) };
      }), textures: window.__bench.textureMB(),
    }));
    console.log(`\n${run.name}`);
    console.table(rows.map((r) => ({
      机位: r.view, '整帧ms': +r.cost.toFixed(2), 'P95 ms': +r.costP95.toFixed(2), '最慢轮P95': +r.worst.toFixed(2), '折合FPS': Math.round(1000 / r.cost), 逻辑ms: +r.logic.toFixed(2),
      'CPU ms': +r.cpu.toFixed(2), 'GPU等待ms': +(r.cost - r.cpu).toFixed(2), calls: r.calls, 三角面k: Math.round(r.triangles / 1000),
    })));
    const max = (k) => Math.max(...rows.map((r) => r[k]));
    check('各机位 P95 帧时间 ≤ 11.1 ms', max('costP95') <= BUDGET.frame, `最差 ${max('costP95').toFixed(2)} ms`);
    check('CPU ≤ 4 ms', max('cpu') <= BUDGET.cpu, `最差 ${max('cpu').toFixed(2)} ms`);
    check(`draw call ≤ ${BUDGET.calls}`, max('calls') > 0 && max('calls') <= BUDGET.calls, `最多 ${max('calls')}`);
    check(`三角面 ≤ ${BUDGET.triangles / 10000} 万`, max('triangles') > 0 && max('triangles') <= BUDGET.triangles, `最多 ${(max('triangles') / 1000).toFixed(0)}k`);
    check(`纹理显存 ≤ ${BUDGET.textureMB} MB`, textures <= BUDGET.textureMB, `${textures.toFixed(1)} MB`);
    check('无异常', errors.length === 0, errors.join(' | ').slice(0, 300));
    await page.close();
  }
} finally {
  await close();
}
finish();
