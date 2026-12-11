/**
 * W13 Verification Suite: Base Camp ViewModel Hardening (`src/ui/baseCampView.ts`)
 *
 * Strict RED -> GREEN coverage:
 * - [W13-1] Abnormal entry points (null / undefined / primitive / empty / circular refs) + cycle-safe `deepFreeze`
 * - [W13-2] Sparse 1e7 arrays + object-type & string-type `Array.prototype[0]` pollution (< 200ms)
 * - [W13-3] `Object.create(proto)` prototype isolation + `Object.create(null)` compatibility
 * - [W13-4] Full-field `Symbol` injection, `1e25`/`NaN`/`±Infinity`/negative/`-0` capping & control-char sanitization
 * - [W13-5] Real `CONTENT_PACK` (84 species, 108 relics) end-to-end parity & static redline audit
 */

import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  findForbiddenTerm,
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_UNLOCK_RULES,
} from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import type { ContentPack, SpeciesDef } from '../src/sim/index';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  DEFAULT_BASE_CAMP_STARTERS,
  type BaseCampLastRunView,
  type BaseCampMetaInput,
  type BaseCampUnlockRuleDef,
  type BaseCampView,
  type BuildBaseCampViewInput,
  type BuildLiveBaseCampViewInput,
} from '../src/ui/baseCampView';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const SCIENTIFIC_RE = /\d+e[+-]\d+/i;
const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;

function makeSparseArray<T>(
  length: number,
  entries: readonly (readonly [number, T])[] = [],
): T[] {
  const arr = new Array<T>(length);
  for (const [idx, val] of entries) {
    arr[idx] = val;
  }
  return arr;
}

function walkViewValues(
  root: unknown,
  visitor: (value: unknown, pathLabel: string) => void,
  pathLabel = 'root',
  seen: WeakSet<object> = new WeakSet<object>(),
): void {
  visitor(root, pathLabel);
  if (root === null || typeof root !== 'object') {
    return;
  }
  const obj = root as object;
  if (seen.has(obj)) {
    return;
  }
  seen.add(obj);
  if (Array.isArray(root)) {
    for (let i = 0; i < root.length; i += 1) {
      if (Object.prototype.hasOwnProperty.call(root, i)) {
        walkViewValues(root[i], visitor, `${pathLabel}[${i}]`, seen);
      }
    }
    return;
  }
  const rec = root as Record<string, unknown>;
  for (const key of Object.keys(rec)) {
    if (Object.prototype.hasOwnProperty.call(rec, key)) {
      walkViewValues(rec[key], visitor, `${pathLabel}.${key}`, seen);
    }
  }
}

function assertViewSanitized(view: BaseCampView, label: string): void {
  walkViewValues(view, (val, p) => {
    expect(typeof val, `${label} ${p} leaked Symbol`).not.toBe('symbol');
    if (typeof val === 'number') {
      expect(Number.isFinite(val), `${label} ${p} non-finite number ${String(val)}`).toBe(true);
      expect(Object.is(val, -0), `${label} ${p} leaked -0`).toBe(false);
    } else if (typeof val === 'string') {
      expect(val, `${label} ${p} leaked scientific notation`).not.toMatch(SCIENTIFIC_RE);
      expect(val, `${label} ${p} leaked NaN`).not.toContain('NaN');
      expect(val, `${label} ${p} leaked Infinity`).not.toContain('Infinity');
      expect(val, `${label} ${p} leaked Symbol text`).not.toContain('Symbol(');
      expect(val, `${label} ${p} leaked control char`).not.toMatch(CONTROL_CHAR_RE);
    }
  });
}

// =============================================================================
// [W13-1] Abnormal entry points & circular references
// =============================================================================

