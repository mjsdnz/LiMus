/**
 * LiMus — Electron 主进程
 * 职责：窗口、配置持久化、B站 API 代理（渲染层禁止直连 bilibili，绕 CORS）、迷你浏览器。
 */
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');

let mainWindow = null;
let miniBrowserWin = null; // 迷你浏览器窗口引用，防重复创建

// ---------------------------------------------------------------------------
// 配置持久化：userData/config.json
//   敏感字段（SESSDATA / buvid3）用 Windows DPAPI 加密后存盘：
//   Electron safeStorage → DPAPI（绑定当前 Windows 用户，拷走文件也解不开）
//   落盘格式： "sessdata": "enc:<base64>"
// ---------------------------------------------------------------------------
const { safeStorage } = require('electron');

const configPath = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULT_CONFIG = { sessdata: '', buvid3: '', coverSource: 'auto', audioQuality: 'max', lyricSource: 'auto' };
const ENC_PREFIX = 'enc:';

/** 明文 → DPAPI 密文（不可用或空值时原样返回） */
function encSecret(s) {
  if (!s) return '';
  try {
    if (safeStorage.isEncryptionAvailable()) {
      return ENC_PREFIX + safeStorage.encryptString(String(s)).toString('base64');
    }
  } catch (e) { console.warn('[main] 加密失败，回退明文:', e.message); }
  return s;
}

/** DPAPI 密文 → 明文（失败返回空串，视为未登录） */
function decSecret(s) {
  if (!s) return '';
  if (!String(s).startsWith(ENC_PREFIX)) return s;   // 兼容旧的明文配置
  try {
    return safeStorage.decryptString(Buffer.from(String(s).slice(ENC_PREFIX.length), 'base64'));
  } catch (e) {
    console.warn('[main] 解密失败（可能换了 Windows 用户或配置被改动）:', e.message);
    return '';
  }
}

function loadConfig() {
  let raw = { ...DEFAULT_CONFIG };
  try { raw = { ...raw, ...JSON.parse(fs.readFileSync(configPath(), 'utf-8')) }; } catch { /* 首次运行 */ }
  // 旧版明文配置：读入后立刻加密重写（迁移）
  const hadPlain = (raw.sessdata && !String(raw.sessdata).startsWith(ENC_PREFIX))
    || (raw.buvid3 && !String(raw.buvid3).startsWith(ENC_PREFIX));
  const cfg = { ...raw, sessdata: decSecret(raw.sessdata), buvid3: decSecret(raw.buvid3) };
  if (hadPlain) { setTimeout(() => saveConfig(cfg), 0); }
  return cfg;
}

/** 落盘时加密敏感字段（内存里始终是明文，供 API 层使用） */
function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    const onDisk = { ...cfg, sessdata: encSecret(cfg.sessdata), buvid3: encSecret(cfg.buvid3) };
    fs.writeFileSync(configPath(), JSON.stringify(onDisk, null, 2), 'utf-8');
  } catch (e) {
    console.error('[main] 保存配置失败:', e);
  }
}
let config = null; // 在 ready 后初始化

// ---------------------------------------------------------------------------
// 本地收藏：userData/local-favs.json（与 B 站收藏夹完全分立，暂不做同步）
//   存的是播放所需的曲目快照；音频地址不存（播放时重新取签名 URL）
// ---------------------------------------------------------------------------
const localFavsPath = () => path.join(app.getPath('userData'), 'local-favs.json');
let localFavs = [];

function loadLocalFavs() {
  try {
    const arr = JSON.parse(fs.readFileSync(localFavsPath(), 'utf-8'));
    // 按 bvid 去重（历史数据可能有重复条目），保留最早保存的那条
    const seen = new Set();
    localFavs = (Array.isArray(arr) ? arr : []).filter((t) => {
      if (!t || !t.bvid || seen.has(t.bvid)) return false;
      seen.add(t.bvid);
      return true;
    });
  } catch { localFavs = []; }
  return localFavs;
}

function saveLocalFavs() {
  try {
    fs.mkdirSync(path.dirname(localFavsPath()), { recursive: true });
    fs.writeFileSync(localFavsPath(), JSON.stringify(localFavs, null, 2), 'utf-8');
  } catch (e) { console.error('[main] 保存本地收藏失败:', e); }
}

