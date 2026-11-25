/**
 * bilibili/matcher.js — 标题解析候选 → 音乐平台正规化匹配
 *
 * 思路（DESIGN.md §3）：B 站标题千奇百怪，但音源平台（网易云）的元数据是权威的。
 * 每个解析候选（歌名±歌手组合）去网易云 / QQ 搜索，用加权分裁决：
 *   - 名称归一化相似度              权重 0.40
 *   - 视频时长 vs 曲目时长           权重 0.40（强判别器；差 >90s 直接否决）
 *   - 歌手重合                      权重 0.20
 * 翻唱 / 伴奏 / live 等衍生版本扣 0.12；QQ 同分加 0.02。
 *
 * 综合分 ≥0.75 high；0.5~0.75 low；<0.5 none（用原始解析结果）。
 *
 * fetcher 解耦：{ netSearch(keyword) => [{name, artist, durationSec, cover}] }
 * 渲染层传 window.biliAPI 的包装，node 测试传 stub。
 */

import { normalizeName } from './title-parser.js';

// 简化编辑距离比例（名称短串适用，O(nm) 足够）
function _similarity(a, b) {
  a = normalizeName(a);
  b = normalizeName(b);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) return 0.9;   // 包含关系（副标题/后缀差异）
  const m = a.length, n = b.length;
  const prev = new Array(n + 1).fill(0).map((_, j) => j);
  const cur = new Array(n + 1).fill(0);
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    for (let j = 0; j <= n; j++) prev[j] = cur[j];
  }
  return 1 - prev[n] / Math.max(m, n);
}

function _artistOverlap(candArtist, songArtist) {
  if (!candArtist || !songArtist) return 0.25;   // 一侧缺失给中性分（不奖励不惩罚太狠）
  const candParts = String(candArtist).split(/[/、,，&]/).map(normalizeName).filter(Boolean);
  const songParts = String(songArtist).split(/[/、,，&]/).map(normalizeName).filter(Boolean);
  for (const c of candParts) {
    for (const s of songParts) {
      if (c === s || (c.length >= 2 && s.includes(c)) || (s.length >= 2 && c.includes(s))) return 1;
    }
  }
  return 0;
}

// 翻唱/伴奏/营销版标记：这类条目的元数据不是"原曲"，命中要降权
const DERIVED_RE = /(翻唱|cover|原唱是?|女声|男声|童声|独唱|合唱|对唱|伴奏|纯音乐|卡点|抖音|热播|片段|铃声|remix|dj|remake|慢摇|0\.8x|1\.2x|夜间|钢琴版|吉他版|古筝|二胡|live|演唱会|现场版)/i;

function _derivedPenalty(song) {
  return DERIVED_RE.test(song.name || '') || DERIVED_RE.test(song.artist || '') ? 0.12 : 0;
}

/**
 * 时长吻合度（用户反馈：歌曲长度是很强的依据）
 * 同一首歌的不同来源，时长差通常只有几秒到十几秒——差得多基本就不是同一版本。
 * 但 B 站视频可能带片头/片尾/MV 花絮，容差不能太死，所以分档给分而不是一刀切。
 */
function _durationScore(videoSec, songSec) {
  if (!videoSec || !songSec) return 0.4;         // 缺时长给中性分
  const diff = Math.abs(videoSec - songSec);
  if (diff <= 2) return 1.0;                     // 几乎同一版本
  if (diff <= 5) return 0.92;
  if (diff <= 10) return 0.80;
  if (diff <= 20) return 0.60;                   // 可能带少量片头片尾
  if (diff <= 35) return 0.35;
  if (diff <= 60) return 0.15;
  return 0;                                      // 差一分钟以上，基本不是同一首
}

/** 硬否决：两边都有时长且差得太远，直接排除（不给它靠文本相似度翻盘的机会） */
function _durationVeto(videoSec, songSec) {
  if (!videoSec || !songSec) return false;
  return Math.abs(videoSec - songSec) > 90;
}

/** 提速：三段权重时代长只占 0.25，现在提到 0.40（歌名 0.40 / 时长 0.40 / 歌手 0.20） */
const W_TITLE = 0.40;
const W_DURATION = 0.40;
const W_ARTIST = 0.20;

