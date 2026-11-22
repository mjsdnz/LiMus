/**
 * spotify-source.js — Spotify Web API 音源
 *
 * 通过 Spotify Web API 获取用户正在播放的曲目，支持反向控制。
 *
 * 授权流程：OAuth 2.0 PKCE（不需要 Client Secret，适合桌面应用）
 *   1. 生成 code_verifier + code_challenge
 *   2. 打开浏览器到 Spotify 授权页
 *   3. 用户授权后回调拿到 code
 *   4. 用 code + code_verifier 换 access_token + refresh_token
 *   5. 轮询 /v1/me/player/currently-playing
 *
 * 前置条件：
 *   - 用户需要在 Spotify Developer Dashboard 创建一个 App
 *   - 设置 Redirect URI 为 http://localhost:8888/callback
 *   - 在设置面板填入 Client ID
 *
 * 注意：需要 Spotify Premium 账户才能控制播放（play/pause/next/prev）
 *       非 Premium 也能获取"正在播放"信息，但不能控制
 */

import { MusicSource } from './music-source.js';

const SPOTIFY_AUTH_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SPOTIFY_API_URL = 'https://api.spotify.com/v1';
const REDIRECT_URI = 'http://localhost:8888/callback';
const SCOPES = 'user-read-currently-playing user-read-playback-state user-modify-playback-state';

export class SpotifySource extends MusicSource {
  constructor() {
    super('spotify', 'Spotify');
    this.capabilities = {
      canControl:     true,
      hasLyrics:      false,  // Spotify API 不直接提供歌词
      hasCoverArt:    true,   // Spotify 提供 album images
      hasAudioStream: false,
      canSeek:        true,
    };

    this.clientId = '';
    this.accessToken = '';
    this.refreshToken = '';
    this.tokenExpiry = 0;
    this._stopPolling = null;
  }

  async connect(config = {}) {
    this.clientId = config.clientId || '';
    this.accessToken = config.accessToken || '';
    this.refreshToken = config.refreshToken || '';
    this.tokenExpiry = config.tokenExpiry || 0;

    if (!this.clientId) {
      this._emit('error', { message: '需要填写 Spotify Client ID' });
      return false;
    }

    // 如果有有效的 access token，直接就绪
    if (this.accessToken && Date.now() < this.tokenExpiry) {
      this.connected = true;
      this._startPollingNowPlaying();
      return true;
    }

    // 如果有 refresh token，尝试刷新
    if (this.refreshToken) {
      const ok = await this._refreshAccessToken();
      if (ok) {
        this.connected = true;
        this._startPollingNowPlaying();
        return true;
      }
    }

    // 需要用户授权
    this._emit('error', { message: '需要 Spotify 授权', needAuth: true });
    return false;
  }

  async disconnect() {
    if (this._stopPolling) {
      this._stopPolling();
      this._stopPolling = null;
    }
    this.connected = false;
    await super.disconnect();
  }

  // ─── OAuth PKCE ───

