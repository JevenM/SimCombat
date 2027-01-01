/**
 * BehaviorTree - 行为树系统
 * 参考：OpenRA / Spring Engine 的AI实现
 * 核心概念：选择器(Selector)、序列(Sequence)、并行(Parallel)、装饰器(Decorator)
 */
class BehaviorTree {
  constructor(blackboard = {}) {
    this.blackboard = blackboard; // 共享数据黑板
    this.root = null;
  }

  setRoot(node) {
    this.root = node;
    return this;
  }

  tick(entity, dt, world = null) {
    if (!this.root) return NodeStatus.FAILURE;
    return this.root.tick(entity, this.blackboard, dt, world);
  }
}

// 节点状态
const NodeStatus = {
  SUCCESS: 'success',
  FAILURE: 'failure',
  RUNNING: 'running'
};

// 基础节点类
class BTNode {
  constructor(name) {
    this.name = name;
    this.status = NodeStatus.FAILURE;
  }

  tick(entity, blackboard, dt) {
    throw new Error('Must implement tick method');
  }

  reset() {
    this.status = NodeStatus.FAILURE;
  }
}

// 组合节点基类
class CompositeNode extends BTNode {
  constructor(name, children = []) {
    super(name);
    this.children = children;
    this.currentIndex = 0;
  }

  addChild(child) {
    this.children.push(child);
    return this;
  }

  reset() {
    super.reset();
    this.currentIndex = 0;
    this.children.forEach(c => c.reset());
  }
}

// 选择器（OR逻辑）：子节点成功则返回，全失败才失败
class Selector extends CompositeNode {
  tick(entity, blackboard, dt, world = null) {
    while (this.currentIndex < this.children.length) {
      const status = this.children[this.currentIndex].tick(entity, blackboard, dt, world);

      if (status === NodeStatus.SUCCESS) {
        this.currentIndex = 0;
        return NodeStatus.SUCCESS;
      } else if (status === NodeStatus.RUNNING) {
        return NodeStatus.RUNNING;
      }

      this.currentIndex++;
    }

    this.currentIndex = 0;
    return NodeStatus.FAILURE;
  }
}

// 序列（AND逻辑）：子节点顺序执行，一个失败则全失败
class Sequence extends CompositeNode {
  tick(entity, blackboard, dt, world = null) {
    while (this.currentIndex < this.children.length) {
      const status = this.children[this.currentIndex].tick(entity, blackboard, dt, world);

      if (status === NodeStatus.FAILURE) {
        this.currentIndex = 0;
        return NodeStatus.FAILURE;
      } else if (status === NodeStatus.RUNNING) {
        return NodeStatus.RUNNING;
      }

      this.currentIndex++;
    }

    this.currentIndex = 0;
    return NodeStatus.SUCCESS;
  }
}

// 并行节点：所有子节点同时执行
class Parallel extends CompositeNode {
  constructor(name, children = [], successPolicy = 'all') {
    super(name, children);
    this.successPolicy = successPolicy; // 'all' | 'one'
  }

  tick(entity, blackboard, dt, world = null) {
    let successCount = 0;
    let runningCount = 0;

    for (const child of this.children) {
      const status = child.tick(entity, blackboard, dt, world);
      if (status === NodeStatus.SUCCESS) successCount++;
      else if (status === NodeStatus.RUNNING) runningCount++;
    }

    if (this.successPolicy === 'all') {
      if (successCount === this.children.length) {
        return NodeStatus.SUCCESS;
      }
    } else {
      if (successCount > 0) return NodeStatus.SUCCESS;
    }

    return runningCount > 0 ? NodeStatus.RUNNING : NodeStatus.FAILURE;
  }
}

// 装饰器基类
class Decorator extends BTNode {
  constructor(name, child = null) {
    super(name);
    this.child = child;
  }

  setChild(child) {
    this.child = child;
    return this;
  }

  reset() {
    super.reset();
    this.child?.reset();
  }
}

// 取反装饰器
class Inverter extends Decorator {
  tick(entity, blackboard, dt, world = null) {
    if (!this.child) return NodeStatus.FAILURE;
    const status = this.child.tick(entity, blackboard, dt, world);
    if (status === NodeStatus.SUCCESS) return NodeStatus.FAILURE;
    if (status === NodeStatus.FAILURE) return NodeStatus.SUCCESS;
    return NodeStatus.RUNNING;
  }
}

// 重复装饰器
class Repeater extends Decorator {
  constructor(name, child, count = -1) {
    super(name, child);
    this.count = count; // -1 = 无限
    this.currentCount = 0;
  }

  tick(entity, blackboard, dt, world = null) {
    if (!this.child) return NodeStatus.FAILURE;
    if (this.count > 0 && this.currentCount >= this.count) {
      this.currentCount = 0;
      return NodeStatus.SUCCESS;
    }

    const status = this.child.tick(entity, blackboard, dt, world);
    if (status !== NodeStatus.RUNNING) {
      this.currentCount++;
    }
    return NodeStatus.RUNNING;
  }

