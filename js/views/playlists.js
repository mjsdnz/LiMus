/**
 * views/playlists.js — 「音乐库 → 歌单」：网易云音乐 / QQ 音乐账号里的歌单（在线，只读）。
 *
 * 和「B 站收藏夹」同一层级：页签 → 歌单列表 → 点进去是曲目。
 * 歌单里的歌只有平台身份，没有 B 站视频：加入队列是一瞬间的事，音源等播放时再自动找。
 */
import { $, applyCoverImg, esc, fmtTime, toast } from '../core/dom.js';
import { api, config, state } from '../core/store.js';
import { paintFocus } from '../keyboard.js';
import { Song } from '../model/song.js';
import { addSongsToQueue, playPlatformSong } from '../playback/queue.js';
import { List } from '../ui/list.js';
import { TextBox } from '../ui/text-box.js';
import { bindFavTabs, favTabsHtml } from './library.js';

const PLATFORMS = ['netease', 'qq'];
const PLATFORM_LABEL = { netease: '网易云', qq: 'QQ 音乐' };

const isLoggedIn = (p) => (p === 'netease' ? !!config.hasNetease : !!config.hasQq);

// 取歌单列表的方式。默认走主进程（需要登录）；自动化测试可以换成读公开账号的那条路，
// 这样不登录也能把「列表 → 内容页 → 加入队列 → 播放」整条流程走通。
// 两种方式返回的都是 IPC 的 {ok, data}，统一在下面拆包——拆包逻辑只有一份，测试走的就是它。
//（之前测试入口直接返回数组，绕开了拆包，于是「忘了主进程返回带一层 {ok,data}」这个 bug 溜到了真实登录时才炸）
let loader = null;
export function setPlaylistLoader(fn) { loader = typeof fn === 'function' ? fn : null; }
const unwrap = (r) => {
  if (!r || !r.ok) throw new Error((r && r.error) || '加载失败');
  return r.data || [];
};
const loadPlaylists = (p) => Promise.resolve(loader ? loader(p) : api.platform.playlists(p)).then(unwrap);

function tabsAndHead() {
  return `<div class="page-head"><h1>音乐库</h1><p>网易云音乐与 QQ 音乐账号里的歌单（在线，只读）</p></div>` + favTabsHtml();
}

// 期间用户可能已经切到别的页签 / 视图：切走了就别再动这块 DOM
const stillHere = () => state.view === 'favs' && state.favTab === 'pl';

/** 当前点开的歌单（变更音源之后要回到这里）；当前曲目列表里 平台身份 key → 行号 */
let currentPlaylist = null;
let songKeys = null;

/** 回到刚才点开的歌单（用于从「变更音源」返回） */
export function reopenCurrentPlaylist() {
  if (currentPlaylist) return openPlatformPlaylist(currentPlaylist);
}

// 当前曲变了（播放 / 切歌 / 自动下一首）：内容页里正在播放的那一行跟着反色
document.addEventListener('limus:track-changed', (e) => {
  const list = state.currentList;
  if (!list || !songKeys || !stillHere()) return;
  const key = e.detail && e.detail.key;
  list.setActive(key && songKeys.has(key) ? songKeys.get(key) : -1);
});

const platformKey = (s) => Song.keyOf({ netSongId: s.platform === 'netease' ? s.id : null, qqSongMid: s.platform === 'qq' ? s.id : null });

// 页签列表和歌单内容页都是异步渲染、写同一块 DOM。从「变更音源」返回时 goView 会触发页签加载，
// 紧接着又要打开歌单：两边抢着写，页签那边后完成就会把歌单页盖掉。
// 用一个序号裁决：谁后发起谁说了算，先发起的那次渲染完成后发现序号变了就直接放弃。
let renderSeq = 0;

