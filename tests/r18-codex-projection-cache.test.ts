import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  step,
  type ContentPack,
  type Direction,
  type DungeonFloor,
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

const DEFAULT_CONTENT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function createContentRun(seed = 20261130): RunState {
  return createRun(seed, {
    starterParty: [...DEFAULT_CONTENT_STARTERS],
    content: CONTENT_PACK,
  });
}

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

/**
 * Picks a safe walkable neighbor tile that keeps the run in explore phase with `codex` unchanged.
 */
function pickSafeExploreMove(state: RunState): Direction | null {
  const { width, height, tiles, playerPos, encounters, sanctuaries, shrines } = state.dungeon;
  const blockedKeys = new Set<string>();
  for (const enc of encounters) {
    if (!enc.resolved) blockedKeys.add(`${enc.pos.x},${enc.pos.y}`);
  }
  for (const sanc of sanctuaries ?? []) {
    if (!sanc.used) blockedKeys.add(`${sanc.pos.x},${sanc.pos.y}`);
  }
  for (const shrine of shrines ?? []) {
    if (!shrine.claimed) blockedKeys.add(`${shrine.pos.x},${shrine.pos.y}`);
  }

  for (const m of DIRECTIONS) {
    const nx = playerPos.x + m.dx;
    const ny = playerPos.y + m.dy;
    if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
    const tile = tiles[ny * width + nx];
    if (tile !== 'floor' && tile !== 'corridor') continue;
    if (blockedKeys.has(`${nx},${ny}`)) continue;
    const probe = step(state, { type: 'move', dir: m.dir }, CONTENT_PACK);
    if (probe.phase === 'explore' && probe.codex === state.codex) {
      return m.dir;
    }
  }
  return null;
}

/**
 * Walks a real CONTENT_PACK Floor 1 run directly into its nearest unresolved encounter
 * that contains an undiscovered species so entering battle updates `state.codex`.
 */
function walkIntoUnseenEncounter(initial: RunState): {
  readonly beforeBattle: RunState;
  readonly inBattle: RunState;
  readonly newlySeenSpeciesId: string;
} {
  let state = initial;
  const targetEnc =
    state.dungeon.encounters.find(
      (enc) =>
        !enc.resolved &&
        !Object.prototype.hasOwnProperty.call(state.codex.entries, enc.speciesId),
    ) ?? state.dungeon.encounters.find((enc) => !enc.resolved);
  if (!targetEnc) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }

  for (let i = 0; i < 80; i += 1) {
    const dir = findNextStepDirection(state.dungeon, targetEnc.pos);
    if (dir === null) break;
    const prev = state;
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      const newlySeen =
        next.battle?.enemies.find(
          (e) => !Object.prototype.hasOwnProperty.call(prev.codex.entries, e.speciesId),
        )?.speciesId ??
        next.battle?.enemies[0]?.speciesId ??
        targetEnc.speciesId;
      return { beforeBattle: prev, inBattle: next, newlySeenSpeciesId: newlySeen };
    }
    state = next;
  }
  throw new Error('Failed to reach Floor 1 encounter within 80 steps');
}

