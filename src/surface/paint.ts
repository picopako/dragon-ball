// 各材质的画法：手绘感的色块 + 深褐色勾缝，而不是照片质感。全部可平铺，任意 2 的幂分辨率都画出同一幅图案。
// 以像素计的强度、半径与位移都按 n 与最初作画时的尺寸之比缩放。
import {
  blur, Canvas, cavity, cells, clip, fbm, fbmColumns, FINE, mod, normals, PI, rgb, Rng, sample, step, streak, TAU, type Field, type Rgb, type Seed,
} from './field.ts';

/** 一张画好的材质，都是 n×n。albedo 为 sRGB 字节；normal 是 x、y 交错的 0..2047；tone 是近景细节的明暗起伏，0.5 不变。 */
export interface Painting {
  n: number;
  albedo?: Uint8Array;
  normal: Uint16Array;
  tone?: Uint16Array;
  /** 粗糙度，只有金色有。 */
  rough?: Uint8Array;
}

const SEEDS = {
  tile: [0x6b00d0fb170ad4f8a9bbfcf88690096en, 0x5f8ac07ffe071c3b00016928186734bn],
  stone: [0xd8883e496d47dfac6cc161e471a4e179n, 0x6a860436549d788743aa67dd1e6eb5abn],
  plaster: [0x2e398eefa3f5cb22f45b8960ee5dbec5n, 0xeef1e9b02330da2fa1b4efab0cf5e63fn],
  roof: [0x622f74b75cecabb7f1e40aef25cafb5an, 0x9e709fa6a5882d81c695f8fe19a6260dn],
  gold: [0x2a78399ed97cc3f3894160692f30c126n, 0x7eddfe754e9151cfbadb498956bc61a5n],
  relief: [0x37aead6eb82d987dd525a076bdcb13cbn, 0x78bf9d4dece1af830ac5260cbf3201b3n],
  wood: [0x90032ae9301c65d58fc8e3434980b0a7n, 0x3b532b59957ad40a3b5267c90781bf85n],
  rock: [0xa74ec2e0379a1dcb4f082287d74ccd9an, 0x2df822903792d376acfc001258b945edn],
  grass: [0x38b480e5c3fee5eb5cc07ecf48923a08n, 0x8ec6de1cfef183316b47d7b07061ce7n],
  grain: [0x615c16322d4718997426a8606e6772e6n, 0xc6054f2af9d71514f993ca0aef38c1dn],
  trowel: [0xcea44f6798798f2aacbc7c9d68860ac8n, 0xfa505436c9a8416e66caf2e28d25abffn],
  crag: [0x3e24d90519a31e02dc3ec6202084feccn, 0x12db760c67ac3ca2cdbb49c2ebf9603fn],
} satisfies Record<string, Seed>;
export type PaintName = keyof typeof SEEDS;

/** 正在画的一个像素的颜色，边算边改。 */
class Ink {
  r = 0;
  g = 0;
  b = 0;

  set(c: Rgb, k = 1) {
    this.r = c[0] * k;
    this.g = c[1] * k;
    this.b = c[2] * k;
  }

  /** 从 a 到 b 取 t 处。 */
  between(a: Rgb, b: Rgb, t: number, k = 1) {
    this.r = (a[0] + (b[0] - a[0]) * t) * k;
    this.g = (a[1] + (b[1] - a[1]) * t) * k;
    this.b = (a[2] + (b[2] - a[2]) * t) * k;
  }

  /** 朝 c 混合。 */
  over(c: Rgb, t: number) {
    this.r += (c[0] - this.r) * t;
    this.g += (c[1] - this.g) * t;
    this.b += (c[2] - this.b) * t;
  }

  /** 按 t 的程度乘上 c。 */
  stain(c: Rgb, t: number) {
    this.r *= 1 + (c[0] - 1) * t;
    this.g *= 1 + (c[1] - 1) * t;
    this.b *= 1 + (c[2] - 1) * t;
  }

