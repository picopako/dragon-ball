// 任意机位截图，调试用：node tests/zoom.mjs 名称 区域 ex,ey,ez tx,ty,tz [fov] [画质]，可一次给多组，用 -- 分隔
import { fileURLToPath } from 'node:url';
import { open } from './browser.mjs';
const shots = fileURLToPath(new URL('./shots/', import.meta.url));
const jobs = process.argv.slice(2).join(' ').split(' -- ').map((s) => s.split(' '));
const { browser, url, close } = await open();
try {
  for (const quality of new Set(jobs.map((j) => j[5] ?? 'high'))) {
    const page = await browser.newPage({ viewport: { width: 1344, height: 756 } });
    page.on('console', (m) => { if (m.type() === 'error') console.error(m.text().slice(0, 400)); });
    await page.goto(`${url}?debug&quality=${quality}`);
    await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
    for (const [name, region, eye, target, fov = '50', q = 'high'] of jobs) {
      if (q !== quality) continue;
      await page.evaluate(([region, eye, target, fov]) => {
        const { engine, world } = window.__game, { camera } = engine;
        engine.renderer.setAnimationLoop(null);
        document.querySelector('#hud').style.display = 'none';
        camera.fov = +fov; camera.near = 0.1; camera.updateProjectionMatrix();
        camera.position.set(...eye.split(',').map(Number)); camera.lookAt(...target.split(',').map(Number)); camera.updateMatrixWorld();
        world.setRegion(region, true);
        const seen = { position: camera.position, forward: camera.getWorldDirection(camera.position.clone()), halfAngle: 1 };
        for (let i = 0; i < 2; i++) { world.update(1 / 60, 40, seen, camera.position); engine.draw(); }
      }, [region, eye, target, fov]);
      await page.screenshot({ path: `${shots}zoom-${name}.png` });
    }
    await page.close();
  }
} finally { await close(); }