  reset() {
    super.reset();
    this.currentCount = 0;
  }
}

// 条件装饰器
class Condition extends Decorator {
  constructor(name, conditionFn, child = null) {
    super(name, child);
    this.conditionFn = conditionFn;
  }

  tick(entity, blackboard, dt, world = null) {
    if (!this.conditionFn(entity, blackboard)) {
      return NodeStatus.FAILURE;
    }
    if (!this.child) return NodeStatus.SUCCESS;
    return this.child.tick(entity, blackboard, dt, world);
  }
}

// ============ 军事相关行为节点 ============

// 移动行为
class MoveTo extends BTNode {
  constructor(targetProvider, tolerance = 10) {
    super('MoveTo');
    this.targetProvider = targetProvider; // 函数，返回{x,y}或 null
    this.tolerance = tolerance;
  }

  tick(entity, blackboard, dt, world = null) {
    const target = this.targetProvider(entity, blackboard);
    if (!target) return NodeStatus.FAILURE;
    const tf = world ? world.getTransform(entity) : entity;

    const dx = target.x - tf.x;
    const dy = target.y - tf.y;
    const dist = Math.hypot(dx, dy);

    if (dist < this.tolerance) {
      tf.vx = 0;
      tf.vy = 0;
      return NodeStatus.SUCCESS;
    }

    // 考虑地形的移动速度 (km/h 转换为 m/s)
    const terrainMod = blackboard.terrain?.getMovementSpeedModifier(
      tf.x, tf.y, entity.mobilityType
    ) || 1.0;
    const speedKmh = (entity.speed || 10);
    const speedMs = speedKmh / 3.6; // km/h -> m/s
    const speed = speedMs * terrainMod * dt;

    tf.vx = (dx / dist) * speedMs * terrainMod;
    tf.vy = (dy / dist) * speedMs * terrainMod;
    tf.x += tf.vx * dt;
    tf.y += tf.vy * dt;
    tf.heading = Math.atan2(tf.vy, tf.vx) * 180 / Math.PI;

    return NodeStatus.RUNNING;
  }
}

// 巡逻行为
class Patrol extends BTNode {
  constructor(waypointsProvider) {
    super('Patrol');
    this.waypointsProvider = waypointsProvider;
    this.currentWaypoint = 0;
    this.reversed = false;
  }

  tick(entity, blackboard, dt, world = null) {
    const waypoints = this.waypointsProvider(entity, blackboard);
    if (!waypoints || waypoints.length < 2) return NodeStatus.FAILURE;
    const tf = world ? world.getTransform(entity) : entity;

    const target = waypoints[this.currentWaypoint];
    const dx = target.x - tf.x;
    const dy = target.y - tf.y;
    const dist = Math.hypot(dx, dy);

    if (dist < 10) {
      // 到达航点
      if (this.reversed) {
        this.currentWaypoint--;
        if (this.currentWaypoint < 0) {
          this.currentWaypoint = 1;
          this.reversed = false;
        }
      } else {
        this.currentWaypoint++;
        if (this.currentWaypoint >= waypoints.length) {
          this.currentWaypoint = waypoints.length - 2;
          this.reversed = true;
        }
      }
    }

    const speedKmh = (entity.speed || 10);
    const speedMs = speedKmh / 3.6;
    const speed = speedMs * dt;
    tf.x += (dx / dist) * speed;
    tf.y += (dy / dist) * speed;
    tf.heading = Math.atan2(dy, dx) * 180 / Math.PI;

    return NodeStatus.RUNNING;
  }
}

// 攻击行为
class AttackTarget extends BTNode {
  constructor(targetProvider) {
    super('AttackTarget');
    this.targetProvider = targetProvider;
    this.cooldown = 0;
  }

