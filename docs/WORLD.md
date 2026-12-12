# 夜谱（Nightcodex）—— 五层地牢世界观、建筑语法与主题圣经 (`docs/WORLD.md`)

> **文档归属**：【夜谱 · 地牢组】 (`world-artist` / `dev-world`)  
> **同步基线**：`HEAD @ f143eb99`（36 连推：含 Commit 152 1F 庭灯流萤叠层 & Commit 154 `floorThemes.ts` 零裸 `globalAlpha` 加固 · Commit 153 文档全量同步）
> **单一真值同步**：严格对齐 [`docs/ART.md`](./ART.md)、[`src/render/palette.ts`](../src/render/palette.ts)、[`src/render/coords.ts`](../src/render/coords.ts)、[`src/render/floorThemes.ts`](../src/render/floorThemes.ts)、[`src/render/tiles.ts`](../src/render/tiles.ts)、[`src/render/emblems.ts`](../src/render/emblems.ts)、[`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)（`types.ts` / `themes.ts` / `generator.ts` / `movement.ts` / `validator.ts` / `fov.ts` / `ascii.ts`）、[`src/ui/liveAdapter.ts`](../src/ui/liveAdapter.ts)（`FLOOR_TITLES`）与 [`src/data/species.ts`](../src/data/species.ts) / [`src/data/encounters.ts`](../src/data/encounters.ts)  
> **核心铁律**：100% 原创东方夜色废墟世界观（仅使用《夜谱》原创术语：**兽、兽谱、结契、族系、五行、词条、遗物**）；**零外部图片/字体/音频资产**；全部地形、地标、动态机关与实时氛围均由程序化 Canvas 2D 生成；所有地表与结构色均经 Node.js 实算验证 **WCAG 2.1 AA 与三类色觉障碍（红/绿/蓝盲）安全**；全部可选地牢特性默认关闭且严格满足 **零 RNG 漂移（Zero-RNG-Drift）** 与 `perf-r4` 逐比特零漂移生成器契约。

---

## 1. 宏观空间叙事与五层结构原型（`1F–5F`）

《夜谱》单局五层主线下潜，构成一座从「雨湿外庭」逐层沉降向「古礼钟廊」的东方夜色石构废墟纵剖面：

| 层数 | 主题键 `FloorThemeId` | 官方中文层名（对齐 `FLOOR_TITLES`） | 英文副标 | 地表几何母题 `FloorSurfaceMotif` | 专属层规则 (`FloorRuleId`) | 架构定位 |
|---|---|---|---|---|---|---|
| **1F** | `courtyard` | **残灯外庭** | Outer Lantern Courtyard | `flagstone`（深靛板岩切角八边庭砖 + 下凹八角灯座石盘/庭心矩砖古铜微嵌 + 3 变体石缘排水步石道与石槛 + 凹拱青铜灯龛女墙帽 + Pass 2c 暖琥珀庭灯流萤微烬） | **残灯照径** `standard_lantern`（标准基准 `7` 格视野 + Pass 2c 庭灯流萤实时氛围） | 新手入夜基准层 · 教学与探索上手 |
| **2F** | `cloister` | **残碑回廊** | Broken Stele Cloister | `stele_slab`（黑曜石炭风化断碑三阶石板 + 青苔嵌碑砖锚点 + 3 变体贯通雕石引道/锯齿断碑裂面与石槛 + 青苔残碑碑首浮雕墙帽 + 冷银青碑雾暗角 + 缺口碑石地标台座） | **碑雾蔽目** `stele_mist`（基础视野缩窄至 `5` 格 + 交互式三态**残碑引雾灯**点亮 `6` 格影投灯域 `6` 回合并惊动避障 `7` 格内巡兽） | 雾廊主动风险-收益侦察层 |
| **3F** | `seal_court` | **镇碑古庭** | Warden's Seal Court | `seal_grid`（双框古铜同心方印地砖 + 3 变体古铜礼仪引道走廊与石槛 + 双纹样印章/缺角十字墙帽 + 古铜角括地标台座） | **镇印巡灯** `patrol_lantern`（`1–2` 盏避让首领殿、出生室与全路径未揭露暗室的确定性游移古铜巡灯，双灯互异选路 + `3` 格影投照亮） | **中层首领层** · 四向仪式大殿（`>= 9×7`，5 原型对称列柱） |
| **4F** | `aqueduct` | **蚀渊暗渠** | Corroding Abyss Aqueduct | `aqueduct_grate`（氧化铜绿湿板岩大砖 + 稀疏三栅铁格排水渠/水闸阀锚点 + 3 变体暗渠水槽走廊与石槛 + 滴槽/拱闸墙帽 + 青石泄水地标台座） | **蚀潮漫阶** `corrode_tide`（`4` 回合 `calm`/`warning`/`surge` 潮汐 + 融通连续外岸线/凹肘缝合/对称石槛闭合/脉动 Layer 1b 底光 + 干燥连通硬守卫） | 深层高危层 · 时机步法与地形绕行 |
| **5F** | `bell_gallery` | **幽鸣钟廊** | Resonant Bell Gallery | `bell_arc`（暮紫玄石三层同心交错声弧嵌石 + 交错声学挡板走廊与石槛 + 双钟拱/双磬柱墙帽 + 紫银声弧地标台座 + Pass 2c 实时声学驻波四分之一弧与谐波回声环） | **钟鸣引惊** `bell_echo`（全层警戒半径 `+1`，支持首领 8 格真实 LOS 警戒与 Turn-1 出生步防偷袭 + Pass 2c 实时共鸣驻波） | **终局首领层** · 四向双翼钟殿（`>= 10×7`，3/6 原型对称列柱） |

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

> 视野、警戒与 2F 引雾灯纯计算函数与常量（导出自 [`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)）：`MIN_VISION_RADIUS = 3`、`MAX_VISION_RADIUS = 10`、`BASE_NORMAL_AGGRO_RADIUS = 6`、`BASE_BOSS_AGGRO_RADIUS = 7`、`computeFloorVisionRadius(floorIndex, visionRadiusDelta = 0)`（截断并夹紧于 `[3, 10]`）、`computeFloorAggroRadius(floorIndex, isBoss)`、`getFloorStructuralProfile(floorIndex)`；2F 引雾灯常量 `STELE_BRAZIER_MAX_COUNT = 3`、`STELE_BRAZIER_LIGHT_RADIUS = 6`、`STELE_BRAZIER_DURATION_TURNS = 6`、`STELE_BRAZIER_ALERT_RADIUS = 7`。

### 1.2 四项视觉护栏（跨层不变式）
1. **护眼暗场与 2.5D 立体阶跃纪律**：所有 5 层的深渊底（`abyssBg`）、可行走主砖（`floorBase`）、砖面晕色（`floorWash`）与墙立面（`wallFace`）相对亮度严格保持 `L <= 0.022`（实测最高 `0.01803`，即 4F `wallFace`，全员 `<= 0.0181`）且满足 `L(wallFace) >= L(floorWash)`，严禁纯黑 `#000000` 与纯白 `#FFFFFF`，确保常驻 HUD、墨玉兽影与 1-bit 地标符号在任意一层都具备 `>= 5.60:1`（实测 `5.6082:1`）至 `16.21:1`（实测 `16.2089:1`）极高可读性；不可行走的凸起石墙顶帽（`wallCap`）在 1F–5F 统一保持同级 2.5D 亮度阶跃（`L = 0.04266–0.04398`，全员严格落在 `0.039–0.044` 区间），保证静态 `CR(wallCap, floorBase) >= 1.55:1`（实测 `1.5525:1–1.6817:1`）、`CR(wallCap, wallFace) >= 1.38:1`（实测最低 `1.3816:1`，4F）及 Pass-3 提灯 1 格光照下 `L(litWallCap) > L(litFloorWash)` 永不发生明暗倒挂；Pass 2c 实时环境叠层（1F 庭灯流萤 / 5F 幽鸣驻波）合成亮度严格封顶 **`L <= 0.032`**，4F 蚀潮 `surge` + Layer 1b 底光峰值维持全前景 **WCAG AA `>= 4.54:1 >= 4.5:1`**；已探迷雾采用分化暗罩（`EXPLORED_WALL_FOG_ALPHA = 0.30` / `EXPLORED_FLOOR_FOG_ALPHA = 0.50`），在记忆迷雾中仍保持鲜明墙地层次。
2. **五层夜色色环分离与灰度几何可辨（绝非换皮滤镜）**：五层严格沿互不坍缩的夜色色环展开——**1F 深靛板岩夜庭 (`B >> G > R`) → 2F 黑曜石炭 / 冷灰风化石灰岩（低饱和银灰矿石） → 3F 焦褐玄武古铜 (`R > G > B`) → 4F 幽碧湿板岩暗渠 (`G > B >> R`) → 5F 唯一暮紫玄石钟廊 (`B > R >> G`)**，全部 10 组楼层配对均通过欧氏 RGB 分离度自动化守卫（实测最小值：`wallCap = 25.32 >= 22`、`floorBase = 12.37 >= 12`、`wallRimColor = 23.26 >= 20`、`wallFace = 14.56 >= 14`）；同时每一层均拥有独立的**砖缝拓扑、全 5 层房间×走廊双态 `corridorAxis` 铺装、廊室接口雕石门槛（石槛，带不透明衬底与 2×2 前向室域守卫）、Round 6.0 2F–5F 专属楼层耦合地标石座（`drawFloorCoupledSealPedestal`）、墙帽双变体阴刻浮雕与风化纹样**——即使剥离全部色彩转为 1-bit 灰度图，玩家依然可在 1 秒内区分所处层域。
3. **提灯暖琥珀恒定锚点**：跨所有 5 层，灯盏壁龛火芯恒定保留暖琥珀语义（`#E2A44F` / `#F2C57C`，已探迷雾暗态 `#A97434`），而灯座石雕随楼层石材材质协同换色，保证「安全光源 / 路径锚点」的直觉永不混乱。
4. **纯表现零耦合**：全部楼层主题与表面绘制集中在 [`src/render/floorThemes.ts`](../src/render/floorThemes.ts)、[`src/render/emblems.ts`](../src/render/emblems.ts) 与 [`src/render/tiles.ts`](../src/render/tiles.ts)，仅使用 `hashVisualSeed` / `hashGridSeed` / `createVisualRng` 确定性视觉哈希与标量 Mulberry32 状态，并在模块初始化阶段通过 `registerAlphaTableHexes` 预注册全部 2F–5F 色板与小地图 Hex，绝不触碰模拟 RNG 或玩法状态。

---

## 2. 五层地牢主题详解与四向首领大殿（`1F–5F`）

### 2.1 1F · 残灯外庭（Outer Lantern Courtyard · `courtyard`）

- **空间意象**：雨后微湿的古庭外院，月光漫洒在切角八边深靛青石铺地与石缘排水步石道上，凹拱青铜灯龛女墙下残灯尚存睡烬微火，是提灯行者踏入夜墟的第一重门槛。
- **实机视觉参考**：[`docs/screens/world-f1-courtyard.png`](./screens/world-f1-courtyard.png)（`16787` 实机 `c154b08` · `seed=20270906`）
- **锁定色板（100% 沿用 `src/render/palette.ts` `PALETTE` 基准，零偏移；暗场表面最高 `L = 0.01636`，即 `<= 0.0164`，`wallCap` `L = 0.04312`）**：
  - `abyssBg`: `#0B0F1A` (`PALETTE.bgAbyss`, `L = 0.00487`) · `abyssGlint`: `#1F2B44` (`PALETTE.inkMid`)
  - `floorBase`: `#12192B` (`PALETTE.bgIndigo`, `L = 0.00998`) · `floorWash`: `#192238` (`PALETTE.bgPanel`, `L = 0.01636`)
  - `wallFace`: `#192238` (`PALETTE.bgPanel`, `L = 0.01636`) · `wallCap`: `#2B3A5C` (`PALETTE.inkWash`, `L = 0.04312`)
  - `wallShadowInk`: `#0E1422` (`PALETTE.inkDeep`) · `wallTrimSubtle`: `#324264` (`PALETTE.borderSubtle`) · `wallTrimStrong`: `#657BA8` (`PALETTE.borderStrong`) · `wallRimColor`: `#8F9EB8` (`PALETTE.textMuted`)
  - `accentDark`: `#234E52` (`PALETTE.jadeDark`) · `accentMid`: `#3C7E7B` (`PALETTE.jadeMid`) · `accentBright`: `#7AD4C8` (`PALETTE.jadeBright`) · `crackInk`: `#0B0F1A` (`PALETTE.bgAbyss`)
  - `lanternCorePrimary / Bright / Muted`: `#E2A44F` / `#F2C57C` / `#A97434`
