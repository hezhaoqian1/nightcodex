import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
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
  exportMetaBackupCode,
  importMetaBackupCode,
  summarizeMetaChronicle,
  type MetaBackupExportResult,
  type MetaBackupImportMode,
  type MetaChronicleSummary,
} from '../src/save/chronicle';
import {
  META_STORAGE_KEY,
  RUN_STORAGE_KEY,
  createDefaultMetaProgress,
  loadMetaSave,
  loadRunSave,
  saveMetaProgress,
  settleRunToMeta,
  type MetaBackupStorageImportResult,
  type MetaProgress,
  type StorageLike,
} from '../src/save/storage';
import * as ExploreSceneModule from '../src/scenes/ExploreScene';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type CodexEntry,
  type CodexSnapshot,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import type { BaseCampView } from '../src/ui/baseCampView';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM + Storage Harness
// =============================================================================

interface ListenerRecord {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface DocState {
  activeElement: FakeElement | null;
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
  public hidden = false;
  public disabled = false;
  private _className = '';
  private _textContent = '';
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerRecord[] = [];
  private readonly docState: DocState;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) if (t) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean =>
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this._className = tokens.join(' ');
      return want;
    },
  };

  constructor(tagName: string, docState: DocState) {
    super();
    this.tagName = tagName.toUpperCase();
    this.docState = docState;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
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

  public focus(): void {
    this.docState.activeElement = this;
  }

  public blur(): void {
    if (this.docState.activeElement === this) {
      this.docState.activeElement = null;
    }
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (selector === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (selector === '[role="dialog"]' && child.getAttribute('role') === 'dialog') {
          out.push(child);
        } else if (selector.startsWith('.') && child.classList.contains(selector.slice(1))) {
          out.push(child);
        }
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (el: FakeElement): void => {
      if (pred(el)) out.push(el);
      for (const child of el.children) walk(child);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 40, right: 100, bottom: 40 };
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(docState: DocState) {
    super('button', docState);
    this.tabIndex = 0;
  }
}

class MemoryStorage implements StorageLike {
  public readonly map = new Map<string, string>();
  public throwOnSet = false;
  public throwOnGet = false;

  public getItem(key: string): string | null {
    if (this.throwOnGet) throw new Error('SecurityError');
    return this.map.get(key) ?? null;
  }

  public setItem(key: string, value: string): void {
    if (this.throwOnSet) throw new Error('QuotaExceededError');
    this.map.set(key, String(value));
  }

  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

interface EnvHarness {
  readonly host: FakeElement;
  readonly storage: MemoryStorage;
  dispatchWindowKeyDown(overrides: { readonly key: string; readonly code?: string }): void;
  restore(): void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeEnv: EnvHarness | null = null;

function installEnv(options?: {
  readonly search?: string;
  readonly storage?: MemoryStorage | null;
}): EnvHarness {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const docState: DocState = { activeElement: null };
  const host = new FakeElement('div', docState);
  const storage = options?.storage === undefined ? new MemoryStorage() : options.storage;
  const windowListeners: ListenerRecord[] = [];
  const docListeners: ListenerRecord[] = [];

  const doc = {
    get activeElement() {
      return docState.activeElement;
    },
    visibilityState: 'visible',
    head: new FakeElement('head', docState),
    body: host,
    createElement(tag: string) {
      const lower = tag.toLowerCase();
      if (lower === 'button') return new FakeButtonElement(docState);
      return new FakeElement(lower, docState);
    },
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };

  const win: Record<string, unknown> = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: options?.search ?? '' },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };
  if (storage !== null) {
    win.localStorage = storage;
  }

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  if (storage !== null) {
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
  } else {
    Object.defineProperty(globalThis, 'localStorage', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  }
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

  const env: EnvHarness = {
    host,
    storage: storage ?? new MemoryStorage(),
    dispatchWindowKeyDown(overrides) {
      const ev = {
        type: 'keydown',
        key: overrides.key,
        code: overrides.code ?? '',
        repeat: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        defaultPrevented: false,
        target: null,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const rec of [...windowListeners]) {
        if (rec.type === 'keydown') rec.listener(ev);
      }
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc) Object.defineProperty(globalThis, key, desc);
        else delete (globalThis as Record<string, unknown>)[key];
      }
    },
  };
  return env;
}

afterEach(() => {
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Fixture Builders
// =============================================================================

function buildCodexFromPacted(
  pactedSpeciesIds: readonly string[],
  totalSpeciesCount = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<string, CodexEntry> = {};
  for (const speciesId of pactedSpeciesIds) {
    entries[speciesId] = {
      speciesId,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedCount = Object.keys(entries).length;
  const total = Math.max(totalSpeciesCount, pactedCount);
  return {
    entries,
    pactedSpeciesCount: pactedCount,
    totalSpeciesCount: total,
    globalBonusBp: total > 0 ? Math.min(1000, Math.floor((pactedCount * 1000) / total)) : 0,
  };
}

const NON_STARTER_SPECIES = CONTENT_PACK.species
  .map((s) => s.id)
  .filter((id) => id !== 'echo_eave' && id !== 'corrode_moss' && id !== 'ember_candle');
const REAL_SPECIES_A = NON_STARTER_SPECIES[0]!;
const REAL_SPECIES_B = NON_STARTER_SPECIES[1]!;
const REAL_RELIC_A = CONTENT_PACK.relics[0]!.id;
const REAL_RELIC_B = CONTENT_PACK.relics[1]!.id;

function buildTerminalRun(
  seed: number,
  outcome: 'victory' | 'gameover',
  options?: {
    readonly floor?: number;
    readonly maxFloors?: number;
    readonly tick?: number;
    readonly battlesWon?: number;
    readonly pactedExtraSpeciesIds?: readonly string[];
    readonly relics?: readonly string[];
  },
): RunState {
  const maxFloors = options?.maxFloors ?? 5;
  const floor = options?.floor ?? (outcome === 'victory' ? maxFloors : 2);
  const base = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors,
    content: CONTENT_PACK,
  });
  const allPacted = new Set<string>(Object.keys(base.codex.entries));
  const newlyPacted: string[] = [];
  for (const extra of options?.pactedExtraSpeciesIds ?? []) {
    if (!allPacted.has(extra)) {
      allPacted.add(extra);
      newlyPacted.push(extra);
    }
  }
  const codex = buildCodexFromPacted([...allPacted], CONTENT_PACK.species.length);
  const relics = (options?.relics ?? []).map((id) => ({
    id,
    active: true,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  }));

  return {
    ...base,
    tick: options?.tick ?? 28,
    phase: outcome,
    floor,
    maxFloors,
    codex,
    relics,
    battle: null,
    stats: {
      ...base.stats,
      stepsTaken: options?.tick ?? 28,
      battlesWon: options?.battlesWon ?? 6,
      pactsAttempted: newlyPacted.length,
      pactsSucceeded: newlyPacted.length,
      newlyPactedSpeciesIds: newlyPacted,
      maxFloorReached: floor,
      deathFloor: outcome === 'gameover' ? floor : null,
      deathCause: outcome === 'gameover' ? REAL_SPECIES_A : null,
    },
  };
}

function buildRichMeta(
  seed: number,
  extraSpecies: readonly string[],
  relicIds: readonly string[],
  outcome: 'victory' | 'gameover' = 'victory',
  floor = 5,
): MetaProgress {
  const initial = createDefaultMetaProgress(CONTENT_PACK);
  const run = buildTerminalRun(seed, outcome, {
    floor,
    maxFloors: 5,
    tick: 32,
    battlesWon: 7,
    pactedExtraSpeciesIds: extraSpecies,
    relics: relicIds,
  });
  return settleRunToMeta(initial, run, CONTENT_PACK);
}

function findSeedWithEliteOnFloor1(): {
  readonly seed: number;
  readonly run: RunState;
  readonly elite: EncounterNode;
} {
  for (let seed = 101; seed <= 500; seed += 1) {
    const run = createRun(seed, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      battleRewardMode: true,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      altarMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
    });
    const elite = run.dungeon.encounters.find((e) => !e.resolved && e.tier === 'elite');
    if (elite) return { seed, run, elite };
  }
  throw new Error('Could not find a seed with an elite encounter on floor 1');
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack,
): RunState {
  const w = state.dungeon.width;
  const h = state.dungeon.height;
  const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
    { dir: 'right', dx: -1, dy: 0 },
    { dir: 'left', dx: 1, dy: 0 },
    { dir: 'down', dx: 0, dy: -1 },
    { dir: 'up', dx: 0, dy: 1 },
  ];
  for (const candidate of dirs) {
    const px = encounter.pos.x + candidate.dx;
    const py = encounter.pos.y + candidate.dy;
    if (px < 0 || py < 0 || px >= w || py >= h) continue;
    const tile = state.dungeon.tiles[py * w + px];
    if (tile === 'wall') continue;
    const visible = [...state.dungeon.visible];
    const explored = [...state.dungeon.explored];
    visible[py * w + px] = true;
    explored[py * w + px] = true;
    const staged: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible,
        explored,
      },
    };
    const next = step(staged, { type: 'move', dir: candidate.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) return next;
  }
  throw new Error('Could not step into encounter');
}

