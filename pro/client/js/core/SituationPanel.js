/**
 * SituationPanel - 右侧态势监视面板控制器
 * 职责：固定实时摘要镜像、拖拽浮动到主画面上方、收起/展开、缩放、停靠复位与布局记忆。
 * 只操作 #rightPanel 及其内部节点，不依赖具体统计渲染逻辑。
 */
class SituationPanel {
  static STORAGE_KEY = 'simcombat_situation_panel_v1';
  static MIN_WIDTH = 280;
  static MIN_HEIGHT = 200;
  static DEFAULT_WIDTH = 360;
  static DEFAULT_HEIGHT = 560;
  static EDGE_MARGIN = 12;

  static clamp(value, min, max) {
    const v = Number(value);
    if (!Number.isFinite(v)) return min;
    return Math.min(Math.max(v, min), Math.max(min, max));
  }

  static normalizeState(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const toNum = (value) => {
      const n = Number(value);
      return Number.isFinite(n) ? n : null;
    };
    return {
      mode: raw.mode === 'floating' ? 'floating' : 'docked',
      minimized: !!raw.minimized,
      railCollapsed: !!raw.railCollapsed,
      left: toNum(raw.left),
      top: toNum(raw.top),
      width: toNum(raw.width),
      height: toNum(raw.height)
    };
  }

  static clampFloatPosition(left, top, containerW, containerH, panelW) {
    const maxLeft = Math.max(0, containerW - panelW);
    // 纵向至少保留标题栏可见（44px），避免面板被拖出容器无法找回
    const maxTop = Math.max(0, containerH - 44);
    return {
      left: Math.round(SituationPanel.clamp(left, 0, maxLeft)),
      top: Math.round(SituationPanel.clamp(top, 0, maxTop))
    };
  }

  static clampFloatSize(width, height, containerW, containerH) {
    const margin = SituationPanel.EDGE_MARGIN;
    const maxW = Math.max(SituationPanel.MIN_WIDTH, containerW - margin * 2);
    const maxH = Math.max(SituationPanel.MIN_HEIGHT, containerH - margin * 2);
    return {
      width: Math.round(SituationPanel.clamp(width ?? SituationPanel.DEFAULT_WIDTH, SituationPanel.MIN_WIDTH, maxW)),
      height: Math.round(SituationPanel.clamp(height ?? SituationPanel.DEFAULT_HEIGHT, SituationPanel.MIN_HEIGHT, maxH))
    };
  }

  constructor(options = {}) {
    this.panel = options.panel;
    this.container = options.container;
    this.handle = options.handle;
    if (!this.panel || !this.container || !this.handle) {
      throw new Error('SituationPanel 需要 panel、container 与 handle');
    }
    // 浮动范围限制在主画面（.viewer-container）内，避免遮挡左侧配置栏
    this.bounds = options.bounds || options.container;
    this.body = options.body || null;
    this.floatBtn = options.floatBtn || null;
    this.minimizeBtn = options.minimizeBtn || null;
    this.resizeHandle = options.resizeHandle || null;
    this.railToggle = options.railToggle || null;
    this.storageKey = options.storageKey || SituationPanel.STORAGE_KEY;
    this.onLayoutChange = typeof options.onLayoutChange === 'function' ? options.onLayoutChange : null;

    this.state = SituationPanel.normalizeState(this._readStorage()) || {
      mode: 'docked',
      minimized: false,
      railCollapsed: false,
      left: null,
      top: null,
      width: null,
      height: null
    };
    this._drag = null;
    this._resize = null;
    this._livePairs = [];
    this._observer = null;
    this._statusDot = null;
    this._abort = new AbortController();

    this._bind();
    this._apply();
    this._bindLiveMirror();

    this._onWindowResize = () => this._handleViewportResize();
    window.addEventListener('resize', this._onWindowResize);
  }

  // ==================== 对外动作 ====================

  toggleFloat() {
    if (this.state.mode === 'floating') this.dock();
    else this.float();
  }

  float() {
    const bounds = this._bounds();
    const dims = SituationPanel.clampFloatSize(this.state.width, this._containerDefaultHeight(bounds), bounds.width, bounds.height);
    this.state.mode = 'floating';
    this.state.railCollapsed = false;
    this.state.width = dims.width;
    this.state.height = dims.height;
    this.state.left = bounds.left + bounds.width - dims.width - SituationPanel.EDGE_MARGIN;
    this.state.top = bounds.top + SituationPanel.EDGE_MARGIN;
    this.panel.classList.remove('collapsed');
    this._placeFloating();
    this._apply();
    this._save();
    this._emitLayoutChange();
  }

