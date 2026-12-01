# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、19 局真机试玩（含 16 组走路采帧：15 组 60Hz + 1 组 24Hz）、确定性哈希、性能采样与 26 张实机截图，均产自同一干净非 `-dirty` 提交 **`05d2787`**（合入 `github/main @ ec43429`：`Batch 6A+6B` **`60` 夜兽 / `132` 技能 / `96` 遗物 / `96` 词条 / `102` 遭遇**、`mon-ui` R48+R49、`mon-world` 3F–5F 定向走廊 / 精英试炼间 / FOV 与血契祭坛修复、`mon-core` `battleRewardMode` 与纯图鉴结契 `-1`、`mon-fx` R2/R3）。
> **实机环境**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788` · 标准 60Hz 口径为 `software-60hz (gpuDisabled=true, measuredHz=60Hz)`；硬件 GPU 口径 `hardware-gpu (gpuDisabled=false, measuredHz=24Hz)` 严格独立分表并标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`main @ ec43429` / `dev-qa @ 05d2787`）明显比上一版基线（`main @ 41c0e24` / `5cee3dd` 与 `78f1950`）更好玩，且稳定性与 60Hz 帧稳定性无任何退化（19 局 `0` 浏览器报错、`0` DOM 失步、`0/1,179` 追击徽章泄漏〔Matrix 1–5 分别为 `0/144`、`0/168`、`0/133`、`0/692`、`0/42`〕、`0` 局内 LongTasks、60Hz 10 种子队列 13,847 帧全程 `max=16.8ms`）。**

4 项可复核实机证据：
1. **战中结契从「凭感觉」变成「可读可学的战术引导」**：R48-A `pactSetupHint` 在实机高频触发（据点战役 `9+40` 次、三模式 `seed=42` `21` 次、10 种子队列 `270` 次），如 [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) 直接给出 `◇ 提契：切[2]苔蚀兽→[L]冷苔润契 (+21%) · 遭克慎入`，兼顾提契收益与五行避险。
2. **5 层地牢具备鲜明的视觉分层与规则节奏**：`mon-world` 3F–5F 定向走廊铺装与 `?floorTheme=1` 联调落地，从 1F 残灯、2F `碑雾·视野5`、3F 镇碑古庭石板廊与 `巡灯×2`（[seed42-normal-run1-floor-3.png](../tools/playtest/screens/seed42-normal-run1-floor-3.png)）、4F 蚀渊暗渠泄水栅格与 `蚀潮·平/警/涌`（[seed42-normal-run1-tide-surge.png](../tools/playtest/screens/seed42-normal-run1-tide-surge.png)）到 5F 幽鸣钟廊紫铜同心纹与 `钟响·警+1`（[seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png)），叠加藏器宝库与廊道机关，跑图决策密度显著高于旧版。
3. **构筑多样性与局外正反馈跃升**：内容扩至 `60` 兽 / `132` 技 / `96` 遗物 / `96` 词条 / `102` 遭遇，据点战役 Run 2 实机入谱 `5→12/60`（含本局新入谱夜兽 `淤蚀兽 / 泉烬兽 / 篆印兽 / 瘴蚀兽 / 鉴印兽` 等）并一次解锁 `夜巡竹灯 / 锈蚀兽 / 朱印兽 / 朱砂契绳 / 灰烬深夜` 5 项局外内容（[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)）；三模式 `seed=42` 实拾 `炉灰契带 / 玄铁壁盾`（Batch 6B 新遗物）以及 `朱焰铜爵 / 清磬契绶 / 蚀盐陶罐` 等 11 件遗物直通 5F 胜利（[seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png)）。
4. **720p 可读性彻底收口**：`@mon-ui` R49-B 闭环了此前报出的 2 项视觉 P2（720p 据点开局遗物说明多行无截断、探索阻塞弹窗开启时自动隐藏背景 `.nc-whisper-bar`），实拍 [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png) 与 [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) 零半截耳语露边。

> **唯一体验落差提醒（`05d2787` / `ec43429` 时点产品决策项）**：藏器宝库、廊道机关与 5 层主题规则（`vaultMode`、`trapMode`、`floorThemeMode`）在三模式实机验证（Matrix 3）中显著提升了可玩性，但在此基线版本浏览器默认启动尚未开启（仍需 `?vault=1&trap=1&floorTheme=1`）；另 `dedupeFloorEncounters`（同层遭遇去重）目前仅经无头模拟与存档回归单测验证，尚未接入浏览器 URL 参数或在 Matrix 3 真机启用。建议产品确认后在浏览器入口默认启用成熟模式并保留显式关闭参数，无头 `createRun()` 保持默认关闭。

---

## 2. 自动化门禁与 Red-Before / Green-After 实证（`05d2787`）

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **146/146 文件，`1,562/1,562` PASS**（`207.45s`，含 10 个回归守卫文件 `85/85` + `sim-core.test.ts` `16/16` 原创/架构红线） |
| 生产构建 | `npm run build` | **PASS**（`440ms`，`dist/assets/index-SLFPb6ac.js` `2,550.39 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `785/785 PASS` `6949ae01839b5cfd` + Part 2 `7/7 ZERO-DIFF` `361c52cbedaed1b6`） |
| 独立红队审查 | `RedTeam R6 & Audit-Fix Auditor` | **`VERDICT: APPROVE`**（0 P0 / 0 P1 / 4 非阻塞 P2 观察） |

