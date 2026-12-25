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
```

生成好的 GLB 已放在 `public/models/`，不重建模型时无需安装 Blender。

**Cloudflare Pages**：构建命令 `npm run build`，输出目录 `dist`，无需环境变量。资源使用相对路径，部署在子目录也能运行。

## 操作

推荐桌面端键鼠。点击「筋斗云！」开始，鼠标会被锁定，按 Esc 释放，点击画面恢复。

| 阶段 | 视角 | 操作 |
| --- | --- | --- |
| 升空 | 第三人称 | 自动沿航线前进；`A` `D` 左右，`W` `S` 快慢，`Space` `C` 升降，`Shift` 加速，鼠标环视，`Enter` 跳到神殿 |
| 步行 | 第一人称 | `WASD` 行走，`Shift` 奔跑，`Space` 跳跃，`E` 交谈，`F` 召唤筋斗云 |
| 骑云 | 第一人称，`V` 切换第三人称 | `W` 沿视线飞行，`S` 后退，`A` `D` 侧移，`Space` `C` 升降，`Shift` 加速，`F` 下云 |

- 左上角是六个旅程目标，`H` 显示或隐藏。
- 精神与时间的房子在广场东侧（面向主殿时的右手边）。走进圆顶建筑，再走入尽头的光门，就到纯白空间；从身后的光门返回。
- 跳出栏杆也没关系，筋斗云会接住你。
- 触屏设备自动切换为低画质，左半屏拖动行走，右半屏拖动转视角，右下角为功能按钮。
- `?q=low` / `?q=high` 强制指定画质，`?debug` 显示帧率与 draw call。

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
| `timechamber.py` | `timechamber.glb` | 精神时间屋内的起居殿、双沙漏、渐隐地砖 |
| `tower.py` | `tower.glb` | 卡林塔与塔顶观景台 |
| `sanctuary.py` | `sanctuary.glb` | 圣地草原、树林、帐篷、远山 |
| `characters.py` | `korin` `goku` `upa` `kami` `.glb` | 四个低模角色 |
| `clouds.py` | `nimbus.glb` `clouds.glb` | 筋斗云与三种积云 |

`common.py` 是几何、材质和导出的公共库。`verify.py` 从指定观察点发射射线，检查有没有翻面或破洞：

```bash
.venv/bin/python tools/blender/verify.py tower.glb "5,-7,301.6;40,-40,300"
```

脚本与运行时之间靠命名约定衔接：`COL_*` 是只用于碰撞的低模，`ANCHOR_*` 是出生点、光门和角色站位。共享网格的物体在加载时自动合并成实例化网格。

## 目录结构

- `docs/concepts/`：场景概念图与美术风格参考
- `tools/blender/`：建模脚本
- `public/models/`：生成的 GLB
- `src/core/`：渲染循环、输入、布局常量
- `src/world/`：模型加载、天空、云海、角色、区域与碰撞
- `src/player/`：升空航线、步行、筋斗云、镜头过渡
- `src/ui/`：HUD 与样式
- `src/game.ts`、`src/story.ts`：玩法状态机、台词与目标
- `tests/walkthrough.mjs`：浏览器走查
