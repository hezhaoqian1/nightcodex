import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import type { SettlementUnlockGoalMeta } from '../src/save/unlockGoals';
import {
  createRun,
  type ContentPack,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import {
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type LiveAdapterOptions,
} from '../src/ui/liveAdapter';
import type { AudioMixerView } from '../src/ui/viewModel';

function makeExploreRun(seed = 202670): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'corrode_moss' },
      { speciesId: 'seal_stele' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function makeBattleRun(seed = 202671, isBoss = false): RunState {
  const base = makeExploreRun(seed);
  const foe0: CreatureInstance = {
    ...base.party.members[0]!,
    uid: isBoss ? 'boss_r160_7c' : 'foe_r160_7c_0',
    speciesId: isBoss ? 'f3_boss_warden' : 'corrode_moss',
    clan: isBoss ? 'ember' : 'corrode',
    element: isBoss ? 'fire' : 'water',
    row: 'front',
    hp: 180,
    maxHp: 180,
    shield: 15,
    atk: 20,
    def: 10,
    spd: 9,
    charge: 1,
    maxCharge: 4,
    statuses: [],
    skillIds: ['basic_strike'],
  };
  const foe1: CreatureInstance = {
    ...base.party.members[1]!,
    uid: 'foe_r160_7c_1',
    speciesId: 'seal_stele',
    clan: 'seal',
    element: 'earth',
    row: 'back',
    hp: 140,
    maxHp: 140,
    shield: 0,
    atk: 16,
    def: 12,
    spd: 8,
    charge: 0,
    maxCharge: 3,
    statuses: [],
    skillIds: ['basic_strike'],
  };
  return {
    ...base,
    phase: 'battle',
    tick: 12,
    lastEvents: isBoss ? ([{ type: 'boss_charge_interrupted' }] as unknown as RunState['lastEvents']) : [],
    battle: {
      encounterId: isBoss ? 'enc_r160_boss' : 'enc_r160_duo',
      turn: 2,
      isBoss,
      allowEvade: !isBoss,
      enemies: isBoss ? [foe0] : [foe0, foe1],
      enemyIntents: [],
      bossState: isBoss
        ? {
            archetypeId: 'f5_warden_brazier',
            bossUid: foe0.uid,
            phase: 1,
            maxPhases: 3,
            phaseThresholdsBp: [6600, 3300],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          }
        : null,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      pactAttempts: 0,
      maxPactAttempts: 3,
      triggeredOnceKeys: [],
      skillCooldowns: {},
      enemyEnrageStacks: 0,
      pactFactors: {
        chanceBp: 5000,
        sameClanCount: 0,
        bondCondition: null,
        bondConditionMet: true,
        breakdown: {
          baseBp: 5000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 0,
        },
      },
    } as unknown as NonNullable<RunState['battle']>,
  };
}

function makeGameoverRun(base: RunState): RunState {
  return {
    ...base,
    phase: 'gameover',
    tick: base.tick + 1,
    battle: null,
    lastEvents: [],
    stats: {
      ...base.stats,
      deathCause: 'party_defeated',
      maxFloorReached: Math.max(base.floor, base.stats.maxFloorReached),
    },
  };
}

function makeRevokedObject<T extends object>(target: T): T {
  const { proxy, revoke } = Proxy.revocable(target, {});
  revoke();
  return proxy;
}

function makeRevokedFunction<T extends (...args: never[]) => unknown>(fn: T): T {
  const { proxy, revoke } = Proxy.revocable(fn, {});
  revoke();
  return proxy;
}

describe('[R160-7c][P1] liveAdapter fail-closed revoked-Proxy & throwing-options guards', () => {
  it('projectRunStateToViewModel(st, revokedOpts) fails closed without throwing and still projects valid state', () => {
    const explore = makeExploreRun(202672);
    const battle = makeBattleRun(202673, false);
    const gameover = makeGameoverRun(explore);

    const revokedOpts = makeRevokedObject<Record<string, unknown>>({
      content: CONTENT_PACK,
      audioMuted: true,
    }) as Parameters<typeof projectRunStateToViewModel>[1];

    const baselineExplore = projectRunStateToViewModel(explore);
    const vmExplore = projectRunStateToViewModel(explore, revokedOpts);
    expect(vmExplore).toEqual(baselineExplore);
    expect(vmExplore.seedLabel).toBe(baselineExplore.seedLabel);
    expect(vmExplore.party.length).toBe(explore.party.members.length);
    expect(vmExplore.audioMuted).toBe(false);
    expect(vmExplore.audioMixer).toBeUndefined();

    const baselineBattle = projectRunStateToViewModel(battle);
    const vmBattle = projectRunStateToViewModel(battle, revokedOpts);
    expect(vmBattle).toEqual(baselineBattle);
    expect(vmBattle.phase).toBe('battle');
    expect(vmBattle.battle?.foes.length).toBe(2);

    const baselineGo = projectRunStateToViewModel(gameover);
    const vmGo = projectRunStateToViewModel(gameover, revokedOpts);
    expect(vmGo).toEqual(baselineGo);
    expect(vmGo.phase).toBe('gameover');
    expect(vmGo.settlement).not.toBeNull();

    // Non-object / array / null options also fail closed cleanly
    for (const badOpts of [null, 42, 'bad', []]) {
      const vm = projectRunStateToViewModel(
        explore,
        badOpts as unknown as Parameters<typeof projectRunStateToViewModel>[1],
      );
      expect(vm).toEqual(baselineExplore);
    }
  });

  it('projectRunStateToViewModel(st, throwingOptionsGetters) does not throw and preserves valid unaffected fields & state', () => {
    const battle = makeBattleRun(202674, false);
    const gameover = makeGameoverRun(battle);

    // 1. All option getters throw -> projects valid state with defaults (NOT empty fallback!)
    const allThrowing = {
      get content(): ContentPack {
        throw new Error('boom-content');
      },
      get audioMuted(): boolean {
        throw new Error('boom-audioMuted');
      },
      get audioMixer(): AudioMixerView {
        throw new Error('boom-audioMixer');
      },
      get selectedTargetIndex(): number {
        throw new Error('boom-selectedTargetIndex');
      },
      get meta(): SettlementUnlockGoalMeta {
        throw new Error('boom-meta');
      },
      get lastBattleEnemies(): readonly CreatureInstance[] {
        throw new Error('boom-lastBattleEnemies');
      },
      get lastBattleWasBoss(): boolean {
        throw new Error('boom-lastBattleWasBoss');
      },
      get lastBattleWasEliteTrial(): boolean {
        throw new Error('boom-lastBattleWasEliteTrial');
      },
      get lastBattleAllowFlee(): boolean {
        throw new Error('boom-lastBattleAllowFlee');
      },
      get lastBattleEncounterId(): string {
        throw new Error('boom-lastBattleEncounterId');
      },
      get lastBattleTier(): 'boss' {
        throw new Error('boom-lastBattleTier');
      },
      get lastBattleBossArchetypeId(): 'f5_warden_brazier' {
        throw new Error('boom-lastBattleBossArchetypeId');
      },
      get lastBattleEnrageStacks(): number {
        throw new Error('boom-lastBattleEnrageStacks');
      },
      get lastBattleBossUid(): string {
        throw new Error('boom-lastBattleBossUid');
      },
      get lastBattleBossChargesInterrupted(): number {
        throw new Error('boom-lastBattleBossChargesInterrupted');
      },
      get lastBattleBossUltimatesUnleashed(): number {
        throw new Error('boom-lastBattleBossUltimatesUnleashed');
      },
    };
    const vmAllThrowBattle = projectRunStateToViewModel(battle, allThrowing);
    expect(vmAllThrowBattle).toEqual(projectRunStateToViewModel(battle));
    expect(vmAllThrowBattle.phase).toBe('battle');

    const vmAllThrowGo = projectRunStateToViewModel(gameover, allThrowing);
    expect(vmAllThrowGo).toEqual(projectRunStateToViewModel(gameover));
    expect(vmAllThrowGo.phase).toBe('gameover');

    // 2. Partial throwing getters preserve valid unaffected fields (audioMuted, audioMixer, selectedTargetIndex, content)
    const partialThrowBattle = {
      content: CONTENT_PACK,
      get audioMuted(): boolean {
        throw new Error('boom-muted-only');
      },
      audioMixer: { masterVolume: 0.75, sfxVolume: 0.45, ambienceVolume: 0.25 },
      selectedTargetIndex: 1,
      get meta(): SettlementUnlockGoalMeta {
        throw new Error('boom-meta-only');
      },
    };
    const vmPartialBattle = projectRunStateToViewModel(battle, partialThrowBattle);
    expect(vmPartialBattle.phase).toBe('battle');
    expect(vmPartialBattle.audioMuted).toBe(false);
    expect(vmPartialBattle.audioMixer).toEqual({
      masterVolume: 0.75,
      sfxVolume: 0.45,
      ambienceVolume: 0.25,
    });
    expect(vmPartialBattle.battle?.binding?.targetInstanceId).toBe('foe_r160_7c_1');
    expect(vmPartialBattle.battle?.hasExplicitTarget).toBe(true);

    // 3. Throwing selectedTargetIndex must NOT collapse battle state to empty fallback and must keep audioMuted: true
    const throwTargetOnly = {
      content: CONTENT_PACK,
      audioMuted: true,
      audioMixer: { masterVolume: 0.6, sfxVolume: 0.5, ambienceVolume: 0.3 },
      get selectedTargetIndex(): number {
        throw new Error('boom-target-only');
      },
    };
    const vmThrowTarget = projectRunStateToViewModel(battle, throwTargetOnly);
    expect(vmThrowTarget.phase).toBe('battle');
    expect(vmThrowTarget.battle?.foes.length).toBe(2);
    expect(vmThrowTarget.audioMuted).toBe(true);
    expect(vmThrowTarget.audioMixer).toEqual({
      masterVolume: 0.6,
      sfxVolume: 0.5,
      ambienceVolume: 0.3,
    });

    // 4. Proxy that self-revokes mid-read (inside audioMuted getter) does not throw
    const selfRevokeTarget = {
      content: CONTENT_PACK,
      audioMuted: true,
      audioMixer: { masterVolume: 0.7, sfxVolume: 0.7, ambienceVolume: 0.7 },
    };
    const selfRevocable = Proxy.revocable(selfRevokeTarget, {
      get(target, prop, receiver) {
        if (prop === 'audioMuted') {
          selfRevocable.revoke();
          throw new Error('self-revoked-during-audioMuted');
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const vmSelfRevoke = projectRunStateToViewModel(battle, selfRevocable.proxy);
    expect(vmSelfRevoke.phase).toBe('battle');
    expect(vmSelfRevoke.audioMuted).toBe(false);
    expect(vmSelfRevoke.audioMixer).toBeUndefined();
  });

  it('projectRunStateToViewModel fails closed on revoked/hostile audioMixer, content, meta, and lastBattleEnemies', () => {
    const explore = makeExploreRun(202675);
    const gameover = makeGameoverRun(explore);
    const baselineExplore = projectRunStateToViewModel(explore);
    const baselineGo = projectRunStateToViewModel(gameover);

    // 1. Revoked audioMixer Proxy -> audioMixer: undefined
    const revokedMixer = makeRevokedObject<AudioMixerView>({
      masterVolume: 0.8,
      sfxVolume: 0.8,
      ambienceVolume: 0.8,
    });
    const vmRevokedMixer = projectRunStateToViewModel(explore, { audioMixer: revokedMixer });
    expect(vmRevokedMixer).toEqual(baselineExplore);
    expect(vmRevokedMixer.audioMixer).toBeUndefined();

    // 2. audioMixer with throwing getter on one field preserves valid sibling fields & clamps throwing field to default
    const throwingFieldMixer = {
      get masterVolume(): number {
        throw new Error('boom-masterVolume');
      },
      sfxVolume: 0.35,
      ambienceVolume: 0.2,
    } as unknown as AudioMixerView;
    const vmThrowMixerField = projectRunStateToViewModel(explore, {
      audioMixer: throwingFieldMixer,
    });
    expect(vmThrowMixerField.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 0.35,
      ambienceVolume: 0.2,
    });

    // 3. audioMixer Proxy with throwing getOwnPropertyDescriptor trap fails closed to defaults without throwing
    const hostileDescMixer = new Proxy(
      { masterVolume: 0.9, sfxVolume: 0.9, ambienceVolume: 0.9 },
      {
        getOwnPropertyDescriptor() {
          throw new Error('boom-getOwnPropertyDescriptor');
        },
      },
    ) as unknown as AudioMixerView;
    const vmHostileDescMixer = projectRunStateToViewModel(explore, {
      audioMixer: hostileDescMixer,
    });
    expect(vmHostileDescMixer.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 1,
      ambienceVolume: 1,
    });

    // 4. Revoked content Proxy -> default index without throwing
    const revokedContent = makeRevokedObject<ContentPack>({ ...CONTENT_PACK });
    const vmRevokedContent = projectRunStateToViewModel(explore, { content: revokedContent });
    expect(vmRevokedContent).toEqual(baselineExplore);
    const vmRevokedContentGo = projectRunStateToViewModel(gameover, { content: revokedContent });
    expect(vmRevokedContentGo).toEqual(baselineGo);

    // 5. Hostile content Proxy whose isExtensible trap throws on Object.isFrozen(content)
    const hostileFrozenContent = new Proxy(
      { ...CONTENT_PACK },
      {
        isExtensible() {
          throw new Error('boom-isExtensible');
        },
      },
    ) as unknown as ContentPack;
    const vmHostileFrozen = projectRunStateToViewModel(explore, { content: hostileFrozenContent });
    expect(vmHostileFrozen.seedLabel).toBe(baselineExplore.seedLabel);
    expect(vmHostileFrozen.party.length).toBe(explore.party.members.length);

    // 6. Hostile content Proxy whose property getters throw (both explore & gameover!)
    const throwingContent = new Proxy(
      {},
      {
        get() {
          throw new Error('boom-content-get');
        },
      },
    ) as unknown as ContentPack;
    const vmThrowContentExplore = projectRunStateToViewModel(explore, { content: throwingContent });
    expect(vmThrowContentExplore.seedLabel).toBe(baselineExplore.seedLabel);
    expect(vmThrowContentExplore.party.length).toBe(explore.party.members.length);
    const vmThrowContentGo = projectRunStateToViewModel(gameover, { content: throwingContent });
    expect(vmThrowContentGo.phase).toBe('gameover');
    expect(vmThrowContentGo.settlement).not.toBeNull();

    // 7. Revoked meta & revoked lastBattleEnemies on gameover state fail closed cleanly
    const revokedMeta = makeRevokedObject<SettlementUnlockGoalMeta>({
      bestFloor: 4,
      runsCompleted: 2,
    });
    const revokedEnemies = makeRevokedObject<CreatureInstance[]>([
      explore.party.members[0]!,
    ]);
    const vmRevokedSettlementOpts = projectRunStateToViewModel(gameover, {
      content: CONTENT_PACK,
      meta: revokedMeta,
      lastBattleEnemies: revokedEnemies,
    });
    expect(vmRevokedSettlementOpts.phase).toBe('gameover');
    expect(vmRevokedSettlementOpts.settlement).not.toBeNull();
  });

  it('createLiveViewModelSource(() => st, revokedOpts) survives construction & getSnapshot and projects st cleanly', () => {
    const explore = makeExploreRun(202676);
    const baseline = projectRunStateToViewModel(explore);
    const revokedOpts = makeRevokedObject<LiveAdapterOptions>({
      content: CONTENT_PACK,
      getAudioMuted: () => true,
      getAudioMixer: () => ({ masterVolume: 0.8, sfxVolume: 0.7, ambienceVolume: 0.6 }),
      getSelectedTargetIndex: () => 0,
      getMetaProgress: () => ({ bestFloor: 5, runsCompleted: 1 }),
    });

    const source = createLiveViewModelSource(() => explore, revokedOpts);
    const vm1 = source.getSnapshot();
    const vm2 = source.getSnapshot();
    expect(vm1).toEqual(baseline);
    expect(vm2).toBe(vm1);
    expect(vm1.seedLabel).toBe(baseline.seedLabel);
    expect(vm1.audioMuted).toBe(false);
    expect(vm1.audioMixer).toBeUndefined();
  });

  it('createLiveViewModelSource survives options or content Proxy revoked AFTER construction', () => {
    const explore = makeExploreRun(202677);
    const gameover = makeGameoverRun(explore);

    // 1. options valid at construction + 1st getSnapshot, revoked before 2nd getSnapshot
    const optsRevocable = Proxy.revocable<LiveAdapterOptions>(
      {
        content: CONTENT_PACK,
        getAudioMuted: () => true,
        getAudioMixer: () => ({ masterVolume: 0.8, sfxVolume: 0.6, ambienceVolume: 0.4 }),
      },
      {},
    );
    const src1 = createLiveViewModelSource(() => explore, optsRevocable.proxy);
    const firstVm = src1.getSnapshot();
    expect(firstVm.audioMuted).toBe(true);
    expect(firstVm.audioMixer).toEqual({
      masterVolume: 0.8,
      sfxVolume: 0.6,
      ambienceVolume: 0.4,
    });
    expect(firstVm.seedLabel).toBe(projectRunStateToViewModel(explore).seedLabel);

    optsRevocable.revoke();
    const secondVm = src1.getSnapshot();
    expect(secondVm).toEqual(projectRunStateToViewModel(explore));
    expect(secondVm.audioMuted).toBe(false);
    expect(secondVm.audioMixer).toBeUndefined();

    // 2. content itself is a revocable Proxy over CONTENT_PACK, revoked before gameover getSnapshot
    const contentRevocable = Proxy.revocable<ContentPack>(CONTENT_PACK, {});
    let curState: RunState = explore;
    const src2 = createLiveViewModelSource(() => curState, {
      content: contentRevocable.proxy,
    });
    const preRevokeVm = src2.getSnapshot();
    expect(preRevokeVm.seedLabel).toBe(projectRunStateToViewModel(explore).seedLabel);

    contentRevocable.revoke();
    curState = gameover;
    const postRevokeVm = src2.getSnapshot();
    expect(postRevokeVm.phase).toBe('gameover');
    expect(postRevokeVm.settlement).not.toBeNull();
    expect(postRevokeVm.seedLabel).toBe(projectRunStateToViewModel(gameover).seedLabel);
  });

  it('createLiveViewModelSource fails closed on throwing getters/callbacks/revoked returns/throwing getState without poisoning subsequent snapshots', () => {
    const battle = makeBattleRun(202678, false);
    const bossBattle = makeBattleRun(202679, true);
    const bossGameover = makeGameoverRun(bossBattle);

    // 1. Throwing getters on options object itself
    const throwingOptGetters: LiveAdapterOptions = {
      get content(): ContentPack {
        throw new Error('boom-opt-content');
      },
      get getAudioMuted(): () => boolean {
        throw new Error('boom-opt-getAudioMuted');
      },
      get getAudioMixer(): () => AudioMixerView | undefined {
        throw new Error('boom-opt-getAudioMixer');
      },
      get getSelectedTargetIndex(): () => number | undefined {
        throw new Error('boom-opt-getSelectedTargetIndex');
      },
      get getMetaProgress(): () => SettlementUnlockGoalMeta | null {
        throw new Error('boom-opt-getMetaProgress');
      },
    };
    const srcGetters = createLiveViewModelSource(() => battle, throwingOptGetters);
    const vmGetters = srcGetters.getSnapshot();
    expect(vmGetters).toEqual(projectRunStateToViewModel(battle));
    expect(vmGetters.phase).toBe('battle');

    // 2. Non-function callbacks & revoked Proxy function callbacks
    const revokedFn = makeRevokedFunction(() => true);
    const badCallbacks = {
      content: CONTENT_PACK,
      getAudioMuted: revokedFn,
      getAudioMixer: 123 as unknown as LiveAdapterOptions['getAudioMixer'],
      getSelectedTargetIndex: {} as unknown as LiveAdapterOptions['getSelectedTargetIndex'],
      getMetaProgress: makeRevokedFunction(() => ({ bestFloor: 3 })),
    } as unknown as LiveAdapterOptions;
    const srcBadCb = createLiveViewModelSource(() => bossGameover, badCallbacks);
    const vmBadCb = srcBadCb.getSnapshot();
    expect(vmBadCb.phase).toBe('gameover');
    expect(vmBadCb.audioMuted).toBe(false);
    expect(vmBadCb.audioMixer).toBeUndefined();
    expect(vmBadCb.settlement).not.toBeNull();

    // 3. Throwing callbacks + revoked Proxy returns + recovery (NO poisoning!)
    let shouldThrowCallbacks = false;
    let returnRevokedMixer = false;
    let mutedVal = true;
    let targetVal = 1;
    let mixerVal: AudioMixerView = { masterVolume: 0.9, sfxVolume: 0.7, ambienceVolume: 0.5 };
    let metaVal: SettlementUnlockGoalMeta | null = { bestFloor: 4, runsCompleted: 2 };
    let curBattleOrGo: RunState = battle;
    const revokedMixer = makeRevokedObject<AudioMixerView>({
      masterVolume: 0.5,
      sfxVolume: 0.5,
      ambienceVolume: 0.5,
    });
    const revokedMeta = makeRevokedObject<SettlementUnlockGoalMeta>({
      bestFloor: 5,
      runsCompleted: 3,
    });

    const srcRecover = createLiveViewModelSource(() => curBattleOrGo, {
      content: CONTENT_PACK,
      getAudioMuted: () => {
        if (shouldThrowCallbacks) throw new Error('boom-getAudioMuted');
        return mutedVal;
      },
      getAudioMixer: () => {
        if (shouldThrowCallbacks) throw new Error('boom-getAudioMixer');
        return returnRevokedMixer ? revokedMixer : mixerVal;
      },
      getSelectedTargetIndex: () => {
        if (shouldThrowCallbacks) throw new Error('boom-getSelectedTargetIndex');
        return targetVal;
      },
      getMetaProgress: () => {
        if (shouldThrowCallbacks) throw new Error('boom-getMetaProgress');
        return returnRevokedMixer ? revokedMeta : metaVal;
      },
    });

    const r1 = srcRecover.getSnapshot();
    expect(r1.phase).toBe('battle');
    expect(r1.audioMuted).toBe(true);
    expect(r1.audioMixer).toEqual(mixerVal);
    expect(r1.battle?.binding?.targetInstanceId).toBe('foe_r160_7c_1');
    expect(r1.battle?.hasExplicitTarget).toBe(true);

    // Trigger throwing callbacks -> must still project valid battle with fail-closed defaults
    shouldThrowCallbacks = true;
    const r2 = srcRecover.getSnapshot();
    expect(r2.phase).toBe('battle');
    expect(r2.audioMuted).toBe(false);
    expect(r2.audioMixer).toBeUndefined();
    expect(r2.battle?.binding?.targetInstanceId).toBe('foe_r160_7c_0');
    expect(r2.battle?.hasExplicitTarget).toBeUndefined();

    // Return revoked Proxy from getAudioMixer & getMetaProgress on gameover -> fails closed cleanly
    shouldThrowCallbacks = false;
    returnRevokedMixer = true;
    curBattleOrGo = makeGameoverRun(battle);
    const r3 = srcRecover.getSnapshot();
    expect(r3.phase).toBe('gameover');
    expect(r3.audioMuted).toBe(true);
    expect(r3.audioMixer).toBeUndefined();
    expect(r3.settlement).not.toBeNull();

    // Recover with fresh valid values -> reflects new values with zero poisoning
    returnRevokedMixer = false;
    curBattleOrGo = battle;
    mutedVal = false;
    targetVal = 1;
    mixerVal = { masterVolume: 0.4, sfxVolume: 0.3, ambienceVolume: 0.2 };
    metaVal = { bestFloor: 5, runsCompleted: 4 };
    const r4 = srcRecover.getSnapshot();
    expect(r4.phase).toBe('battle');
    expect(r4.audioMuted).toBe(false);
    expect(r4.audioMixer).toEqual(mixerVal);
    expect(r4.battle?.binding?.targetInstanceId).toBe('foe_r160_7c_1');
    expect(r4.battle?.hasExplicitTarget).toBe(true);

    // 4. Throwing getState() & transient revoked RunState mid-session MUST NOT throw AND MUST NOT poison lastBattle* tracking!
    let stateMode: 'boss' | 'throw' | 'revoked' | 'gameover' = 'boss';
    const revokedRunState = makeRevokedObject<RunState>({ ...bossBattle });
    const srcStateThrow = createLiveViewModelSource(
      () => {
        if (stateMode === 'throw') {
          throw new Error('boom-getState');
        }
        if (stateMode === 'revoked') {
          return revokedRunState;
        }
        return stateMode === 'boss' ? bossBattle : bossGameover;
      },
      { content: CONTENT_PACK, getAudioMuted: () => true },
    );
    const s1 = srcStateThrow.getSnapshot();
    expect(s1.phase).toBe('battle');

    stateMode = 'throw';
    const s2 = srcStateThrow.getSnapshot();
    expect(s2.phase).toBe('explore');
    expect(s2.audioMuted).toBe(true);

    stateMode = 'revoked';
    const s2b = srcStateThrow.getSnapshot();
    expect(s2b.phase).toBe('explore');
    expect(s2b.audioMuted).toBe(true);

    // Transition to gameover -> boss battle charge-interrupt tracking MUST still be intact!
    stateMode = 'gameover';
    const s3 = srcStateThrow.getSnapshot();
    expect(s3.phase).toBe('gameover');
    expect(s3.settlement?.defeatPostmortem ?? '').toContain('已化解镇守');

    // 5. getAudioMixer returning a throwing-getter mixer object fails closed per field
    const srcThrowMixerField = createLiveViewModelSource(() => battle, {
      content: CONTENT_PACK,
      getAudioMixer: () =>
        ({
          get masterVolume(): number {
            throw new Error('boom-live-masterVolume');
          },
          sfxVolume: 0.4,
          ambienceVolume: 0.2,
        }) as unknown as AudioMixerView,
    });
    const vmThrowLiveMixer = srcThrowMixerField.getSnapshot();
    expect(vmThrowLiveMixer.audioMixer).toEqual({
      masterVolume: 0.55,
      sfxVolume: 0.4,
      ambienceVolume: 0.2,
    });

    // 6. Non-function & revoked Proxy function getState fail closed without throwing
    const srcNullGetState = createLiveViewModelSource(
      null as unknown as () => RunState,
      { content: CONTENT_PACK },
    );
    expect(() => srcNullGetState.getSnapshot()).not.toThrow();

    const revokedGetState = makeRevokedFunction(() => battle);
    const srcRevokedGetState = createLiveViewModelSource(revokedGetState, {
      content: CONTENT_PACK,
    });
    expect(() => srcRevokedGetState.getSnapshot()).not.toThrow();
  });

  it('preserves zero-regression normal options parity for projectRunStateToViewModel & createLiveViewModelSource', () => {
    const battle = makeBattleRun(202680, false);
    const bossBattle = makeBattleRun(202681, true);
    const bossGameover = makeGameoverRun(bossBattle);
    const mixer: AudioMixerView = { masterVolume: 0.65, sfxVolume: 0.85, ambienceVolume: 0.35 };
    const meta: SettlementUnlockGoalMeta = { bestFloor: 5, runsCompleted: 3 };

    // 1. projectRunStateToViewModel full options parity
    const vmBattle = projectRunStateToViewModel(battle, {
      content: CONTENT_PACK,
      audioMuted: true,
      audioMixer: mixer,
      selectedTargetIndex: 1,
    });
    expect(vmBattle.audioMuted).toBe(true);
    expect(vmBattle.audioMixer).toEqual(mixer);
    expect(vmBattle.battle?.binding?.targetInstanceId).toBe('foe_r160_7c_1');
    expect(vmBattle.battle?.hasExplicitTarget).toBe(true);

    const vmBossGo = projectRunStateToViewModel(bossGameover, {
      content: CONTENT_PACK,
      audioMuted: false,
      audioMixer: mixer,
      meta,
      lastBattleEnemies: bossBattle.battle!.enemies,
      lastBattleWasBoss: true,
      lastBattleWasEliteTrial: false,
      lastBattleAllowFlee: false,
      lastBattleEncounterId: bossBattle.battle!.encounterId,
      lastBattleTier: 'boss',
      lastBattleBossArchetypeId: 'f5_warden_brazier',
      lastBattleEnrageStacks: 2,
      lastBattleBossUid: bossBattle.battle!.enemies[0]!.uid,
      lastBattleBossChargesInterrupted: 1,
      lastBattleBossUltimatesUnleashed: 0,
    });
    expect(vmBossGo.phase).toBe('gameover');
    expect(vmBossGo.audioMixer).toEqual(mixer);
    expect(vmBossGo.settlement?.defeatPostmortem ?? '').toContain('已化解镇守');

    // 2. createLiveViewModelSource method-style options preserving `this` binding
    const methodOptions = {
      content: CONTENT_PACK,
      mutedFlag: true,
      targetIdx: 1,
      mixerState: mixer,
      metaState: meta,
      getAudioMuted(this: { mutedFlag: boolean }): boolean {
        return this.mutedFlag;
      },
      getAudioMixer(this: { mixerState: AudioMixerView }): AudioMixerView {
        return this.mixerState;
      },
      getSelectedTargetIndex(this: { targetIdx: number }): number {
        return this.targetIdx;
      },
      getMetaProgress(this: { metaState: SettlementUnlockGoalMeta }): SettlementUnlockGoalMeta {
        return this.metaState;
      },
    };
    const src = createLiveViewModelSource(() => battle, methodOptions);
    const liveVm = src.getSnapshot();
    expect(liveVm).toEqual(vmBattle);
  });

  it('obeys all static source redlines in src/ui/liveAdapter.ts and this test file', () => {
    const adapterPath = path.resolve(process.cwd(), 'src/ui/liveAdapter.ts');
    const adapterSrc = fs.readFileSync(adapterPath, 'utf8');
    const testPath = path.resolve(
      process.cwd(),
      'tests/r160-audit-r160-7c-liveadapter-options-proxy.test.ts',
    );
    const testSrc = fs.readFileSync(testPath, 'utf8');

    const anyTypeRe = new RegExp('(?::\\s*a' + 'ny\\b|\\bas\\s+a' + 'ny\\b|<a' + 'ny>|\\ba' + 'ny\\[\\])');
    const tsDirectiveRe = new RegExp('@ts-(?:ignore|expect-error|nocheck)');
    const mathRandomRe = new RegExp('Math\\.ran' + 'dom\\b');
    const hexBannedRe = new RegExp('#(?:FF' + 'FFFF|00' + '0000)', 'i');
    const starBanned = String.fromCharCode(0x2605);
    const diaoxueBanned = String.fromCharCode(0x6389, 0x8840);
    const bannedFranchiseRe = new RegExp('\\bp' + 'oke', 'i');
    const upperStatRe = new RegExp('\\b(?:' + ['H' + 'P', 'A' + 'TK', 'D' + 'EF', 'S' + 'PD', 'R' + 'NG', 'D' + 'PS', 'E' + 'OT'].join('|') + ')\\b');
    const innerHtmlRe = new RegExp('inner' + 'HTML');
    const deepSimImportRe = /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/;

    expect(adapterSrc).not.toMatch(anyTypeRe);
    expect(adapterSrc).not.toMatch(tsDirectiveRe);
    expect(adapterSrc).not.toMatch(mathRandomRe);
    expect(adapterSrc).not.toMatch(hexBannedRe);
    expect(adapterSrc.includes(starBanned)).toBe(false);
    expect(adapterSrc.includes(diaoxueBanned)).toBe(false);
    expect(adapterSrc).not.toMatch(bannedFranchiseRe);
    expect(adapterSrc).not.toMatch(upperStatRe);
    expect(adapterSrc).not.toMatch(innerHtmlRe);
    expect(adapterSrc).not.toMatch(deepSimImportRe);
    expect(findForbiddenTerm(adapterSrc)).toBeNull();

    expect(testSrc).not.toMatch(anyTypeRe);
    expect(testSrc).not.toMatch(tsDirectiveRe);
    expect(testSrc).not.toMatch(mathRandomRe);
    expect(testSrc).not.toMatch(hexBannedRe);
    expect(testSrc.includes(starBanned)).toBe(false);
    expect(testSrc.includes(diaoxueBanned)).toBe(false);
    expect(testSrc).not.toMatch(bannedFranchiseRe);
    expect(testSrc).not.toMatch(innerHtmlRe);
    expect(findForbiddenTerm(testSrc)).toBeNull();
  });
});
