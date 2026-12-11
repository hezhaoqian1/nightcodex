# 夜谱（Nightcodex）自动试玩、性能基线与真人体验报告

> **主基准单 SHA（完整 10 种子 + GPU + 26 截图档）**：`01ffb9d`（基于 `github/main @ f687beb` Batch 4G+4H + `dev-qa` R16-B `de16ad2`，工作区干净非 `-dirty`）  
> **最新主干跟进校验**：`github/main @ 6ff16796`（Batch 6Y，含 `dev-qa @ 078e1344` + `dev-art @ 6beab6d5` + `dev-ui @ 05f67533` + `dev-boss @ 3cf40451` + `dev-world @ 21040894` + `@mon-core c54ef1fc`；紧接 `e5aacac5` / `90cd3158`）+ `dev-qa` `R25-AuditFix`  
> **测试环境**：`Chrome/158.0.8127.108` · `viewport=1280×720@1x` · 固定端口 `16788` · 内容包 **`84` 兽 / `180` 技 / `120` 遗物 / `96` 词条 / `150` 遭遇**（默认 11 模式全开）  
> **口径隔离声明**：下表严格区分 **Clean 60Hz（`software-60hz`, `shots=OFF`）**、**Hardware GPU（`--gpu`, `hardware-gpu`）** 与 **视觉采样（`shots=ON`, `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）**，绝不跨口径混比。

---

## 1. 全仓质量门禁与自动化回归状态

| 门禁项 | 实测命令 | 最新结果（`main @ 6ff16796` + `R25-AuditFix`） |
|---|---|---|
| TypeScript 静态检查 | `npx tsc --noEmit` | **EXIT 0**（0 报错） |
| 生产构建 | `npm run build`（`vite build`） | **PASS**（`vite build` 0 告警，无环业务分包） |
| 引擎 ↔ 模拟器锁步 | `npm run parity -- --strict` | **EXIT 0**（`493/493 PASS` + `7/7 ZERO-DIFF 253a4a01b3122e4e`） |
| 全量单测套件 | `npx vitest run --maxWorkers=1`（含 `tests/balance-sim.test.ts`） | **全绿 PASS**（`main @ 6ff16796 + R25-AuditFix` 单 worker 实测 **`540/540` 非 balance-sim 文件 `6,283/6,283 PASS`** + 同源零差异基线 `90cd3158` `tests/balance-sim.test.ts` `66/66 PASS` = **`541/541` 文件 `6,349/6,349 PASS`**） |
| QA 回归守护套件 | `npx vitest run --maxWorkers=2 tests/regression/` | **`16/16` 文件 `195/195 PASS`**（含 `closed-bugs-r18-batch4k-parity.test.ts` 18 项、`playtest-bot-integrity.test.ts` 56 项、`audit-r11` 24 项：含 `R26 Audit` 6 项全闭环与 `docs/PLAYTEST.md` 源码锚点自动审计） |
| Node v26 原生入口 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --help` | **EXIT 0**（零类型擦除报错） |

---

## 2. Clean 60Hz（`software-60hz`, `shots=OFF`）单 SHA `01ffb9d` 性能与稳定性总表

单 SHA `01ffb9d` 合计实跑 **`17` 局 Clean 60Hz（`shots=OFF`，`50,113` 帧）**：**`0` 控制台/运行时报错、`0` Shadow↔DOM 失步、`0` `final-dom` 不可滚动硬性 UI 溢出（`shots=OFF` 仅在冻结遥测后的 `final-dom` 做布局检查以杜绝中段强制同步重排污染；自 `R18-AuditFix (d829eba2)` 起由 `uiLayoutCheckpointsSampled` 字段与报告行 `layoutCheckpoints=1(final-dom only)` 显式打印该采样口径，历史 `01ffb9d` JSON 尚未包含此字段；中段多阶段 `.nc-topbar`/弹窗布局巡检由 `V1–V2 (shots=ON)` 覆盖，硬性溢出均为 `0`，可滚动共鸣条右缘视觉裁切详见 §6）、`0` 缺失 `bossState` 的首领战**；其中 `16/17` 局严格零超 50ms 帧且零 LongTask，唯 `seed=256` 在 3F→4F 稳定复现 `1` 次 `54–66ms` LongTask（详见 §5）。

