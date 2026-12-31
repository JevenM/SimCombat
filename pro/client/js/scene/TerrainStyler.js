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
    0: [0.224, 0.255, 0.318],
    1: [0.184, 0.290, 0.227],
    2: [0.290, 0.310, 0.337],
    3: [0.353, 0.318, 0.282],
    4: [0.173, 0.243, 0.314],
    5: [0.353, 0.325, 0.263],
    6: [0.239, 0.290, 0.227]
  };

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
            out.push(p1[0], p1[2] + yOffset, p1[1], p2[0], p2[2] + yOffset, p2[1]);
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