/**
 * @param {object} parsed  parseTitle() 的返回
 * @param {number} videoDurationSec 视频时长（秒）
 * @param {{ netSearch: Function }} fetcher
 * @returns {Promise<{ title, artist, coverNet, lrc: null, confidence: 'high'|'low'|'none',
 *                     source: 'netease'|'qq'|'raw', score: number }>}
 */
export async function matchMusic(parsed, videoDurationSec, fetcher) {
  const fallback = {
    title: parsed.title,
    artist: parsed.artists[0] || '',
    coverNet: '',
    lrc: null,
    confidence: 'none',
    source: 'raw',
    score: 0,
  };

  const cands = (parsed.candidates || []).slice(0, 4);
  if (!cands.length) return fallback;

  // 每个候选搜一次（去重关键词，netSearch 内部已限速）
  let best = null;
  const searched = new Set();
  for (const cand of cands) {
    const kw = cand.artist ? `${cand.title} ${cand.artist}` : cand.title;
    if (searched.has(kw) || !cand.title) continue;
    searched.add(kw);
    // 双引擎：网易云 + QQ（网易云版权缺口大——整个周杰伦曲库都不在）
    const results = await Promise.all([
      fetcher.netSearch ? fetcher.netSearch(kw).catch(() => []) : Promise.resolve([]),
      fetcher.qqSearch ? fetcher.qqSearch(kw).catch(() => []) : Promise.resolve([]),
    ]);
    for (const song of results.flat()) {
      // 时长差一个世纪的不可能是同一首歌，直接跳过（避免文本相似度误判）
      if (_durationVeto(videoDurationSec, song.durationSec)) continue;
      const sim = _similarity(cand.title, song.name);
      let score =
        sim * W_TITLE +
        _durationScore(videoDurationSec, song.durationSec) * W_DURATION +
        _artistOverlap(cand.artist, song.artist) * W_ARTIST;
      // 歌名完全一致（归一化后）时奖励：UP 主名不符不应否决精确曲名命中
      if (sim >= 1 && score < 0.8) score += 0.1;
      // 翻唱/伴奏/营销版降权；同分微弱领先时优先 QQ（官方曲库覆盖更全）
      const effScore = score - _derivedPenalty(song) + (song.source === 'qq' ? 0.02 : 0);
      if (!best || effScore > best.score) {
        best = {
          title: song.name,
          artist: song.artist,
          coverNet: song.cover || '',
          netSongId: song.source === 'qq' ? null : (song.id || null),
          qqSongMid: song.source === 'qq' ? song.id : null,
          songSource: song.source || 'netease',
          lrc: null,   // 歌词由调用方按需再取（net lyric / qq lyric 接口）
          confidence: effScore >= 0.75 ? 'high' : effScore >= 0.5 ? 'low' : 'none',
          source: song.source || 'netease',
          score: +score.toFixed(3),
        };
      }
    }
    // 已有高置信就不必再搜
    if (best && best.confidence === 'high') break;
  }

  if (!best || best.confidence === 'none') {
    return { ...fallback, score: best?.score || 0 };
  }
  return best;
}

// ── Node 单测入口（stub fetcher，验证打分逻辑）──
if (typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('matcher.js')) {
  const stub = {
    async netSearch(kw) {
      console.log('[search]', kw);
      if (kw.includes('晴天')) {
        return [
          { name: '晴天', artist: '周杰伦', durationSec: 269, cover: 'http://x/1.jpg' },
          { name: '晴天 (Live)', artist: '周杰伦', durationSec: 320, cover: '' },
        ];
      }
      if (kw.includes('我推')) {
        return [{ name: 'アイドル', artist: 'YOASOBI', durationSec: 153, cover: '' }];
      }
      return [];
    },
  };
  const { parseTitle } = await import('./title-parser.js');
  for (const [t, up, dur] of [
    ['【4K无损音质】周杰伦《晴天》官方MV', '周杰伦UP', 268],
    ['YOASOBI - アイドル / Idol (TV动画「我推的孩子」OP)', '', 154],
    ['随便什么乱七八糟标题 xyz', '路人', 999],
  ]) {
    const parsed = parseTitle(t, up);
    const r = await matchMusic(parsed, dur, stub);
    console.log(JSON.stringify(r));
  }
}
