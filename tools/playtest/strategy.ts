import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  type BrowserMatureModeKey,
  type BrowserRunModeFlags,
  type BrowserRunModeOverrides,
} from '../../src/save/browserModes';
import { buildHubRunLoadout, type MetaProgress } from '../../src/save/progression';
import {
  filterSuppressedEliteTrialMoveEvents,
  findResolvedEliteTrialChoiceEvent,
  hasBlockingHigherPriorityExploreOffer,
  hasEnteredEliteTrialEvent,
  recordDeclinedEliteTrialKey,
  resolveEliteTrialDeclineKeyAtPos,
  resolvePendingEliteTrialDeclineKey,
} from '../../src/scenes/exploreSceneHelpers';
import { evaluateRelicSynergiesReadOnly } from '../../src/ui/liveAdapter';
import {
  createRun,
  stateHash,
  step,
  type AffixDef,
  type AltarNode,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type EliteTrialNode,
  type EncounterNode,
  type Input as SimInput,
  type PactConditionDef,
  type PactFactors,
  type Point,
  type Rarity,
  type RelicDef,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
  type SimEvent,
  type SkillDef,
  type SpeciesDef,
  type StarterCreatureSpec,
  type WuXingRelation,
} from '../../src/sim/index';
import type { DomSnapshot } from './probe';

export const DEFAULT_STARTER_PARTY: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

export const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  up: 'ArrowUp',
  down: 'ArrowDown',
  left: 'ArrowLeft',
  right: 'ArrowRight',
};

const DIRECTIONS: readonly Direction[] = ['up', 'right', 'down', 'left'];
const DIR_VEC: Readonly<Record<Direction, { readonly dx: number; readonly dy: number }>> = {
  up: { dx: 0, dy: -1 },
  right: { dx: 1, dy: 0 },
  down: { dx: 0, dy: 1 },
  left: { dx: -1, dy: 0 },
};

const WUXING_ADVANTAGE: Readonly<Record<Element, Element>> = {
  metal: 'wood',
  wood: 'earth',
  earth: 'water',
  water: 'fire',
  fire: 'metal',
};

const MAX_PLAYER_ACTIVE_SKILL_SLOTS = 3;
const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((sk) => [sk.id, sk]),
);
const ACTIVE_BACK_SNIPE_SKILL_IDS: ReadonlySet<string> = new Set(
  CONTENT_PACK.skills
    .filter(
      (sk) =>
        sk.trigger === 'active' &&
        sk.target === 'enemy_active' &&
        sk.rowTarget === 'back',
    )
    .map((sk) => sk.id),
);

interface BackSnipeUnitCastCheckLike {
  readonly uid?: string;
  readonly hp?: number;
  readonly maxHp?: number;
  readonly charge?: number;
  readonly weakness?: number;
  readonly statuses?: ReadonlyArray<
    { readonly id?: string; readonly stacks?: number } | null | undefined
  >;
}

function readStatusStacksForBackSnipeCastCheck(
  unit: BackSnipeUnitCastCheckLike | null | undefined,
  statusId: string,
): number {
  if (unit == null) {
    return 0;
  }
  if (statusId === 'weakness') {
    return typeof unit.weakness === 'number' && Number.isFinite(unit.weakness) && unit.weakness > 0
      ? Math.min(5, Math.floor(unit.weakness))
      : 0;
  }
  if (!Array.isArray(unit.statuses)) {
    return 0;
  }
  let total = 0;
  for (let i = 0; i < unit.statuses.length; i += 1) {
    const st = unit.statuses[i];
    if (
      st != null &&
      st.id === statusId &&
      typeof st.stacks === 'number' &&
      Number.isFinite(st.stacks) &&
      st.stacks > 0
    ) {
      total = Math.min(99, total + Math.floor(st.stacks));
    }
  }
  return total;
}

function isActiveBackSnipeSkillCastableNow(
  activeMember: BackSnipeUnitCastCheckLike,
  def: SkillDef,
  skillCooldowns: Readonly<Record<string, number>> | null | undefined,
  firstLivingBackEnemy: BackSnipeUnitCastCheckLike | null,
): boolean {
  if (def.trigger !== 'active') {
    return false;
  }
  if (
    skillCooldowns != null &&
    typeof skillCooldowns === 'object' &&
    !Array.isArray(skillCooldowns) &&
    typeof activeMember.uid === 'string' &&
    activeMember.uid.length > 0
  ) {
    const cdKey = `${activeMember.uid}:${def.id}`;
    if (Object.prototype.hasOwnProperty.call(skillCooldowns, cdKey)) {
      const rawCd = skillCooldowns[cdKey];
      if (
        rawCd !== undefined &&
        rawCd !== null &&
        (typeof rawCd !== 'number' || !Number.isFinite(rawCd) || Math.floor(rawCd) > 0)
      ) {
        return false;
      }
    }
  }

  const cost = def.cost != null && typeof def.cost === 'object' ? def.cost : undefined;
  if (cost === undefined || cost.type === 'none') {
    return true;
  }
  if (typeof cost.amount !== 'number' || !Number.isFinite(cost.amount)) {
    return false;
  }
  if (cost.type === 'cooldown') {
    return true;
  }
  const costAmount = cost.amount > 0 ? Math.floor(cost.amount) : 0;
  if (costAmount <= 0) {
    return true;
  }
  switch (cost.type) {
    case 'charge':
      return (
        typeof activeMember.charge === 'number' &&
        Number.isFinite(activeMember.charge) &&
        activeMember.charge >= costAmount
      );
    case 'stacks': {
      const statusId = typeof cost.statusId === 'string' ? cost.statusId.trim() : '';
      if (statusId.length > 0 && cost.from !== undefined) {
        const holder = cost.from === 'self' ? activeMember : firstLivingBackEnemy;
        return readStatusStacksForBackSnipeCastCheck(holder, statusId) >= costAmount;
      }
      return (
        typeof activeMember.charge === 'number' &&
        Number.isFinite(activeMember.charge) &&
        activeMember.charge >= costAmount
      );
    }
    case 'hp_pct': {
      if (
        typeof activeMember.maxHp !== 'number' ||
        !Number.isFinite(activeMember.maxHp) ||
        activeMember.maxHp <= 0 ||
        typeof activeMember.hp !== 'number' ||
        !Number.isFinite(activeMember.hp) ||
        activeMember.hp <= 0
      ) {
        return false;
      }
      const clampedBp = Math.min(10000, costAmount);
      const hpCost = Math.max(1, Math.floor((activeMember.maxHp * clampedBp) / 10000));
      return activeMember.hp > hpCost;
    }
    default:
      return true;
  }
}
const RELIC_BY_ID: ReadonlyMap<string, RelicDef> = new Map(
  CONTENT_PACK.relics.map((rel) => [rel.id, rel]),
);
const AFFIX_BY_ID: ReadonlyMap<string, AffixDef> = new Map(
  CONTENT_PACK.affixes.map((aff) => [aff.id, aff]),
);
const SPECIES_BY_ID: ReadonlyMap<string, SpeciesDef> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp]),
);
const SPECIES_RARITY_BY_ID: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.rarity]),
);
const SPECIES_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.name]),
);

export interface ShadowRunModeOptions {
  readonly browserModes?: BrowserRunModeFlags;
  readonly prevState?: Parameters<typeof buildBrowserRunModeLoadoutPatch>[1];
  readonly shrineChoiceMode?: boolean;
  readonly sanctuaryMode?: boolean;
  readonly vaultMode?: boolean;
  readonly trapMode?: boolean;
  readonly floorThemeMode?: boolean;
  readonly dedupeFloorEncounters?: boolean;
  readonly battleRewardMode?: boolean;
  readonly relicSynergyMode?: boolean;
  readonly eliteTrialMode?: boolean;
  readonly altarMode?: boolean;
  readonly secretRoomMode?: boolean;
}

const MODE_QUERY_KEYS: ReadonlyArray<readonly [BrowserMatureModeKey, string]> = [
  ['shrineChoiceMode', 'shrine'],
  ['sanctuaryMode', 'sanctuary'],
  ['vaultMode', 'vault'],
  ['trapMode', 'trap'],
  ['floorThemeMode', 'floorTheme'],
  ['dedupeFloorEncounters', 'dedupe'],
  ['battleRewardMode', 'battleReward'],
  ['relicSynergyMode', 'relicSynergy'],
  ['eliteTrialMode', 'eliteTrial'],
  ['altarMode', 'altar'],
  ['secretRoomMode', 'secretRoom'],
];

/**
 * Serializes `BrowserRunModeFlags` into minimal URL query params (without leading `?`/`&`)
 * that round-trip 1:1 through `resolveBrowserRunModeFlags` in `ExploreScene.ts`.
 * Returns `""` for default 11-mode browser entry so `/` stays query-free.
 */
export function serializeBrowserRunModeQuery(
  flags: BrowserRunModeFlags,
  extra?: { readonly altarMode?: boolean; readonly secretRoomMode?: boolean },
): string {
  const parts: string[] = [];
  if (flags.legacy) {
    parts.push('legacy=1');
  }
  const baseDefault = !flags.legacy;
  for (const [modeKey, queryKey] of MODE_QUERY_KEYS) {
    const val =
      modeKey === 'altarMode' && extra?.altarMode !== undefined
        ? extra.altarMode
        : modeKey === 'secretRoomMode' && extra?.secretRoomMode !== undefined
          ? extra.secretRoomMode
          : flags[modeKey];
    if (val !== baseDefault) {
      parts.push(`${queryKey}=${val ? '1' : '0'}`);
    }
  }
  return parts.join('&');
}

function resolveEffectiveShadowModes(options?: ShadowRunModeOptions): BrowserRunModeFlags {
  const base = options?.browserModes ?? DEFAULT_BROWSER_RUN_MODE_FLAGS;
  const overrides: Partial<Record<BrowserMatureModeKey, boolean>> = {
    ...base.explicitOverrides,
  };
  let mutated = false;
  for (const [modeKey] of MODE_QUERY_KEYS) {
    const explicit = options?.[modeKey];
    if (explicit !== undefined) {
      overrides[modeKey] = explicit;
      mutated = true;
    }
  }
  if (!mutated) {
    return base;
  }
  return {
    legacy: base.legacy,
    shrineChoiceMode: overrides.shrineChoiceMode ?? base.shrineChoiceMode,
    sanctuaryMode: overrides.sanctuaryMode ?? base.sanctuaryMode,
    vaultMode: overrides.vaultMode ?? base.vaultMode,
    trapMode: overrides.trapMode ?? base.trapMode,
    floorThemeMode: overrides.floorThemeMode ?? base.floorThemeMode,
    dedupeFloorEncounters: overrides.dedupeFloorEncounters ?? base.dedupeFloorEncounters,
    battleRewardMode: overrides.battleRewardMode ?? base.battleRewardMode,
    relicSynergyMode: overrides.relicSynergyMode ?? base.relicSynergyMode,
    eliteTrialMode: overrides.eliteTrialMode ?? base.eliteTrialMode,
    altarMode: overrides.altarMode ?? base.altarMode,
    secretRoomMode: overrides.secretRoomMode ?? base.secretRoomMode,
    explicitOverrides: overrides as BrowserRunModeOverrides,
  };
}

export function createShadowRun(
  seed: number,
  maxFloors: number,
  options?: ShadowRunModeOptions,
): RunState {
  const effectiveModes = resolveEffectiveShadowModes(options);
  const modePatch = buildBrowserRunModeLoadoutPatch(effectiveModes, options?.prevState);
  return createRun(seed, {
    starterParty: DEFAULT_STARTER_PARTY,
    maxFloors,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    ...modePatch,
  });
}

export function createShadowRunFromMeta(
  seed: number,
  maxFloors: number,
  meta: MetaProgress | null,
  options?: ShadowRunModeOptions,
): RunState {
  if (meta === null) {
    return createShadowRun(seed, maxFloors, options);
  }
  const effectiveModes = resolveEffectiveShadowModes(options);
  const modePatch = buildBrowserRunModeLoadoutPatch(effectiveModes, options?.prevState);
  const loadout = buildHubRunLoadout(meta, CONTENT_PACK, {
    maxFloors,
    rollStarterAffixes: true,
    ...modePatch,
  });
  return createRun(seed, loadout);
}

export function stepShadow(state: RunState, input: SimInput): RunState {
  return step(state, input, CONTENT_PACK);
}

/**
 * [R68 / R76-1] Mirrors `ExploreScene.dispatch` (`src/scenes/ExploreScene.ts:13887-13943`) for
 * Core `[R161-Play-2]` declined Elite Trial anti-repop:
 * - Leaving an Elite Trial (`choose_elite_trial(leave)`) records its canonical decline key;
 * - Accepting (`choose_elite_trial(accept)`) clears that key;
 * - Walking (`move`) back onto a previously declined Elite Trial tile automatically issues the
 *   same follow-up `choose_elite_trial(leave)` step (advancing `tick` by +2 and clearing
 *   `pendingEliteTrialId`), while intentional `interact` (`[E]`/`Enter`) still re-opens it;
 * - Preserves filtered move events alongside `autoLeft.lastEvents` in `stepEvents` so telemetry
 *   counters (`corrodeTideSurges`, `trapsTriggered`, etc.) stay intact on pass-through steps.
 */
export function stepShadowWithSceneMirrors(
  prevState: RunState,
  input: SimInput,
  declinedEliteTrialKeys?: Set<string>,
): {
  readonly nextState: RunState;
  readonly stepEvents: readonly SimEvent[];
  readonly autoSuppressedEliteTrial: boolean;
} {
  const prevPendingEliteTrialKey =
    declinedEliteTrialKeys instanceof Set &&
    (input.type === 'choose_elite_trial' || input.type === 'move')
      ? resolvePendingEliteTrialDeclineKey(prevState)
      : null;
  const steppedState = step(prevState, input, CONTENT_PACK);
  if (
    declinedEliteTrialKeys instanceof Set &&
    (input.type === 'restart' ||
      steppedState.floor !== prevState.floor ||
      steppedState.lastEvents.some((ev) => ev != null && ev.type === 'floor_descended'))
  ) {
    // Matches `ExploreScene.launchHubRun` (:12028) on `restart` and
    // `ExploreScene.clearTransientFloorAndBattleRefs` (:14576 -> :24655) on `floor_descended`.
    declinedEliteTrialKeys.clear();
  }
  if (input.type === 'choose_elite_trial' && declinedEliteTrialKeys instanceof Set) {
    const resolvedTrial = findResolvedEliteTrialChoiceEvent(steppedState);
    if (resolvedTrial !== null && resolvedTrial.choice === 'leave') {
      const declineKey =
        resolveEliteTrialDeclineKeyAtPos(steppedState, resolvedTrial.eliteTrialId) ??
        prevPendingEliteTrialKey;
      recordDeclinedEliteTrialKey(declinedEliteTrialKeys, declineKey);
    } else if (
      input.choice === 'accept' &&
      prevPendingEliteTrialKey !== null &&
      resolvePendingEliteTrialDeclineKey(steppedState) === null
    ) {
      declinedEliteTrialKeys.delete(prevPendingEliteTrialKey);
    }
  } else if (
    input.type === 'move' &&
    prevPendingEliteTrialKey === null &&
    declinedEliteTrialKeys instanceof Set &&
    declinedEliteTrialKeys.size > 0
  ) {
    const pendingKey = resolvePendingEliteTrialDeclineKey(steppedState);
    if (
      pendingKey !== null &&
      declinedEliteTrialKeys.has(pendingKey) &&
      !hasBlockingHigherPriorityExploreOffer(steppedState) &&
      hasEnteredEliteTrialEvent(steppedState.lastEvents, steppedState.pendingEliteTrialId)
    ) {
      const autoLeft = step(
        steppedState,
        { type: 'choose_elite_trial', choice: 'leave' },
        CONTENT_PACK,
      );
      const autoLeftResolved = findResolvedEliteTrialChoiceEvent(autoLeft);
      if (
        autoLeft.phase === 'explore' &&
        autoLeftResolved !== null &&
        autoLeftResolved.choice === 'leave' &&
        resolvePendingEliteTrialDeclineKey(autoLeft) === null
      ) {
        const suppressedMoveEvents = filterSuppressedEliteTrialMoveEvents(steppedState.lastEvents);
        return {
          nextState: autoLeft,
          stepEvents: [...suppressedMoveEvents, ...autoLeft.lastEvents],
          autoSuppressedEliteTrial: true,
        };
      }
    }
  }
  return {
    nextState: steppedState,
    stepEvents: steppedState.lastEvents,
    autoSuppressedEliteTrial: false,
  };
}

export function hashShadow(state: RunState): string {
  return stateHash(state);
}

export function getWuXingMatchup(attacker: Element, defender: Element): WuXingRelation {
  if (WUXING_ADVANTAGE[attacker] === defender) {
    return 'advantage';
  }
  if (WUXING_ADVANTAGE[defender] === attacker) {
    return 'disadvantage';
  }
  return 'neutral';
}

export interface ActiveSkillSlot {
  readonly slotPosition: 0 | 1 | 2;
  readonly keyCode: 'KeyJ' | 'KeyK' | 'KeyL';
  readonly skillId: string;
  readonly skillIndex: number;
  readonly def: SkillDef | undefined;
  readonly rowTarget: 'front' | 'back' | undefined;
}

/**
 * Mirrors `src/ui/liveAdapter.ts:projectUnitSkills` active skill filtering and J/K/L key mapping.
 */
export function getActiveSkillSlots(unit: CreatureInstance): readonly ActiveSkillSlot[] {
  const keys: readonly ('KeyJ' | 'KeyK' | 'KeyL')[] = ['KeyJ', 'KeyK', 'KeyL'];
  const rawSkillIds = Array.isArray(unit.skillIds) ? unit.skillIds : [];
  const candidates: readonly { readonly skillId: string; readonly rawIndex: number }[] =
    rawSkillIds.length > 0
      ? rawSkillIds.flatMap((skillId, rawIndex) =>
          typeof skillId === 'string' && skillId.trim().length > 0 ? [{ skillId, rawIndex }] : [],
        )
      : [
          { skillId: 'basic_strike', rawIndex: 0 },
          { skillId: 'probe_weakness', rawIndex: 1 },
        ];

  const slots: ActiveSkillSlot[] = [];
  for (const { skillId, rawIndex } of candidates) {
    const def = SKILL_BY_ID.get(skillId);
    if (def !== undefined && def.trigger !== 'active') {
      continue;
    }
    if (slots.length >= 3) {
      break;
    }
    const pos = slots.length as 0 | 1 | 2;
    const keyCode = keys[pos]!;
    slots.push({
      slotPosition: pos,
      keyCode,
      skillId,
      skillIndex: rawIndex,
      def,
      rowTarget: def?.rowTarget,
    });
  }
  return slots;
}

/**
 * Mirrors `src/scenes/sceneHelpers.ts:resolveSkillDispatchTargetIndex`.
 */
export function resolveSkillDispatchTargetIndex(input: {
  readonly skillRowTarget?: 'front' | 'back';
  readonly selectedTargetIndex: number;
  readonly hasManualTargetSelection: boolean;
}): number | undefined {
  if (!input.hasManualTargetSelection && input.skillRowTarget === 'back') {
    return undefined;
  }
  return input.selectedTargetIndex;
}

/**
 * Mirrors `src/scenes/sceneHelpers.ts:shouldOpenPactReplaceModal`.
 */
export function shouldOpenPactReplaceModal(input: {
  readonly phase: RunState['phase'];
  readonly partySize: number;
  readonly partyMaxSize?: number;
  readonly hasLivingActiveMember: boolean;
  readonly hasLivingEnemy: boolean;
  readonly pactConditionMet: boolean;
  readonly pactAttempts: number;
  readonly maxPactAttempts: number;
}): boolean {
  const cap = input.partyMaxSize ?? 3;
  return (
    input.phase === 'battle' &&
    input.partySize >= cap &&
    input.hasLivingActiveMember &&
    input.hasLivingEnemy &&
    input.pactConditionMet &&
    input.pactAttempts < input.maxPactAttempts
  );
}

function rarityRank(rarity: Rarity | undefined): number {
  if (rarity === 'boss') return 4;
  if (rarity === 'rare') return 3;
  if (rarity === 'uncommon') return 2;
  return 1;
}

/**
 * Exact 1:1 mirror of `src/scenes/ExploreScene.ts:resolveDuplicateAwarePactReplaceSlot` (`eb25a0a`)
 * + `src/scenes/sceneHelpers.ts:resolveRecommendedPactReplaceSlot`:
 * 1. If a non-living-active duplicate of `targetSpeciesId` exists, pick the best duplicate
 *    (fainted > lower exact BigInt HP ratio > lower rarity > higher slotIndex).
 * 2. Else if ONLY the living active combatant matches `targetSpeciesId`, return `-1`
 *    (`[0] 仅结契入谱` — never sacrifice a distinct bench species for an active duplicate).
 * 3. Else pick first fainted slot, else weakest bench slot (lowest rarity, lowest exact
 *    BigInt HP ratio, highest slotIndex).
 */
export function resolveEngineExpectedPactReplaceSlot(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetSpeciesId?: string,
): number {
  if (!Array.isArray(members)) {
    return -1;
  }
  const normalizedTarget = typeof targetSpeciesId === 'string' ? targetSpeciesId.trim() : '';

  if (normalizedTarget.length > 0) {
    let bestDupIdx = -1;
    let bestDupFainted = false;
    let bestDupHp = 0;
    let bestDupMaxHp = 1;
    let bestDupRarityRank = Number.MAX_SAFE_INTEGER;
    let hasLivingActiveDuplicate = false;

    for (let idx = 0; idx < members.length; idx += 1) {
      const member = members[idx];
      if (member == null) continue;
      if (member.speciesId !== normalizedTarget) continue;
      if (idx === activeIndex && member.hp > 0) {
        hasLivingActiveDuplicate = true;
        continue;
      }

      const safeMaxHp = Number.isFinite(member.maxHp) ? Math.max(1, Math.floor(member.maxHp)) : 1;
      const isFainted = !(member.hp > 0);
      const safeHp = Number.isFinite(member.hp)
        ? Math.max(0, Math.floor(member.hp))
        : member.hp === Number.POSITIVE_INFINITY
          ? safeMaxHp
          : 0;
      const rank = rarityRank(SPECIES_RARITY_BY_ID.get(member.speciesId));

      let isBetter = false;
      if (bestDupIdx === -1) {
        isBetter = true;
      } else if (isFainted !== bestDupFainted) {
        isBetter = isFainted;
      } else {
        const curRatioCross = BigInt(safeHp) * BigInt(bestDupMaxHp);
        const bestRatioCross = BigInt(bestDupHp) * BigInt(safeMaxHp);
        if (curRatioCross !== bestRatioCross) {
          isBetter = curRatioCross < bestRatioCross;
        } else if (rank !== bestDupRarityRank) {
          isBetter = rank < bestDupRarityRank;
        } else {
          isBetter = idx > bestDupIdx;
        }
      }

      if (isBetter) {
        bestDupIdx = idx;
        bestDupFainted = isFainted;
        bestDupHp = safeHp;
        bestDupMaxHp = safeMaxHp;
        bestDupRarityRank = rank;
      }
    }

    if (bestDupIdx !== -1) {
      return bestDupIdx;
    }
    if (hasLivingActiveDuplicate) {
      return -1;
    }
  }

  const firstFainted = members.findIndex((m) => m != null && !(m.hp > 0));
  if (firstFainted !== -1) {
    return firstFainted;
  }
  let weakestIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHp = 0;
  let weakestMaxHp = 1;

  for (let idx = 0; idx < members.length; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = members[idx];
    if (member == null) {
      continue;
    }
    const rank = rarityRank(SPECIES_RARITY_BY_ID.get(member.speciesId));
    const safeMaxHp = Number.isFinite(member.maxHp) ? Math.max(1, Math.floor(member.maxHp)) : 1;
    const safeHp = Number.isFinite(member.hp)
      ? Math.max(0, Math.floor(member.hp))
      : member.hp === Number.POSITIVE_INFINITY
        ? safeMaxHp
        : 0;
    let isLower = false;
    if (weakestIdx === -1) {
      isLower = true;
    } else if (rank !== weakestRank) {
      isLower = rank < weakestRank;
    } else {
      const curRatioCross = BigInt(safeHp) * BigInt(weakestMaxHp);
      const bestRatioCross = BigInt(weakestHp) * BigInt(safeMaxHp);
      if (curRatioCross !== bestRatioCross) {
        isLower = curRatioCross < bestRatioCross;
      } else {
        isLower = idx > weakestIdx;
      }
    }
    if (isLower) {
      weakestIdx = idx;
      weakestRank = rank;
      weakestHp = safeHp;
      weakestMaxHp = safeMaxHp;
    }
  }
  return weakestIdx;
}

/**
 * Bot tactical replacement choice for full-party (3/3) pact replacement modal:
 * returns `-1` (Codex-only `[0]` bind) when a full 3-member squad is alive,
 * healthy (`hp / maxHp >= 0.45`), and strictly higher rarity than `targetSpeciesId`;
 * otherwise mirrors `resolveEngineExpectedPactReplaceSlot` (`eb25a0a` living-active
 * duplicate -> `-1`, else non-living-active duplicate, else fainted/weakest bench).
 */
export function resolveRecommendedPactReplaceSlot(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetSpeciesId?: string,
): number {
  if (!Array.isArray(members)) {
    return -1;
  }
  const normalizedTarget = typeof targetSpeciesId === 'string' ? targetSpeciesId.trim() : '';

  if (normalizedTarget.length > 0 && members.length >= 3) {
    const targetRarity = SPECIES_RARITY_BY_ID.get(normalizedTarget);
    if (targetRarity !== undefined) {
      const targetRank = rarityRank(targetRarity);
      let allHealthyHigherRarity = true;
      for (let i = 0; i < members.length; i += 1) {
        const m = members[i];
        if (m == null) {
          allHealthyHigherRarity = false;
          break;
        }
        const safeMaxHp = Number.isFinite(m.maxHp) ? Math.max(1, Math.floor(m.maxHp)) : 1;
        const safeHp = Number.isFinite(m.hp)
          ? Math.max(0, Math.floor(m.hp))
          : m.hp === Number.POSITIVE_INFINITY
            ? safeMaxHp
            : 0;
        if (
          !(safeHp > 0 && safeHp / safeMaxHp >= 0.45 && rarityRank(SPECIES_RARITY_BY_ID.get(m.speciesId)) > targetRank)
        ) {
          allHealthyHigherRarity = false;
          break;
        }
      }
      if (allHealthyHigherRarity) {
        return -1;
      }
    }
  }

  return resolveEngineExpectedPactReplaceSlot(members, activeIndex, targetSpeciesId);
}

/**
 * Mirrors `src/scenes/ExploreScene.ts:hasAutoBackRowSnipeDivergence` (`[R105-Play-1]` + `[R110-5]` `b5401963`):
 * returns true when an unlocked front-row foe is highlighted alongside a living back-row foe while
 * at least one of the active party unit's first 3 active slots (`[J]/[K]/[L]`) holds an
 * `ACTIVE_BACK_SNIPE_SKILL_IDS` skill that is currently castable (`cooldown`, `charge`, `stacks`,
 * `hp_pct`), causing the 1st `[Tab]` keypress to lock the highlighted front-row foe in place.
 */
