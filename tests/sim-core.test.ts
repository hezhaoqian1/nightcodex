import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { stateHash as hashValue } from '../src/sim/hash';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type DungeonFloor,
  type Input,
  type Loadout,
  type Point,
  type RunState,
} from '../src/sim/index';
import {
  createRngCursor,
  createRngState,
  nextFloat,
  nextInt,
  nextUint32,
  type RngState,
} from '../src/sim/rng';

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function listFilesRecursive(dirPath: string, extensions: readonly string[]): string[] {
  if (!fs.existsSync(dirPath)) {
    return [];
  }
  const results: string[] = [];
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(fullPath, extensions));
    } else if (entry.isFile() && extensions.some((ext) => entry.name.endsWith(ext))) {
      results.push(fullPath);
    }
  }
  return results;
}

function decodeTerm(codes: readonly number[]): string {
  return String.fromCharCode(...codes);
}

function stepDirectionBetween(from: Point, to: Point): Direction | null {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (dx === 0 && dy === -1) return 'up';
  if (dx === 1 && dy === 0) return 'right';
  if (dx === 0 && dy === 1) return 'down';
  if (dx === -1 && dy === 0) return 'left';
  return null;
}

function findNextDirToward(floor: DungeonFloor, target: Point): Direction | null {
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

  const deltas: readonly Point[] = [
    { x: 0, y: -1 },
    { x: 1, y: 0 },
    { x: 0, y: 1 },
    { x: -1, y: 0 },
  ];

  let head = 0;
  let found = false;
  while (head < queue.length) {
    const curr = queue[head] ?? -1;
    head += 1;
    if (curr === targetIdx) {
      found = true;
      break;
    }
    const cx = curr % width;
    const cy = Math.floor(curr / width);
    for (const d of deltas) {
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
      const nIdx = ny * width + nx;
      if (visited[nIdx] === 1) continue;
      if (tiles[nIdx] === 'wall') continue;
      visited[nIdx] = 1;
      parent[nIdx] = curr;
      queue.push(nIdx);
    }
  }

  if (!found) {
    return null;
  }

  let stepIdx = targetIdx;
  while (parent[stepIdx] !== -1 && parent[stepIdx] !== startIdx) {
    stepIdx = parent[stepIdx] ?? startIdx;
  }
  const nextPoint: Point = {
    x: stepIdx % width,
    y: Math.floor(stepIdx / width),
  };
  return stepDirectionBetween(playerPos, nextPoint);
}

