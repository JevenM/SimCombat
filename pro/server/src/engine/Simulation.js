/**
 * Simulation - 主仿真引擎
 * 集成所有子系统：地形、AI、战斗、感知、运动
 */
const TerrainManager = require('./TerrainManager');
const PhaseState = require('./PhaseState');
const World = require('./ecs/World');
const { BehaviorTree, Selector, Sequence, AttackTarget, FindNearestEnemy, Retreat, CheckHealth, MoveTo, Patrol, Condition } = require('./ai/BehaviorTree');
const SmartTacticalAI = require('./ai/SmartTacticalAI');
const CombatSystem = require('./systems/CombatSystem');
const PerceptionSystem = require('./systems/PerceptionSystem');
const MovementSystem = require('./systems/MovementSystem');
const AirCombatSystem = require('./systems/AirCombatSystem');
const { getEquipment, getDamageModifier, isAirEntity } = require('../data/equipment/Database');
const { getWeaponProfile } = require('../data/equipment/WeaponProfiles');
const Prng = require('./Prng');
const CombatResolver = require('./combat/CombatResolver');
const ScenarioSchema = require('./ScenarioSchema');
const ObjectiveSystem = require('./ObjectiveSystem');
const BdaAssessor = require('./analysis/BdaAssessor');

class Simulation {
  constructor(config = {}) {
    this.time = 0;
    this.stepCount = 0;  // 仿真步数计数器
    this.world = new World();
    this.dt = config.dt || 1;
    this.isRunning = false;
    this.intervalId = null;
    this.tickRate = config.tickRate || 1000; // ms between ticks
    this.baseTickRate = this.tickRate;       // 常规推演节奏（对决结束后恢复）

    // 确定性随机与统一交战裁决（唯一事实源）
    this.seed = config.seed ?? null;
    this.rng = new Prng(this.seed);
    this.environment = ScenarioSchema.normalizeEnvironment();
    this.victory = ScenarioSchema.normalizeVictory();
    this.sideRoe = { red: 'free', blue: 'free' };
    this.initialForceValues = { red: 0, blue: 0 };
    this.intel = { red: new Map(), blue: new Map() };
    this._strikePlans = new Map();
    this._planSeq = 0;
    this.bda = new BdaAssessor();

    // 初始化子系统
    this.terrain = new TerrainManager(10000, 10000, 50);
    this.resolver = new CombatResolver(this.terrain, this.world, this.rng, { getEntities: () => this.entities });
    this.resolver.setEnvironment(this.environment);
    this.combat = new CombatSystem(this.terrain, this.world, this.resolver);
    this.combat.getEntities = () => this.entities;
    this.perception = new PerceptionSystem(this.terrain, this.world);
    this.movement = new MovementSystem(this.terrain, this.world);
    this.smartAI = new SmartTacticalAI(this.terrain, this.movement, this.world);
    this.smartAI.combatResolver = this.resolver;
    this.smartAI.sim = this;
    this.useSmartAI = config.useSmartAI !== false;
    this.aiStyle = 'balanced'; // aggressive, balanced, defensive

    // 空战对决子系统（仅在 duelMode 下接管空中单位）
    this.airCombat = new AirCombatSystem(this.terrain, this.combat, {
      subSteps: config.airSubSteps || 10,
      damageScale: config.airDamageScale ?? 0.3,
      world: this.world
    });
    this.duelMode = false;
    this.duelResult = null;
    this.duelMissiles = [];
    this.duelTrails = [];
    this.duelPolicy = 'rule';   // 空战决策策略：rule | hybrid | rl

    // 实体管理
    this.entities = [];
    this.entityBehaviors = new Map(); // entityId -> BehaviorTree
    this.nextEntityId = 1;

    // 当前想定（重置时复用，不被示例想定覆盖）
    this.currentScenario = null;

    // 回放记录
    this.replay = [];
    this.replayEnabled = config.replayEnabled !== false;
    this.maxReplayFrames = config.maxReplayFrames || 10000;

    // 统计数据
    this.stats = {
      redCasualties: 0,
      blueCasualties: 0,
      redDamage: 0,
      blueDamage: 0,
      redUnits: 0,
      blueUnits: 0,
      redShots: 0, blueShots: 0,
      redHits: 0, blueHits: 0,
      redAmmoUsed: 0, blueAmmoUsed: 0,
      redKills: 0, blueKills: 0,
      startTime: null,
      endTime: null
    };

    // 战斗事件序号，用于客户端去重消费
    this.eventSeq = 0;

    // 初始化黑板（AI共享数据）
    this.blackboard = {
      terrain: this.terrain,
      entities: this.entities,
      time: 0,
      combatEvents: [],
      combatResolver: this.resolver,
      sim: this,
      onAttack: (attacker, target, result) => this.recordAttackOutcome(attacker, target, result, result?.type === 'indirect' ? 'indirect_fire' : 'direct_fire')
    };

    // 预定义AI模板
    this.aiTemplates = this.createAITemplates();

    // 显式阶段状态机（服务端权威，随 state 广播下发）
    this.phaseState = new PhaseState(this);
  }

  _transform(entity) {
    return this.world.getTransform(entity);
  }

  _health(entity) {
    return this.world.getHealth(entity);
  }

