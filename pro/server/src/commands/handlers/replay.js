/**
 * replay 命令处理器：推演回放的保存、列表、加载、删除与播放控制
 */

function handle(ctx, data) {
  const { sim } = ctx;
  switch (data.cmd) {
    case 'saveReplay': {
      if (!data.name || !sim.replay || sim.replay.length === 0) {
        ctx.sendTo(ctx.ws, {
          type: 'error',
          message: '无法保存回放：名称无效或没有回放数据'
        });
        return { ok: false, silent: true };
      }
      const firstFrame = sim.replay[0];
      const lastFrame = sim.replay[sim.replay.length - 1];
      const replayData = {
        name: data.name,
        savedAt: new Date().toISOString(),
        initialScene: {
          time: firstFrame.time,
          entities: firstFrame.entities,
          stats: firstFrame.stats
        },
        finalResult: {
          time: lastFrame.time,
          stats: lastFrame.stats,
          winner: lastFrame.stats?.winner,
          endReason: lastFrame.stats?.endReason
        },
        scenarioMeta: {
          seed: sim.seed ?? null,
          environment: sim.environment || null,
          victory: sim.victory || null,
          roe: sim.sideRoe || null,
          initialForceValues: sim.initialForceValues || null
        },
        bdaSnapshots: sim.bda ? {
          red: sim.bda.getReport(sim, { side: 'red', perspective: 'side' }),
          blue: sim.bda.getReport(sim, { side: 'blue', perspective: 'side' }),
          umpire: sim.bda.getReport(sim, { side: 'red', perspective: 'umpire' })
        } : null,
        replay: [...sim.replay],
        stats: { ...sim.stats },
        entities: sim.entities.map(e => ({
          id: e.id,
          name: e.name,
          side: e.side,
          equipmentType: e.equipmentType
        }))
      };
      const savedToDisk = ctx.saveReplayToDisk(data.name, replayData);
      ctx.sendTo(ctx.ws, {
        type: 'replaySaved',
        name: data.name,
        frameCount: replayData.replay.length,
        savedToDisk
      });
      return { ok: true, silent: true };
    }

    case 'listReplays': {
      const replays = Array.from(ctx.replayIndex.values()).map(entry => ({
        name: entry.name,
        savedAt: entry.savedAt,
        sizeBytes: entry.sizeBytes || 0
      }));
      ctx.sendTo(ctx.ws, { type: 'replayList', replays });
      return { ok: true, silent: true };
    }

    case 'replayInfo': {
      const info = data.name && typeof ctx.getReplayInfoFromDisk === 'function'
        ? ctx.getReplayInfoFromDisk(data.name)
        : null;
      if (!info) {
        ctx.sendTo(ctx.ws, { type: 'error', message: '回放不存在或读取失败: ' + data.name });
        return { ok: false, silent: true };
      }
      ctx.sendTo(ctx.ws, { type: 'replayInfo', info });
      return { ok: true, silent: true };
    }

    case 'loadReplay': {
      const replayData = data.name ? ctx.readReplayFromDisk(data.name) : null;
      if (!replayData) {
        ctx.sendTo(ctx.ws, {
          type: 'error',
          message: '回放不存在或读取失败: ' + data.name
        });
        return { ok: false, silent: true };
      }
      sim.stop();
      sim.phaseState.enterReplay();
      ctx.broadcastState();
      ctx.sendTo(ctx.ws, {
        type: 'replay',
        replay: replayData.replay,
        name: replayData.name,
        savedAt: replayData.savedAt,
        initialScene: replayData.initialScene || null,
        finalResult: replayData.finalResult || null,
        scenarioMeta: replayData.scenarioMeta || null,
        bdaSnapshots: replayData.bdaSnapshots || (replayData.bdaSnapshot ? { red: replayData.bdaSnapshot, blue: replayData.bdaSnapshot, umpire: replayData.bdaSnapshot } : null)
      });
      return { ok: true, silent: true };
    }

    case 'deleteReplay': {
      if (data.name && ctx.replayIndex.has(data.name)) {
        const deletedFromDisk = ctx.deleteReplayFromDisk(data.name);
        ctx.sendTo(ctx.ws, {
          type: 'replayDeleted',
          name: data.name,
          deletedFromDisk
        });
        return { ok: true, silent: true };
      }
      ctx.sendTo(ctx.ws, { type: 'error', message: '回放不存在: ' + data.name });
      return { ok: false, silent: true };
    }

    case 'replay':
      // 进入回放前停止实时推演，避免回放画面被后续 state 覆盖
      sim.stop();
      sim.phaseState.enterReplay();
      ctx.broadcastState();
      ctx.sendTo(ctx.ws, {
        type: 'replay',
        replay: sim.getReplay(),
        name: data.name || '当前推演',
        initialScene: sim.replay[0] ? {
          time: sim.replay[0].time,
          entities: sim.replay[0].entities,
          stats: sim.replay[0].stats
        } : null,
        finalResult: sim.replay.length > 0 ? {
          stats: sim.stats,
          winner: sim.stats?.winner,
          endReason: sim.stats?.endReason
        } : null,
        scenarioMeta: {
          seed: sim.seed ?? null,
          environment: sim.environment || null,
          victory: sim.victory || null,
          roe: sim.sideRoe || null
        },
        bdaSnapshots: sim.bda ? {
          red: sim.bda.getReport(sim, { side: 'red', perspective: 'side' }),
          blue: sim.bda.getReport(sim, { side: 'blue', perspective: 'side' }),
          umpire: sim.bda.getReport(sim, { side: 'red', perspective: 'umpire' })
        } : null
      });
      return { ok: true, silent: true };

    case 'replayExit':
      sim.phaseState.exitReplay();
      ctx.broadcastState();
      return { ok: true, message: '已退出回放' };

    default:
      return null;
  }
}

module.exports = { handle };
