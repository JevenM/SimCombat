/**
 * DockableModules - 右侧态势监视面板内小模块的独立停靠控制器
 * 每个模块支持：标题栏拖拽浮动到主画面上方、浮动/停靠切换、收起/展开、
 * 浮动窗口缩放，以及全部模块“收成一列 / 展开全部”和状态记忆。
 * 仅增强 #rightPanelBody 下带 data-module-id 的 .panel-section，不改变其内部 DOM 与数据绑定。
 */
class DockableModules {
  static STORAGE_KEY = 'simcombat_situation_modules_v1';
  static MIN_WIDTH = 240;
  static MIN_HEIGHT = 140;
  static DEFAULT_WIDTH = 320;
  static DEFAULT_HEIGHT = 380;
  static COLLAPSED_WIDTH = 240;
  static EDGE_MARGIN = 10;

  static clamp(value, min, max) {
    const v = Number(value);
    if (!Number.isFinite(v)) return min;
    return Math.min(Math.max(v, min), Math.max(min, max));
  }

  static normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return {};
    const toNum = (value) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    };
    const out = {};
    for (const [id, state] of Object.entries(raw)) {
      if (!state || typeof state !== 'object') continue;
      out[id] = {
        mode: state.mode === 'floating' ? 'floating' : 'docked',
        collapsed: !!state.collapsed,
        left: toNum(state.left),
        top: toNum(state.top),
        width: toNum(state.width),
        height: toNum(state.height)
      };
    }
    return out;
  }

  static clampFloatPosition(left, top, containerW, containerH, panelW) {
    const maxLeft = Math.max(0, containerW - panelW);
    const maxTop = Math.max(0, containerH - 44);
    return {
      left: Math.round(DockableModules.clamp(left, 0, maxLeft)),
      top: Math.round(DockableModules.clamp(top, 0, maxTop))
    };
  }

  static clampFloatSize(width, height, containerW, containerH) {
    const margin = DockableModules.EDGE_MARGIN;
    const maxW = Math.max(DockableModules.MIN_WIDTH, containerW - margin * 2);
    const maxH = Math.max(DockableModules.MIN_HEIGHT, containerH - margin * 2);
    return {
      width: Math.round(DockableModules.clamp(width ?? DockableModules.DEFAULT_WIDTH, DockableModules.MIN_WIDTH, maxW)),
      height: Math.round(DockableModules.clamp(height ?? DockableModules.DEFAULT_HEIGHT, DockableModules.MIN_HEIGHT, maxH))
    };
  }

  constructor(options = {}) {
    this.panel = options.panel;
    this.body = options.body;
    this.container = options.container;
    this.bounds = options.bounds || options.container;
    if (!this.panel || !this.body || !this.container) {
      throw new Error('DockableModules 需要 panel、body 与 container');
    }
    this.railBtn = options.railBtn || null;
    this.expandBtn = options.expandBtn || null;
    this.storageKey = options.storageKey || DockableModules.STORAGE_KEY;

    this._abort = new AbortController();
    this._modules = [];
    this._drag = null;
    this._resize = null;
    this._saved = DockableModules.normalizeState(this._readStorage());

    this._decorate();
    this._applyAll();
    this._bindToolbar();

    this._onWindowResize = () => {
      for (const mod of this._modules) {
        if (mod.state.mode === 'floating') this._placeFloating(mod);
      }
      this._save();
    };
    window.addEventListener('resize', this._onWindowResize);
  }

  dispose() {
    this._abort?.abort();
    window.removeEventListener('resize', this._onWindowResize);
  }

  // ==================== 对外动作 ====================

  toggleCollapse(mod) {
    mod.state.collapsed = !mod.state.collapsed;
    this._applyModule(mod);
    this._save();
    this._refreshRailMode();
  }

  toggleFloat(mod) {
    if (mod.state.mode === 'floating') this.dockModule(mod);
    else this.floatModule(mod);
  }

  floatModule(mod) {
    const bounds = this._bounds();
    const index = Math.max(0, this._modules.indexOf(mod));
    const dims = DockableModules.clampFloatSize(
      mod.state.width,
      mod.state.height ?? DockableModules.DEFAULT_HEIGHT,
      bounds.width,
      bounds.height
    );
    const width = mod.state.collapsed
      ? Math.min(DockableModules.COLLAPSED_WIDTH, dims.width)
      : dims.width;
    const left = mod.state.left ?? (bounds.left + bounds.width - width - DockableModules.EDGE_MARGIN - (index % 3) * 12);
    const top = mod.state.top ?? (bounds.top + DockableModules.EDGE_MARGIN + (index % 4) * 14);
    const pos = this._clampToBounds(left, top, width);
    mod.state.mode = 'floating';
    mod.state.width = dims.width;
    mod.state.height = dims.height;
    mod.state.left = pos.left;
    mod.state.top = pos.top;
    this._applyModule(mod);
    this._save();
    this._refreshRailMode();
  }

  dockModule(mod) {
    mod.state.mode = 'docked';
    this._applyModule(mod);
    this._save();
    this._refreshRailMode();
  }

  /** 将所有模块停靠回右侧面板并收起为单列摘要 */
  collapseAllToColumn() {
    for (const mod of this._modules) {
      mod.state.mode = 'docked';
      mod.state.collapsed = true;
    }
    this._applyAll();
    this._save();
    this._refreshRailMode();
  }

  /** 展开所有模块内容 */
  expandAll() {
    for (const mod of this._modules) {
      mod.state.collapsed = false;
    }
    this._applyAll();
    this._save();
    this._refreshRailMode();
  }

  // ==================== 初始化与装饰 ====================

  _decorate() {
    const sections = Array.from(this.body.children).filter(el =>
      el.classList?.contains('panel-section') && el.dataset?.moduleId
    );
    const signal = this._abort.signal;

    for (const section of sections) {
      const id = section.dataset.moduleId;
      const h3 = Array.from(section.children).find(el => el.tagName === 'H3');
      if (!h3) continue;

      const header = document.createElement('header');
      header.className = 'module-header';
      header.dataset.moduleHandle = '';

      const titleWrap = document.createElement('div');
      titleWrap.className = 'module-title-wrap';
      const grip = document.createElement('span');
      grip.className = 'module-grip';
      grip.setAttribute('aria-hidden', 'true');
      grip.textContent = '⋮⋮';

      const actions = document.createElement('div');
      actions.className = 'module-actions';
      const floatBtn = document.createElement('button');
      floatBtn.type = 'button';
      floatBtn.className = 'module-btn';
      floatBtn.dataset.action = 'float';
      const collapseBtn = document.createElement('button');
      collapseBtn.type = 'button';
      collapseBtn.className = 'module-btn';
      collapseBtn.dataset.action = 'collapse';
      actions.append(floatBtn, collapseBtn);

      const bodyWrap = document.createElement('div');
      bodyWrap.className = 'module-body';
      while (h3.nextSibling) bodyWrap.appendChild(h3.nextSibling);
      h3.remove();
      titleWrap.append(grip, h3);
      header.append(titleWrap, actions);
      section.append(header, bodyWrap);

      const resize = document.createElement('div');
      resize.className = 'module-resize';
      resize.setAttribute('aria-hidden', 'true');
      section.appendChild(resize);
      section.classList.add('dock-module');

      const anchor = document.createComment(`module:${id}`);
      section.parentNode.insertBefore(anchor, section);

      const saved = this._saved[id] || {};
      const mod = {
        id,
        el: section,
        header,
        body: bodyWrap,
        floatBtn,
        collapseBtn,
        resize,
        anchor,
        state: {
          mode: saved.mode === 'floating' ? 'floating' : 'docked',
          collapsed: !!saved.collapsed,
          left: Number.isFinite(saved.left) ? saved.left : null,
          top: Number.isFinite(saved.top) ? saved.top : null,
          width: Number.isFinite(saved.width) ? saved.width : null,
          height: Number.isFinite(saved.height) ? saved.height : null
        }
      };
      this._modules.push(mod);
      this._bindModule(mod, signal);
    }
  }

  _bindToolbar() {
    const signal = this._abort.signal;
    this.railBtn?.addEventListener('click', () => this.collapseAllToColumn(), { signal });
    this.expandBtn?.addEventListener('click', () => this.expandAll(), { signal });
  }

  _bindModule(mod, signal) {
    mod.floatBtn.addEventListener('click', () => this.toggleFloat(mod), { signal });
    mod.collapseBtn.addEventListener('click', () => this.toggleCollapse(mod), { signal });
    mod.header.addEventListener('dblclick', (e) => {
      if (e.target.closest?.('button')) return;
      this.toggleFloat(mod);
    }, { signal });

    mod.header.addEventListener('pointerdown', (e) => this._onDragStart(mod, e), { signal });
    mod.header.addEventListener('pointermove', (e) => this._onDragMove(mod, e), { signal });
    mod.header.addEventListener('pointerup', (e) => this._onDragEnd(mod, e), { signal });
    mod.header.addEventListener('pointercancel', (e) => this._onDragEnd(mod, e), { signal });

    mod.resize.addEventListener('pointerdown', (e) => this._onResizeStart(mod, e), { signal });
    mod.resize.addEventListener('pointermove', (e) => this._onResizeMove(mod, e), { signal });
    mod.resize.addEventListener('pointerup', (e) => this._onResizeEnd(mod, e), { signal });
    mod.resize.addEventListener('pointercancel', (e) => this._onResizeEnd(mod, e), { signal });
    mod.resize.addEventListener('dblclick', () => this._resetFloatSize(mod), { signal });
  }

  // ==================== 布局与状态 ====================

  _bounds() {
    const containerRect = this.container.getBoundingClientRect();
    const boundsRect = this.bounds.getBoundingClientRect();
    const width = boundsRect.width || this.bounds.clientWidth;
    const height = boundsRect.height || this.bounds.clientHeight;
    if (!width || !height) {
      return { left: 0, top: 0, width: containerRect.width, height: containerRect.height };
    }
    return {
      left: boundsRect.left - containerRect.left,
      top: boundsRect.top - containerRect.top,
      width,
      height
    };
  }

  _clampToBounds(left, top, panelWidth) {
    const bounds = this._bounds();
    const pos = DockableModules.clampFloatPosition(
      left - bounds.left,
      top - bounds.top,
      bounds.width,
      bounds.height,
      panelWidth
    );
    return { left: pos.left + bounds.left, top: pos.top + bounds.top };
  }

  _applyAll() {
    for (const mod of this._modules) this._applyModule(mod);
    this._refreshRailMode();
  }

  _applyModule(mod) {
    const floating = mod.state.mode === 'floating';
    mod.el.classList.toggle('is-floating', floating);
    mod.el.classList.toggle('is-collapsed', mod.state.collapsed);

    if (floating) {
      if (mod.el.parentNode !== this.container) this.container.appendChild(mod.el);
      this._placeFloating(mod);
    } else {
      if (mod.el.parentNode !== this.body) this.body.insertBefore(mod.el, mod.anchor);
      mod.el.style.left = '';
      mod.el.style.top = '';
      mod.el.style.width = '';
      mod.el.style.height = '';
    }

    mod.floatBtn.textContent = floating ? '停靠' : '浮动';
    mod.floatBtn.title = floating ? '停靠回右侧面板' : '浮动到主画面上方';
    mod.floatBtn.setAttribute('aria-pressed', String(floating));
    mod.collapseBtn.textContent = mod.state.collapsed ? '展开' : '收起';
    mod.collapseBtn.title = mod.state.collapsed ? '展开模块内容' : '收起模块内容';
    mod.collapseBtn.setAttribute('aria-expanded', String(!mod.state.collapsed));
    mod.resize.hidden = !(floating && !mod.state.collapsed);
  }

  _placeFloating(mod) {
    const bounds = this._bounds();
    const dims = DockableModules.clampFloatSize(
      mod.state.width,
      mod.state.height ?? DockableModules.DEFAULT_HEIGHT,
      bounds.width,
      bounds.height
    );
    const width = mod.state.collapsed
      ? Math.min(DockableModules.COLLAPSED_WIDTH, dims.width)
      : dims.width;
    const pos = this._clampToBounds(
      mod.state.left ?? (bounds.left + bounds.width - width - DockableModules.EDGE_MARGIN),
      mod.state.top ?? (bounds.top + DockableModules.EDGE_MARGIN),
      width
    );
    mod.state.width = dims.width;
    mod.state.height = dims.height;
    mod.state.left = pos.left;
    mod.state.top = pos.top;
    mod.el.style.left = `${pos.left}px`;
    mod.el.style.top = `${pos.top}px`;
    mod.el.style.width = `${width}px`;
    mod.el.style.height = mod.state.collapsed ? 'auto' : `${dims.height}px`;
  }

  _refreshRailMode() {
    const allColumn = this._modules.length > 0 && this._modules.every(mod =>
      mod.state.mode === 'docked' && mod.state.collapsed
    );
    this.body.classList.toggle('is-rail', allColumn);
    if (this.railBtn) {
      this.railBtn.classList.toggle('is-active', allColumn);
      this.railBtn.setAttribute('aria-pressed', String(allColumn));
    }
  }

  _readStorage() {
    try {
      const raw = localStorage.getItem(this.storageKey);
      return raw ? JSON.parse(raw) : null;
    } catch (err) {
      return null;
    }
  }

  _save() {
    try {
      const data = {};
      for (const mod of this._modules) data[mod.id] = mod.state;
      localStorage.setItem(this.storageKey, JSON.stringify(data));
    } catch (err) {
      // 存储不可用时忽略持久化失败
    }
  }

  // ==================== 拖拽 ====================

  _onDragStart(mod, e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest?.('button')) return;
    const panelRect = mod.el.getBoundingClientRect();
    this._drag = {
      id: mod.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      grabX: e.clientX - panelRect.left,
      grabY: e.clientY - panelRect.top,
      startLeft: mod.state.left ?? 0,
      startTop: mod.state.top ?? 0,
      moved: false
    };
    mod.header.setPointerCapture?.(e.pointerId);
  }

  _onDragMove(mod, e) {
    const drag = this._drag;
    if (!drag || drag.id !== mod.id || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      if (mod.state.mode !== 'floating') {
        const containerRect = this.container.getBoundingClientRect();
        const bounds = this._bounds();
        const dims = DockableModules.clampFloatSize(
          mod.state.width,
          mod.state.height ?? DockableModules.DEFAULT_HEIGHT,
          bounds.width,
          bounds.height
        );
        const width = mod.state.collapsed
          ? Math.min(DockableModules.COLLAPSED_WIDTH, dims.width)
          : dims.width;
        const pos = this._clampToBounds(
          e.clientX - containerRect.left - drag.grabX,
          e.clientY - containerRect.top - drag.grabY,
          width
        );
        mod.state.mode = 'floating';
        mod.state.width = dims.width;
        mod.state.height = dims.height;
        mod.state.left = pos.left;
        mod.state.top = pos.top;
        this._applyModule(mod);
        this._refreshRailMode();
        drag.startX = e.clientX;
        drag.startY = e.clientY;
        drag.startLeft = pos.left;
        drag.startTop = pos.top;
      }
      return;
    }

    if (mod.state.mode !== 'floating') return;
    const width = mod.state.collapsed
      ? Math.min(DockableModules.COLLAPSED_WIDTH, mod.state.width || DockableModules.DEFAULT_WIDTH)
      : (mod.state.width || DockableModules.DEFAULT_WIDTH);
    const pos = this._clampToBounds(drag.startLeft + dx, drag.startTop + dy, width);
    mod.state.left = pos.left;
    mod.state.top = pos.top;
    mod.el.style.left = `${pos.left}px`;
    mod.el.style.top = `${pos.top}px`;
  }

  _onDragEnd(mod, e) {
    if (!this._drag || this._drag.id !== mod.id || e.pointerId !== this._drag.pointerId) return;
    const moved = this._drag.moved;
    this._drag = null;
    try {
      if (mod.header.hasPointerCapture?.(e.pointerId)) mod.header.releasePointerCapture(e.pointerId);
    } catch (err) { /* 指针已释放 */ }
    if (moved) this._save();
  }

  // ==================== 缩放 ====================

  _onResizeStart(mod, e) {
    if (mod.state.mode !== 'floating' || mod.state.collapsed) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = mod.el.getBoundingClientRect();
    this._resize = {
      id: mod.id,
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startW: rect.width,
      startH: rect.height
    };
    mod.resize.setPointerCapture?.(e.pointerId);
  }

  _onResizeMove(mod, e) {
    const resize = this._resize;
    if (!resize || resize.id !== mod.id || e.pointerId !== resize.pointerId) return;
    const bounds = this._bounds();
    const left = mod.state.left ?? bounds.left;
    const top = mod.state.top ?? bounds.top;
    const maxW = Math.max(DockableModules.MIN_WIDTH, bounds.left + bounds.width - left);
    const maxH = Math.max(DockableModules.MIN_HEIGHT, bounds.top + bounds.height - top);
    const width = DockableModules.clamp(resize.startW + (e.clientX - resize.startX), DockableModules.MIN_WIDTH, maxW);
    const height = DockableModules.clamp(resize.startH + (e.clientY - resize.startY), DockableModules.MIN_HEIGHT, maxH);
    mod.state.width = Math.round(width);
    mod.state.height = Math.round(height);
    mod.el.style.width = `${mod.state.width}px`;
    mod.el.style.height = `${mod.state.height}px`;
  }

  _onResizeEnd(mod, e) {
    if (!this._resize || this._resize.id !== mod.id || e.pointerId !== this._resize.pointerId) return;
    this._resize = null;
    try {
      if (mod.resize.hasPointerCapture?.(e.pointerId)) mod.resize.releasePointerCapture(e.pointerId);
    } catch (err) { /* 指针已释放 */ }
    this._save();
  }

  _resetFloatSize(mod) {
    if (mod.state.mode !== 'floating') return;
    const bounds = this._bounds();
    mod.state.width = DockableModules.DEFAULT_WIDTH;
    mod.state.height = DockableModules.DEFAULT_HEIGHT;
    mod.state.left = mod.state.left ?? bounds.left;
    mod.state.top = mod.state.top ?? bounds.top;
    this._placeFloating(mod);
    this._save();
  }
}

if (typeof window !== 'undefined') {
  window.DockableModules = DockableModules;
}
