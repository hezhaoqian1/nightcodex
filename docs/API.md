# Nightcodex (`src/sim`) Locked v1 Interface Contract

> Maintained by `mon-core`. This document is the authoritative v1 contract for `mon-content` and `mon-ui`. Any breaking change to exported functions, `Input`, `SimEvent`, or `RunState` fields must be announced in `SYNC.md` before merging.

---

## 1. Public Entry Point, Import Boundary & Path Ownership

### Import Boundary
External modules (`src/data/**`, `src/scenes/**`, `src/render/**`, `src/ui/**`, `src/audio/**`, `src/main.ts`, and `tools/**`) MUST import **only** from `src/sim/index.ts` (or `src/sim`). Deep imports into `src/sim/rng`, `src/sim/hash`, `src/sim/types`, `src/sim/dungeon`, or `src/sim/battle` are forbidden and enforced by automated tests.

### Path Ownership
| Owner | Owned Paths | Responsibility |
| --- | --- | --- |
| `mon-core` | `src/sim/**` (including `src/sim/dungeon/**`, `src/sim/battle/**`), `tests/**`, root configs, `docs/API.md` | Pure deterministic simulation, RNG, canonical hashing, procedural dungeon, combat/pact rules, integration & CI gates. |
| `mon-content` | `src/data/**`, `tools/balance/**`, `docs/CODEX.md` | Static `ContentPack` data (兽 species, skills, affixes, relics, floor encounter tables), headless balance simulation scripts, codex design docs. |
| `mon-ui` | `src/scenes/**`, `src/render/**`, `src/ui/**`, `src/audio/**`, `docs/ART.md` | All Phaser scenes (explore, battle, reward, codex), procedural rendering, HUD/UI, WebAudio synthesis, art direction docs. |

### Single-Simulator Rule (`tools/balance/**`)
All M1+ batch/Monte Carlo balance harnesses in `tools/balance/**` MUST drive runs exclusively through `createRun` and `step` imported from `src/sim/index.ts`. Never duplicate damage, pact, or dungeon logic in `tools/balance/**`, and never deep-import `src/sim/*`.

---

## 2. Exported Runtime API (`src/sim/index.ts`)

`src/sim/index.ts` exposes **strictly 3 runtime functions** (plus `export type` re-exports of the full v1 type contract):

| Export | Signature | Contract |
| --- | --- | --- |
| `createRun` | `(seed: number, loadout: Loadout) => RunState` | Creates a deterministic initial `RunState` at `tick: 0`, `floor: 1`, `phase: 'explore'`, with a generated Floor 1 `DungeonFloor`. Deep-clones external inputs so mutating `loadout` later has no effect. Does NOT store `ContentPack` in `RunState`. |
| `step` | `(state: RunState, input: Input, content?: ContentPack) => RunState` | Pure discrete state transition advancing `tick` by `+1`. Never mutates `state` or `input`. Optional `content` resolves species/skill definitions and next-floor encounters without persisting `ContentPack` in `RunState` (100% compatible with 2-argument callers). |
| `stateHash` | `(state: RunState) => string` | Returns a deterministic 32-char lowercase hex digest (4-lane 32-bit `Math.imul` FNV-1a + Murmur3 `fmix32`, 128-bit, zero `BigInt` allocations). Invariant to key order, `-0/+0`, and JSON round-trip (`undefined` object properties omitted). Rejects `NaN`/`Infinity` (`RangeError`) and `Map`/`Set`/`Date`/`RegExp`/`ArrayBuffer`/TypedArrays/circular refs (`TypeError`). |

### Discrete Logical Step Model
- The simulation advances **strictly on discrete player inputs** (`Input`). There is **NO** 20 Hz idle `{ type: 'tick' }` action.
- `RunState.fixedStepMs` (`50`) is preserved as a logical timing reference on state, while Phaser `update(_time, delta)` drives **local presentation animations, tweens, particles, and VFX only** — never calling `step()` or `stateHash()` on idle frames.
- `step(state, input)` ALWAYS increments `tick` by `1`, including on `'restart'` (monotonic replay clock).
- Every random decision uses the explicit `xoshiro128**` state stored in `RunState.rngState`. Replaying the same `(seed, loadout, Input[])` — even across `JSON.parse(JSON.stringify(state))` save/load boundaries — produces an identical `stateHash` on every step.
- **Zero floats & zero display prose in `RunState`**: All percentages and multipliers inside runtime state use integer **basis points (`bp`, where `10000 === 100%`)**. Display names, titles, flavor text, and hints live in `ContentPack` (`src/data/**`) and are resolved by the presentation layer via IDs (`speciesId`, `skillId`, `affixes`, `relic.id`, `bondCondition`).

---

## 3. Locked Domain Enums & Core Formulas

### WuXing (五行) Cycle, Row Weights & Pure Integer Combat Skeleton
- `Element`: `'metal' | 'wood' | 'water' | 'fire' | 'earth'`
- `WuXingRelation`: `'advantage' | 'neutral' | 'disadvantage'`
- Advantage cycle: **`metal > wood > earth > water > fire > metal`** (金克木、木克土、土克水、水克火、火克金).
- Integer WuXing multiplier table:
  - `'advantage'`: **`13500` bp** (`1.35×`)
  - `'neutral'`: **`10000` bp** (`1.00×`)
  - `'disadvantage'`: **`7500` bp** (`0.75×`)
- **3-Beast Party, Row Weights & Telegraphed Sweep Intent (`targetRow`)**:
  - `PartyState` holds up to 3 creatures (`activeIndex` is `'front'`, all other slots are `'back'`). `createRun` ALWAYS initializes `party.activeIndex = 0`, `party.members[0].row = 'front'`, and `party.members[1..2].row = 'back'`.
  - Row damage weights: `'front'` = **`10000` bp** (`100%`), `'back'` = **`6000` bp** (`60%`).
  - **Alternating Telegraphed Enemy Intent (`EnemyIntent.targetRow`)**:
    - Odd turns (`battle.turn % 2 === 1`): `targetRow: 'front'` — hits only the active `'front'` beast at `10000` bp (`100%`); back-row beasts take `0` damage.
    - Even turns (`battle.turn % 2 === 0`): `targetRow: 'all'` — executes a two-row sweep hitting the active `'front'` beast at `10000` bp (`100%`) AND every living `'back'` beast (in ascending party index order) at `6000` bp (`60%`), emitting a separate `attack_resolved` (plus `shield_broken` / `unit_fainted` if applicable) per target hit.
    - `EnemyIntent.estimatedDamage` always reflects the front-row damage against the current active beast and strictly matches the turn about to execute. Auto-switch or `'gameover'` resolution runs strictly after all targets of that enemy's sweep resolve, so a promoted bench beast is never double-hit by the same sweep; if only a back-row beast faints, `activeIndex` stays on the surviving front beast.
  - Switching (`'switch_active'`) in `'battle'` swaps `'front'`/`'back'` rows, emits `active_switched`, and **consumes the player's turn** — immediately executing living enemies' telegraphed counter-attack (`'front'` on odd turns, `'all'` sweep on even turns) against the updated formation and advancing `battle.turn + 1`.
- **Canonical Pure-Integer Attack Formula (ZERO floats — Hyperbolic `defFactor`)**:
  - `effDef10 = Math.max(10, rawDef * 10 - Math.min(rawDef * 6, corrodeStacks * 15))` (exact `10×` scaled integer DEF; `corrode` shreds `1.5` DEF/stack up to `60%` of raw DEF, floored at `1.0` DEF).
  - Hyperbolic integer `defFactor`: `400 / (400 + effDef10)` (algebraically identical to `100 / (100 + effDef * 2.5)` with zero floating-point division).
  - Raw damage in basis points (`BP_UNIT = 10000`):
    - Structured skill with `basePower > 0`: `atkCoeffBp = Math.min(6500, Math.floor((basePower * 6500) / 16))`, `rawSkillBp = basePower * powerScaleBp + actor.atk * atkCoeffBp`.
    - Legacy percentage skill (`power`, `100 = 1.0× ATK`): `rawSkillBp = Math.max(1, Math.floor((actor.atk * power) / 100)) * 10000`.
  - Sequential pure-integer scaling:
    1. `scaled = Math.floor((rawSkillBp * 400) / (400 + effDef10))`
    2. `scaled = Math.floor((scaled * wuxingBp) / 10000)` (`13500 / 10000 / 7500`)
    3. `scaled = Math.floor((scaled * rowBp) / 10000)` (`10000` front / `6000` back / `8500` `enemy_all` back)
    4. Optional status bp multipliers: `vulnerable` (`10000 + min(4800, stacks * 1200)`), `weakness` (`10000 - min(3500, stacks * 700)`), `ember` (`10000 + floor(missingHpBp * 2500 / 10000) + min(5, emberStacks) * 600`), plus relic `offenseBp` / `defenseBp`.
    5. Half-up integer round: `totalDmg = Math.max(1, Math.floor((scaled + 5000) / 10000))`.
  - Shield absorbs damage first (`blockedByShield = Math.min(target.shield, totalDmg)`), then HP (`hpDamage = Math.min(target.hp, totalDmg - blockedByShield)`). Reducing a positive shield to `0` emits `shield_broken` (and sets `battle.enemyShieldBroken = true` for enemy targets).

