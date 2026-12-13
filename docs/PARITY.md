# 夜谱（Nightcodex）引擎 vs 模拟器逐帧锁步对齐基础设施（`docs/PARITY.md`）

> 适用对象：**全体研发成员（`mon-core` / `mon-content` / `mon-ui`）**。  
> 核心目标：在每次大幅改动战斗、地牢、状态、结契或 AI 引擎后，用**一条命令**对同一随机种子、同一操作序列逐帧比对状态哈希，立刻输出「**第几帧、哪个字段、实机是什么、模拟器是什么**」，确保所有数值与难度曲线永远建立在零漂移的真实引擎之上。

---

## 一、一键复现全部数字（交接速查）

> 任何接手项目的成员，只需在仓库根目录直接复制以下单条命令即可复现本文档与 `docs/BALANCE.md` 中的**每一项数字、曲线与哈希**（零额外依赖，内置零警告 Node 26 `registerHooks` 加载器 `tools/balance/ts-loader.mjs`）：

| 验证目标 | 一键命令 | 耗时 | 预期输出 / 作用 |
|---|---|---|---|
| **全仓回归门禁** | `npm run typecheck && npm test` | ~150s | TS 0 错 + 全仓回归全绿（含 `sim-parity`、`content-pack`、`relics`、`balance-sim`、`r21-encounter-reachability`、`m3-*`、`r6`–`r47` 全部回归） |
| **内容库静态校验** | `node --import ./tools/balance/ts-loader.mjs tools/balance/validate.ts` | <0.2s | 校验 84 兽 / 180 技 / 120 遗物 / 96 词条 / 168 遭遇（0 错 0 警） |
| **逐帧锁步对齐检查** | `npm run parity`（或 `--strict`） | ~0.9s | 单模拟器逐帧锁步（`531/531` `e22cb6521ba0d0e0`）+ **口径 B 真 `7/7 ZERO-DIFF` (`253a4a01b3122e4e`，全部 6/6 支柱 `ALIGNED`，`--strict` 退出码 `0`)** |
| **实机引擎 200 局快测** | `node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=200` | ~1.5s | 真实 `src/sim` 口径 B + Batch 8B v2 + Ship#5 + Batch 8A-Part1 + Ship#7 Batch 8C & R49–R88 / Track B 收口（84 兽 / 180 技 / 120 遗物 / 96 词条 / 168 遭遇，默认种子 `e60e3df2`：通关 `0.5% [1/200]`、均层 `2.66`、**`0` 超时**、**`77/84` 兽实遇** & `119/120` 遗物实拾；`N=1000` `2c88dbfd` 通关 `0.1% [1/1000]`、**`82/84` 夜兽实遇（含 `24/24` Batch 7A+8B）** & **`120/120` 遗物全实拾**） |
| **实机引擎 2,000 局全测** | `node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=2000` | ~7.5s | 真无损 M2-E 大样本实机压测（详见 `docs/BALANCE.md` §11.4–§11.66） |
| **独立模拟器口径 B 基准** | `node --import ./tools/balance/ts-loader.mjs tools/balance/sim.ts --runs=2000 --seed=10001` | ~0.3s | Batch 8B v2 + Ship#5 + Batch 8A-Part1 + Ship#7 Batch 8C & R49–R88 / Track B 收口 84 兽 / 180 技 / 120 遗物 / 96 词条 / 168 遭遇规范口径 B（`3a4b9074ec2f8740`：F1–3 `29.9%` / 通关 `20.1%`；样本外 `50001` `bd7fa4582af08936`：F1–3 `28.9%` / 通关 `20.8%`；`N=4000` `d5415a37fa175b33`：F1–3 `30.1%` / 通关 `19.6%`；样本外 `N=4000` `50001` `edb418f9d2f77293`：F1–3 `28.8%` / 通关 `20.2%`；`N=8000` `7a850a124651a284` **`0` `[dominant_species]`、`0` 遗物告警 & `0` Batch 8B 告警**，仅 8 条 `[weak_species]`：`seal_stele` / `echo_eave` / `ember_candle` / `seal_lacquer` / `ember_chain` / `seal_nail` / `echo_flint` / `seal_wax`，详见 `docs/BALANCE.md` §11.66） |

