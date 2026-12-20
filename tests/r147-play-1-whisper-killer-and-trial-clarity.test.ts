import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE = new RegExp(
  '(?:' +
    [
      '普' + '攻',
      '掉' + '血',
      '集' + '火',
      '面' + '板',
      '构' + '筑',
      '破' + '防',
      '大' + '招',
      '真' + '伤',
      '吃' + '满',
      '遗物' + '池',
      '血' + '线',
      '气血' + '压线',
      '爆发' + '输出',
      '速攻' + '收割',
    ].join('|') +
    ')',
);
const ENG_STAT_RE = new RegExp(
  '\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b',
);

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

function countChar(text: string, ch: string): number {
  return text.split(ch).length - 1;
}

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term in "${s}"`).toBeNull();
  expect(s, `${label}: modern slang in "${s}"`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev in "${s}"`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined in "${s}"`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN in "${s}"`).not.toContain('NaN');
  expect(s, `${label}: leaked Infinity in "${s}"`).not.toContain('Infinity');
  expect(s, `${label}: leaked __proto__ in "${s}"`).not.toContain('__proto__');
  expect(s, `${label}: control chars in "${s}"`).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(countChar(s, '「'), `${label}: balanced 「」 in "${s}"`).toBe(countChar(s, '」'));
  expect(countChar(s, '（'), `${label}: balanced （） in "${s}"`).toBe(countChar(s, '）'));
}

function enterFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'ember_candle' },
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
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
    eliteTrialMode: true,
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