  put(out: Uint8Array, i: number) {
    out[i * 3] = clip(this.r) * 255 + 0.5;
    out[i * 3 + 1] = clip(this.g) * 255 + 0.5;
    out[i * 3 + 2] = clip(this.b) * 255 + 0.5;
  }
}

const ridge = (v: number) => 1 - Math.abs(v - 0.5) * 2;

/** 4 米一张：混铺石板 + 深色勾缝 + 磨损污渍（概念图 04 的庭院）。 */
function tile(n: number, rng: Rng): Painting {
  const wx = fbm(n, 6, 4, rng), wy = fbm(n, 6, 4, rng);
  // 不规则方砖：先分行，每行错缝，行内宽窄不一
  const rows = [0, 1, 2.05, 2.95, 4], cuts = [[0, 0.95, 2.1, 3.1, 4], [-0.5, 0.55, 1.5, 2.6, 3.5], [0, 1.15, 2, 3.05, 4], [-0.45, 0.5, 1.6, 2.5, 3.55]];
  const tones = ['#f3ead6', '#ead9b8', '#f7f1e4', '#dfc09a', '#efe2c6', '#e6cdaa', '#f1e6d2', '#e9dcc4'].map(rgb), pick = [0, 1, 2, 4, 6, 3, 0, 7, 2, 4, 5, 6, 1, 0, 2, 3];
  const f1 = fbm(n, 5, 6, rng, 0.6, 1), f2 = fbm(n, 16, 4, rng, 0.5, 1), tilts = rng.list(16), line = fbm(n, 4, 5, rng, 0.55);
  const water = rgb('#d8b98c'), split = rgb('#a8906c'), rub = rgb('#cfb68e'), joint = rgb('#7d6a50');
  const albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink();
  for (let j = 0, o = 0; j < n; j++) {
    for (let i = 0; i < n; i++, o++) {
      const X = mod(i / n + (wx[o] - 0.5) * 0.0105, 1) * 4, Y = mod(j / n + (wy[o] - 0.5) * 0.0105, 1) * 4;
      let row = 3;
      while (Y < rows[row]) row--;
      const cut = cuts[row], at = X >= cut[4] ? X - 4 : X;
      let k = 3;
      while (at < cut[k]) k--;
      const edge = Math.min(at - cut[k], cut[k + 1] - at, Y - rows[row], rows[row + 1] - Y) / 4, ident = row * 4 + k;
      const a = f1[o], tilt = tilts[ident], crack = step(0.985, 0.998, ridge(line[o])) * step(0.45, 0.6, f2[o]), grout = 1 - step(0.0022, 0.0052, edge);
      ink.set(tones[pick[ident]], 0.86 + 0.2 * a + 0.06 * tilt);
      ink.stain(water, step(0.52, 0.74, a) * 0.55);
      ink.over(split, crack * 0.7);
      ink.stain(rub, (1 - step(0.004, 0.02, edge)) * 0.55);
      ink.over(joint, grout * 0.92);
      ink.put(albedo, o);
      h[o] = step(0.0015, 0.009, edge) * 5 + a * 2.2 + f2[o] * 1.2 + tilt * 0.8 - crack * 1.5;
    }
  }
  return { n, albedo, normal: normals(h, n, (0.55 * n) / 1024) };
}

