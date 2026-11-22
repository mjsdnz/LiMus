/**
 * viz-plugins/surface.js — 上凹（动态地面线） · 下凸（静态）
 *
 * 结构（3 个层次，2 组阴影）：
 *   ① 上层「凹」：从画布顶边铺到 **1/3 高度**，这条地面线是**随音乐起伏**的 ——
 *      响的时候地面上移（凹槽变浅）、安静时下沉。起伏用频谱正序：左高右低。
 *   ② 中间：干净的表面。
 *   ③ 下层「凸」：从 **2/3 高度**铺到画布底边，**固定不动**，只负责体量。
 *
 * 阴影（新拟物）：
 *   凹 → 顶部暗渐变（天花板在影子里）+ 地面白色受光线（跟着起伏）
 *   凸 → 右下暗影 + 左上白光 + 上沿受光边
 * 颜色只用一种 accent 淡染。
 */

import { NEU, rgba, rmsAlpha, smoothPath } from './theme.js';

const S = { levels: [], init: false };

function fieldAt(x, w, levels) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.8;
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

/** 反序高斯场：低频在右、高频在左（与 fieldAt 左右镜像） */
function fieldAtRev(x, w, levels) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.8;
  let sum = 0, wsum = 0;
  for (let i = 0; i < n; i++) {
    const c = ((n - 1 - i) + 0.5) / n * w;
    const d = (x - c) / sigma;
    const g = Math.exp(-0.5 * d * d);
    sum += levels[i] * g;
    wsum += g;
  }
  return wsum ? sum / wsum : 0;
}

export default {
  name: 'surface',
  description: '凹面动态线',

  render(ctx, w, h, data, opts) {
    const { bars, rms, mode } = data;
    const n = bars.length;
    if (!n || w <= 0 || h <= 0) return;
    const { smoothValues, lerp } = opts;

    for (let i = 0; i < n; i++) smoothValues[i] = lerp(smoothValues[i], bars[i] || 0, 0.2);
    if (!S.init || S.levels.length !== n) { S.levels = smoothValues.slice(); S.init = true; }
    for (let i = 0; i < n; i++) S.levels[i] = lerp(S.levels[i], smoothValues[i], 0.28);

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);
    const step = Math.max(4, w / 160);

    const floorBase = h / 3;      // 上块地面基准线
    const amp = h * 0.16;         // 地面在线上的起伏幅度
    const botPlane = h * (2 / 3); // 下块顶边（固定）

    // 上块地面：正序频谱，响的时候向上抬（左高右低）
    const floor = [];
    // 下块顶边：反序频谱，响的时候同样向上抬（右高左低）—— 与上块左右镜像
    const topEdge = [];
    for (let x = 0; x <= w; x += step) {
      floor.push({ x, y: floorBase - fieldAt(x, w, S.levels) * amp });
      topEdge.push({ x, y: botPlane - fieldAtRev(x, w, S.levels) * amp });
    }

    ctx.save();
    ctx.globalAlpha = alpha;

    // ================= ① 上层：凹（地面线在动）=================
    const groovePath = () => {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(w, 0);
      for (let i = floor.length - 1; i >= 0; i--) ctx.lineTo(floor[i].x, floor[i].y);
      ctx.closePath();
    };

    groovePath();
    ctx.fillStyle = '#D4D9E2';
    ctx.fill();

    // 槽内：顶部暗 → 地面亮（receiving light）
    ctx.save();
    groovePath();
    ctx.clip();
    const gT = ctx.createLinearGradient(0, 0, 0, floorBase + amp);
    gT.addColorStop(0, 'rgba(138, 144, 158, 0.30)');
    gT.addColorStop(0.6, rgba(NEU.accent, 0.10));
    gT.addColorStop(1, rgba(NEU.accent, 0.26));
    ctx.fillStyle = gT;
    ctx.fillRect(0, 0, w, floorBase + amp);
    ctx.restore();

    // 地面受光：跟着起伏的白色亮线
    ctx.beginPath();
    smoothPath(ctx, floor);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // ================= ② 下层：凸（固定）=================
    const bulgePath = () => {
      ctx.beginPath();
      smoothPath(ctx, topEdge);
      ctx.lineTo(w, h);
      ctx.lineTo(0, h);
      ctx.closePath();
    };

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
    const gB = ctx.createLinearGradient(0, botPlane, 0, h);
    gB.addColorStop(0, rgba(NEU.accent, 0.04));
    gB.addColorStop(1, rgba(NEU.accent, 0.20));
    ctx.fillStyle = gB;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 顶边受光（跟着起伏走）
    ctx.beginPath();
    smoothPath(ctx, topEdge);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.restore();
  },
};
