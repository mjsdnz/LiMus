/**
 * viz-plugins/milkdrop.js — Butterchurn（Milkdrop 的 WebGL 实现）
 *
 * 为什么用它：这是网上最成熟、效果最华丽的开源音乐可视化方案
 * （Butterchurn，MIT 许可，https://github.com/jberg/butterchurn），
 * 沿用 Winamp Milkdrop 的预设格式，内置上千个社区预设。
 *
 * 集成方式：
 *   Butterchurn 需要自己的 WebGL canvas 与 AudioNode，不能直接画在我们的 2D 上。
 *   所以这里持有一个离屏 canvas，每帧调用它的 render()，再用 drawImage 拷到主画布。
 *   音频节点用 visualizer 暴露的 AnalyserNode（只读旁路，不影响播放）。
 *
 * 如果 WebGL 不可用（软件渲染环境），第一次渲染就会失败并回退到提示文案。
 */

const PRESET_FALLBACK = ['Flexi, martin + geiss - dedicated to the sherwin maxawow', 'Geiss - Reaction Diffusion 2'];

let engine = null;      // Butterchurn 实例
let canvas = null;      // 离屏 WebGL canvas
let presets = [];       // [{ name, obj }]
let currentPreset = 0;
let lastW = 0, lastH = 0;
let failed = null;

/** UMD 打包后的模块挂在 .default 上（webpack namespace），两种形态都兼容 */
function unwrap(mod) {
  if (!mod) return null;
  return mod.default && (mod.default.createVisualizer || mod.default.getPresets) ? mod.default : mod;
}

function ensurePresets() {
  if (presets.length) return presets;
  const pack = unwrap(window.butterchurnPresets);
  if (!pack || typeof pack.getPresets !== 'function') return presets;
  const raw = pack.getPresets() || {};
  presets = Object.entries(raw).map(([name, obj]) => ({ name, obj }));
  return presets;
}

function createEngine(w, h, analyser, audioCtx) {
  const BC = unwrap(window.butterchurn);
  if (!BC || typeof BC.createVisualizer !== 'function') { failed = 'Butterchurn 未加载'; return null; }
  if (!audioCtx) { failed = '缺少 AudioContext'; return null; }
  try {
    canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    engine = BC.createVisualizer(audioCtx, canvas, {
      width: w,
      height: h,
      pixelRatio: window.devicePixelRatio || 1,
      textureRatio: 1,
    });
    if (analyser) engine.connectAudio(analyser);
    const list = ensurePresets();
    if (list.length) {
      engine.loadPreset(list[0].obj, 0.0);
    } else if (PRESET_FALLBACK.length) {
      // 没有预设包也能跑默认效果
      engine.loadPreset(null, 0);
    }
    currentPreset = 0;
    lastW = w; lastH = h;
    failed = null;
    return engine;
  } catch (e) {
    failed = String(e && e.message ? e.message : e);
    engine = null;
    return null;
  }
}

export default {
  name: 'milkdrop',
  description: 'Milkdrop（Butterchurn）',

  params: {
    'md.texture': { label: '纹理比例', min: 0.5, max: 1, step: 0.05, def: 1 },
    'md.blend': { label: '预设过渡时长', min: 0, max: 10, step: 0.5, def: 2.5 },
  },

  /** 读参数 */
  _p(params, key) {
    const d = this.params[key]?.def;
    const v = params && params[key];
    return typeof v === 'number' && isFinite(v) ? v : d;
  },

  /**
   * 每帧：确保引擎尺寸正确 → 渲染一帧到离屏 canvas → 拷贝到主画布
   * （Butterchurn 自带 rAF，但我们由 visualizer 统一驱动，所以只调 render 单帧）
   */
  render(ctx, w, h, data) {
    const P = (k) => this._p(data.params, k);
    if (failed) {
      ctx.save();
      ctx.fillStyle = 'rgba(92, 100, 119, 0.85)';
      ctx.font = `${Math.max(12, Math.round(w / 60))}px "Segoe UI", sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('Milkdrop 不可用（WebGL 初始化失败）', w / 2, h / 2 - 10);
      ctx.font = `${Math.max(10, Math.round(w / 85))}px "Segoe UI", sans-serif`;
      ctx.fillText(failed.slice(0, 80), w / 2, h / 2 + 14);
      ctx.restore();
      return;
    }

    const analyser = data.analyserNode || null;
    const audioCtx = data.audioContext || null;
    if (!engine) {
      createEngine(w, h, analyser, audioCtx);
      if (!engine) return;
    }

    // 尺寸变化重建
    if (Math.abs(w - lastW) > 2 || Math.abs(h - lastH) > 2) {
      try { engine.setRendererSize(w, h); } catch { engine = null; return; }
      canvas.width = w;
      canvas.height = h;
      lastW = w; lastH = h;
    }

    try {
      engine.render();
      ctx.drawImage(canvas, 0, 0, w, h);
    } catch (e) {
      failed = String(e && e.message ? e.message : e);
      engine = null;
    }

    // 双击/切歌不换预设；换预设由参数面板控制（暂未暴露 UI）
    void P;
  },

  /** 外部可调用：下一个预设 */
  nextPreset(blend = 2.5) {
    const list = ensurePresets();
    if (!engine || list.length < 2) return;
    currentPreset = (currentPreset + 1) % list.length;
    engine.loadPreset(list[currentPreset].obj, blend);
  },

  /** 供调试台显示当前预设名 */
  getPresetName() {
    const list = ensurePresets();
    return list[currentPreset]?.name || '—';
  },
};