function makeOneHitKillBattleState(battleRun: RunState): RunState {
  if (battleRun.battle === null) throw new Error('Expected battle state');
  const active = battleRun.party.members[battleRun.party.activeIndex]!;
  const weakEnemies: CreatureInstance[] = [
    {
      ...battleRun.battle.enemies[0]!,
      hp: 1,
      shield: 0,
      spd: 1,
    },
  ];
  return {
    ...battleRun,
    battle: {
      ...battleRun.battle,
      enemies: weakEnemies,
      pactTargetUid: weakEnemies[0]!.uid,
      skillCooldowns: {
        ...battleRun.battle.skillCooldowns,
        [`${active.uid}:${active.skillIds[0]}`]: 0,
      },
    },
  };
}

interface SceneTestBridge {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  metaProgress: MetaProgress | null;
  metaProtected: boolean;
  persistMeta: boolean;
  baseCampOpen: boolean;
  saveNotice: { readonly tone: string; readonly text: string } | null;
  relicToast: { readonly id: string; readonly name: string } | null;
  currentVm: UiViewModel;
  shrineOfferModal: { isOpen(): boolean } | null;
  audio: { playCue(cue: string, opts?: unknown): unknown };
  refreshViewModel(): void;
  dispatch(input: unknown): void;
  buildCurrentBaseCampView(): BaseCampView & { readonly chronicle?: MetaChronicleSummary };
  getCurrentChronicleSummary(): MetaChronicleSummary;
  handleExportMetaBackup(): MetaBackupExportResult;
  handleImportMetaBackup(code: string, mode: MetaBackupImportMode): MetaBackupStorageImportResult;
}

