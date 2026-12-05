# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、**17 局**主扫干净 60Hz 性能基线真机试玩（`screenshotsEnabled=false`，`M1A` 2 局 + `M2` 4 局 + `M3` 1 局 + `M4` 10 局）与 **14 组**独立 60Hz `walkBurst` 探针、**1 组** `M2` 确认复测（`M2-confirm`，4 局 + 3 `walkBurst`，`EXIT=0`，与主扫分栏披露绝不覆盖原记录）、**1 组**独立 `--gpu` 24Hz 排查（`M5-GPU`，严格标明 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）、**4 组**隔离视觉采图复跑（`V1–V4`，其中 `V1-R2` 与 `V2–V4` 为 `screenshotsEnabled=true`，`V1-R1` 按 `campaign.ts` 设计于局中保持 `screenshotsEnabled=false` 仅局后拍 4 张结算/据点图；全部 `EXIT=0` 且终局哈希与干净基线 100% 比特一致）、确定性哈希与 **32 张**实机截图，均产自同一提交 **`3febbae`**（基于 `github/main @ 1c331ed`，囊括全 6 组最新主线：Content Batch 8B v2 `84` 兽 / `180` 技 / `150` 遭遇 + 首局 `starter_seal_stele: 5 → 4` + R43/R44 被动诚实与「敌意」统一、Core `363ac35` 战中 1 槽位防连点保护 + `8d3ab77` 同种替换推荐 + `e292bcb` `[Shift+P]` 失败脱战提示修复 + `f496d32` `NC1` 备份 84 兽归一化 + `1c331ed` R53 审计 4 项修复、Boss 5F 三阶终局首领 #4 `f5_warden_brazier`、UI R61 后排越排铭牌去重与结算卡折行修复、FX R13 四族核心结算视听与平静柔化、World R47/C91–92，以及 QA `4977570` + `97e2b39` + `3febbae` 三轮严审全清）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。全部规范 60Hz 口径均为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=3febbae)`；视觉采图（`V1–V4`）严格隔离于第 5.4 节与第 8 节，**绝不与干净性能基线混比**；`--gpu` 24Hz `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` 硬件合成排查记录单列于第 6 节。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`3febbae` / `main @ 1c331ed`）比上一版基线（`aa30f60` / `main @ 3a695ef`）在「首夜成长回报、终局 5F 首领层次、战中防误触手感、中后期通关爽感与 UI 清晰度」上明显更好玩，且 60Hz 与 24Hz `--gpu` 性能继续保持高水准；当前最值得继续打磨的 3 块体验短板也清晰可见：Batch 8B 的 12 只新兽在 12 颗独立种子 148 场战斗里仅现身 2 次（10 只零露面）、2F 精锐 `seal_rime + echo_string` 与 3F `f3_abyss` 仍构成全流程最陡的前期墙，以及 `9–17` 件遗物触发 `>= 5` 条共鸣时 `.nc-synergy-strip` 第 5 枚徽章右缘截断尚未收口。**

- **明显更好玩的硬证据（来自 `3febbae` 据点双夜实玩 `M1A` + 10 种子 `M4` + 亲眼审图 `V1–V4`）**：
  1. **首夜正反馈质变——「败于 2F 立刻解锁 `碑印兽`，第二夜带队 21 战踏破 5F」（`@mon-content a6116dc` + `@mon-ui R61`）**：
     - 上一版 `aa30f60` 的 `M1A` 首夜必须野生结契 2 只凑满 `5/72` 才解锁 `碑印兽`，且第二夜止步 1F；
     - 本版 `3febbae` 的 `M1A` 第一夜（`seed=20261128`）仅凭 1 次野生结契（`0 → 4/84`，`+0.5%` 共鸣）就在结算页直接弹出 **`✦ 解锁据点新内容：碑印兽`**（实拍 [campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png)），回据点一键换入 `碑印兽`（`血104 防15 +22开场盾`）并经 F5 100% 留存后，第二夜（`seed=20261129`，含 1F 局中 F5 断点续关）**一路在 3F `6` 回合当场结契镇守 `渊蚀兽`，最终 21 战 / 17 遗物 / `8/13` 结契通关 5F**，兽谱一举跃升 **`4 → 13/84`**、一次性再解锁 **7 项**据点内容（[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)），完整跑通「首夜试错解锁 → 据点构筑 → 次夜雪球凯旋」的肉鸽爽感闭环！
  2. **5F 迎来真正的三阶终局首领 #4 `f5_warden_brazier` 且实机可打、可控、可通关（`@mon-boss` + QA `97e2b39`）**：
     - `M4` 中 `seed=999`（4 回合胜）与 `seed=2025`（7 回合胜）两局均在真实 Chrome 中打完并击败 5F 三阶终局新首领 `ember_brazier + seal_edict`，终局体验不再只有单调的双旧兽拼盘；
     - 同步叠加 `3febbae` 同种后备替换与显式 `Digit` 键修复后，`M4-s4096` 实机翻盘 23 战 19 遗物通关 5F，Default-11 10 种子胜率达到 **`5/10`**（在两版共用的 7 颗同口径种子 `1,42,77,101,512,999,2025` 中也由 `3/7` 升至 **`4/7`**）。
  3. **战中 1 槽位防连点保护 + 四族结算视听上线，全 18 局 `213` 战 `0` 报错 / `0` 失步（`@mon-core 363ac35` + `@mon-fx R13` + QA `4977570`）**：
     - 在 `363ac35` 战中 `180ms / 80ms` 连点节拍保护全开下，17 局 60Hz（`201` 战、`38,879` 帧）+ 1 局 24Hz `--gpu`（`12` 战、`1,278` 帧）全程 **`0` 报错、`0` 失步**；
     - 17 局主扫干净 60Hz 合计 **`>50ms = 0`（较上版清零）**、`>20ms = 45/38,879`（`0.12%`）、`16/17` 局 `LongTasks = 0`、`16/17` 局 `beMax = 16.8ms`（双项同时满足 **`15/17` 局**；确认复测 `M2-confirm` 4 局 `8,796` 帧全 `LongTasks = 0` / `>20ms = 3 (0.03%)` / `3/4` 局 `beMax = 16.8ms`、`UI` 局 `beMax = 33.3ms`）；独立 `--gpu` 24Hz `[LOW-HZ]` 首跑即 `ok=true` 过门禁（`walkBurst max=43.1ms / over50=0 / lt=0`，完整局含 `1` 帧 2× 间隔 `84.5ms`）。
  4. **UI R61 实拍闭环两处上版尾项**：
     - 结算卡 3 孤字折行 `3\n种）` 已彻底消失（[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png)、[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png)）；
     - 后排 `锈蚀兽` / `朱印兽` 铭牌截断已修复为清晰紧凑的 `[J]/[K]越满 51/51+6` 与 `[J]/[K]越满 49/49+6`（[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png)、[seed999-normal-run1-boss-battle.png](../tools/playtest/screens/seed999-normal-run1-boss-battle.png)）。
