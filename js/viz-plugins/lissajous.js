/**
 * viz-plugins/lissajous.js — 矢量示波器（Lissajous 图形）
 *
 * 用**左右声道各自的时域波形**做 XY 图：x = 左声道、y = 右声道。
 *   · 单声道信号 → 一条 45° 直线
 *   · 立体声内容越丰富 → 图形越“胖”、越复杂
 *   · 两声道反相 → 图形沿另一条对角
 * 原理与 FL Studio Wave Candy 的 Vectorscope 相同。
 *
 * 两个关键细节（不做就只是“一团散点”）：
 *   1. **过零触发**：从首个上升过零点开始取一段。否则每帧抓到的波形相位不同，
 *      连起来会左右乱跳、像噪声。
 *   2. **自动增益**：安静段落幅度只有 ±5%，不放大就缩成一个点。
 *
 * 拟物处理：accent 连线 + 白色高光细线，叠加在余晖上（不清屏，每帧淡出）。
 */

import { PALETTE, rgba } from './theme.js';

export default {
  name: 'lissajous',
  params: {
    'lj.radius': { label: '半径占比', min: 0.1, max: 0.5, step: 0.01, def: 0.34 },
    'lj.gain':   { label: '自动增益上限', min: 1, max: 400, step: 1, def: 150 },
    'lj.window': { label: '采样窗口', min: 64, max: 1024, step: 32, def: 512 },
  },
  description: '矢量示波器',

  /** 读参数（调试台第四列可手调） */
  _p(params, key) {
    const d = this.params[key]?.def;
    const v = params && params[key];
    return typeof v === 'number' && isFinite(v) ? v : d;
  },

  render(ctx, w, h, data) {
    const P = (k) => this._p(data.params, k);
    const { stereo, scale = 1 } = data;
    if (!stereo || !stereo.left || !stereo.right || w <= 0 || h <= 0) return;

    const L = stereo.left, Rt = stereo.right;
    const n = Math.min(L.length, Rt.length);

    // 余晖：每帧覆盖一层半透明底色，而不是清屏
    ctx.save();
    ctx.fillStyle = 'rgba(224, 229, 236, 0.20)';
    ctx.fillRect(0, 0, w, h);

    // ── 过零触发：取一段从“上升过零”开始的波形 ──
    const WIN = Math.min(n, P('lj.window'));
    let start = 0;
    for (let i = 1; i < n - WIN; i++) {
      if (L[i - 1] < 0 && L[i] >= 0) { start = i; break; }
    }
    const end = Math.min(n, start + WIN);

    // ── 自动增益 ──
    let peak = 0.01;
    for (let i = start; i < end; i += 2) {
      peak = Math.max(peak, Math.abs(L[i]), Math.abs(Rt[i]));
    }
    // 上限放到 150：安静段落（峰值 0.004 量级）也能撑满画布
    const targetGain = Math.min(P('lj.gain'), Math.max(1, 0.8 / peak));
    this._gain = this._gain == null ? targetGain : this._gain + (targetGain - this._gain) * 0.10;

    const cx = w / 2, cy = h / 2;
    const R = Math.min(w, h) * P('lj.radius') * this._gain;

    // ── 连续轨迹（accent 主线）──
    ctx.lineWidth = 1.8 * scale;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.strokeStyle = rgba(PALETTE.blue, 0.55);
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const x = Math.max(-1, Math.min(1, L[i]));
      const y = Math.max(-1, Math.min(1, Rt[i]));
      const px = cx + x * R;
      const py = cy - y * R;
      if (i === start) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 白色高光细线：错开 0.7px，制造“受光轨迹”的立体感
    ctx.lineWidth = 0.9 * scale;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.beginPath();
    for (let i = start; i < end; i++) {
      const x = Math.max(-1, Math.min(1, L[i]));
      const y = Math.max(-1, Math.min(1, Rt[i]));
      const px = cx + x * R - 0.7;
      const py = cy - y * R - 0.7;
      if (i === start) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    }
    ctx.stroke();

    // 十字轴（极淡）
    ctx.strokeStyle = 'rgba(176, 182, 192, 0.22)';
    ctx.lineWidth = 1 * scale;
    ctx.beginPath();
    ctx.moveTo(cx, cy - R * 1.15); ctx.lineTo(cx, cy + R * 1.15);
    ctx.moveTo(cx - R * 1.15, cy); ctx.lineTo(cx + R * 1.15, cy);
    ctx.stroke();

    ctx.restore();
  },
};
