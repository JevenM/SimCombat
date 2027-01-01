/**
 * ScenarioSchema - 想定 v2 规则校验与默认值归一化（兼容 v1 想定）
 */
const WEATHERS = ['clear', 'rain', 'fog', 'snow'];
const TIMES = ['day', 'dusk', 'night'];
const ROES = ['free', 'return', 'hold'];
const VICTORY_MODES = ['annihilation', 'timeLimit', 'attritionValue', 'objective'];

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

class ScenarioSchema {
  static normalizeRoe(value, fallback = 'free') {
    return ROES.includes(value) ? value : fallback;
  }

  static normalizeEnvironment(env = {}) {
    const weather = WEATHERS.includes(env?.weather) ? env.weather : 'clear';
    const timeOfDay = TIMES.includes(env?.timeOfDay) ? env.timeOfDay : 'day';
    const defaults = {
      clear: { v: 1, a: 1 }, rain: { v: 0.8, a: 0.9 },
      fog: { v: 0.55, a: 0.8 }, snow: { v: 0.65, a: 0.85 }
    };
    const dayMod = { day: { v: 1, a: 1 }, dusk: { v: 0.85, a: 0.95 }, night: { v: 0.65, a: 0.9 } };
    const wm = defaults[weather];
    const dm = dayMod[timeOfDay];
    const visibilityModifier = Number.isFinite(Number(env?.visibilityModifier))
      ? clamp(Number(env.visibilityModifier), 0.2, 1.5)
      : +(wm.v * dm.v).toFixed(2);
    const accuracyModifier = Number.isFinite(Number(env?.accuracyModifier))
      ? clamp(Number(env.accuracyModifier), 0.2, 1.5)
      : +(wm.a * dm.a).toFixed(2);
    return { weather, timeOfDay, visibilityModifier, accuracyModifier };
  }

  static normalizeVictory(victory = {}) {
    const mode = VICTORY_MODES.includes(victory?.mode) ? victory.mode : 'annihilation';
    const normalized = {
      mode,
      timeLimitSec: Number.isFinite(Number(victory?.timeLimitSec)) && Number(victory.timeLimitSec) > 0
        ? Math.min(86400, Number(victory.timeLimitSec)) : null,
      valueThreshold: Number.isFinite(Number(victory?.valueThreshold))
        ? clamp(Number(victory.valueThreshold), 0.05, 1) : 0.35,
      objectives: Array.isArray(victory?.objectives) ? victory.objectives.filter(o => o && typeof o === 'object').map(o => ({
        side: o.side === 'blue' ? 'blue' : 'red',
        type: o.type || 'destroy',
        targetIds: Array.isArray(o.targetIds) ? o.targetIds.map(String) : (o.targetId ? [String(o.targetId)] : []),
        label: o.label || ''
      })) : []
    };
    if (mode === 'objective' && normalized.objectives.length === 0) {
      // 未提供具体目标时退化为限时歼灭评估
      normalized.mode = 'timeLimit';
      normalized.timeLimitSec = normalized.timeLimitSec || 180;
    }
    if (mode === 'timeLimit' && !normalized.timeLimitSec) normalized.timeLimitSec = 120;
    return normalized;
  }

  static normalizeRoeSettings(roe = {}) {
    return {
      red: this.normalizeRoe(roe?.red, 'free'),
      blue: this.normalizeRoe(roe?.blue, 'free')
    };
  }

  /**
   * 校验并归一化想定；v1 缺少 version 时按 v1 兼容，返回带 version:2 的归一化对象
   * @returns {{valid:boolean, errors:string[], scenario:Object}}
   */
  static normalizeScenario(input) {
    const errors = [];
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { valid: false, errors: ['想定必须为 JSON 对象'], scenario: null };
    }
    const entities = Array.isArray(input.entities) ? input.entities : [];
    for (let i = 0; i < entities.length; i++) {
      const e = entities[i];
      if (!e || typeof e !== 'object') { errors.push(`entities[${i}] 不是对象`); continue; }
      if (!['red', 'blue'].includes(e.side)) errors.push(`entities[${i}].side 必须为 red/blue`);
      if (!e.equipmentType) errors.push(`entities[${i}] 缺少 equipmentType`);
      if (e.x !== undefined && !Number.isFinite(Number(e.x))) errors.push(`entities[${i}].x 无效`);
      if (e.y !== undefined && !Number.isFinite(Number(e.y))) errors.push(`entities[${i}].y 无效`);
      if (e.roe !== undefined && !ROES.includes(e.roe)) errors.push(`entities[${i}].roe 无效`);
      if (e.ammo !== undefined && (!Number.isFinite(Number(e.ammo)) || Number(e.ammo) < 0)) errors.push(`entities[${i}].ammo 无效`);
    }
    const scenario = {
      ...input,
      version: 2,
      seed: Number.isFinite(Number(input.seed)) ? Number(input.seed) >>> 0 : null,
      environment: this.normalizeEnvironment(input.environment),
      victory: this.normalizeVictory(input.victory),
      roe: this.normalizeRoeSettings(input.roe),
      entities
    };
    return { valid: errors.length === 0, errors, scenario };
  }
}

ScenarioSchema.WEATHERS = WEATHERS;
ScenarioSchema.TIMES = TIMES;
ScenarioSchema.ROES = ROES;
ScenarioSchema.VICTORY_MODES = VICTORY_MODES;

module.exports = ScenarioSchema;
