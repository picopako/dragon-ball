# 模型管线移交文档

读者：要接手改模型的人。读完应能改一处形状、重建、在页面里看到结果，也能加一个全新模型。
代码以 `tools/blender/` 和 `src/world/assets.ts` 为准；本文与代码冲突时，信代码并更新本文。

## 1. 三分钟上手

```bash
python3.13 -m venv .venv && .venv/bin/pip install bpy==5.3.1   # 只需一次；bpy 要求 Python 3.13
npm install
npm run models -- tower          # 只重建卡林塔，产物 public/models/tower.glb
npm run build                    # 类型检查 + 打包；测试脚本读的是 dist/，改完模型必须先 build
node tests/zoom.mjs deck tower 9,303,22 0,300,0 50      # 近景截图 tests/shots/zoom-deck.png
```

没有 `.blend` 文件，也没有手工步骤：**脚本就是模型源文件**。不要在 Blender 里改 GLB 再存回去，下次重建会被覆盖。

| 命令 | 作用 |
| --- | --- |
| `npm run models` | 重建全部 |
| `npm run models -- lookout tower` | 重建指定模块（模块名＝脚本名） |
| `RAW=1 npm run models -- tower` | 不压缩，写到 `node_modules/.models-raw/`，不影响发布文件 |
| `RAW=1 .venv/bin/python tools/blender/verify.py tower.glb "5,-7,301.6;40,-40,300"` | 从若干 Blender 坐标发射射线，报告看到背面（即破洞）的比例；先跑上一条 |
| `npm run build` / `npx tsc --noEmit` | 打包 / 只查类型 |
| `npm test`、`npm run test:xr` | 桌面动线、头显动线 |
| `npm run compare` | 与五张概念图同机位并排 |

`build.sh` 依次尝试：环境变量 `BLENDER` → `.venv` 的 bpy → `/Applications/Blender.app` → `PATH` 里的 `blender`。

## 2. 文件职责

| 文件 | 产物 | 管什么 |
| --- | --- | --- |
| `build_all.py` | — | 入口；`MODULES` 列表决定可重建的模块 |
| `common.py` | — | `Builder` 几何累积器、材质表、AO、LOD、实例副本、锚点、导出；`spire`/`belvedere` 共用构件 |
| `textures.py` | — | 青花 `porcelain` 与叶片图集 `CELLS` 的画法。其余材质在 `src/surface/paint.ts`，由用户设备现画 |
| `materials.py` | `public/textures/{leaf_albedo,porcelain_albedo,gold_orm}.ktx2` | 调用 `common.library()` 写原始像素到 `.cache/textures`，再由 `tools/textures.mjs` 压缩 |
| `sky_clouds.py` | `public/textures/{sea,puff_a,puff_b}.ktx2` | 云海高度与阴影、积云六向光照面片（纯 numpy） |
| `foliage.py` | — | 棕榈、灌木、树、柏树、修剪球、草簇的生成函数 |
| `lookout.py` | `lookout.glb` | 天神殿 |
| `tower.py` | `tower.glb` | 卡林塔塔身 `shaft` 与观景台 `deck` |
| `sanctuary.py` | `sanctuary.glb` | 塔底草原、林带、岩崖、营地、远山 |
| `timechamber.py` | `timechamber.glb` | 时间屋内部；`gateway` 是单独的 Builder，因为它不投影 |
| `characters.py` | `korin` `goku` `upa` `kami` `.glb` | 四个角色，每个一份 |
| `figure.py` | — | 角色造型工具：放样、五官贴片、发束、手、部件层级 |
| `wares.py` | — | 室内近景陈设：旋制器皿、倒角木板、经卷架与架上器物、石块墙面 |
| `nimbus.py` | `nimbus.glb` | 筋斗云（环绕碗体的云带不在这里，走向改 `clouds.ts` 的 `RIBBON`；体素融合 → 平滑 → 减面） |
| `verify.py` | — | 翻面自检 |

## 3. 坐标与尺度

- 单位米。Blender Z 朝上，导出后 Y 朝上：**Blender `(x, y, z)` → three `(x, z, -y)`**。
- 模型正面朝 Blender **-Y**，即 three 的 +Z。

