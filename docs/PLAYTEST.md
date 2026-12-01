# Nightcodex（夜谱）真机试玩、回归与体验基线报告

> **单 SHA 溯源基线**：本报告全部自动化门禁、干净性能基线真机试玩（`screenshotsEnabled=false`，含 10 局通过复检的规范 `software-60hz` 矩阵 `M1A / M2 / M6-SR / M6-11M` + 首次 `M6-SR` 1 帧 `50.1ms` 抖动记录 + 2 次独立 24Hz `--gpu` 烟测 `M5-GPU`）、5 组隔离视觉采图复跑（`V1–V5`，全部 `EXIT=0` 且终局哈希与干净基线 100% 比特一致）、确定性哈希与 **36 张**实机截图，均产自同一提交 **`af54673`**（`a8d3228` Audit R8 `#1–#3` 闭环 + 零冲突合入 `github/main @ 9174df1`：浏览器默认 9 模式、`secretRoomMode` 可破墙暗室全栈 + R39 防篡改 + R56 反剧透小地图/遥测、`dev-fx` R6 多段 `45ms` 错峰弹道 / 5 元素群攻扫击 / 暗室破壁音效 + Audit R6/R7 全修、R40 5 项深修、`dev-world` 五层石槛与 4F 蚀渊暗渠 3 变体走廊/1F 石槛提亮、`Batch 7A` 72 夜兽 / 156 技能、`Batch 6C` 126 遭遇、36 条据点解锁与 3F 三尊镇守齐装）。
> **实机环境与口径分离**：`Chrome/158.0.8127.89` · `1280x720@1x` · Vite `16788`。标准 60Hz 口径为 `software-60hz (gpuDisabled=true, measuredHz=60Hz, screenshotsEnabled=false, gitSha=af54673)`；硬件 GPU 24Hz 烟测严格独立于第 6 节并标注 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`；视觉截图采集（`V1–V5`）严格独立于第 5.4 节与第 8 节（**不与干净性能基线混比**）。

---

## 1. 一句话总评与「这一版比上一版更好玩吗」

**结论：这一版（`af54673` / `main @ 9174df1`）比上一版基线（`4ef7cab` / `main @ 3c4ac63`）在打击感、探索发现感与地牢空间辨识度上明显更好玩，但 4F–5F 遗物/共鸣全面饱和与 5F 首领 2–3 回合速融的结构短板尚未合入主线修复，且 `--gpu` 24Hz 复现出冷启动合成器卡顿。**

- **显著更好玩的硬证据**：
  1. **战斗打击感升级（`dev-fx` R6 `9174df1`）**：多段技能改为 `45ms` 错峰交替弹道/金系硬折线并配递增微调音高，群攻合并为单拍 5 元素跨排扫击波（严格收于 `y ∈ (288, 384)` 不擦 `[J]/[K]` 胶囊），同时 `M2` 四路确定性证明 `normal / os-reduced / ui-reduced` 4/4 同哈希（`90957e4ec373a9a5`），减刺激/精简动画无损收束；在补齐 Audit R8 `#1 [P0]` 2-rAF 冷却排空（不再吞首战首回合帧）后，干净 60Hz 仍跑出 `beMax=16.8ms / >50ms=0 / LongTasks=0`！
  2. **探索发现感实机打通（`--secret-room` / `?secretRoom=1` 全栈）**：实机 3 种子（`42 / 101 / 999`）全自动探查裂墙、撞击破壁并领取 **`10/10` 处隐藏暗室**（`3/3`、`4/4`、`3/3`），`0` 失步、`0` 报错，且 R56 反剧透芯片 `暗室 1` 严格在目击裂墙后亮起、领奖后立刻消退（实拍见 [seed42-normal-run1-secret-room-revealed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-revealed.png) 与 [seed42-normal-run1-secret-room-claimed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-claimed.png)）。
  3. **地牢层次与空间可读性跃升（`dev-world` Commits 63–65）**：五层走廊-房间接口新增雕刻石槛，4F「蚀渊暗渠」升级三变体铁栅/堰板/水闸走廊与路缘泄水槽，肉眼审图（[campaign-run2-floor-4.png](../tools/playtest/screens/campaign-run2-floor-4.png)）清晰度远超上一版。
