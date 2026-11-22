/**
 * viz-plugins/surface.js — 上凹 · 下凸（活动边互为反向）
 *
 * 结构（3 个层次，2 组阴影）：
 *   ① 上层「凹」：表面是一条**固定的水平边**，向下的深度随频谱变化 →
 *      所有起伏都发生在下面那条边上，看起来像在平面上挖出一条槽。
 *      深度用频谱**正序**：左边深、右边浅（左高右低）。
 *   ② 中间：一条极淡的分隔线（只是层面，不算主体）。
 *   ③ 下层「凸」：表面同样是一条固定水平边，向上的高度随频谱变化 →
 *      起伏发生在上边那条边上，像从平面顶起一条带子。
 *      高度用频谱**反序**：右边高、左边浅 —— 与上层正好相反。
 *
 * 所以音乐一响，上块"边往下走"的地方，下块"边往上走"，两条活动边始终反着。
 *
 * 阴影（新拟物）：
 *   凹 → 内缘暗（上口）+ 内缘亮（下底），即"刻进去"
 *   凸 → 右下暗影 + 左上白光 + 上沿受光边，即"顶出来"
 * 颜色只用一种 accent 淡染，不叠别的色块。
 */

import { NEU, rgba, rmsAlpha, smoothPath } from './theme.js';

const S = { levels: [], init: false };

/** 高斯核融合频段；reverse=true 时左右镜像（右高左低） */
function fieldAt(x, w, levels, reverse) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.8;
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    const c = ((reverse ? (n - 1 - i) : i) + 0.5) / n * w;
    const d = (x - c) / sigma;
    const g = Math.exp(-0.5 * d * d);
    sum += levels[i] * g;
    wsum += g;
  }
  return wsum ? sum / wsum : 0;
}

export default {
  name: 'surface',
  description: '上凹下凸',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.2);
    if (!S.init || S.levels.length !== n) { S.levels = smoothValues.slice(); S.init = true; }
    for (let i = 0; i < n; i++) S.levels[i] = lerp(S.levels[i], smoothValues[i], 0.26);

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);
    const step = Math.max(4, w / 160);

    // 两条"固定表面线"
    const topPlane = h * 0.30;
    const botPlane = h * 0.70;
    const depthAmp = h * 0.13;     // 凹的深度
    const raiseAmp = h * 0.13;     // 凸的高度

    const carve = [], bulge = [];
    for (let x = 0; x <= w; x += step) {
      // 上层：正序 → 左边深
      carve.push({ x, y: topPlane + fieldAt(x, w, S.levels, false) * depthAmp });
      // 下层：反序 → 右边高
      bulge.push({ x, y: botPlane - fieldAt(x, w, S.levels, true) * raiseAmp });
    }

    ctx.save();
    ctx.globalAlpha = alpha;

    // ================= ① 上层：凹槽 =================
    // 顶边固定在上表面（直），底边随深度起伏
    ctx.beginPath();
    ctx.moveTo(0, topPlane);
    ctx.lineTo(w, topPlane);
    for (let i = carve.length - 1; i >= 0; i--) ctx.lineTo(carve[i].x, carve[i].y);
    ctx.closePath();

    ctx.fillStyle = '#D4D9E2';                 // 挖进去的底色（比表面深一档）
    ctx.fill();

    // 内侧 accent 淡染（越深越明显）
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(0, topPlane);
    ctx.lineTo(w, topPlane);
    for (let i = carve.length - 1; i >= 0; i--) ctx.lineTo(carve[i].x, carve[i].y);
    ctx.closePath();
    ctx.clip();
    const gT = ctx.createLinearGradient(0, topPlane, 0, topPlane + depthAmp);
    gT.addColorStop(0, rgba(NEU.accent, 0.10));
    gT.addColorStop(1, rgba(NEU.accent, 0.24));
    ctx.fillStyle = gT;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 上口：一条暗线（阴影打在上沿内侧）
    ctx.beginPath();
    ctx.moveTo(0, topPlane + 1);
    ctx.lineTo(w, topPlane + 1);
    ctx.strokeStyle = 'rgba(146, 152, 166, 0.55)';
    ctx.lineWidth = 2.5;
    ctx.stroke();

    // 底：随起伏的亮边（下底受光）
    ctx.beginPath();
    smoothPath(ctx, carve);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // ================= ② 中层：分隔 =================
    ctx.beginPath();
    ctx.moveTo(w * 0.08, h * 0.5);
    ctx.lineTo(w * 0.92, h * 0.5);
    ctx.strokeStyle = 'rgba(178, 184, 194, 0.45)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    // ================= ③ 下层：凸起 =================
    // 底边固定在表面上（直），顶边随高度起伏
    const bulgePath = () => {
      ctx.beginPath();
      smoothPath(ctx, bulge);
      ctx.lineTo(w, botPlane);
      ctx.lineTo(0, botPlane);
      ctx.closePath();
    };

    // 双阴影：左上白光 → 右下暗影 → 本体
    bulgePath();
    ctx.save();
    ctx.shadowColor = 'rgba(255, 255, 255, 0.98)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetX = -10;
    ctx.shadowOffsetY = -10;
    ctx.fillStyle = NEU.base;
    ctx.fill();
    ctx.shadowColor = 'rgba(142, 148, 160, 0.8)';
    ctx.shadowBlur = 26;
    ctx.shadowOffsetX = 12;
    ctx.shadowOffsetY = 14;
    ctx.fill();
    ctx.restore();
    bulgePath();
    ctx.fillStyle = NEU.base;
    ctx.fill();

    // 内部 accent 淡染（上淡下浓）
    ctx.save();
    bulgePath();
    ctx.clip();
    const gB = ctx.createLinearGradient(0, botPlane - raiseAmp, 0, botPlane);
    gB.addColorStop(0, rgba(NEU.accent, 0.04));
    gB.addColorStop(1, rgba(NEU.accent, 0.2));
    ctx.fillStyle = gB;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 顶边受光（随起伏）
    ctx.beginPath();
    smoothPath(ctx, bulge);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 下沿：固定的接地线，一条淡影
    ctx.beginPath();
    ctx.moveTo(0, botPlane);
    ctx.lineTo(w, botPlane);
    ctx.strokeStyle = 'rgba(150, 156, 168, 0.3)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  },
};
