# 夜谱首领战设计、实现与基准报告 (`docs/BOSSES.md`)

> 维护分支：`dev-boss` | 纯整数确定性模拟引擎 `src/sim/boss/` | Canvas2D 专属演出 `src/render/bossStage.ts` | 实机验证端口 `16792`

## 1. 设计原则（零“高血木桩”）
每尊镇守首领必须具备**独立的核心交互循环**、**清晰可读的阶段切换与打断窗口**、以及**严格纯整数确定性**：
1. **不靠堆血拖回合**：首领入战基础属性严格沿用遭遇表，绝不篡改原数据；挑战感来自阶段转折、蓄力打断、属性转相与战场施压。
2. **明确交互与公平窗口**：蓄力绝技采用 **真·2 回合通道**（蓄力首回合专注凝盾蓄势，给玩家留出换阵/集火窗口；次回合于玩家行动后释放，出手轨置末并标「蓄力」/「绝技」），且穿盾压血进二阶段不吞绝技、不跳回合。
3. **全链路反篡改与零漂移**：所有新状态/事件均受 `src/save/storage.ts` R30 白名单与交叉不变量保护；对未注册/普通遭遇保持 `stateHash` 100% 零影响；`src/sim/battle/combat.ts` `PARITY.md` 锚点精确 `0` 行漂移。

---

## 2. 已上线首领：3F-1「渊蚀守坛 · 渊蚀兽 (`f3_abyss`)」

- **遭遇 ID / 主将**：`enc_f3_boss_abyss` / `corrode_abyss`（水行 · 蚀族 · 惧土）
- **核心机制循环**：
  - **一阶段（100%–50% HP ·「渊潮凝盾」）**：第 1 回合末起每 3 回合开启 **2 回合蓄力**「渊潮覆坛」（`basePower: 150`，全阵水伤 + 2 层腐蚀 + 1 层虚弱），将护盾刷新上限至 **46**（不累加滚雪球）。蓄力期间击破护盾即可触发 **打断反噬**（`1200 bp` 自伤 + `+2` 虚弱 + `+2` 易伤）并取消绝技。
  - **二阶段转折（50% HP 血线锁 ·「浊渊唤潮」）**：单次多段伤害在伤害期原地钳位于 50% 阈血，避免跳过二阶段或丢失破盾遗物/同技减益；转阶时净除负面状态（含 `echo` 回声，保留虚弱与同动作打断易伤）、刷新护盾至 **84** 并硬化甲壳 **`DEF +16`**（封堵 0 遗物纯 `[J]`、金属连击及 `pierceShield` 穿盾 `[L->K->J]` 莽穿）、`SPD +1`，并在后排召唤 **`7200 bp` 缩放的「淤蚀兽 (`corrode_silt`)」**（满编 3 敌时改全体 `+10` 盾）；二阶段同样具备 `firstChargeTurn: 1` 保护（首回合压进二阶亦即刻预告蓄力不跳招），蓄力周期收紧为每 2 回合、`basePower: 210`、刷新护盾上限 **30**、反噬 **`2000 bp`**，并将打断途径扩展为 **破盾 / 土行命中（`counter_element`） / 施加封能（`charge_lock`）三路任一打断**，彻底解除非专职破盾 2 遗物队的二阶硬墙。首领伏诛后，回合末残余护卫护盾即时崩解归 `0` 并挂 `>= 2` 层易伤，杜绝首领死后拖沓刮盾。
  - **战后奖赏**：普通模式给予额外 `+20%` 全队回血（合计 `+30%`）、`floorHostility - 10` 及确定性未持有珍稀/精良遗物并即时刷新视野；在 `battleRewardMode: true` 下不重复直发遗物、不额外耗 RNG，平滑交由 `pendingBattleReward` 三选一接管。