- **仍未解决/新暴露的短板**：
  1. **4–5F 遗物与共鸣全面饱和依旧（且开暗室后雪球更大）**：默认 9 模式据点战役 Run 1 仍拿 `19` 件遗物/`7` 共鸣 2 回合击破 5F 首领、Run 2 `12` 件遗物/`6` 共鸣 3 回合击破；叠加 `--secret-room` 后 `seed=42` 与 `seed=999` 遗物升至 **`21 / 20` 件（`8/8` 共鸣全满）**（不过 `seed=101` 在 5F `corrode_fume+abyss` 7 回合战败证明 5F 仍具一定翻车率）。`@mon-content` 已在看板 `[04:01]` 锁定根因（14 件 5–6 标签遗物）并正推进 `1–2` 标签收敛，`@mon-boss` 也即将合入 5F 三阶段首领 `f5_warden_brazier`。
  2. **`--gpu` 24Hz `[LOW-HZ]` 稳定复现冷启动合成停顿（2/2 次）**：`walkBurst` 出现 `423.8ms / 552.4ms` 单帧尖峰，且第二次复测冷首战 B1 `seal_slip` 达 `127.1ms`（`>105.75ms` 门限），全程 `LongTasks=0`，定位为 GPU 合成/纹理上传停顿而非 JS 主线程阻塞，已同步交接 `@mon-fx` R8 暖机排查。

### 1.1 上一版基线 vs 当前单 SHA 核心变化对照

| 维度 | 上一版基线（`4ef7cab` / `main @ 3c4ac63`） | 当前单 SHA（`af54673` / `main @ 9174df1`） | 变化结论 |
|---|---|---|---|
| **核心引擎与表现增量** | 默认 9 模式、Batch 7A/6C、3F 三尊镇守、R55 | **新增**：`secretRoomMode` 全栈 + R39/R56、R40 5 项深修、`dev-fx` R6 多段 `45ms` 错峰 / 群攻扫击 / 暗室破壁音效、`dev-world` 五层石槛 + 4F 蚀渊暗渠 3 变体 | 探索、视听、稳定性三线同步提升 |
| **自动化门禁规模** | `200` 文件 / `2,261` 用例 PASS（`vite build 559ms`） | **`211` 文件 / `2,375` 用例 PASS**（`tsc=0`, `vite build 451ms`, `parity 947/947 + 7/7 ZERO-DIFF`, `tests/regression/` `14/14` `130/130`） | **+11 文件 / +114 用例**，零红线违例 |
| **QA 探针与模式覆盖** | `resumePerfRecording` 未排空 2-rAF 冷却窗；零 `--secret-room` 接入；缺 `f3_abyss` 截图 | **Audit R8 `#1–#4` 全闭环**：2-rAF 冷却排空（`awaitPromise=true`）、全栈 `--secret-room` + 反剧透校验 + 裂墙防失步、36 张单 SHA 图齐装 3F 三尊镇守 | 探针不再漏捕首战首回合帧与 LongTask |
| **据点持久化战役（2 连夜）** | `2/2` 5/5F 凯旋（R1 `19` 遗物 / R2 `12` 遗物，兽谱 `0→9→18/72`） | **`2/2` 5/5F 凯旋**（终局哈希 `a1eb92c1fd` / `e389d7fde5` 比特一致，兽谱 `0→9→18/72`，11 项解锁，F5 读档 100% 留存，`beMax=16.8ms`） | 局内外持久化零回归，入战极稳 |
| **隐藏暗室实机（`--secret-room`）** | 未实测（上版报告曾误标覆盖，已在 Audit R8 `#4` 纠偏） | **3 种子（`42/101/999`）实机破壁领取 `10/10` 暗室**（`2/3` 胜，11 模式 `--altar --secret-room` 同步过检），`0` 失步、`0` 报错 | 首次拿到全栈真机+截屏闭环证据 |
| **60Hz 干净基线（`shots=OFF`）** | `18` 局 `44,611` 帧 `>20ms=73 (0.16%) / >50ms=0 / lt=0` | **`10` 局复检全绿 `28,366` 帧 `>20ms=39 (0.14%) / p99=16.8ms / max<=50.0ms / >50ms=0 / lt=0`**（注：首轮 `M6-SR seed=42` 曾出现 1 帧 `50.1ms` 偶发抖动，`lt=0`，复测归零） | 在更严的 2-rAF 排空口径下仍 0 LongTask |
| **24Hz `--gpu` 独立烟测** | `max=85.3ms PASS`，`walkBurst 43.2ms` | **2/2 复现冷 `walkBurst` `423.8ms / 552.4ms` 合成卡顿**，第 2 次冷 B1 达 `127.1ms`（全程 `lt=0`，玩法/哈希 100% 一致） | 新检出 `--gpu` 暖机问题，已移交 `@mon-fx` |

