#!/usr/bin/env node
/**
 * build-model-lod.js - 离线的 GLB 低模（LOD）生成脚本（零依赖）
 *
 * 做法：对单网格 GLB 按“空间网格 + 法线方位 + UV 粗分箱”做顶点聚类抽稀，
 * 保留材质、贴图、UV 与法线，仅替换几何体 accessors；输出：
 *   <name>_lod1.glb（约 50% 三角面）
 *   <name>_lod2.glb（约 18% 三角面）
 *
 * 用法：node pro/server/scripts/build-model-lod.js [modelsDir]
 */
const fs = require('fs');
const path = require('path');

const COMPONENT_SIZE = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const TYPE_COUNT = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const LOD_LEVELS = [
  { suffix: '_lod1', ratio: 0.5 },
  { suffix: '_lod2', ratio: 0.18 }
];

function parseGlb(buffer) {
  if (buffer.readUInt32LE(0) !== 0x46546c67) throw new Error('不是 GLB 文件');
  const total = buffer.readUInt32LE(8);
  let offset = 12;
  let json = null;
  let bin = null;
  while (offset < total) {
    const len = buffer.readUInt32LE(offset);
    const type = buffer.readUInt32LE(offset + 4);
    const data = buffer.subarray(offset + 8, offset + 8 + len);
    if (type === 0x4e4f534a) json = JSON.parse(data.toString('utf8'));
    else if (type === 0x004e4942) bin = Buffer.from(data);
    offset += 8 + len;
  }
  if (!json || !bin) throw new Error('GLB 缺少 JSON 或 BIN 块');
  return { json, bin };
}

function readComponent(bin, offset, componentType) {
  switch (componentType) {
    case 5126: return bin.readFloatLE(offset);
    case 5125: return bin.readUInt32LE(offset);
    case 5123: return bin.readUInt16LE(offset);
    case 5121: return bin.readUInt8(offset);
    case 5122: return bin.readInt16LE(offset);
    case 5120: return bin.readInt8(offset);
    default: throw new Error(`不支持的 componentType: ${componentType}`);
  }
}

function readAccessor(json, bin, accessorIndex) {
  const acc = json.accessors[accessorIndex];
  const bv = json.bufferViews[acc.bufferView];
  const comps = TYPE_COUNT[acc.type];
  const compSize = COMPONENT_SIZE[acc.componentType];
  const stride = bv.byteStride || comps * compSize;
  const base = (bv.byteOffset || 0) + (acc.byteOffset || 0);
  const data = new Array(acc.count * comps);
  for (let i = 0; i < acc.count; i++) {
    for (let c = 0; c < comps; c++) {
      data[i * comps + c] = readComponent(bin, base + i * stride + c * compSize, acc.componentType);
    }
  }
  return { data, count: acc.count, comps, componentType: acc.componentType };
}

function normalize3(x, y, z) {
  const len = Math.hypot(x, y, z) || 1;
  return [x / len, y / len, z / len];
}