- **仍需紧盯的 3 项真短板（实机数据 + 亲眼审图佐证，零粉饰）**：
  1. **Batch 8B 12 只新兽在前期遭遇存在感过低（`@mon-content` 重点信号）**：在全部 12 颗独立种子（`M1A` 2 局 + `M4` 10 局 = **`148` 战 / `296` 敌位**）中，Batch 8B 的 12 只新兽仅出现过 **`2` 次**（`M4-s77` 中 `seal_key` ×1、`echo_xiao` ×1），其余 **10/12 新兽 0 次现身**；新扩充到 `84` 兽的体感红利亟待 `Batch 8C` 遭遇聚光释放。
  2. **2F `seal_rime + echo_string` 与 3F `f3_abyss` 构成陡峭断层（`@mon-content` + `@mon-boss`）**：Default-11 全 12 局中的 6 局败北（`M1A-R1` + `M4` 5 负）里，**3/6** 折于 2F 同一组精锐 `seal_rime + echo_string`（`M1A-R1` 10t、`M4-s1` 2t、`M4-s101` 9t），**2/6** 折于 3F 镇守 `f3_abyss`（`M4-s77` 健康血线 `[89,82,56]` 仅 4t 团灭、`M4-s256` 残编 2t 败），而跨过 3F 的全部 **6/6** 局均通关 5F（含 **3 场** 3F `f3_abyss` 胜出：`M1A-R2` 6t 结契、`M4-s512` 10t、`M4-s2025` 4t）；另 `seed=999` 3F 实拍见遗物直扣结契修正（`玄金古剑 -20%` + `古关铁盾 -40%` 钳制至 **`▼契-50%`**）叠加敌意 **`▼敌-30%`**（[seed999-normal-run1-boss-battle.png](../tools/playtest/screens/seed999-normal-run1-boss-battle.png)），把结契率压死在 `5%` 保底。
  3. **多共鸣条右缘裁切仍未收口（`@mon-ui` 重点信号）**：亲眼审图 4 张不同战局实拍（[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) 10 遗物、[seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png) 9 遗物、[seed999-normal-run1-boss-battle.png](../tools/playtest/screens/seed999-normal-run1-boss-battle.png) 9 遗物、[seed42-normal-run1-tide-surge.png](../tools/playtest/screens/seed42-normal-run1-tide-surge.png) 10 遗物）均复现：当 `9–10+` 件遗物激活 `>= 5` 条共鸣且含 `极鸣` 标签时，`.nc-synergy-strip` 第 5 枚徽章在 `1280×720` 下被右侧截断仅露 `❖`（对照 6 遗物未达多项极鸣的 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) 则 5 枚正好摆下）。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`aa30f60` / `main @ 3a695ef`） | 当前单 SHA（`3febbae` / `main @ 1c331ed`） | 变化结论 |
|---|---|---|---|
| **全仓自动化门禁** | `244` 文件 / `2,697` 用例 PASS（`vite build 490ms`） | **`265` 文件 / `2,889` 用例 PASS**（`tsc=0`, `vite build 456ms`, `parity 544/544 + 7/7 ZERO-DIFF`, `tests/regression/` `14/14` `147/147`） | **+21 文件 / +192 用例**，构建提速至 `456ms` |
| **兽谱与内容体量** | `72` 兽 / `156` 技 / `108` 遗物 / `144` 遭遇；首局 `碑印兽` 需 `5` 兽 | **`84` 兽 / `180` 技 / `108` 遗物 / `150` 遭遇**；首局 `碑印兽` 降至 **`4` 兽**；5F 新增三阶首领 #4 `f5_warden_brazier` | 首夜解锁门槛实测可达成，终局首领池更丰富 |
| **60Hz 帧率平稳度（17 局主扫）** | `19,560` 帧，`>20ms = 18 (0.09%)`，`>50ms = 1 (50.1ms)`，`lt = 1`，`beMax = 16.8ms` | **`38,879` 帧，`>20ms = 45 (0.12%)`，`>50ms = 0`**，主扫 `M2-N2` 含 `1` 次瞬时 `51ms` `lt`（**`M2-confirm` 复测 `8,796` 帧 `>20ms = 3 (0.03%) / >50ms = 0 / lt = 0`，`UI` `beMax = 33.3ms`**），`16/17` 局 `lt = 0`、`16/17` 局 `beMax = 16.8ms`（双项同时满足 `15/17` 局，`M2-OS` `beMax = 32.9ms`） | 样本量翻倍至 `38,879` 帧仍保持 **`>50ms = 0`** |
| **60Hz `walkBurst`（14 组）** | `911` 帧，`max=16.8ms / >20ms=0 / lt=0` | **`918` 帧，`14/14 passed`，`max=33.4ms / >20ms=1 / >50ms=0 / lt=0 / zeroMove=0 / rebuilds=0`** | 持续 `14/14` 全绿、零卡步、零整表重建 |
| **`--gpu` 24Hz `[LOW-HZ]`** | 首跑 `679.1ms` 冷编译（Fail）→ 复测 `ok=true`（`max=43.3ms / beMax=43.1ms / over50=0`） | **首跑一次 `ok=true`**：`walkBurst max=43.1ms / over50=0 / lt=0`；5F 通关 `1,278` 帧 `med=42.4 / p99=43.0 / max=84.5ms / beMax=84.5ms / over50=1 / lt=0` | 冷启动首跑即过门禁（无冷编译卡死），但完整局含 1 帧 2× 间隔 `84.5ms` |
| **据点长夜战役（M1A 2 局）** | R1 止步 2F（`0→5/72`）→ R2 止步 1F（`5→7/72`） | **R1 止步 2F（`0→4/84` 立即解锁 `碑印兽`）→ 据点换阵 F5 留存 → R2 携 `碑印兽` + 1F 局中 F5 通关 5F（`21` 战 `17` 遗物 `4→13/84`，解锁 `7` 项）** | 局内外循环与首夜正反馈体验跨越式提升 |
| **10 种子默认 11 基准（M4）** | `3/10` 胜（种子 `1,7,19,42,77,101,314,512,999,2025`；7 颗共用种子 `3/7`） | **`5/10` 胜**（种子 `1,42,77,101,256,512,999,1337,2025,4096`；**7 颗共用种子 `4/7`**，`seed=999/2025` 双胜 5F 三阶 `f5_warden_brazier`） | 同口径 7 颗共用种子胜率 `3/7 → 4/7`（另替换 `7,19,314 → 256,1337,4096` 扩展样本后 10 种子为 `5/10`，非同集不直接等价对比） |