- **程序化地形语法（`flagstone` — Round 5.9 视觉升级，房间/走廊双态 `corridorAxis`）**：
  - **房间地表 (`corridorAxis === 'none'`)**：**深靛板岩切角八边庭院铺地（chamfered octagonal courtyard paving slabs，`ch = max(pad + 0.01, 0.235 * size)`）**。底层先铺四角凹陷楔石砂浆垫（`crackInk@0.42`），其上压叠抬升态八边青石主砖（3 档 `floorWash` 洗色 + 约 `24%` 瓦片微浸 `wallCap@0.14`，合成亮度 `L = 0.013 < L(floorWash)`）；左上切角肩部勾勒双层月光斜棱（`wallTrimSubtle@0.54` + `wallTrimStrong@0.34`），约 `44%` 房砖（`size >= 16`）内嵌静谧二次八边细框线；四角偏移 **`±0.42`**（`0.08` 与 `0.92`，菱半径 `lozR = 0.048`，与 `ch = 0.235` 切角缝严格零碰撞）嵌刻**凹陷菱形角嵌（约 `36%` 翠玉暗苔 / `64%` 石青刻块）**；约 **`26.6%` 稀疏棋盘奇偶门控房间格（`((gridX + gridY) & 1) === 0`，`SEED_PREFIX_COURTYARD_PLINTH` 独立哈希零平砖漂移、零正交紧邻、`<12px`/`<16px` LOD 门控）** 嵌入**双变体庭院地砖锚点**——**变体 A 下凹八角灯座石盘（`灯座石盘`，四向凹槽 + 暗古铜微环 + Round 5.9 左上蚀古铜台沿微嵌与 4 枚内铜耳 `lanternCoreMuted@0.07`）** 与 **变体 B 阴刻庭心矩砖（`庭心矩砖`，切角内方铭板 + 四角石钉 + Round 5.9 右下蚀古铜内嵌棱与卯榫细线 `lanternCoreMuted@0.07`）**；单层与叠层合成亮度严格保持 **`L <= 0.022`**（实测 `floorWash + lanternCoreMuted@0.07` `L = 0.02142`），全 9 项核心前景在 Normal + Machado P/D/T 下对比度严格 **`>= 4.537:1`**；约 `22%` 瓦片带分叉细裂纹，约 `26%` 切角砖缝滋生暗翠玉苔点。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'`)**：由 `resolveTileCorridorAxis` 自动切换为**3 变体石缘排水步石引道（`SEED_PREFIX_COURTYARD_CORRIDOR`，`gutterW = 0.14 * size`、`curbLine = 0.15 / 0.85`、`walkSpan = 0.68 * size`）**——含错位石缘缝、排水口、翠玉苔簇、风化裂纹与入口石槛避让；**Round 5.9** 在 `size >= 12` 下新增**蚀古铜排水槽风化刻度（weathered courtyard lantern-gutter patina ticks）**——暗槽底刻（`crackInk@0.48`）叠覆克制蚀古铜细棱（`lanternCoreMuted@0.07`），严格避让 `(0.14, 0.86)` 廊室石槛区、全部石缘接缝、排水孔、青苔与 V2 楔心砖，维持单/叠层 `L <= 0.022` 与 Normal + Machado P/D/T **`>= 4.537:1`**（且 1F 走廊 `rgba` 预算 `<= 24`）。
  - **墙体（`drawCarvedRuinWall` — Round 5.5E / 5.9 凹拱灯龛女墙）**：南侧 `32%` 高度砖砌立面 + 顶部 `68%` 高度女墙石帽（带顶额线 `browY = 0.15 * capH` 与双斜棱石块缝）；约 **`62%`** 墙帽阴刻双变体女墙浮雕——`variant 0` 为左右女墙壁柱夹中央切角八边凹龛，**`variant 1`（`drawCourtyardWallCapNicheRelief`，Round 5.9 强化）为凹拱青铜灯龛女墙浮雕**：深色拱形凹龛底槽配内拱月光受光棱（`wallTrimStrong@0.30`）、**古铜灯盏底座（`lanternCoreMuted@0.34`）**与独立无粘连的**睡烬微火菱芯（`lanternCorePrimary@0.26`）**；`size >= 16` 时向南墙立面垂落双道竖向落水柱槽（pilaster drop-flutes），墙缝苔点约 `14%`。
- **夜墟生态（对齐 `src/data/species.ts` 84 兽 & `src/data/encounters.ts` 150 组遭遇）**：
  - 初夜常规栖息（8 组常规 / 16 种夜兽）：**苔蚀兽**、**烛烬兽**、**碑印兽**、**檐鸣兽**、**盐蚀兽**、**竹鸣兽**、**松烬兽**、**墨印兽**、**埙鸣兽**、**简印兽**、**泉烬兽**、**淤蚀兽**、**漏鸣兽**、**链烬兽**、**漆印兽**、**铜蚀兽**。
  - 外庭巡卫精锐（3 组）：**锈门巡卫（锈蚀兽 + 烛烬兽）**、**裂钟巡廊（钟鸣兽 + 简印兽）**、**金铭卫廊（铭印兽 + 漆印兽）**。
- **实时氛围叠层 — 庭灯流萤与炉烬微光（`drawCourtyardLanternMotesOverlay` · Pass 2c · Commit 152）**：
  - 仅在 **1F** 激活（2F–5F 零绘制、零 `save/clip`），按 `MAX_COURTYARD_MOTE_EMITTERS = 8` 上限优先采集可见可行走灯源/地标格（`hasLantern` / `sanctuary` / `relic` / `vault` / `entrance`）及玩家当前可见可行走格（整数格去重 + 屏外 `1.4 * tileSize` 预裁剪），每发射点驱动 `3` 枚相位交错的缓升摇曳流萤与微烬（周期 `COURTYARD_MOTE_PERIOD_SEC = 4.2s`，`maxDrift = 0.44 * tileSize`）。
  - 严格裁剪于 `visibleWalkableCells`（绝不渗入墙体、已探迷雾或未探暗区）；外晕使用 `PALETTE.amberPrimary`（`#E2A44F`，焦标峰值 `0.115` / 玩家格 `0.088`，叠于 1F `floorWash` 实测合成 `L = 0.03136 <= 0.032`）、内烬核使用 `PALETTE.amberBright`（`#F2C57C`，`3.2x` 内核缩放），全链路通过 `readSafeGlobalAlpha`/`writeSafeGlobalAlpha` 调制，实现 **`0` 静态缓存重绘、`0` `WITH_ALPHA_CACHE` 抖动、`0` 逐帧堆分配**。
- **专属层规则 — 残灯照径（`standard_lantern`）**：
  - 基础视野半径锁定标准 **`7` 格**，走廊转角与室口布设常明暖琥珀壁灯，配合庭灯流萤实时氛围，提供清晰的 FOV 遮蔽边界、遗物坛/憩息灯台识别与绕行回环教学。

---

### 2.2 2F · 残碑回廊（Broken Stele Cloister · `cloister`）

- **空间意象**：雾气沉郁的黑曜石炭断碑长廊，风化冷灰石灰岩旧碑被重铺作漫长回廊地坪与贯通雕石引道，碑面阴刻残字、青苔残碑碑首与锯齿断碑裂痕在霜白银灰石理与淡霜石藓间清晰可辨。
- **实机视觉参考**：[`docs/screens/world-f2-cloister.png`](./screens/world-f2-cloister.png)（`16787` 实机 `c154b08` · `seed=20270906`）
- **锁定色板（黑曜石炭 / 风化冷灰石灰岩 × 淡霜青苔，与 1F 深靛、4F 幽碧彻底分离；暗场表面最高 `L = 0.01732`，不可行走 `wallCap` 保持 1F 同级 2.5D 阶跃 `L = 0.04357`）**：
  - `abyssBg`: `#060709` (`L = 0.00210`) · `abyssGlint`: `#2A2C30`（用于单瓦片 `drawHiddenTile`）
  - `floorBase`: `#111112` (`L = 0.00564`) · `floorWash`: `#1B1D20` (`L = 0.01216`)
  - `wallFace`: `#212427` (`L = 0.01732`) · `wallCap`: `#393B3F` (`L = 0.04357`)
  - `wallShadowInk`: `#0B0C0E` · `wallTrimSubtle`: `#4A4F56` · `wallTrimStrong`: `#858E99`（Round 5.8 提亮墙帽棱线对比度，`CR(wallTrimStrong, wallCap) = 3.38:1`，CVD `>= 3.36:1`） · `wallRimColor`: `#BCC3CA`
  - `accentDark`: `#2C423B` · `accentMid`: `#587A6D` · `accentBright`: `#8CB5A4` · `crackInk`: `#0A0B0C`
  - `lanternCorePrimary / Bright / Muted`: `#E2A44F` / `#F2C57C` / `#A97434`（暖琥珀灯火与冷银灰碑石形成极强冷暖反差，2F–5F 石雕灯龛采用抬升态 `wallCap` 着色以与深色南墙立面拉开清晰立体轮廓）
- **程序化地形语法（`stele_slab` — Round 5.8 / Round 6.0 视觉升级，房间/走廊双态 `corridorAxis`）**：
  - **房间地表 (`corridorAxis === 'none'`)**：**黑曜石炭风化断碑三阶狭长石板（3-course elongated fractured stele gallery flagstones）**，Round 6.0 将洗色阶差提亮至 `STELE_ROOM_WASH_ALPHAS = [0, 0.56, 0.98]`（严格 `<= L(floorWash)`）并补强 `<16px` LOD 门控内嵌碑槽框、银灰斜棱（`wallTrimSubtle@52%`）与深砖缝（`crackInk@76%`），并在横向长缝与竖向断碑分缝双通道叠加风化石灰高光唇边（`wallTrimStrong@16%`）；约 **`25%` 稀疏奇偶门控房间格（`SEED_PREFIX_STELE_PLAQUE` 独立哈希零平砖漂移、零正交紧邻）** 嵌入**下凹残碑铭板锚点**（**变体 A 竖立缺口碑首 `碑首` + 变体 B 斜裂断碑残片**），`size >= 12` 补强**青苔角缝与凹槽镶边刻线**（`accentDark@0.16` + `accentMid@0.08`，叠层 `L = 0.02163 <= 0.022`，最差 Machado CVD `4.543:1 >= 4.5:1`）；四角叠加不跨竖缝的碑座刻槽，约 `56%` 瓦片阴刻横额眉线与 `2–3` 道竖向残碑碑铭刻痕，约 `46%` 呈折线节理裂隙，约 `38%` 簇生三层冷霜青苔；`tileSize >= 24` 特殊房地标加配 2F 专属缺口碑石台座（`drawFloorCoupledSealPedestal`）。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'`)**：由 `resolveTileCorridorAxis` 自动切换为**3 变体贯通雕石回廊引道（`SEED_PREFIX_STELE_CORRIDOR`，`runnerSpan = 0.66 * size`，错位接缝、双道凹槽护轨、风化裂纹与入口石槛避让）**——中段贯通**锯齿状横向断碑裂面多边形（jagged transverse broken-stele cleavage polygons）**，断碑两半严格沿同一锯齿折线分色并叠加石灰受光唇、淡铜绿矿脉与黑曜石深裂口；`size >= 12` 沿下凹石缘缝嵌入**青苔灰缝风化刻度（celadon-lichen mortar patina ticks，`accentDark@0.20` + `accentMid@0.06`）**，叠层严格控制在 `L = 0.02126 <= 0.022`（最差 Machado CVD `4.566:1 >= 4.5:1`），完整避让 `(0.14, 0.86)` 廊室石槛区并维持 2F 走廊 `rgba <= 24`。
  - **墙体与冷银青碑雾暗角（Round 5.8 青苔残碑碑首浮雕 + `[WORLD-VIS-2F]` 冷银青雾帷）**：约 **`58%`** 墙帽阴刻双变体石碑浮雕——`variant 0` 为**竖列残碑铭文格（方框内三列长短竖刻）**，**`variant 1`（`drawSteleCloisterWallCapPedimentRelief`）为「残碑青苔碑首」（Carved Celadon-Lichen Broken-Stele Pediment）**：深色拱形碑首凹底（`wallShadowInk@0.42`）+ 阶梯碑耳与青苔润色（`accentDark@0.38`）+ 阴刻横眉青苔冠带（`accentMid@0.34`）+ 左耳微亮青苔反光棱（`accentBright@0.28`）+ 右上碑肩斜裂缺口（`crackInk@0.52`）；砖缝苔藓覆率 `22%`；视口采用 2F 专属**冷银青碑雾暗角帷幕（cold silver-jade mist vignette veil）**：`innerR = 0.30`、`0.46: accentMid@0.12`（`#587A6D`）、`0.66: accentDark@0.22`（`#2C423B`）、`0.84: abyssBg@0.38`、`1.0: abyssBg@0.62`（全部预注册至一级 `PALETTE_ALPHA_TABLES`，0 `WITH_ALPHA_CACHE` 抖动，合成亮度 `L <= 0.0206`），与「碑雾蔽目」规则呼应。
- **夜墟生态（对齐 `src/data/species.ts` 84 兽 & `src/data/encounters.ts` 150 组遭遇）**：
  - 回廊常规游弋（44 组常规 / 覆盖 38 种夜兽，含初夜延伸与回廊核心编队）：代表夜兽涵盖**锈蚀兽**、**井鸣兽**、**玉印兽**、**朱印兽**、**龛烬兽**、**磷烬兽**、**棘蚀兽**、**弦鸣兽**、**冢蚀兽**、**鉴印兽**、**钟鸣兽**、**灶烬兽**、**烟蚀兽**、**鼓鸣兽**、**铭印兽**、**铸烬兽**、**笙鸣兽**、**霜印兽**等。
  - 回廊司印精锐（3 组）：**古篆司印（篆印兽 + 井鸣兽）**、**古笙清音（笙鸣兽 + 铸烬兽）**、**寒霜镇碑（霜印兽 + 弦鸣兽）**，强化刻印族与幽鸣族压迫感。
- **专属层规则 — 碑雾蔽目与交互式三态「残碑引雾灯」（`stele_mist` + `SteleBrazierNode`）**：
  - **基础碑雾**：玩家基础视野半径缩减至 **`5` 格**（较 1F `-2`，受提灯类遗物修正后仍限幅于 **`3..10` 格**），配合 `preferElongatedRooms = true` 与 `2–4` 条额外回环营造低能见度侦察压迫感。
  - **交互式三态「残碑引雾灯」（`unlit` / `lit` / `spent`）**：每层确定性部署 `1–3` 盏（`STELE_BRAZIER_MAX_COUNT = 3`，零额外 RNG）可踩踏点燃的石刻引雾灯，经 **`3 -> 2 -> 1` 可避免缺陷降级**彻底消除 0 风险白给灯、堵门灯与贴脸偷袭灯；玩家踏上 `'unlit'` 灯座即点燃（`igniteSteleBrazier`），在 **`STELE_BRAZIER_DURATION_TURNS = 6` 回合**内以 **`STELE_BRAZIER_LIGHT_RADIUS = 6` 格**对称阴影投射并入可见/已探视野（协同基础 `5` 格碑雾视野向外破雾，且严密遮蔽未揭露暗室内部，同时照亮主侧裂墙），并惊动曼哈顿距离 **`<= 7`（`STELE_BRAZIER_ALERT_RADIUS = 7`）且避障 BFS `<= 11` 格**内的未解闲置巡兽，但严格跳过 `manhattan <= 1` 紧邻敌格以保留 **1 回合盲角预警**；期满转为 `'spent'` 熄灭态（详见 **§5.2**）。

---

### 2.3 3F · 镇碑古庭（Warden's Seal Court · `seal_court` · 中层首领层）

