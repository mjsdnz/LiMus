/**
 * LiMus — preload
 * contextBridge 暴露 biliAPI（渲染层唯一通道）。
 * 只挂在主窗口上；登录窗口（B 站 / 网易云 / QQ 音乐）不挂 preload——第三方页面不该拿到这个桥。
 */
const { contextBridge, ipcRenderer } = require('electron');

// 统一的 bili-request 代理调用：{ok, data|error}
const callBili = (name, params = {}) => ipcRenderer.invoke('bili-request', { name, params });
// 音乐平台账号相关：{ok, data|error}
const callPlatform = (name, params) => ipcRenderer.invoke('platform-request', { name, params });
const PROVIDER_API = { netease: 'net', qq: 'qq' };   // 内部接口名前缀

contextBridge.exposeInMainWorld('biliAPI', {
  // B站 API（主进程 js/bilibili/api.js 分发）
  search: (keyword) => callBili('biliSearch', { keyword }),
  view: (bvid) => callBili('biliView', { bvid }),
  // 兼容两种调用风格：playurl({bvid, cid}) 或 playurl(bvid, cid)
  playurl: (a, b) => typeof a === 'object' && a !== null
    ? callBili('biliPlayurl', a)
    : callBili('biliPlayurl', { bvid: a, cid: b }),
  subtitle: (a, b) => typeof a === 'object' && a !== null
    ? callBili('biliSubtitle', a)
    : callBili('biliSubtitle', { bvid: a, cid: b }),
  // B 站收藏夹（在线）：传 metaId 取内容，不传则取收藏夹列表
  favs: (metaId) => callBili('biliFavList', metaId ? { metaId } : {}),

  // 本地收藏（本机，与 B 站收藏分立）
  localFavs: {
    list: () => ipcRenderer.invoke('local-favs-list'),
    toggle: (track) => ipcRenderer.invoke('local-favs-toggle', track),
    remove: (bvid) => ipcRenderer.invoke('local-favs-remove', bvid),
  },
  queue: {
    load: () => ipcRenderer.invoke('queue-load'),
    save: (snapshot) => ipcRenderer.invoke('queue-save', snapshot),
    // 队列文件损坏、主进程已把它改名留底并从空队列继续时触发
    onRecovered: (cb) => ipcRenderer.on('queue-recovered', (_e, info) => cb(info)),
  },
  // 音乐平台搜索（matcher 的 fetcher；返回项含 id）
  netSearch: (keyword) => callBili('netSearch', { keyword }),
  netLyric: (id) => callBili('netLyric', { id }),
  netSongDetail: (id) => callBili('netSongDetail', { id }),
  // 一级搜索：平台合并结果；二级搜索：按平台歌曲找 B 站音源
  musicSearch: (keyword) => callBili('musicSearch', { keyword }),
  sourceSearch: (song) => callBili('sourceSearch', song),
  // QQ 音乐（双引擎匹配的第二数据源 + 歌词）
  qqSearch: (keyword) => callBili('qqSearch', { keyword }),
  qqLyric: (songmid) => callBili('qqLyric', { songmid }),

  // 配置
  getConfig: () => ipcRenderer.invoke('get-config'),
  setConfig: (patch) => ipcRenderer.invoke('set-config', patch),

  // B 站登录（内置登录窗口 + Cookie 自动识别）
  login: () => ipcRenderer.invoke('bili-login-open'),
  logout: () => ipcRenderer.invoke('bili-logout'),
  loginStatus: () => ipcRenderer.invoke('bili-login-status'),
  onLoginState: (cb) => ipcRenderer.on('bili-login-state', (_e, s) => cb(s)),

  // 音乐平台账号（网易云 / QQ 音乐）：provider = 'netease' | 'qq'
  // 登录态、歌单列表、歌单曲目。只读，不会改动对方账号里的任何东西
  platform: {
    login: (provider) => ipcRenderer.invoke('platform-login-open', provider),
    logout: (provider) => ipcRenderer.invoke('platform-logout', provider),
    status: (provider) => ipcRenderer.invoke('platform-login-status', provider),
    onLoginState: (provider, cb) => ipcRenderer.on(`${provider}-login-state`, (_e, s) => cb(s)),
    // playlists 的 params 只给自动化测试用（读公开账号的歌单，不需要登录）；正常调用不传
    playlists: (provider, params) => callPlatform(`${PROVIDER_API[provider]}Playlists`, params),
    songs: (provider, id) => callPlatform(`${PROVIDER_API[provider]}PlaylistSongs`, { id }),
  },

  // 迷你浏览器
  // 无边框窗口控制
  appWindow: {
    minimize: () => ipcRenderer.invoke('win-minimize'),
    toggleMaximize: () => ipcRenderer.invoke('win-toggle-maximize'),
    close: () => ipcRenderer.invoke('win-close'),
    isMaximized: () => ipcRenderer.invoke('win-is-maximized'),
    dragStart: (payload) => ipcRenderer.send('win-drag-start', payload),
    dragMove: (dx, dy) => ipcRenderer.send('win-drag-move', { dx, dy }),
    dragEnd: () => ipcRenderer.send('win-drag-end'),
    onState: (cb) => ipcRenderer.on('window-state', (_e, s) => cb(s)),
  },

  // 系统交互（右键菜单用）
  copyText: (text) => ipcRenderer.invoke('copy-text', text),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
});
