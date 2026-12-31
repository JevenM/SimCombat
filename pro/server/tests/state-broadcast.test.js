const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const StateBroadcaster = require('../src/engine/StateBroadcaster');

function makeEnv(options) {
  const sim = new Simulation();
  const messages = [];
  const fakeWS = { OPEN: 1 };
  const client = {
    readyState: 1,
    send: (raw) => messages.push(JSON.parse(raw))
  };
  const broadcaster = new StateBroadcaster(new Set([client]), sim, fakeWS, sim.phaseState, options);
  return { sim, broadcaster, messages };
}

test('状态广播：首次全量，之后无变化时走差分', () => {
  const { sim, broadcaster, messages } = makeEnv();
  sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });

  broadcaster.broadcastState();
  broadcaster.broadcastState();

  assert.equal(messages[0].type, 'state');
  assert.equal(messages[0].state.entities.length, 1);
  assert.equal(messages[1].type, 'stateDelta');
  assert.deepEqual(messages[1].added, []);
  assert.deepEqual(messages[1].updated, []);
  assert.deepEqual(messages[1].removed, []);
  assert.equal(messages[1].baseSeq, messages[0].seq);
});

test('状态广播：实体变化进入 updated、移除进入 removed', () => {
  const { sim, broadcaster, messages } = makeEnv();
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  broadcaster.broadcastState();

  entity.x = 2000;
  broadcaster.broadcastState();
  const moved = messages[messages.length - 1];
  assert.equal(moved.type, 'stateDelta');
  assert.equal(moved.updated.length, 1);
  assert.equal(moved.updated[0].id, entity.id);
  assert.equal(moved.updated[0].x, 2000);

  sim.removeEntity(entity.id);
  broadcaster.broadcastState();
  const removedMsg = messages[messages.length - 1];
  assert.equal(removedMsg.type, 'stateDelta');
  assert.deepEqual(removedMsg.removed, [entity.id]);
  assert.equal(removedMsg.updated.length, 0);
});

test('状态广播：按周期回退全量快照', () => {
  const { sim, broadcaster, messages } = makeEnv({ fullSnapshotInterval: 2 });
  sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });

  for (let i = 0; i < 5; i++) broadcaster.broadcastState();
  const types = messages.map(m => m.type);
  assert.deepEqual(types, ['state', 'stateDelta', 'stateDelta', 'state', 'stateDelta']);
});

test('状态广播：地形变更后下一次状态强制全量', () => {
  const { sim, broadcaster, messages } = makeEnv({ fullSnapshotInterval: 50 });
  sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  broadcaster.broadcastState();
  broadcaster.broadcastState();
  assert.equal(messages[messages.length - 1].type, 'stateDelta');

  broadcaster.broadcastTerrain(true);
  broadcaster.broadcastState();
  const last = messages[messages.length - 1];
  assert.equal(last.type, 'state');
  assert.equal(last.terrainVersion, 1);
});

test('状态广播：小场景大范围变化按实际负载字节选择更小结果', () => {
  const { sim, broadcaster, messages } = makeEnv();
  const entities = [];
  for (let i = 0; i < 6; i++) {
    entities.push(sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000 + i * 100, y: 1000 }));
  }
  broadcaster.broadcastState();

  for (const entity of entities) entity.x += 500;
  broadcaster.broadcastState();
  const last = messages[messages.length - 1];
  // 6 个实体同步变化时差分负载仍小于全量，不应再按 70% 比例启发式强制全量
  assert.equal(last.type, 'stateDelta');
  assert.equal(last.updated.length, 6);
  assert.equal(last.baseSeq, messages[0].seq);
  assert.equal(last.seq, messages[0].seq + 1);
});

test('状态广播：差分省略未变化的 trails/missiles，变化时才携带', () => {
  const { sim, broadcaster, messages } = makeEnv();
  sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  broadcaster.broadcastState();

  broadcaster.broadcastState();
  const unchanged = messages[messages.length - 1];
  assert.equal(unchanged.type, 'stateDelta');
  assert.equal('trails' in unchanged, false);
  assert.equal('missiles' in unchanged, false);

  // 模拟空战推演产生航迹
  const origGetState = sim.getState.bind(sim);
  sim.getState = () => ({
    ...origGetState(),
    trails: [{ entityId: 'r1', points: [{ x: 1, y: 2, z: 3 }] }]
  });
  broadcaster.broadcastState();
  const withTrails = messages[messages.length - 1];
  assert.equal(withTrails.type, 'stateDelta');
  assert.equal(withTrails.trails.length, 1);

  broadcaster.broadcastState();
  const repeated = messages[messages.length - 1];
  assert.equal(repeated.type, 'stateDelta');
  assert.equal('trails' in repeated, false);
});

test('状态广播：sendFullState 不递增序号、不污染其他连接的差分基线', () => {
  const { sim, broadcaster, messages } = makeEnv();
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  broadcaster.broadcastState();
  const baseSeq = broadcaster.sequence;

  const lateMessages = [];
  const lateClient = { readyState: 1, send: (raw) => lateMessages.push(JSON.parse(raw)) };
  broadcaster.sendFullState(lateClient);
  assert.equal(lateMessages.length, 1);
  assert.equal(lateMessages[0].type, 'state');
  assert.equal(lateMessages[0].seq, baseSeq);
  assert.equal(broadcaster.sequence, baseSeq);

  entity.x = 1500;
  broadcaster.broadcastState();
  const next = messages[messages.length - 1];
  assert.equal(next.type, 'stateDelta');
  assert.equal(next.seq, baseSeq + 1);
  assert.equal(next.baseSeq, baseSeq);
  assert.equal(next.updated.length, 1);
});

test('状态广播：复用 step 预计算状态时不再调用 sim.getState', () => {
  const { sim, broadcaster, messages } = makeEnv();
  sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const state = sim.step();
  let calls = 0;
  sim.getState = () => { calls += 1; return state; };

  broadcaster.broadcastState(state);
  broadcaster.broadcastState(state);
  assert.equal(calls, 0);
  assert.equal(messages[0].type, 'state');
  assert.equal(messages[1].type, 'stateDelta');
  assert.equal(messages[1].stepCount, state.stepCount);
});

test('getState 命令进入白名单', () => {
  const { validateCommand } = require('../src/commands/CommandRouter');
  const result = validateCommand({ cmd: 'getState' }, { isRunning: false });
  assert.equal(result.ok, true);
});