  // 创建AI行为树模板
  createAITemplates() {
    return {
      // 标准战斗AI
      combat: (entity, bb) => {
        return new BehaviorTree(bb)
          .setRoot(new Selector('Root')
            .addChild(new Sequence('RetreatIfHurt')
              .addChild(new CheckHealth(0.3))
              .addChild(new Retreat())
            )
            .addChild(new Sequence('Engage')
              .addChild(new FindNearestEnemy())
              .addChild(new Selector('AttackOrApproach')
                .addChild(new AttackTarget((e, bb) => bb.target))
                .addChild(new MoveTo((e, bb) => bb.target, 50))
              )
            )
            .addChild(new Patrol((e) => e.patrolWaypoints || []))
          );
      },

      // 防御型AI
      defensive: (entity, bb) => {
        return new BehaviorTree(bb)
          .setRoot(new Selector('Root')
            .addChild(new Sequence('RetreatIfHurt')
              .addChild(new CheckHealth(0.5))
              .addChild(new Retreat())
            )
            .addChild(new Condition('HoldPosition', (e) => !e.moveTarget,
              new AttackTarget((e, bb) => bb.target)
            ))
            .addChild(new FindNearestEnemy())
            .addChild(new MoveTo((e, bb) => {
              const tf = this._transform(e);
              return { x: e.defendX || tf.x, y: e.defendY || tf.y };
            }, 20))
          );
      },

      // 侦察型AI
      scout: (entity, bb) => {
        return new BehaviorTree(bb)
          .setRoot(new Selector('Root')
            .addChild(new Sequence('AvoidThreat')
              .addChild(new Condition('CheckThreats', (e, bb) => {
                const eTf = this._transform(e);
                const nearbyThreats = bb.entities?.filter(en => {
                  if (en.side === e.side) return false;
                  const enTf = this._transform(en);
                  return Math.hypot(enTf.x - eTf.x, enTf.y - eTf.y) < (e.vision || 200);
                });
                return nearbyThreats?.length > 0;
              }))
              .addChild(new Retreat())
            )
            .addChild(new Patrol((e) => e.scoutWaypoints || []))
          );
      },

      // 炮兵AI
      artillery: (entity, bb) => {
        return new BehaviorTree(bb)
          .setRoot(new Selector('Root')
            .addChild(new Condition('CanIndirectFire', (e, bb) => e.indirect,
              new AttackTarget((e, bb) => bb.target)
            ))
            .addChild(new FindNearestEnemy())
          );
      }
    };
  }

  // 创建实体
  createEntity(config) {
    const equipData = getEquipment(config.equipmentType);
    if (!equipData) {
      throw new Error(`Unknown equipment type: ${config.equipmentType}`);
    }

    const entity = {
      id: config.id || `e${this.nextEntityId++}`,
      name: config.name || equipData.name,
      side: config.side,
      equipmentType: config.equipmentType,
      visual: equipData.visual,
      type: equipData.type,
      // category 保留兵种类别（air/ground/naval），type 会被装备键名覆盖
      category: equipData.category || equipData.type,
      mobilityType: equipData.mobility,

      // 位置
      x: config.x || 0,
      y: config.y || 0,
      z: config.z || 0,
      heading: config.heading || 0,
      vx: 0,
      vy: 0,

      // 属性
      hp: config.hp || equipData.hp,
      maxHp: equipData.maxHp,
      speed: config.speed || equipData.speed,
      range: equipData.range,
      damage: equipData.damage,
      fireRate: equipData.fireRate,
      accuracy: config.accuracy || equipData.accuracy,
      evasion: equipData.evasion,
      armor: equipData.armor,
      detection: equipData.detection,
      vision: equipData.vision,
      signature: equipData.signature,
      height: equipData.height,
      maxAltitude: equipData.maxAltitude,

      // 状态
      status: 'idle',
      detectedContacts: [],
      pendingContacts: [],
      fireCooldown: 0,

      // AI配置
      aiType: config.aiType || 'combat',
      patrolWaypoints: config.patrolWaypoints,
      defendX: config.defendX,
      defendY: config.defendY,

      // 其他
      fuel: equipData.fuel,
      fuelConsumption: equipData.fuelConsumption,
      indirect: equipData.indirect,
      cost: equipData.cost,

      // 统一交战资源/状态/规则（兼容旧扁平字段与 ECS Health）
      weapon: null,
      ammo: 0,
      ammoMax: 0,
      suppression: 0,
      damageState: 'intact',
      effectiveness: 1,
      roe: ScenarioSchema.normalizeRoe(config.roe, this.sideRoe[config.side] || 'free'),
      assignedTarget: null,
      attackPosition: null,
      underFireUntil: 0,
      __killRecorded: false,

      // 空战参数（AirCombatSystem 使用）
      airCombat: config.airCombat || equipData.airCombat
    };
    const weaponProfile = getWeaponProfile(config.equipmentType, equipData);
    entity.weapon = weaponProfile;
    entity.ammo = Number.isFinite(Number(config.ammo))
      ? Math.max(0, Math.round(Number(config.ammo)))
      : weaponProfile.ammo;
    entity.ammoMax = Math.max(entity.ammo, Number(weaponProfile.ammo) || entity.ammo || 1);
    entity.suppression = Number.isFinite(Number(config.suppression))
      ? Math.max(0, Math.min(1, Number(config.suppression))) : 0;

    // 同步高度 / 初始高度
    if (isAirEntity(entity)) {
      // 空中单位保持指定高度，不贴地
      entity.z = config.z !== undefined
        ? config.z
        : Math.max(entity.height || 5000, 300);
      entity.targetAltitude = entity.z;
    } else if (entity.type !== 'naval') {
      entity.z = this.terrain.getElevation(entity.x, entity.y);
    }

    // 将位置与生命字段迁移到 ECS 组件（访问器兼容原有读写方式）
    this.world.attach(entity);

    // 创建行为树
    const aiTemplate = this.aiTemplates[entity.aiType];
    if (aiTemplate) {
      this.entityBehaviors.set(entity.id, aiTemplate(entity, this.blackboard));
    }

    this.entities.push(entity);
    return entity;
  }

  // 移除实体
  removeEntity(id) {
    const idx = this.entities.findIndex(e => e.id === id);
    if (idx >= 0) {
      const entity = this.entities[idx];
      this.entities.splice(idx, 1);
      this.entityBehaviors.delete(id);
      this.world.removeEntity(id);
      return entity;
    }
    return null;
  }

  // 重置统计数据
  resetStats() {
    this.stats = {
      redCasualties: 0,
      blueCasualties: 0,
      redDamage: 0,
      blueDamage: 0,
      redUnits: 0,
      blueUnits: 0,
      redShots: 0, blueShots: 0,
      redHits: 0, blueHits: 0,
      redAmmoUsed: 0, blueAmmoUsed: 0,
      redKills: 0, blueKills: 0,
      startTime: Date.now(),
      endTime: null
    };
  }

