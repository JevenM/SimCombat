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