export function hasAutoBackRowSnipeDivergence(
  state:
    | Readonly<
        Pick<RunState, 'party'> & {
          readonly battle?: Pick<NonNullable<RunState['battle']>, 'skillCooldowns'> | null;
        }
      >
    | null
    | undefined,
  enemies: ReadonlyArray<
    (BackSnipeUnitCastCheckLike & { readonly row?: 'front' | 'back' }) | null | undefined
  >,
  selectedIndex: number,
  hasManualTargetSelection: boolean,
): boolean {
  if (hasManualTargetSelection) {
    return false;
  }
  const currentTarget = enemies[selectedIndex];
  if (
    currentTarget == null ||
    typeof currentTarget.hp !== 'number' ||
    !Number.isFinite(currentTarget.hp) ||
    currentTarget.hp <= 0 ||
    currentTarget.row !== 'front'
  ) {
    return false;
  }
  let firstLivingBackEnemy: BackSnipeUnitCastCheckLike | null = null;
  for (let i = 0; i < enemies.length; i += 1) {
    if (i === selectedIndex) {
      continue;
    }
    const foe = enemies[i];
    if (
      foe != null &&
      typeof foe.hp === 'number' &&
      Number.isFinite(foe.hp) &&
      foe.hp > 0 &&
      foe.row === 'back'
    ) {
      firstLivingBackEnemy = foe;
      break;
    }
  }
  if (firstLivingBackEnemy === null) {
    return false;
  }
  const members = state?.party?.members;
  const activeIdx = state?.party?.activeIndex;
  if (
    !Array.isArray(members) ||
    typeof activeIdx !== 'number' ||
    !Number.isInteger(activeIdx) ||
    activeIdx < 0 ||
    activeIdx >= members.length
  ) {
    return false;
  }
  const activeMember = members[activeIdx];
  if (
    activeMember == null ||
    typeof activeMember.hp !== 'number' ||
    !Number.isFinite(activeMember.hp) ||
    activeMember.hp <= 0 ||
    !Array.isArray(activeMember.skillIds)
  ) {
    return false;
  }
  const skillCooldowns = state?.battle?.skillCooldowns;
  let activeSlotIdx = 0;
  for (let i = 0; i < activeMember.skillIds.length; i += 1) {
    const skillId = activeMember.skillIds[i];
    if (typeof skillId !== 'string' || skillId.trim().length === 0) {
      continue;
    }
    const def = SKILL_BY_ID.get(skillId);
    if (def !== undefined && def.trigger !== 'active') {
      continue;
    }
    if (activeSlotIdx >= MAX_PLAYER_ACTIVE_SKILL_SLOTS) {
      break;
    }
    activeSlotIdx += 1;
    if (
      def !== undefined &&
      ACTIVE_BACK_SNIPE_SKILL_IDS.has(skillId) &&
      isActiveBackSnipeSkillCastableNow(activeMember, def, skillCooldowns, firstLivingBackEnemy)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Computes exact `[Tab]` keypresses required by live `ExploreScene.cycleBattleTarget()` (`[R105-Play-1]` + `[R110-5]`)
 * to lock `desiredIdx` with `hasManualTargetSelection = true` starting from `(currentIdx, hasManualTargetSelection)`.
 */
export function computeBattleTabPresses(
  state:
    | Readonly<
        Pick<RunState, 'party'> & {
          readonly battle?: Pick<NonNullable<RunState['battle']>, 'skillCooldowns'> | null;
        }
      >
    | null
    | undefined,
  enemies: ReadonlyArray<
    (BackSnipeUnitCastCheckLike & { readonly row?: 'front' | 'back' }) | null | undefined
  >,
  currentIdx: number,
  desiredIdx: number,
  hasManualTargetSelection: boolean,
): number {
  const livingIndices: number[] = [];
  for (let i = 0; i < enemies.length; i += 1) {
    const foe = enemies[i];
    if (foe != null && typeof foe.hp === 'number' && Number.isFinite(foe.hp) && foe.hp > 0) {
      livingIndices.push(i);
    }
  }
  if (livingIndices.length === 0) {
    return 0;
  }
  const curPos = livingIndices.indexOf(currentIdx);
  const dstPos = livingIndices.indexOf(desiredIdx);
  if (curPos < 0 || dstPos < 0) {
    return 0;
  }
  const firstTabLocksCurrent = hasAutoBackRowSnipeDivergence(
    state,
    enemies,
    currentIdx,
    hasManualTargetSelection,
  );
  if (desiredIdx === currentIdx) {
    if (hasManualTargetSelection || livingIndices.length < 2) {
      return 0;
    }
    return firstTabLocksCurrent ? 1 : livingIndices.length;
  }
  const cycleSteps = (dstPos - curPos + livingIndices.length) % livingIndices.length;
  return cycleSteps + (firstTabLocksCurrent ? 1 : 0);
}

/**
 * Mirrors `ExploreScene.ts` battle target selection & recent-switch tracking.
 */
export class BattleUiMirror {
  public selectedTargetIndex = 0;
  public hasManualTargetSelection = false;
  public lastActionWasSwitch = false;

  public reset(): void {
    this.selectedTargetIndex = 0;
    this.hasManualTargetSelection = false;
    this.lastActionWasSwitch = false;
  }

  public resolveSelectedTargetIndex(battle: BattleState | null | undefined): number {
    if (battle == null || !Array.isArray(battle.enemies) || battle.enemies.length === 0) {
      this.selectedTargetIndex = 0;
      this.hasManualTargetSelection = false;
      return 0;
    }
    // Mirror `@mon-core [R64-1]` + `[R66-3b]`: guard sparse/null enemy entries and clear stale
    // manual target lock when fewer than 2 living foes remain (so Phase-2/3 boss summons restore auto-snipe).
    let livingFoeCount = 0;
    for (let i = 0; i < battle.enemies.length; i += 1) {
      const foe = battle.enemies[i];
      if (foe != null && foe.hp > 0) {
        livingFoeCount += 1;
      }
    }
    if (livingFoeCount < 2) {
      this.hasManualTargetSelection = false;
    }
    const current = battle.enemies[this.selectedTargetIndex];
    if (current != null && current.hp > 0) {
      return this.selectedTargetIndex;
    }
    const livingFrontIdx = battle.enemies.findIndex((e) => e != null && e.hp > 0 && e.row === 'front');
    const firstLivingIdx = battle.enemies.findIndex((e) => e != null && e.hp > 0);
    const nextIdx = livingFrontIdx >= 0 ? livingFrontIdx : firstLivingIdx >= 0 ? firstLivingIdx : 0;
    this.selectedTargetIndex = nextIdx;
    this.hasManualTargetSelection = false;
    return nextIdx;
  }
}

export interface BotActionPlan {
  readonly keys: readonly string[];
  readonly simInput: SimInput;
  readonly expectsPactReplaceModal?: boolean;
  readonly reason: string;
}

function getStatusStacks(unit: CreatureInstance | undefined, statusId: string): number {
  if (unit == null) {
    return 0;
  }
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  if (!Array.isArray(unit.statuses)) {
    return 0;
  }
  let total = 0;
  const statuses = Array.isArray(unit.statuses) ? unit.statuses : [];
  for (const st of statuses) {
    if (st != null && st.id === statusId) {
      total += st.stacks;
    }
  }
  return total;
}

function previewSkillCast(
  state: RunState,
  slot: ActiveSkillSlot,
  selectedTargetIndex: number,
  hasManualTarget: boolean,
): RunState | null {
  // Authoritative legality check against pure sim (accounts for cooldowns, charge, stacks,
  // HP costs including modify_self_hp_cost_bp relics, and status locks without manual drift).
  const targetIndex = resolveSkillDispatchTargetIndex({
    ...(slot.rowTarget !== undefined ? { skillRowTarget: slot.rowTarget } : {}),
    selectedTargetIndex,
    hasManualTargetSelection: hasManualTarget,
  });
  const testInput: SimInput = {
    type: 'use_skill',
    skillIndex: slot.skillIndex,
    ...(targetIndex !== undefined ? { targetIndex } : {}),
  };
  const preview = step(state, testInput, CONTENT_PACK);
  if (preview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
    return null;
  }
  return preview;
}

function computeRelicAndAffixPactBonusBp(
  state: RunState,
  preRead?: {
    readonly eliteTrialId?: unknown;
    readonly partyMembers?: readonly (CreatureInstance | undefined)[];
    readonly partyLivingMask?: readonly boolean[];
    readonly activePartyIndex?: number;
  },
): number {
  const MAX_PACT_BONUS_BP = 5000;
  const ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP = 1500;
  let bonusBp = 0;
  const safeRelics = Array.isArray(state.relics)
    ? state.relics.filter((r): r is RelicInstance => r != null)
    : [];
  for (const relic of safeRelics) {
    if (!relic.active) {
      continue;
    }
    const def = RELIC_BY_ID.get(relic.id);
    if (def === undefined) {
      continue;
    }
    const trigs = def.downside !== undefined ? [...def.effects, def.downside] : def.effects;
    for (const trig of trigs) {
      if (trig.hook === 'on_pact_calc' && trig.op.op === 'modify_pact_bp') {
        const val = Number.isFinite(trig.op.value) ? Math.floor(trig.op.value) : 0;
        bonusBp += Math.max(-MAX_PACT_BONUS_BP, Math.min(MAX_PACT_BONUS_BP, val));
      }
    }
  }
  const hasPreReadParty = preRead !== undefined && preRead.partyMembers !== undefined;
  const partySnap = hasPreReadParty ? undefined : state.party;
  const members = hasPreReadParty ? preRead.partyMembers! : readPartyMembers(partySnap);
  const rawActiveIdx =
    preRead !== undefined && preRead.activePartyIndex !== undefined
      ? preRead.activePartyIndex
      : partySnap?.activeIndex;
  const activeIdx =
    typeof rawActiveIdx === 'number' &&
    Number.isInteger(rawActiveIdx) &&
    rawActiveIdx >= 0 &&
    rawActiveIdx < members.length
      ? rawActiveIdx
      : -1;
  const activeMember = activeIdx >= 0 ? members[activeIdx] : undefined;
  const activeMemberAlive =
    activeMember != null &&
    (preRead?.partyLivingMask !== undefined
      ? preRead.partyLivingMask[activeIdx] === true
      : isLivingFiniteHp(activeMember.hp));
  if (activeMemberAlive && activeMember != null && Array.isArray(activeMember.affixes)) {
    for (const affixId of activeMember.affixes) {
      const affixDef = AFFIX_BY_ID.get(affixId);
      const val = affixDef?.statMod?.pactBonusBp;
      if (val !== undefined && Number.isFinite(val)) {
        bonusBp += Math.max(-MAX_PACT_BONUS_BP, Math.min(MAX_PACT_BONUS_BP, Math.floor(val)));
      }
    }
  }
  if (state.relicSynergyMode === true) {
    bonusBp += evaluateRelicSynergiesReadOnly(safeRelics, CONTENT_PACK).bonuses.pactBonusBp;
  }
  // Mirror `src/sim/battle/relics.ts` (`computeRelicCombatProfile` clamp FIRST) then
  // `src/sim/battle/combat.ts` (`getEliteTrialPactBonusBp` add high_bond_sigil + clamp again).
  bonusBp = Math.max(-MAX_PACT_BONUS_BP, Math.min(MAX_PACT_BONUS_BP, bonusBp));
  const rawEliteTrialId =
    preRead !== undefined && 'eliteTrialId' in preRead
      ? preRead.eliteTrialId
      : state.battle?.eliteTrialId;
  if (
    typeof rawEliteTrialId === 'string' &&
    rawEliteTrialId.length > 0 &&
    state.battle?.eliteTrialRewardKind === 'high_bond_sigil'
  ) {
    bonusBp = Math.max(
      -MAX_PACT_BONUS_BP,
      Math.min(MAX_PACT_BONUS_BP, bonusBp + ELITE_TRIAL_HIGH_BOND_PACT_BONUS_BP),
    );
  }
  return bonusBp;
}

const MAX_BATTLE_ENEMIES_SNAPSHOT = 64;
const MAX_PARTY_MEMBERS_SNAPSHOT = 64;
const MAX_DUNGEON_DIM = 128;
const MAX_DUNGEON_CELLS = 16_384;
const COURTYARD_HEARTH_MAX_COUNT = 3;
const COURTYARD_HEARTH_VIEW_SCAN_LIMIT = 16;
const MAX_MINIMAP_STELE_BRAZIERS = 64;
const STELE_BRAZIER_RAW_SCAN_LIMIT = 256;
const MINIMAP_MAX_SCAN_CELLS = 65_536;
const COURTYARD_HEARTH_DEFAULT_EMBER_RADIUS = 2;
const COURTYARD_HEARTH_DEFAULT_KINDLED_RADIUS = 5;
const COURTYARD_HEARTH_MAX_SAFE_RADIUS = 1_000_000;
const RAW_GRID_COORD_RE = /[（(]\s*-?\d+\s*[,，]\s*-?\d+\s*[)）]/;
const LEGACY_ENCOUNTER_MOVE_COORD_VERB_RE = /(?:追击至|游荡至)/;
const ENCOUNTER_MOVE_WHISPER_RE = /(?:逼近|追近|游荡|股追兵)/;

/**
 * Core `[R149-Play-1]` explore whisper anti-coordinate-leak guard:
 * `encounter_moved` whispers MUST use 8-direction relative bearings + distance and NEVER leak raw
 * `(x, y)` grid coordinates (or legacy `追击至`/`游荡至`), while preserving legitimate player-tile
 * movement (`向东行至 (11, 20)`) and POI-entry whispers (`步入宝库(12,8)`).
 */
export function hasEncounterMoveCoordLeak(whisperText: unknown): boolean {
  if (typeof whisperText !== 'string' || whisperText.length === 0) {
    return false;
  }
  if (LEGACY_ENCOUNTER_MOVE_COORD_VERB_RE.test(whisperText)) {
    return true;
  }
  return ENCOUNTER_MOVE_WHISPER_RE.test(whisperText) && RAW_GRID_COORD_RE.test(whisperText);
}

export interface CourtyardHearthViewParitySummary {
  readonly kindledCount: number;
  readonly embersCount: number;
  readonly maxKindledTurns: number;
  readonly hasRevealedMinimapHearth: boolean;
}

export interface SteleBrazierViewParitySummary {
  readonly hasRevealedMinimapBrazier: boolean;
  readonly projectedCount: number;
}

interface SteleBrazierViewInspection extends SteleBrazierViewParitySummary {
  readonly litCount: number;
}

/**
 * Mirrors `src/ui/liveAdapter.ts:projectCourtyardHearths` + `projectFloorTheme` + `projectDungeon`
 * (`MAX_DUNGEON_DIM = 128`, `MAX_DUNGEON_CELLS = 16384`) AND
 * `src/ui/hud.ts:collectMinimapHearthSnapshots` + `scanMinimapCellsInto` (`R69-B8W R2`).
 * Strictly 1F-only (`safeFloor === 1`), single-read & `try/catch`-hardened against throwing getters,
 * revoked proxies, and sparse arrays (`COURTYARD_HEARTH_VIEW_SCAN_LIMIT = 16`).
 */
export function inspectCourtyardHearthsForView(
  shadowFloor: unknown,
  floorThemeMode: unknown,
  floorTheme: RunState['floorTheme'] | null | undefined,
  dungeon: RunState['dungeon'] | null | undefined,
  preReadRuleId?: { readonly provided: true; readonly value: unknown },
): CourtyardHearthViewParitySummary {
  const empty: CourtyardHearthViewParitySummary = {
    kindledCount: 0,
    embersCount: 0,
    maxKindledTurns: 0,
    hasRevealedMinimapHearth: false,
  };
  const safeFloor =
    typeof shadowFloor === 'number' && Number.isFinite(shadowFloor)
      ? Math.max(1, Math.floor(shadowFloor))
      : 1;
  if (
    safeFloor !== 1 ||
    floorThemeMode !== true ||
    floorTheme == null ||
    typeof floorTheme !== 'object' ||
    dungeon == null ||
    typeof dungeon !== 'object'
  ) {
    return empty;
  }
  let ruleId: unknown;
  let width: unknown;
  let height: unknown;
  let tilesArr: readonly unknown[] | null = null;
  let exploredArr: readonly unknown[] | null = null;
  let visibleArr: readonly unknown[] | null = null;
  let rawHearths: unknown;
  let rawLen: unknown;
  try {
    if (Array.isArray(floorTheme) || Array.isArray(dungeon)) {
      return empty;
    }
    ruleId = preReadRuleId?.provided ? preReadRuleId.value : floorTheme.ruleId;
    if (ruleId !== 'standard_lantern') {
      return empty;
    }
    width = dungeon.width;
    height = dungeon.height;
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > MAX_DUNGEON_DIM ||
      height > MAX_DUNGEON_DIM
    ) {
      return empty;
    }
    const totalCells = width * height;
    if (!Number.isSafeInteger(totalCells) || totalCells > MAX_DUNGEON_CELLS) {
      return empty;
    }
    const rawTiles = dungeon.tiles;
    const rawExplored = dungeon.explored;
    const rawVisible = dungeon.visible;
    tilesArr = Array.isArray(rawTiles) ? rawTiles : null;
    exploredArr = Array.isArray(rawExplored) ? rawExplored : null;
    visibleArr = Array.isArray(rawVisible) ? rawVisible : null;
    rawHearths = floorTheme.courtyardHearths;
    if (!Array.isArray(rawHearths)) {
      return empty;
    }
    rawLen = rawHearths.length;
    if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
      return empty;
    }
  } catch {
    return empty;
  }

  const hudCellLimitOk = width * height > 0 && width * height <= MINIMAP_MAX_SCAN_CELLS;
  const scanLimit = Math.min(rawLen, COURTYARD_HEARTH_VIEW_SCAN_LIMIT);
  let kindledCount = 0;
  let embersCount = 0;
  let maxKindledTurns = 0;
  let hasRevealedMinimapHearth = false;

  for (let i = 0; i < scanLimit; i += 1) {
    try {
      if (!Object.prototype.hasOwnProperty.call(rawHearths, i)) {
        continue;
      }
      const h = (rawHearths as readonly unknown[])[i];
      if (h == null || typeof h !== 'object' || Array.isArray(h)) {
        continue;
      }
      const rec = h as Record<string, unknown>;
      const rawPos = rec.pos;
      if (rawPos == null || typeof rawPos !== 'object' || Array.isArray(rawPos)) {
        continue;
      }
      const posRec = rawPos as Record<string, unknown>;
      const rawX = posRec.x;
      const rawY = posRec.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY) ||
        rawX < 0 ||
        rawX >= width ||
        rawY < 0 ||
        rawY >= height
      ) {
        continue;
      }
      const rawState = rec.state;
      if (rawState !== 'dim' && rawState !== 'kindled' && rawState !== 'embers') {
        continue;
      }
      const rawId = rec.id;
      if (typeof rawId === 'string') {
        if (rawId.trim().length === 0) {
          continue;
        }
      } else if (rawId !== undefined) {
        continue;
      }
      // Mirror `liveAdapter.ts:13270-13283`: throwing getters on turnsRemaining/radii skip entry.
      const rawTurns = rec.turnsRemaining;
      void rec.kindledRadius;
      void rec.emberRadius;

      let effectiveState: 'dim' | 'kindled' | 'embers' = rawState;
      let effectiveTurns = 0;
      if (rawState === 'kindled') {
        const flooredTurns =
          typeof rawTurns === 'number' && Number.isFinite(rawTurns) ? Math.floor(rawTurns) : 0;
        if (flooredTurns > 0 && Number.isSafeInteger(flooredTurns)) {
          effectiveTurns = flooredTurns;
        } else {
          effectiveState = 'embers';
        }
      }
      if (effectiveState === 'kindled' && effectiveTurns > 0) {
        kindledCount += 1;
        if (effectiveTurns > maxKindledTurns) {
          maxKindledTurns = effectiveTurns;
        }
      } else if (effectiveState === 'embers') {
        embersCount += 1;
      }

      if (!hasRevealedMinimapHearth && hudCellLimitOk) {
        const idx = rawY * width + rawX;
        const tile = tilesArr !== null ? tilesArr[idx] : undefined;
        const walkable = (tile ?? 'wall') !== 'wall';
        const revealed =
          (visibleArr !== null && visibleArr[idx] === true) ||
          (exploredArr !== null && exploredArr[idx] === true);
        if (walkable && revealed) {
          hasRevealedMinimapHearth = true;
        }
      }
    } catch {
      continue;
    }
  }

  return {
    kindledCount,
    embersCount,
    maxKindledTurns,
    hasRevealedMinimapHearth,
  };
}

/**
 * Mirrors `src/ui/liveAdapter.ts:14131-14174` (`steleBraziers` projection with
 * `MAX_DUNGEON_DIM = 128`, `MAX_DUNGEON_CELLS = 16384`) AND
 * `src/ui/hud.ts:collectMinimapBrazierSnapshots` + `scanMinimapCellsInto` (`R69-B8Y R2`):
 * strictly 2F-only (`safeFloor === 2`, 0 reads of `steleBraziers` on non-2F floors), capped at
 * `MAX_MINIMAP_STELE_BRAZIERS = 64` valid projected entries (`STELE_BRAZIER_RAW_SCAN_LIMIT = 256`
 * sparse-safe raw scan), single-read & `try/catch`-hardened against revoked proxies & throwing getters.
 */
function inspectSteleBraziersForViewInternal(
  shadowFloor: unknown,
  floorThemeMode: unknown,
  floorTheme: RunState['floorTheme'] | null | undefined,
  dungeon: RunState['dungeon'] | null | undefined,
  preReadRuleId?: { readonly provided: true; readonly value: unknown },
): SteleBrazierViewInspection {
  const empty: SteleBrazierViewInspection = {
    hasRevealedMinimapBrazier: false,
    projectedCount: 0,
    litCount: 0,
  };
  const safeFloor =
    typeof shadowFloor === 'number' && Number.isFinite(shadowFloor)
      ? Math.max(1, Math.floor(shadowFloor))
      : 1;
  if (
    safeFloor !== 2 ||
    floorThemeMode !== true ||
    floorTheme == null ||
    typeof floorTheme !== 'object' ||
    dungeon == null ||
    typeof dungeon !== 'object'
  ) {
    return empty;
  }
  let ruleId: unknown;
  let width: unknown;
  let height: unknown;
  let tilesArr: readonly unknown[] | null = null;
  let exploredArr: readonly unknown[] | null = null;
  let visibleArr: readonly unknown[] | null = null;
  let rawBraziers: unknown;
  let rawLen: unknown;
  try {
    if (Array.isArray(floorTheme) || Array.isArray(dungeon)) {
      return empty;
    }
    ruleId = preReadRuleId?.provided ? preReadRuleId.value : floorTheme.ruleId;
    if (ruleId !== 'stele_mist') {
      return empty;
    }
    width = dungeon.width;
    height = dungeon.height;
    if (
      typeof width !== 'number' ||
      typeof height !== 'number' ||
      !Number.isInteger(width) ||
      !Number.isInteger(height) ||
      width <= 0 ||
      height <= 0 ||
      width > MAX_DUNGEON_DIM ||
      height > MAX_DUNGEON_DIM
    ) {
      return empty;
    }
    const totalCells = width * height;
    if (!Number.isSafeInteger(totalCells) || totalCells > MAX_DUNGEON_CELLS) {
      return empty;
    }
    const rawTiles = dungeon.tiles;
    const rawExplored = dungeon.explored;
    const rawVisible = dungeon.visible;
    tilesArr = Array.isArray(rawTiles) ? rawTiles : null;
    exploredArr = Array.isArray(rawExplored) ? rawExplored : null;
    visibleArr = Array.isArray(rawVisible) ? rawVisible : null;
    rawBraziers = floorTheme.steleBraziers;
    if (!Array.isArray(rawBraziers)) {
      return empty;
    }
    rawLen = rawBraziers.length;
    if (typeof rawLen !== 'number' || !Number.isInteger(rawLen) || rawLen <= 0) {
      return empty;
    }
  } catch {
    return empty;
  }

  const hudCellLimitOk = width * height > 0 && width * height <= MINIMAP_MAX_SCAN_CELLS;
  const scanLimit = Math.min(rawLen, STELE_BRAZIER_RAW_SCAN_LIMIT);
  let projectedCount = 0;
  let litCount = 0;
  let hasRevealedMinimapBrazier = false;

  for (let i = 0; i < scanLimit && projectedCount < MAX_MINIMAP_STELE_BRAZIERS; i += 1) {
    try {
      if (!Object.prototype.hasOwnProperty.call(rawBraziers, i)) {
        continue;
      }
      const b = (rawBraziers as readonly unknown[])[i];
      if (b == null || typeof b !== 'object' || Array.isArray(b)) {
        continue;
      }
      const rec = b as Record<string, unknown>;
      const rawPos = rec.pos;
      if (rawPos == null || typeof rawPos !== 'object' || Array.isArray(rawPos)) {
        continue;
      }
      const posRec = rawPos as Record<string, unknown>;
      const rawX = posRec.x;
      const rawY = posRec.y;
      if (
        typeof rawX !== 'number' ||
        typeof rawY !== 'number' ||
        !Number.isInteger(rawX) ||
        !Number.isInteger(rawY) ||
        rawX < 0 ||
        rawX >= width ||
        rawY < 0 ||
        rawY >= height
      ) {
        continue;
      }
      const rawState = rec.state;
      if (rawState !== 'unlit' && rawState !== 'lit' && rawState !== 'spent') {
        continue;
      }
      // Mirror `liveAdapter.ts` & `hud.ts`: read `turnsRemaining` ONLY when `state === 'lit'`,
      // and treat non-positive / fractional (<1) / unsafe integer turns as no longer actively lit.
      let isActiveLit = false;
      if (rawState === 'lit') {
        const rawTurns = rec.turnsRemaining;
        const flooredTurns =
          typeof rawTurns === 'number' && Number.isFinite(rawTurns) ? Math.floor(rawTurns) : 0;
        if (flooredTurns > 0 && Number.isSafeInteger(flooredTurns)) {
          isActiveLit = true;
        }
      }
      void rec.lightRadius;
      projectedCount += 1;
      if (isActiveLit) {
        litCount += 1;
      }

      if (!hasRevealedMinimapBrazier && hudCellLimitOk) {
        const idx = rawY * width + rawX;
        const tile = tilesArr !== null ? tilesArr[idx] : undefined;
        const walkable = (tile ?? 'wall') !== 'wall';
        const revealed =
          (visibleArr !== null && visibleArr[idx] === true) ||
          (exploredArr !== null && exploredArr[idx] === true);
        if (walkable && revealed) {
          hasRevealedMinimapBrazier = true;
        }
      }
    } catch {
      continue;
    }
  }

  return {
    hasRevealedMinimapBrazier,
    projectedCount,
    litCount,
  };
}

export function inspectSteleBraziersForView(
  shadowFloor: unknown,
  floorThemeMode: unknown,
  floorTheme: RunState['floorTheme'] | null | undefined,
  dungeon: RunState['dungeon'] | null | undefined,
  preReadRuleId?: { readonly provided: true; readonly value: unknown },
): SteleBrazierViewParitySummary {
  const { hasRevealedMinimapBrazier, projectedCount } = inspectSteleBraziersForViewInternal(
    shadowFloor,
    floorThemeMode,
    floorTheme,
    dungeon,
    preReadRuleId,
  );
  return { hasRevealedMinimapBrazier, projectedCount };
}

/**
 * Counts actively lit 2F `stele_mist` braziers (`state === 'lit'` with safe positive integer
 * `Math.floor(turnsRemaining) > 0` and valid in-bounds coordinates) using the exact same
 * single-read, bounded, `try/catch`-hardened projection as `inspectSteleBraziersForView`.
 */
export function countActiveLitSteleBraziersForView(
  shadowFloor: unknown,
  floorThemeMode: unknown,
  floorTheme: RunState['floorTheme'] | null | undefined,
  dungeon: RunState['dungeon'] | null | undefined,
  preReadRuleId?: { readonly provided: true; readonly value: unknown },
): number {
  return inspectSteleBraziersForViewInternal(
    shadowFloor,
    floorThemeMode,
    floorTheme,
    dungeon,
    preReadRuleId,
  ).litCount;
}

function isLivingFiniteHp(raw: unknown): boolean {
  return typeof raw === 'number' && Number.isFinite(raw) && raw > 0;
}

function readPositiveSafeHearthRadius(raw: unknown, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const floored = Math.floor(raw);
  return floored >= 1 && Number.isSafeInteger(floored)
    ? Math.min(COURTYARD_HEARTH_MAX_SAFE_RADIUS, floored)
    : fallback;
}

function readPartyMembers(
  party: RunState['party'] | null | undefined,
): readonly (CreatureInstance | undefined)[] {
  const raw = party?.members;
  if (!Array.isArray(raw)) {
    return [];
  }
  const cap = Math.min(raw.length, MAX_PARTY_MEMBERS_SNAPSHOT);
  const out: (CreatureInstance | undefined)[] = new Array(cap);
  for (let i = 0; i < cap; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(raw, i)) {
      out[i] = undefined;
      continue;
    }
    const candidate = raw[i];
    out[i] =
      typeof candidate === 'object' && candidate !== null && !Array.isArray(candidate)
        ? candidate
        : undefined;
  }
  return out;
}

function readBattleEnemies(
  battle: BattleState,
): readonly (CreatureInstance | null | undefined)[] {
  const raw = battle.enemies;
  if (!Array.isArray(raw)) {
    return [];
  }
  const cap = Math.min(raw.length, MAX_BATTLE_ENEMIES_SNAPSHOT);
  const out: Array<CreatureInstance | null | undefined> = [];
  for (let i = 0; i < cap; i += 1) {
    out.push(Object.prototype.hasOwnProperty.call(raw, i) ? raw[i] : undefined);
  }
  return out;
}

interface BossStateSnapshot {
  readonly bossUid: unknown;
  readonly phase: unknown;
  readonly maxPhases: unknown;
}

function isBossStateRecord(
  value: unknown,
): value is NonNullable<BattleState['bossState']> {
  return value != null && typeof value === 'object' && !Array.isArray(value);
}

function snapshotBossState(rawBossState: unknown): BossStateSnapshot | null {
  if (!isBossStateRecord(rawBossState)) {
    return null;
  }
  return {
    bossUid: rawBossState.bossUid,
    phase: rawBossState.phase,
    maxPhases: rawBossState.maxPhases,
  };
}

function evaluateBondConditionForEnemy(
  condition: PactConditionDef | null | undefined,
  enemy: CreatureInstance,
  battle: BattleState,
  preRead?: {
    readonly enemies?: readonly (CreatureInstance | null | undefined)[];
    readonly livingMask?: readonly boolean[];
    readonly enemyHp?: number;
    readonly enemyUid?: unknown;
    readonly weakness?: number;
  },
): boolean {
  if (condition == null || condition.kind === 'none') {
    return true;
  }
  if (condition.kind === 'shield_broken') {
    const brokenUids = battle.brokenEnemyUids;
    if (Array.isArray(brokenUids)) {
      const uid = preRead !== undefined && 'enemyUid' in preRead ? preRead.enemyUid : enemy.uid;
      return typeof uid === 'string' && brokenUids.includes(uid);
    }
    return battle.enemyShieldBroken;
  }
  if (condition.kind === 'min_weakness') {
    const req = Math.max(1, Math.floor(condition.value ?? 1));
    const weakness =
      preRead !== undefined && preRead.weakness !== undefined ? preRead.weakness : enemy.weakness;
    return weakness >= req;
  }
  if (condition.kind === 'clear_adds') {
    if (preRead !== undefined && preRead.livingMask !== undefined) {
      let livingCount = 0;
      for (let i = 0; i < preRead.livingMask.length; i += 1) {
        if (preRead.livingMask[i] === true) {
          livingCount += 1;
        }
      }
      return livingCount <= 1;
    }
    const condEnemies =
      preRead !== undefined && preRead.enemies !== undefined
        ? preRead.enemies
        : readBattleEnemies(battle);
    const livingCount = condEnemies.filter((e) => e != null && isLivingFiniteHp(e.hp)).length;
    return livingCount <= 1;
  }
  if (condition.kind === 'advantage_hits') {
    const req = Math.max(1, Math.floor(condition.value ?? 1));
    const byUid = battle.enemyAdvantageHitsByUid;
    if (byUid != null && typeof byUid === 'object' && !Array.isArray(byUid)) {
      const uid = preRead !== undefined && 'enemyUid' in preRead ? preRead.enemyUid : enemy.uid;
      const cur =
        typeof uid === 'string' && Object.prototype.hasOwnProperty.call(byUid, uid)
          ? (byUid[uid] ?? 0)
          : 0;
      return cur >= req;
    }
    return battle.enemyAdvantageHits >= req;
  }
  if (condition.kind === 'hp_below_pct') {
    const req = Math.max(1, Math.min(99, Math.floor(condition.value ?? 50)));
    const hp = preRead !== undefined && preRead.enemyHp !== undefined ? preRead.enemyHp : enemy.hp;
    const maxHp = enemy.maxHp;
    return Number.isFinite(maxHp) && maxHp > 0 && Number.isFinite(hp) && hp * 100 < maxHp * req;
  }
  return false;
}

function isNonBlankUid(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0;
}

function isSameEnemy(
  a: CreatureInstance | null | undefined,
  b: CreatureInstance | null | undefined,
  preRead?: { readonly aUid?: unknown; readonly bUid?: unknown },
): boolean {
  if (a == null || b == null) {
    return false;
  }
  if (a === b) {
    return true;
  }
  const aUid = preRead !== undefined && 'aUid' in preRead ? preRead.aUid : a.uid;
  const bUid = preRead !== undefined && 'bUid' in preRead ? preRead.bUid : b.uid;
  return isNonBlankUid(aUid) && isNonBlankUid(bUid) && aUid === bUid;
}

function findPreviewEnemy(
  stateEnemies: readonly (CreatureInstance | null | undefined)[],
  preview: RunState,
  enemy: CreatureInstance,
  enemyIdx: number,
): CreatureInstance | undefined {
  const previewEnemies = preview.battle?.enemies;
  if (!Array.isArray(previewEnemies)) {
    return undefined;
  }
  if (isNonBlankUid(enemy.uid)) {
    return previewEnemies.find((e) => e != null && e.uid === enemy.uid);
  }
  if (!Number.isInteger(enemyIdx) || enemyIdx < 0 || enemyIdx >= stateEnemies.length) {
    return undefined;
  }
  // `step()` compacts sparse `battle.enemies` holes via `compactSparseEnemies`, shifting raw
  // `enemyIdx` to its compacted non-null ordinal; preserve raw `enemyIdx` only if holes remain.
  let compactedIdx = 0;
  for (let i = 0; i < enemyIdx; i += 1) {
    if (stateEnemies[i] != null) {
      compactedIdx += 1;
    }
  }
  let previewHasHoles = false;
  for (let i = 0; i < previewEnemies.length; i += 1) {
    if (previewEnemies[i] == null) {
      previewHasHoles = true;
      break;
    }
  }
  const resolvedIdx = previewHasHoles ? enemyIdx : compactedIdx;
  return resolvedIdx >= 0 && resolvedIdx < previewEnemies.length
    ? previewEnemies[resolvedIdx]
    : undefined;
}

function resolveDefaultPactTargetWithMeta(
  battle: BattleState,
  preRead?: {
    readonly enemies?: readonly (CreatureInstance | null | undefined)[];
    readonly livingMask?: readonly boolean[];
    readonly pactTargetUid?: unknown;
  },
): {
  readonly target: CreatureInstance | null;
  readonly index: number;
  readonly hasTargetUid: boolean;
  readonly targetUid: unknown;
} {
  const battleEnemies =
    preRead !== undefined && preRead.enemies !== undefined
      ? preRead.enemies
      : readBattleEnemies(battle);
  const livingMask = preRead?.livingMask;
  const pactTargetUid =
    preRead !== undefined && 'pactTargetUid' in preRead ? preRead.pactTargetUid : battle.pactTargetUid;
  let firstLiving: CreatureInstance | null = null;
  let firstLivingIdx = -1;
  let firstLivingHasUid = false;
  let firstLivingUid: unknown;
  let firstValid: CreatureInstance | null = null;
  let firstValidIdx = -1;
  const matchExplicitUid = isNonBlankUid(pactTargetUid);
  for (let i = 0; i < battleEnemies.length; i += 1) {
    const e = battleEnemies[i];
    if (e == null) {
      continue;
    }
    if (firstValid === null) {
      firstValid = e;
      firstValidIdx = i;
    }
    const isLiving =
      livingMask !== undefined && i < livingMask.length
        ? livingMask[i] === true
        : isLivingFiniteHp(e.hp);
    if (isLiving) {
      if (firstLiving === null) {
        firstLiving = e;
        firstLivingIdx = i;
      }
      if (matchExplicitUid) {
        const uid = e.uid;
        if (i === firstLivingIdx) {
          firstLivingHasUid = true;
          firstLivingUid = uid;
        }
        if (uid === pactTargetUid) {
          return { target: e, index: i, hasTargetUid: true, targetUid: uid };
        }
      }
    }
  }
  if (firstLiving !== null) {
    return {
      target: firstLiving,
      index: firstLivingIdx,
      hasTargetUid: firstLivingHasUid,
      targetUid: firstLivingUid,
    };
  }
  return { target: firstValid, index: firstValidIdx, hasTargetUid: false, targetUid: undefined };
}

function resolveDefaultPactTarget(
  battle: BattleState,
  preRead?: {
    readonly enemies?: readonly (CreatureInstance | null | undefined)[];
    readonly livingMask?: readonly boolean[];
    readonly pactTargetUid?: unknown;
  },
): CreatureInstance | null {
  return resolveDefaultPactTargetWithMeta(battle, preRead).target;
}