- **空间意象**：沉重庄严的古印礼仪中庭，焦褐玄武古石与节制沉铜方印交错铺陈，3 变体古铜仪式引道贯通诸室，是考验队伍成型度的第一道镇守关隘。
- **实机视觉参考**：[`docs/screens/world-f3-seal-court.png`](./screens/world-f3-seal-court.png)（`16787` 实机 `c154b08` · `seed=20270906`）
- **锁定色板（焦褐玄武岩 / 古庙铜石 `R > G > B` × 暖羊皮锡廊边 × 古铜细点缀，彻底脱离 5F 紫调；暗场表面最高 `L = 0.01707`，`wallCap` `L = 0.04277`）**：
  - `abyssBg`: `#0E0906` (`L = 0.00302`) · `abyssGlint`: `#37291E`
  - `floorBase`: `#180F08` (`L = 0.00553`) · `floorWash`: `#251911` (`L = 0.01129`)
  - `wallFace`: `#2D2117` (`L = 0.01707`) · `wallCap`: `#48372A` (`L = 0.04277`)
  - `wallShadowInk`: `#120C08` · `wallTrimSubtle`: `#5B4635` · `wallTrimStrong`: `#A89072`（低饱和风化古铜石沿，绝不与高饱和暖琥珀灯火 `#E2A44F` 抢焦） · `wallRimColor`: `#C8B59B`（暖调羊皮锡灰石边，保持暖琥珀高饱和焦色 `<= 10%` 面积原则）
  - `accentDark`: `#4D3722` · `accentMid`: `#94785A` · `accentBright`: `#E2A44F` (`PALETTE.amberPrimary`) · `crackInk`: `#0F0A07`
- **程序化地形语法（`seal_grid` — Round 5.7 仪式引道升级）**：
  - **房间地表 (`corridorAxis === 'none'`)**：沉稳大气的**双框古铜同心方印地砖（concentric square seal-grid）**——外砖缝、同心内凹方印框与玄武石内斜棱配合棋盘式微幅明暗韵律；风化古铜四角折角嵌线仅出现在 `(gridX + gridY) % 2 === 0` 的棋盘格仪式砖上，约 `30%` 瓦片中央带方形铜铆点。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'` · Round 5.7)**：由 `SEED_PREFIX_SEAL_COURT_CORRIDOR` 确定性驱动**3 变体古铜礼仪引道（ceremonial bronze-seal processional causeway，`size >= 16` 全三态、`<16px` 优雅回落 Variant 0，且全量随机掷骰先于 LOD 分支以保证零跨尺寸漂移）**——左右贯通下凹侧渠夹中央礼道：**Variant 0（~38%）** 错位双块仪式玄武石板 + 内嵌古铜角括；**Variant 1（~34%）** 三阶切石座引道 + 内敛凿面肩棱；**Variant 2（~28%）** 下凹缺角古铜印铭领框 + 四角铜刻 + 中央方印铆钉；非连续装饰统一避让廊室石槛带。
  - **墙体**：墙帽阴刻**内外重框双印章或缺角十字礼印**，配合风化古铜石沿高光（`#A89072`）与暖羊皮锡廊边线（`#C8B59B`）。
- **专属首领布局规范**：四向仪式镇守大殿（`ceremonial_axis`，`>= 9×7`，零 RNG **5 原型**对称列柱 + 双侧整备厢房 + 首领殿外墙 `maxRun <= 1` 防擦墙缺口保护，详见 **§2.6**）。
- **夜墟生态**：
  - 常驻巡逻（54 组常规 / 覆盖 48 种夜兽）：代表夜兽涵盖**龛烬兽**、**磬鸣兽**、**玉印兽**、**汐鸣兽**、**棘蚀兽**、**朱印兽**、**冢蚀兽**、**笙鸣兽**、**鉴印兽**、**铸烬兽**、**鼓鸣兽**、**炬鸣兽**、**烟蚀兽**、**锈蚀兽**、**霜印兽**、**瘴蚀兽**、**烙印兽**等；
  - 精锐（6 组）：**双碑残响（篆印兽 + 磬鸣兽）**、**赤烙瘴影（烙印兽 + 瘴蚀兽）**、**寒霜炽炬（霜印兽 + 炬鸣兽）**、**龙窑暗汐（窑烬兽 + 汐鸣兽）**、**柏印沸釜（柏印兽 + 釜烬兽）**、**焦坛墨潭（坛烬兽 + 潭蚀兽）**。
  - **镇坛首领（三选一）**：**渊蚀守坛（渊蚀兽 + 锈蚀兽）**、**古窑残主（窑烬兽 + 朱印兽）**、**赤瘴荆坛（瘴蚀兽 + 棘蚀兽）**。
- **专属层规则 — 镇印巡灯（`patrol_lantern` · 双灯互异选路与全路径暗室隔离）**：
  - `1–2` 盏确定性古铜**巡灯**（`createPatrolLanterns`）沿可玩连通分量内的闭合房/廊往返环路每回合前进 **`1` 格**，完整规避穿越**首领大殿、出生室**（杜绝 Turn-0 提前照亮/惊动首领）及**全部未揭露暗室**（`buildUnrevealedSecretChamberMask` 覆盖 fallback 与 `rooms >= 2` 全部寻路与光照路径），双灯按互异格覆盖率最大化选路并半周期错相，以真实对称阴影投射实时照亮周围 **`3` 格半径**（详见 **§5.3**）。

---

### 2.4 4F · 蚀渊暗渠（Corroding Abyss Aqueduct · `aqueduct`）

- **空间意象**：沉于古庭地脉之下的湿冷暗渠排水道，宽幅幽碧湿板岩间稀疏嵌布内凹铁栅明渠与水闸阀锚点，铜绿苔水顺 3 变体暗渠水槽与石槛悄然渗流。
- **实机视觉参考**：[`docs/screens/world-f4-aqueduct.png`](./screens/world-f4-aqueduct.png)（`16787` 实机 `c154b08` · `seed=20270906`）
- **锁定色板（氧化铜绿湿板岩 × 铜绿蚀液；暗场表面最高 `L = 0.01803`，`wallCap` `L = 0.04398`）**：
  - `abyssBg`: `#030A09` (`L = 0.00256`) · `abyssGlint`: `#17302E`
  - `floorBase`: `#061615` (`L = 0.00667`) · `floorWash`: `#0F2220` (`L = 0.01350`)
  - `wallFace`: `#132827` (`L = 0.01803`) · `wallCap`: `#1F413C` (`L = 0.04398`)
  - `wallShadowInk`: `#051110` · `wallTrimSubtle`: `#2A4F4A` · `wallTrimStrong`: `#599789`（`CR(wallTrimStrong, wallCap) = 3.31:1`，CVD `>= 3.25:1`） · `wallRimColor`: `#86BFA8`
  - `accentDark`: `#1F4B43` · `accentMid`: `#3C7E7B` (`PALETTE.jadeMid`) · `accentBright`: `#8AC7A4` (`PALETTE.clanCorrode`) · `crackInk`: `#020908`
- **程序化地形语法（`aqueduct_grate`）**：
  - **房间地表 (`corridorAxis === 'none'`)**：**宽幅氧化铜绿湿板岩大石砖混铺稀疏铁栅明渠与水闸阀锚点**——约 **`66%`** 瓦片为沉稳宽幅湿板岩大砖（外框砖缝 + 错位大砖缝、湿润洗色与缝间铜绿湿渍 `deltaL <= 0.022`）；约 **`34%`** 奇偶门控格（`((gridX + gridY) & 1) === 0` 杜绝正交相邻条纹噪点）内嵌**三栅铁格排水明渠框**（四角铆钉居中避让蚀潮折角且 `<24px` 优雅 LOD 省略）或稀疏**水闸阀地砖锚点（`SEED_PREFIX_AQUEDUCT_VALVE`）**；`tileSize >= 24` 特殊房地标加配纯石质青石泄水台座（`drawFloorCoupledSealPedestal`，零蚀液色混杂）。
  - **走廊地表 (`corridorAxis === 'horizontal' | 'vertical'`)**：由 `SEED_PREFIX_AQUEDUCT_CORRIDOR` 驱动**3 变体暗渠水槽走廊**（石缘渗水孔、中槽铁栅水道、湿渍风化与廊室石槛清晰避让）。
  - **墙体**：墙帽阴刻 **`3–4` 道平行竖向滴水导流槽（drip-fluted conduit grooves）**或**拱形水闸浮雕**，墙砖缝隙苔渍率 `22%`。
- **夜墟生态**：
  - 深渠常规强敌（41 组常规 / 覆盖 35 种夜兽，含 `炉烬兽` / `敕印兽` 首次登场）：代表夜兽涵盖**炉烬兽**、**磷烬兽**、**敕印兽**、**棘蚀兽**、**汐鸣兽**、**弦鸣兽**、**龛烬兽**、**瘴蚀兽**、**汞蚀兽**、**鉴印兽**、**钟鸣兽**、**烽烬兽**、**墟蚀兽**、**烟蚀兽**、**槐烬兽**、**铭印兽**、**玉印兽**、**鼓鸣兽**等；
  - 精锐（6 组）：**玉敕双印（敕印兽 + 玉印兽）**、**赤烙水鉴（烙印兽 + 鉴印兽）**、**残墟战鼓（墟蚀兽 + 鼓鸣兽）**、**枯槐古钟（槐烬兽 + 钟鸣兽）**、**朽瘤孤盏（瘤蚀兽 + 盏烬兽）**、**铜凿寒钹（凿印兽 + 钹鸣兽）**；且结构原型保底 `1` 处走廊咽喉普通遭遇（`40%` 概率追加第 `2` 处）。
- **专属层规则 — 蚀潮漫阶（`corrode_tide` · 融通岸线与干燥连通守卫）**：
  - 固定 **`4` 回合确定性三态潮汐周期**（`0,1 -> calm`、`2 -> warning`、`3 -> surge`）；`surge` 期相邻可见受淹格融合成**连续外岸线（fused contiguous outer shorelines）**，抑制内部共享接缝、精确缝合 **L / T / + 凹肘拐角**、在廊室石槛两侧执行**对称闭合**，并叠加脉动 **Layer 1b 蚀液底光**（`accentMid@0.02..0.06` 叠于 `0.20`，全前景维持 **WCAG AA `>= 4.54:1 >= 4.5:1`**）；拓扑层强制守卫走廊连续受淹 **`<= 2` 格**、保留 **`>= 50%`** 干燥战术回环、每室保留 **`>= 60%`** 干燥步道及**全干燥暗室门槛与暗室格**（详见 **§5.4**）。

---

### 2.5 5F · 幽鸣钟廊（Resonant Bell Gallery · `bell_gallery` · 终局首领层）

- **空间意象**：幽夜废墟最深处的巨钟回音长廊，唯一暮紫玄石地面嵌满三层同心声纹弧线，脚步轻响亦在穹顶间层层荡开。
- **实机视觉参考**：[`docs/screens/world-f5-bell-gallery.png`](./screens/world-f5-bell-gallery.png)（`16787` 实机 `c154b08` · `seed=20270906`）
- **锁定色板（唯一暮紫玄曜石 × 残烬铜 / 幽鸣月蓝声纹；暗场表面最高 `L = 0.01665`，`wallCap` `L = 0.04266`）**：
  - `abyssBg`: `#0B0812` (`L = 0.00288`) · `abyssGlint`: `#332546`
  - `floorBase`: `#130D1F` (`L = 0.00525`) · `floorWash`: `#20172D` (`L = 0.01109`)
  - `wallFace`: `#281E38` (`L = 0.01665`) · `wallCap`: `#433358` (`L = 0.04266`)
  - `wallShadowInk`: `#0E0A16` · `wallTrimSubtle`: `#4E3B63` · `wallTrimStrong`: `#9C80BB` · `wallRimColor`: `#C2B0D6`
  - `accentDark`: `#4B2F4A` · `accentMid`: `#7A5B8F` · `accentBright`: `#8CB4EC` (`PALETTE.clanEcho`，辅以 `PALETTE.clanEmber` `#E68C67` 残烬微脉) · `crackInk`: `#0C0813`
- **程序化地形语法（`bell_arc`）**：
  - **地表**：按 `(gridX + gridY) & 1` 奇偶交错拼合的双对角**三层同心四分之一圆共鸣声弧嵌石（interlocking concentric quarter-arc inlays）**，按共享圆心网格顶点 `(vx, vy)` 确定性哈希分配主声盘 / 次声槽 / 静默留白三阶顶点与紫晶 / 幽鸣月蓝（`#8CB4EC`）/ 残烬铜（`#E68C67`）三脉辉线，确保跨四瓦片接缝完全连续；走廊切换为交错声学挡板、外侧铜绿微裂与中轴共鸣环（严格避让廊室石槛）。
  - **墙体**：墙帽阴刻**拱肋钟穹弧线与中央垂悬钟舌（vaulted bell-arch dome & clapper）**或**双磬柱浮雕**，配淡紫银廊边线（`#C2B0D6`）与 5F 专属暮紫边缘暗角。
- **专属终局布局规范**：四向双翼共鸣钟殿（`twin_wing_gallery`，`>= 10×7`，零 RNG **3 / 6 原型**对称列柱 + 双翼整备厢房 + 首领殿外墙 `maxRun <= 1` 防擦墙缺口保护，详见 **§2.6**）。
- **夜墟生态**：
  - 终局高阶巡逻（25 组常规 / 覆盖 23 种夜兽，含高阶双稀有编队，终局层不可逃跑）：代表夜兽涵盖**窑烬兽**、**棘蚀兽**、**磬鸣兽**、**笙鸣兽**、**炉烬兽**、**玉印兽**、**汞蚀兽**、**烽烬兽**、**烙印兽**、**汐鸣兽**、**墟蚀兽**、**炬鸣兽**、**槐烬兽**、**霜印兽**、**敕印兽**、**渊蚀兽**等。
  - **终局镇守首领（由 5F 精锐主将晋升锁梯，2 组）**：**双瘴渊殿（瘴蚀兽 + 渊蚀兽）**、**镇殿金炉（炉烬兽 + 敕印兽）**。
- **实时氛围叠层 — 幽鸣声学驻波与谐波回声环（`drawBellGalleryResonanceOverlay` · Pass 2c · `[WORLD-VIS-5F]`）**：
  - 仅在 **5F** 激活（1F–4F 零绘制），按 `MAX_BELL_RESONANCE_EMITTERS = 6` 上限采集可见可行走声学焦标格（`boss` / `exit` / `altar`，峰值透明度 `0.15`）及玩家所在可见可行走格（峰值 `0.11`），以 `BELL_RESONANCE_PERIOD_SEC = 3.6s` 双相交错向外扩散四向主驻波四分之一弧（`r ∈ [0.28, 1.55] * tileSize`）与对角次谐波回声环（`0.78 * r`、`0.55x` 透明度，使用 `accentBright` `#8CB4EC`）。
  - 严格裁剪于 `visibleWalkableCells`（绝不渗入墙体、已探迷雾或未探暗区）；叠于 5F `floorWash` 实测峰值合成 **`L = 0.03120 <= 0.032`**（全前景 `>= 4.70:1` WCAG 2.1 AA），实现 **`0` 静态缓存重绘、`0` `WITH_ALPHA_CACHE` 抖动、`0` 逐帧堆分配**。