**最大提交 `05d2787`（10 文件 `+2,809/-140`）隔离 worktree 改前挂 / 改后过实证**：
- **改前（`05d2787~1` = `a59c2ed` 生产代码 + `05d2787` 测试）**：`BEFORE_EXIT=1` — **`3 failed | 49 passed (52)`**：
  1. `playtest-bot-integrity.test.ts` `#21`：`createShadowRun(42, 5, { floorThemeMode: true }).floorThemeMode` 返回 `undefined`（未透传 `floorThemeMode`）；
  2. `playtest-bot-integrity.test.ts` `#22`：`decideBattleAction` 在 `seed=7` 首战触发 `switch_pact_setup_to_slot_2`（将木系 `苔蚀兽` 切入 `锈蚀兽[金]+炽烬兽[火]` 克制面送死）；
  3. `playtest-bot-integrity.test.ts` `#23`：`validateBattleEntries([normal 60Hz, ui-reduced 48Hz], 'both')` 漏放 48Hz `[LOW-HZ]` 与 60Hz 混比（返回空错）。
- **改后（`05d2787` 全量代码 + 测试）**：`AFTER_EXIT=0` — **`52/52 passed`**（`822ms`）。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=05d2787`）

全部 5 组命令均在干净工作区（`git status --porcelain` 为空、`git=05d2787`）顺序跑完，**全部 `Status: PASS`**，**0 浏览器报错 / 0 DOM 失步 / 0 追击徽章泄漏**：

1. **Matrix 1 — 据点整夜持久化战役（2 连夜 + 两次 F5 刷新）**：
   `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --screenshots=tools/playtest/screens --port=16788`
2. **Matrix 2 — 跨动画确定性（4 路对比：`normal×2 / os-reduced / ui-reduced`）**：
   `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --motion=both --verify-determinism --port=16788`
3. **Matrix 3 — 三探索模式全开（宝库 + 机关 + 5 层主题规则）**：
   `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=42,2026 --trap --vault --floor-theme --screenshots=tools/playtest/screens --port=16788`
4. **Matrix 4 — 10 种子标准 60Hz 队列**：
   `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=1,7,13,42,77,99,2025,2026,8888,9999 --port=16788`
5. **Matrix 5 — 硬件 GPU 24Hz 独立烟测（严格隔离）**：
   `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --gpu --port=16788`

---

## 4. 从据点开始的整夜持久化战役明细（Matrix 1，`60Hz`）

| 阶段 | 实测结果与关键数据 | 状态 |
|---|---|---|
| **Run 1 (`seed=20261128`)** | 推进至 **第 3/5 层**（`steps=160`，胜 `7/8` 战，结契 `2/4`，遗物 `3` 件，`pactHints=9`，`chasePillLeaks=0/44`，败于 `echo_tide@F3`「汐鸣兽」）；`hash=bae799a6f0504e690ebb388219e808a7`，`domDigest=d3605a11`；`984` 帧全程 `max=16.8ms / >20ms=0 / LongTasks=0` | **PASS** |
| **Run 1 结算与持久化** | 揭晓 2 张新入谱卡片（`漏鸣兽 / 燧鸣兽`），解锁提示条 `ding=true` 解锁 `starter_seal_stele, starter_echo_well`；`run.v1=null`；`meta=ok (runsAttempted=1, codex=5/60)` | **PASS** |
| **`[B]` 归灯据点 + 编队 + F5** | 阵容快换 `ember_candle -> seal_stele`（`[echo_eave, corrode_moss, seal_stele]`），未解锁筹码点击详情展示 `未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（5/12）`，`emojiLock=false/false`；F5 后自动重开据点且完整保留阵容与收获摘要 | **PASS** |
| **Run 2 (`seed=20261129`) 出征与中段 F5** | `[Enter]` 出征种子与哈希 `37c7aa84d02dd21f6d13690ffa844001` 精确对齐，`preRunBaseline` 含 `unbound=[seal_stele]`；1F 6 步处中段 F5 恢复无据点弹窗，`postReloadSaveRewritten=true`，`preReload(26帧,60Hz)` vs `postReload(2248帧,60Hz)` `hzDrift=0%`，`reloadPause=672ms` 精确扣减 | **PASS** |
| **Run 2 全程结果与结算** | 深入 **第 5/5 层**（`steps=365`，胜 `16/18` 战，结契 `6/10`，遗物 `7` 件，`pactHints=40`，`chasePillLeaks=0/100`，败于 `corrode_fume@F5`「瘴蚀兽」）；`hash=b23e11044ddd6abcf20b929e7f1396d7`；`2,274` 帧 `p99=16.8ms / max=33.4ms / >50ms=0 / LongTasks=0`；**兽谱 `5→12/60 (+7)`，解锁 5 项（`relic_start_night_lantern / starter_corrode_rust / starter_seal_vermilion / relic_start_vermilion_cord / difficulty_ashen`）** | **PASS** |

---

## 5. 标准 60Hz 性能、走路平滑度与跨动画确定性（Matrix 2–4）

### 5.1 入战演出节奏与跨动画确定性（Matrix 2，`seed=42`，`60Hz`）

`src/ui/hud.ts:applyBattleHudAlpha` 已按 R46-B 统一为 `hudAlpha < 1` 期间锁定输入（与 `src/render/battleEntrance.ts:BattleEntranceDirector.update` 对齐，理论解锁阈值：普战 `820ms` / 首领 `1200ms` / 精简 `340ms`）：

| 预设 | `finalStateHash` | `domDigest` | 结局 | 帧数 / `p99` / `max` / `>50ms` | 入战冷启 B1 / 稳态最大帧 | 普战入战耗时 | 局内 LongTasks |
|---|---|---|---|---|---|---|---|
| `normal` (run1) | `1179b8b74ef7685af4e71becb178d0be` | `8237fb99` | 3F (`6/7`胜) | `974` / `16.8ms` / `16.8ms` / `0` | `16.8ms` / `16.8ms` | `828.9–830.3ms`（3F首领 `1214.5ms`） | `0` |
| `normal` (run2) | `1179b8b74ef7685af4e71becb178d0be` | `8237fb99` | 3F (`6/7`胜) | `972` / `16.8ms` / `16.8ms` / `0` | `16.8ms` / `16.8ms` | `826.5–831.1ms`（3F首领 `1211.1ms`） | `0` |
| `os-reduced` | `1179b8b74ef7685af4e71becb178d0be` | `8237fb99` | 3F (`6/7`胜) | `977` / `16.8ms` / `16.8ms` / `0` | `16.8ms` / `16.8ms` | `828.5–831.4ms`（3F首领 `1214.2ms`） | `0` |
| `ui-reduced` | `1179b8b74ef7685af4e71becb178d0be` | `8237fb99` | 3F (`6/7`胜) | `733` / `16.8ms` / `33.4ms` / `0` | `33.4ms` / `16.8ms` | `345.1–363.9ms`（比完整快 ~58%） | `0` |

- **4/4 路完全确定性**：同种子复跑与 3 种动画预设产生 **100% 一致的 `finalStateHash` 与 `domDigest`**，4 局追击徽章泄漏均为 `0/42`（合计 `0/168`）。
- **Canvas2D 走路平滑度（全 15 组 60Hz WalkBurst：Matrix 2 的 3 组 + Matrix 3 的 2 组 + Matrix 4 的 10 组；Matrix 5 的 1 组 24Hz 独立见第 6 节）**：单步均速 `5.33px/帧`（9 帧，`max=5.71px`）、连按 4 格均速 `5.65px/帧`（34 帧，`max=5.71px`），**全 15 组 `zeroMove=0`、`snap(>=24px)=0`、`rebuilds=0`**。

### 5.2 三探索模式全开实测（Matrix 3：`--vault --trap --floor-theme`，`60Hz`）

| 种子 | 结局 | 步数 / 胜战 / 结契 / 遗物 | 宝库 / 机关 / 蚀潮涌漫 | 实测走通的楼层主题（每步 DOM 锁步） | `p99` / `max` / `>50ms` / LongTasks / 追击泄漏 |
|---|---|---|---|---|---|
| `42` | **5F 胜利** | `439` / `16/16` / `2/6` / `11` | `5` 宝库 / `5` 机关 / `1` 次涌漫（`-6hp`） | `standard_lantern → stele_mist → patrol_lantern → corrode_tide → bell_echo` | `16.8ms` / `33.4ms` / `0` / `0` / `0/76` |
| `2026` | 3F 止步 (`corrode_rust@F3`) | `300` / `10/11` / `7/10` / `9` | `3` 宝库 / `4` 机关 / `0` | `standard_lantern → stele_mist → patrol_lantern` | `16.8ms` / `16.8ms` / `0` / `0` / `0/57` |

### 5.3 10 种子标准 60Hz 队列（Matrix 4）

| 种子 | 结局 | 到达层 | 步数 | 胜/入战 | 结契 | 遗物 | `pactHints` | `gameplay` 帧数 | `p99` / `max` / `>20ms` | 追击泄漏 |
|---|---|---|---|---|---|---|---|---|---|---|
| `1` | 止步 (`echo_drum@F4`) | 4/5 | 232 | 13/14 | 2/7 | 4 | 40 | 1,738 | `16.8` / `16.8ms` / `0` | `0/82` |
| `7` | 止步 (`ember_candle@F1`) | 1/5 | 48 | 0/2 | 0/0 | 1 | 0 | 179 | `16.8` / `16.8ms` / `0` | `0/8` |
| `13` | **5F 胜利** | **5/5** | 459 | 16/16 | 8/14 | 8 | 60 | 2,369 | `16.8` / `16.8ms` / `0` | `0/122` |
| `42` | 止步 (`seal_vermilion@F3`) | 3/5 | 213 | 6/7 | 6/10 | 4 | 9 | 970 | `16.8` / `16.8ms` / `0` | `0/42` |
| `77` | 止步 (`corrode_thorn@F3`) | 3/5 | 248 | 7/8 | 5/8 | 3 | 21 | 1,126 | `16.8` / `16.8ms` / `0` | `0/49` |
| `99` | **5F 胜利** | **5/5** | 365 | 16/16 | 9/18 | 6 | 39 | 2,255 | `16.8` / `16.8ms` / `0` | `0/133` |
| `2025` | **5F 胜利** | **5/5** | 427 | 18/18 | 5/12 | 7 | 56 | 2,521 | `16.8` / `16.8ms` / `0` | `0/131` |
| `2026` | 止步 (`seal_jade@F4`) | 4/5 | 269 | 12/13 | 6/12 | 3 | 28 | 1,670 | `16.8` / `16.8ms` / `0` | `0/69` |
| `8888` | 止步 (`ember_forge@F2`) | 2/5 | 125 | 6/7 | 6/12 | 2 | 17 | 874 | `16.8` / `16.8ms` / `0` | `0/49` |
| `9999` | 止步 (`ember_spring@F1`) | 1/5 | 23 | 0/2 | 0/0 | 1 | 0 | 145 | `16.8` / `16.8ms` / `0` | `0/7` |

- **10 种子汇总**：通关率 **3/10（30%）**、均层 **3.30F**（5/10 达到 ≥4F、7/10 达到 ≥3F、0 局 1F 首战即死），**总计 13,847 局内帧全部 `<= 16.8ms`（`>20ms=0`、`>33.3ms=0`、`>50ms=0`、`LongTasks=0`、`chasePillLeaks=0/692`）**。

---

## 6. 硬件 GPU 24Hz 独立烟测（Matrix 5 — `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> **严禁与第 5 节 60Hz 数据横向混比**：当前宿主无头硬件 GPU 合成器锁频约 `24Hz`（中位帧间隔 `42.3ms`），本表仅验证硬件 GPU 路径的稳定性、确定性与零主线程 LongTask。

