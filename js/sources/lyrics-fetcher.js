/**
 * lyrics-fetcher.js — 跨源歌词/封面获取器
 *
 * SourceManager 已经有 fetchLyrics / fetchCoverArt 方法，
 * 这个类在此基础上加了一层缓存（按 title+artist 缓存），
 * 并提供更友好的 API 给 main.js 使用。
 *
 * 搜索顺序：当前源 → 网易云 → QQ → 酷狗
 * 缓存策略：LRU，最多 100 首，每首缓存 10 分钟
 */

export class LyricsFetcher {
  constructor(sourceManager) {
    this.sourceManager = sourceManager;
    this._lyricsCache = new Map();  // key → { data, expireAt }
    this._coverCache = new Map();
    this._maxCacheSize = 100;
    this._cacheTTL = 10 * 60 * 1000; // 10 分钟
  }

  _cacheKey(track) {
    return `${track.title}|${track.artist}`.toLowerCase();
  }

  _getCache(map, key) {
    const entry = map.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expireAt) {
      map.delete(key);
      return null;
    }
    return entry.data;
  }

  _setCache(map, key, data) {
    // LRU 淘汰
    if (map.size >= this._maxCacheSize) {
      const firstKey = map.keys().next().value;
      map.delete(firstKey);
    }
    map.set(key, { data, expireAt: Date.now() + this._cacheTTL });
  }

  /**
   * 获取歌词
   * @param {TrackInfo} track
   * @returns {Promise<LyricsData|null>}
   */
  async fetchLyrics(track) {
    if (!track?.title) return null;

    const key = this._cacheKey(track);
    const cached = this._getCache(this._lyricsCache, key);
    if (cached !== null) return cached;

    const result = await this.sourceManager.fetchLyrics(track);
    this._setCache(this._lyricsCache, key, result);
    return result;
  }

  /**
   * 获取封面
   * @param {TrackInfo} track
   * @returns {Promise<string|null>} URL
   */
  async fetchCoverArt(track) {
    if (!track?.title) return null;

    const key = this._cacheKey(track);
    const cached = this._getCache(this._coverCache, key);
    if (cached !== null) return cached;

    const result = await this.sourceManager.fetchCoverArt(track);
    this._setCache(this._coverCache, key, result);
    return result;
  }

  /**
   * 清空缓存
   */
  clearCache() {
    this._lyricsCache.clear();
    this._coverCache.clear();
  }
}
