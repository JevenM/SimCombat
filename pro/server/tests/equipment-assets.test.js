const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { listEquipment } = require('../src/data/equipment/Database');

const MODELS_DIR = path.join(__dirname, '../../client/assets/models');

test('装备视觉资产：所有 visual.model / lod 引用文件存在且参数合法', () => {
  const { database } = listEquipment();
  const keys = Object.keys(database);
  assert.ok(keys.length >= 6, '装备库不应为空');

  const referencedFiles = new Set();
  for (const key of keys) {
    const visual = database[key]?.visual;
    assert.ok(visual && typeof visual === 'object', `${key} 缺少 visual 描述`);

    const scale = Number(visual.scale);
    assert.ok(Number.isFinite(scale) && scale > 0, `${key}.visual.scale 必须为正数`);
    assert.ok(Array.isArray(visual.lod), `${key}.visual.lod 必须为数组`);

    if (visual.model) {
      referencedFiles.add(visual.model);
      assert.ok(
        fs.existsSync(path.join(MODELS_DIR, visual.model)),
        `${key} 引用的模型不存在: ${visual.model}`
      );
    }

    for (const [index, level] of visual.lod.entries()) {
      assert.ok(level && typeof level.model === 'string' && level.model.trim(),
        `${key}.visual.lod[${index}] 缺少 model`);
      referencedFiles.add(level.model);
      assert.ok(
        fs.existsSync(path.join(MODELS_DIR, level.model)),
        `${key} 的 LOD 模型不存在: ${level.model}`
      );
      if (level.distance !== undefined) {
        assert.ok(Number.isFinite(Number(level.distance)) && Number(level.distance) >= 0,
          `${key}.visual.lod[${index}].distance 必须为非负数`);
      }
    }
  }

  // 当前代码库自带 6 个基础 GLB 与 12 个 LOD 文件
  assert.ok(referencedFiles.size >= 18, `应至少引用 18 个模型文件，实际 ${referencedFiles.size}`);
});

function glbTriangleCount(filePath) {
  const buf = fs.readFileSync(filePath);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const primitive = json.meshes[0].primitives[0];
  const acc = json.accessors[primitive.indices];
  return acc.count / 3;
}

test('LOD 资源：每个基础模型都有两级低模且面数逐级下降', () => {
  const { database } = listEquipment();
  const baseModels = new Set();
  for (const data of Object.values(database)) {
    if (data?.visual?.model) baseModels.add(data.visual.model);
  }
  assert.ok(baseModels.size >= 6);

  for (const base of baseModels) {
    const stem = base.replace(/\.glb$/i, '');
    const basePath = path.join(MODELS_DIR, base);
    const lod1Path = path.join(MODELS_DIR, `${stem}_lod1.glb`);
    const lod2Path = path.join(MODELS_DIR, `${stem}_lod2.glb`);
    for (const p of [basePath, lod1Path, lod2Path]) {
      assert.ok(fs.existsSync(p), `模型文件缺失: ${path.basename(p)}`);
    }
    const t0 = glbTriangleCount(basePath);
    const t1 = glbTriangleCount(lod1Path);
    const t2 = glbTriangleCount(lod2Path);
    assert.ok(t1 < t0 && t1 / t0 < 0.65, `${stem} lod1 面数下降不足: ${t0} -> ${t1}`);
    assert.ok(t2 < t1 && t2 / t0 < 0.3, `${stem} lod2 面数下降不足: ${t0} -> ${t2}`);
  }
});

test('装备视觉描述：lod 包含 0 距离基础级与两级低模', () => {
  const { database } = listEquipment();
  for (const [key, data] of Object.entries(database)) {
    const lod = data?.visual?.lod;
    assert.ok(Array.isArray(lod) && lod.length === 3, `${key} 应有 3 级 LOD`);
    assert.equal(lod[0].model, data.visual.model, `${key} LOD0 应为原始模型`);
    assert.equal(lod[0].distance, 0);
    assert.ok(lod[1].distance > 0 && lod[2].distance > lod[1].distance, `${key} LOD 距离应递增`);
  }
});

test('本地 GLTFLoader：vendor 文件存在且 index.html 优先本地加载', () => {
  const vendor = path.join(__dirname, '../../client/vendor/GLTFLoader.js');
  assert.ok(fs.existsSync(vendor), '缺少 vendor/GLTFLoader.js');
  const code = fs.readFileSync(vendor, 'utf8');
  assert.ok(code.includes('THREE.GLTFLoader = GLTFLoader'), 'vendor/GLTFLoader.js 未导出 THREE.GLTFLoader');

  const html = fs.readFileSync(path.join(__dirname, '../../client/index.html'), 'utf8');
  const localTag = html.match(/<script src="vendor\/GLTFLoader\.js\?v=\d+"><\/script>/);
  assert.ok(localTag, 'index.html 应通过本地 vendor 加载 GLTFLoader');
  const cdnPrimary = html.match(/<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/three@0\.128\.0\/examples\/js\/loaders\/GLTFLoader\.js"><\/script>/);
  assert.equal(cdnPrimary, null, 'index.html 不应再以 CDN 作为 GLTFLoader 主加载源');
});
