/**
 * playback/player.js — 播放器：音频源、进度条、播放/暂停/上下首、音量、播放坞的点击与右键。
 */
import { BiliSource } from '../bili-source.js';
import { $, fmtTime, toast } from '../core/dom.js';
import { state } from '../core/store.js';
import { showContextMenu } from '../ui/context-menu.js';
import { openNow } from '../ui/now-layer.js';
import { toggleLocalFav } from '../views/library.js';
import { openSourcePicker, saveQueue } from './queue.js';
import { startTrack } from './track.js';

// ---------------------------------------------------------------------------
// 播放控制
// ---------------------------------------------------------------------------
export const audioEl = $('audio');

export const source = new BiliSource(audioEl);

source.on('ended', () => nextTrack());

source.on('decode-error', (e) => toast(e.message));

source.on('error', (e) => toast(e.message));

source.on('timeupdate', updateProgress);

export function updateProgress() {
  const cur = source.currentTime, dur = source.duration;
  $('time-cur').textContent = fmtTime(cur);
  $('time-total').textContent = fmtTime(dur);
  if (!seeking && dur) {
    const bar = $('progress');
    const pct = (cur / dur) * 100;
    bar.value = Math.round(pct * 10);
    // 新拟物主题用 --fill 画"已播放"区间
    bar.style.setProperty('--fill', pct.toFixed(2) + '%');
    // 沉浸层底部进度条同步
    const nb = $('npb-progress');
    if (nb) { nb.value = Math.round(pct * 10); nb.style.setProperty('--fill', pct.toFixed(2) + '%'); }
    const nc = $('npb-cur'), nt = $('npb-total');
    if (nc) nc.textContent = fmtTime(cur);
    if (nt) nt.textContent = fmtTime(dur);
  }
}

// 进度条拖动：拖动中实时反馈（时间文本 + 轨道高亮），松手 seek
export let seeking = false;

$('progress').addEventListener('input', () => {
  seeking = true;
  const dur = source.duration;
  if (dur) {
    const target = (Number($('progress').value) / 1000) * dur;
    $('progress').style.setProperty('--fill', (Number($('progress').value) / 10).toFixed(2) + '%');
    $('time-cur').textContent = fmtTime(target);
    $('dock-progress').classList.add('dragging');
  }
});

$('progress').addEventListener('change', () => {
  const dur = source.duration;
  if (dur) source.seek((Number($('progress').value) / 1000) * dur);
  seeking = false;
  $('dock-progress').classList.remove('dragging');
});

// 播放/暂停图标切换（SVG sprite）
export const ICON_PLAY = '<svg class="icon"><use href="#i-play"/></svg>';

export const ICON_PAUSE = '<svg class="icon"><use href="#i-pause"/></svg>';

export function setPlayBtn(playing) {
  const btn = $('btn-play');
  if (!btn) return;
  btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  btn.classList.toggle('is-playing', !!playing);
  btn.title = playing ? '暂停' : '播放';
  btn.setAttribute('aria-label', playing ? '暂停' : '播放');
  // 沉浸层底部控制栏同步
  const nb = $('npb-play');
  if (nb) {
    nb.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    nb.classList.toggle('is-playing', !!playing);
    nb.title = playing ? '暂停' : '播放';
  }
}

$('btn-play').addEventListener('click', async () => {
  if (!audioEl.src) { if (state.queue.length) playIndex(0); return; }
  if (source.playing) { source.pause(); setPlayBtn(false); }
  else { await source.play().catch(() => {}); setPlayBtn(true); }
});

$('btn-prev').addEventListener('click', () => {
  if (state.index > 0) playIndex(state.index - 1);
});

$('btn-next').addEventListener('click', () => nextTrack());

// 音量
export const volumeEl = $('volume');

if (volumeEl) {
  volumeEl.addEventListener('input', () => {
    source.setVolume(Number(volumeEl.value) / 100);
  });
  volumeEl.addEventListener('dblclick', () => { volumeEl.value = 100; source.setVolume(1); });
}

// 点播放条左侧（封面/歌名）→ 打开「播放中」页面
$('dock-track').addEventListener('click', () => openNow());

// 播放面板右键：为当前这首歌换一个 B 站音源
// stopPropagation：否则冒泡到 document 上播放坞的通用右键菜单，会把这份专用菜单盖掉
$('dock-track').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  e.stopPropagation();
  const song = state.queue[state.index];
  if (!song) return;
  showContextMenu(e.clientX, e.clientY, [
    { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
  ]);
});

// 队列抽屉的入口已移到「队列」面板本身，这个按钮从播放面板移除
$('dock-fav').addEventListener('click', () => {
  const cur = state.queue[state.index];
  if (cur) toggleLocalFav(cur);
});

export function nextTrack() {
  if (state.index < state.queue.length - 1) playIndex(state.index + 1);
  else { setPlayBtn(false); } // 队尾：停止
}

export async function playIndex(i) {
  const track = state.queue[i];
  if (!track) return;
  state.index = i;
  saveQueue();
  await startTrack(track);
}
