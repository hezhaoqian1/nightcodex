import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadMetaSave,
  loadRunSave,
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
} from '../src/sim/index';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function writeTamperedRun(tamperedState: unknown, extraEnvelopeKeys?: Record<string, unknown>) {
  const mem = createMemoryStorage();
  const payload: Record<string, unknown> = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1_700_000_000_000,
    stateHash: stateHash(tamperedState as RunState),
    state: tamperedState,
    ...(extraEnvelopeKeys ?? {}),
  };
  mem.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
  return loadRunSave(mem);
}

function descendOneFloor(state: RunState, content: ContentPack): RunState {
  const ready: RunState = {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: { ...state.dungeon.stairsPos },
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(ready, { type: 'descend' }, content);
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode, content: ContentPack): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${String(px)},${String(py)}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

describe('RedTeam R29 Deep Quality Spot-Check Audit Fixes', () => {
  it('[R29-P1-1] guarantees 100% content.encounters entry-order invariance across overlapping (floor, tier, speciesId) entries on real CONTENT_PACK and synthetic packs', () => {
    // 1. Real CONTENT_PACK Floor 3: swap overlapping corrode_thorn common entries
    const idxA = CONTENT_PACK.encounters.findIndex(
      (e) =>
        e.floorMin === 2 &&
        e.floorMax === 3 &&
        e.speciesId === 'corrode_thorn' &&
        e.tier === 'common',
    );
    const idxB = CONTENT_PACK.encounters.findIndex(
      (e, idx) =>
        idx !== idxA &&
        e.floorMin === 3 &&
        e.floorMax === 4 &&
        e.speciesId === 'corrode_thorn' &&
        e.tier === 'common',
    );
    expect(idxA).toBeGreaterThanOrEqual(0);
    expect(idxB).toBeGreaterThanOrEqual(0);

    const swappedEncounters = [...CONTENT_PACK.encounters];
    const tmp = swappedEncounters[idxA]!;
    swappedEncounters[idxA] = swappedEncounters[idxB]!;
    swappedEncounters[idxB] = tmp;
    const swappedPack: ContentPack = { ...CONTENT_PACK, encounters: swappedEncounters };

    for (let seed = 1; seed <= 100; seed += 1) {
      const baseF1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        dedupeFloorEncounters: true,
      });
      const baseF2 = descendOneFloor(baseF1, CONTENT_PACK);
      const baseF3 = descendOneFloor(baseF2, CONTENT_PACK);

      const swapF1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: swappedPack,
        maxFloors: 5,
        dedupeFloorEncounters: true,
      });
      const swapF2 = descendOneFloor(swapF1, swappedPack);
      const swapF3 = descendOneFloor(swapF2, swappedPack);

      expect(swapF3.dungeon.encounters, `seed=${String(seed)} F3 encounters`).toEqual(
        baseF3.dungeon.encounters,
      );
      expect(stateHash(swapF3), `seed=${String(seed)} F3 stateHash`).toBe(stateHash(baseF3));
    }

    // 2. Synthetic overlapping pack: two identical (speciesId, tier, weight, floorMin, floorMax) entries with distinct slots
    const entryA: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'corrode_moss',
      tier: 'common',
      weight: 20,
      encounterId: 'syn_overlap_a',
      enemySlots: [
        { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'ember_candle', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const entryB: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'corrode_moss',
      tier: 'common',
      weight: 20,
      encounterId: 'syn_overlap_b',
      enemySlots: [
        { speciesId: 'corrode_moss', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'seal_stele', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const entryC: FloorEncounterEntry = {
      floorMin: 1,
      floorMax: 1,
      speciesId: 'echo_eave',
      tier: 'common',
      weight: 10,
      encounterId: 'syn_other_c',
      enemySlots: [
        { speciesId: 'echo_eave', row: 'front', levelScaleBp: 4700 },
        { speciesId: 'corrode_salt', row: 'back', levelScaleBp: 4000 },
      ],
    };
    const packAB: ContentPack = { ...CONTENT_PACK, encounters: [entryA, entryB, entryC] };
    const packBA: ContentPack = { ...CONTENT_PACK, encounters: [entryB, entryA, entryC] };

    for (let seed = 1; seed <= 50; seed += 1) {
      for (const dedupe of [false, true] as const) {
        const runAB = createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: packAB,
          maxFloors: 1,
          ...(dedupe ? { dedupeFloorEncounters: true } : {}),
        });
        const runBA = createRun(seed, {
          starterParty: DEFAULT_STARTERS,
          content: packBA,
          maxFloors: 1,
          ...(dedupe ? { dedupeFloorEncounters: true } : {}),
        });
        expect(runBA.dungeon.encounters).toEqual(runAB.dungeon.encounters);
        expect(stateHash(runBA)).toBe(stateHash(runAB));

        // Verify live battle enemy slots are also 100% invariant to entry order
        const firstCommon = runAB.dungeon.encounters.find((e) => e.tier === 'common');
        if (firstCommon !== undefined) {
          const battleAB = stepIntoEncounter(runAB, firstCommon, packAB);
          const battleBA = stepIntoEncounter(runBA, firstCommon, packBA);
          expect(battleBA.battle!.enemies.map((e) => e.speciesId)).toEqual(
            battleAB.battle!.enemies.map((e) => e.speciesId),
          );
          expect(stateHash(battleBA)).toBe(stateHash(battleAB));
        }
      }
    }
  });

  it('[R29-P1-2] rejects forged :false for ALL 6 opt-in mode flags in loadRunSave while accepting canonical omitted and all-true saves', () => {
    const canonicalDefault = createRun(42, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const okMem = createMemoryStorage();
    expect(saveRunState(canonicalDefault, okMem, () => 1_700_000_000_000)).toEqual({ ok: true });
    expect(loadRunSave(okMem).status).toBe('ok');

    const optInFlags = [
      'shrineChoiceMode',
      'sanctuaryMode',
      'vaultMode',
      'trapMode',
      'floorThemeMode',
      'dedupeFloorEncounters',
    ] as const;

    for (const flag of optInFlags) {
      expect(
        writeTamperedRun({ ...canonicalDefault, [flag]: false }),
        `forged ${flag}: false with recomputed stateHash MUST be rejected`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // Positive control: all 6 opt-in flags set to true round-trip cleanly
    const allTrueRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
    });
    const allTrueMem = createMemoryStorage();
    expect(saveRunState(allTrueRun, allTrueMem, () => 1_700_000_000_010)).toEqual({ ok: true });
    expect(loadRunSave(allTrueMem).status).toBe('ok');
  });

  it('[R29-P1-3] closes impossible TrapNode states, active-run death stats, unbounded SimEvent string bombs, and arbitrary extra key injections', () => {
    // 1. Impossible TrapNode states vs valid positive controls
    const trapRun = createRun(4242, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      trapMode: true,
    });
    expect(trapRun.dungeon.traps && trapRun.dungeon.traps.length > 0).toBe(true);
    const t0 = trapRun.dungeon.traps![0]!;
    const restTraps = trapRun.dungeon.traps!.slice(1);

    // Positive controls: valid triggered-only and valid disarmed-only traps pass
    expect(
      writeTamperedRun({
        ...trapRun,
        dungeon: {
          ...trapRun.dungeon,
          traps: [{ ...t0, triggered: true, disarmed: false, visible: true }, ...restTraps],
        },
      }).status,
    ).toBe('ok');
    expect(
      writeTamperedRun({
        ...trapRun,
        dungeon: {
          ...trapRun.dungeon,
          traps: [{ ...t0, triggered: false, disarmed: true, visible: true }, ...restTraps],
        },
      }).status,
    ).toBe('ok');

    // Negative cases: contradictory or hidden triggered/disarmed traps MUST be rejected
    const badTrapVariants = [
      { label: 'triggered && disarmed', patch: { triggered: true, disarmed: true, visible: true } },
      { label: 'triggered && !visible', patch: { triggered: true, disarmed: false, visible: false } },
      { label: 'disarmed && !visible', patch: { triggered: false, disarmed: true, visible: false } },
    ] as const;
    for (const variant of badTrapVariants) {
      expect(
        writeTamperedRun({
          ...trapRun,
          dungeon: {
            ...trapRun.dungeon,
            traps: [{ ...t0, ...variant.patch }, ...restTraps],
          },
        }),
        `trap variant ${variant.label}`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // 2. Forged deathFloor / deathCause on resumable active run (explore / battle)
    const baseRun = createRun(101, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    expect(
      writeTamperedRun({
        ...baseRun,
        stats: { ...baseRun.stats, deathFloor: 1, deathCause: 'corrode_moss' },
      }),
      'active explore run with forged deathFloor & deathCause',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      writeTamperedRun({
        ...baseRun,
        stats: { ...baseRun.stats, deathFloor: null, deathCause: 'X'.repeat(50000) },
      }),
      'active explore run with 50KB deathCause',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 3. Unbounded / empty SimEvent string bombs in lastEvents vs valid positive controls
    const validIgnoredEvent = {
      type: 'action_ignored' as const,
      inputType: 'use_skill' as const,
      reason: 'stacks_lost_mid_turn',
    };
    expect(writeTamperedRun({ ...baseRun, lastEvents: [validIgnoredEvent] }).status).toBe('ok');

    const badEvents: readonly { readonly label: string; readonly event: unknown }[] = [
      {
        label: 'empty action_ignored.reason',
        event: { type: 'action_ignored', inputType: 'move', reason: '' },
      },
      {
        label: '200KB action_ignored.reason',
        event: { type: 'action_ignored', inputType: 'move', reason: 'A'.repeat(200_000) },
      },
      {
        label: '200KB status_applied.statusId',
        event: { type: 'status_applied', targetUid: 'player-0', statusId: 'S'.repeat(200_000), stacks: 1 },
      },
      {
        label: '200KB attack_resolved.skillId',
        event: {
          type: 'attack_resolved',
          actorUid: 'player-0',
          targetUid: 'enemy-0',
          skillId: 'K'.repeat(200_000),
          damage: 1,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      },
      {
        label: '100KB boss_appeared.speciesId',
        event: { type: 'boss_appeared', encounterId: 'enc-3-0', speciesId: 'Z'.repeat(100_000), floor: 3 },
      },
      {
        label: 'empty run_started.starterSpeciesIds entry',
        event: { type: 'run_started', seed: 1, starterSpeciesIds: [''] },
      },
      {
        label: '0-length run_started.starterSpeciesIds',
        event: { type: 'run_started', seed: 1, starterSpeciesIds: [] },
      },
      {
        label: '4-length run_started.starterSpeciesIds',
        event: {
          type: 'run_started',
          seed: 1,
          starterSpeciesIds: ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele'],
        },
      },
      {
        label: '200KB run_started.starterSpeciesIds string bomb',
        event: { type: 'run_started', seed: 1, starterSpeciesIds: ['A'.repeat(200_000)] },
      },
      {
        label: '10k-element run_started.starterSpeciesIds array bomb',
        event: { type: 'run_started', seed: 1, starterSpeciesIds: Array(10_000).fill('a') },
      },
      {
        label: '__proto__ run_started.starterSpeciesIds',
        event: { type: 'run_started', seed: 1, starterSpeciesIds: ['__proto__'] },
      },
    ];
    for (const tc of badEvents) {
      expect(
        writeTamperedRun({ ...baseRun, lastEvents: [tc.event] }),
        `tampered lastEvents: ${tc.label}`,
      ).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }

    // [R29-R2-P2] isValidSafeIdArray MUST enforce MAX_ID_LENGTH=128 on newlyPactedSpeciesIds & creature.skillIds
    expect(
      writeTamperedRun({
        ...baseRun,
        stats: {
          ...baseRun.stats,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          newlyPactedSpeciesIds: ['A'.repeat(200_000)],
        },
      }),
      '200KB newlyPactedSpeciesIds string bomb',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      writeTamperedRun({
        ...baseRun,
        party: {
          ...baseRun.party,
          members: baseRun.party.members.map((m, idx) =>
            idx === 0 ? { ...m, skillIds: ['A'.repeat(200_000)] } : m,
          ),
        },
      }),
      '200KB party.members[0].skillIds string bomb',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 4. Arbitrary extra injected own keys on RunState, dungeon, pactFactors.breakdown, RunSavePayload, and MetaSavePayload
    expect(
      writeTamperedRun({ ...baseRun, evilInjected: 'payload' }),
      'extra key on RunState',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      writeTamperedRun({
        ...baseRun,
        dungeon: { ...baseRun.dungeon, evilDungeonKey: 'x'.repeat(1000) },
      }),
      'extra key on dungeon',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    // Outer RunSavePayload wrapper tolerates forward-compat safe keys (per mon-qa regression guard #5)
    // and strips them cleanly without leaking into returned data; unsafe keys are still hard-rejected.
    const safeOuterRes = writeTamperedRun(baseRun, { forwardCompatTag: 'v2-note' });
    expect(safeOuterRes.status).toBe('ok');
    if (safeOuterRes.status === 'ok') {
      expect('forwardCompatTag' in (safeOuterRes.data as unknown as Record<string, unknown>)).toBe(false);
    }

    const firstEnc = baseRun.dungeon.encounters[0]!;
    const battleRun = stepIntoEncounter(baseRun, firstEnc, CONTENT_PACK);
    expect(battleRun.phase).toBe('battle');
    expect(
      writeTamperedRun({
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: battleRun.battle!.enemies.map((e, idx) =>
            idx === 0 ? { ...e, skillIds: ['A'.repeat(200_000)] } : e,
          ),
        },
      }),
      '200KB battle.enemies[0].skillIds string bomb',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      writeTamperedRun({
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          pactFactors: {
            ...battleRun.battle!.pactFactors,
            breakdown: {
              ...battleRun.battle!.pactFactors.breakdown,
              extraBreakdownKey: 123,
            },
          },
        },
      }),
      'extra key on battle.pactFactors.breakdown',
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // MetaSavePayload strips safe forward-compat wrapper keys cleanly without leaking them into returned data
    const metaMem = createMemoryStorage();
    const defaultMeta = createDefaultMetaProgress(CONTENT_PACK);
    expect(saveMetaProgress(defaultMeta, metaMem, () => 1_700_000_000_500)).toEqual({ ok: true });
    expect(loadMetaSave(metaMem).status).toBe('ok');

    const rawMetaObj = JSON.parse(metaMem.getItem(META_STORAGE_KEY)!) as Record<string, unknown>;
    rawMetaObj['forwardCompatMeta'] = 'v3-note';
    metaMem.setItem(META_STORAGE_KEY, JSON.stringify(rawMetaObj));
    const metaLoaded = loadMetaSave(metaMem);
    expect(metaLoaded.status).toBe('ok');
    if (metaLoaded.status === 'ok') {
      expect('forwardCompatMeta' in (metaLoaded.data as unknown as Record<string, unknown>)).toBe(false);
    }
  });
});
