import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type CreatureInstance,
  type EnemyIntent,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

// Construct redline patterns dynamically so this test file stays 100% free of forbidden literals.
const FORBIDDEN_ANY_RE = new RegExp(':\\s*an' + 'y\\b|\\bas\\s+an' + 'y\\b|<an' + 'y>');
const FORBIDDEN_SUPPRESS_RE = new RegExp(
  '@ts-' + 'ignore|@ts-expect-' + 'error|eslint-' + 'disable',
);
const FORBIDDEN_IP_PREFIX_RE = new RegExp('\\bpo' + 'ke', 'i');
const FORBIDDEN_ENG_STAT_RE = new RegExp(
  '\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b',
);
const FORBIDDEN_HEX_RE = new RegExp('#FFF' + 'FFF|#000' + '000', 'i');
const FORBIDDEN_DROP_BLOOD = '\u6389\u8840';
const FORBIDDEN_STAR = '\u2605';
const FORBIDDEN_SLANG_RE = new RegExp(
  '(?:\u666e\u653b|' +
    FORBIDDEN_DROP_BLOOD +
    '|\u96c6\u706b|\u9762\u677f|\u6784\u7b51|\u7834\u9632|\u5927\u62db|\u771f\u4f24|\u5403\u6ee1|\u9057\u7269\u6c60|\u8840\u7ebf)',
);

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(FORBIDDEN_SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(FORBIDDEN_ENG_STAT_RE);
  expect(text, `${label}: star symbol`).not.toContain(FORBIDDEN_STAR);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity`).not.toContain('Infinity');
}

function walkIntoFirstBattle(
  seed = 16780,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'seal_inscribe' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 80 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{
      x: number;
      y: number;
      firstDir: 'up' | 'down' | 'left' | 'right' | null;
    }> = [{ x: playerPos.x, y: playerPos.y, firstDir: null }];
    let chosenDir: 'up' | 'down' | 'left' | 'right' | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of dirs) {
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
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function makePassiveShieldOnlyEnemy(
  template: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return {
    ...template,
    uid: 'foe_r163_dummy',
    speciesId: 'seal_stele',
    clan: 'seal',
    element: 'earth',
    row: 'front',
    hp: 200,
    maxHp: 200,
    shield: 0,
    atk: 6,
    def: 8,
    spd: 5,
    charge: 0,
    weakness: 0,
    statuses: [],
    skillIds: ['seal_bulwark'],
    ...overrides,
  };
}

function makeCustomBattleState(
  base: RunState,
  opts: {
    readonly activeIndex?: number;
    readonly partyOverrides?: ReadonlyArray<Partial<CreatureInstance> | undefined>;
    readonly enemies: readonly CreatureInstance[];
    readonly enemyIntents?: readonly EnemyIntent[];
  },
): RunState {
  const activeIndex = opts.activeIndex ?? base.party.activeIndex;
  const members = base.party.members.map((m, idx) => {
    const ov = opts.partyOverrides?.[idx];
    return ov ? { ...m, ...ov } : m;
  });
  const enemyIntents: readonly EnemyIntent[] =
    opts.enemyIntents ??
    opts.enemies.map((e) => ({
      actorUid: e.uid,
      skillId: 'seal_bulwark',
      targetSide: 'enemy' as const,
      targetRow: e.row,
      estimatedDamage: 0,
    }));
  return {
    ...base,
    relics: [],
    party: {
      ...base.party,
      activeIndex,
      members,
    },
    battle: {
      ...base.battle!,
      enemies: opts.enemies,
      enemyIntents,
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

function runPureTurnEndStep(state: RunState): RunState {
  // Active ally uses fallback basic_strike (skillIds: []) against a 200-health passive enemy
  // casting seal_bulwark (0 player damage), so all player health/shield changes come purely from turn-end ticks.
  return step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
}

describe('[R163-Play-2] Shield-absorbed turn-end warning badge clarity (末·盾抵N vs 末-N vs 末·致死!)', () => {
  it('reproduces 16780 live playtest case: back-row 铭印兽 (51/87 +6 shield, 2 corrode = 5 dmg) emits 末·盾抵5 aligned 100% with tooltip and step()', () => {
    const base = walkIntoFirstBattle(16780, [
      { speciesId: 'echo_eave' },
      { speciesId: 'seal_inscribe' },
      { speciesId: 'ember_candle' },
    ]);
    const foe = makePassiveShieldOnlyEnemy(base.battle!.enemies[0]!);
    const state = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, atk: 4, spd: 15, skillIds: [], statuses: [] },
        {
          row: 'back',
          hp: 51,
          maxHp: 87,
          shield: 6,
          statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        },
        { hp: 80, maxHp: 80, shield: 0, statuses: [] },
      ],
      enemies: [foe],
    });

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const benchInscribe = vm.party[1]!;
    expect(benchInscribe.name).toBe('铭印兽');

    const warn = benchInscribe.eotWarning;
    expect(warn).toBeDefined();
    expect(warn?.corrodeDamage).toBe(5);
    expect(warn?.echoDamage).toBe(0);
    expect(warn?.totalDamage).toBe(5);
    expect(warn?.netHpDamage).toBe(0);
    expect(warn?.lethalRisk).toBe(false);
    expect(warn?.badgeLabel).toBe('末·盾抵5');
    expect(warn?.tooltip).toBe('回合末侵蚀余毒预计受创 5（2 层） · 护盾抵消 5，净损 0 气血');
    assertCleanPlayerCopy(warn!.badgeLabel, 'playtest-16780-badge');
    assertCleanPlayerCopy(warn!.tooltip, 'playtest-16780-tooltip');

    const after = runPureTurnEndStep(state);
    const memberAfter = after.party.members[1]!;
    expect(memberAfter.hp).toBe(51);
    expect(memberAfter.shield).toBe(1);
    expect(51 - memberAfter.hp).toBe(warn?.netHpDamage);
    expect(6 - memberAfter.shield).toBe(warn?.totalDamage);
  });

  it('emits 末·盾抵N across full shield absorption cases: corrode-only, pending_echo-only, combined corrode+pending_echo, and 1-health survival with exact step() parity', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly isActiveTarget: boolean;
      readonly hp: number;
      readonly shield: number;
      readonly corrodeStacks: number;
      readonly enemyPendingEcho: number;
      readonly expectedCorrode: number;
      readonly expectedEcho: number;
      readonly expectedTotal: number;
    }> = [
      {
        label: 'corrode-only exact shield match on active',
        isActiveTarget: true,
        hp: 40,
        shield: 5,
        corrodeStacks: 2,
        enemyPendingEcho: 0,
        expectedCorrode: 5,
        expectedEcho: 0,
        expectedTotal: 5,
      },
      {
        label: 'corrode-only surplus shield on bench',
        isActiveTarget: false,
        hp: 30,
        shield: 12,
        corrodeStacks: 4,
        enemyPendingEcho: 0,
        expectedCorrode: 9,
        expectedEcho: 0,
        expectedTotal: 9,
      },
      {
        label: 'pending_echo-only exact shield match on active',
        isActiveTarget: true,
        hp: 40,
        shield: 6,
        corrodeStacks: 0,
        enemyPendingEcho: 6,
        expectedCorrode: 0,
        expectedEcho: 6,
        expectedTotal: 6,
      },
      {
        label: 'pending_echo-only surplus shield on active',
        isActiveTarget: true,
        hp: 25,
        shield: 15,
        corrodeStacks: 0,
        enemyPendingEcho: 10,
        expectedCorrode: 0,
        expectedEcho: 10,
        expectedTotal: 10,
      },
      {
        label: 'combined corrode + pending_echo exact shield match',
        isActiveTarget: true,
        hp: 35,
        shield: 15,
        corrodeStacks: 4,
        enemyPendingEcho: 6,
        expectedCorrode: 9,
        expectedEcho: 6,
        expectedTotal: 15,
      },
      {
        label: 'combined corrode + pending_echo surplus shield',
        isActiveTarget: true,
        hp: 35,
        shield: 22,
        corrodeStacks: 3,
        enemyPendingEcho: 8,
        expectedCorrode: 7,
        expectedEcho: 8,
        expectedTotal: 15,
      },
      {
        label: '1-health + full shield (corrode only) is non-lethal 末·盾抵9',
        isActiveTarget: true,
        hp: 1,
        shield: 9,
        corrodeStacks: 4,
        enemyPendingEcho: 0,
        expectedCorrode: 9,
        expectedEcho: 0,
        expectedTotal: 9,
      },
      {
        label: '1-health + full shield (pending_echo only) is non-lethal 末·盾抵8',
        isActiveTarget: true,
        hp: 1,
        shield: 10,
        corrodeStacks: 0,
        enemyPendingEcho: 8,
        expectedCorrode: 0,
        expectedEcho: 8,
        expectedTotal: 8,
      },
      {
        label: '1-health + full shield (combined corrode + pending_echo) is non-lethal 末·盾抵15',
        isActiveTarget: true,
        hp: 1,
        shield: 15,
        corrodeStacks: 4,
        enemyPendingEcho: 6,
        expectedCorrode: 9,
        expectedEcho: 6,
        expectedTotal: 15,
      },
    ];

    for (const tc of cases) {
      const foe = makePassiveShieldOnlyEnemy(foeTemplate, {
        uid: `foe_${tc.expectedTotal}_${tc.enemyPendingEcho}`,
        statuses:
          tc.enemyPendingEcho > 0
            ? [{ id: 'pending_echo', stacks: tc.enemyPendingEcho, duration: 1 }]
            : [],
      });
      const targetStatuses =
        tc.corrodeStacks > 0
          ? [{ id: 'corrode' as const, stacks: tc.corrodeStacks, duration: 3 }]
          : [];
      const targetIndex = tc.isActiveTarget ? 0 : 1;
      const partyOverrides: Array<Partial<CreatureInstance> | undefined> = [
        { hp: 80, maxHp: 80, shield: 0, atk: 4, spd: 15, skillIds: [], statuses: [] },
        { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        { hp: 80, maxHp: 80, shield: 0, statuses: [] },
      ];
      partyOverrides[targetIndex] = {
        ...partyOverrides[targetIndex],
        hp: tc.hp,
        maxHp: Math.max(80, tc.hp),
        shield: tc.shield,
        statuses: targetStatuses,
      };

      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides,
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const warn = vm.party[targetIndex]?.eotWarning;
      expect(warn, tc.label).toBeDefined();
      expect(warn?.corrodeDamage, tc.label).toBe(tc.expectedCorrode);
      expect(warn?.echoDamage, tc.label).toBe(tc.expectedEcho);
      expect(warn?.totalDamage, tc.label).toBe(tc.expectedTotal);
      expect(warn?.netHpDamage, tc.label).toBe(0);
      expect(warn?.lethalRisk, tc.label).toBe(false);
      expect(warn?.badgeLabel, tc.label).toBe(`末·盾抵${tc.expectedTotal}`);
      expect(warn?.tooltip, tc.label).toContain(`护盾抵消 ${tc.expectedTotal}，净损 0 气血`);
      expect(warn?.tooltip, tc.label).not.toContain('致死');
      assertCleanPlayerCopy(warn!.badgeLabel, `${tc.label}:badge`);
      assertCleanPlayerCopy(warn!.tooltip, `${tc.label}:tooltip`);

      if (tc.isActiveTarget && tc.enemyPendingEcho > 0) {
        // Bench ally without corrode must not receive enemy pending_echo warning
        expect(vm.party[1]?.eotWarning, `${tc.label}:bench-no-echo`).toBeUndefined();
      }

      const after = runPureTurnEndStep(state);
      const afterUnit = after.party.members[targetIndex]!;
      expect(tc.hp - afterUnit.hp, `${tc.label}:step-hp-loss`).toBe(0);
      expect(tc.shield - afterUnit.shield, `${tc.label}:step-shield-loss`).toBe(tc.expectedTotal);
      expect(afterUnit.hp, `${tc.label}:step-survives`).toBe(tc.hp);
    }
  });

  it('keeps 末-N for partial shield absorption and unshielded non-lethal damage with exact netHpDamage & step() parity', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly hp: number;
      readonly shield: number;
      readonly corrodeStacks: number;
      readonly enemyPendingEcho: number;
      readonly expectedTotal: number;
      readonly expectedAbsorbed: number;
      readonly expectedNetHp: number;
    }> = [
      {
        label: 'partial shield 1 short of full absorption (corrode 5 vs shield 4)',
        hp: 20,
        shield: 4,
        corrodeStacks: 2,
        enemyPendingEcho: 0,
        expectedTotal: 5,
        expectedAbsorbed: 4,
        expectedNetHp: 1,
      },
      {
        label: 'partial shield on combined corrode 9 + echo 6 = 15 with shield 5 (net 10 vs hp 11)',
        hp: 11,
        shield: 5,
        corrodeStacks: 4,
        enemyPendingEcho: 6,
        expectedTotal: 15,
        expectedAbsorbed: 5,
        expectedNetHp: 10,
      },
      {
        label: 'partial shield on pending_echo only (echo 8, shield 3 -> net 5)',
        hp: 20,
        shield: 3,
        corrodeStacks: 0,
        enemyPendingEcho: 8,
        expectedTotal: 8,
        expectedAbsorbed: 3,
        expectedNetHp: 5,
      },
      {
        label: 'unshielded corrode non-lethal (5 dmg, shield 0 -> net 5)',
        hp: 30,
        shield: 0,
        corrodeStacks: 2,
        enemyPendingEcho: 0,
        expectedTotal: 5,
        expectedAbsorbed: 0,
        expectedNetHp: 5,
      },
    ];

    for (const tc of cases) {
      const foe = makePassiveShieldOnlyEnemy(foeTemplate, {
        statuses:
          tc.enemyPendingEcho > 0
            ? [{ id: 'pending_echo', stacks: tc.enemyPendingEcho, duration: 1 }]
            : [],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: tc.hp,
            maxHp: 80,
            shield: tc.shield,
            atk: 4,
            spd: 15,
            skillIds: [],
            statuses:
              tc.corrodeStacks > 0
                ? [{ id: 'corrode', stacks: tc.corrodeStacks, duration: 3 }]
                : [],
          },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        ],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const warn = vm.party[0]?.eotWarning;
      expect(warn, tc.label).toBeDefined();
      expect(warn?.totalDamage, tc.label).toBe(tc.expectedTotal);
      expect(warn?.netHpDamage, tc.label).toBe(tc.expectedNetHp);
      expect(warn?.lethalRisk, tc.label).toBe(false);
      expect(warn?.badgeLabel, tc.label).toBe(`末-${tc.expectedTotal}`);
      if (tc.expectedAbsorbed > 0) {
        expect(warn?.tooltip, tc.label).toContain(
          `护盾抵消 ${tc.expectedAbsorbed}，净损 ${tc.expectedNetHp} 气血`,
        );
      } else {
        expect(warn?.tooltip, tc.label).toContain(`净损 ${tc.expectedNetHp} 气血`);
        expect(warn?.tooltip, tc.label).not.toContain('护盾抵消');
      }
      assertCleanPlayerCopy(warn!.badgeLabel, `${tc.label}:badge`);
      assertCleanPlayerCopy(warn!.tooltip, `${tc.label}:tooltip`);

      const after = runPureTurnEndStep(state);
      const afterUnit = after.party.members[0]!;
      expect(tc.shield - afterUnit.shield, `${tc.label}:step-shield-loss`).toBe(tc.expectedAbsorbed);
      expect(tc.hp - afterUnit.hp, `${tc.label}:step-hp-loss`).toBe(tc.expectedNetHp);
      expect(afterUnit.hp, `${tc.label}:step-survives`).toBeGreaterThan(0);
    }
  });

  it('keeps 末·致死! and lethalRisk === true whenever hp <= netHpDamage across unshielded, partial-shield, and combined lethal cases with step() parity', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    const lethalCases: ReadonlyArray<{
      readonly label: string;
      readonly hp: number;
      readonly shield: number;
      readonly corrodeStacks: number;
      readonly enemyPendingEcho: number;
      readonly expectedTotal: number;
      readonly expectedNetHp: number;
    }> = [
      {
        label: '1-health with shield 1 short (corrode 5 vs shield 4 -> net 1 >= hp 1)',
        hp: 1,
        shield: 4,
        corrodeStacks: 2,
        enemyPendingEcho: 0,
        expectedTotal: 5,
        expectedNetHp: 1,
      },
      {
        label: 'exact unshielded lethal (corrode 9, hp 9, shield 0)',
        hp: 9,
        shield: 0,
        corrodeStacks: 4,
        enemyPendingEcho: 0,
        expectedTotal: 9,
        expectedNetHp: 9,
      },
      {
        label: 'partial shield lethal (corrode 11, shield 4 -> net 7 === hp 7)',
        hp: 7,
        shield: 4,
        corrodeStacks: 5,
        enemyPendingEcho: 0,
        expectedTotal: 11,
        expectedNetHp: 7,
      },
      {
        label: 'combined corrode + pending_echo lethal with partial shield (9 + 6 - 5 = 10 >= hp 10)',
        hp: 10,
        shield: 5,
        corrodeStacks: 4,
        enemyPendingEcho: 6,
        expectedTotal: 15,
        expectedNetHp: 10,
      },
      {
        label: 'pending_echo-only lethal with partial shield (echo 10, shield 4 -> net 6 > hp 5)',
        hp: 5,
        shield: 4,
        corrodeStacks: 0,
        enemyPendingEcho: 10,
        expectedTotal: 10,
        expectedNetHp: 6,
      },
    ];

    for (const tc of lethalCases) {
      const foe = makePassiveShieldOnlyEnemy(foeTemplate, {
        statuses:
          tc.enemyPendingEcho > 0
            ? [{ id: 'pending_echo', stacks: tc.enemyPendingEcho, duration: 1 }]
            : [],
      });
      const state = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: tc.hp,
            maxHp: 80,
            shield: tc.shield,
            atk: 4,
            spd: 15,
            skillIds: [],
            statuses:
              tc.corrodeStacks > 0
                ? [{ id: 'corrode', stacks: tc.corrodeStacks, duration: 3 }]
                : [],
          },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        ],
        enemies: [foe],
      });

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const warn = vm.party[0]?.eotWarning;
      expect(warn, tc.label).toBeDefined();
      expect(warn?.totalDamage, tc.label).toBe(tc.expectedTotal);
      expect(warn?.netHpDamage, tc.label).toBe(tc.expectedNetHp);
      expect(warn?.lethalRisk, tc.label).toBe(true);
      expect(warn?.badgeLabel, tc.label).toBe('末·致死!');
      expect(warn?.tooltip, tc.label).toContain('致死风险');
      assertCleanPlayerCopy(warn!.badgeLabel, `${tc.label}:badge`);
      assertCleanPlayerCopy(warn!.tooltip, `${tc.label}:tooltip`);

      const after = runPureTurnEndStep(state);
      const afterUnit = after.party.members[0]!;
      expect(afterUnit.hp, `${tc.label}:step-faints`).toBe(0);
      expect(afterUnit.shield, `${tc.label}:step-shield-depleted`).toBe(0);
    }
  });

  it('handles defensive-relic echo scaling into full-shield 末·盾抵N and fails closed on malformed shield values', () => {
    const base = walkIntoFirstBattle(16780);
    const foeTemplate = base.battle!.enemies[0]!;

    // (a) Defensive relic lowers enemy pending_echo into exact full-shield range -> 末·盾抵N with exact step() parity
    const defRelic = CONTENT_PACK.relics.find((r) => {
      const trigs = r.downside ? [...r.effects, r.downside] : r.effects;
      return trigs.some(
        (t) => t.hook === 'on_damaged' && t.op.op === 'reduce_damage_taken_bp' && t.op.value > 0,
      );
    });
    expect(defRelic).toBeDefined();
    if (defRelic !== undefined) {
      const foeEcho = makePassiveShieldOnlyEnemy(foeTemplate, {
        uid: 'foe_relic_echo',
        statuses: [{ id: 'pending_echo', stacks: 20, duration: 1 }],
      });
      // First measure effective echo damage under this defensive relic at shield=0 via step()
      const probeState: RunState = {
        ...makeCustomBattleState(base, {
          activeIndex: 0,
          partyOverrides: [
            { hp: 70, maxHp: 80, shield: 0, atk: 4, spd: 15, skillIds: [], statuses: [] },
            { hp: 80, maxHp: 80, shield: 0, statuses: [] },
            { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          ],
          enemies: [foeEcho],
        }),
        relics: [{ id: defRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
      };
      const probeAfter = runPureTurnEndStep(probeState);
      const effectiveEcho = 70 - probeAfter.party.members[0]!.hp;
      expect(effectiveEcho).toBeGreaterThan(0);
      expect(effectiveEcho).toBeLessThan(20);

      // Give active ally shield === effectiveEcho (< raw 20): relic reduction lets shield absorb 100%!
      const shieldedRelicState: RunState = {
        ...probeState,
        party: {
          ...probeState.party,
          members: probeState.party.members.map((m, idx) =>
            idx === 0 ? { ...m, shield: effectiveEcho } : m,
          ),
        },
      };
      const vmRelic = projectRunStateToViewModel(shieldedRelicState, { content: CONTENT_PACK });
      const warnRelic = vmRelic.party[0]?.eotWarning;
      expect(warnRelic).toBeDefined();
      expect(warnRelic?.echoDamage).toBe(effectiveEcho);
      expect(warnRelic?.totalDamage).toBe(effectiveEcho);
      expect(warnRelic?.netHpDamage).toBe(0);
      expect(warnRelic?.lethalRisk).toBe(false);
      expect(warnRelic?.badgeLabel).toBe(`末·盾抵${effectiveEcho}`);
      expect(warnRelic?.tooltip).toContain(`护盾抵消 ${effectiveEcho}，净损 0 气血`);
      assertCleanPlayerCopy(warnRelic!.badgeLabel, 'relic-full-shield-badge');
      assertCleanPlayerCopy(warnRelic!.tooltip, 'relic-full-shield-tooltip');

      const afterShielded = runPureTurnEndStep(shieldedRelicState);
      expect(afterShielded.party.members[0]!.hp).toBe(70);
      expect(afterShielded.party.members[0]!.shield).toBe(0);
    }

    // (b) Malformed/negative/non-finite/fractional shields never falsely claim 末·盾抵N
    const foe = makePassiveShieldOnlyEnemy(foeTemplate);
    for (const badShield of [-10, Number.NaN, Number.POSITIVE_INFINITY, 4.9]) {
      const badState = makeCustomBattleState(base, {
        activeIndex: 0,
        partyOverrides: [
          {
            hp: 30,
            maxHp: 80,
            shield: badShield,
            atk: 4,
            spd: 15,
            skillIds: [],
            statuses: [{ id: 'corrode', stacks: 2, duration: 2 }], // 5 dmg
          },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
          { hp: 80, maxHp: 80, shield: 0, statuses: [] },
        ],
        enemies: [foe],
      });
      const vmBad = projectRunStateToViewModel(badState, { content: CONTENT_PACK });
      const warnBad = vmBad.party[0]?.eotWarning;
      expect(warnBad).toBeDefined();
      expect(warnBad?.totalDamage).toBe(5);
      expect(warnBad?.netHpDamage).toBeGreaterThan(0);
      expect(warnBad?.badgeLabel).toBe('末-5');
    }
  });

  it('enforces static redlines and sim-index import boundary on src/ui/liveAdapter.ts and this test file', () => {
    const adapterPath = path.join(WORKTREE_ROOT, 'src', 'ui', 'liveAdapter.ts');
    const adapterSrc = fs.readFileSync(adapterPath, 'utf8');
    const testPath = path.join(
      WORKTREE_ROOT,
      'tests',
      'r163-play-2-eot-shield-badge-clarity.test.ts',
    );
    const testSrc = fs.readFileSync(testPath, 'utf8');

    for (const [label, src] of [
      ['src/ui/liveAdapter.ts', adapterSrc],
      ['tests/r163-play-2-eot-shield-badge-clarity.test.ts', testSrc],
    ] as const) {
      expect(src, `${label}: no any`).not.toMatch(FORBIDDEN_ANY_RE);
      expect(src, `${label}: no ts/eslint suppression`).not.toMatch(FORBIDDEN_SUPPRESS_RE);
      expect(src, `${label}: no forbidden prefix`).not.toMatch(FORBIDDEN_IP_PREFIX_RE);
      expect(src, `${label}: no forbidden drop-blood`).not.toContain(FORBIDDEN_DROP_BLOOD);
      expect(src, `${label}: no star symbol`).not.toContain(FORBIDDEN_STAR);
      expect(src, `${label}: no pure black/white hex`).not.toMatch(FORBIDDEN_HEX_RE);
      expect(findForbiddenTerm(src), `${label}: findForbiddenTerm`).toBeNull();
    }

    expect(adapterSrc, 'liveAdapter.ts: no uppercase English stat abbrev').not.toMatch(
      FORBIDDEN_ENG_STAT_RE,
    );
    expect(testSrc, 'test file: no uppercase English stat abbrev').not.toMatch(
      FORBIDDEN_ENG_STAT_RE,
    );

    const adapterSimImports = adapterSrc.match(/from\s+['"]\.\.\/sim\/[^'"]+['"]/g) ?? [];
    expect(adapterSimImports.length).toBeGreaterThan(0);
    for (const imp of adapterSimImports) {
      expect(imp).toBe("from '../sim/index'");
    }

    const testSimImports = testSrc.match(/from\s+['"]\.\.\/src\/sim\/[^'"]+['"]/g) ?? [];
    expect(testSimImports.length).toBeGreaterThan(0);
    for (const imp of testSimImports) {
      expect(imp).toBe("from '../src/sim/index'");
    }
  });
});