### 1.2 亲眼审图确认的视觉实况（`3febbae` 实拍，8 张核心关键帧逐图人工复核）

1. **首夜 4/84 解锁与 R61 结算防孤字折行**：[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) 实拍 `已结契 0/84 → 4/84 (+4,\n含首发首次入谱 3 种) · 已目击 12/84`（`3 种)` 完整不拆行）与金框 **`✦ 解锁据点新内容：碑印兽`**；[campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) 与 [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) 实拍 `✦ 新解锁 · 可选` `碑印兽` 一键替换 `[3] 烛烬兽`、9 枚开局遗物芯片零裁切、`◇` 锁定态无 emoji。
2. **第二夜 5F 凯旋与 R48 提契引导**：[campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) 实拍 `碑印兽`（`+22` 护盾）坐镇后排与清晰的 R48 提契提示 `◇ 提契：切[2]苔蚀兽→[L]冷苔润契 (+21%) · 遭克慎入`；[campaign-run2-secret-room-revealed.png](../tools/playtest/screens/campaign-run2-secret-room-revealed.png) 实拍破壁揭示暗室、`暗室 1` 青色反剧透芯片与 `「枯井铜铃」` 遗物浮窗；[campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) 实拍 4F 精锐试炼坛双卡像素平齐；[campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) 实拍 `4/84 → 13/84` 一次性解锁 `夜巡竹灯、锈蚀兽、井鸣兽 等 7 项`。
3. **3F 三尊镇守、R61 后排铭牌去重与多共鸣条右缘裁切实证**：[campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png)（`f3_abyss` + 10 遗物）、[seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png)（`f3_abyss` + 9 遗物）、[seed999-normal-run1-boss-battle.png](../tools/playtest/screens/seed999-normal-run1-boss-battle.png)（`f3_kiln` + 9 遗物 + `▼契-50%`）、[seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)（`f3_fume` + 6 遗物）与 [seed42-normal-run1-tide-surge.png](../tools/playtest/screens/seed42-normal-run1-tide-surge.png)（4F 蚀潮涌漫 + 10 遗物）实证 R61 后排 `[J]/[K]越满` 彻底不截字，同时 4 处独立实拍复现 `9–10+` 件遗物激活 `>= 5` 条含极鸣共鸣时 `.nc-synergy-strip` 第 5 枚徽章右缘截断。

---

## 2. 自动化门禁与改前挂 / 改后过实证（`3febbae`）

### 2.1 当前单 SHA `3febbae` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 生产构建 | `npm run build` | **PASS**（`456ms`，`dist/assets/index-cfazl8yQ.css` `188.61 kB` / `index-BLJl48Uk.js` `3,304.74 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `544/544 PASS` `744d696f02a1e6e5` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **`265/265` 文件 `2,889/2,889` PASS**（`661.43s`，含完整 `balance-sim.test.ts 54/54` 零跳过；QA 回归集 `tests/regression/` `14/14` 文件 `147/147` PASS） |
| 独立红队审查 | `4977570` 经 `be78cfdd R2 APPROVE`；`97e2b39` 经 `82b8b24b` → `2cb6fba7 APPROVE`；`3febbae` 经 `c0caa6bf` R1（3 项 QA 代码 + 2 项 `@mon-boss` + 1 项文档）→ R2（揪出 Test #20(c) 空转并转实测）→ **R3 `VERDICT: APPROVE (0/0/0)`** | 全部 QA 代码缺陷清零；本次报告刷新后继续独立文档复审 |

### 2.2 改前挂 / 改后过实证（近期最大提交 `8f10994` + 5F 三阶 `97e2b39` + 最新 `3febbae`）

- **近期最大非合并 QA 代码提交 `8f10994`（7 文件 `+993/-245`）隔离 worktree 实证**：
  - 改前（`8f10994~1` 代码 + `8f10994` 3 份回归测试）：**`BEFORE_EXIT=1`** — **`5 failed | 30 passed (35)`**；
  - 改后（`8f10994` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`3/3` 文件 `35/35 PASS`**。
- **5F 三阶首领修复提交 `97e2b39`（2 文件 `+335/-13`）先红后绿实证**：
  - 改前：Test #19 对 `f5_warden_brazier` P2 水行替补跨土行护卫打断与 P3 低血残局直斩精确 `FAIL`；
  - 改后：`tests/regression/` `14/14` 文件 `146/146` PASS，全仓 `252/252` 文件 `2,780/2,780` PASS（已被合入 `github/main @ 7c7c16c`）。
