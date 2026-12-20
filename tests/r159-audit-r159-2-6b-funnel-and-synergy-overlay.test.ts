import { describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import {
  ONBOARDING_FUNNEL_STORAGE_KEY,
  clearOnboardingFunnel,
  createEmptyOnboardingFunnel,
  formatOnboardingFunnelMarkdown,
  isValidFunnelStepId,
  loadOnboardingFunnel,
  observeBaseCampVisitForFunnel,
  observeRunStartForFunnel,
  observeRunStepForFunnel,
  recordFunnelMilestone,
  saveOnboardingFunnel,
  summarizeOnboardingFunnel,
  type OnboardingFunnelState,
  type OnboardingFunnelStorageLike,
  type RecordFunnelMilestoneContext,
} from '../src/save/onboardingFunnel';
import {
  collectActiveRelicSynergies,
  mountEliteTrialAndSynergyOverlay,
} from '../src/scenes/eliteTrialAndSynergyOverlay';
import {
  createRun,
  type ContentPack,
  type RelicDef,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
} from '../src/sim/index';

function makeRevokedProxy<T extends object = Record<string, unknown>>(target?: T): T {
  const { proxy, revoke } = Proxy.revocable((target ?? {}) as T, {});
  revoke();
  return proxy;
}

function makeThrowingGetterRecord<T extends object = Record<string, unknown>>(
  base: Record<string, unknown>,
  throwingKeys: readonly string[],
): T {
  const obj: Record<string, unknown> = { ...base };
  for (const key of throwingKeys) {
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error(`hostile_getter_${key}`);
      },
    });
  }
  return obj as T;
}

function makeSingleReadTrackedRecord<T extends object = Record<string, unknown>>(
  entries: Record<string, unknown>,
): { readonly obj: T; readonly reads: Record<string, number> } {
  const reads: Record<string, number> = {};
  const obj: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(entries)) {
    reads[key] = 0;
    Object.defineProperty(obj, key, {
      enumerable: true,
      configurable: true,
      get() {
        reads[key] = (reads[key] ?? 0) + 1;
        if (reads[key]! > 1) {
          throw new Error(`double_read_toctou_${key}`);
        }
        return value;
      },
    });
  }
  return { obj: obj as T, reads };
}

function makeSampleRun(seed = 15901): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
    eliteTrialMode: true,
    relicSynergyMode: true,
  });
}

function makeMemoryStorage(): OnboardingFunnelStorageLike & {
  readonly map: Map<string, string>;
  setCalls: number;
} {
  const map = new Map<string, string>();
  return {
    map,
    setCalls: 0,
    getItem(key: string): string | null {
      return map.get(key) ?? null;
    },
    setItem(key: string, value: string): void {
      this.setCalls += 1;
      map.set(key, value);
    },
    removeItem(key: string): void {
      map.delete(key);
    },
  };
}

class MockDomElement {
  readonly tagName: string;
  readonly children: MockDomElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  className = '';
  type = '';
  hidden = false;
  parentNode: MockDomElement | null = null;
  ownerDocument: MockDomDocument;
  private _text = '';

