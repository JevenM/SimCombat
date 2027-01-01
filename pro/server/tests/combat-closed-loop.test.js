const test = require('node:test');
const assert = require('node:assert');
const Simulation = require('../src/engine/Simulation');
const Prng = require('../src/engine/Prng');
const ScenarioSchema = require('../src/engine/ScenarioSchema');
const OperationalAssessment = require('../src/engine/analysis/OperationalAssessment');
const StrikePlanner = require('../src/engine/analysis/StrikePlanner');
const { validateCommand } = require('../src/commands/CommandRouter');

function makeSim(entities, extra = {}) {
  const sim = new Simulation();
  sim.terrain.generatePreset('plain');
  sim.loadScenario({
    version: 2,
    name: '闭环测试',
    seed: extra.seed ?? 12345,
    environment: extra.environment || { weather: 'clear', timeOfDay: 'day' },
    victory: extra.victory || { mode: 'annihilation' },
    roe: extra.roe || { red: 'free', blue: 'free' },
    entities
  });
  return sim;
}

test('Prng：固定种子可复现且无种子回退 Math.random', () => {
  const a = new Prng(42);
  const b = new Prng(42);
  const seqA = [a.next(), a.next(), a.next()];
  const seqB = [b.next(), b.next(), b.next()];
  assert.deepEqual(seqA, seqB);
  assert.ok(seqA.every(v => v >= 0 && v < 1));
  const loose = new Prng(null);
  assert.equal(typeof loose.next(), 'number');
});

test('CombatResolver：固定种子推演结果一致、弹药消耗且无弹不能射击', () => {
  const make = () => makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000, ammo: 2 },
    { id: 'b1', side: 'blue', equipmentType: 'tank', x: 4600, y: 5000 }
  ], { seed: 2027 });
  const s1 = make();
  const s2 = make();
  const run = (sim) => {
    const events = [];
    for (let i = 0; i < 8; i++) {
      sim.resolver.time = sim.time;
      sim.step();
      for (const e of sim.blackboard.combatEvents) {
        if (e.type === 'direct_fire' && e.attacker === 'r1') events.push(`${e.hit ? 1 : 0}:${Math.round(e.damage)}:${e.ammoAfter}:${e.targetStateAfter}`);
      }
    }
    const r1 = sim.entities.find(e => e.id === 'r1');
    return { events, hp: sim.entities.find(e => e.id === 'b1').hp, ammo: r1.ammo, shots: sim.stats.redShots, hits: sim.stats.redHits };
  };
  const out1 = run(s1);
  const out2 = run(s2);
  assert.deepEqual(out1.events, out2.events);
  assert.equal(out1.hp, out2.hp);
  assert.ok(out1.ammo <= 0, '两发弹药应被消耗完');
  assert.equal(out1.shots, 2);
  // 弹药耗尽后不再产生攻击事件/继续扣血
  const hpBefore = s1.entities.find(e => e.id === 'b1').hp;
  const tank = s1.entities.find(e => e.id === 'r1');
  const target = s1.entities.find(e => e.id === 'b1');
  tank.fireCooldown = 0;
  assert.equal(s1.resolver.resolveDirectFire(tank, target, 1), null);
  assert.equal(target.hp, hpBefore);
});

test('CombatResolver：护甲穿透、克制、环境、压制与 ROE 可解释生效', () => {
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'infantry', x: 4300, y: 5000 }
  ]);
  sim.perception.updatePerception(sim.entities);
  const tank = sim.entities.find(e => e.id === 'r1');
  const inf = sim.entities.find(e => e.id === 'b1');
  tank.fireCooldown = 0;
  const factors = sim.resolver.computeFactors(tank, inf);
  assert.ok(factors.hitProb > 0 && factors.hitProb <= 0.98);
  assert.ok(factors.penetrationProb >= 0.05 && factors.penetrationProb <= 0.95);
  assert.ok(factors.counterMod >= 1, '应应用装备克制系数');
  const preview = sim.resolver.preview(tank, inf, { targetProb: 0.7 });
  assert.ok(preview.shotsToNeutralize >= 1 && Number.isFinite(preview.shotsNeutralize ?? preview.shotsToNeutralize));
  // 压制降低命中率
  tank.suppression = 0.8;
  const suppressed = sim.resolver.computeFactors(tank, inf);
  assert.ok(suppressed.hitProb < factors.hitProb);
  tank.suppression = 0;
  // 雾/夜环境降低命中
  sim.resolver.setEnvironment({ weather: 'fog', timeOfDay: 'night' });
  const badEnv = sim.resolver.computeFactors(tank, inf);
  assert.ok(badEnv.hitProb < factors.hitProb);
  sim.resolver.setEnvironment({ weather: 'clear', timeOfDay: 'day' });
  // ROE hold 禁止自动开火；人工显式攻击目标允许
  tank.roe = 'hold';
  tank.aiOverride = false;
  tank.attackTarget = null;
  tank.fireCooldown = 0;
  assert.equal(sim.resolver.canEngage(tank, inf), false);
  assert.equal(sim.resolver.resolveDirectFire(tank, inf, 1), null);
  assert.equal(sim.resolver.canEngage(tank, inf, { ignoreRoe: true }), true);
  tank.aiOverride = true;
  tank.attackTarget = inf;
  assert.equal(sim.resolver.canEngage(tank, inf), true);
});

