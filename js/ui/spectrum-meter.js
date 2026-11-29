// 两个视图共用一份频谱。每列覆盖等比例频段，横轴与采样使用同一套映射。
export const MIN_HZ = 35;
export const MAX_HZ = 16000;
export const BAND_COUNT = 72;

const smooth = (from, to, dt, time) => from + (to - from) * (1 - Math.exp(-dt / time));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

export function frequencyPosition(hz, maxHz) {
  return Math.log(hz / MIN_HZ) / Math.log(maxHz / MIN_HZ);
}

function makeBands(hzPerBin, maxHz) {
  const ratio = maxHz / MIN_HZ;
  const edge = (i) => MIN_HZ * ratio ** (i / BAND_COUNT) / hzPerBin;
  return Array.from({ length: BAND_COUNT }, (_, i) => {
    const lo = edge(i);
    const hi = edge(i + 1);
    const center = Math.sqrt(lo * hi);
    // 窄频段在线性功率上插值；宽频段兼顾平均能量和最强分量。
    const narrow = hi - lo < 1;
    const first = Math.floor(narrow ? center : lo + 0.5);
    const last = narrow ? first + 1 : Math.floor(hi + 0.5);
    const weights = Array.from({ length: last - first + 1 }, (_, j) => {
      const bin = first + j;
      return narrow ? 1 - Math.abs(center - bin)
        : Math.max(0, Math.min(hi, bin + 0.5) - Math.max(lo, bin - 0.5)) / (hi - lo);
    });
    return { first, weights, narrow, tilt: Math.max(0, Math.log2(center * hzPerBin / 100)) * 1.7 };
  });
}

export class SpectrumMeter {
  levels = new Float32Array(BAND_COUNT);
  peaks = new Float32Array(BAND_COUNT);
  maxHz = MAX_HZ;

  #bands = [];
  #power = null;
  #db = new Float32Array(BAND_COUNT);
  #hold = new Float32Array(BAND_COUNT);
  #reference = -30;

  configure(sampleRate, fftSize) {
    this.maxHz = Math.min(MAX_HZ, sampleRate / 2 - sampleRate / fftSize);
    this.#bands = makeBands(sampleRate / fftSize, this.maxHz);
    this.#power = new Float32Array(fftSize / 2);
  }

  update(frequencyData, dt) {
    if (frequencyData) {
      for (let i = 0; i < frequencyData.length; i++) {
        this.#power[i] = 10 ** (frequencyData[i] / 10);
      }
      let strongest = -Infinity;
      this.#bands.forEach(({ first, weights, narrow, tilt }, i) => {
        let mean = 0;
        let peak = 0;
        weights.forEach((weight, j) => {
          const power = this.#power[first + j];
          mean += power * weight;
          if (weight > 0) peak = Math.max(peak, power);
        });
        const db = 10 * Math.log10(narrow ? mean : 0.65 * mean + 0.35 * peak) + tilt;
        this.#db[i] = db;
        strongest = Math.max(strongest, db);
      });
      const target = clamp(strongest + 4, -51, -18);
      this.#reference = smooth(this.#reference, target, dt, target > this.#reference ? 0.08 : 0.9);
    }

    const floor = Math.max(-88, this.#reference - 52);
    let visible = false;
    for (let i = 0; i < BAND_COUNT; i++) {
      const target = frequencyData ? clamp((this.#db[i] - floor) / (this.#reference - floor), 0, 1) ** 1.25 : 0;
      const level = smooth(this.levels[i], target, dt, target > this.levels[i] ? 0.05 : 0.20);
      this.levels[i] = level < 0.005 ? 0 : level;
      if (level > 0.005 && level >= this.peaks[i] - 0.001) {
        this.peaks[i] = Math.max(level, this.peaks[i]);
        this.#hold[i] = 0.18;
      } else {
        this.#hold[i] -= dt;
        if (this.#hold[i] <= 0) this.peaks[i] = Math.max(this.levels[i], this.peaks[i] - dt * 0.85);
      }
      visible ||= this.levels[i] > 0 || this.peaks[i] > 0;
    }
    return visible;
  }
}
