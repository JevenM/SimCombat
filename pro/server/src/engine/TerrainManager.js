/**
 * TerrainManager - 地形管理系统
 * 参考：OneSAF地形架构 + Cesium地形量化思路
 * 功能：高程管理、地形类型、通行性计算、视野分析
 */
class TerrainManager {
  constructor(width = 10000, height = 10000, resolution = 100) {
    this.width = width;      // 地图宽度（米）
    this.height = height;    // 地图高度（米）
    this.resolution = resolution; // 栅格分辨率（米）
    this.cols = Math.ceil(width / resolution);
    this.rows = Math.ceil(height / resolution);

    // 地形数据栅格
    this.elevation = new Float32Array(this.cols * this.rows);    // 高程（米）
    this.terrainType = new Uint8Array(this.cols * this.rows);    // 地形类型
    this.cover = new Float32Array(this.cols * this.rows);        // 隐蔽系数 0-1
    this.passability = new Float32Array(this.cols * this.rows);  // 通行系数 0-1

    // 地形类型定义
    this.TERRAIN_TYPES = {
      PLAIN: 0,      // 平原
      FOREST: 1,     // 森林
      URBAN: 2,      // 城市
      MOUNTAIN: 3,   // 山地
      WATER: 4,      // 水域
      DESERT: 5,     // 沙漠
      SWAMP: 6       // 沼泽
    };

    // 默认地形参数：建筑(URBAN)为实体障碍，地面单位不可穿越，只能沿公路/巷道/草地机动
    this.terrainParams = {
      [this.TERRAIN_TYPES.PLAIN]:    { speedMod: 1.0, cover: 0.0, pass: 1.0 },   // 公路/空地
      [this.TERRAIN_TYPES.FOREST]:   { speedMod: 0.6, cover: 0.7, pass: 0.8 },   // 草地/林地
      [this.TERRAIN_TYPES.URBAN]:    { speedMod: 0.5, cover: 0.8, pass: 0.0 },   // 建筑物：不可通行
      [this.TERRAIN_TYPES.MOUNTAIN]: { speedMod: 0.3, cover: 0.5, pass: 0.4 },   // 山地：可通行但慢
      [this.TERRAIN_TYPES.WATER]:    { speedMod: 0.0, cover: 0.0, pass: 0.0 },   // 水域：地面不可通行
      [this.TERRAIN_TYPES.DESERT]:   { speedMod: 0.9, cover: 0.1, pass: 0.9 },
      [this.TERRAIN_TYPES.SWAMP]:    { speedMod: 0.2, cover: 0.3, pass: 0.2 }
    };

    this.generateDefaultTerrain();
  }

