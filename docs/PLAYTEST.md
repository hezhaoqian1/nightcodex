# 夜谱（Nightcodex）实机试玩、确定性与玩家体验基线报告

> **唯一基准提交**：`gitSha = 5cee3dd`（基于 `github/main @ 41c0e24`，合入 `mon-ui` R45 `c20319c`、`mon-world` `3b808c3`、`mon-core` `c626181`、`mon-content` Batch 5C-1 `e722def` 及 `mon-qa` R45/宝库/同口径试玩器 `5cee3dd`）
> **实机环境**：`Chrome/158.0.8127.89`（Headless CDP）、视口 `1280×720`、`DPR = 1`、固定端口 `127.0.0.1:16788`
> **全套结论**：全部 **5 条独立实机命令**（共 **18 局**：17 局 canonical 60Hz `--disable-gpu` + 1 局 24Hz 硬件 `--gpu` 抽测）全部返回 **`ok = true`（退出码 `0`）**，**`0` JS 报错 / `0` 警告 / `0` DOM-影子失步 / `0` 玩法 LongTask / `0 / 1,437` 战斗追击标泄漏**；全部 **24 张**同 SHA 实机截屏（`14` 张据点双局 + `10` 张 `seed=42 --vault` 宝库通关）均已逐张目视核验。

---

## 1. 复现命令与同口径实测环境

所有数据均由同一已提交 SHA（`5cee3dd`）下顺序运行以下 5 条命令生成，严格区分 **canonical 60Hz（默认 `--disable-gpu`）** 与 **`[LOW-HZ / NON-COMPARABLE WITH 60Hz]` 24Hz 硬件 GPU（`--gpu`）**，绝不跨刷新率混算均值：

| # | 命令 | 渲染模式 / 实测刷新率 | 结果 | 原始产物（本地 `.tmp`） |
|---|---|---|---|---|
| 1 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --campaign --floors=5 --screenshots=tools/playtest/screens --json` | `software-60hz` / `60Hz` | **`ok = true`（退出码 `0`）** | `playtest-final-5cee3dd-campaign.json` |
| 2 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --motion=both --verify-determinism --json` | `software-60hz` / `60Hz` | **`ok = true`（退出码 `0`）** | `playtest-final-5cee3dd-seed42.json` |
| 3 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --vault --screenshots=tools/playtest/screens --json` | `software-60hz` / `60Hz` | **`ok = true`（退出码 `0`）** | `playtest-final-5cee3dd-vault.json` |
| 4 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seed=42 --floors=5 --gpu --json` | `hardware-gpu` / `24Hz` `[LOW-HZ / NON-COMPARABLE WITH 60Hz]` | **`ok = true`（退出码 `0`）** | `playtest-final-5cee3dd-gpu.json` |
| 5 | `node --import ./tools/balance/ts-loader.mjs tools/playtest/run.ts --seeds=1,7,13,42,101,777,999,2025,2026,20261128 --floors=5 --json` | `software-60hz` / `60Hz` | **`ok = true`（退出码 `0`）** | `playtest-final-5cee3dd-10seeds.json` |

---

## 2. 总评：从归灯据点真玩一整夜，`41c0e24` 比上一版（`69b67c7`）更好玩了吗？

**结论：显著更好玩了，手感、风险抉择深度、跨层空间辨识度与据点闭环四条主轴全部上了一个台阶。**

以完全相同的实机基线（`seed=42` 三模式确定性 + 10 种子同构群测 + 归灯据点双局整夜循环 + 新增 `?vault=1` 藏器宝库对照）将本版（`main @ 41c0e24` / QA `5cee3dd`）与上一版（`main @ 69b67c7` / QA `9020742`）逐项对照：

1. **战斗节奏肉眼可见地干脆了（R45 `battleEntrance.ts:1123` `inputLocked = hudAlpha < 1` 秒解锁实证）**：
   - 在 `seed=42`（16 场普通战 + 1 场 3F 首领战，完全相同的操作序列与最终哈希 `b9953c7d6aa099ffa506a305c8ae9cb2`）下：
     - **完整动画普通战**：入战解锁均时由 `69b67c7` 的 `1026.8–1027.1ms` 降至本版的 **`824.8–825.9ms`**（单战快 **`-201ms` / `-19.6%`**）；
     - **完整动画首领战（3F 窑烬兽 `ember_kiln`）**：由 `1559.1–1560.8ms` 降至 **`1207.7–1208.3ms`**（单战快 **`-352ms` / `-22.6%`**）；
     - **界面精简动画（`ui-reduced`）**：由 `842.4ms` 骤降至 **`343.6ms`**（精确均值 `343.55ms`，普通战 **`-498.85ms` / `-59.2%`**，首领战 `344.5ms`）；
     - **10 种子同构群测总耗时**（完全相同的 `2,413` 步、`99/107` 战、`53/90` 结契、`37` 件遗物与 `10/10` 状态哈希）：由 `69b67c7` 的 `272,962ms` 降至本版的 **`241,933ms`**（净省 **`-31.0s` / `-11.37%`** 无效干等时间）。
   - 截屏实证（`campaign-run2-battle-ready.png`、`campaign-run2-boss-battle.png`）：底栏操作区在 `~825ms` / `~1208ms` 已满不透明解锁，玩家首动即执行并顺畅消隐「第 1 回合」横幅（`ExploreScene.ts:4503-4512`），全 18 局 **`0` 吞键、`0` 失步**。