/** 6 米一张：3 米见方的大理石板，细灰金纹理、接缝与雨痕。 */
function stone(n: number, rng: Rng): Painting {
  const f = fbm(n, 4, 7, rng, 0.58, 1), g = fbm(n, 8, 5, rng, 0.5, 2), vein = new Float32Array(n * n);
  [[3, 0.012], [5, 0.008], [9, 0.006]].forEach(([count, wide], k) => {
    const r = fbm(n, count, 6, rng, 0.58), mask = fbm(n, 4, 3, rng);
    for (let o = 0; o < r.length; o++) {
      const v = Math.abs(r[o] - 0.5);
      if (v < wide) vein[o] = Math.max(vein[o], (1 - step(0, wide, v)) * step(0.42, 0.62, mask[o]) * (1 - 0.25 * k));
    }
  });
  const run = fbmColumns(n, 24, 5, rng), thin = streak(n, 48, rng, 'x'), wet = fbm(n, 5, 4, rng), shades = rng.list(4);
  const pale = rgb('#ece5d8'), white = rgb('#fbf8f0'), grey = rgb('#c9c2b8'), dark = rgb('#9a9088'), rain = rgb('#cbb994'), rim = rgb('#d9cbb2'), joint = rgb('#8b7d68');
  const albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink();
  for (let j = 0, o = 0; j < n; j++) {
    const Y = (j / n) * 2 % 1, low = Math.min(Y, 1 - Y);
    for (let i = 0; i < n; i++, o++) {
      const X = (i / n) * 2 % 1, edge = Math.min(low, X, 1 - X) / 2;
      ink.between(pale, white, step(0.3, 0.7, f[o]), 0.95 + 0.05 * shades[(j * 2 >= n ? 2 : 0) + (i * 2 >= n ? 1 : 0)]);
      ink.over(grey, step(0.55, 0.8, g[o]) * 0.35);
      ink.over(dark, vein[o] * 0.55);
      ink.over(rain, step(0.5, 0.62, run[i] * 0.5 + thin[i] * 0.5) * wet[o] * 0.35);
      ink.stain(rim, (1 - step(0.002, 0.016, edge)) * 0.5);
      ink.over(joint, (1 - step(0.0012, 0.003, edge)) * 0.9);
      ink.put(albedo, o);
      h[o] = step(0.001, 0.006, edge) * 4 + f[o] * 2 + g[o] - vein[o] * 0.6;
    }
  }
  return { n, albedo, normal: normals(h, n, (0.5 * n) / 1024) };
}

/** 4 米一张：手抹白灰墙，斑驳、细裂纹与淡淡的水痕；颜色由顶点色决定。 */
function plaster(n: number, rng: Rng): Painting {
  const f = fbm(n, 4, 7, rng, 0.6, 1), g = fbm(n, 12, 5, rng, 0.5, 2), line = fbm(n, 3, 6, rng, 0.6), mask = fbm(n, 4, 3, rng);
  const low = rgb('#f2ece1'), high = rgb('#ffffff'), warm = rgb('#efe2cb'), split = rgb('#b5a894');
  const albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink();
  for (let o = 0; o < h.length; o++) {
    const crack = step(0.985, 0.999, ridge(line[o])) * step(0.56, 0.7, mask[o]);
    ink.between(low, high, step(0.28, 0.62, f[o]));
    ink.over(warm, step(0.55, 0.78, g[o]) * 0.28);
    ink.over(split, crack * 0.55);
    ink.put(albedo, o);
    h[o] = f[o] * 3 + g[o] * 1.6 - crack * 1.6;
  }
  return { n, albedo, normal: normals(h, n, (0.55 * n) / 512) };
}

