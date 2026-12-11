/**
 * core/stage-map.js — 把手势传感器/模拟器的输入整理成舞台坐标（纯逻辑）。
 *
 * 坐标映射的**关键假设**（见 README「坐标映射」）：
 *   sensor.mount() 的容器是一个 4:3 的预览窗（右下角，CSS 镜像）。
 *   hand.js 给出的 palms[0].x/y 已经是"镜像后显示盒内"的 0..1 归一化值。
 *   我们**直接把这个归一化值当成整个舞台的归一化位置**：
 *       stageX = x * stageW,  stageY = y * stageH
 *   也就是说，预览窗被当作一块"触控板"：手在预览窗左侧 → 力场在舞台左侧。
 *   好处是手在小窗里也能控制整屏；坏处是它与实际屏幕位置没有 1:1 几何对应。
 *   力场一定画在映射后的那个点上，所以"画面上的力场中心"与用户的理解一致。
 *
 *   如果将来要精确对应（把手放到哪、屏幕上就对应到哪），需要把预览窗铺满整屏，
 *   或者调用 mapContainerPoint() 做容器矩形 → 舞台矩形的换算。
 */

import { clamp, clamp01 } from './math.js';

/** 预览窗矩形 → 舞台坐标（精确换算，供特殊布局使用）。 */
export function mapContainerPoint(nx, ny, rect, stageW, stageH) {
  const px = rect.left + clamp01(nx) * rect.width;
  const py = rect.top + clamp01(ny) * rect.height;
  return { x: px / stageW, y: py / stageH };
}

/** 从 sensor 的 frame 里挑出"主手"：取掌心半径最大的那只。 */
export function pickPalm(frame) {
  if (!frame || !frame.tracking || !Array.isArray(frame.palms) || frame.palms.length === 0) return null;
  let best = frame.palms[0];
  for (let i = 1; i < frame.palms.length; i++) {
    if (frame.palms[i].r > best.r) best = frame.palms[i];
  }
  return best;
}

/** hint → 质量等级 */
export function hintQuality(hint) {
  if (hint === 'tooDark') return 'dark';
  if (hint === 'backlit') return 'backlit';
  if (hint === 'steady') return 'steady';
  return 'ok';
}

/**
 * sensor frame → 舞台手势输入
 * @returns {{present:boolean, x:number, y:number, radius:number, nx:number, ny:number, quality:string}}
 */
export function handFromFrame(frame) {
  const palm = pickPalm(frame);
  if (!palm) {
    return { present: false, x: 0.5, y: 0.5, radius: 0.08, nx: 0.5, ny: 0.5, quality: hintQuality(frame && frame.hint) };
  }
  const nx = clamp01(palm.x);
  const ny = clamp01(palm.y);
  return {
    present: true,
    x: nx,
    y: ny,
    nx,
    ny,
    radius: clamp(palm.r, 0.02, 0.45),
    quality: hintQuality(frame && frame.hint),
  };
}

/** 逐帧平滑（指数）：用于力场中心与手部光标的视觉跟随。 */
export function smoothHand(prev, target, dtSec, rate) {
  const k = 1 - Math.exp(-(rate || 14) * Math.max(0, dtSec));
  return {
    x: prev.x + (target.x - prev.x) * k,
    y: prev.y + (target.y - prev.y) * k,
  };
}
