# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、18 局干净性能基线真机试玩（`screenshotsEnabled=false`，含 17 局 60Hz + 1 局独立 24Hz `--gpu`）、3 局隔离视觉采图真机复跑（`V1` + `V2`，与干净基线 100% 同哈希）、16 组走路采帧（15 组 60Hz + 1 组 24Hz）、确定性哈希与 **24 张**实机截图，均产自同一干净非 `-dirty` 提交 **`4a61bab`**（合入 `github/main @ cdc4134`：浏览器默认 6 模式直启 `4dd5ab7`/`d26e422`、60 兽 / 132 技 / 96 遗物 / 96 词条 / 102 遭遇、3F 多阶段首领 `f3_abyss` `b687e4d`、Core R30/R31/R32 + `F2 hearth_soot` 113 回合卡死修复 `49f82eb` + `altarMode` `79a2145`、UI R50 第 5 结契筹码 `契修` 与 3-pass 小地图 `7466d2d`、VFX Split 1/2/3 与 Audio R6 `6631c33`/`eb2b5b0`）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。标准 60Hz 口径为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false)`；硬件 GPU 24Hz 烟测严格独立于第 6 节并标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`；视觉截图采集（`V1`/`V2`）严格独立于第 5.5 节与第 8 节，**不与干净性能基线混比**。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`main @ cdc4134` / `dev-qa @ 4a61bab`）明显比上一版基线（`main @ ec43429` / `dev-qa @ 05d2787`）更好玩，且 60Hz 干净性能基线全绿无退化（17 局干净 60Hz 试玩 `30,274` 帧全程 `p99=16.8ms / max<=33.4ms / >50ms=0 / gameplay LongTasks=0 / chasePillLeaks=0/1,078 / 0 报错 / 0 失步`）；同时，新收紧的低帧率门禁在独立 24Hz `--gpu` 烟测中真实捕获了一处首战冷启 `125ms` 帧尖峰（详见第 6 节，未遮掩）。**

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`05d2787` / `main @ ec43429`） | 当前单 SHA（`4a61bab` / `main @ cdc4134`） | 变化结论 |
|---|---|---|---|
| **浏览器默认 `/` 模式** | 仅 `shrine + sanctuary`（藏器宝库/机关/5 层主题需手动 URL 参数） | **默认 6 模式直启**（`shrine + sanctuary + vault + trap + floorTheme + dedupe`），保留 `?legacy=1` 回退 | **体验跃升**：开箱即享完整地牢机制 |
| **自动化门禁规模** | `146` 文件 / `1,562` 用例 PASS | **`161` 文件 / `1,747` 用例 PASS**（`tsc=0`, `vite build 665ms`, `parity 739/739 + 7/7 ZERO-DIFF`） | **+15 文件 / +185 用例**，零红线违例 |
| **10 种子默认入口均层 / 通关率** | `3.30F` / `3/10 (30%)` | **`3.50F` / `3/10 (30%)`**（`8/10` 达 `>=3F`，前版 `7/10`） | **推进深度 +0.20F**，中后段覆盖更高 |
| **10 种子 1F 猝死数** | `2/10`（`seed=7`、`seed=9999` 止步 1F） | **`0/10`**（10 局全员稳过 1F，最低 2F） | **开局挫败感归零** |
| **10 种子局均遗物 / 机关 / 宝库** | `3.90` 遗物（默认无宝库/机关） | **`7.10` 遗物**（`71` 遗物 / `26` 宝库 / `38` 机关） | **构筑成型速度 +82%**，决策密度大增 |
| **据点战役 Run 1 推进深度** | 3/5F（`160` 步，`7/8` 战，`3` 遗物） | **5/5F**（`344` 步，`14/15` 战，`10` 遗物，`4` 宝库，`3` 机关，5 主题全走通） | **首夜即体验全 5 层与完整据点解锁循环** |
| **4F `corrode_tide` 涌漫吃伤** | Matrix 3 `seed=42` 吃 `1` 次涌漫（`-6hp`） | 全矩阵到达 4F+ 的 **10 局全程 `0` 次涌漫吃伤**（`M1A` Run1 + `M2` 4 局 + `M4` 4 局 + `M5` 1 局） | 预警步干地待机策略 + 干地寻路闭环 |
| **60Hz 干净基线（`screenshotsEnabled=false`）** | `18` 局 60Hz（`15` 局零采图 + `3` 局混合采图），`>50ms=0`，`LongTasks=0` | **`17` 局严格零采图，`30,274` 帧 `p99=16.8ms / max<=33.4ms / >50ms=0 / LongTasks=0`** | **口径更纯**，VFX Split 1–3 与 Audio R6 零 60Hz 退化 |
| **24Hz `--gpu` 独立烟测** | `590` 帧 `coldB1=85.2ms` PASS（旧 2 模式） | 玩法/哈希 100% 一致，但 **`coldB1=125.0ms` (`>104.25ms`) 触发低帧率门禁 FAIL**（`LongTasks=0`，稳态 B2–B13 正常） | **审计门禁真生效**，暴露 GPU 首战冷启抖动 |

