/**
 * SceneAdapter - 二维/三维场景的统一适配接口
 * 具体渲染器只需实现 updateEntities/clear/resize/highlightEntity 等方法。
 */
class SceneAdapter {
  constructor(scene) {
    this.scene = scene;
  }

  sync(entities, options = {}) {
    if (!this.scene || typeof this.scene.updateEntities !== 'function') return;
    this.scene.updateEntities(entities, !!options.showLabels, !!options.showRange);
  }

  select(entityId, options = {}) {
    if (!this.scene) return;
    if (typeof this.scene.highlightEntity === 'function') {
      this.scene.highlightEntity(entityId, !!options.openPopup);
    }
  }

  focus(entity) {
    if (!this.scene || !entity) return;
    if (typeof this.scene.focusEntity === 'function') {
      this.scene.focusEntity(entity);
    } else if (typeof this.scene.focusOnPosition === 'function') {
      this.scene.focusOnPosition(entity.x, entity.y, entity.z || 0, 1500);
    }
  }

  clear() {
    if (!this.scene) return;
    if (typeof this.scene.clear === 'function') this.scene.clear();
    else if (typeof this.scene.clearEffects === 'function') this.scene.clearEffects();
  }

  resize() {
    if (this.scene && typeof this.scene.resize === 'function') this.scene.resize();
  }

  dispose() {
    if (!this.scene) return;
    if (typeof this.scene.dispose === 'function') this.scene.dispose();
    else if (typeof this.scene.destroy === 'function') this.scene.destroy();
  }
}

if (typeof window !== 'undefined') {
  window.SceneAdapter = SceneAdapter;
}