  dock() {
    this.state.mode = 'docked';
    this.state.railCollapsed = false;
    this._apply();
    this._save();
    this._emitLayoutChange();
  }

  toggleMinimize() {
    this.state.minimized = !this.state.minimized;
    this._apply();
    this._save();
    this._emitLayoutChange();
  }

  dispose() {
    this._abort?.abort();
    this._observer?.disconnect();
    window.removeEventListener('resize', this._onWindowResize);
  }

  // ==================== 内部状态与布局 ====================

  _containerDefaultHeight(size) {
    return Math.min(
      SituationPanel.DEFAULT_HEIGHT,
      Math.max(SituationPanel.MIN_HEIGHT, size.height - SituationPanel.EDGE_MARGIN * 2)
    );
  }

  _containerSize() {
    const rect = this.container.getBoundingClientRect();
    return {
      width: rect.width || this.container.clientWidth || window.innerWidth,
      height: rect.height || this.container.clientHeight || window.innerHeight
    };
  }

  /** 主画面相对容器的可用浮动区域 */
  _bounds() {
    const containerRect = this.container.getBoundingClientRect();
    const boundsRect = this.bounds.getBoundingClientRect();
    const width = boundsRect.width || this.bounds.clientWidth;
    const height = boundsRect.height || this.bounds.clientHeight;
    if (!width || !height) return { left: 0, top: 0, width: containerRect.width, height: containerRect.height };
    return {
      left: boundsRect.left - containerRect.left,
      top: boundsRect.top - containerRect.top,
      width,
      height
    };
  }