  constructor(tagName: string, doc: MockDomDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = doc;
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(value: string) {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._text = String(value);
  }

  get isConnected(): boolean {
    let cur: MockDomElement | null = this;
    while (cur !== null) {
      if (cur === this.ownerDocument.root) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  appendChild(child: MockDomElement): MockDomElement {
    if (child.parentNode !== null) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  removeChild(child: MockDomElement): MockDomElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  remove(): void {
    this.parentNode?.removeChild(this);
  }

  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  totalListenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }

  findByClass(cls: string): MockDomElement | null {
    if (this.className.split(/\s+/).includes(cls)) {
      return this;
    }
    for (const child of this.children) {
      const hit = child.findByClass(cls);
      if (hit !== null) {
        return hit;
      }
    }
    return null;
  }
}

class MockDomWindow {
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();

  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (set === undefined) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  totalListenerCount(): number {
    let count = 0;
    for (const set of this.listeners.values()) {
      count += set.size;
    }
    return count;
  }
}

class MockDomDocument {
  activeElement: MockDomElement | null = null;
  readonly root: MockDomElement;
  readonly defaultView = new MockDomWindow();
  readonly createdElements: MockDomElement[] = [];

  constructor() {
    this.root = new MockDomElement('div', this);
  }

  createElement(tag: string): MockDomElement {
    const el = new MockDomElement(tag, this);
    this.createdElements.push(el);
    return el;
  }
}

function makePendingEliteTrialRun(seed = 15902): RunState {
  const base = makeSampleRun(seed);
  const trialId = 'trial_r159_1';
  return {
    ...base,
    phase: 'explore',
    eliteTrialMode: true,
    relicSynergyMode: true,
    pendingEliteTrialId: trialId,
    dungeon: {
      ...base.dungeon,
      eliteTrials: [
        {
          id: trialId,
          pos: { ...base.dungeon.playerPos },
          kind: 'iron_gauntlet',
          rewardKind: 'rare_relic',
          resolved: false,
        },
      ],
    },
  };
}

function findTwoRelicsForTag(tag: RelicSynergyTag): readonly [RelicDef, RelicDef] {
  const found = CONTENT_PACK.relics.filter((r) => r.synergyTags.includes(tag));
  expect(found.length).toBeGreaterThanOrEqual(2);
  return [found[0]!, found[1]!];
}

// =============================================================================
// [R159-2][P1] src/save/onboardingFunnel.ts
// =============================================================================

describe('[R159-2][P1] onboardingFunnel revoked Proxy, throwing getters & 10M sparse DoS hardening', () => {
  it('never throws when a revoked Proxy is passed to any exported funnel entry point', () => {
    const sampleRun = makeSampleRun();
    const validFunnel = observeRunStartForFunnel(
      createEmptyOnboardingFunnel(),
      sampleRun,
      0,
      1_000,
    );
    const storage = makeMemoryStorage();

    expect(isValidFunnelStepId(makeRevokedProxy())).toBe(false);

    // observeRunStartForFunnel
    const fromRevokedFunnelStart = observeRunStartForFunnel(
      makeRevokedProxy<OnboardingFunnelState>(),
      sampleRun,
      0,
      2_000,
    );
    expect(fromRevokedFunnelStart.runsObserved).toBe(1);
    expect(fromRevokedFunnelStart.milestones.run1_started).toBeDefined();

    const fromRevokedStateStart = observeRunStartForFunnel(
      validFunnel,
      makeRevokedProxy<RunState>(),
      0,
      2_000,
    );
    expect(fromRevokedStateStart).toBe(validFunnel);

    // observeRunStepForFunnel
    const fromRevokedFunnelStep = observeRunStepForFunnel(
      makeRevokedProxy<OnboardingFunnelState>(),
      null,
      sampleRun,
      3_000,
    );
    expect(fromRevokedFunnelStep.schemaVersion).toBe(1);

    const fromRevokedPrevStep = observeRunStepForFunnel(
      validFunnel,
      makeRevokedProxy<RunState>(),
      sampleRun,
      3_000,
    );
    expect(fromRevokedPrevStep.schemaVersion).toBe(1);

    const fromRevokedNextStep = observeRunStepForFunnel(
      validFunnel,
      sampleRun,
      makeRevokedProxy<RunState>(),
      3_000,
    );
    expect(fromRevokedNextStep).toBe(validFunnel);

    // Nested revoked Proxies inside nextState
    const hostileNestedState = {
      ...sampleRun,
      phase: 'battle',
      stats: makeRevokedProxy(),
      party: makeRevokedProxy(),
      battle: makeRevokedProxy(),
      lastEvents: makeRevokedProxy([]),
      relics: makeRevokedProxy([]),
      startingRelicIds: makeRevokedProxy([]),
    } as unknown as RunState;
    expect(() =>
      observeRunStepForFunnel(
        validFunnel,
        sampleRun,
        hostileNestedState,
        3_500,
        makeRevokedProxy() as unknown as string,
        makeRevokedProxy() as unknown as string,
      ),
    ).not.toThrow();

    // Nested revoked Proxy elements inside arrays
    const hostileElementState = {
      ...sampleRun,
      phase: 'battle',
      party: { activeIndex: 0, members: [makeRevokedProxy()] },
      battle: {
        turn: 1,
        isBoss: false,
        enemies: [makeRevokedProxy()],
        pactFactors: makeRevokedProxy(),
        skillCooldowns: makeRevokedProxy(),
      },
      lastEvents: [makeRevokedProxy()],
      relics: [makeRevokedProxy()],
      startingRelicIds: [makeRevokedProxy()],
    } as unknown as RunState;
    expect(() =>
      observeRunStepForFunnel(validFunnel, sampleRun, hostileElementState, 3_600),
    ).not.toThrow();

    // observeBaseCampVisitForFunnel
    const fromRevokedBaseCamp = observeBaseCampVisitForFunnel(
      makeRevokedProxy<OnboardingFunnelState>(),
      1,
      4_000,
    );
    expect(fromRevokedBaseCamp.milestones.first_basecamp_visited?.detail).toBe('post_run');

    // recordFunnelMilestone
    const fromRevokedRecordFunnel = recordFunnelMilestone(
      makeRevokedProxy<OnboardingFunnelState>(),
      'first_move',
      { nowMs: 5_000, floor: 1, stepsTaken: 1 },
    );
    expect(fromRevokedRecordFunnel.milestones.first_move).toBeDefined();

    const fromRevokedRecordCtx = recordFunnelMilestone(
      validFunnel,
      'first_move',
      makeRevokedProxy<RecordFunnelMilestoneContext>(),
    );
    expect(fromRevokedRecordCtx).toBe(validFunnel);

    // summarizeOnboardingFunnel & formatOnboardingFunnelMarkdown
    const revokedSummary = summarizeOnboardingFunnel(makeRevokedProxy<OnboardingFunnelState>());
    expect(revokedSummary.completedCount).toBe(0);
    expect(revokedSummary.totalSteps).toBe(14);
    expect(() =>
      formatOnboardingFunnelMarkdown(makeRevokedProxy<OnboardingFunnelState>()),
    ).not.toThrow();

    // Funnel with revoked milestones sub-object
    const funnelWithRevokedMilestones = {
      ...validFunnel,
      milestones: makeRevokedProxy(),
    } as unknown as OnboardingFunnelState;
    expect(summarizeOnboardingFunnel(funnelWithRevokedMilestones).completedCount).toBe(0);
    expect(saveOnboardingFunnel(funnelWithRevokedMilestones, storage)).toBe(false);

    // Storage helpers with revoked Proxy funnel & revoked Proxy storage
    expect(saveOnboardingFunnel(makeRevokedProxy<OnboardingFunnelState>(), storage)).toBe(false);
    expect(storage.setCalls).toBe(0);
    expect(
      saveOnboardingFunnel(validFunnel, makeRevokedProxy<OnboardingFunnelStorageLike>()),
    ).toBe(false);
    expect(
      loadOnboardingFunnel(makeRevokedProxy<OnboardingFunnelStorageLike>()).runsObserved,
    ).toBe(0);
    expect(clearOnboardingFunnel(makeRevokedProxy<OnboardingFunnelStorageLike>())).toBe(false);
  });

  it('fails closed cleanly on throwing getters, Symbol payloads, and TOCTOU double-read milestones', () => {
    const sampleRun = makeSampleRun();
    const validFunnel = observeRunStartForFunnel(
      createEmptyOnboardingFunnel(),
      sampleRun,
      0,
      1_000,
    );
    const sym = Symbol('hostile_sym');

    // Throwing getters on RunState, stats, events, members, enemies
    const throwingRun = makeThrowingGetterRecord<RunState>(
      { ...sampleRun },
      ['seed', 'floor', 'phase', 'stats', 'party', 'battle', 'lastEvents', 'relics', 'startingRelicIds'],
    );
    expect(() => observeRunStartForFunnel(validFunnel, throwingRun, 1, 2_000)).not.toThrow();
    expect(() => observeRunStepForFunnel(validFunnel, throwingRun, throwingRun, 2_000)).not.toThrow();

    const throwingEventState = {
      ...sampleRun,
      phase: 'battle',
      battle: {
        turn: 2,
        isBoss: false,
        enemies: [makeThrowingGetterRecord({ uid: 'e1' }, ['weakness', 'hostility', 'spd'])],
      },
      party: {
        activeIndex: 0,
        members: [makeThrowingGetterRecord({ uid: 'p1' }, ['hp', 'spd', 'charge', 'shield'])],
      },
      lastEvents: [
        makeThrowingGetterRecord({}, ['type']),
        makeThrowingGetterRecord({ type: 'attack_resolved' }, ['actorUid', 'targetUid', 'damage']),
        makeThrowingGetterRecord({ type: 'battle_reward_claimed' }, ['relicId']),
      ],
    } as unknown as RunState;
    expect(() =>
      observeRunStepForFunnel(validFunnel, sampleRun, throwingEventState, 2_500),
    ).not.toThrow();

    // Symbol inputs never throw TypeError: Cannot convert a Symbol value to a string
    expect(isValidFunnelStepId(sym)).toBe(false);
    expect(() =>
      observeRunStartForFunnel(
        sym as unknown as OnboardingFunnelState,
        sym as unknown as RunState,
        sym as unknown as number,
        sym as unknown as number,
      ),
    ).not.toThrow();
    expect(() =>
      observeRunStepForFunnel(
        validFunnel,
        sampleRun,
        {
          ...sampleRun,
          phase: sym,
          lastEvents: [{ type: sym, actorUid: sym }],
        } as unknown as RunState,
        sym as unknown as number,
        sym as unknown as string,
      ),
    ).not.toThrow();
    expect(() =>
      recordFunnelMilestone(validFunnel, 'first_move', {
        nowMs: sym as unknown as number,
        detail: sym as unknown as string,
      }),
    ).not.toThrow();
    expect(() =>
      observeBaseCampVisitForFunnel(
        sym as unknown as OnboardingFunnelState,
        sym as unknown as number,
        sym as unknown as number,
      ),
    ).not.toThrow();

    // TOCTOU single-read milestone: getter throws if read more than once
    const { obj: singleReadMilestone, reads } = makeSingleReadTrackedRecord({
      reachedAtMs: 1_000,
      elapsedFromStartMs: 0,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
      detail: 'seed:15901',
    });
    const toctouFunnel = {
      schemaVersion: 1,
      startedAtMs: 1_000,
      runsObserved: 1,
      firstRunOutcome: null,
      firstRunFloorReached: null,
      firstRunDeathCause: null,
      milestones: {
        run1_started: singleReadMilestone,
      },
    } as unknown as OnboardingFunnelState;
    const storage = makeMemoryStorage();
    expect(saveOnboardingFunnel(toctouFunnel, storage)).toBe(true);
    for (const [k, count] of Object.entries(reads)) {
      expect(count, `milestone.${k} must be read exactly once on first call`).toBe(1);
    }
    expect(storage.map.has(ONBOARDING_FUNNEL_STORAGE_KEY)).toBe(true);
    // Second call triggers the throwing single-read getter -> fails closed with false, never throws
    expect(saveOnboardingFunnel(toctouFunnel, storage)).toBe(false);
  });

  it('caps 10M sparse lastEvents, party.members, battle.enemies, and relics in < 50ms without linear DoS', () => {
    const baseRun = makeSampleRun();
    const emptyFunnel = observeRunStartForFunnel(
      createEmptyOnboardingFunnel(),
      baseRun,
      0,
      1_000,
    );

    const sparseEvents = new Array<unknown>(10_000_000);
    sparseEvents[0] = { type: 'moved', to: { x: 1, y: 1 } };
    sparseEvents[300] = { type: 'floor_descended', floor: 2 }; // beyond 256 cap -> must be ignored

    const sparseMembers = new Array<unknown>(10_000_000);
    sparseMembers[0] = baseRun.party.members[0];
    sparseMembers[20] = { uid: 'overflow_member', hp: 10 }; // beyond 16 cap

    const sparseEnemies = new Array<unknown>(10_000_000);
    sparseEnemies[0] = { uid: 'enemy_0', hp: 20, weakness: 2, spd: 5, hostility: 10 };
    sparseEnemies[20] = { uid: 'overflow_enemy', hp: 20, weakness: 3, spd: 5 }; // beyond 16 cap

    const sparseRelics = new Array<unknown>(10_000_000);
    sparseRelics[0] = { id: 'r_0', active: true };
    sparseRelics[600] = { id: 'r_overflow', active: true }; // beyond 512 cap

    const sparseStartingRelicIds = new Array<unknown>(10_000_000);

    const sparseState = {
      ...baseRun,
      phase: 'battle',
      lastEvents: sparseEvents,
      party: { activeIndex: 0, members: sparseMembers },
      battle: {
        turn: 1,
        isBoss: false,
        enemies: sparseEnemies,
      },
      relics: sparseRelics,
      startingRelicIds: sparseStartingRelicIds,
    } as unknown as RunState;

    const t0 = performance.now();
    const afterSparse = observeRunStepForFunnel(emptyFunnel, null, sparseState, 2_000);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(50);
    expect(afterSparse.milestones.first_move).toBeDefined();
    expect(afterSparse.milestones.first_weakness_applied).toBeDefined();
    expect(afterSparse.milestones.first_relic_claimed).toBeDefined();
    // Event at index 300 (> 256 cap) must NOT have triggered first_floor_descended
    expect(afterSparse.milestones.first_floor_descended).toBeUndefined();

    // Pure empty 10M sparse arrays (no valid index-0 entries) must also finish in < 50ms
    const pureEmptySparse = {
      ...baseRun,
      phase: 'battle',
      lastEvents: new Array(10_000_000),
      party: { activeIndex: 0, members: new Array(10_000_000) },
      battle: { turn: 1, isBoss: false, enemies: new Array(10_000_000) },
      relics: new Array(10_000_000),
      startingRelicIds: new Array(10_000_000),
    } as unknown as RunState;

    const t1 = performance.now();
    const afterPureSparse = observeRunStepForFunnel(emptyFunnel, null, pureEmptySparse, 3_000);
    const pureElapsedMs = performance.now() - t1;

    expect(pureElapsedMs).toBeLessThan(50);
    expect(afterPureSparse.milestones.first_weakness_applied).toBeUndefined();
    expect(afterPureSparse.milestones.first_relic_claimed).toBeUndefined();

    // 10M sparse array nested inside malformed funnel passed to summarize/save must also finish < 50ms
    const sparseFunnel = {
      ...emptyFunnel,
      milestones: new Array(10_000_000),
    } as unknown as OnboardingFunnelState;
    const t2 = performance.now();
    expect(summarizeOnboardingFunnel(sparseFunnel).completedCount).toBe(0);
    expect(saveOnboardingFunnel(sparseFunnel, makeMemoryStorage())).toBe(false);
    expect(performance.now() - t2).toBeLessThan(50);
  });
});

// =============================================================================
// [R159-6b][P1] src/scenes/eliteTrialAndSynergyOverlay.ts
// =============================================================================

describe('[R159-6b][P1] eliteTrialAndSynergyOverlay Proxy/DoS hardening, atomic mount rollback & resilient destroy', () => {
  it('collectActiveRelicSynergies never throws on revoked Proxies or throwing getters and respects single-read', () => {
    const [r1, r2] = findTwoRelicsForTag('ember');
    const validRelics: RelicInstance[] = [
      { id: r1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: r2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];

    expect(
      collectActiveRelicSynergies(makeRevokedProxy<RelicInstance[]>([]), CONTENT_PACK),
    ).toEqual([]);
    expect(
      collectActiveRelicSynergies(validRelics, makeRevokedProxy<ContentPack>()),
    ).toEqual([]);
    expect(
      collectActiveRelicSynergies(validRelics, {
        ...CONTENT_PACK,
        relics: makeRevokedProxy<RelicDef[]>([]),
      }),
    ).toEqual([]);

    // Mix valid entries with revoked Proxy entries and throwing getters
    const mixedRelics = [
      makeRevokedProxy<RelicInstance>(),
      makeThrowingGetterRecord<RelicInstance>({}, ['active', 'id']),
      ...validRelics,
    ];
    const mixedContent: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        makeRevokedProxy<RelicDef>(),
        makeThrowingGetterRecord<RelicDef>({ id: 'bad_def' }, ['synergyTags']),
        { ...r1, synergyTags: makeRevokedProxy<RelicSynergyTag[]>([]) },
        // Wait: first occurrence of r1.id above has revoked synergyTags, so let's test another tag cleanly:
        ...CONTENT_PACK.relics,
      ],
    };
    expect(() => collectActiveRelicSynergies(mixedRelics, mixedContent)).not.toThrow();

    // Valid pair with unaffected tag still resolves even alongside revoked/throwing entries
    const [c1, c2] = findTwoRelicsForTag('corrode');
    const corrodeRelics: RelicInstance[] = [
      makeRevokedProxy<RelicInstance>(),
      { id: c1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      { id: c2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
    ];
    const corrodeContent: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        makeRevokedProxy<RelicDef>(),
        makeThrowingGetterRecord<RelicDef>({}, ['id', 'synergyTags']),
        c1,
        c2,
      ],
    };
    const res = collectActiveRelicSynergies(corrodeRelics, corrodeContent);
    expect(res.some((s) => s.tag === 'corrode' && s.count === 2 && s.activeTier === 1)).toBe(true);

    // Single-read TOCTOU verification on relic instances and content defs
    const trackedR1 = makeSingleReadTrackedRecord<RelicInstance>({ id: c1.id, active: true });
    const trackedR2 = makeSingleReadTrackedRecord<RelicInstance>({ id: c2.id, active: true });
    const trackedDef1 = makeSingleReadTrackedRecord<RelicDef>({
      id: c1.id,
      synergyTags: ['corrode'],
    });
    const trackedDef2 = makeSingleReadTrackedRecord<RelicDef>({
      id: c2.id,
      synergyTags: ['corrode'],
    });
    const trackedRes = collectActiveRelicSynergies(
      [trackedR1.obj, trackedR2.obj],
      { ...CONTENT_PACK, relics: [trackedDef1.obj, trackedDef2.obj] },
    );
    expect(trackedRes).toEqual([{ tag: 'corrode', count: 2, activeTier: 1, nextThreshold: 3 }]);
    expect(trackedR1.reads['active']).toBe(1);
    expect(trackedR1.reads['id']).toBe(1);
    expect(trackedDef1.reads['id']).toBe(1);
    expect(trackedDef1.reads['synergyTags']).toBe(1);
  });

  it('collectActiveRelicSynergies caps 10M sparse relics, content.relics, and synergyTags in < 50ms', () => {
    const [r1, r2] = findTwoRelicsForTag('ember');
    const [b1, b2] = findTwoRelicsForTag('burst');

    const sparseOwned = new Array<RelicInstance>(10_000_000);
    sparseOwned[0] = { id: r1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
    sparseOwned[1] = { id: r2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
    // Beyond 512 cap -> must be ignored
    sparseOwned[600] = { id: b1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
    sparseOwned[601] = { id: b2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };

    const sparseTags = new Array<RelicSynergyTag>(10_000_000);
    sparseTags[0] = 'ember';
    sparseTags[40] = 'seal'; // beyond 32 cap -> must be ignored

    const sparseContentRelics = new Array<RelicDef>(10_000_000);
    sparseContentRelics[0] = { ...r1, synergyTags: sparseTags };
    sparseContentRelics[1] = { ...r2, synergyTags: sparseTags };
    // Beyond 2048 cap -> must be ignored
    sparseContentRelics[2500] = b1;
    sparseContentRelics[2501] = b2;

    const sparseContent: ContentPack = {
      ...CONTENT_PACK,
      relics: sparseContentRelics,
    };

    const t0 = performance.now();
    const synergies = collectActiveRelicSynergies(sparseOwned, sparseContent);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(50);
    expect(synergies).toEqual([{ tag: 'ember', count: 2, activeTier: 1, nextThreshold: 3 }]);

    // Pure empty 10M sparse arrays also complete in < 50ms
    const emptySparseOwned = new Array<RelicInstance>(10_000_000);
    const emptySparseContent: ContentPack = {
      ...CONTENT_PACK,
      relics: new Array<RelicDef>(10_000_000),
    };
    const t1 = performance.now();
    expect(collectActiveRelicSynergies(emptySparseOwned, emptySparseContent)).toEqual([]);
    expect(performance.now() - t1).toBeLessThan(50);
  });

  it('overlay.update() never throws on revoked Proxy state/content and caps 10M sparse state.relics & eliteTrials in < 50ms', () => {
    const doc = new MockDomDocument();
    const overlay = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });

    try {
      expect(() =>
        overlay.update(makeRevokedProxy<RunState>(), CONTENT_PACK, false),
      ).not.toThrow();
      expect(() =>
        overlay.update(makePendingEliteTrialRun(), makeRevokedProxy<ContentPack>(), false),
      ).not.toThrow();
      expect(() =>
        overlay.update(
          makeThrowingGetterRecord<RunState>(
            {},
            ['phase', 'floor', 'eliteTrialMode', 'relicSynergyMode', 'relics', 'dungeon'],
          ),
          CONTENT_PACK,
          false,
        ),
      ).not.toThrow();

      const base = makePendingEliteTrialRun();
      const sparseTrials = new Array<unknown>(10_000_000);
      sparseTrials[0] = base.dungeon.eliteTrials![0];
      const sparseState = {
        ...base,
        relics: new Array<RelicInstance>(10_000_000),
        dungeon: {
          ...base.dungeon,
          eliteTrials: sparseTrials,
        },
      } as unknown as RunState;

      const t0 = performance.now();
      overlay.update(sparseState, CONTENT_PACK, false);
      expect(performance.now() - t0).toBeLessThan(50);
      expect(overlay.isEliteTrialOpen()).toBe(true);
    } finally {
      overlay.destroy();
    }
  });

  it('mountEliteTrialAndSynergyOverlay rolls back atomically when 2nd appendChild throws (0 leaked children & 0 leaked listeners)', () => {
    const doc = new MockDomDocument();
    let appendCalls = 0;
    const origAppend = doc.root.appendChild.bind(doc.root);
    doc.root.appendChild = (child: MockDomElement): MockDomElement => {
      appendCalls += 1;
      if (appendCalls === 2) {
        throw new Error('second_appendChild_failed');
      }
      return origAppend(child);
    };

    expect(() =>
      mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
        onChooseEliteTrial: () => {},
      }),
    ).toThrow('second_appendChild_failed');

    // Zero leaked DOM nodes in container
    expect(doc.root.children.length).toBe(0);
    // Zero leaked listeners on window or any created button
    expect(doc.defaultView.totalListenerCount()).toBe(0);
    for (const el of doc.createdElements) {
      expect(el.totalListenerCount()).toBe(0);
    }
  });

  it('mountEliteTrialAndSynergyOverlay rolls back DOM & listeners if button addEventListener throws during mount', () => {
    const doc = new MockDomDocument();
    const origCreate = doc.createElement.bind(doc);
    let buttonCount = 0;
    doc.createElement = (tag: string): MockDomElement => {
      const el = origCreate(tag);
      if (tag === 'button') {
        buttonCount += 1;
        if (buttonCount === 2) {
          el.addEventListener = () => {
            throw new Error('leave_listener_attach_failed');
          };
        }
      }
      return el;
    };

    expect(() =>
      mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
        onChooseEliteTrial: () => {},
      }),
    ).toThrow('leave_listener_attach_failed');

    expect(doc.root.children.length).toBe(0);
    expect(doc.defaultView.totalListenerCount()).toBe(0);
    for (const el of doc.createdElements) {
      expect(el.totalListenerCount()).toBe(0);
    }
  });

