/**
 * views/router.js — 视图路由：左侧导航 ↔ 四个视图。
 */
import { $ } from '../core/dom.js';
import { state, ui } from '../core/store.js';
import { NAV_VIEWS, paintFocus } from '../keyboard.js';
import { hideContextMenu } from '../ui/context-menu.js';
import { closeNow } from '../ui/now-layer.js';
import { loadFavsView } from './library.js';
import { updatePlaylistView } from './playlist.js';

export const VIEW_TITLES = { search: '搜索结果', favs: '音乐库', playlist: '队列', settings: '设置' };

export function switchView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(`view-${name}`).classList.add('active');
  document.querySelectorAll('.rail-btn').forEach((b) => {
    const active = b.dataset.view === name;
    b.classList.toggle('active', active);
    if (active) b.setAttribute('aria-current', 'page');
    else b.removeAttribute('aria-current');
    if (active) ui.navIdx = NAV_VIEWS.indexOf(name);
  });
  // 鼠标切换视图后同步键盘光标位置
  paintFocus();
  const t = $('content-title');
  if (t) t.textContent = VIEW_TITLES[name] || '内容';
  // 滚动容器是 #content 内的 .pane-body
  const c = document.querySelector('#content > .pane-body');
  if (c) c.scrollTop = 0;
  hideContextMenu();
}

// ---------------------------------------------------------------------------
// 事件绑定与初始化
// ---------------------------------------------------------------------------
export function goView(name) {
  closeNow();
  switchView(name);
  if (name === 'favs') loadFavsView();
  if (name === 'playlist') updatePlaylistView();
}

document.querySelectorAll('.rail-btn').forEach((b) =>
  b.addEventListener('click', () => goView(b.dataset.view)));