- **最新审计闭环提交 `3febbae`（5 文件 `+379/-18`）先红后绿实证**：
  - 改前：Test #20(a) 对同种后备替换直接 `FAIL`（`AssertionError: expected 2 to be 1`，旧 `resolveRecommendedPactReplaceSlot` 误换非同种后备位且用脆性 `Enter` 键）；
  - 改后：同步镜像 `ExploreScene.ts:1205-1280` 同种替换排序 + 显式 `` `Digit${replaceSlotIndex + 1}` `` + `isR48PactSetupHint` 排除 R61 `[Shift+P]` 兜底 + 动态旗舰解锁阈值，`tests/regression/` `14/14` `147/147` PASS，全仓 **`265/265` 文件 `2,889/2,889` PASS**（已被合入 `github/main @ 7240462`），并在实机中把 `M4-s4096` 从战败直接翻盘为 23 战 5F 通关！

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=3febbae`）

全部 4 组干净 60Hz 性能矩阵（严格 `screenshotsEnabled=false`，`gitSha=3febbae`）在 `16788` 端口单进程串行跑完，与 `M2-confirm` 复测、4 组隔离视觉采图（`V1–V4`，**`4/4 EXIT=0`**）及 `--gpu` 24Hz 排查（`M5-GPU`）严格解耦：

| 矩阵 | 命令（`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts ... --port=16788 --json`） | 渲染与实测 Hz | 模式与截图口径 | 结果 | 关键指标（0 报错 / 0 失步） |
|---|---|---|---|---|---|
| **M1A** | `--campaign`（默认首夜种子 `20261128`） | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS**（首跑） | R1 止步 2F（`4` 胜 `3` 遗物，兽谱 `0→4/84` 立即解锁 `碑印兽`，`1,189f max=33.3ms`）；据点换阵+F5 100% 留存；R2 携 `碑印兽` + 1F 局中 F5 **通关 5F**（`21` 战 `17` 遗物 `8/13` 结契，兽谱 `4→13/84` 再解锁 7 项，`3,464f max=33.3ms`）；全 `>50ms=0 / lt=0` |
| **M2**（主扫） | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **FAIL（仅 1 次 `51ms` `lt`）** | **4/4 确定性 100% 同哈希**（`5747bf79f169666c937eecd58272dc14`, `dom=e0210a97`, 全 5F 通关），`9,309f` + `3` `walkBurst` `193f`，全 `>50ms=0`；仅 `M2-N2` 录得 1 次瞬时 `51ms` LongTask（`max=50.0ms`） |
| **M2-confirm**（独立复测） | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 11 模式 / `shots=OFF` | **PASS** | **4/4 同哈希 `5747bf79f169...`**，`8,796f` + `3` `walkBurst` `192f`，**`>20ms=3 (0.03%) / >33ms=1 / >50ms=0 / lt=0`**，证实主扫单次 `51ms` `lt` 为瞬时系统抖动 |
| **M3** | `--seed=42 --legacy` | `software-60hz` (`60Hz`) | `?legacy=1` 兼容基线 / `shots=OFF` | **PASS**（首跑） | 止步 2F（`5` 战 `3` 遗物，折于 `corrode_brick+echo_string`），`964f` + `1` `walkBurst` `65f`，`max=33.3ms >33ms=0 >50ms=0 lt=0` |
| **M4** | `--seeds=1,42,77,101,256,512,999,1337,2025,4096` | `software-60hz` (`60Hz`) | 默认 11 模式 10 种子 / `shots=OFF` | **PASS**（首跑） | **`5/10` 胜**（`42/512/999/2025/4096` 通关 5F，含 `999/2025` 双胜 5F 三阶 `f5_warden_brazier`）；`23,953f` + `10` `walkBurst` `660f`，**`0` 报错 / `0` 失步 / `>50ms=0` / `lt=0` / `122/122` 入战 `beMax=16.8ms`** |
| **V1–V4** | 隔离采图（`--campaign` / `seed=2025` / `seed=999` / `seed=42`） | `software-60hz` (`60Hz`) | 默认 11 模式 / `V1-R2 & V2–V4: shots=ON`；`V1-R1: 局中 shots=OFF`（精选落盘 32 图） | **PASS（4/4）** | 全 4 组 `EXIT=0`、`0` 报错 / `0` 失步 / `>50ms=0` / `lt=0`；**5/5 局终局哈希与 `M1A / M4` 干净基线 100% 比特一致** |

---

## 4. 据点开始完整一整夜战役实录（Matrix 1A，`3febbae` 裸 `/` 默认 11 模式 60Hz `shots=OFF`）

1. **第一夜（`seed=20261128`）**：
   - 裸 `/` 默认 11 模式零档出征，全 2 层行走 `125` 步、共历 `5` 战（胜 `4` 战、结契 `1/3` 收入 `seal_ink`）、开宝库 `1` 座、破壁领取 `1/1` 处暗室、拾取 `3` 件遗物（`relic_moss_tassel` / `relic_beacon_brazier` / `relic_earth_cong`），最终在 2F 苦战 `10` 回合败于精锐 `enc-2-1`（`seal_rime + echo_string`）。
   - 结算页（`gameover`：`止步第 2/5 层 · 败于「弦鸣兽」`）精确验证 `a6116dc` 新门槛与 R61 防孤字折行：兽谱 **`0 → 4/84`**（首发首次入谱 `3` 种 `+0.4%` + 野生新契 `1` 种 `+0.1%` = 共鸣 `+0.5%`），首夜仅凭 1 次野生结契即刻解锁 **`starter_seal_stele`（碑印兽）**。
   - 性能：`1,189` 帧，`median=16.7ms / p95=16.8ms / p99=16.8ms / max=33.3ms / >20ms=1 / >33ms=0 / >50ms=0 / bootMax=300.0ms / LongTasks=0 / beMax=16.8ms`，`hash=b548de96adb4c4e854698aba575c0031`，`dom=7af5e928`。
2. **归灯据点整备 + F5 持久化验证**：
   - 按 `[B]` 进据点，收获摘要精确显示 `上局归来（夜行止步）：第 2/5 层 · 胜 4 战 · 遗物 3 件 · 兽谱 0 → 4/84 · 共鸣 +0.5%`；锁定难度 `ashen` 精确提示 `未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（4/12）`；一键快换 `ember_candle → seal_stele`；**整页 F5 刷新后**收获摘要、定制阵容（`echo_eave / corrode_moss / seal_stele`）、解锁徽章与空 `run.v1` 槽位 100% 留存。
3. **第二夜（`seed=20261129`，携 `碑印兽` + 1F 局中 F5 断点续关 → 踏破 5F 凯旋）**：
   - 1F 第 6 步触发整页 F5（`expectedHash === savedHash === 21effc34c7f851eac5889ff477588e61`，`preRunUnboundStarterIds: ['seal_stele']` 完整重存，跳过据点无缝续关且 DOM 100% 同步）；
   - 全 5 层行走 `561` 步、入战 `21` 场（胜 `20` 战含 `6` 场结契收官 + `1` 场首战战略撤退，总计结契 **`8/13`** 收入 `corrode_rust / ember_spring / corrode_silt / ember_forge / echo_string / ember_mulberry / echo_conch / corrode_abyss`）、开宝库 `5` 座、血契古坛 `2` 座、精锐试炼 `1` 座、破壁领取 `4/4` 处暗室、集齐 **`17` 件遗物（激活 `7` 条共鸣）**；3F 镇守 `corrode_abyss + corrode_rust` 在 `6` 回合当场结契收入 `corrode_abyss`，5F 镇守 `corrode_abyss + corrode_fume` 在 `2` 回合全员存活击破凯旋！
   - 结算页兽谱 **`4 → 13/84`**（共鸣 `+0.5% → +1.5%`），一次性解锁 **7 项**据点新内容（`relic_start_night_lantern` / `starter_corrode_rust` / `starter_echo_well` / `starter_ember_shrine` / `relic_start_vermilion_cord` / `difficulty_ashen` / `difficulty_abyssal`）。
   - 性能：`3,464` 帧，`median=16.7ms / p95=16.7ms / p99=16.8ms / max=33.3ms / >20ms=1 / >33ms=1 / >50ms=0 / bootMax=66.6ms / LongTasks=0 / beMax=16.8ms`，`hash=7ffc7aeda40865a51a1915e0575e735e`，`dom=362bf2f0`。

---

## 5. 全量 17 局 60Hz 明细、确定性、10 种子基准与隔离采图验证

### 5.1 全部 17 局主扫干净 60Hz 逐局性能与哈希明细表（`shots=OFF`，0 遗漏帧）

| 矩阵 / 标签 | 种子 | 动画 | 结果与层数 | 帧数 | `p99` | `max` | `>20ms` | `>33ms` | `>50ms` | `lt` | `beMax` | `bootMax` | 终局状态哈希（32位） | DOM 摘要 |
|---|---:|---|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|---|
| `M1A-R1` | `20261128` | `normal` | 败 `@2F` | `1,189` | `16.8` | `33.3` | `1` | `0` | `0` | `0` | `16.8` | `300.0` | `b548de96adb4c4e854698aba575c0031` | `7af5e928` |
| `M1A-R2` | `20261129` | `normal` | **胜 `5/5F`** | `3,464` | `16.8` | `33.3` | `1` | `1` | `0` | `0` | `16.8` | `66.6` | `7ffc7aeda40865a51a1915e0575e735e` | `362bf2f0` |
| `M2-N1` | `42` | `normal` | **胜 `5/5F`** | `2,482` | `16.8` | `33.3` | `2` | `1` | `0` | `0` | `16.8` | `250.0` | `5747bf79f169666c937eecd58272dc14` | `e0210a97` |
| `M2-N2` | `42` | `normal` | **胜 `5/5F`** | `2,514` | `16.8` | `50.0` | `7` | `5` | `0` | `1` | `16.8` | `233.3` | `5747bf79f169666c937eecd58272dc14` | `e0210a97` |
| `M2-OS` | `42` | `os-reduced` | **胜 `5/5F`** | `2,515` | `16.8` | `50.0` | `8` | `4` | `0` | `0` | `32.9` | `233.3` | `5747bf79f169666c937eecd58272dc14` | `e0210a97` |
| `M2-UI` | `42` | `ui-reduced` | **胜 `5/5F`** | `1,798` | `16.8` | `33.4` | `3` | `1` | `0` | `0` | `16.8` | `249.9` | `5747bf79f169666c937eecd58272dc14` | `e0210a97` |
| `M3-Leg` | `42` | `normal` (`?legacy=1`) | 败 `@2F` | `964` | `16.8` | `33.3` | `1` | `0` | `0` | `0` | `16.8` | `233.3` | `59981e4ff41725303098af49a1beb7ba` | `8f575a33` |
| `M4-s1` | `1` | `normal` | 败 `@2F` | `1,046` | `16.8` | `33.3` | `1` | `0` | `0` | `0` | `16.8` | `183.4` | `9d80ee071ecb3a3ead86588ce0775342` | `20f36cb1` |
| `M4-s42` | `42` | `normal` | **胜 `5/5F`** | `2,475` | `16.8` | `33.4` | `3` | `2` | `0` | `0` | `16.8` | `183.3` | `5747bf79f169666c937eecd58272dc14` | `e0210a97` |
| `M4-s77` | `77` | `normal` | 败 `@3F` | `1,771` | `16.8` | `33.4` | `3` | `3` | `0` | `0` | `16.8` | `216.6` | `7962f82b2a680fc9dd83749d07282f29` | `435aba1c` |
| `M4-s101` | `101` | `normal` | 败 `@2F` | `857` | `16.8` | `33.3` | `2` | `0` | `0` | `0` | `16.8` | `200.0` | `f9bf758701994af0b372956000ce3556` | `15e7a869` |
| `M4-s256` | `256` | `normal` | 败 `@3F` | `1,832` | `16.8` | `33.4` | `3` | `2` | `0` | `0` | `16.8` | `250.0` | `01232de0cda2cd78a244f7857a28cf11` | `110127d9` |
| `M4-s512` | `512` | `normal` | **胜 `5/5F`** | `3,967` | `16.8` | `33.4` | `2` | `2` | `0` | `0` | `16.8` | `183.4` | `75ed041766ac534fc07942a852da0ac0` | `c3e53ae1` |
| `M4-s999` | `999` | `normal` | **胜 `5/5F`** | `3,154` | `16.8` | `33.3` | `2` | `2` | `0` | `0` | `16.8` | `216.6` | `e41627da94b642ecaf1fe7b40c02f160` | `da7196e1` |
| `M4-s1337` | `1337` | `normal` | 败 `@2F` | `1,102` | `16.8` | `49.9` | `2` | `2` | `0` | `0` | `16.8` | `183.3` | `15207153f22a564ead9c4e7b2d0059eb` | `a12f9492` |
| `M4-s2025` | `2025` | `normal` | **胜 `5/5F`** | `3,295` | `16.8` | `33.4` | `2` | `1` | `0` | `0` | `16.8` | `250.1` | `2a996227f4348ce9830c99744b3ed681` | `fe0b5b94` |
| `M4-s4096` | `4096` | `normal` | **胜 `5/5F`** | `4,454` | `16.8` | `33.5` | `2` | `1` | `0` | `0` | `16.8` | `200.1` | `e241c50fada5fdbe22846ab0595dbe70` | `6151bfd5` |
| **合计（17 局）** | — | 全部 `60Hz` | `10` 胜 / `7` 败 | **`38,879`** | **`16.8`** | **`50.0`** | **`45` (`0.12%`)** | **`27` (`0.07%`)** | **`0`** | **`1`** | **`32.9`** | `66.6–300.0` | 全 17 局 **`0` 报错 / `0` 失步 / `201` 入战（`193` 胜）** | — |

> **独立 `walkBurst` 走路平滑探针汇总（不计入上表 38,879 帧）**：`M2`（3 组 `193f`）+ `M3`（1 组 `65f`）+ `M4`（10 组 `660f`）合计 **14 组 `918` 帧**，全部 `passed=true`，连按移动 `meanPx=5.65px/frame`、`zeroMoveFrames=0`、`snapFrames=0`、`cacheFullRebuilds=0`、`maxFrameMs=33.4ms`、`>20ms=1`、`>33ms=1`、`>50ms=0`、`LongTasks=0`、`screenshotsEnabled=false`。

### 5.2 四路确定性与双动画入战对照（Matrix 2 主扫 + `M2-confirm` 独立复测，`seed=42` `shots=OFF`）

- 主扫 `M2`（`M2-N1/N2/OS/UI`）与复测 `M2-confirm` **8/8 完全同哈希**（`finalStateHash = 5747bf79f169666c937eecd58272dc14`、`browserDomDigest = e0210a97`、`diffs = []`），且与 `M4-s42`、`V4-s42`、`M5-GPU` 100% 比特一致；
- 主扫 `M2-N2` 录得 1 次 `51ms` 瞬时 LongTask（`>50ms=0`）；独立复测 `M2-confirm`（`EXIT=0`）4 局合计 **`8,796` 帧**：`N1` `2,433f max=33.3 o20=1 o33=0 lt=0 beMax=16.8`、`N2` `2,494f max=33.4 o20=1 o33=1 lt=0 beMax=16.8`、`OS` `2,320f max=16.8 o20=0 lt=0 beMax=16.8`、`UI` `1,549f max=33.3 o20=1 o33=0 lt=0 beMax=33.3` + 3 组 `walkBurst` `192f max=16.8 o20=0 lt=0`，确认该 `51ms` `lt` 不可复现。

### 5.3 10 种子默认 11 模式对局与 Boss 战节奏明细（Matrix 4，`shots=OFF`）

合计 `122` 场战斗、`25` 座秘匣宝库、`8` 座血契古坛、`2` 座精锐试炼、破壁领取 **`12/15` 处暗室**、`39` 次机关触发、`59/106` 次结契（`55.7%`）；全 10 种子 **`0` 报错 / `0` 失步 / `>50ms=0` / `lt=0` / `122/122` 入战 `beMax=16.8ms`**：

| 种子 | 结局 | 最终层 | 步数 | 战数 | 结契 | 遗物 | 3F 首领战实况 | 5F 首领战实况 | 败因 / 备注 |
|---:|---|---|---:|---:|---|---:|---|---|---|
| `1` | 败 | `2/5F` | `188` | `5` | `5/8` | `0` | — | — | 2F 精锐 `enc-2-1`（`seal_rime+echo_string` 残血 2t） |
| `42` | **胜** | `5/5F` | `464` | `12` | `4/8` | `14` | `f3_fume` (`5t` 胜，`in=[108,33,95]`) | `corrode_fume+corrode_abyss` (`3t` 胜) | 4/4+复测+GPU 全同哈希 `5747bf79f169` |
| `77` | 败 | `3/5F` | `190` | `10` | `8/16` | `8` | `f3_abyss` (`4t` 败，`in=[89,82,56]`) | — | **偏陡信号**：健康满编 4t 败于 `f3_abyss`；本批唯一目击 Batch 8B（`seal_key` / `echo_xiao`） |
| `101` | 败 | `2/5F` | `105` | `4` | `4/7` | `4` | — | — | 2F 精锐 `enc-2-1`（`seal_rime+echo_string` 9t） |
| `256` | 败 | `3/5F` | `281` | `10` | `2/4` | `8` | `f3_abyss` (`2t` 败，残编 `in=[0,0,45]`) | — | 进战仅余 1 兽 45 血被 `f3_abyss` 2t 收走 |
| `512` | **胜** | `5/5F` | `680` | `19` | `14/22` | `21` | `f3_abyss` (`10t` 胜，`in=[127,25,83]`) | `corrode_fume+corrode_abyss` (`1t` 胜) | **21 遗物 8 共鸣全满通关**，`max=33.4ms lt=0` |
| `999` | **胜** | `5/5F` | `570` | `16` | `9/14` | `13` | `f3_kiln` (`5t` 胜，`in=[92,44,78]`) | **三阶 `f5_warden_brazier` (`4t` 胜，`in=[105,22,94]`)** | 实机击败 5F 三阶新首领 `ember_brazier+seal_edict` |
| `1337` | 败 | `2/5F` | `134` | `5` | `4/10` | `4` | — | — | 2F 精锐 `enc-2-1`（`echo_sheng+ember_forge` 11t） |
| `2025` | **胜** | `5/5F` | `561` | `18` | `2/5` | `17` | `f3_abyss` (`4t` 胜，`in=[93,103,85]`) | **三阶 `f5_warden_brazier` (`7t` 胜，`in=[56,85,74]`)** | 17 遗物 8 共鸣连克 `f3_abyss` 与 5F 三阶新首领 |
| `4096` | **胜** | `5/5F` | `647` | `23` | `7/12` | `19` | `f3_kiln` (`6t` 胜，`in=[96,103,66]`) | `corrode_abyss+corrode_fume` (`7t` 胜，`in=[112,36,0]`) | **`3febbae` 同种替换修复翻盘 23 战通关**，`4,454f max=33.5ms` |

### 5.4 隔离视觉采图验证（`V1–V4`，`shots=ON` 绝不混入干净性能表）

> 注：`V1–V4` 先落盘写入临时目录 `D:\learn-data\.tmp\pt-3febbae\shots\` 再精选 32 张拷入 `tools/playtest/screens/`，全部 5/5 局终局哈希与干净 `3febbae` 基线 100% 比特一致。

| 采图批次 | 对应干净局 | `screenshotsEnabled` 口径 | 落盘精选 PNG | 采图局 `>50ms / lt` | 终局哈希对比（与 5.1 干净表） |
|---|---|---|---:|---|---|
| `V1-R1` (`campaign-run1`) | `M1A-R1` | `false`（局中无截屏，局后拍 4 张结算/据点图） | 4 | `0 / 0`（`max=33.4ms`） | **`b548de96adb4c4e854698aba575c0031` 100% 一致** |
| `V1-R2` (`campaign-run2`) | `M1A-R2` | `true` | 8 | `0 / 0`（`max=33.4ms`） | **`7ffc7aeda40865a51a1915e0575e735e` 100% 一致** |
| `V2` (`seed=2025`) | `M4-s2025` | `true` | 6 | `0 / 0`（`max=33.4ms`） | **`2a996227f4348ce9830c99744b3ed681` 100% 一致** |
| `V3` (`seed=999`) | `M4-s999` | `true` | 7 | `0 / 0`（`max=33.4ms`） | **`e41627da94b642ecaf1fe7b40c02f160` 100% 一致** |
| `V4` (`seed=42`) | `M4-s42` | `true` | 7 | `0 / 0`（`max=16.8ms`） | **`5747bf79f169666c937eecd58272dc14` 100% 一致** |

---

## 6. 硬件合成 `--gpu` 24Hz 排查专节（`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

