import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { resolveBossArchetype } from '../../src/sim/boss/registry';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type EncounterTier,
  type FloorEncounterEnemySlot,
  type FloorEncounterEntry,
  type RunState,
  type SpeciesDef,
} from '../../src/sim/index';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();

  public getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    this.store.set(key, value);
  }

  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function descendToFloor(seed: number, targetFloor: number, maxFloors = 5): RunState {
  let state = createRun(seed, {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors,
  });

  for (let floor = 1; floor < targetFloor; floor += 1) {
    const readyToDescend: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) =>
          e.tier === 'boss' ? { ...e, resolved: true } : e,
        ),
      },
    };
    state = step(readyToDescend, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }

  return state;
}

const MAX_BOSS_SWAP_SEED_SCAN = 300;

function buildCandidateBossSeeds(
  baselineSeeds: readonly number[],
  limit = MAX_BOSS_SWAP_SEED_SCAN,
): readonly number[] {
  const seen = new Set<number>();
  const seeds: number[] = [];
  for (const seed of baselineSeeds) {
    if (seeds.length >= limit) break;
    if (!seen.has(seed)) {
      seen.add(seed);
      seeds.push(seed);
    }
  }
  for (let seed = 1; seeds.length < limit; seed += 1) {
    if (!seen.has(seed)) {
      seen.add(seed);
      seeds.push(seed);
    }
  }
  return seeds;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults } = state.dungeon;
  const blockedApproach = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedApproach.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      next.battle.encounterId === encounter.id
    ) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function findFloorBossEncounterEntry(
  floor: number,
  leadSpeciesId: string,
  content: ContentPack = CONTENT_PACK,
): FloorEncounterEntry | undefined {
  const normalizedLead = leadSpeciesId.trim();
  const activeWithSlots = content.encounters.filter(
    (entry) =>
      entry.floorMin <= floor &&
      floor <= entry.floorMax &&
      entry.speciesId.trim() === normalizedLead &&
      Number.isFinite(entry.weight) &&
      Math.floor(entry.weight) > 0 &&
      entry.enemySlots !== undefined &&
      entry.enemySlots.length > 0,
  );
  const pickForTier = (tier: EncounterTier): FloorEncounterEntry | undefined => {
    const tierEntries = activeWithSlots.filter((entry) => entry.tier === tier);
    return (
      tierEntries.find((entry) => entry.enemySlots?.[0]?.speciesId.trim() === normalizedLead) ??
      tierEntries[0]
    );
  };
  return pickForTier('boss') ?? pickForTier('elite');
}

function expectedScaledMaxHp(
  speciesId: string,
  scaleBp: number,
  content: ContentPack = CONTENT_PACK,
): number {
  const baseHp = content.species.find((sp) => sp.id === speciesId)?.baseStats.maxHp ?? 0;
  return Math.max(20, Math.floor((baseHp * scaleBp + 5000) / 10000));
}

function effectivePowerScaleBp(powerScaleBp: number | undefined): number {
  return powerScaleBp ?? 10000;
}

function expectedScaledShield(
  speciesId: string,
  scaleBp: number,
  extraShield: number,
  content: ContentPack = CONTENT_PACK,
): number {
  const species = content.species.find((sp) => sp.id === speciesId);
  const baseShield = species?.startingShield ?? 0;
  let shield = Math.max(0, Math.floor((baseShield * scaleBp + 5000) / 10000) + extraShield);

  const scalePassiveShield = (power: number, casterScaleBp: number): number =>
    casterScaleBp === 10000
      ? power
      : Math.max(1, Math.floor((power * casterScaleBp + 5000) / 10000));

  for (const skillId of species?.skillIds ?? []) {
    const skill = content.skills.find((sk) => sk.id === skillId);
    if (skill?.trigger !== 'on_enter' || skill.cost.type !== 'none') continue;
    for (const eff of skill.effects ?? []) {
      if (eff.kind === 'shield' && eff.power > 0) {
        shield += scalePassiveShield(eff.power, scaleBp);
      }
    }
  }

  return shield;
}

interface Floor5BossObservation {
  readonly seed: number;
  readonly frontScaleBp: number;
  readonly frontExtraShield: number;
  readonly backScaleBp: number;
  readonly backExtraShield: number;
  readonly leadSpeciesId: string;
  readonly leadPowerScaleBp: number;
  readonly leadMaxHp: number;
  readonly leadShield: number;
  readonly leadEffectiveHp: number;
  readonly partnerSpeciesId: string;
  readonly partnerPowerScaleBp: number;
  readonly partnerMaxHp: number;
  readonly partnerShield: number;
  readonly partnerEffectiveHp: number;
}

