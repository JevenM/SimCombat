# SimCombat Pro

军事仿真推演系统（Node.js + Express + WebSocket + Leaflet + Three.js），支持想定编辑、地形部署、实时推演、空战格斗 / RL 训练、回放归档以及 2D/3D 联动展示。

## 当前状态

- **自动化测试**：`82/82` 通过（`cd pro/server && npm test`），覆盖阶段状态机、命令校验、差分/降频广播、回放流程、ECS 组件与全系统迁移、空战/智能 AI/行为树/BFMTrainer、统一交战裁决与确定性随机、弹药/压制/毁伤状态、想定规则 v2/胜负条件、态势评估、打击筹划（yalps+贪心回退）、贝叶斯 BDA、模型 LOD 与视觉资产、开放 DEM 实景地形离线加载、五种程序化预设、高分辨率连续地形、地形图例/采样与瓦片投影一致性、回放三视角 BDA 快照、单位弹窗与 2D 血条等。
- **服务端**：权威阶段状态机（`editing / running / replay / finished`）、增量状态广播 `stateDelta`、广播降频、轻量 ECS（`Transform` / `Health` 组件）、事件累积、回放归档。
- **客户端**：可浮动/停靠的「态势监视」主面板，以及 6 个可独立浮动、缩放、收起/展开、停靠、收成一列的小模块；五步上手引导与页面级 Toast 反馈。
- **场景与模型**：本地化 three r128 `GLTFLoader.js`；6 个基础 GLB 模型均配有两级低模（`*_lod1.glb` / `*_lod2.glb`，三级 LOD 切换）；`TerrainStyler` 支持 3D 地形着色与等高线；2D 地形叠加按真实经纬度逐格投影，缩放不漂移；画布左下角提供随地形/视图/着色模式更新的地形色块图例；3D 地形使用程序化细节纹理、自然配色、纵向比例与阴影，模型按自适应比例显示并贴合地形；新增开放 DEM 实景地形预设、CC0 地表细节/法线纹理与 2D 地表纹理图案。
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
- **日志面板**：保留完整操作与战斗日志，可导出；模块浮动/缩放时日志列表、推演结论、战损曲线画布等内容自动适配窗口尺寸，画布按实际像素重绘。
- **回放文件管理**：底部回放条「🗂️ 管理」打开回放管理弹窗，可查看已保存回放的详情（保存时间、文件大小、帧数、时长、胜负/结束原因、伤亡伤害、初始兵力），支持播放与两步确认删除（同步删除磁盘文件）。推演结束弹窗三个按钮职责区分明确：「查看回放」在 `finished` 阶段直接加载自动归档回放（服务端已允许结束阶段 `loadReplay`）；「留在战场」不做任何清理并请求全量状态兜底恢复最终态势；「清理场景」才会清空服务端/客户端实体与面板。
- **3D 打击效果**：地面/空中交战时显示按武器类型区分的弹药飞行轨迹（子弹/炮弹/导弹/火箭炮弧线）、命中爆炸（闪光/火球/冲击波/烟团）、伤害飘字、未命中提示与击杀殉爆效果；空战航迹与导弹轨迹使用加粗管状轨迹，导弹发射时显示目标指示虚线。
- **实时状态一致性**：同一单位的 HP/状态在 2D 标记血条、3D 模型血条与颜色、右侧「单位实时状态」面板、单位下拉文字和点击弹窗中均来自同一份权威状态并逐帧同步；血条随 HP 实时变化。2D 单位取消重复的悬浮摘要 tooltip，仅保留「名称」标签与点击弹出的基础信息弹窗（火力/侦察等详细数据统一在右侧面板查看），点击弹窗在推演中保持打开并实时刷新。
- **3D 击毁与移动表现**：3D 中被击毁单位隐藏血条、模型变暗半透明，并在上方显示始终面向相机的红色叉号 +「已击毁」标牌；3D 单位位置按服务端状态做逐帧平滑插值，拉远时按相机距离自适应提高地面/水面单位的视觉移动速度（最多约 2.6 倍、前导距离 ≤ 90m），拉近后恢复真实速度并平滑收敛（仅影响 3D 视觉，仿真/2D/伤害仍以服务端为准）。
- **可停靠面板**：
  - 右侧「态势监视」主面板头部固定显示状态、交火、红损、蓝损实时摘要；点击「浮动」或拖动标题栏可移到主画面上方，支持拖动、右下角缩放、收起/展开、双击切换浮动/停靠，布局与尺寸自动记忆。
  - 面板内 8 个模块——「单位实时状态 / 战损统计 / 实时态势 / 战场评估 / 打击筹划 / 战后毁伤评估 / 推演结论 / 推演日志」——均可独立浮动、缩放、收起/展开和停靠回右侧；工具栏「收成一列」将全部模块停靠并收起为单列摘要，「展开全部」恢复内容。模块布局独立记忆，浮动后内部数据仍实时更新。
  - 「视角跳转」已合并进「单位实时状态」的红/蓝方按钮：点击切换阵营单位并定位跟随，再次点击同一按钮取消跟随；浮动状态下日志、结论、状态、战损曲线均随窗口尺寸自适应。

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
- `TerrainLegend` 在画布左下角绘制当前地形图例：仅列出地形数据中实际出现的色块，标注名称、通行/隐蔽含义与面积占比；跟随「地形」开关显示/隐藏，切换地形预设、2D/3D 视图及 3D 地形样式（类型 / 高程分层 / 坡度）时自动更新，可收起展开。2D 地形叠加与图例共用 `TerrainStyler.MAP2D_PALETTE`，瓦片按每个栅格单元的真实经纬度边界投影，保证任意缩放级别下图案一致。
- 3D 地形与模型交互（全部为免费程序化方案，无额外付费资源）：地形采用更自然的类型配色 + `MeshStandardMaterial` + 程序化 Canvas 细节纹理 + 半球光/方向光阴影，并以 1.6 倍纵向比例显示起伏（`TerrainStyler.sampleElevation` 双线性采样与网格一致）；装备模型采用可读性优先的视觉比例，底部自动对齐地形表面，舰艇贴合水面，射程圈贴合地面，点击地面直接拾取地形表面而非 y=0 平面。
- **打击闭环 MVP（可解释优先）**：
  - 统一 `CombatResolver` 裁决直射/间瞄/航炮，统一命中、护甲穿透、装备克制、地形掩护、压制、气象/昼夜修正与弹药消耗；战斗事件包含 `hitProb/roll/penetrated/ammoBefore/After/targetStateBefore/After` 及完整因子，可审查；
  - 单位新增弹药池、压制（0..1，步进衰减）、毁伤状态（intact/light/severe/disabled/destroyed）与功能效能；ROE 支持自由开火/遭袭还击/停火；装备 `WeaponProfiles` 提供弹药基数与穿甲/间瞄属性；
  - 想定规则 v2：随机种子（可复现）、气象（晴/雨/雾/雪）与时段（白天/黄昏/夜间）、胜负条件（全歼/限时按战力裁定/有效战力阈值/任务目标）、双方 ROE；左侧「推演规则」可设置，想定导出含 v2 字段；旧想定/旧回放兼容；
  - 右侧新增「战场评估 / 打击筹划 / 战后毁伤评估」三个可浮动模块：评估基于本方探测记忆（不泄露未探测敌情）并提供裁判视角、威胁排序与计算依据；筹划提供经济（省弹 70% 失能）与决胜（92% 失能、可集中 2 射手）模式、弹药预算、yalps 整数规划求解（失败回退贪心）、避免过度击杀、推荐射击阵位、地图箭头/阵位标绘与一键应用；BDA 采用离散贝叶斯后验融合命中事件与观测证据，区分红蓝/裁判视角，未观测目标标记「未确认」，输出目标状态/置信度/功能效能/证据链、弹药效率/每击杀耗弹/过度击杀、再打击建议、事件时间线（回放可跳转）并支持 JSON/Markdown/CSV 导出；结束弹窗新增「毁伤评估」入口。
