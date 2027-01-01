/**
 * StateBroadcaster - 统一 WebSocket 广播出口
 * 全量快照兼容 + 实体级差分（stateDelta）+ 周期全量回退 + 显式 phase + 地形版本号。
 * 全量/差分的取舍按实际 JSON 负载长度决定；航迹与导弹未变化时在差分中省略。
 * 地形栅格独立下发，不随每 tick 重复广播。
 */

class StateBroadcaster {
  constructor(clients, sim, WebSocketImpl, phaseState = null, options = {}) {
    this.clients = clients;
    this.sim = sim;
    this.WebSocket = WebSocketImpl;
    this.phaseState = phaseState;
    this.sequence = 0;
    this.terrainVersion = 0;

    // 差分状态：上次全量/增量后的实体指纹
    this.lastEntities = null;       // Map<id, json>
    this.lastFullSeq = 0;
    this.ticksSinceFull = 0;
    this.fullSnapshotInterval = options.fullSnapshotInterval ?? 20;
    this.lastTrailsJson = null;
    this.lastMissilesJson = null;
  }

  get phase() {
    return this.phaseState ? this.phaseState.get() : (this.sim.isRunning ? 'running' : 'editing');
  }

  send(payload) {
    const message = JSON.stringify(payload);
    for (const client of this.clients) {
      if (client.readyState === this.WebSocket.OPEN) {
        client.send(message);
      }
    }
  }

  sendTo(ws, payload) {
    if (ws && ws.readyState === this.WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  /**
   * 构造全量负载（不递增序号、不修改差分基线），供单连接补发/初始连接使用
   */
  buildSnapshot(phase = this.phase, extra = {}) {
    return {
      type: 'state',
      state: this.sim.getState(),
      phase,
      terrainVersion: this.terrainVersion,
      seq: this.sequence,
      ...extra
    };
  }

  _rememberPresentation(state) {
    this.lastTrailsJson = JSON.stringify(state.trails || []);
    this.lastMissilesJson = JSON.stringify(state.missiles || []);
  }

  /**
   * 构造全量状态负载并重置差分基线（递增全局序号）
   */
  _buildFullState(phase, state = null) {
    this.sequence += 1;
    const snapshot = state || this.sim.getState();
    this.lastEntities = new Map(snapshot.entities.map(e => [e.id, JSON.stringify(e)]));
    this.lastFullSeq = this.sequence;
    this.ticksSinceFull = 0;
    this._rememberPresentation(snapshot);
    return {
      type: 'state',
      state: snapshot,
      phase,
      terrainVersion: this.terrainVersion,
      seq: this.sequence
    };
  }

  /** 向所有客户端广播状态：优先差分，必要时回退全量 */
  broadcastState(precomputedState = null) {
    const phase = this.phase;
    const canDelta = !!this.lastEntities && this.ticksSinceFull < this.fullSnapshotInterval;

    if (!canDelta) {
      this.send(this._buildFullState(phase, precomputedState));
      return;
    }

    const state = precomputedState || this.sim.getState();
    const nextSeq = this.sequence + 1;
    const current = new Map();
    const added = [];
    const updated = [];
    for (const entity of state.entities) {
      const json = JSON.stringify(entity);
      current.set(entity.id, json);
      const prev = this.lastEntities.get(entity.id);
      if (prev === undefined) added.push(entity);
      else if (prev !== json) updated.push(entity);
    }
    const removed = [];
    for (const id of this.lastEntities.keys()) {
      if (!current.has(id)) removed.push(id);
    }

    const delta = {
      type: 'stateDelta',
      seq: nextSeq,
      baseSeq: this.lastFullSeq,
      phase,
      terrainVersion: this.terrainVersion,
      time: state.time,
      stepCount: state.stepCount,
      isRunning: state.isRunning,
      stats: state.stats,
      added,
      updated,
      removed,
      combatEvents: state.combatEvents,
      duel: state.duel,
      environment: state.environment,
      victory: state.victory,
      sideRoe: state.sideRoe,
      seed: state.seed
    };

    const trailsJson = JSON.stringify(state.trails || []);
    if (trailsJson !== this.lastTrailsJson) delta.trails = state.trails || [];
    const missilesJson = JSON.stringify(state.missiles || []);
    if (missilesJson !== this.lastMissilesJson) delta.missiles = state.missiles || [];

    const full = {
      type: 'state',
      state,
      phase,
      terrainVersion: this.terrainVersion,
      seq: nextSeq
    };

    // 差分不短于全量时直接发全量，避免负载接近甚至超过全量
    if (JSON.stringify(delta).length >= JSON.stringify(full).length) {
      this.sequence = nextSeq;
      this.lastEntities = current;
      this.lastFullSeq = nextSeq;
      this.ticksSinceFull = 0;
      this._rememberPresentation(state);
      this.send(full);
      return;
    }

    this.sequence = nextSeq;
    this.lastEntities = current;
    this.ticksSinceFull += 1;
    this.lastTrailsJson = trailsJson;
    this.lastMissilesJson = missilesJson;
    this.send(delta);
  }

  /** 向单个客户端补发全量状态（不递增序号、不污染其他连接的差分基线） */
  sendFullState(ws) {
    this.sendTo(ws, this.buildSnapshot());
  }

  broadcastTerrain(autoShow = false) {
    this.terrainVersion += 1;
    // 地形变更后强制下一次状态为全量快照，确保客户端拿到完整上下文
    this.lastEntities = null;
    this.ticksSinceFull = this.fullSnapshotInterval;
    this.send({
      type: 'terrain',
      terrain: this.sim.terrain.exportTerrain(),
      terrainVersion: this.terrainVersion,
      autoShow: !!autoShow
    });
  }

  broadcast(payload) {
    this.send(payload);
  }
}

module.exports = StateBroadcaster;
