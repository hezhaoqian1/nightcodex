import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
} from '../src/save/progression';
import {
  loadMetaSave,
  loadRunSave,
  META_STORAGE_KEY,
  parseBootQuery,
  resolveBootPlan,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveMetaProgress,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { computeVisible, updateFloorVisibility } from '../src/sim/dungeon/fov';
import { findPath } from '../src/sim/dungeon/movement';
import {
  createRun,
  stateHash,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type Point,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';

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

function writeTamperedRun(
  storage: StorageLike,
  mutatedState: RunState,
  options?: { readonly content?: ContentPack },
): ReturnType<typeof loadRunSave> {
  const hash = stateHash(mutatedState);
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796600000000,
      stateHash: hash,
      state: mutatedState,
    }),
  );
  return loadRunSave(storage, options);
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const onStairs: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(onStairs, { type: 'descend' }, content);
  }
  return state;
}

function manhattan(a: Point, b: Point): number {
  return Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
}

function findAdjacentMoveToTarget(
  dungeon: RunState['dungeon'],
  target: Point,
): { readonly from: Point; readonly dir: Direction } {
  const candidates: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: Direction }> = [
    { dx: -1, dy: 0, dir: 'right' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 0, dy: 1, dir: 'up' },
  ];
  for (const c of candidates) {
    const x = target.x + c.dx;
    const y = target.y + c.dy;
    if (
      x >= 0 &&
      y >= 0 &&
      x < dungeon.width &&
      y < dungeon.height &&
      dungeon.tiles[y * dungeon.width + x] !== 'wall' &&
      !dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    ) {
      return { from: { x, y }, dir: c.dir };
    }
  }
  throw new Error(`No walkable neighbor around (${target.x}, ${target.y})`);
}

function isCleanStagingTile(floor: RunState['dungeon'], p: Point, excludePos: Point): boolean {
  if (p.x < 1 || p.x >= floor.width - 1 || p.y < 1 || p.y >= floor.height - 1) {
    return false;
  }
  if (floor.tiles[p.y * floor.width + p.x] === 'wall') {
    return false;
  }
  if (p.x === excludePos.x && p.y === excludePos.y) {
    return false;
  }
  if (p.x === floor.stairsPos.x && p.y === floor.stairsPos.y) {
    return false;
  }
  if (floor.shrines.some((s) => s.pos.x === p.x && s.pos.y === p.y)) {
    return false;
  }
  if ((floor.sanctuaries ?? []).some((s) => s.pos.x === p.x && s.pos.y === p.y)) {
    return false;
  }
  if ((floor.vaults ?? []).some((v) => v.pos.x === p.x && v.pos.y === p.y)) {
    return false;
  }
  if ((floor.altars ?? []).some((a) => a.pos.x === p.x && a.pos.y === p.y)) {
    return false;
  }
  if ((floor.eliteTrials ?? []).some((t) => t.pos.x === p.x && t.pos.y === p.y)) {
    return false;
  }
  if ((floor.traps ?? []).some((t) => t.pos.x === p.x && t.pos.y === p.y)) {
    return false;
  }
  return true;
}

function findStepOntoAndLeashGeometry(
  floor: RunState['dungeon'],
  nodePos: Point,
): { readonly lurePlayerPos: Point; readonly chaserStartPos: Point; readonly farPlayerPos: Point } | null {
  const neighbors: Point[] = [
    { x: nodePos.x + 1, y: nodePos.y },
    { x: nodePos.x - 1, y: nodePos.y },
    { x: nodePos.x, y: nodePos.y + 1 },
    { x: nodePos.x, y: nodePos.y - 1 },
  ].filter((p) => isCleanStagingTile(floor, p, nodePos));

  let lurePlayerPos: Point | null = null;
  let chaserStartPos: Point | null = null;
  for (let i = 0; i < neighbors.length && lurePlayerPos === null; i += 1) {
    for (let j = i + 1; j < neighbors.length; j += 1) {
      const a = neighbors[i]!;
      const b = neighbors[j]!;
      if (manhattan(a, b) === 2) {
        lurePlayerPos = a;
        chaserStartPos = b;
        if (a.x === b.x || a.y === b.y) {
          break;
        }
      }
    }
  }
  if (lurePlayerPos === null || chaserStartPos === null) {
    return null;
  }

  const nodeIdx = nodePos.y * floor.width + nodePos.x;
  let farPlayerPos: Point | null = null;
  for (let y = 1; y < floor.height - 1 && farPlayerPos === null; y += 1) {
    for (let x = 1; x < floor.width - 1; x += 1) {
      const candidate: Point = { x, y };
      if (!isCleanStagingTile(floor, candidate, nodePos)) {
        continue;
      }
      if (manhattan(nodePos, candidate) <= 12) {
        continue;
      }
      const los = computeVisible(
        floor.width,
        floor.height,
        floor.tiles,
        candidate,
        floor.width + floor.height,
      );
      if (los[nodeIdx] === true) {
        continue;
      }
      const path = findPath(floor, nodePos, candidate, {
        avoidTraps: true,
        avoidStaticPois: true,
      });
      if (path === null || path.length - 1 > 16) {
        farPlayerPos = candidate;
        break;
      }
    }
  }

  if (farPlayerPos === null) {
    return null;
  }
  return { lurePlayerPos, chaserStartPos, farPlayerPos };
}

