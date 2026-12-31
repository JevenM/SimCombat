const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const FlightModel = require('../src/engine/systems/FlightModel');
const MissileSystem = require('../src/engine/systems/MissileSystem');
const AirCombatAI = require('../src/engine/ai/AirCombatAI');
const SmartTacticalAI = require('../src/engine/ai/SmartTacticalAI');
const { BFMTrainer } = require('../src/ai/BFMTrainer');
const {
  BehaviorTree,
  MoveTo,
  CheckHealth,
  AttackTarget,
  NodeStatus
} = require('../src/engine/ai/BehaviorTree');

function withRandom(value, fn) {
  const orig = Math.random;
  Math.random = () => value;
  try {
    return fn();
  } finally {
    Math.random = orig;
  }
}

const approx = (a, b, eps = 1e-6) => Math.abs(a - b) <= eps;

test('FlightModel：World 挂接实体与纯对象飞行一步结果一致', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const attached = sim.createEntity({ side: 'red', equipmentType: 'fighter', x: 3000, y: 5000, z: 5000, heading: 90 });
  const plain = { ...attached, id: 'plain-fighter' };

  const worldFlight = new FlightModel(sim.terrain, sim.world);
  const plainFlight = new FlightModel(sim.terrain);
  const cmd = { desiredHeading: 120, desiredAltitude: 5200, throttle: 0.8 };

  worldFlight.initEntity(attached);
  plainFlight.initEntity(plain);
  worldFlight.update(attached, cmd, 0.1);
  plainFlight.update(plain, cmd, 0.1);

  assert.ok(approx(attached.x, plain.x));
  assert.ok(approx(attached.y, plain.y));
  assert.ok(approx(attached.z, plain.z));
  assert.ok(approx(attached.heading, plain.heading));
  assert.ok(approx(attached.vx, plain.vx));
  assert.ok(approx(attached.vy, plain.vy));

  const tf = sim.world.getComponent('Transform', attached.id);
  assert.equal(tf.x, attached.x);
  assert.equal(tf.heading, attached.heading);
  assert.equal(tf.vx, attached.vx);
});

test('MissileSystem：导弹坐标为快照拷贝，命中伤害写入目标 Health 组件', () => {
  const sim = new Simulation();
  const shooter = sim.createEntity({ side: 'red', equipmentType: 'fighter', x: 3000, y: 5000, z: 5000, heading: 0 });
  const target = sim.createEntity({ side: 'blue', equipmentType: 'fighter_light', x: 3500, y: 5000, z: 5000, heading: 180 });
  shooter.missileCount = 2;

  const ms = new MissileSystem(sim.terrain, 1, sim.world);
  const missile = ms.launch(shooter, target);
  assert.ok(missile);
  assert.equal(missile.x, 3000);
  assert.equal(missile.y, 5000);

  // 载机移动后导弹初始坐标不应变化（快照拷贝而非引用组件）
  shooter.x = 4200;
  assert.equal(missile.x, 3000);
  assert.equal(sim.world.getTransform(missile), missile);

  missile.damage = 10;
  const before = target.hp;
  const result = withRandom(0, () => ms.resolveDetonation(missile, target));
  assert.equal(result.outcome, 'hit');
  assert.ok(target.hp < before);
  assert.equal(sim.world.getComponent('Health', target.id).hp, target.hp);
  assert.equal(target.hp, before - 7.5);

  // 纯对象目标回退路径
  const plainMs = new MissileSystem(sim.terrain);
  const plainTarget = { id: 'plain-t', hp: 100, status: 'idle', x: 0, y: 0 };
  const plainHit = withRandom(0, () => plainMs.resolveDetonation(missile, plainTarget));
  assert.equal(plainHit.outcome, 'hit');
  assert.ok(plainTarget.hp < 100);
});

