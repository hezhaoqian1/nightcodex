import inspector from 'node:inspector/promises';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type Direction,
  type RelicInstance,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

interface HeapSamplingNode {
  readonly selfSize: number;
  readonly children: readonly HeapSamplingNode[];
}

function sumSampledBytes(node: HeapSamplingNode): number {
  let total = node.selfSize;
  for (let i = 0; i < node.children.length; i += 1) {
    total += sumSampledBytes(node.children[i]!);
  }
  return total;
}

async function measureSampledBytesPerCall(
  fn: () => void,
  iterations: number,
  samplingInterval = 1024,
): Promise<number> {
  const session = new inspector.Session();
  session.connect();
  try {
    await session.post('HeapProfiler.enable');
    await session.post('HeapProfiler.startSampling', {
      samplingInterval,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
    for (let i = 0; i < iterations; i += 1) {
      fn();
    }
    const result = await session.post('HeapProfiler.stopSampling');
    const totalBytes = sumSampledBytes(result.profile.head as unknown as HeapSamplingNode);
    return totalBytes / Math.max(1, iterations);
  } finally {
    session.disconnect();
  }
}

function makeFullModeRun(seed: number, relicCount = 10): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    rollStarterAffixes: true,
    floorThemeMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    trapMode: true,
    altarMode: true,
    eliteTrialMode: true,
    secretRoomMode: true,
    relicSynergyMode: true,
    battleRewardMode: true,
  });
  const relics: RelicInstance[] = CONTENT_PACK.relics.slice(0, relicCount).map((def) => ({
    id: def.id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));
  return { ...base, relics };
}