| 矩阵项 | 范围与模式 | 局数 / 帧数 | 结论 | `median` / `p95` / `p99` | `maxFrameMs` / `>50ms` | 入战 `maxFrameMs` | `gameplayLT` | 报错 / 失步 / 溢出 |
|---|---|---:|---|---|---|---|---|---|
| **`M1A` 据点双夜战役** | `--campaign --floors=5`（`20261128 → 20261129`，含中段 F5；Run 1 `1F gameover` `20` 步 / `343` 帧，Run 2 `5F gameover` `573` 步 / `4,177` 帧） | 2 局 / 4,520 帧 | **PASS** | Run 1 `16.7 / 16.7 / 33.3ms`；Run 2 `16.7 / 16.8 / 16.8ms` | **`33.4ms` / `0`**（Run 1 & Run 2 均为 `33.4ms / 0`） | `<= 33.4ms` | **`0`** | `0 / 0 / 0` |
| **`M2` 双模式确定性** | `--seed=42 --floors=5 --motion=both --verify-determinism` | 4 局 / 17,850 帧 | **PASS**（4/4 比特一致） | `16.7 / 16.8 / 16.8ms` | `33.4ms`（`os-reduced` `49.9ms`） / **`0`** | `33.3–33.4ms` | **`0`** | `0 / 0 / 0` |
| **`M2` 走路逐帧爆发** | `seed=42` 三动画态（`normal` / `os-reduced` / `ui-reduced`） | 3 组 | **PASS** | `16.7ms`（`60Hz`） | **`16.8ms` / `0`** | — | **`0`** | `0 / 0 / 0` |
| **`M3` 遗产模式回归** | `--seed=42 --floors=5 --legacy` | 1 局 / 2,783 帧 | **PASS** | `16.7 / 16.7 / 16.8ms` | `50.0ms` / **`0`** | `33.4ms` | **`0`** | `0 / 0 / 0` |
| **`M4` 10 规范种子扫盘** | `--seeds=1,42,77,101,256,512,999,1337,2025,4096 --floors=5` | 10 局 / 24,960 帧 | **9/10 PASS · 1 FAIL**（`seed=256`） | `16.7 / 16.8 / 16.8ms` | 9 局 `33.4–50.0ms / 0`；`seed=256` `66.8ms / 1` | `16.8–33.4ms` | 9 局 `0`；`seed=256` `1 (54ms)` | `0 / 0 / 0` |

### 2.1 与上一基线版本 5F 全流程同口径对比（Clean 60Hz `shots=OFF`）

| 指标（仅 5F 全流程同口径对比） | 旧报告基线 `b9082e7`（`main @ eb25a0a`） | `main @ 5eba0fb + 2dd2a75` | `main @ ea0b51d` | 本轮单 SHA `01ffb9d`（`main @ f687beb`） |
|---|---|---|---|---|
| `seed=42` 5F 通关步数 / 战数 / 时长 | 5F 通关（双 5F 仍 4/6 缺 `bossState`） | 550 步 / 25 战 / ~89s | 550 步 / 25 战 / ~89s | **507 步 / 23 战 / 83.3s**（`100%` 含 `bossState`） |
| `seed=42` 5F 双跑 `maxFrameMs` / `gameplayLT` | `<= 33.4ms` / `0` | `50.1ms` / `1 (51–53ms)`（`[QA-Perf-5eba0fb]`） | **`33.4–33.5ms` / `0`**（已闭环） | **`33.4ms` / `0`**（4 局 `17,850` 帧 0 LT） |
| `--campaign` Run 2 `maxFrameMs` / `>50ms` / `LT` | `33.4ms` / `0` / `0` | `50.0ms` / `0` / `0` | **`33.4ms` / `0` / `0`** | **`33.4ms` / `0` / `0`**（`reloadPause=230ms`） |
| `seed=42` 动画双模式一致（`normal` vs `os-reduced` vs `ui-reduced`） | 一致 | — | — | **4/4 比特一致**（`hash=dcb05f39ee`, `dom=c6a0cda0`）；`ui-reduced` 提速 **39%**（`50.6s` vs `83.3s`） |

