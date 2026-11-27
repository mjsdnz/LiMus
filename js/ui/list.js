/**
 * ui/list.js — 统一的列表行为
 *
 * 之前搜索列表、二级音源、收藏列表、队列抽屉各写一套事件，
 * 结果行为不一致（有的单击播放、有的单击无反应、有的单击进下一级）。
 *
 * 统一成两条规则：
 *   单击 / ↑↓  → 选中（移动光标）
 *   双击 / Enter → 激活（播放或进入下一级）
 *
 * 列表只负责「选中/激活」语义，具体做什么由 onActivate 决定。
 *
 * ---- 虚拟化 ----
 * 条数超过 VIRTUAL_MIN 时只渲染「视口附近」的那一段（上下各多留 OVERSCAN 行），
 * 用两个占位块撑出总高度，滚动时换一段渲染。
 * 动机：一个 3299 首的歌单，全量渲染是 4.6 万个 DOM、6600 个带滚动测量的文字框，
 * 光标每移动一次要刷 3299 行（实测 333ms 一次），滚动每帧 74ms。
 * 对使用方完全透明：items / selectedIndex / activeIndex / move / activate / setSelected 照旧，
 * 只是 this.rows 里只有渲染出来的那几行有元素（其余是空位）。
 */

let listUid = 0;

const VIRTUAL_MIN = 60;    // 超过这么多条才虚拟化；小列表全量渲染，行为和以前一模一样
const OVERSCAN = 6;        // 视口上下各多渲染几行，慢慢滚时不露白
const EST_ROW_H = 40;      // 还没量到真实行高之前的估计值

export class List {
  /**
   * @param {object} opts
   * @param {HTMLElement} opts.container
   * @param {(item:any, index:number, list:List) => HTMLElement} opts.renderItem
   * @param {(item:any, index:number) => void} [opts.onSelect]
   * @param {(item:any, index:number) => void} [opts.onActivate]
   * @param {(item:any, index:number, e:MouseEvent) => void} [opts.onContextMenu]
   * @param {boolean} [opts.activateOnSingleClick] 少数场景需要单击即激活（默认 false）
   */
  constructor(opts) {
    this.container = opts.container;
    this.renderItem = opts.renderItem;
    this.onSelect = opts.onSelect || (() => {});
    this.onActivate = opts.onActivate || (() => {});
    this.onContextMenu = opts.onContextMenu || null;
    this.activateOnSingleClick = !!opts.activateOnSingleClick;

    this.items = [];
    this.rows = [];            // 虚拟模式下是稀疏数组：只有渲染出来的下标有元素
    this.selectedIndex = -1;
    this.activeIndex = -1;
    this.id = 'list-' + (++listUid);

    // 虚拟化状态
    this.virtual = false;
    this._from = 0;            // 当前渲染的是 [from, to)
    this._to = 0;
    this._rowH = 0;            // 实测行高
    this._box = null;          // 滚动容器
    this._raf = 0;
    this._spacerTop = document.createElement('div');
    this._spacerBottom = document.createElement('div');
    this._spacerTop.className = this._spacerBottom.className = 'list-spacer';
    this._onScroll = () => {
      if (this._raf) return;
      this._raf = requestAnimationFrame(() => { this._raf = 0; this._renderWindow(); });
    };

    this._bind();
    // 一个容器同一时间只认一个列表。有些地方每次刷新都 new 一个 List（比如队列面板），
    // 旧的没人销毁：以前只是多几个无害的点击监听，虚拟化之后旧列表还会拿过期的数据响应滚动，必须清掉
    if (this.container.__list && this.container.__list !== this) this.container.__list.destroy();
    this.container.__list = this;
    if (typeof ResizeObserver !== 'undefined') {
      // 窗口大小变了（可视高度变了）→ 可视区那一段要重算
      this._ro = new ResizeObserver(() => { if (this.virtual) this._renderWindow(true); });
      this._ro.observe(this.container);
    }
  }

  /** 滚动容器：内容区的 .pane-body，或标了 .list-scroll 的元素（比如底部「队列」面板、抽屉） */
  _findScrollBox() {
    return this.container.closest('.pane-body, .list-scroll');
  }

  /** 行对应的下标：优先用 data-index（虚拟化时 this.rows 里大多是空位） */
  _indexOf(row) {
    const i = Number(row.dataset.index);
    if (Number.isInteger(i) && this.items[i] !== undefined) return i;
    return this.rows.indexOf(row);
  }