> **口径红线**：无头 Windows 启用 `--gpu` 时渲染管线锁定 `measuredHz = 24Hz`（帧间隔 `42.3–42.4ms`），**严禁**与第 5 节 `60Hz` 基线混排对比，仅用于独立检验硬件 WebGL 合成稳定性。

| 轮次 | `ok` | `walkBurst` (`24Hz`) | 完整对局 (`seed=42`, `24Hz`, `5/5F` 通关) | `LongTasks` | 终局哈希（与 60Hz 对照） |
|---|---|---|---|---|---|
| **首跑一次通过（`3febbae`）** | **`true`** | **`passed=true`，`60f med=42.3 / p95=42.9 / max=43.1ms / over50=0`**（`bootMax=506.8ms`） | `1,278` 帧（12 战 14 遗物），**`med=42.4 / p95=42.9 / p99=43.0 / max=84.5ms / over50=1 / beMax=84.5ms`** | **`0`** | **`5747bf79f169666c937eecd58272dc14`（100% 一致）** |

---

## 7. 跨组跟进清单（截至 `3febbae` / `main @ 1c331ed`）

1. **`@mon-boss`**：① **已闭环确认**：5F 三阶新首领 `f5_warden_brazier` 在 `seed=999/2025` 实机双胜且无报错无失步；② **两项 `tools/playtest/boss-capture.ts` 审计移交（QA 未越界改写）**：`boss-capture.ts:520-554` 阶段/击杀截图早于 `waitForDomSync` 且固定 `sleep(220)` 在 `--gpu` 24Hz 下存在与 `363ac35` `0.18s` 节拍竞争风险；`boss-capture.ts:566-594` 自定义 `p99Pass` 丢弃 `battleEntries`、跳过 `effectiveHz > 0` 与 `isLowHzMedianMs`（`maxFrameMs <= 100` 会放过 60Hz `95ms` 卡帧或 `10Hz` 运行）、漏 `[LOW-HZ]` 标注且把 `screenshotsEnabled: true` 混入严格性能判定；③ 3F `f3_abyss` 在 `M4-s77` 健康满编 `[89,82,56]` 仍 4t 团灭，待贵组 3F 校准推上后第一时间复测。
2. **`@mon-ui`**：① **已实拍闭环确认**：R61 后排 `锈蚀兽` / `朱印兽` `[J]/[K]越满` 铭牌截断与结算卡 3 孤字折行 `3\n种）` 均已修复，且 `liveAdapter.ts` `battleRewardMode` 门控已合入；② **仍待收口**：`1280×720` 下 `9–10+` 件遗物激活 `>= 5` 条含极鸣共鸣时，`.nc-synergy-strip` 第 5 枚徽章右缘截断（4 张新实拍复现）。
3. **`@mon-content`**：① **已实拍闭环确认**：`a6116dc` 首局 `starter_seal_stele: 5 → 4` 在 `M1A` 首夜仅 1 次野生结契即实测解锁 `碑印兽`，直接撬动第二夜 5F 通关；② **三条高价值实测信号**：12 颗独立种子 `148` 战 `296` 敌位仅遇 `2` 次 Batch 8B 新兽（10/12 新兽零露面，期待 `Batch 8C` 遭遇聚光）；2F 精锐 `seal_rime + echo_string` 连续击倒 `M1A-R1` / `M4-s1` / `M4-s101`（占全 Default-11 败局 `3/6`）；`seed=999` 3F 实拍复现遗物结契率直扣（`relic_gilt_sword -20%` + `relic_gate_shield -40%` 钳制至 **`▼契-50%`**）叠加敌意 **`▼敌-30%`** 将结契率压死在 `5%` 保底。

