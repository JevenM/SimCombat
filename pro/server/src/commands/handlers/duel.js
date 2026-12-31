/**
 * duel 命令处理器：空战对决与 RL 决策策略
 */

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'startDuel':
      try {
        sim.startDuel(data.config || {});
        ctx.broadcastState();
        // 对决准备完成后自动开始推演
        if (!sim.isRunning) sim.start((state) => ctx.broadcastTick(state));
        return { ok: true, message: '空战对决已开始', silent: true };
      } catch (err) {
        ctx.sendTo(ctx.ws, { type: 'error', message: err.message });
        return { ok: false, silent: true };
      }

    case 'stopDuel':
      sim.stop();
      sim.resetDuel();
      sim.blackboard.combatEvents = [];
      ctx.broadcastState();
      return { ok: true, message: '空战对决已结束', silent: true };

    case 'setDuelStyle':
      if (data.style) {
        sim.airCombat.setStyle(data.style);
        sim.aiStyle = data.style;
        ctx.broadcastState();
      }
      return { ok: true, silent: true };

    case 'setDuelPolicy':
      if (data.policy) {
        sim.setDuelPolicy(data.policy);
        ctx.broadcastState();
      }
      ctx.sendTo(ctx.ws, { type: 'rlStatus', status: ctx.getRLPolicy().status() });
      return { ok: true, silent: true };

    case 'rlStatus':
      ctx.sendTo(ctx.ws, { type: 'rlStatus', status: ctx.getRLPolicy().status() });
      return { ok: true, silent: true };

    case 'rlTrain':
      ctx.startRLTraining({ episodes: data.episodes || 100 }, ctx.ws);
      return { ok: true, silent: true };

    default:
      return null;
  }
}

module.exports = { handle };
