# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、**17 局**干净 60Hz 性能基线真机试玩（`screenshotsEnabled=false`，`M1A` 2 局 + `M2` 4 局 + `M3` 1 局 + `M4` 10 局，全部首次执行一次通过、`0` 次重跑）与 **14 组**独立 `walkBurst` 探针、**5 组**隔离视觉采图复跑（`V1–V5`，其中 `V1-R2` 与 `V2–V5` 为 `screenshotsEnabled=true`，`V1-R1` 按 `campaign.ts:892` 设计于局中保持 `screenshotsEnabled=false` 仅局后拍 4 张结算/据点图；全部 `EXIT=0` 且终局哈希与干净基线 100% 比特一致）、确定性哈希与 **32 张**实机截图，均产自同一提交 **`65bc6e7`**（基于 `github/main @ cdac3cb`：浏览器裸开 `/` **默认 11 模式**正式上线 + `?legacy=1` 兼容回退、`dev-boss @ b464453` 多阶段首领 1 阶结契锁与 3F 非血牛校准、Audit R8/R9 `#1–#8, #10` 闭环及 `65bc6e7` `4b` 深度破僵修复）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。全部规范 60Hz 口径均为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=65bc6e7)`；视觉采图（`V1–V5`）严格隔离于第 5.4 节与第 8 节，**绝不与干净性能基线混比**；历史 `--gpu` 24Hz `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` 硬件合成排查记录单列于第 6 节。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`65bc6e7` / `main @ cdac3cb`，裸 `/` 默认 11 模式）比上一版（`af54673` / `main @ 9174df1`，裸 `/` 默认 9 模式）在探索密度、风险抉择、据点长夜成长感与 3F 镇守 Boss 战机制完整性上明显更好玩，但默认 11 模式把 4F–5F 遗物与共鸣饱和问题从「偏强」放大到「稳定满配速融」（通关局 14–23 件遗物、5F 首领 2–4 回合结束），需等主线合入 `@mon-content` 遗物标签收敛与 `@mon-boss` 5F 三阶段首领补齐终局拉锯。**

- **明显更好玩的硬证据（来自默认 11 模式据点整夜实玩 `M1A` + 10 种子基准 `M4`）**：
  1. **裸 `/` 即享完整 11 模式，每层探索抉择显著变厚**：无需任何 URL 参数，玩家在每一层都会同时面对血契古坛（扣全队 20% 血换永久加成还是暂离保命）、裂墙暗室（观察裂隙、主动撞破领密藏，同时靠反剧透 `暗室 1` 芯片实时反馈）、精锐试炼坛、秘匣宝库、机关与 4F 蚀潮暗渠；`M1A` 两局据点长夜共触发 `10` 座宝库、`4` 座血契古坛、`3` 座精锐试炼、破壁领取 **`8/8` 处暗室**，`M4` 10 种子共破壁领取 **`20/22` 处暗室**、`14` 座血契古坛、`9` 座精锐试炼，前两层真正会翻车（`seed=42/314/999` 分别在 1F–2F 战败，`M4` 胜率 `6/10` 而非白给 100%）。
  2. **3F 多阶段首领 1 阶结契锁（`cdac3cb`）堵住了「一阶段秒收逃课」**：实机全面检验 `f3_abyss`（`seed=101` 3t 胜）、`f3_kiln`（`seed=1/7/77` + `M1A R2` 2–5t 胜）、`f3_fume`（`seed=19` 11t 胜 / `seed=512` 10t / `seed=2025` **19t 苦战二阶段结契** / `M1A R1` 4t 二阶段结契），三尊 3F 镇守在 1 阶均严格锁定结契（条件芯片显示未满足），必须先打入 2 阶再结契或击杀，首领战节奏明显更像真 Boss 战。
  3. **据点长夜循环爽感提升显著**：`M1A` Run 1 单夜通关即将兽谱从 `0 → 17/72`（共鸣 `+2.4%`），一口气解锁 **11 项**新首发/开局遗物/难度；Run 2 换阵 `碑印兽 + 夜巡竹灯` 出征并在 1F 第 6 步历经整页 F5 零漂移续关，通宵后再升至 `21/72`（累计 **13 项**解锁，战败局如 `seed=42` 结算页亦明确预告 `下一局你会强在哪 · 永久继承` 与下一解锁进度，负反馈显著收敛）。
