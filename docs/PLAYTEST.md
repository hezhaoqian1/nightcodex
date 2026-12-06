# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、**17 局**干净 60Hz 性能基线真机试玩（`screenshotsEnabled=false`，`M1A` 2 局 + `M2` 4 局 + `M3` 1 局 + `M4` 10 局）与 **14 组**独立 60Hz `walkBurst` 探针、**1 组**独立 `--gpu` 24Hz 排查（`M5-GPU`，严格标明 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）、**4 组**隔离视觉采图复跑（`V1–V4`，统一 `screenshotsEnabled=true`，严格标明 `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`，仅作视觉与终局哈希一致校验、不作性能达标口径）、确定性哈希与 **32 张**精选实机截图，均产自同一提交 **`b9082e7`**（`dev-qa @ 36d0b34` 无冲突合入最新 `github/main @ eb25a0a`，囊括全 6 组最新主线：Content Ship #5 `1f42c86` 108 遗物规范标签与 `enc_f2_elite_rime` 校准、Core `a82c752` 战中 `<180ms` 同键丢弃 + `af6369e` 切目标清防抖 + `64c80c5` 切层预热 `54→19` + `b79f767` R59 闭环 + `eb25a0a` 主战同名 `-1` 仅入谱推荐、Boss `b9eacb7`/`551a31c` `f3_abyss` 三路打断与 `f5_warden_brazier` P3 土火化/`maxSelfEmber: 5`/随从破盾 + `53c2a34` `f3_kiln` 二阶 `60→36`、World `f0f379e` 2F 残碑回廊青苔断碑山花与 `[R56-4]` Part 2 + `3194c4f` 3F/5F 首领厅防劈墙/清野/5F 8 格警戒/多门宝库守卫、UI `3ac8ce6` R62+R63 共鸣防裁切/遗物代价账本/后排五行徽标/首领 `[P]` 锁态/`creatures.ts` 性能优化、FX R14–R16，以及 QA `4150431` + `c117d58` + `36d0b34` 多轮独立只读红队全清）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。全部规范 60Hz 性能数据均采自 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=b9082e7)`；`--gpu` 24Hz `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` 硬件合成数据单列第 6 节；视觉采图（`V1–V4`、`[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）单列第 5.4 节与第 8 节，**严禁跨口径混比**。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`b9082e7` / `main @ eb25a0a`）比上一版文档基线（`3febbae` / `main @ 1c331ed`）明显更好玩、更顺滑也更耐看：在探针口径更严（`36d0b34` 单帧 pause 跨越释放 + 据点 Run 2 启程正式入账 gameplay）的前提下，17 局 60Hz 干净实机 `35,944` 帧做到 `>50ms = 0`、`LongTasks = 0`、全域最高单帧仅 `33.4ms`（`>20ms` 降至 `0.070%`），且 2F 残碑回廊青苔山花浮雕、5 共鸣零裁切、后排五行徽标、行动条敌我标、遗物代价总账与 3F/5F 首领公平性校准全部实拍兑现；当前最影响后续体验的 3 块真实短板也清晰锁定：5F 镇守在未抽中 `f5_warden_brazier` 时仍会回落为无阶段 `bossState === null` 的 3F 旧兽组合、高遗物堆叠下结契惩罚（实拍 `▼契-30%`）仍易把结契率压死在 `5%` 保底，以及 Batch 8B 12 只新兽在 152 场实机战斗中仍有 `10/12` 未露面。**

