/**
 * ProceduralTerrainGenerator - 程序化地形预设生成器（确定性，无随机）
 * 为 mixed / plain / mountain / urban / desert 生成具有自然地貌结构的高程与地表类型：
 * 山脉/山脊、河谷与湖泊、河岸湿地、林地斑块、城镇路网与桥梁、沙丘/台地/绿洲等。
 * 输出 200×200（或调用方指定尺寸）源栅格，客户端 TerrainStyler 会进一步细分为连续曲面。
 */
class ProceduralTerrainGenerator {
  static T = { PLAIN: 0, FOREST: 1, URBAN: 2, MOUNTAIN: 3, WATER: 4, DESERT: 5, SWAMP: 6 };

  static PRESET_NAMES = {
    mixed: '混合地形（默认）',
    plain: '平原林地',
    mountain: '山地峡谷',
    urban: '城市街区',
    desert: '沙漠绿洲'
  };

  static _hash(ix, iy, seed = 0) {
    const n = Math.sin(ix * 127.1 + iy * 311.7 + seed * 74.7) * 43758.5453123;
    return n - Math.floor(n);
  }

  static noise(x, y, seed = 0) {
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const tx = x - x0;
    const ty = y - y0;
    const sx = tx * tx * (3 - 2 * tx);
    const sy = ty * ty * (3 - 2 * ty);
    const a = ProceduralTerrainGenerator._hash(x0, y0, seed);
    const b = ProceduralTerrainGenerator._hash(x0 + 1, y0, seed);
    const c = ProceduralTerrainGenerator._hash(x0, y0 + 1, seed);
    const d = ProceduralTerrainGenerator._hash(x0 + 1, y0 + 1, seed);
    return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
  }

