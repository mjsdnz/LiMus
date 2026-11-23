/**
 * LiMus — 播放源
 * BiliSource：用普通 HTMLAudioElement 播放 B 站 m4s 音频，
 * 并懒创建 Web Audio（MediaElementSource → Analyser）供可视化使用。
 */
export class BiliSource {
  /** @param {HTMLAudioElement} audioEl 复用外部传入的 audio 元素 */
  constructor(audioEl) {
    this.audio = audioEl || new Audio();
    this.audio.crossOrigin = 'anonymous'; // 同源代理下不必要，但保留以兼容
    this._listeners = {}; // 事件名 → Set<fn>
    this._ctx = null;
    this._analyser = null;
    this._bindAudioEvents();
  }

  _bindAudioEvents() {
    const reemit = (name) => this.audio.addEventListener(name, () => this._emit(name, this));
    ['play', 'pause', 'ended', 'timeupdate', 'durationchange', 'seeked', 'loadedmetadata', 'volumechange']
      .forEach(reemit);
    // m4s 直接 src 播放失败（浏览器不支持该封装）→ 上报错误由 UI toast
    this.audio.addEventListener('error', () => {
      const code = this.audio.error && this.audio.error.code;
      if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
        this._emit('decode-error', new Error('该音频需要转码（暂不支持）'));
      } else {
        this._emit('error', new Error('音频加载失败'));
      }
    });
  }

  /**
   * 加载轨道：cid 缺失（搜索结果没有）先取 view 补全；audioUrl 缺失再取播放地址。
   * @param {object} track
   * @param {string} [quality] 'max'|'high'|'compat'（来自设置页 audioQuality）
   */
  async load(track, quality) {
    if (!track.cid) {
      const v = await window.biliAPI.view(track.bvid);
      if (!v.ok) throw new Error(v.error || '获取视频信息失败');
      track.cid = v.data.cid;
      if (!track.duration && v.data.durationSec) track.duration = v.data.durationSec;
    }
    let url = track.audioUrl;
    if (!url) {
      const res = await window.biliAPI.playurl(track.bvid, track.cid, quality || 'max');
      if (!res.ok) throw new Error(res.error || '获取播放地址失败');
      url = res.data.audioUrl;
      if (res.data.quality) track.quality = res.data.quality;
    }
    this.audio.src = url;
    this.audio.currentTime = 0;
    await new Promise((resolve, reject) => {
      const ok = () => { cleanup(); resolve(); };
      const fail = () => { cleanup(); reject(new Error('音频加载失败')); };
      const cleanup = () => {
        this.audio.removeEventListener('loadedmetadata', ok);
        this.audio.removeEventListener('error', fail);
      };
      this.audio.addEventListener('loadedmetadata', ok, { once: true });
      this.audio.addEventListener('error', fail, { once: true });
      this.audio.load();
    });
  }

  play() { return this.audio.play(); }
  pause() { this.audio.pause(); }
  seek(t) { this.audio.currentTime = t; }
  setVolume(v) { this.audio.volume = Math.min(1, Math.max(0, v)); }
  get currentTime() { return this.audio.currentTime; }
  get duration() { return this.audio.duration || 0; }
  get playing() { return !this.audio.paused && !this.audio.ended; }

  /** 事件订阅：on('ended'|'play'|'pause'|'timeupdate'|'decode-error'|..., fn) */
  on(name, fn) {
    (this._listeners[name] ||= new Set()).add(fn);
    return () => this._listeners[name].delete(fn);
  }
  _emit(name, payload) {
    (this._listeners[name] || new Set()).forEach((fn) => {
      try { fn(payload); } catch (e) { console.error('[bili-source] 监听器异常:', e); }
    });
  }

  /**
   * 懒创建 AudioContext + MediaElementSource + Analyser，供可视化读取频谱。
   * 注意：MediaElementSource 只能对同一 audio 创建一次，故缓存。
   */
  getAnalyser() {
    if (!this._analyser) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      this._ctx = new Ctx();
      this._srcNode = this._ctx.createMediaElementSource(this.audio);
      this._analyser = this._ctx.createAnalyser();
      this._analyser.fftSize = 1024;
      this._analyser.smoothingTimeConstant = 0.8;
      this._srcNode.connect(this._analyser);
      this._analyser.connect(this._ctx.destination);
    }
    if (this._ctx.state === 'suspended') this._ctx.resume().catch(() => {});
    return this._analyser;
  }

  /**
   * 左右声道分离的分析器（供 Lissajous / 矢量示波器使用）。
   *
   * MediaElementSource 只能创建一次，所以复用已缓存的 _srcNode；
   * 用 ChannelSplitter(2) 把 L/R 分别接到两个 AnalyserNode。
   * 注意：analyser 是旁路（不往下游传音频），音频输出仍走 getAnalyser() 那条链。
   */
  /** 浮点时域（-1..1），比 8 位精度高得多，安静段落放大后不会有台阶 */
  getStereoFloatData(analysers) {
    const L = new Float32Array(analysers.left.fftSize);
    const R = new Float32Array(analysers.right.fftSize);
    analysers.left.getFloatTimeDomainData(L);
    analysers.right.getFloatTimeDomainData(R);
    return { left: L, right: R };
  }

  getStereoAnalysers() {
    const main = this.getAnalyser();   // 确保 ctx / srcNode 已就绪
    if (!this._analyserL) {
      this._splitter = this._ctx.createChannelSplitter(2);
      this._srcNode.connect(this._splitter);
      this._analyserL = this._ctx.createAnalyser();
      this._analyserR = this._ctx.createAnalyser();
      for (const a of [this._analyserL, this._analyserR]) {
        a.fftSize = 1024;
        a.smoothingTimeConstant = 0.5;
      }
      this._splitter.connect(this._analyserL, 0);
      this._splitter.connect(this._analyserR, 1);
    }
    if (this._ctx.state === 'suspended') this._ctx.resume().catch(() => {});
    return { left: this._analyserL, right: this._analyserR, ctx: this._ctx, main };
  }
}
