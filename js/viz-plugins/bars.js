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
  description: '新拟物柱状',

  render(ctx, w, h, data, opts) {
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

    const padX = 16 * scale, padTop = 28 * scale, padBottom = 32 * scale;
    const usableW = w - padX * 2;
    const usableH = h - padTop - padBottom;
    const baseline = h - padBottom;

    const slot = usableW / n;
    const barW = Math.max(10 * scale, Math.min(26 * scale, slot * 0.66));
    const step = usableW / n;
    const r = barW / 2;

    ctx.save();
    ctx.globalAlpha = alpha;

    for (let i = 0; i < n; i++) {
      const x = padX + i * step + (step - barW) / 2;
      const v = Math.max(0, Math.min(1, fused[i]));

      // 凹槽（整条轨道）
      neuGroove(ctx, x, padTop, barW, usableH, r);

      // 凸起胶囊（电平高度，从底部向上）
      const barH = Math.max(barW, v * usableH);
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
      if (!extPeaks) peaks[i] = v >= cur ? v : Math.max(0, cur - 0.005);
      if (peaks[i] > 0.03) {
        const py = baseline - Math.max(barH, peaks[i] * usableH) - 8;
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
