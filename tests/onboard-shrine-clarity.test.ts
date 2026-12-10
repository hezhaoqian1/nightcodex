/**
 * W7: Shrine / Elite / Boss Relic Selection Modal (古坛择遗 / 精锐战利 / 镇守秘藏)
 * Situational Decision Clarity, Synergy-Activation Callout & Boundary Hardening — Strict RED -> GREEN Suite.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, step, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountShrineOfferModal,
  resolveShrineDecisionAdvice,
} from '../src/ui/shrineOfferModal';
import type {
  RelicOfferSynergyPreview,
  ShrineOfferOptionView,
  ShrineOfferView,
} from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:拉满|起飞|白给|硬刚|秒杀|爆杀|翻车|普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;
const FALSE_DEFER_RE = /(?:暂留|稍后折返|稍后再选)/;

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function assertCleanAdviceCopy(text: string, label: string): void {
  expect(text.length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(text.length, `${label} must be <= 48 chars (got ${text.length}: ${text})`).toBeLessThanOrEqual(48);
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} falsely implies offer stays open after skip`).not.toMatch(FALSE_DEFER_RE);
  expect(text, `${label} contains Western star`).not.toContain('★');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/1e\+\d+/i);
}

// =============================================================================
// Minimal Headless DOM Harness with Write Instrumentation
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public style: Record<string, string> | undefined = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public textWriteCount = 0;
  public hiddenWriteCount = 0;
  public replaceChildrenCount = 0;
  private _hidden = false;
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
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const shouldHave = force !== undefined ? force : !has;
      if (shouldHave && !has) {
        tokens.push(token);
        this.className = tokens.join(' ');
      } else if (!shouldHave && has) {
        this.className = tokens.filter((t) => t !== token).join(' ');
      }
      return shouldHave;
    },
  };

  public constructor(
    tagName: string,
    private readonly ownerDoc: FakeDocument,
    omitStyle = false,
  ) {
    this.tagName = tagName.toUpperCase();
    if (omitStyle) {
      this.style = undefined;
    }
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(v: boolean) {
    this.hiddenWriteCount += 1;
    this._hidden = Boolean(v);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._text;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this.textWriteCount += 1;
    this._text = String(v ?? '');
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === this.ownerDoc.body) {
        return true;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCount += 1;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') entry.listener({ target: this });
    }
  }

  public focus(): void {
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = this.ownerDoc.body;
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
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (selector === '[role="dialog"]' && node.getAttribute('role') === 'dialog') {
        out.push(node);
      }
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const child of this.children) {
      const found = child.findByClass(token);
      if (found) return found;
    }
    return null;
  }

  public resetWriteCounters(): void {
    this.textWriteCount = 0;
    this.hiddenWriteCount = 0;
    this.replaceChildrenCount = 0;
    for (const child of this.children) {
      child.resetWriteCounters();
    }
  }

  public totalSubtreeWrites(): number {
    let total = this.textWriteCount + this.hiddenWriteCount + this.replaceChildrenCount;
    for (const child of this.children) {
      total += child.totalSubtreeWrites();
    }
    return total;
  }
}

class FakeDocument {
  public readonly body: FakeElement;
  public activeElement: FakeElement | null;

  public constructor(private readonly omitStyle = false) {
    this.body = new FakeElement('body', this, omitStyle);
    this.activeElement = this.body;
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, this.omitStyle);
  }
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  dispatchWindowKeyDown(init: {
    code?: string;
    key?: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    repeat?: boolean;
    target?: unknown;
  }): { defaultPrevented: boolean };
  restore(): void;
}

function installFakeDom(options?: { omitStyle?: boolean }): InstalledDom {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtmlEl = globalThis.HTMLElement;
  const doc = new FakeDocument(options?.omitStyle === true);
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const windowListeners: ListenerEntry[] = [];

  const fakeWindow = {
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (entry) =>
          entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  return {
    doc,
    host,
    windowListeners,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      const evt = {
        code: init.code ?? '',
        key: init.key ?? '',
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        repeat: init.repeat ?? false,
        target: init.target ?? doc.activeElement,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(evt);
        }
      }
      return { defaultPrevented };
    },
    restore() {
      Object.defineProperty(globalThis, 'document', {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: prevWin,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: prevHtmlEl,
        configurable: true,
        writable: true,
      });
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Fixture Builders
// =============================================================================

function makeOption(
  idx: number,
  overrides?: Partial<ShrineOfferOptionView>,
): ShrineOfferOptionView {
  return {
    id: `relic_w7_${idx}`,
    name: `古遗物 ${idx}`,
    category: idx === 2 ? 'pact' : idx === 1 ? 'dungeon' : 'combat',
    upside: '出战增益提升',
    downside: '承受轻微代价',
    charges: null,
    active: true,
    synergyPreviews: [],
    ...overrides,
  };
}

function makePreview(
  overrides?: Partial<RelicOfferSynergyPreview>,
): RelicOfferSynergyPreview {
  return {
    tag: 'echo',
    tagLabel: '回响共鸣',
    currentCount: 0,
    nextCount: 1,
    threshold: 2,
    currentTier: 0,
    willActivateTier: null,
    nextTier: 0,
    chipLabel: '回响共鸣 0→1（差1共鸣）',
    bonusSummary: '',
    ...overrides,
  };
}

function makeOffer(overrides?: Partial<ShrineOfferView>): ShrineOfferView {
  return {
    shrineId: 'shrine_w7_base',
    source: 'shrine',
    options: [makeOption(1), makeOption(2), makeOption(3)],
    ...overrides,
  };
}

// =============================================================================
// 1. Pure Helper: resolveShrineDecisionAdvice (All Branches + Copy Hygiene)
// =============================================================================

describe('W7 Shrine Offer Decision Clarity (src/ui/shrineOfferModal.ts)', () => {
  it('returns "" on malformed/empty offers and resolves Tier-2, Tier-1, and source-specific advice cleanly (<= 48 chars, zero defer claim)', () => {
    for (const bad of [
      null,
      undefined,
      [],
      'shrine',
      42,
      true,
      { shrineId: 'x', options: null },
      { shrineId: 'x', options: [] },
      { shrineId: 'x', options: [null, undefined, 42, []] },
    ]) {
      expect(resolveShrineDecisionAdvice(bad as unknown as ShrineOfferView)).toBe('');
    }

    // 1a. Single Tier-2 activation beats Tier-1 on another option
    const singleTier2 = resolveShrineDecisionAdvice(
      makeOffer({
        options: [
          makeOption(1, {
            synergyPreviews: [makePreview({ willActivateTier: 1, currentCount: 1, nextCount: 2 })],
          }),
          makeOption(2, {
            synergyPreviews: [makePreview({ willActivateTier: 2, currentCount: 3, nextCount: 4 })],
          }),
          makeOption(3),
        ],
      }),
    );
    expect(singleTier2).toBe(
      '建议：按 [2] 可即刻升格极鸣共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。',
    );
    assertCleanAdviceCopy(singleTier2, 'shrine single tier2');

    // 1b. Multi Tier-2 activation (all 3 slots — worst-case length check)
    const multiTier2 = resolveShrineDecisionAdvice(
      makeOffer({
        options: [
          makeOption(1, { synergyPreviews: [makePreview({ willActivateTier: 2 })] }),
          makeOption(2, { synergyPreviews: [makePreview({ willActivateTier: 2 })] }),
          makeOption(3, { synergyPreviews: [makePreview({ willActivateTier: 2 })] }),
        ],
      }),
    );
    expect(multiTier2).toBe(
      '建议：[1]/[2]/[3] 皆可升格极鸣，先比「▼ 代价」择一，不合用按 [0] 跳过。',
    );
    assertCleanAdviceCopy(multiTier2, 'shrine multi tier2 3 slots');

    // 2a. Single Tier-1 activation
    const singleTier1 = resolveShrineDecisionAdvice(
      makeOffer({
        options: [
          makeOption(1),
          makeOption(2),
          makeOption(3, { synergyPreviews: [makePreview({ willActivateTier: 1 })] }),
        ],
      }),
    );
    expect(singleTier1).toBe(
      '建议：按 [3] 可即刻激活遗物共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。',
    );
    assertCleanAdviceCopy(singleTier1, 'shrine single tier1');

    // 2b. Multi Tier-1 activation (all 3 slots — worst-case length check)
    const multiTier1 = resolveShrineDecisionAdvice(
      makeOffer({
        options: [
          makeOption(1, { synergyPreviews: [makePreview({ willActivateTier: 1 })] }),
          makeOption(2, { synergyPreviews: [makePreview({ willActivateTier: 1 })] }),
          makeOption(3, { synergyPreviews: [makePreview({ willActivateTier: 1 })] }),
        ],
      }),
    );
    expect(multiTier1).toBe(
      '建议：[1]/[2]/[3] 皆可激活共鸣，先比「▼ 代价」择一，不合用按 [0] 跳过。',
    );
    assertCleanAdviceCopy(multiTier1, 'shrine multi tier1 3 slots');

    // 3a. Boss source (3 options, 2 options, 1 option)
    const boss3 = resolveShrineDecisionAdvice(makeOffer({ source: 'boss' }));
    expect(boss3).toBe(
      '建议：镇守秘藏收益高，先看「▼ 代价」按 [1/2/3] 择契合者，代价相冲按 [0] 跳过。',
    );
    assertCleanAdviceCopy(boss3, 'boss 3 options');

    const boss2 = resolveShrineDecisionAdvice(
      makeOffer({ source: 'boss', options: [makeOption(1), makeOption(2)] }),
    );
    expect(boss2).toBe(
      '建议：镇守秘藏收益高，先看「▼ 代价」按 [1]/[2] 择契合者，代价相冲按 [0] 跳过。',
    );
    assertCleanAdviceCopy(boss2, 'boss 2 options');

    // 3b. Elite source (1 option & 3 options)
    const elite1 = resolveShrineDecisionAdvice(
      makeOffer({ source: 'elite', options: [makeOption(1)] }),
    );
    expect(elite1).toBe(
      '建议：精锐战利择一留用，先看「▼ 代价」按 [1] 补强战力，代价相冲按 [0] 跳过。',
    );
    assertCleanAdviceCopy(elite1, 'elite 1 option');

    // 3c. Shrine source & malformed/prototype-key source fallback
    for (const badSource of ['shrine', 'unknown_source', 'constructor', '__proto__', 'toString', undefined]) {
      const shrineAdvice = resolveShrineDecisionAdvice(
        makeOffer({ source: badSource as ShrineOfferView['source'] }),
      );
      expect(shrineAdvice).toBe(
        '建议：每件遗物皆含正反效果，先看「▼ 代价」按 [1/2/3] 择取，代价相冲按 [0] 跳过。',
      );
      assertCleanAdviceCopy(shrineAdvice, `shrine (${String(badSource)})`);
    }
  });

  it('bounds synergyPreviews scan to <= 16 entries and ignores inherited sparse Array.prototype entries', () => {
    const sparse = new Array<RelicOfferSynergyPreview>(1_000_000);
    let maxIdxRead = -1;
    const proxy = new Proxy(sparse, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          maxIdxRead = Math.max(maxIdxRead, Number(prop));
        }
        return Reflect.get(target, prop, receiver);
      },
      getOwnPropertyDescriptor(target, prop) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          maxIdxRead = Math.max(maxIdxRead, Number(prop));
        }
        return Reflect.getOwnPropertyDescriptor(target, prop);
      },
    });
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    Object.defineProperty(Array.prototype, 0, {
      value: makePreview({ willActivateTier: 2 }),
      configurable: true,
      writable: true,
    });
    try {
      const advice = resolveShrineDecisionAdvice(
        makeOffer({
          options: [makeOption(1, { synergyPreviews: proxy })],
        }),
      );
      expect(advice).toBe(
        '建议：每件遗物皆含正反效果，先看「▼ 代价」按 [1] 择取，代价相冲按 [0] 跳过。',
      );
      expect(maxIdxRead).toBeLessThanOrEqual(15);
    } finally {
      if (prevProto0) {
        Object.defineProperty(Array.prototype, 0, prevProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
    }
  });

  it('mounts <p class="nc-shrine-advice" hidden> right after .nc-shrine-subtitle with zero inline style overrides, 0 DOM writes on unchanged/null updates, intact shortcuts/focus, and full destroy() cleanup', () => {
    activeDom = installFakeDom();
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const picked: number[] = [];
    let skipped = 0;
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: (index) => picked.push(index),
      onSkip: () => {
        skipped += 1;
      },
    });

    try {
      const backdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
      const header = activeDom.host.findByClass('nc-shrine-header')!;
      const subtitleEl = activeDom.host.findByClass('nc-shrine-subtitle')!;
      const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
      const adviceEl = activeDom.host.findByClass('nc-shrine-advice')!;

      expect(adviceEl, 'Missing .nc-shrine-advice element').not.toBeNull();
      expect(adviceEl.tagName).toBe('P');
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(adviceEl.parentNode).toBe(header);
      expect(header.children.indexOf(adviceEl)).toBe(header.children.indexOf(subtitleEl) + 1);
      // Zero inline style overrides (governed strictly by src/ui/styles.css)
      expect(Object.keys(adviceEl.style ?? {})).toHaveLength(0);

      // Repeated update(null) while closed writes 0 DOM properties
      backdrop.resetWriteCounters();
      modal.update(null);
      modal.update(null);
      expect(backdrop.totalSubtreeWrites()).toBe(0);

      const stringifySpy = vi.spyOn(JSON, 'stringify');

      // Open with Tier-1 activation on [2]
      const tier1Offer = makeOffer({
        options: [
          makeOption(1),
          makeOption(2, { synergyPreviews: [makePreview({ willActivateTier: 1 })] }),
          makeOption(3),
        ],
      });
      modal.update(tier1Offer);
      expect(modal.isOpen()).toBe(true);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveShrineDecisionAdvice(tier1Offer));
      assertCleanAdviceCopy(adviceEl.textContent, 'live tier1 advice');

      // Zero DOM writes on unchanged update()
      const firstCardBefore = cardsRow.children[0];
      backdrop.resetWriteCounters();
      modal.update({
        ...tier1Offer,
        options: tier1Offer.options.map((o) => ({
          ...o,
          synergyPreviews: [...(o.synergyPreviews ?? [])],
        })),
      });
      expect(cardsRow.children[0]).toBe(firstCardBefore);
      expect(backdrop.totalSubtreeWrites()).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();

      // Switch to Boss offer with no activation
      const bossOffer = makeOffer({ source: 'boss' });
      modal.update(bossOffer);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveShrineDecisionAdvice(bossOffer));

      // Shortcuts [1]/[2]/[3]/[0]/[S]/[Esc] stay intact
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit3', key: '3' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
      activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
      expect(picked).toEqual([0, 1, 2]);
      expect(skipped).toBe(3);

      // update(null) closes, clears/hides adviceEl, restores focus; second update(null) does 0 writes
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.doc.activeElement).toBe(opener);

      backdrop.resetWriteCounters();
      modal.update(null);
      expect(backdrop.totalSubtreeWrites()).toBe(0);

      // Re-open then destroy() clears cardsRow, clears/hides adviceEl, hides backdrop, removes listeners, restores focus
      modal.update(tier1Offer);
      expect(modal.isOpen()).toBe(true);
      modal.destroy();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(cardsRow.children).toHaveLength(0);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.windowListeners).toHaveLength(0);
      expect(activeDom.doc.activeElement).toBe(opener);

      // Post-destroy update is a safe no-op
      modal.update(bossOffer);
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });

  it('survives malformed/non-object updates, null/sparse options, huge synergyPreviews, and missing string fields without throwing or leaking undefined/NaN', () => {
    activeDom = installFakeDom({ omitStyle: true });
    const opener = activeDom.doc.createElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-shrine-advice')!;
      const dialog = activeDom.host.findByClass('nc-shrine-modal')!;

      // Malformed / non-object / empty-options inputs close safely
      for (const bad of [
        undefined,
        null,
        [],
        'bad',
        42,
        false,
        { shrineId: 's', options: null },
        { shrineId: 's', options: [null, undefined, 'bad'] },
      ]) {
        modal.update(makeOffer());
        expect(modal.isOpen()).toBe(true);
        expect(() => modal.update(bad as unknown as ShrineOfferView | null)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(adviceEl.hidden).toBe(true);
        expect(adviceEl.textContent).toBe('');
        expect(activeDom.doc.activeElement).toBe(opener);
      }

      // Malformed fields & huge synergyPreviews array do not throw or leak undefined/NaN
      const hugePreviews = new Array<RelicOfferSynergyPreview>(100_000);
      hugePreviews[0] = {
        tag: 'echo',
        tagLabel: undefined as unknown as string,
        currentCount: Number.NaN,
        nextCount: Number.POSITIVE_INFINITY,
        threshold: 1e25 as unknown as 2 | 3,
        currentTier: 0,
        willActivateTier: 1,
        nextTier: 1,
        chipLabel: '',
        bonusSummary: '回响增幅',
      };
      expect(() =>
        modal.update({
          shrineId: 123 as unknown as string,
          source: 'shrine',
          options: [
            null as unknown as ShrineOfferOptionView,
            {
              id: undefined as unknown as string,
              name: undefined as unknown as string,
              category: 'constructor' as unknown as ShrineOfferOptionView['category'],
              upside: undefined as unknown as string,
              downside: undefined as unknown as string,
              charges: null,
              active: true,
              synergyPreviews: hugePreviews,
            },
          ],
        }),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(dialog.textContent).not.toContain('undefined');
      expect(dialog.textContent).not.toContain('NaN');
      expect(dialog.textContent).not.toContain('Infinity');
      expect(dialog.textContent).not.toMatch(/1e\+\d+/i);
      expect(adviceEl.textContent).toContain('[2]');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Real Sim + ViewModel Projection Integration & Permanent-Skip Contract
// =============================================================================

describe('W7 Real createRun + step + projectRunStateToViewModel Integration', () => {
  it('projects real CONTENT_PACK shrine offers (baseline & Tier-1 synergy activation) into mountShrineOfferModal and verifies sim skip permanently clears offer', () => {
    const taggedRelics = CONTENT_PACK.relics.filter(
      (r) => Array.isArray(r.synergyTags) && r.synergyTags.length > 0,
    );
    const pairTag = taggedRelics[0]!.synergyTags![0]!;
    const sameTagRelics = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes(pairTag));
    expect(sameTagRelics.length).toBeGreaterThanOrEqual(2);
    const ownedRelic = sameTagRelics[0]!;
    const activatingRelic = sameTagRelics[1]!;
    const otherRelic = CONTENT_PACK.relics.find(
      (r) => r.id !== ownedRelic.id && r.id !== activatingRelic.id && !r.synergyTags?.includes(pairTag),
    )!;

    const baseRun = createRun(20261219, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });

    // (a) No synergy owned -> Shrine advice highlights reviewing downside & [1]/[2] or [0] skip
    const stateNoSyn: RunState = {
      ...baseRun,
      phase: 'explore',
      relics: [],
      pendingShrineOffer: {
        shrineId: 'shrine_real_1',
        relicIds: [activatingRelic.id, otherRelic.id],
      },
    };
    const vmNoSyn = projectRunStateToViewModel(stateNoSyn, { content: CONTENT_PACK });
    expect(vmNoSyn.shrineOffer).not.toBeNull();

    // (b) 1 relic with pairTag already owned -> picking option [1] activates Tier-1 synergy
    const stateTier1: RunState = {
      ...stateNoSyn,
      relics: [
        {
          id: ownedRelic.id,
          active: true,
          charges: 0,
          maxCharges: null,
          triggeredCount: 0,
        },
      ],
    };
    const vmTier1 = projectRunStateToViewModel(stateTier1, { content: CONTENT_PACK });
    expect(vmTier1.shrineOffer).not.toBeNull();

    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-shrine-advice')!;
      modal.update(vmNoSyn.shrineOffer ?? null);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(
        '建议：每件遗物皆含正反效果，先看「▼ 代价」按 [1]/[2] 择取，代价相冲按 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm baseline shrine');

      modal.update(vmTier1.shrineOffer ?? null);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(
        '建议：按 [1] 可即刻激活遗物共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm tier1 shrine');
    } finally {
      modal.destroy();
    }

    // (c) Verify live sim skip (optionIndex: -1) permanently dismisses pendingShrineOffer (matches copy's 跳过)
    const afterSkip = step(stateNoSyn, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(afterSkip.pendingShrineOffer).toBeUndefined();
    expect(afterSkip.relics).toHaveLength(0);
    expect(afterSkip.lastEvents).toEqual([{ type: 'reward_chosen', optionIndex: -1 }]);
  });
});

// =============================================================================
// 3. CSS Governance, 680p Compaction & Static Source Hygiene Guardrails
// =============================================================================

describe('W7 CSS Governance & Static Guardrails', () => {
  it('declares .nc-shrine-advice in src/ui/styles.css right after .nc-shrine-subtitle and compacts it inside 680p media query with zero redline violations', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const cleanCss = css.replace(/\/\*[\s\S]*?\*\//g, '');

    const subtitleIdx = cleanCss.indexOf('.nc-shrine-subtitle {');
    const adviceIdx = cleanCss.indexOf('.nc-shrine-advice {');
    const cardsIdx = cleanCss.indexOf('.nc-shrine-cards {');
    expect(subtitleIdx).toBeGreaterThan(-1);
    expect(adviceIdx).toBeGreaterThan(subtitleIdx);
    expect(adviceIdx).toBeLessThan(cardsIdx);

    const adviceBlockMatch = /\.nc-shrine-advice\s*\{([^}]*)\}/.exec(cleanCss);
    expect(adviceBlockMatch).not.toBeNull();
    const adviceBlock = adviceBlockMatch![1]!;
    expect(adviceBlock).toContain('font-size: var(--nc-fs-xs)');
    expect(adviceBlock).toContain('color: var(--nc-amber-bright)');
    expect(adviceBlock).not.toMatch(/blur\s*\(/i);
    expect(adviceBlock).not.toMatch(/#(?:000|fff|000000|ffffff)\b/i);

    // 680p media compaction block includes .nc-shrine-advice right alongside .nc-shrine-header
    const compactHeaderIdx = cleanCss.indexOf('.nc-shrine-header {\n    gap: 4px;');
    expect(compactHeaderIdx).toBeGreaterThan(-1);
    const compactSlice = cleanCss.slice(compactHeaderIdx, compactHeaderIdx + 450);
    expect(compactSlice).toContain('.nc-shrine-advice {');

    // Global CSS invariants remain balanced and ordered
    const openBraces = (cleanCss.match(/\{/g) ?? []).length;
    const closeBraces = (cleanCss.match(/\}/g) ?? []).length;
    expect(openBraces).toBe(closeBraces);
    expect(cleanCss.indexOf('@media (max-height: 780px)')).toBeLessThan(
      cleanCss.indexOf('@media (max-height: 660px)'),
    );
    expect(cleanCss.indexOf('@media (min-width: 1680px)')).toBeGreaterThan(
      cleanCss.indexOf('.nc-sanctuary-modal {'),
    );
  });

  it('enforces zero forbidden terms, slang, Math.random, JSON.stringify, innerHTML, blur, or pure #000/#fff in src/ui/shrineOfferModal.ts', () => {
    const src = readWorkspaceFile('src/ui/shrineOfferModal.ts');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('JSON.' + 'stringify');
    expect(src).not.toContain('inner' + 'HTML');
    expect(src).not.toMatch(/(?:backdrop-)?filter[^;\n]*blur\s*\(/i);
    expect(src).not.toMatch(/#(?:000|fff|000000|ffffff)\b/i);
    expect(src).not.toContain('★');
  });
});
