const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function loadClientModule(file, globals = {}) {
  const code = fs.readFileSync(path.join(__dirname, '../../client/js', file), 'utf8');
  const sandbox = {
    window: {},
    console,
    ...globals
  };
  sandbox.window = sandbox.window;
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox, { filename: file });
  return sandbox;
}

class FakeMaterial {
  constructor() { this.userData = {}; this.disposed = false; }
  clone() {
    const m = new FakeMaterial();
    m.userData = { ...this.userData };
    return m;
  }
  dispose() { this.disposed = true; }
}

class FakeObject {
  constructor() { this.userData = {}; this.children = []; }
  traverse(fn) { fn(this); for (const c of this.children) c.traverse(fn); }
  add(obj) { this.children.push(obj); return this; }
  clone() {
    const copy = new FakeObject();
    copy.userData = { ...this.userData };
    copy.children = this.children.map(c => c.clone());
    return copy;
  }
}

class FakeMesh extends FakeObject {
  constructor() {
    super();
    this.isMesh = true;
    this.material = new FakeMaterial();
  }
  clone() {
    const copy = new FakeMesh();
    copy.userData = { ...this.userData };
    copy.material = this.material.clone();
    return copy;
  }
}

class FakeLOD extends FakeObject {
  constructor() {
    super();
    this.isLOD = true;
    this.levels = [];
  }
  addLevel(object, distance) {
    this.levels.push({ object, distance });
    this.add(object);
  }
}

test('ModelLibrary：按描述符构建多级 LOD，失败级别自动跳过', async () => {
  const { window } = loadClientModule('scene/ModelLibrary.js');
  const lib = new window.ModelLibrary({ LOD: FakeLOD }, 'assets/models');
  lib.load = async (key) => {
    if (key.includes('#lod1')) return null; // 中间一级加载失败，应被跳过
    const scene = new FakeObject();
    scene.add(new FakeMesh());
    return scene;
  };

  const result = await lib.loadDescriptor('tank', {
    model: 'tank.glb',
    lod: [
      { model: 'tank_hi.glb', distance: 0 },
      { model: 'tank_mid.glb', distance: 600 },
      { model: 'tank_lo.glb', distance: 2000 }
    ]
  });

  assert.ok(result && result.isLOD);
  assert.equal(result.levels.length, 2);
  assert.deepEqual(result.levels.map(l => l.distance), [0, 2000]);
});

test('ModelLibrary：两/三级 LOD 构建且实例克隆独立，释放实例不误伤模板', async () => {
  const { window } = loadClientModule('scene/ModelLibrary.js');
  const lib = new window.ModelLibrary({ LOD: FakeLOD }, 'assets/models');
  lib.load = async () => {
    const scene = new FakeObject();
    scene.add(new FakeMesh());
    return scene;
  };

  const template = await lib.loadDescriptor('tank', {
    lod: [
      { model: 'tank_mid.glb', distance: 600 },
      { model: 'tank_hi.glb', distance: 0 },
      { model: 'tank_lo.glb', distance: 2000 }
    ]
  });
  assert.equal(template.levels.length, 3);
  assert.deepEqual(template.levels.map(l => l.distance), [0, 600, 2000]);

  const instance = lib.createInstance('tank');
  assert.ok(instance.isLOD);
  assert.equal(instance.levels.length, 3);
  assert.notEqual(instance.levels[0].object, template.levels[0].object);

  const instMat = instance.levels[0].object.children[0].material;
  const tplMat = template.levels[0].object.children[0].material;
  assert.notEqual(instMat, tplMat);

  lib.disposeInstance(instance);
  assert.equal(instMat.disposed, true);
  assert.equal(tplMat.disposed, false);
});

test('View3D：装备视觉描述归一化（兼容 visual 嵌套）并按需驱动 GLB 加载', async () => {
  const sandbox = loadClientModule('View3D.js');
  const View3D = vm.runInContext('View3D', sandbox);

  const normalized = View3D.normalizeModelDescriptors({
    tank: { visual: { model: 'tank.glb', scale: 4.2, lod: [] } },
    apc: { model: 'apc.glb', scale: 3.8 },
    empty: { visual: { model: '', lod: [] } }
  });
  assert.deepEqual(normalized, {
    tank: { model: 'tank.glb', scale: 4.2, lod: [] },
    apc: { model: 'apc.glb', scale: 3.8, lod: [] }
  });

  const calls = [];
  const instance = Object.create(View3D.prototype);
  instance.modelDescriptors = normalized;
  instance.modelLibrary = {
    has: () => false,
    getLoader: () => ({}),
    loadDescriptor: async (key, descriptor) => {
      calls.push([key, descriptor]);
      return { key };
    }
  };
  assert.equal(await instance.ensureModel('tank'), true);
  assert.deepEqual(calls, [['tank', { model: 'tank.glb', scale: 4.2, lod: [] }]]);

  // GLTFLoader 缺失时安全返回 false，不抛出异常
  instance.modelLibrary = { has: () => false, getLoader: () => null };
  assert.equal(await instance.ensureModel('apc'), false);
});