/** 2 米一张：8 行鱼鳞琉璃瓦，每片中鼓、下沿有厚度和阴影。灰度，颜色由顶点色决定。 */
function roof(n: number, rng: Rng): Painting {
  const count = 8, tones = rng.list(count * count), best = new Float32Array(n * n), tone = new Float32Array(n * n), lip = new Float32Array(n * n);
  for (let j = 0, o = 0; j < n; j++) {
    const y = (j / n) * count, top = Math.floor(y);
    for (let i = 0; i < n; i++, o++) {
      // 每片瓦的圆弧下沿盖住下面一排：自上而下找，第一片真正盖住这里的就是最外层
      for (let k = top; k > top - 3; k--) {
        const cx = (i / n) * count + 0.5 * mod(k, 2), u = (cx % 1) - 0.5, d = y - k - (0.5 - Math.sqrt(Math.max(0, 0.25 - u * u))) * 0.9;
        if (d <= 0 || y - k >= 2.2) continue;
        best[o] = (Math.cos(u * PI) * 0.75 + 0.25) * 0.8 + 1 - clip(d, 0, 1.2) * 0.75;
        tone[o] = tones[mod(k, count) * count + (Math.floor(cx) % count)];
        lip[o] = 1 - step(0.02, 0.1, d);
        if (d < 1.05) break;
      }
    }
  }
  const f = fbm(n, 6, 5, rng, 0.5, 2), gap = cavity(best, n, Math.round((6 * n) / 1024), 2.5), jade = rgb('#e8fff6');
  const albedo = new Uint8Array(n * n * 3), ink = new Ink();
  for (let o = 0; o < best.length; o++) {
    const shade = clip(0.62 + 0.3 * step(0.4, 1.5, best[o]) + 0.16 * tone[o] + 0.08 * f[o]), seam = 1 - step(0.02, 0.3, gap[o] - 0.55);
    ink.set(jade, 1);
    ink.r = shade * (1 + (ink.r - 1) * tone[o]);
    ink.g = shade;
    ink.b = shade * (1 + (ink.b - 1) * tone[o]);
    const k = 1 - 0.5 * clip(lip[o] * 0.75 + seam * 0.3);
    ink.r *= k;
    ink.g *= k;
    ink.b *= k;
    ink.put(albedo, o);
    best[o] = best[o] * 6 + f[o];
  }
  return { n, albedo, normal: normals(best, n, (0.62 * n) / 512) };
}

/** 上半张是卷草浮雕饰带（沿 u 重复 2 组），下半张是素金。 */
function gold(n: number, rng: Rng): Painting {
  const c = new Canvas(n, 2);
  for (let k = 0; k < 2; k++) {
    const x = k + 0.5, up = k ? -1 : 1;
    c.stroke(Array.from({ length: 25 }, (_, t) => [x - 0.5 + t / 24, 1.5 + up * 0.17 * Math.sin((PI * t) / 24)] as const), 0.034); // 主茎
    c.scroll(x - 0.02, 1.5 - up * 0.1, 0.17, up * PI * 0.75, -up * TAU * 1.15, 0.03);
    c.scroll(x + 0.33, 1.5 + up * 0.17, 0.11, -up * PI * 0.5, up * TAU, 0.024);
    c.scroll(x - 0.31, 1.5 + up * 0.22, 0.085, up * PI * 0.1, up * TAU, 0.02);
    for (let s = 0; s < 3; s++) { // 叶片
      const a = up * (0.5 + s * 0.5);
      c.stroke([[x + 0.06 + s * 0.03, 1.5 - up * 0.02], [x + 0.06 + 0.17 * Math.cos(a), 1.5 + 0.17 * Math.sin(a)]], 0.026, 0.8);
    }
  }
  for (const [y, w] of [[1.07, 0.035], [1.93, 0.035], [1.14, 0.012], [1.86, 0.012]]) c.stroke([[0, y], [2, y]], w);
  for (let k = 0; k < 24; k++) for (const y of [1.105, 1.895]) c.stroke([[(k + 0.5) / 12, y], [(k + 0.5) / 12 + 1e-4, y]], 0.02, 0.9);
  const f = fbm(n, 8, 5, rng, 0.5, 2), low = rgb('#ece0c8'), high = rgb('#fffaf0'), deep = rgb('#bba888');
  const albedo = new Uint8Array(n * n * 3), rough = new Uint8Array(n * n), h = new Float32Array(n * n), ink = new Ink();
  for (let o = 0; o < h.length; o++) {
    const v = c.a[o], line = step(0.02, 0.28, v);
    if (o < h.length / 2) {
      ink.between(low, high, f[o]);
      h[o] = f[o] * 1.2;
      rough[o] = clip(0.3 + 0.22 * f[o]) * 255 + 0.5;
    } else {
      ink.between(deep, high, clip(line * 0.75 + v * 0.25), 0.88 + 0.2 * f[o]);
      h[o] = v * 5 + f[o];
      rough[o] = clip(0.62 - 0.36 * line) * 255 + 0.5;
    }
    ink.put(albedo, o);
  }
  return { n, albedo, normal: normals(h, n, (0.8 * n) / 1024), rough };
}

