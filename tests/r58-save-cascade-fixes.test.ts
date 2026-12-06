import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { updateFloorVisibility } from '../src/sim/dungeon/fov';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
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
      savedAt: 1796600100000,
      stateHash: hash,
      state: mutatedState,
    }),
  );
  return loadRunSave(storage, options);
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
      idx === encounterIndex
        ? { ...e, resolved: false, aiState: 'idle' as const }
        : { ...e, resolved: true },
    ),
  });
  return step({ ...run, dungeon: movedFloor }, { type: 'move', dir }, pack);
}

interface SpeciesPatch {
  readonly skillIds?: readonly string[];
  readonly startingShield?: number;
  readonly maxHp?: number;
}

function buildCustomPack(
  extraSkills: readonly SkillDef[],
  speciesPatches: Readonly<Record<string, SpeciesPatch>>,
  encounters: ContentPack['encounters'],
): ContentPack {
  const overrideIds = new Set(extraSkills.map((s) => s.id));
  const skills: SkillDef[] = [
    ...CONTENT_PACK.skills.filter((s) => !overrideIds.has(s.id)),
    ...extraSkills,
  ];
  const species: SpeciesDef[] = CONTENT_PACK.species.map((sp) => {
    const patch = speciesPatches[sp.id];
    if (patch === undefined) {
      return sp;
    }
    return {
      ...sp,
      ...(patch.skillIds !== undefined ? { skillIds: patch.skillIds } : {}),
      ...(patch.startingShield !== undefined ? { startingShield: patch.startingShield } : {}),
      ...(patch.maxHp !== undefined
        ? { baseStats: { ...sp.baseStats, maxHp: patch.maxHp } }
        : {}),
    };
  });
  return {
    ...CONTENT_PACK,
    skills,
    species,
    encounters,
  };
}