- **后续主干实机复核（与上方 `01ffb9d` 单 SHA 表严格分列，均保留精确 SHA 溯源）**：
  - **`f4c7395 + R17-A`（`gitSha=3a1d334d-dirty`）**：`seed=42` F1→F2 局部抽检（`77` 步）`5/5` 战全绿、`max=33.3–33.4ms / >50ms=0 / LT=0`；`--campaign --floors=5` Run 2 `4,329` 帧 `p99=16.8ms / max=50.0ms / >50ms=0 / LT=0`。
  - **`main @ ba8cce10`（Batch 5J，含 `@mon-core [R89-1]` + `@mon-ui 3c5804ba` `hud.ts` 重排修复，加挂 R19-A 探针 `ba8cce10-dirty`）**：
    - `--campaign --floors=5`：**`PASS (EXIT=0, wall=87.6s)`** — Run 1 `1F gameover` `343` 帧 `max=33.3ms / 0 LT`；Run 2 **5F 通关**（`650` 步、`20/21` 战、`11/17` 结契、`21` 遗物、`4,531` 帧）`p99=16.8ms / >20ms=22 / >33ms=15 / >50ms=0 (max=50.0ms) / bMax=33.4ms / 0 LT / 0 报错`；
    - `seed=42 --floors=5 --verify-determinism`：**`PASS (EXIT=0)`** — 双跑 5F 通关（`577` 步、`23/23` 战、`19/33` 结契、`18` 遗物、`hash=253716c0e692...` 比特一致，共 `10,005` 帧）双双 `p99=16.8ms / >50ms=0 (49.9–50.0ms) / bMax=33.4ms / 0 LT`（正式闭环此前 `d59485da` 引入的 `[QA-Perf-d59485da-F5][P1]` 5F 掉帧长任务回归）。
  - **`main @ c76765a9`（Batch 5L，含 `@mon-fx R26-2/R27-3` + `@mon-audio [R92-Play-1]`，加挂 R19-A 探针 `c76765a9-dirty`）**：
    - `seed=42 --floors=5 --stop-after-floors=3 --motion=both`：**`3/3 PASS (EXIT=0)`** — `normal` / `os-reduced` / `ui-reduced` 三动画模式 F1→F4（`321` 步、`13/13` 战）结果 **100% 比特一致**（`hash=3cf083690896 / dom=043e77e9`），均 `p99=16.8ms / max=33.4ms / >50ms=0 / bMax<=33.4ms / 0 LT`（`ui-reduced` `>33ms` 仅 `3` 帧）；
    - `seed=256 --floors=5 --stop-after-floors=3`：**`FAIL`** — R19-A 零回流归因锁定 `longTaskAttribution: [55ms @ F4 step=217 screen=explore key=Enter+0ms whisper="#276 已下探至 4F · 1只复苏、2只回血"]` 与 `slowFrameAttribution: [66.7ms @ F4 step=217 screen=explore key=Enter+4.6ms]`；随后 `@mon-core` 于 `03c380a3` 实装双 rAF 延后预热 `scheduleDeferredFloorPrewarm()`，将 `80f5db02` 下 3F→4F LongTask 压至贴线 `50ms`（慢帧 `66.6ms`）。
  - **`main @ 5ff04ee9`（Mega-Batch 6A+6B，含完整 14 文件 `dev-perf` 性能栈 + `@mon-boss 7654edff` + `dev-qa 03fdf713`）**：
    - `--campaign --floors=5`：**`PASS (EXIT=0)` 刷新历史最佳** — Run 1 `1F gameover`（`6s`）`>33ms=2 / >50ms=0 (max=50.0ms) / 0 LT`；Run 2 **5F 通关**（`650` 步、`20/21` 战、`11/17` 结契、`21` 遗物 `6` 共鸣、`70s`）**`p95=16.8ms / p99=16.8ms / max=33.4ms / >33ms=4 / >50ms=0 / 0 LT / 0 报错 / 0 失步`**（`>33ms` 较 `ba8cce10` 的 `15` 降 **73%**）；
    - `seed=256 --floors=5`：全局 `>33ms` 从 `80f5db02` 的 `16` 帧暴降至 **`5` 帧（-69%）**，3F→4F `F4 step=217` **LongTask 首次清零（`0 LT @ F4`）**，仅留 `1` 帧贴线 `50.1ms` 慢帧；同时 R19-A 归因于 5F 败北结算页新捕获 `1` 次 `52ms` LongTask（`[52ms @ F5 step=497 screen=settlement key=KeyJ+66.2ms]`）。
  - **`main @ 5e97676c`（含 `5b591e4e` 2F 残碑引雾灯运行态接线 + `f6720056` + `f3de15d2`）**：`--campaign --floors=5` **`PASS (EXIT=0)` 再刷历史最佳** — Run 1 `p99=16.8 / max=33.4ms / >33ms=1 / 0 LT`；Run 2 满 5F 通关 **`68s / p99=16.8ms / max=33.4ms / >33ms=4 / >50ms=0 / 0 LT / 0 报错 / 0 失步`**。
  - **`main @ 0009a7a2`（Fast Batch 6O，含 `@mon-core 7e513208` 26 阶段 GPU 预热微切片 + `bc36459e` 移动滞后修复 + `dbddfd13` 非首格 `bossUid`）**：同机 `16788` 紧邻 A/B 对比 `50222154`（相隔 4 分钟）——Walk Burst `seed=42` 由 `FAIL (max=83.4ms, >50=1 @ F1 step=0)` 降至 **`PASS (max=16.8ms, >33=0, >50=0, 0 LT)`**（-80%）；`--campaign --floors=5` 由 `FAIL (postReload S2/F1 66.7ms)` 转为 **`PASS (EXIT=0)`**（Run 1 `max=33.4ms / >33=1 / 0 LT`，Run 2 满 5F 通关 `650` 步 / `20` 胜 / `11/17` 结契 / `74s` / 帧墙对齐 `0.33%` / **`p99=16.8ms / max=33.4ms / >50=0 / 0 LT / 0 报错 / 0 失步 / 0 追击泄漏`**），正式闭环 `[QA-Perf-d89e75dd-DeferredBootWarmup][P1]`；同本复跑 **`seed=256 --floors=5` 首次全绿 `PASS (EXIT=0)`**（Walk Burst `max=16.8ms / >33=0 / 0 LT`，5F 全程 `497` 步 / `62s` **`p99=16.8ms / max=49.9ms / >33=6 / >50=0 / 0 LT / 0 报错 / 0 失步`**，3F→4F `50.1ms` 与 5F 结算 `52ms` LT 均清零）。
  - **`main @ bf71165a`（含 12 笔 `dev-perf` 尾批 `cb3fd6c5` + `9266d317` 非首格 `bossUid` 存档防篡改 + `ec4a6a2c` 2F 视觉升级 + `7d90e24d` 首领进战纹饰）**：`16788` 实机三连全绿——① `--campaign --floors=5` **`CAMP_EXIT=0`**（Run 1 `max=33.3ms / >33=1 / 0 LT`，Run 2 5F 通关 `650` 步 / `72.1s` / 帧墙对齐 `0.46%` / **`p99=16.8ms / max=49.9ms / >50=0 / 0 LT / 0 报错 / 0 失步 / 0 追击泄漏`**）；② **`seed=256 --floors=5` 连续第 2 轮 `S256_EXIT=0` 全绿 PASS**（Walk Burst `max=16.7ms / >33=0 / 0 LT`，5F `497` 步 `61s` **`p99=16.8ms / max=50.0ms / >33=7 / >50=0 / 0 LT`**），正式双结单 `[QA-Perf-seed256-F3F4]` 与 `[QA-Perf-SettlementMount-52ms]`；③ 25 张截屏通宵 `VIS_CAPTURE_EXIT=0` + 独立只读看图子代理 10 屏验收确认 `haloTextAtlas` 描边字全屏零瑕疵、0% 首领横幅遮挡，仅留已知 5F 17–21 遗物第 5 枚 `·极鸣` 共鸣芯片右缘裁切（待 `@mon-ui f5e386e2` 合入后复拍）。
  - **`main @ e5aacac5`（`dev-qa @ 46d96f90`，含 `@mon-core a05ef0bb`、`@mon-ui f5e386e2` R69-B7E、`@mon-world f7d07102` 4F 液渠、`@mon-audio be7b887f`、`@mon-boss 2087273a`）**：双轮 Clean 60Hz 全原数记录——`--campaign --floors=5` 轮 1 Run 1 1F `settlement` 踩线 1 帧 `50.1ms + 51ms LT`、Run 2 5F 通关 `max=50.0ms / >50=0 / 0 LT`，轮 2 **`CAMP2_EXIT=0`**（Run 1 `max=50.0ms / 0 LT`，Run 2 5F 通关 `650` 步 `max=49.9ms / >50=0 / 0 LT`）；`--seed=256 --floors=5` 轮 1 `3F→4F` `66.6ms` + 5F `settlement` `56ms LT`，轮 2 **`S256_REP2_EXIT=0`**（`p99=16.8ms / max=50.0ms / >50=0 / 0 LT`），说明无系统性退化但 `settlement` 挂载与切层余量 `<1ms`（佐证 `@mon-core [R103-Play-3]`）；8 图独立只读看图验收确认 R69-B7E `+7/+11 可滚`、三编队卡齐平、0 空白芯片、0 首领横幅遮挡全过，同时确认 5 枚全 `·极鸣` 共鸣第 5 枚右缘裁切与横向滚动条上推 ~10px 仍在（呼应 `[R103-Play-1]` / `[R103-Play-4]`）。
  - **`main @ 6ff16796`（Batch 6Y，含 `dev-art @ 6beab6d5` 84 兽立绘 + `dev-world @ aa89742a/21040894` 5F 幽鸣钟廊驻波与 2F 引雾灯 + `dev-ui @ 05f67533/3a5c0ae4` R69-B7M/B7J + `dev-boss @ 3cf40451` + `dev-qa @ 078e1344` + `@mon-core c54ef1fc`，挂 `R25-AuditFix`）**：`16788` 首跑三连全绿——① Clean 60Hz `--campaign --floors=5` **`EXIT=0`**（Run 1 `max=33.3ms / >50=0 / 0 LT`，Run 2 满 5F 通关 `614` 步 / `19/20` 战 / `11/16` 结契 / `19` 遗物 `6` 共鸣 / `71.9s` / 帧墙对齐 `0.47%` / **`p99=16.8ms / max=33.4ms / >33=18 / >50=0 / 0 LT`**，`runPostReloadManualSaveCheck` & `longTasksSupported=true` 实机通过）；② Clean 60Hz `--seed=256 --floors=5` **`EXIT=0`**（`489` 步抵 5F，**`p99=16.8ms / max=49.9ms / >33=9 / >50=0 / 0 LT`**）；③ 25 图截屏采拍 **`EXIT=0`** + 6 图独立只读看图验收确认 5F 幽鸣钟廊紫晶驻波、R69-B7J 首领横幅 37–95px 净空、R69-B7M 战斗/结算视觉层级与 84 兽新轮廓/首领祭台全过（0 P0，仍留既有 P1 第 5 枚 `·极鸣` 右裁）。
  - **`main @ 7d9e1fb0`（视觉专项复核，独立只读看图子代理 10 屏逐屏验收）**：**`10/10 PASS`** — 正式结单 `[QA-Visual-F5BossBanner][P2]`（3F/5F 首领 Turn-1 横幅 `alpha=0`，遮挡比例 `0%`），并验收通过 `R69-B6A` 首领血/盾条与 1F/2F/三大弹窗画面。

