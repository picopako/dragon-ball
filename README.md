# Dragon Ball · 龙珠经典场景全空间体验

面向 PICO Space Pro（PICO OS 6 / WebXR）的龙珠经典场景沉浸式漫游项目。

## 第一期：天神殿之旅（卡林塔 → 云端神殿 → 精神与时间的房子）

### 体验动线

1. **卡林圣地 · 塔底入口（告别乌帕）**
   在直插云霄的卡林塔底部草地启程，小悟空召唤筋斗云，向守塔小男孩乌帕挥手道别，抬头仰望通天圣塔。
   ![卡林圣地·塔底入口](docs/concepts/01-korin-tower-base-upa.jpg)

2. **御云登霄 · 卡林塔中段（偶遇卡林仙人）**
   骑乘筋斗云盘旋上升，穿越金色阳光洒满的云海，途经卡林塔球形观景台时与拄着木杖挥手致意的卡林仙人打招呼，远望头顶如意棒连接着的天神殿。
   ![御云登霄·卡林塔中段](docs/concepts/02-nimbus-ascent-korin.jpg)

3. **天神殿全景（云端圣域）**
   冲破云层抵达悬浮于无垠云海之上的天神殿，360° 俯瞰标志性的白金半球浮岛、几何地砖广场、绿意棕榈与圆顶宫殿。
   ![天神殿全景](docs/concepts/03-kamis-lookout-panorama.jpg)

4. **神殿漫游（中庭与回廊）**
   落脚神殿广场自由漫步，穿梭于拱廊、棕榈庭院与悬空栏杆之间，在云端微风中步向神殿深处的宫殿大门。
   ![神殿漫游·中庭与回廊](docs/concepts/04-kamis-lookout-courtyard.jpg)

5. **精神与时间的房子（无垠纯白空间）**
   推开雕花大门踏入精神与时间的房子：近处是双座蓝金巨型沙漏与白顶起居建筑，向前几步地砖便消融于无边无际的纯白虚空之中。
   ![精神与时间的房子](docs/concepts/05-hyperbolic-time-chamber.jpg)

## 运行与构建

技术栈：Vite + TypeScript + Three.js，纯静态输出，模型全部由 Blender Python 脚本生成，不使用外部贴图或素材。

```bash
npm install
npm run dev        # 本地开发
npm run build      # 类型检查 + 构建到 dist/
npm run preview    # 预览 dist/
npm test           # 用本机 Chrome 走完整条动线（需先 build），截图存到 tests/shots/
npm run test:xr    # 用 iwer 模拟头显与手柄，走通全空间流程（需先 build）
npm run compare    # 与五张概念图同机位并排，存到 tests/shots/compare-*.png
npm run bench      # 固定机位帧率基准（需先 build，数分钟；可加 -- "双眼 High" 只测一组）
npm run regress    # High ÷ 画质全关的倍率，日常回归用
```

生成好的 GLB 已放在 `public/models/`，不重建模型时无需安装 Blender。

**Cloudflare Pages**：构建命令 `npm run build`，输出目录 `dist`，无需环境变量。资源使用相对路径，部署在子目录也能运行。

## 操作

推荐桌面端键鼠。点击「筋斗云！」开始，鼠标会被锁定，按 `Esc` 释放并打开暂停面板，点「继续」或面板以外恢复。

| 阶段 | 视角 | 操作 |
| --- | --- | --- |
| 升空 | 第三人称 | 自动沿航线前进；`A` `D` 左右，`W` `S` 快慢，`Space` `C` 升降，`Shift` 加速，鼠标环视，`Enter` 跳到神殿 |
| 步行 | 第一人称 | `WASD` 行走，`Shift` 奔跑，`Space` 跳跃，`E` 交谈，`F` 召唤筋斗云 |
| 骑云 | 第一人称，`V` 切换第三人称 | `W` 沿视线飞行，`S` 后退，`A` `D` 侧移，`Space` `C` 升降，`Shift` 加速，`F` 下云 |

- 左上角是六个旅程目标，`H` 显示或隐藏。
- 精神与时间的房子在广场东侧（面向主殿时的右手边）。走进圆顶建筑，再走入尽头的光门，就到纯白空间；从身后的光门返回。
- 跳出栏杆也没关系，筋斗云会接住你。
- `P` 显示或隐藏统计面板：FPS、帧时间、P95、CPU / GPU、draw call、三角面、画质与降档级数。
- 触屏设备左半屏拖动行走，右半屏拖动转视角，右下角为功能按钮。
- 标题页和暂停面板都可选画质，暂停面板还显示当前实际档位；游戏中更换需刷新，会回到开场。掉帧时自动降档，每一步都提示具体关了什么；档位名只按真实参数判定，例如「High（已降：环境光关、阴影 1024…）」。
- `?quality=auto|high|medium|low` 临时指定，`?stats` 直接打开统计面板。

