import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadMetaSave,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

class MemoryStorage implements StorageLike {
  public readonly store = new Map<string, string>();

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

function startRealBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK, maxFloors: 5 });
  for (let steps = 0; steps < 100 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeLiveIntentBattle(
  base: RunState,
  opts: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
  },
): RunState {
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    1,
    CONTENT_PACK,
    {},
    livingPartyCount,
    opts.members,
  );
  return {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: opts.members,
    },
    battle: {
      ...base.battle!,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents,
      skillCooldowns: {},
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

function writeHashValidRun(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1795920000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

// =============================================================================
// R14 Bug #1 (P1): computeUnitSwitchForecast Dynamic KO & Chain Auto-Promotion
// =============================================================================

describe('R14 Bug #1 (P1): computeUnitSwitchForecast dynamic KO & chain auto-promotion parity with live step()', () => {
  it('Repro A: faster AoE KOs active [0] AND bench [1] -> bench [2] auto-promotes and takes follow-up front strike matching step() bit-for-bit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // All allies use passive-free uni_stone_step and neutral 'earth' element so step() isolates exact combat math.
    // Slot 0 (active, slow SPD 6, HP 10): dies to Enemy 1 AoE (ember_signal).
    // Slot 1 (bench A, HP 5): ALSO dies to Enemy 1 60% back-row AoE!
    // Slot 2 (bench B, HP 80 in probe): survives Enemy 1 60% back-row AoE, auto-promotes to front,
    // and then takes Enemy 2's front strike (uni_stone_step)!
    const baseMembers: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 10,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 6,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'earth',
        row: 'back',
        hp: 5,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];

    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_aoe_fast',
        speciesId: 'ember_candle',
        element: 'fire',
        clan: 'ember',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 22,
        charge: 1,
        weakness: 0,
        skillIds: ['ember_signal'], // AoE fire damage 11
        statuses: [],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_front_followup',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 14, // strictly faster than active SPD 6 -> fires right after AoE KO!
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'], // front single-target earth damage 12
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: baseMembers,
      enemies,
    });
    expect(probeState.battle!.enemyIntents[0]?.targetRow).toBe('all');
    expect(probeState.battle!.enemyIntents[1]?.targetRow).toBe('front');

    // Measure live step() outcome when switching to bench [2]
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterProbe.party.members[0]!.hp).toBe(0);
    expect(afterProbe.party.members[1]!.hp).toBe(0);
    expect(afterProbe.party.activeIndex).toBe(2);
    const actualSlot2Damage = 80 - afterProbe.party.members[2]!.hp;
    // Confirm BOTH AoE back hit AND front follow-up hit landed on slot 2!
    const slot2Hits = afterProbe.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === baseMembers[2]!.uid,
    );
    expect(slot2Hits).toHaveLength(2);
    expect(actualSlot2Damage).toBeGreaterThan(15);

    const probeVm = projectRunStateToViewModel(probeState, { content: CONTENT_PACK });
    const probeFc = probeVm.party[2]?.switchForecast;
    expect(probeFc?.estimatedIncomingDamage).toBe(actualSlot2Damage);
    expect(probeFc?.estimatedNetDamage).toBe(actualSlot2Damage);

    // Drop bench [2] HP to actualSlot2Damage (survives AoE, dies to front follow-up!)
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [baseMembers[0]!, baseMembers[1]!, { ...baseMembers[2]!, hp: actualSlot2Damage }],
      enemies,
    });
    const lethalVm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const lethalFc = lethalVm.party[2]?.switchForecast;
    expect(lethalFc?.estimatedIncomingDamage).toBe(actualSlot2Damage);
    expect(lethalFc?.lethalRisk).toBe(true);
    expect(lethalFc?.badgeLabel).toBe('危·致死');
    expect(lethalFc?.badgeTone).toBe('lethal');
    expect(findForbiddenTerm(lethalFc!.tooltip)).toBeNull();

    // Verify live step() agrees: bench [2] faints -> gameover!
    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterLethal.party.members[2]!.hp).toBe(0);
  });

  it('Repro B: faster back-snipe KOs bench [1] + faster front strike KOs active [0] -> bench [2] auto-promotes and takes EOT pending_echo matching step() bit-for-bit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Slot 0 (active, SPD 6, HP 10): KO'd by Enemy 2 front strike.
    // Slot 1 (bench A, HP 12): KO'd first by Enemy 1 back-snipe (echo_bell, stores pending_echo!).
    // Slot 2 (bench B): auto-promotes when slot 0 dies because slot 1 is ALREADY dead -> eats Enemy 1 EOT pending_echo!
    const baseMembers: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 10,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 6,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'wood',
        row: 'back',
        hp: 12,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 60,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];

    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_back_sniper',
        speciesId: 'echo_eave',
        element: 'metal',
        clan: 'echo',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 24, // acts 1st: KOs wood bench [1] with echo_bell & stores pending_echo!
        charge: 1,
        weakness: 0,
        skillIds: ['echo_bell'],
        statuses: [],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_front_ko',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 18,
        def: 8,
        spd: 18, // acts 2nd: KOs active [0] -> bench [2] auto-promotes!
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: baseMembers,
      enemies,
    });

    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterProbe.party.members[0]!.hp).toBe(0);
    expect(afterProbe.party.members[1]!.hp).toBe(0);
    expect(afterProbe.party.activeIndex).toBe(2);
    const actualEchoDmg = 60 - afterProbe.party.members[2]!.hp;
    expect(actualEchoDmg).toBeGreaterThan(0);
    expect(
      afterProbe.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'echo_discharge' &&
          ev.targetUid === baseMembers[2]!.uid &&
          ev.damage === actualEchoDmg,
      ),
    ).toBe(true);

    // Lethal threshold on bench [2] = actualEchoDmg -> forecast MUST predict exact EOT echo & lethalRisk!
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [baseMembers[0]!, baseMembers[1]!, { ...baseMembers[2]!, hp: actualEchoDmg }],
      enemies,
    });
    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[2]?.switchForecast;
    expect(fc?.estimatedIncomingDamage).toBe(actualEchoDmg);
    expect(fc?.estimatedNetDamage).toBe(actualEchoDmg);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.tooltip).toContain(`余响 ${actualEchoDmg}`);

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterLethal.party.members[2]!.hp).toBe(0);
  });

  it('Repro C: chain auto-promotion 0 -> 1 -> 2 records echo on auto-promoted [1] and predicts exact front follow-up + EOT echo on chain-promoted [2]', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Slot 0 (active, SPD 6, HP 10): KO'd by Enemy 1 (SPD 24, uni_stone_step) -> slot 1 auto-promotes!
    // Slot 1 (bench A, HP 12): hit & KO'd by Enemy 2 (SPD 18, echo_flute -> stores pending_echo!) -> slot 2 chain auto-promotes!
    // Slot 2 (bench B): hit by Enemy 3 (SPD 4, slower than active's skipped SPD 6 slot!) AND eats Enemy 2's EOT pending_echo!
    const baseMembers: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 10,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 6,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'earth',
        row: 'back',
        hp: 12,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];

    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_chain_1',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 24,
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_chain_2_echo',
        speciesId: 'echo_flute',
        element: 'wood',
        clan: 'echo',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 18,
        charge: 1,
        weakness: 0,
        skillIds: ['echo_flute'], // 3-hit wood strike (echoRatioBp: 3500) -> KOs promoted earth slot 1 & stores pending_echo!
        statuses: [],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_chain_3_slow',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 14,
        def: 8,
        spd: 4, // slower than active SPD 6 -> acts in afterSwitchIntents after chain promo 0 -> 1 -> 2!
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: baseMembers,
      enemies,
    });

    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterProbe.party.members[0]!.hp).toBe(0);
    expect(afterProbe.party.members[1]!.hp).toBe(0);
    expect(afterProbe.party.activeIndex).toBe(2);
    const actualSlot2Total = 80 - afterProbe.party.members[2]!.hp;
    const echoEv = afterProbe.lastEvents.find(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.skillId === 'echo_discharge' &&
        ev.targetUid === baseMembers[2]!.uid,
    );
    expect(echoEv).toBeDefined();
    expect(actualSlot2Total).toBeGreaterThan(15);

    const probeVm = projectRunStateToViewModel(probeState, { content: CONTENT_PACK });
    expect(probeVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(actualSlot2Total);
    expect(probeVm.party[2]?.switchForecast?.estimatedNetDamage).toBe(actualSlot2Total);

    // Lethal threshold check: slot 2 HP = actualSlot2Total -> forecast flags 危·致死 matching live step() KO!
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [baseMembers[0]!, baseMembers[1]!, { ...baseMembers[2]!, hp: actualSlot2Total }],
      enemies,
    });
    const lethalVm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    expect(lethalVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(actualSlot2Total);
    expect(lethalVm.party[2]?.switchForecast?.lethalRisk).toBe(true);
    expect(lethalVm.party[2]?.switchForecast?.badgeLabel).toBe('危·致死');

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterLethal.party.members[2]!.hp).toBe(0);
  });

  it('Repro D (RedTeam P1): pre-switch back-snipe KOs bench [1] -> switch_active skipped, zero phantom Enemy 2 / EOT corrode / EOT echo damage', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Active [0] (SPD 8, HP 80), Bench [1] (HP 12, corrode 4 -> 9 EOT if alive), Bench [2] (HP 80).
    // Enemy 1 (SPD 22, echo_bell back-snipe) KOs [1] BEFORE [0]'s switch_active slot and stores pending_echo.
    // Enemy 2 (SPD 4, uni_stone_step front) hits [0] because switch_active to dead [1] is skipped!
    const members: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 8,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'wood',
        row: 'back',
        hp: 12,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [{ id: 'corrode', stacks: 4, duration: 2 }],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];
    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_fast_snipe_ko',
        speciesId: 'echo_eave',
        element: 'metal',
        clan: 'echo',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 22,
        charge: 1,
        weakness: 0,
        skillIds: ['echo_bell'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_slow_front',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 4,
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const state = makeLiveIntentBattle(base, { activeIndex: 0, members, enemies });
    const snipeExpectedDmg = state.battle!.enemyIntents[0]!.estimatedDamage;
    expect(snipeExpectedDmg).toBeGreaterThanOrEqual(12);

    // Live step(): [1] dies strictly to Enemy 1's back-snipe; [0] stays active and takes Enemy 2 + EOT echo!
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.activeIndex).toBe(0);
    expect(after.party.members[1]!.hp).toBe(0);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'foe_slow_front' && ev.targetUid === members[1]!.uid,
      ),
    ).toBe(false);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode' && ev.targetUid === members[1]!.uid,
      ),
    ).toBe(false);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc?.estimatedIncomingDamage).toBe(snipeExpectedDmg);
    expect(fc?.estimatedNetDamage).toBe(snipeExpectedDmg);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.tooltip).not.toContain('侵蚀');
    expect(fc?.tooltip).not.toContain('余响');
  });

  it('Repro E (RedTeam P1): post-switch front KO of bench [1] by Enemy 1 -> auto-promotes [0], zero phantom Enemy 2 / EOT corrode / EOT echo damage', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Active [0] (SPD 16, HP 80) switches to Bench [1] (HP 10, corrode 4) BEFORE both enemies act.
    // Enemy 1 (SPD 12, uni_stone_step front) KOs switched-in [1] -> [0] auto-promotes back to front!
    // Enemy 2 (SPD 6, uni_stone_step front) + Enemy 1 pending_echo hit [0], NOT dead [1]!
    const members: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 16,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'earth',
        row: 'back',
        hp: 10,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [{ id: 'corrode', stacks: 4, duration: 2 }],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];
    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_post_ko_1',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 12,
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_post_ko_2',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 6,
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const state = makeLiveIntentBattle(base, { activeIndex: 0, members, enemies });
    // Compute exact single-hit Enemy 1 damage against corroded [1] (earth, def 8 with 4 corrode!)
    const singleEnemyProbe = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [members[0]!, { ...members[1]!, hp: 80 }, members[2]!],
      enemies: [{ ...enemies[0]!, statuses: [] }],
    });
    const afterProbe = step(singleEnemyProbe, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const foe1DirectEv = afterProbe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'foe_post_ko_1' && ev.targetUid === members[1]!.uid,
    );
    const expectedFoe1Dmg = foe1DirectEv?.type === 'attack_resolved' ? foe1DirectEv.damage : 0;
    expect(expectedFoe1Dmg).toBeGreaterThanOrEqual(10);

    // Live step() on lethal state: [1] faints on Enemy 1 -> [0] auto-promotes and eats Enemy 2 + EOT echo!
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.members[1]!.hp).toBe(0);
    expect(after.party.activeIndex).toBe(0);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'foe_post_ko_2' && ev.targetUid === members[1]!.uid,
      ),
    ).toBe(false);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc?.estimatedIncomingDamage).toBe(expectedFoe1Dmg);
    expect(fc?.estimatedNetDamage).toBe(expectedFoe1Dmg);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.tooltip).not.toContain('侵蚀');
    expect(fc?.tooltip).not.toContain('余响');
  });

  it('Repro F (RedTeam P1): faster AoE dual-KOs active [0] + bench [1] while [2] survives -> [2] promotes, dead [1] gets zero phantom Enemy 2 / EOT damage', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;

    // Active [0] (SPD 6, HP 10) + Bench [1] (HP 6, corrode 4) BOTH die to Enemy 1 AoE!
    // Surviving Bench [2] (HP 80) auto-promotes and eats Enemy 2 front strike + Enemy 1 pending_echo!
    const members: readonly CreatureInstance[] = [
      {
        ...base.party.members[0]!,
        element: 'earth',
        row: 'front',
        hp: 10,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 6,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
      {
        ...base.party.members[1]!,
        element: 'earth',
        row: 'back',
        hp: 6,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [{ id: 'corrode', stacks: 4, duration: 2 }],
      },
      {
        ...base.party.members[2]!,
        element: 'earth',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        def: 8,
        spd: 12,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
      },
    ];
    const enemies: readonly CreatureInstance[] = [
      {
        ...foeTemplate,
        uid: 'foe_aoe_dual_ko',
        speciesId: 'ember_candle',
        element: 'fire',
        clan: 'ember',
        row: 'front',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 22,
        charge: 1,
        weakness: 0,
        skillIds: ['ember_signal'],
        statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
        powerScaleBp: 10000,
      },
      {
        ...foeTemplate,
        uid: 'foe_followup_front',
        speciesId: 'seal_stele',
        element: 'earth',
        clan: 'seal',
        row: 'back',
        hp: 80,
        maxHp: 80,
        shield: 0,
        atk: 16,
        def: 8,
        spd: 14,
        charge: 1,
        weakness: 0,
        skillIds: ['uni_stone_step'],
        statuses: [],
        powerScaleBp: 10000,
      },
    ];

    const state = makeLiveIntentBattle(base, { activeIndex: 0, members, enemies });
    // Probe exact single-hit back-row AoE damage on corroded [1]
    const probeSurvive = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [members[0]!, { ...members[1]!, hp: 80 }, members[2]!],
      enemies: [{ ...enemies[0]!, statuses: [] }],
    });
    const afterProbe = step(probeSurvive, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const aoeHitOn1 = afterProbe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'foe_aoe_dual_ko' && ev.targetUid === members[1]!.uid,
    );
    const expectedAoeDmgOn1 = aoeHitOn1?.type === 'attack_resolved' ? aoeHitOn1.damage : 0;
    expect(expectedAoeDmgOn1).toBeGreaterThanOrEqual(6);

    // Live step() on lethal state: [0] & [1] die to AoE, [2] auto-promotes and takes Enemy 2 + EOT echo!
    const after = step(state, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(after.party.members[0]!.hp).toBe(0);
    expect(after.party.members[1]!.hp).toBe(0);
    expect(after.party.activeIndex).toBe(2);
    expect(
      after.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.actorUid === 'foe_followup_front' && ev.targetUid === members[1]!.uid,
      ),
    ).toBe(false);

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc?.estimatedIncomingDamage).toBe(expectedAoeDmgOn1);
    expect(fc?.estimatedNetDamage).toBe(expectedAoeDmgOn1);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.tooltip).not.toContain('侵蚀');
    expect(fc?.tooltip).not.toContain('余响');
  });
});