describe('R18 P1-6c: createLiveViewModelSource codex projection caching', () => {
  it('reuses the exact CodexView reference across 10 real CONTENT_PACK explore steps, waits, and UI toggles', () => {
    let run = createContentRun(20261130);
    let audioMuted = false;
    let selectedTargetIndex: number | undefined = undefined;

    const source = createLiveViewModelSource(() => run, {
      content: CONTENT_PACK,
      getAudioMuted: () => audioMuted,
      getSelectedTargetIndex: () => selectedTargetIndex,
    });

    const initialVm = source.getSnapshot();
    const initialCodex = initialVm.codex;
    expect(initialCodex.entries.length).toBe(CONTENT_PACK.species.length);
    expect(initialCodex).toEqual(
      projectRunStateToViewModel(run, { content: CONTENT_PACK }).codex,
    );

    let stepsExecuted = 0;
    for (let i = 0; i < 10; i += 1) {
      const safeDir = pickSafeExploreMove(run);
      const next =
        safeDir !== null
          ? step(run, { type: 'move', dir: safeDir }, CONTENT_PACK)
          : step(run, { type: 'wait' }, CONTENT_PACK);
      expect(next.phase).toBe('explore');
      expect(next.codex).toBe(run.codex);
      run = next;
      stepsExecuted += 1;

      // Flip audio & target selection between steps to confirm whisper/UI changes reuse codex.
      audioMuted = i % 2 === 1;
      selectedTargetIndex = i % 2 === 0 ? 0 : undefined;

      const vm = source.getSnapshot();
      expect(vm.codex).toBe(initialCodex);
    }

    expect(stepsExecuted).toBe(10);
    expect(source.getSnapshot().codex).toEqual(
      projectRunStateToViewModel(run, { content: CONTENT_PACK }).codex,
    );
  });

  it('invalidates on newly seen encounter species and then reuses CodexView across battle turns and Tab target switches', () => {
    let run = createContentRun(20261130);
    let selectedTargetIndex: number | undefined = 0;

    const source = createLiveViewModelSource(() => run, {
      content: CONTENT_PACK,
      getSelectedTargetIndex: () => selectedTargetIndex,
    });

    const { beforeBattle, inBattle, newlySeenSpeciesId } = walkIntoUnseenEncounter(run);

    run = beforeBattle;
    const preBattleVm = source.getSnapshot();
    expect(preBattleVm.codex).toEqual(
      projectRunStateToViewModel(beforeBattle, { content: CONTENT_PACK }).codex,
    );

    // Entering battle discovers the wild enemy species via recordSpeciesSeen -> codex ref changes.
    run = inBattle;
    expect(inBattle.codex).not.toBe(beforeBattle.codex);
    const battleVm0 = source.getSnapshot();
    expect(battleVm0.codex).not.toBe(preBattleVm.codex);
    expect(battleVm0.codex).toEqual(
      projectRunStateToViewModel(inBattle, { content: CONTENT_PACK }).codex,
    );
    const seenCard = battleVm0.codex.entries.find((e) => e.speciesId === newlySeenSpeciesId);
    expect(seenCard?.discovered).toBe(true);

    // Tab target switch in battle MUST reuse cached CodexView.
    selectedTargetIndex = 1;
    const tabSwitchedVm = source.getSnapshot();
    expect(tabSwitchedVm.codex).toBe(battleVm0.codex);

    // A battle turn updates `state.party.members` (HP/charge/cooldown) without changing `state.codex`.
    const afterTurn = step(inBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterTurn.codex).toBe(inBattle.codex);
    run = afterTurn;
    const afterTurnVm = source.getSnapshot();
    expect(afterTurnVm.codex).toBe(battleVm0.codex);
    expect(afterTurnVm.codex).toEqual(
      projectRunStateToViewModel(afterTurn, { content: CONTENT_PACK }).codex,
    );

    // Real sim `attempt_pact` succeeding via `step()` updates `state.codex` -> immediate invalidation!
    const battle = inBattle.battle!;
    const enemy0 = battle.enemies[0]!;
    const readyToPactBase: RunState = {
      ...inBattle,
      battle: {
        ...battle,
        enemies: [{ ...enemy0, hp: 1, shield: 0, weakness: 5 }],
        enemyShieldBroken: true,
        brokenEnemyUids: [enemy0.uid],
        enemyAdvantageHits: 5,
        enemyAdvantageHitsByUid: { [enemy0.uid]: 5 },
      },
    };
    let pactedViaSim: RunState | null = null;
    for (let offset = 0; offset < 20; offset += 1) {
      const candidate: RunState = {
        ...readyToPactBase,
        rngState: [
          (readyToPactBase.rngState[0] + offset * 97 + 1) >>> 0,
          readyToPactBase.rngState[1],
          readyToPactBase.rngState[2],
          readyToPactBase.rngState[3],
        ],
      };
      const stepped = step(candidate, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      const resolved = stepped.lastEvents.find(
        (ev) => ev.type === 'pact_resolved' && ev.succeeded,
      );
      if (resolved) {
        pactedViaSim = stepped;
        break;
      }
    }
    expect(pactedViaSim).not.toBeNull();
    run = pactedViaSim!;
    expect(pactedViaSim!.codex).not.toBe(inBattle.codex);
    const pactedSimVm = source.getSnapshot();
    expect(pactedSimVm.codex).not.toBe(battleVm0.codex);
    expect(pactedSimVm.codex.boundSpeciesCount).toBe(battleVm0.codex.boundSpeciesCount + 1);
    expect(pactedSimVm.codex).toEqual(
      projectRunStateToViewModel(pactedViaSim!, { content: CONTENT_PACK }).codex,
    );
  });

  it('immediately invalidates on pact, affix discovery, codex ref changes, restart, and content pack swaps', () => {
    let run = createContentRun(20261130);
    const adapterOptions: { content?: ContentPack } = { content: CONTENT_PACK };
    const source = createLiveViewModelSource(() => run, adapterOptions);

    const vmStart = source.getSnapshot();
    const starterId = run.party.members[0]!.speciesId;
    const unboundSpecies = CONTENT_PACK.species.find(
      (sp) => !Object.prototype.hasOwnProperty.call(run.codex.entries, sp.id),
    );
    expect(unboundSpecies).toBeDefined();
    const targetSpeciesId = unboundSpecies!.id;
    const sampleAffix = CONTENT_PACK.affixes[0]!;

    // 1. Newly pacted species -> invalidates and matches fresh projection identically.
    const nextPactedCount = run.codex.pactedSpeciesCount + 1;
    const nextTotalCount = Math.max(run.codex.totalSpeciesCount, CONTENT_PACK.species.length);
    const nextBonusBp = Math.min(1000, Math.floor((nextPactedCount * 1000) / nextTotalCount));
    const pactedRun: RunState = {
      ...run,
      codex: {
        entries: {
          ...run.codex.entries,
          [targetSpeciesId]: {
            speciesId: targetSpeciesId,
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: nextPactedCount,
        totalSpeciesCount: nextTotalCount,
        globalBonusBp: nextBonusBp,
      },
      stats: {
        ...run.stats,
        newlyPactedSpeciesIds: [...run.stats.newlyPactedSpeciesIds, targetSpeciesId],
      },
    };
    run = pactedRun;
    const vmPacted = source.getSnapshot();
    expect(vmPacted.codex).not.toBe(vmStart.codex);
    expect(vmPacted.codex.boundSpeciesCount).toBe(nextPactedCount);
    expect(vmPacted.codex).toEqual(
      projectRunStateToViewModel(pactedRun, { content: CONTENT_PACK }).codex,
    );

    // 2. Newly discovered affix on an existing species -> invalidates and projects affix card.
    const starterEntry = pactedRun.codex.entries[starterId]!;
    const affixRun: RunState = {
      ...pactedRun,
      codex: {
        ...pactedRun.codex,
        entries: {
          ...pactedRun.codex.entries,
          [starterId]: {
            ...starterEntry,
            discoveredAffixes: [...starterEntry.discoveredAffixes, sampleAffix.id],
          },
        },
      },
    };
    run = affixRun;
    const vmAffix = source.getSnapshot();
    expect(vmAffix.codex).not.toBe(vmPacted.codex);
    const starterCard = vmAffix.codex.entries.find((e) => e.speciesId === starterId);
    expect(starterCard?.signatureAffixes.some((a) => a.id === sampleAffix.id)).toBe(true);
    expect(vmAffix.codex).toEqual(
      projectRunStateToViewModel(affixRun, { content: CONTENT_PACK }).codex,
    );

    // 3. Settlement projection using cached codex still reflects newlyPactedSpeciesIds accurately.
    const gameoverRun: RunState = {
      ...affixRun,
      phase: 'gameover',
    };
    run = gameoverRun;
    const vmGameover = source.getSnapshot();
    expect(vmGameover.codex).toBe(vmAffix.codex);
    expect(vmGameover.settlement).toEqual(
      projectRunStateToViewModel(gameoverRun, { content: CONTENT_PACK }).settlement,
    );

    // 4. Restart -> creates a new codex snapshot and invalidates cache.
    const restarted = step(gameoverRun, { type: 'restart' }, CONTENT_PACK);
    run = restarted;
    const vmRestarted = source.getSnapshot();
    expect(vmRestarted.codex).not.toBe(vmAffix.codex);
    expect(vmRestarted.codex).toEqual(
      projectRunStateToViewModel(restarted, { content: CONTENT_PACK }).codex,
    );

    // 5. Separate source with different ContentPack has zero cross-instance cache bleed.
    const subsetPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.slice(0, 6),
    };
    const otherSource = createLiveViewModelSource(() => run, { content: subsetPack });
    const otherVm = otherSource.getSnapshot();
    expect(otherVm.codex).not.toBe(vmRestarted.codex);
    expect(otherVm.codex).toEqual(
      projectRunStateToViewModel(run, { content: subsetPack }).codex,
    );

    // 6. Changing `options.content` on the same source invalidates index & codex cache immediately.
    adapterOptions.content = subsetPack;
    const vmContentSwapped = source.getSnapshot();
    expect(vmContentSwapped.codex).not.toBe(vmRestarted.codex);
    expect(vmContentSwapped.codex).toEqual(
      projectRunStateToViewModel(run, { content: subsetPack }).codex,
    );
    // Subsequent snapshot with same swapped content reuses the newly cached codex.
    expect(source.getSnapshot().codex).toBe(vmContentSwapped.codex);
  });

  it('handles minimal M0 runs without ContentPack when uncovered party members change or stay unchanged', () => {
    const baseRun = createRun(20261130, {
      starterParty: [{ speciesId: 'starter_echo' }],
    });
    const starter = baseRun.party.members[0]!;
    let run: RunState = {
      ...baseRun,
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: 0,
        globalBonusBp: 0,
      },
    };

    const source = createLiveViewModelSource(() => run);
    const vm0 = source.getSnapshot();
    expect(vm0.codex).toEqual(projectRunStateToViewModel(run).codex);
    expect(vm0.codex.entries.some((e) => e.speciesId === starter.speciesId)).toBe(true);

    // HP-only change on uncovered party member still reuses CodexView.
    run = {
      ...run,
      party: {
        ...run.party,
        members: [{ ...starter, hp: Math.max(1, starter.hp - 5) }, ...run.party.members.slice(1)],
      },
    };
    const vmHpOnly = source.getSnapshot();
    expect(vmHpOnly.codex).toBe(vm0.codex);

    // Adding an affix or a second uncovered species to `state.party.members` MUST invalidate!
    const extraAffixId = CONTENT_PACK.affixes[0]!.id;
    run = {
      ...run,
      party: {
        ...run.party,
        members: [
          { ...starter, affixes: [...starter.affixes, extraAffixId] },
          ...run.party.members.slice(1),
        ],
      },
    };
    const vmAffixAdded = source.getSnapshot();
    expect(vmAffixAdded.codex).not.toBe(vm0.codex);
    expect(vmAffixAdded.codex).toEqual(projectRunStateToViewModel(run).codex);

    const extraMember = {
      ...starter,
      uid: `${starter.uid}_extra`,
      speciesId: 'custom_m0_extra_beast',
      affixes: [],
    };
    run = {
      ...run,
      party: {
        ...run.party,
        members: [...run.party.members, extraMember],
      },
    };
    const vmMemberAdded = source.getSnapshot();
    expect(vmMemberAdded.codex).not.toBe(vmAffixAdded.codex);
    expect(vmMemberAdded.codex).toEqual(projectRunStateToViewModel(run).codex);
    expect(vmMemberAdded.codex.entries.some((e) => e.speciesId === 'custom_m0_extra_beast')).toBe(
      true,
    );
  });

  it('keeps projectRunStateToViewModel pure and stateless', () => {
    const run = createContentRun(20261130);
    const first = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    const second = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    expect(first.codex).not.toBe(second.codex);
    expect(first.codex).toEqual(second.codex);
  });
});
