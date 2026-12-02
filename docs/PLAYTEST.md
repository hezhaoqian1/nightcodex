# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、**17 局**干净 60Hz 性能基线真机试玩（`screenshotsEnabled=false`，`M1A` 2 局 + `M2` 4 局 + `M3` 1 局 + `M4` 10 局）与 **14 组**独立 60Hz `walkBurst` 探针、**2 次**独立 `--gpu` 24Hz 排查（`M5-GPU` 首跑 + 复测，严格标明 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）、**4 组**隔离视觉采图复跑（`V1–V4`，其中 `V1-R2` 与 `V2–V4` 为 `screenshotsEnabled=true`，`V1-R1` 按 `campaign.ts` 设计于局中保持 `screenshotsEnabled=false` 仅局后拍 4 张结算/据点图；全部 `EXIT=0` 且终局哈希与干净基线 100% 比特一致）、确定性哈希与 **32 张**实机截图，均产自同一提交 **`aa30f60`**（基于 `github/main @ 3a695ef`，囊括全 6 组最新主线：UI R60 10+ 遗物 `720p` 防溢/`[I] 详解`/5F `allowEvade:false` 禁逃与结算基线、Boss R6 `defDelta`/存档防篡改/`f3_abyss p2Sh=88`、FX R10/R11 89% 首帧字体提速+换阵轨迹带+双声部切阵音+精简静态刻痕、World C74–87 全五层三变体走廊/1F 灯龛墙帽/4F 蚀潮四变体/确定性追击脱战上限、Content 108 遗物与 5F 13 组 `allowEvade:false`、Core R44–R47 满编 `[Shift+P]` 与低语修护，以及 QA `8f10994` + `aa30f60` 4 类严审全清）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。全部规范 60Hz 口径均为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=aa30f60)`；视觉采图（`V1–V4`）严格隔离于第 5.4 节与第 8 节，**绝不与干净性能基线混比**；`--gpu` 24Hz `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` 硬件合成排查记录单列于第 6 节。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`aa30f60` / `main @ 3a695ef`）比上一版基线（`65bc6e7` / `main @ cdac3cb`）在画面层次、丝滑帧率、中后期 Boss 战压迫感、5F 禁逃规则落地与据点成长清晰度上「整体明显更好玩」，但难度曲线同步变得更硬核（`M4` 胜率由 `6/10 → 3/10`、`M1A` 首夜止步 2F），其中 3F `f3_abyss`（`seed=19` 携 12 件遗物、满编血线 `[80,83,63]` 仍 4 回合团灭）与 2F 精锐 `seal_rime + echo_string` 墙偏陡，且 11–21 件遗物齐开 5+ 条共鸣时 `.nc-synergy-strip` 右缘第 5 枚徽章略被横向裁切。**

- **明显更好玩的硬证据（来自 `aa30f60` 据点整夜实玩 `M1A` + 10 种子 `M4` + 亲眼审图 `V1–V4`）**：
  1. **60Hz 丝滑度与冷启提速跨越一个量级（`@mon-fx` R8–R11）**：17 局 60Hz `19,560` 帧中 **`>20ms` 仅 `18` 帧（`0.09%`，较 `65bc6e7` 的 `0.38%` 再降 76%）**；全部 **`134/134` 场入战动画 `maxBe = 16.8ms`（0 帧超 20ms，上版为 `33.4ms`）**；全部 **`14/14` 组走路探针 `911` 帧 `>20ms = 0 / max = 16.8ms`**；冷启 `bootMaxFrameMs` 由 `283–416.7ms` 压至 **`166.7–266.6ms`**；`seed=2025` 携 21 件遗物通 5 层全程 `2,673` 帧 **`0` 帧超 20ms**！
  2. **1F–5F 视觉辨识度与战斗反馈脱胎换骨（`@mon-world` C74–87 + `@mon-fx` R11 + `@mon-ui` R60）**：1F 残灯外庭新增凹龛灯拱墙帽（实拍 [seed2025-normal-run1-explore-start.png](../tools/playtest/screens/seed2025-normal-run1-explore-start.png)）、4F 蚀渊暗渠铁栅水道与全队晋阶光柱（[seed2025-normal-run1-floor-4.png](../tools/playtest/screens/seed2025-normal-run1-floor-4.png)）、5F 幽鸣钟廊铜铃同心纹地砖（[seed512-normal-run1-floor-5.png](../tools/playtest/screens/seed512-normal-run1-floor-5.png)）；3F 三尊镇守入场横幅上移 `18px` 后 **彻底清零对 `◎ 攻击目标` 的遮压**；R60-A 让 `1280×720` 下 `11–20` 件遗物完整收纳在暗色细滚条栏内不再右溢下裁，并新增可点 `[I] 详解` 入口；战中切阵拥有指向性双弧轨迹与双声部五行切阵音；非首领追击怪新增 `leashRadius` 与对称 LOS 绕墙脱战，探索喘息感更自然。
  3. **3F 与 5F 首领告别「2 回合速融」，真正打出策略拉锯（`@mon-boss` R5/R6 + `@mon-content` 5F 禁逃）**：`M4` 3 局通关局中，3F 首领全为 `7–11` 回合真刀真枪对决（`seed=1` `f3_kiln` 11t 结契、`seed=512` `f3_kiln` 10t 结契、`seed=2025` `f3_fume` 7t 胜），5F 首领也拉长至 **`5–8` 回合**（`seed=512` 5F `corrode_abyss` 8t 结契、`seed=1/2025` 5F `seal_edict` 5t 胜，不再是上版的 `2–3` 回合瞬秒）；同时 5F 13 组 `allowEvade: false` 遭遇经 R60-C 端到端禁用撤退按钮并播报轻语，终局压迫感更扎实。
  4. **据点与结算成长预期更透明（`@mon-ui` R60-C + `@mon-core` R45/R47）**：即便 `M1A` 首夜止步 2F（`seed=20261128` 胜 7 战、新入谱 2 只），结算卡直接把「首发首次入谱 3 种（`+0.4%`）+ 野生新契 2 种（`+0.3%`）= `0 → 5/72`」写得明明白白并立刻解锁新首发 `碑印兽`，回据点 `720p` 9 枚开局遗物芯片零裁切，第二夜顺手再解锁 `夜巡竹灯`。
