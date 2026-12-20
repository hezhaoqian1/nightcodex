import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CombatBurstLimiter,
  DEFAULT_COMBAT_BURST_LIMITER_CONFIG,
  buildElementalCombatVoice,
  buildLevelUpVoice,
  isValidElementId as isValidAudioElementId,
  resolveCombatPriority,
  type CombatBurstLimiterConfig,
  type ElementalCombatSfxParams,
  type ElementalCombatVoiceInput,
  type LevelUpVoiceInput,
  type LevelUpVoiceOptions,
  type ProceduralVoiceResources,
} from '../src/audio/elementSfx';
import {
  buildBlockedThudVoice,
  buildBossChargeVoice,
  buildBossElementShiftVoice,
  buildBossInterruptPayoffVoice,
  buildBossSummonVoice,
  buildBuffGainVoice,
  buildCorrodeTideSurgeVoice,
  buildDefeatStingerVoice,
  buildEliteTrialVoice,
  buildEncounterDispersedVoice,
  buildEncounterStartVoice,
  buildEvadeWhooshVoice,
  buildFloorDescendVoice,
  buildLandmarkRitualVoice,
  buildLoreVaultChimeVoice,
  buildRelicSynergyVoice,
  buildRunRelightVoice,
  buildShieldGainVoice,
  buildSteleBrazierIgniteVoice,
  buildTrapTriggerVoice,
  buildVaultAlarmVoice,
  buildVictoryFanfareVoice,
  buildWaitSettleVoice,
} from '../src/audio/eventVoices';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  BATTLE_ENTRANCE_FAST_NON_BOSS_MS,
  BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS,
  BATTLE_ENTRANCE_MS,
} from '../src/render/battleEntrance';
import {
  BATTLE_FIXED_ANCHORS,
  BATTLE_STAGE_SLOTS,
  HUD_BANDS,
  SPRITE_NORMALIZED,
  SPRITE_SIZES,
  TILE_METRICS,
  VIEWPORT,
} from '../src/render/coords';
import {
  CLAN_COLORS,
  CLAN_LABELS,
  ELEMENT_COLORS,
  ELEMENT_LABELS,
  PALETTE,
  PALETTE_NUM,
} from '../src/render/palette';
import { isValidElementId as isValidVfxElementId } from '../src/render/vfxElements';
import {
  KNOWN_AFFIX_IDS,
  KNOWN_RELIC_IDS,
  KNOWN_SPECIES_IDS,
  VALID_CODEX_ENTRY_KEYS,
  VALID_CODEX_KEYS,
  VALID_LAST_RUN_SUMMARY_KEYS,
  VALID_META_PROGRESS_KEYS,
  VALID_META_UNLOCK_NOTICE_KEYS,
  exportMetaBackupCode,
  importMetaBackupCode,
  isValidCodexSnapshot,
  isValidMetaProgress,
  resolveEffectiveKnownSets,
} from '../src/save/chronicle';
import { DIFFICULTY_IDS } from '../src/save/chronicleCore';
import {
  ONBOARDING_FUNNEL_STEPS,
  ONBOARDING_FUNNEL_STEP_LABELS,
} from '../src/save/onboardingFunnel';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  computeContentPackFingerprint,
  createReplayRecorder,
  materializeReplayLoadout,
  snapshotReplayLoadout,
  type ReplayRecorderOptions,
} from '../src/save/replay';
import type { ContentPack, Input, Loadout, RunState } from '../src/sim/index';

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeThrowingGetterObject(keys: readonly string[], base: Record<string, unknown> = {}): Record<string, unknown> {
  const obj: Record<string, unknown> = { ...base };
  for (const key of keys) {
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`hostile_getter_${key}`);
      },
    });
  }
  return obj;
}

