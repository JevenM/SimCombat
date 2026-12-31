/**
 * TerrainStyler - 3D 地形着色与等高线的纯计算工具
 * 不依赖 DOM / WebGL，便于 View3D 复用与单元测试。
 */
class TerrainStyler {
  /**
   * 计算每格坡度（度），中心差分公式与服务端 TerrainManager 保持一致
   */
  static computeSlopeField(data) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    const result = new Float32Array(Math.max(0, cols * rows));
    if (!cols || !rows || !elevation || elevation.length < cols * rows) return result;

    const width = Number(data.width) || 10000;
    const cell = width / cols;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        if (x === 0 || x === cols - 1 || y === 0 || y === rows - 1) {
          result[idx] = 0;
          continue;
        }
        const dx = (elevation[y * cols + (x + 1)] - elevation[y * cols + (x - 1)]) / (2 * cell);
        const dy = (elevation[(y + 1) * cols + x] - elevation[(y - 1) * cols + x]) / (2 * cell);
        result[idx] = Math.atan(Math.sqrt(dx * dx + dy * dy)) * 180 / Math.PI;
      }
    }
    return result;
  }

  /** 光照晕渲系数：西北方向来光，与坡向/坡度相关 */
  static computeHillshade(data, slope) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    const shade = new Float32Array(Math.max(0, cols * rows));
    if (!cols || !rows || !elevation) return shade;
    const width = Number(data.width) || 10000;
    const cell = width / cols;

    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const xl = Math.max(0, x - 1);
        const xr = Math.min(cols - 1, x + 1);
        const yu = Math.max(0, y - 1);
        const yd = Math.min(rows - 1, y + 1);
        const dzdx = (elevation[y * cols + xr] - elevation[y * cols + xl]) / ((xr - xl) * cell || 1);
        const dzdy = (elevation[yd * cols + x] - elevation[yu * cols + x]) / ((yd - yu) * cell || 1);
        // 法线 (nx, 1, nz) 与光方向 (-0.6, 0.7, -0.6) 的点积
        const nx = -dzdx;
        const nz = -dzdy;
        const len = Math.sqrt(nx * nx + 1 + nz * nz) || 1;
        const lambert = Math.max(0, (nx * -0.6 + 0.7 + nz * -0.6) / len) / 0.7;
        const steep = Math.min(1, (slope?.[idx] || 0) / 45);
        shade[idx] = Math.max(0.55, Math.min(1.2, 0.72 + 0.28 * lambert - 0.12 * steep));
      }
    }
    return shade;
  }

  static _mix(c1, c2, t) {
    return [
      c1[0] + (c2[0] - c1[0]) * t,
      c1[1] + (c2[1] - c1[1]) * t,
      c1[2] + (c2[2] - c1[2]) * t
    ];
  }

  static _elevationRamp(t) {
    const stops = [
      [0.00, [0.16, 0.28, 0.22]],
      [0.25, [0.28, 0.42, 0.26]],
      [0.50, [0.55, 0.48, 0.30]],
      [0.75, [0.62, 0.52, 0.44]],
      [1.00, [0.86, 0.85, 0.82]]
    ];
    const v = Math.max(0, Math.min(1, t));
    for (let i = 0; i < stops.length - 1; i++) {
      const [t0, c0] = stops[i];
      const [t1, c1] = stops[i + 1];
      if (v <= t1) return TerrainStyler._mix(c0, c1, (v - t0) / (t1 - t0));
    }
    return stops[stops.length - 1][1].slice();
  }

  static _slopeColor(deg) {
    if (deg <= 10) return [0.18, 0.49, 0.31];
    if (deg <= 20) return [0.79, 0.71, 0.35];
    if (deg <= 30) return [0.79, 0.48, 0.23];
    return [0.75, 0.22, 0.17];
  }

  static TYPE_PALETTE = {
    0: [0.36, 0.52, 0.30],
    1: [0.16, 0.34, 0.18],
    2: [0.48, 0.48, 0.50],
    3: [0.48, 0.40, 0.31],
    4: [0.16, 0.34, 0.48],
    5: [0.76, 0.66, 0.44],
    6: [0.27, 0.33, 0.20]
  };

  /** 地形类型元数据（与 TerrainManager.TERRAIN_TYPES 一一对应） */
  static TERRAIN_TYPES = [
    { id: 0, key: 'PLAIN', name: '平原 / 道路', color: '#90EE90', meaning: '通行顺畅' },
    { id: 1, key: 'FOREST', name: '森林 / 林地', color: '#228B22', meaning: '隐蔽高 · 减速' },
    { id: 2, key: 'URBAN', name: '城市 / 建筑', color: '#808080', meaning: '地面不可通行' },
    { id: 3, key: 'MOUNTAIN', name: '山地', color: '#8B4513', meaning: '通行慢 · 可掩护' },
    { id: 4, key: 'WATER', name: '水域', color: '#4A5568', meaning: '地面禁行 · 海军可达' },
    { id: 5, key: 'DESERT', name: '沙漠', color: '#F4E4C1', meaning: '基本顺畅 · 隐蔽低' },
    { id: 6, key: 'SWAMP', name: '沼泽', color: '#556B2F', meaning: '泥泞难行' }
  ];

  /** 2D 地图地形叠加配色（与图例保持一致） */
  static MAP2D_PALETTE = {
    0: '#90EE90',
    1: '#228B22',
    2: '#808080',
    3: '#8B4513',
    4: '#4A5568',
    5: '#F4E4C1',
    6: '#556B2F'
  };

  /** 将归一化 RGB 转为 #RRGGBB */
  static rgbToHex(rgb) {
    if (!Array.isArray(rgb) || rgb.length < 3) return '#888888';
    return '#' + rgb.slice(0, 3).map(v => {
      const n = Math.max(0, Math.min(255, Math.round(Number(v) * 255)));
      return n.toString(16).padStart(2, '0');
    }).join('').toUpperCase();
  }

  /**
   * 生成顶点颜色（RGB，长度 cols*rows*3）
   * mode: 'type' 地形类型 | 'elevation' 高程分层 | 'slope' 坡度着色
   */
  static buildSurfaceColors(data, mode = 'type', slope = null, shade = null) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    const terrainType = data?.terrainType;
    const colors = new Float32Array(Math.max(0, cols * rows * 3));
    if (!cols || !rows || !elevation) return colors;

    const slopeField = slope || TerrainStyler.computeSlopeField(data);
    const shadeField = shade || TerrainStyler.computeHillshade(data, slopeField);
    let minElev = Infinity;
    let maxElev = -Infinity;
    for (let i = 0; i < cols * rows; i++) {
      const v = elevation[i] || 0;
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }
    const span = Math.max(1, maxElev - minElev);

    for (let i = 0; i < cols * rows; i++) {
      const elev = elevation[i] || 0;
      let rgb;
      if (mode === 'elevation') {
        rgb = TerrainStyler._elevationRamp((elev - minElev) / span);
      } else if (mode === 'slope') {
        rgb = TerrainStyler._slopeColor(slopeField[i] || 0);
      } else {
        rgb = TerrainStyler.TYPE_PALETTE[terrainType?.[i] ?? 0] || TerrainStyler.TYPE_PALETTE[0];
        const elevShade = Math.max(0.75, Math.min(1.25, 0.75 + elev / 500));
        rgb = [rgb[0] * elevShade, rgb[1] * elevShade, rgb[2] * elevShade];
        // 局部凹凸明暗（山脊提亮、山谷压暗），增强地形立体层次
        if (cols > 2 && rows > 2) {
          const x = i % cols;
          const y = Math.floor(i / cols);
          const xl = Math.max(0, x - 1);
          const xr = Math.min(cols - 1, x + 1);
          const yu = Math.max(0, y - 1);
          const yd = Math.min(rows - 1, y + 1);
          const avg = (elevation[y * cols + xl] + elevation[y * cols + xr] +
            elevation[yu * cols + x] + elevation[yd * cols + x]) / 4;
          const curv = Math.max(-0.16, Math.min(0.2, ((elev - avg) / Math.max(10, span)) * 2.2));
          rgb = [rgb[0] * (1 + curv), rgb[1] * (1 + curv), rgb[2] * (1 + curv)];
        }
        // 高海拔山顶裸岩/雪线（仅山地类型，轻度混合，避免改变类型图例主色）
        if (terrainType?.[i] === 3) {
          const snowT = Math.max(0, Math.min(0.5, ((elev - (minElev + span * 0.72)) / Math.max(1, span * 0.28)) * 0.5));
          if (snowT > 0) rgb = TerrainStyler._mix(rgb, [0.82, 0.85, 0.88], snowT);
        }
      }
      const shadeValue = mode === 'type' ? Math.max(0.85, Math.min(1.15, shadeField[i] || 1)) : (shadeField[i] || 1);
      colors[i * 3] = Math.min(1, rgb[0] * shadeValue);
      colors[i * 3 + 1] = Math.min(1, rgb[1] * shadeValue);
      colors[i * 3 + 2] = Math.min(1, rgb[2] * shadeValue);
    }
    return colors;
  }

  static _edgePoint(edge, a, b, c, d, level, x0, y0, x1, y1) {
    const lerp = (p1, p2, v1, v2) => {
      const t = Math.abs(v2 - v1) < 1e-9 ? 0.5 : (level - v1) / (v2 - v1);
      return [p1[0] + (p2[0] - p1[0]) * t, p1[1] + (p2[1] - p1[1]) * t, level];
    };
    switch (edge) {
      case 0: return lerp([x0, y0], [x1, y0], a, b);
      case 1: return lerp([x1, y0], [x1, y1], b, c);
      case 2: return lerp([x0, y1], [x1, y1], d, c);
      default: return lerp([x0, y0], [x0, y1], a, d);
    }
  }

  /**
   * 双线性采样地形高程（与 3D 地形网格顶点插值一致）
   * @param {Object} data - 地形数据（cols/rows/width/height/elevation）
   * @param {number} x - 仿真 X
   * @param {number} y - 仿真 Y
   * @returns {number} 高程（米，未乘显示纵向比例）
   */
  static sampleElevation(data, x, y) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    if (!cols || !rows || !elevation || elevation.length < cols * rows) return 0;
    const width = Number(data.width) || 10000;
    const depth = Number(data.height) || 10000;
    const gx = Math.max(0, Math.min(cols - 1, ((Number(x) || 0) / width) * (cols - 1)));
    const gy = Math.max(0, Math.min(rows - 1, ((Number(y) || 0) / depth) * (rows - 1)));
    const x0 = Math.floor(gx);
    const y0 = Math.floor(gy);
    const x1 = Math.min(cols - 1, x0 + 1);
    const y1 = Math.min(rows - 1, y0 + 1);
    const tx = gx - x0;
    const ty = gy - y0;
    const e00 = Number(elevation[y0 * cols + x0]) || 0;
    const e10 = Number(elevation[y0 * cols + x1]) || 0;
    const e01 = Number(elevation[y1 * cols + x0]) || 0;
    const e11 = Number(elevation[y1 * cols + x1]) || 0;
    const top = e00 + (e10 - e00) * tx;
    const bottom = e01 + (e11 - e01) * tx;
    return top + (bottom - top) * ty;
  }

  // ==================== 高分辨率连续地形 ====================

  /** 确定性哈希值 [0,1) */
  static _hash2(ix, iy) {
    const n = Math.sin(ix * 127.1 + iy * 311.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  /** 平滑值噪声 [0,1] */
  static valueNoise2D(x, y) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = TerrainStyler._hash2(x0, y0);
    const b = TerrainStyler._hash2(x0 + 1, y0);
    const c = TerrainStyler._hash2(x0, y0 + 1);
    const d = TerrainStyler._hash2(x0 + 1, y0 + 1);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }

  /**
   * 多尺度微地形噪声（约 -1..1）：用于打破 50m 仿真栅格的平面感，
   * 在细分网格顶点与 2D 平滑晕渲中保持同一函数，保证地形起伏一致。
   */
  static detailReliefAt(x, y, width = 10000, height = 10000) {
    const nx = (Number(x) || 0) / (width || 10000);
    const ny = (Number(y) || 0) / (height || 10000);
    const n1 = TerrainStyler.valueNoise2D(nx * 38 + 13.7, ny * 38 + 7.3) - 0.5;
    const n2 = TerrainStyler.valueNoise2D(nx * 92 + 4.1, ny * 92 + 2.7) - 0.5;
    const ridge = 1 - Math.abs(TerrainStyler.valueNoise2D(nx * 56 + 21.3, ny * 56 + 11.9) * 2 - 1);
    return n1 * 0.62 + n2 * 0.22 + (ridge - 0.55) * 0.36;
  }

  static _catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 + (-p0 + 3 * p1 - 3 * p2 + p3) * t3);
  }

  /** 双三次 Catmull-Rom 采样粗栅格高程，得到连续曲面（比双线性更平滑，无三角折线感） */
  static sampleElevationCubic(data, x, y) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    if (!cols || !rows || !elevation || elevation.length < cols * rows) return 0;
    const width = Number(data.width) || 10000;
    const depth = Number(data.height) || 10000;
    const gx = Math.max(0, Math.min(cols - 1, ((Number(x) || 0) / width) * (cols - 1)));
    const gy = Math.max(0, Math.min(rows - 1, ((Number(y) || 0) / depth) * (rows - 1)));
    const ix = Math.floor(gx);
    const iy = Math.floor(gy);
    const tx = gx - ix;
    const ty = gy - iy;
    const at = (cx, cy) => {
      const c = Math.max(0, Math.min(cols - 1, cx));
      const r = Math.max(0, Math.min(rows - 1, cy));
      return Number(elevation[r * cols + c]) || 0;
    };
    const rowsY = [0, 0, 0, 0];
    for (let m = -1; m <= 2; m++) {
      const cy = iy + m;
      rowsY[m + 1] = TerrainStyler._catmullRom(at(ix - 1, cy), at(ix, cy), at(ix + 1, cy), at(ix + 2, cy), tx);
    }
    return Math.max(0, TerrainStyler._catmullRom(rowsY[0], rowsY[1], rowsY[2], rowsY[3], ty));
  }

  /** 读取坐标附近的粗栅格地形类型 */
  static nearestTerrainType(data, x, y) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    if (!cols || !rows || !data?.terrainType) return 0;
    const width = Number(data.width) || 10000;
    const depth = Number(data.height) || 10000;
    const c = Math.max(0, Math.min(cols - 1, Math.round(((Number(x) || 0) / width) * (cols - 1))));
    const r = Math.max(0, Math.min(rows - 1, Math.round(((Number(y) || 0) / depth) * (rows - 1))));
    return Number(data.terrainType[r * cols + c]) || 0;
  }

  /**
   * 由粗栅格生成高分辨率连续地形：
   * - Catmull-Rom 上采样高程（默认 2 倍 → 400×400 级顶点，约 25m 间距）
   * - 按地形类型与坡度叠加多尺度微起伏（水体/城镇保持平整，边界渐隐）
   * - 在细分网格上重新计算坡度与山体阴影，保证法线/光照连续
   */
  static buildRefinedTerrain(data, options = {}) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const srcElevation = data?.elevation;
    if (!cols || !rows || !srcElevation || srcElevation.length < cols * rows) return null;
    const width = Number(data.width) || 10000;
    const depth = Number(data.height) || 10000;
    const factor = Math.max(1, Math.min(3, Number(options.factor) || 2));
    const maxCols = Number(options.maxCols) || 401;
    const maxRows = Number(options.maxRows) || 401;
    const outCols = Math.min(maxCols, Math.max(2, (cols - 1) * factor + 1));
    const outRows = Math.min(maxRows, Math.max(2, (rows - 1) * factor + 1));
    const detailAmp = Number.isFinite(Number(options.detailAmp)) ? Number(options.detailAmp) : 2.6;
    const coarseSlope = options.coarseSlope || TerrainStyler.computeSlopeField(data);
    const count = outCols * outRows;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const typeAmp = [0.55, 1.35, 0, 2.5, 0, 0.75, 0.35];

    for (let r = 0; r < outRows; r++) {
      const y = (r / (outRows - 1)) * depth;
      const srcRow = Math.max(0, Math.min(rows - 1, Math.round((y / depth) * (rows - 1))));
      for (let c = 0; c < outCols; c++) {
        const x = (c / (outCols - 1)) * width;
        const idx = r * outCols + c;
        const type = TerrainStyler.nearestTerrainType(data, x, y);
        terrainType[idx] = type;
        const base = TerrainStyler.sampleElevationCubic(data, x, y);
        let amp = typeAmp[type] ?? 0.6;
        if (amp > 0 && detailAmp > 0) {
          const srcCol = Math.max(0, Math.min(cols - 1, Math.round((x / width) * (cols - 1))));
          const slope = coarseSlope[srcRow * cols + srcCol] || 0;
          amp *= 0.55 + Math.min(1.15, slope / 22);
          const edgeFade = Math.max(0, Math.min(1, Math.min(x, width - x, y, depth - y) / 280));
          elevation[idx] = Math.max(0, base + TerrainStyler.detailReliefAt(x, y, width, depth) * detailAmp * amp * edgeFade);
        } else {
          elevation[idx] = Math.max(0, base);
        }
      }
    }

    const refined = { cols: outCols, rows: outRows, width, height: depth, elevation, terrainType };
    refined.slope = TerrainStyler.computeSlopeField(refined);
    refined.shade = TerrainStyler.computeHillshade(refined, refined.slope);
    return refined;
  }

  /**
   * 为高分辨率地形生成顶点色（type/elevation/slope）：
   * 类型模式对相邻类型颜色做平滑混合避免边界硬切块，并叠加局部凹凸与高海拔雪线。
   */
  static buildRefinedColors(refined, mode = 'type') {
    const cols = Number(refined?.cols) || 0;
    const rows = Number(refined?.rows) || 0;
    const elevation = refined?.elevation;
    const terrainType = refined?.terrainType;
    const colors = new Float32Array(Math.max(0, cols * rows * 3));
    if (!cols || !rows || !elevation) return colors;
    const slopeField = refined.slope || TerrainStyler.computeSlopeField(refined);
    const shadeField = refined.shade || TerrainStyler.computeHillshade(refined, slopeField);
    let minElev = Infinity;
    let maxElev = -Infinity;
    for (let i = 0; i < cols * rows; i++) {
      const v = elevation[i] || 0;
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }
    const span = Math.max(1, maxElev - minElev);
    const palette = TerrainStyler.TYPE_PALETTE;

    for (let i = 0, i3 = 0; i < cols * rows; i++, i3 += 3) {
      const elev = elevation[i] || 0;
      let rgb;
      if (mode === 'elevation') {
        rgb = TerrainStyler._elevationRamp((elev - minElev) / span);
      } else if (mode === 'slope') {
        rgb = TerrainStyler._slopeColor(slopeField[i] || 0);
      } else {
        const x = i % cols;
        const y = Math.floor(i / cols);
        const own = palette[terrainType?.[i] ?? 0] || palette[0];
        // 与四邻域类型颜色混合，让地块边缘过渡更自然（大面积同类型区域不变）
        if (cols > 2 && rows > 2) {
          const xl = Math.max(0, x - 1);
          const xr = Math.min(cols - 1, x + 1);
          const yu = Math.max(0, y - 1);
          const yd = Math.min(rows - 1, y + 1);
          const cl = palette[terrainType?.[y * cols + xl] ?? 0] || palette[0];
          const cr = palette[terrainType?.[y * cols + xr] ?? 0] || palette[0];
          const cu = palette[terrainType?.[yu * cols + x] ?? 0] || palette[0];
          const cd = palette[terrainType?.[yd * cols + x] ?? 0] || palette[0];
          const mx = own[0] * 0.45 + (cl[0] + cr[0] + cu[0] + cd[0]) / 4 * 0.55;
          const my = own[1] * 0.45 + (cl[1] + cr[1] + cu[1] + cd[1]) / 4 * 0.55;
          const mz = own[2] * 0.45 + (cl[2] + cr[2] + cu[2] + cd[2]) / 4 * 0.55;
          rgb = [mx, my, mz];
        } else {
          rgb = [own[0], own[1], own[2]];
        }
        const elevShade = Math.max(0.75, Math.min(1.25, 0.75 + elev / 500));
        rgb = [rgb[0] * elevShade, rgb[1] * elevShade, rgb[2] * elevShade];
        // 细网格局部凹凸明暗（山脊提亮、山谷压暗）
        if (cols > 2 && rows > 2) {
          const xl = Math.max(0, x - 1);
          const xr = Math.min(cols - 1, x + 1);
          const yu = Math.max(0, y - 1);
          const yd = Math.min(rows - 1, y + 1);
          const avg = (elevation[y * cols + xl] + elevation[y * cols + xr] +
            elevation[yu * cols + x] + elevation[yd * cols + x]) / 4;
          const curv = Math.max(-0.16, Math.min(0.2, ((elev - avg) / Math.max(10, span)) * 1.9));
          rgb = [rgb[0] * (1 + curv), rgb[1] * (1 + curv), rgb[2] * (1 + curv)];
        }
        if (terrainType?.[i] === 3) {
          const snowT = Math.max(0, Math.min(0.5, ((elev - (minElev + span * 0.72)) / Math.max(1, span * 0.28)) * 0.5));
          if (snowT > 0) rgb = TerrainStyler._mix(rgb, [0.82, 0.85, 0.88], snowT);
        }
      }
      const shadeValue = mode === 'type'
        ? Math.max(0.84, Math.min(1.18, shadeField[i] || 1))
        : (shadeField[i] || 1);
      colors[i3] = Math.max(0, Math.min(1, rgb[0] * shadeValue));
      colors[i3 + 1] = Math.max(0, Math.min(1, rgb[1] * shadeValue));
      colors[i3 + 2] = Math.max(0, Math.min(1, rgb[2] * shadeValue));
    }
    return colors;
  }

  /**
   * Marching Squares 等高线：返回世界坐标线段顶点 [x,y,z, x,y,z, ...]
   * 坐标为仿真坐标系（x 向右、z 向下/向深、y 为高程），可直接加入 3D 场景
   */
  static buildContourPositions(data, options = {}) {
    const cols = Number(data?.cols) || 0;
    const rows = Number(data?.rows) || 0;
    const elevation = data?.elevation;
    if (!cols || !rows || cols < 2 || rows < 2 || !elevation) return new Float32Array(0);

    const width = Number(data.width) || 10000;
    const depth = Number(data.height) || 10000;
    const stepX = width / (cols - 1);
    const stepY = depth / (rows - 1);
    const interval = Math.max(1, Number(options.interval) || 50);
    const yOffset = Number(options.yOffset) || 0.6;
    const heightScale = Number(options.heightScale) || 1;

    let minElev = Infinity;
    let maxElev = -Infinity;
    for (let i = 0; i < cols * rows; i++) {
      const v = elevation[i] || 0;
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }

    // 边顺序：0 上、1 右、2 下、3 左
    const table = {
      0: [], 15: [],
      1: [3, 0], 2: [0, 1], 3: [3, 1], 4: [1, 2],
      5: [3, 0, 1, 2], 6: [0, 2], 7: [3, 2],
      8: [2, 3], 9: [2, 0], 10: [0, 1, 2, 3], 11: [2, 1],
      12: [1, 3], 13: [1, 0], 14: [0, 3]
    };

    const out = [];
    const firstLevel = Math.ceil(minElev / interval) * interval;
    for (let level = firstLevel; level < maxElev; level += interval) {
      for (let y = 0; y < rows - 1; y++) {
        for (let x = 0; x < cols - 1; x++) {
          const a = elevation[y * cols + x];
          const b = elevation[y * cols + x + 1];
          const c = elevation[(y + 1) * cols + x + 1];
          const d = elevation[(y + 1) * cols + x];
          const code = (a >= level ? 1 : 0) | (b >= level ? 2 : 0) |
            (c >= level ? 4 : 0) | (d >= level ? 8 : 0);
          const pairs = table[code];
          if (!pairs || pairs.length === 0) continue;
          const x0 = x * stepX;
          const x1 = (x + 1) * stepX;
          const y0 = y * stepY;
          const y1 = (y + 1) * stepY;
          for (let p = 0; p < pairs.length; p += 2) {
            const p1 = TerrainStyler._edgePoint(pairs[p], a, b, c, d, level, x0, y0, x1, y1);
            const p2 = TerrainStyler._edgePoint(pairs[p + 1], a, b, c, d, level, x0, y0, x1, y1);
            out.push(p1[0], p1[2] * heightScale + yOffset, p1[1], p2[0], p2[2] * heightScale + yOffset, p2[1]);
          }
        }
      }
    }
    return new Float32Array(out);
  }
}

if (typeof window !== 'undefined') {
  window.TerrainStyler = TerrainStyler;
}
