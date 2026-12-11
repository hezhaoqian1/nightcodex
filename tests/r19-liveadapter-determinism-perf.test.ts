import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type EnemyIntent,
  type Point,
  type RunState,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const DIRECTIONS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'ember_candle' },
  { speciesId: 'corrode_moss' },
] as const;

function findNextStepDirection(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) {
    return null;
  }
  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const total = width * height;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;

  let head = 0;
  let reached = false;
  while (head < queue.length) {
    const curr = queue[head] ?? -1;
    head += 1;
    if (curr === targetIdx) {
      reached = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const m of DIRECTIONS) {
      const nx = cx + m.dx;
      const ny = cy + m.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }
  if (!reached) return null;

  let stepIdx = targetIdx;
  while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
    stepIdx = parent[stepIdx]!;
  }
  const sx = stepIdx % width;
  const sy = Math.floor(stepIdx / width);
  const dx = sx - playerPos.x;
  const dy = sy - playerPos.y;
  return DIRECTIONS.find((m) => m.dx === dx && m.dy === dy)?.dir ?? null;
}

function walkIntoFirstBattle(seed = 20261130): RunState {
  let state = createRun(seed, {
    starterParty: [...DEFAULT_STARTERS],
    content: CONTENT_PACK,
  });
  const targetEnc = state.dungeon.encounters.find((enc) => !enc.resolved);
  if (!targetEnc) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  for (let i = 0; i < 80; i += 1) {
    const dir = findNextStepDirection(state.dungeon, targetEnc.pos);
    if (dir === null) break;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (state.phase === 'battle' && state.battle !== null) {
      return state;
    }
  }
  throw new Error('Failed to enter battle within 80 steps');
}

function attachEnemyIntentsReadSpy(battle: BattleState): {
  readonly spiedBattle: BattleState;
  getReadCount(): number;
  reset(): void;
} {
  const intents = battle.enemyIntents;
  let readCount = 0;
  const spiedBattle = { ...battle };
  Object.defineProperty(spiedBattle, 'enemyIntents', {
    enumerable: true,
    configurable: true,
    get(): readonly EnemyIntent[] {
      readCount += 1;
      return intents;
    },
  });
  return {
    spiedBattle,
    getReadCount: () => readCount,
    reset: () => {
      readCount = 0;
    },
  };
}

/**
 * Builds a deterministic 3-ally (1 active + 2 bench) vs 3-enemy battle with distinct WuXing elements
 * (metal, water, wood), active damaging intents, and EOT corrode/echo pressure so
 * `computeUnitSwitchForecast` runs the full speed-ordered incoming-damage simulation.
 */
