/**
 * main.js - 应用入口 + 灵动岛状态机管理
 * 状态: idle, playing, lyrics, visualizer
 * Electron: 文件对话框、键盘快捷键、播放列表、封面提取、外部歌词
 * v1.2: 集成 SourceManager 多音源支持
 */

import { AudioEngine } from './audio-engine.js';
import { LyricsEngine } from './lyrics-engine.js';
import { Visualizer } from './visualizer.js';
import { CoverExtractor } from './cover-extractor.js';
import { SourceManager } from './sources/source-manager.js';
import { LocalFileSource } from './sources/local-source.js';
import { MPRISSource } from './sources/mpris-source.js';
import { SMTCSource } from './sources/smtc-source.js';
import { SpotifySource } from './sources/spotify-source.js';
import { NetEaseSource } from './sources/netease-source.js';
import { QQMusicSource } from './sources/qq-source.js';
import { KugouSource } from './sources/kugou-source.js';
import { LyricsFetcher } from './sources/lyrics-fetcher.js';
import { PlaybackState } from './playback-state.js';

const STATE_CONFIG = {
  idle:       { width: 126, height: 37,  radius: 20 },
  playing:    { width: 420, height: 90,  radius: 28 },
  lyrics:     { width: 380, height: 240, radius: 28 },
  visualizer: { width: 380, height: 240, radius: 28 },
};

class DynamicIslandApp {
  constructor() {
    this.state = 'idle';
    this.hasAudio = false;
    this.songTitle = '未加载';
    this.songArtist = '—';
    this.playlist = [];
    this.currentIndex = -1;
    this.loopMode = 'list';
    this.audioEngine = new AudioEngine();
    this.lyricsEngine = new LyricsEngine();
    this.visualizer = null;

    // ─── 播放状态：全应用唯一真相来源 ───
    // UI 只从 this.playback 渲染，不再各自维护 songTitle/hasAudio/isPlaying。
    this.playback = new PlaybackState();

    // ─── SourceManager 初始化 ───
    // 注册两类音源：
    //   switchable 模式 —— 能播/能控，出现在模式列表里
    //   后台歌词源     —— 只被 LyricsFetcher 按 id 调用，不可切换
    this.sourceManager = new SourceManager(this.playback);

    // 可切换模式。
    // 注册顺序 = 界面展示顺序（SourceManager.getAvailableSources 也会按
    // 同一规则排序）：系统音源（默认）→ Spotify → 本地文件（放最后）。
    this.sourceManager.register(new SMTCSource());
    this.sourceManager.register(new MPRISSource());
    this.sourceManager.register(new SpotifySource());
    this.sourceManager.register(new LocalFileSource(this.audioEngine, this.lyricsEngine));

    // 后台歌词/封面来源（网易云 → QQ → 酷狗，由 LyricsFetcher 顺序调用）。
    // 它们 canControl=false，作为模式切进去会让灵动岛完全失控，
    // 因此标记 switchable:false —— 既能被 fetchLyrics 找到，又不会出现在模式列表。
    this.sourceManager.register(new NetEaseSource(), { switchable: false });
    this.sourceManager.register(new QQMusicSource(), { switchable: false });
    this.sourceManager.register(new KugouSource(), { switchable: false });

    this.lyricsFetcher = new LyricsFetcher(this.sourceManager);
    this._externalPollTimer = null;
    // 先留空：由 _bootstrapSource() 决定默认模式（系统音源优先）。
    // 不要在这里写死 'local'，否则默认模式就变成本地了。
    this._activeSourceId = null;
    this.hasAudio = false;
    // 渲染状态签名：用于区分"状态真的变了"与"只是进度在走"（见 _renderFromState）
    this._renderSig = '';
    // 歌词来源记账：
    //   _localLrcPath   已读取过的本地 lrc 路径（避免每帧重读）
    //   _lyricsLoadedKey 已**成功装载**歌词的曲目键（决定要不要重新取）
    //   _lyricsPendingKey 已发出请求但还没回来的曲目键（避免并发重复请求）
    this._localLrcPath = undefined;
    this._lyricsLoadedKey = '';
    this._lyricsPendingKey = '';
    // 歌词挂钟推进（统一的显示位置时钟，见 _lyricPosition）
    this._lyricClockKey = '';
    this._lyricElapsed = 0;
    this._lyricLastTs = 0;
    this._lastReportedPos = 0;
    // 拖动 seek 支持：当前外部源是否上报过真实 timeline（能否拖动的依据）
    this._extHasTimeline = false;
    this._pendingSeek = null;
    // 跨源搜索时长（量程兜底链的第二环，见 _fetchSearchDuration）
    this._searchDuration = 0;
    this._searchDurationKey = '';
    // 客户端自报时长不可信标记（按曲目键复位，见 _onPositionUpdated）
    this._clientDurBad = false;
    this._clientDurBadKey = '';

    this._initElements();
    this._initAudioCallbacks();
    this._initEvents();
    this._initSourceEvents();
    this._initStarfield();
    this._applyStateStyle('idle');
    this._showContent('idle');

    // 订阅 Bridge 频谱数据流（系统音源模式可视化，见 _enterExternalVisualizer）
    this._initSpectrumFeed();
    this._initAppearance();

    // 启动时激活默认模式（系统音源优先，见 _defaultSourceId）。
    // 不做这一步的话 sourceManager.activeSource 一直是 null，
    // 所有控制命令都会落到"没有激活的模式"上 —— 表现为点了没反应。
    this._bootstrapSource();
  }

  /**
   * 外观设置：启动时读取配置并应用，监听运行时变更。
   * appearance = { scale: 1.0, bgColor: '#000000', vizPlugin: 'bars' }
   */
  async _initAppearance() {
    // 启动时应用
    if (window.electronAPI?.appearance) {
      try {
        const appearance = await window.electronAPI.appearance.get();
        this._applyAppearance(appearance);
      } catch (e) {
        console.warn('[main] 读取外观配置失败:', e);
      }

      // 监听运行时变更（设置面板修改 → 实时生效）
      window.electronAPI.appearance.onChanged((appearance) => {
        this._applyAppearance(appearance);
      });
    }

    // 可视化插件热重载：主进程监听 viz-plugins/ 目录变更
    if (window.electronAPI?.viz?.onPluginChanged) {
      window.electronAPI.viz.onPluginChanged(async (name) => {
        if (this.visualizer) {
          const fileContent = await window.electronAPI.viz.readPlugin(name);
          await this.visualizer.reloadPlugin(name, fileContent);
        }
      });
    }
  }

  /**
   * 应用外观配置到主窗口。
   * scale     — 岛尺寸缩放系数（0.8 ~ 1.5）
   * bgColor   — 岛背景色（CSS 颜色字符串）
   * vizPlugin — 可视化插件名
   */
  _applyAppearance(appearance) {
    if (!appearance) return;
    this._appearance = appearance;

    // 缩放：修改 STATE_CONFIG 的原始值（乘 scale）
    if (appearance.scale && appearance.scale !== 1.0) {
      const s = appearance.scale;
      // 保存原始值（仅第一次）
      if (!this._origStateConfig) {
        this._origStateConfig = JSON.parse(JSON.stringify(STATE_CONFIG));
      }
      for (const key of Object.keys(this._origStateConfig)) {
        STATE_CONFIG[key].width  = Math.round(this._origStateConfig[key].width  * s);
        STATE_CONFIG[key].height = Math.round(this._origStateConfig[key].height * s);
        STATE_CONFIG[key].radius = Math.round(this._origStateConfig[key].radius * s);
      }
      // 立即应用当前状态的尺寸
      this._applyStateStyle(this.state);
    }

    // 背景色
    if (appearance.bgColor) {
      this.island.style.background = appearance.bgColor;
    }

    // 可视化插件
    if (appearance.vizPlugin && this.visualizer) {
      this.visualizer.setPlugin(appearance.vizPlugin);
    }
  }

  /**
   * 订阅 SMTC Bridge 的频谱数据流（只订阅一次，应用生命周期内有效）。
   * 数据帧直接转交给当前的可视化实例；可视化不存在时仅更新时间戳
   * （这样频谱可视化中途打开也能立刻拿到最新一帧，不用等下一帧）。
   */
  _initSpectrumFeed() {
    if (!window.electronAPI?.smtc?.onSpectrum) return;   // 非 Electron / 非 Windows
    window.electronAPI.smtc.onSpectrum((data) => {
      this._lastSpectrumTs = performance.now();
      if (this.visualizer && this.visualizer.mode === 'external') {
        this.visualizer.feedSpectrum(data.bars || [], data.rms || 0);
      }
    });
  }

  /** 当前是否应该用外部（Bridge）频谱：系统音源模式 */
  _isExternalVisualizerSource() {
    return this._activeSourceId === 'smtc' && !!window.electronAPI?.smtc;
  }

  /** 发 SpectrumStart（Bridge 侧开始推频谱帧）；ack 失败立即降级（旧版 Bridge/未运行） */
  async _spectrumStart() {
    try {
      const r = await window.electronAPI?.smtc?.spectrumStart?.();
      if (r && r.ok === false) {
        // 旧版 Bridge 会回 "unsupported action: SpectrumStart"；
        // Bridge 未运行回 "bridge not running" —— 都直接降级，不空等看门狗
        this._degradeVisualizer('当前 SMTC Bridge 不支持频谱，已恢复背景');
      }
    } catch (e) {
      console.warn('[app] SpectrumStart 失败:', e?.message || e);
      this._degradeVisualizer('频谱启动失败，已恢复背景');
    }
  }

