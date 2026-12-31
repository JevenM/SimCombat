# SimCombat Pro 架构、建模与布局改造路线

> 配套文档：`REVIEW_FINDINGS.md`。本路线按风险从低到高分为三阶段，保持现有 Node.js + Express + WebSocket + Leaflet + Three.js 技术栈作为基线，不引入 React 或大型构建链。

## 当前实施状态（流程与引导优化）

- **已落地**：`server/src/engine/PhaseState.js` 显式阶段机；`server/src/commands/` 声明式门禁 + 领域分发 + 统一 `commandResult`；`applyTemplate` / `resetSession` / `replayExit` 组合命令；状态广播移除逐格 `terrainType`，地形改为独立 `terrain` 消息与 `terrainVersion`。
- **已落地**：`client/js/core/` 下 `EventBus / AppState / CommandClient / Toast / ReplayController / WorkflowGuide`；五步流程引导卡、阶段锁定横幅、页面级 Toast、常驻回放时间轴、推演结束自动归档回放、空战自动布置与 RL 一键训练启用。
- **已落地（本轮）**：`StateBroadcaster` 实体级差分广播 `stateDelta`（新增/变化/移除 + 周期全量回退 + 结构剧变回退 + 地形变更强制全量），客户端增量合并与 `getState` 补发；`SceneAdapter/SceneRegistry` 扩展 `focus` 与 `dispose`，`Map2D/View3D` 实现聚焦与资源释放；`ModelLibrary` 支持描述符多级 LOD、失败级别跳过与实例材质独立释放；清理 `Minimap.js` / `CesiumViewer.js` 空实现、未使用的 `TacticalAI` 实例化与 `body-parser` 依赖。
- **已落地（第五轮）**：装备视觉描述符归一化与初始连接下发 `equipment`，GLB 加载完成后自动替换降级几何体；`TerrainStyler` 提供坡度/高程/类型着色、光照晕渲与 Marching Squares 等高线，顶部新增「地形样式」「等高线」控件；广播复用 `step()` 状态、按负载字节选择全量/差分、未变化 `trails/missiles` 省略、`sendFullState` 不再污染全局基线、客户端 `seq` 校验与回放帧复用；`World` 引入 Transform/Health 兼容组件访问器并移除损坏的 `/api/save`、`/api/load` 与 `exportState`。
- **已落地（第六轮）**：右侧态势面板改为固定头部实时摘要 + 可滚动内容区，新增 `core/SituationPanel.js` 支持拖拽浮动到主画面上方、角落缩放、收起/展开、停靠复位与布局记忆；停靠态收起为右上角摘要卡片；左侧配置栏结构保持稳定，仅同步 3D 视图 resize；修复 `View3D.dispose()` 未停止 `requestAnimationFrame` 导致刷新时控制台连续报错的问题。用无头浏览器真实页面验证了浮动、拖拽、缩放、持久化、实时摘要同步、GLB 模型替换与 3D 坡度/等高线。
- **已落地（第七轮）**：新增 `engine/BroadcastScheduler.js`，支持 `SIM_BROADCAST_INTERVAL_MS` 降频、空闲 tick 合并、战斗事件累积去重，命令/结束帧/空战对决即时发送（默认仍为每 tick 广播）；`World` 增加 `getTransform/getHealth` 解析，`MovementSystem / PerceptionSystem / CombatSystem` 已改为直接读写 Transform/Health 组件并补齐对比测试；新增装备视觉资产校验测试（`visual.model` 与 `lod` 文件存在性）。
- **已落地（第八轮）**：ECS 收尾：`SmartTacticalAI / TacticalLearner / BehaviorTree / AirCombatSystem / FlightModel / MissileSystem / AirCombatAI / BFMTrainer / Simulation / 命令处理器` 全部改为通过 `World.getTransform/getHealth` 读写组件（空战事件与导弹/航迹等普通对象保持原语义），删除确认无引用的废弃 `TacticalAI.js`，实体访问器保留为长期兼容层；新增 `core/DockableModules.js`，右侧面板小模块支持独立浮动、停靠、收起/展开、缩放，工具栏支持“收成一列 / 展开全部”，模块状态独立记忆。
- **已落地（第九轮）**：右侧面板「实时态势」「推演结论」从战损统计拆出为独立模块，现在共 6 个可停靠小模块；单位状态改为紧凑指标格、战损卡片与图表压缩高度、节流提示缩短为单行；`GLTFLoader.js` 从 three r128 官方仓库本地化到 `client/vendor/` 并接入 CDN 兜底；新增零依赖 `server/scripts/build-model-lod.js`，为 6 个基础 GLB 生成两级低模（约 50% / 18% 三角面，文件保持贴图与材质），`EquipmentVisuals` 接入三级 LOD（0 / 900 / 2800）。
- **待继续**：代码侧暂无阻塞项；如后续替换更高精度美术模型，放入 `client/assets/models/` 后执行 `npm run build:lod` 重新生成低模即可。

---

## 一、目标架构