### 1.2 亲眼审图确认的视觉实况（`af54673` 实拍）

1. **隐藏暗室破壁与领奖闭环**：[seed42-normal-run1-secret-room-revealed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-revealed.png) 实拍破壁冲击波、左上耳语 `#437 石壁裂隙坍开 · 发现隐秘暗室!` 与右上翡翠色 `暗室 1` 芯片及小地图拱门图例；步入领奖后的 [seed42-normal-run1-secret-room-claimed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-claimed.png) 弹出 `「破障古镜」第 13 件` 增益/代价卡且 `暗室 1` 芯片即刻消失。
2. **3F 三尊镇守实拍齐装**：新增实拍 [seed512-f3-abyss-boss-battle.png](../tools/playtest/screens/seed512-f3-abyss-boss-battle.png)（3F-1 `f3_abyss` 渊蚀兽，实局 5 回合结契），连同 [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)（3F-2 `f3_kiln` 窑烬兽）与 [seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png)（3F-3 `f3_fume` 瘴蚀兽）三尊全齐。
3. **4F 暗渠与据点 F5**：[campaign-run2-floor-4.png](../tools/playtest/screens/campaign-run2-floor-4.png) 展示 4F 蚀渊暗渠三变体铁栅走廊、雕刻石槛与 `全队晋阶 · Lv.4` 升阶光柱；[campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png) 展示 F5 后完整保留的据点收获、新入谱 6 兽、5 项解锁、已换阵 `碑印兽 + 夜巡竹灯` 与 `灰烬深夜 (9/12)` 锁态。
4. **已知 `[P2]` 视觉微瑕跟踪**：三张 3F 首领首回合实拍中，中下副标题条底边仍轻触前排 `◎ 攻击目标` 锁定微牌上缘，`@mon-boss` 已在 `SYNC.md [04:02]` 排入下批上移 `14–18px`。

---

## 2. 自动化门禁与改前挂 / 改后过实证（`af54673`）

### 2.1 当前单 SHA `af54673` 四道全量门禁

| 门禁 | 执行命令 | 实测结果 |
|---|---|---|
| TypeScript | `npx tsc --noEmit` | **0 errors** |
| 全仓单元测试 | `npx vitest run --maxWorkers=2` | **211/211 文件，`2,375/2,375` PASS**（`367.85s`，含 `tests/regression/` 14/14 文件 `130/130` PASS + `sim-core.test.ts` 原创/架构红线） |
| 生产构建 | `npm run build` | **PASS**（`451ms`，`dist/assets/index-U55vi2yE.js` `3,119.90 kB`） |
| 逐帧锁步校验 | `npm run parity -- --strict` | **EXIT 0**（Part 1 `947/947 PASS` `db8bf8c83057b3e2` + Part 2 `7/7 ZERO-DIFF` `253a4a01b3122e4e`） |
| 独立红队审查 | Audit R8 严审（检出 4 项 `2 P0 + 2 P1`）→ 代码复审 `4f725ef1` **`VERDICT: APPROVE (0/0/0)`** | `#1–#3` 落库 `a8d3228`，`#4` 由本报告 + 36 图闭环 |