- **专属层规则 — 钟鸣引惊（`bell_echo`）**：
  - 空腔声学共鸣令全层所有遭遇的警戒半径 **`+1`**（普通 `6 -> 7`、首领 `7 -> 8`）；`advanceEncounters` 在 `safeVisionRadius >= baseVisionRadius` 时启用扩展回声视线 `echoLosRadius = safeVisionRadius + aggroRadiusDelta`（首领在无遮挡 LOS 下可真实触发 **`8` 格远距警戒**）；同时生成期叠加 `initialEchoVisible`（Turn-0 回声视野）与 **`turn1SpawnStepEchoMasks`（Turn-1 出生室内单步移动回声安全掩码）**，在紧凑地图下也绝不出现玩家在出生室内走第 1 步即无预警惊动视野外首领的偷袭。

---

### 2.6 3F / 5F 四向仪式首领大殿规范（4-Cardinal Ceremonial Boss Halls）

在 `useFloorProfile = true` 且 `isBossFloor = true`（3F / 5F）时，[`src/sim/dungeon/generator.ts`](../src/sim/dungeon/generator.ts) 启用四向仪式大殿拓扑构建（并可由 `validateDungeonFloor(..., { requireBossHall: true })` 严格验收）：

1. **全四向方位锚定与外墙防擦破保护（`BossHallAnchorSide` & `maxRun <= 1` · Commit 97/101）**：
   - 当地图尺寸满足 `supportsNorthSouthBossHall`（`width >= minWidth + 14 && height >= minHeight + 12`，如标准 `44×28`）时，等概率在 **`north` / `south` / `west` / `east`** 四个方位锚定主殿；否则优雅回落至 `west` / `east` 双侧锚定。3F `ceremonial_axis` 规格 `9–11 × 7–8`，5F `twin_wing_gallery` 规格 `10–12 × 7–8`，主殿左右/肩侧附设 `prepRoomCount = 2` 间整备厢房并优先将 1 间指定为遗物坛（`shrine`）。
   - **首领殿外墙完整度守卫（`chooseBossSafeCorridorPoints` / `measureBossHallBorderImpact`）**：所有主干、整备、回环与修复走廊接入前均评估大殿外墙连续破口长度 `maxRun`；Commit 101 将阈值收紧至 **`maxRun <= 1`**（发现 `>= 2` 格连续擦墙缺口时自动翻转 L 弯或切入两折绕行 `collectTwoBendCorridorPoints`），彻底消除 3F/5F 首领殿外墙被走廊斜擦切开的视觉与战术破口，并禁止任何野生遭遇生成于首领大殿内。
2. **零 RNG 多原型对称列柱廊道（`placeBossHallSymmetricPillars` · Commit 99/101）**：
   - 基于大殿几何哈希 `archetypeHash`（`room.x / y / width / height`，**零额外 RNG**）在保证中央进深通道与全门口净空的前提下原子落位双重镜像对称列柱：
   - **3F `ceremonial_axis`（5 种对称原型）**：`archetypeHash % 3` 分派 `colonnade4`（内缩 4 柱）、`corner4`（四角 4 柱），以及 `archetype === 2` 按朝向与奇偶尺寸细分为 `corner4 + flankPair`（南北奇高 6 柱）、`colonnade4 + centerPair`（东西奇宽 6 柱）或 `nave4`（`width >= 10` 中厅深收 4 柱）；
   - **5F `twin_wing_gallery`（偶数尺寸 3 原型 / 奇数尺寸 6 原型）**：`archetypeHash % 3` 在 **`colonnade4`、`corner4`、`nave4`**（`width >= 10`）三类基础 4 柱布局间切换（`10×8` / `12×8` 等偶维稳定产出 **3 种** 4 柱布局），在南北奇高（`height >= 7 && height % 2 === 1`）或东西奇宽（`width >= 11 && width % 2 === 1`）时叠加沿进深轴平行的对称中轴陪柱 `sidePair` / `centerPair`，扩展为 **6 种** 4/6 柱恢宏钟廊；`validator.ts` 在 `requireBossHall` 下强制检查每根殿内石柱的水平与垂直双重镜像对称。
3. **三阶对侧出生点选择（Opposite-Side Spawn）**：
   - 锁死 `stairsRoom = bossHallRoom`，筛选非整备厢房按三阶优先级定位出生室：① 优先位于地图对半区的房间 → ② 次选跨大殿中心对侧房间 → ③ 兜底非整备室；再筛选 BFS 距离 `>= 80%` 最大值且优先低度室（`deg <= 2`），稳定实现跨越全图的对侧进军动线。
4. **仪式中轴首领落位与 Turn-1 出生步防偷袭（Ceremonial Boss Axis）**：
   - 根据 `bossHallAnchorSide` 确定玩家进深方向轴（`north/south` 为纵轴、`west/east` 为横轴），首领优先落位在石阶朝向进深一侧、`perpAbs === 0 && axisSigned === 2` 的仪式主轴正位（次选进深侧 `dist 1..3`），绝不占据石阶或立柱；同时叠加 `isTurn0SafeRoomTile`（`+1000` 罚分）与 5F 专属 `isTurn1SpawnStepSafeForBoss`（`+500` 罚分 / 次级安全排序），杜绝任何紧凑图下的 Turn-0 或 Turn-1 出生步回声首领突袭。

---

### 2.7 五层实机截图校验总览（`16787` Live Playtest）

以下 5 张基准实机截图在本地 `16787` 实机联调下按同一战役种子 **`seed=20270906`** 逐层采集，后续 Round 6.0 2F–5F 专属地标石座、`[WORLD-VIS-2F]` 高对比引雾灯与冷银青碑雾帷、`[WORLD-VIS-4F]` 融通蚀潮外岸线、`[WORLD-VIS-5F]` 幽鸣驻波及 Commit 152 1F 庭灯流萤均已在 `16787` 实机与自动化测试中持续验收（全程 **0 控制台报错、0 页面报错**）：

| 层数 | 主题层名 | 实机截图路径 | 核心肉眼验收要点（`c154b08` · `seed=20270906`） |
|---|---|---|---|
| **1F** | 残灯外庭 | [`docs/screens/world-f1-courtyard.png`](./screens/world-f1-courtyard.png) | 切角八边深靛庭砖 + 下凹灯座石盘/庭心矩砖古铜残琥珀微嵌 + 3 变体石缘步石走廊与石槛 + 凹拱青铜灯盏/睡烬女墙帽 + 暗室裂缝与遗物/宝库/血契地标 |
| **2F** | 残碑回廊 | [`docs/screens/world-f2-cloister.png`](./screens/world-f2-cloister.png) | 黑曜石炭断碑三阶石板 + 青苔残碑铭板锚点 + 3 变体雕石引道（锯齿断碑裂面/石槛/青苔缝刻） + 青苔残碑碑首浮雕墙帽 + 视野 5 碑雾暗角 |
| **3F** | 镇碑古庭 | [`docs/screens/world-f3-seal-court.png`](./screens/world-f3-seal-court.png) | 焦褐玄武双框古铜同心方印地砖 + 四柱宝库厅内悬空八角镇印巡灯（`巡灯×2`） + 3 变体古铜仪式引道与石槛 + 印章/缺角十字墙帽 + 暖棕主题小地图 |
| **4F** | 蚀渊暗渠 | [`docs/screens/world-f4-aqueduct.png`](./screens/world-f4-aqueduct.png) | 幽碧湿板岩大砖 + 稀疏三栅铁格排水渠/水闸阀锚点 + 3 变体暗渠水槽与石槛 + **可见区（`0.58`）与已探迷雾区（`0.50`）蚀潮刻线连贯且精准避让石槛与憩息灯台** + 滴槽/拱闸墙帽 |
| **5F** | 幽鸣钟廊 | [`docs/screens/world-f5-bell-gallery.png`](./screens/world-f5-bell-gallery.png) | 暮紫玄曜石三层同心声弧嵌石 + 交错声学挡板走廊与石槛 + 双钟拱/双磬柱墙帽 + 暮紫暗角与血契/宝库/憩息/机关地标 + 高对比暮紫主题小地图 |

---

## 3. 特殊房间、机关暗廊与 1-Bit 色盲安全地标矩阵

> 下表涵盖已实装与规划中的全部特殊房间/事件，以及 [`src/render/coords.ts`](../src/render/coords.ts) & [`src/render/emblems.ts`](../src/render/emblems.ts) 中的全量 **11 个活跃 `RoomMarker` 地标**；全部符号均遵守 [`docs/ART.md`](./ART.md) §3 四通道冗余编码规范，**1-bit 单色 9px–64px 一眼可辨**，绝不依赖红绿色差。

| 房间/事件类型 | 中文名 | 当前实装状态 | 核心风险-收益玩家抉择 | 正向收益 | 代价 / 风险 | 1-Bit 色盲安全地标语法（形态 + 配色锚点 + ASCII） |
|---|---|---|---|---|---|---|
| `sanctuary` | **憩息灯台** | **已实装**（`includeSanctuary`） | 战后休整时机：提前回血稳进或保留至高危首领前使用 | 恢复队伍状态 / 安全休整锚点 | 单次使用（`used: true`） | 完整圆环 + 实心四角星灯（`allyTeal` `#68C3B7` / 环 `jadeBright` · ASCII `'H'`） |
| `vault` | **藏器宝库** | **已实装**（`includeVault`） | 启封珍藏：慎启或破印夺珍并应对周围 `alertRadius = 9`（BFS `<= 13`）护库守卫警觉 | 高阶遗物多选一 / 稀有词条强化 | 触发外部护库守卫追击（`alertEncountersNear`） | **双室嵌锁方库印**：外方框 + 横扣梁 + 中央倒梯形铜锁心（`amberBright` `#F2C57C` · ASCII `'$'`） |
| `trap` | **机关暗廊** | **已实装**（Round 3A · `includeTraps`） | 路线取舍：沿保证连通的绕行路多走 `>= 4` 步，或硬闯/拆除机关捷径 | 显著缩短通往石阶/宝库的真实步数（`detourDist >= 4`） | 误踏触发机关效果（`spike_plate` / `ember_vent` / `corrode_snare`） | **对刺双楔陷坑印**：左右内向对刺三角齿 + 底部压力板水平线（`dangerCoral` `#E68D80` · ASCII `'^'`） |
| `altar` | **血契祭坛** | **已实装**（Round 3B · `includeAltar`） | 不可逆献祭：献出 `hpCostPct`（`15% / 20% / 25%`）气血换取定向强力契约增幅 | `charge_pact` / `vitality_pact` / `sight_pact` 强力增幅 | 扣减队伍气血（按契约锁定 `15/20/25%`） | **承盘残月祭坛印**：下方外扩梯形石座 + 上弦月弧盘 + 中心献祭菱滴（`weaknessViolet` `#B79AE8` · ASCII `'&'`） |
| `boss_sanctum` | **镇守大殿** | **已实装**（3F/5F 四向大殿 · `useFloorProfile`） | 先探两侧整备厢房补给再步入大殿，或沿主轴直取镇守首领 | 解锁下潜石阶 + 首领奖励（3F）/ 终局通关（5F） | 不可逃跑的镇守首领死战（石阶锁定直至首领解决） | **既有 `boss` 双角六边形祭坛印**（`dangerCoral` 外框 + `amberPrimary` 中心菱核 · ASCII `'X'`） |
| `elite` | **精锐试炼秘室** | **已实装**（Round 4A · `includeEliteTrial`） | 主动破封迎战高强度精锐试炼，或走保证连通的绕行侧路规避 | `rare_relic` / `high_bond_sigil` 高阶赏赐 | 不可撤退的高战损与充能消耗风险 | **双锋交戟冠印**：上方三齿试炼冠 + `amberBright` 冠心点 + 下方陡斜交错长戟与斧耳（`foeOchre` `#DF8466` · ASCII `'*'`） |
| `secret` | **可破墙暗室** | **已实装**（Round 4B · `includeSecretRoom`） | 观察墙顶宽暗槽与亮玉反光裂纹，主动撞墙破开 8-way 密封暗室 | `relic_cache` / `shrine_alcove` / `lore_vault` 隐藏珍藏 | 消耗探索步数与视野注意力 | **三段断拱暗门印 + 2.5D 墙顶裂缝印章**：Pass 2a 抬升于迷雾之上（`visible >= 4.5:1` / `explored >= 3.0:1`，`20..64px` 全内圈正净空 · ASCII `'?'`） |

> **既有基础地标对照（已实装于 `src/render/emblems.ts`）**：`entrance` 入口（平顶双柱 `Π` 石门 · `textPrimary`）、`encounter` 遭遇（向下尖折角 + 交叉双刃 · `foeOchre`）、`relic` 遗物坛（空心旋转方菱 + 中心实心圆 · `jadeBright` · ASCII `'!'`）、`sanctuary` 憩息灯台（完整圆环 + 四角星灯 · `allyTeal` · ASCII `'H'`）、`exit` 下潜石阶（拱门 + 三阶梯 · `amberBright` · ASCII `'>'`）。

### 3.1 11 个活跃 `RoomMarker` 1-Bit 规范与 `< 12px` 紧凑比例缩放（`emblems.ts`）