- **实机验证（`http://127.0.0.1:16792`，`seed=74`）**：
  - 全程通过 `boss-capture.ts`（`echo_eave + corrode_rust + seal_jade`，含蓄力/破盾打断/二阶唤援/伏诛全部 4 幕），`console/page/desync = 0`。
  - 实机验收图：
    - 出场预警：[boss-f3-abyss-entrance.png](screens/boss-f3-abyss-entrance.png)
    - 蓄力预告、出手轨「蓄力」置末与五行预估伤：[boss-f3-abyss-charge.png](screens/boss-f3-abyss-charge.png)
    - 破盾打断 + 二阶段「浊渊唤潮」+ 召唤「淤蚀兽」：[boss-f3-abyss-phase.png](screens/boss-f3-abyss-phase.png)
    - 首领伏诛 + 战后回血与遗物启封：[boss-f3-abyss-defeat.png](screens/boss-f3-abyss-defeat.png)

### Headless 基准实测（`tools/balance/boss-bench.ts`）
命令：`node --import ./tools/balance/ts-loader.mjs tools/balance/boss-bench.ts --runs=20 --boss=f3_abyss,f3_kiln,f3_fume,f5_warden_brazier,f5_abyss_fume`（支持 `--synergy` 同步检验浏览器默认 `relicSynergyMode: true`）
（`seed=20001, runs=20, hash=a2a9c512`；`blind` 采用真实 `[L]->[K]->[J]` 高费优先出招、`typical` 分别采用 3F `echo_eave` 与 5F `seal_edict` 常规队；多阶段首领终阶前锁定结契防止提前跳阶；首领阵亡后回合末残余护卫碎盾并挂易伤；100% 驱动真实 `src/sim/index.ts`，零复制战斗公式；已对齐 `main @ 2610fa4` 全量数据与 5 尊注册首领）

| Boss | Floor | Profile | WinRate | W/L/T | AvgTurns | AvgDmg | AvgFaint | P2% | P3% | Ult(T/I/U) | IntRate |
| --- | ---: | --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| `f3_abyss` | F3 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 5.0 | 276.0 | 3.00 | 0.0% | 0.0% | 20/0/20 | 0.0% |
| `f3_abyss` | F3 | `typical`（`echo_eave` 首发双防遗物） | 0.0% | 0/20/0 | 8.0 | 300.0 | 3.00 | 100.0% | 0.0% | 60/60/0 | 100.0% |
| `f3_abyss` | F3 | `counter`（土系+破盾+续航对策队） | **100.0%** | **20/0/0** | **10.0** | **290.0** | **1.00** | 100.0% | 0.0% | 40/40/0 | **100.0%** |
| `f3_kiln` | F3 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 5.0 | 276.0 | 3.00 | 0.0% | 0.0% | 20/0/20 | 0.0% |
| `f3_kiln` | F3 | `typical`（`echo_eave` 首发无克制水） | 0.0% | 0/20/0 | 3.0 | 300.0 | 3.00 | 100.0% | 0.0% | 20/0/20 | 0.0% |
| `f3_kiln` | F3 | `counter`（木/水双克+破盾对策） | **100.0%** | **20/0/0** | **8.0** | **185.0** | **0.00** | 100.0% | 0.0% | 40/40/0 | **100.0%** |
| `f3_fume` | F3 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 9.0 | 288.0 | 3.00 | 100.0% | 0.0% | 60/60/0 | 100.0% |
| `f3_fume` | F3 | `typical`（`echo_eave` 首发无清从/控场） | 0.0% | 0/20/0 | 6.0 | 300.0 | 3.00 | 100.0% | 0.0% | 40/0/20 | 0.0% |
| `f3_fume` | F3 | `counter`（水克+清从+封能对策） | **100.0%** | **20/0/0** | **8.0** | **262.0** | **1.00** | 100.0% | 0.0% | 40/40/0 | **100.0%** |
| `f5_warden_brazier` | F5 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 4.0 | 273.0 | 3.00 | 0.0% | 0.0% | 20/0/20 | 0.0% |
| `f5_warden_brazier` | F5 | `typical`（5F 常规三遗物队） | 0.0% | 0/20/0 | 8.0 | 342.0 | 3.00 | 100.0% | 100.0% | 40/20/20 | 50.0% |
| `f5_warden_brazier` | F5 | `counter`（火/水/木三阶轮切对策队） | **100.0%** | **20/0/0** | **12.0** | **249.0** | **1.00** | **100.0%** | **100.0%** | **80/80/0** | **100.0%** |
| `f5_abyss_fume` | F5 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 5.0 | 282.0 | 3.00 | 100.0% | 0.0% | 40/20/20 | 50.0% |
| `f5_abyss_fume` | F5 | `typical`（5F 常规三遗物队） | 0.0% | 0/20/0 | 7.0 | 342.0 | 3.00 | 100.0% | 100.0% | 60/40/20 | 66.7% |
| `f5_abyss_fume` | F5 | `counter`（水/土/金三阶轮切对策队） | **100.0%** | **20/0/0** | **9.0** | **218.0** | **0.00** | **100.0%** | **100.0%** | **80/60/0** | **100.0%** |