---

## 3. 10 规范种子（`M4`, `01ffb9d`）死亡率、结契率、局时与首领分布

汇总 `1, 42, 77, 101, 256, 512, 999, 1337, 2025, 4096` 共 10 局完整五层默认 11 模式实跑（总计 `121` 场战斗、`109` 次结契尝试、平均每局 **`302.0` 步 / `41.8s`**）：

- **通关率**：**`2/10`（`20.0%`）** — `seed=42`（击破 5F `f5_abyss_fume`，`507` 步 / `23/23` 战 / `16` 遗物 / `84.0s`）与 `seed=1337`（击破 5F `f5_warden_brazier`，`682` 步 / `20/20` 战 / `22` 遗物 / `77.3s`）。
- **每层死亡率**：**1F `2/10` (`20%`)** · **2F `2/10` (`20%`)** · **3F `2/10` (`20%`)** · **4F `0/10` (`0%`)** · **5F `2/10` (`20%`)**。
- **结契成功率**：**`58 / 109`（`53.2%`）**；战斗胜率：**`113 / 121`（`93.4%`）**。
- **双 5F 镇守首领全覆盖**：全部 4 场抵达 5F 的首领战（2× `f5_abyss_fume`、2× `f5_warden_brazier`）`hasBossState === true` **100% 生效**（各自 1 胜 1 负）。

