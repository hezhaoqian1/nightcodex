import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;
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

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity`).not.toContain('Infinity');
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let state = createRun(seed, {
    starterParty,
    maxFloors: 5,
    content: CONTENT_PACK,
    sanctuaryMode: true,
    vaultMode: true,
    relicSynergyMode: true,
  });
  for (let stepCount = 0; stepCount < 80; stepCount += 1) {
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
      for (const entry of dirs) {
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
    if (!nextDir) throw new Error('No path to encounter');
    const next = step(state, { type: 'move', dir: nextDir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return next;
    }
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
    level: 2,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 1,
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

function findDeterministicFailedPactStep(baseState: RunState): RunState {
  for (let offset = 0; offset < 200; offset += 1) {
    const candidate: RunState = {
      ...baseState,
      rngState: [
        (baseState.rngState[0] + offset * 2654435761) >>> 0,
        (baseState.rngState[1] ^ (offset * 2246822519)) >>> 0,
        baseState.rngState[2],
        baseState.rngState[3],
      ] as const,
    };
    const next = step(candidate, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    const pactEv = next.lastEvents.find((ev) => ev.type === 'pact_resolved');
    if (
      next.phase === 'battle' &&
      next.battle !== null &&
      pactEv !== undefined &&
      pactEv.type === 'pact_resolved' &&
      !pactEv.succeeded &&
      pactEv.enraged
    ) {
      return next;
    }
  }
  throw new Error('Could not find deterministic failed enraged pact step');
}

// =============================================================================
// 1. [R120-Play-5 #1] Party Creature KO Whisper Priority & Clarity
// =============================================================================

describe('[R120-Play-5 #1] Party creature KO (unit_fainted side=player) whisper priority & clarity', () => {
  const baseBattle = enterFirstBattle(12101, [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ]);
  const [ally0, ally1, ally2] = baseBattle.party.members as [
    CreatureInstance,
    CreatureInstance,
    CreatureInstance,
  ];
  const foe0 = baseBattle.battle!.enemies[0]!;

  it('surfaces ally KO whisper on EVERY turn of a real step() 3-creature wipe (seal_rime + echo_string)', () => {
    const rimeFoe = makeCreature('seal_rime', 'foe_rime_2f', 'front', {
      hp: 160,
      maxHp: 160,
      shield: 18,
      atk: 42,
      def: 12,
      spd: 24,
      skillIds: ['basic_strike'],
    });
    const stringFoe = makeCreature('echo_string', 'foe_string_2f', 'back', {
      hp: 140,
      maxHp: 140,
      shield: 12,
      atk: 26,
      def: 10,
      spd: 14,
      skillIds: ['basic_strike'],
    });
    const fragileParty: readonly CreatureInstance[] = [
      { ...ally0, hp: 10, maxHp: 60, shield: 2, spd: 8, def: 4 },
      { ...ally1, hp: 10, maxHp: 60, shield: 15, spd: 8, def: 4 },
      { ...ally2, hp: 10, maxHp: 60, shield: 15, spd: 8, def: 4 },
    ];
    let state: RunState = {
      ...baseBattle,
      floor: 2,
      party: { ...baseBattle.party, activeIndex: 0, members: fragileParty },
      battle: {
        ...baseBattle.battle!,
        enemies: [rimeFoe, stringFoe],
        enemyIntents: [
          {
            actorUid: rimeFoe.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 35,
          },
          {
            actorUid: stringFoe.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 20,
          },
        ],
        pactTargetUid: rimeFoe.uid,
      },
    };

    const koWhispers: string[] = [];
    for (let turn = 0; turn < 6 && state.phase === 'battle'; turn += 1) {
      state = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
      const hadAllyKo = state.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player',
      );
      if (hadAllyKo) {
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        const line = vm.latestEventLine ?? '';
        assertCleanPlayerCopy(line, `3-creature wipe turn ${turn + 1}`);
        expect(line, `turn ${turn + 1} KO whisper must clearly announce faint`).toMatch(
          /力竭退场|全队力竭/,
        );
        expect(measureCjkEm(line), `turn ${turn + 1} line width: ${line}`).toBeLessThanOrEqual(55);
        koWhispers.push(line);
      }
    }

    expect(state.phase).toBe('gameover');
    expect(koWhispers.length).toBeGreaterThanOrEqual(2);
    // Every wiped party member name appears across the KO whispers, and final wipe states 全队力竭
    const combined = koWhispers.join('\n');
    expect(combined).toContain('檐鸣兽');
    expect(combined).toContain('苔蚀兽');
    expect(combined).toContain('烛烬兽');
    expect(koWhispers[koWhispers.length - 1]).toContain('全队力竭');
  });

  it('never lets trailing shield_broken, echo_discharge, attack_resolved, or active_switched drown out ally KO', () => {
    const events: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: foe0.uid,
        targetUid: ally0.uid,
        skillId: 'basic_strike',
        damage: 28,
        blockedByShield: 4,
        relation: 'neutral',
        isCrit: false,
      },
      { type: 'shield_broken', targetUid: ally0.uid },
      { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      {
        type: 'attack_resolved',
        actorUid: foe0.uid,
        targetUid: ally1.uid,
        skillId: 'echo_discharge',
        damage: 9,
        blockedByShield: 5,
        relation: 'neutral',
        isCrit: false,
      },
      { type: 'shield_broken', targetUid: ally1.uid },
      { type: 'status_applied', targetUid: ally1.uid, statusId: 'seal', stacks: 1 },
    ];
    const state: RunState = {
      ...baseBattle,
      tick: 44,
      party: {
        ...baseBattle.party,
        activeIndex: 1,
        members: [{ ...ally0, hp: 0, shield: 0 }, { ...ally1, shield: 0 }, ally2],
      },
      lastEvents: events,
    };
    const hashBefore = stateHash(state);
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(stateHash(state)).toBe(hashBefore);

    const line = vm.latestEventLine ?? '';
    assertCleanPlayerCopy(line, 'ally KO vs trailing shield_broken + echo_discharge');
    expect(line).toContain('#44 ');
    expect(line).toContain('檐鸣兽');
    expect(line).toContain('「基础击」');
    expect(line).toContain('28 伤');
    expect(line).toContain('力竭退场');
    expect(line).not.toContain('护盾碎裂');
    expect(line).not.toContain('余响回击');
    expect(line).not.toContain('切换主战');
    expect(measureCjkEm(line)).toBeLessThanOrEqual(55);
  });

  it('formats DoT KOs (corrode & ember_recoil), bare synthetic KO, multi-ally KO, and pact-fail + ally KO cleanly', () => {
    // 1. Corrode DoT KO
    const corrodeKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 45,
        party: { ...baseBattle.party, members: [{ ...ally0, hp: 0 }, ally1, ally2] },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: ally0.uid,
            statusId: 'corrode',
            stacks: 3,
            damage: 11,
            blockedByShield: 0,
            remainingHp: 0,
          },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          { type: 'shield_broken', targetUid: foe0.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(corrodeKoVm.latestEventLine, 'corrode KO');
    expect(corrodeKoVm.latestEventLine).toContain('檐鸣兽');
    expect(corrodeKoVm.latestEventLine).toContain('蚀渊侵蚀 11 伤');
    expect(corrodeKoVm.latestEventLine).toContain('力竭退场');
    expect(corrodeKoVm.latestEventLine).not.toContain('护盾碎裂');

    // 2. Ember recoil KO
    const recoilKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 46,
        party: { ...baseBattle.party, members: [ally0, ally1, { ...ally2, hp: 0 }] },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: ally2.uid,
            statusId: 'ember_recoil',
            stacks: 2,
            damage: 7,
            blockedByShield: 0,
            remainingHp: 0,
          },
          { type: 'unit_fainted', uid: ally2.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(recoilKoVm.latestEventLine, 'ember recoil KO');
    expect(recoilKoVm.latestEventLine).toContain('烛烬兽');
    expect(recoilKoVm.latestEventLine).toContain('残薪燃血 7 伤');
    expect(recoilKoVm.latestEventLine).toContain('力竭退场');

    // 3. Bare unit_fainted (no preceding damage event)
    const bareKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 47,
        party: { ...baseBattle.party, members: [{ ...ally0, hp: 0 }, ally1, ally2] },
        lastEvents: [{ type: 'unit_fainted', uid: ally0.uid, side: 'player' }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(bareKoVm.latestEventLine, 'bare ally KO');
    expect(bareKoVm.latestEventLine).toBe('#47 檐鸣兽 力竭退场');

    // 4. Simultaneous 2-ally KO on AoE attack
    const doubleKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 48,
        party: {
          ...baseBattle.party,
          activeIndex: 2,
          members: [{ ...ally0, hp: 0 }, { ...ally1, hp: 0 }, ally2],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foe0.uid,
            targetUid: ally0.uid,
            skillId: 'basic_strike',
            damage: 20,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          {
            type: 'attack_resolved',
            actorUid: foe0.uid,
            targetUid: ally1.uid,
            skillId: 'basic_strike',
            damage: 18,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally1.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(doubleKoVm.latestEventLine, 'double ally KO');
    expect(doubleKoVm.latestEventLine).toContain('檐鸣兽、苔蚀兽');
    expect(doubleKoVm.latestEventLine).toContain('力竭退场');
    expect(measureCjkEm(doubleKoVm.latestEventLine!)).toBeLessThanOrEqual(55);

    // 5. Same-turn failed pact + enraged enemy counterattack KO -> surfaces BOTH pact enrage AND ally KO!
    const pactThenKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 49,
        party: { ...baseBattle.party, members: [{ ...ally0, hp: 0 }, ally1, ally2] },
        battle: { ...baseBattle.battle!, enemyEnrageStacks: 2 },
        lastEvents: [
          {
            type: 'pact_attempted',
            speciesId: 'seal_rime',
            targetUid: foe0.uid,
            chanceBp: 3500,
          },
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: false,
            chanceBp: 3500,
            enraged: true,
          },
          {
            type: 'attack_resolved',
            actorUid: foe0.uid,
            targetUid: ally0.uid,
            skillId: 'basic_strike',
            damage: 32,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(pactThenKoVm.latestEventLine, 'pact fail + ally KO');
    expect(pactThenKoVm.latestEventLine).toContain('结契未果');
    expect(pactThenKoVm.latestEventLine).toContain('陷入激怒（2层：每层攻+25%/防+15%）');
    expect(pactThenKoVm.latestEventLine).toContain('檐鸣兽 力竭退场');
    expect(measureCjkEm(pactThenKoVm.latestEventLine!)).toBeLessThanOrEqual(55);
  });

  it('defensively guards malformed/missing uid, sparse party, and NaN damage without throwing or leaking undefined/NaN', () => {
    const malformedState: RunState = {
      ...baseBattle,
      tick: 50,
      party: {
        ...baseBattle.party,
        members: [null as unknown as CreatureInstance, { ...ally1, speciesId: '' }],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: foe0.uid,
          targetUid: 'ghost_uid',
          skillId: 'basic_strike',
          damage: Number.NaN,
          blockedByShield: Number.NaN,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: 'ghost_uid', side: 'player' },
      ],
    };
    const vm = projectRunStateToViewModel(malformedState, { content: CONTENT_PACK });
    assertCleanPlayerCopy(vm.latestEventLine, 'malformed ally KO');
    expect(vm.latestEventLine).toContain('我方夜兽');
    expect(vm.latestEventLine).toContain('力竭退场');
    expect(vm.latestEventLine).not.toContain('ghost_uid');

    // Hostile prototype-key speciesId / skillId never leak
    const protoKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 50,
        party: {
          ...baseBattle.party,
          members: [{ ...ally0, hp: 0, speciesId: '__proto__' }],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foe0.uid,
            targetUid: ally0.uid,
            skillId: '__proto__',
            damage: 15,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(protoKoVm.latestEventLine, 'hostile proto ally KO');
    expect(protoKoVm.latestEventLine).toBe('#50 我方夜兽 力竭退场');
    expect(protoKoVm.latestEventLine).not.toContain('__proto__');

    // Negative controls: enemy unit_fainted does NOT emit ally KO; boss headlines keep precedence
    const enemyFaintedVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 51,
        battle: { ...baseBattle.battle!, enemies: [{ ...foe0, hp: 0, shield: 0 }] },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: ally0.uid,
            targetUid: foe0.uid,
            skillId: 'basic_strike',
            damage: 22,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: foe0.uid, side: 'enemy' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(enemyFaintedVm.latestEventLine).toContain('基础击');
    expect(enemyFaintedVm.latestEventLine).not.toContain('力竭退场');

    const bossUltWithAllyKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 52,
        floor: 3,
        party: { ...baseBattle.party, members: [{ ...ally0, hp: 0 }, ally1, ally2] },
        lastEvents: [
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          {
            type: 'boss_ultimate_unleashed',
            bossUid: 'boss_f3',
            ultimateId: 'abyss_deluge',
            element: 'water',
            totalDamage: 54,
            targetsHit: 1,
            phase: 2,
            targetRow: 'all',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(bossUltWithAllyKoVm.latestEventLine).toContain('首领倾泻绝技');
    expect(bossUltWithAllyKoVm.latestEventLine).not.toContain('力竭退场');
  });
});

// =============================================================================
// 2. [R120-Play-5 #2] Quantified Enrage Whisper Matching Exact combat.ts Math
// =============================================================================

describe('[R120-Play-5 #2] Quantified enrage whisper matches exact combat.ts (+25% ATK / +15% DEF per stack)', () => {
  it('shows exact stack count (激怒×1 -> ×2 -> ×3) and real stat boost across consecutive real step() failed pacts', () => {
    const entered = enterFirstBattle(12102, [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const toughRime = makeCreature('seal_rime', 'foe_rime_enrage', 'front', {
      hp: 200,
      maxHp: 200,
      shield: 0,
      atk: 20,
      def: 20,
      spd: 2,
      hostility: 40,
      skillIds: ['basic_strike'],
    });
    const tankParty = entered.party.members.map((m) => ({
      ...m,
      hp: 400,
      maxHp: 400,
      spd: 40,
    }));
    let state: RunState = {
      ...entered,
      party: { ...entered.party, activeIndex: 0, members: tankParty },
      battle: {
        ...entered.battle!,
        enemies: [toughRime],
        enemyEnrageStacks: 0,
        enemyShieldBroken: true,
        brokenEnemyUids: [toughRime.uid],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: toughRime.uid,
        pactFactors: {
          ...entered.battle!.pactFactors,
          chanceBp: 1000,
          conditionMet: true,
        },
      },
    };

    for (const expectedStack of [1, 2, 3] as const) {
      const atkBefore = state.battle!.enemies[0]!.atk;
      const defBefore = state.battle!.enemies[0]!.def;
      state = findDeterministicFailedPactStep(state);

      // Verify exact combat.ts math: ATK +25% (min +2), DEF +15% (min +1)
      expect(state.battle!.enemyEnrageStacks).toBe(expectedStack);
      expect(state.battle!.enemies[0]!.atk).toBe(
        Math.max(atkBefore + 2, Math.floor((atkBefore * 12500) / 10000)),
      );
      expect(state.battle!.enemies[0]!.def).toBe(
        Math.max(defBefore + 1, Math.floor((defBefore * 11500) / 10000)),
      );

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const line = vm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, `enrage stack ${expectedStack}`);
      expect(line).toContain('结契未果');
      expect(line).toContain('霜印兽');
      expect(line).toContain(
        expectedStack === 1
          ? '陷入激怒（1层：攻+25%/防+15%）'
          : `陷入激怒（${expectedStack}层：每层攻+25%/防+15%）`,
      );
      expect(line).not.toContain('攻防跃升');
      expect(measureCjkEm(line), `enrage stack ${expectedStack} width: ${line}`).toBeLessThanOrEqual(
        55,
      );
    }
  });

  it('guards NaN/negative/zero/null enemyEnrageStacks cleanly and keeps enraged:false 挣脱封印 intact', () => {
    const base = enterFirstBattle(12103);
    const foe = base.battle!.enemies[0]!;

    for (const tc of [
      { stacks: 0, expected: '陷入激怒（攻+25%/防+15%）' },
      { stacks: -3, expected: '陷入激怒（攻+25%/防+15%）' },
      { stacks: Number.NaN, expected: '陷入激怒（攻+25%/防+15%）' },
      { stacks: Number.POSITIVE_INFINITY, expected: '陷入激怒（攻+25%/防+15%）' },
      { stacks: 1.8, expected: '陷入激怒（1层：攻+25%/防+15%）' },
    ] as const) {
      const vm = projectRunStateToViewModel(
        {
          ...base,
          tick: 30,
          battle: { ...base.battle!, enemyEnrageStacks: tc.stacks },
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: foe.speciesId,
              succeeded: false,
              chanceBp: 2500,
              enraged: true,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      const line = vm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, `bad enrage stacks=${String(tc.stacks)}`);
      expect(line).toContain(tc.expected);
      expect(line).not.toContain('0层');
    }

    // Non-enraged failure keeps 挣脱封印
    const calmFailVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 31,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: foe.speciesId,
            succeeded: false,
            chanceBp: 4000,
            enraged: false,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(calmFailVm.latestEventLine, 'non-enraged pact fail');
    expect(calmFailVm.latestEventLine).toContain('挣脱封印');
    expect(calmFailVm.latestEventLine).not.toContain('激怒');
  });
});

// =============================================================================
// 3. [R120-Play-5 #3] Honest 2F+ Post-Mortem Advice (Never Stale 1F Relic Tip)
// =============================================================================

describe('[R120-Play-5 #3] Honest 2F+ post-mortem advice when player already collected >= 3 relics', () => {
  const baseWellGeared2F: DefeatPostmortemInput = {
    outcome: 'defeat',
    floorReached: 2,
    battlesWon: 5,
    pactsAttempted: 2,
    pactsSucceeded: 1,
    relicsCollected: 4,
    deathCauseName: '霜印兽',
    wasBossDefeat: false,
    codexBoundCount: 5,
    availableSanctuaryCount: 0,
  };

  it('never advises collecting 1F relics when floorReached === 2 and relicsCollected >= 3 (R120 4-relic 2F wipe)', () => {
    // 1. Named 2F killer, 0 unused sanctuaries (exact R120 playtest scenario)
    const tip2FNoBrazier = buildDefeatPostmortemTip(baseWellGeared2F);
    assertCleanPlayerCopy(tip2FNoBrazier, '2F 4-relic named no brazier');
    expect(tip2FNoBrazier!).not.toContain('第 1 层');
    expect(tip2FNoBrazier!).not.toContain('拿齐遗物');
    expect(tip2FNoBrazier!).not.toContain('神龛');
    expect(tip2FNoBrazier!).not.toContain('火盆');
    expect(tip2FNoBrazier!).toContain('第 2 层');
    expect(tip2FNoBrazier!).toContain('「霜印兽」');
    expect(tip2FNoBrazier!).toContain('破盾');
    expect(tip2FNoBrazier!).toContain('五行克制');
    expect(tip2FNoBrazier!).toContain('[1/2/3]');
    expect(tip2FNoBrazier!).toContain('[F]');
    expect(tip2FNoBrazier!.length).toBeLessThanOrEqual(65);

    // 2. Unnamed 2F killer, 3 relics, 0 sanctuaries
    const tip2FUnnamed = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      relicsCollected: 3,
      deathCauseName: null,
    });
    assertCleanPlayerCopy(tip2FUnnamed, '2F 3-relic unnamed no brazier');
    expect(tip2FUnnamed!).not.toContain('第 1 层');
    expect(tip2FUnnamed!).not.toContain('拿齐遗物');
    expect(tip2FUnnamed!).toContain('第 2 层');
    expect(tip2FUnnamed!).toContain('破盾');
    expect(tip2FUnnamed!).toContain('[1/2/3]');
    expect(tip2FUnnamed!.length).toBeLessThanOrEqual(65);

    // 3. 2F 3+ relics WITH an unused sanctuary -> honest 憩息火盆 advice (never 1F relic advice, never 神龛)
    const tip2FWithBrazier = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      relicsCollected: 3,
      availableSanctuaryCount: 1,
    });
    assertCleanPlayerCopy(tip2FWithBrazier, '2F 3-relic with unused brazier');
    expect(tip2FWithBrazier!).not.toContain('第 1 层');
    expect(tip2FWithBrazier!).not.toContain('拿齐遗物');
    expect(tip2FWithBrazier!).not.toContain('神龛');
    expect(tip2FWithBrazier!).toContain('第 2 层');
    expect(tip2FWithBrazier!).toContain('憩息火盆');
    expect(tip2FWithBrazier!.length).toBeLessThanOrEqual(65);

    // 4. 16-char enemy name still stays <= 65 chars across all new branches
    const longEnemy = '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳';
    for (const variant of [
      { ...baseWellGeared2F, deathCauseName: longEnemy, availableSanctuaryCount: 0 },
      { ...baseWellGeared2F, deathCauseName: longEnemy, availableSanctuaryCount: 1 },
      { ...baseWellGeared2F, deathCauseName: longEnemy, lastBattleEnrageStacks: 2 },
    ]) {
      const tip = buildDefeatPostmortemTip(variant);
      assertCleanPlayerCopy(tip, '2F 3+ relic 16-char enemy name');
      expect(tip!.length, `exceeded 65 chars: "${tip}"`).toBeLessThanOrEqual(65);
    }
  });

  it('gives enrage-specific tactical post-mortem when well-geared (>= 3 relics) 2F+ player wipes against an enraged enemy (direct + live source)', () => {
    const enragedTipNamed = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      lastBattleEnrageStacks: 2,
    });
    assertCleanPlayerCopy(enragedTipNamed, '2F 4-relic enraged named');
    expect(enragedTipNamed!).not.toContain('第 1 层');
    expect(enragedTipNamed!).not.toContain('拿齐遗物');
    expect(enragedTipNamed!).toContain('「霜印兽」');
    expect(enragedTipNamed!).toContain('激怒');
    expect(enragedTipNamed!).toContain('虚弱');
    expect(enragedTipNamed!).toContain('[1/2/3]');
    expect(enragedTipNamed!.length).toBeLessThanOrEqual(65);

    const enragedTipUnnamed = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      floorReached: 3,
      deathCauseName: null,
      lastBattleEnrageStacks: 1,
    });
    assertCleanPlayerCopy(enragedTipUnnamed, '3F 4-relic enraged unnamed');
    expect(enragedTipUnnamed!).toContain('激怒');
    expect(enragedTipUnnamed!).toContain('虚弱');
    expect(enragedTipUnnamed!.length).toBeLessThanOrEqual(65);

    // Live createLiveViewModelSource tracks battle.enemyEnrageStacks into battle -> gameover transition!
    const battleState = enterFirstBattle(12104);
    const fourRelics = CONTENT_PACK.relics.slice(0, 4).map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const enraged2FBattle: RunState = {
      ...battleState,
      floor: 2,
      relics: fourRelics,
      battle: {
        ...battleState.battle!,
        enemyEnrageStacks: 2,
        isBoss: false,
      },
      stats: {
        ...battleState.stats,
        maxFloorReached: 2,
        battlesWon: 4,
        pactsAttempted: 3,
        pactsSucceeded: 1,
      },
    };
    let liveState: RunState = enraged2FBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    expect(source.getSnapshot().battle?.enemyEnrageStacks).toBe(2);

    // Transition to gameover (sim clears battle: null)
    liveState = {
      ...enraged2FBattle,
      phase: 'gameover',
      battle: null,
      party: {
        ...enraged2FBattle.party,
        members: enraged2FBattle.party.members.map((m) => ({ ...m, hp: 0 })),
      },
      stats: {
        ...enraged2FBattle.stats,
        deathFloor: 2,
        deathCause: 'seal_rime',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const settledVm = source.getSnapshot();
    const liveTip = settledVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(liveTip, 'live source 2F 4-relic enraged gameover');
    expect(liveTip).not.toContain('第 1 层');
    expect(liveTip).not.toContain('拿齐遗物');
    expect(liveTip).toContain('「霜印兽」');
    expect(liveTip).toContain('激怒');
    expect(liveTip.length).toBeLessThanOrEqual(65);

    // Direct projectRunStateToViewModel with enraged pact_resolved in gameover lastEvents also detects enrage!
    const directEnrageGameoverVm = projectRunStateToViewModel(
      {
        ...liveState,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: false,
            chanceBp: 3000,
            enraged: true,
          },
          { type: 'phase_changed', from: 'battle', to: 'gameover' },
        ],
      },
      { content: CONTENT_PACK },
    );
    const directTip = directEnrageGameoverVm.settlement?.defeatPostmortem ?? '';
    assertCleanPlayerCopy(directTip, 'direct projection enraged gameover');
    expect(directTip).toContain('激怒');
    expect(directTip).not.toContain('拿齐遗物');
  });

  it('preserves existing 2F < 3 relics advice, 1F advice, and static liveAdapter redlines', () => {
    // Control: 2F with 1 or 2 relics STILL keeps the 1F relic-gathering tip
    for (const lowRelics of [1, 2] as const) {
      const tip = buildDefeatPostmortemTip({
        ...baseWellGeared2F,
        relicsCollected: lowRelics,
      });
      assertCleanPlayerCopy(tip, `2F ${lowRelics}-relic control`);
      expect(tip!).toContain('建议第 1 层拿齐遗物再踩石阶升级回血');
    }

    // Control: 1F with 4 relics stays in Case 6 (never mentions 第 2 层)
    const f1RichTip = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      floorReached: 1,
      relicsCollected: 4,
    });
    assertCleanPlayerCopy(f1RichTip, '1F 4-relic control');
    expect(f1RichTip!).not.toContain('第 2 层');
    expect(f1RichTip!).toContain('[F]');

    // Control: NaN/negative enrage stacks & prototype-key deathCause never throw or misroute
    const hostileTip = buildDefeatPostmortemTip({
      ...baseWellGeared2F,
      deathCauseName: '__proto__',
      lastBattleEnrageStacks: Number.NaN,
    });
    assertCleanPlayerCopy(hostileTip, 'hostile 2F 4-relic input');
    expect(hostileTip!).not.toContain('__proto__');
    expect(hostileTip!).not.toContain('激怒');
    expect(hostileTip!).not.toContain('拿齐遗物');

    // Static redline guard on src/ui/liveAdapter.ts
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toMatch(/\b(?:Date\.now|Math\.random)\s*\(|\.\s*localeCompare\s*\(/);
    expect(src).not.toMatch(/:\s*any\b|\bas\s+any\b|@ts-ignore|eslint-disable/);
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?:battle|boss)\//);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});

// =============================================================================
// 4. [R121-RedTeam-R1] Hardening: Pre-Pact Ally KO, No Stale Cause Fallthrough,
//    and Bracket/Prototype-Key Sanitization on Resolved Names & Pact Species
// =============================================================================

describe('[R121-RedTeam-R1] Pre-pact ally KO, strict lethal-cause boundary, and resolved-label sanitization', () => {
  const baseBattle = enterFirstBattle(12109, [
    { speciesId: 'corrode_moss' },
    { speciesId: 'echo_eave' },
    { speciesId: 'ember_candle' },
  ]);
  const [mossActive, eaveBench, candleBench] = baseBattle.party.members as [
    CreatureInstance,
    CreatureInstance,
    CreatureInstance,
  ];
  const foe0 = baseBattle.battle!.enemies[0]!;

  it('[P1] surfaces pre-pact same-turn ally KO when fast enemy snipes bench ally before slower attempt_pact (real step() + pre/post dual KO)', () => {
    // 1. Real step() repro: fast echo_string (spd 25, real back-row snipe skill echo_pluck) KOs bench echo_eave BEFORE slower active corrode_moss attempts pact!
    const fastStringFoe = makeCreature('echo_string', 'foe_fast_snipe', 'front', {
      hp: 150,
      maxHp: 150,
      shield: 0,
      atk: 45,
      def: 10,
      spd: 25,
      charge: 4,
      hostility: 30,
      skillIds: ['echo_pluck'],
    });
    const slowMoss: CreatureInstance = {
      ...mossActive,
      row: 'front',
      hp: 200,
      maxHp: 200,
      shield: 0,
      spd: 6,
    };
    const fragileBenchEave: CreatureInstance = {
      ...eaveBench,
      row: 'back',
      hp: 5,
      maxHp: 80,
      shield: 0,
      def: 2,
      spd: 8,
    };
    const safeCandle: CreatureInstance = {
      ...candleBench,
      row: 'back',
      hp: 120,
      maxHp: 120,
      shield: 0,
      spd: 7,
    };

    const prePactSnipeBase: RunState = {
      ...baseBattle,
      floor: 2,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [slowMoss, fragileBenchEave, safeCandle],
      },
      battle: {
        ...baseBattle.battle!,
        enemies: [fastStringFoe],
        enemyIntents: [
          {
            actorUid: fastStringFoe.uid,
            skillId: 'echo_pluck',
            targetSide: 'player',
            targetRow: 'back',
            estimatedDamage: 30,
          },
        ],
        enemyEnrageStacks: 0,
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: fastStringFoe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors,
          chanceBp: 1500,
          conditionMet: true,
        },
      },
    };

    const afterStep = findDeterministicFailedPactStep(prePactSnipeBase);
    const faintIdx = afterStep.lastEvents.findIndex(
      (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === fragileBenchEave.uid,
    );
    const pactIdx = afterStep.lastEvents.findIndex((ev) => ev.type === 'pact_resolved');
    expect(faintIdx).toBeGreaterThanOrEqual(0);
    expect(pactIdx).toBeGreaterThan(faintIdx);

    const liveVm = projectRunStateToViewModel(afterStep, { content: CONTENT_PACK });
    const liveLine = liveVm.latestEventLine ?? '';
    assertCleanPlayerCopy(liveLine, 'R1 P1 real step() pre-pact bench KO');
    expect(liveLine).toContain('结契未果');
    expect(liveLine).toContain('陷入激怒（1层：攻+25%/防+15%）');
    expect(liveLine).toContain('檐鸣兽 力竭退场');
    expect(measureCjkEm(liveLine)).toBeLessThanOrEqual(55);

    // 2. Same turn with 1 pre-pact ally KO AND 1 post-pact ally KO -> surfaces BOTH fainted allies
    const dualOrderVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 61,
        party: {
          ...baseBattle.party,
          members: [mossActive, { ...eaveBench, hp: 0 }, { ...candleBench, hp: 0 }],
        },
        battle: { ...baseBattle.battle!, enemyEnrageStacks: 1 },
        lastEvents: [
          { type: 'unit_fainted', uid: eaveBench.uid, side: 'player' },
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: false,
            chanceBp: 3000,
            enraged: true,
          },
          { type: 'unit_fainted', uid: candleBench.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(dualOrderVm.latestEventLine, 'R1 P1 pre+post pact dual ally KO');
    expect(dualOrderVm.latestEventLine).toContain('结契未果');
    expect(dualOrderVm.latestEventLine).toContain('檐鸣兽、烛烬兽 力竭退场');
  });

  it('[P2-1] resolveAllyFaintLethalCause returns null immediately on unsafe/empty skillId or unknown statusId instead of blaming an earlier non-lethal hit', () => {
    const earlierChipHit: SimEvent = {
      type: 'attack_resolved',
      actorUid: foe0.uid,
      targetUid: mossActive.uid,
      skillId: 'basic_strike',
      damage: 5,
      blockedByShield: 0,
      relation: 'neutral',
      isCrit: false,
    };

    const killingBlowCases: ReadonlyArray<{ readonly label: string; readonly killEv: SimEvent }> = [
      {
        label: 'empty skillId killing blow',
        killEv: {
          type: 'attack_resolved',
          actorUid: foe0.uid,
          targetUid: mossActive.uid,
          skillId: '',
          damage: 25,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
      },
      {
        label: 'unsafe prototype skillId killing blow',
        killEv: {
          type: 'attack_resolved',
          actorUid: foe0.uid,
          targetUid: mossActive.uid,
          skillId: '__proto__',
          damage: 25,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
      },
      {
        label: 'NaN damage malformed killing blow',
        killEv: {
          type: 'attack_resolved',
          actorUid: foe0.uid,
          targetUid: mossActive.uid,
          skillId: 'echo_discharge',
          damage: Number.NaN,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
      },
      {
        label: 'unrecognized statusId killing status_damage',
        killEv: {
          type: 'status_damage',
          targetUid: mossActive.uid,
          statusId: 'unknown_curse' as 'corrode',
          stacks: 2,
          damage: 18,
          blockedByShield: 0,
          remainingHp: 0,
        },
      },
    ];

    for (const tc of killingBlowCases) {
      const vm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 62,
          party: { ...baseBattle.party, members: [{ ...mossActive, hp: 0 }, eaveBench, candleBench] },
          lastEvents: [
            earlierChipHit,
            tc.killEv,
            { type: 'unit_fainted', uid: mossActive.uid, side: 'player' },
          ],
        },
        { content: CONTENT_PACK },
      );
      const line = vm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, `R1 P2-1 ${tc.label}`);
      expect(line, `${tc.label} must degrade to bare KO`).toBe('#62 苔蚀兽 力竭退场');
      expect(line, `${tc.label} must NOT blame earlier non-lethal hit`).not.toContain('基础击');
      expect(line, `${tc.label} must NOT blame earlier 5伤`).not.toContain('5伤');
    }
  });

  it('[P2-2] strips unbalanced brackets/control chars and guards prototype keys on resolved names and pact_resolved.speciesId', () => {
    const customPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species,
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_bracket_ally',
          name: '「邪」影\n兽（甲）',
        },
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_empty_bracket_ally',
          name: '「」\t（）',
        },
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_proto_name_ally',
          name: 'constructor',
        },
      ],
      skills: [
        ...CONTENT_PACK.skills,
        {
          ...CONTENT_PACK.skills[0]!,
          id: 'custom_bracket_skill',
          name: '「碎」刃\r击',
        },
        {
          ...CONTENT_PACK.skills[0]!,
          id: 'custom_proto_name_skill',
          name: '「valueOf」',
        },
      ],
    };

    const countChar = (s: string, ch: string): number => s.split(ch).length - 1;

    // 1. Bracketed + control-char species name and skill name -> stripped cleanly with balanced 「」
    const bracketKoVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 63,
        party: {
          ...baseBattle.party,
          members: [{ ...mossActive, hp: 0, speciesId: 'custom_bracket_ally' }, eaveBench],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foe0.uid,
            targetUid: mossActive.uid,
            skillId: 'custom_bracket_skill',
            damage: 21,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: mossActive.uid, side: 'player' },
        ],
      },
      { content: customPack },
    );
    const bracketLine = bracketKoVm.latestEventLine ?? '';
    assertCleanPlayerCopy(bracketLine, 'R1 P2-2 bracketed ally & skill');
    expect(bracketLine).toBe('#63 邪影兽甲 遭「碎刃击」21 伤 · 力竭退场');
    expect(countChar(bracketLine, '「')).toBe(countChar(bracketLine, '」'));
    expect(bracketLine).not.toMatch(/[\u0000-\u001f\u007f]/);

    // 2. Empty-bracket / prototype-key resolved ally name & prototype-key resolved skill name -> clean fallbacks
    for (const badSpeciesId of ['custom_empty_bracket_ally', 'custom_proto_name_ally', '「__proto__」'] as const) {
      const badNameVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 64,
          party: {
            ...baseBattle.party,
            members: [{ ...mossActive, hp: 0, speciesId: badSpeciesId }, eaveBench],
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foe0.uid,
              targetUid: mossActive.uid,
              skillId: 'basic_strike',
              damage: 5,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            {
              type: 'attack_resolved',
              actorUid: foe0.uid,
              targetUid: mossActive.uid,
              skillId: 'custom_proto_name_skill',
              damage: 24,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            { type: 'unit_fainted', uid: mossActive.uid, side: 'player' },
          ],
        },
        { content: customPack },
      );
      const line = badNameVm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, `R1 P2-2 bad resolved ally/skill (${badSpeciesId})`);
      expect(line).toBe('#64 我方夜兽 力竭退场');
      expect(line).not.toContain('constructor');
      expect(line).not.toContain('__proto__');
      expect(line).not.toContain('valueOf');
      expect(line).not.toContain('基础击');
    }

    // 3. pact_resolved.speciesId hostile prototype keys & bracketed/control-char resolved names
    for (const hostilePactSpeciesId of ['__proto__', 'constructor', 'toString', 'custom_empty_bracket_ally', 'custom_proto_name_ally'] as const) {
      const pactVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 65,
          battle: { ...baseBattle.battle!, enemyEnrageStacks: 1 },
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: hostilePactSpeciesId,
              succeeded: false,
              chanceBp: 3000,
              enraged: true,
            },
          ],
        },
        { content: customPack },
      );
      const line = pactVm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, `R1 P2-2 hostile pact species (${hostilePactSpeciesId})`);
      expect(line).toContain('未知异兽 陷入激怒（1层：攻+25%/防+15%）');
      expect(line).not.toContain('__proto__');
      expect(line).not.toContain('constructor');
      expect(line).not.toContain('toString');
      expect(countChar(line, '「')).toBe(countChar(line, '」'));
    }

    const bracketPactVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 66,
        battle: { ...baseBattle.battle!, enemyEnrageStacks: 1 },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'custom_bracket_ally',
            succeeded: false,
            chanceBp: 3000,
            enraged: true,
          },
        ],
      },
      { content: customPack },
    );
    const bracketPactLine = bracketPactVm.latestEventLine ?? '';
    assertCleanPlayerCopy(bracketPactLine, 'R1 P2-2 bracketed pact species');
    expect(bracketPactLine).toContain('邪影兽甲 陷入激怒（1层：攻+25%/防+15%）');
    expect(bracketPactLine).not.toMatch(/[\u0000-\u001f\u007f]/);
    expect(countChar(bracketPactLine, '「')).toBe(countChar(bracketPactLine, '」'));
  });
});