function stepIntoEncounterWithPack(
  run: RunState,
  pack: ContentPack,
  encounterIndex = 0,
): RunState {
  const enc = run.dungeon.encounters[encounterIndex]!;
  const { from, dir } = findAdjacentMoveToTarget(run.dungeon, enc.pos);
  const movedFloor = updateFloorVisibility({
    ...run.dungeon,
    playerPos: from,
    encounters: run.dungeon.encounters.map((e, idx) =>
      idx === encounterIndex ? { ...e, resolved: false, aiState: 'idle' as const } : { ...e, resolved: true },
    ),
  });
  const staged: RunState = {
    ...run,
    dungeon: movedFloor,
  };
  return step(staged, { type: 'move', dir }, pack);
}

describe('[R56-1][P1] Non-boss encounter leash-deaggro onto spent vault/altar/eliteTrial/trap with encountersAvoided === 0', () => {
  type SpentKind = 'vault' | 'altar' | 'eliteTrial' | 'trap_triggered' | 'trap_disarmed';

  function findFloorWithSpentNodeAndLeash(kind: SpentKind): {
    readonly baseState: RunState;
    readonly spentState: RunState;
    readonly nodePos: Point;
    readonly geometry: {
      readonly lurePlayerPos: Point;
      readonly chaserStartPos: Point;
      readonly farPlayerPos: Point;
    };
  } {
    for (let seed = 20261201; seed < 20261320; seed += 1) {
      const f1 = createRun(seed, {
        starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
        maxFloors: 5,
        content: CONTENT_PACK,
        vaultMode: true,
        altarMode: true,
        eliteTrialMode: true,
        trapMode: true,
      });
      const floor2 = descendToFloor(f1, 2, CONTENT_PACK);
      if (floor2.dungeon.encounters.length === 0) {
        continue;
      }

      let nodePos: Point | null = null;
      let spentFloor = floor2.dungeon;

      if (kind === 'vault') {
        const vault = floor2.dungeon.vaults?.[0];
        if (vault === undefined) continue;
        nodePos = vault.pos;
        spentFloor = {
          ...floor2.dungeon,
          vaults: floor2.dungeon.vaults!.map((v) =>
            v.id === vault.id ? { ...v, opened: true } : v,
          ),
        };
      } else if (kind === 'altar') {
        const altar = floor2.dungeon.altars?.[0];
        if (altar === undefined) continue;
        nodePos = altar.pos;
        spentFloor = {
          ...floor2.dungeon,
          altars: floor2.dungeon.altars!.map((a) =>
            a.id === altar.id ? { ...a, used: true } : a,
          ),
        };
      } else if (kind === 'eliteTrial') {
        const trial = floor2.dungeon.eliteTrials?.[0];
        if (trial === undefined) continue;
        nodePos = trial.pos;
        spentFloor = {
          ...floor2.dungeon,
          eliteTrials: floor2.dungeon.eliteTrials!.map((t) =>
            t.id === trial.id ? { ...t, resolved: true } : t,
          ),
        };
      } else if (kind === 'trap_triggered') {
        const trap = floor2.dungeon.traps?.[0];
        if (trap === undefined) continue;
        nodePos = trap.pos;
        spentFloor = {
          ...floor2.dungeon,
          traps: floor2.dungeon.traps!.map((t) =>
            t.id === trap.id ? { ...t, triggered: true, visible: true } : t,
          ),
        };
      } else {
        const trap = floor2.dungeon.traps?.[0];
        if (trap === undefined) continue;
        nodePos = trap.pos;
        spentFloor = {
          ...floor2.dungeon,
          traps: floor2.dungeon.traps!.map((t) =>
            t.id === trap.id ? { ...t, disarmed: true, visible: true } : t,
          ),
        };
      }

      const geometry = findStepOntoAndLeashGeometry(spentFloor, nodePos);
      if (geometry !== null) {
        return {
          baseState: floor2,
          spentState: { ...floor2, dungeon: spentFloor },
          nodePos,
          geometry,
        };
      }
    }
    throw new Error(`Failed to find floor with leash geometry for ${kind}`);
  }

  for (const kind of [
    'vault',
    'altar',
    'eliteTrial',
    'trap_triggered',
    'trap_disarmed',
  ] as const) {
    it(`round-trips real step() leash-deaggro onto spent ${kind} with encountersAvoided === 0 and rejects active-node / idle-boss tampering`, () => {
      const { baseState, spentState, nodePos, geometry } = findFloorWithSpentNodeAndLeash(kind);
      const storage = createMemoryStorage();

      // 1. Real step(): chasing non-boss encounter steps ONTO the spent node
      const stagedChaser: RunState = {
        ...spentState,
        stats: { ...spentState.stats, encountersAvoided: 0 },
        dungeon: updateFloorVisibility({
          ...spentState.dungeon,
          playerPos: geometry.lurePlayerPos,
          encounters: spentState.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  pos: geometry.chaserStartPos,
                  tier: 'common' as const,
                  aiState: 'chasing' as const,
                  aggroRadius: 4,
                  resolved: false,
                }
              : { ...e, resolved: true },
          ),
        }),
      };

      const chaserOnNode = step(stagedChaser, { type: 'wait' }, CONTENT_PACK);
      expect(chaserOnNode.phase).toBe('explore');
      expect(chaserOnNode.dungeon.encounters[0]!.pos).toEqual(nodePos);
      expect(chaserOnNode.dungeon.encounters[0]!.aiState).toBe('chasing');
      expect(chaserOnNode.stats.encountersAvoided).toBe(0);

      // 2. Real step(): player breaks LOS beyond leashRadius + walkLeash -> encounter leash-deaggros to 'idle' ON spent node
      const beforeDeaggro: RunState = {
        ...chaserOnNode,
        dungeon: updateFloorVisibility({
          ...chaserOnNode.dungeon,
          playerPos: geometry.farPlayerPos,
        }),
      };
      const deaggroed = step(beforeDeaggro, { type: 'wait' }, CONTENT_PACK);
      expect(deaggroed.phase).toBe('explore');
      expect(deaggroed.dungeon.encounters[0]!.pos).toEqual(nodePos);
      expect(deaggroed.dungeon.encounters[0]!.aiState).toBe('idle');
      expect(deaggroed.dungeon.encounters[0]!.resolved).toBe(false);
      expect(deaggroed.stats.encountersAvoided).toBe(0);

      // Legitimate save MUST succeed and reload cleanly!
      expect(saveRunState(deaggroed, storage, () => 1796600010000)).toEqual({ ok: true });
      const loaded = loadRunSave(storage);
      expect(loaded.status, `real leash-deaggro on spent ${kind}`).toBe('ok');
      if (loaded.status === 'ok') {
        expect(stateHash(loaded.data.state)).toBe(stateHash(deaggroed));
      }

      // 3. Anti-tamper control A: non-boss 'idle' encounter on ACTIVE (unspent) node with encountersAvoided === 0 MUST be rejected!
      const activeNodeTampered: RunState = {
        ...baseState,
        stats: { ...baseState.stats, encountersAvoided: 0 },
        dungeon: updateFloorVisibility({
          ...baseState.dungeon,
          playerPos: geometry.farPlayerPos,
          encounters: baseState.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  pos: nodePos,
                  tier: 'common' as const,
                  aiState: 'idle' as const,
                  resolved: false,
                }
              : { ...e, resolved: true },
          ),
        }),
      };
      expect(saveRunState(activeNodeTampered, storage, () => 1796600011000).ok).toBe(false);
      expect(
        writeTamperedRun(storage, activeNodeTampered).status,
        `forged idle non-boss on active ${kind} (encountersAvoided=0)`,
      ).toBe('corrupted');

      // 4. Anti-tamper control B: idle BOSS overlapping SPENT node (even with encountersAvoided > 0) MUST be rejected!
      const idleBossOnSpent: RunState = {
        ...deaggroed,
        stats: { ...deaggroed.stats, encountersAvoided: 2 },
        dungeon: {
          ...deaggroed.dungeon,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: deaggroed.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  pos: nodePos,
                  tier: 'boss' as const,
                  aiState: 'idle' as const,
                  resolved: false,
                }
              : e,
          ),
        },
      };
      expect(saveRunState(idleBossOnSpent, storage, () => 1796600012000).ok).toBe(false);
      expect(
        writeTamperedRun(storage, idleBossOnSpent).status,
        `forged idle boss on spent ${kind} (encountersAvoided=2)`,
      ).toBe('corrupted');

      // 5. Anti-tamper control C: idle BOSS overlapping ACTIVE node (even with encountersAvoided > 0) MUST be rejected!
      const idleBossOnActive: RunState = {
        ...activeNodeTampered,
        stats: { ...activeNodeTampered.stats, encountersAvoided: 2 },
        dungeon: {
          ...activeNodeTampered.dungeon,
          isBossFloor: true,
          stairsUnlocked: false,
          encounters: activeNodeTampered.dungeon.encounters.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  pos: nodePos,
                  tier: 'boss' as const,
                  aiState: 'idle' as const,
                  resolved: false,
                }
              : e,
          ),
        },
      };
      expect(saveRunState(idleBossOnActive, storage, () => 1796600013000).ok).toBe(false);
      expect(
        writeTamperedRun(storage, idleBossOnActive).status,
        `forged idle boss on active ${kind} (encountersAvoided=2)`,
      ).toBe('corrupted');
    });
  }
});

