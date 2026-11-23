/**
 * viz-plugins/theme.js — 可视化插件共享主题与绘制工具
 *
 * 设计语言（与 app.css 的 accent 体系一致）：
 *   - 主题色：#3B82F6 蓝 → #6366F1 靛 → #A78BFA 淡紫（LiMus accent 渐变）
 *   - 不使用 shadowBlur（模糊感、发糊）；立体感靠"顶部高光 + 底部暗部"两段渐变
 *   - 圆角柱：半径 2~3px，柱间隙 2px，最低 3px 让空数据也像"圆点"而不是虚线
 *   - 外部模式用 rms 控制整体透明度（0.45 ~ 1.0），暂停平滑淡出
 */

export const PALETTE = {
  blue: [109, 93, 252],     // #6D5DFC（新拟物 accent blurple）
  purple: [78, 205, 196],   // #4ECDC4（mint）
  pink: [255, 107, 107],    // #FF6B6B（coral）
};

export const hex = (rgb) => '#' + rgb.map((v) => v.toString(16).padStart(2, '0')).join('');

/** 三色环插值：t ∈ [0,1) → 蓝 → 靛 → 淡紫 → 蓝 */
export function paletteAt(t) {
  const stops = [PALETTE.blue, PALETTE.purple, PALETTE.pink, PALETTE.blue];
  const x = ((t % 1) + 1) % 1 * (stops.length - 1);
  const i = Math.floor(x);
  const f = x - i;
  const a = stops[i], b = stops[(i + 1) % stops.length];
  return [
    Math.round(a[0] + (b[0] - a[0]) * f),
    Math.round(a[1] + (b[1] - a[1]) * f),
    Math.round(a[2] + (b[2] - a[2]) * f),
  ];
}

export function rgba(rgb, alpha) {
  return `rgba(${rgb[0]},${rgb[1]},${rgb[2]},${alpha})`;
}

/**
 * 外部模式亮度：rms 平滑后映射到透明度（0.45~1）。
 * 本地模式恒为 1（不改变原有行为）。
 */
export function rmsAlpha(mode, rms, extSmoothRms, lerp) {
  if (mode !== 'external' || !extSmoothRms) return 1;
  extSmoothRms.value = lerp(extSmoothRms.value, rms || 0, 0.15);
  return 0.45 + 0.55 * extSmoothRms.value;
}

/** 垂直三段主题渐变（底 → 中 → 顶 = 蓝 → 紫 → 粉） */
export function themeGradient(ctx, top, bottom) {
  const g = ctx.createLinearGradient(0, bottom, 0, top);
  g.addColorStop(0, hex(PALETTE.blue));
  g.addColorStop(0.55, hex(PALETTE.purple));
  g.addColorStop(1, hex(PALETTE.pink));
  return g;
}

/** 圆角矩形路径（顶部圆角，底部方角 —— 柱状图从基线长出来的样子） */
export function pathBarTop(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h));
  ctx.beginPath();
  ctx.moveTo(x, y + h);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h);
  ctx.closePath();
}

/** 圆角矩形路径（四角圆角 —— 用于镜像/悬浮柱） */
export function pathBar(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** Catmull-Rom → 三次贝塞尔平滑：曲线严格经过所有采样点（原 wave 算法的缺陷修复） */
export function smoothPath(ctx, pts) {
  if (pts.length === 0) return;
  ctx.moveTo(pts[0].x, pts[0].y);
  if (pts.length === 1) return;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] || pts[i];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[i + 2] || p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, p2.x, p2.y);
  }
}

/* ==========================================================================
   新拟物绘制工具（canvas 版）
   --------------------------------------------------------------------------
   规范：元素与背景同色，靠"左上白光 + 右下暗影"表达凹凸。
   canvas 没有 inset 阴影，这里用两种近似：
     · 凹陷（凹槽）：同色填充 + 内圈左上暗、右下亮的两道描边（clip 内绘制）
     · 凸起（胶囊）：同色/浅色填充 + 两次带偏移的投影（右下暗、左上亮）
   投影用硬偏移 + 小半径模糊，比大模糊更接近新拟物的"实心感"，也更快。
   ========================================================================== */
export const NEU = {
  base: '#E0E5EC',
  light: '#FFFFFF',
  dark: '#B8BCC2',
  accent: PALETTE.blue,          // blurple
  tint: 'rgba(109, 93, 252, 0.22)',
};

/** 胶囊路径 */
export function capsulePath(ctx, x, y, w, h, r) {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  if (ctx.roundRect) { ctx.roundRect(x, y, w, h, rr); return; }
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** 凹槽：同色填充 + 内缘左上暗 / 右下亮 */
export function neuGroove(ctx, x, y, w, h, r) {
  capsulePath(ctx, x, y, w, h, r);
  // 凹槽本体比基底略深一档，才看得出"刻进去了"
  ctx.fillStyle = '#D6DBE3';
  ctx.fill();
  ctx.save();
  capsulePath(ctx, x, y, w, h, r);
  ctx.clip();
  const lw = 2;
  capsulePath(ctx, x + lw, y + lw, w, h, r);
  ctx.strokeStyle = 'rgba(184, 188, 194, 0.85)';
  ctx.lineWidth = lw;
  ctx.stroke();
  capsulePath(ctx, x - lw, y - lw, w, h, r);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.95)';
  ctx.stroke();
  ctx.restore();
}

