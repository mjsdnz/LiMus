/**
 * LiMus — 渲染层主逻辑
 * 视图切换 / 搜索 / 播放队列 / 歌词 / 封面 / 匹配 / 可视化 / 迷你浏览器联动。
 */
import { parseTitle } from './bilibili/title-parser.js';
import { matchMusic } from './bilibili/matcher.js';
import { rankMusicResults } from './bilibili/relevance.js';
import { TextBox } from './ui/text-box.js';
import { List } from './ui/list.js';
import { Song, SongQueue } from './model/song.js';
import { BiliSource } from './bili-source.js';
import { Visualizer, DEFAULT_PARAMS } from './visualizer.js';
import { LyricsEngine } from './lyrics-engine.js';

const $ = (id) => document.getElementById(id);
const api = window.biliAPI;

// ---------------------------------------------------------------------------
// 全局状态
// ---------------------------------------------------------------------------
let config = { hasSession: false, coverSource: 'auto', audioQuality: 'max', lyricSource: 'auto' };
const state = {
  queue: [],        // 播放队列：track 数组
  index: -1,        // 当前播放索引
  mode: 'platform', // 搜索模式：platform（平台→B站两级）| bili（B站直搜）
  songs: [],        // 一级：平台歌曲
  song: null,       // 二级：当前选中的平台歌曲
  videos: [],       // 二级：B 站音源
  keyword: '',
  results: [],      // B站直搜结果
  view: 'search',
  visualizer: null,
  lyricEngine: null,
  lyricTimer: null,
  matchToken: 0,    // 匹配竞态控制：切歌后旧匹配结果作废
  musicOnly: true,  // 搜索仅音乐相关（相关性过滤开关）
};

// ---------------------------------------------------------------------------
// 通用 UI 工具
// ---------------------------------------------------------------------------
let toastTimer = null;
function toast(msg, ms = 2600) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), ms);
}

// 播放队列持久化：重启恢复（音频地址是时效签名 URL，不存，播放时重取）
function saveQueue() {
  try {
    const slim = state.queue.map((t) => {
      const base = {
        key: t.key || Song.keyOf(t),
        title: t.title, artistText: t.artistText, duration: t.duration,
        coverNet: t.coverNet, netSongId: t.netSongId, qqSongMid: t.qqSongMid,
        songSource: t.songSource, canonical: t.canonical,
      };
      return t instanceof Song
        ? { ...base, activeSource: t.activeSource, sources: t.sources }
        : { ...base, bvid: t.bvid, cid: t.cid, rawTitle: t.rawTitle, sources: [t], activeSource: 0 };
    });
    localStorage.setItem('bm-queue', JSON.stringify({ queue: slim, index: state.index }));
  } catch (e) { /* 配额/序列化失败忽略 */ }
}

function restoreQueue() {
  try {
    const raw = localStorage.getItem('bm-queue');
    if (!raw) return;
    const { queue, index } = JSON.parse(raw);
    if (Array.isArray(queue) && queue.length) {
      // 恢复成 Song（同 key 合并），兼容旧的纯 track 数据
      const q = SongQueue.fromJSON(queue);
      state.queue = q.items;
      state.index = Math.min(Math.max(0, index), Math.max(0, state.queue.length - 1));
      updatePlaylistView();
    }
  } catch (e) { /* 损坏则忽略 */ }
}

function fmtTime(sec) {  if (!isFinite(sec)) return '0:00';
  const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
  return `${m}:${String(s).padStart(2, '0')}`;
}

function coverUrl(track) {
  // 封面双源：按配置选择；auto = 网络优先，加载失败回退 B 站（onerror 处理）
  if (config.coverSource === 'bili') return normPic(track.coverBili);
  if (config.coverSource === 'net') return track.coverNet ? track.coverNet : normPic(track.coverBili);
  return track.coverNet ? track.coverNet : normPic(track.coverBili); // auto
}
function normPic(url) {
  if (!url) return '';
  // B站 pic 可能缺协议前缀；网易云接口返回的是 http://，而 CSP 只放行 https
  if (url.startsWith('//')) return 'https:' + url;
  return url.replace(/^http:\/\//i, 'https://');
}
// 无封面时的占位（与 UI 表面色一致的均衡器剪影，避免破图）
const COVER_PLACEHOLDER = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='96' height='96'%3E%3Crect width='96' height='96' fill='%231F232D'/%3E%3Cpath d='M30 60V38M40 60V30M50 60V44M60 60V34' stroke='%23333A49' stroke-width='5' stroke-linecap='round'/%3E%3C/svg%3E";

function applyCoverImg(imgEl, track) {
  if (!imgEl) return;
  const net = normPic(track.coverNet);
  const bili = normPic(track.coverBili);
  const primary = config.coverSource === 'bili' ? bili : (net || bili);
  const fallback = config.coverSource === 'bili' ? net : (bili || net);
  imgEl.src = primary || COVER_PLACEHOLDER;
  imgEl.onerror = () => {
    imgEl.onerror = null;
    imgEl.src = (fallback && fallback !== primary) ? fallback : COVER_PLACEHOLDER;
  };
}

// ---------------------------------------------------------------------------
// 主题（TUI 调色板）：默认蓝，其余在设置里选；存 localStorage，切换即时生效
// ---------------------------------------------------------------------------
const THEMES = ['default', 'amber', 'green', 'commander', 'os2', 'mono'];
const THEME_LABELS = {
  default: 'Default · 蓝',
  amber: 'Amber · 琥珀磷光',
  green: 'Green · 绿磷光',
  commander: 'Commander · 蓝底黄字',
  os2: 'OS/2 · 青灰',
  mono: 'Monochrome · 单色白',
};

function applyTheme(name, announce) {
  const t = THEMES.includes(name) ? name : 'default';
  document.body.dataset.theme = t;
  try { localStorage.setItem('limus-theme', t); } catch { /* 忽略 */ }
  const sel = $('cfg-theme');
  if (sel) sel.value = t;
  if (announce) toast('配色：' + (THEME_LABELS[t] || t));
}

// 启动即应用
applyTheme(localStorage.getItem('limus-theme') || 'default');

// 状态栏状态文字（播放中显示歌曲，闲置显示就绪）
function setStatusBar(text) {
  const el = $('sb-status');
  if (el) el.textContent = text;
}

// ---------------------------------------------------------------------------
// 底部「频谱」面板：纯字符块可视化（▁▂▃▄▅▆▇█）
// 比 canvas 图形更贴合 TUI，而且没有渐变/高对比/高频闪烁，久看不累
// ---------------------------------------------------------------------------
const SPEC_BLOCKS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const SPEC_BARS = 56;

function startSpec() {
  const el = $('spec');
  if (!el) return;
  el.innerHTML = Array.from({ length: SPEC_BARS }, () => '<span> </span>').join('');
  const spans = [...el.children];

  let analyser = null;
  let freq = null;
  let smooth = new Array(SPEC_BARS).fill(0);

  const loop = () => {
    requestAnimationFrame(loop);
    if (!analyser) {
      try {
        analyser = source.getAnalyser();
        freq = new Uint8Array(analyser.frequencyBinCount);
      } catch { return; }
    }
    if (!freq) return;
    analyser.getByteFrequencyData(freq);

    // 64 段对数谱 → 56 列（低频密、高频疏，和字符高度匹配）
    const bins = freq.length;
    const playing = source.playing;
    for (let i = 0; i < SPEC_BARS; i++) {
      let v = 0;
      if (playing) {
        const lo = Math.floor(Math.pow(i / SPEC_BARS, 1.7) * bins * 0.55);
        const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / SPEC_BARS, 1.7) * bins * 0.55));
        let peak = 0;
        for (let b = lo; b < hi && b < bins; b++) if (freq[b] > peak) peak = freq[b];
        // 倾斜补偿：高频天然弱，给一点增益让整条频谱都有起伏
        v = Math.pow(peak / 255, 0.7) * (0.55 + 0.9 * Math.pow(i / SPEC_BARS, 0.6));
      }
      // 静止时留一条基线，避免面板看起来像坏了
      if (!playing) v = 0.13;   // 取整后落到 ▁，留一条基线
      // 上升快、下落稍慢，字符跳动才不会抽搐
      smooth[i] += (v - smooth[i]) * (v > smooth[i] ? 0.55 : 0.20);
      const idx = Math.min(SPEC_BLOCKS.length - 1, Math.round(smooth[i] * (SPEC_BLOCKS.length - 1)));
      const ch = SPEC_BLOCKS[idx];
      if (spans[i].textContent !== ch) spans[i].textContent = ch;
      if (spans[i].className) spans[i].className = '';
    }
  };
  loop();
}

// ---------------------------------------------------------------------------
// 底部「队列」面板摘要
// ---------------------------------------------------------------------------
function updateQueueLine() {
  const el = $('queue-line');
  if (!el) return;
  if (!state.queue.length) {
    el.innerHTML = '<span>空</span>';
  } else {
    const clip = (t, n) => { const s = String(t || ''); return s.length > n ? s.slice(0, n) + '…' : s; };
    const cur = state.queue[state.index];
    const next = state.queue[state.index + 1];
    let html = cur ? `<b>${esc(clip(cur.title, 18))}</b>` : '<span>—</span>';
    if (next) html += `<span class="sep">/</span><span>${esc(clip(next.title, 14))}</span>`;
    el.innerHTML = html;
  }
  // 点队列这一整条就是打开抽屉（不再单独做一个小按钮）
  // stopPropagation：否则这个点击冒泡到 document 的「点外部关闭」，
  // 同一次点击里刚打开又被关掉
  el.onclick = (e) => { e.stopPropagation(); toggleQueueDrawer(true); };
}

// ---------------------------------------------------------------------------
// 顶栏调色板按钮：点一下换一套
// ---------------------------------------------------------------------------
function bindPaletteButton() {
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

const VIEW_TITLES = { search: '搜索结果', favs: '音乐库', playlist: '队列', settings: '设置' };

function switchView(name) {
  state.view = name;
  document.querySelectorAll('.view').forEach((v) => v.classList.remove('active'));
  $(`view-${name}`).classList.add('active');
  document.querySelectorAll('.rail-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.view === name);
    if (b.dataset.view === name) navIdx = NAV_VIEWS.indexOf(name);
  });
  // 鼠标切换视图后同步键盘光标位置
  paintFocus();
  const t = $('content-title');
  if (t) t.textContent = VIEW_TITLES[name] || '内容';
  // 滚动容器是 #content 内的 .pane-body
  const c = document.querySelector('#content > .pane-body');
  if (c) c.scrollTop = 0;
  hideContextMenu();
}

// ---------------------------------------------------------------------------
// 播放视图（沉浸层）：从播放坞升起，Esc / 收起按钮关闭
// ---------------------------------------------------------------------------
function openNow() {
  document.dispatchEvent(new CustomEvent('limus:now-opened'));
  const layer = $('now-layer');
  if (!layer) return;
  const cur = state.queue[state.index];
  if (cur) paintNowPlaying(cur);
  refreshNpFavBtn();
  layer.classList.add('open');
  layer.setAttribute('aria-hidden', 'false');
  startVisualizer();
}

function closeNow() {
  const layer = $('now-layer');
  if (!layer) return;
  layer.classList.remove('open');
  layer.setAttribute('aria-hidden', 'true');
  closeViz();
  stopVisualizer();
}

function isNowOpen() {
  const layer = $('now-layer');
  return !!layer && layer.classList.contains('open');
}

// ---------------------------------------------------------------------------
// 轨道模型：从搜索结果行 / 视频详情构造
// ---------------------------------------------------------------------------
function makeTrackFromSearch(r) {
  // r: biliSearch 返回项 {bvid, title, upName, pic, durationSec, musicScore...}
  const upName = r.upName || r.up || r.author || '';
  const parsed = parseTitle(r.title || '', upName);
  return {
    bvid: r.bvid,
    cid: r.cid || null,
    rawTitle: r.title || '',
    title: parsed.title,
    artists: parsed.artists,
    upName,
    // 展示用"歌手"：标题里显式写明的歌手 > UP 主名；匹配成功后会被音乐平台 artist 覆盖
    artistText: parsed.explicitArtists[0] || upName || '未知UP主',
    confidence: parsed.confidence, // high | low | raw
    coverBili: r.pic || r.cover || '',
    coverNet: null,
    duration: r.durationSec ?? r.duration ?? 0,
    audioUrl: r.audioUrl || null,
    matched: false,
    // 音乐相关性（relevance.js 产出，仅搜索结果行带）
    musicScore: r.musicScore ?? null,
    musicReasons: r.musicReasons || [],
  };
}

