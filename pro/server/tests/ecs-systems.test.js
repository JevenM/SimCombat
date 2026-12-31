const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const MovementSystem = require('../src/engine/systems/MovementSystem');
const PerceptionSystem = require('../src/engine/systems/PerceptionSystem');
const CombatSystem = require('../src/engine/systems/CombatSystem');

function withRandom(value, fn) {
  const orig = Math.random;
  Math.random = () => value;
  try {
    return fn();
  } finally {
    Math.random = orig;
  }
}

test('World：getTransform/getHealth 对已挂接实体返回组件，普通对象回退自身', () => {
  const sim = new Simulation();
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });

  assert.equal(sim.world.getTransform(entity), sim.world.getComponent('Transform', entity.id));
  assert.equal(sim.world.getHealth(entity), sim.world.getComponent('Health', entity.id));

  const plain = { id: 'missile-1', x: 10, y: 20, hp: 1 };
  assert.equal(sim.world.getTransform(plain), plain);
  assert.equal(sim.world.getHealth(plain), plain);
});

test('MovementSystem：World 挂接实体与普通对象移动结果一致，且写入组件', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const attached = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  attached.moveTarget = { x: 1800, y: 1000 };

  const plain = { ...attached, id: 'plain-1' };
  const plainSystem = new MovementSystem(sim.terrain);
  const worldSystem = sim.movement;
  worldSystem.airDrivenExternally = false;

  worldSystem.moveEntity(attached, 1);
  plainSystem.moveEntity(plain, 1);

  assert.ok(attached.x > 1000);
  assert.ok(Math.abs(attached.x - plain.x) < 1e-9);
  assert.ok(Math.abs(attached.y - plain.y) < 1e-9);
  assert.ok(Math.abs(attached.vx - plain.vx) < 1e-9);
  assert.ok(Math.abs(attached.heading - plain.heading) < 1e-9);

  const transform = sim.world.getComponent('Transform', attached.id);
  assert.equal(transform.x, attached.x);
  assert.equal(transform.y, attached.y);
  assert.equal(transform.vx, attached.vx);
});

test('PerceptionSystem：探测读取 Transform/Health 组件，结果与普通对象一致', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const red = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const blue = sim.createEntity({ side: 'blue', equipmentType: 'tank', x: 1300, y: 1000 });
  red.vision = 3000;
  blue.vision = 3000;

  const plainRed = { ...red, id: 'plain-red' };
  const plainBlue = { ...blue, id: 'plain-blue' };
  const worldPerception = new PerceptionSystem(sim.terrain, sim.world);
  const plainPerception = new PerceptionSystem(sim.terrain);

  withRandom(0.01, () => {
    const worldDetected = worldPerception.detectEntities(red, [red, blue]);
    const plainDetected = plainPerception.detectEntities(plainRed, [plainRed, plainBlue]);
    assert.equal(worldDetected.length, 1);
    assert.equal(plainDetected.length, 1);
    assert.equal(worldDetected[0].id, blue.id);
    assert.ok(Math.abs(worldDetected[0].x - plainDetected[0].x) < 1e-9);
    assert.ok(Math.abs(worldDetected[0].confidence - plainDetected[0].confidence) < 1e-9);
  });

  // 生命组件归零后不再被探测到
  blue.hp = 0;
  assert.equal(sim.world.getComponent('Health', blue.id).hp, 0);
  withRandom(0.01, () => {
    assert.equal(worldPerception.detectEntities(red, [red, blue]).length, 0);
  });
});

test('CombatSystem：直射与导弹伤害写入 Health 组件并同步序列化', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const attacker = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const target = sim.createEntity({ side: 'blue', equipmentType: 'tank', x: 1200, y: 1000 });
  attacker.accuracy = 1;
  attacker.damage = 50;
  attacker.range = 2500;
  attacker.fireCooldown = 0;
  target.evasion = 0;
  target.armor = 0;

  const before = target.hp;
  const result = withRandom(0.05, () => sim.combat.resolveDirectFire(attacker, target, 1));
  assert.ok(result && result.hit);
  assert.ok(result.damage > 0);
  assert.ok(target.hp < before);
  assert.equal(sim.world.getComponent('Health', target.id).hp, target.hp);
  const serialized = sim.serializeEntity(target);
  assert.equal(serialized.hp, Math.round(target.hp));

  // 导弹是未挂接的普通对象，走回退路径；目标仍通过组件扣血
  const hpAfterFire = target.hp;
  const missile = { isMissile: true, x: 1195, y: 1000, damage: 15, speed: 100, hp: 1 };
  const missileResult = withRandom(0.1, () => sim.combat.resolveMissileAttack(missile, target, 1));
  assert.equal(missileResult.hit, true);
  assert.equal(target.hp, hpAfterFire - 15);
  assert.equal(sim.world.getComponent('Health', target.id).hp, hpAfterFire - 15);
  assert.equal(missile.hp, 0);
});

test('CombatSystem：间接火力与 ECM 读取 World 实体组件', () => {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  const attacker = sim.createEntity({ side: 'red', equipmentType: 'artillery', x: 1000, y: 1000 });
  const target = sim.createEntity({ side: 'blue', equipmentType: 'tank', x: 1200, y: 1000 });
  attacker.indirect = true;
  attacker.range = 2500;
  attacker.fireCooldown = 0;

  const indirect = withRandom(0.5, () => sim.combat.resolveIndirectFire(attacker, { x: 1300, y: 1000 }, 1));
  assert.ok(indirect && indirect.type === 'indirect');

  attacker.ecm = true;
  attacker.ecmRange = 1000;
  attacker.ecmPower = 0.5;
  const ecm = withRandom(0.5, () => sim.combat.resolveECM(attacker, target, 1));
  assert.equal(ecm.jammed, true);
  assert.equal(target.jammed, true);

  // 未挂接的 World 与普通对象仍可运行（回退路径）
  const plainCombat = new CombatSystem(sim.terrain);
  const plainAttacker = { ...attacker, id: 'p-a', ecm: false, indirect: true, range: 2500, fireCooldown: 0, x: 1000, y: 1000, hp: 100 };
  const plain = withRandom(0.5, () => plainCombat.resolveIndirectFire(plainAttacker, { x: 1300, y: 1000 }, 1));
  assert.ok(plain && plain.type === 'indirect');
});
