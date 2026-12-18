# SimCombat Pro 证据化审查报告

> 审查范围：`d:/Git/SimCombat/pro`（不修改 `v1`，不触碰历史回放文件）。  
> 审查方式：只读代码走查 + 跨文件调用链核对。  
> 严重级别：P0 = 功能失效/数据丢失/状态错乱；P1 = 高风险可用性或架构缺陷；P2 = 中低风险改进项。  
> **状态**：本报告记录的是修复前的代码事实；其中演习/实战双模式已重构为想定模板，相关行号可能已变化。

---

## 一、执行逻辑与功能顺序

### E-01【P0】手动命令（设置目标/移动/固守）在默认 AI 模式下无效

- **证据**
  - `server/src/engine/Simulation.js:905-948`：`commandMove`、`commandAttack`、`commandHold` 设置 `aiOverride`、`attackTarget`、`moveTarget`、`holdPosition`。
  - `server/src/engine/Simulation.js:325-327`：默认 `useSmartAI=true`，`step()` 走 `smartAI.updateAll()`。
  - `server/src/engine/ai/SmartTacticalAI.js`：全文对 `aiOverride|attackTarget|moveTarget|holdPosition` 搜索结果为 0。
  - `server/src/engine/Simulation.js:585-614`：`processAutoEngagement()` 通过 `findBestTarget()` 重新选敌，不读 `attackTarget`；行为树 `AttackTarget` 使用 `bb.target`，同样忽略显式目标。
- **触发条件**：用户点击实体详情里的“攻击”、地图右键移动或固守命令。
- **实际表现**：服务端返回 `success: true`，客户端日志显示“命令执行成功”，但单位行为不变。
- **期望行为**：人为命令优先级高于 AI；目标死亡/到达后自动解除覆盖。
- **根因**：命令层与 AI 决策层之间缺少统一的“人工指令覆盖”通道。
- **修复建议**：`SmartTacticalAI.updateAll()` 开头按 `aiOverride` 分流，或在 `Simulation.step()` 中先执行人工命令再调用 AI；增加解除条件与命令回执。

### E-02【P0】作战区域变更后已部署单位在地图上整体跳位

- **证据**
  - `client/js/Map2D.js:383-433`：`setExerciseArea()` 重设 `coordTransform`。
  - `client/js/Map2D.js:490-529`：`geoToSim()/simToGeo()` 依赖该变换渲染全部实体。
  - `client/js/main.js:2794-2845`：`startAreaMove()` 通过 `setExerciseArea()` 实时移动区域。
  - `client/js/main.js:2779-2790`：重置/删除区域只改变换，不通知服务端。
- **触发条件**：先添加单位，再划定/移动/重置/删除演习区域。
- **实际表现**：服务端实体 `x/y` 不变，地图用新变换显示，单位整体平移/缩放；删除区域退回默认原点再次跳位；地形叠加层缓存瓦片不重绘。
- **期望行为**：区域变化时实体地理位置保持不变，或明确提示并批量重投影。
- **根因**：地理坐标与仿真坐标的映射是客户端可变全局状态，未进入服务端权威状态。
- **修复建议**：统一坐标服务；区域变更时选择“锁定坐标基准”或批量发送 `moveEntity` 重投影；地形叠加层随变换失效重绘。

### E-03【P0】回放与实时状态竞争，回放画面被服务端推送覆盖

- **证据**
  - `server/server.js:517-535`：`loadReplay` 只发送回放，不停止仿真。
  - `client/js/main.js:95-98,112-114`：`onmessage` 收到 `state` 后无条件 `updateState()`。
  - `client/js/main.js:824-877`：`startReplay()` 设置 `replayActive/replayPlaying`，但不拦截 `state`。
- **触发条件**：推演仍在运行时加载/播放回放。
- **实际表现**：实时 state 与回放帧交替刷新 2D/3D、统计、日志、动画，画面抖动；结束弹窗判断也被干扰。
- **期望行为**：进入回放即暂停或屏蔽实时状态，退出回放后恢复。
- **修复建议**：`updateState()` 首行判断 `replayActive` 直接返回；服务端 `loadReplay` 主动 `stop()` 并广播。

### E-04【P0】重连即清空全局现场

- **证据**：`client/js/main.js:89-92` 连接成功后，只要本地 `simMode === 'exercise'` 就发送 `clearAllEntities`；`server/server.js:580-601` 会清空实体、统计、回放并广播。
- **触发条件**：客户端刷新、断线重连、多客户端任一连接建立。
- **实际表现**：其他客户端正在进行的推演被意外清空。
- **修复建议**：连接建立只请求初始快照；清空必须显式命令且带权限/确认。

