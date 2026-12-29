// 本机现画的贴图：三种显存格式画出来一致、缓存能复用、缓存损坏会重画、画不成时停在小图继续运行。
// 用法: npm run build && npm run test:textures
import { checker, open, sharpen } from './browser.mjs';

const { browser, url, close } = await open();
const { check, finish } = checker();

/** 打开页面并记下后台线程做过的事：[材质, 预览尺寸, 得到的尺寸]。 */
async function visit(context, query = '', before = null) {
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /GL_INVALID|WebGL:|THREE\./.test(m.text())) errors.push(m.text()); });
  await page.addInitScript(() => {
    window.__jobs = [];
    const Real = Worker;
    window.Worker = class extends Real {
      constructor(...a) { super(...a); this.addEventListener('message', ({ data }) => { if (data?.n && this.job) window.__jobs.push([this.job.name, this.job.preview, data.n]); }); }
      postMessage(m, ...a) {
        if (m?.store) this.job = m;
        if (m?.store && window.__break && !m.preview) m = { ...m, name: 'nothing' };
        super.postMessage(m, ...a);
      }
    };
  });
  if (before) await page.addInitScript(before);
  await page.goto(`${url}?debug&quality=high&${query}`);
  await page.waitForFunction(() => window.__game, null, { timeout: 60000 });
  return { page, errors };
}

/** 在两个机位各画一帧，返回像素。 */
const picture = (page) => page.evaluate(() => {
  const { engine, world } = window.__game, { camera, renderer } = engine, gl = renderer.getContext(), out = [];
  for (const [region, eye, target] of [['lookout', [0, 601.7, 53], [0, 600.6, 46]], ['ground', [0, 1.6, 60], [0.5, 0.8, 50]]]) {
    camera.near = 0.1;
    camera.updateProjectionMatrix();
    camera.position.set(...eye);
    camera.lookAt(...target);
    camera.updateMatrixWorld();
    world.setRegion(region, true);
    const seen = { position: camera.position, forward: camera.getWorldDirection(camera.position.clone()), halfAngle: 1 };
    for (let i = 0; i < 2; i++) { world.update(1 / 60, 40, seen, camera.position); engine.draw(); }
    const { drawingBufferWidth: w, drawingBufferHeight: h } = gl, px = new Uint8Array(w * h * 4);
    gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, px);
    for (let i = 0; i < px.length; i += 8) out.push(px[i], px[i + 1], px[i + 2]); // 隔一个像素取一个
  }
  return out;
});
const apart = (a, b) => a.reduce((n, v, i) => n + Math.abs(v - b[i]), 0) / a.length;

try {
  const contexts = await Promise.all(['etc', 'bc', 'raw'].map(() => browser.newContext({ viewport: { width: 640, height: 360 } })));
  const seen = await Promise.all(contexts.map(async (context, i) => {
    const kind = ['etc', 'bc', 'raw'][i], { page, errors } = await visit(context, `textures=${kind}`);
    const soft = i ? null : await picture(page);
    await sharpen(page);
    const image = await picture(page), used = await page.evaluate(() => window.__game.studio.family), jobs = await page.evaluate(() => window.__jobs);
    const megabytes = await page.evaluate(() => window.__game.studio.bytes / 2 ** 20);
    await page.close();
    return { kind, used, image, soft, errors, jobs, megabytes };
  }));
  const [etc, bc, raw] = seen;
  for (const s of seen) {
    check(`${s.kind}：12 份先出 512 小图、再补 2048，无报错`, !s.errors.length && s.jobs.filter((j) => j[2] === 512).length === 12 && s.jobs.filter((j) => j[2] === 2048).length === 12,
      `格式 ${s.used}，显存 ${s.megabytes.toFixed(1)} MB ${s.errors.join(' | ').slice(0, 300)}`);
  }
  check('画面不是空的', raw.image.some((v) => v > 200) && raw.image.some((v) => v < 60));
  for (const s of [etc, bc]) {
    if (s.used !== s.kind) continue;
    const noise = apart(s.image, raw.image), drift = s.image.reduce((n, v, i) => n + v - raw.image[i], 0) / s.image.length;
    check(`${s.kind} 压缩与不压缩相比：只有细小噪声，没有整体偏色`, noise < 1.5 && Math.abs(drift) < 0.2, `平均差 ${noise.toFixed(3)}，整体偏移 ${drift.toFixed(3)}，满分 255`);
  }
  check('高清版与小图确有不同', apart(etc.soft, etc.image) > 0.2, `平均差 ${apart(etc.soft, etc.image).toFixed(3)}/255`);

  const again = await visit(contexts[0], 'textures=etc');
  const jobs = await again.page.evaluate(() => window.__jobs);
  check('第二次打开：全部直接读缓存', jobs.length === 12 && jobs.every((j) => j[2] === 2048) && !(await again.page.evaluate(() => window.__game.studio.busy(true))), JSON.stringify(jobs.map((j) => j[2])));
  await sharpen(again.page);
  check('缓存读出的画面与现画的相同', apart(await picture(again.page), etc.image) < 0.01);
  await again.page.evaluate(async () => {
    const [name] = (await caches.keys()).filter((k) => k.startsWith('surface-')), store = await caches.open(name);
    const key = (await store.keys()).find((r) => r.url.endsWith('-tile'));
    await store.put(key, new Response(new Blob([new Uint8Array(1000)]), { headers: { 'x-mean': '[1,1,1]' } }));
    await caches.open('surface-old');
  });
  await again.page.close();
  const [fixed, broken] = await Promise.all([visit(contexts[0], 'textures=etc'), browser.newContext({ viewport: { width: 640, height: 360 } }).then((c) => visit(c, 'textures=etc', () => { window.__break = true; }))]);
  await Promise.all([sharpen(fixed.page), sharpen(broken.page)]);
  await fixed.page.waitForTimeout(300);
  const redo = (await fixed.page.evaluate(() => window.__jobs)).filter((j) => j[0] === 'tile');
  check('缓存损坏：只重画那一份', redo.length === 2 && redo[0][2] === 512 && redo[1][2] === 2048, JSON.stringify(redo));
  check('旧画法的缓存已清掉', await fixed.page.evaluate(async () => (await caches.keys()).filter((k) => k.startsWith('surface-')).length === 1));
  check('高清版画不成：停在小图，照常运行', !broken.errors.length && apart(await picture(broken.page), etc.soft) < 0.5, broken.errors.join(' | ').slice(0, 200));
} finally {
  await close();
}
finish();
