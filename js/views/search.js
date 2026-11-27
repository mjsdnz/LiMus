/**
 * views/search.js — 搜索与两级结果渲染（一级平台歌曲、二级 B 站音源），以及 B 站直搜。
 */
import { rankMusicResults } from '../bilibili/relevance.js';
import { parseTitle } from '../bilibili/title-parser.js';
import { $, applyCoverImg, esc, fmtTime } from '../core/dom.js';
import { api, state } from '../core/store.js';
import { focusPane, paintFocus, resetListCursor } from '../keyboard.js';
import { applyNewSource, leaveSourcePicker } from '../playback/queue.js';
import { makeTrackFromSong, startTrack } from '../playback/track.js';
import { List } from '../ui/list.js';
import { TextBox } from '../ui/text-box.js';
import { switchView } from './router.js';

// ---------------------------------------------------------------------------
// 轨道模型：从搜索结果行 / 视频详情构造
// ---------------------------------------------------------------------------
export function makeTrackFromSearch(r) {
  // r: biliSearch 返回项 {bvid, title, upName, pic, durationSec, musicScore...}
  const upName = r.upName || r.up || r.author || '';
  const parsed = parseTitle(r.title || '', upName);
  return {
    bvid: r.bvid,
    cid: r.cid || null,
    rawTitle: r.title || '',
    title: parsed.title,
    artists: parsed.artists,
    upName,
    // 展示用"歌手"：标题里显式写明的歌手 > UP 主名；匹配成功后会被音乐平台 artist 覆盖
    artistText: parsed.explicitArtists[0] || upName || '未知UP主',
    confidence: parsed.confidence, // high | low | raw
    coverBili: r.pic || r.cover || '',
    coverNet: null,
    duration: r.durationSec ?? r.duration ?? 0,
    audioUrl: r.audioUrl || null,
    matched: false,
    // 音乐相关性（relevance.js 产出，仅搜索结果行带）
    musicScore: r.musicScore ?? null,
    musicReasons: r.musicReasons || [],
  };
}

// ---------------------------------------------------------------------------
// 搜索 + 结果渲染
// ---------------------------------------------------------------------------
export async function doSearch(preset) {
  // preset 必须是字符串（有些调用点会误把事件对象传进来）
  const raw = typeof preset === 'string' ? preset : $('search-input').value;
  const kw = String(raw || '').trim();
  if (!kw) return;
  switchView('search');
  if (state.mode === 'bili') return searchBiliDirect(kw);
  return searchPlatform(kw);
}

// ---------------------------------------------------------------------------
// 两级搜索
//   一级：音乐平台（歌名/歌手/专辑/封面/歌词 都以平台为准）
//   二级：用平台歌曲信息去 B 站找音源
// ---------------------------------------------------------------------------
export function loadingTip(text) {
  $('view-search').innerHTML = `<div class="empty-tip">${esc(text)}
    <span class="loading-dots"><i></i><i></i><i></i></span></div>`;
}

export async function searchPlatform(kw) {
  loadingTip('正在音乐平台搜索…');
  const res = await api.musicSearch(kw);
  if (!res.ok) { $('view-search').innerHTML = `<div class="empty-tip">平台搜索失败：${esc(res.error)}</div>`; return; }
  state.songs = res.data || [];
  state.song = null;
  state.keyword = kw;
  renderPlatformResults();
  resetListCursor();
}

export async function searchBiliDirect(kw) {
  loadingTip('正在 B 站搜索…');
  const res = await api.search(kw);
  if (!res.ok) {
    $('view-search').innerHTML = `<div class="empty-tip">搜索失败：${esc(res.error)}</div>`;
    return;
  }
  state.keyword = kw;
  // 音乐相关性重排 + 过滤（"仅音乐"开关；过滤后不足 3 条自动放回全部）
  state.results = rankMusicResults(res.data || [], { filter: state.musicOnly });
  renderSearchResults();
  resetListCursor();        // 必须在 DOM 渲染之后，否则列表还没有行可选
}

