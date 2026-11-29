/**
 * model/song.js — 「一首歌」而不是「一个视频」
 *
 * 问题：B 站同一首歌有大量重复视频（不同 UP、完整版/MV/翻唱），
 * 每个视频都被塞进队列，导致播放列表里同一首歌出现很多条。
 *
 * 模型：
 *   一首歌（Song）= 平台歌曲身份（网易云/QQ 的 id，或歌名+歌手归一）
 *                  + 一组视频音源（sources）
 *   队列存 Song，播放时用「当前选中的音源」。
 *
 * 兼容性：Song 实例会把当前音源的字段（bvid/title/duration/cid…）平铺到自己身上，
 * 所以现有播放链路里 `track.bvid` 这类写法不用改。
 */

const norm = (s) => String(s || '')
  .toLowerCase()
  .replace(/\s+/g, '')
  .replace(/[【】()[\]《》·・,，.。!！?？'"“”\-—_/]/g, '');

export class Song {
  constructor(track) {
    this.sources = [];
    this.activeSource = 0;
    /** 平台身份：优先用平台 id，没有 id 才退化成"歌名+歌手+时长档" */
    this.key = Song.keyOf(track);
    this.addSource(track);
  }

  static keyOf(t) {
    if (!t) return '';
    if (t.netSongId) return 'netease:' + t.netSongId;
    if (t.qqSongMid) return 'qq:' + t.qqSongMid;
    // 时长按 5 秒分档：同一首歌的不同视频通常差几秒，不该被当成两首
    const dur = Math.round((t.duration || t.durationSec || 0) / 5);
    return 'raw:' + norm(t.title || t.name) + '|' + norm(t.artistText || t.artist) + '|' + dur;
  }

  /** 当前音源对象 */
  get current() {
    return this.sources[this.activeSource] || this.sources[0] || null;
  }

  /**
   * 加一个视频音源。如果是同一个 bvid 就更新；否则追加。
   * @returns {boolean} 是否新增（用于判断队列是否需要重排）
   */
  addSource(track) {
    if (!track) return false;
    const exist = this.sources.findIndex((s) => s.bvid && s.bvid === track.bvid);
    if (exist >= 0) {
      // 已有这个视频：只补元数据，不改变当前选择
      Object.assign(this.sources[exist], pickMeta(track));
      return false;
    }
    this.sources.push(track);
    // 第一个音源决定 Song 自身的字段
    if (this.sources.length === 1 || this.activeSource === 0) this._sync();
    return true;
  }

  /** 切到第 i 个音源（播放时调用） */
  switchSource(i) {
    if (i < 0 || i >= this.sources.length) return false;
    this.activeSource = i;
    this._sync();
    return true;
  }

  /** 把当前音源的字段平铺到自己身上，兼容旧代码 */
  _sync() {
    const cur = this.current;
    if (!cur) return;
    // 平台侧身份字段优先保留（歌名/歌手/封面以平台为准）
    const keep = {
      title: this.title,
      artistText: this.artistText,
      coverNet: this.coverNet,
      netSongId: this.netSongId,
      qqSongMid: this.qqSongMid,
      songSource: this.songSource,
      canonical: this.canonical,
      durationSec: this.durationSec,
    };
    Object.assign(this, cur);
    // 平台信息回填（仅当 Song 已有）
    for (const [k, v] of Object.entries(keep)) {
      if (v != null && v !== '') this[k] = v;
    }
  }

  /** 其他 Song 是否是同一首歌 */
  isSameAs(otherKey) { return this.key === otherKey; }

  /** 当前音源的纯 track 视图（给播放器用） */
  toTrack() {
    const cur = this.current || {};
    return {
      ...cur,
      title: this.title || cur.title,
      artistText: this.artistText || cur.artistText,
      coverNet: this.coverNet || cur.coverNet,
      netSongId: this.netSongId,
      qqSongMid: this.qqSongMid,
      songSource: this.songSource,
      canonical: this.canonical,
    };
  }
}

function pickMeta(t) {
  const out = {};
  for (const k of ['title', 'artistText', 'duration', 'rawTitle', 'upName', 'coverBili', 'cid']) {
    if (t[k] != null) out[k] = t[k];
  }
  return out;
}

/**
 * SongQueue — 队列容器：按 Song.key 去重
 */
export class SongQueue {
  constructor() { this.items = []; this.index = 0; }

  get length() { return this.items.length; }
  get current() { return this.items[this.index] || null; }

  /** 加入或合并，返回这首歌在队列里的下标 */
  add(track) {
    const key = Song.keyOf(track);
    let song = this.items.find((s) => s.key === key);
    if (song) {
      song.addSource(track);
      return this.items.indexOf(song);
    }
    song = new Song(track);
    this.items.push(song);
    return this.items.length - 1;
  }

  /** 清空并批量灌入（恢复队列/整张列表播放用） */
  reset(tracks = []) {
    this.items = [];
    this.index = 0;
    for (const t of tracks) this.add(t);
    return this;
  }

  remove(index) {
    if (index < 0 || index >= this.items.length) return;
    this.items.splice(index, 1);
    if (this.index >= this.items.length) this.index = Math.max(0, this.items.length - 1);
  }

  toJSON() {
    // 只存 key + 平台信息 + 音源列表，恢复时重建
    return this.items.map((s) => ({
      key: s.key,
      title: s.title,
      artistText: s.artistText,
      duration: s.duration,
      coverNet: s.coverNet,
      netSongId: s.netSongId,
      qqSongMid: s.qqSongMid,
      songSource: s.songSource,
      activeSource: s.activeSource,
      sources: s.sources,
    }));
  }

  static fromJSON(arr) {
    const q = new SongQueue();
    if (!Array.isArray(arr)) return q;
    for (const raw of arr) {
      const { sources, activeSource, ...meta } = raw;
      const song = new Song(sources?.[0] || meta);
      // key 必须沿用存下来的：Song 构造时是从音源算 key 的，而音源上没有平台 id，
      // 会把已经匹配好的 "qq:…" / "netease:…" 退回 "raw:…"，之后同一首歌就对不上、重复入队
      if (raw.key) song.key = raw.key;
      if (Array.isArray(sources)) {
        song.sources = sources.slice();
        song.activeSource = Math.max(0, Math.min(Number.isInteger(activeSource) ? activeSource : 0, sources.length - 1));
        song._sync();
        // _sync 会把「当前音源」的字段平铺到歌上。顶层存的是这首歌的平台信息，以它为准回填：
        // 音源对象上可能带着别的标题（早期版本把搜索结果的原始视频直接当成了音源，标题是 B 站视频名），
        // 不回填的话每次启动都会被重新盖掉
        for (const k of ['title', 'artistText', 'coverNet', 'album', 'albumText', 'duration', 'durationSec',
          'netSongId', 'qqSongMid', 'songSource', 'canonical', 'matched', 'confidence']) {
          if (meta[k] !== undefined) song[k] = meta[k];
        }
      }
      q.items.push(song);
    }
    return q;
  }
}
