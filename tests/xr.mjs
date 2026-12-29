// 全空间完整流程与降级链测试：用 iwer 模拟头显、手柄、手势与纯注视/头瞄，
// 覆盖：进入全空间(local-floor)、6DoF 真实走动与下蹲、手柄摇杆/分段转身/扳机抛物线瞬移、站姿与坐姿上两组台阶、
// 手势指地瞬移/捏合选中/掌心菜单、注视只选中不移动、输入优先级、画质自适应升降且不动刷新率、退出恢复。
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

  const yaw = () => run(() => window.__game.game.walker.yaw);
  let y0 = await yaw();
  await hold('right', 'stick', [1, 0], 700); // 推住 0.7 秒也只转一次
  const snap = (await yaw()) - y0;
  await hold('right', 'stick', [-1, 0], 200);
  check('右摇杆默认分段转身 30°，推住只转一次', Math.abs(snap + Math.PI / 6) < 0.02 && Math.abs((await yaw()) - y0) < 0.02, `${((snap * 180) / Math.PI).toFixed(1)}°，再反推回到 ${((((await yaw()) - y0) * 180) / Math.PI).toFixed(1)}°`);
  await run(() => { window.__game.xr.smoothTurn = true; });
  y0 = await yaw();
  await hold('right', 'stick', [1, 0], 600);
  const smooth = (await yaw()) - y0;
  await run(() => { window.__game.xr.smoothTurn = false; });
  check('平滑转身选项生效', smooth < -0.15 && smooth > -1.4, `${smooth.toFixed(2)} rad`);

  // 行走方向跟头，不跟手柄：手柄歪向右 60°，仍应笔直向前
  await run(() => {
    window.__game.game.walker.teleport({ x: 0, y: 601.2, z: 40 }, 0);
    for (const c of Object.values(window.__device.controllers)) c.quaternion.set(0, -Math.sin(Math.PI / 6), 0, Math.cos(Math.PI / 6));
  });
  await pause(250);
  a = await at();
  await hold('left', 'stick', [0, -1], 600);
  b = await at();
  check('手柄歪着时左摇杆仍朝面前走', a[2] - b[2] > 1.2 && Math.abs(b[0] - a[0]) < 0.3, `前进 ${(a[2] - b[2]).toFixed(2)} m，横偏 ${(b[0] - a[0]).toFixed(2)} m`);

  // 台阶：外圈 600 → 601.2（脚在 z=49），主殿 601.2 → 602.4（脚在 z=-9）。人站在离脚 2 m 处
  const STAIRS = [['外圈台阶', 51, 600, 601.2], ['主殿台阶', -7, 601.2, 602.4]];
  const stand = (z, y, head, pitch) => run(([z, y, head, pitch]) => {
    const device = window.__device, { game } = window.__game;
    device.position.set(0, head, 0);
    device.quaternion.set(0, 0, 0, 1);
    const q = [Math.sin(pitch / 2), 0, 0, Math.cos(pitch / 2)];
    device.controllers.right.position.set(0.2, head - 0.3, -0.35);
    device.controllers.right.quaternion.set(...q);
    game.walker.teleport({ x: 0, y, z }, 0);
  }, [z, y, head, (pitch * Math.PI) / 180]);
  for (const [name, z, low, high] of STAIRS) {
    for (const [pose, head] of [['站姿眼高 1.6 m', 1.6], ['坐姿眼高 1.15 m', 1.15]]) {
      const got = [];
      for (const pitch of [-15, 0, 15]) { // 压低、放平、抬高手柄都要能上去
        await stand(z, low, head, pitch);
        await pause(250);
        a = await at();
        await hold('right', 'trigger', 1, 200);
        await pause(250);
        b = await at();
        got.push({ pitch, rise: b[1] - a[1], ahead: a[2] - b[2] });
      }
      check(`${name}：${pose}，扳机瞬移上台面`, got.every((g) => Math.abs(g.rise - (high - low)) < 0.05 && g.ahead > 2 && g.ahead < 12),
        got.map((g) => `俯仰 ${g.pitch}° 升高 ${g.rise.toFixed(2)} m、前进 ${g.ahead.toFixed(2)} m`).join('；'));
    }
    // 摇杆走上去：高度连续上升，不卡、不弹起
    await stand(z, low, 1.6, 0);
    await pause(250);
    a = await at();
    await run(() => {
      window.__track = [];
      const tick = () => { if (window.__track) { window.__track.push(window.__game.game.walker.feet.y); requestAnimationFrame(tick); } };
      tick();
    });
    await hold('left', 'stick', [0, -1], 1100);
    const track = await run(() => { const t = window.__track; window.__track = null; return t; });
    b = await at();
    check(`${name}：左摇杆走上去`, Math.abs(b[1] - a[1] - (high - low)) < 0.05 && a[2] - b[2] > 4 && Math.max(...track) < high + 0.1,
      `升高 ${(b[1] - a[1]).toFixed(2)} m、前进 ${(a[2] - b[2]).toFixed(2)} m、途中最高 ${(Math.max(...track) - low).toFixed(2)} m`);
  }
  // 从台上瞬移下台阶
  await stand(46.2, 601.2, 1.6, -20);
  await run(() => { window.__game.game.walker.yaw = Math.PI; });
  await pause(250);
  a = await at();
  await hold('right', 'trigger', 1, 200);
  await pause(250);
  b = await at();
  check('从台面瞬移下台阶', Math.abs(b[1] - a[1] + 1.2) < 0.05 && b[2] > 49, `高度 ${(b[1] - a[1]).toFixed(2)} m，z ${a[2].toFixed(1)} → ${b[2].toFixed(1)}`);
  // 护栏顶站不住人、外面是万丈高空：面朝外抛，不得落到护栏上或平台外
  await stand(56, 600, 1.6, 0);
  await run(() => { window.__game.game.walker.yaw = Math.PI; });
  await pause(250);
  const edge = [];
  for (const pitch of [-30, -15, 0, 20]) {
    await run((p) => window.__device.controllers.right.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2)), (pitch * Math.PI) / 180);
    await run(() => window.__device.controllers.right.updateButtonValue('trigger', 1));
    await pause(200);
    edge.push(await run(() => window.__game.xr.interact.arc?.landing?.toArray().map((v) => +v.toFixed(2)) ?? null));
    await run(() => { window.__game.xr.interact.reset(); window.__device.controllers.right.updateButtonValue('trigger', 0); });
    await pause(150);
  }
  check('朝平台外抛不会落到护栏上或平台外', edge.every((p) => !p || (Math.hypot(p[0], p[2]) < 62 && p[1] < 600.2)), JSON.stringify(edge));
  await run(() => {
    window.__device.position.set(0, 1.6, 0);
    for (const c of Object.values(window.__device.controllers)) c.quaternion.set(0, 0, 0, 1);
  });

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

  // 5. 手势模式（没有手柄时）：捏合选中、食指指地瞬移、掌心菜单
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
  check('放下手柄后切换为手势模式', handMode.inputMode === 'hand' && handMode.handTracked, JSON.stringify(handMode));

  // 右手捏合 = 点击选中天神推进对话
  const beforeTalk = await run(() => window.__game.hud.caption('')?.line ?? '');
  await run(() => { window.__device.hands.right.setPinchValueImmediate(1); });
  await pause(200);
  await run(() => { window.__device.hands.right.setPinchValueImmediate(0); });
  await pause(250);
  const afterPinchTalk = await run(() => ({ line: window.__game.hud.caption('')?.line ?? '', who: window.__game.hud.caption('')?.who ?? '' }));
  check('手势捏合触发点击选中交谈', afterPinchTalk.who === '天神' && afterPinchTalk.line !== beforeTalk, JSON.stringify(afterPinchTalk));

  // 右手食指指向，捏合瞬移上台阶
  for (const [name, z, low, high] of STAIRS) {
    await stand(z, low, 1.6, 0);
    await run(() => {
      const { right, left } = window.__device.hands;
      left.position.set(-0.22, 0.8, -0.1);
      right.poseId = 'point';
      right.position.set(0.15, 1.4, -0.4);
      right.quaternion.set(0, 0, 0, 1);
    });
    await pause(700);
    a = await at();
    const still = await run(() => ({ arc: !!window.__game.xr.interact.arc, aimed: window.__game.xr.interact.aimed?.id }));
    await run(() => { window.__device.hands.right.poseId = 'default'; window.__device.hands.right.setPinchValueImmediate(1); });
    await pause(200);
    await run(() => window.__device.hands.right.setPinchValueImmediate(0));
    await pause(300);
    b = await at();
    check(`${name}：食指指向、捏合瞬移上台面`, still.aimed === 'teleport' && Math.abs(b[1] - a[1] - (high - low)) < 0.05 && a[2] - b[2] > 2, `${JSON.stringify(still)} 升高 ${(b[1] - a[1]).toFixed(2)} m、前进 ${(a[2] - b[2]).toFixed(2)} m`);
  }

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

  // 6. 注视 / 头瞄（无手势、无手柄）：只能选中，不能移动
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

  // 注视地面 5 秒不得移动（防止注视移动复活）：平地与台阶各看一次
  for (const [name, z, y, pitch] of [['广场地面', 36, 601.2, -24], ['台阶', 51, 600, -10]]) {
    await run(([z, y, p]) => {
      window.__game.game.walker.teleport({ x: 0, y, z }, 0);
      window.__device.quaternion.set(Math.sin(p / 2), 0, 0, Math.cos(p / 2));
    }, [z, y, (pitch * Math.PI) / 180]);
    await pause(300);
    a = await at();
    await pause(5000);
    b = await at();
    const moved = Math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
    check(`注视${name} 5 秒不移动`, moved < 0.02, `位移 ${moved.toFixed(3)} m`);
  }

  // 头显内常驻说明
  const guide = await run(() => ({ on: window.__game.xr.status.mesh.visible, key: window.__game.xr.status.key }));
  check('头显内常驻当前模式与操作说明', guide.on && guide.key.startsWith('注视') && guide.key.includes('只能选中'), guide.key);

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

  // 7. 动态自适应：喂迟到的帧逐级降，喂准时的帧逐级升回来；刷新率与分辨率全程不许动
  const fall = await run(async () => {
    const { engine, world } = window.__game, { quality, renderer, governor } = engine, gl = renderer.getContext();
    const session = renderer.xr.getSession(), real = governor.sample.bind(governor);
    governor.sample = () => {};
    const hall = () => { let g = 0; world.outdoors.traverse((o) => { if (o.name === 'lookout_plaster') g = o.geometry.index.count / 3; }); return g; };
    const used = () => { let map = false; world.outdoors.traverse((o) => { if (o.name === 'lookout_plaster') map = !!o.material.map; }); return map; };
    const snap = (frames) => ({
      level: governor.level, frames, label: quality.describe(true), hz: session.frameRate, scale: quality.now.scale, fov: quality.now.foveation, puffs: quality.now.puffs,
      shadow: renderer.shadowMap.enabled ? world.sky.sun.shadow.mapSize.x : 0, light: !!engine.scene.environment, map: used(), hall: hall(),
      toast: document.querySelector('[data-el=toast]').textContent,
    });
    const feed = async (ms, most, out) => {
      for (let k = 0; k < 8; k++) {
        const was = governor.level;
        let n = 0;
        while (n < most && governor.level === was) { real(ms, false); n++; }
        if (governor.level === was) break;
        await new Promise((r) => setTimeout(r, 1600));
        out.push(snap(n));
      }
      return out;
    };
    governor.start(90);
    const down = await feed(24, 1500, [snap(0)]), up = await feed(1000 / 90, 6000, []);
    governor.sample = real;
    return { down, up, error: gl.getError() };
  });
  const { down, up } = fall, s0 = down[0], end = down.at(-1), back = up.at(-1);
  console.log([...down, ...up].map((x) => `      ${JSON.stringify(x)}`).join('\n'));
  check('掉帧时逐级降到底，每级不超过 2 秒', down.map((x) => x.level).join() === '0,1,2,3,4,5' && down.every((x) => x.frames <= 180), down.map((x) => x.frames).join('、') + ' 帧');
  check('先降注视点、积云与远景，光影留到后面', down.slice(0, 3).every((x) => x.light && x.shadow === 2048 && x.map) && down[2].fov === 1 && down[2].puffs === 0.6);
  check('到底时关阴影、换简化材质与低模', end.shadow === 0 && !end.light && !end.map && end.hall < s0.hall * 0.45, `主体 ${s0.hall} → ${end.hall} 面（单眼）`);
  check('每一级的画质标签都写明降了什么', down.slice(1).every((x) => x.label.includes('边缘清晰度降低')) && end.label.includes('阴影关') && end.label.includes('简化材质'), down[1].label);
  check('降档时如实提示', down[3].toast.includes('关闭环境光') && down[3].toast.includes('缩小阴影') && end.toast.includes('关闭阴影') && end.toast.includes('换用简化材质'), `${down[3].toast} / ${end.toast}`);
  check('恢复流畅后逐级升回，效果全部还原', up.map((x) => x.level).join() === '4,3,2,1,0' && ['light', 'shadow', 'map', 'hall', 'fov', 'puffs', 'label'].every((k) => back[k] === s0[k]), up.map((x) => x.frames).join('、') + ' 帧');
  check('自适应全程不动刷新率与分辨率', [...down, ...up].every((x) => x.hz === s0.hz && x.scale === s0.scale), `${s0.hz} Hz / ${s0.scale}`);

  // 假设设备只撑得住第 2 级：十分钟内不许来回跳
  const calm = await run(() => {
    const quality = { level: 2, worst: 5, heavy: () => false }, moves = [];
    let frame = 0;
    const g = new window.__game.engine.governor.constructor(quality, (to) => { quality.level = to; moves.push(frame); });
    g.start(90);
    let bad = 0;
    for (; frame < 54000; frame++) { const slow = quality.level < 2; if (slow) bad++; g.sample(slow ? 22 : 11.1); }
    return { moves: moves.length, late: moves.filter((x) => x > 27000).length, bad, level: quality.level };
  });
  check('撑不住的级别越试越少，不来回跳', calm.late <= 4 && calm.bad / 54000 < 0.02 && calm.level === 2, `十分钟换级 ${calm.moves} 次，后五分钟 ${calm.late} 次，掉帧时间占 ${(calm.bad / 540).toFixed(1)}%`);

  check('换材质与低模后 WebGL 无错误', fall.error === 0, `getError ${fall.error}`);

  // 8. 退出全空间恢复桌面键鼠模式
  await run(() => { window.__device.quaternion.set(0, 0, 0, 1); });
  await run(() => window.__device.activeSession.end());
  check('退出后恢复网页画面与 2D HUD', await wait(() => !window.__game.xr.active && !document.querySelector('#hud').hidden && window.__game.engine.camera.aspect === 2));
  await pause(400);
  const next = await run(() => {
    const { quality } = window.__game.engine, keep = quality.level, out = [];
    for (const [level, scale] of [[0, 0.85], [3, 0.85], [5, 0.85]]) { quality.level = level; quality.now.scale = scale; quality.settle(false); out.push(quality.now.scale); }
    quality.level = keep; quality.now.scale = 0.85;
    return out;
  });
  check('分辨率只在两次进入之间按稳定级别调整，手动选档不超过该档', next.join() === '0.85,0.8,0.72', next.join('、'));

  // 9. 机型只是起步提示：用官方的 PICO OS 6 标识，之后以实测记录为准；玩家重新选择后忘掉
  const pico = await browser.newContext({ userAgent: 'Mozilla/5.0 (X11; Linux x86_64; PICO 6 OS6.0.0 like Quest)', viewport: { width: 1000, height: 600 }, isMobile: true, hasTouch: true });
  const auto = await pico.newPage();
  auto.on('pageerror', (e) => errors.push(e.message));
  const seen = [];
  let lit = null;
  for (const step of ['roomy', 'weak', 'forget', 'done']) {
    await auto.goto(`${url}?debug`);
    await auto.waitForFunction(() => window.__game, null, { timeout: 30000 });
    seen.push(await auto.evaluate((step) => {
      const { quality, renderer } = window.__game.engine, { tier, level, now } = quality;
      const got = { tier, level, scale: now.scale, msaa: renderer.getContext().getContextAttributes().antialias };
      if (step === 'roomy') { quality.level = 0; quality.settle(true); }
      if (step === 'weak') { quality.level = 5; quality.settle(false); }
      if (step === 'forget') quality.constructor.save('auto');
      return got;
    }, step));
    // 这一轮是从最低级启动的：升上去后角色与树也要用上烘焙光，降回去再关掉
    if (step === 'forget') lit = await auto.evaluate(() => {
      const { engine, world } = window.__game, { quality } = engine, out = [];
      for (const level of [quality.level, 0, 5]) {
        quality.apply(level); world.restyle(); engine.draw();
        const used = { toon: [], leaf: [] };
        engine.scene.traverse((o) => { if (o.isMesh) used[o.material.name]?.push(o.material.customProgramCacheKey().includes('baked')); });
        out.push([level, ...Object.values(used).map((l) => (l.length ? (l.every(Boolean) ? '有' : l.some(Boolean) ? '混' : '无') : '空'))].join(''));
      }
      return { steps: out.join(), error: engine.renderer.getContext().getError() };
    });
  }
  // 从最低级起步也能升回全部效果
  const climb = await auto.evaluate(() => {
    const { engine, world } = window.__game, { quality } = engine;
    quality.apply(5); world.restyle(); engine.draw();
    quality.apply(0); world.restyle(); engine.draw();
    return { shadow: world.sky.sun.shadow.mapSize.x, light: !!engine.scene.environment, error: engine.renderer.getContext().getError() };
  });
  // 白幕退场途中要换材质：先合回全白再换，停顿不能露在眼前
  const veil = await auto.evaluate(() => {
    const { game, world, engine } = window.__game, real = world.restyle, at = [];
    engine.renderer.setAnimationLoop(null);
    world.restyle = () => at.push(game.flash?.level);
    game.flash = { level: 0.6, rising: false, action: () => undefined };
    game.restyle();
    for (let i = 0; i < 200 && game.flash; i++) game.updateFlash(1 / 60, 0, 0);
    world.restyle = real;
    return { at, over: !game.flash };
  });
  await pico.close();
  check('认不出设备名也从中间起步，之后按实测记录走', seen.map((x) => `${x.level}/${x.scale}/${x.msaa}`).join() === '2/0.85/true,0/1/true,5/0.72/false,2/0.85/true', JSON.stringify(seen));
  check('从最低级启动再升档，角色与树也用上烘焙光', lit.steps === '5无无,0有有,5无无' && lit.error === 0, JSON.stringify(lit));
  check('白幕退场途中换材质，会先合回全白', veil.at.join() === '1' && veil.over, JSON.stringify(veil));
  check('降到底后能升回全部效果', climb.shadow === 2048 && climb.light && climb.error === 0, JSON.stringify(climb));
  check('控制台无错误', errors.length === 0, errors.slice(0, 4).join(' | ').slice(0, 700));
} catch (error) {
  check(String(error).slice(0, 400), false);
} finally {
  await close();
}
finish();
