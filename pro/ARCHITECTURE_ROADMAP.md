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
- **已落地（第十轮）**：新增画布地形图例 `TerrainLegend`，按当前地形实际出现的色块动态显示名称、通行/隐蔽含义与占比，并随地形开关、地形预设、2D/3D 视图及 3D 着色模式（类型/高程/坡度）自动切换；修复 2D 地形叠加瓦片缩放错位问题：改为把每个栅格单元的真实经纬度边界投影到当前缩放级别的 Web Mercator 瓦片像素，不再按瓦片拉伸，同时修正栅格行序上下翻转，任意缩放级别下同一格始终位于同一地理位置。
- **已落地（第十一轮）**：3D 地形与单位可读性/交互优化（零付费资源）：更自然地形调色板、程序化 Canvas 细节纹理、`MeshStandardMaterial`、半球光与覆盖全图的方向光阴影、地形 1.6 倍纵向显示及 `TerrainStyler.sampleElevation` 双线性采样；装备模型视觉比例放大并自动底部贴地/舰艇贴水面/血条随模型缩放，3D 地面点击改为射线拾取真实地形表面；3D 相机支持模板/视图切换自动适配单位范围、聚焦选中/战场总览/加减缩放按钮、双击单位近景聚焦（最小 12 距离）、指数滚轮缩放与距离自适应平移，并加入远距离最小屏幕尺寸自适应模型放大（最多 5 倍，靠近恢复真实比例）。
- **已落地（第十二轮）**：修复多模块状态一致性与画布信息重复：3D 血条改为每帧按 HP 同步宽度比例与颜色；2D 单位标记新增实时血条（原地更新 DOM，避免每帧 `setIcon` 破坏状态）；地图标记点击回调改用最新实体快照，3D 点击在回放中改取当前回放帧；移除 2D 单位悬停摘要 tooltip，点击弹窗收敛为基础信息并改为单次绑定+`setPopupContent` 实时刷新（移除与 Leaflet 自动切换的冲突，推演中保持打开）；弹窗不再重复火力/探测详细数据，详细信息统一由右侧「单位实时状态」展示。
- **已落地（第十三轮）**：3D 点击拾取改为仅对实体可视模型主体射线求交（排除射程圈/血条/地形）并增加屏幕邻近容错，解决总选中同一单位；浮动模块内部自适应：日志面板填充剩余高度、推演结论居中并按窗口缩放字号、战损统计伤害曲线用 ResizeObserver 适配分辨率重绘；新增 3D 战斗打击特效（弹药弧线轨迹+尾迹、命中爆炸、伤害飘字、未命中、击杀殉爆、导弹发射指示线、空战管状航迹与导弹尾迹）；新增回放文件管理弹窗，支持查看摘要详情、播放与两步确认删除，服务端新增 `replayInfo` 命令并补充列表文件大小索引。
- **已落地（第十四轮）**：修复 3D→2D 切换后弹窗宽度停留在隐藏时 51px 导致文字溢出的问题（地图 `resize` 事件与视图切回时调用 `Popup.update()` 重新测量）；将「视角跳转」合并到「单位实时状态」红/蓝方按钮（切换阵营单位并定位跟随，再点取消），移除独立面板，右侧模块变为 5 个；3D 被击毁单位新增红色叉号 +「已击毁」标牌、隐藏血条、模型变暗半透明（异步加载模型替换/释放兼容 Sprite）；3D 单位移动改为逐帧平滑插值，地面/水面单位在相机拉远时按距离获得最高约 2.6 倍视觉位移速度并限制前导 ≤90m，近景（<400）或停止时快速收敛回权威逻辑位置。
- **已落地（第十五轮）**：梳理并修复推演结束弹窗三个按钮的行为与阶段门禁：`loadReplay` 增加 `finished` 阶段允许（修复结束弹窗「查看回放」被拒绝），查看回放优先使用自动归档名并支持回退最近回放；「留在战场」只关闭弹窗、不发送清理命令，主动按当前状态重绘并请求 `getState` 全量状态兜底，避免场景元素缺失；「清理场景」清空实体并重置选中面板/统计；弹窗改为局部 DOM 查询并先移除重复旧弹窗，避免事件绑定到旧按钮；回放退出后（`replayExit`）仍保留最终态势。
- **已落地（第十六轮）**：接入开放地形数据与 CC0 纹理增强：新增 `scripts/fetch-open-terrain.js`（极简 PNG 解码 + Mapzen/AWS Terrarium z11 下载/双线性采样/高程归一化/类型派生）与离线数据集 `src/data/terrain/real-beijing.json`；新增深模块 `OpenTerrainData` 解码/重采样并接入 `TerrainManager.generatePreset('real')`、命令白名单与客户端预设；新增 `TerrainTextures` 深模块加载 Poly Haven CC0 地表漫反射/法线贴图并转换为归一化细节图/法线贴图绑定到 `View3D` 地形材质（失败回退程序化纹理）；`TerrainStyler` 增加局部凹凸明暗与高海拔雪线混合；`Map2D` 增加七类程序化地表纹理叠加（放大到可辨认尺寸时绘制，保持缩放投影测试兼容）；补充 ATTRIBUTION/LICENSE 文档与离线地形测试。
- **已落地（第十七轮）**：消除地形栅格感：`TerrainStyler` 新增确定性值噪声/多尺度微起伏、Catmull-Rom 三次高程采样、`buildRefinedTerrain`（2 倍上采样到 399×399，细分坡度/山体阴影，按类型/坡度叠加微起伏且水体/城镇保持平整、边界渐隐）与 `buildRefinedColors`（类型颜色邻域平滑混合、局部凹凸、雪线）；`View3D` 改为直接世界坐标的高分辨率索引网格（159,201 顶点 / 316,808 三角形，平滑法线 + UV + 顶点色），`getTerrainElevationAt`、等高线与样式切换统一使用细分地形；`Map2D` 新增逐像素平滑晕渲 `drawTerrainSmoothTile`（双线性采样细分高程/坡度/阴影 + 两级颜色场模糊 + 自适应 50m 等高线），原矩形栅格绘制保留为回退；新增高分辨率地形与着色单元测试。
- **已落地（第十八轮）**：参照实景地形丰富度升级其余五个程序化预设：新增 `ProceduralTerrainGenerator` 深模块（确定性值噪声/FBM/脊线噪声、多源 BFS 水距、坡度场、河道曲线等），为 `mixed`（山地+河谷湖泊+城镇+林地+沙地）、`plain`（缓丘草甸+团块林+溪流池塘+村落）、`mountain`（多列山脊+深切河谷+山口浅滩+谷地聚落）、`urban`（环路/放射干道/街巷+河流运河+桥梁+公园湖泊）、`desert`（纵向沙丘+风蚀台地+干河床+不规则绿洲/棕榈林/小镇）生成自然地貌；`TerrainManager.generateDefaultTerrain/generatePreset` 统一接入（保留 real 开放 DEM 分支与 `presetMeta`）；`Map2D` 平滑渲染色场模糊收敛为单次小半径以保留道路/街区清晰度；新增五种预设地貌组合与高程范围测试。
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