/** 页签主页面：两个账号的歌单合成一张列表 */
export async function renderPlaylistTab() {
  const wrap = $('view-favs');
  const mySeq = ++renderSeq;
  wrap.innerHTML = tabsAndHead() + '<div class="empty-tip">加载歌单…</div>';
  bindFavTabs();

  const logged = PLATFORMS.filter((p) => isLoggedIn(p) || !!loader);
  if (!logged.length) {
    wrap.innerHTML = tabsAndHead() + '<div class="empty-tip">还没有登录音乐平台账号<br/>到「设置」里登录网易云音乐或 QQ 音乐，这里就会出现你的歌单</div>';
    bindFavTabs();
    return;
  }

  const results = await Promise.all(logged.map(async (p) => {
    try { return { p, list: await loadPlaylists(p) }; }
    catch (e) { return { p, error: (e && e.message) || '加载失败' }; }
  }));
  if (!stillHere() || mySeq !== renderSeq) return;     // 期间已经切走，或者又打开了某个歌单

  wrap.innerHTML = tabsAndHead();
  bindFavTabs();
  currentPlaylist = null;     // 回到了歌单列表
  songKeys = null;

  const notices = [
    ...PLATFORMS.filter((p) => !isLoggedIn(p)).map((p) => `未登录${PLATFORM_LABEL[p]}`),
    ...results.filter((r) => r.error).map((r) => `${PLATFORM_LABEL[r.p]}：${r.error}`),
  ];
  if (notices.length) wrap.insertAdjacentHTML('beforeend', `<div class="empty-tip">${notices.map(esc).join('<br/>')}</div>`);

  const items = results.flatMap((r) => (r.list || []).map((pl) => ({ ...pl, provider: r.p })));
  if (!items.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">账号里没有歌单</div>');
    return;
  }

  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (pl) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.plId = pl.id;

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      img.loading = 'lazy';       // 大账号可能有几百个歌单，封面只在滚到眼前时才加载
      row.appendChild(img);
      applyCoverImg(img, { coverNet: pl.cover || '' });

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: pl.name, fontSize: 17, className: 'result-title' }).appendTo(main);
      const who = pl.isOwn ? '' : ` · ${pl.creator || '他人'}`;
      new TextBox({ text: `${PLATFORM_LABEL[pl.provider]} · ${pl.count || 0} 首${who}`, fontSize: 12, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend',
        '<button class="btn-find" title="打开"><svg class="icon"><use href="#i-chevron"/></svg><span>打开</span></button>');
      row.querySelector('.btn-find').addEventListener('click', (e) => {
        e.stopPropagation();
        openPlatformPlaylist(pl);
      });
      return row;
    },
    onActivate: (pl) => openPlatformPlaylist(pl),
  });
  list.setItems(items);
  state.currentList = list;
  paintFocus();
}

/** 点进一个歌单：曲目列表。逐首播放，或整张加入队列 */
export async function openPlatformPlaylist(pl) {
  const wrap = $('view-favs');
  const mySeq = ++renderSeq;     // 后发起：还在路上的页签列表渲染会让位
  currentPlaylist = pl;
  songKeys = null;
  wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">加载中…</div>';
  bindFavTabs();

  let songs;
  try {
    const r = await api.platform.songs(pl.provider, pl.id);
    if (!r || !r.ok) throw new Error((r && r.error) || '加载失败');
    songs = (r.data && r.data.songs) || [];
  } catch (e) {
    if (!stillHere()) return;
    wrap.innerHTML = favTabsHtml() + `<div class="empty-tip">加载失败：${esc((e && e.message) || '')}</div>`;
    bindFavTabs();
    return;
  }
  if (!stillHere()) return;

  wrap.innerHTML = favTabsHtml();
  bindFavTabs();

  const by = pl.isOwn ? '' : ` · ${pl.creator || ''}`;
  wrap.insertAdjacentHTML('beforeend', `
    <div class="search-crumb">
      <button class="crumb-back" id="pl-back"><svg class="icon" style="width:14px;height:14px"><use href="#i-chevron"/></svg><span>歌单</span></button>
      <div class="crumb-song"><div>
        <div class="crumb-title">${esc(pl.name)}</div>
        <div class="crumb-meta">${PLATFORM_LABEL[pl.provider]} · ${songs.length} 首${esc(by)} · 音源在播放时自动从 B 站寻找</div>
      </div></div>
      <div class="crumb-actions">
        <button id="pl-add-all" class="btn btn-primary" ${songs.length ? '' : 'disabled'}>全部加入队列</button>
        <button id="pl-play-all" class="btn btn-ghost" ${songs.length ? '' : 'disabled'}>播放全部</button>
      </div>
    </div>`);

  $('pl-back').addEventListener('click', () => renderPlaylistTab());
  $('pl-add-all').addEventListener('click', () => {
    const { added, skipped } = addSongsToQueue(songs);
    toast(`已加入 ${added} 首${skipped ? `（${skipped} 首已在队列里）` : ''}`);
  });
  $('pl-play-all').addEventListener('click', () => {
    addSongsToQueue(songs);
    playPlatformSong(songs[0]);
  });

  if (!songs.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">这个歌单是空的</div>');
    return;
  }

  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (s) => {
      const row = document.createElement('div');
      row.className = 'result-row';

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      img.loading = 'lazy';       // 上千首的歌单不该一次发出全部封面请求
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: s.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      new TextBox({ text: s.albumText ? `${s.artistText} · ${s.albumText}` : s.artistText, fontSize: 12, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(s.durationSec)}</span>
        <button class="row-fav" title="加入队列"><svg class="icon" style="width:14px;height:14px"><use href="#i-queue"/></svg></button>
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);
      applyCoverImg(img, { coverNet: s.coverNet || '' });
      row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); playPlatformSong(s); });
      row.querySelector('.row-fav').addEventListener('click', (e) => {
        e.stopPropagation();
        const { added } = addSongsToQueue([s]);
        toast(added ? '已加入队列' : '已经在队列里了');
      });
      return row;
    },
    onActivate: (s) => playPlatformSong(s),
  });
  list.setItems(songs);
  // 记下 平台身份 key → 行号：之后每次切歌，limus:track-changed 都靠它把正在播放的那一行标成反色
  songKeys = new Map(songs.map((s, i) => [platformKey(s), i]));
  const cur = state.queue[state.index];
  list.setActive(cur && songKeys.has(cur.key) ? songKeys.get(cur.key) : -1);
  state.currentList = list;
  paintFocus();
}
