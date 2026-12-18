---
name: 修复空战对决起飞点弹窗
overview: 修复选择“空战对决·双机格斗”后无法在地图上添加红蓝战机起飞点、仍弹出划定区域提示的问题，改为自愈式坐标基准并移除过时提示。
todos:
  - id: verify-call-chain
    content: 使用 [skill:lsp-code-analysis] 核查坐标基准调用链
    status: completed
  - id: harden-coordinate-frame
    content: 强化 ensureCoordinateFrame 与默认区域自愈逻辑
    status: completed
    dependencies:
      - verify-call-chain
  - id: fix-airduel-flow
    content: 移除空战起飞点阻断弹窗并自动进入红方点选
    status: completed
    dependencies:
      - harden-coordinate-frame
  - id: bump-cache-version
    content: 升级脚本版本号并更新回归清单
    status: completed
    dependencies:
      - fix-airduel-flow
  - id: regression
    content: 执行语法测试与空战模板回归验证
    status: completed
    dependencies:
      - bump-cache-version
---

## 用户要求
切换想定到“空战对决·双机格斗”后，无法在地图上添加红蓝战机起飞点，仍弹出“请先点击工具栏「划定区域」设置作战区域，或选择「预设对抗」想定后再布置战机”的提示。需要修复该错误提示与阻断逻辑，使空战模板可直接完成起飞点点选和自动布置。

## 产品概述
空战对决模板应是独立可用的想定入口，不再依赖旧“演习/实战”模式判断，也不应因坐标基准缓存或状态不同步阻断用户操作。

## 核心功能
- 进入空战对决模板后自动准备可用坐标基准。
- 红方、蓝方起飞点点选不再弹出过时提示。
- 对称自动布置可直接使用默认作战区域。
- 2D、3D、分屏视图下均能继续使用空战起飞点布置流程。
- 补充回归验证，确认从空白想定切换到空战对决后流程完整可用。

## 技术栈
- 现有项目为原生 HTML、CSS、JavaScript 客户端。
- 服务端为 Node.js、Express、WebSocket。
- 2D 地图使用 Leaflet，3D 视图使用 Three.js。
- 共享坐标逻辑位于 `pro/shared/CoordinateMath.js`，客户端通过普通 script 标签加载。

## 实施思路
采用“自愈坐标基准 + 非阻断交互”的修复策略：在空战模板进入时确保坐标基准可用，在空战控制器中不再用弹窗阻断起飞点点选，而是自动修复或给出页面内提示。

关键决策：
- `ensureCoordinateFrame()` 应成为强保证入口：只要地图对象存在，就必须返回可用坐标变换，不能因局部状态或脚本缓存差异直接失败。
- `AirDuel` 不应依赖可选方法是否存在来决定是否允许用户操作；即使主程序旧缓存缺少该方法，也应有本地兜底。
- 删除“选择预设对抗想定”这类过时提示，因为模板合并后空战对决本身已包含默认区域。
- 入口切换后自动进入红方起飞点点选，减少用户额外操作，同时保留手动切换红蓝方能力。
- 通过版本号升级脚本引用，降低浏览器混合缓存旧 `main.js` 与新 `AirDuel.js` 导致的风险。

## 实施注意事项
- 重点核查 `AirDuel.handleMapClick()`、`AirDuel.autoDeploy()`、`main.js` 的 `ensureCoordinateFrame()` 与 `installDefaultCoordinateFrame()`、`Map2D.setExerciseArea()` 的调用关系。
- 不要恢复旧的 `simMode === exercise/combat` 判断，继续沿用 `scenarioTemplate`。
- `ensureCoordinateFrame()` 修复时优先复用 `map2d.coordTransform`，其次使用 `map2d.exerciseBounds`，最后使用 `CoordinateMath.DEFAULT_BOUNDS`。
- 即使 `CoordinateMath` 因缓存缺失，也应使用项目内固定默认边界构造最小可用变换，避免继续弹窗。
- 非致命失败改为页面内提示或日志，不使用 `alert` 阻断拾取模式。
- 保持既有命令协议和回放兼容，不修改历史回放文件。
- 不修改 `v1`。

## 目录结构
```text
d:/Git/SimCombat/pro/
├── client/
│   ├── index.html                         # [MODIFY] 升级脚本版本号，确认空战模板入口脚本加载顺序
│   ├── js/
│   │   ├── main.js                        # [MODIFY] 强化坐标基准安装与模板切换流程
│   │   ├── AirDuel.js                     # [MODIFY] 移除阻断弹窗，增加自愈和页面内提示
│   │   └── Map2D.js                       # [MODIFY] 确保默认区域设置失败时安全返回，不破坏初始化
│   └── css/
│       └── style.css                      # [MODIFY] 如新增提示样式则补充，否则保持不变
├── shared/
│   └── CoordinateMath.js                  # [MODIFY] 固化默认边界与变换构造的兜底能力
└── REGRESSION_CHECKLIST.md                # [MODIFY] 补充空战对决起飞点回归项
```

## 验证方式
- 使用 Node 语法检查覆盖修改过的 JavaScript 文件。
- 运行 `pro/server` 现有自动化测试，确认无回归。
- 人工回归：空白想定切换到空战对决、点选红方起飞点、点选蓝方起飞点、对称自动布置、切换 2D/3D/分屏后继续点选、开始格斗。

## Agent Extensions
### Skill
- **lsp-code-analysis**
  - Purpose: 核查 `ensureCoordinateFrame`、`installDefaultCoordinateFrame`、`setExerciseArea`、`handleMapClick`、`autoDeploy` 的定义、引用和调用链。
  - Expected outcome: 明确旧缓存方法缺失、坐标基准失败和空战模板入口之间的影响路径，避免修复遗漏调用点。