2. **「藏器宝库」让构筑与风险抉择质变（R45 `?vault=1` 同种子对照实证）**：
   - 同一 `seed=42` 在标准模式下止步第 5 层精锐战（`16/17` 胜、`6` 件遗物、`gameover`）；开启 `--vault`（`?vault=1`）后，玩家主动启封 **3 座藏器宝库**（`seed42-normal-run1-vault.png` 清晰展示 `[1] 破印夺珍` 惊动直距 `9` / 步距上限 `13` / 敌意 `+8` vs `[2] 慎启偏匣` 零敌意权衡），遗物滚雪球至 **10 件**（含 Batch 5C-1 遗物 `古窑风箱` `relic_kiln_bellows`），一举改写战局达成 **`18/18` 全胜 5 层通关**！
3. **五层探索的视觉锚点与小地图彻底合拍（R45 五层主题小地图 + `mon-world` `3b808c3`）**：
   - `seed42-normal-run1-floor-2..5.png` 与 `campaign-run2-floor-2..5.png` 实屏确认：2F 残碑冷灰、3F 镇碑古铜、4F 蚀渊湿碧、5F 幽鸣暮紫的右上角小地图配色与主画面五层色轮完全对齐，已探房间印记与出生房门廊清晰无首回合贴脸拉怪。
4. **归灯据点整夜闭环真正打通且令人上头（Run 1 战败 → 据点换阵配灯+F5 → Run 2 局中 F5 → 5 层通关）**：
   - Run 1（`20261128`）4F 止步但点亮 `0/48 → 7/48 (+7)` 并解锁 `碑印兽 / 夜巡竹灯 / 井鸣兽`；进据点用 R45 原子 `onSwapStarter` 一键将 `[3] 烛烬兽` 换为 `碑印兽` 并装配 `夜巡竹灯`，刷新 F5 后归来摘要与出征配置 100% 保留；
   - Run 2（`20261129`）在 1F 探索第 6 步真实触发局中 F5 重载并验证 `.nc-save-pill` 回写 `savedAt` 推进与 `c626181` `preRunBaseline` 留存（`postReloadSaveRewritten = true`、`segmentHzDriftPct = 0%`）；随后在 1F 遭遇精锐 `enc_f1_elite_rust`（锈蚀兽+烛烬兽）时借 `夜巡竹灯`（撤退敌意增幅减半 `-50%`）战术撤退回血补遗物，再杀回将其反杀结契，最终一路平推 **5 层首领凯旋（`19/20` 战、`10/15` 结契、`10` 遗物、兽谱 `7/48 → 18/48 (+11)`、解锁 8 项据点新内容）**！

---

## 3. 全量实机质量看板（`5cee3dd` / `main @ 41c0e24`）

| 维度 | 统计范围 | 实测结果 | 门槛 / 结论 |
|---|---|---|---|
| **5 条命令总状态** | 全部 5 条命令（18 局） | **5/5 `ok = true`（退出码 `0`）** | **PASS** |
| **浏览器报错 / 警告** | 全部 18 局（含据点/结算阶段） | **`0` errors / `0` warnings** | **PASS** |
| **DOM ↔ 影子引擎一致** | 全部 18 局（含 2 次实机 F5） | **`0` desyncs** | **PASS** |
| **战中 `▲ 追击` 泄漏** | 全部 18 局（含 `--gpu`） | **`0 / 1,437` 检查点**（10 种子 `0/719` + `seed=42` 四局 `0/328` + 据点双局 `0/231` + 宝库 `0/77` + `--gpu` `0/82`） | **PASS** |
| **玩法主线程 LongTask** | 全部 18 局（含 `--gpu`） | **`0` 次**（`>50ms` LongTask 全程归零） | **PASS** |
| **60Hz 帧率稳定性** | 全部 17 局 60Hz（`--disable-gpu`） | 总计 **`29,848` 帧**：`>50ms = 0`，`>33.3ms = 17`（`0.057%`），`dropped(>1.5×Median) = 24` | **PASS** |
| **24Hz `--gpu` 抽测** | `seed=42` 硬件 GPU（`[LOW-HZ]`） | `1,196` 帧：`median = 41.7ms`，`max = 42.2ms`，`coldB1 = 42.0ms`，`steady = 42.1ms`，`>50ms = 0` | **PASS（不与 60Hz 混比）** |
| **全仓自动化门禁** | `5cee3dd` 推送前实跑 | `tsc` 0 错 / `vitest` **120 文件 `1,250/1,250` PASS** / `vite build` 405ms / `parity --strict` `587/587 + 7/7 ZERO-DIFF` | **PASS** |

