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
