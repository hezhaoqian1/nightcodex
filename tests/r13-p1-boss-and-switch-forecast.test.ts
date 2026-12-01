import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import * as simIndex from '../src/sim/index';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function reachFloor(seed: number, targetFloor: number, maxFloors = 5): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
      },
    };
    state = step(pre, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounterNode(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles } = state.dungeon;
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall') continue;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        encounters: [
          {
            ...encounter,
            resolved: false,
          },
        ],
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id} (${encounter.speciesId})`);
}

function startRealBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  for (let steps = 0; steps < 80 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of DIRS) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeLiveIntentBattle(
  base: RunState,
  opts: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
  },
): RunState {
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    1,
    CONTENT_PACK,
    {},
    livingPartyCount,
    opts.members,
  );
  return {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: opts.members,
    },
    battle: {
      ...base.battle!,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents,
      skillCooldowns: {},
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

describe('R13 P1-1: Encounter-to-Battle Lead Alignment & Floor-5 Boss Assignment', () => {
  it('preserves strict src/sim/index.ts runtime export surface', () => {
    expect(Object.keys(simIndex).sort()).toEqual(['createRun', 'stateHash', 'step']);
  });

  it('Floor 5 (seed = 42) Boss node enc-5-0 aligns front Boss enemies[0], boss_appeared event, and ViewModel isBoss projection across both elite-fallback and explicit kind:"boss" pools', () => {
    // Director sign-off (2026-12-01): Relaxed hardcoded `seal_edict`/`ember_brazier` species pin
    // so `mon-content` and `mon-boss` can add explicit Floor 5 `tier: 'boss'` (kind: 'boss')
    // encounters. Every lead-alignment, row-placement, event, and ViewModel isBoss invariant stays strict.
    const floor5 = reachFloor(42, 5, 5);
    const bossNode = floor5.dungeon.encounters.find((e) => e.id === 'enc-5-0');
    expect(bossNode).toBeDefined();
    expect(bossNode?.tier).toBe('boss');

    const explicitF5Bosses = CONTENT_PACK.encounters.filter(
      (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'boss' && e.weight > 0,
    );
    const f5Pool =
      explicitF5Bosses.length > 0
        ? explicitF5Bosses
        : CONTENT_PACK.encounters.filter(
            (e) => e.floorMin <= 5 && e.floorMax >= 5 && e.tier === 'elite' && e.weight > 0,
          );
    expect(f5Pool.some((e) => e.speciesId === bossNode!.speciesId)).toBe(true);

    const inBoss = stepIntoEncounterNode(floor5, bossNode!);
    const bossAppeared = inBoss.lastEvents.find((ev) => ev.type === 'boss_appeared');
    expect(bossAppeared).toBeDefined();
    expect(bossAppeared?.type === 'boss_appeared' && bossAppeared.speciesId).toBe(
      bossNode!.speciesId,
    );

    expect(inBoss.battle!.enemies.length).toBeGreaterThanOrEqual(1);
    expect(inBoss.battle!.enemies[0]?.speciesId).toBe(bossNode!.speciesId);
    expect(inBoss.battle!.enemies[0]?.row).toBe('front');
    for (let idx = 1; idx < inBoss.battle!.enemies.length; idx += 1) {
      expect(inBoss.battle!.enemies[idx]?.row).toBe('back');
    }

    const vm = projectRunStateToViewModel(inBoss, { content: CONTENT_PACK });
    expect(vm.battle?.foes[0]?.isBoss).toBe(true);
    expect(vm.battle?.foes[0]?.speciesId).toBe(bossNode!.speciesId);
    for (let idx = 1; idx < inBoss.battle!.enemies.length; idx += 1) {
      expect(vm.battle?.foes[idx]?.isBoss).toBe(false);
      expect(vm.battle?.foes[idx]?.speciesId).toBe(inBoss.battle!.enemies[idx]?.speciesId);
    }

    // Explicit Floor 5 `tier: 'boss'` synthetic pack verification: guarantees identical front/back
    // lead alignment, `boss_appeared` event, and ViewModel `isBoss` projection when explicit 5F bosses exist.
    const explicitF5Pack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter((e) => !(e.tier === 'boss' && e.floorMin <= 5 && e.floorMax >= 5)),
        {
          encounterId: 'enc_f5_explicit_boss_kiln',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'ember_kiln',
          partnerSpeciesId: 'seal_edict',
          tier: 'boss',
          weight: 1,
          enemySlots: [
            { speciesId: 'ember_kiln', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };
    let explicitF5State = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: explicitF5Pack,
    });
    for (let f = 2; f <= 5; f += 1) {
      explicitF5State = step(
        {
          ...explicitF5State,
          dungeon: {
            ...explicitF5State.dungeon,
            playerPos: explicitF5State.dungeon.stairsPos,
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
        explicitF5Pack,
      );
    }
    const explicitBossNode = explicitF5State.dungeon.encounters.find((e) => e.id === 'enc-5-0');
    expect(explicitBossNode?.tier).toBe('boss');
    expect(explicitBossNode?.speciesId).toBe('ember_kiln');
    const inExplicitBoss = stepIntoEncounterNode(explicitF5State, explicitBossNode!, explicitF5Pack);
    const explicitAppeared = inExplicitBoss.lastEvents.find((ev) => ev.type === 'boss_appeared');
    expect(explicitAppeared?.type === 'boss_appeared' && explicitAppeared.speciesId).toBe(
      'ember_kiln',
    );
    expect(inExplicitBoss.battle!.enemies[0]?.speciesId).toBe('ember_kiln');
    expect(inExplicitBoss.battle!.enemies[0]?.row).toBe('front');
    expect(inExplicitBoss.battle!.enemies[1]?.speciesId).toBe('seal_edict');
    expect(inExplicitBoss.battle!.enemies[1]?.row).toBe('back');
    const explicitVm = projectRunStateToViewModel(inExplicitBoss, { content: explicitF5Pack });
    expect(explicitVm.battle?.foes[0]?.isBoss).toBe(true);
    expect(explicitVm.battle?.foes[0]?.speciesId).toBe('ember_kiln');
    expect(explicitVm.battle?.foes[1]?.isBoss).toBe(false);
    expect(explicitVm.battle?.foes[1]?.speciesId).toBe('seal_edict');
  });

  it('aligns enemies[0] (front) and remaining slots to back across ALL CONTENT_PACK.encounters while preserving authored front/back order on non-boss elites', () => {
    const floorStates = new Map<number, RunState>();
    for (let f = 1; f <= 5; f += 1) {
      floorStates.set(f, reachFloor(42, f, 5));
    }

    expect(CONTENT_PACK.encounters.length).toBeGreaterThanOrEqual(98);

    for (let idx = 0; idx < CONTENT_PACK.encounters.length; idx += 1) {
      const entry = CONTENT_PACK.encounters[idx]!;
      const entrySpeciesId = entry.speciesId.trim();
      const floorState = floorStates.get(entry.floorMin) ?? reachFloor(42, entry.floorMin, Math.max(5, entry.floorMin));
      const anchorPos = floorState.dungeon.encounters[0]?.pos ?? floorState.dungeon.stairsPos;
      const syntheticEncounter: EncounterNode = {
        id: `enc_verify_${idx}`,
        speciesId: entrySpeciesId,
        pos: anchorPos,
        tier: entry.tier,
        aiState: 'idle',
        aggroRadius: 5,
        resolved: false,
      };
      const battleState = stepIntoEncounterNode(floorState, syntheticEncounter);
      const enemies = battleState.battle!.enemies;
      const authoredFrontSlot = entry.enemySlots?.[0];
      const preservesAuthoredEliteFront =
        entry.tier === 'elite' &&
        authoredFrontSlot !== undefined &&
        authoredFrontSlot.row === 'front' &&
        authoredFrontSlot.speciesId.trim().length > 0;
      if (preservesAuthoredEliteFront) {
        const expectedFrontId = authoredFrontSlot.speciesId.trim();
        expect(
          enemies[0]?.speciesId,
          `entry #${idx} (F${entry.floorMin} ${entry.tier} ${entrySpeciesId}) must preserve authored front ${expectedFrontId} at enemies[0]`,
        ).toBe(expectedFrontId);
        if (entrySpeciesId !== expectedFrontId) {
          expect(
            enemies.slice(1).some((enemy) => enemy.speciesId === entrySpeciesId && enemy.row === 'back'),
            `entry #${idx} (F${entry.floorMin} ${entry.tier} ${entrySpeciesId}) secondary co-guardian must remain present in back row`,
          ).toBe(true);
        }
      } else {
        expect(
          enemies[0]?.speciesId,
          `entry #${idx} (F${entry.floorMin} ${entry.tier} ${entrySpeciesId}) must spawn lead at enemies[0]`,
        ).toBe(entrySpeciesId);
      }
      expect(
        enemies[0]?.row,
        `entry #${idx} (${entrySpeciesId}) lead enemies[0] must be front row`,
      ).toBe('front');
      for (let slotIdx = 1; slotIdx < enemies.length; slotIdx += 1) {
        expect(
          enemies[slotIdx]?.row,
          `entry #${idx} (${entrySpeciesId}) partner enemies[${slotIdx}] must be back row`,
        ).toBe('back');
      }
    }
  });
});

