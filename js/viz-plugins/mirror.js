/**
 * viz-plugins/mirror.js — 新拟物镜像频谱
 *
 * 语言：以中线为轴的对称凹槽 + 从中心向外伸出的凸起胶囊（accent 淡染），
 * 上下一对，像表面被声音顶起的两条软柱。
 */

import { PALETTE, rgba, rmsAlpha } from './theme.js';
import { NEU, neuGroove, neuRaised } from './theme.js';

export default {
  name: 'mirror',
  params: {
    'mirror.width': { label: '柱宽占比', min: 0.2, max: 0.95, step: 0.01, def: 0.58 },
    'mirror.amp':   { label: '高度占比', min: 0.1, max: 0.48, step: 0.01, def: 0.45 },
  },
  description: '新拟物镜像',

  /** 读参数（调试台第四列可手调） */
  _p(params, key) {
    const d = this.params[key]?.def;
    const v = params && params[key];
    return typeof v === 'number' && isFinite(v) ? v : d;
  },

  render(ctx, w, h, data, opts) {
    const P = (k) => this._p(data.params, k);
    const { bars, rms, mode, scale = 1 } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.25);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 20 * scale;
    const usableW = w - padX * 2;
    const mid = h / 2;
    const maxH = h * P('mirror.amp');

    const step = usableW / n;
    const barW = Math.max(4 * scale, Math.min(40 * scale, step * P('mirror.width')));
    const r = barW / 2;

    ctx.save();
    ctx.globalAlpha = alpha;

    for (let i = 0; i < n; i++) {
      const x = padX + i * step + (step - barW) / 2;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const len = Math.max(barW, v * maxH);

      // 上下两条凹槽（整根轨道）
      neuGroove(ctx, x, mid - maxH, barW, maxH, r);
      neuGroove(ctx, x, mid + 1, barW, maxH, r);

      // 从中心向外伸出的凸起胶囊
      neuRaised(ctx, x, mid - len, barW, len, r, NEU.base);
      neuRaised(ctx, x, mid + 1, barW, len, r, NEU.base);

      // accent 淡染（强度随幅度）
      const a = 0.12 + v * 0.3;
      ctx.fillStyle = rgba(PALETTE.blue, a);
      ctx.fillRect(x + 1.5, mid - len + 1.5, barW - 3, len - 3);
      ctx.fillRect(x + 1.5, mid + 3, barW - 3, len - 3);
    }

    // 中线
    ctx.beginPath();
    ctx.moveTo(padX, mid + 0.5);
    ctx.lineTo(w - padX, mid + 0.5);
    ctx.strokeStyle = 'rgba(184, 188, 194, 0.6)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  },
};
