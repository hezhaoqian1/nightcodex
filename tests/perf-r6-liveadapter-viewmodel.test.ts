import { performance } from 'node:perf_hooks';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  EMPTY_RELIC_SYNERGY_EVALUATION,
  RELIC_SYNERGY_TAGS,
  evaluateRelicSynergies,
} from '../src/sim/battle/relicSynergy';
import {
  createRun,
  step,
  type ContentPack,
  type Direction,
  type DungeonFloor,
  type Point,
  type RelicDef,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import {
  createExploreWhisperPriorityHold,
  createLiveViewModelSource,
  evaluateRelicSynergiesReadOnly,
  getRelicSynergyTier1BonusSummary,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];

const ALL_DIRS: readonly Direction[] = ['up', 'right', 'down', 'left'];

function makeFullModeRun(seed: number, relicCount = 6): RunState {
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

function findNextStepDirection(floor: DungeonFloor, target: Point): Direction | null {
  const { width, height, tiles, playerPos } = floor;
  if (playerPos.x === target.x && playerPos.y === target.y) return null;
  const total = width * height;
  const startIdx = playerPos.y * width + playerPos.x;
  const targetIdx = target.y * width + target.x;
  const visited = new Uint8Array(total);
  const parent = new Int32Array(total).fill(-1);
  const queue: number[] = [startIdx];
  visited[startIdx] = 1;
  const deltas: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: -1, dir: 'up' },
    { dx: 1, dy: 0, dir: 'right' },
    { dx: 0, dy: 1, dir: 'down' },
    { dx: -1, dy: 0, dir: 'left' },
  ];
  let head = 0;
  let found = false;
  while (head < queue.length) {
    const curr = queue[head++]!;
    if (curr === targetIdx) {
      found = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const d of deltas) {
      const nx = cx + d.dx;
      const ny = cy + d.dy;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1 || tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }
  if (!found) return null;
  let cur = targetIdx;
  while (parent[cur] !== -1 && parent[cur] !== startIdx) {
    cur = parent[cur]!;
  }
  const dx = (cur % width) - playerPos.x;
  const dy = Math.floor(cur / width) - playerPos.y;
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 1 && dy === 0) return 'right';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  return null;
}

function collectExploreTrace(count: number, initialSeed = 512): RunState[] {
  let state = makeFullModeRun(initialSeed, 6);
  const trace: RunState[] = [state];
  let seed = initialSeed + 1;
  let guard = 0;
  let lastPosKey = '';
  while (trace.length < count && guard < count * 12) {
    guard += 1;
    if (state.phase !== 'explore') {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
      continue;
    }
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const activeEncs = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const candidates: Direction[] = [];
    for (const dir of ALL_DIRS) {
      const nx = playerPos.x + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0);
      const ny = playerPos.y + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0);
      if (
        nx >= 0 &&
        nx < width &&
        ny >= 0 &&
        ny < height &&
        tiles[ny * width + nx] !== 'wall' &&
        !activeEncs.has(`${nx},${ny}`)
      ) {
        candidates.push(dir);
      }
    }
    if (candidates.length === 0) {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
      continue;
    }
    const nonBack = candidates.filter((dir) => {
      const nx = playerPos.x + (dir === 'left' ? -1 : dir === 'right' ? 1 : 0);
      const ny = playerPos.y + (dir === 'up' ? -1 : dir === 'down' ? 1 : 0);
      return `${nx},${ny}` !== lastPosKey;
    });
    const pool = nonBack.length > 0 ? nonBack : candidates;
    const dir = pool[guard % pool.length]!;
    const prevKey = `${playerPos.x},${playerPos.y}`;
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (
      next.phase === 'explore' &&
      (next.dungeon.playerPos.x !== playerPos.x || next.dungeon.playerPos.y !== playerPos.y)
    ) {
      lastPosKey = prevKey;
      state = next;
      trace.push(state);
    } else {
      state = makeFullModeRun(seed++, 6);
      lastPosKey = '';
    }
  }
  return trace;
}

function collectBattleTrace(count: number, initialSeed = 612): RunState[] {
  let state = makeFullModeRun(initialSeed, 6);
  const trace: RunState[] = [];
  let seed = initialSeed + 1;
  let guard = 0;
  while (trace.length < count && guard < count * 80) {
    guard += 1;
    if (state.phase === 'explore') {
      const enc = state.dungeon.encounters.find((e) => !e.resolved);
      if (!enc) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      const dir = findNextStepDirection(state.dungeon, enc.pos);
      if (dir === null) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      const prevPos = state.dungeon.playerPos;
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase === 'battle') {
        state = next;
        trace.push(state);
      } else if (
        next.phase === 'explore' &&
        (next.dungeon.playerPos.x !== prevPos.x || next.dungeon.playerPos.y !== prevPos.y)
      ) {
        state = next;
      } else {
        state = makeFullModeRun(seed++, 6);
      }
    } else if (state.phase === 'battle' && state.battle !== null) {
      const aliveIdx = Math.max(
        0,
        state.battle.enemies.findIndex((e) => e.hp > 0),
      );
      const prevTurn = state.battle.turn;
      const prevActive = state.party.activeIndex;
      const tryAction = (action: Parameters<typeof step>[1]): RunState | null => {
        const res = step(state, action, CONTENT_PACK);
        if (res.phase !== 'battle') return res;
        if (res.battle !== null && (res.battle.turn !== prevTurn || res.party.activeIndex !== prevActive || res.battle.enemies !== state.battle?.enemies)) {
          return res;
        }
        return null;
      };
      let advanced: RunState | null = null;
      if (guard % 5 === 0 && state.party.members.length > 1) {
        const nextIdx = (state.party.activeIndex + 1) % state.party.members.length;
        advanced = tryAction({ type: 'switch_active', memberIndex: nextIdx });
      }
      if (advanced === null) {
        advanced = tryAction({ type: 'use_skill', skillIndex: guard % 3, targetIndex: aliveIdx });
      }
      if (advanced === null) {
        advanced = tryAction({ type: 'use_skill', skillIndex: 0, targetIndex: aliveIdx });
      }
      if (advanced === null) {
        state = makeFullModeRun(seed++, 6);
        continue;
      }
      state = advanced;
      if (state.phase === 'battle') trace.push(state);
    } else {
      state = makeFullModeRun(seed++, 6);
    }
  }
  return trace;
}

