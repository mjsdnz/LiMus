/**
 * bilibili/relevance.js — 搜索结果音乐相关性打分
 *
 * 背景（用户实测反馈）：直接搜索歌名，结果里混着大量非音乐视频
 * （教程/杂谈/盘点/游戏实况…）。B 站搜索接口不返回分区 tid，
 * 所以相关性只能从「标题 + UP 主名」的文本特征推断。
 *
 * 音乐 UP 主的标题有很强的行话特征（扒自真实搜索结果）：
 *   无损试听 / Hi-Res / 录音棚 / xx音乐馆 / xx音乐局 / 现场直拍 /
 *   歌词版 / 纯享 / 翻唱 / cover / 官方MV / 音质修复 / 《书名号》…
 * 这些词命中越多越可信；同时负特征（教程/盘点/实况…）扣分。
 *
 * 分数区间 0~10，>=4 视为音乐相关；app.js 按分数重排 + 可选过滤。
 */

// 正特征（标题）：权重 1 的普通信号
const POS_TITLE = [
  '无损', 'hi-res', 'hires', '试听', '录音棚', '歌词', '纯享', '翻唱', 'cover',
  '音质', '音源', 'flac', '伴奏', '完整版', '官方mv', 'official', 'feat.',
  '现场', 'live', '演唱会', '直拍', '自弹自唱', '弹唱', '演奏', '钢琴版',
  '吉他', '改编', 'remix', 'mix', ' Edison', 'studio', '母带', '升频',
  'audience', 'one take', '一镜到底', '全开麦', '清唱', '哼唱', '自唱',
];

// 强正特征（权重 2）：《书名号》歌名、歌名结构本身就是强信号
const STRONG_TITLE = [
  '《', '》', 'mv', 'pv', '专辑', '单曲', '主打歌', '新歌', '音阅', 'music video',
];

// 正特征（UP 主名）：音乐类 UP 的命名模式
const POS_UP = [
  '音乐', '音悦', 'music', 'radio', '电台', 'fm', '曲库', '音乐馆', '音乐局',
  '音乐社', '音质', '无损', '录音棚', 'studio', 'records', '唱片', '歌单',
  '音阅', '乐评', '音浪', '音符', '声乐', '耳機', '耳机', 'hifi', 'hi-fi',
  '聆听', '听歌', 'song', '音频', 'sound', 'tune', 'melody', 'phonograph',
];

// 负特征（标题/UP 主名）：常见非音乐视频信号
const NEG = [
  '教程', '盘点', 'top10', 'top 10', '排行', '排名', '测评', '评测', '开箱',
  '上手', '安装', '攻略', '实况', '直播录像', '录播', '杂谈', '科普', '解说',
  ' reaction', '反应视频', '广播剧', '声优', ' vlog', '日常', '探店', '评测',
  '抽卡', '开盒', '开奖', '搞笑', '沙雕', '整活', '鬼畜', '对比', '横评',
  '如何', '怎么', '为什么', '是什么', '入门', '零基础', '全家桶', '白嫖',
  '招商', '兼职', '广告', '开黑', '排位', '上分', '教学', '面试', '考研',
  '英语', '数学', '物理', '编程', '代码', '软件', '插件', '驱动', '修复bug',
];

// 中性但常见于音乐集合词（轻微加分）：用户点名的几类
const COLLECTION_HINTS = [
  '无损试听', '录音棚听', '音乐馆', '音乐局', '音乐合集', '歌曲合集',
  '车载音乐', '助眠音乐', '学习音乐', '背景音乐', 'bgm', '歌单',
];

function _count(hay, needles) {
  const lower = hay.toLowerCase();
  let n = 0;
  for (const t of needles) if (lower.includes(t.toLowerCase())) n++;
  return n;
}

/**
 * @param {{title: string, upName?: string, durationSec?: number}} r 搜索结果项
 * @param {number} targetSec 目标歌曲时长（秒，可选）——给了就按时长吻合度加减分
 * @returns {{score: number, reasons: string[]}} 分数 0~10 与命中理由（调试/展示用）
 */