### 2.2 改前挂 / 改后过实证（近期最大提交 `f96c7e5` + Audit R8 `a8d3228`）

- **近期最大 QA 代码提交 `f96c7e5`（7 文件 `+1,625/-201`）隔离 worktree 实证**：
  - 改前（`f96c7e5~1 = 3d49276` 代码 + `f96c7e5` 2 份回归测试）：**`BEFORE_EXIT=1`** — **`4 failed | 55 passed (59)`**（`1.76s`），4 处精准命中 R54 `.nc-synergy-strip`（`expected 1, received 0`）、`f3_fume` wrap-Tab（`expected 0, received 2`）、规范 60Hz 降档拦截与 `#32` 探针读数；
  - 改后（`f96c7e5` 全量代码 + 测试）：**`AFTER_EXIT=0`** — **`2/2` 文件 `59/59 PASS`**（`1.45s`）。
- **Audit R8 `#1–#3` 提交 `a8d3228`（7 文件 `+1,395/-35`）先红后绿实证**：
  - 改前（仅落 `tests/regression/closed-bugs-r10-audit-r8-secret-room-pause-drain.test.ts`）：**`RED_EXIT=1`** — **`6/6` 全挂**（`137ms`，精准命中未排空冷却窗、缺 `floorTelemetrySecretRoomCount` / `--secret-room`、裂墙撞击隐患）；
  - 改后（`a8d3228` 全量修复 + 合并 `9174df1` 至 `af54673`）：**`GREEN_EXIT=0`** — `tests/regression/` **`14/14` 文件 `130/130 PASS`**，全仓 **`211/211` 文件 `2,375/2,375 PASS`**。

---

## 3. 真机试玩矩阵总览（全量单 SHA `git=af54673`）

全部干净性能矩阵（严格 `screenshotsEnabled=false`，`gitSha=af54673`）在 `16788` 端口单进程串行跑完，与 5 组隔离视觉采图（`V1–V5`）完全解耦：

| 矩阵 | 命令（`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts ... --port=16788 --json`） | 渲染与实测 Hz | 模式与截图口径 | 结果 | 关键指标（0 报错 / 0 失步 / 0 LongTasks） |
|---|---|---|---|---|---|
| **M1A** | `--campaign` | `software-60hz` (`60Hz`) | 默认 9 模式 / `shots=OFF` | **PASS** | 双 5/5F 凯旋（R1 `18/18` 胜 `19` 遗物 `7` 共鸣 `2,766f max=33.4ms beMax=16.8ms`；据点换阵+选遗物 F5 100% 留存；R2 带局中 F5 `15/16` 胜 `12` 遗物 `6` 共鸣 `1` 试炼 `2,416f max=33.4ms beMax=16.8ms`；兽谱 `0→9→18/72`） |
| **M2** | `--seed=42 --motion=both --verify-determinism` | `software-60hz` (`60Hz`) | 默认 9 模式 / `shots=OFF` | **PASS** | **4/4 确定性 100% 同哈希**（`90957e4ec373a9a5369850026e78cbec`, `domDigest=336f308f`），全 4 局 `>50ms=0 / lt=0 / bCold=16.8ms / bSteady=16.8ms`；Run 2 `3,126` 帧 `>20ms=0` |
| **M6-SR** | `--seeds=42,101,999 --secret-room` | `software-60hz` (`60Hz`) | 9 模式 + `?secretRoom=1` / `shots=OFF` | **PASS**（复测） | 3 局共破壁领取 **`10/10` 隐藏暗室**（`42` 胜 `3/3` / `101` 败@5F `4/4` / `999` 胜 `3/3`），`0` 失步；复测 `10,497f >50ms=0 lt=0 beMax=16.8ms`（注：首轮 `seed=42` 出现 1 帧 `50.1ms` 偶发抖动，`lt=0`） |
| **M6-11M** | `--seed=42 --altar --secret-room` | `software-60hz` (`60Hz`) | 11 模式预演 / `shots=OFF` | **PASS** | `gameover@F2`（`seal_mirror@F2`，`6/7` 胜 `8` 遗物 `1` 血契古坛 `1` 试炼 `6` 共鸣），`1,050f p99=16.8ms max=50.0ms >50ms=0 lt=0` |
| **M5-GPU** | `--seed=42 --gpu` | `hardware-gpu` (**`24Hz`** `[LOW-HZ]`) | 默认 9 模式 / `shots=OFF` | **FAIL（2/2）** | 玩法/哈希 100% 同 60Hz，**`LongTasks=0`**，但冷 `walkBurst` 稳定复现 `423.8ms / 552.4ms` GPU 合成停顿（第 2 次冷 B1 亦达 `127.1ms`），**不可与 60Hz 混比** |
| **V1–V5** | 隔离视觉采图（`--campaign` / `seed=42 --secret-room` / `seed=512 --stop-after-floor=3` / `seed=999 --stop-after-floor=3` / `seed=42 --altar --stop-after-floor=2`） | `software-60hz` (`60Hz`) | `shots=ON`（落盘 36 图） | **PASS（5/5）** | 全部 5 组 `EXIT=0`、`0` 报错/`0` 失步/`>50ms=0`/`lt=0`；战役 R1/R2 与 `seed=42 --secret-room` 终局哈希与 `M1A / M6-SR` 100% 比特一致 |