describe('R6-B LiveAdapter ViewModel Projection Optimization', () => {
  it('maintains 100% deep-equal ViewModel parity across 100 explore moves while reusing party, relics, relicSynergies, and unchanged dungeon cells', () => {
    const exploreTrace = collectExploreTrace(100, 20261209);
    expect(exploreTrace.length).toBe(100);

    let current = exploreTrace[0]!;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    const expectedWhisperHold = createExploreWhisperPriorityHold();

    let prevVm = source.getSnapshot();
    const fresh0 = projectRunStateToViewModel(current, { content: CONTENT_PACK });
    expect(prevVm).toEqual({
      ...fresh0,
      latestEventLine: expectedWhisperHold.resolve(current, fresh0.latestEventLine ?? null),
    });

    let sameFloorMoveSteps = 0;
    let totalCellsChecked = 0;
    let totalCellsReused = 0;
    let partyRefReuseHits = 0;
    let relicsRefReuseHits = 0;
    let synergyRefReuseHits = 0;

    for (let i = 1; i < exploreTrace.length; i += 1) {
      const prevState = current;
      current = exploreTrace[i]!;
      const vm = source.getSnapshot();
      const fresh = projectRunStateToViewModel(current, { content: CONTENT_PACK });
      const expectedLatestEventLine = expectedWhisperHold.resolve(
        current,
        fresh.latestEventLine ?? null,
      );

      expect(vm).toEqual({ ...fresh, latestEventLine: expectedLatestEventLine });

      if (prevState.seed === current.seed && prevState.floor === current.floor) {
        sameFloorMoveSteps += 1;
        if (prevState.party === current.party && vm.party === prevVm.party) {
          partyRefReuseHits += 1;
        }
        if (prevState.relics === current.relics && vm.relics === prevVm.relics) {
          relicsRefReuseHits += 1;
        }
        if (prevState.relics === current.relics && vm.relicSynergies === prevVm.relicSynergies) {
          synergyRefReuseHits += 1;
        }
        if (vm.dungeon.cells.length === prevVm.dungeon.cells.length) {
          for (let c = 0; c < vm.dungeon.cells.length; c += 1) {
            totalCellsChecked += 1;
            if (vm.dungeon.cells[c] === prevVm.dungeon.cells[c]) {
              totalCellsReused += 1;
            }
          }
        }
      }
      prevVm = vm;
    }

    expect(sameFloorMoveSteps).toBeGreaterThan(20);
    expect(partyRefReuseHits).toBeGreaterThan(15);
    expect(relicsRefReuseHits).toBeGreaterThan(15);
    expect(synergyRefReuseHits).toBeGreaterThan(15);
    const cellReuseRatio = totalCellsReused / Math.max(1, totalCellsChecked);
    expect(cellReuseRatio).toBeGreaterThan(0.8);
  });

  it('maintains 100% deep-equal ViewModel parity across battle steps, boss battles, and target cycling', () => {
    const battleTrace = collectBattleTrace(80, 20261210);
    expect(battleTrace.length).toBeGreaterThanOrEqual(40);

    let current = battleTrace[0]!;
    let selectedTarget: number | undefined = 0;
    const source = createLiveViewModelSource(() => current, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTarget,
    });

    let prevVm = source.getSnapshot();
    expect(prevVm).toEqual(
      projectRunStateToViewModel(current, {
        content: CONTENT_PACK,
        selectedTargetIndex: selectedTarget,
      }),
    );

    let relicRefReusedAcrossTurns = 0;
    for (let i = 1; i < battleTrace.length; i += 1) {
      const prevState = current;
      current = battleTrace[i]!;
      selectedTarget = i % 3 === 0 ? undefined : i % 2;

      const vm = source.getSnapshot();
      const fresh = projectRunStateToViewModel(current, {
        content: CONTENT_PACK,
        selectedTargetIndex: selectedTarget,
      });
      expect(vm).toEqual(fresh);

      if (prevState.relics === current.relics && vm.relics === prevVm.relics) {
        relicRefReusedAcrossTurns += 1;
      }
      prevVm = vm;
    }
    expect(relicRefReusedAcrossTurns).toBeGreaterThan(10);

    // Boss battle parity (descend to real Floor 3 boss floor and engage its Boss encounter)
    let bossFloorState = makeFullModeRun(3303, 8);
    for (let f = 1; f < 3; f += 1) {
      bossFloorState = step(
        {
          ...bossFloorState,
          dungeon: {
            ...bossFloorState.dungeon,
            stairsUnlocked: true,
            playerPos: { ...bossFloorState.dungeon.stairsPos },
          },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
    }
    const bossEnc = bossFloorState.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved,
    );
    expect(bossEnc).toBeDefined();
    if (bossEnc) {
      let walk: RunState = {
        ...bossFloorState,
        dungeon: {
          ...bossFloorState.dungeon,
          encounters: [bossEnc],
          shrines: [],
          sanctuaries: [],
          vaults: [],
          altars: [],
          eliteTrials: [],
          traps: [],
        },
      };
      for (let s = 0; s < 120 && walk.phase === 'explore'; s += 1) {
        const dir = findNextStepDirection(walk.dungeon, bossEnc.pos);
        if (dir === null) break;
        walk = step(walk, { type: 'move', dir }, CONTENT_PACK);
      }
      expect(walk.phase).toBe('battle');
      expect(walk.battle?.bossState).toBeDefined();
      current = walk;
      for (const target of [0, 1, undefined] as const) {
        selectedTarget = target;
        const vm = source.getSnapshot();
        expect(vm).toEqual(
          projectRunStateToViewModel(current, {
            content: CONTENT_PACK,
            selectedTargetIndex: target,
          }),
        );
        expect(vm.battle?.bossStage).toBeDefined();
      }
      // Step 2 real turns inside the boss battle and verify parity
      for (let t = 0; t < 2 && current.phase === 'battle'; t += 1) {
        current = step(current, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
        selectedTarget = t % 2;
        expect(source.getSnapshot()).toEqual(
          projectRunStateToViewModel(current, {
            content: CONTENT_PACK,
            selectedTargetIndex: selectedTarget,
          }),
        );
      }
    }
  });

  it('maintains 100% parity across sanctuary, vault, altar, shrine, battleReward, eliteTrial, secretRoom, and codex updates', () => {
    const base = makeFullModeRun(777, 4);
    let current: RunState = base;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    const assertParity = (state: RunState): void => {
      current = state;
      const vm = source.getSnapshot();
      const fresh = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      expect(vm).toEqual(fresh);
    };

    assertParity(base);

    // 1. Shrine offer & Battle reward offer
    const offerRelicIds = CONTENT_PACK.relics.slice(6, 9).map((r) => r.id);
    assertParity({
      ...base,
      pendingShrineOffer: {
        shrineId: 'shrine_test_1',
        relicIds: offerRelicIds,
      },
    });
    assertParity({
      ...base,
      pendingShrineOffer: null,
      pendingBattleReward: {
        encounterId: 'enc_elite_1',
        source: 'elite',
        relicIds: offerRelicIds,
      },
    });

    // 2. Sanctuary prompt
    const firstSanctuary = base.dungeon.sanctuaries?.[0];
    if (firstSanctuary) {
      assertParity({
        ...base,
        pendingSanctuaryId: firstSanctuary.id,
      });
    }

    // 3. Vault prompt
    const firstVault = base.dungeon.vaults?.[0];
    if (firstVault) {
      assertParity({
        ...base,
        pendingVaultId: firstVault.id,
      });
    }

    // 4. Altar offer
    const firstAltar = base.dungeon.altars?.[0];
    if (firstAltar) {
      assertParity({
        ...base,
        pendingAltarId: firstAltar.id,
      });
    }

    // 5. Elite trial offer
    const firstTrial = base.dungeon.eliteTrials?.[0];
    if (firstTrial) {
      assertParity({
        ...base,
        pendingEliteTrialId: firstTrial.id,
      });
    }

    // 6. Secret room revealed & claimed transitions
    if (base.dungeon.secretRooms && base.dungeon.secretRooms.length > 0) {
      const sr = base.dungeon.secretRooms[0]!;
      const revealedExplored = base.dungeon.explored.slice();
      const srIdx = sr.pos.y * base.dungeon.width + sr.pos.x;
      revealedExplored[srIdx] = true;
      assertParity({
        ...base,
        dungeon: {
          ...base.dungeon,
          explored: revealedExplored,
          secretRooms: [{ ...sr, revealed: true, claimed: false }, ...base.dungeon.secretRooms.slice(1)],
        },
      });
      assertParity({
        ...base,
        dungeon: {
          ...base.dungeon,
          explored: revealedExplored,
          secretRooms: [{ ...sr, revealed: true, claimed: true }, ...base.dungeon.secretRooms.slice(1)],
        },
      });
    }

    // 7. Codex discovery + pact progression
    const extraSpecies = CONTENT_PACK.species.find(
      (sp) => !Object.prototype.hasOwnProperty.call(base.codex.entries, sp.id),
    );
    if (extraSpecies) {
      assertParity({
        ...base,
        codex: {
          ...base.codex,
          pactedSpeciesCount: base.codex.pactedSpeciesCount + 1,
          entries: {
            ...base.codex.entries,
            [extraSpecies.id]: {
              speciesId: extraSpecies.id,
              seenCount: 2,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
        },
      });
    }
  });

  it('never serves stale ViewModel fields on in-place mutations, cross-phase relic gain, mode flips, or ContentPack swaps', () => {
    const initial = makeFullModeRun(9901, 4);
    // Clone mutable arrays/objects so we can deliberately mutate in place
    const mutableRelics: {
      id: string;
      active: boolean;
      charges: number;
      maxCharges: number | null;
      triggeredCount: number;
    }[] = initial.relics.map((r) => ({
      id: r.id,
      active: r.active,
      charges: r.charges,
      maxCharges: r.maxCharges,
      triggeredCount: r.triggeredCount,
    }));
    const mutableMembers = initial.party.members.map((m) => ({
      ...m,
      statuses: m.statuses.map((st) => ({ ...st })),
      affixes: [...m.affixes],
      skillIds: [...m.skillIds],
    }));
    let current: RunState = {
      ...initial,
      relics: mutableRelics,
      party: { ...initial.party, members: mutableMembers },
    };
    const adapterOptions: { content?: ContentPack } = { content: CONTENT_PACK };
    const source = createLiveViewModelSource(() => current, adapterOptions);

    const vm0 = source.getSnapshot();
    expect(vm0).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 1. In-place mutation of a RelicInstance (`active` + `charges`) with a new outer RunState wrapper
    mutableRelics[0]!.active = false;
    mutableRelics[0]!.charges = 3;
    current = { ...current, tick: current.tick + 1 };
    const vmRelicMutated = source.getSnapshot();
    expect(vmRelicMutated).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));
    expect(vmRelicMutated.relics[0]?.active).toBe(false);
    expect(vmRelicMutated.relics[0]?.charges).toBe(3);

    // 2. In-place `push` onto the SAME `relics` array
    const extraRelic = CONTENT_PACK.relics[10]!;
    mutableRelics.push({
      id: extraRelic.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });
    current = { ...current, tick: current.tick + 1 };
    const vmRelicPushed = source.getSnapshot();
    expect(vmRelicPushed).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));
    expect(vmRelicPushed.relics.length).toBe(mutableRelics.length);

    // 3. In-place mutation of party member fields (`hp`, `charge`, `statuses`, `statuses[0].stacks`, `affixes`, `skillIds`)
    const m0 = mutableMembers[0]!;
    m0.hp = Math.max(1, m0.hp - 15);
    m0.charge += 2;
    m0.statuses.push({ id: 'corrode', stacks: 2, duration: 2 });
    current = { ...current, tick: current.tick + 1 };
    const vmMemberMutated = source.getSnapshot();
    expect(vmMemberMutated).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));
    expect(vmMemberMutated.party[0]?.hp).toBe(m0.hp);
    expect(vmMemberMutated.party[0]?.charge).toBe(m0.charge);

    // In-place mutation of status stack count inside the SAME status object
    m0.statuses[0]!.stacks = 5;
    current = { ...current, tick: current.tick + 1 };
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // In-place mutation of member affixes & skillIds
    const sampleAffix = CONTENT_PACK.affixes[0]!.id;
    m0.affixes.push(sampleAffix);
    m0.skillIds[0] = 'basic_strike';
    current = { ...current, tick: current.tick + 1 };
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 4. Cross-phase relic gain: explore -> battle (gain Ember synergy relics) -> back to explore
    const emberSynergyRelics: RelicInstance[] = CONTENT_PACK.relics
      .filter((r) => r.synergyTags?.includes('ember'))
      .slice(0, 3)
      .map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      }));
    const battleTrace = collectBattleTrace(5, 8801);
    const sampleBattle = battleTrace[0]!;
    current = { ...sampleBattle, relics: emberSynergyRelics, relicSynergyMode: true };
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // Return to explore with the SAME party ref as before battle, but with the NEW ember synergy relics!
    current = {
      ...initial,
      party: { ...initial.party, members: mutableMembers },
      relics: emberSynergyRelics,
      relicSynergyMode: true,
      tick: current.tick + 10,
    };
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 5. Toggle `relicSynergyMode` off -> on
    current = { ...current, relicSynergyMode: false, tick: current.tick + 1 };
    const vmSynergyOff = source.getSnapshot();
    expect(vmSynergyOff.relicSynergies).toBeUndefined();
    expect(vmSynergyOff).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    current = { ...current, relicSynergyMode: true, tick: current.tick + 1 };
    const vmSynergyOn = source.getSnapshot();
    expect(vmSynergyOn.relicSynergies).toBeDefined();
    expect(vmSynergyOn).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 6. In-place dungeon tile & fog mutation on a new dungeon wrapper
    const mutTiles = [...current.dungeon.tiles];
    const mutVisible = [...current.dungeon.visible];
    const mutExplored = [...current.dungeon.explored];
    mutTiles[0] = mutTiles[0] === 'wall' ? 'floor' : 'wall';
    mutVisible[0] = !mutVisible[0];
    mutExplored[0] = true;
    current = {
      ...current,
      dungeon: {
        ...current.dungeon,
        tiles: mutTiles,
        visible: mutVisible,
        explored: mutExplored,
      },
      tick: current.tick + 1,
    };
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }));

    // 7. Swap ContentPack -> invalidates ContentIndex, relics, party, codex
    const trimmedPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.slice(0, 10),
      relics: CONTENT_PACK.relics.slice(0, 6),
    };
    adapterOptions.content = trimmedPack;
    expect(source.getSnapshot()).toEqual(projectRunStateToViewModel(current, { content: trimmedPack }));

    // 8. Authoritative field-by-field parity vs sim `evaluateRelicSynergies` across all 8 tags x 2 tiers + edge cases
    expect(evaluateRelicSynergiesReadOnly([], CONTENT_PACK)).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);
    expect(evaluateRelicSynergiesReadOnly(emberSynergyRelics, undefined)).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);
    expect(evaluateRelicSynergiesReadOnly(emberSynergyRelics, null as unknown as ContentPack)).toEqual(
      EMPTY_RELIC_SYNERGY_EVALUATION,
    );

    const makeRelic = (id: string, active = true): RelicInstance => ({
      id,
      active,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    });

    for (const tag of RELIC_SYNERGY_TAGS) {
      const tagged = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes(tag));
      expect(tagged.length).toBeGreaterThanOrEqual(3);
      for (const tierCount of [1, 2, 3] as const) {
        const insts = tagged.slice(0, tierCount).map((r) => makeRelic(r.id));
        const actual = evaluateRelicSynergiesReadOnly(insts, CONTENT_PACK);
        const expected = evaluateRelicSynergies(insts, CONTENT_PACK);
        expect(actual).toEqual(expected);
        expect(actual.counts).toEqual(expected.counts);
        expect(actual.activeTiers).toEqual(expected.activeTiers);
        expect(actual.bonuses).toEqual(expected.bonuses);
      }
      expect(getRelicSynergyTier1BonusSummary(tag).length).toBeGreaterThan(0);
    }

    // Edge cases: duplicate tag on single relic, unknown tag, duplicate relic id, inactive relic
    const baseRelicDef = CONTENT_PACK.relics[0]!;
    const syntheticRelics: RelicDef[] = [
      { ...baseRelicDef, id: 'syn_dup_tag', synergyTags: ['ember', 'ember', 'unknown_tag_xyz' as unknown as RelicSynergyTag] },
      { ...baseRelicDef, id: 'syn_ember_2', synergyTags: ['ember'] },
      { ...baseRelicDef, id: 'syn_ember_3', synergyTags: ['ember'] },
    ];
    const syntheticPack: ContentPack = { ...CONTENT_PACK, relics: syntheticRelics };
    const edgeCases: readonly (readonly RelicInstance[])[] = [
      [makeRelic('syn_dup_tag')], // single relic with ['ember','ember','unknown'] => count 1, no tier
      [makeRelic('syn_dup_tag'), makeRelic('syn_dup_tag')], // duplicate relic.id => deduplicated to count 1
      [makeRelic('syn_dup_tag'), makeRelic('syn_ember_2', false)], // inactive relic ignored => count 1
      [makeRelic('syn_dup_tag'), makeRelic('syn_ember_2'), makeRelic('syn_ember_3', false)], // tier 1
      [makeRelic('syn_dup_tag'), makeRelic('syn_ember_2'), makeRelic('syn_ember_3')], // tier 2
    ];
    for (const insts of edgeCases) {
      expect(evaluateRelicSynergiesReadOnly(insts, syntheticPack)).toEqual(
        evaluateRelicSynergies(insts, syntheticPack),
      );
    }
  });

  it('handles null/non-object content, malformed/sparse state slices, non-frozen ContentPack in-place mutation, and full relic/party/dungeon field flips', () => {
    const base = makeFullModeRun(4404, 4);

    // 1. Null / undefined / non-object content must never throw in projectRunStateToViewModel or createLiveViewModelSource
    const badContents: readonly unknown[] = [undefined, null, 42, 'bad-pack', []];
    for (const bad of badContents) {
      const asPack = bad as unknown as ContentPack;
      const direct = projectRunStateToViewModel(base, { content: asPack });
      const liveSrc = createLiveViewModelSource(() => base, { content: asPack });
      expect(liveSrc.getSnapshot()).toEqual(direct);
    }

    // 2. Malformed / non-array / sparse relics & party members + externally polluted dungeon.cells
    const sparseRelics: RelicInstance[] = [];
    sparseRelics[1] = base.relics[0]!;
    const sparseMembers = [] as unknown as RunState['party']['members'];
    (sparseMembers as unknown[])[1] = base.party.members[0]!;
    const malformedStates: readonly RunState[] = [
      { ...base, relics: null as unknown as RunState['relics'] },
      { ...base, relics: {} as unknown as RunState['relics'] },
      { ...base, relics: sparseRelics },
      { ...base, party: { ...base.party, members: null as unknown as RunState['party']['members'] } },
      { ...base, party: { ...base.party, members: sparseMembers } },
    ];
    let curBad: RunState = malformedStates[0]!;
    const badSrc = createLiveViewModelSource(() => curBad, { content: CONTENT_PACK });
    for (const st of malformedStates) {
      curBad = st;
      expect(badSrc.getSnapshot()).toEqual(projectRunStateToViewModel(st, { content: CONTENT_PACK }));
    }

    // Pollute returned dungeon.cells[0] = undefined externally -> next dungeon projection must not throw (P2 #5)
    let curPolluted: RunState = base;
    const pollSrc = createLiveViewModelSource(() => curPolluted, { content: CONTENT_PACK });
    const vmPoll0 = pollSrc.getSnapshot();
    (vmPoll0.dungeon.cells as unknown[])[0] = undefined;
    curPolluted = {
      ...base,
      dungeon: { ...base.dungeon, tiles: [...base.dungeon.tiles] },
      tick: base.tick + 1,
    };
    expect(pollSrc.getSnapshot()).toEqual(projectRunStateToViewModel(curPolluted, { content: CONTENT_PACK }));

    // 3. Non-frozen ContentPack same-length replace & in-place field mutation (P1 #2)
    const mutableRelicDefs: {
      -readonly [K in keyof RelicDef]: RelicDef[K];
    }[] = CONTENT_PACK.relics.slice(0, 6).map((r) => ({
      ...r,
      synergyTags: r.synergyTags ? [...r.synergyTags] : [],
    }));
    const mutableSpeciesDefs = CONTENT_PACK.species.map((s) => ({ ...s }));
    const mutableEncounters = CONTENT_PACK.encounters.map((e) => ({ ...e }));
    const mutablePack: ContentPack = {
      ...CONTENT_PACK,
      species: mutableSpeciesDefs,
      relics: mutableRelicDefs,
      encounters: mutableEncounters,
    };
    const packState: RunState = {
      ...base,
      relics: [
        { id: mutableRelicDefs[0]!.id, active: true, charges: 1, maxCharges: 3, triggeredCount: 0 },
        { id: mutableRelicDefs[1]!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      relicSynergyMode: true,
    };
    const packSrc = createLiveViewModelSource(() => packState, { content: mutablePack });
    expect(packSrc.getSnapshot()).toEqual(projectRunStateToViewModel(packState, { content: mutablePack }));

    // 3a. Same-length replace of pack.relics[0] (same pack, same relics array ref, same length!)
    mutableRelicDefs[0] = {
      ...mutableRelicDefs[0]!,
      name: '原地替换遗物',
      synergyTags: ['ember'],
    };
    mutableRelicDefs[1] = {
      ...mutableRelicDefs[1]!,
      synergyTags: ['ember'],
    };
    const afterRelicReplaceDirect = projectRunStateToViewModel(packState, { content: mutablePack });
    const afterRelicReplaceLive = packSrc.getSnapshot();
    expect(afterRelicReplaceLive).toEqual(afterRelicReplaceDirect);
    expect(afterRelicReplaceLive.relics[0]?.name).toBe('原地替换遗物');
    expect(afterRelicReplaceLive.relicSynergies?.some((b) => b.tag === 'ember' && b.tier === 1)).toBe(true);

    // 3b. In-place mutation of pack.relics[0].synergyTags array ref & element (same relic object ref!)
    mutableRelicDefs[0]!.synergyTags = ['corrode'];
    mutableRelicDefs[1]!.synergyTags = ['corrode'];
    expect(packSrc.getSnapshot()).toEqual(projectRunStateToViewModel(packState, { content: mutablePack }));
    expect(packSrc.getSnapshot().relicSynergies?.some((b) => b.tag === 'corrode' && b.tier === 1)).toBe(true);

    (mutableRelicDefs[0]!.synergyTags as RelicSynergyTag[])[0] = 'echo';
    (mutableRelicDefs[1]!.synergyTags as RelicSynergyTag[])[0] = 'echo';
    expect(packSrc.getSnapshot()).toEqual(projectRunStateToViewModel(packState, { content: mutablePack }));
    expect(packSrc.getSnapshot().relicSynergies?.some((b) => b.tag === 'echo' && b.tier === 1)).toBe(true);

    // 3c. In-place species name & encounter floorMin mutation
    const leadSpecies = mutableSpeciesDefs.find((s) => s.id === packState.party.members[0]!.speciesId);
    if (leadSpecies) {
      leadSpecies.name = '原地改名夜兽';
      expect(packSrc.getSnapshot()).toEqual(projectRunStateToViewModel(packState, { content: mutablePack }));
      expect(packSrc.getSnapshot().party[0]?.name).toBe('原地改名夜兽');
    }
    if (mutableEncounters[0]) {
      mutableEncounters[0].floorMin = 2;
      expect(packSrc.getSnapshot()).toEqual(projectRunStateToViewModel(packState, { content: mutablePack }));
    }

    // 4. Exhaustive RelicInstance & explorePartyCache field mutations
    const mutRelics: { id: string; active: boolean; charges: number; maxCharges: number | null; triggeredCount: number }[] = [
      { id: CONTENT_PACK.relics[0]!.id, active: true, charges: 0, maxCharges: 2, triggeredCount: 0 },
      { id: CONTENT_PACK.relics[1]!.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const mutPartyMembers = base.party.members.map((m) => ({
      ...m,
      statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
      affixes: [...m.affixes],
      skillIds: [...m.skillIds],
    }));
    const mutParty = { ...base.party, members: mutPartyMembers, activeIndex: 0 };
    let mutState: RunState = { ...base, relics: mutRelics, party: mutParty };
    const mutSrc = createLiveViewModelSource(() => mutState, { content: CONTENT_PACK });
    const assertMutParity = (): void => {
      mutState = { ...mutState, tick: mutState.tick + 1 };
      expect(mutSrc.getSnapshot()).toEqual(projectRunStateToViewModel(mutState, { content: CONTENT_PACK }));
    };
    assertMutParity();

    // Relic maxCharges, id, and same-length replacement
    mutRelics[0]!.maxCharges = null;
    assertMutParity();
    mutRelics[0]!.id = CONTENT_PACK.relics[2]!.id;
    assertMutParity();
    mutRelics[0] = { id: CONTENT_PACK.relics[3]!.id, active: true, charges: 1, maxCharges: 4, triggeredCount: 0 };
    assertMutParity();

    // Every explorePartyCache member field: def (with corrode stacks!), maxHp, shield, weakness, hostility, maxCharge, spd, row, clan, element, statuses[0].duration, activeIndex
    const p0 = mutPartyMembers[0]!;
    p0.def += 12;
    assertMutParity();
    p0.maxHp += 30;
    assertMutParity();
    p0.shield += 15;
    assertMutParity();
    p0.weakness += 2;
    assertMutParity();
    p0.hostility += 9;
    assertMutParity();
    p0.maxCharge += 2;
    assertMutParity();
    p0.spd += 5;
    assertMutParity();
    p0.row = p0.row === 'front' ? 'back' : 'front';
    assertMutParity();
    p0.clan = p0.clan === 'ember' ? 'seal' : 'ember';
    assertMutParity();
    p0.element = p0.element === 'fire' ? 'water' : 'fire';
    assertMutParity();
    p0.statuses[0]!.duration = 1;
    assertMutParity();
    mutParty.activeIndex = 1;
    assertMutParity();

    // 5. projectDungeon width/height swap (same totalCells), chasing, marker, hasLantern, isCorridor flips
    const makeSmallDungeon = (
      width: number,
      height: number,
      overrides?: Partial<DungeonFloor>,
    ): DungeonFloor => {
      const total = width * height;
      const tiles: DungeonFloor['tiles'] = Array.from({ length: total }, (_, idx) =>
        idx === 0 ? 'wall' : idx === 5 ? 'floor' : 'floor',
      );
      const visible = Array.from({ length: total }, () => true);
      const explored = Array.from({ length: total }, () => true);
      return {
        ...base.dungeon,
        width,
        height,
        tiles,
        visible,
        explored,
        rooms: [{ id: 0, kind: 'spawn', x: 0, y: 1, width: 2, height: 1, center: { x: 0, y: 1 } }],
        playerPos: { x: 1, y: 1 },
        stairsPos: { x: width - 1, y: height - 1 },
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [],
        altars: [],
        eliteTrials: [],
        secretRooms: [],
        ...overrides,
      };
    };

    const dungeonVariants: readonly DungeonFloor[] = [
      makeSmallDungeon(4, 3),
      // Width/height swap with identical totalCells (12 === 12)
      makeSmallDungeon(3, 4),
      // chasing: false -> true -> false + marker encounter -> boss -> relic -> none
      makeSmallDungeon(3, 4, {
        encounters: [
          { id: 'e1', speciesId: 'echo_eave', pos: { x: 1, y: 2 }, tier: 'common', aiState: 'idle', aggroRadius: 4, resolved: false },
        ],
      }),
      makeSmallDungeon(3, 4, {
        encounters: [
          { id: 'e1', speciesId: 'echo_eave', pos: { x: 1, y: 2 }, tier: 'boss', aiState: 'chasing', aggroRadius: 4, resolved: false },
        ],
      }),
      makeSmallDungeon(3, 4, {
        shrines: [{ id: 'sh1', pos: { x: 1, y: 2 }, claimed: false }],
      }),
      // hasLantern flip (move room top-wall) & isCorridor flip ('floor' -> 'corridor')
      makeSmallDungeon(3, 4, {
        tiles: Array.from({ length: 12 }, (_, idx) => (idx === 0 || idx === 1 ? 'wall' : idx === 5 ? 'corridor' : 'floor')),
        rooms: [{ id: 0, kind: 'spawn', x: 1, y: 1, width: 1, height: 1, center: { x: 1, y: 1 } }],
      }),
    ];
    let dState: RunState = { ...base, dungeon: dungeonVariants[0]! };
    const dSrc = createLiveViewModelSource(() => dState, { content: CONTENT_PACK });
    for (let i = 0; i < dungeonVariants.length; i += 1) {
      dState = { ...base, dungeon: dungeonVariants[i]!, tick: base.tick + i + 1 };
      expect(dSrc.getSnapshot()).toEqual(projectRunStateToViewModel(dState, { content: CONTENT_PACK }));
    }
  });

  it('invalidates cached ContentIndex & ViewModel on in-place mutations to skills, affixes, species, relics, and shallow-frozen custom ContentPacks (Audit P1 #1)', () => {
    type DeepMutable<T> = T extends readonly (infer U)[]
      ? DeepMutable<U>[]
      : T extends object
        ? { -readonly [K in keyof T]: DeepMutable<T[K]> }
        : T;

    const battleTrace = collectBattleTrace(3, 9912);
    expect(battleTrace.length).toBeGreaterThan(0);
    const baseBattle = battleTrace[0]!;
    const lead = baseBattle.party.members[0]!;
    const leadAffixId = CONTENT_PACK.affixes[0]!.id;
    const state: RunState = {
      ...baseBattle,
      party: {
        ...baseBattle.party,
        members: baseBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, affixes: [leadAffixId] } : m,
        ),
      },
      relics: [
        { id: CONTENT_PACK.relics[0]!.id, active: true, charges: 1, maxCharges: 3, triggeredCount: 0 },
      ],
    };

    const mutablePack = structuredClone(CONTENT_PACK) as DeepMutable<ContentPack>;
    const src = createLiveViewModelSource(() => state, { content: mutablePack });

    const assertMutableParity = (): ReturnType<typeof src.getSnapshot> => {
      const live = src.getSnapshot();
      const fresh = projectRunStateToViewModel(state, { content: mutablePack });
      expect(live).toEqual(fresh);
      return live;
    };

    // Warm caches on mutablePack
    assertMutableParity();

    // 1. skills: mutate name, description, trigger, cost, rowTarget, target, element, effects, power, chargeGain
    const leadSkillId = lead.skillIds[0]!;
    const mutSkill = mutablePack.skills.find((sk) => sk.id === leadSkillId)!;
    expect(mutSkill).toBeDefined();

    mutSkill.name = '原地改名技能';
    const vmSkillName = assertMutableParity();
    expect(vmSkillName.party[0]?.skills?.[0]?.name).toBe('原地改名技能');

    mutSkill.description = '原地修改技能描述文本';
    assertMutableParity();

    mutSkill.power = (mutSkill.power ?? 100) + 45;
    assertMutableParity();

    mutSkill.chargeGain = (mutSkill.chargeGain ?? 0) + 2;
    assertMutableParity();

    mutSkill.cost.amount += 1;
    assertMutableParity();

    mutSkill.element = mutSkill.element === 'fire' ? 'water' : 'fire';
    assertMutableParity();

    mutSkill.target = mutSkill.target === 'enemy_all' ? 'enemy_active' : 'enemy_all';
    assertMutableParity();

    mutSkill.rowTarget = mutSkill.rowTarget === 'back' ? 'front' : 'back';
    assertMutableParity();

    if (mutSkill.effects && mutSkill.effects.length > 0) {
      mutSkill.effects = [...mutSkill.effects, { kind: 'shield', power: 9 }];
    } else {
      mutSkill.effects = [{ kind: 'shield', power: 9 }];
    }
    assertMutableParity();

    mutSkill.trigger = mutSkill.trigger === 'active' ? 'on_turn_end' : 'active';
    assertMutableParity();

    // 2. affixes: mutate name, description, statMod, effects, downside
    const mutAffix = mutablePack.affixes.find((af) => af.id === leadAffixId)!;
    expect(mutAffix).toBeDefined();

    mutAffix.name = '原地改名词缀';
    const vmAffixName = assertMutableParity();
    expect(vmAffixName.party[0]?.affixes[0]?.name).toBe('原地改名词缀');

    mutAffix.description = '原地修改词缀说明';
    assertMutableParity();

    mutAffix.statMod = { ...(mutAffix.statMod ?? {}), atkBp: 1200 };
    assertMutableParity();

    mutAffix.effects = [{ hook: 'on_battle_start', op: { op: 'add_shield', amount: 8, target: 'self' } }];
    assertMutableParity();

    mutAffix.downside = { hook: 'on_turn_end', op: { op: 'drain_hp_bp', value: 500, target: 'self' } };
    assertMutableParity();

    // 3. species: mutate clan, element, rarity, description, baseStats, skillIds, bondCondition, basePactBp
    const mutSpecies = mutablePack.species.find((sp) => sp.id === lead.speciesId)!;
    expect(mutSpecies).toBeDefined();

    mutSpecies.description = '原地修改兽谱志怪录描述（弱点：惧烈焰）';
    const vmSpeciesDesc = assertMutableParity();
    expect(vmSpeciesDesc.codex.entries.find((e) => e.speciesId === lead.speciesId)?.lore).toBe(
      mutSpecies.description,
    );

    mutSpecies.clan = mutSpecies.clan === 'ember' ? 'seal' : 'ember';
    assertMutableParity();

    mutSpecies.element = mutSpecies.element === 'fire' ? 'water' : 'fire';
    assertMutableParity();

    mutSpecies.rarity = mutSpecies.rarity === 'rare' ? 'common' : 'rare';
    assertMutableParity();

    mutSpecies.baseStats.maxHp += 25;
    assertMutableParity();

    const altSkillId = mutablePack.skills.find((sk) => sk.id !== mutSpecies.skillIds[0])!.id;
    mutSpecies.skillIds[0] = altSkillId;
    assertMutableParity();

    mutSpecies.bondCondition = { kind: 'hp_below_pct', value: 45 };
    assertMutableParity();

    mutSpecies.basePactBp = (mutSpecies.basePactBp ?? 2500) + 600;
    assertMutableParity();

    // 4. relics: mutate effects, downside (affects battle pact/damage projection), and rarity (affects pendingVault projection)
    const mutRelic = mutablePack.relics.find((rl) => rl.id === state.relics[0]!.id)!;
    expect(mutRelic).toBeDefined();

    mutRelic.effects = [{ hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: 1500 } }];
    assertMutableParity();

    mutRelic.downside = { hook: 'on_pact_calc', op: { op: 'modify_pact_bp', value: -400 } };
    assertMutableParity();

    // Vault prompt directly projects `relic.rarity` into `hasUnownedHighTierRelic` / `hasUnownedCommonRelic`
    const vaultBase = makeFullModeRun(9913, 0);
    const firstVault = vaultBase.dungeon.vaults?.[0];
    expect(firstVault).toBeDefined();
    if (firstVault) {
      const vaultMutablePack = structuredClone(CONTENT_PACK) as DeepMutable<ContentPack>;
      vaultMutablePack.relics = [{ ...vaultMutablePack.relics[0]!, rarity: 'common' }];
      const vaultState: RunState = {
        ...vaultBase,
        relics: [],
        pendingVaultId: firstVault.id,
      };
      const vaultSrc = createLiveViewModelSource(() => vaultState, { content: vaultMutablePack });
      const vaultVm0 = vaultSrc.getSnapshot();
      expect(vaultVm0).toEqual(projectRunStateToViewModel(vaultState, { content: vaultMutablePack }));
      expect(vaultVm0.pendingVault?.hasUnownedCommonRelic).toBe(true);
      expect(vaultVm0.pendingVault?.hasUnownedHighTierRelic).toBe(false);

      vaultMutablePack.relics[0]!.rarity = 'rare';
      const vaultVm1 = vaultSrc.getSnapshot();
      expect(vaultVm1).toEqual(projectRunStateToViewModel(vaultState, { content: vaultMutablePack }));
      expect(vaultVm1.pendingVault?.hasUnownedCommonRelic).toBe(false);
      expect(vaultVm1.pendingVault?.hasUnownedHighTierRelic).toBe(true);
    }

    // 5. Shallow-frozen pack with mutable nested entries must NOT fool the immutable fast-path
    const shallowMutableSkills = structuredClone(CONTENT_PACK.skills) as DeepMutable<ContentPack['skills']>;
    const shallowFrozenPack = Object.freeze({
      ...CONTENT_PACK,
      skills: shallowMutableSkills,
    }) as ContentPack;
    const shallowSrc = createLiveViewModelSource(() => state, { content: shallowFrozenPack });
    expect(shallowSrc.getSnapshot()).toEqual(
      projectRunStateToViewModel(state, { content: shallowFrozenPack }),
    );
    const shallowSkill = shallowMutableSkills.find((sk) => sk.id === leadSkillId)!;
    shallowSkill.name = '浅冻结嵌套改名技能';
    const shallowAfter = shallowSrc.getSnapshot();
    expect(shallowAfter).toEqual(projectRunStateToViewModel(state, { content: shallowFrozenPack }));
    expect(shallowAfter.party[0]?.skills?.[0]?.name).toBe('浅冻结嵌套改名技能');
  });

  it('deep-freezes standard CONTENT_PACK and keeps repeated same-state getSnapshot() strictly O(1) without 5-table rescans (Audit P2 #2)', () => {
    // 1. Standard CONTENT_PACK and nested tables/defs must be deeply frozen
    expect(Object.isFrozen(CONTENT_PACK)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.species)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.species[0])).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.species[0]!.baseStats)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.species[0]!.skillIds)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.skills)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.skills[0])).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.skills[0]!.cost)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.affixes)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.affixes[0])).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.relics)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.relics[0])).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.encounters)).toBe(true);
    expect(Object.isFrozen(CONTENT_PACK.encounters[0])).toBe(true);

    // 2. Repeated same-state getSnapshot() with standard CONTENT_PACK must hit O(1) fast-path
    const state = makeFullModeRun(5202, 6);
    const frozenSrc = createLiveViewModelSource(() => state, { content: CONTENT_PACK });
    const firstVm = frozenSrc.getSnapshot();

    // Warmup
    for (let i = 0; i < 2000; i += 1) {
      expect(frozenSrc.getSnapshot()).toBe(firstVm);
    }

    const FROZEN_ITERS = 20_000;
    const tFrozen0 = performance.now();
    for (let i = 0; i < FROZEN_ITERS; i += 1) {
      if (frozenSrc.getSnapshot() !== firstVm) {
        throw new Error('Expected exact cached UiViewModel reference');
      }
    }
    const frozenMs = performance.now() - tFrozen0;

    // Compare against a fully mutable deep-clone pack (which must validate contents)
    const mutablePack = structuredClone(CONTENT_PACK) as ContentPack;
    const mutableSrc = createLiveViewModelSource(() => state, { content: mutablePack });
    const mutableVm = mutableSrc.getSnapshot();
    const MUTABLE_ITERS = 30;
    const tMutable0 = performance.now();
    for (let i = 0; i < MUTABLE_ITERS; i += 1) {
      if (mutableSrc.getSnapshot() !== mutableVm) {
        throw new Error('Expected cached UiViewModel for unchanged mutable pack');
      }
    }
    const mutableMs = performance.now() - tMutable0;

    const frozenUsPerCall = (frozenMs * 1000) / FROZEN_ITERS;
    const mutableUsPerCall = (mutableMs * 1000) / MUTABLE_ITERS;

    // O(1) frozen fast-path should be orders of magnitude faster than mutable pack scan & sub-2us/call
    expect(frozenUsPerCall).toBeLessThan(2);
    expect(frozenUsPerCall).toBeLessThan(mutableUsPerCall / 5);
  });

  it('invalidates cachedCodexView when same-reference partyMembers mutates an uncovered species or its clan/element/affixes in place (Audit P2 #3)', () => {
    const base = makeFullModeRun(7303, 2);
    const mutableMembers = base.party.members.map((m) => ({
      ...m,
      affixes: [...m.affixes],
      skillIds: [...m.skillIds],
      statuses: m.statuses.map((st) => ({ ...st })),
    }));
    let current: RunState = {
      ...base,
      party: {
        ...base.party,
        members: mutableMembers,
      },
    };
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });

    const vm0 = source.getSnapshot();
    expect(vm0.codex).toEqual(projectRunStateToViewModel(current, { content: CONTENT_PACK }).codex);

    const assertCodexParity = (): ReturnType<typeof source.getSnapshot> => {
      // Keep the EXACT same `partyMembers` array reference; only replace outer RunState shell
      current = { ...current, tick: current.tick + 1 };
      expect(current.party.members).toBe(mutableMembers);
      const live = source.getSnapshot();
      const fresh = projectRunStateToViewModel(current, { content: CONTENT_PACK });
      expect(live.codex).toEqual(fresh.codex);
      expect(live).toEqual(fresh);
      return live;
    };

    // 1. Mutate speciesId in place to an uncovered species (not in CONTENT_PACK.species or codex.entries)
    mutableMembers[0]!.speciesId = 'uncovered_phantom_beast';
    const vmUncovered = assertCodexParity();
    expect(vmUncovered.codex).not.toBe(vm0.codex);
    expect(vmUncovered.codex.entries.some((e) => e.speciesId === 'uncovered_phantom_beast')).toBe(true);

    // 2. Mutate uncovered member's clan in place (same partyMembers array ref!)
    mutableMembers[0]!.clan = mutableMembers[0]!.clan === 'ember' ? 'seal' : 'ember';
    const vmClan = assertCodexParity();
    expect(vmClan.codex).not.toBe(vmUncovered.codex);
    expect(
      vmClan.codex.entries.find((e) => e.speciesId === 'uncovered_phantom_beast')?.clan,
    ).toBe(mutableMembers[0]!.clan);

    // 3. Mutate uncovered member's element in place (same partyMembers array ref!)
    mutableMembers[0]!.element = mutableMembers[0]!.element === 'fire' ? 'water' : 'fire';
    const vmElement = assertCodexParity();
    expect(vmElement.codex).not.toBe(vmClan.codex);
    expect(
      vmElement.codex.entries.find((e) => e.speciesId === 'uncovered_phantom_beast')?.element,
    ).toBe(mutableMembers[0]!.element);

    // 4. Mutate uncovered member's affixes array in place (same partyMembers & affixes refs!)
    const extraAffixId = CONTENT_PACK.affixes[0]!.id;
    mutableMembers[0]!.affixes.push(extraAffixId);
    const vmAffix = assertCodexParity();
    expect(vmAffix.codex).not.toBe(vmElement.codex);
    expect(
      vmAffix.codex.entries
        .find((e) => e.speciesId === 'uncovered_phantom_beast')
        ?.signatureAffixes.some((a) => a.id === extraAffixId),
    ).toBe(true);

    // 5. HP-only in-place mutation on the same uncovered member must STILL reuse cachedCodexView
    mutableMembers[0]!.hp = Math.max(1, mutableMembers[0]!.hp - 3);
    const vmHpOnly = assertCodexParity();
    expect(vmHpOnly.codex).toBe(vmAffix.codex);
  });

  it('delivers measurable micro-benchmark speedup on createLiveViewModelSource vs uncached fresh projection across 200 explore + 200 battle steps', () => {
    const exploreTrace = collectExploreTrace(200, 1512);
    const battleTrace = collectBattleTrace(200, 1612);
    expect(exploreTrace.length).toBe(200);
    expect(battleTrace.length).toBe(200);

    // Warmup V8 TurboFan
    {
      let warmCur = exploreTrace[0]!;
      const warmSrc = createLiveViewModelSource(() => warmCur, { content: CONTENT_PACK });
      for (let i = 0; i < 40; i += 1) {
        warmCur = exploreTrace[i]!;
        warmSrc.getSnapshot();
        projectRunStateToViewModel(warmCur, { content: CONTENT_PACK });
      }
      for (let i = 0; i < 40; i += 1) {
        warmCur = battleTrace[i]!;
        warmSrc.getSnapshot();
        projectRunStateToViewModel(warmCur, { content: CONTENT_PACK });
      }
    }

    // Measure live cached source across 200 explore + 200 battle steps
    let sinkLive = 0;
    const tLive0 = performance.now();
    {
      let cur = exploreTrace[0]!;
      const src = createLiveViewModelSource(() => cur, { content: CONTENT_PACK });
      for (let r = 0; r < 3; r += 1) {
        for (let i = 0; i < exploreTrace.length; i += 1) {
          cur = exploreTrace[i]!;
          const vm = src.getSnapshot();
          sinkLive += vm.dungeon.cells.length + vm.party.length;
        }
        for (let i = 0; i < battleTrace.length; i += 1) {
          cur = battleTrace[i]!;
          const vm = src.getSnapshot();
          sinkLive += vm.party.length + (vm.battle?.foes.length ?? 0);
        }
      }
    }
    const liveMs = performance.now() - tLive0;

    // Measure uncached projectRunStateToViewModel on the exact same workload
    let sinkDirect = 0;
    const tDirect0 = performance.now();
    for (let r = 0; r < 3; r += 1) {
      for (let i = 0; i < exploreTrace.length; i += 1) {
        const vm = projectRunStateToViewModel(exploreTrace[i]!, { content: CONTENT_PACK });
        sinkDirect += vm.dungeon.cells.length + vm.party.length;
      }
      for (let i = 0; i < battleTrace.length; i += 1) {
        const vm = projectRunStateToViewModel(battleTrace[i]!, { content: CONTENT_PACK });
        sinkDirect += vm.party.length + (vm.battle?.foes.length ?? 0);
      }
    }
    const directMs = performance.now() - tDirect0;

    expect(sinkLive).toBe(sinkDirect);
    // Live source must be meaningfully faster than full uncached projections (codex + dungeon + party + relics)
    expect(liveMs).toBeLessThan(directMs);
    // And total 1,200 live projections must comfortably complete well under 2 seconds
    expect(liveMs).toBeLessThan(2000);
  });
});
