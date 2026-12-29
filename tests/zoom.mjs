// 任意机位截图，调试用：node tests/zoom.mjs 名称 区域 ex,ey,ez tx,ty,tz [fov] [画质]，可一次给多组，用 -- 分隔
// 环境变量 TIME 指定动作时刻（秒），用来看呼吸、眨眼、摆尾
// 角色近景：区域写 @角色（goku / upa / korin / kami），eye 写 方位角度,眼高,距离，tx 写注视高度；0 度为正面
import { fileURLToPath } from 'node:url';
import { open, sharpen } from './browser.mjs';
const shots = fileURLToPath(new URL('./shots/', import.meta.url));
const jobs = process.argv.slice(2).join(' ').split(' -- ').map((s) => s.split(' '));
const { browser, url, close } = await open();
try {
  for (const quality of new Set(jobs.map((j) => j[5] ?? 'high'))) {
    const page = await browser.newPage({ viewport: { width: 1344, height: 756 } });
    page.on('console', (m) => { if (m.type() === 'error') console.error(m.text().slice(0, 400)); });
    await page.goto(`${url}?debug&quality=${quality}${process.env.QUERY ?? ''}`);
    await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
    const t = Date.now();
    await sharpen(page);
    console.log(`${quality}：高清贴图就位又等了 ${((Date.now() - t) / 1000).toFixed(1)} 秒`);
    for (const [name, region, eye, target, fov = '50', q = 'high'] of jobs) {
      if (q !== quality) continue;
      await page.evaluate(([region, eye, target, fov, time]) => {
        const { engine, world } = window.__game, { camera } = engine;
        engine.renderer.setAnimationLoop(null);
        document.querySelector('#hud').style.display = 'none';
        let actor = null;
        
        if (region[0] === '@') {
          const id = region.slice(1), { nimbus } = window.__game.game;
          actor = id === 'goku' ? nimbus.rider : world[id];
          if (id === 'goku') {
            nimbus.position.copy(world.upa.root.position).add({ x: -2.6, y: 0.75, z: 1.2 });
            nimbus.root.visible = actor.root.visible = true;
            nimbus.yaw = Math.PI;
          }
          region = { goku: 'ground', upa: 'ground', korin: 'tower', kami: 'lookout' }[id];
          const [angle, up, far] = eye.split(',').map(Number), a = angle * Math.PI / 180;
          if (id === 'goku') nimbus.pose(1 / 60, time);
          actor.root.updateWorldMatrix(true, false);
          const p = actor.root.getWorldPosition(camera.position.clone());
          eye = [p.x + Math.sin(a) * far, p.y + up, p.z + Math.cos(a) * far].join();
          target = [p.x, p.y + Number(target), p.z].join();
        }
        camera.fov = +fov; camera.near = 0.1; camera.updateProjectionMatrix();
        camera.position.set(...eye.split(',').map(Number)); camera.lookAt(...target.split(',').map(Number)); camera.updateMatrixWorld();
        world.setRegion(region, true);
        const seen = { position: camera.position, forward: camera.getWorldDirection(camera.position.clone()), halfAngle: 1 };
        for (let i = 0; i < 2; i++) { world.update(1 / 60, time, seen, camera.position); if (actor) actor.root.rotation.y = 0; engine.draw(); }
      }, [region, eye, target, fov, +(process.env.TIME ?? 40.5)]);
      await page.screenshot({ path: `${shots}zoom-${name}.png` });
    }
    await page.close();
  }
} finally { await close(); }