### Four Clans (四族系) & General Enums
- `Clan`: `'corrode' | 'seal' | 'echo' | 'ember'` (腐蚀 / 叠印 / 回声 / 薪火)
- `BattleRow`: `'front' | 'back'`
- `RunPhase`: `'explore' | 'battle' | 'reward' | 'gameover' | 'victory'`
- `Rarity`: `'common' | 'uncommon' | 'rare' | 'boss'`
- `Direction`: `'up' | 'down' | 'left' | 'right'`
- `EncounterTier`: `'common' | 'elite' | 'boss'`
- `EncounterAiState`: `'idle' | 'chasing'`
- `TileKind`: `'wall' | 'floor' | 'corridor' | 'stairs_down'`
- `RoomKind`: `'spawn' | 'normal' | 'shrine' | 'stairs' | 'vault' | 'altar' | 'elite'`
- `VaultChoice`: `'plunder' | 'skim' | 'leave'`
- `VaultNode`: `{ id: string, pos: Point, opened: boolean, alertRadius: number }`
- `AltarKind`: `'vitality_pact' | 'charge_pact' | 'sight_pact'`
- `AltarChoice`: `'offer' | 'leave'`
- `AltarEffectKind`: `'left' | 'vitality_boost' | 'charge_and_relic' | 'charge_and_atk' | 'sight_reveal'`
- `AltarNode`: `{ id: string, pos: Point, kind: AltarKind, used: boolean, hpCostPct: number }`
- `TrapKind`: `'spike_plate' | 'ember_vent' | 'corrode_snare'`
- `TrapNode`: `{ id: string, pos: Point, kind: TrapKind, triggered: boolean, disarmed: boolean, visible: boolean }`
- `FloorRuleId`: `'standard_lantern' | 'stele_mist' | 'patrol_lantern' | 'corrode_tide' | 'bell_echo'`
- `CorrodeTidePhase`: `'calm' | 'warning' | 'surge'`
- `CorrodeTideTileState`: `{ period: number, turn: number, phase: CorrodeTidePhase, floodedMask: readonly boolean[] }`
- `PatrolLanternNode`: `{ id: string, route: readonly Point[], routeIndex: number, lightRadius: number }`
- `FloorThemeRuntimeState`: `{ ruleId: FloorRuleId, turn: number, patrolLanterns?: readonly PatrolLanternNode[], corrodeTide?: CorrodeTideTileState }`
- `AlertEncountersResult`: `{ floor: DungeonFloor, alertedIds: readonly string[] }`
- `RngState`: `readonly [number, number, number, number]`

### Skills (`SkillDef`)
- `SkillTrigger`: `'active' | 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break'`
- `SkillTarget`: `'enemy_active' | 'enemy_all' | 'self' | 'ally_active' | 'ally_all'`
- `SkillEffectKind`: `'damage' | 'shield' | 'heal' | 'apply_weakness' | 'apply_status' | 'buff_atk' | 'buff_def' | 'strip_shield' | 'move_row'`
- `SkillCost`: `{ type: 'none' | 'charge' | 'hp_pct' | 'cooldown' | 'stacks', amount: number, statusId?: string }`

### Bounded `EffectHook` × `AtomicOp` (Affixes & Relics — v1.3 Additive Contract)
Affixes and relics MUST declare mechanics exclusively via typed `TriggeredEffect = { hook: EffectHook, op: AtomicOp, clanFilter?, elementFilter?, oncePerBattle?, triggerStatusId? }` (and optional `DungeonRelicMod`). Untyped string bags or `Record<string, number>` effect maps are forbidden.

- `EffectHook`:
  `'on_battle_start' | 'on_enter' | 'on_hit' | 'on_damaged' | 'on_break' | 'on_turn_end' | 'on_pact_calc' | 'on_pact_fail' | 'on_pact_success' | 'on_floor_enter'`
- `AtomicOp` union:
  - `{ op: 'add_damage_bp', value: number }`
  - `{ op: 'reduce_damage_taken_bp', value: number }`
  - `{ op: 'modify_pact_bp', value: number }`
  - `{ op: 'apply_weakness', stacks: number, target: 'enemy' | 'self' }`
  - `{ op: 'apply_status', statusId: string, stacks: number, duration: number, target: 'enemy' | 'self' }`
  - `{ op: 'add_shield', amount: number, target: 'self' | 'ally_active' }`
  - `{ op: 'heal_hp_bp', value: number, target: 'self' | 'party' }`
  - `{ op: 'drain_hp_bp', value: number, target: 'self' }`
  - `{ op: 'gain_charge', amount: number, target: 'self' }`
  - `{ op: 'modify_hostility', delta: number }`
  - `{ op: 'modify_max_hp_bp', value: number }` *(v1.3 additive)*
  - `{ op: 'modify_self_hp_cost_bp', value: number }` *(v1.3 additive)*
  - `{ op: 'modify_echo_ratio_bp', value: number }` *(v1.3 additive)*
  - `{ op: 'modify_evade_cost_bp', value: number }` *(v1.3 additive)*
- `DungeonRelicMod`:
  `{ visionRadiusDelta?: number, extraShrines?: number, revealStairsOnEnter?: boolean, floorHostilityDelta?: number }`

### Pact (结契) Transparency Formula, Weakness Stacking & Enrage (Integer Basis Points)
`PactFactors` exposes every component of pact odds as integer basis points (`0..10000`, clamped to `500..9500`):
- `weakness`: current weakness stacks on target (`0..5`). Weakness accumulates on surviving enemy targets exclusively via explicit sources (Option B — no universal free WuXing-advantage or shield-break weakness):
  - explicit weakness-applying skills: structured `apply_status` (`weakness`) / `detonate_status` (`bonusEffect: 'weakness'`), fallback `skillIndex: 1` (`'probe_weakness'`, power `65`, `+1` stack), or legacy `ContentPack` skills with `weaknessStacks > 0` / `effect: 'apply_weakness'`,
  - `on_break` passives (e.g. `uni_iron_break`), break/hit relics (`apply_weakness` / `apply_status(weakness)`), and weakness-granting affixes.
  - Emits `weakness_applied` (`{ targetUid, stacks, totalWeakness }`) whenever stacks increase.
- `sameClanCount`: count of living party beasts sharing the target's `clan`
- `hostility`: effective hostility (`floorHostility + target.hostility`)
- `breakdown`: `{ baseBp, weaknessBp, sameClanBp, hostilityPenaltyBp, bonusBp? }`
  - Default baseline: `baseBp = speciesDef?.basePactBp ?? 2500`, `weaknessBp = weakness * 800`, `sameClanBp = sameClanCount * 800`, `hostilityPenaltyBp = hostility * 50`
  - Optional `bonusBp?: number`: net integer basis-point pact modifier from active relics (`on_pact_calc` `modify_pact_bp`) plus the active party beast's `AffixStatMod.pactBonusBp`, clamped to `-5000..5000`; omitted when `0` so zero-bonus runs keep bit-for-bit identical `stateHash`.