- **11/11 严格 1-Bit 互异**：[`tests/world-room-markers.test.ts`](../tests/world-room-markers.test.ts) 通过超采样单色像素光栅化（`<= 24px` 为 4×4 超采样，`32/64px` 为 2×2 超采样）证明全部 11 个活跃地标（`entrance` / `encounter` / `relic` / `sanctuary` / `exit` / `boss` / `vault` / `trap` / `altar` / `elite` / `secret`，外加空操作 `'none'` 共 12 态）在 **`9px–64px`**（`[9, 10, 11, 16, 24, 32, 64]`）全部尺寸下两两单色位图均严格互异（含两两 IoU/Hamming 分离度与内部负空间留白校验），描边与斜接端点精确收敛在边界盒内，且全部在 1F–5F `floorBase` / `floorWash` 上满足 Normal + Machado P/D/T CVD **`>= 4.5:1`** WCAG AA。
- **`< 12px` 小地图紧凑比例描边缩放与 Round 6.0 2F–5F 地标石座**：`resolveLineWidth(size, options)` 在 `size < 12` 时切换为 **`Math.max(1.0, size * 0.115)`**，并为 `exit` / `vault` / `trap` / `altar` / `elite` / `secret` 启用 `isCompact = size < 12` 专属负空间留白参数（`size >= 12` 维持 100% 逐比特一致）；在地牢视口 `tileSize >= 24`（`FLOOR_SEAL_PEDESTAL_MIN_TILE_SIZE = 24`）时，`drawFloorCoupledSealPedestal` 为 2F–5F 特殊房地标加配与楼层材质耦合的四态建筑石座（2F 缺口碑耳+青苔、3F 古铜角括+铆钉、4F 纯青石泄水耳、5F 紫银声弧翼+共鸣钉），且全部静态地面与墙面地标均于 **Pass 2a** 抬升至墙影与迷雾羽化之上绘制。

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
| 2F `abyssBg` | `#060709` | `0.00210` | **16.21** | **11.47** | **7.44** | **9.27** | **12.53** | **9.67** | **7.32** | **8.14** | **11.59** | **4.75** | **6.07** (6.16/6.01/6.09) | **11.32** |
| 2F `floorBase` | `#111112` | `0.00564` | **15.18** | **10.74** | **6.97** | **8.68** | **11.73** | **9.06** | **6.86** | **7.63** | **10.86** | **4.45** | **5.69** (5.77/5.63/5.70) | **10.60** |
| 2F `floorWash` | `#1B1D20` | `0.01216` | **13.59** | **9.61** | **6.23** | **7.77** | **10.50** | **8.11** | **6.14** | **6.83** | **9.72** | **3.98** | **5.09** (5.15/5.05/5.10) | **9.49** |
| 2F `wallFace` | `#212427` | `0.01732` | **12.55** | **8.88** | **5.76** | **7.17** | **9.70** | **7.49** | **5.67** | **6.30** | **8.97** | **3.68** | **4.70** (4.75/4.67/4.71) | **8.76** |
| 2F `wallCap`※ | `#393B3F` | `0.04357` | **9.03** | **6.39** | 4.14※ | **5.16** | **6.98** | **5.39** | 4.08※ | **4.53** | **6.45** | 2.65※ | **3.38** (3.42/3.36/3.39) | **6.30** |
| 3F `abyssBg` | `#0E0906` | `0.00302` | **15.93** | **11.27** | **7.31** | **9.11** | **12.31** | **9.50** | **7.20** | **8.00** | **11.39** | **4.67** | **6.50** (6.25/6.66/6.47) | **9.94** |
| 3F `floorBase` | `#180F08` | `0.00553` | **15.21** | **10.76** | **6.98** | **8.69** | **11.75** | **9.07** | **6.87** | **7.64** | **10.88** | **4.46** | **6.21** (6.00/6.34/6.18) | **9.49** |
| 3F `floorWash` | `#251911` | `0.01129` | **13.78** | **9.75** | **6.32** | **7.88** | **10.65** | **8.22** | **6.22** | **6.92** | **9.85** | **4.04** | **5.63** (5.48/5.72/5.60) | **8.60** |
| 3F `wallFace` | `#2D2117` | `0.01707` | **12.59** | **8.91** | **5.78** | **7.20** | **9.73** | **7.51** | **5.69** | **6.33** | **9.00** | **3.69** | **5.14** (5.02/5.21/5.12) | **7.86** |
| 3F `wallCap`※ | `#48372A` | `0.04277` | **9.10** | **6.44** | 4.18※ | **5.20** | **7.03** | **5.43** | 4.11※ | **4.57** | **6.51** | 2.67※ | **3.72** (3.68/3.74/3.71) | **5.68** |
| 4F `abyssBg` | `#030A09` | `0.00256` | **16.07** | **11.37** | **7.37** | **9.19** | **12.42** | **9.59** | **7.26** | **8.07** | **11.49** | **4.71** | **5.91** (6.24/5.68/5.90) | **9.54** |
| 4F `floorBase` | `#061615` | `0.00667` | **14.90** | **10.54** | **6.84** | **8.52** | **11.52** | **8.89** | **6.73** | **7.49** | **10.66** | **4.37** | **5.48** (5.75/5.30/5.47) | **8.85** |
| 4F `floorWash` | `#0F2220` | `0.01350` | **13.30** | **9.41** | **6.10** | **7.60** | **10.28** | **7.94** | **6.01** | **6.68** | **9.51** | **3.90** | **4.89** (5.10/4.75/4.88) | **7.90** |
| 4F `wallFace` | `#132827` | `0.01803` | **12.41** | **8.78** | **5.70** | **7.10** | **9.59** | **7.41** | **5.61** | **6.24** | **8.88** | **3.64** | **4.57** (4.74/4.44/4.56) | **7.37** |
| 4F `wallCap`※ | `#1F413C` | `0.04398` | **8.99** | **6.36** | 4.12※ | **5.14** | **6.94** | **5.36** | 4.06※ | **4.51** | **6.43** | 2.63※ | **3.31** (3.38/3.25/3.30) | **5.34** |
| 5F `abyssBg` | `#0B0812` | `0.00288` | **15.97** | **11.30** | **7.33** | **9.13** | **12.34** | **9.53** | **7.21** | **8.02** | **11.42** | **4.68** | **5.88** (5.83/5.93/5.96) | **9.90** |
| 5F `floorBase` | `#130D1F` | `0.00525` | **15.29** | **10.81** | **7.01** | **8.74** | **11.81** | **9.12** | **6.90** | **7.68** | **10.93** | **4.48** | **5.63** (5.57/5.68/5.70) | **9.48** |
| 5F `floorWash` | `#20172D` | `0.01109` | **13.82** | **9.78** | **6.34** | **7.90** | **10.68** | **8.25** | **6.24** | **6.95** | **9.89** | **4.05** | **5.09** (5.05/5.13/5.14) | **8.57** |
| 5F `wallFace` | `#281E38` | `0.01665` | **12.67** | **8.96** | **5.81** | **7.24** | **9.79** | **7.56** | **5.72** | **6.37** | **9.06** | **3.71** | **4.67** (4.62/4.70/4.70) | **7.86** |
| 5F `wallCap`※ | `#433358` | `0.04266` | **9.11** | **6.45** | 4.18※ | **5.21** | **7.04** | **5.44** | 4.12※ | **4.58** | **6.52** | 2.67※ | **3.36** (3.34/3.37/3.37) | **5.65** |

### 4.2 2.5D 立体阶跃、防提灯倒挂与 `explored` 视野层次实测表

| 楼层 | `wallFace` (`L`) | `wallCap` (`L`) | `CR(wallCap, floorBase)` | `CR(wallCap, wallFace)` | `explored` 墙30%/地50%（参考 50%/50%） | 提灯 1 格 `L(litWallCap)` vs `L(litFloorWash)` | `explored` 墙边线不透明度与有效对比度（30% 墙雾） |
|---|---|---|---:|---:|---:|---|---|
| 1F | `#192238` (`0.01636`) | `#2B3A5C` (`0.04312`) | **1.55:1** | **1.40:1** | **1.344:1** (`1.197:1`) | `0.0572` > `0.0481` | `0.88`（**4.26:1**，CVD min `4.25:1`） |
| 2F | `#212427` (`0.01732`) | `#393B3F` (`0.04357`) | **1.68:1** | **1.39:1** | **1.387:1** (`1.214:1`) | `0.0586` > `0.0412` | `0.56`（**3.56:1**，CVD min `3.55:1`） |
| 3F | `#2D2117` (`0.01707`) | `#48372A` (`0.04277`) | **1.67:1** | **1.38:1** | **1.385:1** (`1.221:1`) | `0.0581` > `0.0402` | `0.56`（**3.26:1**，CVD min `3.24:1`） |
| 4F | `#132827` (`0.01803`) | `#1F413C` (`0.04398`) | **1.66:1** | **1.38:1** | **1.384:1** (`1.213:1`) | `0.0583` > `0.0427` | `0.56`（**3.15:1**，CVD min `3.10:1`） |
| 5F | `#281E38` (`0.01665`) | `#433358` (`0.04266`) | **1.68:1** | **1.39:1** | **1.386:1** (`1.221:1`) | `0.0572` > `0.0387` | `0.56`（**3.25:1**，CVD min `3.24:1`） |

### 4.3 五层跨层色相分离度实测表（全部 10 组配对欧氏 RGB 距离）

| 楼层配对 | `wallCap` (`>= 22`) | `floorBase` (`>= 12`) | `wallRimColor` (`>= 20`) | `wallFace` (`>= 14`) |
|---|---:|---:|---:|---:|
| 1F vs 2F | **32.22** | **26.27** | **60.98** | **18.89** |
| 1F vs 3F | **57.88** | **36.89** | **67.96** | **38.60** |
| 1F vs 4F | **34.89** | **25.24** | **37.76** | **19.00** |
| 1F vs 5F | **25.32** | **17.00** | **61.85** | **15.52** |
| 2F vs 3F | **26.12** | **12.37** | **50.49** | **20.22** |
| 2F vs 4F | **26.85** | **12.45** | **63.94** | **14.56** |
| 2F vs 5F | **28.09** | **13.75** | **23.26** | **19.34** |
| 3F vs 4F | **45.88** | **23.28** | **68.01** | **31.32** |
| 3F vs 5F | **46.44** | **23.62** | **59.51** | **33.51** |
| 4F vs 5F | **47.71** | **18.71** | **77.08** | **28.81** |
| **全 10 组最小值** | **25.32** (`>= 22`) | **12.37** (`>= 12`) | **23.26** (`>= 20`) | **14.56** (`>= 14`) |

### 4.4 合规结论、不可行走 `wallCap` 原则与 2F–5F 小地图色板（`THEMED_MINIMAP_CELL_COLORS`）
- **全部 5 层的深渊底与可行走地表/墙立面（`abyssBg`, `floorBase`, `floorWash`, `wallFace`）**：相对亮度实测最高 `0.01803`（4F `wallFace`，全员满足 `L <= 0.022` 且 `L(wallFace) >= L(floorWash)`）；全量 9 项核心文字/语义 Token 正常视力最低对比度为 **`5.6082:1`**（4F `wallFace` vs `foeOchre`），在 Machado 2009 红/绿/蓝三类色盲（严重度 `1.0`）下最低仍达 **`4.7293:1`**（4F `wallFace` vs `foeOchre` 红盲），全面超越 **WCAG 2.1 AA (`>= 4.5:1`)**；`borderStrong` 与各层 `wallTrimStrong` 在正常视力下最低 **`3.64:1`**（4F `wallFace` vs `borderStrong`），全面超越 **WCAG 1.4.11 (`>= 3.0:1`)**。
- **※ 1F–5F 不可行走 `wallCap` (`L = 0.04266–0.04398`) 2.5D 阶跃统一原则**：
  - 1F 严格锁死既有 `PALETTE.inkWash`（`#2B3A5C`, `L = 0.04312`）基准值；2F–5F 不可行走凸起石墙顶帽（`#393B3F` / `#48372A` / `#1F413C` / `#433358`）统一落在 `L = 0.04266–0.04398` 亮度带（严格满足 `0.039 <= L <= 0.044`），且 2F–5F 墙帽高光 `wallTrimStrong`（`#858E99` / `#A89072` / `#599789` / `#9C80BB`）在 `wallCap` 上全面突破 **`>= 3.31:1`**（CVD `>= 3.25:1`，WCAG 1.4.11 达标）。
  - 在全部 5 层 `wallCap` 上，7 项核心文字与高危前景 Token（`textPrimary`、`textSecondary`、`amberPrimary`、`amberBright`、`allyTeal`、`dangerCoral`、`jadeBright`）正常视力均严格满足 **`>= 4.51:1`**（实测最低 `4.51:1`，4F `wallCap` vs `dangerCoral`，全员 AA），`textMuted` 与 `foeOchre` 满足 **`>= 4.06:1`**；廊道亮棱 `wallRimColor` 在 1F–5F `wallCap` 上正常与三类色盲达到 **`4.11:1`–`6.30:1`**，已探墙暗罩 `EXPLORED_WALL_FOG_ALPHA = 0.30` 下以 `0.88`（1F）/ `0.56`（2F–5F）不透明度仍稳守 **`3.15:1`–`4.26:1`** 正常 / **`3.10:1`–`4.25:1`** 色盲。
- **小地图层色同步（`getFloorMinimapPalette(floor)` & `THEMED_MINIMAP_CELL_COLORS`）**：
  - [`src/render/floorThemes.ts`](../src/render/floorThemes.ts) 导出零分配冻结结构 `FloorMinimapPalette`（1F 100% 映射既定 `PALETTE`；2F–5F 通过独立提亮的 `THEMED_MINIMAP_CELL_COLORS` 消除低像素小地图发糊，并在模块初始化阶段通过 **`registerAlphaTableHexes`** 预注册全部 2F–5F 主题与小地图 Hex 进入一级 `PALETTE_ALPHA_TABLES`，彻底旁路二级 `WITH_ALPHA_CACHE` LRU 抖动）：
    - **2F**：`floorExplored #1B1E22` · `floorVisible #25292E` · `wallExplored #393D43` · `wallVisible #4A4E56`
    - **3F**：`floorExplored #281D13` · `floorVisible #34261A` · `wallExplored #4C392B` · `wallVisible #5F4837`
    - **4F**：`floorExplored #0F2421` · `floorVisible #16302D` · `wallExplored #234440` · `wallVisible #2C544E`
    - **5F**：`floorExplored #231932` · `floorVisible #2F2242` · `wallExplored #46355E` · `wallVisible #594475`
  - **`wallRimExplored` 与 `floorLantern`**：`wallRimExplored = withAlpha(wallRimColor, floor === 1 ? 0.88 : 0.72)`（全部 5 层 Normal + Machado P/D/T `>= 3.16:1`，远超 WCAG 1.4.11 `>= 3.0:1`）；**`floorLantern = withAlpha(lanternCorePrimary, floor === 1 ? 0.09 : 0.14)`**（1F `0.09`、2F–5F `0.14`，确保全 5 层 Normal + Machado P/D/T 下严格保持 5 阶单调亮度 `L(bg) < L(floorExplored) < L(floorVisible) < L(wallExplored) < L(wallVisible)` 与提灯地砖极性一致，1F `CR(wV,fV) = 1.40:1`，2F–5F `1.66–1.76:1`）。

