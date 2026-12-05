import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => null,
          refresh: () => {},
        }),
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        once: () => {},
        off: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  ExploreScene,
  resolveDuplicateAwarePactReplaceSlot,
} from '../src/scenes/ExploreScene';
import { resolveRecommendedPactReplaceSlot } from '../src/scenes/sceneHelpers';
import {
  createRun,
  type CreatureInstance,
  type Input,
  type Rarity,
  type RunState,
} from '../src/sim/index';
import type { PactReplaceRequest } from '../src/ui/pactReplaceModal';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM Harness for ExploreScene.requestAttemptPact()
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, false);
      }
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

const ENV_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface TestEnv {
  readonly host: FakeElement;
  restore(): void;
}

function installTestEnv(search = ''): TestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ENV_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const windowListeners: ListenerEntry[] = [];
  const doc = {
    body: host,
    activeElement: null as unknown,
    visibilityState: 'visible',
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const win = {
    location: { search },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
  };
  const ls = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => {
      storage.set(k, v);
    },
    removeItem: (k: string) => {
      storage.delete(k);
    },
    clear: () => storage.clear(),
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { value: ls, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    restore(): void {
      for (const key of ENV_GLOBALS) {
        const desc = prev.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

const SPECIES_RARITY_RECORD: Readonly<Record<string, Rarity | undefined>> = Object.fromEntries(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.rarity]),
);

const SPECIES_RARITY_MAP: ReadonlyMap<string, Rarity> = new Map(
  CONTENT_PACK.species.map((sp) => [sp.id, sp.rarity]),
);

function makeCreature(
  speciesId: string,
  uid: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown test species: ${speciesId}`);
  }
  const maxHp = overrides.maxHp ?? sp.baseStats.maxHp;
  const hp = overrides.hp ?? maxHp;
  return {
    uid,
    speciesId: sp.id,
    element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan,
    row: overrides.row ?? 'back',
    level: overrides.level ?? 2,
    hp,
    maxHp,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? sp.baseStats.atk,
    def: overrides.def ?? sp.baseStats.def,
    spd: overrides.spd ?? sp.baseStats.spd,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 3,
    weakness: overrides.weakness ?? 1,
    hostility: overrides.hostility ?? 5,
    affixes: overrides.affixes ?? [],
    skillIds: overrides.skillIds ?? [...sp.skillIds],
    statuses: overrides.statuses ?? [],
  };
}

function makeBattleRunState(options: {
  readonly seed: number;
  readonly members: readonly (CreatureInstance | null)[];
  readonly activeIndex: number;
  readonly enemies: readonly CreatureInstance[];
}): RunState {
  const base = createRun(options.seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const firstEnemy = options.enemies[0]!;
  return {
    ...base,
    phase: 'battle',
    party: {
      ...base.party,
      maxSize: 3,
      activeIndex: options.activeIndex,
      members: options.members as unknown as readonly CreatureInstance[],
    },
    battle: {
      encounterId: `enc_r53_${options.seed}`,
      isBoss: false,
      turn: 1,
      awaitingAction: 'player',
      enemies: options.enemies,
      enemyIntents: [],
      pactTargetUid: firstEnemy.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      skillCooldowns: {},
      pactFactors: {
        weakness: 1,
        sameClanCount: 0,
        hostility: 5,
        chanceBp: 7200,
        breakdown: {
          baseBp: 5000,
          weaknessBp: 800,
          sameClanBp: 0,
          hostilityPenaltyBp: 250,
        },
        bondCondition: null,
        conditionMet: true,
      },
    },
  };
}

interface ExploreSceneInternals {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  pactReplaceModal: {
    open(req: PactReplaceRequest): void;
    isOpen(): boolean;
    close(): void;
    destroy(): void;
  } | null;
  refreshViewModel(): void;
  dispatch(input: Input): void;
  requestAttemptPact(options?: { readonly codexOnly?: boolean }): void;
}

// =============================================================================
// Unit Tests: resolveDuplicateAwarePactReplaceSlot
// =============================================================================

describe('R53 Duplicate-Species Smart Pact Replacement Recommendation', () => {
  it('1. Exact R52 scenario: [檐鸣兽(active), 苔蚀兽(bench 1, full HP), 烛烬兽(bench 2, low HP)] pacting wild 苔蚀兽 -> recommends slot 1 (苔蚀兽), protecting sole Fire DPS 烛烬兽', () => {
    const members = [
      makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 }),
      makeCreature('corrode_moss', 'ally_1', { row: 'back', hp: 84, maxHp: 84 }),
      makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 18, maxHp: 84 }),
    ];

    // Baseline helper without species awareness previously picked low-HP Fire DPS slot 2
    expect(resolveRecommendedPactReplaceSlot(members, 0, SPECIES_RARITY_MAP)).toBe(2);

    // Duplicate-aware helper recommends duplicate bench slot 1 (both Record & Map inputs)
    expect(
      resolveDuplicateAwarePactReplaceSlot(members, 0, SPECIES_RARITY_RECORD, 'corrode_moss'),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(members, 0, SPECIES_RARITY_MAP, 'corrode_moss'),
    ).toBe(1);
  });

  it('2. Exact R51 scenario: [檐鸣兽(active), 苔蚀兽(bench 1, fainted), 烛烬兽(bench 2, alive)] pacting wild 烛烬兽 -> recommends duplicate slot 2 (烛烬兽) instead of overwriting fainted Wood 苔蚀兽', () => {
    const members = [
      makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 70, maxHp: 78 }),
      makeCreature('corrode_moss', 'ally_1', { row: 'back', hp: 0, maxHp: 84 }),
      makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 84, maxHp: 84 }),
    ];

    // Baseline helper picked fainted Wood slot 1 (creating 2× 烛烬兽)
    expect(resolveRecommendedPactReplaceSlot(members, 0, SPECIES_RARITY_MAP)).toBe(1);

    // Duplicate-aware helper recommends duplicate slot 2 (烛烬兽)
    expect(
      resolveDuplicateAwarePactReplaceSlot(members, 0, SPECIES_RARITY_RECORD, 'ember_candle'),
    ).toBe(2);
    expect(
      resolveDuplicateAwarePactReplaceSlot(members, 0, SPECIES_RARITY_MAP, 'ember_candle'),
    ).toBe(2);
  });

  it('3. Living active is the duplicate: NEVER recommends living active slot 0; falls back cleanly to resolveRecommendedPactReplaceSlot', () => {
    const members = [
      makeCreature('corrode_moss', 'ally_0', { row: 'front', hp: 84, maxHp: 84 }),
      makeCreature('echo_eave', 'ally_1', { row: 'back', hp: 78, maxHp: 78 }),
      makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 20, maxHp: 84 }),
    ];

    const fallback = resolveRecommendedPactReplaceSlot(members, 0, SPECIES_RARITY_MAP);
    expect(fallback).toBe(2);

    const recommended = resolveDuplicateAwarePactReplaceSlot(
      members,
      0,
      SPECIES_RARITY_RECORD,
      'corrode_moss',
    );
    expect(recommended).not.toBe(0);
    expect(recommended).toBe(fallback);

    // If active duplicate is FAINTED (hp <= 0), it is non-living-active and IS eligible
    const faintedActiveDup = [
      makeCreature('corrode_moss', 'ally_0', { row: 'front', hp: 0, maxHp: 84 }),
      makeCreature('echo_eave', 'ally_1', { row: 'back', hp: 78, maxHp: 78 }),
      makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 20, maxHp: 84 }),
    ];
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        faintedActiveDup,
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(0);
  });

  it('4. Sparse full party [null, m1(active), dupM2, otherM3] returns exact raw sim index 2 (never shifted)', () => {
    const members = [
      null,
      makeCreature('echo_eave', 'ally_1', { row: 'front', hp: 78, maxHp: 78 }),
      makeCreature('corrode_moss', 'ally_2', { row: 'back', hp: 84, maxHp: 84 }),
      makeCreature('ember_candle', 'ally_3', { row: 'back', hp: 10, maxHp: 84 }),
    ];

    expect(
      resolveDuplicateAwarePactReplaceSlot(members, 1, SPECIES_RARITY_RECORD, 'corrode_moss'),
    ).toBe(2);

    // Middle null hole [dupM0, null, activeM2, faintedOtherM3] -> returns exact raw sim index 0
    const midHoleMembers = [
      makeCreature('corrode_moss', 'ally_0', { row: 'back', hp: 84, maxHp: 84 }),
      null,
      makeCreature('echo_eave', 'ally_2', { row: 'front', hp: 78, maxHp: 78 }),
      makeCreature('ember_candle', 'ally_3', { row: 'back', hp: 0, maxHp: 84 }),
    ];
    expect(
      resolveDuplicateAwarePactReplaceSlot(midHoleMembers, 2, SPECIES_RARITY_RECORD, 'corrode_moss'),
    ).toBe(0);
  });

  it('5. Multiple duplicates on bench: fainted > lower HP% (exact integer cross-multiplication) > higher slot index, plus NaN/non-finite safety', () => {
    const active = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 });

    // 5a. Fainted duplicate beats living duplicate regardless of slot order
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_fainted', { hp: 0, maxHp: 84 }),
          makeCreature('corrode_moss', 'dup_low', { hp: 5, maxHp: 84 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_low', { hp: 5, maxHp: 84 }),
          makeCreature('corrode_moss', 'dup_fainted', { hp: 0, maxHp: 84 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);

    // 5b. Lower HP ratio via exact integer cross-multiplication (3333/10000 < 1/3 -> 3333*3 = 9999 < 10000)
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_a', { hp: 3333, maxHp: 10000 }),
          makeCreature('corrode_moss', 'dup_b', { hp: 1, maxHp: 3 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_b', { hp: 1, maxHp: 3 }),
          makeCreature('corrode_moss', 'dup_a', { hp: 3333, maxHp: 10000 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);

    // 5c. Exact HP ratio tie -> higher slotIndex wins (bench slot 2 over slot 1)
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_1', { hp: 1, maxHp: 2 }),
          makeCreature('corrode_moss', 'dup_2', { hp: 50, maxHp: 100 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_f1', { hp: 0, maxHp: 84 }),
          makeCreature('corrode_moss', 'dup_f2', { hp: 0, maxHp: 84 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);

    // 5d. Non-finite / NaN hp & maxHp handled safely without NaN propagation
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_nan_hp', { hp: Number.NaN, maxHp: 84 }),
          makeCreature('corrode_moss', 'dup_living', { hp: 10, maxHp: 84 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_bad_max', { hp: 1, maxHp: Number.NaN }),
          makeCreature('corrode_moss', 'dup_half', { hp: 50, maxHp: 100 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);
  });

  it('5b. BigInt cross-multiplication prevents float64 precision loss within MAX_BOUNDED_UNIT_STAT (99_999_998/99_999_999 vs 99_999_999/100_000_000)', () => {
    const active = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 });
    // 99_999_998 * 100_000_000 = 9999999800000000n < 99_999_999 * 99_999_999 = 9999999800000001n
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_hi_lower', { hp: 99_999_998, maxHp: 99_999_999 }),
          makeCreature('corrode_moss', 'dup_hi_higher', { hp: 99_999_999, maxHp: 100_000_000 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_hi_higher', { hp: 99_999_999, maxHp: 100_000_000 }),
          makeCreature('corrode_moss', 'dup_hi_lower', { hp: 99_999_998, maxHp: 99_999_999 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);
  });

  it('5c. BigInt cross-multiplication prevents float64 overflow to Infinity === Infinity (1e160/2e160 vs 1e160/1e160)', () => {
    const active = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 });
    // 1e160/2e160 (50%) < 1e160/1e160 (100%)
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_huge_half', { hp: 1e160, maxHp: 2e160 }),
          makeCreature('corrode_moss', 'dup_huge_full', { hp: 1e160, maxHp: 1e160 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(1);
    expect(
      resolveDuplicateAwarePactReplaceSlot(
        [
          active,
          makeCreature('corrode_moss', 'dup_huge_full', { hp: 1e160, maxHp: 1e160 }),
          makeCreature('corrode_moss', 'dup_huge_half', { hp: 1e160, maxHp: 2e160 }),
        ],
        0,
        SPECIES_RARITY_RECORD,
        'corrode_moss',
      ),
    ).toBe(2);
  });

  it('6. Non-duplicate target species or empty/null targetSpeciesId delegates 100% identically to resolveRecommendedPactReplaceSlot', () => {
    const rareSpecies = CONTENT_PACK.species.find((s) => s.rarity === 'rare')!;
    const uncommonSpecies = CONTENT_PACK.species.find((s) => s.rarity === 'uncommon')!;

    const cases: Array<{
      readonly name: string;
      readonly members: readonly CreatureInstance[];
      readonly activeIndex: number;
      readonly targetSpeciesId?: string | null;
    }> = [
      {
        name: 'non-duplicate with low-HP bench',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature('corrode_moss', 'a1', { row: 'back', hp: 84, maxHp: 84 }),
          makeCreature('ember_candle', 'a2', { row: 'back', hp: 15, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'seal_stele',
      },
      {
        name: 'non-duplicate with fainted bench',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature('corrode_moss', 'a1', { row: 'back', hp: 0, maxHp: 84 }),
          makeCreature('ember_candle', 'a2', { row: 'back', hp: 84, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'seal_stele',
      },
      {
        name: 'non-duplicate with rarity difference (common < uncommon < rare)',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature(uncommonSpecies.id, 'a1', { row: 'back', hp: 10, maxHp: 100 }),
          makeCreature(rareSpecies.id, 'a2', { row: 'back', hp: 5, maxHp: 100 }),
        ],
        activeIndex: 0,
        targetSpeciesId: 'seal_stele',
      },
      {
        name: 'omitted targetSpeciesId (undefined)',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature('corrode_moss', 'a1', { row: 'back', hp: 84, maxHp: 84 }),
          makeCreature('ember_candle', 'a2', { row: 'back', hp: 84, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: undefined,
      },
      {
        name: 'null targetSpeciesId',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature('corrode_moss', 'a1', { row: 'back', hp: 20, maxHp: 84 }),
          makeCreature('ember_candle', 'a2', { row: 'back', hp: 84, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: null,
      },
      {
        name: 'whitespace-only targetSpeciesId',
        members: [
          makeCreature('echo_eave', 'a0', { row: 'front', hp: 78, maxHp: 78 }),
          makeCreature('corrode_moss', 'a1', { row: 'back', hp: 20, maxHp: 84 }),
          makeCreature('ember_candle', 'a2', { row: 'back', hp: 84, maxHp: 84 }),
        ],
        activeIndex: 0,
        targetSpeciesId: '   ',
      },
    ];

    for (const tc of cases) {
      const expected = resolveRecommendedPactReplaceSlot(
        tc.members,
        tc.activeIndex,
        SPECIES_RARITY_MAP,
      );
      expect(
        resolveDuplicateAwarePactReplaceSlot(
          tc.members,
          tc.activeIndex,
          SPECIES_RARITY_RECORD,
          tc.targetSpeciesId,
        ),
        tc.name,
      ).toBe(expected);
      expect(
        resolveDuplicateAwarePactReplaceSlot(
          tc.members,
          tc.activeIndex,
          SPECIES_RARITY_MAP,
          tc.targetSpeciesId,
        ),
        `${tc.name} (Map lookup)`,
      ).toBe(expected);
    }
  });
});

// =============================================================================
// Integration Tests: Real ExploreScene.requestAttemptPact() Wiring
// =============================================================================

describe('R53 ExploreScene.requestAttemptPact() duplicate-aware recommendation integration', () => {
  let activeEnv: TestEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('R52 live scenario in ExploreScene: recommends bench duplicate 苔蚀兽 (slot 1) instead of low-HP 烛烬兽 (slot 2)', () => {
    activeEnv = installTestEnv('?new=1&seed=53001');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const m0 = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 });
      const m1 = makeCreature('corrode_moss', 'ally_1', { row: 'back', hp: 84, maxHp: 84 });
      const m2 = makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 16, maxHp: 84 });
      const wildMoss = makeCreature('corrode_moss', 'foe_moss', { row: 'front', hp: 40, maxHp: 84 });

      scene.runState = makeBattleRunState({
        seed: 53001,
        members: [m0, m1, m2],
        activeIndex: 0,
        enemies: [wildMoss],
      });
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      let capturedRequest: PactReplaceRequest | null = null;
      vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequest = req;
      });
      const dispatchSpy = vi.spyOn(scene, 'dispatch').mockImplementation(() => {});

      scene.requestAttemptPact();
      expect(dispatchSpy).not.toHaveBeenCalled();
      expect(capturedRequest).not.toBeNull();

      const req = capturedRequest!;
      expect(req.targetSpeciesId).toBe('corrode_moss');
      expect(req.recommendedSlotIndex).toBe(1);
      expect(req.slots.map((s) => s.slotIndex)).toEqual([0, 1, 2]);
      expect(req.slots[0]!.isLivingActive).toBe(true);
      expect(req.slots[0]!.isRecommended).toBe(false);
      expect(req.slots[1]!.unit.speciesId).toBe('corrode_moss');
      expect(req.slots[1]!.isRecommended).toBe(true);
      expect(req.slots[2]!.unit.speciesId).toBe('ember_candle');
      expect(req.slots[2]!.isRecommended).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('R51 live scenario in ExploreScene: recommends bench duplicate 烛烬兽 (slot 2) instead of fainted 苔蚀兽 (slot 1)', () => {
    activeEnv = installTestEnv('?new=1&seed=53002');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const m0 = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 70, maxHp: 78 });
      const m1 = makeCreature('corrode_moss', 'ally_1', { row: 'back', hp: 0, maxHp: 84 });
      const m2 = makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 84, maxHp: 84 });
      const wildEmber = makeCreature('ember_candle', 'foe_ember', { row: 'front', hp: 42, maxHp: 84 });

      scene.runState = makeBattleRunState({
        seed: 53002,
        members: [m0, m1, m2],
        activeIndex: 0,
        enemies: [wildEmber],
      });
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      let capturedRequest: PactReplaceRequest | null = null;
      vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequest = req;
      });

      scene.requestAttemptPact();
      expect(capturedRequest).not.toBeNull();
      const req = capturedRequest!;
      expect(req.targetSpeciesId).toBe('ember_candle');
      expect(req.recommendedSlotIndex).toBe(2);
      expect(req.slots[1]!.isRecommended).toBe(false);
      expect(req.slots[2]!.isRecommended).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('Sparse full party [null, m1(active), dupM2, otherM3] sets exact raw sim index 2 & slots[i].isRecommended accurately in ExploreScene', () => {
    activeEnv = installTestEnv('?new=1&seed=53003');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const m1 = makeCreature('echo_eave', 'ally_1', { row: 'front', hp: 78, maxHp: 78 });
      const m2 = makeCreature('corrode_moss', 'ally_2', { row: 'back', hp: 84, maxHp: 84 });
      const m3 = makeCreature('ember_candle', 'ally_3', { row: 'back', hp: 10, maxHp: 84 });
      const wildMoss = makeCreature('corrode_moss', 'foe_moss', { row: 'front', hp: 40, maxHp: 84 });

      scene.runState = makeBattleRunState({
        seed: 53003,
        members: [null, m1, m2, m3],
        activeIndex: 1,
        enemies: [wildMoss],
      });
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      let capturedRequest: PactReplaceRequest | null = null;
      vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequest = req;
      });

      scene.requestAttemptPact();
      expect(capturedRequest).not.toBeNull();

      const req = capturedRequest!;
      expect(req.slots.map((s) => s.slotIndex)).toEqual([1, 2, 3]);
      expect(req.slots.map((s) => s.unit.instanceId)).toEqual([m1.uid, m2.uid, m3.uid]);
      expect(req.recommendedSlotIndex).toBe(2);
      expect(req.slots[0]!.slotIndex).toBe(1);
      expect(req.slots[0]!.isLivingActive).toBe(true);
      expect(req.slots[0]!.isRecommended).toBe(false);
      expect(req.slots[1]!.slotIndex).toBe(2);
      expect(req.slots[1]!.isLivingActive).toBe(false);
      expect(req.slots[1]!.isRecommended).toBe(true);
      expect(req.slots[2]!.slotIndex).toBe(3);
      expect(req.slots[2]!.isLivingActive).toBe(false);
      expect(req.slots[2]!.isRecommended).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('Living active duplicate in ExploreScene never recommends slot 0 and switches recommendation cleanly by targeted enemy species', () => {
    activeEnv = installTestEnv('?new=1&seed=53004');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as ExploreSceneInternals;
    scene.create();

    try {
      const m0 = makeCreature('corrode_moss', 'ally_0', { row: 'front', hp: 84, maxHp: 84 });
      const m1 = makeCreature('echo_eave', 'ally_1', { row: 'back', hp: 78, maxHp: 78 });
      const m2 = makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 18, maxHp: 84 });
      const foeDupActive = makeCreature('corrode_moss', 'foe_0', { row: 'front', hp: 40, maxHp: 84 });
      const foeDupBench1 = makeCreature('echo_eave', 'foe_1', { row: 'back', hp: 40, maxHp: 78 });

      scene.runState = makeBattleRunState({
        seed: 53004,
        members: [m0, m1, m2],
        activeIndex: 0,
        enemies: [foeDupActive, foeDupBench1],
      });

      const capturedRequests: PactReplaceRequest[] = [];
      vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
        capturedRequests.push(req);
      });

      // Targeting foe 0 (corrode_moss, matches living active slot 0) -> falls back to lowest-HP bench slot 2
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = true;
      scene.refreshViewModel();
      scene.requestAttemptPact();

      // Targeting foe 1 (echo_eave, matches bench slot 1) -> recommends bench duplicate slot 1
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.refreshViewModel();
      scene.requestAttemptPact();

      expect(capturedRequests).toHaveLength(2);
      const req0 = capturedRequests[0]!;
      expect(req0.recommendedSlotIndex).toBe(2);
      expect(req0.slots[0]!.isLivingActive).toBe(true);
      expect(req0.slots[0]!.isRecommended).toBe(false);
      expect(req0.slots[2]!.isRecommended).toBe(true);

      const req1 = capturedRequests[1]!;
      expect(req1.recommendedSlotIndex).toBe(1);
      expect(req1.slots[0]!.isLivingActive).toBe(true);
      expect(req1.slots[0]!.isRecommended).toBe(false);
      expect(req1.slots[1]!.isRecommended).toBe(true);
      expect(req1.slots[2]!.isRecommended).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('Blank/whitespace targetEnemy.speciesId in ExploreScene falls back cleanly to targetView.speciesId', () => {
    for (const blankSpeciesId of ['', '   '] as const) {
      activeEnv = installTestEnv('?new=1&seed=53005');
      const scene = new ExploreScene({
        uiContainer: activeEnv.host as unknown as HTMLElement,
      }) as unknown as ExploreSceneInternals;
      scene.create();

      try {
        const m0 = makeCreature('echo_eave', 'ally_0', { row: 'front', hp: 78, maxHp: 78 });
        const m1 = makeCreature('corrode_moss', 'ally_1', { row: 'back', hp: 84, maxHp: 84 });
        const m2 = makeCreature('ember_candle', 'ally_2', { row: 'back', hp: 12, maxHp: 84 });
        const wildMoss = makeCreature('corrode_moss', 'foe_blank_id', {
          row: 'front',
          hp: 40,
          maxHp: 84,
        });

        scene.runState = makeBattleRunState({
          seed: 53005,
          members: [m0, m1, m2],
          activeIndex: 0,
          enemies: [wildMoss],
        });
        scene.selectedTargetIndex = 0;
        scene.hasManualTargetSelection = false;
        // Refresh view model while enemy still has valid speciesId so targetView.speciesId === 'corrode_moss'
        scene.refreshViewModel();
        // Inject blank/whitespace speciesId on raw sim targetEnemy to verify fallback to targetView.speciesId
        scene.runState = {
          ...scene.runState,
          battle: {
            ...scene.runState.battle!,
            enemies: [{ ...wildMoss, speciesId: blankSpeciesId }],
          },
        };

        let capturedRequest: PactReplaceRequest | null = null;
        vi.spyOn(scene.pactReplaceModal!, 'open').mockImplementation((req) => {
          capturedRequest = req;
        });

        scene.requestAttemptPact();
        expect(capturedRequest).not.toBeNull();
        const req = capturedRequest!;
        expect(req.targetSpeciesId).toBe('corrode_moss');
        expect(req.recommendedSlotIndex).toBe(1);
        expect(req.slots[1]!.isRecommended).toBe(true);
        expect(req.slots[2]!.isRecommended).toBe(false);
      } finally {
        scene.dispose();
        activeEnv.restore();
        activeEnv = null;
      }
    }
  });
});
