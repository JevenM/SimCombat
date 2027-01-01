/**
 * BdaAssessor - 战后毁伤评估（Battle Damage Assessment）
 * 事件驱动维护目标级证据链，使用离散贝叶斯后验区分
 * intact/light/severe/disabled/destroyed 并给出置信度；
 * 支持红/蓝方视角（仅使用本方观测，不泄露未观测信息）与裁判全知视角。
 */
const STATES = ['intact', 'light', 'severe', 'disabled', 'destroyed'];
const STATE_LABELS = { intact: '完好', light: '轻度毁伤', severe: '重度毁伤', disabled: '失能', destroyed: '已摧毁', unknown: '未确认' };
const STATE_EFF = { intact: 1, light: 0.82, severe: 0.55, disabled: 0.25, destroyed: 0 };
const MEAN_DAMAGE_RATIO = { intact: 0.08, light: 0.32, severe: 0.62, disabled: 0.85, destroyed: 0.98 };

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

class BdaAssessor {
  constructor() {
    this.reset();
  }

  reset(sim = null) {
    this.targets = new Map();
    this.evidence = new Map();
    this.seenKeys = new Set();
    this.lastObserved = new Map();
    this.seq = 0;
    this.simTime = 0;
    if (sim) this.captureInitial(sim);
  }

  _hp(sim, e) {
    return sim._health ? sim._health(e).hp : e.hp;
  }

  captureInitial(sim) {
    this.reset();
    this.simTime = sim.time || 0;
    for (const e of sim.entities || []) this._ensureTarget(e, sim);
  }

  _ensureTarget(entity, sim = null) {
    if (!entity || !entity.id) return null;
    if (!this.targets.has(entity.id)) {
      const hp = sim ? this._hp(sim, entity) : (entity.hp ?? entity.maxHp ?? 1);
      const state = entity.damageState || (hp <= 0 ? 'destroyed' : 'intact');
      this.targets.set(entity.id, {
        id: entity.id,
        name: entity.name || entity.id,
        side: entity.side,
        equipmentType: entity.equipmentType,
        x: Math.round(entity.x || 0),
        y: Math.round(entity.y || 0),
        maxHp: Math.max(1, Number(entity.maxHp) || Number(hp) || 1),
        initialHp: Math.max(0, Number(hp) || 0),
        initialState: state,
        value: Number(entity.cost) || 10,
        firstSeen: this.simTime
      });
    }
    return this.targets.get(entity.id);
  }

  _addEvidence(targetId, entry) {
    if (!this.evidence.has(targetId)) this.evidence.set(targetId, []);
    this.evidence.get(targetId).push(entry);
  }

  _addEventEvidence(sim, event, key) {
    const attackerId = event.attacker || event.killer;
    const attackerEntity = (sim.entities || []).find(e => e.id === attackerId);
    const targetEntity = (sim.entities || []).find(e => e.id === (event.target || event.victim));
    const targetId = event.target || event.victim;
    if (!targetEntity && !event.victim) return;
    const target = targetEntity ? this._ensureTarget(targetEntity, sim) : this.targets.get(targetId);
    if (!target) return;
    const attackerSide = event.attackerSide || event.killerSide || attackerEntity?.side;
    const type = event.type || 'direct_fire';
    const isKill = type === 'kill';
    const hit = event.hit !== false;
    const kind = isKill ? 'kill' : (hit ? 'hit' : 'miss');
    if (event.type === 'flare' || event.type === 'missile_expired' || event.type === 'missile_launch') return;
    if (!isKill && event.damage === 0 && event.hit === undefined && !event.attacker) return;

    const intel = sim.intel || {};
    const observers = {};
    for (const side of ['red', 'blue']) {
      let rel = 0;
      if (targetEntity && targetEntity.side === side) rel = 1;
      else if (side === attackerSide) {
        const indirect = type === 'indirect_fire' || type === 'indirect';
        if (!indirect) rel = 0.9;
        else if (intel[side]?.has?.(targetId) || (sim.entities || []).some(e => e.side === side && (e.detectedContacts || []).some(c => c.id === targetId))) rel = 0.75;
      } else if (intel[side]?.has?.(targetId)) {
        rel = 0.55;
      }
      if (rel > 0) observers[side] = rel;
    }
    const maxHp = Math.max(1, target.maxHp || targetEntity?.maxHp || 1);
    const damage = Number(event.damage) || 0;
    const damageRatio = isKill ? 1 : clamp(damage / maxHp, 0, 1);
    const entry = {
      id: ++this.seq,
      kind,
      time: event.time ?? sim.time ?? 0,
      step: Number.isFinite(Number(event.step)) ? Number(event.step) : (sim.stepCount || 0),
      eventKey: key,
      attackerId: attackerId || null,
      attackerSide: attackerSide || null,
      targetId,
      targetSide: target.side,
      weapon: event.weapon || null,
      weaponName: event.weaponName || null,
      hit,
      penetrated: event.penetrated,
      damage,
      damageRatio: +damageRatio.toFixed(3),
      ammoBefore: event.ammoBefore,
      ammoAfter: event.ammoAfter,
      targetStateBefore: event.targetStateBefore,
      targetStateAfter: event.targetStateAfter,
      observers,
      summary: isKill
        ? `${attackerSide === 'red' ? '红方' : attackerSide === 'blue' ? '蓝方' : ''}击杀 ${target.name}`
        : `${attackerSide === 'red' ? '红方' : attackerSide === 'blue' ? '蓝方' : ''}${event.weaponName || event.weapon || '火力'}${hit ? '命中' : '未命中'} ${target.name}${hit && damage > 0 ? `（伤害 ${Math.round(damage)}）` : ''}`
    };
    this._addEvidence(targetId, entry);
  }

