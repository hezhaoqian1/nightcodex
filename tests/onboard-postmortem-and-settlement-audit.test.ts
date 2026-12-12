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
  type PactConditionDef,
  type RunState,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  formatBondConditionLabel,
  projectRunStateToViewModel,
  resolveSpeciesDisplayName,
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
    expect(adapterSrc, 'liveAdapter.ts JSON.stringify').not.toContain('JSON.stringify');
  });
});

// =============================================================================
// T2-LiveAdapter (Audit 74019aa4): Strict RED -> GREEN Regression Suite
// - [P0-3]: Symbol/null crashes & 1e9 habitat floor OOM
// - [P1-2]: Sparse 1e7 DoS caps, Array.prototype[0] isolation & unreachable 切[4]
// - [P1-3]: Non-default pact target NaN -> 0% collapse, scientific notation/range & control chars
// - [P2-2]: Floor-descended & postmortem prototype isolation + case-insensitive unsafe key blacklist
// =============================================================================

function createAuditBaseRun(seed = 20260417): RunState {
  return createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    maxFloors: 5,
    content: CONTENT_PACK,
  });
}

function createTwoEnemyBattleState(seed = 20260417): RunState {
  const base = createAuditBaseRun(seed);
  const enc = base.dungeon.encounters.find((e) => !e.resolved);
  expect(enc, 'seed run should have an unresolved encounter').toBeDefined();
  const adjacentPos = {
    x: enc!.pos.x,
    y: enc!.pos.y,
  };
  const stepped = step(
    {
      ...base,
      dungeon: {
        ...base.dungeon,
        playerPos: adjacentPos,
      },
    },
    { type: 'wait' },
    CONTENT_PACK,
  );
  // Ensure we are in battle with at least 2 living enemies (front + back)
  let inBattle = stepped;
  if (inBattle.phase !== 'battle' || inBattle.battle === null) {
    // Move directly onto encounter from an adjacent walkable tile
    const dirs: ReadonlyArray<{ readonly dx: number; readonly dy: number; readonly dir: 'up' | 'down' | 'left' | 'right' }> = [
      { dx: 0, dy: 1, dir: 'up' },
      { dx: 0, dy: -1, dir: 'down' },
      { dx: 1, dy: 0, dir: 'left' },
      { dx: -1, dy: 0, dir: 'right' },
    ];
    for (const d of dirs) {
      const px = enc!.pos.x + d.dx;
      const py = enc!.pos.y + d.dy;
      if (
        px >= 0 &&
        px < base.dungeon.width &&
        py >= 0 &&
        py < base.dungeon.height &&
        base.dungeon.tiles[py * base.dungeon.width + px] !== 'wall'
      ) {
        const candidate = step(
          {
            ...base,
            dungeon: { ...base.dungeon, playerPos: { x: px, y: py } },
          },
          { type: 'move', dir: d.dir },
          CONTENT_PACK,
        );
        if (candidate.phase === 'battle' && candidate.battle !== null) {
          inBattle = candidate;
          break;
        }
      }
    }
  }
  expect(inBattle.phase).toBe('battle');
  expect(inBattle.battle).not.toBeNull();
  const firstEnemy = inBattle.battle!.enemies[0]!;
  const secondEnemy =
    inBattle.battle!.enemies[1] ?? {
      ...firstEnemy,
      uid: 'enemy_back_audit_2',
      speciesId: 'seal_stele',
      clan: 'seal' as const,
      element: 'earth' as const,
      row: 'back' as const,
      hp: firstEnemy.maxHp,
      hostility: 4,
      weakness: 0,
    };
  return {
    ...inBattle,
    battle: {
      ...inBattle.battle!,
      pactTargetUid: firstEnemy.uid,
      enemies: [firstEnemy, secondEnemy],
    },
  };
}

