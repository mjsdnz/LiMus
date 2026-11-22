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
