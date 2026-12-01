# 夜谱（Nightcodex）—— 五层地牢世界观、建筑语法与主题圣经 (`docs/WORLD.md`)

> **文档归属**：【夜谱 · 地牢组】 (`world-artist` / `dev-world`)  
> **同步基线**：`github/dev-world @ 27d4546`（Commits 1–61；Commits 1–57 已零冲突入 `github/main @ fbf3d73` / `3c4ac63`）  
> **单一真值同步**：严格对齐 [`docs/ART.md`](./ART.md)、[`src/render/palette.ts`](../src/render/palette.ts)、[`src/render/coords.ts`](../src/render/coords.ts)、[`src/render/floorThemes.ts`](../src/render/floorThemes.ts)、[`src/render/tiles.ts`](../src/render/tiles.ts)、[`src/render/emblems.ts`](../src/render/emblems.ts)、[`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)（`types.ts` / `themes.ts` / `generator.ts` / `movement.ts` / `validator.ts` / `fov.ts` / `ascii.ts`）、[`src/ui/liveAdapter.ts`](../src/ui/liveAdapter.ts)（`FLOOR_TITLES`）与 [`src/data/species.ts`](../src/data/species.ts) / [`src/data/encounters.ts`](../src/data/encounters.ts)  
> **核心铁律**：100% 原创东方夜色废墟世界观（仅使用《夜谱》原创术语：**兽、兽谱、结契、族系、五行、词条、遗物**）；**零外部图片/字体/音频资产**；全部地形、地标与氛围由程序化 Canvas 2D 生成；所有地表与结构色均经 Node.js 实算验证 **WCAG 2.1 AA 与三类色觉障碍（红/绿/蓝盲）安全**；全部可选地牢特性默认关闭且严格满足 **零 RNG 漂移（Zero-RNG-Drift）**。

---

## 1. 宏观空间叙事与五层结构原型（`1F–5F`）

《夜谱》单局五层主线下潜，构成一座从「雨湿外庭」逐层沉降向「古礼钟廊」的东方夜色石构废墟纵剖面：

| 层数 | 主题键 `FloorThemeId` | 官方中文层名（对齐 `FLOOR_TITLES`） | 英文副标 | 地表几何母题 `FloorSurfaceMotif` | 专属层规则 (`FloorRuleId`) | 架构定位 |
|---|---|---|---|---|---|---|
| **1F** | `courtyard` | **残灯外庭** | Outer Lantern Courtyard | `flagstone`（深靛板岩切角八边庭砖 + 稀疏下凹八角灯座石盘/庭心矩砖双变体锚点 + 走廊双侧石缘排水沟步石道 + 切角灯龛女墙帽） | **残灯照径** `standard_lantern`（标准基准 `7` 格视野） | 新手入夜基准层 · 教学与探索上手 |
| **2F** | `cloister` | **残碑回廊** | Broken Stele Cloister | `stele_slab`（黑曜石炭风化断碑三阶石板 + 稀疏下凹嵌碑砖双变体锚点 + 走廊贯通雕石引道与锯齿断碑裂面 + 碑雾暗角） | **碑雾蔽目** `stele_mist`（视野缩窄至 `5` 格，`-2`） | 雾廊侦察层 · 提灯遗物价值凸显 |
| **3F** | `seal_court` | **镇碑古庭** | Warden's Seal Court | `seal_grid`（双框古铜同心方印地砖 + 走廊古铜导轨引道 + 双纹样印章/缺角十字墙帽） | **镇印巡灯** `patrol_lantern`（`1–2` 盏确定性游移巡灯 `3` 格照亮，带 $C^1$ 避让徽章悬停与紧凑 LOD） | **中层首领层** · 四向仪式大殿（`>= 9×7`） |
| **4F** | `aqueduct` | **蚀渊暗渠** | Corroding Abyss Aqueduct | `aqueduct_grate`（湿碧板岩大砖混铺稀疏三栅排水渠 + 走廊中槽暗渠铁栅水道 + 滴槽墙帽） | **蚀潮漫阶** `corrode_tide`（`4` 回合确定性蚀潮周期，全 POI/暗室/门槛双连通守卫） | 深层高危层 · 时机步法与地形绕行 |
| **5F** | `bell_gallery` | **幽鸣钟廊** | Resonant Bell Gallery | `bell_arc`（三层同心交错声弧嵌石 + 走廊交错声学挡板/外侧铜绿微裂/中轴共鸣环 + 双钟拱/双磬柱墙帽） | **钟鸣引惊** `bell_echo`（全层警戒半径 `+1`） | **终局首领层** · 四向双翼钟殿（`>= 10×7`） |

> 注：`src/ui/liveAdapter.ts` 的 `FLOOR_TITLES` 另预留第 6 位 `残薪深坛` 作为未来扩展/无尽层槽位；当前 5 层核心战役与 `resolveFloorNumber(floor)`（渲染层）/ `normalizeCampaignFloor(floorIndex)`（模拟层）严格覆盖 **1F–5F**（`>= 5` 安全夹紧至 `5F`，`<= 1` 或非有限值安全回退至 `1F` 基准）。

### 1.1 五层地牢结构原型表（`FLOOR_STRUCTURAL_PROFILES` · `src/sim/dungeon/themes.ts`）

开启 `DungeonConfig.useFloorProfile = true` 后，生成器消费深度冻结常量 `FLOOR_STRUCTURAL_PROFILES`（零额外渲染耦合，纯模拟推导）：

| 层数 | `archetype` | `ruleId` | 基础视野 `baseVisionRadius` | 警戒增量 `aggroRadiusDelta` | 房间数 `roomCountRange` | 房宽×房高范围 | 狭长房偏好 `preferElongatedRooms` | 额外回环 `extraLoopRange` | 走廊咽喉遭遇率 `corridorChokepointChancePct` | 首领大殿规格 `bossHall` | 巡灯半径 / 蚀潮周期 |
|---|---|---|---|---:|---:|---|---|---|---:|---|---|
| **1F** | `courtyard` | `standard_lantern` | `7` | `0`（普 `6` / 首 `7`） | `7–9` | `5–8 × 4–6` | `false` | `1–2` | `10%` | `null` | `0` / `0` |
| **2F** | `cloister` | `stele_mist` | `5` | `0`（普 `6` / 首 `7`） | `8–10` | `6–10 × 4–5` | `true` | `2–4` | `15%` | `null` | `0` / `0` |
| **3F** | `seal_court` | `patrol_lantern` | `7` | `0`（普 `6` / 首 `7`） | `7–9` | `5–8 × 5–7` | `false` | `1–3` | `10%` | `ceremonial_axis`（`>= 9×7`，对称柱，2 整备室） | 巡灯 `3` / 潮 `0` |
| **4F** | `aqueduct` | `corrode_tide` | `7` | `0`（普 `6` / 首 `7`） | `8–10` | `5–9 × 4–6` | `false` | `2–4` | `40%`（保底 1 处 + 40% 第 2 处） | `null` | 巡灯 `0` / 潮 `4` |
| **5F** | `bell_gallery` | `bell_echo` | `7` | `+1`（普 `7` / 首 `8`） | `7–9` | `6–9 × 4–6` | `false` | `2–3` | `20%` | `twin_wing_gallery`（`>= 10×7`，对称柱，2 整备室） | `0` / `0` |

> 视野与警戒纯计算函数与常量（导出自 [`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)）：`MIN_VISION_RADIUS = 3`、`MAX_VISION_RADIUS = 10`、`BASE_NORMAL_AGGRO_RADIUS = 6`、`BASE_BOSS_AGGRO_RADIUS = 7`、`computeFloorVisionRadius(floorIndex, visionRadiusDelta = 0)`（截断并夹紧于 `[3, 10]`）、`computeFloorAggroRadius(floorIndex, isBoss)`、`getFloorStructuralProfile(floorIndex)`。

### 1.2 四项视觉护栏（跨层不变式）
1. **护眼暗场与 2.5D 立体阶跃纪律**：所有 5 层的深渊底（`abyssBg`）、可行走主砖（`floorBase`）、砖面晕色（`floorWash`）与墙立面（`wallFace`）相对亮度严格保持 `L <= 0.022`（实测最高 `0.01713`，即 `<= 0.0172`）且满足 `L(wallFace) >= L(floorWash)`，严禁纯黑 `#000000` 与纯白 `#FFFFFF`，确保常驻 HUD、墨玉兽影与 1-bit 地标符号在任意一层都具备 `>= 5.68:1`（实测 `5.6828:1`）至 `16.02:1`（实测 `16.0217:1`）极高可读性；不可行走的凸起石墙顶帽（`wallCap`）在 1F–5F 统一保持同级 2.5D 亮度阶跃（`L = 0.04128–0.04316`，全员严格落在 `0.039–0.044` 区间），保证静态 `CR(wallCap, floorBase) >= 1.55:1`（实测 `>= 1.5525:1`）、`CR(wallCap, wallFace) >= 1.38:1`（实测最低 `1.3878:1`，即 `>= 1.3877:1`，表内保留两位小数记 `1.39:1`）及 Pass-3 提灯 1 格光照下 `L(litWallCap) > L(litFloorWash)` 永不发生明暗倒挂。
2. **五层夜色色环分离与灰度几何可辨（绝非换皮滤镜）**：五层严格沿互不坍缩的夜色色环展开——**1F 深靛板岩夜庭 (`B >> G > R`) → 2F 黑曜石炭 / 冷灰风化石灰岩（低饱和银灰矿石） → 3F 焦褐玄武古铜 (`R > G > B`) → 4F 幽碧湿板岩暗渠 (`G > B >> R`) → 5F 唯一暮紫玄石钟廊 (`B > R >> G`)**，全部 10 组楼层配对均通过欧氏 RGB 分离度自动化守卫（`wallCap >= 22`、`floorBase >= 12`、`wallRimColor >= 20`、`wallFace >= 14`）；同时每一层均拥有独立的**砖缝拓扑、1F/2F 房间×走廊双态 `corridorAxis` 铺装、墙帽阴刻浮雕与风化纹样**——即使剥离全部色彩转为 1-bit 灰度图，玩家依然可在 1 秒内区分所处层域。
3. **提灯暖琥珀恒定锚点**：跨所有 5 层，灯盏壁龛火芯恒定保留暖琥珀语义（`#E2A44F` / `#F2C57C`，已探迷雾暗态 `#A97434`），而灯座石雕随楼层石材材质协同换色，保证「安全光源 / 路径锚点」的直觉永不混乱。
4. **纯表现零耦合**：全部楼层主题与表面绘制集中在 [`src/render/floorThemes.ts`](../src/render/floorThemes.ts)、[`src/render/emblems.ts`](../src/render/emblems.ts) 与 [`src/render/tiles.ts`](../src/render/tiles.ts)，仅使用 `hashVisualSeed` / `hashGridSeed` / `createVisualRng` 确定性视觉哈希与标量 Mulberry32 状态，绝不触碰模拟 RNG 或玩法状态。

---

## 2. 五层地牢主题详解与四向首领大殿（`1F–5F`）

### 2.1 1F · 残灯外庭（Outer Lantern Courtyard · `courtyard`）

- **空间意象**：雨后微湿的古庭外院，月光漫洒在切角八边深靛青石铺地与石缘排水步石道上，切角灯龛女墙下残纸灯尚存微火，是提灯行者踏入夜墟的第一重门槛。
- **实机视觉参考**：[`docs/screens/world-f1-courtyard.png`](./screens/world-f1-courtyard.png)（`16787` 实机 `b8e8819` · `seed=20270115`）
- **锁定色板（100% 沿用 `src/render/palette.ts` `PALETTE` 基准，零偏移；暗场表面最高 `L = 0.01636`，即 `<= 0.0164`，`wallCap` `L = 0.04312`）**：
  - `abyssBg`: `#0B0F1A` (`PALETTE.bgAbyss`, `L = 0.00487`) · `abyssGlint`: `#1F2B44` (`PALETTE.inkMid`)
  - `floorBase`: `#12192B` (`PALETTE.bgIndigo`, `L = 0.00998`) · `floorWash`: `#192238` (`PALETTE.bgPanel`, `L = 0.01636`)
  - `wallFace`: `#192238` (`PALETTE.bgPanel`, `L = 0.01636`) · `wallCap`: `#2B3A5C` (`PALETTE.inkWash`, `L = 0.04312`)
  - `wallShadowInk`: `#0E1422` (`PALETTE.inkDeep`) · `wallTrimSubtle`: `#324264` (`PALETTE.borderSubtle`) · `wallTrimStrong`: `#657BA8` (`PALETTE.borderStrong`) · `wallRimColor`: `#8F9EB8` (`PALETTE.textMuted`)
  - `accentDark`: `#234E52` (`PALETTE.jadeDark`) · `accentMid`: `#3C7E7B` (`PALETTE.jadeMid`) · `accentBright`: `#7AD4C8` (`PALETTE.jadeBright`) · `crackInk`: `#0B0F1A` (`PALETTE.bgAbyss`)
  - `lanternCorePrimary / Bright / Muted`: `#E2A44F` / `#F2C57C` / `#A97434`
