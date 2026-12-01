# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、19 局干净性能基线真机试玩（`screenshotsEnabled=false`，含 18 局规范 `software-60hz` + 1 局独立 24Hz `--gpu`）、5 局隔离视觉采图真机复跑（`V1–V4`，与干净基线 100% 同终局哈希）、16 组走路采帧（15 组 60Hz + 1 组 24Hz，全部 `LongTasks=0`）、确定性哈希与 **33 张**实机截图，均产自同一已推送提交 **`4ef7cab`**（已零冲突合入 `github/main @ 3c4ac63`：浏览器默认 9 模式直启含遗物共鸣 `relicSynergyMode` + 精锐试炼坛 `eliteTrialMode`、`Batch 7A` 72 夜兽 / 156 技能、`Batch 6C` 126 独立遭遇、`36` 条归灯亭据点解锁、3F 三尊镇守齐装含 3F-3「赤瘴荆坛 · 瘴蚀兽 `f3_fume`」、可破墙暗室 `secretRoomMode` 全栈、`dev-fx` R7 护盾视听与 R5 弹字 15× 提速、`@mon-ui` R52/R53/R54/R55 专属试炼坛弹窗 / `.nc-synergy-strip` 共鸣栏 / `[Tab]` 切靶共鸣结契预演对齐）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。标准 60Hz 口径为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=4ef7cab)`；硬件 GPU 24Hz 烟测严格独立于第 6 节并标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`；视觉截图采集（`V1–V4`）严格独立于第 5.5 节与第 8 节（采图期间向 `tools/playtest/screens/` 落盘 PNG 导致其进程内标签记为 `4ef7cab-dirty`，**不与干净性能基线混比**）。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`main @ 3c4ac63` / `dev-qa @ 4ef7cab`）的 1F–3F 核心体验与内容丰度明显比上一版基线（`main @ ac13c66` / `dev-qa @ 220d225`）更好玩，但 4F–5F 后段存在明确的「遗物/共鸣全满滚雪球 + 5F 终局首领速融」结构短板（需导演拍板共鸣上限/遗物投放节奏并等待 `@mon-boss` 5F 多阶段首领 `f5_warden_brazier` 落地）。**