| 场景 | 脚本里的原点 | 运行时放到（three） |
| --- | --- | --- |
| 圣地 | 塔底中心，z=0 为地面 | `(0, 0, 0)` |
| 卡林塔 | 同上；观景台地面在 z=300（`DECK`） | `(0, 0, 0)` |
| 天神殿 | 广场中心，z=0 为平台面 | `(0, 600, 0)`，即 `LOOKOUT_Y` |
| 时间屋内部 | 返回光门一侧的房间中心 | `(8000, 0, 0)`，即 `VOID_ORIGIN` |
| 角色、筋斗云 | 脚底中心 | 由锚点或玩法代码摆放 |

- 塔、如意棒、天神殿**同一条竖直轴线**，不是水平隔开 300 m：塔顶观景台离地 300 m，神殿在它正上方 300 m。
- 布局常量在 `src/core/config.ts`。改高度时要同时改脚本常量与这里，如 `tower.DECK` ↔ `DECK_Y`。
- `config.ts` 的 `SUN_DIR` 与 `sky_clouds.py` 的 `SUN` 水平方向必须一致，否则云影方向会错。

## 4. Builder 约定

`Builder(name)` 按材质累积几何；`build()` 时**每种目标材质产出一个网格，也就是一个 draw call**。

```python
b, c = Builder('tower'), Builder('tower')     # 惯例：b 画、c 只做碰撞（材质名写 'COL'）
b.at(5, 0, 0, rot=PI / 4)                     # 设局部坐标系：绝对值，不累积；b.at() 复位
b.lathe('white', [(2, 0), (2, 3), (0, 3)], 48)
c.cyl('COL', 2, 2, 0, 3, 12)
b.at()
b.build(ao=1.6); c.build()
```

| 方法 | 用途 | 注意 |
| --- | --- | --- |
| `lathe` | 旋转体，剖面 `[(r, z)…]` | 点序：外侧自下而上、顶面由外向内，法线才朝外 |
| `cyl` `ring` `box` `ball` `dome` | 基本体 | `box` 的 z 是底面，不是中心 |
| `tube` | 沿折线的变径圆管 | 肢体、发束、线脚 |
| `wall` `round_wall` | 带拱洞的实体墙 | 洞口 `(中心, 半宽, 洞底 z, 起拱 z[, 花瓣数])`；弧墙正面是 -90° |
| `card` | 叶片面片 | 单元名见 `textures.CELLS` |
| `add` | 原始顶点与面 | 面逆时针为正面 |

`build()` 参数：

- `smooth_angle=38`：小于此夹角的边平滑，大于则硬边。
- `into='matte'`：除发光体外并成一种材质，供实例原型和角色使用，保证一次绘制。
- `ao=1.6`：环境光遮蔽的射线长度（米）；0 为不烘。建筑一般 1.4~1.8。
- `origin=(0, 0, 300)`：几何改存相对坐标，由节点平移还原，原因见第 7 节。

## 5. 材质、顶点色、贴图、AO

**写脚本时用“颜色名”，导出时并成“目标材质”。** `PALETTE` 给颜色，`TARGET` 给归并关系。例如 `red`、`blue`、`paint` 都并入 `matte`，颜色写进顶点色，因此只占一次绘制。

- 目标材质：`matte plaster tile stone relief roof gold wood rock grass leaf glow crystal cloud toon porcelain`。
- 一次性颜色用 `paint` 加 `color='#rrggbb'`；`color` 也可以是 `lambda v: (r, g, b)`，此时是**线性**值，`v` 是局部坐标。
- 最终颜色 = 贴图 albedo × 顶点色（调色板色 × `color` × AO）。所以有贴图的材质，调色板色应偏亮。
- 顶点色必须写成渲染用颜色层。`export()` 里的 `check_colors` 会断言 `COLOR_0` 存在，缺了会直接报错。
- GLB 只带材质名；运行时 `Materials.get()` 按名字取。多数材质的画法在 `src/surface/paint.ts`，改完刷新页面即可看到，不用重建任何模型；叶片与青花在 `textures.py`，改完跑 `npm run models -- materials`。
- UV 不手工展：`lathe` 沿圆周和弧长展开，`wall` 沿墙长展开，其余按法线盒式投影。`SIZE` 是一张贴图覆盖的米数。
- 金饰带：`gold` 贴图上半张是卷草纹，下半张是素金；`lathe(..., band=1)` 才会用到上半张。
- AO：`occlude()` 每顶点 20 条射线，最暗乘 0.55。它是逐顶点的，大平面顶点太稀时看不出接触阴影，要加段数。`crystal` 不参与遮挡，否则玻璃里的沙子会发灰。
- 焊接只在同一颜色名内进行，不同颜色之间不焊，避免串色。