- **程序化地形语法（`flagstone` — 房间/走廊双态 `corridorAxis`）**：
  - **房间地表 (`corridorAxis === 'none'`)**：**深靛板岩切角八边庭院铺地（chamfered octagonal courtyard paving slabs，`ch = max(pad + 0.01, 0.235 * size)`）**。底层先铺四角凹陷楔石砂浆垫（`crackInk@0.42`），其上压叠抬升态八边青石主砖（3 档 `floorWash` 洗色 + 约 `24%` 瓦片微浸 `wallCap@0.14`，合成亮度 `L = 0.013 < L(floorWash)`）；左上切角肩部勾勒双层月光斜棱（`wallTrimSubtle@0.54` + `wallTrimStrong@0.34`），约 `44%` 房砖（`size >= 16`）内嵌静谧二次八边细框线；四角偏移 **`±0.42`**（`0.08` 与 `0.92`，菱半径 `lozR = 0.048`，与 `ch = 0.235` 切角缝严格零碰撞）嵌刻**凹陷菱形角嵌（recessed diamond corner inlays，约 `36%` 翠玉暗苔 / `64%` 石青刻块，配左上受光棱与右下深槽影）**；约 **`26.6%` 稀疏棋盘奇偶门控房间格（`((gridX + gridY) & 1) === 0`，`SEED_PREFIX_COURTYARD_PLINTH` 独立哈希零平砖漂移、零正交紧邻、`<12px`/`<16px` LOD 门控、`deltaL <= 0.0203`）** 嵌入**双变体庭院地砖锚点**——**变体 A 下凹八角灯座石盘（`灯座石盘`，四向凹槽 + 暗古铜微环 `PALETTE.amberMuted@0.24`）** 与 **变体 B 阴刻庭心矩砖（`庭心矩砖`，切角内方铭板 + 四角石钉与左上月光棱）**；约 `22%` 瓦片带分叉细裂纹，约 `26%` 切角砖缝滋生暗翠玉苔点。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'`)**：当 `resolveTileCorridorAxis` 检测到南北或东西对夹已知墙体时，自动切换为**双侧下沉石缘排水沟（`gutterW = 0.14 * size`、`curbLine = 0.15 / 0.85`）+ 中央切角步石引道（continuous stone-curb gutter corridor causeways，`walkSpan = 0.68 * size`）**——每格由错位接缝分为双块步石，并在步石横缝与瓦片接缝的石缘交点处对称凹切 `0.045 * size` 三角楔口，跨瓦片接缝无缝拼接成完整八边步石韵律；配贯通月光石缘护棱与约 `32%` 沟沿翠玉苔簇。
  - **墙体（`drawCarvedRuinWall` — 切角灯龛女墙）**：南侧 `32%` 高度砖砌立面 + 顶部 `68%` 高度女墙石帽（带顶额线 `browY = 0.15 * capH` 与双斜棱石块缝）；约 **`62%`** 墙帽阴刻**双斜棱庭院灯龛女墙壁柱**——`variant 0`（`58%`）为左右女墙壁柱夹中央切角八边凹龛（`PALETTE.bgElevated@0.42` 凹槽填底），`variant 1`（`42%`）为女墙肩柱配上下阶梯双回形钩槽；`size >= 16` 时向南墙立面垂落双道竖向落水柱槽（pilaster drop-flutes），墙缝苔点约 `14%`。
- **夜墟生态（对齐 48 兽 `src/data/species.ts` & `encounters.ts`）**：
  - 初夜常见栖息兽（16 种）：**苔蚀兽**、**烛烬兽**、**碑印兽**、**檐鸣兽**、**盐蚀兽**、**竹鸣兽**、**松烬兽**、**墨印兽**、**埙鸣兽**、**简印兽**、**泉烬兽**、**淤蚀兽**、**漏鸣兽**、**链烬兽**、**漆印兽**、**铜蚀兽**。
  - 外庭巡卫精锐（3 组）：**锈门巡卫（锈蚀兽 + 烛烬兽）**、**裂钟巡廊（钟鸣兽 + 简印兽）**、**金铭卫廊（铭印兽 + 漆印兽）**。
- **专属层规则 — 残灯照径（`standard_lantern`）**：
  - 基础视野半径锁定标准 **`7` 格**，走廊转角与室口布设常明暖琥珀壁灯，提供清晰的 FOV 遮蔽边界、遗物坛/憩息灯台识别与绕行回环教学。

---

### 2.2 2F · 残碑回廊（Broken Stele Cloister · `cloister`）

- **空间意象**：雾气沉郁的黑曜石炭断碑长廊，风化冷灰石灰岩旧碑被重铺作漫长回廊地坪与贯通雕石引道，碑面阴刻残字与锯齿断碑裂痕在霜白银灰石理与淡霜石藓间清晰可辨。
- **实机视觉参考**：[`docs/screens/world-f2-cloister.png`](./screens/world-f2-cloister.png)（`16787` 实机 `b8e8819` · `seed=20270115`）
- **锁定色板（黑曜石炭 / 风化冷灰石灰岩 × 淡霜藓苔，与 1F 深靛、4F 幽碧彻底分离；暗场表面最高 `L = 0.01585`，即 `<= 0.0159`，不可行走 `wallCap` 保持 1F 同级 2.5D 阶跃 `L = 0.04215`）**：
  - `abyssBg`: `#08090B` (`L = 0.00271`) · `abyssGlint`: `#2A2C30`（用于单瓦片 `drawHiddenTile` 与小地图已探墙色）
  - `floorBase`: `#141414` (`L = 0.00700`) · `floorWash`: `#1E2023` (`L = 0.01430`)
  - `wallFace`: `#202225` (`L = 0.01585`) · `wallCap`: `#383A3E` (`L = 0.04215`)
  - `wallShadowInk`: `#101113` · `wallTrimSubtle`: `#4A4F56` · `wallTrimStrong`: `#7E8791` · `wallRimColor`: `#BCC3CA`
  - `accentDark`: `#2C423B` · `accentMid`: `#587A6D` · `accentBright`: `#8CB5A4` · `crackInk`: `#0A0B0C`
  - `lanternCorePrimary / Bright / Muted`: `#E2A44F` / `#F2C57C` / `#A97434`（暖琥珀灯火与冷银灰碑石形成极强冷暖反差，2F–5F 石雕灯龛采用抬升态 `wallCap` 着色以与深色南墙立面拉开清晰立体轮廓）
- **程序化地形语法（`stele_slab` — 房间/走廊双态 `corridorAxis`，灰度与已探迷雾下亦与 1F 截然不同）**：
  - **房间地表 (`corridorAxis === 'none'`)**：**黑曜石炭风化断碑三阶狭长石板（3-course elongated fractured stele gallery flagstones）**，大阶差洗色 `STELE_ROOM_WASH_ALPHAS = [0, 0.36, 0.68]`（严格 `<= L(floorWash)`）+ 银灰斜棱（`wallTrimSubtle@52%`）+ 深砖缝（`crackInk@76%`），并在横向长缝与竖向断碑分缝双通道叠加风化石灰高光唇边（`wallTrimStrong@16%`）；约 **`25%` 稀疏奇偶门控房间格（`SEED_PREFIX_STELE_PLAQUE` 独立哈希零平砖漂移、零正交紧邻、`6..64px` 严格正净空、常规 `>= 6.06:1` / CVD `>= 4.5:1`）** 嵌入**下凹残碑铭板锚点**（**变体 A 竖立缺口碑首 `碑首` + 变体 B 斜裂断碑残片**），显著拉开 2F 房间视觉记忆点；四角叠加不跨竖缝的碑座刻槽，约 `56%` 瓦片阴刻横额眉线与 `2–3` 道竖向残碑碑铭刻痕，约 `46%` 呈折线节理裂隙，约 `38%` 簇生三层冷霜青苔。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'`)**：由 `resolveTileCorridorAxis` 自动切换为**居中贯通雕石引道（continuous carved stone runner track，`runnerSpan = 0.66 * size`、`STELE_CORRIDOR_WASH_ALPHAS = [0.48, 0.68, 0.86]`，内嵌 `0.24 / 0.76` 双道凹槽护轨与侧缘石板横缝）**；约 **`66%`** 瓦片在引道中段贯通**锯齿状横向断碑裂面多边形（jagged transverse broken-stele cleavage polygons，`splitPos ∈ [0.42, 0.58]`）**，断碑两半严格沿同一锯齿折线分色并叠加石灰受光唇（`wallTrimStrong@42%`）、淡铜绿矿脉（`accentBright@24%`）与黑曜石深裂口（`abyssBg@80%`）；约 **`74%`** 瓦片在较宽未断半碑内阴刻**对称双缺口碑肩与 `2–3` 道碑铭刻痕**（`traceSteleTabletNotchMarks`）；约 **`36%`** 护轨接缝生出冷霜石藓。
  - **墙体与碑雾暗角**：约 **`58%`** 墙帽阴刻**竖列残碑铭文格（方框内三列长短竖刻）或双柱夹菱碑额**（`drawThemedWallCapRelief` 采用高光唇边 `wallTrimStrong@30%` + 深刻槽 `wallShadowInk@72%`）；砖缝苔藓覆率 `22%`；视口采用 2F 专属收紧冷灰碑雾暗角（`innerR = 0.30`、中段 `wallFace@14%` 雾层与 `abyssBg@36%/62%` 边缘压暗），与「碑雾蔽目」规则呼应。
- **夜墟生态（对齐 48 兽 `src/data/species.ts` & `encounters.ts`）**：
  - 回廊常规游弋夜兽（19 种）：**锈蚀兽**、**井鸣兽**、**玉印兽**、**朱印兽**、**龛烬兽**、**磷烬兽**、**棘蚀兽**、**弦鸣兽**、**冢蚀兽**、**淤蚀兽**、**鉴印兽**、**钟鸣兽**、**灶烬兽**、**烟蚀兽**、**鼓鸣兽**、**铭印兽**、**铸烬兽**、**笙鸣兽**、**霜印兽**。
  - 回廊司印精锐（3 组）：**古篆司印（篆印兽 + 井鸣兽）**、**古笙清音（笙鸣兽 + 铸烬兽）**、**寒霜镇碑（霜印兽 + 鼓鸣兽）**，强化刻印族与幽鸣族压迫感。
- **专属层规则 — 碑雾蔽目（`stele_mist`）**：
  - 基础视野半径缩减至 **`5` 格**（较 1F `-2`，受提灯类遗物修正后仍限幅于 **`3..10` 格**），配合 `preferElongatedRooms = true` 与 `2–4` 条额外回环，迫使玩家善用墙角探测、小地图记忆与提灯视野遗物。

---

### 2.3 3F · 镇碑古庭（Warden's Seal Court · `seal_court` · 中层首领层）