// =============================================================================
// R14 Bug #2 (P1): Battle flee with fainted active ally promotes living bench
// =============================================================================

describe('R14 Bug #2 (P1): battle flee with fainted active ally promotes living bench for loadable explore save', () => {
  it('preserves strict src/sim/index.ts runtime exports', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('auto-promotes first living bench ally on flee from forced-switch state so saveRunState -> loadRunSave round-trips cleanly', () => {
    const battle = startRealBattle(20261128, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    expect(battle.battle?.isBoss).toBe(false);

    // Case 1: active [0] is fainted, bench [1] & [2] alive -> flee promotes [1] to front!
    const forcedFleeState: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const afterFlee1 = step(forcedFleeState, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee1.phase).toBe('explore');
    expect(afterFlee1.battle).toBeNull();
    expect(afterFlee1.party.activeIndex).toBe(1);
    expect(afterFlee1.party.members[0]?.row).toBe('back');
    expect(afterFlee1.party.members[1]?.row).toBe('front');
    expect(afterFlee1.party.members[1]?.hp).toBeGreaterThan(0);
    expect(afterFlee1.party.members[2]?.row).toBe('back');
    expect(afterFlee1.lastEvents).toContainEqual({
      type: 'active_switched',
      fromIndex: 0,
      toIndex: 1,
    });
    expect(afterFlee1.lastEvents.some((ev) => ev.type === 'fled' && ev.succeeded)).toBe(true);
    expect(afterFlee1.lastEvents[afterFlee1.lastEvents.length - 1]).toEqual({
      type: 'phase_changed',
      from: 'battle',
      to: 'explore',
    });

    const storage1 = new MemoryStorage();
    expect(saveRunState(afterFlee1, storage1, () => 1000)).toEqual({ ok: true });
    const loaded1 = loadRunSave(storage1);
    expect(loaded1.status).toBe('ok');
    if (loaded1.status === 'ok') {
      expect(stateHash(loaded1.data.state)).toBe(stateHash(afterFlee1));
      expect(loaded1.data.state.party.activeIndex).toBe(1);
    }

    // Case 2: active [0] AND bench [1] are fainted, only bench [2] alive -> flee promotes [2] to front!
    const onlySlot2AliveState: RunState = {
      ...battle,
      party: {
        ...battle.party,
        activeIndex: 0,
        members: battle.party.members.map((m, idx) => (idx < 2 ? { ...m, hp: 0 } : m)),
      },
    };
    const afterFlee2 = step(onlySlot2AliveState, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee2.phase).toBe('explore');
    expect(afterFlee2.party.activeIndex).toBe(2);
    expect(afterFlee2.party.members[0]?.row).toBe('back');
    expect(afterFlee2.party.members[1]?.row).toBe('back');
    expect(afterFlee2.party.members[2]?.row).toBe('front');
    expect(afterFlee2.lastEvents).toContainEqual({
      type: 'active_switched',
      fromIndex: 0,
      toIndex: 2,
    });

    const storage2 = new MemoryStorage();
    expect(saveRunState(afterFlee2, storage2, () => 2000)).toEqual({ ok: true });
    expect(loadRunSave(storage2).status).toBe('ok');
  });
});

// =============================================================================
// R14 Bug #8 (P2): Save-Validation Hardening Under Valid Recomputed stateHash
// =============================================================================

describe('R14 Bug #8 (P2): save-validation hardening under valid recomputed stateHash + 5-floor acceptance', () => {
  it('rejects meta-save unknown species +10% stat injection and shrunk totalSpeciesCount vectors', () => {
    const storage = new MemoryStorage();
    const baseMetaEnvelope = (codex: Record<string, unknown>) =>
      JSON.stringify({
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 1795920000000,
        codex,
        unlockedRelicIds: [],
        bestFloor: 1,
        runsCompleted: 0,
        runsAttempted: 1,
      });

    // Vector 1: 1 fabricated unknown species with totalSpeciesCount=1 -> +1000 bp (+10% stats)
    storage.setItem(
      META_STORAGE_KEY,
      baseMetaEnvelope({
        entries: {
          injected_boss_x: {
            speciesId: 'injected_boss_x',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 1,
        globalBonusBp: 1000,
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Vector 2: 36 fabricated unknown species matching CONTENT_PACK size -> +1000 bp (+10% stats)
    const fake36Entries: Record<string, unknown> = {};
    for (let i = 0; i < CONTENT_PACK.species.length; i += 1) {
      const id = `forged_species_${i}`;
      fake36Entries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    storage.setItem(
      META_STORAGE_KEY,
      baseMetaEnvelope({
        entries: fake36Entries,
        pactedSpeciesCount: CONTENT_PACK.species.length,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 1000,
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Vector 3: 3 real starters + 50 fake species with inflated totalSpeciesCount=86 -> unearned bonus
    const mixedEntries: Record<string, unknown> = {
      echo_eave: { speciesId: 'echo_eave', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
      corrode_moss: { speciesId: 'corrode_moss', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
      ember_candle: { speciesId: 'ember_candle', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
    };
    for (let i = 0; i < 50; i += 1) {
      const id = `fake_dlc_${i}`;
      mixedEntries[id] = { speciesId: id, seenCount: 1, pactedCount: 1, discoveredAffixes: [] };
    }
    storage.setItem(
      META_STORAGE_KEY,
      baseMetaEnvelope({
        entries: mixedEntries,
        pactedSpeciesCount: 53,
        totalSpeciesCount: 86,
        globalBonusBp: Math.floor((53 * 1000) / 86),
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });

    // Vector 4: 3 real starters with shrunk totalSpeciesCount=3 -> +1000 bp (+10% stats)
    storage.setItem(
      META_STORAGE_KEY,
      baseMetaEnvelope({
        entries: {
          echo_eave: { speciesId: 'echo_eave', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          corrode_moss: { speciesId: 'corrode_moss', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
          ember_candle: { speciesId: 'ember_candle', seenCount: 1, pactedCount: 1, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 3,
        totalSpeciesCount: 3,
        globalBonusBp: 1000,
      }),
    );
    expect(loadMetaSave(storage)).toEqual({ status: 'corrupted', reason: 'invalid_meta_fields' });
  });

  it('rejects tampered hash-valid run saves violating room bounds, playerPos visibility, pact stats, zero-stack statuses, dual front enemies, and forged pactFactors', () => {
    const exploreRun = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const battleRun = startRealBattle(20261128, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);

    const expectCorrupted = (mutated: RunState, label: string): void => {
      const storage = new MemoryStorage();
      writeHashValidRun(storage, mutated);
      const res = loadRunSave(storage);
      expect(res.status, label).toBe('corrupted');
      expect(storage.store.has(RUN_STORAGE_KEY), `${label} should be cleared`).toBe(false);
    };

    // 1. Room bounds overflow (room.x + room.width > dungeon.width and room.y + room.height > dungeon.height)
    expectCorrupted(
      {
        ...exploreRun,
        dungeon: {
          ...exploreRun.dungeon,
          rooms: exploreRun.dungeon.rooms.map((r, i) =>
            i === 0 ? { ...r, width: exploreRun.dungeon.width - r.x + 1 } : r,
          ),
        },
      },
      'room x + width overflows dungeon width',
    );
    expectCorrupted(
      {
        ...exploreRun,
        dungeon: {
          ...exploreRun.dungeon,
          rooms: exploreRun.dungeon.rooms.map((r, i) =>
            i === 0 ? { ...r, height: exploreRun.dungeon.height - r.y + 1 } : r,
          ),
        },
      },
      'room y + height overflows dungeon height',
    );

    // 2. visible[playerPos] === false (and all-false visible fog map)
    const pIdx = exploreRun.dungeon.playerPos.y * exploreRun.dungeon.width + exploreRun.dungeon.playerPos.x;
    const hiddenPlayerVisible = [...exploreRun.dungeon.visible];
    hiddenPlayerVisible[pIdx] = false;
    expectCorrupted(
      {
        ...exploreRun,
        dungeon: { ...exploreRun.dungeon, visible: hiddenPlayerVisible },
      },
      'visible[playerPos] === false',
    );
    expectCorrupted(
      {
        ...exploreRun,
        dungeon: {
          ...exploreRun.dungeon,
          visible: exploreRun.dungeon.visible.map(() => false),
        },
      },
      'all-false visible array',
    );

    // 3. stats.pactsSucceeded > stats.pactsAttempted
    expectCorrupted(
      {
        ...exploreRun,
        stats: { ...exploreRun.stats, pactsAttempted: 1, pactsSucceeded: 2 },
      },
      'pactsSucceeded > pactsAttempted',
    );

    // 4. StatusEffect with stacks === 0 (or stacks > 99 on non-pending_echo)
    expectCorrupted(
      {
        ...battleRun,
        party: {
          ...battleRun.party,
          members: battleRun.party.members.map((m, i) =>
            i === 0 ? { ...m, statuses: [{ id: 'corrode', stacks: 0, duration: 1 }] } : m,
          ),
        },
      },
      'status stacks === 0',
    );
    expectCorrupted(
      {
        ...battleRun,
        party: {
          ...battleRun.party,
          members: battleRun.party.members.map((m, i) =>
            i === 0 ? { ...m, statuses: [{ id: 'corrode', stacks: 150, duration: 1 }] } : m,
          ),
        },
      },
      'status stacks > 99 for corrode',
    );

    // 5. Two living front-row enemies in battle.enemies
    expect(battleRun.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    expectCorrupted(
      {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: battleRun.battle!.enemies.map((e) => ({ ...e, hp: Math.max(1, e.hp), row: 'front' as const })),
        },
      },
      'two living front-row enemies',
    );

    // 6. Forged battle.pactFactors (forged chanceBp: 9500 mismatching breakdown, forged conditionMet: true on unbroken boss)
    expectCorrupted(
      {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          pactFactors: {
            ...battleRun.battle!.pactFactors,
            chanceBp: 9500,
          },
        },
      },
      'forged pactFactors.chanceBp=9500 mismatching breakdown',
    );

    // Reach Floor 3 boss battle and forge conditionMet: true while boss shield is unbroken!
    let floor3 = exploreRun;
    for (let f = 1; f < 3; f += 1) {
      floor3 = step(
        {
          ...floor3,
          dungeon: { ...floor3.dungeon, playerPos: floor3.dungeon.stairsPos, stairsUnlocked: true },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
    }
    const bossEnc = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    let bossBattle: RunState | null = null;
    for (const d of DIRS) {
      const px = bossEnc.pos.x - d.dx;
      const py = bossEnc.pos.y - d.dy;
      if (
        px >= 0 &&
        py >= 0 &&
        px < floor3.dungeon.width &&
        py < floor3.dungeon.height &&
        floor3.dungeon.tiles[py * floor3.dungeon.width + px] !== 'wall'
      ) {
        const entered = step(
          {
            ...floor3,
            dungeon: {
              ...floor3.dungeon,
              playerPos: { x: px, y: py },
              encounters: floor3.dungeon.encounters.map((e) =>
                e.id === bossEnc.id ? e : { ...e, resolved: true },
              ),
            },
          },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (entered.phase === 'battle') {
          bossBattle = entered;
          break;
        }
      }
    }
    expect(bossBattle).not.toBeNull();
    expect(bossBattle!.battle!.pactFactors.conditionMet).toBe(false);
    expectCorrupted(
      {
        ...bossBattle!,
        battle: {
          ...bossBattle!.battle!,
          pactFactors: {
            ...bossBattle!.battle!.pactFactors,
            conditionMet: true,
          },
        },
      },
      'forged pactFactors.conditionMet=true on unbroken boss',
    );
  });

  it('accepts 100% of legitimate Floor 1-5 explore, battle (with duration:0 statuses, pact relics, and pact affixes), and boss saves', () => {
    const storage = new MemoryStorage();
    // Active starter carries affix_spirit_calm (+500 pactBonusBp), plus add relic_vermilion_cord (+1800) & relic_echo_bell (-400)
    let state = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave', affixes: ['affix_spirit_calm'] },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      shrineChoiceMode: true,
      sanctuaryMode: true,
    });
    state = {
      ...state,
      relics: [
        { id: 'relic_vermilion_cord', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_echo_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    };

    for (let floor = 1; floor <= 5; floor += 1) {
      expect(state.floor).toBe(floor);
      expect(saveRunState(state, storage, () => 1000 * floor)).toEqual({ ok: true });
      const loadedExplore = loadRunSave(storage);
      expect(loadedExplore.status, `Floor ${floor} explore save`).toBe('ok');

      // Walk legitimately via step('move') into the floor's target encounter (boss on F3/F5, first unresolved otherwise)
      const enc =
        state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved) ??
        state.dungeon.encounters.find((e) => !e.resolved);
      expect(enc).toBeDefined();
      let walkState: RunState = {
        ...state,
        dungeon: {
          ...state.dungeon,
          encounters: state.dungeon.encounters.map((e) =>
            e.id === enc!.id ? e : { ...e, resolved: true },
          ),
        },
      };
      for (let steps = 0; steps < 160 && walkState.phase === 'explore'; steps += 1) {
        if (walkState.pendingShrineOffer !== undefined && walkState.pendingShrineOffer !== null) {
          walkState = step(walkState, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
          continue;
        }
        if (walkState.pendingSanctuaryId !== undefined) {
          walkState = step(walkState, { type: 'choose_sanctuary', choice: 'leave' }, CONTENT_PACK);
          continue;
        }
        const { width, height, tiles, playerPos } = walkState.dungeon;
        const liveTarget = walkState.dungeon.encounters.find((e) => e.id === enc!.id && !e.resolved);
        if (liveTarget === undefined) break;
        const goalKey = `${liveTarget.pos.x},${liveTarget.pos.y}`;
        const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
        const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
          { x: playerPos.x, y: playerPos.y, firstDir: null },
        ];
        let chosenDir: Direction | null = null;
        while (queue.length > 0 && chosenDir === null) {
          const cur = queue.shift()!;
          for (const d of DIRS) {
            const nx = cur.x + d.dx;
            const ny = cur.y + d.dy;
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const key = `${nx},${ny}`;
            if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
            visited.add(key);
            const firstDir = cur.firstDir ?? d.dir;
            if (key === goalKey) {
              chosenDir = firstDir;
              break;
            }
            queue.push({ x: nx, y: ny, firstDir });
          }
        }
        if (chosenDir === null) break;
        walkState = step(walkState, { type: 'move', dir: chosenDir }, CONTENT_PACK);
      }
      const enteredBattle = walkState.phase === 'battle' ? walkState : null;
      expect(enteredBattle, `Floor ${floor} battle entry`).not.toBeNull();
      expect(saveRunState(enteredBattle!, storage, () => 2000 * floor)).toEqual({ ok: true });
      expect(loadRunSave(storage).status, `Floor ${floor} battle turn 1 save`).toBe('ok');

      // Execute 1 battle skill turn so real in-battle statuses (including duration: 0 statuses!) are populated
      const afterTurn1 = step(enteredBattle!, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      if (afterTurn1.phase === 'battle') {
        expect(saveRunState(afterTurn1, storage, () => 3000 * floor)).toEqual({ ok: true });
        expect(loadRunSave(storage).status, `Floor ${floor} battle turn 2 save (with statuses)`).toBe('ok');
      }

      if (floor < 5) {
        state = step(
          {
            ...state,
            dungeon: { ...state.dungeon, playerPos: state.dungeon.stairsPos, stairsUnlocked: true },
          },
          { type: 'descend' },
          CONTENT_PACK,
        );
      }
    }
  });
});
