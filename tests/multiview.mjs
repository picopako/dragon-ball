// 一次画双眼（OVR_multiview2）的正确性：同一瞬间的同一场景，分别用「一次画两眼」与「每眼各画一遍」渲染，逐像素比较。
// 本机显卡驱动不支持该扩展，所以用 Chrome 自带的软件渲染器；模拟器没有投影层，这里用真的数组纹理补一个。
// 不测速度，也测不到带抗锯齿的那条路径（软件渲染器没有对应接口），两者都要以真机为准。
// 用法: npm run build && npm run test:multiview
import { mkdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { preview } from 'vite';
import { checker } from './browser.mjs';

const root = fileURLToPath(new URL('..', import.meta.url)), shots = `${root}tests/shots/`;
await mkdir(shots, { recursive: true });
const server = await preview({ root, preview: { port: 4299, strictPort: false, host: process.env.HOST || '127.0.0.1' }, logLevel: 'error' });
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' }), headless: true, args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--mute-audio'] });
const { check, finish } = checker();
const SIZE = 400;

async function enter(query) {
  const page = await browser.newPage({ viewport: { width: SIZE * 2, height: SIZE } }), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error' || /GL_INVALID|INVALID_OPERATION|THREE\./.test(m.text())) errors.push(m.text().slice(0, 500)); });
  await page.addInitScript({ path: `${root}node_modules/iwer/build/iwer.min.js` });
  await page.addInitScript((SIZE) => {
    const device = (window.__device = new IWER.XRDevice(IWER.metaQuest3));
    device.installRuntime({ forceInstall: true });
    device.stereoEnabled = true;
    device.position.set(0, 1.6, 0);
    // 模拟会话开始后数组图层的帧缓冲不完整（probe 16×16 通过，进入会话建立数组图层后返回不完整）
    if (location.search.includes('broken=1')) {
      const origCheck = WebGL2RenderingContext.prototype.checkFramebufferStatus;
      WebGL2RenderingContext.prototype.checkFramebufferStatus = function (target) {
        if (window.__layer?.array) return this.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
        return origCheck.call(this, target);
      };
    }
    // 投影层：texture-array 时两眼各占一层，否则左右并排
    const proto = XRWebGLBinding.prototype, init = proto.constructor;
    window.XRWebGLBinding = class extends init { constructor(session, gl) { super(session, gl); this.mine = { session, gl }; } };
    XRWebGLBinding.prototype.createProjectionLayer = function ({ textureType = 'texture', scaleFactor = 1, colorFormat }) {
      const { gl } = this.mine, array = textureType === 'texture-array', size = Math.round(SIZE * scaleFactor), kind = array ? gl.TEXTURE_2D_ARRAY : gl.TEXTURE_2D;
      const colorTexture = gl.createTexture();
      gl.bindTexture(kind, colorTexture);
      if (array) gl.texStorage3D(kind, 1, colorFormat, size, size, 2);
      else gl.texStorage2D(kind, 1, colorFormat, size * 2, size);
      let depthStencilTexture = null;
      if (!array) {
        depthStencilTexture = gl.createTexture();
        gl.bindTexture(kind, depthStencilTexture);
        gl.texStorage2D(kind, 1, gl.DEPTH_COMPONENT24, size * 2, size);
      }
      gl.bindTexture(kind, null);
      return (window.__layer = { array, size, colorTexture, depthStencilTexture, textureWidth: array ? size : size * 2, textureHeight: size, ignoreDepthValues: true, fixedFoveation: 0 });
    };
    XRWebGLBinding.prototype.getViewSubImage = (layer, view) => ({
      colorTexture: layer.colorTexture, depthStencilTexture: layer.depthStencilTexture, imageIndex: layer.array && view.eye === 'right' ? 1 : 0,
      viewport: { x: !layer.array && view.eye === 'right' ? layer.size : 0, y: 0, width: layer.size, height: layer.size },
    });
    const update = XRSession.prototype.updateRenderState;
    XRSession.prototype.updateRenderState = function (state) {
      if (!state.layers) return update.call(this, state);
      return update.call(this, { baseLayer: new XRWebGLLayer(this, document.querySelector('#view').getContext('webgl2')) });
    };
    // 两眼各外撇 5°：有些头显的左右屏不平行
    const pose = XRFrame.prototype.getViewerPose;
    XRFrame.prototype.getViewerPose = function (space) {
      const real = pose.call(this, space);
      if (!real) return real;
      const views = real.views.map((v) => {
        const a = (v.eye === 'left' ? 1 : -1) * 5 * Math.PI / 180, c = Math.cos(a), s = Math.sin(a), m = v.transform.matrix, out = new Float32Array(m);
        for (let i = 0; i < 3; i++) { out[i] = m[i] * c - m[8 + i] * s; out[8 + i] = m[i] * s + m[8 + i] * c; }
        return { eye: v.eye, projectionMatrix: v.projectionMatrix, transform: { matrix: out, position: v.transform.position, orientation: v.transform.orientation } };
      });
      return { transform: real.transform, views, emulatedPosition: false };
    };
  }, SIZE);
  await page.goto(`${(server.resolvedUrls.local[0] ?? server.resolvedUrls.network[0])}?debug&quality=high&${query}`);
  await page.waitForFunction(() => window.__game, null, { timeout: 60000 });
  await page.click('[data-el="start"]');
  await page.waitForFunction(() => window.__game.xr.active && window.__game.engine.renderer.info.render.calls > 0, null, { timeout: 60000 });
  return { page, errors };
}