describe('sim/rng (xoshiro128** + splitmix32)', () => {
  it('produces identical sequences for the same seed and diverges for different seeds', () => {
    const c1 = createRngCursor(createRngState(1337));
    const c2 = createRngCursor(createRngState(1337));
    const c3 = createRngCursor(createRngState(1338));

    const seq1: number[] = [];
    const seq2: number[] = [];
    const seq3: number[] = [];

    for (let i = 0; i < 64; i += 1) {
      seq1.push(c1.nextUint32());
      seq2.push(c2.nextUint32());
      seq3.push(c3.nextUint32());
    }

    expect(seq1).toEqual(seq2);
    expect(seq1).not.toEqual(seq3);
    expect(c1.getState()).toEqual(c2.getState());
  });

  it('handles seed = 0, negative seeds, non-integer seeds, and rejects non-finite seeds', () => {
    const zeroState = createRngState(0);
    const negZeroState = createRngState(-0);
    expect(zeroState).toEqual(negZeroState);
    expect(zeroState[0] | zeroState[1] | zeroState[2] | zeroState[3]).not.toBe(0);

    const negState = createRngState(-42);
    expect(negState).toEqual(createRngState((-42 | 0) >>> 0));
    expect(negState).not.toEqual(zeroState);

    expect(createRngState(3.9)).toEqual(createRngState(3));
    expect(createRngState(-3.9)).toEqual(createRngState(-3));
    expect(createRngState(0xffffffff)).toEqual(createRngState(-1));

    for (let s = 0; s <= 1024; s += 1) {
      const st = createRngState(s);
      expect(st[0] | st[1] | st[2] | st[3]).not.toBe(0);
    }

    expect(() => createRngState(Number.NaN)).toThrow(RangeError);
    expect(() => createRngState(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => createRngState(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => nextUint32([0, 0, 0, 0])).toThrow(RangeError);
    expect(() => createRngCursor([0, 0, 0, 0])).toThrow(RangeError);
    expect(() => nextUint32([Number.NaN, 1, 2, 3])).toThrow(RangeError);
  });

  it('keeps nextFloat within [0, 1) and matches pure helper without mutating state', () => {
    const initial = deepFreeze(createRngState(999));
    const cursor = createRngCursor(initial);

    let pureState: RngState = initial;
    for (let i = 0; i < 1000; i += 1) {
      const stepRes = nextFloat(pureState);
      const cursorVal = cursor.nextFloat();
      expect(stepRes.value).toBe(cursorVal);
      expect(stepRes.value).toBeGreaterThanOrEqual(0);
      expect(stepRes.value).toBeLessThan(1);
      pureState = deepFreeze(stepRes.state);
    }
    expect(pureState).toEqual(cursor.getState());
  });

  it('covers nextInt inclusive bounds and validates invalid ranges', () => {
    const cursor = createRngCursor(createRngState(2026));
    const seenSmall = new Set<number>();
    for (let i = 0; i < 400; i += 1) {
      const v = cursor.nextInt(0, 5);
      expect(Number.isInteger(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(5);
      seenSmall.add(v);
    }
    expect([...seenSmall].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5]);

    const seenNeg = new Set<number>();
    for (let i = 0; i < 400; i += 1) {
      const v = cursor.nextInt(-3, 3);
      expect(v).toBeGreaterThanOrEqual(-3);
      expect(v).toBeLessThanOrEqual(3);
      seenNeg.add(v);
    }
    expect([...seenNeg].sort((a, b) => a - b)).toEqual([-3, -2, -1, 0, 1, 2, 3]);

    const fixed = nextInt(createRngState(7), 11, 11);
    expect(fixed.value).toBe(11);

    const startState = createRngState(77);
    const pureStep = nextInt(deepFreeze(startState), 10, 20);
    const cursorCheck = createRngCursor(startState);
    expect(pureStep.value).toBe(cursorCheck.nextInt(10, 20));
    expect(pureStep.state).toEqual(cursorCheck.getState());

    expect(() => cursor.nextInt(5, 4)).toThrow(RangeError);
    expect(() => cursor.nextInt(0.5, 5)).toThrow(RangeError);
    expect(() => cursor.nextInt(0, Number.NaN)).toThrow(RangeError);
  });

  it('supports pick and pure shuffle preserving multiset without mutating input', () => {
    const cursor = createRngCursor(createRngState(8888));
    expect(() => cursor.pick([])).toThrow(RangeError);

    const pool = deepFreeze(['metal', 'wood', 'water', 'fire', 'earth'] as const);
    for (let i = 0; i < 50; i += 1) {
      expect(pool).toContain(cursor.pick(pool));
    }

    const original = deepFreeze([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    const shuffled = cursor.shuffle(original);
    expect(shuffled).not.toBe(original);
    expect(original).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect([...shuffled].sort((a, b) => a - b)).toEqual([...original]);
    expect(shuffled).not.toEqual(original);

    expect(cursor.shuffle([])).toEqual([]);
    const single = [42];
    const singleShuffled = cursor.shuffle(single);
    expect(singleShuffled).toEqual([42]);
    expect(singleShuffled).not.toBe(single);
  });
});

describe('sim/hash (4-lane 32-bit FNV-1a + fmix32)', () => {
  it('outputs fixed 32-char lowercase hex and is invariant to key order, -0/+0, and JSON round-trip', () => {
    const a = { z: 1, a: { second: '夜谱', first: -0 }, arr: [true, false, null, undefined] };
    const b = { a: { first: 0, second: '夜谱' }, arr: [true, false, null, undefined], z: 1 };

    const hashA = hashValue(a);
    const hashB = hashValue(b);

    expect(hashA).toMatch(/^[0-9a-f]{32}$/);
    expect(hashA).toBe(hashB);
    expect(hashValue(-0)).toBe(hashValue(0));

    // JSON round-trip invariance for undefined object properties.
    const withUndefined = { a: 1, b: undefined, nested: { keep: 'ok', drop: undefined } };
    const withoutUndefined = { a: 1, nested: { keep: 'ok' } };
    const roundTripped: unknown = JSON.parse(JSON.stringify(withUndefined));
    expect(hashValue(withUndefined)).toBe(hashValue(withoutUndefined));
    expect(hashValue(withUndefined)).toBe(hashValue(roundTripped));
  });

  it('is sensitive to 1-field mutations, types, array order, and delimiter strings', () => {
    const base = { hp: 36, atk: 10, tags: ['echo', 'seal'] };
    const mutatedHp = { hp: 35, atk: 10, tags: ['echo', 'seal'] };
    const swappedArr = { hp: 36, atk: 10, tags: ['seal', 'echo'] };

    expect(hashValue(base)).not.toBe(hashValue(mutatedHp));
    expect(hashValue(base)).not.toBe(hashValue(swappedArr));

    expect(hashValue(null)).not.toBe(hashValue(undefined));
    expect(hashValue(0)).not.toBe(hashValue('0'));
    expect(hashValue(0)).not.toBe(hashValue(false));
    expect(hashValue([])).not.toBe(hashValue({}));
    expect(hashValue(['a,b'])).not.toBe(hashValue(['a', 'b']));
    expect(hashValue({ 'a=1,b': 2 })).not.toBe(hashValue({ a: 1, b: 2 }));
  });

  it('throws on NaN, Infinity, circular refs, TypedArrays, ArrayBuffers, and non-plain objects while allowing shared DAG refs', () => {
    expect(() => hashValue(Number.NaN)).toThrow(RangeError);
    expect(() => hashValue(Number.POSITIVE_INFINITY)).toThrow(RangeError);
    expect(() => hashValue(Number.NEGATIVE_INFINITY)).toThrow(RangeError);
    expect(() => hashValue({ nested: [1, { bad: Number.NaN }] })).toThrow(RangeError);
    expect(() => hashValue({ nested: { bad: Number.POSITIVE_INFINITY } })).toThrow(RangeError);

    const cyclic: Record<string, unknown> = { id: 1 };
    cyclic['self'] = cyclic;
    expect(() => hashValue(cyclic)).toThrow(TypeError);

    expect(() => hashValue(new Map([['a', 1]]))).toThrow(TypeError);
    expect(() => hashValue(new Set([1]))).toThrow(TypeError);
    expect(() => hashValue(new Date(0))).toThrow(TypeError);
    expect(() => hashValue(/night/)).toThrow(TypeError);
    expect(() => hashValue(new Uint8Array([1, 2]))).toThrow(TypeError);
    expect(() => hashValue(new Int32Array([1, 2]))).toThrow(TypeError);
    expect(() => hashValue(new DataView(new ArrayBuffer(4)))).toThrow(TypeError);
    expect(() => hashValue(new ArrayBuffer(4))).toThrow(TypeError);
    expect(() => hashValue(() => 1)).toThrow(TypeError);
    expect(() => hashValue(Symbol('s'))).toThrow(TypeError);

    const shared = { x: 7, y: 9 };
    expect(hashValue({ left: shared, right: shared })).toBe(
      hashValue({ left: { x: 7, y: 9 }, right: { x: 7, y: 9 } }),
    );
  });
});

describe('sim/index (createRun, step, stateHash)', () => {
  it('exposes strictly the 3 contracted runtime functions', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('creates valid isolated initial state, resolves optional ContentPack, and validates starterParty', () => {
    const contentPack: ContentPack = {
      version: 1,
      species: [
        {
          id: 'echo_owl',
          name: '夜枭',
          title: '听雾之灵',
          description: '栖于残垣的回声之兽。',
          element: 'water',
          clan: 'echo',
          rarity: 'common',
          preferredRow: 'back',
          baseStats: { maxHp: 40, atk: 12, def: 8, spd: 11 },
          skillIds: ['echo_pulse', 'mist_veil'],
          baseHostility: 15,
          visualSeed: 101,
          silhouetteId: 'avian_owl',
          accentToken: 'water_jade',
        },
      ],
      skills: [],
      affixes: [
        {
          id: 'affix_keen',
          name: '夜瞳',
          description: '提升攻击与速度。',
          rarity: 'uncommon',
          clanAffinity: 'echo',
          statMod: { maxHpBp: 1000, atkBp: 2500, spdFlat: 2 },
        },
      ],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 2,
          speciesId: 'ruin_moth',
          weight: 4,
          tier: 'common',
        },
      ],
    };

    const codexInput: CodexSnapshot = {
      entries: {
        beast_alpha: {
          speciesId: 'beast_alpha',
          seenCount: 3,
          pactedCount: 1,
          discoveredAffixes: ['affix_old'],
        },
      },
      pactedSpeciesCount: 1,
      totalSpeciesCount: 48,
      globalBonusBp: 20,
    };

    const starterAffixes = ['affix_keen'];
    const unlockedRelics = ['relic_lantern'];
    const loadout: Loadout = {
      starterParty: [{ speciesId: 'echo_owl', affixes: starterAffixes }],
      content: contentPack,
      codex: codexInput,
      unlockedRelicIds: unlockedRelics,
    };

    const run = createRun(12345, loadout);
    const hashBeforeMutation = stateHash(run);

    // Mutate external loadout arrays/objects after createRun to ensure zero aliasing.
    (codexInput.entries['beast_alpha']?.discoveredAffixes as string[]).push('mutated');
    starterAffixes.push('mutated_affix');
    unlockedRelics.push('mutated_relic');

    expect(stateHash(run)).toBe(hashBeforeMutation);
    expect(run.version).toBe(1);
    expect(run.seed).toBe(12345);
    expect(run.tick).toBe(0);
    expect(run.fixedStepMs).toBe(50);
    expect(run.phase).toBe('explore');
    expect(run.floor).toBe(1);
    expect(run.maxFloors).toBe(6);
    expect(run.floorHostility).toBe(0);
    expect(run.dungeon.floorIndex).toBe(1);
    expect(run.dungeon.isBossFloor).toBe(false);
    expect(run.dungeon.stairsUnlocked).toBe(true);
    expect(run.dungeon.encounters.length).toBeGreaterThan(0);
    expect(run.dungeon.encounters.every((e) => e.speciesId === 'ruin_moth')).toBe(true);

    const starter = run.party.members[0];
    expect(starter).toBeDefined();
    expect(starter?.speciesId).toBe('echo_owl');
    expect(starter?.element).toBe('water');
    expect(starter?.clan).toBe('echo');
    expect(starter?.row).toBe('front');
    expect(starter?.maxHp).toBe(44); // 40 * 1.1
    expect(starter?.hp).toBe(44);
    expect(starter?.atk).toBe(15); // 12 * 1.25
    expect(starter?.spd).toBe(13); // 11 + 2
    expect(starter?.charge).toBe(1);
    expect(starter?.maxCharge).toBe(4);
    expect(starter?.skillIds).toEqual(['echo_pulse', 'mist_veil']);
    expect(starter?.affixes).toEqual(['affix_keen']);

    expect(run.party.activeIndex).toBe(0);
    expect(run.party.maxSize).toBe(3);
    expect(run.relics).toEqual([]);
    expect(run.battle).toBeNull();
    expect(run.codex.pactedSpeciesCount).toBe(2);
    expect(run.codex.totalSpeciesCount).toBe(48);
    expect(run.codex.globalBonusBp).toBe(Math.floor((2 * 1000) / 48));
    expect(run.codex.entries['echo_owl']?.discoveredAffixes).toEqual(['affix_keen']);
    expect(run.stats.encountersAvoided).toBe(0);
    expect(run.stats.newlyPactedSpeciesIds).toEqual([]);
    expect(run.stats.deathFloor).toBeNull();
    expect(run.stats.deathCause).toBeNull();
    expect(run.lastEvents).toEqual([
      { type: 'run_started', seed: 12345, starterSpeciesIds: ['echo_owl'] },
    ]);

    // Validation bounds for starterParty.
    expect(() => createRun(1, { starterParty: [] })).toThrow(RangeError);
    expect(() =>
      createRun(1, {
        starterParty: [
          { speciesId: 'a' },
          { speciesId: 'b' },
          { speciesId: 'c' },
          { speciesId: 'd' },
        ],
      }),
    ).toThrow(RangeError);
    expect(() => createRun(1, { starterParty: [{ speciesId: '' }] })).toThrow(RangeError);
    expect(() => createRun(1, { starterParty: [{ speciesId: '   ' }] })).toThrow(RangeError);

    // Zero total species codex edge case + custom maxFloors override.
    const zeroTotalCodexRun = createRun(9, {
      starterParty: [{ speciesId: 'starter_echo' }],
      maxFloors: 3,
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: 0,
        globalBonusBp: 0,
      },
    });
    expect(zeroTotalCodexRun.maxFloors).toBe(3);
    expect(zeroTotalCodexRun.codex.globalBonusBp).toBe(0);
    expect(stateHash(zeroTotalCodexRun)).toMatch(/^[0-9a-f]{32}$/);
  });

  it('never mutates deep-frozen RunState across all discrete Input variants', () => {
    const inputs: readonly Input[] = [
      { type: 'wait' },
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'down' },
      { type: 'move', dir: 'left' },
      { type: 'move', dir: 'right' },
      { type: 'interact' },
      { type: 'switch_active', memberIndex: 0 },
      { type: 'switch_active', memberIndex: 2 },
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      { type: 'attempt_pact', targetIndex: 0 },
      { type: 'flee' },
      { type: 'choose_reward', optionIndex: 0 },
      { type: 'descend' },
      { type: 'restart' },
      { type: 'restart', seed: 777 },
    ];

    let state = deepFreeze(createRun(555, { starterParty: [{ speciesId: 'starter_echo' }] }));
    for (const input of inputs) {
      const prevTick = state.tick;
      const next = step(state, input);
      expect(next).not.toBe(state);
      expect(next.tick).toBe(prevTick + 1);
      expect(next.fixedStepMs).toBe(50);
      expect(stateHash(next)).toMatch(/^[0-9a-f]{32}$/);
      state = deepFreeze(next);
    }
  });

  it('preserves identical stateHash across JSON round-trip and 30 resumed steps', () => {
    const dirs: readonly Direction[] = ['up', 'right', 'down', 'left'];
    let continuous = createRun(20260401, {
      starterParty: [{ speciesId: 'starter_echo' }, { speciesId: 'starter_ember' }],
    });

    // Advance 10 initial steps.
    for (let i = 0; i < 10; i += 1) {
      const input: Input =
        continuous.phase === 'battle'
          ? { type: 'flee' }
          : i % 3 === 0
            ? { type: 'wait' }
            : { type: 'move', dir: dirs[i % dirs.length] as Direction };
      continuous = step(continuous, input);
    }

    const serialized = JSON.stringify(continuous);
    let restored = JSON.parse(serialized) as RunState;
    expect(stateHash(restored)).toBe(stateHash(continuous));

    // Resume 30 discrete steps from JSON-restored state and compare hashes every step.
    for (let i = 0; i < 30; i += 1) {
      const input: Input =
        continuous.phase === 'battle'
          ? { type: 'flee' }
          : i % 5 === 0
            ? { type: 'wait' }
            : i % 7 === 0
              ? { type: 'interact' }
              : { type: 'move', dir: dirs[(i + 1) % dirs.length] as Direction };

      continuous = step(continuous, input);
      restored = step(restored, input);
      expect(stateHash(restored)).toBe(stateHash(continuous));
    }
  });

  it('handles dungeon exploration, chasing/engaging beasts, fleeing, descending, restart, and deterministic replay', () => {
    const loadout: Loadout = {
      starterParty: [{ speciesId: 'starter_echo' }],
      codex: {
        entries: {
          ancient_owl: {
            speciesId: 'ancient_owl',
            seenCount: 2,
            pactedCount: 1,
            discoveredAffixes: ['night_vision'],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: 48,
        globalBonusBp: 20,
      },
    };

    let state = createRun(20261128, loadout);
    const recordedInputs: Input[] = [];

    const dispatch = (input: Input): void => {
      recordedInputs.push(input);
      state = step(state, input);
    };

    // Walking into a wall emits move_blocked without incrementing stepsTaken.
    const spawnRoom = state.dungeon.rooms.find((r) => r.kind === 'spawn');
    expect(spawnRoom).toBeDefined();
    if (spawnRoom !== undefined) {
      let wallPos: Point | null = null;
      let wallDir: Direction | null = null;
      const checks: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] =
        [
          { dir: 'up', dx: 0, dy: -1 },
          { dir: 'right', dx: 1, dy: 0 },
          { dir: 'down', dx: 0, dy: 1 },
          { dir: 'left', dx: -1, dy: 0 },
        ];
      for (let y = spawnRoom.y; y < spawnRoom.y + spawnRoom.height && wallDir === null; y += 1) {
        for (let x = spawnRoom.x; x < spawnRoom.x + spawnRoom.width && wallDir === null; x += 1) {
          for (const c of checks) {
            const tile = state.dungeon.tiles[(y + c.dy) * state.dungeon.width + (x + c.dx)];
            if (tile === 'wall') {
              wallPos = { x, y };
              wallDir = c.dir;
              break;
            }
          }
        }
      }
      expect(wallPos).not.toBeNull();
      expect(wallDir).not.toBeNull();
      if (wallPos !== null && wallDir !== null) {
        const positioned = deepFreeze({
          ...state,
          dungeon: {
            ...state.dungeon,
            playerPos: wallPos,
          },
        });
        const blocked = step(positioned, { type: 'move', dir: wallDir });
        expect(blocked.stats.stepsTaken).toBe(positioned.stats.stepsTaken);
        expect(blocked.lastEvents).toEqual([
          { type: 'move_blocked', dir: wallDir, pos: wallPos },
        ]);
      }
    }

    // Descending off stairs is ignored cleanly.
    dispatch({ type: 'descend' });
    expect(state.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'descend', reason: 'not_on_stairs' },
    ]);

    // Walk toward the nearest unresolved encounter on Floor 1 until battle triggers.
    const targetEncounter = state.dungeon.encounters.find((e) => !e.resolved);
    expect(targetEncounter).toBeDefined();
    const targetId = targetEncounter?.id ?? '';

    let sawEncounterMoved = false;
    for (let guard = 0; guard < 120 && state.phase === 'explore'; guard += 1) {
      const tracked = state.dungeon.encounters.find((e) => e.id === targetId);
      if (tracked === undefined) break;
      const dir = findNextDirToward(state.dungeon, tracked.pos);
      if (dir === null) break;
      dispatch({ type: 'move', dir });
      if (state.lastEvents.some((ev) => ev.type === 'encounter_moved')) {
        sawEncounterMoved = true;
      }
    }

    expect(state.phase).toBe('battle');
    expect(state.battle).not.toBeNull();
    expect(state.battle?.enemies.length).toBeGreaterThanOrEqual(1);
    expect(state.battle?.enemyIntents.length).toBeGreaterThanOrEqual(1);
    expect(Number.isInteger(state.battle?.pactFactors.chanceBp)).toBe(true);
    expect(state.lastEvents.some((ev) => ev.type === 'encounter_triggered')).toBe(true);
    expect(state.lastEvents.some((ev) => ev.type === 'phase_changed')).toBe(true);

    const engagedSpeciesId = state.battle?.enemies[0]?.speciesId ?? '';
    expect(state.codex.entries[engagedSpeciesId]?.seenCount).toBeGreaterThanOrEqual(1);

    // Fleeing non-boss battle returns to explore and raises floorHostility.
    dispatch({ type: 'flee' });
    expect(state.phase).toBe('explore');
    expect(state.battle).toBeNull();
    expect(state.floorHostility).toBe(10);
    expect(state.stats.encountersAvoided).toBe(1);
    expect(state.lastEvents).toEqual([
      { type: 'fled', succeeded: true, hostilityDelta: 10 },
      { type: 'phase_changed', from: 'battle', to: 'explore' },
    ]);

    // Wait lets chasing beasts move deterministically and advances RNG.
    const rngBeforeWait = state.rngState;
    dispatch({ type: 'wait' });
    expect(state.rngState).not.toEqual(rngBeforeWait);
    if (state.lastEvents.some((ev) => ev.type === 'encounter_moved')) {
      sawEncounterMoved = true;
    }
    if (state.phase === 'battle') {
      dispatch({ type: 'flee' });
    }
    expect(sawEncounterMoved).toBe(true);

    // Replay the exact recorded input sequence from scratch twice -> identical hash on every step!
    let replayA = deepFreeze(createRun(20261128, loadout));
    let replayB = deepFreeze(createRun(20261128, loadout));
    let replayOther = deepFreeze(createRun(20261129, loadout));

    expect(stateHash(replayA)).toBe(stateHash(replayB));
    expect(stateHash(replayA)).not.toBe(stateHash(replayOther));

    for (let i = 0; i < recordedInputs.length; i += 1) {
      const input = recordedInputs[i] as Input;
      replayA = deepFreeze(step(replayA, input));
      replayB = deepFreeze(step(replayB, input));
      replayOther = deepFreeze(step(replayOther, input));
      expect(stateHash(replayA)).toBe(stateHash(replayB));
      expect(stateHash(replayA)).not.toBe(stateHash(replayOther));
    }
    expect(stateHash(replayA)).toBe(stateHash(state));

    // Boss-locked stairs vs unlocked stairs descent & victory transition.
    const onLockedStairs: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: false,
      },
    });
    const blockedDescend = step(onLockedStairs, { type: 'descend' });
    expect(blockedDescend.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'descend', reason: 'boss_locks_stairs' },
    ]);

    const onUnlockedStairs: RunState = deepFreeze({
      ...onLockedStairs,
      floorHostility: 20,
      dungeon: {
        ...onLockedStairs.dungeon,
        stairsUnlocked: true,
      },
    });
    const floor2 = step(onUnlockedStairs, { type: 'descend' });
    expect(floor2.floor).toBe(2);
    expect(floor2.floorHostility).toBe(0);
    expect(floor2.dungeon.floorIndex).toBe(2);
    expect(floor2.rngState).not.toEqual(onUnlockedStairs.rngState);
    expect(floor2.lastEvents).toEqual([
      { type: 'floor_descended', floor: 2, isBossFloor: false },
    ]);

    // Interact on stairs behaves like descend; Floor 3 is a boss floor with locked stairs.
    const floor2OnStairs: RunState = deepFreeze({
      ...floor2,
      dungeon: {
        ...floor2.dungeon,
        playerPos: floor2.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    });
    const floor3 = step(floor2OnStairs, { type: 'interact' });
    expect(floor3.floor).toBe(3);
    expect(floor3.dungeon.isBossFloor).toBe(true);
    expect(floor3.dungeon.stairsUnlocked).toBe(false);
    expect(floor3.lastEvents).toEqual([
      { type: 'floor_descended', floor: 3, isBossFloor: true },
    ]);

    // Descending from final floor transitions to victory.
    const finalFloorOnStairs: RunState = deepFreeze({
      ...floor3,
      floor: floor3.maxFloors,
      dungeon: {
        ...floor3.dungeon,
        playerPos: floor3.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    });
    const victory = step(finalFloorOnStairs, { type: 'descend' });
    expect(victory.phase).toBe('victory');
    expect(victory.lastEvents).toEqual([
      { type: 'phase_changed', from: 'explore', to: 'victory' },
    ]);

    // Stepping onto an unclaimed shrine via step() emits shrine_claimed and marks it claimed.
    const targetShrine = floor2.dungeon.shrines.find((s) => !s.claimed);
    expect(targetShrine).toBeDefined();
    if (targetShrine !== undefined) {
      const shrineAdj: readonly { readonly x: number; readonly y: number; readonly dir: 'up' | 'down' | 'left' | 'right' }[] = [
        { x: targetShrine.pos.x, y: targetShrine.pos.y + 1, dir: 'up' },
        { x: targetShrine.pos.x, y: targetShrine.pos.y - 1, dir: 'down' },
        { x: targetShrine.pos.x + 1, y: targetShrine.pos.y, dir: 'left' },
        { x: targetShrine.pos.x - 1, y: targetShrine.pos.y, dir: 'right' },
      ];
      const launch = shrineAdj.find(
        (c) =>
          c.x >= 0 &&
          c.x < floor2.dungeon.width &&
          c.y >= 0 &&
          c.y < floor2.dungeon.height &&
          floor2.dungeon.tiles[c.y * floor2.dungeon.width + c.x] !== 'wall',
      );
      expect(launch).toBeDefined();
      if (launch !== undefined) {
        const beforeShrine: RunState = deepFreeze({
          ...floor2,
          dungeon: {
            ...floor2.dungeon,
            playerPos: { x: launch.x, y: launch.y },
          },
        });
        const afterShrine = step(beforeShrine, { type: 'move', dir: launch.dir });
        expect(afterShrine.lastEvents.some((ev) => ev.type === 'shrine_claimed' && ev.shrineId === targetShrine.id)).toBe(true);
        expect(afterShrine.dungeon.shrines.find((s) => s.id === targetShrine.id)?.claimed).toBe(true);
      }
    }

    // Trigger a REAL Floor 3 boss battle via step() and verify boss_appeared, bondCondition, and flee denial.
    const floor3Boss = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(floor3Boss).toBeDefined();
    let bossBattleState: RunState = floor3;
    if (floor3Boss !== undefined) {
      const bossAdj: readonly { readonly x: number; readonly y: number; readonly dir: 'up' | 'down' | 'left' | 'right' }[] = [
        { x: floor3Boss.pos.x, y: floor3Boss.pos.y + 1, dir: 'up' },
        { x: floor3Boss.pos.x, y: floor3Boss.pos.y - 1, dir: 'down' },
        { x: floor3Boss.pos.x + 1, y: floor3Boss.pos.y, dir: 'left' },
        { x: floor3Boss.pos.x - 1, y: floor3Boss.pos.y, dir: 'right' },
      ];
      const approach = bossAdj.find(
        (c) =>
          c.x >= 0 &&
          c.x < floor3.dungeon.width &&
          c.y >= 0 &&
          c.y < floor3.dungeon.height &&
          floor3.dungeon.tiles[c.y * floor3.dungeon.width + c.x] !== 'wall' &&
          !floor3.dungeon.encounters.some((e) => !e.resolved && e.pos.x === c.x && e.pos.y === c.y),
      );
      expect(approach).toBeDefined();
      if (approach !== undefined) {
        const beforeBoss: RunState = deepFreeze({
          ...floor3,
          dungeon: {
            ...floor3.dungeon,
            playerPos: { x: approach.x, y: approach.y },
          },
        });
        bossBattleState = deepFreeze(step(beforeBoss, { type: 'move', dir: approach.dir }));
      }
    }
    expect(bossBattleState.phase).toBe('battle');
    expect(bossBattleState.battle?.isBoss).toBe(true);
    expect(bossBattleState.battle?.pactFactors.bondCondition).toEqual({ kind: 'shield_broken' });
    expect(bossBattleState.battle?.pactFactors.conditionMet).toBe(false);
    expect(bossBattleState.lastEvents.some((ev) => ev.type === 'boss_appeared')).toBe(true);
    expect(bossBattleState.lastEvents.some((ev) => ev.type === 'encounter_triggered' && ev.tier === 'boss')).toBe(true);

    const bossFlee = step(bossBattleState, { type: 'flee' });
    expect(bossFlee.phase).toBe('battle');
    expect(bossFlee.lastEvents).toEqual([
      { type: 'fled', succeeded: false, hostilityDelta: 0 },
    ]);

    // Encounter weight sanitization: <= 0 / NaN / Infinity / blank skipped; 0.5 -> 1; 999 -> 200.
    const fracOnlyRun = createRun(7001, {
      starterParty: [{ speciesId: 'starter_echo' }],
      content: {
        version: 1,
        species: [],
        skills: [],
        affixes: [],
        relics: [],
        encounters: [
          { floorMin: 1, floorMax: 1, speciesId: 'zero_weight', weight: 0, tier: 'common' },
          { floorMin: 1, floorMax: 1, speciesId: 'neg_weight', weight: -5, tier: 'common' },
          { floorMin: 1, floorMax: 1, speciesId: 'nan_weight', weight: Number.NaN, tier: 'common' },
          { floorMin: 1, floorMax: 1, speciesId: 'inf_weight', weight: Number.POSITIVE_INFINITY, tier: 'common' },
          { floorMin: 1, floorMax: 1, speciesId: '   ', weight: 5, tier: 'common' },
          { floorMin: 1, floorMax: 1, speciesId: '  frac_weight  ', weight: 0.5, tier: 'common' },
        ],
      },
    });
    expect(fracOnlyRun.dungeon.encounters.length).toBeGreaterThan(0);
    for (const enc of fracOnlyRun.dungeon.encounters) {
      expect(enc.speciesId).toBe('frac_weight');
    }

    let sawFracInClampedPool = false;
    for (let s = 7001; s <= 7080; s += 1) {
      const sanitizedRun = createRun(s, {
        starterParty: [{ speciesId: 'starter_echo' }],
        content: {
          version: 1,
          species: [],
          skills: [],
          affixes: [],
          relics: [],
          encounters: [
            { floorMin: 1, floorMax: 1, speciesId: 'zero_weight', weight: 0, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'neg_weight', weight: -5, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'nan_weight', weight: Number.NaN, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'inf_weight', weight: Number.POSITIVE_INFINITY, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: '   ', weight: 5, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'frac_weight', weight: 0.5, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'huge_weight', weight: 999, tier: 'common' },
          ],
        },
      });
      const canonicalRun = createRun(s, {
        starterParty: [{ speciesId: 'starter_echo' }],
        content: {
          version: 1,
          species: [],
          skills: [],
          affixes: [],
          relics: [],
          encounters: [
            { floorMin: 1, floorMax: 1, speciesId: 'frac_weight', weight: 1, tier: 'common' },
            { floorMin: 1, floorMax: 1, speciesId: 'huge_weight', weight: 200, tier: 'common' },
          ],
        },
      });
      expect(stateHash(sanitizedRun)).toBe(stateHash(canonicalRun));
      expect(sanitizedRun.dungeon.encounters.length).toBeGreaterThan(0);
      for (const enc of sanitizedRun.dungeon.encounters) {
        expect(['frac_weight', 'huge_weight']).toContain(enc.speciesId);
        if (enc.speciesId === 'frac_weight') {
          sawFracInClampedPool = true;
        }
      }
    }
    expect(sawFracInClampedPool).toBe(true);
    expect(() => hashValue(new Error('non_plain'))).toThrow(TypeError);
    expect(() => hashValue(new WeakMap())).toThrow(TypeError);

    // Restart preserves codex, resets floor/hostility/stats, increments tick monotonically.
    const restarted = step(victory, { type: 'restart', seed: 9999 });
    expect(restarted.seed).toBe(9999);
    expect(restarted.floor).toBe(1);
    expect(restarted.floorHostility).toBe(0);
    expect(restarted.phase).toBe('explore');
    expect(restarted.stats.stepsTaken).toBe(0);
    expect(restarted.codex.entries['ancient_owl']?.pactedCount).toBe(1);
    expect(restarted.tick).toBe(victory.tick + 1);

    // Party switching with living vs fainted member.
    const allyAlive: CreatureInstance = {
      ...(restarted.party.members[0] as CreatureInstance),
      uid: 'beast_ally_1',
      speciesId: 'ally_ember',
      hp: 20,
    };
    const allyFainted: CreatureInstance = {
      ...allyAlive,
      uid: 'beast_ally_2',
      hp: 0,
    };
    const multiPartyState: RunState = deepFreeze({
      ...restarted,
      party: {
        ...restarted.party,
        members: [restarted.party.members[0] as CreatureInstance, allyAlive, allyFainted],
      },
    });

    const switched = step(multiPartyState, { type: 'switch_active', memberIndex: 1 });
    expect(switched.party.activeIndex).toBe(1);
    expect(switched.party.members[0]?.row).toBe('back');
    expect(switched.party.members[1]?.row).toBe('front');
    expect(switched.lastEvents).toEqual([
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
    ]);

    const switchFainted = step(switched, { type: 'switch_active', memberIndex: 2 });
    expect(switchFainted.party.activeIndex).toBe(1);
    expect(switchFainted.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'switch_active', reason: 'member_fainted' },
    ]);
  });
});