- `chanceBp`: `clampInt(baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + (bonusBp ?? 0), 500, 9500)`
- `bondCondition: PactConditionDef | null` (`'none' | 'shield_broken' | 'min_weakness' | 'clear_adds' | 'advantage_hits' | 'hp_below_pct'`, optional `value`). Unit lock: for `kind: 'hp_below_pct'`, `value` is an integer `0..100` percent (default `50`, satisfied when `hp * 100 < maxHp * value`); for `kind: 'shield_broken'`, satisfied per enemy UID via `battle.brokenEnemyUids` (recorded whenever that enemy's shield breaks via direct attack, `strip_shield`, `echo_discharge`, or `corrode` DoT — note `corrode` DoT still never triggers attacker `on_break` passives/relics — with fallback to `battle.enemyShieldBroken` only when `brokenEnemyUids` is omitted); for `kind: 'advantage_hits'`, `value` is the minimum WuXing-advantage hits against the target enemy UID via `battle.enemyAdvantageHitsByUid[target.uid]` (falling back to `battle.enemyAdvantageHits` only when `enemyAdvantageHitsByUid` is omitted).
- `conditionMet: boolean`
- **Deterministic Pact Attempt (`'attempt_pact'`)**:
  - Rejects without consuming turn or RNG when `!conditionMet` (`action_ignored: 'pact_condition_not_met'`) or `pactAttempts >= maxPactAttempts` (`'pact_attempts_exhausted'`).
  - Draws `rollBp = nextUint32 % 10000` (`succeeded = rollBp < chanceBp`), emits `pact_attempted` and `pact_resolved`.
  - **On success**: creates an un-enraged recruit scaled to `level = max(1, floor)` with floor growth (`+(level - 1) * (3 HP / 1 ATK / 1 DEF)`), inherited/rolled affixes (pure-integer weighted rolling when `target.affixes` is empty and the party has affix rolling active), and active `modify_max_hp_bp` relics; records target species and UTF-16 sorted deduplicated `discoveredAffixes` in `codex` (and `stats.newlyPactedSpeciesIds` if first capture); appends to `'back'` row when `party.members.length < 3`, or when full (`3/3`) honors (0) explicit `replaceSlotIndex === -1` for a **Codex-only bind** that keeps all 3 squad members untouched (`recruited = null`) while still recording `codex` / `newlyPactedSpeciesIds` / `pactsSucceeded` and removing the enemy, else deterministically replaces (1) valid explicit `replaceSlotIndex` (`0..2`, not a living `activeIndex`), else (2) first fainted slot, else (3) lowest-priority bench slot by `(rarityRank asc, hpRatioBp asc, idx desc)` if target has strictly higher rarity or equal rarity and is not already in the party; marks target defeated, and exits to `'explore'` (unlocking boss stairs & applying `10%` living post-battle breather recovery) once no enemies remain.
  - **On failure (Enrage)**: increments `battle.enemyEnrageStacks`, boosts target `atk` `+25%` (min `+2`), `def` `+15%` (min `+1`), `hostility + 15`, `floorHostility + 5`, emits `pact_resolved` (`succeeded: false, enraged: true`), and continues the speed-ordered round (slower targets act immediately with their enraged stats; faster targets that already acted earlier in the turn carry their enraged stats into the next turn).

### End-to-End Run Progression (Shrine, Battle Recovery, Floor Descent & Victory)
- **Dual-Enemy Front/Back Formation**: When a floor's `ContentPack.encounters` has a multi-species pool (`>= 2` distinct species on that floor) or specifies `partnerSpeciesId`, `enterBattle` deterministically spawns **2 enemies** (`enemies[0]` front lead `row: 'front'` + `enemies[1]` back-row partner `row: 'back'`, `tier: 'common'`) and records both in `codex`. Back-row enemies take `60%` (`6000` bp) damage while a living front enemy stands, and automatically promote to `row: 'front'` (`100%`) as soon as the front lead faints or is pacted. Duo encounters apply integer formation scaling (`duo_front` `51%` HP / `51%` ATK / `58%` DEF / `55%` shield; `duo_back` `43%` HP / `43%` ATK / `48%` DEF / `35%` shield), while solo encounters (single-species test packs or fallback mode) keep `1.00×` Floor 1 baseStats.
- **Full Enemy Skill AI & Intents**: Each living enemy runs deterministic integer scoring (`selectEnemySkill`) across ALL legal active skills in `enemy.skillIds` (enforcing symmetric `charge`/`stacks`, `hp_pct`, and `battle.skillCooldowns` gates) for both `battle.enemyIntents` previews and execution: enemies can shield (`targetSide: 'enemy'`), heal when below `72%` HP (`targetSide: 'enemy'`, `heal_resolved`), strip player shields (`1.5×`), apply weakness (`targetSide: 'player'`, `estimatedDamage: 0`), spend `hp_pct`/`charge`, and unleash `enemy_all` AoE attacks. Lead front enemies retain the even-turn (`turn % 2 === 0`) two-row sweep cadence (`targetRow: 'all'`).
- **Speed-Ordered Turn Execution**: All validated battle actions (`use_skill`, `switch_active`, `attempt_pact`) resolve in a single deterministic speed queue of `[activePlayer, ...livingEnemies]` sorted by `spd` descending → `'player'` wins speed ties → ascending slot index. Input validation always runs fail-closed BEFORE any faster enemy moves (invalid/cooldown/charge/hp/bondCondition actions never advance turns, trigger enemies, or burn RNG). If a faster enemy KOs the active player beast before its speed slot, auto-switch (or `gameover`) triggers immediately and the KO'd beast skips its queued action; if a faster enemy alters/clears status stacks required by a queued `use_skill`, it aborts without deducting cost and emits `{ type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' }`; if a faster enemy heals a pact target out of its `bondCondition`, the queued pact aborts cleanly without consuming `pactAttempts` or rolling RNG and emits `{ type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_invalidated_mid_turn' }`.
- **Clan Statuses, Multi-Effect Skills & End-of-Turn Pipeline (M2-D2, ZERO floats)**:
  - `CreatureInstance.statuses` executes all 4 clan statuses + transient debuffs in pure integer arithmetic (`src/sim/battle/statuses.ts`, `src/sim/battle/effects.ts`):
    - **`corrode`**: reduces effective DEF (`effDef10 = max(10, def * 10 - min(def * 6, stacks * 15))`), deals end-of-turn DoT (enemy `stacks * 3`, player `max(1, floor((stacks * 9 + 2) / 4))`, shield-first), then decrements `-1`.
    - **`seal`**: `>= 3` stacks reduces effective turn-order SPD by `min(4, stacks - 2)` (min SPD `1`); detonated via `detonate_status`.
    - **`echo` / `pending_echo`**: damage effects with `echoRatioBp > 0` store `max(1, floor((dealt * echoRatioBp + 5000 * targets) / (10000 * targets)))` pending echo damage; discharged onto the first living opponent when switching out (`switch_active`) or at end-of-turn.
    - **`ember`**: boosts ember clan/skill damage via `missingHpBp` (`+0..25%`) + `min(5, stacks) * 6%`; detonated via `detonate_status`.
    - **`vulnerable`** (`+12%/stack` cap `+48%`, decays `-1` at turn end) and **`charge_lock`** (blocks `chargeGain`/`gain_charge`, decays `-1` at turn end).
  - Structured `SkillDef.effects[]` executes all 8 effect kinds (`damage` with `hits`/`pierceShield`/`echoRatioBp`, `shield`, `heal`, `apply_status`, `detonate_status`, `gain_charge`, `strip_shield`, `calm_hostility`) symmetrically for both player and enemy casts; `cost.type === 'stacks'` with `cost.from` gates strictly on real status stacks (`'insufficient_stacks'`) and respects `stacksConsumedByDetonate`.
  - Transient battle statuses clear automatically on battle victory (`applyPostBattleRecovery`) and `'flee'`.
- **4-Trigger Passive Engine, `rowTarget` & `enemySlots[]` (M2-D3)**:
  - Structured passive skills (`trigger: 'on_enter' | 'on_hit' | 'on_turn_end' | 'on_break'` with non-empty `effects[]`) execute deterministically via `src/sim/battle/passives.ts` with hard guardrails: recursion depth cap `<= 2`, alive check, `on_hit` requires `hpDamage > 0` + defender survival + max once per unit per turn, `on_break` triggers immediately on direct hit / `strip_shield` / `echo_discharge` shield breaks (never `corrode` DoT), and end-of-turn executes `corrode` DoT → `on_turn_end` passive → `dischargePendingEcho` → transient debuff decay.
  - `SkillDef.rowTarget: 'back'` routes default targeting to living back-row opponents and bypasses the `60%` back-row damage penalty (`10000` bp).
  - `FloorEncounterEntry.enemySlots[]` spawns explicit multi-enemy formations with exact integer `levelScaleBp` rounding (`maxHp`, `atk`, `def`, `spd` scaled via `9000 + floor(levelScaleBp / 10)`, and `extraShield`).
- **Post-Battle Breather**: Winning/pacting a battle recovers `10%` `maxHp` (min `1`) for living wounded party members (emitting `heal_resolved` before `phase_changed`), resolves the dungeon encounter, and auto-unlocks boss-floor stairs when all floor bosses are resolved.
- **Shrine Claim (`shrine_claimed`)**: Heals living wounded beasts `+15%` `maxHp`, revives fainted beasts to `20%` `maxHp` (emitting `heal_resolved`), reduces `floorHostility` by `10` (min `0`), and either deterministically auto-grants an unheld `RelicInstance` (default) or, when `Loadout.shrineChoiceMode === true`, deterministically samples up to `3` distinct unheld relic IDs into `RunState.pendingShrineOffer` (`ShrineOffer`) while staying in `phase: 'explore'` for `{ type: 'choose_reward', optionIndex: 0 | 1 | 2 }` (pick + apply `modify_max_hp_bp` & `visionRadiusDelta`) or `{ type: 'choose_reward', optionIndex: -1 }` (skip without taking a relic).
- **Rest Sanctuary (`sanctuary_entered` / `sanctuary_resolved`, opt-in via `Loadout.sanctuaryMode === true`)**: Places `sanctuaries: []` on Floor 1 and 1 deterministic non-overlapping `SanctuaryNode` (`{ id: 'sanctuary_f<floor>_0', pos, used: false }`) on Floors `>= 2` with zero extra RNG. Stepping onto or pressing `interact` on an unused sanctuary sets `pendingSanctuaryId`, emits `sanctuary_entered`, and blocks `move`/`wait`/`interact`/`descend`/`switch_active` (`'sanctuary_choice_pending'`) until resolved via `{ type: 'choose_sanctuary', choice: 'kindle' | 'meditate' | 'leave' }`: `'kindle'` heals living party `+45%` `maxHp`, revives fainted to `35%` `maxHp`, adds `+10` `floorHostility`, and marks `used: true`; `'meditate'` reduces `floorHostility` by up to `15` (clamped `>= 0`), heals living `+15%` `maxHp` (no revive), adds `+1` `charge` (clamped `<= maxCharge`) to living members, and marks `used: true`; `'leave'` clears `pendingSanctuaryId` with `used: false` so the player can return later.
- **Treasure Vault / 藏器宝库 (`vault_entered` / `vault_resolved`, opt-in via `Loadout.vaultMode === true`)**: Places up to 1 deterministic non-overlapping `VaultNode` (`{ id: 'vault_f<floor>_0', pos, opened: false, alertRadius: 9 }`, inside a `RoomKind: 'vault'` room) per floor with zero extra RNG (omitted from `RunState` and `dungeon.vaults` when `vaultMode` is false/omitted for zero hash drift). Stepping onto or pressing `interact` on an unopened vault sets `pendingVaultId`, emits `vault_entered` (`{ vaultId, pos, alertRadius }`), pauses encounter advancement, and blocks `move`/`wait`/`interact`/`descend`/`switch_active` (`'vault_choice_pending'`) until resolved via `{ type: 'choose_vault', choice: 'plunder' | 'skim' | 'leave' }`:
  - **`'leave'`**: Clears `pendingVaultId` with `opened: false` and `0` RNG consumed; re-enterable via `interact` on the tile or stepping back onto it.
  - **`'skim'`（慎启偏匣）**: Marks `opened: true`, deterministically awards 1 unowned relic (preferring `common` relics from `ContentPack`, else any unowned relic; applies `modify_max_hp_bp` & `visionRadiusDelta`), or when no unowned relics remain / contentless falls back to healing the active living member by `max(1, floor(maxHp * 1500 / 10000))` (`15%` `maxHp`); `hostilityDelta: 0`, `alertedEncounterIds: []`.
  - **`'plunder'`（破印夺珍）**: Marks `opened: true`, deterministically awards 1 unowned high-tier relic (`rare` → `uncommon` → any unowned; applies pickup mods), or when exhausted / contentless heals all living party members by `max(1, floor(maxHp * 2500 / 10000))` (`25%` `maxHp`) and grants `+1` `charge` (clamped `<= maxCharge`). Applies risk cost: wakes unresolved non-`boss` `'idle'` encounters within Manhattan distance `<= vault.alertRadius` and walkable BFS distance `<= vault.alertRadius + 4` into `'chasing'` (`alertEncountersNear` defaults: skips `boss` encounters and behind-wall enemies whose walkable distance exceeds `alertRadius + 4`) and raises `floorHostility` by `+8` (capped at `100`, never lowering hostility already above `100`), reporting exact `hostilityDelta` and `alertedEncounterIds` in `vault_resolved`.
- **Blood-Pact Altar / 血契古坛 (`altar_entered` / `altar_resolved`, opt-in via `Loadout.altarMode === true`)**: Strictly omitted from `RunState` and `dungeon.altars` when `false`/omitted for 100% zero RNG/hash drift (canonical `RunState.altarMode` is `undefined | true`; `storage.ts` rejects `false`; preserved across `'descend'` and `'restart'`). Places up to 1 deterministic non-overlapping `AltarNode` (`{ id: 'altar_f<floor>_0', pos, kind, used: false, hpCostPct }`, `hpCostPct` integer `10..40`, inside a `RoomKind: 'altar'` room, protected from 4F `corrode_tide` flooding and trap bottlenecks) per floor with zero extra RNG. Stepping onto or pressing `interact` on an unused altar sets `pendingAltarId`, emits `altar_entered` (`{ altarId, kind, pos, hpCostPct }`), pauses encounter advancement, and blocks `'move'`, `'wait'`, `'interact'`, `'descend'`, `'switch_active'`, `'choose_sanctuary'`, `'choose_vault'`, and `'choose_reward'` (`'altar_choice_pending'`) until resolved via `{ type: 'choose_altar', choice: 'offer' | 'leave' }` or `'restart'`:
  - **`'leave'`**: Clears `pendingAltarId` with `used: false` and `hpSacrificed: 0`, emitting `altar_resolved` (`effect: 'left'`); re-enterable via `interact` on the tile or stepping back onto it.
  - **`'offer'`**: Deducts pure-integer blood sacrifice across all living party members (`c.hp > 0`): `rawLoss = floor((c.maxHp * hpCostPct) / 100)`, clamped non-lethally to `newHp = max(1, c.hp - max(1, rawLoss))` (0 actual loss if already at 1 HP — never kills a sole survivor or produces an empty party), increments `stats.damageTaken += hpSacrificed`, marks `used: true` via `markAltarUsed`, clears `pendingAltarId`, and grants the altar's deterministic zero-RNG blessing:
    1. **`'vitality_pact'`（命脉血契）**: Permanently boosts all living members' `maxHp` by `max(4, floor(maxHp * 15 / 100))`, heals current HP by `floor(maxHpBonus / 2)` (capped `<= nextMaxHp`), and grants `+1` `atk` (`effect: 'vitality_boost'`, reporting total `maxHpBonus`, `atkBonus`).
    2. **`'charge_pact'`（灵势血契）**: Fills `charge = maxCharge` on all living members AND draws 1 deterministic high-rarity unowned relic (`rare` → `uncommon` → any unowned, canonically UTF-16 sorted for 100% `ContentPack` array-order invariance, drawn via pure uint32 hash with zero `rngState` drift, applying pickup `modify_max_hp_bp` & `visionRadiusDelta`; `effect: 'charge_and_relic'`, `relicId`), falling back to `+2` `atk` on all living members when no unowned relics remain (`effect: 'charge_and_atk'`, `atkBonus`).
    3. **`'sight_pact'`（夜瞳血契）**: Expands current-floor `dungeon.visionRadius = min(10, visionRadius + 2)` with immediate FOV refresh (preserving 3F `patrol_lantern` union and surviving same-floor relic pickups), flips all floor traps to `visible: true`, and reveals all special node tiles (`stairsPos`, `shrines`, `sanctuaries`, `vaults`, `altars`, `eliteTrials`) in `dungeon.explored` while keeping `dungeon.visible` strictly FOV-bound (`effect: 'sight_reveal'`, reporting `visionRadius`, `revealedTraps`, `revealedNodes`).
- **Risk-Choice Trap Corridors / 机关走廊 (`trap_triggered`, opt-in via `Loadout.trapMode === true`)**: Deterministically places up to `2` (Floors 1–2) or `3` (Floors 3+) non-overlapping corridor `TrapNode` entries (`{ id, pos, kind, triggered: false, disarmed: false, visible: true }`) with zero extra RNG on redundant shortcut corridors (guaranteeing `G \ T` stays a single connected component with a 100% trap-free bypass to stairs, shrines, sanctuaries, vaults, rooms, and unresolved bosses; omitted from `RunState` and `dungeon.traps` when `trapMode` is false/omitted for zero hash drift). Stepping onto an active (`!triggered && !disarmed`) trap marks it `triggered: true` (preventing double-triggers on backtrack/revisit), resolves pure-integer tactical attrition against the active living party beast (fallback to first living bench beast; `actorUid: null` if none) ALWAYS clamped to `hp >= 1` (never causing cheap explore deaths), emits `moved` + `trap_triggered`, increments `tick`, `stepsTaken`, and `stats.damageTaken`, and advances encounters normally (so a chasing encounter reaching the player on the same turn triggers battle cleanly while preserving `trap_triggered` in `lastEvents`):
  - **`'spike_plate'`（断刃石板）**: `damage = hp > 1 ? min(hp - 1, clampInt(4 + floor * 2, 1, 20)) : 0`, `chargeGained = 0`, `hostilityDelta = 0`.
  - **`'ember_vent'`（余烬风口 — high-risk / high-reward shortcut）**: `damage = hp > 1 ? min(hp - 1, clampInt(2 + floor, 1, 12)) : 0`, `chargeGained = max(0, min(maxCharge, charge + 1) - charge)`, `hostilityDelta = 0`.
  - **`'corrode_snare'`（蚀雾机关）**: `damage = hp > 1 ? min(hp - 1, clampInt(2 + floor, 1, 10)) : 0`, `chargeGained = 0`, `hostilityDelta = max(0, min(100, floorHostility + clampInt(3 + floor, 1, 10)) - floorHostility)` (capped at `100`, never lowering hostility already above `100`).
- **Five-Floor Dynamic Rules / 五层动态规则 (`floorThemeMode`, opt-in via `Loadout.floorThemeMode === true`)**: Enables five-floor structural dungeon profiles (`useFloorProfile: true`) and deterministic per-floor dynamic rules tracked in JSON-serializable `RunState.floorTheme: FloorThemeRuntimeState` (omitted from `RunState` when `floorThemeMode` is false/omitted for 100% zero-drift legacy compatibility; preserved across `'descend'` and `'restart'`). On every explore step (`move` that actually moved, or `wait`), `floorTheme.turn` advances `+1` (reset to `0` on each new floor):
  - **1F `'standard_lantern'`（残庭夜灯）**: Courtyard structural profile (`visionRadius: 7`, `{ ruleId: 'standard_lantern', turn }`).
  - **2F `'stele_mist'`（碑廊薄雾）**: Cloister elongated-room profile with reduced base vision (`visionRadius: 5`, stacking relic `visionRadiusDelta` via `computeFloorVisionRadius`).
  - **3F `'patrol_lantern'`（镇印巡灯）**: Ceremonial-axis boss hall plus `1..2` deterministic closed-route `PatrolLanternNode` entries (`lightRadius: 3`). Each explore step advances lanterns `+1` modulo `route.length` and recomputes `applyPatrolLanternVisibility`, dynamically unioning real shadowcast lantern FOV into `visible`/`explored` (`visible ⊆ explored`, decaying vacated lantern tiles cleanly on `wait` without causing cross-wall telepathic aggro).
  - **4F `'corrode_tide'`（蚀潮漫阶）**: Aqueduct profile plus deterministic 4-turn tide (`CorrodeTideTileState`, `period: 4`: `turn % 4` `0,1 -> 'calm'`, `2 -> 'warning'`, `3 -> 'surge'`, with immutable Turn-0 `floodedMask` protecting walls, stairs, shrines, sanctuaries, vaults, active traps, and dry bypass paths). If an explore step ends on a flooded tile during `'surge'`, applies non-lethal (`hp >= 1`) pure-integer chip damage `hp > 1 ? min(hp - 1, clampInt(2 + floor, 1, 10)) : 0` to the active living party beast (fallback first living bench beast; `actorUid: null` if none), increments `stats.damageTaken`, and emits `corrode_tide_surge` (even when a chasing encounter engages on the same turn).
  - **5F+ `'bell_echo'`（钟廊回响）**: Twin-wing boss hall plus `+1` encounter `aggroRadius` (`7` common/elite, `8` boss).
- **Floor Encounter Deduplication / 同层遭遇去重 (`dedupeFloorEncounters`, opt-in via `Loadout.dedupeFloorEncounters === true`)**: Runs a pure, deterministic, **zero-RNG-consumption** post-pass immediately after `generateDungeonFloor` on `createRun`, `'descend'`, and `'restart'` (omitted from `RunState` and unhashed when `false`/omitted for 100% legacy `rngState`/`stateHash` compatibility; preserved across `'descend'` and `'restart'`). Boss and elite encounters stay untouched while seeding `usedPairKeys` with their resolved unordered enemy pair keys (UTF-16 code-unit sorted `speciesId`s joined by `'|'`, evaluated directly via `resolveEncounterEnemySlots` / partner fallback). Colliding `'common'` encounters (and, on `'descend'`, `'common'` encounters repeating any pair from the immediately preceding floor whenever a fresh floor-valid pair exists) are deterministically reassigned among canonical code-unit-sorted distinct active `'common'` candidate `speciesId`s weighted by summed active floor weight using `hashEncounterSelectionUint32(seed, floor, '${enc.id}:dedup', 'common')`, falling back cleanly without throwing or looping when small custom packs exhaust unused pairs.
- **Elite & Non-Final Boss Post-Battle Relic Choice Rewards (`battleRewardMode`, opt-in via `Loadout.battleRewardMode === true`)**: Strictly omitted from `RunState` when `false`/omitted for 100% zero-drift legacy compatibility (canonical `RunState.battleRewardMode` is `undefined | true`; `storage.ts` rejects `false` and `stateHash` hashes all defined fields canonically); preserved across `'descend'` and `'restart'` (clearing any active `pendingBattleReward` on `'restart'`). Whenever a battle ends in victory (`use_skill`, `attempt_pact`, `switch_active`, or `on_enter` instant KO — NEVER on `'flee'`, `'gameover'`, or `'common'` encounters) against an `'elite'` encounter (any floor) or a non-final `'boss'` encounter (`floor < maxFloors`), deterministically builds `pendingBattleReward: BattleRewardOffer` (`{ encounterId, source: 'elite' | 'boss', relicIds }`) with **zero `rngState` consumption** and **100% `content.relics` entry-order invariance** (UTF-16 code-unit sorted unowned relics drawn via pure uint32 hash keyed on `(seed, floor, encounterId, 'battle_reward')`: `'elite'` draws up to `2` preferring `'uncommon'`/`'rare'` before `'common'`; non-final `'boss'` draws up to `3` preferring `'rare'` → `'uncommon'` → `'common'`; cleanly omitted with zero soft-lock if `0` unowned relics remain). Appends `battle_reward_offered` to `lastEvents` and blocks `'move'`, `'wait'`, `'interact'`, `'descend'`, `'switch_active'`, `'choose_sanctuary'`, and `'choose_vault'` (`'battle_reward_pending'`) until resolved via `{ type: 'choose_reward', optionIndex: 0..N-1 }` (acquires relic with `modify_max_hp_bp` & `visionRadiusDelta`, emits `reward_chosen` + `battle_reward_claimed`) or `{ type: 'choose_reward', optionIndex: -1 }` (skips without taking a relic, emits `battle_reward_skipped`), or `'restart'`.
- **Floor Descent (`descend` / `interact` on unlocked stairs)**: Advances `floor + 1`, resets `floorHostility` to `0`, scales party members (`level + 1`, `maxHp + 3`, `atk + 1`, `def + 1`), heals wounded (`+20%` new `maxHp`) and revives fainted (`25%` new `maxHp`), and generates the next floor (boss every 3rd floor, plus final-floor Guardian Boss when `maxFloors >= 5 && floor === maxFloors`). Descending from `floor >= maxFloors` transitions cleanly to `phase: 'victory'`.
- **Enemy Floor/Tier Scaling**: Floor 1 solo `ContentPack` `common`/`elite` encounters use exact `1.00×` `baseStats` & `startingShield`. From Floor 2 onward, `ContentPack` enemies scale deterministically in integer basis points by depth (`+7%` HP / `+6%` ATK / `+4%` DEF per floor above F1, capped at +20 floors) and tier (`elite` `+8%/+5%/+4%` + shield bonus; `boss` `+28%/+12%/+8%` + late-floor shield bonus from F4+).
- **Restart (`restart`)**: Resets party to fresh Level 1 baseline stats and Floor 1 while preserving `codex`.

---

## 4. Runtime State Contract (`RunState`, `Input`, `SimEvent`)

### `Loadout`
| Field | Type | Required | Description |
| --- | --- | --- | --- |
| `starterParty` | `readonly StarterCreatureSpec[]` | Yes | `1..3` starting beasts (`{ speciesId, affixes? }`). Each `speciesId` must be non-empty. |
| `content` | `ContentPack` | No | Optional static definitions used during `createRun` to resolve starter stats/skills/affixes and Floor 1 encounter pool. Never persisted into `RunState`. |
| `codex` | `CodexSnapshot` | No | Persistent codex (兽谱) carried from hub. Deep-cloned by `createRun`. |
| `unlockedRelicIds` | `readonly string[]` | No | Meta-unlocked relic IDs eligible for floor generation/rewards. |
| `maxFloors` | `number` | No | Target run depth (positive integer; defaults to `6`, with boss floors every 3rd floor: F3 & F6). |
| `rollStarterAffixes` | `boolean` | No | Optional opt-in (`false` by default). When `true`, starters with `spec.affixes === undefined` deterministically roll 1–2 distinct affixes from `content.affixes` (pure-integer weighted draw), apply `AffixStatMod`, and merge UTF-16 sorted IDs into `codex.entries[speciesId].discoveredAffixes`. |
| `shrineChoiceMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` when inactive). When `true`, claiming an unclaimed shrine attaches `pendingShrineOffer` with up to 3 distinct unheld relic IDs instead of auto-granting 1 relic; preserved across `'restart'`. |
| `sanctuaryMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` and `dungeon.sanctuaries` when inactive). When `true`, Floors `>= 2` place 1 deterministic interactive rest sanctuary (`SanctuaryNode`); preserved across `'descend'` and `'restart'`. |
| `vaultMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` and `dungeon.vaults` when inactive). When `true`, floors place up to 1 deterministic interactive treasure vault (`VaultNode` in a `'vault'` room); preserved across `'descend'` and `'restart'`. |
| `altarMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` and `dungeon.altars` when inactive for zero RNG/hash drift). When `true`, floors place up to 1 deterministic Blood-Pact Altar (`AltarNode` in an `'altar'` room); preserved across `'descend'` and `'restart'`. |
| `trapMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` and `dungeon.traps` when inactive). When `true`, floors place deterministic risk-choice corridor traps (`TrapNode[]`, zero extra RNG, 100% trap-free bypass guaranteed); preserved across `'descend'` and `'restart'`. |
| `floorThemeMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` along with `floorTheme` when inactive). When `true`, enables five-floor structural archetypes (`useFloorProfile: true`), 2F `stele_mist` vision (`5`), 3F moving `patrol_lantern` dynamic FOV, 4F `corrode_tide` 4-turn cycle + non-lethal surge damage, and 5F `bell_echo` `+1` aggro radius; preserved across `'descend'` and `'restart'`. |
| `dedupeFloorEncounters` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` when inactive so legacy `rngState`/`stateHash` stay bit-for-bit identical). When `true`, runs a zero-RNG post-pass after floor generation to eliminate same-floor `'common'` enemy-pair collisions (leaving bosses/elites untouched) and soft-avoid previous-floor pair repeats on `'descend'`; preserved across `'descend'` and `'restart'`. |
| `battleRewardMode` | `boolean` | No | Optional opt-in (`false` by default; omitted from `RunState` when inactive so legacy `rngState`/`stateHash` stay bit-for-bit identical). When `true`, winning an `'elite'` encounter (any floor) or non-final `'boss'` encounter (`floor < maxFloors`) attaches a deterministic zero-RNG `pendingBattleReward` (`2` choices for elite, `3` for mid-boss) resolved via `'choose_reward'`; preserved across `'descend'` and `'restart'`. |

### `RunState`
| Field | Type | Description |
| --- | --- | --- |
| `version` | `1` | Schema version for serialization & replay verification. |
| `seed` | `number` | Normalized uint32 run seed (`(seed \| 0) >>> 0`). |
| `tick` | `number` | Monotonic discrete step counter (`0` on `createRun`, `+1` per `step`). |
| `fixedStepMs` | `number` | Logical reference step (`50`). |
| `rngState` | `RngState` | Explicit `xoshiro128**` PRNG 4-tuple. |
| `phase` | `RunPhase` | Current phase (`'explore' \| 'battle' \| 'reward' \| 'gameover' \| 'victory'`). |
| `floor` | `number` | Current dungeon depth (`1..maxFloors`). |
| `maxFloors` | `number` | Run target depth (default `6`). |
| `floorHostility` | `number` | Current floor hostility pressure (resets to `0` on descend; increases by `+10` on retreat). |
| `dungeon` | `DungeonFloor` | Full procedural floor grid (`width`, `height`, `floorIndex`, `isBossFloor`, `stairsUnlocked`, `tiles`, `rooms`, `playerPos`, `stairsPos`, `encounters`, `shrines`, `visionRadius`, `visible`, `explored`). |
| `party` | `PartyState` | Expedition beasts (`members` up to `maxSize: 3`, `activeIndex`). `members[activeIndex].row === 'front'`, bench members `'back'`. Starters begin with `charge: 1`, `maxCharge: 4`. |
| `relics` | `readonly RelicInstance[]` | Held relics (`{ id, active, charges, maxCharges, triggeredCount }`). |
| `codex` | `CodexSnapshot` | Integer codex snapshot (`entries`, `pactedSpeciesCount`, `totalSpeciesCount`, `globalBonusBp`). Preserved across `'restart'`. When carried into `createRun(..., { codex })` or `'restart'` (with `ContentPack`), recomputed `globalBonusBp` (`0..1000` bp = `+0%..+10%`) scales starter `maxHp`, `atk`, and `def` via pure-integer rounded bp (`floor((base * (10000 + bp) + 5000) / 10000)`), never compounding across restarts and staying `0` on fresh runs with `loadout.codex === undefined`. |
| `battle` | `BattleState \| null` | Active battle state (`turn`, `encounterId`, `enemies[]`, `enemyIntents[]`, `enemyEnrageStacks`, `enemyShieldBroken`, `enemyAdvantageHits`, `skillCooldowns`, `pactAttempts`, `maxPactAttempts`, `pactTargetUid`, `pactFactors`, `awaitingAction`, `isBoss`, optional canonical `triggeredOnceKeys?`, `brokenEnemyUids?`, `enemyAdvantageHitsByUid?` omitted when empty, optional `allowEvade?: boolean` strictly omitted unless `false` for zero-drift `stateHash`; `storage.ts` rejects `true` and non-boolean values) or `null`. |
| `stats` | `RunStats` | Cumulative run telemetry (`stepsTaken`, `battlesWon`, `pactsAttempted`, `pactsSucceeded`, `newlyPactedSpeciesIds`, `encountersAvoided`, `creaturesLost`, `damageDealt`, `damageTaken`, `maxFloorReached`, `deathFloor`, `deathCause`). |
| `lastEvents` | `readonly SimEvent[]` | Ordered events emitted by the most recent `createRun` or `step` call. |
| `shrineChoiceMode` | `boolean \| undefined` | Optional flag (omitted unless `true`); enables 3-choose-1 + skip shrine offers and persists across `'restart'`. |
| `pendingShrineOffer` | `ShrineOffer \| null \| undefined` | Optional active shrine offer `{ shrineId, relicIds }` (omitted when inactive). While active, `'move'`, `'wait'`, `'interact'`, and `'descend'` emit `'action_ignored'` until resolved via `'choose_reward'` or `'restart'`. |
| `sanctuaryMode` | `boolean \| undefined` | Optional flag (omitted unless `true`); enables deterministic Floors `>= 2` rest sanctuary nodes (`dungeon.sanctuaries`) and persists across `'descend'` and `'restart'`. |
| `pendingSanctuaryId` | `string \| undefined` | Optional active unused sanctuary ID (omitted when inactive). While active in `'explore'`, `'move'`, `'wait'`, `'interact'`, `'descend'`, and `'switch_active'` emit `'action_ignored'` (`'sanctuary_choice_pending'`) until resolved via `'choose_sanctuary'` or `'restart'`. |
| `vaultMode` | `boolean \| undefined` | Optional flag (omitted unless `true`); enables deterministic floor treasure vaults (`dungeon.vaults`) and persists across `'descend'` and `'restart'`. |
| `pendingVaultId` | `string \| undefined` | Optional active unopened vault ID (omitted when inactive). While active in `'explore'`, `'move'`, `'wait'`, `'interact'`, `'descend'`, and `'switch_active'` emit `'action_ignored'` (`'vault_choice_pending'`) until resolved via `'choose_vault'` or `'restart'`. Cleared automatically on `enterBattle`, `descend`, `gameover`/`victory`, and `restart`. |
| `altarMode` | `boolean \| undefined` | Optional flag (strictly omitted unless `true`; `storage.ts` rejects `false`); enables deterministic Blood-Pact Altars (`dungeon.altars`) and persists across `'descend'` and `'restart'`. |
| `pendingAltarId` | `string \| undefined` | Optional active unused altar ID (omitted when inactive; strictly mutually exclusive with `pendingShrineOffer`, `pendingSanctuaryId`, `pendingVaultId`, `pendingBattleReward`). While active in `'explore'`, `'move'`, `'wait'`, `'interact'`, `'descend'`, `'switch_active'`, `'choose_sanctuary'`, `'choose_vault'`, and `'choose_reward'` emit `'action_ignored'` (`'altar_choice_pending'`) until resolved via `'choose_altar'` or `'restart'`. Stripped automatically on `enterBattle`, `descend`, `flee`, `gameover`/`victory`, and `restart`. |
| `trapMode` | `boolean \| undefined` | Optional flag (omitted unless `true`); enables deterministic risk-choice corridor traps (`dungeon.traps`) and persists across `'descend'` and `'restart'`. |
| `floorThemeMode` | `boolean \| undefined` | Optional flag (omitted unless `true`); enables five-floor structural archetypes and dynamic floor rules (`floorTheme`) and persists across `'descend'` and `'restart'`. |
| `floorTheme` | `FloorThemeRuntimeState \| undefined` | Present strictly when `floorThemeMode === true` (omitted otherwise). JSON-serializable runtime state `{ ruleId, turn, patrolLanterns?, corrodeTide? }` reset to `turn: 0` on each floor entry (`createRun`, `'descend'`, `'restart'`). |
| `dedupeFloorEncounters` | `boolean \| undefined` | Optional flag (omitted unless `true`; hashed by `stateHash` only when `true`); enables zero-RNG-drift same-floor common encounter deduplication and soft cross-floor repeat avoidance across `createRun`, `'descend'`, and `'restart'`. |
| `battleRewardMode` | `boolean \| undefined` | Optional flag (strictly omitted unless `true`; canonical contract `undefined \| true`, hashed canonically by `stateHash`, `false` rejected by `storage.ts`); enables deterministic zero-RNG post-battle relic choice offers after winning `'elite'` and non-final `'boss'` encounters, persisted across `'descend'` and `'restart'`. |
| `pendingBattleReward` | `BattleRewardOffer \| undefined` | Optional active post-battle relic offer `{ encounterId, source: 'elite' \| 'boss', relicIds }` (omitted when inactive; strictly forbidden unless `battleRewardMode === true` and `phase === 'explore'`). While active, `'move'`, `'wait'`, `'interact'`, `'descend'`, `'switch_active'`, `'choose_sanctuary'`, and `'choose_vault'` emit `'action_ignored'` (`'battle_reward_pending'`) until resolved via `'choose_reward'` or `'restart'`. |

### `DungeonFloor` & Chasing Beasts
- Each `EncounterNode` contains `{ id, speciesId, pos, tier, aiState: 'idle' | 'chasing', aggroRadius, resolved }`.
- On every successful `'move'` (open floor, stairs, or shrine) and `'wait'`, unresolved beasts run `advanceEncounters(floor)`: idle beasts spotting the player within `aggroRadius` switch to `'chasing'`, chase beasts step 1 tile closer deterministically, and any beast reaching the player engages combat (`initiatedBy: 'enemy'`).
- On boss floors (`floor % 3 === 0` or `maxFloors >= 5 && floor === maxFloors`), `stairsUnlocked` starts `false` until the floor boss is resolved; attempting `'descend'` or `'interact'` on locked stairs emits `action_ignored` (`'boss_locks_stairs'`).

### `Input` Discriminated Union
| `type` | Payload | Behavior |
| --- | --- | --- |
| `'move'` | `dir: Direction` | Moves 1 tile in `'explore'`. Blocked wall emits `move_blocked` without advancing encounters or `stepsTaken`. Bumping an unresolved beast enters `'battle'` (`initiatedBy: 'player'`). Stepping on an unclaimed shrine marks it claimed and emits `shrine_claimed`. Open/stairs/shrine moves increment `stepsTaken` and advance encounters. |
| `'wait'` | — | Passes 1 exploration turn (`stepsTaken + 1`, advances RNG, emits `waited`, advances encounters). |
| `'interact'` | — | In `'explore'`, descends if standing on `stairsPos` (respecting `stairsUnlocked`), otherwise emits `interacted`. |
| `'use_skill'` | `skillIndex: number, targetIndex?: number` | Uses active front-row beast's active skill in `'battle'`. Rejects passives (`trigger !== 'active'`, `'passive_skill_not_castable'`), skills on cooldown (`battle.skillCooldowns['<actorUid>:<skillId>'] > 0`, `'skill_on_cooldown'`), insufficient charge (`'insufficient_charge'`), or lethal HP% cost (`actor.hp <= hpCost`, `'insufficient_hp'`) without consuming turn or RNG. Free active skills (`cost.type === 'none'`) generate `+1` charge (up to `maxCharge`); `charge` costs deduct `amount`; `hp_pct` costs deduct `max(1, floor(maxHp * amount / 10000))` HP; `cooldown` costs record `amount` remaining turns in `battle.skillCooldowns` while all existing cooldowns tick down by `1` on every turn-consuming action (`use_skill`, `switch_active`, `attempt_pact`). Routes `shield` (always shields caster/living allies, never enemies, plus optional enemy `weaknessStacks`), `heal`, `apply_weakness`, `strip_shield` (`1.5×` shield break with integer overflow), and `damage` (`enemy_active` or `enemy_all`). Ends battle on enemy wipe or runs enemy counter-attack turn (`battle.turn + 1`). |
| `'switch_active'` | `memberIndex: number` | Switches active party beast and syncs `'front'`/`'back'` rows if in bounds, alive, and not already active. In `'battle'`, consumes the player's turn and runs enemy counter-attacks (`battle.turn + 1`). |
| `'attempt_pact'` | `targetIndex?: number, replaceSlotIndex?: number` | Attempts a pact (结契) with target enemy in `'battle'`; when party is full (`3/3`), `replaceSlotIndex: -1` explicitly performs a Codex-only bind keeping all 3 squad members untouched, `0..2` selects the bench (or fainted) slot to replace, and `undefined` falls back to first fainted ally or weakest bench upgrade rule. |
| `'flee'` | — | Retreats from a fleeable non-boss battle (`floorHostility + 10`, `encountersAvoided + 1`, returns to `'explore'`). Boss battles emit `fled` with `succeeded: false` and remain in battle; Elite Trials emit `action_ignored` (`'cannot_flee_elite_trial'`); encounters with `allowEvade: false` emit `action_ignored` (`'cannot_flee_encounter'`) without mutating battle/party/hostility state. |
| `'choose_reward'` | `optionIndex: number` | Resolves an active relic choice offer in `'explore'`: (1) when `pendingBattleReward` is active (`battleRewardMode: true`), selects relic index `0..relicIds.length - 1` (granting the relic with `modify_max_hp_bp` & `visionRadiusDelta`, emitting `reward_chosen` + `battle_reward_claimed`, and clearing `pendingBattleReward`) or `-1` to skip cleanly (emitting `battle_reward_skipped`), ignoring invalid indices (`'invalid_reward_option'`); (2) when `pendingShrineOffer` is active (`shrineChoiceMode: true`), selects `0..relicIds.length - 1` (granting the relic, emitting `reward_chosen` + `shrine_claimed`) or `-1` (skip, emitting `reward_chosen`), ignoring invalid indices (`'invalid_shrine_offer_index'`). When no offer is pending, emits `'no_pending_battle_reward'` if `battleRewardMode === true`, else preserves legacy `'not_in_reward_phase'` / `'reward_module_pending'`. |
| `'choose_sanctuary'` | `choice: 'kindle' \| 'meditate' \| 'leave'` | When `pendingSanctuaryId` is active in `'explore'`, resolves the unused rest sanctuary: `'kindle'` (+45% living heal, 35% fainted revive, +10 hostility, `used: true`), `'meditate'` (-15 hostility clamped `>= 0`, +15% living heal, +1 living charge, `used: true`), or `'leave'` (clears prompt with `used: false`). Emits `sanctuary_resolved` (plus `heal_resolved` for healed/revived members). |
| `'choose_vault'` | `choice: 'plunder' \| 'skim' \| 'leave'` | When `pendingVaultId` is active in `'explore'` and standing on that unopened vault, resolves the vault: `'plunder'` (prefers unowned `rare` → `uncommon` → any relic, or 25% living party heal +1 charge fallback; wakes non-`boss` idle encounters within Manhattan `<= alertRadius` and walkable BFS distance `<= alertRadius + 4` into `'chasing'`; raises `floorHostility` `+8` capped at `100`; `opened: true`), `'skim'` (prefers unowned `common` → any relic, or 15% active living heal fallback; 0 hostility/alert; `opened: true`), or `'leave'` (clears prompt with `opened: false`, 0 RNG). Emits `vault_resolved` (plus `heal_resolved` on fallback heal). |
| `'choose_altar'` | `choice: 'offer' \| 'leave'` | When `pendingAltarId` is active in `'explore'` and standing on that unused altar (`altarMode: true`), resolves the altar: `'leave'` clears `pendingAltarId` with `used: false` and `hpSacrificed: 0`; `'offer'` deducts non-lethal integer blood sacrifice (`newHp = max(1, hp - max(1, floor(maxHp * hpCostPct / 100)))`) across living members, marks `used: true`, and applies `'vitality_pact'` (+15%/min +4 `maxHp`, half-gain heal, +1 `atk`), `'charge_pact'` (full `charge` + deterministic high-rarity unowned relic or +2 `atk` fallback), or `'sight_pact'` (+2 floor `visionRadius` capped at 10, immediate FOV refresh, reveal all traps & special nodes in `explored`). Emits `altar_resolved`. |
| `'descend'` | — | Requires standing on `stairsPos` with `stairsUnlocked === true`; advances floor (resetting `floorHostility` and generating the next floor) or transitions to `'victory'` when `floor >= maxFloors`. |
| `'restart'` | `seed?: number` | Starts a fresh Floor 1 run preserving `codex` and incrementing `tick` monotonically. |

### `SimEvent` Discriminated Union
`run_started` · `run_restarted` · `phase_changed` · `moved` · `move_blocked` · `encounter_moved` · `encounter_triggered` · `shrine_claimed` · `sanctuary_entered` · `sanctuary_resolved` · `vault_entered` · `vault_resolved` · `altar_entered` · `altar_resolved` · `trap_triggered` · `corrode_tide_surge` · `waited` · `interacted` · `floor_descended` · `boss_appeared` · `attack_resolved` · `heal_resolved` · `attack_missed` · `shield_broken` · `weakness_applied` · `status_applied` · `status_damage` · `active_switched` · `pact_attempted` · `pact_resolved` · `unit_fainted` · `fled` · `battle_reward_offered` · `battle_reward_claimed` · `battle_reward_skipped` · `reward_chosen` · `action_ignored`.
- **`battle_reward_offered`**: `{ type: 'battle_reward_offered', encounterId, source: 'elite' | 'boss', relicIds }` — appended after `phase_changed` (`'battle'` → `'explore'`) upon winning an `'elite'` or non-final `'boss'` (`floor < maxFloors`) battle under `battleRewardMode: true` when at least `1` unowned relic exists.
- **`battle_reward_claimed`**: `{ type: 'battle_reward_claimed', encounterId, source: 'elite' | 'boss', relicId }` — emitted alongside `reward_chosen` when claiming a relic from `pendingBattleReward` via `choose_reward`.
- **`battle_reward_skipped`**: `{ type: 'battle_reward_skipped', encounterId, source: 'elite' | 'boss' }` — emitted when skipping `pendingBattleReward` via `{ type: 'choose_reward', optionIndex: -1 }`.
- **`vault_entered`**: `{ type: 'vault_entered', vaultId, pos, alertRadius }` — emitted when stepping onto or re-interacting with an unopened treasure vault under `vaultMode: true`.
- **`vault_resolved`**: `{ type: 'vault_resolved', vaultId, choice, relicId?, healed?, hostilityDelta?, alertedEncounterIds? }` — emitted when resolving a pending vault choice via `choose_vault`.
- **`altar_entered`**: `{ type: 'altar_entered', altarId, kind, pos, hpCostPct }` — emitted when stepping onto or re-interacting with an unused Blood-Pact Altar under `altarMode: true`.
- **`altar_resolved`**: `{ type: 'altar_resolved', altarId, kind, choice, hpSacrificed, effect, relicId?, maxHpBonus?, atkBonus?, visionRadius?, revealedTraps?, revealedNodes? }` — emitted when resolving a pending Blood-Pact Altar via `choose_altar`.
- **`trap_triggered`**: `{ type: 'trap_triggered', trapId, kind, pos, actorUid, damage, chargeGained, hostilityDelta }` — emitted immediately after `moved` when stepping onto an active (`!triggered && !disarmed`) corridor trap under `trapMode: true`. Marks the trap `triggered: true` (no double-trigger on revisit) and applies non-lethal (`hp >= 1`) pure-integer attrition/charge/hostility effects before advancing floor encounters.
- **`corrode_tide_surge`**: `{ type: 'corrode_tide_surge', pos, actorUid, damage, floorTurn }` — emitted immediately after `moved`/`waited` (and any `trap_triggered`) under `floorThemeMode: true` on 4F (`corrode_tide`) when an explore step lands on a flooded tile during `'surge'` (`turn % 4 === 3`). Applies non-lethal (`hp >= 1`) pure-integer hazard damage `hp > 1 ? min(hp - 1, clampInt(2 + floor, 1, 10)) : 0`, increments `stats.damageTaken`, and executes cleanly even if a chasing encounter engages battle on the same turn.
- **`status_damage`**: `{ type: 'status_damage', targetUid, statusId: 'corrode' | 'ember_recoil', damage, blockedByShield, remainingHp, stacks }` — emitted on end-of-turn `corrode` DoT ticks and `hp_pct` (`ember_recoil`) self-HP cost deductions so presentation can visibly animate corrosion HP drain and ember recoil.
- **`action_ignored`** *(mid-turn invalidation reasons)*: `{ type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' }` (faster enemy altered/cleared required status stacks before player's `use_skill` slot; no cost deducted) and `{ type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_invalidated_mid_turn' }` (faster enemy invalidated target's `bondCondition` before player's `attempt_pact` slot; no pact attempt or RNG consumed).