describe('[W13-1] Abnormal entry points & circular reference hardening', () => {
  it('buildBaseCampView and buildLiveBaseCampView survive null, undefined, primitives, empty objects, and non-plain content', () => {
    const malformedEntries: readonly unknown[] = [
      null,
      undefined,
      0,
      42,
      'bad-input',
      true,
      [],
      Symbol('bad-entry'),
      {},
      { content: null, meta: null },
      { content: undefined, meta: undefined },
      { content: 123, meta: 'bad' },
      { content: Symbol('bad-content'), meta: Symbol('bad-meta') },
      { content: {}, meta: {} },
      { content: { species: null, relics: 'bad', encounters: 99, unlockRules: 42 }, meta: [] },
    ];

    for (const bad of malformedEntries) {
      expect(() => buildBaseCampView(bad as BuildBaseCampViewInput)).not.toThrow();
      const direct = buildBaseCampView(bad as BuildBaseCampViewInput);
      expect(Array.isArray(direct.starters)).toBe(true);
      expect(direct.codexBoundCount).toBeGreaterThanOrEqual(0);
      expect(direct.bestFloor).toBeGreaterThanOrEqual(0);
      assertViewSanitized(direct, 'direct malformed entry');

      expect(() => buildLiveBaseCampView(bad as BuildLiveBaseCampViewInput)).not.toThrow();
      const live = buildLiveBaseCampView(bad as BuildLiveBaseCampViewInput);
      expect(Array.isArray(live.starters)).toBe(true);
      expect(live.codexBoundCount).toBeGreaterThanOrEqual(0);
      expect(live.bestFloor).toBeGreaterThanOrEqual(0);
      assertViewSanitized(live, 'live malformed entry');
    }
  });

  it('survives circular references in input, meta, codex, lastRun, and content without stack overflow', () => {
    const circularEntries: Record<string, unknown> = {};
    const circularMeta: Record<string, unknown> = {
      codex: {
        entries: circularEntries,
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 11,
      },
      bestFloor: 2,
      runsAttempted: 3,
      runsCompleted: 1,
      unlockedRelicIds: [],
    };
    circularEntries['echo_eave'] = circularMeta;
    (circularMeta.codex as Record<string, unknown>).parent = circularMeta;
    circularMeta.self = circularMeta;

    const circularLastRun: Record<string, unknown> = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      battlesWon: 4,
      relicsCollected: 1,
      newlyBoundBeasts: [],
      codexBoundBefore: 0,
      codexBoundAfter: 1,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0.1,
      bonusDeltaLabel: '+0.1%',
      unlockNotices: [],
    };
    circularLastRun.self = circularLastRun;

    const circularContent: Record<string, unknown> = {
      ...CONTENT_PACK,
    };
    circularContent.self = circularContent;

    const circularDirectInput: Record<string, unknown> = {
      content: circularContent,
      meta: circularMeta,
      lastRun: circularLastRun,
    };
    circularDirectInput.self = circularDirectInput;

    expect(() => buildBaseCampView(circularDirectInput as unknown as BuildBaseCampViewInput)).not.toThrow();
    const direct = buildBaseCampView(circularDirectInput as unknown as BuildBaseCampViewInput);
    expect(direct.starters.length).toBe(CONTENT_PACK.species.length);
    assertViewSanitized(direct, 'circular direct input');

    const circularLiveInput: Record<string, unknown> = {
      content: circularContent,
      meta: circularMeta,
      lastRunOverride: circularLastRun,
    };
    circularLiveInput.self = circularLiveInput;

    expect(() => buildLiveBaseCampView(circularLiveInput as unknown as BuildLiveBaseCampViewInput)).not.toThrow();
    const live = buildLiveBaseCampView(circularLiveInput as unknown as BuildLiveBaseCampViewInput);
    expect(live.starters.length).toBeGreaterThan(0);
    assertViewSanitized(live, 'circular live input');

    // deepFreeze must guard cycles via WeakSet and own-property traversal
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/baseCampView.ts'), 'utf8');
    const freezeStart = src.indexOf('function deepFreeze');
    const freezeEnd = src.indexOf('export function buildBaseCampView', freezeStart);
    expect(freezeStart).toBeGreaterThan(-1);
    expect(freezeEnd).toBeGreaterThan(freezeStart);
    const freezeBody = src.slice(freezeStart, freezeEnd);
    expect(freezeBody).toContain('WeakSet');
    expect(freezeBody).toContain('hasOwnProperty');
  });
});

// =============================================================================
// [W13-2] Sparse 1e7 arrays + Object-type & String-type Array.prototype[0]
// =============================================================================