### 1.2 四项可复核的「更好玩」实机证据

1. **打开 `/` 即享完整 6 模式，首夜就能打穿 5 层视觉与机制闭环**：浏览器默认入口已原生开启藏器宝库、廊道机关、5 层主题规则与同层遭遇去重（同时 Matrix 3 实测 `?legacy=1` 仍可 5F 通关）。据点战役 Run 1（`seed=20261128`）在零 URL 参数下即完整走通 1F 残灯 → 2F 碑雾 → 3F 巡灯×2 → 4F 蚀渊暗渠 → 5F 幽鸣钟廊，单夜拾取 10 件遗物、开启 4 座宝库、经历 3 处机关、首次入谱 `墨印兽 / 玉印兽 / 龛烬兽 / 淤蚀兽` 并解锁 `碑印兽` 与 `夜巡竹灯`（[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png)）。
2. **据点局外正反馈在 720p 下终于「一屏读全、拿来即用」**：在同 SHA `4a61bab` 实拍 [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) 中，刚解锁的 `夜巡竹灯` 以结构化三行完整呈现 `▲ 增益` 与 `▼ 代价`（零截断、零滚动），与 `[Enter] 提灯出征` 同屏清晰；Run 2 随后直接按 Run 1 结算的「下一夜追寻建议」在第 1–3 层成功结契入谱 `锈蚀兽`（[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)），形成极强的局内外正循环。
3. **R50 战中结契信息与小地图可读性再上一层**：实拍 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) 显示第 5 枚结契修正筹码 `▲ 契修 +5%` 与高对比暗红 CVD 条件徽章 `✕ 未满足` 同屏可读；实拍 [campaign-run2-trap-triggered.png](../tools/playtest/screens/campaign-run2-trap-triggered.png) 与 [seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png) 确认 3-pass 小地图完全消除地砖边缘裁剪，且宝库/祭坛阻塞弹窗（[seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png)、[campaign-run2-vault.png](../tools/playtest/screens/campaign-run2-vault.png)）背后零耳语条露边。
4. **3F 多阶段首领 + VFX/Audio R6 演出质感提升且不拖垮 60Hz**：`seed=42` 在默认 6 模式下 4/4 路跨动画全部 5F 通关（`steps=377`、`battles=13/13`、`pacts=6/11`、`relics=10`、`vaults=4`、`traps=6`，[seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png)），`normal×2` 与 `os-reduced` 三局合计 `5,916` 帧实现 **`max=16.8ms` / `>20ms=0` / `dropped=0` / `LongTasks=0`**。

---

## 2. 自动化门禁与最大提交 `9bc19f6` 改前挂 / 改后过实证