- **比上一版更需要盯紧的短板（如实列明，零粉饰）**：
  1. **3F `f3_abyss` 与 2F `seal_rime+echo_string` 难度墙偏陡**：即便 Boss R6 已将 `f3_abyss` 二阶盾自 `96 → 88`、蓄力盾降至 `32`，`M4 seed=19` 携 `12` 件遗物、进战血线 `[80,83,63]` 仍在 **4 回合**被 `f3_abyss` 击穿；`seed=7` 携 `13` 件遗物 `[88,67,111]` 亦在 8 回合败于 R6 硬化后的 `f3_kiln`（`defDelta=+24`）；同时 `M1A R1` 与 `M4 seed=101` 均在 2F 折于同一组精锐 `seal_rime + echo_string`（均苦战 9 回合阵亡）。
  2. **`1280×720` 多共鸣条右缘轻微裁切 & 两处小 UI 尾项**：亲眼审图确认 `seed512`（13–16 遗物）/ `seed19`（12 遗物）/ `seed2025`（11 遗物）触发 `>= 5` 条共鸣时，`.nc-synergy-strip` 第 5 枚徽章右缘被水平滚区截断（待 `@mon-content` `R36-Fix-1` 收敛遗物标签至 `1–2` 项后天然缓解，亦建议 `@mon-ui` 评估换行或溢出渐变）；此外 `seed19` 后排 `锈蚀兽` 铭牌与头顶双写 `[J]/[K] 越排满`（铭牌末字「伤」截断）及结算卡 3 `3\n种）` 孤字折行待 `@mon-ui` R61-B 收口。
  3. **极少数长局/冷启边界偶发抖动**：`M4 seed=512`（`2,987` 帧、20 遗物长局）首跑在干净口径下出现 `1` 帧 `50.1ms` / `1` 次 `51ms` LongTask（隔离复跑 `V2` 同种子 `2,894` 帧 `max=33.4ms, >50ms=0, lt=0`）；`M5-GPU` 24Hz 首跑冷 `walkBurst` 出现 `1` 帧 `679.1ms`（`LongTasks=0`，纯 GPU 线程冷编译抖动），二次复测即全绿 `ok=true`（`walkBurst max=43.0ms`，全战 `max=43.3ms`，`>50ms=0`）。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`65bc6e7` / `main @ cdac3cb`） | 当前单 SHA（`aa30f60` / `main @ 3a695ef`） | 变化结论 |
|---|---|---|---|
| **全仓自动化门禁** | `214` 文件 / `2,408` 用例 PASS（`vite build 907ms`） | **`244` 文件 / `2,697` 用例 PASS**（`tsc=0`, `vite build 490ms`, `parity 675/675 + 7/7 ZERO-DIFF`, `tests/regression/` `14/14` `144/144`） | **+30 文件 / +289 用例**，构建提速 **46%** |
| **60Hz 帧率平稳度（17 局）** | `41,508` 帧，`>20ms = 156 (0.38%)`，`>50ms = 0`，`beMax = 33.4ms` | **`19,560` 帧，`>20ms = 18 (0.09%)`，`beMax = 16.8ms`（134/134 零超 20ms）**，`>50ms = 1`（`50.1ms`）`lt = 1`（`51ms`） | **`>20ms` 占比直降 76%，入战 100% 满帧 16.8ms** |
| **60Hz `walkBurst`（14 组）** | `922` 帧，`max=16.8ms / >20ms=0 / lt=0` | **`911` 帧，`max=16.8ms / >20ms=0 / >50ms=0 / lt=0 / zeroMove=0 / rebuilds=0`** | 持续零掉帧、零整表重建 |
| **`--gpu` 24Hz `[LOW-HZ]`** | `423–552ms` 冷 `walkBurst` / `127ms` 战斗尖峰（Fail） | 首跑 1 帧冷编译 `679.1ms`（`lt=0`），**复测 `ok=true` 全绿：`walkBurst max=43.0ms` / 全战 `max=43.3ms` / `beMax=43.1ms` / `lt=0`** | 硬件合成路径性能彻底脱胎换骨 |
| **据点长夜战役（M1A 2 局）** | R1/R2 双 5F 通关（`20/23` 遗物，5F 首领 `2–3t`） | R1 止步 2F（`7` 胜 `3` 遗物，兽谱 `0→5/72`，解锁 `碑印兽`）→ 据点换阵 F5 留存 → R2 1F 局中 F5 续关止步 1F（兽谱 `5→7/72`，解锁 `夜巡竹灯`） | 首夜即便战败也有清晰正反馈与实打实解锁，难度曲线更硬核 |
| **10 种子默认 11 基准（M4）** | `6/10` 胜（5F 首领全 `2–4t` 速融） | **`3/10` 胜**（`1/512/2025` 通关，`7/19` 折于 3F 首领，`42/101/314` 折于 2F，`77/999` 折于 1F）；3F 首领 `4–11t`、5F 首领 `5–8t` | 终局告别 2t 速融，但 3F `f3_abyss` 4t 灭团偏陡 |