function writeHashValidRunSave(storage: StorageLike, tamperedState: RunState): void {
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1796100400000,
    stateHash: stateHash(tamperedState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
}

describe('Regression Guard #3: Floor 3 & Floor 5 Boss lead-slot alignment, scaling & stairs anti-tamper (d854aaf, 9803f47, 52f5214)', () => {
  it('locks stairs until boss resolution and aligns Floor 3 & Floor 5 Boss enemies[0] with announced species, levelScaleBp, and extraShield swap across seeds', () => {
    const baselineSeeds = [42, 101, 20261128] as const;
    const candidateSeeds = buildCandidateBossSeeds(baselineSeeds, MAX_BOSS_SWAP_SEED_SCAN);

    const floor5BossPool = CONTENT_PACK.encounters.filter(
      (entry) =>
        entry.floorMin <= 5 &&
        5 <= entry.floorMax &&
        Number.isFinite(entry.weight) &&
        Math.floor(entry.weight) > 0 &&
        (entry.tier === 'boss' || entry.tier === 'elite'),
    );
    const expectedRegisteredF5Archetypes = new Set<string>();
    let hasUnregisteredMultiSlotF5Boss = false;
    for (const entry of floor5BossPool) {
      const frontId = (entry.enemySlots?.[0]?.speciesId ?? entry.speciesId).trim();
      const spec = resolveBossArchetype(5, entry.encounterId ?? '', frontId);
      if (spec !== undefined) {
        expectedRegisteredF5Archetypes.add(spec.archetypeId);
      } else if ((entry.enemySlots?.length ?? 0) >= 2) {
        hasUnregisteredMultiSlotF5Boss = true;
      }
    }

    const unswappedByPairKey = new Map<string, Floor5BossObservation>();
    const swappedByPairKey = new Map<string, Floor5BossObservation>();
    const observedF5Archetypes = new Set<string>();
    let matchedPair: {
      readonly unswapped: Floor5BossObservation;
      readonly swapped: Floor5BossObservation;
    } | null = null;
    let sawUnswapped = false;
    let sawSwapped = false;
    let visitedSeeds = 0;

    for (let seedIdx = 0; seedIdx < candidateSeeds.length; seedIdx += 1) {
      const allRegisteredF5Observed =
        !hasUnregisteredMultiSlotF5Boss &&
        expectedRegisteredF5Archetypes.size > 0 &&
        Array.from(expectedRegisteredF5Archetypes).every((id) => observedF5Archetypes.has(id));
      if (
        seedIdx >= baselineSeeds.length &&
        sawUnswapped &&
        ((sawSwapped && matchedPair !== null) ||
          (!hasUnregisteredMultiSlotF5Boss && (allRegisteredF5Observed || visitedSeeds >= 20)))
      ) {
        break;
      }
      visitedSeeds += 1;
      const seed = candidateSeeds[seedIdx]!;

      // Floor 1 common enemy effective HP baseline for monotonicity check.
      const floor1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const floor1Common = floor1.dungeon.encounters.find((e) => e.tier === 'common');
      expect(floor1Common, `seed=${seed} Floor 1 common`).toBeDefined();
      const floor1Battle = stepIntoEncounter(floor1, floor1Common!);
      const floor1Lead = floor1Battle.battle?.enemies[0];
      expect(floor1Lead).toBeDefined();
      const floor1EffectiveHp = (floor1Lead?.maxHp ?? 0) + (floor1Lead?.shield ?? 0);

      // Floor 3 Boss floor checks.
      const floor3 = descendToFloor(seed, 3, 5);
      expect(floor3.dungeon.isBossFloor, `seed=${seed} F3 isBossFloor`).toBe(true);
      expect(floor3.dungeon.stairsUnlocked, `seed=${seed} F3 stairs locked`).toBe(false);

      const f3OnStairs: RunState = {
        ...floor3,
        dungeon: { ...floor3.dungeon, playerPos: floor3.dungeon.stairsPos },
      };
      const f3InteractBlocked = step(f3OnStairs, { type: 'interact' }, CONTENT_PACK);
      expect(f3InteractBlocked.floor).toBe(3);
      expect(f3InteractBlocked.phase).toBe('explore');
      expect(
        f3InteractBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);
      const f3DescendBlocked = step(f3OnStairs, { type: 'descend' }, CONTENT_PACK);
      expect(f3DescendBlocked.floor).toBe(3);
      expect(f3DescendBlocked.phase).toBe('explore');
      expect(
        f3DescendBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);

      const f3BossNode = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(f3BossNode, `seed=${seed} F3 boss node`).toBeDefined();
      const f3BossBattle = stepIntoEncounter(floor3, f3BossNode!);
      expect(f3BossBattle.battle?.isBoss).toBe(true);

      const f3BossLead = f3BossBattle.battle?.enemies[0];
      expect(f3BossLead?.speciesId, `seed=${seed} F3 lead species`).toBe(f3BossNode!.speciesId);
      expect(f3BossLead?.row, `seed=${seed} F3 lead row`).toBe('front');
      expect(f3BossLead?.hp, `seed=${seed} F3 lead hp`).toBeGreaterThan(0);
      for (let i = 1; i < (f3BossBattle.battle?.enemies.length ?? 0); i += 1) {
        expect(f3BossBattle.battle?.enemies[i]?.row).toBe('back');
      }
      const f3Appeared = f3BossBattle.lastEvents.find((ev) => ev.type === 'boss_appeared');
      expect(f3Appeared?.type === 'boss_appeared' ? f3Appeared.speciesId : undefined).toBe(
        f3BossNode!.speciesId,
      );
      const f3Entry = findFloorBossEncounterEntry(3, f3BossNode!.speciesId);
      const f3CanonicalFront = f3Entry?.enemySlots?.[0];
      expect(f3CanonicalFront, `seed=${seed} F3 canonical front slot`).toBeDefined();
      expect(effectivePowerScaleBp(f3BossLead?.powerScaleBp), `seed=${seed} F3 lead scaleBp`).toBe(
        f3CanonicalFront!.levelScaleBp,
      );

      // Floor 5 Boss floor checks.
      const floor5 = descendToFloor(seed, 5, 5);
      expect(floor5.dungeon.isBossFloor, `seed=${seed} F5 isBossFloor`).toBe(true);
      expect(floor5.dungeon.stairsUnlocked, `seed=${seed} F5 stairs locked`).toBe(false);

      const f5OnStairs: RunState = {
        ...floor5,
        dungeon: { ...floor5.dungeon, playerPos: floor5.dungeon.stairsPos },
      };
      const f5InteractBlocked = step(f5OnStairs, { type: 'interact' }, CONTENT_PACK);
      expect(f5InteractBlocked.floor).toBe(5);
      expect(f5InteractBlocked.phase).toBe('explore');
      expect(
        f5InteractBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);
      const f5DescendBlocked = step(f5OnStairs, { type: 'descend' }, CONTENT_PACK);
      expect(f5DescendBlocked.floor).toBe(5);
      expect(f5DescendBlocked.phase).toBe('explore');
      expect(
        f5DescendBlocked.lastEvents.some(
          (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
        ),
      ).toBe(true);

      const f5BossNode = floor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
      expect(f5BossNode, `seed=${seed} F5 boss node`).toBeDefined();
      const f5BossBattle = stepIntoEncounter(floor5, f5BossNode!);
      expect(f5BossBattle.battle?.isBoss).toBe(true);

      const f5BossLead = f5BossBattle.battle?.enemies[0];
      expect(f5BossLead, `seed=${seed} F5 lead enemy`).toBeDefined();
      expect(f5BossLead?.speciesId, `seed=${seed} F5 lead species`).toBe(f5BossNode!.speciesId);
      expect(f5BossLead?.row, `seed=${seed} F5 lead row`).toBe('front');
      expect(f5BossLead?.hp, `seed=${seed} F5 lead hp`).toBeGreaterThan(0);
      for (let i = 1; i < (f5BossBattle.battle?.enemies.length ?? 0); i += 1) {
        expect(f5BossBattle.battle?.enemies[i]?.row).toBe('back');
      }
      const f5Appeared = f5BossBattle.lastEvents.find((ev) => ev.type === 'boss_appeared');
      expect(f5Appeared?.type === 'boss_appeared' ? f5Appeared.speciesId : undefined).toBe(
        f5BossNode!.speciesId,
      );

      // ViewModel boss tag must align with enemies[0] (never a weak back-row partner).
      const f5Vm = projectRunStateToViewModel(f5BossBattle, { content: CONTENT_PACK });
      expect(f5Vm.battle?.foes[0]?.isBoss).toBe(true);
      expect(f5Vm.battle?.foes[0]?.speciesId).toBe(f5BossNode!.speciesId);
      if (f5Vm.battle !== null && f5Vm.battle.foes.length > 1) {
        expect(f5Vm.battle.foes[1]?.isBoss).toBe(false);
      }

      // Dynamic lookup against CONTENT_PACK.encounters & CONTENT_PACK.species (no hardcoded balance literals).
      const f5Entry = findFloorBossEncounterEntry(5, f5BossNode!.speciesId);
      expect(f5Entry, `seed=${seed} F5 boss entry for ${f5BossNode!.speciesId}`).toBeDefined();
      const canonicalSlots = f5Entry?.enemySlots;
      expect(
        canonicalSlots !== undefined && canonicalSlots.length >= 2,
        `seed=${seed} F5 boss multi-slot definition`,
      ).toBe(true);
      const frontSlot = canonicalSlots![0]!;
      const leadIdx = canonicalSlots!.findIndex(
        (slot) => slot.speciesId.trim() === f5BossNode!.speciesId,
      );
      expect(leadIdx, `seed=${seed} F5 lead slot index`).toBeGreaterThanOrEqual(0);

      const isSwapped = leadIdx > 0;
      const partnerSlotIdx = isSwapped ? leadIdx : 1;
      const backSlot = canonicalSlots![partnerSlotIdx]!;
      const expectedPartnerSpeciesId = isSwapped
        ? frontSlot.speciesId.trim()
        : backSlot.speciesId.trim();
      const frontScaleBp = frontSlot.levelScaleBp;
      const frontExtraShield = frontSlot.extraShield ?? 0;
      const backScaleBp = backSlot.levelScaleBp;
      const backExtraShield = backSlot.extraShield ?? 0;

      const f5Partner = f5BossBattle.battle?.enemies[1];
      expect(f5Partner, `seed=${seed} F5 boss partner`).toBeDefined();

      // Exact slot-alignment verification (catches d854aaf lead mismatch + 9803f47 scale/extraShield swap bugs).
      const leadScaleBp = effectivePowerScaleBp(f5BossLead!.powerScaleBp);
      const partnerScaleBp = effectivePowerScaleBp(f5Partner!.powerScaleBp);
      const f3LeadScaleBp = effectivePowerScaleBp(f3BossLead?.powerScaleBp);
      const expectedLeadMaxHp = expectedScaledMaxHp(f5BossLead!.speciesId, frontScaleBp);
      const expectedLeadShield = expectedScaledShield(
        f5BossLead!.speciesId,
        frontScaleBp,
        frontExtraShield,
      );
      expect(leadScaleBp, `seed=${seed} F5 lead powerScaleBp`).toBe(frontScaleBp);
      expect(f5BossLead!.maxHp, `seed=${seed} F5 lead maxHp`).toBe(expectedLeadMaxHp);
      expect(f5BossLead!.shield, `seed=${seed} F5 lead shield`).toBe(expectedLeadShield);

      const expectedPartnerMaxHp = expectedScaledMaxHp(expectedPartnerSpeciesId, backScaleBp);
      const expectedPartnerShield = expectedScaledShield(
        expectedPartnerSpeciesId,
        backScaleBp,
        backExtraShield,
      );
      expect(f5Partner!.speciesId, `seed=${seed} F5 partner speciesId`).toBe(
        expectedPartnerSpeciesId,
      );
      expect(partnerScaleBp, `seed=${seed} F5 partner powerScaleBp`).toBe(backScaleBp);
      expect(f5Partner!.maxHp, `seed=${seed} F5 partner maxHp`).toBe(expectedPartnerMaxHp);
      expect(f5Partner!.shield, `seed=${seed} F5 partner shield`).toBe(expectedPartnerShield);

      // Scaling monotonicity: Floor 5 boss carries full front-boss scaling (strictly above Floor 3 boss,
      // strictly above back-row partner, strictly above its own back-slot scaling, and above Floor 1 commons).
      const f5EffectiveHp = f5BossLead!.maxHp + f5BossLead!.shield;
      const f5PartnerEffectiveHp = f5Partner!.maxHp + f5Partner!.shield;
      expect(f5EffectiveHp, `seed=${seed} F5 boss effective HP vs F1 common`).toBeGreaterThan(
        floor1EffectiveHp,
      );
      expect(leadScaleBp, `seed=${seed} F5 boss scale vs F3 boss scale`).toBeGreaterThan(
        f3LeadScaleBp,
      );
      expect(
        f5BossLead!.maxHp,
        `seed=${seed} F5 lead maxHp must strictly exceed same-species F3 boss scale`,
      ).toBeGreaterThan(expectedScaledMaxHp(f5BossLead!.speciesId, f3LeadScaleBp));
      expect(
        leadScaleBp,
        `seed=${seed} F5 lead powerScaleBp above back partner`,
      ).toBeGreaterThan(partnerScaleBp);
      const sameSpeciesBackEffectiveHp =
        expectedScaledMaxHp(f5BossLead!.speciesId, backScaleBp) +
        expectedScaledShield(f5BossLead!.speciesId, backScaleBp, backExtraShield);
      expect(
        f5EffectiveHp,
        `seed=${seed} F5 lead effective HP must strictly exceed same-species back-slot effective HP`,
      ).toBeGreaterThan(sameSpeciesBackEffectiveHp);

      const encounterKey =
        f5Entry!.encounterId ?? canonicalSlots!.map((slot) => slot.speciesId.trim()).join('|');
      const pairKey = `${encounterKey}|${String(partnerSlotIdx)}`;
      const observation: Floor5BossObservation = {
        seed,
        frontScaleBp,
        frontExtraShield,
        backScaleBp,
        backExtraShield,
        leadSpeciesId: f5BossLead!.speciesId,
        leadPowerScaleBp: leadScaleBp,
        leadMaxHp: f5BossLead!.maxHp,
        leadShield: f5BossLead!.shield,
        leadEffectiveHp: f5EffectiveHp,
        partnerSpeciesId: f5Partner!.speciesId,
        partnerPowerScaleBp: partnerScaleBp,
        partnerMaxHp: f5Partner!.maxHp,
        partnerShield: f5Partner!.shield,
        partnerEffectiveHp: f5PartnerEffectiveHp,
      };

      const f5BossArchId = f5BossBattle.battle?.bossState?.archetypeId;
      if (f5BossArchId !== undefined) {
        observedF5Archetypes.add(f5BossArchId);
      }
      if (isSwapped) {
        sawSwapped = true;
        if (!swappedByPairKey.has(pairKey)) {
          swappedByPairKey.set(pairKey, observation);
        }
        const counterpart = unswappedByPairKey.get(pairKey);
        if (counterpart !== undefined && matchedPair === null) {
          matchedPair = { unswapped: counterpart, swapped: observation };
        }
      } else {
        sawUnswapped = true;
        if (!unswappedByPairKey.has(pairKey)) {
          unswappedByPairKey.set(pairKey, observation);
        }
        const counterpart = swappedByPairKey.get(pairKey);
        if (counterpart !== undefined && matchedPair === null) {
          matchedPair = { unswapped: observation, swapped: counterpart };
        }
      }
    }

    // Dynamic cross-seed proof: when unregistered Floor 5 Boss encounters exist, `alignEncounterSlotsToLead`
    // swaps both `levelScaleBp` and `extraShield` whenever a back-slot species is promoted (d854aaf + 9803f47);
    // once 100% of live CONTENT_PACK 5F Boss encounters bind registered multi-phase Boss archetypes
    // (f5_warden_brazier + f5_abyss_fume), every live seed preserves the canonical front Boss lead
    // (while the dedicated synthetic test below keeps full swapped-slot promotion coverage).
    expect(sawUnswapped, 'scanned seeds must include an unswapped Floor 5 boss lead').toBe(true);
    if (!hasUnregisteredMultiSlotF5Boss) {
      expect(
        visitedSeeds,
        'when 100% of live 5F Boss encounters are registered, scan must exit early instead of brute-forcing 300 seeds',
      ).toBeLessThanOrEqual(40);
      expect(sawSwapped).toBe(false);
      expect(observedF5Archetypes.size).toBeGreaterThan(0);

      // Deterministic verification of EVERY registered 5F Boss encounter directly from CONTENT_PACK.encounters
      // so adding low-weight 3rd/4th 5F bosses can NEVER cause an RNG-quota flake while still proving 100% coverage.
      const detBaseF5 = descendToFloor(42, 5, 5);
      const detBaseBossNode = detBaseF5.dungeon.encounters.find(
        (e) => e.tier === 'boss' && !e.resolved,
      )!;
      const detObservedF5Archetypes = new Set<string>();
      for (let idx = 0; idx < floor5BossPool.length; idx += 1) {
        const entry = floor5BossPool[idx]!;
        const frontId = (entry.enemySlots?.[0]?.speciesId ?? entry.speciesId).trim();
        const expectedSpec = resolveBossArchetype(5, entry.encounterId ?? '', frontId);
        if (expectedSpec === undefined) continue;
        const detBossNode: EncounterNode = {
          ...detBaseBossNode,
          id: `det_f5_boss_${expectedSpec.archetypeId}_${idx}`,
          speciesId: frontId,
          tier: 'boss',
          resolved: false,
        };
        const detFloor5: RunState = {
          ...detBaseF5,
          dungeon: {
            ...detBaseF5.dungeon,
            encounters: detBaseF5.dungeon.encounters.map((e) =>
              e.id === detBaseBossNode.id ? detBossNode : e,
            ),
          },
        };
        const singleEntryPack: ContentPack = {
          ...CONTENT_PACK,
          encounters: [entry],
        };
        const detBattle = stepIntoEncounter(detFloor5, detBossNode, singleEntryPack);
        expect(detBattle.battle?.isBoss, `det 5F boss ${expectedSpec.archetypeId} isBoss`).toBe(
          true,
        );
        expect(
          detBattle.battle?.bossState?.archetypeId,
          `det 5F boss ${expectedSpec.archetypeId} archetypeId`,
        ).toBe(expectedSpec.archetypeId);
        expect(
          detBattle.battle?.enemies[0]?.speciesId,
          `det 5F boss ${expectedSpec.archetypeId} canonical lead speciesId`,
        ).toBe(frontId);
        expect(detBattle.battle?.enemies[0]?.row).toBe('front');
        if (detBattle.battle?.bossState?.archetypeId !== undefined) {
          detObservedF5Archetypes.add(detBattle.battle.bossState.archetypeId);
        }
      }
      for (const expectedArchId of expectedRegisteredF5Archetypes) {
        expect(
          detObservedF5Archetypes.has(expectedArchId),
          `expected registered 5F Boss archetype ${expectedArchId} to activate deterministically`,
        ).toBe(true);
      }

      for (const seed of [1, 2, 3, 7, 11, 17, 23, 29, 42, 99]) {
        const f5 = descendToFloor(seed, 5);
        const node = f5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
        const battle = stepIntoEncounter(f5, node);
        expect(
          battle.battle?.bossState,
          `seed=${seed} live 5F Boss must activate registered multi-phase bossState when 0 swapped unregistered seeds exist`,
        ).toBeDefined();
      }
      return;
    }
    expect(
      matchedPair,
      'scanned seeds must yield an unswapped + swapped pair for the same Floor 5 encounter',
    ).not.toBeNull();

    const { unswapped, swapped } = matchedPair!;
    expect(swapped.leadSpeciesId).toBe(unswapped.partnerSpeciesId);
    expect(unswapped.leadSpeciesId).toBe(swapped.partnerSpeciesId);

    const promotedSpeciesId = swapped.leadSpeciesId;
    const expectedPromotedShieldDelta =
      expectedScaledShield(
        promotedSpeciesId,
        swapped.frontScaleBp,
        swapped.frontExtraShield,
      ) -
      expectedScaledShield(
        promotedSpeciesId,
        unswapped.backScaleBp,
        unswapped.backExtraShield,
      );
    expect(
      swapped.leadShield - unswapped.partnerShield,
      `promoted ${promotedSpeciesId} (seed=${swapped.seed} front vs seed=${unswapped.seed} back) exact shield delta`,
    ).toBe(expectedPromotedShieldDelta);
    if (
      swapped.frontExtraShield > unswapped.backExtraShield ||
      (swapped.frontScaleBp > unswapped.backScaleBp && expectedPromotedShieldDelta > 0)
    ) {
      expect(
        swapped.leadShield,
        `promoted ${promotedSpeciesId} front shield must strictly exceed back-row shield`,
      ).toBeGreaterThan(unswapped.partnerShield);
    }
    if (swapped.frontScaleBp > unswapped.backScaleBp) {
      expect(swapped.leadPowerScaleBp).toBeGreaterThan(unswapped.partnerPowerScaleBp);
      expect(swapped.leadMaxHp).toBeGreaterThan(unswapped.partnerMaxHp);
    }
    expect(swapped.leadEffectiveHp).toBeGreaterThan(unswapped.partnerEffectiveHp);

    const demotedSpeciesId = unswapped.leadSpeciesId;
    const expectedDemotedShieldDelta =
      expectedScaledShield(
        demotedSpeciesId,
        unswapped.frontScaleBp,
        unswapped.frontExtraShield,
      ) -
      expectedScaledShield(
        demotedSpeciesId,
        swapped.backScaleBp,
        swapped.backExtraShield,
      );
    expect(
      unswapped.leadShield - swapped.partnerShield,
      `demoted ${demotedSpeciesId} (seed=${unswapped.seed} front vs seed=${swapped.seed} back) exact shield delta`,
    ).toBe(expectedDemotedShieldDelta);
    if (
      unswapped.frontExtraShield > swapped.backExtraShield ||
      (unswapped.frontScaleBp > swapped.backScaleBp && expectedDemotedShieldDelta > 0)
    ) {
      expect(
        unswapped.leadShield,
        `demoted ${demotedSpeciesId} front shield must strictly exceed back-row shield`,
      ).toBeGreaterThan(swapped.partnerShield);
    }
    if (unswapped.frontScaleBp > swapped.backScaleBp) {
      expect(unswapped.leadPowerScaleBp).toBeGreaterThan(swapped.partnerPowerScaleBp);
      expect(unswapped.leadMaxHp).toBeGreaterThan(swapped.partnerMaxHp);
    }
    expect(unswapped.leadEffectiveHp).toBeGreaterThan(swapped.partnerEffectiveHp);
  });

  it('deterministically enforces alignEncounterSlotsToLead boss slot invariants (levelScaleBp, extraShield, row & VM isBoss) independent of CONTENT_PACK F5 pool size', () => {
    const templateSpecies = CONTENT_PACK.species[0];
    const activeSkill = CONTENT_PACK.skills.find((sk) => sk.trigger === 'active');
    expect(templateSpecies, 'CONTENT_PACK must provide at least one species template').toBeDefined();
    expect(activeSkill, 'CONTENT_PACK must provide at least one active skill').toBeDefined();
    if (templateSpecies === undefined || activeSkill === undefined) {
      return;
    }

    // Pure synthetic species with controlled base stats and no passive on_enter ally shield noise.
    const synthFront: SpeciesDef = {
      ...templateSpecies,
      id: 'synth_boss_alpha',
      name: '合成首领甲',
      rarity: 'rare',
      baseStats: { maxHp: 120, atk: 24, def: 12, spd: 14 },
      startingShield: 10,
      skillIds: [activeSkill.id],
    };
    const synthBackOne: SpeciesDef = {
      ...templateSpecies,
      id: 'synth_boss_beta',
      name: '合成护卫乙',
      rarity: 'rare',
      baseStats: { maxHp: 100, atk: 22, def: 10, spd: 13 },
      startingShield: 6,
      skillIds: [activeSkill.id],
    };
    const synthBackTwo: SpeciesDef = {
      ...templateSpecies,
      id: 'synth_boss_gamma',
      name: '合成护卫丙',
      rarity: 'rare',
      baseStats: { maxHp: 80, atk: 20, def: 8, spd: 12 },
      startingShield: 0,
      skillIds: [activeSkill.id],
    };

    const threeSlotTemplate: readonly FloorEncounterEnemySlot[] = [
      { speciesId: synthFront.id, row: 'front', levelScaleBp: 15500, extraShield: 18 },
      { speciesId: synthBackOne.id, row: 'back', levelScaleBp: 11200, extraShield: 4 },
      { speciesId: synthBackTwo.id, row: 'back', levelScaleBp: 10400, extraShield: 0 },
    ];

    const syntheticPackThreeSlot: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species, synthFront, synthBackOne, synthBackTwo],
      encounters: [
        {
          floorMin: 5,
          floorMax: 5,
          speciesId: synthFront.id,
          tier: 'boss',
          weight: 100,
          encounterId: 'synth_f5_trio',
          enemySlots: threeSlotTemplate,
        },
        {
          floorMin: 5,
          floorMax: 5,
          speciesId: synthBackOne.id,
          tier: 'boss',
          weight: 100,
          encounterId: 'synth_f5_trio',
          enemySlots: threeSlotTemplate,
        },
        {
          floorMin: 5,
          floorMax: 5,
          speciesId: synthBackTwo.id,
          tier: 'boss',
          weight: 100,
          encounterId: 'synth_f5_trio',
          enemySlots: threeSlotTemplate,
        },
      ],
    };

    const baseFloor5 = descendToFloor(42, 5, 5);
    const baseBossNode = baseFloor5.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(baseBossNode).toBeDefined();
    if (baseBossNode === undefined) {
      return;
    }

    const triggerSyntheticBoss = (leadSpeciesId: string, pack: ContentPack): RunState => {
      const updatedBoss: EncounterNode = { ...baseBossNode, speciesId: leadSpeciesId };
      const preparedFloor5: RunState = {
        ...baseFloor5,
        dungeon: {
          ...baseFloor5.dungeon,
          encounters: baseFloor5.dungeon.encounters.map((enc) =>
            enc.id === updatedBoss.id ? updatedBoss : enc,
          ),
        },
      };
      return stepIntoEncounter(preparedFloor5, updatedBoss, pack);
    };

    // Case 1: Unswapped lead (slot 0), slot-1 promotion, and slot-2 promotion on a 3-slot boss encounter.
    const unswappedBattle = triggerSyntheticBoss(synthFront.id, syntheticPackThreeSlot);
    const promotedSlot1Battle = triggerSyntheticBoss(synthBackOne.id, syntheticPackThreeSlot);
    const promotedSlot2Battle = triggerSyntheticBoss(synthBackTwo.id, syntheticPackThreeSlot);

    const expectedCases: ReadonlyArray<{
      readonly label: string;
      readonly battle: RunState;
      readonly expectedOrder: ReadonlyArray<{
        readonly speciesId: string;
        readonly row: 'front' | 'back';
        readonly scaleBp: number;
        readonly extraShield: number;
      }>;
    }> = [
      {
        label: 'unswapped slot 0',
        battle: unswappedBattle,
        expectedOrder: [
          { speciesId: synthFront.id, row: 'front', scaleBp: 15500, extraShield: 18 },
          { speciesId: synthBackOne.id, row: 'back', scaleBp: 11200, extraShield: 4 },
          { speciesId: synthBackTwo.id, row: 'back', scaleBp: 10400, extraShield: 0 },
        ],
      },
      {
        label: 'promoted slot 1 <-> demoted slot 0 (slot 2 untouched)',
        battle: promotedSlot1Battle,
        expectedOrder: [
          { speciesId: synthBackOne.id, row: 'front', scaleBp: 15500, extraShield: 18 },
          { speciesId: synthFront.id, row: 'back', scaleBp: 11200, extraShield: 4 },
          { speciesId: synthBackTwo.id, row: 'back', scaleBp: 10400, extraShield: 0 },
        ],
      },
      {
        label: 'promoted slot 2 <-> demoted slot 0 (slot 1 untouched)',
        battle: promotedSlot2Battle,
        expectedOrder: [
          { speciesId: synthBackTwo.id, row: 'front', scaleBp: 15500, extraShield: 18 },
          { speciesId: synthFront.id, row: 'back', scaleBp: 10400, extraShield: 0 },
          { speciesId: synthBackOne.id, row: 'back', scaleBp: 11200, extraShield: 4 },
        ],
      },
    ];

    for (const tc of expectedCases) {
      expect(tc.battle.phase, tc.label).toBe('battle');
      expect(tc.battle.battle?.isBoss, tc.label).toBe(true);
      const enemies = tc.battle.battle?.enemies ?? [];
      expect(enemies, tc.label).toHaveLength(tc.expectedOrder.length);

      const appeared = tc.battle.lastEvents.find((ev) => ev.type === 'boss_appeared');
      expect(appeared?.type === 'boss_appeared' ? appeared.speciesId : undefined, tc.label).toBe(
        tc.expectedOrder[0]!.speciesId,
      );

      const vm = projectRunStateToViewModel(tc.battle, { content: syntheticPackThreeSlot });
      expect(vm.battle?.foes[0]?.isBoss, `${tc.label} vm lead isBoss`).toBe(true);
      expect(vm.battle?.foes[0]?.speciesId, `${tc.label} vm lead species`).toBe(
        tc.expectedOrder[0]!.speciesId,
      );

      for (let i = 0; i < tc.expectedOrder.length; i += 1) {
        const enemy = enemies[i]!;
        const expected = tc.expectedOrder[i]!;
        expect(enemy.speciesId, `${tc.label} slot[${i}] species`).toBe(expected.speciesId);
        expect(enemy.row, `${tc.label} slot[${i}] row`).toBe(expected.row);
        expect(effectivePowerScaleBp(enemy.powerScaleBp), `${tc.label} slot[${i}] scaleBp`).toBe(
          expected.scaleBp,
        );
        expect(enemy.maxHp, `${tc.label} slot[${i}] maxHp`).toBe(
          expectedScaledMaxHp(expected.speciesId, expected.scaleBp, syntheticPackThreeSlot),
        );
        expect(enemy.shield, `${tc.label} slot[${i}] shield`).toBe(
          expectedScaledShield(
            expected.speciesId,
            expected.scaleBp,
            expected.extraShield,
            syntheticPackThreeSlot,
          ),
        );
        if (i > 0) {
          expect(vm.battle?.foes[i]?.isBoss, `${tc.label} vm back[${i}] isBoss`).toBe(false);
        }
      }
    }

    // Cross-orientation monotonicity on the exact same species: promoted front strictly beats back-row stats.
    const betaFront = promotedSlot1Battle.battle!.enemies[0]!;
    const betaBack = unswappedBattle.battle!.enemies[1]!;
    expect(effectivePowerScaleBp(betaFront.powerScaleBp)).toBeGreaterThan(
      effectivePowerScaleBp(betaBack.powerScaleBp),
    );
    expect(betaFront.maxHp).toBeGreaterThan(betaBack.maxHp);
    expect(betaFront.shield).toBeGreaterThan(betaBack.shield);

    const alphaFront = unswappedBattle.battle!.enemies[0]!;
    const alphaBack = promotedSlot1Battle.battle!.enemies[1]!;
    expect(effectivePowerScaleBp(alphaFront.powerScaleBp)).toBeGreaterThan(
      effectivePowerScaleBp(alphaBack.powerScaleBp),
    );
    expect(alphaFront.maxHp).toBeGreaterThan(alphaBack.maxHp);
    expect(alphaFront.shield).toBeGreaterThan(alphaBack.shield);

    // Case 2: Asymmetric undefined extraShield swaps cleanly in BOTH directions (no stale shield bleed).
    const asymFrontHasShield: readonly FloorEncounterEnemySlot[] = [
      { speciesId: synthFront.id, row: 'front', levelScaleBp: 14000, extraShield: 14 },
      { speciesId: synthBackTwo.id, row: 'back', levelScaleBp: 10000 },
    ];
    const packAsymA: ContentPack = {
      ...syntheticPackThreeSlot,
      encounters: [
        {
          floorMin: 5,
          floorMax: 5,
          speciesId: synthBackTwo.id,
          tier: 'boss',
          weight: 100,
          encounterId: 'synth_f5_asym_a',
          enemySlots: asymFrontHasShield,
        },
      ],
    };
    const asymABattle = triggerSyntheticBoss(synthBackTwo.id, packAsymA);
    expect(asymABattle.battle?.enemies[0]?.speciesId).toBe(synthBackTwo.id);
    expect(asymABattle.battle?.enemies[0]?.shield).toBe(
      expectedScaledShield(synthBackTwo.id, 14000, 14, packAsymA),
    );
    expect(asymABattle.battle?.enemies[1]?.speciesId).toBe(synthFront.id);
    expect(asymABattle.battle?.enemies[1]?.shield).toBe(
      expectedScaledShield(synthFront.id, 10000, 0, packAsymA),
    );

    const asymBackHasShield: readonly FloorEncounterEnemySlot[] = [
      { speciesId: synthFront.id, row: 'front', levelScaleBp: 14000 },
      { speciesId: synthBackTwo.id, row: 'back', levelScaleBp: 10000, extraShield: 10 },
    ];
    const packAsymB: ContentPack = {
      ...syntheticPackThreeSlot,
      encounters: [
        {
          floorMin: 5,
          floorMax: 5,
          speciesId: synthBackTwo.id,
          tier: 'boss',
          weight: 100,
          encounterId: 'synth_f5_asym_b',
          enemySlots: asymBackHasShield,
        },
      ],
    };
    const asymBBattle = triggerSyntheticBoss(synthBackTwo.id, packAsymB);
    expect(asymBBattle.battle?.enemies[0]?.speciesId).toBe(synthBackTwo.id);
    expect(asymBBattle.battle?.enemies[0]?.shield).toBe(
      expectedScaledShield(synthBackTwo.id, 14000, 0, packAsymB),
    );
    expect(asymBBattle.battle?.enemies[1]?.speciesId).toBe(synthFront.id);
    expect(asymBBattle.battle?.enemies[1]?.shield).toBe(
      expectedScaledShield(synthFront.id, 10000, 10, packAsymB),
    );
  });

  it('rejects hash-valid tampered boss-floor saves where stairsUnlocked is true while boss encounter remains unresolved', () => {
    for (const targetFloor of [3, 5] as const) {
      const bossFloorState = descendToFloor(42, targetFloor, 5);
      expect(bossFloorState.dungeon.stairsUnlocked).toBe(false);
      expect(
        bossFloorState.dungeon.encounters.some((e) => e.tier === 'boss' && !e.resolved),
      ).toBe(true);

      // Control: untampered boss floor saves and reloads cleanly.
      const cleanStorage = new MemoryStorage();
      expect(saveRunState(bossFloorState, cleanStorage, () => 1796100400000)).toEqual({ ok: true });
      const cleanLoaded = loadRunSave(cleanStorage);
      expect(cleanLoaded.status, `Floor ${targetFloor} untampered load`).toBe('ok');

      // Tamper: unlock stairs while boss is still unresolved, with freshly recomputed valid stateHash.
      const tamperedState: RunState = {
        ...bossFloorState,
        dungeon: {
          ...bossFloorState.dungeon,
          stairsUnlocked: true,
        },
      };
      const tamperedStorage = new MemoryStorage();
      writeHashValidRunSave(tamperedStorage, tamperedState);

      const tamperedLoaded = loadRunSave(tamperedStorage);
      expect(tamperedLoaded, `Floor ${targetFloor} tampered stairsUnlocked`).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
      expect(tamperedStorage.getItem(RUN_STORAGE_KEY)).toBeNull();
    }

    // Also guard the inverse: non-boss Floor 1 tampered to stairsUnlocked: false is rejected.
    const floor1 = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const tamperedFloor1: RunState = {
      ...floor1,
      dungeon: {
        ...floor1.dungeon,
        stairsUnlocked: false,
      },
    };
    const floor1Storage = new MemoryStorage();
    writeHashValidRunSave(floor1Storage, tamperedFloor1);
    expect(loadRunSave(floor1Storage)).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
  });
});
