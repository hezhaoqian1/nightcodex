import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { STATUS_CORRODE, STATUS_VULNERABLE } from '../src/sim/battle/statuses';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
  type SkillDef,
  type SpeciesDef,
} from '../src/sim/index';

class MemoryStorage implements StorageLike {
  private readonly store = new Map<string, string>();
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

const TEST_IDLE_ACTIVE: SkillDef = {
  id: 'test_r26_5_idle_active',
  name: '静息蓄势',
  description: '回复 1 点充能，不造成伤害也不施盾。',
  element: 'earth',
  trigger: 'active',
  target: 'self',
  effect: 'buff_atk',
  power: 0,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'gain_charge', amount: 1 }],
};

const TEST_STARTER_ON_ENTER_PUSH_P1: SkillDef = {
  id: 'test_r26_5_starter_push_p1',
  name: '入阵涤瘴潮',
  description: '入阵时以水行穿盾重击敌方前排并施加 2 层腐蚀。',
  element: 'water',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 70,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 70, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'target' },
  ],
};

const TEST_ALLY1_ON_ENTER_EARTH_AOE_PUSH_P2: SkillDef = {
  id: 'test_r26_5_ally1_earth_aoe_push_p2',
  name: '入阵镇渊崩',
  description: '入阵时以土行穿盾冲击敌方全阵，并施加 2 层腐蚀。',
  element: 'earth',
  trigger: 'on_enter',
  target: 'enemy_all',
  effect: 'damage',
  power: 70,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 70, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_CORRODE, stacks: 2, target: 'enemy_all' },
  ],
};

const TEST_ALLY2_ON_ENTER_METAL_PIERCE: SkillDef = {
  id: 'test_r26_5_ally2_metal_pierce',
  name: '入阵金刃断木',
  description: '入阵时以金行穿盾打击敌方主战，并施加 2 层易伤。',
  element: 'metal',
  trigger: 'on_enter',
  target: 'enemy_active',
  effect: 'damage',
  power: 25,
  cost: { type: 'none', amount: 0 },
  effects: [
    { kind: 'damage', power: 25, pierceShield: true },
    { kind: 'apply_status', statusId: STATUS_VULNERABLE, stacks: 2, target: 'target' },
  ],
};

const TEST_BOSS_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r26_5_boss_on_hit_counter',
  name: '赤瘴反噬',
  description: '受击扣血时以火行穿盾反击攻击者。',
  element: 'fire',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 80,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 80, pierceShield: true }],
};

const TEST_ADD_ON_HIT_LETHAL_COUNTER: SkillDef = {
  id: 'test_r26_5_add_on_hit_counter',
  name: '苔刺反击',
  description: '受击扣血时以木行穿盾反击敌方主战。',
  element: 'wood',
  trigger: 'on_hit',
  target: 'enemy_active',
  effect: 'damage',
  power: 80,
  cost: { type: 'none', amount: 0 },
  effects: [{ kind: 'damage', power: 80, pierceShield: true }],
};

const ALL_TEST_SKILLS: readonly SkillDef[] = [
  TEST_IDLE_ACTIVE,
  TEST_STARTER_ON_ENTER_PUSH_P1,
  TEST_ALLY1_ON_ENTER_EARTH_AOE_PUSH_P2,
  TEST_ALLY2_ON_ENTER_METAL_PIERCE,
  TEST_BOSS_ON_HIT_LETHAL_COUNTER,
  TEST_ADD_ON_HIT_LETHAL_COUNTER,
];

function writeHashValidSave(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1796200000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function assertRoundTripAccepted(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const expectedHash = stateHash(state);
  const mem = new MemoryStorage();
  const options = content !== undefined ? { content } : undefined;
  const saveRes = saveRunState(state, mem, () => 1796200000000, options);
  expect(saveRes, `${label}: saveRunState should succeed`).toEqual({ ok: true });
  const loadRes = loadRunSave(mem, options);
  expect(loadRes.status, `${label}: loadRunSave should be ok`).toBe('ok');
  if (loadRes.status === 'ok') {
    expect(loadRes.data.stateHash, `${label}: stored stateHash must match`).toBe(expectedHash);
    expect(stateHash(loadRes.data.state), `${label}: restored stateHash must be bit-identical`).toBe(
      expectedHash,
    );
  }
}

function assertSaveAndLoadRejected(
  state: RunState,
  label: string,
  content?: ContentPack,
): void {
  const options = content !== undefined ? { content } : undefined;
  const saveRes = saveRunState(state, new MemoryStorage(), () => 1796200000000, options);
  expect(saveRes, `${label}: saveRunState must reject as invalid_run_fields`).toEqual({
    ok: false,
    reason: 'invalid_run_fields',
  });
  const mem = new MemoryStorage();
  writeHashValidSave(mem, state);
  const loadRes = loadRunSave(mem, options);
  expect(loadRes, `${label}: loadRunSave must reject as corrupted`).toEqual({
    status: 'corrupted',
    reason: 'invalid_run_fields',
  });
}

function buildDoublePromotionContent(params?: {
  readonly addRetaliates?: boolean;
  readonly starterExtraSkillIds?: readonly string[];
  readonly ally1ExtraSkillIds?: readonly string[];
  readonly ally2ExtraSkillIds?: readonly string[];
}): ContentPack {
  const addRetaliates = params?.addRetaliates ?? true;
  const starterExtraSkillIds = params?.starterExtraSkillIds ?? [TEST_STARTER_ON_ENTER_PUSH_P1.id];
  const ally1ExtraSkillIds = params?.ally1ExtraSkillIds ?? [TEST_ALLY1_ON_ENTER_EARTH_AOE_PUSH_P2.id];
  const ally2ExtraSkillIds = params?.ally2ExtraSkillIds ?? [TEST_ALLY2_ON_ENTER_METAL_PIERCE.id];
  const species = CONTENT_PACK.species.map((sp): SpeciesDef => {
    if (sp.id === 'corrode_fume') {
      return {
        ...sp,
        element: 'fire',
        baseStats: { maxHp: 200, atk: 40, def: 5, spd: 12 },
        startingShield: 0,
        skillIds: [TEST_BOSS_ON_HIT_LETHAL_COUNTER.id],
      };
    }
    if (sp.id === 'corrode_moss') {
      return {
        ...sp,
        baseStats: { maxHp: 400, atk: 50, def: 5, spd: 10 },
        startingShield: 0,
        skillIds: [addRetaliates ? TEST_ADD_ON_HIT_LETHAL_COUNTER.id : TEST_IDLE_ACTIVE.id],
      };
    }
    if (sp.id === 'corrode_silt') {
      return {
        ...sp,
        element: 'water',
        baseStats: { maxHp: 30, atk: 85, def: 5, spd: 12 },
        startingShield: 0,
        skillIds: [TEST_IDLE_ACTIVE.id, ...starterExtraSkillIds],
      };
    }
    if (sp.id === 'seal_jade') {
      return {
        ...sp,
        element: 'earth',
        baseStats: { maxHp: 30, atk: 85, def: 5, spd: 12 },
        startingShield: 0,
        skillIds: [TEST_IDLE_ACTIVE.id, ...ally1ExtraSkillIds],
      };
    }
    if (sp.id === 'echo_chime') {
      return {
        ...sp,
        element: 'metal',
        baseStats: { maxHp: 220, atk: 40, def: 8, spd: 12 },
        startingShield: 0,
        skillIds: [TEST_IDLE_ACTIVE.id, ...ally2ExtraSkillIds],
      };
    }
    return sp;
  });

  const testBossEncounter: FloorEncounterEntry = {
    encounterId: 'enc_f5_boss_abyss_fume',
    speciesId: 'corrode_fume',
    floorMin: 5,
    floorMax: 5,
    tier: 'boss',
    weight: 100,
    allowEvade: false,
    enemySlots: [{ speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 }],
  };

  return {
    ...CONTENT_PACK,
    species,
    skills: [...CONTENT_PACK.skills, ...ALL_TEST_SKILLS],
    encounters: [
      testBossEncounter,
      ...CONTENT_PACK.encounters.filter(
        (entry) => !(entry.floorMin <= 5 && entry.floorMax >= 5 && entry.speciesId === 'corrode_fume'),
      ),
    ],
  };
}

function enterFloorBossLegit(params: {
  readonly seed: number;
  readonly floor: 3 | 5;
  readonly speciesId: string;
  readonly partySpeciesIds: readonly string[];
  readonly content: ContentPack;
}): RunState {
  let state = createRun(params.seed, {
    starterParty: params.partySpeciesIds.map((speciesId) => ({ speciesId })),
    startingRelicIds: [],
    content: params.content,
    maxFloors: 5,
  });

  for (let f = 1; f < params.floor; f += 1) {
    const encounters = state.dungeon.encounters.map((e) =>
      e.tier === 'boss' ? { ...e, resolved: true } : e,
    );
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          playerPos: state.dungeon.stairsPos,
          stairsUnlocked: true,
          encounters,
        },
      },
      { type: 'interact' },
      params.content,
    );
  }

  const rawBoss = state.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
  if (rawBoss === undefined) {
    throw new Error(`No boss encounter on F${String(params.floor)} seed=${String(params.seed)}`);
  }
  const bossNode: EncounterNode = { ...rawBoss, speciesId: params.speciesId };
  const encounters = state.dungeon.encounters.map((e) =>
    e.id === bossNode.id ? bossNode : { ...e, resolved: true },
  );
  const shrines = state.dungeon.shrines.map((s) => ({ ...s, claimed: true }));
  const { width, height, tiles } = state.dungeon;

  for (const d of DIRS) {
    const px = bossNode.pos.x - d.dx;
    const py = bossNode.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height || tiles[py * width + px] === 'wall') {
      continue;
    }
    const entered = step(
      {
        ...state,
        dungeon: { ...state.dungeon, playerPos: { x: px, y: py }, encounters, shrines },
      },
      { type: 'move', dir: d.dir },
      params.content,
    );
    if (entered.phase === 'battle' && entered.battle !== null) {
      return entered;
    }
  }
  throw new Error(`Could not enter F${String(params.floor)} ${params.speciesId}`);
}