---

## 4. 60Hz 走格手感、三模式确定性与 R45 进战耗时（`seed=42`，Command #2）

### 4.1 一层走格采样（`seed=42`，`software-60hz` / `60Hz`，3 种动效预设）

| 动效预设 | 安全直廊 | 单步走格（`1` 格） | 连按长走（`4` 格） | `zeroMove` / `snap` / `cacheRebuilds` |
|---|---|---|---|---|
| `normal` | `up` (`maxSafe=5`) | `mean 5.33 / max 5.71 px/帧` | `mean 5.65 / max 5.71 px/帧` | `0 / 0 / 0` |
| `os-reduced` | `up` (`maxSafe=5`) | `mean 5.33 / max 5.71 px/帧` | `mean 5.65 / max 5.71 px/帧` | `0 / 0 / 0` |
| `ui-reduced` | `up` (`maxSafe=5`) | `mean 5.33 / max 5.71 px/帧` | `mean 5.65 / max 5.71 px/帧` | `0 / 0 / 0` |

### 4.2 四局三模式确定性与 R45 进战耗时对比（`seed=42`，5 层，16 场普通战 + 1 场 3F 首领战）

- **状态与 DOM 确定性**：`normal-run1`、`normal-run2`、`os-reduced`、`ui-reduced`（及下文 `--gpu` 第 5 局）全部精确止步 5F 精锐战（`gameover`, `death=corrode_fume@5`, `372` 步, `16/17` 胜, `8/15` 结契, `6` 遗物），**5/5 逐位一致**：`finalStateHash = b9953c7d6aa099ffa506a305c8ae9cb2`，`browserDomDigest = b9dea95a`。
- **动效档位属性核验**：`normal`（`data-nc-motion="full"`、`osReduced=false`）、`os-reduced`（`data-nc-motion="full"`、`osReduced=true`、按钮 title 含 `减少动画` 确认仅降刺激不缩进场）、`ui-reduced`（`data-nc-motion="reduced"`）全部通过。

| 实机局 | 60Hz 总帧 / `p99` / `max` | `coldB1` / `steady` 战帧峰值 | 普通战解锁均时（16 战，HUD `≥0.99` / 预期解锁 / 预期总长） | 3F 首领战解锁（1 战，HUD `≥0.99` / 预期解锁 / 预期总长） | `LongTasks` |
|---|---|---|---|---|---|
| `normal-run1` | `2,270` / `16.8` / `33.3ms` | `16.8` / `16.8ms` | **`825.9ms`**（`763.3` / `820` / `1020ms`） | **`1208.3ms`**（`1128.1` / `1200` / `1560ms`） | `0` |
| `normal-run2` | `2,336` / `16.8` / `33.2ms` | `16.8` / `17.7ms` | **`824.8ms`**（`762.0` / `820` / `1020ms`） | **`1207.7ms`**（`1128.1` / `1200` / `1560ms`） | `0` |
| `os-reduced` | `2,240` / `16.8` / `33.4ms` | `16.8` / `17.3ms` | **`823.9ms`**（`761.4` / `820` / `1020ms`） | **`1211.5ms`**（`1133.2` / `1200` / `1560ms`） | `0` |
| `ui-reduced` | `1,668` / `16.8` / `16.8ms` | `16.7` / `16.8ms` | **`343.6ms`**（`314.3` / `340` / `840ms`） | **`344.5ms`**（`314.2` / `340` / `840ms`） | `0` |

> **口径说明**：`hudVisibleMs` 观测 `.nc-binding-bar` 清空内联 `style.opacity`（`src/ui/hud.ts:3062` `hudAlpha >= 0.99`，整数毫秒理论阈值 `764 / 1132 / 317ms`）；`entranceDurationMs` 追踪 R45 真实输入解锁时刻（`src/render/battleEntrance.ts:1123` `inputLocked = hudAlpha < 1`，理论 `820 / 1200 / 340ms`），而横幅总淡出 `BATTLE_ENTRANCE_MS.*Total` 仍为 `1020 / 1560 / 840ms`。试玩器在解锁后立即发送首条战中按键，直接实机验证了首动消隐首回合横幅且 `0` 吞键。