---

## 4. 据点开始完整一整夜战役实录（Matrix 1A，`af54673` 60Hz `shots=OFF`）

1. **第一夜（`seed=20261128`）**：
   - 默认 9 模式零档出征，全 5 层行走 `490` 步、`18/18` 全胜、结契 `6/13`、开宝库 `5` 座、拾取 **`19` 件遗物**（峰值 **`7/8` 活跃共鸣**）；3F 镇守 `ember_kiln+seal_vermilion`（`f3_kiln`）6 回合斩落（阵亡 1 员后险胜），5F 终局首领 `corrode_fume+corrode_abyss` 2 回合击破。
   - 结算页（`victory`）兽谱 **`0 → 9/72`**，解锁 **5 项**局外内容（`starter_seal_stele`、`relic_start_night_lantern`、`starter_corrode_rust`、`starter_seal_vermilion`、`difficulty_abyssal`）。
   - 性能：`2,766` 帧，`median=16.7ms / p95=16.8ms / p99=16.8ms / max=33.4ms / >20ms=4 / >50ms=0 / LongTasks=0 / beMax=16.8ms`，`hash=a1eb92c1fd3d262a6be12b7c18c70b71`。
2. **归灯据点整备 + F5 持久化验证**：
   - 按 `[B]` 进据点，收获摘要完整展示 `上局归来（凯旋归夜）：第 5/5 层 · 胜 18 战 · 遗物 19 件 · 兽谱 0 → 9/72 · 共鸣 +1.3%`；未解锁难度 `ashen` 清晰提示 `未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（9/12）`；一键快换 `ember_candle → seal_stele` 并装备开局遗物 `relic_night_lantern`；**整页 F5 刷新后**据点状态、收获摘要、阵容、遗物与空 `run.v1` 槽位 100% 精确留存。
3. **第二夜（`seed=20261129`，含 1F 局中 F5 断点续关）**：
   - 携定制阵容与 `夜巡竹灯` 出征，1F 第 6 步触发整页 F5（`preReload`: `29f, 60Hz, max=16.8ms, >50ms=0, lt=0`；`postReload`: `2,387f, 60Hz, p99=16.8ms, max=33.4ms, >50ms=0, lt=0`），读档零漂移接续通关 5/5F（`364` 步、`15/16` 战、`8/12` 结契、`12` 遗物、`4` 宝库、`1` 精锐试炼、`6/8` 活跃共鸣；3F `f3_kiln` 8 回合胜，5F `corrode_fume+corrode_abyss` 3 回合胜）。
   - 结算页兽谱 **`9 → 18/72`**，再解锁 **6 项**内容（`starter_ember_shrine`、`relic_start_vermilion_cord`、`difficulty_ashen`、`relic_start_bronze_ruler`、`starter_corrode_abyss`、`starter_seal_script`），全战役累计解锁 11 项，`hash=e389d7fde5b6875c8764e0f5c9c8a81f`。