  // 加载想定（v1 兼容 + v2 规则/环境/目标/ROE/seed）
  loadScenario(scenario) {
    const normalized = ScenarioSchema.normalizeScenario(scenario);
    if (!normalized.valid) {
      console.warn(`[想定校验] ${normalized.errors.join('; ')}`);
    }
    const sc = normalized.scenario || scenario || {};
    this.currentScenario = sc;
    this.time = 0;
    this.stepCount = 0;
    this.entities = [];
    this.world.clear();
    this.entityBehaviors.clear();
    this.replay = [];
    this.seed = sc.seed ?? null;
    this.rng.reset(this.seed);
    this.environment = ScenarioSchema.normalizeEnvironment(sc.environment);
    this.resolver.setEnvironment(this.environment);
    this.resolver.time = 0;
    this.victory = ScenarioSchema.normalizeVictory(sc.victory);
    this.sideRoe = ScenarioSchema.normalizeRoeSettings(sc.roe);
    this.intel = { red: new Map(), blue: new Map() };
    this._strikePlans.clear();
    this._planSeq = 0;
    this.replayTempResult = null;
    this.resetStats();
    this.resetDuel();

    if (sc.terrain) {
      this.terrain.loadFromData(
        scenario.terrain.elevation,
        scenario.terrain.terrainType
      );
    }

    // 按地形适配初始部署：舰艇入水、地面单位避开水域与不适配地形；
    // 原位重置（deployByTerrain=false）只保证可通行，不改变既有部署
    const deployed = [];
    const adaptToTerrain = scenario.deployByTerrain !== false;
    for (const entConfig of sc.entities || []) {
      const equip = getEquipment(entConfig.equipmentType);
      const mobility = equip?.mobility || 'wheeled';
      const x = Number(entConfig.x) || 0;
      const y = Number(entConfig.y) || 0;
      const fitted = adaptToTerrain
        ? this.terrain.findDeploymentSpot(x, y, mobility, deployed)
        : this.terrain.findNearestPassable(x, y, mobility);
      if (fitted) {
        this.createEntity({ ...entConfig, x: fitted.x, y: fitted.y });
        deployed.push(fitted);
      } else {
        console.warn(`[想定适配] ${entConfig.equipmentType} 无可用地形位置，已跳过`);
      }
    }

    this.initialForceValues = {
      red: this.entities.filter(e => e.side === 'red').reduce((s, e) => s + (Number(e.cost) || 0), 0),
      blue: this.entities.filter(e => e.side === 'blue').reduce((s, e) => s + (Number(e.cost) || 0), 0)
    };
    this.bda.captureInitial(this);
    this.updateStats();
    this.recordFrame();
  }

  /**
   * 原位重置：保留当前兵力部署与想定规则，仅重置时间、血量、统计与回放
   */
  resetCurrentScenario() {
    const scenario = {
      name: this.currentScenario?.name || '当前想定',
      deployByTerrain: false,
      seed: this.seed,
      environment: this.environment,
      victory: this.victory,
      roe: this.sideRoe,
      entities: this.entities.map(e => {
        const tf = this._transform(e);
        return {
          id: e.id,
          side: e.side,
          equipmentType: e.equipmentType,
          name: e.name,
          x: tf.x,
          y: tf.y,
          z: tf.z,
          heading: tf.heading,
          aiType: e.aiType,
          roe: e.roe,
          ammo: e.ammoMax,
          suppression: 0
        };
      })
    };
    this.stop();
    this.blackboard.combatEvents = [];
    this.loadScenario(scenario);
    return this.getState();
  }

  // 生成示例想定 - 小规模近距离对战
  sampleScenario() {
    return {
      name: '小规模遭遇战想定',
      terrain: {
        elevation: [],
        terrainType: []
      },
      entities: [
        // 红军（西侧）- 距离蓝军约800米
        { id: 'r1', side: 'red', equipmentType: 'tank', x: 4500, y: 5000, aiType: 'combat' },
        { id: 'r2', side: 'red', equipmentType: 'tank', x: 4600, y: 5100, aiType: 'combat' },
        { id: 'r3', side: 'red', equipmentType: 'apc', x: 4400, y: 4900, aiType: 'combat' },
        { id: 'r4', side: 'red', equipmentType: 'infantry', x: 4550, y: 4950, aiType: 'combat' },
        { id: 'r5', side: 'red', equipmentType: 'infantry', x: 4650, y: 5050, aiType: 'combat' },

        // 蓝军（东侧）- 距离红军约800米
        { id: 'b1', side: 'blue', equipmentType: 'tank', x: 5300, y: 5000, aiType: 'defensive' },
        { id: 'b2', side: 'blue', equipmentType: 'tank', x: 5400, y: 5100, aiType: 'defensive' },
        { id: 'b3', side: 'blue', equipmentType: 'apc', x: 5200, y: 4900, aiType: 'defensive' },
        { id: 'b4', side: 'blue', equipmentType: 'infantry', x: 5350, y: 4950, aiType: 'defensive' },
        { id: 'b5', side: 'blue', equipmentType: 'infantry', x: 5250, y: 5050, aiType: 'defensive' }
      ]
    };
  }