---

## 5. 硬件 GPU 合成抽测（`seed=42 --gpu`，Command #4）`[LOW-HZ / NON-COMPARABLE WITH 60Hz]`

> **严格隔离声明**：本节在 Headless Chrome 硬件合成路径（`gpuDisabled = false`，`rendererMode = "hardware-gpu"`）下实测刷新率为 **`24Hz`（`medianMs = 41.7ms`）**，环境元数据携带显式告警 `lowHzWarning = "gpuDisabled=false (hardware-gpu) measured 24Hz < 50Hz [LOW-HZ / NON-COMPARABLE WITH 60Hz]"`，**绝不与 60Hz 帧时间或进战毫秒数混比**。

- **确定性与完整性**：`ok = true`（退出码 `0`），走格采样 `PASS`（`24Hz`, `median=41.7ms`），5 层实战 **`finalStateHash = b9953c7d6aa099ffa506a305c8ae9cb2`**、**`browserDomDigest = b9dea95a`** 与 60Hz 四局逐位一致；`0` 报错、`0` 警告、`0` 失步、`0/82` 追击标泄漏、`0` LongTask。
- **帧率与进战明细（17 场战斗：16 场普通战 + 1 场 3F 镇守首领战 `ember_kiln`，Battle #17 为 5F 精锐战 `corrode_abyss + corrode_fume`）**：
  - 全程 `1,196` 帧：`median = 41.7ms`，`p95 = 42.0ms`，`p99 = 42.1ms`，**`maxFrameMs = 42.2ms`**，`>50ms = 0`，`dropped(>1.5×Median) = 0`，`maxExcessOverMedian = 0.5ms`。
  - **冷启动 Battle #1**（1F `seal_slip`，叠加 Phaser 120 帧启动冷却）：`dur = 2079.4ms`（`hud = 1914.2ms`），**`coldB1 = 42.0ms`**，`>50ms = 0`，`LongTasks = 0`；
  - **稳态 Battles #2–17**（含 3F 首领战 Battle #11 `dur = 1244.8ms` 与 5F 精锐战 Battle #17 `dur = 872.0ms`）：普通战稳定在 `870.7–872.7ms`，**`steady = 42.1ms`**，`>50ms = 0`，`LongTasks = 0`。
  - *注：上一版 `69b67c7` 在 `seed=42 --gpu` 中曾观测到 Battle #1（`125ms`）与 2F 第 3 战 Battle #5（`seal_jade`, `83.1ms`）两处超低帧阈值 `62.55ms` 的短尖峰；本版 `5cee3dd` 本次抽测全程平直 `<= 42.2ms`，但仍建议 `mon-ui` R46-C 按计划落地离屏纹理预热以消除跨机环境抖动。*

---

## 6. 10 种子 60Hz 群测基线（Command #5，`ok = true`）

- **汇总**：**`10/10` 全部 `0` 报错 / `0` 警告 / `0` 失步 / `0` LongTask / `0/719` 追击标泄漏**；通关 **`2/10`**（`seed=999, 2025`），抵达 5F **`4/10`**，平均到达 **`3.4` 层**，总步数 **`2,413`**，胜战 **`99/107`（`92.52%`）**，结契 **`53/90`（`58.89%`）**，遗物 **`37`** 件，总墙钟 **`241,933ms`**（较 `69b67c7` 同构群测 `272,962ms` 快 **`-31,029ms` / `-11.37%`**），总计 **`14,492` 帧**（`>50ms = 0`、`>33.3ms = 8`、`dropped = 10`）。