  _bind() {
    this.container.classList.add('list');
    this.container.dataset.listId = this.id;

    // 存成实例属性，destroy 时才能解掉（容器会被下一个 List 复用）
    this._hClick = (e) => {
      const row = e.target.closest('.list-item');
      if (!row || !this.container.contains(row)) return;
      // 行内按钮（播放/收藏等）自己处理，不当作选中
      if (e.target.closest('.row-play, .row-fav, .btn-find, .src-filter')) return;
      const idx = this._indexOf(row);
      if (idx < 0) return;
      this.setSelected(idx, { notify: true, scroll: false });
      if (this.activateOnSingleClick) this.activate(idx);
    };
    this._hDbl = (e) => {
      const row = e.target.closest('.list-item');
      if (!row) return;
      if (e.target.closest('.row-play, .row-fav, .btn-find, .src-filter')) return;
      const idx = this._indexOf(row);
      if (idx >= 0) { this.setSelected(idx, { notify: true }); this.activate(idx); }
    };
    this.container.addEventListener('click', this._hClick);
    this.container.addEventListener('dblclick', this._hDbl);

    if (this.onContextMenu) {
      this._hCtx = (e) => {
        const row = e.target.closest('.list-item');
        if (!row) return;
        const idx = this._indexOf(row);
        if (idx < 0) return;
        e.preventDefault();
        this.setSelected(idx, { notify: true });
        this.onContextMenu(this.items[idx], idx, e);
      };
      this.container.addEventListener('contextmenu', this._hCtx);
    }
  }

  /** 整体替换数据并重新渲染 */
  setItems(items) {
    this.items = Array.isArray(items) ? items : [];
    // 只有处在滚动容器里的列表才能虚拟化：否则「下面的行」根本滚不到
    this.virtual = this.items.length > VIRTUAL_MIN && !!this._findScrollBox();
    this.container.classList.toggle('list-virtual', this.virtual);
    this._detachScroll();
    this._clearRows();

    // 新数据：越界就夹住，没有选中就默认选第一行（键盘一进来就能用）
    if (this.selectedIndex >= this.items.length) this.selectedIndex = this.items.length - 1;
    if (this.selectedIndex < 0 && this.items.length) this.selectedIndex = 0;

    if (!this.virtual) {
      this.rows = this.items.map((item, i) => this._makeRow(item, i));
      this._paint();
      return this;
    }

    this.rows = new Array(this.items.length);
    this._rowH = 0;
    this._from = 0;
    this._to = 0;
    this.container.appendChild(this._spacerTop);
    this.container.appendChild(this._spacerBottom);
    this._box = this._findScrollBox();
    this._box.addEventListener('scroll', this._onScroll, { passive: true });
    this._renderWindow(true);
    return this;
  }

  /** 局部刷新（不重建 DOM，保留滚动位置） */
  patch() {
    this._paint();
    return this;
  }

  setSelected(index, { notify = false, scroll = true } = {}) {
    if (!this.items.length) { this.selectedIndex = -1; this._paint(); return this; }
    const i = Math.max(0, Math.min(this.items.length - 1, index));
    this.selectedIndex = i;
    this._paint();
    if (scroll) this.scrollIntoView(i);
    if (notify) this.onSelect(this.items[i], i);
    return this;
  }

  /** 键盘上下移动 */
  move(delta) {
    if (!this.items.length) return this;
    const base = this.selectedIndex < 0 ? 0 : this.selectedIndex;
    return this.setSelected(base + delta, { notify: true });
  }

  /** Enter / 双击 */
  activate(index) {
    const i = index == null ? this.selectedIndex : index;
    if (i < 0 || !this.items[i]) return this;
    this.onActivate(this.items[i], i);
    return this;
  }

  /** 标记「正在播放」的那一行 */
  setActive(index) {
    this.activeIndex = index;
    this._paint();
    return this;
  }

  /** 按条件找行索引（用于把 active 对到当前曲目） */
  indexOf(predicate) {
    return this.items.findIndex(predicate);
  }

  /** 第 index 行的元素（没渲染出来时是 undefined） */
  rowAt(index) {
    return this.rows[index];
  }

  scrollIntoView(index) {
    if (index < 0 || index >= this.items.length) return;
    if (this.virtual) {
      const box = this._box;
      if (!box) return;
      const h = this._rowH || EST_ROW_H;
      const top = index * h;
      const bottom = top + h;
      const st = box.scrollTop;
      const vh = box.clientHeight;
      if (top < st + 4) box.scrollTop = Math.max(0, top - 4);
      else if (bottom > st + vh - 4) box.scrollTop = bottom - (vh - 4);
      this._renderWindow(true);
      return;
    }
    const row = this.rows[index];
    if (!row) return;
    const box = this.container.closest('.pane-body, .list-scroll') || this.container.parentElement;
    if (!box) return;
    const r = row.getBoundingClientRect();
    const b = box.getBoundingClientRect();
    if (r.top < b.top + 4) box.scrollTop -= (b.top + 4 - r.top);
    else if (r.bottom > b.bottom - 4) box.scrollTop += (r.bottom - (b.bottom - 4));
  }

