/**
 * CommandRouter - WebSocket 命令格式、阶段门禁与参数校验
 * 声明式 PHASE_RULES 取代散落的 isRunning 判断；保留全部旧命令名与扁平字段。
 */

const ALL_PHASES = ['editing', 'running', 'replay', 'finished'];
const EDITING_PHASES = ['editing', 'finished'];
const LIVE_PHASES = ['editing', 'running', 'finished'];
const REPLAY_PHASES = ['replay', 'editing'];
// 推演结束（finished）后仍需支持在结果弹窗中直接查看/加载自动归档的回放
const LOAD_REPLAY_PHASES = ['editing', 'finished', 'replay'];

const KNOWN_COMMANDS = new Set([
  'start', 'stop', 'step', 'init', 'loadScenario',
  'applyTemplate', 'resetSession',
  'startDuel', 'stopDuel', 'setDuelStyle', 'setDuelPolicy',
  'rlStatus', 'rlTrain',
  'createEntity', 'removeEntity', 'moveEntity',
  'commandMove', 'commandAttack', 'commandHold',
  'setSmartAI', 'setAITacticalStyle', 'setAIAggression', 'setAIFormation',
  'setLearningEnabled', 'getLearningReport', 'getEntityDetails',
  'setEntityPath', 'setEntityAI',
  'saveReplay', 'listReplays', 'replayInfo', 'loadReplay', 'deleteReplay', 'replay', 'replayExit',
  'getTerrain', 'getState', 'setTerrainPreset', 'reset', 'loadSampleScenario', 'clearAllEntities',
  'setScenarioSettings', 'setSideRoe', 'setUnitRoe',
  'getOperationalAssessment', 'planStrike', 'applyStrikePlan', 'getBdaReport'
]);

// 编辑期独占命令（运行中禁止）
const EDITING_COMMANDS = new Set([
  'init', 'loadScenario', 'applyTemplate', 'createEntity', 'removeEntity', 'moveEntity',
  'setEntityPath', 'setEntityAI', 'setTerrainPreset', 'reset', 'resetSession',
  'loadSampleScenario', 'clearAllEntities', 'stopDuel'
]);

const TERRAIN_PRESETS = ['mixed', 'plain', 'mountain', 'urban', 'desert', 'real'];

/**
 * 声明式阶段门禁：命令 -> 允许执行的阶段
 */
const PHASE_RULES = {
  // 编辑/结束态独占
  init: EDITING_PHASES,
  loadScenario: EDITING_PHASES,
  applyTemplate: EDITING_PHASES,
  createEntity: EDITING_PHASES,
  removeEntity: EDITING_PHASES,
  moveEntity: EDITING_PHASES,
  setEntityPath: EDITING_PHASES,
  setEntityAI: EDITING_PHASES,
  setTerrainPreset: EDITING_PHASES,
  reset: EDITING_PHASES,
  resetSession: EDITING_PHASES,
  loadSampleScenario: EDITING_PHASES,
  clearAllEntities: EDITING_PHASES,
  stopDuel: LIVE_PHASES,
  setScenarioSettings: EDITING_PHASES,

  // 推演控制（start 在回放态会自动退出回放）
  start: ALL_PHASES,
  stop: ALL_PHASES,
  step: LIVE_PHASES,

  // 运行中指挥与配置
  commandMove: LIVE_PHASES,
  commandAttack: LIVE_PHASES,
  commandHold: LIVE_PHASES,
  setSideRoe: LIVE_PHASES,
  setUnitRoe: LIVE_PHASES,
  applyStrikePlan: LIVE_PHASES,
  planStrike: LIVE_PHASES,
  getOperationalAssessment: ALL_PHASES,
  getBdaReport: ALL_PHASES,
  setSmartAI: LIVE_PHASES,
  setAITacticalStyle: LIVE_PHASES,
  setAIAggression: LIVE_PHASES,
  setAIFormation: LIVE_PHASES,
  setLearningEnabled: LIVE_PHASES,
  setDuelStyle: LIVE_PHASES,
  setDuelPolicy: LIVE_PHASES,
  startDuel: LIVE_PHASES,

  // 查询与回放管理
  rlStatus: ALL_PHASES,
  rlTrain: ALL_PHASES,
  getLearningReport: LIVE_PHASES,
  getEntityDetails: LIVE_PHASES,
  saveReplay: LIVE_PHASES,
  listReplays: ALL_PHASES,
  replayInfo: ALL_PHASES,
  loadReplay: LOAD_REPLAY_PHASES,
  deleteReplay: LIVE_PHASES,
  replay: LIVE_PHASES,
  replayExit: REPLAY_PHASES,
  getTerrain: ALL_PHASES,
  getState: ALL_PHASES
};

function fail(message) {
  return { ok: false, error: message };
}

function isFiniteNumber(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean') {
    return false;
  }
  return Number.isFinite(Number(value));
}

function getPhaseOf(sim) {
  if (sim?.phaseState) return sim.phaseState.get();
  if (sim?.isRunning) return 'running';
  if (sim?.stats && (sim.stats.winner || sim.stats.endTime)) return 'finished';
  return 'editing';
}

/**
 * 校验命令
 * @param {object} data 客户端消息（兼容扁平字段与 payload）
 * @param {object} sim 当前仿真实例（用于阶段校验）
 */
