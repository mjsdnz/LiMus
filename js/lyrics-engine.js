/**
 * lyrics-engine.js
 * LRC 歌词解析与时间同步模块
 *
 * 功能：
 * - parseLRC(lrcText): 解析 [mm:ss.xx] 格式 LRC 歌词，返回 [{time, text}] 数组
 * - getCurrentLyric(currentTime): 二分查找当前时间对应的歌词行索引
 * - getDisplayLines(currentTime): 返回当前行和下一行的文本，用于显示
 * - 内置「夜空中最亮的星」LRC 格式歌词
 *
 * 导出：LyricsEngine 类、内置歌词常量
 */

/**
 * 内置示例歌词：「夜空中最亮的星」- 逃跑计划
 * LRC 格式，包含时间标签 [mm:ss.xx]
 */
export const SAMPLE_LRC = `[ti:夜空中最亮的星]
[ar:逃跑计划]
[al:世界]
[00:00.00]夜空中最亮的星
[00:02.00]演唱：逃跑计划
[00:12.50]夜空中最亮的星 能否听清
[00:17.80]那仰望的人 心底的孤独和叹息
[00:23.50]夜空中最亮的星 能否记起
[00:28.80]曾与我同行 消失在风里的身影
[00:34.50]我祈祷拥有一颗透明的心灵
[00:40.00]和会流泪的眼睛
[00:45.50]给我再去相信的勇气
[00:49.00]越过谎言去拥抱你
[00:52.50]每当我找不到存在的意义
[00:56.50]每当我迷失在黑夜里
[01:00.50]夜空中最亮的星
[01:04.00]请指引我靠近你
[01:10.00]夜空中最亮的星 是否知道
[01:15.30]曾与我同行的身影 如今在哪里
[01:21.00]夜空中最亮的星 是否在意
[01:26.30]等太阳升起 还是先意外
[01:32.00]我祈祷拥有一颗透明的心灵
[01:37.50]和会流泪的眼睛
[01:43.00]给我再去相信的勇气
[01:46.50]越过谎言去拥抱你
[01:50.00]每当我找不到存在的意义
[01:54.00]每当我迷失在黑夜里
[01:58.00]夜空中最亮的星
[02:01.50]请照亮我前行
[02:08.00]夜空中最亮的星 能否听清
[02:13.30]那仰望的人 心底的孤独和叹息
[02:19.00]夜空中最亮的星 请指引我靠近你
[02:25.00]每当我找不到存在的意义
[02:29.00]每当我迷失在黑夜里
[02:33.00]夜空中最亮的星
[02:36.50]请照亮我前行
[02:42.00]夜空中最亮的星
[02:46.00]请照亮我前行`;

export class LyricsEngine {
  constructor(lrcText = SAMPLE_LRC) {
    this.lyrics = [];
    this.parseLRC(lrcText);
  }

  /**
   * 解析 LRC 格式歌词文本
   * 支持 [mm:ss.xx] 和 [mm:ss] 两种时间格式
   * @param {string} lrcText LRC 格式文本
   * @returns {Array<{time: number, text: string}>} 歌词数组，按时间排序
   */
  parseLRC(lrcText) {
    const lines = lrcText.split('\n');
    const result = [];

    // 时间标签正则：匹配 [mm:ss.xx] 或 [mm:ss]
    const timeRegex = /\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/g;

    for (const line of lines) {
      const matches = [...line.matchAll(timeRegex)];
      if (matches.length === 0) continue;

      // 提取歌词文本（去掉所有时间标签后的剩余内容）
      const text = line.replace(timeRegex, '').trim();

      // 一行可能有多个时间标签（同一句歌词在多个时间点出现）
      for (const match of matches) {
        const min = parseInt(match[1], 10);
        const sec = parseInt(match[2], 10);
        const ms = match[3] ? parseInt(match[3].padEnd(3, '0'), 10) : 0;
        const time = min * 60 + sec + ms / 1000;
        result.push({ time, text });
      }
    }

    // 按时间排序
    result.sort((a, b) => a.time - b.time);
    this.lyrics = result;
    return result;
  }

  /**
   * 二分查找当前时间对应的歌词行索引
   * @param {number} currentTime 当前播放时间（秒）
   * @returns {number} 当前行索引，如果没有匹配返回 -1
   */
  getCurrentLyric(currentTime) {
    if (this.lyrics.length === 0) return -1;

    // 如果时间小于第一行，返回 -1（还没开始）
    if (currentTime < this.lyrics[0].time) return -1;

    let left = 0;
    let right = this.lyrics.length - 1;
    let result = 0;

    // 二分查找：找到最后一个 time <= currentTime 的行
    while (left <= right) {
      const mid = Math.floor((left + right) / 2);
      if (this.lyrics[mid].time <= currentTime) {
        result = mid;
        left = mid + 1;
      } else {
        right = mid - 1;
      }
    }

    return result;
  }

  /**
   * 获取用于显示的歌词行（当前行 + 下一行）
   * @param {number} currentTime 当前播放时间（秒）
   * @returns {{current: string, next: string, index: number}} 当前行和下一行文本
   */
  getDisplayLines(currentTime) {
    const index = this.getCurrentLyric(currentTime);
    const current = index >= 0 ? this.lyrics[index].text : '';
    const next = index >= 0 && index < this.lyrics.length - 1
      ? this.lyrics[index + 1].text
      : '';
    return { current, next, index };
  }

  /**
   * 获取所有歌词（用于完整歌词列表渲染）
   * @returns {Array<{time: number, text: string}>}
   */
  getAllLyrics() {
    return this.lyrics;
  }

  /**
   * 加载外部 LRC 歌词文本
   */
  setLyrics(lrcText) {
    this.parseLRC(lrcText);
  }

  /**
   * 直接设置歌词行数组（来自外部音源如网易云/QQ/酷狗）
   * @param {Array<{time: number, text: string}>} lines
   */
  setLyricsLines(lines) {
    this.lyrics = lines.slice().sort((a, b) => a.time - b.time);

  }

  /**
   * 重置为内置示例歌词
   */
  resetToSample() {
    this.parseLRC(SAMPLE_LRC);
  }
}