describe('T2-LiveAdapter (74019aa4): [P0-3] Symbol/null crashes & 1e9 habitat floor OOM', () => {
  it('formatBondConditionLabel clamps finite integer values, resists Symbol/NaN/Infinity/1e25/-5, and returns null on unknown kind', () => {
    const sym = Symbol('cond_val') as unknown as number;

    expect(formatBondConditionLabel({ kind: 'min_weakness', value: sym })).toBe(
      '目标需叠满 1 层虚弱',
    );
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: sym })).toBe(
      '需以五行克制命中 1 次',
    );
    expect(formatBondConditionLabel({ kind: 'hp_below_pct', value: sym })).toBe(
      '需将目标生命压至 50% 以下',
    );

    expect(formatBondConditionLabel({ kind: 'min_weakness', value: Number.NaN })).toBe(
      '目标需叠满 1 层虚弱',
    );
    expect(formatBondConditionLabel({ kind: 'min_weakness', value: Number.POSITIVE_INFINITY })).toBe(
      '目标需叠满 1 层虚弱',
    );
    expect(formatBondConditionLabel({ kind: 'min_weakness', value: -5 })).toBe(
      '目标需叠满 1 层虚弱',
    );
    expect(formatBondConditionLabel({ kind: 'min_weakness', value: 1e25 })).toBe(
      '目标需叠满 99 层虚弱',
    );
    expect(formatBondConditionLabel({ kind: 'min_weakness', value: 2.9 })).toBe(
      '目标需叠满 2 层虚弱',
    );

    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: Number.NaN })).toBe(
      '需以五行克制命中 1 次',
    );
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: -3 })).toBe(
      '需以五行克制命中 1 次',
    );
    expect(formatBondConditionLabel({ kind: 'advantage_hits', value: 1e25 })).toBe(
      '需以五行克制命中 99 次',
    );

    expect(formatBondConditionLabel({ kind: 'hp_below_pct', value: Number.NaN })).toBe(
      '需将目标生命压至 50% 以下',
    );
    expect(formatBondConditionLabel({ kind: 'hp_below_pct', value: -5 })).toBe(
      '需将目标生命压至 1% 以下',
    );
    expect(formatBondConditionLabel({ kind: 'hp_below_pct', value: 1e25 })).toBe(
      '需将目标生命压至 99% 以下',
    );

    // Unknown kind & non-record inputs must strictly return null (never undefined)
    expect(
      formatBondConditionLabel({
        kind: 'unknown_future_kind',
        value: 3,
      } as unknown as PactConditionDef),
    ).toBeNull();
    expect(formatBondConditionLabel(42 as unknown as PactConditionDef)).toBeNull();
    expect(formatBondConditionLabel([] as unknown as PactConditionDef)).toBeNull();
  });

  it('projectRunStateToViewModel and createLiveViewModelSource return a safe minimal shell UiViewModel on null/undefined/array/primitive state', () => {
    const malformedStates: readonly unknown[] = [null, undefined, [], 42, 'bad', Symbol('state')];
    for (const bad of malformedStates) {
      const vm = projectRunStateToViewModel(bad as unknown as RunState, {
        content: CONTENT_PACK,
      });
      expect(vm.phase).toBe('explore');
      expect(vm.seedLabel).toBe('种子 · 未知');
      expect(vm.party).toEqual([]);
      expect(vm.relics).toEqual([]);
      expect(vm.battle).toBeNull();
      expect(vm.settlement).toBeNull();
      expect(vm.dungeon.width).toBe(0);
      expect(vm.dungeon.height).toBe(0);
      expect(vm.dungeon.cells).toEqual([]);
      expect(vm.latestEventLine).toBeNull();
      expect(Array.isArray(vm.codex.entries)).toBe(true);
      assertCleanPlayerCopy(vm.seedLabel, `fallback seedLabel (${typeof bad})`);

      const src = createLiveViewModelSource(() => bad as unknown as RunState, {
        content: CONTENT_PACK,
      });
      const snap = src.getSnapshot();
      expect(snap.phase).toBe('explore');
      expect(snap.seedLabel).toBe('种子 · 未知');
      expect(snap.battle).toBeNull();
      expect(snap.settlement).toBeNull();
    }
  });

  it('buildContentIndex recordHabitat guards non-string/Symbol speciesId and clamps floorMin/floorMax to 1..99 without OOM on 1e9', () => {
    const baseRun = createAuditBaseRun(77);

    // 1) Non-string / Symbol speciesId in encounter must not throw TypeError
    const contentWithBadSpecies: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          tier: 'common',
          speciesId: Symbol('bad_sp') as unknown as string,
          partnerSpeciesId: 123 as unknown as string,
          floorMin: 1,
          floorMax: 3,
          weight: 1,
        },
        ...CONTENT_PACK.encounters,
      ],
    };
    const vmSym = projectRunStateToViewModel(baseRun, { content: contentWithBadSpecies });
    expect(vmSym.codex.entries.length).toBeGreaterThan(0);

    // 2) Out-of-range floorMin/floorMax (500 first, then 1e9) must clamp strictly to 1..99
    const contentFloor500: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          tier: 'common',
          speciesId: 'corrode_moss',
          floorMin: -10,
          floorMax: 500,
          weight: 1,
        },
      ],
    };
    const vm500 = projectRunStateToViewModel(baseRun, { content: contentFloor500 });
    const moss500 = vm500.codex.entries.find((e) => e.speciesId === 'corrode_moss')!;
    expect(moss500).toBeDefined();
    expect(moss500.minFloor).toBe(1);
    expect(moss500.floors!.length).toBeLessThanOrEqual(99);
    expect(moss500.floors![moss500.floors!.length - 1]).toBe(99);

    const contentFloor1e9: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        {
          tier: 'boss',
          speciesId: 'corrode_moss',
          floorMin: 1,
          floorMax: 1e9,
          weight: 1,
        },
      ],
    };
    const t0 = Date.now();
    const vm1e9 = projectRunStateToViewModel(baseRun, { content: contentFloor1e9 });
    expect(Date.now() - t0).toBeLessThan(1000);
    const moss1e9 = vm1e9.codex.entries.find((e) => e.speciesId === 'corrode_moss')!;
    expect(moss1e9).toBeDefined();
    expect(moss1e9.minFloor).toBe(1);
    expect(moss1e9.floors!.length).toBe(99);
    expect(moss1e9.floors![moss1e9.floors!.length - 1]).toBe(99);
  });

  it('projectBattle and computeUncoveredPartyCodexKey resist Symbol arithmetic and template interpolation crashes', () => {
    const battleState = createTwoEnemyBattleState(20260418);
    const symNum = Symbol('sym_num') as unknown as number;
    const symStr = Symbol('sym_str') as unknown as string;

    const secondEnemy = battleState.battle!.enemies[1]!;
    const hostileBattleState: RunState = {
      ...battleState,
      floorHostility: symNum,
      battle: {
        ...battleState.battle!,
        maxPactAttempts: symNum,
        pactAttempts: symNum,
        bossState: {
          archetypeId: 'f3_abyss',
          bossUid: secondEnemy.uid,
          phase: symNum as unknown as 1,
          maxPhases: symNum as unknown as 2,
          phaseThresholdsBp: [5000],
          charge: null,
          turnsSinceCharge: 0,
          summonCount: 0,
        },
        enemies: [
          battleState.battle!.enemies[0]!,
          {
            ...secondEnemy,
            hostility: symNum,
          },
        ],
      },
    };

    const vmBattle = projectRunStateToViewModel(hostileBattleState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBattle.battle).not.toBeNull();
    expect(vmBattle.battle!.binding).not.toBeNull();
    expect(vmBattle.battle!.binding!.attemptsRemaining).toBe(0);
    expect(vmBattle.battle!.binding!.effectiveHostility).toBe(0);
    expect(vmBattle.battle!.binding!.chancePct).toBeGreaterThanOrEqual(5);
    expect(vmBattle.battle!.binding!.chancePct).toBeLessThanOrEqual(95);

    // computeUncoveredPartyCodexKey runs inside createLiveViewModelSource().getSnapshot()
    const baseMember = battleState.party.members[0]!;
    const uncoveredSymPartyState: RunState = {
      ...battleState,
      phase: 'explore',
      battle: null,
      party: {
        ...battleState.party,
        members: [
          {
            ...baseMember,
            speciesId: 'uncovered_audit_beast',
            clan: symStr as unknown as 'corrode',
            element: symStr as unknown as 'water',
          },
        ],
      },
    };
    const liveSource = createLiveViewModelSource(() => uncoveredSymPartyState, {
      content: CONTENT_PACK,
    });
    const snap = liveSource.getSnapshot();
    expect(snap.party.length).toBe(1);
    expect(snap.codex.entries.some((e) => e.speciesId === 'uncovered_audit_beast')).toBe(true);
  });
});

