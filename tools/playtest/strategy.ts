import { CONTENT_PACK } from '../../src/data/content-pack';
import { buildHubRunLoadout, type MetaProgress } from '../../src/save/progression';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Element,
  type Input as SimInput,
  type Point,
  type Rarity,
  type RelicDef,
  type RunState,
  type SkillDef,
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

const SKILL_BY_ID: ReadonlyMap<string, SkillDef> = new Map(
  CONTENT_PACK.skills.map((sk) => [sk.id, sk]),
);
const RELIC_BY_ID: ReadonlyMap<string, RelicDef> = new Map(
  CONTENT_PACK.relics.map((rel) => [rel.id, rel]),
);
const SPECIES_RARITY_BY_ID: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.rarity]),
);
const SPECIES_NAME_BY_ID: ReadonlyMap<string, string> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.name]),
);

export function createShadowRun(seed: number, maxFloors: number): RunState {
  return createRun(seed, {
    starterParty: DEFAULT_STARTER_PARTY,
    maxFloors,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
}

export function createShadowRunFromMeta(
  seed: number,
  maxFloors: number,
  meta: MetaProgress | null,
): RunState {
  if (meta === null) {
    return createShadowRun(seed, maxFloors);
  }
  const loadout = buildHubRunLoadout(meta, CONTENT_PACK, {
    maxFloors,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
    sanctuaryMode: true,
  });
  return createRun(seed, loadout);
}

export function stepShadow(state: RunState, input: SimInput): RunState {
  return step(state, input, CONTENT_PACK);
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
  const candidates: readonly { readonly skillId: string; readonly rawIndex: number }[] =
    unit.skillIds.length > 0
      ? unit.skillIds.map((skillId, rawIndex) => ({ skillId, rawIndex }))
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
 * Mirrors `src/scenes/sceneHelpers.ts:resolveRecommendedPactReplaceSlot`.
 */
export function resolveRecommendedPactReplaceSlot(
  members: readonly CreatureInstance[],
  activeIndex: number,
): number {
  const firstFainted = members.findIndex((m) => m.hp <= 0);
  if (firstFainted !== -1) {
    return firstFainted;
  }
  let weakestIdx = -1;
  let weakestRank = Number.MAX_SAFE_INTEGER;
  let weakestHpRatioBp = Number.MAX_SAFE_INTEGER;

  for (let idx = 0; idx < members.length; idx += 1) {
    if (idx === activeIndex) {
      continue;
    }
    const member = members[idx];
    if (member === undefined) {
      continue;
    }
    const rank = rarityRank(SPECIES_RARITY_BY_ID.get(member.speciesId));
    const safeMaxHp = Math.max(1, Math.floor(member.maxHp));
    const safeHp = Math.max(0, Math.floor(member.hp));
    const hpRatioBp = Math.floor((safeHp * 10000) / safeMaxHp);
    const isLower =
      weakestIdx === -1 ||
      rank < weakestRank ||
      (rank === weakestRank && hpRatioBp < weakestHpRatioBp) ||
      (rank === weakestRank && hpRatioBp === weakestHpRatioBp && idx > weakestIdx);
    if (isLower) {
      weakestIdx = idx;
      weakestRank = rank;
      weakestHpRatioBp = hpRatioBp;
    }
  }
  return weakestIdx;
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

  public resolveSelectedTargetIndex(battle: BattleState | null): number {
    if (battle === null || battle.enemies.length === 0) {
      this.selectedTargetIndex = 0;
      return 0;
    }
    const current = battle.enemies[this.selectedTargetIndex];
    if (current !== undefined && current.hp > 0) {
      return this.selectedTargetIndex;
    }
    const livingFrontIdx = battle.enemies.findIndex((e) => e.hp > 0 && e.row === 'front');
    const firstLivingIdx = battle.enemies.findIndex((e) => e.hp > 0);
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
  if (unit === undefined) {
    return 0;
  }
  if (statusId === 'weakness') {
    return unit.weakness;
  }
  let total = 0;
  for (const st of unit.statuses) {
    if (st.id === statusId) {
      total += st.stacks;
    }
  }
  return total;
}

function isSkillCastable(
  state: RunState,
  slot: ActiveSkillSlot,
  selectedTargetIndex: number,
  hasManualTarget: boolean,
): boolean {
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
  return !preview.lastEvents.some((ev) => ev.type === 'action_ignored');
}

function chooseBestBenchMember(
  members: readonly CreatureInstance[],
  activeIndex: number,
  targetElement: Element | undefined,
): number {
  let bestIdx = -1;
  let bestScore = -Infinity;
  for (let i = 0; i < members.length; i += 1) {
    if (i === activeIndex) {
      continue;
    }
    const m = members[i];
    if (m === undefined || m.hp <= 0) {
      continue;
    }
    const hpRatio = m.hp / Math.max(1, m.maxHp);
    let matchupScore = 0;
    if (targetElement !== undefined) {
      const rel = getWuXingMatchup(m.element, targetElement);
      matchupScore = rel === 'advantage' ? 45 : rel === 'disadvantage' ? -30 : 0;
    }
    const score = hpRatio * 100 + matchupScore + (m.shield > 0 ? 10 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

export function decideBattleAction(state: RunState, mirror: BattleUiMirror): BotActionPlan {
  const battle = state.battle;
  if (battle === null) {
    throw new Error('decideBattleAction called without active battle');
  }
  const selectedTargetIndex = mirror.resolveSelectedTargetIndex(battle);
  const target = battle.enemies[selectedTargetIndex];
  const active = state.party.members[state.party.activeIndex];

  // 1. Active member fainted -> must switch to best living bench ally.
  if (active === undefined || active.hp <= 0) {
    const switchIdx = chooseBestBenchMember(
      state.party.members,
      state.party.activeIndex,
      target?.element,
    );
    const chosen = switchIdx >= 0 ? switchIdx : 0;
    mirror.lastActionWasSwitch = true;
    return {
      keys: [`Digit${chosen + 1}`],
      simInput: { type: 'switch_active', memberIndex: chosen },
      reason: `switch_fainted_to_slot_${chosen + 1}`,
    };
  }

  // 2. Pact evaluation (aligned 1:1 with ExploreScene.requestAttemptPact).
  const targetIsDefaultPact = target !== undefined && target.hp > 0 && target.uid === battle.pactTargetUid;
  const alreadyPacted =
    target !== undefined && (state.codex.entries[target.speciesId]?.pactedCount ?? 0) > 0;
  if (
    target !== undefined &&
    target.hp > 0 &&
    targetIsDefaultPact &&
    !alreadyPacted &&
    battle.pactFactors.conditionMet &&
    battle.pactFactors.chanceBp >= 4500 &&
    battle.pactAttempts < battle.maxPactAttempts
  ) {
    const opensModal = shouldOpenPactReplaceModal({
      phase: state.phase,
      partySize: state.party.members.length,
      partyMaxSize: state.party.maxSize,
      hasLivingActiveMember: active.hp > 0,
      hasLivingEnemy: true,
      pactConditionMet: battle.pactFactors.conditionMet,
      pactAttempts: battle.pactAttempts,
      maxPactAttempts: battle.maxPactAttempts,
    });
    mirror.lastActionWasSwitch = false;
    if (opensModal) {
      const replaceSlotIndex = resolveRecommendedPactReplaceSlot(
        state.party.members,
        state.party.activeIndex,
      );
      return {
        keys: ['KeyP', 'Enter'],
        expectsPactReplaceModal: true,
        simInput: {
          type: 'attempt_pact',
          targetIndex: selectedTargetIndex,
          replaceSlotIndex,
        },
        reason: `pact_replace_slot_${replaceSlotIndex + 1}_chance_${Math.round(battle.pactFactors.chanceBp / 100)}pct`,
      };
    }
    return {
      keys: ['KeyP'],
      expectsPactReplaceModal: false,
      simInput: {
        type: 'attempt_pact',
        targetIndex: selectedTargetIndex,
      },
      reason: `pact_direct_chance_${Math.round(battle.pactFactors.chanceBp / 100)}pct`,
    };
  }

  // 3. Tactical switch if active HP is low and a healthier/advantaged bench ally is available.
  const activeHpRatio = active.hp / Math.max(1, active.maxHp);
  if (!mirror.lastActionWasSwitch && activeHpRatio <= 0.32 && target !== undefined) {
    const benchIdx = chooseBestBenchMember(
      state.party.members,
      state.party.activeIndex,
      target.element,
    );
    const bench = benchIdx >= 0 ? state.party.members[benchIdx] : undefined;
    if (bench !== undefined) {
      const benchHpRatio = bench.hp / Math.max(1, bench.maxHp);
      const benchRel = getWuXingMatchup(bench.element, target.element);
      const activeRel = getWuXingMatchup(active.element, target.element);
      const clearlyBetter =
        benchHpRatio >= 0.55 &&
        (benchRel === 'advantage' ||
          (benchRel !== 'disadvantage' && benchHpRatio >= activeHpRatio + 0.3) ||
          (activeRel === 'disadvantage' && benchRel !== 'disadvantage'));
      if (clearlyBetter) {
        mirror.lastActionWasSwitch = true;
        return {
          keys: [`Digit${benchIdx + 1}`],
          simInput: { type: 'switch_active', memberIndex: benchIdx },
          reason: `switch_low_hp_to_slot_${benchIdx + 1}`,
        };
      }
    }
  }

  // 4. Pick best legal active skill (KeyJ / KeyK / KeyL).
  const activeSlots = getActiveSkillSlots(active);
  const backLiving = battle.enemies.find((e) => e.hp > 0 && e.row === 'back');
  const livingCount = battle.enemies.filter((e) => e.hp > 0).length;

  let bestSlot: ActiveSkillSlot | null = null;
  let bestScore = -Infinity;

  for (const slot of activeSlots) {
    if (!isSkillCastable(state, slot, selectedTargetIndex, mirror.hasManualTargetSelection)) {
      continue;
    }
    const def = slot.def;
    const effTarget =
      !mirror.hasManualTargetSelection && slot.rowTarget === 'back' && backLiving !== undefined
        ? backLiving
        : target;

    let score = def?.basePower ?? def?.power ?? 100;
    const skillElement = def?.element ?? active.element;

    if (effTarget !== undefined) {
      const rel = getWuXingMatchup(skillElement, effTarget.element);
      if (rel === 'advantage') {
        score += 85;
      } else if (rel === 'disadvantage') {
        score -= 55;
      }

      const hasStrip =
        def?.effect === 'strip_shield' ||
        def?.effects?.some((e) => e.kind === 'strip_shield') === true;
      if (effTarget.shield > 0 && hasStrip) {
        score += 95;
      }

      // Advance unmet pact condition on unpacted targets.
      if (!alreadyPacted && targetIsDefaultPact && !battle.pactFactors.conditionMet) {
        const cond = battle.pactFactors.bondCondition;
        if (cond?.kind === 'min_weakness') {
          const appliesWeakness =
            def?.effect === 'apply_weakness' ||
            (def?.weaknessStacks ?? 0) > 0 ||
            def?.effects?.some((e) => e.kind === 'apply_status' && e.statusId === 'weakness') === true;
          if (appliesWeakness) {
            score += 65;
          }
        } else if (cond?.kind === 'shield_broken' && effTarget.shield > 0) {
          if (hasStrip) {
            score += 60;
          }
        } else if (cond?.kind === 'advantage_hits' && rel === 'advantage') {
          score += 75;
        }
      }

      // Multi-target / effect bonuses
      if (def?.target === 'enemy_all' && livingCount >= 2) {
        score += 45;
      }
      if (def?.effects !== undefined) {
        for (const eff of def.effects) {
          if (eff.kind === 'damage') {
            score += Math.floor((eff.power * Math.max(1, eff.hits ?? 1)) * 0.45);
          } else if (eff.kind === 'detonate_status') {
            const holder = eff.from === 'self' ? active : effTarget;
            const stacks = getStatusStacks(holder, eff.statusId);
            score += stacks > 0 ? stacks * 40 : -35;
          } else if (eff.kind === 'heal' || eff.kind === 'shield') {
            score += activeHpRatio < 0.55 ? 55 : 10;
          } else if (eff.kind === 'apply_status' && eff.target === 'target') {
            score += 20;
          }
        }
      }
    }

    if (def?.effect === 'heal' || def?.effect === 'shield') {
      score += activeHpRatio < 0.5 ? 60 : -10;
    }

    // Slight preference to avoid paying HP cost when already low HP
    if (def?.cost.type === 'hp_pct' && activeHpRatio < 0.45) {
      score -= 45;
    }

    if (score > bestScore) {
      bestScore = score;
      bestSlot = slot;
    }
  }

  if (bestSlot === null) {
    const benchIdx = chooseBestBenchMember(
      state.party.members,
      state.party.activeIndex,
      target?.element,
    );
    if (benchIdx >= 0) {
      const switchPreview = step(state, { type: 'switch_active', memberIndex: benchIdx }, CONTENT_PACK);
      if (!switchPreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        mirror.lastActionWasSwitch = true;
        return {
          keys: [`Digit${benchIdx + 1}`],
          simInput: { type: 'switch_active', memberIndex: benchIdx },
          reason: `switch_no_castable_skill_to_slot_${benchIdx + 1}`,
        };
      }
    }
    if (!battle.isBoss) {
      const fleePreview = step(state, { type: 'flee' }, CONTENT_PACK);
      if (!fleePreview.lastEvents.some((ev) => ev.type === 'action_ignored')) {
        mirror.lastActionWasSwitch = false;
        return {
          keys: ['KeyF'],
          simInput: { type: 'flee' },
          reason: 'flee_no_castable_skill',
        };
      }
    }
    const fallbackSlot = activeSlots[0];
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
    keys: [chosenSlot.keyCode],
    simInput: {
      type: 'use_skill',
      skillIndex: chosenSlot.skillIndex,
      ...(targetIndex !== undefined ? { targetIndex } : {}),
    },
    reason: `cast_${chosenSlot.skillId}_via_${chosenSlot.keyCode}`,
  };
}

function isWalkable(floor: DungeonFloor, x: number, y: number): boolean {
  if (x < 0 || y < 0 || x >= floor.width || y >= floor.height) {
    return false;
  }
  return floor.tiles[y * floor.width + x] !== 'wall';
}

function pointKey(p: Point): string {
  return `${p.x},${p.y}`;
}

export function bfsPath(
  floor: DungeonFloor,
  from: Point,
  targets: ReadonlySet<string>,
  avoidEncounters: boolean,
): readonly Direction[] | null {
  if (targets.size === 0) {
    return null;
  }
  const startKey = pointKey(from);
  if (targets.has(startKey)) {
    return [];
  }

  const blocked = new Set<string>();
  if (avoidEncounters) {
    for (const enc of floor.encounters) {
      if (!enc.resolved) {
        const key = pointKey(enc.pos);
        if (!targets.has(key)) {
          blocked.add(key);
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
      if (visited.has(nKey) || blocked.has(nKey)) {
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

function chooseBestShrineOptionIndex(relicIds: readonly string[]): number {
  if (relicIds.length === 0) {
    return -1;
  }
  let bestIdx = 0;
  let bestScore = -Infinity;
  for (let i = 0; i < relicIds.length; i += 1) {
    const id = relicIds[i];
    const def = id !== undefined ? RELIC_BY_ID.get(id) : undefined;
    let score = 50;
    if (def !== undefined) {
      if (def.category === 'combat') score += 25;
      if (def.category === 'pact') score += 15;
      if (def.category === 'dungeon') score += 10;
      if (def.rarity === 'rare') score += 15;
      else if (def.rarity === 'uncommon') score += 8;
      if (def.downside?.op.op === 'drain_hp_bp') score -= 20;
    }
    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }
  return bestIdx;
}

function getPartyHealthSummary(state: RunState): {
  readonly avgHpRatio: number;
  readonly faintedCount: number;
  readonly activeHpRatio: number;
  readonly healthiestSlotIndex: number;
} {
  let sumRatio = 0;
  let faintedCount = 0;
  let healthiestSlotIndex = state.party.activeIndex;
  let bestRatio = -1;
  for (let i = 0; i < state.party.members.length; i += 1) {
    const m = state.party.members[i]!;
    const ratio = m.hp <= 0 ? 0 : m.hp / Math.max(1, m.maxHp);
    sumRatio += ratio;
    if (m.hp <= 0) {
      faintedCount += 1;
    }
    if (m.hp > 0 && ratio > bestRatio) {
      bestRatio = ratio;
      healthiestSlotIndex = i;
    }
  }
  const active = state.party.members[state.party.activeIndex];
  const activeHpRatio =
    active !== undefined && active.hp > 0 ? active.hp / Math.max(1, active.maxHp) : 0;
  return {
    avgHpRatio: state.party.members.length > 0 ? sumRatio / state.party.members.length : 0,
    faintedCount,
    activeHpRatio,
    healthiestSlotIndex,
  };
}

export function decideExploreAction(
  state: RunState,
  options: {
    readonly stepsOnFloor: number;
    readonly battlesOnFloor: number;
    readonly avoidEncounters?: boolean;
  },
): BotActionPlan {
  // 1. Pending shrine relic modal
  if (state.pendingShrineOffer != null) {
    const bestIdx = chooseBestShrineOptionIndex(state.pendingShrineOffer.relicIds);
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
      reason: `shrine_pick_${state.pendingShrineOffer.relicIds[bestIdx] ?? bestIdx}`,
    };
  }

  // 2. Pending sanctuary rest modal
  if (state.pendingSanctuaryId != null) {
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
  const pos = dungeon.playerPos;
  const health = getPartyHealthSummary(state);

  // 3. Swap explore lead if active is fainted or critically hurt and bench is healthy.
  if (
    health.healthiestSlotIndex !== state.party.activeIndex &&
    (health.activeHpRatio <= 0.35 || state.party.members[state.party.activeIndex]?.hp === 0)
  ) {
    const healthiest = state.party.members[health.healthiestSlotIndex];
    if (healthiest !== undefined && healthiest.hp > 0 && healthiest.hp / Math.max(1, healthiest.maxHp) >= 0.55) {
      return {
        keys: [`Digit${health.healthiestSlotIndex + 1}`],
        simInput: { type: 'switch_active', memberIndex: health.healthiestSlotIndex },
        reason: `explore_lead_swap_slot_${health.healthiestSlotIndex + 1}`,
      };
    }
  }

  const unresolvedEncounters = dungeon.encounters.filter((e) => !e.resolved);
  const needFloor1Battle =
    state.floor === 1 &&
    options.battlesOnFloor === 0 &&
    unresolvedEncounters.length > 0 &&
    options.stepsOnFloor < 100;

  // 4. Descend immediately if standing on unlocked stairs (and Floor 1 battle goal satisfied).
  const onStairs = pos.x === dungeon.stairsPos.x && pos.y === dungeon.stairsPos.y;
  if (onStairs && dungeon.stairsUnlocked && !needFloor1Battle) {
    return {
      keys: ['Enter'],
      simInput: { type: 'interact' },
      reason: `descend_floor_${state.floor}`,
    };
  }

  const moveStepFromPath = (pathDirs: readonly Direction[], reason: string): BotActionPlan => {
    const dir = pathDirs[0]!;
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
    if (options.avoidEncounters === false) {
      return direct;
    }
    const cautious = bfsPath(dungeon, pos, targets, true);
    if (cautious !== null && cautious.length <= direct.length + 3) {
      return cautious;
    }
    return direct;
  };

  // Anti-stuck safeguard: if too many steps on floor, go directly to boss or stairs without avoidance.
  if (options.stepsOnFloor >= 120) {
    if (dungeon.stairsUnlocked) {
      const stairTargets = new Set([pointKey(dungeon.stairsPos)]);
      const path = bfsPath(dungeon, pos, stairTargets, false);
      if (path !== null && path.length > 0) {
        return moveStepFromPath(path, 'seek_stairs_fallback');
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

  // 5. Sanctuary when hurt or fainted
  const unusedSanctuaries = (dungeon.sanctuaries ?? []).filter((s) => !s.used);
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

  // 6. Unclaimed shrines (high value relics)
  const unclaimedShrines = dungeon.shrines.filter((s) => !s.claimed);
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
    const path = smartPath(shrineTargets);
    if (path !== null && path.length > 0 && path.length <= 28) {
      return moveStepFromPath(path, 'seek_shrine');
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
    const encTargets = new Set(
      (commons.length > 0 ? commons : unresolvedEncounters).map((e) => pointKey(e.pos)),
    );
    const path = bfsPath(dungeon, pos, encTargets, false);
    if (path !== null && path.length > 0) {
      return moveStepFromPath(path, 'seek_floor1_encounter');
    }
  }

  // 9. Optional nearby encounter when party is healthy (enriches battles & pact collection)
  if (
    health.faintedCount === 0 &&
    health.avgHpRatio >= 0.78 &&
    options.battlesOnFloor < 2 &&
    unresolvedEncounters.length > 0
  ) {
    const commons = unresolvedEncounters.filter((e) => e.tier === 'common');
    const encTargets = new Set(commons.map((e) => pointKey(e.pos)));
    const path = bfsPath(dungeon, pos, encTargets, false);
    if (path !== null && path.length > 0 && path.length <= 7) {
      return moveStepFromPath(path, 'seek_nearby_encounter');
    }
  }

  // 10. Path to unlocked stairs
  const stairTargets = new Set([pointKey(dungeon.stairsPos)]);
  const stairPath = smartPath(stairTargets);
  if (stairPath !== null && stairPath.length > 0) {
    return moveStepFromPath(stairPath, 'seek_stairs');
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
        next.pendingSanctuaryId != null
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
      for (let k = 0; k < 6; k += 1) {
        const res = simulateCleanMoves(cur, [dir]);
        if (!res.ok) {
          break;
        }
        cur = res.state;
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

      if (approachMoves.length >= 2) {
        singleStepMoves = approachMoves.slice(-2);
        approachMoves = approachMoves.slice(0, -2);
      } else if (approachMoves.length === 1) {
        singleStepMoves = approachMoves;
        approachMoves = [];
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
        (singleStepMoves.length >= 1 ? 30 : 0) -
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
  options?: { readonly checkCoords?: boolean; readonly checkBindingChance?: boolean; readonly context?: string },
): readonly string[] {
  const prefix = options?.context ? `[${options.context}] ` : '';
  const errors: string[] = [];

  if (dom.floor !== shadow.floor || dom.maxFloors !== shadow.maxFloors) {
    errors.push(
      `${prefix}floor mismatch: DOM="${dom.floorBadgeText}" (${String(dom.floor)}/${String(dom.maxFloors)}) vs shadow=${shadow.floor}/${shadow.maxFloors}`,
    );
  }

  if (dom.stepCount !== shadow.stats.stepsTaken) {
    errors.push(
      `${prefix}step count mismatch: DOM=${String(dom.stepCount)} vs shadow=${shadow.stats.stepsTaken}`,
    );
  }

  if (dom.relicCount !== shadow.relics.length) {
    errors.push(
      `${prefix}relic count mismatch: DOM=${String(dom.relicCount)} vs shadow=${shadow.relics.length}`,
    );
  }

  if (dom.codexPactedCount !== shadow.codex.pactedSpeciesCount) {
    errors.push(
      `${prefix}codex pacted count mismatch: DOM=${String(dom.codexPactedCount)} vs shadow=${shadow.codex.pactedSpeciesCount}`,
    );
  }

  // Party slots: species name (against CONTENT_PACK.species), HP & active index
  for (let i = 0; i < shadow.party.members.length; i += 1) {
    const member = shadow.party.members[i]!;
    const domSlot = dom.partySlots[i];
    if (domSlot === undefined || domSlot.empty) {
      errors.push(`${prefix}party slot ${i} missing/empty in DOM (shadow species=${member.speciesId})`);
      continue;
    }
    const expectedName = SPECIES_NAME_BY_ID.get(member.speciesId);
    if (expectedName !== undefined && domSlot.name !== expectedName) {
      errors.push(
        `${prefix}party slot ${i} name mismatch: DOM="${domSlot.name}" vs shadow="${expectedName}" (${member.speciesId})`,
      );
    }
    if (domSlot.hp !== member.hp || domSlot.maxHp !== member.maxHp) {
      errors.push(
        `${prefix}party slot ${i} HP mismatch: DOM=${String(domSlot.hp)}/${String(domSlot.maxHp)} ("${domSlot.hpText}") vs shadow=${member.hp}/${member.maxHp}`,
      );
    }
    const expectedActive = i === shadow.party.activeIndex;
    if (domSlot.active !== expectedActive) {
      errors.push(
        `${prefix}party slot ${i} active flag mismatch: DOM=${String(domSlot.active)} vs shadow=${String(expectedActive)}`,
      );
    }
  }
  for (let i = shadow.party.members.length; i < dom.partySlots.length; i += 1) {
    const extraSlot = dom.partySlots[i];
    if (extraSlot !== undefined && !extraSlot.empty) {
      errors.push(`${prefix}party slot ${i} expected empty in DOM, got "${extraSlot.name}"`);
    }
  }

  if (shadow.phase === 'victory' || shadow.phase === 'gameover') {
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
    const hasLivingEnemy =
      shadow.battle !== null && shadow.battle.enemies.some((e) => e.hp > 0);
    if (dom.bindingBarVisible && hasLivingEnemy) {
      if (dom.bindingChancePct === null) {
        errors.push(`${prefix}expected non-null .nc-binding-chance-value during battle with living enemy`);
      } else if (options?.checkBindingChance && shadow.battle !== null) {
        const expectedPct = Math.round(shadow.battle.pactFactors.chanceBp / 100);
        if (dom.bindingChancePct !== expectedPct) {
          errors.push(
            `${prefix}binding chance mismatch: DOM=${String(dom.bindingChancePct)}% vs shadow=${expectedPct}%`,
          );
        }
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
    const expectShrine = shadow.pendingShrineOffer != null;
    if (dom.shrineOpen !== expectShrine) {
      errors.push(`${prefix}shrine modal mismatch: DOM=${String(dom.shrineOpen)} vs shadow=${String(expectShrine)}`);
    }
    const expectSanctuary = shadow.pendingSanctuaryId != null;
    if (dom.sanctuaryOpen !== expectSanctuary) {
      errors.push(
        `${prefix}sanctuary modal mismatch: DOM=${String(dom.sanctuaryOpen)} vs shadow=${String(expectSanctuary)}`,
      );
    }
    if (dom.pactReplaceOpen) {
      errors.push(`${prefix}unexpected pactReplaceModal open during explore`);
    }
    if (dom.bindingBarVisible) {
      errors.push(`${prefix}unexpected .nc-binding-bar visible during explore`);
    }
    if (dom.minimapHidden) {
      errors.push(`${prefix}expected .nc-minimap-panel visible during explore`);
    } else if (options?.checkCoords !== false) {
      if (
        dom.playerX !== shadow.dungeon.playerPos.x ||
        dom.playerY !== shadow.dungeon.playerPos.y
      ) {
        errors.push(
          `${prefix}player coord mismatch: DOM=(${String(dom.playerX)},${String(dom.playerY)}) vs shadow=(${shadow.dungeon.playerPos.x},${shadow.dungeon.playerPos.y})`,
        );
      }
    }
  }

  return errors;
}