> 结论：全部五尊已上线首领（3F 三尊 + 5F 双三阶段终局首领 `f5_warden_brazier` / `f5_abyss_fume`）在对策队下均实现 **100% 胜率、100% 打断率、0 次吃绝技**（两尊 5F 终局首领三阶段到达率均 100%）；真实 `[L->K->J]` 盲打、常规队、0 遗物初始队全排列纯 `[J]`/`[L->K->J]` 与穿盾/单色莽打在 `relicSynergyMode: false/true` 下均实现 **0% 莽过率**，彻底杜绝无视机制莽关。

---

## 3. 已上线首领：3F-2「古窑残主 · 窑烬兽 (`f3_kiln`)」

- **遭遇 ID / 主将**：`enc_f3_boss_kiln` / `ember_kiln`（一阶土行 `惧木` → 二阶火行 `惧水` · 残薪族）
- **核心机制差异化（与 `f3_abyss` 彻底区分：动态五行转相 + 穿盾反龟壳）**：
  - **一阶段（100%–50% HP ·「古窑封土」· 土行 `惧木`）**：第 1 回合末起每 3 回合开启 **2 回合穿盾蓄力**「窑烬焚坛」（`basePower: 240`、`pierceShield: true` 全阵土伤无视护盾且释放意图与战报明确标示 `穿盾`、全阵挂 `+2` 易伤确保过回合末衰减后下回合实留 `1` 层、自身叠 `+2` 薪火、凝盾上限 `46`）。蓄力条以醒目珊瑚红标明 **`穿盾`** 与 **`任一打断：木行命中 或 施弱至≥2 或 施加封能`**（全部打断采用动作级判定，既杜绝残留虚弱被切阵白嫖，又在 5/5 虚弱满层时仍支持主动虚弱技正常打断）。打断触发反噬（`800 bp` 自伤 + `+2` 虚弱 + `+2` 易伤）。
  - **二阶段转折（50% HP 血线锁 ·「开窑焚火」· 动态转火 `earth → fire`，现改 `惧水`）**：单次伤害与自身 `ember_furnace` 燃血反噬均钳位 50% 阈血不跳阶；转阶净除负面状态（含 `echo` 回声，保留虚弱与同拍打断易伤）、刷新护盾至 `22`、`SPD +9`、`DEF +24`（封堵 `pierceShield` 穿盾三回合偷杀）、叠 `+2` 薪火并**实时将自身五行由土行切换为火行**（发射 `boss_element_shifted` 纯整数事件，舞台播放土→火双环与防遮挡 `五行转相 · 土→火（改惧水）` 徽章，HUD 弱点徽章与蓄力打断提示即时翻转为 `惧水` / `水行命中`）；二阶段配 `firstChargeTurn: 1` 杜绝首回合压阶漏蓄力，且若穿盾压血时正在蓄力，当前蓄力无缝升格为二阶火行「窑烬焚坛」（`basePower: 360`、凝盾上限 `36`、每 2 回合蓄力、反噬 `800 bp`，解除原 60 盾与 31 防叠加造成的 35 回合刮盾死局）。
  - **二阶段结契与 R30/R32 反篡改闭环**：二阶段火行态结契入队自动还原 `ember_kiln` 规范土行原型（`combat.ts:1225`，`PARITY.md` 全 12 锚点精确 `0` 行漂移）；`storage.ts` 严格校验阶段-五行绑定（1 阶必 `earth` / 2 阶必 `fire`）、回合-蓄力剩余回合下界（拒收第 2 回合伪造 `remainingTurns=1`）、全多阶段首领拒收 1 阶 `bossPacted` / `finalPhase < maxPhases` 伪造结契或击杀、校验 `boss_charge_interrupted.phase` 上界与阶段蓄力规格匹配、`boss_element_shifted` 白名单、二阶段 `ember_kindle` 自疗合法性，并完全兼容主线 R32 首领存档不变量。
