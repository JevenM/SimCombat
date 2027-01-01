/**
 * control 命令处理器：推演控制、想定与场景生命周期
 */

function clearScene(sim) {
  sim.stop();
  sim.entities = [];
  sim.world?.clear?.();
  sim.entityBehaviors.clear();
  sim.time = 0;
  sim.stepCount = 0;
  sim.resetDuel();
  sim.blackboard.combatEvents = [];
  sim.stats = {
    redCasualties: 0,
    blueCasualties: 0,
    redDamage: 0,
    blueDamage: 0,
    redUnits: 0,
    blueUnits: 0,
    redShots: 0, blueShots: 0,
    redHits: 0, blueHits: 0,
    redAmmoUsed: 0, blueAmmoUsed: 0,
    redKills: 0, blueKills: 0,
    startTime: null,
    endTime: null
  };
  if (sim.intel) sim.intel = { red: new Map(), blue: new Map() };
  if (sim.bda) sim.bda.reset();
  sim.replay = [];
}

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'start': {
      sim.phaseState.exitReplay();
      if (!sim.isRunning) sim.start((state) => ctx.broadcastTick(state));
      ctx.broadcastState();
      return { ok: true, message: '推演已开始' };
    }
    case 'stop':
      sim.stop();
      ctx.broadcastState();
      return { ok: true, message: '推演已停止' };
    case 'step':
      sim.step();
      ctx.broadcastState();
      return { ok: true, message: '已推进一个仿真步' };

    case 'init': {
      const scenario = data.scenario || sim.sampleScenario();
      sim.stop();
      sim.loadScenario(scenario);
      ctx.broadcastState();
      return { ok: true, message: '已载入初始想定' };
    }
    case 'loadScenario': {
      sim.stop();
      sim.loadScenario(data.scenario);
      ctx.broadcastState();
      return { ok: true, message: '已载入想定' };
    }
    case 'applyTemplate': {
      // 原子化想定应用：停演 → 清场 → 生成绑定地形 → 按地形适配部署 → 自动显示地形
      const preset = data.terrain || data.preset || 'mixed';
      sim.phaseState.exitReplay();
      clearScene(sim);
      sim.terrain.generatePreset(preset);
      if (data.scenario) {
        sim.loadScenario({ ...data.scenario, terrain: undefined });
      }
      ctx.broadcastTerrain(true);
      ctx.broadcastState();
      return { ok: true, message: `已载入${data.templateName || data.template || '想定'}（地形：${preset}）` };
    }
    case 'resetSession': {
      sim.phaseState.exitReplay();
      sim.stop();
      sim.resetCurrentScenario();
      ctx.broadcastState();
      return { ok: true, message: '已重置推演与部署' };
    }
    case 'reset':
      sim.phaseState.exitReplay();
      sim.resetCurrentScenario();
      ctx.broadcastState();
      return { ok: true, message: '推演已原位重置' };
    case 'loadSampleScenario':
      sim.stop();
      sim.loadScenario(sim.sampleScenario());
      ctx.broadcastState();
      return { ok: true, message: '已载入示例想定' };
    case 'clearAllEntities':
      clearScene(sim);
      ctx.broadcastState();
      return { ok: true, message: '已清空画布' };
    default:
      return null;
  }
}

module.exports = { handle, clearScene };
