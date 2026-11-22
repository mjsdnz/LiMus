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
// ---------------------------------------------------------------------------
const configPath = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULT_CONFIG = { sessdata: '', buvid3: '', coverSource: 'auto', audioQuality: 'max', lyricSource: 'auto' };

function loadConfig() {
  try {
    return { ...DEFAULT_CONFIG, ...JSON.parse(fs.readFileSync(configPath(), 'utf-8')) };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}
function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(cfg, null, 2), 'utf-8');
  } catch (e) {
    console.error('[main] 保存配置失败:', e);
  }
}
let config = null; // 在 ready 后初始化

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
    backgroundColor: '#0d0d10',
    webPreferences: {
      preload: path.join(__dirname, 'electron-preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  mainWindow.loadFile('index.html');
}

app.whenReady().then(() => {
  config = loadConfig();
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

  createWindow();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });

// ---------------------------------------------------------------------------
// IPC：配置
// ---------------------------------------------------------------------------
ipcMain.handle('get-config', () => config);

ipcMain.handle('set-config', (_e, patch) => {
  config = { ...config, ...patch };
  saveConfig(config);
  // 同步给 api 层（Cookie/音质变化）
  try { bili && bili.setConfig && bili.setConfig(patch); } catch (e) { console.warn('[main] api.setConfig 失败:', e.message); }
  return config;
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
