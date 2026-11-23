/**
 * LiMus — preload
 * contextBridge 暴露 biliAPI（渲染层唯一通道）；同一文件也作为迷你浏览器的 guest preload，
 * 额外暴露 biliGuest.pick(bvid) 供注入按钮回传。
 */
const { contextBridge, ipcRenderer } = require('electron');

// 统一的 bili-request 代理调用：{ok, data|error}
const callBili = (name, params = {}) => ipcRenderer.invoke('bili-request', { name, params });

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
  // 音乐平台搜索（matcher 的 fetcher；返回项含 id）
  netSearch: (keyword) => callBili('netSearch', { keyword }),
  netLyric: (id) => callBili('netLyric', { id }),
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

  // 迷你浏览器
  openMiniBrowser: () => ipcRenderer.invoke('open-mini-browser'),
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
  // 迷你浏览器点「收听」送来的 bvid
  onListenCurrent: (cb) => ipcRenderer.on('bili-listen-current', (_e, bvid) => cb(bvid)),
});

// 迷你浏览器 guest 页用：注入按钮点击后回传 bvid（在普通网页里只有这个桥可用）
contextBridge.exposeInMainWorld('biliGuest', {
  pick: (bvid) => ipcRenderer.send('bili-listen-current', bvid),
});