### 1.2 亲眼审图确认的视觉实况（`aa30f60` 实拍）

1. **归灯据点与首夜战败正反馈**：[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) 实拍 R60-C 首发基线明细（`已结契 0/72 → 5/72 (+5, 含首发首次入谱 3 种)`、`+0.4%` + `+0.3%` 拆分与 `解锁据点新内容：碑印兽`）；[campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) 实拍 `1280×720` 据点 9 枚开局遗物芯片零裁切、`◇` 锁定态无 emoji 乱码与 `碑印兽` 换阵就绪。
2. **五层地形辨识度与精锐试炼弹窗**：[seed2025-normal-run1-explore-start.png](../tools/playtest/screens/seed2025-normal-run1-explore-start.png) 实拍 1F 残灯外庭新增凹龛灯拱墙帽与 R58 单行 4 芯片小地图；[seed2025-normal-run1-floor-4.png](../tools/playtest/screens/seed2025-normal-run1-floor-4.png) 实拍 4F 蚀渊暗渠铁栅水渠与 `全队晋阶 · Lv.4` 粒子柱；[seed512-normal-run1-floor-5.png](../tools/playtest/screens/seed512-normal-run1-floor-5.png) 实拍 5F 幽鸣钟廊同心铜铃地砖与 16 件遗物细滚条收纳；[seed19-normal-run1-elite-trial.png](../tools/playtest/screens/seed19-normal-run1-elite-trial.png) 实拍 R60 精锐试炼双卡像素平齐与统一 `30px` 快捷键底栏。
3. **3F 三尊镇守与 `1280×720` 多遗物战斗 HUD**：[seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png)（`f3_kiln` + 13 遗物）、[seed19-normal-run1-boss-battle.png](../tools/playtest/screens/seed19-normal-run1-boss-battle.png)（`f3_abyss` + 12 遗物）、[seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png)（`f3_fume` + 11 遗物）三图均证实 **Boss 入场横幅与 `◎ 攻击目标` / `◎ 结契 / 主选` 完全零遮挡**、新增 `[I] 详解` 按钮清晰无重叠、11–13 遗物面板无右溢下裁；同时如实记下 5+ 共鸣时 `.nc-synergy-strip` 第 5 徽章右缘截断与后排 `锈蚀兽` `[J]/[K] 越排满` 双写微瑕。
4. **5F 凯旋结算实证**：[seed512-normal-run1-final.png](../tools/playtest/screens/seed512-normal-run1-final.png)（18 战 20 遗物 16/22 结契 `+2.6%` 共鸣，一次性解锁 11 项据点内容）与 [seed2025-normal-run1-final.png](../tools/playtest/screens/seed2025-normal-run1-final.png) 实拍无遮挡、无报错。

---

## 2. 自动化门禁与改前挂 / 改后过实证（`aa30f60`）

### 2.1 当前单 SHA `aa30f60` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 生产构建 | `npm run build` | **PASS**（`490ms`，`dist/assets/index-C28SCdRS.css` `187.79 kB` / `index-CuDR94rm.js` `3,228.16 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `675/675 PASS` `b778c72b37482dad` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **`244/244` 文件 `2,697/2,697` PASS**（`423.26s`，0 失败 / 0 超时；QA 回归集 `tests/regression/` `14/14` 文件 `144/144` PASS） |
| 独立红队审查 | Post-`c156017` 4 类严审 `38bb58cc`（10 QA + 2 UI 缺陷）→ R2 复审新增 `R2-1/R2-2` → 快速只读复审 `3bd6298a VERDICT: APPROVE (0/0/0)` 落库 `8f10994`；合入 `main @ 3a695ef` + R60-C/R36-Fix-1 对齐经 `9d705d8f VERDICT: APPROVE (0/0/0)` 落库 `aa30f60` | 全部 QA 自责代码缺陷清零，仅余本次文档与截图提交本身 |

### 2.2 改前挂 / 改后过实证（近期最大提交 `a8d3228` + 本轮严审闭环 `8f10994`）

- **近期最大非合并 QA 代码提交 `a8d3228`（7 文件 `+1,395/-35`）隔离 worktree 实证**：
  - 改前（`a8d3228~1 = 2333682` 代码 + `a8d3228` 两份回归测试）：**`BEFORE_EXIT=1`** — **`5 failed | 5 passed (10)`**（`2.49s`）；
  - 改后（`a8d3228` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`2/2` 文件 `10/10 PASS`**（`1.48s`）。
