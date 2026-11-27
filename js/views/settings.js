/**
 * views/settings.js — 「设置」视图：配置项、B 站 / 网易云 / QQ 音乐的登录态。
 */
import { $, toast } from '../core/dom.js';
import { api, config, setConfig, state } from '../core/store.js';
import { applyTheme } from '../ui/theme.js';
import { loadFavsView } from './library.js';

// ---------------------------------------------------------------------------
// 设置视图
// ---------------------------------------------------------------------------
/** 设置页回填（新结构去掉了手动 SESSDATA 输入，字段缺失时跳过） */
$('cfg-theme')?.addEventListener('change', (e) => applyTheme(e.target.value, true));

export function fillSettings() {
  const set = (id, v) => { const el = $(id); if (el) el.value = v; };
  set('cfg-cover', config.coverSource || 'auto');
  set('cfg-quality', config.audioQuality || 'max');
  set('cfg-lyric', config.lyricSource || 'auto');
}

$('cfg-save').addEventListener('click', async () => {
  const patch = {
    coverSource: $('cfg-cover').value,
    audioQuality: $('cfg-quality').value,
    lyricSource: $('cfg-lyric').value,
  };
  // 手动 SESSDATA 只在填了内容时覆盖（否则会把内置登录拿到的 Cookie 清掉）
  const manual = $('cfg-sessdata')?.value.trim();
  if (manual) patch.sessdata = manual;
  setConfig(await api.setConfig(patch));
  updateLoginBadge();
  toast(config.hasSession ? '已保存 · 音质/歌词源在下一首生效' : '设置已保存 · 音质/歌词源在下一首生效');
});

/** 设置页账号区渲染（徽标 / 昵称 / 头像 / 按钮） */
export function renderAccount(info = {}) {
  const loggedIn = info.loggedIn ?? !!config.hasSession;
  // 先缓存头像 URL，卡片和导航轨都用它（之前顺序错了，卡片拿不到）
  if (info.face) state.accountFace = String(info.face).replace(/^http:/, 'https:');
  // 顶栏状态位 + 设置卡片徽标（两个独立元素，之前是同一个 ID 导致设置页永远显示未登录）
  const badgeText = loggedIn ? (info.vip ? '大会员' : '已登录') : '未登录';
  for (const id of ['login-badge', 'login-badge-card']) {
    const b = $(id);
    if (!b) continue;
    b.textContent = badgeText;
    if (b.classList.contains('badge')) {
      b.className = 'badge ' + (loggedIn ? 'badge-ok' : 'badge-dim');
    }
  }
  const name = $('login-name');
  if (name) name.textContent = loggedIn ? (info.uname || '已登录') : '未登录';
  const hint = $('login-hint');
  if (hint) {
    hint.textContent = loggedIn
      ? '已自动保存 Cookie：可用 192kbps+/FLAC 音质、CC 字幕歌词与收藏夹'
      : '在应用内登录后自动保存 Cookie，解锁 192kbps+/FLAC、CC 字幕歌词与收藏夹';
  }
  const face = $('login-face');
  if (face) {
    const url = loggedIn ? (state.accountFace || '') : '';
    if (url) { face.src = url; face.classList.remove('hidden'); }
    else { face.removeAttribute('src'); face.classList.add('hidden'); }
  }
  const loginBtn = $('bili-login-btn');
  const logoutBtn = $('bili-logout-btn');
  if (loginBtn) loginBtn.classList.toggle('hidden', loggedIn);
  if (logoutBtn) logoutBtn.classList.toggle('hidden', !loggedIn);

  // 导航轨底部账号块
  // 导航轨底部账号块已移除（用户反馈没用），账号信息只在设置页展示
}

export function updateLoginBadge() { renderAccount({ loggedIn: !!config.hasSession }); }

// 登录窗口里登录成功后，主进程会把登录态推过来
api.onLoginState(async (state) => {
  try { setConfig(await api.getConfig()); } catch { /* 忽略 */ }
  renderAccount(state && state.loggedIn !== undefined ? state : { loggedIn: !!config.hasSession });
  if (state && state.toast) {
    toast(state.loggedIn ? `已登录：${state.uname || 'B 站账号'}` : '已退出登录');
  }
});

