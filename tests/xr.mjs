// 全空间流程测试：用 iwer 模拟头显与手柄，走通进入、升空、降落、走动、交谈、骑云与退出。
// 用法: npm run build && npm run test:xr      只验证逻辑，不能代替头显真机验收。
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checker, open } from './browser.mjs';

const shots = fileURLToPath(new URL('./shots/', import.meta.url));
await mkdir(shots, { recursive: true });
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']); // 无头模式默认只有约 15 fps
const { check, finish } = checker();
try {
  const page = await browser.newPage({ viewport: { width: 1600, height: 800 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /PICO XR|THREE\./.test(m.text())) errors.push(m.text()); });
  await page.addInitScript({ path: fileURLToPath(new URL('../node_modules/iwer/build/iwer.min.js', import.meta.url)) });
  await page.addInitScript(() => {
    const device = (window.__device = new IWER.XRDevice(IWER.metaQuest3));
    device.installRuntime({ forceInstall: true });
    device.stereoEnabled = true;
    device.position.set(0, 1.6, 0);
    for (const [side, x] of [['left', -0.25], ['right', 0.25]]) {
      device.controllers[side].position.set(x, 1.3, -0.35);
      device.controllers[side].quaternion.set(0, 0, 0, 1);
    }
  });
  await page.goto(`${url}?debug&quality=high`);
  await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
  const run = (fn, arg) => page.evaluate(fn, arg);
  const wait = (fn, timeout = 15000) => page.waitForFunction(fn, null, { timeout }).then(() => true, () => false);
  /** 等待若干毫秒，且至少经过 6 帧，避免慢机器上按键落在两帧之间。 */
  const pause = (ms) => run((ms) => new Promise((done) => {
    const end = performance.now() + ms;
    let frames = 0;
    const tick = () => (++frames >= 6 && performance.now() >= end ? done() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), ms);
  /** 按住手柄输入一段时间。 */
  const hold = async (side, kind, value, ms) => {
    const set = (v) => run(([side, kind, v]) => {
      const c = window.__device.controllers[side];
      if (kind === 'stick') c.updateAxes('thumbstick', ...v);
      else c.updateButtonValue(kind, v);
    }, [side, kind, v]);
    await set(value);
    await pause(ms);
    await set(kind === 'stick' ? [0, 0] : 0);
    await pause(400); // 等惯性停下
  };

  await page.click('.pico-enter');
  check('进入全空间并自动起飞', await wait(() => window.__game.xr.active && window.__game.game.mode === 'ascent' && !window.__game.game.flash));
  await page.waitForTimeout(800);
  const eyes = await run(() => {
    const { engine, xr } = window.__game;
    const cams = engine.renderer.xr.getCamera().cameras;
    const head = xr.state.head;
    return { count: cams.length, off: head.distanceTo(engine.camera.position), calls: engine.renderer.info.render.calls, tris: engine.renderer.info.render.triangles };
  });
  check('双眼渲染', eyes.count === 2, `双眼合计 ${eyes.calls} calls, ${(eyes.tris / 1000).toFixed(0)}k 三角面`);
  check('头部与基准机位重合', eyes.off < 0.05, `${eyes.off.toFixed(3)} m`);
  await page.screenshot({ path: `${shots}xr-ascent.png` });

  await run(() => window.__game.input.trigger('skip'));
  check('跳到神殿并降落', await wait(() => window.__game.game.mode === 'walk' && !window.__game.game.flash, 25000));
  const at = () => run(() => window.__game.game.walker.feet.toArray());
  await page.waitForTimeout(400);

  let a = await at();
  await hold('left', 'stick', [0, -1], 900);
  let b = await at();
  check('左摇杆向前走', a[2] - b[2] > 2 && Math.abs(b[0] - a[0]) < 0.4, `前进 ${(a[2] - b[2]).toFixed(2)} m`);
  a = await at();
  await hold('right', 'trigger', 1, 600);
  b = await at();
  check('扳机前进', a[2] - b[2] > 1, `前进 ${(a[2] - b[2]).toFixed(2)} m`);

  a = await at();
  const drift = await run(async () => {
    const { xr } = window.__game;
    let worst = 0, last = xr.state.head.clone();
    for (let i = 1; i <= 30; i++) {
      window.__device.position.x = i * 0.02;
      for (let k = 0; k < 2; k++) await new Promise((r) => requestAnimationFrame(r));
      worst = Math.max(worst, xr.state.head.distanceTo(last));
      last = xr.state.head.clone();
    }
    return worst;
  });
  await page.waitForTimeout(200);
  b = await at();
  check('真实走动带动角色', Math.abs(b[0] - a[0] - 0.6) < 0.06, `走 0.60 m，角色移动 ${(b[0] - a[0]).toFixed(2)} m`);
  check('走动时画面不跳变', drift < 0.12, `单帧最大 ${drift.toFixed(3)} m`);

  const loop = await run(async () => {
    const { perf } = window.__game.engine;
    perf.reset();
    await new Promise((r) => setTimeout(r, 1000));
    return perf.report();
  });
  console.log(`      模拟头显循环 ${loop.fps.toFixed(0)} fps，CPU ${loop.cpu.toFixed(2)} ms，${loop.calls} calls`);
  const yaw = () => run(() => window.__game.game.walker.yaw);
  const y0 = await yaw();
  await hold('right', 'stick', [1, 0], 700);
  const turned = (await yaw()) - y0;
  check('右摇杆向右转身', turned < -0.2 && turned > -1.2, `${turned.toFixed(2)} rad`);

  await run(() => {
    const { game, world } = window.__game;
    const k = world.kami.root.position;
    game.walker.teleport(k.clone().add({ x: 0, y: 0, z: 3 }), 0);
  });
  await pause(700);
  await hold('left', 'y-button', 1, 100);
  const said = await run(() => ({ done: window.__game.hud.isDone('kami'), who: window.__game.hud.caption('')?.who, shown: window.__game.xr.caption.mesh.visible }));
  check('B/Y 与天神交谈，字幕显示在头显内', said.done && said.who === '天神' && said.shown, JSON.stringify(said));
  await page.screenshot({ path: `${shots}xr-kami.png` });

  await hold('left', 'thumbstick', 1, 100);
  check('按下摇杆召唤并骑乘', await wait(() => window.__game.game.mode === 'ride' && !window.__game.game.flash));
  const h0 = await run(() => window.__game.game.nimbus.position.y);
  await hold('right', 'stick', [0, -1], 1200);
  const h1 = await run(() => window.__game.game.nimbus.position.y);
  check('右摇杆升空', h1 - h0 > 5, `上升 ${(h1 - h0).toFixed(1)} m`);
  const lag = await run(() => {
    const { game, engine, xr } = window.__game;
    return xr.state.head.distanceTo(engine.camera.position) + Math.abs(engine.camera.position.y - game.nimbus.position.y - 1.5);
  });
  check('骑乘时视点跟随筋斗云', lag < 0.75, `${lag.toFixed(3)} m（含已走动的偏移）`);

  await run(() => window.__game.input.trigger('stats'));
  await page.waitForTimeout(700);
  check('统计面板可切换', (await run(() => window.__game.hud.showStats)) === false);

  // 注入每帧 20 ms 的间隔，降档器应逐级执行，正常帧则不动
  const steps = await run(() => {
    const { xr, engine } = window.__game;
    const { governor } = xr.state, before = { ...engine.quality.now };
    const feed = (ms, n) => { for (let i = 0; i < n; i++) governor.sample(ms); };
    governor.start(90);
    feed(11.1, 1200);
    const calm = governor.level;
    feed(20, 700);
    return { calm, level: governor.level, sheets: [before.sheets, engine.quality.now.sheets], cumulus: [before.cumulus, engine.quality.now.cumulus] };
  });
  check('持续掉帧时自动降档，正常时不降', steps.calm === 0 && steps.level >= 2 && steps.sheets[1] < steps.sheets[0], JSON.stringify(steps));

  await run(() => window.__device.activeSession.end());
  check('退出后恢复网页画面', await wait(() => !window.__game.xr.active && window.__game.engine.camera.aspect === 2));
  await page.waitForTimeout(500);
  check('控制台无错误', errors.length === 0, errors.slice(0, 4).join(' | ').slice(0, 700));
} catch (error) {
  check(String(error).slice(0, 400), false);
} finally {
  await close();
}
finish();
