import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveExploreLatestEventLine } from '../src/scenes/exploreSceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const HUGE_SPARSE_LEN = 10_000_000;
const PARTY_SCAN_CAP = 64;
const ENEMY_SCAN_CAP = 16;
const INDEX_KEY_RE = /^(0|[1-9]\d*)$/;

const STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'seal_inscribe' },
  { speciesId: 'ember_candle' },
];

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const SLANG_RE = new RegExp(
  '(?:\u666e\u653b|\u6389\u8840|\u96c6\u706b|\u9762\u677f|\u6784\u7b51|\u7834\u9632|\u5927\u62db|\u771f\u4f24|\u5403\u6ee1|\u9057\u7269\u6c60|\u8840\u7ebf|\u6c14\u8840\u538b\u7ebf)',
);
const ENG_STAT_RE = new RegExp('\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b');
const FORBIDDEN_STAR = String.fromCharCode(0x2605);
const FORBIDDEN_DROP_BLOOD = '\u6389\u8840';

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(typeof text, `${label}: whisper string`).toBe('string');
  const s = text ?? '';
  expect(s.length, `${label}: non-empty whisper`).toBeGreaterThan(0);
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
  expect(s, `${label}: leaked [object Object]`).not.toContain('[object Object]');
  expect(s, `${label}: forbidden star`).not.toContain(FORBIDDEN_STAR);
  expect(s, `${label}: forbidden drop blood`).not.toContain(FORBIDDEN_DROP_BLOOD);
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