  /** 发 SpectrumStop（离开频谱界面/切走音源时停止推流，省 CPU） */
  _spectrumStop() {
    try { window.electronAPI?.smtc?.spectrumStop?.(); }
    catch { /* 忽略：Bridge 不在时本来就推不了流 */ }
  }

  /**
   * 默认模式：优先系统音源（Windows SMTC / Linux MPRIS）。
   * 用户要求默认自动开启系统音源，本地文件模式排在最后（按需再切过去）。
   * 系统音源在这个平台上不可用（或未注册）时退回本地。
   */
  _defaultSourceId() {
    const prefer = this.isElectron
      ? (navigator.platform.startsWith('Win') ? 'smtc' : 'mpris')
      : null;
    if (prefer && this.sourceManager.isSwitchable(prefer)) return prefer;
    return 'local';
  }

  /** 启动时把当前模式真正连上（pauseCurrent=false，避免误停系统播放器） */
  async _bootstrapSource() {
    try {
      // 后台歌词/封面来源先连接，让它们的配置（网易云 serverUrl 等）生效。
      // 它们不参与模式切换，但歌词搜索要靠它们。
      await this.sourceManager.connectBackgroundSources();

      const startId = this._activeSourceId || this._defaultSourceId();
      this._activeSourceId = startId;
      await this.sourceManager.switchTo(startId, { pauseCurrent: false });
      if (startId === 'local') this._restoreLocalState();
    } catch (e) {
      console.error('[app] 初始化模式失败:', e);
    }
  }

  /**
   * 把本地模式已加载的曲目信息恢复到 PlaybackState。
   *
   * 切走本地时音频被 dispose（解码数据一并丢弃），所以这里先让音源重新
   * 加载上次的文件并定位到暂停位置，再把结果写进 PlaybackState。
   * 语义与"切走时暂停"一致：切回来是同一首歌、同一进度，但不自动播放。
   */
  async _restoreLocalState() {
    const item = (this.playlist && this.currentIndex >= 0)
      ? this.playlist[this.currentIndex]
      : null;
    if (!item) return;   // 从未加载过曲目，保持空状态

    const source = this.sourceManager.get('local');
    if (!source) return;

    // 引擎里没有音频（切换模式后已被 dispose）时，重新加载一次
    if (!source.audioEngine || !source.audioEngine.audioBuffer) {
      const ok = await source.restoreLastTrack();
      if (!ok) return;
    }

    const artist = this.playlist.length > 1
      ? (this.currentIndex + 1) + '/' + this.playlist.length
      : '未知艺术家';

    this.playback.update({
      modeId: 'local',
      track: {
        title: item.name,
        artist,
        album: '',
        coverUrl: source._currentCoverUrl || null,
        source: 'local',
      },
      state: source.audioEngine.isPlaying ? 'playing' : 'paused',
      position: source.audioEngine.getCurrentTime ? source.audioEngine.getCurrentTime() : 0,
      duration: source.audioEngine.duration || 0,
      canControl: true,
      canSeek: true,
    });
  }

  _initElements() {
    this.island = document.getElementById('island');
    this.contents = {
      idle: document.getElementById('content-idle'),
      playing: document.getElementById('content-playing'),
      lyrics: document.getElementById('content-lyrics'),
      visualizer: document.getElementById('content-visualizer'),
    };
    this.cover = document.getElementById('cover');
    this.playingTitle = document.getElementById('playing-title');
    this.playingArtist = document.getElementById('playing-artist');
    this.progressTrack = document.getElementById('progress-track');
    this.progressBar = document.getElementById('progress-bar');
    this.progressHandle = document.getElementById('progress-handle');
    this.currentTimeDisplay = document.getElementById('current-time');
    this.totalTimeDisplay = document.getElementById('total-time');
    this.playPauseBtn = document.getElementById('play-pause-btn');
    this.lyricsBtn = document.getElementById('lyrics-btn');
    this.visualizerBtn = document.getElementById('visualizer-btn');
    this.prevBtn = document.getElementById('prev-btn');
    this.nextBtn = document.getElementById('next-btn');
    this.lyricsTitle = document.getElementById('lyrics-title');
    this.lyricCurrent = document.getElementById('lyric-current');
    this.lyricNext = document.getElementById('lyric-next');
    this.lyricsCloseBtn = document.getElementById('lyrics-close-btn');
    this.vizTitle = document.getElementById('viz-title');
    this.vizCanvas = document.getElementById('viz-canvas');
    this.vizCloseBtn = document.getElementById('viz-close-btn');
    this.uploadArea = document.getElementById('upload-area');
    this.fileInput = document.getElementById('file-input');
    this.sampleBtn = document.getElementById('sample-btn');
    this.starfield = document.getElementById('starfield');
    this.isElectron = !!window.electronAPI;
  }

  _initAudioCallbacks() {
    // 用 onTick 订阅而不是给 onUpdate 赋值 —— 后者会被 LocalFileSource.connect
    // 覆盖掉（两处都需要监听每帧更新），导致 PlaybackState 收不到位置更新。
    this.audioEngine.onTick(() => {
      if (this._activeSourceId !== 'local') return;

      const playing = this.audioEngine.isPlaying;

      // 同步音源自身的 isPlaying。
      // _loadPlaylistItem 是直接调 audioEngine.play() 的，绕过了
      // LocalFileSource.play()，所以音源的 isPlaying 会一直是 false；
      // 而 SourceManager.togglePlayPause() 正是读它来决定发 pause 还是 play ——
      // 不同步的话，点"暂停"实际会发出 play（本地暂停失效的根因）。
      const localSource = this.sourceManager.get('local');
      if (localSource && localSource.isPlaying !== playing) {
        localSource._setPlaying(playing ? 'playing' : 'paused');
      }

      this.playback.update({
        position: this.audioEngine.getCurrentTime(),
        duration: this.audioEngine.duration || 0,
        state: playing ? 'playing' : 'paused',
      });
    });
    this.audioEngine.onPlayEnded(() => { this._onPlayEnded(); });
  }

  // ─── SourceManager 事件 ───

  _initSourceEvents() {
    // ─── 统一渲染入口 ───
    // 所有 UI 变化都由 PlaybackState 驱动：音源事件先写入 PlaybackState，
    // 再由它合并同帧的多次更新后调用 _renderFromState()。
    // 这样"切模式后状态没刷新"这类问题从结构上就不会再出现。
    this.playback.onRender((snap) => this._renderFromState(snap));

    // 仍然监听 trackChange 以触发歌词/封面这类副作用（不是状态渲染）
    this.sourceManager.on('trackChange', (data) => this._onTrackChanged(data));
    this.sourceManager.on('sourceChange', (data) => {
      this._onSourceSwitched(data);
      if (data.id === 'local') {
        // 切回本地模式：先恢复曲目信息（切走时音频被 dispose，状态是空的），
        // 再**整体刷新一次**，让标题/封面/歌词一次性切到本地来源。
        // 不这样做的话歌词会停留在上一个模式（系统音源）的结果上。
        this._restoreLocalState().finally(() => this._forceRender());
      } else {
        this._forceRender();
      }
    });

    // 监听来自主进程的音源切换
    if (this.isElectron) {
      window.electronAPI.onSourceSwitched?.((sourceId) => this.switchSource(sourceId));
    }
  }

  /**
   * 强制整体重绘一次。
   *
   * 模式切换后必须调用它：PlaybackState 只在**字段变化**时广播，
   * 而"切模式"可能不改变任何字段（例如两边的曲目名恰好相同），
   * 于是渲染回调不触发，界面就停留在上一个模式的内容上
   * —— 这正是"歌词还是系统音源的"这类现象的成因。
   */
  _forceRender() {
    this._renderFromState(this.playback.getSnapshot());
  }

