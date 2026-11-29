/**
 * playback/track.js — 一首歌的播放流程：入队、后台正规化、歌词、正在播放面板与沉浸层的文字。
 */
import { matchMusic } from '../bilibili/matcher.js';
import { rankMusicResults } from '../bilibili/relevance.js';
import { parseTitle } from '../bilibili/title-parser.js';
import { $, applyCoverImg, esc, setStatusBar, toast } from '../core/dom.js';
import { api, config, state } from '../core/store.js';
import { LyricsEngine } from '../lyrics-engine.js';
import { Song } from '../model/song.js';
import { TextBox } from '../ui/text-box.js';
import { refreshNpFavBtn } from '../views/library.js';
import { updatePlaylistView } from '../views/playlist.js';
import { markPlayingRow } from '../views/search.js';
import { setPlayBtn, source } from './player.js';
import { dedupeQueue, openSourcePicker, saveQueue } from './queue.js';

/** 由「平台歌曲 + B站音源」构造曲目：元数据以平台为准（跳过解析/匹配） */
export function makeTrackFromSong(song, video) {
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

/**
 * 给一首还没有音源的歌找一个 B 站视频：用歌名 + 歌手搜，按「与曲目时长的吻合度」挑最优的一个。
 * @returns 找到的音源对象；没找到返回 null
 */
async function ensureSource(song) {
  const res = await api.sourceSearch({ name: song.title, artist: song.artistText }).catch(() => ({ ok: false }));
  const videos = res && res.ok
    ? rankMusicResults(res.data || [], { filter: state.musicOnly, targetSec: song.durationSec || song.duration || 0 })
    : [];
  if (!videos.length) return null;
  song.sources = song.sources.filter((s) => s && s.bvid);   // 去掉不是视频的占位
  // 不能把搜索结果直接挂上去：它身上带着「未匹配」的标记（canonical / confidence），
  // 同步到歌曲上之后播放流程会以为这首歌没被平台定名，再跑一遍标题匹配，把歌名换成别的版本。
  // 用 makeTrackFromSong 构造一个干净的音源：元数据仍以平台为准。
  const track = makeTrackFromSong({
    name: song.title, artist: song.artistText, cover: song.coverNet,
    album: song.album || song.albumText || '',
    durationSec: song.durationSec || song.duration || 0,
    source: song.songSource, id: song.netSongId || song.qqSongMid,
  }, videos[0]);
  song.addSource(track);
  song.switchSource(song.sources.length - 1);                // 平铺字段（bvid / cid / duration…）到 song 上
  saveQueue();
  return song.current;
}

/** 立即播放 + 后台正规化匹配 */
export async function startTrack(track) {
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
  // 已经是队列里那个对象（从队列/抽屉里重播）：直接就是它，不必再按 key 找。
  // key 在后台匹配后可能变（raw:… → qq:…），只按 key 找会找不到自己，当成新歌再插一条。
  const songKey = track instanceof Song ? track.key : Song.keyOf(track);
  let existingIdx = state.queue.indexOf(track);
  if (existingIdx < 0) existingIdx = state.queue.findIndex((t) => (t.key || Song.keyOf(t)) === songKey);
  if (existingIdx >= 0) {
    let song = state.queue[existingIdx];
    if (!(song instanceof Song)) {
      song = new Song(song);            // 旧数据升级
      state.queue[existingIdx] = song;
    }
    // 从队列 / 抽屉 / 平台歌单里重播时，传进来的就是队列里那个对象本身，不能把它自己当成音源再加一遍
    if (track !== song) song.addSource(track);              // 合并音源
    const idx = song.sources.findIndex((x) => x.bvid && x.bvid === track.bvid);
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
  // 通知各处「当前曲变了」（歌单内容页据此把正在播放的那一行标成反色；按 key 匹配，不依赖 bvid）
  document.dispatchEvent(new CustomEvent('limus:track-changed', { detail: { key: track.key || Song.keyOf(track) } }));

  // 平台歌单来的歌只有平台身份、没有 B 站视频：到这一步才去找音源（和二级音源列表同一套排序）
  if (track instanceof Song && !(track.current && track.current.bvid)) {
    toast(`正在为「${track.title}」找 B 站音源…`, 1600);
    const found = await ensureSource(track);
    if (token !== state.matchToken) return;            // 等音源的时候已经切到别的歌
    if (!found) {
      toast(`没找到「${track.title}」的 B 站音源`);
      setPlayBtn(false);
      return;
    }
    markPlayingRow(track.bvid);
    refreshSourceBtn(track);
  }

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
      // 有了平台身份就升级 key（raw:… → qq:… / netease:…），这样之后从平台搜到同一首能合并进来。
      // 升级后队列里可能已有同 key 的条目，合并掉。
      if (track instanceof Song && track.key !== Song.keyOf(track)) {
        track.key = Song.keyOf(track);
        if (dedupeQueue()) updatePlaylistView();
        saveQueue();                                             // 升级后的 key 落盘，重启才不会退回 raw
      }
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
export const CREDIT_HEAD_RE = /^(作词|作曲|编曲|制作|监制|混音|母带|录音|和声|合声|演唱|原唱|出品|发行|策划|统筹|吉他|贝斯|鼓|键盘|弦乐|音乐总监|出品人|版权|本歌曲|未经许可|专辑|isrc|op|sp|词|曲)\s*[:：]/i;

export const CREDIT_ANY_RE = /(作词|作曲|编曲|制作人|监制|混音|母带|录音|和声|合声|演唱|原唱|出品人|出品|发行|策划|统筹|吉他|贝斯|鼓手|键盘|弦乐|音乐总监|版权|isrc|op\/sp)[^\s:：]{0,6}\s*[:：]/i;

export function sanitizeLrc(lrc, track) {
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

export async function loadLyricsFor(track, token) {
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

export function setupLyrics() {
  state.lyricEngine = new LyricsEngine('');
  renderLyricsList([]);
  clearInterval(state.lyricTimer);
  // 每 200ms 跟随（整份歌词渲染 + 高亮滚动，而不是只有两行）
  state.lyricTimer = setInterval(() => {
    if (source.playing) syncLyric();
  }, 200);
}

function syncLyric(behavior = 'smooth') {
  if (state.lyricEngine?.lyrics.length) {
    highlightLyric(state.lyricEngine.getCurrentLyric(source.currentTime), behavior);
  }
}

$('audio').addEventListener('seeked', () => syncLyric('instant'));

/** 把整份歌词渲染成可滚动列表 */
export function renderLyricsList(lines) {
  const box = $('lyrics-scroll');
  if (!box) return;
  state.lyricIndex = -1;
  if (!lines || !lines.length) {
    box.innerHTML = '<div class="lyric-line active">— 暂无歌词 —</div>';
    box.scrollTo({ top: 0, behavior: 'instant' });
    return;
  }
  box.innerHTML = lines.map((l, i) =>
    `<div class="lyric-line" data-i="${i}">${esc(l.text || '♪')}</div>`).join('');
  box.scrollTo({ top: 0, behavior: 'instant' });
  syncLyric('instant');
}

/** 高亮当前行并把它滚到中间 */
export function highlightLyric(idx, behavior = 'smooth') {
  const box = $('lyrics-scroll');
  if (!box) return;
  const rows = box.querySelectorAll('.lyric-line');
  if (!rows.length) return;
  const i = Math.max(0, Math.min(rows.length - 1, idx));
  if (state.lyricIndex === i) {
    if (behavior === 'instant') centerLyric(behavior);
    return;
  }
  state.lyricIndex = i;
  rows.forEach((r, n) => {
    r.classList.toggle('active', n === i);
    r.classList.toggle('near', Math.abs(n - i) === 1);
  });
  centerLyric(behavior);
}

function centerLyric(behavior = 'instant') {
  const box = $('lyrics-scroll');
  const row = box.querySelector('.lyric-line.active');
  if (!row) return;
  const bounds = row.getBoundingClientRect();
  // 使用歌词滚动容器自己的坐标，避免把外层面板的位置加进滚动距离。
  const top = box.scrollTop + bounds.top - box.getBoundingClientRect().top
    + (bounds.height - box.clientHeight) / 2;
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) behavior = 'instant';
  box.scrollTo({ top, behavior });
}

new ResizeObserver(() => centerLyric()).observe($('lyrics-scroll'));
document.addEventListener('limus:now-opened', () => centerLyric());

// ---------------------------------------------------------------------------
// 播放中页面渲染 + 右键菜单
// ---------------------------------------------------------------------------
/** 把当前曲目画到「播放中」页面 */
export function refreshSourceBtn(track) {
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
export let tbNowTitle = null;

export let tbNowArtist = null;

export let tbNpTitle = null;

export let tbNpArtist = null;

export function initNowTextBoxes() {
  const mount = (hostId, opts) => {
    const host = $(hostId);
    if (!host) return null;
    host.innerHTML = '';
    const tb = new TextBox({ ...opts, selected: true });
    tb.appendTo(host);
    return tb;
  };
  tbNowTitle = mount('track-title', { text: '—', fontSize: 17 });
  tbNowArtist = mount('track-artist', { text: '—', fontSize: 12 });
  tbNpTitle = mount('np-title', { text: '—', fontSize: 17 });
  tbNpArtist = mount('np-artist', { text: '', fontSize: 13 });
}

export function setNowText(title, artist) {
  tbNowTitle?.setText(title || '—');
  tbNowArtist?.setText(artist || '—');
  tbNpTitle?.setText(title || '—');
  tbNpArtist?.setText(artist || '');
}

export function paintNowPlaying(track) {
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
  $('viz-track').textContent = [track.title, track.artistText].filter(Boolean).join(' · ');
  const badges = [];
  if (track.confidence === 'high') badges.push('<span class="badge high">已匹配</span>');
  else if (track.confidence === 'low') badges.push('<span class="badge low">低置信匹配</span>');
  else badges.push('<span class="badge raw">未匹配</span>');
  if (track.musicScore != null) badges.push(`<span class="badge ${track.musicScore >= 7 ? 'rel-high' : track.musicScore >= 4 ? 'rel-mid' : 'rel-low'}">♪ ${track.musicScore}</span>`);
  if (track.qualityId) badges.push(`<span class="badge badge-dim">${qualityLabel(track.qualityId)}</span>`);
  $('np-badges').innerHTML = badges.join('');
}

export function qualityLabel(id) {
  return ({ 30280: 'FLAC', 30232: 'AAC 192k', 30216: 'AAC 64k', 30250: '杜比', 30251: '杜比' })[id] || '音频';
}

/** 当前曲目的 B 站链接 */
export function currentBiliUrl(track) {
  return track && track.bvid ? `https://www.bilibili.com/video/${track.bvid}` : '';
}

export async function copyText(text) {
  if (!text) return toast('没有可复制的内容');
  try {
    await api.copyText(text);
    toast('已复制');
  } catch { toast('复制失败'); }
}

export async function openExternal(url) {
  if (!url) return toast('没有可打开的链接');
  try { await api.openExternal(url); } catch { toast('打开失败'); }
}
