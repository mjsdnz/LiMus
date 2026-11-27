/**
 * platform/accounts.js — 网易云 / QQ 音乐的账号与歌单接口（主进程专用，CommonJS）
 *
 * 只做三件只读的事：账号信息、歌单列表、歌单曲目。
 * 登录在 electron-main.js 的登录窗口里完成，这里只负责带 Cookie 发请求。
 *
 * - 网易云：官方旧版 /api/ 接口，只需要 MUSIC_U Cookie，不需要 weapi 加密。
 *   不走公开镜像（msapi.awup.cn）——那要把用户的登录凭据发给第三方服务器。
 * - QQ 音乐：u.y.qq.com/cgi-bin/musicu.fcg 明文接口（模块 / 方法名来自 QQ 音乐网页自身的代码，
 *   见 DESIGN.md §6）。未登录时各接口返回自己的业务码，登录后 code 为 0。
 *
 * 返回的平台歌曲统一成一种形状（渲染层据此建 Song，B 站音源播放时再找）：
 *   { platform, id, title, artistText, durationSec, albumText, coverNet }
 *   platform: 'netease' | 'qq'；id：网易云歌曲 id / QQ 歌曲 songmid
 */
'use strict';

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';

let _cfg = { neteaseCookie: '', qqCookie: '', qqUin: '' };

/** 由 electron-main 注入配置（持久化由 electron-main 负责） */
function initConfig(cfg) { if (cfg) _cfg = { ..._cfg, ...cfg }; }
function setConfig(patch) { _cfg = { ..._cfg, ...(patch || {}) }; return _cfg; }

