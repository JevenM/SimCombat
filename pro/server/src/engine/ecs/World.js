/**
 * World - 轻量 ECS 组件存储
 * 实体仍是原有扁平对象；Transform / Health 为权威组件，通过自有可枚举访问器代理，
 * 使现有系统的读写、对象展开与 JSON 序列化行为保持不变。
 */

const COMPONENT_FIELDS = {
  Transform: ['x', 'y', 'z', 'heading', 'vx', 'vy'],
  Health: ['hp', 'maxHp']
};

function bindComponentFields(entity, store, fields) {
  for (const field of fields) {
    Object.defineProperty(entity, field, {
      configurable: true,
      enumerable: true,
      get() {
        return store.get(entity.id)?.[field];
      },
      set(value) {
        const data = store.get(entity.id);
        if (data) data[field] = value;
      }
    });
  }
}

class World {
  constructor() {
    this.entities = new Set();
    this.components = new Map();
    for (const name of Object.keys(COMPONENT_FIELDS)) {
      this.components.set(name, new Map());
    }
  }

  setComponent(name, entityId, data) {
    let store = this.components.get(name);
    if (!store) {
      store = new Map();
      this.components.set(name, store);
    }
    store.set(entityId, data);
    return data;
  }

  getComponent(name, entityId) {
    return this.components.get(name)?.get(entityId) || null;
  }

  query(name) {
    return this.components.get(name) || new Map();
  }

  /** 取实体坐标组件；未挂接的普通对象（导弹、测试替身等）回退为对象本身 */
  getTransform(entity) {
    if (!entity) return entity;
    return this.components.get('Transform')?.get(entity.id) || entity;
  }

  /** 取实体生命组件；未挂接对象回退为对象本身 */
  getHealth(entity) {
    if (!entity) return entity;
    return this.components.get('Health')?.get(entity.id) || entity;
  }

  /**
   * 将实体的位置与生命字段迁移到组件存储，并用兼容访问器接管
   */
  attach(entity) {
    if (!entity?.id) return entity;
    this.entities.add(entity.id);

    this.setComponent('Transform', entity.id, {
      x: entity.x ?? 0,
      y: entity.y ?? 0,
      z: entity.z ?? 0,
      heading: entity.heading ?? 0,
      vx: entity.vx ?? 0,
      vy: entity.vy ?? 0
    });
    this.setComponent('Health', entity.id, {
      hp: entity.hp ?? 0,
      maxHp: entity.maxHp ?? 0
    });

    bindComponentFields(entity, this.components.get('Transform'), COMPONENT_FIELDS.Transform);
    bindComponentFields(entity, this.components.get('Health'), COMPONENT_FIELDS.Health);
    return entity;
  }

  removeEntity(entityId) {
    for (const store of this.components.values()) {
      store.delete(entityId);
    }
    this.entities.delete(entityId);
  }

  clear() {
    for (const store of this.components.values()) {
      store.clear();
    }
    this.entities.clear();
  }
}

World.COMPONENT_FIELDS = COMPONENT_FIELDS;

module.exports = World;
