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
 */

let listUid = 0;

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
    this.rows = [];
    this.selectedIndex = -1;
    this.activeIndex = -1;
    this.id = 'list-' + (++listUid);

    this._bind();
  }

  _bind() {
    this.container.classList.add('list');
    this.container.dataset.listId = this.id;

    this.container.addEventListener('click', (e) => {
      const row = e.target.closest('.list-item');
      if (!row || !this.container.contains(row)) return;
      // 行内按钮（播放/收藏等）自己处理，不当作选中
      if (e.target.closest('.row-play, .row-fav, .btn-find, .src-filter')) return;
      const idx = this.rows.indexOf(row);
      if (idx < 0) return;
      this.setSelected(idx, { notify: true, scroll: false });
      if (this.activateOnSingleClick) this.activate(idx);
    });

    this.container.addEventListener('dblclick', (e) => {
      const row = e.target.closest('.list-item');
      if (!row) return;
      if (e.target.closest('.row-play, .row-fav, .btn-find, .src-filter')) return;
      const idx = this.rows.indexOf(row);
      if (idx >= 0) { this.setSelected(idx, { notify: true }); this.activate(idx); }
    });

    if (this.onContextMenu) {
      this.container.addEventListener('contextmenu', (e) => {
        const row = e.target.closest('.list-item');
        if (!row) return;
        const idx = this.rows.indexOf(row);
        if (idx < 0) return;
        e.preventDefault();
        this.setSelected(idx, { notify: true });
        this.onContextMenu(this.items[idx], idx, e);
      });
    }
  }

  /** 整体替换数据并重新渲染 */
  setItems(items) {
    this.items = Array.isArray(items) ? items : [];
    this.container.innerHTML = '';
    this.rows = this.items.map((item, i) => {
      const el = this.renderItem(item, i, this);
      el.classList.add('list-item');
      el.dataset.index = String(i);
      this.container.appendChild(el);
      return el;
    });
    // 新数据：越界就夹住，没有选中就默认选第一行（键盘一进来就能用）
    if (this.selectedIndex >= this.items.length) this.selectedIndex = this.items.length - 1;
    if (this.selectedIndex < 0 && this.items.length) this.selectedIndex = 0;
    this._paint();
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

  _paint() {
    this.rows.forEach((el, i) => {
      el.classList.toggle('is-selected', i === this.selectedIndex);
      el.classList.toggle('is-active', i === this.activeIndex);
    });
    // 通知行内 TextBox：选中行和播放行的文字自动切换成滚动展示
    this.rows.forEach((el, i) => {
      const on = i === this.selectedIndex || i === this.activeIndex;
      el.querySelectorAll('.text-box').forEach((node) => node.__tb?.setSelected(on));
      el.dispatchEvent(new CustomEvent('list-state', {
        detail: { selected: i === this.selectedIndex, active: i === this.activeIndex, on },
      }));
    });
  }

  scrollIntoView(index) {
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
    this.container.innerHTML = '';
    this.items = [];
    this.rows = [];
  }
}
