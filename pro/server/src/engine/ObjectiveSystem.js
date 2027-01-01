/**
 * ObjectiveSystem - 推演胜负/任务目标判定（兼容原有全歼模式）
 */
class ObjectiveSystem {
  static sidePower(sim, side) {
    let value = 0;
    for (const e of sim.entities || []) {
      if (!e || e.side !== side) continue;
      const hp = sim._health ? sim._health(e).hp : e.hp;
      if (hp <= 0) continue;
      const ratio = Math.max(0, hp / Math.max(1, e.maxHp || hp));
      value += (Number(e.cost) || 10) * ratio;
    }
    return value;
  }

  static evaluate(sim) {
    if (!sim || sim.duelMode) return null;
    const entities = sim.entities || [];
    if (entities.length === 0) return null;
    const redAlive = entities.filter(e => e.side === 'red' && (sim._health(e).hp > 0));
    const blueAlive = entities.filter(e => e.side === 'blue' && (sim._health(e).hp > 0));
    const victory = sim.victory || { mode: 'annihilation' };
    const mode = victory.mode || 'annihilation';

    if (mode === 'timeLimit') {
      if (sim.time >= (victory.timeLimitSec || 120)) {
        const redPower = this.sidePower(sim, 'red');
        const bluePower = this.sidePower(sim, 'blue');
        let winner = 'draw';
        if (redPower > bluePower * 1.02) winner = 'red';
        else if (bluePower > redPower * 1.02) winner = 'blue';
        return { ended: true, winner, reason: `达到推演时限（${victory.timeLimitSec}s），按剩余有效战力裁定` };
      }
      return null;
    }

    if (mode === 'attritionValue') {
      const threshold = Number(victory.valueThreshold) || 0.35;
      const init = sim.initialForceValues || {};
      const redInit = Math.max(1, Number(init.red) || 1);
      const blueInit = Math.max(1, Number(init.blue) || 1);
      const redRemain = redAlive.length ? this.sidePower(sim, 'red') / redInit : 0;
      const blueRemain = blueAlive.length ? this.sidePower(sim, 'blue') / blueInit : 0;
      const redBroken = redRemain <= threshold;
      const blueBroken = blueRemain <= threshold;
      if (redBroken && blueBroken) return { ended: true, winner: 'draw', reason: '双方有效战力均低于阈值' };
      if (blueBroken) return { ended: true, winner: 'red', reason: `蓝军有效战力降至 ${Math.round(blueRemain * 100)}%（阈值 ${Math.round(threshold * 100)}%）` };
      if (redBroken) return { ended: true, winner: 'blue', reason: `红军有效战力降至 ${Math.round(redRemain * 100)}%（阈值 ${Math.round(threshold * 100)}%）` };
      // 同时兼容全歼
    }

    if (mode === 'objective' && Array.isArray(victory.objectives) && victory.objectives.length > 0) {
      const completed = { red: false, blue: false };
      const progress = { red: [], blue: [] };
      for (const side of ['red', 'blue']) {
        const list = victory.objectives.filter(o => o.side === side);
        if (list.length === 0) continue;
        let allDone = true;
        for (const obj of list) {
          const ids = obj.targetIds || [];
          const done = obj.type === 'destroy'
            ? ids.every(id => {
              const target = entities.find(e => e.id === id);
              return !target || sim._health(target).hp <= 0;
            })
            : ids.length > 0;
          if (!done) allDone = false;
          progress[side].push({ type: obj.type, label: obj.label || '', targetIds: ids, done });
        }
        completed[side] = allDone;
      }
      if (completed.red && completed.blue) return { ended: true, winner: 'draw', reason: '双方任务目标均达成' };
      if (completed.red) return { ended: true, winner: 'red', reason: '红军完成作战目标' };
      if (completed.blue) return { ended: true, winner: 'blue', reason: '蓝军完成作战目标' };
      if (victory.timeLimitSec && sim.time >= victory.timeLimitSec) {
        return { ended: true, winner: 'draw', reason: `达到时限且任务目标均未完成` };
      }
      return null;
    }

    // 默认：全歼判定（保持原口径）
    let winner = null;
    let reason = '';
    if (redAlive.length === 0 && blueAlive.length === 0) {
      winner = 'draw';
      reason = '双方部队全部损失';
    } else if (redAlive.length === 0) {
      winner = 'blue';
      reason = '红军部队全部被歼灭';
    } else if (blueAlive.length === 0) {
      winner = 'red';
      reason = '蓝军部队全部被歼灭';
    }
    if (!winner) return null;
    return { ended: true, winner, reason };
  }
}

module.exports = ObjectiveSystem;
