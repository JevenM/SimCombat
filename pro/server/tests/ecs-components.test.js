const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const World = require('../src/engine/ecs/World');

test('ECS：Transform / Health 访问器与原有字段读写双向同步', () => {
  const sim = new Simulation();
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1200, y: 2300, heading: 45 });

  assert.equal(entity.x, 1200);
  assert.equal(entity.y, 2300);
  assert.deepEqual(sim.world.getComponent('Transform', entity.id), {
    x: 1200, y: 2300, z: entity.z, heading: 45, vx: 0, vy: 0
  });
  assert.equal(sim.world.getComponent('Health', entity.id).hp, entity.hp);
  assert.equal(sim.world.getComponent('Health', entity.id).maxHp, entity.maxHp);

  // 通过实体写 -> 组件更新
  entity.x = 2500;
  entity.heading = 90;
  assert.equal(sim.world.getComponent('Transform', entity.id).x, 2500);
  assert.equal(sim.world.getComponent('Transform', entity.id).heading, 90);

  // 通过组件写 -> 实体读取同步
  sim.world.getComponent('Health', entity.id).hp = 33;
  assert.equal(entity.hp, 33);
});

test('ECS：序列化、对象展开与 getState 保持原有字段行为', () => {
  const sim = new Simulation();
  const entity = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  entity.hp = 12.4;

  const plain = JSON.parse(JSON.stringify(entity));
  assert.equal(plain.x, 1000);
  assert.equal(plain.y, 1000);
  assert.equal(plain.hp, 12.4);
  assert.ok(Object.keys(entity).includes('x'));
  assert.ok(Object.keys(entity).includes('hp'));

  const spread = { ...entity };
  assert.equal(spread.x, 1000);
  assert.equal(spread.maxHp, entity.maxHp);

  const serialized = sim.serializeEntity(entity);
  assert.equal(serialized.x, 1000);
  assert.equal(serialized.hp, 12);

  const state = sim.getState();
  assert.equal(state.entities[0].x, 1000);
  assert.equal(state.entities[0].hp, 12);
});

test('ECS：移除实体与清空场景时同步清理组件存储', () => {
  const sim = new Simulation();
  const a = sim.createEntity({ side: 'red', equipmentType: 'tank', x: 1000, y: 1000 });
  const b = sim.createEntity({ side: 'blue', equipmentType: 'apc', x: 2000, y: 2000 });
  assert.equal(sim.world.query('Transform').size, 2);

  sim.removeEntity(a.id);
  assert.equal(sim.world.getComponent('Transform', a.id), null);
  assert.equal(sim.world.getComponent('Health', a.id), null);
  assert.equal(sim.world.query('Transform').size, 1);
  assert.ok(sim.world.getComponent('Transform', b.id));

  sim.loadScenario({ name: 'empty', entities: [] });
  assert.equal(sim.world.query('Transform').size, 0);
  assert.equal(sim.world.query('Health').size, 0);
  assert.equal(sim.world.entities.size, 0);
});

test('ECS：World 组件字段定义覆盖位置与生命属性', () => {
  assert.deepEqual(World.COMPONENT_FIELDS.Transform, ['x', 'y', 'z', 'heading', 'vx', 'vy']);
  assert.deepEqual(World.COMPONENT_FIELDS.Health, ['hp', 'maxHp']);
});
