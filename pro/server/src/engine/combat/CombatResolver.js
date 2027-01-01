/**
 * CombatResolver - 统一交战裁决唯一事实源
 * 直射、间瞄、空战航炮共用同一套命中/护甲穿透/克制/掩护/压制/环境/弹药消耗逻辑，
 * 所有中间因子均可在返回结果中审查；preview() 为纯函数，不消耗随机数与弹药，供筹划与 BDA 复用。
 */
const { getDamageModifier, isAirEntity } = require('../../data/equipment/Database');
const { getWeaponProfile } = require('../../data/equipment/WeaponProfiles');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

class CombatResolver {
  constructor(terrain, world = null, rng = null, options = {}) {
    this.terrain = terrain;
    this.world = world;
    this.rng = rng || { next: () => Math.random() };
    this.time = 0;
    this.environment = { weather: 'clear', timeOfDay: 'day', visibilityModifier: 1, accuracyModifier: 1 };
    this.getEntities = options.getEntities || null;
  }

  _rand() {
    return typeof this.rng?.next === 'function' ? this.rng.next() : Math.random();
  }

  _tf(entity) {
    return this.world ? this.world.getTransform(entity) : entity;
  }

  _hp(entity) {
    return this.world ? this.world.getHealth(entity) : entity;
  }

  setEnvironment(env = {}) {
    const weather = env.weather || 'clear';
    const timeOfDay = env.timeOfDay || 'day';
    const defaults = { clear: { v: 1, a: 1 }, rain: { v: 0.8, a: 0.9 }, fog: { v: 0.55, a: 0.8 }, snow: { v: 0.65, a: 0.85 } };
    const dayMod = { day: { v: 1, a: 1 }, dusk: { v: 0.85, a: 0.95 }, night: { v: 0.65, a: 0.9 } };
    const wm = defaults[weather] || defaults.clear;
    const dm = dayMod[timeOfDay] || dayMod.day;
    this.environment = {
      weather,
      timeOfDay,
      visibilityModifier: Number.isFinite(Number(env.visibilityModifier)) ? Number(env.visibilityModifier) : +(wm.v * dm.v).toFixed(2),
      accuracyModifier: Number.isFinite(Number(env.accuracyModifier)) ? Number(env.accuracyModifier) : +(wm.a * dm.a).toFixed(2)
    };
    return this.environment;
  }

  getWeapon(attacker, options = {}) {
    if (options.weapon) return options.weapon;
    if (attacker.weapon && typeof attacker.weapon === 'object') return attacker.weapon;
    return getWeaponProfile(attacker.equipmentType || attacker.type, attacker);
  }

  ensureAmmo(entity, weapon) {
    if (entity.ammo === undefined || entity.ammo === null) {
      entity.ammo = Number.isFinite(Number(weapon.ammo)) ? Number(weapon.ammo) : 30;
      entity.ammoMax = Math.max(entity.ammo, Number(weapon.ammo) || entity.ammo);
    }
    if (entity.ammoMax === undefined || entity.ammoMax === null) entity.ammoMax = entity.ammo;
    return entity.ammo;
  }

  /** 基于生命值/压制的轻量状态派生（intact/light/severe/disabled/destroyed） */
  deriveDamageState(entity) {
    const hp = this._healthSafe(entity);
    if (hp <= 0) return 'destroyed';
    const ratio = hp / Math.max(1, entity.maxHp || hp);
    if (ratio <= 0.18) return 'disabled';
    if (ratio <= 0.50) return 'severe';
    if (ratio <= 0.85) return 'light';
    return 'intact';
  }

  _healthSafe(entity) {
    if (!entity) return 0;
    if (this.world) {
      const h = this.world.getHealth(entity);
      return Number(h?.hp) || 0;
    }
    return Number(entity.hp) || 0;
  }

  deriveEffectiveness(entity) {
    const hp = this._healthSafe(entity);
    if (hp <= 0) return 0;
    const ratio = clamp(hp / Math.max(1, entity.maxHp || hp), 0, 1);
    const state = entity.damageState || this.deriveDamageState(entity);
    const stateFactor = state === 'disabled' ? 0.25 : state === 'severe' ? 0.55 : state === 'light' ? 0.82 : 1;
    const suppressionFactor = 1 - clamp(Number(entity.suppression) || 0, 0, 1) * 0.35;
    const ammoFactor = entity.ammo !== undefined && entity.ammo <= 0 ? 0.25 : 1;
    return +(ratio * stateFactor * suppressionFactor * ammoFactor).toFixed(3);
  }

