import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getBossPresentationMeta } from '../src/render/bossStage';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossSimEvent,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(text.length, `${label}: non-empty whisper`).toBeGreaterThan(0);
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked [object Object]`).not.toContain('[object Object]');
  expect(text, `${label}: forbidden star`).not.toContain('★');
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
  seed = 14201,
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
  for (let steps = 0; steps < 60; steps += 1) {
    const d = state.dungeon;
    const enc = d.encounters.find((e) => !e.resolved);
    if (!enc) throw new Error('Expected at least one unresolved encounter');
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: d.playerPos.x, y: d.playerPos.y, firstDir: null },
    ];
    const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
    let nextDir: Direction | null = null;
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
        nextDir = cur.firstDir;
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
          queue.push({ x: nx, y: ny, firstDir: cur.firstDir ?? entry.dir });
        }
      }
    }
    if (!nextDir) break;
    const next = step(state, { type: 'move', dir: nextDir }, CONTENT_PACK);
    if (next.phase === 'battle') return next;
    state = next;
  }
  throw new Error('Failed to enter battle');
}

interface BossWhisperCase {
  readonly archetypeId: BossArchetypeId;
  readonly floor: 3 | 5;
  readonly maxPhases: 2 | 3;
  readonly phaseThresholdsBp: readonly number[];
  readonly encounterId: string;
  readonly speciesId: string;
  readonly escortSpeciesId: string;
  readonly shortTitle: string;
  readonly speciesName: string;
  readonly expectedUnifiedTitle: string;
}

const FLOOR_3_BOSSES: readonly BossWhisperCase[] = [
  {
    archetypeId: 'f3_abyss',
    floor: 3,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    encounterId: 'enc_f3_boss_abyss',
    speciesId: 'corrode_abyss',
    escortSpeciesId: 'corrode_silt',
    shortTitle: '渊蚀守坛',
    speciesName: '渊蚀兽',
    expectedUnifiedTitle: '渊蚀守坛 · 渊蚀兽',
  },
  {
    archetypeId: 'f3_kiln',
    floor: 3,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    encounterId: 'enc_f3_boss_kiln',
    speciesId: 'ember_kiln',
    escortSpeciesId: 'ember_candle',
    shortTitle: '古窑残主',
    speciesName: '窑烬兽',
    expectedUnifiedTitle: '古窑残主 · 窑烬兽',
  },
  {
    archetypeId: 'f3_fume',
    floor: 3,
    maxPhases: 2,
    phaseThresholdsBp: [5000],
    encounterId: 'enc_f3_boss_fume',
    speciesId: 'corrode_fume',
    escortSpeciesId: 'corrode_moss',
    shortTitle: '赤瘴荆坛',
    speciesName: '瘴蚀兽',
    expectedUnifiedTitle: '赤瘴荆坛 · 瘴蚀兽',
  },
];

const FLOOR_5_BOSSES: readonly BossWhisperCase[] = [
  {
    archetypeId: 'f5_warden_brazier',
    floor: 5,
    maxPhases: 3,
    phaseThresholdsBp: [6500, 3000],
    encounterId: 'enc_f5_elite_warden_brazier',
    speciesId: 'ember_brazier',
    escortSpeciesId: 'seal_edict',
    shortTitle: '镇渊古炉 · 炉烬兽',
    speciesName: '炉烬兽',
    expectedUnifiedTitle: '镇渊古炉 · 炉烬兽',
  },
  {
    archetypeId: 'f5_abyss_fume',
    floor: 5,
    maxPhases: 3,
    phaseThresholdsBp: [7000, 4500],
    encounterId: 'enc_f5_elite_abyss_fume',
    speciesId: 'corrode_fume',
    escortSpeciesId: 'corrode_moss',
    shortTitle: '双瘴渊主 · 瘴蚀兽',
    speciesName: '瘴蚀兽',
    expectedUnifiedTitle: '双瘴渊主 · 瘴蚀兽',
  },
];

function buildPartialEscortState(
  base: RunState,
  bossCase: BossWhisperCase,
  outcome: 'slain' | 'pacted',
  opts: { readonly maxFloors: number; readonly escortShieldBroken: boolean },
): RunState {
  const bossUid = `boss_${bossCase.archetypeId}_${outcome}`;
  const escortUid = `escort_${bossCase.archetypeId}_${outcome}`;
  const boss = makeCreature(bossCase.speciesId, bossUid, 'front', {
    hp: 0,
    maxHp: 180,
    shield: 0,
  });
  const escort = makeCreature(bossCase.escortSpeciesId, escortUid, 'front', {
    hp: 45,
    shield: 0,
  });
  const lastEvents: SimEvent[] =
    outcome === 'slain'
      ? [{ type: 'unit_fainted', uid: bossUid, side: 'enemy' }]
      : [
          {
            type: 'pact_attempted',
            speciesId: boss.speciesId,
            targetUid: bossUid,
            chanceBp: 8200,
          },
          {
            type: 'pact_resolved',
            speciesId: boss.speciesId,
            succeeded: true,
            chanceBp: 8200,
            enraged: false,
          },
        ];
  if (opts.escortShieldBroken) {
    lastEvents.push({ type: 'shield_broken', targetUid: escortUid });
  }
  return {
    ...base,
    tick: 120,
    floor: bossCase.floor,
    maxFloors: opts.maxFloors,
    battle: {
      ...base.battle!,
      isBoss: true,
      encounterId: bossCase.encounterId,
      enemies: [boss, escort],
      bossState: {
        archetypeId: bossCase.archetypeId,
        bossUid,
        phase: bossCase.maxPhases,
        maxPhases: bossCase.maxPhases,
        phaseThresholdsBp: bossCase.phaseThresholdsBp,
        turnsSinceCharge: 0,
        summonCount: 1,
        charge: null,
        ...(outcome === 'pacted' ? { bossPacted: true } : {}),
      },
    },
    lastEvents,
  };
}

describe('Wave R142 [R143-Play-1]: 3F/5F Boss Defeat & Pact Whisper Species-Name Unification', () => {
  it('1. All 3 Floor-3 bosses surface unified 「尊称 · 种名」 in boss_defeated whispers (slain + pacted, normal floor 3 + 3-floor climax)', () => {
    const base = createRun(14201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'seal_stele' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    for (const boss of FLOOR_3_BOSSES) {
      for (const outcome of ['slain', 'pacted'] as const) {
        const outcomeText = outcome === 'pacted' ? '结契归降' : '伏诛退散';
        const defeatedEvent: BossSimEvent = {
          type: 'boss_defeated',
          bossUid: `boss_${boss.archetypeId}`,
          archetypeId: boss.archetypeId,
          floor: 3,
          finalPhase: 2,
          outcome,
          partyHealAmount: 24,
          relicRewardGranted: false,
        };

        // Normal Floor 3 (maxFloors: 5)
        const normalVm = projectRunStateToViewModel(
          {
            ...base,
            tick: 120,
            floor: 3,
            maxFloors: 5,
            phase: 'explore',
            battle: null,
            lastEvents: [defeatedEvent],
          },
          { content: CONTENT_PACK },
        );
        const normalLine = normalVm.latestEventLine ?? '';
        expect(normalLine, `${boss.archetypeId} ${outcome} normal`).toContain(
          `第 3 层镇守「${boss.expectedUnifiedTitle}」${outcomeText} · 石阶解封`,
        );
        expect(normalLine, `${boss.archetypeId} ${outcome} normal no bare title`).not.toContain(
          `「${boss.shortTitle}」`,
        );
        expect(measureCjkEm(normalLine), `${boss.archetypeId} ${outcome} normal em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(normalLine, `${boss.archetypeId} ${outcome} normal`);

        // 3-floor climax (floor: 3, maxFloors: 3)
        const climaxBanner = outcome === 'pacted' ? '终夜归契 · 破晓归亭' : '镇守伏诛 · 古庭解封';
        const climaxVm = projectRunStateToViewModel(
          {
            ...base,
            tick: 121,
            floor: 3,
            maxFloors: 3,
            phase: 'victory',
            battle: null,
            lastEvents: [defeatedEvent],
          },
          { content: CONTENT_PACK },
        );
        const climaxLine = climaxVm.latestEventLine ?? '';
        expect(climaxLine, `${boss.archetypeId} ${outcome} climax`).toContain(
          `${climaxBanner}！第 3 层镇守「${boss.expectedUnifiedTitle}」${outcomeText}`,
        );
        expect(climaxLine, `${boss.archetypeId} ${outcome} climax no bare title`).not.toContain(
          `「${boss.shortTitle}」`,
        );
        expect(measureCjkEm(climaxLine), `${boss.archetypeId} ${outcome} climax em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(climaxLine, `${boss.archetypeId} ${outcome} climax`);
      }
    }
  });

  it('2. All 3 Floor-3 bosses surface unified 「尊称 · 种名」 in partial boss slain/pacted whispers while escort survives', () => {
    const base = enterFirstBattle(14202);

    for (const boss of FLOOR_3_BOSSES) {
      for (const outcome of ['slain', 'pacted'] as const) {
        const headline = outcome === 'pacted' ? '结契成功' : '主身伏诛';

        // Normal Floor 3 (maxFloors: 5) with escort shield_broken (worst-case whisper length)
        const normalState = buildPartialEscortState(base, boss, outcome, {
          maxFloors: 5,
          escortShieldBroken: true,
        });
        const normalLine =
          projectRunStateToViewModel(normalState, { content: CONTENT_PACK }).latestEventLine ?? '';
        expect(normalLine, `${boss.archetypeId} partial ${outcome} normal`).toContain(
          `镇守「${boss.expectedUnifiedTitle}」${headline}！余孽尚余 1 只，清空或结契即可解封石阶·护卫护盾碎裂`,
        );
        expect(normalLine, `${boss.archetypeId} partial ${outcome} no bare title`).not.toContain(
          `「${boss.shortTitle}」`,
        );
        expect(measureCjkEm(normalLine), `${boss.archetypeId} partial ${outcome} normal em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(normalLine, `${boss.archetypeId} partial ${outcome} normal`);

        // 3-floor climax (floor: 3, maxFloors: 3) without escort shield_broken
        const climaxState = buildPartialEscortState(base, boss, outcome, {
          maxFloors: 3,
          escortShieldBroken: false,
        });
        const climaxLine =
          projectRunStateToViewModel(climaxState, { content: CONTENT_PACK }).latestEventLine ?? '';
        expect(climaxLine, `${boss.archetypeId} partial ${outcome} climax`).toContain(
          `镇守「${boss.expectedUnifiedTitle}」${headline}！余孽尚余 1 只，清空或结契即可破晓告捷`,
        );
        expect(measureCjkEm(climaxLine), `${boss.archetypeId} partial ${outcome} climax em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(climaxLine, `${boss.archetypeId} partial ${outcome} climax`);
      }
    }
  });

  it('3. Both Floor-5 bosses keep exact 「镇渊古炉 · 炉烬兽」 / 「双瘴渊主 · 瘴蚀兽」 with ZERO double species suffix', () => {
    const base = enterFirstBattle(14203);

    for (const boss of FLOOR_5_BOSSES) {
      const doubleSuffix = `${boss.speciesName} · ${boss.speciesName}`;
      for (const outcome of ['slain', 'pacted'] as const) {
        const outcomeText = outcome === 'pacted' ? '结契归降' : '伏诛退散';
        const climaxBanner = outcome === 'pacted' ? '终夜归契 · 破晓归亭' : '终夜伏诛 · 破晓归亭';
        const defeatedEvent: BossSimEvent = {
          type: 'boss_defeated',
          bossUid: `boss_${boss.archetypeId}`,
          archetypeId: boss.archetypeId,
          floor: 5,
          finalPhase: 3,
          outcome,
          partyHealAmount: 24,
          relicRewardGranted: false,
        };

        // Climax boss_defeated (floor 5 / maxFloors 5)
        const climaxLine =
          projectRunStateToViewModel(
            {
              ...base,
              tick: 150,
              floor: 5,
              maxFloors: 5,
              phase: 'victory',
              battle: null,
              lastEvents: [defeatedEvent],
            },
            { content: CONTENT_PACK },
          ).latestEventLine ?? '';
        expect(climaxLine, `${boss.archetypeId} ${outcome} climax`).toContain(
          `${climaxBanner}！第 5 层镇守「${boss.expectedUnifiedTitle}」${outcomeText}`,
        );
        expect(climaxLine, `${boss.archetypeId} ${outcome} no double species`).not.toContain(doubleSuffix);
        expect(measureCjkEm(climaxLine), `${boss.archetypeId} ${outcome} climax em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(climaxLine, `${boss.archetypeId} ${outcome} climax`);

        // Partial boss slain/pacted with surviving escort
        const headline = outcome === 'pacted' ? '结契成功' : '主身伏诛';
        const partialState = buildPartialEscortState(base, boss, outcome, {
          maxFloors: 5,
          escortShieldBroken: true,
        });
        const partialLine =
          projectRunStateToViewModel(partialState, { content: CONTENT_PACK }).latestEventLine ?? '';
        expect(partialLine, `${boss.archetypeId} partial ${outcome}`).toContain(
          `镇守「${boss.expectedUnifiedTitle}」${headline}！余孽尚余 1 只，清空或结契即可破晓告捷·护卫护盾碎裂`,
        );
        expect(partialLine, `${boss.archetypeId} partial ${outcome} no double species`).not.toContain(
          doubleSuffix,
        );
        expect(measureCjkEm(partialLine), `${boss.archetypeId} partial ${outcome} em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(partialLine, `${boss.archetypeId} partial ${outcome}`);
      }
    }
  });

  it('4. Matches Boss HUD bar unified title rule for all 5 bosses while leaving short-title phase/element-shift whispers untouched', () => {
    for (const boss of [...FLOOR_3_BOSSES, ...FLOOR_5_BOSSES]) {
      const meta = getBossPresentationMeta(boss.archetypeId, boss.maxPhases);
      const t = meta.bossTitle.trim();
      const n = meta.bossName.trim();
      const hudBaseName =
        t.length > 0 && n.length > 0 && t !== n && !t.includes(n) ? `${t} · ${n}` : t || n;
      expect(hudBaseName, `${boss.archetypeId} HUD bar parity`).toBe(boss.expectedUnifiedTitle);
    }

    // Non-regression: boss_element_shifted and boss_phase_changed keep short title
    const base = enterFirstBattle(14204);
    const kiln = makeCreature('ember_kiln', 'foe_kiln', 'front', { hp: 80, maxHp: 160, element: 'fire' });
    const kilnBase: RunState = {
      ...base,
      tick: 55,
      floor: 3,
      battle: {
        ...base.battle!,
        isBoss: true,
        encounterId: 'enc_f3_boss_kiln',
        enemies: [kiln],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: kiln.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const shiftVm = projectRunStateToViewModel(
      {
        ...kilnBase,
        lastEvents: [
          {
            type: 'boss_element_shifted',
            bossUid: kiln.uid,
            fromElement: 'earth',
            toElement: 'fire',
            phase: 2,
          } satisfies BossSimEvent,
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(shiftVm.latestEventLine).toContain('「古窑残主」五行转相：土行 → 火行（现改惧水）！');

    const phaseComboVm = projectRunStateToViewModel(
      {
        ...kilnBase,
        lastEvents: [
          {
            type: 'boss_phase_changed',
            bossUid: kiln.uid,
            archetypeId: 'f3_kiln',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 14,
            spdDelta: 1,
          } satisfies BossSimEvent,
          {
            type: 'boss_element_shifted',
            bossUid: kiln.uid,
            fromElement: 'earth',
            toElement: 'fire',
            phase: 2,
          } satisfies BossSimEvent,
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(phaseComboVm.latestEventLine).toContain(
      '古窑残主转入二阶段「开窑焚火」（护盾 +14 · 速度 +1 · 净异留虚弱），五行转为火行（改惧水）！',
    );
  });

  it('5. Hostile/malformed archetypeId values never throw and never leak NaN or undefined in boss_defeated or partial-escort whispers', () => {
    const base = enterFirstBattle(14205);
    const hostileCases: ReadonlyArray<{ readonly label: string; readonly value: unknown }> = [
      { label: '__proto__', value: '__proto__' },
      { label: 'toString', value: 'toString' },
      { label: 'null', value: null },
      { label: 'Object.create(null)', value: Object.create(null) },
    ];

    for (const tc of hostileCases) {
      const hostileArchetypeId = tc.value as BossArchetypeId;

      // 5A: boss_defeated (slain + pacted)
      for (const outcome of ['slain', 'pacted'] as const) {
        const outcomeText = outcome === 'pacted' ? '结契归降' : '伏诛退散';
        const defeatedState: RunState = {
          ...base,
          tick: 160,
          floor: 3,
          maxFloors: 5,
          phase: 'explore',
          battle: null,
          lastEvents: [
            {
              type: 'boss_defeated',
              bossUid: 'boss_hostile',
              archetypeId: hostileArchetypeId,
              floor: 3,
              finalPhase: 2,
              outcome,
              partyHealAmount: 0,
              relicRewardGranted: false,
            } satisfies BossSimEvent,
          ],
        };
        const vm = projectRunStateToViewModel(defeatedState, { content: CONTENT_PACK });
        const line = vm.latestEventLine ?? '';
        expect(line, `boss_defeated hostile ${tc.label} ${outcome}`).toContain(
          `第 3 层镇守「古庭镇守 · 夜墟镇守」${outcomeText} · 石阶解封`,
        );
        expect(measureCjkEm(line), `boss_defeated hostile ${tc.label} ${outcome} em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(line, `boss_defeated hostile ${tc.label} ${outcome}`);
      }

      // 5B: partial boss slain/pacted with surviving escort
      for (const outcome of ['slain', 'pacted'] as const) {
        const headline = outcome === 'pacted' ? '结契成功' : '主身伏诛';
        const bossUid = `boss_hostile_partial_${tc.label}_${outcome}`;
        const escortUid = `escort_hostile_partial_${tc.label}_${outcome}`;
        const boss = makeCreature('corrode_abyss', bossUid, 'front', { hp: 0, maxHp: 140, shield: 0 });
        const escort = makeCreature('corrode_silt', escortUid, 'front', { hp: 40, shield: 0 });
        const lastEvents: SimEvent[] =
          outcome === 'slain'
            ? [{ type: 'unit_fainted', uid: bossUid, side: 'enemy' }]
            : [
                {
                  type: 'pact_attempted',
                  speciesId: boss.speciesId,
                  targetUid: bossUid,
                  chanceBp: 8000,
                },
                {
                  type: 'pact_resolved',
                  speciesId: boss.speciesId,
                  succeeded: true,
                  chanceBp: 8000,
                  enraged: false,
                },
              ];
        const partialState: RunState = {
          ...base,
          tick: 161,
          floor: 3,
          maxFloors: 5,
          battle: {
            ...base.battle!,
            isBoss: true,
            encounterId: 'enc_f3_boss_abyss',
            enemies: [boss, escort],
            bossState: {
              archetypeId: hostileArchetypeId,
              bossUid,
              phase: 2,
              maxPhases: 2,
              phaseThresholdsBp: [5000],
              turnsSinceCharge: 0,
              summonCount: 1,
              charge: null,
              ...(outcome === 'pacted' ? { bossPacted: true } : {}),
            },
          },
          lastEvents,
        };
        const vm = projectRunStateToViewModel(partialState, { content: CONTENT_PACK });
        const line = vm.latestEventLine ?? '';
        expect(line, `partial hostile ${tc.label} ${outcome}`).toContain(
          `镇守「古庭镇守 · 夜墟镇守」${headline}！余孽尚余 1 只`,
        );
        expect(measureCjkEm(line), `partial hostile ${tc.label} ${outcome} em`).toBeLessThanOrEqual(55);
        assertCleanPlayerCopy(line, `partial hostile ${tc.label} ${outcome}`);
      }
    }
  });

  it('6. Static redline compliance on src/ui/liveAdapter.ts', () => {
    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b/);
    expect(adapterSrc).not.toMatch(/@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(adapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
    expect(adapterSrc).not.toMatch(SLANG_RE);
    expect(adapterSrc).not.toMatch(ENG_STAT_RE);
    expect(adapterSrc).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(adapterSrc).not.toContain('★');
  });
});