  // 单步仿真
  step() {
    this.time += this.dt;
    this.stepCount++;
    this.blackboard.time = this.time;
    this.resolver.time = this.time;

    // 清空上一帧的战斗事件
    this.blackboard.combatEvents = [];

    // 2. 感知更新 - 所有单位探测敌情
    this.perception.updatePerception(this.entities);
    this.updateIntel();
    this.resolver.updateCondition(this.entities, this.dt);
    this.combat.updateECM(this.entities, this.dt);

    // 3a. 空战对决：空中单位由 AirCombatSystem 接管（BFM 子步推进）
    if (this.duelMode) {
      this.stepAirDuel();
    } else if (this.useSmartAI) {
      // 3b. AI行为决策 - 使用SmartTacticalAI或原有行为树
      const aiResults = this.smartAI.updateAll(this.entities, this.dt);
      // 统一由 recordAttackOutcome 记录结构化事件/弹药消耗/击杀
      for (const result of aiResults) {
        if (result.action !== 'fire') continue;
        const target = this.entities.find(e => e.id === result.target);
        const attacker = this.entities.find(e => e.id === result.entityId);
        if (!target || !attacker) continue;
        if (result.indirect && result.indirectResult) {
          const ir = result.indirectResult;
          const base = {
            type: 'indirect_fire', weapon: ir.weapon, weaponName: ir.weaponName,
            distance: ir.distance, hitProb: 0.9, hitPos: ir.hitPos,
            ammoBefore: ir.ammoBefore, ammoAfter: ir.ammoAfter
          };
          const hits = Array.isArray(ir.hits) ? ir.hits : [];
          if (hits.length > 0) {
            hits.forEach((h, i) => {
              const hitTarget = this.entities.find(e => e.id === h.targetId);
              if (!hitTarget) return;
              this.recordAttackOutcome(attacker, hitTarget, {
                ...base, hit: h.hit, damage: h.damage, penetrated: h.penetrated,
                roll: h.roll, targetStateBefore: h.targetStateBefore, targetStateAfter: h.targetStateAfter,
                hitProb: h.hitProb
              }, 'indirect_fire', { countShot: i === 0 });
            });
          } else {
            this.recordAttackOutcome(attacker, target, {
              ...base, hit: false, damage: 0, penetrated: false,
              targetStateBefore: result.targetStateBefore || target.damageState,
              targetStateAfter: result.targetStateAfter || target.damageState
            }, 'indirect_fire', { countShot: true });
          }
          continue;
        }
        this.recordAttackOutcome(attacker, target, result.combatEvent || result, 'direct_fire', { countShot: true });
      }
    } else {
      // 使用原有行为树
      for (const entity of this.entities) {
        if (this._health(entity).hp <= 0) continue;
        const behavior = this.entityBehaviors.get(entity.id);
        if (behavior) {
          behavior.tick(entity, this.dt, this.world);
        }
      }
      // 原有自动交战处理
      this.processAutoEngagement();
    }

    // 4. 运动更新
    this.movement.updateMovement(this.entities, this.dt);

    // 5. 更新统计与 BDA 观测
    this.updateStats();
    this.bda.observeStep(this, this.blackboard.combatEvents);

    // 6. 检查结束条件（结束帧由下方统一记录，避免重复序列化）
    this.checkEndConditions();

    // 7. 单次序列化：同时供广播与回放帧复用
    const state = this.getState();
    if (this.replayEnabled) {
      this.recordFrame(state.entities);
    }

    return state;
  }

  // ====== 空战对决 ======

  /**
   * 开启一场双机（或多机）空战对决
   * @param {Object} config - {
   *   red: { type, x, y, z, heading, name },
   *   blue: { ... }, style, damageScale
   * }
   */
  startDuel(config = {}) {
    this.stop();
    this.time = 0;
    this.stepCount = 0;
    this.entities = [];
    this.world.clear();
    this.entityBehaviors.clear();
    this.replay = [];
    this.blackboard.combatEvents = [];
    this.resetDuel();
    this.resetStats();

    const red = config.red || {};
    const blue = config.blue || {};

    // 默认相向而飞：红军在西、蓝军在东，间隔约 4km
    const redPos = { x: red.x ?? 3000, y: red.y ?? 5000 };
    const bluePos = { x: blue.x ?? 7000, y: blue.y ?? 5000 };

    const redEntity = this.createEntity({
      id: 'red_air',
      side: 'red',
      equipmentType: red.type || 'fighter',
      name: red.name,
      x: redPos.x,
      y: redPos.y,
      z: red.z ?? red.altitude ?? 5000,
      heading: red.heading
    });
    const blueEntity = this.createEntity({
      id: 'blue_air',
      side: 'blue',
      equipmentType: blue.type || 'fighter_heavy',
      name: blue.name,
      x: bluePos.x,
      y: bluePos.y,
      z: blue.z ?? blue.altitude ?? 5000,
      heading: blue.heading
    });

    // 未指定航向时默认相向对冲
    const bearingRedToBlue = Math.atan2(bluePos.y - redPos.y, bluePos.x - redPos.x) * 180 / Math.PI;
    if (red.heading === undefined) this._transform(redEntity).heading = bearingRedToBlue;
    if (blue.heading === undefined) this._transform(blueEntity).heading = (bearingRedToBlue + 180) % 360;

    this.duelMode = true;
    this.movement.airDrivenExternally = true;
    // 空战节奏更快，缩短推演间隔使缠斗过程更流畅
    this.tickRate = config.tickRate || Math.min(this.baseTickRate, 300);
    this.airCombat.init(this.entities, {
      style: config.style || this.aiStyle,
      damageScale: config.damageScale,
      policy: config.policy || this.duelPolicy || 'rule'
    });

    this.updateStats();
    this.recordFrame();

    if (!config.quiet) {
      console.log(`空战对决已准备: ${redEntity.name}(红) vs ${blueEntity.name}(蓝), 距离 ${Math.round(Math.hypot(bluePos.x - redPos.x, bluePos.y - redPos.y))}m, 策略 ${this.airCombat.policy}`);
    }
    return this.getState();
  }

  /**
   * 设置空战决策策略（下一场对决生效；进行中也立即作用于 AI）
   * @param {'rule'|'hybrid'|'rl'} policy
   */
  setDuelPolicy(policy) {
    this.duelPolicy = policy || 'rule';
    this.airCombat.setPolicy(this.duelPolicy);
    // 让场上已有的战机立刻切换策略
    for (const e of this.entities) {
      if (e.duelPolicy !== undefined) e.duelPolicy = this.duelPolicy;
    }
    return this.duelPolicy;
  }

  /**
   * 重置对决运行状态（不影响常规推演）
   */
  resetDuel() {
    this.duelMode = false;
    this.duelResult = null;
    this.duelMissiles = [];
    this.duelTrails = [];
    this.movement.airDrivenExternally = false;
    this.tickRate = this.baseTickRate;
    this.airCombat.reset();
    return true;
  }

  /**
   * 推进空战对决一步（内部多个子步）
   */
  stepAirDuel() {
    const result = this.airCombat.update(this.entities, this.dt);
    this.duelMissiles = result.missiles;
    this.duelTrails = result.trails;

    for (const ev of result.events) {
      this.pushDuelEvent(ev);
    }

    if (result.ended && !this.duelResult) {
      this.duelResult = result.ended;
      this.stats.winner = result.ended.winner;
      this.stats.endReason = result.ended.reason;
      this.stats.endTime = Date.now();
      // 结束帧由 step() 在检查结束条件后统一记录（包含胜负信息）
      this.stop();
    }
  }

