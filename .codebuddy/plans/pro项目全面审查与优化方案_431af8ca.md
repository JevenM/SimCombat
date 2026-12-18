---
name: pro项目全面审查与优化方案
overview: 在不修改代码的前提下，完成 `pro` 项目执行逻辑缺陷、架构/技术框架、2D/3D 地图与装备建模、页面布局体验的证据化审查，并输出分优先级的优化路线与后续实施计划。
design:
  architecture:
    framework: html
  styleKeywords:
    - 军事指挥台
    - 深色科技
    - 高信息密度
    - 模块分区
    - 引导式工作流
    - 响应式
  fontSystem:
    fontFamily: 思源黑体
    heading:
      size: 18px
      weight: 600
    subheading:
      size: 14px
      weight: 600
    body:
      size: 12px
      weight: 400
  colorSystem:
    primary:
      - "#E94560"
      - "#238636"
      - "#1F6FEB"
    background:
      - "#0D1117"
      - "#161B22"
      - "#21262D"
    text:
      - "#FFFFFF"
      - "#C9D1D9"
      - "#8B949E"
    functional:
      - "#238636"
      - "#9E6A03"
      - "#DA3633"
      - "#1F6FEB"
todos:
  - id: audit-findings
    content: 使用[subagent:code-explorer]完成证据化审查报告
    status: completed
  - id: fix-execution-logic
    content: 使用[skill:lsp-code-analysis]核对调用链并修复执行逻辑
    status: completed
    dependencies:
      - audit-findings
  - id: server-command-layer
    content: 建立服务端命令校验与统一状态广播
    status: completed
    dependencies:
      - audit-findings
      - fix-execution-logic
  - id: coordinate-render-abstraction
    content: 重构坐标服务与2D/3D渲染抽象
    status: completed
    dependencies:
      - fix-execution-logic
      - server-command-layer
  - id: equipment-3d-models
    content: 使用[skill:多模态内容生成]生成装备三维模型
    status: completed
    dependencies:
      - coordinate-render-abstraction
  - id: layout-refactor
    content: 重构页面布局与引导式工作流
    status: completed
    dependencies:
      - fix-execution-logic
  - id: regression-checklist
    content: 执行核心流程回归并输出验收清单
    status: completed
    dependencies:
      - coordinate-render-abstraction
      - equipment-3d-models
      - layout-refactor
---

## 用户要求
- 全面梳理 pro 项目执行逻辑与功能顺序，定位绘制作战区域、增加作战对象、设置目标、开始暂停重置、回放、2D/3D 切换等流程中的实际缺陷，并列出可优化点。
- 评估现有软件设计架构与技术框架，提出分层、状态、坐标、命令、渲染方面的优化方案，改善作战地图与画布建模粗糙的问题。
- 优化页面功能布局，合并重复模块，整理分散入口，形成清晰、连贯、易操作的工作流。

## 产品概述
军事仿真推演桌面工作台的审查与优化计划。结果以证据化问题清单、架构升级方案、建模升级方案和页面布局重构方案呈现，并配套分阶段实施路线与回归验证清单。

## 核心功能
- 输出按严重程度排序的 bug 清单，包含触发条件、实际表现、期望行为、根因和修复位置。
- 建立服务端权威状态、命令校验、统一坐标和共享渲染抽象，降低竞态与重复逻辑。
- 将装备从方块示意升级为层级模型、材质、贴图、特效和可选精细模型。
- 重排页面信息架构，突出想定配置、推演控制、态势监视、回放和日志。
- 提供区域绘制、对象添加、目标设置、推演控制、回放和视图切换的回归验证方案。


## Tech Stack Selection
- 现有栈已确认：`pro/server` 使用 Node.js、Express、WebSocket，依赖仅包含 express、ws、body-parser、cors。
- 客户端为原生 HTML、CSS、JavaScript，本地 vendor 使用 Leaflet 实现 2D 地图，Three.js 实现 3D 视图。
- `DESIGN.md` 宣称 CesiumJS、DEM、HTN 等能力，但 `CesiumViewer.js` 未被页面加载，设计文档与实现不一致。
- 建议保持现状技术栈作为第一阶段基线，避免大规模迁移。引入轻量模块化和测试脚本，不优先引入 React 或大型构建链。
- 3D 模型资源优先采用 glTF/GLB，作为 Three.js 原生友好格式；2D 保留 SVG 图标并向统一图标配置收敛。

## Implementation Approach
总体策略是先产出证据化审查报告，再按风险从低到高修复执行逻辑、统一架构边界，最后升级渲染建模和页面布局。