describe('[R56-2][P1] Turn-1 battle save validation for enemy on_enter -> party on_hit retaliation and detonate_status', () => {
  function buildCustomPackWithSkills(
    extraSkills: readonly SkillDef[],
    speciesSkillOverrides: Readonly<Record<string, readonly string[]>>,
    encounters: ContentPack['encounters'],
  ): ContentPack {
    const overrideIds = new Set(extraSkills.map((s) => s.id));
    const skills: SkillDef[] = [
      ...CONTENT_PACK.skills.filter((s) => !overrideIds.has(s.id)),
      ...extraSkills,
    ];
    const species: SpeciesDef[] = CONTENT_PACK.species.map((sp) => {
      const replacement = speciesSkillOverrides[sp.id];
      return replacement !== undefined ? { ...sp, skillIds: replacement } : sp;
    });
    return {
      ...CONTENT_PACK,
      skills,
      species,
      encounters,
    };
  }

  it('accepts real Turn-1 save when enemy on_enter damage triggers party on_hit shield break and Wu Xing advantage hits, and rejects forged Turn-1 claims without enemy on_enter damage', () => {
    // Party lead `seal_gate` gets a damaging water AoE 2-hit `on_hit` counter (NO on_enter skill at all!).
    // Water has Wu Xing advantage against Fire (`echo_torch`, bondCondition: advantage_hits 2)
    // and breaks shield on both `seal_edict` (bondCondition: shield_broken) and `echo_torch`.
    const counterSkill: SkillDef = {
      id: 'seal_arch_seal',
      name: '双阙反潮',
      description: 'on_hit water 2-hit AoE counter for R56-2 repro',
      element: 'water',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_all',
      effect: 'damage',
      power: 24,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 24, hits: 2 }],
    };

    // Encounter A: [seal_edict (shield_broken, front), echo_torch (advantage_hits, fire, on_enter echo_spark_in damage, back)]
    const packWithEnemyOnEnter = buildCustomPackWithSkills(
      [counterSkill],
      {
        seal_gate: ['seal_pillar_press', 'seal_arch_seal'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'seal_edict',
          weight: 100,
          tier: 'common',
          enemySlots: [
            { speciesId: 'seal_edict', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'echo_torch', row: 'back', levelScaleBp: 10000 },
          ],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );

    const runA = createRun(56001, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packWithEnemyOnEnter,
    });
    const battleA = stepIntoEncounterWithPack(runA, packWithEnemyOnEnter);
    expect(battleA.phase).toBe('battle');
    expect(battleA.battle).not.toBeNull();
    const bA = battleA.battle!;
    const edict = bA.enemies.find((e) => e.speciesId === 'seal_edict')!;
    const torch = bA.enemies.find((e) => e.speciesId === 'echo_torch')!;
    expect(bA.turn).toBe(1);
    // Real enterBattle: echo_torch's on_enter `echo_spark_in` damaged seal_gate -> seal_arch_seal on_hit fired!
    // That broke seal_edict's shield AND landed 2 water>fire advantage hits on echo_torch on Turn 1!
    expect(bA.enemyShieldBroken).toBe(true);
    expect(bA.brokenEnemyUids).toContain(edict.uid);
    expect(bA.enemyAdvantageHits).toBe(2);
    expect(bA.enemyAdvantageHitsByUid?.[torch.uid]).toBe(2);

    const storage = createMemoryStorage();
    expect(
      saveRunState(battleA, storage, () => 1796600020000, { content: packWithEnemyOnEnter }),
    ).toEqual({ ok: true });
    const loadedA = loadRunSave(storage, { content: packWithEnemyOnEnter });
    expect(loadedA.status, 'real Turn-1 enemy on_enter -> party on_hit shield break + advantage hits').toBe('ok');
    if (loadedA.status === 'ok') {
      expect(stateHash(loadedA.data.state)).toBe(stateHash(battleA));
    }

    // Anti-tamper 1: Exceeding tight per-unit once-per-turn on_hit advantage bound (forged 3 > max 2) MUST be rejected!
    const forgedOverBound: RunState = {
      ...battleA,
      battle: {
        ...bA,
        enemyAdvantageHits: 3,
        enemyAdvantageHitsByUid: { [torch.uid]: 3 },
      },
    };
    expect(
      saveRunState(forgedOverBound, storage, () => 1796600021000, { content: packWithEnemyOnEnter }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedOverBound, { content: packWithEnemyOnEnter }).status,
      'forged Turn-1 advantage hits exceeding per-unit on_hit bound (3 > 2)',
    ).toBe('corrupted');

    // Anti-tamper 2: Same party lead (with damaging water on_hit counter), but enemies have NO on_enter damage!
    // (`seal_edict` only grants shield via `seal_decree`; `seal_brand` has no on_enter skill at all!)
    const packNoEnemyOnEnter = buildCustomPackWithSkills(
      [counterSkill],
      {
        seal_gate: ['seal_pillar_press', 'seal_arch_seal'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'seal_edict',
          weight: 100,
          tier: 'common',
          enemySlots: [
            { speciesId: 'seal_edict', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'seal_brand', row: 'back', levelScaleBp: 10000 },
          ],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );

    const runNoEnter = createRun(56002, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packNoEnemyOnEnter,
    });
    const battleNoEnter = stepIntoEncounterWithPack(runNoEnter, packNoEnemyOnEnter);
    expect(battleNoEnter.phase).toBe('battle');
    const bNo = battleNoEnter.battle!;
    const edictNo = bNo.enemies.find((e) => e.speciesId === 'seal_edict')!;
    const brandNo = bNo.enemies.find((e) => e.speciesId === 'seal_brand')!;
    expect(bNo.turn).toBe(1);
    expect(bNo.enemyShieldBroken).toBe(false);
    expect(bNo.enemyAdvantageHits).toBe(0);

    // Forged Turn-1 shield_broken on seal_edict when NO enemy has on_enter damage -> MUST reject!
    const forgedShieldBreak: RunState = {
      ...battleNoEnter,
      battle: {
        ...bNo,
        enemies: bNo.enemies.map((e) => (e.uid === edictNo.uid ? { ...e, shield: 0 } : e)),
        enemyShieldBroken: true,
        brokenEnemyUids: [edictNo.uid],
        pactTargetUid: edictNo.uid,
        pactFactors: {
          ...bNo.pactFactors,
          conditionMet: true,
        },
      },
    };
    expect(
      saveRunState(forgedShieldBreak, storage, () => 1796600022000, { content: packNoEnemyOnEnter }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedShieldBreak, { content: packNoEnemyOnEnter }).status,
      'forged Turn-1 shield break when no enemy has on_enter damage',
    ).toBe('corrupted');

    // Forged Turn-1 advantage_hits on fire seal_brand when NO enemy has on_enter damage -> MUST reject!
    const forgedAdvHits: RunState = {
      ...battleNoEnter,
      battle: {
        ...bNo,
        enemyAdvantageHits: 2,
        enemyAdvantageHitsByUid: { [brandNo.uid]: 2 },
      },
    };
    expect(
      saveRunState(forgedAdvHits, storage, () => 1796600023000, { content: packNoEnemyOnEnter }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedAdvHits, { content: packNoEnemyOnEnter }).status,
      'forged Turn-1 advantage hits when no enemy has on_enter damage',
    ).toBe('corrupted');

    // Anti-tamper 3: Stock CONTENT_PACK (`seal_gate` has non-damaging `seal_arch_seal`) facing `echo_torch` ->
    // forged Turn-1 shield break / advantage hit MUST STILL BE REJECTED!
    const stockRun = createRun(56003, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const stockBattle = stepIntoEncounterWithPack(stockRun, CONTENT_PACK);
    const echoTorchSpec = CONTENT_PACK.species.find((s) => s.id === 'echo_torch')!;
    const stockEnemy0 = stockBattle.battle!.enemies[0]!;
    const stockTorch: CreatureInstance = {
      ...stockEnemy0,
      speciesId: 'echo_torch',
      element: echoTorchSpec.element,
      clan: echoTorchSpec.clan,
      weakness: 0,
      hostility: echoTorchSpec.baseHostility,
      skillIds: [...echoTorchSpec.skillIds],
    };
    const stockForged: RunState = {
      ...stockBattle,
      battle: {
        ...stockBattle.battle!,
        turn: 1,
        enemies: [stockTorch],
        enemyAdvantageHits: 2,
        enemyAdvantageHitsByUid: { [stockTorch.uid]: 2 },
        pactTargetUid: stockTorch.uid,
        pactFactors: {
          ...stockBattle.battle!.pactFactors,
          weakness: 0,
          sameClanCount: 0,
          hostility: stockBattle.floorHostility + stockTorch.hostility,
          chanceBp: Math.max(
            500,
            Math.min(
              9500,
              (echoTorchSpec.basePactBp ?? 2500) - (stockBattle.floorHostility + stockTorch.hostility) * 50,
            ),
          ),
          breakdown: {
            baseBp: echoTorchSpec.basePactBp ?? 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: (stockBattle.floorHostility + stockTorch.hostility) * 50,
          },
          bondCondition: echoTorchSpec.bondCondition ?? null,
          conditionMet: true,
        },
      },
    };
    expect(
      writeTamperedRun(storage, stockForged).status,
      'stock non-damaging seal_arch_seal must not unlock forged Turn-1 advantage_hits',
    ).toBe('corrupted');
  });

  it('accepts real Turn-1 save when on_hit shield break cascades into depth-2 on_break advantage hit', () => {
    // Party lead has neutral strip_shield on_hit + stock wood uni_root_crack on_break (wood > earth).
    // Enemy `echo_chime` (earth, advantage_hits 2) has stock `echo_toll` (on_enter earth AoE damage).
    const stripOnHit: SkillDef = {
      id: 'seal_arch_seal',
      name: '双阙破壁',
      description: 'on_hit earth strip_shield for depth-2 on_break cascade repro',
      element: 'earth',
      clan: 'seal',
      trigger: 'on_hit',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 40,
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield', power: 40 }],
    };

    const packCascade = buildCustomPackWithSkills(
      [stripOnHit],
      {
        echo_eave: ['uni_stone_step', 'seal_arch_seal', 'uni_root_crack'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'echo_chime',
          weight: 100,
          tier: 'elite',
          enemySlots: [{ speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 }],
        },
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'echo_chime',
          weight: 100,
          tier: 'common',
          enemySlots: [{ speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 }],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );

    const run = createRun(56004, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: packCascade,
    });
    const eliteIdx = run.dungeon.encounters.findIndex((e) => e.tier === 'elite');
    expect(eliteIdx).toBeGreaterThanOrEqual(0);
    const battle = stepIntoEncounterWithPack(run, packCascade, eliteIdx);
    expect(battle.phase).toBe('battle');
    const b = battle.battle!;
    const chime = b.enemies[0]!;
    expect(b.turn).toBe(1);
    expect(b.enemyShieldBroken).toBe(true);
    expect(b.brokenEnemyUids).toContain(chime.uid);
    expect(b.enemyAdvantageHits).toBe(1);
    expect(b.enemyAdvantageHitsByUid?.[chime.uid]).toBe(1);

    const storage = createMemoryStorage();
    expect(saveRunState(battle, storage, () => 1796600024000, { content: packCascade })).toEqual({
      ok: true,
    });
    const loaded = loadRunSave(storage, { content: packCascade });
    expect(loaded.status, 'depth-1 on_hit break -> depth-2 on_break advantage hit').toBe('ok');

    // Enforces per-unit once-per-turn on_hit guardrail & MAX_PASSIVE_DEPTH=2:
    // Depth-2 on_hit (triggered via enemy on_enter strip_shield + enemy on_break damage) ALLOWS on_hit hits/break
    // while strictly rejecting forged depth-3 on_break hits!
    const dualOnHitPack = buildCustomPackWithSkills(
      [
        {
          id: 'ember_quench',
          name: '淬火破壁',
          description: 'on_enter full strip_shield (no direct HP dmg)',
          element: 'metal',
          clan: 'ember',
          trigger: 'on_enter',
          target: 'enemy_active',
          effect: 'strip_shield',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'strip_shield', power: 40 }],
        },
        {
          id: 'seal_arch_seal',
          name: '双阙木反',
          description: 'on_hit wood 1-hit counter',
          element: 'wood',
          clan: 'seal',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 18,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 18 }],
        },
        {
          id: 'uni_rubble_ward',
          name: '碎砾木反',
          description: 'second on_hit wood 1-hit counter on same unit',
          element: 'wood',
          trigger: 'on_hit',
          target: 'enemy_active',
          effect: 'damage',
          power: 18,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 18 }],
        },
      ],
      {
        // Party lead has TWO wood on_hit skills (per-unit once-per-turn cap => at most 1 hit, NOT 2!)
        // plus wood uni_root_crack on_break (blocked at depth 3 when on_hit itself runs at depth 2!)
        seal_gate: ['seal_pillar_press', 'seal_arch_seal', 'uni_rubble_ward', 'uni_root_crack'],
        // Enemy echo_chime (earth, advantage_hits) has ember_quench (on_enter strip_shield, no direct HP dmg) + uni_root_crack (on_break damage)
        echo_chime: ['uni_stone_step', 'ember_quench', 'uni_root_crack'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'echo_chime',
          weight: 100,
          tier: 'elite',
          enemySlots: [{ speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 }],
        },
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'echo_chime',
          weight: 100,
          tier: 'common',
          enemySlots: [{ speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 }],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );
    const depth2Run = createRun(56007, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: dualOnHitPack,
    });
    const depth2EliteIdx = depth2Run.dungeon.encounters.findIndex((e) => e.tier === 'elite');
    expect(depth2EliteIdx).toBeGreaterThanOrEqual(0);
    const depth2Battle = stepIntoEncounterWithPack(depth2Run, dualOnHitPack, depth2EliteIdx);
    expect(depth2Battle.phase).toBe('battle');
    const db = depth2Battle.battle!;
    const dbChime = db.enemies[0]!;
    // Enemy ember_quench (depth 0) strips seal_gate shield -> enemy uni_root_crack (depth 1) deals HP dmg ->
    // seal_gate seal_arch_seal (depth 2) breaks echo_chime shield + lands 1 wood>earth hit!
    // Second on_hit skill (uni_rubble_ward) blocked by onHitTriggeredUids; depth-3 uni_root_crack blocked by MAX_PASSIVE_DEPTH=2!
    expect(db.turn).toBe(1);
    expect(db.enemyAdvantageHits).toBe(1);
    expect(db.enemyAdvantageHitsByUid?.[dbChime.uid]).toBe(1);
    expect(
      saveRunState(depth2Battle, storage, () => 1796600024500, { content: dualOnHitPack }),
    ).toEqual({ ok: true });
    expect(loadRunSave(storage, { content: dualOnHitPack }).status).toBe('ok');

    // Forged 2nd hit (trying to bypass once-per-unit on_hit cap OR MAX_PASSIVE_DEPTH=2) MUST be rejected!
    const forgedDepth3: RunState = {
      ...depth2Battle,
      battle: {
        ...db,
        enemyAdvantageHits: 2,
        enemyAdvantageHitsByUid: { [dbChime.uid]: 2 },
      },
    };
    expect(
      writeTamperedRun(storage, forgedDepth3, { content: dualOnHitPack }).status,
      'forged hit exceeding once-per-unit on_hit cap / MAX_PASSIVE_DEPTH=2',
    ).toBe('corrupted');
  });

  it('recognizes damaging detonate_status (bonusEffect !== shield) in skillCanBreakShield and Turn-1 advantage hits while rejecting shield-only detonate_status', () => {
    // 1. Real enterBattle with on_enter apply_status + detonate_status (bonusEffect: 'damage', wood > earth)
    const detonateDamageOnEnter: SkillDef = {
      id: 'seal_decree',
      name: '引印震殿',
      description: 'on_enter apply seal + detonate_status damage (wood)',
      element: 'wood',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'damage',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'seal', stacks: 3, target: 'enemy_all' },
        {
          kind: 'detonate_status',
          statusId: 'seal',
          from: 'target',
          consumeAll: true,
          powerPerStack: 12,
          bonusEffect: 'damage',
        },
      ],
    };

    const packDetonateDmg = buildCustomPackWithSkills(
      [detonateDamageOnEnter],
      {
        seal_cypress: ['seal_grain', 'seal_decree'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'seal_edict',
          weight: 100,
          tier: 'common',
          enemySlots: [
            { speciesId: 'seal_edict', row: 'front', levelScaleBp: 10000 },
            { speciesId: 'echo_chime', row: 'back', levelScaleBp: 10000 },
          ],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );

    const runDet = createRun(56005, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packDetonateDmg,
    });
    const battleDet = stepIntoEncounterWithPack(runDet, packDetonateDmg);
    expect(battleDet.phase).toBe('battle');
    const bDet = battleDet.battle!;
    const edictDet = bDet.enemies.find((e) => e.speciesId === 'seal_edict')!;
    const chimeDet = bDet.enemies.find((e) => e.speciesId === 'echo_chime')!;
    expect(bDet.turn).toBe(1);
    expect(bDet.enemyShieldBroken).toBe(true);
    expect(bDet.brokenEnemyUids).toContain(edictDet.uid);
    expect(bDet.enemyAdvantageHitsByUid?.[chimeDet.uid]).toBe(1);

    const storage = createMemoryStorage();
    expect(
      saveRunState(battleDet, storage, () => 1796600025000, { content: packDetonateDmg }),
    ).toEqual({ ok: true });
    const loadedDet = loadRunSave(storage, { content: packDetonateDmg });
    expect(loadedDet.status, 'real Turn-1 on_enter detonate_status (damage) shield break + advantage hit').toBe('ok');

    // 1b. Real enterBattle with on_enter detonate_status (bonusEffect: 'weakness', wood > earth)
    const detonateWeakOnEnter: SkillDef = {
      ...detonateDamageOnEnter,
      effects: [
        { kind: 'apply_status', statusId: 'seal', stacks: 3, target: 'enemy_all' },
        {
          kind: 'detonate_status',
          statusId: 'seal',
          from: 'target',
          consumeAll: true,
          powerPerStack: 12,
          bonusEffect: 'weakness',
        },
      ],
    };
    const packDetonateWeak = buildCustomPackWithSkills(
      [detonateWeakOnEnter],
      { seal_cypress: ['seal_grain', 'seal_decree'] },
      packDetonateDmg.encounters,
    );
    const runDetWeak = createRun(56008, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packDetonateWeak,
    });
    const battleDetWeak = stepIntoEncounterWithPack(runDetWeak, packDetonateWeak);
    expect(battleDetWeak.phase).toBe('battle');
    expect(battleDetWeak.battle!.enemyShieldBroken).toBe(true);
    expect(
      saveRunState(battleDetWeak, storage, () => 1796600025500, { content: packDetonateWeak }),
    ).toEqual({ ok: true });
    expect(
      loadRunSave(storage, { content: packDetonateWeak }).status,
      'real Turn-1 on_enter detonate_status (weakness) shield break + advantage hit',
    ).toBe('ok');

    // 2. Anti-tamper control: detonate_status with bonusEffect: 'shield' ONLY never deals damage or breaks shield!
    const detonateShieldOnlyOnEnter: SkillDef = {
      id: 'seal_decree',
      name: '引印化盾',
      description: 'on_enter apply seal + detonate_status shield only (no damage)',
      element: 'wood',
      clan: 'seal',
      trigger: 'on_enter',
      target: 'enemy_all',
      effect: 'shield',
      power: 0,
      cost: { type: 'none', amount: 0 },
      effects: [
        { kind: 'apply_status', statusId: 'seal', stacks: 2, target: 'enemy_all' },
        {
          kind: 'detonate_status',
          statusId: 'seal',
          from: 'target',
          consumeAll: true,
          powerPerStack: 8,
          bonusEffect: 'shield',
        },
      ],
    };

    const packDetonateShield = buildCustomPackWithSkills(
      [detonateShieldOnlyOnEnter],
      {
        seal_cypress: ['seal_grain', 'seal_decree'],
      },
      [
        {
          floorMin: 1,
          floorMax: 5,
          speciesId: 'seal_edict',
          weight: 100,
          tier: 'common',
          enemySlots: [{ speciesId: 'seal_edict', row: 'front', levelScaleBp: 10000 }],
        },
        ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
      ],
    );

    const runShieldOnly = createRun(56006, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packDetonateShield,
    });
    const battleShieldOnly = stepIntoEncounterWithPack(runShieldOnly, packDetonateShield);
    const bShield = battleShieldOnly.battle!;
    const edictShield = bShield.enemies[0]!;
    expect(bShield.enemyShieldBroken).toBe(false);

    const forgedShieldOnlyBreak: RunState = {
      ...battleShieldOnly,
      battle: {
        ...bShield,
        enemies: [{ ...edictShield, shield: 0 }],
        enemyShieldBroken: true,
        brokenEnemyUids: [edictShield.uid],
        pactTargetUid: edictShield.uid,
        pactFactors: {
          ...bShield.pactFactors,
          conditionMet: true,
        },
      },
    };
    expect(
      saveRunState(forgedShieldOnlyBreak, storage, () => 1796600026000, {
        content: packDetonateShield,
      }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedShieldOnlyBreak, { content: packDetonateShield }).status,
      'shield-only detonate_status must NOT count as shield-breaking on Turn 1',
    ).toBe('corrupted');
  });
});