  // 生成默认地形（程序化生成）
  generateDefaultTerrain() {
    // 使用 Simplex Noise 简化版生成自然地形
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        const idx = y * this.cols + x;

        // 生成高程（多层噪声叠加）
        const nx = x / this.cols;
        const ny = y / this.rows;
        let elev = this.noise(nx * 3, ny * 3) * 100 +
                   this.noise(nx * 8, ny * 8) * 30 +
                   this.noise(nx * 20, ny * 20) * 5;

        // 边界降低（形成海岸效果）
        const borderDist = Math.min(
          x, y,
          this.cols - x, this.rows - y
        ) / Math.min(this.cols, this.rows) * 4;
        elev = elev * Math.min(1, borderDist);

        this.elevation[idx] = Math.max(0, elev);

        // 根据高程和噪声确定地形类型
        const forestNoise = this.noise(nx * 5 + 100, ny * 5 + 100);
        const urbanNoise = this.noise(nx * 10 + 200, ny * 10);

        if (elev < 2) {
          this.terrainType[idx] = this.TERRAIN_TYPES.WATER;
        } else if (elev > 80) {
          this.terrainType[idx] = this.TERRAIN_TYPES.MOUNTAIN;
        } else if (forestNoise > 0.3 && elev < 50) {
          this.terrainType[idx] = this.TERRAIN_TYPES.FOREST;
        } else if (urbanNoise > 0.7) {
          this.terrainType[idx] = this.TERRAIN_TYPES.URBAN;
        } else {
          this.terrainType[idx] = this.TERRAIN_TYPES.PLAIN;
        }

        // 计算隐蔽和通行系数
        this.updateCellParams(idx);
      }
    }
  }

  /**
   * 生成预置地形：mixed / plain / mountain / urban / desert
   * 地形参数（通行/隐蔽/速度）会随类型同步更新，直接影响地面单位机动与视野
   */
  generatePreset(preset = 'mixed') {
    if (preset === 'mixed' || !preset) {
      this.generateDefaultTerrain();
      return;
    }

    const T = this.TERRAIN_TYPES;
    for (let y = 0; y < this.rows; y++) {
      for (let x = 0; x < this.cols; x++) {
        const idx = y * this.cols + x;
        const nx = x / this.cols;
        const ny = y / this.rows;
        let elev = 0;
        let type = T.PLAIN;

        if (preset === 'plain') {
          elev = this.noise(nx * 4, ny * 4) * 18 + this.noise(nx * 12, ny * 12) * 4;
          type = this.noise(nx * 7 + 50, ny * 7 + 50) > 0.45 ? T.FOREST : T.PLAIN;
        } else if (preset === 'mountain') {
          const ridge = 1 - Math.abs(ny - 0.5) * 2;
          elev = Math.max(0, ridge * 260 + this.noise(nx * 6, ny * 6) * 90);
          type = elev > 150 ? T.MOUNTAIN : (elev < 8 ? T.WATER : T.FOREST);
        } else if (preset === 'urban') {
          elev = this.noise(nx * 3, ny * 3) * 8;
          // 密集巷道网：主干道每 16 格、小巷每 8 格，路宽 1~2 格，纵横贯通保证连通
          // 绿地(FOREST)紧贴小巷一侧，仍与路网相连；建筑(URBAN)为实体障碍不可穿越
          const mainRoad = (x % 16 < 2) || (y % 16 < 2);
          const alley = (x % 8 === 4) || (y % 8 === 4);
          const green = ((x % 8 === 5) || (x % 8 === 3)) && ((y % 8 === 4) || (y % 8 === 3));
          if (mainRoad || alley) {
            type = T.PLAIN;
          } else if (green) {
            type = T.FOREST;
          } else {
            type = T.URBAN; // 建筑物：不可通行
          }
        } else if (preset === 'desert') {
          elev = Math.abs(this.noise(nx * 5, ny * 5)) * 60;
          type = T.DESERT;
          const oasis = Math.hypot(nx - 0.72, ny - 0.3);
          if (oasis < 0.06) {
            elev = 0;
            type = T.WATER;
          }
        } else {
          elev = this.noise(nx * 3, ny * 3) * 80;
          type = T.PLAIN;
        }

        this.elevation[idx] = Math.max(0, elev);
        this.terrainType[idx] = type;
        this.updateCellParams(idx);
      }
    }
  }

  // 快速伪随机噪声（简化版Perlin噪声）
  noise(x, y) {
    const n = Math.floor(x) + Math.floor(y) * 57;
    const nn = (n << 13) ^ n;
    return (1.0 - ((nn * (nn * nn * 15731 + 789221) + 1376312589) & 0x7fffffff) / 1073741824.0);
  }

  // 更新单元格参数
  updateCellParams(idx) {
    const type = this.terrainType[idx];
    const elev = this.elevation[idx];
    const params = this.terrainParams[type];

    // 坡度计算（简化为与周围高程差异）
    this.cover[idx] = params.cover;
    this.passability[idx] = params.pass;

    // 高程变化影响坡度，进而影响通行
    if (type !== this.TERRAIN_TYPES.WATER) {
      const slope = this.calculateSlopeAtIndex(idx);
      if (slope > 30) {
        this.passability[idx] *= 0.5;
        this.cover[idx] = Math.min(1, this.cover[idx] + 0.2);
      }
    }
  }

  // 计算坡度（度）
  calculateSlopeAtIndex(idx) {
    const x = idx % this.cols;
    const y = Math.floor(idx / this.cols);
    if (x === 0 || x === this.cols - 1 || y === 0 || y === this.rows - 1) return 0;

    const dx = (this.elevation[y * this.cols + (x + 1)] -
                this.elevation[y * this.cols + (x - 1)]) / (2 * this.resolution);
    const dy = (this.elevation[(y + 1) * this.cols + x] -
                this.elevation[(y - 1) * this.cols + x]) / (2 * this.resolution);

    return Math.atan(Math.sqrt(dx * dx + dy * dy)) * 180 / Math.PI;
  }

  // 世界坐标转栅格索引
  worldToGrid(x, y) {
    const gx = Math.floor(x / this.resolution);
    const gy = Math.floor(y / this.resolution);
    if (gx < 0 || gx >= this.cols || gy < 0 || gy >= this.rows) return -1;
    return gy * this.cols + gx;
  }

  // 栅格索引转世界坐标（中心点）
  gridToWorld(idx) {
    const gx = idx % this.cols;
    const gy = Math.floor(idx / this.cols);
    return {
      x: (gx + 0.5) * this.resolution,
      y: (gy + 0.5) * this.resolution
    };
  }

  // 获取位置高程
  getElevation(x, y) {
    const idx = this.worldToGrid(x, y);
    return idx >= 0 ? this.elevation[idx] : 0;
  }

  // 获取地形类型
  getTerrainType(x, y) {
    const idx = this.worldToGrid(x, y);
    return idx >= 0 ? this.terrainType[idx] : this.TERRAIN_TYPES.PLAIN;
  }

  // 获取地形参数
  getTerrainParams(x, y) {
    const idx = this.worldToGrid(x, y);
    if (idx < 0) return { speedMod: 1, cover: 0, pass: 1, elevation: 0, type: 0, typeName: 'PLAIN' };

    const type = this.terrainType[idx];
    const params = this.terrainParams[type] || this.terrainParams[this.TERRAIN_TYPES.PLAIN];

    return {
      type: type,
      typeName: Object.keys(this.TERRAIN_TYPES).find(k => this.TERRAIN_TYPES[k] === type) || 'PLAIN',
      speedMod: params.speedMod,
      cover: this.cover[idx],
      pass: this.passability[idx],
      elevation: this.elevation[idx]
    };
  }

  /**
   * 判断某机动类型能否进入指定地形
   * 空中单位不受限制；舰艇只能在水域；地面单位不能进入水域。
   */
  isPassableFor(x, y, mobilityType = 'wheeled') {
    const type = this.getTerrainType(x, y);
    if (mobilityType === 'flight') return true;
    if (mobilityType === 'naval') return type === this.TERRAIN_TYPES.WATER;
    return type !== this.TERRAIN_TYPES.WATER && this.getTerrainParams(x, y).pass > 0;
  }

  /**
   * 寻找距离指定位置最近的可通行位置
   */
  findNearestPassable(x, y, mobilityType = 'wheeled', maxRadius = 3000) {
    if (this.isPassableFor(x, y, mobilityType)) return { x, y };
    for (let radius = this.resolution; radius <= maxRadius; radius += this.resolution) {
      for (let i = 0; i < 16; i++) {
        const angle = (i / 16) * Math.PI * 2;
        const nx = Math.max(0, Math.min(this.width, x + Math.cos(angle) * radius));
        const ny = Math.max(0, Math.min(this.height, y + Math.sin(angle) * radius));
        if (this.isPassableFor(nx, ny, mobilityType)) return { x: nx, y: ny };
      }
    }
    return null;
  }

  /**
   * 为想定单位寻找地形适配的部署点。
   * 预设位置本身合适时保留原阵型；不适合该机动类型时由近及远寻找适配地形，
   * 并避开不可通行区域与已部署单位（舰艇仅水域、地面单位不进水）。
   */
  findDeploymentSpot(x, y, mobilityType = 'wheeled', occupied = [], maxRadius = 3000) {
    const T = this.TERRAIN_TYPES;
    if (mobilityType === 'flight') return { x, y };

    const suitability = (type) => {
      if (mobilityType === 'naval') return type === T.WATER ? 1 : 0;
      switch (type) {
        case T.PLAIN:
          return 1;
        case T.DESERT:
          return 0.9;
        case T.URBAN:
          return mobilityType === 'foot' ? 0.9 : 0.75;
        case T.FOREST:
          if (mobilityType === 'foot') return 0.9;
          if (mobilityType === 'tracked') return 0.8;
          return 0.5;
        case T.MOUNTAIN:
          if (mobilityType === 'foot') return 0.6;
          if (mobilityType === 'tracked') return 0.5;
          return 0.2;
        case T.SWAMP:
          return mobilityType === 'foot' ? 0.4 : 0.12;
        case T.WATER:
          return 0;
        default:
          return 0.5;
      }
    };

    const evaluate = (nx, ny) => {
      if (!this.isPassableFor(nx, ny, mobilityType)) return -Infinity;
      for (const p of occupied) {
        if (Math.hypot(nx - p.x, ny - p.y) < 120) return -Infinity;
      }
      return suitability(this.getTerrainType(nx, ny));
    };

    // 预设位置适合该地形时直接保留，避免破坏想定阵型与阵营分布
    if (evaluate(x, y) >= 0.9) return { x, y };

    // 在附近候选点中按「地形适宜度 - 距离惩罚」打分，选最优而非第一个，
    // 让装甲/车辆优先沿公路、巷道部署，步兵可用草地，避免落点随机
    let best = null;
    let bestScore = -Infinity;
    for (let radius = this.resolution; radius <= maxRadius; radius += this.resolution) {
      const samples = Math.max(16, Math.round((radius / this.resolution) * 8));
      for (let i = 0; i < samples; i++) {
        const angle = (i / samples) * Math.PI * 2;
        const nx = Math.max(0, Math.min(this.width, x + Math.cos(angle) * radius));
        const ny = Math.max(0, Math.min(this.height, y + Math.sin(angle) * radius));
        const score = evaluate(nx, ny) - radius / maxRadius;
        if (score > bestScore) {
          bestScore = score;
          best = { x: nx, y: ny };
        }
      }
      // 已在近距离找到高分位置时无需继续扩大搜索
      if (best && bestScore > 0.75 && radius >= this.resolution * 3) break;
    }
    if (best && bestScore > -Infinity) return best;

    // 找不到适配地形时退回最近可通行位置（舰艇放宽到最近水域）
    return this.findNearestPassable(x, y, mobilityType, Math.max(this.width, this.height));
  }

  // 计算移动速度修正
  getMovementSpeedModifier(x, y, mobilityType = 'wheeled') {
    // 空中单位不受地形通行性与地物影响（否则水域/山地 pass=0 会让战机无法移动）
    if (mobilityType === 'flight') return 1;
    if (mobilityType === 'naval') {
      return this.getTerrainType(x, y) === this.TERRAIN_TYPES.WATER ? 1 : 0;
    }

    const params = this.getTerrainParams(x, y);
    if (params.pass <= 0) return 0;

    // 不同机动类型对不同地形的适应性
    const mobilityMods = {
      foot: { [this.TERRAIN_TYPES.FOREST]: 0.9, [this.TERRAIN_TYPES.MOUNTAIN]: 0.6, [this.TERRAIN_TYPES.SWAMP]: 0.4 },
      wheeled: { [this.TERRAIN_TYPES.FOREST]: 0.5, [this.TERRAIN_TYPES.MOUNTAIN]: 0.2 },
      tracked: { [this.TERRAIN_TYPES.FOREST]: 0.8, [this.TERRAIN_TYPES.MOUNTAIN]: 0.5 },
      flight: {},
      naval: { [this.TERRAIN_TYPES.WATER]: 1.0 }
    };

    const typeMod = mobilityMods[mobilityType]?.[params.type] ?? params.speedMod;
    return typeMod * params.pass;
  }

  // 视线检测（LOS - Line of Sight）
  hasLineOfSight(x1, y1, x2, y2, height1 = 2, height2 = 2) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.ceil(dist / this.resolution);

    const elev1 = this.getElevation(x1, y1) + height1;
    const elev2 = this.getElevation(x2, y2) + height2;

    for (let i = 1; i < steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      const groundElev = this.getElevation(x, y);
      const lineElev = elev1 + (elev2 - elev1) * t;

      // 如果地面高于视线，则遮挡
      if (groundElev > lineElev) {
        return false;
      }
    }
    return true;
  }

  // 视线受地形影响程度（0-1，1为完全可见）
  getVisibilityFactor(x1, y1, x2, y2) {
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.ceil(dist / this.resolution);
    let obstruction = 0;

    for (let i = 0; i <= steps; i++) {
      const t = i / steps;
      const x = x1 + (x2 - x1) * t;
      const y = y1 + (y2 - y1) * t;
      const params = this.getTerrainParams(x, y);
      obstruction = Math.max(obstruction, params.cover * (1 - t * 0.5));
    }

    return Math.max(0, 1 - obstruction);
  }

  /**
   * A* 寻路：按机动类型绕开建筑/水域等障碍，返回世界坐标路径点数组。
   * 空中单位走直线；起点或终点不可通行时吸附到最近可通行格。
   */
  findPath(startX, startY, endX, endY, mobilityType = 'wheeled') {
    if (mobilityType === 'flight') return [{ x: endX, y: endY }];

    const cols = this.cols;
    const rows = this.rows;
    const total = cols * rows;
    const toIdx = (gx, gy) => gy * cols + gx;
    const inBounds = (gx, gy) => gx >= 0 && gx < cols && gy >= 0 && gy < rows;
    const passableIdx = (idx) => {
      const gx = idx % cols;
      const gy = Math.floor(idx / cols);
      const wx = (gx + 0.5) * this.resolution;
      const wy = (gy + 0.5) * this.resolution;
      return this.isPassableFor(wx, wy, mobilityType);
    };

    let start = this.worldToGrid(startX, startY);
    let goal = this.worldToGrid(endX, endY);
    if (start < 0 || goal < 0) return null;

    // 在格子网格上吸附到最近可通行格，保持与 passableIdx 判定一致
    const nearestPassableGrid = (idx) => {
      if (passableIdx(idx)) return idx;
      const gx = idx % cols;
      const gy = Math.floor(idx / cols);
      for (let radius = 1; radius < Math.max(cols, rows); radius++) {
        for (let dy = -radius; dy <= radius; dy++) {
          for (let dx = -radius; dx <= radius; dx++) {
            if (Math.max(Math.abs(dx), Math.abs(dy)) !== radius) continue;
            const nx = gx + dx;
            const ny = gy + dy;
            if (!inBounds(nx, ny)) continue;
            const nIdx = toIdx(nx, ny);
            if (passableIdx(nIdx)) return nIdx;
          }
        }
      }
      return -1;
    };

    start = nearestPassableGrid(start);
    goal = nearestPassableGrid(goal);
    if (start < 0 || goal < 0) return null;
    if (start === goal) return [this.gridToWorld(goal)];

    const gScore = new Float64Array(total).fill(Infinity);
    const fScore = new Float64Array(total).fill(Infinity);
    const cameFrom = new Int32Array(total).fill(-1);
    const closed = new Uint8Array(total);
    const heuristic = (idx) => {
      const gx = idx % cols;
      const gy = Math.floor(idx / cols);
      const tx = goal % cols;
      const ty = Math.floor(goal / cols);
      return Math.abs(gx - tx) + Math.abs(gy - ty);
    };

    const open = [start];
    gScore[start] = 0;
    fScore[start] = heuristic(start);
    const dirs = [[1,0],[-1,0],[0,1],[0,-1],[1,1],[1,-1],[-1,1],[-1,-1]];

    while (open.length > 0) {
      let bestPos = 0;
      for (let i = 1; i < open.length; i++) {
        if (fScore[open[i]] < fScore[open[bestPos]]) bestPos = i;
      }
      const current = open.splice(bestPos, 1)[0];
      if (current === goal) {
        const path = [];
        let node = current;
        while (node !== -1) {
          path.push(this.gridToWorld(node));
          node = cameFrom[node];
        }
        path.reverse();
        path.push({ x: endX, y: endY });
        return path;
      }
      closed[current] = 1;

      const cx = current % cols;
      const cy = Math.floor(current / cols);
      for (const [dx, dy] of dirs) {
        const nx = cx + dx;
        const ny = cy + dy;
        if (!inBounds(nx, ny)) continue;
        const nIdx = toIdx(nx, ny);
        if (closed[nIdx] || !passableIdx(nIdx)) continue;
        // 斜向移动要求两侧正交格也可通行，避免贴建筑拐角穿行
        if (dx !== 0 && dy !== 0) {
          if (!passableIdx(toIdx(cx + dx, cy)) || !passableIdx(toIdx(cx, cy + dy))) continue;
        }
        const step = (dx !== 0 && dy !== 0) ? 1.414 : 1;
        const tentative = gScore[current] + step;
        if (tentative < gScore[nIdx]) {
          cameFrom[nIdx] = current;
          gScore[nIdx] = tentative;
          fScore[nIdx] = tentative + heuristic(nIdx);
          if (!open.includes(nIdx)) open.push(nIdx);
        }
      }
    }
    return null;
  }

  // 从外部数据加载地形（GeoTIFF格式简化版）
  loadFromData(elevationData, terrainTypeData) {
    if (elevationData.length === this.elevation.length) {
      this.elevation.set(elevationData);
    }
    if (terrainTypeData && terrainTypeData.length === this.terrainType.length) {
      this.terrainType.set(terrainTypeData);
    }
    // 重新计算参数
    for (let i = 0; i < this.cols * this.rows; i++) {
      this.updateCellParams(i);
    }
  }

  // 导出地形数据
  exportTerrain() {
    return {
      width: this.width,
      height: this.height,
      resolution: this.resolution,
      cols: this.cols,
      rows: this.rows,
      elevation: Array.from(this.elevation),
      terrainType: Array.from(this.terrainType)
    };
  }
}

module.exports = TerrainManager;
