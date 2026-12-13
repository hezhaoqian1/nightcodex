import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import type { MetaChronicleSummary } from '../src/save/chronicle';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  RelicOfferSynergyPreview,
  ShrineOfferOptionView,
  ShrineOfferView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness (Supports Optional classList / removeEventListener Omission)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public rows = 0;
  public placeholder = '';
  public value = '';
  public title = '';
  public type = '';
  public tabIndex = 0;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{ readonly type: string; readonly listener: (ev: unknown) => void }> = [];
  public focusCount = 0;
  public blurCount = 0;
  public selectCount = 0;
  public readonly classList?: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
  };
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(
    tagName: string,
    ownerDoc: FakeDocument,
    options?: { readonly omitClassList?: boolean },
  ) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
    if (!options?.omitClassList) {
      this.classList = {
        add: (...tokens: string[]): void => {
          for (const token of tokens) {
            this.classList!.toggle(token, true);
          }
        },
        remove: (...tokens: string[]): void => {
          for (const token of tokens) {
            this.classList!.toggle(token, false);
          }
        },
        toggle: (token: string, force?: boolean): boolean => {
          const list = this.className.split(/\s+/).filter(Boolean);
          const has = list.includes(token);
          const want = force === undefined ? !has : force;
          if (want && !has) {
            list.push(token);
          } else if (!want && has) {
            list.splice(list.indexOf(token), 1);
          }
          this.className = list.join(' ');
          return want;
        },
        contains: (token: string): boolean =>
          this.className.split(/\s+/).filter(Boolean).includes(token),
      };
    }
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.remove();
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') {
      this.id = value;
    }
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
    for (let i = this.listeners.length - 1; i >= 0; i -= 1) {
      if (this.listeners[i]!.type === type && this.listeners[i]!.listener === listener) {
        this.listeners.splice(i, 1);
      }
    }
  }

  public focus(): void {
    this.focusCount += 1;
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    this.blurCount += 1;
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }

  public select(): void {
    this.selectCount += 1;
  }

  public click(target: FakeElement = this): void {
    const ev = { target };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.getAttribute('role') === 'dialog');
    }
    return [];
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const c of node.children) {
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  public findAllByClass(cls: string): FakeElement[] {
    return this.findAll((el) => el.hasToken(cls));
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }
}

class FakeDocument {
  public activeElement: FakeElement | null = null;
  private readonly omitClassList: boolean;

  constructor(options?: { readonly omitClassList?: boolean }) {
    this.omitClassList = Boolean(options?.omitClassList);
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, { omitClassList: this.omitClassList });
  }
}

interface KeyDispatchResult {
  readonly defaultPrevented: boolean;
  readonly propagationStopped: boolean;
  readonly immediatePropagationStopped: boolean;
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly windowListeners: WindowListenerEntry[];
  readonly winObj: Record<string, unknown>;
  setClipboard(clipboard: { readonly writeText?: (text: string) => unknown } | undefined): void;
  dispatchWindowKeyDown(init: {
    readonly key: string;
    readonly code?: string;
    readonly shiftKey?: boolean;
    readonly ctrlKey?: boolean;
    readonly altKey?: boolean;
    readonly metaKey?: boolean;
    readonly repeat?: boolean;
    readonly isComposing?: boolean;
    readonly defaultPrevented?: boolean;
    readonly target?: EventTarget | null;
  }): KeyDispatchResult;
  restore(): void;
}