```mermaid
flowchart LR
    UI[客户端页面与面板] --> CommandClient[命令客户端]
    CommandClient --> WS[WebSocket]
    WS --> Router[命令路由与校验]
    Router --> Sim[仿真引擎]
    Sim --> Events[领域事件]
    Events --> Broadcaster[状态广播]
    Broadcaster --> WS
    WS --> AppState[客户端状态仓]
    AppState --> SceneRegistry[场景注册中心]
    SceneRegistry --> Map2D[二维地图适配器]
    SceneRegistry --> View3D[三维视图适配器]
    SceneRegistry --> ModelLibrary[装备模型库]
```

### 分层职责

| 层 | 职责 | 当前问题 | 目标 |
|---|---|---|---|
| 命令层 | 参数校验、权限/阶段检查、幂等、回执 | `server.js` 巨型 switch，直接改实体 | `CommandRouter` + handler 注册表 + schema |
| 仿真层 | 权威状态、tick、规则裁决 | `Simulation.js` God Object | 保持引擎，抽离事件与快照 |
| 状态广播 | 序列化、差分、节流 | 每 tick 全量 state + 4 万项 terrain 数组 | `seq + delta entities + event stream` |
| 客户端状态 | 单一数据源、派生状态 | `main.js` 直接操作 149 处 DOM | `AppState` + `EventBus` |
| 场景层 | 2D/3D 同步、坐标、选择、特效 | 双渲染器各自实现 | `SceneRegistry` + `SceneAdapter` |
| 模型层 | 装备外观、材质、LOD、资源缓存 | 方块/手写 SVG | `ModelLibrary` + GLB + 图标注册表 |

---

## 二、阶段一：基础正确性（P0）

### 1. 人工命令覆盖通道

- **改造点**：`SmartTacticalAI.updateAll()` 或 `Simulation.step()` 在 AI 决策前处理 `aiOverride`。
- **行为**：`attackTarget / moveTarget / holdPosition` 优先级高于 AI；目标死亡、位置到达或显式 `clearOverride` 后解除。
- **验收**：设置目标后单位立即转向目标；暂停/恢复后命令仍有效；多客户端收到一致的命令状态。

### 2. 区域与坐标权威化

- **改造点**：新增 `shared/CoordinateMath.js`，封装地理↔仿真坐标、区域最小面积校验、边界判定。
- **策略**：仿真坐标保持米制权威；区域变化时默认“锁定坐标基准”，用户确认后才批量 `moveEntity` 重投影。
- **配套**：阻止 `contextmenu` 默认行为；区域无效时给出可见提示；地形叠加层随变换失效重绘。

### 3. 回放状态隔离

- **改造点**：`updateState()` 在 `replayActive` 时直接返回；服务端 `loadReplay` 主动停止仿真。
- **验收**：推演中加载回放，画面不再抖动；退出回放后实时状态正常恢复。

### 4. 事件生命周期

- **改造点**：战斗事件增加 `id` 和消费游标；广播状态不再附带已消费事件。
- **验收**：暂停、单步、创建/删除实体、停止后不会重复输出同一条战斗日志或动画。

### 5. 初始化与重置语义

- 连接建立只请求初始快照，不再自动 `clearAllEntities`。
- 服务端保存 `currentScenario`；`reset` 原位重置时间/血量/统计/回放，加载示例改为独立命令。
- 结束对话框“清理场景”同步发送 `clearAllEntities`。

### 6. 其他必修

- 首帧/HTTP 获取地形数据并接入 `Map2D.loadTerrain()`。
- 合并“保存想定”重复绑定。
- ECM 保存原始属性并按仿真时间恢复；修正声纳条件。
- `AirCombatSystem/MissileSystem` 的干扰弹改用仿真时间。
- 统一战斗事件 `type` 字段。

---

## 三、阶段二：架构升级与建模增强（P1）

### 1. 服务端命令层

新增：

```text
server/src/commands/
├── CommandRouter.js
├── ScenarioCommands.js
├── SimulationCommands.js
└── ReplayCommands.js
```

- 命令信封：`{ id, cmd, payload, clientId, timestamp }`。
- 每个 handler 声明允许阶段（`editing/running/replay`）与参数校验。
- 所有命令返回 `commandResult`，失败也要可见回执。
- 配置类命令广播给全部客户端。

### 2. 状态广播优化

- `StateBroadcaster.js` 统一序列化。
- 消息分为：`state:delta`、`event:combat`、`snapshot:full`。
- 地形类型大数组改为独立请求/版本化下发，不随每 tick 广播。
- 增加广播节流与脏标记，常规更新从 O(N) 降为 O(ΔN)。

### 3. 客户端状态与场景抽象

新增：

```text
client/js/core/AppState.js
client/js/core/CommandClient.js
client/js/core/EventBus.js
client/js/scene/SceneRegistry.js
client/js/scene/SceneAdapter.js
client/js/scene/SelectionService.js
```

`SceneAdapter` 接口：

