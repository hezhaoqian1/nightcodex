import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type DungeonFloor,
  type Input,
  type Point,
  type RunState,
} from '../src/sim/index';

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function findAdjacentWalkable(
  dungeon: DungeonFloor,
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const dirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const d of dirs) {
    const x = target.x + d.dx;
    const y = target.y + d.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: d.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let current = initial;
  while (current.floor < targetFloor) {
    const clearedFloor = updateFloorVisibility({
      ...current.dungeon,
      stairsUnlocked: true,
      playerPos: current.dungeon.stairsPos,
      encounters: current.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    });
    const next = step({ ...current, dungeon: clearedFloor }, { type: 'descend' }, CONTENT_PACK);
    expect(next.floor).toBe(current.floor + 1);
    current = next;
  }
  return current;
}

function assertSaveRoundTrip(state: RunState, label: string): void {
  const storage = createMemoryStorage();
  expect(() => stateHash(state), `${label}: stateHash`).not.toThrow();
  const saved = saveRunState(state, storage);
  expect(saved, `${label}: saveRunState`).toEqual({ ok: true });
  const loaded = loadRunSave(storage);
  expect(loaded.status, `${label}: loadRunSave`).toBe('ok');
  if (loaded.status === 'ok') {
    expect(stateHash(loaded.data.state), `${label}: round-trip stateHash`).toBe(stateHash(state));
  }
}