  /**
   * 唯一的渲染函数：把 PlaybackState 的快照映射到界面。
   *
   * ── 分两层渲染（重要）──
   * 播放时进度每帧都在变，如果每帧都跑"歌词决策 / 封面搜索 / 内容区切换"
   * 这类重活，会有两个后果：
   *   1. 每秒执行几十次，白耗性能；
   *   2. 更糟的是每帧都去重新决定歌词来源，异步结果互相覆盖 ——
   *      系统音源的歌词刚装载就被本地那首覆盖掉（用户实测的现象）。
   *
   * 所以这里按"状态签名"分岔：
   *   签名变了（换歌/换模式/播放状态变化）→ 跑完整渲染
   *   签名没变（只是进度在走）        → 只刷新进度与歌词时间轴
   */
  _renderFromState(snap) {
    if (!snap) return;

    const track = snap.track || {};
    const title = track.title || '';
    const artist = track.artist || '';

    // 信号里**不含** position/duration —— 它们每帧都变
    const sig = [
      snap.modeId, title, artist, snap.state,
      snap.canControl, snap.canSeek, snap.hasTrack,
      track.coverUrl || '',
    ].join('\u0001');

    const stateChanged = sig !== this._renderSig;

    if (stateChanged) {
      this._renderSig = sig;

      // ① 标题 / 艺术家
      if (title) {
        this.songTitle = title;
        this.songArtist = artist || '—';
        this._updateSongInfo();
      }

      // ② 歌词来源：本地读同名 .lrc（不联网），其它模式联网搜索。
      //    只在状态变化时决定，避免每帧重复决策导致异步结果互相覆盖。
      this._applyLyricsForMode(snap);

      // ③ 封面：没有内嵌封面时去搜一张（同样只在状态变化时做）
      if (snap.hasTrack && !track.coverUrl) this._resolveCover(track);

      // ③' 时长：客户端不报 timeline 时，从 QQ/酷狗搜索结果拿真实时长
      if (snap.hasTrack && this._activeSourceId !== 'local') this._fetchSearchDuration(track);

      // ④ 封面显示
      if (track.coverUrl) {
        this.cover.style.background = `url("${track.coverUrl}") center/cover`;
        this.cover.classList.add('has-cover');
      } else {
        this.cover.style.background = '';
        this.cover.classList.remove('has-cover');
      }

      // ⑤ 播放/暂停图标
      this._updatePlayPauseIcon(snap.state === 'playing');

      // ⑥ 内容区：有曲目显示面板，否则回到胶囊
      if (snap.hasTrack) {
        if (this.state === 'idle') this._transitionTo('playing');
      } else if (this.state === 'playing') {
        this._transitionTo('idle');
      }

      // ⑦ 控制按钮按能力启用/禁用
      this._applyControlAvailability(snap.canControl, snap.canSeek);
    }

    // 每帧都会变化的部分：进度与歌词时间轴
    this._onPositionUpdated({ position: snap.position, duration: snap.duration });
  }

  /** 本地文件没有内嵌封面时，去网易云/QQ/酷狗搜一张 */
  async _resolveCover(track) {
    if (!track?.title) return;
    try {
      const url = await this.sourceManager.fetchCoverArt(track);
      if (!url) return;
      this.cover.style.background = `url("${url}") center/cover`;
      this.cover.classList.add('has-cover');
    } catch (e) {
      console.warn('[app] 封面搜索失败:', e?.message || e);
    }
  }

  /**
   * 换歌时异步获取搜索时长（QQ → 酷狗）。
   * 结果存入 _searchDuration 供 _onPositionUpdated 的量程链使用；
   * 曲目已切换时丢弃过期结果。
   */
  async _fetchSearchDuration(track) {
    const key = (track?.title || '') + '|' + (track?.artist || '');
    if (!track?.title || key === this._searchDurationKey) return;
    this._searchDurationKey = key;
    this._searchDuration = 0;
    for (const id of ['qq', 'kugou']) {
      const source = this.sourceManager.get(id);
      if (typeof source?.getDuration !== 'function') continue;
      try {
        const d = await source.getDuration(track);
        if (d > 0) {
          if (key === this._searchDurationKey) this._searchDuration = d;
          return;
        }
      } catch { /* 试下一个源 */ }
    }
  }

  /**
   * 歌词装载 —— 关键设计：**只按"曲目"判断，不把"模式"混进去**。
   *
   * 为什么：切换模式时歌并没有变。如果去重键里带上 modeId，切一次就会
   * 重新取一次歌词，于是刚切过去的模式会把歌词换成自己那首的结果
   * （实测现象：切到系统音源后，显示的却是本地那首歌的歌词）。
   *
   * 现在的规则：
   *   - 曲目变化（title|artist 变）→ 取一次歌词
   *     · 本地模式：读音频同目录的同名 .lrc，不联网
   *     · 其它模式：跨源联网搜索
   *   - 只是切模式、曲目没变 → 不重新取，界面也不会被换掉
   */
  _applyLyricsForMode(snap) {
    const modeId = snap.modeId;
    const track = snap.track || {};

    // 本地模式的 .lrc 记账：切回本地时若文件没变就不必重读
    if (modeId === 'local') {
      const localSource = this.sourceManager.get('local');
      const filePath = localSource && localSource.currentFilePath;
      if (filePath) {
        if (filePath !== this._localLrcPath) {
          this._localLrcPath = filePath;
          this._loadLocalLyrics(filePath);
        }
        return;
      }
      if (this._localLrcPath !== null) {
        this._localLrcPath = null;   // 拖放来的 File 没有磁盘路径
        this._clearLyrics('未找到同名 .lrc 文件');
      }
      return;
    }

    if (!track.title) return;   // 模式切换瞬间的空快照，不触发搜索

    // 离开本地模式：清掉 .lrc 记账，让下次切回来重新读取
    this._localLrcPath = undefined;

    // 去重键**不含模式**：切模式不代表换歌，不该重新取歌词。
    //
    // 关键：_lyricsLoadedKey 记录的是"**当前已装载**的歌词属于哪首歌"，
    // 而不是"上次请求过哪首歌"。原先在请求前就写键，会踩到一个隐蔽的坑：
    // 切模式时 PlaybackState 用 requestAnimationFrame 合并更新，
    // resetForNewMode 与随后的 refreshState 常落在同一帧，渲染只跑一次；
    // 但若某一帧先收到标题为空的快照，键就会被空标题的兜底值占位，
    // 等真实标题到达时 key === lastKey 直接 return —— 永远不取歌词。
    // 现在只有**成功装载后**才更新键，因此上述情形会正常触发一次请求。
    const trackKey = track.title + '|' + (track.artist || '');
    if (trackKey === this._lyricsLoadedKey) return;

    // 若已经为这首歌发过请求（在途），不重复发起
    if (trackKey === this._lyricsPendingKey) return;
    this._lyricsPendingKey = trackKey;

    this.lyricsFetcher.fetchLyrics(track).then((lyrics) => {
      if (this._lyricsPendingKey === trackKey) this._lyricsPendingKey = '';
      // 异步返回后校验"歌还没换"，避免把上一首的结果写进来
      const currentKey = (this.playback.track.title || '') + '|' + (this.playback.track.artist || '');
      if (currentKey !== trackKey) return;   // 已经换歌，丢弃
      if (lyrics && lyrics.lines && lyrics.lines.length > 0) {
        this.lyricsEngine.setLyricsLines(lyrics.lines);
        this._lyricsLoadedKey = trackKey;    // 记录"已装载"
      } else {
        this._clearLyrics('未找到歌词');
        this._lyricsLoadedKey = trackKey;    // 空结果也算已处理，避免反复请求
      }
    }).catch((e) => {
      if (this._lyricsPendingKey === trackKey) this._lyricsPendingKey = '';
      console.warn('[app] 歌词搜索失败:', e?.message || e);
    });
  }

  /** 读取同名 .lrc 并装载；没有则清空并提示 */
  async _loadLocalLyrics(audioFilePath) {
    try {
      const lrcText = await window.electronAPI.findSiblingLrc(audioFilePath);
      // 回调期间模式可能已切换，丢弃过期结果
      if (this.playback.modeId !== 'local') return;
      if (lrcText) {
        this.lyricsEngine.setLyrics(lrcText);
        this._showToast('已加载同名歌词文件');
        // 本地 lrc 与联网歌词是两套来源，切到其它模式时按曲目键重新判断即可，
        // 这里把联网侧的"已装载"标记清掉，避免误判为"这首歌已经有歌词了"。
        this._lyricsLoadedKey = '';
      } else {
        this._clearLyrics('未找到同名 .lrc 文件');
      }
    } catch (e) {
      console.warn('[app] 读取同名 lrc 失败:', e?.message || e);
    }
  }

  /**
   * 清空歌词。**不用内置示例歌词** —— 显示"夜空中最亮的星"会让人以为
   * 歌曲是那一首。保留示例歌词仅用于 web 版的演示。
   */
  _clearLyrics(hint) {
    this.lyricsEngine.setLyricsLines([]);
    this._lastLyricIndex = -1;
    if (this.lyricCurrent) this.lyricCurrent.textContent = '♪ ♪ ♪';
    if (this.lyricNext) this.lyricNext.textContent = hint || '';
  }

  /** 根据当前模式的能力启用/禁用控制按钮 */
  _applyControlAvailability(canControl, canSeek) {
    for (const btn of [this.playPauseBtn, this.prevBtn, this.nextBtn]) {
      if (!btn) continue;
      btn.disabled = !canControl;
      btn.style.opacity = canControl ? '' : '0.35';
      btn.style.cursor = canControl ? '' : 'not-allowed';
      btn.title = canControl ? btn.title.replace('（当前模式不支持）', '')
                             : btn.title.replace('（当前模式不支持）', '') + '（当前模式不支持）';
    }
    // v1.3.10：不支持拖动进度的音源直接藏把手 —— 不给"能拖"的暗示，
    // 也不必等 mousedown 后弹 toast（拖动入口的 toast 仍保留兜底）
    if (this.progressHandle) {
      this.progressHandle.style.display = canSeek ? '' : 'none';
    }
  }

