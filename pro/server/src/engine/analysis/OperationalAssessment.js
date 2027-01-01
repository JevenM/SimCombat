/**
 * OperationalAssessment - 红/蓝方态势评估（可解释、视角隔离）
 * 默认按本方探测接触记忆（sim.intel[side]）计算，不读取未探测敌军的真实血量；
 * perspective='umpire' 时提供裁判全知视角用于复盘分析。
 */
const { getEquipment } = require('../../data/equipment/Database');
const { getWeaponProfile } = require('../../data/equipment/WeaponProfiles');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const STATE_KEYS = ['intact', 'light', 'severe', 'disabled', 'destroyed'];

class OperationalAssessment {
  static _hp(sim, entity) {
    return sim._health ? sim._health(entity).hp : entity.hp;
  }

  static _tf(sim, entity) {
    return sim.world ? sim.world.getTransform(entity) : entity;
  }

  static _stateOf(sim, e) {
    return e.damageState || (sim.resolver ? sim.resolver.deriveDamageState(e) : ((this._hp(sim, e) <= 0) ? 'destroyed' : 'intact'));
  }

  static effectivePower(sim, units) {
    let total = 0;
    for (const e of units || []) {
      if (!e) continue;
      const hp = this._hp(sim, e);
      if (hp <= 0) continue;
      const ratio = clamp(hp / Math.max(1, e.maxHp || hp), 0, 1);
      const eff = Number.isFinite(Number(e.effectiveness)) ? Number(e.effectiveness) : ratio;
      const ammoFactor = e.ammo !== undefined && e.ammo <= 0 ? 0.25 : 1;
      total += (Number(e.cost) || 10) * ratio * eff * ammoFactor;
    }
    return +total.toFixed(2);
  }

