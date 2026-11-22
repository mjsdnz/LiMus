/**
 * local-source.js — 本地文件音源
 *
 * 将现有 AudioEngine + CoverExtractor + LyricsEngine 包装为 MusicSource 接口。
 * 这是"默认音源"，保持 v1.1.0 的所有本地文件播放功能不变。
 *
 * 能力：canControl=true, hasLyrics=true, hasCoverArt=true, hasAudioStream=true
 */

import { MusicSource } from './music-source.js';
import { AudioEngine } from '../audio-engine.js';
import { CoverExtractor } from '../cover-extractor.js';

export class LocalFileSource extends MusicSource {
  /**
   * @param {AudioEngine}  audioEngine  共享的音频引擎（必须与主程序使用同一个实例）
   * @param {LyricsEngine} lyricsEngine 歌词引擎
   *
   * 注意：不要在这里 new AudioEngine()。
   * 主程序用自己的 audioEngine 加载并播放（见 main.js 的 _loadPlaylistItem），
   * 而 SourceManager 的控制方法（play/pause/next/previous）会转发到本类的
   * audioEngine。若两者不是同一个实例，控制命令就会作用在一个从未加载过
   * 音频的空引擎上 —— 表现为"能动但没反应"，且 getNowPlaying() 恒为 null。
   */
  constructor(audioEngine, lyricsEngine = null) {
    super('local', '本地文件');
    this.capabilities = {
      canControl:     true,
      hasLyrics:      true,
      hasCoverArt:    true,
      hasAudioStream: true,
      canSeek:        true,
    };

    this.audioEngine = audioEngine || new AudioEngine();
    // CoverExtractor 全是静态方法，不需要实例化（这行原先是 new CoverExtractor()，
    // 而后面的代码把它当实例用，才引出"封面一直是坏的"）
    this.coverExtractor = null;
    this.lyricsEngine = lyricsEngine;

    this.playlist = [];
    this.currentIndex = -1;
    this.loopMode = 'list';
    this.currentFilePath = null;
  }

  async connect(config = {}) {
    // 本地文件不需要连接，直接就绪
    this.connected = true;

    // 桥接 AudioEngine 事件 → MusicSource 事件。
    // 用 onTick 订阅（而不是给 onUpdate 赋值）：主程序也要监听每帧更新，
    // 单槽属性会互相覆盖；而且引擎过去以无参方式调用 onUpdate()，
    // 这里读 info.currentTime 就会抛 "Cannot read properties of undefined"。
    if (this._unsubTick) { this._unsubTick(); this._unsubTick = null; }
    this._unsubTick = this.audioEngine.onTick(({ currentTime, duration }) => {
      this._emit('positionUpdate', { position: currentTime, duration });
    });

    if (this._unsubEnded) { this._unsubEnded(); this._unsubEnded = null; }
    this._unsubEnded = this.audioEngine.onPlayEnded(() => {
      this._handleTrackEnded();
    });

    return true;
  }

  async disconnect() {
    // 先退订，避免引擎释放后回调仍被触发
    if (this._unsubTick) { this._unsubTick(); this._unsubTick = null; }
    if (this._unsubEnded) { this._unsubEnded(); this._unsubEnded = null; }
    // 记录暂停位置再卸载：切走本地的行为是"暂停"，切回来应能续上。
    // （dispose() 会丢弃解码后的 audioBuffer，所以恢复时需要重新加载。）
    try {
      if (this.audioEngine && this.audioEngine.audioBuffer) {
        this._resumePosition = this.audioEngine.getCurrentTime();
      }
    } catch (e) { /* 引擎已不可用，忽略 */ }
    this.audioEngine.dispose();
    this.connected = false;
    await super.disconnect();
  }

  /**
   * 切换模式导致的挂起：暂停播放并记住进度，但**不卸载音频**。
   *
   * 与 disconnect() 的区别：disconnect 会 dispose() 引擎、丢失解码数据；
   * 而用户从本地切到系统音源时只是"不想听到本地声音"，切回来应该还是
   * 同一首歌、同一进度。SourceManager 会在 disconnect 之前先调用本方法。
   */
  async suspendForSwitch() {
    try {
      if (this.audioEngine && this.audioEngine.audioBuffer) {
        this._resumePosition = this.audioEngine.getCurrentTime();
        this.audioEngine.pause();
      }
    } catch (e) {
      console.error('[local] suspendForSwitch 失败:', e);
    }
    this._setPlaying('paused');
  }

  /**
   * 切回本地模式时调用：重新加载上次的文件并定位到暂停位置，但**不自动播放**。
   * 与"切走时暂停"的语义保持一致 —— 用户切回来看到的是同一首歌、同一进度。
   * @returns {Promise<boolean>} 是否成功恢复
   */
  async restoreLastTrack() {
    if (!this.currentFilePath) return false;
    try {
      const buffer = await window.electronAPI.readFile(this.currentFilePath);
      if (!buffer) return false;

      // 同样必须在解码前提取封面（decodeAudioData 会 detach buffer）
      const restoredCover = CoverExtractor.extract(buffer);
      if (restoredCover) this._currentCoverUrl = restoredCover;

      await this.audioEngine.loadFromArrayBuffer(buffer, this.currentFilePath);
      if (this._resumePosition > 0) {
        try { this.audioEngine.seek(this._resumePosition); } catch (e) { /* 越界则从头 */ }
      }
      // 保持暂停：不调用 play()
      this._setPlaying('paused');
      return true;
    } catch (e) {
      console.error('[local] 恢复上次曲目失败:', e);
      return false;
    }
  }

