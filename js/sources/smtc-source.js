/**
 * smtc-source.js — Windows SMTC 音源
 *
 * 通过 Windows System Media Transport Controls (SMTC) 监听 Windows 上的媒体播放器：
 *   - 网易云音乐 Windows 客户端
 *   - QQ音乐 Windows 客户端
 *   - 酷狗音乐 Windows 客户端
 *   - Spotify Windows 客户端
 *   - 浏览器（Chrome/Edge）正在播放的网页音频
 *   - 任何注册了 SMTC 的 Windows 媒体应用
 *
 * 工作原理：
 *   1. Electron 主进程 spawn smtc-bridge.exe（C# self-contained 单文件）
 *   2. smtc-bridge 通过 WinRT API 监听系统媒体会话，输出 JSON Lines 到 stdout
 *   3. 主进程解析 stdout，通过 IPC 转发给渲染进程
 *   4. 本类通过 IPC 接收事件，组装 track 对象，emit trackChange
 *
 * 这与 mpris-source.js 在 Linux 上的角色完全对等：
 *   mpris-source.js  ←→  smtc-source.js
 *   D-Bus MPRIS2     ←→  Windows SMTC (WinRT)
 */

import { MusicSource } from './music-source.js';

// 已知音乐客户端的会话 id（SourceAppUserModelId）关键词。
// 用于 _pickSession 的第 3 优先级：这类客户端的 playback 字段可能报 Unknown，
// 不能因为状态不可知就把会话让给浏览器等无关应用。
const MUSIC_APP_IDS = ['kugou', 'cloudmusic', 'netease', 'qqmusic', 'spotify', 'foobar', 'potplayer', 'aimp', 'musicbee'];

export class SMTCSource extends MusicSource {
  constructor() {
    super('smtc', '系统播放器 (SMTC)');
    this.capabilities = {
      canControl:     true,   // SMTC 支持播放/暂停/上一首/下一首
      hasLyrics:      false,  // SMTC 不提供歌词
      hasCoverArt:    true,   // SMTC 提供 thumbnail（但需额外处理）
      hasAudioStream: false,
      canSeek:        true,
    };

    this.sessions = [];          // 检测到的媒体会话列表
    this.activeSession = null;   // 当前监听的会话 ID
    this._currentTrack = null;   // 当前曲目缓存
    this._rescanTimer = null;    // 会话为空时的主动重扫定时器
    this._state = '';            // 最近一次播放状态（供 getState 使用）
    this._stateFromEvent = false; // 是否已收到过状态事件（事件优先于列表快照）
    this._acquired = false;       // 是否已 acquire Bridge（与 release 配对）
    this._position = 0;          // 最近一次 timeline
    this._duration = 0;
    // 播放状态。main.js 的 _togglePlayPause() 会读 source.isPlaying 来决定
    // 发 pause 还是 play —— 缺了它就会永远走 else 分支（只能播放不能暂停）。
    this.isPlaying = false;
  }