### 1.1 `parity-check.ts` 常用开发者参数

```bash
npm run parity
# 等价于：node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts
```

| 参数 | 作用 | 典型场景 |
|---|---|---|
| *(无参数)* | 输出**单模拟器锁步结论 + 导演 4 大支柱对齐看板 + 全场景首个分叉点总表**（`第几帧 / 哪个字段 / 实机 / 模拟器`） | 每次引擎大改后日常验收（约 0.8s） |
| `--all-diffs` | 展开每个场景首个分叉帧的**全部差异字段**（关闭默认 8 行折叠） | 引擎新增字段或发生回归时一次看清全部差异字段 |
| `--only-diverged` | 在总表中隐藏已达到 `无分叉` 的场景，仅显示仍有分叉的场景 | 聚焦剩余未清零分叉 |
| `--scenario=<id>` | 仅跑指定 1 个或多个场景（逗号分隔），搭配 `--skip-live` 耗时 **`< 30ms`** | 正在修单一机制（如速度先手、双敌）时秒级循环调试 |
| `--skip-live` | 跳过 Part 1（5 层全流程回放），仅跑 Part 2 战斗锁步场景 | 快速迭代战斗公式/状态/AI |
| `--verbose` | 输出全部 7 个场景的**完整逐帧明细表**（含 Frame 0 与后续 Frame 2 差异） | 深入排查多回合累计偏差 |
| `--json` | 输出机器可读 JSON（`{ liveReport, legacyReport, pillars }`） | 脚本解析或自动化归档 |
| `--strict` | 只要单模拟器锁步失败 **或** 存在任意场景分叉，以退出码 `1` 退出 | M2-D 终局对齐后接入 CI 门禁 |
| `--seeds=10001,10002,10003` / `--max-floors=5` | 自定义 Part 1 全流程锁步回放的种子与层数 | 扩展大样本确定性压测 |
| `-h`, `--help` | 打印完整参数与可用场景清单（传入未知参数返回退出码 `2`） | 快速查阅 |

### 1.2 `live-sim-bench.ts` 常用开发者参数

```bash
node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=2000
```

| 参数 | 默认值 | 作用 | 示例 |
|---|---|---|---|
| `--runs=<N>` | `200` | 顺序运行 `N` 个种子并输出逐层死亡率与 FNV-1a `reportHash` | `--runs=2000` |
| `--seed=<N>` | `10001` | 起始种子（生成 `seed .. seed+N-1`；换 `50001` 可测样本外泛化） | `--seed=50001 --runs=1000` |
| `--max-floors=<N>` | `5` | 模拟最大地牢层数 | `--max-floors=5` |
| `--max-steps=<N>` | `1200` | 单局最大步数熔断阈值（正常应恒为 `0` 超时） | `--max-steps=1200` |
| `--starters=<a,b,c>` | `echo_eave,corrode_moss,ember_candle` | 指定 1~3 只首发夜兽 ID 测特定编队曲线 | `--starters=corrode_moss,seal_script,echo_chime` |
| `--json` | *(关闭)* | 输出纯净 JSON（不含耗时尾巴），便于 CI 对比 `reportHash` | `--runs=200 --json` |
| `-h`, `--help` | — | 打印完整用法（传入未知参数返回退出码 `2`） | `--help` |

**开发循环示例**：

```bash
# 1) 秒级验证速度先手（<30ms）
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --scenario=normalized_spd_initiative --skip-live

# 2) 改动合并前跑全量逐帧比对 + 实机 200 局快测
npm run parity
node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=200

# 3) M2-D 终局零分叉验收 + 2000 局实机终审
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --strict
node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=2000
```

---

## 二、怎么看输出（两大部分）

