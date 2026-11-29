# 夜谱（Nightcodex）引擎 vs 模拟器逐帧锁步对齐基础设施（`docs/PARITY.md`）

> 适用对象：**全体研发成员（`mon-core` / `mon-content` / `mon-ui`）**。  
> 核心目标：在每次大幅改动战斗、地牢、状态、结契或 AI 引擎后，用**一条命令**对同一随机种子、同一操作序列逐帧比对状态哈希，立刻输出「**第几帧、哪个字段、实机是什么、模拟器是什么**」，确保所有数值与难度曲线永远建立在零漂移的真实引擎之上。

---

## 一、一键运行命令

在仓库根目录直接执行（零额外依赖，内置零警告 Node 26 `registerHooks` 加载器 `tools/balance/ts-loader.mjs`）：

```bash
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts
```

> 若 `package.json` 已挂接 `"parity"` 脚本，也可直接运行 `npm run parity`。

### 常用开发者参数

| 参数 | 作用 | 典型场景 |
|---|---|---|
| *(无参数)* | 输出**单模拟器锁步结论 + 导演 4 大支柱对齐看板 + 全场景首个分叉点总表**（`第几帧 / 哪个字段 / 实机 / 模拟器`） | 每次引擎大改后日常验收（约 0.8s） |
| `--all-diffs` | 展开每个场景首个分叉帧的**全部差异字段**（关闭默认 8 行折叠） | 一次看清 `raw_encounter_entry` 全部 33 项初始差异 |
| `--only-diverged` | 在总表中隐藏已达到 `无分叉` 的场景，仅显示仍有分叉的场景 | 聚焦剩余未清零分叉 |
| `--scenario=<id>` | 仅跑指定 1 个或多个场景（逗号分隔），搭配 `--skip-live` 耗时 **`< 30ms`** | 正在修单一机制（如速度先手、双敌）时秒级循环调试 |
| `--skip-live` | 跳过 Part 1（5 层全流程回放），仅跑 Part 2 战斗锁步场景 | 快速迭代战斗公式/状态/AI |
| `--verbose` | 输出全部 7 个场景的**完整逐帧明细表**（含 Frame 0 与后续 Frame 2 差异） | 深入排查多回合累计偏差 |
| `--json` | 输出机器可读 JSON（`{ liveReport, legacyReport, pillars }`） | 脚本解析或自动化归档 |
| `--strict` | 只要单模拟器锁步失败 **或** 存在任意场景分叉，以退出码 `1` 退出 | 终局对齐后接入 CI 门禁 |
| `--seeds=10001,10002,10003` / `--max-floors=5` | 自定义 Part 1 全流程锁步回放的种子与层数 | 扩展大样本确定性压测 |
| `--help` | 打印完整参数与可用场景清单（传入未知参数将报错并以退出码 `2` 退出） | 快速查阅 |

**开发循环示例**：

