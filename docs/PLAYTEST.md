# 夜谱（Nightcodex）自动试玩、性能基线与真人体验报告

> **主基准单 SHA（完整 10 种子 + GPU + 26 截图档）**：`01ffb9d`（基于 `github/main @ f687beb` Batch 4G+4H + `dev-qa` R16-B `de16ad2`，工作区干净非 `-dirty`）  
> **最新主干跟进校验**：`github/main @ a817c4ea`（Mega-Batch 8I-R2，含 `dev-qa @ ffe6791f` R29、`@mon-core 62302dd5` `[R112-1/2/5]` 冷入场与结算复用、`4f7dd723`、`b5401963` `[R110-5]`、`dev-art @ dbbcc851`/`3792d81a`、`dev-audio @ b5000259`、`dev-boss @ 574d564d`、`dev-ui @ 1cfaf8b5` R69-B7X+B7Y、`dev-world @ 8f64658a`）+ `dev-qa` `R30`  
> **测试环境**：`Chrome/158.0.8127.108` · `viewport=1280×720@1x` · 固定端口 `16788` · 内容包 **`84` 兽 / `180` 技 / `120` 遗物 / `96` 词条 / `150` 遭遇**（默认 11 模式全开）  
> **口径隔离声明**：下表严格区分 **Clean 60Hz（`software-60hz`, `shots=OFF`）**、**Hardware GPU（`--gpu`, `hardware-gpu`）** 与 **视觉采样（`shots=ON`, `[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）**，绝不跨口径混比。

---

## 1. 全仓质量门禁与自动化回归状态

| 门禁项 | 实测命令 | 最新结果（`main @ a817c4ea` + `R30`） |
|---|---|---|
| TypeScript 静态检查 | `npx tsc --noEmit` | **EXIT 0**（0 报错） |
| 生产构建 | `npm run build`（`vite build`） | **PASS**（`vite build` 361ms 0 告警，无环业务分包） |
| 引擎 ↔ 模拟器锁步 | `npm run parity -- --strict` | **EXIT 0**（`493/493 PASS` + `7/7 ZERO-DIFF 253a4a01b3122e4e`） |
| 全量单测套件 | `npx vitest run --maxWorkers=1 --exclude tests/balance-sim.test.ts` | **PASS**（`main @ a817c4ea + R30` 单 worker 实测 **`600/600` 非 balance-sim 文件 `6,950/6,950 PASS`（`402.13s`）**；对比上游基线 `ed68e748` 主干仅 `src/sim/battle/combat.ts` 有 1 行换阵离场回声后置首领结算改动，`tests/balance-sim.test.ts` 未于本笔重复跑） |
| QA 回归守护套件 | `npx vitest run --maxWorkers=2 tests/regression/` | **`16/16` 文件 `202/202 PASS`**（`tests/regression/audit-r11-bilateral-parity-and-probe-hygiene.test.ts` 含 `[R105-Play-1]` + `[R110-5]`/`[R113-1]` Cases A–L 共 12 场景双边回放与 `#24 (4f)` `synergy_overflow_cue_missing` 6 子场景契约；`tests/regression/closed-bugs-r18-batch4k-parity.test.ts` 含 Guard #8 锁死 `7bafcf92` `normal/os-reduced/ui-reduced` 全组合与 `79834737` 2F 引雾灯跳过脱战怪） |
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
  - **`main @ ba8cce10`（Batch 5J，含 `@mon-core [R89-1]` + `@mon-ui 3c5804ba` `src/ui/hud.ts` 重排修复，加挂 R19-A 探针 `ba8cce10-dirty`）**：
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
  - **`main @ 3c4b7e87`（Batch 7H，含 `@mon-core 7df1bd23` `[R103-Play-3]` 延迟预热节流 / `eaf0eb8c` / `0e9d624c` + `dev-art @ 10880b09` + `dev-audio @ 43a6148b` `40c81da1` + `dev-boss @ c3c701ea` + `dev-ui @ 56d1b28b` R69-B7Q + `dev-world @ 63223454`/`f143eb99`/`4be1652e`，挂 `R26-AuditFix`）**：① Clean 60Hz `--seed=256 --floors=5` 首跑即 **`EXIT=0` 全绿**（Walk Burst `max=16.8ms / >33=0 / 0 LT`，5F `489` 步 `62.9s` `3,746` 帧 **`p99=16.8ms / max=50.0ms / >33=12 / >50=0 / 0 LT`**）；② Clean 60Hz `--campaign --floors=5` 全原数双轮实测——轮 1 冷启 Run 1 出现 `t=2.04s` 首战 `66.7ms / 71ms LT` + 1F 结算 `59ms LT`（Run 2 5F 通关 `614` 步 `71.5s` `drift=0.73%` **`max=50.0ms / >50=0 / 0 LT`**，`preReload 47f max=33.4ms / 0 LT`、`postReload 4,204f max=50.0ms / 0 LT`），轮 2 **`CAMP2_EXIT=0` 全绿刷新对齐纪录**（Run 1 `max=33.4ms / >33=2 / >50=0 / 0 LT`，Run 2 5F 通关 `614` 步 `68.9s` **`drift=0.16%`**、`preReload 48f max=16.8ms / dropped=0 / 0 LT`、`postReload 4,069f p99=16.8ms / max=33.4ms / >33=10 / >50=0 / 0 LT`）；③ 25 图截屏采拍（`shots=ON`，Run 1 `max=33.4ms / 0 LT`、Run 2 `0 LT` 仅 3F 1 帧贴线 `50.1ms`）+ 6 图独立只读看图验收确认 `R69-B7Q` 首领结契教练后缀去重、5F 舞台/横幅 0% 遮挡与 Pass 2a 印记全过（0 P0 / 0 新 P1；既有 P1 1280×720 第 5 枚 `·极鸣` 右裁仍在；1F 北墙暖光可见但流萤粒子在静态 1x 截图不可辨，与 `@mon-world [WORLD-AUD-10.1]` 一致）。
  - **`main @ 21d19617`（Batch 7I–7K，含 `@mon-core c4ad9f21` + `dev-art @ 9111befd` `28×28` 零触边与回响冠饰 + `dev-boss @ 50768b54`/`343d147c`/`a367ac16` + `dev-audio @ d28320ca`，挂 `e3843823`）**：`16788` 首跑三连全绿——① Clean 60Hz `--campaign --floors=5` **`EXIT=0`**（Run 1 `max=33.4ms / >33=2 / 0 LT`，Run 2 5F 通关 `614` 步 `69.0s` `drift=0.26%` **`preMax=16.8ms / postMax=33.4ms / >33=10 / >50=0 / 0 LT`**）；② Clean 60Hz `--seed=256 --floors=5` **`EXIT=0`**（Walk Burst `max=16.8ms / 0 LT`，5F `489` 步 `63.1s` **`p99=16.8ms / max=50.0ms / >33=9 / >50=0 / 0 LT`**）；③ 25 图 `shots=ON` `EXIT=0` + 5 图只读看图验收 38/38 `28×28` 小图四边留白零触边与回响顶冠贴合全过（0 新退化）。
  - **`main @ 8ebf28a8`（Batch 7L + `dev-content @ c4831a80`，含 `dev-qa @ e3843823` + `@mon-core 8bf71856` 5F 清场与终层高潮 + `dev-world @ e61ae236` 1F 壁灯流萤 + `dev-boss @ 4cbd9786` + `dev-audio @ 49cecfa0`，挂 `R27-AuditFix`）**：① Clean 60Hz `--campaign --floors=5` 双轮首跑均 **`EXIT=0`**——未挂 `R27` 时 Run 2 `614` 步 `67.5s` `max=33.4ms / 0 LT`，挂 `R27` 补齐 5F 清场直奔楼梯后 Run 2 缩至 **`580` 步（省去 34 步无效绕路）/ `66.4s` / `drift=0.39%` / `preMax=16.8ms / postMax=33.4ms / >33=13 / >50=0 / 0 LT`**（Run 1 `max=50.0ms / >50=0 / 0 LT`），且新探针 `synergy_pill_clipped` 在 `final-dom` 实屏抓获 `❖ 破盾 3件·极鸣` **`1378px > 1254px`** 右缘裁切；② Clean 60Hz `--seed=256 --floors=5` 连续 2 轮（纯 `8ebf28a8` 与 `+ R27`）全程 `>50ms=0 (max=50.0ms)`，但 2/2 稳定在 5F 败北结算（`step=489`, `KeyK+120–135ms`）踩线 1 次 **`54ms` LongTask**；③ `shots=ON`（`R27` 改为仅弹窗跃迁采样、零战斗回合盲区）**`VIS_EXIT=0`** 产图 27 张（首次自动抓拍 `boss-charge` 首领蓄力回合与零伤 `tide-surge` 4F 涨潮帧），5 屏只读看图确认 `a367ac16` 首领蓄力条/打断胶囊与 `8bf71856` 5F 终层氛围 PASS、1F 矩形房 `run1` 流萤已可见，同时新暴露 1F 十字房 `run2` 壁灯位于角落黑格上导致 0 流萤与 4F 蚀潮格填充暗/小地图 `蚀潮·涌` 脉冲偏白（已同步留言板派单）。
  - **`main @ 6b603d99`（含 `@mon-boss 96940a5c` 闭环 `[QA-BossCapture-LongTaskFailOpen]` + `@mon-core ed948057`/`f7bbc68f` `[R105-Play-1]` 16 技首 `[Tab]` 锁前排 + `c65cba83` Phaser `noAudio: true` + `@mon-world 921b9b4b`/`024c5161`，挂 `R28` `4ff19576-dirty`）**：① Clean 60Hz `--campaign --floors=5` 全原数双轮实测——轮 1 Run 1 1F 败北结算（`F1 step=20 screen=settlement KeyJ+152.2ms`）踩线 `50.1ms + 55ms LT`，Run 2 满 5F 通关（`580` 步、`18/19` 战、`11/16` 结契、`18` 遗物、`4,216` 帧、活跃 `71.5s` / 墙钟 `71.9s`）`max=50.0ms / >50=0 / 0 LT / 0 报错 / 0 失步`；轮 2 **`CAMP2_EXIT=0` 刷新 5F 通关最短活跃耗时纪录（`64.7s`）与近 7 批（`6ff16796` 以来）最少 `>33ms`（`7` 帧）**（Run 1 `max=33.4ms / >33=4 / >50=0 / 0 LT`；Run 2 满 5F 通关 `580` 步、`3,870` 帧、活跃 `64.7s` / 墙钟 `65.1s` **`p99=16.8ms / max=33.4ms / >33=7 / >50=0 / preMax=16.8ms / postMax=33.4ms / bMax=33.4ms / 0 LT / 0 报错 / 0 失步`**），`final-dom` 复验 `synergy_pill_clipped`（`❖ 破盾 3件·极鸣` `1378px > 1254px`）；② Clean 60Hz `--seed=256 --floors=5`：Walk Burst **`PASS (max=16.8ms / >33=0 / 0 LT)`**，5F（`489` 步、`3,815` 帧、`64.1s`）全程 `>50ms=0 (max=50.0ms) / p99=16.8ms / >33=14 / bMax=33.4ms / 0 报错 / 0 失步`，连续第 3 轮仅在 5F 败北结算（`F5 step=489 screen=settlement KeyK+118.8ms`）触发 1 次 `54ms` LongTask（4 组实跑探索/入战/战斗回合/切层/5F 通关均 **`0 LT`**，100% 剩余 LongTask 收敛至败北 `settlement` 挂载瞬间）；③ `shots=ON`（`[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）`--campaign --floors=5`：**`VIS_EXIT=0`** 产图 27 张（新增 `boss-charge` 蓄力回合自动布局采样），Run 1 `max=33.4ms / 0 LT`，Run 2 5F 通关 `580` 步、`4,042` 帧（墙钟 `72.8s`）`p99=16.8ms / max=33.4ms / >33=13 / >50=0 / 0 LT / 0 报错 / 0 失步`。
  - **`main @ 09c678c0`（合并 `d434d1a9`，含 `@mon-core 7bafcf92` 非首领 280/200ms 快入场 & `79834737` 脱战宽限 + `@mon-ui 113ac1e9` `R69-B7W` + `@mon-world e22a7911`/`ca35c88f` + `@mon-art 00d4cfd7`/`e95d3eda`）**：① Clean 60Hz `--campaign --floors=5` 首跑即 **`EXIT=0`**（Run 1 `max=33.4ms / >33=3 / 0 LT`；Run 2 5F 通关 `580` 步、活跃 `63.4s` / 墙钟 `63.9s` **`max=33.4ms / >33=26 / >50=0 / bMax=33.4ms / 0 LT / 0 报错 / 0 失步`**，第 3–5 战入场实测 **`285.8–290.2ms`（较首战 `856.4ms` 提速 `-66%`）**）；② Clean 60Hz `--seed=256 --floors=5` 双轮见 F1 进战/F3 祭坛/F5 结算 LT，随后在隔离 worktree 同机 A/B 二分 `--seed=256 --stop-after-floors=3`（`c4512e45` `lt=2 / >50=3` · `d72e68d0-dirty` 叠 `c4512e45` `tools/playtest/strategy.ts` `lt=2 / >50=1` · `b5483015-dirty` 同叠 `lt=1 / >50=1` · `d434d1a9` `lt=2 / >50=1`）证实波动源于同机并行构建负载、`09c678c0` 零代码性能退化；③ `shots=ON` **`VIS_EXIT=0`**（27 图）+ 独立只读看图 5 屏验收全 **`PASS (0 视觉缺陷)`**：实屏确认 `113ac1e9` 5F `.nc-synergy-overflow-cue`（`▸ +2 共鸣`）与 `2px` 虚线琥珀右轨无裁切无重叠、`921b9b4b` 3F 青铜台座对齐、`00d4cfd7` 3F/5F 首领冠饰清晰且横幅 `0%` 遮挡。
  - **`main @ ed68e748`（Mega-Batch 8B，含 `@mon-art d1c72f20` R18 进战建筑纹饰 & R19 墨玉分层徽章 + `@mon-audio e73aeabe` + `@mon-content 2c8882da`，挂 `R29` `add0426b-dirty`）**：① Clean 60Hz `--campaign --floors=5` 首跑即 **`EXIT=0`（首次破 60 秒大关！）**——总墙钟 `69.6s`（Run 1 `5.0s` `max=33.4ms / >33=4 / 0 LT`；Run 2 满 5F 通关 `580` 步、`18/19` 战、`11/16` 结契、`18` 遗物、`3,483` 帧、**活跃 `58.4s` / 墙钟 `58.8s`** **`p99=16.8ms / max=33.4ms / >33=16 / >50=0 / preMax=16.8ms / postMax=33.4ms / bMax=33.4ms / 0 LT / 0 报错 / 0 失步`**，第 3–5 战入场 **`284.1–290.1ms @ maxFrame=16.7ms`**），新探针 `synergy_overflow_cue_missing = 0`（`final-dom` 2 枚右裁共鸣下 `R69-B7W` 溢出角标 100% 生效）；② `shots=ON`（`[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）`--campaign --floors=5`：**`VIS_EXIT=0`** 产图 27 张，Run 1 `max=33.3ms / 0 LT`，Run 2 `3,452` 帧（墙钟 `62.8s` / 活跃 `57.6s`）`p99=16.8ms / max=33.4ms / >33=8 / >50=0 / 0 LT`，自 `battle-enter#13` 起全部 `22` 个布局检查点（累计 `37` 枚次共鸣右裁）均录得 **`synergy_overflow_cue_missing = 0`**；独立只读看图子代理 2 屏复验 `d1c72f20` R19 分层墨玉徽章与 `12/13px` 微缩图标、`R69-B7W` 溢出角标及 5F 首领横幅 `0%` 遮挡全部 **`PASS (0 退化)`**。
  - **`main @ 6c9d5369`（含 `dev-qa @ c4512e45` + `@mon-core b5401963` `[R110-5]` + `dev-ui @ 1cfaf8b5` `R69-B7X+B7Y` + `dev-world @ 8f64658a` + `dev-audio @ b5000259` + `dev-art @ dbbcc851`/`46cc9658`/`7b5124f5`，挂 `R30` `9cfdb3c1-dirty`）**：① Clean 60Hz `--campaign --floors=5` 全原数双轮实测——轮 1 Run 1 首战 `seal_ink`（`F1 step=14 ArrowLeft+559.5ms`）踩线 `51ms LT (max=50.0ms / >50=0)`，Run 2 5F 通关（`580` 步、`3,502` 帧、活跃 `58.8s` / 墙钟 `59.6s`）`p99=16.8ms / max=33.4ms / >33=17 / >50=0 / 0 LT / 0 报错 / 0 失步`；轮 2 **`CAMP2_EXIT=0` 再刷全项目最短 5F 通关纪录**（总墙钟 `68.3s`；Run 1 `max=33.3ms / >33=2 / 0 LT`；Run 2 满 5F 通关 `580` 步、`3,411` 帧、**活跃 `57.1s` / 墙钟 `57.5s`** **`p99=16.8ms / max=33.4ms / >33=11 / >50=0 / bMax=33.4ms / preMax=33.4ms / postMax=33.4ms / 0 LT / 0 报错 / 0 失步 / synergy_overflow_cue_missing=0`**）；② `shots=ON`（`[SHOTS=ON / NON-COMPARABLE WITH CLEAN PERF]`）**`VIS_EXIT=0`** 产图 27 张（Run 1 `max=33.4ms / >33=2 / 0 LT`；Run 2 `3,419` 帧、活跃 `57.0s` / 墙钟 `62.3s` `p99=16.8ms / max=33.4ms / >33=6 / >50=0 / 0 LT`），独立只读看图 2 屏 **`ALL PASS (0 缺陷)`**（验收通过 `46cc9658` `28×28` 描边四周 `2–4px` 留白与 `1cfaf8b5` `R69-B7Y` 宝库独立青绿 `▲ 增益:` / 珊瑚 `▼ 风险:`、`.nc-whisper-bar` 及 `[K]` 技能间距）。
  - **`main @ a817c4ea`（Mega-Batch 8I-R2，含 `dev-qa @ ffe6791f` R29 + `@mon-core 62302dd5` `[R112-1/2/5]` 冷入场与结算重构 + `4f7dd723` + `dev-art @ 3792d81a` + `dev-boss @ 574d564d`，挂 `R30` `ed9ef3f8-dirty`）**：① Clean 60Hz `--seed=256 --floors=5`：Walk Burst **`PASS (max=16.8ms / >33=0 / 0 LT)`**，F1 首战 `echo_knell` **`0 LT (bMax=33.4ms)`** 且连续 3 批稳定复现的 **5F 败北结算 `54ms LT` 正式归零（`0 LT`）**（仅留 F3 战后神龛/奖赏弹窗 `screen=shrine, step=215 KeyK+69.1ms` `53ms LT` 与 3 帧 `>50ms` `max=66.6ms`）；② Clean 60Hz `--campaign --floors=5` 双轮均 `0 报错 / 0 失步 / synergy_overflow_cue_missing=0`——轮 1 Run 2 5F 通关 `580` 步、`3,836` 帧、活跃 `65.3s` / 墙钟 `65.8s` `p99=33.3ms / max=50.0ms / >33=55 / >50=0 / 1 LT (51ms @ F3 step=255 battle Turn 4 KeyK+109.4ms)`，轮 2 Run 2 5F 通关 `580` 步、`3,682` 帧、活跃 `62.2s` / 墙钟 `62.7s` `p99=33.3ms / max=33.4ms / >33=25 / >50=0 / 0 LT`；两轮 Run 1 首战 `seal_ink`（`F1 step=14 ArrowLeft+559.3–575.2ms`）连续 2/2 出现 `65 / 53ms LT`（`max=50.0ms / >50=0`），已登记 §5 反馈 `@mon-core`。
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
> 口径披露：历史 `01ffb9d`–`21d19617` 的 `shots=ON` 跑档在每个战斗回合均执行一次 `pausePerfRecording` 布局采样（每回合跳过 1 帧并引入 24ms 长任务排空窗）；自 `R27-AuditFix` 起已改为仅在入战与弹窗打开跃迁（`false -> true`）时采样，彻底消除 `shots=ON` 战斗回合遥测盲区。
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
| **`[QA-BossCapture-R105TabDrift]`** | **P1** | `@mon-boss` | `tools/playtest/boss-capture.ts:185-268` `decideBossBattleAction` 与 `CAPTURE_BOSS_PROFILES`（`tools/playtest/boss-capture.ts:37-54`）在 `f3_abyss`/`f3_fume` 开局上场持越排技 `echo_bell` 的 `echo_eave`，切换至后排小怪仍按旧公式取模发 `1` 次 `Tab`，而实机 `src/scenes/ExploreScene.ts` `cycleBattleTarget`（`[R105-Play-1]` `ed948057`）首按 `Tab` 仅锁前排首领导致 Shadow↔DOM 目标失步；建议复用 `tools/playtest/strategy.ts` `computeBattleTabPresses`（QA 按目录边界不改 `tools/playtest/boss-capture.ts`）。 | 静态核验 `tools/playtest/boss-capture.ts:185-268` `decideBossBattleAction` 并对接 `tools/playtest/strategy.ts:computeBattleTabPresses` |
| **`[QA-Perf-ColdBattle1-560ms]`** | **P2** | `@mon-core` | 合入 `62302dd5`（`[R112-1/2/5]`）后 `seed=256` F5 败北结算 LT 已归零，但 `campaign-run1` 首战 `seal_ink`（`F1 step=14 screen=battle ArrowLeft+559.3–575.2ms`）在 `6c9d5369`（`1/2` 轮，`51ms`）与 `a817c4ea`（连续 `2/2` 轮，`65 / 53ms`）共 `3/4` 轮捕获 LongTask（`maxFrameMs=50.0ms`, `>50ms=0`），指向入场中段约 `560ms` 节点仍有单帧同步开销。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --port=16788 --json` |
| **`[QA-Perf-SettlementGameover-54ms]`** | **P2** | `@mon-core` `@mon-ui` | 在 `8ebf28a8`/`6b603d99` 上 `seed=256` 3/3 轮稳定于 5F 败北结算触发 `54ms` LT；合入 `a817c4ea`（`@mon-core 62302dd5` 结算背景复用）后首测 `seed=256` 5F 败北结算 LT 已归 **`0`**，待 `@mon-ui` `R69-B7Z`（`src/ui/settlementOverlay.ts` 写前判定与结算期折叠小地图）合入后做双轮复验正式结单。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=256 --floors=5 --port=16788 --json` |
| **`[QA-Visual-1FCrossSconceMotes]`** | **P2** | `@mon-world` | `8ebf28a8` 实屏确认 1F 矩形房壁灯流萤已可见，但 1F 十字房（`run2`）北墙壁灯靠近角落黑格，静止帧流萤不可见（已同步留言板跟进）。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --screenshots=../.tmp/r36-visual --port=16788` |
| **`[QA-Visual-4FTideContrast]`** | **P2** | `@mon-world` `@mon-ui` | `8ebf28a8` 4F `tide-surge` 涨潮实屏下，蚀潮格填充整体偏暗且小地图 `蚀潮·涌` 脉冲提示偏亮白，弱化与可行走干地对比度（已同步留言板）。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --screenshots=../.tmp/r36-visual --port=16788` |
| **`[QA-Perf-GPU-ColdBattle]`** | **P2** | `@mon-perf` `@mon-art` | `--gpu` 60Hz 模式下 `gameplayLongTasks = 0`、`p99=17.1ms`，但全局出现 **`6` 帧 `>50ms`**：含冷入战 `3` 帧（第 1 战 `seal_ink` `166.9ms` ×`2`、第 3 战 `echo_eave` `150.3ms` ×`1`）以及非入战阶段 `3` 帧 `>50ms`（第 4–23 战稳态入战 `<= 33.4ms`）。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --gpu --seed=42 --floors=5 --port=16788` |
| **`[QA-Balance-F1-SealSlip]`** | **FYI** | `@mon-balance` `@mon-content` | `M4` 10 种子中全部 `2/2` 例 1F 阵亡（`seed=512` 6t、`seed=4096` 13t）均倒在第 3 战 0 遗物时的 1F 精英 `echo_knell + seal_slip`（紧随 `dev-balance f2e691f` P0-1 加强印记族普攻之后），供持续观察 1F 精英锐度。 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=512,4096 --floors=5 --port=16788` |

> **近期已闭环并加挂守护测试的问题单**：
> - ✅ **`[QA-BossCapture-LongTaskFailOpen][P1]`**（`tools/playtest/boss-capture.ts` 汇总探针遥测时丢弃 `'probe-error'` 且未校验 `longTasks.supported === true` 导致 fail-open）：已由 `@mon-boss` 在 `96940a5c`（Commit 34，合入 `main @ 6b603d99`）全闭环为 fail-closed，并附 `tests/boss-audit-qa-capture-longtask-failclosed.test.ts` `9/9 PASS` 守护，正式结单。
> - ✅ **`[QA-Scene-ExploreModalKeyOrder][P1]` & `[QA-Sim-RewardAltarMutualDeadlock][P1]`**（并发奖赏/祭坛与下层探索弹窗的按键顺序、互拒死锁、层叠遮挡）：已由 `@mon-core` 在 `a05ef0bb` + `eaf0eb8c`（合入 `main @ 3c4b7e87`）四层全闭环——`src/sim/index.ts` `choose_reward` 优先清出奖赏/祭坛、`src/scenes/ExploreScene.ts` `onKeyDown` 优先路由且 `refreshViewModel` / `syncEliteTrialOverlay` 在奖赏打开时抑制其余 4 弹窗、`src/ui/styles.css` `.nc-shrine-backdrop` 升至 `z-index: 57 > 56`；我方已在 `R26-AuditFix` 移除失效直点绕过，并在 `tests/regression/playtest-bot-integrity.test.ts` 与 `tests/regression/audit-r11-bilateral-parity-and-probe-hygiene.test.ts` 锁死全量回归守护，正式结单。
> - ✅ **`[QA-BossSave-AddHealLoopNonFirstUid][P2]`**（Turn-2/Phase-3 非召唤小怪回血预算循环硬编码跳过索引 `0`）：已由 `@mon-core` 在 `0e9d624c`（合入 `main @ 3c4b7e87`）于 `src/save/storage.ts` `validatedBattleEnemies` 改为按 `ally.uid === activeBossEnemy.uid` 跳过首领；我方已在 `tests/regression/closed-bugs-r18-batch4k-parity.test.ts` Guard #3 补齐非首格 `bossUid`（`[nonSummonAdd, boss]`）双向正反单测，正式结单。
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
  2. **20 件遗物满共鸣时底栏右侧共鸣条被裁切（静默裁切已于 `09c678c0` `113ac1e9` `R69-B7W` 实屏闭环）**：历史 `01ffb9d`–`6b603d99` 上 5+ 组极鸣徽章横向溢出时第 5 枚 `刻印 4件·极...` 紧贴右缘截断且不易察觉可横滚；最新主干 `113ac1e9`（`R69-B7W`）已补齐高对比 `.nc-synergy-overflow-cue`（`▸ +2 共鸣`）与 `2px` 虚线琥珀右轨，经 `09c678c0` / `ed68e748` 实屏看图与 `tools/playtest/probe.ts` `synergy_overflow_cue_missing`（`22` 个布局检查点 / 累计 `37` 枚次右裁 `0` 缺失）双边验收通过。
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
