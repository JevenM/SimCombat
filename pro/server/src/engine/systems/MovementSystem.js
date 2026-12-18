/**
 * MovementSystem - 运动系统
 * 处理单位移动、碰撞检测、编队运动
 */
const { isAirEntity } = require('../../data/equipment/Database');

class MovementSystem {
  constructor(terrain) {
    this.terrain = terrain;
    this.formations = new Map(); // formationId -> Formation
    // 空战对决模式下，空中单位由 AirCombatSystem 接管（此处跳过，避免重复积分）
    this.airDrivenExternally = false;
  }

  // 更新所有单位运动
  updateMovement(entities, dt) {
    // 生成编队
    this.updateFormations(entities);

    for (const entity of entities) {
      if (entity.hp <= 0) continue;
      if (this.airDrivenExternally && isAirEntity(entity)) continue;
      if (!entity.vx && !entity.vy && !entity.moveTarget) continue;

      // 编队领导移动
      if (entity.formationId && !entity.isFormationLeader) {
        this.followFormation(entity, entities, dt);
      } else {
        // 独立移动或领导移动
        this.moveEntity(entity, dt);
      }

      // 检查高度变化（空中单位）
      if (isAirEntity(entity)) {
        this.updateAltitude(entity, dt);
      }

      // 燃油消耗
      if (entity.fuel !== undefined) {
        entity.fuel -= (entity.fuelConsumption || 0) * dt;
        if (entity.fuel <= 0) {
          entity.fuel = 0;
          entity.vx = 0;
          entity.vy = 0;
          if (isAirEntity(entity)) {
            entity.hp = 0; // 燃油耗尽坠毁
            entity.status = 'destroyed';
          }
        }
      }

      // 碰撞检测与回避
      this.avoidCollisions(entity, entities);
    }
  }

