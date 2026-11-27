/**
 * views/library.js — 「音乐库」视图：本地收藏与 B 站收藏夹。
 */
import { $, applyCoverImg, esc, fmtTime, toast } from '../core/dom.js';
import { api, config, state } from '../core/store.js';
import { paintFocus } from '../keyboard.js';
import { startTrack } from '../playback/track.js';
import { List } from '../ui/list.js';
import { TextBox } from '../ui/text-box.js';
import { badgeHtml, makeTrackFromSearch } from './search.js';
import { renderPlaylistTab } from './playlists.js';

// ---------------------------------------------------------------------------
// 收藏：本地收藏（本机）与 B 站收藏夹（在线）分立，暂不做同步
// ---------------------------------------------------------------------------
state.favTab = 'local';

state.localFavs = [];

export function favTabsHtml() {
  return `
    <div class="fav-tabs">
      <button class="fav-tab ${state.favTab === 'local' ? 'active' : ''}" data-tab="local">
        <svg class="icon"><use href="#i-heart"/></svg><span>本地收藏</span>
        <span class="fav-count">${state.localFavs.length}</span>
      </button>
      <button class="fav-tab ${state.favTab === 'bili' ? 'active' : ''}" data-tab="bili">
        <svg class="icon"><use href="#i-list"/></svg><span>B 站收藏夹</span>
      </button>
      <button class="fav-tab ${state.favTab === 'pl' ? 'active' : ''}" data-tab="pl" title="网易云音乐 / QQ 音乐账号里的歌单">
        <svg class="icon"><use href="#i-disc"/></svg><span>歌单</span>
      </button>
    </div>`;
}

export function bindFavTabs() {
  document.querySelectorAll('#view-favs .fav-tab').forEach((b) => {
    b.addEventListener('click', () => { state.favTab = b.dataset.tab; loadFavsView(); });
  });
}

/** 收藏页入口（按当前 tab 渲染） */
export async function loadFavsView() {
  const wrap = $('view-favs');
  state.localFavs = (await api.localFavs.list().catch(() => [])) || [];
  if (state.favTab === 'local') return renderLocalFavs();
  if (state.favTab === 'pl') return renderPlaylistTab();
  return renderBiliFavs();
}

// ---- 本地收藏 ----
export function renderLocalFavs() {
  const wrap = $('view-favs');
  wrap.innerHTML = `<div class="page-head"><h1>音乐库</h1><p>本地收藏与 B 站收藏夹分立，互不影响</p></div>` + favTabsHtml();
  bindFavTabs();
  if (!state.localFavs.length) {
    wrap.insertAdjacentHTML('beforeend',
      '<div class="empty-tip">本地收藏是空的<br/>在结果行或播放中点右侧 ♥ 收藏（只存本机，不影响 B 站收藏夹）</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const tracks = state.localFavs.map((t) => {
    const track = makeTrackFromSearch({
      bvid: t.bvid, cid: t.cid, title: t.rawTitle || t.title,
      upName: t.upName, pic: t.coverBili, durationSec: t.duration,
    });
    track.title = t.title || track.title;
    track.artistText = t.artistText || track.artistText;
    track.coverNet = t.coverNet || '';
    track.confidence = t.confidence || 'raw';
    track.canonical = !!t.canonical;
    track.netSongId = t.netSongId || null;
    track.qqSongMid = t.qqSongMid || null;
    track.songSource = t.songSource || null;
    return track;
  });

  const list = new List({
    container: listEl,
    renderItem: (track) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.bvid = track.bvid;

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: track.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      new TextBox({ text: track.artistText || '', fontSize: 12, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(track.duration)}</span>
        ${badgeHtml(track.confidence)}
        <button class="row-fav" title="从本地收藏移除"><svg class="icon" style="width:14px;height:14px"><use href="#i-trash"/></svg></button>
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      applyCoverImg(img, track);
      row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
      row.querySelector('.row-fav').addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.localFavs.remove(track.bvid);
        toast('已从本地收藏移除');
        loadFavsView();
      });
      return row;
    },
    onActivate: (track) => startTrack(track),
  });
  list.setItems(tracks);
  state.currentList = list;
  paintFocus();
}