/** 塔身浮雕：两条饰带加两组拱形花格，刻痕带深色积灰（概念图 01 / 02）。 */
function relief(n: number, rng: Rng): Painting {
  const c = new Canvas(n, 4);
  for (const y of [0, 0.12, 0.78, 0.9, 2, 2.12, 2.78, 2.9]) c.stroke([[0, y], [4, y]], 0.035); // 横线脚
  for (let k = 0; k < 4; k++) { // 卷草带
    for (const [y, up] of [[0.45, 1], [2.45, -1]]) {
      const s = k % 2 ? up : -up;
      c.stroke(Array.from({ length: 21 }, (_, t) => [k + t / 20, y + s * 0.15 * Math.sin((PI * t) / 20)] as const), 0.034);
      c.scroll(k + 0.5, y - s * 0.07, 0.17, s * PI * 0.75, -s * TAU * 1.1, 0.03);
      c.scroll(k + 0.12, y - s * 0.14, 0.08, 0, s * TAU, 0.02);
      c.scroll(k + 0.88, y - s * 0.14, 0.08, PI, -s * TAU, 0.02);
    }
  }
  for (let k = 0; k < 4; k++) { // 拱形花格
    const x = k + 0.5;
    for (const [r, w] of [[0.42, 0.03], [0.34, 0.018]]) {
      c.stroke([[x - r, 1.02], [x - r, 1.5]], w).stroke([[x + r, 1.02], [x + r, 1.5]], w).arc(x, 1.5, r, 0, PI, w);
    }
    for (let a = 0; a < 8; a++) {
      const p = Math.cos((TAU * a) / 8), q = Math.sin((TAU * a) / 8);
      c.stroke([[x + 0.06 * p, 1.42 + 0.06 * q], [x + 0.2 * p, 1.42 + 0.2 * q]], 0.034, 0.9);
    }
    c.arc(x, 1.42, 0.24, 0, TAU, 0.016).arc(x, 1.42, 0.05, 0, TAU, 0.04).stroke([[x - 0.24, 1.08], [x, 1.16], [x + 0.24, 1.08]], 0.022);
    for (const s of [1, 0.62]) { // 菱格
      c.stroke([[x - 0.4 * s, 3.45], [x, 3.45 + 0.42 * s], [x + 0.4 * s, 3.45], [x, 3.45 - 0.42 * s], [x - 0.4 * s, 3.45]], 0.026);
    }
    c.arc(x, 3.45, 0.1, 0, TAU, 0.04);
    for (const s of [-1, 1]) c.scroll(x + 0.5, 3.45 + s * 0.27, 0.11, (-s * PI) / 2, s * TAU, 0.022);
  }
  const h = c.a, f = fbm(n, 5, 7, rng, 0.58, 1), g = fbm(n, 20, 4, rng, 0.5, 2), dust = cavity(h, n, Math.round((14 * n) / 2048), 1);
  const low = rgb('#d8cdb9'), high = rgb('#f6f1e6'), dirt = rgb('#a8947a'), line = rgb('#8d7a62'), warm = rgb('#dccbaa');
  const albedo = new Uint8Array(n * n * 3), ink = new Ink();
  for (let o = 0; o < h.length; o++) {
    const v = h[o];
    ink.between(low, high, clip(0.35 + 0.65 * step(0, 0.5, v) + (f[o] - 0.5) * 0.7));
    ink.stain(dirt, 1 - dust[o]);
    ink.over(line, step(0.02, 0.1, v) * (1 - step(0.12, 0.4, v)) * 0.7);
    ink.stain(warm, step(0.55, 0.75, g[o]) * 0.4);
    ink.put(albedo, o);
    h[o] = v * 9 + f[o] * 1.8 + g[o] * 0.8;
  }
  return { n, albedo, normal: normals(h, n, (0.6 * n) / 1024) };
}

