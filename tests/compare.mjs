// 还原度对照：用接近概念图的机位渲染，与 docs/concepts/ 左右并排，存到 tests/shots/compare-*.png。
// 用法: npm run build && npm run compare [-- 03 04]
import { mkdir, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { open } from './browser.mjs';

const shots = fileURLToPath(new URL('./shots/', import.meta.url));
const concepts = fileURLToPath(new URL('../docs/concepts/', import.meta.url));
await mkdir(shots, { recursive: true });
/** eye / target 为世界坐标；cloud 为筋斗云（含小悟空）的位置与朝向。 */
const VIEWS = {
  '01': { file: '01-korin-tower-base-upa', eye: [1.5, 1.6, 101], target: [2.6, 8.0, 70], fov: 50, cloud: [0.75, 1.0, 97.3, 2.7], region: 'ground' },
  '02': { file: '02-nimbus-ascent-korin', eye: [3, 311, 40], target: [-3, 302, 0], fov: 50, cloud: [3.9, 308.0, 34.0, 2.5], spiral: true, region: 'tower' },
  '03': { file: '03-kamis-lookout-panorama', eye: [-22, 619, 113], target: [-4, 594, 0], fov: 50, region: 'lookout' },
  '04': { file: '04-kamis-lookout-courtyard', eye: [0, 604.0, 48.5], target: [0, 606.6, -20], fov: 58, region: 'lookout' },
  '05': { file: '05-hyperbolic-time-chamber', eye: [7980.6, 2.4, 27.6], target: [8000.3, 4.4, 5.0], fov: 55, region: 'void' },
};
const only = process.argv.slice(2);
const { browser, url, close } = await open();
try {
  const page = await browser.newPage({ viewport: { width: 1344, height: 756 } });
  const pair = await browser.newPage({ viewport: { width: 1800, height: 506 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error' || /THREE\./.test(m.text())) errors.push(m.text().slice(0, 600)); });
  await page.goto(`${url}?debug&quality=high&tweak=${process.env.TWEAK ?? ''}`);
  await page.waitForFunction(() => window.__game, null, { timeout: 30000 });
  for (const [id, view] of Object.entries(VIEWS)) {
    if (only.length && !only.includes(id)) continue;
    const info = await page.evaluate((v) => {
      const { engine, world, game } = window.__game;
      engine.renderer.setAnimationLoop(null);
      document.querySelector('#hud').style.display = 'none';
      const { camera } = engine;
      camera.fov = v.fov;
      camera.near = 0.2;
      camera.updateProjectionMatrix();
      camera.position.set(...v.eye);
      camera.lookAt(...v.target);
      camera.updateMatrixWorld();
      const { nimbus } = game;
      nimbus.trail.mesh.visible = nimbus.root.visible = nimbus.rider.root.visible = !!v.cloud;
      if (v.cloud) {
        nimbus.position.set(...v.cloud.slice(0, 3));
        nimbus.yaw = v.cloud[3];
        nimbus.velocity.set(0, 0, 0);
        nimbus.rider.waving = 1;
        if (v.spiral) { // 绕塔盘旋半圈后的光带，与真实航线上拖出的形状一致
          const [cx, cy, cz] = v.cloud, start = Math.atan2(cz, cx), p = nimbus.position.clone();
          for (let i = 160; i > 6; i--) {
            const t = i / 160, a = start - t * 4.4, r = Math.hypot(cx, cz) - t * 20;
            nimbus.trail.update(p.set(Math.cos(a) * r, cy + 5 * t, Math.sin(a) * r));
          }
        }
        for (let i = 0; i < 60; i++) nimbus.pose(1 / 60, 3);
      }
      world.setRegion(v.region, true);
      const forward = camera.getWorldDirection(camera.position.clone());
      const seen = { position: camera.position, forward, halfAngle: 1 };
      for (let i = 0; i < 2; i++) {
        world.update(1 / 60, 40, seen, camera.position);
        engine.renderer.info.reset();
        engine.draw();
      }
      const { calls, triangles } = engine.renderer.info.render;
      return { calls, triangles };
    }, view);
    const png = await page.screenshot({ path: `${shots}view-${id}.png` });
    const jpg = await readFile(`${concepts}${view.file}.jpg`);
    await pair.setContent(`<body style="margin:0;display:flex;background:#000">
      <img width=900 src="data:image/jpeg;base64,${jpg.toString('base64')}"><img width=900 src="data:image/png;base64,${png.toString('base64')}">`);
    await pair.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth));
    await pair.screenshot({ path: `${shots}compare-${id}.png` });
    console.log(`compare-${id}.png  ${info.calls} calls, ${(info.triangles / 1000).toFixed(0)}k 三角面`);
  }
  if (errors.length) { console.error(errors[0]); process.exitCode = 1; }
} finally {
  await close();
}