| Seed | 结局 | 最深层 | 败因@层 | 步数 | 胜/入战 | 结契 | 遗物 | 墙钟(ms) | 帧数 | `p99` / `max`(ms) | `coldB1` / `steady`(ms) | 哈希前 12 位 |
|---:|---|---:|---|---:|---|---|---:|---:|---:|---|---|---|
| `1` | `gameover` | 3 | `corrode@3` | 187 | `11/12` | `9/18` | 4 | 26,329 | 1,578 | `16.8 / 16.8` | `16.8 / 16.8` | `23836bde1c90` |
| `7` | `gameover` | 1 | `ember_candle@1` | 23 | `0/1` | `0/1` | 0 | 1,573 | 93 | `16.8 / 16.8` | `16.8 / 0` | `d20f67171a0b` |
| `13` | `gameover` | 5 | `corrode@5` | 362 | `15/16` | `8/9` | 6 | 34,396 | 2,062 | `16.8 / 16.8` | `16.8 / 16.8` | `7715f72acfff` |
| `42` | `gameover` | 5 | `corrode_fume@5` | 372 | `16/17` | `8/15` | 6 | 36,878 | 2,210 | `16.8 / 33.3` | `16.8 / 16.8` | `b9953c7d6aa0` |
| `101` | `gameover` | 2 | `ember_shrine@2` | 109 | `3/4` | `5/9` | 2 | 9,191 | 550 | `16.8 / 16.8` | `16.8 / 16.8` | `8bbfdf27fc1b` |
| `777` | `gameover` | 3 | `echo_torch@3` | 162 | `7/8` | `1/2` | 2 | 16,694 | 1,001 | `16.8 / 16.8` | `16.8 / 16.8` | `cd6d6cd0f1cc` |
| `999` | **`victory`** | 5 | — | 442 | `19/19` | `6/10` | 7 | 43,223 | 2,590 | `16.8 / 33.4` | `16.8 / 16.8` | `9da10d383cb1` |
| `2025` | **`victory`** | 5 | — | 480 | `17/17` | `12/18` | 6 | 44,492 | 2,665 | `16.8 / 33.4` | `16.8 / 16.8` | `80e037c589f9` |
| `2026` | `gameover` | 1 | `ember_candle@1` | 10 | `0/1` | `0/1` | 0 | 1,459 | 86 | `33.3 / 33.3` | `16.8 / 0` | `50ac8364989a` |
| `20261128` | `gameover` | 4 | `ember_brazier@4` | 266 | `11/12` | `4/7` | 4 | 27,698 | 1,657 | `16.8 / 33.4` | `16.8 / 16.8` | `d06620934b0b` |
| **合计** | **`2/10` 胜** | **均 `3.4`** | — | **2,413** | **`99/107` (`92.52%`)** | **`53/90` (`58.89%`)** | **37** | **241,933** | **14,492** | **`>50ms = 0`** | **`bMax = 16.8`** | **10/10 绿** |

> **1F 精锐 `enc_f1_elite_rust` 客观对照说明**：无开局遗物的 10 种子群测中，仍有 `2/10`（`seed=7, 2026`）在 1F 零遗物直面 `enc_f1_elite_rust`（`src/data/encounters.ts:65-74`，锈蚀兽+火行后排烛烬兽克制金行首发檐鸣兽）时 `0/1` 折戟，但同时必须控制机器人策略变量：在据点 Run 2（`seed=20261129`）装配 `夜巡竹灯` 并启用 1F 精锐战术撤退后，同遭遇从 `69b67c7` 的 `0/1` 翻车直接反转为 5 层凯旋（`19/20` 胜），说明该遭遇属于“无遗物硬刚极凶险、善用撤退/补给可化解”的高压设计，而非不可解死局。

---

## 7. 24 张单 SHA（`5cee3dd`）实机截屏画廊与逐张目视核验

全部 24 张截屏（`14` 张 `campaign-*.png` + `10` 张 `seed42-normal-run1-*.png`）与磁盘 `tools/playtest/screens/` 1:1 严格对应，无遗漏、无多余、无跨 SHA 混用。

### 7.1 归灯据点整夜双局闭环（Command #1，`campaign-*.png`，共 14 张，`ok = true`）

- **Run 1（`20261128`）**：4F 止步（`11/12` 胜、`4/7` 结契、`4` 遗物、`p99=16.8 / max=33.3ms`），普通战均时 `826.2ms`、3F 首领 `1210.3ms`，解锁 `碑印兽 / 夜巡竹灯 / 井鸣兽`。
- **归灯据点（`[B]` 进入 → 原子 3/3 Quick-Swap `ember_candle → seal_stele` + 装配 `relic_night_lantern` → F5 重载）**：`passed = true`、`harvestSummaryPreservedAcrossF5 = true`（前后严格一致：`上局归来（夜行止步）：第 4/5 层 · 胜 11 战 · 遗物 4 件 · 兽谱 0 → 7/48 · 共鸣 +1.5%`）、未解锁难度芯片校验通过（`未解锁 · 灰烬深夜：兽谱累计入谱 12 种夜兽（7/12）`）。
- **Run 2（`20261129`）**：`explore_checkpoint` 第 6 步实机局中 F5（`savedHash === expectedHash === e9e697205f2e807e6a7cdbc3bd66ab5a`、`preReloadBaselinePresent = true`、点击 `.nc-save-pill` 后 `postReloadSaveRewritten = true`、`postReloadBaselinePresent = true`、`preRunUnboundStarterIds = ["seal_stele"]`、跨 F5 `segmentHzDriftPct = 0%`，`preReload 27 帧 @ 60Hz` / `postReload 2,700 帧 @ 60Hz`）；随后 **5 层凯旋通关**（`441` 步、`19/20` 胜含 1 次战术撤退、`10/15` 结契、`10` 遗物、普通战均时 `825.9ms`、首领战 2 场均时 `1209.3ms`、`p99=16.8 / max=33.4ms`、`bMax=16.8ms`），结算解锁 8 项据点新内容（含 `锈蚀兽 / 朱印兽 / 朱砂契绳 / 灰烬深夜 / 渊夜试炼 / 青铜镇尺 / 渊蚀兽 / 篆印兽`）。

