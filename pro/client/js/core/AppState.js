/**
 * AppState - 客户端单一状态源
 * UI 与流程引导只读取这里的状态，避免依赖散落在 main.js 各处的布尔量。
 */
class AppState {
  constructor(bus = new EventBus()) {
    this.bus = bus;
    this.state = {
      connection: 'disconnected',
      phase: 'editing',          // editing | running | replay | finished
      entities: [],
      stats: null,
      hasTerrain: false,
      terrainVersion: 0,
      scenarioTemplate: 'blank',
      terrainPreset: 'mixed',
      templateApplied: false,
      terrainApplied: false,
      orderIssued: false,
      selectedId: null,
      followSide: null,
      replayActive: false,
      replayPlaying: false,
      replayIndex: 0,
      replayTotal: 0,
      duelActive: false
    };
  }

  get(key) {
    return this.state[key];
  }

  getAll() {
    return this.state;
  }

  set(patch) {
    const changed = {};
    for (const [key, value] of Object.entries(patch)) {
      const prev = this.state[key];
      const same = prev === value || (Array.isArray(prev) && Array.isArray(value) && prev === value);
      if (!same) {
        this.state[key] = value;
        changed[key] = { prev, value };
      }
    }
    if (Object.keys(changed).length === 0) return;
    this.bus.emit('change', { patch, changed, state: this.state });
  }

  subscribe(fn) {
    return this.bus.on('change', fn);
  }
}

window.AppState = AppState;
