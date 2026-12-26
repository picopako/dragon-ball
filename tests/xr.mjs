// 全空间完整流程与降级链测试：用 iwer 模拟头显、手柄、手势与纯注视/头瞄，
// 覆盖：进入全空间(local-floor)、6DoF 真实走动与下蹲、手柄射线选中/摇杆/侧键瞬移、
// 手势优先/捏合点击/掌心菜单、注视停留选中与地面瞬移、降级链与退出恢复。
// 用法: npm run build && npm run test:xr      只验证模拟器逻辑，不能代替头显真机验收。
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { checker, open } from './browser.mjs';

const shots = fileURLToPath(new URL('./shots/', import.meta.url));
await mkdir(shots, { recursive: true });
const { browser, url, close } = await open(['--disable-frame-rate-limit', '--disable-gpu-vsync']);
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
  const pause = (ms) => run((ms) => new Promise((done) => {
    const end = performance.now() + ms;
    let frames = 0;
    const tick = () => (++frames >= 6 && performance.now() >= end ? done() : requestAnimationFrame(tick));
    requestAnimationFrame(tick);
  }), ms);

  const hold = async (side, kind, value, ms) => {
    const set = (v) => run(([side, kind, v]) => {
      const c = window.__device.controllers[side];
      if (kind === 'stick') c.updateAxes('thumbstick', ...v);
      else c.updateButtonValue(kind, v);
    }, [side, kind, v]);
    await set(value);
    await pause(ms);
    await set(kind === 'stick' ? [0, 0] : 0);
    await pause(350);
  };

  // 1. 主标题页显眼入口：在支持 XR 的设备上点击主按钮「筋斗云！」应优先进入全空间（不锁鼠标），并弹出 3D 欢迎面板
  const entryInfo = await run(() => ({
    hasPrimaryXR: !!document.querySelector('.xr-primary .pico-enter'),
    noteText: document.querySelector('[data-el="note"]')?.textContent ?? '',
    hasDesktopFallback: !document.querySelector('[data-el="desktopStart"]')?.hidden,
  }));
  check('标题页主操作区显示「进入全空间」且文案动态适配', entryInfo.hasPrimaryXR && !entryInfo.noteText.includes('将锁定鼠标') && entryInfo.hasDesktopFallback, JSON.stringify(entryInfo));

  await page.click('[data-el="start"]');
  check('XR 设备点击主按钮「筋斗云！」直接进入全空间并弹出 3D 欢迎面板', await wait(() => window.__game.xr.active && window.__game.xr.choosing && window.__game.xr.state.menu));
  await pause(450);

  const sessionInfo = await run(() => {
    const { engine, xr } = window.__game;
    const cams = engine.renderer.xr.getCamera().cameras;
    const head = xr.state.head;
    const hudHidden = document.querySelector('#hud').hidden;
    const pointerLocked = !!document.pointerLockElement;
    return {
      refType: xr.state.referenceSpaceType,
      hudHidden,
      pointerLocked,
      count: cams.length,
      off: head.distanceTo(engine.camera.position),
      calls: engine.renderer.info.render.calls,
      tris: engine.renderer.info.render.triangles,
    };
  });
  check('使用 local-floor 参考空间', sessionInfo.refType === 'local-floor', sessionInfo.refType);
  check('进入全空间后隐藏 2D 键鼠 HUD 且未锁鼠标', sessionInfo.hudHidden === true && sessionInfo.pointerLocked === false);
  check('双眼渲染', sessionInfo.count === 2, `双眼合计 ${sessionInfo.calls} calls, ${(sessionInfo.tris / 1000).toFixed(0)}k 三角面`);
  check('头部与基准机位重合', sessionInfo.off < 0.05, `${sessionInfo.off.toFixed(3)} m`);
  await page.screenshot({ path: `${shots}xr-welcome.png` });

  // 在 3D 欢迎面板用手柄指向左侧「筋斗云启程」卡片并按扳机确认
  await run(() => {
    // 面板在 z=-1.35，左卡片中心在 x≈-0.255m；从 controller(0.25,1.3,-0.35) 指向 (-0.25, 1.55, -1.35)
    const dx = -0.25 - 0.25, dy = 1.58 - 1.3, dz = -1.35 - (-0.35);
    const len = Math.hypot(dx, dy, dz);
    const dir = [dx / len, dy / len, dz / len];
    // 求从 (0,0,-1) 到 dir 的旋转四元数
    const yaw = Math.atan2(-dir[0], -dir[2]);
    const pitch = Math.asin(dir[1]);
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    // YXZ: q = qy * qx
    window.__device.controllers.right.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp);
  });
  await pause(300);
  await hold('right', 'trigger', 1, 140);
  check('3D 欢迎面板手柄扳机选中「筋斗云启程」进入升空', await wait(() => !window.__game.xr.choosing && window.__game.game.mode === 'ascent' && !window.__game.game.flash, 15000));
  await run(() => { window.__device.controllers.right.quaternion.set(0, 0, 0, 1); });
  await pause(400);
  await page.screenshot({ path: `${shots}xr-ascent.png` });

  // 2. 跳到天神殿并降落
  await run(() => window.__game.input.trigger('skip'));
  check('跳到神殿并降落', await wait(() => window.__game.game.mode === 'walk' && !window.__game.game.flash, 25000));
  const at = () => run(() => window.__game.game.walker.feet.toArray());
  await pause(350);

  // 3. 6DoF 真实走动 + local-floor 蹲起高度
  const standH = await run(() => window.__game.game.walker.eyeHeight);
  await run(() => { window.__device.position.y = 1.05; });
  await pause(250);
  const crouchH = await run(() => window.__game.game.walker.eyeHeight);
  await run(() => { window.__device.position.y = 1.6; });
  await pause(250);
  check('local-floor 真实下蹲高度同步', standH > 1.5 && crouchH < 1.15, `站立 ${standH.toFixed(2)} m → 下蹲 ${crouchH.toFixed(2)} m`);

  let a = await at();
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
  await pause(200);
  let b = await at();
  check('真实走动带动角色（带地面碰撞）', Math.abs(b[0] - a[0] - 0.6) < 0.08, `走 0.60 m，角色移动 ${(b[0] - a[0]).toFixed(2)} m`);
  check('走动时画面不跳变', drift < 0.12, `单帧最大 ${drift.toFixed(3)} m`);

  // 复位设备 x，便于后续瞄准计算
  await run(() => { window.__device.position.set(0, 1.6, 0); });
  await pause(200);

  // 4. 手柄：左摇杆行走、右摇杆转身、侧键地面瞬移、扳机射线选中 NPC 与精神时光屋光门
  a = await at();
  await hold('left', 'stick', [0, -1], 800);
  b = await at();
  check('手柄左摇杆向前走', a[2] - b[2] > 1.8 && Math.abs(b[0] - a[0]) < 0.6, `前进 ${(a[2] - b[2]).toFixed(2)} m`);

  const y0 = await run(() => window.__game.game.walker.yaw);
  await hold('right', 'stick', [1, 0], 600);
  const turned = (await run(() => window.__game.game.walker.yaw)) - y0;
  check('手柄右摇杆向右转身', turned < -0.15 && turned > -1.4, `${turned.toFixed(2)} rad`);

  // 手柄侧键（squeeze）瞄准地面瞬移
  await run(() => {
    const { game } = window.__game;
    game.walker.teleport({ x: 0, y: 600, z: 36 }, 0);
    // 右手柄向下俯角约 22° 指向前方神殿广场地面
    const q = new Float32Array([-Math.sin(0.19), 0, 0, Math.cos(0.19)]);
    window.__device.controllers.right.position.set(0.2, 1.35, -0.35);
    window.__device.controllers.right.quaternion.set(q[0], q[1], q[2], q[3]);
  });
  await pause(300);
  a = await at();
  await hold('right', 'squeeze', 1, 350);
  b = await at();
  const tpDist = Math.hypot(b[0] - a[0], b[2] - a[2]);
  check('手柄侧键地面瞬移移动', tpDist > 1.8, `瞬移距离 ${tpDist.toFixed(2)} m`);

  // 手柄扳机选中可交互物：指向天神按扳机交谈
  await run(() => {
    const { game, world } = window.__game;
    const k = world.kami.root.position;
    game.walker.teleport(k.clone().add({ x: 0, y: 0, z: 4.5 }), 0);
    window.__device.controllers.right.position.set(0, 1.35, -0.35);
    window.__device.controllers.right.quaternion.set(0, 0, 0, 1);
  });
  await pause(450);
  const aimedKami = await run(() => window.__game.xr.interact.aimed?.id);
  await hold('right', 'trigger', 1, 140);
  const talkedByTrigger = await run(() => ({
    aimed: window.__game.xr.interact.aimed?.id,
    done: window.__game.hud.isDone('kami'),
    who: window.__game.hud.caption('')?.who,
    shown: window.__game.xr.caption.mesh.visible,
  }));
  check('手柄射线指向天神并按扳机选中交谈', aimedKami === 'npc:kami' && talkedByTrigger.done && talkedByTrigger.who === '天神' && talkedByTrigger.shown, JSON.stringify(talkedByTrigger));
  await page.screenshot({ path: `${shots}xr-kami.png` });

  // 手柄射线指向精神时光屋光门并按扳机进入
  await run(() => {
    const { game, world } = window.__game;
    const p = world.anchors.portal.position;
    game.walker.teleport(p.clone().add({ x: 0, y: 0, z: 5.0 }), 0);
    window.__device.controllers.right.position.set(0, 1.4, -0.35);
    window.__device.controllers.right.quaternion.set(0, 0, 0, 1);
  });
  await pause(450);
  const aimedPortal = await run(() => window.__game.xr.interact.aimed?.id);
  await hold('right', 'trigger', 1, 140);
  const enteredVoid = await wait(() => window.__game.game.inVoid && !window.__game.game.flash, 12000);
  check('手柄射线指向精神时光屋光门并按扳机进入', aimedPortal === 'portal:enter' && enteredVoid, `aimed=${aimedPortal}, inVoid=${enteredVoid}`);
  // 返回神殿广场
  await run(() => window.__game.game.triggerPortal());
  await wait(() => !window.__game.game.inVoid && !window.__game.game.flash, 12000);
  await pause(300);

  // 手柄按下摇杆召唤并骑乘筋斗云
  await hold('left', 'thumbstick', 1, 120);
  check('手柄按下摇杆召唤并骑乘筋斗云', await wait(() => window.__game.game.mode === 'ride' && !window.__game.game.flash));
  const h0 = await run(() => window.__game.game.nimbus.position.y);
  await hold('right', 'stick', [0, -1], 900);
  const h1 = await run(() => window.__game.game.nimbus.position.y);
  check('骑乘时右摇杆升空', h1 - h0 > 4, `上升 ${(h1 - h0).toFixed(1)} m`);
  // 回到地面步行模式用于测试手势与注视
  await run(() => {
    const { game } = window.__game;
    game.walker.teleport({ x: 0, y: 600, z: 36 }, 0);
    game.mode = 'walk';
    game.nimbus.root.visible = false;
    game.rig.cut();
  });
  await pause(350);

  // 5. 手势模式（优先于手柄）：捏合点击 + 掌心菜单
  await run(() => {
    const d = window.__device;
    d.primaryInputMode = 'hand';
    d.hands.left.connected = true;
    d.hands.right.connected = true;
    d.hands.left.position.set(-0.22, 1.32, -0.36);
    d.hands.right.position.set(0.22, 1.32, -0.36);
    d.hands.left.quaternion.set(0, 0, 0, 1);
    d.hands.right.quaternion.set(0, 0, 0, 1);
    d.hands.left.setPinchValueImmediate(0);
    d.hands.right.setPinchValueImmediate(0);
    d.quaternion.set(0, 0, 0, 1);
    // 站在天神前方 4.5 m
    const k = window.__game.world.kami.root.position;
    window.__game.game.walker.teleport(k.clone().add({ x: 0, y: 0, z: 4.5 }), 0);
  });
  await pause(450);
  const handMode = await run(() => ({ inputMode: window.__game.xr.inputMode, handTracked: window.__game.xr.state.handTracked }));
  check('手势追踪可用时优先切换为手势模式', handMode.inputMode === 'hand' && handMode.handTracked, JSON.stringify(handMode));

  // 右手捏合 = 点击选中天神推进对话
  const beforeTalk = await run(() => window.__game.hud.caption('')?.line ?? '');
  await run(() => { window.__device.hands.right.setPinchValueImmediate(1); });
  await pause(200);
  await run(() => { window.__device.hands.right.setPinchValueImmediate(0); });
  await pause(250);
  const afterPinchTalk = await run(() => ({ line: window.__game.hud.caption('')?.line ?? '', who: window.__game.hud.caption('')?.who ?? '' }));
  check('手势捏合触发点击选中交谈', afterPinchTalk.who === '天神' && afterPinchTalk.line !== beforeTalk, JSON.stringify(afterPinchTalk));

  // 掌心朝上悬停 1 秒召唤掌心菜单
  await run(() => {
    const d = window.__device;
    // 左手绕 Z 轴翻转 180° 使掌心朝上（默认 iwer 手掌朝下），放在眼前正前方
    d.hands.left.position.set(-0.12, 1.36, -0.36);
    d.hands.left.quaternion.set(0, 0, 1, 0);
    d.hands.right.connected = false;
  });
  const palmOpened = await wait(() => window.__game.xr.state.menu === true, 3500);
  check('掌心朝上悬停 1 秒召唤掌心菜单', palmOpened);
  await run(() => {
    const d = window.__device;
    d.hands.left.quaternion.set(0, 0, 0, 1);
    d.hands.left.connected = false;
    d.hands.right.connected = false;
    d.controllers.left.connected = false;
    d.controllers.right.connected = false;
    // 移开视线关闭菜单
    d.quaternion.set(0, Math.sin(0.8), 0, Math.cos(0.8));
  });
  await wait(() => window.__game.xr.state.menu === false, 3000);
  await run(() => { window.__device.quaternion.set(0, 0, 0, 1); });
  await pause(300);

  // 6. 注视 / 头瞄兜底（无手势、无手柄）：视线停留选中 + 地面注视瞬移
  const gazeMode = await run(() => window.__game.xr.inputMode);
  check('无手势无手柄时自动降级到注视/头瞄模式', gazeMode === 'head' || gazeMode === 'gaze', gazeMode);

  // 视线直视天神 1 秒触发交谈
  await run(() => {
    const { game, world } = window.__game;
    game.endTalk?.();
    const k = world.kami.root.position;
    game.walker.teleport(k.clone().add({ x: 0, y: 0, z: 4.5 }), 0);
    window.__device.quaternion.set(0, 0, 0, 1);
  });
  await pause(200);
  const gazeTalkBefore = await run(() => window.__game.hud.caption('')?.line ?? '');
  await pause(1300);
  const gazeTalkAfter = await run(() => ({ who: window.__game.hud.caption('')?.who ?? '', line: window.__game.hud.caption('')?.line ?? '' }));
  check('注视停留 1 秒选中天神触发交谈', gazeTalkAfter.who === '天神' && gazeTalkAfter.line !== gazeTalkBefore, JSON.stringify(gazeTalkAfter));

  // 视线低头看向神殿广场地面 1.2 秒触发舒适瞬移
  await run(() => {
    window.__game.game.walker.teleport({ x: 0, y: 600, z: 36 }, 0);
    // 头部下倾约 24° 看向前方地面
    window.__device.quaternion.set(-Math.sin(0.21), 0, 0, Math.cos(0.21));
  });
  await pause(200);
  a = await at();
  await pause(1450);
  b = await at();
  const gazeTpDist = Math.hypot(b[0] - a[0], b[2] - a[2]);
  check('注视地面停留自动瞬移（无手柄可漫游神殿）', gazeTpDist > 1.8, `注视瞬移 ${gazeTpDist.toFixed(2)} m`);

  // 视线看向右下角徽记 1 秒打开控制面（注视兜底菜单）
  await run(() => {
    const len = Math.hypot(0.87, -0.56, -1.26);
    const dx = 0.87 / len, dy = -0.56 / len, dz = -1.26 / len;
    const yaw = Math.atan2(-dx, -dz);
    const pitch = Math.asin(dy);
    const cy = Math.cos(yaw / 2), sy = Math.sin(yaw / 2);
    const cp = Math.cos(pitch / 2), sp = Math.sin(pitch / 2);
    window.__device.quaternion.set(cy * sp, sy * cp, -sy * sp, cy * cp);
  });
  const gazeMenuOpened = await wait(() => window.__game.xr.state.menu === true, 3000);
  check('注视右下角徽记 1 秒打开控制面', gazeMenuOpened);

  // 7. 头显降档：持续喂迟到的帧，参数必须真的变，刷新率与分辨率不许动，到底后停住
  const fall = await run(async () => {
    const { xr, engine, world } = window.__game, { quality, renderer } = engine, gl = renderer.getContext();
    const session = renderer.xr.getSession(), steps = [], real = engine.onXRFrame;
    engine.onXRFrame = () => {};
    const hall = () => { let g = 0; world.outdoors.traverse((o) => { if (o.name === 'lookout_plaster') g = o.geometry.index.count / 3; }); return g; };
    const used = () => { let map = false; world.outdoors.traverse((o) => { if (o.name === 'lookout_plaster') map = !!o.material.map; }); return map; };
    const snap = () => ({
      label: quality.describe(true), tier: quality.actual(true), hz: session.frameRate, scale: quality.now.scale,
      shadow: renderer.shadowMap.enabled ? world.sky.sun.shadow.mapSize.x : 0, light: !!engine.scene.environment, map: used(), hall: hall(),
      toast: document.querySelector('[data-el=toast]').textContent,
    });
    steps.push(snap());
    for (let k = 0; k < 4; k++) {
      const was = xr.level;
      for (let i = 0; i < 1500 && xr.level === was; i++) xr.watch(24, false);
      if (xr.level === was) break;
      await new Promise((r) => setTimeout(r, 1600));
      steps.push(snap());
    }
    engine.onXRFrame = real;
    return { steps, error: gl.getError() };
  });
  const [s0, s1, s2, s3] = fall.steps;
  console.log(fall.steps.map((x) => `      ${JSON.stringify(x)}`).join('\n'));
  check('降档第 1 级：关环境光、阴影 2048 → 1024', s0.light && !s1.light && s0.shadow === 2048 && s1.shadow === 1024 && s1.map);
  check('降档第 2 级：关阴影、换简化材质与低模', s2.shadow === 0 && !s2.map && s2.hall < s0.hall * 0.45, `主体 ${s0.hall} → ${s2.hall} 面（单眼）`);
  check('到底后如实提示并停住', fall.steps.length === 4 && s3.toast.includes('已到最低画质'), s3?.toast);
  check('降档全程不动刷新率与分辨率', fall.steps.every((x) => x.hz === s0.hz && x.scale === s0.scale), fall.steps.map((x) => `${x.hz} Hz / ${x.scale}`).join('，'));
  check('分辨率仍是 High 时不显示成 Low', fall.steps.every((x) => x.tier === 'high'), s3.label);

  check('换材质与低模后 WebGL 无错误', fall.error === 0, `getError ${fall.error}`);

  // 8. 退出全空间恢复桌面键鼠模式
  await run(() => { window.__device.quaternion.set(0, 0, 0, 1); });
  await run(() => window.__device.activeSession.end());
  check('退出后恢复网页画面与 2D HUD', await wait(() => !window.__game.xr.active && !document.querySelector('#hud').hidden && window.__game.engine.camera.aspect === 2));
  await pause(400);
  const next = await run(() => window.__game.engine.quality.now.scale);
  check('再次进入时才用低一档的分辨率', s0.scale === 0.85 && next === 0.72, `${s0.scale} → ${next}`);

  // 9. 自动画质记住头显里降到的档位；玩家重新选择后忘掉
  const pico = await browser.newContext({ userAgent: 'Mozilla/5.0 (Linux; Android 14; PICO Space Pro) AppleWebKit/537.36 Chrome/132 Mobile VR Safari/537.36', viewport: { width: 1000, height: 600 }, isMobile: true, hasTouch: true });
  const auto = await pico.newPage();
  auto.on('pageerror', (e) => errors.push(e.message));
  const seen = [];
  for (const step of ['remember', 'forget', 'done']) {
    await auto.goto(`${url}?debug`);
    await auto.waitForFunction(() => window.__game, null, { timeout: 30000 });
    seen.push(await auto.evaluate((step) => {
      const { quality, renderer } = window.__game.engine, { tier, now } = quality;
      if (step === 'remember') quality.remember('low');
      if (step === 'forget') quality.constructor.save('auto');
      return { tier, scale: now.scale, msaa: renderer.getContext().getContextAttributes().antialias };
    }, step));
  }
  await pico.close();
  check('自动画质记住降到的档位，重新选择后恢复', seen.map((x) => x.tier).join() === 'high,low,high' && seen[1].scale === 0.72 && !seen[1].msaa && seen[0].msaa, JSON.stringify(seen));
  check('控制台无错误', errors.length === 0, errors.slice(0, 4).join(' | ').slice(0, 700));
} catch (error) {
  check(String(error).slice(0, 400), false);
} finally {
  await close();
}
finish();
