/**
 * TerrainTextures - 3D 地形微细节纹理与法线贴图（本地 CC0 资源）
 * 使用 Poly Haven CC0 地面纹理：运行时把漫反射转换为归一化灰度细节图（叠加顶点色），
 * 法线贴图提供真实地表微起伏光照；加载失败/未加载完成时由 View3D 回退到程序化细节纹理。
 */
class TerrainTextures {
  static DIFFUSE_URL = 'assets/textures/terrain/aerial_ground_rock_diff_1k.jpg';
  static NORMAL_URL = 'assets/textures/terrain/aerial_ground_rock_nor_gl_1k.jpg';
  static REPEAT = 44;
  static DETAIL_SIZE = 256;

  constructor(THREE, options = {}) {
    this.THREE = THREE;
    this.repeat = Number(options.repeat) || TerrainTextures.REPEAT;
    this.detailMap = null;
    this.normalMap = null;
    this.loaded = false;
    this.loading = false;
    this.failed = false;
    this._callbacks = [];
    this._renderer = null;
    this._disposables = [];
  }

  getDetailMap() {
    return this.detailMap;
  }

  getNormalMap() {
    return this.normalMap;
  }

  /**
   * 异步加载并处理 CC0 纹理；完成后通知回调。失败时静默标记 failed，由调用方保留程序化回退。
   */
  ensureLoaded(renderer, onReady) {
    this._renderer = renderer || this._renderer;
    if (onReady) {
      if (this.loaded || this.failed) onReady(this);
      else this._callbacks.push(onReady);
    }
    if (this.loaded || this.loading || this.failed) return;
    if (typeof this.THREE?.TextureLoader !== 'function' || typeof document === 'undefined') return;

    this.loading = true;
    const loader = new this.THREE.TextureLoader();
    const loadTexture = (url) => new Promise((resolve, reject) => {
      loader.load(url, tex => resolve(tex), undefined, () => reject(new Error(`纹理加载失败: ${url}`)));
    });

    Promise.all([
      loadTexture(TerrainTextures.DIFFUSE_URL),
      loadTexture(TerrainTextures.NORMAL_URL)
    ]).then(([diffTex, normalTex]) => {
      if (!this.THREE) return;
      const detail = this._buildDetailFromTexture(diffTex);
      try { diffTex.dispose?.(); } catch (err) { /* ignore */ }
      if (!detail) throw new Error('细节纹理转换失败');
      this._configureRepeat(detail);
      normalTex.wrapS = this.THREE.RepeatWrapping;
      normalTex.wrapT = this.THREE.RepeatWrapping;
      normalTex.repeat.set(this.repeat, this.repeat);
      normalTex.anisotropy = this._maxAnisotropy();
      normalTex.needsUpdate = true;
      this.detailMap = detail;
      this.normalMap = normalTex;
      this._disposables.push(detail, normalTex);
      this.loaded = true;
      this.loading = false;
      this._notify();
    }).catch(() => {
      this.loading = false;
      this.failed = true;
      this._notify();
    });
  }

  _maxAnisotropy() {
    try {
      return this._renderer?.capabilities?.getMaxAnisotropy?.() || 1;
    } catch (err) {
      return 1;
    }
  }

  _configureRepeat(tex) {
    const T = this.THREE;
    tex.wrapS = T.RepeatWrapping;
    tex.wrapT = T.RepeatWrapping;
    tex.repeat.set(this.repeat, this.repeat);
    tex.anisotropy = this._maxAnisotropy();
    tex.needsUpdate = true;
  }

  /**
   * 把 CC0 地表照片转为归一化灰度微细节纹理：
   * 均值约 0.88、低对比度，与顶点色相乘后可增加真实颗粒/石砾细节而不改变地形配色。
   */
  _buildDetailFromTexture(srcTexture) {
    const img = srcTexture?.image;
    if (!img || typeof document === 'undefined') return null;
    const size = TerrainTextures.DETAIL_SIZE;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;

    const iw = img.width || img.naturalWidth || size;
    const ih = img.height || img.naturalHeight || size;
    const side = Math.min(iw, ih);
    const sx = (iw - side) / 2;
    const sy = (ih - side) / 2;
    ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);

    const imageData = ctx.getImageData(0, 0, size, size);
    const d = imageData.data;
    const lum = new Float32Array(size * size);
    let sum = 0;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const l = (0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]) / 255;
      lum[p] = l;
      sum += l;
    }
    const mean = sum / Math.max(1, lum.length) || 0.5;
    for (let i = 0, p = 0; i < d.length; i += 4, p++) {
      const centered = (lum[p] - mean) / Math.max(0.05, mean);
      const v = Math.max(0.58, Math.min(1.08, 0.88 + centered * 0.30));
      const c = Math.round(v * 255);
      d[i] = c;
      d[i + 1] = c;
      d[i + 2] = c;
      d[i + 3] = 255;
    }
    ctx.putImageData(imageData, 0, 0);

    const tex = new this.THREE.CanvasTexture(canvas);
    tex.isGeneratedText = true;
    return tex;
  }

  _notify() {
    const callbacks = this._callbacks.splice(0);
    for (const cb of callbacks) {
      try { cb(this); } catch (err) { /* 单个回调失败不影响其他 */ }
    }
  }

  dispose() {
    for (const tex of this._disposables) {
      try { tex.dispose?.(); } catch (err) { /* ignore */ }
    }
    this._disposables = [];
    this.detailMap = null;
    this.normalMap = null;
    this.loaded = false;
    this.loading = false;
    this.failed = false;
    this._callbacks = [];
  }
}

if (typeof window !== 'undefined') {
  window.TerrainTextures = TerrainTextures;
}