const pic = (u) => {
  if (!u || typeof u !== 'string') return '';
  if (u.startsWith('//')) return 'https:' + u;
  return u.replace(/^http:\/\//i, 'https://');
};

// ---------------------------------------------------------------------------
// 网易云
// ---------------------------------------------------------------------------
const NET = 'https://music.163.com';

async function netCall(path, form) {
  const headers = {
    'User-Agent': UA,
    Referer: NET + '/',
    Origin: NET,
    Cookie: _cfg.neteaseCookie || 'os=pc; appver=2.9.7',
    Accept: '*/*',
  };
  let body;
  if (form) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
    body = new URLSearchParams(form).toString();
  }
  const res = await fetch(NET + path, { method: form ? 'POST' : 'GET', headers, body, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`网易云 HTTP ${res.status}`);
  return res.json();
}

const hasNet = () => /(^|;\s*)MUSIC_U=\S+/.test(_cfg.neteaseCookie || '');

/** 网易云账号信息。未登录 {loggedIn:false}；Cookie 过期 {loggedIn:false, expired:true} */
async function netAccount() {
  if (!hasNet()) return { loggedIn: false };
  try {
    const j = await netCall('/api/nuser/account/get');
    const a = j?.account || null;
    const p = j?.profile || null;
    if (!a || !a.id) return { loggedIn: false, expired: true };
    return { loggedIn: true, uid: String(a.id), nickname: p?.nickname || '', avatar: pic(p?.avatarUrl) };
  } catch (e) {
    return { loggedIn: false, error: e.message };
  }
}

/** 网易云歌单列表：自己创建的和收藏的都在里面（第一项通常是「我喜欢的音乐」） */
async function netPlaylists({ uid } = {}) {
  let owner = uid;
  if (!owner) {
    const acc = await netAccount();
    if (!acc.loggedIn) throw new Error(acc.expired ? '网易云登录已过期，请重新登录' : (acc.error || '未登录网易云'));
    owner = acc.uid;
  }
  const j = await netCall('/api/user/playlist', { uid: owner, limit: 1000, offset: 0 });
  const list = Array.isArray(j?.playlist) ? j.playlist : [];
  return list.map((p) => ({
    platform: 'netease',
    id: String(p.id),
    name: p.name || '未命名歌单',
    cover: pic(p.coverImgUrl),
    count: p.trackCount || 0,
    creator: p.creator?.nickname || '',
    isOwn: String(p.creator?.userId ?? p.userId) === String(owner),
  }));
}

/** 网易云歌单曲目：先取完整 trackIds，再分批取歌曲详情 */
async function netPlaylistSongs({ id }) {
  const d = await netCall('/api/v6/playlist/detail', { id, n: 100000, s: 0 });
  const pl = d?.playlist || {};
  const ids = (Array.isArray(pl.trackIds) ? pl.trackIds : []).map((t) => (typeof t === 'object' ? t.id : t)).filter(Boolean);
  const songs = [];
  for (let i = 0; i < ids.length; i += 100) {
    const batch = ids.slice(i, i + 100);
    const j = await netCall('/api/v3/song/detail', { c: JSON.stringify(batch.map((x) => ({ id: x }))) });
    for (const s of j?.songs || []) {
      songs.push({
        platform: 'netease',
        id: String(s.id),
        title: s.name || '',
        artistText: (s.ar || s.artists || []).map((a) => a.name).join('/'),
        durationSec: Math.round((s.dt ?? s.duration ?? 0) / 1000),
        albumText: s.al?.name || s.album?.name || '',
        coverNet: pic(s.al?.picUrl || s.album?.picUrl),
      });
    }
  }
  return { name: pl.name || '', count: songs.length, songs };
}

// ---------------------------------------------------------------------------
// QQ 音乐
// ---------------------------------------------------------------------------
const QQ_KEY_RE = /(?:^|;\s*)(qqmusic_key|qm_keyst|wxrefreshkey|psrf_musickey|p_skey|skey)=([^;]*)/;

const hasQq = () => QQ_KEY_RE.test(_cfg.qqCookie || '');
const qqUin = () => String(_cfg.qqUin || '').replace(/\D/g, '');

/** g_tk：对 session key 做 hash33（登录 Cookie 里的 key 哪个有用哪个；都没有时是 5381） */
function qqGtk() {
  const m = QQ_KEY_RE.exec(_cfg.qqCookie || '');
  if (!m) return 5381;
  let h = 5381;
  const s = decodeURIComponent(m[2]);
  for (const ch of s) h += (h << 5) + ch.codePointAt(0);
  return 2147483647 & h;
}

/** 一次请求可以带多个模块；返回整个 JSON（各模块的结果在 req_N 下） */
async function qqCall(reqs) {
  const g = qqGtk();
  const data = { comm: { uin: Number(qqUin()) || 0, format: 'json', ct: 24, cv: 0, inCharset: 'utf-8', outCharset: 'utf-8', g_tk: g }, ...reqs };
  const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(data)) + '&g_tk=' + g;
  const res = await fetch(url, {
    headers: { 'User-Agent': UA, Referer: 'https://y.qq.com/', Cookie: _cfg.qqCookie || '', Accept: '*/*' },
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new Error(`QQ 音乐 HTTP ${res.status}`);
  return res.json();
}

const qqCode = (j, k) => (j?.[k]?.code ?? (j?.code === 0 ? 0 : j?.code));

/** QQ 音乐账号信息 */
async function qqAccount() {
  if (!hasQq()) return { loggedIn: false };
  try {
    const j = await qqCall({ req_0: { module: 'music.UserInfo.userInfoServer', method: 'GetLoginUserInfo', param: {} } });
    const code = qqCode(j, 'req_0');
    if (code !== 0) return { loggedIn: false, expired: true, code };
    const d = j.req_0?.data || {};
    // 返回结构随版本变过：实测是 { info: { nick, logo } }；也兼容用户信息包在 creator / userinfo 里或直接在 data 下
    const u = d.info || d.creator || d.userinfo || d;
    const uin = String(d.uin || u.uin || qqUin() || '').replace(/\D/g, '');
    const info = {
      loggedIn: true,
      uin,
      nickname: u.nick || u.nickname || u.name || u.nick_name || '',
      avatar: pic(u.logo || u.headpic || u.avatar || u.head_pic_url || u.headpicurl || ''),
    };
    // 登录有效但昵称 / 头像没读出来：字段名可能又变了，把字段名打到主进程控制台（不打值，那是用户的个人资料）
    if (!info.nickname) console.warn('[platform] QQ 账号已登录但没读到昵称，返回的字段名：', Object.keys(d).join(','), '/', u && typeof u === 'object' ? Object.keys(u).join(',') : typeof u);
    return info;
  } catch (e) {
    return { loggedIn: false, error: e.message };
  }
}

/** QQ 音乐歌单列表：我创建的歌单（含「我喜欢」）。QQ 音乐网页已不再提供「收藏的歌单」，所以读不到 */
async function qqPlaylists() {
  if (!qqUin()) {
    const acc = await qqAccount();
    if (!acc.loggedIn) throw new Error(acc.expired ? 'QQ 音乐登录已过期，请重新登录' : (acc.error || '未登录 QQ 音乐'));
    _cfg.qqUin = acc.uin;   // 登录时没从 Cookie 里拿到 uin 的话，这里补上
    if (!qqUin()) throw new Error('拿不到 QQ 音乐账号的 uin');
  }
  const uin = qqUin();
  // 网页自己只传 { uin(字符串), bWithoutStatus }；hostUin 等是多余的保险参数，接口会忽略
  const j = await qqCall({
    req_0: { module: 'music.musicasset.PlaylistBaseRead', method: 'GetPlaylistByUin', param: { uin, hostUin: Number(uin), bWithoutStatus: false } },
  });
  const code = qqCode(j, 'req_0');
  if (code !== 0) throw new Error(`QQ 音乐歌单列表 code=${code}${code === 80030 ? '（需要登录或 Cookie 已过期）' : ''}`);
  const raw = Array.isArray(j.req_0?.data?.v_playlist) ? j.req_0.data.v_playlist : [];
  const out = [];
  for (const p of raw) {
    const id = p.tid ?? p.dissid ?? p.dirId ?? p.dir_id ?? p.id;
    if (id == null || String(id) === '0') continue;
    out.push({
      platform: 'qq',
      id: String(id),
      name: p.dissname || p.title || p.name || p.dirName || '未命名歌单',
      cover: pic(p.picurl || p.logo || p.picUrl || p.imgurl || p.cover || ''),
      count: p.songnum ?? p.song_cnt ?? p.total_song_num ?? p.songNum ?? 0,
      creator: p.creator?.name || p.nickname || p.creator_name || '',
      isOwn: true,
    });
  }
  if (raw.length && !out.length) {
    // 字段名对不上时把第一条打到主进程控制台，方便对着真实返回调整
    console.warn('[platform] QQ 歌单字段无法识别，第一条：', JSON.stringify(raw[0]).slice(0, 600));
  }
  return out;
}

/** QQ 音乐歌单曲目 */
async function qqPlaylistSongs({ id }) {
  const songs = [];
  let name = '';
  let total = 0;
  // 接口对单次 song_num 有上限，按 300 一页往后翻，直到凑够 songnum 或没有更多
  for (let begin = 0; begin < 100000; begin += 300) {
    // srfDissInfo 对 disstid 的类型挑版本：数值型 id 用数字
    const j = await qqCall({
      req_0: { module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo', param: { disstid: Number(id) || id, song_begin: begin, song_num: 300, userinfo: 1, tag: 1 } },
    });
    const code = qqCode(j, 'req_0');
    if (code !== 0) throw new Error(`QQ 音乐歌单曲目 code=${code}`);
    const data = j.req_0?.data || {};
    const dir = data.dirinfo || {};
    if (!name) { name = dir.title || ''; total = Number(dir.songnum || dir.song_cnt || 0); }
    const list = Array.isArray(data.songlist) ? data.songlist : [];
    if (!list.length && !songs.length) {
      console.warn('[platform] QQ 歌单曲目字段无法识别，返回键：', Object.keys(data).join(','));
    }
    for (const s of list) {
      const mid = s.mid || s.songmid || s.songMid;
      if (!mid) continue;
      const albumMid = s.album?.mid ?? s.albummid ?? s.albumMid;
      songs.push({
        platform: 'qq',
        id: String(mid),
        title: s.name || s.title || s.songname || '',
        artistText: (s.singer || []).map((x) => x.name).join('/'),
        durationSec: s.interval || 0,
        albumText: s.album?.name || s.album?.title || s.albumname || '',
        coverNet: albumMid ? `https://y.gtimg.cn/music/photo_new/T002R500x500M000${albumMid}.jpg` : pic(s.album?.picurl || s.picurl || ''),
      });
    }
    if (list.length < 300 || (total && songs.length >= total)) break;
  }
  return { name, count: songs.length, songs };
}

module.exports = {
  initConfig,
  setConfig,
  handlers: { netAccount, netPlaylists, netPlaylistSongs, qqAccount, qqPlaylists, qqPlaylistSongs },
};
