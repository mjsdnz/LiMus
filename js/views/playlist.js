/**
 * views/playlist.js — 「队列」视图（左侧导航 03）。
 */
import { $, applyCoverImg, fmtTime } from '../core/dom.js';
import { state } from '../core/store.js';
import { paintFocus } from '../keyboard.js';
import { playIndex } from '../playback/player.js';
import { openSourcePicker, removeFromQueue, updateQueueLine } from '../playback/queue.js';
import { showContextMenu } from '../ui/context-menu.js';
import { List } from '../ui/list.js';
import { TextBox } from '../ui/text-box.js';
import { badgeHtml } from './search.js';

// ---------------------------------------------------------------------------
// 播放列表 / 收藏夹视图
// ---------------------------------------------------------------------------
export function updatePlaylistView() {
  updateQueueLine();
  const wrap = $('view-playlist');
  wrap.innerHTML = `<div class="page-head"><h1>队列</h1><p></p></div>`;
  if (!state.queue.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">队列是空的<br/>去搜索歌曲，或在 B站浏览器里点「收听此视频」</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (song, i) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.queueIndex = String(i);
      row.dataset.bvid = song.bvid || '';

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: song.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      const n = song.sources ? song.sources.length : 1;
      new TextBox({
        text: `${song.artistText || ''}${n > 1 ? ` · ${n} 个音源` : ''}`,
        fontSize: 12,
        className: 'result-up',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(song.duration)}</span>
        ${badgeHtml(song.confidence)}
        <button class="qd-src" title="变更音源"><svg class="icon"><use href="#i-search"/></svg></button>
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      applyCoverImg(img, song);
      row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); playIndex(i); });
      row.querySelector('.qd-src').addEventListener('click', (e) => { e.stopPropagation(); openSourcePicker(song); });
      return row;
    },
    onActivate: (song) => {
      const idx = state.queue.indexOf(song);
      if (idx >= 0) playIndex(idx);
    },
    onContextMenu: (song, i, e) => {
      showContextMenu(e.clientX, e.clientY, [
        { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
        { label: '从此队列移除', icon: 'i-close', danger: true, action: () => { removeFromQueue(i); } },
      ]);
    },
  });
  list.setItems(state.queue);
  list.setActive(state.index);
  // 只有当前真的在「队列」视图时才接管键盘光标，避免后台刷新抢走 currentList
  if (state.view === 'playlist') {
    state.currentList = list;
    paintFocus();
  }
  state.playlistList = list;
}