  async connect(config = {}) {
    if (!window.electronAPI?.smtc) {
      console.warn('[SMTC] IPC not available');
      this._emit('error', { message: 'SMTC 不可用（仅支持 Windows 10+）' });
      return false;
    }

    this.connected = true;
    // 与 disconnect() 的 release 配对（引用计数在主进程侧）。
    // 每次 connect 加一、disconnect 减一；减到 0 才真正结束 Bridge。
    //
    // 为什么不能只依赖 start 的幂等：重复切到"当前已激活的同一个源"时，
    // SourceManager 会先 disconnect（Release 减一）再因同源提前返回而不 connect，
    // 引用计数掉到 0 → Bridge 被杀 → 之后所有控制命令都回"bridge 未运行"。
    // 实测就是这样：切一次同源模式，控制能力就永久失效。
    this._acquired = true;

    // 订阅 SMTC 事件（主进程转发自 smtc-bridge.exe）
    window.electronAPI.smtc.onSessionsChanged((sessions) => {
      this.sessions = sessions || [];
      // 重新评估活动会话：新出现的"正在播放"会话应当接管
      const picked = this._pickSession(this.sessions);
      if (picked !== this.activeSession) {
        const prev = this.activeSession;
        this.activeSession = picked;
        // 换了监听对象：之前那个会话的状态事件不再代表当前会话，重置优先级标记
        this._stateFromEvent = false;
        console.log(`[SMTC] Active session: ${prev || '(none)'} → ${picked || '(none)'}`);
      }
      // 会话列表本身带 playback 字段，用它同步状态。
      // 这不是冗余：部分客户端的 PlaybackInfoChanged 事件不可靠，
      // 而会话列表在每次 Rescan / SessionsChanged 时都会带来最新状态。
      this._syncStateFromSessions();
    });

    window.electronAPI.smtc.onMediaChanged((data) => {
      if (this.activeSession && data.session !== this.activeSession) return;
      this._handleMediaChanged(data);
    });

    window.electronAPI.smtc.onStateChanged((data) => {
      if (this.activeSession && data.session !== this.activeSession) return;
      const mapped = this._mapState(data.state);
      if (!mapped) return;   // 未知状态：保持上一个状态，不要退化成 stopped
      // 记下状态字符串本身。
      // 基类 getState() 返回的 state 取自 track.state —— 而 _handleMediaChanged
      // 每次重建 _currentTrack 时并不带 state，于是 getState() 只能靠 isPlaying
      // 布尔值推断，暂停后界面会退回 idle。这里显式保存，getState() 才有真值。
      this._state = mapped;
      // 状态事件是"时刻准确"的，而会话列表是"某一刻的快照"。
      // 列表可能比事件旧，若让列表再覆盖一次就会出现界面与源来回抖
      // （实测：界面 playing、源内 paused）。所以优先级定为 事件 > 列表快照。
      this._stateFromEvent = true;
      // _setPlaying 会同时更新 this.isPlaying 并广播 stateChange
      this._setPlaying(mapped);
    });

    window.electronAPI.smtc.onTimelineChanged((data) => {
      if (this.activeSession && data.session !== this.activeSession) return;
      const position = (data.position || 0) / 1000;   // ms → s
      const duration = (data.duration || 0) / 1000;
      // 保存下来供 getState() 使用
      this._position = position;
      this._duration = duration;
      this._emit('positionUpdate', { position, duration });
    });

    // 请求启动 SMTC bridge 并获取初始会话列表
    const result = await window.electronAPI.smtc.start();
    if (!result?.ok) {
      this._emit('error', { message: result?.error || '启动 SMTC bridge 失败' });
      return false;
    }

    const sessions = await window.electronAPI.smtc.getSessions();
    this.sessions = sessions || [];

    const picked = this._pickSession(this.sessions);
    if (picked) {
      this.activeSession = picked;
      console.log(`[SMTC] Active session: ${picked}`);
      // 首次拿到会话时立刻同步状态，避免界面停在 idle
      this._syncStateFromSessions();
    } else {
      console.log('[SMTC] No media sessions detected, waiting...');
    }

    // 会话列表为空时定期主动重扫。
    // 原因：部分客户端（实测网易云）只在真正播放时才注册 SMTC 会话，
    // 且注册/注销不一定触发 SessionsChanged 事件 —— 只等事件会永远发现不了。
    this._startRescanLoop();

    return true;
  }

  _startRescanLoop() {
    this._stopRescanLoop();
    this._rescanTimer = setInterval(async () => {
      if (!this.connected) return;
      if (this.sessions.length > 0) return;   // 已有会话，靠事件即可
      try {
        const r = await window.electronAPI.smtc.rescan();
        void r;
      } catch { /* 忽略：下一轮再试 */ }
    }, 3000);
  }

  _stopRescanLoop() {
    if (this._rescanTimer) {
      clearInterval(this._rescanTimer);
      this._rescanTimer = null;
    }
  }

  /**
   * 用会话列表里的 playback 字段同步播放状态。
   * 客户端的 PlaybackInfoChanged 事件不一定可靠，而会话列表每次都带最新状态。
   *
   * 但列表是"某一刻的快照"，可能比状态事件旧。一旦本会话已经收到过状态事件，
   * 就以事件为准，不再被列表覆盖 —— 否则会出现界面与源来回抖。
   */
  _syncStateFromSessions() {
    if (!this.activeSession) return;
    if (this._stateFromEvent) return;   // 状态事件优先
    const s = (this.sessions || []).find((x) => x.id === this.activeSession);
    if (!s || !s.playback) return;

    const mapped = this._mapState(s.playback);
    if (!mapped) return;   // Unknown：列表快照不可信，保持现状
    if (mapped !== this._state) {
      this._state = mapped;
      this._setPlaying(mapped);
    }
  }

  /**
   * 选择要监听的会话。
   *
   * 不能简单取 sessions[0]：Windows 返回的列表顺序是任意的。实测网易云正在
   * 播放时，Edge（挂着 B 站直播页）仍可能排在首位 —— 于是灵动岛去显示和
   * 控制 Edge，表现为"暂停无效、状态和歌词都是别的应用"。
   *
   * 控制 Edge，表现为"暂停无效、状态和歌词都是别的应用"。
   *
   * 优先级改为**打分制**（v1.3.6）：
   *   +40 已知音乐客户端（kugou/cloudmusic/qqmusic/spotify 等）
   *   +30 正在播放（playback === 'Playing' 且非垃圾会话）
   *   -50 垃圾会话：声称 Playing 但没有任何媒体内容（artist 空 + duration<1s）
   *       —— 实测 bilibili 游戏启动器 Games.exe 会挂着 Playing 却只有
   *          启动器网页 URL 当标题，把真正的音乐客户端挤掉
   *   +10 保持当前选择（避免播放/暂停瞬间来回跳）
   *   +5 Windows 的"当前会话"（isCurrent）
   *   兜底：列表第一个
   *
   * 旧版 Bridge（sessions 无 artist/duration 字段）不做垃圾判定，
   * 退回原优先级顺序。
   */
  _pickSession(sessions) {
    if (!sessions || sessions.length === 0) return null;

    const hasMeta = (s) => 'artist' in s && 'duration' in s;
    const isMusic = (s) => MUSIC_APP_IDS.some((k) => s.id.toLowerCase().includes(k));
    const isJunk = (s) =>
      hasMeta(s) &&
      s.playback === 'Playing' &&
      !(s.artist || '').trim() &&
      !(s.duration > 1000);

    const score = (s) => {
      let v = 0;
      if (isMusic(s)) v += 40;
      const junk = isJunk(s);
      if (s.playback === 'Playing' && !junk) v += 30;
      if (junk) v -= 50;
      if (this.activeSession && s.id === this.activeSession) v += 10;
      if (s.isCurrent) v += 5;
      return v;
    };

    const scored = sessions.map((s) => ({ s, v: score(s) })).sort((a, b) => b.v - a.v);
    return scored[0].s.id;
  }