  refreshCondition(entity) {
    if (!entity) return;
    const hp = this._healthSafe(entity);
    entity.suppression = clamp(Number(entity.suppression) || 0, 0, 1);
    entity.damageState = this.deriveDamageState(entity);
    entity.effectiveness = this.deriveEffectiveness(entity);
    if (hp <= 0) entity.status = 'destroyed';
  }

  /** 每个仿真步衰减压制并刷新状态 */
  updateCondition(entities, dt = 1) {
    if (!Array.isArray(entities)) return;
    for (const e of entities) {
      if (!e) continue;
      const s = Number(e.suppression) || 0;
      e.suppression = Math.max(0, s - 0.08 * dt);
      this.refreshCondition(e);
    }
  }

  /** ROE：free 自由开火；return 仅遭袭还击/人工指定；hold 禁止开火（人工显式攻击目标除外） */
  canEngage(attacker, target, options = {}) {
    if (!attacker || !target) return false;
    if (attacker.side && target.side && attacker.side === target.side) return false;
    if (this._healthSafe(attacker) <= 0 || this._healthSafe(target) <= 0) return false;
    if (options.ignoreRoe) return true;
    const manualTarget = attacker.attackTarget && (attacker.attackTarget === target || attacker.attackTarget.id === target.id) && attacker.aiOverride;
    if (manualTarget) return true;
    const roe = attacker.roe || 'free';
    if (roe === 'free') return true;
    if (roe === 'return') {
      return (Number(attacker.underFireUntil) || 0) > this.time;
    }
    return false;
  }

  computeFactors(attacker, target, options = {}) {
    const atkPos = options.position || this._tf(attacker);
    const tgtTf = this._tf(target);
    const weapon = options.weapon || this.getWeapon(attacker, options);
    const distance = Math.hypot((tgtTf.x || 0) - (atkPos.x || 0), (tgtTf.y || 0) - (atkPos.y || 0));
    const range = Math.max(1, Number(attacker.range) || 100);
    const inRange = distance <= range;
    const indirect = options.indirect ?? weapon.category === 'indirect';
    const hasLos = indirect ? true : (this.terrain?.hasLineOfSight
      ? this.terrain.hasLineOfSight(atkPos.x, atkPos.y, tgtTf.x, tgtTf.y, attacker.height || 2, target.height || 2)
      : true);
    const visFactor = (indirect || !this.terrain?.getVisibilityFactor)
      ? 1
      : (this.terrain.getVisibilityFactor(atkPos.x, atkPos.y, tgtTf.x, tgtTf.y) || 1);
    const targetTerrain = this.terrain?.getTerrainParams
      ? this.terrain.getTerrainParams(tgtTf.x, tgtTf.y)
      : { cover: 0 };
    const cover = clamp(Number(targetTerrain.cover) || 0, 0, 1);
    const rangeFactor = clamp(1 - (distance / range) * 0.5, 0.3, 1);
    const evasionFactor = 1 - clamp(Number(target.evasion) || 0, 0, 0.95);
    const airFactor = isAirEntity(target) ? 0.7 : 1;
    const suppressionFactor = 1 - clamp(Number(attacker.suppression) || 0, 0, 1) * 0.35;
    const coverHitFactor = 1 - cover * 0.5;
    const env = this.environment || { visibilityModifier: 1, accuracyModifier: 1 };
    const visibilityFactor = clamp(Number(env.visibilityModifier) || 1, 0.35, 1.5);
    const accuracyModifier = clamp(Number(env.accuracyModifier) || 1, 0.35, 1.5);
    const baseAccuracy = Number(attacker.accuracy ?? 0.7);
    const hitProb = clamp(
      baseAccuracy * rangeFactor * visFactor * evasionFactor * coverHitFactor * airFactor *
      suppressionFactor * visibilityFactor * accuracyModifier,
      0.01, 0.98
    );

    const weaponPen = Number.isFinite(Number(weapon.penetration)) ? Number(weapon.penetration) : 0.5;
    const targetArmor = clamp(Number(target.armor) || 0, 0, 1);
    const bypassArmor = !!(weapon.bypassArmor || weapon.category === 'indirect');
    const penetrationProb = bypassArmor
      ? 1
      : clamp(weaponPen - targetArmor * 0.55 + 0.35, 0.05, 0.95);
    const counterMod = getDamageModifier(attacker.equipmentType || attacker.type, target.equipmentType || target.type) || 1;
    const baseDamage = Number(attacker.damage ?? weapon.damage ?? 10);
    const coverDamageFactor = 1 - cover * 0.2;
    const avgDamageRoll = 1.0; // 伤害随机 0.8~1.2，期望 1.0
    const expectedDamage = hitProb * (bypassArmor ? 1 : penetrationProb) * baseDamage * counterMod * coverDamageFactor * avgDamageRoll;

    return {
      distance: Math.round(distance * 10) / 10,
      range,
      inRange,
      hasLos: !!hasLos,
      indirect,
      weaponKey: weapon.key,
      baseAccuracy,
      rangeFactor: +rangeFactor.toFixed(3),
      visFactor: +visFactor.toFixed(3),
      evasionFactor: +evasionFactor.toFixed(3),
      cover,
      coverHitFactor: +coverHitFactor.toFixed(3),
      coverDamageFactor: +coverDamageFactor.toFixed(3),
      airFactor,
      suppressionFactor: +suppressionFactor.toFixed(3),
      visibilityFactor: +visibilityFactor.toFixed(3),
      accuracyModifier: +accuracyModifier.toFixed(3),
      hitProb: +hitProb.toFixed(4),
      weaponPenetration: weaponPen,
      armor: targetArmor,
      bypassArmor,
      penetrationProb: +penetrationProb.toFixed(4),
      counterMod: +counterMod.toFixed(2),
      baseDamage,
      expectedDamage: +expectedDamage.toFixed(2)
    };
  }