  tick(entity, blackboard, dt, world = null) {
    const target = this.targetProvider(entity, blackboard);
    if (!target) return NodeStatus.FAILURE;
    const targetHp = world ? world.getHealth(target) : target;
    if (targetHp.hp <= 0) return NodeStatus.FAILURE;
    const entityTf = world ? world.getTransform(entity) : entity;
    const targetTf = world ? world.getTransform(target) : target;
    const dist = Math.hypot(targetTf.x - entityTf.x, targetTf.y - entityTf.y);
    if (dist > (entity.range || 100)) return NodeStatus.FAILURE;
    if (blackboard.terrain && !blackboard.terrain.hasLineOfSight(
      entityTf.x, entityTf.y, targetTf.x, targetTf.y, entity.height || 2, target.height || 2
    )) {
      return NodeStatus.FAILURE;
    }

    // 优先走统一 CombatResolver（与 AI/筹划/ BDA 同一口径）
    const resolver = blackboard.combatResolver;
    if (resolver) {
      const result = resolver.resolveDirectFire(entity, target, dt);
      if (!result) return NodeStatus.RUNNING;
      this.cooldown = 1 / Math.max(0.01, entity.fireRate || 1);
      if (typeof blackboard.onAttack === 'function') {
        blackboard.onAttack(entity, target, result);
      } else {
        blackboard.combatEvents = blackboard.combatEvents || [];
        blackboard.combatEvents.push({
          time: blackboard.time,
          type: 'direct_fire',
          attacker: entity.id,
          target: target.id,
          damage: result.damage,
          hit: result.hit,
          distance: result.distance,
          ...result
        });
      }
      return result.hit ? NodeStatus.SUCCESS : NodeStatus.RUNNING;
    }

    // 兼容旧测试/独立行为树：延迟冷却 + 简易裁决
    this.cooldown -= dt;
    if (this.cooldown > 0) return NodeStatus.RUNNING;
    const hitProb = Math.max(0.01, Math.min(0.98,
      (entity.accuracy || 0.7) * (1 - (target.evasion || 0)) *
      (1 - Math.max(0, Math.min(1, Number(entity.suppression) || 0)) * 0.35)
    ));
    if (Math.random() < hitProb) {
      const damage = (entity.damage || 10) * (0.8 + Math.random() * 0.4);
      targetHp.hp = Math.max(0, targetHp.hp - damage);
      blackboard.combatEvents = blackboard.combatEvents || [];
      blackboard.combatEvents.push({
        time: blackboard.time,
        attacker: entity.id,
        target: target.id,
        damage: damage,
        hit: true
      });
    }
    this.cooldown = 1 / (entity.fireRate || 1);
    return NodeStatus.RUNNING;
  }
}

// 寻找最近敌人
class FindNearestEnemy extends BTNode {
  tick(entity, blackboard, dt, world = null) {
    const hpOf = e => (world ? world.getHealth(e) : e);
    const enemies = blackboard.entities?.filter(e =>
      e.side !== entity.side && hpOf(e).hp > 0
    );
    if (!enemies || enemies.length === 0) return NodeStatus.FAILURE;

    let nearest = null;
    let minDist = Infinity;
    const entityTf = world ? world.getTransform(entity) : entity;

    for (const e of enemies) {
      const eTf = world ? world.getTransform(e) : e;
      const dist = Math.hypot(eTf.x - entityTf.x, eTf.y - entityTf.y);
      if (dist < minDist) {
        minDist = dist;
        nearest = e;
      }
    }

    if (nearest) {
      blackboard.target = nearest;
      return NodeStatus.SUCCESS;
    }
    return NodeStatus.FAILURE;
  }
}

// 撤退行为
class Retreat extends BTNode {
  tick(entity, blackboard, dt, world = null) {
    const hpOf = e => (world ? world.getHealth(e) : e);
    const tfOf = e => (world ? world.getTransform(e) : e);
    const enemies = blackboard.entities?.filter(e =>
      e.side !== entity.side && hpOf(e).hp > 0
    );
    if (!enemies || enemies.length === 0) return NodeStatus.SUCCESS;

    // 计算敌人重心反方向
    let avgX = 0, avgY = 0;
    for (const e of enemies) {
      const eTf = tfOf(e);
      avgX += eTf.x;
      avgY += eTf.y;
    }
    avgX /= enemies.length;
    avgY /= enemies.length;

    const tf = tfOf(entity);
    const dx = tf.x - avgX;
    const dy = tf.y - avgY;
    const dist = Math.hypot(dx, dy) || 1;

    const retreatDist = (entity.retreatDistance || 200);
    const speed = (entity.speed || 10) * dt * 1.5; // 撤退加速

    tf.x += (dx / dist) * Math.min(speed, retreatDist);
    tf.y += (dy / dist) * Math.min(speed, retreatDist);

    return NodeStatus.RUNNING;
  }
}

// 等待行为
class Wait extends BTNode {
  constructor(duration) {
    super('Wait');
    this.duration = duration;
    this.elapsed = 0;
  }

  tick(entity, blackboard, dt) {
    this.elapsed += dt;
    if (this.elapsed >= this.duration) {
      this.elapsed = 0;
      return NodeStatus.SUCCESS;
    }
    return NodeStatus.RUNNING;
  }

  reset() {
    super.reset();
    this.elapsed = 0;
  }
}

// 检查血量条件
class CheckHealth extends BTNode {
  constructor(threshold = 0.3) {
    super('CheckHealth');
    this.threshold = threshold;
  }

  tick(entity, blackboard, dt, world = null) {
    const hp = world ? world.getHealth(entity) : entity;
    const healthPercent = hp.hp / (hp.maxHp || hp.hp);
    return healthPercent <= this.threshold ? NodeStatus.SUCCESS : NodeStatus.FAILURE;
  }
}

module.exports = {
  BehaviorTree,
  NodeStatus,
  BTNode,
  CompositeNode,
  Selector,
  Sequence,
  Parallel,
  Decorator,
  Inverter,
  Repeater,
  Condition,
  MoveTo,
  Patrol,
  AttackTarget,
  FindNearestEnemy,
  Retreat,
  Wait,
  CheckHealth
};