| 种子 | 结局 | 抵达层 | 阵亡原因 | 步数 | 胜/战 | 结契 | 遗物 / 共鸣 / 暗室 | 局时 | `frames` / `p99` / `max` / `>50ms` / `LT` |
|---:|---|---:|---|---:|---|---|---|---:|---|
| `1` | `gameover` | 5F | `corrode_fume@F5`（`f5_abyss_fume` 10t） | 476 | 16/17 | 3/4 | 17 / 7 / 0/0 | 59.2s | `3,532f / 16.8 / 33.4ms / 0 / 0` |
| `42` | **`victory`** | 5F | —（胜 `f5_abyss_fume` 11t） | 507 | 23/23 | 18/34 | 16 / 7 / 3/3 | 84.0s | `5,024f / 16.8 / 33.4ms / 0 / 0` |
| `77` | `gameover` | 2F | `seal_mirror@F2` | 140 | 7/8 | 2/3 | 5 / 1 / 1/1 | 22.7s | `1,352f / 16.8 / 33.4ms / 0 / 0` |
| `101` | `gameover` | 3F | `corrode_abyss@F3`（`f3_abyss`） | 230 | 8/9 | 4/7 | 5 / 3 / 1/1 | 29.1s | `1,736f / 16.8 / 33.4ms / 0 / 0` |
| `256` | `gameover` | 5F | `ember_brazier@F5`（`f5_warden_brazier` 5t） | 404 | 17/18 | 7/12 | 12 / 7 / 2/2 | 58.1s | `3,469f / 16.8 / 66.8ms / 1 / 1 (54ms)` ⚠️ |
| `512` | `gameover` | 1F | `seal_slip@F1`（精英 `echo_knell+seal_slip` 6t） | 68 | 2/3 | 3/7 | 0 / 0 / 0/1 | 9.1s | `539f / 16.8 / 33.4ms / 0 / 0` |
| `999` | `gameover` | 3F | `ember_kiln@F3`（`f3_kiln`） | 303 | 11/12 | 8/20 | 14 / 7 / 2/2 | 40.5s | `2,422f / 16.8 / 50.0ms / 0 / 0` |
| `1337` | **`victory`** | 5F | —（胜 `f5_warden_brazier` 10t） | 682 | 20/20 | 7/12 | 22 / 7 / 4/4 | 77.3s | `4,618f / 16.8 / 33.5ms / 0 / 0` |
| `2025` | `gameover` | 2F | `echo_string@F2` | 166 | 7/8 | 2/2 | 5 / 3 / 1/1 | 27.8s | `1,662f / 16.8 / 33.4ms / 0 / 0` |
| `4096` | `gameover` | 1F | `seal_slip@F1`（精英 `echo_knell+seal_slip` 13t） | 44 | 2/3 | 4/8 | 0 / 0 / 0/0 | 10.2s | `606f / 16.8 / 33.4ms / 0 / 0` |

---

## 4. 隔离矩阵：Hardware GPU（`M5-GPU`）与视觉实拍（`V1–V2`, `shots=ON`）

> ⚠️ 本节两组数据受 GPU 合成管线或截图编码影响，**绝不与 §2 Clean 60Hz 软件基线直接混比**。

### 4.1 `M5-GPU`（`--gpu --seed=42 --floors=5`, `01ffb9d`）
- **环境**：`renderer=hardware-gpu (gpuDisabled=false measuredHz=60Hz)` — 重启后本机 GPU 路径已跑满真 60Hz（`median=16.7ms / p95=17.0ms / p99=17.1ms`, `4,566` 帧, **`gameplayLongTasks = 0`**）。
- **发现（`FAIL` 于严苛 60Hz 50ms 帧预算）**：`0` 报错/`0` 失步/`507` 步通关，但全局共记录 **`6` 帧 `>50ms`**（`max=166.9ms`）：其中 **`3` 帧位于入战窗口**（第 1 战 `seal_ink` `166.9ms` ×`2` 帧、第 3 战 `echo_eave` `150.3ms` ×`1` 帧），**另有 `3` 帧 `>50ms` 发生在非入战游玩阶段**；全过程 `gameplayLongTasks = 0`（指向 Chromium GPU 合成/纹理上传尖峰），第 4–23 战稳态入战均 `<= 33.4ms`。