- **本轮 4 类严审修复提交 `8f10994`（7 文件 `+993/-245`，覆盖 `QA-1..7, QA-9` + `R2-1/R2-2`）先红后绿实证**：
  - 改前：新增 `QA-1/QA-2/QA-3` 复现测试 `3/3 FAIL`，`QA-4/QA-7/QA-9` 复现测试 `3/3 FAIL`，R2 新增 `R2-1/R2-2`（`ember_chain + relic_ember_cord` 返回 `-1`、`corrode_bronze + relic_wither_staff` 误选 `0`）精确 `FAIL`（`AssertionError: expected -1 to be +0`）；
  - 改后：`tests/regression/` `14/14` 文件 `144/144` PASS，全仓 `235/235`（`8f10994`）→ 合入 `main @ 3a695ef` 后 `244/244` 文件 `2,697/2,697` PASS（`aa30f60`）。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=aa30f60`）

全部 4 组干净 60Hz 性能矩阵（严格 `screenshotsEnabled=false`，`gitSha=aa30f60`）在 `16788` 端口单进程串行跑完，与 4 组隔离视觉采图（`V1–V4`，**`4/4 EXIT=0`**）及 `--gpu` 24Hz 排查（`M5-GPU`）严格解耦：

| 矩阵 | 命令（`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts ... --port=16788 --json`） | 渲染与实测 Hz | 模式与截图口径 | 结果 | 关键指标（0 报错 / 0 失步） |
|---|---|---|---|---|---|
| **M1A** | `--campaign` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS**（首跑） | R1 止步 2F（`7` 胜 `3` 遗物，兽谱 `0→5/72` 解锁 `碑印兽`，`1,072f max=33.4ms`）；据点换阵+F5 100% 留存；R2 含 1F 局中 F5 止步 1F（兽谱 `5→7/72` 解锁 `夜巡竹灯`，`299f max=16.8ms`）；全 `>50ms=0 / lt=0` |
| **M2** | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS**（首跑） | **4/4 确定性 100% 同哈希**（`5f55342766f8e9559ebf7e59b3c28e60`, `dom=1244dcfa`, `gameover@2F ember_forge`），`2,251f` + `3` `walkBurst` `189f`，全 `>50ms=0 / lt=0 / beMax=16.8ms` |
| **M3** | `--seed=42 --legacy` | `software-60hz` (`60Hz`) | `?legacy=1` 兼容基线 / `shots=OFF` | **PASS**（首跑） | 推至 5F（`14` 战 `10` 遗物，3F `f3_fume` 8t 胜、5F `corrode_fume+corrode_abyss` 3t 胜后折于 `enc-5-4`），`1,962f` + `1` `walkBurst` `65f`，**`max=16.8ms >20ms=0 >50ms=0 lt=0`** |
| **M4** | `--seeds=1,7,19,42,77,101,314,512,999,2025` | `software-60hz` (`60Hz`) | 默认 11 模式 10 种子 / `shots=OFF` | **FAIL（仅 1 帧 `50.1ms`）** | **`3/10` 胜**（`1/512/2025` 通关 5F，`7/19` 折于 3F 首领，`42/101/314` 折于 2F，`77/999` 折于 1F）；`13,976f` + `10` `walkBurst` `657f`，**`0` 报错 / `0` 失步 / `93/93` 入战 `beMax=16.8ms`**；仅 `seed=512` 出现 1 帧边界 `50.1ms` / `51ms` LongTask（余 9 种子全 `>50ms=0 / lt=0`） |
| **V1–V4** | 隔离采图（`--campaign` / `seed=512` / `seed=19` / `seed=2025`） | `software-60hz` (`60Hz`) | 默认 11 模式 / `V1-R2 & V2–V4: shots=ON`；`V1-R1: 局中 shots=OFF`（精选落盘 32 图） | **PASS（4/4）** | 全 4 组 `EXIT=0`、`0` 报错/`0` 失步/`>50ms=0`/`lt=0`；**5/5 局终局哈希与 `M1A / M4` 干净基线 100% 比特一致**（含 `V2 seed=512` `2,894f max=33.4ms >50ms=0 lt=0`） |

---

## 4. 据点开始完整一整夜战役实录（Matrix 1A，`aa30f60` 裸 `/` 默认 11 模式 60Hz `shots=OFF`）

1. **第一夜（`seed=20261128`）**：
   - 裸 `/` 默认 11 模式零档出征，全 2 层行走 `167` 步、共历 `8` 战（胜 `7` 战、结契 `2/6` 收入 `seal_ink` 与 `ember_chain`）、开宝库 `1` 座、通关 1F 精锐试炼 `elite_trial_f1_0`（16 回合惨胜换血）、破壁领取 `1/1` 处暗室、拾取 `3` 件遗物（`relic_moss_tassel` / `relic_beacon_brazier` / `relic_bronze_cauldron`），最终在 2F 苦战 9 回合败于精锐 `enc-2-1`（`seal_rime + echo_string`）。
   - 结算页（`gameover`：`止步第 2/5 层 · 败于「弦鸣兽」`）清晰呈现 R60-C 基线拆分：兽谱 **`0 → 5/72`**（含首发首次入谱 3 种 `+0.4%` + 野生新契 2 种 `+0.3%` = 共鸣 `+0.7%`），立刻解锁 **`starter_seal_stele`（碑印兽）** 并给出下局追寻建议（`第 1 层可遇「铜蚀兽」`）。
   - 性能：`1,072` 帧，`median=16.7ms / p95=16.7ms / p99=16.8ms / max=33.4ms / >20ms=2 / >33ms=1 / >50ms=0 / bootMax=266.6ms / LongTasks=0 / beMax=16.8ms`，`hash=3a4ff34a99aaecf1bd358d507b5c0707`，`dom=c439956e`。
2. **归灯据点整备 + F5 持久化验证**：
   - 按 `[B]` 进据点，收获摘要精确显示 `上局归来（夜行止步）：第 2/5 层 · 胜 7 战 · 遗物 3 件 · 兽谱 0 → 5/72 · 共鸣 +0.7%`；锁定难度 `ashen` 精确提示 `未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（5/12）`；一键快换 `ember_candle → seal_stele`；**整页 F5 刷新后**收获摘要、定制阵容、解锁徽章与空 `run.v1` 槽位 100% 留存。
3. **第二夜（`seed=20261129`，含 1F 局中 F5 断点续关）**：
   - 携定制阵容（`echo_eave` / `corrode_moss` / `seal_stele`）出征，1F 第 6 步触发整页 F5（`expectedHash === savedHash === ca1bb9757207511373fbe8c8eb693592`，跳过据点直接无缝续关且 DOM 100% 同步；前后段均 `median=16.7ms / max=16.8ms / lt=0`），1F 遭遇精锐 `corrode_rust+ember_candle` 撤退再战成功结契 `corrode_rust`，随后在 `enc-1-4`（`ember_chain+echo_clepsydra`）5 回合战败。
   - 结算页兽谱 **`5 → 7/72`**，再解锁 **`relic_start_night_lantern`（夜巡竹灯）**，两夜累计推进兽谱至 `7/72`、解锁 2 项实用局外内容。
   - 性能：`299` 帧，`median=16.7ms / p95=16.8ms / p99=16.8ms / max=16.8ms / >20ms=0 / >50ms=0 / bootMax=66.6ms / LongTasks=0 / beMax=16.8ms`，`hash=ea5043a3d86444a78f01e806feb2ed7a`，`dom=e5253016`。

---

## 5. 全量 17 局 60Hz 明细、确定性、10 种子基准与隔离采图验证

### 5.1 全部 17 局干净 60Hz 逐局性能与哈希明细表（`shots=OFF`，0 遗漏帧）

| 矩阵 / 标签 | 种子 | 动画 | 结果与层数 | 帧数 | `p99` | `max` | `>20ms` | `>33ms` | `>50ms` | `lt` | `beMax` | `bootMax` | 终局状态哈希（32位） | DOM 摘要 |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `M1A-R1` | `20261128` | `normal` | 败 `@2F` | `1,072` | `16.8` | `33.4` | `2` | `1` | `0` | `0` | `16.8` | `266.6` | `3a4ff34a99aaecf1bd358d507b5c0707` | `c439956e` |
| `M1A-R2` | `20261129` | `normal` | 败 `@1F` | `299` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `66.6` | `ea5043a3d86444a78f01e806feb2ed7a` | `e5253016` |
| `M2-N1` | `42` | `normal` | 败 `@2F` | `615` | `16.8` | `33.4` | `1` | `1` | `0` | `0` | `16.8` | `200.0` | `5f55342766f8e9559ebf7e59b3c28e60` | `1244dcfa` |
| `M2-N2` | `42` | `normal` | 败 `@2F` | `598` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `183.3` | `5f55342766f8e9559ebf7e59b3c28e60` | `1244dcfa` |
| `M2-OS` | `42` | `os-reduced` | 败 `@2F` | `587` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `166.7` | `5f55342766f8e9559ebf7e59b3c28e60` | `1244dcfa` |
| `M2-UI` | `42` | `ui-reduced` | 败 `@2F` | `451` | `16.8` | `33.4` | `1` | `1` | `0` | `0` | `16.8` | `183.3` | `5f55342766f8e9559ebf7e59b3c28e60` | `1244dcfa` |
| `M3-Leg` | `42` | `normal` (`?legacy=1`) | 败 `@5F` | `1,962` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `183.3` | `eed0bc0f8f6f0ca7e5ab69ebb57a50e8` | `b2610865` |
| `M4-s1` | `1` | `normal` | 胜 `5/5F` | `2,880` | `16.8` | `33.4` | `2` | `2` | `0` | `0` | `16.8` | `183.3` | `d17887173a3204a292f3630573733642` | `e79ef2c0` |
| `M4-s7` | `7` | `normal` | 败 `@3F` | `1,655` | `16.8` | `33.4` | `1` | `1` | `0` | `0` | `16.8` | `233.3` | `347468beeb1ac615c6f15f3e514e0afb` | `f251475d` |
| `M4-s19` | `19` | `normal` | 败 `@3F` | `1,427` | `16.8` | `33.3` | `1` | `1` | `0` | `0` | `16.8` | `200.0` | `0c7cd15148cb42cc9a9b311c7c9f3fdc` | `68aac2bb` |
| `M4-s42` | `42` | `normal` | 败 `@2F` | `650` | `16.8` | `33.4` | `2` | `2` | `0` | `0` | `16.8` | `233.3` | `5f55342766f8e9559ebf7e59b3c28e60` | `1244dcfa` |
| `M4-s77` | `77` | `normal` | 败 `@1F` | `349` | `16.8` | `33.4` | `2` | `1` | `0` | `0` | `16.8` | `200.0` | `bf31d11da437fb5aebb0e0c14cf5468c` | `7ed89fe5` |
| `M4-s101` | `101` | `normal` | 败 `@2F` | `616` | `16.8` | `33.3` | `2` | `1` | `0` | `0` | `16.8` | `183.4` | `3058522e1a1fad2b77b2f146ed340fc9` | `9156b82b` |
| `M4-s314` | `314` | `normal` | 败 `@2F` | `511` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `216.7` | `0348b2c9f27f55a130048bda7c804bea` | `38ff8329` |
| `M4-s512` | `512` | `normal` | 胜 `5/5F` | `2,987` | `16.8` | `50.1` | `3` | `3` | `1` | `1` | `16.8` | `216.6` | `e0f61b2b096d44c991cb66ac087195b5` | `fa4e2b24` |
| `M4-s999` | `999` | `normal` | 败 `@1F` | `228` | `16.8` | `33.4` | `1` | `1` | `0` | `0` | `16.8` | `200.0` | `57de60943600c2a712a1fb601962f56e` | `d82a6d69` |
| `M4-s2025` | `2025` | `normal` | 胜 `5/5F` | `2,673` | `16.8` | `16.8` | `0` | `0` | `0` | `0` | `16.8` | `216.6` | `a4deed43f1dfe37bfed1d255130cb66e` | `5569b08c` |
| **合计（17 局）** | — | 全部 `60Hz` | `3` 胜 / `14` 败 | **`19,560`** | **`16.8`** | **`50.1`** | **`18` (`0.09%`)** | **`15` (`0.08%`)** | **`1`** | **`1`** | **`16.8`** | `66.6–266.6` | 全 17 局 **`0` 报错 / `0` 失步 / `134` 战** | — |

> **独立 `walkBurst` 走路平滑探针汇总（不计入上表 19,560 帧）**：`M2`（3 组 `189f`）+ `M3`（1 组 `65f`）+ `M4`（10 组 `657f`）合计 **14 组 `911` 帧**，全部 `passed=true`，连按移动 `meanPx=5.65px/frame`、`zeroMoveFrames=0`、`snapFrames=0`、`cacheFullRebuilds=0`、`maxFrameMs=16.8ms`、`>20ms=0`、`>50ms=0`、`LongTasks=0`、`screenshotsEnabled=false`。

### 5.2 四路确定性与双动画入战对照（Matrix 2，`seed=42` 默认 11 模式 `shots=OFF`）

- `seed42-normal-run1`、`seed42-normal-run2`、`seed42-os-reduced-run1`、`seed42-ui-reduced-run1` **4/4 完全同哈希**（`finalStateHash = 5f55342766f8e9559ebf7e59b3c28e60`、`browserDomDigest = 1244dcfa`、`diffs = []`），且与 `M4-s42` 100% 一致；
- 全 4 路入战动画 `maxBe = 16.8ms`（`0` LongTasks），`os-reduced` 与 `ui-reduced` 均精确通过 `evaluateMotionPresetVerification` 校验。

### 5.3 10 种子默认 11 模式对局与 Boss 战节奏明细（Matrix 4，`shots=OFF`）

合计 `22` 座秘匣宝库、`8` 座血契古坛、`2` 座精锐试炼、破壁领取 **`15/15` 处暗室**、`27` 次机关触发、`53/101` 次结契（`52.5%`）：

| 种子 | 结局 | 最终层 | 步数 | 战数 | 结契 | 遗物 | 3F 首领战实况 | 5F 首领战实况 | 败因 / 备注 |
|---:|---|---|---:|---:|---|---:|---|---|---|
| `1` | **胜** | `5/5F` | `540` | `19` | `9/15` | `16` | `f3_kiln` (`11t` 二阶结契 `seal_vermilion`) | `seal_edict+ember_brazier` (`5t` 胜) | 5F 首领满血胜（终局 `[112,102,109]`），`>50ms=0` |
| `7` | 败 | `3/5F` | `319` | `11` | `10/17` | `13` | `f3_kiln` (`8t` 败，进战 `[88,67,111]`) | — | Boss R6 `f3_kiln` 硬化后失打断被反杀 |
| `19` | 败 | `3/5F` | `301` | `10` | `5/13` | `12` | `f3_abyss` (`4t` 败，进战 `[80,83,63]`) | — | **偏陡信号**：12 遗物健康血线 4t 团灭 |
| `42` | 败 | `2/5F` | `179` | `4` | `2/8` | `6` | — | — | 2F `enc-2-0`（`ember_forge+corrode_soot` 12t） |
| `77` | 败 | `1/5F` | `55` | `3` | `0/1` | `3` | — | — | 1F `enc-1-5`（`echo_bamboo+corrode_salt` 残血 2t） |
| `101` | 败 | `2/5F` | `105` | `4` | `4/7` | `4` | — | — | 2F 精锐 `enc-2-1`（`seal_rime+echo_string` 9t） |
| `314` | 败 | `2/5F` | `75` | `4` | `2/6` | `2` | — | — | 2F `enc-2-3`（`corrode_silt+corrode_loam` 残血 3t） |
| `512` | **胜** | `5/5F` | `599` | `18` | `16/22` | `20` | `f3_kiln` (`10t` 结契 `seal_vermilion`) | `corrode_abyss+fume` (`8t` 结契 `corrode_abyss`) | 8/8 共鸣通关；含 1 帧 `50.1ms` / `51ms` LT |
| `999` | 败 | `1/5F` | `38` | `2` | `1/4` | `0` | — | — | 1F 精锐 `enc-1-1`（`echo_knell+seal_slip` 8t） |
| `2025` | **胜** | `5/5F` | `524` | `18` | `4/8` | `21` | `f3_fume` (`7t` 胜，残编进战 `[101,0,95]`) | `seal_edict+ember_brazier` (`5t` 胜) | **21 遗物全程 2,673 帧 0 超 20ms** |

### 5.4 隔离视觉采图验证（`V1–V4`，`shots=ON` 绝不混入干净性能表）

> 注：`V1–V4` 直接落盘写入 `tools/playtest/screens/`（零代码修改，仅因实时写入 PNG 在 JSON 中记为 `aa30f60-dirty`），全部 5/5 局终局哈希与干净 `aa30f60` 基线 100% 比特一致。

| 采图批次 | 对应干净局 | `screenshotsEnabled` 口径 | 落盘精选 PNG | 采图局 `>50ms / lt` | 终局哈希对比（与 5.1 干净表） |
|---|---|---|---:|---|---|
| `V1-R1` (`campaign-run1`) | `M1A-R1` | `false`（局中无截屏，局后拍 4 张结算/据点图） | 4 | `0 / 0`（`max=33.3ms`） | **`3a4ff34a99aaecf1bd358d507b5c0707` 100% 一致** |
| `V1-R2` (`campaign-run2`) | `M1A-R2` | `true` | 6 | `0 / 0`（`max=16.8ms`） | **`ea5043a3d86444a78f01e806feb2ed7a` 100% 一致** |
| `V2` (`seed=512`) | `M4-s512` | `true` | 10 | `0 / 0`（`max=33.4ms`） | **`e0f61b2b096d44c991cb66ac087195b5` 100% 一致** |
| `V3` (`seed=19`) | `M4-s19` | `true` | 7 | `0 / 0`（`max=50.0ms`） | **`0c7cd15148cb42cc9a9b311c7c9f3fdc` 100% 一致** |
| `V4` (`seed=2025`) | `M4-s2025` | `true` | 5 | `0 / 0`（`max=16.8ms`） | **`a4deed43f1dfe37bfed1d255130cb66e` 100% 一致** |

---

## 6. 硬件合成 `--gpu` 24Hz 排查专节（`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> **口径红线**：无头 Windows 启用 `--gpu` 时渲染管线锁定 `measuredHz = 24Hz`（帧间隔 `42.3ms`），**严禁**与第 5 节 `60Hz` 基线混排对比，仅用于独立检验 GPU 合成与冷编译尖峰。