```bash
# 秒级验证速度先手（<30ms）
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --scenario=normalized_spd_initiative --skip-live

# 改动合并前跑全量逐帧比对
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --verbose

# 终局零分叉验收（全场景 0 分叉才返回退出码 0）
node --import ./tools/balance/ts-loader.mjs tools/balance/parity-check.ts --strict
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

| 对齐支柱 | 对应场景 ID | 验证目标 | 当前基线状态（M2-C `371fe92` + `partnerSpeciesId`） |
|---|---|---|---|
| **单模拟器锁步** | Part 1 (`10001..10003`) | 5 层整局 `Input[]` 回放 + 中段 JSON 存档逐帧 `stateHash` 一致 | **`ALIGNED`**（`832/832` 帧一致，`4e829bb6dfebd7bd`） |
| **主动技费用门禁（M2-B）** | `normalized_charge_gated_skill` | `charge: 2` 在 `charge=1` 时双方同以 `insufficient_charge` 拒放且不耗回合 | **`ALIGNED`**（Frame 0 + Frame 1 全帧 0 分叉，`ce558d5faa415d8b`） |
| **支柱 1：双敌前后排同场** | `raw_encounter_entry` | 第 0 帧入战：`enemies.length` 双敌前后排、层数缩放、词条与初始充能对齐 | `PARTIAL / OPEN`（**M2-C 已对齐 `enemies.length=2` 及 `corrode_moss(front)+ember_candle(back)`**；第 0 帧剩余 33 项缩放/词条/起手充能/站位差异） |
| **支柱 2：族系状态 DoT 与复合效果** | `normalized_basic_attack`、`normalized_hp_pct_finisher`、`normalized_pact_and_enrage` | 伤害公式、`corrode` 回合末侵蚀/削甲、`ember_sear` 次级 `+14` 自盾、`uni_moss_dew` `calm_hostility -10` 与自愈 | `OPEN`（待 **`mon-core` M2-D**：`corrode` 削甲/DoT、`calm_hostility`、`ember_sear` 次级自盾、`seal_bulwark` 冷却技充能与伤害公式整数口径） |
| **支柱 3：敌方全技能 AI 与被动** | `normalized_hp_pct_finisher`、`normalized_switch_and_sweep` | 敌方根据局势选用全部 3 技能、`on_turn_end`/`on_enter`/`on_hit`/`on_break` 被动、后排权重口径 | `PARTIAL / OPEN`（**M2-C 已接入敌方全主动技 AI 且 3 场景 `enemies[0].charge` 对齐**；待 M2-D `seal_rebound`/`echo_wind` 被动、AI 评分口径与偶回合 60% 扫击） |
| **支柱 4：速度先手（SPD）** | `normalized_spd_initiative` | 慢速我方（`seal_stele` `SPD=8`，施放 `seal_bulwark`）vs 快速敌方（`corrode_thorn` `SPD=14`），非交换性验证高速方先破盾伤血 | `PARTIAL / OPEN`（**M2-C 速度先手序已对齐：实机高速敌先破 22 盾伤血 `104→91`、盾 `28→22`**；剩余 `91 vs 72` 源于伤害公式、AI 选 `corrode_gall` vs `corrode_briar`、M2-D 腐蚀削甲、`uni_root_crack` 破盾被动、`seal_rebound` 回合末盾与 `seal_bulwark` 充能） |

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
   - 内容组立刻用零分叉单模拟器 `tools/balance/live-sim-bench.ts --runs=200`（及 1,000/2,000 局大样本）解冻并校准最终实机难度曲线（前 3 层 `30%~45%`、新档通关 `5%~15%`）。

---

## 五、四支柱精确对齐规范速查（`mon-core` M2-D 清零施工图纸）

以下为当前内容组模拟器（`tools/balance/sim.ts`）的精确规则口径；M2-C（`c02b42f`）已完成支柱 1（双敌前后排）、支柱 3a（敌方全主动技 AI）与支柱 4（速度先手序），下表为 **M2-D 清零至 `7/7 ZERO-DIFF`** 的精确对照：

1. **支柱 1：双敌前后排同场（2v3 遭遇模型，M2-C 已接入结构，M2-D 统一入战缩放）**
   - `src/data/content-pack.ts` 现已为全部 27 个 1~5 层双敌遭遇输出原生 `partnerSpeciesId`（不再回退随机普通怪），`raw_encounter_entry` 已对齐 `enemies.length = 2`（`corrode_moss(front) + ember_candle(back)`）；
   - 目标路由：`enemy_front` 仅打存活前排（前排全灭时顺延打后排）、`enemy_back` 优先越排直切后排、`enemy_all` 全体命中（有存活前排时后排按行权减伤）。
2. **支柱 2：四族状态、DoT/削甲与回合末固定结算序（M2-D 主攻，`tools/balance/sim.ts:643-652, 1528-1587`）**
   - **腐蚀（`corrode`）**：降低有效防御 `min(rawDef * 60%, corrode * 1.5)`（整数化建议按 bp 换算回防御点数：`floor(min(def * 6000, corrode * 15000) / 10000)`）；回合末先受侵蚀伤（敌方 `corrode * 3`，我方 `round(corrode * 3 * 0.75)`，先扣盾可触发破盾），结算后 `corrode - 1`。
   - **印记（`seal`）**：累计 `>= 3` 层减速 `min(4, seal - 2)`（最低速度 `1`），并供 `detonate_status` 引爆转伤/转盾/转虚弱。
   - **回声（`echo`）**：带 `echoRatio` 技能命中后暂存 `pendingEchoDamage`，在**换人离场**或**回合末（在 `on_turn_end` 之后）**释放余响（`dischargeEcho`，`sim.ts:1001`）。
   - **薪火（`ember`）**：残薪族/技能增伤 `1 + missingHpRatio * 0.25 + min(5, ember) * 0.06`（整数化按 bp），供 `ember_pyre`/`ember_char`/`ember_chill`/`ember_molten` 引爆清空。
   - **通用状态与复合次生效果**：`vulnerable` 承伤 `+12%/层`（上限 `+48%`，回合末 `-1`）；`weakness` 造成伤害 `-7%/层`（上限 `-35%`，不自动衰减）；`charge_lock` 禁止 `chargeGain`（回合末 `-1`）；`calm_hostility`（`uni_moss_dew -10`）、次级自盾（`ember_sear +14`）与冷却技 `chargeGain`（`seal_bulwark +1`）。
   - **回合末严格执行序（`processEndOfTurnEffects`）**：① `corrode` DoT 与 `-1` → ② `on_turn_end` 被动（如 `seal_rebound`、`echo_wind`、`ember_stoke`）→ ③ `dischargeEcho` 余响（使 `echo_wind` 当回合即结算，不空延 1 回合）→ ④ `vulnerable`/`charge_lock`/技能冷却各 `-1`。
3. **支柱 3：敌方全技能 AI 与 4 类被动触发护栏（M2-C 已接主动 AI，M2-D 补齐被动，`sim.ts:875-895, 966-977`）**
   - M2-C `selectEnemySkill` 已接入敌方全主动技 AI（3 个场景 `enemies[0].charge` 已清零）；剩余差异为 AI 评分偏好（如 `corrode_moss` `corrode_spore` vs `uni_moss_dew`、`corrode_thorn` `corrode_gall` vs `corrode_briar`）及 4 类被动。
   - 4 类被动护栏：`on_enter`（开战/主动换人/阵亡替补登场触发）、`on_hit`（**须实际扣血 > 0** 且**每单位每回合至多 1 次**防永动）、`on_turn_end`（回合末存活触发）、`on_break`（直接击破/回声/剥盾触发，侵蚀 DoT 破盾不归属攻击方 `on_break`）。
4. **支柱 4：速度先手（SPD Initiative）与拒放前置校验（M2-C 已对齐行动序，`combat.ts:1187` / `sim.ts:2848-3051`）**
   - M2-C 已实证快速 `corrode_thorn`（`SPD=14`）先于慢速 `seal_stele`（`SPD=8`）行动破盾伤血（`104→91`），且拒放指令在高速敌出手前拦截（不耗回合/RNG）。
5. **M2-D 收口至严格 `7/7 ZERO-DIFF` 需统一敲定的 3 处口径（零浮点红线优先）**
   - **纯整数伤害公式统一**：当前实机为 `max(1, floor(atk * power / 100) - floor(def / 2))`（`combat.ts:182`），`sim.ts` 为浮点 `defFactor = 100 / (100 + effectiveDef * 2.5)`（即 `40 / (40 + def)`，`sim.ts:654, 933`）。**注意**：仅统一伤害公式尚不能达成 `7/7` 零分叉（其余 6 场景仍存在上述 M2-D 状态/被动/复合效果分叉）；建议核心组在 M2-D 明确拍板采用哪套纯整数公式（保留线性减防，或切换整数版 `floor((raw * 40) / (40 + def))` / `floor((raw * 200) / (200 + def * 5))`），内容组随之一步收敛 `sim.ts` 即可达成 `7/7 ZERO-DIFF`；
   - **开战初始 `charge`、`party[0].row` 与词条/缩放**：实机为主战固定 `'front'` + 起手 `charge=1` + `DUO_FRONT/BACK` 统一系数（无首发词条），`sim.ts` 为起手 `charge=0` + `preferredRow` + 首发随机词条 + 逐遭遇 `levelScale`——确定终局统一口径后一键收敛；
   - **后排威胁方式**：双敌 + 敌方全技能 AI 落地后，敌方 `enemy_back` 与 `enemy_all` 技能已自然威胁后排，可与核心组确认是否保留或替代偶数回合 60% 全体扫击。

---

## 六、逐字段分叉源码定位表（看到报错字段 → 直接跳转行号）

| 分叉类别 (`Category`) | 典型字段 | 实机源码落点（`src/sim/battle/combat.ts`） | 模拟器源码落点（`tools/balance/sim.ts`） |
|---|---|---|---|
| `encounter_composition` | `enemies.length`、`party.length` | `createInitialBattleState` (`L1064`)、`createEnemyCreature` (`L703`) | `createEnemyUnit` (`L595`)、`runStandaloneBattleTrace` (`L2646`) |
| `damage_and_healing` | `enemies[0].hp`、`party[0].hp` | `calculateAttackDamage` (`L182`)、`handleUseSkill` (`L1914`) | `computeRawSkillDamage` (`L654`)、`applyDamageHit` (`L897`) |
| `shield_and_break` | `party[0].shield`、`enemyShieldBroken` | `applyDamageToUnit` (`L205`)、`handleUseSkill` (`L1914`) | `applyDamageHit` (`L948-972`)、`processEndOfTurnEffects` (`L1528-1587`) |
| `charge_economy` | `party[0].charge`、`enemies[0].charge` | `handleUseSkill` (`L1914`)、`resolveSpeedOrderedBattleTurn` (`L1187`) | `executeSkill` (`L1056`)、`resolveEffect` (`L1143`) |
| `stat_scaling_and_affixes` | `*.maxHp`、`*.atk`、`*.def`、`*.spd` | `scaleEnemyStat` (`L690`)、`createEnemyCreature` (`L703`) | `createPlayerUnit` (`L537`)、`createEnemyUnit` (`L595`)、`effectiveAtk`/`Def`/`Spd` (`L639-652`) |
| `status_and_weakness` | `*.weakness` | `applyWeaknessToUnit` (`L1107`) | `applyStatusEffect` (`L982`)、`processEndOfTurnEffects` (`L1528`) |
| `hostility_and_pact` | `*.hostility`、`pactChanceBp`、`pactConditionMet` | `computePactFactors` (`L940`)、`handleAttemptPact` (`L1992`) | `evaluateBondChance` (`L138`)、`applyBondFailure` (`L188`) |
| `row_and_formation` | `party[0].row` | `syncPartyRows` (`L157`)、`resolveEnemyTargetRow` (`L99`) | `createPlayerUnit` (`L572`)、`runStandaloneBattleTrace` (`L2719, L2735`) |
| `action_gate_and_validation` | `actionRejected` | `ignoreAction` (`L149`)、`handleUseSkill` (`L1914`) | `isSkillAffordable` (`L770`)、`runStandaloneBattleTrace` (`L2887-2926`) |

