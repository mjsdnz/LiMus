/** 底部与全屏共用取样，按终端调色板绘制点阵谱。 */
import { $ } from '../core/dom.js';
import { source } from '../playback/player.js';
import { BAND_COUNT, frequencyPosition, SpectrumMeter } from './spectrum-meter.js';

const FULL_TICKS = [63, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
const COMPACT_TICKS = [63, 250, 1000, 4000, 16000];
const hzLabel = (hz) => hz < 1000 ? `${hz}` : `${hz / 1000}k`;
const motion = window.matchMedia('(prefers-reduced-motion: reduce)');

function drawWaveform(ctx, signal, left, right, top, bottom, colors) {
  const middle = Math.round((top + bottom) / 2);
  ctx.fillStyle = colors.line;
  ctx.fillRect(left, middle, right - left, 1);
  if (!signal) return;

  const samples = 1024;
  // 稳定起点：找靠近窗口开头的上升过零点，减少低频波形的横向抖动。
  const offset = signal.length - samples * 2;
  let start = offset;
  for (let i = offset + 1; i < offset + 240; i++) {
    if (signal[i - 1] <= 0 && signal[i] > 0) { start = i; break; }
  }
  const columns = Math.floor((right - left) / 2);
  const scale = (bottom - top) * 0.76;
  const y = (value) => Math.max(top, Math.min(bottom, Math.round(middle - value * scale)));
  ctx.strokeStyle = colors.peak;
  ctx.beginPath();
  for (let i = 0; i < columns; i++) {
    const x = left + i * 2 + 0.5;
    const row = y(signal[start + Math.round(i * (samples - 1) / Math.max(1, columns - 1))]) + 0.5;
    if (i === 0) ctx.moveTo(x, row);
    else ctx.lineTo(x, row);
  }
  ctx.stroke();
}

function createPlot(canvas, full) {
  const ctx = canvas.getContext('2d');
  let palette;
  return {
    invalidate() { palette = null; },
    draw(meter, waveform) {
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      if (!ctx || width < 120 || height < 45) return;
      const dpr = window.devicePixelRatio || 1;
      const pixelWidth = Math.round(width * dpr);
      const pixelHeight = Math.round(height * dpr);
      if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
      if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
      ctx.setTransform(pixelWidth / width, 0, 0, pixelHeight / height, 0, 0);
      if (!palette) {
        const style = getComputedStyle(canvas);
        const color = (name) => style.getPropertyValue(name).trim();
        palette = {
          line: color('--line'), dim: color('--fg-dim'), bar: color('--accent'),
          peak: color('--accent-2'), font: `12px ${style.fontFamily}`,
        };
      }
      ctx.clearRect(0, 0, width, height);

      const left = full ? 26 : 5;
      const right = width - left;
      const top = full ? 24 : 5;
      const waveHeight = full ? Math.round(height * 0.20) : 0;
      const bottom = height - (full ? waveHeight + 50 : 20);
      const rows = full ? 28 : 8;
      const range = right - left;

      ctx.fillStyle = palette.line;
      ctx.globalAlpha = 0.72;
      for (let i = 0; i <= 4; i++) {
        ctx.fillRect(left, Math.round(top + (bottom - top) * i / 4), range, 1);
      }
      ctx.globalAlpha = 1;
      ctx.font = palette.font;
      ctx.textBaseline = 'top';
      for (const hz of full ? FULL_TICKS : COMPACT_TICKS) {
        if (hz > meter.maxHz) continue;
        const x = Math.round(left + range * frequencyPosition(hz, meter.maxHz));
        ctx.fillStyle = palette.line;
        ctx.fillRect(x, top, 1, bottom - top + 3);
        ctx.fillStyle = palette.dim;
        ctx.textAlign = hz === 16000 ? 'right' : 'center';
        ctx.fillText(hz === 16000 ? '16k Hz' : hzLabel(hz), x, bottom + 5);
      }
      ctx.textAlign = 'left';

      const stride = full ? 1 : 2;
      const columnCount = BAND_COUNT / stride;
      const stepY = (bottom - top) / rows;
      const stepX = range / columnCount;
      for (let i = 0; i < columnCount; i++) {
        const x = left + Math.round(i * stepX);
        const w = Math.max(1, left + Math.round((i + 1) * stepX) - x - (full ? 3 : 2));
        const bin = i * stride;
        const level = full ? meter.levels[bin] : Math.max(meter.levels[bin], meter.levels[bin + 1]);
        const peak = full ? meter.peaks[bin] : Math.max(meter.peaks[bin], meter.peaks[bin + 1]);
        const filled = Math.round(level * rows);
        ctx.fillStyle = palette.line;
        if (!filled) ctx.fillRect(x, bottom - 1, w, 1);
        ctx.fillStyle = palette.bar;
        for (let row = 0; row < filled; row++) {
          const y = Math.round(bottom - (row + 1) * stepY);
          const h = Math.round(bottom - row * stepY) - y;
          ctx.globalAlpha = row < rows / 3 ? 0.55 : row < rows * 2 / 3 ? 0.78 : 1;
          ctx.fillRect(x, y, w, Math.max(1, h - (full ? 2 : 1)));
        }
        ctx.globalAlpha = 1;
        if (peak > 1 / rows && !motion.matches) {
          ctx.fillStyle = palette.peak;
          ctx.fillRect(x, Math.round(bottom - peak * (bottom - top)), w, full ? 2 : 1);
        }
      }

      if (full) {
        const waveTop = height - waveHeight - 14;
        ctx.fillStyle = palette.line;
        ctx.fillRect(left, waveTop - 8, range, 1);
        ctx.fillStyle = palette.dim;
        ctx.fillText('波形', left, waveTop);
        drawWaveform(ctx, waveform, left, right, waveTop + 15, height - 14, palette);
      }
    },
  };
}

let requestDraw = () => {};

export function startSpec() {
  const compactCanvas = $('spec');
  const fullCanvas = $('viz-chars');
  if (!compactCanvas || !fullCanvas) return;
  const compact = createPlot(compactCanvas, false);
  const full = createPlot(fullCanvas, true);
  const meter = new SpectrumMeter();
  let analyser;
  let frequencyData;
  let waveform;
  let frame = null;
  let last = 0;
  let dirty = true;

  function schedule() {
    if (frame === null) frame = requestAnimationFrame(draw);
  }

  function draw(now) {
    frame = null;
    const elapsed = (now - last) / 1000;
    const interval = motion.matches ? 1 / 12 : 1 / 32;
    if (!dirty && elapsed < interval) { schedule(); return; }
    last = now;
    dirty = false;

    const playing = source.playing;
    if (playing && !analyser) {
      analyser = source.getAnalyser();
      meter.configure(analyser.context.sampleRate, analyser.fftSize);
      frequencyData = new Float32Array(analyser.frequencyBinCount);
      waveform = new Float32Array(analyser.fftSize);
    }
    if (playing) analyser.getFloatFrequencyData(frequencyData);
    const visible = meter.update(playing ? frequencyData : null, Math.min(0.1, elapsed || interval));
    if (isVizOpen()) {
      const showWave = playing && !motion.matches;
      if (showWave) analyser.getFloatTimeDomainData(waveform);
      full.draw(meter, showWave ? waveform : null);
    } else {
      compact.draw(meter, null);
    }
    if (playing || visible) schedule();
  }

  requestDraw = () => { dirty = true; schedule(); };
  const resize = new ResizeObserver(requestDraw);
  resize.observe(compactCanvas);
  resize.observe(fullCanvas);
  new MutationObserver(() => {
    compact.invalidate();
    full.invalidate();
    requestDraw();
  }).observe(document.body, { attributes: true, attributeFilter: ['data-theme'] });
  motion.addEventListener('change', requestDraw);
  window.addEventListener('resize', requestDraw);
  document.fonts.ready.then(requestDraw);
  source.on('play', () => {
    // 首帧按需创建节点，后续播放恢复已有的 AudioContext。
    if (analyser) source.getAnalyser();
    requestDraw();
  });
  source.on('pause', requestDraw);
  source.on('ended', requestDraw);
  requestDraw();
}

function isVizOpen() { return $('viz-full').classList.contains('open'); }

function openViz() {
  const el = $('viz-full');
  el.classList.add('open');
  el.setAttribute('aria-hidden', 'false');
  $('viz-close').focus({ preventScroll: true });
  requestDraw();
}

export function closeViz() {
  if (!isVizOpen()) return;
  const el = $('viz-full');
  if (el.contains(document.activeElement)) $('np-viz-menu-btn').focus({ preventScroll: true });
  el.classList.remove('open');
  el.setAttribute('aria-hidden', 'true');
  requestDraw();
}

$('np-viz-menu-btn')?.addEventListener('click', (e) => {
  e.stopPropagation();
  if (isVizOpen()) closeViz();
  else openViz();
});
$('viz-close')?.addEventListener('click', closeViz);
