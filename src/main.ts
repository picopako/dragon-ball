import { DEBUG, MOBILE } from './core/config';
import { Bench } from './core/bench';
import { Engine } from './core/engine';
import { Input } from './core/input';
import { Quality, TIERS } from './core/quality';
import { Game } from './game';
import { Nimbus } from './player/nimbus';
import { Hud } from './ui/hud';
import { Actor } from './world/actor';
import { loadModels, Materials } from './world/assets';
import { Sky } from './world/sky';
import { loadCloudMaps } from './world/textures';
import { World } from './world/world';
import { Immersive } from './xr/immersive';

async function boot() {
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const input = new Input(canvas);
  const hud = new Hud(document.querySelector<HTMLElement>('#hud')!, input);
  // 尽早检测 WebXR，不等待 20MB 模型下载完成才改变头显文案
  if (window.isSecureContext && navigator.xr) {
    navigator.xr.isSessionSupported('immersive-vr').then((ok) => {
      if (ok) hud.xrDetected();
    }).catch(() => undefined);
  }
  try {
    const engine = new Engine(canvas, new Quality(MOBILE));
    const tier = engine.quality.now;
    const [maps, models] = await Promise.all([loadCloudMaps(), loadModels((r) => hud.progress(r))]);
    const sky = new Sky(engine.scene, engine.renderer, tier.shadow, maps.sea, tier.ibl);
    const materials = new Materials(models.materials, tier, sky.environment);
    const world = new World(engine.scene, sky, models, materials, tier, maps);
    materials.dress(models.goku);
    const nimbus = new Nimbus(models.nimbus, new Actor(models.goku, 1.6, 0, 4), world);
    engine.scene.add(nimbus.root, nimbus.trail.mesh);
    const game = new Game(engine, world, nimbus, input, hud);
    const xr = (game.xr = new Immersive(
      engine, world, input, hud,
      () => game.enterXR(),
      () => game.leaveXR(),
      (choice) => game.chooseXRMode(choice),
      () => game.triggerPortal(),
      () => input.trigger(game.mode === 'ascent' ? 'skip' : 'stats'),
    ));
    hud.onEnterXR = () => xr.state.enter();
    engine.onXRFrame = (ms, busy) => xr.watch(ms, busy);
    hud.tier(engine.quality.mode, tier.label, (mode) => {
      Quality.save(mode);
      const url = new URL(location.href);
      url.searchParams.delete('quality');
      location.replace(url);
    });
    input.onMenu = (opened) => game.menu(opened || !hud.paused);
    hud.onResume = () => game.menu(false);
    engine.onDowngrade = (before, after) => hud.toast(before === after
      ? `画面跟不上，已在 ${TIERS[after].label} 档内降低画质` : `已降档 ${TIERS[before].label} → ${TIERS[after].label}`, 5);
    const params = new URLSearchParams(location.search);
    const bench = params.has('bench') ? new Bench(engine, game, world, params.has('stereo')) : null;
    engine.start((dt, now, frame) => {
      if (xr.active) {
        if (!xr.begin(now, frame)) return false;
        game.update(dt, now);
        return xr.draw;
      }
      bench?.before();
      game.update(dt, now);
      return bench?.after();
    }, () => game.busy || !!bench);
    hud.ready();
    if (bench) Object.assign(window, { __bench: bench });
    // 仅 ?debug 时暴露，供 tests/walkthrough.mjs 与手动调试使用
    if (DEBUG) Object.assign(window, { __game: { engine, world, game, input, hud, xr } });
  } catch (error) {
    console.error(error);
    hud.fail('加载失败：请确认浏览器支持 WebGL 2，然后刷新重试');
  }
}

void boot();
