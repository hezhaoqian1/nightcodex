import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getBossArchetypeSpec } from '../src/sim/boss/registry';
import {
  createRun,
  step,
  type BossArchetypeId,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type SkillDef,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE = new RegExp("(" + ["普"+"攻","掉"+"血","集"+"火","面"+"板","构"+"筑","破"+"防","大"+"招","真"+"伤","吃"+"满","遗物"+"池","血"+"线","气血"+"压线","爆发"+"输出","速攻"+"收割"].join("|") + ")");
const ENG_STAT_RE = new RegExp("\\b(?:" + ["H" + "P", "A" + "TK", "D" + "EF", "S" + "PD", "R" + "NG", "D" + "PS", "E" + "OT"].join("|") + ")\\b");
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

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

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
}

function enterFirstBattle(
  seed = 27103,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'seal_stele' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_silt' },
  ],
): RunState {
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('Expected at least one unresolved encounter');
  const dirs = [
    { dir: 'right' as const, dx: 1, dy: 0 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'up' as const, dx: 0, dy: -1 },
  ];
  const q: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let route: Array<'up' | 'down' | 'left' | 'right'> = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      route = cur.path;
      break;
    }
    for (const stepDir of dirs) {
      const nx = cur.x + stepDir.dx;
      const ny = cur.y + stepDir.dy;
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
        q.push({ x: nx, y: ny, path: [...cur.path, stepDir.dir] });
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

function makeBossChargeFromSpec(
  archetypeId: BossArchetypeId,
  phase: 1 | 2 | 3,
  remainingTurns = 1,
): BossChargeState {
  const spec = getBossArchetypeSpec(archetypeId)!;
  const ch = spec.phaseCharges[phase]!;
  return {
    ultimateId: ch.ultimateId,
    element: ch.element,
    targetRow: ch.targetRow,
    basePower: ch.basePower,
    pierceShield: ch.pierceShield,
    remainingTurns,
    totalTurns: ch.chargeTurns,
    interruptKinds: [...ch.interruptKinds],
    ...(ch.interruptMinWeakness !== undefined
      ? { interruptMinWeakness: ch.interruptMinWeakness }
      : {}),
    backlashDamageBp: ch.backlashDamageBp,
    backlashWeakness: ch.backlashWeakness,
    backlashVulnerable: ch.backlashVulnerable,
    ...(ch.applyCorrode !== undefined ? { applyCorrode: ch.applyCorrode } : {}),
    ...(ch.applySeal !== undefined ? { applySeal: ch.applySeal } : {}),
    ...(ch.applyWeakness !== undefined ? { applyWeakness: ch.applyWeakness } : {}),
    ...(ch.applyVulnerable !== undefined ? { applyVulnerable: ch.applyVulnerable } : {}),
    ...(ch.applySelfEmber !== undefined ? { applySelfEmber: ch.applySelfEmber } : {}),
  };
}

describe('Boss R27-1 [P1]: gameover whisper attributes lethal blow instead of non-lethal boss/pact headlines', () => {
  function buildPhaseShiftWipeState(params: {
    readonly playerHp: number;
    readonly playerCorrode?: number;
    readonly includeLethalAdd?: boolean;
  }): RunState {
    const base = enterFirstBattle(25112, [{ speciesId: 'seal_stele' }]);
    const hero = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: params.playerHp,
      maxHp: 120,
      shield: 0,
      atk: 45,
      def: params.includeLethalAdd ? 4 : 30,
      spd: 22,
      charge: 2,
      skillIds: ['basic_strike'],
      statuses:
        params.playerCorrode !== undefined && params.playerCorrode > 0
          ? [{ id: 'corrode', stacks: params.playerCorrode, duration: 0 }]
          : [],
    });

    const bossUid = 'boss_f5_r27_1';
    const addUid = 'add_f5_r27_1';
    // f5_abyss_fume phase 2 threshold is 66% (198/300): starting at 205 vitality so hero's basic_strike
    // pushes boss below 66% -> triggers boss_phase_changed + boss_element_shifted + boss_summoned!
    const boss = makeCreature('corrode_fume', bossUid, 'front', {
      element: 'fire',
      hp: 205,
      maxHp: 300,
      shield: 0,
      atk: params.includeLethalAdd ? 12 : 1,
      def: 6,
      spd: 6,
      skillIds: params.includeLethalAdd ? ['basic_strike'] : ['echo_chorus'],
    });
    const lethalAdd = makeCreature('corrode_moss', addUid, 'back', {
      element: 'wood',
      hp: 80,
      maxHp: 80,
      shield: 0,
      atk: 38,
      def: 8,
      spd: 8,
      skillIds: ['corrode_spore'],
    });

    const p1BossCharge = makeBossChargeFromSpec('f5_abyss_fume', 1, 2);
    const enemies = params.includeLethalAdd ? [boss, lethalAdd] : [boss];
    const enemyIntents = params.includeLethalAdd
      ? [
          {
            actorUid: addUid,
            skillId: 'corrode_spore',
            targetSide: 'player' as const,
            targetRow: 'front' as const,
            estimatedDamage: 24,
          },
          {
            actorUid: bossUid,
            skillId: 'basic_strike',
            targetSide: 'player' as const,
            targetRow: 'front' as const,
            estimatedDamage: 12,
          },
        ]
      : [
          {
            actorUid: bossUid,
            skillId: p1BossCharge.ultimateId,
            targetSide: 'player' as const,
            targetRow: 'back' as const,
            estimatedDamage: 0,
          },
        ];

    return {
      ...base,
      floor: 5,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [hero],
      },
      battle: {
        ...base.battle!,
        turn: 2,
        isBoss: true,
        encounterId: 'enc_f5_boss_r27_1',
        pactTargetUid: bossUid,
        enemies,
        enemyIntents,
        bossState: {
          archetypeId: 'f5_abyss_fume',
          bossUid,
          phase: 1,
          maxPhases: 3,
          phaseThresholdsBp: [6600, 3300],
          turnsSinceCharge: 1,
          charge: params.includeLethalAdd ? null : p1BossCharge,
          summonCount: params.includeLethalAdd ? 0 : 2,
        },
      },
    };
  }

  it('real step() 5F wipe via enemy attack_resolved after boss_phase_changed + boss_element_shifted + boss_summoned attributes lethal skill & damage', () => {
    const start = buildPhaseShiftWipeState({
      playerHp: 8,
      includeLethalAdd: true,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('gameover');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_element_shifted')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_summoned')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    const lethalAttack = [...next.lastEvents]
      .reverse()
      .find(
        (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
          ev.type === 'attack_resolved' &&
          ev.targetUid === start.party.members[0]!.uid &&
          ev.damage > 0,
      );
    expect(lethalAttack).toBeDefined();

    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    const skillName =
      CONTENT_PACK.skills.find((s) => s.id === lethalAttack!.skillId)?.name ?? '基础击';
    expect(line).toContain('全队力竭');
    expect(line).toContain(skillName);
    expect(line).toContain(String(lethalAttack!.damage));
    expect(line).not.toContain('唤出增援');
    expect(line).not.toContain('五行转相');
    expect(line).not.toContain('转入第');
    expect(measureCjkEm(line), `line too wide: ${line}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R27-1 real step phase-shift + lethal attack');
  });

  it('real step() 5F wipe via turn-end corrode status_damage after boss_phase_changed attributes corrode damage', () => {
    const start = buildPhaseShiftWipeState({
      playerHp: 5,
      playerCorrode: 6,
      includeLethalAdd: false,
    });
    const next = step(start, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(next.phase).toBe('gameover');
    expect(next.lastEvents.some((ev) => ev.type === 'boss_phase_changed')).toBe(true);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted')).toBe(false);
    expect(next.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    const lethalDot = [...next.lastEvents]
      .reverse()
      .find(
        (ev): ev is Extract<SimEvent, { readonly type: 'status_damage' }> =>
          ev.type === 'status_damage' &&
          ev.statusId === 'corrode' &&
          ev.targetUid === start.party.members[0]!.uid &&
          ev.damage > 0,
      );
    expect(lethalDot).toBeDefined();

    const vm = projectRunStateToViewModel(next, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    expect(line).toContain('全队力竭');
    expect(line).toContain('蚀毒侵蚀');
    expect(line).toContain(String(lethalDot!.damage));
    expect(line).not.toContain('唤出增援');
    expect(line).not.toContain('五行转相');
    expect(line).not.toContain('转入第');
    expect(measureCjkEm(line), `line too wide: ${line}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R27-1 real step phase-shift + lethal corrode');
  });

  it('real step() wipe via enraged enemy counterattack after failed pact_resolved attributes lethal skill & damage (never stuck on 结契未果)', () => {
    const base = enterFirstBattle(25112, [{ speciesId: 'seal_stele' }]);
    const hero = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: 6,
      maxHp: 120,
      shield: 0,
      atk: 12,
      def: 4,
      spd: 25,
      skillIds: ['basic_strike'],
    });
    // Common species (seal_stele) with low vitality (condition met) and high hostility yields failed pact on deterministic rng
    const foeUid = 'foe_pact_fail_r27_1';
    const foe = makeCreature('seal_stele', foeUid, 'front', {
      element: 'earth',
      hp: 40,
      maxHp: 100,
      shield: 0,
      atk: 60,
      def: 10,
      spd: 10,
      hostility: 95,
      weakness: 0,
      skillIds: ['corrode_spore'],
    });

    let failedPactGameover: RunState | null = null;
    for (let rngAttempt = 1; rngAttempt <= 40; rngAttempt += 1) {
      const candidate: RunState = {
        ...base,
        rngState: [
          (base.rngState[0] + rngAttempt * 7919) >>> 0,
          base.rngState[1],
          base.rngState[2],
          base.rngState[3],
        ] as const,
        relics: [],
        party: { ...base.party, activeIndex: 0, members: [hero] },
        battle: {
          ...base.battle!,
          turn: 1,
          isBoss: false,
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: foeUid,
          enemies: [foe],
          enemyIntents: [
            {
              actorUid: foeUid,
              skillId: 'corrode_spore',
              targetSide: 'player',
              targetRow: 'front',
              estimatedDamage: 28,
            },
          ],
        },
      };
      const stepped = step(candidate, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      if (
        stepped.phase === 'gameover' &&
        stepped.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded === false)
      ) {
        failedPactGameover = stepped;
        break;
      }
    }
    expect(failedPactGameover).not.toBeNull();
    const lethalAttack = [...failedPactGameover!.lastEvents]
      .reverse()
      .find(
        (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
          ev.type === 'attack_resolved' && ev.targetUid === hero.uid && ev.damage > 0,
      );
    expect(lethalAttack).toBeDefined();

    const vm = projectRunStateToViewModel(failedPactGameover!, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    const skillName =
      CONTENT_PACK.skills.find((s) => s.id === lethalAttack!.skillId)?.name ?? '基础击';
    expect(line).toContain('全队力竭');
    expect(line).toContain(skillName);
    expect(line).toContain(String(lethalAttack!.damage));
    expect(line).not.toContain('结契未果');
    expect(measureCjkEm(line), `line too wide: ${line}`).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(line, 'R27-1 real step failed pact + lethal counterattack');
  });

  it('attributes lethal attack/status across every individual shadowing headline (phase/summon/shift/appeared/charge_started/failed pact), respects empty party fallback, and preserves existing contracts', () => {
    const base = enterFirstBattle(25112, [{ speciesId: 'seal_stele' }]);
    const allyUid = base.party.members[0]!.uid;
    const bossUid = 'boss_f5_iso_r27_1';
    const deadParty = {
      ...base.party,
      members: base.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
    };

    const lethalAttackEv: SimEvent = {
      type: 'attack_resolved',
      actorUid: bossUid,
      targetUid: allyUid,
      skillId: 'corrode_spore',
      damage: 33,
      blockedByShield: 0,
      relation: 'neutral',
      isCrit: false,
    };
    const lethalRecoilEv: SimEvent = {
      type: 'status_damage',
      targetUid: allyUid,
      statusId: 'ember_recoil',
      damage: 17,
      blockedByShield: 0,
      remainingHp: 0,
      stacks: 3,
    };
    const lethalCorrodeEv: SimEvent = {
      type: 'status_damage',
      targetUid: allyUid,
      statusId: 'corrode',
      damage: 19,
      blockedByShield: 0,
      remainingHp: 0,
      stacks: 4,
    };

    const attackShadowCases: ReadonlyArray<{
      readonly label: string;
      readonly headline: SimEvent;
      readonly forbidden: string;
    }> = [
      {
        label: 'boss_phase_changed',
        headline: {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
        forbidden: '转入第',
      },
      {
        label: 'boss_summoned',
        headline: {
          type: 'boss_summoned',
          bossUid,
          summonedUid: 'add_iso_1',
          speciesId: 'corrode_moss',
          row: 'back',
          scaleBp: 7200,
        },
        forbidden: '唤出增援',
      },
      {
        label: 'boss_element_shifted',
        headline: {
          type: 'boss_element_shifted',
          bossUid,
          fromElement: 'fire',
          toElement: 'water',
          phase: 2,
        },
        forbidden: '五行转相',
      },
      {
        label: 'boss_appeared',
        headline: {
          type: 'boss_appeared',
          encounterId: 'enc_f5_boss_iso_r27_1',
          speciesId: 'corrode_fume',
          floor: 5,
        },
        forbidden: '镇守现身',
      },
    ];

    const sporeSkillName =
      CONTENT_PACK.skills.find((s) => s.id === 'corrode_spore')?.name ?? '蚀苔吐雾';

    for (const c of attackShadowCases) {
      const st: RunState = {
        ...base,
        tick: 71,
        phase: 'gameover',
        battle: null,
        party: deadParty,
        lastEvents: [
          c.headline,
          lethalAttackEv,
          { type: 'unit_fainted', uid: allyUid, side: 'player' },
          { type: 'phase_changed', from: 'battle', to: 'gameover' },
        ],
      };
      const line = projectRunStateToViewModel(st, { content: CONTENT_PACK }).latestEventLine ?? '';
      expect(line, c.label).toContain('全队力竭');
      expect(line, c.label).toContain(sporeSkillName);
      expect(line, c.label).toContain('33');
      expect(line, c.label).not.toContain(c.forbidden);
      expect(measureCjkEm(line), `${c.label} too wide: ${line}`).toBeLessThanOrEqual(55);
      assertCleanPlayerCopy(line, `R27-1 isolation ${c.label}`);
    }

    // boss_charge_started + lethal ember_recoil status_damage
    const chargeRecoilState: RunState = {
      ...base,
      tick: 72,
      phase: 'gameover',
      battle: null,
      party: deadParty,
      lastEvents: [
        {
          type: 'boss_charge_started',
          bossUid,
          ultimateId: 'abyss_fume_cataclysm',
          element: 'water',
          remainingTurns: 2,
          shieldGained: 30,
          interruptKinds: ['counter_element', 'charge_lock'],
        },
        lethalRecoilEv,
        { type: 'unit_fainted', uid: allyUid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const chargeRecoilLine =
      projectRunStateToViewModel(chargeRecoilState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(chargeRecoilLine).toContain('全队力竭');
    expect(chargeRecoilLine).toContain('残薪燃血反噬');
    expect(chargeRecoilLine).toContain('17');
    expect(chargeRecoilLine).not.toContain('开始蓄力');
    expect(measureCjkEm(chargeRecoilLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(chargeRecoilLine, 'R27-1 boss_charge_started + ember_recoil');

    // failed pact_resolved + lethal corrode status_damage (with empty party.members using unit_fainted UID fallback!)
    const pactCorrodeEmptyPartyState: RunState = {
      ...base,
      tick: 73,
      phase: 'gameover',
      battle: null,
      party: { ...base.party, members: [] },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: 'corrode_moss',
          succeeded: false,
          chanceBp: 2500,
          enraged: true,
        },
        lethalCorrodeEv,
        { type: 'unit_fainted', uid: allyUid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const pactCorrodeLine =
      projectRunStateToViewModel(pactCorrodeEmptyPartyState, { content: CONTENT_PACK })
        .latestEventLine ?? '';
    expect(pactCorrodeLine).toContain('全队力竭');
    expect(pactCorrodeLine).toContain('蚀毒侵蚀');
    expect(pactCorrodeLine).toContain('19');
    expect(pactCorrodeLine).not.toContain('结契未果');
    expect(measureCjkEm(pactCorrodeLine)).toBeLessThanOrEqual(55);
    assertCleanPlayerCopy(pactCorrodeLine, 'R27-1 failed pact + corrode + unit_fainted fallback');

    // Player's own attack on boss must NEVER be blamed when no enemy hit targets partyUidSet
    const playerOwnHitOnlyState: RunState = {
      ...base,
      tick: 74,
      phase: 'gameover',
      battle: null,
      party: deadParty,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: allyUid,
          targetUid: bossUid,
          skillId: 'uni_night_tide',
          damage: 44,
          blockedByShield: 0,
          relation: 'advantage',
          isCrit: false,
        },
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f5_abyss_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 40,
          spdDelta: 2,
        },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const playerOwnLine =
      projectRunStateToViewModel(playerOwnHitOnlyState, { content: CONTENT_PACK })
        .latestEventLine ?? '';
    expect(playerOwnLine).not.toContain('夜泉敛气');
    expect(playerOwnLine).not.toContain('44伤');

    // Existing contract 1: boss_ultimate_unleashed still keeps 首领倾泻绝技「...」
    const ultContractState: RunState = {
      ...base,
      tick: 75,
      phase: 'gameover',
      battle: null,
      party: deadParty,
      lastEvents: [
        {
          type: 'boss_phase_changed',
          bossUid,
          archetypeId: 'f3_fume',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: 58,
          spdDelta: 1,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid,
          ultimateId: 'fume_blight',
          element: 'fire',
          totalDamage: 62,
          targetsHit: 2,
          phase: 2,
          targetRow: 'all',
        },
        lethalAttackEv,
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const ultContractLine =
      projectRunStateToViewModel(ultContractState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(ultContractLine).toContain('首领倾泻绝技「焦瘴覆阵」');
    expect(ultContractLine).toContain('62');

    // Existing contract 2: no shadowing headline preserves standard attack_resolved whisper
    const noShadowState: RunState = {
      ...base,
      tick: 76,
      phase: 'gameover',
      battle: null,
      party: deadParty,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: bossUid,
          targetUid: allyUid,
          skillId: 'basic_strike',
          damage: 30,
          blockedByShield: 3,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'shield_broken', targetUid: allyUid },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const noShadowLine =
      projectRunStateToViewModel(noShadowState, { content: CONTENT_PACK }).latestEventLine ?? '';
    expect(noShadowLine).toContain('基础击');
    expect(noShadowLine).not.toContain('护盾碎裂');
  });
});

describe('Boss R27-3 [P2]: boss ultimate on_break / on_hit passive cascade starts at depth 1 (matching combat.ts:3422 MAX_PASSIVE_DEPTH=2 cutoff)', () => {
  it('boss ult on_break cascade parity (real CONTENT_PACK): 3-hop boss on_break cascade stops at depth 2 in live step() and matches switchForecast 100%', () => {
    const base = enterFirstBattle(25112, [
      { speciesId: 'seal_stele' },
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_silt' },
    ]);

    // Player switches from p0 -> p2 (memberIndex 2 becomes front; p0 & p1 sit on back row).
    // Boss (f3_fume Phase 1 fume_blight: targetRow='back') hits ONLY first back-row unit (p0, index 0):
    // - Ult breaks p0's 1-point shield -> brokenTargetIndices=[0]
    // - Hop 1 (live depth=1, buggy depth=0): boss on_break (echo_knell_ring, enemy_all iterates [0, 1, 2]):
    //   * index 0 (p0): shield already 0
    //   * index 1 (p1): 10-point shield chipped to ~3 (> 0, NOT broken)
    //   * index 2 (p2): 1-point shield BROKEN -> immediately cascades Hop 2!
    // - Hop 2 (live depth=2, buggy depth=1): boss on_break (echo_knell_ring) iterates [0, 1, 2]:
    //   * index 1 (p1): remaining ~3-point shield BROKEN at depth 2!
    // - Hop 3 (live depth=3 > MAX_PASSIVE_DEPTH -> STOPPED; buggy depth=2 <= 2 -> FIRES A 3RD TIME!):
    //   buggy switchForecast wrongly applies a 3rd echo_knell_ring hit + extra turn-end pending_echo to p2!
    const p0 = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 1,
      def: 12,
      spd: 20,
      skillIds: ['basic_strike'],
    });
    const p1 = makeCreature('echo_eave', base.party.members[1]!.uid, 'back', {
      element: 'water',
      hp: 300,
      maxHp: 300,
      shield: 10,
      def: 20,
      spd: 20,
      skillIds: ['basic_strike'],
    });
    const p2 = makeCreature('corrode_silt', base.party.members[2]!.uid, 'back', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 1,
      def: 12,
      spd: 20,
      skillIds: ['basic_strike'],
    });

    const bossUid = 'boss_f3_r27_3_break';
    // f3_fume Phase 1 fume_blight: targetRow='back', element='fire', pierceShield=false.
    const boss = makeCreature('corrode_fume', bossUid, 'front', {
      element: 'fire',
      hp: 400,
      maxHp: 400,
      shield: 0,
      atk: 12,
      def: 12,
      spd: 6,
      skillIds: ['basic_strike', 'echo_knell_ring'],
    });

    const p1Charge = makeBossChargeFromSpec('f3_fume', 1, 1);

    const startState: RunState = {
      ...base,
      floor: 3,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [p0, p1, p2],
      },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f3_boss_r27_3_break',
        pactTargetUid: bossUid,
        enemies: [boss],
        enemyIntents: [
          {
            actorUid: bossUid,
            skillId: p1Charge.ultimateId,
            targetSide: 'player',
            targetRow: p1Charge.targetRow,
            estimatedDamage: 40,
          },
        ],
        bossState: {
          archetypeId: 'f3_fume',
          bossUid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 2,
          charge: p1Charge,
          summonCount: 0,
        },
      },
    };

    const vmBefore = projectRunStateToViewModel(startState, { content: CONTENT_PACK });
    const forecast = vmBefore.party.find((m) => m.instanceId === p2.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const afterStep = step(startState, { type: 'switch_active', memberIndex: 2 }, CONTENT_PACK);
    expect(afterStep.phase).toBe('battle');

    // Verify all 3 party members actually broke their shields (ult broke p0, Hop 1 broke p2, Hop 2 broke p1)
    // AND verify echo_knell_ring fired ONLY 2 waves (at depth 1 and depth 2), NOT 3 waves!
    const brokenUids = new Set(
      afterStep.lastEvents
        .filter(
          (ev): ev is Extract<SimEvent, { readonly type: 'shield_broken' }> =>
            ev.type === 'shield_broken',
        )
        .map((ev) => ev.targetUid),
    );
    expect(brokenUids.has(p0.uid), 'ult must break p0 back shield').toBe(true);
    expect(brokenUids.has(p2.uid), 'Hop 1 echo_knell_ring must break p2 front shield').toBe(true);
    expect(brokenUids.has(p1.uid), 'Hop 2 echo_knell_ring must break p1 back shield').toBe(true);

    const knellHitsOnP2 = afterStep.lastEvents.filter(
      (ev) =>
        ev.type === 'attack_resolved' &&
        ev.skillId === 'echo_knell_ring' &&
        ev.targetUid === p2.uid,
    ).length;
    expect(knellHitsOnP2, 'live step() must stop at MAX_PASSIVE_DEPTH=2 (exactly 2 waves, not 3)').toBe(2);

    const actualP2 = afterStep.party.members[2]!;
    const actualNetLoss = p2.hp - actualP2.hp;
    const actualShieldAbsorbed = p2.shield - actualP2.shield;
    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
    expect(forecast!.lethalRisk).toBe(actualP2.hp <= 0);
  });

  it('boss ult on_hit cascade parity: 3-hop boss ult -> player on_hit -> player on_break -> boss on_hit stops at depth 2 and matches switchForecast 100%', () => {
    const testPlayerOnHitStrip: SkillDef = {
      id: 'test_r27_player_on_hit_strip',
      name: '试炼反剥',
      element: 'metal',
      effect: 'strip_shield',
      power: 20,
      trigger: 'on_hit',
      target: 'enemy_active',
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'strip_shield', power: 20 }],
      description: '受击时剥离攻方护盾（测试深度截断）。',
    };
    const testBossOnHitCounter: SkillDef = {
      id: 'test_r27_boss_on_hit_counter',
      name: '试炼棘反',
      element: 'fire',
      effect: 'damage',
      power: 36,
      trigger: 'on_hit',
      target: 'enemy_active',
      cost: { type: 'none', amount: 0 },
      effects: [{ kind: 'damage', power: 36 }],
      description: '受击时高额反击（第3跳应被最大深度2截断）。',
    };
    const extendedContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, testPlayerOnHitStrip, testBossOnHitCounter],
    };

    const base = enterFirstBattle(25112, [
      { speciesId: 'seal_stele' },
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_silt' },
    ]);

    const p0 = makeCreature('seal_stele', base.party.members[0]!.uid, 'front', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 0,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike'],
    });
    // p1 has shield=0 so boss ult triggers ONLY boss ult on_hit, NEVER boss ult on_break!
    // - Hop 1 (live depth=1, buggy depth=0): p1 on_hit (test_r27_player_on_hit_strip) strips boss's 10 shield (0 vitality dmg)
    // - Hop 2 (live depth=2, buggy depth=1): p1 on_break (uni_root_crack) deals vitality damage to boss
    // - Hop 3 (live depth=3 -> STOPPED; buggy depth=2 -> FIRES!): boss on_hit (test_r27_boss_on_hit_counter)
    //   would slam p1 for ~40+ damage if boss ult on_hit wrongly passed depth=0!
    const p1 = makeCreature('echo_eave', base.party.members[1]!.uid, 'back', {
      element: 'earth',
      hp: 300,
      maxHp: 300,
      shield: 0,
      atk: 24,
      def: 10,
      spd: 20,
      skillIds: ['basic_strike', testPlayerOnHitStrip.id, 'uni_root_crack'],
    });

    const bossUid = 'boss_f3_r27_3_hit';
    const boss = makeCreature('corrode_fume', bossUid, 'front', {
      element: 'water',
      hp: 400,
      maxHp: 400,
      shield: 10,
      atk: 24,
      def: 10,
      spd: 6,
      skillIds: ['basic_strike', testBossOnHitCounter.id],
    });

    const p1Charge = makeBossChargeFromSpec('f3_abyss', 1, 1);

    const startState: RunState = {
      ...base,
      floor: 3,
      maxFloors: 5,
      relics: [],
      party: {
        ...base.party,
        activeIndex: 0,
        members: [p0, p1],
      },
      battle: {
        ...base.battle!,
        turn: 3,
        isBoss: true,
        encounterId: 'enc_f3_boss_r27_3_hit',
        pactTargetUid: bossUid,
        enemies: [boss],
        enemyIntents: [
          {
            actorUid: bossUid,
            skillId: p1Charge.ultimateId,
            targetSide: 'player',
            targetRow: p1Charge.targetRow,
            estimatedDamage: 42,
          },
        ],
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid,
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 2,
          charge: p1Charge,
          summonCount: 0,
        },
      },
    };

    const vmBefore = projectRunStateToViewModel(startState, { content: extendedContent });
    const forecast = vmBefore.party.find((m) => m.instanceId === p1.uid)?.switchForecast;
    expect(forecast).toBeDefined();

    const afterStep = step(startState, { type: 'switch_active', memberIndex: 1 }, extendedContent);
    expect(afterStep.phase).toBe('battle');

    // Confirm Hop 1 broke boss shield and Hop 2 (uni_root_crack) damaged boss,
    // while Hop 3 (test_r27_boss_on_hit_counter) was strictly blocked at depth 3 > MAX_PASSIVE_DEPTH!
    expect(
      afterStep.lastEvents.some(
        (ev) => ev.type === 'shield_broken' && ev.targetUid === bossUid,
      ),
      'Hop 1 player on_hit must break boss shield',
    ).toBe(true);
    expect(
      afterStep.lastEvents.some(
        (ev) =>
          ev.type === 'attack_resolved' &&
          ev.skillId === 'uni_root_crack' &&
          ev.targetUid === bossUid &&
          ev.damage > 0,
      ),
      'Hop 2 player on_break must deal vitality damage to boss',
    ).toBe(true);
    expect(
      afterStep.lastEvents.some(
        (ev) => ev.type === 'attack_resolved' && ev.skillId === testBossOnHitCounter.id,
      ),
      'Hop 3 boss on_hit must be blocked at depth 3 > MAX_PASSIVE_DEPTH',
    ).toBe(false);

    const actualP1 = afterStep.party.members[1]!;
    const actualNetLoss = p1.hp - actualP1.hp;
    const actualShieldAbsorbed = p1.shield - actualP1.shield;
    expect(forecast!.estimatedNetDamage).toBe(actualNetLoss);
    expect(forecast!.estimatedIncomingDamage).toBe(actualNetLoss + actualShieldAbsorbed);
    expect(forecast!.lethalRisk).toBe(actualP1.hp <= 0);
  });

  it('keeps src/ui/liveAdapter.ts free of all redline violations', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toMatch(new RegExp(":\\s*a" + "ny\\b|\\bas\\s+a" + "ny\\b"));
    expect(src).not.toMatch(new RegExp(["@ts-" + "ignore", "@ts-" + "expect-error", "eslint-" + "disable"].join("|")));
    expect(src).not.toMatch(new RegExp("Math\\." + "random"));
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(src).not.toMatch(new RegExp("\\b" + "po" + "ke", "i"));
  });
});
