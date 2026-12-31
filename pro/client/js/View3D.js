/**
 * View3D - Three.js 3D视图
 * 简化的3D态势显示
 */
class View3D {
  /** 3D 地形显示用纵向放大比例（仅影响画面与模型贴地采样，不改变仿真高程数据） */
  static TERRAIN_HEIGHT_SCALE = 1.6;

  constructor(containerId) {
    this.containerId = containerId;
    this.container = document.getElementById(containerId);
    this.scene = null;
    this.camera = null;
    this.renderer = null;
    this.entities = new Map();
    this.controls = null;
    this.raycaster = new THREE.Raycaster();
    this.mouse = new THREE.Vector2();
    this.modelLibrary = typeof ModelLibrary !== 'undefined'
      ? new ModelLibrary(THREE, 'assets/models')
      : null;
    this.terrainTextures = typeof TerrainTextures !== 'undefined'
      ? new TerrainTextures(THREE)
      : null;

    // 空战对决可视化
    this.trailLines = new Map();    // entityId -> THREE.Line
    this.missileMeshes = new Map(); // missileId -> THREE.Mesh
    this.effects = [];              // 爆炸等临时特效
    this.followDuel = false;        // 双机跟随相机
    this.followSide = null;         // 单阵营跟随（'red' | 'blue' | null）
    this.cameraMode = 'free';       // 'free' | 'followSide' | 'followDuel'
    this.orbitTarget = new THREE.Vector3(5000, 0, 5000); // 相机轨道中心：缩放/旋转围绕该点
    this.airTargets = [];           // 最近一次更新的空中单位（双机跟随相机用）
    this.allEntities = [];          // 最近一次更新的全部实体（单阵营跟随用）
    this.explodedIds = new Set();   // 已生成爆炸特效的实体
    this.projectiles = [];          // 3D 弹药飞行轨迹
    this.missileTrails = new Map(); // missileId -> 导弹飞行轨迹管
    this.missileTrailHistory = new Map(); // missileId -> 历史点
    this._lastKnownPositions = new Map(); // entityId -> 最近世界坐标（供移除后击杀特效定位）
    this._lastFrameTime = 0;

    this.init();
  }

  init() {
    // 场景
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d1117);

    // 相机 - 初始俯瞰视角，实际聚焦由 fitToEntities / focusEntity 控制
    const aspect = (this.container.clientWidth / this.container.clientHeight) || 1;
    this.camera = new THREE.PerspectiveCamera(45, aspect, 0.5, 60000);
    // 设置相机位置：战场中心上方，斜向俯瞰
    this.camera.position.set(5000, 9500, 8200);
    this.camera.lookAt(this.orbitTarget);

    // 渲染器
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    if (typeof window !== 'undefined') {
      this.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    }
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.setClearColor(0x0d1117, 1);
    this.renderer.shadowMap.enabled = true;
    if (THREE.PCFSoftShadowMap !== undefined) this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.container.appendChild(this.renderer.domElement);

    // 灯光：环境光 + 半球光 + 方向光（覆盖整个战场并投射阴影）
    const ambientLight = new THREE.AmbientLight(0xffffff, 0.26);
    this.scene.add(ambientLight);
    if (THREE.HemisphereLight) {
      this.scene.add(new THREE.HemisphereLight(0xdbe8ff, 0x2b2418, 0.55));
    }

    const dirLight = new THREE.DirectionalLight(0xfff2dd, 1.12);
    dirLight.position.set(2200, 6800, 3200);
    dirLight.target.position.set(5000, 0, 5000);
    dirLight.castShadow = true;
    if (dirLight.shadow?.mapSize?.set) dirLight.shadow.mapSize.set(2048, 2048);
    if (dirLight.shadow?.camera) {
      dirLight.shadow.camera.left = -5600;
      dirLight.shadow.camera.right = 5600;
      dirLight.shadow.camera.top = 5600;
      dirLight.shadow.camera.bottom = -5600;
      dirLight.shadow.camera.near = 100;
      dirLight.shadow.camera.far = 22000;
    }
    dirLight.shadow.bias = -0.0006;
    this.scene.add(dirLight);
    this.scene.add(dirLight.target);
    this.sunLight = dirLight;

    // 地面网格
    this.createGround();

    // 事件
    this.bindEvents();