function descendToFloor(state: RunState, targetFloor: number): RunState {
  let cur = state;
  for (let floor = cur.floor; floor < targetFloor; floor += 1) {
    const ready: RunState = {
      ...cur,
      dungeon: {
        ...cur.dungeon,
        playerPos: cur.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: cur.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    cur = step(ready, { type: 'interact' }, CONTENT_PACK);
  }
  return cur;
}

function enterEncounter(state: RunState, tier: 'normal' | 'elite' | 'boss'): RunState | null {
  const enc = state.dungeon.encounters.find((e) => e.tier === tier && !e.resolved);
  if (!enc) return null;
  for (const d of DIRS) {
    const ax: number = enc.pos.x - d.dx;
    const ay: number = enc.pos.y - d.dy;
    const idx = ay * state.dungeon.width + ax;
    if (
      ax >= 0 &&
      ax < state.dungeon.width &&
      ay >= 0 &&
      ay < state.dungeon.height &&
      state.dungeon.tiles[idx] !== 'wall'
    ) {
      const positioned: RunState = {
        ...state,
        dungeon: { ...state.dungeon, playerPos: { x: ax, y: ay } },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle') return entered;
    }
  }
  return null;
}

function makeFloor5BossState(targetArch: 'f5_warden_brazier' | 'f5_abyss_fume', relicCount = 10): RunState {
  for (let seed = 1; seed < 200; seed += 1) {
    const floor5 = descendToFloor(makeFullModeRun(seed, relicCount), 5);
    const entered = enterEncounter(floor5, 'boss');
    if (entered !== null && entered.battle?.bossState?.archetypeId === targetArch) {
      return entered;
    }
  }
  throw new Error(`Could not locate seed for ${targetArch}`);
}

function buildF5BossP3PactTrace(turns = 20): RunState[] {
  let state = makeFloor5BossState('f5_warden_brazier', 10);
  state = {
    ...state,
    floorHostility: 20,
    party: {
      ...state.party,
      members: state.party.members.map((m) => ({
        ...m,
        hp: 600,
        maxHp: 600,
        shield: 12,
      })),
    },
    battle: state.battle
      ? {
          ...state.battle,
          enemies: state.battle.enemies.map((e, idx) =>
            idx === 0
              ? { ...e, hp: Math.max(200, Math.floor(e.maxHp * 0.4)), shield: 0, weakness: 1 }
              : e,
          ),
          bossState: state.battle.bossState
            ? { ...state.battle.bossState, phase: 3, maxPhases: 3 }
            : state.battle.bossState,
          pactFactors: state.battle.pactFactors
            ? { ...state.battle.pactFactors, conditionMet: true, chanceBp: 3200, weakness: 1 }
            : state.battle.pactFactors,
        }
      : null,
  };
  const trace: RunState[] = [state];
  for (let i = 0; i < turns; i += 1) {
    if (state.phase !== 'battle' || !state.battle) break;
    const livingIdx = Math.max(
      0,
      state.battle.enemies.findIndex((e) => e.hp > 0),
    );
    const next = step(
      state,
      { type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx },
      CONTENT_PACK,
    );
    if (next.phase !== 'battle' || !next.battle) break;
    state = {
      ...next,
      battle: {
        ...next.battle,
        enemies: next.battle.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(200, e.hp), shield: 0 } : { ...e, hp: Math.max(120, e.hp) },
        ),
        pactFactors: next.battle.pactFactors
          ? {
              ...next.battle.pactFactors,
              conditionMet: true,
              chanceBp: Math.min(4800, next.battle.pactFactors.chanceBp),
            }
          : next.battle.pactFactors,
      },
    };
    trace.push(state);
  }
  return trace;
}

function buildF5BossMixedPhaseTrace(turns = 30): RunState[] {
  let state = makeFloor5BossState('f5_warden_brazier', 10);
  state = {
    ...state,
    party: {
      ...state.party,
      members: state.party.members.map((m) => ({
        ...m,
        hp: 500,
        maxHp: 500,
        shield: 12,
      })),
    },
  };
  const trace: RunState[] = [state];
  for (let i = 0; i < turns; i += 1) {
    if (state.phase !== 'battle' || !state.battle) break;
    if (i === 12 && state.battle.bossState) {
      const enemies = state.battle.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: Math.max(80, Math.floor(e.maxHp * 0.3)), shield: 0, weakness: 2 } : e,
      );
      state = {
        ...state,
        battle: {
          ...state.battle,
          enemies,
          bossState: { ...state.battle.bossState, phase: 3, maxPhases: 3 },
          pactFactors: state.battle.pactFactors
            ? { ...state.battle.pactFactors, conditionMet: true, weakness: 2 }
            : state.battle.pactFactors,
        },
      };
      trace.push(state);
      continue;
    }
    const livingIdx = Math.max(
      0,
      state.battle.enemies.findIndex((e) => e.hp > 0),
    );
    const action =
      i % 7 === 3 && state.party.members.length > 1
        ? ({
            type: 'switch_active',
            memberIndex: (state.party.activeIndex + 1) % state.party.members.length,
          } as const)
        : ({ type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx } as const);
    const next = step(state, action, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle) {
      state = next;
      trace.push(state);
    } else {
      break;
    }
  }
  return trace;
}