---

## 5. Content Authoring Contract for `mon-content` (`src/data/**`)

Import types strictly from `../sim/index`:
```ts
import type { ContentPack, SpeciesDef, SkillDef, AffixDef, RelicDef, FloorEncounterEntry } from '../sim/index';
```

- **`SpeciesDef`**: `{ id, name, title, description, element, clan, rarity, preferredRow, baseStats: { maxHp, atk, def, spd }, startingShield?, basePactBp?, skillIds, baseHostility, bondCondition?, visualSeed, silhouetteId, accentToken }`.
- **`SkillDef`**: `{ id, name, description, element, clan?, trigger, target, rowTarget?, effect, power, basePower?, chargeGain?, cost: { type, amount, statusId?, from? }, weaknessStacks?, statusId?, statusStacks?, effects?: readonly SimSkillEffect[] }`.
- **`AffixDef`**: `{ id, name, description, rarity, clanAffinity?, statMod?: { maxHpBp?, atkBp?, defBp?, hpFlat?, atkFlat?, defFlat?, spdFlat?, pactBonusBp? }, effects?: readonly TriggeredEffect[], downside?: TriggeredEffect }`.
- **`RelicDef`**: `{ id, name, description, category, rarity, synergyTags, upsideSummary, downsideSummary, effects: readonly TriggeredEffect[], dungeonMod?: DungeonRelicMod, downside?: TriggeredEffect }`.
- **`FloorEncounterEntry`**: `{ floorMin, floorMax, speciesId, weight, tier: 'common' | 'elite' | 'boss', minPartyLevel?, partnerSpeciesId?, encounterId?, enemySlots?: readonly FloorEncounterEnemySlot[], allowEvade?: boolean }`. When `allowEvade === false`, `enterBattle` propagates `battle.allowEvade = false` and `{ type: 'flee' }` emits `action_ignored` (`'cannot_flee_encounter'`); when `allowEvade` is `undefined` or `true`, `BattleState` omits `allowEvade` for zero `stateHash` drift.
- **Locked Unit & Formation Guarantees (for `mon-content` & `mon-ui`)**:
  - `PactConditionDef` (`kind: 'hp_below_pct'`): `value` is integer `0..100` percent (default `50`; strictly `hp * 100 < maxHp * value`).
  - `SkillDef.power`: integer percentage (`100 = 1.0x ATK`).
  - `createRun` initial row guarantee: `party.members[0].row === 'front'` (`activeIndex === 0`) and `party.members[1..2].row === 'back'`.
  - Fallback starter profiles (when `content` omits species): `starter_echo` (`water`/`echo`), `starter_corrode` (`wood`/`corrode`), `starter_ember` (`fire`/`ember`), `starter_seal` (`earth`/`seal`); unknown IDs default to `water`/`echo`.
  - Telegraphed sweep cadence: `battle.enemyIntents[i].targetRow` alternates `'front'` on odd turns (`turn % 2 === 1`) and `'all'` on even turns (`turn % 2 === 0`, front `10000` bp + back `6000` bp).