/** 由「平台歌曲 + B站音源」构造曲目：元数据以平台为准（跳过解析/匹配） */
function makeTrackFromSong(song, video) {
  return {
    bvid: video.bvid,
    cid: video.cid || null,
    rawTitle: video.title || '',
    title: song.name,
    artistText: song.artist,
    upName: video.upName || '',
    coverBili: video.pic || '',
    coverNet: song.cover || '',
    duration: video.durationSec || song.durationSec || 0,
    musicScore: video.musicScore ?? null,
    musicReasons: video.musicReasons || [],
    confidence: 'high',
    matched: true,
    canonical: true,        // 已由平台定名，startTrack 跳过解析匹配
    album: song.album || '',
    songSource: song.source,
    netSongId: song.source === 'netease' ? song.id : null,
    qqSongMid: song.source === 'qq' ? song.id : null,
    audioUrl: null,
  };
}

/** 立即播放 + 后台正规化匹配 */
async function startTrack(track) {
  state.matchToken++;
  const token = state.matchToken;

  // 1) 用解析结果立即可播（正规化匹配是异步的，不阻塞播放）
  setNowText(track.title, track.artistText);
  applyCoverImg($('cover-thumb'), track);
  paintNowPlaying(track);
  refreshNpFavBtn();
  markPlayingRow(track.bvid);

  // 队列去重按「歌」而不是「视频」：
  // 同一首歌在 B 站有很多视频（不同 UP / MV / 完整版），它们应该合并成一条，
  // 各自作为这首歌的「音源」备选，而不是在队列里各占一行。
  const songKey = Song.keyOf(track);
  const existingIdx = state.queue.findIndex((t) => (t.key || Song.keyOf(t)) === songKey);
  if (existingIdx >= 0) {
    let song = state.queue[existingIdx];
    if (!(song instanceof Song)) {
      song = new Song(song);            // 旧数据升级
      state.queue[existingIdx] = song;
    }
    song.addSource(track);              // 合并音源
    const idx = song.sources.findIndex((x) => x.bvid === track.bvid);
    if (idx >= 0) song.switchSource(idx);  // 切到这次点的那个视频
    track = song;
    state.index = existingIdx;
  } else {
    const song = new Song(track);
    state.queue.splice(state.index + 1, 0, song);
    state.index++;
    track = song;
  }
  updatePlaylistView();
  saveQueue();
  refreshSourceBtn(track);   // 传当前这首（Song），不依赖 state.index

  try {
    await source.load(track, config.audioQuality);
    await source.play();
    setPlayBtn(true);
  } catch (e) {
    // 高音质（FLAC）解码失败自动降级重试一次（compat 强制 AAC 64k，兼容性最好）
    if (config.audioQuality === 'max') {
      try {
        await source.load(track, 'compat');
        await source.play();
        setPlayBtn(true);
        toast('该音频高音质解码失败，已降级播放');
      } catch (e2) {
        toast(e2.message || '播放失败');
        return;
      }
    } else {
      toast(e.message || '播放失败');
      return;
    }
  }

  setupLyrics(track); // 先清空歌词，匹配后再填充

  // 2) canonical（一级平台搜索得到的曲目）无需匹配：元数据已权威
  if (track.canonical) {
    await loadLyricsFor(track, token);
    return;
  }

  // 后台匹配正规化元数据（网络歌词 + 封面）
  try {
    const parsed = parseTitle(track.rawTitle, track.artistText);
    // 双引擎 fetcher：网易云 + QQ（matcher 内部取最优）
    const matched = await matchMusic(parsed, track.duration || 0, {
      netSearch: (kw) => window.biliAPI.netSearch(kw).then(r => (r.ok ? r.data : [])),
      qqSearch: (kw) => window.biliAPI.qqSearch(kw).then(r => (r.ok ? r.data : [])),
    });
    if (token !== state.matchToken) return; // 已切歌，丢弃

    console.log('[app] match:', matched ? `${matched.confidence}/${matched.score} → ${matched.title} - ${matched.artist} (${matched.source})` : 'null', '| parsed:', parsed.title, '| dur:', track.duration);
    if (matched && matched.confidence !== 'none') {
      track.matched = true;
      track.title = matched.title || track.title;
      track.artistText = matched.artist || track.artistText;
      if (matched.coverNet) track.coverNet = matched.coverNet;
      track.confidence = matched.confidence;
      // 记录匹配曲引用：网络歌词按来源取（netease id / qq songmid）
      track.netSongId = matched.netSongId || null;
      track.qqSongMid = matched.qqSongMid || null;
      track.songSource = matched.songSource || null;
      // 网易云搜索接口已经不返回专辑封面了，匹配到 id 后补一次详情
      if (!track.coverNet && track.netSongId) {
        const d = await api.netSongDetail(track.netSongId).catch(() => null);
        if (d && d.cover) { track.coverNet = d.cover; track.albumText = d.album || track.albumText; }
      }
      applyCoverImg($('cover-thumb'), track);
      setNowText(track.title, track.artistText);
      paintNowPlaying(track);
      toast(`已匹配：${track.title} - ${track.artistText}`);
    }
  } catch (e) {
    console.warn('[app] 匹配失败:', e);
  }

  // 3) 歌词：匹配成功优先网络歌词，未匹配用 B 站 CC 字幕（唯一来源）
  await loadLyricsFor(track, token);
}

/** 歌词加载优先级：auto=网络(netLyric)优先，失败用CC字幕；cc/net 按配置锁定 */
// 版权/制作信息行（音乐平台歌词开头常见）：显示成歌词很难看，统一剔除。
// 两段判定：
//   1) 行首是 credits 关键词（词:曲:作词:作词 : 等）
//   2) 关键词后面紧跟短修饰词 + 冒号（覆盖「合声编写：」「录音助理：」这类变体）
const CREDIT_HEAD_RE = /^(作词|作曲|编曲|制作|监制|混音|母带|录音|和声|合声|演唱|原唱|出品|发行|策划|统筹|吉他|贝斯|鼓|键盘|弦乐|音乐总监|出品人|版权|本歌曲|未经许可|专辑|isrc|op|sp|词|曲)\s*[:：]/i;
const CREDIT_ANY_RE = /(作词|作曲|编曲|制作人|监制|混音|母带|录音|和声|合声|演唱|原唱|出品人|出品|发行|策划|统筹|吉他|贝斯|鼓手|键盘|弦乐|音乐总监|版权|isrc|op\/sp)[^\s:：]{0,6}\s*[:：]/i;

function sanitizeLrc(lrc, track) {
  if (!lrc || typeof lrc !== 'string') return lrc;
  const title = (track?.title || '').trim();
  const artist = (track?.artistText || '').trim();
  return lrc.split('\n').filter((line) => {
    const m = line.match(/^\[(\d{1,2}):(\d{1,2})(?:[.:](\d{1,3}))?\]\s*(.*)$/);
    if (!m) return true;                    // 非时间行（[ti:] 等元数据）保留
    const text = (m[4] || '').trim();
    const sec = Number(m[1]) * 60 + Number(m[2]);
    if (!text) return false;                // 空歌词行
    if (/^[\d:.]+$/.test(text)) return false; // 纯时间戳/数字行
    if (CREDIT_HEAD_RE.test(text)) return false;
    if (CREDIT_ANY_RE.test(text)) return false;
    // 开头 8 秒内重复"歌名 - 歌手"的标题行（平台歌词常见），也去掉
    if (sec <= 8 && title && text.includes(title) && (!artist || text.includes(artist))) return false;
    return true;
  }).join('\n');
}

async function loadLyricsFor(track, token) {
  const src = config.lyricSource || 'auto';

  const tryNet = async () => {
    if (track.qqSongMid) {
      const res = await api.qqLyric(track.qqSongMid);
      if (res.ok && res.data && typeof res.data === 'string' && res.data.includes('[')) return res.data;
    }
    if (track.netSongId) {
      const res = await api.netLyric(track.netSongId);
      if (res.ok && res.data && typeof res.data === 'string' && res.data.includes('[')) return res.data;
    }
    return null;
  };
  const tryCC = async () => {
    if (!track.cid) return null;
    const res = await api.subtitle(track.bvid, track.cid);
    if (res.ok && res.data && typeof res.data === 'string') return res.data;
    return null;
  };

  let lrc = null;
  if (src === 'net') lrc = await tryNet();
  else if (src === 'cc') lrc = await tryCC();
  else lrc = (await tryNet()) || (await tryCC()); // auto

  if (token !== state.matchToken) return;
  const clean = sanitizeLrc(lrc, track) || '';
  if (state.lyricEngine) state.lyricEngine.setLyrics(clean);
  renderLyricsList(state.lyricEngine ? state.lyricEngine.lyrics : []);
}

function setupLyrics() {
  state.lyricEngine = new LyricsEngine('');
  renderLyricsList([]);
  clearInterval(state.lyricTimer);
  // 每 200ms 跟随（整份歌词渲染 + 高亮滚动，而不是只有两行）
  state.lyricTimer = setInterval(() => {
    if (!state.lyricEngine || !source.playing) return;
    const lines = state.lyricEngine.lyrics;
    if (!lines || !lines.length) return;
    const t = source.currentTime;
    const idx = state.lyricEngine.getCurrentLyric(t);
    highlightLyric(idx);
  }, 200);
}

/** 把整份歌词渲染成可滚动列表 */
function renderLyricsList(lines) {
  const box = $('lyrics-scroll');
  if (!box) return;
  if (!lines || !lines.length) {
    box.innerHTML = '<div class="lyric-line active">— 暂无歌词 —</div>';
    state.lyricIndex = -1;
    return;
  }
  box.innerHTML = lines.map((l, i) =>
    `<div class="lyric-line" data-i="${i}">${esc(l.text || '♪')}</div>`).join('');
  state.lyricIndex = -1;
}

/** 高亮当前行并把它滚到中间 */
function highlightLyric(idx) {
  const box = $('lyrics-scroll');
  if (!box) return;
  const rows = box.querySelectorAll('.lyric-line');
  if (!rows.length) return;
  const i = Math.max(0, Math.min(rows.length - 1, idx));
  if (state.lyricIndex === i) return;
  state.lyricIndex = i;
  rows.forEach((r, n) => {
    r.classList.toggle('active', n === i);
    r.classList.toggle('near', Math.abs(n - i) === 1);
  });
  const row = rows[i];
  const top = row.offsetTop - box.clientHeight / 2 + row.offsetHeight / 2;
  box.scrollTo({ top: Math.max(0, top), behavior: 'smooth' });
}

// ---------------------------------------------------------------------------
// 播放控制
// ---------------------------------------------------------------------------
const audioEl = $('audio');
const source = new BiliSource(audioEl);
source.on('ended', () => nextTrack());
source.on('decode-error', (e) => toast(e.message));
source.on('error', (e) => toast(e.message));
source.on('timeupdate', updateProgress);

function updateProgress() {
  const cur = source.currentTime, dur = source.duration;
  $('time-cur').textContent = fmtTime(cur);
  $('time-total').textContent = fmtTime(dur);
  if (!seeking && dur) {
    const bar = $('progress');
    const pct = (cur / dur) * 100;
    bar.value = Math.round(pct * 10);
    // 新拟物主题用 --fill 画"已播放"区间
    bar.style.setProperty('--fill', pct.toFixed(2) + '%');
    // 沉浸层底部进度条同步
    const nb = $('npb-progress');
    if (nb) { nb.value = Math.round(pct * 10); nb.style.setProperty('--fill', pct.toFixed(2) + '%'); }
    const nc = $('npb-cur'), nt = $('npb-total');
    if (nc) nc.textContent = fmtTime(cur);
    if (nt) nt.textContent = fmtTime(dur);
  }
}

// 进度条拖动：拖动中实时反馈（时间文本 + 轨道高亮），松手 seek
let seeking = false;
$('progress').addEventListener('input', () => {
  seeking = true;
  const dur = source.duration;
  if (dur) {
    const target = (Number($('progress').value) / 1000) * dur;
    $('progress').style.setProperty('--fill', (Number($('progress').value) / 10).toFixed(2) + '%');
    $('time-cur').textContent = fmtTime(target);
    $('dock-progress').classList.add('dragging');
  }
});
$('progress').addEventListener('change', () => {
  const dur = source.duration;
  if (dur) source.seek((Number($('progress').value) / 1000) * dur);
  seeking = false;
  $('dock-progress').classList.remove('dragging');
});