describe('[W13-2] Sparse 1e7 DoS and Array.prototype[0] pollution immunity', () => {
  const HUGE_LEN = 10_000_000;

  it('bounds all 1e7 sparse arrays and blocks object-type Array.prototype[0] leakage in < 200ms', () => {
    const protoPayload = {
      id: 'seal_stele',
      speciesId: 'seal_stele',
      name: '原型泄漏兽',
      clan: 'seal',
      element: 'earth',
      rarity: 'common',
      kind: 'starter_species',
      title: '原型泄漏标题',
      detail: '原型泄漏说明',
      conditionLabel: '原型污染条件',
      defaultUnlocked: true,
      floorMin: 1,
      floorMax: 1,
      tier: 'boss',
      upsideSummary: '原型增益',
      downsideSummary: '原型代价',
    };

    const sparseRules = makeSparseArray<BaseCampUnlockRuleDef>(HUGE_LEN, [
      [
        2,
        {
          speciesId: 'corrode_rust',
          conditionLabel: '差：正常规则条件',
          progressCurrent: 1,
          progressTarget: 3,
          order: 5,
        },
      ],
      [
        500,
        {
          speciesId: 'seal_vermilion',
          conditionLabel: '差：越界规则不应被读取',
          defaultUnlocked: true,
        },
      ],
    ]);

    const sparseNewlyBound = makeSparseArray<BaseCampLastRunView['newlyBoundBeasts'][number]>(
      HUGE_LEN,
      [
        [
          1,
          {
            speciesId: 'corrode_rust',
            name: '锈蚀兽',
            clan: 'corrode',
            element: 'wood',
          },
        ],
        [
          300,
          {
            speciesId: 'seal_vermilion',
            name: '越界兽',
            clan: 'seal',
            element: 'fire',
          },
        ],
      ],
    );

    const sparseNotices = makeSparseArray<BaseCampLastRunView['unlockNotices'][number]>(HUGE_LEN, [
      [
        1,
        {
          id: 'notice_rust',
          kind: 'starter',
          title: '✦ 锈蚀兽',
          detail: '正常解锁通知',
          speciesId: 'corrode_rust',
        },
      ],
      [
        300,
        {
          id: 'notice_oob',
          kind: 'starter',
          title: '✦ 越界通知',
          detail: '不应出现',
          speciesId: 'seal_vermilion',
        },
      ],
    ]);

    const sparseMetaUnlocks = makeSparseArray<NonNullable<MetaProgress['lastRunUnlocks']>[number]>(
      HUGE_LEN,
      [
        [
          1,
          {
            id: 'meta_notice_rust',
            kind: 'starter_species',
            title: '锈蚀兽',
            detail: '正常结契解锁',
            speciesId: 'corrode_rust',
          },
        ],
        [
          300,
          {
            id: 'meta_notice_oob',
            kind: 'starter_species',
            title: '越界元通知',
            detail: '不应出现',
            speciesId: 'seal_vermilion',
          },
        ],
      ],
    );

    const sparseChronicle = makeSparseArray<NonNullable<MetaProgress['chronicle']>[number]>(HUGE_LEN);

    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const { unlockedStarterIds: _omitUnlocked, ...baseWithoutUnlocked } = baseMeta;
    void _omitUnlocked;
    const directMeta: BaseCampMetaInput = {
      ...baseWithoutUnlocked,
      codex: {
        entries: {
          corrode_rust: {
            speciesId: 'corrode_rust',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 11,
      },
      lastRunUnlocks: sparseMetaUnlocks,
      chronicle: sparseChronicle,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 4,
        newlyPactedSpeciesIds: makeSparseArray<string>(HUGE_LEN, [[1, 'corrode_rust']]),
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 1,
      },
    };

    const sparseLastRun: BaseCampLastRunView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      battlesWon: 4,
      relicsCollected: 1,
      newlyBoundBeasts: sparseNewlyBound,
      codexBoundBefore: 0,
      codexBoundAfter: 1,
      codexTotal: CONTENT_PACK.species.length,
      bonusPctAfter: 0.1,
      bonusDeltaLabel: '+0.1%',
      unlockNotices: sparseNotices,
    };

    Object.defineProperty(Array.prototype, 0, {
      value: protoPayload,
      configurable: true,
      writable: true,
    });
    try {
      const started = performance.now();
      const directView = buildBaseCampView({
        content: CONTENT_PACK,
        meta: directMeta,
        starterUnlockRules: sparseRules,
        lastRun: sparseLastRun,
      });
      const liveView = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: directMeta,
      });
      const elapsed = performance.now() - started;

      expect(elapsed, `Sparse 1e7 object-proto scan took ${elapsed.toFixed(1)}ms`).toBeLessThan(200);

      // Array.prototype[0] object must NOT unlock seal_stele or leak labels/notices
      const steleDirect = directView.starters.find((s) => s.speciesId === 'seal_stele');
      expect(steleDirect?.state).toBe('locked');
      expect(steleDirect?.unlockConditionLabel).not.toContain('原型污染条件');
      expect(steleDirect?.unlockedJustNow).toBe(false);

      // Valid own rule & harvest entries within bounds ARE preserved
      const rustDirect = directView.starters.find((s) => s.speciesId === 'corrode_rust');
      expect(rustDirect?.state).toBe('unlocked');
      expect(rustDirect?.unlockConditionLabel).toBe('差：正常规则条件');
      expect(rustDirect?.unlockedJustNow).toBe(true);
      expect(directView.lastRun?.newlyBoundBeasts.map((b) => b.speciesId)).toEqual(['corrode_rust']);
      expect(directView.lastRun?.unlockNotices.map((n) => n.id)).toEqual(['notice_rust']);

      // Live view also immune to Array.prototype[0] and out-of-bound sparse items
      expect(liveView.lastRun?.newlyBoundBeasts.map((b) => b.speciesId)).toEqual(['corrode_rust']);
      expect(liveView.lastRun?.unlockNotices.map((n) => n.id)).toEqual(['meta_notice_rust']);
      for (const n of liveView.lastRun?.unlockNotices ?? []) {
        expect(n.title).not.toContain('原型泄漏');
        expect(n.detail).not.toContain('原型泄漏');
      }

      // Beyond-bound rule (index 500 > MAX_UNLOCK_RULES_SCAN=256) was NOT scanned
      const vermilionDirect = directView.starters.find((s) => s.speciesId === 'seal_vermilion');
      expect(vermilionDirect?.state).toBe('locked');
      expect(vermilionDirect?.unlockConditionLabel).not.toContain('越界规则');

      // Sparse 1e7 content.species, content.relics, content.encounters, and enc.enemySlots stay bounded & immune to Array.prototype[0]
      const sparseContent: ContentPack = {
        ...CONTENT_PACK,
        species: makeSparseArray(HUGE_LEN, [
          [1, CONTENT_PACK.species[0]!],
          [300, CONTENT_PACK.species[1]!], // beyond MAX_SPECIES_SCAN=256
        ]),
        relics: makeSparseArray(HUGE_LEN, [
          [1, CONTENT_PACK.relics[0]!],
          [300, CONTENT_PACK.relics[1]!], // beyond MAX_RELICS_SCAN=256
        ]),
        encounters: makeSparseArray(HUGE_LEN, [
          [
            1,
            {
              ...CONTENT_PACK.encounters[0]!,
              speciesId: CONTENT_PACK.species[0]!.id,
              floorMin: 2,
              floorMax: 3,
              enemySlots: makeSparseArray(HUGE_LEN, [
                [
                  1,
                  {
                    speciesId: CONTENT_PACK.species[0]!.id,
                    row: 'front' as const,
                    levelScaleBp: 10000,
                  },
                ],
              ]),
            },
          ],
          [600, CONTENT_PACK.encounters[0]!], // beyond MAX_ENCOUNTERS_SCAN=512
        ]),
      };
      const sparseContentStarted = performance.now();
      const sparseContentView = buildBaseCampView({ content: sparseContent, meta: directMeta });
      const sparseContentLive = buildLiveBaseCampView({ content: sparseContent, meta: directMeta });
      expect(performance.now() - sparseContentStarted).toBeLessThan(200);
      expect(sparseContentView.starters.map((s) => s.speciesId)).toEqual([CONTENT_PACK.species[0]!.id]);
      expect(sparseContentView.starters.some((s) => s.speciesId === 'seal_stele')).toBe(false);
      expect(sparseContentLive.starters.some((s) => s.speciesId === 'seal_stele')).toBe(false);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  it('bounds all 1e7 sparse string arrays and blocks string-type Array.prototype[0] pollution in < 200ms', () => {
    const sparseBoundIds = makeSparseArray<string>(HUGE_LEN, [
      [2, 'corrode_rust'],
      [600, 'seal_vermilion'], // beyond MAX_CODEX_ENTRIES_SCAN=512
    ]);
    const sparseSelectedIds = makeSparseArray<string>(HUGE_LEN, [
      [2, 'ember_candle'],
      [3, 'corrode_moss'],
      [40, 'echo_eave'], // beyond MAX_SELECTED_STARTERS_SCAN=32
    ]);
    const sparseUnlockedIds = makeSparseArray<string>(HUGE_LEN, [
      [2, 'corrode_rust'],
      [400, 'seal_vermilion'], // beyond MAX_SPECIES_SCAN=256
    ]);
    const sparseNewlyPacted = makeSparseArray<string>(HUGE_LEN, [
      [2, 'corrode_rust'],
      [200, 'seal_vermilion'], // beyond MAX_LAST_RUN_ITEMS_SCAN=128
    ]);

    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const metaDirect: BaseCampMetaInput = {
      ...baseMeta,
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
      boundSpeciesIds: sparseBoundIds,
      selectedStarterIds: sparseSelectedIds,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 3,
        newlyPactedSpeciesIds: sparseNewlyPacted,
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 1,
      },
      lastRunUnlocks: [],
    };

    // Pollute Array.prototype[0] with a valid real species ID ('seal_stele')!
    Object.defineProperty(Array.prototype, 0, {
      value: 'seal_stele',
      configurable: true,
      writable: true,
    });
    try {
      const started = performance.now();
      const directView = buildBaseCampView({
        content: CONTENT_PACK,
        meta: metaDirect,
        selectedStarterIds: sparseSelectedIds,
        unlockedStarterIds: sparseUnlockedIds,
      });
      const liveView = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: metaDirect,
      });
      const elapsed = performance.now() - started;

      expect(elapsed, `Sparse 1e7 string-proto scan took ${elapsed.toFixed(1)}ms`).toBeLessThan(200);

      // 'seal_stele' from Array.prototype[0] MUST NOT leak into bound/unlocked/selected/newlyBound!
      expect(directView.codexBoundCount).toBe(1); // only corrode_rust
      expect(directView.starters.find((s) => s.speciesId === 'seal_stele')?.state).toBe('locked');
      expect(directView.starters.find((s) => s.speciesId === 'seal_stele')?.discovered).toBe(false);
      expect(directView.starters.find((s) => s.speciesId === 'corrode_rust')?.state).toBe('unlocked');
      expect(directView.starters.find((s) => s.speciesId === 'seal_vermilion')?.state).toBe('locked');
      expect(directView.selectedStarterIds).toEqual(['ember_candle', 'corrode_moss']);

      expect(liveView.selectedStarterIds).toEqual(['ember_candle', 'corrode_moss']);
      expect(liveView.lastRun?.newlyBoundBeasts.map((b) => b.speciesId)).toEqual(['corrode_rust']);
      expect(liveView.lastRun?.newlyBoundBeasts.some((b) => b.speciesId === 'seal_stele')).toBe(false);
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });
});

