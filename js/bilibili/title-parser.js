/**
 * bilibili/title-parser.js — B 站视频标题 → 歌名/歌手 结构化解析
 *
 * 设计原则（见 DESIGN.md §3）：解析只负责「产出候选」，不负责定案；
 * 最终正名交给 matcher.js 用音乐平台元数据 + 时长判别。
 *
 * 提取优先级：
 *   1. 《歌名》 书名号引用（最高置信）
 *   2. `A - B` 连字符结构（双解：歌手-歌名 / 歌名-歌手 都给候选）
 *   3. `A / B`、`feat.`、`cover by`、`翻唱` 等修饰
 *   4. 裸标题（剥噪后整体当一个候选）
 */

// 剥噪：方括号/括号内的典型非曲名标签
const NOISE_TAG_RE = /[\[【〔]\s*(?:4K|8K|1080[Pp]|720[Pp]|60fps|高清|超清|修复|MV|PV|现场|Live|LIVE|无损|Hi-?Res|歌词|lyrics?|字幕|纯享|官方|音源|高燃|催泪|卡点|混剪|Amv|AMV|翻唱|Cover|COVER|cover|自填|AI|ai|升调|降调|慢速|加速|sped\s*up|slowed|remix|REMIX|Remix|纯音乐|钢琴版|钢琴)(?:\s*版)?\s*[\]】〕]/g;
// 画质/时长残留（不在括号里的）
const NOISE_LOOSE_RE = /(?:^|[\s|丨·])[[(]?\s*(?:4K|8K|1080P|720P|60fps|Hi-?Res|无损音质)\s*[\])]?(?=[\s|丨·]|$)/g;
const BRACKET_RE = /[\[【〔]([^\]】〕]{1,30})[\]】〕]/g;
const BOOK_RE = /[《「『""]\s*([^《》「」『』""]{1,60}?)\s*[》」』""]/;
const SEP_SPLIT_RE = /\s*[|丨/／\\]\s*|\s+-\s+|－|—|–/;
const FEAT_RE = /\s*(?:feat\.?|ft\.?|featuring)\s+([^,，（(]+)/i;
const COVER_RE = /\s*(?:cover[:：]?|翻唱自?)\s*([^,，|丨]+)(?:\s*(?:原?唱|original)?)?/i;
const BY_RE = /(?:^|\s)[~～-]?\s*by[:：]?\s*([^,，|丨]+)/i;

/**
 * @param {string} title 视频标题
 * @param {string} [upName] UP主名（作为歌手候选兜底）
 * @returns {{ title: string, artists: string[], confidence: 'high'|'low'|'raw',
 *             rawTitle: string, candidates: Array<{title: string, artist?: string}> }}
 */
export function parseTitle(title, upName = '') {
  const rawTitle = title || '';
  let work = rawTitle;

  // 1) 剥噪：标签括号整体移除；剩余孤立的画质词也移除
  work = work
    .replace(BRACKET_RE, ' ')
    .replace(NOISE_TAG_RE, ' ')
    .replace(NOISE_LOOSE_RE, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!work) work = rawTitle.trim();

  const candidates = [];
  let confidence = 'raw';

  // 2) feat./cover/by 署名（书名号候选也要用到）
  let artistHint;
  const feat = work.match(FEAT_RE);
  const cover = work.match(COVER_RE);
  const by = work.match(BY_RE);
  if (feat) artistHint = feat[1].trim();
  else if (cover) artistHint = cover[1].trim();
  else if (by) artistHint = by[1].trim();

  // 3) 书名号引用 —— 最高置信
  const book = work.match(BOOK_RE);
  if (book && book[1]) {
    candidates.push({ title: book[1].trim(), artist: artistHint || upName || undefined });
    confidence = 'high';
  }

  // 4) 分隔符切分
  const segments = work
    .replace(FEAT_RE, ' ')
    .replace(COVER_RE, ' ')
    .replace(BY_RE, ' ')
    .replace(BOOK_RE, ' $1 ')           // 书名号内容展开成普通片段（保留为候选）
    .split(SEP_SPLIT_RE)
    .map(s => s.replace(/\s+/g, ' ').trim())
    .filter(s => s.length >= 2 && !/^[\d:.]+$/.test(s));   // 排除纯数字/时间残片

  if (segments.length >= 2) {
    // 双解：A-B → (A,歌手=显式署名/B)+A 与 (B,歌手=A) 都给候选，交给匹配阶段裁决
    candidates.push({ title: segments[0], artist: artistHint || segments[1] || undefined });
    candidates.push({ title: segments[1], artist: artistHint || segments[0] || upName || undefined });
    if (confidence !== 'high') confidence = 'low';
  } else if (segments.length === 1) {
    candidates.push({ title: segments[0], artist: artistHint || upName || undefined });
    if (confidence !== 'high') confidence = 'low';
  } else {
    // 全被剥光了 → 退回原始标题
    candidates.push({ title: work || rawTitle, artist: upName || undefined });
  }

  // 去重 + 排除明显不是歌名的候选（太长 / 含「合集」「混剪」等聚合词）
  const AGG_RE = /(合集|混剪|串烧|nonstop|non-stop|连播|top\s*\d+|盘点|歌单)/i;
  const seen = new Set();
  const finalCands = candidates.filter(c => {
    const key = c.title.toLowerCase();
    if (seen.has(key) || c.title.length > 60 || AGG_RE.test(c.title)) return false;
    seen.add(key);
    return true;
  });

  return {
    title: finalCands[0]?.title || work,
    artists: [...new Set([artistHint, upName].filter(Boolean))],
    confidence,
    rawTitle,
    candidates: finalCands,
  };
}

/**
 * 名称归一化（匹配打分用）：去空格/标点、全角转半角、小写
 */
export function normalizeName(s) {
  return String(s || '')
    .replace(/\(.*?\)|（.*?）/g, ' ')        // 去括注
    .replace(/[·・]/g, '')
    .replace(/\s|[',，.!！?？~～\-—–_]/g, '')
    .toLowerCase();
}

// ── Node 单测入口 ──
if (typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('title-parser.js')) {
  const cases = [
    ['【4K无损音质】周杰伦《晴天》官方MV', '周杰伦UP'],
    ['泡沫 - G.E.M.邓紫棋【歌词版MV】', '音乐分享家'],
    ['《起风了》cover 买辣椒也用券 | 高燃混剪慎入', '某UP主'],
    ['孤勇者', '小学生合唱团'],
    ['夜曲+晴天 合集连播', '合集号'],
    ['YOASOBI - アイドル / Idol (TV动画「我推的孩子」OP)', ''],
  ];
  for (const [t, up] of cases) {
    console.log(JSON.stringify(parseTitle(t, up)));
  }
}
