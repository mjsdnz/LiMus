/**
 * kugou-source.js — 酷狗音乐音源（歌词增强）
 *
 * 酷狗音乐的歌词接口相对简单：
 *   - 搜索歌词: http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=xxx&duration=xxx
 *   - 下载歌词: http://lyrics.kugou.com/download?ver=1&client=pc&id=xxx&accesskey=xxx
 *
 * 主要用途：歌词备选源，当网易云和 QQ 音乐都没找到歌词时尝试酷狗。
 */

import { MusicSource } from './music-source.js';

export class KugouSource extends MusicSource {
  constructor() {
    super('kugou', '酷狗音乐');
    this.capabilities = {
      canControl:     false,
      hasLyrics:      true,
      hasCoverArt:    false,  // 酷狗封面接口不稳定，暂不提供
      hasAudioStream: false,
      canSeek:        false,
    };

    this._cache = new Map();
  }

  async connect(config = {}) {
    this.connected = true;
    console.log('[Kugou] Ready (no auth needed)');
    return true;
  }

  /**
   * 获取歌词
   */
  async getLyrics(track) {
    const cacheKey = `kugou|${track.title}|${track.artist}`;
    if (this._cache.has(cacheKey)) return this._cache.get(cacheKey);

    // 酷狗的歌词搜索用"标题+艺术家"会返回 0 个候选（实测：'晴天 周杰伦' → 0，
    // '晴天' → 10）。所以先只用标题搜，标题搜不到再退回"标题+艺术家"。
    const keywordCandidates = [track.title];
    if (track.artist && track.artist !== '未知艺术家') {
      keywordCandidates.push(`${track.title} ${track.artist}`);
    }

    // duration 酷狗需要毫秒
    const duration = track.duration ? Math.round(track.duration * 1000) : '';

    try {
      let searchData = null;
      for (const keywords of keywordCandidates) {
        // 1. 搜索歌词（用 HTTPS：明文 HTTP 会被中间设备改写，且部分环境直接拒绝）
        const searchUrl = 'https://lyrics.kugou.com/search'
          + `?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(keywords)}`
          + (duration ? `&duration=${duration}` : '');
        const searchResp = await fetch(searchUrl);
        const data = await searchResp.json();
        if (data.status === 200 && data.candidates?.length) { searchData = data; break; }
      }

      if (!searchData) {
        this._cache.set(cacheKey, null);
        return null;
      }

      // 取第一个匹配
      const candidate = searchData.candidates[0];

      // 2. 下载歌词
      //
      // 原实现缺少 fmt=lrc 与 charset=utf8 —— 不带这两个参数时接口
      // 不会返回可用的 LRC（content 为空或格式不符），歌词因此永远拿不到。
      const downloadUrl = 'https://lyrics.kugou.com/download'
        + `?ver=1&client=pc&id=${encodeURIComponent(candidate.id)}`
        + `&accesskey=${encodeURIComponent(candidate.accesskey)}`
        + '&fmt=lrc&charset=utf8';
      const downloadResp = await fetch(downloadUrl);
      const downloadData = await downloadResp.json();

      if (downloadData.status !== 200 || !downloadData.content) {
        this._cache.set(cacheKey, null);
        return null;
      }

      // content 是 base64 编码的 UTF-8 LRC。
      //
      // 注意不能直接 atob() 当文本用 —— atob 返回的是"每个字符一个字节"的
      // 二进制字符串，中文会被当成 Latin-1 读成乱码
      // （实测：「此歌曲由…」会显示成「ãæ­¤ææ²ç±…」）。
      // 必须把字节重新组装再用 TextDecoder 按 UTF-8 解码。
      let lrcText;
      try {
        lrcText = this._base64ToUtf8(downloadData.content);
      } catch {
        lrcText = downloadData.content;
      }

      const lines = this._parseLrc(lrcText);
      if (lines.length === 0) {
        this._cache.set(cacheKey, null);
        return null;
      }

      const result = { lines, source: 'kugou' };
      this._cache.set(cacheKey, result);
      setTimeout(() => this._cache.delete(cacheKey), 5 * 60 * 1000);
      return result;
    } catch (e) {
      return null;
    }
  }

  async getNowPlaying() { return null; }

  /**
   * 获取歌曲时长（秒）。酷狗歌词搜索的候选自带 duration（毫秒），
   * 是客户端不报 timeline 时的量程来源之一。
   */
  async getDuration(track) {
    if (!track?.title) return 0;
    try {
      const keywords = track.title;   // 酷狗搜索纯标题命中率高（见 getLyrics 注释）
      const url = 'https://lyrics.kugou.com/search'
        + `?ver=1&man=yes&client=pc&keyword=${encodeURIComponent(keywords)}`;
      const resp = await fetch(url);
      const data = await resp.json();
      if (data.status !== 200 || !data.candidates?.length) return 0;
      // 找标题最接近的候选的时长
      const cand = data.candidates.find(c => c.songname === track.title) || data.candidates[0];
      return cand?.duration ? cand.duration / 1000 : 0;   // ms → s
    } catch {
      return 0;
    }
  }

  _parseLrc(lrcText) {
    const lines = [];
    const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;
    for (const line of lrcText.split('\n')) {
      const match = line.match(regex);
      if (match) {
        const time = parseInt(match[1]) * 60 + parseInt(match[2]) + parseInt(match[3]) / 1000;
        const text = match[4].trim();
        if (text) lines.push({ time, text });
      }
    }
    lines.sort((a, b) => a.time - b.time);
    return lines;
  }
}