// =============================================================================
// [W13-3] Object.create(proto) prototype isolation + Object.create(null) compat
// =============================================================================

describe('[W13-3] Prototype isolation & null-prototype compatibility', () => {
  it('blocks inherited properties from Object.create(proto) across meta, codex, entries, rules, species, and lastRun', () => {
    const forgedProto = {
      bestFloor: 9,
      runsAttempted: 40,
      runsCompleted: 12,
      boundSpeciesIds: ['seal_stele', 'corrode_rust'],
      unlockedStarterIds: ['seal_stele', 'seal_vermilion'],
      selectedStarterIds: ['seal_stele'],
      selectedStartingRelicId: 'relic_night_lantern',
      selectedDifficultyId: 'abyssal',
      codex: {
        entries: {
          seal_stele: { speciesId: 'seal_stele', seenCount: 3, pactedCount: 2, discoveredAffixes: [] },
        },
        pactedSpeciesCount: 20,
        totalSpeciesCount: 84,
        globalBonusBp: 800,
      },
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 5,
        maxFloors: 5,
        battlesWon: 15,
        newlyPactedSpeciesIds: ['seal_stele'],
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 4,
      },
      lastRunUnlocks: [
        {
          id: 'proto_unlock',
          kind: 'starter_species',
          title: '原型伪造解锁',
          detail: '绝不可透出',
          speciesId: 'seal_stele',
        },
      ],
      chronicle: [
        {
          runNumber: 1,
          seed: 123,
          difficulty: 'standard',
          outcome: 'victory',
          maxFloor: 5,
          turns: 20,
          defeatedCount: 8,
          bondedCount: 2,
          partySpeciesIds: ['echo_eave'],
          relicIds: [],
          recordedOrder: 1,
        },
      ],
    };

    const emptyInheritedMeta = Object.create(forgedProto) as BaseCampMetaInput;

    // Also inherit fields on a rule object & codex entry object
    const inheritedRule = Object.create({
      conditionLabel: '原型伪造条件',
      defaultUnlocked: true,
      progressCurrent: 9,
      progressTarget: 10,
      order: 0,
    }) as Record<string, unknown>;
    inheritedRule.speciesId = 'seal_stele';

    const inheritedCodexEntry = Object.create({
      speciesId: 'corrode_rust',
      pactedCount: 5,
      seenCount: 5,
    });
    const metaWithInheritedEntry: BaseCampMetaInput = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      codex: {
        entries: {
          corrode_rust: inheritedCodexEntry,
        },
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
    };

    const directView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: emptyInheritedMeta,
      starterUnlockRules: [inheritedRule as unknown as BaseCampUnlockRuleDef],
    });
    expect(directView.codexBoundCount).toBe(0);
    expect(directView.globalBonusPct).toBe(0);
    expect(directView.bestFloor).toBe(0);
    expect(directView.runsAttempted).toBe(0);
    expect(directView.runsCompleted).toBe(0);
    expect(directView.lastRun).toBeNull();
    expect(directView.selectedStarterIds).toEqual([...DEFAULT_BASE_CAMP_STARTERS]);
    const steleDirect = directView.starters.find((s) => s.speciesId === 'seal_stele');
    expect(steleDirect?.state).toBe('locked');
    expect(steleDirect?.unlockConditionLabel).not.toContain('原型伪造条件');

    const entryView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: metaWithInheritedEntry,
    });
    expect(entryView.codexBoundCount).toBe(0);
    expect(entryView.starters.find((s) => s.speciesId === 'corrode_rust')?.state).toBe('locked');
    expect(entryView.starters.find((s) => s.speciesId === 'corrode_rust')?.discovered).toBe(false);

    const liveView = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: emptyInheritedMeta,
    });
    expect(liveView.codexBoundCount).toBe(0);
    expect(liveView.globalBonusPct).toBe(0);
    expect(liveView.bestFloor).toBe(0);
    expect(liveView.runsAttempted).toBe(0);
    expect(liveView.runsCompleted).toBe(0);
    expect(liveView.lastRun).toBeNull();
    expect(liveView.selectedStartingRelicId).toBeNull();
    expect(liveView.selectedDifficultyId).toBe('standard');
    expect(liveView.chronicle?.totalRuns).toBe(0);
    expect(liveView.chronicle?.recentRuns).toEqual([]);
    expect(liveView.starters.find((s) => s.speciesId === 'seal_stele')?.state).toBe('locked');
  });

  it('remains 100% compatible with Object.create(null) containers across input, meta, codex, entries, and lastRun', () => {
    const nullEntries = Object.create(null) as Record<string, unknown>;
    const boundIds = ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele'] as const;
    for (const id of boundIds) {
      const nullEntry = Object.create(null) as Record<string, unknown>;
      nullEntry.speciesId = id;
      nullEntry.seenCount = 2;
      nullEntry.pactedCount = 1;
      nullEntry.discoveredAffixes = [];
      nullEntries[id] = nullEntry;
    }

    const nullCodex = Object.create(null) as Record<string, unknown>;
    nullCodex.entries = nullEntries;
    nullCodex.pactedSpeciesCount = boundIds.length;
    nullCodex.totalSpeciesCount = CONTENT_PACK.species.length;
    nullCodex.globalBonusBp = Math.floor((boundIds.length * 1000) / CONTENT_PACK.species.length);

    const nullSummary = Object.create(null) as Record<string, unknown>;
    nullSummary.outcome = 'gameover';
    nullSummary.floorReached = 3;
    nullSummary.maxFloors = 5;
    nullSummary.battlesWon = 5;
    nullSummary.newlyPactedSpeciesIds = ['seal_stele'];
    nullSummary.difficultyId = 'standard';
    nullSummary.deathCause = null;
    nullSummary.relicsCollected = 2;

    const nullUnlock = Object.create(null) as Record<string, unknown>;
    nullUnlock.id = 'starter_seal_stele';
    nullUnlock.kind = 'starter_species';
    nullUnlock.title = '碑印兽';
    nullUnlock.detail = '空原型对象兼容测试';
    nullUnlock.speciesId = 'seal_stele';

    const nullMeta = Object.create(null) as Record<string, unknown>;
    nullMeta.codex = nullCodex;
    nullMeta.unlockedRelicIds = [];
    nullMeta.bestFloor = 3;
    nullMeta.runsAttempted = 4;
    nullMeta.runsCompleted = 1;
    nullMeta.selectedStarterIds = ['seal_stele', 'echo_eave'];
    nullMeta.lastRunSummary = nullSummary;
    nullMeta.lastRunUnlocks = [nullUnlock];

    const nullInput = Object.create(null) as Record<string, unknown>;
    nullInput.content = CONTENT_PACK;
    nullInput.meta = nullMeta;

    const directView = buildBaseCampView(nullInput as unknown as BuildBaseCampViewInput);
    expect(directView.codexBoundCount).toBe(4);
    expect(directView.bestFloor).toBe(3);
    expect(directView.runsAttempted).toBe(4);
    expect(directView.runsCompleted).toBe(1);
    expect(directView.starters.find((s) => s.speciesId === 'seal_stele')?.state).toBe('unlocked');

    const liveView = buildLiveBaseCampView(nullInput as unknown as BuildLiveBaseCampViewInput);
    expect(liveView.codexBoundCount).toBe(4);
    expect(liveView.bestFloor).toBe(3);
    expect(liveView.runsAttempted).toBe(4);
    expect(liveView.runsCompleted).toBe(1);
    expect(liveView.selectedStarterIds).toEqual(['seal_stele', 'echo_eave']);
    expect(liveView.lastRun?.floorReached).toBe(3);
    expect(liveView.lastRun?.battlesWon).toBe(5);
    expect(liveView.lastRun?.newlyBoundBeasts.map((b) => b.speciesId)).toEqual(['seal_stele']);
    expect(liveView.lastRun?.unlockNotices[0]?.title).toBe('✦ 碑印兽');
  });
});