| # | 截屏 | 阶段与目视核验结论 |
|---:|---|---|
| 1 | ![campaign-run1-settlement](../tools/playtest/screens/campaign-run1-settlement.png) | **Run 1 结算**：`止步第 4/5 层 · 败于「炉烬兽」`；右上 `共鸣 +1.5% (+1.5%)` / `兽谱 0/48 → 7/48 (+7)` 与中栏 `+7 种（含首发首次入谱 3 种）` 算术一致；金框播报 3 项解锁。 |
| 2 | ![campaign-basecamp-initial](../tools/playtest/screens/campaign-basecamp-initial.png) | **归灯据点初进**：720p 左栏族名无折行、默认 1 行难度说明完整；顶部摘要 `遗物 4 件 · 兽谱 0 → 7/48 · 共鸣 +1.5%`、`夜巡竹灯 开局遗物 (普通·行夜探路)`，满编卡清晰提示 `点击替换 [3] 烛烬兽`。 |
| 3 | ![campaign-basecamp-configured](../tools/playtest/screens/campaign-basecamp-configured.png) | **据点整备后**：原子 Quick-Swap 已将 `[3]` 换为 `碑印兽`，已选 `夜巡竹灯`；同时实屏记录 §8 的 P2 观察（同时选难度+遗物时左下第 2 行遗物说明末尾截断为 `…`）。 |
| 4 | ![campaign-basecamp-after-f5](../tools/playtest/screens/campaign-basecamp-after-f5.png) | **据点 F5 重载后**：刷新前后归来摘要、`碑印兽` 阵容与 `夜巡竹灯` 选中态像素级一致，`run.v1` 保持为空。 |
| 5 | ![campaign-run2-explore-start](../tools/playtest/screens/campaign-run2-explore-start.png) | **Run 2 开局（1F `20261129`）**：首发 `碑印兽`（`106/106 +22盾`）入谱推动顶部 `兽谱 (8/48) 17% [C]`，右下 `遗物栏 1 件：夜巡竹灯`，出生房无贴脸遇敌。 |
| 6 | ![campaign-run2-battle-ready](../tools/playtest/screens/campaign-run2-battle-ready.png) | **Run 2 首战 R45 秒解锁**：本战（Battle #1）于 `827.2ms` 解锁瞬间底栏已满不透明可操作，画面中央「第 1 回合 · 淤蚀兽」横幅平滑留驻待首动消隐；后排 `泉烬兽` 清晰标注 `[J] 越排满伤`。 |
| 7 | ![campaign-run2-shrine](../tools/playtest/screens/campaign-run2-shrine.png) | **Run 2 古坛择遗**：`止息玉符`（结契遗物）/ `枯藤祭杖`（战斗遗物）/ `镇岳铜鼎`（战斗遗物）增益与代价双栏整洁无裁切。 |
| 8 | ![campaign-run2-floor-2](../tools/playtest/screens/campaign-run2-floor-2.png) | **Run 2 第 2 层 `残碑回廊`**：冷灰石灰碑岩主画面与 R45 同主题冷灰小地图严丝合缝，左下 `[1]/[2]` 濒危红标 `危` 清晰醒目。 |
| 9 | ![campaign-run2-floor-3](../tools/playtest/screens/campaign-run2-floor-3.png) | **Run 2 第 3 层 `镇碑古庭`**：暖古铜篆院主画面与暖琥珀主题小地图一致，右下 5 件遗物单排整齐。 |
| 10 | ![campaign-run2-boss-battle](../tools/playtest/screens/campaign-run2-boss-battle.png) | **Run 2 第 3 层镇守首领战（`渊蚀兽`）**：本战（Battle #12）于 `1211.8ms` 秒解锁瞬间，「镇守遭遇 · 第 1 回合」横幅居中不遮挡底栏与右侧破盾教学卡；后排 `锈蚀兽 后60%` 标示清晰。 |
| 11 | ![campaign-run2-floor-4](../tools/playtest/screens/campaign-run2-floor-4.png) | **Run 2 第 4 层 `蚀渊暗渠`**：湿碧玉石阶、三杠铁栅与碧绿主题小地图高度辨识，已收编 `渊蚀兽` 入队。 |
| 12 | ![campaign-run2-floor-5](../tools/playtest/screens/campaign-run2-floor-5.png) | **Run 2 第 5 层 `幽鸣钟廊`**：暮紫同心钟纹地砖、暮紫暗角与暮紫主题小地图合一；遗物栏 9 件（含 `夜巡竹灯` / `幽影罗盘` / `夜渡油灯`）双排不溢。 |
| 13 | ![campaign-run2-final](../tools/playtest/screens/campaign-run2-final.png) | **Run 2 终局瞬时抓拍**：通关后 60ms 抓拍（金框叮动画起播前），用于对照下方 `campaign-run2-settlement.png` 的解锁框完播态。 |
| 14 | ![campaign-run2-settlement](../tools/playtest/screens/campaign-run2-settlement.png) | **Run 2 5 层凯旋结算（局中 F5 后实屏闭环）**：`夜墟深坛已净 · 踏破第 5 层`、`共鸣 +3.8% (+2.3%)`、`兽谱 7/48 → 18/48 (+11)` 算术严密；金框实线叮亮播报 `✦ 解锁据点新内容：锈蚀兽、朱印兽、朱砂契绳 等 8 项`。 |