- 开源地形数据与纹理（全部免费/可离线运行）：
  - 「⛰️ 地形预设」新增「实景地形 · 北京西山（开放 DEM）」：由 `node pro/server/scripts/fetch-open-terrain.js` 从 Mapzen/Tilezen Terrain Tiles（AWS Open Data，Terrarium z11，SRTM/3DEP/GMTED/ETOPO1）下载并离线生成 `pro/server/src/data/terrain/real-beijing.json`（高程 Int16 分米 + 类型 Uint8，约 158KB），运行时无需联网；地表类型由真实高程/坡度启发式派生（含山地/森林/平原/城镇/水域/沼泽）；署名见 `pro/server/src/data/terrain/ATTRIBUTION.md`。
  - 其余五个程序化预设由 `ProceduralTerrainGenerator` 统一生成自然地貌（不再是简单噪声/规则网格）：`mixed` 含西北/东北山脉、主河道支流与河漫滩湖泊、5 处城镇路网、成片林地、西南小块沙地；`plain` 为缓丘草甸 + 团块林地 + 溪流池塘 + 村落；`mountain` 为多列山脊、深切河谷、串珠湖与过河山口、山林与谷地聚落；`urban` 为环路/8 向放射干道/主次街巷、河流运河与跨河桥梁、两处大公园与湖泊；`desert` 为纵向沙丘、风蚀台地、干河床、不规则绿洲湖泊/湿地/棕榈林与绿洲小镇。地表类型仍与通行/隐蔽/速度参数联动。
  - 3D 地表细节：`client/js/scene/TerrainTextures.js` 异步加载 Poly Haven CC0 `aerial_ground_rock` 漫反射/法线贴图（`client/assets/textures/terrain/`，许可见同目录 `LICENSE.md`），漫反射转换为归一化灰度微细节图与顶点色相乘，法线贴图提供真实微起伏光照；加载失败自动回退程序化纹理。
  - 其他可选免费资源：ESA WorldCover（10m 土地覆盖，CC BY 4.0，可替换派生类型）、Copernicus DEM / SRTM / ALOS AW3D30（开放 DEM）、Natural Earth（公有领域矢量/栅格）、Poly Haven / ambientCG（CC0 地形纹理）、OpenTopography。
  - 细节增强：3D 地形不再直接使用 200×200 仿真栅格，而是通过 `TerrainStyler.buildRefinedTerrain` 做 Catmull-Rom 上采样 + 多尺度微起伏生成 **399×399 连续曲面**（约 25m 间距、31.7 万三角形），并在细分网格上重新计算法线与顶点色（类型颜色四邻域混合避免硬边界、局部凹凸明暗、山地高海拔裸岩/雪线）；单位贴地与拾取使用同一细分地形，不会悬空。2D 地形叠加改为逐像素平滑晕渲：双线性采样细分高程/坡度/山体阴影 + 两级颜色场模糊 + 50m 自适应等高线，消除 50m 方格平涂（矩形栅格绘制保留为回退）。