function clusterGrid(geo, resolution) {
  const { positions, normals, uvs, indices } = geo;
  const vertCount = positions.length / 3;

  // 包围盒
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < vertCount; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const maxExtent = Math.max(maxX - minX, maxY - minY, maxZ - minZ) || 1;
  const cell = maxExtent / resolution;

  const clusters = new Map();
  const oldToNew = new Int32Array(vertCount);
  const posAcc = [];
  const norAcc = [];
  const uvAcc = [];
  const counts = [];

  for (let i = 0; i < vertCount; i++) {
    const x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
    const nx = normals ? normals[i * 3] || 0 : 0;
    const ny = normals ? normals[i * 3 + 1] || 1 : 1;
    const nz = normals ? normals[i * 3 + 2] || 0 : 0;
    const [unx, uny, unz] = normalize3(nx, ny, nz);
    const normalBin = (unx >= 0 ? 1 : 0) | (uny >= 0 ? 2 : 0) | (unz >= 0 ? 4 : 0);
    const u = uvs ? uvs[i * 2] : 0;
    const v = uvs ? uvs[i * 2 + 1] : 0;
    const uvBin = `${Math.floor(u * 16)},${Math.floor(v * 16)}`;
    const ix = Math.floor((x - minX) / cell);
    const iy = Math.floor((y - minY) / cell);
    const iz = Math.floor((z - minZ) / cell);
    const key = `${ix},${iy},${iz}|${normalBin}|${uvBin}`;

    let cluster = clusters.get(key);
    if (cluster === undefined) {
      cluster = counts.length;
      clusters.set(key, cluster);
      posAcc.push(0, 0, 0);
      norAcc.push(0, 0, 0);
      uvAcc.push(0, 0);
      counts.push(0);
    }
    oldToNew[i] = cluster;
    posAcc[cluster * 3] += x;
    posAcc[cluster * 3 + 1] += y;
    posAcc[cluster * 3 + 2] += z;
    norAcc[cluster * 3] += unx;
    norAcc[cluster * 3 + 1] += uny;
    norAcc[cluster * 3 + 2] += unz;
    uvAcc[cluster * 2] += u;
    uvAcc[cluster * 2 + 1] += v;
    counts[cluster] += 1;
  }

  const newCount = counts.length;
  const outPos = new Float32Array(newCount * 3);
  const outNor = new Float32Array(newCount * 3);
  const outUv = new Float32Array(newCount * 2);
  for (let c = 0; c < newCount; c++) {
    const n = counts[c];
    outPos[c * 3] = posAcc[c * 3] / n;
    outPos[c * 3 + 1] = posAcc[c * 3 + 1] / n;
    outPos[c * 3 + 2] = posAcc[c * 3 + 2] / n;
    const [nx, ny, nz] = normalize3(norAcc[c * 3], norAcc[c * 3 + 1], norAcc[c * 3 + 2]);
    outNor[c * 3] = nx; outNor[c * 3 + 1] = ny; outNor[c * 3 + 2] = nz;
    outUv[c * 2] = uvAcc[c * 2] / n;
    outUv[c * 2 + 1] = uvAcc[c * 2 + 1] / n;
  }

  const seenFaces = new Set();
  const outIndices = [];
  for (let i = 0; i < indices.length; i += 3) {
    const a = oldToNew[indices[i]];
    const b = oldToNew[indices[i + 1]];
    const c = oldToNew[indices[i + 2]];
    if (a === b || b === c || a === c) continue;
    const key = a < b
      ? (b < c ? `${a},${b},${c}` : (a < c ? `${a},${c},${b}` : `${c},${a},${b}`))
      : (a < c ? `${b},${a},${c}` : (b < c ? `${b},${c},${a}` : `${c},${b},${a}`));
    if (seenFaces.has(key)) continue;
    seenFaces.add(key);
    outIndices.push(a, b, c);
  }

  return { positions: outPos, normals: outNor, uvs: outUv, indices: outIndices, triangles: outIndices.length / 3 };
}

function decimate(geo, targetTriangles) {
  let lo = 4;
  let hi = 160;
  let best = null;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    const result = clusterGrid(geo, mid);
    if (!best || Math.abs(result.triangles - targetTriangles) < Math.abs(best.triangles - targetTriangles)) {
      best = result;
    }
    if (result.triangles < targetTriangles) lo = mid + 1;
    else hi = mid - 1;
  }
  return best;
}