// 播放/暂停图标切换（SVG sprite）
const ICON_PLAY = '<svg class="icon"><use href="#i-play"/></svg>';
const ICON_PAUSE = '<svg class="icon"><use href="#i-pause"/></svg>';
function setPlayBtn(playing) {
  const btn = $('btn-play');
  if (!btn) return;
  btn.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
  btn.classList.toggle('is-playing', !!playing);
  btn.title = playing ? '暂停' : '播放';
  btn.setAttribute('aria-label', playing ? '暂停' : '播放');
  // 沉浸层底部控制栏同步
  const nb = $('npb-play');
  if (nb) {
    nb.innerHTML = playing ? ICON_PAUSE : ICON_PLAY;
    nb.classList.toggle('is-playing', !!playing);
    nb.title = playing ? '暂停' : '播放';
  }
}

$('btn-play').addEventListener('click', async () => {
  if (!audioEl.src) { if (state.queue.length) playIndex(0); return; }
  if (source.playing) { source.pause(); setPlayBtn(false); }
  else { await source.play().catch(() => {}); setPlayBtn(true); }
});

$('btn-prev').addEventListener('click', () => {
  if (state.index > 0) playIndex(state.index - 1);
});
$('btn-next').addEventListener('click', () => nextTrack());

// ---------------------------------------------------------------------------
// 沉浸层底部控制栏：与播放坞共用同一套逻辑（点底部按钮 = 点坞里按钮）
// ---------------------------------------------------------------------------
(() => {
  const progress = $('npb-progress');
  if (!progress) return;
  let npSeeking = false;
  progress.addEventListener('input', () => {
    const dur = source.duration;
    if (!dur) return;
    npSeeking = true;
    const pct = Number(progress.value) / 10;
    progress.style.setProperty('--fill', pct.toFixed(2) + '%');
    $('npb-cur').textContent = fmtTime((Number(progress.value) / 1000) * dur);
  });
  progress.addEventListener('change', () => {
    const dur = source.duration;
    if (dur) source.seek((Number(progress.value) / 1000) * dur);
    npSeeking = false;
  });
  // 拖动期间不让 200ms 轮询覆盖进度条
  const origPoll = progress.addEventListener; // no-op，仅为可读
  $('npb-play').addEventListener('click', () => $('btn-play').click());
  $('npb-prev').addEventListener('click', () => $('btn-prev').click());
  $('npb-next').addEventListener('click', () => $('btn-next').click());
})();

// 音量
const volumeEl = $('volume');
if (volumeEl) {
  volumeEl.addEventListener('input', () => {
    source.setVolume(Number(volumeEl.value) / 100);
  });
  volumeEl.addEventListener('dblclick', () => { volumeEl.value = 100; source.setVolume(1); });
}

// 点播放条左侧（封面/歌名）→ 打开「播放中」页面
$('dock-track').addEventListener('click', () => openNow());
// 播放面板右键：为当前这首歌换一个 B 站音源
$('dock-track').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  const song = state.queue[state.index];
  if (!song) return;
  showContextMenu(e.clientX, e.clientY, [
    { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
  ]);
});
// 队列抽屉的入口已移到「队列」面板本身，这个按钮从播放面板移除
$('dock-fav').addEventListener('click', () => {
  const cur = state.queue[state.index];
  if (cur) toggleLocalFav(cur);
});

function nextTrack() {
  if (state.index < state.queue.length - 1) playIndex(state.index + 1);
  else { setPlayBtn(false); } // 队尾：停止
}

async function playIndex(i) {
  const track = state.queue[i];
  if (!track) return;
  state.index = i;
  saveQueue();
  await startTrack(track);
}

// ---------------------------------------------------------------------------
// 搜索 + 结果渲染
// ---------------------------------------------------------------------------
async function doSearch(preset) {
  // preset 必须是字符串（有些调用点会误把事件对象传进来）
  const raw = typeof preset === 'string' ? preset : $('search-input').value;
  const kw = String(raw || '').trim();
  if (!kw) return;
  switchView('search');
  if (state.mode === 'bili') return searchBiliDirect(kw);
  return searchPlatform(kw);
}

// ---------------------------------------------------------------------------
// 两级搜索
//   一级：音乐平台（歌名/歌手/专辑/封面/歌词 都以平台为准）
//   二级：用平台歌曲信息去 B 站找音源
// ---------------------------------------------------------------------------
function loadingTip(text) {
  $('view-search').innerHTML = `<div class="empty-tip">${esc(text)}
    <span class="loading-dots"><i></i><i></i><i></i></span></div>`;
}

async function searchPlatform(kw) {
  loadingTip('正在音乐平台搜索…');
  const res = await api.musicSearch(kw);
  if (!res.ok) { $('view-search').innerHTML = `<div class="empty-tip">平台搜索失败：${esc(res.error)}</div>`; return; }
  state.songs = res.data || [];
  state.song = null;
  state.keyword = kw;
  renderPlatformResults();
  resetListCursor();
}

async function searchBiliDirect(kw) {
  loadingTip('正在 B 站搜索…');
  const res = await api.search(kw);
  if (!res.ok) {
    $('view-search').innerHTML = `<div class="empty-tip">搜索失败：${esc(res.error)}</div>`;
    return;
  }
  state.keyword = kw;
  // 音乐相关性重排 + 过滤（"仅音乐"开关；过滤后不足 3 条自动放回全部）
  state.results = rankMusicResults(res.data || [], { filter: state.musicOnly });
  renderSearchResults();
  resetListCursor();        // 必须在 DOM 渲染之后，否则列表还没有行可选
}