test('TerrainStyler：坡度阈值、着色模式与等高线生成', () => {
  const { window } = loadClientModule('scene/TerrainStyler.js');
  const Styler = window.TerrainStyler;

  const flat = { cols: 3, rows: 3, width: 200, height: 200, elevation: [0, 0, 0, 0, 0, 0, 0, 0, 0] };
  assert.equal(Array.from(Styler.computeSlopeField(flat)).every(v => v === 0), true);

  const steep = {
    cols: 3, rows: 3, width: 300, height: 300,
    elevation: [0, 0, 0, 0, 0, 0, 200, 200, 200],
    terrainType: [2, 2, 2, 2, 2, 2, 2, 2, 2]
  };
  const slope = Styler.computeSlopeField(steep);
  assert.ok(slope[4] > 44 && slope[4] < 46, `中心坡度应约 45°，实际 ${slope[4]}`);

  const slopeColors = Styler.buildSurfaceColors(steep, 'slope', slope);
  assert.ok(slopeColors[4 * 3] > slopeColors[4 * 3 + 1], '超过 30° 应标红');

  const elevationColors = Styler.buildSurfaceColors(steep, 'elevation', slope);
  const typeColors = Styler.buildSurfaceColors(steep, 'type', slope);
  assert.notEqual(slopeColors[4 * 3], elevationColors[4 * 3]);
  assert.notEqual(elevationColors[4 * 3], typeColors[4 * 3]);

  const contours = Styler.buildContourPositions(steep, { interval: 50 });
  // 50/100/150 三条等高线 × 2 个单元格 × 1 段 × 2 点 × 3 坐标
  assert.equal(contours.length, 36);
  assert.ok(Math.abs(contours[1] - 50.6) < 0.01, '首条等高线高程应约为 50m');
});

test('TerrainStyler：双线性高程采样与纵向比例等高线', () => {
  const { window } = loadClientModule('scene/TerrainStyler.js');
  const Styler = window.TerrainStyler;
  const data = {
    cols: 2, rows: 2, width: 1000, height: 1000,
    elevation: [0, 100, 200, 300]
  };
  assert.ok(Math.abs(Styler.sampleElevation(data, 0, 0) - 0) < 1e-6);
  assert.ok(Math.abs(Styler.sampleElevation(data, 1000, 1000) - 300) < 1e-6);
  assert.ok(Math.abs(Styler.sampleElevation(data, 500, 500) - 150) < 1e-6);
  // 越界坐标应被钳制到边缘
  assert.ok(Math.abs(Styler.sampleElevation(data, -999, -999) - 0) < 1e-6);
  assert.ok(Math.abs(Styler.sampleElevation(data, 9999, 9999) - 300) < 1e-6);
  assert.equal(Styler.sampleElevation(null, 100, 100), 0);

  const steep = {
    cols: 3, rows: 3, width: 300, height: 300,
    elevation: [0, 0, 0, 0, 0, 0, 200, 200, 200]
  };
  const scaled = Styler.buildContourPositions(steep, { interval: 50, heightScale: 2 });
  assert.equal(scaled.length, 36);
  assert.ok(Math.abs(scaled[1] - 100.6) < 0.01, '纵向比例 2 时首条等高线应约为 100.6m');
});