  _onTrackChanged(data) {
    const track = data.track || data;
    if (!track) return;

    // 音源归属守卫：外部音源（SMTC/MPRIS/…）的事件是异步到达的，
    // 切换音源后仍可能有"迟到"的 trackChange，若不拦截会把刚切回来的
    // 本地曲目信息覆盖掉（表现为切回本地后标题还是系统播放器那首歌）。
    if (track.source && this._activeSourceId && track.source !== this._activeSourceId) {
      return;
    }

    this.songTitle = track.title || '未知曲目';
    this.songArtist = track.artist || '未知艺术家';
    this.hasAudio = true;
    this._updateSongInfo();

    // 封面回退搜索与跨源歌词已移到 _renderFromState()：
    // 那里是唯一渲染入口，能从任何状态更新路径（音源事件 / 模式切换 /
    // 本地恢复）统一触发，避免"某条路径忘了取歌词"。
  }

  // 说明：原 _onSourceStateChanged() 已删除 —— 播放状态现在由
  // PlaybackState 统一持有并驱动渲染（见 _renderFromState）。

  /**
   * 进度更新 —— 本地与外部模式统一走这里，数据来自 PlaybackState。
   *
   * 原实现有两个入口且互相排斥（本地走 AudioEngine.onUpdate，外部走
   * SourceManager 事件），于是任何一处漏掉就会出现"进度条不动"。
   * 现在只有一个入口，且不做模式判断。
   */
  _onPositionUpdated(data) {
    const position = (data && data.position !== undefined) ? data.position : this.playback.position;
    let duration = (data && data.duration !== undefined) ? data.duration : this.playback.duration;

    // 外部音源不一定提供时长：实测网易云上报的 timeline 是 position=0、duration=0。
    // 原实现 `if (!(duration > 0)) return;` 把整段逻辑（含歌词推进）都跳过了 ——
    // 于是这类客户端永远不显示歌词、进度条也不动。
    // 现在拆开处理：进度条需要时长才画，歌词只需要位置就能跟随。
    //
    // 客户端自报时长的可信度校验：QQ 对部分曲目（实测《Old One》）自报的
    // duration 是错的（真实 7:31 报成 21.7s）。播放位置一旦超过自报时长
    // （+2s 容差），即判定该时长不可信，本曲内不再采用，降级用搜索时长。
    // 换歌（title|mode 键变化）自动复位。
    const durKey = (this.playback.track?.title || '') + '|' + (this.playback.modeId || '');
    if (durKey !== this._clientDurBadKey) {
      this._clientDurBadKey = durKey;
      this._clientDurBad = false;
    }
    if (position > 0 && duration > 0 && position > duration + 2) {
      this._clientDurBad = true;
    }
    if (this._clientDurBad) duration = 0;   // 不可信 → 走搜索/歌词/兜底链

    if (!(duration > 0)) {
      // 跨源搜索时长：QQ/酷狗的搜索接口自带歌曲时长（秒级精度），
      // 比歌词末行推断准得多。_fetchSearchDuration() 在换歌时异步取。
      duration = this._searchDuration || 0;
    }
    if (!(duration > 0)) {
      // 用歌词最后一行的时间戳兜底，让进度条至少有个可用的量程
      duration = this._lyricDerivedDuration();
    }
    if (!(duration > 0)) {
      // 最终兜底：三个来源都拿不到时长时给一个近似量程 ——
      // 刻度不准但时间在走；客户端一旦上报真实时长会立即覆盖。
      duration = 240;
    }

    // 显示位置统一走挂钟时钟（见 _lyricPosition）：
    //   - 无 timeline 的客户端（网易云/酷狗）：时钟独立推进
    //   - 有 timeline 的客户端（QQ/Spotify）：真实位置只做"锚点"，
    //     事件之间的间隙由时钟平滑补齐 —— QQ 的事件间隔不均（实测
    //     会停滞数秒再突变，且夹杂 position=0 的上报），直接采用
    //     上报值会 Freeze→跳→Freeze。
    const hasRealPosition = position > 0;
    if (hasRealPosition && this._activeSourceId !== 'local') {
      // 记录当前外部源提供过真实 timeline —— 它是"能否拖动"的依据
      this._extHasTimeline = true;
    }
    const displayPos = this._lyricPosition(position);

    // 拖动 seek 的确认器：客户端一旦上报真实位置且与拖动目标偏差超过
    // 3 秒（600ms 宽限，约一个轮询周期），判定该客户端忽略了 Seek 命令
    // —— 回退到跟随真实位置并提示。偏差在 3 秒内视为生效。
    if (this._pendingSeek) {
      const ps = this._pendingSeek;
      const elapsed = performance.now() - ps.at;
      if (hasRealPosition) {
        if (Math.abs(position - ps.target) <= 3) {
          this._pendingSeek = null;                    // 确认生效
        } else if (elapsed > 600) {
          this._pendingSeek = null;
          this._showToast('当前播放器不支持进度拖动');   // 位置没跳，回退显示
        }
      } else if (elapsed > 3000) {
        this._pendingSeek = null;                      // 无 timeline，无法验证，静默放弃
      }
    }

    if (duration > 0) {
      // v1.3.10 进度渲染改为 JS 弹性跟随（见 _ensureProgressLoop）：
      // 目标值在这里只做记录，实际画法由 rAF 循环以"快出发→缓到达"的
      // 指数缓动逼近 —— 白色把手与五彩条共用同一个显示值，绝不会各走各的。
      this._progressTarget = Math.min(1, Math.max(0, displayPos / duration));
      this._ensureProgressLoop();
      // 时间文本仍走 500ms 节流（文本变化本身就是 1Hz）
      const nowTs = performance.now();
      if (!this._lastTextTs || nowTs - this._lastTextTs >= 500) {
        this._lastTextTs = nowTs;
        this.currentTimeDisplay.textContent = this._formatTime(displayPos);
        const totalStr = this._formatTime(duration);
        if (totalStr !== this._lastTotalStr) {
          this._lastTotalStr = totalStr;
          this.totalTimeDisplay.textContent = totalStr;
        }
      }
    }

    // 歌词跟随：与进度条同一时钟（不依赖时长）
    const result = this.lyricsEngine.getDisplayLines(displayPos);
    if (this._lastLyricIndex !== result.index) {
      this._lastLyricIndex = result.index;
      this.lyricCurrent.textContent = result.current || '♪ ♪ ♪';
      this.lyricCurrent.classList.remove('pulse');
      void this.lyricCurrent.offsetWidth;
      this.lyricCurrent.classList.add('pulse');
    }
    const nextStr = result.next || '';
    if (nextStr !== this._lastNextLyric) {
      this._lastNextLyric = nextStr;
      this.lyricNext.textContent = nextStr;
    }
  }

  /**
   * 进度弹性跟随循环（v1.3.10）。
   *
   * 之前：五彩条每帧 scaleX + 0.12s CSS linear 过渡，把手 500ms 一步 +
   * 0.5s 过渡 —— 两条过渡各自重启动，把手"平滑"但条是阶跃的。
   * 现在：JS rAF 循环维护唯一显示值 _progressShown，向目标值 _progressTarget
   * 做帧率无关的指数逼近（k=14/s：出发快、到达缓，肉眼是"弹到位"的动感），
   * 条（scaleX）与把手（translateX px）同帧同值更新，且都是纯合成属性。
   *
   * 停止条件：已追上目标且目标不再前进（暂停/停止）时自动歇帧，
   * 播放中目标持续前进则循环常驻（每帧一次 lerp，开销可忽略）。
   */
  _ensureProgressLoop() {
    if (this._progressShown < 0) this._progressShown = this._progressTarget;
    if (this._progressRaf) return;
    let last = performance.now();
    const step = () => {
      const now = performance.now();
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      // 帧率无关指数缓动：dt=16ms 时每帧收拢 ~19%，200ms 内基本到位
      const k = 1 - Math.exp(-14 * dt);
      this._progressShown += (this._progressTarget - this._progressShown) * k;
      if (Math.abs(this._progressTarget - this._progressShown) < 0.0004) {
        this._progressShown = this._progressTarget;
      }
      this._renderProgress();
      if (this._progressShown === this._progressTarget) {
        // 已到位：歇帧。目标再次前进（播放 tick）会重新 _ensureProgressLoop
        this._progressRaf = null;
        return;
      }
      this._progressRaf = requestAnimationFrame(step);
    };
    this._progressRaf = requestAnimationFrame(step);
  }

  /** 把当前显示进度画到条与把手（合成属性；把手用 px 平移，圆不变形） */
  _renderProgress() {
    const p = this._progressShown;
    this.progressBar.style.transform = 'scaleX(' + p + ')';
    // 把手不再写 left（layout 属性），改为 translateX 像素平移：
    // 与 :active 的 scale 共存，居中偏移保留在 translate(-50%,-50%)
    const w = this.progressTrack.clientWidth || 0;
    this.progressHandle.style.transform =
      'translate(-50%, -50%) translateX(' + (p * w).toFixed(1) + 'px)';
  }

  /**
   * 从已装载歌词的最后一行时间戳推断总时长。
   *
   * 用于客户端不报 duration 的情况（实测网易云 timeline 恒为 0）。
   * 这只是"量程"，精度取决于歌词覆盖度，但比完全没有进度条或完全不动要好；
   * 一旦客户端上报了真实时长，调用方会优先使用真实值。
   */
  _lyricDerivedDuration() {
    const lines = (this.lyricsEngine && this.lyricsEngine.lyrics) || [];
    if (!lines.length) return 0;
    const last = lines[lines.length - 1];
    const t = last && typeof last.time === 'number' ? last.time : 0;
    // 最后一行之后再留 10 秒缓冲，避免进度条到结尾就卡满
    return t > 0 ? t + 10 : 0;
  }