/** 一级结果：平台歌曲列表 */
function renderPlatformResults() {
  const wrap = $('view-search');
  wrap.innerHTML = '';
  if (!state.songs.length) {
    wrap.innerHTML = '<div class="empty-tip">平台没有找到歌曲，换个关键词，或切到「B站直搜」</div>';
    return;
  }
  wrap.insertAdjacentHTML('beforeend',
    `<div class="page-head"><h1>搜索</h1><p>「${esc(state.keyword || '')}」· ${state.songs.length} 首平台歌曲</p></div>`
    + sectionLabelHtml('平台歌曲', state.songs.length));
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (song) => {
      const row = document.createElement('div');
      row.className = 'song-row';

      const img = document.createElement('img');
      img.className = 'song-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'song-main';
      new TextBox({ text: song.name, fontSize: 17, className: 'song-title' }).appendTo(main);
      new TextBox({
        text: `${song.artist}${song.album ? ' · ' + song.album : ''}`,
        fontSize: 12.5,
        className: 'song-sub',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="song-dur">${fmtTime(song.durationSec || 0)}</span>
        <span class="badge song-src ${song.source === 'qq' ? 'rel-mid' : 'rel-high'}">${song.source === 'qq' ? 'QQ音乐' : '网易云'}</span>
        <button class="btn-find" title="在 B 站找这首歌的音源">
          <svg class="icon"><use href="#i-search"/></svg><span>找音源</span>
        </button>`);
      applyCoverImg(img, { coverNet: song.cover });
      row.querySelector('.btn-find').addEventListener('click', (e) => {
        e.stopPropagation();
        openSongSources(song);
      });
      return row;
    },
    onSelect: () => { /* 选中即可，Enter/双击才进入下一级 */ },
    onActivate: (song) => openSongSources(song),
  });
  list.setItems(state.songs);
  state.currentList = list;
  paintFocus();
}

/** 二级：用平台歌曲信息找 B 站音源 */
async function openSongSources(song) {
  state.song = song;
  loadingTip(`正在 B 站搜索「${song.name} ${song.artist}」音源…`);
  const res = await api.sourceSearch({ name: song.name, artist: song.artist });
  if (!res.ok) {
    $('view-search').innerHTML = `<div class="empty-tip">B 站搜索失败：${esc(res.error)}</div>`;
    return;
  }
  // 把这首歌的时长传给排序：时长接近的视频优先，差太多的压下去
  state.videos = rankMusicResults(res.data || [], {
    filter: state.musicOnly,
    targetSec: song.durationSec || 0,
  });
  renderSourceResults();
  resetListCursor();
  focusPane('content');
}

/** 二级结果：B 站音源列表（元数据来自平台歌曲） */
function renderSourceResults(opts = {}) {
  const wrap = $('view-search');
  // 不能用 state.song：它会被切歌/匹配等流程改写，导致"给上一首歌换音源"
  const song = opts.song || state.song;
  wrap.innerHTML = '';

  const crumb = document.createElement('div');
  // 音乐相关性过滤只在二级（B站视频列表）才有意义
  const filterBtn = document.createElement('button');
  filterBtn.className = 'src-filter' + (state.musicOnly ? ' on' : '');
  filterBtn.textContent = '仅音乐';
  filterBtn.title = '只显示与音乐相关的视频';
  filterBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    state.musicOnly = !state.musicOnly;
    filterBtn.classList.toggle('on', state.musicOnly);
    // 重新打分排序，不必回后端
    state.videos = rankMusicResults(state.videos.map(({ musicScore, musicReasons, ...rest }) => rest), {
      filter: state.musicOnly,
      targetSec: state.song?.durationSec || 0,
    });
    renderSourceResults();
  });
  crumb.className = 'search-crumb';
  crumb.innerHTML = `
    <button class="crumb-back" id="crumb-back"><svg class="icon" style="width:14px;height:14px"><use href="#i-chevron"/></svg><span>平台结果</span></button>
    <div class="crumb-song"><img alt="" /><div class="crumb-text"></div></div>
    <span class="crumb-count">${state.videos.length} 个音源</span>`;
  // 标题/歌手同样走 TextBox，永久选中态（这首歌就是当前对象，文字要完整展示）
  const crumbText = crumb.querySelector('.crumb-text');
  new TextBox({
    text: song.name || song.title || '',
    fontSize: 16,
    selected: true,
    className: 'crumb-title',
  }).appendTo(crumbText);
  new TextBox({
    text: `${song.artist || song.artistText || ''}${song.album ? ' · ' + song.album : ''}`,
    fontSize: 12.5,
    selected: true,
    className: 'crumb-meta',
  }).appendTo(crumbText);
  crumb.appendChild(filterBtn);      // 音乐过滤只在二级出现
  applyCoverImg(crumb.querySelector('img'), { coverNet: song.cover });
  wrap.appendChild(crumb);

  if (!state.videos.length) {
    const tip = document.createElement('div');
    tip.className = 'empty-tip';
    tip.textContent = '没找到音源';
    wrap.appendChild(tip);
  }

  wrap.insertAdjacentHTML('beforeend', sectionLabelHtml('B 站音源', state.videos.length));
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (v) => {
      const track = makeTrackFromSong(song, v);
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.bvid = track.bvid;

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      // 主标题：平台歌名（过长省略/选中滚动）
      new TextBox({ text: track.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      // 副标题：「视频名 | 来源」，同样走 TextBox
      new TextBox({ text: `${v.title} | ${v.upName || '—'}`, fontSize: 12.5, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(track.duration)}</span>
        ${relevanceHtml(track)}
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      // 音源行用 B 站视频封面（同名的原版/翻唱/现场靠缩略图区分）
      if (track.coverBili) { img.src = track.coverBili; img.onerror = () => applyCoverImg(img, track); }
      else applyCoverImg(img, track);

      row.querySelector('.row-play').addEventListener('click', (e) => {
        e.stopPropagation();
        if (opts.picker) applyNewSource(song, v);
        else startTrack(track);
      });
      return row;
    },
    onActivate: (v) => (opts.picker
      ? applyNewSource(song, v)
      : startTrack(makeTrackFromSong(song, v))),   // 双击 / Enter
  });
  list.setItems(state.videos);
  // 高亮当前正在播放的那个音源
  const curBvid = state.queue[state.index]?.bvid;
  if (curBvid) list.setActive(state.videos.findIndex((v) => v.bvid === curBvid));
  state.currentList = list;
  paintFocus();

  $('crumb-back').addEventListener('click', renderPlatformResults);
  markPlayingRow(state.queue[state.index]?.bvid);
}

/** 列表分区标签（增加章节感，避免整屏灰） */
function sectionLabelHtml(text, count) {
  return `<div class="section-label"><span>${esc(text)}</span>${count != null ? `<span class="count">${count}</span>` : ''}</div>`;
}

function badgeHtml(confidence) {
  const map = { high: ['高置信', 'high'], low: ['低置信', 'low'], raw: ['未匹配', 'raw'] };
  const [text, cls] = map[confidence] || map.raw;
  return `<span class="badge ${cls}">${text}</span>`;
}

/** 音乐相关性小徽标（title 里带命中理由，悬停可看） */
function relevanceHtml(track) {
  const s = track.musicScore ?? null;
  if (s === null) return '';
  const cls = s >= 7 ? 'rel-high' : s >= 4 ? 'rel-mid' : 'rel-low';
  const why = (track.musicReasons || []).join('、');
  return `<span class="badge ${cls}" title="音乐相关性 ${s}${why ? '：' + why : ''}">♪ ${s}</span>`;
}

function renderSearchResults() {
  const wrap = $('view-search');
  wrap.innerHTML = '';
  if (!state.results.length) {
    wrap.innerHTML = '<div class="empty-tip">没有找到结果，换个关键词试试</div>';
    return;
  }
  wrap.insertAdjacentHTML('beforeend',
    `<div class="page-head"><h1>B 站直搜</h1><p>「${esc(state.keyword || '')}」· ${state.results.length} 个结果（已按音乐相关性排序）</p></div>`
    + sectionLabelHtml('视频结果', state.results.length));
  state.results.forEach((r) => {
    const track = makeTrackFromSearch(r);
    const row = document.createElement('div');
    row.className = 'result-row';
    row.dataset.bvid = track.bvid;
    row.innerHTML = `
      <img class="result-cover" alt="" />
      <div class="row-main"><div class="result-title">${esc(track.title)}</div>
        <div class="result-up">${esc(v.title)} | ${esc(v.upName || '—')}</div></div>
      <span class="result-dur">${fmtTime(track.duration)}</span>
      ${relevanceHtml(track)}
      ${badgeHtml(track.confidence)}
      <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`;
    applyCoverImg(row.querySelector('.result-cover'), track);
    row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
    // 一级行单击是「进入二级找音源」，二级行单击就直接播放（保持"点一下往下走"的一致语义）
    row.addEventListener('click', () => startTrack(track));
    wrap.appendChild(row);
  });
  markPlayingRow(state.queue[state.index]?.bvid);
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function markPlayingRow(bvid) {
  document.querySelectorAll('.result-row').forEach((r) =>
    r.classList.toggle('playing', r.dataset.bvid === bvid));
}

// ---------------------------------------------------------------------------
// 播放列表 / 收藏夹视图
// ---------------------------------------------------------------------------
function updatePlaylistView() {
  updateQueueLine();
  const wrap = $('view-playlist');
  wrap.innerHTML = `<div class="page-head"><h1>队列</h1><p></p></div>`;
  if (!state.queue.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">队列是空的<br/>去搜索歌曲，或在 B站浏览器里点「收听此视频」</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (song, i) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.queueIndex = String(i);
      row.dataset.bvid = song.bvid || '';

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: song.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      const n = song.sources ? song.sources.length : 1;
      new TextBox({
        text: `${song.artistText || ''}${n > 1 ? ` · ${n} 个音源` : ''}`,
        fontSize: 12.5,
        className: 'result-up',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(song.duration)}</span>
        ${badgeHtml(song.confidence)}
        <button class="qd-src" title="变更音源"><svg class="icon"><use href="#i-search"/></svg></button>
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      applyCoverImg(img, song);
      row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); playIndex(i); });
      row.querySelector('.qd-src').addEventListener('click', (e) => { e.stopPropagation(); openSourcePicker(song); });
      return row;
    },
    onActivate: (song) => {
      const idx = state.queue.indexOf(song);
      if (idx >= 0) playIndex(idx);
    },
    onContextMenu: (song, i, e) => {
      showContextMenu(e.clientX, e.clientY, [
        { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
        { label: '从此队列移除', icon: 'i-close', danger: true, action: () => { removeFromQueue(i); } },
      ]);
    },
  });
  list.setItems(state.queue);
  list.setActive(state.index);
  // 只有当前真的在「队列」视图时才接管键盘光标，避免后台刷新抢走 currentList
  if (state.view === 'playlist') {
    state.currentList = list;
    paintFocus();
  }
  state.playlistList = list;
}

// ---------------------------------------------------------------------------
// 收藏：本地收藏（本机）与 B 站收藏夹（在线）分立，暂不做同步
// ---------------------------------------------------------------------------
state.favTab = 'local';
state.localFavs = [];

function favTabsHtml() {
  return `
    <div class="fav-tabs">
      <button class="fav-tab ${state.favTab === 'local' ? 'active' : ''}" data-tab="local">
        <svg class="icon"><use href="#i-heart"/></svg><span>本地收藏</span>
        <span class="fav-count">${state.localFavs.length}</span>
      </button>
      <button class="fav-tab ${state.favTab === 'bili' ? 'active' : ''}" data-tab="bili">
        <svg class="icon"><use href="#i-list"/></svg><span>B 站收藏夹</span>
      </button>
    </div>`;
}

function bindFavTabs() {
  document.querySelectorAll('#view-favs .fav-tab').forEach((b) => {
    b.addEventListener('click', () => { state.favTab = b.dataset.tab; loadFavsView(); });
  });
}

/** 收藏页入口（按当前 tab 渲染） */
async function loadFavsView() {
  const wrap = $('view-favs');
  state.localFavs = (await api.localFavs.list().catch(() => [])) || [];
  if (state.favTab === 'local') return renderLocalFavs();
  return renderBiliFavs();
}

// ---- 本地收藏 ----
function renderLocalFavs() {
  const wrap = $('view-favs');
  wrap.innerHTML = `<div class="page-head"><h1>音乐库</h1><p>本地收藏与 B 站收藏夹分立，互不影响</p></div>` + favTabsHtml();
  bindFavTabs();
  if (!state.localFavs.length) {
    wrap.insertAdjacentHTML('beforeend',
      '<div class="empty-tip">本地收藏是空的<br/>在结果行或播放中点右侧 ♥ 收藏（只存本机，不影响 B 站收藏夹）</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const tracks = state.localFavs.map((t) => {
    const track = makeTrackFromSearch({
      bvid: t.bvid, cid: t.cid, title: t.rawTitle || t.title,
      upName: t.upName, pic: t.coverBili, durationSec: t.duration,
    });
    track.title = t.title || track.title;
    track.artistText = t.artistText || track.artistText;
    track.coverNet = t.coverNet || '';
    track.confidence = t.confidence || 'raw';
    track.canonical = !!t.canonical;
    track.netSongId = t.netSongId || null;
    track.qqSongMid = t.qqSongMid || null;
    track.songSource = t.songSource || null;
    return track;
  });

  const list = new List({
    container: listEl,
    renderItem: (track) => {
      const row = document.createElement('div');
      row.className = 'result-row';
      row.dataset.bvid = track.bvid;

      const img = document.createElement('img');
      img.className = 'result-cover';
      img.alt = '';
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'row-main';
      new TextBox({ text: track.title, fontSize: 17, className: 'result-title' }).appendTo(main);
      new TextBox({ text: track.artistText || '', fontSize: 12.5, className: 'result-up' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="result-dur">${fmtTime(track.duration)}</span>
        ${badgeHtml(track.confidence)}
        <button class="row-fav" title="从本地收藏移除"><svg class="icon" style="width:14px;height:14px"><use href="#i-trash"/></svg></button>
        <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`);

      applyCoverImg(img, track);
      row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
      row.querySelector('.row-fav').addEventListener('click', async (e) => {
        e.stopPropagation();
        await api.localFavs.remove(track.bvid);
        toast('已从本地收藏移除');
        loadFavsView();
      });
      return row;
    },
    onActivate: (track) => startTrack(track),
  });
  list.setItems(tracks);
  state.currentList = list;
  paintFocus();
}

// ---- B 站收藏夹（在线，只读）----
async function renderBiliFavs() {
  const wrap = $('view-favs');
  wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">加载 B 站收藏夹…</div>';
  bindFavTabs();
  if (!config.hasSession) {
    wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">B 站收藏夹需要登录<br/>到「设置」点「登录 B 站」即可</div>';
    bindFavTabs();
    return;
  }
  const res = await api.favs();
  if (!res.ok) {
    wrap.innerHTML = favTabsHtml() + `<div class="empty-tip">加载失败：${esc(res.error || '')}</div>`;
    bindFavTabs();
    return;
  }
  const folders = res.data || [];
  wrap.innerHTML = favTabsHtml();
  bindFavTabs();
  if (!folders.length) {
    wrap.insertAdjacentHTML('beforeend', '<div class="empty-tip">没有收藏夹</div>');
    return;
  }
  const listEl = document.createElement('div');
  listEl.className = 'result-list';
  wrap.appendChild(listEl);

  const list = new List({
    container: listEl,
    renderItem: (f) => {
      const row = document.createElement('div');
      row.className = 'song-row';

      const icon = document.createElement('div');
      icon.className = 'fav-icon';
      icon.innerHTML = '<svg class="icon"><use href="#i-list"/></svg>';
      row.appendChild(icon);

      const main = document.createElement('div');
      main.className = 'song-main';
      new TextBox({ text: f.title, fontSize: 17, className: 'song-title' }).appendTo(main);
      new TextBox({ text: `${f.count || 0} 个视频`, fontSize: 12.5, className: 'song-sub' }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend',
        '<button class="btn-find"><svg class="icon"><use href="#i-chevron"/></svg><span>打开</span></button>');
      row.querySelector('.btn-find').addEventListener('click', (e) => {
        e.stopPropagation();
        openFavFolder(f);
      });
      return row;
    },
    onActivate: (f) => openFavFolder(f),
  });
  list.setItems(folders);
  state.currentList = list;
  paintFocus();
}

async function openFavFolder(folder) {
  const wrap = $('view-favs');
  wrap.innerHTML = favTabsHtml() + '<div class="empty-tip">加载中…</div>';
  bindFavTabs();
  const res = await api.favs(folder.id);
  if (!res.ok) {
    wrap.innerHTML = favTabsHtml() + `<div class="empty-tip">加载失败：${esc(res.error || '')}</div>`;
    bindFavTabs();
    return;
  }
  const items = res.data || [];
  wrap.innerHTML = favTabsHtml();
  bindFavTabs();

  const crumb = document.createElement('div');
  crumb.className = 'search-crumb';
  crumb.innerHTML = `
    <button class="crumb-back" id="fav-back"><svg class="icon" style="width:14px;height:14px"><use href="#i-chevron"/></svg><span>收藏夹</span></button>
    <div class="crumb-song"><div>
      <div class="crumb-title">${esc(folder.title)}</div>
      <div class="crumb-meta">${items.length} 个视频（在线，只读）</div>
    </div></div>`;
  wrap.appendChild(crumb);

  items.forEach((r) => {
    const track = makeTrackFromSearch(r);
    const row = document.createElement('div');
    row.className = 'result-row';
    row.dataset.bvid = track.bvid;
    row.innerHTML = `
      <img class="result-cover" alt="" />
      <div class="row-main"><div class="result-title">${esc(track.title)}</div>
        <div class="result-up">${esc(track.artistText)}</div></div>
      <span class="result-dur">${fmtTime(track.duration)}</span>
      ${badgeHtml(track.confidence)}
      <button class="row-fav" title="收藏到本地"><svg class="icon" style="width:14px;height:14px"><use href="#i-heart"/></svg></button>
      <button class="row-play" title="播放"><svg class="icon" style="width:14px;height:14px"><use href="#i-play"/></svg></button>`;
    applyCoverImg(row.querySelector('.result-cover'), track);
    row.querySelector('.row-play').addEventListener('click', (e) => { e.stopPropagation(); startTrack(track); });
    row.querySelector('.row-fav').addEventListener('click', async (e) => { e.stopPropagation(); toggleLocalFav(track); });
    row.addEventListener('dblclick', () => startTrack(track));
    wrap.appendChild(row);
    state.results.push(r);   // 供右键菜单取 track
  });
  $('fav-back').addEventListener('click', renderBiliFavs);
}

/** 收藏/取消收藏到本地 */
async function toggleLocalFav(track) {
  if (!track || !track.bvid) return;
  const r = await api.localFavs.toggle(track);
  if (!r || !r.ok) { toast('操作失败'); return; }
  state.localFavs = r.list || [];
  toast(r.added ? '已收藏到本地' : '已取消收藏');
  if (state.view === 'favs' && state.favTab === 'local') renderLocalFavs();
  refreshNpFavBtn();
}

function isLocalFav(bvid) {
  return state.localFavs.some((x) => x.bvid === bvid);
}