/**
 * Mirrors `src/sim/battle/combat.ts` (`resolveIsBossTargetEnemy`) &
 * `src/ui/liveAdapter.ts` (`isBossEnemy`):
 * when `bossState` is present, requires a trimmed non-blank `bossUid` matching `enemy.uid`
 * with ZERO `firstValidEnemy` fallback; only falls back to `firstValidEnemy` when `!bossState`.
 */
function isBossTargetEnemy(
  battle: BattleState,
  enemy: CreatureInstance | null | undefined,
  preRead?: {
    readonly enemies?: readonly (CreatureInstance | null | undefined)[];
    readonly bossStateSnap?: BossStateSnapshot | null;
    readonly enemyUid?: unknown;
    readonly battleIsBoss?: unknown;
    readonly getEnemyUid?: (unit: CreatureInstance) => unknown;
  },
): boolean {
  const isBoss =
    preRead !== undefined && 'battleIsBoss' in preRead
      ? Boolean(preRead.battleIsBoss)
      : Boolean(battle.isBoss);
  if (!isBoss || enemy == null) {
    return false;
  }
  const bossSnap =
    preRead !== undefined && 'bossStateSnap' in preRead
      ? preRead.bossStateSnap
      : snapshotBossState(battle.bossState);
  if (bossSnap != null) {
    const enemyUid =
      preRead !== undefined && 'enemyUid' in preRead
        ? preRead.enemyUid
        : preRead?.getEnemyUid !== undefined
          ? preRead.getEnemyUid(enemy)
          : enemy.uid;
    return isNonBlankUid(bossSnap.bossUid) && isNonBlankUid(enemyUid) && enemyUid === bossSnap.bossUid;
  }
  const battleEnemies =
    preRead !== undefined && preRead.enemies !== undefined
      ? preRead.enemies
      : readBattleEnemies(battle);
  const firstValidEnemy = battleEnemies.find((e) => e != null) ?? null;
  if (firstValidEnemy === null) {
    return false;
  }
  if (firstValidEnemy === enemy) {
    return true;
  }
  const aUid =
    preRead?.getEnemyUid !== undefined ? preRead.getEnemyUid(firstValidEnemy) : firstValidEnemy.uid;
  const bUid =
    preRead !== undefined && 'enemyUid' in preRead
      ? preRead.enemyUid
      : preRead?.getEnemyUid !== undefined
        ? preRead.getEnemyUid(enemy)
        : enemy.uid;
  return isSameEnemy(firstValidEnemy, enemy, { aUid, bUid });
}

/**
 * Mirrors `src/sim/boss/mechanics.ts:isBossPhaseLockedForPact` & `src/ui/liveAdapter.ts`:
 * multi-phase bosses cannot be pacted before reaching their final phase.
 */
function isBossPhaseLockedForTarget(
  battle: BattleState,
  enemy: CreatureInstance,
  preRead?: {
    readonly bossStateSnap?: BossStateSnapshot | null;
    readonly enemyUid?: unknown;
  },
): boolean {
  const bossSnap =
    preRead !== undefined && 'bossStateSnap' in preRead
      ? preRead.bossStateSnap
      : snapshotBossState(battle.bossState);
  if (bossSnap == null) {
    return false;
  }
  const enemyUid = preRead !== undefined && 'enemyUid' in preRead ? preRead.enemyUid : enemy.uid;
  const phase = bossSnap.phase;
  const maxPhases = bossSnap.maxPhases;
  return (
    isNonBlankUid(bossSnap.bossUid) &&
    isNonBlankUid(enemyUid) &&
    bossSnap.bossUid === enemyUid &&
    typeof phase === 'number' &&
    Number.isFinite(phase) &&
    typeof maxPhases === 'number' &&
    Number.isFinite(maxPhases) &&
    phase < maxPhases
  );
}

const MAX_WEAKNESS_STACKS_VIEW = 5;
const MAX_SAFE_HOSTILITY_VIEW = 1_000_000;
const MAX_SAFE_BP_VIEW = 100_000;

function clampIntView(raw: unknown, min: number, max: number, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) {
    return fallback;
  }
  const floored = Math.floor(raw);
  if (floored < min) return min;
  if (floored > max) return max;
  return floored;
}