- **空间意象**：沉重庄严的古印礼仪中庭，焦褐玄武古石与节制沉铜方印交错铺陈，是考验队伍成型度的第一道镇守关隘。
- **实机视觉参考**：[`docs/screens/world-f3-seal-court.png`](./screens/world-f3-seal-court.png)（`16787` 实机 `b8e8819` · `seed=20270115`）
- **锁定色板（焦褐玄武岩 / 古庙铜石 `R > G > B` × 暖羊皮锡廊边 × 古铜细点缀，彻底脱离 5F 紫调；暗场表面最高 `L = 0.01608`，即 `<= 0.0161`，`wallCap` `L = 0.04277`）**：
  - `abyssBg`: `#120C08` (`L = 0.00409`) · `abyssGlint`: `#37291E`
  - `floorBase`: `#1F150E` (`L = 0.00859`) · `floorWash`: `#291E15` (`L = 0.01454`)
  - `wallFace`: `#2B2017` (`L = 0.01608`) · `wallCap`: `#48372A` (`L = 0.04277`)
  - `wallShadowInk`: `#16100B` · `wallTrimSubtle`: `#5B4635` · `wallTrimStrong`: `#A89072`（低饱和风化古铜石沿，HSV 饱和度 `32.1%`，绝不与高饱和暖琥珀灯火 `#E2A44F` 抢焦） · `wallRimColor`: `#C8B59B`（暖调羊皮锡灰石边，保持暖琥珀高饱和焦色 `<= 10%` 面积原则）
  - `accentDark`: `#4D3722` · `accentMid`: `#94785A` · `accentBright`: `#E2A44F` · `crackInk`: `#0F0A07`
- **程序化地形语法（`seal_grid`）**：
  - **地表**：沉稳大气的**同心方印地砖（concentric square seal-grid）**——仅保留干练的外砖缝、同心内凹方印框与微弱玄武石内斜棱，配棋盘式微幅明暗韵律；风化古铜四角折角嵌线（`#A89072@26%`）仅出现在 `(gridX + gridY) % 2 === 0` 的棋盘格仪式砖上，约 `30%` 瓦片中央带方形铜铆点。
  - **墙体**：墙帽阴刻**内外重框双印章（concentric double-square bronze seal）**，配合风化古铜石沿高光（`#A89072`）与暖羊皮锡廊边线（`#C8B59B`）。
- **专属首领布局规范**：四向仪式镇守大殿（`ceremonial_axis`，`>= 9×7`，详见 **§2.6**），对称 4 列柱 + 双侧整备厢房 + 对侧出生点与仪式中轴首领落位。
- **夜墟生态**：
  - 常驻巡逻（17 种）：**龛烬兽**、**磬鸣兽**、**玉印兽**、**汐鸣兽**、**棘蚀兽**、**朱印兽**、**冢蚀兽**、**笙鸣兽**、**鉴印兽**、**铸烬兽**、**鼓鸣兽**、**炬鸣兽**、**烟蚀兽**、**锈蚀兽**、**霜印兽**、**瘴蚀兽**、**烙印兽**；精锐（3 组）：**双碑残响（篆印兽 + 磬鸣兽）**、**赤烙笙律（烙印兽 + 笙鸣兽）**、**寒霜炽炬（霜印兽 + 炬鸣兽）**。
  - **镇坛首领（三选一）**：**渊蚀兽**（渊蚀守坛）、**窑烬兽**（古窑残主）、**瘴蚀兽**（赤瘴荆坛）。
- **专属层规则 — 镇印巡灯（`patrol_lantern`）**：
  - `1–2` 盏确定性**巡游灵灯**沿可玩连通分量内的闭合房/廊往返环路每回合前进 **`1` 格**，以真实对称阴影投射实时照亮周围 **`3` 格半径**（引擎与渲染细节见 **§5.1**）。

---

### 2.4 4F · 蚀渊暗渠（Corroding Abyss Aqueduct · `aqueduct`）

- **空间意象**：沉于古庭地脉之下的湿冷暗渠排水道，宽幅幽碧湿板岩间稀疏嵌布内凹铁栅明渠，铜绿苔水顺石框悄然渗流。
- **实机视觉参考**：[`docs/screens/world-f4-aqueduct.png`](./screens/world-f4-aqueduct.png)（`16787` 实机 `b8e8819` · `seed=20270115`）
- **锁定色板（幽碧浸水板岩 × 铜绿蚀液；暗场表面最高 `L = 0.01713`，即 `<= 0.0172`，`wallCap` `L = 0.04316`）**：
  - `abyssBg`: `#071212` (`L = 0.00521`) · `abyssGlint`: `#17302E`
  - `floorBase`: `#0C1B1A` (`L = 0.00937`) · `floorWash`: `#112523` (`L = 0.01564`)
  - `wallFace`: `#122725` (`L = 0.01713`) · `wallCap`: `#21403C` (`L = 0.04316`)
  - `wallShadowInk`: `#091716` · `wallTrimSubtle`: `#2A4F4A` · `wallTrimStrong`: `#528F82` · `wallRimColor`: `#86BFA8`
  - `accentDark`: `#1F4B43` · `accentMid`: `#3C7E7B` · `accentBright`: `#8AC7A4` · `crackInk`: `#071110`
- **程序化地形语法（`aqueduct_grate`）**：
  - **地表**：**宽幅湿润深碧板岩大石砖混铺稀疏铁栅明渠**——约 **`66%`** 瓦片为沉稳宽幅湿板岩大砖（外框砖缝 + 单道错位横/竖大砖缝、湿润洗色、左上水光斜棱与约 `45%` 细微水光斜线、约 `24%` 缝间铜绿湿渍）；仅约 **`34%`** 瓦片（按棋盘奇偶门控 `((gridX + gridY) & 1) === 0 && roll < 0.68` 稀疏排布，彻底杜绝正交相邻条纹噪点）在砖心嵌一道**内凹 `3` 条竖向铁栅排水明渠框** + 框沿铜绿矿渍（`#1F4B43` + `#8AC7A4`）。
  - **墙体**：墙帽阴刻 **`3–4` 道平行竖向滴水导流槽（drip-fluted conduit grooves）**，墙砖缝隙苔渍率 `22%`。
- **夜墟生态**：
  - 深渠常规强敌（18 种，含 `炉烬兽` / `敕印兽` 首次登场）：**炉烬兽**、**磷烬兽**、**敕印兽**、**棘蚀兽**、**汐鸣兽**、**弦鸣兽**、**龛烬兽**、**瘴蚀兽**、**汞蚀兽**、**鉴印兽**、**钟鸣兽**、**烽烬兽**、**墟蚀兽**、**烟蚀兽**、**槐烬兽**、**铭印兽**、**玉印兽**、**鼓鸣兽**；精锐（3 组）：**玉敕双印（敕印兽 + 玉印兽）**、**赤烙水鉴（烙印兽 + 鉴印兽）**、**残墟战鼓（墟蚀兽 + 鼓鸣兽）**；且结构原型保底 `1` 处走廊咽喉普通遭遇（`40%` 概率追加第 `2` 处）。
- **专属层规则 — 蚀潮漫阶（`corrode_tide`）**：
  - 固定 **`4` 回合确定性潮汐周期**（`0,1 -> calm`、`2 -> warning`、`3 -> surge`），覆盖冗余暗渠走廊段（连淹 `<= 2` 格）与 4 模式房间内部排水渠（每室保底 `>= 60%` 干燥高台，引擎与单调威胁渲染详见 **§5.2**）。

---

### 2.5 5F · 幽鸣钟廊（Resonant Bell Gallery · `bell_gallery` · 终局首领层）

- **空间意象**：幽夜废墟最深处的巨钟回音长廊，唯一暮紫玄石地面嵌满同心声纹弧线，脚步轻响亦在穹顶间层层荡开。
- **实机视觉参考**：[`docs/screens/world-f5-bell-gallery.png`](./screens/world-f5-bell-gallery.png)（`16787` 实机 `b8e8819` · `seed=20270115`）
- **锁定色板（唯一暮紫玄曜石 × 残烬铜 / 幽鸣月蓝声纹；暗场表面最高 `L = 0.01472`，即 `<= 0.0148`，`wallCap` `L = 0.04128`）**：
  - `abyssBg`: `#0E0A16` (`L = 0.00368`) · `abyssGlint`: `#332546`
  - `floorBase`: `#181222` (`L = 0.00742`) · `floorWash`: `#241B32` (`L = 0.01389`)
  - `wallFace`: `#251C34` (`L = 0.01472`) · `wallCap`: `#423257` (`L = 0.04128`)
  - `wallShadowInk`: `#120D1B` · `wallTrimSubtle`: `#4E3B63` · `wallTrimStrong`: `#8E73AB` · `wallRimColor`: `#B8A6CC`
  - `accentDark`: `#4B2F4A` · `accentMid`: `#7A5B8F` · `accentBright`: `#8CB4EC`（辅以 `PALETTE.clanEmber` `#E68C67` 残烬微脉） · `crackInk`: `#0C0813`
- **程序化地形语法（`bell_arc`）**：
  - **地表**：按 `(gridX + gridY) & 1` 奇偶交错拼合的双对角**四分之一圆共鸣声弧嵌石（interlocking concentric quarter-arc inlays）**，外弧与内弧均在相邻四格间无缝闭合成完整同心声环；按共享圆心网格顶点 `(vx, vy)` 确定性哈希，约 `34%` 同心环整圆内嵌月蓝（`#8CB4EC`）或残烬（`#E68C67`）极细共鸣辉线，确保跨四瓦片接缝完全连续、色脉一致。
  - **墙体**：墙帽阴刻**拱肋钟穹弧线与中央垂悬钟舌（vaulted bell-arch dome & clapper）**，配淡紫银廊边线（`#B8A6CC`）与 5F 专属暮紫边缘暗角。
- **专属终局布局规范**：四向双翼共鸣钟殿（`twin_wing_gallery`，`>= 10×7`，详见 **§2.6**），对称 4–6 列柱 + 双翼整备厢房 + 对侧出生点与仪式中轴终局对峙。
- **夜墟生态**：
  - 终局高阶巡逻（8 组常规 / 16 种夜兽，含高阶双稀有编队，终局层不可逃跑）：**窑烬兽**、**棘蚀兽**、**磬鸣兽**、**笙鸣兽**、**炉烬兽**、**玉印兽**、**汞蚀兽**、**烽烬兽**、**烙印兽**、**汐鸣兽**、**墟蚀兽**、**炬鸣兽**、**槐烬兽**、**霜印兽**、**敕印兽**、**渊蚀兽**。
  - **终局镇守首领（由 5F 精锐主将晋升锁梯，2 组）**：**双瘴渊殿（瘴蚀兽 + 渊蚀兽）**、**镇殿金炉（炉烬兽 + 敕印兽）**。
- **专属层规则 — 钟鸣引惊（`bell_echo`）**：
  - 空腔声学共鸣令全层所有遭遇的警戒半径 **`+1`**（普通 `6 -> 7`、首领 `7 -> 8`），大幅压缩走廊安全距离，迫使每一步推进都成为深思熟虑的潜行绕侧或主动先手抉择。

---

### 2.6 3F / 5F 四向仪式首领大殿规范（4-Cardinal Ceremonial Boss Halls）

在 `useFloorProfile = true` 且 `isBossFloor = true`（3F / 5F）时，[`src/sim/dungeon/generator.ts`](../src/sim/dungeon/generator.ts) 启用四向仪式大殿拓扑构建（并可由 `validateDungeonFloor(..., { requireBossHall: true })` 严格验收）：

1. **全四向方位锚定（`BossHallAnchorSide = 'north' | 'south' | 'west' | 'east'`）**：
   - 当地图尺寸满足 `supportsNorthSouthBossHall`（`width >= minWidth + 14 && height >= minHeight + 12`，如标准 `44×28`）时，等概率在 **`north` / `south` / `west` / `east`** 四个方位锚定主殿；否则（`width < minWidth + 14` 或 `height < minHeight + 12`）优雅回落至 `west` / `east` 双侧锚定（其中满足 `isSpaciousBossMap`：`width >= minWidth + 14 && height >= minHeight + 10` 时仍正常布局双侧整备厢房）。
   - 3F `ceremonial_axis` 规格 `9–11 × 7–8`；5F `twin_wing_gallery` 规格 `10–12 × 7–8`。主殿左右/肩侧附设 `prepRoomCount = 2` 间整备厢房，直连主殿并优先将 1 间整备厢房指定为遗物坛（`shrine`）。
