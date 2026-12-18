/**
 * ModelLibrary - glTF/GLB 装备模型加载、缓存与降级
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

  async load(key, url) {
    if (this.models.has(key)) return this.models.get(key);
    if (this.byUrl.has(url)) {
      const model = await this.byUrl.get(url);
      this.models.set(key, model);
      return model;
    }
    if (this.loading.has(key)) return this.loading.get(key);

    const loader = this.getLoader();
    if (!loader || !url) return null;

    const promise = new Promise((resolve) => {
      loader.load(
        url,
        gltf => {
          const model = gltf.scene || gltf.scenes?.[0] || null;
          if (model) {
            model.traverse(child => {
              if (child.isMesh) {
                child.castShadow = true;
                child.receiveShadow = true;
              }
            });
          }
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

  async loadAll(descriptors = {}) {
    const entries = Object.entries(descriptors);
    const results = await Promise.all(entries.map(([key, descriptor]) => {
      const url = descriptor && descriptor.model
        ? `${this.basePath}/${descriptor.model}`
        : `${this.basePath}/${key}.glb`;
      return this.load(key, url).then(model => ({ key, model }));
    }));
    return results.filter(item => item.model);
  }

  createInstance(key) {
    const model = this.models.get(key);
    if (!model || !this.THREE) return null;
    const instance = model.clone(true);
    instance.traverse(child => {
      if (child.isMesh && child.material) {
        child.material = child.material.clone();
      }
    });
    instance.userData.modelKey = key;
    return instance;
  }

  has(key) {
    return this.models.has(key);
  }
}

if (typeof window !== 'undefined') {
  window.ModelLibrary = ModelLibrary;
}
