# SimCombat Pro

军事仿真推演系统（Node.js + Express + WebSocket + Leaflet + Three.js），支持想定编辑、地形部署、实时推演、空战格斗 / RL 训练、回放归档以及 2D/3D 联动展示。

## 当前状态

- **自动化测试**：`65/65` 通过（`cd pro/server && npm test`），覆盖阶段状态机、命令校验、差分/降频广播、回放流程、ECS 组件与全系统迁移、空战/智能 AI/行为树/BFMTrainer、模型 LOD 与视觉资产等。
- **服务端**：权威阶段状态机（`editing / running / replay / finished`）、增量状态广播 `stateDelta`、广播降频、轻量 ECS（`Transform` / `Health` 组件）、事件累积、回放归档。
- **客户端**：可浮动/停靠的「态势监视」主面板，以及 6 个可独立浮动、缩放、收起/展开、停靠、收成一列的小模块；五步上手引导与页面级 Toast 反馈。
- **场景与模型**：本地化 three r128 `GLTFLoader.js`；6 个基础 GLB 模型均配有两级低模（`*_lod1.glb` / `*_lod2.glb`，三级 LOD 切换）；`TerrainStyler` 支持 3D 地形着色与等高线。
- **对战能力**：地面/空战对决，支持规则、混合与 RL 策略（`BFMPolicy` / `BFMTrainer`）。

## 环境要求

- Node.js 18+（已验证 Node.js 20）
- 现代浏览器（支持 WebGL / pointer events）
- 无需数据库或额外后端服务

## 快速开始

```bash
cd pro/server
npm install
npm start
```

浏览器打开 `http://localhost:3002`（端口被占用时服务端自动顺延）。

运行测试：

```bash
cd pro/server
npm test
```

重建模型 LOD（替换或新增基础 GLB 模型后执行）：

```bash
cd pro/server
npm run build:lod
```

## 五步上手流程

左侧「想定」面板顶部有常驻步骤条与引导卡，系统会根据当前状态提示下一步操作：

1. **选模板**：在「想定模板」选择预设想定（或空白想定）。服务端用一条 `applyTemplate` 命令完成 停演→清场→生成绑定地形→按地形适配部署→自动显示地形。
2. **看地形**：模板切换后自动勾选「地形」显示高程明暗与地形类型配色；顶部「地形样式」可切换地形类型 / 高程分层 / 坡度着色，3D 视图可勾选「等高线」（50m 等高距）。
3. **部署**：预设兵力已按地形适配放置（建筑/水域不可通行，坦克、步兵只能走公路、巷道、草地）。需要增删时把「编辑模式」切到添加红军/蓝军后点击地图。
4. **推演**：点击顶部「▶ 开始」（引导卡也会给出主操作按钮）。运行中可暂停/单步，地面单位经 A* 寻路绕开建筑。
5. **复盘**：推演结束自动归档回放；底部常驻回放条可选择已保存回放并播放，支持拖动进度与倍速。关闭回放即退出回放阶段返回编辑。

空战对决：选择「空战对决」模板后自动对称布置红蓝起飞点；在「空战」页选机型后直接「开始格斗」。若选 RL 策略，点「训练并启用 RL」会在训练完成后自动切换到 RL 决策。

## 交互与引导机制

- **步骤条 + 引导卡**（`client/js/core/WorkflowGuide.js`）：由 `AppState` 驱动的真实五步状态机，展示当前步骤意图与主操作按钮，可收起并在本地记忆折叠状态。
- **阶段横幅**：推演/回放中顶部提示配置锁定原因，并提供「暂停推演 / 退出回放」快捷按钮。
- **页面级 Toast**（`client/js/core/Toast.js`）：关键命令成功/失败、模板应用、回放归档等即时反馈，不遮挡态势画布。
- **日志面板**：保留完整操作与战斗日志，可导出。
- **可停靠面板**：
  - 右侧「态势监视」主面板头部固定显示状态、交火、红损、蓝损实时摘要；点击「浮动」或拖动标题栏可移到主画面上方，支持拖动、右下角缩放、收起/展开、双击切换浮动/停靠，布局与尺寸自动记忆。
  - 面板内 6 个模块——「单位实时状态 / 视角跳转 / 战损统计 / 实时态势 / 推演结论 / 推演日志」——均可独立浮动、缩放、收起/展开和停靠回右侧；工具栏「收成一列」将全部模块停靠并收起为单列摘要，「展开全部」恢复内容。模块布局独立记忆，浮动后内部数据仍实时更新。

## 目录结构