  destroy() {
    this._detachScroll();
    if (this._ro) this._ro.disconnect();
    if (this._raf) cancelAnimationFrame(this._raf);
    // 解掉挂在容器上的监听（容器会被下一个 List 复用，不然越积越多）
    this.container.removeEventListener('click', this._hClick);
    this.container.removeEventListener('dblclick', this._hDbl);
    if (this._hCtx) this.container.removeEventListener('contextmenu', this._hCtx);
    this._clearRows();
    this._spacerTop.remove();
    this._spacerBottom.remove();
    this.items = [];
    this.rows = [];
    if (this.container.__list === this) this.container.__list = null;
  }

  // ---------------------------------------------------------------------------

  _makeRow(item, i) {
    const el = this.renderItem(item, i, this);
    el.classList.add('list-item');
    el.dataset.index = String(i);
    this.container.appendChild(el);
    return el;
  }

  /** 释放一行：行里的 TextBox 各自带 ResizeObserver，不销毁会越积越多 */
  _disposeRow(el) {
    el.querySelectorAll('.text-box').forEach((node) => node.__tb?.destroy?.());
    el.remove();
  }

  _clearRows() {
    this.container.querySelectorAll('.list-item').forEach((el) => this._disposeRow(el));
    this._spacerTop.remove();
    this._spacerBottom.remove();
  }

  _detachScroll() {
    if (this._box) this._box.removeEventListener('scroll', this._onScroll);
    this._box = null;
  }

  /** 渲染 [from, to) 这一段；和当前段相同就不动。已经渲染过的行直接复用，只增删差集 */
  _renderWindow(force = false) {
    const box = this._box;
    const n = this.items.length;
    if (!box || !n) return;

    // 行高：放进去之后才量得到；量到之前用估计值
    if (!this._rowH) {
      for (let i = this._from; i < this._to; i++) {
        const el = this.rows[i];
        if (el) { this._rowH = el.offsetHeight || 0; break; }
      }
    }
    const h = this._rowH || EST_ROW_H;

    const st = box.scrollTop;
    const vh = box.clientHeight || 600;
    let from = Math.max(0, Math.floor(st / h) - OVERSCAN);
    let to = Math.min(n, Math.ceil((st + vh) / h) + OVERSCAN);
    if (to <= from) to = Math.min(n, from + 1);
    const same = from === this._from && to === this._to;
    if (!force && same) return;
    if (!same) {
      // 滚出可视区的行：释放
      for (let i = this._from; i < this._to; i++) {
        if ((i < from || i >= to) && this.rows[i]) { this._disposeRow(this.rows[i]); this.rows[i] = undefined; }
      }
      // 新进可视区的行：创建；然后按顺序把这一段逐个挪到下垫片之前（已在 DOM 里的行只是移动，不重建）
      for (let i = from; i < to; i++) {
        let el = this.rows[i];
        if (!el) {
          el = this.renderItem(this.items[i], i, this);
          el.classList.add('list-item');
          el.dataset.index = String(i);
          this.rows[i] = el;
        }
        this.container.insertBefore(el, this._spacerBottom);
      }
      this._from = from;
      this._to = to;
      if (!this._rowH && this.rows[from]) this._rowH = this.rows[from].offsetHeight || 0;
    }

    // 范围没变也要更新占位高度：行高可能刚量到
    const hh = this._rowH || EST_ROW_H;
    this._spacerTop.style.height = `${this._from * hh}px`;
    this._spacerBottom.style.height = `${Math.max(0, n - this._to) * hh}px`;
    this._paint();
  }

  _paint() {
    // 虚拟模式下 rows 是稀疏数组：只处理渲染出来的行
    this.rows.forEach((el, i) => {
      if (!el) return;
      const selected = i === this.selectedIndex;
      const active = i === this.activeIndex;
      const on = selected || active;
      el.classList.toggle('is-selected', selected);
      el.classList.toggle('is-active', active);
      // 通知行内 TextBox：选中行和播放行的文字自动切换成滚动展示
      el.querySelectorAll('.text-box').forEach((node) => node.__tb?.setSelected(on));
      el.dispatchEvent(new CustomEvent('list-state', { detail: { selected, active, on } }));
    });
  }
}
