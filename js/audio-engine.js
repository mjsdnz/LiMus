/**
 * audio-engine.js
 * Web Audio API 封装模块
 *
 * 功能：
 * - 封装 AudioContext + AnalyserNode，提供频谱数据提取
 * - 支持从文件、URL 加载音频，以及生成合成示例音频
 * - 提供 play / pause / seek 等播放控制
 * - 播放时通过 requestAnimationFrame 持续通知状态更新
 *
 * 导出：AudioEngine 类
 */

export class AudioEngine {
  constructor() {
    // AudioContext 延迟初始化（需用户交互后才能创建）
    this.audioContext = null;
    this.analyser = null;
    this.source = null;

    // 解码后的音频缓冲
    this.audioBuffer = null;
    this.duration = 0;

    // 播放时间追踪
    this.startTime = 0;   // 本次 play 时的 audioContext.currentTime
    this.offset = 0;      // 暂停时记录的播放偏移
    this.isPlaying = false;

    // 频谱数据容器（fftSize=256 → frequencyBinCount=128）
    this.frequencyData = new Uint8Array(128);

    // 回调 —— 改成监听器列表，而不是单槽属性。
    //
    // 原因：主程序（写 PlaybackState）和 LocalFileSource（转发 positionUpdate）
    // 都需要监听每帧更新，而单槽属性会让后注册的覆盖先注册的 —— 原先正是如此，
    // main.js 的 onUpdate 被 LocalFileSource.connect 覆盖掉，状态就再也收不到更新。
    // 同时原实现调用 onUpdate() 不传参，而订阅方却去读 info.currentTime，
    // 于是抛 "Cannot read properties of undefined"。现在统一由引擎传入参数。
    this._updateListeners = [];
    this._endedListeners = [];

    // 兼容旧用法：仍然可以用 this.onUpdate = fn 赋值（会被当作一个监听器）
    this.onUpdate = null;
    this.onEnded = null;

    this.rafId = null;
  }

  /** 订阅每帧更新，回调收到 { currentTime, duration } */
  onTick(callback) {
    this._updateListeners.push(callback);
    return () => {
      const i = this._updateListeners.indexOf(callback);
      if (i >= 0) this._updateListeners.splice(i, 1);
    };
  }

  /** 订阅播放结束 */
  onPlayEnded(callback) {
    this._endedListeners.push(callback);
    return () => {
      const i = this._endedListeners.indexOf(callback);
      if (i >= 0) this._endedListeners.splice(i, 1);
    };
  }

  _emitTick() {
    const info = { currentTime: this.getCurrentTime(), duration: this.duration || 0 };
    for (const cb of this._updateListeners) {
      try { cb(info); } catch (e) { console.error('[AudioEngine] tick listener error:', e); }
    }
    if (typeof this.onUpdate === 'function') {
      try { this.onUpdate(info); } catch (e) { console.error('[AudioEngine] onUpdate error:', e); }
    }
  }

  _emitEnded() {
    for (const cb of this._endedListeners) {
      try { cb(); } catch (e) { console.error('[AudioEngine] ended listener error:', e); }
    }
    if (typeof this.onEnded === 'function') {
      try { this.onEnded(); } catch (e) { console.error('[AudioEngine] onEnded error:', e); }
    }
  }

  /**
   * 初始化 AudioContext 与 AnalyserNode（延迟创建，确保用户交互后调用）
   */
  _initContext() {
    if (this.audioContext) return;
    const Ctx = window.AudioContext || window.webkitAudioContext;
    this.audioContext = new Ctx();
    this.analyser = this.audioContext.createAnalyser();
    this.analyser.fftSize = 256;
    this.analyser.smoothingTimeConstant = 0.85;
    this.analyser.connect(this.audioContext.destination);
  }

  /**
   * 从用户上传的 File 对象加载音频
   * @param {File} file
   */
  async loadAudioFile(file) {
    this._initContext();
    const arrayBuffer = await file.arrayBuffer();
    this.audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    this.duration = this.audioBuffer.duration;
    this.offset = 0;
  }

  /**
   * 从 URL 加载音频
   * @param {string} url
   */
  async loadAudioFromUrl(url) {
    this._initContext();
    const response = await fetch(url);
    const arrayBuffer = await response.arrayBuffer();
    this.audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    this.duration = this.audioBuffer.duration;
    this.offset = 0;
  }

