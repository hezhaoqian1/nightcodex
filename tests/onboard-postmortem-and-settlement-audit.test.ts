/**
 * Track C Post-Merge Audit Regression Suite (TC-2 Owned Scope):
 * - F-01 [P0]: settlementOverlay defensive boundary guards (undefined/array settlement, null/undefined/array codex, non-string nextTargetHint / codex.nextTarget.summary)
 * - F-04 [P1]: liveAdapter Boss defeat detection (CONTENT_PACK back-row boss species, adjacent normal+Boss node contradiction, authoritative lastBattleWasBoss === false vs rarity === 'boss', genuine F3 Boss preservation)
 * - F-05 [P1]: liveAdapter Case 2 party-aware corrode_moss slot prompt ([1]/[2]/[3]/absent + omitted backward compatibility) & sparse relics [null] filtering
 * - F-07 [P1] + F-11 (settlement half) [P2]: Forbidden term, modern slang, English stat abbrev, Option B HP-pact redline, <= 65-char postmortem length, stateHash preservation, and zero JSON.stringify checks
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, SettlementView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: Western star`).not.toContain('★');
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked function`).not.toContain('function ');
}

// =============================================================================
// Minimal Headless DOM Harness for SettlementOverlay Verification
// =============================================================================

class StubElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public parentNode: StubElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (ev: unknown) => void }> = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        if (token) this.classList.toggle(token, false);
      }
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends StubElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }

  public findAll(pred: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const walk = (node: StubElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeDomRestore: (() => void) | null = null;

function installFakeDom(): { readonly host: StubElement; readonly restore: () => void } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new StubElement('div');
  const doc = {
    activeElement: null as StubElement | null,
    createElement: (tag: string) => new StubElement(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'Node', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  const restore = (): void => {
    for (const key of DOM_KEYS) {
      const desc = saved.get(key);
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
  };
  activeDomRestore = restore;
  return { host, restore };
}

function descendOneFloor(state: RunState): RunState {
  const onStairs: RunState = {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(onStairs, { type: 'interact' }, CONTENT_PACK);
}

function makeEncounter(
  overrides: Partial<EncounterNode> & Pick<EncounterNode, 'id' | 'speciesId' | 'tier' | 'pos'>,
): EncounterNode {
  return {
    aggroRadius: 3,
    resolved: false,
    aiState: 'idle',
    ...overrides,
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDomRestore?.();
  activeDomRestore = null;
});

// =============================================================================
// F-01 [P0]: settlementOverlay Defensive Boundary Guards
// =============================================================================

describe('F-01 [P0] settlementOverlay boundary hardening against malformed settlement, codex, and hint inputs', () => {
  const validDefeat: SettlementView = {
    outcome: 'defeat',
    floorReached: 2,
    maxFloor: 5,
    turnsElapsed: 18,
    battlesWon: 2,
    pactsAttempted: 0,
    pactsSucceeded: 0,
    newlyBoundSpecies: [],
    newlyBoundBeasts: [],
    relicsCollected: 0,
    deathCauseName: '锈甲兽',
    nextTargetHint: '第 1 层尚缺苔蚀兽',
    defeatPostmortem:
      '复盘：本局尚未尝试结契。下局可由 [1]「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
  };

  it('closes/short-circuits cleanly on undefined, array, or primitive settlement without throwing', () => {
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    const backdrop = dom.host.findByClass('nc-settlement-backdrop')!;
    const nextHook = dom.host.findByClass('nc-settlement-next-hook')!;
    const postmortem = dom.host.findByClass('nc-settlement-postmortem')!;
    const boundList = dom.host.findByClass('nc-settlement-bound-list')!;
    const replaceSpy = vi.spyOn(boundList, 'replaceChildren');

    // Fresh closed overlay: undefined / array / primitive must stay closed and short-circuit without DOM clears
    expect(() =>
      overlay.update(undefined as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    expect(() =>
      overlay.update([] as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);

    expect(() =>
      overlay.update(42 as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(false);
    expect(replaceSpy).toHaveBeenCalledTimes(0);

    // Open overlay first, then close with undefined and with []
    overlay.update(validDefeat, codex, false, { reducedMotion: true });
    expect(overlay.isOpen()).toBe(true);
    expect(backdrop.hidden).toBe(false);
    expect(nextHook.hidden).toBe(false);
    expect(postmortem.hidden).toBe(false);
    replaceSpy.mockClear();

    expect(() =>
      overlay.update(undefined as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(nextHook.hidden).toBe(true);
    expect(nextHook.textContent).toBe('');
    expect(postmortem.hidden).toBe(true);
    expect(postmortem.textContent).toBe('');
    expect(replaceSpy).toHaveBeenCalledTimes(1);

    // Subsequent closed update(undefined) short-circuits cleanly with zero extra clears
    expect(() =>
      overlay.update(undefined as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(replaceSpy).toHaveBeenCalledTimes(1);

    overlay.update(validDefeat, codex, false, { reducedMotion: true });
    expect(overlay.isOpen()).toBe(true);
    replaceSpy.mockClear();
    expect(() =>
      overlay.update([] as unknown as SettlementView | null, codex),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(false);
    expect(backdrop.hidden).toBe(true);
    expect(nextHook.hidden).toBe(true);
    expect(nextHook.textContent).toBe('');
    expect(postmortem.hidden).toBe(true);
    expect(postmortem.textContent).toBe('');
    expect(replaceSpy).toHaveBeenCalledTimes(1);

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });

  it('renders cleanly when codex is null, undefined, or an array without throwing', () => {
    const dom = installFakeDom();
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    const backdrop = dom.host.findByClass('nc-settlement-backdrop')!;
    const card = dom.host.findByClass('nc-settlement-card')!;
    const nextHook = dom.host.findByClass('nc-settlement-next-hook')!;

    for (const badCodex of [null, undefined, []] as const) {
      expect(() =>
        overlay.update(validDefeat, badCodex as unknown as CodexView, false, {
          reducedMotion: true,
        }),
      ).not.toThrow();
      expect(overlay.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
      assertCleanPlayerCopy(card.textContent, `settlementOverlay with codex=${String(badCodex)}`);

      expect(() =>
        overlay.update(
          { ...validDefeat, nextTargetHint: null },
          badCodex as unknown as CodexView,
          false,
          { reducedMotion: true },
        ),
      ).not.toThrow();
      expect(nextHook.hidden).toBe(true);
      expect(nextHook.textContent).toBe('');

      expect(() =>
        overlay.update(
          { ...validDefeat, nextTargetHint: 42 as unknown as string },
          badCodex as unknown as CodexView,
          false,
          { reducedMotion: true },
        ),
      ).not.toThrow();
      expect(nextHook.hidden).toBe(true);
      expect(nextHook.textContent).toBe('');
    }

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });

  it('guards non-string nextTargetHint (42) and non-string codex.nextTarget.summary (99) without throwing at trim()', () => {
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    const nextHook = dom.host.findByClass('nc-settlement-next-hook')!;

    // Non-string nextTargetHint falls back to valid codex.nextTarget.summary
    expect(() =>
      overlay.update(
        { ...validDefeat, nextTargetHint: 42 as unknown as string },
        codex,
        false,
        { reducedMotion: true },
      ),
    ).not.toThrow();
    expect(overlay.isOpen()).toBe(true);
    const expectedFallbackHint = codex.nextTarget?.summary?.trim() ?? '';
    expect(expectedFallbackHint.length).toBeGreaterThan(0);
    expect(nextHook.hidden).toBe(false);
    expect(nextHook.textContent).toContain(expectedFallbackHint);

    // Non-string codex.nextTarget.summary with null nextTargetHint hides nextHook cleanly
    const badCodex: CodexView = {
      ...codex,
      nextTarget: {
        ...(codex.nextTarget ?? {
          speciesId: 'corrode_moss',
          floorLabel: '第 1 层',
          summary: '',
        }),
        summary: 99 as unknown as string,
      },
    };
    expect(() =>
      overlay.update({ ...validDefeat, nextTargetHint: null }, badCodex, false, {
        reducedMotion: true,
      }),
    ).not.toThrow();
    expect(nextHook.hidden).toBe(true);
    expect(nextHook.textContent).toBe('');

    // Both nextTargetHint: 42 and codex.nextTarget.summary: 99
    expect(() =>
      overlay.update(
        { ...validDefeat, nextTargetHint: 42 as unknown as string },
        badCodex,
        false,
        { reducedMotion: true },
      ),
    ).not.toThrow();
    expect(nextHook.hidden).toBe(true);
    expect(nextHook.textContent).toBe('');

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });

  it('sanitizes non-string newlyBoundBeasts speciesId (undefined and Symbol) without throwing or leaking "undefined" in data-species-id', () => {
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const revealedEvents: Array<{ index: number; speciesId: string }> = [];
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onCardReveal: (index, speciesId) => revealedEvents.push({ index, speciesId }),
    });
    const card = dom.host.findByClass('nc-settlement-card')!;

    // 1. undefined speciesId must not leak "undefined" into data-species-id or onCardReveal
    const undefinedSpeciesSettlement: SettlementView = {
      ...validDefeat,
      newlyBoundBeasts: [
        {
          speciesId: undefined as unknown as string,
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'water',
        },
      ],
    };
    expect(() =>
      overlay.update(undefinedSpeciesSettlement, codex, false, { reducedMotion: true }),
    ).not.toThrow();
    const firstChips = dom.host.findAll((el) => el.classList.contains('nc-settlement-beast-chip'));
    expect(firstChips).toHaveLength(1);
    expect(firstChips[0]!.getAttribute('data-species-id')).toBe('');
    expect(firstChips[0]!.getAttribute('data-species-id')).not.toContain('undefined');
    expect(revealedEvents).toEqual([{ index: 0, speciesId: '' }]);
    assertCleanPlayerCopy(card.textContent, 'settlementOverlay undefined speciesId');

    // 2. Symbol('x') speciesId alongside undefined speciesId must not throw in boundSignature or DOM attributes
    revealedEvents.length = 0;
    const symbolSpeciesSettlement: SettlementView = {
      ...validDefeat,
      newlyBoundBeasts: [
        {
          speciesId: undefined as unknown as string,
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'water',
        },
        {
          speciesId: Symbol('x') as unknown as string,
          name: '檐鸣兽',
          clan: 'echo',
          element: 'metal',
        },
        {
          speciesId: '  ember_candle  ',
          name: '烛烬兽',
          clan: 'ember',
          element: 'fire',
        },
      ],
    };
    expect(() =>
      overlay.update(symbolSpeciesSettlement, codex, false, { reducedMotion: true }),
    ).not.toThrow();
    const chips = dom.host.findAll((el) => el.classList.contains('nc-settlement-beast-chip'));
    expect(chips).toHaveLength(3);
    expect(chips[0]!.getAttribute('data-species-id')).toBe('');
    expect(chips[1]!.getAttribute('data-species-id')).toBe('');
    expect(chips[2]!.getAttribute('data-species-id')).toBe('ember_candle');
    for (const chip of chips) {
      expect(chip.getAttribute('data-species-id')).not.toContain('undefined');
    }
    expect(revealedEvents).toEqual([
      { index: 0, speciesId: '' },
      { index: 1, speciesId: '' },
      { index: 2, speciesId: 'ember_candle' },
    ]);
    assertCleanPlayerCopy(card.textContent, 'settlementOverlay Symbol speciesId');

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });
});

// =============================================================================
// F-04 [P1]: liveAdapter Boss Defeat Detection Accuracy
// =============================================================================

describe('F-04 [P1] liveAdapter Boss defeat detection eliminates back-row & adjacent false positives', () => {
  function makeFloorRun(targetFloor: 3 | 5): RunState {
    let run = createRun(20261209, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const descents = targetFloor - 1;
    for (let i = 0; i < descents; i += 1) {
      run = descendOneFloor(run);
    }
    return run;
  }

  it('(a) does NOT classify real CONTENT_PACK Floor 3/5 back-row boss species defeats as Boss defeats when Boss is distant', () => {
    // Verify real CONTENT_PACK encounters indeed place boss-lead species in back row behind a non-boss lead
    const encDrumFume = CONTENT_PACK.encounters.find((e) => e.encounterId === 'enc_f3_drum_fume');
    const encEliteBrand = CONTENT_PACK.encounters.find(
      (e) => e.encounterId === 'enc_f3_elite_brand_sheng',
    );
    const encEdictAbyss = CONTENT_PACK.encounters.find(
      (e) => e.encounterId === 'enc_f5_edict_abyss',
    );
    const encChimeFume = CONTENT_PACK.encounters.find(
      (e) => e.encounterId === 'enc_f5_chime_fume',
    );
    expect(encDrumFume?.enemySlots?.[0]?.speciesId).toBe('echo_drum');
    expect(encDrumFume?.enemySlots?.[1]?.speciesId).toBe('corrode_fume');
    expect(encEliteBrand?.enemySlots?.[0]?.speciesId).toBe('seal_brand');
    expect(encEliteBrand?.enemySlots?.[1]?.speciesId).toBe('corrode_fume');
    expect(encEdictAbyss?.enemySlots?.[0]?.speciesId).toBe('seal_edict');
    expect(encEdictAbyss?.enemySlots?.[1]?.speciesId).toBe('corrode_abyss');
    expect(encChimeFume?.enemySlots?.[0]?.speciesId).toBe('echo_chime');
    expect(encChimeFume?.enemySlots?.[1]?.speciesId).toBe('corrode_fume');

    const f3Base = makeFloorRun(3);
    // 1. enc_f3_drum_fume (front echo_drum + back corrode_fume) at (2,1), player at (1,1), distant F3 Boss corrode_fume at (10,10)
    const f3DrumFumeDefeat: RunState = {
      ...f3Base,
      phase: 'gameover',
      floor: 3,
      battle: null,
      dungeon: {
        ...f3Base.dungeon,
        isBossFloor: true,
        playerPos: { x: 1, y: 1 },
        encounters: [
          makeEncounter({
            id: 'enc_f3_drum_fume',
            speciesId: 'echo_drum',
            tier: 'common',
            pos: { x: 2, y: 1 },
          }),
          makeEncounter({
            id: 'enc_f3_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
          }),
        ],
      },
      stats: {
        ...f3Base.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_fume',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    const hashBefore = stateHash(f3DrumFumeDefeat);
    const drumFumeVm = projectRunStateToViewModel(f3DrumFumeDefeat, { content: CONTENT_PACK });
    expect(stateHash(f3DrumFumeDefeat)).toBe(hashBefore);
    expect(drumFumeVm.settlement?.defeatPostmortem).not.toBeNull();
    expect(drumFumeVm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(drumFumeVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');

    // 2. enc_f3_elite_brand_sheng (front seal_brand + back corrode_fume) at (2,1), distant F3 Boss corrode_fume at (10,10)
    const f3EliteBrandDefeat: RunState = {
      ...f3DrumFumeDefeat,
      dungeon: {
        ...f3DrumFumeDefeat.dungeon,
        encounters: [
          makeEncounter({
            id: 'enc_f3_elite_brand_sheng',
            speciesId: 'seal_brand',
            tier: 'elite',
            pos: { x: 2, y: 1 },
          }),
          makeEncounter({
            id: 'enc_f3_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
          }),
        ],
      },
    };
    const eliteBrandVm = projectRunStateToViewModel(f3EliteBrandDefeat, { content: CONTENT_PACK });
    const eliteBrandTip = eliteBrandVm.settlement?.defeatPostmortem;
    expect(typeof eliteBrandTip).toBe('string');
    expect(eliteBrandTip).not.toContain('镇守');
    expect(eliteBrandTip).toContain('尚未尝试结契');
    expect(eliteBrandTip!.length).toBeLessThanOrEqual(65);

    // 3. Floor 5 enc_f5_edict_abyss & enc_f5_chime_fume with distant F5 Boss matching back-row killer
    const f5Base = makeFloorRun(5);
    const f5EdictAbyssDefeat: RunState = {
      ...f5Base,
      phase: 'gameover',
      floor: 5,
      battle: null,
      dungeon: {
        ...f5Base.dungeon,
        isBossFloor: true,
        playerPos: { x: 1, y: 1 },
        encounters: [
          makeEncounter({
            id: 'enc_f5_edict_abyss',
            speciesId: 'seal_edict',
            tier: 'common',
            pos: { x: 2, y: 1 },
          }),
          makeEncounter({
            id: 'enc_f5_boss_abyss',
            speciesId: 'corrode_abyss',
            tier: 'boss',
            pos: { x: 11, y: 11 },
          }),
        ],
      },
      stats: {
        ...f5Base.stats,
        maxFloorReached: 5,
        deathFloor: 5,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        deathCause: 'corrode_abyss',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const f5EdictVm = projectRunStateToViewModel(f5EdictAbyssDefeat, { content: CONTENT_PACK });
    const f5EdictTip = f5EdictVm.settlement?.defeatPostmortem;
    expect(typeof f5EdictTip).toBe('string');
    expect(f5EdictTip).not.toContain('镇守');
    expect(f5EdictTip).toContain('本局未拾取遗物');
    expect(f5EdictTip!.length).toBeLessThanOrEqual(65);

    const f5ChimeFumeDefeat: RunState = {
      ...f5EdictAbyssDefeat,
      dungeon: {
        ...f5EdictAbyssDefeat.dungeon,
        encounters: [
          makeEncounter({
            id: 'enc_f5_chime_fume',
            speciesId: 'echo_chime',
            tier: 'common',
            pos: { x: 2, y: 1 },
          }),
          makeEncounter({
            id: 'enc_f5_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 11, y: 11 },
          }),
        ],
      },
      stats: {
        ...f5EdictAbyssDefeat.stats,
        deathCause: 'corrode_fume',
      },
    };
    const f5ChimeVm = projectRunStateToViewModel(f5ChimeFumeDefeat, { content: CONTENT_PACK });
    const f5ChimeTip = f5ChimeVm.settlement?.defeatPostmortem;
    expect(typeof f5ChimeTip).toBe('string');
    expect(f5ChimeTip).not.toContain('镇守');
    expect(f5ChimeTip).toContain('本局未拾取遗物');
    expect(f5ChimeTip!.length).toBeLessThanOrEqual(65);
  });

  it('(b) does NOT classify adjacent normal (corrode_thorn) defeat as Boss defeat even when a Boss (ember_kiln) is also adjacent with battleGameover', () => {
    const f3Base = makeFloorRun(3);
    const dualAdjacentState: RunState = {
      ...f3Base,
      phase: 'gameover',
      floor: 3,
      battle: null,
      dungeon: {
        ...f3Base.dungeon,
        isBossFloor: true,
        playerPos: { x: 5, y: 5 },
        encounters: [
          makeEncounter({
            id: 'enc_f3_normal_thorn',
            speciesId: 'corrode_thorn',
            tier: 'common',
            pos: { x: 4, y: 5 },
          }),
          makeEncounter({
            id: 'enc_f3_boss_kiln',
            speciesId: 'ember_kiln',
            tier: 'boss',
            pos: { x: 6, y: 5 },
          }),
        ],
      },
      stats: {
        ...f3Base.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_thorn',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    const vm = projectRunStateToViewModel(dualAdjacentState, { content: CONTENT_PACK });
    expect(vm.settlement?.defeatPostmortem).not.toBeNull();
    expect(vm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(vm.settlement?.defeatPostmortem).toContain('尚未尝试结契');

    // Also verify non-battle explore -> gameover (trap/altar) adjacent to Boss does NOT classify as Boss defeat
    const exploreTrapNextToBoss: RunState = {
      ...dualAdjacentState,
      stats: {
        ...dualAdjacentState.stats,
        deathCause: 'party_defeated',
      },
      lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'gameover' }],
    };
    const trapVm = projectRunStateToViewModel(exploreTrapNextToBoss, { content: CONTENT_PACK });
    const trapTip = trapVm.settlement?.defeatPostmortem;
    expect(typeof trapTip).toBe('string');
    expect(trapTip).not.toContain('镇守');
    expect(trapTip).toContain('尚未尝试结契');
    expect(trapTip!.length).toBeLessThanOrEqual(65);
  });

  it('(c) lets authoritative lastBattleWasBoss === false override static rarity === "boss" species metadata', () => {
    const bossRarityPack: ContentPack = {
      ...CONTENT_PACK,
      species: CONTENT_PACK.species.map((sp) =>
        sp.id === 'corrode_fume' ? { ...sp, rarity: 'boss' } : sp,
      ),
    };
    const f3Base = makeFloorRun(3);
    const nonBossFumeDefeat: RunState = {
      ...f3Base,
      phase: 'gameover',
      floor: 3,
      battle: null,
      dungeon: {
        ...f3Base.dungeon,
        isBossFloor: true,
        playerPos: { x: 1, y: 1 },
        encounters: [
          makeEncounter({
            id: 'enc_f3_drum_fume',
            speciesId: 'echo_drum',
            tier: 'common',
            pos: { x: 2, y: 1 },
          }),
          makeEncounter({
            id: 'enc_f3_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
          }),
        ],
      },
      stats: {
        ...f3Base.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_fume',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    // 1. Direct projection with authoritative lastBattleWasBoss: false
    const directVm = projectRunStateToViewModel(nonBossFumeDefeat, {
      content: bossRarityPack,
      lastBattleWasBoss: false,
    });
    expect(directVm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(directVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');

    // 2. Live source observing real non-boss battle -> gameover
    const normalEnc = f3Base.dungeon.encounters.find((e) => !e.resolved && e.tier !== 'boss');
    expect(normalEnc).toBeDefined();
    let inNonBossBattle: RunState | null = null;
    for (const d of [
      { dir: 'up' as const, dx: 0, dy: -1 },
      { dir: 'down' as const, dx: 0, dy: 1 },
      { dir: 'left' as const, dx: -1, dy: 0 },
      { dir: 'right' as const, dx: 1, dy: 0 },
    ]) {
      const px = normalEnc!.pos.x - d.dx;
      const py = normalEnc!.pos.y - d.dy;
      if (px < 0 || py < 0 || px >= f3Base.dungeon.width || py >= f3Base.dungeon.height) continue;
      if (f3Base.dungeon.tiles[py * f3Base.dungeon.width + px] === 'wall') continue;
      const candidate = step(
        { ...f3Base, dungeon: { ...f3Base.dungeon, playerPos: { x: px, y: py } } },
        { type: 'move', dir: d.dir },
        bossRarityPack,
      );
      if (candidate.phase === 'battle' && candidate.battle !== null && !candidate.battle.isBoss) {
        inNonBossBattle = candidate;
        break;
      }
    }
    expect(inNonBossBattle).not.toBeNull();
    let liveState: RunState = inNonBossBattle!;
    const source = createLiveViewModelSource(() => liveState, { content: bossRarityPack });
    expect(source.getSnapshot().battle?.isBoss).toBe(false);
    liveState = nonBossFumeDefeat;
    const liveVm = source.getSnapshot();
    expect(liveVm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(liveVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');
  });

  it('(d) preserves genuine F3 Boss defeat classification for adjacent boss encounter AND lastBattleWasBoss === true', () => {
    const f3Base = makeFloorRun(3);
    const adjacentBossState: RunState = {
      ...f3Base,
      phase: 'gameover',
      floor: 3,
      battle: null,
      dungeon: {
        ...f3Base.dungeon,
        isBossFloor: true,
        playerPos: { x: 9, y: 10 },
        encounters: [
          makeEncounter({
            id: 'enc_f3_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
          }),
        ],
      },
      stats: {
        ...f3Base.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_fume',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };

    const adjacentVm = projectRunStateToViewModel(adjacentBossState, { content: CONTENT_PACK });
    expect(adjacentVm.settlement?.defeatPostmortem).toContain('遇镇守「瘴蚀兽」时');
    expect(adjacentVm.settlement!.defeatPostmortem!.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(adjacentVm.settlement!.defeatPostmortem!, 'F-04(d) adjacent boss');

    // Authoritative lastBattleWasBoss === true even without adjacent boss node
    const remoteBossVm = projectRunStateToViewModel(
      {
        ...adjacentBossState,
        dungeon: { ...adjacentBossState.dungeon, playerPos: { x: 1, y: 1 } },
      },
      { content: CONTENT_PACK, lastBattleWasBoss: true },
    );
    expect(remoteBossVm.settlement?.defeatPostmortem).toContain('遇镇守「瘴蚀兽」时');
    assertCleanPlayerCopy(remoteBossVm.settlement!.defeatPostmortem!, 'F-04(d) explicit lastBattleWasBoss');

    // Dual-adjacent (normal + Boss) when deathCause DOES match the Boss STILL classifies as Boss defeat
    const dualBossKillState: RunState = {
      ...adjacentBossState,
      dungeon: {
        ...adjacentBossState.dungeon,
        playerPos: { x: 5, y: 5 },
        encounters: [
          makeEncounter({
            id: 'enc_f3_normal_thorn',
            speciesId: 'corrode_thorn',
            tier: 'common',
            pos: { x: 4, y: 5 },
          }),
          makeEncounter({
            id: 'enc_f3_boss_kiln',
            speciesId: 'ember_kiln',
            tier: 'boss',
            pos: { x: 6, y: 5 },
          }),
        ],
      },
      stats: {
        ...adjacentBossState.stats,
        deathCause: 'ember_kiln',
      },
    };
    const dualBossKillVm = projectRunStateToViewModel(dualBossKillState, { content: CONTENT_PACK });
    expect(dualBossKillVm.settlement?.defeatPostmortem).toContain('遇镇守「窑烬兽」时');
  });

  it('(e) rejects explore-phase status deaths and dual-adjacent status/unattributed deaths next to Boss, while keeping solo-adjacent battle Boss deaths', () => {
    const f3Base = makeFloorRun(3);

    // 1. Explore-phase status deaths ('corrode', 'self_hp_cost') next to a solo Boss -> NOT Boss defeat
    for (const cause of ['corrode', 'self_hp_cost'] as const) {
      const exploreStatusNextToBoss: RunState = {
        ...f3Base,
        phase: 'gameover',
        floor: 3,
        battle: null,
        dungeon: {
          ...f3Base.dungeon,
          isBossFloor: true,
          playerPos: { x: 9, y: 10 },
          encounters: [
            makeEncounter({
              id: 'enc_f3_boss_fume',
              speciesId: 'corrode_fume',
              tier: 'boss',
              pos: { x: 10, y: 10 },
            }),
          ],
        },
        stats: {
          ...f3Base.stats,
          maxFloorReached: 3,
          deathFloor: 3,
          pactsAttempted: 0,
          pactsSucceeded: 0,
          deathCause: cause,
        },
        lastEvents: [{ type: 'phase_changed', from: 'explore', to: 'gameover' }],
      };
      const hashBefore = stateHash(exploreStatusNextToBoss);
      const vm = projectRunStateToViewModel(exploreStatusNextToBoss, { content: CONTENT_PACK });
      expect(stateHash(exploreStatusNextToBoss)).toBe(hashBefore);
      const tip = vm.settlement?.defeatPostmortem ?? '';
      expect(tip, `explore status death (${cause}) must not classify as Boss defeat`).not.toContain('镇守');
      expect(tip, `explore status death (${cause}) should fall through to Case 2`).toContain('尚未尝试结契');
      expect(tip.length).toBeLessThanOrEqual(65);
      assertCleanPlayerCopy(tip, `F-04(e) explore status (${cause})`);
    }

    // 2. Dual-adjacent battle (corrode_thorn + Boss ember_kiln) with status or unattributed death -> NOT Boss defeat
    for (const cause of ['corrode', 'passive_counter', 'party_defeated', ''] as const) {
      const dualAdjacentStatusDefeat: RunState = {
        ...f3Base,
        phase: 'gameover',
        floor: 3,
        battle: null,
        dungeon: {
          ...f3Base.dungeon,
          isBossFloor: true,
          playerPos: { x: 5, y: 5 },
          encounters: [
            makeEncounter({
              id: 'enc_f3_normal_thorn',
              speciesId: 'corrode_thorn',
              tier: 'common',
              pos: { x: 4, y: 5 },
            }),
            makeEncounter({
              id: 'enc_f3_boss_kiln',
              speciesId: 'ember_kiln',
              tier: 'boss',
              pos: { x: 6, y: 5 },
            }),
          ],
        },
        stats: {
          ...f3Base.stats,
          maxFloorReached: 3,
          deathFloor: 3,
          pactsAttempted: 0,
          pactsSucceeded: 0,
          deathCause: cause,
        },
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
      };
      const vm = projectRunStateToViewModel(dualAdjacentStatusDefeat, { content: CONTENT_PACK });
      const tip = vm.settlement?.defeatPostmortem ?? '';
      expect(tip, `dual-adjacent battle death (${cause || '<empty>'}) must not classify as Boss defeat`).not.toContain('镇守');
      expect(tip, `dual-adjacent battle death (${cause || '<empty>'}) should fall through to Case 2`).toContain('尚未尝试结契');
      expect(tip.length).toBeLessThanOrEqual(65);
      assertCleanPlayerCopy(tip, `F-04(e) dual-adjacent (${cause || 'empty'})`);
    }

    // 3. Positive control: solo unresolved adjacent Boss (even with a resolved adjacent normal mob) + battleGameover + status/unattributed death -> STILL Boss defeat
    for (const cause of ['corrode', 'party_defeated', ''] as const) {
      const soloAdjacentBossBattleDefeat: RunState = {
        ...f3Base,
        phase: 'gameover',
        floor: 3,
        battle: null,
        dungeon: {
          ...f3Base.dungeon,
          isBossFloor: true,
          playerPos: { x: 5, y: 5 },
          encounters: [
            makeEncounter({
              id: 'enc_f3_resolved_thorn',
              speciesId: 'corrode_thorn',
              tier: 'common',
              pos: { x: 4, y: 5 },
              resolved: true,
            }),
            makeEncounter({
              id: 'enc_f3_boss_kiln',
              speciesId: 'ember_kiln',
              tier: 'boss',
              pos: { x: 6, y: 5 },
            }),
          ],
        },
        stats: {
          ...f3Base.stats,
          maxFloorReached: 3,
          deathFloor: 3,
          pactsAttempted: 0,
          pactsSucceeded: 0,
          deathCause: cause,
        },
        lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
      };
      const vm = projectRunStateToViewModel(soloAdjacentBossBattleDefeat, { content: CONTENT_PACK });
      const tip = vm.settlement?.defeatPostmortem ?? '';
      expect(tip, `solo-adjacent Boss battle death (${cause || '<empty>'}) must classify as Boss defeat`).toContain('镇守');
      expect(tip.length).toBeLessThanOrEqual(65);
      assertCleanPlayerCopy(tip, `F-04(e) solo-adjacent boss (${cause || 'empty'})`);
    }
  });
});

// =============================================================================
// F-05 [P1]: Party-Aware Case 2 Prompt & Sparse Relics Filtering
// =============================================================================

describe('F-05 [P1] party-aware corrode_moss Case 2 prompt and sparse relics filtering', () => {
  function makeDefeatRun(
    starterParty: readonly { readonly speciesId: string }[],
    overrides?: Partial<RunState>,
  ): RunState {
    const base = createRun(20261209, {
      starterParty,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    return {
      ...base,
      phase: 'gameover',
      battle: null,
      stats: {
        ...base.stats,
        maxFloorReached: 1,
        deathFloor: 1,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_rust',
      },
      ...overrides,
    };
  }

  it('(a) adapts Case 2 postmortem to "由 [1]「苔蚀兽」" when corrode_moss is in Lead Slot [1]', () => {
    const state = makeDefeatRun([{ speciesId: 'corrode_moss' }, { speciesId: 'echo_eave' }]);
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const tip = vm.settlement?.defeatPostmortem ?? '';
    expect(tip).toContain('由 [1]「苔蚀兽」');
    expect(tip).not.toContain('按 [2] 切「苔蚀兽」');
    expect(tip).toContain('冷苔润契');
    expect(tip).toContain('+8%');
    expect(tip).toContain('[P]');
    expect(tip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(tip, 'F-05(a) moss in slot 1');
  });

  it('(b) adapts Case 2 for Slot [2], Slot [3], absent corrode_moss, and preserves [2] fallback when partySpeciesIds is omitted', () => {
    // Slot [2]
    const slot2Vm = projectRunStateToViewModel(
      makeDefeatRun([{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]),
      { content: CONTENT_PACK },
    );
    const slot2Tip = slot2Vm.settlement?.defeatPostmortem ?? '';
    expect(slot2Tip).toContain('按 [2] 切「苔蚀兽」');
    expect(slot2Tip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(slot2Tip, 'F-05(b) moss in slot 2');

    // Slot [3]
    const slot3Vm = projectRunStateToViewModel(
      makeDefeatRun([
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
        { speciesId: 'corrode_moss' },
      ]),
      { content: CONTENT_PACK },
    );
    const slot3Tip = slot3Vm.settlement?.defeatPostmortem ?? '';
    expect(slot3Tip).toContain('按 [3] 切「苔蚀兽」');
    expect(slot3Tip).not.toContain('[2]');
    expect(slot3Tip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(slot3Tip, 'F-05(b) moss in slot 3');

    // corrode_moss absent from party -> neutral prompt
    const absentVm = projectRunStateToViewModel(
      makeDefeatRun([{ speciesId: 'echo_eave' }, { speciesId: 'ember_candle' }]),
      { content: CONTENT_PACK },
    );
    const absentTip = absentVm.settlement?.defeatPostmortem ?? '';
    expect(absentTip).toBe(
      '复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    );
    expect(absentTip).not.toContain('苔蚀兽');
    expect(absentTip).not.toContain('[2]');
    expect(absentTip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(absentTip, 'F-05(b) moss absent');

    // Direct helper omitting partySpeciesIds keeps backward-compatible [2] default
    const baseInput: DefeatPostmortemInput = {
      outcome: 'defeat',
      floorReached: 1,
      battlesWon: 0,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      relicsCollected: 0,
      deathCauseName: '锈蚀兽',
      wasBossDefeat: false,
      codexBoundCount: 2,
    };
    const omittedTip = buildDefeatPostmortemTip(baseInput) ?? '';
    expect(omittedTip).toContain('按 [2] 切「苔蚀兽」');
    expect(omittedTip.length).toBeLessThanOrEqual(65);

    // Direct helper with explicit partySpeciesIds
    expect(
      buildDefeatPostmortemTip({ ...baseInput, partySpeciesIds: ['corrode_moss', 'echo_eave'] }),
    ).toContain('由 [1]「苔蚀兽」');
    expect(
      buildDefeatPostmortemTip({
        ...baseInput,
        partySpeciesIds: ['echo_eave', 'ember_candle', 'corrode_moss'],
      }),
    ).toContain('按 [3] 切「苔蚀兽」');
    expect(
      buildDefeatPostmortemTip({ ...baseInput, partySpeciesIds: ['echo_eave', 'ember_candle'] }),
    ).toBe('复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。');

    // Oversized 4+ party array falls back to neutral tip rather than emitting invalid keybind [4]
    const oversizedTip = buildDefeatPostmortemTip({
      ...baseInput,
      partySpeciesIds: ['a', 'b', 'c', 'corrode_moss'],
    });
    expect(oversizedTip).toBe(
      '复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    );
    expect(oversizedTip).not.toContain('[4]');
  });

  it('(c) filters sparse [null] relics in projectSettlement so relicsCollected === 0 and Case 4 triggers when pacts succeeded', () => {
    const base = makeDefeatRun([{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]);
    const sparseRelicsState: RunState = {
      ...base,
      relics: [null as unknown as RunState['relics'][number]],
      stats: {
        ...base.stats,
        maxFloorReached: 2,
        deathFloor: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };
    const sparseVm = projectRunStateToViewModel(sparseRelicsState, { content: CONTENT_PACK });
    expect(sparseVm.settlement?.relicsCollected).toBe(0);
    expect(sparseVm.settlement?.defeatPostmortem).toContain('本局未拾取遗物');
    assertCleanPlayerCopy(sparseVm.settlement!.defeatPostmortem!, 'F-05(c) sparse [null] relics');

    // Mixed sparse [null, undefined, validRelic] counts only valid relic records
    const realRelicId = CONTENT_PACK.relics[0]!.id;
    const mixedRelicsState: RunState = {
      ...sparseRelicsState,
      relics: [
        null as unknown as RunState['relics'][number],
        undefined as unknown as RunState['relics'][number],
        { id: realRelicId, charges: 0, maxCharges: null, active: true, triggeredCount: 0 },
      ],
    };
    const mixedVm = projectRunStateToViewModel(mixedRelicsState, { content: CONTENT_PACK });
    const mixedTip = mixedVm.settlement?.defeatPostmortem;
    expect(mixedVm.settlement?.relicsCollected).toBe(1);
    expect(typeof mixedTip).toBe('string');
    expect(mixedTip).not.toContain('本局未拾取遗物');
    expect(mixedTip).toContain('第 2 层');
    expect(mixedTip!.length).toBeLessThanOrEqual(65);
  });

  it('(d) preserves exact party slot indices for sparse party.members and sparse partySpeciesIds without compacting corrode_moss to [1]', () => {
    const base = makeDefeatRun([{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]);
    const corrodeMossMember = base.party.members[1]!;
    expect(corrodeMossMember.speciesId).toBe('corrode_moss');

    // Sparse party.members = [null, corrodeMossMember] -> slot index 1 -> [2], NOT [1]
    const sparsePartyState: RunState = {
      ...base,
      party: {
        ...base.party,
        members: [
          null as unknown as RunState['party']['members'][number],
          corrodeMossMember,
        ],
      },
    };
    const sparsePartyVm = projectRunStateToViewModel(sparsePartyState, { content: CONTENT_PACK });
    const sparsePartyTip = sparsePartyVm.settlement?.defeatPostmortem ?? '';
    expect(sparsePartyTip).toContain('按 [2] 切「苔蚀兽」');
    expect(sparsePartyTip).not.toContain('由 [1]「苔蚀兽」');
    expect(sparsePartyTip.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(sparsePartyTip, 'F-05(d) sparse party [null, corrode_moss]');

    // Direct helper: sparse ['', null, '   ', 'corrode_moss'] keeps corrode_moss at index 3 (>= 3) -> neutral fallback, NOT [1] or [4]
    const baseInput: DefeatPostmortemInput = {
      outcome: 'defeat',
      floorReached: 1,
      battlesWon: 0,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      relicsCollected: 0,
      deathCauseName: '锈蚀兽',
      wasBossDefeat: false,
      codexBoundCount: 2,
    };
    const sparseSlot4Tip = buildDefeatPostmortemTip({
      ...baseInput,
      partySpeciesIds: ['', null as unknown as string, '   ', 'corrode_moss'],
    });
    expect(sparseSlot4Tip).toBe(
      '复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    );
    expect(sparseSlot4Tip).not.toContain('[1]');
    expect(sparseSlot4Tip).not.toContain('[4]');
    assertCleanPlayerCopy(sparseSlot4Tip!, 'F-05(d) sparse slot 4 neutral fallback');

    // Direct helper: sparse ['', 'corrode_moss'] -> [2], ['', null, 'corrode_moss'] -> [3]
    const sparseSlot2Tip = buildDefeatPostmortemTip({
      ...baseInput,
      partySpeciesIds: ['', 'corrode_moss'],
    });
    expect(sparseSlot2Tip).toContain('按 [2] 切「苔蚀兽」');
    expect(sparseSlot2Tip).not.toContain('由 [1]「苔蚀兽」');

    const sparseSlot3Tip = buildDefeatPostmortemTip({
      ...baseInput,
      partySpeciesIds: ['', null as unknown as string, 'corrode_moss'],
    });
    expect(sparseSlot3Tip).toContain('按 [3] 切「苔蚀兽」');
    expect(sparseSlot3Tip).not.toContain('由 [1]「苔蚀兽」');

    // All-invalid sparse partySpeciesIds preserves backward-compatible [2] default
    const allInvalidTip = buildDefeatPostmortemTip({
      ...baseInput,
      partySpeciesIds: ['', null as unknown as string, '   '],
    });
    expect(allInvalidTip).toContain('按 [2] 切「苔蚀兽」');
  });

  it('(e) ignores empty {} and whitespace-id relic entries so relicsCollected === 0 and Case 4 is not suppressed', () => {
    const base = makeDefeatRun([{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }]);
    const malformedRelicsState: RunState = {
      ...base,
      relics: [
        {} as unknown as RunState['relics'][number],
        { id: '   ' } as unknown as RunState['relics'][number],
      ],
      stats: {
        ...base.stats,
        maxFloorReached: 2,
        deathFloor: 2,
        pactsAttempted: 1,
        pactsSucceeded: 1,
      },
    };
    const vm = projectRunStateToViewModel(malformedRelicsState, { content: CONTENT_PACK });
    expect(vm.settlement?.relicsCollected).toBe(0);
    expect(vm.settlement?.defeatPostmortem).toContain('本局未拾取遗物');
    expect(vm.settlement!.defeatPostmortem!.length).toBeLessThanOrEqual(65);
    assertCleanPlayerCopy(vm.settlement!.defeatPostmortem!, 'F-05(e) malformed empty/blank relics');

    // Mixed invalid ({}, whitespace id, non-string id) + 1 valid relic -> relicsCollected === 1
    const realRelicId = CONTENT_PACK.relics[0]!.id;
    const mixedState: RunState = {
      ...malformedRelicsState,
      relics: [
        {} as unknown as RunState['relics'][number],
        { id: '   ' } as unknown as RunState['relics'][number],
        { id: 123 } as unknown as RunState['relics'][number],
        { id: realRelicId, charges: 0, maxCharges: null, active: true, triggeredCount: 0 },
      ],
    };
    const mixedVm = projectRunStateToViewModel(mixedState, { content: CONTENT_PACK });
    expect(mixedVm.settlement?.relicsCollected).toBe(1);
    expect(mixedVm.settlement?.defeatPostmortem).not.toContain('本局未拾取遗物');
  });
});

// =============================================================================
// F-07 [P1] + F-11 (settlement half) [P2]: Exhaustive Copy & Redline Audit
// =============================================================================

describe('F-07 [P1] exhaustive copy compliance across all postmortem cases & settlementOverlay', () => {
  it('verifies SLANG_RE, findForbiddenTerm, ENG_STAT_RE, Option B HP-pact redline, and <= 65 chars across all postmortem variants', () => {
    const base: DefeatPostmortemInput = {
      outcome: 'defeat',
      floorReached: 3,
      battlesWon: 4,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 2,
      deathCauseName: '瘴蚀兽',
      wasBossDefeat: false,
      codexBoundCount: 5,
    };

    const variants: ReadonlyArray<{ readonly label: string; readonly input: DefeatPostmortemInput }> = [
      { label: 'Case 1 Boss named', input: { ...base, wasBossDefeat: true, deathCauseName: '瘴蚀兽' } },
      { label: 'Case 1 Boss unnamed', input: { ...base, wasBossDefeat: true, deathCauseName: null } },
      { label: 'Case 1 Boss status+enemy', input: { ...base, wasBossDefeat: true, deathCauseName: '侵蚀余毒 · 窑烬兽' } },
      { label: 'Case 2 omitted party', input: { ...base, pactsAttempted: 0, pactsSucceeded: 0 } },
      { label: 'Case 2 moss slot 1', input: { ...base, pactsAttempted: 0, pactsSucceeded: 0, partySpeciesIds: ['corrode_moss', 'echo_eave'] } },
      { label: 'Case 2 moss slot 2', input: { ...base, pactsAttempted: 0, pactsSucceeded: 0, partySpeciesIds: ['echo_eave', 'corrode_moss'] } },
      { label: 'Case 2 moss slot 3', input: { ...base, pactsAttempted: 0, pactsSucceeded: 0, partySpeciesIds: ['echo_eave', 'ember_candle', 'corrode_moss'] } },
      { label: 'Case 2 moss absent', input: { ...base, pactsAttempted: 0, pactsSucceeded: 0, partySpeciesIds: ['echo_eave', 'ember_candle'] } },
      { label: 'Case 3 pacts 0 succeeded', input: { ...base, pactsAttempted: 2, pactsSucceeded: 0 } },
      { label: 'Case 4 0 relics', input: { ...base, relicsCollected: 0 } },
      { label: 'Case 5 floor 2', input: { ...base, floorReached: 2 } },
      { label: 'Case 6 named enemy', input: { ...base, floorReached: 4, deathCauseName: '锈甲兽' } },
      { label: 'Case 6 unnamed enemy', input: { ...base, floorReached: 1, deathCauseName: null } },
    ];

    for (const { label, input } of variants) {
      const tip = buildDefeatPostmortemTip(input);
      expect(tip, `${label}: expected non-null tip`).not.toBeNull();
      expect(tip!.length, `${label}: exceeded 65 chars (${tip!.length})`).toBeLessThanOrEqual(65);
      assertCleanPlayerCopy(tip!, label);
    }
  });

  it('verifies rendered settlementOverlay DOM copy (defeat, victory, rich beasts, unlocks) and static source redlines', () => {
    const dom = installFakeDom();
    const preview = createPreviewViewModelSource('settlement').getSnapshot();
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const card = dom.host.findByClass('nc-settlement-card')!;

    const scenarios: ReadonlyArray<{ readonly label: string; readonly view: SettlementView }> = [
      {
        label: 'defeat empty bound',
        view: {
          outcome: 'defeat',
          floorReached: 2,
          maxFloor: 5,
          turnsElapsed: 20,
          battlesWon: 2,
          pactsAttempted: 0,
          pactsSucceeded: 0,
          newlyBoundSpecies: [],
          newlyBoundBeasts: [],
          relicsCollected: 0,
          deathCauseName: '瘴蚀兽',
          nextTargetHint: '第 1 层尚缺苔蚀兽',
          defeatPostmortem:
            '复盘：本局尚未尝试结契。下局可由 [1]「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
        },
      },
      {
        label: 'victory rich beasts',
        view: {
          outcome: 'victory',
          floorReached: 5,
          maxFloor: 5,
          turnsElapsed: 68,
          battlesWon: 12,
          pactsAttempted: 4,
          pactsSucceeded: 3,
          newlyBoundSpecies: ['苔蚀兽'],
          newlyBoundBeasts: [
            { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'water' },
          ],
          relicsCollected: 4,
          codexBoundCount: 10,
          previousCodexBoundCount: 8,
          codexDiscoveredCount: 14,
          codexTotalSpecies: 48,
          nextRunBonusPct: 2.1,
          nextRunBonusLabel: '+2.1%',
          runBonusDeltaLabel: '+0.4%',
          nextTargetHint: '第 2 层尚缺盐蚀兽',
          defeatPostmortem: null,
        },
      },
    ];

    for (const { label, view } of scenarios) {
      overlay.update(view, preview.codex, false, {
        reducedMotion: true,
        unlockNoticeTitles: ['夜巡竹灯'],
      });
      assertCleanPlayerCopy(card.textContent, `rendered settlementOverlay (${label})`);
    }
    overlay.destroy();

    // Static source redline verification on owned UI files
    const overlaySrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/settlementOverlay.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(overlaySrc), 'settlementOverlay.ts forbidden term').toBeNull();
    expect(overlaySrc, 'settlementOverlay.ts slang').not.toMatch(SLANG_RE);
    expect(overlaySrc, 'settlementOverlay.ts false Option B HP claim').not.toMatch(
      FALSE_OPTION_B_HP_RE,
    );
    expect(overlaySrc, 'settlementOverlay.ts Math.random').not.toMatch(/\bMath\.random\b/);
    expect(overlaySrc, 'settlementOverlay.ts JSON.stringify').not.toContain('JSON.stringify');

    const adapterSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/liveAdapter.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(adapterSrc), 'liveAdapter.ts forbidden term').toBeNull();
    expect(adapterSrc, 'liveAdapter.ts slang').not.toMatch(SLANG_RE);
    expect(adapterSrc, 'liveAdapter.ts false Option B HP claim').not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(adapterSrc, 'liveAdapter.ts Math.random').not.toMatch(/\bMath\.random\b/);
  });
});