- **实机验证（`http://127.0.0.1:16792`，`seed=67`）**：
  - 全程 `216` 帧：`median=16.7ms`、`p95=16.7ms`、**`p99=16.8ms <= 17ms`**、`max=16.8ms`、`>20ms=0`、`>50ms=0`、`console/page/desync = 0`。
  - 实机验收图（4/4 目视零遮挡验收通过）：
    - 出场预警：[boss-f3-kiln-entrance.png](screens/boss-f3-kiln-entrance.png)
    - `穿盾` 2 回合蓄力、出手轨「蓄力」置末与「任一打断」提示：[boss-f3-kiln-charge.png](screens/boss-f3-kiln-charge.png)
    - 打断成功 + 二阶段「开窑焚火」+ `五行转相 · 土→火（改惧水）` 零遮挡同框：[boss-f3-kiln-phase.png](screens/boss-f3-kiln-phase.png)
    - 首领伏诛 + 战后回血与遗物启封：[boss-f3-kiln-defeat.png](screens/boss-f3-kiln-defeat.png)

---

## 4. 已上线首领：3F-3「赤瘴荆坛 · 瘴蚀兽 (`f3_fume`)」

- **遭遇 ID / 主将**：`enc_f3_boss_fume` / `corrode_fume`（火行 `惧水` · 蚀族 · 护卫 `corrode_thorn` 棘蚀兽）
- **核心机制差异化（与 `f3_abyss` 破盾 / `f3_kiln` 穿盾转相彻底区分：越排狙后 + 护卫清场谜题 + 二阶唤援重启）**：
  - **一阶段（100%–50% HP ·「赤瘴布阵」）**：第 1 回合末起每 3 回合开启 **2 回合后排狙击蓄力**「赤瘴狙阵」（`targetRow: 'back'`、`basePower: 140`、全额 `10000 bp` 直击首个存活后排待命兽、附带 `+2` 腐蚀与 `+2` 易伤跨回合保留 1 层、凝盾上限 `30`、打断反噬 `1200 bp`）。蓄力条醒目标明琥珀色 **`后排狙击`** 与 **`任一打断：清除护卫 或 施弱至≥2 或 施加封能`**（护卫已清空时自动隐去不可触发的「清除护卫」文案）；动作级 `clear_adds` 判定要求蓄力期间清完全部护卫方可打断，战术教练同步区分 1 护卫立断与 ≥2 护卫多步清场，并提示切 `[Tab]` 清从或换位保护遭克制的后排。
  - **二阶段转折（50% HP 血线锁 ·「焦瘴合围」）**：单次伤害钳位 50% 阈血不跳阶；转阶净除负面状态（含 `echo` 回声，保留虚弱与同拍打断易伤）、刷新护盾至 `58`、`SPD +1`、`DEF +8`，并在后排召唤 **`7200 bp` 缩放的「苔蚀兽 (`corrode_moss`)」**（满编 3 敌时改全体 `+10` 盾）重新激活护卫清场谜题；蓄力无缝升格为全阵火伤「焦瘴覆阵」（`targetRow: 'all'`、`basePower: 280`、凝盾上限 `32`、反噬 `1400 bp`、每 2 回合蓄力、配 `firstChargeTurn: 1`）。
  - **无障碍与光敏打磨（闭环 `@mon-fx` 移交项）**：`src/render/bossStage.ts` 在 `reducedStimulus` 下改用无振荡单调衰减震屏（零符号翻转、`<= 1px`），并对 `drawUnleash` 接入 `<3Hz`（`334ms`）闪光节律限幅。
