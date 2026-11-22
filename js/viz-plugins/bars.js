/**
 * viz-plugins/bars.js — 经典柱状图频谱（默认插件）
 *
 * 扁平风格：细高柱 + 顶部圆角 + 三段主题渐变，无阴影。
 * 留白：左右 6px、底部 4px、顶部 10px —— 不贴边，观感更"悬浮"。
 */

import { themeGradient, pathBarTop, rmsAlpha } from './theme.js';

export default {
  name: 'bars',
  description: '经典柱状图',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const barCount = bars.length;
    if (!barCount || w <= 0 || h <= 0) return;
    const smoothValues = opts.smoothValues;
    const lerp = opts.lerp;

    for (let i = 0; i < barCount; i++) {
      smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.25);
    }

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    // 布局：左右/底部留白，避免贴边
    const padX = 6, padBottom = 4, padTop = 10;
    const usableW = w - padX * 2;
    const usableH = h - padBottom - padTop;
    const gap = usableW / barCount >= 12 ? 3 : 2;
    const barW = Math.max(1, (usableW - gap * (barCount - 1)) / barCount);
    const radius = Math.min(3, barW / 2);
    const baseline = h - padBottom;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.fillStyle = themeGradient(ctx, padTop, baseline);
    ctx.shadowBlur = 0;

    for (let i = 0; i < barCount; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const barH = Math.max(3, v * usableH);      // 空数据也保留 3px 圆点，避免"虚线感"
      const x = padX + i * (barW + gap);
      const y = baseline - barH;
      pathBarTop(ctx, x, y, barW, barH, radius);
      ctx.fill();
    }

    ctx.restore();
  },
};
