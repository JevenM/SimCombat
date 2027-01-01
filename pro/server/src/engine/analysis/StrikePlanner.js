/**
 * StrikePlanner - 打击筹划与武器-目标分配（WTA）
 * 复用 CombatResolver.preview() 计算期望效果，不另写命中/毁伤公式；
 * 使用 MIT 许可的 yalps 求解整数规划，失败/过小规模时回退确定性贪心。
 * 支持 economical（省弹，目标失能概率阈值）与 decisive（强杀伤，更高阈值/预算）两种模式。
 */
const { solve } = require('yalps');
const { getWeaponProfile } = require('../../data/equipment/WeaponProfiles');
const { getEquipment } = require('../../data/equipment/Database');

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

class StrikePlanner {
  static _tf(sim, entity) {
    return sim.world ? sim.world.getTransform(entity) : entity;
  }

  static _hp(sim, entity) {
    return sim._health ? sim._health(entity).hp : entity.hp;
  }

  static _findFiringPosition(sim, shooter, target, weapon, terrain) {
    if (!terrain || !terrain.isPassableFor) return null;
    if (weapon.category === 'indirect') return null;
    const shooterTf = this._tf(sim, shooter);
    const targetTf = this._tf(sim, target);
    const range = Number(shooter.range) || 1000;
    const currentDist = Math.hypot((targetTf.x || 0) - (shooterTf.x || 0), (targetTf.y || 0) - (shooterTf.y || 0));
    const canFireNow = currentDist <= range && terrain.hasLineOfSight(shooterTf.x, shooterTf.y, targetTf.x, targetTf.y, shooter.height || 2, target.height || 2);
    if (canFireNow) return null;
    const mobility = shooter.mobilityType || 'wheeled';
    let best = null;
    for (const ratio of [0.72, 0.85, 0.6]) {
      const r = range * ratio;
      for (let i = 0; i < 16; i++) {
        const ang = (i / 16) * Math.PI * 2;
        const x = clamp((targetTf.x || 0) + Math.cos(ang) * r, 50, 9950);
        const y = clamp((targetTf.y || 0) + Math.sin(ang) * r, 50, 9950);
        if (!terrain.isPassableFor(x, y, mobility)) continue;
        if (!terrain.hasLineOfSight(x, y, targetTf.x, targetTf.y, shooter.height || 2, target.height || 2)) continue;
        const cover = terrain.getTerrainParams ? (terrain.getTerrainParams(x, y).cover || 0) : 0;
        const travel = Math.hypot(x - (shooterTf.x || 0), y - (shooterTf.y || 0));
        const score = cover * 120 - Math.abs(ratio - 0.75) * 50 - travel * 0.01;
        if (!best || score > best.score) best = { x: Math.round(x), y: Math.round(y), cover: +cover.toFixed(2), score };
      }
      if (best) break;
    }
    return best ? { x: best.x, y: best.y, cover: best.cover } : null;
  }

  static _targetWeight(sim, side, target, perspective) {
    const equip = getEquipment(target.equipmentType) || {};
    const firepower = (Number(target.damage) || Number(equip.damage) || 10) * (Number(target.fireRate) || Number(equip.fireRate) || 1);
    const value = Number(target.cost) || Number(equip.cost) || 10;
    let weight = 1 + firepower * 0.015 + value * 0.004;
    const victory = sim.victory;
    if (victory?.mode === 'objective' && Array.isArray(victory.objectives)) {
      for (const obj of victory.objectives) {
        if (obj.side === side && (obj.targetIds || []).includes(target.id)) weight += 0.8;
      }
    }
    const state = target.damageState || (sim.resolver ? sim.resolver.deriveDamageState(target) : 'intact');
    if (state === 'disabled') weight *= 0.5;
    if (state === 'severe') weight *= 0.8;
    return +clamp(weight, 0.2, 6).toFixed(3);
  }