### 7.2 `seed=42 --vault`（`?vault=1` 藏器宝库全 5 层通关，Command #3，`seed42-normal-run1-*.png`，共 10 张，`ok = true`）

- **全流程实绩**：`seed=42` 开启 `?vault=1` 后，走格采样 `PASS`，全程 `390` 步、**`18/18` 全胜**、`11/16` 结契、启封 **3 座藏器宝库**、收集 **10 件遗物**（含 Batch 5C-1 `古窑风箱` `relic_kiln_bellows`），达成 **5 层通关**（`hash = ed4be93b6acafc96198fc7b5b6586058`、`2,546` 帧、`p99 = 16.8 / max = 33.4ms`、`coldB1 = 16.8 / steady = 16.8ms`、普通战均时 `822.6ms`、首领战 2 场均时 `1207.4ms`）。

| # | 截屏 | 阶段与目视核验结论 |
|---:|---|---|
| 15 | ![seed42-explore-start](../tools/playtest/screens/seed42-normal-run1-explore-start.png) | **1F `残灯外庭` 开局**：小地图图例新增 `宝库` 图标，`初入夜墟 · 1/2` 引导条与深靛方砖层次分明。 |
| 16 | ![seed42-battle-ready](../tools/playtest/screens/seed42-normal-run1-battle-ready.png) | **1F 首战 R45 秒解锁**：`首战指引 · 2/2` 与 `[J] 越排满伤`（`埙鸣兽`）清晰可读，无追击标泄漏。 |
| 17 | ![seed42-shrine](../tools/playtest/screens/seed42-normal-run1-shrine.png) | **古坛择遗**：`晨露陶杯` 已切为 R45 **`行夜遗物`** 标签（清除旧称 `地牢遗物`），与 `焦炭火斗` / `朱砂印匣` 三卡对称。 |
| 18 | ![seed42-vault](../tools/playtest/screens/seed42-normal-run1-vault.png) | **R45 `第 1 层 · 藏器宝库` 实屏**：清晰展示 `本层敌意 5 · 惊动直距 9（步距上限 13）· 附近可惊动非首领异兽 0 只` 及 `[1] 破印夺珍` / `[2] 慎启偏匣` / `[0]/[S]/[Esc]`；同时记录左上背景提示条 `[0]/[S]/[…` 略截断（见 §8）。 |
| 19 | ![seed42-floor-2](../tools/playtest/screens/seed42-normal-run1-floor-2.png) | **2F `残碑回廊`**：冷灰小地图与 3 件遗物（`朱砂印匣 / 涸血瓷盏 / 青铜漏壶`）。 |
| 20 | ![seed42-floor-3](../tools/playtest/screens/seed42-normal-run1-floor-3.png) | **3F `镇碑古庭`**：暖古铜主题小地图与 5 件遗物（含 Batch 5C-1 **`古窑风箱`** `relic_kiln_bellows`）。 |
| 21 | ![seed42-boss-battle](../tools/playtest/screens/seed42-normal-run1-boss-battle.png) | **3F 镇守首领战（`渊蚀兽`）**：1207ms 解锁瞬间，8 件遗物整齐排列，破盾提示与后排 `锈蚀兽 后60%` 无重叠。 |
| 22 | ![seed42-floor-4](../tools/playtest/screens/seed42-normal-run1-floor-4.png) | **4F `蚀渊暗渠`**：碧绿主题小地图、湿碧暗渠地砖与铁栅层次分明。 |
| 23 | ![seed42-floor-5](../tools/playtest/screens/seed42-normal-run1-floor-5.png) | **5F `幽鸣钟廊`**：暮紫主题小地图与 9 件遗物双排稳态呈现。 |
| 24 | ![seed42-final](../tools/playtest/screens/seed42-normal-run1-final.png) | **5F 宝库模式凯旋结算**：`行走 390 步 · 胜 18 战 · 结契 11/16 · 遗物 10 件`、`共鸣 +2.9% (+2.9%)`、`兽谱 0/48 → 14/48 (+14)`，解锁 9 项据点内容。 |