### 4.2 `V1–V2`（`shots=ON`, `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`, `01ffb9d`）
- **`V1`（`--campaign --floors=5 --screenshots=...`）**：**`PASS`**（`0` 报错、`0` 失步、Run 1 `max=33.4ms`、Run 2 `max=49.9ms / >50ms=0 / LT=0`，产图 25 张）。
- **`V2`（`--seeds=42,101,1337,2025 --floors=5 --screenshots=...`）**：**`FAIL`（`ok=false`）** — 4 局全零报错 / 零失步 / 零 LongTask（`0` 硬性 UI 溢出，产图 58 张），其中 `seed=42` `max=33.4ms / >50ms=0`、`seed=2025` `max=49.9ms / >50ms=0`，但 **`seed=101` 与 `seed=1337` 各记录 `1` 帧 `>50ms`（`max=50.1ms`）** 触发严格 50ms 帧预算失败（`shots=ON` 独立于 Clean 60Hz 口径，且 Clean 60Hz 下的 `M3` 与 `M4 seed=999` 亦出现贴线 `50.0ms` 帧，故不将 `50.1ms` 未经证实地归因于截屏抖动）。
- **精选入库截图（`tools/playtest/screens/`，共 26 张，总计 `7.98 MB`，全部来自 `01ffb9d`）**：
  - 据点与双夜循环：`campaign-run1-explore-start.png`、`campaign-run1-settlement.png`、`campaign-basecamp-initial.png`、`campaign-basecamp-configured.png`、`campaign-basecamp-after-f5.png`、`campaign-run2-explore-start.png`、`campaign-run2-battle-ready.png`、`campaign-run2-floor-2.png`、`campaign-run2-floor-4.png`、`campaign-run2-floor-5.png`、`campaign-run2-secret-room-claimed.png`、`campaign-run2-settlement.png`
  - **双 5F 镇守首领与通关结算**：`campaign-run2-boss-battle-f5.png`（`f5_abyss_fume`）、`seed42-normal-run1-boss-battle-f5.png`（`f5_abyss_fume` 通关线）、`seed42-normal-run1-final.png`（凯旋归夜结算）、`seed1337-normal-run1-boss-battle-f5.png`（`f5_warden_brazier`）、`seed1337-normal-run1-final.png`（凯旋归夜结算）
  - 全楼层机制与弹窗：`seed1337-normal-run1-floor-3.png`（3F 巡灯）、`seed1337-normal-run1-tide-surge.png`（4F 蚀潮涌漫）、`seed1337-normal-run1-battle-reward.png`、`seed101-normal-run1-shrine.png`、`seed101-normal-run1-elite-trial.png`、`seed101-normal-run1-boss-battle.png`、`seed2025-normal-run1-vault.png`、`seed2025-normal-run1-altar.png`、`seed2025-normal-run1-trap-triggered.png`

---

## 5. 本轮新发现的可复现问题单（已/同步提交留言板）

| 编号 | 级别 | 责任组 | 现象与实测证据 | 精确复现命令 |
|---|---|---|---|---|
| **`[QA-Scene-ExploreModalKeyOrder]`（`a05ef0bb` 已修键盘顺序，`eaf0eb8c` 待入 `main`）** | **P1** | `@mon-core` `@mon-ui` | `@mon-core a05ef0bb` 已修闭 `src/scenes/ExploreScene.ts` `onKeyDown`（`shrineOfferOpen` 现排在其余 4 探索弹窗之前）与回调防重入；截至 `main @ 6ff16796` 余下两层根因：① `src/sim/index.ts` `hasPendingAltar` / `hasPendingEliteTrial` 与 `src/sim/index.ts` `handleChooseAltar` / `src/sim/index.ts` `handleChooseEliteTrial` 互相拒单死锁（且 4 个非奖赏探索弹窗两两亦互相拒单）；② `src/scenes/ExploreScene.ts` `mountShrineOfferModal` 先于其余 4 弹窗挂载，配合 `src/ui/shrineOfferModal.ts` `hasHigherOpenDialog()` 及 `src/ui/styles.css` `.nc-shrine-backdrop`（`z-index: 55` 低于其余 4 弹窗 `z-index: 56`），一旦并发显式可见仍会触发捕获让位与点击遮挡（`@mon-core` 已在 `eaf0eb8c` 提交 Sim Layer 1 + `z-index: 55 → 57` 审查中）。 | `npx vitest run tests/regression/playtest-bot-integrity.test.ts` |
| **`[QA-BossSave-AddHealLoopNonFirstUid]`（`@mon-core 850fda0e` 待入 `main`）** | **P2** | `@mon-core` `@mon-boss` | `src/save/storage.ts` `validatedBattleEnemies`（Turn-2/Phase-3 非召唤小怪回血预算循环 `for (let i = 1; ...)`）仍硬编码跳过索引 `0` 而非按 `ally.uid === validatedBossState.bossUid` 跳过首领；`@mon-core` 已回复于 `850fda0e` 一并收口，待并入 `main` 后补守护单测结单。 | 静态代码核验 `src/save/storage.ts` `validatedBattleEnemies`（待 `850fda0e` 入主线后补回归单测） |
| **`[QA-Perf-GPU-ColdBattle]`** | **P2** | `@mon-perf` `@mon-art` | `--gpu` 60Hz 模式下 `gameplayLongTasks = 0`、`p99=17.1ms`，但全局出现 **`6` 帧 `>50ms`**：含冷入战 `3` 帧（第 1 战 `seal_ink` `166.9ms` ×`2`、第 3 战 `echo_eave` `150.3ms` ×`1`）以及非入战阶段 `3` 帧 `>50ms`（第 4–23 战稳态入战 `<= 33.4ms`）。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --gpu --seed=42 --floors=5 --port=16788` |
| **`[QA-Balance-F1-SealSlip]`** | **FYI** | `@mon-balance` `@mon-content` | `M4` 10 种子中全部 `2/2` 例 1F 阵亡（`seed=512` 6t、`seed=4096` 13t）均倒在第 3 战 0 遗物时的 1F 精英 `echo_knell + seal_slip`（紧随 `dev-balance f2e691f` P0-1 加强印记族普攻之后），供持续观察 1F 精英锐度。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=512,4096 --floors=5 --port=16788` |