关键决策：
- 服务端权威：模式、阶段、实体、目标、区域等规则由服务端校验，客户端只表达意图，避免多客户端绕过校验。
- 事件生命周期：战斗事件增加唯一编号和消费状态，状态广播不再反复触发重复日志与动画。
- 坐标统一：抽取共享坐标数学模块，作战区域变更时明确选择“重投影已有实体”或“锁定坐标基准”，避免静默漂移。
- 渲染分层：2D 与 3D 共享实体快照、选择态、事件流和坐标服务，各自只负责呈现。
- 性能：当前每 tick 对所有实体全量序列化和全量图层更新，复杂度为 O(N)。第一阶段采用脏标记与差分更新，将常规更新控制到 O(ΔN)；模型渲染引入 LOD、实例化和资源缓存，减少几何体与材质重复创建。
- 兼容性：保留旧 WebSocket 命令名和旧回放中的 type 与 equipmentType 兼容逻辑，采用渐进替换而非一次性重写。

## Implementation Notes
- 先生成 `REVIEW_FINDINGS.md`，所有问题必须带文件路径、行号、触发条件和修复建议，再进入代码改造。
- 修复顺序优先处理会导致数据丢失、状态错乱和重复事件的问题：重连清场、reset 语义、战斗事件重复、区域零范围、回放状态残留、重复保存绑定。
- 区域绘制必须校验最小面积、坐标有效性，并阻止浏览器右键菜单；区域变化后必须给出单位是否重投影的明确反馈。
- 编辑操作在推演运行中应禁用或二次确认；所有命令失败都要有可见回执。
- 当前日志使用 console，改造时暂沿用 console，但统一模块前缀、错误级别和节流，不打印完整状态、回放数组或大 payload。
- `dispose` 与资源释放必须覆盖 Three.js 几何体、材质、纹理、Leaflet 图层和定时器，避免 2D/3D 切换时内存增长。
- 不修改 `v1`，不触碰回放历史文件，不在同一任务中做无关重构。

## Architecture Design
```mermaid
flowchart LR
    UI[客户端页面与面板] --> CommandClient[命令客户端]
    CommandClient --> WebSocket[WebSocket通道]
    WebSocket --> CommandRouter[命令路由与校验]
    CommandRouter --> Simulation[仿真引擎]
    Simulation --> EventBus[领域事件]
    EventBus --> StateBroadcaster[状态广播]
    StateBroadcaster --> WebSocket
    WebSocket --> AppState[客户端状态仓]
    AppState --> SceneRegistry[场景注册中心]
    SceneRegistry --> Map2D[二维地图适配器]
    SceneRegistry --> View3D[三维视图适配器]
    SceneRegistry --> ModelLibrary[装备模型库]
```

### 模块关系
- 服务端分为命令路由、仿真引擎、状态广播、回放与配置存储。
- 客户端分为状态仓、命令客户端、事件总线、场景注册中心、二维适配器、三维适配器、模型库和 UI 面板。
- 统一坐标服务被服务端仿真、二维地图和三维视图共同使用。

## Directory Structure
本计划新增审查文档、共享坐标、命令与渲染模块，并修改现有入口、仿真、地图、三维视图和页面布局文件。

