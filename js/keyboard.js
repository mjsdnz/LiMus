/**
 * keyboard.js — 键盘焦点树：Alt+方向 在区域间按空间邻接移动，普通方向键只在区域内起作用。
 */
import { $ } from './core/dom.js';
import { state, ui } from './core/store.js';
import { source } from './playback/player.js';
import { syncQueueCursor, toggleQueueDrawer } from './playback/queue.js';
import { closeNow, openNow } from './ui/now-layer.js';
import { closeViz } from './ui/spectrum.js';
import { goView } from './views/router.js';

// ---------------------------------------------------------------------------
// 键盘操作树 v2
//
//  应用
//  ├─ 区域层（有空间位置，用 Alt+方向 按邻接表移动，不是轮转遍历）
//  │    [导航] [内容] [播放]
//  │           [频谱] [队列]
//  └─ 元素层（只在当前区域内，区域内天然有一个光标）
//
//  区域层移动：Alt+←/→/↑/↓
//  元素层移动：↑↓ 纵向列表 / ←→ 横向控件
//  激活下钻　：ENTER
//  退回上层　：ESC（区域内 → 区域层；区域层 ESC → 收起浮层）
// ---------------------------------------------------------------------------
export const PANE_ORDER = ['nav', 'content', 'now', 'queue'];

export const PANE_SEL = { nav: '#rail', content: '#content', now: '#now-pane', queue: '#queue-pane' };

export const NAV_VIEWS = ['search', 'favs', 'playlist', 'settings'];

export const PANE_NAMES = { nav: '导航', content: '内容', now: '播放', queue: '队列' };

// 区域的空间邻接：移动是"朝某个方向去"，不是"轮到下一个"
export const PANE_NEIGHBORS = {
  nav:     { left: null,      right: 'content', up: null,       down: null },
  content: { left: 'nav',     right: 'now',     up: null,       down: 'queue' },
  now:     { left: 'content', right: null,      up: null,       down: 'queue' },
  queue:   { left: 'content', right: 'now',     up: 'content',  down: null },
};

// 每个区在元素层的可用键（状态栏做上下文提示）
export const PANE_HINTS = {
  nav:     '↑↓ 视图   ENTER 进入',
  content: '↑↓ 选行   ENTER 播放   ESC 升层',
  now:     'ENTER 进入沉浸式   ←→ 切歌   ↑↓ 音量   ESC 升层',
  queue:   '↑↓ 选曲   ENTER 播放   → 展开队列   ← 收起   ESC 升层',
};

export let paneIdx = 0;

export function paintFocus() {
  const name = PANE_ORDER[paneIdx];
  state.focusPane = name;
  Object.entries(PANE_SEL).forEach(([k, sel]) => {
    document.querySelector(sel)?.classList.toggle('focused', k === name);
  });
  // 导航没有第二个光标：键盘移动直接改 .active，避免两个标记打架
  document.querySelectorAll('.rail-btn').forEach((b, i) => {
    b.classList.toggle('active', name === 'nav' && i === ui.navIdx);
  });
  // 列表选中框由 List 负责；只有内容区拿到焦点时才显示
  const list = state.currentList;
  if (list) {
    list.container.classList.toggle('focused', name === 'content');
  }
  // 底部队列面板是独立的一张表，焦点进「队列」区时才显示它的光标
  state.queuePaneList?.container.classList.toggle('focused', name === 'queue');
  updateStatusBar(name);
}

export function updateStatusBar(name) {
  // 左块：当前区域的可用键（键盘上下文）
  const el = $('sb-pane');
  if (el) el.textContent = `${PANE_NAMES[name]} · ${PANE_HINTS[name]}`;
}

export function focusPane(name) {
  const i = PANE_ORDER.indexOf(name);
  if (i >= 0) { paneIdx = i; paintFocus(); }
}

export function resetListCursor() {
  state.currentList?.setSelected(0, { scroll: false });
  paintFocus();
}

export function neighbor(dir) {
  const cur = PANE_ORDER[paneIdx];
  const next = PANE_NEIGHBORS[cur]?.[dir];
  if (next) focusPane(next);
}

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (typing) {
    if (e.key === 'Escape') { document.activeElement.blur(); e.preventDefault(); }
    return;
  }

  const pane = PANE_ORDER[paneIdx];

  // ---- 区域层：Alt + 方向（按空间邻接移动）----
  if (e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    neighbor({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key]);
    return;
  }

  // ---- 全局 ----
  if (e.key === '/') { e.preventDefault(); $('search-input').focus(); return; }
  if (e.code === 'Space') { e.preventDefault(); $('btn-play').click(); return; }
  if (e.key === 'Escape') {
    // 逐层收起：**从最上层往下**收，可视化和队列抽屉都叠在沉浸层之上
    if (document.querySelector('.viz-full.open')) { closeViz(); return; }
    if (document.querySelector('#queue-drawer.open')) { toggleQueueDrawer(false); return; }
    if (document.querySelector('#now-layer.open')) { closeNow(); return; }
    if (pane !== 'nav') { focusPane('nav'); return; }
    return;
  }

  // ---- 元素层：导航 ----
  if (pane === 'nav') {
    if (e.key === 'ArrowDown') { e.preventDefault(); ui.navIdx = Math.min(NAV_VIEWS.length - 1, ui.navIdx + 1); paintFocus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); ui.navIdx = Math.max(0, ui.navIdx - 1); paintFocus(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      goView(NAV_VIEWS[ui.navIdx]);      // 切换视图并下钻
      resetListCursor();
      focusPane('content');
    }
    return;
  }

  // ---- 元素层：内容列表（统一交给 List 类）----
  if (pane === 'content') {
    const list = state.currentList;
    if (!list) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); list.move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list.move(-1); }
    // 普通方向键只管区域内的事；去别的区域一律 ALT + 方向（回导航也可用 ESC 升层）
    else if (e.key === 'Enter') { e.preventDefault(); list.activate(); }
    return;
  }

  // ---- 元素层：播放 ----
  if (pane === 'now') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); $('btn-prev').click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); $('btn-next').click(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // ENTER 进沉浸式（SPACE 已经是全局播放暂停，这里不重复）
      // 已经身处沉浸层时，ENTER 退回播放暂停
      if (document.querySelector('#now-layer.open')) $('btn-play').click();
      else openNow();
    }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const el = $('volume');
      if (!el) return;
      const next = Math.max(0, Math.min(100, Number(el.value) + (e.key === 'ArrowUp' ? 5 : -5)));
      el.value = String(next);
      source.setVolume(next / 100);
    }
    return;
  }

  // ---- 元素层：队列（和其它列表同一套：↑↓ 选曲，ENTER 播放）----
  if (pane === 'queue') {
    // 抽屉开着时键盘作用于抽屉，否则作用于底部队列面板；两张表的光标互相同步
    const drawerOpen = $('queue-drawer')?.classList.contains('open');
    const list = drawerOpen && state.queueList ? state.queueList : state.queuePaneList;
    if (!list) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); list.move(1); syncQueueCursor(list); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list.move(-1); syncQueueCursor(list); }
    else if (e.key === 'Enter') { e.preventDefault(); list.activate(); }
    // → / ← 是一对：展开 / 收起抽屉。面板间移动只归 Alt+方向，普通 ← 不再跳焦点
    else if (e.key === 'ArrowRight') { e.preventDefault(); toggleQueueDrawer(true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); toggleQueueDrawer(false); }
    return;
  }
});