function buildGeometry(buffer) {
  const { json, bin } = parseGlb(buffer);
  if (!json.meshes || json.meshes.length !== 1 || json.meshes[0].primitives.length !== 1) {
    throw new Error('仅支持单网格单图元 GLB');
  }
  if ((json.buffers || []).length !== 1) throw new Error('仅支持内嵌单 buffer 的 GLB');
  const primitive = json.meshes[0].primitives[0];
  const attributes = primitive.attributes || {};
  if (attributes.POSITION === undefined || primitive.indices === undefined) {
    throw new Error('缺少 POSITION 或 indices');
  }
  const pos = readAccessor(json, bin, attributes.POSITION);
  const nor = attributes.NORMAL !== undefined ? readAccessor(json, bin, attributes.NORMAL) : null;
  const uv = attributes.TEXCOORD_0 !== undefined ? readAccessor(json, bin, attributes.TEXCOORD_0) : null;
  const idx = readAccessor(json, bin, primitive.indices);
  const positions = pos.data;
  const normals = nor ? nor.data : null;
  const uvs = uv ? uv.data : null;
  const indices = idx.data.map(v => Number(v));
  const triangles = indices.length / 3;

  const geometryAccessorIndices = new Set(Object.values(attributes).concat(primitive.indices));
  const geometryBufferViews = new Set();
  for (const ai of geometryAccessorIndices) {
    const acc = json.accessors[ai];
    if (acc && acc.bufferView !== undefined) geometryBufferViews.add(acc.bufferView);
  }

  const outputs = [];
  for (const level of LOD_LEVELS) {
    const target = Math.max(1, Math.round(triangles * level.ratio));
    const result = decimate({ positions, normals, uvs, indices }, target);
    outputs.push({ suffix: level.suffix, ratio: level.ratio, result, triangles });
  }
  return { json, bin, geometryAccessorIndices, geometryBufferViews, originTriangles: triangles, outputs };
}

function retextureGlb(built, output) {
  const { geometryAccessorIndices, geometryBufferViews } = built;
  const json = JSON.parse(JSON.stringify(built.json));
  const oldBin = built.bin;

  // 1. 重新打包非几何 bufferView（贴图等），保持 4 字节对齐
  const keptViews = [];
  const viewMap = new Map();
  const chunks = [];
  let offset = 0;
  for (let i = 0; i < json.bufferViews.length; i++) {
    if (geometryBufferViews.has(i)) continue;
    const bv = json.bufferViews[i];
    const start = bv.byteOffset || 0;
    const slice = oldBin.subarray(start, start + bv.byteLength);
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const newBv = { ...bv, byteOffset: offset };
    delete newBv.byteStride;
    viewMap.set(i, keptViews.length);
    keptViews.push(newBv);
    chunks.push(slice);
    offset += slice.length;
  }

  // 2. 保留非几何 accessors，移除旧几何 accessors
  const keptAccessors = [];
  const accessorMap = new Map();
  for (let i = 0; i < json.accessors.length; i++) {
    if (geometryAccessorIndices.has(i)) continue;
    const acc = { ...json.accessors[i] };
    acc.bufferView = viewMap.get(acc.bufferView);
    accessorMap.set(i, keptAccessors.length);
    keptAccessors.push(acc);
  }
  // 3. 图片引用的 bufferView 同样需要重映射（否则贴图读取错位）
  for (const image of json.images || []) {
    if (image.bufferView === undefined) continue;
    const mapped = viewMap.get(image.bufferView);
    if (mapped === undefined) throw new Error('图片引用了被移除的 bufferView');
    image.bufferView = mapped;
  }
  for (const skin of json.skins || []) {
    if (Array.isArray(skin.joints)) skin.joints = skin.joints.slice();
  }

  const pushView = (buffer, target) => {
    const pad = (4 - (offset % 4)) % 4;
    if (pad) { chunks.push(Buffer.alloc(pad)); offset += pad; }
    const bv = { buffer: 0, byteOffset: offset, byteLength: buffer.length };
    if (target) bv.target = target;
    chunks.push(buffer);
    offset += buffer.length;
    keptViews.push(bv);
    return keptViews.length - 1;
  };

  const { result } = output;
  const posBuf = Buffer.from(result.positions.buffer, result.positions.byteOffset, result.positions.byteLength);
  const norBuf = Buffer.from(result.normals.buffer, result.normals.byteOffset, result.normals.byteLength);
  const uvBuf = Buffer.from(result.uvs.buffer, result.uvs.byteOffset, result.uvs.byteLength);
  const useUint16 = result.positions.length / 3 <= 65535;
  const idxArray = useUint16 ? Uint16Array.from(result.indices) : Uint32Array.from(result.indices);
  const idxBuf = Buffer.from(idxArray.buffer, idxArray.byteOffset, idxArray.byteLength);

  const posView = pushView(posBuf, 34962);
  const norView = pushView(norBuf, 34962);
  const uvView = pushView(uvBuf, 34962);
  const idxView = pushView(idxBuf, 34963);

  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let i = 0; i < result.positions.length; i += 3) {
    const x = result.positions[i], y = result.positions[i + 1], z = result.positions[i + 2];
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (y < minY) minY = y; if (y > maxY) maxY = y;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const posAccessor = keptAccessors.length;
  keptAccessors.push({
    bufferView: posView, componentType: 5126, count: result.positions.length / 3,
    type: 'VEC3', min: [minX, minY, minZ], max: [maxX, maxY, maxZ]
  });
  const norAccessor = keptAccessors.length;
  keptAccessors.push({
    bufferView: norView, componentType: 5126, count: result.normals.length / 3, type: 'VEC3'
  });
  const uvAccessor = keptAccessors.length;
  keptAccessors.push({
    bufferView: uvView, componentType: 5126, count: result.uvs.length / 2, type: 'VEC2'
  });
  const idxAccessor = keptAccessors.length;
  keptAccessors.push({
    bufferView: idxView, componentType: useUint16 ? 5123 : 5125,
    count: result.indices.length, type: 'SCALAR'
  });

  json.accessors = keptAccessors;
  json.bufferViews = keptViews;
  const primitive = json.meshes[0].primitives[0];
  primitive.attributes = { POSITION: posAccessor, NORMAL: norAccessor, TEXCOORD_0: uvAccessor };
  primitive.indices = idxAccessor;
  json.buffers = [{ byteLength: offset }];

  // 3. 组装 GLB
  let jsonBuf = Buffer.from(JSON.stringify(json), 'utf8');
  const jsonPad = (4 - (jsonBuf.length % 4)) % 4;
  if (jsonPad) jsonBuf = Buffer.concat([jsonBuf, Buffer.alloc(jsonPad, 0x20)]);
  let binBuf = Buffer.concat(chunks);
  const binPad = (4 - (binBuf.length % 4)) % 4;
  if (binPad) binBuf = Buffer.concat([binBuf, Buffer.alloc(binPad)]);
  const header = Buffer.alloc(12);
  header.writeUInt32LE(0x46546c67, 0);
  header.writeUInt32LE(2, 4);
  header.writeUInt32LE(12 + 8 + jsonBuf.length + 8 + binBuf.length, 8);
  const jsonHeader = Buffer.alloc(8);
  jsonHeader.writeUInt32LE(jsonBuf.length, 0);
  jsonHeader.writeUInt32LE(0x4e4f534a, 4);
  const binHeader = Buffer.alloc(8);
  binHeader.writeUInt32LE(binBuf.length, 0);
  binHeader.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([header, jsonHeader, jsonBuf, binHeader, binBuf]);
}