- **明显更好玩的硬证据（来自 `b9082e7` 据点双夜实玩 `M1A` + 10 种子 `M4` + 亲眼审图 `V1–V4`）**：
  1. **性能与流畅度跨越式提升——连「据点启程 + 5 层 18 战 19 遗物 8 共鸣通关」都能跑出 `0 / 3,319` 帧 `>20ms`（`@mon-core 64c80c5` + `@mon-world f0f379e` + `@mon-ui 3ac8ce6` `creatures.ts`）**：
     - 上一版 `3febbae` 17 局 60Hz 主扫（`38,879` 帧）有 `45` 帧 `>20ms`（`0.12%`）及 `1` 次瞬时 `51ms` LongTask；
     - 本版 `b9082e7` 在**更严格探针**（`36d0b34` 取消多黑 1 帧并把 Base Camp `[Enter]` 启程 Run 2 正式计入 gameplay）下，17 局 60Hz 合计 `35,944` 帧实现 **`>50ms = 0 (0.000%)`、`LongTasks = 0 (17/17 局全零)`、全域最高单帧 `33.4ms`、`>20ms = 25 (0.070%)`**；14 组 60Hz `walkBurst`（`917` 帧）更是 **`14/14` 全部 `max <= 16.8ms / >20ms = 0 / >50ms = 0 / lt = 0`**！
     - 最具说服力的单局实证：据点第二夜 `M1A-R2`（`seed=20261129`，跨 5 层 18 战 19 遗物 8 共鸣含局中 F5 读档）全程 `3,319` 帧 **`0` 帧 `>20ms`（`max = 16.8ms`、`beMax = 16.8ms`、`lt = 0`）**，`M4-s101`（5 层 21 战 `4,232` 帧）与 `M4-s512`（5 层 18 战 `3,510` 帧）同样全程 **`0` 帧 `>20ms`**！
  2. **从据点开始的完整两夜循环更丝滑、更爽快（`M1A` 双夜实证 + `@mon-boss 551a31c`/`53c2a34`）**：
     - 第一夜（`seed=20261128`）干净存档起步，连探 1F 暗室与宝库，携 5 件遗物（2 共鸣）进 2F 败于 `封霜兽 + 弦鸣兽`（10t），兽谱 `0 → 5/84`（`+0.6%` 共鸣）即刻解锁 **`碑印兽`**（[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png)）；
     - 退回据点换入 `碑印兽`（`五行覆盖：金/木/土 (3/5)`）并经 F5 读档 100% 留存（[campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png)）；
     - 第二夜（`seed=20261129`）实经 1F 局中 F5 断点续关，一路收集 19 件遗物激活 8 条共鸣、揭示并全领 4 座暗室、6 回合斩落 3F `f3_fume`、3 回合通关 5F（`夜墟深坛已净 · 踏破第 5 层`），兽谱跃升 `5 → 14/84`（`+1.7%` 共鸣）并一次性解锁 **8 项**据点内容含 `灰烬深夜` 与 `渊夜试炼` 两档难度（[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)）；
     - 同时在 `M4` 中，`seed=512` 实机 **7 回合打穿并当场结契校准后的 3F `f3_kiln`（二阶 `chargeShieldGain: 60 → 36`）** 后 3 回合斩落 5F `f5_warden_brazier`，`seed=101` 实机 17 回合结契 3F `f3_fume` 后 4 回合斩落 5F `f5_warden_brazier`。
  3. **画面质感与战中可读性跳升一个世代（`@mon-world f0f379e`/`3194c4f` + `@mon-ui 3ac8ce6` + `@mon-fx R14–R16`）**：
     - 2F「残碑回廊」墙帽青苔断碑山花浮雕、镶嵌残碑地砖与提亮后的 2F 小地图清晰利落（[campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png)）；
     - 战中顶部行动条新增 `敌`/`我` 阵营标、后排铭牌左侧补齐 12px 五行徽标与 `[J] 越排满伤` 标签、结契栏新增 `✦ 新种` 徽标与 `[P] 结契 ×` 锁态、上版被吐槽 4 次的 **5 共鸣条右缘裁切已彻底修复**（[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 9 遗物 5 共鸣零裁切，[campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) 15 遗物 8 共鸣带清晰横向滚动条），右下遗物栏新增 `▼ 代价 ×N` 累积总账，4F 蚀潮涌漫与高对比度试炼/遗物弹窗零遮挡（[seed512-normal-run1-tide-surge.png](../tools/playtest/screens/seed512-normal-run1-tide-surge.png)、[seed101-normal-run1-elite-trial.png](../tools/playtest/screens/seed101-normal-run1-elite-trial.png)）。
- **仍需紧盯的 3 项真短板（实机数据 + 亲眼审图佐证，零粉饰）**：
  1. **5F 镇守未抽中 `f5_warden_brazier` 时回退为无阶段普怪组合（`@mon-boss` + `@mon-content` 高优）**：在 `b9082e7` 全部 6 场 5F 终局战（`M1A-R2` + `M4` 5 胜局）中，仅 `M4-s101`（4t）与 `M4-s512`（3t）抽中三阶 `f5_warden_brazier`，其余 **4/6 场**（`M1A-R2`、`M4-s77`、`M4-s2025`、`M4-s4096`）刷出 `corrode_fume + corrode_abyss`（2–6t，因 3F 规格仅绑 `floor: 3` 导致 5F `bossState === null`），与 `@mon-core [05:53]` 实机反馈高度吻合，亟待 5F-B/C 首领池（如 `f5_abyss_fume`）与 5F 显式遭遇落地。
  2. **多遗物负面结契叠加 + 2F `seal_rime + echo_string` 仍压低中前期体感（`@mon-content`）**：[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 实拍 9 件遗物累计 `▼契-30%` 叠加 `▼敌-9%` 将 3F 镇守起手结契率压至 `5%` 保底；2F `seal_rime + echo_string` 依然带走了 `M1A-R1`（10t）与 `M4-s42`（8t）两局（期待 R48 盾奶回调与负面封顶尽早合入主线）。
  3. **Batch 8B 12 只新兽在自然流程中仍偏稀有 + 1 处首领教练文案小瑕疵**：在 12 局 152 场自然战斗（`M1A` 2 + `M4` 10）中，Batch 8B 12 只新兽仅出现 **`4` 次 / `2` 种**（`seal_gate` ×2、`corrode_niter` ×2），`10/12` 零露面；另 [seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png) 右下首领教练弹窗出现「请先将气血压线满足结契条件」（疑由替换旧词残留「压线」，建议改为「请先压低气血满足结契条件」）。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`3febbae` / `main @ 1c331ed`） | 当前单 SHA（`b9082e7` / `main @ eb25a0a`） | 变化结论 |
|---|---|---|---|
| **全仓自动化门禁** | `265` 文件 / `2,889` 用例 PASS（`vite build 456ms`，`parity 544/544`） | **`291` 文件 / `3,115` 用例 PASS**（`290/290` 非 balance-sim 于 `b9082e7` 实跑 `3,059/3,059` + 同源 `balance-sim 56/56`；`tsc=0`、`vite build 776ms`、`parity 537/537 + 7/7 ZERO-DIFF`、`tests/regression/` `14/14` `151/151`） | **+26 文件 / +226 用例**，锁步与构建全绿 |
| **60Hz 帧率平稳度（17 局干净）** | `38,879` 帧，`>20ms = 45 (0.12%)`，`>50ms = 0`，`lt = 1 (51ms)`，全域 `max = 50.0ms` | **`35,944` 帧，`>20ms = 25 (0.070%)`，`>50ms = 0`，`lt = 0 (17/17 局全零)`，全域 `max = 33.4ms`**（探针更严：单帧 pause 跳过 + Run 2 启程入 gameplay！） | **`>20ms` 比例降 `39.9%`，全域 `max` `50.0ms → 33.4ms`，`LongTasks` 全清零** |
| **60Hz `walkBurst`（14 组）** | `918` 帧，`max=33.4ms / >20ms=1 / >50ms=0 / lt=0` | **`917` 帧，`14/14 passed`，`max=16.8ms / >20ms=0 / >50ms=0 / lt=0 / zeroMove=0 / rebuilds=0`** | **全 14 组锁死 60Hz 平直线（`0` 帧 `>20ms`）** |
| **`--gpu` 24Hz `[LOW-HZ]`** | 首跑 `ok=true`（`walkBurst max=43.1ms / over50=0`；全跑 `1,278f o50=1 max=84.5ms`） | **首跑 `ok=true`**：`walkBurst 60f med=42.4 / max=43.0ms / o50=0 / lt=0`；全跑 `526f med=42.3 / p99=43.2 / max=84.9ms / o50=2 / lt=0`，哈希 `55b65c92eb` 比特一致、实装 `a82c752` 后 `0` 失步 | 在 live `<180ms` 同键丢弃下 24Hz 零失步通过 |
| **据点长夜战役（M1A 2 局）** | R1 止步 2F（`0→4/84`）→ R2 5F 通关（`21` 战 `17` 遗物 `4→13/84`，解锁 `7` 项） | **R1 止步 2F（`0→5/84` 立即解锁 `碑印兽`）→ 据点换阵 F5 留存 → R2 5F 通关（`18` 战 `19` 遗物 `8` 共鸣 `5→14/84`，解锁 `8` 项含双高难，全程 `0/3,319` 帧 `>20ms`！）** | 据点构筑与次夜通关体验、帧率双创新高 |
| **10 种子默认 11 基准（M4）** | `5/10` 胜（种子 `1,42,77,101,256,512,999,1337,2025,4096`） | **`5/10` 胜**（同 10 颗种子；`s77` 由 3F 败翻盘为 20 战 21 遗物 5F 胜，`s512` 7t 结契新 `f3_kiln` + 3t 胜 5F `f5_warden_brazier`；受 `3194c4f` 首领厅与多门宝库收紧后地图路径变化影响，`s999` 落 2F） | 同 10 种子稳居 `5/10`，且多门宝库与首领厅走位更真实 |

### 1.2 亲眼审图确认的视觉实况（`b9082e7` 实拍，8 张核心关键帧逐图人工复核）

1. **据点归来与 R62/R63 底部渐隐**：[campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) 实拍 `上局归来（夜行止步）：第 2/5 层 · 胜 5 战 · 遗物 5 件 · 兽谱 0 → 5/84 · 共鸣 +0.6%`、`碑印兽` 一键替换 `[3]`、底部 `↓ 下滑查看更多夜兽` 柔和渐隐无生硬截断；[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) 实拍 `夜墟深坛已净 · 踏破第 5 层`、`5/84 → 14/84`、6 张入谱卡与 `解锁据点新内容：夜巡竹灯、锈蚀兽、井鸣兽 等 8 项`，排版零错位。
2. **2F 残碑回廊青苔山花 & 5F 幽鸣钟廊 8 共鸣防裁切**：[campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png) 实拍 `@mon-world f0f379e` 2F 青苔断碑山花墙帽、镶嵌残碑、提亮 2F 小地图与 `@mon-ui 3ac8ce6` `▼ 代价 ×4`；[campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) 实拍 5F 紫铜石墙与 15 件遗物 8 条共鸣的 `.nc-synergy-strip--dense` 横向滚动条。
3. **战中可读性全面升级（`敌`/`我` 标、后排五行标、5 共鸣零裁切、4F 蚀潮 & 精锐试炼）**：[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 实拍 `f3_fume` 战中 9 遗物 5 共鸣 100% 完整落框（上版第 5 枚裁切彻底闭环）、行动条 `敌`/`我` 阵营标、后排木行徽标、`✦ 新种`、`[P] 结契 5% ✕` 锁态；[seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png) 实拍 `f3_kiln` 战中 `[J] 越排满伤`、`▲契+35%` 与 4 共鸣（顺带揪出右下教练浮窗「气血压线」轻微语病）；[seed512-normal-run1-tide-surge.png](../tools/playtest/screens/seed512-normal-run1-tide-surge.png) 实拍 4F 蚀潮 WCAG 角标与顶部居中遗物浮窗零遮挡；[seed101-normal-run1-elite-trial.png](../tools/playtest/screens/seed101-normal-run1-elite-trial.png) 实拍高对比度精锐试炼双卡与更新后的暂离指引文案。

---

## 2. 自动化门禁与「改前挂 / 改后过」实证（`b9082e7`）

### 2.1 当前单 SHA `b9082e7` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| Node v26 Strip-Only 入口 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --help` | **EXIT 0**（7/7 `tools/playtest/*.ts` 原生 `stripTypeScriptTypes` 全通） |
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 生产构建 | `npm run build` | **PASS**（`776ms`，`dist/assets/index-BngXV5YJ.css` `197.29 kB` / `index-x5oQBp_S.js` `3,376.20 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `537/537 PASS` `861bbc7a08dde844` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 全仓单元测试 | `npx vitest run --exclude tests/balance-sim.test.ts --maxWorkers=2` + 同源 `balance-sim` | **`291/291` 文件 `3,115/3,115` PASS**（`290/290` 非 balance-sim 于 `b9082e7` 实跑 `3,059/3,059` `140.19s` + `src/data/` 与 `src/sim/battle/` 逐字节同源 `1f42c86` `balance-sim.test.ts 56/56`；QA 回归集 `tests/regression/` `14/14` 文件 **`151/151` PASS** `4.48s`） |
| 独立红队审查链 | `4150431`（`2ebedb7e R3 APPROVE`）→ `c117d58`（`a28036d5 R2 APPROVE`）→ **`36d0b34`**（双并行严审 `cea7679f` + `a7ef3e7f` 共挖 9 项真问题 → 修复 8 项代码/测试 → `fb91ed4a R3 VERDICT: APPROVE (0/0/0)`） | 全部代码/测试缺陷清零；本报告刷新闭合最后 1 项 `#1 [P0]` 文档滞后并同步送审 |

### 2.2 改前挂 / 改后过实证（近期最大提交 `36d0b34` + 前置 `3febbae`）

- **近期最大 QA 提交 `36d0b34`（8 文件 `+983/-260`）隔离 worktree 实证**：
  - 改前（`36d0b34~1 = a828d42` 代码 + `36d0b34` `closed-bugs-r9`/`r10` 回归测试）：**`BEFORE_EXIT=1`** — **`2 failed (2), 4 failed | 27 passed (31)`**：
    1. `closed-bugs-r10:766`：`TypeError: resumePerfRecordingWithStatus is not a function`；
    2. `closed-bugs-r10:809`：`AssertionError: expected 2 to be 1`（旧版 `skipGameplayRafRemaining = 2` 黑掉恢复后首帧真实游戏帧）；
    3. `closed-bugs-r10:3537`：`TypeError: computeMedianRafPeriodMs is not a function`；
    4. `closed-bugs-r9:1386`：`AssertionError: expected false to be true`（旧版 `validateBattleEntries` 在 `motion='normal'` 下放行 `shots=ON/OFF` 混用）。
  - 改后（`36d0b34` 代码 + 测试）：**`AFTER_EXIT=0`** — **`2 passed (2), 31 passed (31)`**（`844ms`）。
- **前置核心提交 `3febbae`（5 文件 `+379/-18`）隔离 worktree 实证**：
  - 改前（`3febbae~1` 代码 + `3febbae` 测试）：**`BEFORE_EXIT=1`** — **`1 failed | 26 passed (27)`**（`closed-bugs-r10:2808` `AssertionError: expected 2 to be 1`）；
  - 改后（`3febbae` 代码 + 测试）：**`AFTER_EXIT=0`** — **`2/2` 文件 `27/27 PASS`**（`641ms`）。

---

## 3. 干净 60Hz 主扫汇总（`b9082e7`，`shots=OFF`，`17` 局 + `14` 组 `walkBurst`）

- **总计**：`17` 局（`M1A` 2 + `M2` 4 + `M3` 1 + `M4` 10）共 **`35,944` 帧 / `5,126` 步 / `177` 战 / `97/170` 结契**，外加 `14` 组 `walkBurst`（`917` 帧）：
  - **错误与失步**：`browserErrors = 0`、`pageErrors = 0`、`desyncErrors = 0`、`battleChasePillLeaks = 0`；
  - **帧率平稳度（`35,944` 帧）**：`medianMs = 16.7ms`（`60Hz`）、`p99 = 16.8ms`（17/17 局全锁 `16.8ms`）、`>20ms = 25 (0.070%)`、`>33.3ms = 16 (0.045%)`、**`>50ms = 0 (0.000%)`**、全域 `max = 33.4ms`、**`gameplayLongTasks = 0`（17/17 局全零）**；
  - **入战帧耗时**：`12/17` 局 `battleEntryMaxFrameMs = 16.8ms`，其余 `5/17` 局最高仅 `33.4ms`（`>50ms = 0`）；
  - **14 组 60Hz `walkBurst`（`917` 帧）**：**`14/14 PASS`**，`maxFrameMs = 16.7–16.8ms`、`>20ms = 0`、`>50ms = 0`、`LongTasks = 0`、`zeroMoveFrames = 0`、`cacheFullRebuilds = 0`。

---

## 4. 据点双夜长夜战役（`M1A`，干净 60Hz `shots=OFF`，`--campaign --seed=42 --floors=5`）

| 阶段 | 种子 | 结果 | 步数 / 战数 / 结契 | 遗物 / 共鸣 / POI | 60Hz 帧率（`shots=OFF`） | 终局哈希 / DOM 摘要 |
|---|---|---|---|---|---|---|
| **M1A-R1（首夜干净存档）** | `20261128` | `gameover`（F2 `seal_rime+echo_string` 10t） | `163` 步 / `5/6` 战 / `2/5` 契 | `5` 遗物 / `2` 共鸣 / 宝库2 暗室1/1 陷阱1 | `1,570f` `med=16.7` `p99=16.8` `max=33.4ms` `>20=3` `>50=0` `lt=0` `beMax=33.3ms` `bootMax=266.6ms` | `996dec0584` / `de648d01` |
| **据点归来 + F5 留存** | — | **PASS**（`[B]` 入据点，兽谱 `0 → 5/84` `+0.6%`，解锁 `starter_seal_stele`，换入 `seal_stele`，F5 留存） | — | — | `run.v1=null` / `f5PreservedLoadout=true` / `lockedChipPassed=true` | — |
| **M1A-R2（次夜 + 1F 局中 F5）** | `20261129` | **`victory`**（`夜墟深坛已净 · 踏破第 5 层`；3F `f3_fume` 6t 胜，5F 3t 胜；兽谱 `5 → 14/84`，解锁 `8` 项） | `465` 步 / `17/18` 战 / `8/11` 契 | `19` 遗物 / `8` 共鸣 / 宝库3 古坛2 暗室4/4 陷阱4 蚀潮1 | **`3,319f` `med=16.7` `p99=16.8` `max=16.8ms` `>20=0` `>50=0` `lt=0` `beMax=16.8ms`**（`preReload 33f` 含 `[Enter]` 启程 `max=16.8ms lt=0`；`postReload 3,286f max=16.8ms lt=0 bootMax=66.7ms`） | `db56919d4a` / `98944a2d` |

---

## 5. 确定性、降动效、旧模式与 10 种子扫盘（`b9082e7`）

### 5.1 跨动效 + 确定性校验（`M2`，`--seed=42 --floors=5 --motion=both --verify-determinism`，干净 60Hz `shots=OFF`）

- **4/4 局完全比特一致**：终局哈希 **`55b65c92ebe7dae01e2d1503e55696a0`**、DOM 摘要 **`0d793771`**；在实装 `@mon-core a82c752` `<180ms` 同键丢弃与 `af6369e` 切目标清防抖后，`normal` ×2、`os-reduced`、`ui-reduced` 全部 `0` 报错 / `0` 失步！
- **3 组 `walkBurst`**（`normal 65f` / `os-reduced 63f` / `ui-reduced 63f`）：全部 `PASS`、`max=16.8ms / >20ms=0 / >50ms=0 / lt=0`。

| 编号 | 动效模式 | 结果 | 帧数 | `med / p95 / p99 / max` | `>20ms / >50ms / lt` | `beMax / bootMax` | 哈希 / DOM |
|---|---|---|---|---|---|---|---|
| `M2-#1` | `normal`（run1） | `gameover`（F2 `seal_rime+echo_string` 8t） | `1,055` | `16.7 / 16.7 / 16.8 / 33.3ms` | `2 / 0 / 0` | `16.8 / 216.6ms` | `55b65c92eb` / `0d793771` |
| `M2-#2` | `normal`（run2） | `gameover`（F2 `seal_rime+echo_string` 8t） | `1,058` | `16.7 / 16.8 / 16.8 / 33.3ms` | `1 / 0 / 0` | `16.8 / 216.7ms` | `55b65c92eb` / `0d793771` |
| `M2-#3` | `os-reduced` | `gameover`（F2 `seal_rime+echo_string` 8t） | `1,044` | `16.7 / 16.7 / 16.8 / 33.4ms` | `2 / 0 / 0` | `16.8 / 233.4ms` | `55b65c92eb` / `0d793771` |
| `M2-#4` | `ui-reduced` | `gameover`（F2 `seal_rime+echo_string` 8t） | `673` | `16.7 / 16.7 / 16.8 / 33.4ms` | `3 / 0 / 0` | `16.8 / 233.3ms` | `55b65c92eb` / `0d793771` |

### 5.2 旧模式回归（`M3`，`--seed=42 --floors=5 --legacy`，干净 60Hz `shots=OFF`）

- `walkBurst`（`64f`）：`PASS`，`max=16.8ms / >20ms=0 / >50ms=0 / lt=0`。
- `M3-#1`：`gameover`（F2 `corrode_brick+echo_string` 2t），`100` 步 / `4/5` 战 / `1/8` 契 / `3` 遗物，`950` 帧 `med=16.7 / p95=16.8 / p99=16.8 / max=33.4ms`、`>20=2 / >50=0 / lt=0 / beMax=33.4ms / bootMax=250.0ms`，哈希 `9b9c49905c` / `daab7cdf`，`0` 报错 / `0` 失步。

### 5.3 Default-11 十种子 5F 扫盘（`M4`，干净 60Hz `shots=OFF`，`5/10` 胜）

- **10 组 `walkBurst`**（`62–74f`，总计 `662` 帧）：全部 **`10/10 PASS`**，`max=16.7–16.8ms / >20ms=0 / >50ms=0 / lt=0`。

| 种子 | 结果 | 层数 | 战数 / 结契 | 遗物 / 共鸣 | 首领战记录 | 帧数 | `p99 / max` | `>20 / >50 / lt` | `beMax` | 哈希 / DOM |
|---|---|---|---|---|---|---|---|---|---|---|
| `1` | `gameover` | F3/5 | `9/10` / `9/16` | `8` / `5` | F3 `f3_kiln` 3t 败 | `2,289` | `16.8 / 16.8ms` | `0 / 0 / 0` | `16.8ms` | `9bdc5a64b1` / `c03782d5` |
| `42` | `gameover` | F2/5 | `4/5` / `4/6` | `4` / `1` | —（F2 `seal_rime+echo_string` 8t） | `1,026` | `16.8 / 16.8ms` | `0 / 0 / 0` | `16.8ms` | `55b65c92eb` / `0d793771` |
| `77` | **`victory`** | F5/5 | `20/20` / `6/14` | `21` / `7` | F3 `f3_fume` 5t 胜；F5 2t 胜 | `4,185` | `16.8 / 33.3ms` | `1 / 0 / 0` | `16.8ms` | `90d97b1d95` / `1c2feff6` |
| `101` | **`victory`** | F5/5 | `21/21` / `12/20` | `20` / `7` | F3 `f3_fume` 17t 契；F5 `f5_warden_brazier` 4t 胜 | `4,232` | `16.8 / 16.8ms` | `0 / 0 / 0` | `16.8ms` | `fa2b8fc369` / `ccb9fcaf` |
| `256` | `gameover` | F3/5 | `9/10` / `7/13` | `9` / `5` | F3 `f3_kiln` 3t 败 | `1,868` | `16.8 / 16.8ms` | `0 / 0 / 0` | `16.8ms` | `173abee9cd` / `1ca19a30` |
| `512` | **`victory`** | F5/5 | `18/18` / `16/24` | `17` / `6` | F3 `f3_kiln` 7t 契；F5 `f5_warden_brazier` 3t 胜 | `3,510` | `16.8 / 16.8ms` | `0 / 0 / 0` | `16.8ms` | `d6faf93bb1` / `678b8d00` |
| `999` | `gameover` | F2/5 | `4/5` / `2/3` | `6` / `2` | —（F2 `echo_sheng+ember_forge` 8t） | `1,017` | `16.8 / 33.3ms` | `2 / 0 / 0` | `33.3ms` | `b24de2981e` / `6f8be7bd` |
| `1337` | `gameover` | F2/5 | `5/6` / `4/9` | `5` / `1` | —（F2 `ember_hearth+corrode_soot` 2t） | `1,264` | `16.8 / 33.3ms` | `1 / 0 / 0` | `33.3ms` | `21bf9efce4` / `13ea1007` |
| `2025` | **`victory`** | F5/5 | `15/15` / `3/5` | `16` / `5` | F3 `f3_fume` 10t 胜；F5 6t 胜 | `3,360` | `16.8 / 33.4ms` | `4 / 0 / 0` | `33.4ms` | `2ba0278d5e` / `b08c4ecc` |
| `4096` | **`victory`** | F5/5 | `18/18` / `7/12` | `14` / `6` | F3 `f3_fume` 7t 胜；F5 2t 胜 | `3,524` | `16.8 / 33.4ms` | `4 / 0 / 0` | `16.8ms` | `4fff329148` / `fadc8a73` |

### 5.4 隔离视觉采图复跑（`V1–V4`，`[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）

> 本节 4 组复跑均开启 `--screenshots=<dir>`（统一 `screenshotsEnabled=true`，仅作**画面实拍 + 终局状态/DOM 确定性一致性校验**，不纳入 60Hz 性能基线统计）。

| 编号 | 命令参数 | 退出码 / 状态 | 终局哈希对比干净基线 | DOM 摘要对比 | 产出 / 精选保留 |
|---|---|---|---|---|---|
| `V1` | `--campaign --seed=42 --floors=5 --screenshots=...` | `EXIT=0` (`ok=true`) | R1 `996dec0584` / R2 `db56919d4a` **100% 比特一致** | R1 `de648d01` / R2 `98944a2d` **一致** | 产 32 张 → 精选 **14** 张 |
| `V2` | `--seed=101 --floors=5 --screenshots=...` | `EXIT=0` (`ok=true`) | `fa2b8fc369` **100% 比特一致** | `ccb9fcaf` **一致** | 产 16 张 → 精选 **6** 张 |
| `V3` | `--seed=512 --floors=5 --screenshots=...` | `EXIT=0` (`ok=true`) | `d6faf93bb1` **100% 比特一致** | `678b8d00` **一致** | 产 17 张 → 精选 **7** 张 |
| `V4` | `--seed=2025 --floors=5 --screenshots=...` | `EXIT=0` (`ok=true`) | `2ba0278d5e` **100% 比特一致** | `b08c4ecc` **一致** | 产 15 张 → 精选 **5** 张 |

---

## 6. 硬件合成器 24Hz 排查（`M5-GPU`，`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> 严格声明：`--gpu`（`gpuDisabled=false`）在当前 Windows 无头环境中实测为 **`24Hz`**（`~42.3ms/帧`），**绝不可与 60Hz `software-60hz` 帧率数据横向对比**，仅用于验证硬件 GPU 合成器无黑屏、无失步、无冷编译长卡死。

- **执行命令**：`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --gpu --json`
- **实测结果（`b9082e7`）**：**`EXIT=0` (`ok=true`)**，`0` 报错 / `0` 失步，终局哈希 **`55b65c92ebe7dae01e2d1503e55696a0`** 与 60Hz 100% 比特一致：
  - `walkBurst`（`60f`）：`PASS`，`effectiveHz=24Hz`，`medianMs=42.4ms`，`max=43.0ms`，`>50ms=0`，`LongTasks=0`；
  - 完整局（`526f`）：`gameover`（F2 `seal_rime+echo_string` 8t），`effectiveHz=24Hz`，`medianMs=42.3ms`，`p95=42.9ms`，`p99=43.2ms`，`max=84.9ms`（2× 帧间隔），`>50ms=2`，`LongTasks=0`，`battleEntryMaxFrameMs=84.9ms`。

---

## 7. 跨组精准交接与历史项追踪（对齐 `HEAD b9082e7`）

- **已实机闭环（本轮确认关闭）**：
  - `@mon-core` `a82c752` + `af6369e`（战中 `<180ms` 同键丢弃与切目标清防抖）+ `64c80c5`（切层预热）：17 局 60Hz + 1 局 24Hz `--gpu` 全程 `0` 失步、`LongTasks = 0`（60Hz 17 局 `>20ms` 降至 `0.070%`）；
  - `@mon-boss` `551a31c`（`f3_abyss` 三路打断 & `f5_warden_brazier` P3 土火化/`maxSelfEmber: 5`/随从破盾）+ `53c2a34`（`f3_kiln` 二阶 `60→36`）+ `boss-capture.ts` 截图 pause 卫生：全部闭环（`M4-s512` 实机 7t 结契 `f3_kiln` + 3t 胜 `f5_warden_brazier`）；
  - `@mon-ui` `3ac8ce6`（R62/R63 5 共鸣防裁切、`sight_pact` 预览对齐、后排五行标、行动条敌我标、遗物代价账本、`creatures.ts` 热路径优化）：实拍 8 图全数验收 PASS；
  - `@mon-world` `f0f379e`（2F 青苔山花浮雕、2F–5F 小地图提亮、`[R56-4]` Part 2）+ `3194c4f`（3F/5F 首领厅防劈墙/清野、5F 8 格警戒、多门宝库近卫）：实拍与 17 局无冲突验收 PASS。
- **仍在追踪的 3 项高价值跨组信号**：
  1. **→ `@mon-boss` & `@mon-content`（高优）**：5F 终局战在 4/6 场胜局中回落到 `corrode_fume + corrode_abyss`（`bossState === null`），期待 5F-B/C 新首领与 5F 显式遭遇合入主线后即刻复测；另 Batch 8B 12 只新兽在 152 场实机战斗中仍有 10/12 未现身，期待 Batch 8C 遭遇聚光释放。
  2. **→ `@mon-content`（中优）**：实拍 [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 9 遗物累计 `▼契-30%` 压底 `5%`，以及 2F `seal_rime + echo_string` 仍占非首领折戟主力，期待 R48 盾奶校准与高负面遗物封顶尽早进主线（QA 已在 `c117d58` 解耦 `closed-bugs-r9` 全面放行 132/144 词条扩容）。
  3. **→ `@mon-ui` / `@mon-boss`（轻量文案）**：[seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png) 右下首领教练浮窗出现「请先将气血压线满足结契条件」，建议顺手改为「请先压低气血满足结契条件」。

---

## 8. 精选 32 张单 SHA 实机截图清单（`b9082e7`，1:1 映射 `tools/playtest/screens/`）

### 8.1 据点双夜战役（`V1`，14 张）
1. [campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) — 首夜归来据点初览（`0 → 5/84`，解锁 `碑印兽`）
2. [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) — 据点换入 `[3] 碑印兽`（五行覆盖 3/5 + 底部渐隐）
3. [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png) — 据点 F5 刷新后阵容与收获 100% 留存
4. [campaign-run1-explore-start.png](../tools/playtest/screens/campaign-run1-explore-start.png) — 首夜 1F 启程探索
5. [campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) — 首夜 2F 结算与 `碑印兽` 金框解锁横幅
6. [campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) — 次夜携带 `碑印兽` 1F 启程
7. [campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png) — 2F「残碑回廊」Round 5.8 青苔断碑山花墙帽 + 提亮小地图 + `▼ 代价 ×4`
8. [campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) — 5F「幽鸣钟廊」+ 15 遗物 8 共鸣 `.nc-synergy-strip--dense` 横向滚动条
9. [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) — 次夜战斗就绪（后排五行徽标 + 敌我行动条）
10. [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) — 3F `f3_fume` 镇守战（9 遗物 5 共鸣零裁切 + `✦ 新种` + `[P] 锁态`）
11. [campaign-run2-secret-room-revealed.png](../tools/playtest/screens/campaign-run2-secret-room-revealed.png) — 暗室破壁揭示与反剧透遥测芯片
12. [campaign-run2-secret-room-claimed.png](../tools/playtest/screens/campaign-run2-secret-room-claimed.png) — 暗室宝匣领取后状态同步
13. [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) — 次夜 5F 通关结算（`夜墟深坛已净 · 踏破第 5 层`，解锁 8 项）
14. [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) — 次夜通关终帧

### 8.2 `seed=101` 5F 通关（`V2`，6 张）
15. [seed101-normal-run1-explore-start.png](../tools/playtest/screens/seed101-normal-run1-explore-start.png) — 1F 启程探索
16. [seed101-normal-run1-battle-ready.png](../tools/playtest/screens/seed101-normal-run1-battle-ready.png) — 战中就绪面板与五行徽标
17. [seed101-normal-run1-elite-trial.png](../tools/playtest/screens/seed101-normal-run1-elite-trial.png) — 2F 精锐试炼坛 R62/R63 高对比度双卡与暂离文案
18. [seed101-normal-run1-shrine.png](../tools/playtest/screens/seed101-normal-run1-shrine.png) — 遗物祭坛三选一弹窗
19. [seed101-normal-run1-boss-battle.png](../tools/playtest/screens/seed101-normal-run1-boss-battle.png) — 3F `f3_fume` 镇守战（本局终破 5F `f5_warden_brazier`）
20. [seed101-normal-run1-final.png](../tools/playtest/screens/seed101-normal-run1-final.png) — 5F 通关终帧

### 8.3 `seed=512` 5F 通关（`V3`，7 张）
21. [seed512-normal-run1-floor-3.png](../tools/playtest/screens/seed512-normal-run1-floor-3.png) — 3F「镇碑古庭」探索与小地图
22. [seed512-normal-run1-floor-4.png](../tools/playtest/screens/seed512-normal-run1-floor-4.png) — 4F「蚀渊暗渠」铜绿石墙与小地图
23. [seed512-normal-run1-floor-5.png](../tools/playtest/screens/seed512-normal-run1-floor-5.png) — 5F「幽鸣钟廊」紫铜首领层
24. [seed512-normal-run1-battle-reward.png](../tools/playtest/screens/seed512-normal-run1-battle-reward.png) — 精锐/镇守战后遗物嘉赏弹窗
25. [seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png) — 3F `f3_kiln` 镇守战（`[J] 越排满伤` + `▲契+35%` + 教练文案复核）
26. [seed512-normal-run1-tide-surge.png](../tools/playtest/screens/seed512-normal-run1-tide-surge.png) — 4F 蚀潮涌漫 WCAG 角标 + 顶部居中遗物浮窗
27. [seed512-normal-run1-final.png](../tools/playtest/screens/seed512-normal-run1-final.png) — 5F 通关终帧（7t 结契 `f3_kiln` + 3t 胜 `f5_warden_brazier`）

### 8.4 `seed=2025` 5F 通关（`V4`，5 张）
28. [seed2025-normal-run1-vault.png](../tools/playtest/screens/seed2025-normal-run1-vault.png) — 藏器宝库抉择弹窗
29. [seed2025-normal-run1-altar.png](../tools/playtest/screens/seed2025-normal-run1-altar.png) — 血契古坛抉择弹窗
30. [seed2025-normal-run1-trap-triggered.png](../tools/playtest/screens/seed2025-normal-run1-trap-triggered.png) — 廊道机关触发实拍
31. [seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png) — 3F 镇守战实拍
32. [seed2025-normal-run1-final.png](../tools/playtest/screens/seed2025-normal-run1-final.png) — 5F 通关终帧

---

## 9. 可复现标准命令（Node v26 Strip-Only 规范）

```powershell
# 1. 干净 60Hz 据点双夜持久战役（shots=OFF）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --seed=42 --floors=5 --json

# 2. 干净 60Hz 跨动效 + 确定性验证（normal ×2 + os-reduced + ui-reduced）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --motion=both --verify-determinism --json

# 3. 干净 60Hz 旧模式回归（?legacy=1）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --legacy --json

# 4. 干净 60Hz Default-11 十种子 5F 扫盘
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=1,42,77,101,256,512,999,1337,2025,4096 --floors=5 --json

# 5. 硬件合成器 24Hz 排查（[LOW-HZ / NON-COMPARABLE WITH 60Hz]）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --gpu --json

# 6. 隔离视觉采图（[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --seed=42 --floors=5 --screenshots=D:\learn-data\.tmp\shots-campaign --json
```
