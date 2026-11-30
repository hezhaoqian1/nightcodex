import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  buildHubRunLoadout,
  createDefaultMetaProgress,
  settleRunToMeta,
  type HubRunLoadoutOptions,
} from '../src/save/progression';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import * as simApi from '../src/sim/index';
import {
  createRun,
  stateHash,
  step,
  type BattleRewardOffer,
  type BattleRewardSource,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type Input,
  type RelicDef,
  type RunState,
  type SimEvent,
} from '../src/sim/index';

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const otherOccupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || otherOccupied.has(`${String(px)},${String(py)}`)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(
    `Could not step into encounter ${encounter.id} (${encounter.tier}) on floor ${String(state.floor)}`,
  );
}

/**
 * Sets enemy HP/shield to a 1-hit finishing blow without altering seed/floor/rngState/encounterId,
 * then resolves the battle via a real `use_skill` step so all combat & reward hooks run authentically.
 */
function winBattleWithUseSkill(battleState: RunState, content: ContentPack = CONTENT_PACK): RunState {
  if (battleState.phase !== 'battle' || battleState.battle === null) {
    throw new Error('Expected active battle state');
  }
  const primed: RunState = deepFreeze({
    ...battleState,
    party: {
      ...battleState.party,
      members: battleState.party.members.map((m, idx) =>
        idx === battleState.party.activeIndex
          ? { ...m, hp: m.maxHp, atk: Math.max(m.atk, 500), spd: 999, charge: m.maxCharge }
          : m,
      ),
    },
    battle: {
      ...battleState.battle,
      enemies: battleState.battle.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 1, shield: 0, spd: 1 } : { ...e, hp: 0, shield: 0 },
      ),
    },
  });
  // Cast skillIndex 0 (basic damage skill) against living front enemy
  let cur = primed;
  for (let i = 0; i < 4 && cur.phase === 'battle'; i += 1) {
    cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
  }
  expect(cur.phase).toBe('explore');
  expect(cur.battle).toBeNull();
  return cur;
}

function findSeedWithTierEncounter(
  tier: EncounterNode['tier'],
  floor: number,
  maxFloors: number,
  opts: Partial<Parameters<typeof createRun>[1]> = {},
  startSeed = 1000,
): { readonly seed: number; readonly state: RunState; readonly encounter: EncounterNode } {
  for (let seed = startSeed; seed < startSeed + 500; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors,
      ...opts,
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, CONTENT_PACK) : base;
    const encounter = atFloor.dungeon.encounters.find((e) => !e.resolved && e.tier === tier);
    if (encounter !== undefined) {
      return { seed, state: atFloor, encounter };
    }
  }
  throw new Error(`No seed found with ${tier} encounter on floor ${String(floor)}`);
}

function findRelicRarity(relicId: string, pack: ContentPack = CONTENT_PACK): RelicDef['rarity'] {
  const def = pack.relics.find((r) => r.id === relicId);
  if (def === undefined) {
    throw new Error(`Unknown relicId: ${relicId}`);
  }
  return def.rarity;
}