function createMinimalAudioHarness(startTimeSec = 1.0): {
  readonly ctx: AudioContext;
  readonly dest: GainNode;
  readonly resources: ProceduralVoiceResources;
  readonly sources: AudioScheduledSourceNode[];
  readonly nodes: AudioNode[];
} {
  const makeParam = (initial = 0) => ({
    value: initial,
    setValueAtTime: () => {},
    linearRampToValueAtTime: () => {},
    exponentialRampToValueAtTime: () => {},
    cancelScheduledValues: () => {},
  });
  const makeNode = () => ({
    connect: () => {},
    disconnect: () => {},
  });
  const ctx = {
    sampleRate: 48000,
    currentTime: startTimeSec,
    createOscillator: () => ({
      ...makeNode(),
      type: 'sine' as OscillatorType,
      frequency: makeParam(440),
      onended: null,
      start: () => {},
      stop: () => {},
    }),
    createGain: () => ({
      ...makeNode(),
      gain: makeParam(1),
    }),
    createBiquadFilter: () => ({
      ...makeNode(),
      type: 'lowpass' as BiquadFilterType,
      frequency: makeParam(1000),
      Q: makeParam(1),
      gain: makeParam(0),
    }),
    createBufferSource: () => ({
      ...makeNode(),
      buffer: null,
      loop: false,
      onended: null,
      start: () => {},
      stop: () => {},
    }),
  } as unknown as AudioContext;
  const dest = ctx.createGain();
  const sources: AudioScheduledSourceNode[] = [];
  const nodes: AudioNode[] = [];
  const resources: ProceduralVoiceResources = {
    ctx,
    dest,
    startTimeSec,
    whiteNoiseBuffer: { duration: 1.0, length: 48000, sampleRate: 48000, numberOfChannels: 1 } as AudioBuffer,
    pinkNoiseBuffer: { duration: 1.0, length: 48000, sampleRate: 48000, numberOfChannels: 1 } as AudioBuffer,
    rng: () => 0.5,
    sources,
    nodes,
  };
  return { ctx, dest, resources, sources, nodes };
}

function assertCleanContractError(
  fn: () => unknown,
  expectedCtor: ErrorConstructor,
  expectedPattern?: RegExp,
): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(expectedCtor);
  const msg = caught instanceof Error ? caught.message : String(caught);
  expect(msg).not.toMatch(/proxy that has been revoked/i);
  expect(msg).not.toMatch(/Cannot perform '(?:IsArray|get|getOwnPropertyDescriptor|getPrototypeOf|ownKeys)'/i);
  expect(msg).not.toMatch(/Cannot convert a Symbol/i);
  if (expectedPattern !== undefined) {
    expect(msg).toMatch(expectedPattern);
  }
}

// =============================================================================
// 1. [R163-3][P1] Runtime-mutable exported Set / Array / Record singletons
// =============================================================================

