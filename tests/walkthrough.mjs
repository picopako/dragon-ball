// 真实浏览器走查：用系统 Chrome 打开 dist/，按玩家动线逐段验证并截图到 tests/shots/。
// 用法: npm run build && npm test      （可用 CHROME=/path/to/chrome 指定浏览器）
import { mkdir } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { preview } from 'vite';

const shots = new URL('./shots/', import.meta.url).pathname;
await mkdir(shots, { recursive: true });
const server = await preview({ preview: { port: 4199, strictPort: false, host: '127.0.0.1' }, logLevel: 'error' });
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({
  ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }),
  headless: true,
  args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist', '--mute-audio'],
});
let failed = 0;
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail === '' ? '' : `  (${detail})`}`);
};

try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || /THREE\./.test(m.text())) errors.push(m.text()); });
  page.on('pageerror', (e) => errors.push(e.message));
  const t0 = Date.now();
  await page.goto(`${url}?debug&quality=high`);
  await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
  console.log(`加载用时 ${Date.now() - t0} ms；GPU: ${await page.evaluate(() => {
    const gl = window.__game.engine.renderer.getContext();
    return gl.getParameter(gl.getExtension('WEBGL_debug_renderer_info').UNMASKED_RENDERER_WEBGL);
  })}`);

  // 接管主循环，按固定步长推进，结果与机器性能无关
  await page.evaluate(() => {
    const { engine, game, input } = window.__game;
    engine.renderer.setAnimationLoop(null);
    let clock = 0;
    const t = (window.__t = {
      step(seconds, until) {
        for (let i = 0; i < seconds * 60; i++) {
          game.update(1 / 60, (clock += 1 / 60));
          if (until?.()) return i / 60;
        }
        return -1;
      },
      draw() {
        engine.renderer.info.reset();
        engine.renderer.render(engine.scene, engine.camera);
        const r = engine.renderer.info.render;
        return { calls: r.calls, tris: r.triangles };
      },
      /** 朝世界坐标 (x, z) 走过去；返回剩余水平距离。 */
      walkTo(x, z, seconds = 20, stop = 0.6) {
        const left = () => Math.hypot(x - game.walker.feet.x, z - game.walker.feet.z);
        input.press('KeyW', true);
        t.step(seconds, () => {
          const f = game.walker.feet;
          game.walker.yaw = Math.atan2(-(x - f.x), -(z - f.z));
          return left() < stop || !!game.flash || game.mode !== 'walk';
        });
        input.press('KeyW', false);
        t.step(0.3);
        return +left().toFixed(2);
      },
      at: () => game.player.toArray().map((v) => +v.toFixed(2)),
    });
  });
  const run = (fn, arg) => page.evaluate(fn, arg);
  const shot = async (name) => {
    const info = await run(() => window.__t.draw());
    await page.screenshot({ path: `${shots}${name}.png` });
    console.log(`      截图 ${name}  draw calls ${info.calls}, ${(info.tris / 1000).toFixed(0)}k 三角形`);
    return info;
  };

  await run(() => window.__t.step(1));
  await shot('01-title');
  await page.click('.start');
  await page.waitForTimeout(900); // 等标题的 CSS 淡出结束

  // 阶段一：升空
  await run(() => window.__t.step(3));
  await shot('02-takeoff');
  check('起飞为第三人称且小悟空可见', await run(() => window.__game.game.mode === 'ascent' && window.__game.game.nimbus.rider.root.visible));
  const clip = await run(() => {
    const { game, world } = window.__game;
    const c = game.ascent.curve;
    let hits = 0;
    const p = game.nimbus.position.clone();
    for (let i = 6; i < 985; i++) {
      c.getPointAt(i / 1000, p);
      const s = game.nimbus.hull.clone();
      s.center.copy(p);
      s.radius = 2;
      if (world.pushSphere(s)) hits++;
    }
    return hits;
  });
  check('升空航线不与模型相交', clip === 0, `${clip} 处`);
  for (const [name, u] of [['03-spiral', 0.27], ['04-korin-pass', 0.425], ['05-cloud', 0.59], ['06-panorama', 0.88]]) {
    await run((u) => window.__t.step(60, () => window.__game.game.ascent.progress >= u), u);
    await shot(name);
  }
  await run(() => window.__t.step(60, () => window.__game.game.mode === 'walk'));
  check('抵达后切换为步行', await run(() => window.__game.game.mode === 'walk'));
  await run(() => window.__t.step(1));
  await shot('07-transition');
  await run(() => window.__t.step(3));
  check('过渡完成后为第一人称', await run(() => {
    const { game, engine } = window.__game;
    return game.rig.progress === 1 && !game.nimbus.rider.root.visible && Math.abs(engine.camera.position.y - game.walker.feet.y - 1.6) < 0.1;
  }));
  await shot('08-landing');

  // 神殿步行
  let d = await run(() => window.__t.walkTo(0, 2.5));
  let at = await run(() => window.__t.at());
  check('沿中轴走上主广场', d < 1 && Math.abs(at[1] - 601.2) < 0.1, `${at}`);
  await run(() => { window.__t.walkTo(-1, -1); window.__game.input.trigger('interact'); window.__t.step(0.2); window.__game.game.walker.yaw = 0.83; window.__t.step(0.1); });
  check('可与天神对话', await run(() => window.__game.hud.isDone('kami') && !document.querySelector('.talk').hidden));
  await shot('09-kami');
  d = await run(() => window.__t.walkTo(0, -28, 15));
  at = await run(() => window.__t.at());
  check('走进主殿', d < 1 && Math.abs(at[1] - 602.43) < 0.12, `${at}`);
  await run(() => { window.__game.game.walker.pitch = 0.25; window.__t.step(0.1); });
  await shot('10-palace-hall');
  await run(() => { window.__game.game.walker.pitch = 0; window.__t.walkTo(0, -5, 15); });
  // 配殿
  await run(() => { window.__t.walkTo(17, -1, 10); window.__t.walkTo(23, -3, 10); window.__t.walkTo(22.5, -12.6, 10, 0.3); });
  d = await run(() => window.__t.walkTo(30, -19, 12, 1));
  at = await run(() => window.__t.at());
  check('走进东配殿', d < 1.5 && Math.abs(at[1] - 601.65) < 0.12, `${at}`);
  await shot('11-annex');
  await run(() => { window.__t.walkTo(22.5, -12.6, 10); window.__t.walkTo(23, -3, 10); window.__t.walkTo(14, 3, 10); window.__t.walkTo(14, 9, 10); });
  await run(() => { window.__game.game.walker.yaw = -Math.PI / 2; window.__t.step(0.1); });
  await shot('12-chamber-outside');
  // 精神时间屋
  await run(() => window.__t.walkTo(25.5, 9, 10));
  at = await run(() => window.__t.at());
  check('走进精神与时间的房子门厅', Math.hypot(at[0] - 26, at[2] - 9) < 3, `${at}`);
  await shot('13-chamber-hall');
  await run(() => { window.__t.walkTo(31.5, 9, 8, 0.1); window.__t.step(2); });
  check('穿过光门进入纯白空间', await run(() => window.__game.game.inVoid && window.__game.hud.isDone('chamber')));
  await shot('14-void-inside');
  await run(() => { const o = 8000; window.__t.walkTo(o, 5, 12); });
  at = await run(() => window.__t.at());
  check('可走出起居殿到方砖地面', at[2] > 4 && Math.abs(at[1]) < 0.1, `${at}`);
  await run(() => { window.__t.walkTo(8007, 24, 12); window.__game.game.walker.yaw = 0.25; window.__t.step(0.2); });
  await shot('15-void-outside');
  await run(() => { window.__game.game.walker.yaw = Math.PI; window.__t.step(0.2); });
  await shot('16-void-emptiness');
  await run(() => { window.__t.walkTo(8000, 8, 15); window.__t.walkTo(8000, -12.4, 15, 0.1); window.__t.step(2); });
  check('经光门返回神殿', await run(() => !window.__game.game.inVoid && Math.abs(window.__game.game.player.y - 601.5) < 0.2));

  // 栏杆
  await run(() => { window.__t.walkTo(14, 9, 10); window.__t.walkTo(5, 40, 14); window.__t.walkTo(3, 70, 14); });
  at = await run(() => window.__t.at());
  check('栏杆挡住玩家', Math.hypot(at[0], at[2]) < 60.6 && Math.abs(at[1] - 600) < 0.1, `r=${Math.hypot(at[0], at[2]).toFixed(1)}`);

  // 召唤与骑乘
  await run(() => { window.__game.input.trigger('nimbus'); window.__t.step(0.6); });
  await shot('17-summon');
  await run(() => window.__t.step(1.5));
  check('召唤后进入第一人称骑乘', await run(() => window.__game.game.mode === 'ride' && window.__game.game.firstPersonRide));
  await run(() => {
    const { input, game } = window.__game;
    game.nimbus.yaw = Math.PI; game.nimbus.pitch = 0.35;
    input.press('KeyW', true); window.__t.step(5); input.press('KeyW', false);
    game.nimbus.yaw = 0; game.nimbus.pitch = -0.5; window.__t.step(1.5);
  });
  check('可从高空俯瞰神殿', await run(() => window.__game.hud.isDone('overlook')), `${await run(() => window.__t.at())}`);
  await shot('18-overlook');
  await run(() => { window.__game.input.trigger('view'); window.__t.step(2); });
  await shot('19-overlook-third');
  // 高速撞向主殿：不得穿模
  await run(() => {
    const { input, game } = window.__game;
    game.nimbus.position.set(0, 608, 40); game.nimbus.velocity.set(0, 0, 0); game.nimbus.yaw = 0.12; game.nimbus.pitch = 0;
    input.press('KeyW', true); input.press('ShiftLeft', true); window.__t.step(3);
    input.press('KeyW', false); input.press('ShiftLeft', false);
  });
  at = await run(() => window.__t.at());
  check('全速冲撞主殿不穿透', !(Math.hypot(at[0], at[2] + 27) < 10.5 && at[1] < 611), `${at}`);

  // 下潜
  const mist = await run(() => {
    const { input, game } = window.__game;
    game.nimbus.position.set(60, 600, 90); game.nimbus.velocity.set(0, 0, 0);
    game.nimbus.yaw = Math.atan2(60, 90); game.nimbus.pitch = -1.2;
    input.press('KeyW', true);
    let max = 0;
    window.__t.step(30, () => {
      max = Math.max(max, +document.querySelector('.mist').style.opacity);
      return game.nimbus.position.y < 312;
    });
    input.press('KeyW', false);
    window.__t.step(1.5);
    return max;
  });
  check('穿云时出现白雾', mist > 0.5 && mist < 0.95, `峰值 ${mist}`);
  check('穿过云海抵达卡林塔高度', await run(() => window.__game.hud.isDone('dive')), `${await run(() => window.__t.at())}`);
  await run(() => {
    const { game } = window.__game;
    if (!game.firstPersonRide) window.__game.input.trigger('view');
    game.nimbus.position.set(9, 303, 22); game.nimbus.velocity.set(0, 0, 0);
    game.nimbus.yaw = Math.atan2(9 - 1.5, 22 - 5.4); game.nimbus.pitch = -0.12; window.__t.step(2);
  });
  await shot('20-korin-approach');
  await run(() => {
    const { game, input } = window.__game;
    input.press('KeyW', true);
    window.__t.step(6, () => Math.hypot(game.nimbus.position.x, game.nimbus.position.z) < 9.2);
    input.press('KeyW', false); window.__t.step(1.2);
    input.trigger('nimbus'); window.__t.step(2);
  });
  at = await run(() => window.__t.at());
  check('降落在观景台', await run(() => window.__game.game.mode === 'walk') && Math.abs(at[1] - 300) < 0.1, `${at}`);
  await run(() => {
    window.__t.walkTo(1.9, 7.6, 8);
    const { game, input, world } = window.__game;
    const k = world.korin.root.position, f = game.walker.feet;
    game.walker.yaw = Math.atan2(f.x - k.x, f.z - k.z); game.walker.pitch = -0.2;
    input.trigger('interact'); window.__t.step(1);
  });
  check('与卡林仙人对话', await run(() => window.__game.hud.isDone('korin') && document.querySelector('.talk b').textContent === '卡林仙人'));
  await shot('21-korin-talk');
  check('六个目标全部完成', await run(() => document.querySelectorAll('.goals li.done').length === 6));
  // 塔底
  await run(() => {
    const { game } = window.__game;
    game.input.trigger('nimbus'); window.__t.step(2);
    game.nimbus.position.set(-4, 5, 52); game.nimbus.yaw = 0; game.nimbus.pitch = 0.3; window.__t.step(1);
  });
  await shot('22-sanctuary');

  // 坠落救援
  await run(() => {
    const { game } = window.__game;
    game.land(game.walker.feet.set(70, 600, 0), 0, 0.1);
    window.__t.step(4);
  });
  check('坠落时筋斗云接住玩家', await run(() => window.__game.game.mode === 'ride'), `${await run(() => window.__t.at())}`);

  // 实时帧率（真实主循环，全景视角）
  const fps = await run(async () => {
    const { engine, game } = window.__game;
    game.nimbus.position.set(0, 650, 120); game.nimbus.velocity.set(0, 0, 0); game.nimbus.yaw = 0; game.nimbus.pitch = -0.35;
    window.__t.step(0.5);
    const gl = engine.renderer.getContext(), px = new Uint8Array(4);
    const t = performance.now();
    for (let i = 0; i < 90; i++) {
      game.update(1 / 60, i / 60);
      engine.renderer.render(engine.scene, engine.camera);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); // 强制等待 GPU 完成
    }
    return 90000 / (performance.now() - t);
  });
  check('全景视角帧率 ≥ 45', fps >= 45, `${fps.toFixed(0)} fps，含 GPU 等待`);
  check('控制台无错误', errors.length === 0, errors.slice(0, 5).join(' | ').slice(0, 900));

  // 普通用户路径：不带 debug，真实主循环 + 真实键盘与 PointerLock
  const user = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  user.on('pageerror', (e) => errors.push(e.message));
  await user.goto(url);
  await user.click('.start:not([disabled])');
  await user.waitForTimeout(900);
  const altitude = () => user.evaluate(() => +document.querySelector('.meter strong').textContent);
  check('点击开始后锁定鼠标', await user.evaluate(() => document.pointerLockElement?.id === 'view'));
  await user.keyboard.down('ShiftLeft');
  await user.waitForTimeout(3500);
  await user.keyboard.up('ShiftLeft');
  const climbed = await altitude();
  check('实时循环下筋斗云在上升', climbed > 25, `${climbed} 米`);
  await user.keyboard.press('Enter');
  await user.waitForFunction(() => document.querySelector('[data-goal=arrive]').classList.contains('done'), null, { timeout: 40000 });
  await user.waitForTimeout(3000);
  await user.keyboard.down('KeyW');
  await user.waitForTimeout(2600);
  await user.keyboard.up('KeyW');
  check('降落后可用键盘走上台阶', (await altitude()) === 601, `${await altitude()} 米`);
  check('实时运行无异常', errors.length === 0, errors.join(' | ').slice(0, 400));
  await user.close();

  // 触屏降级
  const phone = await browser.newContext({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });
  const mobile = await phone.newPage();
  await mobile.goto(`${url}?debug`);
  await mobile.waitForFunction(() => window.__game, null, { timeout: 30000 });
  await mobile.tap('.start');
  await mobile.waitForFunction(() => window.__game.game.mode === 'ascent', null, { timeout: 15000 });
  await mobile.waitForTimeout(1200);
  check('触屏端可启动并显示按钮', await mobile.evaluate(() => !document.querySelector('.pad').hidden));
  await mobile.screenshot({ path: `${shots}23-mobile.png` });
} catch (error) {
  failed++;
  console.error(error);
} finally {
  await browser.close();
  await server.close();
}
console.log(failed ? `\n${failed} 项未通过` : '\n全部通过');
process.exit(failed ? 1 : 0);