- **实机验证（`http://127.0.0.1:16792`，`seed=187`）**：
  - 全程 `184` 帧：`median=16.7ms`、`p95=16.7ms`、**`p99=16.8ms <= 17ms`**、`max=16.8ms`、`>20ms=0`、`>50ms=0`、`console/page/desync = 0`。
  - 实机验收图：
    - 出场预警：[boss-f3-fume-entrance.png](screens/boss-f3-fume-entrance.png)
    - `后排狙击` 2 回合蓄力、「清除护卫」打断条与护排战术提示：[boss-f3-fume-charge.png](screens/boss-f3-fume-charge.png)
    - 打断成功 + 二阶段「焦瘴合围」+ 增援「苔蚀兽」：[boss-f3-fume-phase.png](screens/boss-f3-fume-phase.png)
    - 首领伏诛 + 战后回血与遗物启封：[boss-f3-fume-defeat.png](screens/boss-f3-fume-defeat.png)

---

## 5. 已上线首领：5F-A「镇渊古炉 · 炉烬兽 (`f5_warden_brazier`)」

- **遭遇 ID / 主将**：`enc_f5_elite_warden_brazier` / `enc_f5_boss_warden_brazier`（`minFloor: 5`）· 主将 `ember_brazier`（HP `76` / ATK `12` / DEF `7` / SPD `8` / Shield `13` / `6100 bp`，零属性篡改）+ 后排护卫 `seal_edict`（土行重盾）。第 4/5 层普通 `ember_brazier` 遭遇绝不挂载 `bossState`。
- **核心机制差异化（首尊 3 阶段终局首领 · 双阈血锁 `65% / 30%` · 金→火→土三阶五行熔变）**：
  - **一阶段（100%–65% HP ·「铸铜镇殿」· 金行 `惧火`）**：第 1 回合末起每 3 回合开启 2 回合全阵蓄力「熔铜镇压」（`brazier_cataclysm`、`basePower: 220`、`pierceShield: false`、凝盾上限 `56`、全阵挂 `+2` 易伤、自身 `+1` 薪火）。任一打断：`击破护盾` / `火行命中` / `施加封能`，反噬 `800 bp` 自伤（`6`）+ `+2` 虚弱 + `+1` 易伤。
  - **二阶段转折（65% HP 阈血锁 `49` ·「赤炉焚渊」· 金→火 `惧水`）**：单次爆发严格钳位 `49` 绝不跳过二阶；净除负面状态（含 `STATUS_ECHO` 回声，保留虚弱与同拍打断易伤）、刷新护盾至 `40`、炉壳硬化 **`DEF +10`**（`17`）、**`SPD +7`**（`15`）、自身 `+1` 薪火、实时转相 `metal → fire`，并在后排召唤 **`5400 bp` 缩放的「烛烬兽 (`ember_candle`)」**（`3294 bp` / `28 HP`，满编 3 敌改全体 `+10` 盾）；未结算蓄力无缝升格为二阶**穿盾**全阵火伤「焚渊赤炉」（`basePower: 280`、`pierceShield: true`、凝盾上限 `36`、每 2 回合蓄力，任一打断：`水行命中` / `施弱至≥2` / `施加封能`，反噬 `1200 bp` + `+2` 虚弱 + `+2` 易伤）。
  - **三阶段终章（30% HP 阈血锁 `22` ·「终夜融炉」· 火→土 `惧木`）**：二阶爆发严格钳位 `22` 绝不直杀跳阶；净除负面状态（含 `STATUS_ECHO`）、刷新护盾至 `36`、终阶硬化 **`DEF +24`**（累计 `DEF +34` → `41`，彻底封堵 0/2 遗物穿盾与高攻盲打莽杀）、`SPD +2`（`17`）、实时转相 `fire → earth` 并切换三阶土/火技能组 **`phaseSkillIds: ['ember_mound_pack', 'ember_smoke', 'ember_stoke']`**（移除金行克木的 `ember_molten`）、自身 `+2` 薪火并设终阶冷却上限 **`maxSelfEmber: 5`**（转阶与回合末双重封顶，彻底阻断薪火滚雪球并确保木行对策兽稳吃三阶普攻不被秒杀，三阶不再召唤增援）；蓄力周期收紧至每 2 回合，升格为三阶**穿盾**全阵土伤「破晓熔灾」（`basePower: 360`、`pierceShield: true`、凝盾上限 **`90`**，任一打断：`木行命中` / `击破护盾` / `施加封能`，反噬 **`300 bp`** + `+2` 虚弱 + `+2` 易伤）。首领阵亡后回合末残余护卫（如 `seal_edict`）护盾即时归 `0` 并挂 `>= 2` 层易伤，彻底消除首领倒地后多回合刮盾收尾。
  - **三阶专属结契与全链路反篡改**：`isBossPhaseLockedForPact` 在一阶与二阶全程锁定结契，**仅进入第三阶段且血量 `< 50%`** 后解封结契，入队后自动还原 `ember_brazier` 规范金行原型；`src/save/storage.ts` 同步登记三阶段白名单、双阈血/自疗上界、二/三阶 `DEF/SPD` 下界与事件交叉不变量（含 `targetsHit >= 1`、`battle.turn >= 4` 绝技释放下界、蓄力态与 `boss_charge_interrupted`/`boss_ultimate_unleashed` 互斥、`on_enter` 伤害与转相/唤援/阵亡证据校验），在 `tests/boss-f5-brazier-e2e.test.ts` 中覆盖 42 组哈希合法的 Class-5 篡改用例与 24+ 组 Class-1 零/双/三遗物重排与盲打反木桩断言。