  observeStep(sim, events = []) {
    this.simTime = sim.time || 0;
    for (const e of sim.entities || []) this._ensureTarget(e, sim);
    (events || []).forEach((event, idx) => {
      if (!event) return;
      const key = `${sim.stepCount}:${idx}:${event.attacker || event.killer || ''}:${event.target || event.victim || ''}:${event.type || ''}`;
      if (this.seenKeys.has(key)) return;
      this.seenKeys.add(key);
      this._addEventEvidence(sim, event, key);
    });
    // 观测证据：仅当目标实际状态变化时记录，避免每步重复叠加
    for (const entity of sim.entities || []) {
      const id = entity.id;
      const target = this._ensureTarget(entity, sim);
      if (!target) continue;
      const actualState = entity.damageState || (sim.resolver ? sim.resolver.deriveDamageState(entity) : (this._hp(sim, entity) <= 0 ? 'destroyed' : 'intact'));
      target.currentX = Math.round(entity.x || 0);
      target.currentY = Math.round(entity.y || 0);
      target.currentActualState = actualState;
      for (const side of ['red', 'blue']) {
        let reliability = 0;
        if (entity.side === side) reliability = 1;
        else {
          const detected = (sim.intel && sim.intel[side]?.has?.(id)) ||
            (sim.entities || []).some(e => e.side === side && (e.detectedContacts || []).some(c => c.id === id));
          if (detected) reliability = 0.82;
        }
        if (reliability <= 0) continue;
        const obsKey = `${id}:${side}`;
        const prev = this.lastObserved.get(obsKey);
        if (prev !== actualState) {
          this.lastObserved.set(obsKey, actualState);
          this._addEvidence(id, {
            id: ++this.seq,
            kind: 'observation',
            time: sim.time ?? 0,
            step: sim.stepCount || 0,
            targetId: id,
            targetSide: entity.side,
            observedState: actualState,
            reliability,
            observers: { [side]: reliability },
            summary: `${side === 'red' ? '红方' : '蓝方'}观测确认 ${target.name}：${STATE_LABELS[actualState] || actualState}`
          });
        }
      }
    }
  }

  _prior() {
    return { intact: 0.7, light: 0.12, severe: 0.08, disabled: 0.05, destroyed: 0.05 };
  }

