# 夜谱（Nightcodex）引擎 vs 模拟器逐帧锁步对齐基础设施（`docs/PARITY.md`）

> 适用对象：**全体研发成员（`mon-core` / `mon-content` / `mon-ui`）**。  
> 核心目标：在每次大幅改动战斗、地牢、状态、结契或 AI 引擎后，用**一条命令**对同一随机种子、同一操作序列逐帧比对状态哈希，立刻输出「**第几帧、哪个字段、实机是什么、模拟器是什么**」，确保所有数值与难度曲线永远建立在零漂移的真实引擎之上。

---

## 一、一键复现全部数字（交接速查）

> 任何接手项目的成员，只需在仓库根目录直接复制以下单条命令即可复现本文档与 `docs/BALANCE.md` 中的**每一项数字、曲线与哈希**（零额外依赖，内置零警告 Node 26 `registerHooks` 加载器 `tools/balance/ts-loader.mjs`）：

| 验证目标 | 一键命令 | 耗时 | 预期输出 / 作用 |
|---|---|---|---|
| **全仓回归门禁** | `npm run typecheck && npm test` | ~2s | TS 0 错 + 14 文件 231/231 全绿（含 `sim-parity`、`content-pack`、`balance-sim`） |
| **内容库静态校验** | `node --import ./tools/balance/ts-loader.mjs tools/balance/validate.ts` | <0.2s | 校验 24 兽 / 60 技 / 40 遗物 / 40 词条 / 27 遭遇（0 错 0 警） |
| **逐帧锁步对齐检查** | `npm run parity` | ~0.8s | 单模拟器逐帧锁步（`467/467` `726ad502e783dc28`）+ 4 大支柱看板 + **`5/7 ZERO-DIFF` (`408e0f0a669a6afa`)** |
| **实机引擎 200 局快测** | `node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=200` | ~0.6s | 真实 `src/sim` 5 层通关率与覆盖（M2-C 冻结基线 `1b0efb71` 12.0%；M2-D4 `479ca64`+`5cc05fb` 暂输出 `6547cfe3` 0.0%，因实机暂未接入 40 遗物战斗钩子且精英/首领池缺 `powerScaleBp`） |
| **实机引擎 2,000 局全测** | `node --import ./tools/balance/ts-loader.mjs tools/balance/live-sim-bench.ts --runs=2000` | ~5.5s | 大样本收敛曲线与哈希（M2-C 冻结基线 `30a0b8b4` F1–3 42.5%/通关 16.3%；待 M2-E 接入 v1.3 遗物/词条钩子与遭遇池修复后复测） |
| **独立模拟器千局基准** | `node --import ./tools/balance/ts-loader.mjs tools/balance/sim.ts --runs=1000 --seed=10001` | ~0.2s | 24 兽在场胜率贡献、40 遗物 Delta/百分位、Bottom 3 诊断（纯整数基线 `016836cdac9a2a6b`：F1–3 `38.8%` / 通关 `14.8%` / `0` 告警；`N=2000` `c16f06610e379195`：F1–3 `40.2%` / 通关 `15.2%` / `0` 告警） |

### 1.1 `parity-check.ts` 常用开发者参数

```bash
npm run parity
# 等价于：node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts
```

| 参数 | 作用 | 典型场景 |
|---|---|---|
| *(无参数)* | 输出**单模拟器锁步结论 + 导演 4 大支柱对齐看板 + 全场景首个分叉点总表**（`第几帧 / 哪个字段 / 实机 / 模拟器`） | 每次引擎大改后日常验收（约 0.8s） |
| `--all-diffs` | 展开每个场景首个分叉帧的**全部差异字段**（关闭默认 8 行折叠） | 一次看清 `raw_encounter_entry` 剩余 24 项初始差异 |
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