### E-05【P0】重置强制替换为示例想定

- **证据**：`client/js/main.js:586-594` 发送 `reset`；`server/server.js:572-578` 执行 `sim.loadScenario(sim.sampleScenario())`。
- **实际表现**：用户绘制/部署的兵力被示例单位覆盖，区域坐标语义可能错配。
- **修复建议**：服务端保存 `currentScenario`，`reset` 只重置时间/血量/统计/回放；“加载示例想定”改为独立命令。

### E-06【P0】战斗事件重复消费

- **证据**
  - `server/src/engine/Simulation.js:316-317` 每 step 清空 `combatEvents`。
  - `server/src/engine/Simulation.js:865-886` 与 `server/server.js:611-619` 把残留事件随每次广播发出。
  - `client/js/main.js:348-366` 每次收到 state 都遍历 `combatEvents` 添加日志和触发动画。
- **触发条件**：`stop/createEntity/moveEntity/commandMove/commandAttack` 等非 tick 广播。
- **实际表现**：重复日志、重复攻击动画、错误击杀特效。
- **修复建议**：事件加唯一 id 与消费游标；状态快照与事件流分离；广播前清理已消费事件。

### E-07【P1】地形数据下发但客户端未使用

- **证据**：`server/server.js:160-165` 首帧携带 `terrain`；`client/js/main.js:110-120` 的 `case 'state'` 只处理 `data.state`；客户端未发送 `getTerrain`；`client/js/Map2D.js:199-218` 的 `loadTerrain/showTerrainOverlay` 因无数据直接返回。
- **实际表现**：“地形”勾选框无效，2D/3D 均无地形叠加。
- **修复建议**：首帧或 `case 'state'` 同时处理 `data.terrain`，或客户端主动请求 `/api/terrain`。

### E-08【P1】“保存想定”按钮双重绑定

- **证据**：`client/js/main.js:680` 绑定 `saveState()`；`client/js/main.js:1887-1889` 又绑定 `saveScenario()`。
- **实际表现**：一次点击下载两个不同文件；`saveState()` 保存的是运行时快照而非纯想定。
- **修复建议**：二选一或明确拆成“保存想定/导出运行时快照”两个按钮。

### E-09【P1】结束对话框“清理场景”只清客户端

- **证据**：`client/js/main.js:493-529` 的 `cleanupAfterGame()` 未发送任何命令；对比 `client/js/main.js:2121-2159` 的 `clearSceneAfterReplay()` 明确发送 `clearAllEntities`。
- **实际表现**：服务端实体/回放/统计仍在，下次开始旧战场复活。
- **修复建议**：清理场景同步发送 `clearAllEntities`。

### E-10【P1】电子战属性污染且干扰永不过期

- **证据**：`server/src/engine/systems/CombatSystem.js:222-235` 直接修改 `target.detection/accuracy`，未保存原始值；`CombatSystem.js:239-254` 的 `updateECM` 依赖从未赋值的 `_originalAccuracy`；`Simulation.step()` 未调用 `updateECM`。
- **修复建议**：保存原始值与持续时间，每 tick 调用 `updateECM`。

### E-11【P1】声纳判定恒假条件

- **证据**：`server/src/engine/systems/PerceptionSystem.js:146`：`if (!detector.sonar || !target.type === 'naval')`。
- **实际表现**：任意非水下单位只要探测者有声纳且距离够就会被声纳发现。
- **修复**：改为 `target.type !== 'naval'`。

### E-12【P1】区域绘制缺少最小面积与右键菜单拦截

- **证据**：`client/js/main.js:2528-2611` 右键拖拽绘制区域，无最小尺寸校验；`Map2D.js:420-433` 用 `latRange/lngRange` 做除法。
- **实际表现**：右键单击不拖动会生成零宽高区域，坐标变换出现 NaN/除零；浏览器右键菜单可能弹出。
- **修复建议**：校验最小经纬度跨度，阻止 `contextmenu` 默认行为，失败时给出可见提示。

### E-13【P2】推演步骤顺序不合理

- **证据**：`server/src/engine/Simulation.js:311-381`：感知→AI（其中已开火扣血）→运动→统计→记录帧→结束判定。
- **问题**：开火/命中基于上一帧位置；结束判定在记录帧之后，回放多一帧无胜负结果。
- **建议顺序**：感知→运动→AI 裁决→统计→结束判定→记录终帧。