---

## 5. 渲染与 Z-Order 管线、动态层规则引擎及 60 FPS 零分配架构（`themes.ts` + `tiles.ts`）

全 5 层动态机关与实时氛围实行**纯模拟引擎（[`src/sim/dungeon/themes.ts`](../src/sim/dungeon/themes.ts)）与纯表现渲染通道（[`src/render/tiles.ts`](../src/render/tiles.ts)）严格解耦**，全程维持零静态缓存重建、零逐帧堆分配、零 `WITH_ALPHA_CACHE` 抖动与全链路异常安全（由 [`tests/dungeon-themes.test.ts`](../tests/dungeon-themes.test.ts)、[`tests/dungeon-2f-stele-braziers.test.ts`](../tests/dungeon-2f-stele-braziers.test.ts)、[`tests/world-floor-themes.test.ts`](../tests/world-floor-themes.test.ts)、[`tests/world-audit-73-static-floor-seal-zorder.test.ts`](../tests/world-audit-73-static-floor-seal-zorder.test.ts) 与各层专项测试自动化守卫）。

### 5.1 完整渲染与 Z-Order 管线（Pass 1 → Pass 5）

| 阶段 | 执行位置 | 绘制内容与 Z-Order 不变式 | 缓存与性能契约 |
|---|---|---|---|
| **Pass 1** | `renderStaticTilesToContext`（离屏 `StaticDungeonCache`） | 静态地形铺装（`1F–5F` 房间/走廊双态）+ 分化已探迷雾暗罩（墙 `0.30` / 地 `0.50`）+ **已探地面壁灯**（带地标格锁定紧凑角锚 `(0.905, 0.095)`，无地标格 `(0.84, 0.17)`） | 全部静态与动态地标均延迟至 Pass 2 之后；隐藏格共享底层 `abyssBg` |
| **Pass 2** | `renderStaticTilesToContext`（离屏 `StaticDungeonCache`） | 墙地廊边亮棱（`wallRimColor`）、墙体投射阴影、**2 阶迷雾羽化**（`abyssFeather 0.34` / `twilightFeather 0.28` / `mistFeather 0.14`）与**廊室雕石门槛（石槛）**（已探 `DOORWAY_THRESHOLD_EXPLORED_ALPHA = 0.62`） | `CORRIDOR_DEPTH_KEY_CACHES` 按 `(floor, tsKey)` 分域零分配 |
| **Static Pass 2a** | `renderStaticTilesToContext`（离屏 `StaticDungeonCache`） | **地面静态地标**（`1F–5F` 干燥可见静态地标 + **全部已探地面地标**含已探 `exit`/`boss` @ `0.78` alpha，含 Round 6.0 `2F–5F` 专属石座）+ **静态墙面地标**（可见/已探暗室裂墙等），**严格抬升至 Pass 2 墙影与迷雾羽化之上** | 瓦片内零冗余每格 `clip`；`deferFloorSeal` 杜绝与 Pass 1 重复合成 |
| **Dynamic Pass 2a** | `drawDungeonViewport`（静态缓存 blit 之后） | **4F 蚀潮漫阶**（已探静态渠槽刻线 + 可见 `calm`/`warning`/`surge` 融通外岸线/凹肘/Layer 1b 底光）+ **受淹可见格静态地面地标即时单次补绘**（`SCRATCH_FLOODED_VISIBLE_CELLS` 跨三态单次合成） | **`0` 静态缓存重绘**；墙体与 `hidden` 恒 `0` 绘制 |
| **Dynamic Pass 2b** | `drawDungeonViewport` | 当前可见格上的**动态脉动地面地标**（`exit`/`boss`）、**动态可见灯盏壁龛**（`drawLanternSconce`）与**动态可见墙面地标**（`drawWallRoomSeal`） | 连续呼吸透明度全由 `writeSafeGlobalAlpha` 调制，零 `withAlpha` 抖动 |
| **Dynamic Pass 2c** | `drawDungeonViewport` | 按固定顺序绘出全层实时物体与氛围：① **3F 古铜巡灯** → ② **2F 残碑引雾灯**（`explored` / `visible` 分离裁剪）→ ③ **5F 幽鸣声学驻波** → ④ **1F 庭灯流萤微烬** | 全部严格裁剪于可见（或已探）可行走地砖，**`0` 静态重绘、`0` 逐帧堆分配** |
| **Pass 3** | `drawDungeonViewport` | 暖琥珀提灯氛围光池（`drawLightPoolsForClip`）：聚合静态壁灯 + 玩家提灯 + 3F 巡灯 + 2F 已燃引雾灯；可行走地砖 **`1.0x`**、可见墙帽节制 **`0.34x`** 掠光防明暗倒挂 | 视口外扩裁剪保证屏外 1 格光源平滑扫光 |
| **Pass 4** | `drawDungeonViewport` | 按楼层隔离的夜色视口暗角（`drawViewportVignette`）：1F/3F/4F `abyssBg` 暗角、**2F 冷银青碑雾暗角帷幕**、**5F 暮紫回廊框景** | 独立离屏 `cachedViewportVignette` 绑定 `{ width, height, floor }` |
| **Pass 5** | `drawDungeonViewport` | 玩家提灯行者令牌（`drawPlayerToken`；支持 `options.skipPlayerToken = true` 交由场景顶层 Pass C 统一合成） | `saveDepth === 0` 异常安全恢复 |

### 5.2 2F「残碑引雾灯」（`steleBraziers`）

- **纯模拟引擎（`src/sim/dungeon/themes.ts`，全量桶导出自 `src/sim/dungeon/index.ts`）**：
  - 导出契约与锁定常量：`SteleBrazierState = 'unlit' | 'lit' | 'spent'`、`SteleBrazierNode`（`{ id, pos, roomId, state, turnsRemaining, lightRadius, alertRadius }`）、`IgniteSteleBrazierResult`、`STELE_BRAZIER_MAX_COUNT = 3`、`STELE_BRAZIER_LIGHT_RADIUS = 6`、`STELE_BRAZIER_DURATION_TURNS = 6`、`STELE_BRAZIER_ALERT_RADIUS = 7`、`createSteleBraziers(floor)`、`igniteSteleBrazier(floor, braziers, pos)`、`advanceSteleBraziers(braziers)`、`applySteleBrazierVisibility(floor, braziers)`。
  - **可避免缺陷 `3 -> 2 -> 1` 确定性降级选址（`hasPreventableSteleBrazierFlaw` / `reducesPreventableSteleBrazierFlaw` / `selectBestSteleBrazierSubset`）**：零额外 RNG、房间顺序置换无关；先在非出生室候选集中寻找间距 `>= 7`（`STELE_BRAZIER_MIN_TRIPLE_SEPARATION = 7`）的三灯子集（`n <= 24` 精确组合搜索，且 `count === 1` 跨全量 `n >= 1` 精确 O(n) 扫查）；只要存在更少灯数能严格消除**0 风险白给灯（无任何可惊动巡兽）、堵门灯或贴脸偷袭灯（`manhattan < 2`）**且不恶化更高优先级缺陷，即按 **`3 -> 2 -> 1`** 自动降级，杜绝无博弈白给与进门突袭，并降低特殊 POI 房（憩息/宝库/祭坛/精锐）占用。
  - **点燃博弈与 1 回合盲角预警**：踏上 `'unlit'` 灯座调用 `igniteSteleBrazier`，切换为 `'lit'`（`turnsRemaining = 6`），唤醒曼哈顿距离 `<= 7` 且避障 BFS `<= 11`（`radius + 4`）内的未解闲置巡兽，同时**显式跳过 `manhattan(encPos, playerPos) <= 1`** 保留 1 回合盲角预警（与宝库 `alertEncountersNear` 完全一致）；`applySteleBrazierVisibility` 叠加每盏有效亮灯的 `6` 格对称阴影投射并严格通过 `buildUnrevealedSecretChamberMask` 屏蔽未揭露暗室内部（主侧裂墙正常显露）；每步经 `advanceSteleBraziers` 倒计时归零转为 `'spent'`。
- **渲染通道（`src/render/tiles.ts` Pass 2c & Pass 3 · `[WORLD-VIS-2F]`）**：
  - `DungeonRenderView.steleBraziers?: readonly SteleBrazierRenderItem[]` 不进入静态签名（`unlit -> lit -> spent` 全程 **`0` 次静态重绘**）；`collectRenderSteleBraziers` 将网格边界判定收敛于 `if (useGridLookup)` 内，完整支持非规则/非网格视图渲染，并将失效/过期 `'lit'` 统一归一化为 `'spent'` 以保证 Pass 2c 与 Pass 3 100% 一致。
  - **三态高对比度程序化灯体（`drawSteleBrazierBeacon`）**：
    - **`'unlit'`**：16 顶点阶梯风化碑座采用高对比 **`#BCC3CA`（`wallRimColor`）外框**（2F `floorWash` 可见 **`9.49:1`** / 已探 **`5.04:1`**）、霜玉肩角刻线、深石火盆 + 冰玉弧唇 + 放大态**冰玉休眠晶核（`accentBright`）与月白引火微点**；
    - **`'lit'`**：双弯角碑托托起脉动暖琥珀焰芯（`lanternCorePrimary`/`lanternCoreBright` + 羊皮白火星核）与温润破雾环晕，并在 Pass 3 投射暖琥珀光池（地 `1.0x` / 墙帽 `0.34x`）；已探记忆态以静态 `#E2A44F` 余烬呈现（实测 **`4.26:1 >= 3.0:1`**）；
    - **`'spent'`**：低矮暗冷熄灭石盆 + **3 段断续风化 `#858E99`（`wallTrimStrong`）残框**（可见 **`5.09:1`** / 已探 **`3.07:1`**，双态达标 WCAG 1.4.11）+ 凹陷冷灰环与余烬裂痕。

### 5.3 3F「镇印巡灯」（`patrolLanterns`）

- **纯模拟引擎（`src/sim/dungeon/themes.ts`）**：
  - 导出契约：`PatrolLanternNode`（`{ id, route, routeIndex, lightRadius }`）、`createPatrolLanterns(floor)`、`advancePatrolLanterns(lanterns, steps = 1)`、`getPatrolLanternPosition(lantern)`、`applyPatrolLanternVisibility(floor, lanterns)`。
  - **首领殿/出生室避让、双灯互异选路与全路径暗室隔离**：在 `playerPos` 所在可玩连通分量内按与 `rooms` 数组顺序无关的确定性排序构建 `avoidBossAndSpawnMask`（次级回退 `avoidBossOnlyMask`），并用 `buildUnrevealedSecretChamberMask(floor)` 覆盖 `findFallbackWalkableRoute`、`findRoomWalkableAnchor` 及 **`rooms >= 2` 全部主副灯选路路径**，彻底杜绝巡灯穿入首领大殿、出生室或任何未揭露暗室；存在至少 2 间未用非出生室时生成第 2 盏巡灯，优先最大化互异格覆盖率并半周期错相（每步曼哈顿距离恒为 `1`），非 3F 返回空数组。
  - **真实阴影投射隔离（LOS Isolation）**：`applyPatrolLanternVisibility` 先重算干净玩家 `computeVisible`，再对每盏巡灯调用对称阴影投射 `computeVisible(..., pos, lantern.lightRadius)`（`lightRadius = 3`）并联合 `unrevealedSecretMask` 过滤后并入 `visible`/`explored`，严格保持 `visible ⊆ explored` 且永不隔墙透视或泄漏未揭露暗室内部。
- **渲染通道（`src/render/tiles.ts` Pass 2c & Pass 3）**：
  - `DungeonRenderView.patrolLanterns?: readonly PatrolLanternRenderItem[]` 独立于静态缓存（**`0` 次离屏重绘**）；复用模块级池 `SCRATCH_PATROL_LANTERN_POOL` / `SCRATCH_VISIBLE_PATROL_LANTERNS`；O(1) 网格查表（带 `!useGridLookup` 回退）校验 `cell.fog === 'visible' && cell.walkable`；Pass 2c 灯体按 `beaconCullMargin = 0.6 * tileSize` 预裁剪并绘出悬空起伏的八角古铜礼灯，Pass 3 外扩 `tileSize * (clampedRadius * 0.72 + 1)` 保证屏外 1 格巡灯平滑投射暖琥珀光池（地 `1.0x` / 墙帽 `0.34x`）。

### 5.4 4F「蚀潮漫阶」（`corrodeTide`）

- **纯模拟引擎（`src/sim/dungeon/themes.ts`，全量桶导出自 `src/sim/dungeon/index.ts`）**：
  - 导出契约：`CorrodeTidePhase = 'calm' | 'warning' | 'surge'`、`CorrodeTideTileState`（`{ period, turn, phase, floodedMask }`）、`computeCorrodeTidePhase(turn, period = 4)`（`0,1 -> calm`、`2 -> warning`、`3 -> surge`）、`buildCorrodeTideMask(floor)`、`evaluateCorrodeTide(floor, turn, existingMask?)`、`advanceCorrodeTide(prev, nextTurn)`（原样复用 `prev.floodedMask` 防止中局掩码突变，无变化时按引用返回 `prev`）、`isTileUnderCorrodeTide(state, x, y, width)`。
  - **`buildCorrodeTideMask` 干燥连通与公平硬守卫**：
    1. **全 POI 与全干燥暗室保护**：永久保护 `spawn` 室安全格、墙体、`stairs_down`、`stairsPos`、全部未解 `idle` 遭遇、遗物坛、憩息灯台、藏器宝库、血契祭坛、精锐试炼格、全部激活陷阱，以及**全部暗室奖励格、裂墙门槛（`crackedWallPos`）与暗室内部瓦片**（确保暗室门槛恒干燥）。
    2. **双图连通、精锐侧绕与 `>= 50%` 干燥战术回环**：逐格试淹同步校验 `G \ flooded`、`G \ (activeTraps ∪ flooded)` 及（存在精锐室时）单/多精锐排除干燥图的 4-邻域连通性；以精确 O(W×H) 拓扑计数器 `countDryTacticalLoops` 强制凡基础回环 `base >= 2` 均各自保留 **`>= max(1, floor(base / 2))`（`>= 50%`）** 条干燥 / 无陷阱侧翼回环。
    3. **走廊连淹 `<= 2` 格**：4-连通被淹走廊段严格 **`<= 2` 格**（`MAX_CORRIDOR_FLOOD_RUN = 2`），且走廊淹水格绝不与房砖淹水格正交相邻。
    4. **四模式房间排水渠与 `>= 60%` 干燥高台**：对 `rw >= 4 && rh >= 4` 房间按坐标/尺寸哈希确定性分配 4 种内缩单格排水形态（竖向中渠 / 横向中渠 / 偏置护岸侧渠 / 对角双池），每室严格维持 `roomMinDry = ceil(walkableInRoom * 0.6)`（**`>= 60%`** 干燥无陷阱步道）。