describe('[R163-3][P1] chronicle.ts / chronicleCore.ts / onboardingFunnel.ts immutable singletons', () => {
  const EXPORTED_CHRONICLE_SETS: ReadonlyArray<readonly [string, ReadonlySet<string>]> = [
    ['VALID_CODEX_KEYS', VALID_CODEX_KEYS],
    ['VALID_CODEX_ENTRY_KEYS', VALID_CODEX_ENTRY_KEYS],
    ['VALID_LAST_RUN_SUMMARY_KEYS', VALID_LAST_RUN_SUMMARY_KEYS],
    ['VALID_META_UNLOCK_NOTICE_KEYS', VALID_META_UNLOCK_NOTICE_KEYS],
    ['VALID_META_PROGRESS_KEYS', VALID_META_PROGRESS_KEYS],
    ['KNOWN_SPECIES_IDS', KNOWN_SPECIES_IDS],
    ['KNOWN_RELIC_IDS', KNOWN_RELIC_IDS],
    ['KNOWN_AFFIX_IDS', KNOWN_AFFIX_IDS],
  ];

  it('freezes all 8 exported chronicle Sets, blocks .add/.delete/.clear, and survives Set.prototype.clear/add/delete attacks', () => {
    const validMeta = createDefaultMetaProgress(CONTENT_PACK);
    const exportedBackup = exportMetaBackupCode(validMeta, { content: CONTENT_PACK });
    expect(exportedBackup.ok).toBe(true);
    if (!exportedBackup.ok) {
      return;
    }

    for (const [name, setObj] of EXPORTED_CHRONICLE_SETS) {
      const baseline = [...setObj];
      expect(baseline.length, `${name} baseline non-empty`).toBeGreaterThan(0);
      expect(setObj instanceof Set, `${name} instanceof Set`).toBe(true);
      expect(Object.isFrozen(setObj), `${name} must be frozen`).toBe(true);

      const firstKey = baseline[0]!;
      const mutable = setObj as Set<string>;

      try {
        expect(() => mutable.add('__evil_key__'), `${name}.add must throw`).toThrow(TypeError);
        expect(() => mutable.delete(firstKey), `${name}.delete must throw`).toThrow(TypeError);
        expect(() => mutable.clear(), `${name}.clear must throw`).toThrow(TypeError);

        // Even prototype-level Set.prototype.clear/add/delete must NOT poison reads or validators
        Set.prototype.clear.call(setObj);
        expect(setObj.size, `${name}.size intact after Set.prototype.clear.call`).toBe(baseline.length);
        expect(setObj.has(firstKey), `${name}.has intact after Set.prototype.clear.call`).toBe(true);
        expect([...setObj], `${name} iteration intact after Set.prototype.clear.call`).toEqual(baseline);

        Set.prototype.add.call(setObj, '__proto_injected__');
        expect(setObj.has('__proto_injected__'), `${name} ignores Set.prototype.add.call`).toBe(false);
        expect(setObj.size, `${name}.size unchanged after Set.prototype.add.call`).toBe(baseline.length);

        Set.prototype.delete.call(setObj, firstKey);
        expect(setObj.has(firstKey), `${name}.has intact after Set.prototype.delete.call`).toBe(true);

        const collected: string[] = [];
        setObj.forEach((v) => collected.push(v));
        expect(collected).toEqual(baseline);
        expect([...setObj.keys()]).toEqual(baseline);
        expect([...setObj.values()]).toEqual(baseline);
        expect([...setObj.entries()]).toEqual(baseline.map((v) => [v, v]));
      } finally {
        // Restore only if an unpatched Set actually lost entries so other tests stay isolated
        if (setObj.size !== baseline.length || !setObj.has(firstKey)) {
          Set.prototype.clear.call(setObj);
          for (const k of baseline) {
            Set.prototype.add.call(setObj, k);
          }
        }
      }
    }

    // Core validators and backup import MUST remain 100% functional after prototype attacks
    expect(isValidMetaProgress(validMeta, { content: CONTENT_PACK })).toBe(true);
    expect(isValidCodexSnapshot(validMeta.codex)).toBe(true);
    const resolved = resolveEffectiveKnownSets();
    expect(resolved.knownAffixIds).toBe(KNOWN_AFFIX_IDS);
    expect(resolved.knownRelicIds).toBe(KNOWN_RELIC_IDS);
    expect(resolved.knownRelicIds.size).toBe(CONTENT_PACK.relics.length);
    const imported = importMetaBackupCode(exportedBackup.code, validMeta, {
      mode: 'replace',
      content: CONTENT_PACK,
    });
    expect(imported.ok).toBe(true);
  });

  it('deep-freezes DIFFICULTY_IDS, ONBOARDING_FUNNEL_STEPS, and ONBOARDING_FUNNEL_STEP_LABELS', () => {
    expect(Object.isFrozen(DIFFICULTY_IDS)).toBe(true);
    expect(() => {
      (DIFFICULTY_IDS as unknown as string[])[0] = 'evil';
    }).toThrow(TypeError);
    expect(() => {
      (DIFFICULTY_IDS as unknown as string[]).push('evil');
    }).toThrow(TypeError);

    expect(Object.isFrozen(ONBOARDING_FUNNEL_STEPS)).toBe(true);
    expect(() => {
      (ONBOARDING_FUNNEL_STEPS as unknown as string[])[0] = 'evil_step';
    }).toThrow(TypeError);
    expect(() => {
      (ONBOARDING_FUNNEL_STEPS as unknown as string[]).push('evil_step');
    }).toThrow(TypeError);

    expect(Object.isFrozen(ONBOARDING_FUNNEL_STEP_LABELS)).toBe(true);
    expect(() => {
      (ONBOARDING_FUNNEL_STEP_LABELS as Record<string, string>)['run1_started'] = 'hacked';
    }).toThrow(TypeError);
    expect(() => {
      (ONBOARDING_FUNNEL_STEP_LABELS as Record<string, string>)['evil_step'] = 'hacked';
    }).toThrow(TypeError);
  });
});