All content IDs, prose, comments, and assets MUST follow Nightcodex originality guidelines (Oriental fantasy, nightscape, ancient ruins; creatures are 兽, codex is 兽谱).

---

## 6. Presentation Guidelines for `mon-ui` (`src/scenes/**`, `src/render/**`, `src/ui/**`, `src/audio/**`)

1. **Single immutable `RunState` owner**:
   ```ts
   import { createRun, step, stateHash, type Input, type RunState } from '../sim/index';

   let state: RunState = createRun(seed, { starterParty: [{ speciesId: 'starter_echo' }], content });
   ```
   Never mutate `state` or any nested field. Dispatch discrete player actions via `state = step(state, input)`.
2. **Queue `state.lastEvents` for presentation**: Push `state.lastEvents` into a visual/audio presentation queue (camera shake, attack lunge, shield break flash, beast chase step tween, hitstop) while `update(_time, delta)` interpolates visual actors smoothly without calling `step()`.
3. **Bake procedural textures in `create()`**: Pre-generate silhouette sprites, ruin tiles, lantern lightmaps, and sigil icons into Phaser's texture cache once during scene `create()` using `SpeciesDef.visualSeed`, `silhouetteId`, and `accentToken`. Never allocate `Canvas` textures or call `stateHash()` inside `update()`.
4. **Lazy-resume WebAudio**: Create or resume the `AudioContext` strictly inside the first user gesture (`keydown` / `pointerdown`) to comply with browser autoplay policies.
5. **Resolve display strings from `ContentPack`**: Map `speciesId`, `skillId`, `affixes`, `relic.id`, and `pactFactors.bondCondition` to localized UI text in the presentation layer — `RunState` intentionally carries zero prose.

