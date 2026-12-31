/**
 * ai 命令处理器：SmartAI 战术风格、编队、学习开关与报告
 */

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'setSmartAI':
      if (data.enabled !== undefined) {
        sim.useSmartAI = data.enabled;
        ctx.sendTo(ctx.ws, {
          type: 'configResult',
          config: 'smartAI',
          enabled: data.enabled
        });
      }
      return { ok: true, silent: true };

    case 'setAITacticalStyle':
      if (data.style) {
        sim.setAITacticalStyle(data.style, data.aggression, data.formationEnabled);
        ctx.sendTo(ctx.ws, {
          type: 'configResult',
          config: 'tacticalStyle',
          style: data.style,
          aggression: data.aggression
        });
      }
      return { ok: true, silent: true };

    case 'setAIAggression':
      if (data.aggression !== undefined && sim.smartAI) {
        sim.smartAI.config.aggression = data.aggression / 100;
        ctx.sendTo(ctx.ws, {
          type: 'configResult',
          config: 'aggression',
          value: data.aggression
        });
      }
      return { ok: true, silent: true };

    case 'setAIFormation':
      if (data.enabled !== undefined && sim.smartAI) {
        sim.smartAI.config.enableFormation = data.enabled;
        ctx.sendTo(ctx.ws, {
          type: 'configResult',
          config: 'formation',
          enabled: data.enabled
        });
      }
      return { ok: true, silent: true };

    case 'setLearningEnabled':
      if (data.enabled !== undefined) {
        sim.setLearningEnabled(data.enabled);
        ctx.sendTo(ctx.ws, {
          type: 'configResult',
          config: 'learning',
          enabled: data.enabled
        });
      }
      return { ok: true, silent: true };

    case 'getLearningReport':
      ctx.sendTo(ctx.ws, {
        type: 'learningReport',
        report: sim.getLearningReport()
      });
      return { ok: true, silent: true };

    default:
      return null;
  }
}

module.exports = { handle };