  it('destroy() completes all cleanup and latches destroyed=true even when removeEventListener and backdrop.remove throw', () => {
    const doc = new MockDomDocument();
    const onChoose = vi.fn();
    const overlay = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: onChoose,
    });

    const pendingState = makePendingEliteTrialRun();
    overlay.update(pendingState, CONTENT_PACK, false);
    expect(overlay.isEliteTrialOpen()).toBe(true);
    expect(doc.root.children.length).toBe(2);
    expect(doc.defaultView.totalListenerCount()).toBe(1);

    const backdrop = doc.root.findByClass('nc-elite-trial-backdrop')!;
    const synergyHost = doc.root.findByClass('nc-relic-synergy-hud')!;
    const acceptBtn = doc.root.findByClass('nc-elite-trial-accept')!;
    const leaveBtn = doc.root.findByClass('nc-elite-trial-leave')!;
    expect(backdrop).not.toBeNull();
    expect(synergyHost).not.toBeNull();

    // Sabotage window.removeEventListener, acceptBtn.removeEventListener, backdrop.remove, and container.removeChild(backdrop)
    doc.defaultView.removeEventListener = () => {
      throw new Error('win_removeEventListener_failed');
    };
    acceptBtn.removeEventListener = () => {
      throw new Error('accept_removeEventListener_failed');
    };
    backdrop.remove = () => {
      throw new Error('backdrop_remove_failed');
    };
    const origRemoveChild = doc.root.removeChild.bind(doc.root);
    doc.root.removeChild = (child: MockDomElement): MockDomElement => {
      if (child === backdrop) {
        throw new Error('backdrop_removeChild_failed');
      }
      return origRemoveChild(child);
    };