  /**
   * 统一的显示位置时钟（进度条与歌词共用）。
   *
   * 设计：真实位置只做"锚点"，帧间由挂钟推进。
   *   - 网易云：timeline 恒为 0/0 → 时钟独立推进
   *   - 酷狗：可能报时长但 position 恒为 0 → 同上
   *   - QQ：timeline 事件间隔不均（会停滞数秒再突变，还夹杂 position=0
   *     的上报）→ 若直接采用上报值，进度会 Freeze→跳→Freeze；
   *     锚点 + 挂钟补齐后平滑。
   *   - Spotify / 本地：位置每帧更新，每帧都是新锚点，行为不变。
   *
   * 时钟只在播放中累加，暂停即停（暂停期间不积累），
   * 换歌（title|mode 键变化）归零，dt 上限 1s 防止休眠后暴走。
   */
  _lyricPosition(reported) {
    const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
    const key = (this.playback.track?.title || '') + '|' + (this.playback.modeId || '');
    if (key !== this._lyricClockKey) {
      this._lyricClockKey = key;
      this._lyricElapsed = 0;
      this._lyricLastTs = now;
      this._lastReportedPos = 0;
    }

    const dt = Math.min(1, Math.max(0, (now - this._lyricLastTs) / 1000));
    this._lyricLastTs = now;
    const playing = this.playback.state === 'playing';

    if (reported > 0 && reported !== this._lastReportedPos) {
      // 新的真实位置：重锚（客户端拖动/切歌/正常前进都会到这里）
      this._lastReportedPos = reported;
      this._lyricElapsed = reported;
    } else if (playing) {
      // 事件间隙：从锚点起按挂钟平滑推进
      this._lyricElapsed += dt;
    }
    // 暂停中：保持当前值不动

    return this._lyricElapsed;
  }

  _onSourceSwitched(data) {
    this._activeSourceId = data.id;
    this._extHasTimeline = false;   // 新源的 timeline 能力未知，重新观察
    this._pendingSeek = null;
    const source = this.sourceManager.get(data.id);
    // 停掉旧源的频谱推流（切到非 smtc 源、或虽然还是 smtc 但可视化界面开着时
    // 由 _onStateChanged 逻辑重新进入；这里简单粗暴：先停，界面侧按需重启）
    if (this.state === 'visualizer') {
      this._spectrumStop();
      if (this.visualizer) this.visualizer.stop();
    }
    // 有音频流的模式靠 AudioEngine.onUpdate 推动进度；
    // 其余模式需要轮询（它们没有本地时钟）。曲目/状态/封面的刷新
    // 已由 PlaybackState 统一负责，这里不再重复处理。
    if (source?.capabilities.hasAudioStream) {
      this._stopExternalPoll();
    } else {
      this._startExternalPoll();
    }
    // 可视化界面开着时按新模式重建（本地 → AnalyserNode；系统音源 → Bridge 频谱）
    if (this.state === 'visualizer') {
      this._onStateChanged(data.id === 'local' ? 'external' : 'local', 'visualizer');
    }
  }

  _startExternalPoll() {
    this._stopExternalPoll();
    this._externalPollTimer = setInterval(async () => {
      const playing = await this.sourceManager.getNowPlaying();
      if (playing) {
        this._onPositionUpdated({
          position: playing.position || 0,
          duration: playing.duration || 0,
        });
      }
    }, 500);
  }

  _stopExternalPoll() {
    if (this._externalPollTimer) {
      clearInterval(this._externalPollTimer);
      this._externalPollTimer = null;
    }
  }

  /**
   * 切换模式 —— GUI 侧唯一入口。
   * 实际流程（停旧源 → 清状态 → 连新源 → 拉状态 → 渲染）都在
   * SourceManager.switchTo 里，这里只负责记住当前 id 并处理失败。
   */
  async switchSource(sourceId) {
    if (!this.sourceManager.isSwitchable(sourceId)) {
      this._showToast('该来源不支持作为播放模式');
      return false;
    }
    this._activeSourceId = sourceId;
    try {
      const ok = await this.sourceManager.switchTo(sourceId);
      if (!ok) this._showToast('切换到该模式失败');
      return ok;
    } catch (e) {
      this._showToast('切换失败: ' + (e?.message || e));
      return false;
    }
  }

