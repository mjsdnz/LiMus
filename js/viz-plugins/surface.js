/**
 * viz-plugins/surface.js — 粘性液带（新拟物 · 面状可视化）
 *
 * 设计：不做"柱子"，而是把频谱揉成一条会涌动、会变粗变细的**软陶带**。
 *   · 上沿高度 = 24 个频段经高斯核糊成连续场（相邻峰自然融合 → 黏稠团块）
 *   · 带子厚度随能量变化（响的地方更"胖"），而不是每根独立
 *   · 后方再垫一条错相位、更淡的同形带 → 两层错动，像两种黏度叠在一起
 *   · 质感：同色填充 + 下方大投影 + 上沿白色高光 + 下沿暗面 + accent 淡染
 *   · 慢插值（0.05）与缓慢相位漂移 → 是"涌动"不是"跳动"
 */

import { NEU, rgba, rmsAlpha, smoothPath } from './theme.js';

const S = { levels: [], phase: 0, init: false };

/** 连续高度场：高斯核 + 两个低频起伏 */
function fieldAt(x, w, levels, phase) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.8;            // 核越宽越"粘"
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) / n) * w;
    const d = (x - c) / sigma;
    const g = Math.exp(-0.5 * d * d);
    sum += levels[i] * g;
    wsum += g;
  }
  const v = wsum ? sum / wsum : 0;
  const drift = 0.05 * Math.sin(x * 0.0045 + phase) + 0.03 * Math.sin(x * 0.011 - phase * 1.6) + 0.012 * Math.sin(x * 0.028 + phase * 2.2);
  return Math.max(0, v + drift);
}

/** 构一条"带"的路径（上沿 → 下沿回返，闭合） */
function bandPath(ctx, w, h, levels, phase, { baseY, amp, thick }) {
  const step = Math.max(4, w / 160);
  const top = [];
  const bot = [];
  for (let x = 0; x <= w; x += step) {
    const v = fieldAt(x, w, levels, phase);
    const t = baseY - v * amp;
    const k = thick * (0.5 + v * 2.4);      // 响的地方更胖
    top.push({ x, y: t });
    bot.push({ x, y: t + k });
  }
  ctx.beginPath();
  smoothPath(ctx, top);
  for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i].x, bot[i].y);
  ctx.closePath();
  return { top, bot };
}

export default {
  name: 'surface',
  description: '粘性液带',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    // 慢插值 = 黏度
    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.22);
    if (!S.init || S.levels.length !== n) { S.levels = smoothValues.slice(); S.init = true; }
    for (let i = 0; i < n; i++) S.levels[i] = lerp(S.levels[i], smoothValues[i], 0.30);
    S.phase += 0.014;

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);
    const mid = h * 0.50;

    ctx.save();
    ctx.globalAlpha = alpha;

    // ── 最深一层：错相位、更淡，营造"底下还有一层液体" ──
    bandPath(ctx, w, h, S.levels, S.phase * 2.3 + 3.4, { baseY: mid + 120, amp: h * 0.20, thick: h * 0.10 });
    ctx.fillStyle = rgba(NEU.accent, 0.07);
    ctx.fill();

    // ── 后层 ──
    bandPath(ctx, w, h, S.levels, S.phase * 1.7 + 2.1, { baseY: mid + 66, amp: h * 0.20, thick: h * 0.085 });
    ctx.fillStyle = rgba(NEU.accent, 0.11);
    ctx.fill();

    // ── 主带 ──
    const { top, bot } = bandPath(ctx, w, h, S.levels, S.phase, { baseY: mid, amp: h * 0.34, thick: h * 0.075 });

    // 主体：新拟物双阴影 —— 左上白光 + 右下暗影，再叠本体（凸起感）
    ctx.fillStyle = NEU.base;
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.98)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetX = -12;
    ctx.shadowOffsetY = -12;
    ctx.fill();
    ctx.shadowColor = 'rgba(140, 146, 158, 0.85)';
    ctx.shadowBlur = 30;
    ctx.shadowOffsetX = 14;
    ctx.shadowOffsetY = 18;
    ctx.fill();
    ctx.restore();
    ctx.fill();

    // 带内渐变：上亮下暗 + accent 淡染
    ctx.save();
    ctx.clip();
    const g = ctx.createLinearGradient(0, mid - h * 0.18, 0, mid + h * 0.2);
    g.addColorStop(0, 'rgba(255, 255, 255, 0.55)');
    g.addColorStop(0.42, rgba(NEU.accent, 0.26));
    g.addColorStop(1, 'rgba(176, 181, 189, 0.35)');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 上沿白色高光（跟随起伏的一条亮边）
    ctx.beginPath();
    smoothPath(ctx, top);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2.5;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    // 下沿暗面（厚度感）
    ctx.beginPath();
    smoothPath(ctx, bot);
    ctx.strokeStyle = 'rgba(150, 156, 166, 0.35)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  },
};
