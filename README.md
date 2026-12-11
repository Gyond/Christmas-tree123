# 静夜 · 圣诞 — 粒子圣诞树 + 手势装置

一棵由 1800–3500 个粒子组成的圣诞树。打开就是树；握拳开场，灯点沿树身点亮、树顶星爆一次；
张开手掌，粒子带着照片散开铺满全屏，手的移动把粒子拨成旋涡。零外链、零 npm、零构建、零网络请求。

---

## 1. 怎么跑

**双击 `start.bat`**（默认 `8188` 端口，会自动打开浏览器），或手动：

```bat
C:\Users\17492\AppData\Local\Programs\Python\Python314\python.exe serve.py
```

然后打开 **http://127.0.0.1:8188/**

> **摄像头必须在 `http://127.0.0.1:8188/` 下打开。直接双击 `index.html`（`file://`）浏览器不会给摄像头权限**，
> 页面会说明原因并自动切到「指针模式」。手机与电脑同一 Wi-Fi 时，用控制台打印的局域网地址打开即可（竖屏可用）。

`serve.py` 的参数：`python serve.py 9000` 换端口；端口被占用时自动往后找 8 个；所有响应带
`Cache-Control: no-store`，改完文件刷新即生效。

---

## 2. 怎么玩

| 动作 | 结果 |
| --- | --- |
| 首次 **握拳** | 正式开场：灯点沿树身依次点亮、树顶星爆一次、左栏 "Merry Christmas" 浮现又淡出、提示语换掉 |
| **张开手掌** | 粒子从树形散开、铺满全屏；已上传的照片同时错峰浮现 |
| 散开后 **握拳** | 粒子重新汇聚成圣诞树，照片收回、完全不可见 |
| 散开时**移动手** | 掌心附近形成柔和推力/旋涡，有惯性与回弹；手挥得越快扰动越强 |
| 手离开画面 | 粒子缓慢飘回一团松散的云（不回树、也不静止） |
| 树形态下移动手 | 只有极轻微的呼吸扰动，不会把树吹散 |

**姿态判定**：需要连续多帧一致、稳定保持 340ms 才切换，切换后有 800ms 冷却；
丢手、画面过暗/逆光的帧一律不触发，也不会让画面卡在散开与树形的中途（粒子的 `mix` 是弹簧，永远朝目标收敛）。

**键盘**（无摄像头时也给全）：

| 键 | 作用 |
| --- | --- |
| `F` | 握拳（开场 / 收回树形） |
| `O` | 张开手掌（散开） |
| `P` | 选照片（可多选） |
| `H` / `?` | 玩法说明 |
| `Esc` | 关说明 |

**指针模式**（无摄像头 / 拒绝授权 / 过暗时的兜底，也是设计内的第二种玩法）：
指针位置＝手的位置，`F`/`O` 切姿态；手机上点一下画面切换。顶栏不出现任何"降级"字样，
只是把「指针模式」当成一种玩法标出来（左下角的胶囊标签）。

---

## 3. 照片

- 点底部「照片」或把图片**直接拖进整个窗口**，可一次多选；上限 **12 张**，底部托盘可逐张移除（×）。
- 读取时就**降采样到长边 ≤ 512**，再转成内部 canvas；单张上限 40MB，超出或非图片会明确提示，不会把内存吃爆。
- **树形态下照片完全隐藏**：canvas 不画（`opacity → 0` 且 `mix < 0.01` 直接 return），
  底部托盘也一起收起（`[data-mode="tree"] .tray { display: none }`），DOM 里不出现缩略图。
- **散开形态**：照片作为漂浮的「照片卡」插在粒子之间——细边、柔光、轻投影、轻微自转、错落视差，
  比粒子更重、更黏（受手场影响更慢更大）。出现是一次性错峰淡入（每张 0.16–0.62 的延迟），不会齐刷刷弹出。
- 显隐跟粒子的 `mix` 走同一条曲线（照片在 `mix ≈ 0.16 + 0.46·delay` 处开始浮现），所以来回切换不穿帮。

---

## 4. 结构

```
xmas-particle/
├─ index.html            入口（无外链；含最早执行的错误收集脚本）
├─ serve.py              本地静态服务（8188 / no-store / favicon 204）
├─ start.bat             双击启动
├─ css/
│  ├─ base.css           变量、排版、按钮、reduced-motion
│  └─ ui.css             布局、坞、托盘、预览窗、开场字、帮助、toast、移动端
├─ js/
│  ├─ core/              纯逻辑（可脱离 DOM 在 node 里跑）
│  │  ├─ math.js         clamp / smoothstep / 缓动 / 弹簧
│  │  ├─ rng.js          mulberry32 + 字符串散列
│  │  ├─ tree-layout.js  锥形树、树干、顶部星、灯带、雪、星尘
│  │  ├─ scatter-layout.js 三层散开分布（银河带 / 星云团 / 星尘）+ 照片避让
│  │  ├─ photo-layout.js  照片卡槽位（避让树、避让文案、错落大小）
│  │  ├─ state.js        模式机 + 开场时间线 + igniteWave
│  │  ├─ gesture-gate.js 姿态防抖 / 冷却 / 置信度
│  │  └─ stage-map.js    掌心帧 → 归一化坐标、镜像、裁切、平滑
│  ├─ app/               带 DOM 的装配层
│  │  ├─ main.js         装配 + 每帧 + 生命周期 + 摄像头/指针切换
│  │  ├─ particles.js    Canvas2D 粒子积分（树⇄散开弹簧、手场、呼吸、闪烁）
│  │  ├─ renderer.js     夜空、粒子、树顶星、照片卡、手场、闪光、暗角
│  │  ├─ sprites.js      预渲染辉光 sprite（离屏 canvas，替代逐粒子 shadowBlur）
│  │  ├─ photos.js       上传、降采样、照片卡物理、命中测试
│  │  ├─ hand-source.js  摄像头源（包 vision/hand.js）与指针模拟源、平滑器
│  │  ├─ ui.js           DOM/交互（按钮、托盘、键盘、拖拽、帮助、toast、live region）
│  │  └─ qa.js           六个 QA 状态的冻结帧 + 程序化假照片
│  └─ vision/            直接复制自 xmas-gesture 的手势传感器（未改动，见 5.）
└─ tests/
   ├─ test-core.mjs      纯逻辑单测（63 例）
   ├─ smoke-render.mjs   无浏览器渲染管线冒烟（65 项：六场景 × 两种视口，用假 2D 上下文真跑 renderer）
   ├─ report-layout.mjs  打印两种视口的真实布局数字（树包围盒、照片间隙、分布直方图）
   └─ static-check.mjs   零外链 / import↔export / 常量 / 文件完整性
```