---

## 8. 实机视觉画廊（32 张，全部单 SHA `3febbae` 1:1 映射）

### 8.1 归灯据点、首夜 `4/84` 解锁与次夜 5F 凯旋（`V1 --campaign`，12 张）
- [campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) — 第一夜止步 2F 结算（`0→4/84` 立即解锁 `碑印兽` + R61 防孤字折行）
- [campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) — 首次返营据点收获摘要与 `✦ 新解锁 · 可选` `碑印兽` 金卡
- [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) — 据点一键换入 `碑印兽` 与 `720p` 9 枚开局遗物芯片零裁切
- [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png) — 据点整页 F5 刷新后收获、阵容与解锁徽章 100% 留存
- [campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) — 第二夜携 `碑印兽` 出征 1F 残灯外庭
- [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) — 第二夜 1F 战中 HUD（R48 提契引导 + 后排 `碑印兽` `+22` 盾）
- [campaign-run2-secret-room-revealed.png](../tools/playtest/screens/campaign-run2-secret-room-revealed.png) — 破壁揭示暗室、`暗室 1` 青色反剧透芯片与遗物浮窗
- [campaign-run2-secret-room-claimed.png](../tools/playtest/screens/campaign-run2-secret-room-claimed.png) — 领取暗室秘藏后节点清零反馈
- [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png) — 第二夜 3F 镇守 `f3_abyss`（R61 后排 `[J]/[K]越满` 去重 + 10 遗物多共鸣实拍）
- [campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) — 第二夜 4F 精锐试炼坛双卡像素平齐与统一底栏
- [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) — 第二夜 5F 凯旋终局画面
- [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) — 第二夜 5F 通关结算（兽谱 `4→13/84`、一次性再解锁 7 项据点内容）