2. **对称列柱廊道（`placeBossHallSymmetricPillars`）**：
   - 原子化落位四角对称 `4` 根内缩石柱（`(x+2, y+1)` 等镜像坐标，全部避让室心邻格与受保护点且通过连通性安全校验）；
   - 5F `twin_wing_gallery` 在奇高南北向（`height >= 7 && height % 2 === 1`）或奇宽东西向（`width >= 11 && width % 2 === 1`）时，额外沿仪式进深轴平行置入 `2` 根对称中轴陪柱，构成 `6` 柱恢宏钟廊且严守中央进深通道畅通；`validator.ts` 在 `requireBossHall` 下强制检查每根殿内石柱的水平与垂直双重镜像对称。
3. **三阶对侧出生点选择（Opposite-Side Spawn）**：
   - 锁死 `stairsRoom = bossHallRoom`，筛选非整备厢房按三阶优先级定位出生室：① 优先位于地图对半区的房间（如 `north` 大殿取 `center.y >= floor(height/2)`，`west` 大殿取 `center.x >= floor(width/2)`）→ ② 次选跨大殿中心对侧房间 → ③ 兜底非整备室；再筛选 BFS 距离 `>= 80%` 最大值且优先低度室（`deg <= 2`），1000/1000 种子稳定实现跨越全图的对侧进军动线。
4. **仪式中轴首领落位（Ceremonial Boss Axis）**：
   - 根据 `bossHallAnchorSide` 确定玩家进深方向轴（`north/south` 为纵轴、`west/east` 为横轴），首领优先落位在石阶朝向进深一侧、`perpAbs === 0 && axisSigned === 2` 的仪式主轴正位（次选进深侧 `dist 1..3`），绝不占据石阶或立柱，同时叠加 `isTurn0SafeRoomTile`（`+1000` 罚分）杜绝任何紧凑图下的 Turn-1 首领突袭。

---

### 2.7 五层实机截图校验总览（`16787` Live Playtest · `b8e8819`）

以下 5 张实机截图在本地 `16787` 实机联调下按同一战役种子 `seed=20270115` 逐层采集，涵盖 1F 下凹八角灯座石盘/庭心矩砖锚点、2F 下凹嵌碑地板锚点、3F 暖古铜四柱神龛厅（零柱影走廊误判）与双纹样墙帽、4F 三柱暗渠憩息厅与铁栅排水廊、5F 同心声钟主厅与交错声学挡板走廊（全程 **0 控制台报错、0 页面报错**）：

| 层数 | 主题层名 | 实机截图路径 | 核心肉眼验收要点 |
|---|---|---|---|
| **1F** | 残灯外庭 | [`docs/screens/world-f1-courtyard.png`](./screens/world-f1-courtyard.png) | 切角八边深靛庭砖 + 稀疏下凹八角灯座石盘/庭心矩砖双变体锚点 + 双侧石缘步石走廊 + 切角灯龛女墙帽 |
| **2F** | 残碑回廊 | [`docs/screens/world-f2-cloister.png`](./screens/world-f2-cloister.png) | 黑曜石炭风化断碑三阶石板 + 稀疏缺口碑首/斜裂残碑下凹铭板锚点 + 走廊贯通雕石引道与锯齿断碑裂面 + 冷灰碑雾暗角 |
| **3F** | 镇碑古庭 | [`docs/screens/world-f3-seal-court.png`](./screens/world-f3-seal-court.png) | 焦褐玄武双框古铜同心方印地砖 + 四柱神龛厅零柱影误判 + 走廊古铜导轨引道 + 缺角十字/重框双纹样墙帽 |
| **4F** | 蚀渊暗渠 | [`docs/screens/world-f4-aqueduct.png`](./screens/world-f4-aqueduct.png) | 幽碧湿板岩大砖 + 稀疏非相邻三栅铁格排水渠 + 三柱憩息厅与南向暗渠水槽走廊 + 竖向滴槽墙帽 |
| **5F** | 幽鸣钟廊 | [`docs/screens/world-f5-bell-gallery.png`](./screens/world-f5-bell-gallery.png) | 暮紫玄曜石三层同心声弧圆盘 + 走廊交错声学挡板/中轴共鸣环 + 双钟拱/双磬柱墙帽 + 暮紫回廊暗角 |

---

## 3. 特殊房间、机关暗廊与 1-Bit 色盲安全地标矩阵

> 下表涵盖已实装与规划中的全部特殊房间/事件，以及 [`src/render/coords.ts`](../src/render/coords.ts) & [`src/render/emblems.ts`](../src/render/emblems.ts) 中的全量 **11 个活跃 `RoomMarker` 地标**；全部符号均遵守 [`docs/ART.md`](./ART.md) §3 四通道冗余编码规范，**1-bit 单色 9px–64px 一眼可辨**，绝不依赖红绿色差。

| 房间/事件类型 | 中文名 | `27d4546` 实装状态 | 核心风险-收益玩家抉择 | 正向收益 | 代价 / 风险 | 1-Bit 色盲安全地标语法（形态 + 配色锚点 + ASCII） |
|---|---|---|---|---|---|---|
| `sanctuary` | **憩息灯台** | **已实装**（`includeSanctuary`） | 战后休整时机：提前回血稳进或保留至高危首领前使用 | 恢复队伍状态 / 安全休整锚点 | 单次使用（`used: true`） | 完整圆环 + 实心四角星灯（`allyTeal` `#68C3B7` / 环 `jadeBright`） |
| `vault` | **藏器宝库** | **已实装**（`includeVault`） | 启封珍藏：慎启或破印夺珍并应对周围 `alertRadius = 9`（BFS `<= 13`）护库守卫警觉 | 高阶遗物多选一 / 稀有词条强化 | 触发外部护库守卫追击（`alertEncountersNear`） | **双室嵌锁方库印**：外方框 + 横扣梁 + 中央倒梯形铜锁心（`amberBright` `#F2C57C` · ASCII `'$'`） |
| `trap` | **机关暗廊** | **已实装**（Round 3A · `includeTraps`） | 路线取舍：沿保证连通的绕行路多走 `>= 4` 步，或硬闯/拆除机关捷径 | 显著缩短通往石阶/宝库的真实步数（`detourDist >= 4`） | 误踏触发机关效果（`spike_plate` / `ember_vent` / `corrode_snare`） | **对刺双楔陷坑印**：左右内向对刺三角齿 + 底部压力板水平线（`dangerCoral` `#E68D80` · ASCII `'^'`） |
| `altar` | **血契祭坛** | **已实装**（Round 3B · `includeAltar`） | 不可逆献祭：献出 `hpCostPct`（`15% / 20% / 25%`）气血换取定向强力契约增幅 | `charge_pact` / `vitality_pact` / `sight_pact` 强力增幅 | 扣减队伍气血（按契约锁定 `15/20/25%`） | **承盘残月祭坛印**：下方外扩梯形石座 + 上弦月弧盘 + 中心献祭菱滴（`weaknessViolet` `#B79AE8` · ASCII `'&'`） |
| `boss_sanctum` | **镇守大殿** | **已实装**（3F/5F 四向大殿 · `useFloorProfile`） | 先探两侧整备厢房补给再步入大殿，或沿主轴直取镇守首领 | 解锁下潜石阶 + 首领奖励（3F）/ 终局通关（5F） | 不可逃跑的镇守首领死战（石阶锁定直至首领解决） | **既有 `boss` 双角六边形祭坛印**（`dangerCoral` 外框 + `amberPrimary` 中心菱核 · ASCII `'X'`） |
| `elite` | **精锐试炼秘室** | **已实装**（Round 4A · `includeEliteTrial`） | 主动破封迎战高强度精锐试炼，或走保证连通的绕行侧路规避 | `rare_relic` / `high_bond_sigil` 高阶赏赐 | 不可撤退的高战损与充能消耗风险 | **双锋交戟冠印**：上方三齿试炼冠 + `amberBright` 冠心点 + 下方陡斜交错长戟与斧耳（`foeOchre` `#DF8466` · ASCII `'T'`） |
| `secret` | **可破墙暗室** | **已实装**（Round 4B · `includeSecretRoom`） | 观察墙顶宽暗槽与亮玉反光裂纹，主动撞墙破开 8-way 密封暗室 | `relic_cache` / `shrine_alcove` / `lore_vault` 隐藏珍藏 | 消耗探索步数与视野注意力 | **三段断拱暗门印 + 2.5D 墙顶裂缝印章**：Pass 2a 抬升于迷雾之上（`visible >= 4.5:1` / `explored >= 3.0:1`，`20..64px` 全内圈正净空 · ASCII `'?'`） |

> **既有基础地标对照（已实装于 `src/render/emblems.ts`）**：`entrance` 入口（平顶双柱 `Π` 石门 · `textPrimary`）、`encounter` 遭遇（向下尖折角 + 交叉双刃 · `foeOchre`）、`relic` 遗物坛（空心旋转方菱 + 中心实心圆 · `jadeBright` · ASCII `'!'`）、`sanctuary` 憩息灯台（完整圆环 + 四角星灯 · `allyTeal`）、`exit` 下潜石阶（拱门 + 三阶梯 · `amberBright` · ASCII `'>'`）。

### 3.1 11 个活跃 `RoomMarker` 1-Bit 规范与 `< 12px` 紧凑比例缩放（`emblems.ts`）

- **11/11 严格 1-Bit 互异**：[`tests/world-room-markers.test.ts`](../tests/world-room-markers.test.ts) 通过超采样单色像素光栅化（`<= 24px` 为 4×4 超采样，`32/64px` 为 2×2 超采样）证明全部 11 个活跃地标（`entrance` / `encounter` / `relic` / `sanctuary` / `exit` / `boss` / `vault` / `trap` / `altar` / `elite` / `secret`，外加空操作 `'none'` 共 12 态）在 **`9px–64px`**（`[9, 10, 11, 16, 24, 32, 64]`）全部尺寸下两两单色位图均严格互异（含两两 IoU/Hamming 分离度与内部负空间留白校验），描边与斜接端点精确收敛在边界盒内，且全部在 1F–5F `floorBase` / `floorWash` 上满足 Normal + Machado P/D/T CVD **`>= 4.5:1`** WCAG AA。
- **`< 12px` 小地图紧凑比例描边缩放（Commit `36e7a56`）**：`resolveLineWidth(size, options)` 在 `size < 12` 时切换为 **`Math.max(1.0, size * 0.115)`**，并为 `exit` / `vault` / `trap` / `altar` / `elite` / `secret` 启用 `isCompact = size < 12` 专属负空间留白参数（同时按比例收窄 `encounter` / `seal` / `ember` / `shield` / `dungeon` / `pact` 次级细线，防止 `9–11px` 小地图符号糊死粘连）；而 **`size >= 12` 严格维持 `Math.max(1.5, size * 0.095)` 与原有坐标，保持 100% 逐比特一致（bit-identical）**。

---

## 4. 五层地牢全表面 WCAG 2.1 AA 与色盲对比度实测矩阵（Node.js 实算）

> 下表全部数值由 Node.js 按与 [`src/render/palette.ts`](../src/render/palette.ts) 100% 相同的 `relativeLuminance` / `contrastRatio` 公式精确计算（同时在 Machado 2009 严重度 `1.0` 线性 RGB 矩阵下复验全部核心前景、结构色与 `wallTrimStrong` 的 **红盲 P / 绿盲 D / 蓝盲 T** 对比度，并由 [`tests/world-floor-themes.test.ts`](../tests/world-floor-themes.test.ts) 自动化实测守卫）。

### 4.1 全部前景 Token × 五层地表/墙面对比度总表