### 全空间（PICO / WebXR）

用头显浏览器通过 HTTPS 打开页面，点「进入全空间」。

| 动作 | 手柄 | 手势 |
| --- | --- | --- |
| 步行 | 左摇杆，朝面前的方向走 | 用瞬移 |
| 瞬移（可上下台阶） | 按住扳机瞄准，松开传送 | 右手食指指向，捏合传送 |
| 骑云飞行 | 左摇杆，或扣扳机朝指向前进 | 抬右手，食指指向前进 |
| 转身 | 右摇杆左右，每次 30°；菜单可改平滑 | 右手握拳拖动 |
| 骑云升降 | 右摇杆上下，或指向上下方 | 指向上下方 |
| 加速 | 侧键 | 骑云时同时抬左手 |
| 交谈、进出光门 | 射线指向后扣扳机，或 `B` / `Y` | 指向后捏合 |
| 召唤 / 下云 | 按下摇杆，或菜单 | 菜单 |
| 菜单（筋斗云、时光屋、移动与设置） | `A` / `X` | 掌心向上一秒，或注视右下角徽记一秒 |

输入优先级是手柄、手势、注视。拿着手柄就用手柄；放下后约 3.5 秒且看得到手，才换成手势；两者都没有时用注视，注视停留 1 秒只能选中目标，**不会移动**。当前方式与按键说明常驻在视线下方，切换时会放大。瞬移走抛物线，打在台阶立面或坡面上时落到台沿内侧的平地，坐着也能上去。

真实走动会带动角色并参与碰撞。为减少眩晕，头显里不做镜头插值，切换视角用短白闪；升空时视角限速转向。

## 性能预算

目标 90 FPS，即每帧 11.1 ms。以下均为双眼合计，常量在 `src/core/quality.ts` 的 `BUDGET`。

| 项目 | 上限 |
| --- | --- |
| CPU | 4 ms，其中游戏逻辑 1.5 ms |
| GPU | 8 ms |
| draw call | 140（基准实测峰值 128；头显升空 112） |
| 三角面 | 90 万（基准峰值 85.1 万；头显升空 78.2 万） |
| 纹理显存（含阴影贴图） | 112 MB（实测 109.7 MB） |
| 全屏后处理 | 网页 High 1 个，其余 0 个 |

后三项上限定于内容较少时，来自当时的实测峰值 99 / 72.7 万 / 104 MB 加第三人称余量；内容增加后没有放宽。

| 档位 | 头显分辨率 | 注视点渲染 | MSAA | 网页 DPR 上限 × 系数 | 阴影 | 材质 | 后处理 | 积云 | LOD 距离 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| High | 0.85 | 0.5 | 开 | 1.5 × 0.9 | 2048 | 反照率 + 法线 + 天光补光，金属为 PBR | 仅网页 | 0.8 | 1.0 |
| Medium | 0.8 | 0.6 | 开 | 1.25 | 1024 | 反照率 + 法线 | 无 | 0.6 | 0.8 |
| Low | 0.72 | 0.8 | 关 | 1.0 | 无 | 顶点色 | 无 | 0.3 | 0.6 |

后处理在一个全屏 pass 里完成抗锯齿、墨线、泛光、色调映射和暗角。头显直接画进系统缓冲，保留原生 MSAA 与注视点渲染，因此**头显里没有墨线和泛光**。

自动降档：每 120 帧统计一次，超过两成的帧迟到且连续两次，就执行下一步，只降不升。网页交替执行降低像素比与同样的两级内容降档；头显第 1 级关环境光、阴影减到 1024，第 2 级关阴影、换顶点色材质与主体低模，两级都会减少积云、缩短 LOD 距离并提高注视点渲染强度；再跟不上只提示「已到最低画质」，**不降刷新率**。分辨率与 MSAA 在建立会话时定好，会话中途不改；画质选自动时会记住降到的档位，下次进入直接用更低的分辨率，MSAA 要刷新页面才变。

主要手段：贴图全场景共用一份，颜色与 AO 烘进顶点色；重复物件实例化，按距离切换 LOD 并剔除视野外个体，双眼共用一份结果；云海上下两半只画一半；单盏方向光，阴影只在切换区域时重绘；云的光照离线算好，运行时没有光线步进。

最近一次实测与未达标项见 `docs/concepts/NOTES.md`。单项成本用 `node tests/cost.mjs puffs:0.5 shadow:0` 归因，环境变量 `VIEWS=4,6` 选机位。