  // ─── 播放列表管理 ───

  setPlaylist(files, startIndex = 0) {
    this.playlist = files;
    this.currentIndex = startIndex;
  }

  async loadAndPlay(filePath, fileName) {
    this.currentFilePath = filePath;

    // 通过 IPC 读取文件
    const buffer = await window.electronAPI.readFile(filePath);

    // 解析标题和艺术家（会写入 this._currentTitle / _currentArtist）
    const { title, artist } = this._parseFileName(fileName);

    // 必须在解码之前提取封面：
    // decodeAudioData() 会 detach 传入的 ArrayBuffer，之后再读就是空缓冲区。
    //
    // CoverExtractor 的方法都是 static，不能当实例方法调用 ——
    // 原先写 this.coverExtractor.extractFromBuffer(...) / generateGradientCover(...)
    // 这两个方法根本不存在，抛出的 TypeError 又被 catch 吞掉，
    // 于是封面永远是 null（"封面一直是坏的"的根因）。
    let coverUrl = CoverExtractor.extract(buffer);
    if (!coverUrl) coverUrl = CoverExtractor.generateGradient(fileName);
    this._currentCoverUrl = coverUrl || null;

    await this.audioEngine.loadFromArrayBuffer(buffer, fileName);
    this.audioEngine.play();

    const track = {
      title,
      artist,
      album: '',
      position: 0,
      duration: this.audioEngine.duration,
      state: 'playing',
      coverUrl: this._currentCoverUrl,
      source: 'local',
    };

    this._emit('trackChange', track);
    this._setPlaying('playing');   // 同步 isPlaying 并广播 stateChange
    return track;
  }

  // ─── MusicSource 接口 ───

  async getNowPlaying() {
    if (!this.audioEngine.audioBuffer) return null;

    return {
      title: this._currentTitle || '未知曲目',
      artist: this._currentArtist || '—',
      album: '',
      position: this.audioEngine.getCurrentTime(),
      duration: this.audioEngine.duration,
      state: this.audioEngine.isPlaying ? 'playing' : 'paused',
      coverUrl: this._currentCoverUrl || null,
      source: 'local',
    };
  }

  async play() {
    this.audioEngine.play();
    this._setPlaying('playing');
  }

  async pause() {
    this.audioEngine.pause();
    this._setPlaying('paused');
  }

  async next() {
    if (this.playlist.length === 0) return;
    this.currentIndex = (this.currentIndex + 1) % this.playlist.length;
    const file = this.playlist[this.currentIndex];
    // 拖放进来的 File 对象没有磁盘路径（Electron 已移除 File.path），
    // 这种情况跳过 —— 实际切换曲目由 main.js 的 _loadPlaylistItem 负责，
    // 它支持 item.file.arrayBuffer()。
    if (!file || !file.path) return;
    return this.loadAndPlay(file.path, file.name);
  }

  async previous() {
    if (this.playlist.length === 0) return;
    this.currentIndex = (this.currentIndex - 1 + this.playlist.length) % this.playlist.length;
    const file = this.playlist[this.currentIndex];
    if (!file || !file.path) return;
    return this.loadAndPlay(file.path, file.name);
  }

  async seek(pos) {
    this.audioEngine.seek(pos);
  }

  getFrequencyData() {
    return this.audioEngine.getFrequencyData();
  }

  // ─── 歌词 ───

  async getLyrics(track) {
    if (!this.lyricsEngine) return null;
    // lyricsEngine 的歌词由 main.js 通过 LRC 文件加载设置
    // 这里返回当前已加载的歌词
    if (this.lyricsEngine.lines && this.lyricsEngine.lines.length > 0) {
      return {
        lines: this.lyricsEngine.lines,
        source: 'local-lrc',
      };
    }
    return null;
  }

  // ─── 内部方法 ───

  _parseFileName(fileName) {
    // "Artist - Title.mp3" → { artist: "Artist", title: "Title" }
    const name = fileName.replace(/\.[^/.]+$/, ''); // 去扩展名
    const parts = name.split(/\s*-\s*/);
    if (parts.length >= 2) {
      this._currentTitle = parts.slice(1).join(' - ');
      this._currentArtist = parts[0];
    } else {
      this._currentTitle = name;
      this._currentArtist = '未知艺术家';
    }
    return { title: this._currentTitle, artist: this._currentArtist };
  }

  _handleTrackEnded() {
    if (this.loopMode === 'single') {
      this.audioEngine.seek(0);
      this.audioEngine.play();
    } else {
      this.next();
    }
  }
}