---

## 7. Dual-Slot Local Save Contract (`src/save/storage.ts`)

Persistence lives strictly outside `src/sim/**` (wall-clock `savedAt` exists ONLY in save wrappers, never inside `RunState`):

- **`nightcodex.meta.v1` (`MetaSavePayload`)**: `{ schemaVersion: 1, savedAt, codex, unlockedRelicIds, bestFloor, runsCompleted, runsAttempted }`. Updated monotonically on first run action, codex discovery/pact, new relic pickup, `victory`/`gameover`, and `restart`. Preserved cleanly across corrupted `run` slot recovery and future-version mismatches.
- **`nightcodex.run.v1` (`RunSavePayload`)**: `{ schemaVersion: 1, savedAt, stateHash, state }`. Saved automatically after every active `'explore' | 'battle'` step (`isResumablePhase`) and cleared cleanly on `'victory'`, `'gameover'`, or `'restart'`. Unimplemented `'reward'` phase saves are rejected as corrupted.
- **Integrity & Safe Downgrade**: `loadRunSave()` validates `schemaVersion === 1`, plain-object `RunState` shape, resumable phase, and exact `stateHash(state) === payload.stateHash`. Any JSON error, schema mismatch, or hash mismatch clears ONLY `nightcodex.run.v1` and degrades to a fresh run while keeping `nightcodex.meta.v1` intact. Missing `localStorage` or `QuotaExceededError` degrades without throwing.
- **Boot Precedence**: Default URL auto-resumes a valid `nightcodex.run.v1` verbatim (`persistRun = true`, `persistMeta = true` unless `meta` is a future schema version); explicit `?seed=<int>` or `?fresh=1` (without `?resume=1`) launches an isolated fresh run (`persistRun = false`, `persistMeta = false`) without modifying saved slots; `?floors=<1..12>` resumes only when the saved run matches `maxFloors`; `?resume=1` forces resume when a valid run save exists.