`npm run bench` 每帧等 GPU 画完再计时，每个机位测五轮，以 P95 的中位数判定，并列出每轮原始值；偏离 40% 以上的轮次作废重测；末尾另数头显升空一段的面数与 draw call。`npm run regress` 只比较 High 与画质全关的倍率，受后台负载影响小，适合日常回归。双眼数据是桌面 GPU 上的离屏模拟，**不能代替头显真机验收**；真机步骤见 `docs/PICO_VALIDATION.md`。

## 重新生成模型

使用 **Blender 5.3.1**，无界面运行：

```bash
/Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup \
  --python-exit-code 1 -P tools/blender/build_all.py
```

也可以用同版本的官方 `bpy` 模块（需要 Python 3.13），不必安装 Blender 应用：

```bash
python3.13 -m venv .venv
.venv/bin/pip install bpy==5.3.1
npm run models                      # 全部重建
npm run models -- lookout tower     # 只重建指定模块
```

`npm run models` 依次尝试环境变量 `BLENDER`、`.venv`、系统 Blender。

| 脚本 | 产物 | 内容 |
| --- | --- | --- |
| `lookout.py` | `lookout.glb` | 浮岛、广场、主殿、配殿、拱廊、精神时间屋外观、植被 |
| `timechamber.py` | `timechamber.glb` | 精神时间屋内的起居殿、双沙漏、前景拱门、反光地面 |
| `tower.py` | `tower.glb` | 卡林塔与塔顶观景台 |
| `sanctuary.py` | `sanctuary.glb` | 圣地草原、树林、帐篷、远山 |
| `characters.py`、`figure.py` | `korin` `goku` `upa` `kami` `.glb` | 四个角色与造型工具 |
| `wares.py` | （供其他脚本调用） | 室内近景陈设：器皿、木架、石块墙 |
| `nimbus.py` | `nimbus.glb` | 筋斗云 |
| `materials.py`、`textures.py` | `materials.glb` | 全部材质贴图与叶片图集，numpy 程序化生成 |
| `sky_clouds.py` | `puff_a.webp` `puff_b.webp` `sea.webp` | 体积云光照面片与云海高度、阴影 |
| `foliage.py` | （供其他脚本调用） | 棕榈、灌木、树、柏树等植被 |

`common.py` 是几何、材质和导出的公共库。`verify.py` 从指定观察点发射射线，检查有没有翻面或破洞：

```bash
RAW=1 npm run models -- tower       # 另存未压缩版供检查，不影响发布文件
.venv/bin/python tools/blender/verify.py tower.glb "5,-7,301.6;40,-40,300"
```

脚本与运行时之间靠命名约定衔接：`COL_*` 是只用于碰撞的低模，`LOD1_*` 是远景低模，`ANCHOR_*` 是出生点、光门和角色站位。共享网格的物体在加载时自动合并成实例化网格。

## 目录结构

- `docs/concepts/`：场景概念图与美术风格参考
- `docs/BLENDER_HANDOVER.md`：建模管线移交文档，接手改模型先读它
- `docs/PICO_VALIDATION.md`：头显真机验证步骤与记录表
- `tools/blender/`：建模脚本
- `public/models/`：生成的 GLB
- `src/core/`：渲染循环、输入、布局常量、画质分档与降档、统计、基准模式
- `src/world/`：模型加载、实例裁剪与 LOD、天空、云海、角色、区域与碰撞
- `src/player/`：升空航线、步行、筋斗云、镜头过渡
- `src/xr/`：全空间会话、手柄与手势、头显内字幕和白雾
- `src/ui/`：HUD 与样式
- `src/game.ts`、`src/story.ts`：玩法状态机、台词与目标
- 截图、`dist/`、日志等产物不进仓库，约定见移交文档第 11 节
- `tests/`：浏览器走查、全空间模拟、帧率基准、概念图对照；`zoom.mjs` 拍任意机位近景，`cost.mjs` 做成本归因

## 参考

做法移植自同系列项目 starflight 与 taohuayuan-pico：

- `src/xr/*.mjs` 来自 starflight 的 `xr/`。改动：直接导入 three；近裁剪面跟随场景；右摇杆上下改为升降；新增 `settle()`（角色移动后重新摆放双眼）和 `absorb()`（真实走动同步到碰撞体）。
- `src/core/quality.ts` 的机型判断、分档与只降不升的策略来自两者的 `quality`。
- `src/core/shadows.ts` 的四次采样与背光面跳过来自 starflight 的 `shadows.js`，已适配 three r188。
- 哑光材质用 Lambert、AO 进顶点色、WebP 与 meshopt 压缩，来自 starflight 的 `guanghan`。
- 双眼共用一份可见集、裁剪范围比镜片宽一圈，来自 taohuayuan-pico 的 `stereo.mjs`。
