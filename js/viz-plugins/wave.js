/**
 * viz-plugins/wave.js — 平滑波形（Siri 风格）
 *
 * 扁平语言：一条平滑渐变曲线 + 下方渐隐填充，无阴影。
 * 修复点（对比旧实现）：
 *   1. 旧算法用 quadraticCurveTo(prev, mid) → 曲线不经过峰值点、振幅被吃掉；
 *      改用 Catmull-Rom → 贝塞尔，严格经过每个采样点。
 *   2. 左右留白 8px、底部留白 5px，避免描边被画布裁切（旧版贴边）。
 *   3. 渐变改为沿 X 轴的主题三色，亮度更高（旧版整体偏暗）。
 */

import { paletteAt, rgba, rmsAlpha, smoothPath } from './theme.js';

export default {
  name: 'wave',
  description: '平滑波形',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const smoothValues = opts.smoothValues;
    const lerp = opts.lerp;

    for (let i = 0; i < n; i++) {
      smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.2);
    }

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 8, padBottom = 5, padTop = 8;
    const usableW = w - padX * 2;
    const usableH = h - padBottom - padTop;
    const baseline = h - padBottom;

    // 采样点：严格覆盖 [padX, w-padX]
    const pts = [];
    for (let i = 0; i < n; i++) {
      const x = padX + (i / (n - 1)) * usableW;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const y = baseline - v * usableH;
      pts.push({ x, y });
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowBlur = 0;

    // ── 填充：曲线 → 底部，垂直渐隐（顶部主题色 → 底部几乎透明）──
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.lineTo(pts[pts.length - 1].x, baseline);
    ctx.lineTo(pts[0].x, baseline);
    ctx.closePath();
    const fillGrad = ctx.createLinearGradient(0, baseline - usableH, 0, baseline);
    fillGrad.addColorStop(0, rgba(paletteAt(0.62), 0.55));   // 紫粉
    fillGrad.addColorStop(0.55, rgba(paletteAt(0.45), 0.28));
    fillGrad.addColorStop(1, rgba(paletteAt(0.1), 0.04));    // 底部淡出
    ctx.fillStyle = fillGrad;
    ctx.fill();

    // ── 描边：沿 X 轴主题三色，3px 圆头 ──
    const strokeGrad = ctx.createLinearGradient(padX, 0, w - padX, 0);
    strokeGrad.addColorStop(0, rgba(paletteAt(0), 1));       // 蓝
    strokeGrad.addColorStop(0.5, rgba(paletteAt(0.5), 1));   // 粉
    strokeGrad.addColorStop(1, rgba(paletteAt(0), 1));       // 蓝
    ctx.beginPath();
    smoothPath(ctx, pts);
    ctx.strokeStyle = strokeGrad;
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.restore();
  },
};
