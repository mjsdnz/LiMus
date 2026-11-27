/**
 * ui/context-menu.js — 通用右键菜单及 document 级委托。
 */
import { $, esc, toast } from '../core/dom.js';
import { state } from '../core/store.js';
import { queueNext, removeFromQueue } from '../playback/queue.js';
import { copyText, currentBiliUrl, openExternal, startTrack } from '../playback/track.js';
import { isLocalFav, toggleLocalFav } from '../views/library.js';
import { makeTrackFromSearch, openSongSources } from '../views/search.js';
import { openNow } from './now-layer.js';

// ---- 通用右键菜单 ----
export let menuOpen = false;

export function hideContextMenu() {
  const menu = $('context-menu');
  if (menu) menu.classList.add('hidden');
  menuOpen = false;
}

/**
 * @param {number} x clientX
 * @param {number} y clientY
 * @param {Array<{label?: string, icon?: string, action?: Function, danger?: boolean, sep?: boolean}>} items
 */
export function showContextMenu(x, y, items) {
  const menu = $('context-menu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it.sep) { menu.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>'); continue; }
    const el = document.createElement('div');
    el.className = 'menu-item' + (it.danger ? ' danger' : '');
    el.innerHTML = `${it.icon ? `<svg class="icon"><use href="#${it.icon}"/></svg>` : ''}<span>${esc(it.label)}</span>${it.shortcut ? `<span class="menu-shortcut">${esc(it.shortcut)}</span>` : ''}`;
    el.addEventListener('click', async () => { hideContextMenu(); try { await it.action?.(); } catch (e) { toast(e.message || '操作失败'); } });
    menu.appendChild(el);
  }
  menu.classList.remove('hidden');
  menuOpen = true;
  // 贴边翻转，避免超出窗口
  const rect = menu.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - rect.width - 8);
  const py = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = Math.max(6, px) + 'px';
  menu.style.top = Math.max(6, py) + 'px';
}

/** 曲目行的菜单项 */
export function trackMenuItems(track, opts = {}) {
  const items = [
    { label: '立即播放', icon: 'i-play', action: () => startTrack(track) },
    { label: '下一首播放', icon: 'i-queue', action: () => queueNext(track) },
  ];
  if (opts.queueIndex != null) {
    items.push({ sep: true }, { label: '从播放列表移除', icon: 'i-trash', danger: true, action: () => removeFromQueue(opts.queueIndex) });
  }
  const faved = isLocalFav(track.bvid);
  items.push(
    { sep: true },
    { label: faved ? '取消本地收藏' : '收藏到本地', icon: 'i-heart', action: () => toggleLocalFav(track) },
    { label: '复制歌名', icon: 'i-copy', action: () => copyText(track.title) },
    { label: '复制 B 站链接', icon: 'i-link', action: () => copyText(currentBiliUrl(track)) },
    { label: '在浏览器打开', icon: 'i-external', action: () => openExternal(currentBiliUrl(track)) },
  );
  return items;
}

// ---- 菜单事件绑定（委托到 document）----
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.result-row');
  if (row) {
    e.preventDefault();
    const inQueue = row.dataset.queueIndex != null;
    const track = inQueue
      ? state.queue[Number(row.dataset.queueIndex)]
      : state.results.find(r => r.bvid === row.dataset.bvid);
    if (!track) return;
    const t = inQueue ? track : makeTrackFromSearch(track);
    showContextMenu(e.clientX, e.clientY, trackMenuItems(t, { queueIndex: inQueue ? Number(row.dataset.queueIndex) : null }));
    return;
  }
  const songRow = e.target.closest('.song-row');
  if (songRow && state.songs.length) {
    e.preventDefault();
    const idx = [...document.querySelectorAll('.song-row')].indexOf(songRow);
    const song = state.songs[idx];
    if (!song) return;
    showContextMenu(e.clientX, e.clientY, [
      { label: '在 B 站找音源', icon: 'i-search', action: () => openSongSources(song) },
      { sep: true },
      { label: '复制歌名', icon: 'i-copy', action: () => copyText(`${song.name} ${song.artist}`) },
    ]);
    return;
  }
  // 播放坞（aside#now-pane）。注意不是 '#dock'：页面里从来没有这个 id，之前这一支一直匹配不到
  if (e.target.closest('#now-pane')) {
    e.preventDefault();
    const track = state.queue[state.index];
    if (!track) return;
    showContextMenu(e.clientX, e.clientY, [
      { label: '打开播放视图', icon: 'i-disc', action: () => openNow() },
      { label: '下一首播放', icon: 'i-queue', action: () => queueNext(track) },
      { sep: true },
      { label: '复制歌名', icon: 'i-copy', action: () => copyText(track.title) },
      { label: '复制 B 站链接', icon: 'i-link', action: () => copyText(currentBiliUrl(track)) },
      { label: '在浏览器打开', icon: 'i-external', action: () => openExternal(currentBiliUrl(track)) },
    ]);
  }
});

document.addEventListener('click', (e) => { if (menuOpen && !e.target.closest('#context-menu')) hideContextMenu(); });

document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });

window.addEventListener('blur', hideContextMenu);

$('content')?.addEventListener('scroll', hideContextMenu, { passive: true });