function refreshNpFavBtn() {
  const cur = state.queue[state.index];
  const faved = !!(cur && isLocalFav(cur.bvid));

  // 沉浸层按钮
  const btn = $('np-fav');
  if (btn) {
    btn.innerHTML = `<svg class="icon"><use href="#i-heart"/></svg><span>${faved ? '已收藏' : '收藏'}</span>`;
    btn.classList.toggle('btn-primary', faved);
    btn.classList.toggle('btn-ghost', !faved);
  }
  // 播放坞的心形：实心/描边切换
  const dockFav = $('dock-fav');
  if (dockFav) {
    dockFav.style.color = faved ? 'var(--danger)' : '';
    dockFav.title = faved ? '已收藏到本地（点击取消）' : '收藏到本地';
  }
}

// ---------------------------------------------------------------------------
// 可视化：「播放中」页面的画布（进出该页面时启停）
// ---------------------------------------------------------------------------
function ensureVisualizer() {
  if (state.visualizer) return state.visualizer;
  const canvas = $('viz-canvas');
  if (!canvas) return null;
  // Visualizer 期望 audioEngine.getFrequencyData()；用 analyser 包装
  const analyser = source.getAnalyser();
  const buf = new Uint8Array(analyser.frequencyBinCount);
  const tbuf = new Float32Array(analyser.fftSize);
  // 左右声道（延迟创建，只有 Lissajous 类插件真正读取时才有开销）
  let stereoRef = null;
  const engineLike = {
    audioContext: analyser.context,
    getFrequencyData() {
      analyser.getByteFrequencyData(buf);
      return buf;
    },
    getTimeDomainData() {
      // 浮点精度（-1..1）：8 位数据在安静段落只有几级台阶，放大后成锯齿
      analyser.getFloatTimeDomainData(tbuf);
      return tbuf;
    },
    getAnalyserNode() { return analyser; },
    getStereoData() {
      try {
        if (!stereoRef) stereoRef = source.getStereoAnalysers();
        return source.getStereoFloatData(stereoRef);
      } catch { return null; }
    },
  };
  state.visualizer = new Visualizer(canvas, engineLike, {
    mode: 'local',
    pluginName: currentVizStyle(),
    mapping: localStorage.getItem('limus-viz-mapping') || 'adaptive',
    envelope: localStorage.getItem('limus-viz-envelope') || 'asym',
  });
  applyVizStyle(currentVizStyle());
  return state.visualizer;
}

function startVisualizer() {
  // 只在「全屏可视化」打开时运行
  if (!isVizOpen()) return;
  const viz = ensureVisualizer();
  if (viz) viz.start();
}

function stopVisualizer() {
  if (state.visualizer) state.visualizer.stop();
}

source.on('play', () => { if (isVizOpen()) startVisualizer(); });
source.on('pause', () => stopVisualizer());

// ---- 全屏可视化（默认关闭，打开即全屏）----
function isVizOpen() {
  const el = $('viz-full');
  return !!el && el.classList.contains('open');
}

// ---------------------------------------------------------------------------
// 全屏可视化：字符频谱（和主界面底部同一种语言，只是字更大、列更多）
// ---------------------------------------------------------------------------
let vizCharRaf = null;

function startVizChars() {
  const el = $('viz-chars');
  if (!el) return;
  const COLS = 110;      // 列数
  const ROWS = 14;       // 每列格数（决定频谱最大高度）
  el.innerHTML = Array.from({ length: COLS }, () =>
    '<div class="vcol">' + '<i> </i>'.repeat(ROWS) + '</div>'
  ).join('');
  const cols = [...el.children].map((c) => [...c.children]);
  const smooth = new Array(COLS).fill(0);
  const shown = new Array(COLS).fill(-1);   // 已渲染的格数，避免每帧全量写 DOM

  let analyser = null;
  let freq = null;
  let envMax = 0.25;     // 自适应参考峰值：安静段落也有起伏，响时也不整片冲顶

  const loop = () => {
    vizCharRaf = requestAnimationFrame(loop);
    if (!analyser) {
      try {
        analyser = source.getAnalyser();
        freq = new Uint8Array(analyser.frequencyBinCount);
      } catch { return; }
    }
    analyser.getByteFrequencyData(freq);
    const bins = freq.length;
    const playing = source.playing;

    let framePeak = 0;
    if (playing) {
      for (let b = 0; b < bins * 0.55; b++) if (freq[b] > framePeak) framePeak = freq[b];
      framePeak /= 255;
    }
    envMax = Math.max(framePeak, envMax * 0.992, 0.08);

    for (let i = 0; i < COLS; i++) {
      let v = 0;
      if (playing) {
        const lo = Math.floor(Math.pow(i / COLS, 1.7) * bins * 0.55);
        const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / COLS, 1.7) * bins * 0.55));
        let peak = 0;
        for (let b = lo; b < hi && b < bins; b++) if (freq[b] > peak) peak = freq[b];
        const norm = Math.min(1, (peak / 255) / envMax);
        // 倾斜补偿：高频天然弱，不然右边整片空白
        v = Math.pow(norm, 0.8) * (0.7 + 0.5 * Math.pow(i / COLS, 0.5));
      }
      if (!playing) v = 0.08;
      smooth[i] += (v - smooth[i]) * (v > smooth[i] ? 0.55 : 0.20);

      // 填充格数（最低保持 1 格，看起来是"待机基线"）
      const lit = Math.max(1, Math.min(ROWS, Math.round(smooth[i] * ROWS)));
      if (lit === shown[i]) continue;
      shown[i] = lit;
      const col = cols[i];
      for (let r = 0; r < ROWS; r++) {
        const cell = col[r];            // column-reverse：r=0 是最底格
        const on = r < lit;
        const ch = on ? '█' : '·';
        if (cell.textContent !== ch) cell.textContent = ch;
        cell.classList.toggle('on', on && r >= lit - 3);   // 顶部三格高亮
      }
    }
  };
  loop();
}

function stopVizChars() {
  if (vizCharRaf) cancelAnimationFrame(vizCharRaf);
  vizCharRaf = null;
}

function openViz() {
  const el = $('viz-full');
  if (!el) return;
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  startVizChars();
}

function closeViz() {
  const el = $('viz-full');
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  stopVizChars();
}

function toggleViz() { if (isVizOpen()) closeViz(); else openViz(); }

// 可视化抽屉：样式单选 + 全屏开关
const VIZ_STYLES = [
  { id: 'surface', label: '粘性面' },
  { id: 'bars', label: '凹槽柱' },
  { id: 'wave', label: '浮雕波' },
  { id: 'circular', label: '环形点' },
  { id: 'mirror', label: '镜像柱' },
  { id: 'oscilloscope', label: '示波器' },
  { id: 'lissajous', label: '矢量示波器' },
];

function currentVizStyle() {
  return localStorage.getItem('limus-viz-style') || 'surface';
}

function applyVizStyle(id) {
  const style = VIZ_STYLES.find((s) => s.id === id) || VIZ_STYLES[0];
  localStorage.setItem('limus-viz-style', style.id);
  if (state.visualizer) state.visualizer.setPlugin(style.id);
  renderVizMenu();
  renderVizLab();
}

function renderVizMenu() {
  const menu = $('np-viz-menu');
  if (!menu) return;
  const cur = currentVizStyle();
  const full = isVizOpen();
  menu.innerHTML = VIZ_STYLES.map((st) => `
    <div class="menu-item${st.id === cur ? ' selected' : ''}" data-style="${st.id}">
      <svg class="icon icon-sm"><use href="#i-${st.id === cur ? 'check' : 'disc'}"/></svg><span>${st.label}</span>
    </div>`).join('')
    + '<div class="menu-sep"></div>'
    + `<div class="menu-item" id="viz-menu-full">
         <svg class="icon icon-sm"><use href="#i-${full ? 'collapse' : 'expand'}"/></svg><span>${full ? '退出全屏' : '全屏显示'}</span>
       </div>`;
}

function toggleVizMenu(force) {
  const menu = $('np-viz-menu');
  if (!menu) return;
  const show = force ?? menu.hidden;
  menu.hidden = !show;
  if (show) renderVizMenu();
}

// ---------------------------------------------------------------------------
// 可视化调试台：分析算法 / 动态包络 / 图形样式 三者独立切换
// ---------------------------------------------------------------------------
// 插件自带的参数声明（与 viz-plugins/*.js 里的 params 对应）
const PLUGIN_PARAMS = {
  surface: { 'surface.amp': ['振幅', 0.05, 0.6, 0.01], 'surface.gap': ['上下间距', 0.05, 0.45, 0.01], 'surface.sigma': ['平滑核宽', 0.6, 4, 0.05], 'surface.line': ['线宽', 0.5, 6, 0.1] },
  bars: { 'bars.width': ['柱宽占比', 0.2, 0.95, 0.01], 'bars.pad': ['上下留白', 0, 0.15, 0.005], 'bars.gravity': ['峰值下落', 0, 0.05, 0.001] },
  wave: { 'wave.amp': ['振幅', 0.05, 0.6, 0.01], 'wave.line': ['线宽', 0.5, 10, 0.1] },
  circular: { 'circular.radius': ['半径占比', 0.15, 0.48, 0.01], 'circular.dot': ['点大小', 0.3, 3, 0.05] },
  mirror: { 'mirror.width': ['柱宽占比', 0.2, 0.95, 0.01], 'mirror.amp': ['高度占比', 0.1, 0.48, 0.01] },
  oscilloscope: { 'osc.amp': ['振幅', 0.05, 0.5, 0.01], 'osc.gain': ['增益上限', 1, 400, 1], 'osc.line': ['线宽', 0.5, 10, 0.1] },
  milkdrop: { 'md.texture': ['纹理比例', 0.5, 1, 0.05], 'md.blend': ['预设过渡', 0, 10, 0.5] },
  lissajous: { 'lj.radius': ['半径占比', 0.1, 0.5, 0.01], 'lj.gain': ['增益上限', 1, 400, 1], 'lj.window': ['采样窗口', 64, 1024, 32] },
};
// 算法 / 动态 对应的参数组
const MAP_PARAMS = {
  linear: [],
  log: ['map.fMin', 'map.fMax', 'map.power', 'map.tilt'],
  adaptive: ['map.noise', 'map.hiUp', 'map.hiDown', 'map.power', 'map.tilt'],
  pink: ['map.noise', 'map.hiUp', 'map.hiDown', 'map.power', 'map.pinkGain'],
};
const ENV_PARAMS = {
  lerp: ['env.attack', 'env.decay'],
  asym: ['env.attack', 'env.decay'],
  peak: ['env.attack', 'env.decay', 'env.gravity'],
};
// 参数显示名与范围
const PARAM_META = {
  'map.fMin': ['下限频率', 20, 500, 10],
  'map.fMax': ['上限频率', 1000, 20000, 500],
  'map.noise': ['噪声阈值', 0, 60, 1],
  'map.hiUp': ['带宽扩张', 0.01, 1, 0.01],
  'map.hiDown': ['带宽收缩', 0, 0.3, 0.005],
  'map.power': ['幅度指数', 0.4, 2, 0.05],
  'map.tilt': ['高频倾斜', 0, 1.5, 0.05],
  'map.pinkGain': ['Pink 强度', 0, 1.2, 0.05],
  'env.attack': ['上升系数', 0.05, 1, 0.05],
  'env.decay': ['下落系数', 0.01, 1, 0.01],
  'env.gravity': ['峰值重力', 0, 0.05, 0.001],
};

function paramMeta(key) {
  if (PARAM_META[key]) return PARAM_META[key];
  const p = PLUGIN_PARAMS[currentVizStyle()]?.[key];
  return p ? p : [key, 0, 1, 0.01];
}

function buildParamRow(key) {
  const [label, min, max, step] = paramMeta(key);
  const val = state.visualizer ? state.visualizer.params?.[key] : DEFAULT_PARAMS[key];
  const shown = typeof val === 'number' ? val : '';
  return `<div class="param-row">
    <span class="param-name" title="${label}（${min} ~ ${max}）">${label}</span>
    <input class="param-input" type="number" data-key="${key}"
           min="${min}" max="${max}" step="${step}" value="${shown}">
  </div>`;
}

function renderParamColumn() {
  const box = $('lab-params');
  if (!box) return;
  const mapping = localStorage.getItem('limus-viz-mapping') || 'adaptive';
  const envelope = localStorage.getItem('limus-viz-envelope') || 'asym';
  const style = currentVizStyle();

  const mapKeys = MAP_PARAMS[mapping] || [];
  const envKeys = ENV_PARAMS[envelope] || [];
  const styleKeys = Object.keys(PLUGIN_PARAMS[style] || {});

  let html = '';
  if (mapKeys.length) {
    html += '<div class="param-group">算法参数</div>' + mapKeys.map(buildParamRow).join('');
  }
  if (envKeys.length) {
    html += '<div class="param-group">动态参数</div>' + envKeys.map(buildParamRow).join('');
  }
  if (styleKeys.length) {
    html += '<div class="param-group">图形参数</div>' + styleKeys.map(buildParamRow).join('');
  }
  box.innerHTML = html || '<div class="param-group">无参数</div>';
}

