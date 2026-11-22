/**
 * source-manager.js — 音源管理器
 *
 * 职责：
 * - 注册/管理多个 MusicSource 实例
 * - 切换当前活跃音源
 * - 统一事件转发给 UI 层
 * - 跨源歌词/封面获取（当前源没有时，用其他源补全）
 *
 * 使用方式：
 *   const manager = new SourceManager();
 *   manager.register(new LocalFileSource());
 *   manager.register(new MPRISSource());
 *   await manager.switchTo('local');
 *   manager.on('trackChange', (track) => { ... });
 */

import { MusicSource } from './music-source.js';

/**
 * 网易云后台源的默认服务器地址。
 *
 * 指向社区公开托管的 NeteaseCloudMusicApi 实例（Binaryify 逆向版 API，
 * 非网易官方开放平台）。实测其 /search、/lyric、/song/detail 均可用且
 * CORS 开放，适合作为歌词/封面/搜索时长的兜底来源。
 * 用户可在设置里填自建地址覆盖；该公开实例可能限流或随时下线。
 */
const DEFAULT_NETEASE_SERVER = 'https://msapi.awup.cn';

export class SourceManager {
  /**
   * @param {PlaybackState} [playback] 单一真相来源。提供后，本管理器会把
   *        所有音源事件写进它，UI 只需订阅 PlaybackState 渲染。
   */
  constructor(playback = null) {
    this.sources = new Map();     // id → MusicSource
    this.activeSource = null;      // 当前活跃音源
    this.config = {};              // 各音源配置，从 localStorage 加载
    this.playback = playback;      // 单一真相来源（可为 null，则只走事件）

    // 统一事件监听
    this._listeners = {
      trackChange:    [],
      stateChange:    [],
      positionUpdate: [],
      sourceChange:   [],  // 活跃音源切换
      error:          [],
    };

    // 当前曲目缓存
    this.currentTrack = null;
  }

  // ─── 事件系统 ───

  on(event, callback) {
    if (this._listeners[event]) {
      this._listeners[event].push(callback);
    }
    return this;
  }

  _emit(event, data) {
    if (this._listeners[event]) {
      for (const cb of this._listeners[event]) {
        try { cb(data); } catch (e) { console.error(`[SourceManager] ${event} handler:`, e); }
      }
    }
  }

  // ─── 音源注册 ───

  /**
   * 注册一个音源。
   *
   * @param {MusicSource} source
   * @param {{switchable?: boolean}} [opts]
   *   switchable=false 表示"后台资源"：它只被 fetchLyrics/fetchCoverArt
   *   按 id 调用，不出现在模式列表里，也不能被 switchTo 切进去。
   *   网易云 / QQ / 酷狗 就是这一类 —— 它们 canControl=false，
   *   一旦作为模式被选中，灵动岛会陷入"无法控制任何东西"的状态。
   */
  register(source, opts = {}) {
    if (!(source instanceof MusicSource)) {
      throw new Error('Must be a MusicSource instance');
    }
    const switchable = opts.switchable !== false;
    this._switchable = this._switchable || new Set();
    this.sources.set(source.id, source);
    if (switchable) this._switchable.add(source.id);
    console.log(`[SourceManager] Registered ${switchable ? 'mode' : 'lyrics-provider'}: ${source.id} (${source.name})`);
  }

  /** 可切换的模式列表（不含后台歌词源） */
  getAvailableSources() {
    // 展示顺序：系统音源（默认）→ Spotify → 其它 → 本地文件（放最后）
    const order = ['smtc', 'mpris', 'spotify', 'local'];
    const rank = (id) => {
      const i = order.indexOf(id);
      return i === -1 ? order.length - 1 : i;   // 未知源排在 local 之前
    };

    return Array.from(this.sources.values())
      .filter(s => this._switchable && this._switchable.has(s.id))
      .sort((a, b) => rank(a.id) - rank(b.id))
      .map(s => ({
        id: s.id,
        name: s.name,
        connected: s.connected,
        capabilities: s.capabilities,
      }));
  }

  /** 该 id 是否可以作为模式切换 */
  isSwitchable(sourceId) {
    return !!(this._switchable && this._switchable.has(sourceId));
  }