  _applyEvidence(posterior, evidence) {
    const next = {};
    if (evidence.kind === 'observation') {
      const r = clamp(Number(evidence.reliability) || 0.7, 0.05, 1);
      for (const s of STATES) {
        const like = s === evidence.observedState
          ? (0.15 + 0.85 * r)
          : ((1 - r) * 0.24 + 0.02);
        next[s] = posterior[s] * like;
      }
    } else {
      const observed = Number(evidence.damageRatio) || 0;
      const confidence = evidence.kind === 'kill' ? 0.95 : (evidence.kind === 'miss' ? 0.45 : 0.85);
      const sigma = evidence.kind === 'kill' ? 0.12 : 0.27;
      for (const s of STATES) {
        const mean = s === 'destroyed' ? 0.98 : MEAN_DAMAGE_RATIO[s];
        let like = Math.exp(-Math.pow(observed - mean, 2) / (2 * sigma * sigma));
        if (evidence.kind === 'miss') like = 1 - 0.35 * like;
        next[s] = posterior[s] * Math.max(0.005, like * confidence + (1 - confidence) * 0.2);
      }
    }
    const sum = STATES.reduce((s, k) => s + (next[k] || 0), 0) || 1;
    for (const s of STATES) next[s] = +(next[s] / sum).toFixed(4);
    return next;
  }

  _filterEvidence(targetId, side, perspective) {
    const list = this.evidence.get(targetId) || [];
    if (perspective === 'umpire') return list;
    return list.filter(ev => {
      if (ev.observers && Number(ev.observers[side]) > 0) return true;
      if (ev.targetSide === side && ev.kind === 'observation') return true;
      return false;
    });
  }

  _posteriorFor(targetId, side, perspective) {
    const list = this._filterEvidence(targetId, side, perspective);
    let p = this._prior();
    for (const ev of list) p = this._applyEvidence(p, ev);
    return { posterior: p, evidence: list };
  }

  _aggregateEfficiency(sim) {
    const s = sim.stats || {};
    const build = (prefix) => {
      const shots = Number(s[`${prefix}Shots`]) || 0;
      const hits = Number(s[`${prefix}Hits`]) || 0;
      const ammoUsed = Number(s[`${prefix}AmmoUsed`]) || 0;
      const damage = Number(s[prefix === 'red' ? 'redDamage' : 'blueDamage']) || 0;
      const kills = Number(s[`${prefix}Kills`]) || 0;
      return {
        shots, hits, ammoUsed, damage: Math.round(damage), kills,
        hitRate: shots > 0 ? +(hits / shots).toFixed(3) : 0,
        ammoPerKill: kills > 0 ? +(ammoUsed / kills).toFixed(2) : null,
        damagePerAmmo: ammoUsed > 0 ? +(damage / ammoUsed).toFixed(2) : 0
      };
    };
    return { red: build('red'), blue: build('blue') };
  }