- **比上一版更突出的短板（如实列明）**：
  1. **中后期遗物/共鸣饱和进一步加剧**：默认开启暗室与血契古坛后，所有 8 局通关局（`M1A` 2 局 + `M4` 6 局）遗物数飙至 **`14–23` 件**（`M1A R1=20 / R2=23`，`M4` 通关均值 `19.2` 件），`7–8` 项共鸣全开，**凡真正抵达 5F 首领的默认 11 模式对局（`8/8` 局，含 `?legacy=1` 为 `9/9`）均在 `2–4` 回合内速融首领、`0` 局败于 5F 首领**（唯一死于 5F 的 `seed=2025` 系携 `10` 件遗物在入首领前折于 5F 精锐试炼 `elite_trial_f5_0`，8 回合败）。`@mon-content` 已解锁 `relic_obsidian_jade` 测试依赖并正推进通配遗物收敛至 `1–2` 标签，`@mon-boss` 下一棒亦将推进 5F 三阶段首领 `f5_warden_brazier`。
  2. **3F 首领第 1 回合视觉微瑕仍在 `cdac3cb` 主线复现**：亲眼审阅 `65bc6e7` 三张 3F 首领首回合实拍（`seed101` `f3_abyss` / `seed7` `f3_kiln` / `seed512` `f3_fume`），入场横幅底边仍略压 `◎ 攻击目标` 锁定牌上缘——`@mon-boss` 已在 `dev-boss @ 83d487c` 上移 `18px` 修复，待 `@mon-core` 合入主线后即刻复验闭环。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`af54673` / `main @ 9174df1`） | 当前单 SHA（`65bc6e7` / `main @ cdac3cb`） | 变化结论 |
|---|---|---|---|
| **浏览器裸 `/` 默认玩法** | 默认 9 模式（需手动加 `?altar=1&secretRoom=1`） | **默认 11 模式**（血契古坛 + 可破墙暗室开箱即玩；`?legacy=1` 保留净版回退） | 探索密度、风险抉择与据点收获显著增强 |
| **3F 首领机制与公平性** | 1 阶无结契锁（可跳过 2 阶） | **`b464453` 1 阶结契锁 + 3F 非血牛校准**（全 3 尊 3F 镇守实机通过，0 不同步） | Boss 战机制完整性跃升 |
| **自动化门禁规模** | `211` 文件 / `2,375` 用例 PASS（`vite build 451ms`） | **`214` 文件 / `2,408` 用例 PASS**（`tsc=0`, `vite build 907ms`, `parity 947/947 + 7/7 ZERO-DIFF`, `tests/regression/` `14/14` `136/136`） | **+3 文件 / +33 用例**（含 Audit R9 + `4b` 破僵守卫） |
| **据点长夜战役（2 连夜）** | 默认 9 模式 `2/2` 胜（R1 `19` / R2 `12` 遗物，兽谱 `0→9→18/72`，11 解锁） | **默认 11 模式 `2/2` 胜**（R1 `20` 遗物 `5/5` 暗室 / R2 `23` 遗物 `3/3` 暗室，兽谱 `0→17→21/72`，**13 解锁**，双 F5 零漂移） | 长夜驱动感更强，但 R2 `23` 遗物饱和更突出 |
| **10 种子默认 11 基准（M4）** | 上版未跑 10 种子默认 11（仅 3 种子 `--secret-room`） | **`6/10` 胜（`1/7/19/77/101/512` 胜，`42/314/999/2025` 败）**，破壁领 `20/22` 暗室，全 3 尊 3F 镇守实机齐测，`0` 超步死循环 | 覆盖面大幅扩展；`65bc6e7` 根治 `seed=101` 313 回合死锁 |
| **60Hz 干净基线（`shots=OFF`）** | `10` 局 `28,366` 帧 `>20ms=39 (0.14%) / >50ms=0 / lt=0`（含 1 次首跑 `50.1ms` 重跑） | **`17` 局首次一次全过 `41,508` 帧** `>20ms=156 (0.38%) / >33ms=95 (0.23%) / >50ms=0 / lt=0 / p99=16.8ms / max<=50.0ms`（另 `14` 组 `walkBurst` `922` 帧 `>20ms=0 / lt=0`） | 更大样本下仍维持 **0 >50ms / 0 LongTasks / 0 报错 / 0 失步** |

### 1.2 亲眼审图确认的视觉实况（`65bc6e7` 实拍）