// =============================================================================
// [W13-4] Symbol injection, extreme value capping & control-char sanitization
// =============================================================================

describe('[W13-4] Symbol injection, extreme value capping, and control-character sanitization', () => {
  it('survives Symbol injection on every field without throwing or leaking Symbol', () => {
    const sym = Symbol('hostile');
    const baseSpecies = CONTENT_PACK.species[0]!;
    const hostileSpecies = {
      ...baseSpecies,
      id: 'hostile_sym_beast',
      name: sym,
      title: sym,
      silhouetteId: sym,
      clan: sym,
      element: sym,
      rarity: sym,
      preferredRow: sym,
      baseStats: {
        maxHp: sym,
        atk: sym,
        def: sym,
        spd: sym,
      },
    } as unknown as SpeciesDef;

    const discoveredSymSpecies = {
      ...baseSpecies,
      id: 'discovered_sym_beast',
      name: sym,
      title: sym,
      silhouetteId: sym,
      clan: sym,
      element: sym,
      rarity: 'boss',
    } as unknown as SpeciesDef;

    const hostilePack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species.slice(0, 4), hostileSpecies, discoveredSymSpecies],
      encounters: [
        {
          ...CONTENT_PACK.encounters[0]!,
          speciesId: sym,
          partnerSpeciesId: sym,
          tier: sym,
          floorMin: sym,
          floorMax: sym,
          enemySlots: [{ speciesId: sym, row: sym }],
        },
        {
          ...CONTENT_PACK.encounters[0]!,
          speciesId: 'hostile_sym_beast',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 4,
          floorMax: 5,
        },
        {
          ...CONTENT_PACK.encounters[0]!,
          speciesId: 'discovered_sym_beast',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 1,
          floorMax: 2,
        },
      ],
    } as unknown as ContentPack;

    const hostileMeta = {
      codex: {
        entries: {
          hostile_sym_beast: {
            speciesId: sym,
            seenCount: sym,
            pactedCount: sym,
            discoveredAffixes: [sym],
          },
          discovered_sym_beast: {
            speciesId: 'discovered_sym_beast',
            seenCount: 2,
            pactedCount: 0,
            discoveredAffixes: [],
          },
          seal_stele: {
            speciesId: 'seal_stele',
            seenCount: 1,
            pactedCount: 0,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: sym,
        totalSpeciesCount: sym,
        globalBonusBp: sym,
      },
      boundSpeciesIds: [sym, 'corrode_moss'],
      unlockedStarterIds: [sym],
      selectedStarterIds: [sym],
      selectedStartingRelicId: sym,
      selectedDifficultyId: sym,
      bestFloor: sym,
      runsAttempted: sym,
      runsCompleted: sym,
      unlockedRelicIds: [sym],
      lastRunSummary: {
        outcome: sym,
        floorReached: sym,
        maxFloors: sym,
        battlesWon: sym,
        relicsCollected: sym,
        codexBoundBefore: sym,
        newlyPactedSpeciesIds: [sym, 'hostile_sym_beast'],
        difficultyId: sym,
        deathCause: sym,
      },
      lastRunUnlocks: [
        {
          id: sym,
          kind: sym,
          title: sym,
          detail: sym,
          speciesId: sym,
        },
        {
          id: 'valid_notice_with_sym',
          kind: 'starter_species',
          title: '碑印兽',
          detail: sym,
          speciesId: sym,
        },
      ],
    } as unknown as BaseCampMetaInput;

    const hostileRules = [
      {
        speciesId: sym,
        conditionLabel: sym,
        progressCurrent: sym,
        progressTarget: sym,
        order: sym,
      },
      {
        speciesId: 'hostile_sym_beast',
        conditionLabel: sym,
        progressCurrent: sym,
        progressTarget: sym,
        order: sym,
      },
    ] as unknown as readonly BaseCampUnlockRuleDef[];

    const hostileLastRun = {
      outcome: sym,
      floorReached: sym,
      maxFloor: sym,
      battlesWon: sym,
      relicsCollected: sym,
      newlyBoundBeasts: [{ speciesId: sym, name: sym, clan: sym, element: sym }],
      codexBoundBefore: sym,
      codexBoundAfter: sym,
      codexTotal: sym,
      bonusPctAfter: sym,
      bonusDeltaLabel: sym,
      unlockNotices: [{ id: sym, kind: sym, title: sym, detail: sym, speciesId: sym }],
    } as unknown as BaseCampLastRunView;

    expect(() =>
      buildBaseCampView({
        content: hostilePack,
        meta: hostileMeta,
        starterUnlockRules: hostileRules,
        lastRun: hostileLastRun,
      }),
    ).not.toThrow();
    const direct = buildBaseCampView({
      content: hostilePack,
      meta: hostileMeta,
      starterUnlockRules: hostileRules,
      lastRun: hostileLastRun,
    });
    assertViewSanitized(direct, 'Symbol direct');

    expect(() =>
      buildLiveBaseCampView({
        content: hostilePack,
        meta: hostileMeta,
        previousCodexBoundCount: sym as unknown as number,
        relicsCollected: sym as unknown as number,
      }),
    ).not.toThrow();
    const live = buildLiveBaseCampView({
      content: hostilePack,
      meta: hostileMeta,
      previousCodexBoundCount: sym as unknown as number,
      relicsCollected: sym as unknown as number,
    });
    assertViewSanitized(live, 'Symbol live');
  });

  it('caps 1e25/NaN/±Infinity/negative/-0 extremes and strips control characters cleanly', () => {
    const sampleSpecies = CONTENT_PACK.species[0]!;
    const ctrlAndExtremeSpecies: SpeciesDef = {
      ...sampleSpecies,
      id: 'ctrl_extreme_beast',
      name: '裂纹\u0000夜兽\n\r\t\u007f',
      title: '蚀渊·破盾\u001f',
      baseStats: {
        maxHp: 1e25,
        atk: Number.POSITIVE_INFINITY,
        def: -0,
        spd: -500,
      },
    };
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      species: [...CONTENT_PACK.species.slice(0, 4), ctrlAndExtremeSpecies],
      encounters: [
        ...CONTENT_PACK.encounters.slice(0, 4),
        {
          ...CONTENT_PACK.encounters[0]!,
          speciesId: 'ctrl_extreme_beast',
          partnerSpeciesId: undefined,
          enemySlots: undefined,
          floorMin: 1e25,
          floorMax: 1e25,
        },
      ],
    };

    const extremeMeta: MetaProgress = {
      codex: {
        entries: {
          ctrl_extreme_beast: {
            speciesId: 'ctrl_extreme_beast',
            seenCount: 1e25,
            pactedCount: 0,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 1e25,
        totalSpeciesCount: 1e25,
        globalBonusBp: 1e25,
      },
      unlockedRelicIds: [],
      bestFloor: 1e25,
      runsAttempted: 1e25,
      runsCompleted: 1e25,
      lastRunSummary: {
        outcome: 'victory',
        floorReached: 1e25,
        maxFloors: 1e25,
        battlesWon: 1e25,
        relicsCollected: 1e25,
        codexBoundBefore: 1e25,
        newlyPactedSpeciesIds: ['ctrl_extreme_beast'],
        difficultyId: 'standard',
        deathCause: null,
      },
      lastRunUnlocks: [
        {
          id: 'unlock_\u0000ctrl\n1',
          kind: 'starter_species',
          title: '碑印\u0007兽\r\n',
          detail: '开场\u001f厚盾\t护持\u007f',
          speciesId: 'seal_stele\n',
        },
      ],
    };

    const extremeRule: BaseCampUnlockRuleDef = {
      speciesId: 'ctrl_extreme_beast',
      conditionLabel: '差：抵达\u0000深层\n结契\t\u007f',
      progressCurrent: 1e25,
      progressTarget: 1e25,
    };

    const direct = buildBaseCampView({
      content: customPack,
      meta: extremeMeta,
      starterUnlockRules: [extremeRule],
      lastRun: {
        outcome: 'victory',
        floorReached: 1e25,
        maxFloor: 1e25,
        battlesWon: 1e25,
        relicsCollected: 1e25,
        newlyBoundBeasts: [],
        codexBoundBefore: 1e25,
        codexBoundAfter: 1e25,
        codexTotal: 1e25,
        bonusPctAfter: 1e25,
        bonusDeltaLabel: '+1%\u0000\n',
        unlockNotices: [
          {
            id: 'id\u00001',
            kind: 'starter',
            title: '✦ 碑印\u0007兽\n',
            detail: '说明\r\t\u007f',
            speciesId: 'seal_stele\r',
          },
        ],
      },
    });

    // Strict upper bounds enforced (no 1e+25 scientific notation anywhere!)
    expect(direct.bestFloor).toBe(99);
    expect(direct.runsAttempted).toBe(999_999);
    expect(direct.runsCompleted).toBe(999_999);
    expect(direct.codexTotalSpecies).toBe(999_999);
    expect(direct.codexBoundCount).toBe(999_999);
    expect(direct.globalBonusPct).toBe(10);
    expect(direct.lastRun?.floorReached).toBe(99);
    expect(direct.lastRun?.maxFloor).toBe(99);
    expect(direct.lastRun?.battlesWon).toBe(999_999);
    expect(direct.lastRun?.relicsCollected).toBe(999_999);
    expect(direct.lastRun?.bonusPctAfter).toBe(10);

    const opt = direct.starters.find((s) => s.speciesId === 'ctrl_extreme_beast')!;
    expect(opt).toBeDefined();
    expect(opt.maxHp).toBe(99_999);
    expect(opt.atk).toBe(1);
    expect(opt.def).toBe(0);
    expect(Object.is(opt.def, -0)).toBe(false);
    expect(opt.spd).toBe(1);
    expect(opt.minFloor).toBe(99);
    expect(opt.unlockProgressLabel).toBe('999999/999999');
    expect(opt.name).not.toMatch(CONTROL_CHAR_RE);
    expect(opt.roleLabel).not.toMatch(CONTROL_CHAR_RE);
    expect(opt.unlockConditionLabel).not.toMatch(CONTROL_CHAR_RE);
    assertViewSanitized(direct, 'extreme direct');

    // Live projection caps everything too
    const live = buildLiveBaseCampView({
      content: customPack,
      meta: extremeMeta,
      previousCodexBoundCount: 1e25,
      relicsCollected: 1e25,
    });
    expect(live.bestFloor).toBe(99);
    expect(live.runsAttempted).toBe(999_999);
    expect(live.runsCompleted).toBe(999_999);
    expect(live.lastRun?.floorReached).toBe(99);
    expect(live.lastRun?.maxFloor).toBe(99);
    expect(live.lastRun?.battlesWon).toBe(999_999);
    expect(live.lastRun?.relicsCollected).toBe(999_999);
    expect(live.lastRun?.unlockNotices[0]?.id).not.toMatch(CONTROL_CHAR_RE);
    expect(live.lastRun?.unlockNotices[0]?.title).not.toMatch(CONTROL_CHAR_RE);
    expect(live.lastRun?.unlockNotices[0]?.detail).not.toMatch(CONTROL_CHAR_RE);
    expect(live.lastRun?.unlockNotices[0]?.speciesId).toBe('seal_stele');
    assertViewSanitized(live, 'extreme live');

    // Negative / NaN / -Infinity / -0 counters never leak negative or -0
    const negMeta: MetaProgress = {
      ...createDefaultMetaProgress(CONTENT_PACK),
      bestFloor: -0,
      runsAttempted: Number.NEGATIVE_INFINITY,
      runsCompleted: Number.NaN,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: -10,
        maxFloors: -0,
        battlesWon: -99,
        relicsCollected: -0,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
      },
    };
    const negLive = buildLiveBaseCampView({ content: CONTENT_PACK, meta: negMeta });
    expect(negLive.bestFloor).toBe(0);
    expect(negLive.runsAttempted).toBe(0);
    expect(negLive.runsCompleted).toBe(0);
    expect(negLive.lastRun?.floorReached).toBe(0);
    expect(negLive.lastRun?.maxFloor).toBe(1);
    expect(negLive.lastRun?.battlesWon).toBe(0);
    expect(negLive.lastRun?.relicsCollected).toBe(0);
    assertViewSanitized(negLive, 'negative/NaN live');
  });
});