`js/vision/` 的脚本**原样复制**（`hand.js`、`cv/*`、`lab/*`、`README.md`），本页不改 CV 代码，
只消费它的契约：`createHandSensor({holdMs, sensitivity, maxAnalysisFps, maxHands})`、
`mount(container)`、`start() → {ok, reason}`、`on('state'|'frame'|'gesture')`，
`frame = {tracking, palms:[{x,y,r}], fingerTips, hands, candidate, holdProgress, hint}`。

### 坐标映射（重要假设）

预览窗固定 **4:3**（桌面 208×156，手机 112×84），`sensor.mount()` 的容器就是这个预览窗。
`hand.js` 给出的 `palms[0].x/y` 已经是**镜像后显示盒内**的 0..1 归一化值（含 `object-fit: cover` 的裁切）。

本页**把这个归一化值直接当作整个舞台的归一化坐标**——也就是把预览窗当成一块"触控板"：
掌心在预览窗的左上 1/4，力场就出现在舞台的左上 1/4。力场圆环、粒子扰动、照片推力全部用同一个映射，
所以"手在哪里、哪里被拨开"是自洽的。预览窗里有一个金点实时指示掌心，用来一眼检查映射有没有跑偏。

> 这条链路在本机**没有摄像头硬件，未做真机验证**；代码按上述契约与假设写，风险与验证状态见 `STATUS.md`。

---

## 5. QA 深链（截图用）

任何 `?qa=<state>` 都**不请求摄像头**、固定随机种子（`20241225`）、固定 `dt = 16.67ms` 迭代 **96 步**
后冻结在稳定帧，并暴露：

```js
window.__QA__ = { ready: Promise, state, errors: [] }
document.documentElement.dataset.qaErrors   // 干净时为空串
```

| state | 内容 |
| --- | --- |
| `?qa=tree` | 首屏树形态（入口按钮在，照片 0 张） |
| `?qa=ceremony` | 首次握拳后的开场态，冻结在进度 0.55（灯点亮一半、开场字浮现、树顶刚爆过光） |
| `?qa=scatter` | 散开、无照片 |
| `?qa=photos` | 散开 + 4 张程序化生成的假照片（无任何外部图片文件） |
| `?qa=tree-photos` | 有 4 张照片但处于树形态 → 画面上必须看不到任何照片 |
| `?qa=hand` | 散开 + 模拟手停在 (0.3, 0.45)（前 58 帧从 (0.62,0.54) 移过来，速度 140）→ 力场可见 |

未知的 `?qa=xxx` 会退回 `tree`，`__QA__.requested` 记录原始入参。

无头 Edge 示例：

```bat
msedge --headless=new --disable-gpu --hide-scrollbars --window-size=1440,900 ^
  --screenshot=qa-tree-1440.png "http://127.0.0.1:8188/?qa=tree"
```

---

## 6. 本地校验（不需要浏览器）

```bat
set NODE=C:\Users\17492\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\node\bin\node.exe
%NODE% tests\test-core.mjs          :: 纯逻辑 63 例
%NODE% tests\smoke-render.mjs       :: 渲染管线 65 项（含"树形态照片不可见""掌心被清空"两条数值断言）
%NODE% tests\report-layout.mjs      :: 两种视口的真实布局数字
%NODE% tests\static-check.mjs       :: 零外链 / import↔export / 常量 / 文件齐全
%NODE% js\vision\lab\selftest-node.mjs :: 视觉传感器自检 17/17
%NODE% js\vision\lab\selftest-node.mjs   :: 手势传感器 17 例（复制过来后仍然通过）
```

---

## 7. 性能与降级

- 粒子数按面积：桌面 `area/380`（1440×900 ≈ 3411），竖屏 `area/240`（390×844 ≈ 1371）；
  上限 3500 / 下限 1100。
- `devicePixelRatio` 上限 2；辉光全部来自预渲染 sprite + `globalCompositeOperation: 'lighter'`，
  **粒子循环里没有任何 `shadowBlur`**（只有照片卡少量使用）。
- 掉帧时按渲染质量下降丢弃一部分粒子（`quality` 0.62–1），比整体卡顿好。
- `document.hidden` 时停 rAF；`prefers-reduced-motion: reduce` 时把漂移/呼吸/闪烁幅度压到很小，功能不变。
- 移动端 390×844：竖屏、照片卡缩小、底部坞与预览窗避让安全区。

---

## 8. 隐私

摄像头画面、照片都不上传、不落盘、不发网络请求——全部在这台设备的浏览器内存里完成。