  /**
   * 纯函数预览（不消耗随机/弹药/冷却）：供评估、筹划与 UI 解释使用
   * @param {Object} options - { position, weapon, targetProb, targetHp }
   */
  preview(attacker, target, options = {}) {
    const weapon = options.weapon || this.getWeapon(attacker, options);
    const factors = this.computeFactors(attacker, target, { ...options, weapon });
    const ammo = attacker.ammo !== undefined && attacker.ammo !== null
      ? Number(attacker.ammo)
      : Number(weapon.ammo) || 30;
    const targetHp = Number.isFinite(Number(options.targetHp))
      ? Number(options.targetHp)
      : Math.max(0, this._healthSafe(target) || Number(target.maxHp) || 1);
    const pEffective = factors.hitProb * (factors.bypassArmor ? 1 : factors.penetrationProb);
    const avgDamage = factors.baseDamage * factors.counterMod * (factors.indirect ? 0.85 : 1);
    const expectedDamagePerShot = pEffective * avgDamage;
    const targetProb = clamp(Number(options.targetProb) || 0.7, 0.05, 0.99);
    const hpNeed = Math.max(1, targetHp);
    const pShotNeutral = clamp(pEffective * clamp(avgDamage / hpNeed, 0.08, 1), 0.005, 0.98);
    let shotsToNeutralize = Infinity;
    let expectedNeutralization = 0;
    if (ammo > 0 && pEffective > 0 && factors.inRange && factors.hasLos) {
      shotsToNeutralize = pShotNeutral >= targetProb
        ? 1
        : Math.max(1, Math.ceil(Math.log(1 - targetProb) / Math.log(1 - pShotNeutral)));
      shotsToNeutralize = Math.min(shotsToNeutralize, Math.max(1, ammo));
      expectedNeutralization = 1 - Math.pow(1 - pShotNeutral, shotsToNeutralize);
    }
    return {
      ...factors,
      ammo,
      targetHp: hpNeed,
      pEffective: +pEffective.toFixed(4),
      avgDamage: +avgDamage.toFixed(2),
      expectedDamagePerShot: +expectedDamagePerShot.toFixed(2),
      targetProb,
      shotsToNeutralize,
      expectedAmmo: Number.isFinite(shotsToNeutralize) ? shotsToNeutralize : null,
      expectedNeutralization: +expectedNeutralization.toFixed(3),
      weapon: {
        key: weapon.key, name: weapon.name, category: weapon.category,
        ammo: weapon.ammo, penetration: weapon.penetration,
        blastRadius: weapon.blastRadius || 0, cepRatio: weapon.cepRatio || 0.04
      }
    };
  }