| 指标 | `--seed=42 --gpu` 实测（`git=05d2787`） | 判定 |
|---|---|---|
| 确定性与锁步 | `hash=1179b8b74ef7685af4e71becb178d0be`，`domDigest=8237fb99`（与 60Hz **100% 字节一致**），`browserErrors=0`，`desyncErrors=0`，`chasePillLeaks=0/42` | **PASS** |
| 帧节奏（24Hz） | `590` 帧，`median=42.3ms (24Hz)`，`p95=42.9ms`，`p99=43.0ms`，`max=85.2ms`（仅 B1 冷启 1 次 1-vsync 跳帧，远低于对称阈值 `105.75ms`），`LongTasks=0` | **PASS** |
| 入战稳态（B2–B7） | `coldB1=85.2ms`，**稳态 B2–B7 `max=42.6–43.2ms`**（6 场全稳无掉帧），入战耗时 `843.9–846.1ms`（3F 首领 `1225.4ms`） | **PASS** |
| 走路平滑度 | 单步 `9` 帧均速 `5.33px`，连按 4 格 `34` 帧均速 `5.65px`，`snap=0`，`rebuilds=0` | **PASS** |

---

## 7. 问题闭环台账与当前待关注项

### 7.1 已关闭并经真机 / 回归验证的事项
- **`[CLOSED / R49-B]` 720p 据点开局遗物说明截断（原 P2 #1）**：`src/ui/baseCampOverlay.ts` 改为结构化三行 `nc-basecamp-loadout-detail--structured` 并在 `src/ui/styles.css` 720p / 1024×640 媒体查询显式解除 `-webkit-line-clamp`（已在 `a16adad` 实拍解锁态验证三行全显，并由 `tests/regression/closed-bugs-r48-r49-batch6a-a16adad.test.ts` Guard #5 长期守护）。
- **`[CLOSED / R49-B]` 探索阻塞弹窗背后 `.nc-whisper-bar` 露半截（原 P2 #2）**：`src/ui/hud.ts` 在 `shrineOffer / sanctuaryPrompt / pendingVault` 任一弹窗开启时隐藏 `.nc-whisper-bar`；经实拍 [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png) / [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) 视觉闭环，并由 `tools/playtest/strategy.ts:verifyDomMatchesShadow` 与 Guard #5 行为化 `mountHud` 守卫双重锁死。
- **`[CLOSED / R46-C]` 离线纹理预热**：`src/scenes/ExploreScene.ts:ExploreScene.prewarmFloorAssets` 与 `src/render/battleEntrance.ts:BattleEntranceDirector.prewarm` 已合入 `main`，60Hz `normal` / `os-reduced` 预设 B1 冷启稳定 `16.8ms`，`ui-reduced` 预设 B1 `33.4ms`、稳态 B2–B7 稳定 `16.8ms`（全程 `>50ms=0`）；24Hz `--gpu` 稳态 B2–B7 零掉帧。
- **`[CLOSED / R46-B]` `hudAlpha < 1` 输入锁对齐**：`src/ui/hud.ts:applyBattleHudAlpha` 与 `src/scenes/ExploreScene.ts:ExploreScene.isBattleEntranceInputLocked` / `ExploreScene.dispatch` 已完全对齐，入战解锁时间 `820/1200/340ms` 实测 `0` 失步。
- **`[CLOSED / 05d2787]` 试玩机器人与性能探针 4 类自查缺陷**：闭环 `switch_pact_setup` 五行送死、`calm_hostility` 误算 `floorHostility`、4F `corrode_tide` 预警步踩水、统一 `CANONICAL_MIN_60HZ = 50` 与 `>=20%`/跨 50Hz 判错、原子化 `getTelemetrySegment()`、`verifyCanvasNonBlank` 暂停采样与 `gitSha -dirty` 溯源。

