/**
 * visualizer.js
 * Canvas 频谱可视化模块 — 插件宿主
 *
 * 职责：
 * - 管理 Canvas、DPR、requestAnimationFrame 动画循环
 * - 数据采集：local 模式从 AudioEngine.getFrequencyData()，external 模式从 feedSpectrum()
 * - 帧间平滑状态（smoothValues）维护，供插件使用
 * - 断流看门狗（external 模式 3 秒无数据 → onStale 回调）
 * - 渲染委托给当前激活的插件（js/viz-plugins/*.js）
 *
 * 插件接口：
 *   { name, description, render(ctx, w, h, data, opts) }
 *   data = { bars: number[0..1]×N, rms: 0..1, mode: 'local'|'external' }
 *   opts = { smoothValues, lerp, extSmoothRms }
 *
 * 热重载：
 *   setPlugin(name) 可运行时切换插件。
 *   主进程监听 viz-plugins/ 目录变更，发 IPC viz-plugin-changed，
 *   渲染进程调 reloadPlugin() 重新 dynamic import（blob URL 绕过缓存）。
 */

import surfacePlugin from './viz-plugins/surface.js';
import barsPlugin from './viz-plugins/bars.js';
import wavePlugin from './viz-plugins/wave.js';
import circularPlugin from './viz-plugins/circular.js';
import mirrorPlugin from './viz-plugins/mirror.js';

// 内置插件注册表（热重载时动态 import 覆盖）
const BUILTIN_PLUGINS = {
  surface: surfacePlugin,
  bars: barsPlugin,
  wave: wavePlugin,
  circular: circularPlugin,
  mirror: mirrorPlugin,
};

export class Visualizer {
  /**
   * @param {HTMLCanvasElement} canvas
   * @param {object} audioEngine AudioEngine 实例（external 模式可传 null）
   * @param {object} [options]
   * @param {'local'|'external'} [options.mode='local']
   * @param {number}   [options.barCount=32]
   * @param {Function} [options.onStale]
   * @param {string}   [options.pluginName='surface'] 初始插件名
   */
  constructor(canvas, audioEngine, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.audioEngine = audioEngine;

    this.mode = options.mode || 'local';
    this.onStale = options.onStale || null;
    this.staleMs = options.staleMs || 3000;

    this.barCount = options.barCount || 32;
    this.barGap = 2;
    this.rafId = null;
    this.running = false;

    // 帧间平滑
    this.smoothValues = new Array(this.barCount).fill(0);

    // 外部源状态
    this.extBars = new Array(this.barCount).fill(0);
    this.extRms = 0;
    this.extSmoothRms = 0;
    this.lastFeedTs = 0;
    this._staleReported = false;

    // rms 平滑值包装对象（插件通过 .value 读写，跨帧保持）
    this._extSmoothRmsRef = { value: 0 };

    // 插件
    this.pluginName = options.pluginName || 'surface';
    this.plugin = BUILTIN_PLUGINS[this.pluginName] || surfacePlugin;

    this._setupCanvas();
  }

  /**
   * 运行时切换插件。
   * @param {string} name 插件名（bars / wave / circular / mirror）
   */
  setPlugin(name) {
    if (BUILTIN_PLUGINS[name]) {
      this.pluginName = name;
      this.plugin = BUILTIN_PLUGINS[name];
      console.log(`[visualizer] 插件切换 → ${name}`);
    } else {
      console.warn(`[visualizer] 未知插件: ${name}，保持 ${this.pluginName}`);
    }
  }

  /**
   * 热重载插件：从文件重新加载（绕过 ES module 缓存）。
   * 由主进程 IPC viz-plugin-changed 触发。
   * @param {string} name 插件名
   * @param {string} [fileContent] 插件文件内容（由主进程读取）；不传则只切内置
   */
  async reloadPlugin(name, fileContent) {
    if (fileContent) {
      try {
        // blob URL 没有文件基准路径，插件里的相对 import（如 './theme.js'）
        // 无法解析 → 会把它们改写成基于本模块位置解析出的绝对 URL。
        // （v1.3.6 引入 viz-plugins/theme.js 后必需；否则热重载静默回退到旧代码）
        const baseUrl = new URL('./viz-plugins/', import.meta.url).href;
        const source = fileContent.replace(
          /(\bfrom\s*['"])(\.\/[^'"]+)(['"])/g,
          (m, p1, rel, p3) => p1 + new URL(rel, baseUrl).href + p3
        );
        const blob = new Blob([source], { type: 'application/javascript' });
        const url = URL.createObjectURL(blob);
        const mod = await import(url);
        if (mod.default && mod.default.render) {
          this.pluginName = name;
          this.plugin = mod.default;
          URL.revokeObjectURL(url);
          console.log(`[visualizer] 插件热重载 → ${name}`);
          return;
        }
        URL.revokeObjectURL(url);
      } catch (e) {
        console.error(`[visualizer] 插件热重载失败 (${name}):`, e);
      }
    }
    // fallback：切内置
    this.setPlugin(name);
  }