- **渲染通道（`src/render/tiles.ts` Dynamic Pass 2a · `[WORLD-VIS-4F]` 融通连续岸线与 Layer 1b 底光）**：
  - `DungeonRenderView.corrodeTide?: CorrodeTideRenderState` 独立于静态缓存（**`0` 次静态重绘**），严格裁剪于 `visibleWalkableCells` 与 `exploredWalkableCells`（10 参独立调用复用 `SCRATCH_STANDALONE_TIDE_CELLS_VIEW` 完整支持石槛查表）。
  - **严格单调视觉阶跃 `'explored' < 'calm' < 'warning' < 'surge'`**：
    - **`'explored'`**：静态外角 L 排水刻线（`accentBright@0.50`，零动画，50% 暗罩 4F `floorWash` 实测 Normal `3.25:1` / CVD 最低 `3.18:1 >= 3.0:1`）。
    - **`'calm'`**：外缘 `inset = tileSize * 0.08` 清晰四角 L 刻线（`accentBright@0.58`，精确退让石槛带与室标区）。
    - **`'warning'`**：脉动警戒底晕（`accentMid`, `0.07..0.12`）+ 断续四角 L 折角（`accentBright`, `0.60..0.80`，无闭合外框，且通过 `traceCorrodeTideCornerTicks` 夹紧在 `>= 0.41 * tileSize` 室标净空之外）。
    - **`'surge'`（融通连续液渠 + 脉动 Layer 1b 底光）**：
      - **Layer 1 + Layer 1b**：满格蚀液底晕（`accentMid@0.20`）叠覆脉动**次表层液光（Layer 1b：`accentMid`, `0.02..0.06`，实测峰值合成 `L = 0.03402`，全部 `9` 项核心前景含 `PALETTE.foeOchre` 最低仍达 **`4.54:1 >= 4.5:1` WCAG 2.1 AA**，零 `WITH_ALPHA_CACHE` 抖动）。
      - **Layer 2 融通连续外岸线（`resolveConnectedVisibleFloodedMask` + `traceCorrodeTideSurgeRim`）**：相邻可见受淹格自动融合为连续发光液渠——**抑制内部共享边**、精确**缝合 L / T / + 凹肘内拐角**、孤立受淹格保持完整闭合边框；遇到廊室门槛时在门槛**两侧执行对称解耦闭合**（`extW/extE/extN/extS` 前置计算，杜绝 4 向石槛漏闭或单侧开口），且在带地标格与 `<28px` 紧凑尺寸下通过分段岸线与角楔回退保持与地标零重叠。
      - **Layer 3**：限幅水平循环波纹（避让地标与 `<16px` 过密瓦片）。
  - **受淹可见格静态地标单次补绘**：Static Pass 2a 跳过 `activeCorrodeTideMask[idx] === true` 的可见静态地标，由 Dynamic Pass 2a 在蚀潮绘制完毕后跨 `calm`/`warning`/`surge` 全三态立即单次补绘 `drawFloorRoomSeal`（零 2x 重复合成、零静态重绘）。

### 5.5 1F「庭灯流萤」与 5F「幽鸣驻波」（Pass 2c 实时氛围叠层）

| 叠层与入口函数 | 激活层 | 发射源与上限 | 实时几何与色彩语义 | 亮度与性能硬守卫 |
|---|---|---|---|---|
| **1F 庭灯流萤微烬**<br>`drawCourtyardLanternMotesOverlay` | 仅 `1F`（`2F–5F` 0 绘制） | 可见可行走 `hasLantern` / `sanctuary` / `relic` / `vault` / `entrance` + 玩家格；上限 `8` 发射点 × `3` 微烬 | `4.2s` 缓升摇曳周期（`maxDrift = 0.44 * tileSize`）；外晕 `PALETTE.amberPrimary`（`#E2A44F`，`0.115` / 玩家 `0.088`）+ 内核 `PALETTE.amberBright`（`#F2C57C`，`3.2x`） | 严格裁剪于 `visibleWalkableCells`；实测合成 `L = 0.03136 <= 0.032`；`0` 静态重绘、`0` 堆分配、`0` `withAlpha` 抖动 |
| **5F 幽鸣声学驻波**<br>`drawBellGalleryResonanceOverlay` | 仅 `5F`（`1F–4F` 0 绘制） | 可见可行走 `boss` / `exit` / `altar` + 玩家格；上限 `6` 发射点 × 双相交错波 | `3.6s` 周期；四向主驻波四分之一弧（`r ∈ [0.28, 1.55] * tileSize`）+ 对角次谐波回声环（`0.78 * r`、`0.55x`）；`accentBright`（`#8CB4EC`，焦标 `0.15` / 玩家 `0.11`） | 严格裁剪于 `visibleWalkableCells`；实测合成 `L = 0.03120 <= 0.032`（全前景 `>= 4.70:1` AA）；`0` 静态重绘、`0` 堆分配、`0` `withAlpha` 抖动 |

### 5.6 静态缓存、分像素 DPR 守卫、`globalAlpha` 全链路加固与零分配铁律

[`src/render/tiles.ts`](../src/render/tiles.ts) 强制遵守以下六条 60 FPS 渲染不变式：
1. **静态缓存层号绑定与离屏熔断器**：`StaticDungeonCache` 显式持有归一化后的 `floor: FloorNumber` 与 `corrodeTideMask: readonly boolean[] | null`（`DungeonStaticSignature` 显式持有 `floor: FloorNumber`，受淹掩码经 `deferSeal` 位混入 `h1`/`h2` 哈希）；切层自动跳过增量补丁并全量重绘；内置离屏创建/绘制失败熔断与画布回收（`releaseTileFloorCache` / `disposeTileCaches`），方向预判滚动位移与单遍融合脏区补丁消除逐帧全图重绘。
2. **分像素 DPR `Math.ceil` 离屏缓冲守卫（`[R98-2]`）**：静态缓存（`candidateW = Math.max(1, Math.ceil(width + candidatePad * 2))`）与视口暗角缓存（`backingW = Math.max(1, Math.ceil(width))`、`backingH = Math.max(1, Math.ceil(height))`）一律向上取整，彻底根除分像素 DPR 视口（如 `0.4px` 或 `1279.6px`）下的零尺寸画布 `InvalidStateError` 与每帧 `canvas.width` 重置抖动。
3. **全链路 `readSafeGlobalAlpha` / `writeSafeGlobalAlpha` 与异常安全恢复（`[WORLD-AUD-5.5]` / `[WORLD-AUD-5.5B]`）**：`tiles.ts` 与 `floorThemes.ts` 双文件彻底清零裸 `ctx.globalAlpha` 读写（`tiles.ts` 所有透明度读写均经 `readSafeGlobalAlpha` 非有限/抛出回退 `1` 夹紧 `[0, 1]` 与 `writeSafeGlobalAlpha` 静默兼容只读/抛出测试桩封装，并在每处 `try/finally` 中无条件恢复 `baseAlpha` 与 `ctx.restore()`；`floorThemes.ts` 全程零 `globalAlpha` 访问），确保极端桩环境与中途抛错下 **`saveDepth === 0`** 且零透明度泄漏。
4. **4-Bit `Uint16Array` 细胞状态打包**：`StaticDungeonCache.prevCellStates` / `nextCellStates` 采用每格 2 字节 `Uint16Array` 就地双缓冲交换——`bit 0` (`walkable`)、`bits 2..1` (`fog`)、**`bits 6..3`（4-bit `marker` 编码 `0..11`，兜底 `15`）**、`bit 7` (`hasLantern`)、`bit 8` (`present`)；以 `CELL_STATE_NEIGHBOR_MASK = 0x107` 精准覆盖 Pass 1 走廊轴向与 Pass 2 正交邻格失效，将 `hasLantern` 变更隔离在单格。
5. **视口暗角按层隔离与已探壁灯紧凑角锚**：`cachedViewportVignette` 绑定 `{ width, height, floor }`——1F/3F/4F 采用 `abyssBg` 暗角（`innerR = 0.36`），**2F 采用冷银青碑雾暗角帷幕（`innerR = 0.30`、`0.46: accentMid@0.12`、`0.66: accentDark@0.22`、`0.84: abyssBg@0.38`、`1.0: abyssBg@0.62`）**，5F 采用暮紫框景（`innerR = 0.34`、`0.64: wallFace@0.14`）；Pass 1 已探地面壁灯在带地标格锁定紧凑角锚 `(0.905, 0.095)` 置于已探暗罩之下，避免与 Pass 2a 抬升地标冲突。
6. **零 `WITH_ALPHA_CACHE` 抖动与稳态零堆分配**：模块初始化阶段由 `registerAlphaTableHexes` 预注册全部 2F–5F 主题与小地图 Hex 进入一级 `PALETTE_ALPHA_TABLES`；一切随 `timeSec` 连续动画的透明度一律通过 `writeSafeGlobalAlpha` 调制，并复用全部模块级 `SCRATCH_*` 缓冲与预冻结常量表，实现全稳态 **`0` 离屏重绘、`0` 热路径堆分配、`0` 二级缓存抖动**。

---

## 6. 可选特殊房间、机关暗廊与纯模拟 API 契约（`src/sim/dungeon/**`）

> **零 RNG 漂移总纲**：[`DungeonConfig`](../src/sim/dungeon/types.ts) 中所有扩展开关——`useFloorProfile`、`includeSanctuary`、`includeVault`、`includeAltar`、`includeEliteTrial`、`includeTraps`、`includeSecretRoom`——均**默认关闭（`false` / `undefined`）**。开启任意可选房间与机关组合均在主骨架、遭遇与初始 FOV 定型之后执行**零额外 `rng` 调用**的纯确定性编排，保证默认模式输出与既有全量测试基线 **100% 字节一致（Zero-Diff）**；且全部数据结构严格可 JSON 序列化（无 `Map`/`Set`/类实例）。

### 6.1 `includeSanctuary`（憩息灯台 · Step 8）

- **开关与产物**：`config.includeSanctuary === true` 时在 `floor.sanctuaries` 输出 `readonly SanctuaryNode[]`（`{ id, pos, used }`）；`floorIndex < 2` 返回 `[]`，`>= 2F` 生成 1 座 `sanctuary_f${floorIndex}_0`。
- **无遭遇普通房优先与 Boss Hall 避让**：严格在非 `spawn` 房间中按分层优先级选址——① **无遭遇的 `normal` 房中心且距全部未解遭遇 `manhattan >= 3`** → ② `normal` 房中心 `manhattan >= 3` → ③ 无遭遇 `normal` 房中心 `manhattan >= 2` → ④ `normal` 房中心 `manhattan >= 2` → ⑤ 扫描 `normal` 房内距遭遇 `[3, 2]` 的空闲格（优先无遭遇房）→ ⑥ 其余 `normal` 房中心 / 任意空闲格；**只要存在可用 `normal` 房，绝不落入 3F/5F 首领大殿（`stairs`）或其他功能室**，且多候选室中心时取距玩家中位曼哈顿距离以提供中段休整节奏。
- **跨步保护、多房 `stairsRooms` 排除与纯推进**：落位后立即标记 `occupied`，后续 Step 9 宝库守卫搬迁严禁入驻灯台房或 `manhattan < 3` 范围，Step 10 机关严禁紧邻灯台房门口或 `manhattan < 2`；[`validator.ts`](../src/sim/dungeon/validator.ts) 在多房图（`rooms.length >= 2`）严格拒绝落入 `stairsRooms`（含首领大殿）的憩息灯台（与血契祭坛、精锐试炼及机关暗廊完全对齐）；`movePlayer` 踏上返回 `outcome: 'sanctuary', sanctuaryId`，由 `markSanctuaryUsed(floor, sanctuaryId)` 幂等标记已用。

### 6.2 `includeVault`（藏器宝库 · Step 9）

- **开关与产物**：`config.includeVault === true` 时将 1 间最优 `normal` 房升级为 `room.kind = 'vault'`，输出 `floor.vaults` 中的 `VaultNode`（`{ id: vault_f${floorIndex}_0, pos, opened: false, alertRadius: 9 }`），ASCII 渲染符号 **`'$'`**。
- **可侧翼绕行评分优先级**：候选 `normal` 房按严格优先级排序：避开憩息灯台房 → **优先物理门口数 `countRoomDoorways >= 2` 的可侧翼绕行房间** → 非 `spawn` 邻室 → 已有外部近卫 → 较低门口度 → 非首领大殿邻室 → 室心空闲 → 距出生更远。
- **外部护库守卫重定位、避障可守卫性与紧凑图回滚**：
  - 判定外部近卫与 `alertEncountersNear` / `advanceEncounters` 避障掩码（`buildActiveStaticPoiMask`）完全对齐：宝库室外、非首领未解 `idle` 遭遇满足 **`manhattan <= 9` 且避障有效步距 `computeEffectiveExternalGuardWalkDist <= 13`**（`VAULT_ALERT_RADIUS(9) + VAULT_ALERT_WALK_SLACK(4)`），且 `advanceEncounters` 追击牵引半径提升至 `12`（顺序无关静态步距牵引上限 `16`）；`validator.ts` 验证 Turn-0 宝库可守卫性并将 `requireTrapSafeVaultGuard` 默认对齐至 `requireBossHall`；
  - 若尚无外部近卫，零新增/零删除地挑选 1 只既有非首领遭遇（严禁抽调唯一遗物坛守卫、保底 4F 走廊咽喉、不触碰首领/出生室/石阶室守卫），优先落于宝库外多门可侧翼格（绝不堵死单门特殊房）；紧凑图启用 `evaluateCompactVaultInteriorGuardability`（上限 `MAX_VAULT_ALERT_RADIUS = 64`）在提交前预检避障可守卫性，无法保底时干净回滚；分层图另有 **Tier 4.55 零偷袭守卫兜底**，确保在 **零旧版漂移、零额外 RNG、零 Turn-1 突袭** 下稳定守卫宝库。