  /** 应用伤害并同步 Health 组件/状态/压制 */
  applyDamage(target, damage, context = {}) {
    const hp = this._healthSafe(target);
    const before = { hp, maxHp: target.maxHp || hp, state: this.deriveDamageState(target), status: target.status };
    const dmg = Math.max(0, Number(damage) || 0);
    let afterHp = hp;
    if (dmg > 0) {
      afterHp = Math.max(0, hp - dmg);
      if (this.world && target.id && this.world.getHealth) {
        const h = this.world.getHealth(target);
        if (h) h.hp = afterHp;
      }
      target.hp = afterHp;
    }
    if (context.attacker) {
      target.underFireUntil = Math.max(Number(target.underFireUntil) || 0, (this.time || 0) + 6);
      target.lastAttackerSide = context.attacker.side;
    }
    target.suppression = clamp((Number(target.suppression) || 0) + (context.hit === false ? 0.1 : 0.32), 0, 1);
    this.refreshCondition(target);
    const after = { hp: afterHp, state: target.damageState, status: target.status, effectiveness: target.effectiveness };
    return { damage: dmg, before, after };
  }

  _consumeAmmo(attacker, weapon) {
    const ammo = this.ensureAmmo(attacker, weapon);
    if (ammo <= 0) return null;
    const before = ammo;
    attacker.ammo = ammo - 1;
    return { before, after: attacker.ammo };
  }

  resolveDirectFire(attacker, target, dt = 1, options = {}) {
    if (!attacker || !target) return null;
    const atkHp = this._healthSafe(attacker);
    const tgtHp = this._healthSafe(target);
    if (tgtHp <= 0 || atkHp <= 0) return null;
    if (Number(attacker.fireCooldown) > 0) {
      attacker.fireCooldown = Number(attacker.fireCooldown) - dt;
      return null;
    }
    if (!this.canEngage(attacker, target, options)) return null;
    const weapon = this.getWeapon(attacker, options);
    const factors = this.computeFactors(attacker, target, { ...options, weapon });
    if (!factors.inRange || !factors.hasLos) return null;
    const ammo = this._consumeAmmo(attacker, weapon);
    if (!ammo) {
      attacker.status = 'out_of_ammo';
      return null;
    }
    attacker.fireCooldown = 1 / Math.max(0.01, Number(attacker.fireRate) || 1);

    const hitRoll = this._rand();
    const hit = hitRoll < factors.hitProb;
    const penRoll = this._rand();
    const penetrated = factors.bypassArmor ? true : penRoll < factors.penetrationProb;
    const dmgRoll = this._rand();
    let damage = 0;
    const targetStateBefore = this.deriveDamageState(target);
    if (hit && penetrated) {
      damage = factors.baseDamage * (0.8 + dmgRoll * 0.4) * factors.counterMod * factors.coverDamageFactor;
      if (factors.indirect) damage *= 0.85;
    }
    const applied = this.applyDamage(target, damage, { attacker, weapon, hit, penetrated });
    const result = {
      time: Date.now(),
      stepTime: this.time,
      type: 'direct',
      attacker: attacker.id,
      target: target.id,
      attackerSide: attacker.side,
      targetSide: target.side,
      distance: factors.distance,
      weapon: weapon.key,
      weaponName: weapon.name,
      hit,
      damage,
      penetrated,
      hitProb: factors.hitProb,
      penetrationProb: factors.penetrationProb,
      roll: +hitRoll.toFixed(4),
      penetrationRoll: +penRoll.toFixed(4),
      damageRoll: +dmgRoll.toFixed(4),
      ammoBefore: ammo.before,
      ammoAfter: ammo.after,
      targetStateBefore,
      targetStateAfter: applied.after.state,
      targetStateBeforeLabel: targetStateBefore,
      suppressed: true,
      factors
    };
    return result;
  }