  /**
   * 获取所有可用插件名列表。
   * @returns {Array<{name, description}>}
   */
  static listPlugins() {
    return Object.values(BUILTIN_PLUGINS).map(p => ({
      name: p.name,
      description: p.description,
    }));
  }

  /**
   * 外部模式：喂入一帧频谱（来自 electronAPI.smtc.onSpectrum）。
   */
  feedSpectrum(bars, rms) {
    if (this.mode !== 'external') return;
    for (let i = 0; i < this.barCount; i++) {
      const idx = Math.min(bars.length - 1, Math.floor(i * bars.length / this.barCount));
      this.extBars[i] = bars[idx] || 0;
    }
    this.extRms = rms || 0;
    this.lastFeedTs = performance.now();
    this._staleReported = false;
  }

  /**
   * 画布尺寸适配。
   *
   * 关键坑（v1.3.6 修复）：原来只在构造时量一次 getBoundingClientRect。
   * 但 Visualizer 是在进入可视化界面时懒创建的，那一刻容器还没展开到位
   * （实测 device 441×67，而展开后 CSS 是 441×236）—— 之后画布再没适配，
   * 整个图形被垂直拉伸 3.5 倍：圆形变竖长条、柱状图和波形全部变形。
   *
   * 现在：每次渲染前比对 client 尺寸，变化就重建缓冲；并重设 transform
   * （设置 canvas.width 会重置变换矩阵，直接 scale 会多次叠加）。
   */
  _setupCanvas() {
    const dpr = window.devicePixelRatio || 1;
    const cssW = this.canvas.clientWidth || this.canvas.getBoundingClientRect().width;
    const cssH = this.canvas.clientHeight || this.canvas.getBoundingClientRect().height;
    if (!cssW || !cssH) return;   // 还没布局，下一帧再试

    const devW = Math.round(cssW * dpr);
    const devH = Math.round(cssH * dpr);
    if (this.canvas.width !== devW || this.canvas.height !== devH) {
      this.canvas.width = devW;
      this.canvas.height = devH;
      // canvas.width 赋值会重置变换；用 setTransform 而不是 scale，避免重复叠加
      this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    this.width = cssW;
    this.height = cssH;
  }

  /**
   * 把 FFT 频谱映射成 barCount 个频段 —— 对数分布 + **自适应带宽**
   *
   * 两个历史问题：
   * 1. 原来按 bin 数**线性**切分，128 bin 平均分给 24 段。实测本机 fftSize=1024
   *    （512 bin、47Hz/bin），而当前曲目在 **2.6kHz 以上就是精确的 0**
   *    （B站 AAC 音轨高频被砍 + 该曲本身偏中低频）。固定映射到 10kHz，
   *    后 2/3 段永远是平的。
   * 2. 单纯给高频加增益没用 —— 那些 bin 的值就是 0，乘多少还是 0。
   *
   * 做法：动态估计"有效带宽"（从高到低找最后一个有能量的 bin，上升快下降慢地平滑），
   * 把 barCount 段**对数铺满 [40Hz, 有效上限]**。这样无论音源带宽多少，
   * 所有段都落在有信号的区间里，末段自然有起伏。
   * 段内取**最大值**而非平均 —— 段越宽越不会因为个别静音 bin 被拉平。
   */
  _bandsFromSpectrum(freqData) {
    const n = this.barCount;
    const out = new Array(n).fill(0);
    if (!freqData || !freqData.length) return out;

    const sampleRate = (this.audioEngine && this.audioEngine.audioContext
      ? this.audioEngine.audioContext.sampleRate : 48000) || 48000;
    const binHz = sampleRate / 2 / freqData.length;
    const maxBin = freqData.length - 1;

    // ── 1. 估计有效上限（忽略极低噪声）──
    const NOISE = 6;                       // 0-255 中低于此视为无信号
    let top = 8;
    for (let b = maxBin; b > 8; b--) {
      if (freqData[b] > NOISE) { top = b; break; }
    }
    if (this._hiBin == null) this._hiBin = top;
    // 上升快（换到高频丰富的曲子时立刻扩张）、下降慢（避免低频段忽上忽下）
    const k = top > this._hiBin ? 0.25 : 0.02;
    this._hiBin += (top - this._hiBin) * k;
    // 不留余量：上限就是实测的能量边界，否则末段会落进噪声区变成 0
    const hiBin = Math.max(10, Math.min(maxBin, Math.round(this._hiBin)));
    const loBin = 1;

    // ── 2. 对数分布到 [loBin, hiBin] ──
    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      // 在对数域插值：低频段窄、高频段宽
      const lo = Math.exp(Math.log(loBin + 0.5) + (Math.log(hiBin + 0.5) - Math.log(loBin + 0.5)) * t0);
      const hi = Math.exp(Math.log(loBin + 0.5) + (Math.log(hiBin + 0.5) - Math.log(loBin + 0.5)) * t1);
      const b0 = Math.max(loBin, Math.floor(lo));
      const b1 = Math.max(b0, Math.min(hiBin, Math.ceil(hi)));
      let peak = 0;
      for (let b = b0; b <= b1; b++) if (freqData[b] > peak) peak = freqData[b];
      // 开方压缩动态范围 + 轻微高频倾斜：末段不用抬头就看得见
      const tilt = 1 + 0.35 * (i / Math.max(1, n - 1));
      out[i] = Math.min(1, Math.pow(peak / 255, 0.7) * tilt);
    }
    return out;
  }