| 层与表面 Token | Hex | `L` | `textPrimary` `#EDE6D6` | `textSecondary` `#B9C4D8` | `textMuted` `#8F9EB8` | `amberPrimary` `#E2A44F` | `amberBright` `#F2C57C` | `allyTeal` `#68C3B7` | `foeOchre` `#DF8466` | `dangerCoral` `#E68D80` | `jadeBright` `#7AD4C8` | `borderStrong` `#657BA8` | 本层 `wallTrimStrong` (P/D/T) | 本层 `wallRimColor` |
|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| 1F `abyssBg` | `#0B0F1A` | `0.00487` | **15.39** | **10.89** | **7.06** | **8.80** | **11.89** | **9.18** | **6.95** | **7.73** | **11.01** | **4.51** | **4.51** (4.72/4.39/4.57) | **7.06** |
| 1F `floorBase` | `#12192B` | `0.00998` | **14.08** | **9.96** | **6.46** | **8.05** | **10.88** | **8.40** | **6.36** | **7.07** | **10.07** | **4.13** | **4.13** (4.28/4.03/4.17) | **6.46** |
| 1F `floorWash` | `#192238` | `0.01636` | **12.73** | **9.00** | **5.84** | **7.28** | **9.83** | **7.59** | **5.75** | **6.39** | **9.10** | **3.73** | **3.73** (3.84/3.66/3.76) | **5.84** |
| 1F `wallFace` | `#192238` | `0.01636` | **12.73** | **9.00** | **5.84** | **7.28** | **9.83** | **7.59** | **5.75** | **6.39** | **9.10** | **3.73** | **3.73** (3.84/3.66/3.76) | **5.84** |
| 1F `wallCap`※ | `#2B3A5C` | `0.04312` | **9.07** | **6.42** | 4.16※ | **5.18** | **7.01** | **5.41** | 4.10※ | **4.56** | **6.49** | 2.66※ | 2.66※ (2.69/2.64/2.66) | **4.16** |
| 2F `abyssBg` | `#08090B` | `0.00271` | **16.02** | **11.34** | **7.35** | **9.16** | **12.38** | **9.56** | **7.24** | **8.05** | **11.46** | **4.70** | **5.47** (5.55/5.41/5.48) | **11.19** |
| 2F `floorBase` | `#141414` | `0.00700` | **14.82** | **10.48** | **6.80** | **8.47** | **11.45** | **8.84** | **6.69** | **7.44** | **10.60** | **4.34** | **5.05** (5.13/5.00/5.07) | **10.35** |
| 2F `floorWash` | `#1E2023` | `0.01430` | **13.13** | **9.29** | **6.03** | **7.51** | **10.15** | **7.84** | **5.93** | **6.60** | **9.39** | **3.85** | **4.48** (4.54/4.44/4.49) | **9.17** |
| 2F `wallFace` | `#202225` | `0.01585` | **12.83** | **9.07** | **5.89** | **7.33** | **9.91** | **7.65** | **5.79** | **6.44** | **9.17** | **3.76** | **4.37** (4.43/4.34/4.38) | **8.96** |
| 2F `wallCap`※ | `#383A3E` | `0.04215` | **9.17** | **6.48** | 4.21※ | **5.24** | **7.08** | **5.47** | 4.14※ | **4.60** | **6.55** | 2.69※ | **3.13** (3.16/3.10/3.13) | **6.40** |
| 3F `abyssBg` | `#120C08` | `0.00409` | **15.61** | **11.05** | **7.16** | **8.93** | **12.07** | **9.32** | **7.05** | **7.84** | **11.17** | **4.58** | **6.38** (6.14/6.52/6.34) | **9.74** |
| 3F `floorBase` | `#1F150E` | `0.00859` | **14.41** | **10.20** | **6.61** | **8.24** | **11.14** | **8.60** | **6.51** | **7.24** | **10.31** | **4.23** | **5.89** (5.71/6.00/5.86) | **8.99** |
| 3F `floorWash` | `#291E15` | `0.01454` | **13.09** | **9.26** | **6.00** | **7.48** | **10.11** | **7.81** | **5.91** | **6.57** | **9.36** | **3.84** | **5.34** (5.20/5.43/5.32) | **8.16** |
| 3F `wallFace` | `#2B2017` | `0.01608` | **12.78** | **9.04** | **5.86** | **7.31** | **9.88** | **7.63** | **5.77** | **6.42** | **9.14** | **3.75** | **5.22** (5.09/5.30/5.20) | **7.97** |
| 3F `wallCap`※ | `#48372A` | `0.04277` | **9.10** | **6.44** | 4.18※ | **5.20** | **7.03** | **5.43** | 4.11※ | **4.57** | **6.51** | 2.67※ | **3.72** (3.68/3.74/3.71) | **5.68** |
| 4F `abyssBg` | `#071212` | `0.00521` | **15.30** | **10.82** | **7.02** | **8.74** | **11.82** | **9.13** | **6.91** | **7.68** | **10.94** | **4.48** | **5.08** (5.35/4.89/5.07) | **9.08** |
| 4F `floorBase` | `#0C1B1A` | `0.00937` | **14.23** | **10.07** | **6.53** | **8.13** | **10.99** | **8.49** | **6.43** | **7.15** | **10.17** | **4.17** | **4.72** (4.96/4.57/4.71) | **8.45** |
| 4F `floorWash` | `#112523` | `0.01564` | **12.87** | **9.10** | **5.90** | **7.36** | **9.94** | **7.68** | **5.81** | **6.46** | **9.20** | **3.77** | **4.27** (4.45/4.15/4.26) | **7.64** |
| 4F `wallFace` | `#122725` | `0.01713` | **12.58** | **8.90** | **5.77** | **7.19** | **9.72** | **7.51** | **5.68** | **6.32** | **9.00** | **3.69** | **4.18** (4.35/4.06/4.17) | **7.47** |
| 4F `wallCap`※ | `#21403C` | `0.04316` | **9.07** | **6.41** | 4.16※ | **5.18** | **7.01** | **5.41** | 4.09※ | **4.55** | **6.48** | 2.66※ | **3.01** (3.08/2.96/3.01) | **5.38** |
| 5F `abyssBg` | `#0E0A16` | `0.00368` | **15.73** | **11.13** | **7.22** | **8.99** | **12.16** | **9.39** | **7.11** | **7.90** | **11.25** | **4.61** | **4.83** (4.79/4.88/4.90) | **8.72** |
| 5F `floorBase` | `#181222` | `0.00742` | **14.71** | **10.41** | **6.75** | **8.41** | **11.37** | **8.78** | **6.64** | **7.39** | **10.52** | **4.31** | **4.52** (4.48/4.56/4.57) | **8.15** |
| 5F `floorWash` | `#241B32` | `0.01389` | **13.22** | **9.35** | **6.07** | **7.56** | **10.21** | **7.89** | **5.97** | **6.64** | **9.45** | **3.88** | **4.06** (4.02/4.10/4.10) | **7.33** |
| 5F `wallFace` | `#251C34` | `0.01472` | **13.05** | **9.23** | **5.99** | **7.46** | **10.08** | **7.79** | **5.89** | **6.56** | **9.33** | **3.83** | **4.01** (3.97/4.04/4.05) | **7.23** |
| 5F `wallCap`※ | `#423257` | `0.04128` | **9.25** | **6.55** | 4.25※ | **5.29** | **7.15** | **5.52** | 4.18※ | **4.65** | **6.62** | 2.71※ | 2.84※ (2.82/2.86/2.85) | **5.13** |

### 4.2 2.5D 立体阶跃、防提灯倒挂与 `explored` 视野层次实测表

| 楼层 | `wallFace` (`L`) | `wallCap` (`L`) | `CR(wallCap, floorBase)` | `CR(wallCap, wallFace)` | `explored` 50% `CR(wallCap, floorBase)` | 提灯 1 格 `L(litWallCap)` vs `L(litFloorWash)` | `explored` 墙边线不透明度与有效对比度 |
|---|---|---|---:|---:|---:|---|---|
| 1F | `#192238` (`0.01636`) | `#2B3A5C` (`0.04312`) | **1.55:1** | **1.40:1** | **1.197:1** | `0.0572` > `0.0481` | `0.88`（**4.72:1**，CVD min `4.70:1`） |
| 2F | `#202225` (`0.01585`) | `#383A3E` (`0.04215`) | **1.62:1** | **1.40:1** | **1.201:1** | `0.0569` > `0.0455` | `0.56`（**3.81:1**，CVD min `3.79:1`） |
| 3F | `#2B2017` (`0.01608`) | `#48372A` (`0.04277`) | **1.58:1** | **1.40:1** | **1.202:1** | `0.0581` > `0.0468` | `0.56`（**3.45:1**，CVD min `3.41:1`） |
| 4F | `#122725` (`0.01713`) | `#21403C` (`0.04316`) | **1.57:1** | **1.39:1** | **1.205:1** | `0.0574` > `0.0468` | `0.56`（**3.30:1**，CVD min `3.24:1`） |
| 5F | `#251C34` (`0.01472`) | `#423257` (`0.04128`) | **1.59:1** | **1.41:1** | **1.201:1** | `0.0556` > `0.0443` | `0.56`（**3.19:1**，CVD min `3.18:1`） |

### 4.3 五层跨层色相分离度实测表（全部 10 组配对欧氏 RGB 距离）

| 楼层配对 | `wallCap` (`>= 22`) | `floorBase` (`>= 12`) | `wallRimColor` (`>= 20`) | `wallFace` (`>= 14`) |
|---|---:|---:|---:|---:|
| 1F vs 2F | **32.70** | **23.62** | **60.98** | **20.25** |
| 1F vs 3F | **57.88** | **32.03** | **67.96** | **37.64** |
| 1F vs 4F | **34.06** | **18.14** | **37.76** | **20.86** |
| 1F vs 5F | **24.86** | **12.88** | **46.31** | **14.00** |
| 2F vs 3F | **25.79** | **12.57** | **50.49** | **17.92** |
| 2F vs 4F | **23.85** | **12.21** | **63.94** | **14.87** |
| 2F vs 5F | **28.09** | **14.70** | **29.34** | **16.91** |
| 3F vs 4F | **43.89** | **23.26** | **68.01** | **29.50** |
| 3F vs 5F | **45.67** | **21.40** | **53.68** | **29.88** |
| 4F vs 5F | **44.88** | **17.00** | **66.49** | **26.59** |
| **全 10 组最小值** | **23.85** (`>= 22`) | **12.21** (`>= 12`) | **29.34** (`>= 20`) | **14.00** (`>= 14`) |

### 4.4 合规结论与不可行走 `wallCap` 原则说明
- **全部 5 层的深渊底与可行走地表/墙立面（`abyssBg`, `floorBase`, `floorWash`, `wallFace`）**：相对亮度实测最高 `0.01713`（即 `<= 0.0172`，全员满足 `L <= 0.022` 且 `L(wallFace) >= L(floorWash)`）；全量 9 项核心文字/语义 Token 正常视力最低对比度为 **`5.6828:1`**（`>= 5.68:1`，4F `wallFace` vs `foeOchre`），在 Machado 2009 红/绿/蓝三类色盲（严重度 `1.0`）下最低仍达 **`4.7960:1`**（`>= 4.79:1`，4F `wallFace` vs `foeOchre` 红盲），全面超越 **WCAG 2.1 AA (`>= 4.5:1`)**；`borderStrong` 与各层 `wallTrimStrong` 在正常视力下最低 **`3.6882:1`**（`>= 3.68:1`，4F `wallFace` vs `borderStrong`）、在三类色盲下最低 **`3.5910:1`**（`>= 3.59:1`，3F `wallFace` vs `borderStrong` 绿盲），全面超越 **WCAG 1.4.11 (`>= 3.0:1`)**。
- **※ 1F–5F 不可行走 `wallCap` (`L = 0.04128–0.04316`) 2.5D 阶跃统一原则**：
  - 1F 严格锁死既有 `PALETTE.inkWash`（`#2B3A5C`, `L = 0.04312`）基准值；2F–5F 不可行走凸起石墙顶帽（`#383A3E` / `#48372A` / `#21403C` / `#423257`）统一落在 `L = 0.04128–0.04316` 亮度带（严格满足 `0.039 <= L <= 0.044`），彻底根治 Pass-3 提灯光照下地板反超墙顶的 2.5D 明暗倒挂与 `explored` 暗罩下墙面糊死问题。
  - 该表面仅用于不可行走的凸起石墙顶帽，不承载正文或遭遇棋子；即便如此，在全部 5 层 `wallCap` 上，核心文字与高危前景 Token `textPrimary`、`textSecondary`、`amberPrimary`、`amberBright`、`allyTeal`、`dangerCoral`、`jadeBright` 正常视力均严格满足 **`>= 4.55:1`**（实测最低 `4.5545:1`，4F `wallCap` vs `dangerCoral`，全员 AA），`textMuted` 与 `foeOchre` 满足 **`>= 4.09:1`**（实测最低 `4.0949:1`，远超 `3.0:1` 图形标准）；实际区分可走通道与墙体边界的廊道亮棱统一由各层 `wallRimColor` 绘制，在 1F–5F `wallCap` 上正常与三类色盲均达到 **`4.11:1`–`6.43:1`**（2F–5F `explored` 暗罩后以 `0.56` 不透明度仍稳守 **`3.19:1`–`3.81:1`** 正常 / **`3.18:1`–`3.79:1`** 色盲，既远超 `3.0:1` 边界标准又清晰拉开可见区 `0.96` 视野层次）。
