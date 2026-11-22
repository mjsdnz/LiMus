/**
 * viz-plugins/circular.js — 环形频谱（重设计）
 *
 * 设计：从内圈向外辐射的**圆头径向柱**（lineCap: round，比楔形更"现代音频仪"），
 * 颜色按角度在 blurple→mint→coral 之间过渡；内圈一条细环 + 中心柔光圆盘。
 * 半径上限严格落在画布内，保证正圆。
 */

import { PALETTE, hex, rgba, paletteAt, rmsAlpha } from './theme.js';

export default {
  name: 'circular',
  description: '环形频谱',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.22);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const cx = w / 2;
    const cy = h / 2;
    const R = Math.max(10, Math.min(w, h) / 2 - 16);   // 正圆，四周留白
    const innerR = R * 0.42;
    const slot = (Math.PI * 2) / n;
    const barWidth = Math.max(3, Math.min(14, slot * innerR * 0.55));

    ctx.save();
    ctx.globalAlpha = alpha;

    // ── 中心柔光盘 ──
    const disc = ctx.createRadialGradient(cx, cy, 0, cx, cy, innerR * 0.95);
    disc.addColorStop(0, rgba(PALETTE.blue, 0.16));
    disc.addColorStop(1, rgba(PALETTE.blue, 0));
    ctx.fillStyle = disc;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR * 0.95, 0, Math.PI * 2);
    ctx.fill();

    // ── 内圈细环 ──
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(120, 128, 145, 0.22)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // ── 径向圆头柱 ──
    ctx.lineCap = 'round';
    ctx.lineWidth = barWidth;
    for (let i = 0; i < n; i++) {
      const ang = i * slot - Math.PI / 2;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const len = Math.max(barWidth / 2, v * (R - innerR));
      const x1 = cx + Math.cos(ang) * innerR;
      const y1 = cy + Math.sin(ang) * innerR;
      const x2 = cx + Math.cos(ang) * (innerR + len);
      const y2 = cy + Math.sin(ang) * (innerR + len);

      // 颜色按角度（0..1 环）取主题三色
      const c = paletteAt(i / n);
      const g = ctx.createLinearGradient(x1, y1, x2, y2);
      g.addColorStop(0, rgba(c, 0.55));
      g.addColorStop(1, rgba(c, 1));
      ctx.strokeStyle = g;

      // 轻微发光：浅色底上让柱体"浮"起来
      ctx.shadowColor = rgba(c, 0.35);
      ctx.shadowBlur = 8;

      ctx.beginPath();
      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);
      ctx.stroke();
    }
    ctx.shadowBlur = 0;

    // ── 外圈装饰弧（随 rms 明暗变化）──
    ctx.beginPath();
    ctx.arc(cx, cy, R + barWidth, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * (0.25 + 0.6 * (rms || 0)));
    ctx.strokeStyle = rgba(PALETTE.purple, 0.35);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  },
};