function enterFirstBattle(seed = 20261630): RunState {
  const base = createRun(seed, {
    starterParty: STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  for (const d of DIRS) {
    const ax: number = enc.pos.x - d.dx;
    const ay: number = enc.pos.y - d.dy;
    const idx = ay * base.dungeon.width + ax;
    if (
      ax >= 0 &&
      ax < base.dungeon.width &&
      ay >= 0 &&
      ay < base.dungeon.height &&
      base.dungeon.tiles[idx] !== 'wall'
    ) {
      const positioned: RunState = {
        ...base,
        dungeon: { ...base.dungeon, playerPos: { x: ax, y: ay } },
      };
      const entered = step(positioned, { type: 'move', dir: d.dir }, CONTENT_PACK);
      if (entered.phase === 'battle' && entered.battle !== null) {
        return entered;
      }
    }
  }
  throw new Error('Could not enter battle on Floor 1');
}

function makeUnit(
  template: CreatureInstance,
  speciesId: string,
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  return {
    ...template,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    hp: sp.baseStats.maxHp,
    maxHp: sp.baseStats.maxHp,
    shield: sp.startingShield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    skillIds: [...sp.skillIds],
    ...overrides,
  };
}

interface SparseArraySpy<T> {
  readonly proxy: readonly T[];
  readonly getReadsAtOrAboveCap: () => number;
  readonly getMaxIndexTouched: () => number;
}

function createSparseArraySpy<T>(
  length: number,
  entries: Readonly<Record<number, T>>,
  cap: number,
  failFastOverflow = 256,
): SparseArraySpy<T> {
  const target: T[] = [];
  for (const [k, v] of Object.entries(entries)) {
    target[Number(k)] = v;
  }
  target.length = length;

  let readsAtOrAboveCap = 0;
  let maxIndexTouched = -1;

  const recordTouch = (prop: string | symbol): void => {
    if (typeof prop === 'string' && INDEX_KEY_RE.test(prop)) {
      const idx = Number(prop);
      if (idx > maxIndexTouched) {
        maxIndexTouched = idx;
      }
      if (idx >= cap) {
        readsAtOrAboveCap += 1;
        if (readsAtOrAboveCap > failFastOverflow) {
          throw new Error(
            `UNBOUNDED_SPARSE_SCAN: readsAtOrAbove(${String(cap)})=${String(readsAtOrAboveCap)}, maxIndex=${String(maxIndexTouched)}`,
          );
        }
      }
    }
  };

  const proxy = new Proxy(target, {
    get(t, prop, receiver) {
      recordTouch(prop);
      return Reflect.get(t, prop, receiver);
    },
    has(t, prop) {
      recordTouch(prop);
      return Reflect.has(t, prop);
    },
    getOwnPropertyDescriptor(t, prop) {
      recordTouch(prop);
      return Reflect.getOwnPropertyDescriptor(t, prop);
    },
  });

  return {
    proxy,
    getReadsAtOrAboveCap: () => readsAtOrAboveCap,
    getMaxIndexTouched: () => maxIndexTouched,
  };
}

describe('[R163-Play-3] Battle whisper unit attribution for status_damage & attack_resolved', () => {
  const baseBattle = enterFirstBattle(20261630);
  const allyActive = baseBattle.party.members[0]!; // 檐鸣兽 (echo_eave)
  const allyBenchInscribe = baseBattle.party.members[1]!; // 铭印兽 (seal_inscribe)
  const allyBenchEmber = baseBattle.party.members[2]!; // 烛烬兽 (ember_candle)
  const foeTpl = baseBattle.battle!.enemies[0]!;
  const foeSalt = makeUnit(foeTpl, 'corrode_salt', { uid: 'foe_salt_0', row: 'front' });
  const foeKiln = makeUnit(foeTpl, 'ember_kiln', { uid: 'foe_kiln_1', row: 'back' });

  const battleState: RunState = {
    ...baseBattle,
    party: {
      ...baseBattle.party,
      activeIndex: 0,
      members: [allyActive, allyBenchInscribe, allyBenchEmber],
    },
    battle: {
      ...baseBattle.battle!,
      enemies: [foeSalt, foeKiln],
    },
  };

  describe('1. status_damage whispers name active allies, bench allies, and enemies clearly', () => {
    it('attributes active ally corrode status_damage across shield-only, split, and direct-health variants', () => {
      const cases: readonly {
        readonly label: string;
        readonly tick: number;
        readonly ev: SimEvent;
        readonly expected: string;
      }[] = [
        {
          label: 'active ally corrode shield-only',
          tick: 101,
          ev: {
            type: 'status_damage',
            targetUid: allyActive.uid,
            statusId: 'corrode',
            stacks: 3,
            damage: 0,
            blockedByShield: 4,
            remainingHp: allyActive.hp,
          },
          expected: '#101 我方「檐鸣兽」蚀渊侵蚀发作（3 层）· 削减护盾 4',
        },
        {
          label: 'active ally corrode split',
          tick: 102,
          ev: {
            type: 'status_damage',
            targetUid: allyActive.uid,
            statusId: 'corrode',
            stacks: 3,
            damage: 5,
            blockedByShield: 2,
            remainingHp: Math.max(1, allyActive.hp - 5),
          },
          expected: '#102 我方「檐鸣兽」蚀渊侵蚀发作（3 层）· 损血 5（盾吸收 2）',
        },
        {
          label: 'active ally corrode direct health',
          tick: 103,
          ev: {
            type: 'status_damage',
            targetUid: allyActive.uid,
            statusId: 'corrode',
            stacks: 3,
            damage: 7,
            blockedByShield: 0,
            remainingHp: Math.max(1, allyActive.hp - 7),
          },
          expected: '#103 我方「檐鸣兽」蚀渊侵蚀发作（3 层）· 持续损血 7',
        },
      ];

      for (const tc of cases) {
        const vm = projectRunStateToViewModel(
          { ...battleState, tick: tc.tick, lastEvents: [tc.ev] },
          { content: CONTENT_PACK },
        );
        assertCleanPlayerCopy(vm.latestEventLine, tc.label);
        expect(vm.latestEventLine, tc.label).toBe(tc.expected);
        expect(measureCjkEm(vm.latestEventLine!), tc.label).toBeLessThanOrEqual(55);
      }
    });

    it('attributes bench ally corrode & ember_recoil status_damage with bench cue and exact species name (16780 铭印兽 repro)', () => {
      const benchCorrodeDirect = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 109,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: allyBenchInscribe.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 7,
              blockedByShield: 0,
              remainingHp: Math.max(1, allyBenchInscribe.hp - 7),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(benchCorrodeDirect.latestEventLine, 'bench 铭印兽 corrode direct');
      expect(benchCorrodeDirect.latestEventLine).toBe(
        '#109 我方替补「铭印兽」蚀渊侵蚀发作（3 层）· 持续损血 7',
      );

      const benchCorrodeSplit = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 110,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: allyBenchInscribe.uid,
              statusId: 'corrode',
              stacks: 2,
              damage: 4,
              blockedByShield: 3,
              remainingHp: Math.max(1, allyBenchInscribe.hp - 4),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(benchCorrodeSplit.latestEventLine, 'bench 铭印兽 corrode split');
      expect(benchCorrodeSplit.latestEventLine).toBe(
        '#110 我方替补「铭印兽」蚀渊侵蚀发作（2 层）· 损血 4（盾吸收 3）',
      );

      const benchCorrodeShield = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 111,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: allyBenchInscribe.uid,
              statusId: 'corrode',
              stacks: 1,
              damage: 0,
              blockedByShield: 3,
              remainingHp: allyBenchInscribe.hp,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(benchCorrodeShield.latestEventLine, 'bench 铭印兽 corrode shield');
      expect(benchCorrodeShield.latestEventLine).toBe(
        '#111 我方替补「铭印兽」蚀渊侵蚀发作（1 层）· 削减护盾 3',
      );

      const activeRecoil = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 112,
          party: { ...battleState.party, activeIndex: 2 },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: allyBenchEmber.uid,
              statusId: 'ember_recoil',
              stacks: 1,
              damage: 6,
              blockedByShield: 0,
              remainingHp: Math.max(1, allyBenchEmber.hp - 6),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(activeRecoil.latestEventLine, 'active 烛烬兽 ember_recoil');
      expect(activeRecoil.latestEventLine).toBe('#112 我方「烛烬兽」残薪燃血消耗 -6 气血');

      const benchRecoil = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 113,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: allyBenchEmber.uid,
              statusId: 'ember_recoil',
              stacks: 1,
              damage: 4,
              blockedByShield: 0,
              remainingHp: Math.max(1, allyBenchEmber.hp - 4),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(benchRecoil.latestEventLine, 'bench 烛烬兽 ember_recoil');
      expect(benchRecoil.latestEventLine).toBe('#113 我方替补「烛烬兽」残薪燃血消耗 -4 气血');
    });

    it('attributes enemy corrode & ember_recoil status_damage with exact enemy species name', () => {
      const enemyCorrode = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 114,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 9,
              blockedByShield: 0,
              remainingHp: Math.max(1, foeSalt.hp - 9),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(enemyCorrode.latestEventLine, 'enemy 盐蚀兽 corrode');
      expect(enemyCorrode.latestEventLine).toBe(
        '#114 敌兽「盐蚀兽」蚀渊侵蚀发作（3 层）· 持续损血 9',
      );

      const enemyCorrodeSplit = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 115,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 2,
              damage: 4,
              blockedByShield: 2,
              remainingHp: Math.max(1, foeSalt.hp - 4),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(enemyCorrodeSplit.latestEventLine, 'enemy 盐蚀兽 corrode split');
      expect(enemyCorrodeSplit.latestEventLine).toBe(
        '#115 敌兽「盐蚀兽」蚀渊侵蚀发作（2 层）· 损血 4（盾吸收 2）',
      );

      const enemyRecoil = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 116,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeKiln.uid,
              statusId: 'ember_recoil',
              stacks: 1,
              damage: 5,
              blockedByShield: 0,
              remainingHp: Math.max(1, foeKiln.hp - 5),
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(enemyRecoil.latestEventLine, 'enemy 窑烬兽 ember_recoil');
      expect(enemyRecoil.latestEventLine).toBe('#116 敌兽「窑烬兽」残薪燃血消耗 -5 气血');

      const zeroDot = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 117,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 1,
              damage: 0,
              blockedByShield: 0,
              remainingHp: foeSalt.hp,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      expect(zeroDot.latestEventLine).toBeNull();
    });
  });

  describe('2. attack_resolved whispers name actor and target for echo_discharge & regular skills', () => {
    it('attributes echo_discharge (余响回击) for shield-only, split, and direct damage across both sides', () => {
      const playerEchoShield = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 44,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: foeSalt.uid,
              skillId: 'echo_discharge',
              damage: 0,
              blockedByShield: 2,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(playerEchoShield.latestEventLine, 'player->enemy echo shield-only');
      expect(playerEchoShield.latestEventLine).toBe(
        '#44 我方「檐鸣兽」→ 敌兽「盐蚀兽」：余响回击 削减护盾 2',
      );
      expect(playerEchoShield.latestEventLine).toContain('余响回击 削减护盾 2');

      const playerEchoDmg = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 141,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: foeSalt.uid,
              skillId: 'echo_discharge',
              damage: 4,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(playerEchoDmg.latestEventLine, 'player->enemy echo damage');
      expect(playerEchoDmg.latestEventLine).toBe(
        '#141 我方「檐鸣兽」→ 敌兽「盐蚀兽」：余响回击 造成 4 伤',
      );

      const enemyEchoToBench = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 142,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeSalt.uid,
              targetUid: allyBenchInscribe.uid,
              skillId: 'echo_discharge',
              damage: 4,
              blockedByShield: 2,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(enemyEchoToBench.latestEventLine, 'enemy->bench echo split');
      expect(enemyEchoToBench.latestEventLine).toBe(
        '#142 敌兽「盐蚀兽」→ 我方替补「铭印兽」：余响回击 造成 4 伤（盾吸收 2）',
      );
    });

    it('attributes regular skills for player->enemy, enemy->player, relations, and partial-UID fallbacks', () => {
      const playerHit = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 143,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: foeSalt.uid,
              skillId: 'basic_strike',
              damage: 14,
              blockedByShield: 0,
              relation: 'advantage',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(playerHit.latestEventLine, 'player->enemy basic_strike advantage');
      expect(playerHit.latestEventLine).toBe(
        '#143 我方「檐鸣兽」→ 敌兽「盐蚀兽」：基础击 造成 14 伤（克制）',
      );

      const enemyHit = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 144,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeKiln.uid,
              targetUid: allyActive.uid,
              skillId: 'basic_strike',
              damage: 6,
              blockedByShield: 3,
              relation: 'disadvantage',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(enemyHit.latestEventLine, 'enemy->player basic_strike disadvantage');
      expect(enemyHit.latestEventLine).toBe(
        '#144 敌兽「窑烬兽」→ 我方「檐鸣兽」：基础击 造成 6 伤（盾吸收 3）（受阻）',
      );

      // Only actor resolved
      const actorOnly = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 145,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: 'missing_target_uid',
              skillId: 'basic_strike',
              damage: 10,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(actorOnly.latestEventLine, 'actor-only fallback');
      expect(actorOnly.latestEventLine).toBe('#145 我方「檐鸣兽」：基础击 造成 10 伤');

      // Only target resolved (e.g. gameover where state.battle is null)
      const targetOnly = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 146,
          phase: 'gameover',
          battle: null,
          party: {
            ...battleState.party,
            members: battleState.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
          },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeSalt.uid,
              targetUid: allyActive.uid,
              skillId: 'basic_strike',
              damage: 25,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(targetOnly.latestEventLine, 'target-only fallback');
      expect(targetOnly.latestEventLine).toBe('#146 命中我方「檐鸣兽」：基础击 造成 25 伤');
    });
  });

  describe('3. Fallbacks, revoked Proxies, throwing getters, single-read, and 10M sparse array DoS caps', () => {
    it('falls back cleanly to previous format when UIDs are missing, unmatched, or speciesIds are poisoned', () => {
      const unknownStatus = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 150,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: 'nonexistent_uid',
              statusId: 'corrode',
              stacks: 3,
              damage: 7,
              blockedByShield: 0,
              remainingHp: 10,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(unknownStatus.latestEventLine, 'unmatched status_damage fallback');
      expect(unknownStatus.latestEventLine).toBe('#150 蚀渊侵蚀发作（3 层）· 持续损血 7');

      const unknownRecoil = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 151,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: '',
              statusId: 'ember_recoil',
              stacks: 1,
              damage: 5,
              blockedByShield: 0,
              remainingHp: 12,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(unknownRecoil.latestEventLine, 'empty uid ember_recoil fallback');
      expect(unknownRecoil.latestEventLine).toBe('#151 残薪燃血消耗 -5 气血');

      const unknownAttack = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 152,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: 'ghost_actor',
              targetUid: 'ghost_target',
              skillId: 'echo_discharge',
              damage: 0,
              blockedByShield: 2,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(unknownAttack.latestEventLine, 'unmatched attack_resolved fallback');
      expect(unknownAttack.latestEventLine).toBe('#152 余响回击 削减护盾 2');

      // Poisoned speciesId ('__proto__', raw unknown internal ID) must NOT leak into whisper
      const poisonedFoe: CreatureInstance = {
        ...foeSalt,
        uid: 'foe_poisoned',
        speciesId: '__proto__',
      };
      const rawUnknownFoe: CreatureInstance = {
        ...foeKiln,
        uid: 'foe_raw_unknown',
        speciesId: 'raw_internal_species_xyz',
      };
      const poisonedState: RunState = {
        ...battleState,
        tick: 153,
        battle: { ...battleState.battle!, enemies: [poisonedFoe, rawUnknownFoe] },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: poisonedFoe.uid,
            statusId: 'corrode',
            stacks: 2,
            damage: 5,
            blockedByShield: 0,
            remainingHp: 10,
          },
        ],
      };
      const poisonedVm = projectRunStateToViewModel(poisonedState, { content: CONTENT_PACK });
      assertCleanPlayerCopy(poisonedVm.latestEventLine, 'poisoned __proto__ species fallback');
      expect(poisonedVm.latestEventLine).toBe('#153 蚀渊侵蚀发作（2 层）· 持续损血 5');

      const rawUnknownVm = projectRunStateToViewModel(
        {
          ...poisonedState,
          tick: 154,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: rawUnknownFoe.uid,
              targetUid: poisonedFoe.uid,
              skillId: 'echo_discharge',
              damage: 4,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(rawUnknownVm.latestEventLine, 'raw unknown species fallback');
      expect(rawUnknownVm.latestEventLine).toBe('#154 余响回击 造成 4 伤');
    });

    it('survives revoked Proxies and throwing getters on event UIDs, party.members, and battle.enemies', () => {
      const revokedUid = Proxy.revocable({ id: 'x' }, {});
      revokedUid.revoke();
      const revokedArray = Proxy.revocable<CreatureInstance[]>([], {});
      revokedArray.revoke();
      const revokedUnit = Proxy.revocable<CreatureInstance>({ ...foeSalt }, {});
      revokedUnit.revoke();

      // 1. Throwing getter on ev.targetUid (status_damage) -> graceful fallback, zero throw
      const throwingStatusEv = {
        type: 'status_damage',
        statusId: 'corrode',
        stacks: 3,
        damage: 7,
        blockedByShield: 0,
        remainingHp: 10,
      } as Record<string, unknown>;
      Object.defineProperty(throwingStatusEv, 'targetUid', {
        enumerable: true,
        get() {
          throw new Error('HOSTILE_TARGET_UID_GETTER');
        },
      });
      const vmThrowStatus = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 160,
          lastEvents: [throwingStatusEv as unknown as SimEvent],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(vmThrowStatus.latestEventLine, 'throwing targetUid status_damage');
      expect(vmThrowStatus.latestEventLine).toBe('#160 蚀渊侵蚀发作（3 层）· 持续损血 7');

      // 2. Throwing getters on ev.actorUid / ev.targetUid (attack_resolved) -> graceful fallback
      const throwingAtkEv = {
        type: 'attack_resolved',
        skillId: 'echo_discharge',
        damage: 4,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      } as Record<string, unknown>;
      Object.defineProperty(throwingAtkEv, 'actorUid', {
        enumerable: true,
        get() {
          throw new Error('HOSTILE_ACTOR_UID_GETTER');
        },
      });
      Object.defineProperty(throwingAtkEv, 'targetUid', {
        enumerable: true,
        get() {
          return revokedUid.proxy;
        },
      });
      const vmThrowAtk = projectRunStateToViewModel(
        {
          ...battleState,
          tick: 161,
          lastEvents: [throwingAtkEv as unknown as SimEvent],
        },
        { content: CONTENT_PACK },
      );
      assertCleanPlayerCopy(vmThrowAtk.latestEventLine, 'throwing actorUid/revoked targetUid attack');
      expect(vmThrowAtk.latestEventLine).toBe('#161 余响回击 造成 4 伤');

      // 3. Revoked Proxy in party.members & battle.enemies elements -> skips revoked element and resolves live sibling
      const mixedRevokedState: RunState = {
        ...battleState,
        tick: 162,
        party: {
          ...battleState.party,
          members: [revokedUnit.proxy, allyBenchInscribe],
        },
        battle: {
          ...battleState.battle!,
          enemies: [revokedUnit.proxy, foeSalt],
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: allyBenchInscribe.uid,
            targetUid: foeSalt.uid,
            skillId: 'echo_discharge',
            damage: 4,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
        ],
      };
      const vmMixedRevoked = projectRunStateToViewModel(mixedRevokedState, {
        content: CONTENT_PACK,
      });
      assertCleanPlayerCopy(vmMixedRevoked.latestEventLine, 'revoked sibling element resilience');
      expect(vmMixedRevoked.latestEventLine).toBe(
        '#162 我方替补「铭印兽」→ 敌兽「盐蚀兽」：余响回击 造成 4 伤',
      );

      // 4. Revoked Proxy for whole party.members and battle.enemies arrays -> zero throw + fallback
      const revokedListsState: RunState = {
        ...battleState,
        tick: 163,
        party: {
          ...battleState.party,
          members: revokedArray.proxy,
        },
        battle: {
          ...battleState.battle!,
          enemies: revokedArray.proxy,
        },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: allyBenchInscribe.uid,
            statusId: 'corrode',
            stacks: 3,
            damage: 7,
            blockedByShield: 0,
            remainingHp: 5,
          },
        ],
      };
      const vmRevokedLists = projectRunStateToViewModel(revokedListsState, {
        content: CONTENT_PACK,
      });
      assertCleanPlayerCopy(vmRevokedLists.latestEventLine, 'revoked party/enemies lists fallback');
      expect(vmRevokedLists.latestEventLine).toBe('#163 蚀渊侵蚀发作（3 层）· 持续损血 7');
    });

    it('stays O(1) bounded (< 20ms, 0 reads >= cap) on 10,000,000-length sparse party.members and battle.enemies', () => {
      // Warm up content index, Proxy IC, and JIT before timing
      const warmPartySpy = createSparseArraySpy<CreatureInstance>(
        4,
        { 0: allyActive, 1: allyBenchInscribe },
        PARTY_SCAN_CAP,
      );
      const warmEnemySpy = createSparseArraySpy<CreatureInstance>(
        4,
        { 0: foeSalt },
        ENEMY_SCAN_CAP,
      );
      for (let w = 0; w < 3; w += 1) {
        projectRunStateToViewModel(
          {
            ...battleState,
            tick: 165 + w,
            party: { ...battleState.party, members: warmPartySpy.proxy },
            battle: { ...battleState.battle!, enemies: warmEnemySpy.proxy },
            lastEvents: [
              {
                type: 'attack_resolved',
                actorUid: allyActive.uid,
                targetUid: foeSalt.uid,
                skillId: 'echo_discharge',
                damage: 4,
                blockedByShield: 0,
                relation: 'neutral',
                isCrit: false,
              },
            ],
          },
          { content: CONTENT_PACK },
        );
      }

      const partySpy = createSparseArraySpy<CreatureInstance>(
        HUGE_SPARSE_LEN,
        { 0: allyActive, 1: allyBenchInscribe },
        PARTY_SCAN_CAP,
      );
      const enemySpy = createSparseArraySpy<CreatureInstance>(
        HUGE_SPARSE_LEN,
        { 0: foeSalt },
        ENEMY_SCAN_CAP,
      );

      const sparseStatusState: RunState = {
        ...battleState,
        tick: 170,
        party: { ...battleState.party, members: partySpy.proxy },
        battle: { ...battleState.battle!, enemies: enemySpy.proxy },
        lastEvents: [
          {
            type: 'status_damage',
            targetUid: 'unmatched_forces_full_bounded_scan',
            statusId: 'corrode',
            stacks: 3,
            damage: 7,
            blockedByShield: 0,
            remainingHp: 12,
          },
        ],
      };

      const t0 = performance.now();
      const statusVm = projectRunStateToViewModel(sparseStatusState, { content: CONTENT_PACK });
      const statusMs = performance.now() - t0;

      expect(partySpy.getReadsAtOrAboveCap()).toBe(0);
      expect(enemySpy.getReadsAtOrAboveCap()).toBe(0);
      expect(partySpy.getMaxIndexTouched()).toBeLessThan(PARTY_SCAN_CAP);
      expect(enemySpy.getMaxIndexTouched()).toBeLessThan(ENEMY_SCAN_CAP);
      expect(statusMs).toBeLessThan(20);
      expect(statusVm.latestEventLine).toBe('#170 蚀渊侵蚀发作（3 层）· 持续损血 7');

      const partySpyAtk = createSparseArraySpy<CreatureInstance>(
        HUGE_SPARSE_LEN,
        { 0: allyActive, 1: allyBenchInscribe },
        PARTY_SCAN_CAP,
      );
      const enemySpyAtk = createSparseArraySpy<CreatureInstance>(
        HUGE_SPARSE_LEN,
        { 0: foeSalt },
        ENEMY_SCAN_CAP,
      );
      const sparseAttackState: RunState = {
        ...battleState,
        tick: 171,
        party: { ...battleState.party, members: partySpyAtk.proxy },
        battle: { ...battleState.battle!, enemies: enemySpyAtk.proxy },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: 'unmatched_actor',
            targetUid: 'unmatched_target',
            skillId: 'echo_discharge',
            damage: 4,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
        ],
      };

      const t1 = performance.now();
      const atkVm = projectRunStateToViewModel(sparseAttackState, { content: CONTENT_PACK });
      const atkMs = performance.now() - t1;

      expect(partySpyAtk.getReadsAtOrAboveCap()).toBe(0);
      expect(enemySpyAtk.getReadsAtOrAboveCap()).toBe(0);
      expect(partySpyAtk.getMaxIndexTouched()).toBeLessThan(PARTY_SCAN_CAP);
      expect(enemySpyAtk.getMaxIndexTouched()).toBeLessThan(ENEMY_SCAN_CAP);
      expect(atkMs).toBeLessThan(20);
      expect(atkVm.latestEventLine).toBe('#171 余响回击 造成 4 伤');
    });

    it('single-reads event actorUid/targetUid in formatWhisperForEvent without double-reading hostile getters', () => {
      const exploreBase = createRun(20261632, { starterParty: STARTERS, content: CONTENT_PACK });
      const ally0 = exploreBase.party.members[0]!;
      const ally1 = exploreBase.party.members[1]!;

      let statusUidReads = 0;
      const singleReadStatusEv: Record<string, unknown> = {
        type: 'status_damage',
        statusId: 'corrode',
        stacks: 3,
        damage: 7,
        blockedByShield: 0,
        remainingHp: 10,
      };
      Object.defineProperty(singleReadStatusEv, 'targetUid', {
        enumerable: true,
        get() {
          statusUidReads += 1;
          return statusUidReads === 1 ? ally1.uid : 'mutated_second_read';
        },
      });
      const statusVm = projectRunStateToViewModel(
        {
          ...exploreBase,
          tick: 175,
          lastEvents: [singleReadStatusEv as unknown as SimEvent],
        },
        { content: CONTENT_PACK },
      );
      expect(statusUidReads).toBe(1);
      expect(statusVm.latestEventLine).toBe(
        '#175 我方替补「铭印兽」蚀渊侵蚀发作（3 层）· 持续损血 7',
      );

      let atkActorReads = 0;
      let atkTargetReads = 0;
      const singleReadAtkEv: Record<string, unknown> = {
        type: 'attack_resolved',
        skillId: 'echo_discharge',
        damage: 4,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      };
      Object.defineProperty(singleReadAtkEv, 'actorUid', {
        enumerable: true,
        get() {
          atkActorReads += 1;
          return atkActorReads === 1 ? ally0.uid : 'mutated_actor';
        },
      });
      Object.defineProperty(singleReadAtkEv, 'targetUid', {
        enumerable: true,
        get() {
          atkTargetReads += 1;
          return atkTargetReads === 1 ? ally1.uid : 'mutated_target';
        },
      });
      const atkVm = projectRunStateToViewModel(
        {
          ...exploreBase,
          tick: 176,
          lastEvents: [singleReadAtkEv as unknown as SimEvent],
        },
        { content: CONTENT_PACK },
      );
      expect(atkActorReads).toBe(1);
      expect(atkTargetReads).toBe(1);
      expect(atkVm.latestEventLine).toBe(
        '#176 我方「檐鸣兽」→ 我方替补「铭印兽」：余响回击 造成 4 伤',
      );
    });
  });

  describe('4. exploreSceneHelpers.ts STALE_COMBAT_WHISPER_RE compatibility', () => {
    it('matches all attributed status_damage and shield-only attack_resolved whispers and clears stale explore whispers', () => {
      const helpersSrc = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/scenes/exploreSceneHelpers.ts'),
        'utf8',
      );
      const match = /const STALE_COMBAT_WHISPER_RE\s*=\s*\/((?:\\\/|[^/\n])+)\//.exec(helpersSrc);
      expect(match).not.toBeNull();
      const staleRe = new RegExp(match![1]!);

      const whispersToCheck: readonly string[] = [
        projectRunStateToViewModel(
          {
            ...battleState,
            tick: 180,
            lastEvents: [
              {
                type: 'status_damage',
                targetUid: allyBenchInscribe.uid,
                statusId: 'corrode',
                stacks: 3,
                damage: 7,
                blockedByShield: 0,
                remainingHp: 12,
              },
            ],
          },
          { content: CONTENT_PACK },
        ).latestEventLine!,
        projectRunStateToViewModel(
          {
            ...battleState,
            tick: 181,
            lastEvents: [
              {
                type: 'status_damage',
                targetUid: allyBenchEmber.uid,
                statusId: 'ember_recoil',
                stacks: 1,
                damage: 5,
                blockedByShield: 0,
                remainingHp: 15,
              },
            ],
          },
          { content: CONTENT_PACK },
        ).latestEventLine!,
        projectRunStateToViewModel(
          {
            ...battleState,
            tick: 182,
            lastEvents: [
              {
                type: 'attack_resolved',
                actorUid: allyActive.uid,
                targetUid: foeSalt.uid,
                skillId: 'echo_discharge',
                damage: 0,
                blockedByShield: 2,
                relation: 'neutral',
                isCrit: false,
              },
            ],
          },
          { content: CONTENT_PACK },
        ).latestEventLine!,
      ];

      const exploreState: RunState = {
        ...createRun(20261631, { starterParty: STARTERS, content: CONTENT_PACK }),
        phase: 'explore',
        battle: null,
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'explore' }],
      };

      for (const line of whispersToCheck) {
        expect(line, `expected attributed whisper for "${line}"`).toMatch(/我方(?:替补)?「|敌兽「/);
        expect(staleRe.test(line), `STALE_COMBAT_WHISPER_RE must match "${line}"`).toBe(true);
        const resolved = resolveExploreLatestEventLine(exploreState, line);
        expect(resolved, `resolveExploreLatestEventLine must suppress stale "${line}"`).not.toBe(
          line,
        );
      }
    });
  });

  describe('6. [60b09b00 R1] Hostile content.species, 未知异兽 filter, lastBattleEnemies fallback & real step() E2E', () => {
    it('[P1-1] throwing, mid-call revoked, and double-read content.species.name never wipe status_damage or attack_resolved whispers to null', () => {
      const base = enterFirstBattle(20261636);
      const allyActive = base.party.members[0]!;
      const foeSalt: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_p1_salt',
        speciesId: 'corrode_salt',
      };
      const baseSpecies = CONTENT_PACK.species.find((s) => s.id === 'corrode_salt')!;

      // (a) Throwing `name` getter on content.species entry
      const throwingSpecies = Object.defineProperty(
        { ...baseSpecies },
        'name',
        {
          enumerable: true,
          configurable: true,
          get(): string {
            throw new Error('BOOM_SPECIES_NAME');
          },
        },
      );
      const throwingPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          throwingSpecies as unknown as ContentPack['species'][number],
          ...CONTENT_PACK.species.filter((s) => s.id !== 'corrode_salt'),
        ],
      };

      const statusVm = projectRunStateToViewModel(
        {
          ...base,
          tick: 210,
          battle: { ...base.battle!, enemies: [foeSalt] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 7,
              blockedByShield: 0,
              remainingHp: 50,
            },
          ],
        },
        { content: throwingPack },
      );
      expect(statusVm.latestEventLine).toBe('#210 敌兽「盐蚀兽」蚀渊侵蚀发作（3 层）· 持续损血 7');

      const atkVm = projectRunStateToViewModel(
        {
          ...base,
          tick: 211,
          battle: { ...base.battle!, enemies: [foeSalt] },
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: allyActive.uid,
              targetUid: foeSalt.uid,
              skillId: 'echo_discharge',
              damage: 0,
              blockedByShield: 2,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: throwingPack },
      );
      expect(atkVm.latestEventLine).toBe('#211 我方「檐鸣兽」→ 敌兽「盐蚀兽」：余响回击 削减护盾 2');

      // (b) Double-read trap: returns '' on 1st read, throws on 2nd+ read (must fall back cleanly without wiping whisper)
      let nameReads = 0;
      const doubleReadSpecies = Object.defineProperty(
        { ...baseSpecies },
        'name',
        {
          enumerable: true,
          configurable: true,
          get(): string {
            nameReads += 1;
            if (nameReads > 1) {
              throw new Error('BOOM_SECOND_READ');
            }
            return '';
          },
        },
      );
      const doubleReadPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          doubleReadSpecies as unknown as ContentPack['species'][number],
          ...CONTENT_PACK.species.filter((s) => s.id !== 'corrode_salt'),
        ],
      };
      const dblVm = projectRunStateToViewModel(
        {
          ...base,
          tick: 212,
          battle: { ...base.battle!, enemies: [foeSalt] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 2,
              damage: 5,
              blockedByShield: 0,
              remainingHp: 45,
            },
          ],
        },
        { content: doubleReadPack },
      );
      expect(dblVm.latestEventLine).toBe('#212 敌兽「盐蚀兽」蚀渊侵蚀发作（2 层）· 持续损血 5');

      // (c) Mid-call revoked species Proxy (revoked right after index build before whisper formatting)
      const revSp = Proxy.revocable({ ...baseSpecies }, {});
      const revPack: ContentPack = {
        ...CONTENT_PACK,
        species: [
          revSp.proxy,
          ...CONTENT_PACK.species.filter((s) => s.id !== 'corrode_salt'),
        ],
      };
      const midRevokeState = new Proxy(
        {
          ...base,
          tick: 213,
          battle: { ...base.battle!, enemies: [foeSalt] },
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 7,
              blockedByShield: 0,
              remainingHp: 50,
            },
          ],
        } as RunState,
        {
          get(target, prop, receiver) {
            if (prop === 'lastEvents') {
              revSp.revoke();
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      );
      const revVm = projectRunStateToViewModel(midRevokeState, { content: revPack });
      expect(revVm.latestEventLine).toBe('#213 敌兽「盐蚀兽」蚀渊侵蚀发作（3 层）· 持续损血 7');
    });

    it('[P2-1] filters 未知异兽 / 「未知异兽」 after sanitization on custom content.species', () => {
      const base = enterFirstBattle(20261637);
      const foeCustom: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_p2_unknown',
        speciesId: 'custom_unknown_label_sp',
      };
      for (const badLabel of ['未知异兽', '「未知异兽」']) {
        const badPack: ContentPack = {
          ...CONTENT_PACK,
          species: [
            {
              ...CONTENT_PACK.species[0]!,
              id: 'custom_unknown_label_sp',
              name: badLabel,
            },
            ...CONTENT_PACK.species,
          ],
        };
        const vm = projectRunStateToViewModel(
          {
            ...base,
            tick: 220,
            battle: { ...base.battle!, enemies: [foeCustom] },
            lastEvents: [
              {
                type: 'status_damage',
                targetUid: foeCustom.uid,
                statusId: 'corrode',
                stacks: 2,
                damage: 5,
                blockedByShield: 0,
                remainingHp: 45,
              },
            ],
          },
          { content: badPack },
        );
        expect(vm.latestEventLine).toBe('#220 蚀渊侵蚀发作（2 层）· 持续损血 5');
      }
    });

    it('[P2-2] forwards lastBattleEnemies to formatWhisperForEvent when state.battle is null on terminal gameover', () => {
      const base = enterFirstBattle(20261638);
      const allyActive = base.party.members[0]!;
      const foeSalt: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_p2_terminal',
        speciesId: 'corrode_salt',
      };

      const atkGoVm = projectRunStateToViewModel(
        {
          ...base,
          phase: 'gameover',
          tick: 230,
          battle: null,
          lastEvents: [
            {
              type: 'attack_resolved',
              actorUid: foeSalt.uid,
              targetUid: allyActive.uid,
              skillId: 'basic_strike',
              damage: 25,
              blockedByShield: 0,
              relation: 'neutral',
              isCrit: false,
            },
          ],
        },
        { content: CONTENT_PACK, lastBattleEnemies: [foeSalt] },
      );
      expect(atkGoVm.latestEventLine).toBe(
        '#230 敌兽「盐蚀兽」→ 我方「檐鸣兽」：基础击 造成 25 伤',
      );

      const dotGoVm = projectRunStateToViewModel(
        {
          ...base,
          phase: 'gameover',
          tick: 231,
          battle: null,
          lastEvents: [
            {
              type: 'status_damage',
              targetUid: foeSalt.uid,
              statusId: 'corrode',
              stacks: 3,
              damage: 9,
              blockedByShield: 0,
              remainingHp: 40,
            },
          ],
        },
        { content: CONTENT_PACK, lastBattleEnemies: [foeSalt] },
      );
      expect(dotGoVm.latestEventLine).toBe('#231 敌兽「盐蚀兽」蚀渊侵蚀发作（3 层）· 持续损血 9');
    });

    it('[P2-3] real step() combat-turn E2E via createLiveViewModelSource attributes bench corrode DoT, enemy corrode DoT, echo_discharge, and ember_recoil', () => {
      const base = enterFirstBattle(20261639);
      const foeSalt: CreatureInstance = {
        ...base.battle!.enemies[0]!,
        uid: 'foe_e2e_salt',
        speciesId: 'corrode_salt',
        hp: 180,
        maxHp: 180,
        shield: 20,
        atk: 6,
        def: 10,
        spd: 5,
        skillIds: ['seal_bulwark'],
      };

      // (a) Bench ally corrode DoT via real step()
      const benchDotState: RunState = {
        ...base,
        party: {
          ...base.party,
          activeIndex: 0,
          members: [
            {
              ...base.party.members[0]!,
              hp: 90,
              maxHp: 90,
              shield: 10,
              atk: 6,
              spd: 20,
              skillIds: ['basic_strike'],
              statuses: [],
            },
            {
              ...base.party.members[1]!,
              speciesId: 'seal_inscribe',
              hp: 60,
              maxHp: 87,
              shield: 0,
              statuses: [{ id: 'corrode', stacks: 3, duration: 2 }],
            },
            { ...base.party.members[2]!, hp: 80, maxHp: 80, statuses: [] },
          ],
        },
        battle: {
          ...base.battle!,
          enemies: [foeSalt],
          enemyIntents: [
            {
              actorUid: foeSalt.uid,
              skillId: 'seal_bulwark',
              targetSide: 'enemy',
              targetRow: 'front',
              estimatedDamage: 0,
            },
          ],
        },
      };
      let liveState = step(benchDotState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const src = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
      const benchVm = src.getSnapshot();
      expect(benchVm.latestEventLine).toContain('我方替补「铭印兽」蚀渊侵蚀发作（3 层）');
      assertCleanPlayerCopy(benchVm.latestEventLine, 'E2E bench corrode');

      // (b) Real step() echo_discharge attribution
      const echoState: RunState = {
        ...benchDotState,
        party: {
          ...benchDotState.party,
          members: [
            {
              ...benchDotState.party.members[0]!,
              statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }],
            },
            { ...benchDotState.party.members[1]!, statuses: [] },
            benchDotState.party.members[2]!,
          ],
        },
      };
      liveState = step(echoState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const echoVm = src.getSnapshot();
      expect(echoVm.latestEventLine).toContain('我方「檐鸣兽」→ 敌兽「盐蚀兽」：余响回击');
      assertCleanPlayerCopy(echoVm.latestEventLine, 'E2E echo_discharge');

      // (c) Real step() enemy corrode DoT attribution
      const foeDotState: RunState = {
        ...benchDotState,
        party: {
          ...benchDotState.party,
          members: benchDotState.party.members.map((m) => ({ ...m, statuses: [] })),
        },
        battle: {
          ...benchDotState.battle!,
          enemies: [{ ...foeSalt, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] }],
        },
      };
      liveState = step(foeDotState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const foeDotVm = src.getSnapshot();
      expect(foeDotVm.latestEventLine).toContain('敌兽「盐蚀兽」蚀渊侵蚀发作（2 层）');
      assertCleanPlayerCopy(foeDotVm.latestEventLine, 'E2E enemy corrode');

      // (d) Real step() ember_recoil (hp_pct self-cost active skill) attribution
      const emberSkill = CONTENT_PACK.skills.find(
        (sk) => sk.trigger === 'active' && sk.cost.type === 'hp_pct',
      )!;
      const emberState: RunState = {
        ...foeDotState,
        party: {
          ...foeDotState.party,
          activeIndex: 2,
          members: [
            foeDotState.party.members[0]!,
            foeDotState.party.members[1]!,
            {
              ...foeDotState.party.members[2]!,
              speciesId: 'ember_candle',
              hp: 80,
              maxHp: 80,
              skillIds: ['basic_strike', emberSkill.id],
              statuses: [],
            },
          ],
        },
        battle: {
          ...foeDotState.battle!,
          enemies: [{ ...foeSalt, shield: 0, statuses: [] }],
        },
      };
      const afterEmber = step(emberState, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
      const emberRecoilEv = afterEmber.lastEvents.find(
        (ev) => ev.type === 'status_damage' && ev.statusId === 'ember_recoil',
      );
      expect(emberRecoilEv).toBeDefined();
      liveState = { ...afterEmber, lastEvents: [emberRecoilEv!] };
      const emberVm = src.getSnapshot();
      expect(emberVm.latestEventLine).toContain('我方「烛烬兽」残薪燃血消耗 -');
      assertCleanPlayerCopy(emberVm.latestEventLine, 'E2E ember_recoil');
    });
  });

  describe('5. Static redline hygiene check', () => {
    it('keeps liveAdapter attribution helpers & this test free of forbidden tokens and unsafe patterns', () => {
      const testSrc = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'tests/r163-play-3-battle-whisper-subject-clarity.test.ts'),
        'utf8',
      );
      const liveAdapterSrc = fs.readFileSync(
        path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
        'utf8',
      );

      const forbiddenTsSuppressRe = new RegExp(
        '@' + 'ts-ignore|@' + 'ts-expect-error|eslint' + '-disable',
      );
      const forbiddenAnyRe = new RegExp(':\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b');
      const forbiddenBrandRe = new RegExp('\\bpo' + 'ke', 'i');
      const forbiddenPureHexRe = new RegExp('#' + 'FFFFFF|#' + '000000', 'i');

      for (const [label, src] of [
        ['test', testSrc],
        ['liveAdapter', liveAdapterSrc],
      ] as const) {
        expect(src, `${label}: ts/eslint suppress`).not.toMatch(forbiddenTsSuppressRe);
        expect(src, `${label}: explicit a-n-y`).not.toMatch(forbiddenAnyRe);
        expect(src, `${label}: banned franchise token`).not.toMatch(forbiddenBrandRe);
        expect(src, `${label}: pure white/black hex`).not.toMatch(forbiddenPureHexRe);
        expect(src, `${label}: forbidden star`).not.toContain(FORBIDDEN_STAR);
        expect(src, `${label}: forbidden drop blood`).not.toContain(FORBIDDEN_DROP_BLOOD);
      }

      // Uppercase English stat tokens banned anywhere in src/ui/liveAdapter.ts (including comments)
      expect(liveAdapterSrc, 'liveAdapter: uppercase stat abbrevs').not.toMatch(ENG_STAT_RE);
      // Sim imports in liveAdapter must only come from ../sim/index
      const nonBarrelSimImportRe = /from\s+['"]\.\.\/sim\/(?!index['"])/;
      expect(liveAdapterSrc, 'liveAdapter: sim barrel import only').not.toMatch(
        nonBarrelSimImportRe,
      );
    });
  });
});