1. **归灯据点与永久继承正反馈**：[campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) 展示 Run 1 凯旋后 `兽谱 17/72 · 下局全员 +2.4%`、11 项新解锁及 `裂檐铜铎 (17/20)` 等清晰解锁进度；[seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png) 展示战败结算页 `下一局你会强在哪 · 永久继承`（`+1%`、`距解锁新首发「锈蚀兽」还差 1 种蚀渊族入谱`）与高对比度 `[B] 返回据点 · 整备选阵` 主按钮。
2. **默认 11 模式核心交互齐备**：[campaign-run2-secret-room-revealed.png](../tools/playtest/screens/campaign-run2-secret-room-revealed.png) 实拍 1F 裂壁坍开（`#77 石壁裂隙坍开 · 发现隐秘暗室!` + 翡翠色 `暗室 1` 芯片）；[campaign-run2-altar.png](../tools/playtest/screens/campaign-run2-altar.png) 实拍 1F `命脉血契`（精确逐兽扣血预览 `53→37 / 81→65 / 70→54`）；[campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) 实拍 `8a0b17f` 正名文案（`残薪试炼` / `高契灵印`）。
3. **4F 蚀渊暗渠与沉降锁水渠**：[seed7-normal-run1-tide-surge.png](../tools/playtest/screens/seed7-normal-run1-tide-surge.png) 实拍 `蚀潮·涌` 涌漫瞬间（`#548 蚀潮涌漫 · 龛烬兽受蚀 -6 气血`）、沉降铁栅水渠与 4 项 `极鸣` 共鸣条，层次清晰无文字截断。
4. **3F 三尊镇守齐装与已追踪 `[P2]` 微瑕**：[seed101-normal-run1-boss-battle.png](../tools/playtest/screens/seed101-normal-run1-boss-battle.png)（3F-1 `f3_abyss`）、[seed7-normal-run1-boss-battle.png](../tools/playtest/screens/seed7-normal-run1-boss-battle.png)（3F-2 `f3_kiln`）、[seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png)（3F-3 `f3_fume`）均清晰呈现 `I / II` 阶段牌、`50%` 转阶刻度线与 `镇守破盾` 教练提示；三图均确认 `cdac3cb` 上首回合入场副标题条底边仍略压 `◎ 攻击目标` 上缘（`@mon-boss @ 83d487c` 已修复待合主线）。

---

## 2. 自动化门禁与改前挂 / 改后过实证（`65bc6e7`）

### 2.1 当前单 SHA `65bc6e7` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 生产构建 | `npm run build` | **PASS**（`907ms`，`dist/assets/index-lrd5Di5M.js` `3,126.16 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `947/947 PASS` `db8bf8c83057b3e2` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 全仓单元测试 | `npx vitest run --maxWorkers=2`（+ 跨组超时复核） | **全量 `213/214` 文件 `2,407/2,408` PASS**（`571.85s`）+ 唯一失败为跨组 `tests/dungeon-themes.test.ts:2973` CPU 竞争 `5,000ms` 默认超时（`5,579ms`），单跑 `--testTimeout=15000` **`34/34 PASS`**（实际耗时 `4,174ms`），逻辑全仓 **`214/214` 文件 `2,408/2,408` PASS**；QA 回归集 `tests/regression/` `14/14` 文件 `136/136` PASS |
| 独立红队审查 | Audit R9（9 项真问题 + 主动拦下 `#10`）→ `e3cf1b42` R2 `APPROVE (0/0/0)` 落库 `d92e1ca`；`65bc6e7` `4b` 破僵修复经 `6c854d34` R1 检出 4 项真问题（3 P1 + 1 P2）全修后获 R2 **`VERDICT: APPROVE (0/0/0)`** | 无任何未修留债代码 |

### 2.2 改前挂 / 改后过实证（近期最大 QA 提交 `a8d3228` + 最新修复 `65bc6e7`）

- **近期最大非合并 QA 代码提交 `a8d3228`（7 文件 `+1,395/-35`，Audit R8 `#1–#3`）隔离 worktree 实证**：
  - 改前（`a8d3228~1 = 2333682` 代码 + `a8d3228` 两份回归测试）：**`BEFORE_EXIT=1`** — **`5 failed | 5 passed (10)`**（`2.49s`），5 项失败精准命中 `getPerfPauseState` 未定义、`floorTelemetrySecretRoomCount` 缺失、`decideExploreAction` 未探查暗室及 CLI `--secret-room` 缺失；
  - 改后（`a8d3228` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`2/2` 文件 `10/10 PASS`**（`1.48s`）。