describe('R13 P1-2: computeUnitSwitchForecast Live step() Lethal & Damage Parity', () => {
  it('P1-2A: catches same-turn enemy echoRatioBp (echo_bell back-snipe hitting outgoing ally) EOT discharge onto switched-in front benchUnit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
    ]);
    const activeTemplate = base.party.members[0]!;
    const benchTemplate = base.party.members[1]!;
    const foeTemplate = base.battle!.enemies[0]!;

    // Player switches BEFORE slower echo_eave acts (active spd 16 >= enemy spd 10).
    // echo_eave casts echo_bell (rowTarget: 'back', echoRatioBp: 4000) hitting outgoing ember_candle in back,
    // storing pending_echo that discharges onto switched-in front corrode_moss at the SAME turn's EOT!
    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        {
          ...activeTemplate,
          speciesId: 'ember_candle',
          element: 'fire',
          clan: 'ember',
          row: 'front',
          hp: 84,
          maxHp: 84,
          shield: 0,
          def: 9,
          spd: 16,
          weakness: 0,
          statuses: [],
        },
        {
          ...benchTemplate,
          speciesId: 'corrode_moss',
          element: 'wood',
          clan: 'corrode',
          row: 'back',
          hp: 50,
          maxHp: 84,
          shield: 0,
          def: 10,
          spd: 14,
          weakness: 0,
          statuses: [],
        },
      ],
      enemies: [
        {
          ...foeTemplate,
          uid: 'foe_echo_bell',
          speciesId: 'echo_eave',
          element: 'metal',
          clan: 'echo',
          row: 'front',
          hp: 60,
          maxHp: 60,
          shield: 0,
          atk: 14,
          def: 9,
          spd: 10,
          charge: 1,
          weakness: 0,
          skillIds: ['echo_bell'],
          statuses: [],
          powerScaleBp: 10000,
        },
      ],
    });

    expect(probeState.battle!.enemyIntents[0]?.skillId).toBe('echo_bell');
    expect(probeState.battle!.enemyIntents[0]?.targetRow).toBe('back');

    // Measure exact live step() damage on corrode_moss when switching in
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualEchoDamage = 50 - afterProbe.party.members[1]!.hp;
    expect(actualEchoDamage).toBeGreaterThan(0);
    expect(
      afterProbe.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'echo_discharge' &&
          ev.targetUid === benchTemplate.uid &&
          ev.damage === actualEchoDamage,
      ),
    ).toBe(true);

    // Now lower bench HP to actualEchoDamage -> live step() KOs benchUnit at EOT!
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        probeState.party.members[0]!,
        { ...probeState.party.members[1]!, hp: actualEchoDamage, shield: 0 },
      ],
      enemies: probeState.battle!.enemies,
    });

    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc?.estimatedIncomingDamage).toBe(actualEchoDamage);
    expect(fc?.estimatedNetDamage).toBe(actualEchoDamage);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.highRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.badgeTone).toBe('lethal');
    expect(fc?.tooltip).toContain(`余响 ${actualEchoDamage}`);
    expect(findForbiddenTerm(fc!.tooltip)).toBeNull();

    // Confirm real step() agrees: benchUnit is KO'd!
    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);
    expect(
      afterLethal.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.uid === benchTemplate.uid,
      ),
    ).toBe(true);

    // If the echo_bell enemy dies to its own EOT corrode tick BEFORE discharging pending_echo,
    // same-turn stored pending_echo must NOT discharge onto benchUnit (0 echo damage)!
    const passiveSurvivor: CreatureInstance = {
      ...probeState.battle!.enemies[0]!,
      uid: 'foe_passive_survivor',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'back',
      hp: 80,
      maxHp: 80,
      shield: 0,
      spd: 5,
      skillIds: ['seal_bulwark'],
      statuses: [],
    };
    const dyingEchoEnemyState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: probeState.party.members,
      enemies: [
        {
          ...probeState.battle!.enemies[0]!,
          hp: 3, // 1 corrode stack -> 3 EOT dmg -> faints before dischargePendingEcho
          shield: 0,
          statuses: [{ id: 'corrode', stacks: 1, duration: 2 }],
        },
        passiveSurvivor,
      ],
    });
    const dyingVm = projectRunStateToViewModel(dyingEchoEnemyState, { content: CONTENT_PACK });
    expect(dyingVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(dyingVm.party[1]?.switchForecast?.lethalRisk).toBe(false);
    const afterDying = step(dyingEchoEnemyState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterDying.phase).toBe('battle');
    expect(afterDying.party.members[1]!.hp).toBe(50);
    expect(
      afterDying.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_discharge',
      ),
    ).toBe(false);
  });

  it('P1-2A (faster echo_bell + 3-unit party): pre-switch back-snipe hits bench[1] (direct + EOT echo) and discharges EOT echo onto bench[2] matching step() bit-for-bit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;
    const members: readonly CreatureInstance[] = [
      { ...base.party.members[0]!, row: 'front', hp: 78, maxHp: 78, shield: 0, spd: 10, statuses: [] },
      { ...base.party.members[1]!, row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, statuses: [] },
      { ...base.party.members[2]!, row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 11, statuses: [] },
    ];
    const fastSniper: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_fast_bell',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      row: 'front',
      hp: 60,
      maxHp: 60,
      shield: 0,
      atk: 14,
      def: 9,
      spd: 20, // strictly faster than active spd 10 -> fires BEFORE switch_active!
      charge: 1,
      weakness: 0,
      skillIds: ['echo_bell'],
      statuses: [],
      powerScaleBp: 10000,
    };
    const state = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members,
      enemies: [fastSniper],
    });
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });

    for (const benchIdx of [1, 2] as const) {
      const after = step(state, { type: 'switch_active', memberIndex: benchIdx }, CONTENT_PACK);
      const actualLoss = members[benchIdx]!.hp - after.party.members[benchIdx]!.hp;
      expect(actualLoss).toBeGreaterThan(0);
      expect(vm.party[benchIdx]?.switchForecast?.estimatedIncomingDamage).toBe(actualLoss);
      expect(vm.party[benchIdx]?.switchForecast?.estimatedNetDamage).toBe(actualLoss);
    }
  });

  it('P1-2A (AoE echo_hum): divides pending_echo across all living party targets matching step() bit-for-bit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const foeTemplate = base.battle!.enemies[0]!;
    const members: readonly CreatureInstance[] = [
      { ...base.party.members[0]!, row: 'front', hp: 78, maxHp: 78, shield: 0, spd: 16, statuses: [] },
      { ...base.party.members[1]!, row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 14, statuses: [] },
      { ...base.party.members[2]!, row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 11, statuses: [] },
    ];
    const humFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_echo_hum',
      speciesId: 'echo_knell',
      element: 'earth',
      clan: 'echo',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 15,
      def: 10,
      spd: 10,
      charge: 1,
      weakness: 0,
      skillIds: ['echo_hum'],
      statuses: [],
      powerScaleBp: 10000,
    };

    const state = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members,
      enemies: [humFoe],
    });
    expect(state.battle!.enemyIntents[0]?.skillId).toBe('echo_hum');
    expect(state.battle!.enemyIntents[0]?.targetRow).toBe('all');

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    for (const benchIdx of [1, 2] as const) {
      const after = step(state, { type: 'switch_active', memberIndex: benchIdx }, CONTENT_PACK);
      const actualLoss = members[benchIdx]!.hp - after.party.members[benchIdx]!.hp;
      const fc = vm.party[benchIdx]?.switchForecast;
      expect(fc?.estimatedIncomingDamage).toBe(actualLoss);
      expect(fc?.estimatedNetDamage).toBe(actualLoss);
    }
  });

  it('P1-2B: includes same-turn enemy apply_status("corrode") EOT tick (corrode_spore +2 corrode = +5 EOT) & zero-damage corrode_distill', () => {
    const base = startRealBattle(42, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_stele' },
    ]);
    const activeTemplate = base.party.members[0]!;
    const benchTemplate = base.party.members[1]!;
    const foeTemplate = base.battle!.enemies[0]!;

    const sporeFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_corrode_spore',
      speciesId: 'corrode_moss',
      element: 'wood',
      clan: 'corrode',
      row: 'front',
      hp: 64,
      maxHp: 64,
      shield: 0,
      atk: 12,
      def: 8,
      spd: 9,
      charge: 1,
      weakness: 0,
      skillIds: ['corrode_spore'],
      statuses: [],
      powerScaleBp: 8000,
    };

    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        {
          ...activeTemplate,
          element: 'wood',
          row: 'front',
          hp: 80,
          maxHp: 80,
          shield: 0,
          def: 10,
          spd: 16,
          weakness: 0,
          statuses: [],
        },
        {
          ...benchTemplate,
          element: 'wood',
          row: 'back',
          hp: 60,
          maxHp: 80,
          shield: 0,
          def: 10,
          spd: 8,
          weakness: 0,
          statuses: [],
        },
      ],
      enemies: [sporeFoe],
    });

    expect(probeState.battle!.enemyIntents[0]?.skillId).toBe('corrode_spore');
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const directHitEvent = afterProbe.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'corrode_spore',
    );
    const corrodeDotEvent = afterProbe.lastEvents.find(
      (ev) => ev.type === 'status_damage' && ev.statusId === 'corrode' && ev.targetUid === benchTemplate.uid,
    );
    const actualDirect = directHitEvent?.type === 'attack_resolved' ? directHitEvent.damage : 0;
    const actualCorrodeDot = corrodeDotEvent?.type === 'status_damage' ? corrodeDotEvent.damage : 0;
    expect(actualDirect).toBeGreaterThan(0);
    expect(actualCorrodeDot).toBe(5); // 2 corrode stacks -> floor((2 * 9 + 2) / 4) = 5

    // Set bench HP = actualDirect + 4 (survives direct hit with 4 HP, dies to +5 EOT corrode!)
    const lethalHp = actualDirect + 4;
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        probeState.party.members[0]!,
        { ...probeState.party.members[1]!, hp: lethalHp, shield: 0 },
      ],
      enemies: [sporeFoe],
    });

    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc?.estimatedIncomingDamage).toBe(actualDirect + actualCorrodeDot);
    expect(fc?.estimatedNetDamage).toBe(actualDirect + actualCorrodeDot);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.badgeTone).toBe('lethal');
    expect(fc?.tooltip).toContain('侵蚀 5');
    expect(findForbiddenTerm(fc!.tooltip)).toBeNull();

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);

    // Also verify zero-damage corrode_distill (apply_status corrode +1 to enemy_all -> +2 EOT) on 2-HP bench!
    const distillFoe: CreatureInstance = {
      ...sporeFoe,
      uid: 'foe_corrode_distill',
      skillIds: ['corrode_distill'],
    };
    const distillState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        probeState.party.members[0]!,
        { ...probeState.party.members[1]!, hp: 2, shield: 0, statuses: [] },
      ],
      enemies: [distillFoe],
    });
    expect(distillState.battle!.enemyIntents[0]?.skillId).toBe('corrode_distill');
    expect(distillState.battle!.enemyIntents[0]?.estimatedDamage).toBe(0);

    const distillVm = projectRunStateToViewModel(distillState, { content: CONTENT_PACK });
    expect(distillVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(2);
    expect(distillVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(2);
    expect(distillVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(distillVm.party[1]?.switchForecast?.badgeLabel).toBe('危·致死');

    const afterDistill = step(distillState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterDistill.party.members[1]!.hp).toBe(0);
  });

  it('P1-2C: rescales direct damage accurately across defender DEF, corrode DEF shred, and vulnerable stacks matching step() bit-for-bit', () => {
    const base = startRealBattle(42, [
      { speciesId: 'seal_stele' },
      { speciesId: 'echo_eave' },
    ]);
    const activeTemplate = base.party.members[0]!;
    const benchTemplate = base.party.members[1]!;
    const foeTemplate = base.battle!.enemies[0]!;

    // Same element ('earth') on both active & bench so WuXing multiplier is 1.0x for both!
    // Active: def=26, vulnerable=0; Bench: def=6, vulnerable=2 (+24% dmg taken & much lower DEF!)
    const stoneFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_stone',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 12,
      def: 10,
      spd: 8,
      charge: 1,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
      powerScaleBp: 7000,
    };

    const probeState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        {
          ...activeTemplate,
          element: 'earth',
          row: 'front',
          hp: 90,
          maxHp: 90,
          shield: 0,
          def: 26,
          spd: 20,
          weakness: 0,
          statuses: [],
        },
        {
          ...benchTemplate,
          element: 'earth',
          row: 'back',
          hp: 60,
          maxHp: 80,
          shield: 0,
          def: 6,
          spd: 12,
          weakness: 0,
          statuses: [{ id: 'vulnerable', stacks: 2, duration: 2 }],
        },
      ],
      enemies: [stoneFoe],
    });

    const intentAgainstActive = probeState.battle!.enemyIntents[0]!;
    expect(intentAgainstActive.skillId).toBe('uni_stone_step');
    expect(intentAgainstActive.estimatedDamage).toBeGreaterThan(0);

    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualBenchDmg = 60 - afterProbe.party.members[1]!.hp;
    expect(actualBenchDmg).toBeGreaterThan(intentAgainstActive.estimatedDamage + 3);

    // Bench HP strictly between intentAgainstActive.estimatedDamage and actualBenchDmg:
    // old WuXing-only forecast under-predicts to active's DEF/vuln (lethalRisk: false), actual step() KOs bench!
    const lethalState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        probeState.party.members[0]!,
        { ...probeState.party.members[1]!, hp: actualBenchDmg - 1, shield: 0 },
      ],
      enemies: [stoneFoe],
    });

    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const fc = vm.party[1]?.switchForecast;
    expect(fc).toBeDefined();
    expect(fc?.estimatedIncomingDamage).toBe(actualBenchDmg);
    expect(fc?.estimatedNetDamage).toBe(actualBenchDmg);
    expect(fc?.lethalRisk).toBe(true);
    expect(fc?.badgeLabel).toBe('危·致死');
    expect(fc?.badgeTone).toBe('lethal');

    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp).toBe(0);

    // Also test defender corrode DEF shred (active def=20 corrode=0 vs bench def=20 corrode=4 -> shredded DEF + 9 EOT)
    const corrodeShredState = makeLiveIntentBattle(base, {
      activeIndex: 0,
      members: [
        {
          ...activeTemplate,
          element: 'earth',
          row: 'front',
          hp: 90,
          maxHp: 90,
          shield: 0,
          def: 20,
          spd: 20,
          weakness: 0,
          statuses: [],
        },
        {
          ...benchTemplate,
          element: 'earth',
          row: 'back',
          hp: 60,
          maxHp: 80,
          shield: 0,
          def: 20,
          spd: 12,
          weakness: 0,
          statuses: [{ id: 'corrode', stacks: 4, duration: 3 }],
        },
      ],
      enemies: [{ ...stoneFoe, atk: 18, powerScaleBp: 10000 }],
    });

    const afterShred = step(corrodeShredState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualShredLoss = 60 - afterShred.party.members[1]!.hp;
    const shredVm = projectRunStateToViewModel(corrodeShredState, { content: CONTENT_PACK });
    expect(shredVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualShredLoss);
    expect(shredVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualShredLoss);
  });
});