### 2.1 当前单 SHA `4a61bab` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **161/161 文件，`1,747/1,747` PASS**（`238.66s`，含 11 个 `tests/regression/` 守卫文件 + `sim-core.test.ts` 原创/架构红线） |
| 生产构建 | `npm run build` | **PASS**（`665ms`，`dist/assets/index-BDk4QL9E.js` `2,717.89 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `739/739 PASS` `15356d3f5c38b740` + Part 2 `7/7 ZERO-DIFF` `361c52cbedaed1b6`） |
| 独立红队审查 | `RedTeam R7 & Audit-R3 Closure Auditor R2`（`9bc19f6`）+ `RedTeam cdc4134 Alignment Auditor`（`4a61bab`） | 均获 **`VERDICT: APPROVE`**（`0 P0 / 0 P1 / 0 P2`） |

### 2.2 最近改动最大提交 `9bc19f6`（9 文件 `+5,303/-338`）隔离 worktree 改前挂 / 改后过实证

在独立隔离 worktree（`D:\learn-data\.tmp\wt-redgreen-9bc19f6`）对 `9bc19f6` 涉及的全部 4 个回归测试文件（`playtest-bot-integrity.test.ts`、`closed-bugs-r50-fx-browsermodes-d26e422.test.ts`、`closed-bugs-r48-r49-batch6a-a16adad.test.ts`、`closed-bugs-5d2-altar-fx-r5.test.ts`）执行对照验证：

- **改前（`9bc19f6~1` = `10914d3` 生产代码 + `9bc19f6` 4 份测试文件）**：**`BEFORE_EXIT=1`** — **`5 failed | 68 passed (73)`**（`1.79s`）：
  1. `playtest-bot-integrity.test.ts`（`Passive probe` `resume()` 2-rAF 冷却）：`expected 5 to be 4`（旧探针仅跳过 1 帧，导致恢复后第 2 帧混入入战帧统计）；
  2. `playtest-bot-integrity.test.ts`（`[P1-4]` 暂停窗 LongTask 与 2-rAF 冷却）：`expected 4 to be 3`；
  3. `playtest-bot-integrity.test.ts`（`#24` Audit R3 `[P0]` 1.1 + R50 `bonusBp`）：`expected undefined to be true`（旧 `createShadowRun()` 默认未开启 `vaultMode/trapMode/floorThemeMode/dedupeFloorEncounters`）；
  4. `playtest-bot-integrity.test.ts`（`#25` Audit R3 `[P1]` 1.2/1.3/1.4）：`expected { type: 'switch_active', memberIndex: 2 }` 实得 `memberIndex: 1`（旧残血切人在多敌局将木系 2 号位切入后排金系「锈蚀兽」克制面，未切火系 3 号位「烛烬兽」）；
  5. `playtest-bot-integrity.test.ts`（`#26` Audit R3 `[P0]` 3.1 + `[P1]` 3.2/3.3/3.4）：`expected 0 to be greater than 0`（旧 `validateCrossRunHzComparability` 放行 `0Hz` 异常样本）。
  *(注：`closed-bugs-r50-fx-browsermodes-d26e422.test.ts` 守卫的 `src/` 生产代码已随 `10914d3` 合并自 `main @ d26e422`，故 14 条 `src/` 守卫如期通过；`9bc19f6` 自身修改的 `tools/playtest/*` 5 组核心修复全部 100% 改前挂。)*
- **改后（`9bc19f6` 全量代码 + 4 份测试文件）**：**`AFTER_EXIT=0`** — **`73 passed (73)`**（4/4 文件全绿，`1.38s`）。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=4a61bab`）

全部 7 组命令均在干净工作区（`git status --porcelain` 为空、`git=4a61bab`）顺序执行，**干净性能基线（Matrix 1A–5，均 `screenshotsEnabled=false`）与视觉采图（V1–V2）严格分跑、互不污染**：

| 矩阵 | 命令与口径 | `screenshotsEnabled` | 局数 / 走路组 | 结果 | `chasePillLeaks` |
|---|---|---|---|---|---|
| **Matrix 1A** | `--campaign --port=16788`（默认 6 模式 `/`） | `false` | 2 / 0 | **PASS (`EXIT=0`)** | `0/169` |
| **Matrix 2** | `--seed=42 --motion=both --verify-determinism --port=16788`（默认 6 模式 `/`） | `false` | 4 / 3 | **PASS (`EXIT=0`)** | `0/224` |
| **Matrix 3** | `--seed=42 --legacy --port=16788`（`?legacy=1` 回退验证） | `false` | 1 / 1 | **PASS (`EXIT=0`)** | `0/101` |
| **Matrix 4** | `--seeds=1,7,13,42,77,99,2025,2026,8888,9999 --port=16788`（默认 6 模式 `/`） | `false` | 10 / 10 | **PASS (`EXIT=0`)** | `0/584` |
| **小计（干净 60Hz）** | `software-60hz (gpuDisabled=true, measuredHz=60Hz)` | **`false`** | **17 / 14** | **17/17 PASS** | **`0/1,078`** |
| **Matrix 5（隔离）** | `--seed=42 --gpu --port=16788`（`hardware-gpu 24Hz` `[LOW-HZ]`） | `false` | 1 / 1 | **FAIL (`EXIT=1`, B1 `125ms` 门禁捕获；玩法/哈希 PASS)** | `0/56` |
| **V1 + V2（隔离采图）** | `--campaign --screenshots=...` + `--seed=42 --screenshots=...` | `V1 Run2 / V2 = true` | 3 / 1 | **PASS (`EXIT=0`, 24 张 PNG, 与干净基线 100% 同哈希)** | `0/225`（`0/169 + 0/56`） |
| **全量总计** | 全部 7 组实机命令（单 SHA `4a61bab`） | 分列如上 | **21 / 16** | `0` 报错 / `0` 失步 / `0` 局内 LongTasks | **`0/1,359`** |

---

## 4. 从据点开始的整夜持久化战役明细（Matrix 1A，`60Hz`，`screenshotsEnabled=false`）

启动地址为原生默认入口 `http://127.0.0.1:16788/`（自动激活全部 6 模式，`Wall=68,120ms`，`browserErrors=0 / desyncErrors=0 / warnings=0`）：