    // 启动渲染
    this.animate();
  }

  createGround() {
    const width = 10000;
    const depth = 10000;

    this.terrainGroup = new THREE.Group();
    this.terrainGroup.name = 'terrain';

    const geometry = new THREE.PlaneGeometry(width, depth);
    const detailMap = this.terrainTextures?.getDetailMap() || this._createTerrainDetailTexture();
    const material = new THREE.MeshStandardMaterial({
      color: 0x1a2332,
      map: detailMap || null,
      normalMap: this.terrainTextures?.getNormalMap() || null,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.95,
      metalness: 0.02,
      side: THREE.DoubleSide
    });
    const ground = new THREE.Mesh(geometry, material);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(width/2, 0, depth/2);
    ground.receiveShadow = true;
    this.groundMesh = ground;
    this.terrainGroup.add(ground);
    this._bindTerrainTextures();

    const gridHelper = new THREE.GridHelper(width, 10, 0x4a5568, 0x2d3748);
    gridHelper.position.set(width/2, 0.5, depth/2);
    this.terrainGroup.add(gridHelper);

    const edges = new THREE.EdgesGeometry(geometry);
    const lineMaterial = new THREE.LineBasicMaterial({ color: 0x8B949E, linewidth: 2 });
    const border = new THREE.LineSegments(edges, lineMaterial);
    border.rotation.x = -Math.PI / 2;
    border.position.set(width/2, 1, depth/2);
    this.terrainGroup.add(border);

    this.terrainVisible = false;
    this.terrainGroup.visible = false;
    this.scene.add(this.terrainGroup);

    const axesHelper = new THREE.AxesHelper(500);
    axesHelper.position.set(100, 10, 100);
    this.scene.add(axesHelper);
  }

  /**
   * 程序化生成地形细节纹理（零外部资源）：微弱颗粒噪声 + 大尺度明暗起伏，
   * 叠加在顶点色之上，避免大面积纯色显得粗糙/塑料感。
   */
  _createTerrainDetailTexture() {
    if (this._terrainDetailTexture) return this._terrainDetailTexture;
    if (typeof document === 'undefined') return null;
    const size = 128;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    const img = ctx.createImageData(size, size);
    const hash = (x, y) => {
      const n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
      return n - Math.floor(n);
    };
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const fine = hash(x, y);
        const mid = Math.sin(x * 0.19 + Math.cos(y * 0.13) * 2.1) * 0.5 + 0.5;
        const coarse = Math.sin((x + y) * 0.06) * 0.5 + 0.5;
        const v = 0.82 + fine * 0.14 + (mid - 0.5) * 0.05 + (coarse - 0.5) * 0.05;
        const c = Math.max(0, Math.min(255, Math.round(v * 255)));
        const idx = (y * size + x) * 4;
        img.data[idx] = c;
        img.data[idx + 1] = c;
        img.data[idx + 2] = c;
        img.data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(canvas);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(56, 56);
    tex.anisotropy = this.renderer?.capabilities?.getMaxAnisotropy?.() || 1;
    this._terrainDetailTexture = tex;
    return tex;
  }

  /** 采样当前 3D 地形在仿真坐标 (x,y) 处的显示高度（已乘纵向比例） */
  getTerrainElevationAt(x, y) {
    if (!this.terrainData || typeof TerrainStyler === 'undefined') return 0;
    return TerrainStyler.sampleElevation(this.terrainRefined || this.terrainData, x, y) * View3D.TERRAIN_HEIGHT_SCALE;
  }

  /** 是否水面单位（舰艇/潜艇按水面高度放置） */
  isNavalType(entity) {
    if (!entity) return false;
    if (entity.category === 'naval') return true;
    return ['ship', 'submarine', 'destroyer', 'frigate', 'carrier', 'landing_ship']
      .includes(entity.type || entity.equipmentType);
  }

  /**
   * 用服务端地形栅格重建 3D 高程网格与分类着色
   */
  loadTerrain(data) {
    const cols = data?.cols;
    const rows = data?.rows;
    const elevation = data?.elevation;
    const width = data?.width || 10000;
    const depth = data?.height || 10000;
    if (!cols || !rows || !elevation || elevation.length !== cols * rows) return;

    if (this.terrainGroup) {
      this.scene.remove(this.terrainGroup);
      this.terrainGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          if (Array.isArray(obj.material)) obj.material.forEach(m => m.dispose());
          else obj.material.dispose();
        }
      });
    }

    const heightScale = View3D.TERRAIN_HEIGHT_SCALE;
    this.terrainStyle = Object.assign({ mode: 'type', contours: false, interval: 50 }, this.terrainStyle);
    this.terrainData = data;
    this.terrainSlope = TerrainStyler.computeSlopeField(data);
    this.terrainShade = TerrainStyler.computeHillshade(data, this.terrainSlope);

    // 高分辨率连续地形：Catmull-Rom 上采样 + 多尺度微起伏 + 平滑法线/类型混色，消除 50m 栅格平面感
    const refined = typeof TerrainStyler.buildRefinedTerrain === 'function'
      ? TerrainStyler.buildRefinedTerrain(data, {
        factor: 2, detailAmp: 3.0, maxCols: 401, maxRows: 401, coarseSlope: this.terrainSlope
      })
      : null;
    this.terrainRefined = refined;
    let geometry;
    let maxElev = 0;
    if (refined) {
      const rc = refined.cols;
      const rr = refined.rows;
      const total = rc * rr;
      const positions = new Float32Array(total * 3);
      const uvs = new Float32Array(total * 2);
      let p = 0;
      let u = 0;
      for (let r = 0; r < rr; r++) {
        const y = (r / (rr - 1)) * depth;
        for (let c = 0; c < rc; c++) {
          const x = (c / (rc - 1)) * width;
          const idx = r * rc + c;
          const e = refined.elevation[idx] || 0;
          if (e > maxElev) maxElev = e;
          positions[p++] = x;
          positions[p++] = e * heightScale;
          positions[p++] = y;
          uvs[u++] = c / (rc - 1);
          uvs[u++] = r / (rr - 1);
        }
      }
      const indexCount = (rc - 1) * (rr - 1) * 6;
      const indices = total > 65535 ? new Uint32Array(indexCount) : new Uint16Array(indexCount);
      let ii = 0;
      for (let r = 0; r < rr - 1; r++) {
        for (let c = 0; c < rc - 1; c++) {
          const a = r * rc + c;
          const b = a + 1;
          const c2 = a + rc;
          const d = c2 + 1;
          indices[ii++] = a;
          indices[ii++] = c2;
          indices[ii++] = b;
          indices[ii++] = b;
          indices[ii++] = c2;
          indices[ii++] = d;
        }
      }
      geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geometry.setIndex(new THREE.BufferAttribute(indices, 1));
      geometry.computeVertexNormals();
      const colors = typeof TerrainStyler.buildRefinedColors === 'function'
        ? TerrainStyler.buildRefinedColors(refined, this.terrainStyle.mode)
        : TerrainStyler.buildSurfaceColors(data, this.terrainStyle.mode, this.terrainSlope, this.terrainShade);
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    } else {
      geometry = new THREE.PlaneGeometry(width, depth, cols - 1, rows - 1);
      const positions = geometry.attributes.position;
      for (let i = 0; i < positions.count; i++) {
        const e = elevation[i] || 0;
        if (e > maxElev) maxElev = e;
        positions.setZ(i, e * heightScale);
      }
      const colors = TerrainStyler.buildSurfaceColors(data, this.terrainStyle.mode, this.terrainSlope, this.terrainShade);
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
      geometry.computeVertexNormals();
    }
    this.terrainMaxDisplayHeight = maxElev * heightScale;

    const detailMap = this.terrainTextures?.getDetailMap() || this._createTerrainDetailTexture();
    const material = new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: detailMap || null,
      normalMap: this.terrainTextures?.getNormalMap() || null,
      normalScale: new THREE.Vector2(0.7, 0.7),
      roughness: 0.94,
      metalness: 0.02,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    if (refined) {
      // 细分网格直接使用世界坐标 (x, 高程, 仿真y)，无需旋转
      mesh.position.set(0, 0, 0);
    } else {
      mesh.rotation.x = -Math.PI / 2;
      mesh.position.set(width / 2, 0, depth / 2);
    }
    mesh.receiveShadow = true;
    mesh.name = 'terrainMesh';

    this.terrainGroup = new THREE.Group();
    this.terrainGroup.name = 'terrain';
    this.terrainGroup.add(mesh);

    const edges = new THREE.EdgesGeometry(new THREE.PlaneGeometry(width, depth));
    const border = new THREE.LineSegments(
      edges,
      new THREE.LineBasicMaterial({ color: 0x8B949E })
    );
    border.rotation.x = -Math.PI / 2;
    border.position.set(width / 2, Math.max(20, maxElev * heightScale + 12), depth / 2);
    this.terrainGroup.add(border);

    this.groundMesh = mesh;
    this.terrainGroup.visible = this.terrainVisible !== false;
    this.scene.add(this.terrainGroup);
    this._bindTerrainTextures();
    this._rebuildTerrainContours();
  }

  /**
   * 异步加载本地 CC0 地表纹理/法线贴图并绑定到当前地形材质；
   * 未加载完成或失败时继续使用程序化细节纹理，不阻塞地形首帧显示。
   */
  _bindTerrainTextures() {
    if (!this.terrainTextures || !this.groundMesh) return;
    this.terrainTextures.ensureLoaded(this.renderer, () => {
      const mesh = this.groundMesh;
      const mat = mesh?.material;
      if (!mat || Array.isArray(mat) || !mat.isMeshStandardMaterial) return;
      const detail = this.terrainTextures.getDetailMap();
      const normal = this.terrainTextures.getNormalMap();
      if (detail) mat.map = detail;
      if (normal) {
        mat.normalMap = normal;
        if (mat.normalScale?.set) mat.normalScale.set(0.7, 0.7);
      }
      mat.needsUpdate = true;
    });
  }

  /** 移除旧等高线层并释放资源 */
  _removeTerrainContours() {
    if (!this.terrainGroup) return;
    const old = this.terrainGroup.getObjectByName('terrainContours');
    if (!old) return;
    this.terrainGroup.remove(old);
    old.geometry?.dispose?.();
    old.material?.dispose?.();
  }

  /** 按当前样式重建等高线（Marching Squares，世界坐标直接叠加） */
  _rebuildTerrainContours() {
    this._removeTerrainContours();
    if (!this.terrainGroup || !this.terrainData || !this.terrainStyle?.contours) return;
    const contourData = this.terrainRefined || this.terrainData;
    const positions = TerrainStyler.buildContourPositions(contourData, {
      interval: this.terrainStyle.interval,
      heightScale: View3D.TERRAIN_HEIGHT_SCALE,
      yOffset: 1.2
    });
    if (!positions.length) return;
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const material = new THREE.LineBasicMaterial({
      color: 0xf0f6fc,
      transparent: true,
      opacity: 0.38,
      depthWrite: false
    });
    const lines = new THREE.LineSegments(geometry, material);
    lines.name = 'terrainContours';
    lines.renderOrder = 2;
    this.terrainGroup.add(lines);
  }

  /**
   * 切换 3D 地形显示样式：mode = type | elevation | slope，contours 开关，interval 等高距
   * 只重建顶点色与等高线，不重建地形网格
   */
  setTerrainStyle(patch = {}) {
    const next = { ...(this.terrainStyle || {}), ...patch };
    if (!['type', 'elevation', 'slope'].includes(next.mode)) next.mode = 'type';
    next.interval = Math.max(5, Number(next.interval) || 50);
    next.contours = !!next.contours;
    this.terrainStyle = next;
    if (!this.terrainData || !this.groundMesh) return false;

    const colors = (this.terrainRefined && typeof TerrainStyler.buildRefinedColors === 'function')
      ? TerrainStyler.buildRefinedColors(this.terrainRefined, next.mode)
      : TerrainStyler.buildSurfaceColors(
        this.terrainData, next.mode, this.terrainSlope, this.terrainShade
      );
    const geometry = this.groundMesh.geometry;
    const attr = geometry.getAttribute('color');
    if (attr && attr.array && attr.array.length === colors.length) {
      attr.array.set(colors);
      attr.needsUpdate = true;
    } else {
      geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    }
    this._rebuildTerrainContours();
    return true;
  }

  setTerrainVisible(show) {
    this.terrainVisible = !!show;
    if (this.terrainGroup) this.terrainGroup.visible = this.terrainVisible;
  }

  /**
   * 将相机调整到能完整看到仿真区域边界的俯瞰视角
   */
  fitAreaBounds(width = 10000, depth = 10000) {
    if (!this.camera) return;
    const aspect = this.camera.aspect || 1;
    const vFov = (this.camera.fov * Math.PI) / 180;
    const dist = Math.max(
      depth / (2 * Math.tan(vFov / 2)),
      width / (2 * Math.tan(vFov / 2) * aspect)
    ) * 1.15;
    const cx = width / 2;
    const cz = depth / 2;
    this.orbitTarget.set(cx, 0, cz);
    this.camera.position.set(cx, dist * 0.95, cz + dist * 0.35);
    this.camera.lookAt(this.orbitTarget);
  }

  /**
   * 归一化单个装备视觉描述符：兼容数据库条目（{ visual: {...} }）与扁平结构
   * 返回 { model, scale, lod }；无可渲染模型时返回 null
   */
  static normalizeModelDescriptor(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const visual = raw.visual && typeof raw.visual === 'object' ? raw.visual : raw;
    const model = typeof visual.model === 'string' && visual.model.trim()
      ? visual.model.trim()
      : null;
    const lod = Array.isArray(visual.lod)
      ? visual.lod.filter(level => (typeof level === 'string' && level.trim()) ||
        (level && typeof level === 'object' && (level.model || level.url)))
      : [];
    if (!model && lod.length === 0) return null;
    const scale = Number(visual.scale);
    return {
      model,
      scale: Number.isFinite(scale) && scale > 0 ? scale : 1,
      lod
    };
  }

  static normalizeModelDescriptors(descriptors = {}) {
    const normalized = {};
    for (const [key, raw] of Object.entries(descriptors || {})) {
      const descriptor = View3D.normalizeModelDescriptor(raw);
      if (descriptor) normalized[key] = descriptor;
    }
    return normalized;
  }

  /**
   * 只保存装备视觉描述，模型在实体首次出现时按需加载
   */
  setModelDescriptors(descriptors = {}) {
    this.modelDescriptors = View3D.normalizeModelDescriptors(descriptors);
  }

  /**
   * 兼容旧调用：不再启动时加载全部模型
   */
  async loadModels(descriptors = {}) {
    this.setModelDescriptors(descriptors);
    return [];
  }

  /**
   * 确保某个装备模型已加载（支持描述符中的多级 LOD），失败时保留降级几何体
   */
  async ensureModel(equipmentType) {
    if (!equipmentType || !this.modelLibrary || this.modelLibrary.has(equipmentType)) return false;
    const descriptor = this.modelDescriptors?.[equipmentType];
    if (!descriptor || (!descriptor.model && !(Array.isArray(descriptor.lod) && descriptor.lod.length))) return false;
    if (!this.modelLibrary.getLoader()) {
      if (!this._modelLoaderWarned) {
        this._modelLoaderWarned = true;
        console.warn('[View3D] THREE.GLTFLoader 不可用，装备模型将继续使用降级几何体');
      }
      return false;
    }
    const model = await this.modelLibrary.loadDescriptor(equipmentType, descriptor);
    if (model) this.onModelsLoaded?.();
    return !!model;
  }

  createEntityMesh(entity) {
    const color = entity.side === 'red' ? 0xdc3545 : 0x007bff;
    const group = new THREE.Group();
    // 模型/降级几何体统一放在 visualBody 中，便于远距离自适应放大而不影响血条与射程圈
    const visualBody = new THREE.Group();
    visualBody.name = 'visualBody';

    // 主体：优先使用已加载的 GLB 装备模型
    let geometry, material, mesh;
    let modelInstance = null;
    if (entity.equipmentType && this.modelLibrary && !this.modelLibrary.has(entity.equipmentType)) {
      this.ensureModel(entity.equipmentType);
    }
    if (entity.equipmentType && this.modelLibrary && this.modelLibrary.has(entity.equipmentType)) {
      modelInstance = this.modelLibrary.createInstance(entity.equipmentType);
      if (modelInstance) {
        const descriptorScale = Number(this.modelDescriptors?.[entity.equipmentType]?.scale);
        const scale = (Number.isFinite(descriptorScale) && descriptorScale > 0)
          ? descriptorScale
          : (entity.visual?.scale || 1);
        modelInstance.scale.setScalar(scale);
        // 将模型底部对齐到局部 y=0（地面/舰艇贴地），空中单位以模型中心为基准
        try {
          const box = new THREE.Box3().setFromObject(modelInstance);
          if (Number.isFinite(box.min.y) && Number.isFinite(box.max.y)) {
            if (this.isAirType(entity)) {
              modelInstance.position.y -= (box.min.y + box.max.y) / 2;
            } else {
              modelInstance.position.y -= box.min.y;
            }
          }
        } catch (err) { /* 包围盒不可用时保持原原点 */ }
        const tint = entity.side === 'red'
          ? new THREE.Color(0xffb3b0)
          : entity.side === 'blue'
            ? new THREE.Color(0xb3d4ff)
            : null;
        if (tint) {
          modelInstance.traverse(child => {
            if (child.isMesh && child.material?.color) child.material.color.multiply(tint);
          });
        }
        visualBody.add(modelInstance);
      }
    }

    if (!modelInstance) switch (entity.type) {
      case 'tank':
        geometry = new THREE.BoxGeometry(20, 10, 30);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 5;

        // 炮塔
        const turretGeo = new THREE.BoxGeometry(12, 8, 15);
        const turret = new THREE.Mesh(turretGeo, material);
        turret.position.y = 10;
        visualBody.add(mesh, turret);
        break;

      case 'infantry':
        geometry = new THREE.ConeGeometry(5, 15, 8);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        visualBody.add(mesh);
        break;

      case 'plane':
      case 'air':
      case 'fighter':
      case 'fighter_heavy':
      case 'fighter_light':
      case 'bomber':
      case 'helicopter':
      case 'uav':
      case 'awacs':
        this.buildAircraft(visualBody, entity, color);
        break;

      case 'ship':
        geometry = new THREE.BoxGeometry(40, 15, 80);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        visualBody.add(mesh);
        break;

      default:
        geometry = new THREE.BoxGeometry(15, 15, 15);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        visualBody.add(mesh);
    }
    group.add(visualBody);

    // 估算单位视觉高度，供血条位置与相机聚焦距离使用
    let visualHeight = 0;
    if (group.children.length > 0 && THREE.Box3) {
      try {
        const bounds = new THREE.Box3().setFromObject(group);
        if (Number.isFinite(bounds.min.y) && Number.isFinite(bounds.max.y)) {
          visualHeight = Math.max(0, bounds.max.y - bounds.min.y);
        }
      } catch (err) { visualHeight = 0; }
    }

    // 健康指示器（相对模型尺寸做小，位置随模型高度变化，避免近景时大面积遮挡模型）
    const hpPercent = entity.hp / (entity.maxHp || entity.hp);
    const hpWidth = Math.max(6, Math.min(16, visualHeight * 0.55 || 8));
    const hpThick = Math.max(0.6, Math.min(1.8, visualHeight * 0.08 || 1));
    const hpBarGeo = new THREE.BoxGeometry(hpWidth, hpThick, hpThick);
    const hpBarMat = new THREE.MeshBasicMaterial({
      color: hpPercent > 0.5 ? 0x35c759 : hpPercent > 0.25 ? 0xf0c419 : 0xe5484d
    });
    const hpBar = new THREE.Mesh(hpBarGeo, hpBarMat);
    hpBar.name = 'hpBar';
    hpBar.position.y = visualHeight > 0 ? visualHeight + Math.max(2, visualHeight * 0.25) : 25;
    hpBar.scale.x = hpPercent;
    hpBar.userData.noShadow = true;
    group.add(hpBar);

    // 空中单位不绘制地面射程圈（避免超大圈遮挡态势）
    const isAircraft = this.isAirType(entity);

    // 射程圈（可选，贴合地形表面）
    if (entity.range && !isAircraft) {
      const rangeGeo = new THREE.CircleGeometry(entity.range, 32);
      const rangeMat = new THREE.MeshBasicMaterial({
        color: color,
        transparent: true,
        opacity: 0.1,
        side: THREE.DoubleSide
      });
      const rangeCircle = new THREE.Mesh(rangeGeo, rangeMat);
      rangeCircle.rotation.x = -Math.PI / 2;
      rangeCircle.position.y = 0.8;
      rangeCircle.name = 'range';
      rangeCircle.userData.noShadow = true;
      group.add(rangeCircle);
    }

    group.traverse(obj => {
      if (!obj.isMesh) return;
      if (obj.userData?.noShadow) {
        obj.castShadow = false;
        return;
      }
      obj.castShadow = true;
      if (obj.userData?.fromModel) obj.receiveShadow = true;
    });
    group.userData = {
      entityId: entity.id,
      visualHeight,
      visualBody,
      baseVisualHeight: visualHeight,
      visualScale: 1,
      ...(modelInstance ? { modelKey: entity.equipmentType } : {})
    };

    return group;
  }

  /** 创建“已击毁”3D 标牌（红色叉号 + 文案，始终面向相机） */
  _createDestroyedMarker() {
    if (typeof document === 'undefined') return null;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 256;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.lineCap = 'round';
    ctx.strokeStyle = 'rgba(0,0,0,0.8)';
    ctx.lineWidth = 42;
    ctx.beginPath();
    ctx.arc(128, 108, 82, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#ff3b30';
    ctx.lineWidth = 28;
    ctx.beginPath();
    ctx.arc(128, 108, 82, 0, Math.PI * 2);
    ctx.stroke();

    const drawCross = (lineWidth, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = lineWidth;
      ctx.beginPath();
      ctx.moveTo(82, 62);
      ctx.lineTo(174, 154);
      ctx.moveTo(174, 62);
      ctx.lineTo(82, 154);
      ctx.stroke();
    };
    drawCross(46, 'rgba(0,0,0,0.82)');
    drawCross(28, '#ff453a');

    ctx.font = 'bold 34px "Microsoft YaHei", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.85)';
    ctx.strokeText('已击毁', 128, 224);
    ctx.fillStyle = '#ff7b72';
    ctx.fillText('已击毁', 128, 224);

    const tex = new THREE.CanvasTexture(canvas);
    tex.isGeneratedText = true;
    const material = new THREE.SpriteMaterial({
      map: tex, transparent: true, depthTest: false, depthWrite: false
    });
    const sprite = new THREE.Sprite(material);
    sprite.name = 'destroyedMarker';
    sprite.renderOrder = 28;
    sprite.visible = false;
    return sprite;
  }

  /** 同步击毁外观：隐藏血条、模型变暗半透明，并显示红色叉号“已击毁”标牌 */
  _syncDestroyedVisual(mesh, entity) {
    if (!mesh) return;
    const destroyed = (entity.hp ?? 1) <= 0 || entity.status === 'destroyed' || entity.isDestroyed;
    const prev = mesh.userData.destroyedState === true;
    if (destroyed === prev) return;
    mesh.userData.destroyedState = destroyed;

    const hpBar = mesh.getObjectByName('hpBar');
    const body = mesh.userData.visualBody;
    if (destroyed) {
      if (hpBar) hpBar.visible = false;
      if (body) {
        body.traverse(child => {
          if (!child.isMesh || !child.material) return;
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach(m => {
            if (!m) return;
            if (m.userData._origOpacity === undefined) m.userData._origOpacity = m.opacity ?? 1;
            if (m.userData._origColor === undefined && m.color?.clone) m.userData._origColor = m.color.clone();
            m.transparent = true;
            m.opacity = Math.min(m.userData._origOpacity, 0.55);
            if (m.color?.multiplyScalar) m.color.multiplyScalar(0.55);
          });
        });
      }
      let marker = mesh.getObjectByName('destroyedMarker');
      if (!marker) {
        marker = this._createDestroyedMarker();
        if (marker) mesh.add(marker);
      }
      if (marker) marker.visible = true;
    } else {
      if (hpBar) hpBar.visible = true;
      if (body) {
        body.traverse(child => {
          if (!child.isMesh || !child.material) return;
          const mats = Array.isArray(child.material) ? child.material : [child.material];
          mats.forEach(m => {
            if (!m) return;
            if (m.userData._origOpacity !== undefined) m.opacity = m.userData._origOpacity;
            if (m.userData._origColor?.clone && m.color?.copy) m.color.copy(m.userData._origColor);
          });
        });
      }
      const marker = mesh.getObjectByName('destroyedMarker');
      if (marker) marker.visible = false;
    }
  }

  /**
   * 远距离最小屏幕尺寸自适应：模型拉远时自动放大（最多 5 倍），
   * 保证 10km 战场总览下装备/人物仍可辨认；靠近后平滑恢复真实比例。
   * 只缩放 visualBody，不影响单位位置、贴地高度、血条定位与射程圈。
   */
  updateAdaptiveModelScale() {
    if (!this.camera || !this.entities.size) return;
    const viewportH = this.container?.clientHeight || 700;
    const tanHalfFov = Math.tan((this.camera.fov * Math.PI / 180) / 2) || 0.414;
    const MIN_SCREEN_H = 18; // 期望的最小屏幕像素高度
    for (const mesh of this.entities.values()) {
      const body = mesh.userData?.visualBody;
      const baseH = mesh.userData?.baseVisualHeight || 0;
      if (body && baseH) {
        const dist = this.camera.position.distanceTo(mesh.position);
        const desiredWorldH = dist * 2 * tanHalfFov * (MIN_SCREEN_H / Math.max(1, viewportH));
        const factor = Math.max(1, Math.min(5, desiredWorldH / baseH));
        if (Math.abs(factor - (mesh.userData.visualScale || 1)) > 0.02) {
          body.scale.setScalar(factor);
          mesh.userData.visualScale = factor;
          const hpBar = mesh.getObjectByName('hpBar');
          if (hpBar) hpBar.position.y = baseH * factor + Math.max(2, baseH * factor * 0.25);
        }
      }
      // 击毁标牌始终位于模型上方并保持屏幕可读尺寸
      if (mesh.userData?.destroyedState) {
        const marker = mesh.getObjectByName('destroyedMarker');
        if (marker) {
          const factor = mesh.userData?.visualScale || 1;
          const h = (mesh.userData?.visualHeight || 8) * factor;
          marker.position.set(0, h + Math.max(14, h * 0.55), 0);
          const dist = this.camera.position.distanceTo(mesh.position);
          const size = Math.max(16, Math.min(120, dist * 0.14));
          marker.scale.set(size, size, 1);
          marker.visible = true;
        }
      }
    }
  }

  // ====== 空战可视化 ======

  // 判断是否空中单位
  isAirType(entity) {
    if (!entity) return false;
    if (entity.category === 'air') return true;
    return ['fighter', 'fighter_heavy', 'fighter_light', 'plane', 'air', 'bomber', 'helicopter', 'uav', 'awacs']
      .includes(entity.type || entity.equipmentType);
  }

  /**
   * 构建战机模型（机头指向 +X，机翼沿 ±Z 展开）
   * 尺寸按可视化需要放大，便于在 10km 级战场中观察
   */
  buildAircraft(group, entity, color) {
    const dark = entity.side === 'red' ? 0x7a1a1f : 0x0f3f7a;
    const bodyMat = new THREE.MeshPhongMaterial({ color });
    const wingMat = new THREE.MeshPhongMaterial({ color: dark });

    // 机身
    const fuselageGeo = new THREE.CylinderGeometry(16, 24, 240, 12);
    fuselageGeo.rotateZ(-Math.PI / 2);
    const fuselage = new THREE.Mesh(fuselageGeo, bodyMat);
    group.add(fuselage);

    // 机头锥
    const noseGeo = new THREE.ConeGeometry(16, 70, 12);
    noseGeo.rotateZ(-Math.PI / 2);
    const nose = new THREE.Mesh(noseGeo, bodyMat);
    nose.position.x = 150;
    group.add(nose);

    // 主翼
    const wingGeo = new THREE.BoxGeometry(70, 7, 280);
    const wing = new THREE.Mesh(wingGeo, wingMat);
    wing.position.set(-10, 0, 0);
    group.add(wing);

    // 平尾
    const tailGeo = new THREE.BoxGeometry(40, 6, 120);
    const tail = new THREE.Mesh(tailGeo, wingMat);
    tail.position.set(-100, 0, 0);
    group.add(tail);

    // 垂尾
    const finGeo = new THREE.BoxGeometry(50, 70, 7);
    const fin = new THREE.Mesh(finGeo, wingMat);
    fin.position.set(-105, 35, 0);
    group.add(fin);

    // 尾焰（远距离也能看到航向）
    const flameGeo = new THREE.ConeGeometry(13, 45, 8);
    flameGeo.rotateZ(Math.PI / 2);
    const flame = new THREE.Mesh(flameGeo, new THREE.MeshBasicMaterial({
      color: 0xffa500, transparent: true, opacity: 0.75
    }));
    flame.position.x = -150;
    flame.name = 'flame';
    group.add(flame);
  }

  /** 构造加粗管状轨迹几何（线宽在 WebGL 中受限，Tube 更醒目） */
  _buildTrailGeometry(points, radius = 4) {
    if (!points || points.length < 2) return null;
    const pts = points.map(p => (p.isVector3 ? p.clone() : new THREE.Vector3(p[0], p[1], p[2])));
    let curve;
    if (pts.length === 2) {
      curve = typeof THREE.LineCurve3 === 'function'
        ? new THREE.LineCurve3(pts[0], pts[1])
        : new THREE.CatmullRomCurve3(pts);
    } else {
      curve = new THREE.CatmullRomCurve3(pts);
    }
    const segments = Math.min(140, Math.max(2, (pts.length - 1) * 3));
    return new THREE.TubeGeometry(curve, segments, Math.max(0.8, radius), 5, false);
  }

  /**
   * 更新空战可视化：加粗航迹、导弹弹体、导弹自身飞行轨迹
   * 击杀爆炸统一由战斗事件处理，避免重复生成。
   */
  updateDuelVisuals(missiles = [], trails = [], entities = []) {
    if (!this.scene) return;

    // ---- 航迹 ----
    const activeTrailIds = new Set();
    for (const trail of trails) {
      if (!trail || !Array.isArray(trail.points) || trail.points.length < 2) continue;
      activeTrailIds.add(trail.entityId);

      const pts = trail.points.map(p => new THREE.Vector3(p[0], p[2] || 0, p[1]));
      const geometry = this._buildTrailGeometry(pts, 5);
      if (!geometry) continue;
      const entityMeta = entities.find(e => e.id === trail.entityId);
      const color = entityMeta?.side === 'blue' ? 0x4dabf7 : 0xff6b6b;

      let mesh = this.trailLines.get(trail.entityId);
      if (!mesh) {
        mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
          color, transparent: true, opacity: 0.72, depthWrite: false
        }));
        mesh.userData.entityId = trail.entityId;
        this.scene.add(mesh);
        this.trailLines.set(trail.entityId, mesh);
      } else {
        mesh.geometry.dispose();
        mesh.geometry = geometry;
        mesh.material.color.setHex(color);
      }
    }
    for (const [id, mesh] of this.trailLines) {
      if (!activeTrailIds.has(id)) {
        this._disposeObject(mesh);
        this.trailLines.delete(id);
      }
    }

    // ---- 导弹 ----
    const activeMissileIds = new Set();
    for (const m of missiles) {
      if (!m || !m.id) continue;
      activeMissileIds.add(m.id);

      let mesh = this.missileMeshes.get(m.id);
      if (!mesh) {
        const geo = new THREE.ConeGeometry(14, 72, 10);
        geo.rotateZ(-Math.PI / 2);
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: m.side === 'blue' ? 0xaad8ff : 0xffc0b8
        }));
        mesh.userData.missileId = m.id;
        this.scene.add(mesh);
        this.missileMeshes.set(m.id, mesh);
      }
      const pos = new THREE.Vector3(m.x, m.z || 0, m.y);
      mesh.position.copy(pos);
      mesh.rotation.set(0, -(m.heading || 0) * Math.PI / 180, 0);

      // 记录导弹自身飞行轨迹（弥补仅有载机尾迹时的不可见问题）
      let hist = this.missileTrailHistory.get(m.id);
      if (!hist) { hist = []; this.missileTrailHistory.set(m.id, hist); }
      const last = hist[hist.length - 1];
      if (!last || last.distanceTo(pos) > 3) {
        hist.push(pos.clone());
        if (hist.length > 60) hist.shift();
      }
      if (hist.length >= 2) {
        const geo = this._buildTrailGeometry(hist, 3.2);
        if (geo) {
          let trailMesh = this.missileTrails.get(m.id);
          if (!trailMesh) {
            trailMesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
              color: 0xffb347, transparent: true, opacity: 0.88,
              depthWrite: false, blending: THREE.AdditiveBlending
            }));
            this.scene.add(trailMesh);
            this.missileTrails.set(m.id, trailMesh);
          } else {
            trailMesh.geometry.dispose();
            trailMesh.geometry = geo;
          }
        }
      }
    }
    for (const [id, mesh] of this.missileMeshes) {
      if (!activeMissileIds.has(id)) {
        this._disposeObject(mesh);
        this.missileMeshes.delete(id);
        this.missileTrailHistory.delete(id);
        const trailMesh = this.missileTrails.get(id);
        if (trailMesh) {
          this._disposeObject(trailMesh);
          this.missileTrails.delete(id);
        }
      }
    }
  }

  /** 统一释放场景对象（对象可能直接挂在 scene 下，也可能是 Group） */
  _disposeObject(obj) {
    if (!obj) return;
    this.scene?.remove(obj);
    obj.traverse?.(child => {
      if (!child.isSprite && child.geometry) child.geometry.dispose?.();
      const mats = Array.isArray(child.material) ? child.material : [child.material];
      mats.forEach(m => {
        if (!m) return;
        if (m.map?.isGeneratedText) m.map.dispose?.();
        m.dispose?.();
      });
    });
  }

  /** 生成爆炸特效：闪光 + 火球 + 冲击波环 + 烟团（击杀时更大更持久） */
  createExplosion(x, y, z, options = {}) {
    if (!this.scene) return;
    const baseSize = Math.max(6, Number(options.size) || 16);
    const isKill = !!options.kill;
    const life = Number(options.life) || (isKill ? 2.2 : 1.1);
    const group = new THREE.Group();
    group.position.set(x, Math.max(0, y), z);

    const sphereGeo = new THREE.SphereGeometry(1, 12, 10);
    const flashMat = new THREE.MeshBasicMaterial({
      color: 0xfff1b8, transparent: true, opacity: 1,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const flash = new THREE.Mesh(sphereGeo, flashMat);

    const fireMat = new THREE.MeshBasicMaterial({
      color: isKill ? 0xff4a1c : 0xff8a3c, transparent: true, opacity: 0.95,
      blending: THREE.AdditiveBlending, depthWrite: false
    });
    const fire = new THREE.Mesh(sphereGeo, fireMat);

    const ringGeo = new THREE.RingGeometry(0.72, 1, 32);
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffd18a, transparent: true, opacity: 0.85,
      side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false
    });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = 1.2;
    group.add(flash, fire, ring);

    const smokes = [];
    const smokeCount = isKill ? 5 : 2;
    for (let i = 0; i < smokeCount; i++) {
      const smokeMat = new THREE.MeshBasicMaterial({
        color: 0x262626, transparent: true, opacity: 0.55, depthWrite: false
      });
      const puff = new THREE.Mesh(sphereGeo, smokeMat);
      const ang = (i / smokeCount) * Math.PI * 2 + Math.random() * 0.8;
      const rad = baseSize * (0.3 + Math.random() * 0.45);
      puff.userData.vel = new THREE.Vector3(
        Math.cos(ang) * rad,
        baseSize * (0.45 + Math.random() * 0.5),
        Math.sin(ang) * rad
      );
      group.add(puff);
      smokes.push(puff);
    }

    group.userData = {
      life,
      maxLife: life,
      onUpdate: (fx, dt, remain) => {
        const t = 1 - remain / life;
        const ease = 1 - Math.pow(1 - Math.min(1, t * 1.8), 2);
        flash.scale.setScalar(baseSize * (0.35 + ease * (isKill ? 2.3 : 1.25)));
        flashMat.opacity = Math.max(0, 1 - t * 2.4);
        fire.scale.setScalar(baseSize * (0.25 + ease * (isKill ? 2.4 : 1.5)));
        fireMat.opacity = Math.max(0, 0.95 * (1 - t * 1.3));
        ring.scale.setScalar(baseSize * (0.6 + t * (isKill ? 4.2 : 2.4)));
        ringMat.opacity = Math.max(0, 0.85 * (1 - t * 1.8));
        for (const puff of smokes) {
          puff.position.addScaledVector(puff.userData.vel, dt);
          puff.scale.setScalar(baseSize * (0.22 + t * 0.7));
          puff.material.opacity = Math.max(0, 0.5 * (1 - t));
        }
      }
    };
    this.scene.add(group);
    this.effects.push(group);
  }

  /** 生成 3D 飘字提示（伤害数值 / 击杀 / 未命中） */
  createFloatingText(text, color, x, y, z, options = {}) {
    if (!this.scene || typeof document === 'undefined') return;
    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 96;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.font = 'bold 42px "Microsoft YaHei", "Segoe UI", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineWidth = 8;
    ctx.strokeStyle = 'rgba(0,0,0,0.78)';
    ctx.strokeText(text, 128, 48);
    ctx.fillStyle = color || '#ffffff';
    ctx.fillText(text, 128, 48);

    const tex = new THREE.CanvasTexture(canvas);
    tex.isGeneratedText = true;
    const material = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false, depthWrite: false });
    const sprite = new THREE.Sprite(material);
    sprite.position.set(x, y, z);
    sprite.renderOrder = 20;
    const life = Number(options.life) || 1.1;
    const startY = y;
    const rise = Number(options.rise) || 18;
    sprite.userData = {
      life,
      maxLife: life,
      onUpdate: (fx, dt, remain) => {
        const t = 1 - remain / life;
        fx.position.y = startY + t * rise;
        const dist = this.camera ? this.camera.position.distanceTo(fx.position) : 800;
        const size = Math.max(10, Math.min(140, dist * 0.055));
        fx.scale.set(size, size * 0.375, 1);
        fx.material.opacity = t < 0.75 ? 1 : Math.max(0, (1 - t) / 0.25);
      }
    };
    this.scene.add(sprite);
    this.effects.push(sprite);
  }

  /** 推进临时特效（爆炸/飘字/目标指示线等） */
  updateEffects(dt = 0.03) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.userData.life -= dt;
      if (typeof fx.userData.onUpdate === 'function') {
        fx.userData.onUpdate(fx, dt, Math.max(0, fx.userData.life));
      } else {
        const t = Math.max(0, fx.userData.life / (fx.userData.maxLife || 1.6));
        const scale = 1 + (1 - t) * 3;
        fx.scale.setScalar(scale);
        if (fx.material) fx.material.opacity = t * 0.9;
      }
      if (fx.userData.life <= 0) {
        this._disposeObject(fx);
        this.effects.splice(i, 1);
      }
    }
  }

  /** 实体世界坐标（模型中心）；优先实时网格，其次最近已知位置，最后按状态推算 */
  _entityWorldPoint(entityOrId, options = {}) {
    const entity = typeof entityOrId === 'string'
      ? (this.allEntities || []).find(e => e.id === entityOrId)
      : entityOrId;
    const id = entity?.id || (typeof entityOrId === 'string' ? entityOrId : null);
    const mesh = id ? this.entities.get(id) : null;
    if (mesh) {
      const factor = mesh.userData?.visualScale || 1;
      const h = (mesh.userData?.visualHeight || 8) * factor;
      return new THREE.Vector3(mesh.position.x, mesh.position.y + h * 0.5, mesh.position.z);
    }
    const cached = id ? this._lastKnownPositions.get(id) : null;
    if (cached) return cached.clone();
    if (!entity) return null;
    const x = Number(entity.x) || 0;
    const y = Number(entity.y) || 0;
    let wy;
    if (this.isAirType(entity)) wy = Number(entity.z) || 50;
    else if (this.isNavalType(entity)) wy = 4.2;
    else wy = this.getTerrainElevationAt(x, y) + (options.ground ? 2 : 5);
    return new THREE.Vector3(x, wy, y);
  }

  /** 依据攻击者装备与事件类型推断弹药表现类型 */
  _resolveWeaponType(attacker, event, dist = 0) {
    const eq = attacker?.equipmentType || attacker?.type || '';
    const type = String(event?.type || '');
    if (type.startsWith('missile') || ['fighter', 'fighter_heavy', 'fighter_light', 'bomber', 'helicopter', 'uav', 'awacs'].includes(eq)) {
      return 'missile';
    }
    if (eq === 'artillery' || dist > 1800) return 'artillery';
    if (eq === 'tank') return 'shell';
    return 'bullet';
  }

  /** 创建空战/远程目标指示虚线（发射导弹时显示谁在打击谁） */
  _createTargetLine(start, end, side) {
    const color = side === 'red' ? 0xff8a80 : 0x79c0ff;
    const geometry = new THREE.BufferGeometry().setFromPoints([start.clone(), end.clone()]);
    const material = new THREE.LineDashedMaterial({
      color, transparent: true, opacity: 0.55, dashSize: 22, gapSize: 12, depthWrite: false
    });
    const line = new THREE.Line(geometry, material);
    line.computeLineDistances?.();
    const life = 1.0;
    line.userData = {
      life,
      maxLife: life,
      onUpdate: (fx, dt, remain) => { fx.material.opacity = 0.55 * (remain / life); }
    };
    this.scene.add(line);
    this.effects.push(line);
  }

  /** 创建飞行中的弹药（弧线/近直线轨迹） */
  _createProjectile({ start, end, targetId, color, weaponType, duration, attackerSide, hit, damage, isKill }) {
    if (!this.scene || !start || !end) return null;
    const radius = weaponType === 'bullet' ? 2.2 : (weaponType === 'missile' ? 4.2 : (weaponType === 'artillery' ? 5 : 3.2));
    const geometry = new THREE.SphereGeometry(radius, 10, 8);
    const material = new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 1 });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.copy(start);
    mesh.userData.noPick = true;
    this.scene.add(mesh);

    const trailGeometry = new THREE.BufferGeometry();
    const positions = new Float32Array(3 * 32);
    trailGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    trailGeometry.setDrawRange(0, 0);
    const trailMaterial = new THREE.LineBasicMaterial({
      color, transparent: true, opacity: 0.9, blending: THREE.AdditiveBlending, depthWrite: false
    });
    const trail = new THREE.Line(trailGeometry, trailMaterial);
    trail.frustumCulled = false;
    this.scene.add(trail);

    const dist = start.distanceTo(end);
    const arc = weaponType === 'artillery' ? Math.min(700, dist * 0.22) : (weaponType === 'bullet' ? dist * 0.015 + 2 : dist * 0.05 + 4);
    return {
      mesh, trail, start: start.clone(), end: end.clone(), targetId, color, weaponType,
      duration: Math.max(0.25, duration), elapsed: 0, attackerSide, hit, damage, isKill, arc,
      history: [start.clone()]
    };
  }

  /** 推进所有飞行弹药：弧线飞行、尾迹、到达后爆炸/击杀效果 */
  updateProjectiles(dt = 0.03) {
    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i];
      p.elapsed += dt;
      const t = Math.max(0, Math.min(1, p.elapsed / p.duration));
      if (p.targetId) {
        const cur = this._entityWorldPoint(p.targetId, { ground: p.weaponType === 'artillery' });
        if (cur) p.end.copy(cur);
      }
      const control = p.start.clone().add(p.end).multiplyScalar(0.5);
      control.y += p.arc * 2;
      const curve = new THREE.QuadraticBezierCurve3(p.start, control, p.end);
      const point = curve.getPoint(t);
      p.mesh.position.copy(point);
      const pulse = 1 + Math.sin(p.elapsed * 34) * 0.18;
      p.mesh.scale.setScalar(pulse);

      p.history.push(point.clone());
      if (p.history.length > 32) p.history.shift();
      const attr = p.trail.geometry.attributes.position;
      const count = Math.min(p.history.length, attr.count);
      for (let k = 0; k < count; k++) {
        const hp = p.history[k];
        attr.setXYZ(k, hp.x, hp.y, hp.z);
      }
      attr.needsUpdate = true;
      p.trail.geometry.setDrawRange(0, count);

      if (t >= 1) {
        if (p.hit) {
          const targetEntity = (this.allEntities || []).find(e => e.id === p.targetId);
          const targetMax = targetEntity?.maxHp || 100;
          const damagePct = p.damage / Math.max(1, targetMax);
          if (p.isKill) {
            this._createDestructionEffect(p.end, p.attackerSide, p.targetId);
          } else {
            const size = damagePct > 0.3 ? 16 : damagePct > 0.1 ? 12 : 8;
            this.createExplosion(p.end.x, p.end.y, p.end.z, { size });
            if (p.damage > 0) {
              this.createFloatingText(
                `-${Math.round(p.damage)}`,
                p.attackerSide === 'red' ? '#ff9b93' : '#8fcaff',
                p.end.x, p.end.y + 10, p.end.z, { rise: 16 }
              );
            }
          }
        } else {
          this.createExplosion(p.end.x, p.end.y - 3, p.end.z, { size: 5, life: 0.65 });
          this.createFloatingText('未命中', '#c2cad6', p.end.x, p.end.y + 10, p.end.z, { rise: 12, life: 0.9 });
        }
        this._disposeObject(p.trail);
        this._disposeObject(p.mesh);
        this.projectiles.splice(i, 1);
      }
    }
  }

  /** 击杀/击毁效果：主爆炸 + 二次殉爆 + 飘字 */
  _createDestructionEffect(point, side, victimId) {
    if (!point) return;
    if (victimId && this.explodedIds.has(victimId)) return;
    if (victimId) this.explodedIds.add(victimId);
    this.createExplosion(point.x, point.y, point.z, { size: 26, kill: true, life: 2.2 });
    this.createFloatingText('击杀!', '#ffd166', point.x, point.y + 18, point.z, { rise: 28, life: 1.5 });
    this.createExplosion(point.x + 7, point.y + 2, point.z - 5, { size: 12, life: 1.35 });
    this.createExplosion(point.x - 6, point.y, point.z + 6, { size: 10, life: 1.25 });
  }

  /**
   * 批量处理战斗事件：同批次里已有攻击事件的击杀目标不再重复生成击杀爆炸
   */
  handleCombatEvents(events = [], entities = []) {
    if (!Array.isArray(events) || events.length === 0) return;
    const attacked = new Set();
    for (const ev of events) {
      if (!ev || ev.type === 'flare' || ev.type === 'missile_expired' || ev.type === 'kill' || ev.type === 'missile_launch') continue;
      const targetId = ev.target || ev.victim;
      if (targetId && (ev.attacker || ev.killer)) attacked.add(targetId);
    }
    for (const ev of events) {
      if (!ev || ev.type === 'flare' || ev.type === 'missile_expired') continue;
      if (ev.type === 'kill') {
        const victimId = ev.victim || ev.target;
        if (victimId && attacked.has(victimId)) continue;
      }
      this.handleCombatEvent(ev, entities);
    }
  }

  /** 处理单条战斗事件：弹药轨迹、命中爆炸、击杀特效、导弹发射指示 */
  handleCombatEvent(event, entities = []) {
    if (!this.scene || !event) return;
    if (event.type === 'flare' || event.type === 'missile_expired') return;
    const attackerId = event.attacker || event.killer;
    const targetId = event.target || event.victim;
    const attacker = (entities || []).find(e => e.id === attackerId) || (this.allEntities || []).find(e => e.id === attackerId);
    const target = (entities || []).find(e => e.id === targetId) || (this.allEntities || []).find(e => e.id === targetId);
    const start = this._entityWorldPoint(attackerId, { center: true });
    const end = this._entityWorldPoint(targetId, { center: true });
    const attackerSide = event.attackerSide || event.killerSide || attacker?.side || target?.side || 'red';

    if (event.type === 'missile_launch') {
      if (start) this.createExplosion(start.x, start.y, start.z, { size: 7, life: 0.6 });
      if (start && end) this._createTargetLine(start, end, attackerSide);
      return;
    }

    const isKill = event.type === 'kill' ||
      (!!target && (target.hp ?? 1) <= 0 && event.hit !== false && event.type !== 'missile_miss');

    if (event.type === 'kill') {
      if (end) this._createDestructionEffect(end, attackerSide, event.victim || targetId);
      return;
    }

    if (!start || !end) return;
    const dist = start.distanceTo(end);
    const weaponType = this._resolveWeaponType(attacker, event, dist);
    const color = attackerSide === 'blue' ? 0x58b4ff : 0xff6b6b;
    const duration = weaponType === 'artillery' ? 0.95 : (weaponType === 'missile' ? 0.68 : 0.42);
    const hit = event.hit !== false && event.type !== 'missile_miss';
    const damage = Number(event.damage) || 0;
    const projectile = this._createProjectile({
      start, end, targetId, color, weaponType, duration, attackerSide, hit, damage, isKill
    });
    if (projectile) this.projectiles.push(projectile);
  }

  /**
   * 清空所有临时战斗/空战特效（main.js cleanupAfterGame 会调用）
   */
  clearEffects() {
    if (!this.scene) return;
    for (const [, obj] of this.trailLines) this._disposeObject(obj);
    this.trailLines.clear();

    for (const [, mesh] of this.missileMeshes) this._disposeObject(mesh);
    this.missileMeshes.clear();

    for (const [, obj] of this.missileTrails) this._disposeObject(obj);
    this.missileTrails.clear();
    this.missileTrailHistory.clear();

    for (const p of this.projectiles) {
      this._disposeObject(p.trail);
      this._disposeObject(p.mesh);
    }
    this.projectiles = [];

    for (const fx of this.effects) this._disposeObject(fx);
    this.effects = [];
    this.explodedIds.clear();
    this._lastKnownPositions.clear();
    this._lastFrameTime = 0;
  }

  /**
   * 双机跟随相机：视角自动锁定两机中点
   */
  setFollowDuel(enabled) {
    this.followDuel = !!enabled;
    if (this.followDuel) {
      this.followSide = null;
      this.cameraMode = 'followDuel';
    } else if (this.cameraMode === 'followDuel') {
      this.cameraMode = 'free';
    }
  }

  /**
   * 单阵营跟随相机：锁定指定阵营的单位（与双机跟随互斥）
   */
  setFollowSide(side) {
    this.followSide = side || null;
    if (this.followSide) {
      this.followDuel = false;
      this.cameraMode = 'followSide';
    } else if (this.cameraMode === 'followSide') {
      this.cameraMode = 'free';
    }
  }

  updateFollowCamera() {
    if (!this.camera || this.cameraMode === 'free') return;

    // 单阵营跟随只看指定阵营，不再因「没有空中单位」而提前退出，
    // 否则红/蓝方地面单位点击跟随会失效、表现为视角跳到角落
    const list = (this.cameraMode === 'followSide'
      ? this.allEntities.filter(e => e.side === this.followSide)
      : this.airTargets.slice()).filter(e => (e.hp ?? 1) > 0);
    if (list.length === 0) return;

    const cx = list.reduce((s, e) => s + e.x, 0) / list.length;
    const cy = list.reduce((s, e) => s + e.y, 0) / list.length;
    const avgY = list.reduce((s, e) => {
      const mesh = this.entities.get(e.id);
      return s + (mesh ? mesh.position.y : (e.z || 0));
    }, 0) / list.length;

    // 相机保持在中点斜后上方，随编队散布自适应；单单位/小编队距离更近，便于看清模型
    let spread = 0;
    for (const e of list) {
      spread = Math.max(spread, Math.hypot(e.x - cx, e.y - cy));
    }
    const dist = list.length === 1
      ? 240
      : Math.min(6500, Math.max(500, spread * 2.0 + 700));

    // 同步轨道中心：跟随、聚焦与手动缩放围绕同一个点，避免视角漂移
    this.orbitTarget.set(cx, avgY + 4, cy);
    const dir = new THREE.Vector3(0.6, 0.75, 0.9).normalize().multiplyScalar(dist);
    this.camera.position.lerp(this.orbitTarget.clone().add(dir), 0.12);
    this.camera.lookAt(this.orbitTarget);
  }

  updateEntities(entities, showLabels = true, showRange = false) {
    const currentIds = new Set();

    // 记录实体快照，供双机/单阵营跟随相机使用
    this.airTargets = entities.filter(e => this.isAirType(e));
    this.allEntities = entities;

    for (const entity of entities) {
      currentIds.add(entity.id);
      this.updateEntity(entity, showLabels, showRange);
    }

    // 移除不存在的，并释放该实体独占的几何体/克隆材质
    for (const [id, mesh] of this.entities) {
      if (!currentIds.has(id)) {
        this.disposeEntityMesh(mesh);
        this.entities.delete(id);
      }
    }
  }

  /**
   * 释放单个实体网格：GLB 实例仅释放克隆材质，降级几何体释放几何体与材质
   */
  disposeEntityMesh(mesh) {
    if (!mesh) return;
    this.scene.remove(mesh);
    const materials = new Set();
    mesh.traverse(obj => {
      if (!obj.isMesh && !obj.isLine && !obj.isPoints && !obj.isSprite) return;
      if (!obj.isSprite && !obj.userData?.fromModel) obj.geometry?.dispose?.();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach(m => m && materials.add(m));
    });
    materials.forEach(m => {
      if (m.map?.isGeneratedText) m.map.dispose?.();
      m.dispose?.();
    });
  }

  /**
   * 逐帧推进 3D 单位视觉运动：
   * - 服务端每 500ms 更新一次位置，这里按最新逻辑位置 + 估计速度做连续平滑运动；
   * - 相机拉远时按距离提高地面/水面单位的视觉位移速度（最多约 2.6 倍），
   *   并限制相对逻辑位置的前导距离（≤90m），避免 3D 总览下单位“几乎不动”；
   * - 相机拉近（<400）或单位停止时快速收敛回真实逻辑位置，保证近景速度真实、不漂移。
   * 仅影响 3D 视觉位置，仿真位置、2D 地图与伤害判定仍以服务端权威数据为准。
   */
  updateEntityVisualMotion(dt = 0.03) {
    if (!this.camera || !this.entities.size) return;
    for (const [id, mesh] of this.entities) {
      const motion = mesh.userData?.visualMotion;
      if (!motion) continue;
      if (mesh.userData?.unitKind === 'air') {
        // 空中单位本身速度高，直接使用逻辑位置（updateEntity 已写入）
        mesh.position.x = motion.lx;
        mesh.position.z = motion.ly;
        continue;
      }
      const camDist = this.camera.position.distanceTo(mesh.position);
      const nearMode = camDist < 400;
      if (nearMode) {
        // 近景：快速跟随真实逻辑位置，保持真实速度与低延迟
        const k = Math.min(1, dt * 12);
        mesh.position.x += (motion.lx - mesh.position.x) * k;
        mesh.position.z += (motion.ly - mesh.position.z) * k;
      } else if (motion.snap) {
        mesh.position.x = motion.lx;
        mesh.position.z = motion.ly;
        motion.snap = false;
      } else {
        const speed = Math.hypot(motion.vx, motion.vy);
        const boost = Math.max(1, Math.min(2.6, camDist / 600));
        const maxLead = Math.max(12, Math.min(90, camDist * 0.05));
        if (speed > 0.5) {
          let nx = mesh.position.x + motion.vx * dt * boost;
          let nz = mesh.position.z + motion.vy * dt * boost;
          const leadX = nx - motion.lx;
          const leadZ = nz - motion.ly;
          const leadDist = Math.hypot(leadX, leadZ);
          // 仅限制“跑到逻辑位置前方”的前导距离，后方追赶自然进行
          const ahead = leadX * motion.vx + leadZ * motion.vy > 0;
          if (ahead && leadDist > maxLead) {
            nx = motion.lx + (leadX / leadDist) * maxLead;
            nz = motion.ly + (leadZ / leadDist) * maxLead;
          }
          mesh.position.x = nx;
          mesh.position.z = nz;
        } else {
          const k = Math.min(1, dt * 5);
          mesh.position.x += (motion.lx - mesh.position.x) * k;
          mesh.position.z += (motion.ly - mesh.position.z) * k;
        }
        // 缩放变小后若前导距离超过当前上限，平滑回缩
        const leadX = mesh.position.x - motion.lx;
        const leadZ = mesh.position.z - motion.ly;
        const leadDist = Math.hypot(leadX, leadZ);
        if (leadDist > maxLead) {
          const k = Math.min(1, dt * 8);
          const tx = motion.lx + (leadX / leadDist) * maxLead;
          const tz = motion.ly + (leadZ / leadDist) * maxLead;
          mesh.position.x += (tx - mesh.position.x) * k;
          mesh.position.z += (tz - mesh.position.z) * k;
        }
      }
      if (mesh.userData?.unitKind === 'naval') {
        mesh.position.y = 0.2;
      } else {
        mesh.position.y = this.getTerrainElevationAt(mesh.position.x, mesh.position.z) + 0.08;
      }
      if (this._lastKnownPositions) {
        const visualH = (mesh.userData?.visualHeight || 8) * (mesh.userData?.visualScale || 1);
        this._lastKnownPositions.set(id, new THREE.Vector3(mesh.position.x, mesh.position.y + visualH * 0.5, mesh.position.z));
      }
    }
  }

  updateEntity(entity, showLabels, showRange) {
    const id = entity.id;
    let mesh = this.entities.get(id);

    // 模型异步加载完成后，用真实 GLB 实例替换先前的降级几何体
    if (mesh && entity.equipmentType && this.modelLibrary?.has(entity.equipmentType) &&
        !mesh.userData?.modelKey) {
      this.disposeEntityMesh(mesh);
      this.entities.delete(id);
      mesh = null;
    }

    if (!mesh) {
      mesh = this.createEntityMesh(entity);
      this.scene.add(mesh);
      this.entities.set(id, mesh);
    }

    // 3D 视觉运动：记录服务端逻辑位置与速度估计，实际网格位置由 updateEntityVisualMotion 逐帧推进
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    let motion = mesh.userData.visualMotion;
    if (!motion) {
      motion = { lx: entity.x, ly: entity.y, vx: 0, vy: 0, lastT: now, snap: true };
      const sp = Number(entity.speed) || 0;
      if (sp > 0.1) {
        const rad = (Number(entity.heading) || 0) * Math.PI / 180;
        motion.vx = Math.cos(rad) * sp;
        motion.vy = Math.sin(rad) * sp;
      }
      mesh.userData.visualMotion = motion;
      mesh.position.x = entity.x;
      mesh.position.z = entity.y;
    } else {
      const dtState = Math.max(0.05, Math.min(5, (now - motion.lastT) / 1000));
      const dx = entity.x - motion.lx;
      const dy = entity.y - motion.ly;
      const moved = Math.hypot(dx, dy);
      if (moved > 600) {
        // 位置瞬移（编辑/重置/回放跳转）：直接吸附，不做速度外推
        motion.vx = 0;
        motion.vy = 0;
        motion.snap = true;
        mesh.position.x = entity.x;
        mesh.position.z = entity.y;
      } else if (moved > 0.05) {
        const nvx = dx / dtState;
        const nvy = dy / dtState;
        motion.vx = motion.vx * 0.35 + nvx * 0.65;
        motion.vy = motion.vy * 0.35 + nvy * 0.65;
      } else {
        motion.vx *= 0.4;
        motion.vy *= 0.4;
        if (Math.hypot(motion.vx, motion.vy) < 0.2) { motion.vx = 0; motion.vy = 0; }
      }
      motion.lx = entity.x;
      motion.ly = entity.y;
      motion.lastT = now;
    }

    // 更新旋转：空中单位额外应用俯仰与滚转（YXZ 顺序下为 航向→俯仰→滚转）
    if (entity.heading !== undefined) {
      if (this.isAirType(entity)) {
        mesh.rotation.order = 'YZX';
        const roll = (entity.roll || 0) * Math.PI / 180;
        const pitch = (entity.pitch || 0) * Math.PI / 180;
        mesh.rotation.set(roll, -entity.heading * Math.PI / 180, pitch);
      } else {
        mesh.rotation.y = -entity.heading * Math.PI / 180;
      }
    }

    // 更新高度：地面单位按当前 3D 地形表面贴地（含显示纵向比例），空中单位保持仿真高度
    const isAir = this.isAirType(entity);
    const isNaval = this.isNavalType(entity);
    mesh.userData.unitKind = isAir ? 'air' : (isNaval ? 'naval' : 'ground');
    if (isAir) {
      mesh.position.y = (entity.z || 50);
    } else if (isNaval) {
      mesh.position.y = 0.2; // 水面
    } else {
      mesh.position.y = this.getTerrainElevationAt(mesh.position.x, mesh.position.z) + 0.08;
    }

    // 血条实时同步：宽度比例与颜色随 HP 变化
    const hpBar = mesh.getObjectByName('hpBar');
    if (hpBar) {
      const maxHp = entity.maxHp || Math.max(entity.hp || 0, 1);
      const hpRatio = Math.max(0, Math.min(1, (entity.hp ?? 0) / maxHp));
      hpBar.scale.x = Math.max(0.001, hpRatio);
      if (hpBar.material?.color?.setHex) {
        hpBar.material.color.setHex(hpRatio > 0.5 ? 0x35c759 : hpRatio > 0.25 ? 0xf0c419 : 0xe5484d);
      }
    }

    // 记录最近世界位置，供实体移除后仍能定位击杀/命中特效（使用 3D 当前视觉位置）
    if (this._lastKnownPositions) {
      const visualH = (mesh.userData?.visualHeight || 8) * (mesh.userData?.visualScale || 1);
      this._lastKnownPositions.set(id, new THREE.Vector3(mesh.position.x, mesh.position.y + visualH * 0.5, mesh.position.z));
    }

    // 击毁/销毁状态外观同步（血条隐藏、模型变暗、显示红叉“已击毁”标记）
    this._syncDestroyedVisual(mesh, entity);

    // 更新射程圈显示（相对于单位局部原点，贴合单位所在地面）
    const rangeMesh = mesh.getObjectByName('range');
    if (rangeMesh) {
      rangeMesh.position.y = 0.8;
      rangeMesh.visible = showRange;
    }
  }

  /**
   * 3D 拾取实体：仅对单位可视模型主体求交（排除不可见射程圈、血条与地形），
   * 直接命中失败时在点击位置附近做小范围屏幕投影兜底，避免小目标难选或串选。
   */
  _pickEntityFromEvent(e, { allowNearFallback = true } = {}) {
    if (!this.renderer || !this.camera) return null;
    const rect = this.renderer.domElement.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    this.raycaster.setFromCamera(this.mouse, this.camera);

    const bodies = [];
    for (const mesh of this.entities.values()) {
      const body = mesh.userData?.visualBody;
      bodies.push(body || mesh);
    }
    const hits = bodies.length ? this.raycaster.intersectObjects(bodies, true) : [];
    for (const hit of hits) {
      let obj = hit.object;
      while (obj && !obj.userData?.entityId) obj = obj.parent;
      if (obj?.userData?.entityId) {
        return { id: obj.userData.entityId, distance: hit.distance, point: hit.point };
      }
    }
    if (!allowNearFallback) return null;

    // 部署/删除模式下不做邻近兜底，避免抢占地面点击
    const editorMode = typeof window !== 'undefined' ? window.app?.editorMode : null;
    if (editorMode === 'addRed' || editorMode === 'addBlue' || editorMode === 'remove') return null;

    const pointerX = e.clientX - rect.left;
    const pointerY = e.clientY - rect.top;
    const v = new THREE.Vector3();
    let best = null;
    for (const [id, mesh] of this.entities) {
      const factor = mesh.userData?.visualScale || 1;
      const h = (mesh.userData?.visualHeight || 8) * factor;
      v.set(mesh.position.x, mesh.position.y + h * 0.5, mesh.position.z);
      v.project(this.camera);
      if (v.z < -1 || v.z > 1) continue;
      const sx = (v.x * 0.5 + 0.5) * rect.width;
      const sy = (-v.y * 0.5 + 0.5) * rect.height;
      const d = Math.hypot(sx - pointerX, sy - pointerY);
      if (d <= 26 && (!best || d < best.distance)) best = { id, distance: d };
    }
    return best;
  }

  bindEvents() {
    // 鼠标点击选择
    this.renderer.domElement.addEventListener('click', (e) => {
      const picked = this._pickEntityFromEvent(e);
      let entityClicked = false;
      if (picked) {
        this.onEntityClick?.(picked.id);
        entityClicked = true;
      }

      if (!entityClicked) {
        // 优先拾取真实地形表面（山地/丘陵也能准确落点），无地形时回退到 y=0 平面
        let hitPoint = null;
        if (this.groundMesh && this.terrainGroup?.visible) {
          const groundHits = this.raycaster.intersectObject(this.groundMesh, false);
          if (groundHits.length > 0) hitPoint = groundHits[0].point;
        }
        if (!hitPoint) {
          const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
          const point = new THREE.Vector3();
          if (this.raycaster.ray.intersectPlane(groundPlane, point)) hitPoint = point;
        }
        if (hitPoint) {
          this.onGroundClick?.({ x: hitPoint.x, y: hitPoint.z });
        }
      }
    });

    // 双击单位：快速聚焦到足以看清模型的近景距离
    this.renderer.domElement.addEventListener('dblclick', (e) => {
      const picked = this._pickEntityFromEvent(e);
      if (!picked) return;
      const entity = (this.allEntities || []).find(en => en.id === picked.id);
      if (entity) {
        this.focusEntity(entity);
        this.onEntityClick?.(entity.id);
      }
    });

    // 简单的相机控制 - 修复版
    let isDragging = false;
    let isPanning = false;
    let isRotating = false;
    let previousMousePosition = { x: 0, y: 0 };

    // 相机目标点：使用实例级轨道中心，保证手动操作与 focus/fit/follow 同步
    const target = this.orbitTarget;

    // 用户一旦手动操作相机就退出跟随，避免下一帧被跟随相机拉回、表现为无法缩放
    const releaseFollow = () => {
      if (this.cameraMode === 'free') return;
      this.cameraMode = 'free';
      this.followSide = null;
      this.followDuel = false;
      this.onUserCameraControl?.();
    };

    this.renderer.domElement.addEventListener('mousedown', (e) => {
      releaseFollow();
      isDragging = true;
      previousMousePosition = { x: e.clientX, y: e.clientY };

      // 左键旋转，右键平移
      if (e.button === 0) {
        isRotating = true;
        isPanning = false;
      } else if (e.button === 2) {
        isPanning = true;
        isRotating = false;
      }
    });

    this.renderer.domElement.addEventListener('contextmenu', (e) => {
      e.preventDefault(); // 禁用右键菜单
    });

    this.renderer.domElement.addEventListener('mousemove', (e) => {
      if (!isDragging) return;

      const deltaMove = {
        x: e.clientX - previousMousePosition.x,
        y: e.clientY - previousMousePosition.y
      };

      if (isRotating) {
        // 围绕目标点旋转
        const offset = new THREE.Vector3().subVectors(this.camera.position, target);
        const spherical = new THREE.Spherical().setFromVector3(offset);

        // 水平旋转
        spherical.theta -= deltaMove.x * 0.005;
        // 垂直旋转（限制俯仰角）
        spherical.phi += deltaMove.y * 0.005;
        spherical.phi = Math.max(0.1, Math.min(Math.PI / 2 - 0.1, spherical.phi));

        offset.setFromSpherical(spherical);
        this.camera.position.copy(target).add(offset);
        this.camera.lookAt(target);
      } else if (isPanning) {
        // 平移相机和目标点（速度随相机距离自适应，远处也能快速拖动）
        const moveSpeed = Math.max(0.6, this.camera.position.distanceTo(target) * 0.0015);
        const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
        const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);

        const moveX = right.multiplyScalar(-deltaMove.x * moveSpeed);
        const moveY = up.multiplyScalar(deltaMove.y * moveSpeed);

        this.camera.position.add(moveX).add(moveY);
        target.add(moveX).add(moveY);
      }

      previousMousePosition = { x: e.clientX, y: e.clientY };
    });

    this.renderer.domElement.addEventListener('mouseup', () => {
      isDragging = false;
      isRotating = false;
      isPanning = false;
    });

    // 滚轮缩放：按滚动量指数缩放（兼容鼠标滚轮与触控板），可一直拉近到看清模型
    this.renderer.domElement.addEventListener('wheel', (e) => {
      e.preventDefault();
      releaseFollow();
      const unit = e.deltaMode === 1 ? 16 : (e.deltaMode === 2 ? 400 : 1);
      const dy = Math.max(-360, Math.min(360, (Number(e.deltaY) || 0) * unit));
      this.zoomCamera(Math.exp(dy * 0.0022));
    });
  }

  /**
   * 按比例缩放相机与轨道中心距离
   * factor < 1 放大（拉近），factor > 1 缩小（拉远）
   */
  zoomCamera(factor) {
    if (!this.camera || !this.orbitTarget) return;
    const f = Number(factor);
    if (!Number.isFinite(f) || f <= 0) return;
    const offset = new THREE.Vector3().subVectors(this.camera.position, this.orbitTarget);
    const dist = offset.length();
    if (dist < 1e-6) return;
    const nextDist = Math.max(6, Math.min(40000, dist * f));
    offset.setLength(nextDist);
    this.camera.position.copy(this.orbitTarget).add(offset);
    this.camera.lookAt(this.orbitTarget);
  }

  animate() {
    if (this._disposed) return;
    this._rafId = requestAnimationFrame(() => this.animate());
    if (!this.renderer || !this.scene || !this.camera) return;
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    const dt = Math.min(0.05, Math.max(0.001, (now - (this._lastFrameTime || now)) / 1000));
    this._lastFrameTime = now;
    this.updateEffects(dt);
    this.updateProjectiles(dt);
    this.updateEntityVisualMotion(dt);
    this.updateFollowCamera();
    this.updateAdaptiveModelScale();
    this.renderer.render(this.scene, this.camera);
  }

  resize() {
    if (!this.renderer || !this.camera || !this.container) return;
    const width = this.container.clientWidth;
    const height = this.container.clientHeight;
    if (!width || !height) return;
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  setVisible(visible) {
    this.container.style.display = visible ? 'block' : 'none';
  }

  /**
   * 聚焦到指定位置
   * 注意：原实现用「相机位置 - 目标点」当偏移量再叠加回目标点，等价于原地不动，
   * 结果只有 lookAt 转了一下视角，画面几乎没变化。这里改为固定的斜后上方机位。
   * @param {number} x - 仿真 X
   * @param {number} y - 仿真 Y
   * @param {number} z - 仿真高度（米）
   * @param {number} dist - 相机到目标的距离
   */
  focusOnPosition(x, y, z = 0, dist = 2200) {
    if (!this.camera) return;

    // 同步轨道中心，使后续滚轮缩放/拖拽围绕当前聚焦的阵营或单位
    this.orbitTarget.set(x, z || 0, y); // Three.js Z 对应仿真的 Y
    const distance = Math.max(12, Number(dist) || 2200);
    const dir = new THREE.Vector3(0.6, 0.75, 0.9).normalize().multiplyScalar(distance);

    this.camera.position.copy(this.orbitTarget).add(dir);
    this.camera.lookAt(this.orbitTarget);
  }

  /**
   * 将相机调整到完整看到当前全部存活单位的视角（无单位时退回全图俯瞰）
   */
  fitToEntities(entities = [], options = {}) {
    const list = (entities || []).filter(e =>
      e && Number.isFinite(Number(e.x)) && Number.isFinite(Number(e.y)) && (e.hp ?? 1) > 0
    );
    if (list.length === 0) {
      this.fitAreaBounds();
      return false;
    }
    if (list.length === 1) {
      this.focusEntity(list[0]);
      return true;
    }
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, zSum = 0;
    for (const e of list) {
      const x = Number(e.x);
      const y = Number(e.y);
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      const mesh = this.entities.get(e.id);
      zSum += mesh ? mesh.position.y + (mesh.userData?.visualHeight || 0) * 0.35 : (Number(e.z) || 0);
    }
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    const cz = Math.max(0, zSum / list.length);
    const spread = Math.max(maxX - minX, maxY - minY) / 2;
    const minDist = Number(options.minDistance) || 450;
    const maxDist = Number(options.maxDistance) || 6200;
    const dist = Math.max(minDist, Math.min(maxDist, spread * 1.9 + 500));
    this.focusOnPosition(cx, cy, cz, dist);
    return true;
  }

  /** 退出所有跟随并恢复全局俯瞰；重置轨道中心后可自由缩放/旋转 */
  resetCamera() {
    this.followSide = null;
    this.followDuel = false;
    this.cameraMode = 'free';
    this.orbitTarget.set(5000, 0, 5000);
    if (this.camera) {
      this.camera.position.set(5000, 12000, 8000);
      this.camera.lookAt(this.orbitTarget);
    }
  }

  /**
   * 聚焦到指定实体（SceneAdapter 统一接口）
   * 聚焦距离根据模型视觉缩放自适应，保证地面/舰艇/空中模型都能看清细节。
   */
  focusEntity(entity) {
    if (!entity) return;
    const mesh = this.entities.get(entity.id);
    const isAir = this.isAirType(entity);
    let targetY;
    if (mesh) {
      const visualHeight = mesh.userData?.visualHeight || 10;
      targetY = mesh.position.y + (isAir ? 0 : visualHeight * 0.45);
    } else if (isAir) {
      targetY = entity.z || 0;
    } else {
      targetY = this.getTerrainElevationAt(entity.x, entity.y) + 4;
    }
    const descriptorScale = Number(this.modelDescriptors?.[entity.equipmentType]?.scale);
    const visualScale = Number.isFinite(descriptorScale) && descriptorScale > 0
      ? descriptorScale
      : (Number(entity.visual?.scale) || 6);
    const dist = Math.max(45, Math.min(1200, visualScale * 7));
    // 聚焦 3D 当前视觉位置（可能因缩放自适应略领先于逻辑坐标），避免镜头偏离模型
    const focusX = mesh ? mesh.position.x : entity.x;
    const focusZ = mesh ? mesh.position.z : entity.y;
    this.focusOnPosition(focusX, focusZ, targetY, dist);
  }

  destroy() {
    this.dispose();
  }

  /** 释放场景内几何体/材质、实体网格与渲染器（SceneAdapter.dispose 接口） */
  dispose() {
    this._disposed = true;
    if (this._rafId) {
      cancelAnimationFrame(this._rafId);
      this._rafId = null;
    }
    for (const [, mesh] of this.entities) {
      this.disposeEntityMesh(mesh);
    }
    this.entities.clear();
    this.clearEffects?.();
    if (this.terrainGroup) {
      this.scene?.remove(this.terrainGroup);
      this.terrainGroup.traverse(obj => {
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) {
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
          mats.forEach(m => m?.dispose?.());
        }
      });
      this.terrainGroup = null;
    }
    if (this._terrainDetailTexture) {
      this._terrainDetailTexture.dispose?.();
      this._terrainDetailTexture = null;
    }
    this.terrainTextures?.dispose?.();
    if (this.renderer) {
      this.renderer.dispose();
      if (this.renderer.domElement?.parentNode === this.container) {
        this.container.removeChild(this.renderer.domElement);
      }
      this.renderer = null;
    }
  }
}