- 3D 相机交互优化：切换到 3D 或模板部署后自动适配到存活单位范围；提供「聚焦选中 / 战场总览 / 放大 / 缩小」快捷按钮；3D 中双击单位可快速近景聚焦（聚焦距离按模型尺寸自适应，最近可到 12 单位）；滚轮按滚动量指数缩放、右键平移速度随距离自适应；模型在远处会自动放大到最小屏幕可见尺寸（最多 5 倍），靠近后恢复真实比例。
- `World` 将 `x/y/z/heading/vx/vy`（Transform）与 `hp/maxHp`（Health）收口为权威组件，实体对象上保留自有可枚举访问器作为长期兼容层。服务端实体访问已统一：Movement/Perception/Combat、SmartTacticalAI/TacticalLearner、BehaviorTree、AirCombatSystem/FlightModel/MissileSystem/AirCombatAI、BFMTrainer、Simulation 与命令处理器均直接读写组件（`world.getTransform/getHealth`，导弹/航迹/接触副本等普通对象自动回退）。

## 文档

- [`pro/ARCHITECTURE_ROADMAP.md`](pro/ARCHITECTURE_ROADMAP.md)：目标架构与分阶段改造路线
- [`pro/DESIGN.md`](pro/DESIGN.md)：设计与建模说明
- [`pro/REGRESSION_CHECKLIST.md`](pro/REGRESSION_CHECKLIST.md)：人工与自动回归清单
- [`pro/REVIEW_FINDINGS.md`](pro/REVIEW_FINDINGS.md)：历史评审发现