  _lerp(a, b, t) {
    return a + (b - a) * t;
  }

  _render() {
    if (!this.running) return;

    // 每帧检查画布尺寸：容器在状态切换动画中会持续变化
    // （展开可视化界面时高度 67px → 236px），不重新适配就会被拉伸变形。
    this._setupCanvas();

    // 布局未就绪（clientWidth 为 0）时跳过本帧：
    // 否则插件拿到 NaN 尺寸，createLinearGradient 等抛异常会杀死整个 rAF 链
    if (!this.width || !this.height) {
      this.rafId = requestAnimationFrame(() => this._render());
      return;
    }

    // ─── 取频谱数据 ───
    let normalizedBars;
    let rms = 0;

    if (this.mode === 'external') {
      const now = performance.now();
      if (this.lastFeedTs > 0 && now - this.lastFeedTs > this.staleMs && !this._staleReported) {
        this._staleReported = true;
        console.warn('[visualizer] 外部频谱断流 >3s，请求降级');
        if (this.onStale) {
          try { this.onStale(); } catch (e) { console.error('[visualizer] onStale 回调异常:', e); }
        }
      }
      normalizedBars = this.extBars.slice();
      rms = this.extRms;
    } else {
      const freqData = this.audioEngine.getFrequencyData();
      normalizedBars = this._bandsFromSpectrum(freqData);
    }

    // 清空画布
    this.ctx.clearRect(0, 0, this.width, this.height);

    // 委托给插件渲染
    // 缩放因子：所有写死的 px（线宽、点半径、间距）都乘它，
    // 让可视化随窗口等比放大，而不是大屏上一堆细线
    const base = Math.min(this.width, this.height);
    const scale = Math.max(0.75, Math.min(2.6, base / 620));
    this._lastScale = scale;

    this.plugin.render(this.ctx, this.width, this.height, {
      bars: normalizedBars,
      rms,
      mode: this.mode,
      scale,
    }, {
      smoothValues: this.smoothValues,
      lerp: (a, b, t) => this._lerp(a, b, t),
      extSmoothRms: this._extSmoothRmsRef,
    });

    // 静默降帧（v1.3.9）：暂停/无信号时频谱是平的，仍以 10fps 渲染
    // （保留衰减尾音），恢复信号即自动回到 60fps。
    const active = rms > 0.01 || normalizedBars.some(v => v > 0.01);
    if (!active) {
      const now = performance.now();
      if (this._lastRenderTs && now - this._lastRenderTs < 100) {
        this.rafId = requestAnimationFrame(() => this._render());
        return;
      }
      this._lastRenderTs = now;
    } else {
      this._lastRenderTs = 0;
    }

    this.rafId = requestAnimationFrame(() => this._render());
  }

  start() {
    if (this.running) return;
    this.running = true;
    this._setupCanvas();
    this._render();
  }

  stop() {
    this.running = false;
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.ctx.clearRect(0, 0, this.width, this.height);
  }

  resize() {
    this._setupCanvas();
  }
}