function buildTacticalThreeVsThreeBattle(seed = 20261130): {
  readonly state: RunState;
  readonly intentSpy: ReturnType<typeof attachEnemyIntentsReadSpy>;
} {
  const base = walkIntoFirstBattle(seed);
  const baseBattle = base.battle!;
  const foeTemplate = baseBattle.enemies[0]!;
  const activeAlly = base.party.members[0]!;
  const benchFire = base.party.members[1]!;
  const benchWood = base.party.members[2]!;

  const partyMembers: readonly CreatureInstance[] = [
    {
      ...activeAlly,
      element: 'earth',
      row: 'front',
      hp: 85,
      maxHp: 100,
      shield: 6,
      spd: 11,
      statuses: [],
    },
    {
      ...benchFire,
      element: 'fire',
      row: 'back',
      hp: 64,
      maxHp: 90,
      shield: 8,
      def: 10,
      spd: 13,
      statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
    },
    {
      ...benchWood,
      element: 'wood',
      row: 'back',
      hp: 72,
      maxHp: 96,
      shield: 4,
      def: 12,
      spd: 9,
      statuses: [],
    },
  ];

  const metalFoe: CreatureInstance = {
    ...foeTemplate,
    uid: 'foe_r19_metal',
    speciesId: 'echo_bell',
    clan: 'echo',
    element: 'metal',
    row: 'front',
    hp: 88,
    maxHp: 88,
    atk: 19,
    def: 11,
    spd: 14,
    shield: 6,
    skillIds: ['echo_strike'],
    statuses: [{ id: 'pending_echo', stacks: 3, duration: 1 }],
  };

  const waterFoe: CreatureInstance = {
    ...foeTemplate,
    uid: 'foe_r19_water',
    speciesId: 'corrode_brine',
    clan: 'corrode',
    element: 'water',
    row: 'front',
    hp: 82,
    maxHp: 82,
    atk: 18,
    def: 10,
    spd: 10,
    shield: 0,
    skillIds: ['corrode_bite'],
    statuses: [],
  };

  const woodFoe: CreatureInstance = {
    ...foeTemplate,
    uid: 'foe_r19_wood',
    speciesId: 'seal_slip',
    clan: 'seal',
    element: 'wood',
    row: 'back',
    hp: 76,
    maxHp: 76,
    atk: 17,
    def: 9,
    spd: 12,
    shield: 4,
    skillIds: ['seal_brand'],
    statuses: [],
  };

  const intents: readonly EnemyIntent[] = [
    {
      actorUid: metalFoe.uid,
      skillId: 'echo_strike',
      targetSide: 'player',
      targetRow: 'front',
      estimatedDamage: 18,
    },
    {
      actorUid: waterFoe.uid,
      skillId: 'corrode_bite',
      targetSide: 'player',
      targetRow: 'front',
      estimatedDamage: 16,
    },
    {
      actorUid: woodFoe.uid,
      skillId: 'seal_brand',
      targetSide: 'player',
      targetRow: 'front',
      estimatedDamage: 14,
    },
  ];

  const rawBattle: BattleState = {
    ...baseBattle,
    enemies: [metalFoe, waterFoe, woodFoe],
    enemyIntents: intents,
    pactTargetUid: metalFoe.uid,
    awaitingAction: 'player',
  };

  const intentSpy = attachEnemyIntentsReadSpy(rawBattle);
  const state: RunState = {
    ...base,
    party: {
      ...base.party,
      activeIndex: 0,
      members: partyMembers,
    },
    battle: intentSpy.spiedBattle,
  };

  return { state, intentSpy };
}

