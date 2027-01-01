/**
 * planning 命令处理器：想定规则/ROE、态势评估、打击筹划与 BDA 查询
 */
const OperationalAssessment = require('../../engine/analysis/OperationalAssessment');
const StrikePlanner = require('../../engine/analysis/StrikePlanner');

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'setScenarioSettings': {
      const settings = data.settings && typeof data.settings === 'object' ? data.settings : data;
      const changed = sim.applyScenarioSettings(settings);
      ctx.broadcastState();
      return { ok: true, message: changed ? '已更新想定设置' : '想定设置未变化' };
    }
    case 'setSideRoe': {
      const ok = sim.setSideRoe(data.side, data.roe);
      if (ok) ctx.broadcastState();
      return { ok, message: ok ? `已设置${data.side === 'red' ? '红' : '蓝'}方交战规则为 ${data.roe}` : '无效阵营或交战规则' };
    }
    case 'setUnitRoe': {
      const ok = sim.setUnitRoe(data.entityId, data.roe);
      if (ok) ctx.broadcastState();
      return { ok, message: ok ? `已设置单位交战规则为 ${data.roe}` : '单位不存在或交战规则无效' };
    }
    case 'getOperationalAssessment': {
      const side = data.side === 'blue' ? 'blue' : 'red';
      const perspective = data.perspective === 'umpire' ? 'umpire' : 'side';
      const assessment = OperationalAssessment.build(sim, { side, perspective });
      ctx.sendTo(ctx.ws, { type: 'operationalAssessment', assessment });
      return { ok: true, silent: true };
    }
    case 'planStrike': {
      const side = data.side === 'blue' ? 'blue' : 'red';
      const perspective = data.perspective === 'umpire' ? 'umpire' : 'side';
      const mode = data.mode === 'decisive' ? 'decisive' : 'economical';
      const plan = StrikePlanner.plan(sim, {
        side,
        perspective,
        mode,
        ammoBudget: data.ammoBudget,
        targetIds: data.targetIds,
        shooterIds: data.shooterIds
      });
      sim._planSeq = (sim._planSeq || 0) + 1;
      plan.planId = `${plan.planId}_${sim._planSeq}`;
      if (!sim._strikePlans) sim._strikePlans = new Map();
      sim._strikePlans.set(plan.planId, plan);
      if (sim._strikePlans.size > 12) {
        const firstKey = sim._strikePlans.keys().next().value;
        sim._strikePlans.delete(firstKey);
      }
      ctx.sendTo(ctx.ws, { type: 'strikePlan', plan });
      return { ok: true, silent: true };
    }
    case 'applyStrikePlan': {
      let plan = data.plan;
      if (!plan && data.planId && sim._strikePlans) plan = sim._strikePlans.get(data.planId);
      if (!plan && Array.isArray(data.assignments)) plan = { assignments: data.assignments, planId: null };
      if (!plan) return { ok: false, message: '找不到打击方案，请先生成或传入分配列表' };
      const result = sim.applyStrikePlan(plan, { selectedKeys: data.selectedKeys });
      ctx.broadcastState();
      return {
        ok: result.applied > 0 || (Array.isArray(plan.assignments) && plan.assignments.length === 0),
        applied: result.applied,
        skipped: result.skipped,
        planId: result.planId,
        message: `已应用打击方案：${result.applied} 个分配${result.skipped ? `（${result.skipped} 个已失效被跳过）` : ''}`
      };
    }
    case 'getBdaReport': {
      const side = data.side === 'blue' ? 'blue' : 'red';
      const perspective = data.perspective === 'umpire' ? 'umpire' : 'side';
      const report = sim.bda.getReport(sim, { side, perspective });
      ctx.sendTo(ctx.ws, { type: 'bdaReport', report });
      return { ok: true, silent: true };
    }
    default:
      return null;
  }
}

module.exports = { handle };
