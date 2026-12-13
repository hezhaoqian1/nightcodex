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
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD|RNG|DPS|EOT)\b/;

function assertCleanWhisper(line: string | null | undefined, label: string): void {
  expect(line, `${label}: expected non-empty whisper`).toBeTruthy();
  const text = line!;
  expect(findForbiddenTerm(text), `${label}: forbidden term in "${text}"`).toBeNull();
  expect(text, `${label}: modern slang in "${text}"`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev in "${text}"`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: leaked undefined in "${text}"`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN in "${text}"`).not.toContain('NaN');
  expect(text, `${label}: leaked Infinity in "${text}"`).not.toContain('Infinity');
  expect(text, `${label}: leaked __proto__ in "${text}"`).not.toContain('__proto__');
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
    battleRewardMode: true,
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
    level: 3,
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

describe('[R127-Play-2][P1] Battle pact_resolved(succeeded:true) whisper priority & hardening', () => {
  const baseBattle = enterFirstBattle(20270145);
  const [ally0, ally1, ally2] = baseBattle.party.members as [
    CreatureInstance,
    CreatureInstance,
    CreatureInstance,
  ];
  const frostElite = makeCreature('seal_rime', 'foe_f3_elite_seal_rime', 'front', {
    hp: 0,
    shield: 0,
  });
  const torchPartner = makeCreature('echo_torch', 'foe_f3_elite_echo_torch', 'back', {
    hp: 64,
    shield: 0,
  });
  const b10T6Battle: RunState = {
    ...baseBattle,
    floor: 3,
    tick: 311,
    battle: {
      ...baseBattle.battle!,
      turn: 6,
      enemies: [frostElite, torchPartner],
      enemyShieldBroken: true,
      brokenEnemyUids: [frostElite.uid, torchPartner.uid],
      pactTargetUid: torchPartner.uid,
    },
  };

  it('B#10 T6 repro (seed=20270145): successful 59% pact on 3F elite 霜印兽 strictly outranks same-turn shield_broken & routine events in BOTH event orders', () => {
    const pactAttemptEv: SimEvent = {
      type: 'pact_attempted',
      speciesId: 'seal_rime',
      targetUid: frostElite.uid,
      chanceBp: 5900,
    };
    const pactSuccessEv: SimEvent = {
      type: 'pact_resolved',
      speciesId: 'seal_rime',
      succeeded: true,
      chanceBp: 5900,
      enraged: false,
    };
    const partnerShieldBreakEv: SimEvent = {
      type: 'shield_broken',
      targetUid: torchPartner.uid,
    };
    const allyShieldBreakEv: SimEvent = {
      type: 'shield_broken',
      targetUid: ally0.uid,
    };
    const frostShieldBreakEv: SimEvent = {
      type: 'shield_broken',
      targetUid: frostElite.uid,
    };
    const routineAttackEv: SimEvent = {
      type: 'attack_resolved',
      actorUid: torchPartner.uid,
      targetUid: ally0.uid,
      skillId: 'basic_strike',
      damage: 11,
      blockedByShield: 5,
      relation: 'neutral',
      isCrit: false,
    };
    const routineWeaknessEv: SimEvent = {
      type: 'weakness_applied',
      targetUid: torchPartner.uid,
      stacks: 1,
      totalWeakness: 1,
    };
    const routineStatusEv: SimEvent = {
      type: 'status_applied',
      targetUid: ally0.uid,
      statusId: 'corrode',
      stacks: 1,
    };

    const orderCases: ReadonlyArray<{
      readonly label: string;
      readonly state: RunState;
      readonly events: readonly SimEvent[];
    }> = [
      {
        label: 'pact_resolved(succeeded) BEFORE partner shield_broken + routine events',
        state: b10T6Battle,
        events: [
          pactAttemptEv,
          pactSuccessEv,
          routineAttackEv,
          allyShieldBreakEv,
          partnerShieldBreakEv,
          routineWeaknessEv,
          routineStatusEv,
        ],
      },
      {
        label: 'shield_broken BEFORE pact_resolved(succeeded) + trailing frost shield_broken',
        state: {
          ...b10T6Battle,
          battle: {
            ...b10T6Battle.battle!,
            enemies: [{ ...frostElite, hp: 32 }, torchPartner],
          },
        },
        events: [
          frostShieldBreakEv,
          partnerShieldBreakEv,
          pactAttemptEv,
          pactSuccessEv,
          frostShieldBreakEv,
          routineAttackEv,
        ],
      },
      {
        label: '2-creature party recruitment (non-codex-only) + trailing shield_broken',
        state: {
          ...b10T6Battle,
          party: { ...b10T6Battle.party, members: [ally0, ally1] },
        },
        events: [pactAttemptEv, pactSuccessEv, partnerShieldBreakEv],
      },
    ];

    for (const tc of orderCases) {
      const candidate: RunState = { ...tc.state, lastEvents: tc.events };
      const hashBefore = stateHash(candidate);
      const vm1 = projectRunStateToViewModel(candidate, { content: CONTENT_PACK });
      const vm2 = projectRunStateToViewModel(candidate, { content: CONTENT_PACK });
      expect(stateHash(candidate), `${tc.label}: pure projection`).toBe(hashBefore);
      expect(vm1.latestEventLine, `${tc.label}: deterministic`).toBe(vm2.latestEventLine);

      const line = vm1.latestEventLine ?? '';
      assertCleanWhisper(line, tc.label);
      expect(line, tc.label).toContain('#311 ');
      expect(line, tc.label).toContain('结契成功！');
      expect(line, tc.label).toContain('霜印兽');
      expect(line, tc.label).toContain('59%');
      expect(line, tc.label).not.toContain('护盾碎裂');
      expect(line, tc.label).not.toContain('破绽大开');
    }
  });

  it('real step() binding of 3F elite 霜印兽 with surviving partner emits 结契成功！ instead of shield_broken', () => {
    const liveFrost = makeCreature('seal_rime', 'foe_live_frost', 'front', {
      hp: 40,
      maxHp: 102,
      shield: 0,
      hostility: 0,
      weakness: 3,
      spd: 5,
    });
    const livePartner = makeCreature('echo_torch', 'foe_live_torch', 'back', {
      hp: 80,
      maxHp: 80,
      shield: 2,
      spd: 4,
      statuses: [{ id: 'corrode', stacks: 3, duration: 3 }],
    });
    const fastParty = [
      { ...ally0, hp: 180, maxHp: 180, spd: 30, shield: 1 },
      { ...ally1, hp: 180, maxHp: 180, spd: 20 },
      { ...ally2, hp: 180, maxHp: 180, spd: 20 },
    ];
    const readyBattle: RunState = {
      ...b10T6Battle,
      party: { ...b10T6Battle.party, activeIndex: 0, members: fastParty },
      battle: {
        ...b10T6Battle.battle!,
        enemies: [liveFrost, livePartner],
        enemyShieldBroken: true,
        brokenEnemyUids: [liveFrost.uid],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: liveFrost.uid,
      },
    };

    let boundState: RunState | null = null;
    for (let offset = 0; offset < 200; offset += 1) {
      const seeded: RunState = {
        ...readyBattle,
        rngState: [
          (readyBattle.rngState[0] + offset * 2654435761) >>> 0,
          (readyBattle.rngState[1] ^ (offset * 2246822519)) >>> 0,
          readyBattle.rngState[2],
          readyBattle.rngState[3],
        ] as const,
      };
      const next = step(
        seeded,
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      if (
        next.phase === 'battle' &&
        next.lastEvents.some((e) => e.type === 'pact_resolved' && e.succeeded)
      ) {
        boundState = next;
        break;
      }
    }
    expect(boundState).not.toBeNull();
    // Partner had 2 shield + 3 corrode -> shield_broken fires at end of the very same turn!
    expect(boundState!.lastEvents.some((e) => e.type === 'shield_broken')).toBe(true);

    const vm = projectRunStateToViewModel(boundState!, { content: CONTENT_PACK });
    const line = vm.latestEventLine ?? '';
    assertCleanWhisper(line, 'real step() 3F elite pact + same-turn shield_broken');
    expect(line).toContain('结契成功！');
    expect(line).toContain('霜印兽');
    expect(line).not.toContain('护盾碎裂');
  });

  it('strictly prioritizes pact_resolved(succeeded:true) over trailing secondary headlines (pact_failed, action_ignored, encounter_triggered)', () => {
    const pactSuccessEv: SimEvent = {
      type: 'pact_resolved',
      speciesId: 'seal_rime',
      succeeded: true,
      chanceBp: 5900,
      enraged: false,
    };

    // 1. Multiple pact events in one turn: succeeded before failed -> succeeded MUST win!
    const multiPactVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        lastEvents: [
          pactSuccessEv,
          {
            type: 'pact_resolved',
            speciesId: 'echo_torch',
            succeeded: false,
            chanceBp: 2500,
            enraged: true,
          },
          { type: 'shield_broken', targetUid: torchPartner.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(multiPactVm.latestEventLine, 'multi-pact succeeded before failed');
    expect(multiPactVm.latestEventLine).toContain('结契成功！');
    expect(multiPactVm.latestEventLine).toContain('霜印兽');
    expect(multiPactVm.latestEventLine).not.toContain('结契未果');
    expect(multiPactVm.latestEventLine).not.toContain('护盾碎裂');

    // 2. Successful pact followed by headline action_ignored -> succeeded MUST win!
    const pactThenIgnoredVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        lastEvents: [
          pactSuccessEv,
          {
            type: 'action_ignored',
            inputType: 'attempt_pact',
            reason: 'pact_condition_invalidated_mid_turn',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(pactThenIgnoredVm.latestEventLine, 'pact succeeded before action_ignored');
    expect(pactThenIgnoredVm.latestEventLine).toContain('结契成功！');
    expect(pactThenIgnoredVm.latestEventLine).not.toContain('结契条件失效');

    // 3. Successful pact followed by encounter_triggered -> succeeded MUST win!
    const pactThenEntryVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        lastEvents: [
          pactSuccessEv,
          {
            type: 'encounter_triggered',
            encounterId: 'enc_stale',
            speciesId: 'seal_rime',
            tier: 'elite',
            initiatedBy: 'player',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(pactThenEntryVm.latestEventLine, 'pact succeeded before encounter_triggered');
    expect(pactThenEntryVm.latestEventLine).toContain('结契成功！');
    expect(pactThenEntryVm.latestEventLine).not.toContain('迎面遭遇');
  });

  it('preserves higher-priority boss headlines (boss_defeated, boss_phase_changed, boss_element_shifted, boss_charge_interrupted) in BOTH event orders', () => {
    const pactSuccessEv: SimEvent = {
      type: 'pact_resolved',
      speciesId: 'seal_rime',
      succeeded: true,
      chanceBp: 5900,
      enraged: false,
    };
    const bossPhaseEv: SimEvent = {
      type: 'boss_phase_changed',
      bossUid: 'boss_f3',
      archetypeId: 'f3_fume',
      fromPhase: 1,
      toPhase: 2,
      shieldGained: 20,
      spdDelta: 2,
    };
    const bossShiftEv: SimEvent = {
      type: 'boss_element_shifted',
      bossUid: 'boss_f3',
      fromElement: 'water',
      toElement: 'wood',
      phase: 2,
    };
    const bossInterruptEv: SimEvent = {
      type: 'boss_charge_interrupted',
      bossUid: 'boss_f3',
      ultimateId: 'fume_blight',
      reason: 'shield_break',
      selfDamage: 24,
      weaknessApplied: 1,
      vulnerableApplied: 1,
      phase: 1,
    };
    const bossDefeatedEv: SimEvent = {
      type: 'boss_defeated',
      bossUid: 'boss_f3',
      archetypeId: 'f3_fume',
      floor: 3,
      finalPhase: 2,
      outcome: 'pacted',
      partyHealAmount: 20,
      relicRewardGranted: false,
    };

    // Both orders: [bossEv, pactSuccessEv] AND [pactSuccessEv, bossEv]
    for (const [label, bossEv, expectedFragment] of [
      ['boss_phase_changed', bossPhaseEv, '镇守转入第 2 阶'],
      ['boss_element_shifted', bossShiftEv, '五行转相'],
      ['boss_charge_interrupted', bossInterruptEv, '打断成功！'],
      ['boss_defeated', bossDefeatedEv, '结契归降'],
    ] as const) {
      const bossFirstVm = projectRunStateToViewModel(
        { ...b10T6Battle, lastEvents: [bossEv, pactSuccessEv, { type: 'shield_broken', targetUid: torchPartner.uid }] },
        { content: CONTENT_PACK },
      );
      const bossSecondVm = projectRunStateToViewModel(
        { ...b10T6Battle, lastEvents: [pactSuccessEv, bossEv, { type: 'shield_broken', targetUid: torchPartner.uid }] },
        { content: CONTENT_PACK },
      );
      assertCleanWhisper(bossFirstVm.latestEventLine, `${label} before pact`);
      assertCleanWhisper(bossSecondVm.latestEventLine, `${label} after pact`);
      expect(bossFirstVm.latestEventLine, `${label} before pact`).toContain(expectedFragment);
      expect(bossSecondVm.latestEventLine, `${label} after pact`).toContain(expectedFragment);
    }
  });

  it('preserves same-turn ally KO (r121), pact_failed (r92), empty party, and sole-creature-fainted contracts', () => {
    // 1. pact_resolved(succeeded:true) + ally KO + shield_broken -> surfaces BOTH 结契成功！ AND ally KO!
    const pactPlusAllyKoVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        party: { ...b10T6Battle.party, members: [{ ...ally0, hp: 0 }, ally1, ally2] },
        lastEvents: [
          { type: 'pact_resolved', speciesId: 'seal_rime', succeeded: true, chanceBp: 5900, enraged: false },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          { type: 'shield_broken', targetUid: torchPartner.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(pactPlusAllyKoVm.latestEventLine, 'pact success + ally KO');
    expect(pactPlusAllyKoVm.latestEventLine).toContain('结契成功！');
    expect(pactPlusAllyKoVm.latestEventLine).toContain('檐鸣兽 力竭退场');
    expect(pactPlusAllyKoVm.latestEventLine).not.toContain('护盾碎裂');

    // 2. pact_failed + shield_broken -> preserves r92 failed-pact priority & quantified enrage
    const pactFailVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        battle: { ...b10T6Battle.battle!, enemyEnrageStacks: 1 },
        lastEvents: [
          { type: 'pact_resolved', speciesId: 'seal_rime', succeeded: false, chanceBp: 5900, enraged: true },
          { type: 'shield_broken', targetUid: ally0.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(pactFailVm.latestEventLine, 'pact failed + shield_broken');
    expect(pactFailVm.latestEventLine).toContain('结契未果（59%）');
    expect(pactFailVm.latestEventLine).toContain('陷入激怒（1层：攻+25%/防+15%）');
    expect(pactFailVm.latestEventLine).not.toContain('护盾碎裂');

    // 3. Empty party + pact_resolved(succeeded:true) + shield_broken -> safe, zero crash
    const emptyPartyVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        party: { ...b10T6Battle.party, activeIndex: 0, members: [] },
        lastEvents: [
          { type: 'pact_resolved', speciesId: 'seal_rime', succeeded: true, chanceBp: 5900, enraged: false },
          { type: 'shield_broken', targetUid: torchPartner.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(emptyPartyVm.latestEventLine, 'empty party pact success');
    expect(emptyPartyVm.latestEventLine).toContain('结契成功！霜印兽');
    expect(emptyPartyVm.latestEventLine).not.toContain('护盾碎裂');

    // 4. Sole creature fainted on gameover turn with pact_resolved(succeeded:true) -> preserves both pact success & 全队力竭
    const soleFaintedGameoverVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        phase: 'gameover',
        battle: null,
        party: { ...b10T6Battle.party, activeIndex: 0, members: [{ ...ally0, hp: 0, shield: 0 }] },
        lastEvents: [
          { type: 'pact_resolved', speciesId: 'seal_rime', succeeded: true, chanceBp: 5900, enraged: false },
          {
            type: 'attack_resolved',
            actorUid: torchPartner.uid,
            targetUid: ally0.uid,
            skillId: 'basic_strike',
            damage: 40,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          { type: 'shield_broken', targetUid: ally0.uid },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(soleFaintedGameoverVm.latestEventLine, 'sole creature fainted gameover + pact success');
    expect(soleFaintedGameoverVm.latestEventLine).toContain('结契成功！霜印兽');
    expect(soleFaintedGameoverVm.latestEventLine).toContain('檐鸣兽 全队力竭');
  });

  it('hardens against corrupted/hostile pact_resolved payloads (non-boolean flags, out-of-range chanceBp, missing/hostile/forbidden speciesId, junk entries)', () => {
    // 1. Non-boolean truthy succeeded:'false' MUST NOT falsely announce 结契成功！
    const fakeTruthySucceededVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        lastEvents: [
          null as unknown as SimEvent,
          'corrupt' as unknown as SimEvent,
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: 'false' as unknown as boolean,
            chanceBp: 5900,
            enraged: 'false' as unknown as boolean,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(fakeTruthySucceededVm.latestEventLine, 'non-boolean succeeded/enraged');
    expect(fakeTruthySucceededVm.latestEventLine).toContain('结契未果');
    expect(fakeTruthySucceededVm.latestEventLine).toContain('挣脱封印');
    expect(fakeTruthySucceededVm.latestEventLine).not.toContain('结契成功');
    expect(fakeTruthySucceededVm.latestEventLine).not.toContain('激怒');

    // 2. Out-of-range & non-finite chanceBp clamped cleanly into 0%..100%
    for (const [rawBp, expectedPct] of [
      [-500, '0%'],
      [25000, '100%'],
      [Number.NaN, '0%'],
      [Number.POSITIVE_INFINITY, '0%'],
    ] as const) {
      const vm = projectRunStateToViewModel(
        {
          ...b10T6Battle,
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: 'seal_rime',
              succeeded: true,
              chanceBp: rawBp,
              enraged: false,
            },
            { type: 'shield_broken', targetUid: torchPartner.uid },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanWhisper(vm.latestEventLine, `clamped chanceBp=${String(rawBp)}`);
      expect(vm.latestEventLine).toContain(`（${expectedPct}）`);
    }

    // 3. Missing / null / prototype / JS-literal / forbidden-term speciesId falls back to 未知异兽
    for (const badSpecies of [
      null,
      undefined,
      '',
      '   ',
      '__proto__',
      'constructor',
      'undefined',
      'NaN',
      'Infinity',
      '精灵',
    ] as const) {
      const vm = projectRunStateToViewModel(
        {
          ...b10T6Battle,
          lastEvents: [
            {
              type: 'pact_resolved',
              speciesId: badSpecies as unknown as string,
              succeeded: true,
              chanceBp: 5900,
              enraged: false,
            },
            { type: 'shield_broken', targetUid: torchPartner.uid },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanWhisper(vm.latestEventLine, `hostile speciesId=${String(badSpecies)}`);
      expect(vm.latestEventLine).toContain('结契成功！未知异兽');
      expect(vm.latestEventLine).not.toContain('护盾碎裂');
    }
  });

  it('[R128-R2 P2-1] keeps vm.battle.recentEvents in strict parity with vm.latestEventLine on corrupted pact_resolved payloads (zero split-brain)', () => {
    // 1. Corrupted truthy string flags + >100% chanceBp: BOTH whisper and recentEvents[0] must report calm fail @ 100%
    const highCorruptVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        battle: { ...b10T6Battle.battle!, enemyEnrageStacks: Number.NaN },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: 'false' as unknown as boolean,
            chanceBp: 25000,
            enraged: 'false' as unknown as boolean,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(highCorruptVm.latestEventLine, 'R2 P2-1 high corrupt whisper');
    expect(highCorruptVm.latestEventLine).toContain('结契未果（100%）');
    expect(highCorruptVm.latestEventLine).toContain('挣脱封印');
    expect(highCorruptVm.latestEventLine).not.toContain('结契成功');
    expect(highCorruptVm.latestEventLine).not.toContain('激怒');
    const highEv = highCorruptVm.battle?.recentEvents[0];
    expect(highEv).toBeDefined();
    expect(highEv?.kind).toBe('bind_fail_rage');
    expect(highEv?.value).toBe(100);
    expect(highEv?.label).toBe('结契失败 · 挣脱封印');
    expect(highEv?.label).not.toContain('结契成功');
    expect(highEv?.label).not.toContain('激怒');

    // 2. Corrupted negative chanceBp + truthy string enraged:'false': BOTH whisper and recentEvents[0] must report calm fail @ 0%
    const lowCorruptVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        battle: { ...b10T6Battle.battle!, enemyEnrageStacks: -4 },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: false,
            chanceBp: -500,
            enraged: 'false' as unknown as boolean,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(lowCorruptVm.latestEventLine, 'R2 P2-1 low corrupt whisper');
    expect(lowCorruptVm.latestEventLine).toContain('结契未果（0%）');
    expect(lowCorruptVm.latestEventLine).toContain('挣脱封印');
    expect(lowCorruptVm.latestEventLine).not.toContain('激怒');
    const lowEv = lowCorruptVm.battle?.recentEvents[0];
    expect(lowEv).toBeDefined();
    expect(lowEv?.kind).toBe('bind_fail_rage');
    expect(lowEv?.value).toBe(0);
    expect(lowEv?.label).toBe('结契失败 · 挣脱封印');
    expect(lowEv?.label).not.toContain('激怒');

    // 3. Genuine enraged fail + malformed enemyEnrageStacks + NaN chanceBp -> clamped 0% & safe enrage label (no crash/NaN)
    const enragedBadStacksVm = projectRunStateToViewModel(
      {
        ...b10T6Battle,
        battle: { ...b10T6Battle.battle!, enemyEnrageStacks: 'corrupt' as unknown as number },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_rime',
            succeeded: false,
            chanceBp: Number.NaN,
            enraged: true,
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanWhisper(enragedBadStacksVm.latestEventLine, 'R2 P2-1 enraged malformed stacks whisper');
    expect(enragedBadStacksVm.latestEventLine).toContain('结契未果（0%）');
    expect(enragedBadStacksVm.latestEventLine).toContain('陷入激怒（攻+25%/防+15%）');
    const enragedEv = enragedBadStacksVm.battle?.recentEvents[0];
    expect(enragedEv).toBeDefined();
    expect(enragedEv?.kind).toBe('bind_fail_rage');
    expect(enragedEv?.value).toBe(0);
    expect(enragedEv?.label).toBe('结契失败 · 激怒（攻+25%/防+15%）');
  });
});