function installFakeDom(options?: {
  readonly omitClassList?: boolean;
  readonly clipboard?: { readonly writeText?: (text: string) => unknown };
}): InstalledDom {
  const prevDocument = (globalThis as { document?: unknown }).document;
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevHtmlElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const prevNavigatorDesc = Object.getOwnPropertyDescriptor(globalThis, 'navigator');

  const doc = new FakeDocument({ omitClassList: options?.omitClassList });
  const host = doc.createElement('div');
  const windowListeners: WindowListenerEntry[] = [];

  const winObj: Record<string, unknown> = {
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      for (let i = windowListeners.length - 1; i >= 0; i -= 1) {
        const entry = windowListeners[i]!;
        if (
          entry.type === type &&
          entry.listener === listener &&
          entry.capture === Boolean(capture)
        ) {
          windowListeners.splice(i, 1);
        }
      }
    },
  };

  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = winObj;
  (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeElement;

  const setClipboard = (
    clipboard: { readonly writeText?: (text: string) => unknown } | undefined,
  ): void => {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: clipboard !== undefined ? { clipboard } : {},
    });
  };
  setClipboard(options?.clipboard);

  const dispatchWindowKeyDown: InstalledDom['dispatchWindowKeyDown'] = (init) => {
    let defaultPrevented = Boolean(init.defaultPrevented);
    let propagationStopped = false;
    let immediatePropagationStopped = false;
    const ev = {
      key: init.key,
      code: init.code ?? init.key,
      shiftKey: Boolean(init.shiftKey),
      ctrlKey: Boolean(init.ctrlKey),
      altKey: Boolean(init.altKey),
      metaKey: Boolean(init.metaKey),
      repeat: Boolean(init.repeat),
      isComposing: Boolean(init.isComposing),
      target: init.target ?? null,
      get defaultPrevented(): boolean {
        return defaultPrevented;
      },
      preventDefault(): void {
        defaultPrevented = true;
      },
      stopPropagation(): void {
        propagationStopped = true;
      },
      stopImmediatePropagation(): void {
        immediatePropagationStopped = true;
      },
    };
    for (const entry of [...windowListeners]) {
      if (entry.type !== 'keydown') {
        continue;
      }
      entry.listener(ev);
      if (immediatePropagationStopped) {
        break;
      }
    }
    return { defaultPrevented, propagationStopped, immediatePropagationStopped };
  };

  const restore = (): void => {
    (globalThis as { document?: unknown }).document = prevDocument;
    (globalThis as { window?: unknown }).window = prevWindow;
    (globalThis as { HTMLElement?: unknown }).HTMLElement = prevHtmlElement;
    if (prevNavigatorDesc !== undefined) {
      Object.defineProperty(globalThis, 'navigator', prevNavigatorDesc);
    } else {
      delete (globalThis as { navigator?: unknown }).navigator;
    }
  };

  return { doc, host, windowListeners, winObj, setClipboard, dispatchWindowKeyDown, restore };
}

let activeDom: InstalledDom | null = null;

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function makeRelicOption(
  id: string,
  name: string,
  synergyPreviews?: readonly RelicOfferSynergyPreview[],
): ShrineOfferOptionView {
  return {
    id,
    name,
    category: 'combat',
    upside: '全队攻势 +10%',
    downside: '敌意 +3',
    charges: null,
    active: true,
    ...(synergyPreviews !== undefined ? { synergyPreviews } : {}),
  };
}

function makeChronicleSummary(overrides?: Partial<MetaChronicleSummary>): MetaChronicleSummary {
  return {
    totalRuns: 0,
    totalVictories: 0,
    winRateBp: 0,
    bestFloor: 0,
    bestWinStreak: 0,
    currentBestStreak: 0,
    fastestVictoryTurns: null,
    clearedDifficultyCount: 0,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 2,
        victories: 2,
        winRateBp: 10000,
        currentStreak: 2,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 25,
      },
      {
        difficulty: 'ashen',
        unlocked: true,
        cleared: false,
        runs: 1,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 3,
        fastestVictoryTurns: null,
      },
      {
        difficulty: 'abyssal',
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ],
    recentRuns: [],
    ...overrides,
  };
}

// =============================================================================
// Part A: shrineOfferModal.ts Fixes (c8a49fa7 #1, #2, #3, #7)
// =============================================================================