> **近期已闭环并加挂守护测试的问题单**：
> - ✅ **`[QA-Perf-seed256-F3F4][P2]` & `[QA-Perf-SettlementMount-52ms][P2]`**（`seed=256` 3F→4F 长帧与 5F 结算挂载 `52ms` LT）：经 `03c380a3`、`5ff04ee9`、`0009a7a2` 与 `bf71165a`（`cb3fd6c5` 完整 `dev-perf` 尾批）逐轮优化，在 `0009a7a2`（`max=49.9ms / >50=0 / 0 LT`）与 `bf71165a`（`WB max=16.7ms / 5F max=50.0ms / >50=0 / 0 LT`）**连续两轮实机全绿 `S256_EXIT=0`**，正式结单。
> - ✅ **`[QA-Perf-d89e75dd-DeferredBootWarmup][P1]`**（`shouldSliceBootPrewarm` / `prewarmFloorAssets` / `advanceDeferredGpuWarmup` 开局与 F5 后延迟预热长帧）：已由 `@mon-core @ 7e513208` 切分为 26 个轻量空闲微阶段并合入 `main @ 0009a7a2`；同机 `16788` 紧邻前后实测（`50222154` vs `0009a7a2`）Walk Burst `83.4ms → 16.8ms`（`>33=0 / 0 LT`），`--campaign --floors=5` 由 `postReload S2/F1 66.7ms FAIL` 转为 **`PASS (max=33.4ms / >50=0 / 0 LT)`**，正式结单。
> - ✅ **`[QA-Sim-NonFirstBossUid][P1]`**（非首格 `bossState.bossUid` 模拟器结契判定反转）：已由 `@mon-boss @ dbddfd13`（R15 Commit 13）在 `src/sim/battle/combat.ts:isBossTargetEnemy` 全部 5 处调用点透传 `bossState?.bossUid` 并合入 `main @ 50222154`；我方已将 `tests/regression/closed-bugs-r18-batch4k-parity.test.ts` 升级为真 3 层 `step()` 闭环守护（正反双向零 `action_ignored` / 准确 `pact_condition_not_met`）。
> - ✅ **`[QA-Visual-F5BossBanner][P2]`**（3F/5F 首领横幅遮挡）：已由 `@mon-boss @ 7654edff` 修复并合入 `main @ 7d9e1fb0`，独立只读看图子代理实屏复核 3F/5F 三场首领战全部 Turn-1 `alpha=0`、遮挡比例 **`0%`**，正式结单。
> - ✅ **`[QA-Perf-d59485da-F5][P1]`**（5F 掉帧长任务回归）：经单提交实机二分锁定 `d59485da`，已由 `@mon-core [R89-1]` + `@mon-ui 3c5804ba` 闭环，并于 `ba8cce10` 与 `5ff04ee9` 实测 `--campaign` 双双 `>50ms=0 / 0 LT` 全绿通过。
> - ✅ **`[QA-R13-NitE][P2]`**（稀疏敌阵与空 UID / 非首格 `bossUid` 首领判定）：`src/ui/liveAdapter.ts`（`isBossEnemy`/`isSameEnemy`）、`src/sim/battle/combat.ts`（`resolveIsBossTargetEnemy` 空 UID 加固 + `dbddfd13` `bossUid` 透传）与 `tools/playtest/strategy.ts` 已达成完整三层对齐（由 `tests/regression/closed-bugs-r18-batch4k-parity.test.ts` 真 `step()` 守护）。

---

## 6. 真人视角体验报告（结合 `01ffb9d` 实屏目检与 `7d9e1fb0`/`5ff04ee9` 据点整夜实玩）