// =============================================================================
// [W13-5] Real CONTENT_PACK end-to-end parity & static redline audit
// =============================================================================

describe('[W13-5] Full CONTENT_PACK end-to-end parity & static source redline audit', () => {
  it('projects full 84-species, 120-relic (>= 108) CONTENT_PACK without truncation across direct, live, and preview views', () => {
    expect(CONTENT_PACK.species.length).toBe(84);
    expect(CONTENT_PACK.relics.length).toBeGreaterThanOrEqual(108);
    expect(CONTENT_PACK.relics.length).toBeLessThanOrEqual(256);
    expect(CONTENT_PACK.encounters.length).toBeLessThanOrEqual(512);

    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);

    // 1. Direct buildBaseCampView covers all 84 species with zero truncation
    const direct = buildBaseCampView({ content: CONTENT_PACK, meta: freshMeta });
    expect(direct.codexTotalSpecies).toBe(84);
    expect(direct.starters.length).toBe(84);
    expect(direct.unlockedCount).toBe(3);
    expect(direct.lockedCount).toBe(81);
    expect(direct.defaultStarterIds).toEqual([...DEFAULT_BASE_CAMP_STARTERS]);
    expect(direct.selectedStarterIds).toEqual([...DEFAULT_BASE_CAMP_STARTERS]);
    assertViewSanitized(direct, 'full direct view');

    // 2. Live buildLiveBaseCampView covers all sanctuary starter rules, starting relics, and difficulties
    const live = buildLiveBaseCampView({ content: CONTENT_PACK, meta: freshMeta });
    const expectedStarterPool = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starter_species' ? [r.reward.speciesId] : [],
      ),
    ]);
    const expectedRelicRuleIds = new Set<string>(
      SANCTUARY_UNLOCK_RULES.flatMap((r) =>
        r.reward.kind === 'starting_relic' ? [r.reward.relicId] : [],
      ),
    );
    expect(live.starters.length).toBe(expectedStarterPool.size);
    expect(live.startingRelicOptions?.length).toBe(expectedRelicRuleIds.size);
    expect(live.difficultyOptions?.map((d) => d.id)).toEqual(['standard', 'ashen', 'abyssal']);
    assertViewSanitized(live, 'full live view');

    // 3. Preview view remains deeply frozen, idempotent, and clean
    const preview = createPreviewBaseCampView();
    expect(Object.isFrozen(preview)).toBe(true);
    expect(Object.isFrozen(preview.starters)).toBe(true);
    expect(Object.isFrozen(preview.lastRun)).toBe(true);
    expect(createPreviewBaseCampView()).toBe(preview);
    assertViewSanitized(preview, 'preview view');
  });

  it('passes all static source redlines and exports bounded scan constants in src/ui/baseCampView.ts', () => {
    const src = fs.readFileSync(path.join(WORKTREE_ROOT, 'src/ui/baseCampView.ts'), 'utf8');

    expect(findForbiddenTerm(src), 'Forbidden term in src/ui/baseCampView.ts').toBeNull();
    expect(src, 'Modern slang in src/ui/baseCampView.ts').not.toMatch(SLANG_RE);
    expect(src, 'False Option B HP copy in src/ui/baseCampView.ts').not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src, 'Uppercase English stat abbrev in src/ui/baseCampView.ts').not.toMatch(ENG_STAT_RE);
    expect(src, 'Western five-point star ★ in src/ui/baseCampView.ts').not.toContain('★');
    expect(src, 'JSON.stringify forbidden in src/ui/baseCampView.ts').not.toContain('JSON.stringify');
    expect(src, 'Math.random forbidden in src/ui/baseCampView.ts').not.toContain('Math.' + 'random');
    expect(src, 'innerHTML forbidden in src/ui/baseCampView.ts').not.toContain('inner' + 'HTML');
    expect(src, 'Pure #FFF/#000 forbidden in src/ui/baseCampView.ts').not.toMatch(
      /#(?:fff|ffffff|000|000000)\b/i,
    );

    for (const token of [
      'MAX_SPECIES_SCAN',
      'MAX_RELICS_SCAN',
      'MAX_ENCOUNTERS_SCAN',
      'MAX_ENEMY_SLOTS_SCAN',
      'MAX_CODEX_ENTRIES_SCAN',
      'MAX_UNLOCK_RULES_SCAN',
      'MAX_SELECTED_STARTERS_SCAN',
      'MAX_LAST_RUN_ITEMS_SCAN',
      'MAX_DIFFICULTY_SCAN',
      'MAX_BASE_CAMP_COUNT',
      'MAX_BASE_CAMP_FLOOR',
      'MAX_BASE_CAMP_STAT',
    ] as const) {
      expect(src, `Expected hardening bound constant ${token}`).toContain(token);
    }
  });
});
