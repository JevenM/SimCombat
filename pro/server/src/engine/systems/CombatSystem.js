/**
 * CombatSystem - 战斗裁决系统
 * 包含：直接射击、间瞄射击、导弹制导、电子战、航炮（空战）
 */
const { isAirEntity } = require('../../data/equipment/Database');
const CombatResolver = require('../combat/CombatResolver');
const { angleDiff } = require('./FlightModel');

class CombatSystem {
  constructor(terrain, world = null, resolver = null) {
    this.terrain = terrain;
    this.world = world;
    this.resolver = resolver || new CombatResolver(terrain, world);
    this.combatLog = [];
    this.getEntities = null;
  }

  _transform(entity) {
    return this.world ? this.world.getTransform(entity) : entity;
  }

  _health(entity) {
    return this.world ? this.world.getHealth(entity) : entity;
  }

  // 视距攻击（直接射击）：统一走 CombatResolver
  resolveDirectFire(attacker, target, dt) {
    const result = this.resolver.resolveDirectFire(attacker, target, dt);
    if (result) this.combatLog.push(result);
    return result;
  }

  /**
   * 航炮射击解算（空战对决专用）：统一走 CombatResolver
   */
  resolveCannon(attacker, target, damageScale = 1) {
    if (!attacker.airCombat || !target) return null;
    const result = this.resolver.resolveCannon(attacker, target, damageScale);
    if (!result) return null;
    this.combatLog.push(result);
    return {
      distance: result.distance,
      ataDeg: result.ataDeg,
      hit: result.hit,
      damage: result.damage,
      hitProb: result.hitProb,
      ammoBefore: result.ammoBefore,
      ammoAfter: result.ammoAfter,
      targetStateAfter: result.targetStateAfter
    };
  }

  // 间瞄攻击（火炮）：统一走 CombatResolver（含 CEP 散布与真实溅射伤害）
  resolveIndirectFire(attacker, targetPos, dt) {
    const entities = typeof this.getEntities === 'function' ? this.getEntities() : null;
    const result = this.resolver.resolveIndirectFire(attacker, targetPos, dt, entities);
    if (result) this.combatLog.push(result);
    return result;
  }

  // 空空/空地导弹攻击
  resolveMissileAttack(missile, target, dt) {
    if (!missile.isMissile) return null;
    const targetTf = this._transform(target);
    const targetHp = this._health(target);
    const missileTf = this._transform(missile);

    const dist = Math.hypot(targetTf.x - missileTf.x, targetTf.y - missileTf.y);

    // 导弹制导
    if (dist < 10) {
      // 命中
      const hitProb = missile.guidanceAccuracy || 0.9;
      const hit = Math.random() < hitProb;

      if (hit) {
        targetHp.hp -= missile.damage;
        if (targetHp.hp < 0) targetHp.hp = 0;
        missileTf.hp = 0; // 导弹消耗
      }

      return { hit, damage: hit ? missile.damage : 0 };
    }

    // 继续追踪
    const speed = missile.speed * dt;
    const dx = targetTf.x - missileTf.x;
    const dy = targetTf.y - missileTf.y;
    const dir = Math.atan2(dy, dx);

    missileTf.x += Math.cos(dir) * speed;
    missileTf.y += Math.sin(dir) * speed;

    return { tracking: true };
  }

  // 电子攻击（干扰）
  resolveECM(attacker, target, dt) {
    const attackerTf = this._transform(attacker);
    const targetTf = this._transform(target);
    if (!attacker.ecm || this._health(target).hp <= 0) return null;

    const dist = Math.hypot(targetTf.x - attackerTf.x, targetTf.y - attackerTf.y);
    if (dist > (attacker.ecmRange || 300)) return null;

    // 应用干扰效果：首次干扰时保存原始属性，避免重复衰减
    target.jamLevel = (attacker.ecmPower || 0.5);
    if (!target.jammed) {
      target._originalAccuracy = target.accuracy;
      target._originalDetection = target.detection;
    }
    target.jammed = true;
    target.jamDuration = (attacker.ecmDuration || 5);
    target.detection = target._originalDetection * (1 - target.jamLevel);
    target.accuracy = target._originalAccuracy * (1 - target.jamLevel * 0.5);

    return { jammed: true, level: target.jamLevel };
  }

  // 清除过期的干扰效果
  updateECM(entities, dt) {
    for (const e of entities) {
      if (e.jammed) {
        e.jamDuration = (e.jamDuration || 0) - dt;
        if (e.jamDuration <= 0) {
          e.jammed = false;
          e.jamLevel = 0;
          // 恢复原始属性
          if (e._originalAccuracy !== undefined) {
            e.accuracy = e._originalAccuracy;
            e.detection = e._originalDetection;
            delete e._originalAccuracy;
            delete e._originalDetection;
          }
        }
      }
    }
  }

  getCombatLog(limit = 1000) {
    return this.combatLog.slice(-limit);
  }

  clearCombatLog() {
    this.combatLog = [];
  }
}

module.exports = CombatSystem;