test('CombatResolver：间瞄火力 CEP 散布产生真实溅射伤害并耗弹', () => {
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'artillery', x: 3000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'infantry', x: 5000, y: 5000 },
    { id: 'b2', side: 'blue', equipmentType: 'infantry', x: 5040, y: 5010 }
  ], { seed: 7 });
  const arty = sim.entities.find(e => e.id === 'r1');
  const target = sim.entities.find(e => e.id === 'b1');
  const before = sim.entities.map(e => ({ id: e.id, hp: e.hp }));
  const result = sim.resolver.resolveIndirectFire(arty, { x: target.x, y: target.y }, 1, sim.entities);
  assert.ok(result && result.type === 'indirect');
  assert.ok(result.hitPos && Number.isFinite(result.hitPos.x));
  assert.equal(arty.ammo, 35, '间瞄射击应消耗 1 发弹药');
  assert.ok(Array.isArray(result.hits));
  if (result.hits.some(h => h.hit)) {
    const affected = sim.entities.filter(e => before.find(b => b.id === e.id).hp > e.hp);
    assert.ok(affected.length >= 1, '命中应造成至少一个目标真实掉血');
  }
});

test('ScenarioSchema/ObjectiveSystem：v1 兼容、v2 校验与限时/阈值/目标胜负条件', () => {
  const v1 = ScenarioSchema.normalizeScenario({ name: 'old', entities: [{ side: 'red', equipmentType: 'tank', x: 1, y: 2 }] });
  assert.equal(v1.valid, true);
  assert.equal(v1.scenario.version, 2);
  assert.equal(v1.scenario.victory.mode, 'annihilation');
  assert.equal(v1.scenario.environment.weather, 'clear');
  const bad = ScenarioSchema.normalizeScenario({ entities: [{ side: 'green', equipmentType: '' }] });
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.length >= 2);

  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'infantry', x: 4200, y: 5000 }
  ], { victory: { mode: 'timeLimit', timeLimitSec: 5 } });
  sim.stop();
  sim.time = 5;
  sim.stepCount = 5;
  sim.updateStats();
  sim.checkEndConditions();
  assert.ok(['red', 'blue', 'draw'].includes(sim.stats.winner));
  assert.match(sim.stats.endReason, /时限/);

  const sim2 = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'infantry', x: 4200, y: 5000 }
  ], { victory: { mode: 'attritionValue', valueThreshold: 0.9 } });
  sim2.stop();
  sim2.initialForceValues = { red: 300, blue: 10 };
  // 目标存活时不应结束
  sim2.updateStats();
  assert.equal(sim2.stats.winner, undefined);
  // 目标阵亡后蓝方剩余价值低于阈值 -> 红胜
  sim2.entities.find(e => e.id === 'b1').hp = 0;
  sim2.updateStats();
  sim2.checkEndConditions();
  assert.equal(sim2.stats.winner, 'red');
});

