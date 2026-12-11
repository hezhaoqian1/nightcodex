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
import { findForbiddenTerm } from '../src/data/index';
import type { BattleEntranceDirector } from '../src/render/battleEntrance';
import type { MetaProgress } from '../src/save/progression';
import {
  ExploreScene,
  formatPactConditionBlockedWhisper,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type CreatureInstance,
  type RunState,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BindingTelemetryView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Storage Harness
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
    for (const n of nodes) {
      this.appendChild(n);
    }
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

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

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
  readonly storage: Map<string, string>;
  dispatchWindowKeyDown(init: {
    code: string;
    key?: string;
    shiftKey?: boolean;
    repeat?: boolean;
  }): { readonly defaultPrevented: boolean };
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

  const localStorageStub = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => {
      storage.clear();
    },
  };

  const win = {
    location: { search },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    localStorage: localStorageStub,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageStub,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    storage,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      let immediateStopped = false;
      const ev = {
        code: init.code,
        key: init.key ?? init.code,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: Boolean(init.repeat),
        isComposing: false,
        target: null,
        get defaultPrevented(): boolean {
          return defaultPrevented;
        },
        preventDefault(): void {
          defaultPrevented = true;
        },
        stopPropagation(): void {},
        stopImmediatePropagation(): void {
          immediateStopped = true;
        },
      };
      const captureListeners = windowListeners.filter((e) => e.type === 'keydown' && e.capture);
      const bubbleListeners = windowListeners.filter((e) => e.type === 'keydown' && !e.capture);
      for (const entry of [...captureListeners, ...bubbleListeners]) {
        if (immediateStopped) break;
        entry.listener(ev);
      }
      return { defaultPrevented };
    },
    restore() {
      for (const key of ENV_GLOBALS) {
        const desc = prev.get(key);
        if (desc !== undefined) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
    },
  };
}

let activeEnv: TestEnv | null = null;
afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

function makeBindingView(overrides?: Partial<BindingTelemetryView>): BindingTelemetryView {
  return {
    targetInstanceId: 'foe_rare_0',
    targetSpeciesId: 'corrode_abyss',
    targetName: '深渊蚀主',
    targetElement: 'water',
    targetRow: 'front',
    targetShield: 24,
    targetHp: 120,
    targetMaxHp: 160,
    chancePct: 45,
    breakdown: {
      basePct: 40,
      weaknessBonusPct: 8,
      sameClanCount: 1,
      sameClanBonusPct: 8,
      hostilityPenaltyPct: 11,
    },
    bondConditionLabel: '需先击破其护盾',
    bondConditionProgress: null,
    conditionMet: false,
    attemptsRemaining: 2,
    maxAttempts: 2,
    enrageStacks: 0,
    effectiveHostility: 15,
    pactSetupHint: null,
    ...overrides,
  };
}

function makeBattleRunWithEnemies(
  seed: number,
  starterIds: readonly string[],
  enemies: readonly CreatureInstance[],
  battleOverrides?: Partial<NonNullable<RunState['battle']>>,
): RunState {
  const base = createRun(seed, {
    starterParty: starterIds.map((speciesId) => ({ speciesId })),
    maxFloors: 5,
    content: CONTENT_PACK,
  });
  const leadEnemy = enemies[0]!;
  const sp = CONTENT_PACK.species.find((s) => s.id === leadEnemy.speciesId);
  return {
    ...base,
    phase: 'battle',
    battle: {
      encounterId: 'enc_r45_test',
      isBoss: false,
      turn: 1,
      awaitingAction: 'player',
      enemies: [...enemies],
      enemyIntents: [],
      pactTargetUid: leadEnemy.uid,
      pactAttempts: 0,
      maxPactAttempts: 3,
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      brokenEnemyUids: [],
      enemyAdvantageHits: 0,
      enemyAdvantageHitsByUid: {},
      skillCooldowns: {},
      pactFactors: {
        weakness: leadEnemy.weakness,
        sameClanCount: 0,
        hostility: leadEnemy.hostility,
        chanceBp: 6500,
        breakdown: {
          baseBp: 5000,
          weaknessBp: leadEnemy.weakness * 800,
          sameClanBp: 0,
          hostilityPenaltyBp: leadEnemy.hostility * 50,
        },
        bondCondition: sp?.bondCondition ?? null,
        conditionMet: sp?.bondCondition == null || sp.bondCondition.kind === 'none',
      },
      ...battleOverrides,
    },
  };
}