### 7.2 当前剩余待关注项（0 P0 / 0 P1）
- **`[Product / 待拍板]` 浏览器默认开启成熟探索模式**：`vaultMode + trapMode + floorThemeMode` 现已在真机全绿（Matrix 3 `seed=42` 5F 通关且 `0` 性能退化）；`dedupeFloorEncounters` 已在无头模拟与存档回归单测全绿（尚未接入浏览器 URL 参数）。建议拍板后在浏览器入口默认启用并保留显式关闭参数。
- **`[Track / 跨组]` `battleRewardMode` UI 联调（`@mon-ui` R51）**：核心契约（`state.phase === 'explore'` + `pendingBattleReward`）已由 `tests/regression/closed-bugs-r48-r49-batch6a-a16adad.test.ts` Guard #3 全覆盖，待 `@mon-ui` 接入弹窗后本组补入 `?battleReward=1` 机器人真机闭环。
- **`[Observe / 平衡观察]` 1F 高压遭遇（`src/data/encounters.ts:enc_f1_elite_rust` 等）**：10 种子中仍有 2 局（`seed=7`、`seed=9999`）在 1F 遭遇两连高压战止步（无 1F 首战即死），属正常 Roguelike 早期波动，持续跟踪后续 `Batch 6C`（120 遭遇）合入后的 10 种子分布。