---

## 6. 已上线首领：5F-B「双瘴渊主 · 瘴蚀兽 (`f5_abyss_fume`)」

- **遭遇 ID / 主将**：`enc_f5_elite_abyss_fume` / `enc_f5_boss_abyss_fume`（`minFloor: 5`）· 主将 `corrode_fume`（火行 · 蚀族 · 初始 `惧水`，零属性篡改）+ 后排护卫 `corrode_abyss`（水行 · 蚀族）。第 3 层 `corrode_fume` 仍严格归属 `f3_fume`（2 阶段），第 4 层普通遭遇绝不挂载 `bossState`。
- **核心机制差异化（第二尊 3 阶段终局首领 · 双阈血锁 `70% / 45%` · 火→水→木三阶双瘴轮变 · 先狙后排后转终阶穿盾）**：
  - **一阶段（100%–70% HP ·「赤瘴狙渊」· 火行 `惧水`）**：第 1 回合末起每 2 回合开启 2 回合**后排狙击**蓄力「双瘴狙渊」（`abyss_fume_cataclysm`、`targetRow: 'back'`、`basePower: 480`、`pierceShield: false`、凝盾上限 `56`、附 `+2` 腐蚀与 `+2` 易伤）。任一打断：`清除护卫` / `水行命中`（收口去除 `charge_lock` 以彻底封堵无水盲打与单刷逃课），反噬 `800 bp` 自伤 + `+2` 虚弱 + `+2` 易伤；若护卫已清零，HUD 蓄力条与战报自动隐去不可触发的「清除护卫」文案。
  - **二阶段转折（70% HP 阈血锁 ·「浊潮返噬」· 火→水 `惧土`）**：单次爆发钳位 70% 阈血绝不跳阶；净除负面状态（含 `STATUS_ECHO` 回声，保留虚弱与同拍打断易伤）、刷新护盾至 **`40`**、`SPD +2`、硬化甲壳 **`DEF +10`**、实时转相 `fire → water` 并切换零冷却二阶纯水技能组 **`phaseSkillIds: ['corrode_spout', 'seal_frost_mark', 'corrode_miasma']`**（彻底杜绝跨阶残留废弃冷却键与持续回血），同时在后排召唤 **`4800 bp` 缩放的「苔蚀兽 (`corrode_moss`)」**（`2928 bp` / `25 HP`，满编 3 敌时改全体 `+10` 盾）；未结算蓄力无缝升格为二阶**全阵**水伤「冥渊覆潮」（`targetRow: 'all'`、`basePower: 480`、`pierceShield: false`、凝盾上限 **`52`**、每 2 回合蓄力（无 `firstChargeTurn: 1` 强抢换人窗）、附 `+2` 腐蚀与 `+1` 虚弱，任一打断：`土行命中` / `击破护盾`，反噬 `1400 bp` + `+2` 虚弱（不附额外易伤，杜绝纯金破盾队借易伤莽穿）——`corrode_thorn` / `seal_jade` / `ember_brazier` / `ember_locust` / `corrode_niter` 等 **5 种非土破盾兽**均可经由真实二阶 `shield_break` 稳定获胜）。
  - **三阶段终章（45% HP 阈血锁 ·「终夜归瘴」· 水→木 `惧金`）**：二阶爆发严格钳位 45% 阈血绝不直杀跳阶；净除负面状态（含 `STATUS_ECHO`）、刷新护盾至 **`24`**、`SPD +2`、终阶硬化 **`DEF +18`**（累计 `DEF +28` → `34`，封堵双兽穿盾与纯金盲打抢杀）、实时转相 `water → wood` 并切换三阶木行毒瘴技能组 **`phaseSkillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom']`**（三阶不再召唤增援），并配备 **`chargeOnEnter: true`** 入阶首回合末即刻开启终章蓄力（随后按 **每 2 回合** 节奏与普攻交替，彻底杜绝 `cadence=1` 单刷无限打断永控）；升格为三阶**穿盾**全阵木伤「破晓毒渊」（`targetRow: 'all'`、`basePower: 500`、**`pierceShield: true`**、凝盾上限 **`68`**、附 `+3` 腐蚀与 `+2` 易伤，**终阶收口仅限 `金行命中` / `击破护盾` 破招**，反噬 **`750 bp`**（`-4 HP`）+ `+2` 虚弱——全谱 **84/84 种 0 遗物盲打单刷、5/5 智能单刷、6/6 初始队全排列纯 `[J]`/`[L->K->J]`、双兽穿盾与全部非对策盲打队均为 `0%`**）。
  - **三阶段结契锁、全链路演出与反篡改**：一/二阶全程锁定结契（HUD 与战术教练显式提示 `1/3 阶` / `2/3 阶` 须压入终阶），仅第三阶段解锁结契并还原 `corrode_fume` 规范火行原型；`src/render/bossStage.ts`、`src/ui/liveAdapter.ts`、`src/scenes/ExploreScene.ts` 完整覆盖三阶独立绝技名（`双瘴狙渊` / `冥渊覆潮` / `破晓毒渊`）、火→水 & 水→木转相仪式（含 `[R64-3]` `shiftElements: ['water', 'wood']` 预热对齐、`[e3c8-4]` 横幅 HUD 避让与同回合叠字清零、`[R65-2]` 原型键元素防崩）、P1→P2/P2→P3 `switchForecast` `phaseSkillIds` / `corrode_moss` 增援与 EOT 腐蚀转相预测、以及第 5 层终局胜利横幅 `终夜伏诛 · 破晓归亭`；`src/save/storage.ts` 同步登记三阶段白名单、双阈血/元素/技能组与全阶段 `minPowerScaleBp` / `maxHp` / `atk/def/spd` 下界、Turn-2 非推进 P3 跳阶防护、全 5 类 `boss_charge_interrupted` 因果证据校验（含 `[R68-4]` `enraged === false` 互斥）与同回合重蓄周期/`chargeOnEnter` 转阶校验。