### Part 1：单模拟器零分叉锁步（`tools/balance/live-sim-bench.ts` ↔ `src/sim/index.ts`）
- 对同一随机种子（默认 `10001` / `10002` / `10003`，完整 5 层局）与完全相同的录制 `Input[]` 操作序列，逐帧核对 128-bit `stateHash`，并在每局中段强制插入 `JSON.parse(JSON.stringify(state))` 存档反序列化边界。
- **硬红线**：任何改动若导致 Part 1 出现哪怕 1 帧 `stateHash` 分叉，CLI 默认即以退出码 `1` 失败，且 `npm test` 中的 `tests/sim-parity.test.ts` 会直接阻断合入。

### Part 2：独立模拟器（`tools/balance/sim.ts`）↔ 真实引擎（`src/sim/index.ts`）逐帧比对
- 对同一随机种子、同一编队、同一敌兽、同一动作序列，双方投影至同一套规范战斗快照（`CanonicalBattleFrame`）并计算 FNV-1a 帧哈希，自动定位 **First Divergence Frame** 并列出逐字段对比：
  - **场景**：7 组正交场景（1 组原始入战 + 6 组第 0 帧状态归零对齐的单机制场景）
  - **第几帧**：首个哈希分叉的帧号（`Frame 0` 表示入战初始化即分叉，`Frame 1+` 表示对应动作结算后分叉，`无分叉` 表示全帧逐位一致）
  - **哪个字段**：发生差异的具体规范字段（如 `enemies.length`、`enemies[0].hp`、`party[0].shield`、`party[0].charge`、`pactChanceBp`）
  - **实机 (`src/sim`)** vs **模拟器 (`sim.ts`)**：两边在首个分叉帧的精确数值/状态

---

## 三、导演拍板 4 大对齐支柱与 7 组测试场景映射

依据 2026-11-29 08:25 导演拍板，**真实引擎按内容组战斗模型对齐**（对齐至零分叉前冻结一切难度微调与内容扩量）。看板自动追踪每一支柱的实时状态（`OPEN` → `ALIGNED`）：

| 对齐支柱 | 对应场景 ID | 验证目标 | 当前基线状态（导演 21:18 拍板口径 B 正式收口，**真 `7/7 ZERO-DIFF --strict` 退出码 `0`**） |
|---|---|---|---|
| **单模拟器锁步** | Part 1 (`10001..10003`) | 5 层整局 `Input[]` 回放 + 中段 JSON 存档逐帧 `stateHash` 一致 | **`ALIGNED`**（`526/526` 帧一致，`20d8b34ef4c14b54`） |
| **主动技费用门禁（M2-B）** | `normalized_charge_gated_skill` | `charge: 2` 在 `charge=1` 时双方同以 `insufficient_charge` 拒放且不耗回合 | **`ALIGNED`**（Frame 0 + Frame 1 全帧 0 分叉） |
| **支柱 1：双敌前后排同场** | `raw_encounter_entry` | 第 0 帧入战与第 1 帧双敌结算：`hp_pct` 纯整数 `floor` 与口径 B 显式叠弱（上限 5、无免费克制/破盾虚弱）全局对齐实机 | **`ALIGNED`！（Frame 0 + Frame 1 全帧 0 分叉，`suite=253a4a01b3122e4e`）** |
| **支柱 2：族系状态 DoT 与复合效果** | `normalized_basic_attack`、`normalized_hp_pct_finisher`、`normalized_pact_and_enrage` | 整数双曲线 `defFactor`、`corrode` 回合末侵蚀/削甲、`ember_sear` 次级 `+14` 自盾、`uni_moss_dew` `calm_hostility -10`、结契入队与战后恢复 | **`ALIGNED`！（全部 3/3 场景含 Frame 2 战后结契入队、清状态与 10% 回复 100% 全帧 0 分叉！）** |
| **支柱 3：敌方全技能 AI 与被动** | `normalized_hp_pct_finisher`、`normalized_switch_and_sweep` | 敌方全技能 AI、`on_enter`/`on_hit`/`on_turn_end`/`on_break` 4 类被动、`rowTarget` 路由 | **`ALIGNED`！（`hp_pct_finisher` + `switch_and_sweep` 全帧 0 分叉）** |
| **支柱 4：速度先手（SPD）** | `normalized_spd_initiative` | 慢速我方（`seal_stele` `SPD=8`，施放 `seal_bulwark`）vs 快速敌方（`corrode_thorn` `SPD=14`），非交换性验证高速方先破盾伤血 | **`ALIGNED`！（全帧 0 分叉）** |

