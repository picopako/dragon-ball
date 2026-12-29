// 帧率基准：解除刷新率上限，在固定机位运行真实逻辑与绘制，每帧等 GPU 画完再计时，
// 报告整帧耗时（CPU + GPU 串行，偏保守）、CPU、draw call、实际提交段数与三角面。
// 每个机位测 5 轮，以各轮 P95 的中位数判定，并列出每轮原始值。偏离该机位中位数超过 40% 的轮次标 ✗ 作废并重测，
// 重测后有效轮仍不足 3 轮则该机位判为不通过。每个组合开测前后各记录一次占用最高的进程。
// 用法: npm run build && npm run bench [-- 名称关键字…]
// 双眼模式把左右眼画进与头显一致的离屏目标（每眼 1920 × 档位 scale，按档位开 4x MSAA），不含网页画布合成。
// 绝对值受本机负载影响，只作参考：回归看 npm run regress 的倍率，达标以真机为准（docs/PICO_VALIDATION.md）。
import { execSync } from 'node:child_process';
import { checker, open } from './browser.mjs';

const BUDGET = { frame: 1000 / 90, cpu: 4, calls: 140, triangles: 900_000 };
const ROUNDS = 5, RETRIES = 4, DRIFT = 0.4, ENOUGH = 3;
const RUNS = [
  { name: '空场景 双眼（测量方法自身开销，不判定）', query: 'quality=high&stereo&eye=1920&tweak=post:0&empty', floor: true },
  { name: '网页 High 1920x1080', query: 'quality=high', width: 1920, height: 1080 },
  { name: '双眼 High', query: 'quality=high&stereo&eye=1920&tweak=post:0' },
  { name: '双眼 Medium', query: 'quality=medium&stereo&eye=1920' },
  { name: '双眼 Low', query: 'quality=low&stereo&eye=1920' },
];
const median = (a) => { const s = [...a].sort((x, y) => x - y), n = s.length; return n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2; };
const load = () => execSync('ps -Ao pid,%cpu,comm -r | head -8', { encoding: 'utf8' }).trim().split('\n').slice(1)
  .map((l) => { const [, pid, cpu, name] = /^\s*(\d+)\s+([\d.]+)\s+(.*)$/.exec(l); return `${name.split('/').at(-1)}(${pid}) ${cpu}%`; }).join('，');

/**
 * 头显升空：固定机位都是第一人称，看不到小悟空，这一段单独数面数与绘制次数（不计时）。
 * 走完整条航线，用头显的跟随镜头、100° 视野，头部朝左 40°、正前、右 40° 各画一次，单眼数乘 2。
 */
const ascentPeak = () => {
  const { engine, game } = window.__game, { renderer, camera } = engine, { info } = renderer, { rig } = game;
  let now = 0, turn = 0;
  const peak = { calls: 0, segments: 0, triangles: 0, frames: 0 };
  const step = (n, dt) => { for (let i = 0; i < n; i++) game.update(dt, now += dt); };
  renderer.setAnimationLoop(null);
  document.querySelector('button').click();
  step(90, 1 / 60);
  game.wide = true;
  rig.thirdPerson = (dt, nimbus) => rig.follow(dt, nimbus, 0);
  const settle = rig.update.bind(rig);
  rig.update = (dt) => { settle(dt); camera.rotateY(turn); camera.updateMatrixWorld(); };
  info.autoReset = false;
  while (game.mode === 'ascent' && peak.frames < 6000) {
    for (turn of [-0.7, 0, 0.7]) {
      step(1, 1 / 600);
      Object.assign(camera, { fov: 100, aspect: 1 }).updateProjectionMatrix();
      info.reset();
      renderer.render(engine.scene, camera);
      peak.calls = Math.max(peak.calls, info.render.calls * 2);
      peak.segments = Math.max(peak.segments, (info.render.segments ?? info.render.calls) * 2);
      peak.triangles = Math.max(peak.triangles, info.render.triangles * 2);
      peak.frames++;
    }
    turn = 0;
    step(14, 1 / 60);
  }
  return peak;
};