```text
pro/
├── REVIEW_FINDINGS.md                         # [NEW] 证据化审查报告：bug、触发条件、严重级别、根因、修复建议
├── ARCHITECTURE_ROADMAP.md                    # [NEW] 架构、建模、布局三阶段改造路线与验收标准
├── DESIGN.md                                  # [MODIFY] 校正设计文档与实现差异，记录目标架构
├── shared/
│   └── CoordinateMath.js                      # [NEW] 地理坐标与仿真坐标互转、区域校验、边界判定共享模块
├── server/
│   ├── server.js                              # [MODIFY] 拆分命令处理，加入校验、初始地形发送、统一广播
│   ├── package.json                           # [MODIFY] 增加 test 脚本，保持现有依赖最小化
│   ├── src/
│   │   ├── commands/
│   │   │   ├── CommandRouter.js               # [NEW] 命令分发、参数校验、错误回执
│   │   │   ├── ScenarioCommands.js            # [NEW] 创建实体、删除实体、移动、目标命令处理
│   │   │   ├── SimulationCommands.js          # [NEW] 开始、暂停、单步、重置、清空处理
│   │   │   └── ReplayCommands.js              # [NEW] 回放保存、读取、删除处理
│   │   ├── engine/
│   │   │   ├── Simulation.js                  # [MODIFY] 修正事件生命周期、reset 语义、tickRate 与状态快照
│   │   │   ├── StateBroadcaster.js            # [NEW] 统一状态序列化、差分字段与广播节流
│   │   │   └── TerrainManager.js              # [MODIFY] 配合地形导出与区域校验接口
│   │   └── data/
│   │       └── equipment/
│   │           └── Database.js                # [MODIFY] 增加模型、尺寸、材质、挂载点、LOD 视觉描述字段
│   └── tests/
│       ├── command-validation.test.js         # [NEW] 命令参数、模式、阶段、实体与目标校验测试
│       ├── event-lifecycle.test.js            # [NEW] 战斗事件不重复消费测试
│       └── replay-flow.test.js                # [NEW] 回放保存读取与状态隔离测试
└── client/
    ├── index.html                             # [MODIFY] 重排工作台布局，加载新模块，移除重复回放入口
    ├── css/
    │   └── style.css                          # [MODIFY] 建立设计令牌、响应式布局、工作流分区样式
    ├── assets/
    │   └── models/
    │       ├── tank.glb                       # [NEW] 坦克装备模型资源
    │       ├── apc.glb                        # [NEW] 装甲车装备模型资源
    │       ├── fighter.glb                    # [NEW] 战斗机装备模型资源
    │       ├── helicopter.glb                 # [NEW] 直升机装备模型资源
    │       └── ship.glb                       # [NEW] 舰艇装备模型资源
    └── js/
        ├── main.js                            # [MODIFY] 拆分职责，修复重连、保存、回放、编辑校验和命令反馈
        ├── Map2D.js                           # [MODIFY] 使用共享坐标，校验区域，完善地形叠加与图层释放
        ├── View3D.js                          # [MODIFY] 接入模型库、LOD、材质、资源释放和统一坐标
        ├── AirDuel.js                         # [MODIFY] 起飞点校验复用区域服务，命令结果可见化
        ├── EquipmentPanel.js                  # [MODIFY] 装备参数与视觉描述映射
        ├── AttackAnimations.js                # [MODIFY] 接入统一特效系统，避免重复触发
        ├── StatsPanel.js                      # [MODIFY] 适配重置与回放状态隔离
        ├── Minimap.js                         # [MODIFY] 实现小地图或移除死代码和空定时器
        ├── CesiumViewer.js                    # [MODIFY] 标记为可选适配器或明确废弃，避免文档误导
        ├── core/
        │   ├── AppState.js                    # [NEW] 客户端单一状态仓和派生状态
        │   ├── CommandClient.js               # [NEW] 命令发送、回执、失败反馈
        │   └── EventBus.js                    # [NEW] 客户端事件发布订阅
        └── scene/
            ├── SceneRegistry.js               # [NEW] 统一管理二维、三维场景注册与销毁
            ├── SceneAdapter.js                # [NEW] 场景适配器公共接口
            ├── ModelLibrary.js                # [NEW] glTF/GLB 加载、缓存、LOD 与降级
            ├── EffectSystem.js                # [NEW] 爆炸、烟雾、轨迹、攻击线统一特效管理
            └── SelectionService.js            # [NEW] 选中、高亮、定位、跟随统一状态
```

## Key Code Structures
建议用原生 JavaScript 的 JSDoc 表达以下接口，避免引入类型构建链。

```ts
interface CommandEnvelope {
  id: string
  cmd: string
  payload: object
  clientId: string
  timestamp: number
}
```

```ts
interface EntityVisualDescriptor {
  equipmentType: string
  modelUrl: string
  scale: number
  materials: object
  lod: object
  mountPoints: object
}
```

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



## 设计方向
基于桌面军事推演工作台，保留原生 HTML 页面结构，重构为四区工作台：顶部全局控制条、左侧引导式配置区、中央二维与三维态势画布、右侧态势监视区，底部仅保留回放时间轴和状态栏。

## 页面分区
### 顶部全局控制条
集中放置开始、暂停、单步、重置、视图模式、想定保存与加载。按运行状态禁用不可用按钮，减少误操作。

### 左侧引导式配置区
用步骤化流程组织“划定区域、部署对象、设置目标、推演参数”。装备编辑、AI 配置和空战对决改为次级抽屉，避免与核心流程混杂。

### 中央态势画布
2D 地图、3D 视图和分屏共用同一工具浮层。显示区域边界、实体、目标、射程和轨迹，切换视图时保持选中对象与镜头语义一致。

### 右侧态势监视区
聚合单位状态、战损统计、结论、日志。将视角跳转并入单位列表操作，删除重复回放管理入口，保留单一回放时间轴。

## 视觉与交互
使用深色指挥台风格，冷灰底色配红蓝阵营色和高亮强调色。模块采用卡片分层、细边框、低强度阴影和轻量化过渡。关键操作使用明确状态色与微动效，避免大面积动画干扰态势判读。

## Agent Extensions
### SubAgent
- **code-explorer**
  - Purpose: 继续只读梳理 pro 项目跨文件调用关系、功能入口、状态流和遗漏缺陷。
  - Expected outcome: 形成覆盖执行逻辑、架构、建模、布局的证据化问题清单，所有结论可追溯到文件和行号。

### Skill
- **lsp-code-analysis**
  - Purpose: 在修复前核对关键符号的定义、引用、调用层级和影响范围。
  - Expected outcome: 降低命令、状态、回放、坐标和渲染改造的回归风险，确认所有调用点同步更新。

- **多模态内容生成**
  - Purpose: 为坦克、装甲车、战机、直升机、舰艇等装备生成或细化 3D 模型资源。
  - Expected outcome: 产出可转换为 glTF/GLB 的装备模型草案，替代方块示意并支持模型库接入。