| 阶段 | 实测结果与关键数据 | `screenshotsEnabled` | 状态 |
|---|---|---|---|
| **Run 1 (`seed=20261128`)** | 深入 **第 5/5 层**（`steps=344`，胜 `14/15` 战，结契 `4/8`，遗物 `10` 件，宝库 `4`，机关 `3`，5 主题全走通 `standard_lantern → stele_mist → patrol_lantern → corrode_tide → bell_echo`，`0` 次涌漫吃伤，`pactHints=19`，`chasePillLeaks=0/89`，败于 `corrode_fume@F5`「瘴蚀兽」）；`hash=baee418ed8445acebedc00cdd51bb8d5`，`domDigest=725c051c`；`2,175` 帧 `p95=16.8ms / p99=16.8ms / max=33.4ms / >50ms=0 / LongTasks=0`，`battleEntry=15`（`coldB1=33.3ms / steady=16.8ms`，3F 首领 `1210.4ms`，5F 首领 `1214.2ms`），`canvasPause=3ms` | `false` | **PASS** |
| **Run 1 结算与持久化** | 标题 `"止步第 5/5 层 · 败于「瘴蚀兽」"`，揭晓 4 张新入谱卡片（`墨印兽 / 玉印兽 / 龛烬兽 / 淤蚀兽`），`unlockDing=true (visible=true)` 解锁 `[starter_seal_stele, relic_start_night_lantern]`；`run.v1=null`；`meta=ok (runsAttempted=1, codex=7/60, lastRunSummary=true)` | `false` | **PASS** |
| **`[B]` 归灯据点 + 编队 + F5** | 阵容快换 `ember_candle -> seal_stele`（`[echo_eave, corrode_moss, seal_stele]`），装备刚解锁的 `relic_night_lantern`（`夜巡竹灯`）；未解锁筹码点击详情展示 `"未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（7/12）"`，`emojiLock=false/false`；F5 刷新后自动重开据点且完整保留阵容、开局遗物与 4 张收获摘要（`harvestPreservedAcrossF5=true`, `preservedLoadout=true`） | `false` | **PASS** |
| **Run 2 (`seed=20261129`) 出征与中段 F5** | `[Enter]` 出征种子与哈希 `b90f2df90d594e977198f5183126c066` 精确对齐，`preRunBaseline=true` 含 `unbound=[seal_stele]`；1F 6 步处中段 F5 恢复无据点弹窗，`rewritten=true`，`hash=b0a3bb88a39bea1d77e5c0430dbd1e2d`，`preReload(26帧,60Hz)` vs `postReload(1,493帧,60Hz)` `hzDrift=0%`，`reloadPause=663ms`、`canvasPause=1ms` 精确扣减 | `false` | **PASS** |
| **Run 2 全程结果与结算** | 推进至 **第 3/5 层**（`steps=223`，胜 `10/12` 战，结契 `1/2`，遗物 `6` 件，宝库 `2`，机关 `1`，主题 `[standard_lantern, stele_mist, patrol_lantern]`，`pactHints=46`，`chasePillLeaks=0/80`，败于 `seal_brand@F3`「烙印兽」）；`hash=fa471412a5993dada78e634e3c1e9673`，`domDigest=745f3c65`；`1,519` 帧 **`max=16.8ms / >20ms=0 / >33.3ms=0 / >50ms=0 / dropped=0 / LongTasks=0`**，`battleEntry=12`（`coldB1=16.7ms / steady=16.8ms`）；结算入谱 `锈蚀兽`（`codex=9/60`），解锁 `[starter_corrode_rust, starter_seal_vermilion]`，`runsAttempted=2` | `false` | **PASS** |

---

## 5. 标准 60Hz 性能、走路平滑度与跨动画确定性（Matrix 2–4 & 隔离视觉采图）