test('AirCombatAI：computeSituation 与 pickMostDangerous 读取组件结果一致', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const red = sim.createEntity({ side: 'red', equipmentType: 'fighter', x: 4000, y: 5000, z: 5000, heading: 0 });
  const blue = sim.createEntity({ side: 'blue', equipmentType: 'fighter', x: 4800, y: 5200, z: 5400, heading: 180 });
  red.speedMs = 300;
  blue.speedMs = 280;
  const plainRed = { ...red, id: 'plain-red' };
  const plainBlue = { ...blue, id: 'plain-blue' };

  const worldAI = new AirCombatAI(sim.terrain, sim.world);
  const plainAI = new AirCombatAI(sim.terrain);
  const a = worldAI.computeSituation(red, blue);
  const b = plainAI.computeSituation(plainRed, plainBlue);
  for (const key of ['dist', 'bearing', 'closing', 'altDiff', 'myATA', 'AA', 'enemyATA']) {
    assert.ok(approx(a[key], b[key], 1e-6), `${key}: ${a[key]} vs ${b[key]}`);
  }

  const threat = worldAI.pickMostDangerous(red, [{ x: 4100, y: 5000, speed: 100 }]);
  assert.ok(threat && approx(threat.dist, 100));
  assert.equal(threat.missile.x, 4100);
});

test('AirCombatSystem：startDuel 后航迹/快照读取组件且一步推进无 NaN', () => {
  const sim = new Simulation();
  sim.startDuel({
    quiet: true,
    red: { type: 'fighter', x: 4000, y: 5000, z: 5000 },
    blue: { type: 'fighter_light', x: 6000, y: 5000, z: 5000 },
    style: 'balanced',
    policy: 'rule'
  });
  sim.airCombat.subSteps = 1;
  const red = sim.entities.find(e => e.side === 'red');
  const blue = sim.entities.find(e => e.side === 'blue');
  assert.ok(red && blue);
  const trail = sim.airCombat.trails.get(red.id);
  assert.ok(Array.isArray(trail) && trail.length === 1);
  assert.deepEqual(trail[0], [Math.round(red.x), Math.round(red.y), Math.round(red.z)]);

  const before = sim.getState();
  assert.equal(before.duel.parties.red.hp, Math.round(red.hp));
  assert.equal(before.duel.parties.red.altitude, Math.round(red.z));

  withRandom(0.5, () => sim.stepAirDuel());
  const after = sim.getState();
  const partyRed = after.duel.parties.red;
  assert.ok(partyRed && Number.isFinite(partyRed.hp));
  assert.ok(Number.isFinite(partyRed.altitude));
  assert.ok(Number.isFinite(partyRed.heading));
  assert.ok(Number.isFinite(partyRed.speedKmh));
  assert.equal(partyRed.hp, Math.round(red.hp));
  assert.equal(partyRed.altitude, Math.round(red.z));
  assert.equal(partyRed.alive, sim.world.getComponent('Health', red.id).hp > 0);
  assert.ok(Number.isFinite(after.duel.distance));
});

test('SmartTacticalAI：moveToPosition 与 executeAttack 直接写入组件', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const red = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const blue = sim.createEntity({ side: 'blue', equipmentType: 'tank', x: 1100, y: 1000 });
  const plainRed = { ...red, id: 'plain-red' };
  const worldAI = new SmartTacticalAI(sim.terrain, sim.movement, sim.world);
  const plainAI = new SmartTacticalAI(sim.terrain, null);

  const worldMove = worldAI.moveToPosition(red, 2000, 1000, 10, 1);
  const plainMove = plainAI.moveToPosition(plainRed, 2000, 1000, 10, 1);
  assert.equal(worldMove.action, 'moving');
  assert.equal(plainMove.action, 'moving');
  assert.ok(approx(red.vx, plainRed.vx));
  assert.ok(approx(red.vy, plainRed.vy));
  assert.ok(approx(red.heading, plainRed.heading));
  const tf = sim.world.getComponent('Transform', red.id);
  assert.equal(tf.vx, red.vx);
  assert.equal(tf.heading, red.heading);

  red.accuracy = 1;
  red.damage = 50;
  red.range = 2500;
  red.fireCooldown = 0;
  blue.evasion = 0;
  blue.armor = 0;
  const before = blue.hp;
  const result = withRandom(0.01, () => worldAI.executeAttack(red, blue, worldAI.getMemory(red.id), 1));
  assert.ok(result && result.action === 'fire' && result.hit);
  assert.ok(blue.hp < before);
  assert.equal(sim.world.getComponent('Health', blue.id).hp, blue.hp);
});

