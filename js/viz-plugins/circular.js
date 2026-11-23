/**
 * viz-plugins/circular.js — 新拟物环形频谱
 *
 * 语言：一圈"凹槽环" + 沿环分布的凸起圆点，圆点半径随频谱变化；
 * 中心一枚凸起的圆盘（像旋钮），accent 只用在中心小圆环上。
 */

import { PALETTE, rgba, rmsAlpha } from './theme.js';
import { NEU, neuRaised } from './theme.js';

export default {
  name: 'circular',
  params: {
    'circular.radius': { label: '半径占比', min: 0.15, max: 0.48, step: 0.01, def: 0.36 },
    'circular.dot':    { label: '点大小',   min: 0.3,  max: 3,    step: 0.05, def: 1 },
  },
  description: '新拟物环形',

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

    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) * P('circular.radius');
    const dotR = Math.max(3 * scale, R * 0.055 * P('circular.dot'));

    ctx.save();
    ctx.globalAlpha = alpha;

    // 凹槽环：暗影在外、高光在内（等价于"刻进表面"）
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(184, 188, 194, 0.9)'; ctx.lineWidth = 10 * scale; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy + 1.5, R, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)'; ctx.lineWidth = 8 * scale; ctx.stroke();
    ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2);
    ctx.strokeStyle = NEU.base; ctx.lineWidth = 8 * scale; ctx.stroke();

    // 中心凸起圆盘
    neuRaised(ctx, cx - R * 0.42, cy - R * 0.42, R * 0.84, R * 0.84, R * 0.42, NEU.base);
    // 中心 accent 小环（随 rms 变大）
    ctx.beginPath();
    ctx.arc(cx, cy, 26 + 22 * Math.min(1, rms || 0), 0, Math.PI * 2);
    ctx.strokeStyle = rgba(PALETTE.blue, 0.7);
    ctx.lineWidth = 4 * scale;
    ctx.stroke();

    // 沿环的凸起圆点
    for (let i = 0; i < n; i++) {
      const ang = (i / n) * Math.PI * 2 - Math.PI / 2;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      const r = dotR * (0.4 + Math.min(1, v * 1.7) * 1.9);
      const x = cx + Math.cos(ang) * R - r;
      const y = cy + Math.sin(ang) * R - r;
      neuRaised(ctx, x, y, r * 2, r * 2, r, NEU.base);
      // 圆点内部的 accent 淡染，随幅度加深
      ctx.beginPath();
      ctx.arc(cx + Math.cos(ang) * R, cy + Math.sin(ang) * R, r * 0.62, 0, Math.PI * 2);
      ctx.fillStyle = rgba(PALETTE.blue, 0.10 + v * 0.35);
      ctx.fill();
    }

    ctx.restore();
  },
};
