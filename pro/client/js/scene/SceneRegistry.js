/**
 * SceneRegistry - 统一管理 2D/3D 场景的同步、选择与清理
 */
class SceneRegistry {
  constructor() {
    this.scenes = new Map();
  }

  register(name, adapter) {
    this.scenes.set(name, adapter);
    return this;
  }

  get(name) {
    return this.scenes.get(name);
  }

  sync(entities, options = {}) {
    for (const adapter of this.scenes.values()) adapter.sync(entities, options);
  }

  select(entityId, options = {}) {
    for (const adapter of this.scenes.values()) adapter.select(entityId, options);
  }

  focus(entity) {
    for (const adapter of this.scenes.values()) adapter.focus(entity);
  }

  clear() {
    for (const adapter of this.scenes.values()) adapter.clear();
  }

  resize() {
    for (const adapter of this.scenes.values()) adapter.resize();
  }

  dispose() {
    for (const adapter of this.scenes.values()) adapter.dispose();
    this.scenes.clear();
  }
}

if (typeof window !== 'undefined') {
  window.SceneRegistry = SceneRegistry;
}
