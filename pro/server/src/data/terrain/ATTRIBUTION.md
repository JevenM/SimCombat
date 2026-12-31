# 开放地形数据署名 / Attribution

本项目 `src/data/terrain/real-beijing.json` 由 `scripts/fetch-open-terrain.js` 从公开开放数据生成，
运行时完全离线读取，不访问网络。

## 高程数据（Mapzen / Tilezen Terrain Tiles，AWS Open Data）

- 数据源：https://registry.opendata.aws/terrain-tiles/
- 瓦片端点：`https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png`
- 格式：Terrarium PNG（`elevation_m = R*256 + G + B/256 - 32768`），z11
- 范围：`[[39.4, 115.9], [40.4, 116.9]]`（北京西山及华北平原西部）
- 处理：双线性采样到 200×200 仿真栅格；高程归一化到 0–300m 仿真量级（非真实比例），
  地表覆盖类型（平原/森林/城镇/山地/水域/沼泽）为基于真实高程与坡度的启发式派生，
  仅用于仿真玩法，不代表官方土地覆盖数据。

必须保留的署名（按 tilezen/joerd attribution 文档）：

```text
* Terrain Tiles by Mapzen / Tilezen, hosted on AWS Open Data
* United States 3DEP (formerly NED) and global GMTED2010 and SRTM terrain data courtesy of the U.S. Geological Survey
* Global ETOPO1 terrain data U.S. National Oceanic and Atmospheric Administration (NOAA)
```

其他 Tilezen 覆盖区数据源（上游 README 要求按实际覆盖保留）：
ArcticDEM（DigitalGlobe / NSF）、Australia Geoscience Australia、Austria DGM、Canada OGL、
EU-DEM（Copernicus）、Mexico INEGI、New Zealand LINZ、Norway Kartverket、UK Environment Agency。
本次北京区域主要由 SRTM / GMTED2010 等全球数据构成。

## 可选：ESA WorldCover（CC BY 4.0）

若需要真实 10m 土地覆盖，可从 ESA WorldCover（https://esa-worldcover.org/en/data-access/ ，CC BY 4.0）
下载 COG 或通过 Terrascope/AWS Open Data 获取，并替换脚本中的类型派生逻辑。
署名格式：`© ESA WorldCover project [year] / Contains modified Copernicus Sentinel data ([year]) processed by ESA WorldCover consortium`。

## 重新生成

```bash
node pro/server/scripts/fetch-open-terrain.js
```