describe('R19 Finding 5 [P1]: deterministic projectCodex sorting tie-break on speciesId', () => {
  it('produces identical codex.entries order, codex.nextTarget, and settlement.nextTargetHint when stateHash matches under opposite codex.entries key insertion orders', () => {
    const base = createRun(20261130, {
      starterParty: [{ speciesId: 'starter_echo' }],
    });
    const starterEntry = {
      speciesId: 'starter_echo',
      seenCount: 1,
      pactedCount: 1,
      discoveredAffixes: [],
    };
    const wildAlpha = {
      speciesId: 'wild_alpha',
      seenCount: 2,
      pactedCount: 0,
      discoveredAffixes: [],
    };
    const wildZeta = {
      speciesId: 'wild_zeta',
      seenCount: 2,
      pactedCount: 0,
      discoveredAffixes: [],
    };
    const wildUpper = {
      speciesId: 'Wild_Alpha',
      seenCount: 2,
      pactedCount: 0,
      discoveredAffixes: [],
    };

    const stateZetaFirst: RunState = {
      ...base,
      phase: 'gameover',
      codex: {
        entries: {
          starter_echo: starterEntry,
          wild_zeta: wildZeta,
          wild_alpha: wildAlpha,
          Wild_Alpha: wildUpper,
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 4,
        globalBonusBp: 250,
      },
    };

    const stateAlphaFirst: RunState = {
      ...base,
      phase: 'gameover',
      codex: {
        entries: {
          Wild_Alpha: wildUpper,
          wild_alpha: wildAlpha,
          wild_zeta: wildZeta,
          starter_echo: starterEntry,
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 4,
        globalBonusBp: 250,
      },
    };

    // Identical logical simulation state hashes despite opposite Object key insertion orders.
    expect(stateHash(stateZetaFirst)).toBe(stateHash(stateAlphaFirst));

    const vmZetaFirst = projectRunStateToViewModel(stateZetaFirst);
    const vmAlphaFirst = projectRunStateToViewModel(stateAlphaFirst);

    const expectedOrder = ['starter_echo', 'Wild_Alpha', 'wild_alpha', 'wild_zeta'];
    expect(vmZetaFirst.codex.entries.map((e) => e.speciesId)).toEqual(expectedOrder);
    expect(vmAlphaFirst.codex.entries.map((e) => e.speciesId)).toEqual(expectedOrder);

    // Must use UTF-16 code-unit comparison ('Wild_Alpha' < 'wild_alpha'), never localeCompare.
    expect(vmZetaFirst.codex.nextTarget).toEqual(vmAlphaFirst.codex.nextTarget);
    expect(vmZetaFirst.codex.nextTarget?.speciesId).toBe('Wild_Alpha');
    expect(vmZetaFirst.settlement?.nextTargetHint).toBe(vmAlphaFirst.settlement?.nextTargetHint);
    expect(vmZetaFirst.codex).toEqual(vmAlphaFirst.codex);
  });

  it('produces identical codex ordering and nextTarget under CONTENT_PACK with reversed species arrays and extra codex entries', () => {
    const base = createRun(20261130, {
      starterParty: [...DEFAULT_STARTERS],
      content: CONTENT_PACK,
    });
    const extraB = {
      speciesId: 'extra_unknown_b',
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };
    const extraA = {
      speciesId: 'extra_unknown_a',
      seenCount: 1,
      pactedCount: 0,
      discoveredAffixes: [],
    };

    const s1: RunState = {
      ...base,
      codex: {
        ...base.codex,
        entries: {
          ...base.codex.entries,
          extra_unknown_b: extraB,
          extra_unknown_a: extraA,
        },
      },
    };
    const s2: RunState = {
      ...base,
      codex: {
        ...base.codex,
        entries: {
          extra_unknown_a: extraA,
          extra_unknown_b: extraB,
          ...base.codex.entries,
        },
      },
    };
    expect(stateHash(s1)).toBe(stateHash(s2));

    const reversedSpeciesPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species].reverse(),
    };

    const vmNormal = projectRunStateToViewModel(s1, { content: CONTENT_PACK });
    const vmOpposite = projectRunStateToViewModel(s2, { content: reversedSpeciesPack });

    expect(vmNormal.codex.entries.map((e) => e.speciesId)).toEqual(
      vmOpposite.codex.entries.map((e) => e.speciesId),
    );
    expect(vmNormal.codex.nextTarget).toEqual(vmOpposite.codex.nextTarget);

    // Verify monotonic code-unit tie-breaking across every adjacent pair sharing (minFloor, rank).
    const entries = vmNormal.codex.entries;
    for (let i = 1; i < entries.length; i += 1) {
      const prev = entries[i - 1]!;
      const curr = entries[i]!;
      const prevFloor = prev.minFloor ?? 99;
      const currFloor = curr.minFloor ?? 99;
      const prevRank = prev.boundCount > 0 ? 0 : prev.discovered ? 1 : 2;
      const currRank = curr.boundCount > 0 ? 0 : curr.discovered ? 1 : 2;
      if (prevFloor === currFloor && prevRank === currRank) {
        expect(prev.speciesId < curr.speciesId).toBe(true);
      }
    }
  });
});

