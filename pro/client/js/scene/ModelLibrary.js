/**
 * ModelLibrary - glTF/GLB 装备模型加载、缓存、LOD 与降级
 * descriptor 支持：
 *   { model: 'tank.glb' }
 *   { model: 'tank.glb', scale: 1, lod: [{ model: 'tank_lod1.glb', distance: 600 }, ...] }
 */
class ModelLibrary {
  constructor(THREE, basePath = 'assets/models') {
    this.THREE = THREE;
    this.basePath = basePath;
    this.models = new Map();
    this.loading = new Map();
    this.byUrl = new Map();
  }

  getLoader() {
    if (!this.THREE || !this.THREE.GLTFLoader) return null;
    if (!this._loader) this._loader = new this.THREE.GLTFLoader();
    return this._loader;
  }

  _prepareTemplate(model) {
    if (!model) return model;
    model.traverse(child => {
      if (child.isMesh) {
        child.castShadow = true;
        child.receiveShadow = true;
      }
    });
    return model;
  }

  _resolveUrl(src) {
    if (!src) return '';
    if (/^(https?:)?\/\//.test(src) || src.startsWith('assets/')) return src;
    return `${this.basePath}/${src}`;
  }

  async load(key, url) {
    if (this.models.has(key)) return this.models.get(key);
    if (this.byUrl.has(url)) {
      const model = await this.byUrl.get(url);
      if (model) this.models.set(key, model);
      return model;
    }
    if (this.loading.has(key)) return this.loading.get(key);

    const loader = this.getLoader();
    if (!loader || !url) return null;

    const promise = new Promise((resolve) => {
      loader.load(
        url,
        gltf => {
          const model = this._prepareTemplate(gltf.scene || gltf.scenes?.[0] || null);
          this.models.set(key, model);
          resolve(model);
        },
        undefined,
        () => resolve(null)
      );
    });

    this.loading.set(key, promise);
    this.byUrl.set(url, promise);
    const model = await promise;
    this.loading.delete(key);
    return model;
  }

  /**
   * 按装备视觉描述加载模型；带 lod 时构建 THREE.LOD，任一级失败自动跳过，
   * 全部失败返回 null 交由调用方保留降级几何体。
   */
  async loadDescriptor(key, descriptor = {}) {
    if (this.models.has(key)) return this.models.get(key);
    if (this.loading.has(key)) return this.loading.get(key);

    const levelDefs = Array.isArray(descriptor.lod) && descriptor.lod.length > 0
      ? descriptor.lod
      : null;

    if (!levelDefs) {
      const src = descriptor.model || `${key}.glb`;
      return this.load(key, this._resolveUrl(src));
    }

    const promise = (async () => {
      const loaded = [];
      for (let i = 0; i < levelDefs.length; i++) {
        const def = levelDefs[i];
        const src = typeof def === 'string' ? def : (def?.model || def?.url);
        if (!src) continue;
        const scene = await this.load(`${key}#lod${i}`, this._resolveUrl(src));
        if (!scene) continue;
        const rawDistance = Number(def?.distance);
        const distance = Number.isFinite(rawDistance) ? rawDistance : i * 800;
        loaded.push({ scene, distance });
      }

      let result = null;
      if (loaded.length === 1 || !this.THREE?.LOD) {
        result = loaded[0]?.scene || null;
      } else if (loaded.length > 1) {
        const lod = new this.THREE.LOD();
        loaded.sort((a, b) => a.distance - b.distance);
        loaded.forEach((lv, idx) => lod.addLevel(lv.scene, idx === 0 ? 0 : lv.distance));
        lod.userData.modelKey = key;
        result = lod;
      }

      if (result) this.models.set(key, result);
      this.loading.delete(key);
      return result;
    })();

    this.loading.set(key, promise);
    return promise;
  }

  async loadAll(descriptors = {}) {
    const entries = Object.entries(descriptors);
    const results = await Promise.all(entries.map(([key, descriptor]) =>
      this.loadDescriptor(key, descriptor || {}).then(model => ({ key, model }))
    ));
    return results.filter(item => item.model);
  }

  /** 为实例克隆材质，避免单个单位染色影响同型号其他单位 */
  _prepareInstance(instance, key) {
    if (!instance) return instance;
    instance.traverse(child => {
      if (child.isMesh && child.material) {
        const mats = Array.isArray(child.material) ? child.material : [child.material];
        const cloned = mats.map(m => (m && typeof m.clone === 'function' ? m.clone() : m));
        child.material = Array.isArray(child.material) ? cloned : cloned[0];
        (Array.isArray(child.material) ? child.material : [child.material]).forEach(m => {
          if (m) m.userData = { ...(m.userData || {}), fromModel: true };
        });
        child.userData = { ...(child.userData || {}), fromModel: true, ownedMaterial: true };
      }
    });
    instance.userData = { ...(instance.userData || {}), modelKey: key, fromModel: true };
    return instance;
  }

  createInstance(key) {
    const template = this.models.get(key);
    if (!template || !this.THREE) return null;

    // THREE.LOD 模板：逐级克隆并重建 LOD，保证每级距离切换仍生效
    if (template.isLOD) {
      const lod = new this.THREE.LOD();
      const levels = template.levels || [];
      levels.forEach((level, idx) => {
        if (!level?.object) return;
        const clone = level.object.clone(true);
        this._prepareInstance(clone, key);
        lod.addLevel(clone, idx === 0 ? 0 : (level.distance ?? idx * 800));
      });
      lod.userData = { ...(lod.userData || {}), modelKey: key, fromModel: true };
      return lod;
    }

    const instance = template.clone(true);
    return this._prepareInstance(instance, key);
  }

  /** 释放单个实例克隆出的材质（几何体与模板共享，不在此处释放） */
  disposeInstance(instance) {
    if (!instance) return;
    const materials = new Set();
    instance.traverse(obj => {
      if (!obj.isMesh || !obj.material) return;
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach(m => m && materials.add(m));
    });
    materials.forEach(m => m.dispose?.());
  }

  /** 释放某个模板缓存 */
  dispose(key) {
    const template = this.models.get(key);
    if (!template) return;
    template.traverse?.(obj => {
      if (obj.geometry) obj.geometry.dispose?.();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach(m => m?.dispose?.());
      }
    });
    this.models.delete(key);
  }

  has(key) {
    return this.models.has(key);
  }
}

if (typeof window !== 'undefined') {
  window.ModelLibrary = ModelLibrary;
}