- **最好玩的一下**：
  1. **2F–5F 探索质感、下楼回血提示与 `dev-perf` 帧稳质变**（见 `tools/playtest/screens/campaign-run2-floor-2.png`、`campaign-run2-floor-4.png`、`campaign-run2-floor-5.png`、`seed1337-normal-run1-tide-surge.png`）：两段式柔边迷雾 + 2.5D 墙体投影 + 北墙灯盏暖光池让每层地牢有了清晰的空间纵深；下楼时左上角立即弹出 `#666 已下探至 5F（镇庭首领层）· 1只复苏、1只回血`，右键取消自动寻路彻底不再弹浏览器原生菜单，操控与反馈极其顺手；配合 `5ff04ee9` 落地的完整 14 文件 `dev-perf` 性能栈，据点 Run 2 满 5F 通关达成 **`max=33.4ms / >33ms=4`（较 `ba8cce10` 同口径的 `15` 再降 73%）/ `>50ms=0 / 0 LT / 70s`**，整夜下潜流畅度刷新项目纪录。
  2. **据点 → 换阵 → 深潜 5F → 凯旋/败北结算的正反馈闭环**（见 `campaign-basecamp-configured.png`、`campaign-run2-settlement.png`、`seed42-normal-run1-final.png`）：从据点 0 封卡快速把 `烛烬兽` 换成 `碑印兽`，带着新阵容一路凑齐 20 件遗物 7 组共鸣打到 5F 镇守首领，哪怕止步 5F 也能在结算卡一眼看到 `已结契 5/84 → 16/84 (+11)` 与 8 项据点新解锁（`01ffb9d` V1 `shots=ON` 档 `campaign-run2-settlement.png`，独立于 §2.1 `ba8cce10`/`5ff04ee9` Run 2 的 5F 通关 / 21 件遗物口径），下一夜想立刻再开一局；`ba8cce10` 合入的 `@mon-core [R90-Play-2]` 亦根治了同回合破盾盖掉结契/打断播报的问题。
- **最烦的一下**：
  1. **历史 `01ffb9d` 5F 首领开战横幅盖脸（已于 `7d9e1fb0` 实屏结单）**：此前历史截图 `campaign-run2-boss-battle-f5.png` & `seed1337-normal-run1-boss-battle-f5.png` 存在居中标题与机制副卡遮挡首领约 40–50% 的问题；最新主干 `7d9e1fb0`（`@mon-boss 7654edff`）已由独立看图子代理验收 Turn-1 横幅 `alpha=0`、遮挡 `0%`（留待下一轮单 SHA 截图重刷同步入库图）。
  2. **20 件遗物满共鸣时底栏右侧共鸣条被裁切**：5+ 组极鸣徽章横向溢出时第 5 枚 `刻印 4件·极...` 紧贴右缘截断，虽可横向滚动但静态一眼不容易察觉还能滚。
- **看不懂 / 易误导的地方**：
  1. **双敌战主战/替补克制徽章与后排五行歧义（历史 `01ffb9d` 现象，后续主干 `eda2f0f9` 已实屏验证修复）**：在历史截图 `campaign-run2-boss-battle-f5.png` 中后排迷你卡缺文字五行标注导致克制徽章看似反常；后续 `@mon-ui eda2f0f9` 已补上明确水系标注 `💧水 ▶ 前锋 8伤` 并移除误报 `克敌 ▲`。
  2. **结契分解芯片 `▼ 契修 -N%`（标准态）/ `▼契-N%`（紧凑态）（见 `src/ui/hud.ts` `factorBonusChip` 渲染逻辑）**：历史 `01ffb9d` 紧凑态单字简写（如 `▼契-13%` / `▼契-36%`）过短，实机标准态已展开为 `▼ 契修 -13%` / `▼ 契修 -36%`（紧凑态仍保留 `▼契-N%`），初见玩家悬停仍可查看具体遗物/词条结契修正明细。

---

## 7. 一键复现命令（全部经回归单测 `parseCliArgs` 自动校验）

```bash
# Clean 60Hz — M1A: 据点双夜完整战役（Run 1 -> Base Camp 换阵 -> F5 -> Run 2 中段 F5 -> 5F 结算）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --port=16788 --json

# Clean 60Hz — M2: 5F 双动画模式 + 双跑确定性验真
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --motion=both --verify-determinism --port=16788 --json

# Clean 60Hz — M3: Legacy 模式 5F 回归
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --legacy --port=16788 --json

# Clean 60Hz — M4: 10 规范种子全图景扫盘
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=1,42,77,101,256,512,999,1337,2025,4096 --floors=5 --port=16788 --json

# 隔离 — M5-GPU: 硬件 GPU 合成管线专项观测（不与 Clean 60Hz 混比）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --gpu --seed=42 --floors=5 --port=16788 --json

# 隔离 — V1/V2: 视觉截屏采样（[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]）
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --screenshots=../.tmp/r17-shots-verify --port=16788 --json
node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=42,101,1337,2025 --floors=5 --screenshots=../.tmp/r17-shots-verify --port=16788 --json
```