---

## 四、核心组每次引擎大改的推荐验收流

1. **改完战斗/状态/AI/遭遇后**：先跑单场景秒测（`--scenario=<对应ID> --skip-live`），确认目标字段分叉消失。
2. **提交前全量复核**：
   ```bash
   npm run typecheck
   npx vitest run --maxWorkers=2
   node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts
   ```
3. **当看板全部 4 大支柱翻为 `ALIGNED`（`7/7 ZERO-DIFF`、`--strict` 退出码 0）**：
   - 在 `SYNC.md` 通知内容组；
   - 内容组立刻用零分叉单模拟器 `tools/balance/live-sim-bench.ts --runs=200`（及 2,000 局大样本）执行终审确认并封板 `docs/BALANCE.md`。

---

## 五、导演拍板口径 B 正式收口：达成真 `7/7 ZERO-DIFF --strict`（退出码 `0`）

依据 2026-11-29 21:18 导演最终拍板（**正式切至口径 B：取消通用五行克制 `+1` 与破盾 `+2` 免费虚弱，完整保留所有显式叠弱技、`on_break` 被动、叠弱/破盾遗物与词条，上限仍 5 层**），核心组已于 `0e97a38` 落地 `src/sim/battle/effects.ts` 与 `combat.ts` 规则切换，我方已同步将 `tools/balance/{sim,parity-check,live-sim-bench}.ts` 与 `tests/balance-sim.test.ts` 收口至唯一规范口径 B（彻底移除旧实验开关）：

1. **`hp_pct` 纯整数 `floor` 口径（`computeIntegerHpPctCost`）**：`isSkillAffordable` 与 `executeSkill` 统一使用纯整数 `Math.max(1, Math.floor((maxHp * baseHpCostBp) / 10000))` 及 `[-7500, 10000]` 遗物血耗钳制，完全镜像 `docs/API.md:246` 与 `src/sim/battle/relics.ts:1240-1250`（`enemies[1].hp` `21 === 21`）。
2. **规范口径 B 显式叠弱与 5 层上限（`MAX_WEAKNESS_STACKS = 5`）**：`applyDamageHit` 不再附赠通用克制 `+1` / 破盾 `+2` 免费虚弱，仅结算显式技能/被动/词条与玩家破盾遗物 `weaknessOnBreak`（与 `src/sim/battle/effects.ts:552-584` 及 `docs/API.md:128-131` 逐位一致，`enemies[1].weakness` `0 === 0`）；`live-sim-bench.ts` 同步剔除旧免费虚弱误判，仅计入技能显式叠弱与已持有 `on_break` 破盾遗物。

