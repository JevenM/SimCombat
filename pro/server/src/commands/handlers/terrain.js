/**
 * terrain 命令处理器：地形查询与预设切换
 */

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'getState':
      ctx.broadcaster.sendFullState(ctx.ws);
      return { ok: true, silent: true };

    case 'getTerrain':
      ctx.sendTo(ctx.ws, {
        type: 'terrain',
        terrain: sim.terrain.exportTerrain(),
        terrainVersion: ctx.broadcaster.terrainVersion
      });
      return { ok: true, silent: true };

    case 'setTerrainPreset': {
      const preset = data.preset || 'mixed';
      sim.terrain.generatePreset(preset);
      let skipped = 0;
      // 地形切换后：按地形适配地面/海上单位位置，空中单位保持当前高度
      for (const entity of sim.entities) {
        if (entity.category === 'air') continue;
        const tf = sim.world.getTransform(entity);
        const fitted = sim.terrain.findDeploymentSpot(
          tf.x, tf.y, entity.mobilityType || 'wheeled', []
        );
        if (fitted) {
          tf.x = fitted.x;
          tf.y = fitted.y;
        } else {
          skipped++;
        }
        tf.z = sim.terrain.getElevation(tf.x, tf.y) + (entity.height || 0);
      }
      ctx.broadcastTerrain(true);
      ctx.broadcastState();
      return {
        ok: true,
        message: skipped ? `已切换地形（${skipped} 个单位无可用位置）` : `已切换地形：${preset}`
      };
    }
    default:
      return null;
  }
}

module.exports = { handle };
