/**
 * 按明暗系数调整十六进制颜色，用于叠加高程起伏
 */
function shadeColor(hex, factor) {
  if (typeof hex !== 'string' || !hex.startsWith('#')) return hex;
  const num = parseInt(hex.slice(1), 16);
  const r = Math.min(255, Math.round(((num >> 16) & 255) * factor));
  const g = Math.min(255, Math.round(((num >> 8) & 255) * factor));
  const b = Math.min(255, Math.round((num & 255) * factor));
  return `rgb(${r},${g},${b})`;
}

/**
 * Map2D - Leaflet 2D地图视图
 */
class Map2D {
  // 无演习区域时使用的默认仿真范围（约 10km × 10km）
  static get DEFAULT_LAT_RANGE() { return 0.09; }
  static get DEFAULT_LNG_RANGE() { return 0.11; }

  constructor(containerId) {
    this.containerId = containerId;
    this.map = null;
    this.entityLayers = new Map();
    this.rangeCircles = new Map();
    this.visionCircles = new Map();  // 视野/雷达范围
    this.radarCircles = new Map();   // 雷达探测范围
    this.attackLines = new Map();    // 攻击线动画
    this.pathLayers = new Map();     // 单位路径
    this.trailLayers = new Map();    // 空战航迹尾迹
    this.missileLayers = new Map();  // 空空导弹实时位置
    this.duelAircraftLayers = new Map(); // 空战双机实时标签
    this.terrainOverlay = null;
    this.selectedId = null;

    this.icons = this.createIcons();
    this.init();
  }

  init() {
    // 创建地图 - 使用标准地理坐标系
    this.map = L.map(this.containerId, {
      center: [39.9, 116.4], // 北京附近
      zoom: 11, // 默认比例尺约2km
      minZoom: 5,
      maxZoom: 18,
      attributionControl: true,
      zoomControl: false
    });

    // 添加底图图层组
    this.baseLayers = {};
    this.offlineMode = false; // 离线模式标志

    // 标准地图 (高德)
    this.baseLayers.standard = L.tileLayer('https://webrd0{s}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x={x}&y={y}&z={z}', {
      subdomains: '1234',
      attribution: '高德地图',
      maxZoom: 18
    });

    // 卫星影像 (高德)
    this.baseLayers.satellite = L.tileLayer('https://webst0{s}.is.autonavi.com/appmaptile?style=6&x={x}&y={y}&z={z}', {
      subdomains: '1234',
      attribution: '高德地图 - 卫星',
      maxZoom: 18
    });

    // 地形图 (使用Stadia Terrain替代OpenTopoMap，更稳定)
    this.baseLayers.terrain = L.tileLayer('https://tiles.stadiamaps.com/tiles/stamen_terrain/{z}/{x}/{y}.png', {
      attribution: 'Stadia Maps | Stamen Design',
      maxZoom: 17
    });

    // 空白平面底图：纯色、无网格/坐标/缓存瓦片，叠加地形后地形一目了然
    const blankLayer = L.gridLayer({
      attribution: '空白平面',
      maxZoom: 18,
      tileSize: 256
    });
    blankLayer.createTile = function(coords, done) {
      const tile = document.createElement('canvas');
      const tileSize = this.getTileSize();
      tile.setAttribute('width', tileSize.x);
      tile.setAttribute('height', tileSize.y);
      const ctx = tile.getContext('2d');
      ctx.fillStyle = '#161b22';
      ctx.fillRect(0, 0, tileSize.x, tileSize.y);
      if (done) done(null, tile);
      return tile;
    };
    this.baseLayers.blank = blankLayer;

    // 离线地图图层 (带缓存瓦片，放大后可能显示已缓存的在线地图内容)
    const offlineLayer = L.gridLayer({
      attribution: '离线模式',
      maxZoom: 18,
      tileSize: 256
    });

    // 自定义离线瓦片渲染
    offlineLayer.createTile = function(coords, done) {
      const tile = document.createElement('canvas');
      const tileSize = this.getTileSize();
      tile.setAttribute('width', tileSize.x);
      tile.setAttribute('height', tileSize.y);
      const ctx = tile.getContext('2d');

      // 使用闭包访问 Map2D 实例
      const map2d = this._map2dRef;

      // 先绘制默认背景（避免空白）
      map2d.drawOfflineTile(ctx, tileSize, coords);

      // 尝试从缓存获取瓦片
      const url = map2d.buildTileUrl(coords);
      map2d.getCachedTile(url, coords).then(cachedUrl => {
        if (cachedUrl) {
          // 如果有缓存，加载并绘制缓存的图片
          const img = new Image();
          img.onload = () => {
            // 清除默认背景
            ctx.clearRect(0, 0, tileSize.x, tileSize.y);
            // 绘制缓存图片
            ctx.drawImage(img, 0, 0);
            URL.revokeObjectURL(cachedUrl);
            // 通知 Leaflet 瓦片已准备好
            if (done) done(null, tile);
          };
          img.onerror = () => {
            // 加载失败，保持默认背景
            console.warn(`加载缓存瓦片失败: ${coords.z}/${coords.x}/${coords.y}`);
            if (done) done(null, tile);
          };
          img.src = cachedUrl;
        } else {
          // 没有缓存,保持默认背景
          if (done) done(null, tile);
        }
      }).catch(err => {
        console.error('获取缓存瓦片失败:', err);
        if (done) done(null, tile);
      });

      return tile;
    };

    // 保存 Map2D 引用到 layer
    offlineLayer._map2dRef = this;
    this.baseLayers.offline = offlineLayer;

    // 在线瓦片连续加载失败（断网 / 证书被拦截）时自动降级为离线底图
    this._tileErrorCount = 0;
    ['standard', 'satellite', 'terrain'].forEach(key => {
      this.baseLayers[key].on('tileerror', () => {
        this._tileErrorCount++;
        if (this._tileErrorCount === 6 && !this.offlineMode) {
          console.warn('[Map2D] 在线瓦片加载失败，自动切换到离线底图');
          this.setOfflineMode(true);
          const box = document.getElementById('allowOnlineMaps');
          if (box) box.checked = false;
          const status = document.getElementById('offlineStatus');
          if (status) {
            status.textContent = '离线模式（瓦片加载失败）';
            status.style.color = '#8B949E';
          }
        }
      });
    });

    // 初始化本地缓存
    this.initOfflineCache();

    // 默认使用空白平面，避免放大后出现道路/建筑等杂乱瓦片，也不请求在线资源
    this.offlineMode = false;
    this.baseLayer = this.baseLayers.blank;
    this.baseLayer.addTo(this.map);

    // 演习区域管理
    this.exerciseArea = null; // 当前演习区域
    this.exerciseBounds = null; // 演习区域边界
    this.coordTransform = null; // 坐标转换参数
    this.centerLocked = false; // 推演中锁定演习区域中心
    this._recentering = false;

    // 容器尺寸变化（2D/3D 切换、分屏、侧栏展开收起）后重新测量已打开的弹窗
    this.map.on('resize', () => this.refreshPopupLayout());

    // 点击事件
    this.map.on('click', (e) => {
      // 停止事件传播以防止与其他图层冲突
      if (this.onMapClick) {
        this.onMapClick(e);
      }
    });

    // 添加缩放控件到右下角
    L.control.zoom({ position: 'bottomright' }).addTo(this.map);

    // 添加比例尺
    L.control.scale({ imperial: false, position: 'bottomleft' }).addTo(this.map);

    // 地形数据缓存
    this.terrainData = null;
    this.terrainOverlay = null; // 地形可视化图层

    // 演习区域和网格默认不显示，等待用户设置
    this.exerciseArea = null;
    this.exerciseAreaLabel = null;  // 保存标签引用
    this.exerciseBounds = null;
    this.coordTransform = null;
    this.gridLayer = null;
  }

  // 绘制默认离线瓦片
  drawOfflineTile(ctx, tileSize, coords) {
    // 绘制背景色
    ctx.fillStyle = '#2d5016'; // 深绿色代表陆地
    ctx.fillRect(0, 0, tileSize.x, tileSize.y);

    // 绘制网格线
    ctx.strokeStyle = '#3d6b25';
    ctx.lineWidth = 1;
    ctx.strokeRect(0, 0, tileSize.x, tileSize.y);

    // 绘制坐标文本
    ctx.fillStyle = '#5a8a3a';
    ctx.font = '10px monospace';
    ctx.fillText(`${coords.z}/${coords.x}/${coords.y}`, 5, 15);
  }

  /**
   * 加载并显示地形数据
   * @param {Object} terrainData - 从服务器导出的地形数据
   */
  loadTerrain(terrainData) {
    this.terrainData = terrainData;
    this._terrainSmoothCache = null;
    console.log(`加载地形数据: ${terrainData.cols}x${terrainData.rows} 栅格`);
  }

  /**
   * 显示/隐藏地形覆盖层
   * @param {boolean} show - 是否显示
   */
  showTerrainOverlay(show) {
    if (show) {
      if (!this.terrainData) {
        console.warn('没有地形数据可显示');
        return;
      }
      this.createTerrainOverlay();
    } else {
      this.removeTerrainOverlay();
    }
  }

  /**
   * 创建地形可视化覆盖层 - 修复版，支持无演习区域
   * 使用Canvas绘制地形类型
   */
  createTerrainOverlay() {
    if (this.terrainOverlay) {
      this.map.removeLayer(this.terrainOverlay);
    }

    const { terrainType, elevation, cols, rows, width, height } = this.terrainData;

    if (!terrainType || !cols || !rows) {
      console.warn('地形数据不完整，无法显示地形');
      return;
    }

    // 地形类型颜色映射（与 TerrainStyler / 地形图例保持同一来源）
    const terrainColors = (typeof TerrainStyler !== 'undefined' && TerrainStyler.MAP2D_PALETTE)
      ? TerrainStyler.MAP2D_PALETTE
      : {
        0: '#90EE90', // 平原 - 浅绿
        1: '#228B22', // 森林 - 深绿
        2: '#808080', // 城市 - 灰色
        3: '#8B4513', // 山地 - 棕色
        4: '#4A5568', // 水域 - 中性灰蓝
        5: '#F4E4C1', // 沙漠 - 沙色
        6: '#556B2F'  // 沼泽 - 暗绿
      };

    // 创建Canvas图层：提高不透明度，配色更直观
    this.terrainOverlay = L.gridLayer({
      opacity: 0.72,
      attribution: '地形叠加'
    });

    this.terrainOverlay.createTile = (coords) => {
      const tile = document.createElement('canvas');
      const tileSize = this.terrainOverlay.getTileSize();
      tile.setAttribute('width', tileSize.x);
      tile.setAttribute('height', tileSize.y);
      const ctx = tile.getContext('2d');

      // 计算瓦片对应的地理范围
      const tileBounds = this.getTileBounds(coords);

      // 优先逐像素平滑晕渲（消除 50m 方格块）；不可用时回退矩形栅格绘制
      const smoothDrawn = this.drawTerrainSmoothTile(
        ctx, tileSize, coords, terrainType, elevation, cols, rows, width, height, terrainColors
      );
      if (!smoothDrawn) {
        this.drawTerrainWithTransform(ctx, tileSize, coords, tileBounds, terrainType, elevation, cols, rows, width, height, terrainColors);
      }

      return tile;
    };

    this.terrainOverlay.addTo(this.map);
    this.terrainOverlay.setZIndex(2); // 确保在空白底图之上
  }