describe('R121-Play-1 LiveAdapter Battle Heap Allocation Optimization', () => {
  it('preserves 100% exact deep-equal ViewModel parity across 100+ live turns (explore, normal, elite, 3F/5F Boss P1-P3, switch, pact, shrine, terminal)', () => {
    const states: RunState[] = [];

    // 1. Explore moves
    let exp = makeFullModeRun(12101, 10);
    states.push(exp);
    let prevPosKey = '';
    for (let i = 0; i < 24; i += 1) {
      let moved = false;
      for (const d of DIRS) {
        const nx = exp.dungeon.playerPos.x + d.dx;
        const ny = exp.dungeon.playerPos.y + d.dy;
        if (`${nx},${ny}` === prevPosKey) continue;
        const next = step(exp, { type: 'move', dir: d.dir }, CONTENT_PACK);
        if (
          next.phase === 'explore' &&
          (next.dungeon.playerPos.x !== exp.dungeon.playerPos.x ||
            next.dungeon.playerPos.y !== exp.dungeon.playerPos.y)
        ) {
          prevPosKey = `${exp.dungeon.playerPos.x},${exp.dungeon.playerPos.y}`;
          exp = next;
          states.push(exp);
          moved = true;
          break;
        }
      }
      if (!moved) {
        prevPosKey = '';
      }
    }

    // 2. Normal 2-foe battle turns + switch + pact attempt (floor 1 & floor 2)
    for (const [normSeed, floorNum] of [
      [12102, 1],
      [12109, 2],
      [12113, 2],
    ] as const) {
      const floorState = descendToFloor(makeFullModeRun(normSeed, 10), floorNum);
      let norm = enterEncounter(floorState, 'normal');
      for (let i = 0; i < 20 && norm !== null && norm.phase === 'battle' && norm.battle; i += 1) {
        states.push(norm);
        const livingIdx = Math.max(0, norm.battle.enemies.findIndex((e) => e.hp > 0));
        const action =
          i % 5 === 2
            ? ({ type: 'switch_active', memberIndex: (norm.party.activeIndex + 1) % norm.party.members.length } as const)
            : i % 7 === 4
              ? ({ type: 'attempt_pact', targetIndex: livingIdx } as const)
              : ({ type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx } as const);
        norm = step(norm, action, CONTENT_PACK);
      }
      if (norm !== null) states.push(norm);
    }

    // 3. Elite + 3F Boss
    const floor3 = descendToFloor(makeFullModeRun(12103, 10), 3);
    let elite = enterEncounter(floor3, 'elite');
    for (let i = 0; i < 12 && elite !== null && elite.phase === 'battle' && elite.battle; i += 1) {
      states.push(elite);
      const livingIdx = Math.max(0, elite.battle.enemies.findIndex((e) => e.hp > 0));
      elite = step(elite, { type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx }, CONTENT_PACK);
    }
    let boss3 = enterEncounter(floor3, 'boss');
    for (let i = 0; i < 15 && boss3 !== null && boss3.phase === 'battle' && boss3.battle; i += 1) {
      states.push(boss3);
      const livingIdx = Math.max(0, boss3.battle.enemies.findIndex((e) => e.hp > 0));
      boss3 = step(boss3, { type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx }, CONTENT_PACK);
    }

    // 4. 5F Boss P1-P3 traces (both f5_warden_brazier P3 PactCond=YES & mixed phases + f5_abyss_fume)
    states.push(...buildF5BossP3PactTrace(28));
    states.push(...buildF5BossMixedPhaseTrace(30));
    let abyss5 = makeFloor5BossState('f5_abyss_fume', 10);
    for (let i = 0; i < 12 && abyss5.phase === 'battle' && abyss5.battle; i += 1) {
      states.push(abyss5);
      const livingIdx = Math.max(0, abyss5.battle.enemies.findIndex((e) => e.hp > 0));
      abyss5 = step(abyss5, { type: 'use_skill', skillIndex: i % 3, targetIndex: livingIdx }, CONTENT_PACK);
    }

    // 5. Shrine / terminal phases (gameover & victory)
    const shrineBase = makeFullModeRun(12105, 6);
    const shrineNode = shrineBase.dungeon.shrines.find((s) => !s.claimed);
    if (shrineNode) {
      const atShrine: RunState = {
        ...shrineBase,
        dungeon: { ...shrineBase.dungeon, playerPos: shrineNode.pos },
      };
      states.push(step(atShrine, { type: 'interact' }, CONTENT_PACK));
    }
    states.push({ ...shrineBase, phase: 'gameover', battle: null });
    states.push({ ...shrineBase, phase: 'victory', battle: null });

    expect(states.length).toBeGreaterThanOrEqual(100);

    let current = states[0]!;
    let selectedTarget: number | undefined = undefined;
    const source = createLiveViewModelSource(() => current, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTarget,
    });

    for (let i = 0; i < states.length; i += 1) {
      current = states[i]!;
      selectedTarget = i % 4 === 0 ? undefined : i % 2;
      const liveVm = source.getSnapshot();
      const freshVm = projectRunStateToViewModel(current, {
        content: CONTENT_PACK,
        selectedTargetIndex: selectedTarget,
      });
      expect(liveVm).toEqual(freshVm);
    }
  });

  it('reuses unchanged dungeon, codex, relics, and relicSynergies sub-trees across 5F Boss battle turns and invalidates immediately on mutation', () => {
    const trace = buildF5BossP3PactTrace(12);
    expect(trace.length).toBeGreaterThanOrEqual(8);

    let current = trace[0]!;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    let prevVm = source.getSnapshot();
    let dungeonReused = 0;
    let codexReused = 0;
    let relicsReused = 0;
    let synergiesReused = 0;

    for (let i = 1; i < trace.length; i += 1) {
      const prevState = current;
      current = trace[i]!;
      const vm = source.getSnapshot();
      const fresh = projectRunStateToViewModel(current, { content: CONTENT_PACK });
      expect(vm).toEqual(fresh);
      if (prevState.dungeon === current.dungeon && vm.dungeon === prevVm.dungeon) dungeonReused += 1;
      if (prevState.codex === current.codex && vm.codex === prevVm.codex) codexReused += 1;
      if (prevState.relics === current.relics && vm.relics === prevVm.relics) relicsReused += 1;
      if (prevState.relics === current.relics && vm.relicSynergies === prevVm.relicSynergies) {
        synergiesReused += 1;
      }
      prevVm = vm;
    }

    const expectedTransitions = trace.length - 1;
    expect(dungeonReused).toBe(expectedTransitions);
    expect(codexReused).toBe(expectedTransitions);
    expect(relicsReused).toBe(expectedTransitions);
    expect(synergiesReused).toBe(expectedTransitions);

    // Mutate relics (add 11th relic) -> must invalidate relics & relicSynergies immediately
    const extraRelic = CONTENT_PACK.relics[10]!;
    const withNewRelic: RunState = {
      ...current,
      relics: [
        ...current.relics,
        { id: extraRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    };
    current = withNewRelic;
    const afterRelicVm = source.getSnapshot();
    expect(afterRelicVm.relics).not.toBe(prevVm.relics);
    expect(afterRelicVm).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // Mutate codex (mark boss species pacted) -> must invalidate codex AND pactSetupHint immediately
    const bossSpeciesId = current.battle!.enemies[0]!.speciesId;
    const withCodexPact: RunState = {
      ...current,
      codex: {
        ...current.codex,
        pactedSpeciesCount: current.codex.pactedSpeciesCount + 1,
        entries: {
          ...current.codex.entries,
          [bossSpeciesId]: {
            speciesId: bossSpeciesId,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
      },
    };
    current = withCodexPact;
    const afterCodexVm = source.getSnapshot();
    expect(afterCodexVm.codex).not.toBe(afterRelicVm.codex);
    expect(afterCodexVm.battle?.binding?.pactSetupHint).toBeNull();
    expect(afterCodexVm).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));
  });

  it('reduces per-turn 5F Boss (f5_warden_brazier P3 PactCond=YES & mixed P1-P3) JS heap allocation churn by >= 40% vs 4bf25d7a baseline', async () => {
    const p3Trace = buildF5BossP3PactTrace(20);
    const mixedTrace = buildF5BossMixedPhaseTrace(24);
    expect(p3Trace.length).toBeGreaterThanOrEqual(12);
    expect(mixedTrace.length).toBeGreaterThanOrEqual(15);

    let current = p3Trace[0]!;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    // Confirm computePactSetupHint is actually exercised on the P3 trace
    const sampleVm = source.getSnapshot();
    expect(sampleVm.battle?.binding?.conditionMet).toBe(true);
    expect(sampleVm.battle?.binding?.pactSetupHint).not.toBeNull();

    // Warm up JIT across both traces
    for (let w = 0; w < 2; w += 1) {
      for (const st of p3Trace) {
        current = st;
        source.getSnapshot();
      }
      for (const st of mixedTrace) {
        current = st;
        source.getSnapshot();
      }
    }

    // Measure sampled total allocations (incl. Minor/Major GC'd temp churn) on P3 PactCond=YES trace
    // Baseline 4bf25d7a: ~354 KB/turn -> require <= 210 KB/turn (>= 40% reduction)
    let p3Cursor = 1;
    current = p3Trace[0]!;
    source.getSnapshot();
    const p3BytesPerCall = await measureSampledBytesPerCall(() => {
      current = p3Trace[p3Cursor]!;
      p3Cursor = p3Cursor + 1 >= p3Trace.length ? 1 : p3Cursor + 1;
      source.getSnapshot();
    }, 80);
    const p3KbPerCall = p3BytesPerCall / 1024;

    // Measure sampled total allocations on mixed P1-P3 5F Boss trace
    // Baseline 4bf25d7a: ~246 KB/turn -> require <= 155 KB/turn (>= 37% reduction)
    let mixedCursor = 1;
    current = mixedTrace[0]!;
    source.getSnapshot();
    const mixedBytesPerCall = await measureSampledBytesPerCall(() => {
      current = mixedTrace[mixedCursor]!;
      mixedCursor = mixedCursor + 1 >= mixedTrace.length ? 1 : mixedCursor + 1;
      source.getSnapshot();
    }, 80);
    const mixedKbPerCall = mixedBytesPerCall / 1024;

    expect(p3KbPerCall).toBeLessThanOrEqual(210);
    expect(mixedKbPerCall).toBeLessThanOrEqual(155);
  });

  it('[Audit 039cfd7e P1-1 & P1-2] handles downside: null / non-object relic triggers without crashing and clears stale relicTriggersById on duplicate-ID empty override', () => {
    const p3Trace = buildF5BossP3PactTrace(4);
    const battleState = p3Trace[0]!;
    const baseRelic = CONTENT_PACK.relics[0]!;

    // P1-1: downside: null & non-object triggers in effects must NOT crash buildContentIndex
    const packWithNullDownside = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        {
          ...baseRelic,
          id: 'r121_audit_null_downside_relic',
          effects: [null, 'bad_trigger', 42] as unknown as typeof baseRelic.effects,
          downside: null as unknown as typeof baseRelic.downside,
        },
      ],
    };
    expect(() =>
      projectRunStateToViewModel(battleState, { content: packWithNullDownside }),
    ).not.toThrow();

    // P1-2: Later duplicate relic ID overriding an earlier trigger-bearing relic with empty effects & no downside
    //       must clear relicTriggersById (last-write-wins, matching relicsById)
    const dupRelicId = 'r121_audit_dup_override_relic';
    const boostedRelicEntry = {
      ...baseRelic,
      id: dupRelicId,
      effects: [
        {
          hook: 'on_pact_calc' as const,
          op: { op: 'modify_pact_bp' as const, value: 2500 },
        },
        {
          hook: 'on_hit' as const,
          op: { op: 'add_damage_bp' as const, value: 10000 },
        },
      ],
      downside: undefined,
    };
    const emptyOverrideEntry = {
      ...baseRelic,
      id: dupRelicId,
      effects: [],
      downside: undefined,
    };
    expect(battleState.battle?.enemies[1], 'Expected back-row foe on 5F Boss P3 battle state').toBeDefined();
    const cleanState: RunState = {
      ...battleState,
      relics: [],
    };
    const withDupRelicState: RunState = {
      ...battleState,
      relics: [
        { id: dupRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
    };
    const packBoostedOnly = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, boostedRelicEntry],
    };
    const packWithEmptyOverride = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, boostedRelicEntry, emptyOverrideEntry],
    };
    const vmWithoutRelic = projectRunStateToViewModel(cleanState, {
      content: packWithEmptyOverride,
      selectedTargetIndex: 1,
    });
    const vmBoosted = projectRunStateToViewModel(withDupRelicState, {
      content: packBoostedOnly,
      selectedTargetIndex: 1,
    });
    const vmWithOverriddenRelic = projectRunStateToViewModel(withDupRelicState, {
      content: packWithEmptyOverride,
      selectedTargetIndex: 1,
    });
    const cleanDmgSummary = vmWithoutRelic.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    const boostedDmgSummary = vmBoosted.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    const overriddenDmgSummary =
      vmWithOverriddenRelic.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(
      boostedDmgSummary,
      'Positive control: unshadowed boosted relic must change active skill damage preview',
    ).not.toBe(cleanDmgSummary);
    expect(
      overriddenDmgSummary,
      'Shadowed earlier relic damage trigger must NOT leak after duplicate-ID empty override',
    ).toBe(cleanDmgSummary);
    expect(
      vmBoosted.battle?.binding?.chancePct ?? 0,
      'Positive control: unshadowed boosted relic must raise selected-target pact chancePct',
    ).toBeGreaterThan(vmWithoutRelic.battle?.binding?.chancePct ?? 0);
    expect(
      vmWithOverriddenRelic.battle?.binding?.chancePct,
      'Shadowed earlier pact_bonus relic trigger must NOT leak after duplicate-ID empty override',
    ).toBe(vmWithoutRelic.battle?.binding?.chancePct);

    // Also verify duplicate-ID override whose effects array contains only non-object holes clears stale triggers
    const packWithNullOnlyOverride = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics,
        boostedRelicEntry,
        {
          ...emptyOverrideEntry,
          effects: [null, 'bad'] as unknown as typeof baseRelic.effects,
        },
      ],
    };
    const vmWithNullOnlyOverride = projectRunStateToViewModel(withDupRelicState, {
      content: packWithNullOnlyOverride,
      selectedTargetIndex: 1,
    });
    expect(
      vmWithNullOnlyOverride.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '',
      'Duplicate-ID override with only non-object trigger entries must clear stale damage triggers',
    ).toBe(cleanDmgSummary);
    expect(
      vmWithNullOnlyOverride.battle?.binding?.chancePct,
      'Duplicate-ID override with only non-object trigger entries must clear stale pact triggers',
    ).toBe(vmWithoutRelic.battle?.binding?.chancePct);
  });

  it('[R125-1][P1] guards non-string uid/skillElement against TypeError in resolvePreviewAttackerMods and prevents \\0 cacheKey collisions', () => {
    const p3Trace = buildF5BossP3PactTrace(4);
    const battleState = p3Trace[0]!;
    const activeAlly = battleState.party.members[battleState.party.activeIndex]!;
    const onceAffix = CONTENT_PACK.affixes.find(
      (a) => Array.isArray(a.effects) && a.effects.some((e) => e.oncePerBattle === true),
    );
    const baseRelic = CONTENT_PACK.relics[0]!;

    // 1. Non-string attacker.uid (Object.create(null), Symbol, throwing toString) & non-string skillElement
    //    must NOT throw TypeError in resolvePreviewAttackerMods or affix onceKey formatting
    const hostileValues: unknown[] = [
      Object.create(null),
      Symbol('hostile-uid'),
      {
        toString(): string {
          throw new Error('hostile toString');
        },
      },
    ];
    for (const badUid of hostileValues) {
      const badMembers = battleState.party.members.map((m, idx) =>
        idx === battleState.party.activeIndex
          ? {
              ...m,
              uid: badUid as unknown as string,
              ...(onceAffix !== undefined ? { affixes: [onceAffix.id] } : {}),
            }
          : m,
      );
      const badState: RunState = {
        ...battleState,
        party: { ...battleState.party, members: badMembers },
      };
      expect(
        () => projectRunStateToViewModel(badState, { content: CONTENT_PACK }),
        'Hostile non-string attacker.uid must NOT throw in projectRunStateToViewModel',
      ).not.toThrow();
    }

    // Also hostile non-string skill.element on custom ContentPack skill
    const firstSkillId = activeAlly.skillIds[0]!;
    const baseSkill = CONTENT_PACK.skills.find((s) => s.id === firstSkillId)!;
    for (const badElem of hostileValues) {
      const packWithBadElem = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          {
            ...baseSkill,
            element: badElem as unknown as typeof baseSkill.element,
          },
        ],
      };
      expect(
        () => projectRunStateToViewModel(battleState, { content: packWithBadElem }),
        'Hostile non-string skillElement must NOT throw in resolvePreviewAttackerMods',
      ).not.toThrow();
    }

    // 2. Crafted uid containing '\0': ('a', 'b\0fire') vs ('a\0b', 'fire') share exact `${uid}\0${skillElement}`
    //    with identical clan & affixes, but an elementFilter:'fire' relic applies ONLY to skillElement==='fire'
    const sharedAffixes: readonly string[] = [];
    const fireBoostRelicId = 'r125_1_fire_filter_relic';
    const fireBoostRelic = {
      ...baseRelic,
      id: fireBoostRelicId,
      effects: [
        {
          hook: 'on_hit' as const,
          elementFilter: 'fire' as const,
          op: { op: 'add_damage_bp' as const, value: 10000 },
        },
      ],
      downside: undefined,
    };
    const skUnmatched = {
      ...baseSkill,
      id: 'r125_1_sk_weird_elem',
      element: 'b\0fire' as unknown as typeof baseSkill.element,
    };
    const skFire = {
      ...baseSkill,
      id: 'r125_1_sk_fire',
      element: 'fire' as const,
    };
    const collisionPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, fireBoostRelic],
      skills: [...CONTENT_PACK.skills, skUnmatched, skFire],
    };
    // Put two party members with colliding `${uid}\0${skillElement}` keys and identical clan/affixes:
    // Member 0 (active, projected first): uid='a', skill element='b\0fire' -> key 'a\0b\0fire' (NO fire bonus)
    // Member 1 (projected second in battle): uid='a\0b', skill element='fire' -> key 'a\0b\0fire' (MUST get +100% fire bonus!)
    const member0 = {
      ...activeAlly,
      uid: 'a',
      affixes: sharedAffixes,
      skillIds: [skUnmatched.id, skFire.id],
    };
    const member1 = {
      ...activeAlly,
      uid: 'a\0b',
      affixes: sharedAffixes,
      skillIds: [skFire.id],
    };
    const collidingState: RunState = {
      ...battleState,
      relics: [
        { id: fireBoostRelicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: {
        ...battleState.party,
        activeIndex: 0,
        members: [member0, member1],
      },
    };
    const controlStateNoCollision: RunState = {
      ...collidingState,
      party: {
        ...collidingState.party,
        activeIndex: 1,
        members: [
          { ...member0, uid: 'clean_other_uid' },
          member1,
        ],
      },
    };
    // Compare activeIndex: 1 with member0 also having uid='a' (projected in pactSetupHint / switch preview)
    const vmControl = projectRunStateToViewModel(controlStateNoCollision, { content: collisionPack });
    const vmColliding = projectRunStateToViewModel(
      {
        ...collidingState,
        party: { ...collidingState.party, activeIndex: 1 },
      },
      { content: collisionPack },
    );
    expect(vmColliding.battle?.activeSkills?.[0]?.impactPreview?.effectSummary).toBe(
      vmControl.battle?.activeSkills?.[0]?.impactPreview?.effectSummary,
    );
  });
});