export async function refreshLoginState() {
  try {
    const st = await api.loginStatus();
    renderAccount(st && st.loggedIn ? st : { loggedIn: false });
  } catch {
    renderAccount({ loggedIn: !!config.hasSession });
  }
}

$('bili-login-btn')?.addEventListener('click', async () => {
  toast('已打开 B 站登录窗口，登录后自动保存');
  try { await api.login(); } catch (e) { toast('打开登录窗口失败：' + (e.message || '')); }
});

$('bili-logout-btn')?.addEventListener('click', async () => {
  await api.logout().catch(() => {});
  setConfig({ ...config, hasSession: false });
  renderAccount({ loggedIn: false });
  toast('已退出登录');
});

// ---------------------------------------------------------------------------
// 音乐平台账号（网易云音乐 / QQ 音乐）：登录后可在「音乐库 → 歌单」浏览自己的歌单
// ---------------------------------------------------------------------------
const PLATFORM_LABELS = { netease: '网易云音乐', qq: 'QQ 音乐' };
const PLATFORMS = ['netease', 'qq'];

/** 单个平台的账号区：徽标 + 昵称 + 登录 / 退出按钮的显隐 */
export function renderPlatformAccount(provider, info = {}) {
  const loggedIn = !!info.loggedIn;
  const expired = !loggedIn && !!info.expired;
  const badge = $(`acc-${provider}-badge`);
  if (badge) {
    badge.textContent = loggedIn ? '已登录' : (expired ? '已过期' : '未登录');
    badge.className = 'badge ' + (loggedIn ? 'badge-ok' : 'badge-dim');
  }
  const name = $(`acc-${provider}-name`);
  if (name) name.textContent = loggedIn ? (info.nickname || '已登录') : (expired ? '登录已过期，请重新登录' : '未登录');
  document.querySelectorAll(`.acc-login[data-provider="${provider}"]`).forEach((b) => b.classList.toggle('hidden', loggedIn));
  document.querySelectorAll(`.acc-logout[data-provider="${provider}"]`).forEach((b) => b.classList.toggle('hidden', !loggedIn));
}

/** 登录态变化后，如果正停在音乐库的「歌单」页签，顺手刷新 */
function refreshPlaylistTab() {
  if (state.view === 'favs' && state.favTab === 'pl') loadFavsView();
}

for (const p of PLATFORMS) {
  document.querySelector(`.acc-login[data-provider="${p}"]`)?.addEventListener('click', async () => {
    toast(`已打开${PLATFORM_LABELS[p]}登录窗口，登录后自动识别`);
    try { await api.platform.login(p); } catch (e) { toast('打开登录窗口失败：' + (e.message || '')); }
  });
  document.querySelector(`.acc-logout[data-provider="${p}"]`)?.addEventListener('click', async () => {
    await api.platform.logout(p).catch(() => {});
    try { setConfig(await api.getConfig()); } catch { /* 忽略 */ }
    renderPlatformAccount(p, { loggedIn: false });
    toast(`已退出${PLATFORM_LABELS[p]}登录`);
    refreshPlaylistTab();
  });
  // 登录窗口里登录成功后，主进程会把登录态推过来
  api.platform.onLoginState(p, async (s) => {
    try { setConfig(await api.getConfig()); } catch { /* 忽略 */ }
    renderPlatformAccount(p, s && s.loggedIn ? s : { loggedIn: false });
    if (s && s.silent === false) {
      toast(s.loggedIn ? `已登录${PLATFORM_LABELS[p]}：${s.nickname || ''}` : `已退出${PLATFORM_LABELS[p]}登录`);
      refreshPlaylistTab();
    }
  });
}

/** 启动与进入设置页时向主进程核对两家的登录态（有 Cookie 但已过期 → 显示「已过期」） */
export async function refreshPlatformAccounts() {
  for (const p of PLATFORMS) {
    try {
      const st = await api.platform.status(p);
      renderPlatformAccount(p, st || { loggedIn: false });
    } catch {
      renderPlatformAccount(p, { loggedIn: p === 'netease' ? config.hasNetease : config.hasQq });
    }
  }
}
