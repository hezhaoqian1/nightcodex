/**
 * R65-A Strict RED -> GREEN Verification Suite:
 * 1. [R63-1][P1] Malformed clan/element/speciesId/affixes prototype-key & null crash hardening
 *    across src/render/creatures.ts, src/ui/liveAdapter.ts, and src/ui/pactReplaceModal.ts
 * 2. [R63-2][P1 + P2] Malformed MetaProgress crash & legacy denominator split parity
 *    in src/ui/baseCampView.ts
 * 3. [R63-4][P2] Malformed dungeon dimension RangeError & unbounded scratch retention guard
 *    in src/ui/liveAdapter.ts (projectDungeon)
 * 4. [07:27] #2 Double-affix truncation visibility in src/ui/pactReplaceModal.ts
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  disposeCreatureCaches,
  drawCreature,
  prewarmCreatureRenderer,
  type CreatureRenderSpec,
} from '../src/render/creatures';
import { CLAN_LABELS, ELEMENT_LABELS } from '../src/render/palette';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { createRun, type RunState } from '../src/sim/index';
import { buildBaseCampView, buildLiveBaseCampView } from '../src/ui/baseCampView';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

// =============================================================================
// Minimal Canvas2D Recorder (tracks save/restore balance & non-finite args)
// =============================================================================

interface SpyCanvas2D {
  readonly ctx: CanvasRenderingContext2D;
  readonly nonFinite: string[];
  readonly getSaveDepth: () => number;
  readonly getDrawOps: () => number;
}

function createSpyCanvas2D(): SpyCanvas2D {
  let saveDepth = 0;
  let drawOps = 0;
  const nonFinite: string[] = [];
  const check = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFinite.push(`${op}:${String(n)}`);
      }
    }
  };
  const noop = (): void => {};

  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    globalCompositeOperation: 'source-over',
    save(): void {
      saveDepth += 1;
    },
    restore(): void {
      saveDepth -= 1;
    },
    setTransform: noop,
    resetTransform: noop,
    getTransform: () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 }),
    translate(x: number, y: number): void {
      check('translate', [x, y]);
    },
    scale(x: number, y: number): void {
      check('scale', [x, y]);
    },
    rotate(a: number): void {
      check('rotate', [a]);
    },
    clearRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo(x: number, y: number): void {
      check('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      check('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      check('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      check('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, sa: number, ea: number): void {
      check('arc', [x, y, r, sa, ea]);
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      sa: number,
      ea: number,
    ): void {
      check('ellipse', [x, y, rx, ry, rot, sa, ea]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      check('rect', [x, y, w, h]);
    },
    clip: noop,
    fill(): void {
      drawOps += 1;
    },
    stroke(): void {
      drawOps += 1;
    },
    fillRect(x: number, y: number, w: number, h: number): void {
      check('fillRect', [x, y, w, h]);
      drawOps += 1;
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      check('strokeRect', [x, y, w, h]);
      drawOps += 1;
    },
    drawImage: noop,
    setLineDash: noop,
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradient {
      check('createLinearGradient', [x0, y0, x1, y1]);
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
    createRadialGradient(
      x0: number,
      y0: number,
      r0: number,
      x1: number,
      y1: number,
      r1: number,
    ): CanvasGradient {
      check('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
      return { addColorStop: noop } as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    nonFinite,
    getSaveDepth: () => saveDepth,
    getDrawOps: () => drawOps,
  };
}

// =============================================================================
// Minimal Headless DOM Harness for PactReplaceModal
// =============================================================================

class StubNode {
  public parentNode: StubNode | null = null;
  public isConnected = true;
}

class StubElement extends StubNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private _text = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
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

  public set textContent(val: string) {
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild(child: StubElement): StubElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof StubElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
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
    return this.children.some((c) => c.contains(target));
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

  public getContext(): CanvasRenderingContext2D | null {
    return createSpyCanvas2D().ctx;
  }

  public findAll(predicate: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): StubElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

class StubButtonElement extends StubElement {
  constructor() {
    super('button');
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeRestore: (() => void) | null = null;

function installStubDom(): { readonly host: StubElement; readonly restore: () => void } {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div');
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): StubElement {
      return tag.toLowerCase() === 'button' ? new StubButtonElement() : new StubElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const win = {
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: StubNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: StubButtonElement,
    configurable: true,
    writable: true,
  });

  const restore = (): void => {
    for (const key of DOM_GLOBALS) {
      const desc = prev.get(key);
      if (desc === undefined) {
        delete (globalThis as Record<string, unknown>)[key];
      } else {
        Object.defineProperty(globalThis, key, desc);
      }
    }
  };
  activeRestore = restore;
  return { host, restore };
}

function makeUnit(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 62,
    maxHp: overrides.maxHp ?? 84,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

afterEach(() => {
  disposeCreatureCaches();
  vi.restoreAllMocks();
  if (activeRestore !== null) {
    activeRestore();
    activeRestore = null;
  }
});

// =============================================================================
// 1. [R63-1][P1] Malformed clan / element / speciesId / affixes Hardening
// =============================================================================

describe('[R63-1][P1] creatures.ts prototype-key, null speciesId & malformed affixes hardening', () => {
  it('safely renders malformed/prototype-key clan & element without crashing withAlpha()/hexToRgb() and preserves save/restore balance', () => {
    const badClans: readonly unknown[] = [
      'toString',
      'constructor',
      '__proto__',
      'valueOf',
      'unknown_clan',
      '',
      null,
      undefined,
      42,
    ];
    const badElements: readonly unknown[] = [
      'toString',
      'constructor',
      '__proto__',
      'hasOwnProperty',
      'unknown_element',
      '',
      null,
      undefined,
      99,
    ];

    const spy = createSpyCanvas2D();
    for (let i = 0; i < badClans.length; i += 1) {
      const badSpec = {
        speciesId: `corrupt_${i}`,
        clan: badClans[i],
        element: badElements[i],
        isBoss: i % 2 === 0,
        hitFlash: i % 3 === 0 ? 0.5 : 0,
        affixes: ['affix_night_stride'],
      } as unknown as CreatureRenderSpec;

      expect(() => drawCreature(spy.ctx, badSpec, 96, 96, 96, 1.2)).not.toThrow();
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.nonFinite).toEqual([]);
      expect(spy.getDrawOps()).toBeGreaterThan(0);
    }
  });

  it('safely guards nullish / non-string speciesId and non-array or null-element affixes in drawCreature & prewarmCreatureRenderer', () => {
    const spy = createSpyCanvas2D();
    const malformedSpecs: readonly unknown[] = [
      { speciesId: null, clan: 'corrode', element: 'wood' },
      { speciesId: undefined, clan: 'seal', element: 'earth' },
      { speciesId: 12345, clan: 'echo', element: 'metal' },
      { speciesId: { toString: () => 'x' }, clan: 'ember', element: 'fire' },
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal', affixes: 'not-an-array' },
      { speciesId: 'echo_eave', clan: 'echo', element: 'metal', affixes: { length: 2 } },
      {
        speciesId: 'seal_stele',
        clan: 'seal',
        element: 'earth',
        affixes: [null, undefined, 42, { bad: true }, 'affix_stone_shell'],
      },
      null,
      undefined,
    ];

    for (const rawSpec of malformedSpecs) {
      expect(() =>
        drawCreature(spy.ctx, rawSpec as CreatureRenderSpec, 96, 96, 96, 0.5),
      ).not.toThrow();
      expect(spy.getSaveDepth()).toBe(0);
      expect(spy.nonFinite).toEqual([]);
    }

    expect(() =>
      prewarmCreatureRenderer(malformedSpecs as CreatureRenderSpec[], [64], spy.ctx),
    ).not.toThrow();
    expect(spy.getSaveDepth()).toBe(0);
  });
});

describe('[R63-1][P1] liveAdapter.ts prototype-key clan/element sanitization in projectUnit & projectCodex', () => {
  it('never leaks prototype keys (toString/constructor/__proto__) or invalid clan/element into UiViewModel party, battle, or codex entries', () => {
    const baseRun = createRun(65001, {
      content: CONTENT_PACK,
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
    });

    const m0 = baseRun.party.members[0]!;
    const m1 = baseRun.party.members[1]!;
    const m2 = baseRun.party.members[2]!;

    const poisonedRun: RunState = {
      ...baseRun,
      party: {
        ...baseRun.party,
        activeIndex: 0,
        members: [
          {
            ...m0,
            clan: 'toString' as unknown as typeof m0.clan,
            element: 'constructor' as unknown as typeof m0.element,
          },
          {
            ...m1,
            speciesId: 'custom_unknown_beast_r65',
            clan: '__proto__' as unknown as typeof m1.clan,
            element: 'valueOf' as unknown as typeof m1.element,
          },
          {
            ...m2,
            speciesId: 'custom_null_beast_r65',
            clan: null as unknown as typeof m2.clan,
            element: undefined as unknown as typeof m2.element,
          },
        ],
      },
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
      lastEvents: [
        {
          type: 'boss_element_shifted',
          bossUid: 'boss_test_1',
          fromElement: 'toString' as unknown as 'metal',
          toElement: 'constructor' as unknown as 'fire',
          phase: 2,
        },
      ],
    };

    const vm = projectRunStateToViewModel(poisonedRun, { content: CONTENT_PACK });

    // 1. Every projected party unit MUST have a valid whitelisted ClanId & ElementId
    expect(vm.party).toHaveLength(3);
    for (const unit of vm.party) {
      expect(Object.prototype.hasOwnProperty.call(CLAN_LABELS, unit.clan), `unit ${unit.speciesId} clan=${String(unit.clan)}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, unit.element), `unit ${unit.speciesId} element=${String(unit.element)}`).toBe(true);
    }
    // Known species echo_eave recovers its canonical clan/element from species catalog
    expect(vm.party[0]!.clan).toBe('echo');
    expect(vm.party[0]!.element).toBe('metal');

    // 2. Every codex entry (including custom party fallback entries) MUST have valid whitelisted ClanId & ElementId
    const customCodexA = vm.codex.entries.find((e) => e.speciesId === 'custom_unknown_beast_r65');
    const customCodexB = vm.codex.entries.find((e) => e.speciesId === 'custom_null_beast_r65');
    expect(customCodexA).toBeDefined();
    expect(customCodexB).toBeDefined();
    for (const entry of vm.codex.entries) {
      expect(Object.prototype.hasOwnProperty.call(CLAN_LABELS, entry.clan), `codex ${entry.speciesId} clan=${String(entry.clan)}`).toBe(true);
      expect(Object.prototype.hasOwnProperty.call(ELEMENT_LABELS, entry.element), `codex ${entry.speciesId} element=${String(entry.element)}`).toBe(true);
    }

    // 3. Malformed boss_element_shifted event must never leak Object.prototype Function stringification
    expect(vm.latestEventLine ?? '').not.toContain('function');
    expect(vm.latestEventLine ?? '').not.toContain('toString');
    expect(vm.latestEventLine ?? '').not.toContain('constructor');
  });
});

describe('[R63-1][P1] pactReplaceModal.ts prototype-key clan/element & malformed affix hardening', () => {
  it('renders cleanly without throwing when target or slot clan/element/affix polarity are prototype keys or invalid values', () => {
    const { host } = installStubDom();
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const malformedReq: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '异常夜兽',
      targetSpeciesId: 'echo_eave',
      targetClan: 'toString' as unknown as PactReplaceRequest['targetClan'],
      targetElement: 'constructor' as unknown as PactReplaceRequest['targetElement'],
      chancePct: 65,
      recommendedSlotIndex: 1,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnit({
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            clan: '__proto__' as unknown as UnitView['clan'],
            element: 'toString' as unknown as UnitView['element'],
            isActive: true,
            affixes: 'not-an-array' as unknown as UnitView['affixes'],
          }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'unknown_clan' as unknown as UnitView['clan'],
            element: undefined as unknown as UnitView['element'],
            row: 'back',
            affixes: [
              null as unknown as UnitView['affixes'][number],
              {
                id: 'bad_affix',
                name: '异纹',
                polarity: 'toString' as unknown as UnitView['affixes'][number]['polarity'],
                summary: null as unknown as string,
              },
            ],
          }),
          isLivingActive: false,
          isRecommended: true,
        },
      ],
    };

    try {
      expect(() => modal.open(malformedReq)).not.toThrow();
      const text = host.textContent;
      expect(text).not.toContain('undefined');
      expect(text).not.toContain('NaN');
      expect(text).not.toContain('function');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. [R63-2][P1 + P2] baseCampView.ts Malformed MetaProgress & Denominator Parity
// =============================================================================

describe('[R63-2][P1 + P2] baseCampView.ts malformed MetaProgress crash & denominator split parity', () => {
  it('[P1] safely projects buildLiveBaseCampView when meta.codex is null/undefined and lastRunSummary/lastRunUnlocks arrays are malformed', () => {
    const base = createDefaultMetaProgress(CONTENT_PACK);
    const malformedCases: readonly unknown[] = [
      {
        ...base,
        codex: null,
        selectedStarterIds: 'not-an-array',
        lastRunSummary: {
          outcome: 'defeat',
          floorReached: 2,
          maxFloors: 5,
          battlesWon: 4,
          newlyPactedSpeciesIds: ['corrode_rust', null, 123],
          difficultyId: 'standard',
          deathCause: null,
          relicsCollected: 1,
        },
        lastRunUnlocks: [null, 'bad', { id: 'u1', kind: 'starter_species', title: '碑印兽', detail: '已解锁', speciesId: 'seal_stele' }],
      },
      {
        ...base,
        codex: undefined,
        lastRunSummary: {
          outcome: 'victory',
          floorReached: 5,
          maxFloors: 5,
          battlesWon: 12,
          newlyPactedSpeciesIds: 'not-an-array',
          difficultyId: 'standard',
          deathCause: null,
          relicsCollected: 4,
        },
        lastRunUnlocks: 'not-an-array',
      },
      {
        ...base,
        codex: 42,
        lastRunSummary: {
          outcome: 'defeat',
          floorReached: Number.NaN,
          maxFloors: Number.NaN,
          battlesWon: Number.NaN,
          newlyPactedSpeciesIds: null,
          difficultyId: 'standard',
          deathCause: null,
          relicsCollected: Number.NaN,
        },
        lastRunUnlocks: null,
      },
    ];

    for (const badMeta of malformedCases) {
      expect(() =>
        buildLiveBaseCampView({
          content: CONTENT_PACK,
          meta: badMeta as MetaProgress,
        }),
      ).not.toThrow();

      const view = buildLiveBaseCampView({
        content: CONTENT_PACK,
        meta: badMeta as MetaProgress,
      });
      expect(Number.isFinite(view.globalBonusPct)).toBe(true);
      expect(view.codexTotalSpecies).toBe(CONTENT_PACK.species.length);
      expect(view.lastRun).not.toBeNull();
      expect(Number.isFinite(view.lastRun!.bonusPctAfter)).toBe(true);
      expect(view.globalBonusPct).toBe(view.lastRun!.bonusPctAfter);
    }
  });

  it('[P2] keeps header globalBonusPct and lastRun.bonusPctAfter strictly unified across partial legacy saves, entries-derived saves, and full legacy 48/48 saves', () => {
    const base = createDefaultMetaProgress(CONTENT_PACK);
    const totalNow = CONTENT_PACK.species.length;
    expect(totalNow).toBeGreaterThan(48);

    // Case A: Synthetic partial legacy save (empty entries, 24/48, 500 bp) WITH lastRunSummary
    // Previously buildBaseCampView kept 5.0% while buildLiveBaseCampView recomputed 2.9% -> split on same screen!
    const partialSyntheticLegacy: MetaProgress = {
      ...base,
      codex: {
        entries: {},
        pactedSpeciesCount: 24,
        totalSpeciesCount: 48,
        globalBonusBp: 500,
      },
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 3,
        maxFloors: 5,
        battlesWon: 6,
        newlyPactedSpeciesIds: [],
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 2,
        codexBoundBefore: 23,
      },
      lastRunUnlocks: [],
    };
    const directPartial = buildBaseCampView({ content: CONTENT_PACK, meta: partialSyntheticLegacy });
    const livePartial = buildLiveBaseCampView({ content: CONTENT_PACK, meta: partialSyntheticLegacy });
    expect(livePartial.globalBonusPct).toBe(directPartial.globalBonusPct);
    expect(livePartial.lastRun?.bonusPctAfter).toBe(livePartial.globalBonusPct);
    expect(livePartial.lastRun?.codexBoundAfter).toBe(livePartial.codexBoundCount);
    expect(livePartial.lastRun?.codexTotal).toBe(livePartial.codexTotalSpecies);

    // Case B: Real legacy partial save with 24 entries, totalSpeciesCount: 48, globalBonusBp: 500
    const legacy24Entries: Record<string, MetaProgress['codex']['entries'][string]> = {};
    for (const sp of CONTENT_PACK.species.slice(0, 24)) {
      legacy24Entries[sp.id] = {
        speciesId: sp.id,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const realPartialLegacy: MetaProgress = {
      ...partialSyntheticLegacy,
      codex: {
        entries: legacy24Entries,
        pactedSpeciesCount: 24,
        totalSpeciesCount: 48,
        globalBonusBp: 500,
      },
    };
    const expected24Bp = Math.min(1000, Math.floor((24 * 1000) / totalNow));
    const expected24Pct = Math.round(expected24Bp / 10) / 10;
    const directRealPartial = buildBaseCampView({ content: CONTENT_PACK, meta: realPartialLegacy });
    const liveRealPartial = buildLiveBaseCampView({ content: CONTENT_PACK, meta: realPartialLegacy });
    expect(directRealPartial.globalBonusPct).toBe(expected24Pct);
    expect(liveRealPartial.globalBonusPct).toBe(expected24Pct);
    expect(liveRealPartial.lastRun?.bonusPctAfter).toBe(expected24Pct);

    // Case C: Entries-derived count > pactedSpeciesCount (stale 0 pactedSpeciesCount + 0 globalBonusBp)
    const sixEntries: Record<string, MetaProgress['codex']['entries'][string]> = {};
    for (const sp of CONTENT_PACK.species.slice(0, 6)) {
      sixEntries[sp.id] = {
        speciesId: sp.id,
        seenCount: 1,
        pactedCount: 1,
        discoveredAffixes: [],
      };
    }
    const staleCountMeta: MetaProgress = {
      ...base,
      codex: {
        entries: sixEntries,
        pactedSpeciesCount: 0,
        totalSpeciesCount: totalNow,
        globalBonusBp: 0,
      },
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 3,
        newlyPactedSpeciesIds: [CONTENT_PACK.species[5]!.id],
        difficultyId: 'standard',
        deathCause: null,
        relicsCollected: 1,
        codexBoundBefore: 5,
      },
      lastRunUnlocks: [],
    };
    const expected6Bp = Math.min(1000, Math.floor((6 * 1000) / totalNow));
    const expected6Pct = Math.round(expected6Bp / 10) / 10;
    const liveStaleCount = buildLiveBaseCampView({ content: CONTENT_PACK, meta: staleCountMeta });
    expect(liveStaleCount.codexBoundCount).toBe(6);
    expect(liveStaleCount.lastRun?.codexBoundAfter).toBe(6);
    expect(liveStaleCount.globalBonusPct).toBe(expected6Pct);
    expect(liveStaleCount.lastRun?.bonusPctAfter).toBe(expected6Pct);
  });
});

// =============================================================================
// 3. [R63-4][P2] liveAdapter.ts (projectDungeon) Dimension Bounds & Scratch Cap
// =============================================================================

describe('[R63-4][P2] liveAdapter.ts projectDungeon malformed dimension RangeError & scratch cap', () => {
  it('safely rejects absurd malformed dungeon dimensions (100000x100000, 100000x2, 200x200) instead of throwing RangeError', () => {
    const baseRun = createRun(65003, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    const absurdCases: readonly { readonly width: number; readonly height: number }[] = [
      { width: 100_000, height: 100_000 },
      { width: 100_000, height: 2 },
      { width: 2, height: 100_000 },
      { width: 200, height: 200 },
      { width: Number.MAX_SAFE_INTEGER, height: 2 },
    ];

    for (const dims of absurdCases) {
      const malformed: RunState = {
        ...baseRun,
        dungeon: {
          ...baseRun.dungeon,
          width: dims.width,
          height: dims.height,
        },
      };
      expect(() => projectRunStateToViewModel(malformed, { content: CONTENT_PACK })).not.toThrow();
      const vm = projectRunStateToViewModel(malformed, { content: CONTENT_PACK });
      expect(vm.dungeon.width).toBe(0);
      expect(vm.dungeon.height).toBe(0);
      expect(vm.dungeon.cells).toEqual([]);
    }
  });

  it('supports valid upper-bound dungeons (128x128) cleanly while bounding module-level scratch array retention', () => {
    const baseRun = createRun(65004, {
      content: CONTENT_PACK,
      starterParty: [{ speciesId: 'echo_eave' }],
    });

    const largeValid: RunState = {
      ...baseRun,
      dungeon: {
        ...baseRun.dungeon,
        width: 128,
        height: 128,
        tiles: [],
        visible: [],
        explored: [],
      },
    };
    const largeVm = projectRunStateToViewModel(largeValid, { content: CONTENT_PACK });
    expect(largeVm.dungeon.width).toBe(128);
    expect(largeVm.dungeon.height).toBe(128);
    expect(largeVm.dungeon.cells).toHaveLength(16_384);

    // Follow-up normal dungeon still projects accurately with zero stale marker bleed
    const normalVm = projectRunStateToViewModel(baseRun, { content: CONTENT_PACK });
    expect(normalVm.dungeon.width).toBe(baseRun.dungeon.width);
    expect(normalVm.dungeon.height).toBe(baseRun.dungeon.height);
    expect(normalVm.dungeon.cells).toHaveLength(baseRun.dungeon.width * baseRun.dungeon.height);

    // Static invariant: scratch arrays must never store buffers larger than MAX_DUNGEON_SCRATCH_CELLS
    const liveAdapterSrc = readWorkspaceFile('src/ui/liveAdapter.ts');
    expect(liveAdapterSrc).toContain('MAX_DUNGEON_DIM');
    expect(liveAdapterSrc).toContain('MAX_DUNGEON_SCRATCH_CELLS');
  });
});

// =============================================================================
// 4. [07:27] #2 pactReplaceModal.ts Double-Affix Truncation Visibility
// =============================================================================

describe('[07:27] #2 pactReplaceModal.ts double-affix visibility & clean Chinese compact readouts', () => {
  it('renders dedicated unclipped per-affix lines inside .nc-pact-replace-affix-summary so 2-affix allies never clip the 2nd affix behind ~32-char line-clamp', () => {
    const { host } = installStubDom();
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const miasmaDef = CONTENT_PACK.affixes.find((a) => a.id === 'affix_deep_miasma')!;
    const bulwarkDef = CONTENT_PACK.affixes.find((a) => a.id === 'affix_ancient_bulwark')!;
    const hideDef = CONTENT_PACK.affixes.find((a) => a.id === 'affix_thick_hide')!;
    const strideDef = CONTENT_PACK.affixes.find((a) => a.id === 'affix_night_stride')!;
    expect(miasmaDef).toBeDefined();
    expect(bulwarkDef).toBeDefined();
    expect(hideDef).toBeDefined();
    expect(strideDef).toBeDefined();

    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      targetAlreadyInCodex: false,
      chancePct: 78,
      recommendedSlotIndex: 1,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnit({
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            clan: 'echo',
            element: 'metal',
            isActive: true,
            affixes: [
              { id: hideDef.id, name: hideDef.name, polarity: 'tradeoff', summary: hideDef.description },
              { id: strideDef.id, name: strideDef.name, polarity: 'tradeoff', summary: strideDef.description },
            ],
          }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            row: 'back',
            affixes: [
              { id: miasmaDef.id, name: miasmaDef.name, polarity: 'tradeoff', summary: miasmaDef.description },
              { id: bulwarkDef.id, name: bulwarkDef.name, polarity: 'tradeoff', summary: bulwarkDef.description },
            ],
          }),
          isLivingActive: false,
          isRecommended: true,
        },
        {
          slotIndex: 2,
          unit: makeUnit({
            speciesId: 'ember_candle',
            name: '烛烬兽',
            clan: 'ember',
            element: 'fire',
            row: 'back',
            affixes: [],
          }),
          isLivingActive: false,
          isRecommended: false,
        },
      ],
    };

    try {
      modal.open(req);
      const slotButtons = host.findAllByClass('nc-pact-replace-slot');
      expect(slotButtons).toHaveLength(3);

      // Slot 1 has 2 very long real affixes (59 chars + 78 chars prose)
      const slot1Summary = slotButtons[1]!.findByClass('nc-pact-replace-affix-summary');
      expect(slot1Summary).not.toBeNull();
      // Container disables the 2-line -webkit-box clamp via flex column + visible overflow
      expect(slot1Summary!.style.display).toBe('flex');
      expect(slot1Summary!.style.flexDirection).toBe('column');
      expect(slot1Summary!.style.overflow).toBe('visible');

      // Each affix renders in its own dedicated .nc-pact-replace-affix-line child
      const lines = slot1Summary!.findAllByClass('nc-pact-replace-affix-line');
      expect(lines).toHaveLength(2);
      expect(lines[0]!.textContent.trim()).toContain(miasmaDef.name);
      expect(lines[1]!.textContent.trim()).toContain(bulwarkDef.name);
      // Both lines are concise (strictly shorter than full prose so both stay readable at 1280x720)
      expect(lines[0]!.textContent.trim().length).toBeLessThan(miasmaDef.description.length);
      expect(lines[1]!.textContent.trim().length).toBeLessThan(bulwarkDef.description.length);
      // Full original prose descriptions are preserved in tooltips & aria-label
      expect(lines[0]!.title).toContain(miasmaDef.description);
      expect(lines[1]!.title).toContain(bulwarkDef.description);
      expect(slot1Summary!.title).toContain(miasmaDef.description);
      expect(slot1Summary!.title).toContain(bulwarkDef.description);
      expect(slot1Summary!.getAttribute('aria-label')).toBe(slot1Summary!.title);

      // Every real CONTENT_PACK affix yields clean Chinese compact text with zero forbidden terms, slang, English stats, or ★
      for (const affixDef of CONTENT_PACK.affixes) {
        modal.open({
          ...req,
          slots: [
            req.slots[0]!,
            {
              slotIndex: 1,
              unit: makeUnit({
                speciesId: 'corrode_moss',
                name: '苔蚀兽',
                clan: 'corrode',
                element: 'wood',
                row: 'back',
                affixes: [
                  {
                    id: affixDef.id,
                    name: affixDef.name,
                    polarity: 'tradeoff',
                    summary: affixDef.description,
                  },
                ],
              }),
              isLivingActive: false,
              isRecommended: true,
            },
          ],
        });
        const card = host.findAllByClass('nc-pact-replace-slot')[1]!;
        const line = card.findByClass('nc-pact-replace-affix-line');
        expect(line, `Missing affix line for ${affixDef.id}`).not.toBeNull();
        const lineText = line!.textContent.trim();
        expect(lineText, `Affix ${affixDef.id} should include name`).toContain(affixDef.name);
        expect(findForbiddenTerm(lineText), `Forbidden term in ${affixDef.id}`).toBeNull();
        expect(lineText, `Modern slang in ${affixDef.id}`).not.toMatch(SLANG_RE);
        expect(ENG_STAT_RE.test(lineText), `English stat abbrev in ${affixDef.id}`).toBe(false);
        expect(lineText, `Western star in ${affixDef.id}`).not.toContain('★');
      }
    } finally {
      modal.destroy();
    }
  });

  it('enforces all hard redlines across all R65-A modified files', () => {
    const ownedFiles = [
      'src/render/creatures.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/baseCampView.ts',
      'src/ui/pactReplaceModal.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Math.random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Deep sim import in ${rel}`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }

    const pactSrc = readWorkspaceFile('src/ui/pactReplaceModal.ts');
    expect(pactSrc, 'Modern slang in pactReplaceModal.ts').not.toMatch(SLANG_RE);
    expect(pactSrc, 'Western star forbidden in pactReplaceModal.ts').not.toContain('★');

    const baseCampSrc = readWorkspaceFile('src/ui/baseCampView.ts');
    expect(baseCampSrc, 'Modern slang in baseCampView.ts').not.toMatch(SLANG_RE);

    const creaturesSrc = readWorkspaceFile('src/render/creatures.ts');
    expect(creaturesSrc, 'shadowBlur forbidden in creatures.ts').not.toContain('shadowBlur');
  });
});
