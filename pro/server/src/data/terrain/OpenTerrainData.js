/**
 * OpenTerrainData - 开放 DEM 地形预设的离线读取/解码模块
 * 数据由 scripts/fetch-open-terrain.js 从 Mapzen/AWS Terrain Tiles 生成并内嵌在 JSON 中，
 * 运行时完全离线，不发起任何网络请求。
 */
const fs = require('fs');
const path = require('path');

class OpenTerrainData {
  static PRESET_FILES = {
    real: 'real-beijing.json'
  };

  static _cache = new Map();

  /** 是否存在该开放地形预设 */
  static has(preset = 'real') {
    return Object.prototype.hasOwnProperty.call(OpenTerrainData.PRESET_FILES, preset);
  }

  /**
   * 加载地形预设（按需解码并缓存）
   * @param {string} preset - 预设键（当前支持 'real'）
   * @param {number|null} cols - 目标列数（与源数据不同时自动重采样）
   * @param {number|null} rows - 目标行数
   * @returns {{cols:number,rows:number,elevation:Float32Array,terrainType:Uint8Array,meta:Object}|null}
   */
  static load(preset = 'real', cols = null, rows = null) {
    const file = OpenTerrainData.PRESET_FILES[preset];
    if (!file) return null;
    let data = OpenTerrainData._cache.get(preset);
    if (!data) {
      const filePath = path.join(__dirname, file);
      if (!fs.existsSync(filePath)) return null;
      try {
        const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        data = OpenTerrainData._decode(raw);
        OpenTerrainData._cache.set(preset, data);
      } catch (err) {
        console.error(`加载开放地形预设失败 (${preset}):`, err.message);
        return null;
      }
    }
    if (!cols || !rows || (cols === data.cols && rows === data.rows)) return data;
    return OpenTerrainData._resample(data, cols, rows);
  }

  static _decode(raw) {
    const cols = Number(raw.cols) || 0;
    const rows = Number(raw.rows) || 0;
    if (!cols || !rows) throw new Error('地形数据缺少 cols/rows');
    const elevBuf = Buffer.from(raw.elevation || '', 'base64');
    const typeBuf = Buffer.from(raw.terrainType || '', 'base64');
    const count = cols * rows;
    if (elevBuf.length < count * 2 || typeBuf.length < count) throw new Error('地形数据长度不足');
    const elevation = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      elevation[i] = elevBuf.readInt16LE(i * 2) / 10;
    }
    const terrainType = new Uint8Array(count);
    for (let i = 0; i < count; i++) terrainType[i] = typeBuf[i];
    const { elevation: _e, terrainType: _t, ...meta } = raw;
    return { cols, rows, elevation, terrainType, meta };
  }

  static _resample(data, cols, rows) {
    const elevation = new Float32Array(cols * rows);
    const terrainType = new Uint8Array(cols * rows);
    const srcCols = data.cols;
    const srcRows = data.rows;
    for (let y = 0; y < rows; y++) {
      const fy = rows > 1 ? (y / (rows - 1)) * (srcRows - 1) : 0;
      const y0 = Math.floor(fy);
      const y1 = Math.min(srcRows - 1, y0 + 1);
      const ty = fy - y0;
      for (let x = 0; x < cols; x++) {
        const fx = cols > 1 ? (x / (cols - 1)) * (srcCols - 1) : 0;
        const x0 = Math.floor(fx);
        const x1 = Math.min(srcCols - 1, x0 + 1);
        const tx = fx - x0;
        const e00 = data.elevation[y0 * srcCols + x0];
        const e10 = data.elevation[y0 * srcCols + x1];
        const e01 = data.elevation[y1 * srcCols + x0];
        const e11 = data.elevation[y1 * srcCols + x1];
        const top = e00 + (e10 - e00) * tx;
        const bottom = e01 + (e11 - e01) * tx;
        elevation[y * cols + x] = top + (bottom - top) * ty;
        const nx = Math.max(0, Math.min(srcCols - 1, Math.round(fx)));
        const ny = Math.max(0, Math.min(srcRows - 1, Math.round(fy)));
        terrainType[y * cols + x] = data.terrainType[ny * srcCols + nx];
      }
    }
    return { cols, rows, elevation, terrainType, meta: data.meta };
  }
}

module.exports = OpenTerrainData;