  /**
   * 把空战事件转换为统一的战斗事件（兼容 StatsPanel / 攻击动画 / 日志）
   */
  pushDuelEvent(ev) {
    const base = { step: this.stepCount, time: this.time };

    if (ev.kind === 'flare') {
      this.blackboard.combatEvents.push({
        ...base,
        type: 'flare',
        attacker: ev.entityId,
        attackerName: ev.entityName,
        attackerSide: ev.side,
        remaining: ev.remaining
      });
      return;
    }

    const attackerId = ev.attacker?.id || ev.missile?.shooterId;
    const attacker = this.entities.find(e => e.id === attackerId);
    const target = ev.target;
    if (!attacker) return;

    if (ev.kind === 'missile_launch') {
      this.blackboard.combatEvents.push({
        ...base,
        type: 'missile_launch',
        attacker: attacker.id,
        attackerName: attacker.name,
        attackerSide: attacker.side,
        target: target?.id,
        targetName: target?.name,
        damage: 0,
        hit: false,
        distance: ev.distance
      });
      return;
    }

    if (ev.kind === 'missile_expired') {
      this.blackboard.combatEvents.push({
        ...base,
        type: 'missile_expired',
        attacker: attacker.id,
        attackerName: attacker.name,
        attackerSide: attacker.side,
        target: null,
        damage: 0,
        hit: false
      });
      return;
    }

    if (!target) return;

    // 造成伤害类事件（航炮 / 导弹命中 / 脱靶）
    const damage = Math.round(ev.damage || 0);
    this.updateDamageStats(attacker.side, damage);
    const prefix = attacker.side === 'red' ? 'red' : 'blue';
    if (ev.kind === 'cannon') {
      this.stats[`${prefix}Shots`] = (this.stats[`${prefix}Shots`] || 0) + 1;
      if (ev.hit) this.stats[`${prefix}Hits`] = (this.stats[`${prefix}Hits`] || 0) + 1;
      this.stats[`${prefix}AmmoUsed`] = (this.stats[`${prefix}AmmoUsed`] || 0) + (Number.isFinite(ev.ammoBefore) && Number.isFinite(ev.ammoAfter) ? Math.max(0, ev.ammoBefore - ev.ammoAfter) : 1);
    }
    this.blackboard.combatEvents.push({
      ...base,
      type: ev.kind,
      attacker: attacker.id,
      attackerName: attacker.name,
      attackerSide: attacker.side,
      target: target.id,
      targetName: target.name,
      targetSide: target.side,
      damage,
      hit: !!ev.hit,
      weapon: ev.weapon,
      weaponName: ev.weaponName,
      hitProb: ev.hitProb,
      ammoBefore: ev.ammoBefore,
      ammoAfter: ev.ammoAfter,
      targetStateBefore: ev.targetStateBefore,
      targetStateAfter: ev.targetStateAfter,
      reason: ev.reason || null,
      distance: ev.distance
    });

    if (this._health(target).hp <= 0 && !target.__killRecorded) {
      target.__killRecorded = true;
      this.recordKill(attacker, target);
    }
  }

  // 自动目标识别与交战处理（行为树实体已通过 onAttack 回调记录，避免重复开火）
  processAutoEngagement() {
    for (const entity of this.entities) {
      if (this._health(entity).hp <= 0) continue;
      if (this.entityBehaviors.has(entity.id)) continue;

      // 所有存活单位自动攻击射程内的敌方目标
      const target = this.findBestTarget(entity);
      if (target) {
        const result = this.combat.resolveDirectFire(entity, target, this.dt);
        if (result) {
          this.recordAttackOutcome(entity, target, result, 'direct_fire');
        }
      }
    }
  }

  // 寻找最佳目标 - 使用智能评分算法
  findBestTarget(entity) {
    const enemies = entity.detectedContacts || [];
    let bestTarget = null;
    let bestScore = -Infinity;
    const entityTf = this._transform(entity);

    for (const contact of enemies) {
      const target = this.entities.find(e => e.id === contact.id);
      const targetHp = target ? this._health(target) : null;
      if (!target || targetHp.hp <= 0 || target.side === entity.side) continue;
      const targetTf = this._transform(target);

      const dist = Math.hypot(targetTf.x - entityTf.x, targetTf.y - entityTf.y);

      // 超出射程
      if (dist > entity.range) continue;

      // 检查视线
      if (this.terrain && !this.terrain.hasLineOfSight(
        entityTf.x, entityTf.y, targetTf.x, targetTf.y,
        entity.height || 2, target.height || 2
      )) continue;

      // ====== 智能目标评分算法 ======
      // 基础分数
      let score = 0;

      // 1. 距离评分：越近越好，超过2/3射程开始衰减
      const rangeRatio = dist / entity.range;
      score += (1 - rangeRatio) * 15; // 最大15分

      // 2. 威胁度评分：高火力低血量 = 高威胁，优先消灭
      const threatLevel = (target.damage || 0) * (target.fireRate || 1) / Math.max(1, targetHp.hp);
      score += Math.min(threatLevel * 10, 25); // 最大25分

      // 3. 易击杀评分：血量越低越优先
      const killBonus = 1 - (targetHp.hp / Math.max(1, targetHp.maxHp));
      score += killBonus * 20; // 最大20分

      // 4. 目标类型优先级
      const typePriority = {
        'artillery': 15,   // 火炮优先
        'air_defense': 15, // 防空优先
        'tank': 10,        // 坦克重要目标
        'apc': 5,          // 装甲车
        'infantry': 3,     // 步兵
        'fighter': 12,     // 战斗机
        'helicopter': 8    // 直升机
      };
      score += typePriority[target.type] || 0;

      // 5. 协同加成：有其他友军攻击同一目标时加分
      const alliesAttackingSame = this.entities.filter(e =>
        e.side === entity.side &&
        this._health(e).hp > 0 &&
        e.attackTarget?.id === target.id
      ).length;
      score += alliesAttackingSame * 5; // 每个友军+5分

      // 6. 角度优势：正面攻击坦克减分，侧翼攻击加分
      const targetHeading = (targetTf.heading || 0) * Math.PI / 180;
      const relativeAngle = Math.atan2(entityTf.y - targetTf.y, entityTf.x - targetTf.x);
      const frontAngle = Math.abs(relativeAngle - targetHeading);
      const isFront = frontAngle < Math.PI / 4 || frontAngle > 3 * Math.PI / 4;
      if (target.type === 'tank' && !isFront) {
        score += 10; // 侧翼攻击坦克加分
      }

      // 7. 随机因素（模拟战场不确定性）
      score += Math.random() * 2;

      if (score > bestScore) {
        bestScore = score;
        bestTarget = target;
      }
    }

    return bestTarget;
  }

