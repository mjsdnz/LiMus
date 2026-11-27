/**
 * core/dom.js — 通用 DOM 工具：取元素、转义、时间格式、toast、状态栏文字、封面地址处理。
 */
import { config } from './store.js';

export const $ = (id) => document.getElementById(id);

// ---------------------------------------------------------------------------
// 通用 UI 工具
// ---------------------------------------------------------------------------
export let toastTimer = null;

export function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

export function fmtTime(sec) {  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function coverUrl(track) {
  // 封面双源：按配置选择；auto = 网络优先，加载失败回退 B 站（onerror 处理）
  if (config.coverSource === 'bili') return normPic(track.coverBili);
  if (config.coverSource === 'net') return track.coverNet ? track.coverNet : normPic(track.coverBili);
  return track.coverNet ? track.coverNet : normPic(track.coverBili); // auto
}

export function normPic(url) {
  if (!url) return '';
  // B站 pic 可能缺协议前缀；网易云接口返回的是 http://，而 CSP 只放行 https
  if (url.startsWith('//')) return 'https:' + url;
  return url.replace(/^http:\/\//i, 'https://');
}

// 无封面时的占位（与 UI 表面色一致的均衡器剪影，避免破图）
export const COVER_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect width='96' height='96' fill='%231F232D'/%3E%3Cpath d='M30 60V38M40 60V30M50 60V44M60 60V34' stroke='%23333A49' stroke-width='5' stroke-linecap='round'/%3E%3C/svg%3E";

export function applyCoverImg(imgEl, track) {
  if (!imgEl) return;
  const net = normPic(track.coverNet);
  const bili = normPic(track.coverBili);
  const primary = config.coverSource === 'bili' ? bili : (net || bili);
  const fallback = config.coverSource === 'bili' ? net : (bili || net);
  imgEl.src = primary || COVER_PLACEHOLDER;
  imgEl.onerror = () => {
    imgEl.onerror = null;
    imgEl.src = (fallback && fallback !== primary) ? fallback : COVER_PLACEHOLDER;
  };
}

// 状态栏状态文字（播放中显示歌曲，闲置显示就绪）
export function setStatusBar(text) {
  const el = $('sb-status');
  if (el) el.textContent = text;
}

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