function makeEnemyFromSpecies(
  speciesId: string,
  uid: string,
  overrides?: Partial<CreatureInstance>,
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (sp === undefined) {
    throw new Error(`Unknown speciesId ${speciesId}`);
  }
  return {
    uid,
    speciesId: sp.id,
    element: sp.element,
    clan: sp.clan,
    row: overrides?.row ?? 'front',
    level: 2,
    hp: overrides?.hp ?? sp.baseStats.maxHp,
    maxHp: overrides?.maxHp ?? sp.baseStats.maxHp,
    shield: overrides?.shield ?? 0,
    atk: sp.baseStats.atk,
    def: sp.baseStats.def,
    spd: sp.baseStats.spd,
    charge: 0,
    maxCharge: 3,
    weakness: overrides?.weakness ?? 0,
    hostility: overrides?.hostility ?? 5,
    affixes: [],
    skillIds: [...sp.skillIds],
    statuses: [],
    ...overrides,
  };
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  update(time: number, delta: number): void;
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  preRunUnboundStarterIds: readonly string[];
  lastRunPrevCodexCount: number | null;
  audio: { playCue(cue: string, opts?: unknown): void };
  battleEntrance: BattleEntranceDirector;
  pactReplaceModal: {
    open(req: unknown): void;
    isOpen(): boolean;
    close(): void;
    destroy(): void;
  } | null;
  pactConditionBlockedBinding: BindingTelemetryView | null;
  pactConditionBlockedTargetUid: string | null;
  pactCodexRetryHintActive: boolean;
  pactCodexFailedNoAttemptsLeft: boolean;
  readSnapshot(): UiViewModel;
  refreshViewModel(): void;
  requestAttemptPact(options?: { readonly codexOnly?: boolean }): void;
  openBaseCampFromSettlement(): void;
  embarkFromBaseCamp(): void;
  persistProgressAfterStep(prev: RunState, next: RunState, input: { type: string }): void;
  onKeyDown(ev: KeyboardEvent): void;
}

// =============================================================================
// 1. Missing Rare-Bond-Condition Whisper Formatting (Pure Helper)
// =============================================================================

describe('R45-A: formatPactConditionBlockedWhisper — exact unmet condition & progress', () => {
  it('enriches all 6 unmet rare/boss bond condition variants without duplicate parens or forbidden terms', () => {
    const base = '#360 尚未满足稀有结契条件';

    // 1. shield_broken with shield remaining
    const shieldLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇厄兽',
        bondConditionLabel: '需先击破其护盾',
        bondConditionProgress: null,
        targetShield: 24,
      }),
    );
    expect(shieldLine).toBe('#360 尚未满足稀有结契条件 · 镇厄兽（剩盾 24）：需先击破其护盾');
    expect(findForbiddenTerm(shieldLine!)).toBeNull();

    // 1b. shield_broken with shield already 0 or sub-1 float (no bogus 剩盾 0)
    const shieldZeroLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇厄兽',
        bondConditionLabel: '需先击破其护盾',
        bondConditionProgress: null,
        targetShield: 0,
      }),
    );
    expect(shieldZeroLine).toBe('#360 尚未满足稀有结契条件 · 镇厄兽：需先击破其护盾');

    const shieldSubOneLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇厄兽',
        bondConditionLabel: '需先击破其护盾',
        bondConditionProgress: null,
        targetShield: 0.5,
      }),
    );
    expect(shieldSubOneLine).toBe('#360 尚未满足稀有结契条件 · 镇厄兽：需先击破其护盾');
    expect(shieldSubOneLine).not.toContain('剩盾 0');

    const shieldFloatAboveOneLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇厄兽',
        bondConditionLabel: '需先击破其护盾',
        bondConditionProgress: null,
        targetShield: 1.9,
      }),
    );
    expect(shieldFloatAboveOneLine).toBe('#360 尚未满足稀有结契条件 · 镇厄兽（剩盾 1）：需先击破其护盾');

    // 2. min_weakness
    const weakLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '瘴蚀兽',
        bondConditionLabel: '目标需叠满 2 层虚弱',
        bondConditionProgress: '0/2',
      }),
    );
    expect(weakLine).toBe('#360 尚未满足稀有结契条件 · 瘴蚀兽（0/2）：目标需叠满 2 层虚弱');
    expect(findForbiddenTerm(weakLine!)).toBeNull();

    // 3. advantage_hits
    const advLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇钟兽',
        bondConditionLabel: '需以五行克制命中 2 次',
        bondConditionProgress: '1/2',
      }),
    );
    expect(advLine).toBe('#360 尚未满足稀有结契条件 · 镇钟兽（1/2）：需以五行克制命中 2 次');
    expect(findForbiddenTerm(advLine!)).toBeNull();

    // 4. hp_below_pct
    const hpLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '熔窑兽',
        bondConditionLabel: '需将目标生命压至 50% 以下',
        bondConditionProgress: '78%',
      }),
    );
    expect(hpLine).toBe('#360 尚未满足稀有结契条件 · 熔窑兽（78%）：需将目标生命压至 50% 以下');
    expect(findForbiddenTerm(hpLine!)).toBeNull();

    // 5. clear_adds
    const addsLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '青铜律主',
        bondConditionLabel: '需先清除场上随从',
        bondConditionProgress: '余 1 随从',
      }),
    );
    expect(addsLine).toBe('#360 尚未满足稀有结契条件 · 青铜律主（余 1 随从）：需先清除场上随从');
    expect(findForbiddenTerm(addsLine!)).toBeNull();

    // 6. Boss phase lock (already contains fullwidth parens — must NOT append duplicate （1/2阶）)
    const phaseLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '深渊蚀主',
        bondConditionLabel: '需先将镇守压入终阶（当前 1/2 阶）',
        bondConditionProgress: '1/2阶',
      }),
    );
    expect(phaseLine).toBe(
      '#360 尚未满足稀有结契条件 · 深渊蚀主：需先将镇守压入终阶（当前 1/2 阶）',
    );
    expect(phaseLine).not.toContain('（1/2阶）');
    expect(findForbiddenTerm(phaseLine!)).toBeNull();
  });

  it('places live progress suffix before condition text so 1280x720 whisper bar ellipsis never clips (0/1) or (剩盾 24)', () => {
    const base = '#272 尚未满足稀有结契条件';

    const advantageLabel = '需以五行克制命中 1 次';
    const advantageLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '潭蚀兽',
        bondConditionLabel: advantageLabel,
        bondConditionProgress: '0/1',
      }),
    );
    expect(advantageLine).toBe('#272 尚未满足稀有结契条件 · 潭蚀兽（0/1）：需以五行克制命中 1 次');
    expect(advantageLine!.indexOf('（0/1）')).toBeGreaterThan(-1);
    expect(advantageLine!.indexOf('（0/1）')).toBeLessThan(advantageLine!.indexOf(advantageLabel));
    expect(findForbiddenTerm(advantageLine!)).toBeNull();

    const shieldLabel = '破除护盾';
    const shieldLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '镇碑兽',
        bondConditionLabel: shieldLabel,
        bondConditionProgress: null,
        targetShield: 24,
      }),
    );
    expect(shieldLine).toBe('#272 尚未满足稀有结契条件 · 镇碑兽（剩盾 24）：破除护盾');
    expect(shieldLine!.indexOf('（剩盾 24）')).toBeGreaterThan(-1);
    expect(shieldLine!.indexOf('（剩盾 24）')).toBeLessThan(shieldLine!.indexOf(shieldLabel));
    expect(findForbiddenTerm(shieldLine!)).toBeNull();

    // Without targetName: progress suffix still precedes condition text
    const noNameLine = formatPactConditionBlockedWhisper(
      base,
      makeBindingView({
        targetName: '',
        bondConditionLabel: advantageLabel,
        bondConditionProgress: '0/1',
      }),
    );
    expect(noNameLine).toBe('#272 尚未满足稀有结契条件（0/1）：需以五行克制命中 1 次');
    expect(noNameLine!.indexOf('（0/1）')).toBeLessThan(noNameLine!.indexOf(advantageLabel));
    expect(findForbiddenTerm(noNameLine!)).toBeNull();
  });

  it('returns baseWhisper unchanged when conditionMet is true, label is missing, or whisper is unrelated', () => {
    const base = '#360 尚未满足稀有结契条件';
    expect(
      formatPactConditionBlockedWhisper(base, makeBindingView({ conditionMet: true })),
    ).toBe(base);
    expect(
      formatPactConditionBlockedWhisper(base, makeBindingView({ bondConditionLabel: null })),
    ).toBe(base);
    expect(formatPactConditionBlockedWhisper(base, null)).toBe(base);
    expect(
      formatPactConditionBlockedWhisper('#360 充能不足，无法施放该技', makeBindingView()),
    ).toBe('#360 充能不足，无法施放该技');
    expect(formatPactConditionBlockedWhisper(null, makeBindingView())).toBeNull();
  });
});

