/**
 * BroadcastScheduler - 推演 tick 广播调度与战斗事件累积
 * 目标：允许降低状态广播频率而不丢失战斗事件；命令/结束帧始终立即发送。
 * 事件仍通过 state/stateDelta 的 combatEvents 字段下发，与现有客户端协议兼容。
 */
class BroadcastScheduler {
  constructor(broadcaster, options = {}) {
    if (!broadcaster) throw new Error('BroadcastScheduler 需要 broadcaster');
    this.broadcaster = broadcaster;
    const envInterval = typeof process !== 'undefined'
      ? Number(process.env.SIM_BROADCAST_INTERVAL_MS)
      : 0;
    const raw = options.intervalMs !== undefined ? options.intervalMs : envInterval;
    this.intervalMs = Math.max(0, Number(raw) || 0);
    // 默认事件帧立即发送；设为 false 时事件随 scheduled flush 合并下发
    this.flushOnEvents = options.flushOnEvents !== undefined ? !!options.flushOnEvents : true;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();

    this.pendingEvents = [];
    this.pendingEventKeys = new Set();
    this.lastFlushAt = 0;
    this._hasSent = false;
  }

  _eventKey(event) {
    return event && event.id !== undefined && event.id !== null
      ? `id:${event.id}`
      : event;
  }

  /** 将本帧战斗事件加入待发队列，返回新增事件数量 */
  _absorb(state) {
    let added = 0;
    for (const event of state?.combatEvents || []) {
      const key = this._eventKey(event);
      if (this.pendingEventKeys.has(key)) continue;
      this.pendingEventKeys.add(key);
      this.pendingEvents.push(event);
      added += 1;
    }
    return added;
  }

  _bypassThrottle() {
    const sim = this.broadcaster.sim;
    if (!sim) return false;
    // 空战对决或加速节奏对时间敏感，始终保持逐 tick 广播
    return !!sim.duelMode || (Number(sim.tickRate) > 0 && Number(sim.tickRate) < Number(sim.baseTickRate));
  }

  /**
   * 推演定时器每步调用：按需发送或合并；不发送时保留状态等待下个 tick
   */
  onTick(state) {
    if (!state) return false;
    const newEvents = this._absorb(state);
    const now = this.now();
    const force = this.intervalMs <= 0 ||
      !this._hasSent ||
      (this.flushOnEvents && newEvents > 0) ||
      state.isRunning === false ||
      this._bypassThrottle() ||
      now - this.lastFlushAt >= this.intervalMs;
    if (!force) return false;
    return this._flush(state);
  }

  /**
   * 立即广播（命令、阶段切换、getState 之外的手动广播）：合并待发事件并重置计时
   */
  flushNow(state = null) {
    const current = state || this.broadcaster.sim.getState();
    this._absorb(current);
    return this._flush(current);
  }

  _flush(state) {
    const merged = this.pendingEvents.length > 0
      ? { ...state, combatEvents: this.pendingEvents.slice() }
      : state;
    this.pendingEvents = [];
    this.pendingEventKeys.clear();
    this.lastFlushAt = this.now();
    this._hasSent = true;
    this.broadcaster.broadcastState(merged);
    return true;
  }
}

module.exports = BroadcastScheduler;
