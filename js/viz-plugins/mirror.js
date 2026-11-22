/**
 * viz-plugins/mirror.js — 镜像柱状图（水上倒影）
 *
 * 扁平语言：以中线为轴的上下对称柱 + 倒影半透明，无阴影。
 * 修复点（对比旧实现）：
 *   1. 旧版下半段只画 0.7 倍 → 不是真镜像（实测内容中心偏上 13px）。
 *      现在上下等长，下半段透明度 0.42 做"倒影"。
 *   2. 四角圆角、左右留白 6px，避免贴边。
 *   3. 柱高上限按 h/2 的可用空间计算，不越界。
 */

import { themeGradient, pathBar, rgba, paletteAt, rmsAlpha } from './theme.js';

export default {
  name: 'mirror',
  description: '镜像柱状图',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const smoothValues = opts.smoothValues;
    const lerp = opts.lerp;

    for (let i = 0; i < n; i++) {
      smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.25);
    }

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 6, padY = 8;
    const usableW = w - padX * 2;
    const maxBarH = h / 2 - padY;
    const gap = usableW / n >= 12 ? 3 : 2;
    const barW = Math.max(1, (usableW - gap * (n - 1)) / n);
    const radius = Math.min(3, barW / 2);
    const midY = h / 2;

    const gradUp = themeGradient(ctx, midY - maxBarH, midY);
    const gradDown = themeGradient(ctx, midY + maxBarH, midY);

    ctx.save();
    ctx.shadowBlur = 0;

    // 上半（主）：主题渐变
    ctx.globalAlpha = alpha;
    ctx.fillStyle = gradUp;
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const barH = Math.max(3, v * maxBarH);
      const x = padX + i * (barW + gap);
      pathBar(ctx, x, midY - barH, barW, barH, radius);
      ctx.fill();
    }

    // 下半（倒影）：等长、半透明，颜色按位置取主题色
    ctx.globalAlpha = alpha * 0.42;
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const barH = Math.max(3, v * maxBarH);
      const x = padX + i * (barW + gap);
      ctx.fillStyle = rgba(paletteAt(i / n), 0.9);
      pathBar(ctx, x, midY, barW, barH, radius);
      ctx.fill();
    }

    // 中线：主题紫弱化
    ctx.globalAlpha = 1;
    ctx.strokeStyle = rgba(paletteAt(0.4), 0.18);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, midY);
    ctx.lineTo(w - padX, midY);
    ctx.stroke();

    ctx.restore();
  },
};