| 对齐支柱 | 对应场景 ID | 验证目标 | 当前基线状态（M2-D4 `479ca64` + `5cc05fb`，`5/7 ZERO-DIFF`） |
|---|---|---|---|
| **单模拟器锁步** | Part 1 (`10001..10003`) | 5 层整局 `Input[]` 回放 + 中段 JSON 存档逐帧 `stateHash` 一致 | **`ALIGNED`**（`467/467` 帧一致，`726ad502e783dc28`） |
| **主动技费用门禁（M2-B）** | `normalized_charge_gated_skill` | `charge: 2` 在 `charge=1` 时双方同以 `insufficient_charge` 拒放且不耗回合 | **`ALIGNED`**（Frame 0 + Frame 1 全帧 0 分叉，`ce558d5faa415d8b`） |
| **支柱 1：双敌前后排同场** | `raw_encounter_entry` | 第 0 帧入战：`enemies.length` 双敌前后排、`enemySlots[]` 缩放、词条与初始充能对齐 | `PARTIAL / OPEN`（**M2-D3 `enemySlots[]` 已将双敌全部 10 项面板字段 `hp/maxHp/atk/def/spd/row/speciesId` 对齐至 0 分叉！** 仅剩第 0 帧首发词条/起手 `charge` `1 vs 0`/主战 `row='front'` 24 项夹具初始约定） |
| **支柱 2：族系状态 DoT 与复合效果** | `normalized_basic_attack`、`normalized_hp_pct_finisher`、`normalized_pact_and_enrage` | 整数双曲线 `defFactor`、`corrode` 回合末侵蚀/削甲、`ember_sear` 次级 `+14` 自盾、`uni_moss_dew` `calm_hostility -10` 与自愈 | **2/3 场景全帧 0 分叉（`basic_attack` + `hp_pct_finisher`），`pact_and_enrage` Frame 0+1 亦 100% 0 分叉**（仅 Frame 2 战后离战入队 `party.length 3 vs 2`、清状态 `def 10 vs 9` 与战后 10% 回血 `hp 74 vs 66` 夹具边界） |
| **支柱 3：敌方全技能 AI 与被动** | `normalized_hp_pct_finisher`、`normalized_switch_and_sweep` | 敌方全技能 AI、`on_enter`/`on_hit`/`on_turn_end`/`on_break` 4 类被动、`rowTarget` 路由 | **`ALIGNED`！（`hp_pct_finisher` + `switch_and_sweep` 全帧 0 分叉，`seal_rebound` 回合末 `+10` 盾与非偶回合扫击全对齐）** |
| **支柱 4：速度先手（SPD）** | `normalized_spd_initiative` | 慢速我方（`seal_stele` `SPD=8`，施放 `seal_bulwark`）vs 快速敌方（`corrode_thorn` `SPD=14`），非交换性验证高速方先破盾伤血 | **`ALIGNED`！（M2-D4 `479ca64` 修复多段命中即时 `on_break`/`on_hit` 级联与 `on_turn_end` 先于 `dischargePendingEcho`，`party[0].hp` `73→72` 彻底归零，全帧 0 分叉！）** |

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

## 五、M2-D4 (`479ca64`) 后 `5/7 ZERO-DIFF` 现状与最后 2 处非战斗夹具边界

随着核心组 M2-D1（`e3412f5`）、M2-D2（`6328482`）、M2-D3（`f60c07a` / `e992397`）与 **M2-D4（`479ca64`：多段命中即时 `on_break`/`on_hit` 级联 + `on_turn_end` 先于 `dischargePendingEcho`）** 全部合入，且内容组完成纯整数 `400 / (400 + effDef10)` 公式收敛与状态投影对齐，**双方实跑 `npm run parity` 已 100% 统一为 `5/7 ZERO-DIFF`（`suite=408e0f0a669a6afa`，Part 1 `467/467` `726ad502e783dc28`），支柱 3 与支柱 4 均已 `ALIGNED`，全部 5 个核心战斗机制场景与双敌 10 项面板字段全部 0 分叉**！仅余最后 2 处**非战斗核心计算的夹具边界**：

1. **`normalized_pact_and_enrage@F2` 战后过渡夹具边界**：Frame 0 + Frame 1 已 100% 0 分叉；Frame 2 因结契成功离战，实机执行入队（`party.length 3 vs 2`）、清除战内状态（`def 10 vs 9`）与 10% 战后回血（`hp 74 vs 66`），在 `runStandaloneBattleTrace` 镜像战后过渡即可清零。
2. **`raw_encounter_entry@F0` 入战初始夹具约定**：M2-D3 `enemySlots[]` 已清零全部 10 项双敌面板字段（`hp/maxHp/atk/def/spd/row/speciesId`）；剩余 24 项均为首发初始设置差异（首发随机词条、起手 `charge` `1 vs 0`、主战 `row='front'`），双方敲定终局口径后一键清零即达 **`7/7 ZERO-DIFF`（`--strict` 退出码 0）**。