test('评估与打击筹划：红方视角不泄露未探测敌情，经济/决胜模式弹药差异并可应用', () => {
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'r2', side: 'red', equipmentType: 'tank', x: 4050, y: 5050 },
    { id: 'b1', side: 'blue', equipmentType: 'tank', x: 5000, y: 5000 },
    { id: 'b2', side: 'blue', equipmentType: 'infantry', x: 5200, y: 5000 }
  ], { seed: 11 });
  // 未进行探测时，本方视角没有敌方接触
  const blind = OperationalAssessment.build(sim, { side: 'red', perspective: 'side' });
  assert.equal(blind.enemy.knownCount, 0);
  const umpire = OperationalAssessment.build(sim, { side: 'red', perspective: 'umpire' });
  assert.equal(umpire.enemy.knownCount, 2);
  const blindPlan = StrikePlanner.plan(sim, { side: 'red', mode: 'economical', perspective: 'side' });
  assert.equal(blindPlan.assignments.length, 0);

  sim.perception.updatePerception(sim.entities);
  sim.updateIntel();
  const seen = OperationalAssessment.build(sim, { side: 'red', perspective: 'side' });
  assert.ok(seen.enemy.knownCount >= 1);
  assert.ok(seen.enemy.threats[0].threatScore >= seen.enemy.threats[1]?.threatScore);
  assert.ok(seen.enemy.threats[0].factors);

  const econ = StrikePlanner.plan(sim, { side: 'red', mode: 'economical', perspective: 'side' });
  const dec = StrikePlanner.plan(sim, { side: 'red', mode: 'decisive', perspective: 'side' });
  assert.ok(econ.assignments.length > 0 && dec.assignments.length > 0);
  assert.ok(['optimal', 'greedy'].includes(econ.solver.status));
  assert.ok(dec.summary.totalShots >= econ.summary.totalShots, `决胜模式耗弹应不少于经济模式 (${dec.summary.totalShots} vs ${econ.summary.totalShots})`);
  assert.ok(dec.summary.averageExpectedNeutralization >= econ.summary.averageExpectedNeutralization);
  // 弹药预算约束
  const budgetPlan = StrikePlanner.plan(sim, { side: 'red', mode: 'decisive', perspective: 'side', ammoBudget: 3 });
  assert.ok(budgetPlan.summary.totalShots <= 3);
  // 应用方案后分配真正写入射手
  const applied = sim.applyStrikePlan(econ);
  assert.ok(applied.applied > 0);
  const assigned = econ.assignments.map(a => sim.entities.find(e => e.id === a.shooterId));
  assert.ok(assigned.some(e => e && e.aiOverride && e.attackTarget && e.assignedTarget));
});

test('BDA：贝叶斯后验、视角不泄露、再打击建议与效率汇总', () => {
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'tank', x: 4400, y: 5000 },
    { id: 'b2', side: 'blue', equipmentType: 'infantry', x: 8000, y: 8000 }
  ], { seed: 99 });
  sim.perception.updatePerception(sim.entities);
  sim.updateIntel();
  // 红方对可见目标 b1 手动开火并击杀，b2 远距离不可见未参与
  const tank = sim.entities.find(e => e.id === 'r1');
  const b1 = sim.entities.find(e => e.id === 'b1');
  tank.fireCooldown = 0;
  tank.accuracy = 1;
  tank.damage = 500;
  tank.range = 2500;
  sim.resolver.time = 0;
  const result = sim.resolver.resolveDirectFire(tank, b1, 1);
  assert.ok(result);
  if (b1.hp > 0) { tank.fireCooldown = 0; tank.accuracy = 1; sim.resolver.resolveDirectFire(tank, b1, 1); }
  sim.updateStats();
  // 用 recordAttackOutcome 保证事件进入 BDA（模拟步内事件流）
  sim.blackboard.combatEvents = [];
  sim.recordAttackOutcome(tank, b1, result, 'direct_fire');
  sim.bda.observeStep(sim, sim.blackboard.combatEvents);

  const redReport = sim.bda.getReport(sim, { side: 'red', perspective: 'side' });
  const redTargetIds = redReport.targets.map(t => t.id);
  assert.ok(redTargetIds.includes('b1'));
  assert.ok(!redTargetIds.includes('b2'), '红方视角不应包含未观测到的 b2');
  const b1Row = redReport.targets.find(t => t.id === 'b1');
  assert.ok(b1Row.confidence > 0.5 && b1Row.posterior);
  assert.ok(['restrike', 'hold'].includes(b1Row.recommendation));
  assert.ok(redReport.summary.efficiency.red.shots >= 1);
  assert.ok(Number.isFinite(redReport.summary.efficiency.red.hitRate));

  const umpire = sim.bda.getReport(sim, { side: 'red', perspective: 'umpire' });
  assert.ok(umpire.targets.some(t => t.id === 'b2'));
  assert.ok(umpire.targets.every(t => t.confidence === 1));

  // 未观测的摧毁：仅发生在裁判视角，红方不会凭空得到 b2 被毁的结论
  const b2 = sim.entities.find(e => e.id === 'b2');
  b2.hp = 0;
  sim.resolver.refreshCondition(b2);
  const redAfter = sim.bda.getReport(sim, { side: 'red', perspective: 'side' });
  assert.ok(!redAfter.targets.some(t => t.id === 'b2'));
});