---

## 8. Relic, Affix & Codex Progression Execution Semantics (M2-E)

All relic, creature affix, and carried codex bonuses execute inside pure integer `src/sim/**` with zero floating-point math; per-battle `oncePerBattle` consumption is tracked deterministically in optional `BattleState.triggeredOnceKeys?: readonly string[]` (canonical UTF-16 sorted keys `<uid>:affix:<affixId>:<idx>` / `relic:<relicId>:<idx>`, omitted when empty):

- **Carried Codex Starter Scaling (`createRun` / `restart`)**: When `loadout.codex` (or `state.codex` on `restart`) carries `globalBonusBp` (`0..1000` bp = `0%..+10%`), starter `maxHp`, `atk`, and `def` scale via `floor((base * (10000 + affixBp + codexBp) + 5000) / 10000)`. Fresh runs with `loadout.codex === undefined` receive `0` bp. `restart` resets to base species stats before applying `codex.globalBonusBp` (never compounding).
- **Relic Hooks (`state.relics` with `active === true`)**:
  - `on_battle_start`: Applies `add_shield` (active front ally), `apply_status` (active self), `gain_charge` (living party, respecting `charge_lock`), `heal_hp_bp` (living party), `drain_hp_bp` (active self, clamped `>= 1 HP`, never causing Frame-0 self-KO), and `modify_hostility` (living enemies).
  - `on_hit`: Resolves attacker-scoped `add_damage_bp` (honoring optional `clanFilter`, `elementFilter`, and per-battle `oncePerBattle` via `BattleState.triggeredOnceKeys`; global direct-damage drawbacks exempt `detonate_status`), `modify_self_hp_cost_bp` (checked in both `handleUseSkill` legality and deduction), `modify_echo_ratio_bp`, `apply_status` / `apply_weakness` (side-scoped `triggerStatusId` boosts matching skill effects and consumes `oncePerBattle` only when that status actually applies; unscoped ops apply once per cast after at least one enemy is hit), and `heal_hp_bp` / safe `>= 1 HP` `drain_hp_bp`. Pure non-damage skills never trigger `on_hit` hooks.
  - `on_damaged`: Aggregates `reduce_damage_taken_bp` into `defenseBp` (`2500..30000` bp), applied to enemy attacks, enemy EOT `dischargePendingEcho`, and `battle.enemyIntents[].estimatedDamage`.
  - `on_break`: Adds `apply_weakness` stacks to broken enemies / self on shield breaks across structured skills, legacy strikes, and `dischargePendingEcho`.
  - `on_turn_end`: Scales `dischargePendingEcho` damage via `add_damage_bp` (`echoDamageBp`) and `modify_echo_ratio_bp` at end of turn and switch-out.
  - `on_pact_calc`: Adds `modify_pact_bp` (plus active ally `AffixStatMod.pactBonusBp`, clamped to `-5000..5000`) into `computePactFactors().chanceBp` (`500..9500` bp) and exposes non-zero net modifiers on `PactBreakdown.bonusBp` (omitted when `0`).
  - `on_floor_enter`: Adjusts `descend` living heal (`0..7000` bp) and fainted revive (`500..7500` bp, guaranteeing `>= 1 HP` revival), and scales `flee` hostility via `modify_evade_cost_bp`.
  - Shrine pickup & `dungeonMod`: `modify_max_hp_bp` applies once on shrine claim (clamping living `hp >= 1` and preserving fainted `0`); `visionRadiusDelta` recomputes FOV immediately (`3..10` tiles, base `7`) and persists across `descend`; `floorHostilityDelta` applies on `descend` without double-counting relics that also declare `on_battle_start modify_hostility`.
