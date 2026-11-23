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
import oscilloscopePlugin from './viz-plugins/oscilloscope.js';
import lissajousPlugin from './viz-plugins/lissajous.js';
import milkdropPlugin from './viz-plugins/milkdrop.js';

// 内置插件注册表（热重载时动态 import 覆盖）
const BUILTIN_PLUGINS = {
  surface: surfacePlugin,
  bars: barsPlugin,
  wave: wavePlugin,
  circular: circularPlugin,
  mirror: mirrorPlugin,
  oscilloscope: oscilloscopePlugin,
  lissajous: lissajousPlugin,
  milkdrop: milkdropPlugin,
};

/**
 * 可调参数（调试台第四列直接手输）
 *
 * 分三组：
 *   map.*  —— 分析算法参数（映射阶段）
 *   env.*  —— 动态包络参数（响应阶段）
 *   ＊插件自己的参数在插件文件里声明（params 字段），合并进 data.params
 *
 * 默认值刻意保守：不做开方压缩、倾斜很小，让各算法输出落在 0.2~0.7 有区分度的区间，
 * 不会“一响就全部冲顶”。
 */
export const DEFAULT_PARAMS = {
  // —— 映射 ——
  'map.fMin': 40,        // 分析下限频率 Hz
  'map.fMax': 10000,     // 分析上限频率 Hz（log 模式用）
  'map.noise': 8,        // 噪声阈值（0-255，低于此视为无信号，adaptive 用来找带宽上限）
  'map.hiUp': 0.25,      // 带宽上限扩张速度（越大越快跟上高频）
  'map.hiDown': 0.02,    // 带宽上限收缩速度
  'map.power': 1.0,      // 幅度压缩指数（1=线性，<1 提升弱段，>1 压低弱段）
  'map.tilt': 0.20,      // 高频倾斜（0=不补偿）
  'map.pinkGain': 0.30,  // pink 加权强度（每倍频程补偿系数）
  // —— 包络 ——
  'env.attack': 0.60,    // 上升系数（越大反应越快）
  'env.decay': 0.10,     // 下落系数（越大回落越快）
  'env.gravity': 0.010,  // 峰值帽下落速度（每帧）
};