export function musicRelevance(r, targetSec = 0) {
  const title = r.title || '';
  const up = r.upName || r.up || '';
  const reasons = [];

  let score = 0;

  const posT = _count(title, POS_TITLE);
  if (posT) { score += posT * 1; reasons.push(`标题正信号×${posT}`); }

  const strongT = _count(title, STRONG_TITLE);
  if (strongT) { score += strongT * 2; reasons.push(`强信号×${strongT}`); }

  const posU = _count(up, POS_UP);
  if (posU) { score += posU * 1.5; reasons.push(`UP主名音乐特征×${posU}`); }

  const coll = _count(title, COLLECTION_HINTS) + _count(up, COLLECTION_HINTS);
  if (coll) { score += coll * 1.2; reasons.push(`音乐集合词×${coll}`); }

  const negT = _count(title, NEG) + _count(up, NEG);
  if (negT) { score -= negT * 1.5; reasons.push(`负信号×${negT}`); }

  // 时长先验：2~7 分钟是单曲最常见的区间
  const d = r.durationSec || 0;
  if (d >= 90 && d <= 420) { score += 0.8; reasons.push('时长像单曲'); }
  else if (d > 0 && (d < 40 || d > 1800)) { score -= 0.8; reasons.push('时长像非单曲'); }

  // 时长吻合（用户反馈：歌曲长度是很强的依据）
  // 知道目标歌曲多长时，时长接近的视频才可能是它；差太远的直接压下去
  if (targetSec > 0 && d > 0) {
    const diff = Math.abs(d - targetSec);
    if (diff <= 3) { score += 4.0; reasons.push('时长吻合'); }
    else if (diff <= 8) { score += 3.0; reasons.push('时长接近'); }
    else if (diff <= 15) { score += 1.6; }
    else if (diff <= 30) { score += 0.2; }
    else if (diff <= 60) { score -= 1.5; reasons.push('时长偏差'); }
    else { score -= 4.0; reasons.push('时长差太多'); }
  }

  // 播放量高是弱正信号（音乐视频播放量分布极高）
  if ((r.play || 0) > 50000) { score += 0.5; reasons.push('高播放'); }

  return { score: Math.max(0, Math.min(10, +score.toFixed(1))), reasons };
}

/** 是否音乐相关（默认阈值 4） */
export function isMusicRelevant(r, threshold = 4) {
  return musicRelevance(r).score >= threshold;
}

/**
 * 重排 + 过滤：音乐相关的排前面（分数降序），可选丢弃不相关项。
 * @returns {Array<{...r, musicScore, musicReasons}>}
 */
export function rankMusicResults(results, { filter = true, threshold = 4, targetSec = 0 } = {}) {
  const scored = results.map(r => {
    const { score, reasons } = musicRelevance(r, targetSec);
    return { ...r, musicScore: score, musicReasons: reasons };
  });
  // 已知目标时长时：差超过 90 秒的一定沉底（即使文本信号很强）。
  // 这一条比加减分更硬——用户明确说过"歌曲长度是很强的依据"。
  const durDiff = (r) => (targetSec > 0 && r.durationSec) ? Math.abs(r.durationSec - targetSec) : Infinity;
  const cmp = (a, b) => {
    if (targetSec > 0) {
      const da = durDiff(a), db = durDiff(b);
      if (da > 90 && db <= 90) return 1;
      if (db > 90 && da <= 90) return -1;
    }
    return b.musicScore - a.musicScore;
  };

  const kept = filter ? scored.filter(r => r.musicScore >= threshold) : scored;
  if (kept.length < 3 && filter) {
    // 过滤太狠时放回全部但保持排序（宁可展示也不空屏）
    return scored.sort(cmp);
  }
  return kept.sort(cmp);
}

// ── Node 单测 ──
if (typeof process !== 'undefined' && process.argv[1] && process.argv[1].endsWith('relevance.js')) {
  const cases = [
    { title: '【Hi-Res无损音质】｜《晴天》- 周杰伦 - 故事的小黄花', upName: 'VV音乐局', durationSec: 270, play: 3566760 },
    { title: '在百万豪装录音棚大声听杨丞琳《雨爱》【Hi-res】', upName: 'JLRS-LeoFM', durationSec: 250, play: 17496000 },
    { title: '【4K修复】周杰伦 - 晴天MV 2160P修复版', upName: 'zyl2012_音乐无限', durationSec: 317, play: 900000 },
    { title: '【2026最新】Python 入门教程 一天学会爬虫', upName: '编程小课堂', durationSec: 3600, play: 100000 },
    { title: ' bilibili 上市宣传视频', upName: '碧诗', durationSec: 155, play: 2129084 },
    { title: '鬼畜：晴天但是每句都跑调', upName: '搞笑整活区', durationSec: 120, play: 50000 },
  ];
  for (const c of cases) {
    const r = musicRelevance(c);
    console.log(`${r.score.toFixed(1)}  ${c.title.slice(0, 30)}  [${r.reasons.join(',')}]`);
  }
}