> **实机 `live-sim-bench.ts` 偏致命根因已由 `mon-core` 正面确认（`SYNC.md [12:22]`）**：当前 `main` 实机中 `claimShrine` 仅把遗物写入 `state.relics[]`，**40 件遗物的战斗/地牢/结契钩子与野生词条尚未接入执行**（属功能缺口而非平衡问题），叠加 `src/sim/index.ts:631-642, 790-809` 精英/首领池未拆分导致约 91% 的 1 层精锐与 100% 的 5 层首领退化且丢失 `powerScaleBp`，因此 M2-D4 下 `live-sim-bench.ts --runs=200` 暂输出 `6547cfe3`（F1–3 `87.0%` / 通关 `0.0%`）。核心组已落地 v1.3 无损可选契约（`0237696`）并正在修复遭遇池；待 M2-E 接通 40 遗物/40 词条钩子与遭遇池修复后复测即可还原合格难度曲线。

---

## 六、逐字段分叉源码定位表（看到报错字段 → 直接跳转行号）

| 分叉类别 (`Category`) | 典型字段 | 实机源码落点（`src/sim/battle/combat.ts` / `damage.ts` / `effects.ts`） | 模拟器源码落点（`tools/balance/sim.ts`） |
|---|---|---|---|
| `encounter_composition` | `enemies.length`、`party.length` | `createInitialBattleState` (`combat.ts:1410`)、`createEnemyCreatureFromSlot` (`combat.ts:1074`) | `createEnemyUnit` (`L595`)、`runStandaloneBattleTrace` (`L2687`) |
| `damage_and_healing` | `enemies[0].hp`、`party[0].hp` | `computeIntegerSkillDamage` (`damage.ts:119`)、`executeStructuredSkillEffects` (`effects.ts:245, 285`) | `computeRawSkillDamage` (`L654`)、`applyDamageHit` (`L911`) |
| `shield_and_break` | `party[0].shield`、`enemyShieldBroken` | `applyDamageToUnit` (`combat.ts:225`)、`executeStructuredSkillEffects` (`effects.ts:407, 594`) | `applyDamageHit` (`L992-1013`)、`processEndOfTurnEffects` (`L1569`) |
| `charge_economy` | `party[0].charge`、`enemies[0].charge` | `handleUseSkill` (`combat.ts:2745`)、`resolveSpeedOrderedBattleTurn` (`combat.ts:1533`) | `executeSkill` (`L1097`)、`resolveEffect` (`L1184`) |
| `stat_scaling_and_affixes` | `*.maxHp`、`*.atk`、`*.def`、`*.spd` | `scaleEnemyStat` (`combat.ts:929`)、`createEnemyCreatureFromSlot` (`combat.ts:1074`)、`effectiveDefTenths` (`damage.ts:75`) | `createPlayerUnit` (`L537`)、`createEnemyUnit` (`L595`)、`effectiveDefTenths` (`L904`) |
| `status_and_weakness` | `*.weakness` | `applyWeaknessToUnit` (`combat.ts:1453`)、`executeStructuredSkillEffects` (`effects.ts:336, 453`) | `applyStatusEffect` (`L1023`)、`processEndOfTurnEffects` (`L1569`) |
| `hostility_and_pact` | `*.hostility`、`pactChanceBp`、`pactConditionMet` | `computePactFactors` (`combat.ts:1286`)、`handleAttemptPact` (`combat.ts:2834`) | `evaluateBondChance` (`L138`)、`applyBondFailure` (`L188`) |
| `row_and_formation` | `party[0].row` | `syncPartyRows` (`combat.ts:182`)、`resolveEnemyTargetRow` (`combat.ts:124`) | `createPlayerUnit` (`L572`)、`runStandaloneBattleTrace` (`L2760`) |
| `action_gate_and_validation` | `actionRejected` | `ignoreAction` (`combat.ts:174`)、`handleUseSkill` (`combat.ts:2745`) | `isSkillAffordable` (`L770`)、`runStandaloneBattleTrace` (`L2928`) |

