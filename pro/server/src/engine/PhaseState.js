/**
 * PhaseState - 显式阶段状态机
 * 阶段由服务端权威维护并随 state 广播下发，取代隐式布尔量组合。
 * 阶段：editing（编辑/待机）| running（推演中）| replay（回放中）| finished（推演结束）
 */
class PhaseState {
  constructor(sim) {
    this.sim = sim;
    this.replayActive = false;
  }

  get() {
    if (this.replayActive) return 'replay';
    if (this.sim.isRunning) return 'running';
    if (this.sim.stats && (this.sim.stats.winner || this.sim.stats.endTime)) return 'finished';
    return 'editing';
  }

  enterReplay() {
    this.replayActive = true;
    return this.get();
  }

  exitReplay() {
    this.replayActive = false;
    return this.get();
  }
}

module.exports = PhaseState;