### E-14【P2】其他确认问题

- `AirCombatSystem.js:366` 多机对决固定取前两架计算距离/aspect。
- `AirCombatSystem.js:199` 与 `MissileSystem.js:118-126` 用 `Date.now()` 判断干扰弹，暂停/低帧率下不可复现。
- `Simulation.js:335-346` SmartAI 战斗事件缺 `type` 字段，而客户端 `AttackAnimations.js:976,993` 按 `type` 分支。
- `server.js:290-304` `moveEntity` 不校验存活，z 未加 `entity.height`，与 `MovementSystem.js:158` 不一致。
- `server.js:443-452` `setEntityAI` 等配置命令只回请求方，其他客户端不同步。
- `MovementSystem.js:74-100` `else if (entity.path...)` 永远不可达。
- 演习区域仅客户端视觉，服务端地形边界固定 10000×10000，`FlightModel.js:110-138` 不按区域约束。
- `main.js:2162-2175` `saveScenario()` 导出已四舍五入的序列化实体，再加载会丢精度和字段。
- `main.js:70` 每 100ms 调用空函数 `minimapRender()`（`main.js:2186-2188`），`Minimap.js` 未实例化。

---

## 二、架构、技术框架与建模

### A-01【P0】设计文档与实现严重漂移

- `DESIGN.md:15-71` 宣称 CesiumJS 3D、真实 DEM/GeoTIFF、行为树+HTN、感知/通信体系。
- `client/index.html:9-11,570-600` 实际只加载 Leaflet、`three.min.js`、PolylineDecorator。
- `client/js/CesiumViewer.js` 全文 364 行未被任何代码引用，含硬编码 demo token（`:18`）、虚构 `/api/model/*` 路由（`:93-106`）、空 `loadTerrain`（`:352-356`）。
- `TacticalAI.js` 中的 `HTNPlanner` 在 `Simulation.js:30` 被实例化，但 `step()` 从未调用。

### A-02【P0】坐标体系不统一

- 仿真：平面 `x,y∈[0,10000]` 米 + `z`（`Simulation.js:167-170`）。
- 2D：仿射经纬度框（`Map2D.js:490-529`，默认范围 `0.09/0.11`）。
- 3D：`x→X, y→Z, z→Y`（`View3D.js:466-490`）。
- CesiumViewer：`x/111000` 当经度、`y/111000` 当纬度（`CesiumViewer.js:113-115`），忽略 `cos(lat)` 与椭球。
- 演习区又引入第四套 `coordTransform`（`Map2D.js:147-150,383-480`）。

### A-03【P1】服务端单体与全量广播

- `server.js:184-608` 是约 30 分支的巨型 `switch`，多处直接修改实体内部字段（`:290-304,:428-441`）。
- `Simulation.js` 约 1047 行，同时持有 terrain/combat/perception/movement/AI/replay/stats/blackboard。
- `server.js:611-620` 每 tick 向所有客户端发送全量 `state`；`getState()` 每帧序列化全部实体和 4 万项 `terrainType` 数组。
- `main.js` 单文件约 2550 行、149 处 `getElementById`，双渲染器同步逻辑重复（`main.js:289-301` 与 `:534-541`）。

### A-04【P1】装备建模与地形渲染过于粗糙

- `View3D.js:103-158` 坦克/舰船/默认单位使用 `BoxGeometry`/`ConeGeometry`；`:210-255` 手搓飞机由方块组合。
- `Map2D.js:531-719` 16 种 SVG 图标硬编码，`shapeMap` 与装备库键不完全一致。
- `Database.js:7-489` 只有数值参数，无模型、材质、尺寸、挂载点、LOD 字段。
- `TerrainManager.js:15` 有高程栅格，但 `View3D.js:67-101` 是平面地面，`Map2D.js:229-300` 只按类型涂平色。
- `TerrainManager.js:241-252` `loadFromData` 只接受等长数组，无 GeoTIFF/SRTM 解析。

### A-05【P2】性能与可维护性

- 各 system 每帧全表遍历，目标选择和碰撞近似 O(n²)。
- 全量回放帧存储（`Simulation.js:822-842`，上限 2 万帧）无压缩。
- 死代码：Minimap 未实例化 + 空 tick、CesiumViewer 未加载、TacticalAI 未调用、body-parser 未使用。
- `main.js:350-351` 每帧 `console.log` 全量实体与状态。
- 无测试、无模块系统、无类型检查。

