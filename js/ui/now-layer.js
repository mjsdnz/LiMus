/**
 * ui/now-layer.js — 沉浸层：打开/收起、底部播放控制、窗口键、动作按钮。
 */
import { $, fmtTime } from '../core/dom.js';
import { api, state } from '../core/store.js';
import { source } from '../playback/player.js';
import { copyText, currentBiliUrl, openExternal, paintNowPlaying } from '../playback/track.js';
import { refreshNpFavBtn, toggleLocalFav } from '../views/library.js';
import { closeViz } from './spectrum.js';

// ---------------------------------------------------------------------------
// 播放视图（沉浸层）：从播放坞升起，Esc / 收起按钮关闭
// ---------------------------------------------------------------------------
export function openNow() {
  const layer = $('now-layer');
  if (!layer) return;
  const cur = state.queue[state.index];
  if (cur) paintNowPlaying(cur);
  refreshNpFavBtn();
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
  document.dispatchEvent(new CustomEvent('limus:now-opened'));
}

export function closeNow() {
  const layer = $('now-layer');
  if (!layer) return;
  closeViz();
  if (layer.contains(document.activeElement)) $('dock-track').focus({ preventScroll: true });
  layer.classList.remove('open');
  layer.setAttribute('aria-hidden', 'true');
}

export function isNowOpen() {
  const layer = $('now-layer');
  return !!layer && layer.classList.contains('open');
}

// ---------------------------------------------------------------------------
// 沉浸层底部控制栏：与播放坞共用同一套逻辑（点底部按钮 = 点坞里按钮）
// ---------------------------------------------------------------------------
(() => {
  const progress = $('npb-progress');
  if (!progress) return;
  let npSeeking = false;
  progress.addEventListener('input', () => {
    const dur = source.duration;
    if (!dur) return;
    npSeeking = true;
    const pct = Number(progress.value) / 10;
    progress.style.setProperty('--fill', pct.toFixed(2) + '%');
    $('npb-cur').textContent = fmtTime((Number(progress.value) / 1000) * dur);
  });
  progress.addEventListener('change', () => {
    const dur = source.duration;
    if (dur) source.seek((Number(progress.value) / 1000) * dur);
    npSeeking = false;
  });
  // 拖动期间不让 200ms 轮询覆盖进度条
  const origPoll = progress.addEventListener; // no-op，仅为可读
  $('npb-play').addEventListener('click', () => $('btn-play').click());
  $('npb-prev').addEventListener('click', () => $('btn-prev').click());
  $('npb-next').addEventListener('click', () => $('btn-next').click());
})();

// Esc 的处理已合并进「键盘焦点树」的全局分支，避免两个监听器各关一层
// （之前这里留了一份旧实现，一次 ESC 会同时关掉可视化和沉浸层）

$('np-win-min')?.addEventListener('click', () => api.appWindow.minimize());

$('np-win-max')?.addEventListener('click', () => api.appWindow.toggleMaximize());

$('np-win-close')?.addEventListener('click', () => api.appWindow.close());

// 播放中页面的两个动作按钮
$('np-open-bili')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  openExternal(currentBiliUrl(task));
});

$('np-copy-bili')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  copyText(currentBiliUrl(task));
});

$('np-fav')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  if (task) toggleLocalFav(task);
});

// 沉浸层：返回按钮和全局 Esc。
$('np-close')?.addEventListener('click', closeNow);