// ---- B 站收藏夹（在线，只读）----
export async function renderBiliFavs() {
  const wrap = $('view-favs');
  wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">加载 B 站收藏夹…</div>';
  bindFavTabs();
  if (!config.hasSession) {
    wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">B 站收藏夹需要登录<br/>到「设置」点「登录 B 站」即可</div>';
    bindFavTabs();
    return;
  }
  const res = await api.favs();
  if (!res.ok) {
    wrap.innerHTML = favTabsHtml() + `<div class="empty-tip">加载失败：${esc(res.error || '')}</div>`;
    bindFavTabs();
    return;
  }
  const folders = res.data || [];
  wrap.innerHTML = favTabsHtml();
  bindFavTabs();
  if (!folders.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">没有收藏夹</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (f) => {
      const row = document.createElement('div');
      row.className = 'song-row';

      const icon = document.createElement('div');
      icon.className = 'fav-icon';
      icon.innerHTML = '<svg class="icon"><use href="#i-list"/></svg>';
      row.appendChild(icon);

      const main = document.createElement('div');
      main.className = 'song-main';
      new TextBox({ text: f.title, fontSize: 17, className: 'song-title' }).appendTo(main);
      new TextBox({ text: `${f.count || 0} 个视频`, fontSize: 12, className: 'song-sub' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend',
        '<button class="btn-find"><svg class="icon"><use href="#i-chevron"/></svg><span>打开</span></button>');
      row.querySelector('.btn-find').addEventListener('click', (e) => {
        e.stopPropagation();
        openFavFolder(f);
      });
      return row;
    },
    onActivate: (f) => openFavFolder(f),
  });
  list.setItems(folders);
  state.currentList = list;
  paintFocus();
}

export async function openFavFolder(folder) {
  const wrap = $('view-favs');
  wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">加载中…</div>';
  bindFavTabs();
  const res = await api.favs(folder.id);
  if (!res.ok) {
    wrap.innerHTML = favTabsHtml() + `<div class="empty-tip">加载失败：${esc(res.error || '')}</div>`;
    bindFavTabs();
    return;
  }
  const items = res.data || [];
  wrap.innerHTML = favTabsHtml();
  bindFavTabs();

  const crumb = document.createElement('div');
  crumb.className = 'search-crumb';
  crumb.innerHTML = `
    <button class="crumb-back" id="fav-back"><svg class="icon" style="width:14px;height:14px"><use href="#i-chevron"/></svg><span>收藏夹</span></button>
    <div class="crumb-song"><div>
      <div class="crumb-title">${esc(folder.title)}</div>
      <div class="crumb-meta">${items.length} 个视频（在线，只读）</div>
    </div></div>`;
  wrap.appendChild(crumb);

  items.forEach((r) => {
    const track = makeTrackFromSearch(r);
    const row = document.createElement('div');
    row.className = 'result-row';
    row.dataset.bvid = track.bvid;
    row.innerHTML = `
      <img class="result-cover" alt="" />
      <div class="row-main"><div class="result-title">${esc(track.title)}</div>
        <div class="result-up">${esc(track.artistText)}</div></div>
      <span class="result-dur">${fmtTime(track.duration)}</span>
      ${badgeHtml(track.confidence)}
      <button class="row-fav" title="收藏到本地"><svg class="icon" style="width:14px;height:14px"><use href="#i-heart"/></svg></button>
      <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`;
    applyCoverImg(row.querySelector('.result-cover'), track);
    row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
    row.querySelector('.row-fav').addEventListener('click', async (e) => { e.stopPropagation(); toggleLocalFav(track); });
    row.addEventListener('dblclick', () => startTrack(track));
    wrap.appendChild(row);
    state.results.push(r);   // 供右键菜单取 track
  });
  $('fav-back').addEventListener('click', renderBiliFavs);
}

/** 收藏/取消收藏到本地 */
export async function toggleLocalFav(track) {
  if (!track || !track.bvid) return;
  const r = await api.localFavs.toggle(track);
  if (!r || !r.ok) { toast('操作失败'); return; }
  state.localFavs = r.list || [];
  toast(r.added ? '已收藏到本地' : '已取消收藏');
  if (state.view === 'favs' && state.favTab === 'local') renderLocalFavs();
  refreshNpFavBtn();
}

export function isLocalFav(bvid) {
  return state.localFavs.some((x) => x.bvid === bvid);
}

export function refreshNpFavBtn() {
  const cur = state.queue[state.index];
  const faved = !!(cur && isLocalFav(cur.bvid));

  // 沉浸层按钮
  const btn = $('np-fav');
  if (btn) {
    btn.innerHTML = `<svg class="icon"><use href="#i-heart"/></svg><span>${faved ? '已收藏' : '收藏'}</span>`;
    btn.classList.toggle('btn-primary', faved);
    btn.classList.toggle('btn-ghost', !faved);
  }
  // 播放坞的心形：实心/描边切换
  const dockFav = $('dock-fav');
  if (dockFav) {
    dockFav.style.color = faved ? 'var(--danger)' : '';
    dockFav.title = faved ? '已收藏到本地（点击取消）' : '收藏到本地';
  }
}