describe('R19 Finding 6a [P1]: createLiveViewModelSource full UiViewModel cache & audioMuted shallow-clone reuse', () => {
  it('returns the exact UiViewModel ref on unchanged snapshots and preserves battle/party/codex/dungeon refs on audioMuted toggles with zero simulation reads', () => {
    const { state: initialState, intentSpy } = buildTacticalThreeVsThreeBattle(20261130);
    let currentState = initialState;
    let audioMuted = false;
    let selectedTargetIndex: number | undefined = 0;
    const adapterOptions: {
      content?: ContentPack;
      getAudioMuted: () => boolean;
      getSelectedTargetIndex: () => number | undefined;
    } = {
      content: CONTENT_PACK,
      getAudioMuted: () => audioMuted,
      getSelectedTargetIndex: () => selectedTargetIndex,
    };

    const source = createLiveViewModelSource(() => currentState, adapterOptions);

    // Initial cold snapshot builds full view model.
    const vm0 = source.getSnapshot();
    expect(vm0.audioMuted).toBe(false);
    expect(vm0.battle).not.toBeNull();
    expect(intentSpy.getReadCount()).toBeGreaterThan(0);

    // 1. Repeated unchanged getSnapshot() -> strict === exact ref, 0 intent reads!
    intentSpy.reset();
    const vmSame = source.getSnapshot();
    expect(vmSame).toBe(vm0);
    expect(intentSpy.getReadCount()).toBe(0);

    // 2. Toggle audioMuted false -> true: shallow clone preserving all nested sub-view refs, 0 intent reads!
    audioMuted = true;
    intentSpy.reset();
    const vmMuted = source.getSnapshot();
    expect(vmMuted).not.toBe(vm0);
    expect(vmMuted.audioMuted).toBe(true);
    expect(vmMuted.battle).toBe(vm0.battle);
    expect(vmMuted.party).toBe(vm0.party);
    expect(vmMuted.codex).toBe(vm0.codex);
    expect(vmMuted.dungeon).toBe(vm0.dungeon);
    expect(vmMuted.relics).toBe(vm0.relics);
    expect(vmMuted.settlement).toBe(vm0.settlement);
    expect(intentSpy.getReadCount()).toBe(0);
    expect(vmMuted).toEqual(
      projectRunStateToViewModel(currentState, {
        content: CONTENT_PACK,
        audioMuted: true,
        selectedTargetIndex: 0,
      }),
    );

    // 3. Repeated snapshot while still muted -> strict === vmMuted, 0 intent reads!
    intentSpy.reset();
    expect(source.getSnapshot()).toBe(vmMuted);
    expect(intentSpy.getReadCount()).toBe(0);

    // 4. Toggle audioMuted true -> false: shallow clone still preserving original nested refs!
    audioMuted = false;
    intentSpy.reset();
    const vmUnmuted = source.getSnapshot();
    expect(vmUnmuted).not.toBe(vmMuted);
    expect(vmUnmuted.audioMuted).toBe(false);
    expect(vmUnmuted.battle).toBe(vm0.battle);
    expect(vmUnmuted.party).toBe(vm0.party);
    expect(vmUnmuted.codex).toBe(vm0.codex);
    expect(vmUnmuted.dungeon).toBe(vm0.dungeon);
    expect(intentSpy.getReadCount()).toBe(0);

    // 5. Real battle state advancement immediately invalidates full VM cache and matches fresh projection!
    const nextState = step(currentState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(nextState).not.toBe(currentState);
    currentState = nextState;
    const vmAfterTurn = source.getSnapshot();
    expect(vmAfterTurn).not.toBe(vmUnmuted);
    expect(vmAfterTurn.battle).not.toBe(vm0.battle);
    expect(vmAfterTurn).toEqual(
      projectRunStateToViewModel(nextState, {
        content: CONTENT_PACK,
        audioMuted: false,
        selectedTargetIndex: 0,
      }),
    );

    // 6. Swapping options.content immediately invalidates full VM cache!
    const subsetPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.slice(0, 12),
    };
    adapterOptions.content = subsetPack;
    const vmSwappedContent = source.getSnapshot();
    expect(vmSwappedContent).not.toBe(vmAfterTurn);
    expect(vmSwappedContent).toEqual(
      projectRunStateToViewModel(nextState, {
        content: subsetPack,
        audioMuted: false,
        selectedTargetIndex: 0,
      }),
    );
  });

  it('reuses exact UiViewModel in explore phase even if selectedTargetIndex changes, and handles audioMuted toggle cleanly', () => {
    const exploreState = createRun(20261130, {
      starterParty: [...DEFAULT_STARTERS],
      content: CONTENT_PACK,
    });
    let audioMuted = false;
    let selectedTargetIndex: number | undefined = undefined;
    const source = createLiveViewModelSource(() => exploreState, {
      content: CONTENT_PACK,
      getAudioMuted: () => audioMuted,
      getSelectedTargetIndex: () => selectedTargetIndex,
    });

    const vm0 = source.getSnapshot();
    selectedTargetIndex = 2;
    expect(source.getSnapshot()).toBe(vm0);

    audioMuted = true;
    const vmMuted = source.getSnapshot();
    expect(vmMuted.audioMuted).toBe(true);
    expect(vmMuted.dungeon).toBe(vm0.dungeon);
    expect(vmMuted.party).toBe(vm0.party);
    expect(vmMuted.codex).toBe(vm0.codex);
  });
});