- **Headless 基准实测（`tools/balance/boss-bench.ts --runs=20 --boss=f5_abyss_fume`）**：
  - 默认 `seed=20001, runs=20, hash=d0c470eb` / `--synergy hash=e5e2c173`（`counter` 队为水/土/金三阶轮切队 `echo_tide + echo_chime + corrode_mercury`）：

| Boss | Floor | Profile | WinRate | W/L/T | AvgTurns | AvgDmg | AvgFaint | P2% | P3% | Ult(T/I/U) | IntRate |
| --- | ---: | --- | ---: | :---: | ---: | ---: | ---: | ---: | ---: | :---: | ---: |
| `f5_abyss_fume` | F5 | `blind`（默认三初始 `[L->K->J]`） | 0.0% | 0/20/0 | 5.0 | 282.0 | 3.00 | 100.0% | 0.0% | 40/20/20 | 50.0% |
| `f5_abyss_fume` | F5 | `typical`（5F 常规三遗物队） | 0.0% | 0/20/0 | 7.0 | 342.0 | 3.00 | 100.0% | 100.0% | 60/40/20 | 66.7% |
| `f5_abyss_fume` | F5 | `counter`（水/土/金三阶轮切对策队） | **100.0%** | **20/0/0** | **9.0** | **218.0** | **0.00** | **100.0%** | **100.0%** | **80/60/0** | **100.0%** |