  static build(sim, options = {}) {
    const side = options.side === 'blue' ? 'blue' : 'red';
    const perspective = options.perspective === 'umpire' ? 'umpire' : 'side';
    const enemySide = side === 'red' ? 'blue' : 'red';
    const ownUnits = (sim.entities || []).filter(e => e.side === side);
    const ownAlive = ownUnits.filter(e => this._hp(sim, e) > 0);
    const ownPower = this.effectivePower(sim, ownUnits);

    let ownHp = 0, ownMaxHp = 0, ownValue = 0, ownAmmo = 0, ownAmmoMax = 0;
    const stateCounts = { intact: 0, light: 0, severe: 0, disabled: 0, destroyed: 0 };
    const lowAmmoUnits = [];
    let suppressedCount = 0;
    for (const e of ownUnits) {
      const hp = this._hp(sim, e);
      const maxHp = Math.max(1, Number(e.maxHp) || hp || 1);
      ownHp += Math.max(0, hp);
      ownMaxHp += maxHp;
      if (hp > 0) ownValue += Number(e.cost) || 10;
      const state = this._stateOf(sim, e);
      stateCounts[state]++;
      if (e.ammo !== undefined) {
        ownAmmo += Math.max(0, Number(e.ammo) || 0);
        ownAmmoMax += Math.max(1, Number(e.ammoMax) || Number(getWeaponProfile(e.equipmentType, e).ammo) || 1);
        if (hp > 0 && Number(e.ammo) <= Math.max(2, 0.15 * (Number(e.ammoMax) || 0))) {
          lowAmmoUnits.push({ id: e.id, name: e.name, ammo: e.ammo, ammoMax: e.ammoMax });
        }
      }
      if ((Number(e.suppression) || 0) > 0.35) suppressedCount++;
    }

    const intel = (sim.intel && sim.intel[side] instanceof Map) ? sim.intel[side] : new Map();
    const enemyEntities = (sim.entities || []).filter(e => e.side === enemySide);
    const knownEnemies = perspective === 'umpire'
      ? enemyEntities.filter(e => this._hp(sim, e) > 0)
      : enemyEntities.filter(e => intel.has(e.id) && this._hp(sim, e) > 0);

    const ownAliveTf = ownAlive.map(e => this._tf(sim, e));
    const center = ownAliveTf.length
      ? { x: ownAliveTf.reduce((s, t) => s + (t.x || 0), 0) / ownAliveTf.length, y: ownAliveTf.reduce((s, t) => s + (t.y || 0), 0) / ownAliveTf.length }
      : { x: 5000, y: 5000 };

    const threats = [];
    let enemyPower = 0;
    for (const enemy of knownEnemies) {
      const tf = this._tf(sim, enemy);
      const contact = perspective === 'umpire' ? null : intel.get(enemy.id);
      const age = contact ? Math.max(0, (sim.time || 0) - (Number(contact.lastSeen) || sim.time || 0)) : 0;
      const confidence = perspective === 'umpire'
        ? 1
        : clamp((Number(contact?.confidence) || 0.6) * Math.exp(-age / 25), 0.15, 1);
      const equip = getEquipment(enemy.equipmentType) || {};
      const wp = getWeaponProfile(enemy.equipmentType, enemy);
      const firepower = (Number(enemy.damage) || Number(equip.damage) || 10) * (Number(enemy.fireRate) || Number(equip.fireRate) || 1);
      const range = Number(enemy.range) || Number(equip.range) || 1000;
      const value = Number(enemy.cost) || Number(equip.cost) || 10;
      const dist = Math.hypot((tf.x || 0) - center.x, (tf.y || 0) - center.y);
      const proximity = clamp(1 - dist / Math.max(1, range * 2.5), 0.05, 1);
      const ammoFactor = (perspective === 'umpire' ? (Number(enemy.ammo) > 0 || enemy.ammo === undefined) : true) ? 1 : 0.2;
      const threatScore = Math.round(clamp((firepower * 1.6 + value * 0.12) * (0.55 + proximity * 0.45) * confidence * ammoFactor, 0, 100));
      const taskBonus = this._objectiveTargetBonus(sim, side, enemy.id);
      threats.push({
        id: enemy.id,
        name: enemy.name || equip.name || enemy.id,
        side: enemy.side,
        equipmentType: enemy.equipmentType,
        x: Math.round(tf.x || 0),
        y: Math.round(tf.y || 0),
        confidence: +confidence.toFixed(2),
        staleSec: +age.toFixed(1),
        lastSeen: contact?.lastSeen ?? sim.time,
        threatScore: Math.min(100, threatScore + taskBonus),
        estimatedValue: value,
        weapon: { key: wp.key, name: wp.name, category: wp.category },
        factors: {
          firepower: +Number(firepower).toFixed(1),
          range,
          value,
          distance: Math.round(dist),
          proximity: +proximity.toFixed(2),
          confidence: +confidence.toFixed(2),
          staleSec: +age.toFixed(1),
          objectiveBonus: taskBonus,
          perspective: perspective === 'umpire' ? 'umpire' : 'side_estimate'
        },
        estimatedState: perspective === 'umpire' ? this._stateOf(sim, enemy) : 'unknown',
        estimatedHpRatio: perspective === 'umpire' ? +clamp(this._hp(sim, enemy) / Math.max(1, enemy.maxHp || 1), 0, 1).toFixed(2) : null
      });
      if (perspective === 'umpire') {
        const hp = this._hp(sim, enemy);
        const ratio = clamp(hp / Math.max(1, enemy.maxHp || 1), 0, 1);
        const eff = Number.isFinite(Number(enemy.effectiveness)) ? Number(enemy.effectiveness) : ratio;
        enemyPower += value * ratio * eff;
      } else {
        enemyPower += value * confidence * 0.85;
      }
    }
    threats.sort((a, b) => b.threatScore - a.threatScore);
    enemyPower = +enemyPower.toFixed(2);
    const forceRatio = enemyPower > 0 ? +(ownPower / enemyPower).toFixed(2)
      : (ownPower > 0 ? 9.99 : 1);
    const advantage = forceRatio > 1.25 ? 'own' : forceRatio < 0.8 ? 'enemy' : 'balanced';

    return {
      side,
      perspective,
      time: sim.time || 0,
      environment: sim.environment || { weather: 'clear', timeOfDay: 'day', visibilityModifier: 1, accuracyModifier: 1 },
      victory: sim.victory || { mode: 'annihilation' },
      own: {
        unitCount: ownUnits.length,
        aliveCount: ownAlive.length,
        totalHp: Math.round(ownHp),
        maxHp: Math.round(ownMaxHp),
        hpRatio: ownMaxHp > 0 ? +(ownHp / ownMaxHp).toFixed(3) : 0,
        totalValue: ownValue,
        effectivePower: ownPower,
        stateCounts,
        suppressedCount,
        ammo: {
          total: ownAmmo,
          max: ownAmmoMax,
          ratio: ownAmmoMax > 0 ? +(ownAmmo / ownAmmoMax).toFixed(3) : 0,
          lowUnits: lowAmmoUnits
        }
      },
      enemy: {
        knownCount: threats.length,
        estimatedPower: enemyPower,
        threats
      },
      forceRatio,
      advantage,
      lanchester: {
        ownPower,
        enemyPower,
        ratio: forceRatio,
        note: perspective === 'umpire'
          ? '基于公开 Lanchester 平方律概念的有效战力比启发式估算（非预测胜负结论）'
          : '基于本方探测接触与公开装备参数的启发式战力比（未探测单位不计入）'
      }
    };
  }

  static _objectiveTargetBonus(sim, side, targetId) {
    const victory = sim.victory;
    if (!victory || victory.mode !== 'objective' || !Array.isArray(victory.objectives)) return 0;
    let bonus = 0;
    for (const obj of victory.objectives) {
      if (obj.side !== side) continue;
      if ((obj.targetIds || []).includes(targetId)) bonus += 18;
    }
    return bonus;
  }
}

OperationalAssessment.STATE_KEYS = STATE_KEYS;
module.exports = OperationalAssessment;
