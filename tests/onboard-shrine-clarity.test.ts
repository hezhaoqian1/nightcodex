/**
 * W7: Shrine / Elite / Boss Relic Selection Modal (古坛择遗 / 精锐战利 / 镇守秘藏)
 * Situational Decision Clarity, Synergy-Activation Callout & Boundary Hardening — Strict RED -> GREEN Suite.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { createRun, step, type Direction, type RunState } from '../src/sim/index';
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
import { auditStylesCssRedlines } from './helpers/stylesCssRedlines';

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
  public disabled = false;
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public style: Record<string, string> | undefined;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public textWriteCount = 0;
  public hiddenWriteCount = 0;
  public replaceChildrenCount = 0;
  public classWriteCount = 0;
  public appendChildCount = 0;
  public attrWriteCount = 0;
  public styleWriteCount = 0;
  public titleWriteCount = 0;
  private _className = '';
  private _hidden = false;
  private _text = '';
  private _title = '';

  public get title(): string {
    return this._title;
  }

  public set title(v: string) {
    this.titleWriteCount += 1;
    this._title = String(v ?? '');
  }

  public get className(): string {
    return this._className;
  }

  public set className(v: string) {
    this.classWriteCount += 1;
    this._className = String(v ?? '');
  }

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
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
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
    } else {
      const rawStyle: Record<string, string> = {};
      this.style = new Proxy(rawStyle, {
        set: (target, prop, value) => {
          this.styleWriteCount += 1;
          target[String(prop)] = String(value);
          return true;
        },
      });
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
    this.appendChildCount += 1;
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
    this.attrWriteCount += 1;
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
    this.classWriteCount = 0;
    this.appendChildCount = 0;
    this.attrWriteCount = 0;
    this.styleWriteCount = 0;
    this.titleWriteCount = 0;
    for (const child of this.children) {
      child.resetWriteCounters();
    }
  }

  public totalSubtreeWrites(): number {
    let total =
      this.textWriteCount +
      this.hiddenWriteCount +
      this.replaceChildrenCount +
      this.classWriteCount +
      this.appendChildCount +
      this.attrWriteCount +
      this.styleWriteCount +
      this.titleWriteCount;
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

      // [703d7917 P2-1] Symbol / Object.create(null) in willActivateTier / nextTier MUST NOT throw, and tagLabel-only updates MUST invalidate signature
      expect(() =>
        modal.update(
          makeOffer({
            options: [
              makeOption(1, {
                synergyPreviews: [
                  makePreview({
                    chipLabel: '',
                    tagLabel: '初鸣',
                    willActivateTier: Symbol('bad_tier') as unknown as 1,
                    nextTier: Object.create(null) as unknown as 1,
                  }),
                ],
              }),
            ],
          }),
        ),
      ).not.toThrow();
      expect(dialog.textContent).toContain('初鸣');

      modal.update(
        makeOffer({
          options: [
            makeOption(1, {
              synergyPreviews: [
                makePreview({
                  chipLabel: '',
                  tagLabel: '次鸣',
                  willActivateTier: null,
                  nextTier: 0,
                }),
              ],
            }),
          ],
        }),
      );
      expect(dialog.textContent).toContain('次鸣');
      expect(dialog.textContent).not.toContain('初鸣');
    } finally {
      modal.destroy();
    }
  });

  it('[703d7917 P1-1] binds [1]/[2]/[3] shortcuts strictly to rendered valid slot indices when options contain null/sparse holes', () => {
    activeDom = installFakeDom();
    const picked: number[] = [];
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: (index) => picked.push(index),
      onSkip: vi.fn(),
    });
    try {
      // Case A: [null, opt1] -> only [2] (index 1) is rendered; [1] must be ignored, [2] must call onPick(1)
      modal.update(
        makeOffer({
          shrineId: 'sparse_a',
          options: [null as unknown as ShrineOfferOptionView, makeOption(2)],
        }),
      );
      const d1A = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(d1A.defaultPrevented).toBe(false);
      expect(picked).toEqual([]);
      const d2A = activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      expect(d2A.defaultPrevented).toBe(true);
      expect(picked).toEqual([1]);

      // Case B: [opt0, null, opt2] -> [1] (index 0) and [3] (index 2) rendered; [2] must be ignored, [3] must call onPick(2)
      picked.length = 0;
      modal.update(
        makeOffer({
          shrineId: 'sparse_b',
          options: [makeOption(1), null as unknown as ShrineOfferOptionView, makeOption(3)],
        }),
      );
      const d2B = activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      expect(d2B.defaultPrevented).toBe(false);
      expect(picked).toEqual([]);
      const d1B = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      expect(d1B.defaultPrevented).toBe(true);
      const d3B = activeDom.dispatchWindowKeyDown({ code: 'Digit3', key: '3' });
      expect(d3B.defaultPrevented).toBe(true);
      expect(picked).toEqual([0, 2]);
    } finally {
      modal.destroy();
    }
  });

  it('[82b90c4a P2-4] blocks prototype-inherited offer/option/preview fields via hasOwnProperty and prevents control-char / colon collisions in render signature', () => {
    // 1. Inherited options on offer prototype -> ignored cleanly
    const inheritedOptionsOffer = Object.create({
      shrineId: 'proto_only_shrine',
      source: 'boss',
      options: [makeOption(1)],
    }) as ShrineOfferView;
    expect(resolveShrineDecisionAdvice(inheritedOptionsOffer)).toBe('');

    // 2. Inherited source:'boss' on offer & inherited willActivateTier:2 on preview -> ignored in both advice and modal DOM
    const protoPreview = Object.assign(
      Object.create({
        willActivateTier: 2,
        bonusSummary: '原型共鸣加伤',
        chipLabel: '原型极鸣',
      }),
      {
        tag: 'echo',
        tagLabel: '回响共鸣',
        currentCount: 0,
        nextCount: 1,
        threshold: 2,
        currentTier: 0,
        nextTier: 0,
      },
    ) as RelicOfferSynergyPreview;

    const protoOption = Object.assign(
      Object.create({
        name: '原型遗物名',
        upside: '原型增益',
        downside: '原型代价',
        category: 'pact',
      }),
      {
        id: 'relic_own_1',
        synergyPreviews: [protoPreview],
      },
    ) as ShrineOfferOptionView;

    const protoSourceOffer = Object.assign(
      Object.create({
        source: 'boss',
        shrineId: 'proto_shrine_id',
      }),
      {
        options: [protoOption],
      },
    ) as ShrineOfferView;

    const protoAdvice = resolveShrineDecisionAdvice(protoSourceOffer);
    expect(protoAdvice).toBe(
      '建议：每件遗物皆含正反效果，先看「▼ 代价」按 [1] 择取，代价相冲按 [0] 跳过。',
    );
    expect(protoAdvice).not.toContain('镇守秘藏');
    expect(protoAdvice).not.toContain('升格极鸣');

    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const dialog = activeDom.host.findByClass('nc-shrine-modal')!;
      const titleEl = activeDom.host.findByClass('nc-shrine-title')!;
      const adviceEl = activeDom.host.findByClass('nc-shrine-advice')!;

      modal.update(inheritedOptionsOffer);
      expect(modal.isOpen()).toBe(false);

      modal.update(protoSourceOffer);
      expect(modal.isOpen()).toBe(true);
      expect(dialog.dataset.offerSource).toBe('shrine');
      expect(titleEl.textContent).toBe('古坛择遗');
      expect(adviceEl.textContent).toBe(protoAdvice);
      expect(dialog.textContent).not.toContain('原型遗物名');
      expect(dialog.textContent).not.toContain('原型共鸣加伤');
      expect(dialog.textContent).not.toContain('原型极鸣');
      const protoChip = activeDom.host.findByClass('nc-shrine-synergy-chip')!;
      expect(protoChip).not.toBeNull();
      expect(protoChip.classList.contains('nc-shrine-synergy-chip--max')).toBe(false);
      expect(protoChip.dataset.activateTier).toBeUndefined();

      // 3. Control-character (\u001f / \u001e) boundary injection between id and name must NOT collide in signature
      modal.update(
        makeOffer({
          shrineId: 'sig_ctrl_test',
          options: [makeOption(1, { id: 'a\u001fb', name: 'c' })],
        }),
      );
      expect(activeDom.host.findByClass('nc-shrine-name')!.textContent).toBe('c');

      modal.update(
        makeOffer({
          shrineId: 'sig_ctrl_test',
          options: [makeOption(1, { id: 'a', name: 'b\u001fc' })],
        }),
      );
      const updatedName = activeDom.host.findByClass('nc-shrine-name')!.textContent;
      expect(updatedName).not.toBe('c');
      expect(updatedName).not.toMatch(/[\u0000-\u001f\u007f]/);

      // 4. Colon characters inside preview free-text fields (chipLabel / bonusSummary) must NOT collide in signature
      modal.update(
        makeOffer({
          shrineId: 'sig_colon_test',
          options: [
            makeOption(1, {
              synergyPreviews: [
                makePreview({
                  willActivateTier: 1,
                  chipLabel: '回响:甲',
                  bonusSummary: '乙',
                }),
              ],
            }),
          ],
        }),
      );
      expect(activeDom.host.findByClass('nc-shrine-synergy-chip')!.textContent).toBe('回响:甲');
      expect(activeDom.host.findByClass('nc-shrine-synergy-bonus')!.textContent).toBe('▸ 乙');

      modal.update(
        makeOffer({
          shrineId: 'sig_colon_test',
          options: [
            makeOption(1, {
              synergyPreviews: [
                makePreview({
                  willActivateTier: 1,
                  chipLabel: '回响',
                  bonusSummary: '甲:乙',
                }),
              ],
            }),
          ],
        }),
      );
      expect(activeDom.host.findByClass('nc-shrine-synergy-chip')!.textContent).toBe('回响');
      expect(activeDom.host.findByClass('nc-shrine-synergy-bonus')!.textContent).toBe('▸ 甲:乙');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Real Sim + ViewModel Projection Integration & Permanent-Skip Contract
// =============================================================================

describe('W7 Real createRun + step + projectRunStateToViewModel Integration', () => {
  it('[703d7917 P2-3] steps onto a real shrineChoiceMode shrine (claimed immediately & skip permanently dismisses), and projects real Tier-1, Tier-2, elite & boss offers', () => {
    // (a) Real shrineChoiceMode: true step() onto an unclaimed shrine tile
    const shrineRun = createRun(778899, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      shrineChoiceMode: true,
      relicSynergyMode: true,
      content: CONTENT_PACK,
    });
    const targetShrine = shrineRun.dungeon.shrines.find((s) => !s.claimed)!;
    expect(targetShrine).toBeDefined();
    const dirs: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
      { dir: 'right', dx: -1, dy: 0 },
      { dir: 'left', dx: 1, dy: 0 },
      { dir: 'down', dx: 0, dy: -1 },
      { dir: 'up', dx: 0, dy: 1 },
    ];
    let stepDir: Direction = 'right';
    let adjPos = { x: targetShrine.pos.x - 1, y: targetShrine.pos.y };
    for (const cand of dirs) {
      const x = targetShrine.pos.x + cand.dx;
      const y = targetShrine.pos.y + cand.dy;
      if (
        x >= 0 &&
        x < shrineRun.dungeon.width &&
        y >= 0 &&
        y < shrineRun.dungeon.height &&
        shrineRun.dungeon.tiles[y * shrineRun.dungeon.width + x] !== 'wall'
      ) {
        adjPos = { x, y };
        stepDir = cand.dir;
        break;
      }
    }
    const positionedRun: RunState = {
      ...shrineRun,
      dungeon: {
        ...shrineRun.dungeon,
        playerPos: adjPos,
        encounters: shrineRun.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const offeredState = step(positionedRun, { type: 'move', dir: stepDir }, CONTENT_PACK);
    expect(offeredState.pendingShrineOffer).toBeDefined();
    expect(
      offeredState.dungeon.shrines.find((s) => s.id === targetShrine.id)?.claimed,
      'stepping onto a shrine must immediately mark shrine.claimed === true',
    ).toBe(true);

    const vmRealShrine = projectRunStateToViewModel(offeredState, { content: CONTENT_PACK });
    expect(vmRealShrine.shrineOffer).not.toBeNull();

    // Skipping via choose_reward(-1) permanently dismisses the offer, and stepping off & back onto the claimed shrine does NOT reopen it
    const afterSkip = step(offeredState, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(afterSkip.pendingShrineOffer).toBeUndefined();
    expect(afterSkip.relics).toHaveLength(0);
    expect(afterSkip.lastEvents).toEqual([{ type: 'reward_chosen', optionIndex: -1 }]);
    const oppositeDir: Record<Direction, Direction> = {
      left: 'right',
      right: 'left',
      up: 'down',
      down: 'up',
    };
    const steppedAway = step(afterSkip, { type: 'move', dir: oppositeDir[stepDir] }, CONTENT_PACK);
    const reenteredShrine = step(steppedAway, { type: 'move', dir: stepDir }, CONTENT_PACK);
    expect(
      reenteredShrine.pendingShrineOffer,
      're-stepping onto a skipped/claimed shrine MUST NOT reopen pendingShrineOffer',
    ).toBeUndefined();

    // (b) Real CONTENT_PACK Tier-1 (1->2) & Tier-2 (2->3) synergy projection + elite/boss sources
    const pairTag = 'corrode' as const;
    const sameTagRelics = CONTENT_PACK.relics.filter((r) => r.synergyTags?.includes(pairTag));
    expect(sameTagRelics.length).toBeGreaterThanOrEqual(3);
    const activatingRelic = sameTagRelics[2]!;
    const otherRelic = CONTENT_PACK.relics.find(
      (r) => !sameTagRelics.includes(r) && !r.synergyTags?.includes(pairTag),
    )!;

    const baseTier1Owned = sameTagRelics.slice(0, 1).map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const baseTier2Owned = sameTagRelics.slice(0, 2).map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));

    const stateTier1: RunState = {
      ...offeredState,
      relics: baseTier1Owned,
      pendingShrineOffer: {
        shrineId: 'shrine_real_t1',
        relicIds: [activatingRelic.id, otherRelic.id],
      },
    };
    const stateTier2: RunState = {
      ...stateTier1,
      relics: baseTier2Owned,
    };
    const stateBossOffer: RunState = {
      ...shrineRun,
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'boss_enc_real',
        source: 'boss',
        relicIds: [activatingRelic.id, otherRelic.id],
      },
    };
    const stateEliteOffer: RunState = {
      ...shrineRun,
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'elite_enc_real',
        source: 'elite',
        relicIds: [activatingRelic.id, otherRelic.id],
      },
    };

    const vmTier1 = projectRunStateToViewModel(stateTier1, { content: CONTENT_PACK });
    const vmTier2 = projectRunStateToViewModel(stateTier2, { content: CONTENT_PACK });
    const vmBoss = projectRunStateToViewModel(stateBossOffer, { content: CONTENT_PACK });
    const vmElite = projectRunStateToViewModel(stateEliteOffer, { content: CONTENT_PACK });

    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-shrine-advice')!;
      modal.update(vmRealShrine.shrineOffer ?? null);
      expect(adviceEl.hidden).toBe(false);
      assertCleanAdviceCopy(adviceEl.textContent, 'real stepped shrine');

      modal.update(vmTier1.shrineOffer ?? null);
      expect(adviceEl.textContent).toBe(
        '建议：按 [1] 可即刻激活遗物共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm tier1 shrine');

      modal.update(vmTier2.shrineOffer ?? null);
      expect(adviceEl.textContent).toBe(
        '建议：按 [1] 可即刻升格极鸣共鸣，增幅显著；先核对「▼ 代价」，不合用可 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm tier2 shrine');

      modal.update(vmBoss.shrineOffer ?? null);
      expect(adviceEl.textContent).toBe(
        '建议：镇守秘藏收益高，先看「▼ 代价」按 [1]/[2] 择契合者，代价相冲按 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm boss reward');

      modal.update(vmElite.shrineOffer ?? null);
      expect(adviceEl.textContent).toBe(
        '建议：精锐战利择一留用，先看「▼ 代价」按 [1]/[2] 补强战力，代价相冲按 [0] 跳过。',
      );
      assertCleanAdviceCopy(adviceEl.textContent, 'real vm elite reward');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. CSS Governance, 680p Compaction & Static Source Hygiene Guardrails
// =============================================================================

describe('W7 CSS Governance & Static Guardrails', () => {
  it('[703d7917 P2-2] declares .nc-shrine-advice in styles.css, compacts it in both 780p & trailing 680p/1120px media queries, meets WCAG AA contrast, and passes auditStylesCssRedlines', () => {
    const css = readWorkspaceFile('src/ui/styles.css');
    const audit = auditStylesCssRedlines(css);
    expect(audit.violations, 'styles.css redline audit violations').toEqual([]);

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

    // Resolve --nc-fs-xs >= 12px & WCAG AA contrast (>= 4.5:1) for --nc-amber-bright on blended advice surface
    const fsXsMatch = /--nc-fs-xs\s*:\s*(\d+(?:\.\d+)?)px/.exec(cleanCss);
    expect(fsXsMatch).not.toBeNull();
    expect(Number.parseFloat(fsXsMatch![1]!)).toBeGreaterThanOrEqual(12);
    const amberMatch = /--nc-amber-bright\s*:\s*#([0-9a-fA-F]{6})/.exec(cleanCss);
    const panelMatch = /--nc-bg-panel\s*:\s*#([0-9a-fA-F]{6})/.exec(cleanCss);
    expect(amberMatch).not.toBeNull();
    expect(panelMatch).not.toBeNull();
    const parseHex = (h: string): readonly [number, number, number] => [
      Number.parseInt(h.slice(0, 2), 16),
      Number.parseInt(h.slice(2, 4), 16),
      Number.parseInt(h.slice(4, 6), 16),
    ];
    const lin = (c: number): number => {
      const s = c / 255;
      return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    const lum = ([r, g, b]: readonly [number, number, number]): number =>
      0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
    const fg = parseHex(amberMatch![1]!);
    const baseBg = parseHex(panelMatch![1]!);
    // Blend rgba(212, 168, 83, 0.08) over panel background
    const bg: readonly [number, number, number] = [
      Math.round(212 * 0.08 + baseBg[0] * 0.92),
      Math.round(168 * 0.08 + baseBg[1] * 0.92),
      Math.round(83 * 0.08 + baseBg[2] * 0.92),
    ];
    const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
    expect(ratio).toBeGreaterThanOrEqual(4.5);

    // Verify trailing @media (max-width: 1120px), (max-height: 680px) block explicitly compacts .nc-shrine-advice
    const trailing680Idx = cleanCss.lastIndexOf('@media (max-width: 1120px), (max-height: 680px)');
    expect(trailing680Idx).toBeGreaterThan(-1);
    const nextMediaIdx = cleanCss.indexOf('@media ', trailing680Idx + 10);
    const trailing680Slice =
      nextMediaIdx > trailing680Idx
        ? cleanCss.slice(trailing680Idx, nextMediaIdx)
        : cleanCss.slice(trailing680Idx);
    expect(trailing680Slice).toContain('.nc-shrine-advice {');

    // Cascade order invariants
    expect(cleanCss.indexOf('@media (max-height: 780px)')).toBeLessThan(
      cleanCss.indexOf('@media (max-height: 660px)'),
    );
    expect(cleanCss.indexOf('@media (min-width: 1680px)')).toBeGreaterThan(
      cleanCss.indexOf('.nc-shrine-modal {'),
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

// =============================================================================
// 4. W22: Hover Tooltips, ARIA Labels & Full Minimal-Mock-DOM Hardening
// =============================================================================

function assertCleanShrineTooltip(text: string, label: string): void {
  expect(text.length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} falsely implies offer stays open after skip`).not.toMatch(FALSE_DEFER_RE);
  expect(text, `${label} contains Western star`).not.toContain('★');
  expect(text, `${label} contains control chars`).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
}

describe('W22: Shrine Offer Modal Hover Tooltips, ARIA Labels & Minimal-Mock-DOM Hardening', () => {
  it('sets card.title === card aria-label preserving exact ARIA summary and sets truthful mount-once skipBtn title & aria-label', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;
      expect(skipBtn).not.toBeNull();

      // Mount-once skipBtn title & aria-label present immediately (before first update)
      expect(skipBtn.title.length).toBeGreaterThan(15);
      expect(skipBtn.getAttribute('aria-label')).toBe(skipBtn.title);
      expect(skipBtn.title).toContain('[0]');
      expect(skipBtn.title).toContain('[S]');
      expect(skipBtn.title).toContain('[Esc]');
      expect(skipBtn.title).toContain('跳过');
      expect(skipBtn.title).toContain('关闭');
      expect(skipBtn.title).toContain('不取用');
      expect(skipBtn.title).toContain('不可重选');
      assertCleanShrineTooltip(skipBtn.title, 'skipBtn.title');

      const initialSkipTitle = skipBtn.title;

      // Render 3 cards: plain, activating Tier-1 synergy, and 0->1 teaser synergy
      const offer = makeOffer({
        shrineId: 'w22_cards_tooltips',
        source: 'shrine',
        options: [
          makeOption(1, {
            name: '古铃\u0007',
            category: 'combat',
            upside: '首回合护盾 +4\n',
            downside: '速度 -1\t',
            synergyPreviews: [],
          }),
          makeOption(2, {
            name: '蚀苔印',
            category: 'dungeon',
            upside: '过层回血 +10%',
            downside: '敌意增长 +1',
            synergyPreviews: [
              makePreview({
                tag: 'corrode',
                tagLabel: '蚀刻共鸣',
                currentCount: 1,
                nextCount: 2,
                threshold: 2,
                willActivateTier: 1,
                nextTier: 1,
                chipLabel: '蚀刻共鸣 1→2 · 激活共鸣',
                bonusSummary: '蚀甲回合 +1',
              }),
            ],
          }),
          makeOption(3, {
            name: '续灯符',
            category: 'pact',
            upside: '结契率 +8%',
            downside: '前排减伤 -5%',
            synergyPreviews: [
              makePreview({
                tag: 'sustain',
                tagLabel: '续灯共鸣',
                currentCount: 0,
                nextCount: 1,
                threshold: 2,
                willActivateTier: null,
                nextTier: 0,
                chipLabel: '续灯共鸣 0→1（差1共鸣）',
                bonusSummary: '',
                teaserBonusSummary: '过层休整 +8%',
              }),
            ],
          }),
        ],
      });

      modal.update(offer);
      const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
      expect(cardsRow.children).toHaveLength(3);

      const card0 = cardsRow.children[0]!;
      const card1 = cardsRow.children[1]!;
      const card2 = cardsRow.children[2]!;

      // Exact ARIA summary preserved and mirrored to card.title
      expect(card0.title).toBe(card0.getAttribute('aria-label'));
      expect(card0.title).toBe('[1] 古铃 ，战斗遗物，增益：首回合护盾 +4 ，代价：速度 -1 ');
      assertCleanShrineTooltip(card0.title, 'card0.title');

      expect(card1.title).toBe(card1.getAttribute('aria-label'));
      expect(card1.title).toBe(
        '[2] 蚀苔印，行夜遗物，增益：过层回血 +10%，代价：敌意增长 +1，共鸣效果：蚀刻共鸣 1→2 · 激活共鸣（蚀甲回合 +1）',
      );
      assertCleanShrineTooltip(card1.title, 'card1.title');

      expect(card2.title).toBe(card2.getAttribute('aria-label'));
      expect(card2.title).toBe(
        '[3] 续灯符，结契遗物，增益：结契率 +8%，代价：前排减伤 -5%，共鸣预告：续灯共鸣 0→1（差1共鸣）（2件：过层休整 +8%）',
      );
      assertCleanShrineTooltip(card2.title, 'card2.title');

      // skipBtn stays mount-once across elite & boss offers without rewriting
      modal.update(makeOffer({ shrineId: 'w22_boss', source: 'boss' }));
      expect(skipBtn.title).toBe(initialSkipTitle);
      expect(skipBtn.getAttribute('aria-label')).toBe(initialSkipTitle);
    } finally {
      modal.destroy();
    }
  });

  it('keeps steady-frame identical update() and repeated update(null) at strictly 0 DOM writes (including title and setAttribute)', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    try {
      const offer = makeOffer({
        shrineId: 'w22_steady',
        options: [
          makeOption(1, {
            synergyPreviews: [
              makePreview({
                willActivateTier: 1,
                currentCount: 1,
                nextCount: 2,
                chipLabel: '回响共鸣 1→2 · 激活共鸣',
                bonusSummary: '充能 +1',
              }),
            ],
          }),
          makeOption(2),
        ],
      });
      modal.update(offer);

      const backdrop = activeDom.host.findByClass('nc-shrine-backdrop')!;
      const dialog = activeDom.host.findByClass('nc-shrine-modal')!;
      const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
      const skipBtn = activeDom.host.findByClass('nc-shrine-skip-btn')!;
      const card0 = cardsRow.children[0]!;
      const card1 = cardsRow.children[1]!;

      expect(card0.title.length).toBeGreaterThan(0);
      expect(card1.title.length).toBeGreaterThan(0);
      expect(skipBtn.title.length).toBeGreaterThan(0);

      const spyDialogAttr = vi.spyOn(dialog, 'setAttribute');
      const spySkipAttr = vi.spyOn(skipBtn, 'setAttribute');
      const spyCard0Attr = vi.spyOn(card0, 'setAttribute');

      backdrop.resetWriteCounters();
      modal.update({
        ...offer,
        options: offer.options.map((o) => ({
          ...o,
          synergyPreviews: [...(o.synergyPreviews ?? [])],
        })),
      });
      modal.update({
        ...offer,
        options: offer.options.map((o) => ({
          ...o,
          synergyPreviews: [...(o.synergyPreviews ?? [])],
        })),
      });
      expect(backdrop.totalSubtreeWrites()).toBe(0);
      expect(spyDialogAttr).not.toHaveBeenCalled();
      expect(spySkipAttr).not.toHaveBeenCalled();
      expect(spyCard0Attr).not.toHaveBeenCalled();

      modal.update(null);
      backdrop.resetWriteCounters();
      modal.update(null);
      modal.update(null);
      expect(backdrop.totalSubtreeWrites()).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('survives full-tree bare minimal mock DOM (no setAttribute/removeAttribute/classList/replaceChildren/remove/style/blur & undefined global DOM constructors) across mount -> update -> update(null) -> destroy with host.children.length === 0', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'Node',
      'Element',
      'HTMLElement',
      'HTMLButtonElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareListener {
      readonly type: string;
      readonly listener: () => void;
    }

    interface BareEl {
      readonly tagName: string;
      id: string;
      type: string;
      title: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      parentNode: BareEl | null;
      readonly children: BareEl[];
      readonly listeners: BareListener[];
      appendChild(child: BareEl): BareEl;
      removeChild(child: BareEl): BareEl;
      addEventListener(type: string, listener: () => void): void;
      removeEventListener(type: string, listener: () => void): void;
      click(): void;
      findByClass(cls: string): BareEl | null;
    }

    const createBareEl = (tag: string): BareEl => {
      const el: BareEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        title: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        parentNode: null,
        children: [],
        listeners: [],
        appendChild(child: BareEl): BareEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareEl): BareEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener(type: string, listener: () => void): void {
          el.listeners.push({ type, listener });
        },
        removeEventListener(type: string, listener: () => void): void {
          const idx = el.listeners.findIndex((e) => e.type === type && e.listener === listener);
          if (idx >= 0) el.listeners.splice(idx, 1);
        },
        click(): void {
          for (const entry of [...el.listeners]) {
            if (entry.type === 'click') entry.listener();
          }
        },
        findByClass(cls: string): BareEl | null {
          if (el.className.split(/\s+/).includes(cls)) return el;
          for (const c of el.children) {
            const found = c.findByClass(cls);
            if (found) return found;
          }
          return null;
        },
      };
      return el;
    };

    try {
      const host = createBareEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: null,
          createElement: (tag: string) => createBareEl(tag),
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const) {
        Object.defineProperty(globalThis, k, {
          value: undefined,
          configurable: true,
          writable: true,
        });
      }

      const picked: number[] = [];
      let skipped = 0;
      const modal = mountShrineOfferModal(host as unknown as HTMLElement, {
        onPick: (index) => picked.push(index),
        onSkip: () => {
          skipped += 1;
        },
      });

      const dialog = host.findByClass('nc-shrine-modal')!;
      const cardsRow = host.findByClass('nc-shrine-cards')!;
      const skipBtn = host.findByClass('nc-shrine-skip-btn')!;
      expect(dialog).not.toBeNull();
      expect(cardsRow).not.toBeNull();
      expect(skipBtn.title).toContain('跳过');

      // Frame 1: 3-card offer (non-compact)
      expect(() => modal.update(makeOffer({ shrineId: 'bare_3cards' }))).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(cardsRow.children.length).toBe(3);
      expect(dialog.className.split(/\s+/)).not.toContain('nc-shrine-modal--compact');
      expect(cardsRow.children[0]!.title).toContain('[1]');

      // Clicking card & skipBtn without .blur() must not throw
      expect(() => cardsRow.children[1]!.click()).not.toThrow();
      expect(() => skipBtn.click()).not.toThrow();
      expect(picked).toEqual([1]);
      expect(skipped).toBe(1);

      // Frame 2: 2-card offer with activating synergy (triggers compact className fallback + child draining)
      expect(() =>
        modal.update(
          makeOffer({
            shrineId: 'bare_2cards',
            source: 'elite',
            options: [
              makeOption(1, {
                synergyPreviews: [
                  makePreview({
                    willActivateTier: 1,
                    currentCount: 1,
                    nextCount: 2,
                    bonusSummary: '回响增幅',
                  }),
                ],
              }),
              makeOption(2),
            ],
          }),
        ),
      ).not.toThrow();
      expect(cardsRow.children.length).toBe(2);
      expect(dialog.className.split(/\s+/)).toContain('nc-shrine-modal--compact');
      expect(cardsRow.children[0]!.title).toContain('共鸣效果');

      // update(null) closes, drains cardsRow, clears compact class
      expect(() => modal.update(null)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(cardsRow.children.length).toBe(0);
      expect(dialog.className.split(/\s+/)).not.toContain('nc-shrine-modal--compact');

      // Re-open then destroy removes backdrop from host cleanly
      expect(() => modal.update(makeOffer({ shrineId: 'bare_reopen' }))).not.toThrow();
      expect(cardsRow.children.length).toBe(3);
      expect(() => modal.destroy()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(cardsRow.children.length).toBe(0);
      expect(host.children.length).toBe(0);
    } finally {
      for (const key of GLOBAL_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  });

  it('static guardrails: forbids .title.length and bare .blur(), and centralizes .setAttribute/.replaceChildren/.remove()/.classList', () => {
    const src = readWorkspaceFile('src/ui/shrineOfferModal.ts');
    expect(src).not.toContain('.title.length');
    expect(src.match(/\.setAttribute\(/g) ?? []).toHaveLength(1);
    expect(src.match(/\.removeAttribute\(/g) ?? []).toHaveLength(0);
    expect(src.match(/\.replaceChildren\(/g) ?? []).toHaveLength(1);
    expect(src.match(/\.remove\(\)/g) ?? []).toHaveLength(1);
    expect(src.match(/\.classList\b/g) ?? []).toHaveLength(1);
    expect(src).not.toMatch(/\.blur\(\)/);
    expect(findForbiddenTerm(src)).toBeNull();
  });
});
