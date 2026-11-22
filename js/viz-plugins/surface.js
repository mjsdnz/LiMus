/**
 * viz-plugins/surface.js — 上凹 · 中 · 下凸（左右镜像）
 *
 * 三层结构，方向相反：
 *   1. 上层：**凹陷**的软槽，高度从左到右（频谱正序）
 *   2. 中层：一条安静的同色窄带（分隔，不抢戏）
 *   3. 下层：**凸起**的软带，高度从右到左（频谱反序）
 * 于是上下两条曲线互为镜像（左起 vs 右起），形成"左右差异"的错位感。
 *
 * 新拟物规范：
 *   凹 = 同色略深 + 内缘上暗下亮（刻进去）
 *   凸 = 同色 + 右下暗影 + 左上白光 + 上沿受光边（顶出来）
 * 只用一种 accent 色相做内染，最多两条边线。
 */

import { NEU, rgba, rmsAlpha, smoothPath } from './theme.js';

const S = { levels: [], init: false };

/** 高斯核：把 24 个频段糊成连续高度场；reverse=true 时左右镜像 */
function fieldAt(x, w, levels, reverse) {
  const n = levels.length;
  if (!n) return 0;
  const sigma = (w / n) * 1.7;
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

    // ── 采样：上层用正序、下层用反序（左右镜像）──
    const topCurve = [], botCurve = [];
    const topBase = h * 0.30;        // 凹槽基准线
    const botBase = h * 0.66;        // 凸带基准线
    const amp = h * 0.15;

    for (let x = 0; x <= w; x += step) {
      const vT = fieldAt(x, w, S.levels, false);
      const vB = fieldAt(x, w, S.levels, true);
      topCurve.push({ x, y: topBase - vT * amp });   // 凹槽下沿起伏
      botCurve.push({ x, y: botBase + vB * amp });   // 凸带上沿起伏
    }

    ctx.save();
    ctx.globalAlpha = alpha;

    // ================= 1. 上：凹陷软槽 =================
    const grooveH = h * 0.11;
    const groove = topCurve.map((p) => ({ x: p.x, y: p.y + grooveH }));
    const groovePath = () => {
      ctx.beginPath();
      smoothPath(ctx, topCurve);
      for (let i = groove.length - 1; i >= 0; i--) ctx.lineTo(groove[i].x, groove[i].y);
      ctx.closePath();
    };

    groovePath();
    ctx.fillStyle = '#D5DAE2';                     // 略深一档：凹进去的底色
    ctx.fill();

    // 内缘：上暗下亮（刻进去的关键），只画这两条
    ctx.beginPath();
    smoothPath(ctx, topCurve);
    ctx.strokeStyle = 'rgba(148, 154, 168, 0.55)';
    ctx.lineWidth = 3;
    ctx.stroke();

    ctx.beginPath();
    smoothPath(ctx, groove);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    // 凹槽内的 accent 淡染（很轻，避免杂乱）
    ctx.save();
    groovePath();
    ctx.clip();
    const gT = ctx.createLinearGradient(0, topBase - amp, 0, topBase + grooveH);
    gT.addColorStop(0, rgba(NEU.accent, 0.18));
    gT.addColorStop(1, rgba(NEU.accent, 0.04));
    ctx.fillStyle = gT;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // ================= 2. 中：安静的窄带 =================
    const midY = h * 0.485;
    const midH = 2;
    ctx.beginPath();
    ctx.moveTo(w * 0.06, midY);
    ctx.lineTo(w * 0.94, midY);
    ctx.strokeStyle = 'rgba(176, 182, 192, 0.5)';
    ctx.lineWidth = midH;
    ctx.stroke();

    // ================= 3. 下：凸起软带 =================
    const raisedH = h * 0.11;
    const raisedBot = botCurve.map((p) => ({ x: p.x, y: p.y + raisedH }));
    const raisedPath = () => {
      ctx.beginPath();
      smoothPath(ctx, botCurve);
      for (let i = raisedBot.length - 1; i >= 0; i--) ctx.lineTo(raisedBot[i].x, raisedBot[i].y);
      ctx.closePath();
    };

    // 双阴影：左上白光 → 右下暗影 → 本体
    raisedPath();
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
    ctx.shadowOffsetY = 16;
    ctx.fill();
    ctx.restore();
    raisedPath();
    ctx.fillStyle = NEU.base;
    ctx.fill();

    // 内染（单一 accent，上淡下浓）
    ctx.save();
    raisedPath();
    ctx.clip();
    const gB = ctx.createLinearGradient(0, botBase, 0, botBase + raisedH * 2);
    gB.addColorStop(0, rgba(NEU.accent, 0.06));
    gB.addColorStop(1, rgba(NEU.accent, 0.22));
    ctx.fillStyle = gB;
    ctx.fillRect(0, 0, w, h);
    ctx.restore();

    // 上沿受光边（凸起的关键）+ 下沿淡影
    ctx.beginPath();
    smoothPath(ctx, botCurve);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.beginPath();
    smoothPath(ctx, raisedBot);
    ctx.strokeStyle = 'rgba(150, 156, 168, 0.30)';
    ctx.lineWidth = 1.5;
    ctx.stroke();

    ctx.restore();
  },
};