describe('[R56-3][P2] Legacy codex denominator contract (loadMetaSave preserves legacy total while resolveBootPlan & createRun normalize to authoritative total)', () => {
  it('preserves legacy 48/48 denominator in loadMetaSave while resolveBootPlan and createRun normalize globalBonusBp to CONTENT_PACK.species.length', () => {
    const storage = createMemoryStorage();
    const first48 = CONTENT_PACK.species.slice(0, 48);
    expect(first48.length).toBe(48);
    expect(CONTENT_PACK.species.length).toBeGreaterThan(48);

    const entries: Record<string, CodexEntry> = {};
    for (const sp of first48) {
      entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 2,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const legacy48Codex: CodexSnapshot = {
      entries,
      pactedSpeciesCount: 48,
      totalSpeciesCount: 48,
      globalBonusBp: 1000,
    };

    const legacyMeta = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: legacy48Codex,
      bestFloor: 5,
      runsCompleted: 1,
      runsAttempted: 3,
    };
    expect(saveMetaProgress(legacyMeta, storage, () => 1796600030000).ok).toBe(true);
    expect(storage.getItem(META_STORAGE_KEY)).not.toBeNull();

    // 1. loadMetaSave intentionally preserves persisted legacy denominator (contract asserted by 4 legacy migration suites)
    const loaded = loadMetaSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') return;
    expect(loaded.data.codex.totalSpeciesCount).toBe(48);
    expect(loaded.data.codex.globalBonusBp).toBe(1000);

    // 2. resolveBootPlan with authoritativeTotalSpecies heals 48/48 (1000bp) -> 48/N (floor(48*1000/N)bp)
    const expectedAuthoritativeBp = Math.floor((48 * 1000) / CONTENT_PACK.species.length);
    const bootPlan = resolveBootPlan(parseBootQuery(''), loaded, loadRunSave(storage), {
      defaultSeed: 56010,
      defaultFloors: 5,
      authoritativeTotalSpecies: CONTENT_PACK.species.length,
    });
    expect(bootPlan.initialCodex?.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(bootPlan.initialCodex?.pactedSpeciesCount).toBe(48);
    expect(bootPlan.initialCodex?.globalBonusBp).toBe(expectedAuthoritativeBp);
    expect(bootPlan.initialCodex?.globalBonusBp).toBeLessThan(1000);

    // 3. Even if unhealed legacy meta is passed directly to buildHubRunLoadout -> createRun,
    // combat stats & run codex use authoritative CONTENT_PACK.species.length (NO +10% stat leak!).
    const runFromLegacyMeta = createRun(56010, buildHubRunLoadout(loaded.data, CONTENT_PACK));
    const runFromHealedMeta = createRun(
      56010,
      buildHubRunLoadout({ ...loaded.data, codex: bootPlan.initialCodex! }, CONTENT_PACK),
    );
    expect(runFromLegacyMeta.codex.totalSpeciesCount).toBe(CONTENT_PACK.species.length);
    expect(runFromLegacyMeta.codex.globalBonusBp).toBe(expectedAuthoritativeBp);
    expect(runFromLegacyMeta.party.members[0]!.maxHp).toBe(runFromHealedMeta.party.members[0]!.maxHp);
    expect(runFromLegacyMeta.party.members[0]!.atk).toBe(runFromHealedMeta.party.members[0]!.atk);
    expect(runFromLegacyMeta.party.members[0]!.def).toBe(runFromHealedMeta.party.members[0]!.def);
  });
});