- 已移除旧版 `v1` 原型及根目录遗留依赖；不触碰历史回放 JSON。
- 保持旧 WebSocket 命令名兼容；回放兼容 `type/equipmentType` 双字段。
- 模型资源缺失时必须降级到现有几何体/SVG，不能导致页面不可用。
- 坐标策略切换（锁定 vs 重投影）必须通过用户确认，避免静默改变战场态势。
- 所有 `dispose` 必须覆盖 Three.js 几何体、材质、纹理、Leaflet 图层和定时器。

- **已落地（第十九轮·打击闭环 MVP）**：新增 `Prng`、`WeaponProfiles`、`CombatResolver`（统一直射/间瞄/航炮、穿甲/克制/掩护/压制/环境/弹药）、`ScenarioSchema`/`ObjectiveSystem`（想定 v2、胜负条件、ROE）、`OperationalAssessment`（红蓝/裁判视角评估与威胁排序）、`StrikePlanner`（复用预览、经济/决胜模式、yalps MIT 整数规划+贪心回退、避免过度击杀、推荐射击阵位）、`BdaAssessor`（离散贝叶斯后验、视角隔离、证据链、再打击建议、效率/过度击杀汇总）；`Simulation`/`CombatSystem`/`SmartTacticalAI`/`BehaviorTree` 统一裁决并消费弹药/ROE/压制/目标分配；新增 `planning` 命令处理器与 `setScenarioSettings/setSideRoe/setUnitRoe/getOperationalAssessment/planStrike/applyStrikePlan/getBdaReport`；客户端新增 `TacticalOverlay`、`AnalysisPanels`、三个右侧模块与推演规则设置、BDA 导出/时间线跳转；新增 `docs/COMBAT_MODELS.md`、`THIRD_PARTY_NOTICES.md`，并安装 game-architect / game-engine-patterns / ecs-architecture / systems-thinking-skill 四个开源技能；补齐回放三视角 BDA 快照保存/加载、回放结束毁伤评估入口、地图右键快捷指挥菜单与 Shift/Ctrl 多选；移除旧版 v1 原型及根目录遗留依赖。
