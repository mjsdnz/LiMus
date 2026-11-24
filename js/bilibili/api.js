/**
 * bilibili/api.js — B 站非官方 API 层（主进程专用，CommonJS）
 *
 * 职责：
 * - WBI 签名（nav 取 key → mixinKey → 参数签名，缓存 12h）
 * - 统一请求通道：electron net.fetch + Cookie（SESSDATA）+ Referer/UA
 * - 搜索 / 视频详情 / DASH 音频地址 / CC 字幕 → LRC / 收藏夹
 * - 音乐平台搜索（网易云公开实例，供标题正规化匹配）
 *
 * 被电子主进程 IPC 调用（见 electron-main.js 的 bili-request 分发）。
 * 设计约束：零第三方依赖（签名用 node:crypto）。
 */

'use strict';

// 用 Node 原生 fetch（Electron 33 主进程 = Node 20）：
// electron net.fetch 会剥离自定义 UA/Cookie 头，B 站对非浏览器 UA 直接 -101 要登录
const crypto = require('crypto');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const REFERER = 'https://www.bilibili.com/';
const NETEASE_BASE = 'https://msapi.awup.cn';   // 公开 NeteaseCloudMusicApi 实例（浮岛音乐同款）

// ── 配置（Cookie）───────────────────────────────────────────────
let _config = { sessdata: '', buvid3: '' };

/** 由 electron-main 注入并加载/保存配置（持久化文件由 electron-main 写） */
function initConfig(cfg) {
  if (cfg) _config = { ..._config, ...cfg };
  if (_config.buvid3) _buvid3 = _config.buvid3;
}
function getConfig() { return _config; }
function setConfig(patch) {
  _config = { ..._config, ...patch };
  if (patch && patch.buvid3) _buvid3 = patch.buvid3;
  return _config;
}

// ── Cookie 构造 ─────────────────────────────────────────────
// buvid3 是设备标识，搜索接口没有它容易被风控；登录后由浏览器会话里的真实值覆盖
function _makeBuvid3() {
  const hex = () => crypto.randomBytes(8).toString('hex');
  return hex() + '-' + hex().slice(0, 8) + '-bilibili';
}
let _buvid3 = _makeBuvid3();

function _cookieHeader() {
  const parts = [`buvid3=${_buvid3}`];
  if (_config.sessdata) parts.push(`SESSDATA=${_config.sessdata}`);
  return parts.join('; ');
}

function isLoggedIn() { return !!_config.sessdata; }

/** 当前登录账号信息（需登录；未登录返回 {loggedIn:false}） */
async function userInfo() {
  try {
    const j = await _get('https://api.bilibili.com/x/web-interface/nav', { ignoreCode: true });
    const d = j.data || {};
    if (!d.isLogin) return { loggedIn: false };
    return { loggedIn: true, mid: d.mid, uname: d.uname || '', face: d.face || '', vip: d.vipStatus === 1 };
  } catch (e) {
    return { loggedIn: false, error: e.message };
  }
}

