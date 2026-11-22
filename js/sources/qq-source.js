/**
 * qq-source.js — QQ音乐音源（歌词/封面增强）
 *
 * QQ音乐没有官方公开 API，这里用非官方接口：
 *   - 搜索: https://c.y.qq.com/soso/fcgi-bin/client_search_cp
 *   - 歌词: https://c.y.qq.com/lyric/fcgi-bin/fcg_qrcode_shareforurl.fcg
 *
 * 主要用途：当 MPRIS/Spotify 检测到正在播放但没歌词时，
 * SourceManager.fetchLyrics() 用 QQ音乐搜索匹配歌词。
 *
 * 不支持播放控制，不提供 Now Playing。
 */

import { MusicSource } from './music-source.js';

export class QQMusicSource extends MusicSource {
  constructor() {
    super('qq', 'QQ音乐');
    this.capabilities = {
      canControl:     false,
      hasLyrics:      true,
      hasCoverArt:    true,
      hasAudioStream: false,
      canSeek:        false,
    };

    this._cache = new Map();
  }

  async connect(config = {}) {
    // QQ音乐不需要认证，直接可用
    this.connected = true;
    console.log('[QQMusic] Ready (no auth needed)');
    return true;
  }

  /**
   * 搜索歌曲，获取 songmid
   */
  async searchSong(title, artist) {
    const cacheKey = `qq|${title}|${artist}`;
    if (this._cache.has(cacheKey)) return this._cache.get(cacheKey);

    const keywords = artist && artist !== '未知艺术家'
      ? `${title} ${artist}`
      : title;

    try {
      const searchUrl = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp?w=${encodeURIComponent(keywords)}&format=json&p=1&n=5`;
      // 同样走主进程代发：省掉 CORS 预检，并且能带上接口需要的 Referer
      let data;
      const proxy = typeof window !== 'undefined' && window.electronAPI?.httpFetchText;
      if (proxy) {
        const r = await window.electronAPI.httpFetchText(searchUrl, { 'Referer': 'https://y.qq.com' });
        if (!r?.ok) { this._cache.set(cacheKey, null); return null; }
        try { data = JSON.parse(r.text); } catch { this._cache.set(cacheKey, null); return null; }
      } else {
        const resp = await fetch(searchUrl, { headers: { 'Referer': 'https://y.qq.com' } });
        data = await resp.json();
      }

      const songs = data?.data?.song?.list;
      if (!songs || songs.length === 0) {
        this._cache.set(cacheKey, null);
        return null;
      }

      // 找最匹配
      let best = songs[0];
      for (const s of songs) {
        if (s.songname === title) { best = s; break; }
      }

      const result = {
        songmid:  best.songmid,
        songid:   best.songid,
        name:     best.songname,
        artists:  best.singer?.map(s => s.name).join(', ') || '',
        album:    best.albumname || '',
        albummid: best.albummid || '',   // 封面 URL 模板需要它（getCoverArt）
        duration: best.interval || 0,
      };

      this._cache.set(cacheKey, result);
      setTimeout(() => this._cache.delete(cacheKey), 5 * 60 * 1000);
      return result;
    } catch (e) {
      return null;
    }
  }

  /**
   * 获取歌词
   */
  async getLyrics(track) {
    const song = await this.searchSong(track.title, track.artist);
    if (!song) return null;

    try {
      // QQ 音乐歌词接口。
      //
      // 原先用的是 /lyric/fcgi-bin/fcg_qrcode_shareforurl.fcg —— 那是"分享二维码"
      // 接口，实测返回 HTTP 404，所以歌词永远拿不到（歌词"一直是坏的"根因之一）。
      // 正确接口是 fcg_query_lyric_new.fcg，且必须带 nobase64=1，
      // 否则返回的 lyric 字段是 base64（旧代码会盲目 atob 一段纯文本）。
      const url = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg'
        + `?songmid=${encodeURIComponent(song.songmid)}`
        + '&format=json&nobase64=1&g_tk=5381';
      // 该接口校验 Referer：
      //   无 Referer          → retcode -1310（拒绝）
      //   Referer=y.qq.com    → retcode 0 + 正常歌词
      // 但浏览器禁止脚本设置跨域的 Referer（forbidden header），页面又是
      // file:// 来源，实际 Referer 为 null，所以渲染进程直连必然失败。
      // Electron 下改由主进程代发（见 electron-main.js 的 http-fetch-text）。
      const headers = { 'Referer': 'https://y.qq.com/portal/player.html' };
      let text;
      const proxy = typeof window !== 'undefined' && window.electronAPI?.httpFetchText;
      if (proxy) {
        const r = await window.electronAPI.httpFetchText(url, headers);
        if (!r?.ok) return null;
        text = r.text;
      } else {
        // 浏览器（web 版）只能直连，大概率因缺 Referer 被拒，此时退回其它歌词源
        const resp = await fetch(url, { headers });
        text = await resp.text();
      }

      // 可能是纯 JSON，也可能包成 MusicJsonCallback({...})
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        const match = text.match(/^\s*[A-Za-z_$][\w$]*\((.*)\)\s*;?\s*$/s);
        if (!match) return null;
        try { data = JSON.parse(match[1]); } catch { return null; }
      }

      if (data?.retcode !== undefined && data.retcode !== 0) return null;

      const lyricStr = data?.lyric;
      if (!lyricStr) return null;

      // 已是 LRC 就用；否则按 base64 解（容忍接口忽略 nobase64 的情况）。
      // 用 _base64ToUtf8 而不是 atob —— 后者把中文按 Latin-1 解会变乱码。
      let lrcText = lyricStr;
      if (!/^\s*\[/.test(lyricStr)) {
        try { lrcText = this._base64ToUtf8(lyricStr); } catch { lrcText = lyricStr; }
      }

      const lines = this._parseLrc(lrcText);
      if (lines.length === 0) return null;

      return { lines, source: 'qq' };
    } catch (e) {
      return null;
    }
  }

  /**
   * 获取封面
   */
  async getCoverArt(track) {
    const song = await this.searchSong(track.title, track.artist);
    if (!song || !song.albummid) return null;

    // QQ音乐封面 URL 模板
    return `https://y.gtimg.cn/music/photo_new/T002R300x300M000${song.albummid}.jpg`;
  }

  /**
   * 获取歌曲时长（秒）。
   * 客户端不报 timeline 时（网易云/酷狗），搜索结果的 interval 是
   * 进度条量程的最佳来源 —— 比歌词末行推断准得多。
   */
  async getDuration(track) {
    const song = await this.searchSong(track.title, track.artist);
    return song?.duration || 0;
  }

  async getNowPlaying() { return null; }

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
