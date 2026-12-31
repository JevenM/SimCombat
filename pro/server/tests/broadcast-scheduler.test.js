const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const StateBroadcaster = require('../src/engine/StateBroadcaster');
const BroadcastScheduler = require('../src/engine/BroadcastScheduler');

function makeEnv(options = {}) {
  const sim = new Simulation({ tickRate: 500 });
  const messages = [];
  const fakeWS = { OPEN: 1 };
  const client = { readyState: 1, send: (raw) => messages.push(JSON.parse(raw)) };
  const broadcaster = new StateBroadcaster(new Set([client]), sim, fakeWS, sim.phaseState);
  const clock = { t: 10000 };
  const schedulerOptions = { now: () => clock.t };
  if (options.flushOnEvents !== undefined) schedulerOptions.flushOnEvents = options.flushOnEvents;
  if ('intervalMs' in options) schedulerOptions.intervalMs = options.intervalMs;
  const scheduler = new BroadcastScheduler(broadcaster, schedulerOptions);
  return { sim, broadcaster, scheduler, messages, clock };
}

function makeTick(sim, events = [], extra = {}) {
  sim.time += 1;
  sim.stepCount += 1;
  sim.blackboard.combatEvents = events.map(e => ({ ...e }));
  return { ...sim.getState(), ...extra };
}

test('广播调度：未配置降频时每个 tick 都发送', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 0 });
  clock.t = 10000;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  clock.t = 10300;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  assert.deepEqual(messages.map(m => m.type), ['state', 'stateDelta']);
  assert.deepEqual(messages.map(m => m.seq), [1, 2]);
});

test('广播调度：间隔内无事件 tick 被合并，仅发送最新状态', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 1000 });
  clock.t = 10000;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  clock.t = 10300;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), false);
  clock.t = 10600;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), false);
  assert.equal(messages.length, 1);

  clock.t = 11050;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  assert.equal(messages.length, 2);
  const last = messages[1];
  assert.equal(last.type, 'stateDelta');
  assert.equal(last.stepCount, 4);
  assert.equal(last.seq, 2);
  assert.equal(last.baseSeq, 1);
});

test('广播调度：含战斗事件的 tick 默认立即发送，不等待间隔', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 1000 });
  clock.t = 10000;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  clock.t = 10300;
  assert.equal(scheduler.onTick(makeTick(sim, [{ type: 'hit', attacker: 'a', target: 'b' }], { isRunning: true })), true);
  assert.equal(messages.length, 2);
  const last = messages[1];
  assert.equal(last.type, 'stateDelta');
  assert.equal(last.combatEvents.length, 1);
  assert.ok(last.combatEvents[0].id);
  assert.equal(last.stepCount, 2);
});

test('广播调度：关闭事件立即发送时，跨 tick 事件累积并去重下发', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 1000, flushOnEvents: false });
  clock.t = 10000;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  const firstState = messages[0].state;

  clock.t = 10300;
  assert.equal(scheduler.onTick(makeTick(sim, [{ type: 'hit', attacker: 'a', target: 'b' }], { isRunning: true })), false);
  clock.t = 10600;
  assert.equal(scheduler.onTick(makeTick(sim, [{ type: 'hit', attacker: 'c', target: 'd' }], { isRunning: true })), false);
  assert.equal(messages.length, 1);

  clock.t = 11000;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  const delta = messages[1];
  assert.equal(delta.combatEvents.length, 2);
  assert.notEqual(delta.combatEvents[0].id, delta.combatEvents[1].id);
  assert.ok(delta.combatEvents[0].id > 0);
  assert.equal(firstState.combatEvents.length, 0);
  assert.equal(delta.stepCount, 4);

  // 发送后队列清空，后续空 tick 不会重复携带旧事件
  clock.t = 11200;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), false);
  clock.t = 12100;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  assert.equal(messages[messages.length - 1].combatEvents.length, 0);
});

test('广播调度：flushNow 立即发送并携带待发事件，随后重置间隔', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 1000, flushOnEvents: false });
  clock.t = 10000;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  clock.t = 10300;
  scheduler.onTick(makeTick(sim, [{ type: 'hit', step: 2 }], { isRunning: true }));
  assert.equal(messages.length, 1);

  clock.t = 10600;
  scheduler.onTick(makeTick(sim, [{ type: 'hit', step: 3 }], { isRunning: true }));
  assert.equal(messages.length, 1);

  clock.t = 10700;
  assert.equal(scheduler.flushNow(), true);
  assert.equal(messages.length, 2);
  const flushed = messages[1];
  assert.equal(flushed.type, 'stateDelta');
  assert.equal(flushed.combatEvents.length, 2);

  clock.t = 11100;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), false);
  clock.t = 11750;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  assert.equal(messages.length, 3);
});

test('广播调度：推演结束帧与空战对决不受间隔限制', () => {
  const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: 5000 });
  clock.t = 10000;
  scheduler.onTick(makeTick(sim, [], { isRunning: true }));
  clock.t = 10200;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: false })), true);
  assert.equal(messages.length, 2);
  assert.equal(messages[1].isRunning, false);

  sim.duelMode = true;
  clock.t = 10300;
  assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
  assert.equal(messages.length, 3);
  sim.duelMode = false;
});

test('广播调度：首帧必然发送且默认从环境变量读取间隔', () => {
  const prev = process.env.SIM_BROADCAST_INTERVAL_MS;
  process.env.SIM_BROADCAST_INTERVAL_MS = '1500';
  try {
    const { sim, scheduler, messages, clock } = makeEnv({ intervalMs: undefined });
    assert.equal(scheduler.intervalMs, 1500);
    clock.t = 10000;
    assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), true);
    clock.t = 10500;
    assert.equal(scheduler.onTick(makeTick(sim, [], { isRunning: true })), false);
    assert.equal(messages.length, 1);
  } finally {
    if (prev === undefined) delete process.env.SIM_BROADCAST_INTERVAL_MS;
    else process.env.SIM_BROADCAST_INTERVAL_MS = prev;
  }
});
