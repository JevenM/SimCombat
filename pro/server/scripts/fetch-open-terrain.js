#!/usr/bin/env node
/**
 * 从开放数据构建真实地形预设（离线可用）
 * 数据源：Mapzen / Tilezen Terrain Tiles（AWS Open Data），Terrarium PNG 高程瓦片
 * 默认范围：与 CoordinateMath.DEFAULT_BOUNDS 一致（北京西山及华北平原西部）
 *
 * 用法：
 *   node pro/server/scripts/fetch-open-terrain.js
 *   node pro/server/scripts/fetch-open-terrain.js --zoom 11 --bounds 115.9,39.4,116.9,40.4
 *
 * 输出：pro/server/src/data/terrain/real-beijing.json（高程 Int16 分米 + 地形类型 Uint8，base64 内嵌）
 * 运行时不联网，仅离线读取生成的数据文件。
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT = path.join(ROOT, 'src', 'data', 'terrain', 'real-beijing.json');
const DEFAULT_CACHE = path.join(os.tmpdir(), 'simcombat-terrarium-cache');

const DEFAULTS = {
  west: 115.9, south: 39.4, east: 116.9, north: 40.4,
  zoom: 11, cols: 200, rows: 200, maxOutElevation: 300
};

const ATTRIBUTION = [
  'Terrain Tiles (Terrarium) by Mapzen / Tilezen, hosted on AWS Open Data (registry.opendata.aws/terrain-tiles)',
  'United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey',
  'Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration (NOAA)',
  'Land cover classes in this derived preset are heuristically derived from real DEM elevation/slope for simulation use'
];

function parseArgs(argv) {
  const opts = { ...DEFAULTS };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--zoom') opts.zoom = Number(argv[++i]) || opts.zoom;
    else if (a === '--out') opts.out = path.resolve(argv[++i]);
    else if (a === '--cache') opts.cache = path.resolve(argv[++i]);
    else if (a === '--cols') opts.cols = Number(argv[++i]) || opts.cols;
    else if (a === '--rows') opts.rows = Number(argv[++i]) || opts.rows;
    else if (a === '--bounds') {
      const [w, s, e, n] = String(argv[++i]).split(',').map(Number);
      if ([w, s, e, n].every(Number.isFinite)) Object.assign(opts, { west: w, south: s, east: e, north: n });
    }
  }
  opts.out = opts.out || DEFAULT_OUT;
  opts.cache = opts.cache || DEFAULT_CACHE;
  return opts;
}

function lngToTileX(lng, n) { return Math.floor(((lng + 180) / 360) * n); }
function latToTileY(lat, n) {
  const r = lat * Math.PI / 180;
  return Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n);
}

/** 极简 PNG 解码器（8 位 RGB/RGBA/灰度，非隔行），用于 Terrarium 瓦片 */
function decodePng(buf) {
  if (buf.length < 8 || buf.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG');
  let off = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (off + 8 <= buf.length) {
    const len = buf.readUInt32BE(off);
    const type = buf.toString('ascii', off + 4, off + 8);
    const data = buf.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      bitDepth = data[8];
      colorType = data[9];
      interlace = data[12];
    } else if (type === 'IDAT') {
      idat.push(data);
    } else if (type === 'IEND') break;
    off += len + 12;
  }
  if (bitDepth !== 8 || interlace !== 0) throw new Error(`Unsupported PNG (depth=${bitDepth}, interlace=${interlace})`);
  const channels = colorType === 2 ? 3 : colorType === 6 ? 4 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`Unsupported PNG colorType=${colorType}`);
  const raw = zlib.inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = Buffer.alloc(stride * height);
  let rp = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[rp++];
    const rowStart = y * stride;
    const prevStart = rowStart - stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[rp++];
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = (y > 0 && x >= channels) ? out[prevStart + x - channels] : 0;
      let val;
      if (filter === 0) val = v;
      else if (filter === 1) val = v + left;
      else if (filter === 2) val = v + up;
      else if (filter === 3) val = v + ((left + up) >> 1);
      else if (filter === 4) {
        const p = left + up - upLeft;
        const pa = Math.abs(p - left), pb = Math.abs(p - up), pc = Math.abs(p - upLeft);
        const pr = (pa <= pb && pa <= pc) ? left : (pb <= pc ? up : upLeft);
        val = v + pr;
      } else throw new Error(`Unsupported PNG filter ${filter}`);
      out[rowStart + x] = val & 0xff;
    }
  }
  return { width, height, channels, data: out };
}

