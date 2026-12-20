import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { createRngState } from '../src/sim/rng';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function measureCjkEm(text: string): number {
  let em = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f || ch === '·') {
      em += 0.55;
    } else {
      em += 1.0;
    }
  }
  return Math.round(em * 100) / 100;
}

function makeCreature(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) throw new Error(`Unknown species: ${speciesId}`);
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row,
    level: 5,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: sp.baseHostility,
    skillIds: [...sp.skillIds],
    affixes: [],
    statuses: [],
    powerScaleBp: 10000,
    ...overrides,
  };
}

function enterFirstBattle(
  seed = 18401,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'seal_stele' },
  ],
  maxFloors = 5,
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors,
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const queue: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Direction[] = [];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const entry of DIRS) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const key = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(key)
      ) {
        seen.add(key);
        queue.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of route) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

function descendToFloor5(
  seed: number,
  party: readonly StarterCreatureSpec[],
): RunState {
  let state = createRun(seed, {
    starterParty: party,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  for (let floor = 1; floor < 5; floor += 1) {
    const onStairs: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: state.dungeon.stairsPos,
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(onStairs, { type: 'interact' }, CONTENT_PACK);
    expect(state.floor).toBe(floor + 1);
  }
  return state;
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines, sanctuaries, vaults, altars, eliteTrials } =
    state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(sanctuaries ?? []).filter((s) => !s.used).map((s) => `${s.pos.x},${s.pos.y}`),
    ...(vaults ?? []).filter((v) => !v.opened).map((v) => `${v.pos.x},${v.pos.y}`),
    ...(altars ?? []).filter((a) => !a.used).map((a) => `${a.pos.x},${a.pos.y}`),
    ...(eliteTrials ?? []).filter((t) => !t.resolved).map((t) => `${t.pos.x},${t.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const preIdx = py * width + px;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[preIdx] = true;
    nextExplored[preIdx] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not enter encounter ${encounter.id}`);
}

function findFloor5AbyssFumeBattle(
  party: readonly StarterCreatureSpec[] = [
    { speciesId: 'corrode_moss' },
    { speciesId: 'corrode_silt' },
    { speciesId: 'echo_eave' },
  ],
): RunState {
  for (let seed = 1; seed <= 400; seed += 1) {
    const f5 = descendToFloor5(seed, party);
    const bossNode = f5.dungeon.encounters.find(
      (e) => e.tier === 'boss' && !e.resolved && e.speciesId === 'corrode_fume',
    );
    if (bossNode !== undefined) {
      const battleState = stepIntoEncounter(f5, bossNode);
      if (battleState.battle?.bossState?.archetypeId === 'f5_abyss_fume') {
        return battleState;
      }
    }
  }
  throw new Error('Could not find genuine Floor 5 f5_abyss_fume boss battle seed');
}

describe('R18 #4 [P2]: Floor-5 climax boss-slain & boss-pacted living-minion whispers', () => {
  it('1. Floor 5 (floor: 5, maxFloors: 5) f5_warden_brazier & f5_abyss_fume boss slain while escort survives uses 破晓告捷 (not 解封石阶)', () => {
    const base = enterFirstBattle(18401);

    // Case 1A: f5_warden_brazier slain with minion shield_broken
    const brazierBoss = makeCreature('ember_brazier', 'boss_f5_brazier', 'front', {
      hp: 0,
      maxHp: 220,
      shield: 0,
    });
    const edictEscort = makeCreature('seal_edict', 'escort_edict_1', 'front', {
      hp: 65,
      maxHp: 80,
      shield: 0,
    });
    const brazierState: RunState = {
      ...base,
      tick: 999,
      floor: 5,
      maxFloors: 5,
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f5_elite_warden_brazier',
        enemies: [brazierBoss, edictEscort],
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid: brazierBoss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
        },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: brazierBoss.uid, side: 'enemy' },
        { type: 'shield_broken', targetUid: edictEscort.uid },
        { type: 'status_applied', targetUid: edictEscort.uid, statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const brazierLine =
      projectRunStateToViewModel(brazierState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(brazierLine).toContain('镇守「镇渊古炉 · 炉烬兽」主身伏诛！');
    expect(brazierLine).toContain('余孽尚余 1 只');
    expect(brazierLine).toContain('清空或结契即可破晓告捷');
    expect(brazierLine).toContain('·护卫护盾碎裂');
    expect(brazierLine).not.toContain('解封石阶');
    expect(measureCjkEm(brazierLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(brazierLine, 'F5 brazier slain + minion shield_broken');

    // Case 1B: f5_abyss_fume slain without shield_broken (2 living escorts)
    const fumeBoss = makeCreature('corrode_fume', 'boss_f5_fume', 'front', {
      hp: 0,
      maxHp: 200,
      shield: 0,
    });
    const mossEscort = makeCreature('corrode_moss', 'escort_moss_1', 'front', {
      hp: 40,
      shield: 0,
    });
    const siltEscort = makeCreature('corrode_silt', 'escort_silt_2', 'back', {
      hp: 35,
      shield: 0,
    });
    const fumeNoBreakState: RunState = {
      ...brazierState,
      battle: {
        ...brazierState.battle!,
        encounterId: 'enc_f5_elite_abyss_fume',
        enemies: [fumeBoss, mossEscort, siltEscort],
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid: fumeBoss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [7000, 4500],
          turnsSinceCharge: 0,
          summonCount: 2,
          charge: null,
        },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: fumeBoss.uid, side: 'enemy' },
        { type: 'status_applied', targetUid: mossEscort.uid, statusId: 'vulnerable', stacks: 2 },
      ],
    };
    const fumeNoBreakLine =
      projectRunStateToViewModel(fumeNoBreakState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(fumeNoBreakLine).toContain('镇守「双瘴渊主 · 瘴蚀兽」主身伏诛！');
    expect(fumeNoBreakLine).toContain('余孽尚余 2 只');
    expect(fumeNoBreakLine).toContain('清空或结契即可破晓告捷');
    expect(fumeNoBreakLine).not.toContain('解封石阶');
    expect(fumeNoBreakLine).not.toContain('护卫护盾碎裂');
    expect(measureCjkEm(fumeNoBreakLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(fumeNoBreakLine, 'F5 abyss_fume slain without shield_broken');

    // Case 1C: f5_abyss_fume slain WITH shield_broken
    const fumeBreakState: RunState = {
      ...fumeNoBreakState,
      lastEvents: [
        { type: 'unit_fainted', uid: fumeBoss.uid, side: 'enemy' },
        { type: 'shield_broken', targetUid: mossEscort.uid },
      ],
    };
    const fumeBreakLine =
      projectRunStateToViewModel(fumeBreakState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(fumeBreakLine).toContain('镇守「双瘴渊主 · 瘴蚀兽」主身伏诛！');
    expect(fumeBreakLine).toContain('清空或结契即可破晓告捷·护卫护盾碎裂');
    expect(fumeBreakLine).not.toContain('解封石阶');
    expect(measureCjkEm(fumeBreakLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(fumeBreakLine, 'F5 abyss_fume slain + shield_broken');
  });

  it('2. Floor 3 (floor: 3, maxFloors: 5) f3_abyss boss slain while escort survives preserves 清空或结契即可解封石阶', () => {
    const base = enterFirstBattle(18402);
    const abyssBoss = makeCreature('corrode_abyss', 'boss_f3_abyss', 'front', {
      hp: 0,
      maxHp: 140,
      shield: 0,
    });
    const siltEscort = makeCreature('corrode_silt', 'escort_silt_f3', 'front', {
      hp: 45,
      shield: 0,
    });
    const f3State: RunState = {
      ...base,
      tick: 88,
      floor: 3,
      maxFloors: 5,
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        enemies: [abyssBoss, siltEscort],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: abyssBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
        },
      },
      lastEvents: [
        { type: 'unit_fainted', uid: abyssBoss.uid, side: 'enemy' },
        { type: 'shield_broken', targetUid: siltEscort.uid },
      ],
    };
    const f3Line =
      projectRunStateToViewModel(f3State, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f3Line).toContain('镇守「渊蚀守坛 · 渊蚀兽」主身伏诛！');
    expect(f3Line).toContain('余孽尚余 1 只');
    expect(f3Line).toContain('清空或结契即可解封石阶·护卫护盾碎裂');
    expect(f3Line).not.toContain('破晓告捷');
    expect(measureCjkEm(f3Line)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(f3Line, 'F3 abyss slain non-regression');

    // 3-floor climax run (floor: 3, maxFloors: 3) uses 破晓告捷 matching boss_defeated floor >= maxFloors
    const f3ClimaxLine =
      projectRunStateToViewModel({ ...f3State, floor: 3, maxFloors: 3 }, { content: CONTENT_PACK })
        .latestEventLine ?? '';
    expect(f3ClimaxLine).toContain('清空或结契即可破晓告捷·护卫护盾碎裂');
    expect(f3ClimaxLine).not.toContain('解封石阶');
    expect(measureCjkEm(f3ClimaxLine)).toBeLessThanOrEqual(55);
  });

  it('3. Floor 3 & Floor 5 boss pacted while escort survives surfaces 结契成功 + remaining-escort cue without breaking escort pact, boss_defeated, or gameover', () => {
    const base = enterFirstBattle(18403);

    // Case 3A: Floor 3 f3_abyss pacted while escort survives
    const f3Boss = makeCreature('corrode_abyss', 'boss_f3_pacted', 'front', {
      hp: 0,
      maxHp: 140,
      shield: 0,
    });
    const f3Escort = makeCreature('corrode_silt', 'escort_f3_pacted', 'front', {
      hp: 50,
      shield: 0,
    });
    const f3PactEvents: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        speciesId: f3Boss.speciesId,
        targetUid: f3Boss.uid,
        chanceBp: 8200,
      },
      {
        type: 'pact_resolved',
        speciesId: f3Boss.speciesId,
        succeeded: true,
        chanceBp: 8200,
        enraged: false,
      },
      { type: 'shield_broken', targetUid: f3Escort.uid },
    ];
    const f3PactedState: RunState = {
      ...base,
      tick: 77,
      floor: 3,
      maxFloors: 5,
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f3_boss_abyss',
        enemies: [f3Boss, f3Escort],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: f3Boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
          bossPacted: true,
        },
      },
      lastEvents: f3PactEvents,
    };
    const f3PactLine =
      projectRunStateToViewModel(f3PactedState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f3PactLine).toContain('镇守「渊蚀守坛 · 渊蚀兽」结契成功！');
    expect(f3PactLine).toContain('余孽尚余 1 只');
    expect(f3PactLine).toContain('清空或结契即可解封石阶·护卫护盾碎裂');
    expect(f3PactLine).not.toContain('破晓告捷');
    expect(measureCjkEm(f3PactLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(f3PactLine, 'F3 abyss pacted with surviving escort');

    // Case 3B: Floor 5 f5_warden_brazier pacted while escort survives (with pact_attempted + pact_resolved)
    const f5Boss = makeCreature('ember_brazier', 'boss_f5_brazier_pacted', 'front', {
      hp: 0,
      maxHp: 220,
      shield: 0,
    });
    const f5Escort = makeCreature('seal_edict', 'escort_f5_edict', 'front', {
      hp: 60,
      shield: 0,
    });
    const f5PactedState: RunState = {
      ...base,
      tick: 999,
      floor: 5,
      maxFloors: 5,
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f5_elite_warden_brazier',
        enemies: [f5Boss, f5Escort],
        bossState: {
          archetypeId: 'f5_warden_brazier',
          bossUid: f5Boss.uid,
          phase: 3,
          maxPhases: 3,
          phaseThresholdsBp: [6500, 3000],
          turnsSinceCharge: 0,
          summonCount: 1,
          charge: null,
          bossPacted: true,
        },
      },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: f5Boss.speciesId,
          targetUid: f5Boss.uid,
          chanceBp: 9000,
        },
        {
          type: 'pact_resolved',
          speciesId: f5Boss.speciesId,
          succeeded: true,
          chanceBp: 9000,
          enraged: false,
        },
        { type: 'shield_broken', targetUid: f5Escort.uid },
      ],
    };
    const f5PactLine =
      projectRunStateToViewModel(f5PactedState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(f5PactLine).toContain('镇守「镇渊古炉 · 炉烬兽」结契成功！');
    expect(f5PactLine).toContain('余孽尚余 1 只');
    expect(f5PactLine).toContain('清空或结契即可破晓告捷·护卫护盾碎裂');
    expect(f5PactLine).not.toContain('解封石阶');
    expect(measureCjkEm(f5PactLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(f5PactLine, 'F5 brazier pacted with surviving escort');

    // Case 3C: Synthetic pact_resolved-only (no pact_attempted) still detects boss pact by speciesId
    const f5PactOnlyLine =
      projectRunStateToViewModel(
        {
          ...f5PactedState,
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: f5Boss.speciesId,
              succeeded: true,
              chanceBp: 9000,
              enraged: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    expect(f5PactOnlyLine).toContain('镇守「镇渊古炉 · 炉烬兽」结契成功！');
    expect(f5PactOnlyLine).toContain('清空或结契即可破晓告捷');
    expect(f5PactOnlyLine).not.toContain('护卫护盾碎裂');
    expect(f5PactOnlyLine).not.toContain('解封石阶');
    expect(measureCjkEm(f5PactOnlyLine)).toBeLessThanOrEqual(55);

    // Case 3D: Subsequent turn after boss already pacted -> pacting an ESCORT must NOT falsely claim boss pacted again
    const f5Escort2 = makeCreature('ember_candle', 'escort_f5_candle', 'back', {
      hp: 35,
      shield: 0,
    });
    const escortPactLaterState: RunState = {
      ...f5PactedState,
      battle: {
        ...f5PactedState.battle!,
        enemies: [f5Boss, { ...f5Escort, hp: 0 }, f5Escort2],
      },
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: f5Escort.speciesId,
          targetUid: f5Escort.uid,
          chanceBp: 8500,
        },
        {
          type: 'pact_resolved',
          speciesId: f5Escort.speciesId,
          succeeded: true,
          chanceBp: 8500,
          enraged: false,
        },
      ],
    };
    const escortPactLine =
      projectRunStateToViewModel(escortPactLaterState, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(escortPactLine).toContain('结契成功！');
    expect(escortPactLine).not.toContain('镇守「镇渊古炉 · 炉烬兽」结契成功！');
    assertCleanPlayerCopy(escortPactLine, 'Escort pact after boss already pacted');

    // Case 3E: boss_defeated takes precedence over boss pact + living-minion cue
    const bossDefeatedState: RunState = {
      ...f5PactedState,
      phase: 'explore',
      battle: null,
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: f5Boss.speciesId,
          targetUid: f5Boss.uid,
          chanceBp: 9000,
        },
        {
          type: 'pact_resolved',
          speciesId: f5Boss.speciesId,
          succeeded: true,
          chanceBp: 9000,
          enraged: false,
        },
        {
          type: 'boss_defeated',
          bossUid: f5Boss.uid,
          archetypeId: 'f5_warden_brazier',
          floor: 5,
          finalPhase: 3,
          outcome: 'pacted',
          partyHealAmount: 24,
          relicRewardGranted: false,
        },
      ],
    };
    const defeatedLine =
      projectRunStateToViewModel(bossDefeatedState, { content: CONTENT_PACK }).latestEventLine ??
      '';
    expect(defeatedLine).toContain('终夜归契 · 破晓归亭');
    expect(defeatedLine).not.toContain('余孽尚余');
    assertCleanPlayerCopy(defeatedLine, 'F5 boss_defeated precedence');

    // Case 3F: gameover takes precedence even if boss was pacted earlier in the same turn
    const gameoverState: RunState = {
      ...f5PactedState,
      phase: 'gameover',
      battle: null,
      lastEvents: [
        {
          type: 'pact_attempted',
          speciesId: f5Boss.speciesId,
          targetUid: f5Boss.uid,
          chanceBp: 9000,
        },
        {
          type: 'pact_resolved',
          speciesId: f5Boss.speciesId,
          succeeded: true,
          chanceBp: 9000,
          enraged: false,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const gameoverLine =
      projectRunStateToViewModel(gameoverState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(gameoverLine).not.toContain('余孽尚余');
    assertCleanPlayerCopy(gameoverLine, 'F5 gameover precedence');
  });

  it('4. Real step() end-to-end on Floor 5 f5_abyss_fume: both slaying and pacting boss while escort survives emit 破晓告捷 (never 解封石阶)', () => {
    const startState = findFloor5AbyssFumeBattle();
    expect(startState.floor).toBe(5);
    expect(startState.maxFloors).toBe(5);
    expect(startState.battle?.bossState?.archetypeId).toBe('f5_abyss_fume');

    const origBoss = startState.battle!.enemies[0]!;
    const origEscort =
      startState.battle!.enemies[1] ??
      makeCreature('corrode_moss', 'f5_fume_escort', 'back', { hp: 60, maxHp: 60, shield: 16 });
    const lead = makeCreature('corrode_moss', startState.party.members[0]!.uid, 'front', {
      hp: 140,
      maxHp: 140,
      atk: 34,
      def: 18,
      spd: 28,
      charge: 2,
      skillIds: ['uni_stone_step'],
    });

    // Part A: Real step() slaying Phase-3 f5_abyss_fume while shielded escort survives
    const stagedKillState: RunState = {
      ...startState,
      party: {
        ...startState.party,
        activeIndex: 0,
        members: [lead, ...startState.party.members.slice(1)],
      },
      battle: {
        ...startState.battle!,
        turn: 8,
        enemyIntents: [],
        enemies: [
          { ...origBoss, hp: 4, shield: 0, def: 6, spd: 4 },
          { ...origEscort, hp: 90, maxHp: 90, shield: 18, spd: 3 },
        ],
        bossState: {
          ...startState.battle!.bossState!,
          phase: 3,
          charge: null,
          turnsSinceCharge: 0,
        },
      },
    };
    const afterKill = step(
      stagedKillState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterKill.phase).toBe('battle');
    expect(afterKill.battle!.enemies[0]!.hp).toBe(0);
    expect(afterKill.battle!.enemies[1]!.hp).toBeGreaterThan(0);
    expect(
      afterKill.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'enemy' && ev.uid === origBoss.uid,
      ),
    ).toBe(true);
    expect(afterKill.lastEvents.some((ev) => ev.type === 'boss_defeated')).toBe(false);
    expect(
      afterKill.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === origEscort.uid,
      ),
    ).toBe(true);

    const killVm = projectRunStateToViewModel(afterKill, { content: CONTENT_PACK });
    const killLine = killVm.latestEventLine ?? '';
    expect(killLine).toContain('镇守「双瘴渊主 · 瘴蚀兽」主身伏诛！');
    expect(killLine).toContain('余孽尚余 1 只');
    expect(killLine).toContain('清空或结契即可破晓告捷·护卫护盾碎裂');
    expect(killLine).not.toContain('解封石阶');
    expect(measureCjkEm(killLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(killLine, 'Real step() F5 abyss_fume slain');

    // Part B: Real step() pacting Phase-3 f5_abyss_fume while shielded escort survives
    const stagedPactState: RunState = {
      ...stagedKillState,
      floorHostility: 0,
      battle: {
        ...stagedKillState.battle!,
        pactTargetUid: origBoss.uid,
        enemyShieldBroken: true,
        brokenEnemyUids: [origBoss.uid],
        enemyAdvantageHits: 3,
        enemyAdvantageHitsByUid: { [origBoss.uid]: 3 },
        enemies: [
          {
            ...origBoss,
            hp: 40,
            shield: 0,
            weakness: 5,
            hostility: 0,
            spd: 4,
          },
          { ...origEscort, hp: 90, maxHp: 90, shield: 18, spd: 3 },
        ],
        pactFactors: {
          weakness: 5,
          sameClanCount: 2,
          hostility: 0,
          bondCondition: { kind: 'min_weakness', value: 2 },
          chanceBp: 9500,
          conditionMet: true,
          breakdown: {
            baseBp: 4000,
            weaknessBp: 4000,
            sameClanBp: 1600,
            hostilityPenaltyBp: 0,
          },
        },
      },
    };

    // Find deterministic rngState where the pact roll succeeds
    let afterPact: RunState | null = null;
    for (let rngSeed = 1; rngSeed <= 50; rngSeed += 1) {
      const candidate = step(
        { ...stagedPactState, rngState: createRngState(rngSeed) },
        { type: 'attempt_pact', targetIndex: 0 },
        CONTENT_PACK,
      );
      if (
        candidate.phase === 'battle' &&
        candidate.battle?.bossState?.bossPacted === true &&
        candidate.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded === true)
      ) {
        afterPact = candidate;
        break;
      }
    }
    expect(afterPact, 'Expected deterministic real step() boss pact to succeed').not.toBeNull();
    expect(afterPact!.battle!.enemies[0]!.hp).toBe(0);
    expect(afterPact!.battle!.enemies[1]!.hp).toBeGreaterThan(0);
    expect(afterPact!.lastEvents.some((ev) => ev.type === 'unit_fainted')).toBe(false);
    expect(afterPact!.lastEvents.some((ev) => ev.type === 'boss_defeated')).toBe(false);
    expect(
      afterPact!.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === origEscort.uid,
      ),
    ).toBe(true);

    const pactVm = projectRunStateToViewModel(afterPact!, { content: CONTENT_PACK });
    const pactLine = pactVm.latestEventLine ?? '';
    expect(pactLine).toContain('镇守「双瘴渊主 · 瘴蚀兽」结契成功！');
    expect(pactLine).toContain('余孽尚余 1 只');
    expect(pactLine).toContain('清空或结契即可破晓告捷·护卫护盾碎裂');
    expect(pactLine).not.toContain('解封石阶');
    expect(measureCjkEm(pactLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(pactLine, 'Real step() F5 abyss_fume pacted');
  });

  it('5. Static redline check on src/ui/liveAdapter.ts', () => {
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
  });
});