改过 `lookout`、`tower`、`timechamber` 的造型后跑一次 `npm run light -- 模块名` 重烘间接光，否则光影对不上新造型。天神殿约需 2.5 分钟。

新增一种带贴图的材质：在 `src/surface/paint.ts` 写函数并登记到 `SEEDS`、`PAINTERS` → `src/world/studio.ts` 的 `NAMES`、`src/world/textures.ts` 的 `PAINTED` → `common.py` 的 `PALETTE`、`TARGET`（如需归并）、`SIZE` 各加一项。画法要求：四边可平铺；以像素计的量按边长缩放，512 与 2048 画出同一幅图案。

## 6. 命名规则：节点名 → 运行时行为

读取代码在 `src/world/assets.ts` 的 `buildStage()`（场景）与 `src/world/actor.ts`（角色）。

| 脚本写法 | GLB 节点名 | 运行时 |
| --- | --- | --- |
| `Builder('x').build()` | `x_<材质>` | 普通网格，材质换成共享材质 |
| 材质 `'COL'` | `COL_x` | 不渲染，进碰撞八叉树 |
| `link_copy(objs, …)` 放多份，再 `drop(objs)` | 共享同一网格 | 自动合并为 `InstancedMesh` |
| `lod(objs, 'x', ratio)` | `LOD1_x` | 同名实例的远景版。切换与剔除距离在 `src/world/instances.ts` 的 `RANGES`，键是 `x_<材质>`；**没有登记就永远不切换** |
| `anchor('korin', x, y, z, rot)` | `ANCHOR_korin` | `world.anchors.korin`，含世界位置与朝向；全部场景共用一张表，名字不能重复 |
| `figure.finish(name, …)` | `<名>_body` `_head` `_eyes` `_mouth` 或 `_lips` `_arm` `_armb` `_tail` `_sash` | `Actor` 按后缀找节点，绕其原点做动作 |
| `Builder('gateway')` | `gateway_*` | `world.ts` 按前缀关掉投影 |

正在使用的锚点：`landing palace_hall kami annex_0 annex_1 portal portal_exit chamber_lamp pole_top`（神殿）、`korin korin_landing pole_bottom`（塔）、`upa takeoff`（圣地）、`void_portal void_exit`（时间屋）。改名前先在 `src/` 里搜索。

## 7. 导出管线

`common.export()` 调用 Blender 自带的 glTF 导出器：

| 设置 | 值 | 为什么 |
| --- | --- | --- |
| 压缩 | `EXT_meshopt_compression` | 解码快；three 用 `MeshoptDecoder`，加载器已配置 |
| 位置精度 | 16 位尾数（导出器默认 12 位） | 见下 |
| 其他属性精度 | 保持 12 位 | 法线、UV、颜色看不出差别，不值得加体积 |
| 物体原点 | 塔身 z=140，观景台 z=300 | 见下 |
| `export_apply` | 关 | 修改器在脚本里已应用；打开会拆散共享网格，实例化失效 |
| 动画、相机、灯光 | 关 | 动作由 `Actor` 用代码驱动，灯光在 `sky.ts` |

**位置精度。** 导出器把一个顶点的三个分量编码成共用指数的定点数，步长由**离物体原点最远的分量**决定。12 位时，z≈300 m 处步长约 15 cm，30 cm 的窗框会变成锯齿。两个措施缺一不可：

1. `precise_positions()` 包装导出器的 `encode_attribute`，只对 `POSITION` 用 16 位，步长缩小 16 倍。
2. `build(origin=…)` 把几何挪到原点附近，步长再随坐标变小。

代价是总体积 +3%。经验：部件离脚本原点超过约 50 m 且有 5 cm 以下的细节，就给它单独的 Builder 和 `origin`。
`precise_positions()` 依赖 `io_scene_gltf2` 的内部名字（`MeshoptEncoder`、`EXP_FILTER_BITS`）。**升级 bpy 后第一件事是近看塔顶圆窗**：锯齿回来就说明补丁失效了。

**圣地森林。** `sanctuary.py` 的 `wood()` 给出林地密度，树、灌木、林下草丛和地面的林荫颜色都由它决定；摆放用 `ground()` 取网格上的实际高度，不要直接用 `height()`。340 m 外以整丛 `grove` 代替单棵。小径中线 `trail()` 与 `src/world/foliage.ts` 的 `TRAIL` 是同一条公式，改一处必须改另一处。`instances.ts` 的 `RANGES` 第三个数是换成贴片的距离。碰撞地面到 1067 m，须覆盖筋斗云的飞行上限 900 m。