  /** 更新本方情报接触记忆（供评估/筹划/BDA 红蓝视角使用，不暴露敌方隐蔽血量） */
  updateIntel() {
    for (const side of ['red', 'blue']) {
      if (!(this.intel[side] instanceof Map)) this.intel[side] = new Map();
      const map = this.intel[side];
      for (const entity of this.entities) {
        if (entity.side === side || this._health(entity).hp <= 0) continue;
        for (const contact of entity.detectedContacts || []) {
          if (!contact || !contact.id) continue;
          const target = this.entities.find(e => e.id === contact.id);
          if (!target || target.side === side) continue;
          map.set(contact.id, {
            id: contact.id,
            side: target.side,
            name: target.name,
            equipmentType: target.equipmentType,
            x: Math.round(contact.x ?? this._transform(target).x),
            y: Math.round(contact.y ?? this._transform(target).y),
            confidence: Number.isFinite(Number(contact.confidence)) ? Number(contact.confidence) : 0.6,
            lastSeen: Number.isFinite(Number(contact.lastSeen)) ? Number(contact.lastSeen) : this.time,
            updatedAt: this.time
          });
        }
      }
    }
  }

  /** 将一次攻击结果统一写入事件流、弹药/命中统计、目标状态与击杀记录 */
  recordAttackOutcome(attacker, target, result, type = 'direct_fire', options = {}) {
    if (!attacker || !target || !result) return;
    const damage = Math.round(Number(result.damage) || 0);
    const hit = result.hit !== undefined ? !!result.hit : damage > 0;
    const prefix = attacker.side === 'red' ? 'red' : 'blue';
    if (hit) this.updateDamageStats(attacker.side, damage);
    if (options.countShot !== false) {
      this.stats[`${prefix}Shots`] = (this.stats[`${prefix}Shots`] || 0) + 1;
      if (hit) this.stats[`${prefix}Hits`] = (this.stats[`${prefix}Hits`] || 0) + 1;
      let ammoUsed = 1;
      if (Number.isFinite(Number(result.ammoBefore)) && Number.isFinite(Number(result.ammoAfter))) {
        ammoUsed = Math.max(0, Number(result.ammoBefore) - Number(result.ammoAfter));
      }
      this.stats[`${prefix}AmmoUsed`] = (this.stats[`${prefix}AmmoUsed`] || 0) + ammoUsed;
    }
    this.blackboard.combatEvents.push({
      step: this.stepCount,
      time: this.time,
      type: result.type === 'indirect' ? 'indirect_fire' : (type || 'direct_fire'),
      attacker: attacker.id,
      attackerName: attacker.name,
      attackerSide: attacker.side,
      target: target.id,
      targetName: target.name,
      targetSide: target.side,
      damage,
      hit,
      distance: Math.round(Number(result.distance) || 0),
      hitProb: result.hitProb,
      roll: result.roll,
      penetrationProb: result.penetrationProb,
      penetrated: result.penetrated,
      weapon: result.weapon,
      weaponName: result.weaponName,
      ammoBefore: result.ammoBefore,
      ammoAfter: result.ammoAfter,
      targetStateBefore: result.targetStateBefore,
      targetStateAfter: result.targetStateAfter || target.damageState,
      hitPos: result.hitPos || null,
      reason: result.reason || null,
      factors: result.factors || null
    });
    if (this._health(target).hp <= 0 && !target.__killRecorded) {
      target.__killRecorded = true;
      this.recordKill(attacker, target);
    }
  }

  // 记录击杀
  recordKill(attacker, victim) {
    if (victim.side === 'red') {
      this.stats.blueCasualties++;
      this.stats.blueKills = (this.stats.blueKills || 0);
    } else {
      this.stats.redCasualties++;
    }
    if (attacker) {
      const prefix = attacker.side === 'red' ? 'red' : 'blue';
      this.stats[`${prefix}Kills`] = (this.stats[`${prefix}Kills`] || 0) + 1;
    }

    // 标记受害者状态
    victim.status = 'destroyed';
    victim.hp = 0;
    if (this.world && this.world.getHealth) {
      const h = this.world.getHealth(victim);
      if (h) h.hp = 0;
    }
    if (this.resolver) this.resolver.refreshCondition(victim);

    this.blackboard.combatEvents.push({
      step: this.stepCount,
      time: this.time,
      type: 'kill',
      killer: attacker?.id,
      killerName: attacker?.name,
      killerSide: attacker?.side,
      victim: victim.id,
      victimName: victim.name,
      victimSide: victim.side
    });
  }

  updateDamageStats(side, damage) {
    if (side === 'red') {
      this.stats.redDamage += damage;
    } else {
      this.stats.blueDamage += damage;
    }
  }

  updateStats() {
    const redUnits = this.entities.filter(e => e.side === 'red' && this._health(e).hp > 0);
    const blueUnits = this.entities.filter(e => e.side === 'blue' && this._health(e).hp > 0);

    // 计算伤亡
    const redDead = this.entities.filter(e => e.side === 'red' && this._health(e).hp <= 0).length;
    const blueDead = this.entities.filter(e => e.side === 'blue' && this._health(e).hp <= 0).length;

    this.stats.redUnits = redUnits.length;
    this.stats.blueUnits = blueUnits.length;
    this.stats.redCasualties = redDead;
    this.stats.blueCasualties = blueDead;

    // 计算价值比
    const redValue = this.entities
      .filter(e => e.side === 'red' && this._health(e).hp > 0)
      .reduce((sum, e) => sum + (e.cost || 0), 0);
    const blueValue = this.entities
      .filter(e => e.side === 'blue' && this._health(e).hp > 0)
      .reduce((sum, e) => sum + (e.cost || 0), 0);
    this.stats.redValue = redValue;
    this.stats.blueValue = blueValue;
  }

  checkEndConditions() {
    if (this.duelMode) return;
    if (this.entities.length === 0) return;
    const evaluated = ObjectiveSystem.evaluate(this);
    if (evaluated && evaluated.ended) {
      this.stats.endTime = Date.now();
      this.stats.winner = evaluated.winner;
      this.stats.endReason = evaluated.reason;
      this.stop();
    }
  }