/** 一级结果：平台歌曲列表 */
export function renderPlatformResults() {
  const wrap = $('view-search');
  wrap.innerHTML = '';
  if (!state.songs.length) {
    wrap.innerHTML = '<div class="empty-tip">平台没有找到歌曲，换个关键词，或切到「B站直搜」</div>';
    return;
  }
  wrap.insertAdjacentHTML('beforeend',
    `<div class="page-head"><h1>搜索</h1><p>「${esc(state.keyword || '')}」· ${state.songs.length} 首平台歌曲</p></div>`
    + sectionLabelHtml('平台歌曲', state.songs.length));
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (song) => {
      const row = document.createElement('div');
      row.className = 'song-row';

      const img = document.createElement('img');
      img.className = 'song-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'song-main';
      new TextBox({ text: song.name, fontSize: 17, className: 'song-title' }).appendTo(main);
      new TextBox({
        text: `${song.artist}${song.album ? ' · ' + song.album : ''}`,
        fontSize: 12,
        className: 'song-sub',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="song-dur">${fmtTime(song.durationSec || 0)}</span>
        <span class="badge song-src ${song.source === 'qq' ? 'rel-mid' : 'rel-high'}">${song.source === 'qq' ? 'QQ音乐' : '网易云'}</span>
        <button class="btn-find" title="在 B 站找这首歌的音源">
          <svg class="icon"><use href="#i-search"/></svg><span>找音源</span>
        </button>`);
      applyCoverImg(img, { coverNet: song.cover });
      row.querySelector('.btn-find').addEventListener('click', (e) => {
        e.stopPropagation();
        openSongSources(song);
      });
      return row;
    },
    onSelect: () => { /* 选中即可，Enter/双击才进入下一级 */ },
    onActivate: (song) => openSongSources(song),
  });
  list.setItems(state.songs);
  state.currentList = list;
  paintFocus();
}

/** 二级：用平台歌曲信息找 B 站音源 */
export async function openSongSources(song) {
  state.song = song;
  state.pickerSong = null;      // 从一级进二级是普通模式，不是「变更音源」
  state.pickerFrom = null;
  loadingTip(`正在 B 站搜索「${song.name} ${song.artist}」音源…`);
  const res = await api.sourceSearch({ name: song.name, artist: song.artist });
  if (!res.ok) {
    $('view-search').innerHTML = `<div class="empty-tip">B 站搜索失败：${esc(res.error)}</div>`;
    return;
  }
  // 把这首歌的时长传给排序：时长接近的视频优先，差太多的压下去
  state.videos = rankMusicResults(res.data || [], {
    filter: state.musicOnly,
    targetSec: song.durationSec || 0,
  });
  renderSourceResults();
  resetListCursor();
  focusPane('content');
}

/** 二级结果：B 站音源列表（元数据来自平台歌曲） */
export function renderSourceResults(opts = {}) {
  const wrap = $('view-search');
  // 「变更音源」模式以 state.pickerSong 为准：重新渲染时 opts 会丢（比如切「仅音乐」），
  // 之前一丢就变回普通二级列表，选一个视频成了新入队播放，而不是换音源
  const picker = opts.picker === undefined ? !!state.pickerSong : !!opts.picker;
  // 不能用 state.song：它会被切歌/匹配等流程改写，导致"给上一首歌换音源"
  const song = opts.song || (picker ? state.pickerSong : state.song);
  wrap.innerHTML = '';

  const crumb = document.createElement('div');
  // 音乐相关性过滤只在二级（B站视频列表）才有意义
  const filterBtn = document.createElement('button');
  filterBtn.className = 'src-filter' + (state.musicOnly ? ' on' : '');
  filterBtn.textContent = '仅音乐';
  filterBtn.title = '只显示与音乐相关的视频';
  filterBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.musicOnly = !state.musicOnly;
    filterBtn.classList.toggle('on', state.musicOnly);
    // 重新打分排序，不必回后端
    state.videos = rankMusicResults(state.videos.map(({ musicScore, musicReasons, ...rest }) => rest), {
      filter: state.musicOnly,
      targetSec: song.durationSec || 0,
    });
    renderSourceResults();
  });
  // 「返回」回哪儿：普通二级回平台结果；变更音源回进来之前的地方（歌单 / 音乐库 / 队列…）
  const backLabel = picker ? (state.pickerFrom?.label || '返回') : '平台结果';
  crumb.className = 'search-crumb';
  crumb.innerHTML = `
    <button class="crumb-back" id="crumb-back"><svg class="icon" style="width:14px;height:14px"><use href="#i-chevron"/></svg><span>${backLabel}</span></button>
    <div class="crumb-song"><img alt="" /><div class="crumb-text"></div></div>
    <span class="crumb-count">${state.videos.length} 个音源</span>`;
  // 标题/歌手同样走 TextBox，永久选中态（这首歌就是当前对象，文字要完整展示）
  const crumbText = crumb.querySelector('.crumb-text');
  new TextBox({
    text: song.name || song.title || '',
    fontSize: 16,
    selected: true,
    className: 'crumb-title',
  }).appendTo(crumbText);
  new TextBox({
    text: `${song.artist || song.artistText || ''}${song.album ? ' · ' + song.album : ''}`,
    fontSize: 12,
    selected: true,
    className: 'crumb-meta',
  }).appendTo(crumbText);
  crumb.appendChild(filterBtn);      // 音乐过滤只在二级出现
  applyCoverImg(crumb.querySelector('img'), { coverNet: song.cover });
  wrap.appendChild(crumb);

  if (!state.videos.length) {
    const tip = document.createElement('div');
    tip.className = 'empty-tip';
    tip.textContent = '没找到音源';
    wrap.appendChild(tip);
  }

  wrap.insertAdjacentHTML('beforeend', sectionLabelHtml('B 站音源', state.videos.length));
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (v) => {
      const track = makeTrackFromSong(song, v);
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.bvid = track.bvid;

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      // 主标题：平台歌名（过长省略/选中滚动）
      new TextBox({ text: track.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      // 副标题：「视频名 | 来源」，同样走 TextBox
      new TextBox({ text: `${v.title} | ${v.upName || '—'}`, fontSize: 12, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(track.duration)}</span>
        ${relevanceHtml(track)}
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      // 音源行用 B 站视频封面（同名的原版/翻唱/现场靠缩略图区分）
      if (track.coverBili) { img.src = track.coverBili; img.onerror = () => applyCoverImg(img, track); }
      else applyCoverImg(img, track);

      row.querySelector('.row-play').addEventListener('click', (e) => {
        e.stopPropagation();
        // 变更音源：换完回到进来之前的地方
        if (picker) applyNewSource(song, v).then(leaveSourcePicker);
        else startTrack(track);
      });
      return row;
    },
    // 双击 / Enter
    onActivate: (v) => (picker ? applyNewSource(song, v).then(leaveSourcePicker)
      : startTrack(makeTrackFromSong(song, v))),
  });
  list.setItems(state.videos);
  // 高亮当前正在播放的那个音源
  const curBvid = state.queue[state.index]?.bvid;
  if (curBvid) list.setActive(state.videos.findIndex((v) => v.bvid === curBvid));
  state.currentList = list;
  paintFocus();

  $('crumb-back').addEventListener('click', () => (picker ? leaveSourcePicker() : renderPlatformResults()));
  markPlayingRow(state.queue[state.index]?.bvid);
}

/** 列表分区标签（增加章节感，避免整屏灰） */
export function sectionLabelHtml(text, count) {
  return `<div class="section-label"><span>${esc(text)}</span>${count != null ? `<span class="count">${count}</span>` : ''}</div>`;
}

export function badgeHtml(confidence) {
  const map = { high: ['高置信', 'high'], low: ['低置信', 'low'], raw: ['未匹配', 'raw'] };
  const [text, cls] = map[confidence] || map.raw;
  return `<span class="badge ${cls}">${text}</span>`;
}

/** 音乐相关性小徽标（title 里带命中理由，悬停可看） */
export function relevanceHtml(track) {
  const s = track.musicScore ?? null;
  if (s === null) return '';
  const cls = s >= 7 ? 'rel-high' : s >= 4 ? 'rel-mid' : 'rel-low';
  const why = (track.musicReasons || []).join('、');
  return `<span class="badge ${cls}" title="音乐相关性 ${s}${why ? '：' + why : ''}">♪ ${s}</span>`;
}

export function renderSearchResults() {
  const wrap = $('view-search');
  wrap.innerHTML = '';
  if (!state.results.length) {
    wrap.innerHTML = '<div class="empty-tip">没有找到结果，换个关键词试试</div>';
    return;
  }
  wrap.insertAdjacentHTML('beforeend',
    `<div class="page-head"><h1>B 站直搜</h1><p>「${esc(state.keyword || '')}」· ${state.results.length} 个结果（已按音乐相关性排序）</p></div>`
    + sectionLabelHtml('视频结果', state.results.length));
  state.results.forEach((r) => {
    const track = makeTrackFromSearch(r);
    const row = document.createElement('div');
    row.className = 'result-row';
    row.dataset.bvid = track.bvid;
    row.innerHTML = `
      <img class="result-cover" alt="" />
      <div class="row-main"><div class="result-title">${esc(track.title)}</div>
        <div class="result-up">${esc(r.title)} | ${esc(r.upName || '—')}</div></div>
      <span class="result-dur">${fmtTime(track.duration)}</span>
      ${relevanceHtml(track)}
      ${badgeHtml(track.confidence)}
      <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`;
    applyCoverImg(row.querySelector('.result-cover'), track);
    row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
    // 一级行单击是「进入二级找音源」，二级行单击就直接播放（保持"点一下往下走"的一致语义）
    row.addEventListener('click', () => startTrack(track));
    wrap.appendChild(row);
  });
  markPlayingRow(state.queue[state.index]?.bvid);
}

export function markPlayingRow(bvid) {
  // bvid 为空（平台歌单里的歌还没找到音源）时必须全部清掉：
  // 没有 data-bvid 的行和它比较会得到 undefined === undefined，整列都被标成「正在播放」
  document.querySelectorAll('.result-row').forEach((r) =>
    r.classList.toggle('playing', !!bvid && r.dataset.bvid === bvid));
}

$('search-btn').addEventListener('click', () => doSearch());

   // 不能直接传 doSearch：会把 MouseEvent 当关键词

// 搜索模式切换（平台两级 / B站直搜）
document.querySelectorAll('#search-mode button').forEach((b) => {
  b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    document.querySelectorAll('#search-mode button').forEach((x) => {
      const on = x === b;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', String(on));
    });
    // 有当前关键词就直接按新模式重搜
    const kw = $('search-input').value.trim();
    if (kw) doSearch();
  });
});

$('search-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.stopPropagation();        // 必须拦住冒泡：否则 document 的键盘树会把这次 Enter 当成「激活列表第一项」直接开播
  // 回车即离开输入框进入选择阶段：焦点交给内容区，↑↓ 直接选结果
  const keyword = $('search-input').value.trim();
  $('search-input').blur();
  resetListCursor();
  focusPane('content');
  if (keyword) doSearch(keyword);
});
