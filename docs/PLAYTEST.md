# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、18 局干净性能基线真机试玩（`screenshotsEnabled=false`，含 17 局 60Hz + 1 局独立 24Hz `--gpu`）、3 局隔离视觉采图真机复跑（`V1` + `V2`，与干净基线 100% 同哈希）、16 组走路采帧（15 组 60Hz + 1 组 24Hz，全部 `lt=0`）、确定性哈希与 **29 张**实机截图，均产自同一干净非 `-dirty` 提交 **`220d225`**（合入 `github/main @ ac13c66`：浏览器默认 7 模式直启含战后择遗 `battleRewardMode` `717a7cd`、UI R51 战后择遗弹窗 / `[0]` 仅结契入谱 / 第 1 回合横幅避让 / 等高卡片 / 纯合成层 `transform: scaleX` 血条 `b143ba5`、3F 首领真·2 回合蓄力 `b5ecbf6`、夜行志 R2 + 跨设备备份码 `5c465ae`、Core R33/R34 与首领败因归属 `2d456a0`/`5019158`、World 5F 幽鸣钟廊声纹地面 / 古坛无怪房 / 宝库哨兵间距 / 陷阱显形根治 `7dae200`/`ac13c66`）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。标准 60Hz 口径为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false)`；硬件 GPU 24Hz 烟测严格独立于第 6 节并标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`；视觉截图采集（`V1`/`V2`）严格独立于第 5.5 节与第 8 节，**不与干净性能基线混比**。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`main @ ac13c66` / `dev-qa @ 220d225`）明显比上一版基线（`main @ cdc4134` / `dev-qa @ 4a61bab`）更好玩、画面更干净且 60Hz 帧稳显著回升——默认 7 模式（原生开启精锐/镇守战后择遗）让据点战役两连夜直通双 5/5F 凯旋（兽谱 `0 → 20/60`、解锁 13 项局外内容），10 种子均层升至 `3.60F` 且 Matrix 4（10 种子）超 `20ms` 掉帧数直降 `86%`（`14 → 2` 帧），全 17 局干净 60Hz `31,974` 帧合计 `>20ms=7 / p99=16.8ms / max<=33.4ms / >50ms=0 / LongTasks=0 / chasePillLeaks=0/1,314 / 0 报错 / 0 失步`；独立 24Hz `--gpu` 烟测仍诚实检出首战冷启 `125.0ms` 帧尖峰（详见第 6 节）。**

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`4a61bab` / `main @ cdc4134`） | 当前单 SHA（`220d225` / `main @ ac13c66`） | 变化结论 |
|---|---|---|---|
| **浏览器默认 `/` 模式** | 默认 6 模式（无战后择遗） | **默认 7 模式直启**（新增 `battleRewardMode` 精锐/镇守战后择遗，保留 `?legacy=1` / `?battleReward=0` 回退） | **构筑回报跃升**：打精英/首领即刻 2–3 选 1 择遗 |
| **自动化门禁规模** | `161` 文件 / `1,747` 用例 PASS | **`171` 文件 / `1,868` 用例 PASS**（`tsc=0`, `vite build 401ms`, `parity 739/739 + 7/7 ZERO-DIFF`） | **+10 文件 / +121 用例**，零红线违例 |
| **据点持久化战役（2 连夜）** | Run 1 5F 止步、Run 2 3F 止步（`0/2` 胜，终局兽谱 `9/60`） | **Run 1 + Run 2 双 5/5F 凯旋（`2/2` 胜，终局兽谱 `20/60`，累计解锁 13 项含双高阶难度）** | **局内外正反馈大幅增强** |
| **10 种子默认入口推进分布** | 胜 `3/10`、均层 `3.50F`、`>=3F` `8/10`、`>=4F` `4/10`、`1F` 猝死 `0/10` | 胜 **`3/10`**、均层 **`3.60F`**、`>=3F` `7/10`、**`>=4F` `5/10`**、`1F` 猝死 **`0/10`** | **均层与深层（`>=4F`）同步抬升**，保持 30% 健康挑战度 |
| **10 种子局均遗物 / 宝库 / 机关** | `7.10` 遗物（`71` 件 / `26` 宝库 / `38` 机关） | **`9.60` 遗物**（`96` 件 / `27` 宝库 / `35` 机关） | **构筑成型 +35%**，精锐/镇守战后择遗驱动显著 |
| **4F `corrode_tide` 涌漫吃伤** | 5 个独立种子（60Hz 9 局 + 隔离 24Hz 1 局）`0` 次 | **7 个独立种子**（`20261128 / 20261129 / 1 / 7 / 42 / 77 / 99`：60Hz 11 局 + 隔离 24Hz 1 局）**全程 `0` 次** | 预警步干地待机与非精英干路绕行稳定生效 |
| **60Hz 干净基线（`screenshotsEnabled=false`）** | `17` 局 `30,274` 帧 `>50ms=0`（其中 Matrix 4 `16,402` 帧有 `14` 帧 `>20ms` 跨越 `6/10` 种子） | **`17` 局 `31,974` 帧 `>20ms=7 / p99=16.8ms / max<=33.4ms / >50ms=0 / LongTasks=0`**（其中 Matrix 4 `17,128` 帧仅 **`2` 帧 `>20ms`**，**`8/10` 种子全程 `max=16.8ms`**） | **预算全绿且 Matrix 4 单 vsync 掉帧直降 86%（`14 → 2`）**（R51 `transform: scaleX` 收益显著） |
| **24Hz `--gpu` 独立烟测** | 玩法/哈希 PASS，B1 冷启 `125.0ms`（`>104.25ms`）FAIL | 玩法/哈希 100% 一致，B1 冷启仍为 **`125.0ms`**（`>104.25ms`）门禁 FAIL，`LongTasks=0` | 持续跟踪硬件 GPU 首战管线暖机 |

