const test = require('node:test');
const assert = require('node:assert');
const { validateCommand } = require('../src/commands/CommandRouter');
const TerrainManager = require('../src/engine/TerrainManager');

test('拒绝未知命令', () => {
  const result = validateCommand({ cmd: 'notExist' }, { isRunning: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /未知命令/);
});

test('推演运行中拒绝编辑命令', () => {
  const result = validateCommand(
    { cmd: 'createEntity', config: { side: 'red', equipmentType: 'tank', x: 1, y: 2 } },
    { isRunning: true }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /禁止编辑/);
});

test('接受合法的运行命令', () => {
  const result = validateCommand(
    { cmd: 'commandMove', entityId: 'e1', targetX: 100, targetY: 200 },
    { isRunning: true }
  );
  assert.equal(result.ok, true);
});

test('拒绝非法坐标', () => {
  const result = validateCommand(
    { cmd: 'commandMove', entityId: 'e1', targetX: 'abc', targetY: 200 },
    { isRunning: false }
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /坐标/);
});

test('接受合法地形预设命令', () => {
  const result = validateCommand({ cmd: 'setTerrainPreset', preset: 'mountain' }, { isRunning: false });
  assert.equal(result.ok, true);
});

test('拒绝未知地形预设', () => {
  const result = validateCommand({ cmd: 'setTerrainPreset', preset: 'unknown' }, { isRunning: false });
  assert.equal(result.ok, false);
  assert.match(result.error, /地形预设/);
});

test('地形导出包含渲染所需 cols/rows', () => {
  const terrain = new TerrainManager(1000, 1000, 50);
  const data = terrain.exportTerrain();
  assert.equal(data.cols, 20);
  assert.equal(data.rows, 20);
  assert.equal(data.elevation.length, 400);
});

test('地形通行约束区分海陆空', () => {
  const terrain = new TerrainManager(1000, 1000, 50);
  terrain.terrainType.fill(terrain.TERRAIN_TYPES.WATER);
  for (let i = 0; i < terrain.cols * terrain.rows; i++) terrain.updateCellParams(i);

  assert.equal(terrain.isPassableFor(500, 500, 'naval'), true);
  assert.equal(terrain.isPassableFor(500, 500, 'wheeled'), false);
  assert.equal(terrain.isPassableFor(500, 500, 'flight'), true);
});

test('地形适配部署：合适的预设位置保持不变', () => {
  const terrain = new TerrainManager(1000, 1000, 50);
  terrain.terrainType.fill(terrain.TERRAIN_TYPES.PLAIN);
  for (let i = 0; i < terrain.cols * terrain.rows; i++) terrain.updateCellParams(i);

  assert.deepEqual(terrain.findDeploymentSpot(500, 500, 'wheeled', []), { x: 500, y: 500 });
});

test('地形适配部署：舰艇只部署在水域', () => {
  const terrain = new TerrainManager(1000, 1000, 50);
  const T = terrain.TERRAIN_TYPES;
  terrain.terrainType.fill(T.PLAIN);
  for (let y = 9; y <= 11; y++) {
    for (let x = 9; x <= 11; x++) terrain.terrainType[y * terrain.cols + x] = T.WATER;
  }
  for (let i = 0; i < terrain.cols * terrain.rows; i++) terrain.updateCellParams(i);

  const spot = terrain.findDeploymentSpot(500, 500, 'naval', []);
  assert.ok(spot);
  assert.equal(terrain.getTerrainType(spot.x, spot.y), T.WATER);
});

test('地形适配部署：地面单位从水域迁移到陆地', () => {
  const terrain = new TerrainManager(1000, 1000, 50);
  const T = terrain.TERRAIN_TYPES;
  terrain.terrainType.fill(T.WATER);
  for (let y = 8; y <= 12; y++) {
    for (let x = 8; x <= 12; x++) terrain.terrainType[y * terrain.cols + x] = T.PLAIN;
  }
  for (let i = 0; i < terrain.cols * terrain.rows; i++) terrain.updateCellParams(i);

  const spot = terrain.findDeploymentSpot(100, 100, 'wheeled', []);
  assert.ok(spot);
  assert.equal(terrain.getTerrainType(spot.x, spot.y), T.PLAIN);
});

test('城市预设：建筑物不可被地面单位穿越', () => {
  const terrain = new TerrainManager();
  terrain.generatePreset('urban');
  let urbanFound = false;
  for (let i = 0; i < terrain.cols * terrain.rows; i++) {
    if (terrain.terrainType[i] === terrain.TERRAIN_TYPES.URBAN) {
      const pos = terrain.gridToWorld(i);
      assert.equal(terrain.isPassableFor(pos.x, pos.y, 'wheeled'), false);
      assert.equal(terrain.isPassableFor(pos.x, pos.y, 'foot'), false);
      urbanFound = true;
      break;
    }
  }
  assert.equal(urbanFound, true);
});

test('城市预设：地面单位部署在可通行的公路/草地上', () => {
  const terrain = new TerrainManager();
  terrain.generatePreset('urban');
  const occupied = [];
  for (const e of ['tank', 'apc', 'infantry']) {
    const mobility = require('../src/data/equipment/Database').getEquipment(e).mobility;
    const spot = terrain.findDeploymentSpot(4500, 4800, mobility, occupied);
    assert.ok(spot);
    assert.equal(terrain.isPassableFor(spot.x, spot.y, mobility), true);
    occupied.push(spot);
  }
});

test('城市预设：A* 寻路绕开建筑且航点均可通行', () => {
  const terrain = new TerrainManager();
  terrain.generatePreset('urban');
  const path = terrain.findPath(800, 800, 4800, 4800, 'wheeled');
  assert.ok(path && path.length > 1);
  assert.ok(path.slice(0, -1).every(p => terrain.isPassableFor(p.x, p.y, 'wheeled')));
});

test('显式阶段状态机：编辑/运行/结束阶段切换', () => {
  const Simulation = require('../src/engine/Simulation');
  const sim = new Simulation();
  assert.equal(sim.phaseState.get(), 'editing');
  sim.isRunning = true;
  assert.equal(sim.phaseState.get(), 'running');
  sim.isRunning = false;
  sim.stats.endTime = Date.now();
  assert.equal(sim.phaseState.get(), 'finished');
});

test('回放阶段拒绝编辑命令，退出后恢复', () => {
  const { validateCommand } = require('../src/commands/CommandRouter');
  const sim = { isRunning: false, stats: {}, phaseState: null };
  sim.phaseState = new (require('../src/engine/PhaseState'))(sim);
  sim.phaseState.enterReplay();

  const blocked = validateCommand({ cmd: 'createEntity', config: { side: 'red', equipmentType: 'tank', x: 1, y: 2 } }, sim);
  assert.equal(blocked.ok, false);
  assert.match(blocked.error, /回放/);

  sim.phaseState.exitReplay();
  const allowed = validateCommand({ cmd: 'createEntity', config: { side: 'red', equipmentType: 'tank', x: 1, y: 2 } }, sim);
  assert.equal(allowed.ok, true);
});

test('推演结束阶段仍允许查看回放与查询回放', () => {
  const Simulation = require('../src/engine/Simulation');
  const sim = new Simulation();
  sim.stats.endTime = Date.now();
  sim.stats.winner = 'red';
  assert.equal(sim.phaseState.get(), 'finished');
  assert.equal(validateCommand({ cmd: 'loadReplay', name: 'r1' }, sim).ok, true);
  assert.equal(validateCommand({ cmd: 'listReplays' }, sim).ok, true);
  assert.equal(validateCommand({ cmd: 'replayInfo', name: 'r1' }, sim).ok, true);
  assert.equal(validateCommand({ cmd: 'replayInfo' }, sim).ok, false);
  assert.equal(validateCommand({ cmd: 'deleteReplay', name: 'r1' }, sim).ok, true);
  // 运行中仍拒绝直接加载回放，避免误切换
  sim.isRunning = true;
  assert.equal(validateCommand({ cmd: 'loadReplay', name: 'r1' }, sim).ok, false);
});

test('开放 DEM 实景地形预设可离线加载并保留真实地形特征', () => {
  const TerrainManager = require('../src/engine/TerrainManager');
  const tm = new TerrainManager(10000, 10000, 50);
  tm.generatePreset('real');
  assert.equal(tm.cols, 200);
  assert.equal(tm.rows, 200);
  const types = new Set(tm.terrainType);
  assert.ok(types.has(0) && types.has(1) && types.has(3), '真实地形应包含平原、森林与山地');
  let min = Infinity, max = -Infinity, sum = 0;
  for (let i = 0; i < tm.elevation.length; i++) {
    const e = tm.elevation[i];
    if (e < min) min = e;
    if (e > max) max = e;
    sum += e;
  }
  assert.ok(min >= 0, '高程不可为负');
  assert.ok(max > 120 && max <= 310, `真实地形应有明显高差，实际 max=${max}`);
  assert.ok(sum / tm.elevation.length > 10, '平均高程应大于低地基准');
  assert.ok(tm.presetMeta && /Mapzen|Terrain Tiles/i.test(tm.presetMeta.source || ''), '应保留开放数据来源元信息');

  // 不同分辨率（默认 100×100）应自动重采样
  const small = new TerrainManager();
  small.generatePreset('real');
  assert.equal(small.cols, 100);
  assert.ok(small.elevation.some(v => v > 100));

  const ok = validateCommand({ cmd: 'setTerrainPreset', preset: 'real' }, { isRunning: false });
  assert.equal(ok.ok, true);
});

test('程序化预设：五种地形均具备自然地物组合与合理起伏', () => {
  const T = new TerrainManager(10000, 10000, 50).TERRAIN_TYPES;
  const cases = [
    { preset: 'mixed', required: [T.PLAIN, T.FOREST, T.MOUNTAIN, T.WATER, T.URBAN, T.DESERT], minMaxElev: 150, maxMaxElev: 400 },
    { preset: 'plain', required: [T.PLAIN, T.FOREST, T.WATER, T.URBAN], minMaxElev: 20, maxMaxElev: 60 },
    { preset: 'mountain', required: [T.MOUNTAIN, T.FOREST, T.WATER, T.PLAIN], minMaxElev: 200, maxMaxElev: 420 },
    { preset: 'urban', required: [T.URBAN, T.PLAIN, T.FOREST, T.WATER], minMaxElev: 4, maxMaxElev: 25 },
    { preset: 'desert', required: [T.DESERT, T.MOUNTAIN, T.WATER, T.FOREST, T.URBAN], minMaxElev: 80, maxMaxElev: 260 }
  ];
  for (const c of cases) {
    const tm = new TerrainManager(10000, 10000, 50);
    tm.generatePreset(c.preset);
    const counts = new Array(7).fill(0);
    let maxE = 0;
    let minE = Infinity;
    for (let i = 0; i < tm.terrainType.length; i++) {
      counts[tm.terrainType[i]]++;
      const e = tm.elevation[i];
      if (e > maxE) maxE = e;
      if (e < minE) minE = e;
    }
    assert.equal(counts.reduce((a, b) => a + b, 0), 40000, `${c.preset} 类型统计应覆盖全部栅格`);
    for (const type of c.required) {
      assert.ok(counts[type] > 0, `${c.preset} 应包含地形类型 ${type}`);
    }
    assert.ok(minE >= 0 && Number.isFinite(minE), `${c.preset} 高程不可为负`);
    assert.ok(maxE >= c.minMaxElev && maxE <= c.maxMaxElev, `${c.preset} 最大高程 ${maxE.toFixed(1)} 应在 ${c.minMaxElev}-${c.maxMaxElev}`);
    assert.ok(tm.presetMeta && tm.presetMeta.procedural === true, `${c.preset} 应标记程序化来源`);
  }
});

test('applyTemplate 必须提供想定模板或场景', () => {
  const missing = validateCommand({ cmd: 'applyTemplate' }, { isRunning: false });
  assert.equal(missing.ok, false);
  const ok = validateCommand({ cmd: 'applyTemplate', template: 'urban', preset: 'urban' }, { isRunning: false });
  assert.equal(ok.ok, true);
});

test('状态广播不再携带逐格地形数组', () => {
  const Simulation = require('../src/engine/Simulation');
  const sim = new Simulation();
  const state = sim.getState();
  assert.equal(state.terrain.terrainType, undefined);
  assert.ok(state.terrain.cols > 0 && state.terrain.rows > 0);
});
