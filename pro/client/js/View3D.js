/**
 * View3D - Three.js 3D视图
 * 简化的3D态势显示
 */
class View3D {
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

    this.init();
  }

  init() {
    // 场景
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x0d1117);

    // 相机 - 俯瞰整个战场 (10000x10000米)
    const aspect = this.container.clientWidth / this.container.clientHeight;
    this.camera = new THREE.PerspectiveCamera(45, aspect, 1, 50000);
    // 设置相机位置：战场中心上方，斜向俯瞰
    this.camera.position.set(5000, 12000, 8000);
    this.camera.lookAt(this.orbitTarget);

    // 渲染器
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight);
    this.renderer.setClearColor(0x0d1117, 1);
    this.renderer.shadowMap.enabled = true;
    this.container.appendChild(this.renderer.domElement);

    // 灯光
    const ambientLight = new THREE.AmbientLight(0x404040, 0.6);
    this.scene.add(ambientLight);

    const dirLight = new THREE.DirectionalLight(0xffffff, 0.8);
    dirLight.position.set(200, 400, 200);
    dirLight.castShadow = true;
    this.scene.add(dirLight);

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
    const material = new THREE.MeshLambertMaterial({
      color: 0x1a2332,
      side: THREE.DoubleSide
    });
    const ground = new THREE.Mesh(geometry, material);
    ground.rotation.x = -Math.PI / 2;
    ground.position.set(width/2, 0, depth/2);
    ground.receiveShadow = true;
    this.groundMesh = ground;
    this.terrainGroup.add(ground);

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

    const geometry = new THREE.PlaneGeometry(width, depth, cols - 1, rows - 1);
    const positions = geometry.attributes.position;
    for (let i = 0; i < positions.count; i++) {
      positions.setZ(i, elevation[i] || 0);
    }
    this.terrainData = data;
    this.terrainSlope = TerrainStyler.computeSlopeField(data);
    this.terrainShade = TerrainStyler.computeHillshade(data, this.terrainSlope);
    this.terrainStyle = Object.assign({ mode: 'type', contours: false, interval: 50 }, this.terrainStyle);
    const colors = TerrainStyler.buildSurfaceColors(
      data, this.terrainStyle.mode, this.terrainSlope, this.terrainShade
    );
    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geometry.computeVertexNormals();

    const material = new THREE.MeshLambertMaterial({
      vertexColors: true,
      side: THREE.DoubleSide
    });
    const mesh = new THREE.Mesh(geometry, material);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(width / 2, 0, depth / 2);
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
    border.position.set(width / 2, 30, depth / 2);
    this.terrainGroup.add(border);

    this.groundMesh = mesh;
    this.terrainGroup.visible = this.terrainVisible !== false;
    this.scene.add(this.terrainGroup);
    this._rebuildTerrainContours();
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
    const positions = TerrainStyler.buildContourPositions(this.terrainData, {
      interval: this.terrainStyle.interval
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

    const colors = TerrainStyler.buildSurfaceColors(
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
        group.add(modelInstance);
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
        group.add(mesh, turret);
        break;

      case 'infantry':
        geometry = new THREE.ConeGeometry(5, 15, 8);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        group.add(mesh);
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
        this.buildAircraft(group, entity, color);
        break;

      case 'ship':
        geometry = new THREE.BoxGeometry(40, 15, 80);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        group.add(mesh);
        break;

      default:
        geometry = new THREE.BoxGeometry(15, 15, 15);
        material = new THREE.MeshPhongMaterial({ color });
        mesh = new THREE.Mesh(geometry, material);
        mesh.position.y = 7.5;
        group.add(mesh);
    }

    // 健康指示器
    const hpPercent = entity.hp / (entity.maxHp || entity.hp);
    const hpBarGeo = new THREE.BoxGeometry(20, 3, 3);
    const hpBarMat = new THREE.MeshBasicMaterial({
      color: hpPercent > 0.5 ? 0x00ff00 : hpPercent > 0.25 ? 0xffff00 : 0xff0000
    });
    const hpBar = new THREE.Mesh(hpBarGeo, hpBarMat);
    hpBar.position.y = 25;
    hpBar.scale.x = hpPercent;
    group.add(hpBar);

    // 空中单位不绘制地面射程圈（避免超大圈遮挡态势）
    const isAircraft = this.isAirType(entity);

    // 射程圈（可选）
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
      rangeCircle.position.y = 1;
      rangeCircle.name = 'range';
      group.add(rangeCircle);
    }

    group.castShadow = true;
    group.userData = {
      entityId: entity.id,
      ...(modelInstance ? { modelKey: entity.equipmentType } : {})
    };

    return group;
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

  /**
   * 更新空战可视化：航迹、导弹、击落爆炸
   */
  updateDuelVisuals(missiles = [], trails = [], entities = []) {
    if (!this.scene) return;

    // ---- 航迹 ----
    const activeTrailIds = new Set();
    for (const trail of trails) {
      if (!trail || !Array.isArray(trail.points) || trail.points.length < 2) continue;
      activeTrailIds.add(trail.entityId);

      const pts = trail.points.map(p => new THREE.Vector3(p[0], p[2] || 0, p[1]));
      const geometry = new THREE.BufferGeometry().setFromPoints(pts);
      const entityMeta = entities.find(e => e.id === trail.entityId);
      const color = entityMeta?.side === 'blue' ? 0x4dabf7 : 0xff6b6b;

      let line = this.trailLines.get(trail.entityId);
      if (!line) {
        line = new THREE.Line(geometry, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.8 }));
        line.userData.entityId = trail.entityId;
        this.scene.add(line);
        this.trailLines.set(trail.entityId, line);
      } else {
        line.geometry.dispose();
        line.geometry = geometry;
        line.material.color.setHex(color);
      }
    }
    for (const [id, line] of this.trailLines) {
      if (!activeTrailIds.has(id)) {
        this.scene.remove(line);
        line.geometry.dispose();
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
        const geo = new THREE.ConeGeometry(9, 45, 8);
        geo.rotateZ(-Math.PI / 2);
        mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
          color: m.side === 'blue' ? 0x9ad0ff : 0xffb3b3
        }));
        mesh.userData.missileId = m.id;
        this.scene.add(mesh);
        this.missileMeshes.set(m.id, mesh);
      }
      mesh.position.set(m.x, m.z || 0, m.y);
      mesh.rotation.set(0, -(m.heading || 0) * Math.PI / 180, 0);
    }
    for (const [id, mesh] of this.missileMeshes) {
      if (!activeMissileIds.has(id)) {
        this.scene.remove(mesh);
        this.missileMeshes.delete(id);
      }
    }

    // ---- 击落爆炸 ----
    for (const e of entities) {
      if (e.hp <= 0 && !this.explodedIds.has(e.id)) {
        this.explodedIds.add(e.id);
        this.createExplosion(e.x, e.z || 0, e.y);
      }
    }
  }

  /**
   * 生成爆炸特效（扩散球体 + 淡出）
   */
  createExplosion(x, y, z) {
    const geo = new THREE.SphereGeometry(60, 12, 12);
    const mat = new THREE.MeshBasicMaterial({ color: 0xff6b35, transparent: true, opacity: 0.9 });
    const sphere = new THREE.Mesh(geo, mat);
    sphere.position.set(x, Math.max(y, 60), z);
    sphere.userData.life = 1.6;
    this.scene.add(sphere);
    this.effects.push(sphere);
  }

  /**
   * 推进临时特效（爆炸扩散/淡出）
   */
  updateEffects(dt = 0.03) {
    for (let i = this.effects.length - 1; i >= 0; i--) {
      const fx = this.effects[i];
      fx.userData.life -= dt;
      const t = Math.max(0, fx.userData.life / 1.6);
      const scale = 1 + (1 - t) * 3;
      fx.scale.setScalar(scale);
      fx.material.opacity = t * 0.9;
      if (fx.userData.life <= 0) {
        this.scene.remove(fx);
        fx.geometry.dispose();
        this.effects.splice(i, 1);
      }
    }
  }

  /**
   * 清空所有空战临时图形（main.js cleanupAfterGame 会调用）
   */
  clearEffects() {
    if (!this.scene) return;
    this.trailLines.forEach(line => {
      this.scene.remove(line);
      line.geometry.dispose();
    });
    this.trailLines.clear();

    this.missileMeshes.forEach(mesh => this.scene.remove(mesh));
    this.missileMeshes.clear();

    this.effects.forEach(fx => {
      this.scene.remove(fx);
      fx.geometry.dispose();
    });
    this.effects = [];
    this.explodedIds.clear();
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
    const cz = list.reduce((s, e) => s + (e.z || 0), 0) / list.length;

    // 相机保持在中点斜后上方，随编队散布自适应
    let spread = 0;
    for (const e of list) {
      spread = Math.max(spread, Math.hypot(e.x - cx, e.y - cy));
    }
    const dist = Math.min(9000, Math.max(1200, spread * 2.2 + 1500));

    // 同步轨道中心：跟随、聚焦与手动缩放围绕同一个点，避免视角漂移
    this.orbitTarget.set(cx, cz, cy);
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
      if (!obj.isMesh && !obj.isLine && !obj.isPoints) return;
      if (!obj.userData?.fromModel) obj.geometry?.dispose?.();
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      mats.forEach(m => m && materials.add(m));
    });
    materials.forEach(m => m.dispose?.());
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

    // 更新位置 - 直接使用仿真坐标 (0-10000)
    // Three.js: X轴向右，Z轴向屏幕深处（对应仿真的Y轴）
    mesh.position.x = entity.x;
    mesh.position.z = entity.y; // Three.js Z对应仿真的Y（深度）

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

    // 更新高度
    if (this.isAirType(entity)) {
      mesh.position.y = (entity.z || 50);
    } else if (entity.type === 'ship' || entity.type === 'submarine' || entity.type === 'destroyer' || entity.type === 'carrier' || entity.type === 'landing_ship') {
      mesh.position.y = 5; // 船在水面
    } else {
      mesh.position.y = (entity.z ?? 0) + 3; // 贴合地形高程
    }

    // 更新射程圈显示
    const rangeMesh = mesh.getObjectByName('range');
    if (rangeMesh) {
      rangeMesh.visible = showRange;
    }
  }

  bindEvents() {
    // 鼠标点击选择
    this.renderer.domElement.addEventListener('click', (e) => {
      const rect = this.renderer.domElement.getBoundingClientRect();
      this.mouse.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      this.mouse.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

      this.raycaster.setFromCamera(this.mouse, this.camera);
      const intersects = this.raycaster.intersectObjects(this.scene.children, true);

      let entityClicked = false;
      for (const intersect of intersects) {
        let obj = intersect.object;
        while (obj.parent && !obj.userData.entityId) {
          obj = obj.parent;
        }
        if (obj.userData.entityId) {
          this.onEntityClick?.(obj.userData.entityId);
          entityClicked = true;
          break;
        }
      }

      if (!entityClicked) {
        const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
        const point = new THREE.Vector3();
        if (this.raycaster.ray.intersectPlane(groundPlane, point)) {
          this.onGroundClick?.({ x: point.x, y: point.z });
        }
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
        // 平移相机和目标点
        const moveSpeed = 5;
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

    // 滚轮缩放
    this.renderer.domElement.addEventListener('wheel', (e) => {
      e.preventDefault();
      releaseFollow();
      const scale = e.deltaY > 0 ? 1.1 : 0.9;
      const offset = new THREE.Vector3().subVectors(this.camera.position, target);
      offset.multiplyScalar(scale);
      // 限制最小和最大距离
      const dist = offset.length();
      if (dist > 100 && dist < 30000) {
        this.camera.position.copy(target).add(offset);
      }
    });
  }

  animate() {
    if (this._disposed) return;
    this._rafId = requestAnimationFrame(() => this.animate());
    if (!this.renderer || !this.scene || !this.camera) return;
    this.updateEffects();
    this.updateFollowCamera();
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
    const distance = Math.max(600, dist);
    const dir = new THREE.Vector3(0.6, 0.75, 0.9).normalize().multiplyScalar(distance);

    this.camera.position.copy(this.orbitTarget).add(dir);
    this.camera.lookAt(this.orbitTarget);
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

  /** 聚焦到指定实体（SceneAdapter 统一接口） */
  focusEntity(entity) {
    if (!entity) return;
    this.focusOnPosition(entity.x, entity.y, entity.z || 0, 1500);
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
    if (this.renderer) {
      this.renderer.dispose();
      if (this.renderer.domElement?.parentNode === this.container) {
        this.container.removeChild(this.renderer.domElement);
      }
      this.renderer = null;
    }
  }
}
