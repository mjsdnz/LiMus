/**
 * viz-plugins/wave.js — 新拟物波形
 *
 * 语言：一条"压在表面上"的曲线 —— 先用右下暗影 / 左上高光各描一遍（错位 2px），
 * 再用 accent 描主线，形成凸起的浮雕感；低透明填充只做氛围。
 */

import { PALETTE, rgba, rmsAlpha, monotonePath } from './theme.js';

export default {
  name: 'wave',
  params: {
    'wave.amp':   { label: '振幅',   min: 0.05, max: 0.6, step: 0.01, def: 0.30 },
    'wave.line':  { label: '线宽',   min: 0.5,  max: 10,  step: 0.1,  def: 4 },
  },
  description: '新拟物波形',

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

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.2);
    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);

    const padX = 24 * scale, padTop = 40 * scale, padBottom = 48 * scale;
    const usableW = w - padX * 2;
    const usableH = h - padTop - padBottom;
    const mid = padTop + usableH / 2;

    const pts = [];
    for (let i = 0; i < n; i++) {
      const x = padX + (i / (n - 1)) * usableW;
      const v = Math.max(0, Math.min(1, smoothValues[i]));
      pts.push({ x, y: mid - v * usableH * P('wave.amp') * 1.6 });
    }

    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    // 氛围填充（曲线与自身镜像之间，极淡）
    ctx.beginPath();
    monotonePath(ctx, pts);
    for (let i = pts.length - 1; i >= 0; i--) ctx.lineTo(pts[i].x, mid + (mid - pts[i].y));
    ctx.closePath();
    ctx.fillStyle = rgba(PALETTE.blue, 0.08);
    ctx.fill();

    // 浮雕：右下暗影 → 左上高光 → accent 主线
    const draw = (dy, style, lw) => {
      ctx.beginPath();
      monotonePath(ctx, pts.map((p) => ({ x: p.x, y: p.y + dy })));
      ctx.strokeStyle = style;
      ctx.lineWidth = lw;
      ctx.stroke();
    };
    draw(2.5 * scale, 'rgba(176, 181, 189, 1)', (P('wave.line') + 3) * scale);   // 暗影
    draw(-2.5 * scale, 'rgba(255, 255, 255, 1)', (P('wave.line') + 3) * scale);  // 高光
    draw(0, rgba(PALETTE.blue, 1), P('wave.line') * scale);            // 主体

    // 中线（极淡凹槽）
    ctx.beginPath();
    ctx.moveTo(padX, mid + 0.5);
    ctx.lineTo(w - padX, mid + 0.5);
    ctx.strokeStyle = 'rgba(184, 188, 194, 0.45)';
    ctx.lineWidth = 1;
    ctx.stroke();

    ctx.restore();
  },
};