**LOD。** `lod()` 用 Decimate 修改器按比例减面。神殿另有 `far_look()`：把整座建筑并成一个 7% 面数的哑光网格 `LOD1_lookout`，从地面仰望时替换全部内容；另外 `lookout_plaster` 与 `lookout_gold` 各有一份 35% 面数的 `LOD1_*`，不按距离切换，只在 Low 或降到底时整块替换（`Stage.simplify()`）。叶片面片减面会烂掉，因此 `foliage.py` 用 `near=False` 重新生成一版稀疏的。

## 8. 示例：从零加一个模型（铜锣）

以下步骤在干净的检出里实际走过一遍。

**① 写脚本** `tools/blender/gong.py`：

```python
"""铜锣架：示例模型。原点为架子底部中心，正面朝 -Y。"""
from common import Builder, anchor, export, reset


def build():
    reset()
    b, c = Builder('gong'), Builder('gong')
    for s in (-1, 1):
        b.cyl('wood', .13, .1, 0, 2.6, 12, s * 1.1, 0)
        b.box('wood', s * 1.1, 0, 0, .3, .9, .12)
        c.box('COL', s * 1.1, 0, 0, .3, .3, 2.6)
    b.box('wood', 0, 0, 2.5, 2.8, .2, .2)
    b.ball('gold', (0, 0, 1.5), (.75, .06, .75), 32, 12)
    for s in (-1, 1):
        b.tube('red', [(s * .4, 0, 2.13), (s * .4, 0, 2.52)], .025, 6)
    b.build(ao=.8)
    c.build()
    anchor('gong', 0, -2, 0)
    export('gong.glb')
```

**② 登记模块**：`build_all.py` 的 `MODULES` 末尾加 `'gong'`，然后 `npm run models -- gong`。

**③ 登记文件**：`src/world/assets.ts` 的 `FILES` 加 `'gong'`。它会自动下载，并进入 `ModelName` 类型。

**④ 放进世界**：`src/world/world.ts` 改五处：

```ts
// 1. stages 的类型
Record<'lookout' | 'tower' | 'sanctuary' | 'timechamber' | 'gong', Stage>
// 2. this.stages = { … } 里：three 坐标，Y 朝上
gong: buildStage(models.gong, new Vector3(6, 0, 84), materials),
// 3. 解构与碰撞体
const { lookout, tower, sanctuary, timechamber, gong } = this.stages;
this.colliders = [lookout, tower, sanctuary, timechamber, gong].map((s) => s.collider);
// 4. this.outdoors.add(…) 里加 gong.root
// 5. update() 里跟随圣地显隐
tower.root.visible = sanctuary.root.visible = this.stages.gong.root.visible = !above;
```

锚点无需登记，`world.anchors.gong` 直接可用。

**⑤ 看结果**：

```bash
npm run build && node tests/zoom.mjs gong ground 9,2.4,90 6,1.4,84 50
```

如果只是给现有场景加构件，不需要新文件：在对应脚本里写一个 `def gong(b, c)`，从该脚本的 `build()` 调用即可，draw call 不增加。**优先用这种办法**；只有需要单独加载、单独显隐或单独驱动动作时才拆成新 GLB。

## 9. 改角色

造型在 `characters.py`，工具在 `figure.py`。做法是**立体的大形 + 平面的脸**：头、衣服、头发、手是几何，眼、眉、嘴是投影到头部曲面上的薄片。

| 工具 | 用途 |
| --- | --- |
| `loft(b, rows, color, …)` | 沿样条放样椭圆截面，`rows` 每项 `(x, y, z, 半宽[, 半厚])`。`caps` 是两端圆头，衣领处要接近 0，否则圆头会包住脖子；`fold=folds(…)` 加衣褶 |
| `skull(b, 中心, r, color, shape, lats=, lons=)` | 对单位球逐点变形成头；`lats`/`lons` 自定经纬线，在皱纹处加密。天神的额纹间距只有 2 cm，默认 28 行刻不出来 |
| `Face(b, tree)` 的 `oval` `shape` `stroke` | 五官贴片，坐标是正视图的 (x, z)。`off` 是离曲面的高度，叠层间隔至少 1.5 mm |
| `lock` | 一缕发束、流苏、毛簇 |
| `hand(m, 变换, 肤色, 'open' / 'fist', s)` | 带手指的手；`s` 决定拇指在哪一侧；变换用 `pointing(手腕, 指向, 掌心朝向)` |
| `band(b, tree, [(角度, z)…])` | 贴着身体绕行的带子：领口、背带、头带 |
| `figure.finish(名, 部件)` | 建层级、统一烘 AO、导出 |