// =============================================================================
// Suite 1: Chronicle Summary Helper & ExploreScene.getCurrentChronicleSummary()
// =============================================================================

describe('R53-C Task 1A: buildChronicleSummaryForMeta & ExploreScene.getCurrentChronicleSummary()', () => {
  it('exports buildChronicleSummaryForMeta(meta) matching summarizeMetaChronicle for null, undefined, and populated meta', () => {
    const helper = (
      ExploreSceneModule as {
        buildChronicleSummaryForMeta?: (
          meta: MetaProgress | null | undefined,
        ) => MetaChronicleSummary;
      }
    ).buildChronicleSummaryForMeta;
    expect(typeof helper).toBe('function');

    const emptyNull = helper!(null);
    const emptyUndef = helper!(undefined);
    const expectedEmpty = summarizeMetaChronicle(null, CONTENT_PACK);
    expect(emptyNull).toEqual(expectedEmpty);
    expect(emptyUndef).toEqual(expectedEmpty);
    expect(emptyNull.totalRuns).toBe(0);
    expect(emptyNull.totalVictories).toBe(0);
    expect(emptyNull.recentRuns).toHaveLength(0);

    const richMeta = buildRichMeta(5301, [REAL_SPECIES_A, REAL_SPECIES_B], [REAL_RELIC_A]);
    const richSummary = helper!(richMeta);
    expect(richSummary).toEqual(summarizeMetaChronicle(richMeta, CONTENT_PACK));
    expect(richSummary.totalRuns).toBe(1);
    expect(richSummary.totalVictories).toBe(1);
    expect(richSummary.bestFloor).toBe(5);
    expect(richSummary.recentRuns).toHaveLength(1);
  });

  it('exposes getCurrentChronicleSummary() and populates BaseCampView chronicle in live & preview modes', () => {
    const richMeta = buildRichMeta(5302, [REAL_SPECIES_A], [REAL_RELIC_A]);
    const storage = new MemoryStorage();
    expect(saveMetaProgress(richMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    activeEnv = installEnv({ search: '', storage });
    const liveScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    liveScene.create();
    try {
      const summary = liveScene.getCurrentChronicleSummary();
      expect(summary).toEqual(summarizeMetaChronicle(richMeta, CONTENT_PACK));
      expect(summary.totalRuns).toBe(1);
      expect(summary.totalVictories).toBe(1);

      const campView = liveScene.buildCurrentBaseCampView();
      expect(campView.chronicle).toEqual(summarizeMetaChronicle(richMeta, CONTENT_PACK));

      // When metaProgress is explicitly null, getCurrentChronicleSummary returns clean empty summary without mutating metaProgress
      liveScene.metaProgress = null;
      const nullSummary = liveScene.getCurrentChronicleSummary();
      expect(nullSummary).toEqual(summarizeMetaChronicle(null, CONTENT_PACK));
      expect(liveScene.metaProgress).toBeNull();
    } finally {
      liveScene.dispose();
    }
    activeEnv.restore();

    // Preview mode always reports clean empty chronicle summary and ignores localStorage
    activeEnv = installEnv({ search: '?preview=base_camp', storage });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    previewScene.create();
    try {
      const previewSummary = previewScene.getCurrentChronicleSummary();
      expect(previewSummary).toEqual(summarizeMetaChronicle(null, CONTENT_PACK));
      expect(previewSummary.totalRuns).toBe(0);
    } finally {
      previewScene.dispose();
    }
  });
});

// =============================================================================
// Suite 2: ExploreScene.handleExportMetaBackup()
// =============================================================================

describe('R53-C Task 1B: ExploreScene.handleExportMetaBackup()', () => {
  it('rejects export in preview mode with { ok: false, reason: "invalid_meta" }', () => {
    activeEnv = installEnv({ search: '?preview=base_camp' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      const result = scene.handleExportMetaBackup();
      expect(result).toEqual({ ok: false, reason: 'invalid_meta' });
    } finally {
      scene.dispose();
    }
  });

  it('exports valid NC1 backup code when metaProgress is null (default meta) or populated, playing ui-click confirm', () => {
    const richMeta = buildRichMeta(5310, [REAL_SPECIES_A, REAL_SPECIES_B], [REAL_RELIC_A]);
    const storage = new MemoryStorage();
    expect(saveMetaProgress(richMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      // Populated meta export
      const exported = scene.handleExportMetaBackup();
      expect(exported.ok).toBe(true);
      if (!exported.ok) throw new Error('expected ok');
      expect(exported.code.startsWith('NC1-')).toBe(true);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      const decoded = importMetaBackupCode(exported.code, undefined, {
        mode: 'replace',
        content: CONTENT_PACK,
      });
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(decoded.meta.runsCompleted).toBe(1);
        expect(decoded.meta.bestFloor).toBe(5);
        expect(decoded.meta.chronicle?.length).toBe(1);
      }

      // Null meta fallback export (e.g. fresh isolated boot before first settle)
      cueSpy.mockClear();
      scene.metaProgress = null;
      const defaultExport = scene.handleExportMetaBackup();
      expect(defaultExport.ok).toBe(true);
      if (defaultExport.ok) {
        expect(defaultExport.code.startsWith('NC1-')).toBe(true);
      }
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'confirm' });

      // Invalid in-memory meta triggers focus cue and returns { ok: false, reason: 'invalid_meta' }
      cueSpy.mockClear();
      scene.metaProgress = {
        ...createDefaultMetaProgress(CONTENT_PACK),
        runsAttempted: -5,
      };
      const badExport = scene.handleExportMetaBackup();
      expect(badExport).toEqual({ ok: false, reason: 'invalid_meta' });
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Suite 3: ExploreScene.handleImportMetaBackup(code, mode)
// =============================================================================

describe('R53-C Task 1C: ExploreScene.handleImportMetaBackup(code, mode)', () => {
  it('returns { ok: false, reason: "storage_unavailable" } in preview mode without mutating storage', () => {
    const richMeta = buildRichMeta(5320, [REAL_SPECIES_A], [REAL_RELIC_A]);
    const exported = exportMetaBackupCode(richMeta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    if (!exported.ok) throw new Error('expected ok');

    activeEnv = installEnv({ search: '?preview=base_camp' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      const res = scene.handleImportMetaBackup(exported.code, 'replace');
      expect(res).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(activeEnv.storage.map.has(META_STORAGE_KEY)).toBe(false);
    } finally {
      scene.dispose();
    }
  });

  it('replace mode recovers from corrupted localStorage meta, lifts metaProtected, enables persistMeta, syncs Base Camp overlay, and plays unlock-chime', () => {
    const richMeta = buildRichMeta(5321, [REAL_SPECIES_A, REAL_SPECIES_B], [REAL_RELIC_A]);
    const exported = exportMetaBackupCode(richMeta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    if (!exported.ok) throw new Error('expected ok');

    const storage = new MemoryStorage();
    storage.setItem(META_STORAGE_KEY, '{corrupted_json!!!');

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      // Boot with corrupted meta sets metaProtected = true and persistMeta = false
      expect(scene.metaProtected).toBe(true);
      expect(scene.persistMeta).toBe(false);
      expect(scene.metaProgress).toBeNull();

      scene.baseCampOpen = true;
      scene.refreshViewModel();

      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const result = scene.handleImportMetaBackup(exported.code, 'replace');
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected ok');
      expect(result.mode).toBe('replace');
      expect(result.meta.runsCompleted).toBe(1);
      expect(result.meta.bestFloor).toBe(5);

      // Scene state lifted out of protected mode & synced
      expect(scene.metaProtected).toBe(false);
      expect(scene.persistMeta).toBe(true);
      expect(scene.metaProgress).toEqual(result.meta);
      expect(scene.getCurrentChronicleSummary().totalVictories).toBe(1);
      expect(scene.getCurrentChronicleSummary().bestFloor).toBe(5);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');

      // Storage persisted cleanly
      const reloaded = loadMetaSave(storage, { content: CONTENT_PACK });
      expect(reloaded.status).toBe('ok');
      if (reloaded.status === 'ok') {
        expect(reloaded.data.runsCompleted).toBe(1);
        expect(reloaded.data.bestFloor).toBe(5);
      }

      // Base Camp overlay DOM reflects updated meta stats after refreshViewModel()
      const baseCampRoot = activeEnv.host.findByClass('nc-basecamp-backdrop');
      expect(baseCampRoot).not.toBeNull();
      expect(baseCampRoot!.hidden).toBe(false);
      expect(baseCampRoot!.textContent).toContain('最高第 5 层');
      expect(scene.saveNotice).toBeNull();
    } finally {
      scene.dispose();
    }
  });

  it('merge mode monotonically combines stored meta with incoming NC1 backup code and updates scene + storage', () => {
    const existingMeta = buildRichMeta(
      5322,
      [REAL_SPECIES_A],
      [REAL_RELIC_A],
      'gameover',
      3,
    );
    const incomingMeta = buildRichMeta(
      5323,
      [REAL_SPECIES_B],
      [REAL_RELIC_B],
      'victory',
      5,
    );
    const incomingCode = exportMetaBackupCode(incomingMeta, { content: CONTENT_PACK });
    expect(incomingCode.ok).toBe(true);
    if (!incomingCode.ok) throw new Error('expected ok');

    const storage = new MemoryStorage();
    expect(saveMetaProgress(existingMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      const result = scene.handleImportMetaBackup(incomingCode.code, 'merge');
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected ok');
      expect(result.mode).toBe('merge');

      // Both species & both relics preserved monotonically, bestFloor = max(3, 5) = 5
      expect(result.meta.codex.entries[REAL_SPECIES_A]?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(result.meta.codex.entries[REAL_SPECIES_B]?.pactedCount).toBeGreaterThanOrEqual(1);
      expect(result.meta.unlockedRelicIds).toContain(REAL_RELIC_A);
      expect(result.meta.unlockedRelicIds).toContain(REAL_RELIC_B);
      expect(result.meta.bestFloor).toBe(5);
      expect(scene.metaProgress).toEqual(result.meta);
      expect(scene.getCurrentChronicleSummary().recentRuns.length).toBe(2);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
    } finally {
      scene.dispose();
    }
  });

  it('on invalid code or unreadable storage during merge, returns exact error reason, plays ui-click focus, and NEVER corrupts existing metaProgress', () => {
    const existingMeta = buildRichMeta(5324, [REAL_SPECIES_A], [REAL_RELIC_A]);
    const validCode = exportMetaBackupCode(existingMeta, { content: CONTENT_PACK });
    expect(validCode.ok).toBe(true);
    if (!validCode.ok) throw new Error('expected ok');

    const storage = new MemoryStorage();
    expect(saveMetaProgress(existingMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(
      true,
    );

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();
    try {
      const metaBefore = scene.metaProgress;
      expect(metaBefore).not.toBeNull();
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      // 1. Invalid format
      const badFmt = scene.handleImportMetaBackup('NOT-A-VALID-BACKUP', 'merge');
      expect(badFmt).toEqual({ ok: false, reason: 'invalid_format' });
      expect(scene.metaProgress).toBe(metaBefore);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
      expect(cueSpy).not.toHaveBeenCalledWith('unlock-chime');

      // 2. Checksum mismatch (tamper last char)
      cueSpy.mockClear();
      const lastChar = validCode.code[validCode.code.length - 1]!;
      const tampered =
        validCode.code.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');
      const badChecksum = scene.handleImportMetaBackup(tampered, 'replace');
      expect(badChecksum).toEqual({ ok: false, reason: 'checksum_mismatch' });
      expect(scene.metaProgress).toBe(metaBefore);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });

      // 3. Corrupted storage during merge -> existing_meta_unreadable
      cueSpy.mockClear();
      storage.setItem(META_STORAGE_KEY, '{broken');
      const unreadable = scene.handleImportMetaBackup(validCode.code, 'merge');
      expect(unreadable).toEqual({ ok: false, reason: 'existing_meta_unreadable' });
      expect(scene.metaProgress).toBe(metaBefore);
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      scene.dispose();
    }
    activeEnv.restore();

    // 4. Storage unavailable in live mode -> storage_unavailable + focus cue
    activeEnv = installEnv({ search: '', storage: null });
    const noStorageScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    noStorageScene.create();
    try {
      const cueSpy = vi.spyOn(noStorageScene.audio, 'playCue');
      const noStorageRes = noStorageScene.handleImportMetaBackup(validCode.code, 'replace');
      expect(noStorageRes).toEqual({ ok: false, reason: 'storage_unavailable' });
      expect(noStorageScene.metaProgress).toBeNull();
      expect(cueSpy).toHaveBeenCalledWith('ui-click', { variant: 'focus' });
    } finally {
      noStorageScene.dispose();
    }
  });
});

// =============================================================================
// Suite 4: Remove Redundant Explore relicToast After battle_reward_claimed
// =============================================================================

describe('R53-C Task 2: Remove redundant explore relicToast after battle_reward_claimed while preserving all other relic sources & feedback', () => {
  it('does NOT pop relicToast on battle_reward_claimed while keeping unlock-chime, headline whisper, relic tray entry, and immediate run save persistence intact', () => {
    const { seed, run, elite } = findSeedWithEliteOnFloor1();
    const eliteBattle = makeOneHitKillBattleState(stepIntoEncounter(run, elite, CONTENT_PACK));

    const storage = new MemoryStorage();
    // Use default non-isolated URL so run persistence is active!
    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge;
    scene.create();

    try {
      const cueSpy = vi.spyOn(scene.audio, 'playCue');
      scene.runState = eliteBattle;
      scene.refreshViewModel();

      // Defeat elite -> pendingBattleReward opens
      scene.dispatch({ type: 'use_skill', skillIndex: 0, targetIndex: 0 });
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.pendingBattleReward).toBeDefined();
      const chosenId = scene.runState!.pendingBattleReward!.relicIds[0]!;
      const chosenDef = CONTENT_PACK.relics.find((r) => r.id === chosenId);

      // Clear storage spy/map before claiming so we verify immediate synchronous save persistence
      storage.map.delete(RUN_STORAGE_KEY);
      cueSpy.mockClear();

      // Claim battle reward via [1]
      activeEnv.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });

      // 1. Zero redundant relicToast on scene, ViewModel, AND HUD DOM
      expect(scene.relicToast).toBeNull();
      expect(scene.currentVm.relicToast ?? null).toBeNull();
      const hudRelicToast = activeEnv.host.findByClass('nc-relic-toast');
      expect(hudRelicToast?.hidden).toBe(true);

      // 2. Relic acquisition, relic tray entry, audio unlock-chime, headline whisper, and immediate run save are 100% intact
      expect(scene.runState!.pendingBattleReward).toBeUndefined();
      expect(scene.shrineOfferModal?.isOpen()).toBe(false);
      expect(scene.runState!.relics.map((r) => r.id)).toContain(chosenId);
      expect(scene.currentVm.relics.map((r) => r.id)).toContain(chosenId);
      expect(cueSpy).toHaveBeenCalledWith('unlock-chime');
      expect(scene.currentVm.latestEventLine).toContain('战利择遗');
      if (chosenDef) {
        expect(scene.currentVm.latestEventLine).toContain(chosenDef.name);
      }

      // Immediate synchronous run persistence occurred on battle_reward_claimed
      const persistedRun = loadRunSave(storage);
      expect(persistedRun.status).toBe('ok');
      if (persistedRun.status === 'ok') {
        expect(persistedRun.data.state.relics.map((r) => r.id)).toContain(chosenId);
        expect(persistedRun.data.state.pendingBattleReward).toBeUndefined();
      }
    } finally {
      scene.dispose();
    }
  });

  it('preserves relicToast for shrine_claimed, vault_resolved, altar_resolved (charge_and_relic), and boss_defeated (relicRewardGranted)', () => {
    activeEnv = installEnv({ search: '?new=1&seed=5340' });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      updatePresentationState(
        input: unknown,
        prevState: RunState,
        nextState: RunState,
        prevBattleView: unknown,
      ): void;
    };
    scene.create();

    try {
      const base = scene.runState!;
      const relicIds = CONTENT_PACK.relics.slice(0, 4).map((r) => r.id);
      const withRelic = (prev: RunState, id: string, lastEvents: RunState['lastEvents']): RunState => ({
        ...prev,
        phase: 'explore',
        relics: [
          ...prev.relics,
          { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        lastEvents,
      });

      const getToast = () => scene.relicToast;

      // 1. shrine_claimed
      scene.relicToast = null;
      const shrineNext = withRelic(base, relicIds[0]!, [
        { type: 'shrine_claimed', shrineId: 'shrine_0', pos: { x: 1, y: 1 } },
      ]);
      scene.updatePresentationState({ type: 'choose_reward', optionIndex: 0 }, base, shrineNext, null);
      expect(getToast()?.id).toBe(relicIds[0]);

      // 2. vault_resolved
      scene.relicToast = null;
      const vaultNext = withRelic(base, relicIds[1]!, [
        {
          type: 'vault_resolved',
          vaultId: 'vault_0',
          choice: 'plunder',
          relicId: relicIds[1]!,
          healed: 0,
          hostilityDelta: 10,
          alertedEncounterIds: [],
        },
      ]);
      scene.updatePresentationState({ type: 'choose_vault', choice: 'plunder' }, base, vaultNext, null);
      expect(getToast()?.id).toBe(relicIds[1]);

      // 3. altar_resolved (charge_and_relic)
      scene.relicToast = null;
      const altarNext = withRelic(base, relicIds[2]!, [
        {
          type: 'altar_resolved',
          altarId: 'altar_0',
          kind: 'charge_pact',
          choice: 'offer',
          hpSacrificed: 12,
          effect: 'charge_and_relic',
          relicId: relicIds[2]!,
        },
      ]);
      scene.updatePresentationState({ type: 'choose_altar', choice: 'offer' }, base, altarNext, null);
      expect(getToast()?.id).toBe(relicIds[2]);

      // 4. boss_defeated (relicRewardGranted: true)
      scene.relicToast = null;
      const bossNext = withRelic(base, relicIds[3]!, [
        {
          type: 'boss_defeated',
          bossUid: 'boss_0',
          archetypeId: 'f3_abyss',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: true,
          relicId: relicIds[3]!,
        },
      ]);
      scene.updatePresentationState({ type: 'use_skill', skillIndex: 0, targetIndex: 0 }, base, bossNext, null);
      expect(getToast()?.id).toBe(relicIds[3]);
    } finally {
      scene.dispose();
    }
  });

  it('mounts ChronicleModal end-to-end from Base Camp [H] button, refreshes live on NC1 import, blocks KeyC while open, and cleans up on shutdown', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const richMeta = buildRichMeta(5399, [REAL_SPECIES_A], [REAL_RELIC_A]);
    const exported = exportMetaBackupCode(richMeta, { content: CONTENT_PACK });
    expect(exported.ok).toBe(true);
    const backupCode = exported.ok ? exported.code : '';

    const storage = new MemoryStorage();
    expect(saveMetaProgress(baseMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      chronicleModal: { isOpen(): boolean; close(): void } | null;
      codexModal: { isOpen(): boolean } | null;
      openBaseCampFromSettlement: () => void;
      handleKeyDown: (ev: {
        code: string;
        key: string;
        repeat: boolean;
        defaultPrevented: boolean;
        ctrlKey: boolean;
        metaKey: boolean;
        altKey: boolean;
        target: unknown;
        preventDefault: () => void;
      }) => void;
    };
    scene.create();
    try {
      expect(scene.chronicleModal).not.toBeNull();
      expect(scene.chronicleModal?.isOpen()).toBe(false);

      // Open Base Camp so [H] 夜行志 button becomes visible & interactive
      scene.openBaseCampFromSettlement();
      const chronicleBtn = activeEnv.host.findByClass('nc-basecamp-chronicle-btn');
      expect(chronicleBtn).not.toBeNull();
      expect(chronicleBtn?.hidden).toBe(false);
      expect(chronicleBtn?.disabled).toBe(false);
      chronicleBtn?.click();
      expect(scene.chronicleModal?.isOpen()).toBe(true);

      const modalRoot = activeEnv.host.findByClass('nc-chronicle-backdrop');
      expect(modalRoot).not.toBeNull();
      expect(modalRoot?.hidden).toBe(false);
      expect(modalRoot?.textContent).toContain('夜行志与跨设备备份');

      // While Chronicle modal is open, pressing KeyC must not open Codex on top
      let prevented = false;
      scene.handleKeyDown({
        code: 'KeyC',
        key: 'c',
        repeat: false,
        defaultPrevented: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        target: activeEnv.host,
        preventDefault: () => {
          prevented = true;
        },
      });
      expect(prevented).toBe(true);
      expect(scene.codexModal?.isOpen()).toBe(false);

      // Importing a real NC1 backup while Chronicle modal is open refreshes the open modal immediately
      const importRes = scene.handleImportMetaBackup(backupCode, 'merge');
      expect(importRes.ok).toBe(true);
      expect(scene.chronicleModal?.isOpen()).toBe(true);
      expect(modalRoot?.textContent).toContain('近 1 / 10 局');
      expect(modalRoot?.textContent).toContain('凯旋');
      expect(modalRoot?.textContent).toContain('檐鸣兽 · 苔蚀兽 · 烛烬兽');
      const livePreviewNotice = activeEnv.host.findByClass('nc-chronicle-preview-notice');
      expect(livePreviewNotice?.hidden).toBe(true);
    } finally {
      scene.dispose();
    }
    expect(scene.chronicleModal).toBeNull();
    activeEnv.restore();

    // Preview ?preview=base_camp opens Chronicle modal with sample runs and preview lockout
    activeEnv = installEnv({ search: '?preview=base_camp' });
    const previewScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      chronicleModal: { isOpen(): boolean } | null;
    };
    previewScene.create();
    try {
      const previewChronicleBtn = activeEnv.host.findByClass('nc-basecamp-chronicle-btn');
      expect(previewChronicleBtn?.hidden).toBe(false);
      previewChronicleBtn?.click();
      expect(previewScene.chronicleModal?.isOpen()).toBe(true);
      const previewModal = activeEnv.host.findByClass('nc-chronicle-backdrop');
      expect(previewModal?.hidden).toBe(false);
      expect(previewModal?.textContent).toContain('近 2 / 10 局');
      expect(previewModal?.textContent).toContain('凯旋');
      const previewNotice = activeEnv.host.findByClass('nc-chronicle-preview-notice');
      expect(previewNotice?.hidden).toBe(false);
    } finally {
      previewScene.dispose();
    }
    expect(previewScene.chronicleModal).toBeNull();
  });

  it('[R53-Audit P1-1] syncs live Codex modal & currentVm.codex immediately after NC1 merge and replace rollback in Base Camp', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const richMeta = buildRichMeta(5388, [REAL_SPECIES_A, REAL_SPECIES_B], [REAL_RELIC_A]);
    const richExport = exportMetaBackupCode(richMeta, { content: CONTENT_PACK });
    const baseExport = exportMetaBackupCode(baseMeta, { content: CONTENT_PACK });
    expect(richExport.ok).toBe(true);
    expect(baseExport.ok).toBe(true);

    const storage = new MemoryStorage();
    expect(saveMetaProgress(baseMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      openBaseCampFromSettlement: () => void;
      toggleCodex: () => void;
      codexModal: { isOpen(): boolean; close(): void } | null;
      currentVm: {
        codex: {
          discovered: number;
          entries: readonly { speciesId: string; boundCount: number; discovered: boolean }[];
        };
      };
    };
    scene.create();
    try {
      scene.openBaseCampFromSettlement();
      const beforeBound = scene.currentVm.codex.entries.filter((e) => e.boundCount > 0).length;
      expect(beforeBound).toBe(3);

      // Merge-import rich backup with +2 bound species while idle in Base Camp
      const mergeRes = scene.handleImportMetaBackup(richExport.ok ? richExport.code : '', 'merge');
      expect(mergeRes.ok).toBe(true);
      const afterMergeBound = scene.currentVm.codex.entries.filter((e) => e.boundCount > 0).length;
      expect(afterMergeBound).toBe(richMeta.codex.pactedSpeciesCount);
      expect(
        scene.currentVm.codex.entries.find((e) => e.speciesId === REAL_SPECIES_A)?.boundCount,
      ).toBeGreaterThan(0);
      expect(
        scene.currentVm.codex.entries.find((e) => e.speciesId === REAL_SPECIES_B)?.boundCount,
      ).toBeGreaterThan(0);

      // Opening Codex right after import must render updated bound count (not stale pre-import count)
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      const codexRoot = activeEnv.host.findByClass('nc-codex-backdrop');
      expect(codexRoot?.textContent).toContain(`已结契 ${richMeta.codex.pactedSpeciesCount}/`);
      scene.codexModal?.close();

      // Replace-import rollback back to starter meta must also update currentVm.codex immediately
      const replaceRes = scene.handleImportMetaBackup(baseExport.ok ? baseExport.code : '', 'replace');
      expect(replaceRes.ok).toBe(true);
      const afterReplaceBound = scene.currentVm.codex.entries.filter((e) => e.boundCount > 0).length;
      expect(afterReplaceBound).toBe(baseMeta.codex.pactedSpeciesCount);
      expect(
        scene.currentVm.codex.entries.find((e) => e.speciesId === REAL_SPECIES_A)?.boundCount,
      ).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('[R53-Audit P2-1] blocks NC1 import in isolated ?seed= / ?fresh=1 sandbox without mutating localStorage or flipping persistMeta', () => {
    const richMeta = buildRichMeta(5377, [REAL_SPECIES_A], [REAL_RELIC_A]);
    const richExport = exportMetaBackupCode(richMeta, { content: CONTENT_PACK });
    expect(richExport.ok).toBe(true);

    for (const search of ['?seed=42', '?fresh=1']) {
      const storage = new MemoryStorage();
      activeEnv = installEnv({ search, storage });
      const scene = new ExploreScene({
        uiContainer: activeEnv.host as unknown as HTMLElement,
      }) as unknown as SceneTestBridge & {
        persistMeta: boolean;
        metaProtected: boolean;
      };
      scene.create();
      try {
        expect(scene.persistMeta).toBe(false);
        expect(scene.metaProtected).toBe(false);

        const res = scene.handleImportMetaBackup(richExport.ok ? richExport.code : '', 'replace');
        expect(res).toEqual({ ok: false, reason: 'storage_unavailable' });
        expect(scene.persistMeta).toBe(false);
        expect(storage.map.size).toBe(0);
      } finally {
        scene.dispose();
      }
      activeEnv.restore();
    }
  });

  it('[Stage 7.5] enforces 2-step inline replace confirmation with NC1 downgrade preview in ExploreScene + ChronicleModal and fails closed in isolated/preview modes', () => {
    const baseMeta = createDefaultMetaProgress(CONTENT_PACK);
    const richMeta = buildRichMeta(7555, [REAL_SPECIES_A, REAL_SPECIES_B], [REAL_RELIC_A]);
    const baseExport = exportMetaBackupCode(baseMeta, { content: CONTENT_PACK });
    expect(baseExport.ok).toBe(true);
    if (!baseExport.ok) return;

    const storage = new MemoryStorage();
    expect(saveMetaProgress(richMeta, storage, undefined, { content: CONTENT_PACK }).ok).toBe(true);

    activeEnv = installEnv({ search: '', storage });
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      openBaseCampFromSettlement: () => void;
      openChronicle: () => void;
      handleInspectMetaBackup: (code: string) => {
        readonly ok: boolean;
        readonly isDowngradeVsCurrent?: boolean;
        readonly reason?: string;
      };
    };
    scene.create();
    try {
      scene.openBaseCampFromSettlement();
      scene.openChronicle();

      const textarea = activeEnv.host.findByClass('nc-chronicle-backup-input')! as unknown as {
        value: string;
      };
      const replaceBtn = activeEnv.host.findByClass('nc-chronicle-import-replace-btn')!;
      const statusEl = activeEnv.host.findByClass('nc-chronicle-backup-status')!;
      const rawBefore = storage.map.get(META_STORAGE_KEY);
      const inspectDirect = scene.handleInspectMetaBackup(baseExport.code);
      expect(inspectDirect.ok).toBe(true);
      expect(inspectDirect.isDowngradeVsCurrent).toBe(true);
      expect(storage.map.get(META_STORAGE_KEY)).toBe(rawBefore);

      // 1st click on replace with lower-progress NC1 warns & arms WITHOUT overwriting storage
      textarea.value = baseExport.code;
      replaceBtn.click();
      expect(replaceBtn.textContent).toBe('确认覆盖导入');
      expect(statusEl.textContent).toContain('低于当前档案');
      expect(storage.map.get(META_STORAGE_KEY)).toBe(rawBefore);

      // 2nd click confirms replace & updates storage/metaProgress cleanly
      replaceBtn.click();
      expect(replaceBtn.textContent).toBe('覆盖导入');
      expect(statusEl.textContent).toContain('已覆盖导入备份码');
      expect(scene.metaProgress?.codex.pactedSpeciesCount).toBe(baseMeta.codex.pactedSpeciesCount);
    } finally {
      scene.dispose();
    }
    activeEnv.restore();
    activeEnv = null;

    // Isolated ?seed= mode fails closed on inspect without touching storage
    const isoStorage = new MemoryStorage();
    activeEnv = installEnv({ search: '?seed=7555', storage: isoStorage });
    const isoScene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneTestBridge & {
      handleInspectMetaBackup: (code: string) => { readonly ok: boolean; readonly reason?: string };
    };
    isoScene.create();
    try {
      expect(isoScene.handleInspectMetaBackup(baseExport.code)).toEqual({
        ok: false,
        reason: 'storage_unavailable',
      });
      expect(isoStorage.map.size).toBe(0);
    } finally {
      isoScene.dispose();
    }
    activeEnv.restore();
    activeEnv = null;
  });

  it('wires Chronicle modal mount and destroy cleanly in ExploreScene.ts', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(src).toContain('mountChronicleModal');
    expect(src).toContain('chronicleModal?.destroy()');
  });
});