### 1.2 四项可复核的「更好玩」实机证据

1. **默认 7 模式让「打硬仗 → 拿回报」的正反馈闭环立竿见影**：击败 1F/2F 精锐或 3F 镇守后立即弹出等高双卡 `精锐战利择遗`（[campaign-run2-battle-reward.png](../tools/playtest/screens/campaign-run2-battle-reward.png)、[seed42-normal-run1-battle-reward.png](../tools/playtest/screens/seed42-normal-run1-battle-reward.png)），`▲ 增益 / ▼ 代价` 一目了然、可按 `[1]/[2]` 领取或 `[0]/[S]/[Esc]` 跳过且背后零耳语露边。据点战役两夜连胜共拾 `14 + 20` 件遗物，两夜即解开 `渊夜试炼` 与 `灰烬深夜` 2 档高阶难度、7 只新首发夜兽与 4 件开局遗物（共 13 项，[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png)、[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)）。
2. **此前报给 `@mon-ui` 的 2 项战中/弹窗视觉瑕疵已 100% 现场关闭**：实拍 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) 与 [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 确认 `镇守遭遇 · 第 1 回合` 横幅已上移至左上空域、**完全不再压住前排敌方立绘**；同时同屏展示 R51 紧凑态 5 因子结契筹码（`▲契+5%` / `▼契-5%`）、`+1词` 清晰角标与首领破盾教练提示；[seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png) 确认宝库双卡严格等高对齐、底距齐整。
3. **5F 幽鸣钟廊视觉质感跃升 + 据点/结算信息一目了然**：[seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png) 实拍验收 `dev-world @ f4ffa57` 的 5F 三档无缝青铜声纹徽章、边缘石裂、铜绿磨损与铜钉凸钮，彻底消除旧版 5F 房间地面单调感；[campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) 展示 720p 下 `夜巡竹灯` 三行全显 + 底部 `↓ 下滑查看更多夜兽` 脱流提示，结算页清晰区分 `已结契 X/60 · 已目击 Y/60`。
4. **3F 多阶段首领 `f3_abyss` 具备真实压迫感且 60Hz 丝滑不掉帧**：在 10 种子队列中，真实遭遇 `f3_abyss`（`corrode_abyss`）的 `seed=2025`（`death=corrode_abyss@F3`，`11/12` 胜战）全程 `1,673` 帧达成 **`max=16.8ms / >20ms=0 / LongTasks=0`**；常规 3F 镇守 `seed=42`（`ember_kiln`）四路跨动画全部 5F 通关且 `normal×2` 共 `4,385` 帧全程 `max=16.8ms / >20ms=0`。

---

## 2. 自动化门禁与先红后绿实证（`220d225`）

### 2.1 当前单 SHA `220d225` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **171/171 文件，`1,868/1,868` PASS**（`275.14s`，含 11 个 `tests/regression/` 守卫文件 + `sim-core.test.ts` 原创/架构红线） |
| 生产构建 | `npm run build` | **PASS**（`401ms`，`dist/assets/index-2jD54elz.js` `2,764.28 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `739/739 PASS` `15356d3f5c38b740` + Part 2 `7/7 ZERO-DIFF` `361c52cbedaed1b6`） |
| 独立红队审查 | `Quality Deep-Retro Auditor R4` + `RedTeam Audit-R4 Closure Auditor`（R1 检出 2 P1 + 1 P2 → R2 终审） | **`VERDICT: APPROVE`**（`0 P0 / 0 P1 / 0 P2`） |

### 2.2 改前挂 / 改后过实证（`9bc19f6` 隔离 worktree + `220d225` Audit R4）

- **最大提交 `9bc19f6`（9 文件 `+5,303/-338`）独立 worktree 对照**：
  - 改前（`9bc19f6~1` = `10914d3` 生产代码 + `9bc19f6` 4 份测试）：**`BEFORE_EXIT=1`** — **`5 failed | 68 passed (73)`**（`1.79s`：`probe` 2-rAF 冷却 ×2、`#24` 默认模式、`#25` 多敌残血切入后排金系「锈蚀兽」克制面、`#26` `0Hz` 放行）；
  - 改后（`9bc19f6` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`73 passed (73)`**（`1.38s`）。
- **本轮提交 `220d225`（8 文件 `+2,094/-113`）Audit R4 复现测试先红后绿**：
  - 改前（合入 `main @ 717a7cd` 后仅落新测 `#27`/`#28`）：**`RED_EXIT=1`** — **`2 failed | 68 passed (70)`**（`#27` `expected null to be 5` 复现 R51 紧凑筹码正则失配，`#28` `expected undefined to be defined` 复现 0 帧重载段漏报）；
  - 改后（修清全部 Cat-1/2/3 与红队 R1 首领蓄力 `gameover` 边界 Cases D/E/F）：**`VITEST_EXIT=0`** — 3 份回归文件 **`70/70 PASS`**（其中 `playtest-bot-integrity.test.ts` **`51/51 PASS`**），全仓 **`171/171 文件 1,868/1,868 PASS`**。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=220d225`）

全部 7 组命令均在干净工作区（`git status --porcelain` 为空、`git=220d225`）顺序跑完，**干净性能基线（Matrix 1A–5，严格 `screenshotsEnabled=false`）与视觉采图（V1–V2）严格分跑、互不污染**：

| 矩阵 | 命令与口径 | `screenshotsEnabled` | 局数 / 走路组 | 结果 | `chasePillLeaks` |
|---|---|---|---|---|---|
| **Matrix 1A** | `--campaign --port=16788`（默认 7 模式 `/`） | `false` | 2 / 0 | **PASS (`EXIT=0`)** | `0/247` |
| **Matrix 2** | `--seed=42 --motion=both --verify-determinism --port=16788`（默认 7 模式 `/`） | `false` | 4 / 3 | **PASS (`EXIT=0`)** | `0/296` |
| **Matrix 3** | `--seed=42 --legacy --port=16788`（`?legacy=1` 回退验证） | `false` | 1 / 1 | **PASS (`EXIT=0`)** | `0/45` |
| **Matrix 4** | `--seeds=1,7,13,42,77,99,2025,2026,8888,9999 --port=16788`（默认 7 模式 `/`） | `false` | 10 / 10 | **PASS (`EXIT=0`)** | `0/726` |
| **小计（干净 60Hz）** | `software-60hz (gpuDisabled=true, measuredHz=60Hz)` | **`false`** | **17 / 14** | **17/17 PASS**（`31,974` 帧 `>20ms=7 / >50ms=0`） | **`0/1,314`** |
| **Matrix 5（隔离）** | `--seed=42 --gpu --port=16788`（`hardware-gpu 24Hz` `[LOW-HZ]`） | `false` | 1 / 1 | **FAIL (`EXIT=1`, B1 `125ms` 门禁检出；玩法/哈希 PASS)** | `0/74` |
| **V1 + V2（隔离采图）** | `--campaign --screenshots=...` + `--seed=42 --screenshots=...` | `V1 Run2 / V2 = true` | 3 / 1 | **PASS (`EXIT=0`, 29 张 PNG, 与干净基线 100% 同哈希)** | `0/321`（`0/247 + 0/74`） |
| **全量总计** | 全部 7 组实机命令（单 SHA `220d225`） | 分列如上 | **21 / 16** | `0` 报错 / `0` 失步 / `0` 局内与走路 LongTasks | **`0/1,709`** |

---

## 4. 从据点开始的整夜持久化战役明细（Matrix 1A，`60Hz`，`screenshotsEnabled=false`）

启动地址为原生默认入口 `http://127.0.0.1:16788/`（自动激活全部 7 模式，`Wall=96,841ms`，`browserErrors=0 / desyncErrors=0 / warnings=0`）：

| 阶段 | 实测结果与关键数据 | `screenshotsEnabled` | 状态 |
|---|---|---|---|
| **Run 1 (`seed=20261128`)** | **第 5/5 层凯旋**（`steps=449`，胜 `17/17` 战，结契 `7/13`，遗物 `14` 件，宝库 `5`，机关 `5`，5 主题全走通 `standard_lantern → stele_mist → patrol_lantern → corrode_tide → bell_echo`，`0` 次涌漫吃伤，`pactHints=16`，`chasePillLeaks=0/109`）；`hash=88025b7875c082406bb86641ed2c01d6`，`domDigest=a5f72a11`；`2,413` 帧 `p95=16.8ms / p99=16.8ms / max=33.3ms / >20ms=1 / >50ms=0 / LongTasks=0`，`battleEntry=17` 全员 `16.8ms`（3F 首领 `1211.4ms`，5F 首领 `1213.5ms`），`canvasPause=2ms` | `false` | **PASS** |
| **Run 1 结算与持久化** | 标题 `"夜墟深坛已净 · 踏破第 5 层"`，`cardsRevealed=6 unrevealed=0`，`unlockDing=true (visible=true)` 一次解锁 **6 项** `[starter_seal_stele, relic_start_night_lantern, starter_seal_vermilion, starter_ember_shrine, relic_start_vermilion_cord, difficulty_abyssal]`；`run.v1=null`；`meta=ok (runsAttempted=1, codex=10/60, lastRunSummary=true)` | `false` | **PASS** |
| **`[B]` 归灯据点 + 编队 + F5** | 阵容快换 `ember_candle -> seal_stele`（`[echo_eave, corrode_moss, seal_stele]`），装备刚解锁的 `relic_night_lantern`（`夜巡竹灯`）；未解锁筹码点击详情 `"未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（10/12）"`，`emojiLock=false/false`；F5 刷新后自动重开据点且完整保留阵容、遗物、7 张收获卡与 6 枚解锁丸（`harvestPreservedAcrossF5=true`, `preservedLoadout=true`） | `false` | **PASS** |
| **Run 2 (`seed=20261129`) 出征与中段 F5** | `[Enter]` 出征种子与哈希 `3e899c023e8c264d34213ab4f911608c` 精确对齐，`preRunBaseline=true` 含 `unbound=[seal_stele]`；1F 6 步处中段 F5 恢复无据点弹窗，`rewritten=true`，`hash=1cd5ea33bfcba213a38cca564200d0f5`，`preReload(25帧,60Hz)` vs `postReload(2,795帧,60Hz)` `hzDrift=0%`，`reloadPause=610ms`、`canvasPause=1ms` 精确扣减 | `false` | **PASS** |
| **Run 2 全程结果与结算** | **第 5/5 层二连凯旋**（`steps=523`，胜 `19/20` 战〔含 1 次可控脱战〕，结契 `9/19`，遗物 **`20`** 件，宝库 `5`，机关 `8`，5 主题全走通，`0` 次涌漫吃伤，`pactHints=45`，`chasePillLeaks=0/138`）；`hash=69f3d1080111437ed3ad0ac963d4881f`，`domDigest=77ac11e6`；`2,820` 帧 **`max=16.8ms / >20ms=0 / >33.3ms=0 / >50ms=0 / dropped=0 / LongTasks=0`**，`battleEntry=20` 全员 `<=16.8ms`（3F 首领 `1208.2ms`，5F 首领 `1213.1ms`）；结算再解 **7 项** `[starter_corrode_rust, starter_echo_well, difficulty_ashen, relic_start_bronze_ruler, relic_start_echo_bell, starter_seal_script, starter_ember_kiln]`，`runsAttempted=2, runsCompleted=2, codex=20/60` | `false` | **PASS** |

---

## 5. 标准 60Hz 性能、走路平滑度与跨动画确定性（Matrix 2–4 & 隔离视觉采图）

### 5.1 默认 7 模式跨动画确定性与入战节奏（Matrix 2，`seed=42`，`60Hz`，`screenshotsEnabled=false`）

`src/ui/hud.ts:applyBattleHudAlpha` 与 `src/render/battleEntrance.ts:BattleEntranceDirector.update` 保持锁步（理论解锁阈值：普战 `820ms` / 首领 `1200ms` / 精简 `340ms`）：

| 预设 | `finalStateHash` | `domDigest` | 结局（默认 7 模式，3F 镇守 `ember_kiln`） | 帧数 / `p99` / `max` / `>20ms` / `>50ms` | 入战冷启 B1 / 稳态最大帧 | 入战耗时（普战 / 首领） | 局内 LongTasks / 追击泄漏 |
|---|---|---|---|---|---|---|---|
| `normal` (run1) | `bad01174ef0cc3158fccc6cfcaec2fa1` | `6108ca25` | **5F 胜利**（`16/16` 胜，`15` 遗物，`3` 宝库，`6` 机关） | `2,197` / `16.8ms` / **`16.8ms`** / `0` / `0` | `16.8ms` / `16.8ms` | `821.3–830.8ms` / `1212.8–1213.2ms` | `0` / `0/74` |
| `normal` (run2) | `bad01174ef0cc3158fccc6cfcaec2fa1` | `6108ca25` | **5F 胜利**（同上） | `2,188` / `16.8ms` / **`16.8ms`** / `0` / `0` | `16.8ms` / `16.8ms` | `825.5–830.5ms` / `1213.2–1213.6ms` | `0` / `0/74` |
| `os-reduced` | `bad01174ef0cc3158fccc6cfcaec2fa1` | `6108ca25` | **5F 胜利**（同上） | `2,365` / `16.8ms` / `33.3ms` / `2` / `0` | `16.8ms` / `16.8ms` | `823.1–830.5ms` / `1209.4–1213.4ms` | `0` / `0/74` |
| `ui-reduced` | `bad01174ef0cc3158fccc6cfcaec2fa1` | `6108ca25` | **5F 胜利**（同上） | `1,714` / `16.8ms` / `33.4ms` / `2` / `0` | `33.4ms` / `16.8ms` | `342.1–360.4ms`（比完整快 ~58%） | `0` / `0/74` |

- **4/4 路完全确定性**：`normal×2 / os-reduced / ui-reduced` 产出 **100% 字节一致的 `finalStateHash` 与 `domDigest`**，`steps=396`、`pacts=6/11`、`pactHints=14`、`chasePillLeaks=0/74 × 4 = 0/296`。

### 5.2 `?legacy=1` 回退路径实测（Matrix 3，`seed=42`，`60Hz`，`screenshotsEnabled=false`）

| 路径 | 结局 | 步数 / 胜战 / 结契 / 遗物 / `pactHints` | `finalStateHash` / `domDigest` | 帧数 / `p99` / `max` / `>20ms` / `>50ms` | 入战冷启 B1 / 稳态 | LongTasks / 追击泄漏 |
|---|---|---|---|---|---|---|
| `?legacy=1`（全部 7 模式关闭） | 3F 止步 (`ember_kiln@F3`) | `192` / `8/9` / `4/9` / `6` / `10` | `4936a289ad128ee8c8de13485d39de76` / `f261bd25` | `1,149` / `16.8ms` / **`16.8ms`** / `0` / `0` | `16.8ms` / `16.8ms`（普战 `828.6–830.9ms`，3F 首领 `1212.5ms`） | `0` / `0/45` |

### 5.3 10 种子默认 7 模式标准 60Hz 队列（Matrix 4，`screenshotsEnabled=false`）

| 种子 | 结局 | 到达层 | 步数 | 胜/入战 | 结契 | 遗物 / 宝库 / 机关 | `pactHints` | `gameplay` 帧数 | `p99` / `max` / `>20ms` / `>50ms` | 追击泄漏 |
|---|---|---|---|---|---|---|---|---|---|---|
| `1` | **5F 胜利** | **5/5** | 533 | 15/15 | 3/7 | `12` / `3` / `7` | 16 | 2,281 | `16.8` / `16.8ms` / `0` / `0` | `0/83` |
| `7` | **5F 胜利** | **5/5** | 427 | 15/15 | 9/15 | `15` / `3` / `5` | 34 | 2,201 | `16.8` / `16.8ms` / `0` / `0` | `0/89` |
| `13` | 止步 (`corrode_silt@F2`) | 2/5 | 102 | 4/5 | 0/1 | `4` / `1` / `1` | 12 | 610 | `16.8` / `33.4ms` / `1` / `0` | `0/20` |
| `42` | **5F 胜利** | **5/5** | 396 | 16/16 | 6/11 | `15` / `3` / `6` | 14 | 2,267 | `16.8` / `33.4ms` / `1` / `0` | `0/74` |
| `77` | 止步 (`corrode_fume@F5`) | 5/5 | 411 | 17/18 | 3/6 | `15` / `5` / `4` | 26 | 2,465 | `16.8` / `16.8ms` / `0` / `0` | `0/114` |
| `99` | 止步 (`seal_jade@F4`) | 4/5 | 375 | 14/15 | 10/16 | `8` / `4` / `3` | 51 | 2,039 | `16.8` / `16.8ms` / `0` / `0` | `0/102` |
| `2025` | 止步 (`corrode_abyss@F3`) | 3/5 | 345 | 11/12 | 6/14 | `6` / `2` / `4` | 39 | 1,673 | `16.8` / `16.8ms` / `0` / `0` | `0/76` |
| `2026` | 止步 (`corrode_rust@F2`) | 2/5 | 169 | 6/7 | 0/1 | `5` / `1` / `2` | 19 | 909 | `16.8` / `16.8ms` / `0` / `0` | `0/45` |
| `8888` | 止步 (`corrode_fume@F3`) | 3/5 | 252 | 12/13 | 10/20 | `11` / `3` / `2` | 36 | 1,699 | `16.8` / `16.8ms` / `0` / `0` | `0/79` |
| `9999` | 止步 (`seal_vermilion@F2`) | 2/5 | 150 | 7/8 | 3/8 | `5` / `2` / `1` | 14 | 984 | `16.8` / `16.8ms` / `0` / `0` | `0/44` |

- **10 种子默认 7 模式汇总**：通关率 **3/10（30%）**、均层 **3.60F**（`0/10` 1F 猝死、`7/10` 达到 `>=3F`、`5/10` 达到 `>=4F`，且 5 局达 4F+ 均 `0` 次蚀潮涌漫吃伤）、局均 **9.60 件遗物**（合计 `96` 遗物 / `27` 宝库 / `35` 机关 / `261` 次 `pactHints`）；**总计 `17,128` 局内帧中 `8/10` 种子实现全程 `max=16.8ms / >20ms=0`（总 `>20ms` 仅 `2` 帧，`>50ms=0`，`gameplay LongTasks=0`，`chasePillLeaks=0/726`）**。

### 5.4 Canvas2D 走路平滑度（全 15 组 60Hz WalkBurst；24Hz 独立见第 6 节）

涵盖 Matrix 2（3 组）+ Matrix 3（1 组）+ Matrix 4（10 组）+ 隔离采图 V2（1 组）合计 **15 组 60Hz WalkBurst**（现已纳入 `validateWalkBurstPerf` 与 `lt` 门禁）：
- **rAF 节奏**：全部 `60Hz`，`median=16.7ms`，`max=16.7–16.8ms`，`lt=0`；
- **单步（single-step）**：`9` 活跃帧，`mean=5.33px/帧`，`max=5.7–5.71px`；
- **连按 4 格（continuous-hold）**：`34` 活跃帧，`mean=5.65px/帧`，`max=5.71px`；
- **异常计数**：全 15 组均 **`zeroMove=0`、`snap(>=24px)=0`、`rebuilds=0`、`lt=0`、`errors=0`、`desync=0`**。

### 5.5 隔离视觉采图验证（V1 + V2，29 张 PNG — 不混入干净性能基准）

29 张单 SHA `220d225` 截图由独立命令 `V1`（`--campaign --screenshots=...`）与 `V2`（`--seed=42 --screenshots=...`）生成，均获 **`EXIT=0 PASS`**：
- **`V1`（17 张 `campaign-*` PNG）**：Run 1（`screenshotsEnabled=false`，`2,514` 帧 `max=33.4ms / >20ms=1 / >50ms=0`）与 Run 2（`screenshotsEnabled=true`，12 张局内截图 + 5 张据点/结算截图，`shotPause=2,125ms`，`reloadPause=623ms`，`2,771` 帧实测 **`max=16.8ms / >20ms=0 / LongTasks=0`**）自动触发 `PerfNote: mixed screenshotsEnabled` 提示，且 `finalStateHash`（`88025b7875c082406bb86641ed2c01d6` / `69f3d1080111437ed3ad0ac963d4881f`）与 `chasePillLeaks=0/247` 与干净 Matrix 1A **100% 字节一致**。
- **`V2`（12 张 `seed42-normal-run1-*` PNG）**：`screenshotsEnabled=true`（`shotPause=1,899ms`，`2,180` 帧 **`max=16.8ms / >20ms=0 / LongTasks=0`**），`finalStateHash=bad01174ef0cc3158fccc6cfcaec2fa1`、`domDigest=6108ca25`、`chasePillLeaks=0/74` 与干净 Matrix 2 **100% 字节一致**。

---

## 6. 硬件 GPU 24Hz 独立烟测（Matrix 5 — `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> **严禁与第 5 节 60Hz 数据横向混比**：当前宿主无头硬件 GPU 合成器锁频 `24Hz`（中位帧间隔 `41.7ms`），本节仅验证硬件 GPU 路径的确定性、锁步完整性与低帧率门禁表现。

| 指标 | `--seed=42 --gpu` 实测（`git=220d225`，`screenshotsEnabled=false`） | 判定 |
|---|---|---|
| **确定性与锁步** | **5/5F 胜利**，`hash=bad01174ef0cc3158fccc6cfcaec2fa1`，`domDigest=6108ca25`（与 60Hz **100% 字节一致**），`browserErrors=0`，`desyncErrors=0`，`chasePillLeaks=0/74`，`gameplay LongTasks=0` | **PASS** |
| **走路平滑度（24Hz）** | `1` 组 WalkBurst：`median=41.7ms (24Hz)`，`max=41.8ms`，`lt=0`；单步 `9` 帧 `5.33px (max=5.71px)`，连按 `34` 帧 `5.65px (max=5.71px)`，`zeroMove=0`，`snap=0`，`rebuilds=0` | **PASS** |
| **稳态入战（B2–B16）** | 15 场稳态战：`p99=42.0ms`，其中 13 场普战/5F 首领稳定 `41.9–42.1ms`，B2 普战（`max=83.3ms`）与 B9 3F 首领（`1247.3ms, max=83.1ms`）出现单 vsync 掉帧（全 16 战合计 `>50ms=4` 帧），稳态场次全部低于低帧率阈值 `104.25ms` | **PASS** |
| **冷启首战门禁（B1 `seal_slip`）** | `1,173` 帧总览中 **`coldB1=125.0ms`**（精确 `3 × 41.7ms` 合成器跳帧，`B1 entry=2205.6ms`，`>50ms=4`，**`LongTasks=0`**）超出严格低帧率卡顿阈值 `2.5 × 41.7ms = 104.25ms` | **FAIL（门禁实检出）** |

- **根因研判**：`gameplay LongTasks=0` 表明主线程 JS 无 `>50ms` 长任务阻塞，属 Windows 无头硬件 GPU 合成器在首场战斗首次触发图层/管线编译时的 2 个 vsync 跳帧（稳态 B2–B16 中 13 场回落至 `41.9–42.1ms`，B2 与 3F 首领 B9 出现 `83.1–83.3ms` 单 vsync 掉帧，全 16 战合计 `>50ms=4` 帧，稳态均在 `104.25ms` 门禁内）。持续跟踪，**不放宽 2.5× 门禁阈值**。

---

## 7. 问题闭环台账与当前待关注项

### 7.1 已关闭并经真机 / 回归验证的事项
- **`[CLOSED / 717a7cd + 220d225]` 浏览器默认 7 模式直启（含战后择遗 `battleRewardMode`）与机器人全链路适配**：`src/save/browserModes.ts:DEFAULT_BROWSER_RUN_MODE_FLAGS`、`tools/playtest/strategy.ts:decideExploreAction`、`tools/playtest/playthrough.ts:canTriggerMidRunReload` 与 `tools/playtest/run.ts:resolveModeSummary` 全线对齐并经 Matrix 1A/2/4（默认 `/`）与 Matrix 3（`?legacy=1`）双路径真机验证通过。
- **`[CLOSED / R51 e8d5396]` 第 1 回合横幅压住前排敌方立绘 & 宝库卡片底距微不齐（原 UI P2）**：在同 SHA `220d225` 实拍 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)、[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 与 [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png) 确认彻底关闭。
- **`[CLOSED / 220d225]` 独立只读深度审计 R4 全部 18 项真缺陷（Cat-1/2/3/4 全清）**：
  - Cat-1：闭环 R51 紧凑态 5th 筹码正则 `▲契+N%`、7 模式 `battleRewardMode`/`pendingBattleReward`、满编 `[0]` 仅入谱派发、`f3_abyss` 2 回合蓄力打断与 `gameover`/非 `shield_break` 防护（含红队 R1 Cases D/E/F）、零伤害辅助/治疗技跳过五行加减分；
  - Cat-2：闭环 `closed-bugs-5d2-altar-fx-r5.test.ts` 严格双向古坛门口陷阱保护断言（解除 `@mon-core` 合入阻塞）、重建 `#22 overkillFixture` 与 `#25 onEnterKoFixture` 真负/正对照消除空心测试、补齐 `#25` 多敌僵局与 `4a61bab` 零技能回退覆盖；
  - Cat-3：闭环 `runWalkBurst` 性能预算与 `longTasks` 门禁、`validateRunPerfBudget` 重载分段独立校验与 0 帧段告警、套件/战役 Hz 纳入 `battleEntries` 与 `0Hz` 预设拒绝、`probe.ts` 可重入 `pauseDepth` + 统一 2-rAF 冷却窗与 `< 12ms` 子帧过滤；
  - Cat-4：本报告全面基于单 SHA `220d225` 重写，准确区分 `f3_abyss`（`seed=2025`）与 `ember_kiln`（`seed=42`）、如实披露 60Hz `>20ms` 与 24Hz 稳态分布、严格按独立种子口径统计 4F 蚀潮。

### 7.2 当前剩余待关注项（0 P0 / 0 P1）
- **`[Observe / --gpu 冷启]` 24Hz 硬件 GPU 首战冷启跳帧（Matrix 5）**：`--seed=42 --gpu` 仅在 B1 出现 `125.0ms`（3×vsync、`LongTasks=0`、`B1 entry=2205.6ms`），稳态 B2–B16 均在门禁内（13 场 `41.9–42.1ms`，B2/B9 出现 `83.1–83.3ms` 单 vsync 掉帧，全 16 战合计 `>50ms=4` 帧），60Hz 软件口径无此现象（`coldB1=16.8–33.4ms`）。
- **`[Track / 跨组协作]`**：已向 `@mon-boss` 提醒 `tools/playtest/boss-capture.ts` `verifyCanvasNonBlank` 包裹 `pausePerfRecording`；后续随 `@mon-fx @ 0db6446`、`@mon-content @ 88662fd` 及 `@mon-ui R52`（`altarMode` 弹窗）合入 `main` 后立即同步补齐 R8 守卫与新一轮真机闭环。

---

## 8. 实机截图索引（全 29 张，单 SHA `220d225`）

- **据点整夜战役 V1（17 张，双 5F 凯旋）**：[basecamp-initial](../tools/playtest/screens/campaign-basecamp-initial.png) · [basecamp-configured (720p 夜巡竹灯三行+6解锁)](../tools/playtest/screens/campaign-basecamp-configured.png) · [basecamp-after-f5](../tools/playtest/screens/campaign-basecamp-after-f5.png) · [run1-settlement (5F 凯旋 10/60)](../tools/playtest/screens/campaign-run1-settlement.png) · [run2-explore-start](../tools/playtest/screens/campaign-run2-explore-start.png) · [run2-battle-ready](../tools/playtest/screens/campaign-run2-battle-ready.png) · [run2-battle-reward (默认 7 模式精锐择遗)](../tools/playtest/screens/campaign-run2-battle-reward.png) · [run2-shrine](../tools/playtest/screens/campaign-run2-shrine.png) · [run2-vault](../tools/playtest/screens/campaign-run2-vault.png) · [run2-trap-triggered](../tools/playtest/screens/campaign-run2-trap-triggered.png) · [run2-floor-2](../tools/playtest/screens/campaign-run2-floor-2.png) · [run2-floor-3](../tools/playtest/screens/campaign-run2-floor-3.png) · [run2-boss-battle (R51 横幅避让+▼契-5%)](../tools/playtest/screens/campaign-run2-boss-battle.png) · [run2-floor-4](../tools/playtest/screens/campaign-run2-floor-4.png) · [run2-floor-5](../tools/playtest/screens/campaign-run2-floor-5.png) · [run2-final](../tools/playtest/screens/campaign-run2-final.png) · [run2-settlement (5F 二连凯旋 20/60)](../tools/playtest/screens/campaign-run2-settlement.png)
- **默认 7 模式 `seed=42` 5F 通关 V2（12 张）**：[explore-start](../tools/playtest/screens/seed42-normal-run1-explore-start.png) · [battle-ready](../tools/playtest/screens/seed42-normal-run1-battle-ready.png) · [battle-reward (默认 7 模式精锐择遗)](../tools/playtest/screens/seed42-normal-run1-battle-reward.png) · [shrine](../tools/playtest/screens/seed42-normal-run1-shrine.png) · [vault (R51 等高双卡无耳语)](../tools/playtest/screens/seed42-normal-run1-vault.png) · [trap-triggered](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png) · [floor-2 (碑雾)](../tools/playtest/screens/seed42-normal-run1-floor-2.png) · [floor-3 (巡灯×2)](../tools/playtest/screens/seed42-normal-run1-floor-3.png) · [boss-battle (R51 横幅避让+▲契+5%+1词)](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) · [floor-4 (蚀渊暗渠)](../tools/playtest/screens/seed42-normal-run1-floor-4.png) · [floor-5 (5F 幽鸣钟廊新声纹地面)](../tools/playtest/screens/seed42-normal-run1-floor-5.png) · [final (5F 凯旋归夜)](../tools/playtest/screens/seed42-normal-run1-final.png)