  /** 沿直线按栅格步长采样，判断是否存在地形障碍（建筑/水域） */
  hasClearLine(x1, y1, x2, y2, mobility) {
    const step = this.terrain.resolution * 0.5;
    const dist = Math.hypot(x2 - x1, y2 - y1);
    const steps = Math.max(1, Math.ceil(dist / step));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const px = x1 + (x2 - x1) * t;
      const py = y1 + (y2 - y1) * t;
      if (!this.terrain.isPassableFor(px, py, mobility)) return false;
    }
    return true;
  }

  moveEntity(entity, dt) {
    if (!entity.moveTarget && !entity.vx && !entity.vy) return;

    if (entity.moveTarget) {
      // 目标发生变化时清除旧路径，避免沿过期路径行走
      if (entity.path && entity.pathTarget &&
          (Math.abs(entity.pathTarget.x - entity.moveTarget.x) > 1 ||
           Math.abs(entity.pathTarget.y - entity.moveTarget.y) > 1)) {
        entity.path = null;
        entity.pathIndex = 0;
      }

      const mobility = entity.mobilityType || 'wheeled';

      // 无路径且直线路径被地形阻挡时，用 A* 生成绕行路径（建筑/水域避障）
      if (!entity.path && mobility !== 'flight' &&
          !this.hasClearLine(entity.x, entity.y, entity.moveTarget.x, entity.moveTarget.y, mobility)) {
        const path = this.terrain.findPath(
          entity.x, entity.y, entity.moveTarget.x, entity.moveTarget.y, mobility
        );
        if (path && path.length > 1) {
          entity.path = path;
          entity.pathIndex = 1; // 第 0 个是当前位置
          entity.pathTarget = { ...entity.moveTarget };
        }
      }

      // 路径跟随：推进到下一个航点
      if (entity.path && entity.path.length > 1) {
        let nextWaypoint = entity.path[entity.pathIndex] || entity.path[entity.path.length - 1];
        let wpdist = Math.hypot(nextWaypoint.x - entity.x, nextWaypoint.y - entity.y);
        while (wpdist < 20 && entity.pathIndex < entity.path.length - 1) {
          entity.pathIndex++;
          nextWaypoint = entity.path[entity.pathIndex];
          wpdist = Math.hypot(nextWaypoint.x - entity.x, nextWaypoint.y - entity.y);
        }
        if (entity.pathIndex >= entity.path.length - 1 && wpdist < 20) {
          // 抵达终点
          entity.path = null;
          entity.pathIndex = 0;
          entity.pathTarget = null;
          entity.moveTarget = null;
          entity.vx = 0;
          entity.vy = 0;
          entity.status = 'idle';
          return;
        }
        entity.moveTarget = { x: nextWaypoint.x, y: nextWaypoint.y };
      }

      // 基于当前（可能是路径点的）目标计算速度向量
      const dx = entity.moveTarget.x - entity.x;
      const dy = entity.moveTarget.y - entity.y;
      const dist = Math.hypot(dx, dy);

      if (dist < 5) {
        entity.moveTarget = null;
        entity.vx = 0;
        entity.vy = 0;
        return;
      }

      // 计算最大速度 (km/h 转换为 m/s，假设 dt=1s)
      const terrainMod = this.terrain.getMovementSpeedModifier(
        entity.x, entity.y, mobility
      );
      // 注意: entity.speed 是 km/h，需要转换为 m/s，然后乘以 dt(秒)
      const maxSpeed = ((entity.speed || 10) * 1000 / 3600) * terrainMod; // 转换为 m/s

      // 设置速度向量 (m/s)
      entity.vx = (dx / dist) * maxSpeed;
      entity.vy = (dy / dist) * maxSpeed;

      // 立即更新航向
      entity.heading = (Math.atan2(entity.vy, entity.vx) * 180 / Math.PI + 360) % 360;
    }

    // 应用速度
    const actualVx = entity.vx * dt;
    const actualVy = entity.vy * dt;

    // 更新航向（角度，0-360度）
    if (entity.vx !== 0 || entity.vy !== 0) {
      entity.heading = (Math.atan2(entity.vy, entity.vx) * 180 / Math.PI + 360) % 360;
    }

    // 检查新位置是否可通行（空中单位直接放行）
    const newX = entity.x + actualVx;
    const newY = entity.y + actualVy;

    // 按机动类型检查地形通行：空中任意，舰艇仅水域，地面单位不能入水
    const mobility = entity.mobilityType || 'wheeled';
    const passable = this.terrain.isPassableFor(newX, newY, mobility);

    if (passable) {
      entity.x = newX;
      entity.y = newY;
    } else {
      const horizPass = this.terrain.isPassableFor(newX, entity.y, mobility);
      const vertPass = this.terrain.isPassableFor(entity.x, newY, mobility);

      if (horizPass) entity.x = newX;
      if (vertPass) entity.y = newY;

      if (!horizPass && !vertPass) {
        entity.vx = 0;
        entity.vy = 0;
      }
    }

    // 边界限制
    entity.x = Math.max(0, Math.min(this.terrain.width, entity.x));
    entity.y = Math.max(0, Math.min(this.terrain.height, entity.y));

    // 同步高度（空中与海上单位由各自系统维护高度）
    if (!isAirEntity(entity) && entity.type !== 'naval') {
      entity.z = this.terrain.getElevation(entity.x, entity.y) + (entity.height || 0);
    }
  }

  // 编队跟随
  followFormation(entity, allEntities, dt) {
    const leader = allEntities.find(e => e.id === entity.formationLeader);
    if (!leader) {
      entity.formationId = null;
      return;
    }

    // 计算编队中的相对目标位置
    const offset = this.getFormationOffset(entity);

    // 考虑领导朝向的偏移
    const leaderDir = Math.atan2(leader.vy || 0.01, leader.vx || 1);
    const cos = Math.cos(leaderDir);
    const sin = Math.sin(leaderDir);

    const rotatedOffset = {
      x: offset.x * cos - offset.y * sin,
      y: offset.x * sin + offset.y * cos
    };

    entity.moveTarget = {
      x: leader.x + rotatedOffset.x,
      y: leader.y + rotatedOffset.y
    };

    this.moveEntity(entity, dt);
  }

  // 获取编队偏移（根据编型）
  getFormationOffset(entity) {
    const formation = this.formations.get(entity.formationId);
    if (!formation) return { x: 0, y: 0 };

    const index = formation.members.indexOf(entity.id);

    switch (formation.type) {
      case 'line':
        return { x: 0, y: (index - formation.members.length/2) * 30 };
      case 'column':
        return { x: -(index + 1) * 40, y: 0 };
      case 'wedge':
        const side = index % 2 === 0 ? 1 : -1;
        return { x: -(Math.floor(index/2) + 1) * 35, y: side * (Math.floor(index/2) + 1) * 20 };
      case 'circle':
        const angle = (index / formation.members.length) * Math.PI * 2;
        return { x: Math.cos(angle) * 50, y: Math.sin(angle) * 50 };
      default:
        return { x: -(index + 1) * 30, y: (index % 2 === 0 ? 1 : -1) * 30 };
    }
  }

  // 更新编队
  updateFormations(entities) {
    // 按编队ID分组
    const groups = new Map();

    for (const e of entities) {
      if (e.formationId) {
        if (!groups.has(e.formationId)) {
          groups.set(e.formationId, []);
        }
        groups.get(e.formationId).push(e);
      }
    }

    // 更新编队信息
    for (const [id, members] of groups) {
      if (members.length < 2) {
        // 解散过小编队
        for (const m of members) {
          m.formationId = null;
          m.formationLeader = null;
        }
        this.formations.delete(id);
        continue;
      }

      // 更新或创建编队
      const formation = this.formations.get(id) || {
        id,
        type: 'column',
        members: []
      };

      formation.members = members.map(m => m.id);

      // 选择领导（通常是第一个加入的或最前面的）
      const leader = members[0];
      leader.isFormationLeader = true;
      leader.formationLeader = leader.id;

      for (const m of members.slice(1)) {
        m.isFormationLeader = false;
        m.formationLeader = leader.id;
      }

      this.formations.set(id, formation);
    }
  }

  // 创建编队
  createFormation(entityIds, type = 'column') {
    const id = 'formation_' + Date.now();
    this.formations.set(id, {
      id,
      type,
      members: entityIds
    });
    return id;
  }

  // 改变编队阵型
  changeFormation(formationId, newType) {
    const formation = this.formations.get(formationId);
    if (formation) {
      formation.type = newType;
    }
  }

  // 更新高度（空中单位）
  updateAltitude(entity, dt) {
    if (entity.targetAltitude !== undefined) {
      const diff = entity.targetAltitude - entity.z;
      const climbRate = 50 * dt; // m/s

      if (Math.abs(diff) < climbRate) {
        entity.z = entity.targetAltitude;
      } else {
        entity.z += Math.sign(diff) * climbRate;
      }

      // 高度限制
      entity.z = Math.max(0, Math.min(entity.maxAltitude || 10000, entity.z));
    }
  }

  // 碰撞回避
  avoidCollisions(entity, allEntities) {
    // 空中单位不参与地面单位的水平排挤（另有垂直间隔与机动规避逻辑）
    if (isAirEntity(entity)) return;

    const avoidanceRadius = 30;
    let avoidX = 0;
    let avoidY = 0;

    for (const other of allEntities) {
      if (other.id === entity.id || other.hp <= 0) continue;

      const dx = entity.x - other.x;
      const dy = entity.y - other.y;
      const dist = Math.hypot(dx, dy);

      if (dist < avoidanceRadius && dist > 0) {
        // 排斥力
        const force = (avoidanceRadius - dist) / avoidanceRadius;
        avoidX += (dx / dist) * force;
        avoidY += (dy / dist) * force;
      }
    }

    // 应用回避力
    if (avoidX !== 0 || avoidY !== 0) {
      entity.x += avoidX * 5;
      entity.y += avoidY * 5;
    }
  }

  // 设置移动目标
  setMoveTarget(entity, x, y) {
    entity.moveTarget = { x, y };
  }

  // 设置路径
  setPath(entity, path) {
    entity.path = path;
    if (path && path.length > 0) {
      entity.moveTarget = path[0];
    }
  }
}

module.exports = MovementSystem;