  /**
   * @param {Object} sim
   * @param {Object} options - { side, mode:'economical'|'decisive', ammoBudget, targetIds, shooterIds, perspective }
   */
  static plan(sim, options = {}) {
    const side = options.side === 'blue' ? 'blue' : 'red';
    const enemySide = side === 'red' ? 'blue' : 'red';
    const mode = options.mode === 'decisive' ? 'decisive' : 'economical';
    const perspective = options.perspective === 'umpire' ? 'umpire' : 'side';
    const targetProb = mode === 'decisive' ? 0.92 : 0.7;
    const ammoBudget = Number.isFinite(Number(options.ammoBudget)) && Number(options.ammoBudget) > 0
      ? Math.floor(Number(options.ammoBudget)) : null;

    const resolver = sim.resolver;
    const terrain = sim.terrain;
    const shooterFilter = Array.isArray(options.shooterIds) ? new Set(options.shooterIds.map(String)) : null;
    const targetFilter = Array.isArray(options.targetIds) ? new Set(options.targetIds.map(String)) : null;

    const shooters = (sim.entities || []).filter(e => {
      if (!e || e.side !== side) return false;
      if (this._hp(sim, e) <= 0) return false;
      if (e.ammo !== undefined && e.ammo <= 0) return false;
      if (shooterFilter && !shooterFilter.has(e.id)) return false;
      return true;
    });
    const intel = (sim.intel && sim.intel[side] instanceof Map) ? sim.intel[side] : new Map();
    const targets = (sim.entities || []).filter(e => {
      if (!e || e.side !== enemySide) return false;
      if (this._hp(sim, e) <= 0) return false;
      if (targetFilter && !targetFilter.has(e.id)) return false;
      if (perspective !== 'umpire' && !intel.has(e.id) && !shooters.some(s => (s.detectedContacts || []).some(c => c.id === e.id))) return false;
      return true;
    });

    const warnings = [];
    const pairs = [];
    for (const shooter of shooters) {
      const weapon = getWeaponProfile(shooter.equipmentType, shooter);
      const ammoMax = shooter.ammo !== undefined ? Number(shooter.ammo) : Number(weapon.ammo) || 0;
      if (ammoMax <= 0) continue;
      for (const target of targets) {
        const firingPos = this._findFiringPosition(sim, shooter, target, weapon, terrain);
        const targetHp = perspective === 'umpire'
          ? Math.max(1, this._hp(sim, target))
          : Math.max(1, Number(target.maxHp) || Number(getEquipment(target.equipmentType)?.maxHp) || 100);
        const preview = resolver.preview(shooter, target, {
          position: firingPos || undefined,
          weapon,
          targetProb,
          targetHp
        });
        if (!preview.inRange || !preview.hasLos || !Number.isFinite(preview.shotsToNeutralize)) continue;
        const shots = Math.min(ammoMax, Math.max(1, preview.shotsToNeutralize));
        if (shots <= 0) continue;
        const targetWeight = this._targetWeight(sim, side, target, perspective);
        const ammoPrice = mode === 'economical' ? 2.6 : 1.1;
        const profit = targetWeight * preview.expectedNeutralization * 100 - shots * ammoPrice;
        pairs.push({
          shooterId: shooter.id,
          shooterName: shooter.name,
          targetId: target.id,
          targetName: target.name,
          targetEquipmentType: target.equipmentType,
          targetWeight,
          weapon: preview.weapon,
          shots,
          ammoAvailable: ammoMax,
          hitProb: preview.hitProb,
          penetrationProb: preview.penetrationProb,
          expectedDamagePerShot: preview.expectedDamagePerShot,
          expectedDamage: +(shots * preview.expectedDamagePerShot).toFixed(1),
          expectedNeutralization: preview.expectedNeutralization,
          targetProb,
          recommendedPosition: firingPos ? { x: firingPos.x, y: firingPos.y, cover: firingPos.cover } : null,
          needsMove: !!firingPos,
          roe: shooter.roe || 'free',
          roeBlocked: (shooter.roe || 'free') === 'hold' && !shooter.aiOverride,
          reason: `${preview.weapon.name}：命中率 ${Math.round(preview.hitProb * 100)}%，穿甲概率 ${Math.round(preview.penetrationProb * 100)}%，预计 ${shots} 发达到 ${Math.round(targetProb * 100)}% 失能概率`,
          profit: +profit.toFixed(2),
          scoreDensity: +(profit / Math.max(1, shots)).toFixed(3),
          factors: preview
        });
      }
    }

    let solver = { engine: 'yalps', status: 'not_run', fallback: false };
    let chosen = [];
    const positivePairs = pairs.filter(p => p.profit > 0);
    if (positivePairs.length > 0) {
      try {
        const variables = {};
        const constraints = {
          ammo: { max: ammoBudget !== null ? ammoBudget : Math.max(1, shooters.reduce((s, e) => s + (Number(e.ammo ?? getWeaponProfile(e.equipmentType, e).ammo) || 0), 0)) }
        };
        const shooterIds = [...new Set(positivePairs.map(p => p.shooterId))];
        const targetIds = [...new Set(positivePairs.map(p => p.targetId))];
        for (const id of shooterIds) constraints[`shooter_${id}`] = { max: 1 };
        for (const id of targetIds) constraints[`target_${id}`] = { max: mode === 'decisive' ? 2 : 1 };
        positivePairs.forEach((p, idx) => {
          const name = `x${idx}`;
          constraints[`cap_${idx}`] = { max: 1 };
          variables[name] = {
            value: p.profit,
            ammo: p.shots,
            [`shooter_${p.shooterId}`]: 1,
            [`target_${p.targetId}`]: 1,
            [`cap_${idx}`]: 1
          };
        });
        const model = {
          direction: 'maximize',
          objective: 'value',
          constraints,
          variables,
          integers: true
        };
        const solution = solve(model);
        if (solution && solution.status === 'optimal' && Array.isArray(solution.variables)) {
          solver.status = solution.status;
          const selected = new Set();
          for (const [name, val] of solution.variables) {
            if (Number(val) > 0.5 && /^x\d+$/.test(name)) selected.add(Number(name.slice(1)));
          }
          chosen = [...selected].map(i => positivePairs[i]).filter(Boolean);
        } else {
          solver.status = solution?.status || 'failed';
          solver.fallback = true;
        }
      } catch (err) {
        solver.status = 'error';
        solver.fallback = true;
        solver.error = err.message;
      }
    }
    if (solver.fallback || chosen.length === 0) {
      // 确定性贪心回退：按单位弹药收益密度排序
      const sorted = [...positivePairs].sort((a, b) => b.scoreDensity - a.scoreDensity || (a.shooterId < b.shooterId ? -1 : 1));
      const usedShooter = new Set();
      const targetCount = new Map();
      let usedAmmo = 0;
      const budget = ammoBudget !== null ? ammoBudget : Infinity;
      for (const p of sorted) {
        if (usedShooter.has(p.shooterId)) continue;
        if (targetCount.get(p.targetId) >= (mode === 'decisive' ? 2 : 1)) continue;
        if (usedAmmo + p.shots > budget) continue;
        chosen.push(p);
        usedShooter.add(p.shooterId);
        targetCount.set(p.targetId, (targetCount.get(p.targetId) || 0) + 1);
        usedAmmo += p.shots;
      }
      if (solver.status === 'not_run') solver.status = 'greedy';
      else solver.fallback = true;
    }

    // 分组汇总（同目标多射手概率合成 1 - Π(1-p_i)）
    const targetGroups = new Map();
    for (const p of chosen) {
      if (!targetGroups.has(p.targetId)) {
        targetGroups.set(p.targetId, {
          targetId: p.targetId, targetName: p.targetName, targetEquipmentType: p.targetEquipmentType,
          targetWeight: p.targetWeight, assignments: [], totalShots: 0, combinedNeutralization: 0
        });
      }
      const g = targetGroups.get(p.targetId);
      g.assignments.push({
        shooterId: p.shooterId, shooterName: p.shooterName, weapon: p.weapon, shots: p.shots,
        expectedNeutralization: p.expectedNeutralization, expectedDamage: p.expectedDamage,
        recommendedPosition: p.recommendedPosition, needsMove: p.needsMove, reason: p.reason, roeBlocked: p.roeBlocked
      });
      g.totalShots += p.shots;
      g.combinedNeutralization = 1 - (1 - g.combinedNeutralization) * (1 - p.expectedNeutralization);
    }
    const groups = [...targetGroups.values()].map(g => ({
      ...g,
      combinedNeutralization: +g.combinedNeutralization.toFixed(3)
    }));

    const planId = `plan_${side}_${mode}_${Math.round((sim.time || 0) * 10)}_${chosen.length}`;
    const assignments = chosen.map(p => ({
      shooterId: p.shooterId,
      shooterName: p.shooterName,
      targetId: p.targetId,
      targetName: p.targetName,
      weapon: p.weapon,
      shots: p.shots,
      hitProb: p.hitProb,
      penetrationProb: p.penetrationProb,
      expectedDamage: p.expectedDamage,
      expectedNeutralization: p.expectedNeutralization,
      targetProb: p.targetProb,
      recommendedPosition: p.recommendedPosition,
      needsMove: p.needsMove,
      roe: p.roe,
      roeBlocked: p.roeBlocked,
      reason: p.reason,
      factors: p.factors
    }));

    if (assignments.some(a => a.roeBlocked)) warnings.push('部分单位当前为停火（hold）规则，应用方案将下发人工攻击目标（视为显式开火授权）');
    if (perspective === 'side' && targets.length === 0) warnings.push('当前本方没有可用的敌方接触情报，无法生成打击方案');
    if (assignments.length === 0) warnings.push('没有满足射程/视线/弹药/ROE 约束的射手-目标组合');

    const plan = {
      planId,
      side,
      perspective,
      mode,
      targetProb,
      ammoBudget,
      createdAt: sim.time || 0,
      environment: sim.environment || null,
      solver,
      assignments,
      targetGroups: groups,
      summary: {
        shooterCount: new Set(assignments.map(a => a.shooterId)).size,
        targetCount: groups.length,
        totalShots: assignments.reduce((s, a) => s + a.shots, 0),
        ammoBudget,
        averageExpectedNeutralization: groups.length ? +(groups.reduce((s, g) => s + g.combinedNeutralization, 0) / groups.length).toFixed(3) : 0,
        roeBlockedCount: assignments.filter(a => a.roeBlocked).length,
        needsMoveCount: assignments.filter(a => a.needsMove).length
      },
      warnings,
      explanation: mode === 'economical'
        ? '经济模式：以最小期望耗弹达到每个目标 70% 失能概率为目标，优先节省弹药、避免过度击杀'
        : '决胜模式：提高目标失能概率阈值到 92%，在弹药预算内允许集中火力、追求更强杀伤效果'
    };
    return plan;
  }
}

module.exports = StrikePlanner;