// ── 基础请求 ────────────────────────────────────────────────
async function _get(url, { params, ignoreCode = false } = {}) {
  let target = url;
  if (params) {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) qs.set(k, String(v));
    target = url + '?' + qs.toString();
  }
  const res = await fetch(target, {
    headers: {
      'User-Agent': UA,
      'Referer': REFERER,
      'Cookie': _cookieHeader(),
      'Accept': 'application/json, text/plain, */*',
    },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${target}`);
  const json = await res.json();
  // B 站风控码：-412 请求被拦截；-352 风控验证；-101 账号未登录
  if (!ignoreCode && json.code !== undefined && json.code !== 0) {
    if (process.env.BILI_DEBUG) console.error('[bili-debug]', json.code, target);
    const err = new Error(`bili api code=${json.code} msg=${json.message || ''}`);
    err.code = json.code;
    throw err;
  }
  return json;
}

// ── WBI 签名 ────────────────────────────────────────────────
// 详见 bilibili-API-collect/docs/misc/sign/wbi.md
const MIXIN_TAB = [
  46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49,
  33, 9, 42, 19, 29, 28, 14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40,
  61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54, 21, 56, 59, 6, 63, 57, 62, 11,
  36, 20, 34, 44, 52,
];

let _mixinKey = null;
let _mixinKeyTs = 0;

async function _getMixinKey() {
  const now = Date.now();
  if (_mixinKey && now - _mixinKeyTs < 12 * 3600 * 1000) return _mixinKey;
  // 游客态 nav 返回 code=-101 但 data.wbi_img 照常下发，忽略 code
  const j = await _get('https://api.bilibili.com/x/web-interface/nav', { ignoreCode: true });
  const img = j.data?.wbi_img || {};
  const imgKey = (img.img_url || '').split('/').pop()?.split('.')[0] || '';
  const subKey = (img.sub_url || '').split('/').pop()?.split('.')[0] || '';
  if (!imgKey || !subKey) throw new Error('wbi key 获取失败');
  const raw = imgKey + subKey;
  _mixinKey = MIXIN_TAB.map(i => raw[i]).join('').slice(0, 32);
  _mixinKeyTs = now;
  return _mixinKey;
}

/** 对参数做 WBI 签名，返回带 w_rid/wts 的最终 query 对象 */
async function _wbiSign(params) {
  const mixinKey = await _getMixinKey();
  const all = { ...params, wts: Math.floor(Date.now() / 1000) };
  // 1. 按 key 排序 2. 过滤 !'()* 字符 3. 拼接后 md5
  const query = Object.keys(all)
    .sort()
    .map(k => {
      const v = String(all[k]).replace(/[!'()*]/g, '');
      return `${encodeURIComponent(k)}=${encodeURIComponent(v)}`;
    })
    .join('&');
  const wRid = crypto.createHash('md5').update(query + mixinKey).digest('hex');
  return { ...all, w_rid: wRid };
}

// ── 限速（搜索接口有滑动验证码风控，保持 ~1qps + 抖动）──────────
let _lastSearchTs = 0;
async function _throttle() {
  const wait = 900 + Math.random() * 600 - (Date.now() - _lastSearchTs);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  _lastSearchTs = Date.now();
}

// ── 业务接口 ────────────────────────────────────────────────

/** HTML 实体解码：B 站搜索/详情接口的标题里带 &quot; &#39; &amp; 等 */
function _decodeEntities(s) {
  return String(s || '')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 搜索视频。返回规整后的列表 */
async function search(keyword, page = 1) {
  await _throttle();
  const params = await _wbiSign({ search_type: 'video', keyword, page, page_size: 20 });
  const j = await _get('https://api.bilibili.com/x/web-interface/wbi/search/type', { params });
  const items = (j.data?.result || []).filter(r => r.bvid);
  return items.map(r => ({
    bvid: r.bvid,
    cid: r.cid || null,
    title: _decodeEntities(String(r.title || '').replace(/<[^>]+>/g, '')),   // 去 <em> 高亮 + 解实体
    upName: _decodeEntities(r.author || ''),
    durationSec: _parseDur(r.duration),                      // 搜索接口返回 "4:59" 字符串
    pic: _fixPic(r.pic),
    tid: r.tid || 0,
    play: r.play || 0,
  }));
}

/** 视频详情（含分 P） */
async function view(bvid) {
  const params = await _wbiSign({ bvid });
  const j = await _get('https://api.bilibili.com/x/web-interface/wbi/view', { params });
  const d = j.data || {};
  return {
    bvid: d.bvid,
    title: d.title,
    upName: d.owner?.name || '',
    pic: _fixPic(d.pic),
    durationSec: d.duration || 0,
    cid: d.cid || d.pages?.[0]?.cid,
    pages: (d.pages || []).map(p => ({ cid: p.cid, part: p.part, durationSec: p.duration || 0 })),
    tid: d.tid || 0,
  };
}

/**
 * 取纯音频播放地址（DASH）。
 * 音质 id：30251/30250 杜比 > 30280 FLAC > 30232 192k AAC > 30216 64k
 * quality: 'max'（默认，FLAC 优先，需登录才拿得到）| 'high'（AAC 192k）| 'compat'（兼容优先 AAC）
 */
async function playurl(bvid, cid, quality = 'max') {
  const params = await _wbiSign({ bvid, cid, fnval: 16, qn: 0, fourk: 1 });
  const j = await _get('https://api.bilibili.com/x/player/wbi/playurl', { params });
  const dash = j.data?.dash;
  if (!dash || !Array.isArray(dash.audio) || !dash.audio.length) {
    throw new Error('无 DASH 音频流（可能需要登录或视频格式不支持）');
  }
  // 不同档位的优先序列（都不命中时按 id 降序兜底）
  const PREF = quality === 'high' ? [30232, 30216]
    : quality === 'compat' ? [30216, 30232]
    : [30280, 30232, 30250, 30251, 30216];   // max：FLAC 优先（fMP4 FLAC Chromium 可解码）
  const byId = new Map(dash.audio.map(a => [a.id, a]));
  let best = null;
  for (const id of PREF) {
    if (byId.has(id)) { best = byId.get(id); break; }
  }
  if (!best) best = [...dash.audio].sort((a, b) => (b.id || 0) - (a.id || 0))[0];
  // CDN 主机选择：mcdn（P2P 边缘，端口怪异）浏览器直连经常失败，
  // 优先 upos-* 正规 CDN；baseUrl 不行试 backup_url 列表
  const candidates = [best.baseUrl || best.base_url, ...(best.backupUrl || best.backup_url || [])].filter(Boolean);
  const pick = candidates.find(u => /upos/.test(new URL(u).hostname))
    || candidates.find(u => !/mcdn/.test(new URL(u).hostname))
    || candidates[0];
  return { audioUrl: pick, qualityId: best.id, codecs: best.codecs || '', size: best.size || 0 };
}

/**
 * 取 CC 字幕并转 LRC。多语言时优先中文（ai-zh > zh* > 第一个）。
 * 无字幕 / 无 Cookie（字幕接口必须登录）返回 null（静默降级）。
 */
async function subtitle(bvid, cid) {
  try {
    const params = await _wbiSign({ bvid, cid });
    const j = await _get('https://api.bilibili.com/x/player/wbi/v2', { params });
    const subs = j.data?.subtitle?.subtitles || [];
    if (!subs.length) return null;
    const pick =
      subs.find(s => /ai-zh/i.test(s.lan || '')) ||
      subs.find(s => /^zh/i.test(s.lan || '')) ||
      subs[0];
    let url = pick.subtitle_url || '';
    if (!url) return null;
    if (url.startsWith('//')) url = 'https:' + url;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: REFERER } });
    const json = await res.json();
    const body = json.body || [];
    if (!body.length) return null;
    return body
      .map(b => `[${_lrcTime(b.from)}]${String(b.content || '').trim()}`)
      .join('\n');
  } catch (e) {
    return null;   // 字幕不是关键路径
  }
}

/** 收藏夹。metaId 不传 → 返回收藏夹列表；传 → 返回收藏内容 */
async function favList(metaId, page = 1) {
  if (!isLoggedIn()) throw new Error('需要 SESSDATA（设置里填写）');
  if (!metaId) {
    const j = await _get('https://api.bilibili.com/x/v3/fav/folder/created/list-all', {
      params: { up_mid: await _selfMid() },
    });
    return (j.data?.list || []).map(f => ({ id: f.id, title: f.title, count: f.media_count }));
  }
  const j = await _get('https://api.bilibili.com/x/v3/fav/resource/list', {
    params: { media_id: metaId, pn: page, ps: 20, keyword: '', order: 'mtime', type: 0, tid: 0, platform: 'web' },
  });
  return (j.data?.medias || [])
    .filter(m => m.bvid)
    .map(m => ({
      bvid: m.bvid,
      title: m.title,
      upName: m.upper?.name || '',
      durationSec: m.duration || 0,
      pic: _fixPic(m.cover),
      cid: null,   // 播放时再取 view
    }));
}

async function _selfMid() {
  if (_selfMid.v) return _selfMid.v;
  const j = await _get('https://api.bilibili.com/x/web-interface/nav');
  _selfMid.v = j.data?.mid;
  return _selfMid.v;
}

// ── 一级搜索：音乐平台（元数据权威源）────────────────────────
/**
 * 平台搜索合并层：同时查网易云 + QQ，按 (歌名, 主歌手) 归一化去重，
 * 返回统一结构供 UI 展示（一级列表）：
 *   { source:'netease'|'qq', id, name, artist, album, durationSec, cover }
 * 排序：关键词完全命中 > 包含 > 其它，同档内 QQ 官方曲库略优先。
 */
function _normKey(s) {
  return String(s || '').toLowerCase()
    .replace(/[（(].*?[)）]/g, '')
    .replace(/[\s\-–—_·・'".、,，]/g, '')
    .trim();
}

async function musicSearch(keyword) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const [net, qq] = await Promise.all([
    netSearch(kw).catch(() => []),
    qqSearch(kw).catch(() => []),
  ]);

  const kwNorm = _normKey(kw);
  // 版本/翻唱标记：这类条目不是原曲，一级列表里应排在原版后面
  const VARIANT_RE = /(深情版|女声|男声|童声|独唱|合唱|对唱|翻唱|cover|live|现场|伴奏|纯音乐|钢琴版|吉他版|古筝|二胡|dj|remix|remake|抖音|热播|片段|铃声|升调|降调|加速|慢速|0\.8x|1\.2x|中文版|英文版|粤语版|纯享|完整版)/i;

  const scoreOf = (name, artist) => {
    const n = _normKey(name), a = _normKey(artist);
    let s = 0;
    if (n === kwNorm) s += 100;
    else if (n.includes(kwNorm)) s += 60;
    else if (kwNorm.includes(n)) s += 40;
    // 关键词里带歌手名时，命中该歌手是强信号（说明是原唱条目）
    if (a && kwNorm.includes(a)) s += 60;
    // 歌名里塞进歌手名的（如「晴天周杰伦(从前从前…)」是二次上传的命名），降权
    if (n.length > a.length && a && n.includes(a)) s -= 25;
    if (VARIANT_RE.test(name) || VARIANT_RE.test(artist)) s -= 30;
    // 名字越短越可能是原版（变体通常带后缀），同分时优先
    s -= Math.min(9, Math.max(0, name.length - kwNorm.length));
    return s;
  };

  const seen = new Set();
  const merged = [];
  const push = (item) => {
    const key = _normKey(item.name) + '|' + _normKey(String(item.artist).split('/')[0]);
    if (seen.has(key)) return;
    seen.add(key);
    merged.push({ ...item, _score: scoreOf(item.name, item.artist) });
  };

  for (const s of qq) push({ source: 'qq', id: s.id, name: s.name, artist: s.artist, album: s.album || '', durationSec: s.durationSec, cover: s.cover || '' });
  for (const s of net) push({ source: 'netease', id: s.id, name: s.name, artist: s.artist, album: s.album || '', durationSec: s.durationSec, cover: s.cover || '' });

  merged.sort((a, b) => (b._score - a._score) || (a.source === 'qq' ? -1 : 1));
  return merged.slice(0, 30);
}

// ── 二级搜索：按平台歌曲信息找 B 站音源 ─────────────────────
/**
 * 用「歌名 + 歌手」在 B 站搜视频，并按音乐相关性重排。
 * 与一级结果组合后，歌名/歌手/封面/歌词都以平台为准，B 站只提供音频。
 */
async function sourceSearch({ name, artist, limit = 12 }) {
  const kw = [name, artist].filter(Boolean).join(' ').trim();
  if (!kw) return [];
  const [exact, loose] = await Promise.all([
    search(`${name} ${artist}`.trim()).catch(() => []),
    search(name).catch(() => []),
  ]);
  // 合并去重（保持精确查询在前），交给渲染层用 relevance 排序
  const seen = new Set();
  const out = [];
  for (const v of [...exact, ...loose]) {
    if (seen.has(v.bvid)) continue;
    seen.add(v.bvid);
    out.push(v);
    if (out.length >= limit) break;
  }
  return out;
}
/** 网易云搜索（公开实例）。失败返回 []（matcher 对空结果降级） */
async function netSearch(keyword) {
  // 用 cloudsearch 而不是 search：/search 接口已经不返回专辑封面（album.picUrl 缺失），
  // /cloudsearch 返回 al.picUrl，字段更全，省掉逐条补详情的请求。
  const pick = (j) => (j?.result?.songs || []).map(s => ({
    id: s.id,
    name: s.name || '',
    artist: (s.artists || s.ar || []).map(a => a.name).join('/'),
    durationSec: Math.round((s.duration ?? s.dt ?? 0) / 1000),
    cover: s.al?.picUrl || s.album?.picUrl || '',
    album: s.al?.name || s.album?.name || '',
  }));
  try {
    let res = await fetch(`${NETEASE_BASE}/cloudsearch?keywords=${encodeURIComponent(keyword)}&type=1&limit=30`, {
      headers: { 'User-Agent': UA },
    });
    if (res.ok) {
      const list = pick(await res.json());
      if (list.length) return list;
    }
    // 兜底：cloudsearch 不可用时回退老接口（此时封面可能为空，播放时会按 id 补）
    res = await fetch(`${NETEASE_BASE}/search?keywords=${encodeURIComponent(keyword)}&type=1`, {
      headers: { 'User-Agent': UA },
    });
    if (!res.ok) return [];
    return pick(await res.json());
  } catch (e) {
    return [];
  }
}

/** 网易云单曲详情：搜索接口缺字段时按 id 补封面 */
async function netSongDetail(id) {
  try {
    const res = await fetch(`${NETEASE_BASE}/song/detail?ids=${id}`, { headers: { 'User-Agent': UA } });
    if (!res.ok) return null;
    const j = await res.json();
    const s = (j?.songs || [])[0];
    if (!s) return null;
    return {
      cover: s.al?.picUrl || s.album?.picUrl || '',
      album: s.al?.name || s.album?.name || '',
    };
  } catch {
    return null;
  }
}

/** 网易云歌词（匹配成功后按 songId 取 LRC）。失败返回 null */
async function netLyric(id) {
  try {
    const res = await fetch(`${NETEASE_BASE}/lyric?id=${id}`, { headers: { 'User-Agent': UA } });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.lrc?.lyric || null;
  } catch (e) {
    return null;
  }
}

// ── QQ 音乐（第二数据源：网易云版权缺口大，如整个周杰伦曲库）──
/**
 * QQ 音乐搜索。返回 [{ id(songmid), name, artist, durationSec, cover, source:'qq' }]
 * 端点与 Referer 要点沿用浮岛音乐 qq-source.js 的实测结论。
 */
async function qqSearch(keyword) {
  try {
    const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keyword)}&format=json&p=1&n=8`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com' } });
    if (!res.ok) return [];
    const data = await res.json();
    const songs = data?.data?.song?.list || [];
    return songs.map(s => ({
      id: s.songmid,
      name: s.songname || '',
      artist: (s.singer || []).map(x => x.name).join('/'),
      durationSec: s.interval || 0,
      cover: s.albummid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${s.albummid}.jpg` : '',
      album: s.albumname || '',
      source: 'qq',
    }));
  } catch (e) {
    return [];
  }
}

/** QQ 音乐歌词（nobase64=1 直接返回明文 LRC）。失败返回 null */
async function qqLyric(songmid) {
  try {
    const url = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
      + `?songmid=${encodeURIComponent(songmid)}&format=json&nobase64=1&g_tk=5381`;
    const res = await fetch(url, { headers: { 'User-Agent': UA, Referer: 'https://y.qq.com' } });
    if (!res.ok) return null;
    const j = await res.json();
    return j?.lyric || null;
  } catch (e) {
    return null;
  }
}

// ── 工具 ────────────────────────────────────────────────────
function _parseDur(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return 0;
  const parts = v.split(':').map(n => parseInt(n, 10) || 0);
  return parts.reduce((acc, n) => acc * 60 + n, 0);
}

function _fixPic(u) {
  if (!u) return '';
  // 接口可能给 //、http:// 或 https://：统一成 https（CSP 只放行 https）
  if (u.startsWith('//')) return 'https:' + u;
  return u.replace(/^http:\/\//i, 'https://');
}

function _lrcTime(sec) {
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${String(m).padStart(2, '0')}:${s.toFixed(2).padStart(5, '0')}`;
}

// ── IPC 分发表（electron-main 按 name 调用）──────────────────
const handlers = {
  biliSearch: ({ keyword, page }) => search(keyword, page),
  biliView: ({ bvid }) => view(bvid),
  biliPlayurl: ({ bvid, cid, quality }) => playurl(bvid, cid, quality),
  biliSubtitle: ({ bvid, cid }) => subtitle(bvid, cid),
  biliFavList: ({ metaId, page }) => favList(metaId, page),
  biliStatus: () => ({ loggedIn: isLoggedIn() }),
  biliUserInfo: () => userInfo(),
  netSearch: ({ keyword }) => netSearch(keyword),
  musicSearch: ({ keyword }) => musicSearch(keyword),
  sourceSearch: ({ name, artist, limit }) => sourceSearch({ name, artist, limit }),
  netLyric: ({ id }) => netLyric(id),
  netSongDetail: ({ id }) => netSongDetail(id),
  qqSearch: ({ keyword }) => qqSearch(keyword),
  qqLyric: ({ songmid }) => qqLyric(songmid),
};

module.exports = { initConfig, getConfig, setConfig, handlers, isLoggedIn };