describe('Opt-In Elite & Non-Final Boss Post-Battle Relic Choice Rewards (battleRewardMode)', () => {
  it('keeps strict runtime exports, default-off zero drift across createRun/descend/battle/restart, and legacy choose_reward semantics', () => {
    expect(Object.keys(simApi).sort()).toEqual(['createRun', 'stateHash', 'step']);

    // Type-level compile check for re-exported BattleRewardOffer & BattleRewardSource
    const sourceCheck: BattleRewardSource = 'elite';
    const offerCheck: BattleRewardOffer = {
      encounterId: 'enc_check',
      source: sourceCheck,
      relicIds: ['relic_seal_tablet'],
    };
    expect(offerCheck.source).toBe('elite');

    const { seed } = findSeedWithTierEncounter('elite', 1, 5);
    const defaultRun = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const falseRun = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      battleRewardMode: false,
    });

    expect('battleRewardMode' in defaultRun).toBe(false);
    expect('pendingBattleReward' in defaultRun).toBe(false);
    expect('battleRewardMode' in falseRun).toBe(false);
    expect('pendingBattleReward' in falseRun).toBe(false);
    expect(falseRun.rngState).toEqual(defaultRun.rngState);
    expect(stateHash(falseRun)).toBe(stateHash(defaultRun));

    // stateHash stays strictly canonical: forged { ...legacyState, battleRewardMode: false } NEVER collides with omitted legacyState
    const syntheticFalse: RunState = { ...defaultRun, battleRewardMode: false };
    expect(stateHash(syntheticFalse)).not.toBe(stateHash(defaultRun));

    // Legacy choose_reward in explore -> not_in_reward_phase; in reward -> reward_module_pending
    const legacyExploreChoose = step(defaultRun, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(legacyExploreChoose.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'not_in_reward_phase' },
    ]);
    const legacyRewardPhase: RunState = { ...defaultRun, phase: 'reward' };
    const legacyRewardChoose = step(
      legacyRewardPhase,
      { type: 'choose_reward', optionIndex: 0 },
      CONTENT_PACK,
    );
    expect(legacyRewardChoose.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'reward_module_pending' },
    ]);

    // With battleRewardMode: true and no pending offer -> no_pending_battle_reward
    const enabledRun = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      battleRewardMode: true,
    });
    expect(enabledRun.battleRewardMode).toBe(true);
    expect('pendingBattleReward' in enabledRun).toBe(false);
    const noPendingChoose = step(enabledRun, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(noPendingChoose.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'choose_reward', reason: 'no_pending_battle_reward' },
    ]);

    // Winning an elite battle with battleRewardMode off produces ZERO pendingBattleReward
    const elite = defaultRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const wonDefault = winBattleWithUseSkill(stepIntoEncounter(defaultRun, elite, CONTENT_PACK));
    const wonFalse = winBattleWithUseSkill(stepIntoEncounter(falseRun, elite, CONTENT_PACK));
    expect('pendingBattleReward' in wonDefault).toBe(false);
    expect('pendingBattleReward' in wonFalse).toBe(false);
    expect(stateHash(wonFalse)).toBe(stateHash(wonDefault));

    // Descend & restart keep battleRewardMode omitted when off
    const f2Default = descendToFloor(defaultRun, 2, CONTENT_PACK);
    const f2False = descendToFloor(falseRun, 2, CONTENT_PACK);
    const f2SyntheticFalse = descendToFloor(syntheticFalse, 2, CONTENT_PACK);
    expect('battleRewardMode' in f2Default).toBe(false);
    expect('battleRewardMode' in f2False).toBe(false);
    expect('battleRewardMode' in f2SyntheticFalse).toBe(false);
    expect(stateHash(f2False)).toBe(stateHash(f2Default));
    expect(stateHash(f2SyntheticFalse)).toBe(stateHash(f2Default));

    const restartedDefault = step(f2Default, { type: 'restart', seed: seed + 17 }, CONTENT_PACK);
    const restartedFalse = step(f2False, { type: 'restart', seed: seed + 17 }, CONTENT_PACK);
    expect('battleRewardMode' in restartedDefault).toBe(false);
    expect('battleRewardMode' in restartedFalse).toBe(false);
    expect(stateHash(restartedFalse)).toBe(stateHash(restartedDefault));
  });

  it('does NOT open pendingBattleReward after winning a common encounter with battleRewardMode: true', () => {
    const { seed, state, encounter } = findSeedWithTierEncounter('common', 1, 5, {
      battleRewardMode: true,
    });
    const offRun = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    const wonOn = winBattleWithUseSkill(stepIntoEncounter(state, encounter, CONTENT_PACK));
    const wonOff = winBattleWithUseSkill(stepIntoEncounter(offRun, encounter, CONTENT_PACK));

    expect('pendingBattleReward' in wonOn).toBe(false);
    expect(wonOn.pendingBattleReward).toBeUndefined();
    expect(wonOn.lastEvents.some((ev) => ev.type === 'battle_reward_offered')).toBe(false);
    expect(wonOn.rngState).toEqual(wonOff.rngState);
  });

  it('opens pendingBattleReward on elite victory via use_skill, attempt_pact, switch_active, and enterBattle on_enter KO with zero RNG drift', () => {
    const { seed, state, encounter } = findSeedWithTierEncounter('elite', 1, 5, {
      battleRewardMode: true,
    });
    const offRun = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // 1. Victory via use_skill KO
    const battleOn = stepIntoEncounter(state, encounter, CONTENT_PACK);
    const battleOff = stepIntoEncounter(offRun, encounter, CONTENT_PACK);
    const wonSkillOn = winBattleWithUseSkill(battleOn, CONTENT_PACK);
    const wonSkillOff = winBattleWithUseSkill(battleOff, CONTENT_PACK);

    // Zero RNG consumption!
    expect(wonSkillOn.rngState).toEqual(wonSkillOff.rngState);
    expect(wonSkillOn.stats.battlesWon).toBe(1);
    const offer = wonSkillOn.pendingBattleReward;
    expect(offer).toBeDefined();
    expect(offer!.encounterId).toBe(encounter.id);
    expect(offer!.source).toBe('elite');
    expect(offer!.relicIds).toHaveLength(2);
    expect(new Set(offer!.relicIds).size).toBe(2);
    for (const id of offer!.relicIds) {
      const rarity = findRelicRarity(id);
      expect(rarity === 'uncommon' || rarity === 'rare').toBe(true);
    }
    expect(
      wonSkillOn.lastEvents.some(
        (ev) =>
          ev.type === 'battle_reward_offered' &&
          ev.encounterId === encounter.id &&
          ev.source === 'elite' &&
          ev.relicIds.length === 2,
      ),
    ).toBe(true);

    // 2. Victory via attempt_pact (pacting the final surviving enemy in the Elite encounter!)
    // Prime battle with a single living enemy that has bondCondition satisfied & max pact chance (9500 bp)
    // Try deterministic seeds/rngStates to find a guaranteed pact success on attempt_pact
    let wonViaPact: RunState | null = null;
    for (let tweak = 0; tweak < 25; tweak += 1) {
      const targetEnemy = battleOn.battle!.enemies[0]!;
      const pactBattle: RunState = deepFreeze({
        ...battleOn,
        rngState: [
          (battleOn.rngState[0] + tweak * 9973 + 1) >>> 0,
          (battleOn.rngState[1] + tweak * 17 + 3) >>> 0,
          battleOn.rngState[2],
          battleOn.rngState[3],
        ],
        floorHostility: 0,
        battle: {
          ...battleOn.battle!,
          enemyShieldBroken: true,
          brokenEnemyUids: [targetEnemy.uid],
          enemies: [
            {
              ...targetEnemy,
              hp: 1,
              shield: 0,
              weakness: 5,
              hostility: 0,
              spd: 1,
            },
          ],
          pactTargetUid: targetEnemy.uid,
          pactFactors: {
            ...battleOn.battle!.pactFactors,
            weakness: 5,
            hostility: 0,
            chanceBp: 9500,
            conditionMet: true,
          },
        },
      });
      const afterPact = step(pactBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      if (
        afterPact.phase === 'explore' &&
        afterPact.lastEvents.some((e) => e.type === 'pact_resolved' && e.succeeded)
      ) {
        wonViaPact = afterPact;
        break;
      }
    }
    expect(wonViaPact).not.toBeNull();
    expect(wonViaPact!.pendingBattleReward).toEqual(offer);
    expect(wonViaPact!.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);

    // 3. Victory via switch_active (discharging pending_echo onto a 1-HP final enemy!)
    const switchTarget = battleOn.battle!.enemies[0]!;
    const activeAlly = battleOn.party.members[battleOn.party.activeIndex]!;
    const switchBattle: RunState = deepFreeze({
      ...battleOn,
      party: {
        ...battleOn.party,
        members: battleOn.party.members.map((m, idx) =>
          idx === battleOn.party.activeIndex
            ? {
                ...m,
                spd: 999,
                statuses: [{ id: 'pending_echo', stacks: 200, duration: 1 }],
              }
            : { ...m, hp: m.maxHp, spd: 999 },
        ),
      },
      battle: {
        ...battleOn.battle!,
        enemies: [{ ...switchTarget, hp: 1, shield: 0, spd: 1 }],
      },
    });
    expect(activeAlly.hp).toBeGreaterThan(0);
    const wonViaSwitch = step(switchBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(wonViaSwitch.phase).toBe('explore');
    expect(wonViaSwitch.pendingBattleReward).toEqual(offer);
    expect(wonViaSwitch.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);

    // 4. Victory via enterBattle on_enter instant KO
    const instantKillSkillId = 'test_instant_enter_ko';
    const instantKillPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: instantKillSkillId,
          name: '瞬落余音',
          description: '入场直击全体',
          element: 'water',
          clan: 'echo',
          trigger: 'on_enter',
          target: 'enemy_all',
          effect: 'damage',
          power: 9999,
          basePower: 9999,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 9999, pierceShield: true }],
        },
      ],
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'echo_eave' ? { ...sp, skillIds: [instantKillSkillId, ...sp.skillIds] } : sp,
      ),
    };
    const instantRun = createRun(seed, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: instantKillPack,
      maxFloors: 5,
      battleRewardMode: true,
    });
    const instantElite = instantRun.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const { width, height, tiles } = instantRun.dungeon;
    let wonOnEnter: RunState | null = null;
    for (const d of DIRS) {
      const px = instantElite.pos.x - d.dx;
      const py = instantElite.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= width || py >= height) continue;
      if (tiles[py * width + px] === 'wall') continue;
      const pre: RunState = deepFreeze({
        ...instantRun,
        dungeon: { ...instantRun.dungeon, playerPos: { x: px, y: py } },
      });
      const res = step(pre, { type: 'move', dir: d.dir }, instantKillPack);
      if (res.phase === 'explore' && res.stats.battlesWon === 1) {
        wonOnEnter = res;
        break;
      }
    }
    expect(wonOnEnter).not.toBeNull();
    expect(wonOnEnter!.pendingBattleReward?.encounterId).toBe(instantElite.id);
    expect(wonOnEnter!.pendingBattleReward?.source).toBe('elite');
    expect(wonOnEnter!.pendingBattleReward?.relicIds).toHaveLength(2);
    expect(wonOnEnter!.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(true);
  });

  it('blocks explore actions while pendingBattleReward is open, resolves choose_reward (pick / skip / invalid / -0), applies relic pickup mods, and allows restart', () => {
    // Build a targeted 3-relic pack including a modify_max_hp_bp relic + visionRadiusDelta relic
    const maxHpRelic = CONTENT_PACK.relics.find(
      (r) =>
        (r.rarity === 'uncommon' || r.rarity === 'rare') &&
        [...r.effects, ...(r.downside ? [r.downside] : [])].some(
          (t) => t.op.op === 'modify_max_hp_bp',
        ),
    )!;
    const visionRelic = CONTENT_PACK.relics.find(
      (r) => r.dungeonMod?.visionRadiusDelta !== undefined && r.dungeonMod.visionRadiusDelta > 0,
    )!;
    expect(maxHpRelic).toBeDefined();
    expect(visionRelic).toBeDefined();

    const twoRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        maxHpRelic,
        { ...visionRelic, rarity: 'uncommon' },
      ],
    };

    const { seed } = findSeedWithTierEncounter('elite', 1, 5);
    const start = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: twoRelicPack,
      maxFloors: 5,
      battleRewardMode: true,
    });
    const elite = start.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const pending = deepFreeze(
      winBattleWithUseSkill(stepIntoEncounter(start, elite, twoRelicPack), twoRelicPack),
    );
    const offer = pending.pendingBattleReward!;
    expect(offer.relicIds).toHaveLength(2);

    // Guard check: move, wait, interact, descend, switch_active, choose_sanctuary, choose_vault MUST be blocked
    const onStairsPending: RunState = deepFreeze({
      ...pending,
      dungeon: {
        ...pending.dungeon,
        playerPos: { ...pending.dungeon.stairsPos },
        stairsUnlocked: true,
      },
    });
    const blockedInputs: readonly Input[] = [
      { type: 'move', dir: 'up' },
      { type: 'move', dir: 'right' },
      { type: 'wait' },
      { type: 'interact' },
      { type: 'descend' },
      { type: 'switch_active', memberIndex: 1 },
      { type: 'choose_sanctuary', choice: 'kindle' },
      { type: 'choose_vault', choice: 'skim' },
    ];
    for (const input of blockedInputs) {
      const blocked = step(onStairsPending, input, twoRelicPack);
      expect(blocked.tick).toBe(onStairsPending.tick + 1);
      expect(blocked.dungeon.playerPos).toEqual(onStairsPending.dungeon.playerPos);
      expect(blocked.floor).toBe(onStairsPending.floor);
      expect(blocked.stats.stepsTaken).toBe(onStairsPending.stats.stepsTaken);
      expect(blocked.rngState).toEqual(onStairsPending.rngState);
      expect(blocked.pendingBattleReward).toEqual(offer);
      expect(blocked.relics).toEqual(onStairsPending.relics);
      expect(blocked.lastEvents).toEqual([
        { type: 'action_ignored', inputType: input.type, reason: 'battle_reward_pending' },
      ]);
    }

    // Invalid optionIndex values MUST be ignored with invalid_reward_option
    for (const badIdx of [Number.NaN, Number.POSITIVE_INFINITY, -Infinity, 1.5, -0.5, -2, 2, 99]) {
      const ignored = step(pending, { type: 'choose_reward', optionIndex: badIdx }, twoRelicPack);
      expect(ignored.pendingBattleReward).toEqual(offer);
      expect(ignored.relics).toEqual(pending.relics);
      expect(ignored.rngState).toEqual(pending.rngState);
      expect(ignored.lastEvents).toEqual([
        { type: 'action_ignored', inputType: 'choose_reward', reason: 'invalid_reward_option' },
      ]);
    }

    // Valid pick (including -0 normalized to 0) grants relic, applies maxHp/vision mods, clears offer
    for (let idx = 0; idx < offer.relicIds.length; idx += 1) {
      const chosenId = offer.relicIds[idx]!;
      const optionIndex = idx === 0 ? -0 : idx;
      const picked = step(pending, { type: 'choose_reward', optionIndex }, twoRelicPack);
      expect('pendingBattleReward' in picked).toBe(false);
      expect(picked.pendingBattleReward).toBeUndefined();
      expect(picked.tick).toBe(pending.tick + 1);
      expect(picked.rngState).toEqual(pending.rngState);
      expect(picked.relics.map((r) => r.id)).toEqual([chosenId]);
      expect(picked.relics[0]!.active).toBe(true);
      expect(picked.lastEvents).toEqual([
        { type: 'reward_chosen', optionIndex: idx },
        {
          type: 'battle_reward_claimed',
          encounterId: offer.encounterId,
          source: 'elite',
          relicId: chosenId,
        },
      ]);
      const rewardEvent = picked.lastEvents[0] as Extract<SimEvent, { readonly type: 'reward_chosen' }>;
      expect(Object.is(rewardEvent.optionIndex, -0)).toBe(false);

      // Verify settlement summary tracks acquired relic in relicsCollected
      const settled = settleRunToMeta(null, { ...picked, phase: 'victory' }, twoRelicPack);
      expect(settled.lastRunSummary?.relicsCollected).toBe(1);

      if (chosenId === maxHpRelic.id) {
        const modOp = [
          ...maxHpRelic.effects,
          ...(maxHpRelic.downside ? [maxHpRelic.downside] : []),
        ].find((t) => t.op.op === 'modify_max_hp_bp')!.op;
        if (modOp.op === 'modify_max_hp_bp') {
          const expectedMaxHp = Math.max(
            1,
            Math.floor((pending.party.members[0]!.maxHp * (10000 + modOp.value) + 5000) / 10000),
          );
          expect(picked.party.members[0]!.maxHp).toBe(expectedMaxHp);
        }
      }
      if (chosenId === visionRelic.id) {
        expect(picked.dungeon.visionRadius).toBe(
          pending.dungeon.visionRadius + (visionRelic.dungeonMod?.visionRadiusDelta ?? 0),
        );
      }

      // Exploration unblocked after picking
      const afterWait = step(picked, { type: 'wait' }, twoRelicPack);
      expect(afterWait.stats.stepsTaken).toBe(picked.stats.stepsTaken + 1);
    }

    // Skip via optionIndex: -1
    const skipped = step(pending, { type: 'choose_reward', optionIndex: -1 }, twoRelicPack);
    expect('pendingBattleReward' in skipped).toBe(false);
    expect(skipped.pendingBattleReward).toBeUndefined();
    expect(skipped.tick).toBe(pending.tick + 1);
    expect(skipped.relics).toEqual([]);
    expect(skipped.party).toEqual(pending.party);
    expect(skipped.lastEvents).toEqual([
      {
        type: 'battle_reward_skipped',
        encounterId: offer.encounterId,
        source: 'elite',
      },
    ]);
    const afterSkipWait = step(skipped, { type: 'wait' }, twoRelicPack);
    expect(afterSkipWait.stats.stepsTaken).toBe(skipped.stats.stepsTaken + 1);

    // Restart while pendingBattleReward is open clears offer and preserves battleRewardMode: true
    const restarted = step(pending, { type: 'restart', seed: 998877 }, twoRelicPack);
    expect(restarted.battleRewardMode).toBe(true);
    expect('pendingBattleReward' in restarted).toBe(false);
    expect(restarted.floor).toBe(1);
    expect(restarted.relics).toEqual([]);
  });

  it('grants 3 rare relics for 3F mid-boss (floor < maxFloors), skips rewards on flee and 5F final boss, and grants 2 relics on 5F elite', () => {
    // 1. 3F Mid-Boss (floor 3 < maxFloors 5) -> 3 distinct rare relics
    const midBossCase = findSeedWithTierEncounter('boss', 3, 5, { battleRewardMode: true }, 2000);
    const midBossWon = winBattleWithUseSkill(
      stepIntoEncounter(midBossCase.state, midBossCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    expect(midBossWon.floor).toBe(3);
    expect(midBossWon.maxFloors).toBe(5);
    expect(midBossWon.dungeon.stairsUnlocked).toBe(true);
    expect(midBossWon.pendingBattleReward).toBeDefined();
    expect(midBossWon.pendingBattleReward!.source).toBe('boss');
    expect(midBossWon.pendingBattleReward!.encounterId).toBe(midBossCase.encounter.id);
    expect(midBossWon.pendingBattleReward!.relicIds).toHaveLength(3);
    expect(new Set(midBossWon.pendingBattleReward!.relicIds).size).toBe(3);
    for (const id of midBossWon.pendingBattleReward!.relicIds) {
      expect(findRelicRarity(id)).toBe('rare');
    }

    // Fleeing from an Elite MUST NOT trigger pendingBattleReward
    const eliteCase = findSeedWithTierEncounter('elite', 1, 5, { battleRewardMode: true }, 2100);
    const eliteBattle = stepIntoEncounter(eliteCase.state, eliteCase.encounter, CONTENT_PACK);
    const fled = step(eliteBattle, { type: 'flee' }, CONTENT_PACK);
    expect(fled.phase).toBe('explore');
    expect(fled.lastEvents.some((e) => e.type === 'fled' && e.succeeded)).toBe(true);
    expect('pendingBattleReward' in fled).toBe(false);
    expect(fled.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(false);

    // 2. 5F Final Boss (floor 5 === maxFloors 5) -> NO pendingBattleReward, stairs unlock -> descend enters victory
    const finalBossCase = findSeedWithTierEncounter('boss', 5, 5, { battleRewardMode: true }, 2200);
    const finalBossWon = winBattleWithUseSkill(
      stepIntoEncounter(finalBossCase.state, finalBossCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    expect(finalBossWon.floor).toBe(5);
    expect(finalBossWon.maxFloors).toBe(5);
    expect(finalBossWon.phase).toBe('explore');
    expect(finalBossWon.dungeon.stairsUnlocked).toBe(true);
    expect('pendingBattleReward' in finalBossWon).toBe(false);
    expect(finalBossWon.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(false);

    const onFinalStairs: RunState = deepFreeze({
      ...finalBossWon,
      dungeon: { ...finalBossWon.dungeon, playerPos: { ...finalBossWon.dungeon.stairsPos } },
    });
    const victory = step(onFinalStairs, { type: 'descend' }, CONTENT_PACK);
    expect(victory.phase).toBe('victory');
    expect('pendingBattleReward' in victory).toBe(false);

    // 3. 5F Elite (floor 5 === maxFloors 5, BEFORE final boss) -> DOES open pendingBattleReward (source: 'elite')
    const finalFloorEliteCase = findSeedWithTierEncounter(
      'elite',
      5,
      5,
      { battleRewardMode: true },
      2300,
    );
    const finalEliteWon = winBattleWithUseSkill(
      stepIntoEncounter(finalFloorEliteCase.state, finalFloorEliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    expect(finalEliteWon.pendingBattleReward).toBeDefined();
    expect(finalEliteWon.pendingBattleReward!.source).toBe('elite');
    expect(finalEliteWon.pendingBattleReward!.relicIds).toHaveLength(2);

    // 4. Losing a battle (gameover) -> NO pendingBattleReward
    const doomedBattle: RunState = deepFreeze({
      ...eliteBattle,
      party: {
        ...eliteBattle.party,
        members: eliteBattle.party.members.map((m, idx) =>
          idx === eliteBattle.party.activeIndex ? { ...m, hp: 1, shield: 0, spd: 1 } : { ...m, hp: 0 },
        ),
      },
      battle: {
        ...eliteBattle.battle!,
        enemies: eliteBattle.battle!.enemies.map((e) => ({ ...e, atk: 999, spd: 999 })),
      },
    });
    const lost = step(doomedBattle, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    expect(lost.phase).toBe('gameover');
    expect('pendingBattleReward' in lost).toBe(false);
  });

  it('is 100% content.relics entry-order invariant, respects rarity tier fallback, and cleanly omits offer when 0 unowned relics remain (zero soft-lock)', () => {
    const eliteCase = findSeedWithTierEncounter('elite', 1, 5, { battleRewardMode: true }, 3000);
    const bossCase = findSeedWithTierEncounter('boss', 3, 5, { battleRewardMode: true }, 3000);

    // Reversed & deterministically scrambled relics arrays (plus duplicate entry test)
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics].reverse(),
    };
    const scrambledRelics = [...CONTENT_PACK.relics];
    for (let i = scrambledRelics.length - 1; i > 0; i -= 1) {
      const j = (i * 37 + 13) % (i + 1);
      const tmp = scrambledRelics[i]!;
      scrambledRelics[i] = scrambledRelics[j]!;
      scrambledRelics[j] = tmp;
    }
    const scrambledPack: ContentPack = {
      ...CONTENT_PACK,
      relics: scrambledRelics,
    };

    const eliteOrig = winBattleWithUseSkill(
      stepIntoEncounter(eliteCase.state, eliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    const eliteRev = winBattleWithUseSkill(
      stepIntoEncounter(eliteCase.state, eliteCase.encounter, reversedPack),
      reversedPack,
    );
    const eliteScr = winBattleWithUseSkill(
      stepIntoEncounter(eliteCase.state, eliteCase.encounter, scrambledPack),
      scrambledPack,
    );
    expect(eliteRev.pendingBattleReward).toEqual(eliteOrig.pendingBattleReward);
    expect(eliteScr.pendingBattleReward).toEqual(eliteOrig.pendingBattleReward);
    expect(stateHash(eliteRev)).toBe(stateHash(eliteOrig));
    expect(stateHash(eliteScr)).toBe(stateHash(eliteOrig));

    const bossOrig = winBattleWithUseSkill(
      stepIntoEncounter(bossCase.state, bossCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    const bossRev = winBattleWithUseSkill(
      stepIntoEncounter(bossCase.state, bossCase.encounter, reversedPack),
      reversedPack,
    );
    const bossScr = winBattleWithUseSkill(
      stepIntoEncounter(bossCase.state, bossCase.encounter, scrambledPack),
      scrambledPack,
    );
    expect(bossRev.pendingBattleReward).toEqual(bossOrig.pendingBattleReward);
    expect(bossScr.pendingBattleReward).toEqual(bossOrig.pendingBattleReward);
    expect(stateHash(bossRev)).toBe(stateHash(bossOrig));
    expect(stateHash(bossScr)).toBe(stateHash(bossOrig));

    // Rarity fallback: Boss with 2 unowned rare + 2 uncommon + 2 common -> 2 rare + 1 uncommon
    const rares = CONTENT_PACK.relics.filter((r) => r.rarity === 'rare');
    const uncommons = CONTENT_PACK.relics.filter((r) => r.rarity === 'uncommon');
    const commons = CONTENT_PACK.relics.filter((r) => r.rarity === 'common');
    const partialBossPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [rares[0]!, rares[1]!, uncommons[0]!, uncommons[1]!, commons[0]!, commons[1]!],
    };
    const partialBossWon = winBattleWithUseSkill(
      stepIntoEncounter(bossCase.state, bossCase.encounter, partialBossPack),
      partialBossPack,
    );
    const bossRelics = partialBossWon.pendingBattleReward!.relicIds;
    expect(bossRelics).toHaveLength(3);
    expect(bossRelics.filter((id) => findRelicRarity(id, partialBossPack) === 'rare')).toHaveLength(2);
    expect(bossRelics.filter((id) => findRelicRarity(id, partialBossPack) === 'uncommon')).toHaveLength(1);

    // Rarity fallback: Elite with 1 uncommon + 3 common -> 1 uncommon + 1 common
    const partialElitePack: ContentPack = {
      ...CONTENT_PACK,
      relics: [uncommons[0]!, commons[0]!, commons[1]!, commons[2]!],
    };
    const partialEliteWon = winBattleWithUseSkill(
      stepIntoEncounter(eliteCase.state, eliteCase.encounter, partialElitePack),
      partialElitePack,
    );
    const eliteRelics = partialEliteWon.pendingBattleReward!.relicIds;
    expect(eliteRelics).toHaveLength(2);
    expect(eliteRelics.filter((id) => findRelicRarity(id, partialElitePack) === 'uncommon')).toHaveLength(1);
    expect(eliteRelics.filter((id) => findRelicRarity(id, partialElitePack) === 'common')).toHaveLength(1);

    // Only 1 unowned relic left -> offers 1 relic cleanly
    const oneLeftState: RunState = {
      ...eliteCase.state,
      relics: CONTENT_PACK.relics.slice(1).map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };
    const oneLeftWon = winBattleWithUseSkill(
      stepIntoEncounter(oneLeftState, eliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    expect(oneLeftWon.pendingBattleReward?.relicIds).toEqual([CONTENT_PACK.relics[0]!.id]);

    // All relics already owned -> cleanly omits pendingBattleReward (zero soft-lock!)
    const allOwnedState: RunState = {
      ...eliteCase.state,
      relics: CONTENT_PACK.relics.map((r) => ({
        id: r.id,
        active: true,
        charges: 0,
        maxCharges: null,
        triggeredCount: 0,
      })),
    };
    const allOwnedWon = winBattleWithUseSkill(
      stepIntoEncounter(allOwnedState, eliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    expect('pendingBattleReward' in allOwnedWon).toBe(false);
    expect(allOwnedWon.lastEvents.some((e) => e.type === 'battle_reward_offered')).toBe(false);
    // Explore remains immediately unblocked
    const afterWait = step(allOwnedWon, { type: 'wait' }, CONTENT_PACK);
    expect(afterWait.stats.stepsTaken).toBe(allOwnedWon.stats.stepsTaken + 1);
  });

  it('forwards battleRewardMode strictly when true in buildHubRunLoadout and coexists cleanly with shrineChoiceMode', () => {
    const meta = createDefaultMetaProgress(CONTENT_PACK);

    const defaultLoadout = buildHubRunLoadout(meta, CONTENT_PACK);
    expect('battleRewardMode' in defaultLoadout).toBe(false);

    const falseOpts: HubRunLoadoutOptions = { battleRewardMode: false };
    const falseLoadout = buildHubRunLoadout(meta, CONTENT_PACK, falseOpts);
    expect('battleRewardMode' in falseLoadout).toBe(false);

    const trueOpts: HubRunLoadoutOptions = {
      maxFloors: 5,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
    };
    const trueLoadout = buildHubRunLoadout(meta, CONTENT_PACK, trueOpts);
    expect(trueLoadout.battleRewardMode).toBe(true);

    const run = createRun(404040, trueLoadout);
    expect(run.battleRewardMode).toBe(true);
    expect(run.shrineChoiceMode).toBe(true);

    // Claiming a shrine still opens pendingShrineOffer & resolves via choose_reward
    const shrine = run.dungeon.shrines.find((s) => !s.claimed)!;
    const onShrine: RunState = deepFreeze({
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: { ...shrine.pos },
        encounters: run.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    });
    const offeredShrine = step(onShrine, { type: 'interact' }, CONTENT_PACK);
    expect(offeredShrine.pendingShrineOffer).toBeDefined();
    expect('pendingBattleReward' in offeredShrine).toBe(false);
    const claimedShrine = step(offeredShrine, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect('pendingShrineOffer' in claimedShrine).toBe(false);
    expect(claimedShrine.relics).toHaveLength(1);
    expect(claimedShrine.lastEvents.some((e) => e.type === 'shrine_claimed')).toBe(true);
  });

  it('round-trips saves across 120 procedural seeds (elite & 3F boss, open/blocked/claimed/skipped) combined with all opt-in modes', () => {
    const storage = createMemoryStorage();
    let eliteRoundTrips = 0;
    let bossRoundTrips = 0;

    for (let seed = 5000; seed < 5120; seed += 1) {
      const f1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
        battleRewardMode: true,
      });

      const elite = f1.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite');
      if (elite !== undefined) {
        const wonElite = winBattleWithUseSkill(stepIntoEncounter(f1, elite, CONTENT_PACK), CONTENT_PACK);
        expect(wonElite.pendingBattleReward?.source).toBe('elite');
        expect(wonElite.pendingBattleReward?.relicIds).toHaveLength(2);

        // 1. Save & load while pendingBattleReward is open
        expect(saveRunState(wonElite, storage, () => 1_700_000_000_000 + seed).ok).toBe(true);
        const loadedOpen = loadRunSave(storage);
        expect(loadedOpen.status, `seed ${String(seed)} elite open`).toBe('ok');
        if (loadedOpen.status === 'ok') {
          expect(stateHash(loadedOpen.data.state)).toBe(stateHash(wonElite));
          expect(loadedOpen.data.state.pendingBattleReward).toEqual(wonElite.pendingBattleReward);
        }

        // 2. Save & load after blocked action while still pending
        const blocked = step(wonElite, { type: 'wait' }, CONTENT_PACK);
        expect(saveRunState(blocked, storage, () => 1_700_000_000_100 + seed).ok).toBe(true);
        const loadedBlocked = loadRunSave(storage);
        expect(loadedBlocked.status, `seed ${String(seed)} elite blocked`).toBe('ok');
        if (loadedBlocked.status === 'ok') {
          expect(stateHash(loadedBlocked.data.state)).toBe(stateHash(blocked));
        }

        // 3. Save & load after claiming or skipping (alternating by seed parity)
        const resolved =
          seed % 2 === 0
            ? step(wonElite, { type: 'choose_reward', optionIndex: seed % 2 }, CONTENT_PACK)
            : step(wonElite, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
        expect('pendingBattleReward' in resolved).toBe(false);
        expect(saveRunState(resolved, storage, () => 1_700_000_000_200 + seed).ok).toBe(true);
        const loadedResolved = loadRunSave(storage);
        expect(loadedResolved.status, `seed ${String(seed)} elite resolved`).toBe('ok');
        if (loadedResolved.status === 'ok') {
          expect(stateHash(loadedResolved.data.state)).toBe(stateHash(resolved));
        }
        eliteRoundTrips += 1;
      }

      // Also test 3F mid-boss round-trip on first 30 seeds
      if (seed < 5030) {
        const f3 = descendToFloor(f1, 3, CONTENT_PACK);
        const boss = f3.dungeon.encounters.find((e) => !e.resolved && e.tier === 'boss');
        if (boss !== undefined) {
          const wonBoss = winBattleWithUseSkill(stepIntoEncounter(f3, boss, CONTENT_PACK), CONTENT_PACK);
          expect(wonBoss.pendingBattleReward?.source).toBe('boss');
          expect(wonBoss.pendingBattleReward?.relicIds).toHaveLength(3);

          expect(saveRunState(wonBoss, storage, () => 1_700_000_100_000 + seed).ok).toBe(true);
          const loadedBossOpen = loadRunSave(storage);
          expect(loadedBossOpen.status, `seed ${String(seed)} boss open`).toBe('ok');
          if (loadedBossOpen.status === 'ok') {
            expect(stateHash(loadedBossOpen.data.state)).toBe(stateHash(wonBoss));
          }

          const claimedBoss = step(wonBoss, { type: 'choose_reward', optionIndex: 2 }, CONTENT_PACK);
          expect(saveRunState(claimedBoss, storage, () => 1_700_000_100_100 + seed).ok).toBe(true);
          const loadedBossClaimed = loadRunSave(storage);
          expect(loadedBossClaimed.status, `seed ${String(seed)} boss claimed`).toBe('ok');
          if (loadedBossClaimed.status === 'ok') {
            expect(stateHash(loadedBossClaimed.data.state)).toBe(stateHash(claimedBoss));
          }
          bossRoundTrips += 1;
        }
      }
    }

    expect(eliteRoundTrips).toBeGreaterThanOrEqual(100);
    expect(bossRoundTrips).toBe(30);
  });

  it('rejects all tampered battleRewardMode, pendingBattleReward, and battle_reward_* event payloads in storage.ts', () => {
    const eliteCase = findSeedWithTierEncounter(
      'elite',
      1,
      5,
      {
        shrineChoiceMode: true,
        sanctuaryMode: true,
        vaultMode: true,
        battleRewardMode: true,
      },
      6000,
    );
    const pending = winBattleWithUseSkill(
      stepIntoEncounter(eliteCase.state, eliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    const offer = pending.pendingBattleReward!;
    const claimed = step(pending, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    const skipped = step(pending, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);

    // Positive controls pass cleanly
    const posMem = createMemoryStorage();
    expect(saveRunState(pending, posMem, () => 1000).ok).toBe(true);
    expect(loadRunSave(posMem).status).toBe('ok');
    expect(saveRunState(claimed, posMem, () => 2000).ok).toBe(true);
    expect(loadRunSave(posMem).status).toBe('ok');
    expect(saveRunState(skipped, posMem, () => 3000).ok).toBe(true);
    expect(loadRunSave(posMem).status).toBe('ok');

    const legacyRun = createRun(eliteCase.seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    expect(saveRunState(legacyRun, posMem, () => 3500).ok).toBe(true);
    expect(loadRunSave(posMem).status).toBe('ok');

    // 1. Injecting battleRewardMode:false (unchanged stateHash) into BOTH active & legacy saves -> invalid_run_fields
    const tamperWithoutRehash = (
      baseState: RunState,
      mutate: (rawState: Record<string, unknown>) => void,
    ) => {
      const mem = createMemoryStorage();
      saveRunState(baseState, mem, () => 1500);
      const rawSaved = JSON.parse(mem.getItem(RUN_STORAGE_KEY)!) as {
        schemaVersion: number;
        savedAt: number;
        stateHash: string;
        state: Record<string, unknown>;
      };
      mutate(rawSaved.state);
      mem.setItem(RUN_STORAGE_KEY, JSON.stringify(rawSaved));
      return loadRunSave(mem);
    };

    expect(
      tamperWithoutRehash(pending, (s) => {
        s['battleRewardMode'] = false;
      }),
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      tamperWithoutRehash(eliteCase.state, (s) => {
        s['battleRewardMode'] = false;
      }),
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });
    expect(
      tamperWithoutRehash(legacyRun, (s) => {
        s['battleRewardMode'] = false;
      }),
    ).toEqual({
      status: 'corrupted',
      reason: 'invalid_run_fields',
    });

    // 2. Deleting battleRewardMode from a true save or injecting battleRewardMode:true into a legacy save (unchanged stateHash) -> state_hash_mismatch
    expect(
      tamperWithoutRehash(eliteCase.state, (s) => {
        delete s['battleRewardMode'];
      }),
    ).toEqual({
      status: 'corrupted',
      reason: 'state_hash_mismatch',
    });
    expect(
      tamperWithoutRehash(legacyRun, (s) => {
        s['battleRewardMode'] = true;
      }),
    ).toEqual({
      status: 'corrupted',
      reason: 'state_hash_mismatch',
    });

    const writeTampered = (tamperedState: unknown) => {
      const mem = createMemoryStorage();
      const payload = {
        schemaVersion: SAVE_SCHEMA_VERSION,
        savedAt: 4000,
        stateHash: stateHash(tamperedState as RunState),
        state: tamperedState,
      };
      mem.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
      return loadRunSave(mem);
    };

    const commonEnc = pending.dungeon.encounters.find((e) => e.tier === 'common')!;
    const resolvedCommonDungeon = {
      ...pending.dungeon,
      encounters: pending.dungeon.encounters.map((e) =>
        e.id === commonEnc.id ? { ...e, resolved: true } : e,
      ),
    };
    const otherUnownedRelic = CONTENT_PACK.relics.find(
      (r) => !offer.relicIds.includes(r.id) && r.rarity === 'rare',
    )!;
    const shrine = pending.dungeon.shrines[0]!;
    const vault = pending.dungeon.vaults![0]!;

    // 5F final boss state for testing forged final-floor boss reward rejection
    const finalBossCase = findSeedWithTierEncounter('boss', 5, 5, { battleRewardMode: true }, 6100);
    const finalBossWon = winBattleWithUseSkill(
      stepIntoEncounter(finalBossCase.state, finalBossCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );

    // 2F elite state with sanctuary for testing pendingSanctuaryId mutual exclusion
    const f2EliteCase = findSeedWithTierEncounter(
      'elite',
      2,
      5,
      { sanctuaryMode: true, battleRewardMode: true },
      6200,
    );
    const f2Pending = winBattleWithUseSkill(
      stepIntoEncounter(f2EliteCase.state, f2EliteCase.encounter, CONTENT_PACK),
      CONTENT_PACK,
    );
    const f2Sanctuary = f2Pending.dungeon.sanctuaries![0]!;

    // Active battle state for testing pendingBattleReward rejection in phase:'battle'
    const activeBattle = stepIntoEncounter(eliteCase.state, eliteCase.encounter, CONTENT_PACK);
    const activeBattleWithResolvedOther = {
      ...activeBattle,
      stats: { ...activeBattle.stats, battlesWon: 1 },
      dungeon: {
        ...activeBattle.dungeon,
        encounters: activeBattle.dungeon.encounters.map((e) =>
          e.id === activeBattle.battle!.encounterId
            ? e
            : e.tier === 'elite'
              ? { ...e, resolved: true }
              : e,
        ),
      },
    };

    const badCases: readonly { readonly label: string; readonly state: unknown }[] = [
      // Canonical contract (undefined | true): reject false (on both active & legacy saves) and all non-booleans even with recomputed matching stateHash
      {
        label: 'battleRewardMode=false on active save (recomputed hash)',
        state: { ...eliteCase.state, battleRewardMode: false },
      },
      {
        label: 'battleRewardMode=false on legacy save (recomputed hash)',
        state: { ...legacyRun, battleRewardMode: false },
      },
      { label: 'battleRewardMode="true"', state: { ...eliteCase.state, battleRewardMode: 'true' } },
      { label: 'battleRewardMode=1', state: { ...eliteCase.state, battleRewardMode: 1 } },
      { label: 'battleRewardMode=null', state: { ...eliteCase.state, battleRewardMode: null } },
      { label: 'battleRewardMode=[]', state: { ...eliteCase.state, battleRewardMode: [] } },

      // Forged pendingBattleReward when battleRewardMode is off/omitted
      {
        label: 'pendingBattleReward with battleRewardMode omitted',
        state: (() => {
          const { battleRewardMode: _omitted, ...rest } = pending;
          return { ...rest, lastEvents: [] };
        })(),
      },
      {
        label: 'pendingBattleReward with battleRewardMode:false',
        state: { ...pending, battleRewardMode: false, lastEvents: [] },
      },

      // Wrong phases
      {
        label: 'pendingBattleReward in gameover phase',
        state: { ...pending, phase: 'gameover', lastEvents: [] },
      },
      {
        label: 'pendingBattleReward in victory phase',
        state: { ...pending, phase: 'victory', lastEvents: [] },
      },
      {
        label: 'pendingBattleReward in reward phase',
        state: { ...pending, phase: 'reward', lastEvents: [] },
      },
      {
        label: 'pendingBattleReward in battle phase',
        state: {
          ...activeBattleWithResolvedOther,
          pendingBattleReward: offer,
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with battlesWon === 0',
        state: { ...pending, stats: { ...pending.stats, battlesWon: 0 }, lastEvents: [] },
      },

      // Encounter / source tampering
      {
        label: 'pendingBattleReward referencing unresolved encounter',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            encounters: pending.dungeon.encounters.map((e) =>
              e.id === offer.encounterId ? { ...e, resolved: false } : e,
            ),
          },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward referencing resolved common encounter',
        state: {
          ...pending,
          dungeon: resolvedCommonDungeon,
          pendingBattleReward: { ...offer, encounterId: commonEnc.id },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward source mismatch (boss on elite encounter)',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, source: 'boss' },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward phantom encounterId',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, encounterId: 'phantom_elite_99' },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward on final-floor boss (floor === maxFloors)',
        state: {
          ...finalBossWon,
          pendingBattleReward: {
            encounterId: finalBossCase.encounter.id,
            source: 'boss',
            relicIds: CONTENT_PACK.relics
              .filter((r) => r.rarity === 'rare')
              .slice(0, 3)
              .map((r) => r.id),
          },
          lastEvents: [],
        },
      },

      // Relic tampering
      {
        label: 'pendingBattleReward cherry-picked / swapped relicIds (fails deterministic derivation)',
        state: {
          ...pending,
          pendingBattleReward: {
            ...offer,
            relicIds: [otherUnownedRelic.id, offer.relicIds[1]!],
          },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward reversed relicIds order (fails deterministic derivation)',
        state: {
          ...pending,
          pendingBattleReward: {
            ...offer,
            relicIds: [...offer.relicIds].reverse(),
          },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with 3 relics on elite source',
        state: {
          ...pending,
          pendingBattleReward: {
            ...offer,
            relicIds: [...offer.relicIds, otherUnownedRelic.id],
          },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with empty relicIds',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, relicIds: [] },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with duplicate relicIds',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, relicIds: [offer.relicIds[0]!, offer.relicIds[0]!] },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with unknown relicId',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, relicIds: ['relic_not_real', offer.relicIds[1]!] },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with already-owned relic in state.relics',
        state: {
          ...pending,
          relics: [
            {
              id: offer.relicIds[0]!,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward with extra injected key',
        state: {
          ...pending,
          pendingBattleReward: { ...offer, bonus: true },
          lastEvents: [],
        },
      },

      // Mutual exclusion with shrine / vault / sanctuary
      {
        label: 'pendingBattleReward coexisting with pendingShrineOffer',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            playerPos: { ...shrine.pos },
            shrines: pending.dungeon.shrines.map((s) =>
              s.id === shrine.id ? { ...s, claimed: true } : s,
            ),
            visible: pending.dungeon.visible.map((v, i) =>
              i === shrine.pos.y * pending.dungeon.width + shrine.pos.x ? true : v,
            ),
            explored: pending.dungeon.explored.map((v, i) =>
              i === shrine.pos.y * pending.dungeon.width + shrine.pos.x ? true : v,
            ),
          },
          pendingShrineOffer: {
            shrineId: shrine.id,
            relicIds: [otherUnownedRelic.id],
          },
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward coexisting with pendingVaultId',
        state: {
          ...pending,
          dungeon: {
            ...pending.dungeon,
            playerPos: { ...vault.pos },
            visible: pending.dungeon.visible.map((v, i) =>
              i === vault.pos.y * pending.dungeon.width + vault.pos.x ? true : v,
            ),
            explored: pending.dungeon.explored.map((v, i) =>
              i === vault.pos.y * pending.dungeon.width + vault.pos.x ? true : v,
            ),
          },
          pendingVaultId: vault.id,
          lastEvents: [],
        },
      },
      {
        label: 'pendingBattleReward coexisting with pendingSanctuaryId',
        state: {
          ...f2Pending,
          dungeon: {
            ...f2Pending.dungeon,
            playerPos: { ...f2Sanctuary.pos },
            visible: f2Pending.dungeon.visible.map((v, i) =>
              i === f2Sanctuary.pos.y * f2Pending.dungeon.width + f2Sanctuary.pos.x ? true : v,
            ),
            explored: f2Pending.dungeon.explored.map((v, i) =>
              i === f2Sanctuary.pos.y * f2Pending.dungeon.width + f2Sanctuary.pos.x ? true : v,
            ),
          },
          pendingSanctuaryId: f2Sanctuary.id,
          lastEvents: [],
        },
      },
      {
        label: 'battle_reward_offered event with extra injected key',
        state: {
          ...pending,
          lastEvents: [
            {
              type: 'battle_reward_offered',
              encounterId: offer.encounterId,
              source: offer.source,
              relicIds: [...offer.relicIds],
              injected: 1,
            },
          ],
        },
      },
      {
        label: 'battle_reward_claimed event with extra injected key',
        state: {
          ...claimed,
          lastEvents: [
            {
              type: 'battle_reward_claimed',
              encounterId: offer.encounterId,
              source: offer.source,
              relicId: offer.relicIds[0]!,
              injected: 1,
            },
          ],
        },
      },
      {
        label: 'battle_reward_skipped event with extra injected key',
        state: {
          ...skipped,
          lastEvents: [
            {
              type: 'battle_reward_skipped',
              encounterId: offer.encounterId,
              source: offer.source,
              injected: 1,
            },
          ],
        },
      },

      // Tampered battle_reward_* events
      {
        label: 'battle_reward_offered event without pendingBattleReward',
        state: {
          ...skipped,
          lastEvents: [
            {
              type: 'battle_reward_offered',
              encounterId: offer.encounterId,
              source: offer.source,
              relicIds: [...offer.relicIds],
            },
          ],
        },
      },
      {
        label: 'battle_reward_offered event with mismatched relicIds',
        state: {
          ...pending,
          lastEvents: [
            {
              type: 'battle_reward_offered',
              encounterId: offer.encounterId,
              source: offer.source,
              relicIds: [otherUnownedRelic.id, offer.relicIds[1]!],
            },
          ],
        },
      },
      {
        label: 'battle_reward_claimed event for unowned relic',
        state: {
          ...skipped,
          lastEvents: [
            {
              type: 'battle_reward_claimed',
              encounterId: offer.encounterId,
              source: offer.source,
              relicId: offer.relicIds[0]!,
            },
          ],
        },
      },
      {
        label: 'battle_reward_claimed event for relic NOT in deterministic offer',
        state: {
          ...skipped,
          relics: [
            {
              id: otherUnownedRelic.id,
              active: true,
              charges: 0,
              maxCharges: null,
              triggeredCount: 0,
            },
          ],
          lastEvents: [
            {
              type: 'battle_reward_claimed',
              encounterId: offer.encounterId,
              source: offer.source,
              relicId: otherUnownedRelic.id,
            },
          ],
        },
      },
      {
        label: 'battle_reward_skipped event while pendingBattleReward still open',
        state: {
          ...pending,
          lastEvents: [
            {
              type: 'battle_reward_skipped',
              encounterId: offer.encounterId,
              source: offer.source,
            },
          ],
        },
      },
      {
        label: 'battle_reward_skipped event with battleRewardMode omitted',
        state: (() => {
          const { battleRewardMode: _omitted, ...rest } = skipped;
          return rest;
        })(),
      },
      {
        label: 'duplicate battle_reward_* events in lastEvents',
        state: {
          ...skipped,
          lastEvents: [
            { type: 'battle_reward_skipped', encounterId: offer.encounterId, source: offer.source },
            { type: 'battle_reward_skipped', encounterId: offer.encounterId, source: offer.source },
          ],
        },
      },
    ];

    for (const tc of badCases) {
      expect(writeTampered(tc.state), tc.label).toEqual({
        status: 'corrupted',
        reason: 'invalid_run_fields',
      });
    }
  });

  it('chains multi-floor F1 elite -> F2 elite -> F3 mid-boss battle rewards without ever re-offering acquired relics and round-trips every step', () => {
    const storage = createMemoryStorage();
    let run: RunState | null = null;
    for (let seed = 7000; seed < 7200; seed += 1) {
      const f1 = createRun(seed, {
        starterParty: DEFAULT_STARTERS,
        content: CONTENT_PACK,
        maxFloors: 5,
        battleRewardMode: true,
        floorThemeMode: true,
        dedupeFloorEncounters: true,
      });
      if (!f1.dungeon.encounters.some((e) => e.tier === 'elite')) continue;
      const f2Check = descendToFloor(f1, 2, CONTENT_PACK);
      if (!f2Check.dungeon.encounters.some((e) => e.tier === 'elite')) continue;
      const f3Check = descendToFloor(f2Check, 3, CONTENT_PACK);
      if (!f3Check.dungeon.encounters.some((e) => e.tier === 'boss')) continue;
      run = f1;
      break;
    }
    expect(run).not.toBeNull();

    // Floor 1 Elite -> pick option 0
    const f1Elite = run!.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const f1Won = winBattleWithUseSkill(stepIntoEncounter(run!, f1Elite, CONTENT_PACK), CONTENT_PACK);
    expect(f1Won.pendingBattleReward?.source).toBe('elite');
    expect(saveRunState(f1Won, storage, () => 100).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');
    const relic1 = f1Won.pendingBattleReward!.relicIds[0]!;
    const afterF1Claim = step(f1Won, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(afterF1Claim.relics.map((r) => r.id)).toEqual([relic1]);
    expect(saveRunState(afterF1Claim, storage, () => 200).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // Descend to Floor 2 -> Floor 2 Elite -> must NOT re-offer relic1 -> pick option 1
    const f2 = descendToFloor(afterF1Claim, 2, CONTENT_PACK);
    expect(f2.battleRewardMode).toBe(true);
    const f2Elite = f2.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite')!;
    const f2Won = winBattleWithUseSkill(stepIntoEncounter(f2, f2Elite, CONTENT_PACK), CONTENT_PACK);
    expect(f2Won.pendingBattleReward?.source).toBe('elite');
    expect(f2Won.pendingBattleReward!.relicIds).not.toContain(relic1);
    expect(saveRunState(f2Won, storage, () => 300).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');
    const relic2 = f2Won.pendingBattleReward!.relicIds[1]!;
    const afterF2Claim = step(f2Won, { type: 'choose_reward', optionIndex: 1 }, CONTENT_PACK);
    expect(afterF2Claim.relics.map((r) => r.id)).toEqual([relic1, relic2]);
    expect(saveRunState(afterF2Claim, storage, () => 400).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');

    // Descend to Floor 3 -> Floor 3 Mid-Boss -> must NOT re-offer relic1 or relic2 -> 3 rare choices -> pick option 2
    const f3 = descendToFloor(afterF2Claim, 3, CONTENT_PACK);
    expect(f3.battleRewardMode).toBe(true);
    const f3Boss = f3.dungeon.encounters.find((e) => !e.resolved && e.tier === 'boss')!;
    const f3Won = winBattleWithUseSkill(stepIntoEncounter(f3, f3Boss, CONTENT_PACK), CONTENT_PACK);
    expect(f3Won.pendingBattleReward?.source).toBe('boss');
    expect(f3Won.pendingBattleReward!.relicIds).toHaveLength(3);
    expect(f3Won.pendingBattleReward!.relicIds).not.toContain(relic1);
    expect(f3Won.pendingBattleReward!.relicIds).not.toContain(relic2);
    expect(saveRunState(f3Won, storage, () => 500).ok).toBe(true);
    expect(loadRunSave(storage).status).toBe('ok');
    const relic3 = f3Won.pendingBattleReward!.relicIds[2]!;
    const afterF3Claim = step(f3Won, { type: 'choose_reward', optionIndex: 2 }, CONTENT_PACK);
    expect(afterF3Claim.relics.map((r) => r.id)).toEqual([relic1, relic2, relic3]);
    expect(saveRunState(afterF3Claim, storage, () => 600).ok).toBe(true);
    const loadedFinal = loadRunSave(storage);
    expect(loadedFinal.status).toBe('ok');
    if (loadedFinal.status === 'ok') {
      expect(stateHash(loadedFinal.data.state)).toBe(stateHash(afterF3Claim));
      expect(loadedFinal.data.state.relics.map((r) => r.id)).toEqual([relic1, relic2, relic3]);
    }
  });

  it('contains zero forbidden originality terms across all touched files and preserves src/sim purity', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const filesToScan = [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
      path.join(repoRoot, 'src', 'save', 'progression.ts'),
      path.join(repoRoot, 'src', 'save', 'storage.ts'),
      path.join(repoRoot, 'docs', 'API.md'),
      path.join(repoRoot, 'tests', 'battle-reward-core-and-save.test.ts'),
    ];
    for (const filePath of filesToScan) {
      const text = fs.readFileSync(filePath, 'utf8');
      expect(findForbiddenTerm(text), filePath).toBeNull();
    }

    for (const simFile of [
      path.join(repoRoot, 'src', 'sim', 'types.ts'),
      path.join(repoRoot, 'src', 'sim', 'index.ts'),
    ]) {
      const text = fs.readFileSync(simFile, 'utf8');
      expect(text).not.toMatch(/\blocaleCompare\b/);
      expect(text).not.toMatch(/\bMath\.random\b/);
      expect(text).not.toMatch(/\bDate\.now\b/);
      expect(text).not.toMatch(/\.\.\/data\b/);
    }
  });
});