/** 只保留重放需要的字段，避免把临时状态写进收藏 */
function slimTrack(t) {
  const keys = ['bvid', 'cid', 'rawTitle', 'title', 'artistText', 'upName',
    'coverBili', 'coverNet', 'duration', 'confidence', 'canonical',
    'songSource', 'netSongId', 'qqSongMid', 'album', 'musicScore'];
  const out = {};
  for (const k of keys) if (t[k] !== undefined) out[k] = t[k];
  out.savedAt = Date.now();
  return out;
}

ipcMain.handle('local-favs-list', () => localFavs);

ipcMain.handle('local-favs-toggle', (_e, track) => {
  if (!track || !track.bvid) return { ok: false, error: '无效曲目' };
  const i = localFavs.findIndex((x) => x.bvid === track.bvid);
  if (i >= 0) {
    localFavs.splice(i, 1);
    saveLocalFavs();
    return { ok: true, added: false, list: localFavs };
  }
  localFavs.unshift(slimTrack(track));
  saveLocalFavs();
  return { ok: true, added: true, list: localFavs };
});

ipcMain.handle('local-favs-remove', (_e, bvid) => {
  localFavs = localFavs.filter((x) => x.bvid !== bvid);
  saveLocalFavs();
  return { ok: true, list: localFavs };
});

// ---------------------------------------------------------------------------
// B站 API 层（js/bilibili/api.js 由另一 agent 提供，CommonJS；容错占位）
// ---------------------------------------------------------------------------
let bili = null;
try {
  bili = require('./js/bilibili/api.js');
} catch (e) {
  console.warn('[main] api.js 未就绪:', e.message);
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1060,
    height: 700,
    minWidth: 900,
    minHeight: 600,
    title: 'LiMus',
    backgroundColor: '#E0E5EC',
    // 自绘标题栏（风格统一优先），但不用 transparent：
    //   transparent 在 Windows 上会让 maximize/unmaximize 不触发、isMaximized()
    //   恒 false、窗口被撑出屏幕、贴边分屏失效（Electron 官方 issue #23275）——
    //   这是之前"最大化后按钮点不中"的真正病根。
    //   非透明 + thickFrame 让系统用 **原生圆角**（Win11 DWM）裁切窗口，
    //   视觉上仍是圆角外壳，而最大化、拖动、双击、Aero Snap 全部恢复原生行为。
    frame: false,
    thickFrame: true,
    titleBarStyle: 'hidden',
    roundedCorners: true,
    autoHideMenuBar: true,
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile('index.html');
  // 等首帧渲染完再显示，避免白闪
  mainWindow.once('ready-to-show', () => mainWindow.show());

  // 最大化状态变化 → 通知渲染层切换按钮图标
  const pushWinState = () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window-state', { maximized: mainWindow.isMaximized() });
    }
  };
  mainWindow.on('maximize', pushWinState);
  mainWindow.on('unmaximize', pushWinState);
}