function createFallbackPactFactors(state: RunState): PactFactors {
  const finiteFloorHostility = clampIntView(
    state?.floorHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  return {
    weakness: 0,
    sameClanCount: 0,
    hostility: Math.max(0, finiteFloorHostility),
    chanceBp: 500,
    breakdown: { baseBp: 500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
    bondCondition: null,
    conditionMet: false,
  };
}

/**
 * Mirrors `src/ui/liveAdapter.ts:projectBattle` & `src/sim/battle/combat.ts:computePactFactors`
 * so pact decisions and DOM verification stay 100% accurate even after `[Tab]` target switches.
 */
function computeEffectivePactFactorsForTarget(
  state: RunState,
  targetIdx: number,
  preRead?: {
    readonly enemies?: readonly (CreatureInstance | null | undefined)[];
    readonly livingMask?: readonly boolean[];
    readonly enemyHp?: number;
    readonly pactTargetUid?: unknown;
    readonly bossStateSnap?: BossStateSnapshot | null;
    readonly enemyUid?: unknown;
    readonly enemySpeciesId?: unknown;
    readonly battleIsBoss?: unknown;
    readonly battleEliteTrialId?: unknown;
    readonly partyMembers?: readonly (CreatureInstance | undefined)[];
    readonly partyLivingMask?: readonly boolean[];
    readonly activePartyIndex?: number;
    readonly getEnemyUid?: (unit: CreatureInstance) => unknown;
  },
): PactFactors {
  const battle = state.battle;
  if (battle == null) {
    throw new Error('computeEffectivePactFactorsForTarget called without battle');
  }
  const battleEnemies =
    preRead !== undefined && preRead.enemies !== undefined
      ? preRead.enemies
      : readBattleEnemies(battle);
  const livingMask = preRead?.livingMask;
  const enemy = battleEnemies[targetIdx];
  const cachedPactFactors = battle.pactFactors;
  if (enemy == null) {
    return cachedPactFactors ?? createFallbackPactFactors(state);
  }
  const localUidCache = preRead?.getEnemyUid === undefined ? new Map<CreatureInstance, unknown>() : null;
  const getEnemyUid =
    preRead?.getEnemyUid ??
    ((unit: CreatureInstance): unknown => {
      if (!localUidCache!.has(unit)) {
        localUidCache!.set(unit, unit.uid);
      }
      return localUidCache!.get(unit);
    });
  // When `battle.pactTargetUid` is non-empty, require an exact UID match so stale/mismatched
  // `pactTargetUid` forces fresh recomputation instead of reusing cached factors for another foe;
  // when blank, separate Boss vs Escort by object-reference identity via `resolveDefaultPactTarget`.
  const rawPactTargetUid =
    preRead !== undefined && 'pactTargetUid' in preRead ? preRead.pactTargetUid : battle.pactTargetUid;
  const bossStateSnap =
    preRead !== undefined && 'bossStateSnap' in preRead
      ? preRead.bossStateSnap
      : snapshotBossState(battle.bossState);
  const enemyUid = preRead !== undefined && 'enemyUid' in preRead ? preRead.enemyUid : getEnemyUid(enemy);
  const hasExplicitPactTargetUid = isNonBlankUid(rawPactTargetUid);
  let matchesCachedPactTarget: boolean;
  if (hasExplicitPactTargetUid) {
    matchesCachedPactTarget = enemyUid === rawPactTargetUid;
  } else {
    const defaultTarget = resolveDefaultPactTarget(battle, {
      enemies: battleEnemies,
      ...(livingMask !== undefined ? { livingMask } : {}),
      pactTargetUid: rawPactTargetUid,
    });
    matchesCachedPactTarget =
      defaultTarget === null
        ? false
        : defaultTarget === enemy
          ? true
          : isSameEnemy(enemy, defaultTarget, {
              aUid: enemyUid,
              bUid: getEnemyUid(defaultTarget),
            });
  }
  if (matchesCachedPactTarget && cachedPactFactors != null) {
    return isBossPhaseLockedForTarget(battle, enemy, { bossStateSnap, enemyUid }) &&
      cachedPactFactors.conditionMet
      ? { ...cachedPactFactors, conditionMet: false }
      : cachedPactFactors;
  }
  const rawSpeciesId =
    preRead !== undefined && 'enemySpeciesId' in preRead ? preRead.enemySpeciesId : enemy.speciesId;
  const speciesDef = typeof rawSpeciesId === 'string' ? SPECIES_BY_ID.get(rawSpeciesId) : undefined;
  const isTargetBoss = isBossTargetEnemy(battle, enemy, {
    enemies: battleEnemies,
    bossStateSnap,
    enemyUid,
    ...(preRead !== undefined && 'battleIsBoss' in preRead ? { battleIsBoss: preRead.battleIsBoss } : {}),
    getEnemyUid,
  });
  const baseBp = clampIntView(speciesDef?.basePactBp, 0, MAX_SAFE_BP_VIEW, 2500);
  const weakness = clampIntView(enemy.weakness, 0, MAX_WEAKNESS_STACKS_VIEW, 0);
  const enemyClan = enemy.clan;
  let sameClanCount = 0;
  const hasPreReadParty = preRead?.partyMembers !== undefined;
  const partySnap = hasPreReadParty ? undefined : state.party;
  const partyMembers = hasPreReadParty ? preRead!.partyMembers! : readPartyMembers(partySnap);
  const partyLivingMask: readonly boolean[] =
    preRead?.partyLivingMask !== undefined
      ? preRead.partyLivingMask
      : partyMembers.map((m) => m != null && isLivingFiniteHp(m.hp));
  const resolvedActivePartyIdx =
    preRead?.activePartyIndex !== undefined
      ? preRead.activePartyIndex
      : typeof partySnap?.activeIndex === 'number' && Number.isInteger(partySnap.activeIndex)
        ? partySnap.activeIndex
        : -1;
  for (let i = 0; i < partyMembers.length; i += 1) {
    const member = partyMembers[i];
    if (member != null && partyLivingMask[i] === true && member.clan === enemyClan) {
      sameClanCount += 1;
    }
  }
  const finiteFloorHostility = clampIntView(
    state.floorHostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const finiteEnemyHostility = clampIntView(
    enemy.hostility,
    -MAX_SAFE_HOSTILITY_VIEW,
    MAX_SAFE_HOSTILITY_VIEW,
    0,
  );
  const hostility = Math.max(0, finiteFloorHostility + finiteEnemyHostility);
  const weaknessBp = weakness * 800;
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = hostility * 50;
  const pactBonusBp = computeRelicAndAffixPactBonusBp(state, {
    ...(preRead !== undefined && 'battleEliteTrialId' in preRead
      ? { eliteTrialId: preRead.battleEliteTrialId }
      : {}),
    partyMembers,
    partyLivingMask,
    activePartyIndex: resolvedActivePartyIdx,
  });
  const chanceBp = clampIntView(
    baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + pactBonusBp,
    500,
    9500,
    500,
  );
  const bondCondition: PactConditionDef | null =
    speciesDef?.bondCondition !== undefined
      ? speciesDef.bondCondition
      : isTargetBoss
        ? { kind: 'shield_broken' }
        : null;
  const conditionMet =
    !isBossPhaseLockedForTarget(battle, enemy, { bossStateSnap, enemyUid }) &&
    evaluateBondConditionForEnemy(bondCondition, enemy, battle, {
      enemies: battleEnemies,
      ...(livingMask !== undefined ? { livingMask } : {}),
      ...(preRead?.enemyHp !== undefined ? { enemyHp: preRead.enemyHp } : {}),
      enemyUid,
      weakness,
    });
  return {
    weakness,
    sameClanCount,
    hostility,
    chanceBp,
    breakdown: {
      baseBp,
      weaknessBp,
      sameClanBp,
      hostilityPenaltyBp,
      ...(pactBonusBp !== 0 ? { bonusBp: pactBonusBp } : {}),
    },
    bondCondition,
    conditionMet,
  };
}

interface SkillPactSetupInfo {
  readonly weaknessStacks: number;
  readonly calmDelta: number;
  readonly isZeroDamage: boolean;
  readonly isZeroResourceCost: boolean;
}

function getSkillPactSetupInfo(
  def: SkillDef | undefined,
  actor?: CreatureInstance,
  target?: CreatureInstance,
): SkillPactSetupInfo {
  if (def === undefined) {
    return { weaknessStacks: 0, calmDelta: 0, isZeroDamage: false, isZeroResourceCost: false };
  }
  let weaknessStacks = 0;
  let calmDelta = 0;
  let hasDamage = def.effect === 'damage' || (def.basePower ?? 0) > 0;
  if (def.effects !== undefined && def.effects.length > 0) {
    for (const eff of def.effects) {
      if (
        eff.kind === 'apply_status' &&
        eff.statusId === 'weakness' &&
        (eff.target === 'target' || eff.target === 'enemy_all')
      ) {
        weaknessStacks += eff.stacks;
      } else if (eff.kind === 'detonate_status') {
        if (eff.bonusEffect !== 'shield') {
          hasDamage = true;
        }
        if (eff.bonusEffect === 'weakness') {
          const holder = eff.from === 'self' ? actor : target;
          const stacks = getStatusStacks(holder, eff.statusId);
          if (stacks > 0) {
            weaknessStacks += Math.min(3, stacks);
          }
        }
      } else if (eff.kind === 'calm_hostility' && eff.delta < 0) {
        calmDelta += Math.abs(eff.delta);
      } else if (eff.kind === 'damage') {
        hasDamage = true;
      }
    }
  } else {
    weaknessStacks = def.weaknessStacks ?? 0;
  }
  const isZeroResourceCost = def.cost.type === 'none' || def.cost.type === 'cooldown';
  return {
    weaknessStacks,
    calmDelta,
    isZeroDamage: !hasDamage,
    isZeroResourceCost,
  };
}

function skillDealsDirectHit(
  def: SkillDef | undefined,
  options?: {
    readonly isAlreadyActive?: boolean;
    readonly targetRow?: 'front' | 'back';
    readonly hasLivingBackEnemy?: boolean;
  },
): boolean {
  if (def === undefined) {
    return true;
  }
  if (
    def.trigger === 'on_break' ||
    def.trigger === 'on_hit' ||
    (options?.isAlreadyActive === true && def.trigger === 'on_enter') ||
    def.target === 'self' ||
    def.target === 'ally_all' ||
    def.target === 'ally_active'
  ) {
    return false;
  }
  if (
    def.trigger === 'on_turn_end' &&
    def.rowTarget === 'back' &&
    options?.targetRow === 'front' &&
    options?.hasLivingBackEnemy === true
  ) {
    return false;
  }
  // In src/sim/battle/effects.ts, ONLY `damage` and non-shield `detonate_status` call
  // `applyHitToOpponent` -> increment `enemyAdvantageHitsByUid`; `strip_shield` does NOT.
  return def.effects !== undefined && def.effects.length > 0
    ? def.effects.some(
        (e) =>
          e.kind === 'damage' ||
          (e.kind === 'detonate_status' && e.bonusEffect !== 'shield'),
      )
    : def.effect === 'damage';
}

function canPartySatisfyAdvantageHits(
  partyMembers: readonly CreatureInstance[],
  enemyElement: Element,
  options?: {
    readonly activeIndex?: number;
    readonly targetRow?: 'front' | 'back';
    readonly hasLivingBackEnemy?: boolean;
  },
): boolean {
  if (!Array.isArray(partyMembers)) {
    return false;
  }
  for (let i = 0; i < partyMembers.length; i += 1) {
    const member = partyMembers[i];
    if (member == null || member.hp <= 0) {
      continue;
    }
    const skillIds = Array.isArray(member.skillIds) ? member.skillIds : [];
    if (skillIds.length === 0) {
      if (getWuXingMatchup(member.element, enemyElement) === 'advantage') {
        return true;
      }
      continue;
    }
    const isAlreadyActive = options?.activeIndex === i;
    for (const skillId of skillIds) {
      const def = SKILL_BY_ID.get(skillId);
      const el = def?.element ?? member.element;
      if (getWuXingMatchup(el, enemyElement) !== 'advantage') {
        continue;
      }
      if (
        skillDealsDirectHit(def, {
          isAlreadyActive,
          ...(options?.targetRow !== undefined ? { targetRow: options.targetRow } : {}),
          ...(options?.hasLivingBackEnemy !== undefined
            ? { hasLivingBackEnemy: options.hasLivingBackEnemy }
            : {}),
        })
      ) {
        return true;
      }
    }
  }
  return false;
}

function isEnemyPactConditionAchievable(
  state: RunState,
  enemy: CreatureInstance,
  factors: PactFactors,
): boolean {
  if (factors.conditionMet) {
    return true;
  }
  const cond = factors.bondCondition;
  if (cond == null || cond.kind === 'none') {
    return true;
  }
  if (cond.kind === 'advantage_hits') {
    const condEnemies = Array.isArray(state.battle?.enemies) ? state.battle.enemies : [];
    const hasLivingBackEnemy = condEnemies.some((e) => e != null && e.hp > 0 && e.row === 'back');
    const condMembers = Array.isArray(state.party?.members) ? state.party.members : [];
    return canPartySatisfyAdvantageHits(condMembers, enemy.element, {
      activeIndex: state.party?.activeIndex ?? 0,
      targetRow: enemy.row,
      hasLivingBackEnemy,
    });
  }
  return true;
}

function isSkillOffCooldown(
  battle: BattleState,
  member: CreatureInstance,
  skillId: string,
): boolean {
  const key = `${member.uid}:${skillId}`;
  return (battle.skillCooldowns?.[key] ?? 0) <= 0;
}

function resolveSwitchedPreviewMember(
  switchPreview: RunState,
  preSwitchMembers: readonly (CreatureInstance | null | undefined)[],
  targetIndex: number,
): CreatureInstance | undefined {
  if (
    !Number.isInteger(targetIndex) ||
    targetIndex < 0 ||
    targetIndex >= preSwitchMembers.length
  ) {
    return undefined;
  }
  const expectedMember = preSwitchMembers[targetIndex];
  if (expectedMember == null) {
    return undefined;
  }
  const compactedTargetIdx = preSwitchMembers
    .slice(0, targetIndex)
    .filter((m) => m != null).length;
  const previewMembers = Array.isArray(switchPreview.party?.members)
    ? switchPreview.party.members
    : [];
  if (switchPreview.phase === 'battle' && switchPreview.party?.activeIndex !== compactedTargetIdx) {
    return undefined;
  }
  const activeAfterSwitch = previewMembers[compactedTargetIdx];
  if (activeAfterSwitch == null) {
    return undefined;
  }
  if (
    typeof expectedMember.uid === 'string' &&
    expectedMember.uid.length > 0 &&
    activeAfterSwitch.uid !== expectedMember.uid
  ) {
    return undefined;
  }
  return activeAfterSwitch;
}

function findBenchPactSetupMember(
  state: RunState,
  battle: BattleState,
  target: CreatureInstance,
  targetPactFactors: PactFactors,
  selectedTargetIndex: number,
  hasManualTargetSelection: boolean,
): number {
  const setupEnemies = Array.isArray(battle.enemies) ? battle.enemies : [];
  const backLivingIdx = setupEnemies.findIndex((e) => e != null && e.hp > 0 && e.row === 'back');
  const backLiving = backLivingIdx >= 0 ? setupEnemies[backLivingIdx] : undefined;
  const setupMembers = Array.isArray(state.party?.members) ? state.party.members : [];
  const setupActiveIdx =
    Number.isInteger(state.party?.activeIndex) && (state.party?.activeIndex ?? -1) >= 0
      ? state.party.activeIndex
      : 0;
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < setupMembers.length; i += 1) {
    if (i === setupActiveIdx) {
      continue;
    }
    const member = setupMembers[i];
    if (member == null || member.hp <= 0) {
      continue;
    }
    const hpRatio = member.hp / Math.max(1, member.maxHp);
    if (hpRatio < 0.55) {
      continue;
    }
    // Never switch a setup ally into WuXing disadvantage against any living enemy (aligns with R48 遭克慎入)
    const takesEnemyAdvantage = setupEnemies.some(
      (e) => e != null && e.hp > 0 && getWuXingMatchup(e.element, member.element) === 'advantage',
    );
    if (takesEnemyAdvantage) {
      continue;
    }
    const matchup = getWuXingMatchup(member.element, target.element);
    let bestSkillBoost = 0;
    const targetEnemyHostility = Math.max(0, target.hostility ?? 0);
    for (const slot of getActiveSkillSlots(member)) {
      const usesBackAuto =
        !hasManualTargetSelection && slot.rowTarget === 'back' && backLiving !== undefined;
      const hitsSelectedTarget =
        !usesBackAuto || backLivingIdx === selectedTargetIndex || slot.def?.target === 'enemy_all';
      if (!hitsSelectedTarget) {
        continue;
      }
      const info = getSkillPactSetupInfo(slot.def, member, target);
      if (!info.isZeroResourceCost) {
        continue;
      }
      const effectiveWeakness =
        target.weakness < 4 ? Math.min(info.weaknessStacks, 4 - target.weakness) : 0;
      // calm_hostility ONLY reduces enemy.hostility (never state.floorHostility; src/sim/battle/effects.ts)
      const effectiveCalm =
        targetEnemyHostility > 0 ? Math.min(info.calmDelta, targetEnemyHostility) : 0;
      if (effectiveWeakness <= 0 && effectiveCalm <= 0) {
        continue;
      }
      if (!isSkillOffCooldown(battle, member, slot.skillId)) {
        continue;
      }
      const boost = effectiveWeakness * 800 + effectiveCalm * 50 + (info.isZeroDamage ? 300 : 0);
      if (boost > bestSkillBoost) {
        bestSkillBoost = boost;
      }
    }
    if (bestSkillBoost <= 0) {
      continue;
    }
    const switchPreview = step(state, { type: 'switch_active', memberIndex: i }, CONTENT_PACK);
    if (switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
      continue;
    }
    // Real-sim lookahead: reject setup switches that leave the switched-in ally dead/critically chunked
    // OR accidentally KO the unbound pact target via on_enter damage passives (e.g., echo_chime).
    const switchedMember = resolveSwitchedPreviewMember(switchPreview, setupMembers, i);
    const previewPactTarget = findPreviewEnemy(setupEnemies, switchPreview, target, selectedTargetIndex);
    if (
      switchPreview.phase !== 'battle' ||
      switchedMember == null ||
      switchedMember.hp <= 0 ||
      switchedMember.hp / Math.max(1, switchedMember.maxHp) < 0.55 ||
      previewPactTarget == null ||
      previewPactTarget.hp <= 0
    ) {
      continue;
    }
    const score =
      bestSkillBoost +
      Math.round(hpRatio * 400) +
      (matchup === 'advantage' ? 200 : matchup === 'disadvantage' ? -200 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function scoreBenchCandidate(
  member: CreatureInstance,
  targetElement: Element | undefined,
  livingEnemies: readonly CreatureInstance[],
  targetUid?: string,
): number {
  const hpRatio = member.hp / Math.max(1, member.maxHp);
  let matchupScore = 0;
  const activeFoes = livingEnemies.filter((f) => f != null && f.hp > 0);
  if (activeFoes.length > 0) {
    // Score each living enemy EXACTLY once (never double-count targetElement):
    // being countered by ANY living enemy carries a dominant -75 penalty so countered
    // bench allies strictly rank below healthy uncountered alternatives.
    for (const foe of activeFoes) {
      const isPrimary =
        typeof targetUid === 'string' && targetUid.length > 0
          ? foe.uid === targetUid
          : foe.element === targetElement;
      if (getWuXingMatchup(foe.element, member.element) === 'advantage') {
        matchupScore -= 75;
      } else if (getWuXingMatchup(member.element, foe.element) === 'advantage') {
        matchupScore += isPrimary ? 28 : 14;
      }
    }
  } else if (targetElement !== undefined) {
    const rel = getWuXingMatchup(member.element, targetElement);
    matchupScore = rel === 'advantage' ? 28 : rel === 'disadvantage' ? -75 : 0;
  }
  return hpRatio * 100 + matchupScore + (member.shield > 0 ? 10 : 0);
}

function chooseBestBenchMember(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetElement: Element | undefined,
  livingEnemies: readonly CreatureInstance[] = [],
  targetUid?: string,
): number {
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < members.length; i += 1) {
    if (i === activeIndex) {
      continue;
    }
    const m = members[i];
    if (m == null || m.hp <= 0) {
      continue;
    }
    const score = scoreBenchCandidate(m, targetElement, livingEnemies, targetUid);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function resolveBackRowDamageMultiplier(input: {
  readonly effTarget: CreatureInstance | undefined;
  readonly frontLiving: CreatureInstance | undefined;
  readonly rowTarget?: 'front' | 'back';
  readonly skillTarget?: SkillDef['target'];
}): number {
  if (
    input.effTarget === undefined ||
    input.effTarget.row !== 'back' ||
    input.frontLiving === undefined
  ) {
    return 1;
  }
  if (input.rowTarget === 'back') {
    return 1;
  }
  if (input.skillTarget === 'enemy_all') {
    return 0.85;
  }
  return 0.6;
}

function isSpeciesAlreadyPacted(state: RunState, speciesId: string): boolean {
  if (typeof speciesId !== 'string' || speciesId.length === 0) {
    return false;
  }
  const entries = state?.codex?.entries;
  if (entries == null || typeof entries !== 'object' || Array.isArray(entries)) {
    return false;
  }
  const entry = Object.prototype.hasOwnProperty.call(entries, speciesId)
    ? entries[speciesId]
    : undefined;
  return (entry?.pactedCount ?? 0) > 0;
}

export function decideBattleAction(rawState: RunState, mirror: BattleUiMirror): BotActionPlan {
  const rawBattle = rawState?.battle;
  if (rawBattle == null) {
    throw new Error('decideBattleAction called without active battle');
  }
  const rawBossCharge = rawBattle.bossState?.charge;
  const state: RunState =
    rawBossCharge != null &&
    !Array.isArray(rawBossCharge.interruptKinds) &&
    rawBattle.bossState != null
      ? {
          ...rawState,
          battle: {
            ...rawBattle,
            bossState: {
              ...rawBattle.bossState,
              charge: { ...rawBossCharge, interruptKinds: [] },
            },
          },
        }
      : rawState;
  const battle = state.battle!;
  const enemies = Array.isArray(battle.enemies) ? battle.enemies : [];
  const partyMembers = Array.isArray(state.party?.members) ? state.party.members : [];
  const rawActiveIdx = state.party?.activeIndex;
  const activeIndex = Number.isInteger(rawActiveIdx) && (rawActiveIdx as number) >= 0 ? (rawActiveIdx as number) : 0;
  let selectedTargetIndex = mirror.resolveSelectedTargetIndex(battle);
  const active = partyMembers[activeIndex];

  // 1. Active member fainted -> must switch to best living bench ally.
  const livingEnemies = enemies.filter((e): e is CreatureInstance => e != null && e.hp > 0);
  if (active == null || active.hp <= 0) {
    const initialTarget = enemies[selectedTargetIndex];
    const switchIdx = chooseBestBenchMember(
      partyMembers,
      activeIndex,
      initialTarget?.element,
      livingEnemies,
      initialTarget?.uid,
    );
    const chosen = switchIdx >= 0 ? switchIdx : 0;
    mirror.lastActionWasSwitch = true;
    return {
      keys: [`Digit${chosen + 1}`],
      simInput: { type: 'switch_active', memberIndex: chosen },
      reason: `switch_fainted_to_slot_${chosen + 1}`,
    };
  }
  if (livingEnemies.length === 0) {
    mirror.lastActionWasSwitch = false;
    return {
      keys: ['KeyJ'],
      simInput: { type: 'use_skill', skillIndex: 0 },
      reason: 'fallback_no_living_enemies',
    };
  }

  // 2. [Tab] target switching (mirrors ExploreScene.cycleBattleTarget 1:1):
  const cancelsBossCharge = (preview: RunState, bossUid: string): boolean => {
    if (preview.phase === 'gameover') {
      return false;
    }
    if (preview.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')) {
      return false;
    }
    if (preview.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')) {
      return true;
    }
    if (preview.phase !== 'battle') {
      return true;
    }
    const postBoss = preview.battle?.enemies.find((e) => e != null && e.uid === bossUid);
    return postBoss == null || postBoss.hp <= 0;
  };

  // 2. Proactive target switching & boss-charge focus lock (including `clear_adds` add-kill routing).
  // Switch to an unbound capturable living enemy when current target is already bound in Codex
  // OR has an unachievable `advantage_hits` bond condition (no living party member has the counter element).
  // While a boss is actively charging (`bossState.charge`), route focus to the best interrupt target
  // (boss directly, auto back-row snipe, or a killable add for `clear_adds` such as 3F-3 `f3_fume`).
  const bossStateRec = isBossStateRecord(battle.bossState) ? battle.bossState : null;
  const bossCharge = bossStateRec?.charge ?? null;
  const resolvedBossIdx =
    bossStateRec !== null
      ? isNonBlankUid(bossStateRec.bossUid)
        ? enemies.findIndex(
            (e) => e != null && isNonBlankUid(e.uid) && e.uid === bossStateRec.bossUid,
          )
        : -1
      : enemies.findIndex((e) => e != null);
  const bossUnit = resolvedBossIdx >= 0 ? enemies[resolvedBossIdx] : undefined;
  const activeBossCharge =
    bossCharge !== null && bossUnit != null && bossUnit.hp > 0
      ? { charge: bossCharge, boss: bossUnit, bossIndex: resolvedBossIdx }
      : null;

  const prefixKeys: string[] = [];
  const livingIndices: number[] = [];
  for (let i = 0; i < enemies.length; i += 1) {
    if ((enemies[i]?.hp ?? 0) > 0) {
      livingIndices.push(i);
    }
  }
  const emitTabsToTarget = (desiredIdx: number): void => {
    const tabCount = computeBattleTabPresses(
      state,
      enemies,
      selectedTargetIndex,
      desiredIdx,
      mirror.hasManualTargetSelection,
    );
    if (tabCount <= 0) return;
    for (let t = 0; t < tabCount; t += 1) {
      prefixKeys.push('Tab');
    }
    mirror.selectedTargetIndex = desiredIdx;
    mirror.hasManualTargetSelection = true;
    selectedTargetIndex = desiredIdx;
  };

  // Snapshot target focus before Section 2 boss-charge Tab cycling so Section 4c bench switches
  // can restore clean `['DigitN']` keys without emitting bogus `'Tab'` or mutating mirror focus.
  const preBossFocusPrefixLen = prefixKeys.length;
  const preBossFocusTargetIdx = selectedTargetIndex;
  const preBossFocusManual = mirror.hasManualTargetSelection;
  const restorePreBossFocus = (): void => {
    prefixKeys.length = preBossFocusPrefixLen;
    mirror.selectedTargetIndex = preBossFocusTargetIdx;
    mirror.hasManualTargetSelection = preBossFocusManual;
    selectedTargetIndex = preBossFocusTargetIdx;
  };

  if (activeBossCharge !== null) {
    const bossUid = activeBossCharge.boss.uid;
    const livingAdds = livingIndices.filter((idx) => idx !== activeBossCharge.bossIndex);
    const supportsClearAdds =
      activeBossCharge.charge.interruptKinds.includes('clear_adds') && livingAdds.length > 0;
    const lockTargetOnChargingBoss = !(
      activeBossCharge.charge.interruptKinds.length === 1 &&
      activeBossCharge.charge.interruptKinds[0] === 'clear_adds'
    );
    const activeSlots = getActiveSkillSlots(active);

    // Check if any castable slot on `active` can directly cancel the boss charge when targeting the boss.
    let activeInterruptsBossDirectly = false;
    for (const slot of activeSlots) {
      const directManual = slot.rowTarget === 'back' ? true : mirror.hasManualTargetSelection;
      const bossPreview = previewSkillCast(state, slot, activeBossCharge.bossIndex, directManual);
      if (bossPreview !== null && cancelsBossCharge(bossPreview, bossUid)) {
        activeInterruptsBossDirectly = true;
        break;
      }
    }

    // For bosses supporting `clear_adds` (e.g. `f3_fume` with `['clear_adds','min_weakness','charge_lock']`),
    // check whether auto back-snipe or manually targeting a living add interrupts via `clear_adds`.
    let keepAutoBackClearAdds = false;
    let clearAddsTargetIdx: number | null = null;
    if (supportsClearAdds && !activeInterruptsBossDirectly) {
      if (selectedTargetIndex === activeBossCharge.bossIndex && !mirror.hasManualTargetSelection) {
        for (const slot of activeSlots) {
          if (slot.rowTarget !== 'back') continue;
          const autoPreview = previewSkillCast(state, slot, activeBossCharge.bossIndex, false);
          if (autoPreview !== null && cancelsBossCharge(autoPreview, bossUid)) {
            keepAutoBackClearAdds = true;
            break;
          }
        }
      }
      if (!keepAutoBackClearAdds) {
        // Prefer currently selected add first (0 Tabs) before cycling to another living add.
        const orderedAdds = livingAdds.includes(selectedTargetIndex)
          ? [selectedTargetIndex, ...livingAdds.filter((idx) => idx !== selectedTargetIndex)]
          : livingAdds;
        for (const addIdx of orderedAdds) {
          let addInterrupts = false;
          for (const slot of activeSlots) {
            const addPreview = previewSkillCast(state, slot, addIdx, true);
            if (addPreview !== null && cancelsBossCharge(addPreview, bossUid)) {
              addInterrupts = true;
              break;
            }
          }
          if (addInterrupts) {
            clearAddsTargetIdx = addIdx;
            break;
          }
        }
      }
      // At `remainingTurns >= 2` with a sole living add, chip the add if active has no direct
      // `min_weakness` / `shield_break` / `charge_lock` progress on the boss.
      if (
        !keepAutoBackClearAdds &&
        clearAddsTargetIdx === null &&
        activeBossCharge.charge.remainingTurns >= 2 &&
        livingAdds.length === 1
      ) {
        const soleAddIdx = livingAdds[0]!;
        let hasDirectBossProgress = false;
        for (const slot of activeSlots) {
          const bossPreview = previewSkillCast(state, slot, activeBossCharge.bossIndex, true);
          if (bossPreview === null || bossPreview.phase === 'gameover') continue;
          const postBoss = bossPreview.battle?.enemies.find((e) => e != null && e.uid === bossUid);
          if (
            activeBossCharge.charge.interruptKinds.includes('min_weakness') &&
            postBoss != null &&
            postBoss.weakness > activeBossCharge.boss.weakness
          ) {
            hasDirectBossProgress = true;
            break;
          }
          if (
            activeBossCharge.charge.interruptKinds.includes('shield_break') &&
            activeBossCharge.boss.shield > 0 &&
            (postBoss == null || postBoss.shield < activeBossCharge.boss.shield)
          ) {
            hasDirectBossProgress = true;
            break;
          }
        }
        if (!hasDirectBossProgress) {
          const soleAdd = enemies[soleAddIdx];
          if (soleAdd != null) {
            for (const slot of activeSlots) {
              const addPreview = previewSkillCast(state, slot, soleAddIdx, true);
              if (addPreview === null || addPreview.phase === 'gameover') continue;
              const postAdd = addPreview.battle?.enemies.find((e) => e != null && e.uid === soleAdd.uid);
              const dealt =
                postAdd == null || postAdd.hp < soleAdd.hp || postAdd.shield < soleAdd.shield;
              if (dealt) {
                clearAddsTargetIdx = soleAddIdx;
                break;
              }
            }
          }
        }
      }
    }

    if (keepAutoBackClearAdds) {
      // Auto back-row skill already interrupts via `clear_adds` with 0 Tabs; do NOT wrap-Tab onto boss!
    } else if (clearAddsTargetIdx !== null) {
      if (
        clearAddsTargetIdx !== selectedTargetIndex ||
        hasAutoBackRowSnipeDivergence(
          state,
          enemies,
          selectedTargetIndex,
          mirror.hasManualTargetSelection,
        )
      ) {
        emitTabsToTarget(clearAddsTargetIdx);
      }
    } else if (lockTargetOnChargingBoss) {
      if (selectedTargetIndex !== activeBossCharge.bossIndex) {
        emitTabsToTarget(activeBossCharge.bossIndex);
      } else if (!mirror.hasManualTargetSelection && livingIndices.length >= 2) {
        // When a front charging boss is already at index 0 alongside a living back add,
        // `hasManualTargetSelection=false` lets `rowTarget: 'back'` skills (e.g. `ember_wisp`)
        // auto-snipe the back add instead of hitting/interrupting the charging boss.
        // Lock the front boss via `emitTabsToTarget` (1 Tab under `[R105-Play-1]` back-snipe
        // divergence, or `livingIndices.length` wrap-Tabs otherwise) ONLY if doing so
        // never sacrifices an auto back-snipe interrupt or boss KO.
        let anyAutoInterruptWithoutManual = false;
        let anyManualAdvantage = false;
        for (const slot of activeSlots) {
          if (slot.rowTarget !== 'back') continue;
          const autoPreview = previewSkillCast(state, slot, activeBossCharge.bossIndex, false);
          const manualPreview = previewSkillCast(state, slot, activeBossCharge.bossIndex, true);
          const autoInterrupts =
            autoPreview !== null && cancelsBossCharge(autoPreview, bossUid);
          const manualInterrupts =
            manualPreview !== null && cancelsBossCharge(manualPreview, bossUid);
          if (autoInterrupts && !manualInterrupts) {
            anyAutoInterruptWithoutManual = true;
            continue;
          }
          const autoBoss = autoPreview?.battle?.enemies.find((e) => e != null && e.uid === bossUid);
          const autoKillsBoss =
            autoPreview !== null &&
            autoPreview.phase !== 'gameover' &&
            (autoPreview.phase !== 'battle' || autoBoss == null || autoBoss.hp <= 0);
          if (manualPreview === null || manualPreview.phase === 'gameover') {
            if (autoKillsBoss) {
              anyAutoInterruptWithoutManual = true;
            }
            continue;
          }
          const manualBoss = manualPreview.battle?.enemies.find((e) => e != null && e.uid === bossUid);
          const manualKillsBoss =
            manualPreview.phase !== 'battle' || manualBoss == null || manualBoss.hp <= 0;
          if (autoKillsBoss && !manualKillsBoss) {
            anyAutoInterruptWithoutManual = true;
            continue;
          }
          const manualBossDmg = manualKillsBoss
            ? activeBossCharge.boss.hp + activeBossCharge.boss.shield
            : Math.max(0, activeBossCharge.boss.hp - (manualBoss?.hp ?? activeBossCharge.boss.hp)) +
              Math.max(
                0,
                activeBossCharge.boss.shield - (manualBoss?.shield ?? activeBossCharge.boss.shield),
              );
          const autoBossDmg =
            autoPreview === null || autoPreview.phase === 'gameover'
              ? 0
              : autoKillsBoss
                ? activeBossCharge.boss.hp + activeBossCharge.boss.shield
                : Math.max(0, activeBossCharge.boss.hp - (autoBoss?.hp ?? activeBossCharge.boss.hp)) +
                  Math.max(
                    0,
                    activeBossCharge.boss.shield -
                      (autoBoss?.shield ?? activeBossCharge.boss.shield),
                  );
          const manualWeakGain =
            !manualKillsBoss && manualBoss !== undefined
              ? Math.max(0, manualBoss.weakness - activeBossCharge.boss.weakness)
              : 0;
          const autoWeakGain =
            autoPreview !== null &&
            autoPreview.phase === 'battle' &&
            autoBoss !== undefined &&
            autoBoss.hp > 0
              ? Math.max(0, autoBoss.weakness - activeBossCharge.boss.weakness)
              : 0;
          if (
            (manualInterrupts && !autoInterrupts) ||
            (manualKillsBoss && !autoKillsBoss) ||
            manualBossDmg > autoBossDmg ||
            (activeBossCharge.charge.interruptKinds.includes('min_weakness') &&
              manualWeakGain > autoWeakGain)
          ) {
            anyManualAdvantage = true;
          }
        }
        if (anyManualAdvantage && !anyAutoInterruptWithoutManual) {
          emitTabsToTarget(activeBossCharge.bossIndex);
        }
      }
    }
  } else if (livingIndices.length >= 2 && battle.pactAttempts < battle.maxPactAttempts) {
    const curTarget = enemies[selectedTargetIndex];
    const curAlreadyPacted = curTarget != null && isSpeciesAlreadyPacted(state, curTarget.speciesId);
    const curFactors =
      curTarget != null && curTarget.hp > 0
        ? computeEffectivePactFactorsForTarget(state, selectedTargetIndex)
        : null;
    const curUnachievableAdvantage =
      curTarget != null &&
      curFactors !== null &&
      !curAlreadyPacted &&
      !curFactors.conditionMet &&
      curFactors.bondCondition?.kind === 'advantage_hits' &&
      !isEnemyPactConditionAchievable(state, curTarget, curFactors);

    if (curAlreadyPacted || curUnachievableAdvantage) {
      const unboundIdx = livingIndices.find((idx) => {
        if (idx === selectedTargetIndex) {
          return false;
        }
        const foe = enemies[idx];
        if (foe == null || isSpeciesAlreadyPacted(state, foe.speciesId)) {
          return false;
        }
        const foeFactors = computeEffectivePactFactorsForTarget(state, idx);
        return isEnemyPactConditionAchievable(state, foe, foeFactors);
      });
      if (unboundIdx !== undefined) {
        emitTabsToTarget(unboundIdx);
      }
    }
  }

  const target = enemies[selectedTargetIndex];
  const alreadyPacted = target != null && isSpeciesAlreadyPacted(state, target.speciesId);
  const targetPactFactors =
    target != null && target.hp > 0
      ? computeEffectivePactFactorsForTarget(state, selectedTargetIndex)
      : (battle.pactFactors ?? createFallbackPactFactors(state));
  const activeHpRatio = active.hp / Math.max(1, active.maxHp);
  const backLivingIdx = enemies.findIndex((e) => e != null && e.hp > 0 && e.row === 'back');
  const backLiving = backLivingIdx >= 0 ? enemies[backLivingIdx] : undefined;

  // 2b. Tactical retreat against lethal Floor 1 non-boss elites (capped by BOTH `floorHostility < 5`
  // AND `state.stats.encountersAvoided === 0` so even with 0-cost evade `relic_shadow_compass` the
  // bot flees at most once per floor and NEVER enters a flee-reengage oscillation loop!).
  if (
    state.floor === 1 &&
    !battle.isBoss &&
    (state.floorHostility ?? 0) < 5 &&
    (state.stats?.encountersAvoided ?? 0) === 0
  ) {
    const encList = Array.isArray(state.dungeon?.encounters) ? state.dungeon.encounters : [];
    const encNode = encList.find((e) => e != null && e.id === battle.encounterId);
    if (encNode?.tier === 'elite') {
      const battleRelics = Array.isArray(state.relics) ? state.relics : [];
      const hasNightLantern = battleRelics.some((r) => r != null && r.id === 'relic_night_lantern');
      const anyFainted = partyMembers.some((m) => m == null || m.hp <= 0);
      const anyFoeCountersActive = livingIndices.some((idx) => {
        const foe = enemies[idx];
        return foe != null && getWuXingMatchup(foe.element, active.element) === 'advantage';
      });
      const shouldFleeF1Elite =
        (hasNightLantern &&
          livingIndices.length >= 2 &&
          (anyFainted || activeHpRatio < 0.72 || anyFoeCountersActive)) ||
        (anyFainted && activeHpRatio < 0.55);
      if (shouldFleeF1Elite) {
        const fleePreview = step(state, { type: 'flee' }, CONTENT_PACK);
        if (!fleePreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
          restorePreBossFocus();
          mirror.lastActionWasSwitch = false;
          return {
            keys: ['KeyF'],
            simInput: { type: 'flee' },
            reason: 'flee_floor1_elite_tactical',
          };
        }
      }
    }
  }

  // Pre-evaluate active skills once so pact evaluation, bench setup switch, and skill selection stay aligned.
  // Uses hoisted `cancelsBossCharge` (covering explicit `boss_charge_interrupted` and boss KO without ultimate).
  const activeSlots = getActiveSkillSlots(active);
  const castableSlots: Array<{ readonly slot: ActiveSkillSlot; readonly preview: RunState }> = [];
  let activeHasCastablePactSetup = false;
  let activeHasZeroCostSetup = false;
  let activeInterruptsBossCharge = false;
  let activeCanInterruptBossCharge = false;
  let activeHasBossStripShield = false;
  let activeMaxBossShieldDmg = 0;

  for (const slot of activeSlots) {
    const preview = previewSkillCast(state, slot, selectedTargetIndex, mirror.hasManualTargetSelection);
    if (preview === null) {
      continue;
    }
    castableSlots.push({ slot, preview });
    if (activeBossCharge !== null && preview.phase !== 'gameover') {
      const slotInterrupts = cancelsBossCharge(preview, activeBossCharge.boss.uid);
      if (slotInterrupts) {
        activeInterruptsBossCharge = true;
        activeCanInterruptBossCharge = true;
      }
      if (
        activeBossCharge.charge.interruptKinds.includes('shield_break') &&
        activeBossCharge.boss.shield > 0
      ) {
        const previewBoss = Array.isArray(preview.battle?.enemies)
          ? preview.battle.enemies.find((e) => e != null && e.uid === activeBossCharge.boss.uid)
          : undefined;
        const shieldDmg =
          preview.phase === 'battle' && previewBoss != null && previewBoss.hp > 0
            ? Math.max(0, activeBossCharge.boss.shield - previewBoss.shield)
            : slotInterrupts
              ? activeBossCharge.boss.shield
              : 0;
        if (shieldDmg > activeMaxBossShieldDmg) {
          activeMaxBossShieldDmg = shieldDmg;
        }
        const slotHasStrip =
          slot.def?.effect === 'strip_shield' ||
          slot.def?.effects?.some((e) => e.kind === 'strip_shield') === true;
        if (slotHasStrip && shieldDmg > 0) {
          activeHasBossStripShield = true;
        }
      }
    }
    const usesBackAuto =
      !mirror.hasManualTargetSelection && slot.rowTarget === 'back' && backLiving !== undefined;
    const hitsSelectedTarget =
      !usesBackAuto || backLivingIdx === selectedTargetIndex || slot.def?.target === 'enemy_all';
    if (hitsSelectedTarget) {
      const previewTarget =
        target != null ? findPreviewEnemy(enemies, preview, target, selectedTargetIndex) : undefined;
      const killsTarget =
        target != null &&
        (preview.phase !== 'battle' || previewTarget == null || previewTarget.hp <= 0);
      if (!killsTarget) {
        const info = getSkillPactSetupInfo(slot.def, active, target);
        const boostsWeakness = info.weaknessStacks > 0 && (target?.weakness ?? 0) < 4;
        const boostsCalm = info.calmDelta > 0 && Math.max(0, target?.hostility ?? 0) > 0;
        if (boostsWeakness || boostsCalm) {
          activeHasCastablePactSetup = true;
          if (info.isZeroResourceCost) {
            activeHasZeroCostSetup = true;
          }
        }
      }
    }
  }

  // Evaluate tactical Turn 1-2 bench setup switch (e.g. switching in corrode_moss for uni_moss_dew)
  // against a healthy unbound non-boss foe when active lacks zero-cost weakness/calm setup & chanceBp < 5000.
  let setupBenchIdx = -1;
  if (
    !mirror.lastActionWasSwitch &&
    !battle.isBoss &&
    battle.turn <= 2 &&
    target != null &&
    target.hp > 0 &&
    target.hp / Math.max(1, target.maxHp) >= 0.45 &&
    !alreadyPacted &&
    battle.pactAttempts < battle.maxPactAttempts &&
    targetPactFactors.chanceBp < 5000 &&
    !activeHasZeroCostSetup &&
    (target.weakness < 2 || Math.max(0, target.hostility ?? 0) > 10)
  ) {
    setupBenchIdx = findBenchPactSetupMember(
      state,
      battle,
      target,
      targetPactFactors,
      selectedTargetIndex,
      mirror.hasManualTargetSelection,
    );
  }

  const bossMinWeaknessTarget =
    activeBossCharge !== null && activeBossCharge.charge.interruptKinds.includes('min_weakness')
      ? Math.max(1, Math.min(5, Math.floor(activeBossCharge.charge.interruptMinWeakness ?? 2)))
      : null;

  // Real-sim lookahead cache for bench boss-charge interrupt evaluation (shared by Sec 3, 4, and 4c).
  interface BenchBossInterruptEval {
    readonly valid: boolean;
    readonly survivedHpRatio: number;
    readonly immediateInterrupt: boolean;
    readonly followInterrupt: boolean;
    readonly benchHasStrip: boolean;
    readonly benchMaxShieldDmg: number;
  }
  const benchBossInterruptCache = new Map<number, BenchBossInterruptEval>();
  const evaluateBenchBossInterrupt = (memberIndex: number): BenchBossInterruptEval => {
    const cached = benchBossInterruptCache.get(memberIndex);
    if (cached !== undefined) {
      return cached;
    }
    const invalid: BenchBossInterruptEval = {
      valid: false,
      survivedHpRatio: 0,
      immediateInterrupt: false,
      followInterrupt: false,
      benchHasStrip: false,
      benchMaxShieldDmg: 0,
    };
    if (activeBossCharge === null) {
      benchBossInterruptCache.set(memberIndex, invalid);
      return invalid;
    }
    const switchPreview = step(
      state,
      { type: 'switch_active', memberIndex },
      CONTENT_PACK,
    );
    if (
      switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored') ||
      switchPreview.phase === 'gameover'
    ) {
      benchBossInterruptCache.set(memberIndex, invalid);
      return invalid;
    }
    const bossUid = activeBossCharge.boss.uid;
    const immediateInterrupt = cancelsBossCharge(switchPreview, bossUid);
    const switchedMember = resolveSwitchedPreviewMember(switchPreview, partyMembers, memberIndex);
    const survivedHpRatio =
      switchPreview.phase !== 'battle'
        ? 1
        : switchedMember != null && switchedMember.hp > 0
          ? switchedMember.hp / Math.max(1, switchedMember.maxHp)
          : 0;
    if (switchPreview.phase === 'battle' && survivedHpRatio <= 0) {
      benchBossInterruptCache.set(memberIndex, invalid);
      return invalid;
    }
    let followInterrupt = false;
    let benchHasStrip = false;
    let benchMaxShieldDmg = 0;
    const switchBossIdx =
      switchPreview.battle !== null
        ? switchPreview.battle.enemies.findIndex((e) => e != null && e.uid === bossUid)
        : -1;
    const switchBoss =
      switchBossIdx >= 0 && switchPreview.battle !== null
        ? switchPreview.battle.enemies[switchBossIdx]
        : undefined;
    if (
      !immediateInterrupt &&
      activeBossCharge.charge.remainingTurns >= 2 &&
      switchPreview.phase === 'battle' &&
      switchedMember != null &&
      switchedMember.hp > 0 &&
      switchBoss != null &&
      switchBoss.hp > 0
    ) {
      for (const benchSlot of getActiveSkillSlots(switchedMember)) {
        // On follow-up turn, Section 2 will wrap-Tab to manually lock `rowTarget: 'back'` onto the charging boss.
        const followManual =
          mirror.hasManualTargetSelection || benchSlot.rowTarget === 'back';
        const followPreview = previewSkillCast(
          switchPreview,
          benchSlot,
          switchBossIdx,
          followManual,
        );
        if (followPreview !== null && followPreview.phase !== 'gameover') {
          if (cancelsBossCharge(followPreview, bossUid)) {
            followInterrupt = true;
          }
          if (
            activeBossCharge.charge.interruptKinds.includes('shield_break') &&
            switchBoss.shield > 0
          ) {
            const followBoss = followPreview.battle?.enemies.find((e) => e != null && e.uid === bossUid);
            const followShield =
              followPreview.phase === 'battle' && followBoss != null && followBoss.hp > 0
                ? followBoss.shield
                : 0;
            const shieldDmg = Math.max(0, switchBoss.shield - followShield);
            const slotHasStrip =
              benchSlot.def?.effect === 'strip_shield' ||
              benchSlot.def?.effects?.some((e) => e.kind === 'strip_shield') === true;
            if (slotHasStrip && shieldDmg > 0) {
              benchHasStrip = true;
            }
            if (shieldDmg > benchMaxShieldDmg) {
              benchMaxShieldDmg = shieldDmg;
            }
          }
        }
        // Also check follow-up `clear_adds` interrupts against living adds (e.g. `f3_fume`).
        if (
          !followInterrupt &&
          activeBossCharge.charge.interruptKinds.includes('clear_adds') &&
          switchPreview.battle !== null
        ) {
          for (let addIdx = 0; addIdx < switchPreview.battle.enemies.length; addIdx += 1) {
            const addFoe = switchPreview.battle.enemies[addIdx];
            if (addFoe == null || addFoe.hp <= 0 || addFoe.uid === bossUid) continue;
            const addFollowPreview = previewSkillCast(switchPreview, benchSlot, addIdx, true);
            if (addFollowPreview !== null && cancelsBossCharge(addFollowPreview, bossUid)) {
              followInterrupt = true;
              break;
            }
          }
        }
      }
    }
    const result: BenchBossInterruptEval = {
      valid: true,
      survivedHpRatio,
      immediateInterrupt,
      followInterrupt,
      benchHasStrip,
      benchMaxShieldDmg,
    };
    benchBossInterruptCache.set(memberIndex, result);
    return result;
  };

  // Urgent `remainingTurns === 1` `on_enter` bench interrupt check (only if switch itself cancels the ultimate).
  let urgentBossOnEnterSwitchIdx = -1;
  if (
    !mirror.lastActionWasSwitch &&
    activeBossCharge !== null &&
    activeBossCharge.charge.remainingTurns <= 1 &&
    !activeInterruptsBossCharge
  ) {
    const urgentLethalBossCharge =
      activeBossCharge.charge.pierceShield === true ||
      activeBossCharge.charge.targetRow === 'all';
    const urgentMinEntryHpRatio = urgentLethalBossCharge ? 0.35 : 0.45;
    const urgentMinSurvivedHpRatio = urgentLethalBossCharge ? 0.25 : 0.4;
    let bestUrgentScore = -Infinity;
    for (let i = 0; i < partyMembers.length; i += 1) {
      if (i === activeIndex) continue;
      const bench = partyMembers[i];
      if (bench == null || bench.hp <= 0) continue;
      const benchHpRatio = bench.hp / Math.max(1, bench.maxHp);
      if (benchHpRatio < urgentMinEntryHpRatio) continue;
      const ev = evaluateBenchBossInterrupt(i);
      if (!ev.valid || !ev.immediateInterrupt || ev.survivedHpRatio < urgentMinSurvivedHpRatio) continue;
      const score =
        Math.round(benchHpRatio * 100) +
        (getWuXingMatchup(bench.element, activeBossCharge.boss.element) === 'advantage' ? 80 : 0);
      if (score > bestUrgentScore) {
        bestUrgentScore = score;
        urgentBossOnEnterSwitchIdx = i;
      }
    }
  }

  // Pre-evaluate Section 4c(b) bench boss-charge interrupter BEFORE Section 3 pact check so
  // confirmed bench interrupters (`remainingTurns >= 2`, e.g. `f5_abyss_fume` P1 Water / P3 Metal)
  // are never preempted by risky pact attempts, and never emit polluted `['Tab', 'DigitN']` keys.
  const canSwitchForBossInterrupt =
    activeBossCharge !== null &&
    (activeBossCharge.charge.interruptKinds.some((k) => k !== 'clear_adds') ||
      livingIndices.some((idx) => idx !== activeBossCharge.bossIndex));
  let plannedBossSwitchIdx = -1;
  let plannedBossSwitchConfirmed = false;
  if (
    !mirror.lastActionWasSwitch &&
    activeBossCharge !== null &&
    activeBossCharge.charge.remainingTurns >= 2 &&
    canSwitchForBossInterrupt &&
    !activeInterruptsBossCharge
  ) {
    const wantsShieldBreak =
      activeBossCharge.charge.interruptKinds.includes('shield_break') &&
      activeBossCharge.boss.shield > 0;
    const lethalBossCharge =
      activeBossCharge.charge.pierceShield === true ||
      activeBossCharge.charge.targetRow === 'all';
    const minEntryHpRatio = lethalBossCharge ? 0.35 : 0.55;
    let bestInterrupterScore = -Infinity;
    for (let i = 0; i < partyMembers.length; i += 1) {
      if (i === activeIndex) continue;
      const bench = partyMembers[i];
      if (bench == null || bench.hp <= 0) continue;
      const benchHpRatio = bench.hp / Math.max(1, bench.maxHp);
      if (benchHpRatio < minEntryHpRatio) continue;
      const benchCounteredByAnyFoe = livingEnemies.some(
        (foe) => getWuXingMatchup(foe.element, bench.element) === 'advantage',
      );
      const ev = evaluateBenchBossInterrupt(i);
      if (!ev.valid) continue;
      const benchInterrupts = ev.immediateInterrupt || ev.followInterrupt;
      if (benchInterrupts && lethalBossCharge) {
        if (ev.survivedHpRatio < 0.25) continue;
      } else if (benchHpRatio < 0.55 || ev.survivedHpRatio < 0.45) {
        continue;
      }
      // Do not let a non-boss add's WuXing advantage (e.g. earth `seal_edict` vs water `echo_well`
      // countering fire Phase-2 `f5_warden_brazier`) veto a real-sim-confirmed safe boss interrupt;
      // keep the veto only for non-interrupting shield-strip switches, and prefer uncountered ties.
      if (benchCounteredByAnyFoe && !benchInterrupts) {
        continue;
      }
      const shieldStripUpgrade =
        wantsShieldBreak &&
        !activeHasBossStripShield &&
        ev.benchHasStrip &&
        ev.benchMaxShieldDmg > activeMaxBossShieldDmg;
      if (!benchInterrupts && !shieldStripUpgrade) {
        continue;
      }
      const candScore =
        (benchInterrupts ? 1000 : 0) +
        (ev.immediateInterrupt ? 150 : 0) +
        (ev.benchHasStrip ? 200 : 0) +
        ev.benchMaxShieldDmg * 10 +
        Math.round(benchHpRatio * 100) +
        (getWuXingMatchup(bench.element, activeBossCharge.boss.element) === 'advantage' ? 80 : 0) -
        (benchCounteredByAnyFoe ? 80 : 0);
      if (candScore > bestInterrupterScore) {
        bestInterrupterScore = candScore;
        plannedBossSwitchIdx = i;
        plannedBossSwitchConfirmed = benchInterrupts;
      }
    }
  }

  // 3. Pact evaluation (aligned 1:1 with ExploreScene.requestAttemptPact targeting selectedTargetIndex).
  // Suppress pact whenever active can immediately interrupt a charging boss, a confirmed bench
  // interrupter is ready for `remainingTurns >= 2`, or on an imminent ultimate (`remainingTurns <= 1`).
  const suppressPactForBossInterrupt =
    activeBossCharge !== null &&
    (activeInterruptsBossCharge ||
      plannedBossSwitchConfirmed ||
      (activeBossCharge.charge.remainingTurns <= 1 &&
        (activeCanInterruptBossCharge || urgentBossOnEnterSwitchIdx >= 0)));
  const canAttemptPact =
    !suppressPactForBossInterrupt &&
    target != null &&
    target.hp > 0 &&
    !alreadyPacted &&
    targetPactFactors.conditionMet &&
    battle.pactAttempts < battle.maxPactAttempts;
  const highConfidenceThresholdBp = activeHpRatio < 0.28 ? 7000 : 4500;
  const highConfidencePact = canAttemptPact && targetPactFactors.chanceBp >= highConfidenceThresholdBp;
  const healthyMidConfidencePact =
    canAttemptPact &&
    targetPactFactors.chanceBp >= 3800 &&
    activeHpRatio >= 0.45 &&
    !activeHasCastablePactSetup &&
    setupBenchIdx < 0;

  if (highConfidencePact || healthyMidConfidencePact) {
    const validPartyCount = partyMembers.filter((m) => m != null).length;
    const opensModal = shouldOpenPactReplaceModal({
      phase: state.phase,
      partySize: validPartyCount,
      partyMaxSize: state.party.maxSize,
      hasLivingActiveMember: active.hp > 0,
      hasLivingEnemy: true,
      pactConditionMet: targetPactFactors.conditionMet,
      pactAttempts: battle.pactAttempts,
      maxPactAttempts: battle.maxPactAttempts,
    });
    mirror.lastActionWasSwitch = false;
    if (opensModal) {
      const replaceSlotIndex = resolveRecommendedPactReplaceSlot(
        state.party.members,
        state.party.activeIndex,
        target?.speciesId,
      );
      if (replaceSlotIndex === -1) {
        return {
          keys: [...prefixKeys, 'KeyP', 'Digit0'],
          expectsPactReplaceModal: true,
          simInput: {
            type: 'attempt_pact',
            targetIndex: selectedTargetIndex,
            replaceSlotIndex: -1,
          },
          reason: `pact_codex_only_chance_${Math.round(targetPactFactors.chanceBp / 100)}pct`,
        };
      }
      return {
        keys: [...prefixKeys, 'KeyP', `Digit${replaceSlotIndex + 1}`],
        expectsPactReplaceModal: true,
        simInput: {
          type: 'attempt_pact',
          targetIndex: selectedTargetIndex,
          replaceSlotIndex,
        },
        reason: `pact_replace_slot_${replaceSlotIndex + 1}_chance_${Math.round(targetPactFactors.chanceBp / 100)}pct`,
      };
    }
    return {
      keys: [...prefixKeys, 'KeyP'],
      expectsPactReplaceModal: false,
      simInput: {
        type: 'attempt_pact',
        targetIndex: selectedTargetIndex,
      },
      reason: `pact_direct_chance_${Math.round(targetPactFactors.chanceBp / 100)}pct`,
    };
  }

  // 4. Tactical switch if active HP is low and a healthier/advantaged bench ally is available
  // (rank ALL eligible uncountered bench candidates and pick the highest-scoring survivor via real-sim lookahead).
  if (!mirror.lastActionWasSwitch && !suppressPactForBossInterrupt && activeHpRatio <= 0.32 && target != null) {
    const activeRel = getWuXingMatchup(active.element, target.element);
    const rankedCandidates: Array<{ readonly idx: number; readonly score: number }> = [];
    for (let i = 0; i < partyMembers.length; i += 1) {
      if (i === activeIndex) continue;
      const bench = partyMembers[i];
      if (bench == null || bench.hp <= 0) continue;
      const benchHpRatio = bench.hp / Math.max(1, bench.maxHp);
      const benchRel = getWuXingMatchup(bench.element, target.element);
      const benchCounteredByAnyFoe = livingEnemies.some(
        (foe) => getWuXingMatchup(foe.element, bench.element) === 'advantage',
      );
      let benchInterruptsActiveCharge = false;
      if (activeBossCharge !== null && !activeInterruptsBossCharge) {
        const bossEval = evaluateBenchBossInterrupt(i);
        benchInterruptsActiveCharge =
          bossEval.valid &&
          bossEval.survivedHpRatio >= 0.4 &&
          (bossEval.immediateInterrupt ||
            (activeBossCharge.charge.remainingTurns >= 2 && bossEval.followInterrupt));
      }
      const clearlyBetter =
        benchHpRatio >= 0.55 &&
        (benchInterruptsActiveCharge ||
          (!benchCounteredByAnyFoe &&
            (benchRel === 'advantage' ||
              (benchRel !== 'disadvantage' && benchHpRatio >= activeHpRatio + 0.3) ||
              (activeRel === 'disadvantage' && benchRel !== 'disadvantage'))));
      if (!clearlyBetter) continue;
      rankedCandidates.push({
        idx: i,
        score:
          scoreBenchCandidate(bench, target.element, livingEnemies, target.uid) +
          (benchInterruptsActiveCharge ? 1500 : 0),
      });
    }
    rankedCandidates.sort((a, b) => b.score - a.score);
    for (const candidate of rankedCandidates) {
      const switchPreview = step(
        state,
        { type: 'switch_active', memberIndex: candidate.idx },
        CONTENT_PACK,
      );
      const switchedMember = resolveSwitchedPreviewMember(
        switchPreview,
        partyMembers,
        candidate.idx,
      );
      const switchSurvives =
        !switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored') &&
        switchPreview.phase !== 'gameover' &&
        (switchPreview.phase !== 'battle' ||
          (switchedMember != null &&
            switchedMember.hp > 0 &&
            switchedMember.hp / Math.max(1, switchedMember.maxHp) >= 0.4));
      if (switchSurvives) {
        restorePreBossFocus();
        mirror.lastActionWasSwitch = true;
        return {
          keys: [...prefixKeys, `Digit${candidate.idx + 1}`],
          simInput: { type: 'switch_active', memberIndex: candidate.idx },
          reason: `switch_low_hp_to_slot_${candidate.idx + 1}`,
        };
      }
    }
  }

  // 4b. Stalemate breaker: on long fights (turn >= 12) when NO boss charge is active (leaving 4c in
  // full control of boss charge interrupts), compare a single turn-invariant transitive offense scalar
  // across active vs healthy bench allies so switching A -> B and B -> A are mathematically mutually
  // exclusive (impossible to oscillate). At turn >= 16 (deep stalemate, e.g. low-power support vs
  // shield-healing tank), include active non-stack-gated direct skill power + turn-invariant static
  // shield-kit strip bonus and relax element veto while requiring >= 50% post-switch HP via lookahead.
  if (
    !mirror.lastActionWasSwitch &&
    !suppressPactForBossInterrupt &&
    activeBossCharge === null &&
    battle.turn >= 12 &&
    target != null
  ) {
    const deepStalemate = battle.turn >= 16;
    const memberMaxDirectPower = (member: CreatureInstance): number => {
      const skillIds = Array.isArray(member.skillIds) ? member.skillIds : [];
      let maxPow = 0;
      for (const sid of skillIds) {
        const def = SKILL_BY_ID.get(sid);
        if (
          def === undefined ||
          def.trigger !== 'active' ||
          (def.target !== 'enemy_active' && def.target !== 'enemy_all') ||
          def.cost?.type === 'stacks'
        ) {
          continue;
        }
        let effPow = 0;
        if (def.effects !== undefined) {
          for (const eff of def.effects) {
            if (eff.kind === 'damage') {
              effPow = Math.max(effPow, eff.power * Math.max(1, eff.hits ?? 1));
            }
          }
        } else if (def.effect === 'damage') {
          effPow =
            typeof def.basePower === 'number' && Number.isFinite(def.basePower) ? def.basePower : 0;
        }
        if (effPow > maxPow) maxPow = effPow;
      }
      return maxPow;
    };
    const memberHasStripShield = (member: CreatureInstance): boolean =>
      Array.isArray(member.skillIds) &&
      member.skillIds.some((sid) => {
        const def = SKILL_BY_ID.get(sid);
        if (
          def === undefined ||
          def.trigger !== 'active' ||
          (def.target !== 'enemy_active' && def.target !== 'enemy_all') ||
          def.cost?.type === 'stacks'
        ) {
          return false;
        }
        return (
          def.effect === 'strip_shield' ||
          def.effects?.some((e) => e.kind === 'strip_shield') === true
        );
      });
    const skillGrantsShield = (sid: string, requireAllyAll: boolean): boolean => {
      const def = SKILL_BY_ID.get(sid);
      if (def === undefined) return false;
      if (requireAllyAll && def.target !== 'ally_all') return false;
      return def.effect === 'shield' || def.effects?.some((e) => e.kind === 'shield') === true;
    };
    const targetSpecies = SPECIES_BY_ID.get(target.speciesId);
    const targetHasShieldKit =
      (targetSpecies?.startingShield ?? 0) > 0 ||
      (Array.isArray(target.skillIds) && target.skillIds.some((sid: string) => skillGrantsShield(sid, false))) ||
      livingEnemies.some((foe) =>
        Array.isArray(foe.skillIds) && foe.skillIds.some((sid: string) => skillGrantsShield(sid, true)),
      );
    const effectiveOffense = (member: CreatureInstance): number => {
      const rel = getWuXingMatchup(member.element, target.element);
      const mult = rel === 'advantage' ? 1.25 : rel === 'disadvantage' ? 0.8 : 1.0;
      if (!deepStalemate) {
        return member.atk * mult;
      }
      const stripBonus = targetHasShieldKit && memberHasStripShield(member) ? 10 : 0;
      return member.atk * mult + memberMaxDirectPower(member) * 0.8 + stripBonus;
    };
    const activeEff = effectiveOffense(active);
    const minPostSwitchRatio = deepStalemate ? 0.5 : 0.4;
    let bestBreakerIdx = -1;
    let bestBreakerEff = activeEff + (deepStalemate ? 4 : 3);
    for (let i = 0; i < partyMembers.length; i += 1) {
      if (i === activeIndex) continue;
      const bench = partyMembers[i];
      if (bench == null || bench.hp <= 0) continue;
      const benchHpRatio = bench.hp / Math.max(1, bench.maxHp);
      if (benchHpRatio < 0.55) continue;
      const benchRel = getWuXingMatchup(bench.element, target.element);
      if (!deepStalemate) {
        if (benchRel === 'disadvantage') continue;
        if (livingEnemies.some((foe) => getWuXingMatchup(foe.element, bench.element) === 'advantage')) {
          continue;
        }
      }
      const benchEff = effectiveOffense(bench);
      if (benchEff < bestBreakerEff) continue;
      const switchPreview = step(state, { type: 'switch_active', memberIndex: i }, CONTENT_PACK);
      if (switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored')) continue;
      const switchedMember = resolveSwitchedPreviewMember(switchPreview, partyMembers, i);
      if (
        switchPreview.phase === 'gameover' ||
        (switchPreview.phase === 'battle' &&
          (switchedMember == null ||
            switchedMember.hp <= 0 ||
            switchedMember.hp / Math.max(1, switchedMember.maxHp) < minPostSwitchRatio))
      ) {
        continue;
      }
      if (benchEff > bestBreakerEff || bestBreakerIdx === -1) {
        bestBreakerEff = benchEff;
        bestBreakerIdx = i;
      }
    }
    if (bestBreakerIdx >= 0) {
      restorePreBossFocus();
      mirror.lastActionWasSwitch = true;
      return {
        keys: [...prefixKeys, `Digit${bestBreakerIdx + 1}`],
        simInput: { type: 'switch_active', memberIndex: bestBreakerIdx },
        reason: `switch_stalemate_breaker_to_slot_${bestBreakerIdx + 1}`,
      };
    }
  }

  // 4c. Boss charge interrupter switch:
  // (a) On imminent ultimate (`remainingTurns <= 1`), switch in a healthy `on_enter` interrupter if available.
  if (urgentBossOnEnterSwitchIdx >= 0) {
    restorePreBossFocus();
    mirror.lastActionWasSwitch = true;
    return {
      keys: [...prefixKeys, `Digit${urgentBossOnEnterSwitchIdx + 1}`],
      simInput: { type: 'switch_active', memberIndex: urgentBossOnEnterSwitchIdx },
      reason: `switch_boss_interrupt_on_enter_to_slot_${urgentBossOnEnterSwitchIdx + 1}`,
    };
  }

  // (b) On channeling turn (`remainingTurns >= 2`), switch in the pre-evaluated bench interrupter /
  // shield breaker without emitting bogus Section-2 `'Tab'` focus keys.
  if (plannedBossSwitchIdx >= 0) {
    restorePreBossFocus();
    mirror.lastActionWasSwitch = true;
    return {
      keys: [...prefixKeys, `Digit${plannedBossSwitchIdx + 1}`],
      simInput: { type: 'switch_active', memberIndex: plannedBossSwitchIdx },
      reason: plannedBossSwitchConfirmed
        ? `switch_boss_charge_interrupter_to_slot_${plannedBossSwitchIdx + 1}`
        : `switch_boss_shield_breaker_to_slot_${plannedBossSwitchIdx + 1}`,
    };
  }

  // 5. Tactical switch-in of healthy weakness/calm bench ally for early pact setup.
  if (setupBenchIdx >= 0) {
    restorePreBossFocus();
    mirror.lastActionWasSwitch = true;
    return {
      keys: [...prefixKeys, `Digit${setupBenchIdx + 1}`],
      simInput: { type: 'switch_active', memberIndex: setupBenchIdx },
      reason: `switch_pact_setup_to_slot_${setupBenchIdx + 1}`,
    };
  }

  // 6. Pick best legal active skill (KeyJ / KeyK / KeyL).
  const livingCount = livingIndices.length;
  const frontLiving = enemies.find((e) => e != null && e.hp > 0 && e.row === 'front');

  let bestSlot: ActiveSkillSlot | null = null;
  let bestScore = -Infinity;

  for (const { slot, preview } of castableSlots) {
    const def = slot.def;
    const slotInterruptsBossCharge =
      activeBossCharge !== null && cancelsBossCharge(preview, activeBossCharge.boss.uid);
    const bossPierceShieldActive =
      activeBossCharge !== null &&
      activeBossCharge.charge.pierceShield === true &&
      !slotInterruptsBossCharge;
    const usesBackAuto =
      !mirror.hasManualTargetSelection && slot.rowTarget === 'back' && backLiving !== undefined;
    const effTargetIdx = usesBackAuto ? backLivingIdx : selectedTargetIndex;
    const effTarget = usesBackAuto ? backLiving : target;

    const backRowDamageMultiplier = resolveBackRowDamageMultiplier({
      effTarget,
      frontLiving,
      ...(slot.rowTarget !== undefined ? { rowTarget: slot.rowTarget } : {}),
      ...(def?.target !== undefined ? { skillTarget: def.target } : {}),
    });
    const rawBasePower = def?.basePower ?? def?.power ?? 100;
    const isDirectDamageSkill =
      def === undefined ||
      def.effect === 'damage' ||
      def.effects?.some(
        (e) => e.kind === 'damage' || (e.kind === 'detonate_status' && e.bonusEffect !== 'shield'),
      ) === true;
    const isAllyOrSelfSkill =
      def?.target === 'self' || def?.target === 'ally_all' || def?.target === 'ally_active';
    const activeAlreadySafe =
      (activeHpRatio >= 0.75 && active.shield >= 12) ||
      (battle.turn >= 10 && activeHpRatio >= 0.65 && active.shield >= 8);
    let score = isDirectDamageSkill
      ? Math.round(rawBasePower * backRowDamageMultiplier) +
        (activeAlreadySafe && battle.turn >= 6 ? 25 : 0)
      : activeAlreadySafe
        ? 0
        : Math.min(18, Math.round(rawBasePower * 0.6));
    const skillElement = def?.element ?? active.element;

    if (effTarget !== undefined) {
      const rel = getWuXingMatchup(skillElement, effTarget.element);
      if (isDirectDamageSkill && !isAllyOrSelfSkill) {
        if (rel === 'advantage') {
          score += 85;
        } else if (rel === 'disadvantage') {
          score -= 55;
        }
      }

      const hasStrip =
        def?.effect === 'strip_shield' ||
        def?.effects?.some((e) => e.kind === 'strip_shield') === true;
      if (effTarget.shield > 0 && hasStrip) {
        score += 95;
      }

      const effAlreadyPacted = isSpeciesAlreadyPacted(state, effTarget.speciesId);
      if (!effAlreadyPacted && battle.pactAttempts < battle.maxPactAttempts) {
        const effFactors =
          effTargetIdx === selectedTargetIndex
            ? targetPactFactors
            : computeEffectivePactFactorsForTarget(state, effTargetIdx);
        const setup = getSkillPactSetupInfo(def, active, effTarget);

        // Score weakness/calm pact setup whenever unbound foe has chanceBp < 6500 AND skill won't kill it.
        const previewEffTarget = findPreviewEnemy(enemies, preview, effTarget, effTargetIdx);
        const killsEffTarget =
          preview.phase !== 'battle' || previewEffTarget == null || previewEffTarget.hp <= 0;
        const effEnemyHostility = Math.max(0, effTarget.hostility ?? 0);
        if (effFactors.chanceBp < 6500 && !killsEffTarget) {
          const usefulWeak =
            setup.weaknessStacks > 0 && effTarget.weakness < 4
              ? Math.min(setup.weaknessStacks, 4 - effTarget.weakness)
              : 0;
          const usefulCalm =
            setup.calmDelta > 0 && effEnemyHostility > 0
              ? Math.min(setup.calmDelta, effEnemyHostility)
              : 0;
          if (usefulWeak > 0) {
            score += usefulWeak * 65;
          }
          if (usefulCalm > 0) {
            score += usefulCalm * 4;
          }
          if (
            setup.isZeroDamage &&
            (usefulWeak > 0 || usefulCalm > 0) &&
            effTarget.hp / Math.max(1, effTarget.maxHp) < 0.55
          ) {
            score += 45;
          }
        }

        const cond = effFactors.bondCondition;
        if (!effFactors.conditionMet && cond != null) {
          if (cond.kind === 'min_weakness' && setup.weaknessStacks > 0 && !killsEffTarget) {
            score += 70;
          } else if (cond.kind === 'shield_broken' && effTarget.shield > 0 && hasStrip && !killsEffTarget) {
            score += 75;
          } else if (
            cond.kind === 'advantage_hits' &&
            rel === 'advantage' &&
            !killsEffTarget &&
            skillDealsDirectHit(def, {
              isAlreadyActive: true,
              targetRow: effTarget.row,
              hasLivingBackEnemy: backLiving !== undefined,
            })
          ) {
            score += 80;
          } else if (cond.kind === 'hp_below_pct') {
            const reqPct = Math.max(1, Math.min(99, Math.floor(cond.value ?? 50)));
            if (killsEffTarget) {
              // Overkill guard: avoid accidentally slaying an unbound hp_below_pct species.
              score -= 220;
            } else if (previewEffTarget !== undefined && previewEffTarget.hp * 100 < previewEffTarget.maxHp * reqPct) {
              score += 120;
            }
          }
        } else if (
          cond?.kind === 'hp_below_pct' &&
          !setup.isZeroDamage &&
          (!battle.isBoss || effFactors.chanceBp >= 3800)
        ) {
          if (killsEffTarget) {
            score -= 180;
          }
        }
        // On a low-pact-chance boss (`chanceBp < 3800`), never stall a guaranteed boss kill for weak
        // zero-damage pact setup (e.g. Phase-3 `f5_warden_brazier` re-arming +90 shield / 360-power AOE),
        // even when a back-row add keeps `preview.phase === 'battle'`.
        const isEffBossTarget = isBossTargetEnemy(battle, effTarget);
        if (
          battle.isBoss &&
          killsEffTarget &&
          preview.phase !== 'gameover' &&
          (preview.phase === 'explore' || isEffBossTarget) &&
          effFactors.chanceBp < 3800
        ) {
          score += 400;
        }
      }

      // Multi-target / effect bonuses
      if (def?.target === 'enemy_all' && livingCount >= 2) {
        score += 45;
      }
      if (def?.effects !== undefined) {
        for (const eff of def.effects) {
          if (eff.kind === 'damage') {
            score += Math.floor(
              eff.power * Math.max(1, eff.hits ?? 1) * 0.45 * backRowDamageMultiplier,
            );
          } else if (eff.kind === 'detonate_status') {
            const holder = eff.from === 'self' ? active : effTarget;
            const stacks = getStatusStacks(holder, eff.statusId);
            if (eff.bonusEffect === 'shield') {
              const needShield =
                !bossPierceShieldActive && (activeHpRatio < 0.65 || active.shield < 12);
              score += stacks > 0 ? (needShield ? Math.min(35, stacks * 15) : -25) : -35;
            } else {
              score += stacks > 0 ? Math.round(stacks * 40 * backRowDamageMultiplier) : -35;
            }
          } else if (eff.kind === 'heal') {
            score += activeHpRatio < 0.55 ? 55 : activeHpRatio < 0.85 ? 12 : -15;
          } else if (eff.kind === 'shield') {
            score += bossPierceShieldActive
              ? -25
              : activeHpRatio < 0.55 && active.shield < 12
                ? 50
                : active.shield < 12 && !activeAlreadySafe
                  ? 12
                  : -18;
          } else if (eff.kind === 'apply_status' && eff.target === 'target') {
            score += 20;
          } else if (eff.kind === 'apply_status' && eff.target === 'enemy_all') {
            score += livingCount >= 2 ? 28 : 20;
          }
        }
      }
    }

    if (def?.effects === undefined || def.effects.length === 0) {
      if (def?.effect === 'heal') {
        score += activeHpRatio < 0.5 ? 60 : activeHpRatio < 0.85 ? 5 : -20;
      } else if (def?.effect === 'shield') {
        score += !bossPierceShieldActive && activeHpRatio < 0.5 && active.shield < 12 ? 60 : -25;
      }
    }

    // Slight preference to avoid paying HP cost when already low HP
    if (def?.cost.type === 'hp_pct' && activeHpRatio < 0.45) {
      score -= 45;
    }

    // Boss charge interrupt, shield-break (`f3_abyss`), and 2-turn `min_weakness` setup (`f3_kiln`) scoring
    if (activeBossCharge !== null && preview.phase !== 'gameover') {
      if (slotInterruptsBossCharge) {
        score += 350;
      }
      if (
        activeBossCharge.charge.interruptKinds.includes('shield_break') &&
        activeBossCharge.boss.shield > 0
      ) {
        const previewBoss = preview.battle?.enemies.find(
          (e) => e != null && e.uid === activeBossCharge.boss.uid,
        );
        const killsBoss =
          preview.phase !== 'battle' || previewBoss == null || previewBoss.hp <= 0;
        if (!killsBoss) {
          const shieldReduction = Math.max(0, activeBossCharge.boss.shield - previewBoss.shield);
          score += shieldReduction * 8;
          const hasPierceShield =
            def?.effects?.some((e) => e.kind === 'damage' && e.pierceShield === true) === true;
          if (hasPierceShield && shieldReduction === 0) {
            score -= 120;
          }
        }
      }
      if (
        bossMinWeaknessTarget !== null &&
        activeBossCharge.charge.remainingTurns >= 2 &&
        activeBossCharge.boss.weakness < bossMinWeaknessTarget &&
        !slotInterruptsBossCharge
      ) {
        const previewBoss = preview.battle?.enemies.find(
          (e) => e != null && e.uid === activeBossCharge.boss.uid,
        );
        if (preview.phase === 'battle' && previewBoss != null && previewBoss.hp > 0) {
          const needed = bossMinWeaknessTarget - activeBossCharge.boss.weakness;
          const gained = Math.min(
            needed,
            Math.max(0, previewBoss.weakness - activeBossCharge.boss.weakness),
          );
          if (gained > 0) {
            score += gained * 140;
          }
        }
      }
    }

    if (preview.phase === 'gameover') {
      score -= 5000;
    }

    if (score > bestScore) {
      bestScore = score;
      bestSlot = slot;
    }
  }

  if (bestSlot === null) {
    const benchIdx = chooseBestBenchMember(
      partyMembers,
      activeIndex,
      target?.element,
      livingEnemies,
      target?.uid,
    );
    if (benchIdx >= 0) {
      const switchPreview = step(state, { type: 'switch_active', memberIndex: benchIdx }, CONTENT_PACK);
      if (!switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        restorePreBossFocus();
        mirror.lastActionWasSwitch = true;
        return {
          keys: [...prefixKeys, `Digit${benchIdx + 1}`],
          simInput: { type: 'switch_active', memberIndex: benchIdx },
          reason: `switch_no_castable_skill_to_slot_${benchIdx + 1}`,
        };
      }
    }
    if (!battle.isBoss) {
      const fleePreview = step(state, { type: 'flee' }, CONTENT_PACK);
      if (!fleePreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        restorePreBossFocus();
        mirror.lastActionWasSwitch = false;
        return {
          keys: ['KeyF'],
          simInput: { type: 'flee' },
          reason: 'flee_no_castable_skill',
        };
      }
    }
    let fallbackSlot = activeSlots[0];
    if (
      fallbackSlot === undefined &&
      Array.isArray(active.skillIds) &&
      active.skillIds.length > 0
    ) {
      const blindKeyJSlot: ActiveSkillSlot = {
        slotPosition: 0,
        keyCode: 'KeyJ',
        skillId: 'basic_strike',
        skillIndex: 0,
        def: undefined,
        rowTarget: undefined,
      };
      if (
        previewSkillCast(
          state,
          blindKeyJSlot,
          selectedTargetIndex,
          mirror.hasManualTargetSelection,
        ) !== null
      ) {
        fallbackSlot = blindKeyJSlot;
      }
    }
    if (fallbackSlot === undefined) {
      throw new Error(`No castable skill, bench ally, or flee available for ${active.speciesId}`);
    }
    bestSlot = fallbackSlot;
  }

  const chosenSlot = bestSlot;
  const targetIndex = resolveSkillDispatchTargetIndex({
    ...(chosenSlot.rowTarget !== undefined ? { skillRowTarget: chosenSlot.rowTarget } : {}),
    selectedTargetIndex,
    hasManualTargetSelection: mirror.hasManualTargetSelection,
  });

  mirror.lastActionWasSwitch = false;
  return {
    keys: [...prefixKeys, chosenSlot.keyCode],
    simInput: {
      type: 'use_skill',
      skillIndex: chosenSlot.skillIndex,
      ...(targetIndex !== undefined ? { targetIndex } : {}),
    },
    reason: `cast_${chosenSlot.skillId}_via_${chosenSlot.keyCode}`,
  };
}

function hasValidPoint(p: Point | null | undefined): p is Point {
  return p != null && Number.isInteger(p.x) && Number.isInteger(p.y);
}

function isWalkable(floor: DungeonFloor, x: number, y: number): boolean {
  if (
    floor == null ||
    !Array.isArray(floor.tiles) ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0 ||
    !Number.isInteger(x) ||
    !Number.isInteger(y) ||
    x < 0 ||
    y < 0 ||
    x >= floor.width ||
    y >= floor.height
  ) {
    return false;
  }
  const idx = y * floor.width + x;
  const tile = floor.tiles[idx];
  return idx >= 0 && idx < floor.tiles.length && tile != null && tile !== 'wall';
}

function pointKey(p: Point): string {
  return `${p.x},${p.y}`;
}

/**
 * Mirrors `src/sim/dungeon/movement.ts:30-42` (`getActiveDisengageGraceSteps`).
 * While `>= 2`, stepping directly onto a non-boss encounter tile passes through without engaging.
 */
function getActiveDisengageGraceSteps(enc: EncounterNode): number {
  const raw = enc.disengageGraceSteps;
  if (
    enc.resolved === false &&
    enc.tier !== 'boss' &&
    typeof raw === 'number' &&
    Number.isInteger(raw) &&
    raw > 0
  ) {
    return Math.min(raw, 3);
  }
  return 0;
}

export function bfsPath(
  floor: DungeonFloor,
  from: Point,
  targets: ReadonlySet<string>,
  avoidEncounters: boolean,
  avoidTraps = false,
  avoidFirstStepCoords?: ReadonlySet<string>,
): readonly Direction[] | null {
  if (
    floor == null ||
    !hasValidPoint(from) ||
    targets == null ||
    targets.size === 0 ||
    !Array.isArray(floor.tiles) ||
    !Number.isInteger(floor.width) ||
    !Number.isInteger(floor.height) ||
    floor.width <= 0 ||
    floor.height <= 0
  ) {
    return null;
  }
  const startKey = pointKey(from);
  if (targets.has(startKey)) {
    return [];
  }

  const blocked = new Set<string>();
  const firstStepPassThrough = new Set<string>();
  if (avoidEncounters && Array.isArray(floor.encounters)) {
    for (const enc of floor.encounters) {
      if (enc != null && !enc.resolved && hasValidPoint(enc.pos)) {
        const key = pointKey(enc.pos);
        if (!targets.has(key)) {
          blocked.add(key);
          // Only step 0 (`cur.path.length === 0`) may pass through an adjacent disengaged COMMON encounter
          // (`grace >= 2` per `movement.ts:368`): elites stay blocked under `avoidEncounters=true` so a
          // wounded party never traps itself behind a just-fled elite, and step >= 1 detours stay blocked
          // because `disengageGraceSteps` decrements on every move.
          if (
            enc.tier === 'common' &&
            Math.abs(from.x - enc.pos.x) + Math.abs(from.y - enc.pos.y) === 1 &&
            getActiveDisengageGraceSteps(enc) >= 2
          ) {
            firstStepPassThrough.add(key);
          }
        }
      }
    }
  }
  if (avoidTraps && Array.isArray(floor.traps)) {
    for (const trap of floor.traps) {
      if (
        trap != null &&
        !trap.triggered &&
        !trap.disarmed &&
        trap.visible !== false &&
        hasValidPoint(trap.pos)
      ) {
        const key = pointKey(trap.pos);
        if (!targets.has(key)) {
          blocked.add(key);
          firstStepPassThrough.delete(key);
        }
      }
    }
  }

  const visited = new Set<string>([startKey]);
  const queue: Array<{ readonly pos: Point; readonly path: Direction[] }> = [
    { pos: from, path: [] },
  ];

  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++]!;
    for (const dir of DIRECTIONS) {
      const vec = DIR_VEC[dir];
      const nx = cur.pos.x + vec.dx;
      const ny = cur.pos.y + vec.dy;
      if (!isWalkable(floor, nx, ny)) {
        continue;
      }
      const nKey = `${nx},${ny}`;
      if (
        cur.path.length === 0 &&
        avoidFirstStepCoords !== undefined &&
        avoidFirstStepCoords.has(nKey)
      ) {
        continue;
      }
      const isBlockedHere =
        blocked.has(nKey) && !(cur.path.length === 0 && firstStepPassThrough.has(nKey));
      if (visited.has(nKey) || isBlockedHere) {
        continue;
      }
      const nextPath = [...cur.path, dir];
      if (targets.has(nKey)) {
        return nextPath;
      }
      visited.add(nKey);
      queue.push({
        pos: { x: nx, y: ny },
        path: nextPath,
      });
    }
  }
  return null;
}

/**
 * Exact 8 resonance tags mirrored from `src/sim/battle/relicSynergy.ts` / `eliteTrialAndSynergyOverlay.ts`.
 * `RelicDef.synergyTags` also carries descriptive metadata tags (`detonate`, `control`, `dungeon`, etc.)
 * that do NOT trigger relic synergies and MUST be excluded from 2pc/3pc progression scoring.
 */
const VALID_RELIC_SYNERGY_TAGS: ReadonlySet<string> = new Set<RelicSynergyTag>([
  'corrode',
  'ember',
  'echo',
  'seal',
  'bond',
  'breaker',
  'sustain',
  'burst',
]);

export function chooseBestShrineOptionIndex(
  relicIds: readonly string[],
  partyMembers?: readonly CreatureInstance[],
  relicLookup?: ReadonlyMap<string, RelicDef>,
  options?: {
    readonly ownedRelics?: readonly RelicInstance[];
    readonly relicSynergyMode?: boolean;
  },
): number {
  if (!Array.isArray(relicIds) || relicIds.length === 0) {
    return -1;
  }
  const lookup = relicLookup ?? RELIC_BY_ID;
  const hasParty = Array.isArray(partyMembers) && partyMembers.length > 0;
  const ownedRelicIdSet = new Set<string>();
  const ownedTagCounts = new Map<string, number>();
  if (options?.relicSynergyMode === true && Array.isArray(options.ownedRelics)) {
    for (const r of options.ownedRelics) {
      if (r == null || !r.active || ownedRelicIdSet.has(r.id)) continue;
      ownedRelicIdSet.add(r.id);
      const ownedDef = lookup.get(r.id);
      if (ownedDef === undefined) continue;
      const seenTags = new Set<string>();
      for (const tag of ownedDef.synergyTags) {
        if (!VALID_RELIC_SYNERGY_TAGS.has(tag) || seenTags.has(tag)) continue;
        seenTags.add(tag);
        ownedTagCounts.set(tag, (ownedTagCounts.get(tag) ?? 0) + 1);
      }
    }
  }
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < relicIds.length; i += 1) {
    const id = relicIds[i];
    const def = id !== undefined ? lookup.get(id) : undefined;
    let score = 50;
    if (def !== undefined) {
      if (def.category === 'combat') score += 20;
      else if (def.category === 'pact') score += 18;
      else if (def.category === 'dungeon') score += 14;

      if (def.rarity === 'rare') score += 14;
      else if (def.rarity === 'uncommon') score += 8;

      // Score primary upside synergy against current party (penalize 0-match clan/element/status locks).
      // Distinguish full body/0-cost-generator element matches from secondary off-element/costed skill matches
      // so weak common off-element relics with heavy downsides are still skipped while high-potency rare
      // elemental relics (e.g. `relic_earth_cong` for `echo_eave`'s `echo_shatter`) are still picked.
      const memberElementMatchStrength = (
        member: CreatureInstance,
        el: Element,
        requireDamage: boolean,
      ): 'primary' | 'secondary' | 'none' => {
        const skillIds = Array.isArray(member.skillIds) ? member.skillIds : [];
        if (skillIds.length === 0) {
          return member.element === el ? 'primary' : 'none';
        }
        let hasAnyActiveMatchingSkill = false;
        let hasZeroCostMatchingSkill = false;
        let hasAnyPassiveMatchingSkill = false;
        for (const sid of skillIds) {
          const sk = SKILL_BY_ID.get(sid);
          const isActiveTrigger = sk?.trigger === 'active';
          const isPassiveTrigger =
            sk?.trigger === 'on_enter' ||
            sk?.trigger === 'on_turn_end' ||
            sk?.trigger === 'on_break';
          if (
            sk !== undefined &&
            (isActiveTrigger || isPassiveTrigger) &&
            (sk.target === 'enemy_active' || sk.target === 'enemy_all') &&
            sk.element === el
          ) {
            const dealsDamage =
              !requireDamage ||
              sk.effect === 'damage' ||
              sk.effect === 'strip_shield' ||
              sk.effects?.some(
                (e) =>
                  e.kind === 'damage' ||
                  e.kind === 'strip_shield' ||
                  (e.kind === 'detonate_status' && e.bonusEffect !== 'shield'),
              ) === true;
            if (!dealsDamage) {
              continue;
            }
            if (isActiveTrigger) {
              hasAnyActiveMatchingSkill = true;
              if (sk.cost.type === 'none') {
                hasZeroCostMatchingSkill = true;
              }
            } else {
              hasAnyPassiveMatchingSkill = true;
            }
          }
        }
        if (hasAnyActiveMatchingSkill) {
          return member.element === el || hasZeroCostMatchingSkill ? 'primary' : 'secondary';
        }
        return hasAnyPassiveMatchingSkill ? 'secondary' : 'none';
      };
      const memberAppliesStatus = (member: CreatureInstance, statusId: string): boolean =>
        (Array.isArray(member.skillIds) ? member.skillIds : []).some((sid) => {
          const sk = SKILL_BY_ID.get(sid);
          if (sk === undefined) return false;
          if (
            sk.statusId === statusId ||
            sk.effects?.some((e) => e.kind === 'apply_status' && e.statusId === statusId) === true
          ) {
            return true;
          }
          if (statusId === 'weakness') {
            return (
              (sk.weaknessStacks ?? 0) > 0 ||
              sk.effect === 'apply_weakness' ||
              sk.effects?.some((e) => e.kind === 'detonate_status' && e.bonusEffect === 'weakness') ===
                true
            );
          }
          return false;
        });
      const memberHasEchoSkill = (member: CreatureInstance): boolean => {
        const skillIds = Array.isArray(member.skillIds) ? member.skillIds : [];
        if (skillIds.length === 0) {
          return member.clan === 'echo';
        }
        return skillIds.some((sid) => {
          const sk = SKILL_BY_ID.get(sid);
          return sk?.effects?.some((e) => e.kind === 'damage' && (e.echoRatioBp ?? 0) > 0) === true;
        });
      };
      const memberHasHpPctSkill = (member: CreatureInstance): boolean =>
        (Array.isArray(member.skillIds) ? member.skillIds : []).some((sid) => {
          const sk = SKILL_BY_ID.get(sid);
          return sk?.cost?.type === 'hp_pct';
        });
      for (const eff of def.effects) {
        const isEchoOnly =
          (eff.hook === 'on_turn_end' && eff.op.op === 'add_damage_bp' && eff.op.value > 0) ||
          (eff.op.op === 'modify_echo_ratio_bp' && eff.op.value > 0);
        const isHpCostOnly =
          eff.op.op === 'modify_self_hp_cost_bp' && eff.op.value < 0;
        const hasFilter =
          eff.clanFilter !== undefined ||
          eff.elementFilter !== undefined ||
          eff.triggerStatusId !== undefined ||
          isEchoOnly ||
          isHpCostOnly;
        const requireDamageForElement = eff.op.op === 'add_damage_bp';
        let fullMatches = 0;
        let partialMatches = 0;
        if (hasFilter && hasParty) {
          for (const member of partyMembers) {
            if (member == null) continue;
            const clanOk = eff.clanFilter === undefined || member.clan === eff.clanFilter;
            const elStrength =
              eff.elementFilter === undefined
                ? 'primary'
                : memberElementMatchStrength(member, eff.elementFilter, requireDamageForElement);
            const statusOk =
              eff.triggerStatusId === undefined ||
              memberAppliesStatus(member, eff.triggerStatusId);
            const echoOk = !isEchoOnly || memberHasEchoSkill(member);
            const hpCostOk = !isHpCostOnly || memberHasHpPctSkill(member);
            if (clanOk && statusOk && echoOk && hpCostOk) {
              if (elStrength === 'primary') {
                fullMatches += 1;
              } else if (elStrength === 'secondary') {
                partialMatches += 1;
              }
            }
          }
          const totalMatches = fullMatches + partialMatches;
          if (totalMatches === 0) {
            score -= 45;
          } else if (fullMatches >= 2) {
            score += 15;
          } else if (fullMatches === 1) {
            score += partialMatches > 0 ? 10 : 5;
          } else {
            // Only secondary/costed off-element skills match: avoid -45 dead-match cliff, apply mild discount.
            score -= 4;
          }
        }
        const totalMatches = fullMatches + partialMatches;
        const upsideActive = !hasFilter || !hasParty || totalMatches > 0;
        const secondaryElementOnly =
          eff.elementFilter !== undefined && hasParty && fullMatches === 0 && partialMatches > 0;
        if (upsideActive) {
          switch (eff.op.op) {
            case 'add_shield':
              score += Math.min(18, Math.round(eff.op.amount));
              break;
            case 'gain_charge':
              score += eff.op.amount * 14;
              break;
            case 'reduce_damage_taken_bp':
              if (eff.op.value > 0) score += Math.round((eff.op.value / 100) * 2.0);
              break;
            case 'modify_max_hp_bp':
              if (eff.op.value > 0) score += Math.round((eff.op.value / 100) * 1.2);
              break;
            case 'heal_hp_bp':
              if (eff.op.value > 0) score += Math.round((eff.op.value / 100) * 1.0);
              break;
            case 'modify_pact_bp':
              if (eff.op.value > 0) score += Math.round((eff.op.value / 100) * 1.15);
              break;
            case 'modify_hostility':
              if (eff.op.delta < 0) score += Math.round(Math.abs(eff.op.delta) * 0.5);
              break;
            case 'add_damage_bp':
              if (eff.op.value > 0) {
                const rawDmgBonus = isEchoOnly
                  ? Math.min(48, Math.round((eff.op.value / 100) * 0.25))
                  : Math.min(26, Math.round((eff.op.value / 100) * 0.45));
                score += secondaryElementOnly ? Math.round(rawDmgBonus * 0.5) : rawDmgBonus;
              }
              break;
            case 'modify_echo_ratio_bp':
              if (eff.op.value > 0) score += Math.round((eff.op.value / 100) * 1.2);
              break;
            case 'apply_weakness':
              if (eff.op.target === 'enemy') {
                const perStack = eff.hook === 'on_break' ? 11 : 14;
                score += Math.max(1, eff.op.stacks) * perStack;
              }
              break;
            case 'apply_status':
              if (!(eff.op.target === 'self' && eff.op.statusId === 'charge_lock')) {
                score += Math.max(1, eff.op.stacks) * 10;
              }
              break;
            case 'modify_self_hp_cost_bp':
              if (eff.op.value < 0) {
                score += Math.round(Math.abs(eff.op.value) / 250);
              }
              break;
            case 'modify_evade_cost_bp':
              if (eff.op.value < 0) {
                score += 12;
              }
              break;
            default:
              break;
          }
        }
      }

      const visionDelta = def.dungeonMod?.visionRadiusDelta ?? 0;
      if (visionDelta !== 0) {
        score += visionDelta * 12;
      }

      // Score 2pc/3pc relic synergy progression when `relicSynergyMode` is active
      if (
        options?.relicSynergyMode === true &&
        id !== undefined &&
        !ownedRelicIdSet.has(id) &&
        def.synergyTags.length > 0
      ) {
        const seenOfferTags = new Set<string>();
        for (const tag of def.synergyTags) {
          if (!VALID_RELIC_SYNERGY_TAGS.has(tag) || seenOfferTags.has(tag)) continue;
          seenOfferTags.add(tag);
          const prevCount = ownedTagCounts.get(tag) ?? 0;
          if (prevCount === 1) {
            score += 18;
          } else if (prevCount === 2) {
            score += 24;
          } else if (prevCount === 0) {
            score += 4;
          }
        }
      }

      // Score ALL downside ops proportionally by severity.
      const downOp = def.downside?.op;
      if (downOp !== undefined) {
        switch (downOp.op) {
          case 'modify_pact_bp':
            if (downOp.value < 0) {
              score -= Math.round((Math.abs(downOp.value) / 100) * 1.8);
            }
            break;
          case 'reduce_damage_taken_bp':
            // Negative reduce_damage_taken_bp increases incoming damage.
            if (downOp.value < 0) {
              score -= Math.round((Math.abs(downOp.value) / 100) * 3.0);
            }
            break;
          case 'modify_max_hp_bp':
            if (downOp.value < 0) {
              score -= Math.round((Math.abs(downOp.value) / 100) * 2.5);
            }
            break;
          case 'add_damage_bp':
            if (downOp.value < 0) {
              score -= Math.round((Math.abs(downOp.value) / 100) * 2.2);
            }
            break;
          case 'modify_echo_ratio_bp':
            if (downOp.value < 0) {
              score -= Math.round((Math.abs(downOp.value) / 100) * 1.5);
            }
            break;
          case 'modify_hostility':
            if (downOp.delta > 0) {
              score -= Math.round(downOp.delta * 1.8);
            }
            break;
          case 'drain_hp_bp':
            if (downOp.value > 0) {
              score -= Math.round((downOp.value / 100) * 2.0);
            }
            break;
          case 'modify_evade_cost_bp':
            if (downOp.value > 0) {
              score -= 8;
            }
            break;
          case 'modify_self_hp_cost_bp':
            if (downOp.value > 0) {
              score -= Math.round((downOp.value / 100) * 0.5);
            }
            break;
          case 'apply_weakness':
          case 'apply_status':
            if (downOp.target === 'self') {
              score -= 20;
            }
            break;
          default:
            break;
        }
      }
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestScore < 45 ? -1 : bestIdx;
}

function getPartyHealthSummary(state: RunState): {
  readonly avgHpRatio: number;
  readonly faintedCount: number;
  readonly activeHpRatio: number;
  readonly healthiestSlotIndex: number;
} {
  const members = Array.isArray(state?.party?.members) ? state.party.members : [];
  const rawIdx = state?.party?.activeIndex;
  const activeIndex = Number.isInteger(rawIdx) && (rawIdx as number) >= 0 ? (rawIdx as number) : 0;
  let sumRatio = 0;
  let faintedCount = 0;
  let healthiestSlotIndex = activeIndex;
  let bestRatio = -1;
  for (let i = 0; i < members.length; i += 1) {
    const m = members[i];
    if (m == null) {
      faintedCount += 1;
      continue;
    }
    const safeMaxHp = Number.isFinite(m.maxHp) ? Math.max(1, m.maxHp) : 1;
    const isLiving = m.hp > 0;
    const ratio = !isLiving ? 0 : Number.isFinite(m.hp) ? m.hp / safeMaxHp : 1;
    sumRatio += ratio;
    if (!isLiving) {
      faintedCount += 1;
    }
    if (isLiving && ratio > bestRatio) {
      bestRatio = ratio;
      healthiestSlotIndex = i;
    }
  }
  const active = members[activeIndex];
  const activeHpRatio =
    active != null && active.hp > 0
      ? Number.isFinite(active.hp)
        ? active.hp / (Number.isFinite(active.maxHp) ? Math.max(1, active.maxHp) : 1)
        : 1
      : 0;
  return {
    avgHpRatio: members.length > 0 ? sumRatio / members.length : 0,
    faintedCount,
    activeHpRatio,
    healthiestSlotIndex,
  };
}

/**
 * Exact 1:1 mirror of `src/sim/index.ts:2912-3123` (`ec0f2e30` + `7c099cec`) and
 * `src/ui/liveAdapter.ts:11579-11715`: returns `true` iff accepting a `sight_pact` altar
 * produces at least one real effect (vision radius gain below 10, revealing an active
 * `visible !== true` trap when `trapMode` is enabled, or revealing an unexplored live POI —
 * excluding spent POIs, already-visible traps, and the pending altar itself).
 */
export function hasEffectiveSightPactTarget(
  state: RunState,
  altarId?: string,
): boolean {
  const dungeon = state?.dungeon;
  if (dungeon == null) {
    return false;
  }
  const currentVision =
    typeof dungeon.visionRadius === 'number' && Number.isFinite(dungeon.visionRadius)
      ? Math.max(3, Math.floor(dungeon.visionRadius))
      : 7;
  if (currentVision < 10) {
    return true;
  }
  if (state.trapMode === true && Array.isArray(dungeon.traps)) {
    for (const trap of dungeon.traps) {
      if (trap != null && trap.triggered !== true && trap.disarmed !== true && trap.visible !== true) {
        return true;
      }
    }
  }
  const width =
    typeof dungeon.width === 'number' && Number.isInteger(dungeon.width) && dungeon.width > 0
      ? dungeon.width
      : 0;
  const height =
    typeof dungeon.height === 'number' && Number.isInteger(dungeon.height) && dungeon.height > 0
      ? dungeon.height
      : 0;
  const explored = Array.isArray(dungeon.explored) ? dungeon.explored : [];
  if (width <= 0 || height <= 0) {
    return false;
  }
  const isUnexploredPos = (pos: { readonly x: number; readonly y: number } | null | undefined): boolean => {
    if (
      pos == null ||
      !Number.isInteger(pos.x) ||
      !Number.isInteger(pos.y) ||
      pos.x < 0 ||
      pos.x >= width ||
      pos.y < 0 ||
      pos.y >= height
    ) {
      return false;
    }
    return explored[pos.y * width + pos.x] !== true;
  };
  if (isUnexploredPos(dungeon.stairsPos)) {
    return true;
  }
  if (Array.isArray(dungeon.shrines)) {
    for (const shrine of dungeon.shrines) {
      if (shrine != null && shrine.claimed !== true && isUnexploredPos(shrine.pos)) {
        return true;
      }
    }
  }
  if (state.sanctuaryMode === true && Array.isArray(dungeon.sanctuaries)) {
    for (const sanctuary of dungeon.sanctuaries) {
      if (sanctuary != null && sanctuary.used !== true && isUnexploredPos(sanctuary.pos)) {
        return true;
      }
    }
  }
  if (state.vaultMode === true && Array.isArray(dungeon.vaults)) {
    for (const vault of dungeon.vaults) {
      if (vault != null && vault.opened !== true && isUnexploredPos(vault.pos)) {
        return true;
      }
    }
  }
  const excludedAltarId =
    typeof altarId === 'string' && altarId.trim().length > 0
      ? altarId.trim()
      : typeof state.pendingAltarId === 'string' && state.pendingAltarId.trim().length > 0
        ? state.pendingAltarId.trim()
        : undefined;
  if (Array.isArray(dungeon.altars)) {
    for (const altarNode of dungeon.altars) {
      if (
        altarNode != null &&
        altarNode.used !== true &&
        altarNode.id !== excludedAltarId &&
        isUnexploredPos(altarNode.pos)
      ) {
        return true;
      }
    }
  }
  if (state.eliteTrialMode === true && Array.isArray(dungeon.eliteTrials)) {
    for (const trial of dungeon.eliteTrials) {
      if (trial != null && trial.resolved !== true && isUnexploredPos(trial.pos)) {
        return true;
      }
    }
  }
  if (state.secretRoomMode === true && Array.isArray(dungeon.secretRooms)) {
    for (const secretRoom of dungeon.secretRooms) {
      if (secretRoom == null || secretRoom.claimed === true) {
        continue;
      }
      const anchor = secretRoom.revealed === true ? secretRoom.pos : secretRoom.crackedWallPos;
      if (isUnexploredPos(anchor)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure deterministic blood-pact altar evaluation shared between modal resolution (`pendingAltarId`)
 * and explore-phase seeking/interacting, guaranteeing ZERO leave<->re-open loops.
 */
export function shouldAcceptBloodPactAltar(
  state: RunState,
  altar: Pick<AltarNode, 'kind' | 'hpCostPct'> & { readonly id?: string },
): boolean {
  if (state == null || altar == null || state.altarMode !== true || state.dungeon == null) {
    return false;
  }
  if (state.dungeon.stairsUnlocked && state.floor === state.maxFloors) {
    return false;
  }
  const health = getPartyHealthSummary(state);
  if (health.faintedCount > 0) {
    return false;
  }
  const altarMembers = Array.isArray(state.party?.members) ? state.party.members : [];
  const living = altarMembers.filter((m): m is CreatureInstance => m != null && m.hp > 0);
  if (living.length === 0) {
    return false;
  }
  const rawPct = Number.isFinite(altar.hpCostPct) ? Math.floor(altar.hpCostPct) : 20;
  const safeHpCostPct = Math.max(10, Math.min(40, rawPct));
  const altarRelics = Array.isArray(state.relics) ? state.relics : [];
  const hasVisionRelic = altarRelics.some(
    (r) => r != null && r.active && (r.id === 'relic_night_lantern' || r.id === 'relic_shadow_compass'),
  );
  if (altar.kind === 'sight_pact') {
    if (!hasEffectiveSightPactTarget(state, altar.id)) {
      return false;
    }
    // Tactical HP-conservation cutoff: even if a single hidden trap or unexplored POI remains
    // at max vision (10), never trade 20% party HP solely for trap/POI reveal when sight is maxed.
    if (hasVisionRelic || (state.dungeon.visionRadius ?? 0) >= 10) {
      return false;
    }
  }
  const altarSanctuaries = Array.isArray(state.dungeon.sanctuaries) ? state.dungeon.sanctuaries : [];
  const hasUnusedSanctuary = altarSanctuaries.some((s) => s != null && !s.used);
  const earlyUnresolvedWithoutRecovery =
    state.floor <= 2 && !state.dungeon.stairsUnlocked && !hasUnusedSanctuary;
  const minAllyPostRatio =
    altar.kind === 'sight_pact'
      ? 0.6
      : earlyUnresolvedWithoutRecovery
        ? 0.45
        : 0.35;
  let postRatioSum = 0;
  for (const m of living) {
    const safeMax = Math.max(1, m.maxHp);
    const desiredLoss = Math.max(1, Math.floor((safeMax * safeHpCostPct) / 100));
    const postHp = Math.max(1, m.hp - desiredLoss);
    const postRatio = postHp / safeMax;
    if (postHp <= 1 || postRatio < minAllyPostRatio) {
      return false;
    }
    postRatioSum += postRatio;
  }
  const avgPostRatio = postRatioSum / living.length;
  const minAvgPostRatio =
    altar.kind === 'sight_pact'
      ? 0.75
      : altar.kind === 'vitality_pact'
        ? earlyUnresolvedWithoutRecovery
          ? 0.5
          : 0.42
        : earlyUnresolvedWithoutRecovery
          ? 0.6
          : 0.5;
  return avgPostRatio >= minAvgPostRatio;
}

/**
 * Pure deterministic Elite Trial evaluation shared between modal resolution (`pendingEliteTrialId`)
 * and explore-phase seeking/interacting, guaranteeing ZERO leave<->re-open loops.
 * Elite trials are non-fleeable 2-foe boosted elite fights (`rare_relic` or `high_bond_sigil`).
 */
export function shouldAcceptEliteTrial(
  state: RunState,
  trial: Pick<EliteTrialNode, 'kind' | 'rewardKind' | 'resolved'>,
): boolean {
  if (
    state == null ||
    trial == null ||
    state.eliteTrialMode !== true ||
    trial.resolved ||
    state.dungeon == null
  ) {
    return false;
  }
  if (state.dungeon.stairsUnlocked && state.floor === state.maxFloors) {
    return false;
  }
  const trialMembers = Array.isArray(state.party?.members)
    ? state.party.members.filter((m) => m != null)
    : [];
  const health = getPartyHealthSummary(state);
  if (health.faintedCount > 0 || trialMembers.length < 3) {
    return false;
  }
  if (health.avgHpRatio < 0.8) {
    return false;
  }
  // Avoid diving into a boosted non-fleeable 2-foe trial on Floor 1 with 0 relics;
  // accept once the party has at least 1 relic or reached Floor 2+ at strong HP!
  const trialRelics = Array.isArray(state.relics) ? state.relics.filter((r) => r != null) : [];
  if (state.floor <= 1 && trialRelics.length === 0) {
    return false;
  }
  return true;
}

export type PendingExploreOfferState = Pick<
  RunState,
  | 'phase'
  | 'pendingShrineOffer'
  | 'pendingBattleReward'
  | 'pendingSanctuaryId'
  | 'pendingVaultId'
  | 'pendingAltarId'
  | 'pendingEliteTrialId'
  | 'battleRewardMode'
  | 'sanctuaryMode'
  | 'vaultMode'
  | 'altarMode'
  | 'eliteTrialMode'
> & {
  readonly dungeon?: Pick<
    RunState['dungeon'],
    'sanctuaries' | 'vaults' | 'altars' | 'eliteTrials'
  >;
};

function hasActivePendingShrineOffer(state: PendingExploreOfferState): boolean {
  const offer = state?.pendingShrineOffer;
  return (
    offer != null &&
    typeof offer.shrineId === 'string' &&
    offer.shrineId.trim().length > 0 &&
    Array.isArray(offer.relicIds) &&
    offer.relicIds.some((id) => RELIC_BY_ID.has(id))
  );
}

function hasActivePendingBattleReward(state: PendingExploreOfferState): boolean {
  const reward = state?.pendingBattleReward;
  return (
    state?.battleRewardMode === true &&
    reward != null &&
    typeof reward.encounterId === 'string' &&
    reward.encounterId.trim().length > 0 &&
    (reward.source === 'elite' || reward.source === 'boss') &&
    Array.isArray(reward.relicIds) &&
    reward.relicIds.some((id) => RELIC_BY_ID.has(id))
  );
}

function hasActivePendingSanctuary(
  state: PendingExploreOfferState,
  allowMissingDungeon = false,
): boolean {
  if (state?.sanctuaryMode !== true || typeof state.pendingSanctuaryId !== 'string') {
    return false;
  }
  const id = state.pendingSanctuaryId.trim();
  if (id.length === 0) return false;
  if (state.dungeon === undefined && allowMissingDungeon) {
    return true;
  }
  const sanctuaries = Array.isArray(state.dungeon?.sanctuaries) ? state.dungeon.sanctuaries : [];
  return sanctuaries.some((s) => s != null && s.id === id && !s.used);
}

function hasActivePendingVault(
  state: PendingExploreOfferState,
  allowMissingDungeon = false,
): boolean {
  if (state?.vaultMode !== true || typeof state.pendingVaultId !== 'string') {
    return false;
  }
  const id = state.pendingVaultId.trim();
  if (id.length === 0) return false;
  if (state.dungeon === undefined && allowMissingDungeon) {
    return true;
  }
  const vaults = Array.isArray(state.dungeon?.vaults) ? state.dungeon.vaults : [];
  return vaults.some((v) => v != null && v.id === id && !v.opened);
}

function hasActivePendingAltar(
  state: PendingExploreOfferState,
  allowMissingDungeon = false,
): boolean {
  if (state?.altarMode !== true || typeof state.pendingAltarId !== 'string') {
    return false;
  }
  const id = state.pendingAltarId.trim();
  if (id.length === 0) return false;
  if (state.dungeon === undefined && allowMissingDungeon) {
    return true;
  }
  const altars = Array.isArray(state.dungeon?.altars) ? state.dungeon.altars : [];
  return altars.some(
    (a) =>
      a != null &&
      a.id === id &&
      !a.used &&
      (a.kind === 'vitality_pact' || a.kind === 'charge_pact' || a.kind === 'sight_pact'),
  );
}

function hasActivePendingEliteTrial(
  state: PendingExploreOfferState,
  allowMissingDungeon = false,
): boolean {
  if (state?.eliteTrialMode !== true || typeof state.pendingEliteTrialId !== 'string') {
    return false;
  }
  const id = state.pendingEliteTrialId.trim();
  if (id.length === 0) return false;
  if (state.dungeon === undefined && allowMissingDungeon) {
    return true;
  }
  const trials = Array.isArray(state.dungeon?.eliteTrials) ? state.dungeon.eliteTrials : [];
  return trials.some((t) => t != null && t.id === id && !t.resolved);
}

/**
 * Returns true iff `state` is in explore phase with an active blocking modal offer
 * (shrine, elite/boss battle reward, sanctuary, vault, blood-pact altar, or elite trial).
 * Enforces strict `=== true` mode gates, non-empty trimmed IDs, valid relic IDs, and
 * node liveness when `state.dungeon` is present (falling back to mode + trimmed ID
 * only for minimal partial test stubs that omit `dungeon`).
 */
export function hasActivePendingExploreOffer(state: PendingExploreOfferState): boolean {
  if (state?.phase !== 'explore') {
    return false;
  }
  return (
    hasActivePendingShrineOffer(state) ||
    hasActivePendingBattleReward(state) ||
    hasActivePendingSanctuary(state, true) ||
    hasActivePendingVault(state, true) ||
    hasActivePendingAltar(state, true) ||
    hasActivePendingEliteTrial(state, true)
  );
}

export function decideExploreAction(
  state: RunState,
  options: {
    readonly stepsOnFloor: number;
    readonly battlesOnFloor: number;
    readonly avoidEncounters?: boolean;
  },
): BotActionPlan {
  if (state == null) {
    return {
      keys: ['Enter'],
      simInput: { type: 'interact' },
      reason: 'explore_fallback_null_state',
    };
  }
  const safeOptions = options ?? { stepsOnFloor: 0, battlesOnFloor: 0 };
  const stepsOnFloor = Number.isFinite(safeOptions.stepsOnFloor) ? safeOptions.stepsOnFloor : 0;
  const battlesOnFloor = Number.isFinite(safeOptions.battlesOnFloor) ? safeOptions.battlesOnFloor : 0;
  const avoidEncounters = safeOptions.avoidEncounters;
  const safePartyMembers = Array.isArray(state.party?.members) ? state.party.members : [];
  const safeRelics = Array.isArray(state.relics) ? state.relics : [];
  // Explore modal dispatch order matches `src/sim/index.ts` drainable precedence (`eaf0eb8c`):
  // `choose_reward` consumes `pendingBattleReward` BEFORE `pendingShrineOffer` and drains cleanly
  // ahead of all 4 lower explore modals (`Altar` / `EliteTrial` / `Vault` / `Sanctuary`, which
  // `ExploreScene` suppresses while a reward/shrine offer is open and whose sim handlers reject
  // while reward/shrine is pending); non-reward tie-break follows `Altar` -> `EliteTrial` ->
  // `Vault` -> `Sanctuary` (`ExploreScene.onKeyDown`).

  // 1. Pending battle reward relic modal (`battleRewardMode: true`; consumed before shrine offer in sim)
  if (hasActivePendingBattleReward(state)) {
    const reward = state.pendingBattleReward!;
    const rawIdx = chooseBestShrineOptionIndex(
      reward.relicIds,
      safePartyMembers,
      undefined,
      {
        ownedRelics: safeRelics,
        ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
      },
    );
    const optionIndex = rawIdx >= 0 && rawIdx <= 2 ? rawIdx : -1;
    return {
      keys: [optionIndex === -1 ? 'Digit0' : `Digit${optionIndex + 1}`],
      simInput: { type: 'choose_reward', optionIndex },
      reason: optionIndex === -1 ? 'battle_reward_skip' : `battle_reward_pick_${optionIndex}`,
    };
  }

  // 2. Pending shrine relic modal
  if (hasActivePendingShrineOffer(state)) {
    const offer = state.pendingShrineOffer!;
    const bestIdx = chooseBestShrineOptionIndex(
      offer.relicIds,
      safePartyMembers,
      undefined,
      {
        ownedRelics: safeRelics,
        ...(state.relicSynergyMode === true ? { relicSynergyMode: true } : {}),
      },
    );
    if (bestIdx < 0 || bestIdx > 2) {
      return {
        keys: ['Digit0'],
        simInput: { type: 'choose_reward', optionIndex: -1 },
        reason: 'shrine_skip',
      };
    }
    return {
      keys: [`Digit${bestIdx + 1}`],
      simInput: { type: 'choose_reward', optionIndex: bestIdx },
      reason: `shrine_pick_${offer.relicIds[bestIdx] ?? bestIdx}`,
    };
  }

  // 3. Pending blood-pact altar modal (`?altar=1` / `altarMode: true` + matching unused node)
  if (hasActivePendingAltar(state)) {
    const altarId = state.pendingAltarId!.trim();
    const pendingAltar = (Array.isArray(state.dungeon?.altars) ? state.dungeon.altars : []).find(
      (a) => a != null && a.id === altarId && !a.used,
    );
    const altarOfferRejected =
      Array.isArray(state.lastEvents) &&
      state.lastEvents.some(
        (ev) => ev != null && ev.type === 'action_ignored' && ev.inputType === 'choose_altar',
      );
    if (
      !altarOfferRejected &&
      pendingAltar !== undefined &&
      shouldAcceptBloodPactAltar(state, pendingAltar)
    ) {
      return {
        keys: ['Digit1'],
        simInput: { type: 'choose_altar', choice: 'offer' },
        reason: `altar_offer_${pendingAltar.kind}`,
      };
    }
    return {
      keys: ['Digit2'],
      simInput: { type: 'choose_altar', choice: 'leave' },
      reason: `altar_leave_${pendingAltar?.kind ?? 'unknown'}`,
    };
  }

  // 4. Pending elite trial modal (default 11-mode `eliteTrialMode: true` + matching unresolved node)
  if (hasActivePendingEliteTrial(state)) {
    const trialId = state.pendingEliteTrialId!.trim();
    const pendingTrial = (Array.isArray(state.dungeon?.eliteTrials) ? state.dungeon.eliteTrials : []).find(
      (t) => t != null && t.id === trialId && !t.resolved,
    );
    if (pendingTrial !== undefined && shouldAcceptEliteTrial(state, pendingTrial)) {
      return {
        keys: ['Digit1'],
        simInput: { type: 'choose_elite_trial', choice: 'accept' },
        reason: `elite_trial_accept_${pendingTrial.kind}`,
      };
    }
    return {
      keys: ['Digit2'],
      simInput: { type: 'choose_elite_trial', choice: 'leave' },
      reason: `elite_trial_leave_${pendingTrial?.kind ?? 'unknown'}`,
    };
  }

  // 5. Pending treasure vault modal (`?vault=1` / `vaultMode: true` + matching unopened node)
  if (hasActivePendingVault(state)) {
    const health = getPartyHealthSummary(state);
    const floorHostility = state.floorHostility ?? 0;
    if (health.faintedCount === 0 && health.avgHpRatio >= 0.65 && floorHostility < 40) {
      return {
        keys: ['Digit1'],
        simInput: { type: 'choose_vault', choice: 'plunder' },
        reason: 'vault_plunder',
      };
    }
    return {
      keys: ['Digit2'],
      simInput: { type: 'choose_vault', choice: 'skim' },
      reason: 'vault_skim',
    };
  }

  // 6. Pending sanctuary rest modal (`sanctuaryMode: true` + matching unused node)
  if (hasActivePendingSanctuary(state)) {
    const health = getPartyHealthSummary(state);
    if (health.faintedCount > 0 || health.avgHpRatio < 0.78) {
      return {
        keys: ['Digit1'],
        simInput: { type: 'choose_sanctuary', choice: 'kindle' },
        reason: 'sanctuary_kindle',
      };
    }
    return {
      keys: ['Digit2'],
      simInput: { type: 'choose_sanctuary', choice: 'meditate' },
      reason: 'sanctuary_meditate',
    };
  }

  const dungeon = state.dungeon;
  if (dungeon == null || !hasValidPoint(dungeon.playerPos)) {
    return {
      keys: ['Enter'],
      simInput: { type: 'interact' },
      reason: 'explore_fallback_null_dungeon',
    };
  }
  const pos = dungeon.playerPos;
  const stairsPos = hasValidPoint(dungeon.stairsPos) ? dungeon.stairsPos : null;
  const health = getPartyHealthSummary(state);

  // 3. Swap explore lead if active is fainted or critically hurt and bench is healthy.
  const exploreMembers = Array.isArray(state.party?.members) ? state.party.members : [];
  const exploreActiveIdx =
    Number.isInteger(state.party?.activeIndex) && (state.party?.activeIndex ?? -1) >= 0
      ? state.party.activeIndex
      : 0;
  if (
    health.healthiestSlotIndex >= 0 &&
    health.healthiestSlotIndex !== exploreActiveIdx &&
    (health.activeHpRatio <= 0.35 || exploreMembers[exploreActiveIdx]?.hp === 0)
  ) {
    const healthiest = exploreMembers[health.healthiestSlotIndex];
    if (healthiest != null && healthiest.hp > 0 && healthiest.hp / Math.max(1, healthiest.maxHp) >= 0.55) {
      return {
        keys: [`Digit${health.healthiestSlotIndex + 1}`],
        simInput: { type: 'switch_active', memberIndex: health.healthiestSlotIndex },
        reason: `explore_lead_swap_slot_${health.healthiestSlotIndex + 1}`,
      };
    }
  }

  const unresolvedEncounters = (Array.isArray(dungeon.encounters) ? dungeon.encounters : []).filter(
    (e) => e != null && !e.resolved && hasValidPoint(e.pos),
  );
  const needFloor1Battle =
    state.floor === 1 &&
    battlesOnFloor === 0 &&
    unresolvedEncounters.length > 0 &&
    stepsOnFloor < 100;

  // 4. Descend immediately if standing on unlocked stairs (and Floor 1 battle goal satisfied).
  const onStairs = stairsPos !== null && pos.x === stairsPos.x && pos.y === stairsPos.y;
  if (onStairs && dungeon.stairsUnlocked && !needFloor1Battle) {
    return {
      keys: ['Enter'],
      simInput: { type: 'interact' },
      reason: `descend_floor_${state.floor}`,
    };
  }

  // On 4F corrode_tide warning turns (next step triggers 'surge'), avoid stepping onto flooded tiles
  // when a dry first-step route exists within detour budget; if standing on a dry tile and the only
  // path forward enters a flooded chokepoint (with no adjacent enemy), wait ('Space') to let surge pass.
  // [R60-R2-1] Snapshot `state.floorTheme` & `corrodeTide` ONCE across `decideExploreAction` so
  // getter-backed floorTheme objects are never multi-read or TOCTOU-flipped between guards.
  const shadowFloorTheme = state.floorThemeMode === true ? state.floorTheme : undefined;
  const shadowFloorThemeRuleId = shadowFloorTheme?.ruleId;
  const shadowCorrodeTide =
    shadowFloorThemeRuleId === 'corrode_tide' ? shadowFloorTheme?.corrodeTide : undefined;
  const shadowCorrodeTideWarning = shadowCorrodeTide?.phase === 'warning';
  const shadowCorrodeTideMask =
    shadowCorrodeTideWarning && Array.isArray(shadowCorrodeTide?.floodedMask)
      ? shadowCorrodeTide.floodedMask
      : null;
  const surgeAvoidFirstSteps = new Set<string>();
  let standingOnDryBeforeSurge = false;
  let adjacentEnemyThreat = false;
  if (shadowCorrodeTideWarning) {
    const mask = shadowCorrodeTideMask;
    if (mask !== null && Number.isInteger(dungeon.width) && dungeon.width > 0) {
      standingOnDryBeforeSurge =
        pos.x >= 0 && pos.y >= 0 && pos.x < dungeon.width
          ? mask[pos.y * dungeon.width + pos.x] !== true
          : true;
      adjacentEnemyThreat = unresolvedEncounters.some(
        (e) => Math.abs(e.pos.x - pos.x) + Math.abs(e.pos.y - pos.y) <= 2,
      );
      for (const dir of DIRECTIONS) {
        const vec = DIR_VEC[dir];
        const nx = pos.x + vec.dx;
        const ny = pos.y + vec.dy;
        if (isWalkable(dungeon, nx, ny) && mask[ny * dungeon.width + nx] === true) {
          surgeAvoidFirstSteps.add(`${nx},${ny}`);
        }
      }
    }
  }
  const tideFirstStepGuard = surgeAvoidFirstSteps.size > 0 ? surgeAvoidFirstSteps : undefined;
  const encounterSet = new Set<string>(unresolvedEncounters.map((e) => pointKey(e.pos)));
  const armedTrapSet = new Set<string>();
  if (state.trapMode === true && Array.isArray(dungeon.traps)) {
    for (const trap of dungeon.traps) {
      if (
        trap != null &&
        !trap.triggered &&
        !trap.disarmed &&
        trap.visible !== false &&
        hasValidPoint(trap.pos)
      ) {
        armedTrapSet.add(pointKey(trap.pos));
      }
    }
  }

  const moveStepFromPath = (pathDirs: readonly Direction[], reason: string): BotActionPlan => {
    const dir = pathDirs[0]!;
    if (stepsOnFloor < 120 && tideFirstStepGuard !== undefined) {
      const vec = DIR_VEC[dir];
      const plannedNextX = pos.x + vec.dx;
      const plannedNextY = pos.y + vec.dy;
      const plannedNextKey = `${plannedNextX},${plannedNextY}`;
      if (tideFirstStepGuard.has(plannedNextKey)) {
        if (standingOnDryBeforeSurge && !adjacentEnemyThreat) {
          return {
            keys: ['Space'],
            simInput: { type: 'wait' },
            reason: 'wait_4f_tide_surge',
          };
        }
        if (!standingOnDryBeforeSurge) {
          let targetX = pos.x;
          let targetY = pos.y;
          for (const stepDir of pathDirs) {
            const sv = DIR_VEC[stepDir];
            targetX += sv.dx;
            targetY += sv.dy;
          }
          let bestEscapeDir: Direction | null = null;
          let bestTargetDist = Number.POSITIVE_INFINITY;
          let bestNextDist = Number.POSITIVE_INFINITY;
          for (const candDir of DIRECTIONS) {
            const candVec = DIR_VEC[candDir];
            const nx = pos.x + candVec.dx;
            const ny = pos.y + candVec.dy;
            if (!isWalkable(dungeon, nx, ny)) {
              continue;
            }
            const nKey = `${nx},${ny}`;
            if (tideFirstStepGuard.has(nKey) || armedTrapSet.has(nKey) || encounterSet.has(nKey)) {
              continue;
            }
            const targetDist = Math.abs(nx - targetX) + Math.abs(ny - targetY);
            const nextDist = Math.abs(nx - plannedNextX) + Math.abs(ny - plannedNextY);
            if (
              targetDist < bestTargetDist ||
              (targetDist === bestTargetDist && nextDist < bestNextDist)
            ) {
              bestEscapeDir = candDir;
              bestTargetDist = targetDist;
              bestNextDist = nextDist;
            }
          }
          if (bestEscapeDir !== null) {
            return {
              keys: [DIR_TO_KEY[bestEscapeDir]],
              simInput: { type: 'move', dir: bestEscapeDir },
              reason: 'escape_4f_tide_surge_to_dry',
            };
          }
        }
      }
    }
    return {
      keys: [DIR_TO_KEY[dir]],
      simInput: { type: 'move', dir },
      reason,
    };
  };

  const smartPath = (targets: ReadonlySet<string>): readonly Direction[] | null => {
    const direct = bfsPath(dungeon, pos, targets, false);
    if (direct === null) {
      return null;
    }
    const detourBudget =
      dungeon.stairsUnlocked &&
      (state.floor === state.maxFloors ||
        health.faintedCount > 0 ||
        health.avgHpRatio < 0.55 ||
        (state.floor === 1 &&
          ((state.floorHostility ?? 0) >= 5 || (state.stats?.encountersAvoided ?? 0) > 0)))
        ? 16
        : 3;
    const shouldAvoidTraps =
      state.trapMode === true && (health.faintedCount > 0 || health.avgHpRatio < 0.72);
    if (tideFirstStepGuard !== undefined) {
      if (avoidEncounters !== false) {
        if (shouldAvoidTraps) {
          const dryTrapSafe = bfsPath(dungeon, pos, targets, true, true, tideFirstStepGuard);
          if (dryTrapSafe !== null && dryTrapSafe.length <= direct.length + Math.max(detourBudget, 8)) {
            return dryTrapSafe;
          }
        }
        const dryCautious = bfsPath(dungeon, pos, targets, true, false, tideFirstStepGuard);
        if (dryCautious !== null && dryCautious.length <= direct.length + Math.max(detourBudget, 6)) {
          return dryCautious;
        }
      }
      const dryDirect = bfsPath(dungeon, pos, targets, false, false, tideFirstStepGuard);
      if (dryDirect !== null && dryDirect.length <= direct.length + Math.max(detourBudget, 6)) {
        return dryDirect;
      }
    }
    if (avoidEncounters === false) {
      return direct;
    }
    if (shouldAvoidTraps) {
      const trapSafe = bfsPath(dungeon, pos, targets, true, true);
      if (trapSafe !== null && trapSafe.length <= direct.length + Math.max(detourBudget, 6)) {
        return trapSafe;
      }
    }
    const cautious = bfsPath(dungeon, pos, targets, true);
    if (cautious !== null && cautious.length <= direct.length + detourBudget) {
      return cautious;
    }
    return direct;
  };

  // Anti-stuck safeguard: if too many steps on floor, go directly to boss or stairs without avoidance.
  if (stepsOnFloor >= 120) {
    if (dungeon.stairsUnlocked) {
      if (stairsPos !== null) {
        const stairTargets = new Set([pointKey(stairsPos)]);
        const path = bfsPath(dungeon, pos, stairTargets, false);
        if (path !== null && path.length > 0) {
          return moveStepFromPath(path, 'seek_stairs_fallback');
        }
      }
    } else {
      const bosses = unresolvedEncounters.filter((e) => e.tier === 'boss');
      const bossTargets = new Set(
        (bosses.length > 0 ? bosses : unresolvedEncounters).map((e) => pointKey(e.pos)),
      );
      const path = bfsPath(dungeon, pos, bossTargets, false);
      if (path !== null && path.length > 0) {
        return moveStepFromPath(path, 'seek_boss_fallback');
      }
    }
  }

  const finalFloorVictoryUnlocked = dungeon.stairsUnlocked && state.floor === state.maxFloors;

  // 4b. 1F Courtyard Hearths (`[R59-4]` / `[R60-1]` / `[R60-R2-1]` / `src/sim/index.ts:8090-8126` &
  //     `src/sim/dungeon/themes.ts:9570-9618`): if currently standing on a kindlable `'dim'` 1F
  //     courtyard hearth (not on stairs—even when locked, since `interact` on `stairs_down` routes
  //     to `handleDescend()`—nor on another active tile interactable or inside an unrevealed secret
  //     chamber), kindle it in-place via `[Enter]` (`{ type: 'interact' }`).
  if (
    !finalFloorVictoryUnlocked &&
    state.floor === 1 &&
    shadowFloorThemeRuleId === 'standard_lantern' &&
    isWalkable(dungeon, pos.x, pos.y)
  ) {
    const hearths = shadowFloorTheme?.courtyardHearths;
    const hearthScanCap = Array.isArray(hearths)
      ? Math.min(hearths.length, COURTYARD_HEARTH_MAX_COUNT)
      : 0;
    let onKindlableDimCourtyardHearth = false;
    if (Array.isArray(hearths)) {
    for (let i = 0; i < hearthScanCap; i += 1) {
      if (!Object.prototype.hasOwnProperty.call(hearths, i)) {
        continue;
      }
      const h = hearths[i];
      if (h == null || h.state !== 'dim') {
        continue;
      }
      const hPos = h.pos;
      if (!hasValidPoint(hPos) || hPos.x !== pos.x || hPos.y !== pos.y) {
        continue;
      }
      if (typeof h.id !== 'string' || h.id.length === 0) {
        continue;
      }
      const effEmber = readPositiveSafeHearthRadius(
        h.emberRadius,
        COURTYARD_HEARTH_DEFAULT_EMBER_RADIUS,
      );
      const effKindled = readPositiveSafeHearthRadius(
        h.kindledRadius,
        COURTYARD_HEARTH_DEFAULT_KINDLED_RADIUS,
      );
      if (effEmber >= 1 && effKindled > effEmber) {
        onKindlableDimCourtyardHearth = true;
        break;
      }
    }
    }
    if (onKindlableDimCourtyardHearth) {
      const inUnrevealedSecretRoom =
        Array.isArray(dungeon.secretRooms) &&
        dungeon.secretRooms.some((sr) => {
          if (sr == null || sr.revealed === true) {
            return false;
          }
          if (hasValidPoint(sr.pos) && sr.pos.x === pos.x && sr.pos.y === pos.y) {
            return true;
          }
          return (
            Array.isArray(sr.chamberTiles) &&
            sr.chamberTiles.some((pt: Point) => hasValidPoint(pt) && pt.x === pos.x && pt.y === pos.y)
          );
        });
      const onAnyStairs = stairsPos !== null && stairsPos.x === pos.x && stairsPos.y === pos.y;
      const onOtherInteractable =
        onAnyStairs ||
        inUnrevealedSecretRoom ||
        (Array.isArray(dungeon.shrines) &&
          dungeon.shrines.some((s) => s != null && !s.claimed && hasValidPoint(s.pos) && s.pos.x === pos.x && s.pos.y === pos.y)) ||
        (state.vaultMode === true &&
          Array.isArray(dungeon.vaults) &&
          dungeon.vaults.some((v) => v != null && !v.opened && hasValidPoint(v.pos) && v.pos.x === pos.x && v.pos.y === pos.y)) ||
        (state.sanctuaryMode === true &&
          Array.isArray(dungeon.sanctuaries) &&
          dungeon.sanctuaries.some((s) => s != null && !s.used && hasValidPoint(s.pos) && s.pos.x === pos.x && s.pos.y === pos.y)) ||
        (state.secretRoomMode === true &&
          Array.isArray(dungeon.secretRooms) &&
          dungeon.secretRooms.some((sr) => sr != null && sr.revealed && !sr.claimed && hasValidPoint(sr.pos) && sr.pos.x === pos.x && sr.pos.y === pos.y)) ||
        (state.altarMode === true &&
          Array.isArray(dungeon.altars) &&
          dungeon.altars.some((a) => a != null && !a.used && hasValidPoint(a.pos) && a.pos.x === pos.x && a.pos.y === pos.y)) ||
        (state.eliteTrialMode === true &&
          Array.isArray(dungeon.eliteTrials) &&
          dungeon.eliteTrials.some((t) => t != null && !t.resolved && hasValidPoint(t.pos) && t.pos.x === pos.x && t.pos.y === pos.y));
      if (!onOtherInteractable) {
        return {
          keys: ['Enter'],
          simInput: { type: 'interact' },
          reason: 'kindle_1f_courtyard_hearth',
        };
      }
    }
  }

  // 5. Sanctuary when hurt or fainted (strictly gated on `sanctuaryMode === true`;
  //    skipped after final-floor boss victory so post-dispersal bot walks straight to exit stairs)
  const unusedSanctuaries =
    !finalFloorVictoryUnlocked &&
    state.sanctuaryMode === true &&
    Array.isArray(dungeon.sanctuaries)
      ? dungeon.sanctuaries.filter((s) => s != null && !s.used && hasValidPoint(s.pos))
      : [];
  if (unusedSanctuaries.length > 0 && (health.faintedCount > 0 || health.avgHpRatio < 0.75)) {
    const onSanctuary = unusedSanctuaries.some((s) => s.pos.x === pos.x && s.pos.y === pos.y);
    if (onSanctuary) {
      return {
        keys: ['Enter'],
        simInput: { type: 'interact' },
        reason: 'interact_sanctuary',
      };
    }
    const sancTargets = new Set(unusedSanctuaries.map((s) => pointKey(s.pos)));
    const path = smartPath(sancTargets);
    if (path !== null && path.length > 0) {
      return moveStepFromPath(path, 'seek_sanctuary');
    }
  }

  // 6. Unclaimed shrines (high value relics; skipped once final-floor exit stairs are unlocked)
  const cautiousOnFloor1 =
    state.floor === 1 &&
    unresolvedEncounters.some((e) => e.tier === 'elite') &&
    (health.faintedCount > 0 ||
      health.avgHpRatio < 0.72 ||
      (state.floorHostility ?? 0) >= 5 ||
      (state.stats?.encountersAvoided ?? 0) > 0 ||
      safeRelics.some((r) => r != null && r.id === 'relic_night_lantern'));
  const unclaimedShrines = !finalFloorVictoryUnlocked
    ? (Array.isArray(dungeon.shrines) ? dungeon.shrines : []).filter(
        (s) => s != null && !s.claimed && hasValidPoint(s.pos),
      )
    : [];
  if (unclaimedShrines.length > 0) {
    const onShrine = unclaimedShrines.some((s) => s.pos.x === pos.x && s.pos.y === pos.y);
    if (onShrine) {
      return {
        keys: ['Enter'],
        simInput: { type: 'interact' },
        reason: 'interact_shrine',
      };
    }
    const shrineTargets = new Set(unclaimedShrines.map((s) => pointKey(s.pos)));
    const path = cautiousOnFloor1
      ? bfsPath(dungeon, pos, shrineTargets, true)
      : smartPath(shrineTargets);
    if (path !== null && path.length > 0 && path.length <= 28) {
      return moveStepFromPath(path, 'seek_shrine');
    }
  }

  // 6b. Unopened treasure vaults when vaultMode is active (respecting F1 elite caution;
  //     skipped once final-floor exit stairs are unlocked)
  if (!finalFloorVictoryUnlocked && state.vaultMode === true) {
    const unopenedVaults = (Array.isArray(dungeon.vaults) ? dungeon.vaults : []).filter(
      (v) => v != null && !v.opened && hasValidPoint(v.pos),
    );
    if (unopenedVaults.length > 0) {
      const onVault = unopenedVaults.some((v) => v.pos.x === pos.x && v.pos.y === pos.y);
      if (onVault) {
        return {
          keys: ['Enter'],
          simInput: { type: 'interact' },
          reason: 'interact_vault',
        };
      }
      const vaultTargets = new Set(unopenedVaults.map((v) => pointKey(v.pos)));
      const path = cautiousOnFloor1
        ? bfsPath(dungeon, pos, vaultTargets, true)
        : smartPath(vaultTargets);
      if (path !== null && path.length > 0 && path.length <= 28) {
        return moveStepFromPath(path, 'seek_vault');
      }
    }
  }

  // 6b2. Secret Rooms (`?secretRoom=1` / `secretRoomMode: true`): free relics/heals/hostility relief;
  // claim revealed rooms first, otherwise approach an adjacent walkable tile and bump the cracked wall.
  if (state.secretRoomMode === true && !finalFloorVictoryUnlocked) {
    const unclaimedSecrets = (Array.isArray(dungeon.secretRooms) ? dungeon.secretRooms : []).filter(
      (sr) => sr != null && !sr.claimed,
    );
    const revealedSecrets = unclaimedSecrets.filter((sr) => sr.revealed && hasValidPoint(sr.pos));
    if (revealedSecrets.length > 0) {
      const onSecret = revealedSecrets.some((sr) => sr.pos.x === pos.x && sr.pos.y === pos.y);
      if (onSecret) {
        return {
          keys: ['Enter'],
          simInput: { type: 'interact' },
          reason: 'interact_secret_room',
        };
      }
      const claimTargets = new Set(revealedSecrets.map((sr) => pointKey(sr.pos)));
      const path = cautiousOnFloor1
        ? bfsPath(dungeon, pos, claimTargets, true)
        : smartPath(claimTargets);
      if (path !== null && path.length > 0 && path.length <= 28) {
        return moveStepFromPath(path, 'seek_secret_room_claim');
      }
    }

    const unrevealedSecrets = unclaimedSecrets.filter((sr) => {
      if (sr.revealed || !hasValidPoint(sr.crackedWallPos) || !Array.isArray(dungeon.tiles)) {
        return false;
      }
      const wx = sr.crackedWallPos.x;
      const wy = sr.crackedWallPos.y;
      // Match `src/sim/dungeon/movement.ts:isInteriorPointInBounds` (`1..width-2`, `1..height-2`)
      // so perimeter walls can never trigger an infinite `move_blocked` bump loop.
      return (
        Number.isInteger(dungeon.width) &&
        Number.isInteger(dungeon.height) &&
        wx >= 1 &&
        wy >= 1 &&
        wx <= dungeon.width - 2 &&
        wy <= dungeon.height - 2 &&
        dungeon.tiles[wy * dungeon.width + wx] === 'wall'
      );
    });
    if (unrevealedSecrets.length > 0) {
      const isTideWarning = shadowCorrodeTideWarning;
      const tideMask =
        shadowCorrodeTideMask !== null && Number.isInteger(dungeon.width) && dungeon.width > 0
          ? shadowCorrodeTideMask
          : undefined;
      for (const sr of unrevealedSecrets) {
        for (const dir of DIRECTIONS) {
          const vec = DIR_VEC[dir];
          if (
            pos.x + vec.dx === sr.crackedWallPos.x &&
            pos.y + vec.dy === sr.crackedWallPos.y
          ) {
            // Bumping a cracked wall advances `corrode_tide` (`src/sim/index.ts:5440-5449`).
            // If standing on a flooded exterior tile during `'warning'`, step onto an adjacent
            // dry tile first to avoid unnecessary tide-surge damage.
            if (isTideWarning && !standingOnDryBeforeSurge && tideMask !== undefined) {
              const occupiedByEnemy = new Set(unresolvedEncounters.map((e) => pointKey(e.pos)));
              for (const escapeDir of DIRECTIONS) {
                const ev = DIR_VEC[escapeDir];
                const ex = pos.x + ev.dx;
                const ey = pos.y + ev.dy;
                if (
                  isWalkable(dungeon, ex, ey) &&
                  tideMask[ey * dungeon.width + ex] !== true &&
                  !occupiedByEnemy.has(`${ex},${ey}`)
                ) {
                  return {
                    keys: [DIR_TO_KEY[escapeDir]],
                    simInput: { type: 'move', dir: escapeDir },
                    reason: 'avoid_4f_tide_before_secret_bump',
                  };
                }
              }
            }
            return {
              keys: [DIR_TO_KEY[dir]],
              simInput: { type: 'move', dir },
              reason: 'reveal_secret_room',
            };
          }
        }
      }
      const wallApproachTargets = new Set<string>();
      const dryWallApproachTargets = new Set<string>();
      for (const sr of unrevealedSecrets) {
        for (const dir of DIRECTIONS) {
          const vec = DIR_VEC[dir];
          const nx = sr.crackedWallPos.x + vec.dx;
          const ny = sr.crackedWallPos.y + vec.dy;
          if (isWalkable(dungeon, nx, ny)) {
            const key = `${nx},${ny}`;
            wallApproachTargets.add(key);
            if (tideMask === undefined || tideMask[ny * dungeon.width + nx] !== true) {
              dryWallApproachTargets.add(key);
            }
          }
        }
      }
      const preferredWallTargets =
        isTideWarning && dryWallApproachTargets.size > 0
          ? dryWallApproachTargets
          : wallApproachTargets;
      if (preferredWallTargets.size > 0) {
        const path = cautiousOnFloor1
          ? bfsPath(dungeon, pos, preferredWallTargets, true)
          : smartPath(preferredWallTargets);
        if (path !== null && path.length > 0 && path.length <= 24) {
          return moveStepFromPath(path, 'seek_secret_room_wall');
        }
      }
    }
  }

  // 6c. Unused blood-pact altars when altarMode is active (seek/interact ONLY when acceptable -> ZERO leave loop)
  if (!finalFloorVictoryUnlocked && state.altarMode === true) {
    const acceptableAltars = (Array.isArray(dungeon.altars) ? dungeon.altars : []).filter(
      (a) => a != null && !a.used && hasValidPoint(a.pos) && shouldAcceptBloodPactAltar(state, a),
    );
    if (acceptableAltars.length > 0) {
      const onAltar = acceptableAltars.some((a) => a.pos.x === pos.x && a.pos.y === pos.y);
      if (onAltar) {
        return {
          keys: ['Enter'],
          simInput: { type: 'interact' },
          reason: 'interact_altar',
        };
      }
      const altarTargets = new Set(acceptableAltars.map((a) => pointKey(a.pos)));
      const path = cautiousOnFloor1
        ? bfsPath(dungeon, pos, altarTargets, true)
        : smartPath(altarTargets);
      if (path !== null && path.length > 0 && path.length <= 24) {
        return moveStepFromPath(path, 'seek_altar');
      }
    }
  }

  // 6d. Unresolved Elite Trials when eliteTrialMode is active (seek/interact ONLY when acceptable -> ZERO leave loop)
  if (!finalFloorVictoryUnlocked && state.eliteTrialMode === true) {
    const acceptableTrials = (Array.isArray(dungeon.eliteTrials) ? dungeon.eliteTrials : []).filter(
      (t) => t != null && !t.resolved && hasValidPoint(t.pos) && shouldAcceptEliteTrial(state, t),
    );
    if (acceptableTrials.length > 0) {
      const onTrial = acceptableTrials.some((t) => t.pos.x === pos.x && t.pos.y === pos.y);
      if (onTrial) {
        return {
          keys: ['Enter'],
          simInput: { type: 'interact' },
          reason: 'interact_elite_trial',
        };
      }
      const trialTargets = new Set(acceptableTrials.map((t) => pointKey(t.pos)));
      const path = cautiousOnFloor1
        ? bfsPath(dungeon, pos, trialTargets, true)
        : smartPath(trialTargets);
      if (path !== null && path.length > 0 && path.length <= 20) {
        return moveStepFromPath(path, 'seek_elite_trial');
      }
    }
  }

  // 7. Boss encounters unlocking stairs
  if (!dungeon.stairsUnlocked) {
    const bosses = unresolvedEncounters.filter((e) => e.tier === 'boss');
    const bossTargets = new Set(
      (bosses.length > 0 ? bosses : unresolvedEncounters).map((e) => pointKey(e.pos)),
    );
    const path = smartPath(bossTargets);
    if (path !== null && path.length > 0) {
      return moveStepFromPath(path, 'seek_boss');
    }
  }

  // 8. Guarantee at least 1 battle on Floor 1 (so Floor 1 telemetry always includes real combat & battle entry)
  if (needFloor1Battle) {
    const commons = unresolvedEncounters.filter((e) => e.tier === 'common');
    const engageableCommons = commons.filter((e) => getActiveDisengageGraceSteps(e) < 2);
    const engageableAny = unresolvedEncounters.filter((e) => getActiveDisengageGraceSteps(e) < 2);
    const chosenTargets =
      engageableCommons.length > 0
        ? engageableCommons
        : engageableAny.length > 0
          ? engageableAny
          : commons.length > 0
            ? commons
            : unresolvedEncounters;
    const encTargets = new Set(chosenTargets.map((e) => pointKey(e.pos)));
    const path = bfsPath(dungeon, pos, encTargets, false);
    if (path !== null && path.length > 0) {
      return moveStepFromPath(path, 'seek_floor1_encounter');
    }
  }

  // 9. Optional nearby encounter when party is healthy (enriches battles & pact collection),
  // respecting 4F corrode_tide surge avoidance and trap safety — never divert once F5 stairs unlock!
  if (
    !(dungeon.stairsUnlocked && state.floor === state.maxFloors) &&
    health.faintedCount === 0 &&
    health.avgHpRatio >= 0.78 &&
    battlesOnFloor < 2 &&
    unresolvedEncounters.length > 0
  ) {
    const commons = unresolvedEncounters.filter(
      (e) => e.tier === 'common' && getActiveDisengageGraceSteps(e) < 2,
    );
    const encTargets = new Set(commons.map((e) => pointKey(e.pos)));
    const avoidTrapsForOptional = state.trapMode === true;
    const path =
      bfsPath(dungeon, pos, encTargets, false, avoidTrapsForOptional, tideFirstStepGuard) ??
      (tideFirstStepGuard !== undefined
        ? null
        : bfsPath(dungeon, pos, encTargets, false, false, undefined));
    if (path !== null && path.length > 0 && path.length <= 7) {
      return moveStepFromPath(path, 'seek_nearby_encounter');
    }
  }

  // 10. Path to unlocked stairs
  if (stairsPos !== null) {
    const stairTargets = new Set([pointKey(stairsPos)]);
    const stairPath = smartPath(stairTargets);
    if (stairPath !== null && stairPath.length > 0) {
      return moveStepFromPath(stairPath, 'seek_stairs');
    }
  }

  // Final fallback: move to any walkable neighbor
  for (const dir of DIRECTIONS) {
    const vec = DIR_VEC[dir];
    if (isWalkable(dungeon, pos.x + vec.dx, pos.y + vec.dy)) {
      return {
        keys: [DIR_TO_KEY[dir]],
        simInput: { type: 'move', dir },
        reason: 'fallback_walk',
      };
    }
  }
  return {
    keys: ['Space'],
    simInput: { type: 'wait' },
    reason: 'fallback_wait',
  };
}

export interface WalkCorridorPlan {
  readonly approachMoves: readonly Direction[];
  readonly singleStepMoves: readonly Direction[];
  readonly holdDir: Direction;
  readonly holdMaxTiles: number;
}

/**
 * Deterministically finds a safe Floor 1 path for BOTH:
 * - Single-step walk sampling (>= 1 discrete tile step)
 * - Continuous key-hold walk sampling (>= 3 straight walkable tiles with zero encounters/modals)
 */
export function findFloor1WalkCorridor(initialState: RunState): WalkCorridorPlan | null {
  if (
    initialState == null ||
    initialState.dungeon == null ||
    !hasValidPoint(initialState.dungeon.playerPos) ||
    !Array.isArray(initialState.dungeon.tiles) ||
    !Number.isInteger(initialState.dungeon.width) ||
    !Number.isInteger(initialState.dungeon.height) ||
    initialState.dungeon.width <= 0 ||
    initialState.dungeon.height <= 0
  ) {
    return null;
  }
  const dungeon = initialState.dungeon;
  const start = dungeon.playerPos;

  // BFS reachable tiles up to depth 16
  const visited = new Set<string>([pointKey(start)]);
  const candidates: Array<{ readonly pos: Point; readonly path: readonly Direction[] }> = [
    { pos: start, path: [] },
  ];

  let head = 0;
  while (head < candidates.length) {
    const cur = candidates[head++]!;
    if (cur.path.length >= 16) {
      continue;
    }
    for (const dir of DIRECTIONS) {
      const vec = DIR_VEC[dir];
      const nx = cur.pos.x + vec.dx;
      const ny = cur.pos.y + vec.dy;
      if (!isWalkable(dungeon, nx, ny)) {
        continue;
      }
      const key = `${nx},${ny}`;
      if (visited.has(key)) {
        continue;
      }
      visited.add(key);
      candidates.push({ pos: { x: nx, y: ny }, path: [...cur.path, dir] });
    }
  }
  if (candidates.length <= 1) {
    return null;
  }

  const simulateCleanMoves = (
    fromState: RunState,
    moves: readonly Direction[],
  ): { readonly ok: boolean; readonly state: RunState; readonly movedCount: number } => {
    let cur = fromState;
    let movedCount = 0;
    for (const dir of moves) {
      const prevPos = cur.dungeon.playerPos;
      const next = stepShadow(cur, { type: 'move', dir });
      if (
        next.phase !== 'explore' ||
        next.pendingShrineOffer != null ||
        next.pendingBattleReward != null ||
        next.pendingSanctuaryId != null ||
        next.pendingVaultId != null ||
        next.pendingAltarId != null ||
        next.pendingEliteTrialId != null ||
        next.lastEvents.some(
          (ev) =>
            ev.type === 'trap_triggered' ||
            ev.type === 'secret_room_revealed' ||
            ev.type === 'secret_room_claimed',
        )
      ) {
        return { ok: false, state: cur, movedCount };
      }
      const movedDist =
        Math.abs(next.dungeon.playerPos.x - prevPos.x) +
        Math.abs(next.dungeon.playerPos.y - prevPos.y);
      if (movedDist !== 1) {
        return { ok: false, state: cur, movedCount };
      }
      cur = next;
      movedCount += 1;
    }
    return { ok: true, state: cur, movedCount };
  };

  let bestPlan: WalkCorridorPlan | null = null;
  let bestScore = -Infinity;

  for (const cand of candidates) {
    const approachSim = simulateCleanMoves(initialState, cand.path);
    if (!approachSim.ok) {
      continue;
    }

    for (const dir of DIRECTIONS) {
      let cur = approachSim.state;
      let straightCount = 0;
      let overshootHazard = false;
      for (let k = 0; k < 6; k += 1) {
        const prevPos = cur.dungeon.playerPos;
        const next = stepShadow(cur, { type: 'move', dir });
        const triggeredHazard =
          next.phase !== 'explore' ||
          next.pendingShrineOffer != null ||
          next.pendingBattleReward != null ||
          next.pendingSanctuaryId != null ||
          next.pendingVaultId != null ||
          next.pendingAltarId != null ||
          next.pendingEliteTrialId != null ||
          next.lastEvents.some(
            (ev) =>
              ev.type === 'trap_triggered' ||
              ev.type === 'secret_room_revealed' ||
              ev.type === 'secret_room_claimed',
          );
        if (triggeredHazard) {
          overshootHazard = true;
          break;
        }
        const movedDist =
          Math.abs(next.dungeon.playerPos.x - prevPos.x) +
          Math.abs(next.dungeon.playerPos.y - prevPos.y);
        if (movedDist !== 1) {
          break;
        }
        cur = next;
        straightCount += 1;
      }
      if (straightCount < 3) {
        continue;
      }

      // If approach is empty, peel 1 tile as single-step if straightCount >= 4,
      // otherwise prefer candidates with approach length 1..4 so both single-step & hold >= 3 tiles are clean.
      let approachMoves = cand.path;
      let singleStepMoves: readonly Direction[] = [];
      let holdMaxTiles = straightCount;

      if (approachMoves.length >= 1) {
        singleStepMoves = approachMoves.slice(-1);
        approachMoves = approachMoves.slice(0, -1);
      } else if (straightCount >= 4) {
        const stepOne = simulateCleanMoves(approachSim.state, [dir]);
        if (stepOne.ok) {
          singleStepMoves = [dir];
          holdMaxTiles = straightCount - 1;
        }
      }

      if (holdMaxTiles < 3) {
        continue;
      }

      const score =
        Math.min(holdMaxTiles, 5) * 40 +
        (holdMaxTiles >= 4 ? 85 : 0) +
        (singleStepMoves.length === 1 ? 60 : 0) -
        (overshootHazard ? 120 : 0) -
        cand.path.length * 4;
      if (score > bestScore) {
        bestScore = score;
        bestPlan = {
          approachMoves,
          singleStepMoves,
          holdDir: dir,
          holdMaxTiles,
        };
      }
    }
  }

  return bestPlan;
}

/**
 * Verifies lockstep synchronization between real browser DOM observations and shadow RunState.
 * Returns an array of mismatch descriptions (empty = 100% synchronized).
 */
export function verifyDomMatchesShadow(
  dom: DomSnapshot,
  shadow: RunState,
  options?: {
    readonly checkCoords?: boolean;
    readonly checkBindingChance?: boolean;
    readonly selectedTargetIndex?: number;
    readonly context?: string;
  },
): readonly string[] {
  const prefix = options?.context ? `[${options.context}] ` : '';
  const errors: string[] = [];

  if (dom.floor !== shadow.floor || dom.maxFloors !== shadow.maxFloors) {
    errors.push(
      `${prefix}floor mismatch: DOM="${dom.floorBadgeText}" (${String(dom.floor)}/${String(dom.maxFloors)}) vs shadow=${shadow.floor}/${shadow.maxFloors}`,
    );
  }

  const shadowSteps = shadow.stats?.stepsTaken;
  if (dom.stepCount !== shadowSteps) {
    errors.push(
      `${prefix}step count mismatch: DOM=${String(dom.stepCount)} vs shadow=${String(shadowSteps)}`,
    );
  }

  const safeShadowRelics = Array.isArray(shadow.relics)
    ? shadow.relics.filter(
        (r): r is RelicInstance =>
          typeof r === 'object' && r !== null && !Array.isArray(r) && typeof r.id === 'string',
      )
    : [];
  if (dom.relicCount !== safeShadowRelics.length) {
    errors.push(
      `${prefix}relic count mismatch: DOM=${String(dom.relicCount)} vs shadow=${safeShadowRelics.length}`,
    );
  }

  const expectedRelicIds = safeShadowRelics.map((r) => r.id);
  const domRelicIds = Array.isArray(dom.relicIds) ? dom.relicIds : [];
  const domRelicIdsSorted = [...domRelicIds].sort();
  const expectedRelicIdsSorted = [...expectedRelicIds].sort();
  const relicsMatch =
    domRelicIdsSorted.length === expectedRelicIdsSorted.length &&
    domRelicIdsSorted.every((id, idx) => id === expectedRelicIdsSorted[idx]);
  if (!relicsMatch) {
    errors.push(
      `${prefix}relic IDs mismatch: DOM=[${domRelicIds.join(',')}] vs shadow=[${expectedRelicIds.join(',')}]`,
    );
  }

  const shadowPactedCount = shadow.codex?.pactedSpeciesCount ?? 0;
  if (dom.codexPactedCount !== shadowPactedCount) {
    errors.push(
      `${prefix}codex pacted count mismatch: DOM=${String(dom.codexPactedCount)} vs shadow=${shadowPactedCount}`,
    );
  }

  // R54 `mountHud` renders `.nc-synergy-strip` inside `.nc-relic-panel` across explore, battle,
  // AND settlement (`victory`/`gameover`, staying visible behind `.nc-settlement-backdrop` just like `.nc-relic-list`).
  if (dom.relicSynergyActiveCount !== undefined && !dom.baseCampOpen) {
    const expectSynergyCount =
      shadow.relicSynergyMode === true
        ? evaluateRelicSynergiesReadOnly(safeShadowRelics, CONTENT_PACK).activeTiers.length
        : 0;
    if (dom.relicSynergyActiveCount !== expectSynergyCount) {
      errors.push(
        `${prefix}relic synergy HUD count mismatch: DOM=${String(dom.relicSynergyActiveCount)} vs shadow=${expectSynergyCount}`,
      );
    }
  }

  // Party slots: species name (against CONTENT_PACK.species), HP & active index.
  // Align with `src/ui/liveAdapter.ts:projectRunStateToViewModel`: skip null/non-object entries,
  // compact valid members onto contiguous DOM slots `0..compactMembers.length-1`, and compare each
  // member's original `rawIndex` against `shadow.party.activeIndex` to verify `isActive`.
  const shadowParty = shadow.party;
  const shadowMembers = readPartyMembers(shadowParty);
  const domPartySlots = Array.isArray(dom.partySlots) ? dom.partySlots : [];
  const activePartyIndex =
    typeof shadowParty?.activeIndex === 'number' && Number.isInteger(shadowParty.activeIndex)
      ? shadowParty.activeIndex
      : -1;
  const shadowPartyLivingMask: boolean[] = new Array(shadowMembers.length);
  const compactMembers: Array<{
    readonly member: CreatureInstance;
    readonly rawIndex: number;
    readonly expectedHp: number;
  }> = [];
  for (let rawIndex = 0; rawIndex < shadowMembers.length; rawIndex += 1) {
    const member = shadowMembers[rawIndex];
    if (member == null) {
      shadowPartyLivingMask[rawIndex] = false;
      continue;
    }
    const rawMemberHp = member.hp;
    const living = isLivingFiniteHp(rawMemberHp);
    shadowPartyLivingMask[rawIndex] = living;
    compactMembers.push({
      member,
      rawIndex,
      expectedHp: living ? (rawMemberHp as number) : 0,
    });
  }
  for (let compactIdx = 0; compactIdx < compactMembers.length; compactIdx += 1) {
    const { member, rawIndex, expectedHp: expectedMemberHp } = compactMembers[compactIdx]!;
    const domSlot = domPartySlots[compactIdx];
    if (domSlot == null || domSlot.empty) {
      errors.push(`${prefix}party slot ${compactIdx} missing/empty in DOM (shadow species=${member.speciesId})`);
      continue;
    }
    const expectedName = SPECIES_NAME_BY_ID.get(member.speciesId);
    if (expectedName !== undefined && domSlot.name !== expectedName) {
      errors.push(
        `${prefix}party slot ${compactIdx} name mismatch: DOM="${domSlot.name}" vs shadow="${expectedName}" (${member.speciesId})`,
      );
    }
    if (domSlot.hp !== expectedMemberHp || domSlot.maxHp !== member.maxHp) {
      errors.push(
        `${prefix}party slot ${compactIdx} HP mismatch: DOM=${String(domSlot.hp)}/${String(domSlot.maxHp)} ("${domSlot.hpText}") vs shadow=${expectedMemberHp}/${member.maxHp}`,
      );
    }
    const expectedActive = rawIndex === activePartyIndex;
    if (domSlot.active !== expectedActive) {
      errors.push(
        `${prefix}party slot ${compactIdx} active flag mismatch: DOM=${String(domSlot.active)} vs shadow=${String(expectedActive)}`,
      );
    }
  }
  for (let compactIdx = compactMembers.length; compactIdx < domPartySlots.length; compactIdx += 1) {
    const extraSlot = domPartySlots[compactIdx];
    if (extraSlot != null && !extraSlot.empty) {
      errors.push(`${prefix}party slot ${compactIdx} expected empty in DOM, got "${extraSlot.name}"`);
    }
  }

  if (dom.battleOutroActive === true) {
    errors.push(
      `${prefix}unexpected lingering .nc-hud--battle-outro / data-battle-outro="true" during ${shadow.phase}`,
    );
  }

  if (shadow.phase === 'victory' || shadow.phase === 'gameover') {
    if (dom.battleActionsVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-actions during ${shadow.phase} ([R155-Play-4])`);
    }
    if (dom.battleTargetBtnVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-action-btn--target during ${shadow.phase} ([R163-6])`);
    }
    if (dom.battleActionHintVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-hint-pill during ${shadow.phase} ([R163-6])`);
    }
    if ((dom.battleVisibleEnabledActionBtnCount ?? 0) > 0) {
      errors.push(
        `${prefix}unexpected ${String(dom.battleVisibleEnabledActionBtnCount)} visible enabled .nc-battle-action-btn during ${shadow.phase}`,
      );
    }
    if (dom.minimapHearthLegendVisible === true) {
      errors.push(
        `${prefix}unexpected .nc-legend-item[data-legend-marker="hearth"] visible during ${shadow.phase}`,
      );
    }
    if (dom.minimapBrazierLegendVisible === true) {
      errors.push(
        `${prefix}unexpected .nc-legend-item[data-legend-marker="brazier"] visible during ${shadow.phase}`,
      );
    }
    if (!dom.settlementOpen) {
      errors.push(`${prefix}expected settlement overlay open for phase=${shadow.phase}, but DOM closed`);
    } else if (dom.settlementOutcome !== shadow.phase) {
      errors.push(
        `${prefix}settlement outcome mismatch: DOM="${String(dom.settlementOutcome)}" vs shadow="${shadow.phase}"`,
      );
    }
  } else if (shadow.phase === 'battle') {
    if (dom.baseCampOpen) {
      errors.push(`${prefix}unexpected baseCampOverlay open during battle`);
    }
    if (dom.settlementOpen) {
      errors.push(`${prefix}unexpected settlement overlay open during battle`);
    }
    if (dom.shrineOpen || dom.sanctuaryOpen) {
      errors.push(`${prefix}unexpected shrine/sanctuary modal open during battle`);
    }
    if (dom.vaultOpen === true) {
      errors.push(`${prefix}unexpected vault modal open during battle`);
    }
    if (dom.altarOpen === true) {
      errors.push(`${prefix}unexpected altar modal open during battle`);
    }
    if (dom.eliteTrialOpen === true) {
      errors.push(`${prefix}unexpected elite trial modal open during battle`);
    }
    if (dom.pactReplaceOpen) {
      errors.push(`${prefix}unexpected pactReplaceModal open during battle`);
    }
    if (dom.battleChasePillVisible) {
      errors.push(`${prefix}expected .nc-chasing-pill hidden during battle`);
    }
    if (!dom.bindingBarVisible) {
      errors.push(`${prefix}expected .nc-binding-bar visible during battle`);
    }
    if (!dom.minimapHidden) {
      errors.push(`${prefix}expected .nc-minimap-panel hidden during battle`);
    }
    if (dom.minimapHearthLegendVisible === true) {
      errors.push(
        `${prefix}unexpected .nc-legend-item[data-legend-marker="hearth"] visible during battle`,
      );
    }
    if (dom.minimapBrazierLegendVisible === true) {
      errors.push(
        `${prefix}unexpected .nc-legend-item[data-legend-marker="brazier"] visible during battle`,
      );
    }
    if (dom.floorTelemetryVisible === true) {
      errors.push(`${prefix}unexpected .nc-floor-telemetry visible during battle`);
    }
    const shadowBattle = shadow.battle;
    const shadowEnemies = shadowBattle != null ? readBattleEnemies(shadowBattle) : [];
    const shadowEnemyHps: number[] = new Array(shadowEnemies.length);
    const shadowEnemyLivingMask: boolean[] = new Array(shadowEnemies.length);
    let hasLivingEnemy = false;
    let livingEnemyCount = 0;
    for (let i = 0; i < shadowEnemies.length; i += 1) {
      const e = shadowEnemies[i];
      if (e == null) {
        shadowEnemyHps[i] = Number.NaN;
        shadowEnemyLivingMask[i] = false;
        continue;
      }
      const rawHp = e.hp;
      shadowEnemyHps[i] = typeof rawHp === 'number' ? rawHp : Number.NaN;
      const living = isLivingFiniteHp(rawHp);
      shadowEnemyLivingMask[i] = living;
      if (living) {
        hasLivingEnemy = true;
        livingEnemyCount += 1;
      }
    }
    if (livingEnemyCount <= 1 && dom.battleTargetBtnVisible === true) {
      errors.push(
        `${prefix}unexpected visible .nc-battle-action-btn--target ([Tab]) with livingEnemyCount=${String(livingEnemyCount)} ([R163-R2-2])`,
      );
    }
    if (hasLivingEnemy && dom.battleActionsVisible === false) {
      errors.push(
        `${prefix}expected visible .nc-battle-actions during active battle with livingEnemyCount=${String(livingEnemyCount)}`,
      );
    }
    if (dom.bindingBarVisible && hasLivingEnemy && shadowBattle != null) {
      const battle = shadowBattle;
      const battleIsBoss = battle.isBoss;
      const battleEliteTrialId = battle.eliteTrialId;
      const cachedEnemyUids = new Map<CreatureInstance, unknown>();
      const getEnemyUid = (unit: CreatureInstance): unknown => {
        if (!cachedEnemyUids.has(unit)) {
          cachedEnemyUids.set(unit, unit.uid);
        }
        return cachedEnemyUids.get(unit);
      };
      const selectedIdx = options?.selectedTargetIndex;
      const selectedCandidate =
        selectedIdx !== undefined &&
        Number.isInteger(selectedIdx) &&
        selectedIdx >= 0 &&
        selectedIdx < shadowEnemies.length
          ? shadowEnemies[selectedIdx]
          : undefined;
      const selectedLivingEnemy =
        selectedCandidate != null &&
        selectedIdx !== undefined &&
        shadowEnemyLivingMask[selectedIdx] === true
          ? selectedCandidate
          : null;
      const rawPactTargetUid = battle.pactTargetUid;
      const bossStateSnap = snapshotBossState(battle.bossState);
      let rawPactTarget: CreatureInstance | null;
      let rawPactTargetIdx: number;
      let targetEnemyUid: unknown;
      if (selectedLivingEnemy !== null && selectedIdx !== undefined) {
        rawPactTarget = selectedLivingEnemy;
        rawPactTargetIdx = selectedIdx;
        targetEnemyUid = getEnemyUid(selectedLivingEnemy);
      } else {
        const resolved = resolveDefaultPactTargetWithMeta(battle, {
          enemies: shadowEnemies,
          livingMask: shadowEnemyLivingMask,
          pactTargetUid: rawPactTargetUid,
        });
        rawPactTarget = resolved.target;
        rawPactTargetIdx = resolved.index;
        if (resolved.hasTargetUid && rawPactTarget !== null) {
          cachedEnemyUids.set(rawPactTarget, resolved.targetUid);
          targetEnemyUid = resolved.targetUid;
        } else {
          targetEnemyUid = rawPactTarget !== null ? getEnemyUid(rawPactTarget) : undefined;
        }
      }

      if (rawPactTarget !== null && rawPactTargetIdx >= 0) {
        const rawTargetSpeciesId = rawPactTarget.speciesId;
        const expectedTargetName =
          SPECIES_NAME_BY_ID.get(rawTargetSpeciesId) ?? rawTargetSpeciesId;
        if (dom.bindingTargetName !== expectedTargetName) {
          errors.push(
            `${prefix}binding target name mismatch: DOM="${dom.bindingTargetName}" vs shadow="${expectedTargetName}" (${rawTargetSpeciesId})`,
          );
        }

        // R55 (`9fe4af0`) aligned `[Tab]` pact bonus parity; `b464453` (`cdac3cb`) added Phase-1
        // multi-phase boss pact lock (`showPhaseLockLabel` forces `.nc-condition-pill` = `'unmet'`).
        const effectiveFactors = computeEffectivePactFactorsForTarget(shadow, rawPactTargetIdx, {
          enemies: shadowEnemies,
          livingMask: shadowEnemyLivingMask,
          enemyHp: shadowEnemyHps[rawPactTargetIdx],
          pactTargetUid: rawPactTargetUid,
          bossStateSnap,
          enemyUid: targetEnemyUid,
          enemySpeciesId: rawTargetSpeciesId,
          battleIsBoss,
          battleEliteTrialId,
          partyMembers: shadowMembers,
          partyLivingMask: shadowPartyLivingMask,
          activePartyIndex,
          getEnemyUid,
        });
        const cond = effectiveFactors.bondCondition;
        const isPactTargetPhaseLocked = isBossPhaseLockedForTarget(battle, rawPactTarget, {
          bossStateSnap,
          enemyUid: targetEnemyUid,
        });
        const expectedConditionPillState: 'hidden' | 'met' | 'unmet' = isPactTargetPhaseLocked
          ? 'unmet'
          : cond == null || cond.kind === 'none'
            ? 'hidden'
            : effectiveFactors.conditionMet
              ? 'met'
              : 'unmet';
        if (dom.conditionPillState !== expectedConditionPillState) {
          errors.push(
            `${prefix}condition pill state mismatch: DOM="${dom.conditionPillState}" vs shadow="${expectedConditionPillState}"`,
          );
        }

        if (dom.bindingChancePct === null) {
          errors.push(`${prefix}expected non-null .nc-binding-chance-value during battle with living enemy`);
        } else if (options?.checkBindingChance) {
          const expectedPct = Math.max(0, Math.min(100, Math.round(effectiveFactors.chanceBp / 100)));
          if (dom.bindingChancePct !== expectedPct) {
            errors.push(
              `${prefix}binding chance mismatch: DOM=${String(dom.bindingChancePct)}% vs shadow=${expectedPct}%`,
            );
          }
          // R50 5th pact chip lockstep (`▲ 契修 +N%` / `▼ 契修 -N%`, omitted when 0; symmetric negative rounding)
          if (dom.bindingBonusPct !== undefined) {
            const rawBonusBp = effectiveFactors.breakdown?.bonusBp ?? 0;
            const expectedSignedPct =
              rawBonusBp > 0
                ? Math.round(rawBonusBp / 100)
                : rawBonusBp < 0
                  ? -Math.round(-rawBonusBp / 100)
                  : 0;
            const expectedBonusPct = expectedSignedPct !== 0 ? expectedSignedPct : null;
            if (dom.bindingBonusPct !== expectedBonusPct) {
              errors.push(
                `${prefix}binding bonusBp chip mismatch: DOM=${String(dom.bindingBonusPct)} vs shadow=${String(expectedBonusPct)}`,
              );
            }
          }
        }
      }
      if (dom.battleFleeDisabled !== undefined && dom.battleFleeDisabled !== null) {
        // Boss, Elite Trial, and non-boss `allowEvade === false` (5F R60-C) fights MUST disable `.nc-battle-action-btn--flee`;
        // fleeable encounters MUST keep it enabled.
        const expectFleeDisabled =
          battleIsBoss ||
          (typeof battleEliteTrialId === 'string' &&
            battleEliteTrialId.trim().length > 0) ||
          battle.allowEvade === false;
        if (dom.battleFleeDisabled !== expectFleeDisabled) {
          errors.push(
            `${prefix}battle flee button mismatch: DOM disabled=${String(dom.battleFleeDisabled)} vs expected ${String(expectFleeDisabled)}`,
          );
        }
      }
      // Core `b39afbc` battle input-buffer lockstep: verify DOM `.nc-binding-bar .nc-meta-pill` turn
      // and `.nc-whisper-bar` `#<tick>` match shadow so `waitForDomSync` waits for buffered next-frame
      // battle inputs to commit before sending the next key.
      if (dom.battleTurn !== undefined && dom.battleTurn !== battle.turn) {
        errors.push(
          `${prefix}battle turn mismatch: DOM=${String(dom.battleTurn)} vs shadow=${battle.turn}`,
        );
      }
      if (
        dom.whisperTick !== undefined &&
        dom.whisperTick !== null &&
        shadow.tick > 0 &&
        dom.whisperTick !== shadow.tick
      ) {
        errors.push(
          `${prefix}whisper tick mismatch: DOM=#${dom.whisperTick} vs shadow=#${shadow.tick}`,
        );
      }
    }
  } else {
    // Explore phase
    if (dom.baseCampOpen) {
      errors.push(`${prefix}unexpected baseCampOverlay open during explore`);
    }
    if (dom.settlementOpen) {
      errors.push(`${prefix}unexpected settlement overlay open during explore`);
    }
    const expectShrine = hasActivePendingShrineOffer(shadow) || hasActivePendingBattleReward(shadow);
    if (dom.shrineOpen !== expectShrine) {
      errors.push(`${prefix}shrine modal mismatch: DOM=${String(dom.shrineOpen)} vs shadow=${String(expectShrine)}`);
    }
    // `ExploreScene.refreshViewModel` & `syncEliteTrialOverlay` (`eaf0eb8c`) suppress all 4 lower
    // explore modals while a reward/shrine offer is active so `choose_reward` drains cleanly first.
    const expectSanctuary = !expectShrine && hasActivePendingSanctuary(shadow);
    if (dom.sanctuaryOpen !== expectSanctuary) {
      errors.push(
        `${prefix}sanctuary modal mismatch: DOM=${String(dom.sanctuaryOpen)} vs shadow=${String(expectSanctuary)}`,
      );
    }
    const expectVault = !expectShrine && hasActivePendingVault(shadow);
    if (Boolean(dom.vaultOpen) !== expectVault) {
      errors.push(
        `${prefix}vault modal mismatch: DOM=${String(Boolean(dom.vaultOpen))} vs shadow=${String(expectVault)}`,
      );
    } else if (expectVault && dom.vaultOptionCount !== undefined && dom.vaultOptionCount !== 2) {
      errors.push(
        `${prefix}vault option count mismatch: DOM=${String(dom.vaultOptionCount)} vs expected 2`,
      );
    }
    const expectAltar = !expectShrine && hasActivePendingAltar(shadow);
    if (Boolean(dom.altarOpen) !== expectAltar) {
      errors.push(
        `${prefix}altar modal mismatch: DOM=${String(Boolean(dom.altarOpen))} vs shadow=${String(expectAltar)}`,
      );
    } else if (expectAltar && dom.altarOptionCount !== undefined && dom.altarOptionCount !== 2) {
      errors.push(
        `${prefix}altar option count mismatch: DOM=${String(dom.altarOptionCount)} vs expected 2`,
      );
    }
    const expectEliteTrial = !expectShrine && hasActivePendingEliteTrial(shadow);
    if (Boolean(dom.eliteTrialOpen) !== expectEliteTrial) {
      errors.push(
        `${prefix}elite trial modal mismatch: DOM=${String(Boolean(dom.eliteTrialOpen))} vs shadow=${String(expectEliteTrial)}`,
      );
    } else if (
      expectEliteTrial &&
      dom.eliteTrialOptionCount !== undefined &&
      dom.eliteTrialOptionCount !== 2
    ) {
      errors.push(
        `${prefix}elite trial option count mismatch: DOM=${String(dom.eliteTrialOptionCount)} vs expected 2`,
      );
    }
    if (
      (expectShrine || expectSanctuary || expectVault || expectAltar || expectEliteTrial) &&
      dom.whisperBarVisible === true
    ) {
      errors.push(
        `${prefix}expected .nc-whisper-bar hidden while explore blocking modal is open (R49-B/R54)`,
      );
    } else if (dom.whisperBarVisible === true && hasEncounterMoveCoordLeak(dom.whisperText)) {
      errors.push(
        `${prefix}explore encounter movement whisper leaked raw coordinates ([R149-Play-1]): "${String(dom.whisperText)}"`,
      );
    }
    if (dom.pactReplaceOpen) {
      errors.push(`${prefix}unexpected pactReplaceModal open during explore`);
    }
    if (dom.bindingBarVisible) {
      errors.push(`${prefix}unexpected .nc-binding-bar visible during explore`);
    }
    if (dom.battleActionsVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-actions during explore ([R155-Play-4])`);
    }
    if (dom.battleTargetBtnVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-action-btn--target during explore ([R163-6])`);
    }
    if (dom.battleActionHintVisible === true) {
      errors.push(`${prefix}unexpected visible .nc-battle-hint-pill during explore ([R163-6])`);
    }
    if ((dom.battleVisibleEnabledActionBtnCount ?? 0) > 0) {
      errors.push(
        `${prefix}unexpected ${String(dom.battleVisibleEnabledActionBtnCount)} visible enabled .nc-battle-action-btn during explore`,
      );
    }
    if (dom.minimapHidden) {
      errors.push(`${prefix}expected .nc-minimap-panel visible during explore`);
      if (dom.minimapHearthLegendVisible === true) {
        errors.push(
          `${prefix}unexpected .nc-legend-item[data-legend-marker="hearth"] visible while minimap hidden`,
        );
      }
      if (dom.minimapBrazierLegendVisible === true) {
        errors.push(
          `${prefix}unexpected .nc-legend-item[data-legend-marker="brazier"] visible while minimap hidden`,
        );
      }
    } else {
      const shadowDungeon = shadow.dungeon;
      const needsFloorThemeSnap =
        dom.minimapHearthLegendVisible !== undefined ||
        dom.minimapBrazierLegendVisible !== undefined ||
        (dom.floorTelemetryVisible === true && dom.floorThemeRuleId !== undefined);
      let shadowFloorThemeMode = false;
      let shadowFloorTheme: RunState['floorTheme'] | undefined;
      let shadowFloorThemeRuleId: unknown = null;
      if (needsFloorThemeSnap) {
        try {
          shadowFloorThemeMode = shadow.floorThemeMode === true;
          if (shadowFloorThemeMode) {
            const rawFt = shadow.floorTheme;
            if (rawFt != null && typeof rawFt === 'object' && !Array.isArray(rawFt)) {
              shadowFloorTheme = rawFt;
              shadowFloorThemeRuleId = rawFt.ruleId ?? null;
            }
          }
        } catch {
          shadowFloorThemeMode = false;
          shadowFloorTheme = undefined;
          shadowFloorThemeRuleId = null;
        }
      }
      let cachedHearthView: CourtyardHearthViewParitySummary | null = null;
      const getHearthView = (): CourtyardHearthViewParitySummary => {
        if (cachedHearthView === null) {
          cachedHearthView = inspectCourtyardHearthsForView(
            shadow.floor,
            shadowFloorThemeMode,
            shadowFloorTheme,
            shadowDungeon,
            { provided: true, value: shadowFloorThemeRuleId },
          );
        }
        return cachedHearthView;
      };
      let cachedBrazierView: SteleBrazierViewParitySummary | null = null;
      const getBrazierView = (): SteleBrazierViewParitySummary => {
        if (cachedBrazierView === null) {
          cachedBrazierView = inspectSteleBraziersForView(
            shadow.floor,
            shadowFloorThemeMode,
            shadowFloorTheme,
            shadowDungeon,
            { provided: true, value: shadowFloorThemeRuleId },
          );
        }
        return cachedBrazierView;
      };
      if (dom.minimapHearthLegendVisible !== undefined) {
        const expectedHearthLegend = getHearthView().hasRevealedMinimapHearth;
        if (dom.minimapHearthLegendVisible !== expectedHearthLegend) {
          errors.push(
            `${prefix}minimap 1F hearth legend (残炉) mismatch: DOM=${String(dom.minimapHearthLegendVisible)} vs shadow=${String(expectedHearthLegend)}`,
          );
        }
      }
      if (dom.minimapBrazierLegendVisible !== undefined) {
        const expectedBrazierLegend = getBrazierView().hasRevealedMinimapBrazier;
        if (dom.minimapBrazierLegendVisible !== expectedBrazierLegend) {
          errors.push(
            `${prefix}minimap 2F brazier legend (古炉) mismatch: DOM=${String(dom.minimapBrazierLegendVisible)} vs shadow=${String(expectedBrazierLegend)}`,
          );
        }
      }
      if (options?.checkCoords !== false) {
        const shadowPlayerPos = hasValidPoint(shadowDungeon?.playerPos) ? shadowDungeon.playerPos : null;
        if (
          shadowPlayerPos === null ||
          dom.playerX !== shadowPlayerPos.x ||
          dom.playerY !== shadowPlayerPos.y
        ) {
          errors.push(
            `${prefix}player coord mismatch: DOM=(${String(dom.playerX)},${String(dom.playerY)}) vs shadow=(${String(shadowPlayerPos?.x)},${String(shadowPlayerPos?.y)})`,
          );
        }
      }
      if (dom.floorTelemetryVisible !== undefined) {
        if (!dom.floorTelemetryVisible) {
          errors.push(`${prefix}expected .nc-floor-telemetry visible during explore`);
        } else {
          const width =
            Number.isInteger(shadowDungeon?.width) && (shadowDungeon?.width ?? 0) > 0
              ? shadowDungeon.width
              : 0;
          const height =
            Number.isInteger(shadowDungeon?.height) && (shadowDungeon?.height ?? 0) > 0
              ? shadowDungeon.height
              : 0;
          const explored = Array.isArray(shadowDungeon?.explored) ? shadowDungeon.explored : [];
          const visible = Array.isArray(shadowDungeon?.visible) ? shadowDungeon.visible : [];
          const isTileExplored = (p: Point | null | undefined): boolean =>
            p != null &&
            Number.isInteger(p.x) &&
            Number.isInteger(p.y) &&
            p.x >= 0 &&
            p.y >= 0 &&
            p.x < width &&
            p.y < height &&
            explored[p.y * width + p.x] === true;
          if (dom.floorTelemetryVaultCount !== undefined) {
            let expectedVaults = 0;
            if (shadow.vaultMode === true && Array.isArray(shadowDungeon?.vaults)) {
              for (const v of shadowDungeon.vaults) {
                if (v != null && !v.opened && isTileExplored(v.pos)) {
                  expectedVaults += 1;
                }
              }
            }
            if (dom.floorTelemetryVaultCount !== expectedVaults) {
              errors.push(
                `${prefix}floor telemetry vault count mismatch: DOM=${String(dom.floorTelemetryVaultCount)} vs shadow=${expectedVaults}`,
              );
            }
          }
          if (dom.floorTelemetryTrapCount !== undefined) {
            let expectedTraps = 0;
            if (shadow.trapMode === true && Array.isArray(shadowDungeon?.traps)) {
              for (const t of shadowDungeon.traps) {
                if (t != null && !t.triggered && !t.disarmed && t.visible !== false && isTileExplored(t.pos)) {
                  expectedTraps += 1;
                }
              }
            }
            if (dom.floorTelemetryTrapCount !== expectedTraps) {
              errors.push(
                `${prefix}floor telemetry trap count mismatch: DOM=${String(dom.floorTelemetryTrapCount)} vs shadow=${expectedTraps}`,
              );
            }
          }
          if (dom.floorTelemetryAltarCount !== undefined) {
            let expectedAltars = 0;
            if (shadow.altarMode === true && Array.isArray(shadowDungeon?.altars)) {
              for (const a of shadowDungeon.altars) {
                if (a == null || a.used || !hasValidPoint(a.pos)) {
                  continue;
                }
                const idx = a.pos.y * width + a.pos.x;
                const known =
                  Number.isInteger(a.pos.x) &&
                  Number.isInteger(a.pos.y) &&
                  a.pos.x >= 0 &&
                  a.pos.y >= 0 &&
                  a.pos.x < width &&
                  a.pos.y < height &&
                  (explored[idx] === true || visible[idx] === true);
                if (known) {
                  expectedAltars += 1;
                }
              }
            }
            if (dom.floorTelemetryAltarCount !== expectedAltars) {
              errors.push(
                `${prefix}floor telemetry altar count mismatch: DOM=${String(dom.floorTelemetryAltarCount)} vs shadow=${expectedAltars}`,
              );
            }
          }
          if (dom.floorTelemetryEliteTrialCount !== undefined) {
            let expectedEliteTrials = 0;
            if (shadow.eliteTrialMode === true && Array.isArray(shadowDungeon?.eliteTrials)) {
              for (const t of shadowDungeon.eliteTrials) {
                if (t == null || t.resolved || !hasValidPoint(t.pos)) {
                  continue;
                }
                const idx = t.pos.y * width + t.pos.x;
                const known =
                  Number.isInteger(t.pos.x) &&
                  Number.isInteger(t.pos.y) &&
                  t.pos.x >= 0 &&
                  t.pos.y >= 0 &&
                  t.pos.x < width &&
                  t.pos.y < height &&
                  (explored[idx] === true || visible[idx] === true);
                if (known) {
                  expectedEliteTrials += 1;
                }
              }
            }
            if (dom.floorTelemetryEliteTrialCount !== expectedEliteTrials) {
              errors.push(
                `${prefix}floor telemetry elite trial count mismatch: DOM=${String(dom.floorTelemetryEliteTrialCount)} vs shadow=${expectedEliteTrials}`,
              );
            }
          }
          if (dom.floorTelemetrySecretRoomCount !== undefined) {
            let expectedSecretRooms = 0;
            if (shadow.secretRoomMode === true && Array.isArray(shadowDungeon?.secretRooms)) {
              for (const sr of shadowDungeon.secretRooms) {
                if (sr == null || sr.claimed) {
                  continue;
                }
                const anchor = sr.revealed ? sr.pos : sr.crackedWallPos;
                if (!hasValidPoint(anchor)) {
                  continue;
                }
                const idx = anchor.y * width + anchor.x;
                const known =
                  Number.isInteger(anchor.x) &&
                  Number.isInteger(anchor.y) &&
                  anchor.x >= 0 &&
                  anchor.y >= 0 &&
                  anchor.x < width &&
                  anchor.y < height &&
                  (explored[idx] === true || visible[idx] === true);
                if (known) {
                  expectedSecretRooms += 1;
                }
              }
            }
            if (dom.floorTelemetrySecretRoomCount !== expectedSecretRooms) {
              errors.push(
                `${prefix}floor telemetry secret room count mismatch: DOM=${String(dom.floorTelemetrySecretRoomCount)} vs shadow=${expectedSecretRooms}`,
              );
            }
          }
          if (dom.floorThemeRuleId !== undefined) {
            const expectedRuleId =
              shadowFloorThemeMode && shadowFloorTheme !== undefined ? shadowFloorThemeRuleId : null;
            if (dom.floorThemeRuleId !== expectedRuleId) {
              errors.push(
                `${prefix}floor telemetry theme ruleId mismatch: DOM=${String(dom.floorThemeRuleId)} vs shadow=${String(expectedRuleId)}`,
              );
            }
            const expectedTidePhase =
              expectedRuleId === 'corrode_tide'
                ? (shadowFloorTheme?.corrodeTide?.phase ?? 'calm')
                : null;
            if (
              dom.floorThemeTidePhase !== undefined &&
              dom.floorThemeTidePhase !== expectedTidePhase
            ) {
              errors.push(
                `${prefix}floor telemetry tidePhase mismatch: DOM=${String(dom.floorThemeTidePhase)} vs shadow=${String(expectedTidePhase)}`,
              );
            }
            if (dom.floorThemeChipText !== undefined) {
              if (expectedRuleId === 'standard_lantern') {
                // Mirror `src/ui/liveAdapter.ts:13189-13473` (`projectCourtyardHearths` +
                // `projectFloorTheme` gated strictly on `safeFloor === 1`): verify exact
                // `standard_lantern` HUD chip label (`夜灯` / `夜灯·炉燃<N>步` / `夜灯·余温<N>`).
                const hv = getHearthView();
                const expectedLanternChip =
                  hv.kindledCount > 0
                    ? `夜灯·炉燃${hv.maxKindledTurns}步`
                    : hv.embersCount > 0
                      ? `夜灯·余温${hv.embersCount}`
                      : '夜灯';
                if (dom.floorThemeChipText !== expectedLanternChip) {
                  errors.push(
                    `${prefix}floor telemetry 1F lantern chip mismatch: DOM="${String(dom.floorThemeChipText)}" vs shadow="${expectedLanternChip}"`,
                  );
                }
              } else if (expectedRuleId !== null && (dom.floorThemeChipText === null || dom.floorThemeChipText.length === 0)) {
                errors.push(
                  `${prefix}expected non-empty .nc-floor-chip--theme label when floorThemeMode=true (${String(expectedRuleId)})`,
                );
              } else if (expectedRuleId === null && dom.floorThemeChipText !== null) {
                errors.push(
                  `${prefix}unexpected .nc-floor-chip--theme label "${dom.floorThemeChipText}" when floorThemeMode=false`,
                );
              }
            }
          }
        }
      }
    }
  }

  return errors;
}