describe('R69-B4 Part A: shrineOfferModal keyboard/IME/focus, sparse options & synergy clarity', () => {
  it('A1: sets dialog.tabIndex = -1, ignores IME isComposing/Process & modifier+Tab, and guards window.removeEventListener in destroy()', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    const dialog = activeDom.host.findByClass('nc-shrine-modal')!;
    expect(dialog.tabIndex).toBe(-1);

    modal.update({
      shrineId: 'shrine_a1',
      options: [makeRelicOption('r1', '寒泉玉佩'), makeRelicOption('r2', '古铜铎')],
    });

    // IME isComposing & key === 'Process' must NEVER trigger pick, skip, or Tab hijack
    for (const evInit of [
      { key: '1', code: 'Digit1', isComposing: true },
      { key: '2', code: 'Digit2', isComposing: true },
      { key: 's', code: 'KeyS', isComposing: true },
      { key: 'Escape', code: 'Escape', isComposing: true },
      { key: 'Tab', code: 'Tab', isComposing: true },
      { key: 'Process', code: 'Digit1' },
      { key: 'Process', code: 'KeyS' },
      { key: 'Process', code: 'Escape' },
      { key: 'Process', code: 'Tab' },
    ]) {
      const res = activeDom.dispatchWindowKeyDown(evInit);
      expect(res.defaultPrevented, `IME key ${evInit.key}/${evInit.code} must be ignored`).toBe(false);
      expect(res.propagationStopped, `IME key ${evInit.key}/${evInit.code} must not stop propagation`).toBe(false);
    }
    expect(onPick).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();

    // Ctrl+Tab / Alt+Tab / Meta+Tab must NEVER hijack browser tab switching
    for (const mod of [{ ctrlKey: true }, { altKey: true }, { metaKey: true }] as const) {
      const res = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', ...mod });
      expect(res.defaultPrevented).toBe(false);
      expect(res.propagationStopped).toBe(false);
    }

    // When focusables.length === 0, Tab focuses dialog (which has tabIndex = -1)
    for (const btn of activeDom.host.findAllByClass('nc-shrine-card')) {
      btn.disabled = true;
    }
    activeDom.host.findByClass('nc-shrine-skip-btn')!.disabled = true;
    dialog.focusCount = 0;
    const emptyTabRes = activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
    expect(emptyTabRes.defaultPrevented).toBe(true);
    expect(dialog.focusCount).toBe(1);
    expect(activeDom.doc.activeElement).toBe(dialog);

    // destroy() must guard missing/non-function window.removeEventListener
    delete activeDom.winObj.removeEventListener;
    expect(() => modal.destroy()).not.toThrow();
    expect(modal.isOpen()).toBe(false);
  });

  it('A2: closes cleanly on undefined/non-array/all-sparse options and maps sparse [undefined, relicB] hotkey [2] -> onPick(1) while ignoring unrendered [1]', () => {
    activeDom = installFakeDom();
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const onPick = vi.fn();
    const onSkip = vi.fn();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    // undefined offer and non-array options close cleanly without throwing
    expect(() => modal.update(undefined as unknown as ShrineOfferView | null)).not.toThrow();
    expect(modal.isOpen()).toBe(false);

    expect(() =>
      modal.update({
        shrineId: 'shrine_non_array',
        options: null as unknown as ShrineOfferView['options'],
      }),
    ).not.toThrow();
    expect(modal.isOpen()).toBe(false);

    // Sparse array [undefined, relicB] -> renders only [2], key [1] does nothing, key [2] invokes onPick(1)
    const relicB = makeRelicOption('rel_b', '玄铁镇印');
    modal.update({
      shrineId: 'shrine_sparse',
      options: [undefined, relicB] as unknown as ShrineOfferView['options'],
    });
    expect(modal.isOpen()).toBe(true);
    const cards = activeDom.host.findAllByClass('nc-shrine-card');
    expect(cards).toHaveLength(1);
    expect(cards[0]!.dataset.optionIndex).toBe('1');
    expect(cards[0]!.findByClass('nc-shrine-key')?.textContent).toBe('[2]');

    const key1Res = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(key1Res.defaultPrevented).toBe(false);
    expect(onPick).not.toHaveBeenCalled();

    const key2Res = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' });
    expect(key2Res.defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenLastCalledWith(1);

    // Shifting same relic from index 1 -> index 0 must invalidate signature (0 JSON.stringify) and rebind hotkey [1] -> onPick(0)
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    modal.update({
      shrineId: 'shrine_sparse',
      options: [relicB, undefined] as unknown as ShrineOfferView['options'],
    });
    expect(stringifySpy).not.toHaveBeenCalled();
    const shiftedCards = activeDom.host.findAllByClass('nc-shrine-card');
    expect(shiftedCards).toHaveLength(1);
    expect(shiftedCards[0]!.dataset.optionIndex).toBe('0');
    expect(shiftedCards[0]!.findByClass('nc-shrine-key')?.textContent).toBe('[1]');

    onPick.mockClear();
    expect(activeDom.dispatchWindowKeyDown({ key: '2', code: 'Digit2' }).defaultPrevented).toBe(false);
    expect(onPick).not.toHaveBeenCalled();
    expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
    expect(onPick).toHaveBeenCalledWith(0);

    // All-undefined sparse options must close cleanly and restore focus instead of opening an empty modal
    const prevFocusCount = opener.focusCount;
    modal.update({
      shrineId: 'shrine_all_sparse',
      options: [undefined, undefined] as unknown as ShrineOfferView['options'],
    });
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.findAllByClass('nc-shrine-card')).toHaveLength(0);
    expect(opener.focusCount).toBe(prevFocusCount + 1);

    modal.destroy();
  });

  it('A3: includes tagLabel in signature, computes accurate remaining gap / 已极鸣, renders colorblind Tier-1 vs Tier-2 glyphs (▸ 共鸣： / ✦ 极鸣：), and caps inline bonus clutter to top-1 activating preview', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // 1. Accurate remaining gap when chipLabel is empty: threshold 3 - nextCount 1 = 差2共鸣; threshold 3 - nextCount 4 = 已极鸣
    const gapPreview: RelicOfferSynergyPreview = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      currentCount: 0,
      nextCount: 1,
      currentTier: 0,
      nextTier: 0,
      willActivateTier: null,
      threshold: 3,
      chipLabel: '',
      bonusSummary: '引爆伤 +8%',
    };
    const maxedPreview: RelicOfferSynergyPreview = {
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 3,
      nextCount: 4,
      currentTier: 2,
      nextTier: 2,
      willActivateTier: null,
      threshold: 3,
      chipLabel: '',
      bonusSummary: '结契率 +14%',
    };
    const offerGap: ShrineOfferView = {
      shrineId: 'shrine_a3_gap',
      options: [makeRelicOption('r_gap', '残碑铜匣', [gapPreview, maxedPreview])],
    };
    modal.update(offerGap);
    const chipsGap = activeDom.host.findAllByClass('nc-shrine-synergy-chip');
    expect(chipsGap).toHaveLength(2);
    expect(chipsGap[0]!.textContent).toBe('蚀渊 0→1（差2共鸣）');
    expect(chipsGap[1]!.textContent).toBe('灵契 3→4（已极鸣）');

    // 2. Signature includes preview.tagLabel -> mutating ONLY tagLabel invalidates DOM with 0 JSON.stringify
    const cardBefore = activeDom.host.findByClass('nc-shrine-card')!;
    modal.update({
      shrineId: 'shrine_a3_gap',
      options: [
        makeRelicOption('r_gap', '残碑铜匣', [{ ...gapPreview, tagLabel: '腐渊' }, maxedPreview]),
      ],
    });
    expect(stringifySpy).not.toHaveBeenCalled();
    const cardAfter = activeDom.host.findByClass('nc-shrine-card')!;
    expect(cardAfter).not.toBe(cardBefore);
    expect(cardAfter.findAllByClass('nc-shrine-synergy-chip')[0]!.textContent).toBe('腐渊 0→1（差2共鸣）');

    // 3. Colorblind Tier-1 vs Tier-2 inline bonus prefix & top-1 activating inline bonus cap
    const tier1Preview: RelicOfferSynergyPreview = {
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 1,
      nextCount: 2,
      currentTier: 0,
      nextTier: 1,
      willActivateTier: 1,
      threshold: 2,
      chipLabel: '灵契 1→2 · 激活共鸣',
      bonusSummary: '结契率 +7%',
    };
    const tier2Preview: RelicOfferSynergyPreview = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      currentCount: 2,
      nextCount: 3,
      currentTier: 1,
      nextTier: 2,
      willActivateTier: 2,
      threshold: 3,
      chipLabel: '蚀渊 2→3 · 升格极鸣',
      bonusSummary: '全伤 +4% · 引爆伤 +15%',
    };
    const teaserPreview: RelicOfferSynergyPreview = {
      tag: 'sustain',
      tagLabel: '续命',
      currentCount: 0,
      nextCount: 1,
      currentTier: 0,
      nextTier: 0,
      willActivateTier: null,
      threshold: 2,
      chipLabel: '续命 0→1（差1共鸣）',
      bonusSummary: '',
      teaserBonusSummary: '命中回血 +2% · 过层休整 +8%',
    };

    modal.update({
      shrineId: 'shrine_a3_tiers',
      options: [
        // Card [1]: Tier-1 activating only
        makeRelicOption('r_t1', '红丝契铃', [tier1Preview]),
        // Card [2]: Tier-1 + Tier-2 + 0->1 teaser -> caps inline bonus to AT MOST 1 (top-priority Tier-2!)
        makeRelicOption('r_multi', '双鸣古炉', [tier1Preview, tier2Preview, teaserPreview]),
        // Card [3]: 0->1 teaser only
        makeRelicOption('r_teaser', '青苔药瓢', [teaserPreview]),
      ],
    });

    const cards = activeDom.host.findAllByClass('nc-shrine-card');
    expect(cards).toHaveLength(3);

    // Card [1]: Tier-1 uses ▸ 共鸣：
    const card0Bonuses = cards[0]!.findAllByClass('nc-shrine-synergy-bonus');
    expect(card0Bonuses).toHaveLength(1);
    expect(card0Bonuses[0]!.textContent).toBe('▸ 共鸣：结契率 +7%');

    // Card [2]: Renders all 3 chips with full tooltips, caps inline bonus to 1 (Tier-2 ✦ 极鸣：), keeps all details in aria-label
    const card1Chips = cards[1]!.findAllByClass('nc-shrine-synergy-chip');
    expect(card1Chips).toHaveLength(3);
    expect(card1Chips[0]!.title).toContain('结契率 +7%');
    expect(card1Chips[1]!.title).toContain('全伤 +4% · 引爆伤 +15%');
    expect(card1Chips[2]!.title).toContain('2件：命中回血 +2% · 过层休整 +8%');

    const card1Bonuses = cards[1]!.findAllByClass('nc-shrine-synergy-bonus');
    expect(card1Bonuses).toHaveLength(1);
    expect(card1Bonuses[0]!.dataset.activateTier).toBe('2');
    expect(card1Bonuses[0]!.textContent).toBe('✦ 极鸣：全伤 +4% · 引爆伤 +15%');

    const card1Aria = cards[1]!.getAttribute('aria-label') ?? '';
    expect(card1Aria).toContain('结契率 +7%');
    expect(card1Aria).toContain('全伤 +4% · 引爆伤 +15%');
    expect(card1Aria).toContain('2件：命中回血 +2% · 过层休整 +8%');

    // Card [3]: 0->1 teaser keeps exact 2件：... copy
    const card2Bonuses = cards[2]!.findAllByClass('nc-shrine-synergy-bonus');
    expect(card2Bonuses).toHaveLength(1);
    expect(card2Bonuses[0]!.textContent).toBe('2件：命中回血 +2% · 过层休整 +8%');

    modal.destroy();
  });
});