- **显著更好玩的硬证据**：默认 9 模式（遗物共鸣 + 精锐试炼坛）叠加 Batch 7A/6C（`72 兽 / 156 技 / 126 遭遇`）与 3F 三尊多阶段镇守（`f3_abyss` / `f3_kiln` / `f3_fume`），让 10 种子通关率稳定在 **`50% (5/10)`**（均层 `3.90F`，`1F` 猝死 `0/10`，`>=3F` 达 `9/10`）；3F 首领战首次具备真正差异化博弈——`f3_abyss` 实局击倒 2 局（`seed=19` / `2025` 第 6 回合）、`f3_kiln` 需 6–8 回合转属破蓄力、新首领 **`f3_fume`** 在 `seed=999` 上打出了长达 **13 回合**的清护卫/反噬拉锯战；全 18 局干净 60Hz 共 **`44,611` 帧实现 `>50ms=0 / LongTasks=0 / p99=16.8ms / 0 报错 / 0 失步`**，连 `--gpu` 24Hz 烟测也从旧版 `125.0ms` 冷启 FAIL 改善至 **`85.3ms` PASS**！
- **明显更差/变浅的体验点（需优先拍板）**：凡是跨过 3F 的通关局，在神龛 + 宝库 + 精锐战后择遗 + 精锐试炼叠加下人均持有 **`18.20` 件遗物（`14–21` 件）**，同时点亮 **`7.80 / 8` 条共鸣**（4/5 通关局 **8/8 全部点亮且多项达极鸣**，实拍见 [seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png)），直接导致 **7 场 5F 终局首领战中有 6 场在 1–3 回合内被速融**（`seed=512` 甚至 1 回合秒杀）。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`220d225` / `main @ ac13c66`） | 当前单 SHA（`4ef7cab` / `main @ 3c4ac63`） | 变化结论 |
|---|---|---|---|
| **浏览器默认 `/` 模式** | 默认 7 模式 | **默认 9 模式直启**（新增 `relicSynergyMode` + `eliteTrialMode`；`?altar=1` 第 10 模式同步过检，`?legacy=1` 保留全关回退） | 试炼博弈与共鸣正反馈显著增强 |
| **内容与局外体量** | `60` 兽 / `132` 技 / `102` 遭遇 / `20` 据点解锁 / 3F 单首领 `f3_abyss` | **`72` 兽 / `156` 技 / `126` 独立遭遇 / `36` 据点解锁（24 首发/9 遗物/3 难度）/ 3F 三尊镇守（`f3_abyss` + `f3_kiln` + `f3_fume`）** | 阵容与遭遇多样性跨越式提升 |
| **自动化门禁规模** | `171` 文件 / `1,868` 用例 PASS（`parity 739/739`） | **`200` 文件 / `2,261` 用例 PASS**（`tsc=0`, `vite build 559ms`, `parity 947/947 + 7/7 ZERO-DIFF`） | **+29 文件 / +393 用例**，零红线违例 |
| **据点持久化战役（2 连夜）** | `2/2` 5/5F 凯旋（兽谱 `0 → 20/60`，解锁 13 项） | **`2/2` 5/5F 凯旋**（Run 1 `18/18` 胜 / `19` 遗物 / 兽谱 `0→9/72` 解锁 5 项；据点换阵 `ember_candle→seal_stele` + 选 `relic_night_lantern` 过 F5 100% 留存；Run 2 带局中 F5 `15/16` 胜 / `12` 遗物 / 兽谱 `9→18/72` 再解锁 6 项，累计 11 项） | 局内外闭环稳固，R53 `[H] 夜行志` 与 36 解锁滚动条已上线 |
| **10 种子默认入口推进分布** | 胜 `3/10 (30%)`、均层 `3.60F`、`>=3F` `7/10`、`>=4F` `5/10`、`1F` 猝死 `0/10` | 胜 **`5/10 (50%)`**、均层 **`3.90F`**、**`>=3F` `9/10`**、`>=4F` `5/10`、`1F` 猝死 **`0/10`** | 前中段曲线落入 35%–55% 健康带，但通关局 4–5F 滚雪球偏猛 |
| **10 种子遗物 / 试炼 / 共鸣** | `9.60` 遗物（`96` 件 / `27` 宝库 / 无试炼与共鸣） | **`12.20` 遗物**（`122` 件 / `34` 宝库 / **`15` 场精锐试炼** / 峰值共鸣均值 **`6.60/8`**；5 局通关均值 **`18.20` 遗物 + `7.80/8` 共鸣**） | **核心待拍板项**：通关局遗物与共鸣全面饱和，构筑取舍被稀释 |
| **60Hz 干净基线（`shots=OFF`）** | `17` 局 `31,974` 帧 `>20ms=7 / max<=33.4ms / >50ms=0 / LongTasks=0` | **`18` 局 `44,611` 帧 `>20ms=73 (0.16%) / p99=16.8ms / max<=50.0ms / >50ms=0 / LongTasks=0`**（其中 M4 10 种子 `24,120` 帧仅 `38` 帧 `>20ms`，`99.84%` 帧 `<=20ms`） | 全量严格 60Hz 预算 100% 零违例（`>50ms=0`, `lt=0`） |
| **24Hz `--gpu` 独立烟测** | 玩法/哈希一致，但 B1 冷启 `125.0ms`（`>104.25ms`）FAIL | 玩法/哈希 100% 一致，**`max=85.3ms`（`<=106ms` 1-vsync 窗）PASS，`LongTasks=0`**，准确标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` | 硬件 GPU 冷启尖峰显著收敛（`125.0ms → 85.3ms`） |

### 1.2 亲眼审图确认的体验进步与新发现

1. **R54/R55 界面质感大幅抬升**：
   - [campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png)：据点 36 解锁（`全部 (24)` 首发夜兽 + 有限滚动遗物区 + `[H] 夜行志` + `兽谱 9/72`）在 `720p` 下零溢出、零裁切（注：R53 夜行志弹窗读写由 `tests/r53-*.test.ts` 单测覆盖，试玩机器人仅视觉确认 `[H] 夜行志` 入口按钮，不自动按 `[H]`）。
   - [campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) 与 [seed42-altar-modal.png](../tools/playtest/screens/seed42-altar-modal.png)：精锐试炼坛与血契古坛双卡等高齐平、奖惩数值清晰，背后零耳语露边。
   - [seed42-normal-run1-shrine.png](../tools/playtest/screens/seed42-normal-run1-shrine.png)：古坛择遗卡直接标注 `0→1 (差1共鸣)` 进展筹码，构筑决策一目了然。
   - [seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png) 与 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)：早先报给 `@mon-ui` 的首领首回合顶栏遮挡已彻底修平（顶部 `I/II` 阶段条与 `镇守遭遇 · 第 1 回合` 主卡零重叠），右下 R55 `.nc-synergy-strip` 单行横向排列紧凑不顶推结契栏。
2. **新发现 1 项 `[P2]` 战中视觉微瑕（已记入留言板提醒 `@mon-boss`/`@mon-ui`）**：在 [seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png) 与 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) 两张 3F 多阶段首领第 1 回合实拍中，中下方的 `第 3 层 · 赤瘴荆坛 / 古窑残主` 副标题提示条底边略微压到前排首领脚下的 `◎ 攻击目标` 锁定微牌上缘，建议后续微调副标题条 `y` 偏移上移约 `14–18px`。

---

## 2. 自动化门禁与改前挂 / 改后过实证（`4ef7cab`）

### 2.1 当前单 SHA `4ef7cab` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **200/200 文件，`2,261/2,261` PASS**（`387.08s`，含 13 个 `tests/regression/` 守卫文件 `124/124` PASS + `sim-core.test.ts` 原创/架构红线） |
| 生产构建 | `npm run build` | **PASS**（`559ms`，`dist/assets/index-2_ytKkEg.js` `3,050.56 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `947/947 PASS` `db8bf8c83057b3e2` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 独立红队审查 | Audit R5 (R3 `APPROVE`) → Audit R6 (R2 `APPROVE`) → Audit R7 (R2 `APPROVE`) → R55 对齐 (R2 `APPROVE`) | 全部 **`VERDICT: APPROVE`**（`0 P0 / 0 P1 / 0 P2`） |