function renderVizLab() {
  const mapping = localStorage.getItem('limus-viz-mapping') || 'adaptive';
  const envelope = localStorage.getItem('limus-viz-envelope') || 'asym';
  const mark = (sel, val) => {
    document.querySelectorAll(`${sel} .lab-opt`).forEach((b) => b.classList.toggle('active', b.dataset.v === val));
  };
  mark('#lab-mapping', mapping);
  mark('#lab-envelope', envelope);
  mark('#lab-style', currentVizStyle());
  renderParamColumn();
  refreshPresetName();
}

function toggleVizLab(force) {
  const lab = $('viz-lab');
  if (!lab) return;
  const open = force ?? !lab.classList.contains('open');
  lab.classList.toggle('open', open);
  if (open) renderVizLab();
}

$('viz-lab-btn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleVizLab(); });
$('viz-lab-close')?.addEventListener('click', () => toggleVizLab(false));

// Milkdrop 换预设（预设库有上千个，逐个看）
function refreshPresetName() {
  const el = $('lab-preset-name');
  const plug = state.visualizer?.plugin;
  if (!el) return;
  const name = plug && typeof plug.getPresetName === 'function' ? plug.getPresetName() : '—';
  el.textContent = name === '—' ? '' : '当前：' + name;
}
$('lab-next-preset')?.addEventListener('click', (e) => {
  e.stopPropagation();
  const plug = state.visualizer?.plugin;
  if (!plug || typeof plug.nextPreset !== 'function') {
    toast('先切到 Milkdrop 图形');
    return;
  }
  plug.nextPreset(2.5);
  refreshPresetName();
});

// 参数输入：即时生效
$('lab-params')?.addEventListener('change', (e) => {
  const input = e.target.closest('.param-input');
  if (!input) return;
  const key = input.dataset.key;
  const raw = Number(input.value);
  if (!isFinite(raw)) return;
  const [label, min, max] = paramMeta(key);
  state.visualizer?.setParam(key, raw);
  // 回写实际生效值：超范围会被钳制，不回写用户会以为填进去的就是生效值
  const applied = state.visualizer?.params?.[key];
  if (typeof applied === 'number') input.value = applied;
  if (typeof applied === 'number' && Math.abs(applied - raw) > 1e-9) {
    toast(`${label} 限制在 ${min}~${max}，已取 ${applied}`);
  } else {
    toast(`${label} = ${applied}`);
  }
});

// 重置全部参数
$('lab-param-reset')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (!state.visualizer) return;
  localStorage.removeItem('limus-viz-params');
  Object.assign(state.visualizer.params, DEFAULT_PARAMS);
  renderParamColumn();
  toast('参数已重置');
});

$('viz-lab')?.addEventListener('click', (e) => {
  const btn = e.target.closest('.lab-opt');
  if (!btn) return;
  const group = btn.parentElement.id;
  const val = btn.dataset.v;
  if (group === 'lab-mapping') {
    localStorage.setItem('limus-viz-mapping', val);
    state.visualizer?.setMapping(val);
    toast('算法：' + btn.querySelector('b').textContent);
  } else if (group === 'lab-envelope') {
    localStorage.setItem('limus-viz-envelope', val);
    state.visualizer?.setEnvelope(val);
    toast('动态：' + btn.querySelector('b').textContent);
  } else if (group === 'lab-style') {
    applyVizStyle(val);
    toast('图形：' + btn.querySelector('b').textContent);
  }
  renderVizLab();
});

// 可视化样式菜单已删除（canvas 插件被字符频谱取代），按钮直接开全屏
$('np-viz-menu-btn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleViz(); });

$('np-viz-menu')?.addEventListener('click', (e) => {
  const item = e.target.closest('.menu-item');
  if (!item) return;
  if (item.id === 'viz-menu-full') { toggleViz(); }
  toggleVizMenu(false);
});

document.addEventListener('click', (e) => {
  if (!e.target.closest('.viz-menu-wrap')) toggleVizMenu(false);
});

$('viz-close')?.addEventListener('click', closeViz);

// Esc 的处理已合并进「键盘焦点树」的全局分支，避免两个监听器各关一层
// （之前这里留了一份旧实现，一次 ESC 会同时关掉可视化和沉浸层）

// ---- 沉浸层：鼠标到窗口顶部才显示窗口控制 ----
(() => {
  const layer = $('now-layer');
  if (!layer) return;
  // 迟滞状态机：显示后有最短驻留；隐藏需同时满足
  //   ① 指针在热区外 ② 不在顶栏/菜单上 ③ 停留超时
  // 三个条件缺一不可 —— 单一事件永远不会引起抖动
  let visible = false;
  let shownAt = 0;
  let lastTopAt = 0;      // 最后一次出现在热区/顶栏上的时间
  let hideTimer = null;

  const setPeek = (on) => {
    if (visible === on) return;          // 状态没变就不碰 class（杜绝无谓翻转）
    visible = on;
    if (on) shownAt = performance.now();
    layer.classList.toggle('peek', on);
  };
  const show = () => {
    lastTopAt = performance.now();
    clearTimeout(hideTimer); hideTimer = null;
    setPeek(true);
  };
  const considerHide = () => {
    if (!visible) return;
    if (performance.now() - shownAt < 1200) return;            // 最短驻留 1.2s
    if (performance.now() - lastTopAt < 400) return;           // 热区活动刚停止，等一等
    clearTimeout(hideTimer); hideTimer = null;
    setPeek(false);
  };
  const scheduleHide = () => {
    if (hideTimer) return;
    hideTimer = setTimeout(() => { hideTimer = null; considerHide(); }, 300);
  };
  const hoveringTopbar = (e) => !!(e.target.closest && (e.target.closest('#np-topbar') || e.target.closest('.np-viz-menu')));

  let suppressBottomUntil = 0;
  const setPeekBottom = (on) => layer.classList.toggle('peek-bottom', on);
  // 封面列控制区的热区：aside 的矩形向外扩 40px（鼠标靠近封面/文字就浮现）
  // 底部控制栏热区：鼠标进入窗口底部 110px 带内，或已在栏上
  const inCoverZone = (e) => {
    if (e.target.closest && e.target.closest('#np-bottombar')) return true;
    return e.clientY >= innerHeight - 110;
  };
  window.addEventListener('mousemove', (e) => {
    if (!isNowOpen()) return;
    // ── 封面列控制区 ──
    if (performance.now() >= suppressBottomUntil) {
      setPeekBottom(inCoverZone(e));
    }
    // ── 顶部操作栏 ──
    if (hoveringTopbar(e) || e.clientY <= 72) { show(); return; }
    if (e.clientY <= 140) { lastTopAt = performance.now(); return; }  // 过渡带：刷新活动时间
    scheduleHide();                                                    // 远端：安排隐藏（会再校验条件）
  }, { passive: true });
  document.addEventListener('mouseleave', () => setPeekBottom(false));
  document.addEventListener('limus:now-opened', () => {
    setPeekBottom(false);
    // 刚打开时鼠标可能恰好停在底部（刚点了播放坞），延迟到下一次 mousemove 再判定
    suppressBottomUntil = performance.now() + 600;
  });

  document.addEventListener('mouseleave', () => {
    const menu = $('np-viz-menu');
    if (menu && !menu.hidden) return;
    lastTopAt = 0;               // 离开窗口：跳过最短驻留，立即允许隐藏
    scheduleHide();
  });

  // 打开沉浸层 / 关闭可视化时重置
  document.addEventListener('limus:now-opened', () => { visible = false; shownAt = 0; });
})();

$('np-win-min')?.addEventListener('click', () => api.appWindow.minimize());
$('np-win-max')?.addEventListener('click', () => api.appWindow.toggleMaximize());
$('np-win-close')?.addEventListener('click', () => api.appWindow.close());

// 迷你浏览器（内置 webview）已移除：打开 B 站一律走系统默认浏览器

// ---------------------------------------------------------------------------
// 变更音源：为一首已在队列里的歌重新挑 B 站视频（复用二级列表的渲染）
// ---------------------------------------------------------------------------
async function openSourcePicker(song) {
  state.pickerSong = song;        // 只记录"这次在给谁换音源"
  goView('search');
  const songName = song.name || song.title || '';
  const songArtist = song.artist || song.artistText || '';
  loadingTip(`正在为「${songName}」查找音源…`);
  const res = await api.sourceSearch({ name: songName, artist: songArtist });
  if (!res.ok) { toast('搜索失败：' + (res.error || '')); return; }
  state.videos = rankMusicResults(res.data || [], {
    filter: state.musicOnly,
    targetSec: song.durationSec || song.duration || 0,
  });
  renderSourceResults({ picker: true, song });
  resetListCursor();
  focusPane('content');
}

/** picker 模式下选中某个视频：并入这首歌的音源并立刻切换播放 */
async function applyNewSource(song, v) {
  const track = makeTrackFromSong(song, v);
  song.addSource(track);
  const idx = song.sources.findIndex((x) => x.bvid === track.bvid);
  if (idx >= 0) song.switchSource(idx);
  const qIdx = state.queue.indexOf(song);
  if (qIdx >= 0) {
    state.index = qIdx;
    updatePlaylistView();
    saveQueue();
  }
  toast(`已切换音源：${v.title.slice(0, 18)}`);
  await startTrack(song);
}

// ---------------------------------------------------------------------------
// 设置视图
// ---------------------------------------------------------------------------
/** 设置页回填（新结构去掉了手动 SESSDATA 输入，字段缺失时跳过） */
$('cfg-theme')?.addEventListener('change', (e) => applyTheme(e.target.value, true));

function fillSettings() {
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
  config = await api.setConfig(patch);
  updateLoginBadge();
  toast(config.hasSession ? '已保存 · 音质/歌词源在下一首生效' : '设置已保存 · 音质/歌词源在下一首生效');
});

/** 设置页账号区渲染（徽标 / 昵称 / 头像 / 按钮） */
function renderAccount(info = {}) {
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

function updateLoginBadge() { renderAccount({ loggedIn: !!config.hasSession }); }

// 登录窗口里登录成功后，主进程会把登录态推过来
api.onLoginState(async (state) => {
  try { config = await api.getConfig(); } catch { /* 忽略 */ }
  renderAccount(state && state.loggedIn !== undefined ? state : { loggedIn: !!config.hasSession });
  if (state && state.toast) {
    toast(state.loggedIn ? `已登录：${state.uname || 'B 站账号'}` : '已退出登录');
  }
});

async function refreshLoginState() {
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
  config = { ...config, hasSession: false };
  renderAccount({ loggedIn: false });
  toast('已退出登录');
});

// ---------------------------------------------------------------------------
// 播放中页面渲染 + 右键菜单
// ---------------------------------------------------------------------------
/** 把当前曲目画到「播放中」页面 */
function refreshSourceBtn(track) {
  const btn = $('src-btn');
  if (!btn) return;
  // 显式传当前歌，不要用 state.queue[state.index]：
  // 后者在 startTrack 的不同阶段指向不同对象，会把「上一首」绑进按钮闭包
  const song = track || state.queue[state.index] || null;
  // 入队之后传进来的才是合并好的 Song；用它覆盖 currentSong，
  // 否则 paintNowPlaying 在 startTrack 开头记下的还是原始视频对象
  if (song) state.currentSong = song;
  const n = song?.sources ? song.sources.length : 1;
  btn.textContent = n > 1 ? `音源 ${(song.activeSource || 0) + 1}/${n}` : '音源';
  btn.disabled = !song;
  // 点击时再取一次：闭包里的 song 可能是上一次播放的（切歌/入队时序）
  btn.onclick = (e) => {
    e.stopPropagation();
    const cur = state.currentSong || song;
    if (cur) openSourcePicker(cur);
  };
}

// 「正在播放」的标题/歌手：永久选中态 —— 它们始终是"当前焦点"，文字应当完整展示
let tbNowTitle = null;
let tbNowArtist = null;
let tbNpTitle = null;
let tbNpArtist = null;