  /**
   * 实体序列化：推演状态与回放帧共用，保证回放时各面板/视图看到的数据与推演完全一致
   */
  serializeEntity(e) {
    const tf = this._transform(e);
    const hp = this._health(e);
    return {
      id: e.id,
      name: e.name,
      side: e.side,
      equipmentType: e.equipmentType,
      visual: e.visual,
      type: e.type,
      category: e.category,
      x: Math.round(tf.x),
      y: Math.round(tf.y),
      z: Math.round(tf.z || 0),
      heading: Math.round(tf.heading * 10) / 10,
      speed: Math.round(Math.hypot(tf.vx || 0, tf.vy || 0) * 10) / 10,
      hp: Math.round(hp.hp),
      maxHp: hp.maxHp,
      range: e.range,
      vision: e.vision,
      detection: e.detection,
      damage: e.damage,
      fireRate: e.fireRate,
      accuracy: e.accuracy,
      armor: e.armor,
      status: e.status,
      ammo: e.ammo,
      ammoMax: e.ammoMax,
      weapon: e.weapon ? { key: e.weapon.key, name: e.weapon.name, category: e.weapon.category } : undefined,
      suppression: Math.round((Number(e.suppression) || 0) * 100) / 100,
      damageState: e.damageState || (this.resolver ? this.resolver.deriveDamageState(e) : undefined),
      effectiveness: e.effectiveness,
      roe: e.roe || 'free',
      assignedTarget: e.assignedTarget || e.attackTarget?.id || null,
      detectedContacts: e.detectedContacts?.length || 0,
      // 空中姿态（3D 俯仰/滚转渲染）
      pitch: isAirEntity(e) ? Math.round((e.pitch || 0) * 10) / 10 : undefined,
      roll: isAirEntity(e) ? Math.round((e.roll || 0) * 10) / 10 : undefined,
      maneuver: isAirEntity(e) ? e.bfmManeuver : undefined
    };
  }

  /**
   * 记录一帧回放：可传入已序列化的实体列表以复用 getState 的结果，避免重复序列化
   */
  recordFrame(serializedEntities = null) {
    const frame = {
      time: this.time,
      stepCount: this.stepCount,
      duelMode: this.duelMode,
      entities: Array.isArray(serializedEntities)
        ? serializedEntities
        : this.entities.map(e => this.serializeEntity(e)),
      combatEvents: this.blackboard.combatEvents || [],  // 保存战斗事件
      stats: { ...this.stats },
      // 空战对决：回放帧附带态势、导弹与航迹快照（与 getState 保持一致）
      duel: this.duelMode ? this.airCombat.getSnapshot(this.entities) : null,
      missiles: this.duelMode ? this.duelMissiles : [],
      trails: this.duelMode ? this.duelTrails : []
    };

    this.replay.push(frame);

    // 限制回放长度
    if (this.replay.length > this.maxReplayFrames) {
      this.replay.shift();
    }
  }

  // 启动/停止
  start(onTick) {
    if (this.isRunning) return;
    this.isRunning = true;
    this.onTick = onTick;

    this.intervalId = setInterval(() => {
      const state = this.step();
      if (this.onTick) this.onTick(state);
    }, this.tickRate);
  }

  stop() {
    this.isRunning = false;
    if (this.intervalId) {
      clearInterval(this.intervalId);
      this.intervalId = null;
    }
  }

  // 获取状态
  getState() {
    for (const event of this.blackboard.combatEvents || []) {
      if (!event.id) event.id = ++this.eventSeq;
    }
    return {
      stepCount: this.stepCount,
      time: this.time,
      isRunning: this.isRunning,
      entities: this.entities.map(e => this.serializeEntity(e)),
      stats: this.stats,
      combatEvents: this.blackboard.combatEvents || [],
      duel: this.duelMode ? this.airCombat.getSnapshot(this.entities) : null,
      missiles: this.duelMode ? this.duelMissiles : [],
      trails: this.duelMode ? this.duelTrails : [],
      environment: this.environment,
      victory: this.victory,
      sideRoe: this.sideRoe,
      seed: this.seed,
      terrain: this.terrain ? {
        width: this.terrain.width,
        height: this.terrain.height,
        resolution: this.terrain.resolution,
        cols: this.terrain.cols,
        rows: this.terrain.rows
      } : null
    };
  }

  // 获取回放
  getReplay() {
    return this.replay;
  }

  // 命令实体移动
  commandMove(entityId, targetX, targetY) {
    const entity = this.entities.find(e => e.id === entityId);
    if (!entity || this._health(entity).hp <= 0) return false;

    entity.moveTarget = { x: targetX, y: targetY };
    entity.attackTarget = null;
    entity.aiOverride = true;
    entity.status = 'moving';

    return true;
  }

  // 命令实体攻击特定目标
  commandAttack(entityId, targetId) {
    const entity = this.entities.find(e => e.id === entityId);
    const target = this.entities.find(e => e.id === targetId);

    if (!entity || !target || this._health(entity).hp <= 0 || this._health(target).hp <= 0) return false;
    if (entity.side === target.side) return false;

    entity.attackTarget = target;
    entity.moveTarget = null;
    entity.aiOverride = true;
    entity.status = 'attacking';

    return true;
  }

  /** 更新想定规则/环境/胜利条件/ROE/seed（编辑或结束阶段，保留当前实体） */
  applyScenarioSettings(settings = {}) {
    if (!settings || typeof settings !== 'object') return false;
    let changed = false;
    if (settings.seed !== undefined) {
      const seed = settings.seed === null || settings.seed === '' ? null : Number(settings.seed);
      if (seed === null || Number.isFinite(seed)) {
        this.seed = seed === null ? null : (seed >>> 0);
        this.rng.reset(this.seed);
        changed = true;
      }
    }
    if (settings.environment) {
      const envInput = { ...this.environment, ...settings.environment };
      // 切换气象/时段时清掉旧派生修正值，按新气象/时段重新推导；显式传入的修正值才保留
      if ((settings.environment.weather !== undefined || settings.environment.timeOfDay !== undefined) &&
          settings.environment.visibilityModifier === undefined && settings.environment.accuracyModifier === undefined) {
        delete envInput.visibilityModifier;
        delete envInput.accuracyModifier;
      }
      this.environment = ScenarioSchema.normalizeEnvironment(envInput);
      this.resolver.setEnvironment(this.environment);
      changed = true;
    }
    if (settings.victory) {
      this.victory = ScenarioSchema.normalizeVictory({ ...this.victory, ...settings.victory });
      changed = true;
    }
    if (settings.roe) {
      const next = ScenarioSchema.normalizeRoeSettings({ ...this.sideRoe, ...settings.roe });
      for (const side of ['red', 'blue']) {
        if (next[side] !== this.sideRoe[side]) {
          this.sideRoe[side] = next[side];
          for (const e of this.entities) {
            if (e.side === side) e.roe = next[side];
          }
          changed = true;
        }
      }
    }
    if (this.currentScenario) {
      this.currentScenario = {
        ...this.currentScenario,
        seed: this.seed,
        environment: this.environment,
        victory: this.victory,
        roe: this.sideRoe
      };
    }
    return changed;
  }