### 2.2 改前挂 / 改后过实证（近期最大提交 `bf3be15` + Audit R7 `f96c7e5`）

- **近期最大 QA 提交 `bf3be15`（7 文件 `+2,123/-107`，Audit R5 `#1–#6` + R8 守卫）隔离 worktree 实证**：
  - 改前（`bf3be15~1 = d3256e5` 代码 + `bf3be15` 2 份回归测试）：**`BEFORE_EXIT=1`** — **`1 failed | 62 passed (63)`**（`2.22s`，`#29` 在 `playtest-bot-integrity.test.ts:7492` 精准报 `expected [ 'KeyJ' ] to deeply equal [ 'Tab', 'Tab', 'KeyJ' ]`，复现 `f3_kiln` 前排蓄力漏 wrap-Tab `[P0]`）；
  - 改后（`bf3be15` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`2/2` 文件 `63/63 PASS`**（`1.16s`）。
- **Audit R7 闭环 `f96c7e5`（7 文件 `+1,625/-201`，R54 实装 DOM + `f3_fume` + 规范 60Hz）先红后绿**：
  - 改前（仅落 `tests/regression/closed-bugs-r9-audit-r7-fume-r54-perf.test.ts`）：**`RED_EXIT=1`** — **`3 failed | 1 passed (4)`**（精准命中 `#1/#3` R54 试炼与结算期 `.nc-synergy-strip` 脱节、`#2` `f3_fume` wrap-Tab 自毁 `expected 2 to be +0`、`#5` 规范 `software-60hz` 24Hz/95ms 未拦截）；
  - 改后（修清全部 5 项 + R55 `[Tab]` 对齐 `4ef7cab`）：**`VITEST_EXIT=0`** — `tests/regression/` **`13/13` 文件 `124/124 PASS`**，全仓 **`200/200` 文件 `2,261/2,261 PASS`**。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=4ef7cab`）

全部 6 组干净性能矩阵（`M1A–M6`，严格 `screenshotsEnabled=false`，`gitSha=4ef7cab` 无 `-dirty`）在 `16788` 端口单进程串行跑完，与 4 组隔离视觉采图（`V1–V4`）完全解耦：

| 矩阵 | 命令（`--port=16788 --json`） | 渲染与实测 Hz | 模式与截图口径 | 结果 | 关键指标（0 报错 / 0 失步 / 0 LongTasks） |
|---|---|---|---|---|---|
| **M1A** | `--campaign` | `software-60hz` (`60Hz`) | 默认 9 模式 / `shots=OFF` | **PASS** | 双 5/5F 凯旋（R1 `18/18` 胜 `19` 遗物 `7` 共鸣 `p99=16.8ms max=33.4ms`；据点换阵+选遗物 F5 100% 留存；R2 带局中 F5 `15/16` 胜 `12` 遗物 `6` 共鸣 `1` 试炼 `p99=16.8ms max=33.4ms`；兽谱 `0→9→18/72`） |
| **M2** | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 9 模式 / `shots=OFF` | **PASS** | **4/4 确定性 100% 同哈希**（`90957e4ec373a9a5369850026e78cbec`, `domDigest=336f308f`），4/4 5/5F 通关（`22/22` 胜 `19` 遗物 `4` 试炼 `8/8` 共鸣），全 4 局 `>50ms=0 / lt=0` |
| **M3** | `--seed=42 --legacy` | `software-60hz` (`60Hz`) | `?legacy=1` 全关 / `shots=OFF` | **PASS** | `gameover@F5`（`seal_edict@F5`, `11/12` 胜 `11` 遗物），`2,060` 帧 `p99=16.8ms max=33.3ms >50ms=0 lt=0`，`hash=46d52534ee42e92d` |
| **M4** | `--seeds=1,7,19,42,77,101,314,512,999,2025` | `software-60hz` (`60Hz`) | 默认 9 模式 / `shots=OFF` | **PASS** | **胜 `5/10 (50%)`**、均层 **`3.90F`**、`>=3F` `9/10`、`1F` 猝死 `0/10`、均遗物 `12.20`、`15` 场试炼、峰值共鸣 `6.60/8`；`24,120` 帧 `>20ms=38 / >50ms=0 / lt=0` |
| **M5** | `--seed=42 --gpu` | `hardware-gpu` (**`24Hz`** `[LOW-HZ]`) | 默认 9 模式 / `shots=OFF` | **PASS** | 玩法与终局哈希与 60Hz **100% 一致**（`90957e4ec373a9a5`）；`max=85.3ms`（`<=106ms` 24Hz 1-vsync 窗），`lt=0`；**不可与 60Hz 混比** |
| **M6** | `--seed=42 --altar` | `software-60hz` (`60Hz`) | opt-in 10 模式 / `shots=OFF` | **PASS** | `gameover@F2`（`seal_mirror@F2`, `6/7` 胜 `8` 遗物 `1` 试炼 `1` 血契古坛 `6` 共鸣），`1,023` 帧 `p99=16.8ms max=33.3ms >50ms=0 lt=0` |
| **V1–V4** | 隔离视觉采图（`campaign`/`seed=42`/`seed=999`/`seed=42 --altar`） | `software-60hz` (`60Hz`) | `shots=ON`（落盘 33 图） | **PASS** | 全部 4 组 `EXIT=0`、`0` 报错/`0` 失步/`0` 双步抖动、`>50ms=0 / lt=0`，5 局终局哈希与 `M1A/M2/M4/M6` **100% 比特一致** |

---

## 4. 据点开始完整一整夜战役实录（Matrix 1A，`4ef7cab` 60Hz `shots=OFF`）

1. **第一夜（`seed=20261128`）**：
   - 默认 9 模式零档出征，全 5 层行走 `490` 步、`18/18` 全胜、结契 `6/13`、开宝库 `5` 座、拾取 **`19` 件遗物**（峰值 **`7/8` 活跃共鸣**）；3F 镇守 `ember_kiln+seal_vermilion`（`f3_kiln`）6 回合斩落，5F 终局首领 `corrode_fume+corrode_abyss` 仅 2 回合击破。
   - 结算页（`victory`）自动亮起解锁横幅与提示音，兽谱 **`0 → 9/72`**，一次性解锁 **5 项**局外内容（`starter_seal_stele`、`relic_start_night_lantern`、`starter_corrode_rust`、`starter_seal_vermilion`、`difficulty_abyssal`）。
   - 性能：`2,892` 帧，`median=16.7ms / p95=16.8ms / p99=16.8ms / max=33.4ms / >20ms=10 / >50ms=0 / LongTasks=0 / bMax=33.3ms`，`hash=a1eb92c1fd3d262a6be12b7c18c70b71`。
2. **归灯据点整备 + F5 持久化验证**：
   - 按 `[B]` 进据点，收获摘要完整展示 `上局归来（凯旋归夜）：第 5/5 层 · 胜 18 战 · 遗物 19 件 · 兽谱 0 → 9/72 · 共鸣 +1.3%`；实测未解锁难度 `ashen` 给出明确解锁提示 `未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（9/12）`；一键快换 `ember_candle → seal_stele` 并装备开局遗物 `relic_night_lantern`；**整页 F5 刷新后**据点状态、收获摘要、阵容、遗物与空 `run.v1` 槽位 100% 精确留存。
3. **第二夜（`seed=20261129`，含 1F 局中 F5 断点续关）**：
   - 携定制阵容与 `夜巡竹灯` 出征，1F 洁净探索期触发整页 F5（`preReload`: `31f, 60Hz, max=16.8ms, >50ms=0, lt=0`；`postReload`: `2,303f, 60Hz, p99=16.8ms, max=33.4ms, >50ms=0, lt=0`），读档零漂移接续通关 5/5F（`364` 步、`15/16` 战、`8/12` 结契、`12` 遗物、`4` 宝库、`1` 精锐试炼、`6/8` 活跃共鸣；3F `f3_kiln` 8 回合胜，5F `corrode_fume+corrode_abyss` 3 回合胜）。
   - 结算页兽谱 **`9 → 18/72`**，再解锁 **6 项**内容（`starter_ember_shrine`、`relic_start_vermilion_cord`、`difficulty_ashen`、`relic_start_bronze_ruler`、`starter_corrode_abyss`、`starter_seal_script`），全战役累计解锁 11 项，`hash=e389d7fde5b6875c8764e0f5c9c8a81f`。

---

## 5. 确定性、双动画入战时序、走路平滑度与 10 种子基准（60Hz `shots=OFF`）

### 5.1 四路确定性与双动画入战对照（Matrix 2，`seed=42`）

- **状态哈希 4/4 比特一致**：`seed42-normal-run1` / `seed42-normal-run2` / `seed42-os-reduced-run1` / `seed42-ui-reduced-run1` 全部达成 5/5F 通关（`22/22` 胜、`19` 遗物、`4` 试炼、`8/8` 共鸣），终局哈希全部为 **`90957e4ec373a9a5369850026e78cbec`**，DOM 摘要全部为 **`336f308f`**，`diffs=[]`。
- **入战开场时序精确吻合预期**：
  - `normal`（Run 1 / Run 2）：非首领均解锁 `828.4ms` / `829.9ms`（首领 `1211.5ms` / `1214.7ms`），稳态 `bSteady=16.8ms`，`bOver50=0`；
  - `os-reduced`（OS 减刺激）：非首领 `829.0ms`（首领 `1213.1ms`），`bCold=16.8ms / bSteady=16.8ms / bOver33=0`；
  - `ui-reduced`（UI 精简动画）：非首领直降至 **`346.8ms`**（首领 **`348.0ms`**），`bCold=16.7ms / bSteady=16.8ms / bOver33=0`。
- **走路平滑度（全 15 组 60Hz `walkBurst`）**：全部 `passed=true`，连按移动 `34` 帧 `meanPx=5.65px/frame`、`snapFrames=0`、`max<=16.8ms`、`>50ms=0`、`LongTasks=0`。

### 5.2 规范 10 种子默认 9 模式逐局明细（Matrix 4，`4ef7cab` 60Hz `shots=OFF`）

| 种子 | 结果与层数 | 战绩 / 结契 | 遗物 / 宝库 / 试炼 / 峰值共鸣 | 3F 首领（回合） | 5F 首领（回合） | 60Hz 帧数 / `p99` / `max` / `>20ms` / `>50ms` / `lt` | 终局哈希前 16 位 |
|---:|---|---|---|---:|---:|---|---|
| `1` | 败 `@F3` (`seal_brand`) | `6/7` / `4/8` | `6` / `2` / `0` / `6` | — | — | `1,479f` / `16.8` / `33.4` / `4` / `0` / `0` | `6178d1202549ac25` |
| `7` | **胜 `5/5F`** | `23/23` / `15/24` | `19` / `5` / `2` / **`8`** | `f3_kiln` (`6t` 胜) | `corrode_fume+abyss` (`2t` 胜) | `3,673f` / `16.8` / `33.3` / `2` / `0` / `0` | `a9be96d7a694d30a` |
| `19` | 败 `@F3` (`corrode_abyss`) | `14/15` / `12/13` | `10` / `2` / `1` / `7` | **`f3_abyss` (`6t` 败)** | — | `2,423f` / `16.8` / `50.0` / `5` / `0` / `0` | `76731bf11de96bbb` |
| `42` | **胜 `5/5F`** | `22/22` / `3/8` | `19` / `5` / `4` / **`8`** | `f3_kiln` (`6t` 胜) | `corrode_fume+abyss` (`3t` 胜) | `3,359f` / `16.8` / `33.4` / `3` / `0` / `0` | `90957e4ec373a9a5` |
| `77` | **胜 `5/5F`** | `21/21` / `7/14` | `18` / `5` / `1` / **`8`** | `f3_kiln` (`8t` 胜) | `ember_brazier+edict` (`2t` 胜) | `3,146f` / `16.8` / `50.0` / `2` / `0` / `0` | `1a7e7679de2d0796` |
| `101` | 败 `@F3` (`corrode_fume`) | `7/8` / `4/10` | `7` / `2` / `1` / `6` | — | — | `1,274f` / `16.8` / `33.4` / `3` / `0` / `0` | `95630e127702349e` |
| `314` | 败 `@F2` (`corrode_silt`) | `2/3` / `3/7` | `2` / `2` / `0` / `2` | — | — | `423f` / `16.8` / `50.0` / `1` / `0` / `0` | `a4531ddaeac3244a` |
| `512` | **胜 `5/5F`** | `16/16` / `10/23` | `14` / `4` / `1` / **`8`** | **`f3_abyss` (`5t` 结契)** | `corrode_abyss+fume` (**`1t` 胜**) | `2,958f` / `16.8` / `50.0` / `10` / `0` / `0` | `6709beca18b05bf0` |
| `999` | **胜 `5/5F`** | `24/24` / `13/31` | **`21`** / `5` / `4` / `7` | **`f3_fume` (`13t` 胜)** | `corrode_abyss+fume` (`10t` 胜) | `3,841f` / `16.8` / `33.3` / `3` / `0` / `0` | `8b811bcad4262335` |
| `2025` | 败 `@F3` (`corrode_abyss`) | `9/10` / `8/16` | `6` / `2` / `1` / `6` | **`f3_abyss` (`6t` 败)** | — | `1,544f` / `16.8` / `33.4` / `5` / `0` / `0` | `830c9003478697cf` |
| **合计/均值** | **胜 `5/10 (50%)`，均 `3.90F`** | `>=3F: 9/10`，`1F` 死 `0/10` | **均 `12.20` 件** / `34` 宝库 / `15` 试炼 / **均 `6.60/8` 共鸣** | 三尊 3F 首领全实测覆盖 | 4/5 胜局 5F 首领仅 1–3 回合 | **`24,120f` / `>20ms=38 (0.16%)` / `>50ms=0` / `lt=0`** | `0` 报错 / `0` 失步 |

### 5.5 隔离视觉采图验证（`V1–V4`，`screenshotsEnabled=true`，不混入干净性能基线）

- `V1`（`--campaign`）、`V2`（`--seed=42`）、`V3`（`--seed=999` `f3_fume`）、`V4`（`--seed=42 --altar`）全部 **`EXIT=0`**，`0` 报错、`0` 失步、`0` `>50ms`、`0` LongTasks、`max<=33.4ms`，验证 `CdpPage.pressKey` 管线化（`ebfaff4`）彻底根治截图负载下的 `140ms` 幽灵双步问题；5 局终局哈希（`a1eb92c1fd` / `e389d7fde5` / `90957e4ec3` / `8b811bcad4` / `f0f4aa758c`）与 `M1A/M2/M4/M6` 100% 比特一致。

---

## 6. 独立硬件 GPU 烟测（Matrix 5，`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