### 5.1 默认 6 模式跨动画确定性与入战节奏（Matrix 2，`seed=42`，`60Hz`，`screenshotsEnabled=false`）

`src/ui/hud.ts:applyBattleHudAlpha` 与 `src/render/battleEntrance.ts:BattleEntranceDirector.update` 保持锁步（理论解锁阈值：普战 `820ms` / 首领 `1200ms` / 精简 `340ms`）：

| 预设 | `finalStateHash` | `domDigest` | 结局（默认 6 模式） | 帧数 / `p99` / `max` / `>50ms` | 入战冷启 B1 / 稳态最大帧 | 入战耗时（普战 / 首领） | 局内 LongTasks / 追击泄漏 |
|---|---|---|---|---|---|---|---|
| `normal` (run1) | `728631484b13aa9f34a330779df7a7db` | `9f082649` | **5F 胜利**（`13/13` 胜，`10` 遗物，`4` 宝库，`6` 机关） | `1,997` / `16.8ms` / **`16.8ms`** / `0` | `16.8ms` / `16.8ms` | `822.8–832.2ms` / `1210.6–1212.9ms` | `0` / `0/56` |
| `normal` (run2) | `728631484b13aa9f34a330779df7a7db` | `9f082649` | **5F 胜利**（同上） | `1,969` / `16.8ms` / **`16.8ms`** / `0` | `16.8ms` / `16.8ms` | `825.7–832.4ms` / `1212.8–1213.6ms` | `0` / `0/56` |
| `os-reduced` | `728631484b13aa9f34a330779df7a7db` | `9f082649` | **5F 胜利**（同上） | `1,950` / `16.8ms` / **`16.8ms`** / `0` | `16.8ms` / `16.8ms` | `825.7–832.6ms` / `1211.6–1211.7ms` | `0` / `0/56` |
| `ui-reduced` | `728631484b13aa9f34a330779df7a7db` | `9f082649` | **5F 胜利**（同上） | `1,701` / `16.8ms` / `33.3ms` / `0` | `33.3ms` / `16.8ms` | `342.6–375.3ms`（比完整快 ~58%） | `0` / `0/56` |

- **4/4 路完全确定性**：`normal×2 / os-reduced / ui-reduced` 产出 **100% 字节一致的 `finalStateHash` 与 `domDigest`**，`steps=377`、`pacts=6/11`、`pactHints=10`、`chasePillLeaks=0/56 × 4 = 0/224`。

### 5.2 `?legacy=1` 回退路径实测（Matrix 3，`seed=42`，`60Hz`，`screenshotsEnabled=false`）

| 路径 | 结局 | 步数 / 胜战 / 结契 / 遗物 / `pactHints` | `finalStateHash` / `domDigest` | 帧数 / `p99` / `max` / `>50ms` | 入战冷启 B1 / 稳态 | LongTasks / 追击泄漏 |
|---|---|---|---|---|---|---|
| `?legacy=1`（仅基础 2 模式） | **5F 胜利** | `327` / `17/17` / `4/9` / `9` / `34` | `256b2a77270b40b5ee0ac3386e088bda` / `8cbbab9a` | `2,561` / `16.8ms` / `33.4ms` / `0` | `16.8ms` / `16.8ms`（普战 `824.1–835.1ms`，首领 `1209.5–1210.8ms`） | `0` / `0/101` |

### 5.3 10 种子默认 6 模式标准 60Hz 队列（Matrix 4，`screenshotsEnabled=false`）