- **最新破僵提交 `65bc6e7`（2 文件 `+377/-10`）先红后绿实证**：
  - 改前（在 `d92e1ca` 放入 `seed=101` 回归测试与 Red-Team R1 4b 振荡守卫 Test #12）：**`RED_EXIT=1`** — `seed=101` 第 4 层第 15 战撞上 `313` 回合 `max_steps=900` 失败；R1 修复前 Test #12 在 `corrode_moss -> ember_pine -> corrode_moss` 护盾翻转振荡反例精准报 `AssertionError: expected 'switch_stalemate_breaker_to_slot_1' not to be 'switch_stalemate_breaker_to_slot_1'`；
  - 改后（`65bc6e7` 全量修复）：**`GREEN_EXIT=0`** — `closed-bugs-r10` `12/12 PASS`（`1.09s`）+ `playtest-bot-integrity` `55/55 PASS`（`#20` 零回归）+ 实机 `M4 seed=101` 60Hz `5/5F` 通关（`maxTurns=22`）。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=65bc6e7`，首次执行 0 重跑）

全部 4 组干净 60Hz 性能矩阵（严格 `screenshotsEnabled=false`，`gitSha=65bc6e7`）在 `16788` 端口单进程串行跑完且**全部首跑一次通过（`4/4 EXIT=0`，`0` 重跑）**，与 5 组隔离视觉采图（`V1–V5`，**`5/5 EXIT=0`**）严格解耦：

| 矩阵 | 命令（`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts ... --port=16788 --json`） | 渲染与实测 Hz | 模式与截图口径 | 结果 | 关键指标（0 报错 / 0 失步 / 0 LongTasks） |
|---|---|---|---|---|---|
| **M1A** | `--campaign` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS**（首跑） | 双 5/5F 凯旋（R1 `21/21` 胜 `20` 遗物 `5/5` 暗室 `3,946f max=49.9ms`；据点换阵+选遗物 F5 100% 留存；R2 含 1F 局中 F5 `21/22` 胜 `23` 遗物 `3/3` 暗室 `3,767f max=50.0ms`；兽谱 `0→17→21/72`，13 解锁） |
| **M2** | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS**（首跑） | **4/4 确定性 100% 同哈希**（`467a8d981f5e65dbe5e9bbf7bf6a98fb`, `dom=bf9211aa`, `gameover@2F seal_mirror`），`4,181f` + `3` `walkBurst` `193f`，全 `>50ms=0 / lt=0` |
| **M3** | `--seed=42 --legacy` | `software-60hz` (`60Hz`) | `?legacy=1` 兼容基线 / `shots=OFF` | **PASS**（首跑） | 5/5F 凯旋（`12/12` 胜 `10` 遗物，3F `f3_fume` 12t，5F `corrode_abyss+fume` 2t），`2,247f` + `1` `walkBurst` `63f`，`max=33.4ms >50ms=0 lt=0` |
| **M4** | `--seeds=1,7,19,42,77,101,314,512,999,2025` | `software-60hz` (`60Hz`) | 默认 11 模式 10 种子 / `shots=OFF` | **PASS**（首跑） | **`6/10` 胜**（`1/7/19/77/101/512` 胜，`42/314/999/2025` 败），破壁领 `20/22` 暗室，齐测全 3 尊 3F 镇守；`27,367f` + `10` `walkBurst` `666f`，全 `>50ms=0 / lt=0 / p99=16.8ms` |
| **V1–V5** | 隔离采图（`--campaign` / `seed=101` / `seed=7` / `seed=512` / `seed=42`） | `software-60hz` (`60Hz`) | 默认 11 模式 / `V1-R2 & V2–V5: shots=ON`；`V1-R1: 局中 shots=OFF`（落盘 32 图） | **PASS（5/5）** | 全 5 组 `EXIT=0`、`0` 报错/`0` 失步/`>50ms=0`/`lt=0`；**6/6 局终局哈希与 `M1A / M4` 干净基线 100% 比特一致** |

---

## 4. 据点开始完整一整夜战役实录（Matrix 1A，`65bc6e7` 裸 `/` 默认 11 模式 60Hz `shots=OFF`）

1. **第一夜（`seed=20261128`）**：
   - 裸 `/` 默认 11 模式零档出征，全 5 层行走 `665` 步、`21/21` 全胜、结契 `14/26`、开宝库 `5` 座、献祭血契古坛 `2` 座、通关精锐试炼 `3` 座、**破壁领取 `5/5` 处暗室**、拾取 **`20` 件遗物**（峰值 **`8/8` 共鸣全满**）；3F 镇守 `corrode_fume+corrode_thorn`（`f3_fume`）4 回合入二阶后成功结契 `corrode_fume`，5F 终局首领 `seal_edict+ember_brazier` 2 回合击破。
   - 结算页（`victory`）兽谱 **`0 → 17/72`**，一口气解锁 **11 项**局外内容（`starter_seal_stele`、`relic_start_night_lantern`、`starter_corrode_rust`、`starter_echo_well`、`starter_seal_vermilion`、`starter_ember_shrine`、`relic_start_vermilion_cord`、`difficulty_ashen`、`difficulty_abyssal`、`relic_start_bronze_ruler`、`starter_corrode_abyss`）。
   - 性能：`3,946` 帧，`median=16.7ms / p95=16.8ms / p99=16.8ms / max=49.9ms / >20ms=16 / >33ms=11 / >50ms=0 / LongTasks=0 / beCold=16.8ms / beSteady=33.4ms`，`hash=aad1cf8baa9246dec42cdd5e798014a8`，`dom=b1e5c0b6`。
2. **归灯据点整备 + F5 持久化验证**：
   - 按 `[B]` 进据点，收获摘要完整展示 `上局归来（凯旋归夜）：第 5/5 层 · 胜 21 战 · 遗物 20 件 · 兽谱 0 → 17/72 · 共鸣 +2.4%`；锁定遗物芯片 `relic_echo_bell` 准确提示 `未解锁 · 裂檐铜铎：兽谱累计入谱 20 种夜兽（17/20）`；一键快换 `ember_candle → seal_stele` 并装备 `relic_night_lantern`；**整页 F5 刷新后**收获摘要、阵容、遗物、解锁徽章与空 `run.v1` 槽位 100% 精确留存。
3. **第二夜（`seed=20261129`，含 1F 局中 F5 断点续关）**：
   - 携定制阵容与 `夜巡竹灯` 出征，1F 第 6 步触发整页 F5（`expectedHash === savedHash === 3567d135a895c0d0e7012b471c425eec`，跳过据点直接无缝续关且 DOM 100% 同步），全 5 层行走 `586` 步、`21/22` 战、结契 `3/8`、宝库 `5`、血契古坛 `2`、**破壁领取 `3/3` 处暗室**、拾取 **`23` 件遗物**（`8/8` 共鸣全满）；3F `ember_kiln+seal_vermilion`（`f3_kiln`）5 回合胜，5F `corrode_fume+corrode_abyss` 3 回合胜。
   - 结算页兽谱 **`17 → 21/72`**，再解锁 **2 项**内容（`relic_start_echo_bell`、`starter_seal_script`），全战役累计解锁 **13 项**。
   - 性能：`3,767` 帧，`median=16.7ms / p95=16.7ms / p99=16.8ms / max=50.0ms / >20ms=9 / >33ms=7 / >50ms=0 / LongTasks=0 / beCold=33.4ms / beSteady=33.4ms`，`hash=9def68ad8102e1fd509eb5e994839d83`，`dom=67b03314`。

---

## 5. 全量 17 局 60Hz 明细、确定性、10 种子基准与隔离采图验证

### 5.1 全部 17 局干净 60Hz 逐局性能与哈希明细表（`shots=OFF`，0 遗漏帧）

| 矩阵 / 标签 | 种子 | 动画 | 结果与层数 | 帧数 | `p99` | `max` | `>20ms` | `>33ms` | `>50ms` | `lt` | `beMax` | 终局状态哈希（32位） | DOM 摘要 |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `M1A-R1` | `20261128` | `normal` | 胜 `5/5F` | `3,946` | `16.8` | `49.9` | `16` | `11` | `0` | `0` | `33.4` | `aad1cf8baa9246dec42cdd5e798014a8` | `b1e5c0b6` |
| `M1A-R2` | `20261129` | `normal` | 胜 `5/5F` | `3,767` | `16.8` | `50.0` | `9` | `7` | `0` | `0` | `33.4` | `9def68ad8102e1fd509eb5e994839d83` | `67b03314` |
| `M2-N1` | `42` | `normal` | 败 `@2F` | `1,104` | `16.8` | `33.4` | `3` | `3` | `0` | `0` | `16.8` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | `bf9211aa` |
| `M2-N2` | `42` | `normal` | 败 `@2F` | `1,081` | `16.8` | `33.4` | `3` | `2` | `0` | `0` | `16.8` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | `bf9211aa` |
| `M2-OS` | `42` | `os-reduced` | 败 `@2F` | `1,111` | `16.8` | `33.3` | `4` | `3` | `0` | `0` | `16.8` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | `bf9211aa` |
| `M2-UI` | `42` | `ui-reduced` | 败 `@2F` | `885` | `16.8` | `33.5` | `6` | `4` | `0` | `0` | `33.3` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | `bf9211aa` |
| `M3-Leg` | `42` | `normal` (`?legacy=1`) | 胜 `5/5F` | `2,247` | `16.8` | `33.4` | `12` | `4` | `0` | `0` | `33.4` | `dbe40d0e15140342dcd5b29769609dec` | `b2095d19` |
| `M4-s1` | `1` | `normal` | 胜 `5/5F` | `3,366` | `16.8` | `33.4` | `12` | `8` | `0` | `0` | `33.4` | `ae5a7ce668f9352e51d4dc004c4fd275` | `735d0505` |
| `M4-s7` | `7` | `normal` | 胜 `5/5F` | `5,261` | `16.8` | `33.4` | `15` | `10` | `0` | `0` | `33.3` | `26e0172cdad472d85b56e5bd80b847a9` | `922bb9a4` |
| `M4-s19` | `19` | `normal` | 胜 `5/5F` | `4,124` | `16.8` | `50.0` | `20` | `14` | `0` | `0` | `16.8` | `41be11cea1a9203a3d7a5303c51be7c0` | `8b266ba2` |
| `M4-s42` | `42` | `normal` | 败 `@2F` | `1,157` | `16.8` | `33.4` | `7` | `5` | `0` | `0` | `16.8` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | `bf9211aa` |
| `M4-s77` | `77` | `normal` | 胜 `5/5F` | `3,024` | `16.8` | `33.4` | `9` | `3` | `0` | `0` | `16.8` | `54d5fff902f34e7e9b8d60c39af7b893` | `9d50257e` |
| `M4-s101` | `101` | `normal` | 胜 `5/5F` | `3,633` | `16.8` | `50.0` | `7` | `5` | `0` | `0` | `16.8` | `96f1442270e93b78b57aa1c5fb8106c6` | `e5e77991` |
| `M4-s314` | `314` | `normal` | 败 `@2F` | `420` | `16.8` | `33.3` | `2` | `0` | `0` | `0` | `16.8` | `0c2c467e79218fdee90c52d76beec04b` | `6c831500` |
| `M4-s512` | `512` | `normal` | 胜 `5/5F` | `3,618` | `16.8` | `50.0` | `9` | `5` | `0` | `0` | `33.4` | `00c51576830572760aa4435654104022` | `7a1a129d` |
| `M4-s999` | `999` | `normal` | 败 `@1F` | `267` | `16.8` | `33.3` | `1` | `1` | `0` | `0` | `16.8` | `57de60943600c2a712a1fb601962f56e` | `d82a6d69` |
| `M4-s2025` | `2025` | `normal` | 败 `@5F` | `2,497` | `16.8` | `50.0` | `21` | `10` | `0` | `0` | `33.3` | `315c98497543d358e9fe5a823856b4fd` | `408c681e` |
| **合计（17 局）** | — | 全部 `60Hz` | `9` 胜 / `8` 败 | **`41,508`** | **`16.8`** | **`<=50.0`** | **`156` (`0.38%`)** | **`95` (`0.23%`)** | **`0`** | **`0`** | **`<=33.4`** | 全 17 局 **`0` 报错 / `0` 失步** | — |

> **独立 `walkBurst` 走路平滑探针汇总（不计入上表 41,508 帧）**：`M2`（3 组 `193f`）+ `M3`（1 组 `63f`）+ `M4`（10 组 `666f`）合计 **14 组 `922` 帧**，全部 `passed=true`，连按移动 `meanPx=5.65px/frame`、`zeroMoveFrames=0`、`snapFrames=0`、`cacheFullRebuilds=0`、`maxFrameMs=16.8ms`、`>20ms=0`、`>50ms=0`、`LongTasks=0`。

### 5.2 四路确定性与双动画入战对照（Matrix 2，`seed=42` 默认 11 模式 `shots=OFF`）

- **状态哈希 4/4 比特一致（且与 `M4-s42` 5 路一致）**：`normal-run1` / `normal-run2` / `os-reduced-run1` / `ui-reduced-run1` 终局哈希全为 **`467a8d981f5e65dbe5e9bbf7bf6a98fb`**，DOM 摘要全为 **`bf9211aa`**，`diffs=[]`。
- **双动画入战解锁时序精确吻合预期（全 4 局 7 战均值）**：
  - `normal`（Run 1 / Run 2）：平均 `829.4ms / 829.1ms`（预期 `820ms`，`bCold=16.8ms / bSteady=16.8ms / bOver33=0`）；
  - `os-reduced`（OS 减刺激）：平均 `824.4ms`（预期 `820ms`，`bCold=16.8ms / bSteady=16.8ms / bOver33=0`）；
  - `ui-reduced`（UI 精简动画）：直降至 **`350.2ms`**（预期 `340ms`，`bCold=33.3ms / bSteady=16.8ms / bOver33=1 / bOver50=0`）。

### 5.3 默认 11 模式 10 种子玩法与首领明细（Matrix 4，`65bc6e7` 60Hz `shots=OFF`）

| 种子 | 结果与层数（死因） | 步数 / 战绩 / 结契 | 遗物 / 共鸣 | 宝库 / 古坛 / 试炼 / 暗室 | 3F 镇守（回合·结局） | 5F 终局首领（回合·结局） | 最长单战 |
|---:|---|---|---:|---|---|---|---:|
| `1` | **胜 `5/5F`** | `610` / `17/17` / `6/13` | `14` / `8` | `2` / `1` / `0` / `3/4` | `f3_kiln` (`5t`, 胜) | `corrode_abyss+fume` (`2t`, 胜) | `10t` |
| `7` | **胜 `5/5F`** | `610` / `24/24` / `29/43` | `21` / `7` | `4` / `1` / `2` / `2/2` | `f3_kiln` (`5t`, 契 `seal_vermilion`) | `seal_edict+ember_brazier` (`3t`, 胜) | `15t` |
| `19` | **胜 `5/5F`** | `664` / `24/24` / `10/13` | `23` / `8` | `5` / `3` / `2` / `4/4` | `f3_fume` (`11t`, 胜) | `corrode_fume+abyss` (`4t`, 胜) | `11t` |
| `42` | 败 `@2F` (`seal_mirror`) | `185` / `6/7` / `4/10` | `8` / `6` | `1` / `1` / `1` / `0/0` | — | — | `15t` |
| `77` | **胜 `5/5F`** | `507` / `19/19` / `1/5` | `20` / `8` | `5` / `2` / `1` / `3/3` | `f3_kiln` (`2t`, 胜) | `corrode_abyss+fume` (`2t`, 胜) | `8t` |
| `101` | **胜 `5/5F`** | `615` / `21/21` / `5/11` | `19` / `7` | `5` / `2` / `2` / `4/4` | **`f3_abyss` (`3t`, 胜)** | `corrode_fume+abyss` (`3t`, 胜) | `22t` |
| `314` | 败 `@2F` (`corrode_silt`) | `54` / `2/3` / `3/7` | `2` / `2` | `2` / `0` / `0` / `0/0` | — | — | `10t` |
| `512` | **胜 `5/5F`** | `564` / `20/20` / `20/33` | `18` / `8` | `4` / `2` / `1` / `2/2` | **`f3_fume` (`10t`, 契 `corrode_thorn`)** | `corrode_abyss+fume` (`4t`, 胜) | `22t` |
| `999` | 败 `@1F` (`seal_slip`) | `38` / `1/2` / `1/4` | `0` / `0` | `0` / `0` / `0` / `0/0` | — | — | `10t` |
| `2025` | 败 `@5F`（精锐试炼 `corrode_abyss`） | `438` / `13/14` / `10/23` | `10` / `8` | `3` / `2` / `0` / `2/3` | `f3_fume` (`19t`, 契 `corrode_fume`) | —（未及首领，败于 5F 精锐试炼 `elite_trial_f5_0` `8t`） | `19t` |
| **合计** | **胜 `6/10` (`60%`)** | `147/151` 胜 | 通关 `14–23` | `31` 宝库 / `14` 古坛 / `9` 试炼 / **`20/22` 暗室** | **全 3 尊 3F 镇守齐测** | **双 5F 组合齐测（抵达者 `6/6` 胜、`2–4t`）** | **`<=22t`** |

> 注：在 `65bc6e7` 修复前（`d92e1ca`），`seed=101` 第 4 层第 15 战曾因 `corrode_mire` 辅助对回盾阵僵持 `313` 回合触发 `max_steps=900`；`65bc6e7` 落地 `4b` 深度破僵后，`seed=101` 最长单战收敛至 `22` 回合并顺利 5/5F 通关。

### 5.4 隔离视觉采图与干净基线哈希对照（`V1–V5`，严格不混入干净性能基线）

> 说明：`tools/playtest/campaign.ts:892` 在 `--campaign --screenshots=...` 期间刻意令 Run 1 局内保持 `screenshotsEnabled=false`（`screenshotPausedMs=0`，仅在局后拍 4 张结算/据点图），仅 Run 2 与独立单局 `V2–V5` 开启局内 `screenshotsEnabled=true`（`v1.perfComparabilityNotes` 亦显式标注混合截图状态）。下表按实际 `screenshotsEnabled` 口径逐行标明，且全 6 局均不计入第 5.1 节干净性能基线。

| 采图组 | 对应干净基线 | 种子 | 局内截图口径 | 帧数 / `p99` / `>50ms` / `lt` | 采图组终局哈希 | 与干净基线哈希/DOM 一致性 | 落盘精选图数 |
|---|---|---:|---|---|---|---|---|
| **V1-R1** | `M1A-R1` | `20261128` | `shots=OFF`（`shotPause=0ms`，仅局后 4 图） | `3,805f` / `16.8` / `0` / `0` | `aad1cf8baa9246dec42cdd5e798014a8` | **100% 比特一致** | 4（据点×3 + R1 结算） |
| **V1-R2** | `M1A-R2` | `20261129` | `shots=ON` | `3,508f` / `16.8` / `0` / `0` | `9def68ad8102e1fd509eb5e994839d83` | **100% 比特一致** | 17（全 11 模式交互与 5 层） |
| **V2** | `M4-s101` | `101` | `shots=ON` | `3,902f` / `16.8` / `0` / `0` | `96f1442270e93b78b57aa1c5fb8106c6` | **100% 比特一致** | 4（3F-1 `f3_abyss` + 暗室×2 + 终局） |
| **V3** | `M4-s7` | `7` | `shots=ON` | `4,730f` / `16.8` / `0` / `0` | `26e0172cdad472d85b56e5bd80b847a9` | **100% 比特一致** | 3（3F-2 `f3_kiln` + 4F 蚀潮涌漫 + 4F） |
| **V4** | `M4-s512` | `512` | `shots=ON` | `4,316f` / `16.8` / `0` / `0` | `00c51576830572760aa4435654104022` | **100% 比特一致** | 2（3F-3 `f3_fume` + 5F） |
| **V5** | `M2 / M4-s42` | `42` | `shots=ON` | `1,157f` / `16.8` / `0` / `0` | `467a8d981f5e65dbe5e9bbf7bf6a98fb` | **100% 比特一致** | 2（战败结算页 + 精锐试炼） |

---

## 6. 硬件 GPU 24Hz 烟测跟踪（`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