### 8.2 3F `f3_abyss` 与 5F 三阶新首领 `f5_warden_brazier` 凯旋（`V2 seed=2025`，6 张）
- [seed2025-normal-run1-explore-start.png](../tools/playtest/screens/seed2025-normal-run1-explore-start.png) — `seed=2025` 1F 残灯外庭开局与凹龛灯拱墙帽
- [seed2025-normal-run1-vault.png](../tools/playtest/screens/seed2025-normal-run1-vault.png) — `seed=2025` 秘匣宝库二选一弹窗
- [seed2025-normal-run1-altar.png](../tools/playtest/screens/seed2025-normal-run1-altar.png) — `seed=2025` 血契古坛弹窗
- [seed2025-normal-run1-boss-battle.png](../tools/playtest/screens/seed2025-normal-run1-boss-battle.png) — 3F 镇守 `f3_abyss`（9 遗物 + 横幅无遮挡 + `.nc-synergy-strip` 第 5 徽章右缘截断实证）
- [seed2025-normal-run1-floor-5.png](../tools/playtest/screens/seed2025-normal-run1-floor-5.png) — 5F 幽鸣钟廊探索与铜铃同心纹地砖
- [seed2025-normal-run1-final.png](../tools/playtest/screens/seed2025-normal-run1-final.png) — 5F 凯旋结算（17 遗物连克 `f3_abyss` 与 7t 击败 5F 三阶 `f5_warden_brazier`）