  // ─── 音源切换 ───

  /**
   * 切换模式 —— 全应用唯一的模式切换入口。
   *
   * 顺序很重要，旧实现的问题是「只停自己的音频、从不停系统播放器」，
   * 并且切换后不重置 UI 状态，导致标题残留成上一首歌。现在固定为：
   *   1. 停掉旧模式的播放（避免切走后还在响）
   *   2. 断开旧模式
   *   3. 清空播放状态（灵动岛立刻反映"已切换"）
   *   4. 连接新模式
   *   5. 拉一次新模式状态并发布
   *
   * @param {string} sourceId
   * @param {{pauseCurrent?: boolean}} [opts] pauseCurrent=false 用于初始化
   * @returns {Promise<boolean>}
   */
  async switchTo(sourceId, opts = {}) {
    const source = this.sources.get(sourceId);
    if (!source) {
      throw new Error(`Unknown source: ${sourceId}`);
    }

    // 已经是这个源：直接返回，不拆不建。
    //
    // 原先缺少这个短路，切到"当前已激活的同一个源"也会走完整流程 ——
    // 先 disconnect 再 connect。对 SMTC 这类需要拉起外部进程的源，
    // 等于每次重切都把 87 MB 的 Bridge 杀掉再拉起；
    // 而一旦中间某一步失败（或 connect 因故未执行），
    // Bridge 就永久缺失，所有控制命令都回 "bridge 未运行"。
    if (this.activeSource && this.activeSource.id === sourceId && source.connected) {
      return true;
    }

    const prev = this.activeSource;
    const pauseCurrent = opts.pauseCurrent !== false;

    // ── 1/2. 旧的先停再断 ──
    if (prev && prev.connected) {
      if (pauseCurrent) {
        // 优先用 suspendForSwitch：它有"暂停但保留播放位置与文件信息"的语义，
        // 切回来才能续上。没有该方法的源退回 pause()。
        try {
          if (typeof prev.suspendForSwitch === 'function') {
            await prev.suspendForSwitch();
          } else if (prev.capabilities.canControl) {
            await prev.pause();
          }
        } catch (e) {
          console.error('[SourceManager] suspend failed:', e);
        }
      }
      this._detachSourceEvents(prev);
      try { await prev.disconnect(); } catch (e) { console.error('[SourceManager] disconnect failed:', e); }
    }

    // ── 3. 立刻清空状态，UI 不会残留上一模式的信息 ──
    if (this.playback) this.playback.resetForNewMode(sourceId);

    // ── 4. 连新的 ──
    const config = this.config[sourceId] || {};
    let ok = false;
    try {
      ok = await source.connect(config);
    } catch (e) {
      this._emit('error', { source: sourceId, message: '连接失败: ' + (e?.message || e) });
      return false;
    }
    if (!ok) {
      this._emit('error', { source: sourceId, message: '连接失败' });
      return false;
    }

    this.activeSource = source;
    this._attachSourceEvents(source);
    this._emit('sourceChange', { id: sourceId, name: source.name });

    // ── 5. 拉一次状态并发布 ──
    await this.refreshState();

    // 能力立即发布，UI 据此决定是否禁用控制按钮
    this._publishCapabilities();

    return true;
  }

  /** 把当前源的播放状态读一次并写入 PlaybackState */
  async refreshState() {
    const source = this.activeSource;
    if (!source || !this.playback) return;
    try {
      const snap = await source.getState();
      if (!snap) return;
      if (snap.track) {
        this.currentTrack = snap.track;
        this.playback.update({ track: snap.track });
      }
      this.playback.update({
        state: snap.state,
        position: snap.position,
        duration: snap.duration,
      });
    } catch (e) {
      // 源空闲时返回 null 属正常
    }
  }

  _publishCapabilities() {
    const source = this.activeSource;
    if (!source || !this.playback) return;
    const caps = source.capabilities || {};
    this.playback.update({
      canControl: !!caps.canControl,
      canSeek: !!caps.canSeek,
    });
  }

  /** 当前模式是否支持播放控制 */
  canControl() {
    return !!(this.activeSource && this.activeSource.capabilities.canControl);
  }

  canSeek() {
    return !!(this.activeSource && this.activeSource.capabilities.canSeek);
  }