- **Creature Affix Hooks**: `AffixStatMod` (`maxHpBp`, `atkBp`, `defBp`, `hpFlat`, `atkFlat`, `defFlat`, `spdFlat`) applies on starter creation; `pactBonusBp` applies while the beast is active; `on_battle_start add_shield` and `on_hit apply_status`/`apply_weakness` (honoring true per-unit per-battle `oncePerBattle` across turns, bench switch-ins, and active+passive casts via `BattleState.triggeredOnceKeys`) fire automatically during battle.

---

## 9. Hub & Meta Progression Contract v1.4 (M3)

### Architectural Separation
- **`RunState`** stays a pure, deterministic single-expedition state machine (`RunPhase = 'explore' | 'battle' | 'reward' | 'gameover' | 'victory'`). No `'base_camp'` phase or display prose enters `RunState`.
- **Hub state & unlocks** live in `src/save/storage.ts` (and `src/save/progression.ts`), persisted in `nightcodex.meta.v1` at **`META_SCHEMA_VERSION = 2`** with **lossless automatic v1 → v2 migration** and anti-tamper hash + unlock derivation checks.
- **Presentation (`mon-ui`)** hosts `ScreenPhase = 'base_camp' | RunPhase`, reads `MetaProgress` + `evaluateMetaProgress(meta, CONTENT_PACK)`, mutates selection strictly through `updateHubSelection()`, launches runs via `createRun(seed, buildHubRunLoadout(...))`, and settles terminal runs via `settleRunToMeta()` / `commitSettledRunToStorage()`.

### Content Authoring Contract (`ContentPack` optional additive fields)
Import types strictly from `../sim/index`:
- `ContentPack.defaultStarterSpeciesIds?: readonly string[]` (defaults to `['echo_eave', 'corrode_moss', 'ember_candle']`).
- `ContentPack.difficulties?: readonly DifficultyDef[]`: `{ id, order, name, description, enemyScaleBp, enemyExtraShield?, floorHostilityStart?, maxFloors?, badgeLabel? }` (`'standard'` MUST have `enemyScaleBp: 10000`, `enemyExtraShield: 0`, `floorHostilityStart: 0`).
- `ContentPack.unlockRules?: readonly UnlockRuleDef[]`: `{ id, order, reward: UnlockReward, condition: UnlockCondition, title, conditionLabel, detail? }`.
  - `UnlockCondition`: `'default' | 'bound_species' | 'codex_bound_count' | 'clan_bound_count' | 'clan_complete' | 'reach_floor' | 'runs_completed'`.
  - `UnlockReward`: `'starter_species' | 'starting_relic' | 'difficulty'`.

### Sim Loadout & RunState Additive Fields (`src/sim/types.ts`)
- `Loadout.startingRelicIds?: readonly string[]`: Optional unlocked starting relics granted on Floor 1 (activates `modify_max_hp_bp` and `visionRadiusDelta` immediately and persists across `'restart'`).
- `Loadout.difficultyId?: string`: Optional difficulty ID (defaults to `'standard'`). Non-standard difficulties scale battle enemies via pure integer `enemyScaleBp`, add `enemyExtraShield`, and initialize `floorHostility` with `floorHostilityStart` across Floor 1, `'descend'`, and `'restart'`.
- `RunState.difficultyId?: string` & `RunState.startingRelicIds?: readonly string[]`: Omitted when `'standard'` / empty so standard runs maintain 100% identical `stateHash`.



