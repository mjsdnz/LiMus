/**
 * viz-plugins/mirror.js — 镜像对称频谱（重设计）
 *
 * 设计：以水平中线为轴上下对称的胶囊柱，上半 blurple→mint、下半 mint→coral，
 * 中线一条极淡的分隔线。对称带来"仪器感"，也是音乐可视化最常见的形态之一。
 */

import { PALETTE, hex, rgba, rmsAlpha } from './theme.js';

export default {
  name: 'mirror',
  description: '镜像对称',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.22);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 12;
    const usableW = w - padX * 2;
    const mid = h / 2;
    const maxH = h / 2 - 14;

    const gap = Math.max(2, usableW / n * 0.38);
    const barW = Math.max(2, Math.min(16, usableW / n - gap));
    const step = barW + gap;
    const r = barW / 2;

    const upGrad = ctx.createLinearGradient(0, mid, 0, mid - maxH);
    upGrad.addColorStop(0, hex(PALETTE.purple));
    upGrad.addColorStop(1, hex(PALETTE.blue));
    const downGrad = ctx.createLinearGradient(0, mid, 0, mid + maxH);
    downGrad.addColorStop(0, hex(PALETTE.purple));
    downGrad.addColorStop(1, hex(PALETTE.pink));

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowColor = rgba(PALETTE.blue, 0.18);
    ctx.shadowBlur = 6;

    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const len = Math.max(4, v * maxH);
      const x = padX + i * step;

      ctx.fillStyle = upGrad;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, mid - len, barW, len, r) : ctx.rect(x, mid - len, barW, len);
      ctx.fill();

      ctx.fillStyle = downGrad;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, mid + 1, barW, len, r) : ctx.rect(x, mid + 1, barW, len);
      ctx.fill();
    }
    ctx.shadowBlur = 0;

    // 中线
    ctx.beginPath();
    ctx.moveTo(padX, mid + 0.5);
    ctx.lineTo(w - padX, mid + 0.5);
    ctx.strokeStyle = 'rgba(120, 128, 145, 0.18)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  },
};
