/**
 * LiMus — Electron 主进程
 * 职责：窗口与窗口控制、配置 / 收藏 / 队列持久化、B 站 API 代理、登录窗口。
 */
const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('path');
const fs = require('fs');
const { randomUUID } = require('node:crypto');

let mainWindow = null;

// ---------------------------------------------------------------------------
// 配置持久化：userData/config.json
//   敏感字段（SESSDATA / buvid3）用 Windows DPAPI 加密后存盘：
//   Electron safeStorage → DPAPI（绑定当前 Windows 用户，拷走文件也解不开）
//   落盘格式： "sessdata": "enc:<base64>"
// ---------------------------------------------------------------------------
const { safeStorage } = require('electron');

const configPath = () => path.join(app.getPath('userData'), 'config.json');
const DEFAULT_CONFIG = {
  sessdata: '', buvid3: '', coverSource: 'auto', audioQuality: 'max', lyricSource: 'auto',
  // 网易云 / QQ 音乐的登录 Cookie（音乐平台账号，用于读歌单）
  neteaseCookie: '', qqCookie: '', qqUin: '',
};
const ENC_PREFIX = 'enc:';
/** 落盘时要加密的字段：登录凭据，以及账号的数字 id（不是凭据，但属于个人信息） */
const SECRET_KEYS = ['sessdata', 'buvid3', 'neteaseCookie', 'qqCookie', 'qqUin'];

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
  const hadPlain = SECRET_KEYS.some((k) => raw[k] && !String(raw[k]).startsWith(ENC_PREFIX));
  const cfg = { ...raw };
  for (const k of SECRET_KEYS) cfg[k] = decSecret(raw[k]);
  if (hadPlain) { setTimeout(() => saveConfig(cfg), 0); }
  return cfg;
}

