/**
 * LiMus — 渲染层入口。
 * 这里只有启动顺序；逻辑分别在 core/ ui/ views/ playback/ 和 keyboard.js。
 * 模块结构见 DESIGN.md §8。
 */
import './ui/window-controls.js';   // 只有副作用的模块（事件绑定），必须显式导入才会被加载
import { $ } from './core/dom.js';
import { api, config, setConfig, state } from './core/store.js';
import { applyTheme, bindPaletteButton } from './ui/theme.js';
import { fillSettings, refreshLoginState, refreshPlatformAccounts, renderAccount } from './views/settings.js';
import { initNowTextBoxes, refreshSourceBtn } from './playback/track.js';
import { openSourcePicker, restoreQueue, updateQueueLine } from './playback/queue.js';
import { openPlatformPlaylist, renderPlaylistTab, setPlaylistLoader } from './views/playlists.js';
import { paintFocus } from './keyboard.js';
import { source } from './playback/player.js';
import { startSpec } from './ui/spectrum.js';
import { goView, switchView } from './views/router.js';

// 启动即应用
applyTheme(localStorage.getItem('limus-theme') || 'default');

// ---- 启动（顺序即依赖）----
setConfig(await api.getConfig());
document.querySelectorAll('#search-mode button').forEach((x) =>
  x.classList.toggle('active', x.dataset.mode === state.mode));
fillSettings();
renderAccount({ loggedIn: !!config.hasSession });
refreshLoginState();
refreshPlatformAccounts();
state.localFavs = (await api.localFavs.list().catch(() => [])) || [];
await restoreQueue();
initNowTextBoxes();
refreshSourceBtn(state.queue[state.index] || null);
api.appWindow?.isMaximized?.().then((m) => document.body.classList.toggle('is-maximized', !!m)).catch(() => {});
switchView('search');
paintFocus();
startSpec();
updateQueueLine();
bindPaletteButton();
$('view-search').innerHTML = `
  <div class="search-start">
    <svg class="icon" aria-hidden="true"><use href="#i-search"/></svg>
    <h1>搜索音乐</h1>
    <p>输入歌名、歌手，或粘贴 B 站链接。</p>
    <button type="button" id="search-start-button">开始搜索 <kbd>/</kbd></button>
  </div>`;
$('search-start-button').addEventListener('click', () => $('search-input').focus());

// 调试钩子（仅 localStorage 显式开启）：localStorage.setItem('limus-debug','1') 后刷新
if (localStorage.getItem('limus-debug') === '1') {
  window.__limus = {
    state,
    source,
    getConfig: () => config,
    lyricLines: () => (state.lyricEngine && state.lyricEngine.lyrics ? state.lyricEngine.lyrics.length : -1),
    pickSource: (i = state.index) => openSourcePicker(state.queue[i]),
    srcBtnInfo: () => { const b = $('src-btn'); return { text: b?.textContent, hasHandler: typeof b?.onclick }; },
    lyricHead: () => (state.lyricEngine && state.lyricEngine.lyrics ? state.lyricEngine.lyrics.slice(0, 3) : []),
    // 歌单页签（音乐库 → 歌单）。loader 可以替换：不登录也能用公开账号的歌单走通整条流程（自动化测试用）
    playlists: {
      render: () => { goView('favs'); state.favTab = 'pl'; return renderPlaylistTab(); },
      open: (pl) => openPlatformPlaylist(pl),
      setLoader: (fn) => setPlaylistLoader(fn),
    },
  };
}