部件是 `{名: (Builder, 枢轴[, 父部件])}`，名字固定为 `body head eyes mouth lips fine arm armb tail sash`，除 `body` 外都可省略。`src/world/actor.ts` 按后缀取用：

- `body` 呼吸；`head` 轻摆；`eyes` 竖向压扁即眨眼，闭眼的黑线画在 `head` 上，平时被眼睛盖住。
- 嘴二选一：`mouth` 平时张开（小悟空、乌帕），`lips` 平时压扁藏在唇线后面（卡林仙人、天神）；说话时都按竖向缩放开合，枢轴放在嘴的高度。
- `fine` 放胡须一类的细毛，不描边：描边最少宽 1.6 mm，会把它们撑粗。
- `arm` 是挥手的那只，枢轴在哪一侧由模型决定，运行时自动取反；`tail`、`sash` 摆动。
- 没有骨骼蒙皮，关节处让两个部件互相插入一段，转动时才不露缝。

材质名是 `toon`：两段明暗（`assets.ts` 的 `TOON_LIGHT`）加沿法线外扩的描边（`actor.ts` 的 `outline()`，镜头 14～22 m 之间宽度收到零；角色 100 m 外整个不画）。

`figure.finish(far=比例)` 另存减面版 `<网格名>_far`，换用距离是 `new Actor()` 的 `range`：小悟空 4 m（第三人称跟随距离为 6.9～8.2 m），其余 16 m。运行时 `fuse()` 把减面版的所有部件并成一张网格，顶点记住所属部件、由着色器按部件矩阵摆放，因此加部件不会增加远景的绘制次数；所有部件必须共用 `toon` 材质与相同的顶点属性。

近景检查，0 度为正面：

```bash
ONLY=korin,kami npm run models -- characters && npm run build      # ONLY 只重建列出的角色
node tests/zoom.mjs a @goku 0,0.9,2.9 0.75 30 -- b @goku 38,1.0,2.9 0.75 30     # 方位角,眼高,距离  注视高度  视野
TIME=40.78 node tests/zoom.mjs blink @goku 20,0.9,2 0.95 30                      # 指定动作时刻，这一刻正在眨眼
```

### 四个角色的比例与改法

数值以 `characters.py` 各函数开头的说明为准，改了几何要同步改说明。单位米。

| 角色 | 总高 | 头高 : 总高 | 关键数值 | 想改什么 → 动哪里 |
| --- | --- | --- | --- | --- |
| 小悟空 | 1.21（含发 1.51） | 1 : 3.0 | 脸在 `kid_face()`，与乌帕共用 | 发束：`goku()` 里的 `lock` 列表 |
| 乌帕 | 约 1.5 | — | `gap=.03` 是双眼外移量 | 流苏：`upa()` 上层 22 缕 |
| 卡林仙人 | 0.70（不含耳） | 1 : 3.53 | 按设计单位建模，`Builder.at(scale=K)` 整体缩放；改身高只改 `HEIGHT`，并同步 `world.ts` 里含耳的高度 | 眼睛睁开程度：`OPEN`；吻部：`cat()` 的 `muzzle`；体型：`body = loft(...)` 每行是（x, y, z, 半宽, 半厚） |
| 天神 | 2.06（不含触角） | 1 : 4.34 | 额纹 4 道深 8 mm，耳长 0.25 | 皱纹位置与深度：`furrow()`；下颌宽窄：`elder()` 的 `side`；肤色双色：`SKIN`、`FOLD`；披褂褶子：`pleats` 每项是（离正中角度，深度，半宽） |

验收固定拍四张：全身正面、全身侧面、脸部特写、仰视 3/4。不要只拍半身，看不出头身比。

```bash
node tests/zoom.mjs korin-front @korin 0,0.45,1.55 0.40 34 -- korin-side @korin 90,0.45,1.55 0.40 34 \
  -- korin-face @korin 12,0.63,0.62 0.62 30 -- korin-low @korin 38,0.14,1.3 0.42 40
TIME=42 node tests/zoom.mjs kami-front @kami 0,1.2,4.6 1.15 36 -- kami-side @kami 90,1.2,4.6 1.15 36 \
  -- kami-face @kami -16,1.86,1.3 1.84 34 -- kami-low @kami -38,0.4,3.6 1.25 42
```