| 种子 | 结局 | 到达层 | 步数 | 胜/入战 | 结契 | 遗物 / 宝库 / 机关 | `pactHints` | `gameplay` 帧数 | `p99` / `max` / `>20ms` / `>50ms` | 追击泄漏 |
|---|---|---|---|---|---|---|---|---|---|---|
| `1` | 止步 (`corrode_fume@F3`) | 3/5 | 388 | 8/9 | 3/7 | `6` / `2` / `5` | 13 | 1,529 | `16.8` / `33.3ms` / `1` / `0` | `0/55` |
| `7` | **5F 胜利** | **5/5** | 499 | 19/19 | 17/27 | `14` / `5` / `7` | 18 | 2,756 | `16.8` / `33.4ms` / `1` / `0` | `0/89` |
| `13` | 止步 (`corrode_silt@F2`) | 2/5 | 102 | 4/5 | 0/1 | `3` / `1` / `1` | 13 | 609 | `16.8` / `16.8ms` / `0` / `0` | `0/20` |
| `42` | **5F 胜利** | **5/5** | 377 | 13/13 | 6/11 | `10` / `4` / `6` | 10 | 1,924 | `16.8` / `16.8ms` / `0` / `0` | `0/56` |
| `77` | 止步 (`corrode_thorn@F3`) | 3/5 | 185 | 8/9 | 5/10 | `5` / `2` / `2` | 21 | 1,208 | `16.8` / `16.8ms` / `0` / `0` | `0/56` |
| `99` | 止步 (`corrode@F3`) | 3/5 | 325 | 11/12 | 5/9 | `8` / `3` / `3` | 20 | 1,863 | `16.8` / `33.3ms` / `1` / `0` | `0/60` |
| `2025` | **5F 胜利** | **5/5** | 435 | 15/15 | 7/15 | `10` / `3` / `8` | 50 | 2,592 | `16.8` / `33.4ms` / `5` / `0` | `0/113` |
| `2026` | 止步 (`seal_brand@F4`) | 4/5 | 309 | 12/13 | 2/2 | `8` / `3` / `4` | 22 | 1,930 | `16.8` / `33.3ms` / `4` / `0` | `0/61` |
| `8888` | 止步 (`corrode_thorn@F3`) | 3/5 | 171 | 5/6 | 5/7 | `3` / `1` / `1` | 4 | 960 | `16.8` / `33.3ms` / `2` / `0` | `0/30` |
| `9999` | 止步 (`seal_vermilion@F2`) | 2/5 | 150 | 7/8 | 3/8 | `4` / `2` / `1` | 14 | 1,031 | `16.8` / `16.8ms` / `0` / `0` | `0/44` |

- **10 种子默认 6 模式汇总**：通关率 **3/10（30%）**、均层 **3.50F**（`0/10` 1F 猝死、`8/10` 达到 `>=3F`、`4/10` 达到 `>=4F`，且 4 局达 4F+ 均 `0` 次蚀潮涌漫吃伤）、局均 **7.10 件遗物**（合计 `71` 遗物 / `26` 宝库 / `38` 机关 / `185` 次 `pactHints`）；**总计 `16,402` 局内帧全员 `p99=16.8ms`、`max<=33.4ms`、`>50ms=0`、`gameplay LongTasks=0`、`chasePillLeaks=0/584`**。

### 5.4 Canvas2D 走路平滑度（全 15 组 60Hz WalkBurst；24Hz 独立见第 6 节）

涵盖 Matrix 2（3 组）+ Matrix 3（1 组）+ Matrix 4（10 组）+ 隔离采图 V2（1 组）合计 **15 组 60Hz WalkBurst**：
- **rAF 节奏**：全部 `60Hz`，`median=16.7ms`，`max=16.7–16.8ms`；
- **单步（single-step）**：`9` 活跃帧，`mean=5.33px/帧`，`max=5.7–5.71px`；
- **连按 4 格（continuous-hold）**：`34` 活跃帧，`mean=5.65px/帧`，`max=5.71px`；
- **异常计数**：全 15 组均 **`zeroMove=0`、`snap(>=24px)=0`、`rebuilds=0`、`errors=0`、`desync=0`**。

### 5.5 隔离视觉采图验证（V1 + V2，24 张 PNG — 不混入干净性能基准）

为遵守「性能采样与截图采集严格解耦」，24 张单 SHA `4a61bab` 截图由独立命令 `V1`（`--campaign --screenshots=...`）与 `V2`（`--seed=42 --screenshots=...`）生成，均获 **`EXIT=0 PASS`**：
- **`V1`（13 张 `campaign-*` PNG）**：Run 1（`screenshotsEnabled=false`，`2,279` 帧 `max=33.4ms / >50ms=0`）与 Run 2（`screenshotsEnabled=true`，8 张局内截图 + 5 张据点/结算截图，`shotPause=1,331ms`，`reloadPause=673ms`，启用 2-rAF 冷却后 `1,566` 帧实测 `max=16.8ms / >20ms=0 / LongTasks=0`）均自动触发 `PerfNote: mixed screenshotsEnabled` 提示，且 `finalStateHash`（`baee418ed8445acebedc00cdd51bb8d5` / `fa471412a5993dada78e634e3c1e9673`）与 `chasePillLeaks=0/169` 与干净 Matrix 1A **100% 字节一致**。
- **`V2`（11 张 `seed42-normal-run1-*` PNG）**：`screenshotsEnabled=true`（`shotPause=2,138ms`，`1,966` 帧 `max=16.8ms / >20ms=0 / LongTasks=0`），`finalStateHash=728631484b13aa9f34a330779df7a7db`、`domDigest=9f082649`、`chasePillLeaks=0/56` 与干净 Matrix 2 **100% 字节一致**。