async function fetchTile(z, x, y, cacheDir) {
  const cacheFile = path.join(cacheDir, `terrarium_${z}_${x}_${y}.png`);
  if (fs.existsSync(cacheFile)) return fs.readFileSync(cacheFile);
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  let lastErr;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      fs.mkdirSync(cacheDir, { recursive: true });
      fs.writeFileSync(cacheFile, buf);
      return buf;
    } catch (err) {
      lastErr = err;
      await new Promise(r => setTimeout(r, 500 * attempt));
    }
  }
  throw new Error(`Failed to fetch tile ${z}/${x}/${y}: ${lastErr?.message}`);
}

/** 简易确定性 2D 噪声，用于派生土地覆盖（仅影响地形类型，不影响真实高程） */
function hash2(x, y) {
  const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
  return n - Math.floor(n);
}
function valueNoise(x, y) {
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
  const a = hash2(x0, y0), b = hash2(x0 + 1, y0), c = hash2(x0, y0 + 1), d = hash2(x0 + 1, y0 + 1);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}
function fbm(x, y) {
  return valueNoise(x, y) * 0.55 + valueNoise(x * 2.1, y * 2.1) * 0.28 + valueNoise(x * 4.3, y * 4.3) * 0.12 + valueNoise(x * 8.7, y * 8.7) * 0.05;
}