describe('[R58-1][P1] Turn-1 enemyCanRegainShieldOnTurn1 handles ally on_hit & on_break ally_all shield tightly', () => {
  const playerOnEnterAoEDamage: SkillDef = {
    id: 'seal_decree',
    name: '震殿入场',
    description: 'on_enter enemy_all damage (power 40)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'damage',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 40 }],
  };

  const playerOnEnterStripOnly: SkillDef = {
    id: 'seal_decree',
    name: '破壁无伤',
    description: 'on_enter enemy_all strip_shield only (zero HP damage)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'strip_shield',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield', power: 40 }],
  };

  const allyOnHitAllShield: SkillDef = {
    id: 'seal_arch_seal',
    name: '受击共盾',
    description: 'on_hit ally_all shield (power 20)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'ally_all',
    effect: 'shield',
    power: 20,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 20 }],
  };

  const allyOnBreakAllShield: SkillDef = {
    id: 'uni_root_crack',
    name: '破盾共壁',
    description: 'on_break ally_all shield (power 20)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_break',
    target: 'ally_all',
    effect: 'shield',
    power: 20,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 20 }],
  };

  const allyOnEnterStrip: SkillDef = {
    id: 'ember_quench',
    name: '入场破盾',
    description: 'enemy on_enter strip_shield',
    element: 'metal',
    clan: 'ember',
    trigger: 'on_enter',
    target: 'enemy_active',
    effect: 'strip_shield',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield', power: 40 }],
  };

  const allyOnHitStrip: SkillDef = {
    id: 'ember_quench',
    name: '受击破盾',
    description: 'enemy on_hit strip_shield',
    element: 'metal',
    clan: 'ember',
    trigger: 'on_hit',
    target: 'enemy_active',
    effect: 'strip_shield',
    power: 40,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'strip_shield', power: 40 }],
  };

  const scriptPlusSteleEncounters: ContentPack['encounters'] = [
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: 'seal_script',
      weight: 100,
      tier: 'common',
      enemySlots: [
        { speciesId: 'seal_script', row: 'front', levelScaleBp: 10000 },
        { speciesId: 'seal_stele', row: 'back', levelScaleBp: 10000 },
      ],
    },
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: 'seal_script',
      weight: 100,
      tier: 'elite',
      enemySlots: [
        { speciesId: 'seal_script', row: 'front', levelScaleBp: 10000 },
        { speciesId: 'seal_stele', row: 'back', levelScaleBp: 10000 },
      ],
    },
    ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
  ];

  it('round-trips real Turn-1 save when back ally on_hit ally_all shield restores broken front seal_script shield, and rejects forged shield when party deals zero Turn-1 HP damage', () => {
    const storage = createMemoryStorage();

    // 1. Positive real step() repro: player on_enter AoE damage breaks front seal_script (startingShield: 5)
    // and damages back seal_stele -> seal_stele on_hit ally_all shield restores front seal_script.shield > 0!
    const packHitAllyShield = buildCustomPack(
      [playerOnEnterAoEDamage, allyOnHitAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'] },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: { skillIds: ['uni_stone_step', 'seal_arch_seal'], startingShield: 0, maxHp: 5000 },
      },
      scriptPlusSteleEncounters,
    );

    const run = createRun(58001, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packHitAllyShield,
    });
    const battleState = stepIntoEncounterWithPack(run, packHitAllyShield);
    expect(battleState.phase).toBe('battle');
    const b = battleState.battle!;
    const frontScript = b.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(b.turn).toBe(1);
    expect(b.enemyShieldBroken).toBe(true);
    expect(b.brokenEnemyUids).toContain(frontScript.uid);
    expect(frontScript.shield).toBeGreaterThan(0);

    expect(
      saveRunState(battleState, storage, () => 1796600110000, { content: packHitAllyShield }),
    ).toEqual({ ok: true });
    const loaded = loadRunSave(storage, { content: packHitAllyShield });
    expect(loaded.status, 'real Turn-1 ally on_hit ally_all shield restore must save & reload').toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(battleState));
    }

    // 2. Anti-tamper control: player ONLY has on_enter strip_shield (ZERO HP damage) ->
    // back seal_stele on_hit ally_all shield CANNOT fire! Forged frontScript.shield > 0 MUST be rejected!
    const packStripOnly = buildCustomPack(
      [playerOnEnterStripOnly, allyOnHitAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'] },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: { skillIds: ['uni_stone_step', 'seal_arch_seal'], startingShield: 0, maxHp: 5000 },
      },
      scriptPlusSteleEncounters,
    );

    const stripRun = createRun(58002, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packStripOnly,
    });
    const stripBattle = stepIntoEncounterWithPack(stripRun, packStripOnly);
    const sb = stripBattle.battle!;
    const stripFront = sb.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(sb.turn).toBe(1);
    expect(sb.brokenEnemyUids).toContain(stripFront.uid);
    expect(stripFront.shield).toBe(0);

    const forgedShieldRestored: RunState = {
      ...stripBattle,
      battle: {
        ...sb,
        enemies: sb.enemies.map((e) => (e.uid === stripFront.uid ? { ...e, shield: 20 } : e)),
      },
    };
    expect(
      saveRunState(forgedShieldRestored, storage, () => 1796600111000, { content: packStripOnly })
        .ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedShieldRestored, { content: packStripOnly }).status,
      'forged regained shield with ally on_hit shield when party deals zero HP damage',
    ).toBe('corrupted');
  });

  it('round-trips real Turn-1 ally on_break ally_all shield restores (via ally on_enter or depth-1 on_hit break) and rejects forged restores when ally cannot break party shield', () => {
    const storage = createMemoryStorage();

    // 1. Positive A: player on_enter strip_shield breaks front seal_script; back seal_stele on_enter strip_shield
    // breaks seal_gate's starting shield -> seal_stele depth-1 on_break ally_all shield restores seal_script.shield > 0!
    const packOnEnterBreakAllyShield = buildCustomPack(
      [playerOnEnterStripOnly, allyOnEnterStrip, allyOnBreakAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'], startingShield: 5 },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: {
          skillIds: ['uni_stone_step', 'ember_quench', 'uni_root_crack'],
          startingShield: 0,
          maxHp: 5000,
        },
      },
      scriptPlusSteleEncounters,
    );

    const runA = createRun(58003, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packOnEnterBreakAllyShield,
    });
    const battleA = stepIntoEncounterWithPack(runA, packOnEnterBreakAllyShield);
    const bA = battleA.battle!;
    const frontA = bA.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(bA.turn).toBe(1);
    expect(bA.brokenEnemyUids).toContain(frontA.uid);
    expect(frontA.shield).toBeGreaterThan(0);

    expect(
      saveRunState(battleA, storage, () => 1796600112000, { content: packOnEnterBreakAllyShield }),
    ).toEqual({ ok: true });
    expect(
      loadRunSave(storage, { content: packOnEnterBreakAllyShield }).status,
      'real Turn-1 ally on_enter break -> on_break ally_all shield',
    ).toBe('ok');

    // 2. Positive B: player on_enter AoE damage breaks front seal_script and damages back seal_stele ->
    // seal_stele depth-1 on_hit strip_shield breaks seal_gate -> seal_stele depth-2 on_break ally_all shield restores seal_script!
    const packOnHitBreakAllyShield = buildCustomPack(
      [playerOnEnterAoEDamage, allyOnHitStrip, allyOnBreakAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'], startingShield: 5 },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: {
          skillIds: ['uni_stone_step', 'ember_quench', 'uni_root_crack'],
          startingShield: 0,
          maxHp: 5000,
        },
      },
      scriptPlusSteleEncounters,
    );

    const runB = createRun(58004, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packOnHitBreakAllyShield,
    });
    const battleB = stepIntoEncounterWithPack(runB, packOnHitBreakAllyShield);
    const bB = battleB.battle!;
    const frontB = bB.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(bB.turn).toBe(1);
    expect(bB.brokenEnemyUids).toContain(frontB.uid);
    expect(frontB.shield).toBeGreaterThan(0);

    expect(
      saveRunState(battleB, storage, () => 1796600113000, { content: packOnHitBreakAllyShield }),
    ).toEqual({ ok: true });
    expect(
      loadRunSave(storage, { content: packOnHitBreakAllyShield }).status,
      'real Turn-1 ally depth-1 on_hit break -> depth-2 on_break ally_all shield',
    ).toBe('ok');

    // 3. Anti-tamper C: back seal_stele has on_break ally_all shield, NO shield-breaking passive at all -> MUST reject!
    const packNoAllyBreakPassive = buildCustomPack(
      [playerOnEnterAoEDamage, allyOnBreakAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'], startingShield: 5 },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: { skillIds: ['uni_stone_step', 'uni_root_crack'], startingShield: 0, maxHp: 5000 },
      },
      scriptPlusSteleEncounters,
    );
    const runC = createRun(58005, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packNoAllyBreakPassive,
    });
    const battleC = stepIntoEncounterWithPack(runC, packNoAllyBreakPassive);
    const bC = battleC.battle!;
    const frontC = bC.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(frontC.shield).toBe(0);
    const forgedC: RunState = {
      ...battleC,
      battle: {
        ...bC,
        enemies: bC.enemies.map((e) => (e.uid === frontC.uid ? { ...e, shield: 20 } : e)),
      },
    };
    expect(
      saveRunState(forgedC, storage, () => 1796600114000, { content: packNoAllyBreakPassive }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedC, { content: packNoAllyBreakPassive }).status,
      'forged shield restore when ally has on_break shield but no Turn-1 break passive',
    ).toBe('corrupted');

    // 4. Anti-tamper D: back seal_stele has on_hit strip_shield + on_break ally_all shield,
    // EXCEPT player only has strip_shield (zero depth-0 HP damage -> ally on_hit never triggers!) -> MUST reject!
    const packNoDepth0Damage = buildCustomPack(
      [playerOnEnterStripOnly, allyOnHitStrip, allyOnBreakAllShield],
      {
        seal_gate: { skillIds: ['seal_pillar_press', 'seal_decree'], startingShield: 5 },
        seal_script: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
        seal_stele: {
          skillIds: ['uni_stone_step', 'ember_quench', 'uni_root_crack'],
          startingShield: 0,
          maxHp: 5000,
        },
      },
      scriptPlusSteleEncounters,
    );
    const runD = createRun(58006, {
      starterParty: [{ speciesId: 'seal_gate' }],
      maxFloors: 5,
      content: packNoDepth0Damage,
    });
    const battleD = stepIntoEncounterWithPack(runD, packNoDepth0Damage);
    const bD = battleD.battle!;
    const frontD = bD.enemies.find((e) => e.speciesId === 'seal_script')!;
    expect(frontD.shield).toBe(0);
    const forgedD: RunState = {
      ...battleD,
      battle: {
        ...bD,
        enemies: bD.enemies.map((e) => (e.uid === frontD.uid ? { ...e, shield: 20 } : e)),
      },
    };
    expect(
      saveRunState(forgedD, storage, () => 1796600115000, { content: packNoDepth0Damage }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedD, { content: packNoDepth0Damage }).status,
      'forged shield restore when ally on_hit break cannot fire due to zero party HP damage',
    ).toBe('corrupted');
  });
});

