/**
 * mpris-source.js — MPRIS 音源（Linux）
 *
 * 通过 D-Bus MPRIS2 协议监听 Linux 上的媒体播放器：
 *   - Spotify (spotify)
 *   - VLC (vlc)
 *   - Rhythmbox (rhythmbox)
 *   - 网易云音乐 Linux 版 (netease-cloud-music)
 *   - 任何实现 org.mpris.MediaPlayer2.* 的播放器
 *
 * 工作原理：
 *   1. 连接 D-Bus Session Bus
 *   2. 枚举所有 org.mpris.MediaPlayer2.* 服务名
 *   3. 订阅 Properties.PropertiesChanged 信号 → 实时感知曲目/状态变化
 *   4. 轮询 Position 属性 → 更新播放进度
 *   5. 调用 Play/Pause/Next/Previous 方法 → 反向控制播放器
 *
 * 注意：D-Bus 通信在 Electron 主进程进行（Node.js 环境），
 * 这里通过 IPC 与主进程通信，不在渲染进程直接操作 D-Bus。
 */

import { MusicSource } from './music-source.js';

export class MPRISSource extends MusicSource {
  constructor() {
    super('mpris', '系统播放器 (MPRIS)');
    this.capabilities = {
      canControl:     true,
      hasLyrics:      false,  // MPRIS 不提供歌词
      hasCoverArt:    true,   // MPRIS 提供 mpris:artUrl
      hasAudioStream: false,  // 无法获取音频流
      canSeek:        true,
    };

    this.players = [];         // 检测到的播放器列表
    this.activePlayer = null;  // 当前监听的播放器 bus name
    this._stopPolling = null;
    // 播放状态。main.js 的 _togglePlayPause() 读 source.isPlaying 决定发
    // pause 还是 play，缺了它就会永远走 else 分支（只能播放不能暂停）。
    this.isPlaying = false;
  }

  async connect(config = {}) {
    if (!window.electronAPI?.mpris) {
      console.warn('[MPRIS] D-Bus IPC not available');
      this._emit('error', { message: 'D-Bus 不可用（仅支持 Linux）' });
      return false;
    }

    this.connected = true;

    // 订阅 MPRIS 事件（主进程通过 D-Bus 监听）
    window.electronAPI.mpris.onPlayerListChanged((players) => {
      this.players = players;
      // 自动选择第一个可用播放器
      if (!this.activePlayer && players.length > 0) {
        this._selectPlayer(players[0]);
      }
    });

    window.electronAPI.mpris.onTrackChanged((data) => {
      if (data.player !== this.activePlayer) return;
      this._handleTrackChanged(data);
    });

    window.electronAPI.mpris.onStateChanged((data) => {
      if (data.player !== this.activePlayer) return;
      // _setPlaying 会同时更新 this.isPlaying 并广播 stateChange
      this._setPlaying(data.state);
    });

    // 请求初始播放器列表
    const players = await window.electronAPI.mpris.getPlayers();
    this.players = players;

    if (players.length > 0) {
      this._selectPlayer(players[0]);
      return true;
    }

    // 没有检测到播放器，但保持连接等待
    console.log('[MPRIS] No players detected, waiting...');
    return true;
  }

  async disconnect() {
    if (this._stopPolling) {
      this._stopPolling();
      this._stopPolling = null;
    }
    this.connected = false;
    this.activePlayer = null;
    await super.disconnect();
  }

  // ─── 播放器选择 ───

  _selectPlayer(player) {
    this.activePlayer = player.busName;
    console.log(`[MPRIS] Active player: ${player.identity} (${player.busName})`);

    // 开始轮询 Position
    if (this._stopPolling) this._stopPolling();
    this._stopPolling = this._startPolling(async () => {
      if (!this.activePlayer) return;
      try {
        const pos = await window.electronAPI.mpris.getPosition(this.activePlayer);
        if (pos !== null) {
          this._emit('positionUpdate', { position: pos / 1e6 }); // μs → s
        }
      } catch (e) {
        // 播放器可能已退出
      }
    }, 500);

    // 立即获取一次当前曲目
    this._fetchNowPlaying();
  }

  async _fetchNowPlaying() {
    if (!this.activePlayer) return null;
    try {
      const data = await window.electronAPI.mpris.getMetadata(this.activePlayer);
      if (data) this._handleTrackChanged(data);
    } catch (e) {
      // 忽略
    }
  }

  _handleTrackChanged(data) {
    const track = {
      title:    data.metadata?.['xesam:title']  || '未知曲目',
      artist:   (data.metadata?.['xesam:artist'] || []).join(', ') || '未知艺术家',
      album:    data.metadata?.['xesam:album']  || '',
      position: (data.position || 0) / 1e6,
      duration: (data.metadata?.['mpris:length'] || 0) / 1e6,
      state:    data.playbackStatus || 'stopped',
      coverUrl: data.metadata?.['mpris:artUrl'] || null,
      source:   'mpris',
    };
    this._emit('trackChange', track);
  }

  // ─── MusicSource 接口 ───

  async getNowPlaying() {
    return this._fetchNowPlaying();
  }

  async play() {
    if (this.activePlayer) await window.electronAPI.mpris.call(this.activePlayer, 'Play');
  }

  async pause() {
    if (this.activePlayer) await window.electronAPI.mpris.call(this.activePlayer, 'Pause');
  }

  async next() {
    if (this.activePlayer) await window.electronAPI.mpris.call(this.activePlayer, 'Next');
  }

  async previous() {
    if (this.activePlayer) await window.electronAPI.mpris.call(this.activePlayer, 'Previous');
  }

  async seek(pos) {
    if (this.activePlayer) {
      await window.electronAPI.mpris.call(this.activePlayer, 'SetPosition', {
        position: Math.round(pos * 1e6), // s → μs
      });
    }
  }

  // ─── 封面 ───

  async getCoverArt(track) {
    // MPRIS 的 artUrl 已在 track.coverUrl 中
    return track?.coverUrl || null;
  }
}