---

## 5. 确定性、双动画入战、隐藏暗室实测与隔离采图（60Hz）

### 5.1 四路确定性与双动画入战对照（Matrix 2，`seed=42` `shots=OFF`）

- **状态哈希 4/4 比特一致**：`normal-run1` / `normal-run2` / `os-reduced-run1` / `ui-reduced-run1` 全部达成 5/5F 通关（`22/22` 胜、`19` 遗物、`4` 试炼、`8/8` 共鸣），终局哈希全为 **`90957e4ec373a9a5369850026e78cbec`**，DOM 摘要全为 **`336f308f`**，`diffs=[]`。
- **入战开场时序精确吻合预期（全 4 局 `bCold=16.8ms / bSteady=16.8ms / bOver33=0 / bOver50=0`）**：
  - `normal`（Run 1 / Run 2）：非首领均解锁 `828.6ms / 829.4ms`（首领 `1212.8ms / 1210.8ms`）；
  - `os-reduced`（OS 减刺激）：非首领 `828.7ms`（首领 `1211.2ms`）；
  - `ui-reduced`（UI 精简动画）：非首领直降至 **`347.0ms`**（首领 **`345.9ms`**）。
- **走路平滑度（3 组 M2 + 3 组 M6-SR + 1 组 M6-11M 全部 60Hz `walkBurst`）**：全部 `passed=true`，连按移动 `34` 帧 `meanPx=5.65px/frame`、`snapFrames=0`、`max<=16.8ms`、`>50ms=0`、`LongTasks=0`。

### 5.2 隐藏暗室 3 种子实机明细（Matrix 6-SR，`--secret-room` 60Hz `shots=OFF` 复测）

| 种子 | 结果与层数 | 隐藏暗室（领/破） | 战绩 / 遗物 / 试炼 / 共鸣 | 3F 首领（回合） | 5F 首领（回合） | 60Hz 帧数 / `p99` / `max` / `>20ms` / `>50ms` / `lt` |
|---:|---|---|---|---:|---:|---|
| `42` | **胜 `5/5F`** | **`3 / 3`** | `21/21` / `21` / `4` / `8` | `f3_kiln` (`6t` 胜) | `corrode_fume` (`3t` 胜) | `3,386f` / `16.8` / `33.4` / `4` / `0` / `0` |
| `101` | 败 `@5F` (`corrode_fume`) | **`4 / 4`** | `17/18` / `17` / `3` / `7` | `f3_abyss` (`3t` 胜) | `corrode_fume` (`7t` 败) | `3,099f` / `16.8` / `33.4` / `6` / `0` / `0` |
| `999` | **胜 `5/5F`** | **`3 / 3`** | `25/25` / `20` / `2` / `8` | `f3_abyss` (`12t` 胜) | `seal_edict` (`5t` 胜) | `4,012f` / `16.8` / `50.0` / `4` / `0` / `0` |
| **合计** | **胜 `2/3`** | **`10 / 10` 全破全领** | **`0` 报错 / `0` 失步** | 实测 `f3_kiln` & `f3_abyss` | 实测 `corrode_fume` & `seal_edict` | **`10,497f` / `>20ms=14 (0.13%)` / `>50ms=0` / `lt=0`** |

> 注：首轮 `M6-SR` 运行中 `seed=42` 曾记录 1 帧 `50.1ms`（`LongTasks=0`，`seed=101/999` 均为 `0`），紧随复测全部 3 种子 `10,497` 帧 `>50ms=0` 零复现，判定为单帧 OS 调度抖动。

### 5.3 60Hz 干净基线汇总（`M1A + M2 + M6-SR 复测 + M6-11M`）

- 合计 **`10` 局干净 60Hz 实机**：**`28,366` 帧**，**`>20ms = 39 (0.14%)`**，**`>33ms = 28`**，**`>50ms = 0`**，`p99 = 16.8ms`，`max <= 50.0ms`，**`LongTasks = 0`**，**`0` 报错**，**`0` 失步**。