```text
pro/
├── client/
│   ├── index.html
│   ├── css/style.css
│   ├── vendor/                 three.min.js、GLTFLoader.js、Leaflet 等本地依赖
│   ├── assets/models/          6 个基础 GLB + 12 个 LOD 低模
│   └── js/
│       ├── core/               EventBus / AppState / CommandClient / Toast / ReplayController /
│       │                       SituationPanel / DockableModules / WorkflowGuide
│       ├── scene/              SceneAdapter / SceneRegistry / ModelLibrary / TerrainStyler
│       └── Map2D.js、View3D.js、main.js 等
├── server/
│   ├── server.js
│   ├── scripts/build-model-lod.js  零依赖 GLB 低模生成脚本
│   ├── src/
│   │   ├── ai/                 BFMPolicy / BFMTrainer
│   │   ├── commands/           CommandRouter / Dispatcher / handlers
│   │   ├── data/equipment/     装备数据库与视觉 LOD 描述
│   │   └── engine/             Simulation / PhaseState / StateBroadcaster / BroadcastScheduler /
│   │                           ecs/World、systems/、ai/、terrain 等
│   └── tests/                  Node 内置测试套件
├── shared/                     共享坐标数学
└── *.md                        架构路线、回归清单等文档
```

### 关键协议

- 状态消息携带权威 `phase`，客户端据此驱动引导与锁定，不再依赖零散布尔量。
- 状态广播默认发送 `stateDelta`（新增/变化/移除实体），全量/差分按实际 JSON 负载字节数取更小者，并按周期回退全量 `state`；地形变更后强制全量。客户端按 `seq` 校验连续性，发现旧包直接丢弃、序号缺口自动发 `getState` 补发。
- 航迹 `trails` 与 `missiles` 未变化时在 `stateDelta` 中省略，客户端沿用上一帧；`combatEvents` 每帧携带，不省略。
- 推演广播默认每个 tick 发送；设置环境变量 `SIM_BROADCAST_INTERVAL_MS=1000` 可降频，空闲 tick 被合并以减少序列化与带宽，被跳过 tick 的战斗事件累积到下一次发送；含新战斗事件的 tick、命令广播、推演结束帧与空战对决始终保持即时发送。
- 地形栅格不随每 tick 广播，单独通过 `terrain` 消息与 `terrainVersion` 下发。
- 命令统一返回 `commandResult`（`cmd / success / message`）；`CommandClient.request()` 可等待回执。
- 组合命令：
  - `applyTemplate { template, templateName, preset, scenario }`：一次完成模板应用与地形部署。
  - `resetSession`：停演 + 原位重置。
  - `replayExit`：退出回放阶段并恢复编辑。

### 场景与模型层

- `SceneAdapter` / `SceneRegistry` 统一 `sync / select / focus / clear / resize / dispose`；`Map2D` 与 `View3D` 均实现 `focusEntity` 与 `dispose`，页面卸载时统一释放地图、WebGL 与克隆材质。
- `ModelLibrary.loadDescriptor()` 支持装备描述符 `lod` 多级模型（`{ model, lod: [{ model, distance }] }`），任一级加载失败自动跳过；`createInstance()` 克隆每级材质并保持共享几何体，`disposeInstance()` 只释放实例克隆材质，不误伤模板。
- `GLTFLoader.js` 已本地化到 `client/vendor/`（three r128 官方版本），`index.html` 优先本地加载并保留 CDN 兜底；6 个基础模型均配置三级 LOD（`lod0` 原模型、`*_lod1.glb` 约 50% 面、`*_lod2.glb` 约 18% 面，切换距离 900 / 2800）。低模由 `server/scripts/build-model-lod.js` 生成，可用 `npm run build:lod` 重新构建。
- `View3D.setModelDescriptors()` 自动归一化装备库条目（兼容 `database[key].visual` 嵌套）；连接建立后服务端主动下发 `equipment`，客户端同步给 3D 视图，模型异步加载完成后自动替换先前的降级几何体。
- `TerrainStyler` 负责 3D 地形着色与等高线：坡度采用与服务端一致的中心差分公式，支持 `type / elevation / slope` 三种着色并叠加光照晕渲，等高线由 Marching Squares 生成 `LineSegments`。
- `World` 将 `x/y/z/heading/vx/vy`（Transform）与 `hp/maxHp`（Health）收口为权威组件，实体对象上保留自有可枚举访问器作为长期兼容层。服务端实体访问已统一：Movement/Perception/Combat、SmartTacticalAI/TacticalLearner、BehaviorTree、AirCombatSystem/FlightModel/MissileSystem/AirCombatAI、BFMTrainer、Simulation 与命令处理器均直接读写组件（`world.getTransform/getHealth`，导弹/航迹/接触副本等普通对象自动回退）。

## 文档

- [`pro/ARCHITECTURE_ROADMAP.md`](pro/ARCHITECTURE_ROADMAP.md)：目标架构与分阶段改造路线
- [`pro/DESIGN.md`](pro/DESIGN.md)：设计与建模说明
- [`pro/REGRESSION_CHECKLIST.md`](pro/REGRESSION_CHECKLIST.md)：人工与自动回归清单
- [`pro/REVIEW_FINDINGS.md`](pro/REVIEW_FINDINGS.md)：历史评审发现
