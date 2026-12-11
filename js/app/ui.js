/**
 * app/ui.js — DOM 层：文案、按钮、拖拽、托盘、帮助、toast。
 *
 * 约定：这个模块不碰 canvas、不碰粒子；main 通过方法驱动它，
 * 用户操作通过 handlers 回调出去。QA 深链也复用同一套方法来"定格"界面。
 */

const $ = (id) => document.getElementById(id);

export function createUi(handlers = {}) {
  const app = $('app');
  const el = {
    app,
    lede: $('lede'),
    cam: $('btn-cam'),
    camLabel: $('camLabel'),
    sim: $('btn-sim'),
    upload: $('btn-upload'),
    count: $('count'),
    keys: $('keys'),
    tray: $('tray'),
    fileInput: $('fileInput'),
    fallback: $('fallback'),
    fallbackMsg: $('fallbackMsg'),
    help: $('help'),
    helpBtn: $('btn-help'),
    helpClose: $('btn-help-close'),
    dropVeil: $('dropVeil'),
    toast: $('toast'),
    simBadge: $('simBadge'),
    simBadgeText: $('simBadgeText'),
    ceremony: $('ceremonyLine'),
    camPreview: $('camPreview'),
    live: $('live'),
  };

  let toastTimer = 0;
  let helpOpen = false;
  let dragDepth = 0;
  let lastFocus = null;

  function on(target, type, fn, opts) {
    target.addEventListener(type, fn, opts);
  }

  // ---------- 按钮 ----------

  on(el.cam, 'click', () => {
    if (handlers.cam) handlers.cam();
  });
  on(el.sim, 'click', () => {
    if (handlers.sim) handlers.sim();
  });
  on(el.upload, 'click', () => {
    if (handlers.uploadRequest) handlers.uploadRequest();
    else el.fileInput.click();
  });
  on(el.fileInput, 'change', () => {
    const files = Array.from(el.fileInput.files || []);
    el.fileInput.value = '';
    if (files.length && handlers.upload) handlers.upload(files);
  });

  // ---------- 托盘 ----------

  on(el.tray, 'click', (e) => {
    const btn = e.target.closest && e.target.closest('button[data-remove]');
    if (!btn) return;
    const id = btn.getAttribute('data-remove');
    if (handlers.removePhoto) handlers.removePhoto(id);
  });

  // ---------- 帮助 ----------

  function setHelp(open) {
    helpOpen = !!open;
    if (open) {
      lastFocus = document.activeElement;
      el.help.hidden = false;
      // 等一帧再加 data-on，过渡才生效
      requestAnimationFrame(() => el.help.setAttribute('data-on', '1'));
      el.helpBtn.setAttribute('aria-expanded', 'true');
      el.helpClose.focus({ preventScroll: true });
    } else {
      el.help.setAttribute('data-on', '0');
      el.helpBtn.setAttribute('aria-expanded', 'false');
      window.setTimeout(() => {
        if (!helpOpen) el.help.hidden = true;
      }, 320);
      if (lastFocus && lastFocus.focus) lastFocus.focus({ preventScroll: true });
    }
    if (handlers.help) handlers.help(open);
  }

  on(el.helpBtn, 'click', () => setHelp(!helpOpen));
  on(el.helpClose, 'click', () => setHelp(false));
  on(el.help, 'click', (e) => {
    if (e.target === el.help) setHelp(false);
  });

  // ---------- 键盘 ----------

  const POSE_KEYS = {
    f: 'fist',
    F: 'fist',
    o: 'open',
    O: 'open',
  };

  function onKey(e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = (e.target && e.target.tagName) || '';
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    if (e.key === 'Escape') {
      if (helpOpen) {
        e.preventDefault();
        setHelp(false);
      }
      return;
    }
    const pose = POSE_KEYS[e.key];
    if (pose) {
      e.preventDefault();
      if (handlers.pose) handlers.pose(pose);
      return;
    }
    if (e.key === 'p' || e.key === 'P') {
      e.preventDefault();
      el.fileInput.click();
      return;
    }
    if (e.key === 'h' || e.key === 'H' || e.key === '?') {
      e.preventDefault();
      setHelp(!helpOpen);
    }
  }
  on(window, 'keydown', onKey);

  // ---------- 全窗口拖拽 ----------

  function hasFiles(e) {
    const dt = e.dataTransfer;
    if (!dt) return false;
    if (dt.types) {
      for (let i = 0; i < dt.types.length; i++) if (dt.types[i] === 'Files') return true;
    }
    return false;
  }

  on(window, 'dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth++;
    el.dropVeil.setAttribute('data-on', '1');
  });
  on(window, 'dragover', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  });
  on(window, 'dragleave', (e) => {
    if (!hasFiles(e) && !dragDepth) return;
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) el.dropVeil.setAttribute('data-on', '0');
  });
  on(window, 'drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    dragDepth = 0;
    el.dropVeil.setAttribute('data-on', '0');
    const files = Array.from(e.dataTransfer.files || []);
    if (files.length && handlers.upload) handlers.upload(files);
  });
  // 拖到窗口外松手时也要收掉遮罩
  on(window, 'blur', () => {
    dragDepth = 0;
    el.dropVeil.setAttribute('data-on', '0');
  });

  // ---------- 公共方法 ----------

  function setLede(text) {
    if (el.lede.textContent === text) return;
    // QA 冻结帧：即时生效，别留 170ms 的淡入窗口
    if (document.documentElement.hasAttribute('data-qa')) {
      el.lede.textContent = text;
      el.lede.style.opacity = '';
      return;
    }
    el.lede.style.opacity = '0';
    window.setTimeout(() => {
      el.lede.textContent = text;
      el.lede.style.opacity = '';
    }, 170);
  }

  function setStarted(v) {
    el.app.setAttribute('data-started', v ? '1' : '0');
  }

  function setMode(mode) {
    el.app.setAttribute('data-mode', mode);
    // 树形态照片不占位、不可见：托盘也一起收掉
    el.tray.hidden = mode !== 'scatter' || el.tray.childElementCount === 0;
  }

  function ceremony(v) {
    el.ceremony.style.setProperty('--cl', String(Math.max(0, Math.min(1, v))));
  }

  function setCameraState(state) {
    el.app.setAttribute('data-camera', state || '');
    if (state === 'requesting') {
      el.camLabel.textContent = '等待授权…';
      el.cam.disabled = true;
    } else if (state === 'ready') {
      el.camLabel.textContent = '摄像头已开启';
      el.cam.disabled = true;
    } else {
      el.camLabel.textContent = '开启摄像头';
      el.cam.disabled = false;
    }
  }

  function fallback(msg) {
    el.fallback.hidden = false;
    el.fallbackMsg.textContent = msg;
    el.cam.disabled = true;
    el.cam.style.display = 'none';
    el.sim.style.display = 'none';
    el.app.setAttribute('data-camera', 'fallback');
  }

  function setSimBadge(on, text) {
    el.simBadge.hidden = !on;
    if (text) el.simBadgeText.textContent = text;
  }

  function setKeys(text, show) {
    if (text) el.keys.textContent = text;
    el.keys.hidden = !show;
  }

  function setCount(n) {
    el.count.textContent = n + ' / 12';
  }

  function setPhotos(list) {
    const frag = document.createDocumentFragment();
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      const d = document.createElement('div');
      d.className = 'thumb';
      const img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      // 缩略图：从照片卡自己的降采样 canvas 现画一张 72×54 的小图（≤12 张，成本可忽略）。
      // 拿不到就留空图，不阻塞移除按钮 —— 托盘永远是"能删"的。
      if (p.thumb) {
        img.src = p.thumb; // main.js 的 thumbOf() 缓存好的小图 data URL
      } else {
        // 兜底：调用方只给了 canvas 时现画一张 72×54
        try {
          if (p.img) {
            const t = document.createElement('canvas');
            t.width = 72;
            t.height = 54;
            t.getContext('2d').drawImage(p.img, 0, 0, 72, 54);
            img.src = t.toDataURL('image/jpeg', 0.8);
          }
        } catch (e) {
          /* 缩略图是锦上添花，拿不到也不阻塞移除按钮 */
        }
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.setAttribute('data-remove', p.id);
      b.setAttribute('aria-label', '移除这张照片');
      b.textContent = '×';
      d.appendChild(img);
      d.appendChild(b);
      frag.appendChild(d);
    }
    el.tray.innerHTML = '';
    el.tray.appendChild(frag);
    el.tray.hidden = list.length === 0 || el.app.getAttribute('data-mode') !== 'scatter';
  }

  function toast(msg, ms) {
    el.toast.textContent = msg;
    el.toast.setAttribute('data-on', '1');
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      el.toast.setAttribute('data-on', '0');
    }, ms || 3200);
  }

  function announce(msg) {
    el.live.textContent = '';
    window.setTimeout(() => {
      el.live.textContent = msg;
    }, 30);
  }

  function setPreviewVisible(on) {
    el.camPreview.hidden = !on;
    el.camPreview.setAttribute('data-on', on ? '1' : '0');
  }

  function clearAll() {
    on(window, 'keydown', () => {}, { once: true });
  }

  return {
    el,
    setLede,
    setStarted,
    setMode,
    ceremony,
    setCameraState,
    fallback,
    setSimBadge,
    setKeys,
    setCount,
    setPhotos,
    toast,
    announce,
    setPreviewVisible,
    setHelp: (v) => setHelp(v),
    isHelpOpen: () => helpOpen,
    clearAll,
    destroy() {
      window.removeEventListener('keydown', onKey);
    },
  };
}