  get(sourceId) {
    return this.sources.get(sourceId);
  }

  getActiveSource() {
    return this.activeSource;
  }

  // ─── 事件桥接 ───

  _attachSourceEvents(source) {
    this._sourceHandlers = {
      trackChange: (track) => {
        // 音源归属守卫：非当前源的事件一律丢弃（切换后迟到的事件会覆盖新状态）
        if (source !== this.activeSource) return;
        this.currentTrack = track;
        if (this.playback) this.playback.update({ track });
        this._emit('trackChange', track);
      },
      stateChange: (state) => {
        if (source !== this.activeSource) return;
        if (this.playback) this.playback.update({ state });
        this._emit('stateChange', state);
      },
      positionUpdate: (pos) => {
        if (source !== this.activeSource) return;
        if (this.playback) {
          this.playback.update({
            position: pos.position,
            duration: pos.duration,
          });
        }
        this._emit('positionUpdate', pos);
      },
      error: (err) => {
        if (source !== this.activeSource) return;
        this._emit('error', { source: source.id, ...err });
      },
    };

    for (const [event, handler] of Object.entries(this._sourceHandlers)) {
      source.on(event, handler);
    }
  }

  _detachSourceEvents(source) {
    if (!this._sourceHandlers) return;
    for (const [event, handler] of Object.entries(this._sourceHandlers)) {
      source.off(event, handler);
    }
  }

  // ─── 代理方法（转发给活跃源） ───

  async getNowPlaying() {
    if (!this.activeSource) return null;
    return this.activeSource.getNowPlaying();
  }

  /**
   * 统一控制入口。不支持控制的模式会抛出可读错误，而不是静默无反应，
   * 也不再需要调用方写 `if (sourceId === 'local')` 之类的分支。
   */
  async play() {
    if (!this.activeSource) throw new Error('没有激活的模式');
    return this.activeSource.play();
  }

  async pause() {
    if (!this.activeSource) throw new Error('没有激活的模式');
    return this.activeSource.pause();
  }

  async next() {
    if (!this.activeSource) throw new Error('没有激活的模式');
    return this.activeSource.next();
  }

  async previous() {
    if (!this.activeSource) throw new Error('没有激活的模式');
    return this.activeSource.previous();
  }

  async seek(pos) {
    if (!this.activeSource) throw new Error('没有激活的模式');
    return this.activeSource.seek(pos);
  }

  /** 按当前真实状态切换播放/暂停 —— UI 的播放键统一走这里 */
  async togglePlayPause() {
    const src = this.activeSource;
    if (!src) throw new Error('没有激活的模式');
    if (!src.capabilities.canControl) {
      throw new Error(`${src.name} 不支持播放控制`);
    }
    // 以 PlaybackState 为准，而不是 src.isPlaying。
    // src.isPlaying 依赖音源自己维护，可能滞后（例如本地曲目是主程序直接
    // 调 audioEngine.play() 加载的，没有经过 LocalFileSource.play()）；
    // PlaybackState 是渲染层唯一信任的状态，用它判断方向才与界面一致。
    const playing = this.playback ? this.playback.isPlaying() : !!src.isPlaying;
    return playing ? src.pause() : src.play();
  }

  getFrequencyData() {
    if (this.activeSource) return this.activeSource.getFrequencyData();
    return null;
  }

  getCapabilities() {
    if (this.activeSource) return this.activeSource.capabilities;
    return { canControl: false, hasLyrics: false, hasCoverArt: false, hasAudioStream: false, canSeek: false };
  }

  // ─── 配置管理 ───

  setConfig(sourceId, config) {
    this.config[sourceId] = { ...(this.config[sourceId] || {}), ...config };
    this._saveConfig();
  }

  getConfig(sourceId) {
    return this.config[sourceId] || {};
  }

  _saveConfig() {
    try {
      localStorage.setItem('source-config', JSON.stringify(this.config));
    } catch (e) {
      console.warn('[SourceManager] Failed to save config:', e);
    }
  }

  _loadConfig() {
    try {
      const saved = localStorage.getItem('source-config');
      if (saved) this.config = JSON.parse(saved);
    } catch (e) {
      console.warn('[SourceManager] Failed to load config:', e);
    }
  }