const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
const { check, finish } = checker();
try {
  const only = process.argv.slice(2); // 可只测其中几项，例如 npm run bench -- 双眼 High
  for (const run of RUNS.filter((r) => only.every((k) => r.name.includes(k)))) {
    console.log(`\n■ ${run.name}\n  测前负载：${load()}`);
    const page = await browser.newPage({ viewport: { width: run.width ?? 640, height: run.height ?? 360 } });
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    page.on('console', (m) => { if (m.type() === 'error' || /GL_INVALID|THREE\./.test(m.text())) errors.push(m.text()); });
    const measure = async (passes, views) => {
      await page.goto(`${url}?bench&${run.query}&passes=${passes}${views ? `&views=${views.join()}` : ''}`);
      await page.waitForFunction(() => window.__bench?.done, null, { timeout: 180000 });
      return page.evaluate(() => window.__bench.results);
    };
    const rows = (await measure(ROUNDS)).map((r) => ({ ...r }));
    const config = await page.evaluate(() => window.__bench.config());
    const textures = await page.evaluate(() => window.__bench.textureMB());
    const mark = (r) => { const m = median(r.passes.map((p) => p.costP95)); r.bad = r.passes.map((p) => Math.abs(p.costP95 / m - 1) > DRIFT); };
    rows.forEach(mark);
    for (let n = 0; n < RETRIES; n++) {
      const redo = rows.flatMap((r, i) => (r.bad.filter((b) => !b).length < ROUNDS ? [i] : []));
      if (!redo.length) break;
      (await measure(1, redo)).forEach((r, k) => { rows[redo[k]].passes.push(...r.passes); mark(rows[redo[k]]); });
    }
    console.log(`  测后负载：${load()}`);
    for (const r of rows) {
      r.good = r.passes.filter((_, i) => !r.bad[i]);
      for (const k of ['cost', 'costP50', 'costP95', 'cpu']) r[k] = median(r.good.map((p) => p[k]));
      for (const k of ['calls', 'segments', 'triangles']) r[k] = Math.max(...r.passes.map((p) => p[k] ?? p.calls));
    }
    const base = /tweak=([^&]*)/.exec(run.query)?.[1] ?? '无';
    console.log(`  配置：${Object.entries(config).map((x) => x.join(' ')).join(' | ')} | BASE ${base} | 轮数 ${ROUNDS}`);
    console.table(rows.map((r) => ({
      机位: r.view, 'P50中位': +r.costP50.toFixed(2), 'P95中位': +r.costP95.toFixed(2), '均值中位': +r.cost.toFixed(2), 'CPU': +r.cpu.toFixed(2), calls: r.calls, 段数: r.segments, 三角面k: Math.round(r.triangles / 1000),
      '各轮P95（✗=无效）': r.passes.map((p, i) => p.costP95.toFixed(1) + (r.bad[i] ? '✗' : '')).join(' '),
    })));
    const worst = rows.reduce((a, r) => (r.costP95 > a.costP95 ? r : a));
    console.log(`  结果：最慢机位 ${worst.view} | P50 ${worst.costP50.toFixed(2)} ms | P95 ${worst.costP95.toFixed(2)} ms`);
    const max = (k) => Math.max(...rows.map((r) => r[k]));
    if (!run.floor) {
      const thin = rows.filter((r) => r.good.length < ENOUGH).map((r) => r.view);
      check(`每个机位有效轮 ≥ ${ENOUGH}`, !thin.length, thin.join('、'));
      check('各机位 P95 帧时间 ≤ 11.1 ms', max('costP95') <= BUDGET.frame, `最差 ${max('costP95').toFixed(2)} ms`);
      check('CPU ≤ 4 ms', max('cpu') <= BUDGET.cpu, `最差 ${max('cpu').toFixed(2)} ms`);
      check(`draw call ≤ ${BUDGET.calls}`, max('calls') > 0 && max('calls') <= BUDGET.calls, `最多 ${max('calls')}（${max('segments')} 段）`);
      check(`三角面 ≤ ${BUDGET.triangles / 10000} 万`, max('triangles') > 0 && max('triangles') <= BUDGET.triangles, `最多 ${(max('triangles') / 1000).toFixed(0)}k`);
      console.log(`  纹理显存 ${textures.toFixed(1)} MB（只报告：头显显存就是内存，容量不是瓶颈，压缩格式已控制住带宽）`);
    }
    check('无异常', errors.length === 0, errors.join(' | ').slice(0, 300));
    await page.close();
  }
  for (const tier of ['high', 'medium', 'low'].filter((t) => only.every((k) => `头显升空 ${t}`.includes(k)))) {
    const page = await browser.newPage({ viewport: { width: 640, height: 640 } });
    await page.goto(`${url}?debug&quality=${tier}${tier === 'high' ? '&tweak=post:0' : ''}`);
    await page.waitForFunction(() => window.__game, null, { timeout: 60000 });
    const peak = await page.evaluate(ascentPeak);
    console.log(`\n■ 头显升空 ${tier}（第三人称，含小悟空与阴影，双眼合计，只计数不计时，${peak.frames} 帧）`);
    check(`draw call ≤ ${BUDGET.calls}`, peak.frames > 300 && peak.calls <= BUDGET.calls, `最多 ${peak.calls}（${peak.segments} 段）`);
    check(`三角面 ≤ ${BUDGET.triangles / 10000} 万`, peak.frames > 300 && peak.triangles <= BUDGET.triangles, `最多 ${(peak.triangles / 1000).toFixed(0)}k`);
    await page.close();
  }
} finally {
  await close();
}
finish();