- 命令：`npx tsx tools/playtest/run.ts --seed=42 --gpu --port=16788 --json`（`gpuDisabled=false`, `shots=OFF`, `gitSha=4ef7cab`）。
- 实测刷新率：**`24Hz`（`median=42.4ms, p95=42.9ms, p99=43.1ms`）**，门禁显式标记 `gpuDisabled=false (hardware-gpu) measured 24Hz < 50Hz [LOW-HZ / NON-COMPARABLE WITH 60Hz]`，**严禁与第 3–5 节 60Hz 数据横向混比**。
- 结论：**PASS** — 终局 `victory 5/5F`（`hash=90957e4ec373a9a5369850026e78cbec` 与 60Hz 比特一致），`maxFrameMs=85.3ms`（`bMax=85.3ms`，落入 24Hz 1-vsync `<=106ms` 合法区间，较旧版 `220d225` 的 `125.0ms` 明显收敛），`LongTasks=0`，`walkBurst` `max=43.2ms / snaps=0`。

---

## 7. 跨组观察与待拍板项

1. **`[P1 平衡 / 需导演拍板 → @mon-core / @mon-content / @mon-boss]` 9 模式 4–5F 遗物与共鸣全面饱和**：虽然 10 种子胜率已从合并前的 `90%` 健康回落至 `50%`，但所有跨过 3F 的通关局人均拿到 `18.2` 件遗物并同时激活 `7.8/8` 条共鸣（[seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png)），使 6/7 场 5F 终局首领在 1–3 回合内被融化。建议二选一或组合调整：① 限制同时生效的共鸣槽位上限（如仅取最高 2–3 条）或收紧单遗物共鸣标签数（呼应 `@mon-core [01:17]` 关于多标签遗物反馈）；② 适度收紧 9 模式下宝库/战后/试炼叠加遗物投放节奏并加速落地 5F 三阶段首领 `f5_warden_brazier`。
2. **`[P2 视觉微调 → @mon-boss / @mon-ui]` 3F 多阶段首领第 1 回合副标题条轻压目标锁定微牌**：见 [seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png) 与 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) 中下方（顶部阶段血条与主横幅已 100% 清爽无遮挡）。
3. **`[P2 工具口径提醒 → @mon-boss]` `tools/playtest/boss-capture.ts:335, 341`**：该脚本 `verifyCanvasNonBlank` 与入战中截图未暂停 rAF 探针，其采帧输出不应混入干净性能基线。