---

## 6. 硬件 GPU 24Hz 独立烟测（Matrix 5 — `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> **严禁与第 5 节 60Hz 数据横向混比**：当前宿主无头硬件 GPU 合成器锁频 `24Hz`（中位帧间隔 `41.7ms`），本节仅验证硬件 GPU 路径的确定性、锁步完整性与低帧率门禁表现。

| 指标 | `--seed=42 --gpu` 实测（`git=4a61bab`，`screenshotsEnabled=false`） | 判定 |
|---|---|---|
| **确定性与锁步** | **5/5F 胜利**，`hash=728631484b13aa9f34a330779df7a7db`，`domDigest=9f082649`（与 60Hz **100% 字节一致**），`browserErrors=0`，`desyncErrors=0`，`chasePillLeaks=0/56`，`gameplay LongTasks=0` | **PASS** |
| **走路平滑度（24Hz）** | `1` 组 WalkBurst：`median=41.7ms (24Hz)`，`max=42.1ms`；单步 `9` 帧 `5.33px (max=5.71px)`，连按 `34` 帧 `5.65px (max=5.71px)`，`zeroMove=0`，`snap=0`，`rebuilds=0` | **PASS** |
| **稳态入战（B2–B13）** | 12 场稳态战：`p99=42.1ms`，普战 `805.1–832.1ms`（全 `41.9–42.1ms`），3F/5F 首领 `1245.6ms (max=83.7ms)` / `1206.3ms (max=42.1ms)`，全部低于低帧率阈值 `104.25ms` | **PASS** |
| **冷启首战门禁（B1 `seal_slip`）** | `1,021` 帧总览中 **`coldB1=125.0ms`**（精确 `3 × 41.7ms` 合成器跳帧，`B1 entry=2203.8ms`，`>50ms=3`，**`LongTasks=0`**）超出严格低帧率卡顿阈值 `2.5 × 41.7ms = 104.25ms` | **FAIL（门禁实捕获）** |

- **根因研判**：`gameplay LongTasks=0` 表明主线程 JS 无 `>50ms` 长任务阻塞，属 Windows 无头硬件 GPU 合成器在首场战斗首次触发 Canvas/图层合成管线编译时的 2 个 vsync 跳帧（随后 B2–B13 立即回落至稳定 `41.9–42.1ms`）。已记录至第 7.2 节并通报协作组跟踪，**不放宽 2.5× 门禁阈值**。

---

## 7. 问题闭环台账与当前待关注项

### 7.1 已关闭并经真机 / 回归验证的事项
- **`[CLOSED / 4dd5ab7 + d26e422]` 浏览器默认 6 模式直启 + `?legacy=1` 回退**：`src/save/browserModes.ts:resolveBrowserRunModeFlags` 已上线 `main`，并经本轮 Matrix 1A/2/4（默认 `/`）与 Matrix 3（`?legacy=1`）双路径真机实测 + `tests/regression/closed-bugs-r50-fx-browsermodes-d26e422.test.ts` Guard #1 长期守护。
- **`[CLOSED / R49-B + R50]` 720p 据点三行全显 + 5th 结契筹码 + 3-pass 小地图 + 阻塞弹窗隐藏耳语**：在**同一 SHA `4a61bab`** 上经 [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png)（解锁 `夜巡竹灯` 完整三行）、[seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)（`▲ 契修 +5%` + 暗红 CVD 条件徽章）、[campaign-run2-trap-triggered.png](../tools/playtest/screens/campaign-run2-trap-triggered.png)（3-pass 无裁切小地图）、[seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png)（零耳语露边）全部同版本实拍闭环，并由 `closed-bugs-r50-fx-browsermodes-d26e422.test.ts` Guard #3 与 `tools/playtest/strategy.ts:verifyDomMatchesShadow` 长期锁定。
- **`[CLOSED / 9bc19f6 + 4a61bab]` 独立只读审计 R3 全 4 类 21 项缺陷**：闭环 `tools/playtest/strategy.ts` 默认 6 模式同步、多敌 `scoreBenchCandidate` + 残血/僵局全候选模拟前瞻、R50 `bindingBonusPct` 第 5 筹码提取、`on_enter`/击杀溢出结契防护、4F 蚀潮预警干地待机；闭环 `tools/playtest/probe.ts` & `playthrough.ts` 2-rAF 恢复冷却、中位数 `isLowHz`、暂停窗扣减、`0Hz` 拒绝、非战 LongTask/跨跑可比性/首领与普战分池校验；闭环 Audio R6 高优先级 `gainScale` 下限（`0.28`）对齐。