describe('[R26-5][P1] Save parity for Turn-1 chargeOnEnter boss transitions (f5_abyss_fume P3) with anti-tamper controls', () => {
  it('Positive: live step() Turn-1 double-promotion f5_abyss_fume P1->P2->P3 (turn=1, phase=3, turnsSinceCharge=1) round-trips saveRunState + loadRunSave with bit-identical stateHash', () => {
    const content = buildDoublePromotionContent({ addRetaliates: true });
    const entered = enterFloorBossLegit({
      seed: 92651,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content,
    });

    expect(entered.phase).toBe('battle');
    expect(entered.battle?.turn).toBe(1);
    expect(entered.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(entered.battle?.bossState?.phase).toBe(3);
    expect(entered.battle?.bossState?.charge).toBeNull();
    expect(entered.battle?.bossState?.turnsSinceCharge).toBe(1);
    expect(entered.party.activeIndex).toBe(2);
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.party.members[1]?.hp).toBe(0);
    expect(entered.party.members[2]?.hp).toBeGreaterThan(0);

    // 1. Direct post-enterBattle Turn-1 Phase-3 state must save & load with bit-identical stateHash
    assertRoundTripAccepted(entered, 'Turn-1 f5_abyss_fume P1->P2->P3 entry', content);

    // 2. Non-advancing Turn-1 input (failed flee on boss) keeps turn=1, phase=3, turnsSinceCharge=1 and must also round-trip
    const afterFlee = step(entered, { type: 'flee' }, content);
    expect(afterFlee.phase).toBe('battle');
    expect(afterFlee.battle?.turn).toBe(1);
    expect(afterFlee.battle?.bossState?.phase).toBe(3);
    expect(afterFlee.battle?.bossState?.turnsSinceCharge).toBe(1);
    assertRoundTripAccepted(afterFlee, 'Turn-1 f5_abyss_fume P3 after failed flee', content);

    // 3. Advancing Turn 1 triggers chargeOnEnter at EOT (turn=2, phase=3, charge!==null, turnsSinceCharge=0) and must round-trip
    const afterTurn1 = step(entered, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(afterTurn1.phase).toBe('battle');
    expect(afterTurn1.battle?.turn).toBe(2);
    expect(afterTurn1.battle?.bossState?.phase).toBe(3);
    expect(afterTurn1.battle?.bossState?.charge).not.toBeNull();
    expect(afterTurn1.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(afterTurn1, 'Turn-2 f5_abyss_fume P3 after chargeOnEnter EOT', content);
  });

  it('Positive (single-promotion P1->P2->P3): 2-ally Turn-1 f5_abyss_fume where ally1 survives pushing P2->P3 at end of enterBattle() also round-trips cleanly', () => {
    const content = buildDoublePromotionContent({ addRetaliates: false });
    const entered = enterFloorBossLegit({
      seed: 92652,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade'],
      content,
    });

    expect(entered.phase).toBe('battle');
    expect(entered.battle?.turn).toBe(1);
    expect(entered.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(entered.battle?.bossState?.phase).toBe(3);
    expect(entered.battle?.bossState?.charge).toBeNull();
    expect(entered.battle?.bossState?.turnsSinceCharge).toBe(1);
    expect(entered.party.activeIndex).toBe(1);
    expect(entered.party.members[0]?.hp).toBe(0);
    expect(entered.party.members[1]?.hp).toBeGreaterThan(0);

    assertRoundTripAccepted(entered, '2-ally Turn-1 f5_abyss_fume P1->P2->P3 entry', content);

    // Non-advancing Turn-1 input (action_ignored) and advancing Turn 1 (chargeOnEnter EOT) must both round-trip
    const afterIgnored = step(
      entered,
      { type: 'switch_active', memberIndex: entered.party.activeIndex },
      content,
    );
    expect(afterIgnored.battle?.turn).toBe(1);
    expect(afterIgnored.battle?.bossState?.phase).toBe(3);
    expect(afterIgnored.battle?.bossState?.turnsSinceCharge).toBe(1);
    assertRoundTripAccepted(afterIgnored, '2-ally Turn-1 f5_abyss_fume P3 after action_ignored', content);

    const afterTurn1 = step(entered, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
    expect(afterTurn1.phase).toBe('battle');
    expect(afterTurn1.battle?.turn).toBe(2);
    expect(afterTurn1.battle?.bossState?.phase).toBe(3);
    expect(afterTurn1.battle?.bossState?.charge).not.toBeNull();
    expect(afterTurn1.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(afterTurn1, '2-ally Turn-2 f5_abyss_fume P3 after chargeOnEnter EOT', content);

    // Forged Turn-1 2-ally P3 with boss shield wiped to 0 (no 3rd ally could attack post-P3) MUST be rejected
    const bossUid = entered.battle!.bossState!.bossUid;
    const forgedZeroShield2Ally: RunState = {
      ...entered,
      battle: {
        ...entered.battle!,
        enemies: entered.battle!.enemies.map((e) => (e.uid === bossUid ? { ...e, shield: 0 } : e)),
      },
    };
    assertSaveAndLoadRejected(
      forgedZeroShield2Ally,
      'forged 2-ally Turn-1 f5_abyss_fume P3 with boss shield=0',
      content,
    );
  });

  it('Negative anti-tamper controls: rejects forged Turn-1 turnsSinceCharge on non-chargeOnEnter phases/bosses, counter > cadence-1, counter=0 on chargeOnEnter P3, and forged P3 HP above threshold', () => {
    // Control A: Forged Turn-1 f5_abyss_fume in Phase 1 (no chargeOnEnter) with turnsSinceCharge = 1
    const legitF5P1 = enterFloorBossLegit({
      seed: 92653,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['echo_well', 'echo_chime', 'corrode_mercury'],
      content: CONTENT_PACK,
    });
    expect(legitF5P1.battle?.turn).toBe(1);
    expect(legitF5P1.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(legitF5P1.battle?.bossState?.phase).toBe(1);
    expect(legitF5P1.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(legitF5P1, 'baseline legit Turn-1 f5_abyss_fume P1');

    const forgedF5P1Counter: RunState = {
      ...legitF5P1,
      battle: {
        ...legitF5P1.battle!,
        bossState: {
          ...legitF5P1.battle!.bossState!,
          turnsSinceCharge: 1,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P1Counter,
      'forged Turn-1 f5_abyss_fume Phase 1 with turnsSinceCharge=1',
    );

    // Control B: Forged Turn-1 f5_abyss_fume in Phase 2 (chargeOnEnter is NOT true) with turnsSinceCharge = 1
    const p2Content = buildDoublePromotionContent({ addRetaliates: false });
    const legitF5P2 = enterFloorBossLegit({
      seed: 92654,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'echo_chime'],
      content: p2Content,
    });
    expect(legitF5P2.battle?.turn).toBe(1);
    expect(legitF5P2.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');
    expect(legitF5P2.battle?.bossState?.phase).toBe(2);
    expect(legitF5P2.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(legitF5P2, 'baseline legit Turn-1 f5_abyss_fume P2', p2Content);

    const forgedF5P2Counter: RunState = {
      ...legitF5P2,
      battle: {
        ...legitF5P2.battle!,
        bossState: {
          ...legitF5P2.battle!.bossState!,
          turnsSinceCharge: 1,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P2Counter,
      'forged Turn-1 f5_abyss_fume Phase 2 with turnsSinceCharge=1',
      p2Content,
    );

    // Build genuine Turn-1 Phase-3 f5_abyss_fume baseline for single-field tamper controls C, D, E, F
    const p3Content = buildDoublePromotionContent({ addRetaliates: true });
    const legitF5P3 = enterFloorBossLegit({
      seed: 92655,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: p3Content,
    });
    expect(legitF5P3.battle?.turn).toBe(1);
    expect(legitF5P3.battle?.bossState?.phase).toBe(3);
    expect(legitF5P3.battle?.bossState?.turnsSinceCharge).toBe(1);
    assertRoundTripAccepted(legitF5P3, 'baseline legit Turn-1 f5_abyss_fume P3', p3Content);

    // Control C: Forged Turn-1 f5_abyss_fume Phase 3 with turnsSinceCharge = 2 (exceeding chargeCadenceTurns - 1 = 1)
    const forgedF5P3CounterTooHigh: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        bossState: {
          ...legitF5P3.battle!.bossState!,
          turnsSinceCharge: 2,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P3CounterTooHigh,
      'forged Turn-1 f5_abyss_fume Phase 3 with turnsSinceCharge=2',
      p3Content,
    );

    // Control C2: Forged Turn-1 f5_abyss_fume Phase 3 with turnsSinceCharge = 0 (missing chargeOnEnter priming)
    const forgedF5P3CounterZero: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        bossState: {
          ...legitF5P3.battle!.bossState!,
          turnsSinceCharge: 0,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P3CounterZero,
      'forged Turn-1 f5_abyss_fume Phase 3 with turnsSinceCharge=0',
      p3Content,
    );

    // Control D: Forged Turn-1 f5_abyss_fume Phase 3 with boss HP above the P2->P3 threshold (90 -> 91)
    const bossUid = legitF5P3.battle!.bossState!.bossUid;
    const bossNow = legitF5P3.battle!.enemies.find((e) => e.uid === bossUid)!;
    const p3ThresholdHp = Math.max(1, Math.floor((bossNow.maxHp * 4500) / 10000));
    expect(bossNow.hp).toBeLessThanOrEqual(p3ThresholdHp);

    const forgedF5P3HighHp: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        enemies: legitF5P3.battle!.enemies.map((e) =>
          e.uid === bossUid ? { ...e, hp: p3ThresholdHp + 1 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P3HighHp,
      'forged Turn-1 f5_abyss_fume Phase 3 with boss HP above P2->P3 threshold',
      p3Content,
    );

    // Control E: Forged Turn-1 f5_abyss_fume Phase 3 with stripped boss_phase_changed(2->3) or forged 1->3 skip
    const forgedF5P3MissingP3Ev: RunState = {
      ...legitF5P3,
      lastEvents: legitF5P3.lastEvents.filter(
        (ev) => !(ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3),
      ),
    };
    assertSaveAndLoadRejected(
      forgedF5P3MissingP3Ev,
      'forged Turn-1 f5_abyss_fume Phase 3 missing boss_phase_changed 2->3',
      p3Content,
    );

    const forgedF5P3Skip1To3Ev: RunState = {
      ...legitF5P3,
      lastEvents: legitF5P3.lastEvents.filter(
        (ev) => !(ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2),
      ),
    };
    assertSaveAndLoadRejected(
      forgedF5P3Skip1To3Ev,
      'forged Turn-1 f5_abyss_fume Phase 3 missing boss_phase_changed 1->2',
      p3Content,
    );

    // Control E2: Forged Turn-1 f5_abyss_fume Phase 3 with creaturesLost = 0 (no replacement could have occurred)
    const forgedF5P3ZeroLosses: RunState = {
      ...legitF5P3,
      stats: {
        ...legitF5P3.stats,
        creaturesLost: 0,
      },
    };
    assertSaveAndLoadRejected(
      forgedF5P3ZeroLosses,
      'forged Turn-1 f5_abyss_fume Phase 3 with creaturesLost=0',
      p3Content,
    );

    // Control F: Forged Turn-1 f3_abyss (no chargeOnEnter) with turnsSinceCharge = 1
    const legitF3Abyss = enterFloorBossLegit({
      seed: 92656,
      floor: 3,
      speciesId: 'corrode_abyss',
      partySpeciesIds: ['echo_well', 'echo_chime', 'corrode_mercury'],
      content: CONTENT_PACK,
    });
    expect(legitF3Abyss.battle?.turn).toBe(1);
    expect(legitF3Abyss.battle?.bossState?.archetypeId).toBe('f3_abyss');
    expect(legitF3Abyss.battle?.bossState?.phase).toBe(1);
    expect(legitF3Abyss.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(legitF3Abyss, 'baseline legit Turn-1 f3_abyss P1');

    const forgedF3AbyssCounter: RunState = {
      ...legitF3Abyss,
      battle: {
        ...legitF3Abyss.battle!,
        bossState: {
          ...legitF3Abyss.battle!.bossState!,
          turnsSinceCharge: 1,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF3AbyssCounter,
      'forged Turn-1 f3_abyss with turnsSinceCharge=1',
    );

    // Control G: Forged Turn-1 f5_warden_brazier (3-phase boss without chargeOnEnter) with turnsSinceCharge = 1
    const legitF5Brazier = enterFloorBossLegit({
      seed: 92657,
      floor: 5,
      speciesId: 'ember_brazier',
      partySpeciesIds: ['echo_well', 'echo_chime', 'corrode_mercury'],
      content: CONTENT_PACK,
    });
    expect(legitF5Brazier.battle?.turn).toBe(1);
    expect(legitF5Brazier.battle?.bossState?.archetypeId).toBe('f5_warden_brazier');
    expect(legitF5Brazier.battle?.bossState?.turnsSinceCharge).toBe(0);
    assertRoundTripAccepted(legitF5Brazier, 'baseline legit Turn-1 f5_warden_brazier P1');

    const forgedF5BrazierCounter: RunState = {
      ...legitF5Brazier,
      battle: {
        ...legitF5Brazier.battle!,
        bossState: {
          ...legitF5Brazier.battle!.bossState!,
          turnsSinceCharge: 1,
        },
      },
    };
    assertSaveAndLoadRejected(
      forgedF5BrazierCounter,
      'forged Turn-1 f5_warden_brazier with turnsSinceCharge=1',
    );
  });

  it('R2 audit hardening: blocks Turn-1 shield wiping, standard-pack P3 forgery & event reordering, while accepting live ember_quench strip_shield & Turn-1 pact Turn-2 saves', () => {
    const p3Content = buildDoublePromotionContent({ addRetaliates: true });
    const legitF5P3 = enterFloorBossLegit({
      seed: 92660,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: p3Content,
    });
    const bossUid = legitF5P3.battle!.bossState!.bossUid;
    const bossP3 = legitF5P3.battle!.enemies.find((e) => e.uid === bossUid)!;
    expect(bossP3.shield).toBeGreaterThanOrEqual(24);

    // Finding #1 Exploit A: pierceShield attack had blockedByShield===0 -> tampering shield down to 1 (< P3 shieldGain 24) must FAIL
    const forgedShieldWipeAdvancing: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        enemies: legitF5P3.battle!.enemies.map((e) =>
          e.uid === bossUid ? { ...e, shield: 1 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedShieldWipeAdvancing,
      'R2 #1 Exploit A: Turn-1 P3 shield wipe -> 1 after pierceShield attack',
      p3Content,
    );

    // Finding #1 Exploit B: non-advancing flee save must NOT allow wiping shield when !partyCanBreakShieldOnEnter
    const afterFlee = step(legitF5P3, { type: 'flee' }, p3Content);
    expect(afterFlee.battle?.turn).toBe(1);
    assertRoundTripAccepted(afterFlee, 'R2 #1 baseline legit Turn-1 P3 afterFlee', p3Content);
    const forgedShieldWipeNonAdv: RunState = {
      ...afterFlee,
      battle: {
        ...afterFlee.battle!,
        enemies: afterFlee.battle!.enemies.map((e) =>
          e.uid === bossUid ? { ...e, shield: 1 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedShieldWipeNonAdv,
      'R2 #1 Exploit B: Turn-1 P3 non-advancing shield wipe -> 1 without shield-break on_enter',
      p3Content,
    );

    // Finding #2: Legitimate live step() Turn-1 P2 where promoted ally1 enters with standard CONTENT_PACK ember_quench
    // (strip_shield power 10 -> boss shield drops 40 -> 30 < P2 shieldGain 40 with 0 post-phase attack_resolved)
    const quenchContent = buildDoublePromotionContent({
      addRetaliates: false,
      ally1ExtraSkillIds: ['ember_quench'],
    });
    const legitQuenchP2 = enterFloorBossLegit({
      seed: 92661,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: quenchContent,
    });
    const quenchBoss = legitQuenchP2.battle!.enemies.find(
      (e) => e.uid === legitQuenchP2.battle!.bossState!.bossUid,
    )!;
    expect(legitQuenchP2.battle?.turn).toBe(1);
    expect(legitQuenchP2.battle?.bossState?.phase).toBe(2);
    expect(quenchBoss.shield).toBe(30);
    assertRoundTripAccepted(
      legitQuenchP2,
      'R2 #2: live Turn-1 P2 with ember_quench partial strip_shield (40->30 < shieldGain 40)',
      quenchContent,
    );
    // Forging beyond ember_quench's 10-point strip budget (30 -> 1) must still be rejected!
    const forgedOverStrip: RunState = {
      ...legitQuenchP2,
      battle: {
        ...legitQuenchP2.battle!,
        enemies: legitQuenchP2.battle!.enemies.map((e) =>
          e.uid === quenchBoss.uid ? { ...e, shield: 1 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedOverStrip,
      'R2 #2 anti-tamper: forging shield below ember_quench 10-point strip budget (30->1)',
      quenchContent,
    );

    // Finding #3 Hole A: Standard CONTENT_PACK Turn-1/Turn-2 P3 forgery must be rejected
    const forgedZeroDamageTakenT1: RunState = {
      ...afterFlee,
      stats: { ...afterFlee.stats, damageTaken: 0 },
    };
    assertSaveAndLoadRejected(
      forgedZeroDamageTakenT1,
      'R2 #3 Hole A: Turn-1 P3 with stats.damageTaken=0',
      p3Content,
    );
    const stdBossEntry = enterFloorBossLegit({
      seed: 92662,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['echo_chime', 'echo_well', 'corrode_mercury'],
      content: CONTENT_PACK,
    });
    const stdBoss = stdBossEntry.battle!.enemies.find(
      (e) => e.uid === stdBossEntry.battle!.bossState!.bossUid,
    )!;
    const stdP3Hp = Math.max(1, Math.floor((stdBoss.maxHp * 4500) / 10000));
    const forgedStdT2P3: RunState = {
      ...stdBossEntry,
      stats: {
        ...stdBossEntry.stats,
        damageDealt: stdBoss.maxHp - stdP3Hp + 10,
        damageTaken: 50,
        creaturesLost: 1,
      },
      party: {
        ...stdBossEntry.party,
        members: stdBossEntry.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
      battle: {
        ...stdBossEntry.battle!,
        turn: 2,
        bossState: {
          ...stdBossEntry.battle!.bossState!,
          phase: 3,
          turnsSinceCharge: 0,
        },
        enemies: stdBossEntry.battle!.enemies.map((e) =>
          e.uid === stdBoss.uid
            ? {
                ...e,
                hp: stdP3Hp,
                element: 'wood',
                shield: 24,
                skillIds: ['corrode_briar', 'corrode_gall', 'corrode_bloom'],
              }
            : e,
        ),
      },
      lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }],
    };
    assertSaveAndLoadRejected(
      forgedStdT2P3,
      'R2 #3 Hole A: standard CONTENT_PACK Turn-2 P3 forgery without boss_phase_changed',
      CONTENT_PACK,
    );

    // Finding #3 Hole B: Reordered Turn-1 events (active_switched AFTER P2 boss damage) must be rejected
    const p1ToP2Idx = legitF5P3.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 1 && ev.toPhase === 2,
    );
    const p2ToP3Idx = legitF5P3.lastEvents.findIndex(
      (ev) => ev.type === 'boss_phase_changed' && ev.fromPhase === 2 && ev.toPhase === 3,
    );
    const midSlice = legitF5P3.lastEvents.slice(p1ToP2Idx + 1, p2ToP3Idx);
    const swIdx = midSlice.findIndex((ev) => ev.type === 'active_switched');
    expect(swIdx).toBeGreaterThan(-1);
    const reorderedMid = [
      ...midSlice.slice(0, swIdx),
      ...midSlice.slice(swIdx + 1),
      midSlice[swIdx]!,
    ];
    const forgedReorderedEvents: RunState = {
      ...legitF5P3,
      lastEvents: [
        ...legitF5P3.lastEvents.slice(0, p1ToP2Idx + 1),
        ...reorderedMid,
        ...legitF5P3.lastEvents.slice(p2ToP3Idx),
      ],
    };
    assertSaveAndLoadRejected(
      forgedReorderedEvents,
      'R2 #3 Hole B: Turn-1 P3 active_switched placed after P2 boss damage',
      p3Content,
    );

    // Finding #4 Scenario A & B: Legitimate live step() Turn-1 P3 entry + Turn-1 attempt_pact (pacting boss while add lives -> Turn 2)
    const pactBossPrep: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        pactTargetUid: bossUid,
        enemies: legitF5P3.battle!.enemies.map((e) =>
          e.uid === bossUid ? { ...e, shield: 0, hp: 1, hostility: 0, weakness: 5 } : e,
        ),
        enemyShieldBroken: true,
        brokenEnemyUids: [bossUid],
      },
    };
    let pactedTurn2: RunState | null = null;
    for (let s = 1; s <= 40; s += 1) {
      const candidate = step(
        {
          ...pactBossPrep,
          rngState: [1000 + s * 97, 2000 + s * 131, 3000 + s * 173, 4000 + s * 211] as const,
        },
        { type: 'attempt_pact' },
        p3Content,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.turn === 2 &&
        candidate.battle.bossState?.bossPacted === true
      ) {
        pactedTurn2 = candidate;
        break;
      }
    }
    expect(pactedTurn2).not.toBeNull();
    assertRoundTripAccepted(
      pactedTurn2!,
      'R2 #4 Scenario A/B: live Turn-1 P3 entry + Turn-1 attempt_pact on boss (corrode_moss alive into Turn 2)',
      p3Content,
    );
    const pactedTurn2AfterFlee = step(pactedTurn2!, { type: 'flee' }, p3Content);
    expect(pactedTurn2AfterFlee.battle?.turn).toBe(2);
    expect(pactedTurn2AfterFlee.battle?.bossState?.bossPacted).toBe(true);
    assertRoundTripAccepted(
      pactedTurn2AfterFlee,
      'R2 #4 Scenario A/B non-advancing flee: live Turn-1 P3 bossPacted remains valid after flee',
      p3Content,
    );
  });

  it('R3 audit hardening: blocks P1-1 non-advancing/forged-event/dead-bench shield bypasses, P1-2 standard f3_abyss/f3_fume shield regression, and P1-3 forged bossPacted', () => {
    // [P1-1 Repro A & B]: legitQuenchP2 (shieldGain=40, ember_quench=10 -> shield=30)
    // Add ember_quench to unentered bench slot 2 too to test Repro C bench inflation!
    const quenchWithBenchContent = buildDoublePromotionContent({
      addRetaliates: false,
      ally1ExtraSkillIds: ['ember_quench'],
      ally2ExtraSkillIds: ['ember_quench'],
    });
    const legitQuenchP2 = enterFloorBossLegit({
      seed: 92670,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: quenchWithBenchContent,
    });
    const quenchBoss = legitQuenchP2.battle!.enemies.find(
      (e) => e.uid === legitQuenchP2.battle!.bossState!.bossUid,
    )!;
    const sealJade = legitQuenchP2.party.members[1]!;
    expect(legitQuenchP2.battle?.turn).toBe(1);
    expect(legitQuenchP2.battle?.bossState?.phase).toBe(2);
    expect(quenchBoss.shield).toBe(30);
    assertRoundTripAccepted(
      legitQuenchP2,
      'R3 P1-1 baseline: legitQuenchP2 with bench ember_quench (shield=30)',
      quenchWithBenchContent,
    );

    // Repro A: non-advancing flee save must STILL enforce 10-point cap (accept 30, reject 20/1/0)
    const quenchAfterFlee = step(legitQuenchP2, { type: 'flee' }, quenchWithBenchContent);
    expect(quenchAfterFlee.battle?.turn).toBe(1);
    assertRoundTripAccepted(
      quenchAfterFlee,
      'R3 P1-1 Repro A control: legitQuenchP2 after flee with shield=30',
      quenchWithBenchContent,
    );
    for (const badShield of [20, 1, 0] as const) {
      const forgedNonAdv: RunState = {
        ...quenchAfterFlee,
        battle: {
          ...quenchAfterFlee.battle!,
          enemyShieldBroken: badShield === 0 ? true : quenchAfterFlee.battle!.enemyShieldBroken,
          brokenEnemyUids: badShield === 0 ? [quenchBoss.uid] : quenchAfterFlee.battle!.brokenEnemyUids,
          enemies: quenchAfterFlee.battle!.enemies.map((e) =>
            e.uid === quenchBoss.uid ? { ...e, shield: badShield } : e,
          ),
        },
      };
      assertSaveAndLoadRejected(
        forgedNonAdv,
        `R3 P1-1 Repro A/C: non-advancing flee shield tamper 30->${badShield} (unentered bench must not inflate budget)`,
        quenchWithBenchContent,
      );
    }

    // Repro C (advancing): unentered bench slot 2 ember_quench must NOT inflate advancing stripBudget (30->20 rejected)
    const forgedBenchInflateAdv: RunState = {
      ...legitQuenchP2,
      battle: {
        ...legitQuenchP2.battle!,
        enemies: legitQuenchP2.battle!.enemies.map((e) =>
          e.uid === quenchBoss.uid ? { ...e, shield: 20 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedBenchInflateAdv,
      'R3 P1-1 Repro C advancing: unentered bench ember_quench must not allow shield 30->20',
      quenchWithBenchContent,
    );

    // Repro B: forged attack_resolved(skillId: 'ember_quench', blockedByShield: 40) + shield_broken -> shield 0 or 1
    const forgedBlockedAttackZero: RunState = {
      ...legitQuenchP2,
      battle: {
        ...legitQuenchP2.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [quenchBoss.uid],
        enemies: legitQuenchP2.battle!.enemies.map((e) =>
          e.uid === quenchBoss.uid ? { ...e, shield: 0 } : e,
        ),
      },
      lastEvents: [
        ...legitQuenchP2.lastEvents,
        {
          type: 'attack_resolved',
          actorUid: sealJade.uid,
          targetUid: quenchBoss.uid,
          skillId: 'ember_quench',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 40,
        },
        { type: 'shield_broken', targetUid: quenchBoss.uid },
      ],
    };
    assertSaveAndLoadRejected(
      forgedBlockedAttackZero,
      'R3 P1-1 Repro B: forged attack_resolved(ember_quench, blockedByShield=40) + shield_broken -> shield=0',
      quenchWithBenchContent,
    );
    const forgedBlockedAttackOne: RunState = {
      ...legitQuenchP2,
      battle: {
        ...legitQuenchP2.battle!,
        enemies: legitQuenchP2.battle!.enemies.map((e) =>
          e.uid === quenchBoss.uid ? { ...e, shield: 1 } : e,
        ),
      },
      lastEvents: [
        ...legitQuenchP2.lastEvents,
        {
          type: 'attack_resolved',
          actorUid: sealJade.uid,
          targetUid: quenchBoss.uid,
          skillId: 'ember_quench',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 39,
        },
      ],
    };
    assertSaveAndLoadRejected(
      forgedBlockedAttackOne,
      'R3 P1-1 Repro B: forged attack_resolved(ember_quench, blockedByShield=39) -> shield=1',
      quenchWithBenchContent,
    );

    // Repro C (3-ally Turn-1 P3): dead pre-phase slots 0 & 1 own ember_quench (10+10=20), surviving slot 2 owns pierceShield only
    const deadQuenchP3Content = buildDoublePromotionContent({
      addRetaliates: true,
      starterExtraSkillIds: [TEST_STARTER_ON_ENTER_PUSH_P1.id, 'ember_quench'],
      ally1ExtraSkillIds: [TEST_ALLY1_ON_ENTER_EARTH_AOE_PUSH_P2.id, 'ember_quench'],
      ally2ExtraSkillIds: [TEST_ALLY2_ON_ENTER_METAL_PIERCE.id],
    });
    const legitDeadQuenchP3 = enterFloorBossLegit({
      seed: 92671,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: deadQuenchP3Content,
    });
    const dqBossUid = legitDeadQuenchP3.battle!.bossState!.bossUid;
    const dqBoss = legitDeadQuenchP3.battle!.enemies.find((e) => e.uid === dqBossUid)!;
    expect(legitDeadQuenchP3.battle?.bossState?.phase).toBe(3);
    expect(dqBoss.shield).toBeGreaterThanOrEqual(24);
    assertRoundTripAccepted(
      legitDeadQuenchP3,
      'R3 P1-1 Repro C baseline: Turn-1 P3 with dead slots 0&1 owning ember_quench',
      deadQuenchP3Content,
    );
    const forgedDeadQuenchAdv: RunState = {
      ...legitDeadQuenchP3,
      battle: {
        ...legitDeadQuenchP3.battle!,
        enemies: legitDeadQuenchP3.battle!.enemies.map((e) =>
          e.uid === dqBossUid ? { ...e, shield: 4 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedDeadQuenchAdv,
      'R3 P1-1 Repro C advancing: dead pre-phase ember_quench must not allow P3 shield 24->4',
      deadQuenchP3Content,
    );
    const forgedPierceBlocked: RunState = {
      ...legitDeadQuenchP3,
      battle: {
        ...legitDeadQuenchP3.battle!,
        enemies: legitDeadQuenchP3.battle!.enemies.map((e) =>
          e.uid === dqBossUid ? { ...e, shield: 1 } : e,
        ),
      },
      lastEvents: legitDeadQuenchP3.lastEvents.map((ev) =>
        ev.type === 'attack_resolved' &&
        ev.targetUid === dqBossUid &&
        ev.skillId === TEST_ALLY2_ON_ENTER_METAL_PIERCE.id
          ? { ...ev, blockedByShield: 23 }
          : ev,
      ),
    };
    assertSaveAndLoadRejected(
      forgedPierceBlocked,
      'R3 P1-1 Repro B/C: tampering blockedByShield=23 on pierceShield attack must fail',
      deadQuenchP3Content,
    );
    const dqAfterFlee = step(legitDeadQuenchP3, { type: 'flee' }, deadQuenchP3Content);
    const forgedDeadQuenchNonAdv: RunState = {
      ...dqAfterFlee,
      battle: {
        ...dqAfterFlee.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [dqBossUid],
        enemies: dqAfterFlee.battle!.enemies.map((e) =>
          e.uid === dqBossUid ? { ...e, shield: 0 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedDeadQuenchNonAdv,
      'R3 P1-1 Repro C non-advancing: dead pre-phase ember_quench + flee must not allow P3 shield 24->0',
      deadQuenchP3Content,
    );

    // [P1-2]: Standard CONTENT_PACK f3_abyss (summon corrode_silt on_enter) & f3_fume (partner corrode_thorn on_break)
    // Must NEVER weaken Turn-1 P2 shield floor even with prior-floor fainted ally + flee!
    for (const cfg of [
      { speciesId: 'corrode_abyss', p2ShieldGain: 84, label: 'f3_abyss (summon corrode_silt on_enter)' },
      { speciesId: 'corrode_fume', p2ShieldGain: 58, label: 'f3_fume (partner corrode_thorn on_break)' },
    ] as const) {
      const baseF3 = enterFloorBossLegit({
        seed: 92672,
        floor: 3,
        speciesId: cfg.speciesId,
        partySpeciesIds: ['echo_chime', 'seal_jade', 'corrode_mercury'],
        content: CONTENT_PACK,
      });
      const bUid = baseF3.battle!.bossState!.bossUid;
      const bEnemy = baseF3.battle!.enemies.find((e) => e.uid === bUid)!;
      const p2Hp = Math.max(1, Math.floor((bEnemy.maxHp * 6000) / 10000));
      const forgedF3NonAdv: RunState = {
        ...baseF3,
        stats: {
          ...baseF3.stats,
          damageDealt: Math.max(1, bEnemy.maxHp - p2Hp),
          damageTaken: 45,
          creaturesLost: 1,
        },
        party: {
          ...baseF3.party,
          activeIndex: 1,
          members: baseF3.party.members.map((m, idx) =>
            idx === 0
              ? { ...m, hp: 0, row: 'back' as const }
              : idx === 1
                ? { ...m, row: 'front' as const }
                : { ...m, row: 'back' as const },
          ),
        },
        battle: {
          ...baseF3.battle!,
          turn: 1,
          bossState: {
            ...baseF3.battle!.bossState!,
            phase: 2,
            turnsSinceCharge: 0,
          },
          enemies: baseF3.battle!.enemies.map((e) =>
            e.uid === bUid ? { ...e, hp: p2Hp, shield: 1 } : e,
          ),
        },
        lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
      };
      assertSaveAndLoadRejected(
        forgedF3NonAdv,
        `R3 P1-2 standard CONTENT_PACK ${cfg.label}: Turn-1 P2 shield tamper ${cfg.p2ShieldGain}->1 via flee`,
        CONTENT_PACK,
      );
    }

    // [P1-3 Repro A & B]: Derive directly from live `pactedTurn2` (100% valid codex/pactFactors/intents)
    // so every single rejection proves the exact new invariant catches the tamper (not unrelated drift).
    const p3Content = buildDoublePromotionContent({ addRetaliates: true });
    const legitF5P3 = enterFloorBossLegit({
      seed: 92673,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade', 'echo_chime'],
      content: p3Content,
    });
    const p3BossUid = legitF5P3.battle!.bossState!.bossUid;
    const pactPrep: RunState = {
      ...legitF5P3,
      battle: {
        ...legitF5P3.battle!,
        pactTargetUid: p3BossUid,
        enemies: legitF5P3.battle!.enemies.map((e) =>
          e.uid === p3BossUid ? { ...e, shield: 0, hp: 1, hostility: 0, weakness: 5 } : e,
        ),
        enemyShieldBroken: true,
        brokenEnemyUids: [p3BossUid],
      },
    };
    let livePactedT2: RunState | null = null;
    for (let s = 1; s <= 40; s += 1) {
      const candidate = step(
        {
          ...pactPrep,
          rngState: [1100 + s * 97, 2100 + s * 131, 3100 + s * 173, 4100 + s * 211] as const,
        },
        { type: 'attempt_pact' },
        p3Content,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.turn === 2 &&
        candidate.battle.bossState?.bossPacted === true
      ) {
        livePactedT2 = candidate;
        break;
      }
    }
    expect(livePactedT2).not.toBeNull();
    assertRoundTripAccepted(
      livePactedT2!,
      'R3 P1-3 baseline control: genuine live Turn-1 P3 -> Turn-2 bossPacted',
      p3Content,
    );

    // Repro A1: Strip pact_attempted/pact_resolved on advancing Turn-2 bossPacted save
    const forgedT2NoPactEvents: RunState = {
      ...livePactedT2!,
      lastEvents: [{ type: 'active_switched', fromIndex: 0, toIndex: 1 }],
    };
    assertSaveAndLoadRejected(
      forgedT2NoPactEvents,
      'R3 P1-3 Repro A1: Turn-2 bossPacted missing adjacent pact_attempted + pact_resolved',
      p3Content,
    );

    // Repro A2: Tamper boss.weakness=0 on corrode_fume (violates min_weakness=2 bondCondition)
    const forgedT2WeaknessZero: RunState = {
      ...livePactedT2!,
      battle: {
        ...livePactedT2!.battle!,
        enemies: livePactedT2!.battle!.enemies.map((e) =>
          e.uid === p3BossUid ? { ...e, weakness: 0 } : e,
        ),
      },
    };
    assertSaveAndLoadRejected(
      forgedT2WeaknessZero,
      'R3 P1-3 Repro A2: Turn-2 bossPacted violating corrode_fume min_weakness=2',
      p3Content,
    );

    // Repro A3: Tamper enemyEnrageStacks=1 (>= pactAttempts=1)
    const forgedT2EnrageEqual: RunState = {
      ...livePactedT2!,
      battle: {
        ...livePactedT2!.battle!,
        enemyEnrageStacks: 1,
      },
    };
    assertSaveAndLoadRejected(
      forgedT2EnrageEqual,
      'R3 P1-3 Repro A3: Turn-2 bossPacted with enemyEnrageStacks >= pactAttempts',
      p3Content,
    );

    // Repro A4: Tamper turnsSinceCharge=1 on bossPacted save
    const forgedT2TurnsSinceCharge: RunState = {
      ...livePactedT2!,
      battle: {
        ...livePactedT2!.battle!,
        bossState: { ...livePactedT2!.battle!.bossState!, turnsSinceCharge: 1 },
      },
    };
    assertSaveAndLoadRejected(
      forgedT2TurnsSinceCharge,
      'R3 P1-3 Repro A4: Turn-2 bossPacted with turnsSinceCharge=1 (must be 0)',
      p3Content,
    );

    // Repro B: Turn-1 bossPacted=true & pactAttempts=1 (even with non-advancing flee)
    const forgedT1BossPacted: RunState = {
      ...livePactedT2!,
      battle: {
        ...livePactedT2!.battle!,
        turn: 1,
      },
      lastEvents: [{ type: 'fled', succeeded: false, hostilityDelta: 0 }],
    };
    assertSaveAndLoadRejected(
      forgedT1BossPacted,
      'R3 P1-3 Repro B: Turn-1 forged bossPacted=true & pactAttempts=1',
      p3Content,
    );

    // Repro A5: Standard CONTENT_PACK Turn-2 P3 bossPacted (even with flee!) must be rejected
    const livePactedT2Flee = step(livePactedT2!, { type: 'flee' }, p3Content);
    assertRoundTripAccepted(
      livePactedT2Flee,
      'R3 P1-3 positive control: livePactedT2 after flee accepted under p3Content',
      p3Content,
    );
    const forgedStdContentPactedT2: RunState = {
      ...livePactedT2Flee,
      party: {
        ...livePactedT2Flee.party,
        members: livePactedT2Flee.party.members.map((m) => ({
          ...m,
          skillIds: ['basic_strike'],
        })),
      },
    };
    assertSaveAndLoadRejected(
      forgedStdContentPactedT2,
      'R3 P1-3 Repro A5: standard CONTENT_PACK Turn-2 P3 bossPacted via flee must be rejected',
      CONTENT_PACK,
    );

    // [R3-P1-1]: Forged active_switched / living unit_fainted chain enrolling unentered bench slot 2
    const forgedDuplicateSwitchFromZero: RunState = {
      ...legitQuenchP2,
      party: {
        ...legitQuenchP2.party,
        activeIndex: 2,
        members: legitQuenchP2.party.members.map((m, idx) =>
          idx === 1
            ? { ...m, row: 'back' as const }
            : idx === 2
              ? { ...m, row: 'front' as const }
              : m,
        ),
      },
      battle: {
        ...legitQuenchP2.battle!,
        enemies: legitQuenchP2.battle!.enemies.map((e) =>
          e.uid === quenchBoss.uid ? { ...e, shield: 20 } : e,
        ),
      },
      lastEvents: [...legitQuenchP2.lastEvents, { type: 'active_switched', fromIndex: 0, toIndex: 2 }],
    };
    assertSaveAndLoadRejected(
      forgedDuplicateSwitchFromZero,
      'R4 R3-P1-1a: forged duplicate active_switched(0->2) must not enroll bench ember_quench',
      quenchWithBenchContent,
    );
    const forgedLivingFaintSwitch: RunState = {
      ...forgedDuplicateSwitchFromZero,
      lastEvents: [
        ...legitQuenchP2.lastEvents,
        { type: 'unit_fainted', uid: sealJade.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 1, toIndex: 2 },
      ],
    };
    assertSaveAndLoadRejected(
      forgedLivingFaintSwitch,
      'R4 R3-P1-1b: forged unit_fainted(living slot1) + active_switched(1->2) must be rejected',
      quenchWithBenchContent,
    );

    // [R3-P1-2]: Live step() Turn-1 P2 where initial Boss on_enter kills starter -> P1->P2 -> initial Partner on_enter
    // hits promoted Ally 1 -> Ally 1's on_hit strip_shield strips Boss shield 40->30 (zero enemy on_hit skills!)
    const partnerOnEnterTriggerPack: ContentPack = (() => {
      const bossEnterKill: SkillDef = {
        id: 'test_r4_boss_on_enter_kill',
        name: '入阵绝瘴',
        description: '入场以穿盾火伤击倒敌方主战。',
        element: 'fire',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 80,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 80, pierceShield: true }],
      };
      const partnerEnterTap: SkillDef = {
        id: 'test_r4_partner_on_enter_tap',
        name: '入阵试锋',
        description: '入场轻击敌方主战。',
        element: 'wood',
        trigger: 'on_enter',
        target: 'enemy_active',
        effect: 'damage',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'damage', power: 10, pierceShield: true }],
      };
      const allyOnHitStrip: SkillDef = {
        id: 'test_r4_ally_on_hit_strip',
        name: '受击裂盾',
        description: '受击时削减敌方全员10点护盾。',
        element: 'water',
        trigger: 'on_hit',
        target: 'enemy_all',
        effect: 'strip_shield',
        power: 10,
        cost: { type: 'none', amount: 0 },
        effects: [{ kind: 'strip_shield', power: 10 }],
      };
      const species = CONTENT_PACK.species.map((sp): SpeciesDef => {
        if (sp.id === 'corrode_fume') {
          return {
            ...sp,
            element: 'fire',
            baseStats: { maxHp: 200, atk: 40, def: 5, spd: 12 },
            startingShield: 0,
            skillIds: [bossEnterKill.id],
          };
        }
        if (sp.id === 'corrode_moss') {
          return {
            ...sp,
            baseStats: { maxHp: 400, atk: 20, def: 5, spd: 10 },
            startingShield: 0,
            skillIds: [partnerEnterTap.id],
          };
        }
        if (sp.id === 'corrode_silt') {
          return {
            ...sp,
            element: 'water',
            baseStats: { maxHp: 30, atk: 85, def: 5, spd: 12 },
            startingShield: 0,
            skillIds: [TEST_IDLE_ACTIVE.id, TEST_STARTER_ON_ENTER_PUSH_P1.id],
          };
        }
        if (sp.id === 'seal_jade') {
          return {
            ...sp,
            element: 'earth',
            baseStats: { maxHp: 200, atk: 40, def: 5, spd: 12 },
            startingShield: 0,
            skillIds: [TEST_IDLE_ACTIVE.id, allyOnHitStrip.id],
          };
        }
        return sp;
      });
      const testEnc: FloorEncounterEntry = {
        encounterId: 'enc_f5_boss_r4_partner_enter',
        speciesId: 'corrode_fume',
        floorMin: 5,
        floorMax: 5,
        tier: 'boss',
        weight: 100,
        allowEvade: false,
        enemySlots: [
          { speciesId: 'corrode_fume', row: 'front', levelScaleBp: 10000, extraShield: 0 },
          { speciesId: 'corrode_moss', row: 'back', levelScaleBp: 10000, extraShield: 0 },
        ],
      };
      return {
        ...CONTENT_PACK,
        species,
        skills: [...CONTENT_PACK.skills, ...ALL_TEST_SKILLS, bossEnterKill, partnerEnterTap, allyOnHitStrip],
        encounters: [
          testEnc,
          ...CONTENT_PACK.encounters.filter(
            (enc) => !(enc.tier === 'boss' && enc.floorMin <= 5 && enc.floorMax >= 5),
          ),
        ],
      };
    })();
    const legitPartnerOnEnterStrip = enterFloorBossLegit({
      seed: 92674,
      floor: 5,
      speciesId: 'corrode_fume',
      partySpeciesIds: ['corrode_silt', 'seal_jade'],
      content: partnerOnEnterTriggerPack,
    });
    const r4Boss = legitPartnerOnEnterStrip.battle!.enemies.find(
      (e) => e.uid === legitPartnerOnEnterStrip.battle!.bossState!.bossUid,
    )!;
    expect(legitPartnerOnEnterStrip.battle?.turn).toBe(1);
    expect(legitPartnerOnEnterStrip.battle?.bossState?.phase).toBe(2);
    expect(r4Boss.shield).toBe(30);
    assertRoundTripAccepted(
      legitPartnerOnEnterStrip,
      'R4 R3-P1-2: live Turn-1 P2 where initial partner on_enter triggers promoted ally on_hit strip_shield (40->30)',
      partnerOnEnterTriggerPack,
    );
  });
});