- **最终锁步验收（Batch 8B v2 + Ship#5 + Batch 8A-Part1 + Ship#7 Batch 8C & R49–R88 / P0-1 + P0-2 + Track B 收口，叠合 `a6116dc + 423f833 + cde73e3` 与 `github/main @ 417c6bcd`，84 兽 / 180 技 / 120 遗物 / 96 词条 / 168 遭遇 + 36 据点解锁）**：`node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --strict` 以**退出码 `0`** 通过——**Part 1 `531/531` PASS（`e22cb6521ba0d0e0`）+ Part 2 `7/7 ZERO-DIFF`（`253a4a01b3122e4e`），全部 6/6 支柱 `ALIGNED`**！
- **规范口径 B 基准（Batch 8B v2 + Ship#5 + Batch 8A-Part1 + Ship#7 Batch 8C & R49–R88 / P0-1 + P0-2 + Track B 收口，84 兽 / 180 技 / 120 遗物 / 96 词条 / 168 遭遇）**：`sim.ts --runs=2000 --seed=10001`（`3a4b9074ec2f8740`）F1–3 **`29.9%`** / 5 层通关 **`20.1%`** / 均层 `4.30` / 均回合 `5.58`；样本外 `50001`（`bd7fa4582af08936`）F1–3 **`28.9%`** / 通关 **`20.8%`**；联合 `N=4000`（`d5415a37fa175b33`）F1–3 **`30.1%`** / 通关 **`19.6%`**；样本外 `N=4000 50001`（`edb418f9d2f77293`）F1–3 **`28.8%`** / 通关 **`20.2%`**；大样本 `N=8000`（`7a850a124651a284`）**`0` `[dominant_species]` / `0` 遗物告警 / `0` Batch 8B 告警**（8 条 `[weak_species]`：`seal_stele` / `echo_eave` / `ember_candle` / `seal_lacquer` / `ember_chain` / `seal_nail` / `echo_flint` / `seal_wax`），全量 Balance Flags 如实披露见 `docs/BALANCE.md` §11.66。
- **实机 `live-sim-bench.ts` 验收（Batch 8B v2 + Ship#5 + Batch 8A-Part1 + Ship#7 Batch 8C & R49–R88 / P0-1 + P0-2 + Track B 收口，默认种子口径 B，如实披露）**：`N=200`（`e60e3df2`，默认首发 `檐鸣+苔蚀+烛烬`）通关 **`0.5%`**（1/200，均层 `2.66` / **`0` 超时** / **`77/84` 夜兽实遇 & `119/120` 遗物实拾**；`N=1000` `2c88dbfd` 通关 `0.1% [1/1000]`、均层 `2.72`、**`82/84` 夜兽实遇（含 `24/24` Batch 7A+8B）** & **`120/120` 遗物全实拾**）。
- **已知轻量近似边界透明披露（`R61-R2` / `R62` / `R63` / `R64` / `R67` / `R68`）**：① 实机 `src/sim/battle/hostilityRelief.ts` 会将开场/安抚导致的负向敌意溢出减免（低于 `0` 部分）转存至 `hostilityReliefByUid` 缓冲，以抵消后续结契失败激怒（`+15`），而 `tools/balance/sim.ts`（`L230-L233, L665, L1609`）为保持既有压测基线零漂移仅在 `0` 处截断，因此在 `baseHostility < |delta|` 时会系统性略低估负向降敌意遗物（如 `relic_soothe_chime -48` / `relic_blunt_chisel -24`）的实机收益；② 实机 `src/sim/battle/relics.ts:42,766` 将撤退敌意增幅钳制在 `[-10000, +10000]`（撤退敌意 `0–20` 点），而 `tools/balance/sim.ts:2123,2126` 对 `evadeCostBp` 钳制在 `[0, 2500]`（最高 `25` 点，多件高惩罚叠加时偏严，为守既有压测基线暂不改值）；③ 实机 `applyRelicPickupMaxHpMod`（`src/sim/battle/relics.ts:1278-1305`，单件钳制 `[-50%, +100%]`）在 `max_hp_mult > 1` 时按新增上限差值直补当前血量、`< 1` 时仅向上限夹紧不削已伤血量且下限 `1`，而 `tools/balance/sim.ts:2102-2111` 按比例缩放当前血量且上限保底 `20`；④ `damage_mult` / `incoming_damage_mult`：实机 `src/sim/battle/relics.ts:31-32,636-638,762,871-877,979-982` 按万分比加总并硬钳制在 `[2500, 30000]`（`-75%–+200%` / `×0.25–×3.00`），而 `tools/balance/sim.ts:430,481-505,1167-1174` 为守既有基线采用乘算无上限（`mult *=`）；另 `self_hp_cost_mult` 在实机（`relics.ts:41,765,892,987,1206`）按万分比加总并钳制 `[-7500, +10000]`（有效 `[2500, 20000]` / `-75%–+100%` / `×0.25–×2.00`），而 `sim.ts:454,945` 为乘算叠加后同样钳制于 `[2500, 20000]`；⑤ `rewardRelicChoices`：实机 `src/sim/index.ts:1088-1095` 仅在精英（2 选）与非终层首领（3 选）战后发放遗物、普通战不掉遗物（普通层遗物由神龛/秘室供给，`src/data/content-pack.ts` 不映射 `rewardRelicChoices`），而 `tools/balance/sim.ts:2519-2520` 在 F1–F3 普通遭遇按 `rewardRelicChoices` 发放遗物；⑥ `heal_between_floors`：实机 `src/sim/index.ts:3962-3963` 存活基础 `20%` 钳制 `[0%, 70%]` 且倒地复苏独立按基础 `25%` 钳制 `[5%, 75%]`，而 `tools/balance/sim.ts:2528-2535` 仅对存活夜兽按基础 `22%` 钳制 `[0%, 65%]` 回血（不复苏倒地）；⑦ `bond_rate_bonus`、`start_charge` 与 `sameClanCount`：实机 `bond_rate_bonus`（含在场 `bond` 词条 `+5%`）先共用 `±50%` 钳制再套 `[5%, 95%]`（`sim.ts:192,442` 无 `±50%` 中间钳制）；实机 `start_charge` 在跨战继承充能基础上叠加并受 `4/4` 上限约束（`sim.ts:1400-1402,1574-1576,1941` 每战重置归零后再赋 `startCharge` 且全程 `charge` 无 `4/4` 上限）；实机 `sameClanCount`（`combat.ts:1738-1742`）仅计入存活（`hp > 0`）同族夜兽（`sim.ts:1823` 计入整支编队）；⑧ 备战席回合末结算、双词条保底与 `relicSynergyMode`：实机 `src/sim/battle/combat.ts:3552-3616,1814-1835` 对全体存活备战席同样跳腐蚀、衰减易伤/封能并推进技能冷却，而 `tools/balance/sim.ts:2065-2068` 仅对在场主战执行 `processEndOfTurnEffects`（备战席冻结）；实机 `src/sim/index.ts:529-536` 与 `combat.ts:1162-1171` 对双词条叠加后的气血/攻击保底 `1`，而 `sim.ts:607,617` 设 `maxHp` 保底 `24`、`baseAtk` 保底 `4`（如 `seal_ink`/`corrode_bronze` 叠 `affix_calm_incense` + `affix_jade_edict` 为 `4` vs `3` 攻）；实机 `relicSynergyMode`（8 标签 2/3 件共鸣，`src/sim/battle/relicSynergy.ts`）未在 `tools/balance/sim.ts` 中模拟；⑨ 主动技能冷却节拍（1 回合差）：实机 `src/sim/battle/combat.ts:1814-1835`（`advanceSkillCooldownsBatch`）在施放当回合末保留完整冷却回合不递减（如 `cooldown: 2` 封锁随后整 2 回合、第 4 回合方可再放），而 `tools/balance/sim.ts:1372-1373,1900-1906` 于施放同回合末即递减 1 回合（仅封锁 1 回合、第 3 回合可再放，覆盖全部 28 枚冷却技）；⑩ 敌方 `enemy_all` / `enemy_back` 命中我方备战席与待命 `on_hit`：实机 `src/sim/battle/combat.ts:3004-3018,3088-3096`（`effects.ts:315-329`）敌方 `enemy_all` 会以 `0.60×` 波及我方存活备战席、`enemy_back` 会越过前排以 `1.00×` 直击首位存活备战席，且待命位受实际气血伤害时同样触发其 `on_hit` 被动（如 `灰龛返照`），而 `tools/balance/sim.ts:1327-1333,2057` 将敌方目标固定为单一主战单位 `[getActivePlayer]`；⑪ 兽谱全局加成上限（`codexBonus`）与结契入队跨层成长（`RECRUIT_FLOOR_GROWTH`）：实机 `src/sim/index.ts:507-510` 与 `src/save/progression.ts:318,431,955` 将兽谱全局加成硬封顶于 **`1000 bp`（满谱 `+10%`，50% 兽谱 `42/84` 为 `500 bp = +5%`）**，而 `tools/balance/sim.ts:584,591-593,2232` 对 `--codex-bonus` 不设 `1000 bp` 封顶（`docs/BALANCE.md` 沿用的 `--codex-bonus=0.12` 仅作历史横向压测基准，不等于实机 50% 兽谱 `+5%`）；另实机 `src/sim/battle/combat.ts:110-112,1166-1190` 对中途结契入队夜兽按层数赋予 `RECRUIT_FLOOR_GROWTH`（每超 1 层 `+3` 气血 / `+1` 攻击 / `+1` 防御），而 `sim.ts:2476,2501` 新入队夜兽不加跨层成长；⑫ 难度层数边界（R69 / R84）：`SANCTUARY_DIFFICULTIES` 全 3 档已声明 `maxFloors: 5` 对齐 5 层 `CONTENT_PACK.encounters`，其中 `ashen`/`abyssal` 在无头 `createRun` 省略 `loadout.maxFloors` 时直接生效 `5` 层，而 `standard` 因 `src/sim/index.ts:4744-4746` 短路内置档仍回退 `DEFAULT_MAX_FLOORS = 6`（浏览器实机 `ExploreScene.ts:1341,5111,10951` 与压测脚本均显式传 `maxFloors: 5`）。

