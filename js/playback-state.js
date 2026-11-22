/**
 * playback-state.js — 播放状态的唯一真相来源
 *
 * 为什么需要它
 * ------------
 * 重构前状态散落在三处，互相不同步，是大量 bug 的根源：
 *   1. DynamicIslandApp: state / hasAudio / songTitle / songArtist / playlist / currentIndex
 *   2. AudioEngine:      isPlaying / duration / audioBuffer
 *   3. 各 MusicSource:   各自维护（8 个源里只有 mpris / smtc 有 isPlaying）
 *
 * 结果：UI 不知道该信谁，出现了「切了模式标题还是上一首歌」「点暂停没反应」
 * 「isPlaying 恒为 undefined」等问题。
 *
 * 现在的约定
 * ----------
 *   - 只有本类持有"当前在放什么、什么状态、进度多少"
 *   - 任何改变都必须走 update()，由本类统一广播
 *   - UI 只订阅 onRender()，从不直接读其它对象的状态
 *   - 音源不得自己缓存播放状态，需要时通过 getSnapshot() 读
 */

/** 把音源自己的播放状态词归一化，避免 'Playing'/'playing'/true 混用 */
export function normalizePlaybackState(raw) {
  if (raw === true) return 'playing';
  if (raw === false) return 'paused';
  const s = String(raw || '').toLowerCase();
  if (s === 'playing' || s === 'play') return 'playing';
  if (s === 'paused' || s === 'pause') return 'paused';
  return 'idle';
}

const EMPTY_TRACK = Object.freeze({
  title: '',
  artist: '',
  album: '',
  coverUrl: null,
  source: null,
});

export class PlaybackState {
  constructor() {
    this._modeId = null;
    this._track = { ...EMPTY_TRACK };
    this._state = 'idle';
    this._position = 0;
    this._duration = 0;
    this._canControl = false;
    this._canSeek = false;

    this._renderListeners = [];
    this._modeListeners = [];
    this._renderScheduled = false;
  }

  // ─────────────────────────── 读 ───────────────────────────

  get modeId()      { return this._modeId; }
  get track()       { return this._track; }
  get state()       { return this._state; }
  get position()    { return this._position; }
  get duration()    { return this._duration; }
  get canControl()  { return this._canControl; }
  get canSeek()     { return this._canSeek; }

  /** 有没有"东西在放"（含暂停）。UI 用它决定显示胶囊还是面板。 */
  get hasTrack() {
    return !!(this._track && (this._track.title || this._track.coverUrl));
  }

  isPlaying() { return this._state === 'playing'; }

  /** 供音源/调试读取的只读快照 */
  getSnapshot() {
    return {
      modeId: this._modeId,
      track: { ...this._track },
      state: this._state,
      position: this._position,
      duration: this._duration,
      canControl: this._canControl,
      canSeek: this._canSeek,
      hasTrack: this.hasTrack,
    };
  }

  // ─────────────────────────── 写 ───────────────────────────

  /**
   * 统一更新入口。只传需要改的字段。
   * @param {object} patch
   * @param {string}  [patch.modeId]
   * @param {object}  [patch.track]
   * @param {string}  [patch.state]     'idle' | 'playing' | 'paused'
   * @param {number}  [patch.position]
   * @param {number}  [patch.duration]
   * @param {boolean} [patch.canControl]
   * @param {boolean} [patch.canSeek]
   */
  update(patch = {}) {
    let changed = false;

    if (patch.modeId !== undefined && patch.modeId !== this._modeId) {
      this._modeId = patch.modeId;
      changed = true;
    }

    if (patch.track) {
      const t = { ...EMPTY_TRACK, ...patch.track };
      if (t.title !== this._track.title
        || t.artist !== this._track.artist
        || t.coverUrl !== this._track.coverUrl
        || t.source !== this._track.source) {
        this._track = t;
        changed = true;
      }
    }

    if (patch.state !== undefined) {
      const s = normalizePlaybackState(patch.state);
      if (s !== this._state) { this._state = s; changed = true; }
    }

    if (patch.position !== undefined && patch.position !== this._position) {
      this._position = patch.position;
      changed = true;
    }

    if (patch.duration !== undefined && patch.duration !== this._duration) {
      this._duration = patch.duration;
      changed = true;
    }

    if (patch.canControl !== undefined && patch.canControl !== this._canControl) {
      this._canControl = patch.canControl;
      changed = true;
    }

    if (patch.canSeek !== undefined && patch.canSeek !== this._canSeek) {
      this._canSeek = patch.canSeek;
      changed = true;
    }

    if (changed) this._scheduleRender();
    return changed;
  }

  /**
   * 切换模式时调用：把"在放什么"全部清空。
   * 注意不要清 modeId —— 新模式马上会设置它。
   *
   * 这一步是「切模式时灵动岛彻底刷新」的关键：先清空再让新模式填，
   * 否则旧模式的标题/封面会残留到新模式上（表现为标题还是上一首歌）。
   */
  resetForNewMode(modeId) {
    this._modeId = modeId;
    this._track = { ...EMPTY_TRACK, source: modeId };
    this._state = 'idle';
    this._position = 0;
    this._duration = 0;
    this._canControl = false;
    this._canSeek = false;
    this._renderListeners.length && this._scheduleRender();
    this._emitModeChange(modeId);
  }

  // ─────────────────────────── 订阅 ───────────────────────────

  /** UI 渲染订阅。同一帧内的多次 update 会合并成一次渲染。 */
  onRender(fn) {
    this._renderListeners.push(fn);
    return () => {
      const i = this._renderListeners.indexOf(fn);
      if (i >= 0) this._renderListeners.splice(i, 1);
    };
  }

  /** 模式切换订阅（用于重新绑定轮询、歌词等） */
  onModeChange(fn) {
    this._modeListeners.push(fn);
    return () => {
      const i = this._modeListeners.indexOf(fn);
      if (i >= 0) this._modeListeners.splice(i, 1);
    };
  }

  _emitModeChange(modeId) {
    for (const fn of this._modeListeners) {
      try { fn(modeId); } catch (e) { console.error('[PlaybackState] mode listener error:', e); }
    }
  }

  _scheduleRender() {
    if (this._renderScheduled) return;
    this._renderScheduled = true;
    const run = () => {
      this._renderScheduled = false;
      const snap = this.getSnapshot();
      for (const fn of this._renderListeners) {
        try { fn(snap); } catch (e) { console.error('[PlaybackState] render listener error:', e); }
      }
    };
    // rAF 合并同帧内的多次更新，避免一次切换触发几十次重绘
    if (typeof requestAnimationFrame === 'function') requestAnimationFrame(run);
    else setTimeout(run, 16);
  }
}
