/**
 * viz-plugins/bars.js — 新拟物柱状频谱
 *
 * 语言：每根柱子是"凹槽"（同色内凹），里面有随音乐升降的"胶囊"
 * （凸起、accent 淡染），顶部一枚小的凸起点（峰值帽）。
 * 凹槽 + 凸起的对比就是新拟物本身，因此不再使用彩色渐变柱。
 */

import { NEU, neuGroove, neuRaised, rmsAlpha, smoothField } from './theme.js';

const peaks = [];

export default {
  name: 'bars',
  params: {
    'bars.width':  { label: '柱宽占比', min: 0.2, max: 0.95, step: 0.01, def: 0.66 },
    'bars.pad':    { label: '上下留白', min: 0,   max: 0.15, step: 0.005, def: 0.04 },
    'bars.gravity':{ label: '峰值下落', min: 0,   max: 0.05, step: 0.001, def: 0.005 },
  },
  description: '新拟物柱状',

  /** 读参数（调试台第四列可手调） */
  _p(params, key) {
    const d = this.params[key]?.def;
    const v = params && params[key];
    return typeof v === 'number' && isFinite(v) ? v : d;
  },

  render(ctx, w, h, data, opts) {
    const P = (k) => this._p(data.params, k);
    const { bars, rms, mode, scale = 1, peaks: extPeaks } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.25);
    // 相邻柱融合：每根柱的高度取自身与邻柱的高斯加权和（镜像填充边界），
    // 相邻峰联动起伏，而不是各自独立跳动
    const fused = new Array(n);
    for (let i = 0; i < n; i++) fused[i] = smoothField(((i + 0.5) / n) * w, w, smoothValues, { sigmaCells: 0.9 });
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = Math.min(w * 0.2, 16 * scale);
    // 留白必须给柱子留出画布：无论参数多离谱，usableH 至少要有 30% 高度
    const padRatio = Math.min(0.3, Math.max(0, P('bars.pad')));
    const padTop = Math.min(h * 0.3, h * padRatio + 8 * scale);
    const padBottom = Math.min(h * 0.3, h * padRatio + 12 * scale);
    const usableW = Math.max(10, w - padX * 2);
    const usableH = Math.max(h * 0.3, h - padTop - padBottom);
    const baseline = h - padBottom;

    const slot = Math.max(1, usableW / n);
    // 柱宽：至少 2px、最多不超过槽宽（否则会互相覆盖成一整块）
    const barW = Math.max(2, Math.min(slot * 0.98, slot * P('bars.width')));
    const step = slot;
    const r = barW / 2;

    ctx.save();
    ctx.globalAlpha = alpha;

    for (let i = 0; i < n; i++) {
      const x = padX + i * step + (step - barW) / 2;
      const v = Math.max(0, Math.min(1, fused[i]));

      // 凹槽（整条轨道）
      neuGroove(ctx, x, padTop, barW, usableH, r);

      // 凸起胶囊（电平高度，从底部向上）
      const barH = Math.min(usableH, Math.max(barW, v * usableH));
      const y = baseline - barH;
      neuRaised(ctx, x, y, barW, barH, r, NEU.base);

      // 电平顶端染色（accent 淡染，指示"到这里了"）
      ctx.save();
      capsuleClip(ctx, x, y, barW, barH, r);
      ctx.fillStyle = 'rgba(109, 93, 252, 0.32)';
      ctx.fillRect(x, y, barW, barH);
      ctx.restore();

      // 峰值帽：小凸起点，缓慢下落
      // 有外部峰值（visualizer 的 peak 包络）就用它，否则插件自己维护
      const cur = extPeaks ? (extPeaks[i] || 0) : (peaks[i] || 0);
      if (!extPeaks) peaks[i] = v >= cur ? v : Math.max(0, cur - P('bars.gravity'));
      if (peaks[i] > 0.03) {
        const py = Math.max(padTop, baseline - Math.max(barH, peaks[i] * usableH) - 8);
        neuRaised(ctx, x + barW * 0.25, py, barW * 0.5, 4, 2, '#CFC8FF');
      }
    }

    ctx.restore();
  },
};

function capsuleClip(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, rr); ctx.clip(); return; }
  ctx.rect(x, y, w, h);
  ctx.clip();
}