// =============================================================================
// 2. [R163-4b][P1] Unfrozen exported catalogs in palette / coords / battleEntrance
// =============================================================================

describe('[R163-4b][P1] palette.ts / coords.ts / battleEntrance.ts deep-frozen catalogs', () => {
  it('deep-freezes all exported palette catalogs and blocks ELEMENT_COLORS poisoning of isValidElementId', () => {
    expect(Object.isFrozen(PALETTE)).toBe(true);
    expect(Object.isFrozen(ELEMENT_COLORS)).toBe(true);
    expect(Object.isFrozen(CLAN_COLORS)).toBe(true);
    expect(Object.isFrozen(ELEMENT_LABELS)).toBe(true);
    expect(Object.isFrozen(CLAN_LABELS)).toBe(true);
    expect(Object.isFrozen(PALETTE_NUM)).toBe(true);

    for (const clan of Object.keys(CLAN_LABELS) as Array<keyof typeof CLAN_LABELS>) {
      expect(Object.isFrozen(CLAN_LABELS[clan]), `CLAN_LABELS.${clan} must be frozen`).toBe(true);
    }

    expect(() => {
      (ELEMENT_COLORS as Record<string, string>)['evil_el'] = '#112233';
    }).toThrow(TypeError);
    expect(isValidVfxElementId('evil_el')).toBe(false);
    expect(isValidAudioElementId('evil_el')).toBe(false);

    expect(() => {
      (PALETTE as Record<string, string>)['bgAbyss'] = '#ffffff';
    }).toThrow(TypeError);
    expect(() => {
      (CLAN_COLORS as Record<string, string>)['evil_clan'] = '#112233';
    }).toThrow(TypeError);
    expect(() => {
      (ELEMENT_LABELS as Record<string, string>)['fire'] = 'hacked';
    }).toThrow(TypeError);
    expect(() => {
      (CLAN_LABELS.corrode as { name: string }).name = 'hacked';
    }).toThrow(TypeError);
    expect(() => {
      (PALETTE_NUM as Record<string, number>)['bgAbyss'] = 0xffffff;
    }).toThrow(TypeError);
  });

  it('deep-freezes all exported layout constants in coords.ts and timing constants in battleEntrance.ts', () => {
    expect(Object.isFrozen(VIEWPORT)).toBe(true);
    expect(Object.isFrozen(HUD_BANDS)).toBe(true);
    expect(Object.isFrozen(HUD_BANDS.stageRect)).toBe(true);
    expect(Object.isFrozen(TILE_METRICS)).toBe(true);
    expect(Object.isFrozen(SPRITE_SIZES)).toBe(true);
    expect(Object.isFrozen(SPRITE_NORMALIZED)).toBe(true);
    expect(Object.isFrozen(BATTLE_STAGE_SLOTS)).toBe(true);
    expect(Object.isFrozen(BATTLE_FIXED_ANCHORS)).toBe(true);
    expect(Object.isFrozen(BATTLE_FIXED_ANCHORS.turnOrderRail)).toBe(true);
    expect(Object.isFrozen(BATTLE_FIXED_ANCHORS.foePrimaryPlate)).toBe(true);
    expect(Object.isFrozen(BATTLE_FIXED_ANCHORS.swapLanding)).toBe(true);

    expect(() => {
      (VIEWPORT as { width: number }).width = 1;
    }).toThrow(TypeError);
    expect(() => {
      (HUD_BANDS.stageRect as { x: number }).x = 999;
    }).toThrow(TypeError);
    expect(() => {
      (TILE_METRICS as { size: number }).size = 999;
    }).toThrow(TypeError);
    expect(() => {
      (SPRITE_SIZES as { icon: number }).icon = 999;
    }).toThrow(TypeError);
    expect(() => {
      (SPRITE_NORMALIZED as { groundY: number }).groundY = 999;
    }).toThrow(TypeError);
    expect(() => {
      (BATTLE_FIXED_ANCHORS.foePrimaryPlate as { width: number }).width = 1;
    }).toThrow(TypeError);

    expect(Object.isFrozen(BATTLE_ENTRANCE_MS)).toBe(true);
    expect(Object.isFrozen(BATTLE_ENTRANCE_FAST_NON_BOSS_MS)).toBe(true);
    expect(Object.isFrozen(BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS)).toBe(true);

    expect(() => {
      (BATTLE_ENTRANCE_MS as { normalTotal: number }).normalTotal = 0;
    }).toThrow(TypeError);
    expect(() => {
      (BATTLE_ENTRANCE_FAST_NON_BOSS_MS as { totalMs: number }).totalMs = 0;
    }).toThrow(TypeError);
    expect(() => {
      (BATTLE_ENTRANCE_FAST_REDUCED_NON_BOSS_MS as { unlockMs: number }).unlockMs = 0;
    }).toThrow(TypeError);
  });
});