// =============================================================================
// 2. Live ExploreScene: Missing Bond Condition Feedback, Focus Audio & Target Alignment
// =============================================================================

describe('R45-B: ExploreScene missing rare-bond-condition feedback & duo target alignment', () => {
  it('surfaces exact missing condition & progress in latestEventLine + plays focus cue on [P] without opening modal or advancing turn', () => {
    activeEnv = installTestEnv('?new=1&seed=4501');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const rareWeakSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'min_weakness',
      );
      expect(rareWeakSpecies).toBeDefined();

      const rareEnemy = makeEnemyFromSpecies(rareWeakSpecies!.id, 'foe_rare_weak', {
        row: 'front',
        weakness: 0,
      });
      const commonAdd = makeEnemyFromSpecies('seal_stele', 'foe_common_add', {
        row: 'back',
        weakness: 1,
      });
      const battleState = makeBattleRunWithEnemies(
        4501,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        [rareEnemy, commonAdd],
      );

      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;
      scene.refreshViewModel();

      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const turnBefore = scene.runState!.battle!.turn;
      const attemptsBefore = scene.runState!.battle!.pactAttempts;
      const rngBefore = scene.runState!.rngState;

      // Press [P] on condition-locked rare foe -> NO modal, NO turn/attempt/RNG consume, EXACT whisper + focus cue!
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p' });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.battle!.turn).toBe(turnBefore);
      expect(scene.runState!.battle!.pactAttempts).toBe(attemptsBefore);
      expect(scene.runState!.rngState).toBe(rngBefore);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      const whisper = scene.currentVm.latestEventLine ?? '';
      expect(whisper).toContain('尚未满足稀有结契条件');
      expect(whisper).toContain(rareWeakSpecies!.name);
      expect(whisper).toContain('虚弱');
      expect(whisper).toContain(`0/${rareWeakSpecies!.bondCondition!.value ?? 1}`);
      expect(findForbiddenTerm(whisper)).toBeNull();

      // Pressing [Tab] (1st locks front 0 for echo_eave [R105-Play-1], 2nd inspects unlocked back add 1) preserves the cached blocked whisper for the rejected rare foe
      activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab' });
      expect(scene.selectedTargetIndex).toBe(0);
      expect(scene.hasManualTargetSelection).toBe(true);
      activeEnv.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab' });
      expect(scene.selectedTargetIndex).toBe(1);
      expect(scene.currentVm.latestEventLine).toContain(rareWeakSpecies!.name);
      expect(scene.currentVm.latestEventLine).toContain('虚弱');

      // Exhausted pact attempts also plays focus cue instead of feeling dead
      cueSpy.mockClear();
      scene.runState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          pactAttempts: battleState.battle!.maxPactAttempts,
        },
      };
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.refreshViewModel();
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p' });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(scene.currentVm.latestEventLine ?? '').toContain('本战结契次数已耗尽');
    } finally {
      scene.dispose();
    }
  });

  it('guards against stale bindingView from Enemy 0 under real duo-battle invariant (pactTargetUid === Enemy 0, targeting locked Enemy 1)', () => {
    activeEnv = installTestEnv('?new=1&seed=4502');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const rareShieldSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'shield_broken',
      );
      expect(rareShieldSpecies).toBeDefined();

      const commonFront = makeEnemyFromSpecies('seal_stele', 'foe_common_front', { row: 'front' });
      const lockedBack = makeEnemyFromSpecies(rareShieldSpecies!.id, 'foe_locked_back', {
        row: 'back',
        shield: 20,
      });
      // REAL duo-battle state: pactTargetUid and pactFactors belong to Enemy 0 (commonFront, conditionMet: true)!
      const battleState = makeBattleRunWithEnemies(
        4502,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        [commonFront, lockedBack],
        {
          pactTargetUid: commonFront.uid,
          pactFactors: {
            weakness: 2,
            sameClanCount: 1,
            hostility: 5,
            chanceBp: 8500,
            breakdown: {
              baseBp: 5000,
              weaknessBp: 1600,
              sameClanBp: 800,
              hostilityPenaltyBp: 250,
            },
            bondCondition: null,
            conditionMet: true,
          },
        },
      );

      // Project a stale VM whose binding still points to Enemy 0 (conditionMet: true, chancePct: 85)
      const staleVm = projectRunStateToViewModel(battleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(staleVm.battle?.binding?.targetInstanceId).toBe(commonFront.uid);
      expect(staleVm.battle?.binding?.conditionMet).toBe(true);
      expect(staleVm.battle?.foes[1]?.instanceId).toBe(lockedBack.uid);
      expect(staleVm.battle?.foes[1]?.bondStatusBadge?.met).toBe(false);

      scene.runState = battleState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.currentVm = staleVm;

      // requestAttemptPact() MUST NOT fall back to Enemy 0's rawBindingView or pactFactors,
      // MUST NOT open modal for locked Enemy 1, and MUST surface Enemy 1's shield condition!
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.currentVm.latestEventLine ?? '').toContain('尚未满足稀有结契条件');
      expect(scene.currentVm.latestEventLine ?? '').toContain(rareShieldSpecies!.name);
      expect(scene.currentVm.latestEventLine ?? '').toContain('需先击破其护盾');
      expect(scene.currentVm.latestEventLine ?? '').toContain('剩盾 20');

      // Also verify fail-closed behavior when stale VM has neither target-matched binding nor target-matched foeView
      scene.runState = battleState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.currentVm = {
        ...staleVm,
        battle: staleVm.battle
          ? {
              ...staleVm.battle,
              foes: [
                staleVm.battle.foes[0]!,
                {
                  ...staleVm.battle.foes[1]!,
                  instanceId: 'stale_mismatched_foe_uid',
                  bondStatusBadge: undefined,
                },
              ],
            }
          : null,
      };
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.currentVm.latestEventLine ?? '').toContain('尚未满足稀有结契条件');
    } finally {
      scene.dispose();
    }
  });

  it('opens pactReplaceModal with target-matched chancePct when targeting unlocked common Enemy 1 under stale Enemy 0 bindingView', () => {
    activeEnv = installTestEnv('?new=1&seed=4503');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const rareShieldSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'shield_broken',
      );
      expect(rareShieldSpecies).toBeDefined();

      const rareFront = makeEnemyFromSpecies(rareShieldSpecies!.id, 'foe_rare_front', {
        row: 'front',
        shield: 25,
      });
      const commonBack = makeEnemyFromSpecies('seal_stele', 'foe_common_back', {
        row: 'back',
        weakness: 0,
        hostility: 30,
      });
      const battleState = makeBattleRunWithEnemies(
        4503,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        [rareFront, commonBack],
        {
          pactTargetUid: rareFront.uid,
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 9100,
            breakdown: {
              baseBp: 9100,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            bondCondition: rareShieldSpecies!.bondCondition ?? { kind: 'shield_broken' },
            conditionMet: false,
          },
        },
      );

      // Compute expected real chancePct for commonBack when properly targeted
      const freshTarget1Vm = projectRunStateToViewModel(battleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      const expectedCommonBackChance = freshTarget1Vm.battle?.binding?.chancePct;
      expect(expectedCommonBackChance).toBeDefined();
      expect(expectedCommonBackChance).not.toBe(91);

      // Stale VM still has binding pointing to Enemy 0 (rareFront: conditionMet=false, chancePct=91)
      const staleVm = projectRunStateToViewModel(battleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(staleVm.battle?.binding?.targetInstanceId).toBe(rareFront.uid);
      expect(staleVm.battle?.binding?.conditionMet).toBe(false);
      expect(staleVm.battle?.foes[1]?.instanceId).toBe(commonBack.uid);
      expect(staleVm.battle?.foes[1]?.bondStatusBadge).toBeUndefined();

      scene.runState = battleState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.currentVm = staleVm;

      const openSpy = vi.spyOn(scene.pactReplaceModal!, 'open');
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          targetIndex: 1,
          chancePct: expectedCommonBackChance,
        }),
      );
      scene.pactReplaceModal?.close();

      // Also verify unlocked rare Enemy 1 (bondStatusBadge.met === true) opens modal with its own chancePct
      openSpy.mockClear();
      const rareBackMet = makeEnemyFromSpecies(rareShieldSpecies!.id, 'foe_rare_back_met', {
        row: 'back',
        shield: 0,
      });
      const metRareBattleState = makeBattleRunWithEnemies(
        4503,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        [rareFront, rareBackMet],
        {
          pactTargetUid: rareFront.uid,
          brokenEnemyUids: [rareBackMet.uid],
          pactFactors: {
            weakness: 0,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 9100,
            breakdown: {
              baseBp: 9100,
              weaknessBp: 0,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            bondCondition: rareShieldSpecies!.bondCondition ?? { kind: 'shield_broken' },
            conditionMet: false,
          },
        },
      );
      const staleMetRareVm = projectRunStateToViewModel(metRareBattleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      const expectedRareBackChance = projectRunStateToViewModel(metRareBattleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      }).battle?.binding?.chancePct;
      expect(staleMetRareVm.battle?.binding?.targetInstanceId).toBe(rareFront.uid);
      expect(staleMetRareVm.battle?.foes[1]?.bondStatusBadge?.met).toBe(true);
      scene.runState = metRareBattleState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = true;
      scene.currentVm = staleMetRareVm;
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          targetIndex: 1,
          chancePct: expectedRareBackChance,
        }),
      );
      scene.pactReplaceModal?.close();

      // If refreshed snapshot still fails to match targetEnemy.uid (e.g., hasManualTargetSelection=false),
      // chancePct MUST NEVER leak Enemy 0's stale 91% (falls back to 0 instead)
      openSpy.mockClear();
      scene.runState = battleState;
      scene.selectedTargetIndex = 1;
      scene.hasManualTargetSelection = false;
      scene.currentVm = staleVm;
      scene.requestAttemptPact();
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(openSpy).toHaveBeenCalledTimes(1);
      expect(openSpy).toHaveBeenCalledWith(
        expect.objectContaining({
          targetIndex: 1,
          chancePct: 0,
        }),
      );
      scene.pactReplaceModal?.close();
    } finally {
      scene.dispose();
    }
  });

  it('validates pactConditionBlockedTargetUid in readSnapshot and defensively clears cached pact UX fields when leaving battle phase', () => {
    activeEnv = installTestEnv('?new=1&seed=4504');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const rareShieldSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'shield_broken',
      );
      const rareWeakSpecies = CONTENT_PACK.species.find(
        (sp) => sp.bondCondition?.kind === 'min_weakness',
      );
      expect(rareShieldSpecies).toBeDefined();
      expect(rareWeakSpecies).toBeDefined();

      const rare0 = makeEnemyFromSpecies(rareShieldSpecies!.id, 'foe_rare_0', {
        row: 'front',
        shield: 15,
      });
      const rare1 = makeEnemyFromSpecies(rareWeakSpecies!.id, 'foe_rare_1', {
        row: 'back',
        weakness: 0,
      });
      const battleState = makeBattleRunWithEnemies(
        4504,
        ['echo_eave', 'corrode_moss', 'ember_candle'],
        [rare0, rare1],
        {
          pactTargetUid: rare0.uid,
        },
      );
      const battleWithBlockedEvent: RunState = {
        ...battleState,
        lastEvents: [
          {
            type: 'action_ignored',
            inputType: 'attempt_pact',
            reason: 'pact_condition_not_met',
          },
        ],
      };

      scene.runState = battleWithBlockedEvent;
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = true;

      // Pending blocked target is rare1, but snapshot projects rare0 -> MUST NOT cache rare0 or attribute rare0's condition!
      scene.pactConditionBlockedBinding = null;
      scene.pactConditionBlockedTargetUid = rare1.uid;
      const mismatchedVm = scene.readSnapshot();
      expect(scene.pactConditionBlockedTargetUid).toBeNull();
      expect(scene.pactConditionBlockedBinding).toBeNull();
      expect(mismatchedVm.latestEventLine ?? '').not.toContain(rareShieldSpecies!.name);

      // Pending blocked target matches rare0 -> caches rare0's binding and clears pending UID
      scene.pactConditionBlockedBinding = null;
      scene.pactConditionBlockedTargetUid = rare0.uid;
      const matchedVm = scene.readSnapshot();
      const cachedBinding = scene.pactConditionBlockedBinding as BindingTelemetryView | null;
      expect(scene.pactConditionBlockedTargetUid).toBeNull();
      expect(cachedBinding?.targetInstanceId).toBe(rare0.uid);
      expect(matchedVm.latestEventLine ?? '').toContain(rareShieldSpecies!.name);

      // Defensive phase-change clear in refreshViewModel() when phase !== 'battle'
      scene.pactConditionBlockedBinding = matchedVm.battle?.binding ?? null;
      scene.pactConditionBlockedTargetUid = rare0.uid;
      scene.pactCodexRetryHintActive = true;
      scene.pactCodexFailedNoAttemptsLeft = true;
      scene.runState = {
        ...battleState,
        phase: 'explore',
        battle: null,
      };
      scene.refreshViewModel();
      expect(scene.pactConditionBlockedBinding).toBeNull();
      expect(scene.pactConditionBlockedTargetUid).toBeNull();
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 3. Full-Party [Shift+P] Quick Codex-Only Pact & Plain [P] Contract Parity
// =============================================================================

describe('R45-C: Full-party [Shift+P] instant codex-only pact & plain [P] modal parity', () => {
  function findDeterministicPactBattle(
    wantSuccess: boolean,
    starterIds: readonly string[] = ['echo_eave', 'corrode_moss', 'ember_candle'],
  ): RunState {
    for (let seed = 4510; seed < 4620; seed += 1) {
      const target = makeEnemyFromSpecies('seal_stele', 'foe_stele_0', {
        row: 'front',
        hp: wantSuccess ? 15 : 55,
        maxHp: 60,
        weakness: wantSuccess ? 3 : 0,
        hostility: wantSuccess ? 0 : 35,
      });
      const candidate = makeBattleRunWithEnemies(seed, starterIds, [target], {
        maxPactAttempts: 3,
      });
      const probe = step(
        candidate,
        {
          type: 'attempt_pact',
          targetIndex: 0,
          ...(starterIds.length >= 3 ? { replaceSlotIndex: -1 } : {}),
        },
        CONTENT_PACK,
      );
      const pactEv = probe.lastEvents.find((ev) => ev.type === 'pact_resolved');
      if (pactEv !== undefined && pactEv.type === 'pact_resolved' && pactEv.succeeded === wantSuccess) {
        return candidate;
      }
    }
    throw new Error(`Could not find deterministic pact battle (wantSuccess=${String(wantSuccess)})`);
  }

  it('[Shift+P] bypasses pactReplaceModal on 3/3 full party, binds into Codex keeping all 3 members intact, while plain [P] still opens modal', () => {
    activeEnv = installTestEnv('?new=1&seed=4511');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const battleState = findDeterministicPactBattle(true);
      const beforeParty = battleState.party.members;
      const beforeBound = battleState.codex.pactedSpeciesCount;

      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // 1. Plain [P] MUST still open pactReplaceModal (locked contract for players & playtest bot)
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      scene.pactReplaceModal?.close();
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);

      // 2. [Shift+P] MUST bypass pactReplaceModal and execute codex-only pact directly!
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.party.members).toEqual(beforeParty);
      expect(scene.runState!.codex.entries['seal_stele']?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(scene.runState!.codex.pactedSpeciesCount).toBe(beforeBound + 1);
      expect(scene.currentVm.latestEventLine ?? '').toContain('结契入谱 · 保留当前三兽');
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('已替换');
      expect(findForbiddenTerm(scene.currentVm.latestEventLine ?? '')).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('appends [Shift+P] quick-retry whisper hint after a failed full-party codex-only roll when attempts remain, and retries cleanly without modal', () => {
    activeEnv = installTestEnv('?new=1&seed=4512');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const battleState = findDeterministicPactBattle(false);
      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // First codex-only attempt via [Shift+P] misses with 2 attempts remaining
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      const failWhisper = scene.currentVm.latestEventLine ?? '';
      expect(failWhisper).toContain('结契未果');
      expect(failWhisper).toContain('按 [Shift+P] 可直接仅入谱再试');
      expect(findForbiddenTerm(failWhisper)).toBeNull();

      // Advance past the 180ms battle turn cadence window before deliberate [Shift+P] retry
      for (let i = 0; i < 4; i += 1) {
        scene.update(2000 + i * 50, 50);
      }

      // Deliberate second [Shift+P] retries with zero modal interruption
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.battle === null || scene.runState!.battle.pactAttempts >= 2).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('surfaces failed [Shift+P] codex-only pact whisper & retry hint even when same-tick enemy headline event overwrites latestEventLine (including last attempt 3/3)', () => {
    activeEnv = installTestEnv('?new=1&seed=4515');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      // Find a deterministic failed codex-only [Shift+P] battle where giving the active party member
      // 1 shield causes the enemy's same-tick counterattack to emit `shield_broken` AFTER `pact_resolved`!
      const baseFailBattle = findDeterministicPactBattle(false);
      const battleWithFragileLeadShield: RunState = {
        ...baseFailBattle,
        party: {
          ...baseFailBattle.party,
          members: baseFailBattle.party.members.map((m, idx) =>
            idx === baseFailBattle.party.activeIndex ? { ...m, shield: 1 } : m,
          ),
        },
      };

      // Case 1: Attempts remain (1/3 used) AND same-tick enemy turn emits `shield_broken` after failed pact
      scene.runState = battleWithFragileLeadShield;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.pactAttempts).toBe(1);
      expect(scene.pactCodexRetryHintActive).toBe(true);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);

      // With [R90-Play-2], same-tick `shield_broken` no longer overwrites `pact_resolved` in liveAdapter!
      const rawSnapshot = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawSnapshot.latestEventLine ?? '').toContain('结契未果');
      expect(rawSnapshot.latestEventLine ?? '').not.toContain('护盾碎裂');
      expect(scene.currentVm.latestEventLine ?? '').toContain('结契未果');
      expect(scene.currentVm.latestEventLine ?? '').toContain('按 [Shift+P] 可直接仅入谱再试');

      // Explicitly inject a higher-priority primary headline event (`boss_phase_changed`) after `pact_resolved`
      // to exercise ExploreScene's overwritten-whisper preservation path
      scene.runState = {
        ...scene.runState!,
        tick: 14,
        lastEvents: [
          ...scene.runState!.lastEvents,
          {
            type: 'boss_phase_changed',
            bossUid: scene.runState!.battle!.enemies[0]!.uid,
            archetypeId: 'f3_kiln',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 10,
            spdDelta: 1,
          },
        ],
      };
      scene.refreshViewModel();

      const overwrittenRetryWhisper = scene.currentVm.latestEventLine ?? '';
      expect(overwrittenRetryWhisper).toMatch(/^#\d+\s+结契未果（按 \[Shift\+P\] 仅入谱再试）· /);
      expect(overwrittenRetryWhisper).toContain('镇守转入第 2 阶');
      expect(findForbiddenTerm(overwrittenRetryWhisper)).toBeNull();

      // Null/empty snapshot whisper while retry hint is active still surfaces clean fallback
      scene.runState = {
        ...scene.runState!,
        lastEvents: [],
      };
      const emptyRetryVm = scene.readSnapshot();
      expect(emptyRetryVm.latestEventLine).toBe('结契未果 · 按 [Shift+P] 可直接仅入谱再试');
      expect(findForbiddenTerm(emptyRetryVm.latestEventLine!)).toBeNull();

      // Case 2: Last pact attempt (3/3 used, pactAttempts reaches maxPactAttempts) overwritten by same-tick enemy event
      const lastAttemptBattle: RunState = {
        ...battleWithFragileLeadShield,
        battle: {
          ...battleWithFragileLeadShield.battle!,
          pactAttempts: battleWithFragileLeadShield.battle!.maxPactAttempts - 1,
        },
      };
      scene.runState = lastAttemptBattle;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.phase).toBe('battle');
      expect(scene.runState!.battle!.pactAttempts).toBe(
        scene.runState!.battle!.maxPactAttempts,
      );
      expect(scene.pactCodexRetryHintActive).toBe(false);
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(true);

      const rawLastAttemptSnapshot = projectRunStateToViewModel(scene.runState!, {
        content: CONTENT_PACK,
        selectedTargetIndex: 0,
      });
      expect(rawLastAttemptSnapshot.latestEventLine ?? '').toContain('结契未果');
      expect(rawLastAttemptSnapshot.latestEventLine ?? '').not.toContain('护盾碎裂');
      // When NOT overwritten, keep the existing 结契未果 line without duplicate prefix or [Shift+P] retry hint
      expect(scene.currentVm.latestEventLine).toBe(rawLastAttemptSnapshot.latestEventLine);
      expect(scene.currentVm.latestEventLine ?? '').not.toContain('Shift+P');
      // Now inject a higher-priority primary headline event after pact_resolved to test the overwritten 3/3 path
      scene.runState = {
        ...scene.runState!,
        tick: 15,
        lastEvents: [
          ...scene.runState!.lastEvents,
          {
            type: 'boss_phase_changed',
            bossUid: scene.runState!.battle!.enemies[0]!.uid,
            archetypeId: 'f3_kiln',
            fromPhase: 1,
            toPhase: 2,
            shieldGained: 10,
            spdDelta: 1,
          },
        ],
      };
      scene.refreshViewModel();

      const overwrittenFinalWhisper = scene.currentVm.latestEventLine ?? '';
      expect(overwrittenFinalWhisper).toMatch(/^#\d+\s+结契未果（次数已尽）· /);
      expect(overwrittenFinalWhisper).toContain('镇守转入第 2 阶');
      expect(overwrittenFinalWhisper).not.toContain('Shift+P');
      expect(findForbiddenTerm(overwrittenFinalWhisper)).toBeNull();

      // Null/empty snapshot whisper on 3/3 exhausted failure still surfaces 结契未果（次数已尽）
      scene.runState = {
        ...scene.runState!,
        lastEvents: [],
      };
      const emptyFinalVm = scene.readSnapshot();
      expect(emptyFinalVm.latestEventLine).toBe('结契未果（次数已尽）');
      expect(findForbiddenTerm(emptyFinalVm.latestEventLine!)).toBeNull();

      // Next battle action clears pactCodexFailedNoAttemptsLeft so stale whisper never leaks
      activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(scene.pactCodexFailedNoAttemptsLeft).toBe(false);
      expect(scene.pactCodexRetryHintActive).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('buffers [Shift+P] during battle entrance alert phase and flushes codex-only pact without opening modal', () => {
    activeEnv = installTestEnv('?new=1&seed=4513');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const battleState = findDeterministicPactBattle(true);
      const beforeParty = battleState.party.members;
      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Start battle entrance so input is locked in 'alert' phase
      scene.battleEntrance.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: { x: 4, y: 4 },
        playerWorldPos: { x: 3, y: 4 },
      });
      expect(scene.battleEntrance.isActive()).toBe(true);

      // Press [Shift+P] during alert -> skips entrance and buffers codexOnly pact
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.tick).toBe(battleState.tick);

      // Next frame update flushes buffered [Shift+P] directly into codex-only pact (zero modal!)
      scene.update(1016, 16.67);
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.party.members).toEqual(beforeParty);
      expect(scene.runState!.codex.entries['seal_stele']?.pactedCount).toBeGreaterThanOrEqual(1);
    } finally {
      scene.dispose();
    }
  });

  it('[Shift+P] on a non-full 2/3 party recruits normally into the 3rd squad slot', () => {
    activeEnv = installTestEnv('?new=1&seed=4514');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const battleState = findDeterministicPactBattle(true, ['echo_eave', 'corrode_moss']);
      expect(battleState.party.members).toHaveLength(2);
      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState!.party.members).toHaveLength(3);
      expect(scene.runState!.party.members.some((m) => m.speciesId === 'seal_stele')).toBe(true);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// 4. Settlement Codex Baseline Contract (Run 1: 0 -> 4 w/ Starters vs Run 2: 4 -> 5)
// =============================================================================

describe('R45-D: Settlement Codex Baseline Contract — Run 1 (0 -> 4 w/ 3 starters) vs Run 2 (4 -> 5)', () => {
  it('honors locked Run 1 persistent baseline 0 -> 4 with explicit 含首发首次入谱 3 种 disambiguation, then transitions cleanly to 4 -> 5 on Run 2', () => {
    activeEnv = installTestEnv('');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const total = CONTENT_PACK.species.length;
      const run1 = scene.runState!;
      // Brand-new Run 1: in-run HUD starts at 3/total (3 starters), while persistent pre-run meta was 0/total
      expect(run1.codex.pactedSpeciesCount).toBe(3);
      expect(scene.preRunUnboundStarterIds).toEqual([
        'echo_eave',
        'corrode_moss',
        'ember_candle',
      ]);

      // Simulate pacting 1 wild species (corrode_fume = 瘴蚀兽) and dying on Floor 3
      const fumeCodex = {
        ...run1.codex,
        entries: {
          ...run1.codex.entries,
          corrode_fume: {
            speciesId: 'corrode_fume',
            seenCount: 1,
            pactedCount: 1,
            discoveredAffixes: [],
          },
        },
        pactedSpeciesCount: 4,
        globalBonusBp: Math.min(1000, Math.floor((4 * 1000) / total)),
      };
      const run1Dead: RunState = {
        ...run1,
        phase: 'gameover',
        floor: 3,
        codex: fumeCodex,
        stats: {
          ...run1.stats,
          maxFloorReached: 3,
          deathFloor: 3,
          deathCause: 'corrode_abyss',
          pactsAttempted: 1,
          pactsSucceeded: 1,
          newlyPactedSpeciesIds: ['corrode_fume'],
        },
      };

      scene.runState = run1Dead;
      scene.persistProgressAfterStep(run1, run1Dead, { type: 'use_skill' });
      scene.refreshViewModel();

      expect(scene.lastRunPrevCodexCount).toBe(0);
      expect(scene.metaProgress?.lastRunSummary?.codexBoundBefore).toBe(0);
      expect(scene.metaProgress?.codex.pactedSpeciesCount).toBe(4);
      expect(scene.currentVm.settlement?.previousCodexBoundCount).toBe(0);
      expect(scene.currentVm.settlement?.codexBoundCount).toBe(4);
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).toContain(
        `已结契 0/${total} → 4/${total}`,
      );
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).toContain('本局新增 +4 种');
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).toContain('含首发首次入谱 3 种');

      // Run 2 embark from settled 4-bound meta -> preRunUnboundStarterIds is empty, and +1 wild pact reports 4 -> 5
      scene.openBaseCampFromSettlement();
      scene.embarkFromBaseCamp();
      const run2 = scene.runState!;
      expect(run2.codex.pactedSpeciesCount).toBe(4);
      expect(scene.preRunUnboundStarterIds).toEqual([]);

      const run2Dead: RunState = {
        ...run2,
        phase: 'gameover',
        floor: 2,
        codex: {
          ...run2.codex,
          entries: {
            ...run2.codex.entries,
            seal_script: {
              speciesId: 'seal_script',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: [],
            },
          },
          pactedSpeciesCount: 5,
          globalBonusBp: Math.min(1000, Math.floor((5 * 1000) / total)),
        },
        stats: {
          ...run2.stats,
          maxFloorReached: 2,
          deathFloor: 2,
          deathCause: 'party_defeated',
          pactsAttempted: 1,
          pactsSucceeded: 1,
          newlyPactedSpeciesIds: ['seal_script'],
        },
      };

      scene.runState = run2Dead;
      scene.persistProgressAfterStep(run2, run2Dead, { type: 'use_skill' });
      scene.refreshViewModel();

      expect(scene.lastRunPrevCodexCount).toBe(4);
      expect(scene.metaProgress?.lastRunSummary?.codexBoundBefore).toBe(4);
      expect(scene.currentVm.settlement?.previousCodexBoundCount).toBe(4);
      expect(scene.currentVm.settlement?.codexBoundCount).toBe(5);
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).toContain(
        `已结契 4/${total} → 5/${total}`,
      );
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).toContain('本局新增 +1 种');
      expect(scene.currentVm.settlement?.carryoverBullets?.[0]).not.toContain('含首发首次入谱');
    } finally {
      scene.dispose();
    }
  });
});
