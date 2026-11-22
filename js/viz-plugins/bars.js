/**
 * viz-plugins/bars.js — 胶囊柱频谱（重设计）
 *
 * 设计要点（参考音乐可视化风格调研）：圆角胶囊柱 + 垂直渐变 +
 * 基线倒影（渐隐）+ 缓慢下落的峰值帽（peak cap），浅色底上也清晰。
 * 峰值帽是"活"的关键：柱子在跳，帽在慢慢掉，视觉上不呆板。
 */

import { PALETTE, hex, rmsAlpha } from './theme.js';

const peaks = [];   // 每根柱子的峰值（跨帧保持）

export default {
  name: 'bars',
  description: '胶囊柱频谱',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.22);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 10, padTop = 16, padBottom = 14;
    const usableW = w - padX * 2;
    const usableH = h - padTop - padBottom;
    const baseline = h - padBottom;

    // 柱宽：留 40% 间隙，宽度上限 18，避免大屏上变成粗条
    const gap = Math.max(2, usableW / n * 0.4);
    const barW = Math.max(2, Math.min(18, usableW / n - gap));
    const step = barW + gap;

    const grad = ctx.createLinearGradient(0, padTop, 0, baseline);
    grad.addColorStop(0, hex(PALETTE.blue));      // blurple
    grad.addColorStop(0.6, hex(PALETTE.purple));  // mint
    grad.addColorStop(1, hex(PALETTE.pink));      // coral

    ctx.save();
    ctx.globalAlpha = alpha;

    // ── 基线：一条极淡的凹槽线，给柱群一个"落地"参照 ──
    ctx.fillStyle = 'rgba(120, 128, 145, 0.16)';
    ctx.fillRect(padX, baseline + 1, usableW, 1);

    // ── 柱体 + 峰值帽 ──
    ctx.fillStyle = grad;
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const barH = Math.max(6, v * usableH);
      const x = padX + i * step;
      const y = baseline - barH;
      const r = barW / 2;

      // 胶囊：上下都是半圆
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, y, barW, barH, r)
        : ctx.rect(x, y, barW, barH);
      ctx.fill();

      // 峰值帽：真值升高时更新，否则缓慢下落（0.006 每帧）
      const cur = peaks[i] || 0;
      peaks[i] = v >= cur ? v : Math.max(0, cur - 0.006);
      if (peaks[i] > 0.02) {
        const py = baseline - Math.max(barH, peaks[i] * usableH) - 5;
        ctx.globalAlpha = alpha * 0.85;
        ctx.beginPath();
        ctx.roundRect ? ctx.roundRect(x, py, barW, 3, 1.5)
          : ctx.rect(x, py, barW, 3);
        ctx.fillStyle = hex(PALETTE.blue);
        ctx.fill();
        ctx.globalAlpha = alpha;
        ctx.fillStyle = grad;
      }
    }

    // ── 倒影：基线以下的柱体镜像，越往下越淡 ──
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, baseline + 2, w, Math.max(0, h - baseline - 2));
    ctx.clip();
    ctx.translate(0, baseline * 2);
    ctx.scale(1, -1);
    const reflGrad = ctx.createLinearGradient(0, padTop, 0, baseline);
    reflGrad.addColorStop(0, 'rgba(109, 93, 252, 0)');
    reflGrad.addColorStop(1, 'rgba(109, 93, 252, 0.18)');
    ctx.fillStyle = reflGrad;
    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const barH = Math.max(6, v * usableH);
      const x = padX + i * step;
      const r = barW / 2;
      ctx.beginPath();
      ctx.roundRect ? ctx.roundRect(x, baseline - barH, barW, barH, r)
        : ctx.rect(x, baseline - barH, barW, barH);
      ctx.fill();
    }
    ctx.restore();

    ctx.restore();
  },
};
