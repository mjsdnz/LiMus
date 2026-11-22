/**
 * netease-source.js — 网易易云音乐音源
 *
 * 通过 NeteaseCloudMusicApi（Binaryify/NeteaseCloudMusicApi）获取：
 *   - 搜索歌曲（按标题+艺术家匹配）
 *   - 歌词（带时间戳的 LRC 格式）
 *   - 封面图 URL
 *   - 歌曲播放 URL（需要登录）
 *
 * 两种模式：
 *   A. 连接用户自建的 NeteaseCloudMusicApi 服务器（推荐）
 *      → 在设置面板填写服务器地址，如 http://localhost:3000
 *   B. 直接请求网易云 API（需要处理加密参数，较复杂）
 *      → 这里用模式 A，用户需自行启动 API 服务器
 *
 * 作为"歌词/封面增强源"使用时：
 *   - 不需要登录，搜索+歌词+封面都是公开接口
 *   - SourceManager.fetchLyrics() 会调用 getLyrics(track) 搜索匹配歌词
 */

import { MusicSource } from './music-source.js';

export class NetEaseSource extends MusicSource {
  constructor() {
    super('netease', '网易云音乐');
    this.capabilities = {
      canControl:     false,  // 不直接控制网易云客户端播放
      hasLyrics:      true,   // 能搜索歌词
      hasCoverArt:    true,   // 能搜索封面
      hasAudioStream: false,
      canSeek:        false,
    };

    this.serverUrl = '';       // NeteaseCloudMusicApi 服务器地址
    this.cookie = '';          // 登录 cookie
    this._cache = new Map();   // 搜索结果缓存
  }

  async connect(config = {}) {
    this.serverUrl = (config.serverUrl || '').replace(/\/$/, '');
    this.cookie = config.cookie || '';

    if (!this.serverUrl) {
      this._emit('error', { message: '需要填写 NeteaseCloudMusicApi 服务器地址' });
      return false;
    }

    // 测试连接
    try {
      const resp = await fetch(`${this.serverUrl}/search?keywords=test&limit=1`);
      if (!resp.ok) {
        this._emit('error', { message: `服务器响应异常: ${resp.status}` });
        return false;
      }
      this.connected = true;
      console.log(`[NetEase] Connected to ${this.serverUrl}`);
      return true;
    } catch (e) {
      this._emit('error', { message: `无法连接服务器: ${e.message}` });
      return false;
    }
  }

  // ─── 搜索 ───

  /**
   * 搜索歌曲，返回最匹配的结果
   * @param {string} title
   * @param {string} artist
   * @returns {Promise<Object|null>} { id, name, artists, album, duration }
   */
  async searchSong(title, artist) {
    // 未配置 NeteaseCloudMusicApi 服务器时直接跳过。
    // 原实现会拿空地址去 fetch，每首歌都刷一条 "Failed to fetch"。
    if (!this.serverUrl) return null;
    const cacheKey = `${title}|${artist}`;
    if (this._cache.has(cacheKey)) {
      return this._cache.get(cacheKey);
    }

    const keywords = artist && artist !== '未知艺术家'
      ? `${title} ${artist}`
      : title;

    try {
      const resp = await fetch(
        `${this.serverUrl}/search?keywords=${encodeURIComponent(keywords)}&limit=5`
      );
      const data = await resp.json();

      if (data.code !== 200 || !data.result?.songs?.length) {
        this._cache.set(cacheKey, null);
        return null;
      }

      // 找最匹配的：优先标题完全匹配
      const songs = data.result.songs;
      let best = songs[0];
      for (const song of songs) {
        if (song.name === title) {
          best = song;
          break;
        }
      }

      const result = {
        id:       best.id,
        name:     best.name,
        artists:  best.artists?.map(a => a.name).join(', ') || '',
        album:    best.album?.name || '',
        duration: best.duration / 1000, // ms → s
        albumId:  best.album?.id,
      };

      // 缓存 5 分钟
      this._cache.set(cacheKey, result);
      setTimeout(() => this._cache.delete(cacheKey), 5 * 60 * 1000);

      return result;
    } catch (e) {
      console.warn('[NetEase] Search failed:', e);
      return null;
    }
  }

  // ─── 歌词 ───

  /**
   * 获取歌词（带时间戳）
   * @param {TrackInfo} track
   * @returns {Promise<LyricsData|null>}
   */
  async getLyrics(track) {
    const song = await this.searchSong(track.title, track.artist);
    if (!song) return null;

    try {
      const resp = await fetch(`${this.serverUrl}/lyric?id=${song.id}`);
      const data = await resp.json();

      if (data.code !== 200 || !data.lrc?.lyric) {
        return null;
      }

      // 解析 LRC 格式
      const lines = this._parseLrc(data.lrc.lyric);
      if (lines.length === 0) return null;

      return {
        lines,
        source: 'netease',
      };
    } catch (e) {
      return null;
    }
  }

  // ─── 封面 ───

  async getCoverArt(track) {
    const song = await this.searchSong(track.title, track.artist);
    if (!song) return null;

    try {
      const resp = await fetch(`${this.serverUrl}/song/detail?ids=${song.id}`);
      const data = await resp.json();

      if (data.code !== 200 || !data.songs?.[0]?.al?.picUrl) {
        return null;
      }

      return data.songs[0].al.picUrl;
    } catch (e) {
      return null;
    }
  }

  // ─── 登录（可选，用于获取歌曲 URL） ───

  async loginByPhone(phone, password) {
    try {
      const resp = await fetch(
        `${this.serverUrl}/login/cellphone?phone=${phone}&password=${encodeURIComponent(password)}`
      );
      const data = await resp.json();

      if (data.code === 200) {
        // 提取 cookie
        const cookies = resp.headers.get('set-cookie');
        this.cookie = cookies || '';
        this._emit('authSuccess', { cookie: this.cookie });
        return true;
      }
      this._emit('error', { message: data.msg || '登录失败' });
      return false;
    } catch (e) {
      this._emit('error', { message: `登录错误: ${e.message}` });
      return false;
    }
  }

  /**
   * 获取歌曲播放 URL（需要登录）
   */
  async getSongUrl(songId) {
    if (!this.cookie) {
      this._emit('error', { message: '获取播放 URL 需要登录' });
      return null;
    }

    try {
      const resp = await fetch(`${this.serverUrl}/song/url?id=${songId}&cookie=${this.cookie}`);
      const data = await resp.json();
      if (data.code === 200 && data.data?.[0]?.url) {
        return data.data[0].url;
      }
      return null;
    } catch (e) {
      return null;
    }
  }

  // ─── MusicSource 接口 ───

  async getNowPlaying() {
    // 网易云作为"歌词/封面增强源"时不提供 Now Playing
    // 作为主音源时需要配合 MPRIS 或其他方式检测播放
    return null;
  }

  // ─── 工具 ───

  _parseLrc(lrcText) {
    const lines = [];
    const regex = /\[(\d{2}):(\d{2})\.(\d{2,3})\](.*)/;

    for (const line of lrcText.split('\n')) {
      const match = line.match(regex);
      if (match) {
        const min = parseInt(match[1]);
        const sec = parseInt(match[2]);
        const ms = parseInt(match[3]);
        const time = min * 60 + sec + ms / (match[3].length === 2 ? 100 : 1000);
        const text = match[4].trim();
        if (text) {
          lines.push({ time, text });
        }
      }
    }

    lines.sort((a, b) => a.time - b.time);
    return lines;
  }
}