describe('[R77-3][P2] sim/index.ts floorHostility sanitization & integer corrodeTide.period', () => {
  it('sanitizes negative, fractional, -0, over-cap, and non-finite floorHostility on wait and unknown/null inputs so states stay save-valid', () => {
    const base = createRun(77301, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
      vaultMode: true,
    });
    const f2 = descendToFloor(base, 2);

    const waitCases: readonly { readonly label: string; readonly input: unknown; readonly expected: number }[] = [
      { label: 'negative integer -10', input: -10, expected: 0 },
      { label: 'negative integer -5', input: -5, expected: 0 },
      { label: 'negative fraction -0.5', input: -0.5, expected: 0 },
      { label: 'negative zero -0', input: -0, expected: 0 },
      { label: 'positive fraction 1.5', input: 1.5, expected: 1 },
      { label: 'positive fraction 3.5', input: 3.5, expected: 3 },
      { label: 'positive fraction 99.9', input: 99.9, expected: 99 },
      { label: 'over-cap 2_000_000_000', input: 2_000_000_000, expected: 1_000_000 },
      { label: 'NaN', input: Number.NaN, expected: 0 },
      { label: '+Infinity', input: Number.POSITIVE_INFINITY, expected: 0 },
      { label: '-Infinity', input: Number.NEGATIVE_INFINITY, expected: 0 },
      { label: 'non-number string', input: 'corrupt', expected: 0 },
      { label: 'valid 0', input: 0, expected: 0 },
      { label: 'valid 17', input: 17, expected: 17 },
      { label: 'valid 120', input: 120, expected: 120 },
    ];

    for (const tc of waitCases) {
      const next = step(
        { ...f2, floorHostility: tc.input as number },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(next.floorHostility, tc.label).toBe(tc.expected);
      expect(Object.is(next.floorHostility, -0), `${tc.label}: no -0`).toBe(false);
      assertSaveRoundTrip(next, `wait ${tc.label}`);
    }

    // Null/unknown input path goes through sanitizeStepOutput
    for (const [rawVal, expected] of [
      [-10, 0],
      [-0, 0],
      [1.5, 1],
      [3.5, 3],
      [Number.NaN, 0],
    ] as const) {
      const ignored = step(
        { ...f2, floorHostility: rawVal },
        null as unknown as Input,
        CONTENT_PACK,
      );
      expect(ignored.floorHostility).toBe(expected);
      expect(Object.is(ignored.floorHostility, -0)).toBe(false);
      expect(() => stateHash(ignored)).not.toThrow();
    }
  });

  it('prevents positive or fractional hostilityDelta on sanctuary meditate/kindle, vault plunder, secret room claim, and battle flee', () => {
    const base = createRun(77302, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      sanctuaryMode: true,
      vaultMode: true,
      secretRoomMode: true,
    });
    const f2 = descendToFloor(base, 2);

    // 1. Sanctuary meditate & kindle
    const sanctuary = f2.dungeon.sanctuaries![0]!;
    const { from: sFrom, dir: sDir } = findAdjacentWalkable(f2.dungeon, sanctuary.pos);
    const preparedSanctFloor = updateFloorVisibility({
      ...f2.dungeon,
      playerPos: sFrom,
      encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    });
    const enteredSanct = step(
      { ...f2, dungeon: preparedSanctFloor },
      { type: 'move', dir: sDir },
      CONTENT_PACK,
    );
    expect(enteredSanct.pendingSanctuaryId).toBe(sanctuary.id);

    // 1a. meditate on floorHostility: -10 -> clamped to 0, hostilityDelta: 0 (NOT +10!)
    const medNeg = step(
      { ...enteredSanct, floorHostility: -10 },
      { type: 'choose_sanctuary', choice: 'meditate' },
      CONTENT_PACK,
    );
    expect(medNeg.floorHostility).toBe(0);
    expect(medNeg.lastEvents.find((e) => e.type === 'sanctuary_resolved')).toEqual({
      type: 'sanctuary_resolved',
      sanctuaryId: sanctuary.id,
      choice: 'meditate',
      hostilityDelta: 0,
    });
    assertSaveRoundTrip(medNeg, 'sanctuary meditate -10');

    // 1b. meditate on floorHostility: 3.5 -> floored to 3, hostilityDelta: -3 (NOT -3.5!)
    const medFrac = step(
      { ...enteredSanct, floorHostility: 3.5 },
      { type: 'choose_sanctuary', choice: 'meditate' },
      CONTENT_PACK,
    );
    expect(medFrac.floorHostility).toBe(0);
    expect(medFrac.lastEvents.find((e) => e.type === 'sanctuary_resolved')).toEqual({
      type: 'sanctuary_resolved',
      sanctuaryId: sanctuary.id,
      choice: 'meditate',
      hostilityDelta: -3,
    });
    assertSaveRoundTrip(medFrac, 'sanctuary meditate 3.5');

    // 1c. kindle on floorHostility: -10 & 3.5 -> 10 & 13, hostilityDelta: 10
    const kindleNeg = step(
      { ...enteredSanct, floorHostility: -10 },
      { type: 'choose_sanctuary', choice: 'kindle' },
      CONTENT_PACK,
    );
    expect(kindleNeg.floorHostility).toBe(10);
    expect(kindleNeg.lastEvents.find((e) => e.type === 'sanctuary_resolved')).toEqual({
      type: 'sanctuary_resolved',
      sanctuaryId: sanctuary.id,
      choice: 'kindle',
      hostilityDelta: 10,
    });
    assertSaveRoundTrip(kindleNeg, 'sanctuary kindle -10');

    const kindleFrac = step(
      { ...enteredSanct, floorHostility: 3.5 },
      { type: 'choose_sanctuary', choice: 'kindle' },
      CONTENT_PACK,
    );
    expect(kindleFrac.floorHostility).toBe(13);
    expect(kindleFrac.lastEvents.find((e) => e.type === 'sanctuary_resolved')).toEqual({
      type: 'sanctuary_resolved',
      sanctuaryId: sanctuary.id,
      choice: 'kindle',
      hostilityDelta: 10,
    });
    assertSaveRoundTrip(kindleFrac, 'sanctuary kindle 3.5');

    // 2. Vault plunder on floorHostility: -10 & 3.5 -> 8 & 11, hostilityDelta: 8 (NOT +18!)
    const vault = f2.dungeon.vaults![0]!;
    const { from: vFrom, dir: vDir } = findAdjacentWalkable(f2.dungeon, vault.pos);
    const preparedVaultFloor = updateFloorVisibility({
      ...f2.dungeon,
      playerPos: vFrom,
      encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
    });
    const enteredVault = step(
      { ...f2, dungeon: preparedVaultFloor },
      { type: 'move', dir: vDir },
      CONTENT_PACK,
    );
    expect(enteredVault.pendingVaultId).toBe(vault.id);

    for (const [rawHostility, expectedNext] of [
      [-10, 8],
      [3.5, 11],
    ] as const) {
      const plundered = step(
        { ...enteredVault, floorHostility: rawHostility },
        { type: 'choose_vault', choice: 'plunder' },
        CONTENT_PACK,
      );
      expect(plundered.floorHostility).toBe(expectedNext);
      const ev = plundered.lastEvents.find((e) => e.type === 'vault_resolved');
      expect(ev?.type === 'vault_resolved' ? ev.hostilityDelta : null).toBe(8);
      assertSaveRoundTrip(plundered, `vault plunder ${rawHostility}`);
    }

    // 3. Secret room (shrine_alcove) claim on floorHostility: -10 & 3.5 -> hostilityDelta <= 0 integer
    const realSr = f2.dungeon.secretRooms?.[0];
    expect(realSr).toBeDefined();
    if (realSr !== undefined) {
      const { from: wallFrom, dir: wallDir } = findAdjacentWalkable(
        f2.dungeon,
        realSr.crackedWallPos,
      );
      const preRevealFloor = updateFloorVisibility({
        ...f2.dungeon,
        playerPos: wallFrom,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
        secretRooms: f2.dungeon.secretRooms!.map((sr) =>
          sr.id === realSr.id ? { ...sr, kind: 'shrine_alcove' as const } : sr,
        ),
      });
      const revealed = step(
        { ...f2, dungeon: preRevealFloor },
        { type: 'move', dir: wallDir },
        CONTENT_PACK,
      );
      expect(revealed.lastEvents.some((e) => e.type === 'secret_room_revealed')).toBe(true);
      const { from: claimFrom, dir: claimDir } = findAdjacentWalkable(revealed.dungeon, realSr.pos);
      const readyToClaimFloor = updateFloorVisibility({
        ...revealed.dungeon,
        playerPos: claimFrom,
      });
      for (const [rawHostility, expectedDelta] of [
        [-10, 0],
        [3.5, -3],
      ] as const) {
        const claimed = step(
          { ...revealed, dungeon: readyToClaimFloor, floorHostility: rawHostility },
          { type: 'move', dir: claimDir },
          CONTENT_PACK,
        );
        expect(claimed.floorHostility).toBe(0);
        const ev = claimed.lastEvents.find((e) => e.type === 'secret_room_claimed');
        expect(ev?.type === 'secret_room_claimed' ? ev.hostilityDelta : null).toBe(expectedDelta);
        assertSaveRoundTrip(claimed, `secret room shrine_alcove ${rawHostility}`);
      }
    }

    // 4. Battle flee on floorHostility: -10 & 3.5 -> integer >= 10, passes saveRunState
    const enc = base.dungeon.encounters[0]!;
    const { from: eFrom, dir: eDir } = findAdjacentWalkable(base.dungeon, enc.pos);
    const battleFloor = updateFloorVisibility({
      ...base.dungeon,
      playerPos: eFrom,
      encounters: base.dungeon.encounters.map((e, idx) =>
        idx === 0 ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
      ),
    });
    const inBattle = step({ ...base, dungeon: battleFloor }, { type: 'move', dir: eDir }, CONTENT_PACK);
    expect(inBattle.phase).toBe('battle');

    for (const [rawHostility, expectedNext] of [
      [-10, 10],
      [3.5, 13],
    ] as const) {
      const fled = step(
        { ...inBattle, floorHostility: rawHostility },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(fled.phase).toBe('explore');
      expect(fled.floorHostility).toBe(expectedNext);
      assertSaveRoundTrip(fled, `battle flee ${rawHostility}`);
    }
  });

  it('rejects fractional, non-safe-integer, and invalid corrodeTide.period (and non-boolean floodedMask / non-integer turn) in advanceFloorThemeStep', () => {
    const base = createRun(77303, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
      floorThemeMode: true,
    });
    const f4 = descendToFloor(base, 4);
    expect(f4.floorTheme?.ruleId).toBe('corrode_tide');
    expect(f4.floorTheme?.corrodeTide?.period).toBe(4);
    const validMask = f4.floorTheme!.corrodeTide!.floodedMask;

    // 1. Fractional, unsafe-integer, and <= 1 periods must fall back to canonical integer period (4)
    const badPeriods: readonly number[] = [
      1.5,
      2.5,
      3.99,
      Number.MAX_SAFE_INTEGER + 2,
      1,
      0,
      -4,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ];

    for (const badPeriod of badPeriods) {
      const corruptedState: RunState = {
        ...f4,
        floorTheme: {
          ruleId: 'corrode_tide',
          turn: f4.floorTheme!.turn,
          corrodeTide: {
            period: badPeriod,
            turn: f4.floorTheme!.turn,
            phase: 'calm',
            floodedMask: validMask,
          },
        },
      };
      const next = step(corruptedState, { type: 'wait' }, CONTENT_PACK);
      const nextTide = next.floorTheme?.corrodeTide;
      expect(nextTide).toBeDefined();
      expect(Number.isInteger(nextTide?.period), `period=${String(badPeriod)}`).toBe(true);
      expect(Number.isSafeInteger(nextTide?.period), `period=${String(badPeriod)}`).toBe(true);
      expect(nextTide?.period, `period=${String(badPeriod)}`).toBe(4);
      expect(Number.isInteger(nextTide?.turn)).toBe(true);
      assertSaveRoundTrip(next, `corrodeTide bad period ${String(badPeriod)}`);
    }

    // 2. Corrupted floodedMask (sparse hole / non-boolean entry with matching length) falls back cleanly
    const sparseMask = new Array<boolean>(validMask.length);
    for (let i = 0; i < validMask.length; i += 1) {
      if (i !== 0) sparseMask[i] = validMask[i]!;
    }
    const nonBoolMask = [...validMask] as unknown[];
    nonBoolMask[0] = 'corrupt';

    for (const [label, badMask] of [
      ['sparse floodedMask', sparseMask],
      ['non-boolean floodedMask', nonBoolMask],
    ] as const) {
      const next = step(
        {
          ...f4,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: f4.floorTheme!.turn,
            corrodeTide: {
              period: 4,
              turn: f4.floorTheme!.turn,
              phase: 'calm',
              floodedMask: badMask as readonly boolean[],
            },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      const outMask = next.floorTheme?.corrodeTide?.floodedMask;
      expect(Array.isArray(outMask), label).toBe(true);
      expect(outMask?.length, label).toBe(validMask.length);
      expect(outMask?.every((v) => v === true || v === false), label).toBe(true);
      assertSaveRoundTrip(next, label);
    }

    // 3. Non-integer / negative / NaN floorTheme.turn produces clean positive integer turn & aligned phase
    for (const [rawTurn, expectedNextTurn] of [
      [1.5, 2],
      [-3, 1],
      [Number.NaN, 1],
    ] as const) {
      const next = step(
        {
          ...f4,
          floorTheme: {
            ruleId: 'corrode_tide',
            turn: rawTurn,
            corrodeTide: {
              period: 4,
              turn: rawTurn,
              phase: 'calm',
              floodedMask: validMask,
            },
          },
        },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(next.floorTheme?.turn).toBe(expectedNextTurn);
      expect(next.floorTheme?.corrodeTide?.turn).toBe(expectedNextTurn);
      expect(Number.isInteger(next.floorTheme?.corrodeTide?.period)).toBe(true);
      expect(() => stateHash(next)).not.toThrow();
    }

    // 4. Positive control: valid canonical period 4 with dense boolean mask preserves floodedMask reference
    const normalNext = step(f4, { type: 'wait' }, CONTENT_PACK);
    expect(normalNext.floorTheme?.corrodeTide?.period).toBe(4);
    expect(normalNext.floorTheme?.corrodeTide?.floodedMask).toBe(validMask);
    assertSaveRoundTrip(normalNext, 'normal 4F wait');
  });

  it('[P2-1] reconciles battle.pactFactors on failed attempt_pact near/above MAX_SAFE_STAT so saveRunState round-trips cleanly', () => {
    // Deterministically locate a battle where attempt_pact fails on turn 1 while keeping the party alive
    const enterNormalBattle = (seed: number, floorHostility: number): RunState => {
      const base = createRun(seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
        maxFloors: 5,
      });
      const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
      const { from, dir } = findAdjacentWalkable(base.dungeon, enc.pos);
      const readyFloor = updateFloorVisibility({
        ...base.dungeon,
        playerPos: from,
        encounters: base.dungeon.encounters.map((e) =>
          e.id === enc.id ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
        ),
      });
      const inBattle = step(
        { ...base, floorHostility, dungeon: readyFloor },
        { type: 'move', dir },
        CONTENT_PACK,
      );
      expect(inBattle.phase).toBe('battle');
      expect(inBattle.battle).not.toBeNull();
      return inBattle;
    };

    const testHostilities: readonly number[] = [
      999_998,
      1_000_000,
      Number.MAX_SAFE_INTEGER + 1,
    ];

    for (const rawHostility of testHostilities) {
      let failedPactState: RunState | null = null;
      for (let seed = 77401; seed <= 77430; seed += 1) {
        // Enter battle with valid base hostility first, then inject rawHostility (for > MAX_SAFE_STAT)
        const baseBattle = enterNormalBattle(seed, Math.min(rawHostility, 1_000_000));
        const inputState: RunState =
          rawHostility > 1_000_000
            ? { ...baseBattle, floorHostility: rawHostility }
            : baseBattle;
        const afterPact = step(inputState, { type: 'attempt_pact' }, CONTENT_PACK);
        const pactEv = afterPact.lastEvents.find((e) => e.type === 'pact_resolved');
        if (
          afterPact.phase === 'battle' &&
          afterPact.battle !== null &&
          pactEv?.type === 'pact_resolved' &&
          pactEv.succeeded === false
        ) {
          failedPactState = afterPact;
          break;
        }
      }
      expect(failedPactState, `failed attempt_pact at floorHostility=${rawHostility}`).not.toBeNull();
      const next = failedPactState!;
      const battle = next.battle!;
      const primaryEnemy = battle.enemies.find((e) => e.hp > 0 && e.uid === battle.pactTargetUid)!;
      expect(primaryEnemy).toBeDefined();
      expect(next.floorHostility).toBe(1_000_000);
      expect(battle.pactFactors.hostility).toBe(next.floorHostility + primaryEnemy.hostility);
      expect(battle.pactFactors.breakdown.hostilityPenaltyBp).toBe(
        battle.pactFactors.hostility * 50,
      );
      expect(battle.pactFactors.chanceBp).toBe(500);
      expect('bonusBp' in battle.pactFactors.breakdown).toBe(false);
      assertSaveRoundTrip(next, `failed attempt_pact floorHostility=${rawHostility}`);
    }
  });

  it('[P2-1] reconciles battle.pactFactors on non-recomputing battle inputs (wait, null, unknown, invalid use_skill, failed boss flee) and preserves bonusBp & canonical reference identity', () => {
    // 1. Normal battle (no bonusBp)
    const base = createRun(77501, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const enc = base.dungeon.encounters.find((e) => !e.resolved)!;
    const { from, dir } = findAdjacentWalkable(base.dungeon, enc.pos);
    const battleFloor = updateFloorVisibility({
      ...base.dungeon,
      playerPos: from,
      encounters: base.dungeon.encounters.map((e) =>
        e.id === enc.id ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
      ),
    });
    const inBattle = step(
      { ...base, floorHostility: 15, dungeon: battleFloor },
      { type: 'move', dir },
      CONTENT_PACK,
    );
    expect(inBattle.phase).toBe('battle');
    expect(inBattle.battle).not.toBeNull();

    // Canonical battle input (floorHostility = 15): zero change, identical pactFactors reference & hash
    const canonicalWait = step(inBattle, { type: 'wait' }, CONTENT_PACK);
    expect(canonicalWait.floorHostility).toBe(15);
    expect(canonicalWait.battle?.pactFactors).toBe(inBattle.battle!.pactFactors);
    assertSaveRoundTrip(canonicalWait, 'canonical battle wait floorHostility=15');

    const nonRecomputingInputs: readonly { readonly label: string; readonly input: Input }[] = [
      { label: 'wait', input: { type: 'wait' } },
      { label: 'null', input: null as unknown as Input },
      { label: 'unknown', input: { type: 'bogus_input' } as unknown as Input },
      { label: 'invalid use_skill', input: { type: 'use_skill', skillIndex: 99 } },
    ];
    const corruptedHostilities: readonly { readonly label: string; readonly raw: number; readonly expected: number }[] = [
      { label: '-10', raw: -10, expected: 0 },
      { label: '3.5', raw: 3.5, expected: 3 },
      { label: '1_000_005', raw: 1_000_005, expected: 1_000_000 },
      { label: 'NaN', raw: Number.NaN, expected: 0 },
    ];

    for (const inp of nonRecomputingInputs) {
      for (const h of corruptedHostilities) {
        const next = step(
          { ...inBattle, floorHostility: h.raw },
          inp.input,
          CONTENT_PACK,
        );
        expect(next.phase).toBe('battle');
        expect(next.floorHostility, `${inp.label} @ ${h.label}`).toBe(h.expected);
        const target = next.battle!.enemies.find(
          (e) => e.hp > 0 && e.uid === next.battle!.pactTargetUid,
        )!;
        expect(next.battle!.pactFactors.hostility, `${inp.label} @ ${h.label}`).toBe(
          h.expected + target.hostility,
        );
        expect(next.battle!.pactFactors.breakdown.hostilityPenaltyBp).toBe(
          next.battle!.pactFactors.hostility * 50,
        );
        expect('bonusBp' in next.battle!.pactFactors.breakdown).toBe(false);
        assertSaveRoundTrip(next, `battle ${inp.label} floorHostility=${h.label}`);
      }
    }

    // 2. Boss battle failed flee (`isBoss: true`) with corrupted floorHostility
    const f3 = descendToFloor(base, 3);
    const bossEnc = f3.dungeon.encounters.find((e) => !e.resolved && e.tier === 'boss')!;
    expect(bossEnc).toBeDefined();
    const { from: bFrom, dir: bDir } = findAdjacentWalkable(f3.dungeon, bossEnc.pos);
    const bossFloor = updateFloorVisibility({
      ...f3.dungeon,
      playerPos: bFrom,
      encounters: f3.dungeon.encounters.map((e) =>
        e.id === bossEnc.id
          ? { ...e, resolved: false, aiState: 'idle' as const }
          : { ...e, resolved: true },
      ),
    });
    const inBossBattle = step(
      { ...f3, floorHostility: 15, dungeon: bossFloor },
      { type: 'move', dir: bDir },
      CONTENT_PACK,
    );
    expect(inBossBattle.phase).toBe('battle');
    expect(inBossBattle.battle?.isBoss).toBe(true);

    for (const h of corruptedHostilities) {
      const fledBoss = step(
        { ...inBossBattle, floorHostility: h.raw },
        { type: 'flee' },
        CONTENT_PACK,
      );
      expect(fledBoss.phase).toBe('battle');
      expect(fledBoss.floorHostility).toBe(h.expected);
      expect(fledBoss.lastEvents).toEqual([{ type: 'fled', succeeded: false, hostilityDelta: 0 }]);
      const bossTarget = fledBoss.battle!.enemies.find(
        (e) => e.hp > 0 && e.uid === fledBoss.battle!.pactTargetUid,
      )!;
      expect(fledBoss.battle!.pactFactors.hostility).toBe(h.expected + bossTarget.hostility);
      expect(fledBoss.battle!.pactFactors.breakdown.hostilityPenaltyBp).toBe(
        fledBoss.battle!.pactFactors.hostility * 50,
      );
      assertSaveRoundTrip(fledBoss, `boss failed flee floorHostility=${h.label}`);
    }

    // 3. Battle with non-zero pact bonusBp (pact-bonus relic) preserves bonusBp in breakdown & chanceBp
    const pactRelic = CONTENT_PACK.relics.find((r) =>
      r.effects.some(
        (ef) =>
          ef.hook === 'on_pact_calc' &&
          ef.op.op === 'modify_pact_bp' &&
          ef.op.value !== 0 &&
          ef.clanFilter === undefined,
      ),
    );
    expect(pactRelic).toBeDefined();
    if (pactRelic !== undefined) {
      const relicBattle = step(
        {
          ...base,
          floorHostility: 15,
          relics: [
            {
              id: pactRelic.id,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
          dungeon: battleFloor,
        },
        { type: 'move', dir },
        CONTENT_PACK,
      );
      const origBonusBp = relicBattle.battle?.pactFactors.breakdown.bonusBp;
      expect(typeof origBonusBp === 'number' && origBonusBp !== 0).toBe(true);
      const reconciledRelic = step(
        { ...relicBattle, floorHostility: 3.5 },
        { type: 'wait' },
        CONTENT_PACK,
      );
      expect(reconciledRelic.floorHostility).toBe(3);
      expect(reconciledRelic.battle?.pactFactors.breakdown.bonusBp).toBe(origBonusBp);
      assertSaveRoundTrip(reconciledRelic, 'battle with pact bonusBp wait floorHostility=3.5');
    }
  });

  it('keeps simApi public export surface strictly [createRun, stateHash, step]', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });
});