- 上一基线 `af54673` 在 `--gpu` 24Hz（`measuredHz=24Hz`，**严禁与第 3–5 节 60Hz 数据混比**）下 2/2 稳定复现冷 `walkBurst` `423.8ms / 552.4ms` 与冷 B1 `127.1ms` 合成停顿（全程 `LongTasks=0`）；
- `@mon-fx` 已在 `dev-fx @ 5e26bc9`（`SYNC.md [06:56]`）推进 R8 首战暖机并自检出冷启动全字形 `strokeText` 耗时，待其合入 `main` 后 QA 将在同一 `--gpu` 口径重测验效。

---

## 7. 跨组观察与已移交跟踪项

1. **`[P1 平衡收敛跟踪 → @mon-content / @mon-boss]` 默认 11 模式 4–5F 遗物与共鸣饱和**：通关局 `14–23` 件遗物 / `7–8` 共鸣 / 5F 首领 `2–4` 回合速融；`@mon-core @ 707ab6e` 已解绑 `relic_obsidian_jade` 测试锁，待 `@mon-content` R33 遗物标签收敛与 `@mon-boss` 5F 三阶段首领合入 `main` 后同口径重跑 10 种子对照。
2. **`[P1 跨组单测超时脆弱 → @mon-world]` `tests/dungeon-themes.test.ts:2973` 默认 `5,000ms` 超时边界**：500 种子 4F 潮汐验证实测 `4,174ms–5,579ms` 紧贴 Vitest 默认 `5,000ms` 线，主机多组并发时偶发超时，建议为该 `it(...)` 及 `:3578`（第二组 500 种子 4F 潮汐压力测试）显式加 `, 15_000` 超时参数。
3. **`[P2 视觉微调跟踪 → @mon-boss]` 3F 首领第 1 回合横幅轻压 `◎ 攻击目标`**：已在 `65bc6e7` 三尊 3F 首领实拍中确认，`dev-boss @ 83d487c` 已上移 `18px` 待合主线。
4. **`[P1 性能排查跟踪 → @mon-fx]` `--gpu` 24Hz 冷 `walkBurst` / 冷 B1 合成停顿**：待 `dev-fx` R8 暖机瘦身合入 `main` 后复测。