  getReport(sim, options = {}) {
    const perspective = options.perspective === 'umpire' ? 'umpire' : 'side';
    const side = options.side === 'blue' ? 'blue' : 'red';
    const enemySide = side === 'red' ? 'blue' : 'red';
    const intel = (sim.intel && sim.intel[side] instanceof Map) ? sim.intel[side] : new Map();

    const knownIds = new Set();
    for (const target of this.targets.values()) {
      if (perspective === 'umpire') { knownIds.add(target.id); continue; }
      if (target.side === side) { knownIds.add(target.id); continue; }
      if (intel.has(target.id)) { knownIds.add(target.id); continue; }
      const evs = this.evidence.get(target.id) || [];
      if (evs.some(ev => ev.observers && Number(ev.observers[side]) > 0)) knownIds.add(target.id);
    }

    const targetsOut = [];
    const allEvidenceForTimeline = [];
    for (const id of knownIds) {
      const target = this.targets.get(id);
      if (!target) continue;
      const entity = (sim.entities || []).find(e => e.id === id);
      const { posterior, evidence } = this._posteriorFor(id, side, perspective);
      const actualState = entity
        ? (entity.damageState || (sim.resolver ? sim.resolver.deriveDamageState(entity) : 'intact'))
        : (target.currentActualState || 'destroyed');
      let state = STATES.reduce((a, b) => (posterior[a] >= posterior[b] ? a : b), 'intact');
      let confidence = posterior[state];
      if (perspective === 'umpire') {
        state = actualState;
        confidence = 1;
      } else if (target.side === side && entity) {
        state = actualState;
        confidence = 1;
      }
      const lastEv = evidence[evidence.length - 1];
      const lastObservedAt = lastEv ? lastEv.time : null;
      const stale = lastObservedAt !== null ? Math.max(0, (sim.time || 0) - lastObservedAt) : null;
      const unconfirmed = perspective !== 'umpire' && target.side !== side && (confidence < 0.65 || lastObservedAt === null || (stale !== null && stale > 25 && state !== 'destroyed'));
      const operationalProb = STATES.reduce((sum, k) => sum + posterior[k] * (
        k === 'intact' ? 1 : k === 'light' ? 0.8 : k === 'severe' ? 0.45 : k === 'disabled' ? 0.15 : 0
      ), 0);
      const functionalEffectiveness = STATES.reduce((sum, k) => sum + posterior[k] * STATE_EFF[k], 0);

      let recommendation = 'hold';
      let recommendationReason = '';
      const avgDamage = Math.max(10, Number(target.maxHp) * 0.25);
      if (target.side === side) {
        recommendation = 'own_force';
        recommendationReason = '本方单位：精确战损状态已知';
      } else if (perspective === 'umpire') {
        if (actualState === 'destroyed') { recommendation = 'confirmed_destroyed'; recommendationReason = '裁判视角确认目标已摧毁，停止打击'; }
        else if (operationalProb > 0.35) { recommendation = 'restrike'; recommendationReason = '目标仍具作战能力，建议继续打击或转交后续火力'; }
        else { recommendation = 'monitor'; recommendationReason = '目标基本失去作战能力，可监视/转移火力'; }
      } else if (unconfirmed) {
        recommendation = operationalProb > 0.35 ? 'recon_or_restrike' : 'recon';
        recommendationReason = '目标状态置信度不足（未持续观测），建议先侦察确认再决定是否补充打击';
      } else if (state === 'destroyed' || operationalProb < 0.2) {
        recommendation = 'hold';
        recommendationReason = '目标已确认失去作战能力，停止消耗弹药';
      } else {
        recommendation = 'restrike';
        recommendationReason = '目标仍可能具备作战能力，建议补充打击';
      }
      const recommendedShots = /restrike/.test(recommendation)
        ? Math.max(1, Math.ceil((operationalProb * Math.max(1, target.maxHp)) / avgDamage))
        : 0;

      const evidenceOut = evidence.map(ev => ({
        id: ev.id,
        time: ev.time,
        step: ev.step,
        kind: ev.kind,
        attackerId: ev.attackerId || null,
        attackerSide: ev.attackerSide || null,
        weapon: ev.weapon || null,
        weaponName: ev.weaponName || null,
        hit: ev.hit,
        penetrated: ev.penetrated,
        damage: (perspective === 'umpire' || target.side === side) ? ev.damage : undefined,
        damageRatio: perspective === 'umpire' ? ev.damageRatio : undefined,
        ammoBefore: ev.ammoBefore,
        ammoAfter: ev.ammoAfter,
        observedState: ev.observedState || null,
        reliability: ev.reliability ?? (ev.observers ? Math.max(...Object.values(ev.observers)) : null),
        summary: ev.summary
      }));

      targetsOut.push({
        id: target.id,
        name: target.name,
        side: target.side,
        sideRelation: target.side === side ? 'own' : 'enemy',
        equipmentType: target.equipmentType,
        x: entity ? Math.round(entity.x) : target.currentX ?? target.x,
        y: entity ? Math.round(entity.y) : target.currentY ?? target.y,
        displayState: perspective === 'side' && unconfirmed ? 'unknown' : state,
        actualState: perspective === 'umpire' ? actualState : undefined,
        stateLabel: perspective === 'side' && unconfirmed ? STATE_LABELS.unknown : (STATE_LABELS[state] || state),
        confidence: +confidence.toFixed(3),
        unconfirmed,
        posterior,
        physicalDamage: state,
        functionalEffectiveness: +(functionalEffectiveness * 100).toFixed(0),
        operationalProb: +operationalProb.toFixed(3),
        initialState: target.initialState,
        initialHp: target.initialHp,
        maxHp: target.maxHp,
        lastObservedAt,
        staleSec: stale === null ? null : +stale.toFixed(1),
        evidence: evidenceOut,
        recommendation,
        recommendationReason,
        recommendedShots
      });

      for (const ev of evidenceOut) {
        allEvidenceForTimeline.push({
          ...ev,
          targetId: target.id,
          targetName: target.name,
          targetSide: target.side
        });
      }
    }
    targetsOut.sort((a, b) => (a.sideRelation === b.sideRelation ? a.id.localeCompare(b.id) : a.sideRelation === 'own' ? -1 : 1));

    // 兵力与毁伤汇总
    const stateCounts = (list) => {
      const counts = { intact: 0, light: 0, severe: 0, disabled: 0, destroyed: 0, unknown: 0 };
      for (const t of list) counts[t.displayState] = (counts[t.displayState] || 0) + 1;
      return counts;
    };
    const ownTargets = targetsOut.filter(t => t.sideRelation === 'own');
    const enemyTargets = targetsOut.filter(t => t.sideRelation === 'enemy');
    const buildForce = (sideKey, exact) => {
      const initList = [...this.targets.values()].filter(t => t.side === sideKey);
      const alive = (sim.entities || []).filter(e => e.side === sideKey && this._hp(sim, e) > 0);
      const all = (sim.entities || []).filter(e => e.side === sideKey);
      let currentValue = 0, initialValue = 0;
      for (const e of initList) initialValue += Number(e.value) || 10;
      for (const e of alive) currentValue += Number(e.cost) || 10;
      return {
        side: sideKey,
        initialUnits: Math.max(initList.length, all.length),
        currentUnits: alive.length,
        initialValue,
        currentValue,
        effectivePower: exact ? (sim.resolver ? +alive.reduce((s, e) => s + (Number(e.cost) || 10) * (Number(e.effectiveness) || 0), 0).toFixed(1) : null) : null,
        stateCounts: exact ? stateCounts(all.map(e => ({
          displayState: e.damageState || (sim.resolver ? sim.resolver.deriveDamageState(e) : (this._hp(sim, e) <= 0 ? 'destroyed' : 'intact'))
        }))) : stateCounts(targetsOut.filter(t => t.side === sideKey))
      };
    };
    const efficiency = this._aggregateEfficiency(sim);
    const force = perspective === 'umpire'
      ? { red: buildForce('red', true), blue: buildForce('blue', true) }
      : {
        [side]: buildForce(side, true),
        [enemySide]: buildForce(enemySide, false)
      };

    // 过度击杀/弹药效率（按目标累计命中伤害超过初始 HP 判定）
    let overkillCount = 0;
    const overkillTargets = [];
    for (const t of targetsOut) {
      const hitDmg = (t.evidence || []).filter(e => e.kind === 'hit' || e.kind === 'kill').reduce((s, e) => s + (Number(e.damage) || 0), 0);
      if (t.evidence.length > 0 && hitDmg > t.initialHp * 1.02 && t.initialHp > 0) {
        overkillCount++;
        overkillTargets.push(t.id);
      }
    }
    const timeline = allEvidenceForTimeline.sort((a, b) => (a.time - b.time) || (a.step - b.step) || (a.id - b.id)).slice(-300);
    const reStrike = targetsOut
      .filter(t => t.sideRelation === 'enemy' && /restrike/.test(t.recommendation))
      .map(t => ({ targetId: t.id, targetName: t.name, recommendation: t.recommendation, confidence: t.confidence, operationalProb: t.operationalProb, recommendedShots: t.recommendedShots, reason: t.recommendationReason }));

    return {
      side,
      perspective,
      time: sim.time || 0,
      generatedAt: new Date().toISOString(),
      summary: {
        force,
        efficiency: perspective === 'umpire' ? efficiency : { [side]: efficiency[side], [enemySide]: null },
        overkillCount,
        overkillTargets,
        targetCounts: {
          total: targetsOut.length,
          own: ownTargets.length,
          enemy: enemyTargets.length,
          unconfirmed: targetsOut.filter(t => t.unconfirmed).length
        }
      },
      targets: targetsOut,
      timeline,
      reStrike,
      notes: [
        'BDA 后验基于离散贝叶斯更新与统一战斗/观测证据，红蓝视角只使用本方可见证据（未观测目标标记为未确认）。',
        '目标状态阈值：intact >85% HP，light 51–85%，severe 19–50%，disabled 1–18%，destroyed = 0 HP。'
      ]
    };
  }
}

BdaAssessor.STATES = STATES;
BdaAssessor.STATE_LABELS = STATE_LABELS;
BdaAssessor.STATE_EFF = STATE_EFF;

module.exports = BdaAssessor;