  async disconnect() {
    this._stopRescanLoop();
    // 注意：**不**在这里停止 Bridge。
    //
    // Bridge 的启停由主进程按引用计数管理（smtc-start / smtc-stop）。
    // 渲染层在 disconnect 里调 stop 是错的：模式切换会经过 disconnect，
    // 于是每次切走都杀掉 Bridge；若切回时 connect 因任何原因没执行
    // （同源切换、并发切换、异常中断），Bridge 就永久缺失 ——
    // 实测表现就是"标题能显示，但暂停键无效、状态和歌词不再更新"。
    this.connected = false;
    this.activeSession = null;
    this._currentTrack = null;
    this._state = '';
    this._stateFromEvent = false;
    this._position = 0;
    this._duration = 0;
    await super.disconnect();
  }

  // ─── 事件处理 ───

  _handleMediaChanged(data) {
    // 缓存当前曲目信息
    // coverPath：Bridge 已把 SMTC thumbnail 导出到临时文件（Windows 路径），
    // 转成 file:// URL 给 <img>/background-image 用。这是最可靠的封面来源；
    // 找不到时保持 null，由上层走跨源搜索兜底。
    let coverUrl = null;
    if (data.coverPath) {
      const normalized = data.coverPath.replace(/\\/g, '/');
      coverUrl = encodeURI(normalized.startsWith('file:') ? normalized : `file:///${normalized}`);
    }

    this._currentTrack = {
      title:    data.title || '未知曲目',
      artist:   data.artist || '未知艺术家',
      album:    data.album || '',
      source:   'smtc',
      coverUrl,
    };

    this._emit('trackChange', this._currentTrack);
  }

  _mapState(winState) {
    // Windows SMTC 状态 → 项目内部状态。
    // 返回 null 表示"未知"：部分客户端（实测酷狗早期版本）的 GetPlaybackInfo
    // 会抛异常，Bridge 只能上报 Unknown —— 此时保持上一个状态比退化成
    // stopped 好（stopped 会让界面退回空闲、误判为"识别不了这个客户端"）。
    switch (winState) {
      case 'Playing': return 'playing';
      case 'Paused':  return 'paused';
      case 'Stopped': return 'stopped';
      case 'Closed':  return 'stopped';
      default:        return null;
    }
  }

  // ─── MusicSource 接口 ───

  async getNowPlaying() {
    return this._currentTrack;
  }

  /**
   * 覆盖基类实现。
   *
   * 基类 state 取自 track.state，而 SMTC 的曲目对象只有 title/artist/album
   * （由 _handleMediaChanged 重建），不带 state —— 于是暂停后状态会退回
   * idle，界面显示与实际不符、暂停键也按错误方向切换。
   * 这里改为使用状态事件保存的 _state，并把 timeline 的位置/时长一并给出。
   */
  async getState() {
    const track = this._currentTrack;
    return {
      track,
      state: this._state || (track ? (this.isPlaying ? 'playing' : 'paused') : 'idle'),
      position: this._position || 0,
      duration: this._duration || 0,
    };
  }

  async play() {
    if (this.activeSession) await window.electronAPI.smtc.control(this.activeSession, 'Play');
  }

  async pause() {
    if (this.activeSession) await window.electronAPI.smtc.control(this.activeSession, 'Pause');
  }

  async next() {
    if (this.activeSession) await window.electronAPI.smtc.control(this.activeSession, 'Next');
  }

  async previous() {
    if (this.activeSession) await window.electronAPI.smtc.control(this.activeSession, 'Previous');
  }

  async seek(pos) {
    if (this.activeSession) {
      await window.electronAPI.smtc.control(this.activeSession, 'Seek', {
        position: Math.round(pos * 1000), // s → ms
      });
    }
  }

  // ─── 封面 ───

  async getCoverArt(track) {
    // 优先用 Bridge 导出的 thumbnail（精确对应正在播的曲目）；
    // 没有再返回 track 里已有的 URL（也为跨源搜索兜底留口）。
    return this._currentTrack?.coverUrl || track?.coverUrl || null;
  }
}