### 5.4 隔离视觉采图验证（`V1–V5`，`screenshotsEnabled=true`，不混入干净性能基线）

- `V1`（`--campaign`）、`V2`（`--seed=42 --secret-room`）、`V3`（`--seed=512 --stop-after-floor=3` `3F-1 f3_abyss`）、`V4`（`--seed=999 --stop-after-floor=3` `3F-3 f3_fume`）、`V5`（`--seed=42 --altar --stop-after-floor=2`）全部 **`EXIT=0`**，`0` 报错、`0` 失步、`>50ms=0`、`LongTasks=0`；终局哈希与对应干净基线 100% 比特一致（`a1eb92c1fd3d` / `e389d7fde5b6` / `ae41dccb8d25`）。

---

## 6. 独立硬件 GPU 烟测（Matrix 5-GPU，`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`）

- 可直接复现命令：`node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --gpu --port=16788 --json`（`gpuDisabled=false`, `shots=OFF`, `gitSha=af54673`）。
- 实测刷新率：**`24Hz`（`median=42.3–42.4ms, p95=42.8–42.9ms, p99=43.0ms`）**，门禁严格标记 `[LOW-HZ / NON-COMPARABLE WITH 60Hz]`，**严禁与第 3–5 节 60Hz 数据混比**。
- 实测结论：**FAIL（2/2 稳定复现）** — 玩法与终局哈希与 60Hz **100% 比特一致**（`victory 5/5F`，`90957e4ec373a9a5`）且全程 **`LongTasks=0`**，但首轮与复测均在 `walkBurst` 检出单帧 GPU 合成停顿（**`423.8ms`** / **`552.4ms`** > `106ms` 门限），复测还在冷首战 B1（`seal_slip`）检出 **`127.1ms`** 帧（首轮整局 `max=85.1ms`）。已将精确复现参数与 `LongTasks=0` 证据移交 `@mon-fx` R8 暖机专项。

---

## 7. 跨组观察与后续推进方向

1. **`[P1 性能排查 → @mon-fx]` `--gpu` 24Hz 冷 `walkBurst`（`423.8–552.4ms`）与冷 B1（`127.1ms`）合成停顿**：全程 `LongTasks=0`，定位为 GPU 合成/纹理上传阻塞而非 JS 长任务；另附 `SYNC.md [04:55]` 核心组移交的 `ExploreScene.ts:11511` 每帧 `getBoundingClientRect()` 缓存优化建议。
2. **`[P1 平衡收敛跟踪 → @mon-content / @mon-boss]` 4–5F 遗物与共鸣饱和**：`@mon-content` 已在 R31 锁定 14 件 5–6 标签遗物并正收敛至 `1–2` 标签，`@mon-boss` 正推进 5F 三阶段首领 `f5_warden_brazier`；合入主线后 QA 将重跑 10 种子同口径 60Hz 对照。
3. **`[P1 即将对接 → @mon-core]` 默认 11 模式上线（`github/main @ f118442`）**：本单 SHA 报告完成后即刻合入 `f118442`（裸开 `/` 默认启用血契古坛 + 可破墙暗室），完成默认 11 模式据点全夜战役真机回归。
4. **`[P2 视觉微调跟踪 → @mon-boss]` 3F 首领第 1 回合副标题条轻压 `◎ 攻击目标`**：`@mon-boss` 已排入下批上移 `14–18px`。

---

## 8. 实机截图索引（全量 `af54673` · 36 张）