function main() {
  const modelsDir = process.argv[2]
    ? path.resolve(process.argv[2])
    : path.join(__dirname, '../../client/assets/models');
  const baseModels = fs.readdirSync(modelsDir)
    .filter(f => f.endsWith('.glb') && !/_lod\d\.glb$/.test(f))
    .sort();
  if (baseModels.length === 0) throw new Error('未找到基础 GLB 模型: ' + modelsDir);

  for (const file of baseModels) {
    const inputPath = path.join(modelsDir, file);
    const buffer = fs.readFileSync(inputPath);
    const built = buildGeometry(buffer);
    const stem = file.replace(/\.glb$/, '');
    const report = [];
    for (const output of built.outputs) {
      const lodBuffer = retextureGlb(built, output);
      const outPath = path.join(modelsDir, `${stem}${output.suffix}.glb`);
      fs.writeFileSync(outPath, lodBuffer);
      report.push({
        file: path.basename(outPath),
        tris: `${built.originTriangles} -> ${output.result.triangles} (${Math.round(output.result.triangles / built.originTriangles * 100)}%)`,
        sizeKB: `${Math.round(buffer.length / 1024)} -> ${Math.round(lodBuffer.length / 1024)}`
      });
    }
    console.log(`[LOD] ${file}`);
    for (const r of report) console.log(`  ${r.file}: tris ${r.tris}, sizeKB ${r.sizeKB}`);
  }
}

if (require.main === module) {
  main();
}

module.exports = { parseGlb, buildGeometry, retextureGlb };