---

## 六、逐字段分叉源码定位表（看到报错字段 → 直接跳转行号）

| 分叉类别 (`Category`) | 典型字段 | 实机源码落点（`src/sim/battle/combat.ts` / `damage.ts` / `effects.ts`） | 模拟器源码落点（`tools/balance/sim.ts`） |
|---|---|---|---|
| `encounter_composition` | `enemies.length`、`party.length` | `createInitialBattleState` (`combat.ts:1853`)、`createEnemyCreatureFromSlot` (`combat.ts:1390`) | `createEnemyUnit` (`L637`)、`runStandaloneBattleTrace` (`L3239`) |
| `damage_and_healing` | `enemies[0].hp`、`party[0].hp` | `computeIntegerSkillDamage` (`damage.ts:119`)、`executeStructuredSkillEffects` (`effects.ts:324`) | `computeRawSkillDamage` (`L696`)、`applyDamageHit` (`L1104`) |
| `shield_and_break` | `party[0].shield`、`enemyShieldBroken` | `applyDamageToUnit` (`combat.ts:253`)、`executeStructuredSkillEffects` (`effects.ts:324`) | `applyDamageHit` (`L1104`)、`processEndOfTurnEffects` (`L1854`) |
| `charge_economy` | `party[0].charge`、`enemies[0].charge` | `handleUseSkill` (`combat.ts:3849`)、`resolveSpeedOrderedBattleTurn` (`combat.ts:1988`) | `executeSkill` (`L1321`)、`resolveEffect` (`L1408`) |
| `stat_scaling_and_affixes` | `*.maxHp`、`*.atk`、`*.def`、`*.spd` | `scaleEnemyStat` (`combat.ts:1245`)、`createEnemyCreatureFromSlot` (`combat.ts:1390`)、`effectiveDefTenths` (`damage.ts:75`) | `createPlayerUnit` (`L579`)、`createEnemyUnit` (`L637`)、`effectiveDefTenths` (`L1097`) |
| `status_and_weakness` | `*.weakness` | `applyWeaknessToUnit` (`combat.ts:1908`)、`executeStructuredSkillEffects` (`effects.ts:324`) | `applyStatusEffect` (`L1237`)、`processEndOfTurnEffects` (`L1854`) |
| `hostility_and_pact` | `*.hostility`、`pactChanceBp`、`pactConditionMet` | `computePactFactors` (`combat.ts:1723`)、`handleAttemptPact` (`combat.ts:3949`) | `evaluateBondChance` (`L180`)、`applyBondFailure` (`L230`) |
| `row_and_formation` | `party[0].row` | `syncPartyRows` (`combat.ts:206`)、`resolveEnemyTargetRow` (`combat.ts:145`) | `createPlayerUnit` (`L579`)、`runStandaloneBattleTrace` (`L3239`) |
| `action_gate_and_validation` | `actionRejected` | `ignoreAction` (`combat.ts:198`)、`handleUseSkill` (`combat.ts:3849`) | `isSkillAffordable` (`L951`)、`runStandaloneBattleTrace` (`L3239`) |

