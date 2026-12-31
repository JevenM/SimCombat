/**
 * TerrainLegend - 画布上的地形色块图例
 * 根据当前地形数据只列出实际出现的色块，并随 2D/3D 视图、地形预设与 3D 着色模式自动更新。
 * 纯数据模型（buildLegendModel）与 DOM 渲染分离，便于单元测试。
 */
class TerrainLegend {
  static STORAGE_KEY = 'simcombat_terrain_legend_collapsed';

  static _styler() {
    return typeof TerrainStyler !== 'undefined' ? TerrainStyler : null;
  }

  /** 统计当前地形中实际出现的类型及其占比（按类型 id 排序） */
  static computeTypeSummary(terrainData) {
    const types = terrainData?.terrainType;
    const styler = TerrainLegend._styler();
    if (!types || typeof types.length !== 'number' || !styler) return [];

    const counts = new Map();
    let total = 0;
    for (let i = 0; i < types.length; i++) {
      const t = types[i];
      if (!Number.isInteger(t)) continue;
      counts.set(t, (counts.get(t) || 0) + 1);
      total++;
    }
    return (styler.TERRAIN_TYPES || [])
      .filter(meta => (counts.get(meta.id) || 0) > 0)
      .map(meta => ({
        ...meta,
        percent: Math.round((counts.get(meta.id) / Math.max(1, total)) * 100)
      }));
  }