function validateCommand(data, sim) {
  if (!data || typeof data !== 'object' || typeof data.cmd !== 'string') {
    return fail('命令格式无效');
  }
  if (!KNOWN_COMMANDS.has(data.cmd)) {
    return fail(`未知命令: ${data.cmd}`);
  }

  const phase = getPhaseOf(sim);
  const allowed = PHASE_RULES[data.cmd] || ALL_PHASES;
  if (!allowed.includes(phase)) {
    if (phase === 'running' && EDITING_COMMANDS.has(data.cmd)) {
      return fail('推演运行中禁止编辑或重置，请先暂停');
    }
    if (phase === 'replay') {
      return fail('回放中不可执行该命令，请先退出回放');
    }
    return fail(`当前阶段不允许执行 ${data.cmd}（当前: ${phase}）`);
  }

  switch (data.cmd) {
    case 'createEntity':
      if (!data.config || typeof data.config !== 'object') return fail('缺少实体配置');
      if (!['red', 'blue'].includes(data.config.side)) return fail('实体阵营必须为 red 或 blue');
      if (!data.config.equipmentType) return fail('实体配置缺少 equipmentType');
      if (!isFiniteNumber(data.config.x) || !isFiniteNumber(data.config.y)) return fail('实体坐标无效');
      break;
    case 'removeEntity':
    case 'getEntityDetails':
    case 'setEntityAI':
      if (!data.entityId) return fail('缺少 entityId');
      break;
    case 'moveEntity':
      if (!data.entityId) return fail('缺少 entityId');
      if (!isFiniteNumber(data.x) || !isFiniteNumber(data.y)) return fail('坐标必须为有限数值');
      break;
    case 'commandMove':
      if (!data.entityId) return fail('缺少 entityId');
      if (!isFiniteNumber(data.targetX) || !isFiniteNumber(data.targetY)) return fail('坐标必须为有限数值');
      break;
    case 'commandAttack':
      if (!data.entityId || !data.targetId) return fail('缺少 entityId 或 targetId');
      break;
    case 'commandHold':
      if (!data.entityId) return fail('缺少 entityId');
      break;
    case 'setEntityPath':
      if (!data.entityId || !Array.isArray(data.path) || data.path.length < 2) {
        return fail('缺少 entityId 或有效路径（至少 2 个航点）');
      }
      break;
    case 'setAITacticalStyle':
      if (!data.style) return fail('缺少战术风格');
      if (data.aggression !== undefined && (!isFiniteNumber(data.aggression) || data.aggression < 0 || data.aggression > 100)) {
        return fail('激进程度必须为 0 到 100');
      }
      break;
    case 'setDuelStyle':
      if (!data.style) return fail('缺少空战风格');
      break;
    case 'loadReplay':
    case 'deleteReplay':
    case 'replayInfo':
    case 'saveReplay':
      if (!data.name) return fail('缺少回放名称');
      break;
    case 'rlTrain': {
      const episodes = Number(data.episodes || 100);
      if (!Number.isInteger(episodes) || episodes < 1 || episodes > 2000) {
        return fail('训练回合数必须在 1 到 2000 之间');
      }
      break;
    }
    case 'setScenarioSettings':
      if (!data.settings && typeof data !== 'object') return fail('缺少想定设置');
      break;
    case 'setSideRoe':
      if (!['red', 'blue'].includes(data.side)) return fail('阵营必须为 red 或 blue');
      if (!['free', 'return', 'hold'].includes(data.roe)) return fail('交战规则必须为 free/return/hold');
      break;
    case 'setUnitRoe':
      if (!data.entityId) return fail('缺少 entityId');
      if (!['free', 'return', 'hold'].includes(data.roe)) return fail('交战规则必须为 free/return/hold');
      break;
    case 'getOperationalAssessment':
    case 'getBdaReport':
      if (data.side !== undefined && !['red', 'blue'].includes(data.side)) return fail('阵营必须为 red 或 blue');
      if (data.perspective !== undefined && !['side', 'umpire'].includes(data.perspective)) return fail('视角必须为 side 或 umpire');
      break;
    case 'planStrike':
      if (data.side !== undefined && !['red', 'blue'].includes(data.side)) return fail('阵营必须为 red 或 blue');
      if (data.perspective !== undefined && !['side', 'umpire'].includes(data.perspective)) return fail('视角必须为 side 或 umpire');
      if (data.mode !== undefined && !['economical', 'decisive'].includes(data.mode)) return fail('筹划模式必须为 economical 或 decisive');
      if (data.ammoBudget !== undefined && (!isFiniteNumber(data.ammoBudget) || Number(data.ammoBudget) <= 0)) return fail('弹药预算必须大于 0');
      break;
    case 'applyStrikePlan':
      if (!data.planId && !data.plan && !Array.isArray(data.assignments)) return fail('缺少打击方案（planId/plan/assignments）');
      break;
    case 'setTerrainPreset':
    case 'applyTemplate': {
      if (data.terrain !== undefined && !TERRAIN_PRESETS.includes(data.terrain)) return fail('未知地形预设');
      if (data.preset !== undefined && !TERRAIN_PRESETS.includes(data.preset)) return fail('未知地形预设');
      if (data.cmd === 'applyTemplate' && !data.template && !data.scenario) return fail('缺少想定模板');
      break;
    }
    default:
      break;
  }

  return { ok: true, phase };
}

module.exports = {
  ALL_PHASES,
  EDITING_PHASES,
  LIVE_PHASES,
  REPLAY_PHASES,
  LOAD_REPLAY_PHASES,
  KNOWN_COMMANDS,
  EDITING_COMMANDS,
  PHASE_RULES,
  validateCommand
};
