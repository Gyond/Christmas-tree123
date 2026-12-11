# js/vision — 摄像头手势传感器（纯前端 / 离线 / 无模型）

契约见仓库根目录 `CONTRACT.md` §4。本目录**只有**取流、掩膜、几何与时序；
识别规则全部在 `cv/classify.js` 的纯函数 `classifyMask()` 里，可脱离摄像头单独测试。

## 文件

| 文件 | 职责 |
| --- | --- |
| `hand.js` | `createHandSensor()`：`getUserMedia`、降采样到 256×192、镜像、rAF 循环、投票/保持/冷却、坐标映射、`calibrate()` |
| `cv/classify.js` | `classifyMask(mask, opts)` 纯函数：孔洞、单/双手、姿态分类 → `{palms, fingerTips, candidate, hands, hint}` |
| `cv/features.js` | 掌心（距离变换最大值）、径向峰值、`openness`/`delta`/`rr`/`width`、孔洞按比例归到各手 |
| `cv/mask.js` | 连通域（两遍扫描，复发 buffer）、孔洞（从边界 flood fill 后数内部区域）、`dilate`/`erode`/`close`/`downscale` |
| `cv/skin.js` | YCbCr 皮肤 LUT（64K `Uint8Array`）、灵敏度、校准采样 |
| `cv/util.js` | 小工具（`clamp01`、`wrapPi`、`lerp`…） |
| `lab/shapes.js` | 合成手形（`syntheticCases()` 17 例：握拳、1–5 指、OK、捏、枪、钩、shaka、拇上、双手 openBoth/pray/heart/antlers） |
| `lab/raster.js` | 纯 JS Canvas2D 光栅器（无浏览器也能画合成掩膜） |
| `lab/selftest-core.js` | `runSelftest` / `formatReport`（浏览器 lab 与 node 共用） |
| `lab/selftest-node.mjs` | `node lab/selftest-node.mjs` → 17 例通过率 |
| `lab/stress-node.mjs` | 同一批用例在加噪/变小/旋转下的稳健性 |
| `lab/check_static.py` | 静态检查（import 闭合、无外链、契约导出） |

## 用法

```js
import { createHandSensor } from './js/vision/hand.js';

const sensor = createHandSensor({ holdMs: 500, sensitivity: 0.6, maxAnalysisFps: 22 });
sensor.mount(stageEl);                       // 插入 video + 隐藏 canvas
sensor.on('state', (e) => { /* e.state, e.reason */ });
sensor.on('gesture', (e) => { /* e.type, e.confidence, e.hands, e.at */ });
sensor.on('frame', (e) => { /* e.tracking, e.candidate, e.holdProgress, e.fingerTips… */ });
await sensor.start();
```

## 自测

```bash
# 通过率（无需浏览器、无需摄像头）
node js/vision/lab/selftest-node.mjs

# 稳健性（加噪/远距/旋转）
node js/vision/lab/stress-node.mjs

# 静态检查（无外链/import 闭合/契约导出）
python js/vision/lab/check_static.py
```

浏览器可视化：`http://127.0.0.1:8181/vision-lab.html`（`?selftest=1` 跑同样的 17 例）。
支持把本地图片拖进右侧面板，走完整管线（不上传、不联网）。

## 实测

* 合成自测：**17/17**（契约要求 ≥8/10）。
* 单帧分析耗时（`--perf` 稳态平均，256×192）：1 手 1.13 ms、2 手 1.34 ms（预算 6 ms）；含 JIT 冷启动的首帧约 10 ms。
* 失败模式：掩膜加噪会多出假峰；手离镜头过远（相对指宽变大）会并指；旋转 >10°
  时少量手形退化为相似手形（见 `stress-node.mjs` 输出）。

## 已知弱点

1. 孔洞（OK 圈/捏）依赖 `close()` 把 1px 缺口接上；真机断环时会退化成 `n7`/`n1`。
2. `wave`/`burst` 依赖帧率：`maxAnalysisFps` 低于 ~15 时方向变化可能采样不足。
3. 双手判定需要两团连通域；双手重叠时只输出一团，`hands` 会变 1。
4. 肤色模型假设正面均匀光；强背光/极暗走 `hint`（`tooDark`/`backlit`）而非硬猜。