---

## 8. 已实机闭环缺陷与现存 P2 优化观察

### 8.1 已在本版（`41c0e24` / `5cee3dd`）实机复验闭环的历史缺陷
- **`mon-core` `c626181`（结算页右上 `codexDelta` 算术矛盾 + 局中 F5 `baselineHash`）**：实屏与存储双重闭环（Run 1 `0/48→7/48 (+7)`、Run 2 局中 F5 `.nc-save-pill` 回写后 `7/48→18/48 (+11)`、宝库通关 `0/48→14/48 (+14)` 全部严丝合缝）。
- **`mon-ui` R45 `c20319c`（进战秒解锁 / 原子 `onSwapStarter` / 藏器宝库 / 五层主题小地图 / `行夜遗物`）**：全部实机闭环（普通战 `1027→825ms`、首领战 `1560→1208ms`、精简 `842→344ms`；3/3 满编一键原子换阵生效；3 座宝库与 5 层主题小地图实屏无错位）。
- **`mon-world` `3b808c3`（出生房门廊安全 / 4F 蚀潮阶梯 / 已探房间印记对比度）**：实机五层探索零首回合门口贴脸拉怪，已探印记与主题地砖对比度清晰。

### 8.2 现存 P2 体验观察（附精确文件与截屏证据，供后续迭代）
1. **`[P2]` → `mon-ui`（720p 据点同时选难度 + 开局遗物时，左下说明栏第 2 行截断隐藏撤退机制与代价）**：
   - **实屏证据**：`tools/playtest/screens/campaign-basecamp-configured.png` 与 `campaign-basecamp-after-f5.png` 左下 `.nc-basecamp-loadout-detail` 显示 `· 夜巡竹灯（增益：探索视野 +1，且战斗中撤退引起的本层…`，裁掉了 `敌意增幅减半（-50%，仅增 5 点敌意）` 与代价 `一旦开战敌方初始敌意 +5`（`src/data/relics.ts:97-98`）。建议给该容器允许 3 行展示或对开局遗物提供精简一句摘要。
2. **`[P2]` → `mon-ui`（藏器宝库弹窗开启时，左上角背景操作提示条末尾 `[Esc]` 截断）**：
   - **实屏证据**：`tools/playtest/screens/seed42-normal-run1-vault.png` 左上条显示 `◆ 藏器宝库已启 · [1] 破印夺珍 / [2] 慎启偏匣 / [0]/[S]/[…`，裁掉了 `Esc]`。可将背景提示条缩短为 `◆ 藏器宝库已启 · [1]夺珍 / [2]偏匣 / [Esc]暂离`。
3. **`[P2]` → `mon-ui` / `mon-core`（跨局首发共鸣体感说明，体验打磨项）**：
   - 玩家在据点看到 `下局全员 +1.5%` 后进入 Run 2（`rollStarterAffixes: true`，`src/sim/types.ts:466`），若某只首发随机到负血量词条（例如 `◆夜行` `-3` 气血，`src/data/affixes.ts:5-10`），单局开局气血可能略低于据点卡片的基础数值（如 10 种子中 `seed=7` `檐鸣兽` 基础 `78` 开局为 `69/69`）。建议在出征面板或首战前简短提示“出征时随机赋词条，共鸣按基础值加成”，减少新手误解。
4. **`[P2]` → `mon-content`（1F 无遗物遭遇 `enc_f1_elite_rust` 前期波动观察）**：
   - 见 §6 客观对照：10 种子无遗物群测下 `seed=7` 与 `seed=2026` 仍在 1F 第 1 战折戟（`0/1`），而装配 `夜巡竹灯` 后可通过战术撤退化解并通关（Run 2 `19/20` 胜）。可结合 `tools/balance/sim.ts` 大样本观察是否需要为无开局遗物的新手 1F 首战提供更平滑的撤退引导。