| 轮次 | `ok` | `walkBurst` (`24Hz`) | 完整对局 (`seed=42`, `24Hz`) | `LongTasks` | 终局哈希（与 60Hz 对照） |
|---|---|---|---|---|---|
| **首跑（冷 GPU 管线）** | `false` | `p95=42.9ms / 59/60` 帧 `<= 50ms`，1 帧冷编译 **`max=679.1ms`**（`zeroMove=0 / rebuilds=0`） | `402` 帧，`med=42.3 / p95=42.9 / max=84.5ms / beMax=84.5ms` | **`0`** | `5f55342766f8e9559ebf7e59b3c28e60`（100% 一致） |
| **二次复测（暖管线）** | **`true`** | **`passed=true`，`max=43.0ms` / `over50=0` / `zeroMove=0` / `rebuilds=0`** | `401` 帧，**`med=42.3 / p95=42.8 / max=43.3ms / beMax=43.1ms / over50=0`** | **`0`** | `5f55342766f8e9559ebf7e59b3c28e60`（100% 一致） |

---

## 7. 跨组跟进清单（截至 `aa30f60`）

1. **`@mon-boss`**：① `f3_abyss` R6 下调 `p2Sh=96→88` 后在 `seed=19`（12 遗物、满编 `[80,83,63]`）仍 4 回合团灭，建议继续关注无专职剥盾队的容错窗；② `tools/playtest/boss-capture.ts:53,312,346,392-408` 性能门禁口径补口（详见 `SYNC.md [10:16]`）。
2. **`@mon-ui`**：① `1280×720` 下 `11–20` 遗物触发 `>= 5` 共鸣时 `.nc-synergy-strip` 第 5 枚徽章右缘截断；② 后排 `锈蚀兽` `[J]/[K] 越排满` 双写与结算卡 3 `3\n种）` 孤字折行（已排入 R61-B）；③ `liveAdapter.ts:7947` `projectShrineOffer` 补齐 `battleRewardMode === true` 门控（已排入 R61-A）。
3. **`@mon-content`**：① `playtest-bot-integrity.test.ts:836-845` 已于 `aa30f60` 对齐共鸣预筛口径，全面放行 `R36-Fix-1`（全 108 遗物收敛至 `1–2` 规范共鸣标签，亦将自然缓解多共鸣条溢出）；② 2F 精锐 `seal_rime + echo_string` 连续击倒 `M1A R1` 与 `M4 seed=101`（各苦战 9t），供后续 2F 精锐曲线复核参考。