describe('T2-LiveAdapter (74019aa4): [P1-2] Sparse 1e7 DoS caps, Array.prototype[0] isolation & unreachable 切[4]', () => {
  it('enforces explicit length caps and Array.prototype[0] own-property isolation on party, relics, newlyPactedSpeciesIds, dungeon nodes, lastEvents, and postmortem partySpeciesIds', () => {
    const baseRun = createAuditBaseRun(20260419);
    const sampleMember = baseRun.party.members[0]!;
    const sampleRelicId = CONTENT_PACK.relics[0]!.id;

    // 1) Length-cap enforcement on dense oversized arrays (fast in RED and GREEN)
    const manyMembers = Array.from({ length: 20 }, (_, i) => ({
      ...sampleMember,
      uid: `ally_${i}`,
    }));
    const manyRelics = Array.from({ length: 150 }, (_, i) => ({
      id: sampleRelicId,
      charges: 1,
      maxCharges: 1,
      triggeredCount: 0,
      active: i % 2 === 0,
    }));
    const manyNewlyPacted = Array.from({ length: 150 }, (_, i) => `custom_newly_${i}`);
    const manyEvents: RunState['lastEvents'] = [
      { type: 'floor_descended', floor: 2, isBossFloor: false },
      ...Array.from({ length: 270 }, () => ({ type: 'unknown_noop' }) as unknown as RunState['lastEvents'][number]),
    ];

    const oversizedState: RunState = {
      ...baseRun,
      phase: 'gameover',
      party: { ...baseRun.party, members: manyMembers },
      relics: manyRelics,
      lastEvents: manyEvents,
      stats: {
        ...baseRun.stats,
        newlyPactedSpeciesIds: manyNewlyPacted,
      },
    };
    const vmOver = projectRunStateToViewModel(oversizedState, { content: CONTENT_PACK });
    expect(vmOver.party.length).toBe(12);
    expect(vmOver.relics.length).toBe(128);
    expect(vmOver.settlement!.relicsCollected).toBe(128);
    expect(vmOver.settlement!.newlyBoundBeasts!.length).toBe(128);
    // Event at index 0 is outside the last-256 tail window, so formatLatestWhisper must not scan past 256
    expect(vmOver.latestEventLine).toBeNull();

    // buildDefeatPostmortemTip caps partySpeciesIds at 12 (corrode_moss at index 15 is outside cap)
    const farPartyIds = Array.from({ length: 20 }, (_, i) => (i === 15 ? 'corrode_moss' : 'echo_eave'));
    const cappedTip = buildDefeatPostmortemTip({
      outcome: 'defeat',
      floorReached: 1,
      battlesWon: 0,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      relicsCollected: 0,
      deathCauseName: null,
      wasBossDefeat: false,
      codexBoundCount: 0,
      partySpeciesIds: farPartyIds,
    });
    expect(cappedTip).toBe(
      '复盘：本局尚未尝试结契。下局可先用挂弱技叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    );

    // 2) Array.prototype[0] pollution on sparse arrays (small first so RED fails fast, then full 1e7)
    const pollutedProtoVal = {
      uid: 'proto_member',
      speciesId: 'corrode_moss',
      id: sampleRelicId,
      active: true,
      charges: 1,
      type: 'floor_descended',
      floor: 5,
      isBossFloor: true,
      kind: 'spawn',
      center: { x: 1, y: 1 },
      pos: { x: 1, y: 1 },
      crackedWallPos: { x: 1, y: 1 },
      resolved: false,
      claimed: false,
      used: false,
      opened: false,
      triggered: false,
      disarmed: false,
      visible: true,
      aiState: 'chasing',
      tier: 'boss',
      hp: 30,
      maxHp: 30,
      atk: 10,
      def: 5,
      spd: 5,
      shield: 0,
      weakness: 0,
      hostility: 0,
      charge: 0,
      clan: 'corrode',
      element: 'water',
      row: 'front',
      affixes: [],
      skillIds: ['basic_strike'],
      statuses: [],
    };
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
    Object.defineProperty(Array.prototype, '0', {
      value: pollutedProtoVal,
      configurable: true,
      writable: true,
    });
    try {
      const sparseSmallParty = new Array(4) as RunState['party']['members'];
      const sparseSmallRelics = new Array(4) as RunState['relics'];
      const sparseSmallEvents = new Array(4) as RunState['lastEvents'];
      const sparseSmallRooms = new Array(4) as RunState['dungeon']['rooms'];
      const sparseSmallEncounters = new Array(4) as RunState['dungeon']['encounters'];
      const sparseSmallShrines = new Array(4) as RunState['dungeon']['shrines'];
      const sparseSmallSanctuaries = new Array(4) as NonNullable<RunState['dungeon']['sanctuaries']>;
      const sparseSmallVaults = new Array(4) as NonNullable<RunState['dungeon']['vaults']>;
      const sparseSmallTraps = new Array(4) as NonNullable<RunState['dungeon']['traps']>;
      const sparseSmallAltars = new Array(4) as NonNullable<RunState['dungeon']['altars']>;
      const sparseSmallTrials = new Array(4) as NonNullable<RunState['dungeon']['eliteTrials']>;
      const sparseSmallSecrets = new Array(4) as NonNullable<RunState['dungeon']['secretRooms']>;

      const sparseSmallState: RunState = {
        ...baseRun,
        phase: 'gameover',
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        altarMode: true,
        eliteTrialMode: true,
        secretRoomMode: true,
        party: { ...baseRun.party, members: sparseSmallParty },
        relics: sparseSmallRelics,
        lastEvents: sparseSmallEvents,
        dungeon: {
          ...baseRun.dungeon,
          rooms: sparseSmallRooms,
          encounters: sparseSmallEncounters,
          shrines: sparseSmallShrines,
          sanctuaries: sparseSmallSanctuaries,
          vaults: sparseSmallVaults,
          traps: sparseSmallTraps,
          altars: sparseSmallAltars,
          eliteTrials: sparseSmallTrials,
          secretRooms: sparseSmallSecrets,
        },
      };
      const vmSparseSmall = projectRunStateToViewModel(sparseSmallState, { content: CONTENT_PACK });
      expect(vmSparseSmall.party).toEqual([]);
      expect(vmSparseSmall.relics).toEqual([]);
      expect(vmSparseSmall.settlement!.relicsCollected).toBe(0);
      expect(vmSparseSmall.latestEventLine).toBeNull();
      expect(vmSparseSmall.dungeon.chasingCount).toBe(0);

      // Test Array.prototype[0] = 'corrode_moss' on newlyPactedSpeciesIds & buildDefeatPostmortemTip
      Object.defineProperty(Array.prototype, '0', {
        value: 'corrode_moss',
        configurable: true,
        writable: true,
      });
      const sparseNewlySmall = new Array(4) as string[];
      const vmNewlySmall = projectRunStateToViewModel(
        {
          ...baseRun,
          phase: 'gameover',
          stats: { ...baseRun.stats, newlyPactedSpeciesIds: sparseNewlySmall },
        },
        { content: CONTENT_PACK },
      );
      expect(vmNewlySmall.settlement!.newlyBoundBeasts).toEqual([]);

      const tipSparseSmall = buildDefeatPostmortemTip({
        outcome: 'defeat',
        floorReached: 1,
        battlesWon: 0,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        relicsCollected: 0,
        deathCauseName: null,
        wasBossDefeat: false,
        codexBoundCount: 0,
        partySpeciesIds: new Array(4) as string[],
      });
      // Must NOT misread Array.prototype[0] === 'corrode_moss' as slot [1]
      expect(tipSparseSmall).toBe(
        '复盘：本局尚未尝试结契。下局遇敌可先按 [2] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
      );

      // 3) Full 1e7 sparse arrays must complete rapidly (< 500ms) with zero OOM and zero proto bleed
      Object.defineProperty(Array.prototype, '0', {
        value: pollutedProtoVal,
        configurable: true,
        writable: true,
      });
      const sparse1e7Events = new Array(1e7) as RunState['lastEvents'];
      (sparse1e7Events as unknown[])[1e7 - 1] = {
        type: 'floor_descended',
        floor: 2,
        isBossFloor: false,
      };
      const sparse1e7State: RunState = {
        ...baseRun,
        phase: 'gameover',
        sanctuaryMode: true,
        vaultMode: true,
        trapMode: true,
        altarMode: true,
        eliteTrialMode: true,
        secretRoomMode: true,
        party: { ...baseRun.party, members: new Array(1e7) as RunState['party']['members'] },
        relics: new Array(1e7) as RunState['relics'],
        lastEvents: sparse1e7Events,
        stats: {
          ...baseRun.stats,
          newlyPactedSpeciesIds: new Array(1e7) as string[],
        },
        dungeon: {
          ...baseRun.dungeon,
          rooms: new Array(1e7) as RunState['dungeon']['rooms'],
          encounters: new Array(1e7) as RunState['dungeon']['encounters'],
          shrines: new Array(1e7) as RunState['dungeon']['shrines'],
          sanctuaries: new Array(1e7) as NonNullable<RunState['dungeon']['sanctuaries']>,
          vaults: new Array(1e7) as NonNullable<RunState['dungeon']['vaults']>,
          traps: new Array(1e7) as NonNullable<RunState['dungeon']['traps']>,
          altars: new Array(1e7) as NonNullable<RunState['dungeon']['altars']>,
          eliteTrials: new Array(1e7) as NonNullable<RunState['dungeon']['eliteTrials']>,
          secretRooms: new Array(1e7) as NonNullable<RunState['dungeon']['secretRooms']>,
        },
      };
      const startMs = Date.now();
      const vm1e7 = projectRunStateToViewModel(sparse1e7State, { content: CONTENT_PACK });
      expect(Date.now() - startMs).toBeLessThan(1000);
      expect(vm1e7.party).toEqual([]);
      expect(vm1e7.relics).toEqual([]);
      expect(vm1e7.settlement!.newlyBoundBeasts).toEqual([]);
      expect(vm1e7.settlement!.relicsCollected).toBe(0);
      expect(vm1e7.dungeon.chasingCount).toBe(0);
      expect(vm1e7.latestEventLine).toContain('沿石阶下探至第 2 层');

      const tip1e7Start = Date.now();
      const tip1e7 = buildDefeatPostmortemTip({
        outcome: 'defeat',
        floorReached: 1,
        battlesWon: 0,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        relicsCollected: 0,
        deathCauseName: null,
        wasBossDefeat: false,
        codexBoundCount: 0,
        partySpeciesIds: new Array(1e7) as string[],
      });
      expect(Date.now() - tip1e7Start).toBeLessThan(500);
      expect(tip1e7).toBe(
        '复盘：本局尚未尝试结契。下局遇敌可先按 [2] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
      );
    } finally {
      if (prevProto0 === undefined) {
        Reflect.deleteProperty(Array.prototype, '0');
      } else {
        Object.defineProperty(Array.prototype, '0', prevProto0);
      }
    }
  });

  it('computePactSetupHint only considers reachable switch keys [1]/[2]/[3] (memberIdx < 3) and never emits 切[4]', () => {
    const battleState = createTwoEnemyBattleState(20260420);
    const activeAlly = {
      ...battleState.party.members[0]!,
      uid: 'ally_slot0',
      hp: 40,
      maxHp: 40,
      skillIds: ['basic_strike'],
    };
    const faintedSlot1 = {
      ...battleState.party.members[1]!,
      uid: 'ally_slot1',
      hp: 0,
    };
    const faintedSlot2 = {
      ...battleState.party.members[2]!,
      uid: 'ally_slot2',
      hp: 0,
    };
    const mossSlot3 = {
      ...battleState.party.members[1]!,
      uid: 'ally_slot3_unreachable',
      speciesId: 'corrode_moss',
      clan: 'corrode' as const,
      element: 'water' as const,
      hp: 60,
      maxHp: 60,
      shield: 20,
      charge: 3,
      skillIds: ['uni_moss_dew'],
    };
    const targetFoe = {
      ...battleState.battle!.enemies[0]!,
      hp: 80,
      maxHp: 80,
      weakness: 0,
      hostility: 10,
      shield: 0,
    };

    const unreachableBenchState: RunState = {
      ...battleState,
      codex: { ...battleState.codex, entries: {} },
      party: {
        ...battleState.party,
        activeIndex: 0,
        members: [activeAlly, faintedSlot1, faintedSlot2, mossSlot3],
      },
      battle: {
        ...battleState.battle!,
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: targetFoe.uid,
        enemies: [targetFoe],
        enemyIntents: [],
        pactFactors: {
          ...battleState.battle!.pactFactors,
          weakness: 0,
          hostility: 10,
          chanceBp: 2000,
          conditionMet: true,
          bondCondition: null,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 500,
          },
        },
      },
    };
    const vmUnreachable = projectRunStateToViewModel(unreachableBenchState, {
      content: CONTENT_PACK,
    });
    expect(vmUnreachable.battle!.binding!.pactSetupHint).toBeNull();

    // Sanity: putting the exact same moss candidate at reachable slot 2 ([3]) DOES emit 切[3]
    const reachableBenchState: RunState = {
      ...unreachableBenchState,
      party: {
        ...unreachableBenchState.party,
        members: [activeAlly, faintedSlot1, { ...mossSlot3, uid: 'ally_slot2_reachable' }],
      },
    };
    const vmReachable = projectRunStateToViewModel(reachableBenchState, {
      content: CONTENT_PACK,
    });
    expect(vmReachable.battle!.binding!.pactSetupHint).toContain('切[3]');
    expect(vmReachable.battle!.binding!.pactSetupHint).not.toContain('切[4]');
  });
});