/** 1 米一张：四块竖木板。细纤维、年轮条纹、宽色带都沿板长拉伸，再由低频场推弯。 */
function wood(n: number, rng: Rng): Painting {
  const a = streak(n, 200, rng, 'x'), b = streak(n, 96, rng, 'x'), c = streak(n, 28, rng, 'x'), bend = fbm(n, 3, 4, rng), tones = rng.list(4);
  const line = a.map((v, i) => v * 0.25 + b[i] * 0.4 + c[i] * 0.35), dark = rgb('#94683f'), pale = rgb('#f4d6a8'), joint = rgb('#4b321d');
  const albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink();
  for (let j = 0, o = 0; j < n; j++) {
    for (let i = 0; i < n; i++, o++) {
      const at = (i / n) * 4, plank = at % 1, edge = Math.min(plank, 1 - plank), v = sample(line, i + ((bend[o] - 0.5) * 120 * n) / 1024);
      ink.between(dark, pale, clip((v - 0.5) * 1.7 + 0.45 + (tones[Math.floor(at)] - 0.5) * 0.3));
      ink.over(joint, (1 - step(0.01, 0.035, edge)) * 0.9);
      ink.put(albedo, o);
      h[o] = step(0, 0.07, edge) * 4 + v * 1.5;
    }
  }
  return { n, albedo, normal: normals(h, n, (0.6 * n) / 512) };
}

/** 8 米一张：带横向层理与竖向裂隙的岩壁。 */
function rock(n: number, rng: Rng): Painting {
  const f = fbm(n, 4, 7, rng, 0.6, 1), g = fbm(n, 10, 5, rng, 0.6, 2), d = fbm(n, 3, 3, rng), px = n / 1024;
  const a = streak(n, 10, rng, 'y'), b = streak(n, 28, rng, 'y'), layers = a.map((v, i) => v * 0.55 + b[i] * 0.45);
  const p = streak(n, 12, rng, 'x'), q = streak(n, 34, rng, 'x'), columns = p.map((v, i) => v * 0.6 + q[i] * 0.4);
  const low = rgb('#c0a68c'), high = rgb('#fff1d8'), deep = rgb('#6d5a4a'), albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink();
  for (let j = 0, o = 0; j < n; j++) {
    for (let i = 0; i < n; i++, o++) {
      const layer = sample(layers, j + (d[o] - 0.5) * 120 * px), column = sample(columns, i + (g[o] - 0.5) * 140 * px);
      ink.between(low, high, step(0.25, 0.75, clip(layer * 0.35 + column * 0.45 + f[o] * 0.3)));
      ink.over(deep, step(0.62, 0.9, 1 - column) * step(0.45, 0.7, g[o]) * 0.8);
      ink.put(albedo, o);
      h[o] = layer * 4 + column * 6 + f[o] * 5;
    }
  }
  return { n, albedo, normal: normals(h, n, (0.7 * n) / 512) };
}