- **小地图层色同步（`getFloorMinimapPalette(floor)`）**：[`src/render/floorThemes.ts`](../src/render/floorThemes.ts) 另导出零分配冻结结构 `FloorMinimapPalette`（`bg` / `wallVisible` / `wallExplored` / `floorVisible` / `floorExplored` / `wallRim` / `wallRimExplored` / `floorLantern`），其中 `wallRimExplored` 预计算为 `withAlpha(wallRimColor, floor === 1 ? 0.88 : 0.72)`（确保全部 5 层在 `wallExplored` 与 `floorExplored` 描边下正常与三类色盲对比度均 `>= 3.66:1`，实测最低 `3.6653:1` 为 5F 红盲，超越 WCAG 1.4.11 `>= 3.0:1`）、`floorLantern` 预计算为 `withAlpha(lanternCorePrimary, 0.24)`；1F 100% 映射既定 `PALETTE` 小地图配色，全部 5 层保持 `L(bg) < L(floorExplored) < L(floorVisible) < L(wallExplored) < L(wallVisible)` 清晰单调层次（且 `CR(wallVisible, floorVisible) >= 1.40:1`、`CR(wallExplored, floorVisible) >= 1.12:1`、`CR(wallExplored, floorExplored) >= 1.23:1`、`CR(wallVisible, wallExplored) >= 1.22:1`），供 HUD 小地图零分配接入。

---

## 5. 动态层规则模拟引擎与 60 FPS 零分配渲染架构（`themes.ts` + `tiles.ts`）

3F「镇印巡灯」与 4F「蚀潮漫阶」实行**纯模拟引擎（[`src/sim/dungeon/themes.ts`](../src/sim/dungeon/themes.ts)）与纯表现渲染通道（[`src/render/tiles.ts`](../src/render/tiles.ts)）严格解耦**，全程维持零静态缓存重建、零逐帧堆分配与零 `WITH_ALPHA_CACHE` 抖动（由 [`tests/dungeon-themes.test.ts`](../tests/dungeon-themes.test.ts)、[`tests/world-floor-themes.test.ts`](../tests/world-floor-themes.test.ts) 与 [`tests/world-room-markers.test.ts`](../tests/world-room-markers.test.ts) 自动化守卫）。

### 5.1 3F「镇印巡灯」（`patrolLanterns`）

- **纯模拟引擎（`src/sim/dungeon/themes.ts`）**：
  - 导出契约：`PatrolLanternNode`（`{ id, route, routeIndex, lightRadius }`）、`createPatrolLanterns(floor)`、`advancePatrolLanterns(lanterns, steps = 1)`、`getPatrolLanternPosition(lantern)`、`applyPatrolLanternVisibility(floor, lanterns)`。
  - **可玩连通分量选路与防重叠**：在 `playerPos` 所在可玩连通分量内按与 `rooms` 数组顺序无关的确定性排序，选取 `1–2` 条互不共用端点的最远房间闭合往返路径（每步相邻点曼哈顿距离恒为 `1`；双灯自动将第 2 盏置于半周期对侧点以最大化空间分离；断联密室永不劫持巡灯），非 3F 返回空数组。
  - **真实阴影投射隔离（LOS Isolation）**：`applyPatrolLanternVisibility` 先重算干净的玩家 `computeVisible`，再对每盏巡灯调用对称阴影投射 `computeVisible(..., pos, lantern.lightRadius)`（`lightRadius = 3`）并入 `visible`/`explored`，严格保持 `visible ⊆ explored` 且在玩家原地待机时自动将巡灯离开格退化为 `visible: false, explored: true`，杜绝隔墙透视泄密。
- **渲染通道（`src/render/tiles.ts` Pass 2c & Pass 3）**：
  - `DungeonRenderView.patrolLanterns?: readonly PatrolLanternRenderItem[]`（`{ x, y, lightRadius? }`）**不进入** `computeDungeonStaticSignature` 或 `packCellState`，巡灯位移触发 **`0` 次离屏静态重绘**。
  - **O(1) 全图查询与屏外平滑扫光**：复用模块级池 `SCRATCH_PATROL_LANTERN_POOL` / `SCRATCH_VISIBLE_PATROL_LANTERNS`（保留源索引 `phaseIndex` 防止进出迷雾时相位跳变），夹紧 `lightRadius ∈ [1, 6]`（缺省 `3`）；通过全图 O(1) `gridCells[gy * gridWidth + gx]` 查表（仅 `!useGridLookup` 如非规则/重复坐标回退时扫描）严格校验 `cell.fog === 'visible' && cell.walkable`（零迷雾泄密）；视口裁剪边距外扩为 `tileSize * (clampedRadius * 0.72 + 1)`（与 `activeLanternCells` 一致），确保位于视口外 1 格的可见巡灯在 Pass 3 仍能向屏内可见地砖（`1.0x`）与墙帽（`0.34x` 节制掠光，零明暗倒挂）平滑投射暖琥珀光池。
  - **Pass-2c 灯体视口裁剪**：灯体自身渲染半径 `<= 0.41 * tileSize`，按 **`beaconCullMargin = 0.6 * tileSize`** 裁剪，跳过纯屏外灯体的无效裁剪与绘制调用，仅当存在进屏灯体且 `visibleWalkableCells.length > 0` 时于联合可见裁剪区内绘出悬空起伏的八角古铜礼灯（顶环 + 底坠 + 墨色外框 + 古铜八角框 + 内琥珀框 + 暖火芯）。

### 5.2 4F「蚀潮漫阶」（`corrodeTide`）

- **纯模拟引擎（`src/sim/dungeon/themes.ts`，全部从 `src/sim/dungeon/index.ts` 桶导出）**：
  - 导出契约：`CorrodeTidePhase = 'calm' | 'warning' | 'surge'`、`CorrodeTideTileState`（`{ period, turn, phase, floodedMask }`）、`computeCorrodeTidePhase(turn, period = 4)`（`0,1 -> calm`、`2 -> warning`、`3 -> surge`）、`buildCorrodeTideMask(floor)`、`evaluateCorrodeTide(floor, turn, existingMask?)`、**`advanceCorrodeTide(prev, nextTurn)`**（桶导出，原样复用 `prev.floodedMask` 确保中局移动/敌人追击/解决永不引发无预警掩码突变，回合与相位不变时按引用返回 `prev`）、`isTileUnderCorrodeTide(state, x, y, width)`。
  - **`buildCorrodeTideMask` 四重公平与拓扑守卫**：
    1. **`spawnRoom` 锚定与全 POI 保护**：优先锚定并永久保护每个有效 `spawn` 室内的干燥无陷阱格（仅无有效 `spawn` 室时回退保护 `playerPos`），同时永久保护墙体、`stairs_down`、`stairsPos`、全部未解 `idle` 遭遇、遗物坛、憩息灯台、藏器宝库、血契祭坛与全部激活态陷阱（`!triggered && !disarmed`）。
    2. **双图连通性与多回环保留**：逐格试淹时同时检验干燥图 **`G \ flooded`** 与无险图 **`G \ (activeTraps ∪ flooded)`** 的 4-邻域连通性（O(1) 8-邻域局部证明 + 精确早停 BFS），确保唯一安全咽喉永不被淹、激活陷阱永不被孤立；再以精确 O(W×H) 离散 Jordan 曲线拓扑回环计数器 `countDryTacticalLoops` 保证：`G \ flooded` 与 `G \ (activeTraps ∪ flooded)` 凡基础回环 `base >= 2`，均各自严格保留至少 **`max(1, floor(base / 2))`** 条干燥 / 既干又无陷阱的侧翼绕行环。
    3. **走廊连淹步距封顶**：4-连通被淹走廊段严格 **`<= 2` 格**（`MAX_CORRIDOR_FLOOD_RUN = 2`），且走廊淹水格绝不与房砖淹水格正交相邻，保证 4 回合周期内总有稳健穿行窗口。
    4. **四模式多样化房间排水渠（4-Mode Room Drainage Trenches）**：对 `rw >= 4 && rh >= 4` 房间按与 `rooms` 数组顺序无关的坐标/尺寸哈希分配 4 种内缩单格排水形态（① 竖向中渠 `rh > rw || variant === 1`、② 横向中渠 `variant === 0`、③ 偏置护岸侧渠 `variant === 2`、④ 对角错位双排水池 `variant === 3`，4×4 紧凑室优先反对角以保室心干燥），配 3 高/3 宽长室与 3×3/2×2 兜底模式，每室严格保留 **`>= 60%`** 干燥无陷阱高台步砖。
- **渲染通道（`src/render/tiles.ts` Pass 2a — 单调威胁阶跃与静态地标补绘）**：
  - `DungeonRenderView.corrodeTide?: CorrodeTideRenderState`（`{ phase, floodedMask }`）独立于静态缓存（**`0` 次静态重绘**），严格以 `visibleWalkableCells` 裁剪（墙体/`hidden`/`explored` 恒 `0` 绘制，畸形掩码或非法相位安全空操作）。
  - **严格单调视觉升级 `'calm' < 'warning' < 'surge'`**：
    - `'calm'`：外缘 `inset = tileSize * 0.08`（完全避让 `0.17/0.20` 干铁栅）批量勾勒四角 L 排水刻线（`accentMid@0.62`，4F `floorBase`/`floorWash` 实测 `CR = 2.22:1 / 2.12:1 >= 1.85:1`）。
    - `'warning'`：`ctx.globalAlpha` 驱动脉动底晕（`accentMid`, `0.07..0.12`，峰值合成 `L = 0.02454 <= 0.0255`）+ **仅四角断续 L 折角（无闭合外框 `rect`）**（`accentBright`, `0.44..0.64`）。
    - `'surge'`：升级为更强满格蚀液底晕（`accentMid@0.20`，4F `floorWash` 合成 `L = 0.03181 > L(warningPeak)` 且全部 `9` 项核心前景最低仍达 `4.66:1 >= 4.5:1` WCAG AA）+ **全闭合高亮内框**（`accentBright@0.82`，`rimInset = tileSize * 0.06`，`lineWidth = max(1.5, 1.85 * scale)`）+ 严格限幅水平循环波纹（`accentBright`, `ctx.globalAlpha` `0.40..0.56`）。
  - **静态地标即时补绘（`terrain -> corrodeTide -> ALL seals`）**：蚀潮绘制完毕后，在独立 `save/restore` + `try/finally` 保护下遍历 `SCRATCH_FLOODED_VISIBLE_CELLS`，对受淹可见格上的全部非动画静态地标（`marker !== 'none' && marker !== 'exit' && marker !== 'boss'`）立即补绘 `drawFloorRoomSeal`（紧随其后的 Pass 2b 绘制动态 `exit`/`boss`），确保全部地标始终清晰浮于蚀潮之上且零静态缓存失效。

### 5.3 静态缓存、4-Bit `Uint16Array` 打包、已探 `0.78` 地标提亮与零分配铁律