    // destroy() must NOT throw, must still detach leaveBtn listener & synergyHost, and latch destroyed=true
    expect(() => overlay.destroy()).not.toThrow();

    expect(leaveBtn.totalListenerCount()).toBe(0);
    expect(doc.root.children.includes(synergyHost)).toBe(false);
    expect(synergyHost.parentNode).toBeNull();
    expect(overlay.isEliteTrialOpen()).toBe(false);

    // Subsequent update() must be a no-op because destroyed=true was latched
    overlay.update(pendingState, CONTENT_PACK, false);
    expect(overlay.isEliteTrialOpen()).toBe(false);

    // Second destroy() is an idempotent no-op
    expect(() => overlay.destroy()).not.toThrow();
  });

  it('destroy() rescues backdrop via parentNode.removeChild when backdrop.remove throws and parent removeChild works', () => {
    const doc = new MockDomDocument();
    const overlay = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    const pendingState = makePendingEliteTrialRun();
    overlay.update(pendingState, CONTENT_PACK, false);

    const backdrop = doc.root.findByClass('nc-elite-trial-backdrop')!;
    const synergyHost = doc.root.findByClass('nc-relic-synergy-hud')!;
    backdrop.remove = () => {
      throw new Error('backdrop_remove_failed_only');
    };

    expect(() => overlay.destroy()).not.toThrow();
    expect(doc.root.children.length).toBe(0);
    expect(doc.root.children.includes(backdrop)).toBe(false);
    expect(doc.root.children.includes(synergyHost)).toBe(false);
    expect(overlay.isEliteTrialOpen()).toBe(false);
  });
});