  async startAuth() {
    if (!this.clientId) {
      this._emit('error', { message: '请先填写 Client ID' });
      return;
    }

    // 生成 PKCE
    const codeVerifier = this._generateRandomString(64);
    const codeChallenge = await this._sha256Base64Url(codeVerifier);

    // 存 verifier 供回调使用
    sessionStorage.setItem('spotify_code_verifier', codeVerifier);

    // 构建授权 URL
    const params = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      redirect_uri: REDIRECT_URI,
      scope: SCOPES,
      code_challenge_method: 'S256',
      code_challenge: codeChallenge,
    });

    // 通过 IPC 让主进程打开浏览器
    await window.electronAPI.spotify.openAuth(`${SPOTIFY_AUTH_URL}?${params}`);
  }

  async handleCallback(code) {
    const codeVerifier = sessionStorage.getItem('spotify_code_verifier');
    if (!codeVerifier) {
      this._emit('error', { message: '授权状态丢失，请重试' });
      return false;
    }

    // 用 code 换 token
    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      code_verifier: codeVerifier,
    });

    try {
      const resp = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });

      if (!resp.ok) {
        const err = await resp.json();
        this._emit('error', { message: `Spotify 授权失败: ${err.error_description || err.error}` });
        return false;
      }

      const data = await resp.json();
      this._setTokens(data);

      this.connected = true;
      this._startPollingNowPlaying();
      this._emit('authSuccess', { accessToken: this.accessToken });
      return true;
    } catch (e) {
      this._emit('error', { message: `授权网络错误: ${e.message}` });
      return false;
    }
  }

  async _refreshAccessToken() {
    if (!this.refreshToken) return false;

    const body = new URLSearchParams({
      client_id: this.clientId,
      grant_type: 'refresh_token',
      refresh_token: this.refreshToken,
    });

    try {
      const resp = await fetch(SPOTIFY_TOKEN_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
      });

      if (!resp.ok) return false;

      const data = await resp.json();
      this._setTokens(data);
      return true;
    } catch (e) {
      return false;
    }
  }

  _setTokens(data) {
    this.accessToken = data.access_token;
    if (data.refresh_token) this.refreshToken = data.refresh_token;
    this.tokenExpiry = Date.now() + (data.expires_in - 60) * 1000; // 提前 60s 过期

    // 保存到配置
    this._emit('tokensUpdated', {
      accessToken: this.accessToken,
      refreshToken: this.refreshToken,
      tokenExpiry: this.tokenExpiry,
    });
  }

  // ─── API 调用 ───

  async _apiCall(endpoint, method = 'GET', body = null) {
    // 检查 token 是否过期
    if (Date.now() >= this.tokenExpiry) {
      const ok = await this._refreshAccessToken();
      if (!ok) {
        this._emit('error', { message: 'Token 过期且无法刷新，请重新授权' });
        return null;
      }
    }

    const headers = { 'Authorization': `Bearer ${this.accessToken}` };
    if (body) {
      headers['Content-Type'] = 'application/json';
    }

    try {
      const resp = await fetch(`${SPOTIFY_API_URL}${endpoint}`, {
        method,
        headers,
        body: body ? JSON.stringify(body) : null,
      });

      if (resp.status === 204) return null; // 没有在播放
      if (!resp.ok) {
        if (resp.status === 401) {
          const ok = await this._refreshAccessToken();
          if (ok) return this._apiCall(endpoint, method, body); // 重试
        }
        return null;
      }

      return await resp.json();
    } catch (e) {
      return null;
    }
  }

  // ─── 轮询 Now Playing ───

  _startPollingNowPlaying() {
    if (this._stopPolling) this._stopPolling();

    let lastTrackId = null;

    this._stopPolling = this._startPolling(async () => {
      const data = await this._apiCall('/me/player/currently-playing');
      if (!data || !data.item) {
        // 没有在播放
        if (lastTrackId !== null) {
          lastTrackId = null;
          this._emit('stateChange', 'stopped');
        }
        return;
      }

      const trackId = data.item.id;
      const track = {
        title:    data.item.name,
        artist:   data.item.artists.map(a => a.name).join(', '),
        album:    data.item.album.name,
        position: data.progress_ms / 1000,
        duration: data.item.duration_ms / 1000,
        state:    data.is_playing ? 'playing' : 'paused',
        coverUrl: data.item.album.images?.[0]?.url || null,
        source:   'spotify',
      };

      // 曲目变化
      if (trackId !== lastTrackId) {
        lastTrackId = trackId;
        this._emit('trackChange', track);
      } else {
        // 只更新位置
        this._emit('positionUpdate', {
          position: track.position,
          duration: track.duration,
        });
        // 状态变化
        const stateChanged = data.is_playing !== this._lastIsPlaying;
        if (stateChanged) {
          this._lastIsPlaying = data.is_playing;
          this._emit('stateChange', track.state);
        }
      }

      this._lastIsPlaying = data.is_playing;
    }, 2000); // 每 2 秒轮询
  }

  // ─── MusicSource 接口 ───

  async getNowPlaying() {
    const data = await this._apiCall('/me/player/currently-playing');
    if (!data || !data.item) return null;

    return {
      title:    data.item.name,
      artist:   data.item.artists.map(a => a.name).join(', '),
      album:    data.item.album.name,
      position: data.progress_ms / 1000,
      duration: data.item.duration_ms / 1000,
      state:    data.is_playing ? 'playing' : 'paused',
      coverUrl: data.item.album.images?.[0]?.url || null,
      source:   'spotify',
    };
  }

  async play()     { await this._apiCall('/me/player/play', 'PUT'); }
  async pause()    { await this._apiCall('/me/player/pause', 'PUT'); }
  async next()     { await this._apiCall('/me/player/next', 'POST'); }
  async previous() { await this._apiCall('/me/player/previous', 'POST'); }

  async seek(pos) {
    await this._apiCall('/me/player/seek', 'PUT', { position_ms: Math.round(pos * 1000) });
  }

  async getCoverArt(track) {
    return track?.coverUrl || null;
  }

  // ─── PKCE 工具 ───

  _generateRandomString(length) {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    let result = '';
    const values = crypto.getRandomValues(new Uint8Array(length));
    for (let i = 0; i < length; i++) {
      result += chars[values[i] % chars.length];
    }
    return result;
  }

  async _sha256Base64Url(plain) {
    const encoder = new TextEncoder();
    const data = encoder.encode(plain);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return btoa(String.fromCharCode(...new Uint8Array(digest)))
      .replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
  }
}