// =============================================================================
// 3. [R163-7][P2] elementSfx.ts (4/4) & eventVoices.ts (23/23) hostile inputs
// =============================================================================

describe('[R163-7][P2] elementSfx.ts (4/4) & eventVoices.ts (23/23) revoked Proxy & throwing-getter hardening', () => {
  it('hardens all 4 elementSfx exports against revoked Proxies, throwing getters, null, undefined, and primitives', () => {
    const rev = makeRevokedProxy();
    const throwingPriorityParams = makeThrowingGetterObject(['tier', 'relation', 'isCrit', 'element']);
    const throwingLimiterCfg = makeThrowingGetterObject([
      'windowSec',
      'maxSameElementInWindow',
      'maxTotalCombatInWindow',
    ]);
    const throwingVoiceInput = makeThrowingGetterObject([
      'ctx',
      'dest',
      'params',
      'sources',
      'nodes',
      'startTimeSec',
      'gainScale',
      'pitchDetuneRatio',
      'reducedStimulus',
      'whiteNoiseBuffer',
      'pinkNoiseBuffer',
      'rng',
    ]);

    // 1. resolveCombatPriority
    for (const bad of [rev, throwingPriorityParams, null, undefined, 42, 'fire', true]) {
      expect(() =>
        resolveCombatPriority(bad as unknown as ElementalCombatSfxParams),
      ).not.toThrow();
      expect(resolveCombatPriority(bad as unknown as ElementalCombatSfxParams)).toBe('normal');
    }

    // 2. CombatBurstLimiter constructor
    for (const bad of [rev, throwingLimiterCfg, null, undefined, 42, 'bad']) {
      let limiter: CombatBurstLimiter | undefined;
      expect(() => {
        limiter = new CombatBurstLimiter(bad as unknown as Partial<CombatBurstLimiterConfig>);
      }).not.toThrow();
      expect(limiter?.windowSec).toBe(DEFAULT_COMBAT_BURST_LIMITER_CONFIG.windowSec);
      expect(limiter?.maxSameElementInWindow).toBe(
        DEFAULT_COMBAT_BURST_LIMITER_CONFIG.maxSameElementInWindow,
      );
      expect(limiter?.maxTotalCombatInWindow).toBe(
        DEFAULT_COMBAT_BURST_LIMITER_CONFIG.maxTotalCombatInWindow,
      );
    }

    // 3. buildElementalCombatVoice (hostile input AND valid input + hostile params)
    for (const bad of [rev, throwingVoiceInput, null, undefined, 42, 'bad', {}]) {
      expect(() =>
        buildElementalCombatVoice(bad as unknown as ElementalCombatVoiceInput),
      ).not.toThrow();
    }
    for (const badParams of [
      rev,
      makeThrowingGetterObject([
        'element',
        'tier',
        'relation',
        'isCrit',
        'shieldAbsorbed',
        'piercesShield',
        'multiHitIndex',
        'multiHitTotal',
        'isAoe',
      ]),
      null,
      undefined,
      42,
    ]) {
      const h = createMinimalAudioHarness(1.0);
      expect(() =>
        buildElementalCombatVoice({
          ...h.resources,
          params: badParams as unknown as ElementalCombatSfxParams,
        }),
      ).not.toThrow();
      expect(h.sources.length).toBeGreaterThan(0);
    }

    // 4. buildLevelUpVoice (hostile input AND valid input + hostile options)
    for (const bad of [rev, throwingVoiceInput, null, undefined, 42, 'bad', {}]) {
      expect(() =>
        buildLevelUpVoice(bad as unknown as LevelUpVoiceInput),
      ).not.toThrow();
    }
    for (const badOpts of [
      rev,
      makeThrowingGetterObject(['gainScale', 'detuneRatio', 'reducedStimulus']),
      null,
      undefined,
      42,
    ]) {
      const h = createMinimalAudioHarness(1.0);
      expect(() =>
        buildLevelUpVoice(h.resources, badOpts as unknown as LevelUpVoiceOptions),
      ).not.toThrow();
      expect(h.sources.length).toBeGreaterThan(0);
    }
  });

  it('hardens all 23 exported build*Voice builders in eventVoices.ts against revoked Proxies, throwing getters, and null/primitive inputs', () => {
    const rev = makeRevokedProxy();
    const throwingRes = makeThrowingGetterObject([
      'ctx',
      'dest',
      'startTimeSec',
      'whiteNoiseBuffer',
      'pinkNoiseBuffer',
      'rng',
      'sources',
      'nodes',
      'getStaticFilter',
      'acquireDynamicFilter',
    ]);
    const throwingOpts = makeThrowingGetterObject([
      'isFinalBoss',
      'reducedStimulus',
      'gainScale',
      'element',
      'statusId',
      'toElement',
      'kind',
      'tier',
      'initiatedBy',
      'alertedEnemies',
      'floor',
      'isBossFloor',
      'count',
      'getStaticFilter',
      'acquireDynamicFilter',
    ]);

    const RESOURCE_VOICE_BUILDERS: ReadonlyArray<
      readonly [string, (res: ProceduralVoiceResources, opts?: unknown) => { readonly endTimeSec: number }]
    > = [
      ['buildVictoryFanfareVoice', buildVictoryFanfareVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildDefeatStingerVoice', buildDefeatStingerVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildShieldGainVoice', buildShieldGainVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBuffGainVoice', buildBuffGainVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBossChargeVoice', buildBossChargeVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBossElementShiftVoice', buildBossElementShiftVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBossInterruptPayoffVoice', buildBossInterruptPayoffVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBlockedThudVoice', buildBlockedThudVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildEncounterStartVoice', buildEncounterStartVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildVaultAlarmVoice', buildVaultAlarmVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildCorrodeTideSurgeVoice', buildCorrodeTideSurgeVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildWaitSettleVoice', buildWaitSettleVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildTrapTriggerVoice', buildTrapTriggerVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildEvadeWhooshVoice', buildEvadeWhooshVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildLandmarkRitualVoice', buildLandmarkRitualVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildLoreVaultChimeVoice', buildLoreVaultChimeVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildBossSummonVoice', buildBossSummonVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildSteleBrazierIgniteVoice', buildSteleBrazierIgniteVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildFloorDescendVoice', buildFloorDescendVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildEliteTrialVoice', buildEliteTrialVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
      ['buildEncounterDispersedVoice', buildEncounterDispersedVoice as (r: ProceduralVoiceResources, o?: unknown) => { readonly endTimeSec: number }],
    ];

    expect(RESOURCE_VOICE_BUILDERS.length).toBe(21);

    for (const [name, builder] of RESOURCE_VOICE_BUILDERS) {
      // Hostile resources -> clean fallback { endTimeSec: 0 }
      for (const badRes of [rev, throwingRes, null, undefined, 42, 'bad', {}]) {
        let out: { readonly endTimeSec: number } | undefined;
        expect(() => {
          out = builder(badRes as unknown as ProceduralVoiceResources);
        }, `${name}(hostile resources)`).not.toThrow();
        expect(out?.endTimeSec, `${name} fallback endTimeSec`).toBe(0);
      }

      // Valid resources + hostile opts -> clean deterministic default voice
      for (const badOpts of [rev, throwingOpts, null, 42, 'bad']) {
        const h = createMinimalAudioHarness(1.0);
        let out: { readonly endTimeSec: number } | undefined;
        expect(() => {
          out = builder(h.resources, badOpts);
        }, `${name}(valid resources, hostile opts)`).not.toThrow();
        expect(out?.endTimeSec, `${name} default voice endTimeSec`).toBeGreaterThan(1.0);
        expect(h.sources.length, `${name} default voice sources`).toBeGreaterThan(0);
      }
    }

    // Standalone builders 22 & 23: buildRelicSynergyVoice & buildRunRelightVoice
    const STANDALONE_BUILDERS = [
      ['buildRelicSynergyVoice', buildRelicSynergyVoice],
      ['buildRunRelightVoice', buildRunRelightVoice],
    ] as const;

    for (const [name, builder] of STANDALONE_BUILDERS) {
      for (const badCtx of [rev, throwingRes, null, undefined, 42]) {
        const res = builder(
          badCtx as unknown as AudioContext,
          rev as unknown as GainNode,
          rev as unknown as AudioBuffer,
          1.0,
          rev as unknown as Record<string, unknown>,
        );
        expect(res, `${name}(hostile ctx)`).toEqual({ endTimeSec: 0, sources: [], nodes: [] });
      }

      const h = createMinimalAudioHarness(1.0);
      const degraded = builder(
        h.ctx,
        h.dest,
        rev as unknown as AudioBuffer,
        1.0,
        rev as unknown as Record<string, unknown>,
      );
      expect(degraded.endTimeSec, `${name} degraded endTimeSec`).toBeGreaterThan(1.0);
      expect(degraded.sources.length, `${name} degraded sources`).toBeGreaterThan(0);

      const degradedThrowOpts = builder(
        h.ctx,
        h.dest,
        null,
        1.0,
        throwingOpts as unknown as Record<string, unknown>,
      );
      expect(degradedThrowOpts.endTimeSec).toBeGreaterThan(1.0);
      expect(degradedThrowOpts.sources.length).toBeGreaterThan(0);
    }
  });
});

// =============================================================================
// 4. [R163-8][P2] replay.ts revoked Proxy / throwing-getter hardening
// =============================================================================

describe('[R163-8][P2] replay.ts computeContentPackFingerprint & createReplayRecorder revoked Proxy hardening', () => {
  const validLoadout: Loadout = {
    starterParty: [{ speciesId: CONTENT_PACK.species[0]!.id }],
    content: CONTENT_PACK,
    maxFloors: 5,
  };

  it('guards Array.isArray and nested property inspection in computeContentPackFingerprint against revoked Proxies', () => {
    const rev = makeRevokedProxy();

    assertCleanContractError(
      () => computeContentPackFingerprint(rev as unknown as ContentPack),
      TypeError,
      /plain ContentPack/i,
    );
    assertCleanContractError(
      () =>
        computeContentPackFingerprint({
          ...CONTENT_PACK,
          species: rev as unknown as ContentPack['species'],
        }),
      TypeError,
      /plain dense array/i,
    );
    assertCleanContractError(
      () =>
        computeContentPackFingerprint({
          ...CONTENT_PACK,
          species: [rev as unknown as ContentPack['species'][number]],
        }),
      TypeError,
      /plain record object/i,
    );
    assertCleanContractError(
      () =>
        computeContentPackFingerprint({
          ...CONTENT_PACK,
          species: [{ ...CONTENT_PACK.species[0]!, nestedRev: rev } as unknown as ContentPack['species'][number]],
        }),
      TypeError,
      /non-plain object/i,
    );

    // Valid pack still produces exact 16-hex deterministic fingerprint
    expect(computeContentPackFingerprint(CONTENT_PACK)).toMatch(/^[0-9a-f]{16}$/);
  });

  it('guards seed/loadout/options/transition reads in createReplayRecorder, snapshotReplayLoadout, and materializeReplayLoadout against revoked Proxies', () => {
    const rev = makeRevokedProxy();

    // Hostile seed (revoked Proxy & Symbol) -> clean contract RangeError (not raw V8 get trap)
    assertCleanContractError(
      () => createReplayRecorder(rev as unknown as number, validLoadout),
      RangeError,
      /finite number/i,
    );
    assertCleanContractError(
      () => createReplayRecorder(Symbol('seed') as unknown as number, validLoadout),
      RangeError,
      /finite number/i,
    );

    // Hostile loadout / starterParty / options / options.content -> clean contract TypeError
    assertCleanContractError(
      () => createReplayRecorder(12345, rev as unknown as Loadout),
      TypeError,
    );
    assertCleanContractError(
      () =>
        createReplayRecorder(12345, {
          starterParty: rev as unknown as Loadout['starterParty'],
        }),
      TypeError,
    );
    assertCleanContractError(
      () => createReplayRecorder(12345, validLoadout, rev as unknown as ReplayRecorderOptions),
      TypeError,
    );
    assertCleanContractError(
      () =>
        createReplayRecorder(12345, validLoadout, {
          content: rev as unknown as ContentPack,
        }),
      TypeError,
      /plain ContentPack/i,
    );

    // Hostile recordTransition inputs & materializeReplayLoadout content
    const rec = createReplayRecorder(12345, validLoadout);
    assertCleanContractError(
      () => rec.recordTransition(rev as unknown as Input, rec.initialState),
      TypeError,
    );
    assertCleanContractError(
      () => rec.recordTransition({ type: 'wait' }, rev as unknown as RunState),
      TypeError,
    );
    const snap = snapshotReplayLoadout(validLoadout);
    assertCleanContractError(
      () => materializeReplayLoadout(snap, rev as unknown as ContentPack),
      TypeError,
      /plain ContentPack/i,
    );
  });
});

// =============================================================================
// 5. Hygiene & Originality Guard (zero forbidden terms, zero stray stars)
// =============================================================================

describe('R163-3/4b/7/8 hygiene & originality redline', () => {
  it('contains zero forbidden originality terms and zero stray star symbols in test and touched sources', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const files = [
      'tests/r163-audit-freeze-audio-replay-hardening.test.ts',
      'src/save/chronicle.ts',
      'src/save/chronicleCore.ts',
      'src/save/onboardingFunnel.ts',
      'src/render/palette.ts',
      'src/render/coords.ts',
      'src/render/battleEntrance.ts',
      'src/audio/elementSfx.ts',
      'src/audio/eventVoices.ts',
      'src/save/replay.ts',
    ];
    for (const rel of files) {
      const content = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(content), `Forbidden term in ${rel}`).toBeNull();
      expect(content.includes('\u2605'), `Stray star symbol in ${rel}`).toBe(false);
    }
  });
});