  static fbm(x, y, octaves = 4, seed = 0) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let i = 0; i < octaves; i++) {
      sum += ProceduralTerrainGenerator.noise(fx, fy, seed + i * 17.3) * amp;
      norm += amp;
      amp *= 0.5;
      fx = fx * 2.03 + 1.7;
      fy = fy * 2.03 + 3.1;
    }
    return sum / norm;
  }

  static ridged(x, y, octaves = 4, seed = 0) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let fx = x;
    let fy = y;
    for (let i = 0; i < octaves; i++) {
      const n = ProceduralTerrainGenerator.noise(fx, fy, seed + i * 19.7);
      const r = 1 - Math.abs(n * 2 - 1);
      sum += r * r * amp;
      norm += amp;
      amp *= 0.5;
      fx = fx * 2.07 + 2.1;
      fy = fy * 2.07 + 1.3;
    }
    return sum / norm;
  }

  static clamp(v, a, b) {
    return Math.max(a, Math.min(b, v));
  }

  static smoothstep(a, b, x) {
    const t = ProceduralTerrainGenerator.clamp((x - a) / (b - a || 1e-9), 0, 1);
    return t * t * (3 - 2 * t);
  }

  static gauss(x, y, cx, cy, rx, ry) {
    const dx = (x - cx) / rx;
    const dy = (y - cy) / ry;
    return Math.exp(-(dx * dx + dy * dy));
  }

  static distToSegment(px, py, ax, ay, bx, by) {
    const dx = bx - ax;
    const dy = by - ay;
    const len2 = dx * dx + dy * dy || 1e-9;
    const t = ProceduralTerrainGenerator.clamp(((px - ax) * dx + (py - ay) * dy) / len2, 0, 1);
    return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
  }

  static distToPolyline(px, py, points) {
    let best = Infinity;
    for (let i = 0; i < points.length - 1; i++) {
      const d = ProceduralTerrainGenerator.distToSegment(
        px, py, points[i][0], points[i][1], points[i + 1][0], points[i + 1][1]
      );
      if (d < best) best = d;
    }
    return best;
  }

  /** 多源 BFS 计算每个单元到最近水体的近似距离（单位：栅格） */
  static computeWaterDistance(mask, cols, rows) {
    const count = cols * rows;
    const dist = new Float32Array(count).fill(1e6);
    const queue = new Int32Array(count);
    let head = 0;
    let tail = 0;
    for (let i = 0; i < count; i++) {
      if (mask[i]) {
        dist[i] = 0;
        queue[tail++] = i;
      }
    }
    while (head < tail) {
      const idx = queue[head++];
      const x = idx % cols;
      const y = (idx / cols) | 0;
      const nd = dist[idx] + 1;
      for (let dy = -1; dy <= 1; dy++) {
        const ny = y + dy;
        if (ny < 0 || ny >= rows) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= cols) continue;
          const ni = ny * cols + nx;
          if (nd < dist[ni]) {
            dist[ni] = nd;
            queue[tail++] = ni;
          }
        }
      }
    }
    return dist;
  }

  static computeSlopeField(elevation, cols, rows, width, height) {
    const slope = new Float32Array(cols * rows);
    const cellX = width / Math.max(1, cols - 1);
    const cellY = height / Math.max(1, rows - 1);
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const idx = y * cols + x;
        const xl = Math.max(0, x - 1);
        const xr = Math.min(cols - 1, x + 1);
        const yu = Math.max(0, y - 1);
        const yd = Math.min(rows - 1, y + 1);
        const dzdx = (elevation[y * cols + xr] - elevation[y * cols + xl]) / ((xr - xl) * cellX || 1);
        const dzdy = (elevation[yd * cols + x] - elevation[yu * cols + x]) / ((yd - yu) * cellY || 1);
        slope[idx] = Math.atan(Math.hypot(dzdx, dzdy)) * 180 / Math.PI;
      }
    }
    return slope;
  }

  /**
   * 生成地形
   * @returns {{elevation:Float32Array, terrainType:Uint8Array, meta:Object}}
   */
  static generate(preset, cols, rows, width = 10000, height = 10000) {
    const count = cols * rows;
    let result;
    if (preset === 'plain') result = ProceduralTerrainGenerator._generatePlain(cols, rows, count);
    else if (preset === 'mountain') result = ProceduralTerrainGenerator._generateMountain(cols, rows, count);
    else if (preset === 'urban') result = ProceduralTerrainGenerator._generateUrban(cols, rows, count);
    else if (preset === 'desert') result = ProceduralTerrainGenerator._generateDesert(cols, rows, count);
    else result = ProceduralTerrainGenerator._generateMixed(cols, rows, count);
    const elevation = result.elevation;
    for (let i = 0; i < count; i++) {
      if (!(elevation[i] >= 0)) elevation[i] = 0;
    }
    return {
      elevation,
      terrainType: result.terrainType,
      meta: {
        preset,
        name: ProceduralTerrainGenerator.PRESET_NAMES[preset] || ProceduralTerrainGenerator.PRESET_NAMES.mixed,
        procedural: true
      }
    };
  }

  /** 河道中心线：v = base + slope*(u-0.5) + 弯曲项 */
  static _riverCenter(u, base, slope, curveAmp, curveFreq, phase, rippleAmp) {
    return base + slope * (u - 0.5) +
      curveAmp * Math.sin(u * curveFreq + phase) +
      (rippleAmp || 0) * Math.sin(u * (curveFreq * 2.3) + phase * 1.7);
  }

  // ==================== 混合地形（默认）：山地 + 河谷 + 湖泊 + 林地 + 城镇 + 小块沙地 ====================
  static _generateMixed(cols, rows, count) {
    const T = ProceduralTerrainGenerator.T;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const water = new Uint8Array(count);
    const riverHalf = new Float32Array(count);
    const rawElev = new Float32Array(count);
    const wu = new Float32Array(count);
    const wv = new Float32Array(count);

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        const ux = u + (ProceduralTerrainGenerator.fbm(u * 3 + 1.2, v * 3 + 4.1, 3, 11) - 0.5) * 0.11;
        const vx = v + (ProceduralTerrainGenerator.fbm(u * 3 + 7.7, v * 3 + 2.2, 3, 12) - 0.5) * 0.11;
        wu[idx] = u; wv[idx] = v;
        const nwRange = ProceduralTerrainGenerator.gauss(ux, vx, 0.20, 0.77, 0.21, 0.27);
        const neRange = ProceduralTerrainGenerator.gauss(ux, vx, 0.82, 0.82, 0.19, 0.21);
        const swHills = ProceduralTerrainGenerator.gauss(ux, vx, 0.24, 0.22, 0.23, 0.19);
        const mountainField = Math.max(nwRange, neRange * 0.86, swHills * 0.52);
        const ridges = ProceduralTerrainGenerator.ridged(ux * 4.0 + 0.5, vx * 4.0 + 2.3, 4, 13);
        const rolling = ProceduralTerrainGenerator.fbm(u * 4.5 + 2.1, v * 4.5 + 8.3, 4, 14);
        let elev = 5 + rolling * 14 + mountainField * (50 + ridges * 235) * (0.55 + 0.45 * ridges);

        // 主河道（西北山地 → 东南平原）+ 北侧支流
        const riverV = ProceduralTerrainGenerator._riverCenter(u, 0.64, -0.48, 0.07, 8.0, 0.6, 0.022);
        const riverD = Math.abs(v - riverV);
        const half = 0.0075 + 0.0035 * Math.sin(u * 12.0 + 0.8) + 0.0025;
        const tributaryD = ProceduralTerrainGenerator.distToPolyline(u, v, [
          [0.86, 0.98], [0.80, 0.82], [0.72, 0.66], [0.67, 0.56]
        ]);
        const inRiver = riverD < half;
        const inTrib = tributaryD < 0.0045;
        // 河漫滩湖泊/水库
        const lakeField = ProceduralTerrainGenerator.fbm(u * 5.5 + 4.7, v * 5.5 + 2.9, 3, 17);
        const lakeCore = !inRiver && !inTrib && elev < 46 && lakeField > 0.63 &&
          Math.min(riverD, tributaryD) < 0.085;
        if (inRiver || inTrib) {
          water[idx] = 1;
          riverHalf[idx] = half;
        } else if (lakeCore) {
          water[idx] = 1;
        }
        rawElev[idx] = elev;
      }
    }
    // 桥/浅滩：让地面单位可跨越主河道
    const fords = [0.22, 0.50, 0.78].map(u => [u, ProceduralTerrainGenerator._riverCenter(u, 0.64, -0.48, 0.07, 8.0, 0.6, 0.022)]);
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        let isFord = false;
        for (const f of fords) {
          if (Math.abs(u - f[0]) < 0.014 && Math.abs(v - f[1]) < 0.022) { isFord = true; break; }
        }
        if (isFord) water[idx] = 0;
      }
    }
    const wDist = ProceduralTerrainGenerator.computeWaterDistance(water, cols, rows);
    const distToRiver = new Float32Array(count);
    const riverVAt = new Float32Array(count);
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        const rv = ProceduralTerrainGenerator._riverCenter(u, 0.64, -0.48, 0.07, 8.0, 0.6, 0.022);
        riverVAt[idx] = rv;
        distToRiver[idx] = Math.abs(v - rv);
        // 水体压低到水面，近水带平滑下切形成河谷/湖岸
        if (water[idx]) {
          elevation[idx] = 0.6 + 0.8 * ProceduralTerrainGenerator.noise(col * 0.25, row * 0.25, 15);
          continue;
        }
        const valley = ProceduralTerrainGenerator.smoothstep(0, 7.5, wDist[idx]);
        let e = rawElev[idx] * (0.16 + 0.84 * valley);
        if (distToRiver[idx] < 0.05) e = Math.min(e, 2.5 + distToRiver[idx] * 85);
        elevation[idx] = Math.max(0.8, e);
      }
    }
    const slope = ProceduralTerrainGenerator.computeSlopeField(elevation, cols, rows, 10000, 10000);

    // 城镇组团（低地、近路、避开水体）
    const townCenters = [
      { u: 0.56, v: 0.41, r: 0.112, strength: 1.0 },
      { u: 0.74, v: 0.33, r: 0.076, strength: 0.85 },
      { u: 0.37, v: 0.58, r: 0.062, strength: 0.8 },
      { u: 0.84, v: 0.63, r: 0.062, strength: 0.75 },
      { u: 0.30, v: 0.16, r: 0.054, strength: 0.75 }
    ];
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) { terrainType[idx] = T.WATER; continue; }
        const e = elevation[idx];
        const sl = slope[idx];
        const detail = ProceduralTerrainGenerator.fbm(u * 30 + 3.1, v * 30 + 19.4, 3, 18);
        const forestNoise = ProceduralTerrainGenerator.fbm(u * 12 + 11.3, v * 12 + 7.7, 3, 19);
        const dryNoise = ProceduralTerrainGenerator.fbm(u * 7 + 6.3, v * 7 + 14.2, 3, 20);

        // 近水低地湿地
        if (wDist[idx] <= 2.5 && e < 14 && forestNoise > 0.44 && detail > 0.38) {
          terrainType[idx] = T.SWAMP; continue;
        }
        // 西南雨影区小块沙地/干草原
        if (e < 36 && sl < 11 && u < 0.36 && v < 0.35 && dryNoise > 0.47 && wDist[idx] > 3) {
          terrainType[idx] = T.DESERT; continue;
        }
        // 城镇：路网切割保证通行
        let urban = false;
        if (e < 42 && sl < 11 && wDist[idx] > 2) {
          for (const c of townCenters) {
            const d = Math.hypot((u - c.u) / c.r, (v - c.v) / (c.r * 0.85));
            if (d < 1.05) {
              const density = (1 - Math.min(1, d)) * c.strength;
              if (density > 0.025 + detail * 0.12) { urban = true; break; }
            }
          }
        }
        if (urban) {
          const mainRoad = (col % 16 === 0) || (row % 16 === 0);
          const alley = (col % 8 === 4) || (row % 8 === 4);
          terrainType[idx] = (mainRoad || alley) ? T.PLAIN : T.URBAN;
          continue;
        }
        if (e > 92 || sl > 18) {
          terrainType[idx] = T.MOUNTAIN;
        } else if (e > 50 || sl > 10 || (forestNoise > 0.60 && e > 9 && wDist[idx] > 1.5)) {
          terrainType[idx] = T.FOREST;
        } else {
          terrainType[idx] = T.PLAIN;
        }
      }
    }
    return { elevation, terrainType };
  }

  // ==================== 平原林地：缓丘草甸 + 农田/林斑 + 溪流池塘 + 村落 ====================
  static _generatePlain(cols, rows, count) {
    const T = ProceduralTerrainGenerator.T;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const water = new Uint8Array(count);
    const rawElev = new Float32Array(count);

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        const rolling = ProceduralTerrainGenerator.fbm(u * 3.2 + 1.1, v * 3.2 + 5.7, 4, 21);
        const hills = ProceduralTerrainGenerator.fbm(u * 2.2 + 7.4, v * 2.2 + 2.3, 3, 22);
        let e = 4 + rolling * 16 + hills * 12;
        // 东北部缓丘略高
        e += ProceduralTerrainGenerator.gauss(u, v, 0.78, 0.78, 0.22, 0.18) * 16;
        rawElev[idx] = e;

        // 溪流（避开左下角测试移动区域）
        const streamV = ProceduralTerrainGenerator._riverCenter(u, 0.88, -0.66, 0.055, 7.0, 1.2, 0.015);
        const streamD = Math.abs(v - streamV);
        const streamHalf = 0.0045 + 0.0015 * Math.sin(u * 16.0);
        let isWater = u > 0.20 && streamD < streamHalf;
        // 几处池塘
        const ponds = [[0.68, 0.28, 0.032, 0.022], [0.30, 0.74, 0.025, 0.030], [0.84, 0.64, 0.022, 0.016]];
        for (const p of ponds) {
          const pd = Math.hypot((u - p[0]) / p[2], (v - p[1]) / p[3]);
          if (pd < 1) isWater = true;
        }
        // 溪流浅滩（人行/车辆可过）
        if (isWater && u > 0.20 && (Math.abs(u - 0.36) < 0.012 || Math.abs(u - 0.62) < 0.012 || Math.abs(u - 0.86) < 0.012)) {
          isWater = false;
        }
        for (const p of ponds) {
          if (Math.hypot((u - p[0]) / (p[2] * 0.45), (v - p[1]) / (p[3] * 0.45)) < 0.55) isWater = false; // 池塘留出水域，不设浅滩
        }
        // 重新确保池塘核心为水域
        for (const p of ponds) {
          if (Math.hypot((u - p[0]) / (p[2] * 0.45), (v - p[1]) / (p[3] * 0.45)) < 0.55) isWater = true;
        }
        water[idx] = isWater ? 1 : 0;
      }
    }
    const wDist = ProceduralTerrainGenerator.computeWaterDistance(water, cols, rows);
    for (let i = 0; i < count; i++) {
      if (water[i]) {
        elevation[i] = 0.5 + 0.6 * ProceduralTerrainGenerator.noise((i % cols) * 0.3, Math.floor(i / cols) * 0.3, 23);
      } else {
        elevation[i] = Math.max(0.8, rawElev[i] * (0.55 + 0.45 * ProceduralTerrainGenerator.smoothstep(0, 5.5, wDist[i])));
      }
    }

    const villages = [
      { u: 0.45, v: 0.47, r: 0.062, strength: 0.95 },
      { u: 0.69, v: 0.56, r: 0.056, strength: 0.85 },
      { u: 0.33, v: 0.55, r: 0.052, strength: 0.8 },
      { u: 0.72, v: 0.20, r: 0.048, strength: 0.8 },
      { u: 0.52, v: 0.78, r: 0.046, strength: 0.75 },
      { u: 0.15, v: 0.42, r: 0.046, strength: 0.75 },
      { u: 0.86, v: 0.42, r: 0.040, strength: 0.75 }
    ];
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) { terrainType[idx] = T.WATER; continue; }
        const e = elevation[idx];
        const detail = ProceduralTerrainGenerator.fbm(u * 28 + 2.6, v * 28 + 9.8, 3, 24);
        const wood = ProceduralTerrainGenerator.fbm(u * 9 + 5.3, v * 9 + 3.1, 4, 25);
        const wood2 = ProceduralTerrainGenerator.fbm(u * 15 + 12.4, v * 15 + 6.7, 2, 26);
        // 池塘/溪边湿地
        if (wDist[idx] <= 2.8 && e < 12 && detail > 0.32) { terrainType[idx] = T.SWAMP; continue; }
        // 村落（低地、远离水体、不在地图左下测试区）
        let urban = false;
        if (e < 30 && wDist[idx] > 2) {
          for (const c of villages) {
            const d = Math.hypot((u - c.u) / c.r, (v - c.v) / (c.r * 0.85));
            if (d < 1.05 && (1 - Math.min(1, d)) * c.strength > 0.04 + detail * 0.14) { urban = true; break; }
          }
        }
        if (urban) {
          const road = (col % 8 === 0) || (row % 8 === 0);
          terrainType[idx] = road ? T.PLAIN : T.URBAN;
          continue;
        }
        // 成片林地（团块状，避免椒盐噪点）
        if (wood > 0.59 || (wood > 0.51 && wood2 > 0.63)) {
          terrainType[idx] = T.FOREST;
        } else {
          terrainType[idx] = T.PLAIN;
        }
      }
    }
    return { elevation, terrainType };
  }

  // ==================== 山地峡谷：多列山脊 + 深切河谷 + 山口/浅滩 + 山林/小聚落 ====================
  static _generateMountain(cols, rows, count) {
    const T = ProceduralTerrainGenerator.T;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const water = new Uint8Array(count);
    const rawElev = new Float32Array(count);

    const riverBase = 0.57;
    const riverSlope = -0.20;
    const riverCurve = 0.055;
    const riverFreq = 7.0;
    const riverPhase = 0.4;

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        const wu = u + (ProceduralTerrainGenerator.fbm(u * 2.8 + 2.2, v * 2.8 + 5.1, 3, 31) - 0.5) * 0.13;
        const wv = v + (ProceduralTerrainGenerator.fbm(u * 2.8 + 8.8, v * 2.8 + 1.4, 3, 32) - 0.5) * 0.13;
        const ridgeA = Math.exp(-Math.pow((wv - (0.78 - 0.26 * wu + 0.07 * Math.sin(wu * 4.5))) / 0.17, 2));
        const ridgeB = Math.exp(-Math.pow((wv - (0.43 - 0.10 * wu + 0.055 * Math.sin(wu * 6.0 + 1.2))) / 0.12, 2));
        const ridgeC = Math.exp(-Math.pow((wv - (0.14 + 0.04 * Math.sin(wu * 5.0))) / 0.11, 2));
        const ridgeMask = Math.max(ridgeA, ridgeB * 0.80, ridgeC * 0.55);
        const ridgedField = ProceduralTerrainGenerator.ridged(wu * 4.2 + 0.7, wv * 4.2 + 2.9, 4, 33);
        const massif = ProceduralTerrainGenerator.gauss(wu, wv, 0.72, 0.80, 0.25, 0.20);
        const rolling = ProceduralTerrainGenerator.fbm(u * 4 + 3, v * 4 + 6, 4, 34);
        let e = 8 + rolling * 18 + ridgeMask * (78 + ridgedField * 240) * (0.58 + 0.42 * ridgedField) +
          massif * 85 * (0.5 + ridgedField);
        rawElev[idx] = e;

        const riverV = ProceduralTerrainGenerator._riverCenter(u, riverBase, riverSlope, riverCurve, riverFreq, riverPhase, 0.02);
        const riverD = Math.abs(v - riverV);
        const half = 0.0085 + 0.0035 * Math.sin(u * 10.0 + 0.5);
        let isWater = riverD < half;
        // 河谷串珠状小湖/冰碛湖
        const lakeField = ProceduralTerrainGenerator.fbm(u * 6 + 7.1, v * 6 + 4.6, 3, 35);
        if (!isWater && riverD < 0.06 && e < 94 && lakeField > 0.61) isWater = true;
        water[idx] = isWater ? 1 : 0;
      }
    }
    // 山口浅滩：3 处可通行过河点
    const fordU = [0.20, 0.50, 0.80];
    for (const fu of fordU) {
      const fv = ProceduralTerrainGenerator._riverCenter(fu, riverBase, riverSlope, riverCurve, riverFreq, riverPhase, 0.02);
      for (let row = 0; row < rows; row++) {
        const v = row / (rows - 1);
        if (Math.abs(v - fv) > 0.024) continue;
        for (let col = 0; col < cols; col++) {
          const u = col / (cols - 1);
          const idx = row * cols + col;
          if (Math.abs(u - fu) < 0.014 && water[idx]) {
            water[idx] = 0;
            rawElev[idx] = Math.min(rawElev[idx], 22);
          }
        }
      }
    }
    const wDist = ProceduralTerrainGenerator.computeWaterDistance(water, cols, rows);
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) {
          elevation[idx] = 0.5 + 0.8 * ProceduralTerrainGenerator.noise(col * 0.25, row * 0.25, 36);
          continue;
        }
        const riverV = ProceduralTerrainGenerator._riverCenter(u, riverBase, riverSlope, riverCurve, riverFreq, riverPhase, 0.02);
        const riverD = Math.abs(v - riverV);
        const valley = ProceduralTerrainGenerator.smoothstep(0, 7.5, wDist[idx]);
        // 河谷下切：山脊在近水带被切开形成峡谷
        let e = rawElev[idx] * (0.13 + 0.87 * valley);
        if (riverD < 0.06) e = Math.min(e, 3 + riverD * 80);
        // 山口保持低平缓坡
        for (const fu of fordU) {
          if (Math.abs(u - fu) < 0.06 && Math.abs(v - riverV) < 0.07) e = Math.min(e, 12 + Math.abs(u - fu) * 180);
        }
        elevation[idx] = Math.max(0.8, e);
      }
    }
    const slope = ProceduralTerrainGenerator.computeSlopeField(elevation, cols, rows, 10000, 10000);

    const villages = [
      { u: 0.52, v: 0.36, r: 0.044, strength: 0.95 },
      { u: 0.28, v: 0.60, r: 0.040, strength: 0.85 },
      { u: 0.78, v: 0.44, r: 0.040, strength: 0.85 }
    ];
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) { terrainType[idx] = T.WATER; continue; }
        const e = elevation[idx];
        const sl = slope[idx];
        const forestNoise = ProceduralTerrainGenerator.fbm(u * 13 + 4.2, v * 13 + 8.8, 3, 37);
        const detail = ProceduralTerrainGenerator.fbm(u * 27 + 9.1, v * 27 + 2.2, 3, 38);
        if (wDist[idx] <= 2.6 && e < 26 && forestNoise > 0.42 && detail > 0.38) {
          terrainType[idx] = T.SWAMP; continue;
        }
        // 河谷/山口的小聚落
        let urban = false;
        if (e < 58 && sl < 12 && wDist[idx] > 2) {
          for (const c of villages) {
            const d = Math.hypot((u - c.u) / c.r, (v - c.v) / (c.r * 0.85));
            if (d < 1.05 && (1 - Math.min(1, d)) * c.strength > 0.06 + detail * 0.15) { urban = true; break; }
          }
        }
        if (urban) {
          const mainRoad = (col % 8 === 0) || (row % 8 === 0);
          terrainType[idx] = mainRoad ? T.PLAIN : T.URBAN;
          continue;
        }
        if (e > 86 || sl > 16) {
          terrainType[idx] = T.MOUNTAIN;
        } else if (e > 38 || sl > 9 || forestNoise > 0.53) {
          terrainType[idx] = T.FOREST;
        } else {
          terrainType[idx] = T.PLAIN;
        }
      }
    }
    return { elevation, terrainType };
  }

  // ==================== 城市街区：环路/放射主干道/街巷/河流与公园湖泊/桥梁 ====================
  static _generateUrban(cols, rows, count) {
    const T = ProceduralTerrainGenerator.T;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const water = new Uint8Array(count);
    const rawElev = new Float32Array(count);
    const roadMask = new Uint8Array(count);
    const bridgeMask = new Uint8Array(count);
    const parkMask = new Uint8Array(count);

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        rawElev[idx] = 4 + ProceduralTerrainGenerator.fbm(u * 3 + 1.4, v * 3 + 2.2, 3, 41) * 8 +
          ProceduralTerrainGenerator.fbm(u * 10 + 2.1, v * 10 + 7.3, 2, 42) * 1.6;

        // 河流与支流/运河
        const riverV = ProceduralTerrainGenerator._riverCenter(u, 0.53, -0.24, 0.065, 6.5, 1.1, 0.022);
        const riverD = Math.abs(v - riverV);
        const riverHalf = 0.0115 + 0.004 * Math.sin(u * 11.0 + 0.3);
        const canalD = ProceduralTerrainGenerator.distToPolyline(u, v, [
          [0.16, 0.24], [0.30, 0.34], [0.44, 0.44], [0.58, 0.55]
        ]);
        const lake1 = Math.hypot((u - 0.74) / 0.050, (v - 0.70) / 0.040);
        const lake2 = Math.hypot((u - 0.24) / 0.042, (v - 0.28) / 0.034);
        const isWater = riverD < riverHalf || canalD < 0.005 || lake1 < 1 || lake2 < 1;
        water[idx] = isWater ? 1 : 0;

        // 路网：主干道网格（全城贯通）+ 环线 + 放射干道 + 核心区街巷
        const dx = u - 0.5;
        const dy = v - 0.5;
        const r = Math.hypot(dx, dy * 1.04);
        const angle = Math.atan2(dy, dx);
        const mainRoad = (col % 16 === 0) || (row % 16 === 0);
        const alley = (col % 8 === 4) || (row % 8 === 4);
        const ring1 = Math.abs(r - 0.205) < 0.009;
        const ring2 = Math.abs(r - 0.385) < 0.011;
        // 8 条放射干道：角向距离换算为近似弧长
        const radialStep = Math.PI / 4;
        const angDist = Math.abs(((angle + Math.PI / 8 + Math.PI * 4) % radialStep) - Math.PI / 8);
        const radial = r > 0.06 && r * Math.sin(angDist) < 0.008;
        const road = mainRoad || (alley && r < 0.54) || ring1 || ring2 || radial;
        roadMask[idx] = road ? 1 : 0;
        // 桥梁：主干道/环线/放射干道跨河可通行
        bridgeMask[idx] = (mainRoad || ring1 || ring2 || radial) ? 1 : 0;

        // 公园绿地：两处大公园 + 低密度绿地噪声
        const parkNoise = ProceduralTerrainGenerator.fbm(u * 8 + 5.3, v * 8 + 9.1, 3, 43);
        const park1 = Math.hypot((u - 0.72) / 0.085, (v - 0.68) / 0.075) < 1;
        const park2 = Math.hypot((u - 0.28) / 0.075, (v - 0.34) / 0.065) < 1;
        parkMask[idx] = (!road && (park1 || park2 || (parkNoise > 0.61 && r < 0.52))) ? 1 : 0;
      }
    }
    // 桥梁覆盖水体
    for (let i = 0; i < count; i++) {
      if (water[i] && bridgeMask[i]) water[i] = 0;
    }
    const wDist = ProceduralTerrainGenerator.computeWaterDistance(water, cols, rows);
    for (let i = 0; i < count; i++) {
      if (water[i]) {
        elevation[i] = 0.5 + 0.6 * ProceduralTerrainGenerator.noise((i % cols) * 0.3, Math.floor(i / cols) * 0.3, 44);
      } else {
        elevation[i] = Math.max(0.8, rawElev[i] * (0.45 + 0.55 * ProceduralTerrainGenerator.smoothstep(0, 4.5, wDist[i])));
      }
    }

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) { terrainType[idx] = T.WATER; continue; }
        const detail = ProceduralTerrainGenerator.fbm(u * 24 + 1.7, v * 24 + 6.4, 3, 45);
        const dx = u - 0.5;
        const dy = v - 0.5;
        const r = Math.hypot(dx, dy * 1.04);
        const angle = Math.atan2(dy, dx);
        const edgeRadius = 0.52 + 0.045 * Math.sin(angle * 3 + 0.8) + 0.03 * Math.sin(angle * 5 + 2.2) + (detail - 0.5) * 0.10;
        const core = r < edgeRadius;
        const suburb = !core && r < edgeRadius + 0.15 && detail > 0.54;
        const road = roadMask[idx] === 1;
        const park = parkMask[idx] === 1;

        if (road) { terrainType[idx] = T.PLAIN; continue; }
        if (park) { terrainType[idx] = T.FOREST; continue; }
        if (water[idx] === 0 && wDist[idx] <= 2.6 && r < 0.6 && v < 0.55 && detail > 0.40) {
          terrainType[idx] = T.SWAMP; continue;
        }
        if (core || suburb) {
          terrainType[idx] = T.URBAN;
        } else {
          // 郊野：农田/林地拼块
          const field = ProceduralTerrainGenerator.fbm(u * 11 + 3.9, v * 11 + 2.1, 3, 46);
          terrainType[idx] = field > 0.52 ? T.FOREST : T.PLAIN;
        }
      }
    }
    return { elevation, terrainType };
  }

  // ==================== 沙漠绿洲：纵向沙丘 + 风蚀台地 + 干河床 + 绿洲湖泊/棕榈林/小镇 ====================
  static _generateDesert(cols, rows, count) {
    const T = ProceduralTerrainGenerator.T;
    const elevation = new Float32Array(count);
    const terrainType = new Uint8Array(count);
    const water = new Uint8Array(count);
    const rawElev = new Float32Array(count);

    const oasisU = 0.68;
    const oasisV = 0.34;
    // 绿洲形态：用角向噪声打破同心圆，形成自然湖岸/棕榈林斑块/盆地轮廓
    const oasisShape = (u, v, rx, ry, seed, base, amp, freq) => {
      const dx = u - oasisU;
      const dy = v - oasisV;
      const ang = Math.atan2(dy, dx);
      const wob = base + amp * ProceduralTerrainGenerator.fbm(
        Math.cos(ang) * freq + seed * 0.7, Math.sin(ang) * freq + seed * 1.3, 2, seed
      );
      return Math.hypot(dx / rx, dy / ry) / wob;
    };

    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        const warp = ProceduralTerrainGenerator.fbm(u * 3 + 1.2, v * 3 + 4.4, 3, 51);
        // 纵向（西北-东南向）沙丘脊
        const dunePhase = u * 6.8 + v * 2.1 + warp * 2.8;
        const dune = Math.pow(Math.abs(Math.sin(dunePhase * Math.PI)), 1.5);
        const swell = ProceduralTerrainGenerator.fbm(u * 2.4 + 5.1, v * 2.4 + 1.9, 3, 52);
        // 风蚀台地/残丘（西北与东南部）
        const plateauField = ProceduralTerrainGenerator.fbm(u * 3.4 + 8.1, v * 3.4 + 2.7, 4, 53);
        const mesa = ProceduralTerrainGenerator.smoothstep(0.54, 0.62, plateauField);
        const plateauCore = ProceduralTerrainGenerator.gauss(u, v, 0.22, 0.78, 0.20, 0.20) +
          ProceduralTerrainGenerator.gauss(u, v, 0.84, 0.24, 0.18, 0.18);
        let e = 4 + dune * 24 + swell * 18 + mesa * plateauCore * 155;
        rawElev[idx] = e;

        const lakeNorm = oasisShape(u, v, 0.066, 0.054, 57, 0.78, 0.36, 1.8);
        water[idx] = lakeNorm < 1 ? 1 : 0;
      }
    }
    const wDist = ProceduralTerrainGenerator.computeWaterDistance(water, cols, rows);
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) {
          elevation[idx] = 0.5 + 0.5 * ProceduralTerrainGenerator.noise(col * 0.3, row * 0.3, 54);
          continue;
        }
        const oasisNorm = oasisShape(u, v, 0.175, 0.150, 59, 0.82, 0.30, 1.4);
        const wadiV = ProceduralTerrainGenerator._riverCenter(u, 0.62, -0.34, 0.075, 5.5, 2.1, 0.02);
        const wadiD = Math.abs(v - wadiV);
        let e = rawElev[idx] * (0.35 + 0.65 * ProceduralTerrainGenerator.smoothstep(0, 5.5, wDist[idx]));
        // 绿洲盆地降低
        e = e * (0.18 + 0.82 * ProceduralTerrainGenerator.smoothstep(0.0, 1.15, oasisNorm));
        // 干河床下切
        if (wadiD < 0.12) e = Math.min(e, 2 + wadiD * 55);
        elevation[idx] = Math.max(0.8, e);
      }
    }

    const town = { u: 0.87, v: 0.34, r: 0.078, strength: 0.95 };
    for (let row = 0; row < rows; row++) {
      const v = row / (rows - 1);
      for (let col = 0; col < cols; col++) {
        const u = col / (cols - 1);
        const idx = row * cols + col;
        if (water[idx]) { terrainType[idx] = T.WATER; continue; }
        const e = elevation[idx];
        const detail = ProceduralTerrainGenerator.fbm(u * 25 + 4.1, v * 25 + 8.6, 3, 55);
        const oasisNorm = oasisShape(u, v, 0.175, 0.150, 59, 0.82, 0.30, 1.4);
        const palmNorm = oasisShape(u, v, 0.125, 0.108, 58, 0.78, 0.36, 2.0);
        const plateauField = ProceduralTerrainGenerator.fbm(u * 3.4 + 8.1, v * 3.4 + 2.7, 4, 53);
        const mesa = ProceduralTerrainGenerator.smoothstep(0.54, 0.62, plateauField);
        const plateauCore = ProceduralTerrainGenerator.gauss(u, v, 0.22, 0.78, 0.20, 0.20) +
          ProceduralTerrainGenerator.gauss(u, v, 0.84, 0.24, 0.18, 0.18);

        // 绿洲湿地与棕榈林（不规则斑块，打破环形）
        if (wDist[idx] <= 3.0 && palmNorm < 1.04 && detail > 0.34) { terrainType[idx] = T.SWAMP; continue; }
        if (palmNorm < 1 && (palmNorm > 0.34 || detail > 0.40)) { terrainType[idx] = T.FOREST; continue; }
        // 绿洲小镇（不规则外缘）
        let urban = false;
        {
          const angT = Math.atan2(v - town.v, u - town.u);
          const townWob = 0.80 + 0.38 * ProceduralTerrainGenerator.fbm(
            Math.cos(angT) * 1.7 + 31.2, Math.sin(angT) * 1.7 + 17.6, 2, 60
          );
          const d = Math.hypot((u - town.u) / town.r, (v - town.v) / (town.r * 0.85)) / townWob;
          if (d < 1.05 && e < 52 && (1 - Math.min(1, d)) * town.strength > 0.04 + detail * 0.14) urban = true;
        }
        if (urban) {
          const mainRoad = (col % 8 === 0) || (row % 8 === 0);
          terrainType[idx] = mainRoad ? T.PLAIN : T.URBAN;
          continue;
        }
        // 绿洲外缘少量砾石地；其余沙地保持沙漠类型，避免荒漠中出现突兀绿斑
        if (oasisNorm < 0.50) { terrainType[idx] = T.PLAIN; continue; }
        // 台地/残丘：风蚀台地 → 山地
        if (e > 68 || mesa * plateauCore > 0.10) {
          terrainType[idx] = T.MOUNTAIN;
        } else {
          terrainType[idx] = T.DESERT;
        }
      }
    }
    return { elevation, terrainType };
  }
}

module.exports = ProceduralTerrainGenerator;