/** 分析/动态参数的合法区间（setParam 会按它钳制，防止手输超范围把画面搞坏） */
const PARAM_RANGES = {
  'map.fMin': [20, 500],
  'map.fMax': [1000, 20000],
  'map.noise': [0, 60],
  'map.hiUp': [0.01, 1],
  'map.hiDown': [0, 0.3],
  'map.power': [0.4, 2],
  'map.tilt': [0, 1.5],
  'map.pinkGain': [0, 1.2],
  // 包络参数留出“能动”的区间：太小会静止、太大会一帧归零
  'env.attack': [0.08, 1],
  'env.decay': [0.02, 0.95],
  'env.gravity': [0, 0.05],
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
    // 可调参数 = 分析/动态默认值 + 每个插件自己声明的默认值
    this.params = { ...DEFAULT_PARAMS };
    for (const plug of Object.values(BUILTIN_PLUGINS)) {
      if (plug && plug.params) {
        for (const [k, def] of Object.entries(plug.params)) {
          if (typeof def?.def === 'number') this.params[k] = def.def;
        }
      }
    }
    try {
      const saved = JSON.parse(localStorage.getItem('limus-viz-params') || '{}');
      for (const k of Object.keys(this.params)) {
        if (typeof saved[k] === 'number' && isFinite(saved[k])) this.params[k] = saved[k];
      }
    } catch { /* 忽略损坏的存储 */ }

    // 分析算法（可在调试面板切换）
    this.mapping = options.mapping || 'adaptive';   // linear | log | adaptive | pink
    this.envelope = options.envelope || 'asym';     // lerp | asym | peak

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
   * 把 FFT 频谱映射成 barCount 个频段 —— 四种映射算法可切换（调试面板）
   *
   *   linear   —— 旧做法：按 bin 数平均切分。用于对比“末段躺平”的效果。
   *   log      —— 固定对数 40Hz~10kHz。中点附近的曲子表现正常，高频被砍的音源末段平。
   *   adaptive —— 对数 + 自适应带宽：动态检测有效上限，所有段落在有信号的区间（当前默认）。
   *   pink     —— adaptive + pink-noise 加权（−3dB/倍频程）：抵消高频天然衰减，
   *               让各段视觉强度更接近“听感均衡”（FL Studio 的 Natural weighting 同思路）。
   *
   * 段内取峰值而非平均：宽频段不会因为个别静音 bin 被拉平。
   */
  _bandsFromSpectrum(freqData) {
    const n = this.barCount;
    const out = new Array(n).fill(0);
    if (!freqData || !freqData.length) return out;

    const maxBin = freqData.length - 1;
    const mode = this.mapping || 'adaptive';

    // ── linear：按 bin 数平均切分（历史做法，用于对比）──
    if (mode === 'linear') {
      const step = Math.max(1, Math.floor(freqData.length / n));
      for (let i = 0; i < n; i++) {
        let sum = 0, cnt = 0;
        for (let j = 0; j < step; j++) {
          const idx = i * step + j;
          if (idx < freqData.length) { sum += freqData[idx]; cnt++; }
        }
        out[i] = cnt ? sum / cnt / 255 : 0;
      }
      return out;
    }

    // ── log / adaptive / pink ──
    const sampleRate = (this.audioEngine && this.audioEngine.audioContext
      ? this.audioEngine.audioContext.sampleRate : 48000) || 48000;
    const binHz = sampleRate / 2 / freqData.length;

    let loBin = 1;
    let hiBin = maxBin;
    if (mode === 'log') {
      const fMin = this.params['map.fMin'], fMax = this.params['map.fMax'];
      loBin = Math.max(1, Math.floor(fMin / binHz));
      hiBin = Math.min(maxBin, Math.ceil(fMax / binHz));
    } else {
      // adaptive：从高到低找最后一个有能量的 bin
      const NOISE = this.params['map.noise'];
      let top = 8;
      for (let b = maxBin; b > 8; b--) {
        if (freqData[b] > NOISE) { top = b; break; }
      }
      if (this._hiBin == null) this._hiBin = top;
      // 上升快、下降慢：换到高频丰富的曲子立刻扩张，避免低频段忽上忽下
      this._hiBin += (top - this._hiBin) * (top > this._hiBin
        ? this.params['map.hiUp'] : this.params['map.hiDown']);
      hiBin = Math.max(10, Math.min(maxBin, Math.round(this._hiBin)));
    }

    for (let i = 0; i < n; i++) {
      const t0 = i / n, t1 = (i + 1) / n;
      const lo = Math.exp(Math.log(loBin + 0.5) + (Math.log(hiBin + 0.5) - Math.log(loBin + 0.5)) * t0);
      const hi = Math.exp(Math.log(loBin + 0.5) + (Math.log(hiBin + 0.5) - Math.log(loBin + 0.5)) * t1);
      const b0 = Math.max(loBin, Math.floor(lo));
      const b1 = Math.max(b0, Math.min(hiBin, Math.ceil(hi)));
      let peak = 0;
      for (let b = b0; b <= b1; b++) if (freqData[b] > peak) peak = freqData[b];

      let v = Math.pow(peak / 255, this.params['map.power']);

      if (mode === 'pink') {
        // pink 加权：−3dB/倍频程 → 增益 ∝ 频率（相对 40Hz 基准），归一化到 [1, 2.2]
        const binHzMid = ((b0 + b1) / 2) * binHz;
        const oct = Math.log2(Math.max(40, binHzMid) / 40);
        const gain = Math.min(2.6, 1 + oct * this.params['map.pinkGain']);
        v = Math.min(1, v * gain);
      } else {
        // 轻微高频倾斜（原来那套）
        const tilt = 1 + this.params['map.tilt'] * (i / Math.max(1, n - 1));
        v = Math.min(1, v * tilt);
      }
      out[i] = v;
    }
    return out;
  }

  /** 面板改参数：立即生效并持久化 */
  setParam(key, value) {
    let num = Number(value);
    if (!isFinite(num)) return;
    // 钳制到合法区间：插件参数从插件声明里取，分析/动态参数从 PARAM_RANGES 取
    const range = PARAM_RANGES[key] || this._pluginRange(key);
    if (range) num = Math.min(range[1], Math.max(range[0], num));
    this.params[key] = num;
    try { localStorage.setItem('limus-viz-params', JSON.stringify(this.params)); } catch { /* 忽略 */ }
    // 改映射参数时重置自适应状态，避免旧带宽继续生效
    if (key.startsWith('map.')) this._hiBin = null;
  }

  /** 查插件声明的参数范围 [min, max] */
  _pluginRange(key) {
    for (const plug of Object.values(BUILTIN_PLUGINS)) {
      const def = plug?.params?.[key];
      if (def) return [def.min ?? 0, def.max ?? 1];
    }
    return null;
  }

  /** 当前参数（含插件默认值合并后的完整视图） */
  getParams() { return { ...this.params }; }

  /** 切换频段映射算法 */
  setMapping(name) {
    this.mapping = name;
    this._hiBin = null;          // 重置自适应带宽状态
  }

  /** 切换动态包络算法 */
  setEnvelope(name) {
    this.envelope = name;
    this._peaks = null;
  }

  /** 从时域算 RMS（比频域求和更接近“响度”） */
  _rmsFromTime() {
    if (!this.audioEngine || !this.audioEngine.getTimeDomainData) return this._lastRms || 0;
    const td = this.audioEngine.getTimeDomainData();
    if (!td || !td.length) return this._lastRms || 0;
    let sum = 0;
    for (let i = 0; i < td.length; i++) { const v = td[i]; sum += v * v; }
    const rms = Math.sqrt(sum / td.length);
    const v = Math.min(1, rms * 2.4);
    this._lastRms = this._lastRms == null ? v : this._lastRms + (v - this._lastRms) * 0.25;
    return this._lastRms;
  }

  /**
   * 动态包络（三种算法的差别全在这里）
   *   lerp —— 单向平滑：上升和下落用同一个系数（旧行为，反应最糊）
   *   asym —— 非对称：上升快(0.6)、下落慢(0.10)，有“打击感”
   *   peak —— asym + 峰值保持：每段峰值按 gravity 恒速下落（Winamp 经典做法）
   */
  _applyEnvelope(bars) {
    const n = bars.length;
    const out = new Array(n);
    if (!this._envState || this._envState.length !== n) this._envState = new Array(n).fill(0);
    if (!this._peaks || this._peaks.length !== n) this._peaks = new Array(n).fill(0);
    const st = this._envState;

    for (let i = 0; i < n; i++) {
      const v = bars[i] || 0;
      const up = this.params['env.attack'];
      const down = this.params['env.decay'];
      if (this.envelope === 'lerp') {
        st[i] += (v - st[i]) * ((up + down) / 2);
        out[i] = st[i];
      } else {
        st[i] += (v - st[i]) * (v > st[i] ? up : down);
        if (this.envelope === 'peak') {
          // 峰值帽：跟涨、按 gravity 下落
          const p = this._peaks[i];
          this._peaks[i] = v >= p ? v : Math.max(0, p - this.params['env.gravity']);
          out[i] = st[i];
        } else {
          out[i] = st[i];
        }
      }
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
      normalizedBars = this._applyEnvelope(normalizedBars);
      rms = this._rmsFromTime();
    }

    // 清空画布
    this.ctx.clearRect(0, 0, this.width, this.height);

    // 委托给插件渲染
    // 缩放因子：所有写死的 px（线宽、点半径、间距）都乘它，
    // 让可视化随窗口等比放大，而不是大屏上一堆细线
    const base = Math.min(this.width, this.height);
    const scale = Math.max(0.75, Math.min(2.6, base / 620));
    this._lastScale = scale;

    // 时域 / 立体声（仅部分插件使用；取不到就是 null）
    let timeData = null, stereo = null;
    if (this.mode === 'local' && this.audioEngine) {
      try { timeData = this.audioEngine.getTimeDomainData ? this.audioEngine.getTimeDomainData() : null; } catch { timeData = null; }
      try { stereo = this.audioEngine.getStereoData ? this.audioEngine.getStereoData() : null; } catch { stereo = null; }
    }

    this.plugin.render(this.ctx, this.width, this.height, {
      bars: normalizedBars,
      rms,
      mode: this.mode,
      scale,
      time: timeData,
      stereo,
      peaks: this._peaks,
      params: this.params,
      analyserNode: this.audioEngine && this.audioEngine.getAnalyserNode
        ? this.audioEngine.getAnalyserNode() : null,
      audioContext: (this.audioEngine && this.audioEngine.audioContext) || null,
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
