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
import {
  createDefaultMetaProgress,
  MAX_CHRONICLE_PARTY_LEN,
  MAX_CHRONICLE_RELICS_LEN,
  summarizeMetaChronicle,
  type MetaChronicleSummary,
  type MetaProgress,
} from '../src/save/storage';
import type { ContentPack, DifficultyDef, RelicDef, SpeciesDef, UnlockRuleDef } from '../src/sim/index';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  DEFAULT_BASE_CAMP_STARTERS,
  type BaseCampDifficultyOptionView,
  type BaseCampLastRunView,
  type BaseCampMetaInput,
  type BaseCampRelicOptionView,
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
  ancestors: Set<object> = new Set<object>(),
  visited: WeakSet<object> = new WeakSet<object>(),
): void {
  visitor(root, pathLabel);
  if (root === null || typeof root !== 'object') {
    return;
  }
  const obj = root as object;
  expect(ancestors.has(obj), `${pathLabel} leaked circular reference`).toBe(false);
  if (visited.has(obj)) {
    return;
  }
  visited.add(obj);
  ancestors.add(obj);
  try {
    expect(
      Object.getOwnPropertySymbols(obj).length,
      `${pathLabel} leaked Symbol property key`,
    ).toBe(0);
    if (Array.isArray(root)) {
      const maxArrayLen =
        pathLabel === 'root.lastRun.newlyBoundBeasts' || pathLabel === 'root.lastRun.unlockNotices'
          ? 2048
          : 512;
      expect(root.length, `${pathLabel} exceeded dense array bound (${maxArrayLen})`).toBeLessThanOrEqual(
        maxArrayLen,
      );
      for (let i = 0; i < root.length; i += 1) {
        expect(
          Object.prototype.hasOwnProperty.call(root, i),
          `${pathLabel}[${i}] leaked sparse hole`,
        ).toBe(true);
        walkViewValues(root[i], visitor, `${pathLabel}[${i}]`, ancestors, visited);
      }
      return;
    }
    const proto: unknown = Object.getPrototypeOf(obj);
    expect(
      proto === Object.prototype || proto === null,
      `${pathLabel} leaked custom prototype object`,
    ).toBe(true);
    const rec = root as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (Object.prototype.hasOwnProperty.call(rec, key)) {
        walkViewValues(rec[key], visitor, `${pathLabel}.${key}`, ancestors, visited);
      }
    }
  } finally {
    ancestors.delete(obj);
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
          2100,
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
        2100,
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
      relics: [
        ...CONTENT_PACK.relics.slice(0, 2),
        {
          ...CONTENT_PACK.relics[0]!,
          id: sym,
          name: sym,
          upsideSummary: sym,
          downsideSummary: sym,
        } as unknown as RelicDef,
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'hostile_sym_relic',
          name: sym,
          upsideSummary: sym,
          downsideSummary: sym,
        } as unknown as RelicDef,
      ],
      difficulties: [
        {
          id: sym,
          order: sym,
          name: sym,
          description: sym,
          badgeLabel: sym,
          enemyScaleBp: sym,
        } as unknown as DifficultyDef,
        {
          id: 'ashen',
          order: sym,
          name: sym,
          description: sym,
          badgeLabel: sym,
          enemyScaleBp: sym,
          enemyExtraShield: sym,
          floorHostilityStart: sym,
          maxFloors: sym,
        } as unknown as DifficultyDef,
      ],
      unlockRules: [
        {
          id: sym,
          order: sym,
          reward: { kind: sym, speciesId: sym },
          condition: { kind: sym },
          title: sym,
          conditionLabel: sym,
          detail: sym,
        } as unknown as UnlockRuleDef,
        {
          id: 'hostile_sym_starter_rule',
          order: sym,
          reward: { kind: 'starter_species', speciesId: 'hostile_sym_beast' },
          condition: { kind: 'codex_bound_count', count: sym },
          title: sym,
          conditionLabel: sym,
          detail: sym,
        } as unknown as UnlockRuleDef,
        {
          id: 'hostile_sym_relic_rule',
          order: sym,
          reward: { kind: 'starting_relic', relicId: 'hostile_sym_relic' },
          condition: { kind: 'reach_floor', floor: sym },
          title: sym,
          conditionLabel: sym,
          detail: sym,
        } as unknown as UnlockRuleDef,
        {
          id: 'hostile_sym_diff_rule',
          order: sym,
          reward: { kind: 'difficulty', difficultyId: 'ashen' },
          condition: { kind: 'runs_completed', count: sym },
          title: sym,
          conditionLabel: sym,
          detail: sym,
        } as unknown as UnlockRuleDef,
      ],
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

    const hostileChronicle = {
      totalRuns: sym,
      totalVictories: sym,
      winRateBp: sym,
      bestFloor: sym,
      bestWinStreak: sym,
      currentBestStreak: sym,
      fastestVictoryTurns: sym,
      clearedDifficultyCount: sym,
      totalDifficultyCount: sym,
      difficulties: [
        {
          difficulty: sym,
          unlocked: sym,
          cleared: sym,
          runs: sym,
          victories: sym,
          winRateBp: sym,
          currentStreak: sym,
          bestStreak: sym,
          bestFloor: sym,
          fastestVictoryTurns: sym,
        },
        {
          difficulty: 'standard',
          unlocked: sym,
          cleared: sym,
          runs: sym,
          victories: sym,
          winRateBp: sym,
          currentStreak: sym,
          bestStreak: sym,
          bestFloor: sym,
          fastestVictoryTurns: sym,
        },
      ],
      recentRuns: [
        {
          runNumber: sym,
          seed: sym,
          difficulty: sym,
          outcome: sym,
          maxFloor: sym,
          turns: sym,
          defeatedCount: sym,
          bondedCount: sym,
          partySpeciesIds: [sym],
          relicIds: [sym],
          finalFoeSpeciesId: sym,
          recordedOrder: sym,
        },
        {
          runNumber: sym,
          seed: sym,
          difficulty: 'standard',
          outcome: sym,
          maxFloor: sym,
          turns: sym,
          defeatedCount: sym,
          bondedCount: sym,
          partySpeciesIds: [sym, 'echo_eave'],
          relicIds: [sym, 'relic_night_lantern'],
          finalFoeSpeciesId: sym,
          recordedOrder: sym,
        },
      ],
    } as unknown as MetaChronicleSummary;

    const hostileRelicOptions = [
      {
        id: sym,
        name: sym,
        upside: sym,
        downside: sym,
        unlocked: sym,
        selected: sym,
        conditionLabel: sym,
        progressLabel: sym,
      },
      {
        id: 'relic_night_lantern',
        name: sym,
        upside: sym,
        downside: sym,
        unlocked: sym,
        selected: sym,
        conditionLabel: sym,
        progressLabel: sym,
      },
    ] as unknown as readonly BaseCampRelicOptionView[];

    const hostileDifficultyOptions = [
      {
        id: sym,
        name: sym,
        description: sym,
        badgeLabel: sym,
        unlocked: sym,
        selected: sym,
        conditionLabel: sym,
        progressLabel: sym,
      },
      {
        id: 'standard',
        name: sym,
        description: sym,
        badgeLabel: sym,
        unlocked: sym,
        selected: sym,
        conditionLabel: sym,
        progressLabel: sym,
      },
    ] as unknown as readonly BaseCampDifficultyOptionView[];

    expect(() =>
      buildBaseCampView({
        content: hostilePack,
        meta: hostileMeta,
        starterUnlockRules: hostileRules,
        lastRun: hostileLastRun,
        startingRelicOptions: hostileRelicOptions,
        selectedStartingRelicId: sym as unknown as string,
        difficultyOptions: hostileDifficultyOptions,
        selectedDifficultyId: sym as unknown as string,
        chronicle: hostileChronicle,
      }),
    ).not.toThrow();
    const direct = buildBaseCampView({
      content: hostilePack,
      meta: hostileMeta,
      starterUnlockRules: hostileRules,
      lastRun: hostileLastRun,
      startingRelicOptions: hostileRelicOptions,
      selectedStartingRelicId: sym as unknown as string,
      difficultyOptions: hostileDifficultyOptions,
      selectedDifficultyId: sym as unknown as string,
      chronicle: hostileChronicle,
    });
    expect(direct.selectedStartingRelicId).toBeNull();
    expect(direct.selectedDifficultyId).toBe('standard');
    expect(direct.startingRelicOptions?.map((r) => r.id)).toEqual(['relic_night_lantern']);
    expect(direct.difficultyOptions?.map((d) => d.id)).toEqual(['standard']);
    expect(direct.chronicle?.difficulties.map((d) => d.difficulty)).toEqual(['standard']);
    expect(direct.chronicle?.recentRuns.length).toBe(1);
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
      chronicle: [
        {
          runNumber: 101,
          seed: 20260404,
          difficulty: 'standard\n' as unknown as 'standard',
          outcome: 'victory\r' as unknown as 'victory',
          maxFloor: 3,
          turns: 22,
          defeatedCount: 6,
          bondedCount: 2,
          partySpeciesIds: ['echo\u0000_eave', 'corrode_moss\u0007\t'],
          relicIds: ['relic\u001f_night_lantern\n'],
          finalFoeSpeciesId: 'seal\u0007_stele\u001f',
          recordedOrder: 10,
        },
        {
          runNumber: 201,
          seed: 20260405,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 14,
          defeatedCount: 3,
          bondedCount: 1,
          partySpeciesIds: makeSparseArray<string>(10_000_000, [[1, 'echo_eave']]),
          relicIds: ['relic_night_lantern'],
          recordedOrder: 11,
        },
        {
          runNumber: 202,
          seed: 20260406,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 15,
          defeatedCount: 3,
          bondedCount: 1,
          partySpeciesIds: ['echo_eave'],
          relicIds: makeSparseArray<string>(10_000_000, [[1, 'relic_night_lantern']]),
          recordedOrder: 12,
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
    expect(live.chronicle?.recentRuns.map((r) => r.runNumber)).toEqual([101]);
    expect(live.chronicle?.recentRuns[0]?.partySpeciesIds).toEqual(['echo _eave', 'corrode_moss']);
    expect(live.chronicle?.recentRuns[0]?.relicIds).toEqual(['relic _night_lantern']);
    expect(live.chronicle?.recentRuns[0]?.finalFoeSpeciesId).toBe('seal _stele');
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
// [W13-R2] Closure tests for acf76e8f P1-1, P1-2, P1-3, and P2-1
// =============================================================================

describe('[W13-R2] Red-team acf76e8f closure (P1-1 chronicle, P1-2 live meta.chronicle, P1-3 difficulties, P2-1 empty condition)', () => {
  const HUGE_LEN = 10_000_000;

  it('[P1-1] sanitizeChronicleSummary detaches references/cycles, caps extremes, strips control chars, and blocks sparse 1e7 & prototype leakage in buildBaseCampView', () => {
    const validMeta = createDefaultMetaProgress(CONTENT_PACK);
    const validSummary = summarizeMetaChronicle(validMeta, CONTENT_PACK);
    const clonedView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: validMeta,
      chronicle: validSummary,
    });
    expect(clonedView.chronicle).toEqual(validSummary);
    expect(clonedView.chronicle).not.toBe(validSummary);
    expect(clonedView.chronicle?.difficulties).not.toBe(validSummary.difficulties);
    expect(clonedView.chronicle?.recentRuns).not.toBe(validSummary.recentRuns);
    assertViewSanitized(clonedView, 'P1-1 cloned valid chronicle');

    // Circular, extreme, control-char, and sparse-1e7 chronicle + options
    const circularChronicle: Record<string, unknown> = {
      totalRuns: 1e25,
      totalVictories: Number.POSITIVE_INFINITY,
      winRateBp: 1e25,
      bestFloor: 1e25,
      bestWinStreak: -0,
      currentBestStreak: Number.NaN,
      fastestVictoryTurns: 1e25,
      clearedDifficultyCount: 1e25,
      totalDifficultyCount: -5,
      difficulties: makeSparseArray<Record<string, unknown>>(HUGE_LEN, [
        [
          1,
          {
            difficulty: '  ashen\u0007\n',
            unlocked: true,
            cleared: true,
            runs: 1e25,
            victories: 1e25,
            winRateBp: 1e25,
            currentStreak: -0,
            bestStreak: Number.NEGATIVE_INFINITY,
            bestFloor: 1e25,
            fastestVictoryTurns: -0,
          },
        ],
        [
          100,
          {
            difficulty: 'abyssal',
            unlocked: true,
            cleared: true,
            runs: 5,
            victories: 5,
            winRateBp: 10000,
            currentStreak: 5,
            bestStreak: 5,
            bestFloor: 5,
            fastestVictoryTurns: 10,
          },
        ],
      ]),
      recentRuns: makeSparseArray<Record<string, unknown>>(HUGE_LEN, [
        [
          2,
          {
            runNumber: 1e25,
            seed: 1e25,
            difficulty: 'standard\u0000\r',
            outcome: 'victory\n',
            maxFloor: 1e25,
            turns: 1e25,
            defeatedCount: -0,
            bondedCount: Number.NaN,
            partySpeciesIds: makeSparseArray<string>(HUGE_LEN, [
              [1, 'echo\u0000_eave\n'],
              [2, 'corrode_moss\u0007'],
            ]),
            relicIds: makeSparseArray<string>(HUGE_LEN, [
              [1, 'relic\u001f_night_lantern\t'],
            ]),
            finalFoeSpeciesId: 'seal\u0007_stele\u001f',
            recordedOrder: 1e25,
          },
        ],
        [
          300,
          {
            runNumber: 99,
            seed: 99,
            difficulty: 'abyssal',
            outcome: 'victory',
            maxFloor: 5,
            turns: 10,
            defeatedCount: 5,
            bondedCount: 1,
            partySpeciesIds: ['echo_eave'],
            relicIds: [],
          },
        ],
      ]),
    };
    circularChronicle.self = circularChronicle;

    const circularRelicOpt: Record<string, unknown> = {
      id: 'relic_night_lantern\u0000',
      name: '夜巡\u0007竹灯\n',
      upside: '视野\u001f +1',
      downside: '敌意\t +5',
      unlocked: true,
      selected: true,
      conditionLabel: '条件\r\n',
      progressLabel: '1/1\u0000',
    };
    circularRelicOpt.self = circularRelicOpt;

    const circularDiffOpt: Record<string, unknown> = {
      id: 'standard\n',
      name: '常规\u0007夜行',
      description: '标准\u001f强度',
      badgeLabel: '常规\t',
      unlocked: true,
      selected: true,
      conditionLabel: '默认\u0000已解锁',
      progressLabel: null,
    };
    circularDiffOpt.self = circularDiffOpt;

    const protoPoison = {
      id: 'proto_leak_id',
      difficulty: 'abyssal',
      name: '原型泄漏',
      runNumber: 777,
      outcome: 'victory',
      maxFloor: 5,
      turns: 10,
      defeatedCount: 5,
      bondedCount: 1,
      partySpeciesIds: ['seal_stele'],
      relicIds: ['relic_night_lantern'],
    };

    Object.defineProperty(Array.prototype, 0, {
      value: protoPoison,
      configurable: true,
      writable: true,
    });
    try {
      const started = performance.now();
      const view = buildBaseCampView({
        content: CONTENT_PACK,
        meta: validMeta,
        startingRelicOptions: makeSparseArray(HUGE_LEN, [
          [1, circularRelicOpt as unknown as BaseCampRelicOptionView],
        ]),
        selectedStartingRelicId: '  relic_night_lantern\u0007\n',
        difficultyOptions: makeSparseArray(HUGE_LEN, [
          [1, circularDiffOpt as unknown as BaseCampDifficultyOptionView],
        ]),
        selectedDifficultyId: '  standard\u001f\t',
        chronicle: circularChronicle as unknown as MetaChronicleSummary,
      });
      const elapsed = performance.now() - started;

      expect(elapsed, `P1-1 sparse 1e7 chronicle/options took ${elapsed.toFixed(1)}ms`).toBeLessThan(200);
      expect(view.selectedStartingRelicId).toBe('relic_night_lantern');
      expect(view.selectedDifficultyId).toBe('standard');
      expect(view.startingRelicOptions?.map((r) => r.id)).toEqual(['relic_night_lantern']);
      expect(view.difficultyOptions?.map((d) => d.id)).toEqual(['standard']);

      const c = view.chronicle!;
      expect(c).not.toBeNull();
      expect(c).not.toBe(circularChronicle);
      expect(Object.prototype.hasOwnProperty.call(c, 'self')).toBe(false);
      expect(c.totalRuns).toBe(999_999);
      expect(c.totalVictories).toBe(0);
      expect(c.winRateBp).toBe(10_000);
      expect(c.bestFloor).toBe(99);
      expect(c.bestWinStreak).toBe(0);
      expect(c.currentBestStreak).toBe(0);
      expect(c.fastestVictoryTurns).toBe(999_999);
      expect(c.clearedDifficultyCount).toBe(999_999);
      expect(c.totalDifficultyCount).toBe(0);

      // Only index 1 ('ashen') is included; Array.prototype[0] ('abyssal') and index 100 (> MAX_DIFFICULTY_SCAN=32) blocked
      expect(c.difficulties.map((d) => d.difficulty)).toEqual(['ashen']);
      expect(c.difficulties[0]?.runs).toBe(999_999);
      expect(c.difficulties[0]?.winRateBp).toBe(10_000);
      expect(c.difficulties[0]?.bestFloor).toBe(99);
      expect(c.difficulties[0]?.fastestVictoryTurns).toBe(0);
      expect(Object.is(c.difficulties[0]?.fastestVictoryTurns, -0)).toBe(false);

      // Only index 2 is included; Array.prototype[0] (run 777) and index 300 (> MAX_LAST_RUN_ITEMS_SCAN=128) blocked
      expect(c.recentRuns.length).toBe(1);
      expect(c.recentRuns[0]?.runNumber).toBe(999_999);
      expect(c.recentRuns[0]?.difficulty).toBe('standard');
      expect(c.recentRuns[0]?.outcome).toBe('victory');
      expect(c.recentRuns[0]?.maxFloor).toBe(99);
      expect(c.recentRuns[0]?.turns).toBe(999_999);
      expect(c.recentRuns[0]?.partySpeciesIds).toEqual(['echo _eave', 'corrode_moss']);
      expect(c.recentRuns[0]?.relicIds).toEqual(['relic _night_lantern']);
      expect(c.recentRuns[0]?.finalFoeSpeciesId).toBe('seal _stele');
      expect(c.recentRuns[0]?.recordedOrder).toBe(999_999);

      // Mutating external input after projection must not mutate view.chronicle
      circularChronicle.totalRuns = 1;
      assertViewSanitized(view, 'P1-1 hostile chronicle & options');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }

    // Prototype isolation on chronicle, startingRelicOptions, difficultyOptions + Object.create(null) compatibility
    const protoChronicle = Object.create({
      totalRuns: 88,
      totalVictories: 44,
      winRateBp: 5000,
      bestFloor: 5,
      difficulties: [
        {
          difficulty: 'abyssal',
          unlocked: true,
          cleared: true,
          runs: 10,
          victories: 10,
          winRateBp: 10000,
          currentStreak: 10,
          bestStreak: 10,
          bestFloor: 5,
          fastestVictoryTurns: 12,
        },
      ],
      recentRuns: [
        {
          runNumber: 88,
          seed: 88,
          difficulty: 'abyssal',
          outcome: 'victory',
          maxFloor: 5,
          turns: 12,
          defeatedCount: 8,
          bondedCount: 2,
          partySpeciesIds: ['seal_stele'],
          relicIds: [],
        },
      ],
    }) as MetaChronicleSummary;

    const protoRelicItem = Object.create({
      id: 'proto_relic',
      name: '原型遗物',
      unlocked: true,
      selected: true,
    }) as BaseCampRelicOptionView;
    const protoDiffItem = Object.create({
      id: 'abyssal',
      name: '原型渊夜',
      unlocked: true,
      selected: true,
    }) as BaseCampDifficultyOptionView;

    const protoView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: validMeta,
      chronicle: protoChronicle,
      startingRelicOptions: [protoRelicItem],
      difficultyOptions: [protoDiffItem],
    });
    expect(protoView.chronicle?.totalRuns).toBe(0);
    expect(protoView.chronicle?.difficulties).toEqual([]);
    expect(protoView.chronicle?.recentRuns).toEqual([]);
    expect(protoView.startingRelicOptions).toEqual([]);
    expect(protoView.difficultyOptions).toEqual([]);
    assertViewSanitized(protoView, 'P1-1 prototype isolated chronicle');

    // Null-prototype chronicle container preserves valid own properties
    const nullChronicle = Object.create(null) as Record<string, unknown>;
    nullChronicle.totalRuns = 3;
    nullChronicle.totalVictories = 1;
    nullChronicle.winRateBp = 3333;
    nullChronicle.bestFloor = 4;
    nullChronicle.bestWinStreak = 1;
    nullChronicle.currentBestStreak = 1;
    nullChronicle.fastestVictoryTurns = 24;
    nullChronicle.clearedDifficultyCount = 1;
    nullChronicle.totalDifficultyCount = 3;
    nullChronicle.difficulties = [];
    nullChronicle.recentRuns = [];
    const nullView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: validMeta,
      chronicle: nullChronicle as unknown as MetaChronicleSummary,
    });
    expect(nullView.chronicle?.totalRuns).toBe(3);
    expect(nullView.chronicle?.fastestVictoryTurns).toBe(24);
    assertViewSanitized(nullView, 'P1-1 null-proto chronicle');
  });

  it('[P1-2] buildLiveBaseCampView sanitizes meta.chronicle control chars and strictly rejects sparse or over-length partySpeciesIds/relicIds instead of flattening them', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const overMaxParty = Array.from({ length: MAX_CHRONICLE_PARTY_LEN + 1 }, () => 'echo_eave');
    const overMaxRelics = Array.from(
      { length: MAX_CHRONICLE_RELICS_LEN + 1 },
      () => 'relic_night_lantern',
    );

    const metaWithHostileChronicle: MetaProgress = {
      ...baseMeta,
      bestFloor: 5,
      runsAttempted: 10,
      runsCompleted: 5,
      chronicle: [
        // 1. Legitimate entry with control characters in every string field -> must be cleaned & retained
        {
          runNumber: 1,
          seed: 1001,
          difficulty: ' standard\u0007\n' as unknown as 'standard',
          outcome: '\tvictory\u001f' as unknown as 'victory',
          maxFloor: 4,
          turns: 25,
          defeatedCount: 8,
          bondedCount: 2,
          partySpeciesIds: ['echo\u0000_eave', 'corrode_moss\u0007\r\n'],
          relicIds: ['relic\u001f_night_lantern\t'],
          finalFoeSpeciesId: 'seal\u0000_stele\u0007',
          recordedOrder: 1,
        },
        // 2. Sparse 1e7 partySpeciesIds -> MUST be rejected (NOT flattened to ['echo_eave'])
        {
          runNumber: 2,
          seed: 1002,
          difficulty: 'standard',
          outcome: 'victory',
          maxFloor: 3,
          turns: 20,
          defeatedCount: 5,
          bondedCount: 1,
          partySpeciesIds: makeSparseArray<string>(HUGE_LEN, [[1, 'echo_eave']]),
          relicIds: ['relic_night_lantern'],
          recordedOrder: 2,
        },
        // 3. Short sparse partySpeciesIds (length 3 <= MAX_CHRONICLE_PARTY_LEN, hole at index 0) -> MUST be rejected!
        {
          runNumber: 3,
          seed: 1003,
          difficulty: 'standard',
          outcome: 'victory',
          maxFloor: 3,
          turns: 21,
          defeatedCount: 5,
          bondedCount: 1,
          partySpeciesIds: makeSparseArray<string>(3, [[1, 'echo_eave'], [2, 'corrode_moss']]),
          relicIds: ['relic_night_lantern'],
          recordedOrder: 3,
        },
        // 4. Sparse 1e7 relicIds -> MUST be rejected
        {
          runNumber: 4,
          seed: 1004,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 16,
          defeatedCount: 4,
          bondedCount: 0,
          partySpeciesIds: ['echo_eave'],
          relicIds: makeSparseArray<string>(HUGE_LEN, [[1, 'relic_night_lantern']]),
          recordedOrder: 4,
        },
        // 5. Short sparse relicIds (hole at index 1) -> MUST be rejected
        {
          runNumber: 5,
          seed: 1005,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 17,
          defeatedCount: 4,
          bondedCount: 0,
          partySpeciesIds: ['echo_eave'],
          relicIds: makeSparseArray<string>(3, [[0, 'relic_night_lantern'], [2, 'relic_jade_bell']]),
          recordedOrder: 5,
        },
        // 6. Over-length dense partySpeciesIds (> MAX_CHRONICLE_PARTY_LEN) -> MUST be rejected
        {
          runNumber: 6,
          seed: 1006,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 18,
          defeatedCount: 4,
          bondedCount: 0,
          partySpeciesIds: overMaxParty,
          relicIds: ['relic_night_lantern'],
          recordedOrder: 6,
        },
        // 7. Over-length dense relicIds (> MAX_CHRONICLE_RELICS_LEN) -> MUST be rejected
        {
          runNumber: 7,
          seed: 1007,
          difficulty: 'standard',
          outcome: 'defeat',
          maxFloor: 2,
          turns: 19,
          defeatedCount: 4,
          bondedCount: 0,
          partySpeciesIds: ['echo_eave'],
          relicIds: overMaxRelics,
          recordedOrder: 7,
        },
      ],
    };

    Object.defineProperty(Array.prototype, 0, {
      value: 'seal_stele',
      configurable: true,
      writable: true,
    });
    try {
      const started = performance.now();
      const live = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: metaWithHostileChronicle,
      });
      const elapsed = performance.now() - started;

      expect(elapsed, `P1-2 sparse chronicle scan took ${elapsed.toFixed(1)}ms`).toBeLessThan(200);
      expect(live.chronicle?.recentRuns.map((r) => r.runNumber)).toEqual([1]);
      expect(live.chronicle?.recentRuns[0]?.difficulty).toBe('standard');
      expect(live.chronicle?.recentRuns[0]?.outcome).toBe('victory');
      expect(live.chronicle?.recentRuns[0]?.partySpeciesIds).toEqual(['echo _eave', 'corrode_moss']);
      expect(live.chronicle?.recentRuns[0]?.relicIds).toEqual(['relic _night_lantern']);
      expect(live.chronicle?.recentRuns[0]?.finalFoeSpeciesId).toBe('seal _stele');
      assertViewSanitized(live, 'P1-2 live meta.chronicle');
    } finally {
      Reflect.deleteProperty(Array.prototype, 0);
    }
  });

  it('[P1-3] sanitizeContentPackForLive rebuilds clean DifficultyDef objects (blocking proto order: 0 & dirty IDs) and buildRelicAndDifficultyOptions never falls back to a locked difficulty', () => {
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);

    // Part A: Prototype-inherited `order: 0` & dirty control-char/whitespace IDs in content.difficulties
    const protoAbyssal = Object.assign(
      Object.create({
        order: 0,
        name: '原型伪造渊夜',
        description: '绝不可透出原型描述',
        badgeLabel: '原型徽章',
        enemyScaleBp: 12500,
      }),
      { id: 'abyssal' },
    ) as DifficultyDef;

    const dirtyAshen = {
      id: '  ashen\u0007\n',
      order: 2,
      name: '灰烬\u0000深夜\r',
      description: '敌强\u001f +12%\t',
      badgeLabel: '敌强\u0007 +12%',
      enemyScaleBp: 11200,
    } as DifficultyDef;

    const blankDiff = {
      id: '   \u0000\n\t  ',
      order: 0,
      name: '空白难度',
      description: '应被丢弃',
      enemyScaleBp: 10000,
    } as DifficultyDef;

    const protoDiffPack: ContentPack = {
      ...CONTENT_PACK,
      difficulties: [blankDiff, protoAbyssal, dirtyAshen],
    };

    const protoLive = buildLiveBaseCampView({ content: protoDiffPack, meta: freshMeta });
    // Inherited `order: 0` must NOT sort abyssal ahead of standard (order 1)!
    expect(protoLive.difficultyOptions?.map((d) => d.id)).toEqual(['standard', 'ashen', 'abyssal']);
    expect(protoLive.selectedDifficultyId).toBe('standard');
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'standard')?.selected).toBe(true);
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'abyssal')?.selected).toBe(false);
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'abyssal')?.name).not.toContain('原型伪造');
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'abyssal')?.description).not.toContain('原型描述');
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'abyssal')?.badgeLabel).toBeNull();
    expect(protoLive.difficultyOptions?.find((d) => d.id === 'ashen')?.name).toBe('灰烬 深夜');
    assertViewSanitized(protoLive, 'P1-3 proto difficulty pack');

    // Part B: Locked abyssal with legitimate OWN order: 0 before unlocked standard (order: 1)
    const lockedFirstPack: ContentPack = {
      ...CONTENT_PACK,
      difficulties: [
        {
          id: 'abyssal',
          order: 0,
          name: '渊夜试炼',
          description: '高阶试炼难度',
          badgeLabel: '敌强 +25%',
          enemyScaleBp: 12500,
        },
        {
          id: 'standard',
          order: 1,
          name: '常规夜行',
          description: '标准难度',
          enemyScaleBp: 10000,
        },
      ],
    };

    const tamperedMeta: MetaProgress = {
      ...freshMeta,
      selectedDifficultyId: 'abyssal', // locked!
    };
    const lockedFirstLive = buildLiveBaseCampView({ content: lockedFirstPack, meta: tamperedMeta });
    expect(lockedFirstLive.difficultyOptions?.map((d) => d.id)).toEqual(['abyssal', 'standard']);
    expect(lockedFirstLive.selectedDifficultyId).toBe('standard');
    expect(lockedFirstLive.difficultyOptions?.[0]?.unlocked).toBe(false);
    expect(lockedFirstLive.difficultyOptions?.[0]?.selected).toBe(false);
    expect(lockedFirstLive.difficultyOptions?.[1]?.unlocked).toBe(true);
    expect(lockedFirstLive.difficultyOptions?.[1]?.selected).toBe(true);
    expect(lockedFirstLive.difficultyOptions?.filter((d) => d.selected).length).toBe(1);
    assertViewSanitized(lockedFirstLive, 'P1-3 locked-first difficulty fallback');
  });

  it('[P2-1] empty or whitespace/control-only unlock rule conditionLabel falls back to habitat condition instead of dangling "差："', () => {
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);
    const inheritedEmptyRule = Object.assign(
      Object.create({ conditionLabel: '原型条件不应透出' }),
      {
        id: 'rule_empty_proto',
        order: 3,
        reward: { kind: 'starter_species' as const, speciesId: 'seal_vermilion' },
        condition: { kind: 'reach_floor' as const, floor: 3 },
        title: '朱印兽',
      },
    ) as unknown as UnlockRuleDef;

    const emptyCondPack: ContentPack = {
      ...CONTENT_PACK,
      unlockRules: [
        {
          id: 'rule_empty_str',
          order: 1,
          reward: { kind: 'starter_species', speciesId: 'seal_stele' },
          condition: { kind: 'bound_species', speciesId: 'seal_stele' },
          title: '碑印兽',
          conditionLabel: '',
        },
        {
          id: 'rule_ctrl_only',
          order: 2,
          reward: { kind: 'starter_species', speciesId: 'corrode_rust' },
          condition: { kind: 'bound_species', speciesId: 'corrode_rust' },
          title: '锈蚀兽',
          conditionLabel: '  \u0000\u0007\n\t  ',
        },
        inheritedEmptyRule,
      ],
    };

    const live = buildLiveBaseCampView({ content: emptyCondPack, meta: freshMeta });
    for (const speciesId of ['seal_stele', 'corrode_rust', 'seal_vermilion'] as const) {
      const opt = live.starters.find((s) => s.speciesId === speciesId)!;
      expect(opt, `Expected starter option ${speciesId}`).toBeDefined();
      expect(opt.state).toBe('locked');
      expect(opt.unlockConditionLabel).not.toBe('差：');
      expect(opt.unlockConditionLabel).not.toMatch(/^差：\s*$/);
      expect(opt.unlockConditionLabel).not.toContain('原型条件不应透出');
      expect(opt.unlockConditionLabel.length).toBeGreaterThan(4);
    }
    assertViewSanitized(live, 'P2-1 empty condition fallback');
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

  it('[a6527b8e B-P2-2] keeps 2048 dense harvest items, truncates 2049 to 2048, and drops selectedStartingRelicId absent from startingRelicOptions', () => {
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);

    // 1. Dense 2048 newlyBoundBeasts & unlockNotices preserved intact and pass assertViewSanitized;
    //    2049 items truncate cleanly to 2048.
    const makeDenseBeasts = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        speciesId: `echo_eave`,
        name: `檐鸣兽${i}`,
        clan: 'echo' as const,
        element: 'metal' as const,
      }));
    const makeDenseNotices = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `notice_${i}`,
        kind: 'starter' as const,
        title: `解锁项${i}`,
        detail: `详情${i}`,
      }));

    const baseLastRun = {
      outcome: 'victory' as const,
      floorReached: 5,
      maxFloor: 5,
      battlesWon: 12,
      relicsCollected: 3,
      codexBoundBefore: 0,
      codexBoundAfter: 84,
      codexTotal: 84,
      bonusPctAfter: 10,
      bonusDeltaLabel: '+10.0%',
    };

    const view2048 = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      lastRun: {
        ...baseLastRun,
        newlyBoundBeasts: makeDenseBeasts(2048),
        unlockNotices: makeDenseNotices(2048),
      },
    });
    expect(view2048.lastRun?.newlyBoundBeasts.length).toBe(2048);
    expect(view2048.lastRun?.unlockNotices.length).toBe(2048);
    assertViewSanitized(view2048, 'dense 2048 harvest view');

    const view2049 = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      lastRun: {
        ...baseLastRun,
        newlyBoundBeasts: makeDenseBeasts(2049),
        unlockNotices: makeDenseNotices(2049),
      },
    });
    expect(view2049.lastRun?.newlyBoundBeasts.length).toBe(2048);
    expect(view2049.lastRun?.unlockNotices.length).toBe(2048);
    assertViewSanitized(view2049, 'dense 2049 harvest truncated view');

    // 2. selectedStartingRelicId pointing to a relic ID unlocked by a starting_relic rule
    //    whose definition is absent from content.relics (so startingRelicOptions skips it)
    //    MUST resolve to null rather than leaking an orphan selectedStartingRelicId.
    const removedRelicId = 'relic_removed_from_pack';
    const orphanRelicPack: ContentPack = {
      ...CONTENT_PACK,
      relics: [],
      unlockRules: [
        ...SANCTUARY_UNLOCK_RULES,
        {
          id: 'rule_removed_starting_relic',
          order: 99,
          reward: { kind: 'starting_relic', relicId: removedRelicId },
          condition: { kind: 'default' },
          title: '已移除试物',
          conditionLabel: '测试用默认解锁规则',
        },
      ],
    };

    const orphanSelectedView = buildLiveBaseCampView({
      content: orphanRelicPack,
      meta: {
        ...freshMeta,
        runsAttempted: 1,
        unlockedRelicIds: [removedRelicId],
        selectedStartingRelicId: removedRelicId,
      },
    });
    expect(
      orphanSelectedView.startingRelicOptions?.some((o) => o.id === removedRelicId),
    ).toBe(false);
    expect(orphanSelectedView.selectedStartingRelicId).toBeNull();
    expect(orphanSelectedView.startingRelicOptions?.every((o) => !o.selected)).toBe(true);
    assertViewSanitized(orphanSelectedView, 'orphan selectedStartingRelicId');

    // 3. [6bb7cc13 P1-4] Direct buildBaseCampView must align with buildRelicAndDifficultyOptions:
    //    - locked relic/difficulty options cannot remain selected: true
    //    - orphan or locked selectedStartingRelicId falls back to null
    //    - orphan or locked selectedDifficultyId falls back to unlocked 'standard' (or first unlocked)
    const directMismatchView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      startingRelicOptions: [
        {
          id: 'relic_night_lantern',
          name: '夜巡竹灯',
          upside: '探索视野 +1',
          downside: '入战敌意 +5',
          unlocked: false,
          selected: true,
          conditionLabel: '兽谱累计入谱 6 种夜兽',
          progressLabel: '0/6',
        },
      ],
      selectedStartingRelicId: 'relic_removed_from_pack',
      difficultyOptions: [
        {
          id: 'standard',
          name: '常规夜行',
          description: '标准难度',
          badgeLabel: null,
          unlocked: true,
          selected: false,
          conditionLabel: '默认已解锁',
          progressLabel: null,
        },
        {
          id: 'ashen',
          name: '余烬难行',
          description: '进阶难度',
          badgeLabel: '进阶',
          unlocked: false,
          selected: true,
          conditionLabel: '通关 1 次后解锁',
          progressLabel: '0/1',
        },
      ],
      selectedDifficultyId: 'ashen',
    });
    expect(directMismatchView.selectedStartingRelicId).toBeNull();
    expect(directMismatchView.startingRelicOptions?.[0]?.unlocked).toBe(false);
    expect(directMismatchView.startingRelicOptions?.[0]?.selected).toBe(false);
    expect(directMismatchView.selectedDifficultyId).toBe('standard');
    expect(directMismatchView.difficultyOptions?.find((d) => d.id === 'standard')?.selected).toBe(true);
    expect(directMismatchView.difficultyOptions?.find((d) => d.id === 'ashen')?.selected).toBe(false);
    expect(directMismatchView.difficultyOptions?.filter((d) => d.selected).length).toBe(1);
    assertViewSanitized(directMismatchView, '6bb7cc13 P1-4 direct buildBaseCampView alignment');

    // 4. [a63ecdd9 Part 2 #2 P1] Sync option `.selected` flags strictly with resolved selectedStartingRelicId & selectedDifficultyId
    const unlockedRelicA = {
      id: 'relic_night_lantern',
      name: '夜巡竹灯',
      upside: '探索视野 +1',
      downside: '入战敌意 +5',
      unlocked: true,
      selected: true,
      conditionLabel: '兽谱累计入谱 6 种夜兽',
      progressLabel: null,
    };
    const unlockedRelicB = {
      id: 'relic_vermilion_cord',
      name: '朱砂契绳',
      upside: '结契率 +5%',
      downside: '初始气血 -4',
      unlocked: true,
      selected: true,
      conditionLabel: '兽谱累计入谱 12 种夜兽',
      progressLabel: null,
    };

    // 4a. Clearing relic (`null`) or passing orphan ID clears `.selected` on all unlocked relics
    for (const clearedId of [null, 'relic_removed_from_pack'] as const) {
      const clearedRelicView = buildBaseCampView({
        content: CONTENT_PACK,
        meta: freshMeta,
        startingRelicOptions: [unlockedRelicA, unlockedRelicB],
        selectedStartingRelicId: clearedId,
      });
      expect(clearedRelicView.selectedStartingRelicId).toBeNull();
      expect(clearedRelicView.startingRelicOptions?.every((o) => o.selected === false)).toBe(true);
    }

    // 4b. Multi-selected unlocked input reconciles to strictly the single resolved selectedStartingRelicId
    const switchedRelicView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      startingRelicOptions: [unlockedRelicA, unlockedRelicB],
      selectedStartingRelicId: 'relic_vermilion_cord',
    });
    expect(switchedRelicView.selectedStartingRelicId).toBe('relic_vermilion_cord');
    expect(switchedRelicView.startingRelicOptions?.find((o) => o.id === 'relic_night_lantern')?.selected).toBe(false);
    expect(switchedRelicView.startingRelicOptions?.find((o) => o.id === 'relic_vermilion_cord')?.selected).toBe(true);

    // 4c. Locked first difficulty + absent 'standard' falls back to first unlocked difficulty AND marks it selected: true
    const fallbackFirstUnlockedDiffView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      difficultyOptions: [
        {
          id: 'ashen',
          name: '余烬难行',
          description: '进阶难度',
          badgeLabel: '进阶',
          unlocked: false,
          selected: true,
          conditionLabel: '通关 1 次后解锁',
          progressLabel: '0/1',
        },
        {
          id: 'abyssal',
          name: '深渊夜行',
          description: '高阶难度',
          badgeLabel: '高阶',
          unlocked: true,
          selected: false,
          conditionLabel: '已解锁',
          progressLabel: null,
        },
      ],
      selectedDifficultyId: 'ashen',
    });
    expect(fallbackFirstUnlockedDiffView.selectedDifficultyId).toBe('abyssal');
    expect(fallbackFirstUnlockedDiffView.difficultyOptions?.find((d) => d.id === 'ashen')?.selected).toBe(false);
    expect(fallbackFirstUnlockedDiffView.difficultyOptions?.find((d) => d.id === 'abyssal')?.selected).toBe(true);
    expect(fallbackFirstUnlockedDiffView.difficultyOptions?.filter((d) => d.selected).length).toBe(1);
    assertViewSanitized(fallbackFirstUnlockedDiffView, 'a63ecdd9 Part 2 #2 difficulty fallback sync');

    // 5. [a052f519 P2-2] Direct buildBaseCampView deduplicates duplicate relic & difficulty IDs so single-selection invariant never breaks
    const dupDirectView = buildBaseCampView({
      content: CONTENT_PACK,
      meta: freshMeta,
      startingRelicOptions: [
        unlockedRelicA,
        { ...unlockedRelicA, name: '重复夜巡竹灯', selected: true },
        unlockedRelicB,
      ],
      selectedStartingRelicId: 'relic_night_lantern',
      difficultyOptions: [
        {
          id: 'standard',
          name: '常规夜行',
          description: '标准难度',
          badgeLabel: null,
          unlocked: true,
          selected: false,
          conditionLabel: '默认已解锁',
          progressLabel: null,
        },
        {
          id: 'standard',
          name: '重复常规夜行',
          description: '重复项',
          badgeLabel: null,
          unlocked: true,
          selected: true,
          conditionLabel: '默认已解锁',
          progressLabel: null,
        },
      ],
      selectedDifficultyId: 'standard',
    });
    expect(dupDirectView.startingRelicOptions?.map((r) => r.id)).toEqual([
      'relic_night_lantern',
      'relic_vermilion_cord',
    ]);
    expect(dupDirectView.startingRelicOptions?.filter((r) => r.selected).length).toBe(1);
    expect(dupDirectView.difficultyOptions?.map((d) => d.id)).toEqual(['standard']);
    expect(dupDirectView.difficultyOptions?.filter((d) => d.selected).length).toBe(1);
    assertViewSanitized(dupDirectView, 'a052f519 P2-2 duplicate direct option id dedupe');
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