describe('R19 Finding 6b [P1]: Tab target cycling reuses enemy-incoming switch forecast simulation', () => {
  it('updates matchup labels across selectedTargetIndex cycling (0 -> 1 -> 2 -> 0 -> undefined) bit-for-bit identically to uncached projection while skipping incoming-damage simulation', () => {
    const { state, intentSpy } = buildTacticalThreeVsThreeBattle(20261130);
    let selectedTargetIndex: number | undefined = 0;
    const source = createLiveViewModelSource(() => state, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTargetIndex,
    });

    // Warmup target = 0 (metal foe): runs incoming simulation once per bench ally (2 bench allies * 1 single-copy bounded read) + 1 projectBattle read = 3.
    const vm0 = source.getSnapshot();
    const warmupReads = intentSpy.getReadCount();
    expect(warmupReads).toBe(3);
    const uncached0 = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(vm0).toEqual(uncached0);
    // Fire bench ally counters metal foe (advantage); wood bench ally is countered by metal foe (disadvantage).
    expect(vm0.party[1]?.switchForecast?.matchup).toBe('advantage');
    expect(vm0.party[2]?.switchForecast?.matchup).toBe('disadvantage');
    expect(vm0.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThan(0);

    // Cycle 0 -> 1 (water foe): fire bench ally flips advantage -> disadvantage!
    // Incoming simulation MUST be skipped (only projectBattle reads enemyIntents ONCE, 0 reads in computeUnitSwitchForecast).
    selectedTargetIndex = 1;
    intentSpy.reset();
    const vm1 = source.getSnapshot();
    expect(intentSpy.getReadCount()).toBe(1);
    expect(vm1.party[1]?.switchForecast?.matchup).toBe('disadvantage');
    expect(vm1.party[1]?.switchForecast?.targetName).not.toBe(
      vm0.party[1]?.switchForecast?.targetName,
    );
    expect(vm1.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(
      vm0.party[1]?.switchForecast?.estimatedIncomingDamage,
    );
    expect(vm1.party[1]?.switchForecast?.estimatedNetDamage).toBe(
      vm0.party[1]?.switchForecast?.estimatedNetDamage,
    );
    expect(vm1).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      }),
    );

    // Cycle 1 -> 2 (wood foe): matchup updates again with 0 switch-sim intent reads.
    selectedTargetIndex = 2;
    intentSpy.reset();
    const vm2 = source.getSnapshot();
    expect(intentSpy.getReadCount()).toBe(1);
    expect(vm2.party[1]?.switchForecast?.matchup).toBe('neutral');
    expect(vm2).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex: 2,
      }),
    );

    // Cycle 2 -> 0 (metal foe): back to advantage with 0 switch-sim intent reads.
    selectedTargetIndex = 0;
    intentSpy.reset();
    const vm0Again = source.getSnapshot();
    expect(intentSpy.getReadCount()).toBe(1);
    expect(vm0Again).toEqual(uncached0);

    // Cycle 0 -> undefined (auto-target mode): matches uncached bit-for-bit with 0 switch-sim intent reads.
    selectedTargetIndex = undefined;
    intentSpy.reset();
    const vmAuto = source.getSnapshot();
    expect(intentSpy.getReadCount()).toBe(1);
    expect(vmAuto).toEqual(
      projectRunStateToViewModel(state, {
        content: CONTENT_PACK,
        selectedTargetIndex: undefined,
      }),
    );
  });

  it('immediately invalidates cached switch incoming simulation when battle, party, relics, or content change and keeps projectRunStateToViewModel pure & stateless', () => {
    const { state: baseState, intentSpy: baseSpy } = buildTacticalThreeVsThreeBattle(20261130);
    let currentState = baseState;
    let selectedTargetIndex: number | undefined = 0;
    const adapterOptions: {
      content?: ContentPack;
      getSelectedTargetIndex: () => number | undefined;
    } = {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTargetIndex,
    };

    const source = createLiveViewModelSource(() => currentState, adapterOptions);
    const vmBase = source.getSnapshot();
    expect(baseSpy.getReadCount()).toBe(3);

    // 1. Battle mutation (spiked enemy intent damage) -> invalidates and reflects lethalRisk immediately!
    const lethalIntents: readonly EnemyIntent[] = baseState.battle!.enemyIntents.map((intent) => ({
      ...intent,
      estimatedDamage: 95,
    }));
    const lethalBattleSpy = attachEnemyIntentsReadSpy({
      ...baseState.battle!,
      enemyIntents: lethalIntents,
    });
    currentState = {
      ...baseState,
      battle: lethalBattleSpy.spiedBattle,
    };
    const vmLethalBattle = source.getSnapshot();
    expect(lethalBattleSpy.getReadCount()).toBe(3);
    expect(vmLethalBattle.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(vmLethalBattle.party[1]?.switchForecast?.estimatedIncomingDamage).toBeGreaterThan(
      vmBase.party[1]?.switchForecast?.estimatedIncomingDamage ?? 0,
    );
    expect(vmLethalBattle).toEqual(
      projectRunStateToViewModel(currentState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }),
    );

    // 2. Party-only change (same battle ref, bench ally HP lowered to lethal threshold) -> invalidates!
    baseSpy.reset();
    currentState = baseState;
    source.getSnapshot(); // re-warm baseState
    baseSpy.reset();
    currentState = {
      ...baseState,
      party: {
        ...baseState.party,
        members: baseState.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 5, shield: 0 } : m,
        ),
      },
    };
    const vmLowHpBench = source.getSnapshot();
    expect(baseSpy.getReadCount()).toBe(3);
    expect(vmLowHpBench.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(vmLowHpBench).toEqual(
      projectRunStateToViewModel(currentState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }),
    );

    // 3. Relics-only change (same battle + party refs, adding a defense/combat relic) -> invalidates!
    const relicDef = CONTENT_PACK.relics.find(
      (r) => r.effects.length > 0 && !currentState.relics.some((owned) => owned.id === r.id),
    );
    expect(relicDef).toBeDefined();
    baseSpy.reset();
    currentState = {
      ...currentState,
      relics: [
        ...currentState.relics,
        {
          id: relicDef!.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    const vmRelicAdded = source.getSnapshot();
    expect(baseSpy.getReadCount()).toBe(3);
    expect(vmRelicAdded).toEqual(
      projectRunStateToViewModel(currentState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }),
    );

    // 4. ContentPack swap (same state ref) -> invalidates!
    baseSpy.reset();
    adapterOptions.content = undefined;
    const vmNoContent = source.getSnapshot();
    expect(baseSpy.getReadCount()).toBe(3);
    expect(vmNoContent).toEqual(
      projectRunStateToViewModel(currentState, {
        content: undefined,
        selectedTargetIndex: 0,
      }),
    );

    // 5. Exiting battle clears cached switch simulation cleanly; re-entering battle recomputes fresh.
    adapterOptions.content = CONTENT_PACK;
    currentState = {
      ...baseState,
      phase: 'explore',
      battle: null,
    };
    const vmExplore = source.getSnapshot();
    expect(vmExplore.battle).toBeNull();
    baseSpy.reset();
    currentState = baseState;
    const vmReentered = source.getSnapshot();
    expect(baseSpy.getReadCount()).toBe(3);
    expect(vmReentered).toEqual(
      projectRunStateToViewModel(baseState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      }),
    );

    // 6. Forced-switch (fainted active ally) + Tab cycling matches uncached projection bit-for-bit.
    const forcedState: RunState = {
      ...baseState,
      party: {
        ...baseState.party,
        members: baseState.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    currentState = forcedState;
    for (const targetIdx of [0, 1, 2, undefined] as const) {
      selectedTargetIndex = targetIdx;
      const vmForced = source.getSnapshot();
      expect(vmForced.party[1]?.switchForecast?.isForcedSwitch).toBe(true);
      expect(vmForced).toEqual(
        projectRunStateToViewModel(forcedState, {
          content: CONTENT_PACK,
          selectedTargetIndex: targetIdx,
        }),
      );
    }

    // 7. NaN and -0 selectedTargetIndex stabilize cleanly on full VM cache (zero infinite cache misses).
    selectedTargetIndex = Number.NaN;
    const vmNan1 = source.getSnapshot();
    const vmNan2 = source.getSnapshot();
    expect(vmNan2).toBe(vmNan1);
    selectedTargetIndex = -0;
    const vmNegZero = source.getSnapshot();
    selectedTargetIndex = 0;
    expect(source.getSnapshot()).toBe(vmNegZero);

    // 8. projectRunStateToViewModel stays 100% pure & stateless (fresh objects every call).
    const pure1 = projectRunStateToViewModel(baseState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const pure2 = projectRunStateToViewModel(baseState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    expect(pure1).not.toBe(pure2);
    expect(pure1.battle).not.toBe(pure2.battle);
    expect(pure1.party).not.toBe(pure2.party);
    expect(pure1).toEqual(pure2);
  });
});