  /**
   * 生成合成示例音频（用多个 oscillator 混合模拟一段简单旋律）
   * 使用 OfflineAudioContext 离线渲染为 AudioBuffer
   */
  async loadSynthesizedAudio() {
    this._initContext();
    const sampleRate = this.audioContext.sampleRate;
    const totalDuration = 16; // 总时长 16 秒

    const offlineCtx = new OfflineAudioContext(2, sampleRate * totalDuration, sampleRate);

    // 旋律音符序列：频率(Hz) + 起始时间 + 持续时间
    const melody = [
      { f: 261.63, t: 0.0,  d: 0.45 },  // C4
      { f: 329.63, t: 0.5,  d: 0.45 },  // E4
      { f: 392.00, t: 1.0,  d: 0.45 },  // G4
      { f: 523.25, t: 1.5,  d: 0.45 },  // C5
      { f: 392.00, t: 2.0,  d: 0.45 },  // G4
      { f: 329.63, t: 2.5,  d: 0.45 },  // E4
      { f: 440.00, t: 3.0,  d: 0.45 },  // A4
      { f: 392.00, t: 3.5,  d: 0.45 },  // G4
      { f: 349.23, t: 4.0,  d: 0.45 },  // F4
      { f: 329.63, t: 4.5,  d: 0.45 },  // E4
      { f: 293.66, t: 5.0,  d: 0.45 },  // D4
      { f: 261.63, t: 5.5,  d: 0.9  },  // C4
      { f: 392.00, t: 6.8,  d: 0.45 },  // G4
      { f: 440.00, t: 7.3,  d: 0.45 },  // A4
      { f: 523.25, t: 7.8,  d: 0.45 },  // C5
      { f: 587.33, t: 8.3,  d: 0.45 },  // D5
      { f: 523.25, t: 8.8,  d: 0.45 },  // C5
      { f: 493.88, t: 9.3,  d: 0.45 },  // B4
      { f: 440.00, t: 9.8,  d: 0.45 },  // A4
      { f: 392.00, t: 10.3, d: 0.45 },  // G4
      { f: 329.63, t: 10.8, d: 0.45 },  // E4
      { f: 261.63, t: 11.3, d: 1.2  },  // C4
      { f: 329.63, t: 12.8, d: 0.45 },  // E4
      { f: 392.00, t: 13.3, d: 0.45 },  // G4
      { f: 523.25, t: 13.8, d: 0.45 },  // C5
      { f: 659.25, t: 14.3, d: 1.5  },  // E5
    ];

    // 为每个音符创建 oscillator + gain（ADSR 包络）
    for (const note of melody) {
      const osc = offlineCtx.createOscillator();
      const gain = offlineCtx.createGain();
      osc.type = 'triangle';
      osc.frequency.value = note.f;

      // ADSR 包络：快速起音 → 缓慢衰减 → 释放
      gain.gain.setValueAtTime(0, note.t);
      gain.gain.linearRampToValueAtTime(0.25, note.t + 0.02);   // Attack
      gain.gain.linearRampToValueAtTime(0.18, note.t + note.d * 0.5); // Decay/Sustain
      gain.gain.linearRampToValueAtTime(0, note.t + note.d);     // Release

      osc.connect(gain);
      gain.connect(offlineCtx.destination);
      osc.start(note.t);
      osc.stop(note.t + note.d);
    }

    // 添加低音伴奏（每 2 秒一个低音和弦）
    const bassNotes = [
      { f: 130.81, t: 0.0  },  // C3
      { f: 130.81, t: 2.0  },
      { f: 174.61, t: 4.0  },  // F3
      { f: 196.00, t: 6.0  },  // G3
      { f: 196.00, t: 8.0  },
      { f: 174.61, t: 10.0 },
      { f: 130.81, t: 12.0 },
      { f: 130.81, t: 14.0 },
    ];
    for (const bn of bassNotes) {
      const osc = offlineCtx.createOscillator();
      const gain = offlineCtx.createGain();
      osc.type = 'sine';
      osc.frequency.value = bn.f;
      gain.gain.setValueAtTime(0, bn.t);
      gain.gain.linearRampToValueAtTime(0.12, bn.t + 0.05);
      gain.gain.linearRampToValueAtTime(0, bn.t + 1.8);
      osc.connect(gain);
      gain.connect(offlineCtx.destination);
      osc.start(bn.t);
      osc.stop(bn.t + 1.8);
    }

    this.audioBuffer = await offlineCtx.startRendering();
    this.duration = this.audioBuffer.duration;
    this.offset = 0;
  }

