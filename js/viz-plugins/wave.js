/**
 * viz-plugins/wave.js — 流动波形（重设计）
 *
 * 设计：沿 X 轴的 blurple→mint→coral 渐变描边 + 下方渐隐填充 +
 * 一条更淡的内侧同形线（制造纵深）+ 轻微外发光。
 * 曲线仍用 Catmull-Rom 平滑（严格经过采样点）。
 */

import { PALETTE, hex, rgba, rmsAlpha, smoothPath } from './theme.js';

export default {
  name: 'wave',
  description: '流动波形',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.18);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 16, padTop = 24, padBottom = 26;
    const usableW = w - padX * 2;
    const usableH = h - padTop - padBottom;
    const mid = padTop + usableH * 0.5;   // 以中线为基准上下摆动

    const pts = [];
    for (let i = 0; i < n; i++) {
      const x = padX + (i / (n - 1)) * usableW;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      pts.push({ x, y: mid - v * usableH * 0.5 });
    }

    const xGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    xGrad.addColorStop(0, hex(PALETTE.blue));
    xGrad.addColorStop(0.5, hex(PALETTE.purple));
    xGrad.addColorStop(1, hex(PALETTE.pink));

    ctx.save();
    ctx.globalAlpha = alpha;

    // ── 填充：曲线与它的镜像之间（对称感，像声波的"呼吸"）──
    ctx.beginPath();
    smoothPath(ctx, pts);
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(pts[i].x, mid + (mid - pts[i].y));
    }
    ctx.closePath();
    // 填充沿 X 轴取色（与描边同向），透明度压很低，避免整片糊成色块
    const fillGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    fillGrad.addColorStop(0, rgba(PALETTE.blue, 0.16));
    fillGrad.addColorStop(0.5, rgba(PALETTE.purple, 0.09));
    fillGrad.addColorStop(1, rgba(PALETTE.pink, 0.14));
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // ── 主线：3px 圆头 + 轻发光 ──
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.strokeStyle = xGrad;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.shadowColor = rgba(PALETTE.blue, 0.35);
    ctx.shadowBlur = 6;
    ctx.stroke();

    // ── 内部同形线（缩小到 62%，透明度更低）：制造纵深 ──
    ctx.shadowBlur = 0;
    ctx.beginPath();
    const inner = pts.map((p) => ({ x: p.x, y: mid + (p.y - mid) * 0.62 }));
    smoothPath(ctx, inner);
    ctx.strokeStyle = rgba(PALETTE.purple, 0.28);
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // ── 中线：极淡 ──
    ctx.beginPath();
    ctx.moveTo(padX, mid);
    ctx.lineTo(w - padX, mid);
    ctx.strokeStyle = 'rgba(120, 128, 145, 0.14)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  },
};
