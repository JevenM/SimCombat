/**
 * entity 命令处理器：实体增删改、指挥与路径
 */
const { getEquipment } = require('../../data/equipment/Database');

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'createEntity': {
      if (!data.config) return { ok: false, message: '缺少实体配置' };
      try {
        const equip = getEquipment(data.config.equipmentType);
        const mobility = equip?.mobility || 'wheeled';
        if (!sim.terrain.isPassableFor(Number(data.config.x), Number(data.config.y), mobility)) {
          throw new Error(`该地形不能部署 ${equip?.name || data.config.equipmentType}`);
        }
        const entity = sim.createEntity(data.config);
        console.log(`Created entity: ${entity.id} (${entity.side} ${entity.equipmentType})`);
        ctx.broadcastState();
        return { ok: true, message: `已部署 ${entity.name}` };
      } catch (err) {
        console.error('Create entity error:', err);
        return { ok: false, message: err.message };
      }
    }
    case 'removeEntity': {
      const removed = sim.removeEntity(data.entityId);
      if (!removed) return { ok: false, message: '实体不存在或已损失' };
      sim.blackboard.combatEvents = [];
      ctx.broadcastState();
      return { ok: true, message: `已移除实体 ${data.entityId}` };
    }
    case 'moveEntity': {
      const entity = sim.entities.find(e => e.id === data.entityId);
      const x = Number(data.x);
      const y = Number(data.y);
      const valid = entity && sim.world.getHealth(entity).hp > 0 && Number.isFinite(x) && Number.isFinite(y);
      if (valid) {
        const tf = sim.world.getTransform(entity);
        tf.x = Math.max(0, Math.min(sim.terrain.width, x));
        tf.y = Math.max(0, Math.min(sim.terrain.height, y));
        if (entity.category !== 'air' && entity.category !== 'naval') {
          tf.z = sim.terrain.getElevation(tf.x, tf.y) + (entity.height || 0);
        }
        ctx.broadcastState();
      }
      return {
        ok: !!valid,
        alias: 'move',
        entityId: data.entityId,
        message: valid ? undefined : '实体不存在、已损失或坐标无效'
      };
    }
    case 'commandMove': {
      const success = sim.commandMove(data.entityId, data.targetX, data.targetY);
      ctx.broadcastState();
      return {
        ok: success,
        alias: 'move',
        entityId: data.entityId,
        message: success ? undefined : '实体不存在、已损失或坐标无效'
      };
    }
    case 'commandAttack': {
      const success = sim.commandAttack(data.entityId, data.targetId);
      ctx.broadcastState();
      return {
        ok: success,
        alias: 'attack',
        entityId: data.entityId,
        targetId: data.targetId,
        message: success ? undefined : '单位或目标无效、已损失或属于同一阵营'
      };
    }
    case 'commandHold': {
      const success = sim.commandHold(data.entityId);
      ctx.broadcastState();
      return {
        ok: success,
        alias: 'hold',
        entityId: data.entityId,
        message: success ? undefined : '实体不存在或已损失'
      };
    }
    case 'setEntityPath': {
      const ent = sim.entities.find(e => e.id === data.entityId);
      if (!ent) return { ok: false, message: '实体不存在' };
      sim.movement.setPath(ent, data.path);
      // 人工路径优先于 SmartAI 决策，避免被自动机动覆盖
      ent.aiOverride = true;
      ent.status = 'moving';
      ent.pathIndex = 0;
      ctx.broadcastState();
      return { ok: true, message: `已设置 ${data.path.length} 个路径点` };
    }
    case 'setEntityAI': {
      const ent = sim.entities.find(e => e.id === data.entityId);
      if (!ent) return { ok: false, message: '实体不存在' };
      if (!data.aiType) return { ok: false, message: '缺少 aiType' };
      ent.aiType = data.aiType;
      const aiTemplate = sim.aiTemplates[data.aiType];
      if (aiTemplate) sim.entityBehaviors.set(ent.id, aiTemplate(ent, sim.blackboard));
      ctx.broadcastState();
      return { ok: true, message: `AI 已设为 ${data.aiType}` };
    }
    case 'getEntityDetails':
      ctx.sendTo(ctx.ws, { type: 'entityDetails', details: sim.getEntityDetails(data.entityId) });
      return { ok: true, silent: true };
    default:
      return null;
  }
}

module.exports = { handle };
