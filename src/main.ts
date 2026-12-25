import { DEBUG, MOBILE } from './core/config';
import { Engine } from './core/engine';
import { Input } from './core/input';
import { Quality } from './core/quality';
import { Game } from './game';
import { Nimbus } from './player/nimbus';
import { Hud } from './ui/hud';
import { Actor } from './world/actor';
import { loadModels, Materials } from './world/assets';
import { Sky } from './world/sky';
import { World } from './world/world';

async function boot() {
  const canvas = document.querySelector<HTMLCanvasElement>('#view')!;
  const input = new Input(canvas);
  const hud = new Hud(document.querySelector<HTMLElement>('#hud')!, input);
  try {
    const engine = new Engine(canvas, new Quality(MOBILE));
    const tier = engine.quality.now;
    const sky = new Sky(engine.scene, engine.renderer, tier.shadow);
    const materials = new Materials(tier.anisotropy, sky.environment);
    const models = await loadModels((r) => hud.progress(r));
    const world = new World(engine.scene, sky, models, materials, tier);
    materials.dress(models.goku);
    const nimbus = new Nimbus(models.nimbus, new Actor(models.goku, 1.6), world);
    engine.scene.add(nimbus.root);
    const game = new Game(engine, world, nimbus, input, hud);
    engine.start((dt, now) => game.update(dt, now), () => game.busy);
    hud.ready();
    // 仅 ?debug 时暴露，供 tests/walkthrough.mjs 与手动调试使用
    if (DEBUG) Object.assign(window, { __game: { engine, world, game, input, hud } });
  } catch (error) {
    console.error(error);
    hud.fail('加载失败：请确认浏览器支持 WebGL 2，然后刷新重试');
  }
}

void boot();