- **纯推进 API 与 1 回合盲角预警**：`movePlayer` 踏上未启封宝库返回 `outcome: 'vault', vaultId`；`markVaultOpened(floor, vaultId)` 幂等启封；`alertEncountersNear(floor, origin, radius, options?: AlertEncountersOptions)`（默认 `includeBoss = false`、`maxWalkDistance = radius + 4` 防止穿墙拉怪，可传 `Infinity` 关闭 BFS 门控）通过 `snapshotIntegerPointInBounds` 单次快照坐标并**显式跳过距 `playerPos` 曼哈顿 `<= 1` 的闲置遭遇**（与 2F 引雾灯完全对齐），保证启封宝库绝不触发零预警同回合突袭，而由 `advanceEncounters` Pass 2 完整给出 1 回合盲角预警。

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
  - 零额外 RNG 将 1 间严格非关键路径（`G \ eliteRoom` 仍保持全部其他房间与关键目标连通）的侧室升级为 `room.kind = 'elite'`，输出 `floor.eliteTrials` 中的 `EliteTrialNode`（`{ id, pos, kind: 'iron_gauntlet' | 'ember_crucible' | 'echo_duel', rewardKind: 'rare_relic' | 'high_bond_sigil', resolved }`），ASCII 符号 `'*'`。
  - Step 9 四档 `postVaultOptionalScore`（含外部守卫存在时 `optScore < 3` 无条件升档重定位）与 Step 9.5 血契祭坛协同礼让唯一严格可选侧室 `O`，将全功能标准图非匮乏层精锐试炼落位率稳定推至 **`>= 99%`**；Step 10 机关、4F 蚀潮与 `validator.ts` 全链路保障单精锐/多精锐与陷阱+精锐联合安全绕行。
  - 移动交互：`movePlayer` 踏上返回 `outcome: 'elite_trial', eliteTrialId`，由 `markEliteTrialResolved(floor, eliteTrialId)` 幂等标记已解。
- **可破墙暗室（`includeSecretRoom`, Step 9.7）**：
  - 零额外 RNG 在 Step 10 机关落位后，从联合安全可达图 `G \ (activeTraps ∪ eliteRooms)` 中确定性雕凿 1 间 **8-way 实墙完全密封**（彻底杜绝 Albert Ford 对角 FOV 首回合泄漏）的隐藏暗室，输出 `floor.secretRooms` 中的 `SecretRoomNode`（`{ id, kind: 'relic_cache' | 'shrine_alcove' | 'lore_vault', pos, crackedWallPos, chamberTiles, revealed, claimed }`），ASCII 符号 `'?'`。
  - 兼顾多样性与防白给/防纯坑：标准 `44×28` 五层实测 **1,000/1,000（100.0%）** 放置率；每层按布局哈希分配 ~40% 走廊暗门 / ~60% 房间暗门与三类紧凑轮廓（`2×2` 方室 / 宽 `2×3` 龛室 / 深 `3×2` 密室）；`30%..85%` 宽深度带与 Murmur3 `mixUint32` 消除右边缘列偏置与左上角固定奖励格；多房图严格禁止出生地直连，并优先过滤占格、贴脸遇敌（`minEncounterManhattan >= 2`）与首回合可见暗门。
  - 纯推进与 2.5D 墙顶渲染：`revealSecretRoom(floor, secretRoomId)` 破墙翻 `'floor'`、`markSecretRoomClaimed(floor, secretRoomId)` 领奖；渲染侧 `drawWallRoomSeal` 在 Pass 2a 抬升至 `mistFeather` 迷雾之上，配宽暗槽（`crackInk@0.94`）+ 亮玉反光裂纹（`visible >= 4.5:1` / `explored >= 3.0:1`）及 `20..38px` 紧凑内圈正净空，并与 `StaticDungeonCache` 逐操作零差。
  - Step 9 紧凑地图（`<= 24×18`）同步采用 6 阶多门优先降级（`stairs_multi` → `stairs_or_shrine_multi` → `stairs_or_sanctuary_multi` → `multi_door_non_spawn` → `single_stairs_last_resort` → `single_shrine_last_resort`），在存在任何多门可侧翼位时绝不封堵单门神龛/楼梯，并永久封禁出生室、单门宝库与单门憩息室门洞。

### 6.6 公平性、TOCTOU 验证器与底层健壮性硬护栏

1. **单次快照 TOCTOU 防护与严格布尔 FOV 校验（`src/sim/dungeon/validator.ts` · `[WORLD-AUD-1.2 / 2.2 / 5.2]`）**：
   - `validateDungeonFloor` 入口一次性将 `floor.tiles`、`floor.visible`、`floor.explored`（严格校验 `Array.isArray` 并拷贝为稠密局部数组，杜绝非数组/伪长度对象绕过与跨步篡改）、`floor.rooms`（`RoomSnapshot` 冻结快照并拦截 `null`/非对象条目）、`secretRooms` / `altars` / `eliteTrials` / `traps` 与顶层标量字段快照锁定；FOV 校验强制每个槽位满足 **`typeof === 'boolean'`**（拦截稀疏数组空洞与非布尔真值），异常瓦片错误格式化统一走 `formatValue` 防 `null`-prototype / `Symbol` 抛错。
2. **多房 `stairsRooms` 憩息灯台排除、宝库避障可守卫性与 1 回合盲角预警（`[WORLD-AUD-4.5..4.14 / 6.2 / 7.1]`）**：
   - 多房图（`rooms.length >= 2`）强制禁止憩息灯台（`sanctuary`）落入 `stairsRooms`（含 3F/5F 首领大殿），与血契祭坛、精锐试炼、机关暗廊保持一致；
   - 宝库守卫校验与重定位全链路对齐 `buildActiveStaticPoiMask` 避障掩码与 `evaluateCompactVaultInteriorGuardability`（`MAX_VAULT_ALERT_RADIUS = 64` 预检回滚，`requireTrapSafeVaultGuard` 默认对齐 `requireBossHall`）；
   - `alertEncountersNear` 通过 `snapshotIntegerPointInBounds` 单次快照坐标并跳过 `manhattan(encPos, playerPos) <= 1` 闲置遭遇，与 2F `igniteSteleBrazier` 严格共享 **1 回合盲角预警**护栏，彻底消除零预警同回合突袭。
3. **零 Turn-1 LOS+警戒突袭、5F 回声安全、单门防堵口与 `perf-r4` 逐比特零漂移**：
   - Step 5 几何与列柱定型后、Step 6.3 遭遇落位前零 RNG 预计算 `initialVisible`（5F `bell_echo` 同步预计算 `initialEchoVisible` 与 `turn1SpawnStepEchoMasks`）并复用于 Step 7 输出；房间遭遇、走廊咽喉（分层模式启用 `forbidSingleDoorway`）、3F/5F 首领中轴落位与 Step 9/9.5/9.6 搬迁全链路拦截，实现 **0 次 Turn-1 LOS+警戒突袭**与单门特殊房零封堵；
   - R4 生成器优化（[`tests/perf-r4-dungeon-zero-drift.test.ts`](../tests/perf-r4-dungeon-zero-drift.test.ts)）在标准 `44×28` 达 **5.5× 提速**的同时，跨 305+ 多样楼层（全 6 开关、分层/旧版、紧凑/标准及极端常量 RNG）保持 JSON 与调用后 RNG 游标 **SHA-256 逐比特零漂移**。
4. **中局验证器 `allowPlayerOutsideSpawn` 独立静态 POI 占位表与整数边界硬防御**：
   - `validateDungeonFloor` 将非玩家实体占位表拆分为 `staticOccupiedBy`、`activeStaticOccupiedBy` 与 `encounterOccupiedBy`，并与 `playerPos` 严格分离（中局模式绝不因 `'player'` 掩盖同格双静态 POI 重叠，且仍禁止玩家与未解遭遇同格；玩家立于激活陷阱时自动切回出生室安全原点并校验至少 1 个无陷阱脱困邻格）；
   - `tileAt`、`isWalkable`、`countRoomDoorways` 以及 [`src/sim/dungeon/movement.ts`](../src/sim/dungeon/movement.ts) 全面校验 `Number.isInteger`、正维度与边界，阻断浮点/NaN/Infinity 行跨界索引混叠。
5. **完整 ASCII 调试图例（[`src/sim/dungeon/ascii.ts`](../src/sim/dungeon/ascii.ts) `renderDungeonAscii(floor, mode = 'fog' | 'full')`）**：
   - `@` 玩家 · `E` 普通遭遇 · `X` 精锐/首领遭遇 · `!` 遗物坛 · `H` 憩息灯台 · `$` 藏器宝库 · `>` 下潜石阶 · `&` 血契祭坛 · `*` 精锐试炼 · `?` 可破墙暗室 · `^` 可见激活机关 · `#` 可见墙 · `.` 可见房砖 · `,` 可见走廊 · `:` 已探非可见地面 · `+` 已探非可见墙 · ` ` 未探索迷雾。
6. **纯模拟公共导出清单（[`src/sim/dungeon/index.ts`](../src/sim/dungeon/index.ts)）**：
   - FOV：`computeVisible`、`updateFloorVisibility`
   - 生成与查询：`generateDungeonFloor`、`isWalkable`、`tileAt`（`countRoomDoorways` 与 `evaluateCompactVaultInteriorGuardability` 直接导出自 `src/sim/dungeon/generator.ts`）
   - 移动与状态推进：`movePlayer`、`findPath`、`advanceEncounters`、`alertEncountersNear`、`markEncounterResolved`、`markShrineClaimed`、`markSanctuaryUsed`、`markVaultOpened`、`markAltarUsed`、`markEliteTrialResolved`、`markTrapTriggered`、`markTrapDisarmed`、`revealSecretRoom`、`markSecretRoomClaimed`
   - 主题原型与动态规则：`MIN_VISION_RADIUS`、`MAX_VISION_RADIUS`、`BASE_NORMAL_AGGRO_RADIUS`、`BASE_BOSS_AGGRO_RADIUS`、`FLOOR_STRUCTURAL_PROFILES`、`normalizeCampaignFloor`、`getFloorStructuralProfile`、`computeFloorVisionRadius`、`computeFloorAggroRadius`、`createPatrolLanterns`、`advancePatrolLanterns`、`getPatrolLanternPosition`、`applyPatrolLanternVisibility`、`computeCorrodeTidePhase`、`buildCorrodeTideMask`、`evaluateCorrodeTide`、`advanceCorrodeTide`、`isTileUnderCorrodeTide`、`STELE_BRAZIER_LIGHT_RADIUS`、`STELE_BRAZIER_DURATION_TURNS`、`STELE_BRAZIER_ALERT_RADIUS`、`STELE_BRAZIER_MAX_COUNT`、`createSteleBraziers`、`applySteleBrazierVisibility`、`igniteSteleBrazier`、`advanceSteleBraziers`
   - 验证与可视化：`validateDungeonFloor`、`validateDungeonBatch`、`renderDungeonAscii`

---

## 7. 工程验证基准快照（`HEAD @ f143eb99`）

| 验证闸门 | 同步基线（`@ f143eb99`，36 连推） | 覆盖范围与关键断言 |
|---|---|---|
| TypeScript 与生产构建 | `npx tsc --noEmit` & `vite build` 零报错 | 严格模式通过，零外部图片/字体/音频依赖 |
| 确定性奇偶与 R4 零漂移 | `npm run parity -- --strict` & `perf-r4-dungeon-zero-drift`：**ZERO-DIFF** | 默认模式与 305+ 样本地牢 JSON + RNG 游标 SHA-256 逐比特零漂移 |
| 五层视觉、Z-Order 与氛围自动化测试 | `world-floor-themes`、`world-1f-courtyard-motes-overlay`、`world-2f-stele-brazier-render`、`world-2f-visual-upgrade`、`world-4f-corrode-shoreline`、`world-5f-bell-resonance-overlay`、`world-r60-2f-and-pedestals`、`world-audit-55-global-alpha-hardening`、`world-audit-55b-floorthemes-globalalpha`、`world-audit-73-static-floor-seal-zorder`、`world-audit-r98-2-fractional-viewport`、`world-room-markers`、`world-r47-hardening` 全绿 | 覆盖 5 层 WCAG AA + Machado P/D/T、Pass 1–5 Z-Order 抬升、1F 流萤 / 2F 冷银青雾帷与三态引雾灯 / 4F 融通外岸线与 Layer 1b 底光 / 5F 驻波、`Math.ceil` 分像素守卫、双文件全链路 `globalAlpha` 加固、11 地标 1-bit 互异与原创术语红线 |
| 地牢模拟、TOCTOU 与公平性测试 | `dungeon-themes`、`dungeon-2f-stele-braziers`、`dungeon-audit-72-brazier-2to1-fallback`、`dungeon-audit-54-patrol-fallback-secret`、`dungeon-audit-52-validator-grid-toctou`、`dungeon-audit-62-sanctuary-stairs-room`、`dungeon-audit-71-vault-alert-telegraph`、`dungeon-validator`、`dungeon-traps`、`dungeon-altar`、`dungeon-elite-trial`、`dungeon-secret-room-*`、`dungeon-generator-fairness` 全绿 | 覆盖 2F 引雾灯 `3 -> 2 -> 1` 降级、3F 全路径未揭露暗室隔离、4F 干燥连通回环、5F `bell_echo` 8 格 LOS、单次快照 TOCTOU 与严格布尔 FOV、多房 `stairsRooms` 憩息排除、宝库避障可守卫性与 `alertEncountersNear` 1 回合盲角预警 |
| 静态类型卫生 | `src/sim/dungeon/*.ts`、`src/render/tiles.ts` 与 `src/render/floorThemes.ts` 严格零 `!` 非空断言、零 `any`、零裸 `globalAlpha` | 纯模拟与热路径渲染全边界校验 |
| 五层实机联调 (`16787`) | **`0` console / page errors** | [`world-f1-courtyard.png`](./screens/world-f1-courtyard.png) .. [`world-f5-bell-gallery.png`](./screens/world-f5-bell-gallery.png) 5 层实机验收与持续视觉升级验证通过 |