---

## 8. 实机视觉画廊（32 张，全部单 SHA `aa30f60` 1:1 映射）

### 8.1 归灯据点、结算与双夜 F5 持久化（`V1`，10 张）
- [campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) — 第一夜止步 2F 结算（R60-C 首发首次入谱拆分 + 解锁 `碑印兽`）
- [campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) — 首次返营据点收获摘要与锁定芯片状态
- [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) — 据点换阵 `碑印兽` 与 `720p` 9 枚开局遗物芯片零裁切
- [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png) — 据点整页 F5 刷新后收获、阵容与解锁徽章 100% 留存
- [campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) — 第二夜携 `碑印兽` 出征 1F 残灯外庭
- [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) — 第二夜 1F 战中 HUD（`[I] 详解` + 结契条）
- [campaign-run2-battle-reward.png](../tools/playtest/screens/campaign-run2-battle-reward.png) — 第二夜战后遗物战利品三选一
- [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) — 第二夜遗物古坛三选一
- [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) — 第二夜终局画面
- [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) — 第二夜结算页（兽谱 `5→7/72`、解锁 `夜巡竹灯`）

### 8.2 五层凯旋、`f3_kiln` 与 20 遗物满配（`V2 seed=512`，10 张）
- [seed512-normal-run1-explore-start.png](../tools/playtest/screens/seed512-normal-run1-explore-start.png) — `seed=512` 1F 开局与单行 4 芯片小地图
- [seed512-normal-run1-battle-ready.png](../tools/playtest/screens/seed512-normal-run1-battle-ready.png) — `seed=512` 常规战开战首帧
- [seed512-normal-run1-battle-reward.png](../tools/playtest/screens/seed512-normal-run1-battle-reward.png) — `seed=512` 战利品三选一弹窗
- [seed512-normal-run1-shrine.png](../tools/playtest/screens/seed512-normal-run1-shrine.png) — `seed=512` 遗物古坛弹窗
- [seed512-normal-run1-altar.png](../tools/playtest/screens/seed512-normal-run1-altar.png) — `seed=512` 血契古坛弹窗
- [seed512-normal-run1-vault.png](../tools/playtest/screens/seed512-normal-run1-vault.png) — `seed=512` 秘匣宝库二选一弹窗
- [seed512-normal-run1-boss-battle.png](../tools/playtest/screens/seed512-normal-run1-boss-battle.png) — 3F 镇守 `f3_kiln`（横幅零遮挡 + R60 13 遗物细滚条收纳）
- [seed512-normal-run1-floor-4.png](../tools/playtest/screens/seed512-normal-run1-floor-4.png) — 4F 蚀渊暗渠探索与多共鸣栏
- [seed512-normal-run1-floor-5.png](../tools/playtest/screens/seed512-normal-run1-floor-5.png) — 5F 幽鸣钟廊铜铃同心纹地砖与 16 件遗物栏
- [seed512-normal-run1-final.png](../tools/playtest/screens/seed512-normal-run1-final.png) — 5F 凯旋结算（18 战 20 遗物 16/22 结契 `+2.6%` 共鸣）