test('BehaviorTree：MoveTo / CheckHealth / AttackTarget 支持传入 World 并兼容纯对象', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const target = sim.createEntity({ side: 'blue', equipmentType: 'tank', x: 1100, y: 1000 });
  const blackboard = { terrain: sim.terrain, entities: sim.entities };

  const moveTree = new BehaviorTree(blackboard).setRoot(new MoveTo(() => ({ x: 1500, y: 1000 }), 10));
  moveTree.tick(entity, 1, sim.world);
  assert.ok(entity.x > 1000);
  assert.equal(sim.world.getComponent('Transform', entity.id).x, entity.x);

  const plainEntity = { ...entity, id: 'plain-bt', x: 1000, y: 1000 };
  moveTree.tick(plainEntity, 1);
  assert.ok(plainEntity.x > 1000);

  const healthTree = new BehaviorTree(blackboard).setRoot(new CheckHealth(0.3));
  entity.hp = entity.maxHp * 0.2;
  assert.equal(healthTree.tick(entity, 1, sim.world), NodeStatus.SUCCESS);
  assert.equal(healthTree.tick({ id: 'p', hp: 20, maxHp: 100 }, 1), NodeStatus.SUCCESS);
  assert.equal(healthTree.tick({ id: 'p', hp: 80, maxHp: 100 }, 1), NodeStatus.FAILURE);

  const attackTree = new BehaviorTree(blackboard).setRoot(new AttackTarget(() => target));
  entity.accuracy = 1;
  entity.damage = 30;
  entity.range = 2500;
  target.evasion = 0;
  target.armor = 0;
  entity.fireCooldown = 0;
  const before = target.hp;
  withRandom(0.01, () => attackTree.tick(entity, 1, sim.world));
  assert.ok(target.hp < before);
  assert.equal(sim.world.getComponent('Health', target.id).hp, target.hp);
});

test('BFMTrainer：sample/outOfBounds/hasIncoming 通过 World 读取实体', () => {
  const sim = new Simulation();
  sim.startDuel({
    quiet: true,
    red: { type: 'fighter', x: 4000, y: 5000, z: 5000 },
    blue: { type: 'fighter_light', x: 6000, y: 5000, z: 5000 },
    style: 'balanced',
    policy: 'rule'
  });
  const trainer = new BFMTrainer();
  const red = sim.entities.find(e => e.id === 'red_air') || sim.entities.find(e => e.side === 'red');
  const blue = sim.entities.find(e => e.id === 'blue_air') || sim.entities.find(e => e.side === 'blue');
  assert.ok(red && blue);
  assert.equal(trainer.outOfBounds(sim, red), false);
  assert.equal(trainer.outOfBounds(sim, { id: 'oob', x: -500, y: 500 }), true);
  assert.equal(trainer.hasIncoming(sim, red), false);

  const policyStub = { encode: () => 'test-key' };
  const sampled = trainer.sample(sim, policyStub);
  assert.ok(sampled.red && sampled.blue);
  assert.equal(sampled.red.hp, red.hp);
  assert.equal(sampled.red.foeHp, blue.hp);
  assert.ok(Number.isFinite(sampled.red.sit.dist));
  assert.equal(sampled.red.outOfBounds, false);
});

test('Simulation 集成：SmartAI 场景推进与空战对决状态序列化保持一致', () => {
  const sim = new Simulation({ dt: 1, tickRate: 1000 });
  sim.loadScenario(sim.sampleScenario());
  const beforeReplay = sim.replay.length;
  withRandom(0.3, () => {
    for (let i = 0; i < 3; i++) {
      const state = sim.step();
      assert.ok(state && Array.isArray(state.entities));
      for (const e of state.entities) {
        assert.ok(Number.isFinite(e.x) && Number.isFinite(e.y) && Number.isFinite(e.hp));
        assert.ok(e.hp >= 0);
      }
    }
  });
  assert.ok(sim.replay.length >= beforeReplay + 3);
  const first = sim.getState().entities[0];
  const raw = sim.entities.find(e => e.id === first.id);
  assert.equal(first.x, Math.round(raw.x));
  assert.equal(first.hp, Math.round(raw.hp));
  assert.equal(first.x, Math.round(sim.world.getComponent('Transform', raw.id).x));
});