test('TerrainStyler：高分辨率连续地形细分、微起伏与平滑着色', () => {
  const { window } = loadClientModule('scene/TerrainStyler.js');
  const Styler = window.TerrainStyler;
  const cols = 20;
  const rows = 20;
  const elevation = new Float32Array(cols * rows);
  const terrainType = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      elevation[r * cols + c] = 40 + Math.sin(c * 0.4) * 25 + Math.cos(r * 0.35) * 15 + c * 2;
      terrainType[r * cols + c] = c < 7 ? 0 : (c < 14 ? 1 : 3);
    }
  }
  const data = { cols, rows, width: 10000, height: 10000, elevation, terrainType };
  const refined = Styler.buildRefinedTerrain(data, { factor: 2, detailAmp: 2.6, maxCols: 401, maxRows: 401 });
  assert.equal(refined.cols, 39);
  assert.equal(refined.rows, 39);
  assert.equal(refined.elevation.length, 39 * 39);
  assert.equal(refined.slope.length, 39 * 39);
  assert.ok(Math.max(...refined.slope) > 1, '细分地形应存在真实坡度变化');

  // 同一个 50m 源栅格内部（细分后）应出现高度起伏，而非整格同高
  const cellSize = 10000 / (cols - 1);
  const baseX = 8 * cellSize;
  const baseY = 8 * cellSize;
  const heights = [];
  for (let dr = 0; dr <= 2; dr++) {
    for (let dc = 0; dc <= 2; dc++) {
      heights.push(Styler.sampleElevation(refined, baseX + (dc * cellSize) / 4, baseY + (dr * cellSize) / 4));
    }
  }
  assert.ok(Math.max(...heights) - Math.min(...heights) > 0.4, '细分后原栅格内部应不再平坦');
  // Catmull-Rom 与双线性在半格附近应有差异（曲面更平滑）
  const cubic = Styler.sampleElevationCubic(data, baseX + cellSize * 0.3, baseY + cellSize * 0.4);
  const linear = Styler.sampleElevation(data, baseX + cellSize * 0.3, baseY + cellSize * 0.4);
  assert.ok(Number.isFinite(cubic) && Math.abs(cubic - linear) > 0.01);

  const colors = Styler.buildRefinedColors(refined, 'type');
  assert.equal(colors.length, 39 * 39 * 3);
  let minColor = Infinity;
  let maxColor = -Infinity;
  for (let i = 0; i < colors.length; i++) {
    if (colors[i] < minColor) minColor = colors[i];
    if (colors[i] > maxColor) maxColor = colors[i];
  }
  assert.ok(minColor >= 0 && maxColor <= 1 && maxColor > minColor, '顶点色应在合法范围且具备变化');
  assert.equal(Styler.buildRefinedColors(refined, 'elevation').length, colors.length);
  assert.equal(Styler.buildRefinedColors(refined, 'slope').length, colors.length);

  // 水体不叠加微起伏（保持平整水面）
  const water = {
    cols: 4, rows: 4, width: 1000, height: 1000,
    elevation: new Float32Array(16).fill(5),
    terrainType: new Uint8Array(16).fill(4)
  };
  const flatWater = Styler.buildRefinedTerrain(water, { factor: 2, detailAmp: 3 });
  assert.ok(Array.from(flatWater.elevation).every(v => Math.abs(v - 5) < 1e-4), '水域细分后应保持平整');
});