```ts
interface SceneAdapter {
  sync(entities: object, options: object): void
  select(entityId: string): void
  focus(entityId: string): void
  clear(): void
  resize(): void
  dispose(): void
}
```

- 2D/3D 共享实体快照、选择态、事件流、坐标服务。
- 视图切换统一走 `SceneRegistry`，自动 `invalidateSize`、相机同步、状态保存。
- 清理所有定时器、Three.js 资源、Leaflet 图层。

### 4. 地形高程进入渲染

- 用 `TerrainManager.elevation` 构建高度场：`PlaneGeometry` 顶点位移 + `vertexColors` + 法线 + 坡度材质。
- 2D 叠加层从平色扩展为高程晕渲/等高线。
- 地形随区域变换失效重绘。

### 5. 装备模型升级

- `Database.js` 增加 `visual: { model, scale, materials, lod[], mountPoints }`。
- 新增 `ModelLibrary.js`：加载 GLB、缓存、按距离 LOD、同型实例化、加载失败降级到现有几何体。
- 2D SVG 图标抽成 `equipmentType → icon` 注册表，与装备库键对齐。
- 特效统一由 `combatEvents` 驱动，整合 `AttackAnimations.js`、Map2D/View3D 中的分散特效逻辑。

**验收**：至少坦克、装甲车、战斗机、直升机、舰艇五类装备使用层级模型；切换 2D/3D/分屏无资源泄漏；低端设备可降级到简化模型。

---

## 四、阶段三：结构规模化与布局重构（P2）

### 1. 渐进式 ECS

目标是将实体拆为组件：`Transform / Health / Mobility / Combat / Perception / AI / Visual`，系统按组件查询。

当前进度：`server/src/engine/ecs/World.js` 将 `Transform(x/y/z/heading/vx/vy)` 与 `Health(hp/maxHp)` 设为权威组件，实体对象上保留自有可枚举访问器作为长期兼容 facade，保证外部调用、`serializeEntity`、`getState` 输出不变。服务端系统已全部改为通过 `world.getTransform/getHealth` 直接读写组件（空战链、智能 AI、行为树、BFMTrainer、Simulation 与命令处理器；导弹、落点、航迹、接触副本等未挂接对象自动回退为自身）。

### 2. 清理

- 删除或明确废弃 `CesiumViewer.js`、`Minimap.js` 空实现、未调用的 `TacticalAI/HTNPlanner`、未使用的 `body-parser`。
- 移除逐帧全量 `console.log`。
- 校正 `DESIGN.md`，区分“已实现”与“目标能力”。

### 3. 页面布局

四区工作台：

- 顶部全局控制条：开始/暂停/单步/重置、视图模式、想定保存/加载；按状态禁用不可用按钮。
- 左侧引导式配置区：步骤化“划区域→部署对象→设目标→推演参数”；装备/AI/空战作为次级抽屉。
- 中央态势画布：2D/3D/分屏共享工具浮层与选中语义，显示区域、实体、目标、射程、轨迹。
- 右侧态势监视区：单位状态、战损统计、结论、日志；视角跳转并入单位列表。
- 底部：单一回放时间轴与状态栏。

视觉规范：

- 深色科技指挥台风格；背景 `#0D1117/#161B22/#21262D`，文字 `#FFFFFF/#C9D1D9/#8B949E`，强调 `#E94560/#238636/#1F6FEB`。
- 思源黑体，标题 18px/600，副标题 14px/600，正文 12px/400。
- 卡片分层、细边框、低强度阴影、轻量微动效。
- CSS 变量定义颜色、字体、间距、层级；统一 z-index；响应式断点。

---

## 五、回归验证清单

| 流程 | 验证点 |
|---|---|
| 区域绘制 | 最小面积校验、右键菜单拦截、零范围不崩溃、单位位置不跳变 |
| 对象添加 | 区域外点击有反馈、单位类型合法、添加后 2D/3D 同时出现 |
| 目标设置 | 人工命令优先于 AI，目标死亡后解除，失败有回执 |
| 推演控制 | 开始/暂停/单步/重置语义正确；运行中禁用配置操作 |
| 回放 | 实时/回放互斥；重复播放统计一致；退出恢复实时状态 |
| 2D/3D 切换 | 相机/选中态一致；分屏尺寸正确；无内存增长 |
| 地形 | 开关可显示高程/类型；区域变更后叠加层同步 |
| 装备模型 | GLB 加载、LOD 切换、降级路径可用 |
| 多客户端 | 命令广播一致；重连不清空他人现场 |
| 性能 | tick 广播量下降；实体数增加时帧率稳定 |

---

## 六、风险与约束

- 不修改 `v1`，不触碰历史回放 JSON。
- 保持旧 WebSocket 命令名兼容；回放兼容 `type/equipmentType` 双字段。
- 模型资源缺失时必须降级到现有几何体/SVG，不能导致页面不可用。
- 坐标策略切换（锁定 vs 重投影）必须通过用户确认，避免静默改变战场态势。
- 所有 `dispose` 必须覆盖 Three.js 几何体、材质、纹理、Leaflet 图层和定时器。