默认时刻 `TIME=40.5` 时天神正在眨眼，看眼睛要换成 42。
改身高后要一起改 `src/world/world.ts` 里 `new Actor(模型, 高度)`：气泡位置与对话时的视线都用它。
**概念图不等于原作。** 概念图 02 把卡林仙人画成圆胖笑脸猫，照抄会偏离漫画；动手前先列原作特征，再决定听谁的。

## 10. 室内近景陈设

原则：性能预算按**屏幕覆盖率**分配。人能凑到 1 m 看的东西给高模，20 m 外看不清的东西不花面数。

- 一间配殿的陈设合成一组 `annexware_*`，两间殿共用同一份网格（实例化）。9 m 内用高模，之外换 `LOD1_annexware_*`（圆周 8～24 段），48 m 外不画。距离在 `instances.ts` 的 `RANGES`。
- `Builder.near = 24` 之后，圆周段数低于 24 的旋转体会让构建直接报错。近景陈设都要设它，不要为了通过而调低。
- `turned()` 的外轮廓至少 7 圈，自动补内凹底足、足沿与口沿圆角、有厚度的内壁。
- `plank()` 自带倒角；木纹沿长边拉伸，端面压暗。不要用 `Builder.box('wood', …)` 做近景家具，它没有倒角，拼板缝也会横过来。
- 釉面材质 `porcelain`：贴图下部是青花纹样，顶端一条是空白釉，素色器皿取空白处再乘顶点色，因此所有器皿只占一次绘制。
- 加一种器皿：在 `VASES`、`BOWLS`、`CROCKS` 里加一行轮廓，再写进 `TIERS` 的某一层。

## 11. 仓库内容约定

| 进仓库 | 不进仓库（已在 `.gitignore`） |
| --- | --- |
| `src/`、`tools/blender/`、`tests/*.mjs`、配置文件 | `dist/`、`node_modules/`、`.venv*/`、`__pycache__/` |
| `public/models/*.glb`、`public/textures/*.ktx2`、`public/basis/`（运行时要加载） | `tests/shots/` 全部截图，包括 `compare-*.png` |
| 文档，以及 `docs/concepts/*.jpg` 五张概念图（设计输入） | `*.log`、基准原始输出、临时导出、`.DS_Store` |

PR 里的效果图放外部图床，不提交。开 PR 前检查一次，应当没有输出：

```bash
git ls-files | grep -E '^(dist|node_modules|tests/shots|\.venv)|\.(log|png)$|DS_Store'
```

## 12. 已知坑

| 现象 | 原因与做法 |
| --- | --- |
| Blender 应用在这台机器上起不来 | 改用官方 `bpy` 模块，功能相同；需要 Python 3.13 |
| 用 Cycles Metal 烘焙没有结果 | 已放弃。AO 用 BVH 射线，云用 numpy，不需要显卡 |
| 想无头渲染预览图 | 不用 Blender 渲染，用 `tests/zoom.mjs` 调本机 Chrome 拍真实画面，光照与材质才一致 |
| 改了模型页面没变 | 测试读 `dist/`，要先 `npm run build`；浏览器里强制刷新 |
| 圆形变锯齿、细杆粗细不一 | 顶点精度，见第 7 节 |
| 墙面像有破洞 | 面的绕序反了，背面被剔除。用 `verify.py` 查；`lathe` 多半是剖面点序反了 |
| 整片变纯白 | 顶点色没写进去；自己建网格时记得设 `active_color` 和 `render_color_index = 0` |
| 条纹闪烁 | 两个面共面。拉开至少 1 cm，远处能看到的地方要几厘米 |
| 弧墙贴图一格格错开 | 走了盒式投影。用 `wall`/`round_wall`，或给 `add` 传 `uvs` |
| 树冠像纸片 | 法线要从树冠中心向外（`normals=`），且 `leaf` 不能焊接顶点 |
| 实例没有合并 | 副本没有共享 mesh 数据；用 `link_copy`，不要复制网格 |
| 多出一个孤立实例 | 忘了 `drop()` 原型 |
| 站在空气里或穿墙 | 碰撞几何是单独写的，改了 `b` 别忘改 `c` |
| 随机布局变了 | `reset()` 固定种子为 7；在中途插入 `random` 调用会改变之后的全部布局，新内容用自己的 `random.Random(n)` |
