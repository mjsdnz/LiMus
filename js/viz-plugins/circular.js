/**
 * viz-plugins/circular.js — 环形辐射频谱（楔形柱）
 *
 * 扁平语言：以画布中心为圆心的楔形（wedge）频谱柱，颜色按角度取主题三色环。
 * 修复点（对比旧实现）：
 *   1. 旧版细线径向柱在宽画布上覆盖率极低（实测 1.9%~3.1%）、且半径上限
 *      min(w,h)*0.53 会超出 h/2 被裁（bbox 宽高比 0.75）。
 *   2. 现在统一：R = min(w,h)/2 - 6，正圆、完整落在画布内；内圈 32%，
 *      柱为楔形（角度占槽宽 82%），视觉比重更大、也更"有质感"。
 *   3. 颜色从彩虹 hsl 改为主题三色环（蓝→紫→粉→蓝），与其它插件统一。
 */

import { paletteAt, rgba, rmsAlpha } from './theme.js';

export default {
  name: 'circular',
  description: '环形频谱',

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

    const cx = w / 2;
    const cy = h / 2;
    const R = Math.max(8, Math.min(w, h) / 2 - 6);   // 正圆，留 6px 边距
    const innerR = R * 0.32;
    const maxLen = R - innerR;
    const slot = (Math.PI * 2) / n;
    const gapA = slot * 0.18;                        // 柱间角度间隙
    const half = (slot - gapA) / 2;

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.shadowBlur = 0;

    for (let i = 0; i < n; i++) {
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const len = Math.max(R * 0.045, v * maxLen);   // 空数据保留一小段，避免"断环"
      const mid = i * slot - Math.PI / 2;
      const a0 = mid - half;
      const a1 = mid + half;
      const r0 = innerR;
      const r1 = innerR + len;

      ctx.beginPath();
      ctx.arc(cx, cy, r0, a0, a1, false);
      ctx.lineTo(cx + Math.cos(a1) * r1, cy + Math.sin(a1) * r1);
      ctx.arc(cx, cy, r1, a1, a0, true);
      ctx.closePath();

      // 由内向外稍暗 → 外缘更亮，形成轻微立体感（扁平体系里唯一的高光）
      const g = ctx.createRadialGradient
        ? (() => { const gg = ctx.createRadialGradient(cx, cy, r0, cx, cy, r1); return gg; })()
        : null;
      if (g) {
        g.addColorStop(0, rgba(paletteAt(i / n), 0.55));
        g.addColorStop(1, rgba(paletteAt(i / n), 1));
        ctx.fillStyle = g;
      } else {
        ctx.fillStyle = rgba(paletteAt(i / n), 0.85);
      }
      ctx.fill();
    }

    // 内圈细环（视觉锚点）
    ctx.strokeStyle = rgba(paletteAt(0.4), 0.18);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR - 3, 0, Math.PI * 2);
    ctx.stroke();

    ctx.restore();
  },
};