[`src/render/tiles.ts`](../src/render/tiles.ts) 强制遵守以下五条 60 FPS 渲染不变式：
1. **静态缓存层号绑定**：`StaticDungeonCache` 与 `DungeonStaticSignature` 显式持有归一化后的 `floor: FloorNumber`；若 `prevCache.floor !== resolvedFloor`，强制跳过 `tryIncrementalStaticPatch` 并执行完整离屏重绘，彻底杜绝上一层像素渗入新楼层。
2. **4-Bit `Uint16Array` 细胞状态打包（消除 3-Bit 地标混叠）**：`StaticDungeonCache.prevCellStates` / `nextCellStates` 采用每格 2 字节的 `Uint16Array` 就地双缓冲交换（零每步分配）——`bit 0` (`walkable`)、`bits 2..1` (`fog`: `0=hidden, 1=explored, 2=visible`)、**`bits 6..3`（4-bit `marker` 编码 `0..11`，兜底 `15`）**、`bit 7` (`hasLantern`)、`bit 8` (`present`)；彻底消除旧 3-bit 打包导致的 `trap(8)<->none(0)`、`altar(9)<->entrance(1)`、`elite(10)<->encounter(2)`、`secret(11)<->relic(3)` 增量补丁漏绘，并以 `CELL_STATE_NEIGHBOR_MASK = 0x107`（`present | fog | walkable`）精准覆盖 Pass 1 1F/2F `resolveTileCorridorAxis` 与 Pass 2 `drawCorridorDepthPass` 的正交邻格失效，同时将 `hasLantern` 变化严格隔离在单格。
3. **线性渐变缓存键分域与稳态零堆分配**：`floor !== 1` 时，`drawCorridorDepthPass` 为缓存键追加 `f${floor}:` 前缀并通过预冻结 `CORRIDOR_DEPTH_STOPS`、按 `(floor, tsKey)` 缓存的 `CORRIDOR_DEPTH_KEY_CACHES`（`disposeTileCaches()` 同步清空）与模块级 `resolveEdgeMistAlpha` 消除逐瓦片闭包/数组/模板字符串分配；`getVisualPhase` 以预计算 FNV-1a 前缀 + `hashGridSeed` 零分配计算相位；`drawThemedRuinWall` 预冻结 `THEMED_WALL_FACE_STOPS` / `CAP_STOPS` / `DROP_STOPS` 并使用独立标量 Mulberry32 状态与墙体中缀 `wallFace:f${floor}:`（上限 `128`）；复用 `SCRATCH_TILE_INPUT`、`SCRATCH_LANTERN_ANCHOR`、`SCRATCH_ROOM_MARKER_OPTS`、`SCRATCH_STATIC_SIGNATURE` 与 `EMPTY_LINE_DASH` 确保稳态帧 **`0` 离屏重绘、`0` 热路径堆分配、`saveDepth === 0`**。
4. **视口暗角按层隔离（含 2F 碑雾与 5F 暮紫暗角）**：`cachedViewportVignette` 绑定 `{ width, height, floor }`，1F 锁定原版 `innerR = 0.36 / outerR = 1.04` 四段 `abyssBg` 暗角，2F 采用收紧冷灰碑雾暗角（`innerR = 0.30`、`0.58: wallFace@0.14`、`0.82: abyssBg@0.36`、`1.0: abyssBg@0.62`），5F 采用暮紫回廊框景（`innerR = 0.34`、`0.64: wallFace@0.14`、`0.86: abyssBg@0.38`、`1.0: abyssBg@0.66`）。
5. **已探迷雾 `0.78`-Alpha 地标提亮与零 `WITH_ALPHA_CACHE` 抖动**：`drawDungeonTile` 对 `fog === 'explored'` 瓦片先完成底面并叠加 `withAlpha(abyssBg, 0.50)` 暗罩，再以 `ctx.save(); ctx.globalAlpha *= 0.78; drawFloorRoomSeal(...); ctx.restore();` 在暗罩之上绘制静态地标（无地标已探格维持原序字节一致），令全 5 层 × 11 地标在 50% 暗化 `floorWash` 上正常视力实测最低 **`>= 4.34:1`**、Machado 三类色盲最低 **`>= 3.80:1`**（远超 `3.0:1` 图形标准）；一切随 `timeSec` 连续动画的透明度一律通过 `ctx.globalAlpha` 调制，严禁向 `withAlpha(...)` 传入连续浮点数。

---

## 6. 可选特殊房间、机关暗廊与纯模拟 API 契约（`src/sim/dungeon/**`）

> **零 RNG 漂移总纲**：[`DungeonConfig`](../src/sim/dungeon/types.ts) 中所有扩展开关——`useFloorProfile`、`includeSanctuary`、`includeVault`、`includeAltar`、`includeEliteTrial`、`includeTraps`、`includeSecretRoom`——均**默认关闭（`false` / `undefined`）**。开启任意可选房间与机关组合均在主骨架、遭遇与初始 FOV 定型之后执行**零额外 `rng` 调用**的纯确定性编排，保证默认模式输出与既有全量测试基线 **100% 字节一致（Zero-Diff）**；且全部数据结构严格可 JSON 序列化（无 `Map`/`Set`/类实例）。

### 6.1 `includeSanctuary`（憩息灯台 · Step 8）

- **开关与产物**：`config.includeSanctuary === true` 时在 `floor.sanctuaries` 输出 `readonly SanctuaryNode[]`（`{ id, pos, used }`）；`floorIndex < 2` 返回 `[]`，`>= 2F` 生成 1 座 `sanctuary_f${floorIndex}_0`。
- **无遭遇普通房优先与 Boss Hall 避让**：严格在非 `spawn` 房间中按分层优先级选址——① **无遭遇的 `normal` 房中心且距全部未解遭遇 `manhattan >= 3`** → ② `normal` 房中心 `manhattan >= 3` → ③ 无遭遇 `normal` 房中心 `manhattan >= 2` → ④ `normal` 房中心 `manhattan >= 2` → ⑤ 扫描 `normal` 房内距遭遇 `[3, 2]` 的空闲格（优先无遭遇房）→ ⑥ 其余 `normal` 房中心 / 任意空闲格；**只要存在可用 `normal` 房，绝不落入 3F/5F 首领大殿（`stairs`）或其他功能室**，且多候选室中心时取距玩家中位曼哈顿距离以提供中段休整节奏。
- **跨步保护与纯推进**：落位后立即标记 `occupied`，后续 Step 9 宝库守卫搬迁严禁入驻灯台房或 `manhattan < 3` 范围，Step 10 机关严禁紧邻灯台房门口或 `manhattan < 2`；`movePlayer` 踏上返回 `outcome: 'sanctuary', sanctuaryId`，由 `markSanctuaryUsed(floor, sanctuaryId)` 幂等标记已用。

### 6.2 `includeVault`（藏器宝库 · Step 9）

- **开关与产物**：`config.includeVault === true` 时将 1 间最优 `normal` 房升级为 `room.kind = 'vault'`，输出 `floor.vaults` 中的 `VaultNode`（`{ id: vault_f${floorIndex}_0, pos, opened: false, alertRadius: 9 }`），ASCII 渲染符号 **`'$'`**。
- **可侧翼绕行评分优先级**：候选 `normal` 房按严格优先级排序：避开憩息灯台房 → **优先物理门口数 `countRoomDoorways >= 2` 的可侧翼绕行房间** → 非 `spawn` 邻室 → 已有外部近卫 → 较低门口度 → 非首领大殿邻室 → 室心空闲 → 距出生更远。
- **外部护库守卫重定位（External Sentinel Relocation）**：
  - 判定外部近卫与 `alertEncountersNear` 默认参数完全对齐：宝库室外、非首领未解遭遇满足 **`manhattan <= 9` 且 BFS `walkDist <= 13`**（`VAULT_ALERT_RADIUS(9) + VAULT_ALERT_WALK_SLACK(4)`）。
  - 若尚无外部近卫，零新增/零删除地挑选 1 只既有 `common` 遭遇（严禁抽调唯一遗物坛守卫、尽量避免抽调 4F 唯一走廊咽喉遭遇且若作为兜底重定位则强制落回 `'corridor'` 格以保底 4F 走廊咽喉数、不触碰首领/精锐/出生室/石阶室遭遇），重定位至宝库外 **`walkDist ∈ [3..13]`（优先 `>= 4`、贴近 `6`）且 `manhattan <= 9`** 的安全格——强制满足：不在宝库/出生/石阶/憩息房内、距憩息灯台 `manhattan >= 3`、非 `visible`、距 `playerPos` `manhattan > aggroRadius`、`spawnDist >= 5`、非 `spawnRoom` 正交走廊门口（零 Turn-1 突袭）。
- **纯推进 API**：`movePlayer` 踏上未启封宝库返回 `outcome: 'vault', vaultId`；`markVaultOpened(floor, vaultId)` 幂等启封；`alertEncountersNear(floor, origin, radius, options?: AlertEncountersOptions)`（默认 `includeBoss = false`、`maxWalkDistance = radius + 4` 防止穿墙拉怪，可传 `Infinity` 关闭 BFS 门控）。

### 6.3 `includeTraps`（机关暗廊 · Round 3A · Step 10）

- **类型与开关**：`config.includeTraps === true` 时在 `floor.traps` 生成 `readonly TrapNode[]`（目标数量 `1F–2F` 为 `2`、`3F–5F` 为 `3`），ASCII 符号 **`'^'`**（仅 `!triggered && !disarmed && visible` 时渲染）：
  - `TrapKind = 'spike_plate' | 'ember_vent' | 'corrode_snare'`
  - `TrapNode = { id: trap_f${floorIndex}_${ordinal}, pos, kind, triggered, disarmed, visible }`
- **迭代 Tarjan 割点剪枝 + 纯 BFS 真实捷径收益**：
  1. 先对可达图 `G` 执行零递归 O(V+E) **迭代 Tarjan 割点预计算**（`disc` / `low` / `isArticulation`），O(1) 剔除全部桥与割点；
  2. 再以纯 BFS `computeDetourSpan`（含 2×2 蹭角与 2-宽/3-宽侧道 O(1) 局部快判，以及 2-度走廊链 `propagateDegree2Chain` 缓存传播）计算移除候选格后邻格对在 `G \ (T ∪ {cand})` 中的绕行跨度，严格要求 **`detourDist >= 4`**（并拒收 `maxDist <= 4 && minDist <= 2` 的假捷径/贴墙蹭角），保证踩或绕确实构成真实步数抉择；
  3. 每次提交实时校验 `preservesTrapFreeConnectivity` 与 live `computeDetourSpan`，确保 `G \ (T ∪ {cand})` 始终维持单一连通分量，100% 保留通往 `stairsPos`、全部 `shrines` / `sanctuaries` / `vaults` / `altars`、未解 `boss` 与全部房间的无陷阱绕行路径。
- **受保护门口、纯走廊约束、遭遇防叠加与多品种分布**：
  - 严格限定落位于 **`'corridor'`** 走廊格（`tiles[idx] === 'corridor'`，绝不落入房内或 `spawnRoom`/`stairsRoom`）；严禁落在任何受保护房间（`spawnRoom`、`stairsRoom`/Boss Hall、`vault` 室、`sanctuary` 室、`altar` 室）的正交相邻门口格；严禁距廊道兜底憩息点 `manhattan < 2`；严禁距任何未解遭遇 **`manhattan < 2`**（杜绝踩陷阱+邻格遇敌强制叠伤）；陷阱之间 `manhattan >= 4`；Pass 1 要求 `spawnDist >= 5`（紧凑图 `width <= 24 && height <= 18` 或 0 放置时 Pass 2 放宽至 `3..4`）。
  - 通过楼层主题池 `TRAP_KIND_POOLS` 与无 RNG 空间哈希 `computeTrapLayoutHash` 实现按种子与序号的 `TrapKind` 确定性多样性。
- **追击避险与纯推进 API**：
  - `FindPathOptions.avoidTraps?: boolean`：启用时 `findPath` 将中间格上的激活陷阱（`!triggered && !disarmed`）视为不可通行，但保留 `from`/`to` 端点使追击兽仍可逼近立于陷阱上的玩家至相邻 1 格交战而不踏入陷阱。
  - `advanceEncounters` 惰性构建 `activeTrapMask`（无陷阱时零分配），向 `findPath` 传入 `avoidTraps: true` 并对 `nextStep` 做落步二次校验，保证追击兽 0 踩踏激活陷阱。
  - 玩家踏上激活陷阱由 `movePlayer` 返回 `outcome: 'trap', trapId`；幂等纯函数 `markTrapTriggered(floor, trapId)` 与 `markTrapDisarmed(floor, trapId)` 标记触发/拆除（之后该格自由通行，返回 `'moved'`）。

### 6.4 `includeAltar`（血契祭坛 · Round 3B · Step 9.5）