test('TerrainLegend：按当前地形统计实际出现的色块、含义与配色', () => {
  const sandbox = { window: {}, console };
  vm.createContext(sandbox);
  for (const file of ['scene/TerrainStyler.js', 'scene/TerrainLegend.js']) {
    vm.runInContext(fs.readFileSync(path.join(__dirname, '../../client/js', file), 'utf8'), sandbox, { filename: file });
  }
  const Styler = sandbox.window.TerrainStyler;
  const Legend = sandbox.window.TerrainLegend;

  const terrain = { cols: 4, rows: 2, terrainType: [0, 0, 1, 2, 0, 1, 5, 5] };
  const summary = Legend.computeTypeSummary(terrain);
  assert.deepEqual(summary.map(s => s.id), [0, 1, 2, 5]);
  assert.deepEqual(summary.map(s => s.percent), [38, 25, 13, 25]);
  assert.equal(summary[0].name, '平原 / 道路');
  assert.equal(summary[2].name, '城市 / 建筑');
  assert.equal(summary[2].meaning, '地面不可通行');

  const model2d = Legend.buildLegendModel(terrain, { viewMode: 'map2d', styleMode: 'type' });
  assert.equal(model2d.kind, 'types');
  assert.equal(model2d.title, '地形图例 · 当前地形');
  assert.equal(model2d.rows.length, 4);
  assert.equal(model2d.rows[0].color, Styler.MAP2D_PALETTE[0]);

  // split 视图以 2D 地形类型为主，不切换为 3D 高程/坡度图例
  const splitModel = Legend.buildLegendModel(terrain, { viewMode: 'split', styleMode: 'elevation' });
  assert.equal(splitModel.kind, 'types');
  assert.equal(splitModel.rows[0].color, Styler.MAP2D_PALETTE[0]);

  const model3d = Legend.buildLegendModel(terrain, { viewMode: '3d', styleMode: 'type' });
  assert.ok(model3d.title.includes('3D'));
  assert.equal(model3d.rows[0].color, Styler.rgbToHex(Styler.TYPE_PALETTE[0]));
  assert.notEqual(model3d.rows[0].color, Styler.MAP2D_PALETTE[0]);

  const elevation = Array.from({ length: 8 }, (_, i) => i * 50);
  const elevModel = Legend.buildLegendModel({ ...terrain, elevation }, { viewMode: '3d', styleMode: 'elevation' });
  assert.equal(elevModel.kind, 'elevation');
  assert.equal(elevModel.rows.length, 5);
  assert.ok(elevModel.rows[0].name.includes('0m'));
  assert.ok(elevModel.rows[4].name.includes('350m'));
  assert.equal(elevModel.rows[0].color, Styler.rgbToHex(Styler._elevationRamp(0)));

  const slopeModel = Legend.buildLegendModel(terrain, { viewMode: '3d', styleMode: 'slope' });
  assert.equal(slopeModel.kind, 'slope');
  assert.equal(slopeModel.rows.length, 4);
  assert.equal(slopeModel.rows[3].color, Styler.rgbToHex(Styler._slopeColor(35)));

  assert.deepEqual(Legend.buildLegendModel(null).rows, []);
  assert.deepEqual(Legend.computeTypeSummary(null), []);
});

test('Map2D 地形瓦片：不同缩放级别同一栅格位置一致且南北方向正确', () => {
  const sandbox = { window: {}, console };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  const scripts = [
    path.join(__dirname, '../../shared/CoordinateMath.js'),
    path.join(__dirname, '../../client/js/scene/TerrainStyler.js'),
    path.join(__dirname, '../../client/js/Map2D.js')
  ];
  for (const file of scripts) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: path.basename(file) });
  }
  const CM = sandbox.CoordinateMath;
  const Map2D = vm.runInContext('Map2D', sandbox);
  assert.ok(CM && Map2D);

  const map2d = Object.create(Map2D.prototype);
  map2d.coordTransform = CM.createTransform([[39.4, 115.9], [40.4, 116.9]]);
  map2d._defaultOrigin = null;

  // 2×2 栅格：索引 0 西南、1 东南、2 西北、3 东北；使用四种互不相同的颜色
  const terrainType = [0, 1, 2, 3];
  const palette = { 0: '#ff0000', 1: '#00ff00', 2: '#0000ff', 3: '#ffff00' };
  const cols = 2, rows = 2, width = 10000, height = 10000;

  const renderAllRectsAtZoom = (z) => {
    const worldSize = 256 * Math.pow(2, z);
    const project = (lat, lng) => {
      const sin = Math.sin(lat * Math.PI / 180);
      return {
        x: ((lng + 180) / 360) * worldSize,
        y: (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * worldSize
      };
    };
    const p0 = project(...Object.values(CM.simToGeo(0, 0, map2d.coordTransform, null)));
    const p1 = project(...Object.values(CM.simToGeo(10000, 10000, map2d.coordTransform, null)));
    const minTx = Math.floor(Math.min(p0.x, p1.x) / 256) - 1;
    const maxTx = Math.floor(Math.max(p0.x, p1.x) / 256) + 1;
    const minTy = Math.floor(Math.min(p0.y, p1.y) / 256) - 1;
    const maxTy = Math.floor(Math.max(p0.y, p1.y) / 256) + 1;
    const byStyle = new Map();
    for (let ty = minTy; ty <= maxTy; ty++) {
      for (let tx = minTx; tx <= maxTx; tx++) {
        const coords = { x: tx, y: ty, z };
        const ctx = {
          fillStyle: '',
          fillRect(x, y, w, h) {
            const style = this.fillStyle;
            if (!byStyle.has(style)) {
              byStyle.set(style, { x: x + tx * 256, y: y + ty * 256, w, h });
            }
          }
        };
        map2d.drawTerrainWithTransform(
          ctx, { x: 256, y: 256 }, coords, map2d.getTileBounds(coords),
          terrainType, null, cols, rows, width, height, palette
        );
      }
    }
    return { worldSize, byStyle };
  };

  const zoomResults = [];
  for (const z of [9, 11, 13, 15]) {
    const { worldSize, byStyle } = renderAllRectsAtZoom(z);
    const styleOf = (type) => `rgb(${Math.round((type === 0 || type === 3 ? 255 : 0) * 0.72)},${Math.round((type === 1 || type === 3 ? 255 : 0) * 0.72)},${Math.round((type === 2 ? 255 : 0) * 0.72)})`;
    const normalized = {};
    for (const type of [0, 1, 2, 3]) {
      const rect = byStyle.get(styleOf(type));
      assert.ok(rect, `zoom=${z} 应绘制类型 ${type} 的色块`);
      normalized[type] = {
        nx: (rect.x + rect.w / 2) / worldSize,
        ny: (rect.y + rect.h / 2) / worldSize
      };
    }
    // 索引 0 西南、1 东南、2 西北：东侧 x 更大、北侧 y 更小（Web Mercator 像素 y 向下）
    assert.ok(normalized[1].nx > normalized[0].nx, '东南格应位于西南格东侧');
    assert.ok(normalized[2].ny < normalized[0].ny, '西北格应位于西南格北侧（像素 y 更小）');

    // 中心位置应与仿真格中心经 Web Mercator 投影结果一致
    for (const [type, sim] of [[0, [2500, 2500]], [1, [7500, 2500]], [2, [2500, 7500]], [3, [7500, 7500]]]) {
      const ll = CM.simToGeo(sim[0], sim[1], map2d.coordTransform, null);
      const sin = Math.sin(ll.lat * Math.PI / 180);
      const expX = ((ll.lng + 180) / 360);
      const expY = (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI));
      assert.ok(Math.abs(normalized[type].nx - expX) < 2e-4, `zoom=${z} 类型 ${type} 经度投影偏差过大`);
      assert.ok(Math.abs(normalized[type].ny - expY) < 2e-4, `zoom=${z} 类型 ${type} 纬度投影偏差过大`);
    }
    zoomResults.push(normalized);
  }

  // 不同缩放级别下，同一格中心的世界坐标比例应保持稳定
  for (let i = 1; i < zoomResults.length; i++) {
    for (const type of [0, 1, 2, 3]) {
      assert.ok(Math.abs(zoomResults[i][type].nx - zoomResults[0][type].nx) < 2e-4);
      assert.ok(Math.abs(zoomResults[i][type].ny - zoomResults[0][type].ny) < 2e-4);
    }
  }
});

