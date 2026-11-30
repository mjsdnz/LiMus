/**
 * playback/queue.js — 播放队列：持久化、去重、底部「队列」面板、右侧抽屉、变更音源。
 */
import { rankMusicResults } from '../bilibili/relevance.js';
import { $, fmtTime, normPic, toast } from '../core/dom.js';
import { api, state } from '../core/store.js';
import { focusPane, paintFocus, resetListCursor } from '../keyboard.js';
import { Song, SongQueue } from '../model/song.js';
import { showContextMenu } from '../ui/context-menu.js';
import { List } from '../ui/list.js';
import { TextBox } from '../ui/text-box.js';
import { updatePlaylistView } from '../views/playlist.js';
import { goView, switchView } from '../views/router.js';
import { renderPlaylistTab, reopenCurrentPlaylist } from '../views/playlists.js';
import { loadingTip, renderSourceResults } from '../views/search.js';
import { playIndex, source } from './player.js';
import { makeTrackFromSong, startTrack } from './track.js';

// 播放队列持久化：重启恢复（音频地址是时效签名 URL，不存，播放时重取）
const LEGACY_QUEUE_KEY = 'bm-queue';
let queueReady = false;
let legacyQueuePending = false;

export async function saveQueue() {
  if (!queueReady) {
    toast('队列尚未成功加载，无法保存');
    return;
  }
  try {
    const slim = state.queue.map((t) => {
      const base = {
        key: t.key || Song.keyOf(t),
        title: t.title, artistText: t.artistText, duration: t.duration, durationSec: t.durationSec,
        album: t.album, albumText: t.albumText, matched: t.matched, confidence: t.confidence,
        coverNet: t.coverNet, netSongId: t.netSongId, qqSongMid: t.qqSongMid,
        songSource: t.songSource, canonical: t.canonical,
      };
      const sources = t instanceof Song ? t.sources : [t];
      return {
        ...base,
        activeSource: t instanceof Song ? t.activeSource : 0,
        sources: sources.map(({ audioUrl, ...source }) => source),
      };
    });
    await api.queue.save({ queue: slim, index: state.index });
  } catch (error) {
    console.warn('[queue] 保存失败:', error);
    toast('播放队列保存失败');
    return;
  }
  if (legacyQueuePending) {
    try {
      localStorage.removeItem(LEGACY_QUEUE_KEY);
      legacyQueuePending = false;
    } catch (error) {
      console.warn('[queue] 清理旧队列失败:', error);
    }
  }
}

export async function restoreQueue() {
  // 队列文件损坏：主进程已把坏文件改名留底，这里从空队列继续，提示用户一声（保存不受影响）
  api.queue.onRecovered?.((info) => toast(`队列文件损坏，已备份为 ${info.backup}，从空队列开始`, 8000));
  try {
    let snapshot = await api.queue.load();
    if (snapshot === null) {
      const legacy = localStorage.getItem(LEGACY_QUEUE_KEY);
      if (legacy !== null) {
        snapshot = JSON.parse(legacy);
        if (!Array.isArray(snapshot?.queue)) throw new Error('旧队列格式无效');
        legacyQueuePending = true;
      }
    }
    if (snapshot) {
      const { queue, index } = snapshot;
      state.queue = SongQueue.fromJSON(queue).items;
      state.index = Math.min(Math.max(-1, Number.isInteger(index) ? index : 0), state.queue.length - 1);
      dedupeQueue();
      if (state.queue.length) updatePlaylistView();
    }
    queueReady = true;
    if (legacyQueuePending) await saveQueue();
  } catch (error) {
    console.warn('[queue] 加载失败:', error);
    toast('播放队列加载失败');
  }
}

