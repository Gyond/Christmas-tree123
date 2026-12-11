/**
 * app/photos.js — 照片卡（上传 / 降采样 / 排布 / 物理 / 命中测试）。
 *
 * 分工：
 *   - core/photo-layout.js 只负责"放哪儿"（纯几何，可单测）；
 *   - 这里负责"长什么样、怎么动"：把每张卡当成有质量的小板子，
 *     用更钝的弹簧跟锚点，受手场影响更弱、带一点自转与视差；
 *   - 透明度由粒子形态混合值 mix 驱动（和粒子同一节奏），
 *     再按每卡的 delay 错峰 —— 出现是"一张张浮上来"，不是齐刷刷弹出。
 *
 * 渲染由 renderer.drawCard 完成，这里只提供绘制列表。
 */

import { clamp, clamp01 } from '../core/math.js';
import { photoLayout, MAX_PHOTOS } from '../core/photo-layout.js';

const MAX_EDGE = 512;
const MAX_FILE_BYTES = 40 * 1024 * 1024;

const POS_OMEGA = 2.3;
const POS_ZETA = 0.72;
const ROT_OMEGA = 1.5;
const ROT_ZETA = 0.5;

export function createPhotoManager(opts = {}) {
  const cap = Math.min(opts.cap || MAX_PHOTOS, MAX_PHOTOS);
  const maxEdge = opts.maxEdge || MAX_EDGE;
  const rng = opts.rng;
  let cards = [];
  let W = 1;
  let H = 1;
  let laidOut = false;

  function makeCard(img, meta) {
    return {
      id: 'p' + Math.random().toString(36).slice(2, 8),
      img,
      iw: img.width || img.naturalWidth || 1,
      ih: img.height || img.naturalHeight || 1,
      base: { x: W / 2, y: H / 2, w: 120, h: 150, rot: 0, z: 1, delay: 0 },
      x: W / 2,
      y: H / 2,
      vx: 0,
      vy: 0,
      w: 120,
      h: 150,
      rot: 0,
      rotV: 0,
      opacity: 0,
      scale: 0.92,
      hover: false,
      meta: meta || null,
    };
  }

  function placeTargets() {
    if (!rng) return;
    const layout = photoLayout(cards.length, W, H, rng, { avoid: opts.avoid || [] });
    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const l = layout[Math.min(i, layout.length - 1)];
      if (!l) continue;
      c.base = { x: l.x, y: l.y, w: l.w, h: l.h, rot: l.rot, z: l.z, delay: l.delay };
      if (!laidOut) {
        c.x = l.x;
        c.y = l.y;
        c.w = l.w;
        c.h = l.h;
        c.rot = l.rot;
      }
    }
    laidOut = true;
  }

  /** 舞台尺寸变化：重排锚点，但保留当前位置（弹簧会自己滑过去）。 */
  function relayout(w, h, avoid) {
    W = Math.max(1, w);
    H = Math.max(1, h);
    if (avoid) opts.avoid = avoid;
    placeTargets();
  }

  function requestLayout() {
    laidOut = false;
    placeTargets();
  }

  /** 解码 + 降采样到长边 <= maxEdge，内存里只留小图。 */
  function toSmallCanvas(img) {
    const iw = img.naturalWidth || img.width;
    const ih = img.naturalHeight || img.height;
    if (!iw || !ih) throw new Error('empty');
    const scale = Math.min(1, maxEdge / Math.max(iw, ih));
    const cw = Math.max(1, Math.round(iw * scale));
    const ch = Math.max(1, Math.round(ih * scale));
    const c = document.createElement('canvas');
    c.width = cw;
    c.height = ch;
    const g = c.getContext('2d');
    g.imageSmoothingEnabled = true;
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, 0, 0, cw, ch);
    return c;
  }

  function loadFile(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//i.test(file.type || '')) {
        reject(new Error('notImage'));
        return;
      }
      if (file.size > MAX_FILE_BYTES) {
        reject(new Error('tooLarge'));
        return;
      }
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        URL.revokeObjectURL(url);
        try {
          resolve(toSmallCanvas(img));
        } catch (e) {
          reject(e);
        }
      };
      img.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('decode'));
      };
      img.src = url;
    });
  }

  /**
   * 加入一张照片。
   * @returns {Promise<{ok:boolean, error?:string, card?:object}>}
   */
  async function addFile(file) {
    if (cards.length >= cap) return { ok: false, error: 'full' };
    let small;
    try {
      small = await loadFile(file);
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : 'decode' };
    }
    if (cards.length >= cap) return { ok: false, error: 'full' };
    const card = makeCard(small, { name: file.name, w: file.size });
    cards.push(card);
    requestLayout();
    return { ok: true, card };
  }

  /** 直接塞一张现成的 canvas（QA 的程序化假照片走这条路）。 */
  function addCanvas(canvas) {
    if (cards.length >= cap) return { ok: false, error: 'full' };
    const card = makeCard(canvas, null);
    cards.push(card);
    requestLayout();
    return { ok: true, card };
  }

  function remove(index) {
    if (index < 0 || index >= cards.length) return false;
    cards.splice(index, 1);
    requestLayout();
    return true;
  }

  function removeById(id) {
    const i = cards.findIndex((c) => c.id === id);
    return i >= 0 ? remove(i) : false;
  }

  function clear() {
    cards = [];
    laidOut = false;
  }

  /**
   * @param {number} dt 秒
   * @param {{mix:number, hand?:{present:boolean,x:number,y:number,radius:number,strength:number,speed:number}, time:number, minDim:number, reducedMotion?:boolean}} o
   */
  function step(dtMs, o) {
    // 与 particles.step 同一量纲约定：内核按秒，ms 自动折算
    const dt = dtMs > 1 ? dtMs / 1000 : dtMs;
    const mix = clamp01(o.mix);
    const time = o.time || 0;
    const hand = o.hand;
    const minDim = o.minDim || 800;
    const rm = o.reducedMotion ? 0.45 : 1;
    const hrBase = minDim * 0.2;

    for (let i = 0; i < cards.length; i++) {
      const c = cards[i];
      const b = c.base;
      const d = b.delay || 0;

      // 出现/消失：与粒子同一节奏，按 delay 错峰
      const appear = clamp01((mix - (0.16 + 0.46 * d)) / 0.36);
      const eased = appear * appear * (3 - 2 * appear);
      c.opacity = eased;
      c.scale = 0.9 + 0.1 * eased;

      // 锚点：缓慢自转 + 漂浮
      const bobAmp = (5 + 7 * (b.z || 1) - 3) * rm;
      const bob = Math.sin(time * 0.47 + i * 1.7) * bobAmp * eased;
      const sway = Math.cos(time * 0.33 + i * 2.3) * bobAmp * 0.7 * eased;
      const tx = b.x + sway;
      const ty = b.y + bob;

      // 手场：更重的惯性 —— 推力打七折、还带一点自转
      if (hand && hand.present && hand.strength > 0.02 && eased > 0.05) {
        const hr = hrBase * (1 + clamp01((hand.speed || 0) / 1500) * 0.5);
        const dx = c.x - hand.x;
        const dy = c.y - hand.y;
        const dist = Math.hypot(dx, dy);
        if (dist < hr && dist > 0.001) {
          const k = 1 - dist / hr;
          const push = 190 * k * k * hand.strength * (1 + clamp01((hand.speed || 0) / 1400)) * eased;
          c.vx += (dx / dist) * push * dt;
          c.vy += (dy / dist) * push * dt;
          c.rotV += (-dy / dist) * push * 0.0016 * dt * 60;
        }
      }

      // 位置弹簧（钝一点，有重量）
      const ax = POS_OMEGA * POS_OMEGA * (tx - c.x) - 2 * POS_ZETA * POS_OMEGA * c.vx;
      const ay = POS_OMEGA * POS_OMEGA * (ty - c.y) - 2 * POS_ZETA * POS_OMEGA * c.vy;
      c.vx += ax * dt;
      c.vy += ay * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;

      // 自转弹簧 + 一点自主漂移
      const targetRot = b.rot + Math.sin(time * 0.29 + i * 1.1) * 0.012 * rm;
      c.rotV += (ROT_OMEGA * ROT_OMEGA * (targetRot - c.rot) - 2 * ROT_ZETA * ROT_OMEGA * c.rotV) * dt;
      c.rot += c.rotV * dt;

      // 尺寸随出现缩放（物理量仍按锚点尺寸算，避免出现时抖动）
      c.w = b.w * c.scale;
      c.h = b.h * c.scale;
    }
  }

  /** 给渲染器的列表（每帧复用同一批对象，避免 GC）。 */
  function drawList() {
    return cards;
  }

  /** 世界坐标 → 卡片局部坐标 */
  function toLocal(c, px, py) {
    const dx = px - c.x;
    const dy = py - c.y;
    const cos = Math.cos(c.rot);
    const sin = Math.sin(c.rot);
    return { x: dx * cos + dy * sin, y: -dx * sin + dy * cos };
  }

  /**
   * 命中测试（只对可见的卡）。
   * @returns {{index:number, onClose:boolean}|null}
   */
  function hitTest(px, py) {
    for (let i = cards.length - 1; i >= 0; i--) {
      const c = cards[i];
      if (c.opacity < 0.55) continue;
      const l = toLocal(c, px, py);
      if (Math.abs(l.x) > c.w / 2 || Math.abs(l.y) > c.h / 2) continue;
      const cx = c.w / 2 - 12;
      const cy = -c.h / 2 + 12;
      const onClose = (l.x - cx) * (l.x - cx) + (l.y - cy) * (l.y - cy) <= 13 * 13;
      return { index: i, onClose };
    }
    return null;
  }

  return {
    get count() {
      return cards.length;
    },
    get cap() {
      return cap;
    },
    get visible() {
      return cards.filter((c) => c.opacity > 0.01).length;
    },
    get cards() {
      return cards;
    },
    addFile,
    addCanvas,
    remove,
    removeById,
    clear,
    relayout,
    step,
    drawList,
    hitTest,
  };
}