/** 6 米一张：一簇簇手绘草叶笔触，明暗两层；整体色相由顶点色决定。 */
function grass(n: number, rng: Rng): Painting {
  const f = fbm(n, 4, 5, rng), low = rgb('#b9cf8a'), high = rgb('#dceca8'), blade = rgb('#8fb356'), sun = rgb('#f4f7b4'), px = n / 1024;
  const albedo = new Uint8Array(n * n * 3), h = new Float32Array(n * n), ink = new Ink(), count = 7000;
  for (let o = 0; o < h.length; o++) {
    ink.between(low, high, step(0.3, 0.7, f[o]));
    ink.put(albedo, o);
  }
  const xs = rng.list(count), ys = rng.list(count);
  for (let k = 0; k < count; k++) {
    const long = rng.uniform(12, 30) * px, wide = rng.uniform(1.6, 3.2) * px, a = PI / 2 + rng.normal(0, 0.55), c = Math.cos(a), s = Math.sin(a);
    const tone = 0.68 + 0.34 * (k / count) + rng.uniform(-0.08, 0.08), glow = Math.max(0, tone - 0.72), x = xs[k] * n, y = ys[k] * n;
    const base: Rgb = [blade[0] * tone + sun[0] * glow, blade[1] * tone + sun[1] * glow, blade[2] * tone + sun[2] * glow];
    for (let j = Math.floor(y - 8 * px); j < y + 38 * px; j++) {
      for (let i = Math.floor(x - 34 * px); i < x + 34 * px; i++) {
        const dx = i - x, dy = j - y, u = (dx * c + dy * s) / long;
        if (u <= 0 || u >= 1 || Math.abs(-dx * s + dy * c - 5 * px * u * u * c) >= wide * (1 - u)) continue;
        const o = mod(j, n) * n + mod(i, n);
        ink.set(base, 0.72 + 0.4 * u);
        ink.put(albedo, o);
        h[o] = u * 1.6 + (k / count) * 2;
      }
    }
  }
  return { n, albedo, normal: normals(blur(h, n, Math.round(px)), n, 0.7 * px) };
}

/** 近景细节收尾。去掉大于约 3 厘米的起伏：大块斑驳由主贴图管，这里留着会显脏，还看得出重复。 */
function detail(h: Field, tone: Field, n: number, strength: number): Painting {
  const low = blur(h, n, Math.floor(n / 24)), broad = blur(tone, n, Math.floor(n / 40)), out = new Uint16Array(n * n);
  let mean = 0;
  for (let o = 0; o < h.length; o++) {
    h[o] -= low[o];
    mean += tone[o] - broad[o];
  }
  mean /= h.length;
  for (let o = 0; o < h.length; o++) out[o] = clip(0.5 + tone[o] - broad[o] - mean) * FINE + 0.5;
  return { n, normal: normals(h, n, (strength * n) / 1024), tone: out };
}

/** 石材：晶粒、针眼小孔，加几道打磨留下的浅划痕。 */
function grain(n: number, rng: Rng): Painting {
  const crystal = cells(n, 110, rng).ident, big = cells(n, 26, rng), small = cells(n, 70, rng), f = fbm(n, 12, 6, rng, 0.62, 1), c = new Canvas(n);
  for (let k = 0; k < 70; k++) {
    const x = rng.random(), y = rng.random(), a = rng.normal(0.5, 0.5), long = rng.uniform(0.05, 0.22);
    c.stroke([[x, y], [x + long * Math.cos(a), y + long * Math.sin(a)]], rng.uniform(0.0008, 0.0018), rng.uniform(0.3, 0.9));
  }
  const soft = blur(crystal, n, Math.round(n / 1024)), h = new Float32Array(n * n), tone = new Float32Array(n * n);
  for (let o = 0; o < h.length; o++) {
    const pit = Math.max((1 - step(0.05, 0.2, big.near[o])) * step(0.55, 0.75, big.ident[o]), (1 - step(0.08, 0.26, small.near[o])) * step(0.72, 0.85, small.ident[o]) * 0.7);
    h[o] = f[o] * 5 + soft[o] * 0.8 - pit * 3.2 - c.a[o] * 1.1;
    tone[o] = (f[o] - 0.5) * 0.34 + (crystal[o] - 0.5) * 0.07 - pit * 0.22 - c.a[o] * 0.05;
  }
  return detail(h, tone, n, 0.42);
}