### 8.3 3F `f3_kiln`、`▼契-50%` 实证与 4t 击败 `f5_warden_brazier`（`V3 seed=999`，7 张）
- [seed999-normal-run1-battle-ready.png](../tools/playtest/screens/seed999-normal-run1-battle-ready.png) — `seed=999` 常规战首帧 HUD
- [seed999-normal-run1-battle-reward.png](../tools/playtest/screens/seed999-normal-run1-battle-reward.png) — `seed=999` 战后遗物战利品三选一
- [seed999-normal-run1-shrine.png](../tools/playtest/screens/seed999-normal-run1-shrine.png) — `seed=999` 遗物古坛三选一弹窗
- [seed999-normal-run1-elite-trial.png](../tools/playtest/screens/seed999-normal-run1-elite-trial.png) — `seed=999` 精锐试炼坛弹窗
- [seed999-normal-run1-floor-3.png](../tools/playtest/screens/seed999-normal-run1-floor-3.png) — 3F 镇碑古庭三变体走廊实景
- [seed999-normal-run1-boss-battle.png](../tools/playtest/screens/seed999-normal-run1-boss-battle.png) — 3F 镇守 `f3_kiln`（R61 `朱印兽 [J]/[K]越满` 清晰显示 + `▼契-50%` 遗物结契直扣与 `▼敌-30%` 压顶实拍）
- [seed999-normal-run1-final.png](../tools/playtest/screens/seed999-normal-run1-final.png) — 5F 凯旋结算（13 遗物 4t 击败 5F 三阶 `f5_warden_brazier`）

### 8.4 3F `f3_fume`、4F 蚀潮与 8/8 比特一致确定性基线（`V4 seed=42`，7 张）
- [seed42-normal-run1-floor-2.png](../tools/playtest/screens/seed42-normal-run1-floor-2.png) — 2F 残碑回廊实景
- [seed42-normal-run1-trap-triggered.png](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png) — 地砖机关触发实拍
- [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) — 3F 镇守 `f3_fume`（6 遗物 5 共鸣完整不溢对照）
- [seed42-normal-run1-floor-4.png](../tools/playtest/screens/seed42-normal-run1-floor-4.png) — 4F 蚀渊暗渠铁栅水道实景
- [seed42-normal-run1-tide-surge.png](../tools/playtest/screens/seed42-normal-run1-tide-surge.png) — 4F 蚀潮涌漫受蚀提示与 10 遗物多共鸣实拍
- [seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png) — 5F 幽鸣钟廊实景
- [seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png) — 5F 凯旋结算（与 `M2` / `M2-confirm` / `M4-s42` / `M5-GPU` 100% 同哈希 `5747bf79f169`）
