/**
 * viz-plugins/oscilloscope.js — 示波器（时域波形）
 *
 * 与 wave 插件的区别：wave 画的是**频谱包络**（每个频段一个点），
 * 这个画的是**真实时域波形**（getByteTimeDomainData），所以看到的是声波本身的形状。
 *
 * 拟物处理：一条浮雕曲线 —— 右下暗影 + 左上高光 + accent 主线，上下对称填充。
 */

import { PALETTE, rgba, monotonePath } from './theme.js';

export default {
  name: 'oscilloscope',
  params: {
    'osc.amp':   { label: '振幅',   min: 0.05, max: 0.5, step: 0.01, def: 0.36 },
    'osc.gain':  { label: '自动增益上限', min: 1, max: 400, step: 1, def: 120 },
    'osc.line':  { label: '线宽',   min: 0.5, max: 10, step: 0.1, def: 4 },
  },
  description: '示波器波形',

  /** 读参数（调试台第四列可手调） */
  _p(params, key) {
    const d = this.params[key]?.def;
    const v = params && params[key];
    return typeof v === 'number' && isFinite(v) ? v : d;
  },

  render(ctx, w, h, data, opts) {
    const P = (k) => this._p(data.params, k);
    const { time, mode, scale = 1 } = data;
    if (!time || !time.length || w <= 0 || h <= 0) return;

    const padX = 16 * scale;
    const usableW = w - padX * 2;
    const mid = h / 2;

    // 自动增益：安静段落波形幅度只有 ±5%，不放大就是一条几乎水平的线
    let peak = 0.01;
    for (let i = 0; i < time.length; i += 4) peak = Math.max(peak, Math.abs(time[i]));
    const targetGain = Math.min(P('osc.gain'), Math.max(1, 0.8 / peak));
    this._gain = this._gain == null ? targetGain : this._gain + (targetGain - this._gain) * 0.12;
    const amp = h * P('osc.amp') * this._gain;

    // 时域 512 点 → 画布上取 240 个采样点（再密就只是噪声）
    const N = Math.min(240, time.length);
    const pts = [];
    for (let i = 0; i < N; i++) {
      const idx = Math.floor((i / (N - 1)) * (time.length - 1));
      const v = Math.max(-1, Math.min(1, time[idx]));   // 浮点 -1..1
      pts.push({ x: padX + (i / (N - 1)) * usableW, y: mid - v * amp });
    }

    ctx.save();

    // 对称填充（波形与它的镜像之间），极淡
    ctx.beginPath();
    monotonePath(ctx, pts);
    for (let i = pts.length - 1; i >= 0; i--) {
      ctx.lineTo(pts[i].x, mid + (mid - pts[i].y));
    }
    ctx.closePath();
    ctx.fillStyle = rgba(PALETTE.blue, 0.10);
    ctx.fill();

    // 浮雕：右下暗影 → 左上高光 → accent 主线
    const stroke = (dy, style, lw) => {
      ctx.beginPath();
      monotonePath(ctx, pts.map((p) => ({ x: p.x, y: p.y + dy })));
      ctx.strokeStyle = style;
      ctx.lineWidth = lw;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.stroke();
    };
    stroke(2.5 * scale, 'rgba(176, 181, 189, 1)', (P('osc.line') + 3) * scale);
    stroke(-2.5 * scale, 'rgba(255, 255, 255, 1)', (P('osc.line') + 3) * scale);
    stroke(0, rgba(PALETTE.blue, 1), P('osc.line') * scale);

    // 中线
    ctx.beginPath();
    ctx.moveTo(padX, mid + 0.5);
    ctx.lineTo(w - padX, mid + 0.5);
    ctx.strokeStyle = 'rgba(176, 182, 192, 0.35)';
    ctx.lineWidth = 1 * scale;
    ctx.stroke();

    ctx.restore();
  },
};