  /**
   * 连接所有"后台资源"（歌词/封面来源）。
   *
   * 它们不会被 switchTo 连接（因为不作为模式），但 connect() 里会应用
   * 各自配置（网易云的 serverUrl、cookie 等）。不调用的话配置永远不生效。
   * 单个源连接失败不影响其它源 —— 例如网易云没配服务器时直接返回 false。
   */
  async connectBackgroundSources() {
    const ids = Array.from(this.sources.keys())
      .filter(id => !this.isSwitchable(id));
    const results = {};
    for (const id of ids) {
      const source = this.sources.get(id);
      const cfg = { ...(this.config[id] || {}) };
      // 网易云默认用公开托管的 NeteaseCloudMusicApi 实例（社区逆向版 API，
      // 非网易官方平台）。用户可在设置里填自建服务器地址覆盖。
      // 该实例提供搜索/歌词/歌曲详情（含封面），CORS 开放，可直接渲染进程调用。
      if (id === 'netease' && !cfg.serverUrl) {
        cfg.serverUrl = DEFAULT_NETEASE_SERVER;
        // 顺便记下来，供设置界面显示当前生效地址
        this.config.netease = { ...(this.config.netease || {}), serverUrl: DEFAULT_NETEASE_SERVER };
      }
      try {
        results[id] = await source.connect(cfg);
      } catch (e) {
        results[id] = false;
      }
    }
    console.log('[SourceManager] background sources:', JSON.stringify(results));
    return results;
  }

  // ─── 跨源歌词/封面获取 ───

  /**
   * 尝试从活跃源获取歌词，失败则用其他源搜索
   * @param {TrackInfo} track
   * @param {Array<string>} fallbackOrder — 备选源 ID 顺序，如 ['netease', 'qq', 'kugou']
   * @returns {Promise<LyricsData|null>}
   */
  async fetchLyrics(track, fallbackOrder = ['netease', 'qq', 'kugou']) {
    // 1. 先试活跃源
    if (this.activeSource?.capabilities.hasLyrics) {
      try {
        const lyrics = await this.activeSource.getLyrics(track);
        if (lyrics && lyrics.lines.length > 0) return lyrics;
      } catch (e) { /* 活跃源没有就继续找备选 */ }
    }

    // 2. 依次尝试备选源
    //
    // 注意：这里**不能**用 `!source.connected` 过滤。
    // 网易云/QQ/酷狗 是后台歌词来源，不作为模式被 switchTo 连接过，
    // connected 一直是 false —— 原来的过滤让它们永远被跳过，
    // 歌词搜索因此恒返回 null，只能退回示例歌词（"歌词一直是坏的"的根因）。
    // 这些源内部会自行判断是否已配置（如网易云需要 serverUrl）。
    for (const sourceId of fallbackOrder) {
      const source = this.sources.get(sourceId);
      if (!source || typeof source.getLyrics !== 'function') continue;
      try {
        const lyrics = await source.getLyrics(track);
        if (lyrics && lyrics.lines.length > 0) {
          console.log(`[SourceManager] Lyrics found via ${sourceId}`);
          return lyrics;
        }
      } catch (e) {
        // 继续尝试下一个源
      }
    }

    return null;
  }

  /**
   * 尝试从活跃源获取封面，失败则用其他源搜索
   */
  async fetchCoverArt(track, fallbackOrder = ['netease', 'qq', 'kugou']) {
    // 1. 先试活跃源
    if (this.activeSource?.capabilities.hasCoverArt) {
      try {
        const url = await this.activeSource.getCoverArt(track);
        if (url) return url;
      } catch (e) { /* 继续找备选 */ }
    }

    // 2. 依次尝试备选源（同样不因 connected 为假而跳过，理由见 fetchLyrics）
    for (const sourceId of fallbackOrder) {
      const source = this.sources.get(sourceId);
      if (!source || typeof source.getCoverArt !== 'function') continue;
      try {
        const url = await source.getCoverArt(track);
        if (url) {
          console.log(`[SourceManager] Cover art found via ${sourceId}`);
          return url;
        }
      } catch (e) {
        // 继续
      }
    }

    return null;
  }
}