### 7.2 当前剩余待关注项（0 P0 / 0 P1）
- **`[Observe / --gpu 冷启]` 24Hz 硬件 GPU 首战冷启跳帧（Matrix 5）**：`--seed=42 --gpu` 仅在 B1 出现 `125.0ms`（3×vsync、`LongTasks=0`、`B1 entry=2203.8ms`），稳态 B2–B13 稳定 `42ms`；建议 `@mon-fx`/`@mon-ui` 评估是否在开局预热阶段补充首次战中遮罩/画布合成暖机（60Hz `software-60hz` 下 `coldB1=16.8–33.3ms` 无影响）。
- **`[Observe / UI P2 — @mon-ui R51-B/C 已立案]` 战中第 1 回合居中横幅瞬时压住前排敌方立绘 & 宝库卡片底距微不齐**：实拍 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)、[campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) 与 [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png) 确认视觉现象，不阻塞交互，待 `@mon-ui` R51 落地后复拍验证。
- **`[Track / 跨组]` 后续接入验证**：待 `@mon-ui` R51 接通 `battleRewardMode` 弹窗与 `altarMode` 浏览器入口后补齐机器人实机路径；另本轮复验期间 `github/main` 已先后推进至 `7dae200`（`16:22`，`dev-world @ 2ffb299`）、`b5ecbf6`（`dev-boss @ 60decb0`）与 `2d456a0`（Core R33），将在本单 SHA `4a61bab` 报告提交后立即同步合并并复验。

---

## 8. 实机截图索引（全 24 张，单 SHA `4a61bab`）

- **据点整夜战役 V1（13 张）**：[basecamp-initial](../tools/playtest/screens/campaign-basecamp-initial.png) · [basecamp-configured (720p 夜巡竹灯三行全显)](../tools/playtest/screens/campaign-basecamp-configured.png) · [basecamp-after-f5](../tools/playtest/screens/campaign-basecamp-after-f5.png) · [run1-settlement (5/5层 +4入谱)](../tools/playtest/screens/campaign-run1-settlement.png) · [run2-explore-start](../tools/playtest/screens/campaign-run2-explore-start.png) · [run2-battle-ready](../tools/playtest/screens/campaign-run2-battle-ready.png) · [run2-shrine (无耳语露边)](../tools/playtest/screens/campaign-run2-shrine.png) · [run2-vault (无耳语露边)](../tools/playtest/screens/campaign-run2-vault.png) · [run2-trap-triggered (3-pass 小地图)](../tools/playtest/screens/campaign-run2-trap-triggered.png) · [run2-floor-2](../tools/playtest/screens/campaign-run2-floor-2.png) · [run2-floor-3](../tools/playtest/screens/campaign-run2-floor-3.png) · [run2-final](../tools/playtest/screens/campaign-run2-final.png) · [run2-settlement (3/5层 9/60入谱)](../tools/playtest/screens/campaign-run2-settlement.png)
- **默认 6 模式 `seed=42` 5F 通关 V2（11 张）**：[explore-start](../tools/playtest/screens/seed42-normal-run1-explore-start.png) · [battle-ready](../tools/playtest/screens/seed42-normal-run1-battle-ready.png) · [shrine](../tools/playtest/screens/seed42-normal-run1-shrine.png) · [vault (无耳语露边)](../tools/playtest/screens/seed42-normal-run1-vault.png) · [trap-triggered](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png) · [floor-2 (碑雾)](../tools/playtest/screens/seed42-normal-run1-floor-2.png) · [floor-3 (巡灯×2)](../tools/playtest/screens/seed42-normal-run1-floor-3.png) · [boss-battle (R50 契修+5% / CVD)](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) · [floor-4 (蚀渊暗渠)](../tools/playtest/screens/seed42-normal-run1-floor-4.png) · [floor-5 (幽鸣钟廊)](../tools/playtest/screens/seed42-normal-run1-floor-5.png) · [final (5F 凯旋归夜)](../tools/playtest/screens/seed42-normal-run1-final.png)