function initNowTextBoxes() {
  const mount = (hostId, opts) => {
    const host = $(hostId);
    if (!host) return null;
    host.innerHTML = '';
    const tb = new TextBox({ ...opts, selected: true });
    tb.appendTo(host);
    return tb;
  };
  tbNowTitle = mount('track-title', { text: '—', fontSize: 17 });
  tbNowArtist = mount('track-artist', { text: '—', fontSize: 12.5 });
  tbNpTitle = mount('np-title', { text: '—', fontSize: 17 });
  tbNpArtist = mount('np-artist', { text: '', fontSize: 13 });
}

function setNowText(title, artist) {
  tbNowTitle?.setText(title || '—');
  tbNowArtist?.setText(artist || '—');
  tbNpTitle?.setText(title || '—');
  tbNpArtist?.setText(artist || '');
}

function paintNowPlaying(track) {
  if (track) state.currentSong = track;   // 播放链路唯一可靠的最新值

  if (track) setStatusBar(track.title + ' — ' + (track.artistText || ''));
  if (!track) return;
  applyCoverImg($('np-cover'), track);
  // 环境光：新拟物主题用纯色光晕（不再把封面图铺到背景层，
  // 那样会在浅色主题下整屏都是放大的专辑图）
  const glow = $('np-glow');
  if (glow) glow.style.backgroundImage = '';
  $('np-title').textContent = track.title || '未播放';
  $('np-artist').textContent = track.artistText || '';
  const badges = [];
  if (track.confidence === 'high') badges.push('<span class="badge high">已匹配</span>');
  else if (track.confidence === 'low') badges.push('<span class="badge low">低置信匹配</span>');
  else badges.push('<span class="badge raw">未匹配</span>');
  if (track.musicScore != null) badges.push(`<span class="badge ${track.musicScore >= 7 ? 'rel-high' : track.musicScore >= 4 ? 'rel-mid' : 'rel-low'}">♪ ${track.musicScore}</span>`);
  if (track.qualityId) badges.push(`<span class="badge badge-dim">${qualityLabel(track.qualityId)}</span>`);
  $('np-badges').innerHTML = badges.join('');
}

function qualityLabel(id) {
  return ({ 30280: 'FLAC', 30232: 'AAC 192k', 30216: 'AAC 64k', 30250: '杜比', 30251: '杜比' })[id] || '音频';
}

/** 当前曲目的 B 站链接 */
function currentBiliUrl(track) {
  return track && track.bvid ? `https://www.bilibili.com/video/${track.bvid}` : '';
}

async function copyText(text) {
  if (!text) return toast('没有可复制的内容');
  try {
    await api.copyText(text);
    toast('已复制');
  } catch { toast('复制失败'); }
}

async function openExternal(url) {
  if (!url) return toast('没有可打开的链接');
  try { await api.openExternal(url); } catch { toast('打开失败'); }
}

// ---- 通用右键菜单 ----
let menuOpen = false;

function hideContextMenu() {
  const menu = $('context-menu');
  if (menu) menu.classList.add('hidden');
  menuOpen = false;
}

/**
 * @param {number} x clientX
 * @param {number} y clientY
 * @param {Array<{label?: string, icon?: string, action?: Function, danger?: boolean, sep?: boolean}>} items
 */
function showContextMenu(x, y, items) {
  const menu = $('context-menu');
  menu.innerHTML = '';
  for (const it of items) {
    if (it.sep) { menu.insertAdjacentHTML('beforeend', '<div class="menu-sep"></div>'); continue; }
    const el = document.createElement('div');
    el.className = 'menu-item' + (it.danger ? ' danger' : '');
    el.innerHTML = `${it.icon ? `<svg class="icon"><use href="#${it.icon}"/></svg>` : ''}<span>${esc(it.label)}</span>${it.shortcut ? `<span class="menu-shortcut">${esc(it.shortcut)}</span>` : ''}`;
    el.addEventListener('click', async () => { hideContextMenu(); try { await it.action?.(); } catch (e) { toast(e.message || '操作失败'); } });
    menu.appendChild(el);
  }
  menu.classList.remove('hidden');
  menuOpen = true;
  // 贴边翻转，避免超出窗口
  const rect = menu.getBoundingClientRect();
  const px = Math.min(x, window.innerWidth - rect.width - 8);
  const py = Math.min(y, window.innerHeight - rect.height - 8);
  menu.style.left = Math.max(6, px) + 'px';
  menu.style.top = Math.max(6, py) + 'px';
}

/** 曲目行的菜单项 */
function trackMenuItems(track, opts = {}) {
  const items = [
    { label: '立即播放', icon: 'i-play', action: () => startTrack(track) },
    { label: '下一首播放', icon: 'i-queue', action: () => queueNext(track) },
  ];
  if (opts.queueIndex != null) {
    items.push({ sep: true }, { label: '从播放列表移除', icon: 'i-trash', danger: true, action: () => removeFromQueue(opts.queueIndex) });
  }
  const faved = isLocalFav(track.bvid);
  items.push(
    { sep: true },
    { label: faved ? '取消本地收藏' : '收藏到本地', icon: 'i-heart', action: () => toggleLocalFav(track) },
    { label: '复制歌名', icon: 'i-copy', action: () => copyText(track.title) },
    { label: '复制 B 站链接', icon: 'i-link', action: () => copyText(currentBiliUrl(track)) },
    { label: '在浏览器打开', icon: 'i-external', action: () => openExternal(currentBiliUrl(track)) },
  );
  return items;
}

/** 插到当前曲目之后播放（按 bvid 去重，避免同一视频重复入队） */
// ---------------------------------------------------------------------------
// 侧边队列抽屉
// ---------------------------------------------------------------------------
function renderQueueDrawer() {
  const listEl = $('qd-list');
  if (!listEl) return;
  $('qd-count').textContent = `${state.index + 1}/${state.queue.length}`;
  if (!state.queue.length) {
    listEl.innerHTML = '<div class="empty-tip">队列是空的</div>';
    return;
  }
  const queueList = new List({
    container: listEl,
    renderItem: (song, i) => {
      const row = document.createElement('div');
      row.className = 'qd-row';
      row.dataset.i = String(i);

      const img = document.createElement('img');
      img.className = 'qd-cover';
      img.alt = '';
      img.src = song.coverNet || song.coverBili || '';
      img.onerror = () => { img.style.visibility = 'hidden'; };
      row.appendChild(img);

      const main = document.createElement('div');
      main.className = 'qd-main';
      new TextBox({ text: song.title, fontSize: 13, className: 'qd-title' }).appendTo(main);
      const n = song.sources ? song.sources.length : 1;
      new TextBox({
        text: `${song.artistText || ''}${n > 1 ? ` · ${n} 个音源` : ''}`,
        fontSize: 11,
        className: 'qd-sub',
      }).appendTo(main);
      row.appendChild(main);

      row.insertAdjacentHTML('beforeend', `
        <span class="qd-dur">${fmtTime(song.duration || 0)}</span>
        <button class="qd-src" title="变更音源"><svg class="icon"><use href="#i-search"/></svg></button>
        <button class="qd-remove" title="移除"><svg class="icon"><use href="#i-close"/></svg></button>`);

      row.querySelector('.qd-src').addEventListener('click', (e) => {
        e.stopPropagation();
        openSourcePicker(song);
      });
      row.querySelector('.qd-remove').addEventListener('click', (e) => {
        e.stopPropagation();
        removeFromQueue(i);
        renderQueueDrawer();
      });
      return row;
    },
    onActivate: (song) => {
      const i = state.queue.indexOf(song);
      if (i >= 0) { state.index = i; startTrack(song); }
      toggleQueueDrawer(false);
    },
    onContextMenu: (song, i, e) => {
      showContextMenu(e.clientX, e.clientY, [
        { label: '变更音源', icon: 'i-search', action: () => openSourcePicker(song) },
        { label: '从此队列移除', icon: 'i-close', danger: true, action: () => { removeFromQueue(i); renderQueueDrawer(); } },
      ]);
    },
  });
  queueList.setItems(state.queue);
  queueList.setActive(state.index);
  state.queueList = queueList;
}

function toggleQueueDrawer(force) {
  const d = $('queue-drawer');
  if (!d) return;
  const open = force ?? !d.classList.contains('open');
  if (open) renderQueueDrawer();
  d.classList.toggle('open', open);
  d.setAttribute('aria-hidden', String(!open));
}

$('qd-close')?.addEventListener('click', () => toggleQueueDrawer(false));
// 队列抽屉的点击/右键已由 List 类接管
// 队列变化时若抽屉开着就刷新
const _origRemoveFromQueue = removeFromQueue;
// 点击抽屉外部关闭
document.addEventListener('click', (e) => {
  const d = $('queue-drawer');
  if (!d || !d.classList.contains('open')) return;
  if (e.target.closest('#queue-drawer, #queue-line, #dock-expand')) return;
  toggleQueueDrawer(false);
});

function queueNext(track) {
  const exists = state.queue.findIndex((t) => t.bvid === track.bvid);
  if (exists >= 0) state.queue.splice(exists, 1);
  // 移除位置在当前之前时索引要回退
  if (exists >= 0 && exists <= state.index) state.index = Math.max(0, state.index - 1);
  const insertAt = Math.min(state.queue.length, state.index + 1);
  state.queue.splice(insertAt, 0, track);
  updatePlaylistView();
  saveQueue();
  toast('已加入下一首');
}

/** 从队列移除（当前播放项移除后自动播放下一个） */
function removeFromQueue(i) {
  if (i < 0 || i >= state.queue.length) return;
  const wasCurrent = i === state.index;
  state.queue.splice(i, 1);
  if (state.queue.length === 0) {
    state.index = -1;
    source.pause();
  } else if (i < state.index) {
    state.index--;
  } else if (wasCurrent) {
    state.index = Math.min(i, state.queue.length - 1);
    playIndex(state.index);
  }
  updatePlaylistView();
  saveQueue();
}

// ---- 菜单事件绑定（委托到 document）----
document.addEventListener('contextmenu', (e) => {
  const row = e.target.closest('.result-row');
  if (row) {
    e.preventDefault();
    const inQueue = row.dataset.queueIndex != null;
    const track = inQueue
      ? state.queue[Number(row.dataset.queueIndex)]
      : state.results.find(r => r.bvid === row.dataset.bvid);
    if (!track) return;
    const t = inQueue ? track : makeTrackFromSearch(track);
    showContextMenu(e.clientX, e.clientY, trackMenuItems(t, { queueIndex: inQueue ? Number(row.dataset.queueIndex) : null }));
    return;
  }
  const songRow = e.target.closest('.song-row');
  if (songRow && state.songs.length) {
    e.preventDefault();
    const idx = [...document.querySelectorAll('.song-row')].indexOf(songRow);
    const song = state.songs[idx];
    if (!song) return;
    showContextMenu(e.clientX, e.clientY, [
      { label: '在 B 站找音源', icon: 'i-search', action: () => openSongSources(song) },
      { sep: true },
      { label: '复制歌名', icon: 'i-copy', action: () => copyText(`${song.name} ${song.artist}`) },
    ]);
    return;
  }
  if (e.target.closest('#dock')) {
    e.preventDefault();
    const track = state.queue[state.index];
    if (!track) return;
    showContextMenu(e.clientX, e.clientY, [
      { label: '打开播放视图', icon: 'i-disc', action: () => openNow() },
      { label: '下一首播放', icon: 'i-queue', action: () => queueNext(track) },
      { sep: true },
      { label: '复制歌名', icon: 'i-copy', action: () => copyText(track.title) },
      { label: '复制 B 站链接', icon: 'i-link', action: () => copyText(currentBiliUrl(track)) },
      { label: '在浏览器打开', icon: 'i-external', action: () => openExternal(currentBiliUrl(track)) },
    ]);
  }
});
document.addEventListener('click', (e) => { if (menuOpen && !e.target.closest('#context-menu')) hideContextMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideContextMenu(); });
window.addEventListener('blur', hideContextMenu);
$('content')?.addEventListener('scroll', hideContextMenu, { passive: true });

// 播放中页面的两个动作按钮
$('np-open-bili')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  openExternal(currentBiliUrl(task));
});
$('np-copy-bili')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  copyText(currentBiliUrl(task));
});
$('np-fav')?.addEventListener('click', () => {
  const task = state.queue[state.index];
  if (task) toggleLocalFav(task);
});

// ---------------------------------------------------------------------------
// 事件绑定与初始化
// ---------------------------------------------------------------------------
function goView(name) {
  closeNow();
  switchView(name);
  if (name === 'favs') loadFavsView();
  if (name === 'playlist') updatePlaylistView();
}