describe('architecture & originality boundary guard', () => {
  const repoRoot = path.resolve(import.meta.dirname, '..');
  const simDir = path.join(repoRoot, 'src', 'sim');
  const srcDir = path.join(repoRoot, 'src');
  const docsDir = path.join(repoRoot, 'docs');
  const toolsDir = path.join(repoRoot, 'tools');

  it('keeps src/sim strictly free of Phaser, Node APIs, ../data, DOM/Canvas, and nondeterministic globals', () => {
    const simFiles = listFilesRecursive(simDir, ['.ts']);
    expect(simFiles.length).toBeGreaterThanOrEqual(4);

    const forbiddenSimPatterns: readonly { readonly label: string; readonly regex: RegExp }[] = [
      { label: 'phaser import', regex: /(?:from|import|require)\s*\(?['"]phaser\b/i },
      { label: 'node:* import', regex: /(?:from|import|require)\s*\(?['"]node:/i },
      { label: '../data import', regex: /(?:from|import|require)\s*\(?['"](?:\.\.\/)+data(?:\/|['"])/i },
      { label: 'window reference', regex: /\bwindow\b/ },
      { label: 'document reference', regex: /\bdocument\b/ },
      { label: 'DOM reference', regex: /\bDOM\b/ },
      { label: 'Canvas reference', regex: /\bCanvas\b|\bHTMLCanvasElement\b/ },
      { label: 'Math.random', regex: /\bMath\.random\b/ },
      { label: 'Date.now', regex: /\bDate\.now\b/ },
      { label: 'performance.now', regex: /\bperformance\.now\b/ },
      { label: 'new Date', regex: /\bnew\s+Date\b/ },
      { label: 'crypto reference', regex: /\bcrypto\./ },
      { label: 'localStorage reference', regex: /\blocalStorage\b/ },
      { label: 'Intl reference', regex: /\bIntl\./ },
      { label: 'process reference', regex: /\bprocess\b/ },
      { label: 'Buffer reference', regex: /\bBuffer\b/ },
    ];

    const violations: string[] = [];
    for (const filePath of simFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(repoRoot, filePath);
      for (const rule of forbiddenSimPatterns) {
        if (rule.regex.test(content)) {
          violations.push(`${rel}: forbidden ${rule.label}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('forbids deep imports into src/sim/* from outside src/sim/** and tests/**', () => {
    const srcExternalFiles = listFilesRecursive(srcDir, ['.ts', '.tsx', '.js', '.mjs']).filter(
      (filePath) => {
        const rel = path.relative(simDir, filePath);
        return rel.startsWith('..') || path.isAbsolute(rel);
      },
    );
    const toolFiles = listFilesRecursive(toolsDir, ['.ts', '.tsx', '.js', '.mjs']);
    const filesToCheck = [...srcExternalFiles, ...toolFiles];
    expect(filesToCheck.length).toBeGreaterThanOrEqual(1);

    const importSpecifierRegex = /(?:from\s+|import\s*\(?|require\s*\()\s*['"]([^'"]+)['"]/g;
    const allowedSubpaths = new Set(['index', 'index.ts', 'index.js']);
    const violations: string[] = [];

    for (const filePath of filesToCheck) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(repoRoot, filePath);
      for (const match of content.matchAll(importSpecifierRegex)) {
        const specifier = match[1];
        if (specifier === undefined) continue;
        const deepSimMatch = /(?:^|\/)sim\/(.+)$/.exec(specifier);
        if (deepSimMatch !== null) {
          const subpath = deepSimMatch[1] ?? '';
          if (!allowedSubpaths.has(subpath)) {
            violations.push(`${rel}: forbidden deep sim import "${specifier}"`);
          }
        }
      }
    }

    expect(violations).toEqual([]);
  });

  it('enforces the originality redline across src/, docs/, tools/, tests/, and index.html', () => {
    const forbiddenOriginalityRegexes: readonly RegExp[] = [
      new RegExp(decodeTerm([112, 111, 107, 101, 109, 111, 110]), 'i'),
      new RegExp(decodeTerm([112, 111, 107, 233, 109, 111, 110]), 'i'),
      new RegExp(`\\b${decodeTerm([112, 111, 107, 101])}`, 'i'),
      new RegExp(
        decodeTerm([112, 111, 99, 107, 101, 116, 32, 109, 111, 110, 115, 116, 101, 114]),
        'i',
      ),
      new RegExp(decodeTerm([31934, 28789, 29699])),
      new RegExp(decodeTerm([22823, 24072, 29699])),
      new RegExp(decodeTerm([23453, 21487, 26790])),
      new RegExp(decodeTerm([21475, 34955, 22934, 24618])),
    ];

    const testsDir = path.join(repoRoot, 'tests');
    const files = [
      ...listFilesRecursive(srcDir, ['.ts', '.tsx', '.js', '.mjs']),
      ...listFilesRecursive(docsDir, ['.md']),
      ...listFilesRecursive(toolsDir, ['.ts', '.tsx', '.js', '.mjs', '.md']),
      ...listFilesRecursive(testsDir, ['.ts', '.tsx', '.js', '.mjs']),
    ];
    const indexHtmlPath = path.join(repoRoot, 'index.html');
    if (fs.existsSync(indexHtmlPath)) {
      files.push(indexHtmlPath);
    }
    expect(files.length).toBeGreaterThanOrEqual(6);

    const violations: string[] = [];
    for (const filePath of files) {
      const content = fs.readFileSync(filePath, 'utf8');
      const rel = path.relative(repoRoot, filePath);
      for (const regex of forbiddenOriginalityRegexes) {
        if (regex.test(content)) {
          violations.push(`${rel}: matched forbidden originality pattern ${regex.source}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