describe('T2-LiveAdapter (74019aa4): [P1-3] Non-default pact target NaN collapse, tick/codex clamping & control-char/unsafe-key stripping', () => {
  it('non-default pact target guards NaN/undefined/Infinity hostility and clamps chanceBp to 500..9500 (never collapses to 0% or leaks NaN)', () => {
    const battleState = createTwoEnemyBattleState(20260421);
    const secondEnemy = battleState.battle!.enemies[1]!;

    const nanHostilityState: RunState = {
      ...battleState,
      floorHostility: Number.NaN,
      battle: {
        ...battleState.battle!,
        enemies: [
          battleState.battle!.enemies[0]!,
          {
            ...secondEnemy,
            hostility: Number.NaN,
            weakness: 1,
          },
        ],
      },
    };
    const vmNan = projectRunStateToViewModel(nanHostilityState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    const bindingNan = vmNan.battle!.binding!;
    expect(Number.isFinite(bindingNan.effectiveHostility)).toBe(true);
    expect(bindingNan.effectiveHostility).toBe(0);
    expect(bindingNan.breakdown.hostilityPenaltyPct).toBe(0);
    expect(bindingNan.chancePct).toBeGreaterThanOrEqual(5);
    expect(bindingNan.chancePct).toBeLessThanOrEqual(95);

    // Extreme hostility on non-default target still clamps at floor 5% (500 bp), never 0%
    const extremeHostilityState: RunState = {
      ...battleState,
      floorHostility: 10000,
      battle: {
        ...battleState.battle!,
        enemies: [
          battleState.battle!.enemies[0]!,
          {
            ...secondEnemy,
            hostility: 10000,
            weakness: 0,
          },
        ],
      },
    };
    const vmExtreme = projectRunStateToViewModel(extremeHostilityState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmExtreme.battle!.binding!.chancePct).toBe(5);
  });

  it('formatLatestWhisper clamps tick to finite integer <= 999_999, and codex / run_started / run_restarted clamp counts <= 999_999 and completionPct in 0..100', () => {
    const baseRun = createAuditBaseRun(20260422);

    // Fractional & scientific-notation ticks
    const vmFracTick = projectRunStateToViewModel(
      {
        ...baseRun,
        tick: 19.7,
        lastEvents: [{ type: 'waited', tick: 19 }],
      },
      { content: CONTENT_PACK },
    );
    expect(vmFracTick.latestEventLine).toBe('#19 原地敛息等待一回合');

    const vmHugeTick = projectRunStateToViewModel(
      {
        ...baseRun,
        tick: 1e25,
        lastEvents: [{ type: 'waited', tick: 1e25 }],
      },
      { content: CONTENT_PACK },
    );
    expect(vmHugeTick.latestEventLine).toBe('#999999 原地敛息等待一回合');
    expect(vmHugeTick.latestEventLine).not.toMatch(/e\+/i);

    // run_started / run_restarted & projectCodex count clamping
    const hugeCodexState: RunState = {
      ...baseRun,
      codex: {
        ...baseRun.codex,
        pactedSpeciesCount: 1e25,
        totalSpeciesCount: 1e25,
        globalBonusBp: 500,
      },
      lastEvents: [{ type: 'run_started', seed: 1, starterSpeciesIds: ['echo_eave'] }],
    };
    const vmRunStarted = projectRunStateToViewModel(hugeCodexState, { content: CONTENT_PACK });
    expect(vmRunStarted.latestEventLine).toContain('999999/999999');
    expect(vmRunStarted.latestEventLine).not.toMatch(/e\+/i);
    expect(vmRunStarted.codex.boundSpeciesCount).toBe(999_999);
    expect(vmRunStarted.codex.totalSpecies).toBe(999_999);
    expect(vmRunStarted.codex.completionPct).toBeLessThanOrEqual(100);
    expect(vmRunStarted.codex.completionPct).toBeGreaterThanOrEqual(0);

    const vmRunRestarted = projectRunStateToViewModel(
      {
        ...hugeCodexState,
        lastEvents: [{ type: 'run_restarted', seed: 2 }],
      },
      { content: CONTENT_PACK },
    );
    expect(vmRunRestarted.latestEventLine).toContain('999999/999999');
    expect(vmRunRestarted.latestEventLine).not.toMatch(/e\+/i);

    // boundCount > totalSpecies must clamp completionPct to 100
    const overBoundCodex = projectRunStateToViewModel(
      {
        ...baseRun,
        codex: {
          ...baseRun.codex,
          pactedSpeciesCount: 500,
          totalSpeciesCount: 10,
          globalBonusBp: 500,
        },
      },
      { content: CONTENT_PACK },
    );
    expect(overBoundCodex.codex.completionPct).toBe(100);
  });

  it('resolveSpeciesDisplayName and seedLabel strip control chars, block prototype keys, and safely fall back on missing/malformed seed', () => {
    expect(resolveSpeciesDisplayName('__proto__')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('__PROTO__')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('constructor')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('prototype')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('toString')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('valueOf')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('hasOwnProperty')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('\u0000\u0007\u001f\u007f')).toBe('未知异兽');
    expect(resolveSpeciesDisplayName('wild\u0000\n\t_fox\u007f')).toBe('wild_fox');

    const baseRun = createAuditBaseRun(42);
    expect(projectRunStateToViewModel(baseRun, { content: CONTENT_PACK }).seedLabel).toBe(
      '种子 · 42',
    );

    const badSeeds: readonly unknown[] = [
      undefined,
      null,
      Symbol('seed'),
      Number.NaN,
      Number.POSITIVE_INFINITY,
      1e25,
      {},
      [],
      '__proto__',
      '__PROTO__',
      'constructor',
      'toString',
      'undefined',
      '\u0000\u001f\u007f',
    ];
    for (const badSeed of badSeeds) {
      const vm = projectRunStateToViewModel(
        { ...baseRun, seed: badSeed as number },
        { content: CONTENT_PACK },
      );
      expect(vm.seedLabel, `seed=${typeof badSeed === 'symbol' ? 'Symbol' : String(badSeed)}`).toBe(
        '种子 · 未知',
      );
      expect(vm.seedLabel).not.toContain('undefined');
      assertCleanPlayerCopy(vm.seedLabel, `seedLabel fallback`);
    }

    const ctrlSeedVm = projectRunStateToViewModel(
      { ...baseRun, seed: 'NYX\u0000\n-42\u007f' as unknown as number },
      { content: CONTENT_PACK },
    );
    expect(ctrlSeedVm.seedLabel).toBe('种子 · NYX-42');
  });
});

describe('T2-LiveAdapter (74019aa4): [P2-2] Floor-descended & postmortem prototype isolation + case-insensitive unsafe key blacklist', () => {
  it('resolveFloorDescendedThemeCue and formatFloorDescendedFeedLine ignore prototype-inherited ruleId, floor, and isBossFloor', () => {
    const baseRun = createAuditBaseRun(20260423);

    // Inherited ruleId on floorTheme
    const inheritedTheme = Object.create({ ruleId: 'stele_mist' }) as RunState['floorTheme'];
    const vmThemeProto = projectRunStateToViewModel(
      {
        ...baseRun,
        floorThemeMode: true,
        floorTheme: inheritedTheme,
        lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
      },
      { content: CONTENT_PACK },
    );
    expect(vmThemeProto.latestEventLine).toContain('沿石阶下探至第 2 层');
    expect(vmThemeProto.latestEventLine).not.toContain('碑廊薄雾');

    // Inherited floor and isBossFloor on floor_descended event
    const forgedDescendEv = Object.assign(
      Object.create({ floor: 5, isBossFloor: true }),
      { type: 'floor_descended' },
    ) as RunState['lastEvents'][number];
    const vmEvProto = projectRunStateToViewModel(
      {
        ...baseRun,
        floorThemeMode: false,
        lastEvents: [forgedDescendEv],
      },
      { content: CONTENT_PACK },
    );
    expect(vmEvProto.latestEventLine).toBe('沿石阶下探至第 1 层');
    expect(vmEvProto.latestEventLine).not.toContain('第 5 层');
    expect(vmEvProto.latestEventLine).not.toContain('镇庭首领层');
  });

  it('buildDefeatPostmortemTip ignores prototype-inherited wasBossDefeat, deathCauseName, floorReached, outcome, and partySpeciesIds', () => {
    const protoForged = Object.assign(
      Object.create({
        outcome: 'victory',
        wasBossDefeat: true,
        deathCauseName: '伪造镇守',
        floorReached: 5,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        relicsCollected: 1,
        partySpeciesIds: ['corrode_moss'],
      }),
      {
        floorReached: 1,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 1,
        relicsCollected: 3,
      },
    ) as DefeatPostmortemInput;

    const tip = buildDefeatPostmortemTip(protoForged);
    expect(tip).toBe(
      '复盘：遇强敌可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换阵并借神龛整备续航。',
    );
    expect(tip).not.toContain('镇守');
    expect(tip).not.toContain('伪造镇守');

    const protoOnly = Object.create({
      wasBossDefeat: true,
      deathCauseName: '伪造兽',
      floorReached: 4,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 1,
      partySpeciesIds: ['corrode_moss'],
    }) as DefeatPostmortemInput;
    const tipProtoOnly = buildDefeatPostmortemTip(protoOnly);
    expect(tipProtoOnly).toBe(
      '复盘：本局尚未尝试结契。下局遇敌可先按 [2] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    );
  });

  it('UNSAFE_POSTMORTEM_CAUSE_KEYS filters prototype and JS literal keys case-insensitively (including hasOwnProperty, undefined, NaN, null)', () => {
    const unsafeKeys = [
      '__PROTO__',
      'Constructor',
      'PROTOTYPE',
      'TOSTRING',
      'VALUEOF',
      'hasOwnProperty',
      'HASOWNPROPERTY',
      'undefined',
      'UNDEFINED',
      'NaN',
      'nan',
      'null',
      'NULL',
    ] as const;

    for (const key of unsafeKeys) {
      for (const rawCause of [key, `侵蚀余毒 · ${key}`]) {
        const bossTip = buildDefeatPostmortemTip({
          outcome: 'defeat',
          floorReached: 3,
          battlesWon: 4,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: rawCause,
          wasBossDefeat: true,
          codexBoundCount: 2,
        });
        expect(bossTip, `boss unsafe cause=${rawCause}`).toBe(
          '复盘：遇镇守强敌时，优先用破盾技或五行克制击碎护盾，身中多层侵蚀时按 [1/2/3] 换阵止损。',
        );

        const normalTip = buildDefeatPostmortemTip({
          outcome: 'defeat',
          floorReached: 1,
          battlesWon: 1,
          pactsAttempted: 1,
          pactsSucceeded: 1,
          relicsCollected: 3,
          deathCauseName: rawCause,
          wasBossDefeat: false,
          codexBoundCount: 1,
        });
        expect(normalTip, `normal unsafe cause=${rawCause}`).toBe(
          '复盘：遇强敌可借五行克制抢占先手，残血或身中减益时及时按 [1/2/3] 换阵并借神龛整备续航。',
        );
      }
    }
  });
});

// =============================================================================
// RedTeam a6527b8e Part B + A-P2-1 Regression Suite (U1)
// =============================================================================

describe('RedTeam a6527b8e Part B + A-P2-1 regressions (liveAdapter)', () => {
  it('[B-P0-1] simulateUnitSwitchIncoming survives non-iterable enemyIntents and sparse 1e7 enemyIntents without crash, DoS, or prototype bleed', () => {
    const battleState = createTwoEnemyBattleState(20260424);
    const foe0 = battleState.battle!.enemies[0]!;
    const activeAlly = battleState.party.members[0]!;

    // 1. Non-array truthy enemyIntents ({} and 42) must NOT throw TypeError in simulateUnitSwitchIncoming
    for (const badIntents of [{} as unknown, 42 as unknown]) {
      const malformedBattleState: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemyIntents: badIntents as RunState['battle'] extends infer B
            ? B extends { enemyIntents: infer I }
              ? I
              : never
            : never,
        },
      };
      expect(() =>
        projectRunStateToViewModel(malformedBattleState, { content: CONTENT_PACK }),
      ).not.toThrow();
      const vm = projectRunStateToViewModel(malformedBattleState, { content: CONTENT_PACK });
      expect(vm.battle?.enemyIntents).toEqual([]);
    }

    // 2. Sparse 1e7 enemyIntents + Array.prototype[0] hostile lethal intent must NOT DoS or inject prototype damage
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
    try {
      Object.defineProperty(Array.prototype, '0', {
        value: {
          actorUid: foe0.uid,
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 9999,
        },
        configurable: true,
        writable: true,
      });
      const sparseIntents = new Array(1e7) as NonNullable<RunState['battle']>['enemyIntents'];
      const sparseState: RunState = {
        ...battleState,
        party: {
          ...battleState.party,
          activeIndex: 0,
          members: [
            { ...activeAlly, hp: 50, maxHp: 50 },
            ...battleState.party.members.slice(1).map((m) => ({ ...m, hp: 50, maxHp: 50 })),
          ],
        },
        battle: {
          ...battleState.battle!,
          enemyIntents: sparseIntents,
        },
      };
      const t0 = Date.now();
      const vm = projectRunStateToViewModel(sparseState, { content: CONTENT_PACK });
      expect(Date.now() - t0).toBeLessThan(300);
      expect(vm.battle?.enemyIntents).toEqual([]);
      const benchUnits = vm.party.filter((u) => !u.isActive && u.hp > 0);
      expect(benchUnits.length).toBeGreaterThan(0);
      for (const unit of benchUnits) {
        expect(unit.switchForecast).toBeDefined();
        expect(unit.switchForecast!.estimatedIncomingDamage).toBe(0);
        expect(unit.switchForecast!.lethalRisk).toBe(false);
      }
    } finally {
      if (prevProto0 === undefined) {
        Reflect.deleteProperty(Array.prototype, '0');
      } else {
        Object.defineProperty(Array.prototype, '0', prevProto0);
      }
    }
  });

  it('[B-P1-1 & A-P2-1] unifies signed effectiveHostility sum with operand clamping across bossStage, default binding fallback, and non-default pact target', () => {
    const battleState = createTwoEnemyBattleState(20260425);
    const foe0 = battleState.battle!.enemies[0]!;
    const foe1 = battleState.battle!.enemies[1]!;

    // 1. Boss battle with negative floorHostility (-15) + boss hostility (10) -> effectiveHostility MUST be 0 (not 10)
    //    AND default target pactFactors.hostility = NaN fallback MUST also yield 0 (not 10)
    const negBossState: RunState = {
      ...battleState,
      floorHostility: -15,
      battle: {
        ...battleState.battle!,
        enemies: [
          { ...foe0, hostility: 10 },
          { ...foe1, hostility: 10 },
        ],
        pactFactors: {
          ...battleState.battle!.pactFactors!,
          hostility: Number.NaN,
        },
        bossState: {
          bossUid: foe0.uid,
          archetypeId: 'f3_kiln',
          phase: 1,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 0,
          summonCount: 0,
          charge: null,
        },
      },
    };
    const vmNegBoss = projectRunStateToViewModel(negBossState, { content: CONTENT_PACK });
    expect(vmNegBoss.battle?.bossStage?.effectiveHostility).toBe(0);
    expect(vmNegBoss.battle?.binding?.effectiveHostility).toBe(0);

    // 2. Extreme floorHostility (1e25) MUST cap at 999_999 across bossStage and binding
    const hugeHostilityState: RunState = {
      ...negBossState,
      floorHostility: 1e25,
      battle: {
        ...negBossState.battle!,
        pactFactors: {
          ...negBossState.battle!.pactFactors!,
          hostility: 1e25,
        },
      },
    };
    const vmHuge = projectRunStateToViewModel(hugeHostilityState, { content: CONTENT_PACK });
    expect(vmHuge.battle?.bossStage?.effectiveHostility).toBe(999_999);
    expect(vmHuge.battle?.binding?.effectiveHostility).toBe(999_999);
    expect(vmHuge.battle?.binding?.breakdown.floorHostility).toBe(999_999);

    // 3. [A-P2-1] IEEE-754 overflow (1e308 + 1e308 -> +Infinity) MUST clamp to 999_999 instead of falling back to 0!
    const overflowState: RunState = {
      ...negBossState,
      floorHostility: 1e308,
      battle: {
        ...negBossState.battle!,
        enemies: [
          { ...foe0, hostility: 1e308 },
          { ...foe1, hostility: 1e308 },
        ],
      },
    };
    const vmOverflowNonDefault = projectRunStateToViewModel(overflowState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmOverflowNonDefault.battle?.binding?.effectiveHostility).toBe(999_999);
    expect(vmOverflowNonDefault.battle?.bossStage?.effectiveHostility).toBe(999_999);
  });

  it('[B-P2-1] bounds projectCodex party member.affixes and computeSelfHpCostDeltaBp triggeredOnceKeys against 1e7 sparse DoS and Array.prototype[0] injection', () => {
    const battleState = createTwoEnemyBattleState(20260426);
    const activeAlly = battleState.party.members[0]!;
    const sampleAffixId = CONTENT_PACK.affixes[0]!.id;

    // 1. projectCodex party member.affixes with 1e7 sparse hole + Array.prototype[0] affix
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');
    try {
      Object.defineProperty(Array.prototype, '0', {
        value: sampleAffixId,
        configurable: true,
        writable: true,
      });
      const sparseAffixes = new Array(1e7) as string[];
      const codexSparseState: RunState = {
        ...battleState,
        codex: {
          ...battleState.codex,
          entries: {},
        },
        party: {
          ...battleState.party,
          members: [
            {
              ...activeAlly,
              speciesId: 'uncovered_audit_beast',
              affixes: sparseAffixes,
            },
          ],
        },
      };
      const tCodex = Date.now();
      const vmCodex = projectRunStateToViewModel(codexSparseState, { content: CONTENT_PACK });
      expect(Date.now() - tCodex).toBeLessThan(300);
      const uncoveredEntry = vmCodex.codex.entries.find(
        (e) => e.speciesId === 'uncovered_audit_beast',
      );
      expect(uncoveredEntry).toBeDefined();
      expect(uncoveredEntry!.signatureAffixes).toEqual([]);
      expect(vmCodex.party[0]?.affixes).toEqual([]);

      // 2. computeSelfHpCostDeltaBp with 1e7 sparse triggeredOnceKeys + Array.prototype[0] forged onceKey
      const testRelicId = 'test_once_self_hp_relic';
      const forgedOnceKey = `relic:${testRelicId}:0`;
      Object.defineProperty(Array.prototype, '0', {
        value: forgedOnceKey,
        configurable: true,
        writable: true,
      });

      const hpPctSkillId = 'test_hp_pct_skill';
      const baseSkill = CONTENT_PACK.skills[0]!;
      const baseRelic = CONTENT_PACK.relics[0]!;
      const customPack: ContentPack = {
        ...CONTENT_PACK,
        skills: [
          ...CONTENT_PACK.skills,
          {
            ...baseSkill,
            id: hpPctSkillId,
            name: '燃血试技',
            trigger: 'active',
            element: activeAlly.element,
            cost: { type: 'hp_pct', amount: 2000 },
          },
        ],
        relics: [
          ...CONTENT_PACK.relics,
          {
            ...baseRelic,
            id: testRelicId,
            name: '燃血省耗试物',
            effects: [
              {
                hook: 'on_hit',
                oncePerBattle: true,
                op: { op: 'modify_self_hp_cost_bp', value: -5000 },
              },
            ],
            downside: undefined,
          },
        ],
      };

      const sparseOnceKeys = new Array(1e7) as string[];
      const selfHpState: RunState = {
        ...battleState,
        party: {
          ...battleState.party,
          activeIndex: 0,
          members: [
            {
              ...activeAlly,
              hp: 100,
              maxHp: 100,
              skillIds: [hpPctSkillId],
            },
          ],
        },
        relics: [{ id: testRelicId, active: true, charges: 0, maxCharges: 0, triggeredCount: 0 }],
        battle: {
          ...battleState.battle!,
          triggeredOnceKeys: sparseOnceKeys,
        },
      };

      const tSelfHp = Date.now();
      const vmSelfHp = projectRunStateToViewModel(selfHpState, { content: customPack });
      expect(Date.now() - tSelfHp).toBeLessThan(300);
      const activeSkill = vmSelfHp.party[0]?.skills?.find((s) => s.id === hpPctSkillId);
      // Base 20% with -50% relic reduction = 10% ('血-10%'); if Array.prototype[0] leaked, it would show '血-20%'.
      expect(activeSkill?.costTag).toBe('血-10%');
    } finally {
      if (prevProto0 === undefined) {
        Reflect.deleteProperty(Array.prototype, '0');
      } else {
        Object.defineProperty(Array.prototype, '0', prevProto0);
      }
    }
  });

  it('[6bb7cc13 P1-1, P1-2, P1-3] bounds codex discoveredAffixes, battle.brokenEnemyUids, and settlement lastBattleEnemies against 1e7 sparse DoS and Array.prototype[0] injection', () => {
    const battleState = createTwoEnemyBattleState(20260427);
    const foe0 = battleState.battle!.enemies[0]!;
    const sampleAffixId = CONTENT_PACK.affixes[0]!.id;
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, '0');

    try {
      // 1. [P1-1] projectCodex: both pack species & extra codexEntries discoveredAffixes 1e7 sparse + Array.prototype[0]
      Object.defineProperty(Array.prototype, '0', {
        value: sampleAffixId,
        configurable: true,
        writable: true,
      });
      const sparseDiscovered1 = new Array(1e7) as string[];
      const sparseDiscovered2 = new Array(1e7) as string[];
      const codexAffixState: RunState = {
        ...battleState,
        codex: {
          ...battleState.codex,
          entries: {
            echo_eave: {
              speciesId: 'echo_eave',
              seenCount: 2,
              pactedCount: 1,
              discoveredAffixes: sparseDiscovered1,
            },
            custom_extra_beast: {
              speciesId: 'custom_extra_beast',
              seenCount: 1,
              pactedCount: 1,
              discoveredAffixes: sparseDiscovered2,
            },
          },
        },
      };
      const tP11 = Date.now();
      const vmP11 = projectRunStateToViewModel(codexAffixState, { content: CONTENT_PACK });
      expect(Date.now() - tP11).toBeLessThan(300);
      const packEntry = vmP11.codex.entries.find((e) => e.speciesId === 'echo_eave');
      const extraEntry = vmP11.codex.entries.find((e) => e.speciesId === 'custom_extra_beast');
      expect(packEntry).toBeDefined();
      expect(packEntry!.signatureAffixes).toEqual([]);
      expect(extraEntry).toBeDefined();
      expect(extraEntry!.signatureAffixes).toEqual([]);

      // 2. [P1-2] computeEnemyBondProgress shield_broken: 1e7 sparse brokenEnemyUids + Array.prototype[0] = foe0.uid
      Object.defineProperty(Array.prototype, '0', {
        value: foe0.uid,
        configurable: true,
        writable: true,
      });
      const sparseBrokenUids = new Array(1e7) as string[];
      const shieldState: RunState = {
        ...battleState,
        battle: {
          ...battleState.battle!,
          enemyShieldBroken: false,
          brokenEnemyUids: sparseBrokenUids,
          bossState: {
            bossUid: foe0.uid,
            archetypeId: 'f3_kiln',
            phase: 2,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
            turnsSinceCharge: 0,
            summonCount: 0,
            charge: null,
          },
          pactFactors: {
            ...battleState.battle!.pactFactors!,
            bondCondition: { kind: 'shield_broken' },
            conditionMet: false,
          },
        },
      };
      const tP12 = Date.now();
      const vmP12 = projectRunStateToViewModel(shieldState, { content: CONTENT_PACK });
      expect(Date.now() - tP12).toBeLessThan(300);
      const foe0View = vmP12.battle?.foes.find((e) => e.instanceId === foe0.uid);
      expect(foe0View).toBeDefined();
      expect(foe0View!.bondStatusBadge?.met).toBe(false);
      expect(foe0View!.bondStatusBadge?.label).toBe('待破盾');
      expect(vmP12.battle?.binding?.conditionMet).toBe(false);

      // 3. [P1-3] resolveKnownBattleEnemyName: gameover status death with 1e7 sparse lastBattleEnemies + Array.prototype[0]
      Object.defineProperty(Array.prototype, '0', {
        value: { speciesId: 'echo_eave', hp: 10, row: 'front' },
        configurable: true,
        writable: true,
      });
      const sparseLastEnemies = new Array(1e7) as NonNullable<RunState['battle']>['enemies'];
      const gameoverState: RunState = {
        ...battleState,
        phase: 'gameover',
        battle: null,
        stats: {
          ...battleState.stats,
          deathCause: 'corrode',
        },
      };
      const tP13 = Date.now();
      const vmP13 = projectRunStateToViewModel(gameoverState, {
        content: CONTENT_PACK,
        lastBattleEnemies: sparseLastEnemies,
      });
      expect(Date.now() - tP13).toBeLessThan(300);
      expect(vmP13.settlement?.deathCauseName).toBe('侵蚀余毒');
      expect(vmP13.settlement?.deathCauseName).not.toContain('檐鸣兽');
    } finally {
      if (prevProto0 === undefined) {
        Reflect.deleteProperty(Array.prototype, '0');
      } else {
        Object.defineProperty(Array.prototype, '0', prevProto0);
      }
    }
  });

  it('[a63ecdd9 Part 2 #1 P1] createLiveViewModelSource memoizes lastBattleEnemies copy so steady-state battle frames do 0 scans/allocations while refreshing on new enemies ref or post-explore re-entry', () => {
    const battleState = createTwoEnemyBattleState(20260428);
    let enemyReads = 0;
    const makeTrackedEnemies = (enemies: NonNullable<RunState['battle']>['enemies']) =>
      new Proxy(enemies, {
        get(target, prop, receiver) {
          if (prop === '0' || prop === 'length') {
            enemyReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
        getOwnPropertyDescriptor(target, prop) {
          if (prop === '0') {
            enemyReads += 1;
          }
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      });

    const trackedEnemies1 = makeTrackedEnemies(battleState.battle!.enemies);
    const trackedBattle1: RunState = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        enemies: trackedEnemies1,
      },
    };

    let currentState: RunState = trackedBattle1;
    const src = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

    // 1. Warmup snapshot reads enemies once
    const vm1 = src.getSnapshot();
    expect(enemyReads).toBeGreaterThan(0);

    // 2. Steady-state 60fps battle frames with same state & enemies ref: strictly 0 reads on battle.enemies
    enemyReads = 0;
    for (let i = 0; i < 10; i += 1) {
      const steadyVm = src.getSnapshot();
      expect(steadyVm).toBe(vm1);
    }
    expect(enemyReads).toBe(0);

    // 3. New enemies array ref triggers a single refresh, then steady-state returns to 0 reads
    let enemyReads2 = 0;
    const trackedEnemies2 = new Proxy([...battleState.battle!.enemies], {
      get(target, prop, receiver) {
        if (prop === '0') {
          enemyReads2 += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (prop === '0') {
          enemyReads2 += 1;
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    currentState = {
      ...battleState,
      battle: {
        ...battleState.battle!,
        enemies: trackedEnemies2,
      },
    };
    const vm2 = src.getSnapshot();
    expect(vm2).not.toBe(vm1);
    expect(enemyReads2).toBeGreaterThan(0);

    enemyReads2 = 0;
    expect(src.getSnapshot()).toBe(vm2);
    expect(enemyReads2).toBe(0);

    // 4. Explore resets lastBattleEnemiesSourceRef; re-entering battle with trackedEnemies1 re-snapshots cleanly for terminal settlement
    currentState = {
      ...battleState,
      phase: 'explore',
      battle: null,
    };
    src.getSnapshot();

    enemyReads = 0;
    currentState = trackedBattle1;
    src.getSnapshot();
    expect(enemyReads).toBeGreaterThan(0);

    const expectedFoeName = resolveSpeciesDisplayName(
      battleState.battle!.enemies[0]!.speciesId,
      CONTENT_PACK,
    );
    currentState = {
      ...battleState,
      phase: 'gameover',
      battle: null,
      stats: {
        ...battleState.stats,
        deathCause: 'corrode',
      },
    };
    const gameoverVm = src.getSnapshot();
    expect(gameoverVm.settlement?.deathCauseName).toContain(expectedFoeName);
  });
});
