/**
 * ui/text-box.js — 统一的「会省略 / 会滚动」的文字框
 *
 * 需求：整个应用里所有需要截断的文字（歌名、作者、专辑、视频名、集合名、曲目名…）
 * 都用同一套行为，不再各写一份 CSS：
 *
 *   非选中态：只显示能放下的部分，超出用省略号
 *   选中态  ：不省略，内容慢慢左右滚动，把全文展示完
 *
 * 「选中」由使用方决定含义（列表光标 / 正在播放 / 焦点…），这里只认 selected 布尔值。
 */

let uid = 0;

export class TextBox {
  /**
   * @param {object} opts
   * @param {string} [opts.text]
   * @param {number} [opts.fontSize]   字号（px），不给就继承
   * @param {number|null} [opts.width] 固定宽度（px）；不给则由布局决定（flex 等）
   * @param {number|null} [opts.height] 固定高度（px）
   * @param {boolean} [opts.selected]  选中态（滚动展示）
   * @param {string} [opts.className]  附加类名
   * @param {string} [opts.title]      原生 tooltip
   * @param {number} [opts.duration]   滚动一次往返的秒数
   */
  constructor(opts = {}) {
    this.text = opts.text == null ? '' : String(opts.text);
    this.selected = !!opts.selected;
    this.scrollDuration = opts.duration || 7;
    this._overflow = 0;
    this._raf = null;
    this._anim = null;     // 当前这一轮滚动动画（Web Animations）
    this._travel = 0;     // 这一轮滚动的像素数

    this.el = document.createElement('div');
    this.el.className = 'text-box' + (opts.className ? ' ' + opts.className : '');
    this.el.dataset.tbid = String(++uid);
    this.el.__tb = this;   // 让 List 能找到并切换选中态
    if (opts.title) this.el.title = opts.title;

    this.inner = document.createElement('span');
    this.inner.className = 'text-box-inner';
    this.el.appendChild(this.inner);

    this._applyStyle(opts);
    this.setText(this.text);
    this.setSelected(this.selected);

    // 宽度变化后需要重新量溢出量
    if (typeof ResizeObserver !== 'undefined') {
      this._ro = new ResizeObserver(() => this._measure());
      this._ro.observe(this.el);
    }
  }

  _applyStyle({ fontSize, width, height }) {
    if (fontSize) this.el.style.fontSize = fontSize + 'px';
    if (width != null) this.el.style.width = width + 'px';
    if (height != null) this.el.style.height = height + 'px';
  }

  /** 改文字（保留选中态与滚动状态） */
  setText(text) {
    this.text = text == null ? '' : String(text);
    this.inner.textContent = this.text;
    this.el.title = this.text;
    this._measure();
    return this;
  }

  /** 选中/取消选中。选中且真的溢出时才滚动 */
  setSelected(on) {
    this.selected = !!on;
    this.el.classList.toggle('selected', this.selected);
    this._measure();
    return this;
  }

  /** 量溢出量，给 CSS 变量 --md（滚动距离），并按时间轴驱动滚动 */
  _measure() {
    this.el.style.removeProperty('--md');
    this.el.classList.remove('scrolling');
    this._overflow = 0;

    if (!this.selected) { this._stop(); return; }   // 非选中就是省略号，不需要量

    const overflow = this.inner.scrollWidth - this.el.clientWidth;
    if (overflow <= 4) { this._stop(); return; }    // 没溢出，不滚动

    this._overflow = overflow;
    const travel = overflow + 10;
    this.el.style.setProperty('--md', `-${travel}px`);
    this.el.classList.add('scrolling');

    // 溢出量没变就让当前这一轮继续滚，不要每次重新量都从头播放
    if (this._anim && this._travel === travel) return;
    this._stop();

    // 一轮的时间轴（秒）：  开头停 → 匀速滚 → 尾部停 → 瞬跳回开头
    // 用 Web Animations 而不是 CSS keyframes：keyframes 的百分比写不了变量，
    // 而停顿必须是恒定时长、滚动距离却随文字长短变化。
    const PX_PER_SEC = 42;
    const HEAD_PAUSE = 1.2;    // 跳回开头后先停一下，让人看清开头
    const TAIL_PAUSE = 3.2;    // 滚到头后多等一会儿
    const move = travel / PX_PER_SEC;
    const total = HEAD_PAUSE + move + TAIL_PAUSE;
    const at = (t) => +(t / total).toFixed(4);

    this._travel = travel;
    this._anim = this.inner.animate([
      { transform: 'translateX(0)', offset: 0 },
      { transform: 'translateX(0)', offset: at(HEAD_PAUSE) },
      { transform: `translateX(-${travel}px)`, offset: at(HEAD_PAUSE + move) },
      { transform: `translateX(-${travel}px)`, offset: 1 },
    ], { duration: total * 1000, iterations: Infinity, easing: 'linear' });
  }

  _stop() {
    this._anim?.cancel();
    this._anim = null;
    this._travel = 0;
  }

  setWidth(w) { this.el.style.width = w == null ? '' : w + 'px'; this._measure(); return this; }
  setHeight(h) { this.el.style.height = h == null ? '' : h + 'px'; this._measure(); return this; }
  setFontSize(px) { this.el.style.fontSize = px ? px + 'px' : ''; this._measure(); return this; }

  get isOverflowing() { return this._overflow > 0; }

  appendTo(parent) { parent.appendChild(this.el); return this; }
  destroy() {
    if (this._ro) this._ro.disconnect();
    this._stop();
    this.el.remove();
  }
}

/** 便捷工厂：一次性创建并挂到父节点 */
export function textBox(parent, opts = {}) {
  const tb = new TextBox(opts);
  tb.appendTo(parent);
  return tb;
}