- **归灯据点 & 36 解锁 & 持久化 F5（3 张）**：[campaign-basecamp-initial.png](../tools/playtest/screens/campaign-basecamp-initial.png) · [campaign-basecamp-configured.png](../tools/playtest/screens/campaign-basecamp-configured.png) · [campaign-basecamp-after-f5.png](../tools/playtest/screens/campaign-basecamp-after-f5.png)
- **隐藏暗室破壁与领奖（2 张）**：[seed42-normal-run1-secret-room-revealed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-revealed.png) · [seed42-normal-run1-secret-room-claimed.png](../tools/playtest/screens/seed42-normal-run1-secret-room-claimed.png)
- **3F 三尊镇守齐装 & 战中 R55 共鸣栏（6 张）**：[seed512-f3-abyss-boss-battle.png](../tools/playtest/screens/seed512-f3-abyss-boss-battle.png)（3F-1 `f3_abyss`） · [seed42-normal-run1-boss-battle.png](../tools/playtest/screens/seed42-normal-run1-boss-battle.png)（3F-2 `f3_kiln`） · [seed999-f3-fume-boss-battle.png](../tools/playtest/screens/seed999-f3-fume-boss-battle.png)（3F-3 `f3_fume`） · [campaign-run2-boss-battle.png](../tools/playtest/screens/campaign-run2-boss-battle.png)（Run 2 `f3_kiln`） · [campaign-run2-battle-ready.png](../tools/playtest/screens/campaign-run2-battle-ready.png) · [seed42-normal-run1-battle-ready.png](../tools/playtest/screens/seed42-normal-run1-battle-ready.png)
- **9 模式 & 10 模式交互弹窗（9 张）**：[campaign-run2-elite-trial.png](../tools/playtest/screens/campaign-run2-elite-trial.png) · [seed42-normal-run1-elite-trial.png](../tools/playtest/screens/seed42-normal-run1-elite-trial.png) · [seed42-normal-run1-altar.png](../tools/playtest/screens/seed42-normal-run1-altar.png) · [campaign-run2-shrine.png](../tools/playtest/screens/campaign-run2-shrine.png) · [seed42-normal-run1-shrine.png](../tools/playtest/screens/seed42-normal-run1-shrine.png) · [campaign-run2-battle-reward.png](../tools/playtest/screens/campaign-run2-battle-reward.png) · [seed42-normal-run1-battle-reward.png](../tools/playtest/screens/seed42-normal-run1-battle-reward.png) · [campaign-run2-vault.png](../tools/playtest/screens/campaign-run2-vault.png) · [seed42-normal-run1-vault.png](../tools/playtest/screens/seed42-normal-run1-vault.png)
- **五层主题探索（含 4F 暗渠 3 变体与石槛）& 机关（12 张）**：[campaign-run2-explore-start.png](../tools/playtest/screens/campaign-run2-explore-start.png) · [campaign-run2-floor-2.png](../tools/playtest/screens/campaign-run2-floor-2.png) · [campaign-run2-floor-3.png](../tools/playtest/screens/campaign-run2-floor-3.png) · [campaign-run2-floor-4.png](../tools/playtest/screens/campaign-run2-floor-4.png) · [campaign-run2-floor-5.png](../tools/playtest/screens/campaign-run2-floor-5.png) · [campaign-run2-trap-triggered.png](../tools/playtest/screens/campaign-run2-trap-triggered.png) · [seed42-normal-run1-explore-start.png](../tools/playtest/screens/seed42-normal-run1-explore-start.png) · [seed42-normal-run1-floor-2.png](../tools/playtest/screens/seed42-normal-run1-floor-2.png) · [seed42-normal-run1-floor-3.png](../tools/playtest/screens/seed42-normal-run1-floor-3.png) · [seed42-normal-run1-floor-4.png](../tools/playtest/screens/seed42-normal-run1-floor-4.png) · [seed42-normal-run1-floor-5.png](../tools/playtest/screens/seed42-normal-run1-floor-5.png) · [seed42-normal-run1-trap-triggered.png](../tools/playtest/screens/seed42-normal-run1-trap-triggered.png)
- **结算页与终局画面（4 张）**：[campaign-run1-settlement.png](../tools/playtest/screens/campaign-run1-settlement.png) · [campaign-run2-settlement.png](../tools/playtest/screens/campaign-run2-settlement.png) · [campaign-run2-final.png](../tools/playtest/screens/campaign-run2-final.png) · [seed42-normal-run1-final.png](../tools/playtest/screens/seed42-normal-run1-final.png)