- **类型与开关**：`config.includeAltar === true` 时将 1 间空闲 `normal` 室转为 `room.kind = 'altar'` 并在 `floor.altars` 生成 `AltarNode`（`id: altar_f${floorIndex}_0`），ASCII 符号 **`'&'`**（未使用时渲染）：
  - `AltarKind = 'vitality_pact' | 'charge_pact' | 'sight_pact'`
  - `AltarNode = { id, pos, kind, used, hpCostPct }`
  - 献血比例锁定映射：**`charge_pact` = `15`、`vitality_pact` = `20`、`sight_pact` = `25`**（验证器合法约束整数 `10..40`）。
- **确定性选址与品种分发**：零额外 RNG，排除 `spawn` / `stairs` 以及已含 `shrine` / `sanctuary` / `vault` 的房间；按 4 阶优先级排序（`tier 0` 室心空闲且 `countRoomDoorways >= 2` → `tier 1` 室心空闲 → `tier 2` 偏心安全格且可侧翼 → `tier 3` 偏心格），优先贴近全图最大步距的 `60%`（整数形式 `|walkDist * 5 - maxWalkDist * 3|`），由 `ALTAR_KIND_POOLS` × `computeAltarLayoutHash` 确定性分配 `AltarKind`。
- **全链路协同保护与双向校验**：
  - Step 10 机关暗廊将祭坛室加入 `protectedRooms`，确保祭坛室全部正交门口零陷阱；
  - 4F `buildCorrodeTideMask` 将全部祭坛坐标加入 `protectedMask`，确保祭坛格永不被蚀潮淹没；
  - `movePlayer` 踏上未使用祭坛返回 `outcome: 'altar', altarId`；`markAltarUsed(floor, altarId)` 幂等标记已用（之后自由通行）；
  - `validateDungeonFloor` 强制执行 `'altar'` 房间与 `AltarNode` 的**双向完整性校验**（每间 `altar` 室必含有效 `AltarNode`，每个 `AltarNode` 必落在 `altar` 室内，且校验类型、布尔 `used`、整数 `hpCostPct ∈ [10, 40]`、不可位于 `spawn`/`stairs`/`stairs_down`、未使用祭坛与全部 `altar` 室的无陷阱绕行可达性）。

### 6.5 `includeEliteTrial`（精锐试炼秘室 · Round 4A · Step 9.6）与 `includeSecretRoom`（可破墙暗室 · Round 4B · Step 9.7）

- **精锐试炼秘室（`includeEliteTrial`, Step 9.6）**：
  - 零额外 RNG 将 1 间严格非关键路径（`G \ eliteRoom` 仍保持全部其他房间与关键目标连通）的侧室升级为 `room.kind = 'elite'`，输出 `floor.eliteTrials` 中的 `EliteTrialNode`（`{ id, pos, trialKind: 'gauntlet' | 'ironclad' | 'frenzy', rewardKind: 'rare_relic' | 'high_bond_sigil', resolved }`），ASCII 符号 `'T'`。
  - Step 9 四档 `postVaultOptionalScore`（含外部守卫存在时 `optScore < 3` 无条件升档重定位）与 Step 9.5 血契祭坛协同礼让唯一严格可选侧室 `O`，将全功能标准图非匮乏层精锐试炼落位率稳定推至 **`>= 99%`**；Step 10 机关、4F 蚀潮与 `validator.ts` 全链路保障单精锐/多精锐与陷阱+精锐联合安全绕行。
  - 移动交互：`movePlayer` 踏上返回 `outcome: 'elite_trial', eliteTrialId`，由 `markEliteTrialResolved(floor, eliteTrialId)` 幂等标记已解。
- **可破墙暗室（`includeSecretRoom`, Step 9.7）**：
  - 零额外 RNG 在 Step 10 机关落位后，从联合安全可达图 `G \ (activeTraps ∪ eliteRooms)` 中确定性雕凿 1 间 **8-way 实墙完全密封**（彻底杜绝 Albert Ford 对角 FOV 首回合泄漏）的隐藏暗室，输出 `floor.secretRooms` 中的 `SecretRoomNode`（`{ id, kind: 'relic_cache' | 'shrine_alcove' | 'lore_vault', pos, crackedWallPos, chamberTiles, revealed, claimed }`），ASCII 符号 `'?'`。
  - 兼顾多样性与防白给/防纯坑：标准 `44×28` 五层实测 **1,000/1,000（100.0%）** 放置率；每层按布局哈希分配 ~40% 走廊暗门 / ~60% 房间暗门与三类紧凑轮廓（`2×2` 方室 / 宽 `2×3` 龛室 / 深 `3×2` 密室）；`30%..85%` 宽深度带与 Murmur3 `mixUint32` 消除右边缘列偏置与左上角固定奖励格；多房图严格禁止出生地直连，并优先过滤占格、贴脸遇敌（`minEncounterManhattan >= 2`）与首回合可见暗门。
  - 纯推进与 2.5D 墙顶渲染：`revealSecretRoom(floor, secretRoomId)` 破墙翻 `'floor'`、`markSecretRoomClaimed(floor, secretRoomId)` 领奖；渲染侧 `drawWallRoomSeal` 在 Pass 2a 抬升至 `mistFeather` 迷雾之上，配宽暗槽（`crackInk@0.94`）+ 亮玉反光裂纹（`visible >= 4.5:1` / `explored >= 3.0:1`）及 `20..38px` 紧凑内圈正净空，并与 `StaticDungeonCache` 逐操作零差。
  - Step 9 紧凑地图（`<= 24×18`）同步采用 6 阶多门优先降级（`stairs_multi` → `stairs_or_shrine_multi` → `stairs_or_sanctuary_multi` → `multi_door_non_spawn` → `single_stairs_last_resort` → `single_shrine_last_resort`），在存在任何多门可侧翼位时绝不封堵单门神龛/楼梯，并永久封禁出生室、单门宝库与单门憩息室门洞。

### 6.6 公平性、验证器与底层健壮性硬护栏

1. **零 Turn-1 LOS+警戒突袭（跨 `19,000+` 层实测 0 违规）**：
   - 在 Step 5 几何与列柱定型后、Step 6.3 遭遇落位前零 RNG 预计算 `initialVisible` 并复用于 Step 7 输出；
   - 房间遭遇（`isTurn0SafeRoomTile`）、走廊咽喉遭遇（两级 `isStrictSafeChokepoint` / `isCompactSafeChokepoint`，强制排除 `spawnRoom` 正交门口且杜绝同时满足 Turn-0 LOS 与 `manhattan <= aggroRadius`）、3F/5F 首领中轴落位与 Step 9 宝库守卫搬迁全链路统一拦截，跨 **19,000+ 层**（涵盖标准 `44×28`、紧凑 `18×14`、高视野、全可选开关组合及常量 RNG）实现 **0 次 Turn-1 LOS+警戒房/廊/首领突袭**。
2. **中局验证器 `allowPlayerOutsideSpawn` 独立静态 POI 占位表**：
   - `validateDungeonFloor(floor, options?: ValidateDungeonOptions)` 将非玩家实体占位表 `occupiedBy` 与 `playerPos` 严格分离——开启中局模式 `allowPlayerOutsideSpawn: true` 时允许玩家合法站在石阶、遗物坛、憩息灯台、宝库、祭坛与陷阱上，但永不因 `'player'` 占位而掩盖同格双静态 POI 非法重叠，且仍严格禁止玩家与任何未解遭遇同格；若玩家恰好立于激活陷阱上，无陷阱绕行校验自动切回出生室安全原点并额外校验玩家至少存在 1 个无陷阱脱困邻格。
3. **整数坐标、步幅与边界硬防御**：
   - `tileAt`、`isWalkable`、`countRoomDoorways`（[`src/sim/dungeon/generator.ts`](../src/sim/dungeon/generator.ts)，其中 `countRoomDoorways` 精准排除死胡同 Ring1 凹槽、Ring1/Ring2 单格割点咽喉）以及 [`src/sim/dungeon/movement.ts`](../src/sim/dungeon/movement.ts)（`movePlayer` / `findPath` / `alertEncountersNear` / `advanceEncounters`）全面校验 `Number.isInteger`、`width > 0 && height > 0`、`tiles.length === width * height` 与合法边界，彻底阻断浮点/NaN/Infinity/异常步幅引起的行跨界索引混叠。
4. **完整 ASCII 调试图例（[`src/sim/dungeon/ascii.ts`](../src/sim/dungeon/ascii.ts) `renderDungeonAscii(floor, mode = 'fog' | 'full')`）**：
   - `@` 玩家 · `E` 普通遭遇 · `X` 精锐/首领遭遇 · `!` 遗物坛 · `$` 藏器宝库 · `>` 下潜石阶 · `&` 血契祭坛 · `T` 精锐试炼 · `?` 可破墙暗室 · `^` 可见激活机关 · `#` 可见墙 · `.` 可见房砖 · `,` 可见走廊 · `:` 已探非可见地面 · `+` 已探非可见墙 · ` ` 未探索迷雾。
5. **纯模拟公共导出清单（[`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)）**：
   - FOV：`computeVisible`、`updateFloorVisibility`
   - 生成与查询：`generateDungeonFloor`、`isWalkable`、`tileAt`（`countRoomDoorways` 直接导出自 `src/sim/dungeon/generator.ts`）
   - 移动与状态推进：`movePlayer`、`findPath`、`advanceEncounters`、`alertEncountersNear`、`markEncounterResolved`、`markShrineClaimed`、`markSanctuaryUsed`、`markVaultOpened`、`markAltarUsed`、`markEliteTrialResolved`、`markTrapTriggered`、`markTrapDisarmed`、`revealSecretRoom`、`markSecretRoomClaimed`
   - 主题原型与动态规则：`MIN_VISION_RADIUS`、`MAX_VISION_RADIUS`、`BASE_NORMAL_AGGRO_RADIUS`、`BASE_BOSS_AGGRO_RADIUS`、`FLOOR_STRUCTURAL_PROFILES`、`normalizeCampaignFloor`、`getFloorStructuralProfile`、`computeFloorVisionRadius`、`computeFloorAggroRadius`、`createPatrolLanterns`、`advancePatrolLanterns`、`getPatrolLanternPosition`、`applyPatrolLanternVisibility`、`computeCorrodeTidePhase`、`buildCorrodeTideMask`、`evaluateCorrodeTide`、`advanceCorrodeTide`、`isTileUnderCorrodeTide`
   - 验证与可视化：`validateDungeonFloor`、`validateDungeonBatch`、`renderDungeonAscii`

---

## 7. 工程验证基准快照（`github/dev-world @ 27d4546`，Commits 1–61）

| 验证闸门 | 实测结果（`@ 27d4546`） | 覆盖范围与关键断言 |
|---|---|---|
| TypeScript 类型检查 | `npx tsc --noEmit`：**`0` errors** | 全项目严格模式通过 |
| 生产包构建 | `vite build`：**`402ms`** | 零报错、零外部资源依赖 |
| 确定性奇偶校验 | `npm run parity -- --strict`：**`662/662 + 7/7 ZERO-DIFF`** | 默认模式 100% 字节与 RNG 零漂移 |
| Vitest 全量单测 | **`97` files / `1,226` tests PASS** | 含 `world-floor-themes`、`world-room-markers`、`world-tiles-corridor-lantern`、`world-secret-wall-render`、`dungeon-themes`、`dungeon-validator`、`dungeon-traps`、`dungeon-altar`、`dungeon-elite-trial`、`dungeon-secret-room-contract`、`dungeon-secret-room-gen`、`dungeon-movement-ascii-hardening`、`dungeon-generator-fairness` 等全量回归 |
| 静态类型卫生 | `src/sim/dungeon/*.ts`：**`0` 个 `!` 非空断言** | 全部纯模拟模块零非空断言逃逸 |
| 五层实机联调 (`16787`) | **`0` console / page errors**（`b8e8819` · `seed=20270115`） | `docs/screens/world-f1-courtyard.png` .. `world-f5-bell-gallery.png` 5 层实机验收通过 |
| 千种子公平性压测 | **`0` 次 Turn-1 LOS+警戒房/廊/首领突袭** | 跨 `24,000+` 紧凑与标准层（含全可选房间+暗室+机关+病态 RNG）100% 通过 `validateDungeonFloor` |