---

## 三、页面功能布局与交互

### U-01【P0】推演/回放中缺少状态门禁

- **证据**：`main.js:380-386` 只有 `btnStart` 随 `isRunning` 变化；`btnStop(578)`、`btnStep(582)`、`btnReset(586)`、`btnClearAll(1881)`、区域四按钮(`597-611`)、编辑器(`1764-1834`)、装备操作(`EquipmentPanel.js:128-132`)、回放(`1651,1660`)、视图切换(`640-664`)均无门禁。
- **实际表现**：推演中可清空实体、删区域、改装备，导致状态错乱。
- **修复建议**：统一 `updateControlsByState(isRunning, isReplay)`，配置/破坏性按钮禁用并给出 title；破坏性操作统一二次确认。

### U-02【P0】配置与实体信息分散/重复

- 区域配置在 `index.html:100-111`，对象配置在 `113-158`，装备参数在 `281-317`，分属不同 tab。
- 实体信息三处重复：地图 popup（`Map2D.js:831-868`）、右侧 `selectedEntity`（`main.js:1200-1284`）、`contacts-list` 攻击按钮（`main.js:1306-1315`）。
- 命令入口 `commandAttack/commandMove/commandHold`（`main.js:2513-2525`）无常驻按钮，仅在探测到目标时动态生成。
- **修复建议**：合并为单一“实体详情与指挥”面板；popup 和 selectedEntity 降级为摘要；移除内联 `onclick`，改事件委托。

### U-03【P1】2D/3D 切换体验缺陷

- `main.js:640-664` 用 `display/width` 硬切；分屏改 50% 后未 `invalidateSize`（仅左右折叠 `625/635` 有）。
- `View3D.setVisible()`（`View3D.js:620`）只切 DOM，无相机同步和过渡。
- 右键语义冲突：2D 右键用于画/移区域（`main.js:2556/2819`），3D 右键平移（`View3D.js:544`）。
- 2D 无操作提示，3D 有（`index.html:414-419`）。
- **修复建议**：统一 `ViewManager`，切换后 `invalidateSize`、同步相机/fitBounds、保存视图状态、加过渡与模式提示条。

### U-04【P1】流程不连贯与入口重复

- 想定创建 5 步跨 3 个 section（`index.html:90/103/117/128`），校验失败只 `addLog`（`main.js:566-574`）。
- 空战配置、点选、态势条分散（`index.html:238-276`）。
- 回放控制条在底部（`index.html:423-435`），回放管理在右侧（`index.html:547-560`）；`startReplay()` 清空场景无提示（`main.js:824`）。
- 视角入口三处：右侧跳转（`464-471`）、单位定位（`456`）、顶部视图切换（`36-40`）。
- 想定来源四路径：`btnLoad(53)`、`btnLoadPreset(171)`、combat 自动加载(`main.js:1793`)、连接即清空(`main.js:90`)。
- **修复建议**：按“准备→推演→复盘”重组导航；步骤向导；单一回放时间轴；显示开关与图例合并。

### U-05【P2】细节问题

- 内联 `onclick="window.app..."`（`main.js:1312`）全局耦合、无禁用态。
- `addLog` 使用 `warning` 类型（`main.js:567`），但 `style.css:466-468` 只定义 error/success/combat，warning 无样式。
- 区域右键未拦截浏览器菜单（View3D 有，`Map2D` 未见）。
- 离线模式 checkbox（`index.html:335`）与 `baseMapType=offline`（`326`）语义重复，可能不同步（`main.js:715-743`）。
- z-index 无规范：`replay-bar 1000`(`style.css:502`)、`view3d-hints 100`(`733`)、`panel-toggle 100`(`109`)。

---

## 四、优化路线摘要

1. **P0 基础正确性**：人工命令覆盖、区域坐标权威化、回放状态隔离、重连不清场、reset 原位重置、事件生命周期、命令回执、地形数据接入、保存按钮去重。
2. **P1 架构与渲染**：命令路由 + schema 校验、统一坐标服务、状态 delta/事件流、Renderer 接口、高程场网格、glTF/GLB + LOD/InstancedMesh、统一特效系统。
3. **P2 结构与布局**：渐进式 ECS、清理死代码、四区工作台、引导式工作流、设计令牌与响应式、回归自动化。

详细路线见 `ARCHITECTURE_ROADMAP.md`。