/** 落盘时加密敏感字段（内存里始终是明文，供 API 层使用） */
function saveConfig(cfg) {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    const onDisk = { ...cfg };
    for (const k of SECRET_KEYS) onDisk[k] = encSecret(cfg[k]);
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

// 队列：先刷盘写入同目录的临时文件，再替换正式文件。写入中断时仍可读上一次保存。
const queuePath = () => path.join(app.getPath('userData'), 'queue.json');

ipcMain.handle('queue-load', () => {
  let text;
  try {
    text = fs.readFileSync(queuePath(), 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;   // 文件在但读不了（占用、权限）：按瞬时错误抛出，不当作损坏
  }
  try {
    const snapshot = JSON.parse(text);
    const isRecord = (value) => value && typeof value === 'object' && !Array.isArray(value);
    if (!Array.isArray(snapshot?.queue) || !snapshot.queue.every((song) =>
      isRecord(song) && (song.sources == null || (Array.isArray(song.sources) && song.sources.every(isRecord))))) {
      throw new Error('队列文件格式无效');
    }
    return snapshot;
  } catch (error) {
    // 文件读得到但内容坏了：不能让它在整个会话里卡死保存。
    // 备份失败时让加载报错，避免随后的保存覆盖原件。
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = queuePath() + '.corrupt-' + timestamp + '-' + randomUUID();
    fs.renameSync(queuePath(), backup);
    console.warn('[queue] 队列文件损坏，已留底为', backup, '—', error.message);
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('queue-recovered', { backup: path.basename(backup) });
    }
    return { queue: [], index: -1 };
  }
});

ipcMain.handle('queue-save', (_event, snapshot) => {
  if (!Array.isArray(snapshot?.queue) || !Number.isInteger(snapshot.index)) {
    throw new Error('队列数据格式无效');
  }
  const file = queuePath();
  const temp = `${file}.${randomUUID()}.tmp`;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  try {
    fs.writeFileSync(temp, JSON.stringify(snapshot), { encoding: 'utf8', flush: true });
    fs.renameSync(temp, file);
  } catch (error) {
    try { fs.rmSync(temp, { force: true }); } catch { /* 保留原始错误 */ }
    throw error;
  }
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

// 音乐平台账号（网易云 / QQ 音乐）：账号信息、歌单列表、歌单曲目
let platform = null;
try {
  platform = require('./js/platform/accounts.js');
} catch (e) {
  console.warn('[main] platform/accounts.js 未就绪:', e.message);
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
  try { platform && platform.initConfig && platform.initConfig(config); } catch (e) { console.warn('[main] platform.initConfig 失败:', e.message); }

  // 启动时自动识别：会话里已有 B 站 Cookie（上次登录过）而配置里没有 → 直接采用
  if (!config.sessdata) {
    readBiliCookies().then((c) => { if (c.sessdata) adoptCookies(true).catch(() => {}); }).catch(() => {});
  }
  // 网易云 / QQ 音乐：登录窗口共用会话，Cookie 留在会话里；每次启动用会话里的现值刷新配置
  //（QQ 音乐的登录 key 有效期短，网页在窗口里刷新过的话，这里能拿到新的）
  for (const p of Object.keys(PROVIDERS)) adoptProvider(p).catch(() => {});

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
  const { sessdata, buvid3, neteaseCookie, qqCookie, qqUin, ...rest } = config || {};
  void buvid3; void qqUin;
  return { ...rest, hasSession: !!sessdata, hasNetease: !!neteaseCookie, hasQq: !!qqCookie };
}

ipcMain.handle('get-config', () => publicConfig());

/** 渲染层允许改的配置项。登录凭据只走各自的登录 / 退出流程，不能从设置表单整体覆盖 */
const SETTABLE_KEYS = ['coverSource', 'audioQuality', 'lyricSource', 'sessdata'];

ipcMain.handle('set-config', (_e, patch) => {
  const safe = {};
  for (const k of SETTABLE_KEYS) if (patch && patch[k] !== undefined) safe[k] = patch[k];
  config = { ...config, ...safe };
  saveConfig(config);
  // 同步给 api 层（Cookie/音质变化）
  try { bili && bili.setConfig && bili.setConfig(safe); } catch (e) { console.warn('[main] api.setConfig 失败:', e.message); }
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
// 说明：登录页用 defaultSession，用户登录成功后 Cookie 就在 session 里；
//       我们轮询 cookies.get 抓取即可，无需用户手动复制 SESSDATA。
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
    // 不挂 preload：登录页是第三方页面，不该拿到我们的 IPC 桥。登录态靠轮询会话 Cookie 识别
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  try { loginWin.webContents.setUserAgent(LOGIN_UA); } catch { /* 忽略 */ }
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
// 音乐平台登录（网易云 / QQ 音乐）：与 B 站同一套做法
//   独立登录窗口加载官方页面 → 用户在网页里扫码 / 登录 → 轮询会话 Cookie → 出现登录 Cookie 即成功
//   Cookie 加密存进配置，同时留在会话里；每次启动用会话里的现值刷新配置
//   （QQ 音乐的登录 key 有效期只有几天，网页在窗口里刷新过的话，下次启动能拿到新的）
// ---------------------------------------------------------------------------
const LOGIN_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const QQ_KEY_RE = /(?:^|;\s*)(qqmusic_key|qm_keyst|wxrefreshkey|psrf_musickey)=\S+/;

/** 访问某个 URL 时会话里实际会带上的 Cookie（ name=value; … ） */
async function cookieString(url) {
  try {
    const list = await session.defaultSession.cookies.get({ url });
    return list.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch { return ''; }
}

async function removeCookies(url) {
  try {
    const list = await session.defaultSession.cookies.get({ url });
    for (const c of list) await session.defaultSession.cookies.remove(url, c.name).catch(() => {});
  } catch { /* 忽略 */ }
}

/** QQ 音乐账号的数字 uin：微信登录是 wxuin，QQ 登录是 uin（可能带 o 前缀） */
async function qqUinFromSession() {
  try {
    const list = await session.defaultSession.cookies.get({ url: 'https://y.qq.com/' });
    for (const n of ['wxuin', 'qqmusic_uin', 'uin']) {
      const d = ((list.find((c) => c.name === n) || {}).value || '').replace(/\D/g, '');
      if (d) return d;
    }
  } catch { /* 忽略 */ }
  return '';
}

const PROVIDERS = {
  netease: {
    label: '网易云音乐', url: 'https://music.163.com/#/login', site: 'https://music.163.com/', width: 1000, height: 720,
    async read() { return { cookie: await cookieString(this.site) }; },
    ok: (c) => /(?:^|;\s*)MUSIC_U=\S+/.test(c.cookie),
  },
  qq: {
    label: 'QQ 音乐', url: 'https://y.qq.com/n/ryqq/profile', site: 'https://y.qq.com/', width: 1100, height: 760,
    // 个人页没登录时会提示登录；点进去是 QQ / 微信扫码
    async read() { return { cookie: await cookieString(this.site), uin: await qqUinFromSession() }; },
    ok: (c) => QQ_KEY_RE.test(c.cookie),
  },
};

const providerWins = {};   // provider -> { win, timer }

function closeProviderLogin(p) {
  const s = providerWins[p];
  if (!s) return;
  if (s.timer) clearInterval(s.timer);
  if (s.win && !s.win.isDestroyed()) s.win.close();
  delete providerWins[p];
}

/**
 * 把会话里的登录 Cookie 写入配置并确认账号。
 * @returns 已登录返回账号信息；没有 Cookie、或 Cookie 已被接口判定失效，返回 null
 */
async function adoptProvider(p, { silent = true } = {}) {
  const def = PROVIDERS[p];
  if (!def || !platform) return null;
  const c = await def.read();
  if (!def.ok(c)) return null;
  const patch = p === 'qq'
    ? { qqCookie: c.cookie, qqUin: c.uin || config.qqUin || '' }
    : { neteaseCookie: c.cookie };
  const changed = Object.entries(patch).some(([k, v]) => v && v !== config[k]);
  if (changed) {
    config = { ...config, ...patch };
    saveConfig(config);
    try { platform.setConfig(patch); } catch (e) { void e; }
  }
  let info = { loggedIn: true };
  try { info = (await platform.handlers[p + 'Account']()) || info; } catch (e) { void e; }
  if (info && info.loggedIn === false) return null;     // Cookie 在，但接口说已经失效
  if (!silent && mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(p + '-login-state', { provider: p, ...info, silent: false });
  }
  return info;
}

function openProviderLogin(p) {
  const def = PROVIDERS[p];
  if (!def) return false;
  const cur = providerWins[p];
  if (cur && cur.win && !cur.win.isDestroyed()) { cur.win.focus(); return true; }

  const win = new BrowserWindow({
    width: def.width, height: def.height,
    title: `登录${def.label} — LiMus`,
    autoHideMenuBar: true,
    // 不挂 preload：登录页是第三方页面，不该拿到我们的 IPC 桥
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  providerWins[p] = { win };
  try { win.webContents.setUserAgent(LOGIN_UA); } catch { /* 忽略 */ }
  // 登录流程里的弹窗（二维码、第三方授权）在同一个窗口里打开，不另开无人管理的窗口
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) win.loadURL(url).catch(() => {});
    return { action: 'deny' };
  });
  win.loadURL(def.url).catch((e) => console.warn(`[login:${p}] 加载失败:`, e.message));
  win.on('closed', () => {
    const s = providerWins[p];
    if (s && s.timer) clearInterval(s.timer);
    delete providerWins[p];
  });

  // 每 1.5s 检查一次：会话里出现登录 Cookie 且接口确认有效 → 登录成功
  providerWins[p].timer = setInterval(async () => {
    if (!win || win.isDestroyed()) { closeProviderLogin(p); return; }
    const info = await adoptProvider(p, { silent: false });
    if (info) closeProviderLogin(p);
  }, 1500);
  return true;
}

async function logoutProvider(p) {
  const def = PROVIDERS[p];
  if (!def) return false;
  closeProviderLogin(p);
  const patch = p === 'qq' ? { qqCookie: '', qqUin: '' } : { neteaseCookie: '' };
  config = { ...config, ...patch };
  saveConfig(config);
  try { platform && platform.setConfig(patch); } catch (e) { void e; }
  await removeCookies(def.site);     // 清掉会话里的 Cookie，避免下次启动又被自动登录
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(p + '-login-state', { provider: p, loggedIn: false });
  return true;
}

ipcMain.handle('platform-login-open', (_e, p) => openProviderLogin(String(p)));
ipcMain.handle('platform-logout', (_e, p) => logoutProvider(String(p)));

/** 账号状态：有登录 Cookie 且接口确认有效才算登录 */
ipcMain.handle('platform-login-status', async (_e, p) => {
  const def = PROVIDERS[p];
  if (!platform || !def) return { loggedIn: false };
  try {
    if (!def.ok(await def.read())) return { loggedIn: false };
    const info = await platform.handlers[p + 'Account']();
    return info && info.loggedIn ? info : { loggedIn: false, expired: true };
  } catch (e) {
    return { loggedIn: true };
  }
});

// 音乐平台请求代理。统一返回 {ok:true, data} | {ok:false, error}
ipcMain.handle('platform-request', async (_e, { name, params }) => {
  if (!platform || !platform.handlers || !platform.handlers[name]) {
    return { ok: false, error: 'platform/accounts.js 未就绪' };
  }
  try {
    const data = await platform.handlers[name](params || {});
    return { ok: true, data };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : String(e) };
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