test('Map2D 单位弹窗与 2D 血条：点击保留基础信息且不重复右侧详细数据', () => {
  const sandbox = { window: {}, console };
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const file of [
    path.join(__dirname, '../../shared/CoordinateMath.js'),
    path.join(__dirname, '../../client/js/scene/TerrainStyler.js'),
    path.join(__dirname, '../../client/js/Map2D.js')
  ]) {
    vm.runInContext(fs.readFileSync(file, 'utf8'), sandbox, { filename: path.basename(file) });
  }
  sandbox.L = { divIcon: opts => opts };
  const Map2D = vm.runInContext('Map2D', sandbox);
  const map2d = Object.create(Map2D.prototype);

  const html = map2d._buildEntityPopupHtml({
    id: 'e1', name: '99A 主战坦克', side: 'red', equipmentType: 'tank', status: 'attacking',
    hp: 65, maxHp: 130, speed: 10, heading: 90, x: 1000, y: 2000, z: 15
  });
  assert.match(html, /99A 主战坦克/);
  assert.match(html, /65\/130/);
  assert.match(html, /攻击/);
  assert.ok(!html.includes('火力配置'), '点击弹窗不应重复右侧面板的火力详细数据');
  assert.ok(!html.includes('探测能力'), '点击弹窗不应重复右侧面板的探测详细数据');
  assert.match(map2d._buildEntityPopupHtml({ id: 'e1', hp: 12, maxHp: 130 }), /12\/130/);

  const icons = map2d.createIcons();
  const groundIcon = icons.createIcon('tank', 'red', false, 40);
  assert.match(groundIcon.html, /unit-icon-body/);
  assert.match(groundIcon.html, /map-hp-bar/);
  assert.match(groundIcon.html, /width:40\.0%/);
  assert.match(groundIcon.html, /#f0c419/);
  const airIcon = icons.createIcon('fighter', 'blue', false, 80);
  assert.match(airIcon.html, /width:80\.0%/);
  assert.match(airIcon.html, /#35c759/);
});

test('SituationPanel：布局状态归一化与浮动边界/尺寸约束', () => {
  const { window } = loadClientModule('core/SituationPanel.js');
  const Panel = window.SituationPanel;

  assert.equal(Panel.normalizeState(null), null);
  assert.deepEqual(Panel.normalizeState({ mode: 'floating', minimized: 1, left: '120', top: 'bad', width: 360 }), {
    mode: 'floating', minimized: true, railCollapsed: false,
    left: 120, top: null, width: 360, height: null
  });
  assert.equal(Panel.normalizeState({ mode: 'unknown' }).mode, 'docked');

  // 容器 1000x600，面板宽 360：left ∈ [0,640]，top ∈ [0,556]（至少保留 44px 标题栏）
  assert.deepEqual(Panel.clampFloatPosition(-50, 9999, 1000, 600, 360), { left: 0, top: 556 });
  assert.deepEqual(Panel.clampFloatPosition(200, 100, 1000, 600, 360), { left: 200, top: 100 });
  assert.deepEqual(Panel.clampFloatPosition(9999, -20, 1000, 600, 360), { left: 640, top: 0 });

  assert.deepEqual(Panel.clampFloatSize(100, 50, 1000, 600), { width: 280, height: 200 });
  assert.deepEqual(Panel.clampFloatSize(5000, 5000, 1000, 600), { width: 976, height: 576 });
  assert.deepEqual(Panel.clampFloatSize(null, null, 1000, 600), { width: 360, height: 560 });
});

test('DockableModules：模块状态归一化与浮动边界/尺寸约束', () => {
  const { window } = loadClientModule('core/DockableModules.js');
  const Mod = window.DockableModules;

  assert.deepEqual(Mod.normalizeState(null), {});
  assert.deepEqual(Mod.normalizeState({
    logs: { mode: 'floating', collapsed: 1, left: '20', top: 'bad', width: 320 },
    bad: null
  }), {
    logs: { mode: 'floating', collapsed: true, left: 20, top: null, width: 320, height: null }
  });
  assert.equal(Mod.normalizeState({ a: { mode: 'other' } }).a.mode, 'docked');

  assert.deepEqual(Mod.clampFloatPosition(-10, 999, 1000, 600, 320), { left: 0, top: 556 });
  assert.deepEqual(Mod.clampFloatPosition(900, -5, 1000, 600, 320), { left: 680, top: 0 });

  assert.deepEqual(Mod.clampFloatSize(100, 50, 1000, 600), { width: 240, height: 140 });
  assert.deepEqual(Mod.clampFloatSize(5000, 5000, 1000, 600), { width: 980, height: 580 });
  assert.deepEqual(Mod.clampFloatSize(null, null, 1000, 600), { width: 320, height: 380 });
});

test('SceneAdapter / SceneRegistry：focus/select/dispose 统一转发并兼容降级', () => {
  const adapterSandbox = loadClientModule('scene/SceneAdapter.js');
  const registrySandbox = loadClientModule('scene/SceneRegistry.js');
  const calls = [];
  const scene = {
    highlightEntity: (id, popup) => calls.push(['select', id, popup]),
    focusEntity: (entity) => calls.push(['focusEntity', entity.id]),
    clear: () => calls.push(['clear']),
    resize: () => calls.push(['resize']),
    dispose: () => calls.push(['dispose'])
  };
  const legacyScene = {
    focusOnPosition: (x, y, z, dist) => calls.push(['focusOnPosition', x, y, z, dist]),
    destroy: () => calls.push(['destroy'])
  };

  const registry = new registrySandbox.window.SceneRegistry();
  registry.register('map2d', new adapterSandbox.window.SceneAdapter(scene));
  registry.register('view3d', new adapterSandbox.window.SceneAdapter(legacyScene));

  registry.select('e1', { openPopup: false });
  registry.focus({ id: 'e1', x: 100, y: 200, z: 30 });
  registry.dispose();

  assert.deepEqual(calls, [
    ['select', 'e1', false],
    ['focusEntity', 'e1'],
    ['focusOnPosition', 100, 200, 30, 1500],
    ['dispose'],
    ['destroy']
  ]);
});
