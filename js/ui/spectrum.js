/**
 * ui/spectrum.js — 字符频谱：底部面板的 56 列，以及沉浸层唤出的全屏版本（字更大、列更多）。
 */
import { $ } from '../core/dom.js';
import { source } from '../playback/player.js';

// ---------------------------------------------------------------------------
// 底部「频谱」面板：纯字符块可视化（▁▂▃▄▅▆▇█）
// 比 canvas 图形更贴合 TUI，而且没有渐变/高对比/高频闪烁，久看不累
// ---------------------------------------------------------------------------
export const SPEC_BLOCKS = [' ', '▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];

export const SPEC_BARS = 56;

export function startSpec() {
  const el = $('spec');
  if (!el) return;
  el.innerHTML = Array.from({ length: SPEC_BARS }, () => '<span> </span>').join('');
  const spans = [...el.children];

  let analyser = null;
  let freq = null;
  let smooth = new Array(SPEC_BARS).fill(0);

  const loop = () => {
    requestAnimationFrame(loop);
    if (!analyser) {
      try {
        analyser = source.getAnalyser();
        freq = new Uint8Array(analyser.frequencyBinCount);
      } catch { return; }
    }
    if (!freq) return;
    analyser.getByteFrequencyData(freq);

    // 64 段对数谱 → 56 列（低频密、高频疏，和字符高度匹配）
    const bins = freq.length;
    const playing = source.playing;
    for (let i = 0; i < SPEC_BARS; i++) {
      let v = 0;
      if (playing) {
        const lo = Math.floor(Math.pow(i / SPEC_BARS, 1.7) * bins * 0.55);
        const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / SPEC_BARS, 1.7) * bins * 0.55));
        let peak = 0;
        for (let b = lo; b < hi && b < bins; b++) if (freq[b] > peak) peak = freq[b];
        // 倾斜补偿：高频天然弱，给一点增益让整条频谱都有起伏
        v = Math.pow(peak / 255, 0.7) * (0.55 + 0.9 * Math.pow(i / SPEC_BARS, 0.6));
      }
      // 静止时留一条基线，避免面板看起来像坏了
      if (!playing) v = 0.13;   // 取整后落到 ▁，留一条基线
      // 上升快、下落稍慢，字符跳动才不会抽搐
      smooth[i] += (v - smooth[i]) * (v > smooth[i] ? 0.55 : 0.20);
      const idx = Math.min(SPEC_BLOCKS.length - 1, Math.round(smooth[i] * (SPEC_BLOCKS.length - 1)));
      const ch = SPEC_BLOCKS[idx];
      if (spans[i].textContent !== ch) spans[i].textContent = ch;
      if (spans[i].className) spans[i].className = '';
    }
  };
  loop();
}

// ---------------------------------------------------------------------------
// 可视化：「播放中」页面的画布（进出该页面时启停）
// ---------------------------------------------------------------------------

// ---- 全屏可视化（默认关闭，打开即全屏）----
export function isVizOpen() {
  const el = $('viz-full');
  return !!el && el.classList.contains('open');
}

// ---------------------------------------------------------------------------
// 全屏可视化：字符频谱（和主界面底部同一种语言，只是字更大、列更多）
// ---------------------------------------------------------------------------
export let vizCharRaf = null;

export function startVizChars() {
  const el = $('viz-chars');
  if (!el) return;
  const COLS = 110;      // 列数
  const ROWS = 14;       // 每列格数（决定频谱最大高度）
  el.innerHTML = Array.from({ length: COLS }, () =>
    '<div class="vcol">' + '<i> </i>'.repeat(ROWS) + '</div>'
  ).join('');
  const cols = [...el.children].map((c) => [...c.children]);
  const smooth = new Array(COLS).fill(0);
  const shown = new Array(COLS).fill(-1);   // 已渲染的格数，避免每帧全量写 DOM

  let analyser = null;
  let freq = null;
  let envMax = 0.25;     // 自适应参考峰值：安静段落也有起伏，响时也不整片冲顶

  const loop = () => {
    vizCharRaf = requestAnimationFrame(loop);
    if (!analyser) {
      try {
        analyser = source.getAnalyser();
        freq = new Uint8Array(analyser.frequencyBinCount);
      } catch { return; }
    }
    analyser.getByteFrequencyData(freq);
    const bins = freq.length;
    const playing = source.playing;

    let framePeak = 0;
    if (playing) {
      for (let b = 0; b < bins * 0.55; b++) if (freq[b] > framePeak) framePeak = freq[b];
      framePeak /= 255;
    }
    envMax = Math.max(framePeak, envMax * 0.992, 0.08);

    for (let i = 0; i < COLS; i++) {
      let v = 0;
      if (playing) {
        const lo = Math.floor(Math.pow(i / COLS, 1.7) * bins * 0.55);
        const hi = Math.max(lo + 1, Math.floor(Math.pow((i + 1) / COLS, 1.7) * bins * 0.55));
        let peak = 0;
        for (let b = lo; b < hi && b < bins; b++) if (freq[b] > peak) peak = freq[b];
        const norm = Math.min(1, (peak / 255) / envMax);
        // 倾斜补偿：高频天然弱，不然右边整片空白
        v = Math.pow(norm, 0.8) * (0.7 + 0.5 * Math.pow(i / COLS, 0.5));
      }
      if (!playing) v = 0.08;
      smooth[i] += (v - smooth[i]) * (v > smooth[i] ? 0.55 : 0.20);

      // 填充格数（最低保持 1 格，看起来是"待机基线"）
      const lit = Math.max(1, Math.min(ROWS, Math.round(smooth[i] * ROWS)));
      if (lit === shown[i]) continue;
      shown[i] = lit;
      const col = cols[i];
      for (let r = 0; r < ROWS; r++) {
        const cell = col[r];            // column-reverse：r=0 是最底格
        const on = r < lit;
        const ch = on ? '█' : '·';
        if (cell.textContent !== ch) cell.textContent = ch;
        cell.classList.toggle('on', on && r >= lit - 3);   // 顶部三格高亮
      }
    }
  };
  loop();
}

export function stopVizChars() {
  if (vizCharRaf) cancelAnimationFrame(vizCharRaf);
  vizCharRaf = null;
}

export function openViz() {
  const el = $('viz-full');
  if (!el) return;
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  startVizChars();
}

export function closeViz() {
  const el = $('viz-full');
  if (!el) return;
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  stopVizChars();
}

export function toggleViz() { if (isVizOpen()) closeViz(); else openViz(); }

// 沉浸层顶栏「可视化」按钮 → 直接开关全屏字符频谱
$('np-viz-menu-btn')?.addEventListener('click', (e) => { e.stopPropagation(); toggleViz(); });

$('viz-close')?.addEventListener('click', closeViz);
