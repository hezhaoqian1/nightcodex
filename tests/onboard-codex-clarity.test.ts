/**
 * W8 Strict RED -> GREEN Verification Suite:
 * [C] Codex (兽谱) first-night hunt clarity & full boundary / prototype / bounded-scan hardening.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { ELEMENT_LABELS, type ElementId } from '../src/render/palette';
import {
  WUXING_ADVANTAGE_BP,
  WUXING_DISADVANTAGE_BP,
  resolveWuXingRelation,
} from '../src/sim/battle/wuxing';
import { createRun } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { CodexEntryView, CodexView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_HP_PACT_CLAIMS = ['压低血量', '压低敌兽血量', '血量压低'] as const;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbreviation`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains Western star ★`).not.toContain('★');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked Symbol(`).not.toContain('Symbol(');
  expect(text, `${label} leaked control chars`).not.toMatch(/[\u0000-\u001f\u007f]/);
  for (const phrase of FALSE_HP_PACT_CLAIMS) {
    expect(text, `${label} contains false HP pact claim "${phrase}"`).not.toContain(phrase);
  }
}

// =============================================================================
// Instrumented Headless DOM + Canvas2D + localStorage Harness
// =============================================================================

interface MutationCounters {
  domWrites: number;
  titleWrites: number;
  canvasDraws: number;
}

function createTrackedCanvasCtx(counters: MutationCounters): CanvasRenderingContext2D {
  const noop = (): void => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        if (prop === 'getTransform') {
          return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        }
        if (
          prop === 'clearRect' ||
          prop === 'fillRect' ||
          prop === 'strokeRect' ||
          prop === 'fill' ||
          prop === 'stroke' ||
          prop === 'fillText' ||
          prop === 'strokeText'
        ) {
          return () => {
            counters.canvasDraws += 1;
          };
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public titleWriteCount = 0;
  private _title: string | undefined;
  private _className = '';
  private _text = '';
  private readonly counters: MutationCounters;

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
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string, counters: MutationCounters, undefinedInitialTitle = false) {
    this.tagName = tagName.toUpperCase();
    this.counters = counters;
    this._title = undefinedInitialTitle ? undefined : '';
  }

  public get title(): string {
    return this._title as string;
  }

  public set title(value: string) {
    this._title = value;
    this.titleWriteCount += 1;
    this.counters.titleWrites += 1;
    this.counters.domWrites += 1;
  }

  public get className(): string {
    return this._className;
  }

  public set className(value: string) {
    this._className = value;
    this.counters.domWrites += 1;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    this.counters.domWrites += 1;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    this.counters.domWrites += 1;
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
      this.counters.domWrites += 1;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    this.counters.domWrites += 1;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    this.counters.domWrites += 1;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    this.counters.domWrites += 1;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(partial: { readonly type: string; readonly target?: FakeElement }): void {
    const ev = {
      type: partial.type,
      target: partial.target ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === partial.type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public scrollIntoView(): void {}

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === 'button[data-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.speciesId !== undefined;
    }
    if (sel === 'button[data-filter-kind]') {
      return this.tagName === 'BUTTON' && this.dataset.filterKind !== undefined;
    }
    if (sel === 'button[data-skip-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.skipSpeciesId !== undefined;
    }
    if (sel === 'button[data-reset-filters]') {
      return this.tagName === 'BUTTON' && this.dataset.resetFilters !== undefined;
    }
    if (sel === 'button[data-toggle-undiscovered]') {
      return this.tagName === 'BUTTON' && this.dataset.toggleUndiscovered !== undefined;
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public getBoundingClientRect(): {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { top: 0, left: 0, right: 120, bottom: 40, width: 120, height: 40 };
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createTrackedCanvasCtx(this.counters);
    }
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly counters: MutationCounters;
  readonly storage: Map<string, string>;
  readonly resetCounters: () => void;
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(
  initialStorage?: Readonly<Record<string, string>>,
  options?: { readonly undefinedInitialTitle?: boolean },
): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const undefinedInitialTitle = options?.undefinedInitialTitle === true;
  const counters: MutationCounters = { domWrites: 0, titleWrites: 0, canvasDraws: 0 };
  const host = new FakeElement('div', counters, undefinedInitialTitle);
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const storage = new Map<string, string>(Object.entries(initialStorage ?? {}));

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag, counters, undefinedInitialTitle);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  activeDoc = doc;

  const localStorageMock = {
    getItem(key: string): string | null {
      return storage.has(key) ? (storage.get(key) ?? null) : null;
    },
    setItem(key: string, value: string): void {
      storage.set(key, String(value));
    },
    removeItem(key: string): void {
      storage.delete(key);
    },
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: localStorageMock,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    counters,
    storage,
    resetCounters() {
      counters.domWrites = 0;
      counters.titleWrites = 0;
      counters.canvasDraws = 0;
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

function makeSampleEntry(overrides: Partial<CodexEntryView> = {}): CodexEntryView {
  return {
    speciesId: 'w8_sample_beast',
    name: '雾羽兽',
    clan: 'echo',
    element: 'metal',
    discovered: false,
    boundCount: 0,
    rarity: 'common',
    lore: '游弋于夜墟走廊的回声异兽。',
    signatureAffixes: [],
    bondHint: null,
    minFloor: 1,
    floors: [1, 2],
    habitatLabel: '第 1–2 层',
    baseStats: { maxHp: 60, atk: 12, def: 8, spd: 11 },
    skills: [
      {
        id: 'probe_weakness',
        name: '探隙',
        trigger: 'active',
        costTag: '蓄力 1',
        rowTarget: 'front',
        description: '对目标施加 2 层虚弱并造成伤害。',
      },
    ],
    playstyleTip: '先手挂弱后结契。',
    weaknessNote: '惧火行。',
    ...overrides,
  };
}

function makeSampleCodex(overrides: Partial<CodexView> = {}): CodexView {
  return {
    totalSpecies: 48,
    discoveredCount: 1,
    boundSpeciesCount: 0,
    completionPct: 0,
    globalBonusSummary: '兽谱共鸣：结契更多兽种可永久提升下局开局气血/攻/防',
    nextTarget: null,
    entries: [makeSampleEntry()],
    ...overrides,
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Part A: First-Night Hunt Clarity
// =============================================================================

describe('W8 Part A: Codex first-night hunt clarity', () => {
  it('upgrades undiscovered guidance both without and with bondHint (and fallback habitat) with concrete weakness +8% / [P] / permanent resonance copy', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const noHintEntry = makeSampleEntry({
        speciesId: 'w8_undisc_no_hint',
        discovered: false,
        boundCount: 0,
        habitatLabel: '第 1–2 层',
        bondHint: null,
      });
      const withHintEntry = makeSampleEntry({
        speciesId: 'w8_undisc_with_hint',
        discovered: false,
        boundCount: 0,
        rarity: 'rare',
        habitatLabel: '第 3 层·镇守',
        bondHint: '需先击破护盾\u001f',
      });
      const noHabitatEntry = makeSampleEntry({
        speciesId: 'w8_undisc_no_habitat',
        discovered: false,
        boundCount: 0,
        habitatLabel: '   ',
        bondHint: null,
      });

      modal.open(
        makeSampleCodex({
          entries: [noHintEntry, withHintEntry, noHabitatEntry],
        }),
      );

      // 1. Undiscovered without bondHint
      const noHintText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(noHintText).toBe(
        '建议深入第 1–2 层探查，遭遇后可切挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久入谱并提升下局全局共鸣。',
      );
      expect(activeDom.host.findByClass('nc-bond-hint-box')).toBeNull();
      assertCleanPlayerCopy(noHintText, 'undiscovered without bondHint');

      // 2. Undiscovered with bondHint (control chars sanitized)
      const hintCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'w8_undisc_with_hint',
      )[0]!;
      hintCard.click();
      const withHintText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(withHintText).toBe(
        '建议深入第 3 层·镇守探查，遭遇后需先满足「需先击破护盾」，再叠高「虚弱」（每层 +8%）按 [P] 结契即可永久入谱并提升下局全局共鸣。',
      );
      expect(activeDom.host.findByClass('nc-bond-hint-text')?.textContent).toBe('需先击破护盾');
      assertCleanPlayerCopy(withHintText, 'undiscovered with bondHint');

      // 3. Undiscovered without habitatLabel -> falls back to 深层夜墟
      const fallbackCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'w8_undisc_no_habitat',
      )[0]!;
      fallbackCard.click();
      const fallbackText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(fallbackText).toBe(
        '建议深入深层夜墟探查，遭遇后可切挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 结契即可永久入谱并提升下局全局共鸣。',
      );
      assertCleanPlayerCopy(fallbackText, 'undiscovered fallback habitat');
    } finally {
      modal.destroy();
    }
  });

  it('upgrades seen-but-unbound guidance (with/without bondHint) and guide bar fallback summary with permanent resonance & weakness stacking clarity', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const seenNoHint = makeSampleEntry({
        speciesId: 'w8_seen_no_hint',
        name: '青苔蚀兽',
        discovered: true,
        boundCount: 0,
        habitatLabel: '第 1 层',
        minFloor: 1,
        bondHint: null,
      });
      const seenWithHint = makeSampleEntry({
        speciesId: 'w8_seen_with_hint',
        name: '幽钟首领',
        discovered: true,
        boundCount: 0,
        rarity: 'boss',
        habitatLabel: '第 2 层·镇守',
        minFloor: 2,
        bondHint: '击破护盾且保持己方满编',
      });

      modal.open(
        makeSampleCodex({
          nextTarget: null,
          entries: [seenNoHint, seenWithHint],
        }),
      );

      // Guide bar seen fallback keeps `第 X 层可遇「...」` prefix and upgrades action cue
      const guideText = activeDom.host.findByClass('nc-codex-guide-text')?.textContent ?? '';
      expect(guideText).toBe(
        '◎ 下一只待契：第 1 层可遇「青苔蚀兽」（曾遭遇未结契，叠虚弱后按 [P] 结契入谱）',
      );
      assertCleanPlayerCopy(guideText, 'seen fallback guide text');

      // Seen detail without bondHint
      const seenNoHintText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(seenNoHintText).toBe(
        '已交锋记录档案（出没于第 1 层）；战斗中切出挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 尝试结契即可永久入谱并提升下局全局共鸣。',
      );
      assertCleanPlayerCopy(seenNoHintText, 'seen without bondHint');

      // Seen detail with bondHint
      const bossCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'w8_seen_with_hint',
      )[0]!;
      bossCard.click();
      const seenWithHintText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(seenWithHintText).toBe(
        '已交锋记录档案（出没于第 2 层·镇守）；需先满足「击破护盾且保持己方满编」，战斗中切出挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%），再按 [P] 尝试结契即可永久入谱并提升下局全局共鸣。',
      );
      assertCleanPlayerCopy(seenWithHintText, 'seen with bondHint');
    } finally {
      modal.destroy();
    }
  });

  it('safely falls back when globalBonusSummary is missing, blank, control-char-only, non-string, or Symbol without throwing', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const badSummaries: readonly unknown[] = [
        undefined,
        null,
        '',
        '   ',
        '\u001f\u001e\n\t',
        42,
        Symbol('global_bonus'),
      ];

      modal.open(
        makeSampleCodex({
          boundSpeciesCount: 3,
          totalSpecies: 48,
          globalBonusSummary: badSummaries[0] as string,
        }),
      );

      const bonusEl = activeDom.host.findByClass('nc-codex-bonus')!;
      const expectedFallback = '已结契 3/48 种 · 每种结契永久提升下局共鸣';

      for (const bad of badSummaries) {
        expect(() =>
          modal.update(
            makeSampleCodex({
              boundSpeciesCount: 3,
              totalSpecies: 48,
              globalBonusSummary: bad as string,
            }),
          ),
        ).not.toThrow();
        expect(bonusEl.textContent).toBe(expectedFallback);
        expect(bonusEl.title).toBe(expectedFallback);
        assertCleanPlayerCopy(bonusEl.textContent, 'globalBonusSummary fallback');
      }

      // Recover cleanly when a real summary arrives
      modal.update(
        makeSampleCodex({
          boundSpeciesCount: 3,
          totalSpecies: 48,
          globalBonusSummary: '已收录 3/48 · 开局全属性 +3%',
        }),
      );
      expect(bonusEl.textContent).toBe('已收录 3/48 · 开局全属性 +3%');
      expect(bonusEl.title).toBe('已收录 3/48 · 开局全属性 +3%');
    } finally {
      modal.destroy();
    }
  });

  it('integrates cleanly with live createRun + projectRunStateToViewModel across real undiscovered and bound species', () => {
    activeDom = installFakeDom();
    const run = createRun(20261210, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });

    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(vm.codex);

      const undiscoveredNoHint = vm.codex.entries.find(
        (e) => !e.discovered && e.boundCount === 0 && !e.bondHint,
      );
      const undiscoveredWithHint = vm.codex.entries.find(
        (e) => !e.discovered && e.boundCount === 0 && Boolean(e.bondHint),
      );
      expect(undiscoveredNoHint).toBeDefined();
      expect(undiscoveredWithHint).toBeDefined();

      const cardNoHint = activeDom.host.findAll(
        (el) => el.dataset.speciesId === undiscoveredNoHint!.speciesId,
      )[0]!;
      cardNoHint.click();
      const textNoHint = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(textNoHint).toContain('虚弱');
      expect(textNoHint).toContain('+8%');
      expect(textNoHint).toContain('[P]');
      expect(textNoHint).toContain('永久入谱并提升下局全局共鸣');
      assertCleanPlayerCopy(textNoHint, 'live undiscovered without bondHint');

      const cardWithHint = activeDom.host.findAll(
        (el) => el.dataset.speciesId === undiscoveredWithHint!.speciesId,
      )[0]!;
      cardWithHint.click();
      const textWithHint = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(textWithHint).toContain(undiscoveredWithHint!.bondHint!.trim());
      expect(textWithHint).toContain('虚弱');
      expect(textWithHint).toContain('+8%');
      expect(textWithHint).toContain('[P]');
      expect(textWithHint).toContain('永久入谱并提升下局全局共鸣');
      assertCleanPlayerCopy(textWithHint, 'live undiscovered with bondHint');

      // [W8-P2-2] Real bound starter species renders compact .nc-codex-acq-box--bound strip
      const boundStarter = vm.codex.entries.find(
        (e) =>
          (e.speciesId === 'echo_eave' ||
            e.speciesId === 'corrode_moss' ||
            e.speciesId === 'ember_candle') &&
          e.boundCount > 0,
      );
      expect(boundStarter).toBeDefined();
      const boundCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === boundStarter!.speciesId,
      )[0]!;
      expect(boundCard).toBeDefined();
      boundCard.click();
      const boundStrip = activeDom.host.findByClass('nc-codex-acq-box--bound');
      expect(boundStrip).not.toBeNull();
      expect(boundStrip!.classList.contains('nc-codex-acq-box--compact')).toBe(true);
      expect(boundStrip!.textContent).toContain('✓ 已入谱');
      expect(boundStrip!.textContent).toContain(`×${boundStarter!.boundCount}`);
      expect(boundStrip!.textContent).toContain('生效下局共鸣');
      assertCleanPlayerCopy(boundStrip!.textContent, 'live bound starter compact strip');

      assertCleanPlayerCopy(activeDom.host.textContent, 'live full Codex modal');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Part B: Bounded Scans, Sparse DoS, Prototype Isolation, Symbol Safety,
//         Signature Non-Collision, Value Clamping & Zero-DOM-Write Idempotence
// =============================================================================

describe('W8 Part B: Codex boundary, prototype, sparse-DoS & signature hardening', () => {
  it('stays fast and immune to sparse 1e7 arrays and Array.prototype[0] pollution across entries, skills, affixes, floors, and persisted skip list', () => {
    const hugeSkipped = Array.from({ length: 600 }, (_, i) => `skip_sp_${i}`);
    activeDom = installFakeDom({
      'nightcodex.codex_skip.v1': JSON.stringify(hugeSkipped),
    });

    const protoPoisonEntry = makeSampleEntry({
      speciesId: 'proto_array_0_poison',
      name: '原型毒兽',
      discovered: true,
    });
    const protoPoisonSkill = {
      id: 'probe_weakness',
      name: '原型毒技',
      trigger: 'active',
      description: '施加虚弱',
    };
    const protoPoisonAffix = {
      id: 'proto_affix_0',
      name: '原型毒词条',
      summary: '不应渲染',
      polarity: 'cursed',
    };

    const sparseSkills = new Array(1e7);
    sparseSkills[1] = {
      id: 'safe_skill',
      name: '清鸣击',
      trigger: 'active',
      costTag: '蓄力 1',
      description: '施加 1 层虚弱。',
    };
    const sparseAffixes = new Array(1e7);
    sparseAffixes[1] = {
      id: 'safe_affix',
      name: '澄镜',
      summary: '稳定增幅',
      polarity: 'positive',
    };
    const sparseFloors = new Array(1e7);
    sparseFloors[1] = 2;

    const realEntry = makeSampleEntry({
      speciesId: 'w8_sparse_real',
      name: '实存夜兽',
      discovered: true,
      boundCount: 0,
      habitatLabel: '第 2 层',
      minFloor: 2,
      floors: sparseFloors as unknown as readonly number[],
      skills: sparseSkills as unknown as CodexEntryView['skills'],
      signatureAffixes: sparseAffixes as unknown as CodexEntryView['signatureAffixes'],
    });

    const sparseEntries = new Array(1e7);
    sparseEntries[2] = realEntry;
    // Entry beyond MAX_CODEX_ENTRIES (256) must be skipped by bounded scan
    sparseEntries[300] = makeSampleEntry({
      speciesId: 'w8_beyond_cap',
      name: '越界夜兽',
      discovered: true,
    });

    const hadProto0 = Object.prototype.hasOwnProperty.call(Array.prototype, 0);
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    Object.defineProperty(Array.prototype, 0, {
      value: protoPoisonEntry,
      configurable: true,
      writable: true,
    });

    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: true,
    });
    try {
      const startMs = Date.now();
      modal.open(
        makeSampleCodex({
          entries: sparseEntries as unknown as readonly CodexEntryView[],
        }),
      );
      const elapsedMs = Date.now() - startMs;
      expect(elapsedMs).toBeLessThan(1500);

      const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
      expect(cards.map((c) => c.dataset.speciesId)).toEqual(['w8_sparse_real']);
      expect(activeDom.host.textContent).not.toContain('原型毒兽');
      expect(activeDom.host.textContent).not.toContain('越界夜兽');

      // Now pollute Array.prototype[0] with skill/affix poison and exercise filters + search
      Object.defineProperty(Array.prototype, 0, {
        value: protoPoisonSkill,
        configurable: true,
        writable: true,
      });
      const weaknessBtn = activeDom.host.findByClass('nc-codex-weakness-chip')!;
      weaknessBtn.click();
      expect(activeDom.host.textContent).toContain('清鸣击');
      expect(activeDom.host.textContent).not.toContain('原型毒技');

      Object.defineProperty(Array.prototype, 0, {
        value: protoPoisonAffix,
        configurable: true,
        writable: true,
      });
      const floor2Btn = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '2',
      )[0]!;
      floor2Btn.click();
      expect(activeDom.host.textContent).toContain('澄镜');
      expect(activeDom.host.textContent).not.toContain('原型毒词条');

      // Persisted skip list was bounded at MAX_SKIPPED_SPECIES (256), so index 300 was NOT marked skipped
      const skipTestEntry = makeSampleEntry({
        speciesId: 'skip_sp_300',
        name: '越界暂略测试兽',
        discovered: false,
        boundCount: 0,
        floors: [2],
        habitatLabel: '第 2 层',
      });
      weaknessBtn.click(); // disable weaknessOnly
      modal.update(makeSampleCodex({ entries: [skipTestEntry] }));
      const card300 = activeDom.host.findAll((el) => el.dataset.speciesId === 'skip_sp_300')[0]!;
      expect(card300.classList.contains('nc-codex-card--skipped')).toBe(false);
    } finally {
      modal.destroy();
      if (hadProto0 && prevProto0) {
        Object.defineProperty(Array.prototype, 0, prevProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
    }
  });

  it('isolates prototype-inherited nextTarget, speciesId, bondHint, polarity, rarity, and prevents CSS class injection', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      // 1. Entry with ONLY inherited speciesId must be ignored
      const inheritedSpeciesEntry = Object.create({
        speciesId: 'proto_only_species',
        name: '原型寄生兽',
        discovered: true,
        boundCount: 0,
        clan: 'echo',
        element: 'metal',
        rarity: 'boss',
      }) as CodexEntryView;

      // 2. Entry with own speciesId but prototype-inherited bondHint, discovered, rarity, clan, element
      const inheritedMetaEntry = Object.assign(
        Object.create({
          bondHint: '原型伪条件',
          discovered: true,
          rarity: 'boss',
          clan: 'ember',
          element: 'fire',
          lore: '原型伪纪要',
          playstyleTip: '原型伪玩法',
          weaknessNote: '原型伪弱点',
          baseStats: { maxHp: 999, atk: 999, def: 999, spd: 999 },
        }),
        {
          speciesId: 'w8_own_undisc',
          name: '自有未遇兽',
          habitatLabel: '第 1 层',
          boundCount: 0,
        },
      ) as CodexEntryView;

      // 3. Discovered entry with prototype-inherited polarity & class-injection polarity / rarity
      const inheritedAffix = Object.assign(
        Object.create({
          polarity: 'cursed',
          id: 'proto_aff_id',
          name: '原型词条名',
          summary: '原型词条摘要',
        }),
        {
          name: '自有词条甲',
          summary: '安全摘要甲',
        },
      );
      const injectedAffix = {
        id: 'inj_aff',
        name: '自有词条乙',
        summary: '安全摘要乙',
        polarity: 'positive evil-injected' as unknown as 'positive',
      };
      const discoveredAffixEntry = makeSampleEntry({
        speciesId: 'w8_own_seen_affix',
        name: '词条检验兽',
        discovered: true,
        boundCount: 0,
        rarity: 'rare evil-rarity-class' as unknown as 'rare',
        signatureAffixes: [inheritedAffix, injectedAffix],
      });

      // 4. Codex inheriting nextTarget & globalBonusSummary from prototype
      const protoCodex = Object.assign(
        Object.create({
          nextTarget: {
            speciesId: 'proto_target',
            floorLabel: '第 9 层',
            summary: '原型泄露目标',
          },
          globalBonusSummary: '原型泄露共鸣',
        }),
        {
          totalSpecies: 2,
          discoveredCount: 1,
          boundSpeciesCount: 0,
          completionPct: 0,
          entries: [inheritedSpeciesEntry, inheritedMetaEntry, discoveredAffixEntry],
        },
      ) as CodexView;

      modal.open(protoCodex);

      // Inherited speciesId entry must not render
      const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
      expect(cards.map((c) => c.dataset.speciesId)).toEqual([
        'w8_own_seen_affix',
        'w8_own_undisc',
      ]);

      // Inherited nextTarget & globalBonusSummary must not leak
      const guideText = activeDom.host.findByClass('nc-codex-guide-text')?.textContent ?? '';
      expect(guideText).not.toContain('原型泄露目标');
      const bonusText = activeDom.host.findByClass('nc-codex-bonus')?.textContent ?? '';
      expect(bonusText).toBe('已结契 0/2 种 · 每种结契永久提升下局共鸣');
      expect(bonusText).not.toContain('原型泄露共鸣');

      // Inspect discoveredAffixEntry (selected first because seen tier precedes undiscovered tier)
      const affixCards = activeDom.host.findAll((el) => el.classList.contains('nc-affix-card'));
      expect(affixCards.length).toBe(2);
      for (const ac of affixCards) {
        expect(ac.className).toBe('nc-affix-card');
        expect(ac.className).not.toContain('cursed');
        expect(ac.className).not.toContain('evil-injected');
      }
      const polarityBadges = activeDom.host.findAll((el) =>
        el.classList.contains('nc-affix-polarity'),
      );
      expect(polarityBadges.length).toBe(2);
      for (const pb of polarityBadges) {
        expect(pb.className).toBe('nc-affix-polarity');
        expect(pb.textContent).toBe('词条');
      }
      // Malformed rarity with space must NOT inject CSS class or render rarity seal
      expect(activeDom.host.findByClass('nc-codex-card-rarity')).toBeNull();
      expect(activeDom.host.findAll((el) => el.className.includes('evil-rarity-class'))).toEqual([]);

      // Inspect inheritedMetaEntry: inherited bondHint/discovered/rarity/lore/baseStats must NOT leak
      const undiscCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'w8_own_undisc',
      )[0]!;
      undiscCard.click();
      expect(activeDom.host.findByClass('nc-detail-name')?.textContent).toBe('未知之兽');
      expect(activeDom.host.findByClass('nc-bond-hint-box')).toBeNull();
      const acqText = activeDom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
      expect(acqText).not.toContain('原型伪条件');
      expect(acqText).toContain('遭遇后可切挂弱夜兽或借破盾遗物叠高「虚弱」（每层 +8%）');
      expect(activeDom.host.textContent).not.toContain('原型伪纪要');
      expect(activeDom.host.textContent).not.toContain('原型伪玩法');
      expect(activeDom.host.textContent).not.toContain('原型伪弱点');
    } finally {
      modal.destroy();
    }
  });

  it('never throws on Symbol values across every Codex, nextTarget, entry, stat, skill, and affix field', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const S = Symbol('poison');
    try {
      const symbolSpeciesEntry = {
        speciesId: S,
        name: S,
      } as unknown as CodexEntryView;

      const symbolFieldsEntry = {
        speciesId: 'w8_symbol_safe_entry',
        name: S,
        clan: S,
        element: S,
        rarity: S,
        discovered: true,
        boundCount: S,
        minFloor: S,
        floors: [S, 1],
        habitatLabel: S,
        bondHint: S,
        lore: S,
        playstyleTip: S,
        weaknessNote: S,
        baseStats: { maxHp: S, atk: S, def: S, spd: S },
        skills: [
          {
            id: S,
            name: S,
            trigger: S,
            costTag: S,
            rowTarget: S,
            description: S,
          },
        ],
        signatureAffixes: [
          {
            id: S,
            name: S,
            summary: S,
            polarity: S,
          },
        ],
      } as unknown as CodexEntryView;

      const symbolCodex = {
        totalSpecies: S,
        discoveredCount: S,
        boundSpeciesCount: S,
        completionPct: S,
        globalBonusSummary: S,
        nextTarget: {
          speciesId: S,
          floorLabel: S,
          summary: S,
        },
        entries: [symbolSpeciesEntry, symbolFieldsEntry],
      } as unknown as CodexView;

      expect(() => modal.open(symbolCodex)).not.toThrow();
      expect(() => modal.update(symbolCodex)).not.toThrow();

      // Exercise search, weakness filter, floor filter, and locate button under Symbol payload
      const searchInput = activeDom.host.findByClass('nc-codex-search-input')!;
      searchInput.value = '夜兽';
      expect(() => searchInput.dispatchEvent({ type: 'input', target: searchInput })).not.toThrow();

      const weaknessBtn = activeDom.host.findByClass('nc-codex-weakness-chip')!;
      expect(() => weaknessBtn.click()).not.toThrow();
      expect(() => weaknessBtn.click()).not.toThrow();

      const floor1Btn = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'floor' && el.dataset.filterValue === '1',
      )[0]!;
      expect(() => floor1Btn.click()).not.toThrow();

      const locateBtn = activeDom.host.findByClass('nc-codex-guide-btn')!;
      expect(() => locateBtn.click()).not.toThrow();

      assertCleanPlayerCopy(activeDom.host.textContent, 'Symbol payload codex render');
      expect(activeDom.host.findByClass('nc-detail-name')?.textContent).toBe('夜兽');
    } finally {
      modal.destroy();
    }
  });

  it('prevents signature and card cacheKey collisions from control chars (\\u001f), colons (:), and pipes (|)', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const baseEntry = makeSampleEntry({
        speciesId: 'w8_sig_entry',
        name: '甲|乙',
        habitatLabel: '丙',
        discovered: true,
        boundCount: 0,
      });

      // 1. Colon collision in nextTarget: floorLabel='第 1 层:甲', summary='乙' vs floorLabel='第 1 层', summary='甲:乙'
      modal.open(
        makeSampleCodex({
          nextTarget: {
            speciesId: 'w8_sig_entry',
            floorLabel: '第 1 层:甲',
            summary: '乙',
          },
          entries: [baseEntry],
        }),
      );
      const guideText = activeDom.host.findByClass('nc-codex-guide-text')!;
      const locateBtn = activeDom.host.findByClass('nc-codex-guide-btn')!;
      expect(guideText.textContent).toBe('◎ 下一只待契：乙');
      expect(locateBtn.textContent).toBe('定位（第 1 层:甲）→');

      modal.update(
        makeSampleCodex({
          nextTarget: {
            speciesId: 'w8_sig_entry',
            floorLabel: '第 1 层',
            summary: '甲:乙',
          },
          entries: [baseEntry],
        }),
      );
      expect(guideText.textContent).toBe('◎ 下一只待契：甲:乙');
      expect(locateBtn.textContent).toBe('定位（第 1 层）→');

      // 2. Control char \u001f collision in nextTarget
      modal.update(
        makeSampleCodex({
          nextTarget: {
            speciesId: 'w8_sig_entry',
            floorLabel: '第 1 层\u001f甲',
            summary: '乙',
          },
          entries: [baseEntry],
        }),
      );
      expect(guideText.textContent).toBe('◎ 下一只待契：乙');
      expect(locateBtn.textContent).toBe('定位（第 1 层甲）→');

      modal.update(
        makeSampleCodex({
          nextTarget: {
            speciesId: 'w8_sig_entry',
            floorLabel: '第 1 层',
            summary: '甲\u001f乙',
          },
          entries: [baseEntry],
        }),
      );
      expect(guideText.textContent).toBe('◎ 下一只待契：甲乙');
      expect(locateBtn.textContent).toBe('定位（第 1 层）→');

      // 3. Pipe collision in card cacheKey: name='甲|乙', habitat='丙' vs name='甲', habitat='乙|丙'
      const cardBefore = activeDom.host.findByClass('nc-codex-card-name')!;
      expect(cardBefore.textContent).toBe('甲|乙');

      modal.update(
        makeSampleCodex({
          nextTarget: null,
          entries: [
            makeSampleEntry({
              speciesId: 'w8_sig_entry',
              name: '甲',
              habitatLabel: '乙|丙',
              discovered: true,
              boundCount: 0,
            }),
          ],
        }),
      );
      expect(activeDom.host.findByClass('nc-codex-card-name')?.textContent).toBe('甲');
      expect(activeDom.host.findByClass('nc-detail-pill--floor')?.textContent).toBe('出没 · 乙|丙');
    } finally {
      modal.destroy();
    }
  });

  it('caps extreme numeric values (1e25) for header counts, boundCount, baseStats, and validates minFloor in 1..99', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const hugeBoundEntry = makeSampleEntry({
        speciesId: 'w8_huge_bound',
        name: '巨数结契兽',
        discovered: true,
        boundCount: 1e25,
        habitatLabel: '第 1 层',
        minFloor: 1,
        baseStats: { maxHp: 1e25, atk: 1e25, def: 1e25, spd: 1e25 },
      });
      const hugeFloorUnboundEntry = makeSampleEntry({
        speciesId: 'w8_huge_floor_unbound',
        name: '极层未契兽',
        discovered: true,
        boundCount: 0,
        habitatLabel: '',
        minFloor: 1e25,
        floors: [1e25, 100, 0, -2],
      });

      modal.open(
        makeSampleCodex({
          totalSpecies: 1e25,
          discoveredCount: 1e25,
          boundSpeciesCount: 1e25,
          completionPct: 1e25,
          nextTarget: null,
          entries: [hugeBoundEntry, hugeFloorUnboundEntry],
        }),
      );

      // Header counts capped at MAX_CODEX_COUNT (9999) and completionPct at 100%
      expect(activeDom.host.findByClass('nc-codex-counts')?.textContent).toContain('9999/9999');
      expect(activeDom.host.findByClass('nc-codex-counts')?.textContent).not.toContain('1e+25');
      expect(activeDom.host.textContent).toContain('100%');

      // Detail boundCount capped at 9999 and baseStats capped at MAX_BASE_STAT (99999)
      expect(activeDom.host.findByClass('nc-detail-pill--bound')?.textContent).toBe('✓ 已结契 ×9999');
      const statVals = activeDom.host
        .findAll((el) => el.classList.contains('nc-codex-stat-val'))
        .map((el) => el.textContent);
      expect(statVals).toEqual(['99999', '99999', '99999', '99999']);

      // Unbound entry with minFloor: 1e25 (> MAX_CODEX_FLOOR=99) falls back to 深层夜墟
      const guideText = activeDom.host.findByClass('nc-codex-guide-text')?.textContent ?? '';
      expect(guideText).toContain('深层夜墟可遇「极层未契兽」');
      expect(guideText).not.toContain('1e+25');

      // minFloor = 99 (upper valid boundary) is accepted; minFloor = 100 falls back
      modal.update(
        makeSampleCodex({
          totalSpecies: 1,
          discoveredCount: 1,
          boundSpeciesCount: 0,
          completionPct: 0,
          nextTarget: null,
          entries: [
            makeSampleEntry({
              speciesId: 'w8_floor_99',
              name: '九十九层兽',
              discovered: true,
              boundCount: 0,
              habitatLabel: '',
              minFloor: 99,
              floors: [99],
            }),
          ],
        }),
      );
      expect(activeDom.host.findByClass('nc-codex-guide-text')?.textContent).toContain(
        '第 99 层可遇「九十九层兽」',
      );
    } finally {
      modal.destroy();
    }
  });

  it('performs strictly 0 DOM writes and 0 canvas redraws on repeated update() with identical or structurally equal CodexView', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const codexA = makeSampleCodex({
        totalSpecies: 2,
        discoveredCount: 1,
        boundSpeciesCount: 1,
        completionPct: 50,
        nextTarget: {
          speciesId: 'w8_idle_b',
          floorLabel: '第 2 层',
          summary: '第 2 层可寻「未知残薪 · 火行」',
        },
        entries: [
          makeSampleEntry({
            speciesId: 'w8_idle_a',
            name: '回声初兽',
            discovered: true,
            boundCount: 1,
          }),
          makeSampleEntry({
            speciesId: 'w8_idle_b',
            name: '残薪隐兽',
            clan: 'ember',
            element: 'fire',
            discovered: false,
            boundCount: 0,
            habitatLabel: '第 2 层',
            minFloor: 2,
            floors: [2],
          }),
        ],
      });

      modal.open(codexA);
      expect(activeDom.counters.domWrites).toBeGreaterThan(0);
      expect(activeDom.counters.canvasDraws).toBeGreaterThan(0);

      activeDom.resetCounters();
      modal.update(codexA);
      expect(activeDom.counters.domWrites).toBe(0);
      expect(activeDom.counters.canvasDraws).toBe(0);

      // Deep-cloned structurally equal snapshot must also trigger 0 DOM writes & 0 canvas redraws
      const codexClone: CodexView = JSON.parse(JSON.stringify(codexA)) as CodexView;
      modal.update(codexClone);
      expect(activeDom.counters.domWrites).toBe(0);
      expect(activeDom.counters.canvasDraws).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('[W8-P2-1] accepts uncommon rarity cleanly in signature/cache without rendering rare/boss seals while preserving rare/boss seals', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const invalidRarityEntry = makeSampleEntry({
        speciesId: 'w8_uncommon_check',
        name: '幽苔寻兽',
        discovered: true,
        boundCount: 0,
        rarity: 'bogus_rarity' as unknown as CodexEntryView['rarity'],
      });
      const uncommonEntry = makeSampleEntry({
        speciesId: 'w8_uncommon_check',
        name: '幽苔寻兽',
        discovered: true,
        boundCount: 0,
        rarity: 'uncommon',
      });

      // Open with invalid rarity, then update to valid 'uncommon':
      // resolveSafeRarity('uncommon') must return 'uncommon' (not null), invalidating the signature
      modal.open(makeSampleCodex({ entries: [invalidRarityEntry] }));
      activeDom.resetCounters();
      modal.update(makeSampleCodex({ entries: [uncommonEntry] }));
      expect(activeDom.counters.domWrites).toBeGreaterThan(0);

      // 'uncommon' must NOT render card or detail rarity seals (only 'rare' / 'boss' render seals)
      expect(activeDom.host.findByClass('nc-codex-card-rarity')).toBeNull();
      expect(activeDom.host.textContent).not.toContain('稀有');
      expect(activeDom.host.textContent).not.toContain('首领');
      assertCleanPlayerCopy(activeDom.host.textContent, 'uncommon rarity codex render');

      // Repeated identical update with 'uncommon' triggers strictly 0 DOM writes
      activeDom.resetCounters();
      modal.update(makeSampleCodex({ entries: [uncommonEntry] }));
      expect(activeDom.counters.domWrites).toBe(0);
      expect(activeDom.counters.canvasDraws).toBe(0);

      // Confirm 'rare' and 'boss' still render their respective card + detail seals unchanged
      modal.update(
        makeSampleCodex({
          entries: [
            makeSampleEntry({
              speciesId: 'w8_rare_seal',
              name: '稀珍灵兽',
              discovered: true,
              rarity: 'rare',
            }),
            makeSampleEntry({
              speciesId: 'w8_boss_seal',
              name: '镇守兽王',
              discovered: true,
              rarity: 'boss',
            }),
          ],
        }),
      );
      const gridSeals = activeDom.host
        .findAll((el) => el.classList.contains('nc-codex-card'))
        .map((card) => card.findByClass('nc-codex-card-rarity')?.textContent ?? null);
      expect(gridSeals).toEqual(['稀有', '首领']);
      const detailTitleRow = activeDom.host.findByClass('nc-detail-title-row')!;
      expect(detailTitleRow.findByClass('nc-codex-card-rarity')?.textContent).toBe('稀有');
    } finally {
      modal.destroy();
    }
  });

  it('[W8-P2-2] enforces MAX_SKIPPED_SPECIES (256) runtime cap in onDetailClick while still allowing un-skip and subsequent re-add within cap', () => {
    const initial256 = Array.from({ length: 256 }, (_, i) => `cap_skip_${i}`);
    activeDom = installFakeDom({
      'nightcodex.codex_skip.v1': JSON.stringify(initial256),
    });
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: true,
    });
    try {
      const existingSkipped = makeSampleEntry({
        speciesId: 'cap_skip_0',
        name: '已暂略兽',
        discovered: true,
        boundCount: 0,
      });
      const extraUnbound = makeSampleEntry({
        speciesId: 'cap_extra_257',
        name: '第257只未契兽',
        discovered: true,
        boundCount: 0,
      });

      modal.open(makeSampleCodex({ entries: [extraUnbound, existingSkipped] }));

      // Extra unbound entry is selected first (seen tier precedes skipped tier)
      const skipBtnAtCap = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(skipBtnAtCap).not.toBeNull();
      expect(skipBtnAtCap.dataset.skipSpeciesId).toBe('cap_extra_257');

      // Clicking skip when already at 256 cap MUST NOT grow skippedSpeciesIds beyond 256
      skipBtnAtCap.click();
      const persistedAfterCap = JSON.parse(
        activeDom.storage.get('nightcodex.codex_skip.v1') ?? '[]',
      ) as string[];
      expect(persistedAfterCap.length).toBeLessThanOrEqual(256);
      expect(persistedAfterCap).not.toContain('cap_extra_257');
      const extraCardAfterCap = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'cap_extra_257',
      )[0]!;
      expect(extraCardAfterCap.classList.contains('nc-codex-card--skipped')).toBe(false);

      // Un-skipping an existing skipped entry frees one slot (256 -> 255)
      const skippedCard = activeDom.host.findAll((el) => el.dataset.speciesId === 'cap_skip_0')[0]!;
      skippedCard.click();
      const unskipBtn = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(unskipBtn.dataset.skipSpeciesId).toBe('cap_skip_0');
      unskipBtn.click();
      const persistedAfterRemove = JSON.parse(
        activeDom.storage.get('nightcodex.codex_skip.v1') ?? '[]',
      ) as string[];
      expect(persistedAfterRemove.length).toBe(255);
      expect(persistedAfterRemove).not.toContain('cap_skip_0');

      // Now skipping cap_extra_257 succeeds (255 -> 256)
      const extraCardNow = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'cap_extra_257',
      )[0]!;
      extraCardNow.click();
      const skipBtnNow = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(skipBtnNow.dataset.skipSpeciesId).toBe('cap_extra_257');
      skipBtnNow.click();
      const persistedAfterAdd = JSON.parse(
        activeDom.storage.get('nightcodex.codex_skip.v1') ?? '[]',
      ) as string[];
      expect(persistedAfterAdd.length).toBe(256);
      expect(persistedAfterAdd).toContain('cap_extra_257');
      const extraCardSkipped = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'cap_extra_257',
      )[0]!;
      expect(extraCardSkipped.classList.contains('nc-codex-card--skipped')).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('[64815cff P1-7] deduplicates entries by cleaned speciesId (preventing live canvas zeroing) and filters all-empty/Symbol ghost skill & affix cards', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const S = Symbol('ghost');
    try {
      // 1. Duplicate speciesId (including control-char collision) -> strictly 1 DOM card, prefers bound/discovered, live canvases stay > 0
      const undiscoveredDup = makeSampleEntry({
        speciesId: 'dup_beast',
        name: '未遇重影',
        discovered: false,
        boundCount: 0,
      });
      const boundControlDup = makeSampleEntry({
        speciesId: 'dup_beast\u001f',
        name: '已契重影',
        discovered: true,
        boundCount: 2,
      });
      const seenDupA = makeSampleEntry({
        speciesId: 'dup_seen',
        name: '未遇甲',
        discovered: false,
        boundCount: 0,
      });
      const seenDupB = makeSampleEntry({
        speciesId: ' dup_seen ',
        name: '曾遇乙',
        discovered: true,
        boundCount: 0,
      });
      // Reverse order: bound first, then undiscovered duplicate -> must still keep bound entry and intact canvas
      const boundFirst = makeSampleEntry({
        speciesId: 'dup_reverse',
        name: '先契后影',
        discovered: true,
        boundCount: 3,
      });
      const undiscSecond = makeSampleEntry({
        speciesId: 'dup_reverse',
        name: '后影未契',
        discovered: false,
        boundCount: 0,
      });

      modal.open(
        makeSampleCodex({
          totalSpecies: 3,
          discoveredCount: 3,
          boundSpeciesCount: 2,
          entries: [
            undiscoveredDup,
            boundControlDup,
            seenDupA,
            seenDupB,
            boundFirst,
            undiscSecond,
          ],
        }),
      );

      const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
      expect(cards.map((c) => c.dataset.speciesId)).toEqual([
        'dup_beast',
        'dup_reverse',
        'dup_seen',
      ]);
      for (const card of cards) {
        const canvases = card.findAll((el) => el.tagName === 'CANVAS');
        expect(canvases.length).toBeGreaterThanOrEqual(3);
        for (const c of canvases) {
          expect(c.width, `card ${card.dataset.speciesId} canvas width must stay > 0`).toBeGreaterThan(0);
          expect(c.height, `card ${card.dataset.speciesId} canvas height must stay > 0`).toBeGreaterThan(0);
        }
      }
      const dupBeastCard = cards.find((c) => c.dataset.speciesId === 'dup_beast')!;
      expect(dupBeastCard.classList.contains('nc-codex-card--bound')).toBe(true);
      expect(dupBeastCard.findByClass('nc-codex-card-name')?.textContent).toBe('已契重影');
      const dupReverseCard = cards.find((c) => c.dataset.speciesId === 'dup_reverse')!;
      expect(dupReverseCard.classList.contains('nc-codex-card--bound')).toBe(true);
      expect(dupReverseCard.findByClass('nc-codex-card-name')?.textContent).toBe('先契后影');
      const dupSeenCard = cards.find((c) => c.dataset.speciesId === 'dup_seen')!;
      expect(dupSeenCard.classList.contains('nc-codex-card--seen')).toBe(true);
      expect(dupSeenCard.findByClass('nc-codex-card-name')?.textContent).toBe('曾遇乙');

      // 2. All-empty / control-only / Symbol skills & signatureAffixes must NOT render ghost cards
      const ghostSkillAffixEntry = makeSampleEntry({
        speciesId: 'ghost_filter_beast',
        name: '空壳过滤兽',
        discovered: true,
        boundCount: 1,
        skills: [
          {
            id: 'empty_sk',
            name: '  \u001f  ',
            trigger: 'active',
            costTag: '蓄力 1',
            description: '\u0007',
          },
          {
            id: S as unknown as string,
            name: S as unknown as string,
            trigger: S as unknown as 'active',
            costTag: S as unknown as string,
            rowTarget: S as unknown as 'front',
            description: S as unknown as string,
          },
        ],
        signatureAffixes: [
          {
            id: 'empty_aff',
            name: '   ',
            summary: '\u001f',
            polarity: 'positive',
          },
          {
            id: S as unknown as string,
            name: S as unknown as string,
            summary: S as unknown as string,
            polarity: S as unknown as 'positive',
          },
        ],
      });
      modal.update(makeSampleCodex({ entries: [ghostSkillAffixEntry] }));
      expect(activeDom.host.findAll((el) => el.classList.contains('nc-codex-skill-card'))).toHaveLength(0);
      expect(activeDom.host.findAll((el) => el.classList.contains('nc-affix-card'))).toHaveLength(0);
      expect(activeDom.host.textContent).toContain('尚未记录变异词条');
      assertCleanPlayerCopy(activeDom.host.textContent, 'ghost skills/affixes filtered');
    } finally {
      modal.destroy();
    }
  });

  it('[64815cff P2-9] scans codex.entries strictly once per open()/update() and omits unrendered floors from buildCodexCard cacheKey', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      let floorsReads = 0;
      const makeTrackedEntry = (id: string, boundCount: number): CodexEntryView => {
        const entry = makeSampleEntry({
          speciesId: id,
          name: `单扫兽_${id}`,
          discovered: true,
          boundCount,
          habitatLabel: '第 1 层',
          minFloor: 1,
        });
        Object.defineProperty(entry, 'floors', {
          enumerable: true,
          configurable: true,
          get() {
            floorsReads += 1;
            return [1];
          },
        });
        return entry;
      };

      let entriesReads = 0;
      const buildTrackedCodex = (entries: CodexEntryView[], totalSpecies: number): CodexView => {
        const base = makeSampleCodex({
          totalSpecies,
          discoveredCount: entries.length,
          boundSpeciesCount: entries.filter((e) => e.boundCount > 0).length,
          nextTarget: null,
          entries: [],
        });
        Object.defineProperty(base, 'entries', {
          enumerable: true,
          configurable: true,
          get() {
            entriesReads += 1;
            return entries;
          },
        });
        return base;
      };

      const entryA = makeTrackedEntry('p2_9_a', 1);
      const entryB = makeTrackedEntry('p2_9_b', 0);

      // 1. open() must read codex.entries strictly ONCE (not 4 times)
      entriesReads = 0;
      modal.open(buildTrackedCodex([entryA, entryB], 2));
      expect(entriesReads).toBe(1);

      // 2. update() with changed snapshot must also read codex.entries strictly ONCE
      entriesReads = 0;
      const entryC = makeTrackedEntry('p2_9_c', 0);
      modal.update(buildTrackedCodex([entryA, entryB, entryC], 3));
      expect(entriesReads).toBe(1);

      // 3. Status filter switch (floorFilter === 'all') triggers buildCodexCard without computeCodexSignature:
      //    buildCodexCard must NOT read unrendered entry.floors!
      floorsReads = 0;
      const boundChip = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'status' && el.dataset.filterValue === 'bound',
      )[0]!;
      boundChip.click();
      const allChip = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'status' && el.dataset.filterValue === 'all',
      )[0]!;
      allChip.click();
      expect(floorsReads).toBe(0);
    } finally {
      modal.destroy();
    }
  });

  it('[64815cff P2-10] disables skipBtn with clear 256-cap label/title when at MAX_SKIPPED_SPECIES while preserving restore and below-cap UX', () => {
    const initial256 = Array.from({ length: 256 }, (_, i) => `cap_ui_${i}`);
    activeDom = installFakeDom({
      'nightcodex.codex_skip.v1': JSON.stringify(initial256),
    });
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: true,
    });
    try {
      const skippedEntry = makeSampleEntry({
        speciesId: 'cap_ui_0',
        name: '已暂略旧兽',
        discovered: true,
        boundCount: 0,
      });
      const freshEntry = makeSampleEntry({
        speciesId: 'cap_ui_extra',
        name: '新遇未契兽',
        discovered: true,
        boundCount: 0,
      });

      modal.open(makeSampleCodex({ entries: [freshEntry, skippedEntry] }));

      // 1. At 256 cap on non-skipped unbound beast -> skipBtn disabled with clear 256-cap hint
      const skipBtnAtCap = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(skipBtnAtCap.dataset.skipSpeciesId).toBe('cap_ui_extra');
      expect(skipBtnAtCap.disabled).toBe(true);
      expect(skipBtnAtCap.getAttribute('aria-disabled')).toBe('true');
      expect(skipBtnAtCap.textContent).toContain('暂略已满');
      expect(skipBtnAtCap.textContent).toContain('256');
      expect(skipBtnAtCap.title).toContain('256');
      assertCleanPlayerCopy(skipBtnAtCap.textContent, 'skipBtn at 256 cap text');
      assertCleanPlayerCopy(skipBtnAtCap.title, 'skipBtn at 256 cap title');

      // 2. Selecting an already-skipped entry at 256 cap -> button remains enabled to restore
      const skippedCard = activeDom.host.findAll((el) => el.dataset.speciesId === 'cap_ui_0')[0]!;
      skippedCard.click();
      const restoreBtn = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(restoreBtn.dataset.skipSpeciesId).toBe('cap_ui_0');
      expect(restoreBtn.disabled).toBe(false);
      expect(restoreBtn.getAttribute('aria-disabled')).toBeNull();
      expect(restoreBtn.textContent).toBe('✓ 恢复追寻此兽');

      // 3. Restoring frees 1 slot (256 -> 255) -> freshEntry skipBtn returns to normal enabled state
      restoreBtn.click();
      const freshCard = activeDom.host.findAll((el) => el.dataset.speciesId === 'cap_ui_extra')[0]!;
      freshCard.click();
      const normalSkipBtn = activeDom.host.querySelector('button[data-skip-species-id]')!;
      expect(normalSkipBtn.dataset.skipSpeciesId).toBe('cap_ui_extra');
      expect(normalSkipBtn.disabled).toBe(false);
      expect(normalSkipBtn.getAttribute('aria-disabled')).toBeNull();
      expect(normalSkipBtn.textContent).toBe('⊘ 暂不追寻（避开此兽）');
    } finally {
      modal.destroy();
    }
  });

  it('source guard: codexModal.ts contains zero forbidden terms, slang, false HP pact claims, English stat abbreviations, or Western stars', () => {
    const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/codexModal.ts'), 'utf8');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toContain('★');
    for (const phrase of FALSE_HP_PACT_CLAIMS) {
      expect(src).not.toContain(phrase);
    }
  });
});

// =============================================================================
// W18: Codex Top Guide Buttons, 4 Filter Chip Groups & Search Hover Clarity
// =============================================================================

describe('W18: Codex top guide buttons, 4 filter chip groups & search hover clarity', () => {
  function queryCodexControls(host: FakeElement): {
    readonly closeBtn: FakeElement;
    readonly guideLocateBtn: FakeElement;
    readonly guideMissingBtn: FakeElement;
    readonly searchInput: FakeElement;
    readonly searchClearBtn: FakeElement;
    readonly weaknessChipBtn: FakeElement;
    readonly floorChips: readonly FakeElement[];
    readonly clanChips: readonly FakeElement[];
    readonly elementChips: readonly FakeElement[];
    readonly statusChips: readonly FakeElement[];
    readonly allMountOnceControls: readonly FakeElement[];
  } {
    const closeBtn = host.findAll(
      (el) => el.tagName === 'BUTTON' && el.getAttribute('aria-label') === '关闭兽谱',
    )[0]!;
    const guideBtns = host.findAll((el) => el.classList.contains('nc-codex-guide-btn'));
    const guideLocateBtn = guideBtns[0]!;
    const guideMissingBtn = guideBtns[1]!;
    const searchInput = host.findByClass('nc-codex-search-input')!;
    const searchClearBtn = host.findByClass('nc-codex-search-clear')!;
    const weaknessChipBtn = host.findByClass('nc-codex-weakness-chip')!;
    const floorChips = host.findAll((el) => el.dataset.filterKind === 'floor');
    const clanChips = host.findAll((el) => el.dataset.filterKind === 'clan');
    const elementChips = host.findAll((el) => el.dataset.filterKind === 'element');
    const statusChips = host.findAll((el) => el.dataset.filterKind === 'status');
    const allMountOnceControls = [
      closeBtn,
      guideLocateBtn,
      guideMissingBtn,
      searchInput,
      searchClearBtn,
      weaknessChipBtn,
      ...floorChips,
      ...clanChips,
      ...elementChips,
      ...statusChips,
    ];
    return {
      closeBtn,
      guideLocateBtn,
      guideMissingBtn,
      searchInput,
      searchClearBtn,
      weaknessChipBtn,
      floorChips,
      clanChips,
      elementChips,
      statusChips,
      allMountOnceControls,
    };
  }

  it('equips closeBtn, guideLocateBtn, guideMissingBtn, searchInput, searchClearBtn & dynamic helper buttons with concise Chinese hover titles while preserving locked aria-labels', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const controls = queryCodexControls(activeDom.host);

      // 1. closeBtn: exact tooltip + preserved aria-label
      expect(controls.closeBtn.title).toBe('关闭兽谱并返回（按 [C] 或 [Esc]）');
      expect(controls.closeBtn.getAttribute('aria-label')).toBe('关闭兽谱');
      assertCleanPlayerCopy(controls.closeBtn.title, 'W18 closeBtn.title');

      // 2. guideLocateBtn: jumps to next recommended unbound beast (prefers seen targets)
      expect(controls.guideLocateBtn.title).toContain('下一只');
      expect(controls.guideLocateBtn.title).toContain('未结契');
      expect(controls.guideLocateBtn.title).toContain('曾遭遇');
      assertCleanPlayerCopy(controls.guideLocateBtn.title, 'W18 guideLocateBtn.title');

      // 3. guideMissingBtn: toggles unbound-only view for planning pact targets
      expect(controls.guideMissingBtn.title).toContain('尚未永久结契');
      expect(controls.guideMissingBtn.title).toContain('暂略');
      expect(controls.guideMissingBtn.title).toContain('恢复显示全部');
      assertCleanPlayerCopy(controls.guideMissingBtn.title, 'W18 guideMissingBtn.title');

      // 4. searchInput: preserves locked aria-label='搜索兽谱夜兽', adds Chinese search guidance incl. '/' focus
      expect(controls.searchInput.getAttribute('aria-label')).toBe('搜索兽谱夜兽');
      expect(controls.searchInput.title).toContain('兽名');
      expect(controls.searchInput.title).toContain('技能');
      expect(controls.searchInput.title).toContain('族系');
      expect(controls.searchInput.title).toContain('/');
      assertCleanPlayerCopy(controls.searchInput.title, 'W18 searchInput.title');

      // 5. searchClearBtn: exact required tooltip + preserved aria-label
      expect(controls.searchClearBtn.title).toBe('清空当前搜索关键词');
      expect(controls.searchClearBtn.getAttribute('aria-label')).toBe('清空搜索');
      assertCleanPlayerCopy(controls.searchClearBtn.title, 'W18 searchClearBtn.title');

      // 6. weaknessChipBtn retains clean Chinese tooltip
      expect(controls.weaknessChipBtn.title).toContain('虚弱');
      assertCleanPlayerCopy(controls.weaknessChipBtn.title, 'W18 weaknessChipBtn.title');

      // 7. Dynamic empty-state reset button & undiscovered collapse/expand toggle also provide clean Chinese titles
      modal.open(
        makeSampleCodex({
          totalSpecies: 2,
          discoveredCount: 1,
          boundSpeciesCount: 1,
          entries: [
            makeSampleEntry({
              speciesId: 'w18_bound',
              name: '已契测试兽',
              discovered: true,
              boundCount: 1,
            }),
            makeSampleEntry({
              speciesId: 'w18_undisc',
              name: '未遇测试兽',
              discovered: false,
              boundCount: 0,
            }),
          ],
        }),
      );
      const toggleBtnCollapse = activeDom.host.querySelector('button[data-toggle-undiscovered]')!;
      expect(toggleBtnCollapse).not.toBeNull();
      expect(toggleBtnCollapse.title).toContain('折叠');
      expect(toggleBtnCollapse.title).toContain('尚未遭遇');
      assertCleanPlayerCopy(toggleBtnCollapse.title, 'W18 toggleBtnCollapse.title');

      toggleBtnCollapse.click();
      const toggleBtnExpand = activeDom.host.querySelector('button[data-toggle-undiscovered]')!;
      expect(toggleBtnExpand).not.toBeNull();
      expect(toggleBtnExpand.title).toContain('展开');
      expect(toggleBtnExpand.title).toContain('尚未遭遇');
      assertCleanPlayerCopy(toggleBtnExpand.title, 'W18 toggleBtnExpand.title');

      controls.searchInput.value = '绝无匹配测试词_W18';
      controls.searchInput.dispatchEvent({ type: 'input', target: controls.searchInput });
      const resetBtn = activeDom.host.querySelector('button[data-reset-filters]')!;
      expect(resetBtn).not.toBeNull();
      expect(resetBtn.title).toContain('清空');
      expect(resetBtn.title).toContain('全部夜兽');
      assertCleanPlayerCopy(resetBtn.title, 'W18 resetBtn.title');
    } finally {
      modal.destroy();
    }
  });

  it('equips all 4 filter chip groups (floor / clan / element / status) with sim-truthful, CONTENT_PACK-aligned & data-driven WuXing tooltips', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const { floorChips, clanChips, elementChips, statusChips } = queryCodexControls(activeDom.host);

      // --- 1. Floor Filter Chips (all + 1..5, verified against CONTENT_PACK encounters) ---
      expect(floorChips.map((el) => el.dataset.filterValue)).toEqual(['all', '1', '2', '3', '4', '5']);
      const encounterFloors = new Set<number>();
      let hasFloor3Boss = false;
      for (const enc of CONTENT_PACK.encounters) {
        for (let f = enc.floorMin; f <= enc.floorMax; f += 1) {
          encounterFloors.add(f);
          if (f === 3 && enc.tier === 'boss') {
            hasFloor3Boss = true;
          }
        }
      }
      expect(hasFloor3Boss).toBe(true);
      for (let f = 1; f <= 5; f += 1) {
        expect(encounterFloors.has(f), `CONTENT_PACK must have floor ${f} encounters`).toBe(true);
      }

      const floorByVal = new Map(floorChips.map((el) => [el.dataset.filterValue!, el]));
      expect(floorByVal.get('all')!.title).toContain('1–5 层');
      for (const f of ['1', '2', '3', '4', '5'] as const) {
        const tip = floorByVal.get(f)!.title;
        expect(tip, `floor ${f} tooltip`).toContain(`第 ${f} 层`);
        expect(tip, `floor ${f} tooltip`).toContain('栖息');
      }
      expect(floorByVal.get('3')!.title).toContain('镇守');
      expect(floorByVal.get('5')!.title).toContain('终层镇守');
      for (const chip of floorChips) {
        assertCleanPlayerCopy(chip.title, `W18 floor chip ${chip.dataset.filterValue}`);
      }

      // --- 2. Clan Filter Chips (all + 4 clans, verified against CONTENT_PACK.species) ---
      expect(clanChips.map((el) => el.dataset.filterValue)).toEqual([
        'all',
        'corrode',
        'seal',
        'echo',
        'ember',
      ]);
      const packClans = new Set(CONTENT_PACK.species.map((s) => s.clan));
      for (const clan of ['corrode', 'seal', 'echo', 'ember'] as const) {
        expect(packClans.has(clan), `CONTENT_PACK must contain clan ${clan}`).toBe(true);
      }

      const clanByVal = new Map(clanChips.map((el) => [el.dataset.filterValue!, el]));
      const clanAllTip = clanByVal.get('all')!.title;
      expect(clanAllTip).toContain('蚀渊');
      expect(clanAllTip).toContain('刻印');
      expect(clanAllTip).toContain('幽鸣');
      expect(clanAllTip).toContain('残薪');

      expect(clanByVal.get('corrode')!.title).toContain('蚀渊');
      expect(clanByVal.get('corrode')!.title).toContain('腐蚀');
      expect(clanByVal.get('corrode')!.title).toContain('防御');
      expect(clanByVal.get('corrode')!.title).toContain('损血');

      expect(clanByVal.get('seal')!.title).toContain('刻印');
      expect(clanByVal.get('seal')!.title).toContain('印记');
      expect(clanByVal.get('seal')!.title).toContain('3 层');
      expect(clanByVal.get('seal')!.title).toContain('降速');
      expect(clanByVal.get('seal')!.title).toContain('盾');

      expect(clanByVal.get('echo')!.title).toContain('幽鸣');
      expect(clanByVal.get('echo')!.title).toContain('回声');
      expect(clanByVal.get('echo')!.title).toContain('回合末');
      expect(clanByVal.get('echo')!.title).toContain('余响');

      expect(clanByVal.get('ember')!.title).toContain('残薪');
      expect(clanByVal.get('ember')!.title).toContain('气血');
      expect(clanByVal.get('ember')!.title).toContain('薪火');
      expect(clanByVal.get('ember')!.title).toContain('增伤');

      for (const chip of clanChips) {
        assertCleanPlayerCopy(chip.title, `W18 clan chip ${chip.dataset.filterValue}`);
      }

      // --- 3. Element Filter Chips (data-driven verification against src/sim/battle/wuxing.ts) ---
      expect(elementChips.map((el) => el.dataset.filterValue)).toEqual([
        'all',
        'metal',
        'wood',
        'water',
        'fire',
        'earth',
      ]);
      const advMult = (WUXING_ADVANTAGE_BP / 10000).toFixed(2);
      const disadvMult = (WUXING_DISADVANTAGE_BP / 10000).toFixed(2);
      const allElements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
      const elementByVal = new Map(elementChips.map((el) => [el.dataset.filterValue!, el]));

      const elAllTip = elementByVal.get('all')!.title;
      for (const el of allElements) {
        expect(elAllTip).toContain(ELEMENT_LABELS[el]);
      }
      expect(elAllTip).toContain(`×${advMult}`);
      expect(elAllTip).toContain(`×${disadvMult}`);

      for (const el of allElements) {
        const expectedAdv = allElements.find(
          (cand) => resolveWuXingRelation(el, cand) === 'advantage',
        )!;
        const expectedWeakTo = allElements.find(
          (cand) => resolveWuXingRelation(cand, el) === 'advantage',
        )!;
        const tip = elementByVal.get(el)!.title;
        expect(tip, `W18 element ${el} tooltip`).toContain(
          `${ELEMENT_LABELS[el]}行：克${ELEMENT_LABELS[expectedAdv]}（×${advMult}），惧${ELEMENT_LABELS[expectedWeakTo]}（×${advMult}）`,
        );
        expect(tip, `W18 element ${el} tooltip`).toContain(`仅显示${ELEMENT_LABELS[el]}行夜兽`);
      }
      for (const chip of elementChips) {
        assertCleanPlayerCopy(chip.title, `W18 element chip ${chip.dataset.filterValue}`);
      }

      // --- 4. Status Filter Chips (all / bound / unbound / skipped) ---
      expect(statusChips.map((el) => el.dataset.filterValue)).toEqual([
        'all',
        'bound',
        'unbound',
        'skipped',
      ]);
      const statusByVal = new Map(statusChips.map((el) => [el.dataset.filterValue!, el]));

      const statusAllTip = statusByVal.get('all')!.title;
      expect(statusAllTip).toContain('已结契');
      expect(statusAllTip).toContain('仅遭遇');
      expect(statusAllTip).toContain('未遭遇');
      expect(statusAllTip).toContain('已暂略');

      const boundTip = statusByVal.get('bound')!.title;
      expect(boundTip).toContain('已结契');
      expect(boundTip).toContain('永久');
      expect(boundTip).toContain('下局');
      expect(boundTip).toContain('共鸣');
      expect(boundTip).toContain('+10%');

      const unboundTip = statusByVal.get('unbound')!.title;
      expect(unboundTip).toContain('仅遭遇');
      expect(unboundTip).toContain('栖息层');
      expect(unboundTip).toContain('招式');
      expect(unboundTip).toContain('补契');
      expect(unboundTip).toContain('未遭遇');

      const skippedTip = statusByVal.get('skipped')!.title;
      expect(skippedTip).toContain('暂略');
      expect(skippedTip).toContain('暂避');
      expect(skippedTip).toContain('恢复');

      for (const chip of statusChips) {
        assertCleanPlayerCopy(chip.title, `W18 status chip ${chip.dataset.filterValue}`);
      }
    } finally {
      modal.destroy();
    }
  });

  it('sets all mount-once control titles strictly once at mount with 0 steady-state DOM/title writes and 0 post-mount title rewrites across interactions', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const controls = queryCodexControls(activeDom.host);
      expect(controls.allMountOnceControls.length).toBe(27);

      // Every mount-once control was written strictly ONCE during mount
      const mountTitles = new Map<FakeElement, string>();
      for (const el of controls.allMountOnceControls) {
        expect(el.titleWriteCount, `mount titleWriteCount on ${el.tagName}.${el.className}`).toBe(1);
        expect(typeof el.title).toBe('string');
        expect(el.title.length).toBeGreaterThan(0);
        mountTitles.set(el, el.title);
      }

      const codexSnapshot = makeSampleCodex({
        totalSpecies: 3,
        discoveredCount: 2,
        boundSpeciesCount: 1,
        completionPct: 33,
        nextTarget: {
          speciesId: 'w18_seen_target',
          floorLabel: '第 2 层',
          summary: '第 2 层可遇「锈蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
        },
        entries: [
          makeSampleEntry({
            speciesId: 'w18_bound_a',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            discovered: true,
            boundCount: 1,
            floors: [1],
            habitatLabel: '第 1 层',
          }),
          makeSampleEntry({
            speciesId: 'w18_seen_target',
            name: '锈蚀兽',
            clan: 'corrode',
            element: 'metal',
            discovered: true,
            boundCount: 0,
            floors: [2],
            habitatLabel: '第 2 层',
          }),
          makeSampleEntry({
            speciesId: 'w18_undisc_c',
            name: '窑烬兽',
            clan: 'ember',
            element: 'earth',
            discovered: false,
            boundCount: 0,
            floors: [3],
            habitatLabel: '第 3 层·镇守',
          }),
        ],
      });

      modal.open(codexSnapshot);

      // 1. Steady-state update() (identical ref & structural clone) -> strictly 0 DOM/title/canvas writes
      activeDom.resetCounters();
      modal.update(codexSnapshot);
      expect(activeDom.counters.domWrites).toBe(0);
      expect(activeDom.counters.titleWrites).toBe(0);
      expect(activeDom.counters.canvasDraws).toBe(0);

      const clone = JSON.parse(JSON.stringify(codexSnapshot)) as CodexView;
      modal.update(clone);
      expect(activeDom.counters.domWrites).toBe(0);
      expect(activeDom.counters.titleWrites).toBe(0);
      expect(activeDom.counters.canvasDraws).toBe(0);

      // 2. Exercise EVERY interactive filter, search, guide button, close & reopen
      controls.floorChips[2]!.click(); // 2层
      controls.clanChips[1]!.click(); // 蚀渊
      controls.elementChips[1]!.click(); // 金
      controls.statusChips[2]!.click(); // 待追寻
      controls.weaknessChipBtn.click();
      controls.weaknessChipBtn.click();
      controls.guideMissingBtn.click();
      controls.guideMissingBtn.click();
      controls.searchInput.value = '锈蚀';
      controls.searchInput.dispatchEvent({ type: 'input', target: controls.searchInput });
      controls.searchClearBtn.click();
      controls.guideLocateBtn.click();
      modal.close();
      modal.open(codexSnapshot);

      // 3. ZERO post-mount .title rewrites on ANY of the 27 mount-once controls
      for (const el of controls.allMountOnceControls) {
        expect(
          el.titleWriteCount,
          `post-mount titleWriteCount on ${el.tagName}.${el.className}`,
        ).toBe(1);
        expect(el.title).toBe(mountTitles.get(el));
      }
    } finally {
      modal.destroy();
    }
  });

  it('survives minimal mock DOM where .title starts as undefined (both before mount and forced undefined post-mount) across full lifecycle', () => {
    activeDom = installFakeDom(undefined, { undefinedInitialTitle: true });
    // Verify freshly created minimal element starts with title === undefined
    const probeEl = document.createElement('button') as unknown as FakeElement;
    expect(probeEl.title).toBeUndefined();

    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const controls = queryCodexControls(activeDom.host);
      // Mounting onto minimal mock DOM populates every control's title cleanly without reading .title.length
      for (const el of controls.allMountOnceControls) {
        expect(typeof el.title).toBe('string');
        expect(el.title.trim().length).toBeGreaterThan(0);
        assertCleanPlayerCopy(el.title, `W18 minimal-DOM mount ${el.tagName}.${el.className}`);
      }

      // Force `.title === undefined` on every mount-once control + modal containers post-mount
      for (const el of controls.allMountOnceControls) {
        Object.defineProperty(el, 'title', {
          value: undefined,
          writable: true,
          configurable: true,
        });
      }

      const codex = makeSampleCodex({
        totalSpecies: 2,
        discoveredCount: 1,
        boundSpeciesCount: 0,
        nextTarget: {
          speciesId: 'w18_min_seen',
          floorLabel: '第 1 层',
          summary: '第 1 层可遇「苔蚀兽」（曾遭遇未结契，战中按 [P] 结契）',
        },
        entries: [
          makeSampleEntry({
            speciesId: 'w18_min_seen',
            name: '苔蚀兽',
            discovered: true,
            boundCount: 0,
          }),
          makeSampleEntry({
            speciesId: 'w18_min_undisc',
            name: '碑印兽',
            clan: 'seal',
            element: 'earth',
            discovered: false,
            boundCount: 0,
          }),
        ],
      });

      expect(() => modal.open(codex)).not.toThrow();
      expect(() => modal.update(codex)).not.toThrow();
      expect(() => controls.floorChips[1]!.click()).not.toThrow();
      expect(() => controls.clanChips[2]!.click()).not.toThrow();
      expect(() => controls.elementChips[5]!.click()).not.toThrow();
      expect(() => controls.statusChips[2]!.click()).not.toThrow();
      expect(() => controls.weaknessChipBtn.click()).not.toThrow();
      expect(() => controls.guideMissingBtn.click()).not.toThrow();
      controls.searchInput.value = '苔蚀';
      expect(() =>
        controls.searchInput.dispatchEvent({ type: 'input', target: controls.searchInput }),
      ).not.toThrow();
      expect(() => controls.searchClearBtn.click()).not.toThrow();
      expect(() => controls.guideLocateBtn.click()).not.toThrow();
      expect(() => modal.close()).not.toThrow();
      expect(() => modal.open(codex)).not.toThrow();

      // Confirm forced undefined titles were never rewritten during runtime
      for (const el of controls.allMountOnceControls) {
        expect(el.title).toBeUndefined();
      }
    } finally {
      modal.destroy();
    }
  });

  it('static guard: src/ui/codexModal.ts forbids .title.length, Math.random, innerHTML, new JSON.stringify, 三选一, 地牢 & copy redlines', () => {
    const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, 'src/ui/codexModal.ts'), 'utf8');
    expect(src).not.toContain('.title.length');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toContain('inner' + 'HTML');
    expect(src).not.toContain('三选一');
    expect(src).not.toContain('地牢');
    // Existing localStorage skip-list persistence in saveSkippedSpecies uses JSON.stringify once; never add more
    const jsonStringifyMatches = src.match(/JSON\.stringify/g) ?? [];
    expect(jsonStringifyMatches.length).toBe(1);
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(ENG_STAT_RE);
    expect(src).not.toContain('★');
    for (const phrase of FALSE_HP_PACT_CLAIMS) {
      expect(src).not.toContain(phrase);
    }
  });
});

// =============================================================================
// Part D: [d47222b2 P1-4] Minimal Mock DOM & Missing Global Constructors
// =============================================================================

describe('[d47222b2 P1-4] codexModal minimal mock DOM & absent global DOM constructors', () => {
  interface MinimalMockElement {
    readonly tagName: string;
    id: string;
    className: string;
    hidden: boolean;
    disabled: boolean;
    type: string;
    value: string;
    placeholder: string;
    title: string;
    tabIndex: number;
    width: number;
    height: number;
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
    isConnected: boolean;
    isContentEditable: boolean;
    parentNode: MinimalMockElement | null;
    parentElement: MinimalMockElement | null;
    readonly style: Record<string, string>;
    readonly dataset: Record<string, string | undefined>;
    readonly attributes: Map<string, string>;
    readonly children: MinimalMockElement[];
    readonly listeners: Array<{ readonly type: string; readonly listener: (ev: unknown) => void }>;
    textContent: string;
    // Deliberately NO classList, NO removeAttribute, NO focus, NO getContext
    readonly classList?: undefined;
    readonly removeAttribute?: undefined;
    readonly focus?: undefined;
    appendChild<T extends MinimalMockElement>(child: T): T;
    removeChild(child: MinimalMockElement): void;
    replaceChildren(...nodes: MinimalMockElement[]): void;
    remove(): void;
    setAttribute(name: string, value: string): void;
    getAttribute(name: string): string | null;
    addEventListener(type: string, listener: (ev: unknown) => void): void;
    removeEventListener(type: string, listener: (ev: unknown) => void): void;
    contains(target: unknown): boolean;
    closest(selector: string): MinimalMockElement | null;
    querySelector(selector: string): MinimalMockElement | null;
    querySelectorAll(selector: string): MinimalMockElement[];
    click(): void;
    findAll(pred: (el: MinimalMockElement) => boolean): MinimalMockElement[];
  }

  function createMinimalMockElement(tag: string): MinimalMockElement {
    let text = '';
    const el: MinimalMockElement = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      hidden: false,
      disabled: false,
      type: '',
      value: '',
      placeholder: '',
      title: '',
      tabIndex: -1,
      width: 0,
      height: 0,
      scrollTop: 0,
      scrollHeight: 0,
      clientHeight: 0,
      isConnected: true,
      isContentEditable: false,
      parentNode: null,
      parentElement: null,
      style: {},
      dataset: {},
      attributes: new Map<string, string>(),
      children: [],
      listeners: [],
      get textContent(): string {
        if (el.children.length === 0) return text;
        return text + el.children.map((c) => c.textContent).join('');
      },
      set textContent(v: string) {
        text = v;
        for (const c of el.children) {
          c.parentNode = null;
          c.parentElement = null;
        }
        el.children.length = 0;
      },
      appendChild<T extends MinimalMockElement>(child: T): T {
        if (child.parentNode !== null) child.parentNode.removeChild(child);
        child.parentNode = el;
        child.parentElement = el;
        el.children.push(child);
        return child;
      },
      removeChild(child: MinimalMockElement): void {
        const idx = el.children.indexOf(child);
        if (idx >= 0) {
          el.children.splice(idx, 1);
          child.parentNode = null;
          child.parentElement = null;
        }
      },
      replaceChildren(...nodes: MinimalMockElement[]): void {
        for (const c of [...el.children]) el.removeChild(c);
        text = '';
        for (const n of nodes) el.appendChild(n);
      },
      remove(): void {
        el.parentNode?.removeChild(el);
      },
      setAttribute(name: string, value: string): void {
        el.attributes.set(name, String(value));
        if (name === 'id') el.id = String(value);
      },
      getAttribute(name: string): string | null {
        return el.attributes.get(name) ?? null;
      },
      addEventListener(type: string, listener: (ev: unknown) => void): void {
        el.listeners.push({ type, listener });
      },
      removeEventListener(type: string, listener: (ev: unknown) => void): void {
        const idx = el.listeners.findIndex((entry) => entry.type === type && entry.listener === listener);
        if (idx >= 0) el.listeners.splice(idx, 1);
      },
      contains(target: unknown): boolean {
        if (target === el) return true;
        return el.children.some((c) => c.contains(target));
      },
      closest(selector: string): MinimalMockElement | null {
        const sel = selector.trim();
        let cur: MinimalMockElement | null = el;
        while (cur !== null) {
          if (sel === 'button[data-filter-kind]' && cur.tagName === 'BUTTON' && cur.dataset.filterKind !== undefined) {
            return cur;
          }
          if (sel === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId !== undefined) {
            return cur;
          }
          if (sel === 'button[data-skip-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.skipSpeciesId !== undefined) {
            return cur;
          }
          if (sel === 'button[data-reset-filters]' && cur.tagName === 'BUTTON' && cur.dataset.resetFilters !== undefined) {
            return cur;
          }
          if (
            sel === 'button[data-toggle-undiscovered]' &&
            cur.tagName === 'BUTTON' &&
            cur.dataset.toggleUndiscovered !== undefined
          ) {
            return cur;
          }
          cur = cur.parentNode;
        }
        return null;
      },
      querySelector(selector: string): MinimalMockElement | null {
        return el.querySelectorAll(selector)[0] ?? null;
      },
      querySelectorAll(selector: string): MinimalMockElement[] {
        const sel = selector.trim();
        return el.findAll((node) => {
          if (node === el) return false;
          if (sel === 'button[data-skip-species-id]') {
            return node.tagName === 'BUTTON' && node.dataset.skipSpeciesId !== undefined;
          }
          if (sel === 'button[data-toggle-undiscovered]') {
            return node.tagName === 'BUTTON' && node.dataset.toggleUndiscovered !== undefined;
          }
          return node.tagName === 'BUTTON' && !node.disabled;
        });
      },
      click(): void {
        const ev = {
          type: 'click',
          target: el,
          currentTarget: el,
          defaultPrevented: false,
          preventDefault() {
            this.defaultPrevented = true;
          },
          stopPropagation() {},
          stopImmediatePropagation() {},
        };
        let cur: MinimalMockElement | null = el;
        while (cur !== null) {
          for (const entry of [...cur.listeners]) {
            if (entry.type === 'click') entry.listener(ev);
          }
          cur = cur.parentNode;
        }
      },
      findAll(pred: (node: MinimalMockElement) => boolean): MinimalMockElement[] {
        const out: MinimalMockElement[] = [];
        const walk = (node: MinimalMockElement): void => {
          if (pred(node)) out.push(node);
          for (const child of node.children) walk(child);
        };
        walk(el);
        return out;
      },
    };
    return el;
  }

  function hasClassToken(el: MinimalMockElement, token: string): boolean {
    return el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  it('supports full open / filter switch / card switch / update / close / destroy without HTMLElement, Node, HTMLButtonElement, Element, window, classList, removeAttribute, or focus', () => {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of DOM_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    const host = createMinimalMockElement('div');
    const prevFocused = createMinimalMockElement('button');
    const minimalDoc = {
      activeElement: prevFocused as MinimalMockElement | null,
      createElement(tag: string): MinimalMockElement {
        return createMinimalMockElement(tag);
      },
    };

    try {
      // Delete/hide all global DOM constructors & window
      for (const key of DOM_KEYS) {
        Reflect.deleteProperty(globalThis, key);
      }
      Object.defineProperty(globalThis, 'document', {
        value: minimalDoc,
        configurable: true,
        writable: true,
      });

      expect(typeof (globalThis as Record<string, unknown>)['HTMLElement']).toBe('undefined');
      expect(typeof (globalThis as Record<string, unknown>)['Node']).toBe('undefined');
      expect(typeof (globalThis as Record<string, unknown>)['HTMLButtonElement']).toBe('undefined');
      expect(typeof (globalThis as Record<string, unknown>)['Element']).toBe('undefined');
      expect(typeof (globalThis as Record<string, unknown>)['window']).toBe('undefined');

      const probe = document.createElement('button') as unknown as MinimalMockElement;
      expect(probe.classList).toBeUndefined();
      expect(probe.removeAttribute).toBeUndefined();
      expect(probe.focus).toBeUndefined();

      let closedCount = 0;
      const modal = mountCodexModal(
        host as unknown as HTMLElement,
        () => {
          closedCount += 1;
        },
        { persistSkipState: false },
      );

      const echoEntry = makeSampleEntry({
        speciesId: 'p1_4_echo_beast',
        name: '幽羽兽',
        clan: 'echo',
        element: 'metal',
        discovered: true,
        boundCount: 0,
        floors: [1],
        habitatLabel: '第 1 层',
      });
      const sealEntry = makeSampleEntry({
        speciesId: 'p1_4_seal_beast',
        name: '石印兽',
        clan: 'seal',
        element: 'earth',
        discovered: true,
        boundCount: 0,
        floors: [2],
        habitatLabel: '第 2 层',
        skills: [
          {
            id: 'seal_guard',
            name: '石壁',
            trigger: 'active',
            costTag: '蓄力 1',
            rowTarget: 'front',
            description: '为自身施加护盾。',
          },
        ],
      });

      const initialCodex = makeSampleCodex({
        totalSpecies: 2,
        discoveredCount: 2,
        boundSpeciesCount: 0,
        completionPct: 0,
        entries: [echoEntry, sealEntry],
      });

      // 1. open(codex)
      expect(() => modal.open(initialCodex)).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      const backdrop = host.children[0]!;
      expect(backdrop.hidden).toBe(false);

      const initialCards = host.findAll((el) => hasClassToken(el, 'nc-codex-card'));
      expect(initialCards.map((c) => c.dataset.speciesId)).toEqual([
        'p1_4_echo_beast',
        'p1_4_seal_beast',
      ]);
      expect(hasClassToken(initialCards[0]!, 'nc-codex-card--selected')).toBe(true);
      expect(hasClassToken(initialCards[1]!, 'nc-codex-card--selected')).toBe(false);

      // 2. Click second card to switch selection in-place (exercises safeToggleClass + safeRemoveAttr)
      expect(() => initialCards[1]!.click()).not.toThrow();
      expect(hasClassToken(initialCards[0]!, 'nc-codex-card--selected')).toBe(false);
      expect(hasClassToken(initialCards[1]!, 'nc-codex-card--selected')).toBe(true);
      expect(host.findAll((el) => hasClassToken(el, 'nc-detail-name'))[0]?.textContent).toBe('石印兽');

      // 3. Switch clan filter -> 'echo'
      const clanAllBtn = host.findAll(
        (el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === 'all',
      )[0]!;
      const clanEchoBtn = host.findAll(
        (el) => el.dataset.filterKind === 'clan' && el.dataset.filterValue === 'echo',
      )[0]!;
      expect(hasClassToken(clanAllBtn, 'nc-filter-chip--active')).toBe(true);
      expect(hasClassToken(clanEchoBtn, 'nc-filter-chip--active')).toBe(false);

      expect(() => clanEchoBtn.click()).not.toThrow();
      expect(hasClassToken(clanAllBtn, 'nc-filter-chip--active')).toBe(false);
      expect(hasClassToken(clanEchoBtn, 'nc-filter-chip--active')).toBe(true);
      expect(clanEchoBtn.getAttribute('aria-pressed')).toBe('true');
      expect(clanAllBtn.getAttribute('aria-pressed')).toBe('false');

      const echoOnlyCards = host.findAll((el) => hasClassToken(el, 'nc-codex-card'));
      expect(echoOnlyCards.map((c) => c.dataset.speciesId)).toEqual(['p1_4_echo_beast']);

      // Switch clan filter back to 'all' and toggle weakness filter
      expect(() => clanAllBtn.click()).not.toThrow();
      const weaknessBtn = host.findAll((el) => hasClassToken(el, 'nc-codex-weakness-chip'))[0]!;
      expect(() => weaknessBtn.click()).not.toThrow();
      expect(hasClassToken(weaknessBtn, 'nc-filter-chip--active')).toBe(true);
      expect(
        host.findAll((el) => hasClassToken(el, 'nc-codex-card')).map((c) => c.dataset.speciesId),
      ).toEqual(['p1_4_echo_beast']);
      expect(() => weaknessBtn.click()).not.toThrow();
      expect(hasClassToken(weaknessBtn, 'nc-filter-chip--active')).toBe(false);

      // 4. update(codex) — updates echoEntry to boundCount: 1 while reusing cached sealEntry
      const updatedCodex = makeSampleCodex({
        totalSpecies: 2,
        discoveredCount: 2,
        boundSpeciesCount: 1,
        completionPct: 50,
        entries: [{ ...echoEntry, boundCount: 1 }, sealEntry],
      });
      expect(() => modal.update(updatedCodex)).not.toThrow();
      expect(host.findAll((el) => el.textContent === '1/2').length).toBeGreaterThan(0);

      // 5. close()
      expect(() => modal.close()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(closedCount).toBe(1);

      // 6. destroy()
      expect(() => modal.destroy()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(host.children.length).toBe(0);
    } finally {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  });

  it('handles keyboard shortcuts (ArrowRight, /, Tab, Escape) when window exists but HTMLElement, Node, HTMLButtonElement, Element, classList, removeAttribute, and focus are absent', () => {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of DOM_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    const host = createMinimalMockElement('div');
    const winListeners: Array<{
      readonly type: string;
      readonly listener: (ev: unknown) => void;
      readonly capture: boolean;
    }> = [];
    const minimalDoc = {
      activeElement: null as MinimalMockElement | null,
      createElement(tag: string): MinimalMockElement {
        return createMinimalMockElement(tag);
      },
    };
    const minimalWin = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
        winListeners.push({ type, listener, capture: Boolean(capture) });
      },
      removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
        const cap = Boolean(capture);
        const idx = winListeners.findIndex(
          (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
        );
        if (idx >= 0) winListeners.splice(idx, 1);
      },
    };

    try {
      for (const key of DOM_KEYS) {
        Reflect.deleteProperty(globalThis, key);
      }
      Object.defineProperty(globalThis, 'document', {
        value: minimalDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: minimalWin,
        configurable: true,
        writable: true,
      });

      const modal = mountCodexModal(host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });
      try {
        modal.open(
          makeSampleCodex({
            entries: [
              makeSampleEntry({ speciesId: 'kb_a', name: '甲兽', discovered: true }),
              makeSampleEntry({ speciesId: 'kb_b', name: '乙兽', discovered: true }),
            ],
          }),
        );

        const dispatchKey = (key: string): void => {
          const ev = {
            key,
            altKey: false,
            ctrlKey: false,
            metaKey: false,
            shiftKey: false,
            repeat: false,
            isComposing: false,
            defaultPrevented: false,
            target: host,
            preventDefault() {
              this.defaultPrevented = true;
            },
            stopPropagation() {},
            stopImmediatePropagation() {},
          };
          for (const entry of [...winListeners]) {
            if (entry.type === 'keydown') entry.listener(ev);
          }
        };

        expect(() => dispatchKey('ArrowRight')).not.toThrow();
        expect(host.findAll((el) => hasClassToken(el, 'nc-detail-name'))[0]?.textContent).toBe('乙兽');
        expect(() => dispatchKey('/')).not.toThrow();
        expect(() => dispatchKey('Tab')).not.toThrow();
        expect(() => dispatchKey('Escape')).not.toThrow();
        expect(modal.isOpen()).toBe(false);
      } finally {
        modal.destroy();
      }
      expect(winListeners.length).toBe(0);
    } finally {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  });

  it('[313fcf15 P2-2 / P2-3] survives bare mock DOM lacking setAttribute & replaceChildren and drains grid/detail children on re-render and destroy', () => {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of DOM_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      value: string;
      placeholder: string;
      className: string;
      textContent: string;
      width: number;
      height: number;
      parentNode: BareEl | null;
      readonly dataset: Record<string, string | undefined>;
      readonly children: BareEl[];
      appendChild(child: BareEl): BareEl;
      removeChild(child: BareEl): BareEl;
      addEventListener(): void;
      removeEventListener(): void;
      findByClass(cls: string): BareEl | null;
    }

    const createBareEl = (tag: string): BareEl => {
      const el: BareEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        value: '',
        placeholder: '',
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        dataset: {},
        children: [],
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
        addEventListener() {},
        removeEventListener() {},
        findByClass(cls: string): BareEl | null {
          if (el.className.split(/\s+/).includes(cls)) return el;
          for (const c of el.children) {
            const f = c.findByClass(cls);
            if (f) return f;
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
          addEventListener() {},
          removeEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const modal = mountCodexModal(host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });
      const codexA = makeSampleCodex({
        totalSpecies: 2,
        discoveredCount: 2,
        boundSpeciesCount: 1,
        entries: [
          makeSampleEntry({ speciesId: 'bare_a', name: '甲兽', discovered: true, boundCount: 1 }),
          makeSampleEntry({ speciesId: 'bare_b', name: '乙兽', discovered: true, boundCount: 0 }),
        ],
      });
      const codexB = makeSampleCodex({
        totalSpecies: 1,
        discoveredCount: 1,
        boundSpeciesCount: 1,
        entries: [
          makeSampleEntry({ speciesId: 'bare_a', name: '甲兽', discovered: true, boundCount: 2 }),
        ],
      });

      expect(() => modal.open(codexA)).not.toThrow();
      const gridEl = host.findByClass('nc-codex-grid-pane')!.children[0]!;
      const detailEl = host.findByClass('nc-codex-detail-pane')!;
      const detailCountAfterA = detailEl.children.length;
      const gridCountAfterA = gridEl.children.length;
      expect(detailCountAfterA).toBeGreaterThan(0);
      expect(gridCountAfterA).toBeGreaterThan(0);

      expect(() => modal.update(codexB)).not.toThrow();
      // Without draining via removeChild, children would accumulate instead of being replaced
      expect(detailEl.children.length).toBeLessThanOrEqual(detailCountAfterA + 1);
      expect(gridEl.children.length).toBe(1);

      expect(() => modal.destroy()).not.toThrow();
      expect(gridEl.children.length).toBe(0);
      expect(detailEl.children.length).toBe(0);
      expect(host.children.length).toBe(0);
    } finally {
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    }
  });
});