  _initEvents() {
    // 禁用灵动岛窗口的右键菜单（渲染层第一道保险）。
    // 捕获阶段拦截，确保任何后代元素的右键都不会冒泡出默认菜单；
    // 主进程另有 webContents 'context-menu' 兜底（见 electron-main.js）。
    window.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      e.stopPropagation();
    }, true);

    this.island.addEventListener('click', () => {
      if (this.state === 'idle') {
        if (this.hasAudio) {
          this._togglePlayPause();
        } else { this._openFile(); }
      }
    });
    this.playPauseBtn.addEventListener('click', (e) => { e.stopPropagation(); this._togglePlayPause(); });
    this.prevBtn.addEventListener('click', (e) => { e.stopPropagation(); this._playPrev(); });
    this.nextBtn.addEventListener('click', (e) => { e.stopPropagation(); this._playNext(); });
    this.lyricsBtn.addEventListener('click', (e) => { e.stopPropagation(); this._transitionTo('lyrics'); });
    this.visualizerBtn.addEventListener('click', (e) => { e.stopPropagation(); this._transitionTo('visualizer'); });
    this.lyricsCloseBtn.addEventListener('click', (e) => { e.stopPropagation(); this._transitionTo('playing'); });
    this.vizCloseBtn.addEventListener('click', (e) => { e.stopPropagation(); this._transitionTo('playing'); });
    this._initProgressDrag();
    if (!this.isElectron) {
      this.uploadArea.addEventListener('click', () => this.fileInput.click());
      this.fileInput.addEventListener('change', (e) => {
        const files = Array.from(e.target.files);
        if (files.length > 0) this._handleFileUploadWeb(files);
      });
      this.uploadArea.addEventListener('dragover', (e) => { e.preventDefault(); this.uploadArea.classList.add('drag-over'); });
      this.uploadArea.addEventListener('dragleave', () => { this.uploadArea.classList.remove('drag-over'); });
      this.uploadArea.addEventListener('drop', (e) => {
        e.preventDefault(); this.uploadArea.classList.remove('drag-over');
        const files = Array.from(e.dataTransfer.files);
        if (files.length > 0) this._handleFileUploadWeb(files);
      });
    }
    this.sampleBtn.addEventListener('click', () => this._handleSampleAudio());
    window.addEventListener('resize', () => { if (this.visualizer) this.visualizer.resize(); });
    if (this.isElectron) {
      window.electronAPI.onTrayOpenFile(() => this._openFile());
      window.electronAPI.onTrayOpenLrc(() => this._openLrc());
      window.electronAPI.onMediaKey((a) => {
        if (a === 'play-pause') this._togglePlayPause();
        else if (a === 'prev') this._playPrev();
        else if (a === 'next') this._playNext();
      });

      // ─── 桌面模式隐藏网页版的重型上传 UI ───
      //
      // 主进程把窗口高度限制在 60px（minHeight），而 .upload-section 高约 200px。
      // body 是 display:flex + justify-content:center，内容总高远超窗口时
      // flex 会把内容向上顶，导致 .island-wrapper 的 y 变成负值 —— 灵动岛
      // 被推到窗口可视区域之外，鼠标根本点不到它（表现为"拖拽变成选中文本"）。
      //
      // 桌面版的文件入口是托盘菜单和整窗拖放（见 _initFileDrop），
      // 因此这里直接隐藏上传区与示例按钮。
      const uploadSection = document.querySelector('.upload-section');
      if (uploadSection) uploadSection.style.display = 'none';
      if (this.sampleBtn) this.sampleBtn.style.display = 'none';
    }
    this._initKeyboardShortcuts();
    this._initWindowDrag();
    this._initFileDrop();
  }

  // ─── 窗口拖拽（JS fallback，用于 -webkit-app-region: drag 不生效的平台）───
  //
  // macOS 上 CSS drag 会拦截 mousedown，此 handler 不会触发，两者不冲突。
  // Windows 上 CSS drag 在 transparent 窗口不生效，此 JS 拖拽接管。
  _initWindowDrag() {
    if (!this.isElectron) return;

    // 追踪窗口当前位置（onWindowMoved 持续更新）
    this._windowPos = null;
    window.electronAPI.getPosition().then((pos) => { this._windowPos = pos; });
    window.electronAPI.onWindowMoved(({ x, y }) => { this._windowPos = { x, y }; });

    let dragState = null;

    // 这些元素不触发窗口拖拽（与 CSS no-drag 列表一致）
    const noDragSelector = 'button, .icon-btn, #progress-track, #progress-bar, #progress-handle, .upload-area, #upload-area, #file-input, .sample-btn, #sample-btn';

    this.island.addEventListener('mousedown', async (e) => {
      if (e.button !== 0) return;          // 仅左键
      if (e.target.closest(noDragSelector)) return;  // 按钮上不拖

      // 位置缓存可能尚未就绪（getPosition 是异步的）。原来这里直接 return，
      // 会导致拖拽静默失效并且不阻止默认行为 —— 浏览器随即开始"选中文本"，
      // 用户看到的就是"拖拽变成选中文字"。改为按需获取，拿不到才放弃。
      let pos = this._windowPos;
      if (!pos) {
        try { pos = await window.electronAPI.getPosition(); } catch { pos = null; }
        if (!pos) return;                  // 确实拿不到，无法拖拽
        this._windowPos = pos;
      }

      // 阻止文本选择与原生拖拽，否则浏览器默认行为会抢走这次交互
      e.preventDefault();

      dragState = {
        startMouseX: e.screenX,
        startMouseY: e.screenY,
        startWinX: pos.x,
        startWinY: pos.y,
        hasMoved: false,
      };
    });

    document.addEventListener('mousemove', (e) => {
      if (!dragState) return;
      const dx = e.screenX - dragState.startMouseX;
      const dy = e.screenY - dragState.startMouseY;

      // 移动小于 3px 不算拖拽（避免误触吞掉 click）
      if (!dragState.hasMoved && Math.abs(dx) < 3 && Math.abs(dy) < 3) return;
      dragState.hasMoved = true;

      // 拖拽过程中阻止选中文本
      e.preventDefault();

      window.electronAPI.setPosition(
        dragState.startWinX + dx,
        dragState.startWinY + dy,
      );
    });

    document.addEventListener('mouseup', () => {
      if (dragState && dragState.hasMoved) {
        // 拖拽后吞掉紧接着的 click，防止触发播放/暂停
        const suppress = (ev) => {
          ev.stopPropagation();
          ev.preventDefault();
          this.island.removeEventListener('click', suppress, true);
        };
        this.island.addEventListener('click', suppress, true);
      }
      dragState = null;
    });
  }

  // ─── 文件拖放（Electron 模式）───
  //
  // Electron 中 File 对象有 .path 属性（绝对路径），直接用 readFile IPC 读取。
  // 整个窗口都接受拖放，不限于 upload-area。
  _initFileDrop() {
    if (!this.isElectron) return;

    const validExts = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'];
    let dragOverlay = null;

    // 拖放视觉反馈：半透明遮罩 + 提示文字
    const showOverlay = () => {
      if (dragOverlay) return;
      dragOverlay = document.createElement('div');
      dragOverlay.style.cssText =         'position:fixed;inset:0;background:rgba(0,0,0,0.5);display:flex;' +
        'align-items:center;justify-content:center;z-index:9999;' +
        'border-radius:20px;border:2px dashed rgba(255,255,255,0.6);' +
        'color:#fff;font-size:14px;pointer-events:none;';
      dragOverlay.textContent = '🎵 松开以加载音乐文件';
      document.body.appendChild(dragOverlay);
    };
    const hideOverlay = () => {
      if (dragOverlay) { dragOverlay.remove(); dragOverlay = null; }
    };

    // 用 dragenter/dragleave 计数处理子元素切换导致的闪烁
    let dragCounter = 0;

    document.addEventListener('dragenter', (e) => {
      e.preventDefault();
      if (!e.dataTransfer || !e.dataTransfer.types.includes('Files')) return;
      dragCounter++;
      showOverlay();
    });

    document.addEventListener('dragover', (e) => {
      e.preventDefault();  // 必须 preventDefault 否则 drop 不触发
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    });

    document.addEventListener('dragleave', (e) => {
      e.preventDefault();
      dragCounter--;
      if (dragCounter <= 0) { dragCounter = 0; hideOverlay(); }
    });

    document.addEventListener('drop', async (e) => {
      e.preventDefault();
      dragCounter = 0;
      hideOverlay();
      if (!e.dataTransfer || !e.dataTransfer.files.length) return;

      const files = Array.from(e.dataTransfer.files);
      const playlist = [];
      for (const f of files) {
        const m = /\.([^.]+)$/.exec(f.name || '');
        const ext = m ? m[1].toLowerCase() : '';
        if (!validExts.includes(ext)) continue;

        // 文件名去掉扩展名。注意转义点号：原先的 /.[^.]+$/ 里 . 是通配符，
        // 会把扩展名前一个字符也吃掉（"song.mp3" → "song."）。
        const name = (f.name || '未命名').replace(/\.[^.]+$/, '');

        // 取磁盘绝对路径。
        //
        // 顺序很重要：
        //   1. webUtils.getPathForFile()（preload 暴露）—— Electron 官方接口，
        //      File.path 被移除后唯一的正路；
        //   2. f.path / f.filePath —— 老版本 Electron 的私有属性，保留兜底；
        //   3. 都拿不到就持有 File 对象，由 _loadPlaylistItem 走
        //      f.arrayBuffer() 直接读字节（仍然能播放）。
        //
        // 注意**不能**把"没有路径"当作跳过条件 —— 旧代码 `if (!path) continue`
        // 会让所有拖入的文件都被跳过，最后弹出"请拖入 mp3/wav/..."的格式提示，
        // 看起来像是不支持这些格式，其实是取路径失败。
        let path = null;
        try {
          if (window.electronAPI?.getPathForFile) {
            path = window.electronAPI.getPathForFile(f);
          }
        } catch { /* 忽略，继续兜底 */ }
        if (!path) path = f.path || f.filePath || null;

        playlist.push({ path, name, file: path ? null : f });
      }

      if (playlist.length === 0) {
        this._showToast('未识别到可播放的音频（支持 mp3、wav、ogg、flac、m4a、aac）');
        return;
      }

      // 切换到本地音源
      if (this._activeSourceId !== 'local') {
        await this.switchSource('local');
      }
      this.playlist = playlist;
      this.currentIndex = 0;
      this._showToast(playlist.length > 1 ? '已加载 ' + playlist.length + ' 首音乐' : '加载成功');
      this._loadPlaylistItem();
    });
  }

  _initKeyboardShortcuts() {
    window.addEventListener('keydown', (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return;
      switch (e.code) {
        case 'Space':
          e.preventDefault();
          if (this.hasAudio) this._togglePlayPause();
          break;
        case 'ArrowLeft':
          e.preventDefault();
          if (this.hasAudio && this._activeSourceId === 'local')
            this.audioEngine.seek(Math.max(0, this.audioEngine.getCurrentTime() - 5));
          break;
        case 'ArrowRight':
          e.preventDefault();
          if (this.hasAudio && this._activeSourceId === 'local')
            this.audioEngine.seek(Math.min(this.audioEngine.getDuration(), this.audioEngine.getCurrentTime() + 5));
          break;
        case 'Escape':
          e.preventDefault();
          if (this.state !== 'idle') this._transitionTo('idle');
          break;
      }
    });
  }

  _initProgressDrag() {
    let isDragging = false;
    const seekTo = async (clientX) => {
      // 进度拖动不再限定本地模式：任何 canSeek 的音源都走统一的 seek 入口
      // （本地 → AudioEngine；系统音源 → SMTC TryChangePlaybackPosition）。
      // 原实现 `if (sourceId !== 'local') return` 把所有外部源的拖动全部丢弃，
      // 表现就是"无论哪个平台都无法拖动进度"。
      if (!this.sourceManager.canSeek()) return;
      const rect = this.progressTrack.getBoundingClientRect();
      const progress = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      // 量程：优先真实时长，客户端不报时长时（网易云/酷狗）退回歌词推导量程，
      // 与 _onPositionUpdated 的画法保持一致，否则拖动目标点和显示刻度对不上。
      let duration = this.playback.duration || 0;
      if (!(duration > 0)) duration = this._lyricDerivedDuration();
      if (!(duration > 0)) return;
      const target = progress * duration;
      if (this._activeSourceId === 'local') {
        this.audioEngine.seek(target);
      } else {
        // 外部源：Seek 经 SMTC TryChangePlaybackPosition 发给客户端。
        // 关键事实：只有上报过真实 timeline 的客户端才可能响应 Seek
        // （网易云/酷狗连位置都不报，实测对 Seek 命令完全无动于衷）。
        // 对这类客户端不做乐观更新 —— 那只是"假拖动"，进度条动了歌没动。
        // 直接立即提示，不白试。
        if (!this._extHasTimeline) {
          this._showToast('该播放器不支持进度拖动');
          return;
        }
        // 有 timeline 的客户端也可能不支持 Seek 命令本身（实测 QQ）：
        // ack 成功但位置不动。所以乐观更新后挂确认器，用客户端自己
        // 上报的 timeline 验证是否真的跳了，没跳就回退并提示。
        let r;
        try { r = await this.sourceManager.seek(target); }
        catch (e) { r = { ok: false, error: e?.message }; }
        if (r && r.ok === false) {
          this._showToast('当前播放器不支持进度拖动');
          return;
        }
        this._lastTextTs = 0;   // 拖动路径绕过 500ms 节流，立即画把手
        this._onPositionUpdated({ position: target, duration });
        this._pendingSeek = { target, at: performance.now() };
      }
    };
    this.progressTrack.addEventListener('mousedown', (e) => { e.stopPropagation(); isDragging = true; seekTo(e.clientX); });
    window.addEventListener('mousemove', (e) => { if (isDragging) seekTo(e.clientX); });
    window.addEventListener('mouseup', () => { isDragging = false; });
    this.progressTrack.addEventListener('touchstart', (e) => { e.stopPropagation(); isDragging = true; seekTo(e.touches[0].clientX); });
    window.addEventListener('touchmove', (e) => { if (isDragging) seekTo(e.touches[0].clientX); });
    window.addEventListener('touchend', () => { isDragging = false; });
  }

  /**
   * 状态切换。
   *
   * 原实现是「移除旧内容 active → 硬等 200ms → 换尺寸 + 显示新内容」。
   * 而 CSS 里内容淡出是 250ms、岛形变是 600ms —— 200ms 时旧内容还没淡完、
   * 岛也才走到 1/3，新内容却已经淡入，于是出现内容重叠/错位/闪动。
   *
   * 现在改为**事件驱动**：等旧内容 opacity 过渡真正结束（transitionend，
   * 兜底 240ms 定时器）再启动形变与内容切换，时序永远与 CSS 对齐；
   * 快速连续切换时用 token 取消上一轮，避免竞态。
   */
  _transitionTo(newState) {
    if (this.state === newState) return;
    const oldState = this.state;

    // 取消上一轮未完成的过渡（快速连点歌词/频谱按钮的场景）
    if (this._transitionToken) this._transitionToken.cancelled = true;
    const token = { cancelled: false };
    this._transitionToken = token;

    const startMorph = () => {
      if (token.cancelled) return;
      this._applyStateStyle(newState);   // 岛开始形变（CSS 弹性过渡）
      this._showContent(newState);       // 新内容淡入
      this._onStateChanged(oldState, newState);
    };

    const oldEl = this.contents[oldState];
    if (!oldEl || !oldEl.classList.contains('active')) {
      startMorph();
      return;
    }

    // 1) 旧内容先淡出
    oldEl.classList.remove('active');

    // 2) 等淡出动画结束（事件优先，超时兜底）
    let done = false;
    let timer = null;
    const finish = () => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      oldEl.removeEventListener('transitionend', onEnd);
      startMorph();
    };
    const onEnd = (e) => {
      if (e.target !== oldEl || e.propertyName !== 'opacity') return;
      finish();
    };
    oldEl.addEventListener('transitionend', onEnd);
    // 兜底：即使 transitionend 不触发（元素被隐藏/无过渡）也不会卡住
    timer = setTimeout(finish, 240);
  }

  _applyStateStyle(state) {
    const cfg = STATE_CONFIG[state];
    this.island.style.width = cfg.width + 'px';
    this.island.style.height = cfg.height + 'px';
    this.island.style.borderRadius = cfg.radius + 'px';
    this.state = state;
    if (window.electronAPI) {
      // 窗口要比岛本身大一圈：body 有 10px padding（左右上下各 10 → 共 20），
      // 再留 20px 余量给形变动画（岛宽高有 0.6s 过渡，过渡期间会超出目标值）。
      //
      // 原来是 padding=20，即 idle 请求 37+20=57px 高 —— 而主进程 minHeight=60
      // 会把它顶回 60，实际内容区只剩 60-20=40px，装不下 37px 的岛加上动画溢出，
      // 于是 flex 居中把内容往上顶、岛被推到可视区外（鼠标点不到，拖拽失效）。
      const padding = 40;
      window.electronAPI.resize(cfg.width + padding, cfg.height + padding);
    }
  }

  _showContent(state) {
    for (const key in this.contents) {
      this.contents[key].classList.toggle('active', key === state);
    }
  }

  _onStateChanged(oldState, newState) {
    if (newState === 'visualizer') {
      const source = this.sourceManager.get(this._activeSourceId);
      if (source?.capabilities.hasAudioStream) {
        // 本地文件：Web Audio AnalyserNode 路径（原有行为，不动）
        if (!this.visualizer) this.visualizer = new Visualizer(this.vizCanvas, this.audioEngine, {
              pluginName: this._appearance?.vizPlugin || 'bars',
            });
        this.visualizer.start();
      } else if (this._isExternalVisualizerSource()) {
        // 系统音源：频谱来自 Bridge 的 WASAPI loopback 分析（双模式的 external 侧）
        // 24 根柱 + 断流 3s 看门狗（onStale → 降级回背景）
        if (!this.visualizer || this.visualizer.mode !== 'external') {
          this.visualizer = new Visualizer(this.vizCanvas, null, {
            mode: 'external',
            barCount: 24,
            pluginName: this._appearance?.vizPlugin || 'bars',
            onStale: () => this._degradeVisualizer('频谱数据中断，已恢复背景'),
          });
        }
        this.vizCanvas.style.display = '';
        this.visualizer.start();
        this._spectrumStart();
      } else {
        // 外部源无频谱数据，显示提示
        this.vizCanvas.style.display = 'none';
        this._showToast('外部音源不支持频谱可视化');
      }
    }
    if (oldState === 'visualizer' && newState !== 'visualizer') {
      if (this.visualizer) this.visualizer.stop();
      this._spectrumStop();
      this.vizCanvas.style.display = '';
    }
  }

  /**
   * 外部频谱断流降级：停掉可视化、恢复现有背景（starfield），提示但不弹窗。
   * 由 Visualizer 的 3 秒看门狗触发（独占音频模式、Bridge 旧版本等都会走到这）。
   */
  _degradeVisualizer(reason) {
    console.warn('[app] 频谱可视化降级:', reason);
    this._spectrumStop();
    if (this.visualizer) this.visualizer.stop();
    this.vizCanvas.style.display = 'none';
    this._showToast(reason);
  }

  /**
   * 播放/暂停。统一走 SourceManager.togglePlayPause()，
   * 由它按音源真实的 isPlaying 决定方向 —— 不再区分本地/外部两条路径。
   */
  async _togglePlayPause() {
    // 只有在**本地模式**且确实没有曲目时，才把播放键当作"打开文件"入口。
    //
    // 原来的判断是 `!hasTrack && !hasAudio` —— hasAudio 是本地文件的标志，
    // 在系统音源模式下恒为 false。于是只要 hasTrack 一时为 false（例如刚切
    // 过去的瞬时快照），就会弹出文件选择框，而控制命令根本没发出去 ——
    // 表现就是"系统音源模式下按播放键没反应（反而弹出选文件窗口）"。
    const canControl = this.sourceManager.canControl();
    if (!this.playback.hasTrack && !canControl && this._activeSourceId === 'local') {
      this._openFile();
      return;
    }
    try {
      await this.sourceManager.togglePlayPause();
      // 状态由音源事件驱动写入 PlaybackState，这里不乐观改 UI，
      // 避免真实状态与显示不一致（原先就是在这里硬改，才出现图标不同步）。
    } catch (e) {
      this._showToast(e?.message || '当前模式不支持播放控制');
    }
  }

  /** 播放/暂停图标只从 PlaybackState 驱动，不做任何"推断" */
  _updatePlayPauseIcon(isPlaying) {
    const playing = (isPlaying === undefined) ? this.playback.isPlaying() : !!isPlaying;
    const shape = this.playPauseBtn.querySelector('#pp-shape')
      || this.playPauseBtn.querySelector('.btn-svg path');
    if (shape) {
      shape.setAttribute('d', playing
        ? 'M8.5 5.5h3v13h-3zM13.5 5.5h3v13h-3z'   // 暂停
        : 'M8 5.5v13L19 12z');                     // 播放
    }
  }

  _onPlayEnded() {
    this._updatePlayPauseIcon(false);
    if (this.loopMode === 'single') {
      this.audioEngine.seek(0);
      this.audioEngine.play();
      this._updatePlayPauseIcon(true);
      return;
    }
    if (this.loopMode === 'list') { this._playNext(); return; }
    this._transitionTo('idle');
  }

  _playPrev() {
    // 本地模式的播放列表由本层维护（拖放路径直接写 this.playlist）
    if (this._activeSourceId === 'local') {
      if (this.playlist.length === 0) return;
      this.currentIndex = this.currentIndex <= 0
        ? (this.loopMode === 'none' ? 0 : this.playlist.length - 1)
        : this.currentIndex - 1;
      this._loadPlaylistItem();
      return;
    }
    // 其它模式全部交给 SourceManager 统一转发
    this.sourceManager.previous().catch((e) => this._showToast(e?.message || '上一首失败'));
  }

  _playNext() {
    if (this._activeSourceId === 'local') {
      if (this.playlist.length === 0) return;
      this.currentIndex = this.currentIndex >= this.playlist.length - 1
        ? (this.loopMode === 'none' ? this.playlist.length - 1 : 0)
        : this.currentIndex + 1;
      this._loadPlaylistItem();
      return;
    }
    this.sourceManager.next().catch((e) => this._showToast(e?.message || '下一首失败'));
  }

  /**
   * 加载并播放本地播放列表中的当前项。
   *
   * 注意：这里必须同时告诉 LocalFileSource 当前文件是什么。
   * app 与 LocalFileSource 共用同一个 AudioEngine，但"当前文件路径/标题/封面"
   * 这些元信息只有音源侧记录（用于切换模式后的恢复）。原先只往引擎里加载、
   * 不通知音源，导致 source.currentFilePath 恒为 null —— 切回本地模式时
   * restoreLastTrack() 无从下手，灵动岛就停在空状态。
   */
  async _loadPlaylistItem() {
    if (this.currentIndex < 0 || this.currentIndex >= this.playlist.length) return;
    const item = this.playlist[this.currentIndex];
    const localSource = this.sourceManager.get('local');
    try {
      this.audioEngine.dispose();
      let arrayBuffer;
      if (this.isElectron && item.path) {
        arrayBuffer = await window.electronAPI.readFile(item.path);
        if (!arrayBuffer) throw new Error('读取文件失败');
      } else if (item.file) {
        arrayBuffer = await item.file.arrayBuffer();
      } else { throw new Error('无效的播放列表项'); }

      // 必须在解码之前提取封面。
      // AudioContext.decodeAudioData() 会 detach 传入的 ArrayBuffer（实测
      // byteLength 2663549 → 0），之后再读它就是空缓冲区，抛
      // "Cannot perform Construct on a detached ArrayBuffer"。
      // 以曲名为种子，没有内嵌封面时生成渐变兜底。
      const coverUrl = this._extractCover(arrayBuffer, item.name);

      await this.audioEngine.loadFromArrayBuffer(arrayBuffer);
      this.hasAudio = true;

      // 同步元信息给音源，供模式切换后恢复
      if (localSource) {
        localSource.currentFilePath = item.path || localSource.currentFilePath;
        localSource._currentTitle = item.name;
        localSource._currentCoverUrl = coverUrl || null;
        localSource._resumePosition = 0;   // 新曲目从头开始
      }

      if (this.isElectron && item.path) await this._tryLoadSiblingLrc(item.path);
      this.audioEngine.play();

      const artist = this.playlist.length > 1
        ? (this.currentIndex + 1) + '/' + this.playlist.length
        : '未知艺术家';

      // 写入唯一真相来源。UI 由 PlaybackState 的渲染回调统一刷新。
      this.playback.update({
        modeId: 'local',
        track: { title: item.name, artist, album: '', coverUrl, source: 'local' },
        state: 'playing',
        position: 0,
        duration: this.audioEngine.duration,
        canControl: true,
        canSeek: true,
      });
    } catch (e) {
      console.error('加载播放列表项失败:', e);
      this._showToast('加载失败: ' + (e.message || '未知错误'));
    }
  }

  /**
   * 提取封面。内嵌封面优先，没有就用按曲名生成的渐变兜底 ——
   * 这样"有没有封面"这件事对 UI 永远是有值的，不会出现空白方块。
   * @returns {string|null} dataURL 或 CSS 渐变
   */
  _extractCover(arrayBuffer, seed) {
    const dataUrl = CoverExtractor.extract(arrayBuffer);
    if (dataUrl) return dataUrl;
    return CoverExtractor.generateGradient(seed || 'music');
  }

  /**
   * 本地文件模式的歌词入口（加载曲目时调用）。
   * 真正的策略在 _applyLyricsForMode 里，这里只负责触发一次并清掉记账，
   * 保证同一路径会被重新读取。
   */
  async _tryLoadSiblingLrc(audioFilePath) {
    this._localLrcPath = audioFilePath;
    await this._loadLocalLyrics(audioFilePath);
  }

  async _openLrc() {
    if (!this.isElectron) return;
    const lrcPath = await window.electronAPI.openLrcDialog();
    if (!lrcPath) return;
    const lrcText = await window.electronAPI.readTextFile(lrcPath);
    if (lrcText) {
      this.lyricsEngine.setLyrics(lrcText);
      this._showToast('歌词文件已加载');
      if (this.state === 'lyrics') this._lastLyricIndex = -1;
    } else { this._showToast('歌词文件读取失败'); }
  }

  async _openFile() {
    if (!this.isElectron) { this.fileInput.click(); return; }
    const filePaths = await window.electronAPI.openFileDialog();
    if (!filePaths || filePaths.length === 0) return;
    // 切换到本地音源
    if (this._activeSourceId !== 'local') {
      await this.switchSource('local');
    }
    this.playlist = [];
    for (const p of filePaths) {
      const name = await window.electronAPI.getFileName(p);
      this.playlist.push({ path: p, name });
    }
    this.currentIndex = 0;
    this._showToast(filePaths.length > 1 ? '已加载 ' + filePaths.length + ' 首音乐' : '加载成功');
    this._loadPlaylistItem();
  }

  async _handleFileUploadWeb(files) {
    const validExts = ['mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac'];
    this.playlist = [];
    for (const file of files) {
      const ext = file.name.split('.').pop().toLowerCase();
      if (!validExts.includes(ext)) continue;
      const name = file.name.replace(/\.[^.]+$/, '');
      this.playlist.push({ name, file });
    }
    if (this.playlist.length === 0) {
      this._showToast('请上传 mp3、wav、ogg、flac、m4a 或 aac 格式的音频文件');
      return;
    }
    this.currentIndex = 0;
    this._showToast(this.playlist.length > 1 ? '已加载 ' + this.playlist.length + ' 首音乐' : '加载成功');
    this._loadPlaylistItem();
  }

  async _handleSampleAudio() {
    try {
      this._showToast('正在生成示例音乐...');
      // 复用共享引擎，不要 new AudioEngine()：
      // LocalFileSource 持有的是同一个实例引用，替换掉会让音源指向失效对象。
      this.audioEngine.dispose();
      await this.audioEngine.loadSynthesizedAudio();
      this.hasAudio = true;
      this.playlist = [];
      this.currentIndex = -1;
      this.lyricsEngine.resetToSample();
      this._showToast('示例音乐已就绪');
      this.audioEngine.play();

      this.playback.update({
        modeId: 'local',
        track: { title: '夜空中最亮的星', artist: '逃跑计划', album: '', coverUrl: null, source: 'local' },
        state: 'playing',
        position: 0,
        duration: this.audioEngine.duration,
        canControl: true,
        canSeek: true,
      });
    } catch (e) {
      console.error('生成示例音频失败:', e);
      this._showToast('示例音乐生成失败');
    }
  }

  // 说明：原来的 _updateProgress() / _updateLyrics() 已删除。
  // 它们与 _onPositionUpdated() 是两条并行的进度更新路径（本地走前者、
  // 外部走后者），任何一处遗漏就会出现"进度条不动"。现在只有
  // _onPositionUpdated() 一条路径，由 PlaybackState 驱动。

  _updateSongInfo() {
    this.playingTitle.textContent = this.songTitle;
    this.playingArtist.textContent = this.songArtist;
    this.lyricsTitle.textContent = this.songTitle;
    this.vizTitle.textContent = this.songTitle;
  }

  _formatTime(seconds) {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return m + ':' + s.toString().padStart(2, '0');
  }

  _showToast(message) {
    let toast = document.getElementById('toast');
    if (!toast) {
      toast = document.createElement('div');
      toast.id = 'toast';
      toast.className = 'toast';
      document.body.appendChild(toast);
    }
    toast.textContent = message;
    toast.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => { toast.classList.remove('show'); }, 2500);
  }

  _initStarfield() {
    const canvas = this.starfield;
    const ctx = canvas.getContext('2d');
    const resize = () => { canvas.width = window.innerWidth; canvas.height = window.innerHeight; };
    resize();
    window.addEventListener('resize', resize);
    const stars = [];
    for (let i = 0; i < 150; i++) {
      stars.push({
        x: Math.random() * canvas.width, y: Math.random() * canvas.height,
        r: Math.random() * 1.5 + 0.3, alpha: Math.random(),
        speed: (Math.random() * 0.015 + 0.003) * (Math.random() > 0.5 ? 1 : -1),
      });
    }
    const animate = () => {
      this._starRaf = requestAnimationFrame(animate);
      // 30fps 节流 + 页面隐藏时完全暂停（v1.3.9：
      // 原来 150 颗星全屏 canvas 60fps 常驻，是 idle 态 CPU 占用最大单项）
      const now = performance.now();
      if (document.hidden) return;
      if (now - this._starLastTs < 33) return;
      this._starLastTs = now;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      for (const star of stars) {
        star.alpha += star.speed;
        if (star.alpha > 1) { star.alpha = 1; star.speed = -star.speed; }
        if (star.alpha < 0) { star.alpha = 0; star.speed = -star.speed; }
        ctx.beginPath();
        ctx.arc(star.x, star.y, star.r, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255, 255, 255, ' + (star.alpha * 0.6) + ')';
        ctx.fill();
      }
    };
    this._starLastTs = 0;
    animate();
  }

  /** 停止星空动画（窗口隐藏/销毁时释放 rAF，v1.3.9） */
  _stopStarfield() {
    if (this._starRaf) {
      cancelAnimationFrame(this._starRaf);
      this._starRaf = null;
    }
  }
}

const __app = new DynamicIslandApp();

// 仅用于自动化测试：主进程以 DIAG=1 启动时，preload 会在 electronAPI 上
// 暴露 __diag=true，此时才把实例挂到 window。生产运行不会暴露内部状态。
if (window.electronAPI && window.electronAPI.__diag === true) {
  window.__app = __app;
}