---

## 8. 实机截图索引（全 26 张，单 SHA `05d2787`）

- **据点整夜战役（14 张）**：[basecamp-initial](../tools/playtest/screens/campaign-basecamp-initial.png) · [basecamp-configured](../tools/playtest/screens/campaign-basecamp-configured.png) · [basecamp-after-f5](../tools/playtest/screens/campaign-basecamp-after-f5.png) · [run1-settlement](../tools/playtest/screens/campaign-run1-settlement.png) · [run2-explore-start](../tools/playtest/screens/campaign-run2-explore-start.png) · [run2-battle-ready (R48 遭克慎入)](../tools/playtest/screens/campaign-run2-battle-ready.png) · [run2-shrine (R49-B 无耳语露边)](../tools/playtest/screens/campaign-run2-shrine.png) · [run2-floor-2](../tools/playtest/screens/campaign-run2-floor-2.png) · [run2-floor-3](../tools/playtest/screens/campaign-run2-floor-3.png) · [run2-boss-battle](../tools/playtest/screens/campaign-run2-boss-battle.png) · [run2-floor-4](../tools/playtest/screens/campaign-run2-floor-4.png) · [run2-floor-5](../tools/playtest/screens/campaign-run2-floor-5.png) · [run2-final](../tools/playtest/screens/campaign-run2-final.png) · [run2-settlement (5/5层 12/60入谱)](../tools/playtest/screens/campaign-run2-settlement.png)
- **三探索模式全开 `seed=42` 5F 通关（12 张）**：[explore-start](../tools/playtest/screens/seed42-normal-run1-explore-start.png) · [battle-ready](../tools/playtest/screens/seed42-normal-run1-battle-ready.png) · [shrine](../tools/playtest/screens/seed42-normal-run1-shrine.png) · [vault (R49-B 无耳语露边)](../tools/playtest/screens/seed42-normal-run1-vault.png) · [trap-triggered](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png) · [floor-2 (碑雾)](../tools/playtest/screens/seed42-normal-run1-floor-2.png) · [floor-3 (巡灯×2 + 石板廊)](../tools/playtest/screens/seed42-normal-run1-floor-3.png) · [boss-battle](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) · [floor-4 (暗渠 + 蚀潮)](../tools/playtest/screens/seed42-normal-run1-floor-4.png) · [tide-surge (蚀潮·涌 -6hp)](../tools/playtest/screens/seed42-normal-run1-tide-surge.png) · [floor-5 (钟廊 + 钟响·警+1)](../tools/playtest/screens/seed42-normal-run1-floor-5.png) · [final (5F 凯旋归夜)](../tools/playtest/screens/seed42-normal-run1-final.png)
