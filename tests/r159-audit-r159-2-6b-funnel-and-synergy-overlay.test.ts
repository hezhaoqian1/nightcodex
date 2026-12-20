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