// =============================================================================
// R2 Red-Team Review c917cbe6 Regressions (P1-1, P1-2, P1-3, P2-1)
// =============================================================================

describe('R2 Red-Team c917cbe6 regressions ([P1-1], [P1-2], [P1-3], [P2-1])', () => {
  it('[P1-1 Repro A] blocks Proxy TOCTOU startedAtMs flip so schema-invalid state can never enter CANONICAL_FUNNEL_STATES', () => {
    const sampleRun = makeSampleRun(15910);
    const validMilestone = {
      reachedAtMs: 1_000,
      elapsedFromStartMs: 0,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
      detail: `seed:${sampleRun.seed}`,
    };

    const makeFlippingStartedAtProxy = (): {
      readonly proxy: OnboardingFunnelState;
      readonly getStartedAtReads: () => number;
    } => {
      let startedAtReads = 0;
      const backing = {
        schemaVersion: 1 as const,
        startedAtMs: 1_000,
        runsObserved: 1,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones: {
          run1_started: { ...validMilestone },
        },
      };
      const proxy = new Proxy(backing, {
        get(target, prop, receiver) {
          if (prop === 'startedAtMs') {
            startedAtReads += 1;
            return startedAtReads === 1 ? 1_000 : null;
          }
          return Reflect.get(target, prop, receiver);
        },
      }) as unknown as OnboardingFunnelState;
      return { proxy, getStartedAtReads: () => startedAtReads };
    };

    // 1. observeRunStartForFunnel (second night start)
    const p1 = makeFlippingStartedAtProxy();
    const resStart = observeRunStartForFunnel(p1.proxy, sampleRun, 1, 5_000);
    expect(p1.getStartedAtReads()).toBe(1);
    expect(resStart.startedAtMs).toBe(1_000);
    expect(resStart.milestones.run1_started).toBeDefined();
    expect(resStart.milestones.second_night_started).toBeDefined();
    expect(Object.isFrozen(resStart)).toBe(true);
    const storage1 = makeMemoryStorage();
    expect(saveOnboardingFunnel(resStart, storage1)).toBe(true);
    expect(loadOnboardingFunnel(storage1).startedAtMs).toBe(1_000);

    // 2. recordFunnelMilestone
    const p2 = makeFlippingStartedAtProxy();
    const resRec = recordFunnelMilestone(p2.proxy, 'first_move', {
      nowMs: 2_500,
      floor: 1,
      stepsTaken: 1,
    });
    expect(p2.getStartedAtReads()).toBe(1);
    expect(resRec.startedAtMs).toBe(1_000);
    expect(resRec.milestones.first_move?.elapsedFromStartMs).toBe(1_500);

    // 3. observeRunStepForFunnel (mutation path: first_move)
    const p3 = makeFlippingStartedAtProxy();
    const movedRun = {
      ...sampleRun,
      stats: { ...sampleRun.stats, stepsTaken: 1 },
      lastEvents: [{ type: 'moved', to: { x: 1, y: 1 } }],
    } as unknown as RunState;
    const resStep = observeRunStepForFunnel(p3.proxy, sampleRun, movedRun, 3_000);
    expect(p3.getStartedAtReads()).toBe(1);
    expect(resStep.startedAtMs).toBe(1_000);
    expect(resStep.milestones.first_move).toBeDefined();

    // 4. observeBaseCampVisitForFunnel
    const p4 = makeFlippingStartedAtProxy();
    const resCamp = observeBaseCampVisitForFunnel(p4.proxy, 1, 4_000);
    expect(p4.getStartedAtReads()).toBe(1);
    expect(resCamp.startedAtMs).toBe(1_000);
    expect(resCamp.milestones.first_basecamp_visited).toBeDefined();
  });

  it('[P1-1 Repro B] blocks non-enumerable milestone bypass on both no-op and mutating funnel entry points', () => {
    const sampleRun = makeSampleRun(15911);
    const hiddenMilestone = {
      reachedAtMs: 1_000,
      elapsedFromStartMs: 0,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
      detail: 'seed:15911',
    };

    const makeHiddenMilestoneFunnel = (): OnboardingFunnelState => {
      const milestones: Record<string, unknown> = {};
      Object.defineProperty(milestones, 'run1_started', {
        value: hiddenMilestone,
        enumerable: false,
        writable: true,
        configurable: true,
      });
      return {
        schemaVersion: 1,
        startedAtMs: null,
        runsObserved: 0,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones,
      } as unknown as OnboardingFunnelState;
    };

    // No-op observeRunStepForFunnel MUST reject canonical passthrough (returns fresh frozen snapshot, not poisoned obj)
    const poisonedNoop = makeHiddenMilestoneFunnel();
    const resNoop = observeRunStepForFunnel(poisonedNoop, sampleRun, sampleRun, 2_000);
    expect(resNoop).not.toBe(poisonedNoop);
    expect(Object.isFrozen(resNoop)).toBe(true);
    expect(resNoop.startedAtMs).toBeNull();
    expect(resNoop.milestones.run1_started).toBeUndefined();

    // Mutating recordFunnelMilestone MUST NOT copy hidden non-enumerable milestone and MUST set valid startedAtMs
    const poisonedRec = makeHiddenMilestoneFunnel();
    const resRec = recordFunnelMilestone(poisonedRec, 'first_move', {
      nowMs: 2_500,
      floor: 1,
      stepsTaken: 1,
    });
    expect(resRec.milestones.run1_started).toBeUndefined();
    expect(resRec.milestones.first_move).toBeDefined();
    expect(resRec.startedAtMs).toBe(2_500);
    const storage = makeMemoryStorage();
    expect(saveOnboardingFunnel(resRec, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage).startedAtMs).toBe(2_500);

    // observeRunStartForFunnel must treat hidden run1_started as absent and record cleanly with valid startedAtMs
    const poisonedStart = makeHiddenMilestoneFunnel();
    const resStart = observeRunStartForFunnel(poisonedStart, sampleRun, 0, 3_000);
    expect(resStart.startedAtMs).toBe(3_000);
    expect(resStart.milestones.run1_started?.reachedAtMs).toBe(3_000);
    expect(saveOnboardingFunnel(resStart, storage)).toBe(true);
  });

  it('[P1-1 Repro C] never invokes non-enumerable milestone detail getter and reads enumerable detail getter strictly once', () => {
    const sampleRun = makeSampleRun(15912);
    let nonEnumDetailReads = 0;
    const milestoneWithNonEnumDetail: Record<string, unknown> = {
      reachedAtMs: 1_000,
      elapsedFromStartMs: 0,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
    };
    Object.defineProperty(milestoneWithNonEnumDetail, 'detail', {
      enumerable: false,
      configurable: true,
      get() {
        nonEnumDetailReads += 1;
        return 'hidden_detail';
      },
    });

    const funnelWithNonEnumDetail = {
      schemaVersion: 1,
      startedAtMs: 1_000,
      runsObserved: 1,
      firstRunOutcome: null,
      firstRunFloorReached: null,
      firstRunDeathCause: null,
      milestones: {
        run1_started: milestoneWithNonEnumDetail,
      },
    } as unknown as OnboardingFunnelState;

    const resStep = observeRunStepForFunnel(funnelWithNonEnumDetail, sampleRun, sampleRun, 2_000);
    expect(resStep).not.toBe(funnelWithNonEnumDetail);
    expect(nonEnumDetailReads).toBe(0);
    expect(resStep.milestones.run1_started?.detail).toBeUndefined();

    const storage = makeMemoryStorage();
    expect(saveOnboardingFunnel(funnelWithNonEnumDetail, storage)).toBe(true);
    expect(nonEnumDetailReads).toBe(0);

    const summary = summarizeOnboardingFunnel(funnelWithNonEnumDetail);
    expect(summary.completedCount).toBe(1);
    expect(nonEnumDetailReads).toBe(0);

    // Enumerable detail getter on a non-canonical funnel (runsObserved: -1) is read strictly ONCE
    let enumDetailReads = 0;
    const milestoneWithEnumDetail: Record<string, unknown> = {
      reachedAtMs: 1_000,
      elapsedFromStartMs: 0,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
    };
    Object.defineProperty(milestoneWithEnumDetail, 'detail', {
      enumerable: true,
      configurable: true,
      get() {
        enumDetailReads += 1;
        return 'enum_detail';
      },
    });
    const nonCanonicalFunnel = {
      schemaVersion: 1,
      startedAtMs: 1_000,
      runsObserved: -1,
      firstRunOutcome: null,
      firstRunFloorReached: null,
      firstRunDeathCause: null,
      milestones: {
        run1_started: milestoneWithEnumDetail,
      },
    } as unknown as OnboardingFunnelState;

    const healed = observeRunStepForFunnel(nonCanonicalFunnel, sampleRun, sampleRun, 2_000);
    expect(enumDetailReads).toBe(1);
    expect(healed.milestones.run1_started?.detail).toBe('enum_detail');
    expect(healed.runsObserved).toBe(0);
  });

  it('[P1-2] update() performs single-read on RunState/relics, blocks TOCTOU phase/relics flip, and recovers after revoked content', () => {
    const [r1, r2] = findTwoRelicsForTag('ember');
    const base = makePendingEliteTrialRun(15913);

    // 1. Single-read RunState + single-read relic instances (throws if ANY key is read > 1 time)
    const doc1 = new MockDomDocument();
    const overlay1 = mountEliteTrialAndSynergyOverlay(doc1.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    try {
      const trackedR1 = makeSingleReadTrackedRecord<RelicInstance>({ id: r1.id, active: true });
      const trackedR2 = makeSingleReadTrackedRecord<RelicInstance>({ id: r2.id, active: true });
      const trackedBattleState = makeSingleReadTrackedRecord<RunState>({
        phase: 'battle',
        floor: 2,
        eliteTrialMode: true,
        pendingEliteTrialId: null,
        relicSynergyMode: true,
        relics: [trackedR1.obj, trackedR2.obj],
        dungeon: base.dungeon,
      });

      expect(() =>
        overlay1.update(trackedBattleState.obj, CONTENT_PACK, false),
      ).not.toThrow();

      expect(trackedBattleState.reads['phase']).toBe(1);
      expect(trackedBattleState.reads['relics']).toBe(1);
      expect(trackedR1.reads['active']).toBe(1);
      expect(trackedR1.reads['id']).toBe(1);
      expect(trackedR2.reads['active']).toBe(1);
      expect(trackedR2.reads['id']).toBe(1);

      const synergyHost = doc1.root.findByClass('nc-relic-synergy-hud')!;
      expect(synergyHost.getAttribute('data-relic-synergy-hud')).toBe('active');
      expect(synergyHost.style['top']).toBe('62px');
      expect(synergyHost.style['bottom']).toBe('auto');
    } finally {
      overlay1.destroy();
    }

    // 2. TOCTOU phase & relics flip between 1st and 2nd read
    const doc2 = new MockDomDocument();
    const overlay2 = mountEliteTrialAndSynergyOverlay(doc2.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    try {
      let phaseReads = 0;
      let relicsReads = 0;
      const toctouState = new Proxy(
        {
          ...base,
          phase: 'explore',
          relics: [
            { id: r1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
            { id: r2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          ],
        },
        {
          get(target, prop, receiver) {
            if (prop === 'phase') {
              phaseReads += 1;
              return phaseReads === 1 ? 'explore' : 'battle';
            }
            if (prop === 'relics') {
              relicsReads += 1;
              return relicsReads === 1 ? target.relics : [];
            }
            return Reflect.get(target, prop, receiver);
          },
        },
      ) as unknown as RunState;

      overlay2.update(toctouState, CONTENT_PACK, false);
      expect(phaseReads).toBe(1);
      expect(relicsReads).toBe(1);
      expect(overlay2.isEliteTrialOpen()).toBe(true);
      const synergyHost = doc2.root.findByClass('nc-relic-synergy-hud')!;
      expect(synergyHost.getAttribute('data-relic-synergy-hud')).toBe('active');
      // Must retain 'explore' bottom positioning (118px), never flipped to 'battle' (62px)
      expect(synergyHost.style['bottom']).toBe('118px');
      expect(synergyHost.style['top']).toBe('auto');
    } finally {
      overlay2.destroy();
    }

    // 3. Revoked content followed by valid CONTENT_PACK with identical RunState must recover!
    const doc3 = new MockDomDocument();
    const overlay3 = mountEliteTrialAndSynergyOverlay(doc3.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    try {
      const stateWithRelics: RunState = {
        ...base,
        pendingEliteTrialId: undefined,
        relics: [
          { id: r1.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: r2.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      };
      const synergyHost = doc3.root.findByClass('nc-relic-synergy-hud')!;

      overlay3.update(stateWithRelics, makeRevokedProxy<ContentPack>(), false);
      expect(synergyHost.getAttribute('data-relic-synergy-hud')).toBe('empty');

      // Same state reference, now with valid CONTENT_PACK -> cache MUST invalidate & render active chips
      overlay3.update(stateWithRelics, CONTENT_PACK, false);
      expect(synergyHost.getAttribute('data-relic-synergy-hud')).toBe('active');
      expect(synergyHost.findByClass('nc-relic-synergy-chip')).not.toBeNull();
    } finally {
      overlay3.destroy();
    }
  });

  it('[P1-3] destroy() neither throws nor leaks synergyHost when backdrop.remove AND container.removeChild getter throw', () => {
    const doc = new MockDomDocument();
    const overlay = mountEliteTrialAndSynergyOverlay(doc.root as unknown as HTMLElement, {
      onChooseEliteTrial: () => {},
    });
    const pendingState = makePendingEliteTrialRun(15914);
    overlay.update(pendingState, CONTENT_PACK, false);

    const backdrop = doc.root.findByClass('nc-elite-trial-backdrop')!;
    const synergyHost = doc.root.findByClass('nc-relic-synergy-hud')!;

    // Simulate native Element.prototype.remove() on synergyHost (unlinks internally without calling JS container.removeChild)
    synergyHost.remove = () => {
      const idx = doc.root.children.indexOf(synergyHost);
      if (idx >= 0) {
        doc.root.children.splice(idx, 1);
      }
      synergyHost.parentNode = null;
    };

    // Sabotage BOTH backdrop.remove AND a throwing getter on container.removeChild
    backdrop.remove = () => {
      throw new Error('backdrop_remove_failed');
    };
    Object.defineProperty(doc.root, 'removeChild', {
      configurable: true,
      get() {
        throw new Error('hostile_removeChild_getter');
      },
    });

    expect(() => overlay.destroy()).not.toThrow();
    expect(doc.root.children.includes(synergyHost)).toBe(false);
    expect(synergyHost.parentNode).toBeNull();
    expect(overlay.isEliteTrialOpen()).toBe(false);

    // Latched destroyed=true -> subsequent update is a no-op
    overlay.update(pendingState, CONTENT_PACK, false);
    expect(overlay.isEliteTrialOpen()).toBe(false);
  });

  it('[P2-1] mountEliteTrialAndSynergyOverlay handles throwing doc.createElement getter & observeRunStepForFunnel avoids double event/party/battle reads', () => {
    // 1. mountEliteTrialAndSynergyOverlay with revoked ownerDocument and throwing createElement getter
    const containerWithRevokedDoc = {
      ownerDocument: makeRevokedProxy<Document>(),
    } as unknown as HTMLElement;
    const noopCtrl1 = mountEliteTrialAndSynergyOverlay(containerWithRevokedDoc, {
      onChooseEliteTrial: () => {},
    });
    expect(noopCtrl1.isEliteTrialOpen()).toBe(false);
    expect(() => noopCtrl1.update(null, CONTENT_PACK, false)).not.toThrow();
    expect(() => noopCtrl1.destroy()).not.toThrow();

    const docWithThrowingCreateEl: Record<string, unknown> = { defaultView: null };
    Object.defineProperty(docWithThrowingCreateEl, 'createElement', {
      enumerable: true,
      configurable: true,
      get() {
        throw new Error('hostile_createElement_getter');
      },
    });
    const noopCtrl2 = mountEliteTrialAndSynergyOverlay(
      { ownerDocument: docWithThrowingCreateEl } as unknown as HTMLElement,
      { onChooseEliteTrial: () => {} },
    );
    expect(noopCtrl2.isEliteTrialOpen()).toBe(false);

    // 2. observeRunStepForFunnel single-read on lastEvents[i], ev.type, party, battle, party.members, battle.enemies
    const baseRun = makeSampleRun(15915);
    const funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), baseRun, 0, 1_000);
    const allyUid = baseRun.party.members[0]!.uid;

    const trackedEv0 = makeSingleReadTrackedRecord({
      type: 'attack_resolved',
      actorUid: allyUid,
      targetUid: 'enemy_r2',
      skillId: 'echo_strike',
      damage: 12,
      blockedByShield: 0,
    });
    const trackedEv1 = makeSingleReadTrackedRecord({
      type: 'weakness_applied',
      targetUid: 'enemy_r2',
    });

    const eventsReadCounts: number[] = [0, 0];
    const trackedEvents: unknown[] = [];
    Object.defineProperty(trackedEvents, 0, {
      enumerable: true,
      configurable: true,
      get() {
        eventsReadCounts[0] = (eventsReadCounts[0] ?? 0) + 1;
        if (eventsReadCounts[0]! > 1) {
          throw new Error('double_read_events_0');
        }
        return trackedEv0.obj;
      },
    });
    Object.defineProperty(trackedEvents, 1, {
      enumerable: true,
      configurable: true,
      get() {
        eventsReadCounts[1] = (eventsReadCounts[1] ?? 0) + 1;
        if (eventsReadCounts[1]! > 1) {
          throw new Error('double_read_events_1');
        }
        return trackedEv1.obj;
      },
    });

    const trackedPrevParty = makeSingleReadTrackedRecord({
      activeIndex: 0,
      members: baseRun.party.members,
    });
    const trackedNextParty = makeSingleReadTrackedRecord({
      activeIndex: 0,
      members: baseRun.party.members,
    });
    const trackedPrevBattle = makeSingleReadTrackedRecord({
      turn: 1,
      isBoss: false,
      bossState: null,
      enemies: [{ uid: 'enemy_r2', hp: 20, weakness: 0, spd: 5, hostility: 10 }],
      pactFactors: { weakness: 0 },
      skillCooldowns: {},
    });
    const trackedNextBattle = makeSingleReadTrackedRecord({
      turn: 2,
      isBoss: false,
      bossState: null,
      enemies: [{ uid: 'enemy_r2', hp: 8, weakness: 1, spd: 5, hostility: 10 }],
      pactFactors: { weakness: 1 },
      skillCooldowns: {},
    });

    const prevState = makeSingleReadTrackedRecord<RunState>({
      seed: baseRun.seed,
      tick: 1,
      floor: 1,
      phase: 'battle',
      stats: baseRun.stats,
      party: trackedPrevParty.obj,
      battle: trackedPrevBattle.obj,
      relics: [],
      startingRelicIds: [],
    });
    const nextState = makeSingleReadTrackedRecord<RunState>({
      seed: baseRun.seed,
      tick: 2,
      floor: 1,
      phase: 'battle',
      stats: { ...baseRun.stats, damageDealt: 12 },
      party: trackedNextParty.obj,
      battle: trackedNextBattle.obj,
      lastEvents: trackedEvents,
      relics: [],
      startingRelicIds: [],
      pendingShrineOffer: null,
    });

    const afterStep = observeRunStepForFunnel(funnel, prevState.obj, nextState.obj, 2_500);
    expect(eventsReadCounts).toEqual([1, 1]);
    expect(trackedEv0.reads['type']).toBe(1);
    expect(trackedEv1.reads['type']).toBe(1);
    expect(prevState.reads['party']).toBe(1);
    expect(nextState.reads['party']).toBe(1);
    expect(prevState.reads['battle']).toBe(1);
    expect(nextState.reads['battle']).toBe(1);
    expect(trackedPrevParty.reads['members']).toBe(1);
    expect(trackedNextParty.reads['members']).toBe(1);
    expect(trackedPrevBattle.reads['enemies']).toBe(1);
    expect(trackedNextBattle.reads['enemies']).toBe(1);
    expect(afterStep.milestones.first_skill_cast).toBeDefined();
    expect(afterStep.milestones.first_weakness_applied).toBeDefined();
  });
});