  setSideRoe(side, roe) {
    if (!['red', 'blue'].includes(side)) return false;
    const normalized = ScenarioSchema.normalizeRoe(roe, null);
    if (!normalized) return false;
    this.sideRoe[side] = normalized;
    for (const e of this.entities) {
      if (e.side === side) e.roe = normalized;
    }
    return true;
  }

  setUnitRoe(entityId, roe) {
    const entity = this.entities.find(e => e.id === entityId);
    const normalized = ScenarioSchema.normalizeRoe(roe, null);
    if (!entity || !normalized) return false;
    entity.roe = normalized;
    return true;
  }

  /** 应用打击方案（将分配写入射手 attackTarget/assignedTarget/推荐阵位） */
  applyStrikePlan(plan, options = {}) {
    const list = Array.isArray(plan?.assignments) ? plan.assignments : (Array.isArray(plan) ? plan : []);
    const selected = Array.isArray(options.selectedKeys) ? new Set(options.selectedKeys) : null;
    let applied = 0;
    let skipped = 0;
    for (const a of list) {
      if (!a) continue;
      if (selected && !selected.has(`${a.shooterId}->${a.targetId}`)) continue;
      const shooter = this.entities.find(e => e.id === a.shooterId);
      const target = this.entities.find(e => e.id === a.targetId);
      if (!shooter || !target || this._health(shooter).hp <= 0 || this._health(target).hp <= 0 || shooter.side === target.side) {
        skipped++;
        continue;
      }
      shooter.attackTarget = target;
      shooter.assignedTarget = target.id;
      shooter.aiOverride = true;
      shooter.status = 'attacking';
      shooter.moveTarget = null;
      shooter.attackPosition = a.recommendedPosition && Number.isFinite(Number(a.recommendedPosition.x))
        ? { x: Number(a.recommendedPosition.x), y: Number(a.recommendedPosition.y) }
        : null;
      applied++;
    }
    return { applied, skipped, planId: plan?.planId || null };
  }

  // 命令实体原地部署/固守
  commandHold(entityId) {
    const entity = this.entities.find(e => e.id === entityId);
    if (!entity || this._health(entity).hp <= 0) return false;

    entity.moveTarget = null;
    entity.attackTarget = null;
    const tf = this._transform(entity);
    entity.holdPosition = { x: tf.x, y: tf.y };
    entity.aiOverride = true;
    entity.status = 'deployed';

    // 部署状态获得精度加成
    entity.deployed = true;

    return true;
  }

  // 设置AI战术风格
  setAITacticalStyle(style, aggression, formationEnabled) {
    this.aiStyle = style;
    if (this.smartAI) {
      this.smartAI.setTacticalStyle(style, aggression / 100, formationEnabled);
    }
    // 空战 AI 同步切换风格
    if (this.airCombat) {
      this.airCombat.setStyle(style);
    }
  }

  // 启用/禁用强化学习
  setLearningEnabled(enabled) {
    if (this.smartAI) {
      this.smartAI.setLearningEnabled(enabled);
    }
  }

  // 获取学习状态报告
  getLearningReport() {
    if (this.smartAI) {
      return this.smartAI.getLearningReport();
    }
    return null;
  }

  // 获取实体详细信息（包含武器属性）
  getEntityDetails(entityId) {
    const entity = this.entities.find(e => e.id === entityId);
    if (!entity) return null;
    const tf = this._transform(entity);
    const hp = this._health(entity);

    return {
      id: entity.id,
      name: entity.name,
      side: entity.side,
      type: entity.equipmentType,
      status: entity.status,

      // 位置信息
      x: Math.round(tf.x),
      y: Math.round(tf.y),
      heading: Math.round(tf.heading * 10) / 10,

      // 生命值
      hp: Math.round(hp.hp),
      maxHp: hp.maxHp,
      hpPercent: Math.round((hp.hp / hp.maxHp) * 100),

      // 移动能力
      speed: entity.speed,
      mobilityType: entity.mobilityType,

      // 武器属性
      weapons: {
        range: entity.range,
        damage: entity.damage,
        fireRate: entity.fireRate,
        accuracy: entity.accuracy
      },

      // 探测能力
      detection: {
        vision: entity.vision,
        detection: entity.detection,
        signature: entity.signature
      },

      // 防御属性
      defense: {
        armor: entity.armor,
        evasion: entity.evasion
      },

      // 状态效果
      effects: {
        deployed: entity.deployed || false,
        aiOverride: entity.aiOverride || false,
        holdPosition: entity.holdPosition || null,
        ammo: entity.ammo,
        ammoMax: entity.ammoMax,
        weapon: entity.weapon,
        suppression: entity.suppression,
        damageState: entity.damageState,
        effectiveness: entity.effectiveness,
        roe: entity.roe,
        assignedTarget: entity.assignedTarget || null
      },

      // 目标信息
      targets: {
        currentAttack: entity.attackTarget?.id || null,
        moveDestination: entity.moveTarget || null,
        detectedContacts: entity.detectedContacts?.map(c => ({
          id: c.id,
          type: c.equipmentType,
          distance: Math.round(Math.hypot(c.x - tf.x, c.y - tf.y)),
          bearing: Math.round(Math.atan2(c.y - tf.y, c.x - tf.x) * 180 / Math.PI)
        })) || []
      }
    };
  }
}

module.exports = Simulation;