  /**
   * 播放音频（从当前 offset 继续）
   */
  play() {
    if (!this.audioBuffer) return;
    this._initContext();
    if (this.audioContext.state === 'suspended') {
      this.audioContext.resume();
    }

    // 每次播放都创建新的 BufferSource（一个 source 只能 start 一次）
    this.source = this.audioContext.createBufferSource();
    this.source.buffer = this.audioBuffer;
    this.source.connect(this.analyser);

    this.startTime = this.audioContext.currentTime;
    this.isPlaying = true;

    // 监听自然结束
    this.source.onended = () => {
      if (this.isPlaying) {
        const t = this.getCurrentTime();
        if (t >= this.duration - 0.1) {
          this.isPlaying = false;
          this.offset = 0;
          this._stopUpdateLoop();
          this._emitEnded();
        }
      }
    };

    this.source.start(0, this.offset);
    this._startUpdateLoop();
  }

  /**
   * 暂停音频
   */
  pause() {
    if (!this.isPlaying) return;
    this.offset = this.getCurrentTime();
    this.isPlaying = false;
    try { this.source.stop(); } catch (e) { /* 已停止 */ }
    this._stopUpdateLoop();
  }

  /**
   * 跳转到指定时间
   * @param {number} time 目标时间（秒）
   */
  seek(time) {
    const wasPlaying = this.isPlaying;
    if (wasPlaying) {
      this.isPlaying = false;
      try { this.source.stop(); } catch (e) { /* */ }
      this._stopUpdateLoop();
    }
    this.offset = Math.max(0, Math.min(time, this.duration || 0));
    if (wasPlaying) this.play();
  }

  /**
   * 获取当前播放时间（秒）
   * @returns {number}
   */
  getCurrentTime() {
    if (!this.audioContext || !this.audioBuffer) return 0;
    if (this.isPlaying) {
      return this.offset + (this.audioContext.currentTime - this.startTime);
    }
    return this.offset;
  }

  /**
   * 获取音频总时长（秒）
   * @returns {number}
   */
  getDuration() {
    return this.duration;
  }

  /**
   * 获取频谱数据（128 个频段，每个值 0-255）
   * @returns {Uint8Array}
   */
  getFrequencyData() {
    if (this.analyser) {
      this.analyser.getByteFrequencyData(this.frequencyData);
    }
    return this.frequencyData;
  }

  /**
   * 启动 requestAnimationFrame 更新循环
   */
  _startUpdateLoop() {
    const loop = () => {
      if (!this.isPlaying) return;
      this._emitTick();
      this.rafId = requestAnimationFrame(loop);
    };
    loop();
  }

  /**
   * 停止更新循环
   */
  _stopUpdateLoop() {
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /**
   * 从 ArrayBuffer 加载音频（Electron 文件读取后使用）
   */
  async loadFromArrayBuffer(arrayBuffer) {
    this._initContext();
    this.audioBuffer = await this.audioContext.decodeAudioData(arrayBuffer);
    this.duration = this.audioBuffer.duration;
    this.offset = 0;
  }

  /**
   * 保存原始 buffer 引用（供封面提取使用）
   */
  setRawBuffer(arrayBuffer) {
    this._rawBuffer = arrayBuffer;
  }

  getRawBuffer() {
    return this._rawBuffer;
  }

  /**
   * 释放资源（切换歌曲或退出时调用）
   */
  dispose() {
    this._stopUpdateLoop();
    if (this.source) {
      try { this.source.stop(); } catch (e) {}
      try { this.source.disconnect(); } catch (e) {}
      this.source = null;
    }
    if (this.analyser) {
      try { this.analyser.disconnect(); } catch (e) {}
      this.analyser = null;
    }
    if (this.audioContext && this.audioContext.state !== "closed") {
      try { this.audioContext.close(); } catch (e) {}
    }
    this.audioContext = null;
    this.audioBuffer = null;
    this._rawBuffer = null;
    this.duration = 0;
    this.offset = 0;
    this.isPlaying = false;
    this.frequencyData = new Uint8Array(128);
  }
}