document.querySelectorAll('.rail-btn').forEach((b) =>
  b.addEventListener('click', () => goView(b.dataset.view)));

// 沉浸层：收起按钮 / 点击空白处 / Esc
$('np-close')?.addEventListener('click', closeNow);
$('search-btn').addEventListener('click', () => doSearch());   // 不能直接传 doSearch：会把 MouseEvent 当关键词

// 搜索模式切换（平台两级 / B站直搜）
document.querySelectorAll('#search-mode button').forEach((b) => {
  b.addEventListener('click', () => {
    state.mode = b.dataset.mode;
    document.querySelectorAll('#search-mode button').forEach((x) => {
      const on = x === b;
      x.classList.toggle('active', on);
      x.setAttribute('aria-selected', String(on));
    });
    // 有当前关键词就直接按新模式重搜
    const kw = $('search-input').value.trim();
    if (kw) doSearch();
  });
});
$('search-input').addEventListener('keydown', (e) => {
  if (e.key !== 'Enter') return;
  e.preventDefault();
  e.stopPropagation();        // 必须拦住冒泡：否则 document 的键盘树会把这次 Enter 当成「激活列表第一项」直接开播
  // 回车即离开输入框进入选择阶段：焦点交给内容区，↑↓ 直接选结果
  const keyword = $('search-input').value.trim();
  $('search-input').blur();
  resetListCursor();
  focusPane('content');
  if (keyword) doSearch(keyword);
});

// ---------------------------------------------------------------------------
// 键盘操作树 v2
//
//  应用
//  ├─ 区域层（有空间位置，用 Alt+方向 按邻接表移动，不是轮转遍历）
//  │    [导航] [内容] [播放]
//  │           [频谱] [队列]
//  └─ 元素层（只在当前区域内，区域内天然有一个光标）
//
//  区域层移动：Alt+←/→/↑/↓
//  元素层移动：↑↓ 纵向列表 / ←→ 横向控件
//  激活下钻　：ENTER
//  退回上层　：ESC（区域内 → 区域层；区域层 ESC → 收起浮层）
// ---------------------------------------------------------------------------
const PANE_ORDER = ['nav', 'content', 'now', 'queue'];
const PANE_SEL = { nav: '#rail', content: '#content', now: '#now-pane', queue: '#queue-pane' };
const NAV_VIEWS = ['search', 'favs', 'playlist', 'settings'];
const PANE_NAMES = { nav: '导航', content: '内容', now: '播放', queue: '队列' };

// 区域的空间邻接：移动是"朝某个方向去"，不是"轮到下一个"
const PANE_NEIGHBORS = {
  nav:     { left: null,      right: 'content', up: null,       down: null },
  content: { left: 'nav',     right: 'now',     up: null,       down: 'queue' },
  now:     { left: 'content', right: null,      up: null,       down: 'queue' },
  queue:   { left: 'content', right: 'now',     up: 'content',  down: null },
};

// 每个区在元素层的可用键（状态栏做上下文提示）
const PANE_HINTS = {
  nav:     '↑↓ 视图   ENTER 进入',
  content: '↑↓ 选行   ENTER 播放   ← 回导航   ESC 升层',
  now:     'ENTER 进入沉浸式   ←→ 切歌   ↑↓ 音量   ESC 升层',
  queue:   'ENTER 打开队列   ← 回播放   ESC 升层',
};

let paneIdx = 0;
let navIdx = 0;
let rowIdx = 0;

function currentRows() {
  return [...document.querySelectorAll(`#view-${state.view} .result-row, #view-${state.view} .song-row`)];
}

/**
 * 跑马灯：只在「键盘光标行」和「正在播放行」上启用，且仅当副标题真的溢出。
 * 其余行保持省略号——否则满屏都在动，没法看。
 */
function updateMarquee() {
  currentRows().forEach((row) => {
    const el = row.querySelector('.result-up, .song-sub');
    if (!el) return;
    const hot = row.classList.contains('kb-sel') || row.classList.contains('playing');
    el.classList.remove('marquee');
    el.style.removeProperty('--md');
    if (!hot) return;
    const overflow = el.scrollWidth - el.clientWidth;
    if (overflow > 6) {
      el.style.setProperty('--md', `-${overflow + 8}px`);
      el.classList.add('marquee');
    }
  });
}

function paintFocus() {
  const name = PANE_ORDER[paneIdx];
  state.focusPane = name;
  Object.entries(PANE_SEL).forEach(([k, sel]) => {
    document.querySelector(sel)?.classList.toggle('focused', k === name);
  });
  // 导航没有第二个光标：键盘移动直接改 .active，避免两个标记打架
  document.querySelectorAll('.rail-btn').forEach((b, i) => {
    b.classList.toggle('active', name === 'nav' && i === navIdx);
  });
  // 列表选中框由 List 负责；只有内容区拿到焦点时才显示
  const list = state.currentList;
  if (list) {
    list.container.classList.toggle('focused', name === 'content');
    rowIdx = list.selectedIndex;
  }
  updateStatusBar(name);
}

function updateStatusBar(name) {
  // 左块：当前区域的可用键（键盘上下文）
  const el = $('sb-pane');
  if (el) el.textContent = `${PANE_NAMES[name]} · ${PANE_HINTS[name]}`;
}

function focusPane(name) {
  const i = PANE_ORDER.indexOf(name);
  if (i >= 0) { paneIdx = i; paintFocus(); }
}

function resetListCursor() {
  rowIdx = 0;
  state.currentList?.setSelected(0, { scroll: false });
  paintFocus();
}

function neighbor(dir) {
  const cur = PANE_ORDER[paneIdx];
  const next = PANE_NEIGHBORS[cur]?.[dir];
  if (next) focusPane(next);
}

document.addEventListener('keydown', (e) => {
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName || '');
  if (typing) {
    if (e.key === 'Escape') { document.activeElement.blur(); e.preventDefault(); }
    return;
  }

  const pane = PANE_ORDER[paneIdx];

  // ---- 区域层：Alt + 方向（按空间邻接移动）----
  if (e.altKey && ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) {
    e.preventDefault();
    neighbor({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' }[e.key]);
    return;
  }

  // ---- 全局 ----
  if (e.key === '/') { e.preventDefault(); $('search-input').focus(); return; }
  if (e.code === 'Space') { e.preventDefault(); $('btn-play').click(); return; }
  if (e.key === 'Escape') {
    // 逐层收起：**从最上层往下**收，可视化和队列抽屉都叠在沉浸层之上
    if (document.querySelector('.viz-full.open')) { closeViz(); return; }
    if (document.querySelector('#queue-drawer.open')) { toggleQueueDrawer(false); return; }
    if (document.querySelector('#now-layer.open')) { closeNow(); return; }
    if (pane !== 'nav') { focusPane('nav'); return; }
    return;
  }

  const rows = currentRows();

  // ---- 元素层：导航 ----
  if (pane === 'nav') {
    if (e.key === 'ArrowDown') { e.preventDefault(); navIdx = Math.min(NAV_VIEWS.length - 1, navIdx + 1); paintFocus(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); navIdx = Math.max(0, navIdx - 1); paintFocus(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      goView(NAV_VIEWS[navIdx]);      // 切换视图并下钻
      resetListCursor();
      focusPane('content');
    }
    return;
  }

  // ---- 元素层：内容列表（统一交给 List 类）----
  if (pane === 'content') {
    const list = state.currentList;
    if (!list) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); list.move(1); rowIdx = list.selectedIndex; }
    else if (e.key === 'ArrowUp') { e.preventDefault(); list.move(-1); rowIdx = list.selectedIndex; }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focusPane('nav'); }   // 退回导航（上级）
    else if (e.key === 'Enter') { e.preventDefault(); list.activate(); }
    return;
  }

  // ---- 元素层：播放 ----
  if (pane === 'now') {
    if (e.key === 'ArrowLeft') { e.preventDefault(); $('btn-prev').click(); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); $('btn-next').click(); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      // ENTER 进沉浸式（SPACE 已经是全局播放暂停，这里不重复）
      // 已经身处沉浸层时，ENTER 退回播放暂停
      if (document.querySelector('#now-layer.open')) $('btn-play').click();
      else openNow();
    }
    else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const el = $('volume');
      if (!el) return;
      const next = Math.max(0, Math.min(100, Number(el.value) + (e.key === 'ArrowUp' ? 5 : -5)));
      el.value = String(next);
      source.setVolume(next / 100);
    }
    return;
  }

  // ---- 元素层：队列 ----
  if (pane === 'queue') {
    if (e.key === 'Enter') { e.preventDefault(); toggleQueueDrawer(true); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focusPane('content'); }
    return;
  }
});

function scrollToRow(row) {
  if (!row) return;
  const box = document.querySelector('#content > .pane-body');
  if (!box) return;
  const r = row.getBoundingClientRect();
  const b = box.getBoundingClientRect();
  if (r.top < b.top + 4) box.scrollTop -= (b.top + 4 - r.top);
  else if (r.bottom > b.bottom - 4) box.scrollTop += (r.bottom - (b.bottom - 4));
}

// 无边框窗口：自绘标题栏按钮 + 双击顶栏最大化
$('win-min')?.addEventListener('click', () => api.appWindow.minimize());
$('win-max')?.addEventListener('click', () => api.appWindow.toggleMaximize());
$('win-close')?.addEventListener('click', () => api.appWindow.close());
$('topbar')?.addEventListener('dblclick', (e) => {
  // 双击空白区域切换最大化（控件上不触发）
  if (e.target.closest('button, input, label, .segmented, .win-controls')) return;
  api.appWindow.toggleMaximize();
});
// 沉浸层：双击顶部拖动带切换最大化（与主界面同一套兜底逻辑；
// Windows 把 app-region:drag 当非客户区，系统级双击不会触发，需自己处理）
(() => {
  // 拖动/双击挂在顶栏本身（它 z 更高压在拖动带上面），拖动带只做兜底
  const targets = [document.querySelector('#np-topbar'), document.querySelector('.np-drag-strip')].filter(Boolean);
  if (!targets.length || !api.appWindow?.dragStart) return;
  const bind = (el) => {
    let dragging = false, sx = 0, sy = 0, moved = false;
    const onMove = (ev) => {
      if (!dragging) return;
      const dx = ev.screenX - sx, dy = ev.screenY - sy;
      if (Math.abs(dx) + Math.abs(dy) > 3) moved = true;
      if (moved) api.appWindow.dragMove(dx, dy);
    };
    const onUp = () => {
      dragging = false;
      api.appWindow.dragEnd();
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    el.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, .np-viz-menu, .viz-menu-wrap')) return;
      e.preventDefault();
      dragging = true; moved = false; sx = e.screenX; sy = e.screenY;
      api.appWindow.dragStart({});
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
    el.addEventListener('dblclick', (e) => {
      if (e.target.closest('button, .np-viz-menu, .viz-menu-wrap')) return;
      api.appWindow.toggleMaximize();
    });
  };
  targets.forEach(bind);
})();

api.appWindow?.onState?.((st) => {
  // 最大化时外壳圆角归零（否则四角会露出桌面）
  document.body.classList.toggle('is-maximized', !!st.maximized);
  const btn = $('win-max');
  if (!btn) return;
  btn.title = st.maximized ? '还原' : '最大化';
  btn.innerHTML = st.maximized
    ? '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2" y="4" width="6" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/><path d="M4 4V3a1 1 0 011-1h4a1 1 0 011 1v4a1 1 0 01-1 1H9" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>'
    : '<svg viewBox="0 0 12 12" width="12" height="12"><rect x="2.5" y="2.5" width="7" height="7" rx="1" fill="none" stroke="currentColor" stroke-width="1.2"/></svg>';
});

(async function init() {
  config = await api.getConfig();
  document.querySelectorAll('#search-mode button').forEach((x) =>
    x.classList.toggle('active', x.dataset.mode === state.mode));
  fillSettings();
  renderAccount({ loggedIn: !!config.hasSession });
  refreshLoginState();
  state.localFavs = (await api.localFavs.list().catch(() => [])) || [];
  restoreQueue();
  initNowTextBoxes();
  refreshSourceBtn(state.queue[state.index] || null);
  api.appWindow?.isMaximized?.().then((m) => document.body.classList.toggle('is-maximized', !!m)).catch(() => {});
  switchView('search');
  paintFocus();
  startSpec();
  updateQueueLine();
  bindPaletteButton();
  $('view-search').innerHTML = '<div class="empty-tip">输入关键词开始搜索</div>';
})();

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
  };
}