async function main() {
  const opts = parseArgs(process.argv);
  const { west, south, east, north, zoom, cols, rows } = opts;
  const n = Math.pow(2, zoom);
  const xMin = lngToTileX(west, n), xMax = lngToTileX(east, n);
  const yMin = latToTileY(north, n), yMax = latToTileY(south, n);
  const txCount = xMax - xMin + 1, tyCount = yMax - yMin + 1;
  console.log(`Terrarium z${zoom}: tiles x ${xMin}..${xMax}, y ${yMin}..${yMax} (${txCount * tyCount} tiles)`);

  const tiles = new Map();
  const jobs = [];
  for (let ty = yMin; ty <= yMax; ty++) {
    for (let tx = xMin; tx <= xMax; tx++) {
      jobs.push(async () => {
        const buf = await fetchTile(zoom, tx, ty, opts.cache);
        const png = decodePng(buf);
        tiles.set(`${tx},${ty}`, png);
      });
    }
  }
  let cursor = 0;
  const workers = Array.from({ length: 6 }, async () => {
    while (cursor < jobs.length) {
      const i = cursor++;
      await jobs[i]();
      if (cursor % 10 === 0 || cursor === jobs.length) process.stdout.write(`\r  downloaded ${Math.min(cursor, jobs.length)}/${jobs.length}`);
    }
  });
  await Promise.all(workers);
  process.stdout.write('\n');

  const imgW = txCount * 256, imgH = tyCount * 256;
  // 读取全局拼接像素的高程（Terrarium 解码）
  const elevationAtPixel = (px, py) => {
    const cx = Math.max(0, Math.min(imgW - 1, px));
    const cy = Math.max(0, Math.min(imgH - 1, py));
    const tx = xMin + Math.floor(cx / 256);
    const ty = yMin + Math.floor(cy / 256);
    const png = tiles.get(`${tx},${ty}`);
    if (!png) return 0;
    const lx = cx - (tx - xMin) * 256;
    const ly = cy - (ty - yMin) * 256;
    const i = (ly * png.width + lx) * png.channels;
    const r = png.data[i], g = png.data[i + 1], b = png.channels >= 3 ? png.data[i + 2] : 0;
    return (r * 256 + g + b / 256) - 32768;
  };

  const worldSize = 256 * n;
  const lngToWorldPx = lng => ((lng + 180) / 360) * worldSize;
  const latToWorldPx = lat => {
    const r = lat * Math.PI / 180;
    const sin = Math.max(-0.999999, Math.min(0.999999, Math.sin(r)));
    return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize;
  };
  const worldToImg = (wx, wy) => ({ x: wx - xMin * 256, y: wy - yMin * 256 });

  const cellW = (east - west) / cols;
  const cellH = (north - south) / rows;
  // 每格中心采样（双线性）真实高程
  const raw = new Float32Array(cols * rows);
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const lng = west + (col + 0.5) * cellW;
      // 仿真 y 向北递增：row 0 为南边界
      const lat = south + (row + 0.5) * cellH;
      const p = worldToImg(lngToWorldPx(lng), latToWorldPx(lat));
      const x0 = Math.floor(p.x), y0 = Math.floor(p.y);
      const fx = p.x - x0, fy = p.y - y0;
      const e00 = elevationAtPixel(x0, y0), e10 = elevationAtPixel(x0 + 1, y0);
      const e01 = elevationAtPixel(x0, y0 + 1), e11 = elevationAtPixel(x0 + 1, y0 + 1);
      raw[row * cols + col] = (e00 * (1 - fx) + e10 * fx) * (1 - fy) + (e01 * (1 - fx) + e11 * fx) * fy;
    }
  }

  let rawMin = Infinity, rawMax = -Infinity;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] < rawMin) rawMin = raw[i];
    if (raw[i] > rawMax) rawMax = raw[i];
  }
  const rawSpan = Math.max(1, rawMax - rawMin);
  console.log(`Raw DEM elevation: min=${rawMin.toFixed(1)}m max=${rawMax.toFixed(1)}m`);

  const elevation = new Float32Array(cols * rows);
  const terrainType = new Uint8Array(cols * rows);
  const T = { PLAIN: 0, FOREST: 1, URBAN: 2, MOUNTAIN: 3, WATER: 4, DESERT: 5, SWAMP: 6 };

  // 真实坡度（按经纬度对应的实际地面距离计算，单位：度）
  const slopeDeg = new Float32Array(cols * rows);
  const latCenter = (south + north) / 2;
  const metersPerDegLat = 110540;
  const metersPerDegLng = 111320 * Math.cos(latCenter * Math.PI / 180);
  const dxMeters = cellW * metersPerDegLng;
  const dyMeters = cellH * metersPerDegLat;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const xl = Math.max(0, col - 1), xr = Math.min(cols - 1, col + 1);
      const yu = Math.max(0, row - 1), yd = Math.min(rows - 1, row + 1);
      const dzdx = (raw[row * cols + xr] - raw[row * cols + xl]) / Math.max(1, (xr - xl) * dxMeters);
      const dzdy = (raw[yd * cols + col] - raw[yu * cols + col]) / Math.max(1, (yd - yu) * dyMeters);
      slopeDeg[idx] = Math.atan(Math.hypot(dzdx, dzdy)) * 180 / Math.PI;
    }
  }

  // 低地湖泊/水库：真实最低平地区域 + 确定性噪声，约占 2%
  const lowThreshold = 0.032;
  // 北京城区与几个卫星城（按仿真坐标比例）形成城镇组团，道路网切割保证可通行
  const urbanCenters = [
    { x: 0.50, y: 0.50, r: 0.145, strength: 1.0 },
    { x: 0.64, y: 0.47, r: 0.078, strength: 0.9 },
    { x: 0.58, y: 0.34, r: 0.062, strength: 0.85 },
    { x: 0.42, y: 0.30, r: 0.055, strength: 0.8 },
    { x: 0.73, y: 0.42, r: 0.052, strength: 0.75 },
    { x: 0.66, y: 0.60, r: 0.048, strength: 0.75 }
  ];

  let maxOut = 0;
  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const idx = row * cols + col;
      const norm = Math.max(0, Math.min(1, (raw[idx] - rawMin) / rawSpan));
      // 归一化到仿真高程范围（保留真实相对起伏，幂曲线压缩低地/舒展山地）
      const simElev = Math.round((2.5 + Math.pow(norm, 1.28) * (opts.maxOutElevation - 2.5)) * 10) / 10;
      elevation[idx] = simElev;
      if (simElev > maxOut) maxOut = simElev;

      const nx = col / cols, ny = row / rows;
      const slope = slopeDeg[idx];
      const forestNoise = fbm(nx * 12 + 11.3, ny * 12 + 7.7);
      const detailNoise = fbm(nx * 30 + 3.1, ny * 30 + 19.4);

      let type = T.PLAIN;
      const lowland = norm < 0.16 && slope < 14;
      if (norm > 0.46 || slope > 27) {
        type = T.MOUNTAIN;
      } else if (norm > 0.15 || slope > 15) {
        // 山地—丘陵—林地过渡带
        if (slope > 23 || norm > 0.38) type = T.MOUNTAIN;
        else type = forestNoise > 0.34 ? T.FOREST : T.PLAIN;
      } else {
        // 低地：水体→城镇→林地→农田/平原
        const lakeField = fbm(nx * 5.5 + 41.7, ny * 5.5 + 23.9);
        const lakeMask = norm < lowThreshold && lakeField > 0.68 && detailNoise > 0.45;
        let urban = false;
        if (!lakeMask) {
          for (const c of urbanCenters) {
            const dx = (nx - c.x) / c.r;
            const dy = (ny - c.y) / (c.r * 0.82);
            const dist = Math.sqrt(dx * dx + dy * dy);
            if (dist < 1 && norm < 0.14 && slope < 11) {
              const density = (1 - dist) * c.strength;
              if (density > 0.06 + detailNoise * 0.20) { urban = true; break; }
            }
          }
        }
        if (lakeMask) {
          type = T.WATER;
        } else if (urban) {
          // 主干道/巷道网格切开建筑区，保证地面单位可穿行
          const mainRoad = (col % 16 < 2) || (row % 16 < 2);
          const alley = (col % 8 === 4) || (row % 8 === 4);
          type = (mainRoad || alley) ? T.PLAIN : T.URBAN;
        } else if (fbm(nx * 22 + 61.2, ny * 22 + 17.8) > 0.62) {
          type = T.FOREST;
        } else if (lowland && detailNoise > 0.66 && forestNoise > 0.58) {
          type = T.SWAMP;
        } else {
          type = T.PLAIN;
        }
      }
      terrainType[idx] = type;
    }
  }

  // 统计
  const counts = {};
  for (let i = 0; i < terrainType.length; i++) counts[terrainType[i]] = (counts[terrainType[i]] || 0) + 1;
  const pct = id => ((counts[id] || 0) / terrainType.length * 100).toFixed(1);
  console.log(`Derived terrain: plain ${pct(0)}% forest ${pct(1)}% urban ${pct(2)}% mountain ${pct(3)}% water ${pct(4)}% swamp ${pct(6)}% (max sim elevation ${maxOut}m)`);

  // 编码：高程 Int16（分米）小端 + 类型 Uint8
  const elevBuf = Buffer.alloc(cols * rows * 2);
  for (let i = 0; i < elevation.length; i++) {
    elevBuf.writeInt16LE(Math.max(0, Math.min(32767, Math.round(elevation[i] * 10))), i * 2);
  }
  const typeBuf = Buffer.from(terrainType);

  const data = {
    id: 'real-beijing',
    name: '实景地形 · 北京西山（开放 DEM）',
    preset: 'real',
    generatedAt: new Date().toISOString(),
    source: 'Mapzen / Tilezen Terrain Tiles (Terrarium, AWS Open Data)',
    sourceUrl: 'https://registry.opendata.aws/terrain-tiles/',
    tileZoom: zoom,
    bounds: [[south, west], [north, east]],
    cols, rows,
    rawElevation: { min: Math.round(rawMin * 10) / 10, max: Math.round(rawMax * 10) / 10 },
    simElevation: { min: 2.5, max: maxOut, verticalScaleNote: 'Linear normalized power curve; not real-scale height' },
    typeCounts: counts,
    derivationNote: 'Elevation resampled from open Terrarium DEM; land cover (plain/forest/urban/mountain/water/swamp) heuristically derived from real elevation/slope for simulation gameplay, not official land-cover data.',
    attribution: ATTRIBUTION,
    elevationEncoding: 'int16-le decimeters',
    elevation: elevBuf.toString('base64'),
    terrainTypeEncoding: 'uint8',
    terrainType: typeBuf.toString('base64')
  };
  fs.mkdirSync(path.dirname(opts.out), { recursive: true });
  fs.writeFileSync(opts.out, JSON.stringify(data));
  console.log(`Saved ${opts.out} (${(fs.statSync(opts.out).size / 1024).toFixed(1)} KB)`);
}

main().catch(err => {
  console.error('FETCH_TERRAIN_FAIL', err);
  process.exit(1);
});