/** 凸起胶囊：同色/浅色填充 + 右下暗影 + 左上高光 */
export function neuRaised(ctx, x, y, w, h, r, fill) {
  ctx.save();
  ctx.shadowColor = 'rgba(184, 188, 194, 0.95)';
  ctx.shadowBlur = 5;
  ctx.shadowOffsetX = 3;
  ctx.shadowOffsetY = 3;
  capsulePath(ctx, x, y, w, h, r);
  ctx.fillStyle = fill || NEU.base;
  ctx.fill();

  ctx.shadowColor = 'rgba(255, 255, 255, 0.95)';
  ctx.shadowOffsetX = -3;
  ctx.shadowOffsetY = -3;
  ctx.fill();
  ctx.restore();
}

/** 电磁粒度：把 rms 平滑成 0..1，供各插件做整体呼吸 */
export function useRms(mode, rms, ref, lerp) {
  return rmsAlpha(mode, rms, ref, lerp);
}

/**
 * 单调三次插值路径（Fritsch–Carlson / Steffen 限幅）
 *
 * 为什么不用 Catmull-Rom：它在陡峭处会**过冲**（overshoot），曲线冲出数据范围后被
 * clamp 截平，截平点就是一个锐角。单调三次插值对每段导数做限幅，保证
 *   · 不过冲、不震荡 —— 曲线严格留在相邻采样点的包围盒内
 *   · 一阶导连续 —— 没有折角
 * 参考：Fritsch & Carlson (1980)，Steffen (1990)；
 * NASA TR "Accurate Monotone Cubic Interpolation"。
 *
 * 用 Hermite 形式：每段 p(t) = h00·y1 + h10·m1 + h01·y2 + h11·m2，
 * 转成 canvas 的 bezierCurveTo 控制点：cp1 = p1 + (dx/3)(1, m1)，cp2 = p2 − (dx/3)(1, m2)。
 */
export function monotonePath(ctx, pts) {
  const n = pts.length;
  if (!n) return;
  if (n < 3) { smoothPath(ctx, pts); return; }

  // 每个点的切线斜率（Steffen 限幅：本质是 harmonic mean，极值点处为 0）
  const m = new Array(n);
  for (let i = 0; i < n; i++) {
    const p0 = pts[i - 1], p1 = pts[i], p2 = pts[i + 1];
    if (!p0 || !p2) {
      // 端点用「自然边界条件」：切线取相邻两点的 Steffen 限幅斜率，
      // 与内部保持同一套规则，端点不会比内侧更陡（也就不会被裁成尖角）。
      const q0 = p0 || p1, q2 = p2 || p1;
      const h0 = (p1.x - q0.x) || 1e-9, h1 = (q2.x - p1.x) || 1e-9;
      const s0 = (p1.y - q0.y) / h0, s1 = (q2.y - p1.y) / h1;
      m[i] = s0 * s1 <= 0 ? 0 : Math.sign(s0) * Math.min(Math.abs(s0), Math.abs(s1));
      continue;
    }
    const h0 = p1.x - p0.x || 1e-9, h1 = p2.x - p1.x || 1e-9;
    const s0 = (p1.y - p0.y) / h0, s1 = (p2.y - p1.y) / h1;
    if (s0 * s1 <= 0) { m[i] = 0; continue; }        // 局部极值 → 水平切线
    // Steffen：导数被两侧斜率夹住，保证单调
    m[i] = (Math.sign(s0) + Math.sign(s1)) * Math.min(
      Math.abs(s0), Math.abs(s1), 0.5 * Math.abs((h0 + h1) / (h0 / s0 + h1 / s1 || 1e-9)),
    );
  }

  ctx.moveTo(pts[0].x, pts[0].y);
  for (let i = 0; i < n - 1; i++) {
    const p1 = pts[i], p2 = pts[i + 1];
    const dx = (p2.x - p1.x) / 3;
    ctx.bezierCurveTo(p1.x + dx, p1.y + dx * m[i], p2.x - dx, p2.y - dx * m[i + 1], p2.x, p2.y);
  }
}


/**
 * 频谱融合（高斯核 + 镜像填充边界）—— 各插件共用
 *
 * 把 n 个离散频段铺成连续高度场：相邻频段按高斯权重融合，形成"联动"；
 * 画布两端只取真实频段并归一化权重（镜像填充），无分段补偿、无折角。
 * 3σ 截断，复杂度 O(R) 而非 O(n)。
 *
 * @param {number} x        画布 x 坐标
 * @param {number} w        画布宽
 * @param {number[]} levels 频段能量 0..1
 * @param {object}  [opt]   { reverse: 左右镜像, sigma: 核宽（频段为单位，默认 1.45） }
 */
export function smoothField(x, w, levels, opt = {}) {
  const n = levels.length;
  if (!n) return 0;
  const { reverse = false, sigmaCells = 1.45 } = opt;
  const cell = w / n;
  const sigma = cell * sigmaCells;
  const R = Math.ceil(3 * sigma / cell);
  const u = x / cell - 0.5;
  let sum = 0, wsum = 0;
  for (let k = -R; k <= R; k++) {
    const j = Math.round(u) + k;
    if (j < 0 || j >= n) continue;
    const d = (u - j) * cell / sigma;
    const g = Math.exp(-0.5 * d * d);
    sum += levels[reverse ? n - 1 - j : j] * g;
    wsum += g;
  }
  return wsum ? sum / wsum : 0;
}