/** 停在某个机位画一帧，再用同一组相机逐眼画到普通离屏目标，比较两份像素。 */
const compare = ([region, x, y, z, yaw]) => new Promise((done) => {
  const { engine, world, xr } = window.__game, { renderer, scene } = engine, gl = renderer.getContext(), { size } = window.__layer;
  engine.governor.sample = () => {};
  const grab = (fb, ox = 0) => {
    const out = new Uint8Array(size * size * 4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.readPixels(ox, 0, size, size, gl.RGBA, gl.UNSIGNED_BYTE, out);
    return out;
  };
  let frames = 0;
  const draw = xr.state.draw;
  xr.state.draw = () => {
    const rig = renderer.xr.getCamera();
    if (++frames < 3) return draw();
    xr.state.draw = draw;
    const layer = window.__layer;
    // 直接摆好两眼相机，跳过玩法逻辑
    const old = [renderer.xr.cameraAutoUpdate, rig.matrixWorld.clone(), rig.cameras.map((c) => [c.matrixWorld.clone(), c.matrixWorldInverse.clone()])];
    renderer.xr.cameraAutoUpdate = false;
    const move = rig.matrixWorld.clone().makeRotationY(yaw).setPosition(x, y, z).multiply(rig.matrixWorld.clone().invert());
    for (const c of [rig, ...rig.cameras]) { c.matrixWorld.premultiply(move); c.matrixWorldInverse.copy(c.matrixWorld).invert(); }
    world.setRegion(region, true);
    const at = engine.camera.position.clone().set(x, y, z), forward = at.clone().set(0, 0, -1).applyAxisAngle(at.clone().set(0, 1, 0), yaw);
    for (let i = 0; i < 2; i++) world.update(1 / 60, 40, { position: at, forward, halfAngle: 1.2 }, at);
    renderer.xr.enabled = true;
    renderer.render(scene, engine.camera); // 先画一遍：阴影在这一遍重绘，不算进下面的次数
    renderer.info.reset();
    renderer.render(scene, engine.camera);
    const calls = renderer.info.render.calls, error = gl.getError(), both = !!renderer.xr.bothEyes, eyes = [];
    const fb = gl.createFramebuffer();
    if (layer.array) {
      for (let i = 0; i < 2; i++) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, layer.colorTexture, 0, i);
        eyes.push(grab(fb));
      }
    } else {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layer.colorTexture, 0);
      eyes.push(grab(fb, 0), grab(fb, size));
    }
    gl.deleteFramebuffer(fb);
    renderer.state.reset();
    const target = renderer.getRenderTarget().clone();
    target.multiview = false;
    target.isXRRenderTarget = true;
    target.texture.internalFormat = 'RGBA8'; // 着色器已经编码成 sRGB，目标不能再编码一次
    const keep = renderer.getRenderTarget(), eye = engine.camera.clone(), result = [];
    target.setSize(size, size);
    renderer.xr.enabled = false;
    let single = 0;
    for (let i = 0; i < 2; i++) {
      eye.matrixAutoUpdate = eye.matrixWorldAutoUpdate = false;
      eye.matrixWorld.copy(rig.cameras[i].matrixWorld);
      eye.matrixWorldInverse.copy(rig.cameras[i].matrixWorldInverse);
      eye.projectionMatrix.copy(rig.cameras[i].projectionMatrix);
      eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();
      renderer.setRenderTarget(target);
      renderer.info.reset();
      renderer.render(scene, eye);
      single += renderer.info.render.calls;
      const ref = new Uint8Array(size * size * 4);
      renderer.readRenderTargetPixels(target, 0, 0, size, size, ref);
      result.push(ref);
    }
    renderer.xr.enabled = true;
    renderer.setRenderTarget(keep);
    renderer.xr.cameraAutoUpdate = old[0];
    const stat = eyes.map((a, k) => {
      const b = result[k];
      let sum = 0, off = 0;
      for (let i = 0; i < a.length; i += 4) {
        const d = Math.max(Math.abs(a[i] - b[i]), Math.abs(a[i + 1] - b[i + 1]), Math.abs(a[i + 2] - b[i + 2]));
        sum += d;
        if (d > 24) off++;
      }
      return { mean: +(sum / (a.length / 4)).toFixed(3), off: +(100 * off / (a.length / 4)).toFixed(2) };
    });
    // 两眼之间必须真有视差，防止两层画成同一只眼
    let apart = 0;
    if (eyes.length) for (let i = 0; i < eyes[0].length; i += 4) apart += Math.abs(eyes[0][i] - eyes[1][i]) > 24;
    const sheet = document.createElement('canvas');
    sheet.width = size * 2;
    sheet.height = size * 2;
    [...eyes, ...result].forEach((p, k) => sheet.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(p), size, size), (k % 2) * size, (k >> 1) * size));
    done({ both, array: layer.array, calls, single, error, stat, apart: apart / size / size, png: sheet.toDataURL().split(',')[1] });
  };
});

