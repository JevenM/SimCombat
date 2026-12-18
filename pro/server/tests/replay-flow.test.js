const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');

test('原位重置保留实体数量与位置', () => {
  const sim = new Simulation();
  sim.loadScenario({
    name: '测试想定',
    entities: [
      { id: 'r1', side: 'red', equipmentType: 'tank', x: 1200, y: 2300, aiType: 'combat' }
    ]
  });

  sim.resetCurrentScenario();

  assert.equal(sim.entities.length, 1);
  assert.equal(sim.entities[0].x, 1200);
  assert.equal(sim.entities[0].y, 2300);
  assert.equal(sim.time, 0);
  assert.equal(sim.stepCount, 0);
});
