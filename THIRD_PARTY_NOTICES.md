# 第三方开源声明 / Third-Party Notices

本项目新引入的开源依赖与参考资料（均为免费/开源，无付费服务）：

## 运行依赖

### yalps 0.6.4（MILP/LP 求解器）
- 许可：MIT — https://github.com/IanManske/YALPS/blob/main/LICENSE
- 用途：`pro/server/src/engine/analysis/StrikePlanner.js` 武器-目标分配整数规划；求解失败时自动回退项目内确定性贪心算法。
- 位置：`pro/server/node_modules/yalps`（通过 `pro/server/package.json` 安装）。

## 仅参考公式/概念（未复制代码）

以下开源项目/公开文献用于模型参考；本项目在 `pro/server/src/engine/combat/CombatResolver.js` 与 `analysis/BdaAssessor.js` 中自行实现简化、可解释公式：

- Lanchester（1916）线性律/平方律、Hughes（1995）Salvo 概念、Pk/CEP 与离散贝叶斯毁伤评估；
- 教学/研究参考仓库：`mvittorio-dev/wargame-analytics`、`jaesparza/lanchester-sim`、`KanonStarbringer/salvo-equations`（仅参考公开无密级教科书模型的数学形式）。

## 已有开放资源（延续前轮）

- 地形高程：Mapzen / Tilezen Terrain Tiles（AWS Open Data，Terrarium），含 SRTM / USGS 3DEP / GMTED2010 / NOAA ETOPO1 署名；详见 `pro/server/src/data/terrain/ATTRIBUTION.md`。
- 地表纹理：Poly Haven `aerial_ground_rock`（CC0）；详见 `pro/client/assets/textures/terrain/LICENSE.md`。

## 已安装的开源 Agent Skills（本地技能目录）

- `game-architect`：`yuki001/game-dev-skills`（https://github.com/yuki001/game-dev-skills）
- `game-engine-patterns`（原 `patterns`）与 `ecs-architecture`（原 `ecs-pattern`）：`j4flmao/agent-skills`（https://github.com/j4flmao/agent-skills）
- `systems-thinking-skill`：`peterfei/forge-skill-systems-thinking-skill`（https://github.com/peterfei/forge-skill-systems-thinking-skill）
- 各技能许可/使用说明见其安装目录下 README/SKILL.md。