  resolveIndirectFire(attacker, targetPos, dt = 1, entities = null, options = {}) {
    if (!attacker || !targetPos) return null;
    const atkHp = this._healthSafe(attacker);
    if (atkHp <= 0) return null;
    const weapon = this.getWeapon(attacker, options);
    if (!attacker.indirect && weapon.category !== 'indirect') return null;
    if (Number(attacker.fireCooldown) > 0) {
      attacker.fireCooldown = Number(attacker.fireCooldown) - dt;
      return null;
    }
    if ((attacker.roe || 'free') === 'hold' && !attacker.aiOverride && !options.ignoreRoe) return null;
    const atkTf = this._tf(attacker);
    const dist = Math.hypot((targetPos.x || 0) - (atkTf.x || 0), (targetPos.y || 0) - (atkTf.y || 0));
    if (dist > (Number(attacker.range) || 100)) return null;
    const ammo = this._consumeAmmo(attacker, weapon);
    if (!ammo) {
      attacker.status = 'out_of_ammo';
      return null;
    }
    attacker.fireCooldown = 1 / Math.max(0.01, Number(attacker.fireRate) || 0.1);

    const cep = Math.max(10, dist * (Number(weapon.cepRatio) || 0.04));
    const angle = this._rand() * Math.PI * 2;
    const radius = Math.sqrt(this._rand()) * cep;
    const hitPos = {
      x: targetPos.x + Math.cos(angle) * radius,
      y: targetPos.y + Math.sin(angle) * radius
    };
    const blastRadius = Math.max(15, Number(weapon.blastRadius) || 60);
    const list = Array.isArray(entities) ? entities : (this.getEntities ? this.getEntities() || [] : []);
    const hits = [];
    const env = this.environment || { accuracyModifier: 1 };
    for (const ent of list) {
      if (!ent || ent.id === attacker.id || this._healthSafe(ent) <= 0) continue;
      if (ent.side === attacker.side) continue;
      const tf = this._tf(ent);
      const d = Math.hypot((tf.x || 0) - hitPos.x, (tf.y || 0) - hitPos.y);
      if (d > blastRadius) continue;
      const falloff = 1 - (d / blastRadius) * 0.65;
      const pBase = clamp((Number(attacker.accuracy) ?? 0.7) * falloff * (Number(env.accuracyModifier) || 1), 0.05, 0.95);
      const hitRoll = this._rand();
      const hit = hitRoll < pBase;
      const targetTerrain = this.terrain?.getTerrainParams ? this.terrain.getTerrainParams(tf.x, tf.y) : { cover: 0 };
      const coverDamageFactor = 1 - clamp(Number(targetTerrain.cover) || 0, 0, 1) * 0.25;
      const counterMod = getDamageModifier(attacker.equipmentType || attacker.type, ent.equipmentType || ent.type) || 1;
      let damage = 0;
      const before = this.deriveDamageState(ent);
      if (hit) {
        const dmgRoll = this._rand();
        damage = Number(attacker.damage ?? weapon.damage ?? 100) * falloff * (0.8 + dmgRoll * 0.4) * counterMod * coverDamageFactor;
      } else {
        ent.suppression = clamp((Number(ent.suppression) || 0) + 0.18 * falloff, 0, 1);
        ent.underFireUntil = Math.max(Number(ent.underFireUntil) || 0, (this.time || 0) + 5);
      }
      const applied = hit ? this.applyDamage(ent, damage, { attacker, weapon, hit: true, penetrated: true }) : null;
      if (applied) this.refreshCondition(ent);
      hits.push({
        targetId: ent.id,
        targetName: ent.name,
        targetSide: ent.side,
        x: tf.x,
        y: tf.y,
        distanceFromImpact: Math.round(d * 10) / 10,
        hit,
        damage,
        penetrated: hit,
        hitProb: +pBase.toFixed(4),
        roll: +hitRoll.toFixed(4),
        targetStateBefore: before,
        targetStateAfter: ent.damageState || this.deriveDamageState(ent)
      });
    }
    return {
      time: Date.now(),
      stepTime: this.time,
      type: 'indirect',
      attacker: attacker.id,
      attackerSide: attacker.side,
      targetPos: { x: targetPos.x, y: targetPos.y },
      hitPos,
      weapon: weapon.key,
      weaponName: weapon.name,
      distance: Math.round(dist),
      cep: Math.round(cep),
      blastRadius,
      hitProb: 0.9,
      hit: hits.some(h => h.hit),
      damage: hits.reduce((s, h) => s + (h.damage || 0), 0),
      penetrated: hits.some(h => h.hit),
      hits,
      ammoBefore: ammo.before,
      ammoAfter: ammo.after
    };
  }

