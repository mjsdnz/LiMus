/**
 * ui/window-controls.js — 无边框窗口的自绘控制：最小化/最大化/关闭、双击顶栏、沉浸层顶栏拖动。
 */
import { $ } from '../core/dom.js';
import { api } from '../core/store.js';

// 无边框窗口：自绘标题栏按钮 + 双击顶栏最大化
$('win-min')?.addEventListener('click', () => api.appWindow.minimize());

$('win-max')?.addEventListener('click', () => api.appWindow.toggleMaximize());

$('win-close')?.addEventListener('click', () => api.appWindow.close());

$('topbar')?.addEventListener('dblclick', (e) => {
  // 双击空白区域切换最大化（控件上不触发）
  if (e.target.closest('button, input, label, .segmented, .win-controls')) return;
  api.appWindow.toggleMaximize();
});

// 沉浸层：双击顶部拖动带切换最大化（与主界面同一套兜底逻辑；
// Windows 把 app-region:drag 当非客户区，系统级双击不会触发，需自己处理）
(() => {
  // 拖动/双击挂在顶栏本身（它 z 更高压在拖动带上面），拖动带只做兜底
  const targets = [document.querySelector('#np-topbar'), document.querySelector('.np-drag-strip')].filter(Boolean);
  if (!targets.length || !api.appWindow?.dragStart) return;
  const bind = (el) => {
    let dragging = false, sx = 0, sy = 0, moved = false;
    const onMove = (ev) => {
      if (!dragging) return;
      const dx = ev.screenX - sx, dy = ev.screenY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (moved) api.appWindow.dragMove(dx, dy);
    };
    const onUp = () => {
      dragging = false;
      api.appWindow.dragEnd();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, .np-viz-menu, .viz-menu-wrap')) return;
      e.preventDefault();
      dragging = true; moved = false; sx = e.screenX; sy = e.screenY;
      api.appWindow.dragStart({});
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, .np-viz-menu, .viz-menu-wrap')) return;
      api.appWindow.toggleMaximize();
    });
  };
  targets.forEach(bind);
})();

api.appWindow?.onState?.((st) => {
  // 最大化时外壳圆角归零（否则四角会露出桌面）
  document.body.classList.toggle('is-maximized', !!st.maximized);
  const btn = $('win-max');
  if (!btn) return;
  btn.title = st.maximized ? '还原' : '最大化';
  btn.innerHTML = st.maximized
    ? '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2" y="4" width="6" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 4V3a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H9" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>'
    : '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2.5" y="2.5" width="7" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
});