  static _elevationModel(terrainData) {
    const styler = TerrainLegend._styler();
    const elevation = terrainData?.elevation;
    if (!styler || !elevation || !elevation.length) {
      return { kind: 'elevation', title: '地形图例 · 高程分层', rows: [] };
    }
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < elevation.length; i++) {
      const v = Number(elevation[i]) || 0;
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) {
      return { kind: 'elevation', title: '地形图例 · 高程分层', rows: [] };
    }
    const stops = [
      { t: 0, label: '低洼', meaning: '最低高程' },
      { t: 0.25, label: '较低', meaning: '向高地过渡' },
      { t: 0.5, label: '中等', meaning: '中等高程' },
      { t: 0.75, label: '较高', meaning: '山坡地带' },
      { t: 1, label: '高脊', meaning: '最高高程' }
    ];
    return {
      kind: 'elevation',
      title: '地形图例 · 高程分层',
      rows: stops.map(stop => ({
        name: `${stop.label} · ${Math.round(min + (max - min) * stop.t)}m`,
        meaning: stop.meaning,
        color: styler.rgbToHex(styler._elevationRamp(stop.t))
      }))
    };
  }

  static _slopeModel() {
    const styler = TerrainLegend._styler();
    if (!styler) return { kind: 'slope', title: '地形图例 · 坡度着色', rows: [] };
    const samples = [
      { deg: 5, name: '0–10° 平缓', meaning: '机动顺畅' },
      { deg: 15, name: '10–20° 缓坡', meaning: '略有减速' },
      { deg: 25, name: '20–30° 陡坡', meaning: '通行受限' },
      { deg: 35, name: '>30° 险坡', meaning: '难以通行' }
    ];
    return {
      kind: 'slope',
      title: '地形图例 · 坡度着色',
      rows: samples.map(s => ({
        name: s.name,
        meaning: s.meaning,
        color: styler.rgbToHex(styler._slopeColor(s.deg))
      }))
    };
  }

  /**
   * 构建图例数据模型
   * @param {Object} terrainData - 服务端下发的地形数据
   * @param {Object} options - { viewMode: 'map2d'|'3d'|'split', styleMode: 'type'|'elevation'|'slope' }
   */
  static buildLegendModel(terrainData, options = {}) {
    const viewMode = options.viewMode || 'map2d';
    const styleMode = options.styleMode || 'type';
    const is3D = viewMode === '3d';

    if (is3D && styleMode === 'elevation') return TerrainLegend._elevationModel(terrainData);
    if (is3D && styleMode === 'slope') return TerrainLegend._slopeModel();

    const styler = TerrainLegend._styler();
    const summary = TerrainLegend.computeTypeSummary(terrainData);
    const rows = summary.map(item => {
      let color = item.color;
      if (is3D && styler?.TYPE_PALETTE?.[item.id]) {
        color = styler.rgbToHex(styler.TYPE_PALETTE[item.id]);
      }
      return {
        id: item.id,
        name: item.name,
        meaning: item.meaning,
        percent: item.percent,
        color
      };
    });
    return {
      kind: 'types',
      title: is3D ? '地形图例 · 3D 地形类型' : '地形图例 · 当前地形',
      rows
    };
  }

  constructor(options = {}) {
    this.root = options.root || (typeof document !== 'undefined' ? document.getElementById('terrainLegend') : null);
    this.titleEl = options.titleEl || (typeof document !== 'undefined' ? document.getElementById('terrainLegendTitle') : null);
    this.bodyEl = options.bodyEl || (typeof document !== 'undefined' ? document.getElementById('terrainLegendBody') : null);
    this.toggleBtn = options.toggleBtn || (typeof document !== 'undefined' ? document.getElementById('terrainLegendToggle') : null);
    this.storageKey = options.storageKey || TerrainLegend.STORAGE_KEY;
    this.terrainData = null;
    this.visible = false;
    this.viewMode = 'map2d';
    this.styleMode = 'type';
    this.collapsed = this._readCollapsed();
    this._onToggle = () => this.toggleCollapsed();
    this.toggleBtn?.addEventListener('click', this._onToggle);
    this._syncCollapsed();
    this.render();
  }

  dispose() {
    this.toggleBtn?.removeEventListener('click', this._onToggle);
  }

  setTerrain(terrainData) {
    this.terrainData = terrainData || null;
    this.render();
  }

  setVisible(visible) {
    this.visible = !!visible;
    this.render();
  }

  setView({ viewMode, styleMode } = {}) {
    const nextView = viewMode || this.viewMode;
    const nextStyle = styleMode || this.styleMode;
    if (nextView === this.viewMode && nextStyle === this.styleMode) return;
    this.viewMode = nextView;
    this.styleMode = nextStyle;
    this.render();
  }

  getModel() {
    return TerrainLegend.buildLegendModel(this.terrainData, {
      viewMode: this.viewMode,
      styleMode: this.styleMode
    });
  }

  toggleCollapsed() {
    this.collapsed = !this.collapsed;
    this._writeCollapsed();
    this._syncCollapsed();
  }

  render() {
    if (!this.root) return;
    const model = this.getModel();
    if (this.titleEl) this.titleEl.textContent = model.title;
    if (this.bodyEl) {
      if (model.rows.length === 0) {
        this.bodyEl.innerHTML = '<div class="terrain-legend-empty">暂无地形色块</div>';
      } else {
        this.bodyEl.innerHTML = model.rows.map(row => {
          const percent = Number.isFinite(row.percent)
            ? `<span class="terrain-legend-percent">${row.percent === 0 ? '&lt;1%' : `${row.percent}%`}</span>`
            : '';
          return `
            <div class="terrain-legend-item" title="${row.name}：${row.meaning}">
              <i class="terrain-legend-swatch" style="background:${row.color}"></i>
              <span class="terrain-legend-text">
                <span class="terrain-legend-name">${row.name}</span>
                <span class="terrain-legend-meaning">${row.meaning}</span>
              </span>
              ${percent}
            </div>`;
        }).join('');
      }
    }
    this.root.hidden = !(this.visible && model.rows.length > 0);
  }

  _syncCollapsed() {
    this.root?.classList.toggle('is-collapsed', this.collapsed);
    if (this.toggleBtn) {
      this.toggleBtn.textContent = this.collapsed ? '展开' : '收起';
      this.toggleBtn.setAttribute('aria-expanded', String(!this.collapsed));
      this.toggleBtn.title = this.collapsed ? '展开地形图例' : '收起地形图例';
    }
  }

  _readCollapsed() {
    try {
      return typeof localStorage !== 'undefined' && localStorage.getItem(this.storageKey) === '1';
    } catch (err) {
      return false;
    }
  }

  _writeCollapsed() {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(this.storageKey, this.collapsed ? '1' : '0');
      }
    } catch (err) {
      // 存储不可用时忽略
    }
  }
}

if (typeof window !== 'undefined') {
  window.TerrainLegend = TerrainLegend;
}