---

## 8. 实机截图索引（全量 `4ef7cab` · 33 张）

- **归灯据点 & 36 解锁 & 持久化 F5（3 张）**：[campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) · [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) · [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png)
- **3F 三尊镇守 & 战中 R55 共鸣栏（5 张）**：[seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png)（3F-3 `f3_fume`） · [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)（3F-2 `f3_kiln`） · [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) · [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) · [seed42-normal-run1-battle-ready.png](../tools/playtest/screens/seed42-normal-run1-battle-ready.png)
- **9 模式 & 10 模式交互弹窗（9 张）**：[campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) · [seed42-normal-run1-elite-trial.png](../tools/playtest/screens/seed42-normal-run1-elite-trial.png) · [seed42-altar-modal.png](../tools/playtest/screens/seed42-altar-modal.png) · [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) · [seed42-normal-run1-shrine.png](../tools/playtest/screens/seed42-normal-run1-shrine.png) · [campaign-run2-battle-reward.png](../tools/playtest/screens/campaign-run2-battle-reward.png) · [seed42-normal-run1-battle-reward.png](../tools/playtest/screens/seed42-normal-run1-battle-reward.png) · [campaign-run2-vault.png](../tools/playtest/screens/campaign-run2-vault.png) · [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png)
- **五层主题探索 & 机关实拍（12 张）**：[campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) · [campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png) · [campaign-run2-floor-3.png](../tools/playtest/screens/campaign-run2-floor-3.png) · [campaign-run2-floor-4.png](../tools/playtest/screens/campaign-run2-floor-4.png) · [campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) · [campaign-run2-trap-triggered.png](../tools/playtest/screens/campaign-run2-trap-triggered.png) · [seed42-normal-run1-explore-start.png](../tools/playtest/screens/seed42-normal-run1-explore-start.png) · [seed42-normal-run1-floor-2.png](../tools/playtest/screens/seed42-normal-run1-floor-2.png) · [seed42-normal-run1-floor-3.png](../tools/playtest/screens/seed42-normal-run1-floor-3.png) · [seed42-normal-run1-floor-4.png](../tools/playtest/screens/seed42-normal-run1-floor-4.png) · [seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png) · [seed42-normal-run1-trap-triggered.png](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png)
- **结算页与终局画面（4 张）**：[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) · [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) · [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) · [seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png)