  /**
   * 地形使用的经纬度映射：优先作战区域坐标变换，否则使用与 CoordinateMath 一致的默认范围
   */
  _terrainGeoMapping() {
    const SIM_MAX = (typeof CoordinateMath !== 'undefined' && CoordinateMath.SIM_MAX) || 10000;
    if (this.coordTransform) {
      return {
        latMin: this.coordTransform.latMin,
        lngMin: this.coordTransform.lngMin,
        latRange: this.coordTransform.latRange,
        lngRange: this.coordTransform.lngRange,
        simMin: this.coordTransform.simMin ?? 0,
        simMax: this.coordTransform.simMax ?? SIM_MAX
      };
    }
    const origin = this.getDefaultOrigin();
    const latRange = (typeof CoordinateMath !== 'undefined' && CoordinateMath.DEFAULT_LAT_RANGE) || Map2D.DEFAULT_LAT_RANGE;
    const lngRange = (typeof CoordinateMath !== 'undefined' && CoordinateMath.DEFAULT_LNG_RANGE) || Map2D.DEFAULT_LNG_RANGE;
    return {
      latMin: origin.lat - latRange / 2,
      lngMin: origin.lng - lngRange / 2,
      latRange,
      lngRange,
      simMin: 0,
      simMax: SIM_MAX
    };
  }

