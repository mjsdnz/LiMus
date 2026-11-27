/**
 * ui/theme.js — TUI 调色板：6 套配色，存 localStorage，切换即时生效。
 */
import { $, toast } from '../core/dom.js';

// ---------------------------------------------------------------------------
// 主题（TUI 调色板）：默认蓝，其余在设置里选；存 localStorage，切换即时生效
// ---------------------------------------------------------------------------
export const THEMES = ['default', 'amber', 'green', 'commander', 'os2', 'mono'];

export const THEME_LABELS = {
  default: 'Default · 蓝',
  amber: 'Amber · 琥珀磷光',
  green: 'Green · 绿磷光',
  commander: 'Commander · 蓝底黄字',
  os2: 'OS/2 · 青灰',
  mono: 'Monochrome · 单色白',
};

export function applyTheme(name, announce) {
  const t = THEMES.includes(name) ? name : 'default';
  document.body.dataset.theme = t;
  try { localStorage.setItem('limus-theme', t); } catch { /* 忽略 */ }
  const sel = $('cfg-theme');
  if (sel) sel.value = t;
  if (announce) toast('配色：' + (THEME_LABELS[t] || t));
}

// ---------------------------------------------------------------------------
// 顶栏调色板按钮：点一下换一套
// ---------------------------------------------------------------------------
export function bindPaletteButton() {
  const btn = $('palette-btn');
  if (!btn) return;
  const refresh = () => {
    const t = document.body.dataset.theme || 'default';
    const nameEl = $('palette-name');
    if (nameEl) nameEl.textContent = t.toUpperCase();   // 只显示色名，前面有颜色方块
  };
  btn.addEventListener('click', () => {
    const cur = document.body.dataset.theme || 'default';
    const next = THEMES[(THEMES.indexOf(cur) + 1) % THEMES.length];
    applyTheme(next, true);
    refresh();
  });
  refresh();
  // 设置里改配色时，顶栏按钮也要跟着变
  $('cfg-theme')?.addEventListener('change', refresh);
}
