/**
 * music-source.js — 音乐源抽象基类
 *
 * 所有音源（本地文件、MPRIS、Spotify、网易云等）都实现这个接口。
 * SourceManager 通过统一接口管理多源切换，main.js 只跟 SourceManager 打交道。
 *
 * 核心概念：
 * - "Now Playing"：当前正在播放的曲目信息（标题、艺术家、专辑、位置、时长、状态）
 * - 事件驱动：音源通过 emit 通知 UI 层，而不是 UI 层轮询
 * - 能力声明：每个音源声明自己支持哪些能力（canControl / hasLyrics / hasCoverArt / hasAudioStream）
 */

/**
 * @typedef {Object} TrackInfo
 * @property {string}  title      — 曲目标题
 * @property {string}  artist     — 艺术家
 * @property {string}  album      — 专辑名（可选）
 * @property {number}  position   — 当前播放位置（秒）
 * @property {number}  duration   — 总时长（秒）
 * @property {string}  state      — 'playing' | 'paused' | 'stopped'
 * @property {string}  coverUrl   — 封面图 URL（可选）
 * @property {string}  source     — 来源标识（'local' | 'mpris' | 'spotify' | 'netease' ...）
 */

/**
 * @typedef {Object} LyricsData
 * @property {Array<{time: number, text: string}>} lines — 带时间戳的歌词行
 * @property {string} source — 歌词来源
 */

export class MusicSource {
  constructor(id, name) {
    this.id = id;       // 'local' | 'mpris' | 'spotify'
    this.name = name;   // 显示名称
    this.connected = false;

    // 播放状态。所有音源都必须维护它 ——
    // UI 原先直接读 source.isPlaying 来决定"点暂停该发 pause 还是 play"，
    // 但只有 mpris / smtc 实现了它，其余音源恒为 undefined，导致控制方向永远错。
    // 现在基类统一持有，子类只需在状态变化时调用 _setPlaying()。
    this.isPlaying = false;

    // 能力声明（子类覆盖）
    this.capabilities = {
      canControl:    false,  // 能否控制播放（play/pause/next/prev）
      hasLyrics:     false,  // 能否直接提供歌词
      hasCoverArt:   false,  // 能否直接提供封面
      hasAudioStream: false,  // 能否提供音频流（用于频谱可视化）
      canSeek:       false,  // 能否拖动进度条
    };

    // 事件监听器
    this._listeners = {
      trackChange:    [],  // 曲目变化
      stateChange:    [],  // 播放状态变化
      positionUpdate: [],  // 播放位置更新
      error:          [],
    };
  }

  // ─── 事件系统 ───

  on(event, callback) {
    if (this._listeners[event]) {
      this._listeners[event].push(callback);
    }
    return this;
  }

  off(event, callback) {
    if (this._listeners[event]) {
      this._listeners[event] = this._listeners[event].filter(cb => cb !== callback);
    }
    return this;
  }

  _emit(event, data) {
    if (this._listeners[event]) {
      for (const cb of this._listeners[event]) {
        try { cb(data); } catch (e) { console.error(`[MusicSource] ${event} handler error:`, e); }
      }
    }
  }

  /**
   * 子类在播放状态变化时调用：更新 isPlaying 并广播 stateChange。
   * 这样调用方只需改一处，isPlaying 与事件永不失配。
   */
  _setPlaying(rawState) {
    const s = (rawState === true) ? 'playing'
      : (rawState === false) ? 'paused'
      : String(rawState || '').toLowerCase();
    const normalized = (s === 'playing' || s === 'play') ? 'playing'
      : (s === 'paused' || s === 'pause') ? 'paused'
      : 'idle';
    const changed = this.isPlaying !== (normalized === 'playing');
    this.isPlaying = (normalized === 'playing');
    if (changed) this._emit('stateChange', normalized);
    return normalized;
  }

  // ─── 生命周期 ───

  /**
   * 连接音源（认证、启动监听等）
   * @param {Object} config — 音源配置（API key、服务器地址等）
   * @returns {Promise<boolean>} 是否连接成功
   */
  async connect(config = {}) {
    throw new Error(`${this.id}: connect() not implemented`);
  }

  /**
   * 断开连接，释放资源。
   *
   * 注意：这里**不再清空 _listeners**。
   * 原实现直接把各事件的回调数组置空，而 SourceManager 只是暂时解绑、
   * 切换回来后还要重新绑定；一旦被清空，重新绑定的对象就丢了，
   * 表现为切换一次音源后事件永久失效。解绑请用 off()。
   */
  async disconnect() {
    this.connected = false;
    this.isPlaying = false;
  }

  // ─── 播放信息 ───

  /**
   * 获取当前播放的曲目信息
   * @returns {Promise<TrackInfo|null>}
   */
  async getNowPlaying() {
    throw new Error(`${this.id}: getNowPlaying() not implemented`);
  }

  /**
   * 统一状态快照 —— UI 只认这个结构，不再各源各读各的字段。
   * 子类按需覆盖；默认实现基于 getNowPlaying()。
   * @returns {Promise<{track: object|null, state: string, position: number, duration: number}>}
   */
  async getState() {
    const t = await this.getNowPlaying();
    if (!t) return { track: null, state: this.isPlaying ? 'playing' : 'idle', position: 0, duration: 0 };
    return {
      track: t,
      state: t.state || (this.isPlaying ? 'playing' : 'paused'),
      position: t.position || 0,
      duration: t.duration || 0,
    };
  }

  // ─── 播放控制（capabilities.canControl = true 时可用） ───

  /** 控制类方法的前置检查，给出统一且可读的错误 */
  _requireControl(action) {
    if (!this.capabilities.canControl) {
      throw new Error(`${this.id}: 该模式不支持播放控制（${action}）`);
    }
  }

  async play()     { this._requireControl('play'); }
  async pause()    { this._requireControl('pause'); }
  async next()     { this._requireControl('next'); }
  async previous() { this._requireControl('previous'); }
  async seek(pos)  { this._requireControl('seek'); }

  // ─── 元数据获取 ───

  /**
   * 获取歌词（capabilities.hasLyrics = true 时可用）
   * @param {TrackInfo} track
   * @returns {Promise<LyricsData|null>}
   */
  async getLyrics(track) {
    return null;
  }

  /**
   * 获取封面图 URL（capabilities.hasCoverArt = true 时可用）
   * @param {TrackInfo} track
   * @returns {Promise<string|null>}
   */
  async getCoverArt(track) {
    return null;
  }

  /**
   * 获取频谱数据（capabilities.hasAudioStream = true 时可用）
   * @returns {Uint8Array|null}
   */
  getFrequencyData() {
    return null;
  }

  // ─── 工具 ───

  /**
   * base64 字符串 → UTF-8 文本。
   *
   * 不能直接 atob() 当文本用：atob 返回的是"每个字符一个字节"的二进制字符串，
   * 中文会被按 Latin-1 解读成乱码（实测酷狗歌词显示成「ãæ­¤ææ²ç±…」）。
   * 必须把字节重新组装后用 TextDecoder 按 UTF-8 解码。
   * 歌词接口（酷狗 content、QQ 未加 nobase64 时的 lyric）都是这种格式。
   */
  _base64ToUtf8(b64) {
    const bin = atob(String(b64).replace(/\s/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder('utf-8').decode(bytes);
  }

  /**
   * 轮询辅助：定时执行 fn，返回停止函数
   */
  _startPolling(fn, intervalMs) {
    const timer = setInterval(fn, intervalMs);
    return () => clearInterval(timer);
  }
}