  resolveCannon(attacker, target, damageScale = 1) {
    if (!attacker || !target) return null;
    const atkHp = this._healthSafe(attacker);
    const tgtHp = this._healthSafe(target);
    if (tgtHp <= 0 || atkHp <= 0) return null;
    const spec = attacker.airCombat?.cannon || { range: 1000, coneDeg: 10, damage: attacker.damage || 60, fireRate: attacker.fireRate || 5, accuracy: attacker.accuracy || 0.7 };
    if (Number(attacker.fireCooldown) > 0) return null;
    const atkTf = this._tf(attacker);
    const tgtTf = this._tf(target);
    const dist = Math.hypot((tgtTf.x || 0) - (atkTf.x || 0), (tgtTf.y || 0) - (atkTf.y || 0));
    if (dist > spec.range) return null;
    const bearing = Math.atan2((tgtTf.y || 0) - (atkTf.y || 0), (tgtTf.x || 0) - (atkTf.x || 0)) * 180 / Math.PI;
    const diff = ((atkTf.heading - bearing + 540) % 360) - 180;
    const ataDeg = Math.abs(diff);
    if (ataDeg > spec.coneDeg) return null;
    const altGap = Math.abs((tgtTf.z || 0) - (atkTf.z || 0));
    if (altGap > 1200) return null;
    const weapon = this.getWeapon(attacker);
    const ammoCheck = this._consumeAmmo(attacker, weapon);
    if (!ammoCheck) return null;
    attacker.fireCooldown = 1 / Math.max(0.1, Number(spec.fireRate) || 5);
    const rangeFactor = Math.max(0.2, 1 - (dist / spec.range) * 0.55);
    const angleFactor = Math.max(0.1, 1 - (ataDeg / spec.coneDeg) * 0.7);
    const evasionFactor = 1 - (Number(target.evasion) || 0) * 0.5;
    const maneuverFactor = target.status === 'evading' ? 0.55 : 1;
    const suppressionFactor = 1 - clamp(Number(attacker.suppression) || 0, 0, 1) * 0.35;
    const envAcc = clamp(Number(this.environment?.accuracyModifier) || 1, 0.35, 1.5);
    const hitProb = clamp(
      (spec.accuracy || 0.7) * rangeFactor * angleFactor * evasionFactor * maneuverFactor * suppressionFactor * envAcc,
      0.02, 0.95
    );
    const hitRoll = this._rand();
    const hit = hitRoll < hitProb;
    let damage = 0;
    const before = this.deriveDamageState(target);
    if (hit) {
      const dmgRoll = this._rand();
      damage = spec.damage * damageScale * (0.8 + dmgRoll * 0.4);
      if (this._rand() < 0.12) damage *= 1.8;
      this.applyDamage(target, damage, { attacker, weapon, hit: true, penetrated: true });
    } else {
      target.suppression = clamp((Number(target.suppression) || 0) + 0.1, 0, 1);
    }
    return {
      time: Date.now(),
      type: 'cannon',
      attacker: attacker.id,
      target: target.id,
      attackerSide: attacker.side,
      targetSide: target.side,
      distance: Math.round(dist),
      ataDeg: Math.round(ataDeg * 10) / 10,
      weapon: weapon.key,
      weaponName: weapon.name,
      hit,
      damage,
      hitProb: Math.round(hitProb * 1000) / 1000,
      roll: +hitRoll.toFixed(4),
      ammoBefore: ammoCheck.before,
      ammoAfter: ammoCheck.after,
      targetStateBefore: before,
      targetStateAfter: this.deriveDamageState(target)
    };
  }
}

module.exports = CombatResolver;