// ---------------------------------------------------------------------------
// 底部「队列」面板：状态行 + 紧凑的队列本身
// ---------------------------------------------------------------------------
// 以前这里只有一行「当前曲 / 下一曲」：当前曲和播放面板重复，下一首没有就什么都不显示，
// 面板 115px 高只用了 19px。现在直接把队列放进来：序号 / 歌名 / 时长，当前曲反色。
export function updateQueueLine() {
  const el = $('queue-line');
  if (!el) return;

  if (!state.queuePaneList) {
    el.innerHTML = `
      <div class="ql-head">
        <span class="ql-stat"></span>
        <button class="ql-open" title="展开完整队列（→）"><svg class="icon"><use href="#i-chevron"/></svg>全部</button>
      </div>
      <div class="ql-rows list-scroll"></div>`;
    const openBtn = el.querySelector('.ql-open');
    // stopPropagation：否则冒泡到 document 的「点外部关闭」，同一次点击里抽屉刚开又被关
    openBtn.addEventListener('click', (e) => { e.stopPropagation(); toggleQueueDrawer(true); });

    state.queuePaneList = new List({
      container: el.querySelector('.ql-rows'),
      renderItem: (song, i) => {
        const row = document.createElement('div');
        row.className = 'ql-row';
        row.dataset.i = String(i);
        const idx = document.createElement('span');
        idx.className = 'ql-idx';
        idx.textContent = String(i + 1).padStart(2, '0');
        row.appendChild(idx);
        new TextBox({ text: song.title, fontSize: 13, className: 'ql-title' }).appendTo(row);
        const dur = document.createElement('span');
        dur.className = 'ql-dur';
        dur.textContent = fmtTime(song.duration || 0);
        row.appendChild(dur);
        return row;
      },
      onActivate: (song) => {
        const i = state.queue.indexOf(song);
        if (i >= 0) { state.index = i; startTrack(song); }
      },
      onContextMenu: (song, i, e) => {
        showContextMenu(e.clientX, e.clientY, [
          { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
          { label: '从此队列移除', icon: 'i-close', danger: true, action: () => removeFromQueue(i) },
        ]);
      },
    });
  }

  const list = state.queuePaneList;
  list.setItems(state.queue);
  const cur = state.index >= 0 && state.index < state.queue.length ? state.index : -1;
  list.setSelected(cur, { scroll: false });
  list.setActive(cur);

  // 状态行：几首 · 总时长
  const total = state.queue.reduce((s, song) => s + (Number(song.duration) || 0), 0);
  const stat = el.querySelector('.ql-stat');
  if (stat) {
    stat.textContent = state.queue.length ? `${state.queue.length} 首 · ${fmtTime(total)}` : '';
  }
  if (!state.queue.length) {
    list.container.innerHTML = '<div class="ql-empty">播放或添加歌曲即可入队。</div>';
  } else if (cur >= 0) {
    list.scrollIntoView(cur);
  }

  // 抽屉开着时同步刷新它的当前曲标记
  if ($('queue-drawer')?.classList.contains('open')) renderQueueDrawer();
  paintFocus();
}

// 迷你浏览器（内置 webview）已移除：打开 B 站一律走系统默认浏览器

// ---------------------------------------------------------------------------
// 变更音源：为一首已在队列里的歌重新挑 B 站视频（复用二级列表的渲染）
// ---------------------------------------------------------------------------
/** 「变更音源」的返回按钮上写的地名：回到进来之前的那个视图 */
function pickerBackLabel(view, favTab) {
  if (view === 'favs') return favTab === 'pl' ? '歌单' : '音乐库';
  if (view === 'playlist') return '队列';
  if (view === 'settings') return '设置';
  return '返回';
}

export async function openSourcePicker(song) {
  state.pickerSong = song;        // 只记录"这次在给谁换音源"
  // 记住从哪进来的：选完音源、或者点「返回」，都回到这里，而不是一律回搜索
  state.pickerFrom = { view: state.view, favTab: state.favTab, label: pickerBackLabel(state.view, state.favTab) };
  goView('search');
  const songName = song.name || song.title || '';
  const songArtist = song.artist || song.artistText || '';
  loadingTip(`正在为「${songName}」查找音源…`);
  const res = await api.sourceSearch({ name: songName, artist: songArtist });
  if (!res.ok) { toast('搜索失败：' + (res.error || '')); return; }
  state.videos = rankMusicResults(res.data || [], {
    filter: state.musicOnly,
    targetSec: song.durationSec || song.duration || 0,
  });
  renderSourceResults({ picker: true, song });
  resetListCursor();
  focusPane('content');
}

/** picker 模式下选中某个视频：并入这首歌的音源并立刻切换播放 */
export async function applyNewSource(song, v) {
  const track = makeTrackFromSong(song, v);
  song.addSource(track);
  const idx = song.sources.findIndex((x) => x.bvid === track.bvid);
  if (idx >= 0) song.switchSource(idx);
  const qIdx = state.queue.indexOf(song);
  if (qIdx >= 0) {
    state.index = qIdx;
    updatePlaylistView();
  }
  toast(`已切换音源：${v.title.slice(0, 18)}`);
  await startTrack(song);
}

/** 离开「变更音源」：回到进来之前的地方（歌单内容页 / 音乐库页签 / 其它视图） */
export function leaveSourcePicker() {
  const from = state.pickerFrom;
  state.pickerFrom = null;
  state.pickerSong = null;
  if (!from) { goView('search'); return; }
  if (from.view === 'favs') {
    state.favTab = from.favTab;       // 要在切换视图之前设好
    if (from.favTab === 'pl') {
      // 回到刚才点开的那个歌单。这里不走 goView：它会触发页签列表加载，
      // 和紧接着的歌单内容页抢着写同一块 DOM（页签那边后完成，会把歌单页盖掉）。只切视图，直接开歌单
      switchView('favs');
      return reopenCurrentPlaylist() || renderPlaylistTab();
    }
    goView('favs');
    return;
  }
  goView(from.view);
}

/** 插到当前曲目之后播放（按 bvid 去重，避免同一视频重复入队） */
// ---------------------------------------------------------------------------
// 侧边队列抽屉
// ---------------------------------------------------------------------------
export function renderQueueDrawer() {
  const listEl = $('qd-list');
  if (!listEl) return;
  $('qd-count').textContent = `${state.index + 1}/${state.queue.length}`;
  if (!state.queue.length) {
    listEl.innerHTML = '<div class="empty-tip">队列是空的</div>';
    return;
  }
  const queueList = new List({
    container: listEl,
    renderItem: (song, i) => {
      const row = document.createElement('div');
      row.className = 'qd-row';
      row.dataset.i = String(i);

      const img = document.createElement('img');
      img.className = 'qd-cover';
      img.alt = '';
      img.src = song.coverNet || song.coverBili || '';
      img.onerror = () => { img.style.visibility = 'hidden'; };
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'qd-main';
      new TextBox({ text: song.title, fontSize: 13, className: 'qd-title' }).appendTo(main);
      const n = song.sources ? song.sources.length : 1;
      new TextBox({
        text: `${song.artistText || ''}${n > 1 ? ` · ${n} 个音源` : ''}`,
        fontSize: 11,
        className: 'qd-sub',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="qd-dur">${fmtTime(song.duration || 0)}</span>
        <button class="qd-src" title="变更音源"><svg class="icon"><use href="#i-search"/></svg></button>
        <button class="qd-remove" title="移除"><svg class="icon"><use href="#i-close"/></svg></button>`);

      row.querySelector('.qd-src').addEventListener('click', (e) => {
        e.stopPropagation();
        openSourcePicker(song);
      });
      row.querySelector('.qd-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromQueue(i);
        renderQueueDrawer();
      });
      return row;
    },
    onActivate: (song) => {
      const i = state.queue.indexOf(song);
      if (i >= 0) { state.index = i; startTrack(song); }
      toggleQueueDrawer(false);
    },
    onContextMenu: (song, i, e) => {
      showContextMenu(e.clientX, e.clientY, [
        { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
        { label: '从此队列移除', icon: 'i-close', danger: true, action: () => { removeFromQueue(i); renderQueueDrawer(); } },
      ]);
    },
  });
  queueList.setItems(state.queue);
  queueList.setActive(state.index);
  // 光标和底部队列面板对齐：两张表是同一份队列的两个视图
  const paneSel = state.queuePaneList?.selectedIndex;
  queueList.setSelected(paneSel >= 0 ? paneSel : state.index, { scroll: true });
  state.queueList = queueList;
}

/** 抽屉和底部队列面板共用一个光标：在一张表里移动，另一张跟着走 */
export let syncingQueueCursor = false;

export function syncQueueCursor(from) {
  if (syncingQueueCursor) return;
  syncingQueueCursor = true;
  try {
    const to = from === state.queuePaneList ? state.queueList : state.queuePaneList;
    to?.setSelected(from.selectedIndex, { scroll: true });
  } finally { syncingQueueCursor = false; }
}

export function toggleQueueDrawer(force) {
  const d = $('queue-drawer');
  if (!d) return;
  const open = force ?? !d.classList.contains('open');
  if (open) renderQueueDrawer();
  d.classList.toggle('open', open);
  d.setAttribute('aria-hidden', String(!open));
}

$('qd-close')?.addEventListener('click', () => toggleQueueDrawer(false));

// 点击抽屉外部关闭
document.addEventListener('click', (e) => {
  const d = $('queue-drawer');
  if (!d || !d.classList.contains('open')) return;
  if (e.target.closest('#queue-drawer, #queue-line, #dock-expand')) return;
  toggleQueueDrawer(false);
});

export function queueNext(track) {
  const exists = state.queue.findIndex((t) => t.bvid === track.bvid);
  if (exists >= 0) state.queue.splice(exists, 1);
  // 移除位置在当前之前时索引要回退
  if (exists >= 0 && exists <= state.index) state.index = Math.max(0, state.index - 1);
  const insertAt = Math.min(state.queue.length, state.index + 1);
  state.queue.splice(insertAt, 0, track);
  updatePlaylistView();
  saveQueue();
  toast('已加入下一首');
}

/**
 * 合并队列里同 key 的条目（保留首次出现的位置，音源并进去）。
 * 旧版本的 key 不一致问题会留下重复条目，这里统一收拾。返回是否有改动。
 */
export function dedupeQueue() {
  const first = new Map();
  const merged = new Map();     // 被并掉的条目 → 并进了哪一条
  const before = state.queue[state.index];
  const out = [];
  for (const song of state.queue) {
    const key = song.key || Song.keyOf(song);
    const keep = first.get(key);
    if (keep) {
      for (const src of song.sources || []) keep.addSource(src);   // addSource 自己按 bvid 去重
      merged.set(song, keep);
    } else {
      first.set(key, song);
      out.push(song);
    }
  }
  if (out.length === state.queue.length) return false;
  state.queue = out;
  // 当前曲跟着走：正播的那条被并掉了，就指向并进去的那一条
  const cur = merged.get(before) || before;
  state.index = out.indexOf(cur);
  return true;
}

/** 从队列移除（当前播放项移除后自动播放下一个） */
export function removeFromQueue(i) {
  if (i < 0 || i >= state.queue.length) return;
  const wasCurrent = i === state.index;
  state.queue.splice(i, 1);
  if (state.queue.length === 0) {
    state.index = -1;
    source.pause();
  } else if (i < state.index) {
    state.index--;
  } else if (wasCurrent) {
    state.index = Math.min(i, state.queue.length - 1);
    playIndex(state.index);
  }
  updatePlaylistView();
  saveQueue();
}

// ---------------------------------------------------------------------------
// 平台歌单（网易云音乐 / QQ 音乐）里的歌
//   这些歌只有平台身份，没有 B 站视频。入队是一瞬间的事；音源等到真正播放时再找（track.js 的 ensureSource）。
//   key 用平台身份，所以和从平台搜索来的同一首歌在队列里是同一条。
// ---------------------------------------------------------------------------

/** 平台歌曲 → 队列条目（Song，暂无音源） */
export function songFromPlatform(p) {
  const netId = p.platform === 'netease' ? String(p.id) : null;
  const qqMid = p.platform === 'qq' ? String(p.id) : null;
  const base = {
    title: p.title || '', name: p.title || '',
    artistText: p.artistText || '', artist: p.artistText || '',
    duration: p.durationSec || 0, durationSec: p.durationSec || 0,
    coverNet: normPic(p.coverNet || ''),
    album: p.albumText || '', albumText: p.albumText || '',
    netSongId: netId, qqSongMid: qqMid, songSource: p.platform,
    canonical: true,          // 元数据以平台为准，播放时不必再做标题匹配
    matched: true, confidence: 'high',
  };
  const song = new Song(base);
  // 构造函数把 base 自己当成了第一个音源，但它不是视频：清掉，留给真正的 B 站音源
  song.sources = [];
  song.activeSource = 0;
  return song;
}

/** 队列里是否已有这首歌（按平台身份 key 比较） */
function indexOfSong(song) {
  return state.queue.findIndex((t) => (t.key || Song.keyOf(t)) === song.key);
}

/** 插到当前曲之后的位置；没有在播的歌就放队尾 */
function insertPos() {
  return state.index < 0 ? state.queue.length : state.index + 1;
}

/**
 * 把一批平台歌曲加进队列（保持顺序，插在当前曲之后；队列里已有的跳过）。
 * @returns {{added:number, skipped:number}}
 */
export function addSongsToQueue(platformSongs) {
  let at = insertPos();
  let added = 0;
  let skipped = 0;
  for (const p of platformSongs || []) {
    if (!p || !p.id) continue;
    const song = songFromPlatform(p);
    if (indexOfSong(song) >= 0) { skipped++; continue; }
    state.queue.splice(at, 0, song);
    at++;
    added++;
  }
  if (added) { updatePlaylistView(); saveQueue(); }
  return { added, skipped };
}

/** 立即播放一首平台歌曲：不在队列里就插到当前曲之后 */
export function playPlatformSong(p) {
  if (!p || !p.id) return;
  const song = songFromPlatform(p);
  let i = indexOfSong(song);
  if (i < 0) {
    i = insertPos();
    state.queue.splice(i, 0, song);
  } else {
    // 队列里已经有这首歌：以歌单里的平台信息为准校正它。
    //（歌单是这首歌身份的来源；队列里的条目可能被别的流程改过，比如早期自动找音源时标题被写成了视频标题）
    const ex = state.queue[i];
    if (ex !== song && (ex.title !== song.title || !ex.canonical)) {
      ex.title = song.title;
      ex.name = song.title;
      ex.artistText = song.artistText;
      ex.canonical = true;
      ex.matched = true;
      ex.confidence = 'high';
      if (song.coverNet) ex.coverNet = song.coverNet;
    }
  }
  state.index = i;
  startTrack(state.queue[i]);
}