  /**
   * 程序化地表纹理图案（32×32 可平铺画布）：仅在地形格放大到可辨认时叠加，
   * 用低成本图案补充森林叶簇、街区网格、山地岩纹、水波、沙丘等细节。
   */
  _getTerrainPatternCanvases() {
    if (this._terrainPatternCanvases) return this._terrainPatternCanvases;
    if (typeof document === 'undefined') return null;
    const canvases = {};
    const make = (draw) => {
      const c = document.createElement('canvas');
      c.width = 32;
      c.height = 32;
      const g = c.getContext('2d');
      if (!g) return null;
      draw(g);
      return c;
    };
    const dot = (g, x, y, r, color) => {
      g.fillStyle = color;
      g.beginPath();
      g.arc(x, y, r, 0, Math.PI * 2);
      g.fill();
    };
    // 0 平原：稀疏草叶短划
    canvases[0] = make(g => {
      g.lineCap = 'round';
      for (let i = 0; i < 7; i++) {
        const x = 3 + ((i * 11 + 5) % 27);
        const y = 4 + ((i * 17 + 9) % 25);
        g.strokeStyle = i % 2 ? 'rgba(255,255,255,0.13)' : 'rgba(0,0,0,0.10)';
        g.lineWidth = 1;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + 1.5, y - 3.5);
        g.stroke();
      }
    });
    // 1 森林：叶簇圆点
    canvases[1] = make(g => {
      const pts = [[5, 6, 3.2], [15, 4, 2.4], [24, 8, 3.5], [9, 16, 2.8], [19, 15, 3.6], [28, 19, 2.4], [4, 25, 3.4], [14, 26, 2.6], [23, 27, 3.0]];
      pts.forEach(([x, y, r], i) => dot(g, x, y, r, i % 3 === 0 ? 'rgba(0,0,0,0.20)' : 'rgba(0,0,0,0.12)'));
      pts.forEach(([x, y, r]) => dot(g, x - r * 0.35, y - r * 0.35, r * 0.38, 'rgba(255,255,255,0.10)'));
    });
    // 2 城镇：街区网格 + 窗点
    canvases[2] = make(g => {
      g.strokeStyle = 'rgba(0,0,0,0.18)';
      g.lineWidth = 1;
      for (let k = 0; k <= 32; k += 8) {
        g.beginPath();
        g.moveTo(k + 0.5, 0);
        g.lineTo(k + 0.5, 32);
        g.stroke();
        g.beginPath();
        g.moveTo(0, k + 0.5);
        g.lineTo(32, k + 0.5);
        g.stroke();
      }
      g.fillStyle = 'rgba(255,255,255,0.10)';
      for (let y = 2; y < 32; y += 8) for (let x = 2; x < 32; x += 8) g.fillRect(x, y, 2, 2);
    });
    // 3 山地：斜向岩纹 + 等高线弧
    canvases[3] = make(g => {
      g.strokeStyle = 'rgba(0,0,0,0.16)';
      g.lineWidth = 1;
      for (let k = -32; k < 32; k += 9) {
        g.beginPath();
        g.moveTo(k, 32);
        g.lineTo(k + 26, 0);
        g.stroke();
      }
      g.strokeStyle = 'rgba(255,255,255,0.10)';
      g.beginPath();
      g.arc(16, 22, 11, Math.PI * 1.05, Math.PI * 1.95);
      g.stroke();
      g.beginPath();
      g.arc(16, 22, 6, Math.PI * 1.05, Math.PI * 1.95);
      g.stroke();
    });
    // 4 水域：水平波纹
    canvases[4] = make(g => {
      g.lineWidth = 1.2;
      for (let row = 0; row < 4; row++) {
        const y = 4 + row * 8;
        g.strokeStyle = row % 2 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.08)';
        g.beginPath();
        for (let x = 0; x <= 32; x += 2) {
          const yy = y + Math.sin((x / 32) * Math.PI * 4 + row) * 1.6;
          if (x === 0) g.moveTo(x, yy);
          else g.lineTo(x, yy);
        }
        g.stroke();
      }
    });
    // 5 沙漠：沙丘弧线
    canvases[5] = make(g => {
      g.strokeStyle = 'rgba(110,82,38,0.14)';
      g.lineWidth = 1.1;
      for (let row = 0; row < 3; row++) {
        const y = 6 + row * 11;
        g.beginPath();
        for (let x = 0; x <= 32; x += 2) {
          const yy = y + Math.sin((x / 32) * Math.PI * 2 + row * 1.2) * 3;
          if (x === 0) g.moveTo(x, yy);
          else g.lineTo(x, yy);
        }
        g.stroke();
      }
    });
    // 6 沼泽：水平短划 + 芦苇点
    canvases[6] = make(g => {
      g.strokeStyle = 'rgba(0,0,0,0.18)';
      g.lineWidth = 1;
      for (let i = 0; i < 5; i++) {
        const x = 2 + ((i * 13) % 24);
        const y = 5 + ((i * 9) % 22);
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + 6, y);
        g.stroke();
      }
      g.fillStyle = 'rgba(255,255,255,0.10)';
      [[7, 12], [21, 9], [15, 24], [27, 22]].forEach(([x, y]) => g.fillRect(x, y, 1.5, 1.5));
    });
    this._terrainPatternCanvases = canvases;
    return canvases;
  }

  /** 缓存 2D 平滑渲染所需的细分地形与调色信息（地形数据或配色变化时重建） */
  _getTerrainSmoothCache(terrainColors) {
    if (!this.terrainData || typeof TerrainStyler === 'undefined' || typeof TerrainStyler.buildRefinedTerrain !== 'function') return null;
    const src = this.terrainData;
    const colorsKey = terrainColors
      ? [0, 1, 2, 3, 4, 5, 6].map(t => terrainColors[t] || '#cccccc').join(',')
      : '';
    if (this._terrainSmoothCache && this._terrainSmoothCache.source === src && this._terrainSmoothCache.colorsKey === colorsKey) {
      return this._terrainSmoothCache;
    }
    const refined = TerrainStyler.buildRefinedTerrain(src, { factor: 2, detailAmp: 1.6, maxCols: 401, maxRows: 401 });
    if (!refined) return null;
    const typeColors = new Float32Array(7 * 3);
    for (let t = 0; t < 7; t++) {
      const hex = String(terrainColors?.[t] || '#cccccc').replace('#', '');
      const num = parseInt(hex, 16);
      const value = Number.isFinite(num) ? num : 0xcccccc;
      typeColors[t * 3] = ((value >> 16) & 255) / 255;
      typeColors[t * 3 + 1] = ((value >> 8) & 255) / 255;
      typeColors[t * 3 + 2] = (value & 255) / 255;
    }
    let minE = Infinity;
    let maxE = -Infinity;
    for (let i = 0; i < refined.elevation.length; i++) {
      const e = refined.elevation[i];
      if (e < minE) minE = e;
      if (e > maxE) maxE = e;
    }
    // 颜色场两级可分离模糊：把分类色块边界过渡成自然渐变（不影响仿真分类/图例）
    const rc = refined.cols;
    const rr = refined.rows;
    const count = rc * rr;
    let colorField = new Float32Array(count * 3);
    for (let i = 0, i3 = 0; i < count; i++, i3 += 3) {
      const t = (refined.terrainType[i] || 0) * 3;
      colorField[i3] = typeColors[t];
      colorField[i3 + 1] = typeColors[t + 1];
      colorField[i3 + 2] = typeColors[t + 2];
    }
    const blurColors = (srcField, radius) => {
      const tmp = new Float32Array(srcField.length);
      const dst = new Float32Array(srcField.length);
      const win = radius * 2 + 1;
      for (let r = 0; r < rr; r++) {
        for (let c = 0; c < rc; c++) {
          let sr = 0, sg = 0, sb = 0;
          for (let k = -radius; k <= radius; k++) {
            const cc = Math.max(0, Math.min(rc - 1, c + k));
            const o = (r * rc + cc) * 3;
            sr += srcField[o]; sg += srcField[o + 1]; sb += srcField[o + 2];
          }
          const o = (r * rc + c) * 3;
          tmp[o] = sr / win; tmp[o + 1] = sg / win; tmp[o + 2] = sb / win;
        }
      }
      for (let r = 0; r < rr; r++) {
        for (let c = 0; c < rc; c++) {
          let sr = 0, sg = 0, sb = 0;
          for (let k = -radius; k <= radius; k++) {
            const row = Math.max(0, Math.min(rr - 1, r + k));
            const o = (row * rc + c) * 3;
            sr += tmp[o]; sg += tmp[o + 1]; sb += tmp[o + 2];
          }
          const o = (r * rc + c) * 3;
          dst[o] = sr / win; dst[o + 1] = sg / win; dst[o + 2] = sb / win;
        }
      }
      return dst;
    };
    // 单次小半径模糊：保留道路/河流/街区边界清晰度，仅柔化 25m 细分栅格的台阶
    colorField = blurColors(colorField, 1);
    this._terrainSmoothCache = {
      source: src, colorsKey, refined, typeColors, colorField, minE, maxE: Math.max(maxE, minE + 1)
    };
    return this._terrainSmoothCache;
  }

  /**
   * 逐像素平滑 2D 地形渲染：双线性采样细分高程/坡度/山体阴影 + 类型颜色软混合 + 自适应等高线，
   * 消除 50m 方格平涂与硬边界；每瓦片 256×256 像素，按行列预计算映射以减少开销。
   */
  drawTerrainSmoothTile(ctx, tileSize, coords, terrainType, elevation, cols, rows, width, height, terrainColors) {
    if (typeof ctx.createImageData !== 'function' || typeof ctx.putImageData !== 'function') return false;
    const cache = this._getTerrainSmoothCache(terrainColors);
    if (!cache) return false;
    const refined = cache.refined;
    const rc = refined.cols;
    const rr = refined.rows;
    const re = refined.elevation;
    const rsh = refined.shade;
    const rsl = refined.slope;
    const cf = cache.colorField;
    const tileW = tileSize.x;
    const tileH = tileSize.y;
    const img = ctx.createImageData(tileW, tileH);
    const data = img.data;
    const mapping = this._terrainGeoMapping();
    const simSpan = Math.max(1e-9, mapping.simMax - mapping.simMin);
    const worldSize = tileW * Math.pow(2, coords.z);
    const originPxX = coords.x * tileW;
    const originPxY = coords.y * tileH;

    const validX = new Uint8Array(tileW);
    const gx0 = new Int32Array(tileW);
    const gx1 = new Int32Array(tileW);
    const txA = new Float32Array(tileW);
    for (let px = 0; px < tileW; px++) {
      const lng = ((originPxX + px + 0.5) / worldSize) * 360 - 180;
      const sx = ((lng - mapping.lngMin) / mapping.lngRange) * simSpan + mapping.simMin;
      if (sx < mapping.simMin || sx > mapping.simMax) continue;
      const gx = Math.max(0, Math.min(rc - 1, ((sx - mapping.simMin) / simSpan) * (rc - 1)));
      const x0 = Math.floor(gx);
      validX[px] = 1;
      gx0[px] = x0;
      gx1[px] = Math.min(rc - 1, x0 + 1);
      txA[px] = gx - x0;
    }
    const validY = new Uint8Array(tileH);
    const gy0 = new Int32Array(tileH);
    const gy1 = new Int32Array(tileH);
    const tyA = new Float32Array(tileH);
    for (let py = 0; py < tileH; py++) {
      const n = Math.PI - (2 * Math.PI * (originPxY + py + 0.5)) / worldSize;
      const lat = Math.atan(Math.sinh(n)) * 180 / Math.PI;
      const sy = ((lat - mapping.latMin) / mapping.latRange) * simSpan + mapping.simMin;
      if (sy < mapping.simMin || sy > mapping.simMax) continue;
      const gy = Math.max(0, Math.min(rr - 1, ((sy - mapping.simMin) / simSpan) * (rr - 1)));
      const y0 = Math.floor(gy);
      validY[py] = 1;
      gy0[py] = y0;
      gy1[py] = Math.min(rr - 1, y0 + 1);
      tyA[py] = gy - y0;
    }

    const eRange = cache.maxE - cache.minE;
    const metersPerPixel = simSpan / ((mapping.lngRange / 360) * worldSize);
    const contourInterval = 50;

    for (let py = 0; py < tileH; py++) {
      if (!validY[py]) continue;
      const y0 = gy0[py];
      const y1 = gy1[py];
      const ty = tyA[py];
      const wy0 = 1 - ty;
      const wy1 = ty;
      const rowBase0 = y0 * rc;
      const rowBase1 = y1 * rc;
      const outRow = py * tileW * 4;
      for (let px = 0; px < tileW; px++) {
        if (!validX[px]) continue;
        const x0 = gx0[px];
        const x1 = gx1[px];
        const tx = txA[px];
        const w00 = (1 - tx) * wy0;
        const w10 = tx * wy0;
        const w01 = (1 - tx) * wy1;
        const w11 = tx * wy1;
        const i00 = rowBase0 + x0;
        const i10 = rowBase0 + x1;
        const i01 = rowBase1 + x0;
        const i11 = rowBase1 + x1;
        const e = re[i00] * w00 + re[i10] * w10 + re[i01] * w01 + re[i11] * w11;
        const sh = rsh[i00] * w00 + rsh[i10] * w10 + rsh[i01] * w01 + rsh[i11] * w11;
        const sl = rsl[i00] * w00 + rsl[i10] * w10 + rsl[i01] * w01 + rsl[i11] * w11;
        const o00 = i00 * 3;
        const o10 = i10 * 3;
        const o01 = i01 * 3;
        const o11 = i11 * 3;
        const r = cf[o00] * w00 + cf[o10] * w10 + cf[o01] * w01 + cf[o11] * w11;
        const g = cf[o00 + 1] * w00 + cf[o10 + 1] * w10 + cf[o01 + 1] * w01 + cf[o11 + 1] * w11;
        const b = cf[o00 + 2] * w00 + cf[o10 + 2] * w10 + cf[o01 + 2] * w01 + cf[o11 + 2] * w11;

        const elevT = (e - cache.minE) / eRange;
        let bright = (0.74 + Math.min(0.55, Math.max(0, elevT) * 0.55)) *
          (0.78 + Math.min(1.2, Math.max(0.55, sh)) * 0.28);
        // 等高线：50m 等高距，按局部坡度自适应线宽，仅在有坡度处绘制
        if (sl > 0.6) {
          const eStep = Math.tan(sl * Math.PI / 180) * metersPerPixel;
          if (eStep > 0.25) {
            const distM = Math.abs(e - Math.round(e / contourInterval) * contourInterval);
            if (distM < Math.max(0.55, eStep * 0.8)) bright *= 0.76;
          }
        }
        const o = outRow + px * 4;
        data[o] = Math.max(0, Math.min(255, Math.round(r * bright * 255)));
        data[o + 1] = Math.max(0, Math.min(255, Math.round(g * bright * 255)));
        data[o + 2] = Math.max(0, Math.min(255, Math.round(b * bright * 255)));
        data[o + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    return true;
  }

  /**
   * 精确绘制地形栅格：
   * 每个栅格单元按真实经纬度边界投影到当前缩放级别的瓦片像素，
   * 只裁剪不拉伸，因此任意缩放级别下同一地形单元始终落在同一地理位置。
   */
  drawTerrainWithTransform(ctx, tileSize, coords, tileBounds, terrainType, elevation, cols, rows, width, height, terrainColors) {
    const cellWidth = width / cols;
    const cellHeight = height / rows;
    const mapping = this._terrainGeoMapping();
    const simSpan = Math.max(1e-9, mapping.simMax - mapping.simMin);
    const geoToSimF = (lat, lng) => ({
      x: ((lng - mapping.lngMin) / mapping.lngRange) * simSpan + mapping.simMin,
      y: ((lat - mapping.latMin) / mapping.latRange) * simSpan + mapping.simMin
    });
    const simToGeoF = (sx, sy) => ({
      lat: mapping.latMin + ((sy - mapping.simMin) / simSpan) * mapping.latRange,
      lng: mapping.lngMin + ((sx - mapping.simMin) / simSpan) * mapping.lngRange
    });

    // 当前瓦片覆盖的仿真坐标范围
    const sw = geoToSimF(tileBounds.south, tileBounds.west);
    const ne = geoToSimF(tileBounds.north, tileBounds.east);
    const startCol = Math.max(0, Math.floor(sw.x / cellWidth));
    const endCol = Math.min(cols, Math.ceil(ne.x / cellWidth));
    const startRow = Math.max(0, Math.floor(sw.y / cellHeight));
    const endRow = Math.min(rows, Math.ceil(ne.y / cellHeight));
    if (startCol >= endCol || startRow >= endRow) return;

    // 标准 Web Mercator 投影：与 Leaflet 默认底图/瓦片坐标一致
    const worldSize = tileSize.x * Math.pow(2, coords.z);
    const originPxX = coords.x * tileSize.x;
    const originPxY = coords.y * tileSize.y;
    const lngToPx = (lng) => ((lng + 180) / 360) * worldSize - originPxX;
    const latToPx = (lat) => {
      const sin = Math.max(-0.999999, Math.min(0.999999, Math.sin(lat * Math.PI / 180)));
      const y = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize;
      return y - originPxY;
    };

    // 预计算列边界 x 像素、行边界 y 像素（sim y 增大对应纬度增大、像素 y 减小）
    const colX = new Array(endCol - startCol + 1);
    for (let col = startCol; col <= endCol; col++) {
      colX[col - startCol] = lngToPx(simToGeoF(col * cellWidth, 0).lng);
    }
    const rowY = new Array(endRow - startRow + 1);
    for (let row = startRow; row <= endRow; row++) {
      rowY[row - startRow] = latToPx(simToGeoF(0, row * cellHeight).lat);
    }

    // 仅当单元格放大到可辨认尺寸时叠加程序化地表纹理（避免缩小时重复填充过密）
    let terrainPatterns = null;
    if (typeof ctx.createPattern === 'function' && colX.length > 1 && rowY.length > 1) {
      const avgW = Math.abs(colX[colX.length - 1] - colX[0]) / (colX.length - 1);
      const avgH = Math.abs(rowY[rowY.length - 1] - rowY[0]) / (rowY.length - 1);
      if (avgW >= 7 && avgH >= 7) {
        const canvases = this._getTerrainPatternCanvases();
        if (canvases) {
          terrainPatterns = {};
          const ox = ((originPxX % 32) + 32) % 32;
          const oy = ((originPxY % 32) + 32) % 32;
          for (const key of Object.keys(canvases)) {
            const canvas = canvases[key];
            if (!canvas) continue;
            const pat = ctx.createPattern(canvas, 'repeat');
            if (!pat) continue;
            if (typeof pat.setTransform === 'function' && typeof DOMMatrix !== 'undefined') {
              pat.setTransform(new DOMMatrix([1, 0, 0, 1, -ox, -oy]));
            }
            terrainPatterns[key] = pat;
          }
        }
      }
    }

    for (let row = startRow; row < endRow; row++) {
      const yTop = rowY[row - startRow + 1];   // 北边界（像素更小）
      const yBottom = rowY[row - startRow];    // 南边界（像素更大）
      if (yBottom <= 0 || yTop >= tileSize.y) continue;
      for (let col = startCol; col < endCol; col++) {
        const xLeft = colX[col - startCol];
        const xRight = colX[col - startCol + 1];
        if (xRight <= 0 || xLeft >= tileSize.x) continue;
        const idx = row * cols + col;
        const type = terrainType[idx];
        const color = terrainColors[type] || '#CCCCCC';
        // 高程越高越亮，并结合相邻单元高差做轻微坡面明暗，增强起伏感
        const elev = elevation?.[idx] || 0;
        let relief = 0;
        if (elevation && elev > 0) {
          const eEast = col + 1 < cols ? (elevation[idx + 1] || 0) : elev;
          const eSouth = row > 0 ? (elevation[idx - cols] || 0) : elev;
          relief = Math.max(-0.12, Math.min(0.12, ((elev - eEast) + (elev - eSouth)) * 0.004));
        }
        const w = Math.max(0.75, xRight - xLeft + 0.5);
        const h = Math.max(0.75, yBottom - yTop + 0.5);
        ctx.fillStyle = shadeColor(color, 0.72 + Math.min(0.6, elev / 400) + relief);
        // 多画 0.5px 防止相邻单元之间出现透明细缝
        ctx.fillRect(xLeft, yTop, w, h);
        if (terrainPatterns && terrainPatterns[type]) {
          ctx.fillStyle = terrainPatterns[type];
          ctx.fillRect(xLeft, yTop, w, h);
        }
      }
    }
  }

  /**
   * 获取瓦片地理边界
   */
  getTileBounds(coords) {
    const zoom = coords.z;
    const scale = Math.pow(2, zoom);
    // Web Mercator 逆变换：lat = atan(sinh(π * (1 - 2 * tileY / 2^zoom)))
    const latOf = (tileY) => {
      const n = Math.PI * (1 - (2 * tileY) / scale);
      return Math.atan(Math.sinh(n)) * 180 / Math.PI;
    };

    const west = coords.x / scale * 360 - 180;
    const east = (coords.x + 1) / scale * 360 - 180;

    return { west, east, north: latOf(coords.y), south: latOf(coords.y + 1) };
  }

  /**
   * 移除地形覆盖层
   */
  removeTerrainOverlay() {
    if (this.terrainOverlay) {
      this.map.removeLayer(this.terrainOverlay);
      this.terrainOverlay = null;
    }
  }

  // 清除演习区域（恢复为无自定义作战区域状态）
  clearExerciseArea() {
    if (this.exerciseArea) {
      this.map.removeLayer(this.exerciseArea);
      this.exerciseArea = null;
    }
    if (this.exerciseAreaLabel) {
      this.map.removeLayer(this.exerciseAreaLabel);
      this.exerciseAreaLabel = null;
    }
    if (this.gridLayer) {
      this.map.removeLayer(this.gridLayer);
      this.gridLayer = null;
    }
    this.exerciseBounds = null;
    this.coordTransform = null;
  }

  // 设置演习区域
  setExerciseArea(bounds) {
    if (!bounds || typeof CoordinateMath === 'undefined' || !CoordinateMath.isAreaValid(bounds)) {
      console.warn('[Map2D] 作战区域边界无效，已忽略');
      return false;
    }

    // 清除旧的演习区域
    if (this.exerciseArea) {
      this.map.removeLayer(this.exerciseArea);
    }
    if (this.exerciseAreaLabel) {
      this.map.removeLayer(this.exerciseAreaLabel);
    }
    if (this.gridLayer) {
      this.map.removeLayer(this.gridLayer);
    }

    this.exerciseBounds = bounds;

    // 绘制演习区域
    this.exerciseArea = L.rectangle(bounds, {
      color: '#8B949E',
      weight: 3,
      fillColor: '#8B949E',
      fillOpacity: 0.05,
      dashArray: '10, 5'
    }).addTo(this.map);

    // 添加标签（保存引用以便后续移除）
    const center = [
      (bounds[0][0] + bounds[1][0]) / 2,
      (bounds[0][1] + bounds[1][1]) / 2
    ];

    this.exerciseAreaLabel = L.marker(center, {
      icon: L.divIcon({
        className: 'exercise-area-label',
        html: '<div style="background:rgba(139,148,158,0.85);color:#fff;padding:4px 8px;border-radius:4px;font-size:12px;font-weight:bold;">演习区域</div>',
        iconSize: [80, 20]
      })
    }).addTo(this.map);

    // 使用统一坐标服务生成变换，避免零范围或非法边界
    this.coordTransform = CoordinateMath.createTransform(bounds);
    if (!this.coordTransform) {
      console.warn('[Map2D] 演习区域无效，已忽略坐标变换');
    }

    // 添加网格
    this.addExerciseGrid(bounds);
    if (this.centerLocked) this.centerOnExerciseArea();
    return true;
  }

  // 添加演习区域内的网格
  addExerciseGrid(bounds) {
    // 清除旧网格
    if (this.gridLayer) {
      this.map.removeLayer(this.gridLayer);
    }

    this.gridLayer = L.layerGroup().addTo(this.map);

    const latMin = bounds[0][0];
    const latMax = bounds[1][0];
    const lngMin = bounds[0][1];
    const lngMax = bounds[1][1];

    // 添加10x10网格
    for (let i = 1; i < 10; i++) {
      const lat = latMin + (latMax - latMin) * i / 10;
      const lng = lngMin + (lngMax - lngMin) * i / 10;

      // 水平线
      L.polyline([[lat, lngMin], [lat, lngMax]], {
        color: '#8B949E',
        weight: 1,
        opacity: 0.3,
        dashArray: '5, 5'
      }).addTo(this.gridLayer);

      // 垂直线
      L.polyline([[latMin, lng], [latMax, lng]], {
        color: '#8B949E',
        weight: 1,
        opacity: 0.3,
        dashArray: '5, 5'
      }).addTo(this.gridLayer);
    }
  }

  /**
   * 无演习区域时的默认坐标原点。
   * 必须固定为「首次使用的地图中心」：若每次都取当前 center，地图一平移/缩放，
   * 同一仿真坐标就会映射到新的地理位置，回放时表现为坐标随时间漂移、画面错乱。
   */
  getDefaultOrigin() {
    if (!this._defaultOrigin) {
      const center = this.map.getCenter();
      this._defaultOrigin = { lat: center.lat, lng: center.lng };
    }
    return this._defaultOrigin;
  }

  /**
   * 当前作战区域中心（无自定义区域时使用默认原点）
   */
  getExerciseCenter() {
    if (this.exerciseBounds) {
      const a = this.exerciseBounds[0];
      const b = this.exerciseBounds[1];
      return L.latLng((a[0] + b[0]) / 2, (a[1] + b[1]) / 2);
    }
    const origin = this.getDefaultOrigin();
    return L.latLng(origin.lat, origin.lng);
  }

  /**
   * 将地图中心对齐到作战区域中心，不改变当前缩放级别
   */
  centerOnExerciseArea(zoom) {
    if (!this.map) return;
    this._recentering = true;
    this.map.setView(this.getExerciseCenter(), zoom ?? this.map.getZoom(), { animate: false });
    this._recentering = false;
  }

  /**
   * 缩放地图以完整显示当前作战区域边界
   */
  fitExerciseArea() {
    if (!this.map) return;
    const bounds = this.exerciseBounds || [
      [39.4, 115.9],
      [40.4, 116.9]
    ];
    this._recentering = true;
    this.map.fitBounds(
      L.latLngBounds([[bounds[0][0], bounds[0][1]], [bounds[1][0], bounds[1][1]]]),
      { padding: [24, 24], animate: false }
    );
    this._recentering = false;
  }

  /**
   * 推演期间锁定中心：缩放/平移后自动回到作战区域中心
   */
  setCenterLock(enabled) {
    if (!this.map || this.centerLocked === !!enabled) return;
    this.centerLocked = !!enabled;

    if (this.centerLocked) {
      const enforce = () => {
        if (this._recentering) return;
        const center = this.map.getCenter();
        const target = this.getExerciseCenter();
        if (Math.abs(center.lat - target.lat) < 1e-9 && Math.abs(center.lng - target.lng) < 1e-9) return;
        this.centerOnExerciseArea();
      };
      this._enforceCenterHandler = enforce;
      this.map.on('zoomend moveend', enforce);
      this.centerOnExerciseArea();
    } else {
      if (this._enforceCenterHandler) {
        this.map.off('zoomend moveend', this._enforceCenterHandler);
        this._enforceCenterHandler = null;
      }
    }
  }

  // 地理坐标 -> 仿真坐标
  geoToSim(lat, lng) {
    return CoordinateMath.geoToSim(lat, lng, this.coordTransform, this.getDefaultOrigin());
  }

  /**
   * 查询仿真坐标处的地形类型索引
   */
  getTerrainTypeAtSim(x, y) {
    const data = this.terrainData;
    if (!data?.cols || !data?.rows || !data?.terrainType || !data.width || !data.height) return null;
    const col = Math.max(0, Math.min(data.cols - 1, Math.floor((x / data.width) * data.cols)));
    const row = Math.max(0, Math.min(data.rows - 1, Math.floor((y / data.height) * data.rows)));
    return data.terrainType[row * data.cols + col];
  }

  // 仿真坐标 -> 地理坐标
  simToGeo(x, y) {
    return CoordinateMath.simToGeo(x, y, this.coordTransform, this.getDefaultOrigin());
  }

  createIcons() {
    const createIcon = (type, side, isDestroyed = false, hpPercent = null) => {
      const colors = {
        red: '#e74c3c',
        blue: '#3498db'
      };
      const c = colors[side] || '#666';

      // 如果被击毁，使用灰度颜色和半透明
      const displayColor = isDestroyed ? '#888888' : c;
      const opacity = isDestroyed ? 0.4 : 1;

      // 红色叉号遮罩（用于被击毁状态）
      const destroyOverlay = isDestroyed ? `
        <svg width="32" height="32" viewBox="0 0 32 32" style="position:absolute;top:0;left:0;pointer-events:none;z-index:10;">
          <line x1="4" y1="4" x2="28" y2="28" stroke="#ff0000" stroke-width="3" stroke-linecap="round"/>
          <line x1="28" y1="4" x2="4" y2="28" stroke="#ff0000" stroke-width="3" stroke-linecap="round"/>
          <circle cx="16" cy="16" r="14" stroke="#ff0000" stroke-width="2" fill="none" opacity="0.5"/>
        </svg>
      ` : '';

      // NATO军事符号 - 更专业的军事图标
      const shapes = {
        tank: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <rect x="6" y="14" width="20" height="10" rx="2" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <rect x="10" y="10" width="12" height="6" rx="1" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <line x1="22" y1="13" x2="28" y2="13" stroke="white" stroke-width="2"/>
              <circle cx="9" cy="19" r="2.5" fill="#333"/>
              <circle cx="23" cy="19" r="2.5" fill="#333"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        infantry: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <circle cx="16" cy="8" r="5" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <line x1="16" y1="13" x2="16" y2="22" stroke="${displayColor}" stroke-width="3" stroke-linecap="round" opacity="${opacity}"/>
              <line x1="8" y1="16" x2="24" y2="16" stroke="${displayColor}" stroke-width="2.5" stroke-linecap="round" opacity="${opacity}"/>
              <line x1="16" y1="22" x2="10" y2="28" stroke="${displayColor}" stroke-width="2.5" stroke-linecap="round" opacity="${opacity}"/>
              <line x1="16" y1="22" x2="22" y2="28" stroke="${displayColor}" stroke-width="2.5" stroke-linecap="round" opacity="${opacity}"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        fighter: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <path d="M16 4 L20 14 L28 16 L20 18 L18 28 L16 24 L14 28 L12 18 L4 16 L12 14 Z" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        // 歼-16 重型战机：宽翼展 + 双垂尾（与轻型/隐身型明显不同）
        fighter_heavy: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <path d="M16 3 L25 14 L30 18 L25 21 L22 29 L16 25 L10 29 L7 21 L2 18 L7 14 Z"
                    fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <rect x="14.5" y="7" width="3" height="15" fill="white" opacity="0.45"/>
              <line x1="12" y1="25" x2="9" y2="30" stroke="white" stroke-width="1.5"/>
              <line x1="20" y1="25" x2="23" y2="30" stroke="white" stroke-width="1.5"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        // 歼-10C 轻型战机：细长三角翼 + 鸭翼
        fighter_light: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <path d="M16 2 L19 13 L25 21 L19 19 L17 28 L16 24 L15 28 L13 19 L7 21 L13 13 Z"
                    fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <line x1="9" y1="10" x2="13" y2="13" stroke="white" stroke-width="1.2"/>
              <line x1="23" y1="10" x2="19" y2="13" stroke="white" stroke-width="1.2"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        bomber: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <ellipse cx="16" cy="16" rx="12" ry="6" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <rect x="12" y="8" width="8" height="6" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        // 无人机：细长机体 + 长直翼
        uav: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <rect x="14" y="6" width="4" height="20" rx="2" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <line x1="4" y1="16" x2="28" y2="16" stroke="${displayColor}" stroke-width="3" opacity="${opacity}"/>
              <line x1="4" y1="16" x2="28" y2="16" stroke="white" stroke-width="1"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        // 预警机：机身 + 雷达圆盘
        awacs: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <path d="M16 2 L19 14 L19 28 L13 28 L13 14 Z" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <ellipse cx="16" cy="15" rx="12" ry="4" fill="none" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        helicopter: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <ellipse cx="16" cy="20" rx="10" ry="5" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <line x1="6" y1="14" x2="26" y2="14" stroke="white" stroke-width="2"/>
              <line x1="16" y1="10" x2="16" y2="14" stroke="white" stroke-width="2"/>
              <line x1="14" y1="10" x2="18" y2="10" stroke="white" stroke-width="2"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        ship: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <path d="M6 20 L10 26 L22 26 L26 20 L24 16 L8 16 Z" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <rect x="12" y="10" width="8" height="8" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <line x1="20" y1="14" x2="24" y2="14" stroke="white" stroke-width="1.5"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        apc: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <rect x="6" y="14" width="20" height="9" rx="3" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <rect x="10" y="11" width="10" height="5" fill="${displayColor}" stroke="white" stroke-width="1.5" opacity="${opacity}"/>
              <circle cx="9" cy="19" r="2" fill="#333"/>
              <circle cx="23" cy="19" r="2" fill="#333"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        artillery: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <circle cx="16" cy="20" r="8" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <line x1="16" y1="20" x2="28" y2="8" stroke="${displayColor}" stroke-width="4" stroke-linecap="round" opacity="${opacity}"/>
              <circle cx="16" cy="20" r="3" fill="white"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        air_defense: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <circle cx="16" cy="20" r="8" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
              <line x1="8" y1="8" x2="16" y2="14" stroke="${displayColor}" stroke-width="3" opacity="${opacity}"/>
              <line x1="24" y1="8" x2="16" y2="14" stroke="${displayColor}" stroke-width="3" opacity="${opacity}"/>
              <circle cx="16" cy="20" r="2" fill="white"/>
            </svg>
            ${destroyOverlay}
          </div>`,
        default: `
          <div style="position:relative;width:32px;height:32px;">
            <svg width="32" height="32" viewBox="0 0 32 32">
              <rect x="8" y="8" width="16" height="16" rx="3" fill="${displayColor}" stroke="white" stroke-width="2" opacity="${opacity}"/>
            </svg>
            ${destroyOverlay}
          </div>`
      };

      // 根据equipmentType选择形状
      const shapeMap = {
        tank: 'tank',
        infantry: 'infantry',
        apc: 'apc',
        artillery: 'artillery',
        air_defense: 'air_defense',
        fighter: 'fighter',
        fighter_heavy: 'fighter_heavy',
        fighter_light: 'fighter_light',
        bomber: 'bomber',
        helicopter: 'helicopter',
        uav: 'uav',
        awacs: 'awacs',
        destroyer: 'ship',
        submarine: 'ship',
        carrier: 'ship',
        landing_ship: 'ship',
        default: 'default'
      };

      const shapeKey = shapeMap[type] || 'default';
      const bodyHtml = (shapes[shapeKey] || shapes.default)
        .replace('<div style="', '<div class="unit-icon-body" style="');
      const pct = Number.isFinite(hpPercent) ? Math.max(0, Math.min(100, hpPercent)) : null;
      const hpColor = pct === null ? '#8b949e' : pct > 50 ? '#35c759' : pct > 25 ? '#f0c419' : '#e5484d';
      const hpHtml = pct === null
        ? ''
        : `<div class="map-hp-bar"><i style="width:${pct.toFixed(1)}%;background:${hpColor};"></i></div>`;

      return L.divIcon({
        className: `unit-marker ${isDestroyed ? 'destroyed' : ''}`,
        html: `<div class="unit-icon-wrap">${bodyHtml}${hpHtml}</div>`,
        iconSize: [32, 32],
        iconAnchor: [16, 16]
      });
    };

    return { createIcon };
  };

  updateEntities(entities, showLabels = true, showRange = false) {
    const currentIds = new Set();

    for (const entity of entities) {
      currentIds.add(entity.id);
      this.updateEntity(entity, showLabels, showRange);
    }

    // 移除不存在的
    for (const id of this.entityLayers.keys()) {
      if (!currentIds.has(id)) {
        this.removeEntity(id);
      }
    }
  }

  // 判断是否空中单位（图标旋转、航迹等仅对空中单位生效）
  isAirType(entity) {
    if (!entity) return false;
    if (entity.category === 'air') return true;
    return ['fighter', 'fighter_heavy', 'fighter_light', 'bomber', 'helicopter', 'uav', 'awacs']
      .includes(entity.equipmentType);
  }

  /**
   * 点击单位时显示的基础信息弹窗（只保留基础状态，火力/探测等详细数据在右侧面板查看，
   * 避免与悬浮提示、右侧「单位实时状态」重复）。
   */
  _buildEntityPopupHtml(entity) {
    const maxHp = entity.maxHp || Math.max(entity.hp || 0, 1);
    const hpPercent = Math.max(0, Math.min(100, ((entity.hp ?? 0) / maxHp) * 100));
    const statusMap = {
      'idle': '待机',
      'moving': '行军',
      'attacking': '攻击',
      'deployed': '部署',
      'retreating': '撤退',
      'patrolling': '巡逻'
    };
    const statusText = statusMap[entity.status] || entity.status || '待机';
    const speedKmh = entity.speed ? Math.round(entity.speed * 3.6 * 10) / 10 : 0;
    const sideColor = entity.side === 'red' ? '#ff6b6b' : '#4dabf7';
    const statusColor = entity.status === 'attacking' ? '#ff6b6b' : '#51cf66';
    return `
      <div class="entity-popup-basic" style="font-size: 12px; line-height: 1.6; min-width: 178px;">
        <div style="font-weight: bold; font-size: 13px; margin-bottom: 4px; color: ${sideColor};">
          ${entity.name || entity.id}
        </div>
        <div style="display: grid; grid-template-columns: auto 1fr; gap: 2px 10px;">
          <span style="color: #888;">阵营</span><span>${entity.side === 'red' ? '红军' : '蓝军'}</span>
          <span style="color: #888;">类型</span><span>${entity.equipmentType || entity.type || '-'}</span>
          <span style="color: #888;">状态</span><span style="color: ${statusColor};">${statusText}</span>
          <span style="color: #888;">生命</span><span>${Math.round(entity.hp ?? 0)}/${maxHp} (${Math.round(hpPercent)}%)</span>
          <span style="color: #888;">速度</span><span>${speedKmh} km/h</span>
          <span style="color: #888;">航向</span><span>${Math.round(entity.heading || 0)}°</span>
          <span style="color: #888;">位置</span><span>(${Math.round(entity.x || 0)}, ${Math.round(entity.y || 0)})</span>
          <span style="color: #888;">高度</span><span>${Math.round(entity.z || 0)}m</span>
        </div>
      </div>
    `;
  }

  updateEntity(entity, showLabels, showRange) {
    const id = entity.id;
    let layer = this.entityLayers.get(id);

    // 仿真坐标 -> 地理坐标
    const geoPos = this.simToGeo(entity.x, entity.y);
    const lat = geoPos.lat;
    const lng = geoPos.lng;

    // 检测实体是否被摧毁 (HP <= 0 或状态为 destroyed)
    const isDestroyed = entity.hp <= 0 || entity.status === 'destroyed' || entity.isDestroyed;
    const maxHp = entity.maxHp || Math.max(entity.hp || 0, 1);
    const hpPercentRaw = Math.max(0, Math.min(100, ((entity.hp ?? 0) / maxHp) * 100));
    const icon = this.icons.createIcon(entity.equipmentType, entity.side, isDestroyed, hpPercentRaw);
    const popupHtml = this._buildEntityPopupHtml(entity);

    if (!layer) {
      // 创建新标记（bubblingMouseEvents:false 防止点击标记冒泡到地图触发关闭弹窗）
      layer = L.marker([lat, lng], {
        icon: icon,
        bubblingMouseEvents: false
      });

      layer.on('click', (e) => {
        L.DomEvent.stopPropagation(e?.originalEvent || e);
        // 始终使用该标记最新一帧的实体数据，避免拿到创建时的旧快照
        const latest = layer._latestEntity || entity;
        // 如果处于删除模式，触发删除而不是显示详情
        if (window.app?.editorMode === 'remove') {
          window.app.removeEntityById(latest.id);
        } else {
          this.onEntityClick?.(latest, e?.originalEvent || null);
        }
      });

      layer.bindPopup(popupHtml, {
        closeButton: false,
        className: 'entity-popup'
      });
      // 移除 Leaflet bindPopup 自带的点击切换逻辑：它会在本应用选中并打开弹窗后立即把弹窗关掉
      if (typeof layer._openPopup === 'function') {
        layer.off('click', layer._openPopup, layer);
      }
      layer._popupHtml = popupHtml;
      layer._destroyedState = isDestroyed;
      layer.addTo(this.map);
      this.entityLayers.set(id, layer);
    } else {
      // 更新位置
      layer.setLatLng([lat, lng]);
      // 弹窗已绑定，运行时只更新内容，避免每帧重绑导致弹窗关闭或闪烁
      if (layer._popupHtml !== popupHtml) {
        layer._popupHtml = popupHtml;
        layer.setPopupContent(popupHtml);
      }
      // 仅击毁状态变化时才重建图标；HP 变化直接更新血条 DOM，
      // 避免每帧 setIcon 导致已打开的弹窗被关闭
      if (layer._destroyedState !== isDestroyed) {
        layer._destroyedState = isDestroyed;
        layer.setIcon(this.icons.createIcon(entity.equipmentType, entity.side, isDestroyed, hpPercentRaw));
      } else {
        const hpFill = layer.getElement()?.querySelector('.map-hp-bar i');
        if (hpFill) {
          hpFill.style.width = `${hpPercentRaw.toFixed(1)}%`;
          hpFill.style.background = hpPercentRaw > 50 ? '#35c759' : hpPercentRaw > 25 ? '#f0c419' : '#e5484d';
        }
      }
    }
    layer._latestEntity = entity;

    // 空中单位：仅旋转图标主体，避免下方血条跟着旋转
    if (this.isAirType(entity)) {
      const el = layer.getElement();
      const bodyEl = el?.querySelector('.unit-icon-body');
      if (bodyEl) {
        bodyEl.style.transformOrigin = 'center center';
        bodyEl.style.transform = `rotate(${90 - (entity.heading || 0)}deg)`;
      }
    }

    // 标签：勾选“名称”时显示永久名称标签；取消勾选时不再显示悬停摘要（点击弹窗已提供基础信息）
    if (showLabels) {
      const labelText = entity.name || entity.id;
      if (!layer.getTooltip()) {
        layer.bindTooltip(labelText, {
          permanent: true,
          direction: 'top',
          offset: [0, -16],
          className: 'unit-label'
        });
        layer._labelText = labelText;
      } else if (layer._labelText !== labelText) {
        layer.setTooltipContent(labelText);
        layer._labelText = labelText;
      }
    } else if (layer.getTooltip()) {
      layer.unbindTooltip();
      layer._labelText = null;
    }

    // 射程圆圈
    this.updateRangeCircle(entity, lat, lng, showRange);

    // 视野/雷达范围圆圈
    this.updateVisionCircle(entity, lat, lng);
    this.updateRadarCircle(entity, lat, lng);
  }

  updateRangeCircle(entity, lat, lng, showRange) {
    let circle = this.rangeCircles.get(entity.id);

    if (showRange && entity.range) {
      // 在平面坐标系中，使用圆的像素半径
      // Leaflet circle需要以米为单位的半径
      // 使用circleMarker配合自定义半径

      if (!circle) {
        // 使用circle显示射程
        circle = L.circle([lat, lng], {
          radius: entity.range, // 直接使用米为单位
          color: entity.side === 'red' ? '#ff6b6b' : '#4dabf7',
          fillColor: entity.side === 'red' ? '#ff6b6b' : '#4dabf7',
          fillOpacity: 0.08,
          weight: 2,
          dashArray: '5, 5',
          className: 'range-circle'
        });
        circle.addTo(this.map);
        this.rangeCircles.set(entity.id, circle);
      } else {
        circle.setLatLng([lat, lng]);
        circle.setStyle({ opacity: 1, fillOpacity: 0.08 });
      }
    } else if (circle) {
      circle.setStyle({ opacity: 0, fillOpacity: 0 });
    }
  }

  // 视野范围 - 实心浅色圆圈
  updateVisionCircle(entity, lat, lng) {
    let circle = this.visionCircles.get(entity.id);
    const visionRange = entity.vision || 500;

    if (!circle) {
      circle = L.circle([lat, lng], {
        radius: visionRange,
        color: entity.side === 'red' ? '#ff8787' : '#74c0fc',
        fillColor: entity.side === 'red' ? '#ffa8a8' : '#a5d8ff',
        fillOpacity: 0.05,
        weight: 1,
        opacity: 0.4,
        className: 'vision-circle'
      });
      circle.addTo(this.map);
      this.visionCircles.set(entity.id, circle);
    } else {
      circle.setLatLng([lat, lng]);
    }
  }

  // 雷达探测范围 - 虚线圆圈
  updateRadarCircle(entity, lat, lng) {
    let circle = this.radarCircles.get(entity.id);
    // 使用 detection 属性计算雷达范围，如果没有则使用默认值
    const radarRange = (entity.detection || 50) * 10;

    if (!circle) {
      circle = L.circle([lat, lng], {
        radius: radarRange,
        color: entity.side === 'red' ? '#ff6b6b' : '#339af0',
        fillColor: entity.side === 'red' ? '#ff6b6b' : '#339af0',
        fillOpacity: 0,
        weight: 1.5,
        dashArray: '8, 4',
        opacity: 0.5,
        className: 'radar-circle'
      });
      circle.addTo(this.map);
      this.radarCircles.set(entity.id, circle);
    } else {
      circle.setLatLng([lat, lng]);
    }
  }

  // 创建攻击动画线
  createAttackAnimation(fromEntity, toEntity, result) {
    const fromGeo = this.simToGeo(fromEntity.x, fromEntity.y);
    const toGeo = this.simToGeo(toEntity.x, toEntity.y);

    const color = fromEntity.side === 'red' ? '#ff4444' : '#4444ff';
    const isHit = result.hit;

    // 创建虚线轨迹
    const line = L.polyline([[fromGeo.lat, fromGeo.lng], [toGeo.lat, toGeo.lng]], {
      color: color,
      weight: 3,
      opacity: 0.9,
      dashArray: '10, 5',
      className: 'attack-line'
    }).addTo(this.map);

    // 创建弹头动画标记
    const projectileIcon = L.divIcon({
      className: 'projectile',
      html: `<div style="
        width: 8px;
        height: 8px;
        background: ${color};
        border-radius: 50%;
        box-shadow: 0 0 10px ${color}, 0 0 20px ${color};
        transform: translate(-50%, -50%);
      "></div>`,
      iconSize: [8, 8],
      iconAnchor: [4, 4]
    });

    const projectile = L.marker([fromGeo.lat, fromGeo.lng], {
      icon: projectileIcon,
      zIndexOffset: 1000
    }).addTo(this.map);

    // 动画参数
    const duration = 300; // 毫秒
    const startTime = Date.now();

    const animate = () => {
      const elapsed = Date.now() - startTime;
      const progress = Math.min(elapsed / duration, 1);

      const currentLat = fromGeo.lat + (toGeo.lat - fromGeo.lat) * progress;
      const currentLng = fromGeo.lng + (toGeo.lng - fromGeo.lng) * progress;

      projectile.setLatLng([currentLat, currentLng]);

      if (progress < 1) {
        requestAnimationFrame(animate);
      } else {
        // 动画结束，创建命中/未命中效果
        this.createHitEffect(toGeo, isHit, color);

        // 清理
        setTimeout(() => {
          this.map.removeLayer(line);
          this.map.removeLayer(projectile);
        }, 200);
      }
    };

    requestAnimationFrame(animate);
  }

  // 创建命中效果
  createHitEffect(pos, isHit, color) {
    const effectColor = isHit ? '#ff0000' : '#888888';
    const symbol = isHit ? '💥' : '❌';

    const marker = L.marker([pos.lat, pos.lng], {
      icon: L.divIcon({
        className: 'hit-effect',
        html: `<div style="
          font-size: 20px;
          animation: hitPulse 0.5s ease-out forwards;
          filter: drop-shadow(0 0 5px ${effectColor});
        ">${symbol}</div>`,
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      }),
      zIndexOffset: 2000
    }).addTo(this.map);

    setTimeout(() => {
      this.map.removeLayer(marker);
    }, 600);
  }

  removeEntity(id) {
    const layer = this.entityLayers.get(id);
    if (layer) {
      this.map.removeLayer(layer);
      this.entityLayers.delete(id);
    }

    const circle = this.rangeCircles.get(id);
    if (circle) {
      this.map.removeLayer(circle);
      this.rangeCircles.delete(id);
    }

    const vision = this.visionCircles.get(id);
    if (vision) {
      this.map.removeLayer(vision);
      this.visionCircles.delete(id);
    }

    const radar = this.radarCircles.get(id);
    if (radar) {
      this.map.removeLayer(radar);
      this.radarCircles.delete(id);
    }
  }

  setViewCenter(x, y, zoom = 10) {
    this.map.setView([y / 100, x / 100], zoom);
  }

  /**
   * 重新测量当前打开的弹窗尺寸与位置。
   * 地图容器在 3D 模式下隐藏时打开的弹窗会把宽度算成最小值，切回 2D 后文字溢出；
   * 地图重新可见并 invalidateSize 后调用此方法即可恢复正常宽度。
   */
  refreshPopupLayout() {
    if (!this.map) return;
    const popup = this.map._popup;
    if (popup && this.map.hasLayer(popup) && typeof popup.update === 'function') {
      popup.update();
    }
  }

  highlightEntity(id, openPopup = true) {
    // 取消之前的高亮
    this.entityLayers.forEach((layer, lid) => {
      layer.setZIndexOffset(0);
    });

    const layer = this.entityLayers.get(id);
    if (layer) {
      layer.setZIndexOffset(1000);
      if (openPopup) layer.openPopup();
      this.selectedId = id;
    }
  }

  /** 将地图视野移动到指定实体并高亮（SceneAdapter 统一接口） */
  focusEntity(entity) {
    if (!entity || !this.map) return;
    const geo = this.simToGeo(entity.x, entity.y);
    this.map.panTo([geo.lat, geo.lng], { animate: true, duration: 0.4 });
    this.highlightEntity(entity.id, false);
  }

  /**
   * 清空地图上的全部动态图层：单位标记（兵力/战机/人员）、射程圈、视野圈、
   * 雷达圈、攻击线、单位路径、空战航迹/导弹/双机标签
   * （地形叠加与演习区域不属于动态元素，需单独 clearExerciseArea）
   */
  clear() {
    this.entityLayers.forEach(layer => this.map.removeLayer(layer));
    this.rangeCircles.forEach(circle => this.map.removeLayer(circle));
    this.visionCircles.forEach(circle => this.map.removeLayer(circle));
    this.radarCircles.forEach(circle => this.map.removeLayer(circle));
    this.attackLines.forEach(line => this.map.removeLayer(line));
    this.entityLayers.clear();
    this.rangeCircles.clear();
    this.visionCircles.clear();
    this.radarCircles.clear();
    this.attackLines.clear();
    this.clearAllPaths();
    this.clearDuelVisuals();
    this.selectedId = null;
  }

  /**
   * 空战对决可视化：航迹尾迹 + 飞行中的导弹
   * @param {Array} missiles - [{ id, side, x, y, z, heading }]
   * @param {Array} trails - [{ entityId, points: [[x,y,z], ...] }]
   * @param {Array} entities - 实体列表（用于取阵营颜色）
   */
  updateDuelVisuals(missiles = [], trails = [], entities = []) {
    if (!this.map) return;

    const sideById = new Map(entities.map(e => [e.id, e.side]));
    const colorOf = side => (side === 'red' ? '#ff4d4d' : '#4dabf7');

    // ---- 航迹 ----
    const activeTrailIds = new Set();
    for (const trail of trails) {
      if (!trail || !Array.isArray(trail.points) || trail.points.length < 2) continue;
      activeTrailIds.add(trail.entityId);

      const latlngs = trail.points.map(p => {
        const geo = this.simToGeo(p[0], p[1]);
        return [geo.lat, geo.lng];
      });
      const color = colorOf(sideById.get(trail.entityId) || 'red');

      let layer = this.trailLayers.get(trail.entityId);
      if (!layer) {
        layer = L.polyline(latlngs, {
          color,
          weight: 2,
          opacity: 0.75,
          dashArray: '4 6',
          interactive: false
        });
        layer.addTo(this.map);
        this.trailLayers.set(trail.entityId, layer);
      } else {
        layer.setLatLngs(latlngs);
        layer.setStyle({ color });
      }
    }
    // 移除已不存在的航迹
    for (const [id, layer] of this.trailLayers) {
      if (!activeTrailIds.has(id)) {
        this.map.removeLayer(layer);
        this.trailLayers.delete(id);
      }
    }

    // ---- 导弹 ----
    const activeMissileIds = new Set();
    for (const m of missiles) {
      if (!m || !m.id) continue;
      activeMissileIds.add(m.id);
      const geo = this.simToGeo(m.x, m.y);
      const latlng = [geo.lat, geo.lng];
      const color = colorOf(m.side);

      let layer = this.missileLayers.get(m.id);
      const icon = L.divIcon({
        className: 'duel-missile-icon',
        html: `<div style="transform: rotate(${90 - (m.heading || 0)}deg); font-size:14px; color:${color};
               text-shadow:0 0 6px #000;">🚀</div>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });

      if (!layer) {
        layer = L.marker(latlng, { icon, interactive: false, zIndexOffset: 800 }).addTo(this.map);
        this.missileLayers.set(m.id, layer);
      } else {
        layer.setLatLng(latlng);
        layer.setIcon(icon);
      }
    }
    for (const [id, layer] of this.missileLayers) {
      if (!activeMissileIds.has(id)) {
        this.map.removeLayer(layer);
        this.missileLayers.delete(id);
      }
    }
  }

  /**
   * 空战双机实时标签：与「起飞点」区分，随推演实时跟随
   * 红方 ▲ / 蓝方 ◆，并标注机型、高度与速度
   * @param {Array} entities - 仿真实体（duel 模式下即双方战机）
   */
  updateDuelAircraft(entities = []) {
    if (!this.map) return;

    const activeIds = new Set();
    for (const e of entities) {
      if (!e || !e.side || !this.isAirType(e)) continue;
      activeIds.add(e.id);

      const isRed = e.side === 'red';
      const alive = (e.hp ?? 1) > 0;
      const shape = alive ? (isRed ? '▲' : '◆') : '✖';
      const kmh = Math.round((e.speed || 0) * 3.6);
      const text = alive
        ? `${shape} ${e.name || (isRed ? '红方' : '蓝方')} · ${Math.round(e.z || 0)}m · ${kmh}km/h`
        : `${shape} ${e.name || (isRed ? '红方' : '蓝方')} 已被击落`;

      const geo = this.simToGeo(e.x, e.y);
      const latlng = [geo.lat, geo.lng];
      const icon = L.divIcon({
        className: 'duel-air-tag-icon',
        html: `<div class="duel-air-tag ${isRed ? 'red' : 'blue'}${alive ? '' : ' down'}">${text}</div>`,
        iconSize: [132, 18],
        iconAnchor: [66, 30]
      });

      let layer = this.duelAircraftLayers.get(e.id);
      if (!layer) {
        layer = L.marker(latlng, { icon, interactive: false, zIndexOffset: 900 }).addTo(this.map);
        this.duelAircraftLayers.set(e.id, layer);
      } else {
        layer.setLatLng(latlng);
        layer.setIcon(icon);
      }
    }

    for (const [id, layer] of this.duelAircraftLayers) {
      if (!activeIds.has(id)) {
        this.map.removeLayer(layer);
        this.duelAircraftLayers.delete(id);
      }
    }
  }

  /**
   * 清空空战相关临时图层
   */
  clearDuelVisuals() {
    if (!this.map) return;
    this.trailLayers.forEach(layer => this.map.removeLayer(layer));
    this.trailLayers.clear();
    this.missileLayers.forEach(layer => this.map.removeLayer(layer));
    this.missileLayers.clear();
    this.duelAircraftLayers.forEach(layer => this.map.removeLayer(layer));
    this.duelAircraftLayers.clear();
  }

  destroy() {
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }

  // 切换底图
  switchBaseLayer(type) {
    if (this.baseLayers[type] && this.baseLayers[type] !== this.baseLayer) {
      this.map.removeLayer(this.baseLayer);
      this.baseLayer = this.baseLayers[type];
      this.baseLayer.addTo(this.map);
      this.baseLayer.setZIndex(-1); // 确保底图在最下层

      // 更新离线模式状态
      this.offlineMode = (type === 'offline');
    }
  }

  // ========== 离线地图缓存功能 ==========

  // 初始化离线缓存
  initOfflineCache() {
    // 检查是否支持IndexedDB
    if (!window.indexedDB) {
      console.warn('浏览器不支持IndexedDB，离线缓存功能不可用');
      return;
    }

    this.dbName = 'SimCombatMapCache';
    this.dbVersion = 1;
    this.tileStoreName = 'tiles';
    this.db = null;

    // 打开数据库
    const request = indexedDB.open(this.dbName, this.dbVersion);

    request.onerror = (event) => {
      console.error('离线缓存数据库打开失败:', event.target.error);
    };

    request.onsuccess = (event) => {
      this.db = event.target.result;
      console.log('离线缓存数据库已打开');
    };

    request.onupgradeneeded = (event) => {
      const db = event.target.result;
      // 创建瓦片存储对象
      if (!db.objectStoreNames.contains(this.tileStoreName)) {
        const store = db.createObjectStore(this.tileStoreName, { keyPath: 'id' });
        store.createIndex('timestamp', 'timestamp', { unique: false });
        console.log('创建离线缓存存储对象');
      }
    };
  }

  // 生成统一的 tile ID
  getTileId(coords, layerType = null) {
    const type = layerType || this.getBaseLayerType();
    // 离线/空白平面模式下默认使用标准地图的缓存 key
    const keyType = (type === 'offline' || type === 'blank') ? 'standard' : type;
    return `${keyType}_${coords.z}_${coords.x}_${coords.y}`;
  }

  // 缓存瓦片到本地
  async cacheTile(url, blob, coords) {
    if (!this.db) return;

    const tileId = this.getTileId(coords);
    const data = {
      id: tileId,
      url: url,
      blob: blob,
      timestamp: Date.now(),
      zoom: coords.z,
      x: coords.x,
      y: coords.y
    };

    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction([this.tileStoreName], 'readwrite');
      const store = transaction.objectStore(this.tileStoreName);
      const request = store.put(data);

      request.onsuccess = () => resolve();
      request.onerror = () => reject(request.error);
    });
  }

  // 从本地缓存获取瓦片 - 增强版：尝试多种缓存类型
  async getCachedTile(url, coords) {
    if (!this.db) return null;

    // 首先尝试当前底图类型
    const primaryTileId = this.getTileId(coords);
    let result = await this.getCachedTileById(primaryTileId);
    if (result) return result;

    // 如果在离线模式下，尝试其他缓存类型
    const currentType = this.getBaseLayerType();
    if (currentType === 'offline') {
      const typesToTry = ['standard', 'satellite', 'terrain'];
      for (const type of typesToTry) {
        if (type === primaryTileId.split('_')[0]) continue; // 跳过已尝试的类型
        const altTileId = this.getTileId(coords, type);
        result = await this.getCachedTileById(altTileId);
        if (result) {
          console.log(`使用 ${type} 类型的缓存瓦片替代`);
          return result;
        }
      }
    }

    return null;
  }

  // 根据 tileId 获取缓存
  async getCachedTileById(tileId) {
    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction([this.tileStoreName], 'readonly');
      const store = transaction.objectStore(this.tileStoreName);
      const request = store.get(tileId);

      request.onsuccess = () => {
        const result = request.result;
        if (result && result.blob) {
          resolve(URL.createObjectURL(result.blob));
        } else {
          resolve(null);
        }
      };
      request.onerror = () => reject(request.error);
    });
  }

  // 清理过期缓存（默认保留30天）
  async clearOldCache(maxAge = 30 * 24 * 60 * 60 * 1000) {
    if (!this.db) return;

    const cutoff = Date.now() - maxAge;

    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction([this.tileStoreName], 'readwrite');
      const store = transaction.objectStore(this.tileStoreName);
      const index = store.index('timestamp');
      const range = IDBKeyRange.upperBound(cutoff);
      const request = index.openCursor(range);

      request.onsuccess = (event) => {
        const cursor = event.target.result;
        if (cursor) {
          store.delete(cursor.primaryKey);
          cursor.continue();
        } else {
          console.log('清理过期缓存完成');
          resolve();
        }
      };
      request.onerror = () => reject(request.error);
    });
  }

  // 获取缓存统计信息
  async getCacheStats() {
    if (!this.db) return null;

    return new Promise((resolve, reject) => {
      const transaction = this.db.transaction([this.tileStoreName], 'readonly');
      const store = transaction.objectStore(this.tileStoreName);
      const countRequest = store.count();

      countRequest.onsuccess = () => {
        resolve({
          tileCount: countRequest.result,
          dbName: this.dbName
        });
      };
      countRequest.onerror = () => reject(countRequest.error);
    });
  }

  // 设置离线模式
  setOfflineMode(enabled) {
    this.offlineMode = enabled;
    if (enabled) {
      this.switchBaseLayer('offline');
      console.log('切换到离线地图模式');
    } else {
      this.switchBaseLayer('standard');
      console.log('切换到在线地图模式');
    }
    return this.offlineMode;
  }

  // 预缓存指定区域和缩放级别的地图
  async prefetchArea(bounds, minZoom, maxZoom) {
    console.log(`开始预缓存区域: ${bounds.toBBoxString()}, 级别: ${minZoom}-${maxZoom}`);

    const tiles = [];
    for (let z = minZoom; z <= maxZoom; z++) {
      const northEast = bounds.getNorthEast();
      const southWest = bounds.getSouthWest();

      // 计算瓦片坐标范围
      const minX = Math.floor((southWest.lng + 180) / 360 * Math.pow(2, z));
      const maxX = Math.floor((northEast.lng + 180) / 360 * Math.pow(2, z));
      const minY = Math.floor((1 - Math.log(Math.tan(northEast.lat * Math.PI / 180) + 1 / Math.cos(northEast.lat * Math.PI / 180)) / Math.PI) / 2 * Math.pow(2, z));
      const maxY = Math.floor((1 - Math.log(Math.tan(southWest.lat * Math.PI / 180) + 1 / Math.cos(southWest.lat * Math.PI / 180)) / Math.PI) / 2 * Math.pow(2, z));

      for (let x = minX; x <= maxX; x++) {
        for (let y = minY; y <= maxY; y++) {
          tiles.push({ z, x, y });
        }
      }
    }

    console.log(`需要缓存 ${tiles.length} 个瓦片`);

    // 实际下载并缓存瓦片
    let cachedCount = 0;
    let failedCount = 0;

    // 批量下载，每次5个并发
    const batchSize = 5;
    for (let i = 0; i < tiles.length; i += batchSize) {
      const batch = tiles.slice(i, i + batchSize);
      const promises = batch.map(async (tile) => {
        try {
          // 构建瓦片URL（使用当前底图）
          const url = this.buildTileUrl(tile);

          // 检查是否已缓存
          const cached = await this.getCachedTile(url, tile);
          if (cached) {
            cachedCount++;
            return;
          }

          // 下载瓦片
          const response = await fetch(url);
          if (response.ok) {
            const blob = await response.blob();
            await this.cacheTile(url, blob, tile);
            cachedCount++;
          } else {
            failedCount++;
            console.warn(`下载瓦片失败: ${url}`);
          }
        } catch (error) {
          failedCount++;
          console.warn(`缓存瓦片失败: ${tile.z}/${tile.x}/${tile.y}`, error);
        }
      });

      await Promise.all(promises);

      // 每完成一批，发送进度更新（可用于UI显示）
      if ((i + batchSize) % 20 === 0 || i + batchSize >= tiles.length) {
        const progress = Math.min(((i + batchSize) / tiles.length) * 100, 100);
        console.log(`缓存进度: ${progress.toFixed(1)}% (${cachedCount}/${tiles.length})`);
      }
    }

    console.log(`缓存完成: ${cachedCount} 成功, ${failedCount} 失败`);

    // 触发自定义事件通知UI
    window.dispatchEvent(new CustomEvent('mapCacheComplete', {
      detail: { total: tiles.length, cached: cachedCount, failed: failedCount }
    }));

    return { total: tiles.length, cached: cachedCount, failed: failedCount };
  }

  // 构建瓦片URL
  buildTileUrl(coords, layerType = null) {
    // 根据当前底图类型构建URL
    const { z, x, y } = coords;
    const type = layerType || this.getBaseLayerType();

    switch (type) {
      case 'standard':
        const stdSubdomain = ['1', '2', '3', '4'][(x + y) % 4];
        return `https://webrd0${stdSubdomain}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`;
      case 'satellite':
        const satSubdomain = ['1', '2', '3', '4'][(x + y) % 4];
        return `https://webst0${satSubdomain}.is.autonavi.com/appmaptile?style=6&x=${x}&y=${y}&z=${z}`;
      case 'terrain':
        const terSubdomain = ['a', 'b', 'c'][(x + y) % 3];
        return `https://tiles.stadiamaps.com/tiles/stamen_terrain/${z}/${x}/${y}.png`;
      default:
        // 默认使用标准地图
        const defaultSubdomain = ['1', '2', '3', '4'][(x + y) % 4];
        return `https://webrd0${defaultSubdomain}.is.autonavi.com/appmaptile?lang=zh_cn&size=1&scale=1&style=8&x=${x}&y=${y}&z=${z}`;
    }
  }

  // 获取当前底图类型
  getBaseLayerType() {
    if (this.baseLayer === this.baseLayers.standard) return 'standard';
    if (this.baseLayer === this.baseLayers.satellite) return 'satellite';
    if (this.baseLayer === this.baseLayers.terrain) return 'terrain';
    if (this.baseLayer === this.baseLayers.offline) return 'offline';
    if (this.baseLayer === this.baseLayers.blank) return 'blank';
    return 'standard';
  }

  // ========== 路径绘制功能 ==========

  // 显示单位的路径
  showPath(entityId, pathPoints) {
    this.clearPath(entityId);

    if (!pathPoints || pathPoints.length < 2) return;

    // 将仿真坐标转为地理坐标
    const latlngs = pathPoints.map(p => {
      const geo = this.simToGeo(p.x, p.y);
      return [geo.lat, geo.lng];
    });

    // 绘制路径线
    const pathLine = L.polyline(latlngs, {
      color: '#ffd700',
      weight: 4,
      opacity: 0.8,
      dashArray: '10, 10',
      className: 'unit-path',
      smoothFactor: 1.5
    }).addTo(this.map);

    // 绘制路径点
    const markers = L.layerGroup().addTo(this.map);
    pathPoints.forEach((p, i) => {
      const geo = this.simToGeo(p.x, p.y);

      // 起点(绿色)、中间点(黄色)、终点(红色)
      let color = '#ffd700';
      let radius = 6;
      let label = `${i + 1}`;
      if (i === 0) {
        color = '#00ff00';
        radius = 8;
        label = '起';
      } else if (i === pathPoints.length - 1) {
        color = '#ff0000';
        radius = 8;
        label = '终';
      }

      const point = L.circleMarker([geo.lat, geo.lng], {
        radius: radius,
        fillColor: color,
        color: '#fff',
        weight: 2,
        fillOpacity: 0.9
      }).addTo(markers);

      // 添加序号标签
      point.bindTooltip(label, {
        permanent: true,
        direction: 'center',
        className: 'path-point-label'
      });

      // 添加悬停提示
      const waypointType = i === 0 ? '起点' : i === pathPoints.length - 1 ? '终点' : `途经点 ${i}`;
      point.bindPopup(`
        <div style="font-size:12px;">
          <b>${waypointType}</b><br/>
          坐标: (${Math.round(p.x)}, ${Math.round(p.y)})
        </div>
      `);
    });

    // 添加方向箭头标记（使用简单SVG）
    const arrows = L.layerGroup().addTo(this.map);
    for (let i = 0; i < latlngs.length - 1; i++) {
      const from = latlngs[i];
      const to = latlngs[i + 1];
      const mid = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2];
      const angle = Math.atan2(to[0] - from[0], to[1] - from[1]) * 180 / Math.PI + 90;

      const arrowIcon = L.divIcon({
        className: 'path-arrow',
        html: `<svg width="16" height="16" viewBox="0 0 16 16" style="transform: rotate(${angle}deg);">
          <path d="M8 2 L14 14 L8 10 L2 14 Z" fill="#ffd700" stroke="#fff" stroke-width="1"/>
        </svg>`,
        iconSize: [16, 16],
        iconAnchor: [8, 8]
      });

      L.marker(mid, { icon: arrowIcon }).addTo(arrows);
    }

    this.pathLayers.set(entityId, { line: pathLine, markers, arrows });
  }

  // 清除单位的路径显示
  clearPath(entityId) {
    const path = this.pathLayers.get(entityId);
    if (path) {
      this.map.removeLayer(path.line);
      this.map.removeLayer(path.markers);
      this.pathLayers.delete(entityId);
    }
  }

  // 清除所有路径
  clearAllPaths() {
    for (const [entityId, path] of this.pathLayers) {
      this.map.removeLayer(path.line);
      this.map.removeLayer(path.markers);
    }
    this.pathLayers.clear();
  }

  /** 销毁地图与动态图层（SceneAdapter.dispose 接口） */
  dispose() {
    this.clear();
    if (this.map) {
      this.map.remove();
      this.map = null;
    }
  }
}