---

## 8. 实机截图索引（全量 `65bc6e7` · 32 张，与 `tools/playtest/screens/` 严格 1:1）

- **归灯据点 & 36 解锁 & 持久化 F5（3 张）**：[campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) · [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) · [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png)
- **隐藏暗室破壁与领奖（4 张）**：[campaign-run2-secret-room-revealed.png](../tools/playtest/screens/campaign-run2-secret-room-revealed.png) · [campaign-run2-secret-room-claimed.png](../tools/playtest/screens/campaign-run2-secret-room-claimed.png) · [seed101-normal-run1-secret-room-revealed.png](../tools/playtest/screens/seed101-normal-run1-secret-room-revealed.png) · [seed101-normal-run1-secret-room-claimed.png](../tools/playtest/screens/seed101-normal-run1-secret-room-claimed.png)
- **3F 三尊镇守齐装 & 战中界面（5 张）**：[seed101-normal-run1-boss-battle.png](../tools/playtest/screens/seed101-normal-run1-boss-battle.png)（3F-1 `f3_abyss`） · [seed7-normal-run1-boss-battle.png](../tools/playtest/screens/seed7-normal-run1-boss-battle.png)（3F-2 `f3_kiln`） · [seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png)（3F-3 `f3_fume`） · [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png)（Run 2 `f3_kiln`） · [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png)
- **默认 11 模式交互弹窗（6 张）**：[campaign-run2-altar.png](../tools/playtest/screens/campaign-run2-altar.png) · [campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) · [seed42-normal-run1-elite-trial.png](../tools/playtest/screens/seed42-normal-run1-elite-trial.png) · [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) · [campaign-run2-battle-reward.png](../tools/playtest/screens/campaign-run2-battle-reward.png) · [campaign-run2-vault.png](../tools/playtest/screens/campaign-run2-vault.png)
- **五层主题探索（含 4F 蚀潮涌漫与沉降暗渠）& 机关（9 张）**：[campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) · [campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png) · [campaign-run2-floor-3.png](../tools/playtest/screens/campaign-run2-floor-3.png) · [campaign-run2-floor-4.png](../tools/playtest/screens/campaign-run2-floor-4.png) · [campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) · [campaign-run2-trap-triggered.png](../tools/playtest/screens/campaign-run2-trap-triggered.png) · [seed7-normal-run1-tide-surge.png](../tools/playtest/screens/seed7-normal-run1-tide-surge.png) · [seed7-normal-run1-floor-4.png](../tools/playtest/screens/seed7-normal-run1-floor-4.png) · [seed512-normal-run1-floor-5.png](../tools/playtest/screens/seed512-normal-run1-floor-5.png)
- **结算页与终局画面（5 张）**：[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) · [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) · [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) · [seed101-normal-run1-final.png](../tools/playtest/screens/seed101-normal-run1-final.png) · [seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png)