const VIEWS = { 庭院: ['lookout', 0, 603, 40, 0], 主殿前: ['lookout', 3, 603.6, -6, 0.4], 塔顶: ['tower', 4, 301.7, 9, 0.3], 圣地: ['ground', 3, 1.7, 100, 0.1], 时间屋: ['void', 8000, 2, 26, 0] };
try {
  const { page, errors } = await enter('tweak=msaa:0');
  for (const [name, view] of Object.entries(VIEWS)) {
    const { png, ...r } = await page.evaluate(compare, view);
    await writeFile(`${shots}multiview-${name}.png`, Buffer.from(png, 'base64'));
    const same = r.both && r.error === 0 && r.stat.every((s) => s.mean < 0.5 && s.off < 0.1) && r.apart > 0.02;
    check(`${name}：一次画双眼与分别画两遍一致`, same, JSON.stringify(r));
    check(`${name}：绘制次数减半`, r.calls <= r.single / 2 + 2, `${r.single} → ${r.calls}`);
  }
  check('一次画双眼时控制台无错误', errors.length === 0, errors.slice(0, 4).join('；'));
  await page.close();
  const off = await enter('tweak=msaa:0&multiview=0'), plain = await off.page.evaluate(() => ({ both: !!window.__game.engine.renderer.xr.bothEyes, array: window.__layer.array, error: window.__game.engine.renderer.getContext().getError() }));
  check('?multiview=0 时退回每眼各画一遍', !plain.both && !plain.array && plain.error === 0 && off.errors.length === 0, off.errors.slice(0, 3).join('；'));
  await off.page.close();
  const msaa = await enter(''), kept = await msaa.page.evaluate(() => ({ both: !!window.__game.engine.renderer.xr.bothEyes, array: window.__layer.array }));
  check('要抗锯齿但设备不支持双眼一次画的抗锯齿时，保留抗锯齿、照旧画两遍', !kept.both && !kept.array && msaa.errors.length === 0, msaa.errors.slice(0, 3).join('；'));
  await msaa.page.close();
  const broken = await enter('tweak=msaa:0&broken=1'), fbRes = await broken.page.evaluate(compare, VIEWS.庭院);
  check('会话开始后数组图层帧缓冲不完整时，重建并排图层退回双遍且两眼画面正常', !fbRes.both && !fbRes.array && fbRes.error === 0 && broken.errors.length === 0 && fbRes.apart > 0.02 && fbRes.stat.every((x) => x.mean < 0.5 && x.off < 0.1), JSON.stringify({ ...fbRes, png: undefined, errs: broken.errors }));
  await broken.page.close();
} catch (e) {
  check(String(e).slice(0, 600), false);
} finally {
  await browser.close();
  await server.close();
}
finish();
