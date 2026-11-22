/**
 * viz-plugins/surface.js — 粘性面（新拟物 · 单层）
 *
 * 设计原则：**不乱**。
 *   · 只有一层：一条连续的软陶面，没有叠层、没有多种颜色
 *   · 一条声音曲线是唯一主体；起伏来自频谱，质感来自一组双阴影
 *   · 光：左上白光 + 右下暗影（同 CSS 的 raise），再加内侧极淡 accent
 *   · 边：上沿 2px 白色高光、下沿 1.5px 冷灰暗线 —— 只这两条
 *   · 动：慢插值保证"粘"，但振幅/厚度随能量变化保证"有反应"
 */

import { NEU, rgba, rmsAlpha, smoothPath } from './theme.js';

const S = { levels: [], init: false };

/** 连续高度场（高斯核融合相邻频段 → 黏连的团块） */
function fieldAt(x, w, levels) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.7;
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    const c = ((i + 0.5) / n) * w;
    const d = (x - c) / sigma;
    const g = Math.exp(-0.5 * d * d);
    sum += levels[i] * g;
    wsum += g;
  }
  return wsum ? sum / wsum : 0;
}

export default {
  name: 'surface',
  description: '粘性面',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    // 平滑：0.18 足够"粘"，又跟得上节奏
    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.18);
    if (!S.init || S.levels.length !== n) { S.levels = smoothValues.slice(); S.init = true; }
    for (let i = 0; i < n; i++) S.levels[i] = lerp(S.levels[i], smoothValues[i], 0.28);

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);
    const mid = h * 0.5;
    const amp = h * 0.30;          // 上沿起伏幅度
    const thick = h * 0.085;       // 基础厚度

    // 采样上沿 / 下沿
    const step = Math.max(4, w / 160);
    const top = [], bot = [];
    for (let x = 0; x <= w; x += step) {
      const v = fieldAt(x, w, S.levels);
      const y = mid - v * amp;
      top.push({ x, y });
      bot.push({ x, y: y + thick * (0.75 + v * 1.6) });
    }

    const path = () => {
      ctx.beginPath();
      smoothPath(ctx, top);
      for (let i = bot.length - 1; i >= 0; i--) ctx.lineTo(bot[i].x, bot[i].y);
      ctx.closePath();
    };

    ctx.save();
    ctx.globalAlpha = alpha;

    // ── 双阴影：左上白光 → 右下暗影 → 本体（一次成型，只有一层）──
    path();
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.98)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetX = -10;
    ctx.shadowOffsetY = -10;
    ctx.fillStyle = NEU.base;
    ctx.fill();
    ctx.shadowColor = 'rgba(142, 148, 160, 0.85)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetX = 12;
    ctx.shadowOffsetY = 16;
    ctx.fill();
    ctx.restore();
    path();
    ctx.fillStyle = NEU.base;
    ctx.fill();

    // ── 面内：单一 accent 的极淡渐变（上浓下透），不引入第二色 ──
    ctx.save();
    path();
    ctx.clip();
    const g = ctx.createLinearGradient(0, mid - amp, 0, mid + thick * 2.5);
    g.addColorStop(0, rgba(NEU.accent, 0.30));
    g.addColorStop(0.5, rgba(NEU.accent, 0.12));
    g.addColorStop(1, rgba(NEU.accent, 0.02));
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // ── 只有两条边：上沿白光（凸起受光）、下沿冷灰（厚度）──
    ctx.beginPath();
    smoothPath(ctx, top);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    ctx.stroke();

    ctx.beginPath();
    smoothPath(ctx, bot);
    ctx.strokeStyle = 'rgba(150, 156, 168, 0.35)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  },
};