test('新命令门禁与参数校验：规划/BDA/规则/ROE', () => {
  const offline = { isRunning: false, stats: {} };
  assert.equal(validateCommand({ cmd: 'getOperationalAssessment', side: 'red', perspective: 'side' }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'planStrike', side: 'red', mode: 'economical' }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'planStrike', side: 'red', mode: 'bad' }, offline).ok, false);
  assert.equal(validateCommand({ cmd: 'planStrike', side: 'red', ammoBudget: 0 }, offline).ok, false);
  assert.equal(validateCommand({ cmd: 'setSideRoe', side: 'red', roe: 'hold' }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'setSideRoe', side: 'red', roe: 'invalid' }, offline).ok, false);
  assert.equal(validateCommand({ cmd: 'setUnitRoe', entityId: 'e1', roe: 'return' }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'setScenarioSettings', settings: {} }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'getBdaReport', side: 'red', perspective: 'umpire' }, offline).ok, true);
  assert.equal(validateCommand({ cmd: 'applyStrikePlan' }, offline).ok, false);
  assert.equal(validateCommand({ cmd: 'applyStrikePlan', assignments: [] }, offline).ok, true);
  const running = { isRunning: true, stats: {} };
  assert.equal(validateCommand({ cmd: 'setScenarioSettings', settings: {} }, running).ok, false);
  assert.equal(validateCommand({ cmd: 'planStrike', side: 'red' }, running).ok, true);

  // 气象/时段切换应重新推导可见度与命中修正（不被旧默认修正值覆盖）
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'tank', x: 4400, y: 5000 }
  ]);
  const changed = sim.applyScenarioSettings({ environment: { weather: 'fog', timeOfDay: 'night' } });
  assert.equal(changed, true);
  assert.equal(sim.environment.weather, 'fog');
  assert.equal(sim.environment.timeOfDay, 'night');
  assert.ok(sim.environment.visibilityModifier < 0.7, '雾/夜应降低能见度修正');
  assert.ok(sim.environment.accuracyModifier < 0.85, '雾/夜应降低命中修正');
  assert.equal(sim.resolver.environment.visibilityModifier, sim.environment.visibilityModifier);
});

test('回放保存/加载携带想定元数据与红/蓝/裁判三视角 BDA 快照', () => {
  const replayHandler = require('../src/commands/handlers/replay');
  const sim = makeSim([
    { id: 'r1', side: 'red', equipmentType: 'tank', x: 4000, y: 5000 },
    { id: 'b1', side: 'blue', equipmentType: 'infantry', x: 4300, y: 5000 }
  ], { seed: 77 });
  sim.perception.updatePerception(sim.entities);
  sim.updateIntel();
  sim.step();
  let saved = null;
  const sent = [];
  const ctx = {
    sim,
    ws: {},
    sendTo: (_ws, payload) => sent.push(payload),
    saveReplayToDisk: (name, data) => { saved = data; return true; },
    readReplayFromDisk: () => saved,
    replayIndex: new Map(),
    broadcastState: () => {}
  };
  const saveRes = replayHandler.handle(ctx, { cmd: 'saveReplay', name: '闭环测试回放' });
  assert.equal(saveRes.ok, true);
  assert.ok(saved && saved.scenarioMeta && saved.scenarioMeta.seed === 77);
  assert.ok(saved.bdaSnapshots && saved.bdaSnapshots.red && saved.bdaSnapshots.blue && saved.bdaSnapshots.umpire);
  assert.ok(Array.isArray(saved.bdaSnapshots.red.targets));
  assert.equal(saved.bdaSnapshots.blue.side, 'blue');
  assert.equal(saved.bdaSnapshots.umpire.perspective, 'umpire');
  sent.length = 0;
  const loadRes = replayHandler.handle(ctx, { cmd: 'loadReplay', name: '闭环测试回放' });
  assert.equal(loadRes.ok, true);
  const payload = sent.find(x => x.type === 'replay');
  assert.ok(payload);
  assert.ok(payload.bdaSnapshots && payload.bdaSnapshots.red && payload.bdaSnapshots.blue && payload.bdaSnapshots.umpire);
  assert.equal(payload.scenarioMeta.seed, 77);
});
