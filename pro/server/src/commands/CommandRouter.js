/**
 * CommandRouter - WebSocket 命令格式与阶段校验
 * 保留原命令名，渐进替换 server.js 中的巨型 switch。
 */

const KNOWN_COMMANDS = new Set([
  'start', 'stop', 'step', 'init', 'loadScenario',
  'startDuel', 'stopDuel', 'setDuelStyle', 'setDuelPolicy',
  'rlStatus', 'rlTrain',
  'createEntity', 'removeEntity', 'moveEntity',
  'commandMove', 'commandAttack', 'commandHold',
  'setSmartAI', 'setAITacticalStyle', 'setAIAggression', 'setAIFormation',
  'setLearningEnabled', 'getLearningReport', 'getEntityDetails',
  'setEntityPath', 'setEntityAI',
  'saveReplay', 'listReplays', 'loadReplay', 'deleteReplay', 'replay',
  'getTerrain', 'setTerrainPreset', 'reset', 'loadSampleScenario', 'clearAllEntities'
]);

// 推演运行中禁止的编辑/破坏性命令
const EDITING_COMMANDS = new Set([
  'init', 'loadScenario', 'createEntity', 'removeEntity', 'moveEntity',
  'setEntityPath', 'setEntityAI', 'setTerrainPreset', 'reset', 'loadSampleScenario',
  'clearAllEntities', 'startDuel', 'stopDuel'
]);

function fail(message) {
  return { ok: false, error: message };
}

function isFiniteNumber(value) {
  return Number.isFinite(Number(value));
}

/**
 * 校验命令
 * @param {object} data 客户端消息
 * @param {object} sim 当前仿真实例（用于阶段校验）
 */
function validateCommand(data, sim) {
  if (!data || typeof data !== 'object' || typeof data.cmd !== 'string') {
    return fail('命令格式无效');
  }
  if (!KNOWN_COMMANDS.has(data.cmd)) {
    return fail(`未知命令: ${data.cmd}`);
  }
  if (sim && sim.isRunning && EDITING_COMMANDS.has(data.cmd)) {
    return fail('推演运行中禁止编辑或重置，请先暂停');
  }

  switch (data.cmd) {
    case 'createEntity':
      if (!data.config || typeof data.config !== 'object') return fail('缺少实体配置');
      if (!data.config.side || !data.config.equipmentType) return fail('实体配置缺少 side 或 equipmentType');
      if (!isFiniteNumber(data.config.x) || !isFiniteNumber(data.config.y)) return fail('实体坐标无效');
      break;
    case 'removeEntity':
    case 'moveEntity':
    case 'getEntityDetails':
    case 'setEntityAI':
      if (!data.entityId) return fail('缺少 entityId');
      break;
    case 'moveEntity':
    case 'commandMove':
      if (!isFiniteNumber(data.x ?? data.targetX) || !isFiniteNumber(data.y ?? data.targetY)) {
        return fail('坐标必须为有限数值');
      }
      break;
    case 'commandMove':
      if (!data.entityId) return fail('缺少 entityId');
      break;
    case 'commandAttack':
      if (!data.entityId || !data.targetId) return fail('缺少 entityId 或 targetId');
      break;
    case 'commandHold':
      if (!data.entityId) return fail('缺少 entityId');
      break;
    case 'loadReplay':
    case 'deleteReplay':
      if (!data.name) return fail('缺少回放名称');
      break;
    case 'saveReplay':
      if (!data.name) return fail('缺少回放名称');
      break;
    case 'rlTrain': {
      const episodes = Number(data.episodes || 100);
      if (!Number.isInteger(episodes) || episodes < 1 || episodes > 10000) {
        return fail('训练回合数必须在 1 到 10000 之间');
      }
      break;
    }
    case 'setTerrainPreset': {
      const allowed = ['mixed', 'plain', 'mountain', 'urban', 'desert'];
      if (!allowed.includes(data.preset)) return fail('未知地形预设');
      break;
    }
    default:
      break;
  }

  return { ok: true };
}

module.exports = {
  KNOWN_COMMANDS,
  EDITING_COMMANDS,
  validateCommand
};