describe('[R158-Play-1] Wave R147-UX: Multi-foe entry companion whisper, fatal killer attribution & elite trial pact source clarity', () => {
  const baseBattle = enterFirstBattle(14701);
  const peachLead = makeCreature('seal_peach', 'foe_peach_front', 'front', {
    hp: 102,
    maxHp: 102,
    shield: 9,
    atk: 15,
    spd: 14,
  });
  const loamCompanion = makeCreature('corrode_loam', 'foe_loam_back', 'back', {
    hp: 104,
    maxHp: 104,
    shield: 6,
    atk: 38,
    spd: 24,
    skillIds: ['corrode_slake'],
  });
  const mossThird = makeCreature('corrode_moss', 'foe_moss_extra', 'back', {
    hp: 76,
    maxHp: 76,
    shield: 0,
  });

  it('1. Real 2-foe CONTENT_PACK battle entry & 桃印兽 + 冢蚀兽 entry name BOTH lead foe and companion (and 3-foe count)', () => {
    // 1a. Real step() 2-enemy battle entry from CONTENT_PACK
    expect(baseBattle.phase).toBe('battle');
    expect(baseBattle.battle!.enemies.length).toBeGreaterThanOrEqual(2);
    const trigEv = baseBattle.lastEvents.find((ev) => ev.type === 'encounter_triggered');
    expect(trigEv?.type).toBe('encounter_triggered');

    const leadSp = CONTENT_PACK.species.find((s) => s.id === baseBattle.battle!.enemies[0]!.speciesId)!;
    const compSp = CONTENT_PACK.species.find((s) => s.id === baseBattle.battle!.enemies[1]!.speciesId)!;

    const hashBefore = stateHash(baseBattle);
    const realEntryVm = projectRunStateToViewModel(baseBattle, { content: CONTENT_PACK });
    expect(stateHash(baseBattle)).toBe(hashBefore);

    const realLine = realEntryVm.latestEventLine ?? '';
    assertCleanPlayerCopy(realLine, 'real 2-foe battle entry');
    expect(realLine).toContain(leadSp.name);
    expect(realLine).toContain(`（同场 ${compSp.name}）`);
    expect(measureCjkEm(realLine)).toBeLessThanOrEqual(55);

    // 1b. Exact R158-Play-1 repro: 桃印兽 (front) + 冢蚀兽 (back) — player-initiated and enemy-initiated
    const peachLoamEntry: RunState = {
      ...baseBattle,
      tick: 957,
      floor: 2,
      battle: {
        ...baseBattle.battle!,
        enemies: [peachLead, loamCompanion],
      },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc_f2_peach_loam',
          speciesId: 'seal_peach',
          tier: 'common',
          initiatedBy: 'player',
        },
      ],
    };
    const playerInitLine =
      projectRunStateToViewModel(peachLoamEntry, { content: CONTENT_PACK }).latestEventLine ?? '';
    assertCleanPlayerCopy(playerInitLine, '桃印兽 + 冢蚀兽 player-initiated entry');
    expect(playerInitLine).toBe('#957 迎面遭遇 桃印兽（同场 冢蚀兽）');

    const enemyInitLine =
      projectRunStateToViewModel(
        {
          ...peachLoamEntry,
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_f2_peach_loam',
              speciesId: 'seal_peach',
              tier: 'common',
              initiatedBy: 'enemy',
            },
          ],
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    assertCleanPlayerCopy(enemyInitLine, '桃印兽 + 冢蚀兽 enemy-initiated entry');
    expect(enemyInitLine).toBe('#957 遭 桃印兽 追袭进入遭遇战（同场 冢蚀兽）');

    // 1c. 3-enemy encounter formats as （同场 冢蚀兽 等 2 兽）
    const trioLine =
      projectRunStateToViewModel(
        {
          ...peachLoamEntry,
          battle: {
            ...peachLoamEntry.battle!,
            enemies: [peachLead, loamCompanion, mossThird],
          },
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    assertCleanPlayerCopy(trioLine, '3-enemy entry');
    expect(trioLine).toBe('#957 迎面遭遇 桃印兽（同场 冢蚀兽 等 2 兽）');
  });

  it('2. Single-enemy battle entry preserves exact 迎面遭遇 / 追袭进入遭遇战 string without 同场', () => {
    const soloEntry: RunState = {
      ...baseBattle,
      tick: 210,
      battle: {
        ...baseBattle.battle!,
        enemies: [peachLead],
      },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc_solo_peach',
          speciesId: 'seal_peach',
          tier: 'common',
          initiatedBy: 'player',
        },
      ],
    };
    const soloPlayerLine =
      projectRunStateToViewModel(soloEntry, { content: CONTENT_PACK }).latestEventLine ?? '';
    assertCleanPlayerCopy(soloPlayerLine, 'solo player-initiated entry');
    expect(soloPlayerLine).toBe('#210 迎面遭遇 桃印兽');
    expect(soloPlayerLine).not.toContain('同场');

    const soloAmbushLine =
      projectRunStateToViewModel(
        {
          ...soloEntry,
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_solo_peach',
              speciesId: 'seal_peach',
              tier: 'common',
              initiatedBy: 'enemy',
            },
          ],
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? '';
    assertCleanPlayerCopy(soloAmbushLine, 'solo enemy-initiated entry');
    expect(soloAmbushLine).toBe('#210 遭 桃印兽 追袭进入遭遇战');
    expect(soloAmbushLine).not.toContain('同场');
  });

  it('3. Real createLiveViewModelSource + step() 2-foe wipe: back-row 冢蚀兽 kills last 烛烬兽 -> gameover whisper names 冢蚀兽 matching settlement.deathCauseName', () => {
    const lastCandle = makeCreature('ember_candle', baseBattle.party.members[0]!.uid, 'front', {
      hp: 8,
      maxHp: 84,
      shield: 2,
      def: 4,
      spd: 6,
      skillIds: ['ember_kindle'],
    });
    const deadBench1 = makeCreature('echo_eave', baseBattle.party.members[1]!.uid, 'back', {
      hp: 0,
      maxHp: 88,
      shield: 0,
    });
    const deadBench2 = makeCreature('corrode_moss', baseBattle.party.members[2]!.uid, 'back', {
      hp: 0,
      maxHp: 82,
      shield: 0,
    });

    const slowPeach = { ...peachLead, spd: 4, atk: 5, skillIds: ['seal_peach_ward'] };
    const lethalLoam = {
      ...loamCompanion,
      spd: 30,
      atk: 45,
      skillIds: ['corrode_slake'],
    };

    let liveState: RunState = {
      ...baseBattle,
      floor: 2,
      tick: 960,
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [lastCandle, deadBench1, deadBench2],
      },
      battle: {
        ...baseBattle.battle!,
        turn: 4,
        enemies: [slowPeach, lethalLoam],
        enemyIntents: [
          {
            actorUid: lethalLoam.uid,
            skillId: 'corrode_slake',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 28,
          },
          {
            actorUid: slowPeach.uid,
            skillId: 'seal_peach_ward',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 8,
          },
        ],
        pactTargetUid: slowPeach.uid,
      },
    };

    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    // Observe active 2-foe battle first so live source caches lastBattleEnemies
    const beforeVm = source.getSnapshot();
    expect(beforeVm.phase).toBe('battle');
    expect(beforeVm.battle?.foes).toHaveLength(2);

    // Step turn: fast back-row 冢蚀兽 strikes and knocks out last 烛烬兽 -> gameover (battle: null)
    liveState = step(liveState, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(liveState.phase).toBe('gameover');
    expect(liveState.battle).toBeNull();

    const lethalEv = liveState.lastEvents.find(
      (ev): ev is Extract<SimEvent, { readonly type: 'attack_resolved' }> =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === lethalLoam.uid &&
        ev.targetUid === lastCandle.uid &&
        ev.damage > 0,
    );
    expect(lethalEv).toBeDefined();
    expect(liveState.lastEvents.some((ev) => ev.type === 'shield_broken')).toBe(true);
    expect(
      liveState.lastEvents.some(
        (ev) => ev.type === 'unit_fainted' && ev.side === 'player' && ev.uid === lastCandle.uid,
      ),
    ).toBe(true);

    const gameoverVm = source.getSnapshot();
    const wipeLine = gameoverVm.latestEventLine ?? '';
    const skillName = CONTENT_PACK.skills.find((s) => s.id === lethalEv!.skillId)!.name;
    assertCleanPlayerCopy(wipeLine, 'live source back-row 冢蚀兽 gameover wipe');
    expect(gameoverVm.settlement?.deathCauseName).toBe('冢蚀兽');
    expect(wipeLine).toContain('烛烬兽');
    expect(wipeLine).toContain(`遭 冢蚀兽「${skillName}」${lethalEv!.damage} 伤 · 全队力竭`);
    expect(wipeLine).not.toContain('护盾碎裂');
    expect(measureCjkEm(wipeLine)).toBeLessThanOrEqual(55);

    // Direct projection WITHOUT lastBattleEnemies falls back gracefully without crashing
    const directNoCacheVm = projectRunStateToViewModel(liveState, { content: CONTENT_PACK });
    const fallbackLine = directNoCacheVm.latestEventLine ?? '';
    assertCleanPlayerCopy(fallbackLine, 'direct gameover without lastBattleEnemies');
    expect(fallbackLine).toContain(`烛烬兽 遭「${skillName}」${lethalEv!.damage} 伤 · 全队力竭`);

    // Direct projection WITH lastBattleEnemies also attributes 冢蚀兽
    const directWithCacheVm = projectRunStateToViewModel(liveState, {
      content: CONTENT_PACK,
      lastBattleEnemies: [slowPeach, lethalLoam],
    });
    expect(directWithCacheVm.latestEventLine).toBe(wipeLine);

    // Non-lethal headline hijack on gameover (failed pact + shield_broken + wipe) also names 冢蚀兽
    const failedPactWipeVm = projectRunStateToViewModel(
      {
        ...liveState,
        tick: 962,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: 'seal_peach',
            succeeded: false,
            chanceBp: 3500,
            enraged: true,
          },
          lethalEv!,
          { type: 'shield_broken', targetUid: lastCandle.uid },
          { type: 'unit_fainted', uid: lastCandle.uid, side: 'player' },
          { type: 'phase_changed', from: 'battle', to: 'gameover' },
        ],
      },
      {
        content: CONTENT_PACK,
        lastBattleEnemies: [slowPeach, lethalLoam],
      },
    );
    const pactWipeLine = failedPactWipeVm.latestEventLine ?? '';
    assertCleanPlayerCopy(pactWipeLine, 'gameover non-lethal headline hijack names 冢蚀兽');
    expect(pactWipeLine).toBe(`#962 遭 冢蚀兽「${skillName}」${lethalEv!.damage}伤 · 全队力竭`);
    expect(pactWipeLine).not.toContain('结契未果');
    expect(pactWipeLine).not.toContain('护盾碎裂');
  });

  it('4. Multi-foe mid-battle companion KO names killer; hostile/self/ally/unknown UIDs, revoked Proxies, sparse arrays & prototype/bracket names fail closed cleanly', () => {
    const [ally0, ally1, ally2] = baseBattle.party.members as [
      CreatureInstance,
      CreatureInstance,
      CreatureInstance,
    ];

    // 4a. Mid-battle 2-foe KO delivered by back-row companion 冢蚀兽 (enemies[1]) -> names 冢蚀兽
    const midBattleCompanionKoState: RunState = {
      ...baseBattle,
      tick: 959,
      party: {
        ...baseBattle.party,
        activeIndex: 1,
        members: [{ ...ally0, hp: 0, shield: 0 }, ally1, ally2],
      },
      battle: {
        ...baseBattle.battle!,
        enemies: [peachLead, loamCompanion],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: loamCompanion.uid,
          targetUid: ally0.uid,
          skillId: 'corrode_slake',
          damage: 18,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
      ],
    };
    const midKoVm = projectRunStateToViewModel(midBattleCompanionKoState, {
      content: CONTENT_PACK,
    });
    const midKoLine = midKoVm.latestEventLine ?? '';
    assertCleanPlayerCopy(midKoLine, 'mid-battle companion 冢蚀兽 KO');
    expect(midKoLine).toBe('#959 烛烬兽 遭 冢蚀兽「腐灰蚀骨」18 伤 · 力竭退场');

    // 4b. Self-hit, friendly-fire ally UID, and unknown UID NEVER attribute an ally or bogus killer name
    for (const [label, badActorUid] of [
      ['self-hit actorUid', ally0.uid],
      ['friendly ally actorUid', ally1.uid],
      ['unknown actorUid', 'ghost_foe_uid'],
      ['prototype actorUid', '__proto__'],
    ] as const) {
      const vm = projectRunStateToViewModel(
        {
          ...midBattleCompanionKoState,
          phase: 'gameover',
          battle: null,
          party: {
            ...midBattleCompanionKoState.party,
            members: [
              { ...ally0, hp: 0, shield: 0 },
              { ...ally1, hp: 0, shield: 0 },
              { ...ally2, hp: 0, shield: 0 },
            ],
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: badActorUid,
              targetUid: ally0.uid,
              skillId: 'corrode_slake',
              damage: 18,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
            { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
          ],
        },
        {
          content: CONTENT_PACK,
          // Even if a hostile/spoofed enemy list mirrors an ally UID, party exclusion wins!
          lastBattleEnemies: [
            peachLead,
            { ...loamCompanion, uid: ally1.uid },
            loamCompanion,
          ],
        },
      );
      const line = vm.latestEventLine ?? '';
      assertCleanPlayerCopy(line, label);
      expect(line, label).toBe('#959 烛烬兽 遭「腐灰蚀骨」18 伤 · 全队力竭');
      expect(line, label).not.toContain('檐鸣兽');
      expect(line, label).not.toContain('ghost_foe_uid');
    }

    // 4c. Revoked Proxy lastBattleEnemies & revoked element inside lastBattleEnemies -> zero crash
    const revokedList = Proxy.revocable<CreatureInstance[]>([peachLead, loamCompanion], {});
    revokedList.revoke();
    const revokedElem = Proxy.revocable<CreatureInstance>({ ...loamCompanion }, {});
    revokedElem.revoke();

    const gameoverBase: RunState = {
      ...baseBattle,
      tick: 963,
      phase: 'gameover',
      battle: null,
      party: {
        ...baseBattle.party,
        members: [{ ...ally0, hp: 0, shield: 0 }],
      },
      stats: { ...baseBattle.stats, deathFloor: 2, deathCause: 'corrode_loam' },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: loamCompanion.uid,
          targetUid: ally0.uid,
          skillId: 'corrode_slake',
          damage: 22,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: ally0.uid, side: 'player' },
      ],
    };

    const revokedListVm = projectRunStateToViewModel(gameoverBase, {
      content: CONTENT_PACK,
      lastBattleEnemies: revokedList.proxy,
    });
    assertCleanPlayerCopy(revokedListVm.latestEventLine, 'revoked Proxy lastBattleEnemies');
    expect(revokedListVm.latestEventLine).toBe('#963 烛烬兽 遭「腐灰蚀骨」22 伤 · 全队力竭');

    const revokedElemVm = projectRunStateToViewModel(gameoverBase, {
      content: CONTENT_PACK,
      lastBattleEnemies: [revokedElem.proxy, loamCompanion],
    });
    assertCleanPlayerCopy(revokedElemVm.latestEventLine, 'revoked Proxy element + valid enemy');
    expect(revokedElemVm.latestEventLine).toBe('#963 烛烬兽 遭 冢蚀兽「腐灰蚀骨」22 伤 · 全队力竭');

    // 4d. Sparse lastBattleEnemies & sparse battle.enemies -> zero crash, accurate resolution
    const sparseLast = new Array<CreatureInstance>(4);
    sparseLast[2] = loamCompanion;
    const sparseGameoverVm = projectRunStateToViewModel(gameoverBase, {
      content: CONTENT_PACK,
      lastBattleEnemies: sparseLast,
    });
    assertCleanPlayerCopy(sparseGameoverVm.latestEventLine, 'sparse lastBattleEnemies gameover');
    expect(sparseGameoverVm.latestEventLine).toBe(
      '#963 烛烬兽 遭 冢蚀兽「腐灰蚀骨」22 伤 · 全队力竭',
    );

    const sparseEntryEnemies = new Array<CreatureInstance>(4);
    sparseEntryEnemies[0] = peachLead;
    sparseEntryEnemies[3] = loamCompanion;
    const sparseEntryVm = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 964,
        battle: { ...baseBattle.battle!, enemies: sparseEntryEnemies },
        lastEvents: [
          {
            type: 'encounter_triggered',
            encounterId: 'enc_sparse',
            speciesId: 'seal_peach',
            tier: 'common',
            initiatedBy: 'player',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(sparseEntryVm.latestEventLine, 'sparse battle.enemies entry');
    expect(sparseEntryVm.latestEventLine).toBe('#964 迎面遭遇 桃印兽（同场 冢蚀兽）');

    // 4e. Prototype keys, unbalanced brackets, control chars & forbidden names in custom ContentPack
    const hostilePack: ContentPack = {
      ...CONTENT_PACK,
      species: [
        ...CONTENT_PACK.species,
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_bracket_killer',
          name: '「凶」冢\n蚀（兽）',
        },
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_empty_bracket_killer',
          name: '「」（）\t\r',
        },
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_proto_killer',
          name: '「constructor」',
        },
        {
          ...CONTENT_PACK.species[0]!,
          id: 'custom_valueof_killer',
          name: 'valueOf',
        },
      ],
    };

    const bracketKillerVm = projectRunStateToViewModel(gameoverBase, {
      content: hostilePack,
      lastBattleEnemies: [
        peachLead,
        { ...loamCompanion, speciesId: 'custom_bracket_killer' },
      ],
    });
    assertCleanPlayerCopy(bracketKillerVm.latestEventLine, 'bracketed killer sanitized');
    expect(bracketKillerVm.latestEventLine).toBe(
      '#963 烛烬兽 遭 凶冢蚀兽「腐灰蚀骨」22 伤 · 全队力竭',
    );

    for (const badSpeciesId of [
      '__proto__',
      'constructor',
      'toString',
      'custom_empty_bracket_killer',
      'custom_proto_killer',
      'custom_valueof_killer',
      'unregistered_species_xyz',
    ] as const) {
      const badKillerVm = projectRunStateToViewModel(gameoverBase, {
        content: hostilePack,
        lastBattleEnemies: [peachLead, { ...loamCompanion, speciesId: badSpeciesId }],
      });
      assertCleanPlayerCopy(badKillerVm.latestEventLine, `hostile killer species=${badSpeciesId}`);
      expect(badKillerVm.latestEventLine).toBe('#963 烛烬兽 遭「腐灰蚀骨」22 伤 · 全队力竭');

      const badCompEntryVm = projectRunStateToViewModel(
        {
          ...baseBattle,
          tick: 965,
          battle: {
            ...baseBattle.battle!,
            enemies: [peachLead, { ...loamCompanion, speciesId: badSpeciesId }],
          },
          lastEvents: [
            {
              type: 'encounter_triggered',
              encounterId: 'enc_bad_comp',
              speciesId: 'seal_peach',
              tier: 'common',
              initiatedBy: 'player',
            },
          ],
        },
        { content: hostilePack },
      );
      assertCleanPlayerCopy(
        badCompEntryVm.latestEventLine,
        `hostile companion species=${badSpeciesId}`,
      );
      expect(badCompEntryVm.latestEventLine).toBe('#965 迎面遭遇 桃印兽');
    }
  });

  it('5. Elite Trial high_bond_sigil attributes pact bonus explicitly to 试炼法则·高契符印 +15%', () => {
    const trialBattle: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        members: baseBattle.party.members.map((m) => ({ ...m, affixes: [] })),
      },
      battle: {
        ...baseBattle.battle!,
        eliteTrialId: 'et_f2_high_bond',
        eliteTrialKind: 'echo_duel',
        eliteTrialRewardKind: 'high_bond_sigil',
      },
    };
    const trialVm = projectRunStateToViewModel(trialBattle, { content: CONTENT_PACK });
    const details = trialVm.battle?.binding?.breakdown.relicAffixBonusDetails;
    expect(details).toBeDefined();
    expect(details).toContain('试炼法则·高契符印 +15%');
    for (const line of details!) {
      assertCleanPlayerCopy(line, 'elite trial pact bonus detail');
    }

    // Negative control: rare_relic trial (0 pact bonus) does NOT emit 试炼法则·高契符印
    const rareTrialVm = projectRunStateToViewModel(
      {
        ...trialBattle,
        battle: {
          ...trialBattle.battle!,
          eliteTrialRewardKind: 'rare_relic',
        },
      },
      { content: CONTENT_PACK },
    );
    const rareDetails = rareTrialVm.battle?.binding?.breakdown.relicAffixBonusDetails ?? [];
    expect(rareDetails.some((d) => d.includes('高契符印'))).toBe(false);
  });

  it('7. [0bacf86a P1-1] bounds 1e7 sparse party.members (< 40ms) and fails closed on revoked party.members Proxy across gameover/settlement/ally-faint whispers', () => {
    const sparseParty10M = new Array<RunState['party']['members'][number]>(10_000_000);
    sparseParty10M[0] = { ...baseBattle.party.members[0]!, uid: 'ally_0', hp: 0 };

    const enemy0 = { ...baseBattle.battle!.enemies[0]!, uid: 'foe_lead', speciesId: 'seal_peach' };

    // Warm up
    projectRunStateToViewModel(baseBattle, { content: CONTENT_PACK });

    // 7a. Sparse 1e7 party.members on gameover settlement + encounter_triggered hijack
    const sparseGameoverHijack: RunState = {
      ...baseBattle,
      phase: 'gameover',
      tick: 970,
      battle: null,
      party: { ...baseBattle.party, members: sparseParty10M },
      lastEvents: [
        {
          type: 'encounter_triggered',
          encounterId: 'enc_sparse_go',
          speciesId: 'seal_peach',
          tier: 'common',
          initiatedBy: 'enemy',
        },
        {
          type: 'attack_resolved',
          actorUid: 'foe_lead',
          targetUid: 'ally_0',
          skillId: 'basic_strike',
          damage: 45,
          blockedByShield: 0,
          isCrit: false,
          relation: 'neutral',
        },
        { type: 'unit_fainted', uid: 'ally_0', side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    const tGo = performance.now();
    const vmGo = projectRunStateToViewModel(sparseGameoverHijack, { content: CONTENT_PACK });
    expect(performance.now() - tGo).toBeLessThan(40);
    expect(vmGo.phase).toBe('gameover');
    expect(vmGo.settlement).not.toBeNull();
    expect(vmGo.latestEventLine).toContain('全队力竭');
    expect(vmGo.latestEventLine).not.toContain('进入遭遇战');

    // 7b. Sparse 1e7 party.members on boss_charge_interrupted gameover
    const sparseBossInterruptGo: RunState = {
      ...sparseGameoverHijack,
      tick: 971,
      lastEvents: [
        {
          type: 'boss_charge_interrupted',
          bossUid: 'foe_lead',
          ultimateId: 'abyss_surge',
          reason: 'shield_break',
          selfDamage: 0,
          weaknessApplied: 0,
          vulnerableApplied: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'foe_lead',
          targetUid: 'ally_0',
          skillId: 'basic_strike',
          damage: 30,
          blockedByShield: 0,
          isCrit: false,
          relation: 'neutral',
        },
        { type: 'unit_fainted', uid: 'ally_0', side: 'player' },
      ],
    };
    const tBossGo = performance.now();
    const vmBossGo = projectRunStateToViewModel(sparseBossInterruptGo, { content: CONTENT_PACK });
    expect(performance.now() - tBossGo).toBeLessThan(40);
    expect(vmBossGo.phase).toBe('gameover');
    expect(vmBossGo.latestEventLine).toContain('全队力竭');

    // 7c. Sparse 1e7 party.members on mid-battle unit_fainted (resolvePartyMemberDisplayName)
    const sparseMidFaint: RunState = {
      ...baseBattle,
      tick: 972,
      party: { ...baseBattle.party, members: sparseParty10M },
      lastEvents: [{ type: 'unit_fainted', uid: 'missing_ally_uid', side: 'player' }],
    };
    const tMid = performance.now();
    const vmMid = projectRunStateToViewModel(sparseMidFaint, { content: CONTENT_PACK });
    expect(performance.now() - tMid).toBeLessThan(40);
    expect(vmMid.phase).toBe('battle');

    // 7d. Revoked party.members Proxy MUST NOT collapse gameover/battle ViewModels or leak encounter_triggered hijack
    const revMembersGo = Proxy.revocable<RunState['party']['members']>(
      [{ ...baseBattle.party.members[0]!, uid: 'ally_0', hp: 0 }],
      {},
    );
    revMembersGo.revoke();
    const revokedGoState: RunState = {
      ...sparseGameoverHijack,
      tick: 973,
      party: { ...baseBattle.party, members: revMembersGo.proxy },
    };
    const vmRevGo = projectRunStateToViewModel(revokedGoState, { content: CONTENT_PACK });
    expect(vmRevGo.phase).toBe('gameover');
    expect(vmRevGo.settlement).not.toBeNull();
    expect(vmRevGo.latestEventLine).toContain('全队力竭');
    expect(vmRevGo.latestEventLine).not.toContain('进入遭遇战');

    const revMembersBattle = Proxy.revocable<RunState['party']['members']>(
      [baseBattle.party.members[0]!],
      {},
    );
    revMembersBattle.revoke();
    const revokedBattleState: RunState = {
      ...baseBattle,
      tick: 974,
      battle: { ...baseBattle.battle!, enemies: [enemy0] },
      party: { ...baseBattle.party, members: revMembersBattle.proxy },
      lastEvents: [{ type: 'unit_fainted', uid: 'ally_0', side: 'player' }],
    };
    const vmRevBattle = projectRunStateToViewModel(revokedBattleState, { content: CONTENT_PACK });
    expect(vmRevBattle.phase).toBe('battle');
    expect(vmRevBattle.battle).not.toBeNull();
  });

  it('8. [0bacf86a P2-1] preserves surviving companion(s) in encounter_triggered whisper when enemies[0] faints on entry (hp <= 0)', () => {
    const templateFoe = baseBattle.battle!.enemies[0]!;
    const deadLead = {
      ...templateFoe,
      uid: 'foe_dead_lead',
      speciesId: 'seal_peach',
      hp: 0,
      maxHp: 80,
      row: 'front' as const,
    };
    const livingComp1 = {
      ...templateFoe,
      uid: 'foe_live_comp1',
      speciesId: 'corrode_loam',
      hp: 100,
      maxHp: 100,
      row: 'back' as const,
    };
    const livingComp2 = {
      ...templateFoe,
      uid: 'foe_live_comp2',
      speciesId: 'corrode_moss',
      hp: 76,
      maxHp: 76,
      row: 'back' as const,
    };
    const livingDupComp = {
      ...templateFoe,
      uid: 'foe_live_dup',
      speciesId: 'seal_peach',
      hp: 80,
      maxHp: 80,
      row: 'back' as const,
    };
    const entryEv = {
      type: 'encounter_triggered' as const,
      encounterId: 'enc_dead_lead',
      speciesId: 'seal_peach',
      tier: 'common' as const,
      initiatedBy: 'player' as const,
    };

    // 2-foe with dead lead -> surviving companion MUST still appear
    const vm2 = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 980,
        battle: { ...baseBattle.battle!, enemies: [deadLead, livingComp1] },
        lastEvents: [entryEv],
      },
      { content: CONTENT_PACK },
    );
    expect(vm2.latestEventLine).toBe('#980 迎面遭遇 桃印兽（同场 冢蚀兽）');

    // 3-foe with dead lead -> first surviving companion (冢蚀兽) + count 2 MUST appear
    const vm3 = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 981,
        battle: { ...baseBattle.battle!, enemies: [deadLead, livingComp1, livingComp2] },
        lastEvents: [entryEv],
      },
      { content: CONTENT_PACK },
    );
    expect(vm3.latestEventLine).toBe('#981 迎面遭遇 桃印兽（同场 冢蚀兽 等 2 兽）');

    // Duplicate-species 2-foe with dead lead -> surviving duplicate companion MUST appear
    const vmDup = projectRunStateToViewModel(
      {
        ...baseBattle,
        tick: 982,
        battle: { ...baseBattle.battle!, enemies: [deadLead, livingDupComp] },
        lastEvents: [entryEv],
      },
      { content: CONTENT_PACK },
    );
    expect(vmDup.latestEventLine).toBe('#982 迎面遭遇 桃印兽（同场 桃印兽）');
  });

  it('6. Enforces hard redlines and strict ../sim/index boundary on src/ui/liveAdapter.ts', () => {
    const adapterSrc = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'), 'utf8');
    expect(adapterSrc).not.toMatch(ENG_STAT_RE);
    expect(adapterSrc).not.toMatch(/:\s*any\b|\bas\s+any\b|@ts-ignore|@ts-expect-error|eslint-disable/);
    expect(adapterSrc).not.toMatch(/\bMath\.random\b|\binnerHTML\b|\b100vh\b|backdrop-filter/);
    expect(adapterSrc).not.toMatch(/#(?:FFFFFF|000000)\b/i);
    expect(adapterSrc).not.toContain('\u2605');
    expect(adapterSrc).not.toContain('掉' + '血');
    expect(adapterSrc).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])/);
    expect(findForbiddenTerm(adapterSrc)).toBeNull();
  });
});