  _clampToBounds(left, top, panelWidth) {
    const bounds = this._bounds();
    const pos = SituationPanel.clampFloatPosition(
      left - bounds.left,
      top - bounds.top,
      bounds.width,
      bounds.height,
      panelWidth
    );
    return { left: pos.left + bounds.left, top: pos.top + bounds.top };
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
      localStorage.setItem(this.storageKey, JSON.stringify(this.state));
    } catch (err) {
      // 隐私模式或存储受限时忽略持久化失败
    }
  }

  _emitLayoutChange() {
    if (!this.onLayoutChange) return;
    setTimeout(() => this.onLayoutChange(), 260);
  }

  _apply() {
    const floating = this.state.mode === 'floating';
    this.panel.classList.toggle('is-floating', floating);
    this.panel.classList.toggle('is-minimized', this.state.minimized);
    this.container.classList.toggle('is-right-floating', floating);
    // 停靠态收起时也脱离文档流，只保留右上角摘要卡片，避免留下空白列
    this.container.classList.toggle('is-right-overlay', floating || this.state.minimized);

    if (floating) {
      this._placeFloating();
    } else {
      this.panel.style.left = '';
      this.panel.style.top = '';
      this.panel.style.width = '';
      this.panel.style.height = '';
      this.panel.classList.toggle('collapsed', this.state.railCollapsed);
    }

    if (this.floatBtn) {
      this.floatBtn.textContent = floating ? '停靠' : '浮动';
      this.floatBtn.title = floating ? '停靠回右侧' : '浮动到主画面上方';
      this.floatBtn.setAttribute('aria-pressed', String(floating));
    }
    if (this.minimizeBtn) {
      this.minimizeBtn.textContent = this.state.minimized ? '展开' : '收起';
      this.minimizeBtn.title = this.state.minimized ? '展开面板内容' : '收起面板内容';
      this.minimizeBtn.setAttribute('aria-expanded', String(!this.state.minimized));
    }
    if (this.resizeHandle) {
      this.resizeHandle.hidden = !(floating && !this.state.minimized);
    }
    this._syncRailToggle();
  }

  _placeFloating() {
    const bounds = this._bounds();
    const dims = SituationPanel.clampFloatSize(this.state.width, this.state.height, bounds.width, bounds.height);
    const pos = this._clampToBounds(
      this.state.left ?? (bounds.left + bounds.width - dims.width - SituationPanel.EDGE_MARGIN),
      this.state.top ?? (bounds.top + SituationPanel.EDGE_MARGIN),
      dims.width
    );
    this.state.width = dims.width;
    this.state.height = dims.height;
    this.state.left = pos.left;
    this.state.top = pos.top;
    this.panel.style.left = `${pos.left}px`;
    this.panel.style.top = `${pos.top}px`;
    this.panel.style.width = `${dims.width}px`;
    this.panel.style.height = this.state.minimized ? 'auto' : `${dims.height}px`;
  }

  _syncRailToggle() {
    if (!this.railToggle) return;
    const floating = this.state.mode === 'floating';
    const collapsed = !floating && this.state.railCollapsed;
    this.railToggle.classList.toggle('collapsed', collapsed);
    this.railToggle.textContent = collapsed ? '◀' : '▶';
    this.railToggle.title = floating ? '停靠右侧面板' : (collapsed ? '展开右侧面板' : '收起右侧面板');
    this.railToggle.setAttribute('aria-expanded', String(!collapsed));
  }

  _handleViewportResize() {
    if (this.state.mode !== 'floating') return;
    this._placeFloating();
    this._save();
  }

  // ==================== 事件绑定 ====================

  _bind() {
    const signal = this._abort.signal;

    this.floatBtn?.addEventListener('click', () => this.toggleFloat(), { signal });
    this.minimizeBtn?.addEventListener('click', () => this.toggleMinimize(), { signal });
    this.railToggle?.addEventListener('click', () => this._toggleRail(), { signal });

    this.handle.addEventListener('pointerdown', (e) => this._onDragStart(e), { signal });
    this.handle.addEventListener('pointermove', (e) => this._onDragMove(e), { signal });
    this.handle.addEventListener('pointerup', (e) => this._onDragEnd(e), { signal });
    this.handle.addEventListener('pointercancel', (e) => this._onDragEnd(e), { signal });
    this.handle.addEventListener('dblclick', (e) => {
      if (e.target.closest?.('button')) return;
      this.toggleFloat();
    }, { signal });

    if (this.resizeHandle) {
      this.resizeHandle.addEventListener('pointerdown', (e) => this._onResizeStart(e), { signal });
      this.resizeHandle.addEventListener('pointermove', (e) => this._onResizeMove(e), { signal });
      this.resizeHandle.addEventListener('pointerup', (e) => this._onResizeEnd(e), { signal });
      this.resizeHandle.addEventListener('pointercancel', (e) => this._onResizeEnd(e), { signal });
      this.resizeHandle.addEventListener('dblclick', () => this._resetFloatSize(), { signal });
    }
  }

  _toggleRail() {
    if (this.state.mode === 'floating') {
      this.dock();
      return;
    }
    this.state.railCollapsed = !this.state.railCollapsed;
    this.panel.classList.toggle('collapsed', this.state.railCollapsed);
    this._syncRailToggle();
    this._save();
    this._emitLayoutChange();
  }

  _onDragStart(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (e.target.closest?.('button')) return;
    const headerRect = this.handle.getBoundingClientRect();
    const panelRect = this.panel.getBoundingClientRect();
    this._drag = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      grabX: e.clientX - panelRect.left,
      grabY: e.clientY - headerRect.top,
      startLeft: this.state.left ?? 0,
      startTop: this.state.top ?? 0,
      moved: false
    };
    this.handle.setPointerCapture?.(e.pointerId);
  }

  _onDragMove(e) {
    const drag = this._drag;
    if (!drag || e.pointerId !== drag.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;

    if (!drag.moved) {
      if (Math.hypot(dx, dy) < 5) return;
      drag.moved = true;
      if (this.state.mode !== 'floating') {
        // 首次拖动即脱离右侧停靠，跟随指针进入主画面
        const containerRect = this.container.getBoundingClientRect();
        const bounds = this._bounds();
        const dims = SituationPanel.clampFloatSize(
          this.state.width || SituationPanel.DEFAULT_WIDTH,
          this.state.height || this._containerDefaultHeight(bounds),
          bounds.width,
          bounds.height
        );
        const left = e.clientX - containerRect.left - drag.grabX;
        const top = e.clientY - containerRect.top - drag.grabY;
        const pos = this._clampToBounds(left, top, dims.width);
        this.state.mode = 'floating';
        this.state.railCollapsed = false;
        this.state.width = dims.width;
        this.state.height = dims.height;
        this.state.left = pos.left;
        this.state.top = pos.top;
        this.panel.classList.remove('collapsed');
        this._apply();
        drag.startX = e.clientX;
        drag.startY = e.clientY;
        drag.startLeft = pos.left;
        drag.startTop = pos.top;
      }
      return;
    }

    if (this.state.mode !== 'floating') return;
    const pos = this._clampToBounds(
      drag.startLeft + dx,
      drag.startTop + dy,
      this.state.width || SituationPanel.DEFAULT_WIDTH
    );
    this.state.left = pos.left;
    this.state.top = pos.top;
    this.panel.style.left = `${pos.left}px`;
    this.panel.style.top = `${pos.top}px`;
  }

  _onDragEnd(e) {
    if (!this._drag || e.pointerId !== this._drag.pointerId) return;
    const moved = this._drag.moved;
    this._drag = null;
    try {
      if (this.handle.hasPointerCapture?.(e.pointerId)) this.handle.releasePointerCapture(e.pointerId);
    } catch (err) { /* 指针已释放 */ }
    if (moved && this.state.mode === 'floating') this._save();
  }

  _onResizeStart(e) {
    if (this.state.mode !== 'floating' || this.state.minimized) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = this.panel.getBoundingClientRect();
    this._resize = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startW: rect.width,
      startH: rect.height
    };
    this.resizeHandle.setPointerCapture?.(e.pointerId);
  }

  _onResizeMove(e) {
    const resize = this._resize;
    if (!resize || e.pointerId !== resize.pointerId) return;
    const bounds = this._bounds();
    const left = this.state.left ?? bounds.left;
    const top = this.state.top ?? bounds.top;
    const maxW = Math.max(SituationPanel.MIN_WIDTH, bounds.left + bounds.width - left);
    const maxH = Math.max(SituationPanel.MIN_HEIGHT, bounds.top + bounds.height - top);
    const width = SituationPanel.clamp(resize.startW + (e.clientX - resize.startX), SituationPanel.MIN_WIDTH, maxW);
    const height = SituationPanel.clamp(resize.startH + (e.clientY - resize.startY), SituationPanel.MIN_HEIGHT, maxH);
    this.state.width = Math.round(width);
    this.state.height = Math.round(height);
    this.panel.style.width = `${this.state.width}px`;
    this.panel.style.height = `${this.state.height}px`;
  }

  _onResizeEnd(e) {
    if (!this._resize || e.pointerId !== this._resize.pointerId) return;
    this._resize = null;
    try {
      if (this.resizeHandle.hasPointerCapture?.(e.pointerId)) this.resizeHandle.releasePointerCapture(e.pointerId);
    } catch (err) { /* 指针已释放 */ }
    this._save();
  }

  _resetFloatSize() {
    if (this.state.mode !== 'floating') return;
    const bounds = this._bounds();
    this.state.width = Math.min(SituationPanel.DEFAULT_WIDTH, Math.max(SituationPanel.MIN_WIDTH, bounds.width - 24));
    this.state.height = this._containerDefaultHeight(bounds);
    this._placeFloating();
    this._save();
  }

  // ==================== 固定实时摘要镜像 ====================

  _bindLiveMirror() {
    const pairs = [
      { source: 'statusText', target: 'rpStatus', status: true },
      { source: 'engagementCount', target: 'rpEngagements' },
      { source: 'redCasualties', target: 'rpRedLoss' },
      { source: 'blueCasualties', target: 'rpBlueLoss' }
    ];
    this._livePairs = [];
    for (const pair of pairs) {
      const source = document.getElementById(pair.source);
      const target = document.getElementById(pair.target);
      if (source && target) this._livePairs.push({ ...pair, source, target });
    }
    this._statusDot = document.getElementById('rpStatusDot');
    this._syncLive();

    if (typeof MutationObserver === 'undefined' || this._livePairs.length === 0) return;
    this._observer = new MutationObserver(() => this._syncLive());
    for (const pair of this._livePairs) {
      const opts = { childList: true, characterData: true, subtree: true };
      if (pair.status) {
        opts.attributes = true;
        opts.attributeFilter = ['class'];
      }
      this._observer.observe(pair.source, opts);
    }
  }

  _syncLive() {
    for (const pair of this._livePairs) {
      const text = (pair.source.textContent || '').trim();
      if (pair.target.textContent !== text) pair.target.textContent = text;
      if (pair.status && this._statusDot) {
        const cls = String(pair.source.className || '');
        const running = cls.includes('running') || /进行中|推演中|回放中/.test(text);
        this._statusDot.classList.toggle('active', running);
      }
    }
  }
}

if (typeof window !== 'undefined') {
  window.SituationPanel = SituationPanel;
}