describe('[R58-2][P1] Turn-1 computeMaxTurn1AdvantageHits handles MAX_PASSIVE_DEPTH=2 on_break re-triggers tightly', () => {
  const woodOnEnterAoE: SkillDef = {
    id: 'seal_decree',
    name: '木入震林',
    description: 'wood on_enter enemy_all damage (power 15)',
    element: 'wood',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'enemy_all',
    effect: 'damage',
    power: 15,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 15 }],
  };

  const woodOnBreakAoE: SkillDef = {
    id: 'uni_root_crack',
    name: '木破连震',
    description: 'wood on_break enemy_all damage (power 15)',
    element: 'wood',
    clan: 'seal',
    trigger: 'on_break',
    target: 'enemy_all',
    effect: 'damage',
    power: 15,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'damage', power: 15 }],
  };

  const enemyOnHitSelfShield: SkillDef = {
    id: 'seal_arch_seal',
    name: '受击续盾',
    description: 'enemy on_hit self shield (power 5)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_hit',
    target: 'self',
    effect: 'shield',
    power: 5,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 5 }],
  };

  const enemyOnEnterSelfShield: SkillDef = {
    id: 'seal_arch_seal',
    name: '入场续盾',
    description: 'enemy on_enter self shield (power 5)',
    element: 'earth',
    clan: 'seal',
    trigger: 'on_enter',
    target: 'self',
    effect: 'shield',
    power: 5,
    cost: { type: 'none', amount: 0 },
    effects: [{ kind: 'shield', power: 5 }],
  };

  const dualChimeEncounters: ContentPack['encounters'] = [
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: 'echo_chime',
      weight: 100,
      tier: 'common',
      enemySlots: [
        { speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 },
        { speciesId: 'echo_chime', row: 'back', levelScaleBp: 10000 },
      ],
    },
    {
      floorMin: 1,
      floorMax: 5,
      speciesId: 'echo_chime',
      weight: 100,
      tier: 'elite',
      enemySlots: [
        { speciesId: 'echo_chime', row: 'front', levelScaleBp: 10000 },
        { speciesId: 'echo_chime', row: 'back', levelScaleBp: 10000 },
      ],
    },
    ...CONTENT_PACK.encounters.filter((e) => e.tier === 'boss'),
  ];

  it('round-trips real Turn-1 depth-2 on_break cascade (8 total / 4 per enemy) when enemies regain shield via on_hit, while rejecting over-bound and no-regain tampering', () => {
    const storage = createMemoryStorage();

    // 1. Positive real step() repro: Wood on_enter AoE + Wood on_break AoE vs 2 Earth echo_chime with on_hit self shield
    const packDepth2Cascade = buildCustomPack(
      [woodOnEnterAoE, woodOnBreakAoE, enemyOnHitSelfShield],
      {
        seal_cypress: { skillIds: ['seal_grain', 'seal_decree', 'uni_root_crack'] },
        echo_chime: {
          skillIds: ['uni_stone_step', 'seal_arch_seal'],
          startingShield: 5,
          maxHp: 5000,
        },
      },
      dualChimeEncounters,
    );

    const run = createRun(58010, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packDepth2Cascade,
    });
    const battleState = stepIntoEncounterWithPack(run, packDepth2Cascade);
    expect(battleState.phase).toBe('battle');
    const b = battleState.battle!;
    const [e0, e1] = b.enemies;
    expect(e0).toBeDefined();
    expect(e1).toBeDefined();
    expect(b.turn).toBe(1);
    expect(b.enemyAdvantageHits).toBe(8);
    expect(b.enemyAdvantageHitsByUid?.[e0!.uid]).toBe(4);
    expect(b.enemyAdvantageHitsByUid?.[e1!.uid]).toBe(4);

    expect(
      saveRunState(battleState, storage, () => 1796600120000, { content: packDepth2Cascade }),
    ).toEqual({ ok: true });
    const loaded = loadRunSave(storage, { content: packDepth2Cascade });
    expect(loaded.status, 'real Turn-1 depth-2 on_break cascade save must succeed').toBe('ok');
    if (loaded.status === 'ok') {
      expect(stateHash(loaded.data.state)).toBe(stateHash(battleState));
    }

    // 2. Anti-tamper A: exceeding tight shield-conservation bound (6 > 5 per enemy) MUST be rejected!
    const forgedOverBound: RunState = {
      ...battleState,
      battle: {
        ...b,
        enemyAdvantageHits: 10,
        enemyAdvantageHitsByUid: { [e0!.uid]: 6, [e1!.uid]: 4 },
      },
    };
    expect(
      saveRunState(forgedOverBound, storage, () => 1796600121000, { content: packDepth2Cascade }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedOverBound, { content: packDepth2Cascade }).status,
      'forged advantage hits exceeding Turn-1 shield-conservation depth-2 bound (6 > 5)',
    ).toBe('corrupted');

    // 3. Anti-tamper B: Same player vs 2 echo_chime WITHOUT on_hit shield (no enemy shield regain) ->
    // real Turn-1 hits are 3/enemy (6 total), so forged 4/enemy (8 total) MUST be rejected!
    const packNoRegain = buildCustomPack(
      [woodOnEnterAoE, woodOnBreakAoE],
      {
        seal_cypress: { skillIds: ['seal_grain', 'seal_decree', 'uni_root_crack'] },
        echo_chime: { skillIds: ['uni_stone_step'], startingShield: 5, maxHp: 5000 },
      },
      dualChimeEncounters,
    );
    const runNoRegain = createRun(58011, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packNoRegain,
    });
    const battleNoRegain = stepIntoEncounterWithPack(runNoRegain, packNoRegain);
    const bn = battleNoRegain.battle!;
    const [ne0, ne1] = bn.enemies;
    expect(bn.turn).toBe(1);
    expect(bn.enemyAdvantageHits).toBe(6);
    expect(bn.enemyAdvantageHitsByUid?.[ne0!.uid]).toBe(3);
    expect(bn.enemyAdvantageHitsByUid?.[ne1!.uid]).toBe(3);
    expect(
      saveRunState(battleNoRegain, storage, () => 1796600122000, { content: packNoRegain }),
    ).toEqual({ ok: true });

    const forgedNoRegainCascade: RunState = {
      ...battleNoRegain,
      battle: {
        ...bn,
        enemyAdvantageHits: 8,
        enemyAdvantageHitsByUid: { [ne0!.uid]: 4, [ne1!.uid]: 4 },
      },
    };
    expect(
      saveRunState(forgedNoRegainCascade, storage, () => 1796600123000, { content: packNoRegain })
        .ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedNoRegainCascade, { content: packNoRegain }).status,
      'forged depth-2 cascade hits when enemies cannot regain shield on Turn 1',
    ).toBe('corrupted');

    // 4. Anti-tamper C: Enemies only have on_enter shield (NOT on_hit shield!) vs solo player without on_hit break ->
    // enemy on_enter runs AFTER player on_enter so cannot fuel extra Turn-1 on_break hits -> forged 4/enemy MUST be rejected!
    const packEnemyOnEnterShieldOnly = buildCustomPack(
      [woodOnEnterAoE, woodOnBreakAoE, enemyOnEnterSelfShield],
      {
        seal_cypress: { skillIds: ['seal_grain', 'seal_decree', 'uni_root_crack'] },
        echo_chime: {
          skillIds: ['uni_stone_step', 'seal_arch_seal'],
          startingShield: 5,
          maxHp: 5000,
        },
      },
      dualChimeEncounters,
    );
    const runEnterOnly = createRun(58012, {
      starterParty: [{ speciesId: 'seal_cypress' }],
      maxFloors: 5,
      content: packEnemyOnEnterShieldOnly,
    });
    const battleEnterOnly = stepIntoEncounterWithPack(runEnterOnly, packEnemyOnEnterShieldOnly);
    const be = battleEnterOnly.battle!;
    const [ee0, ee1] = be.enemies;
    expect(be.turn).toBe(1);
    expect(be.enemyAdvantageHits).toBe(6);
    expect(be.enemyAdvantageHitsByUid?.[ee0!.uid]).toBe(3);
    expect(be.enemyAdvantageHitsByUid?.[ee1!.uid]).toBe(3);
    expect(
      saveRunState(battleEnterOnly, storage, () => 1796600124000, {
        content: packEnemyOnEnterShieldOnly,
      }),
    ).toEqual({ ok: true });

    const forgedEnterOnlyCascade: RunState = {
      ...battleEnterOnly,
      battle: {
        ...be,
        enemyAdvantageHits: 8,
        enemyAdvantageHitsByUid: { [ee0!.uid]: 4, [ee1!.uid]: 4 },
      },
    };
    expect(
      saveRunState(forgedEnterOnlyCascade, storage, () => 1796600125000, {
        content: packEnemyOnEnterShieldOnly,
      }).ok,
    ).toBe(false);
    expect(
      writeTamperedRun(storage, forgedEnterOnlyCascade, { content: packEnemyOnEnterShieldOnly })
        .status,
      'forged depth-2 cascade hits when enemy only has post-party on_enter shield',
    ).toBe('corrupted');
  });
});