app.whenReady().then(() => {
  config = loadConfig();
  loadLocalFavs();
  // 把已加载配置交给 api 层（Cookie 等），失败不影响启动
  try { bili && bili.initConfig && bili.initConfig(config); } catch (e) { console.warn('[main] initConfig 失败:', e.message); }

  // 启动时自动识别：会话里已有 B 站 Cookie（上次登录过）而配置里没有 → 直接采用
  if (!config.sessdata) {
    readBiliCookies().then((c) => { if (c.sessdata) adoptCookies(true).catch(() => {}); }).catch(() => {});
  }

  // 关键：B 站 CDN（bilivideo/hdslb/akamaized/upos）校验 Referer，
  // <audio> 直连时 Referer 是 file:// 会被 403 → 表现为媒体解码错误。
  // 这里对主窗口会话的所有 B 站域请求统一改写 Referer/UA。
  session.defaultSession.webRequest.onBeforeSendHeaders((details, callback) => {
    const u = details.url;
    if (/bilivideo|hdslb|akamaized|upos-|bilibili\.com/.test(u)) {
      details.requestHeaders['Referer'] = 'https://www.bilibili.com/';
      details.requestHeaders['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
      delete details.requestHeaders['Origin'];
    }
    callback({ requestHeaders: details.requestHeaders });
  });

  // B 站 CDN 不带 CORS 头，而渲染层 <audio crossOrigin=anonymous>（可视化
  // MediaElementSource 必需）会因此被拦。这里统一补 CORS 响应头。
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    if (/bilivideo|akamaized|hdslb|upos-/.test(details.url)) {
      details.responseHeaders['Access-Control-Allow-Origin'] = ['*'];
      details.responseHeaders['Access-Control-Allow-Headers'] = ['Range, Referer, User-Agent'];
    }
    callback({ responseHeaders: details.responseHeaders });
  });

  // 彻底移除原生菜单栏（File/Edit/View…）
  try { const { Menu } = require('electron'); Menu.setApplicationMenu(null); } catch (e) { void e; }

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------------------------------------------------------------------------
// IPC：配置
// ---------------------------------------------------------------------------
/** 交给渲染层的配置：敏感字段剥离，只暴露"是否已登录" */
function publicConfig() {
  const { sessdata, buvid3, ...rest } = config || {};
  void buvid3;
  return { ...rest, hasSession: !!sessdata };
}

ipcMain.handle('get-config', () => publicConfig());

ipcMain.handle('set-config', (_e, patch) => {
  config = { ...config, ...patch };
  saveConfig(config);
  // 同步给 api 层（Cookie/音质变化）
  try { bili && bili.setConfig && bili.setConfig(patch); } catch (e) { console.warn('[main] api.setConfig 失败:', e.message); }
  return publicConfig();
});

// ---------------------------------------------------------------------------
// IPC：系统交互（右键菜单：复制 / 打开外部链接）
// ---------------------------------------------------------------------------
ipcMain.handle('copy-text', (_e, text) => {
  const { clipboard } = require('electron');
  clipboard.writeText(String(text || ''));
  return true;
});

ipcMain.handle('open-external', async (_e, url) => {
  // 只允许 http(s)，避免被注入 file:// 等危险协议
  const u = String(url || '');
  if (!/^https?:\/\//i.test(u)) throw new Error('仅支持 http(s) 链接');
  const { shell } = require('electron');
  await shell.openExternal(u);
  return true;
});

// ---------------------------------------------------------------------------
// B 站登录：打开登录窗口 → 自动读取会话 Cookie（SESSDATA / buvid3）
// 说明：登录页与迷你浏览器共用 defaultSession，用户登录成功后 Cookie 就在
//       session 里；我们轮询 cookies.get 抓取即可，无需用户手动复制。
// ---------------------------------------------------------------------------
let loginWin = null;
let loginPollTimer = null;

/** 从默认会话里读出 B 站 Cookie 字段 */
async function readBiliCookies() {
  try {
    const list = await session.defaultSession.cookies.get({ domain: 'bilibili.com' });
    const get = (n) => (list.find(c => c.name === n) || {}).value || '';
    return {
      sessdata: get('SESSDATA'),
      buvid3: get('buvid3') || get('buvid4'),
      dedeUserID: get('DedeUserID'),
    };
  } catch {
    return { sessdata: '', buvid3: '', dedeUserID: '' };
  }
}

/** 把会话里的 Cookie 写入配置并通知渲染层 */
async function adoptCookies(silent = false) {
  const c = await readBiliCookies();
  if (!c.sessdata) return null;
  const patch = { sessdata: c.sessdata };
  if (c.buvid3) patch.buvid3 = c.buvid3;
  config = { ...config, ...patch };
  saveConfig(config);
  try { bili && bili.setConfig && bili.setConfig(patch); } catch (e) { void e; }
  // 取账号名用于展示（可选，失败不影响登录态）
  let info = { loggedIn: true };
  try { info = (await bili.handlers.biliUserInfo()) || info; } catch (e) { void e; }
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bili-login-state', { loggedIn: true, ...info, silent });
  }
  return info;
}

function closeLoginWindow() {
  if (loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null; }
  if (loginWin && !loginWin.isDestroyed()) loginWin.close();
  loginWin = null;
}

function openLoginWindow() {
  if (loginWin && !loginWin.isDestroyed()) { loginWin.focus(); return; }

  loginWin = new BrowserWindow({
    width: 1040,
    height: 720,
    title: '登录 B 站 — LiMus',
    backgroundColor: '#0A0B10',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  loginWin.loadURL('https://passport.bilibili.com/login').catch((e) => console.warn('[login] 加载失败:', e.message));
  loginWin.webContents.on('did-fail-load', (_e, code, desc) => console.warn('[login] did-fail-load', code, desc));

  loginWin.on('closed', () => { loginWin = null; if (loginPollTimer) { clearInterval(loginPollTimer); loginPollTimer = null; } });

  // 每 1.5s 检查会话里是否出现 SESSDATA；出现即视为登录成功
  loginPollTimer = setInterval(async () => {
    if (!loginWin || loginWin.isDestroyed()) { closeLoginWindow(); return; }
    const info = await adoptCookies(true);
    if (info && info.loggedIn) {
      closeLoginWindow();
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('bili-login-state', { loggedIn: true, uname: info.uname || '', face: info.face || '', vip: !!info.vip, toast: true });
      }
    }
  }, 1500);
}

// ---------------------------------------------------------------------------
// IPC：无边框窗口的自绘控制
// ---------------------------------------------------------------------------
ipcMain.handle('win-minimize', () => { if (mainWindow) mainWindow.minimize(); });
ipcMain.handle('win-toggle-maximize', () => {
  if (!mainWindow) return false;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
  return mainWindow.isMaximized();
});
ipcMain.handle('win-close', () => { if (mainWindow) mainWindow.close(); });
ipcMain.handle('win-is-maximized', () => !!(mainWindow && mainWindow.isMaximized()));

// 手动拖动：渲染层在 mousedown 后把"指针相对屏幕的位移"发过来，主进程移动窗口。
// 用于沉浸层顶栏——那里用 app-region:drag 会吞掉双击，需要自己处理双击最大化。
let dragStart = null;
ipcMain.on('win-drag-start', (_e, payload) => {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (mainWindow.isMaximized()) return;        // 最大化时不拖动（与系统行为一致：先还原再拖可后续加）
  dragStart = { ...payload, bounds: mainWindow.getBounds() };
});
ipcMain.on('win-drag-move', (_e, { dx, dy }) => {
  if (!dragStart || !mainWindow || mainWindow.isDestroyed()) return;
  const b = dragStart.bounds;
  mainWindow.setPosition(Math.round(b.x + dx), Math.round(b.y + dy));
});
ipcMain.on('win-drag-end', () => { dragStart = null; });

ipcMain.handle('bili-login-open', () => { openLoginWindow(); return true; });

ipcMain.handle('bili-logout', async () => {
  closeLoginWindow();
  config = { ...config, sessdata: '', buvid3: '' };
  saveConfig(config);
  try { bili && bili.setConfig && bili.setConfig({ sessdata: '', buvid3: '' }); } catch (e) { void e; }
  // 清掉会话里的 B 站 Cookie，避免下次启动又被自动登录
  try {
    const list = await session.defaultSession.cookies.get({ domain: 'bilibili.com' });
    for (const c of list) {
      const url = `https://${(c.domain || '').replace(/^\./, '')}${c.path || '/'}`;
      await session.defaultSession.cookies.remove(url, c.name).catch(() => {});
    }
  } catch (e) { void e; }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('bili-login-state', { loggedIn: false });
  return true;
});

ipcMain.handle('bili-login-status', async () => {
  const local = !!config.sessdata;
  if (!local) return { loggedIn: false };
  try {
    const info = await bili.handlers.biliUserInfo();
    return info && info.loggedIn ? info : { loggedIn: false, expired: true };
  } catch {
    return { loggedIn: true };
  }
});

// ---------------------------------------------------------------------------
// IPC：B站请求代理。统一返回 {ok:true, data} | {ok:false, error}
// ---------------------------------------------------------------------------
ipcMain.handle('bili-request', async (_e, { name, params }) => {
  if (!bili || !bili.handlers || !bili.handlers[name]) {
    return { ok: false, error: 'api.js 未就绪' };
  }
  try {
    const data = await bili.handlers[name](params || {});
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
  }
});

// ---------------------------------------------------------------------------
// 迷你浏览器：加载 bilibili.com，video/BV 页注入「♪ 收听此视频」按钮
// 按钮点击 → guest preload 的 contextBridge biliGuest.pick(bvid) → IPC 回主窗口
// ---------------------------------------------------------------------------
const MINI_PRELOAD = path.join(__dirname, 'electron-preload.js'); // 与主窗口共用 preload（含 biliGuest 桥）

// 注入到 B 站视频页的「收听」按钮：样式与 LiMus 主界面同一套设计语言
// （深色卡片 + accent 渐变 + 14px 圆角 + 柔和阴影 + 内联 SVG 图标）
const INJECT_JS = `
(() => {
  const BV_RE = /video\\/(BV[\\w]+)/;
  const m = location.pathname.match(BV_RE);
  const old = document.getElementById('bm-listen-btn');
  if (old) old.remove(); // 幂等：先移除旧按钮
  if (!m) return;
  const bvid = m[1];

  const css = document.createElement('style');
  css.id = 'bm-listen-style';
  css.textContent = \`
    #bm-listen-btn {
      position: fixed; top: 76px; right: 20px; z-index: 999999;
      display: inline-flex; align-items: center; gap: 8px;
      height: 38px; padding: 0 16px;
      border: 1px solid rgba(99,102,241,.45); border-radius: 14px;
      background: linear-gradient(135deg, #3B82F6 0%, #6366F1 100%);
      color: #fff; font: 500 13px/1 "Inter","Segoe UI","Microsoft YaHei",sans-serif;
      letter-spacing: .2px; cursor: pointer;
      box-shadow: 0 8px 24px rgba(0,0,0,.45), 0 0 0 1px rgba(255,255,255,.06) inset;
      transition: transform .14s cubic-bezier(.2,.8,.2,1), filter .14s ease;
    }
    #bm-listen-btn:hover { transform: translateY(-1px); filter: brightness(1.08); }
    #bm-listen-btn:active { transform: translateY(0) scale(.98); }
    #bm-listen-btn svg { width: 16px; height: 16px; fill: none; stroke: currentColor;
      stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
  \`;
  document.head.appendChild(css);

  const icon = '<svg viewBox="0 0 24 24"><path d="M4 14v4m4-9v9m4-14v14m4-8v8m4-4v4"/></svg>';
  const btn = document.createElement('button');
  btn.id = 'bm-listen-btn';
  btn.innerHTML = icon + '<span>收听此视频</span>';
  document.body.appendChild(btn);
  btn.addEventListener('click', () => {
    if (window.biliGuest) window.biliGuest.pick(bvid);
    const label = btn.querySelector('span');
    if (label) label.textContent = '已加入播放列表';
    btn.style.filter = 'brightness(.85)';
    setTimeout(() => {
      if (label) label.textContent = '收听此视频';
      btn.style.filter = '';
    }, 1500);
  });
})();
`;

function injectListenButton(wc) {
  wc.executeJavaScript(INJECT_JS, false).catch(() => {}); // 注入失败静默（非视频页等）
}

ipcMain.handle('open-mini-browser', () => {
  if (miniBrowserWin && !miniBrowserWin.isDestroyed()) {
    miniBrowserWin.focus();
    return;
  }
  miniBrowserWin = new BrowserWindow({
    width: 900,
    height: 640,
    title: 'B站浏览器 — LiMus',
    webPreferences: {
      preload: MINI_PRELOAD,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  miniBrowserWin.loadURL('https://www.bilibili.com');
  // 每次主框架导航后尝试注入（幂等）
  miniBrowserWin.webContents.on('did-navigate', (_e, url) => injectListenButton(miniBrowserWin.webContents));
  miniBrowserWin.on('closed', () => { miniBrowserWin = null; });
});

// 迷你浏览器「收听」→ 转发给主窗口渲染层
ipcMain.on('bili-listen-current', (_e, bvid) => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('bili-listen-current', bvid);
    if (miniBrowserWin && !miniBrowserWin.isDestroyed()) miniBrowserWin.hide(); // 收起浏览器，回到播放器
  }
});
