const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');

test('战斗事件多次广播保持同一 id', () => {
  const sim = new Simulation();
  sim.blackboard.combatEvents.push({ type: 'hit', damage: 10 });

  const first = sim.getState().combatEvents[0];
  const second = sim.getState().combatEvents[0];

  assert.ok(first.id);
  assert.equal(first.id, second.id);
});

test('战斗事件序号递增', () => {
  const sim = new Simulation();
  sim.blackboard.combatEvents.push({ type: 'hit' });
  const id1 = sim.getState().combatEvents[0].id;

  sim.blackboard.combatEvents = [];
  sim.blackboard.combatEvents.push({ type: 'miss' });
  const id2 = sim.getState().combatEvents[0].id;

  assert.ok(id2 > id1);
});