// =============================================================================
// Part B: chronicleModal.ts Fixes (c8a49fa7 #1, #4, #7)
// =============================================================================

describe('R69-B4 Part B: chronicleModal keyboard/stub-DOM safety, preview error wipe, signature & a11y', () => {
  it('B1: hoists Ctrl/Alt/Meta+Tab & IME guards before Tab trap, works cleanly on classList-less stub DOMs, and guards window.removeEventListener in destroy()', () => {
    activeDom = installFakeDom({ omitClassList: true });
    const onImportBackup = vi.fn(() => ({ ok: false as const, reason: 'checksum_mismatch' }));
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup,
    });

    const summary = makeChronicleSummary();
    expect(() => modal.open(summary, { isPreview: false })).not.toThrow();

    const backupSection = activeDom.host.findByClass('nc-chronicle-backup')!;
    const statusEl = activeDom.host.findByClass('nc-chronicle-backup-status')!;
    const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    const mergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;

    expect(statusEl.hasToken('nc-chronicle-backup-status--idle')).toBe(true);

    // Trigger error status without .classList
    backupInput.value = 'NC1-BROKEN-CODE';
    expect(() => mergeBtn.click()).not.toThrow();
    expect(statusEl.hasToken('nc-chronicle-backup-status--error')).toBe(true);
    expect(statusEl.hasToken('nc-chronicle-backup-status--idle')).toBe(false);

    // Toggle preview lock without .classList
    expect(() => modal.update(summary, { isPreview: true })).not.toThrow();
    expect(backupSection.hasToken('nc-chronicle-backup--preview-locked')).toBe(true);

    // Ctrl+Tab / Alt+Tab / Meta+Tab and IME Process/isComposing on Tab MUST NOT be hijacked
    for (const evInit of [
      { key: 'Tab', code: 'Tab', ctrlKey: true },
      { key: 'Tab', code: 'Tab', altKey: true },
      { key: 'Tab', code: 'Tab', metaKey: true },
      { key: 'Tab', code: 'Tab', isComposing: true },
      { key: 'Process', code: 'Tab' },
    ]) {
      const res = activeDom.dispatchWindowKeyDown(evInit);
      expect(res.defaultPrevented, `Modifier/IME Tab must pass through`).toBe(false);
      expect(res.propagationStopped, `Modifier/IME Tab must not stop propagation`).toBe(false);
      expect(res.immediatePropagationStopped).toBe(false);
    }

    // destroy() guards missing window.removeEventListener
    delete activeDom.winObj.removeEventListener;
    expect(() => modal.destroy()).not.toThrow();
    expect(modal.isOpen()).toBe(false);
  });

  it('B2: clears stale live-mode errors when entering preview mode via update() or open(), fixes fastestVictoryTurns signature collision, makes ledger keyboard-scrollable, adds colorblind prefixes, fixes clipboard aria-live & marks ⚠ 覆盖导入', async () => {
    let resolveClip: (() => void) | null = null;
    let rejectClip: ((err: Error) => void) | null = null;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve, reject) => {
          resolveClip = resolve;
          rejectClip = reject;
        }),
    );

    activeDom = installFakeDom({ clipboard: { writeText } });
    const importCalls: Array<{ readonly code: string; readonly mode: string }> = [];
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-TEST' }),
      onImportBackup: (code, mode) => {
        importCalls.push({ code, mode });
        if (code === 'NC1-BAD') {
          return { ok: false, reason: 'checksum_mismatch' };
        }
        return { ok: true, mode };
      },
    });

    const emptyRunsSummary = makeChronicleSummary({
      bestFloor: 0,
      fastestVictoryTurns: -1 as unknown as number,
      recentRuns: [],
    });
    modal.open(emptyRunsSummary, { isPreview: false });

    const closeBtn = activeDom.host.findByClass('nc-chronicle-close-btn')!;
    const ledgerEl = activeDom.host.findByClass('nc-chronicle-ledger')!;
    const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;
    const exportBtn = activeDom.host.findByClass('nc-chronicle-export-btn')!;
    const mergeBtn = activeDom.host.findByClass('nc-chronicle-import-merge-btn')!;
    const replaceBtn = activeDom.host.findByClass('nc-chronicle-import-replace-btn')!;
    const statusEl = activeDom.host.findByClass('nc-chronicle-backup-status')!;
    const previewNotice = activeDom.host.findByClass('nc-chronicle-preview-notice')!;

    // 1. Danger-prefixed ⚠ 覆盖导入 retains single-click importReplace callback
    expect(replaceBtn.textContent).toBe('⚠ 覆盖导入');
    expect(replaceBtn.getAttribute('aria-description') ?? '').toContain('覆盖');
    backupInput.value = 'NC1-VALID-ONCE';
    replaceBtn.click();
    expect(importCalls).toEqual([{ code: 'NC1-VALID-ONCE', mode: 'replace' }]);

    // 2. Fresh-save floor tile keeps R53 compatibility ('第 0 层') while annotating valid ARIA group label + region role on ledger
    const overviewTiles = activeDom.host.findAllByClass('nc-chronicle-stat');
    const floorTileEl = overviewTiles[1]!;
    const floorValEl = floorTileEl.findByClass('nc-chronicle-stat-val')!;
    expect(floorValEl.textContent).toBe('第 0 层');
    expect(floorTileEl.getAttribute('role')).toBe('group');
    expect(floorTileEl.getAttribute('aria-label')).toBe('最高深入：尚无记录');
    expect(ledgerEl.getAttribute('role')).toBe('region');

    // 3. Stale live-mode error MUST be cleared & hidden upon entering preview mode via update() AND open()
    backupInput.value = 'NC1-BAD';
    mergeBtn.click();
    expect(statusEl.classList!.contains('nc-chronicle-backup-status--error')).toBe(true);
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).toContain('防篡改校验');

    modal.update(emptyRunsSummary, { isPreview: true });
    expect(previewNotice.hidden).toBe(false);
    expect(statusEl.hidden).toBe(true);
    expect(statusEl.classList!.contains('nc-chronicle-backup-status--error')).toBe(false);
    expect(statusEl.textContent).not.toContain('防篡改校验');

    // Switch back to live, trigger error again, then transition via open(..., { isPreview: true }) while already open
    modal.update(emptyRunsSummary, { isPreview: false });
    backupInput.value = 'NC1-BAD';
    mergeBtn.click();
    expect(statusEl.classList!.contains('nc-chronicle-backup-status--error')).toBe(true);

    // Also verify className fallback strips duplicate tokens when classList is absent
    const savedClassListDesc = Object.getOwnPropertyDescriptor(statusEl, 'classList');
    Object.defineProperty(statusEl, 'classList', {
      value: undefined,
      configurable: true,
      writable: true,
    });
    statusEl.className =
      'nc-chronicle-backup-status nc-chronicle-backup-status--error nc-chronicle-backup-status--error';
    modal.open(emptyRunsSummary, { isPreview: true });
    expect(previewNotice.hidden).toBe(false);
    expect(statusEl.hidden).toBe(true);
    expect(statusEl.className.split(/\s+/)).not.toContain('nc-chronicle-backup-status--error');
    expect(statusEl.textContent).not.toContain('防篡改校验');
    if (savedClassListDesc) {
      Object.defineProperty(statusEl, 'classList', savedClassListDesc);
    }

    // 4. Isolated signature collision fix: ONLY fastestVictoryTurns changes (-1 -> 0, then diff[1] NaN -> 0) without mutating any other fields (0 JSON.stringify)
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const baseDiffs = [
      {
        difficulty: 'standard' as const,
        unlocked: true,
        cleared: true,
        runs: 1,
        victories: 1,
        winRateBp: 10000,
        currentStreak: 1,
        bestStreak: 1,
        bestFloor: 5,
        fastestVictoryTurns: 25,
      },
      {
        difficulty: 'ashen' as const,
        unlocked: true,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: Number.NaN,
      },
      {
        difficulty: 'abyssal' as const,
        unlocked: false,
        cleared: false,
        runs: 0,
        victories: 0,
        winRateBp: 0,
        currentStreak: 0,
        bestStreak: 0,
        bestFloor: 0,
        fastestVictoryTurns: null,
      },
    ];
    const sigBaseSummary = makeChronicleSummary({
      bestFloor: 0,
      fastestVictoryTurns: -1 as unknown as number,
      difficulties: baseDiffs,
      recentRuns: [],
    });
    modal.update(sigBaseSummary, { isPreview: true });
    const fastestValEl = overviewTiles[3]!.findByClass('nc-chronicle-stat-val')!;
    expect(fastestValEl.textContent).toBe('尚无通关');

    // Step 4a: ONLY summary.fastestVictoryTurns transitions -1 -> 0 (every other field identical!)
    const sigSummaryZero = makeChronicleSummary({
      ...sigBaseSummary,
      fastestVictoryTurns: 0,
    });
    modal.update(sigSummaryZero, { isPreview: true });
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(fastestValEl.textContent).toBe('0 回合');

    // Step 4b: ONLY difficulties[1].fastestVictoryTurns transitions NaN -> 0 (every other field identical!)
    const sigDiffZero = makeChronicleSummary({
      ...sigSummaryZero,
      difficulties: [
        baseDiffs[0]!,
        { ...baseDiffs[1]!, fastestVictoryTurns: 0 },
        baseDiffs[2]!,
      ],
    });
    modal.update(sigDiffZero, { isPreview: true });
    expect(stringifySpy).not.toHaveBeenCalled();
    const diffCards = activeDom.host.findAllByClass('nc-chronicle-diff-card');
    expect(diffCards[1]!.textContent).toContain('0 回合');

    // Step 4c: bestFloor 0 -> 5 clears fresh-save ARIA group annotation
    modal.update(makeChronicleSummary({ ...sigDiffZero, bestFloor: 5 }), { isPreview: true });
    expect(floorValEl.textContent).toBe('第 5 层');
    expect(floorTileEl.getAttribute('role')).toBeNull();
    expect(floorTileEl.getAttribute('aria-label')).toBeNull();

    // 5. Colorblind difficulty status & outcome prefixes (Eastern ink-seal ◆ / ✕ / ⊘ / ▸ / ✓, ZERO ★)
    const withRunsSummary = makeChronicleSummary({
      bestFloor: 5,
      recentRuns: [
        {
          runNumber: 2,
          seed: 202,
          difficulty: 'standard',
          outcome: 'victory',
          maxFloor: 5,
          turns: 31,
          defeatedCount: 10,
          bondedCount: 2,
          partySpeciesIds: ['echo_eave'],
          relicIds: [],
        },
        {
          runNumber: 1,
          seed: 101,
          difficulty: 'ashen',
          outcome: 'defeat',
          maxFloor: 3,
          turns: 18,
          defeatedCount: 5,
          bondedCount: 1,
          partySpeciesIds: ['corrode_moss'],
          relicIds: [],
          finalFoeSpeciesId: 'corrode_abyss',
        },
      ],
    });

    // Empty runs -> ledgerEl.tabIndex === -1 & skipped in Tab trap
    expect(ledgerEl.tabIndex).toBe(-1);
    closeBtn.focus();
    activeDom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
    expect(activeDom.doc.activeElement).toBe(closeBtn);

    // Populated runs -> ledgerEl.tabIndex === 0 & included in Tab trap (verified in preview mode where backup controls are disabled)
    modal.update(withRunsSummary, { isPreview: true });
    expect(ledgerEl.tabIndex).toBe(0);

    const diffStatuses = activeDom.host.findAllByClass('nc-chronicle-diff-status');
    expect(diffStatuses[0]!.textContent).toBe('✓ 已通关');
    expect(diffStatuses[1]!.textContent).toBe('▸ 已解锁');
    expect(diffStatuses[2]!.textContent).toBe('⊘ 未解锁');

    const outcomes = activeDom.host.findAllByClass('nc-chronicle-outcome');
    expect(outcomes[0]!.textContent).toBe('◆ 凯旋');
    expect(outcomes[1]!.textContent).toBe('✕ 止步');
    expect(activeDom.host.textContent).not.toContain('★');

    // In preview mode with recentRuns > 0, focusables = [closeBtn, ledgerEl]
    closeBtn.focus();
    const wrapBackToLedger = activeDom.dispatchWindowKeyDown({
      key: 'Tab',
      code: 'Tab',
      shiftKey: true,
    });
    expect(wrapBackToLedger.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(ledgerEl);

    const wrapFwdFromLedger = activeDom.dispatchWindowKeyDown({
      key: 'Tab',
      code: 'Tab',
      shiftKey: false,
    });
    expect(wrapFwdFromLedger.defaultPrevented).toBe(true);
    expect(activeDom.doc.activeElement).toBe(closeBtn);

    // 6. Clipboard async aria-live must NOT announce manual-copy fallback before Promise settles
    modal.update(withRunsSummary, { isPreview: false });
    exportBtn.click();
    expect(statusEl.textContent).not.toContain('请手动全选复制');
    expect(statusEl.textContent).toContain('正在复制');

    resolveClip!();
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe('已生成 NC1 备份码（已复制至剪贴板）');

    // Second export rejects -> announces manual-copy fallback only AFTER rejection
    exportBtn.click();
    expect(statusEl.textContent).not.toContain('请手动全选复制');
    rejectClip!(new Error('Denied'));
    await Promise.resolve();
    await Promise.resolve();
    expect(statusEl.textContent).toBe('已生成 NC1 备份码，请手动全选复制');

    modal.destroy();
  });
});

// =============================================================================
// Part C: Source Hygiene & Redlines
// =============================================================================

describe('R69-B4 Part C: Source hygiene & hard redlines for shrineOfferModal.ts and chronicleModal.ts', () => {
  it('enforces zero 100vh, zero any/@ts-ignore/eslint-disable, zero JSON.stringify, zero Math.random, zero Western ★, zero forbidden terms & zero deep sim imports', () => {
    for (const relPath of ['src/ui/shrineOfferModal.ts', 'src/ui/chronicleModal.ts'] as const) {
      const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
      expect(src, `${relPath} must not contain 100vh`).not.toMatch(/100vh/i);
      expect(src, `${relPath} must not contain JSON.stringify`).not.toContain('JSON.stringify');
      expect(src, `${relPath} must not contain Math.random`).not.toContain('Math.' + 'random');
      expect(src, `${relPath} must not contain Western ★`).not.toContain('★');
      expect(src, `${relPath} must not contain @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${relPath} must not contain eslint-disable`).not.toContain('eslint-disable');
      expect(src, `${relPath} must not contain explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
      expect(findForbiddenTerm(src), `${relPath} forbidden term`).toBeNull();
      expect(src, `${relPath} deep sim import`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }
  });
});
