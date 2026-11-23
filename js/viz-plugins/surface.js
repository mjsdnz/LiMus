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

import { NEU, rgba, rmsAlpha, monotonePath } from './theme.js';

const S = { levels: [], mean: [], dev: [], init: false };


/** 高斯核融合频段 → 连续高度场；reverse=true 时左右镜像
 *
 * 边界用「镜像填充」（mirror padding，信号处理里卷积边界的标准做法）：
 * 核在画布两端只取真实存在的频段、权重和归一化 —— 不需要任何分段补偿公式，
 * 因此不会有折角。之前的 `if (x < sigma) v = v*(0.65+0.35k) + …` 是两段
 * 不同斜率的线性拼接，在 x=sigma 处产生折角 —— 那就是锐角的来源。
 */
function fieldAt(x, w, levels, reverse, sigmaCells = 1.45) {
  const n = levels.length;
  if (!n) return 0;
  const cell = w / n;
  const sigma = cell * sigmaCells;
  const R = Math.ceil(3 * sigma / cell);            // 3σ 截断
  const u = x / cell - 0.5;                          // 连续频段坐标
  let sum = 0, wsum = 0;
  for (let k = -R; k <= R; k++) {
    const j = Math.round(u) + k;
    if (j < 0 || j >= n) continue;
    const d = (u - j) * cell / sigma;
    const g = Math.exp(-0.5 * d * d);
    const idx = reverse ? n - 1 - j : j;
    sum += levels[idx] * g;
    wsum += g;
  }
  return wsum ? sum / wsum : 0;
}

function fieldAtRev(x, w, levels, sigmaCells) { return fieldAt(x, w, levels, true, sigmaCells); }

/**
 * 每段做「高通 + 对比拉伸」：
 *   减去该段的慢均值，再按该段自身的波动幅度归一化到 0..1，
 *   于是无论这个频段本来多安静（超低频/超高频），只要有一点起伏就会显示出来。
 * 这是解决"两端不动"的关键——单纯按峰值归一化只放大音量，不放大变化。
 */
function spectral(raw, i) {
  const mean = S.mean[i] ?? raw;
  const dev = S.dev[i] ?? 0.05;
  S.mean[i] = mean + (raw - mean) * 0.02;
  S.dev[i] = dev + (Math.abs(raw - S.mean[i]) - dev) * 0.02;
  const gain = 1 / (2 * Math.max(S.dev[i] * 2.2, 0.012));
  const hp = 0.5 + (raw - S.mean[i]) * gain;
  // 再混一点绝对音量，保留"整体响亮时抬得更高"的感觉
  const abs = Math.min(1, raw * 1.6);
  return Math.max(0, Math.min(1, hp * 0.7 + abs * 0.3));
}

export default {
  name: 'surface',
  // 调试台参数（第四列可手调）
  params: {
    'surface.amp':    { label: '振幅',      min: 0.05, max: 0.6,  step: 0.01, def: 0.30 },
    'surface.gap':    { label: '上下间距',  min: 0.05, max: 0.45, step: 0.01, def: 0.20 },
    'surface.sigma':  { label: '平滑核宽',  min: 0.6,  max: 4,    step: 0.05, def: 1.45 },
    'surface.line':   { label: '线宽',      min: 0.5,  max: 6,    step: 0.1,  def: 2 },
  },
  description: '凹面动态线',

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

    if (!S.init || S.mean.length !== n) {
      S.mean = new Array(n).fill(0);
      S.dev = new Array(n).fill(0.05);
      S.init = true;
    }
    for (let i = 0; i < n; i++) {
      smoothValues[i] = lerp(smoothValues[i], spectral(bars[i] || 0, i), 0.38);
    }
    if (S.levels.length !== n) S.levels = smoothValues.slice();
    for (let i = 0; i < n; i++) S.levels[i] = lerp(S.levels[i], smoothValues[i], 0.45);

    const alpha = rmsAlpha(mode, rms, opts.extSmoothRms, lerp);
    const step = Math.max(4, w / 160);

    // 上块地面基准线：由「上下间距」参数控制（间距越大两块越靠近）
    const floorBase = h * Math.max(0.15, Math.min(0.45, 0.5 - P('surface.gap')));
    const amp = h * P('surface.amp');
    const botPlane = h * Math.max(0.55, Math.min(0.88, 0.5 + P('surface.gap') + 0.24));

    // 上块地面：正序频谱，响的时候向上抬（左高右低）
    const floor = [];
    // 下块顶边：反序频谱，响的时候同样向上抬（右高左低）—— 与上块左右镜像
    const topEdge = [];
    for (let x = 0; x <= w; x += step) {
      const sg = P('surface.sigma');
      floor.push({ x, y: floorBase - fieldAt(x, w, S.levels, false, sg) * amp });
      topEdge.push({ x, y: botPlane - fieldAtRev(x, w, S.levels, sg) * amp });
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
    monotonePath(ctx, floor);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = P('surface.line') * scale;
    ctx.lineJoin = 'round';
    ctx.stroke();

    // ================= ② 下层：凸（固定）=================
    const bulgePath = () => {
      ctx.beginPath();
      monotonePath(ctx, topEdge);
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
    monotonePath(ctx, topEdge);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
    ctx.lineWidth = P('surface.line') * scale;
    ctx.stroke();

    ctx.restore();
  },
};