- **采集管线校验（`boss-capture.ts --boss=f5_abyss_fume --dry-run`）**：
  - `seed=1`（`echo_well + echo_chime + corrode_mercury`），6 回合全胜并覆盖全部 3 阶段里程碑（`sawCharge / sawInterrupt / sawPhase2 / sawPhase3 / sawSummon(corrode_moss) / sawElementShift / sawDefeat` 全通过，`saveRunState` / `loadRunSave` 通过），实机 5 图由集成阶段在 `16792` 端口统一落盘验收。

---

## 7. 首领路线图（3F 三尊 + 5F 双终局 5/5 全完备）
| 序号 | 首领 ID | 层数 / 主将 | 核心机制差异化 | 状态 |
|---|---|---|---|---|
| 1 | `f3_abyss` | 3F-1 渊蚀守坛 · 渊蚀兽 | 一阶破盾、二阶破盾/土克/封能三路打断（46/30 盾、二阶 84 护盾 +16 防、2000 bp 反噬）+ 半血召唤淤蚀兽双线腐蚀压迫 | **已合入 `main` + 硬墙校准** |
| 2 | `f3_kiln` | 3F-2 古窑残主 · 窑烬兽 | **半血土→火动态五行转相** + 穿盾 2 回合蓄力「窑烬焚坛」（木→水克制/动作级虚弱/封能打断） | **已合入 `main` + 深度校准** |
| 3 | `f3_fume` | 3F-3 赤瘴荆坛 · 瘴蚀兽 | **后排狙击 (`targetRow: 'back'`) + 护卫清场 (`clear_adds`)** + 半血唤苔蚀兽升格全阵「焦瘴覆阵」 | **已合入 `main` + 深度校准** |
| 4 | `f5_warden_brazier` | 5F-A 镇渊古炉 · 炉烬兽 | **三阶段（65%/30%）金→火→土动态熔变** + 二阶唤烛烬兽 & 穿盾焚阵 + 三阶专属结契 | **Sim / Stage / Capture / E2E 全完备** |
| 5 | `f5_abyss_fume` | 5F-B 双瘴渊主 · 瘴蚀兽 | **三阶段（70%/45%）火→水→木双瘴轮变** + 一阶后排狙击、二阶唤苔蚀兽切水、三阶穿盾木瘴 + 破晓归亭终章礼成 | **Sim / Stage / Capture / E2E 全完备** |