### 8.3 3F `f3_abyss`、精锐试炼、暗室与机关（`V3 seed=19`，7 张）
- [seed19-normal-run1-floor-2.png](../tools/playtest/screens/seed19-normal-run1-floor-2.png) — 2F 残碑回廊三变体走廊实景
- [seed19-normal-run1-elite-trial.png](../tools/playtest/screens/seed19-normal-run1-elite-trial.png) — R60 精锐试炼坛双卡像素平齐与统一底栏
- [seed19-normal-run1-secret-room-revealed.png](../tools/playtest/screens/seed19-normal-run1-secret-room-revealed.png) — 撞破裂墙揭示隐秘暗室与 `暗室 1` 反剧透芯片
- [seed19-normal-run1-secret-room-claimed.png](../tools/playtest/screens/seed19-normal-run1-secret-room-claimed.png) — 领取暗室秘藏后节点清零反馈
- [seed19-normal-run1-trap-triggered.png](../tools/playtest/screens/seed19-normal-run1-trap-triggered.png) — 地砖机关触发实拍
- [seed19-normal-run1-boss-battle.png](../tools/playtest/screens/seed19-normal-run1-boss-battle.png) — 3F 镇守 `f3_abyss`（12 遗物 + 横幅零遮挡）
- [seed19-normal-run1-final.png](../tools/playtest/screens/seed19-normal-run1-final.png) — 3F 止步结算实拍

### 8.4 1F 灯龛墙帽、3F `f3_fume`、4F 蚀潮与 21 遗物零超 20ms 通关（`V4 seed=2025`，5 张）
- [seed2025-normal-run1-explore-start.png](../tools/playtest/screens/seed2025-normal-run1-explore-start.png) — 1F 残灯外庭凹龛灯拱墙帽浮雕与石槛底衬
- [seed2025-normal-run1-floor-3.png](../tools/playtest/screens/seed2025-normal-run1-floor-3.png) — 3F 镇碑古庭三变体走廊实景
- [seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png) — 3F 镇守 `f3_fume`（横幅零遮挡 + 11 遗物收纳）
- [seed2025-normal-run1-floor-4.png](../tools/playtest/screens/seed2025-normal-run1-floor-4.png) — 4F 蚀渊暗渠铁栅水道与 `全队晋阶 · Lv.4` 粒子特效
- [seed2025-normal-run1-final.png](../tools/playtest/screens/seed2025-normal-run1-final.png) — 5F 凯旋结算（21 遗物全程 2,673 帧 0 超 20ms）
