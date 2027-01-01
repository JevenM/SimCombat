# 作战仿真模型说明（打击闭环 MVP）

本文记录当前“评估 → 筹划 → 打击 → 战后毁伤评估”闭环所采用的简化、可解释、公开来源模型假设。所有模型均为抽象教学/仿真用途，不包含任何真实作战参数或涉密数据。

## 1. 统一交战裁决（CombatResolver）

一次攻击的结果完全由 `CombatResolver` 计算，AI、旧直射路径、行为树、打击筹划与 BDA 共用同一套口径。

### 命中概率
`hitProb = clamp(accuracy × rangeFactor × visibilityFactor(地形) × (1-evasion) × (1-cover×0.5) × airFactor × suppressionFactor × envVisibility × envAccuracy, 0.01, 0.98)`

- `rangeFactor = clamp(1 - distance/range × 0.5, 0.3, 1)`
- `airFactor`：空中目标 0.7，其他 1.0
- `suppressionFactor = 1 - suppression × 0.35`（压制 0..1）
- 环境：气象（clear/rain/fog/snow）与时段（day/dusk/night）归一化为 `visibilityModifier` / `accuracyModifier`，可被想定显式覆盖；
- 所有因子与 roll 值随攻击事件返回，可在 UI「计算依据」与事件流中审查。

### 护甲穿透与伤害
- 直射：`penetrationProb = clamp(weaponPenetration - targetArmor×0.55 + 0.35, 0.05, 0.95)`；
- 间瞄/高爆：`bypassArmor = true`（不依赖穿甲，按落点衰减）；
- 克制：复用装备库 `getDamageModifier(attackerType, targetType)`；
- 伤害：`baseDamage × (0.8 + 0.4×rand) × counter × coverDamageFactor`；直射未穿透为 0；
- 掩体：命中受 `(1-cover×0.5)` 影响，间瞄/直射伤害受 `(1-cover×0.2/0.25)` 影响。

### 弹药与资源
- 每个单位有主武器弹药池 `weaponProfile`（`WeaponProfiles.js`），每次射击消耗 1 发；弹药耗尽后 `status='out_of_ammo'` 且不能开火；
- 想定可通过实体 `ammo` 覆盖初始基数。

### 压制与毁伤状态
- 命中/近失增加 `suppression`（命中约 +0.32、未命中/近失约 +0.10~0.18），每仿真步衰减 `0.08×dt`；
- HP 比例状态阈值：`intact >85%`，`light 51–85%`，`severe 19–50%`，`disabled 1–18%`，`destroyed = 0 HP`；
- `effectiveness = hp/maxHp × stateFactor × (1 - suppression×0.35) × ammoFactor`。

### 间瞄（火炮）
- 落点散布：`radius = sqrt(rand) × dist × cepRatio`（默认 4%）；
- 杀伤半径 `blastRadius` 内按 `falloff = 1 - dist/blastRadius×0.65` 计算命中概率与伤害；
- 溅射逐目标走统一伤害/压制/BDA 记录，需要射程内、弹药、ROE 允许。

## 2. ROE（交战规则）
- `free`：自由开火；
- `return`：仅遭袭还击（`underFireUntil` 有效期内）或人工显式攻击目标；
- `hold`：禁止自动开火；人工显式攻击目标（`aiOverride + attackTarget`）视为开火授权。

## 3. 确定性随机
- `Prng`（Mulberry32）：想定设置 `seed` 时战斗/筹划随机序列可复现；未设置时回退 `Math.random()` 兼容既有行为；
- 关键攻击事件记录 `roll/penetrationRoll/damageRoll`，便于复盘定位。

## 4. 红/蓝方态势评估（OperationalAssessment）
- 默认 `perspective='side'`：仅使用 `sim.intel[side]`（本方探测接触记忆）与公开装备参数，不使用未探测敌人的真实血量；`perspective='umpire'` 提供裁判全知视角；
- 有效战力：`Σ cost × hpRatio × effectiveness × ammoFactor`；
- 威胁评分（0–100）：`(firepower×1.6 + value×0.12) × (0.55 + proximity×0.45) × confidence × ammoFactor + 目标加成`，并附完整因子；
- 战力比与优势判断仅为启发式参考（Lanchester 平方律概念），不是胜负预测。

## 5. 打击筹划（StrikePlanner）
- 复用 `CombatResolver.preview()` 计算 `hitProb/penetrationProb/expectedDamage/expectedNeutralization/shotsToNeutralize`；
- 单发失能概率近似 `pShot = hitProb × penetrationProb × clamp(avgDamage / targetHp, 0.08, 1)`；
- 达到目标失能概率 P 所需弹数 `ceil(ln(1-P)/ln(1-pShot))`：
  - 经济模式 `P=0.70`，每个目标最多分配 1 个射手，避免过度击杀；
  - 决胜模式 `P=0.92`，每个目标最多 2 个射手，允许集中火力；
- 目标权重综合威胁火力、单位价值、任务目标加成与当前毁伤状态；
- 整数规划由 MIT 许可 `yalps` 求解（目标函数：目标权重×期望失能×100 − 弹耗×弹药惩罚；约束：每射手≤1、每目标射手上限、可选弹药预算），异常/失败回退确定性贪心；
- 推荐射击阵位：当目标不在射程/无视线时，在目标周围按 0.72/0.85/0.6×射程采样可行且具掩护、具视线的位置，输出推荐阵位（需要机动时应用方案会先机动至阵位再开火）。

## 6. 战后毁伤评估（BdaAssessor）
- 目标状态：`intact/light/severe/disabled/destroyed`；默认先验 `{0.7,0.12,0.08,0.05,0.05}`；
- 证据：统一战斗事件（命中/未命中/击杀，按 `damage/maxHp` 似然）与侦察观测（状态变化时记录，可靠性：本方=1，探测接触=0.82，攻击方直射=0.9、间瞄=0.75/仅接触=0.55）；
- 离散贝叶斯更新：`posterior ∝ prior × likelihood`，逐条证据归一化；记录证据与可靠度；
- 红/蓝视角仅过滤本方可见证据，未观测/低置信/情报过期目标标记 `unconfirmed`（UI 显示“未确认”）；裁判视角使用全知实际状态；
- 功能效能：`Σ posterior_s × stateEfficiency_s`（1.00/0.82/0.55/0.25/0）；
- 再打击建议：按目标剩余作战能力概率与置信度给出 `restrike / recon_or_restrike / hold / recon / monitor` 及预计弹量；
- 汇总：双方初始/当前兵力与价值、状态计数、射击/命中/耗弹/命中率/每击杀耗弹/每发伤害、过度击杀目标（累计命中伤害超过初始 HP 102%）。

## 7. 想定规则 v2
- `seed`、`environment{weather,timeOfDay,visibilityModifier?,accuracyModifier?}`、`victory{mode: annihilation|timeLimit|attritionValue|objective, timeLimitSec, valueThreshold, objectives}`、`roe{red,blue}`；
- 旧想定（无 version）自动归一化为 v2 默认值，保持全歼判定兼容。

## 8. 参考与限制
- 模型仅用于软件仿真/教学演示；Lanchester/Salvo/贝叶斯方法均为公开教科书概念（见 `THIRD_PARTY_NOTICES.md`）；
- 当前未实现：部件级毁伤、补给/维修、士气/疲劳、C2 通信、完整传感器融合、真实弹道气象等（列入后续路线图）。
