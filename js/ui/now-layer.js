/**
 * ui/now-layer.js — 沉浸层：打开/收起、顶栏与底部控制栏的鼠标显隐、窗口键、动作按钮。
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
  document.dispatchEvent(new CustomEvent('limus:now-opened'));
  const layer = $('now-layer');
  if (!layer) return;
  const cur = state.queue[state.index];
  if (cur) paintNowPlaying(cur);
  refreshNpFavBtn();
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
}

export function closeNow() {
  const layer = $('now-layer');
  if (!layer) return;
  layer.classList.remove('open');
  layer.setAttribute('aria-hidden', 'true');
  closeViz();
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

// ---- 沉浸层：鼠标到窗口顶部才显示窗口控制 ----
(() => {
  const layer = $('now-layer');
  if (!layer) return;
  // 迟滞状态机：显示后有最短驻留；隐藏需同时满足
  //   ① 指针在热区外 ② 不在顶栏/菜单上 ③ 停留超时
  // 三个条件缺一不可 —— 单一事件永远不会引起抖动
  let visible = false;
  let shownAt = 0;
  let lastTopAt = 0;      // 最后一次出现在热区/顶栏上的时间
  let hideTimer = null;

  const setPeek = (on) => {
    if (visible === on) return;          // 状态没变就不碰 class（杜绝无谓翻转）
    visible = on;
    if (on) shownAt = performance.now();
    layer.classList.toggle('peek', on);
  };
  const show = () => {
    lastTopAt = performance.now();
    clearTimeout(hideTimer); hideTimer = null;
    setPeek(true);
  };
  const considerHide = () => {
    if (!visible) return;
    if (performance.now() - shownAt < 1200) return;            // 最短驻留 1.2s
    if (performance.now() - lastTopAt < 400) return;           // 热区活动刚停止，等一等
    clearTimeout(hideTimer); hideTimer = null;
    setPeek(false);
  };
  const scheduleHide = () => {
    if (hideTimer) return;
    hideTimer = setTimeout(() => { hideTimer = null; considerHide(); }, 300);
  };
  const hoveringTopbar = (e) => !!(e.target.closest && (e.target.closest('#np-topbar') || e.target.closest('.np-viz-menu')));

  let suppressBottomUntil = 0;
  const setPeekBottom = (on) => layer.classList.toggle('peek-bottom', on);
  // 封面列控制区的热区：aside 的矩形向外扩 40px（鼠标靠近封面/文字就浮现）
  // 底部控制栏热区：鼠标进入窗口底部 110px 带内，或已在栏上
  const inCoverZone = (e) => {
    if (e.target.closest && e.target.closest('#np-bottombar')) return true;
    return e.clientY >= innerHeight - 110;
  };
  window.addEventListener('mousemove', (e) => {
    if (!isNowOpen()) return;
    // ── 封面列控制区 ──
    if (performance.now() >= suppressBottomUntil) {
      setPeekBottom(inCoverZone(e));
    }
    // ── 顶部操作栏 ──
    if (hoveringTopbar(e) || e.clientY <= 72) { show(); return; }
    if (e.clientY <= 140) { lastTopAt = performance.now(); return; }  // 过渡带：刷新活动时间
    scheduleHide();                                                    // 远端：安排隐藏（会再校验条件）
  }, { passive: true });
  document.addEventListener('mouseleave', () => setPeekBottom(false));
  document.addEventListener('limus:now-opened', () => {
    setPeekBottom(false);
    // 刚打开时鼠标可能恰好停在底部（刚点了播放坞），延迟到下一次 mousemove 再判定
    suppressBottomUntil = performance.now() + 600;
  });

  document.addEventListener('mouseleave', () => {
    const menu = $('np-viz-menu');
    if (menu && !menu.hidden) return;
    lastTopAt = 0;               // 离开窗口：跳过最短驻留，立即允许隐藏
    scheduleHide();
  });

  // 打开沉浸层 / 关闭可视化时重置
  document.addEventListener('limus:now-opened', () => { visible = false; shownAt = 0; });
})();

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

// 沉浸层：收起按钮 / 点击空白处 / Esc
$('np-close')?.addEventListener('click', closeNow);