/** 灰泥：一道道抹刀弧痕，边缘略鼓，夹细砂。 */
function trowel(n: number, rng: Rng): Painting {
  const h = new Float32Array(n * n), tone = new Float32Array(n * n);
  for (let k = 0; k < 90; k++) {
    const x = rng.random() * n, y = rng.random() * n, a = rng.uniform(0, PI), long = rng.uniform(0.1, 0.24) * n, wide = rng.uniform(0.025, 0.06) * n, lift = rng.random() * 0.5;
    const c = Math.cos(a), s = Math.sin(a), rx = long * Math.abs(c) + wide * 1.8 * Math.abs(s), ry = long * Math.abs(s) + wide * 1.8 * Math.abs(c);
    for (let j = Math.floor(y - ry); j <= y + ry; j++) {
      for (let i = Math.floor(x - rx); i <= x + rx; i++) {
        const dx = i - x, dy = j - y, u = (dx * c + dy * s) / long, v = (-dx * s + dy * c) / wide + u * u * 0.8;
        if (Math.abs(u) >= 1 || Math.abs(v) >= 1) continue;
        const m = step(1, 0.75, Math.abs(u)) * step(1, 0.9, Math.abs(v)), o = mod(j, n) * n + mod(i, n);
        h[o] += (v * 0.5 + lift + 0.25 * v ** 4 - h[o]) * m;
      }
    }
  }
  const f = fbm(n, 14, 6, rng, 0.6, 1), sand = cells(n, 90, rng), soft = blur(h, n, Math.round(n / 1024));
  for (let o = 0; o < h.length; o++) {
    const speck = (1 - step(0.1, 0.3, sand.near[o])) * step(0.6, 0.8, sand.ident[o]);
    tone[o] = (h[o] - 0.5) * 0.08 + (f[o] - 0.5) * 0.3 - speck * 0.07;
    f[o] = soft[o] * 3.4 + f[o] * 4 + speck * 1.1;
  }
  return detail(f, tone, n, 0.42);
}

/** 岩面：棱脊、碎裂的小面和裂缝。 */
function crag(n: number, rng: Rng): Painting {
  const line = fbm(n, 6, 6, rng, 0.55), big = cells(n, 16, rng), small = cells(n, 44, rng), f = fbm(n, 10, 6, rng, 0.62, 1), h = new Float32Array(n * n), tone = new Float32Array(n * n);
  for (let o = 0; o < h.length; o++) {
    const crack = step(0.8, 0.97, 1 - Math.abs(line[o] - 0.5) * 4), d = big.near[o], t = big.ident[o];
    h[o] = (t * 0.8 - d) * 7 + (small.ident[o] * 0.6 - small.near[o]) * 2.4 + f[o] * 7 - crack * 4;
    tone[o] = (f[o] - 0.5) * 0.6 + (t - 0.5) * 0.13 + (0.4 - d) * 0.1 - crack * 0.24;
  }
  return detail(blur(h, n, Math.round(n / 1024)), tone, n, 0.5);
}

const PAINTERS: Record<PaintName, (n: number, rng: Rng) => Painting> = { tile, stone, plaster, roof, gold, relief, wood, rock, grass, grain, trowel, crag };

/** 上下翻转：作画时第 0 行在底部，GLB 的贴图坐标从顶部算起。 */
function flip<T extends Uint8Array | Uint16Array>(a: T, n: number) {
  const row = a.length / n, keep = a.slice(0, row);
  for (let top = 0, end = a.length - row; top < end; top += row, end -= row) {
    keep.set(a.subarray(top, top + row));
    a.copyWithin(top, end, end + row);
    a.set(keep, end);
  }
}

export function paint(name: PaintName, n: number) {
  const p = PAINTERS[name](n, new Rng(SEEDS[name]));
  for (const a of [p.albedo, p.normal, p.tone, p.rough]) if (a) flip(a, n);
  return p;
}
