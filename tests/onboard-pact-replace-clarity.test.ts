import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  mountPactReplaceModal,
  resolvePactReplaceGuidanceNote,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Copy Hygiene & Typography Budget Helpers
// =============================================================================

const MODERN_SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENGLISH_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_HP_PACT_RE =
  /(?:压低敌兽血量|血量压低|压低血量|压血增契|血量越低.{0,4}结契|残血.{0,4}结契率|气血越低.{0,4}结契)/;

function approxCjkUnits(line: string): number {
  let units = 0;
  for (const ch of line) {
    units += ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
  }
  return units;
}

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} must contain zero forbidden terms`).toBeNull();
  expect(text, `${label} must contain zero modern slang`).not.toMatch(MODERN_SLANG_RE);
  expect(ENGLISH_STAT_RE.test(text), `${label} must contain zero English stat abbrevs`).toBe(false);
  expect(text, `${label} must contain zero false HP-pact claims`).not.toMatch(FALSE_HP_PACT_RE);
  expect(text, `${label} must not contain Western star ★`).not.toContain('★');
  expect(text, `${label} must not leak undefined`).not.toContain('undefined');
  expect(text, `${label} must not leak NaN`).not.toContain('NaN');
  expect(text, `${label} must not leak Infinity`).not.toContain('Infinity');
}

// =============================================================================
// Headless DOM Harness with Focus, Bubbling Clicks & Capture KeyDown Tracking
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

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
  private _textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];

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
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((child) => child.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
      child.isConnected = false;
    }
    this.children.length = 0;
  }

  public appendChild<T extends StubElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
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
    for (const child of this.children) {
      child.parentNode = null;
      child.isConnected = false;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public getAttributeNames(): string[] {
    return Array.from(this.attributes.keys());
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((entry) => entry.type === type && entry.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public click(): void {
    if (this.disabled) {
      return;
    }
    let cur: StubNode | null = this;
    while (cur instanceof StubElement) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === 'click') {
          entry.listener({ target: this });
        }
      }
      cur = cur.parentNode;
    }
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) {
      doc.activeElement = this;
    }
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) {
      doc.activeElement = null;
    }
  }

  public getContext(): null {
    return null;
  }

  public closest(selector: string): StubElement | null {
    let cur: StubNode | null = this;
    while (cur instanceof StubElement) {
      if (
        selector === 'button[data-slot-index]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.slotIndex !== undefined
      ) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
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

interface DomHarness {
  readonly host: StubElement;
  readonly doc: { activeElement: unknown };
  readonly windowListeners: WindowListenerEntry[];
  dispatchKeyDown(init: {
    code: string;
    key?: string;
    repeat?: boolean;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    target?: unknown;
  }): {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  restore(): void;
}

function installDomHarness(): DomHarness {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div');
  const windowListeners: WindowListenerEntry[] = [];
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
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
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

  return {
    host,
    doc,
    windowListeners,
    dispatchKeyDown(init) {
      let defaultPrevented = false;
      let propagationStopped = false;
      let immediatePropagationStopped = false;
      const ev = {
        code: init.code,
        key: init.key ?? init.code,
        repeat: init.repeat ?? false,
        shiftKey: init.shiftKey ?? false,
        ctrlKey: init.ctrlKey ?? false,
        metaKey: init.metaKey ?? false,
        altKey: init.altKey ?? false,
        target: init.target ?? doc.activeElement ?? host,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
        stopImmediatePropagation() {
          immediatePropagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediatePropagationStopped) break;
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented, propagationStopped, immediatePropagationStopped };
    },
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

let activeHarness: DomHarness | null = null;
afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

// =============================================================================
// Fixture Builders
// =============================================================================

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
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 78,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function makeStarterSlots(): readonly PactReplaceSlotOption[] {
  return [
    {
      slotIndex: 0,
      unit: makeUnit({
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'water',
        isActive: true,
        hp: 72,
        maxHp: 78,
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
        hp: 84,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeUnit({
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        hp: 40,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
}

function makeFirstNightRequest(overrides?: Partial<PactReplaceRequest>): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    slots: makeStarterSlots(),
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

// =============================================================================
// 1. Pure Helper: resolvePactReplaceGuidanceNote
// =============================================================================

describe('resolvePactReplaceGuidanceNote: first-night clarity across all request states', () => {
  it('returns crisp 1-sentence permanent-Codex & [0] keep-squad reassurance for new species with replaceable slot', () => {
    const req = makeFirstNightRequest({ targetAlreadyInCodex: false, recommendedSlotIndex: 2 });
    const note = resolvePactReplaceGuidanceNote(req);

    expect(note).toContain('换位仅调整本局阵容');
    expect(note).toContain('已入谱异兽永久保留');
    expect(note).toContain('[0]');
    expect(note).toContain('留当前三兽');
    expect(note).toContain('永久收录新种');
    expect(note).toContain('共鸣');
    expect(approxCjkUnits(note)).toBeLessThanOrEqual(54);
    assertCleanPlayerCopy(note, 'new-species guidance note');
  });

  it('clarifies already-in-Codex targets replace purely for this run squad/affixes while keeping permanent Codex & [0] option', () => {
    const req = makeFirstNightRequest({ targetAlreadyInCodex: true, recommendedSlotIndex: 2 });
    const note = resolvePactReplaceGuidanceNote(req);

    expect(note).toContain('已入兽谱');
    expect(note).toContain('本局战阵与词条');
    expect(note).toContain('原入谱永久保留');
    expect(note).toContain('[0]');
    expect(note).toContain('留当前三兽');
    expect(approxCjkUnits(note)).toBeLessThanOrEqual(54);
    assertCleanPlayerCopy(note, 'already-bound guidance note');
  });

  it('provides non-guessing general Codex reassurance when targetAlreadyInCodex is omitted', () => {
    const req = makeFirstNightRequest();
    delete (req as { targetAlreadyInCodex?: boolean }).targetAlreadyInCodex;
    const note = resolvePactReplaceGuidanceNote(req);

    expect(note).toContain('换位仅调整本局阵容');
    expect(note).toContain('已入谱异兽永久保留');
    expect(note).toContain('[0]');
    expect(note).not.toContain('新种');
    expect(note).not.toContain('已入兽谱');
    expect(approxCjkUnits(note)).toBeLessThanOrEqual(54);
    assertCleanPlayerCopy(note, 'general guidance note');
  });

  it('preserves duplicate-species and no-replaceable-slot [0] recommendation copy (and enriches when targetAlreadyInCodex === false)', () => {
    const dupBound = makeFirstNightRequest({
      targetName: '檐鸣兽',
      targetSpeciesId: 'echo_eave',
      targetClan: 'echo',
      targetElement: 'water',
      targetAlreadyInCodex: true,
      recommendedSlotIndex: -1,
    });
    const dupBoundNote = resolvePactReplaceGuidanceNote(dupBound);
    expect(dupBoundNote).toBe('◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位');
    assertCleanPlayerCopy(dupBoundNote, 'duplicate-bound note');

    const dupNew = makeFirstNightRequest({
      targetName: '檐鸣兽',
      targetSpeciesId: 'echo_eave',
      targetAlreadyInCodex: false,
      recommendedSlotIndex: -1,
    });
    const dupNewNote = resolvePactReplaceGuidanceNote(dupNew);
    expect(dupNewNote).toContain('◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位');
    expect(dupNewNote).toContain('永久收录新种');
    expect(dupNewNote).toContain('共鸣');
    expect(approxCjkUnits(dupNewNote)).toBeLessThanOrEqual(54);
    assertCleanPlayerCopy(dupNewNote, 'duplicate-new note');

    const noReplaceableBound = makeFirstNightRequest({
      targetAlreadyInCodex: true,
      recommendedSlotIndex: -1,
    });
    expect(resolvePactReplaceGuidanceNote(noReplaceableBound)).toBe(
      '◆ 当前无建议替换席位，推荐 [0] 仅结契入谱',
    );

    const noReplaceableNew = makeFirstNightRequest({
      targetAlreadyInCodex: false,
      slots: [makeStarterSlots()[0]!],
      recommendedSlotIndex: undefined,
    });
    const noReplaceableNewNote = resolvePactReplaceGuidanceNote(noReplaceableNew);
    expect(noReplaceableNewNote).toContain('◆ 当前无建议替换席位，推荐 [0] 仅结契入谱');
    expect(noReplaceableNewNote).toContain('永久收录新种');
    expect(approxCjkUnits(noReplaceableNewNote)).toBeLessThanOrEqual(54);
    assertCleanPlayerCopy(noReplaceableNewNote, 'no-replaceable-new note');
  });

  it('returns empty string safely for null, undefined, array, or primitive requests', () => {
    for (const invalid of [null, undefined, [], 'bad', 42, true]) {
      expect(
        resolvePactReplaceGuidanceNote(invalid as unknown as PactReplaceRequest),
      ).toBe('');
    }
  });
});

// =============================================================================
// 2. Mounted Modal Rendering, Mutual Exclusion & Mode Transitions
// =============================================================================

describe('PactReplaceModal first-night clarity DOM presentation & non-breaking contracts', () => {
  it('shows .nc-pact-replace-guidance on new-species & already-bound normal pacts while keeping .nc-pact-replace-recommend-note hidden, and switches cleanly to recommend-note for [0] recommendations', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });

    try {
      // 1. Brand-new player's first full-party pact (new species, replaceable bench slot 2)
      const firstReq = makeFirstNightRequest({ targetAlreadyInCodex: false, recommendedSlotIndex: 2 });
      modal.open(firstReq);

      const guidance = activeHarness.host.findByClass('nc-pact-replace-guidance')!;
      const recommendNote = activeHarness.host.findByClass('nc-pact-replace-recommend-note')!;
      const codexBtn = activeHarness.host.findByClass('nc-pact-replace-codex-btn')!;
      const codexBadge = activeHarness.host.findByClass('nc-pact-replace-codex-badge')!;
      const footerHint = activeHarness.host.findByClass('nc-pact-replace-hint')!;

      expect(guidance).not.toBeNull();
      expect(guidance.hidden).toBe(false);
      expect(guidance.dataset.guidanceTone).toBe('new-species');
      expect(guidance.classList.contains('nc-pact-replace-guidance--new-species')).toBe(true);
      expect(guidance.classList.contains('nc-pact-replace-guidance--general')).toBe(false);
      expect(guidance.textContent).toBe(resolvePactReplaceGuidanceNote(firstReq));
      expect(guidance.style.background).toBeUndefined();
      expect(guidance.style.border).toBeUndefined();
      expect(guidance.style.padding).toBeUndefined();
      expect(guidance.style.fontSize).toBeUndefined();
      expect(Object.keys(guidance.style)).toHaveLength(0);
      assertCleanPlayerCopy(guidance.textContent, 'mounted new-species guidance');

      // Existing R53/R63 contract preserved 100%: recommendNote stays hidden on normal slot recommendations
      expect(recommendNote.hidden).toBe(true);
      expect(recommendNote.textContent).toBe('');

      // Locked button & footer hint copy preserved 100%, with enriched new-species tooltips
      expect(codexBtn.textContent).toBe('[0] 仅结契入谱（保留当前三兽）');
      expect(codexBtn.title).toContain('永久收录新种进兽谱并计入共鸣');
      expect(codexBtn.title).toContain('[Shift+P]');
      expect(codexBtn.title).toContain('跳过本窗直接仅入谱');
      expect(codexBadge.textContent).toBe('✦ 新种未入谱');
      expect(codexBadge.title).toContain('按 [0] 仅入谱');
      expect(footerHint.textContent).toBe(
        '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
      );
      expect(footerHint.textContent.length).toBe(34);

      // 2. Reopen on already-in-Codex target -> switches tone & copy without showing recommendNote
      const boundReq = makeFirstNightRequest({ targetAlreadyInCodex: true, recommendedSlotIndex: 2 });
      modal.open(boundReq);
      expect(guidance.hidden).toBe(false);
      expect(guidance.dataset.guidanceTone).toBe('already-bound');
      expect(guidance.classList.contains('nc-pact-replace-guidance--general')).toBe(true);
      expect(guidance.classList.contains('nc-pact-replace-guidance--new-species')).toBe(false);
      expect(guidance.textContent).toBe(resolvePactReplaceGuidanceNote(boundReq));
      expect(Object.keys(guidance.style)).toHaveLength(0);
      expect(recommendNote.hidden).toBe(true);
      expect(codexBtn.title).toContain('该异兽已入兽谱');
      expect(codexBtn.title).toContain('[Shift+P]');
      assertCleanPlayerCopy(codexBtn.title, 'bound codexOnlyBtn title');

      // 3. Reopen on duplicate active species (recommendedSlotIndex: -1) -> hides guidanceEl & shows recommendNoteEl
      const dupReq = makeFirstNightRequest({
        targetName: '檐鸣兽',
        targetSpeciesId: 'echo_eave',
        targetClan: 'echo',
        targetElement: 'water',
        targetAlreadyInCodex: true,
        recommendedSlotIndex: -1,
      });
      modal.open(dupReq);
      expect(guidance.hidden).toBe(true);
      expect(guidance.textContent).toBe('');
      expect(guidance.dataset.guidanceTone).toBeUndefined();
      expect(guidance.classList.contains('nc-pact-replace-guidance--new-species')).toBe(false);
      expect(guidance.classList.contains('nc-pact-replace-guidance--general')).toBe(false);
      expect(recommendNote.hidden).toBe(false);
      expect(recommendNote.textContent).toBe('◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位');
      expect(codexBtn.classList.contains('nc-pact-replace-codex-btn--recommended')).toBe(true);
      expect(activeHarness.doc.activeElement).toBe(codexBtn);

      // 4. Close resets both guidance & recommend note cleanly
      modal.close();
      expect(modal.isOpen()).toBe(false);
      expect(guidance.hidden).toBe(true);
      expect(guidance.textContent).toBe('');
      expect(guidance.classList.contains('nc-pact-replace-guidance--new-species')).toBe(false);
      expect(guidance.classList.contains('nc-pact-replace-guidance--general')).toBe(false);
      expect(recommendNote.hidden).toBe(true);
      expect(recommendNote.textContent).toBe('');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. Keyboard, Click, Focus-Trap & Focus-Restore Interactions
// =============================================================================

describe('PactReplaceModal keyboard, click, focus-trap & focus-restore parity', () => {
  it('supports [1]/[2]/[3], [0], [Enter], [P], [Shift+P], [Esc], Tab/Arrow focus-trap, nested clicks, and restores trigger focus', () => {
    activeHarness = installDomHarness();
    const triggerBtn = new StubButtonElement();
    activeHarness.host.appendChild(triggerBtn);
    triggerBtn.focus();

    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const onUiSound = vi.fn();

    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
      onUiSound,
    });

    const req = makeFirstNightRequest({ targetIndex: 1, recommendedSlotIndex: 2 });

    try {
      // Open moves focus to recommended slot 2; [Esc] cancels and restores triggerBtn focus
      modal.open(req);
      const slots = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      const codexBtn = activeHarness.host.findByClass('nc-pact-replace-codex-btn')!;
      const cancelBtn = activeHarness.host.findByClass('nc-pact-replace-cancel')!;
      expect(activeHarness.doc.activeElement).toBe(slots[2]);
      expect(slots[0]!.disabled).toBe(true);
      expect(slots[0]!.getAttribute('aria-disabled')).toBe('true');

      // Pressing [1] on disabled living active plays focus cue without closing
      activeHarness.dispatchKeyDown({ code: 'Digit1', key: '1' });
      expect(onSelectSlot).not.toHaveBeenCalled();
      expect(onUiSound).toHaveBeenLastCalledWith('focus');
      expect(modal.isOpen()).toBe(true);

      // Tab wraps across exact 4 focusables: slot1 -> slot2 -> codexBtn -> cancelBtn -> slot1
      cancelBtn.focus();
      const tabWrap = activeHarness.dispatchKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
      expect(tabWrap.defaultPrevented).toBe(true);
      expect(activeHarness.doc.activeElement).toBe(slots[1]);

      const shiftTabWrap = activeHarness.dispatchKeyDown({
        code: 'Tab',
        key: 'Tab',
        shiftKey: true,
      });
      expect(shiftTabWrap.defaultPrevented).toBe(true);
      expect(activeHarness.doc.activeElement).toBe(cancelBtn);

      // ArrowRight wraps cancelBtn -> slots[1] and plays focus cue
      const soundCallsBeforeArrow = onUiSound.mock.calls.length;
      activeHarness.dispatchKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
      expect(activeHarness.doc.activeElement).toBe(slots[1]);
      expect(onUiSound).toHaveBeenCalledTimes(soundCallsBeforeArrow + 1);
      expect(onUiSound).toHaveBeenLastCalledWith('focus');

      // Escape cancels and restores focus to triggerBtn
      activeHarness.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(modal.isOpen()).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press [2] -> confirms bench slot 1 and restores focus
      modal.open(req);
      const digit2Res = activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
      expect(digit2Res.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 1);
      expect(onUiSound).toHaveBeenLastCalledWith('confirm');
      expect(modal.isOpen()).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press [3] -> confirms bench slot 2 and restores focus
      modal.open(req);
      const digit3Res = activeHarness.dispatchKeyDown({ code: 'Digit3', key: '3' });
      expect(digit3Res.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
      expect(onUiSound).toHaveBeenLastCalledWith('confirm');
      expect(modal.isOpen()).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press [Enter] -> confirms focused/recommended slot 2 and restores focus
      modal.open(req);
      const enterRes = activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
      expect(enterRes.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
      expect(onUiSound).toHaveBeenLastCalledWith('confirm');
      expect(modal.isOpen()).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press plain [P] -> confirms recommended slot 2 and restores focus
      modal.open(req);
      const plainPRes = activeHarness.dispatchKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      expect(plainPRes.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
      expect(onUiSound).toHaveBeenLastCalledWith('confirm');
      expect(modal.isOpen()).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press [0] -> confirms codex-only (-1) and restores focus
      modal.open(req);
      activeHarness.dispatchKeyDown({ code: 'Digit0', key: '0' });
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(onUiSound).toHaveBeenLastCalledWith('confirm');
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & press [Shift+P] -> confirms codex-only (-1) even when bench slot 2 is recommended
      modal.open(req);
      activeHarness.dispatchKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & click nested <strong> name inside slot 1 button -> confirms slot 1
      modal.open(req);
      const freshSlots = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      const slot1NameEl = freshSlots[1]!.findByClass('nc-pact-replace-name')!;
      slot1NameEl.click();
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 1);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & click codexOnlyBtn -> confirms -1
      modal.open(req);
      codexBtn.click();
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);

      // Reopen & click backdrop directly -> cancels cleanly
      modal.open(req);
      const backdrop = activeHarness.host.findByClass('nc-pact-replace-backdrop')!;
      backdrop.click();
      expect(onCancel).toHaveBeenCalledTimes(2);
      expect(activeHarness.doc.activeElement).toBe(triggerBtn);
    } finally {
      modal.destroy();
    }

    expect(activeHarness.windowListeners).toHaveLength(0);
    expect(activeHarness.host.children).toHaveLength(1); // only triggerBtn remains
  });
});

// =============================================================================
// 4. Malformed / Null / Sparse / NaN / Infinity Boundary Hardening
// =============================================================================

describe('PactReplaceModal malformed, null, sparse & NaN/Infinity boundary hardening', () => {
  it('safely ignores open(null/undefined/array/primitive) without throwing or opening modal', () => {
    activeHarness = installDomHarness();
    const triggerBtn = new StubButtonElement();
    activeHarness.host.appendChild(triggerBtn);
    triggerBtn.focus();

    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    try {
      for (const badReq of [null, undefined, [], 'bad', 0, false]) {
        expect(() => modal.open(badReq as unknown as PactReplaceRequest)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(activeHarness.doc.activeElement).toBe(triggerBtn);
      }
    } finally {
      modal.destroy();
    }
  });

  it('survives sparse slots [null, validSlot, badSlotIndex], non-string targetName/unit.name, and NaN/Infinity stats & chancePct', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
    });

    const validBench = makeUnit({
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      clan: 'corrode',
      element: 'wood',
      hp: Number.NaN,
      maxHp: Number.NaN,
      shield: Number.POSITIVE_INFINITY,
    });
    const nonStringNameUnit = makeUnit({
      speciesId: 'ember_candle',
      name: 999 as unknown as string,
      clan: 'ember',
      element: 'fire',
      hp: Number.POSITIVE_INFINITY,
      maxHp: 84,
      shield: Number.NaN,
    });

    try {
      // Case A: sparse slots + non-string names + NaN/Infinity numbers + all-NaN targetBaseStats on known species
      const malformedReq = {
        targetIndex: Number.NaN,
        targetName: null,
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        targetAlreadyInCodex: false,
        targetBaseStats: {
          maxHp: Number.NaN,
          atk: Number.POSITIVE_INFINITY,
          def: Number.NEGATIVE_INFINITY,
          spd: Number.NaN,
        },
        chancePct: Number.NaN,
        slots: [
          null,
          { slotIndex: 1, unit: validBench, isLivingActive: false, isRecommended: false },
          { slotIndex: Number.NaN, unit: nonStringNameUnit, isLivingActive: false, isRecommended: true },
          { slotIndex: 3, unit: nonStringNameUnit, isLivingActive: false, isRecommended: false },
        ],
      } as unknown as PactReplaceRequest;

      expect(() => modal.open(malformedReq)).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      const title = activeHarness.host.findByClass('nc-pact-replace-title')!;
      expect(title.textContent).toBe('满编结契 · 选择替换位（目标：「未知异兽」 0%）');

      // All-NaN targetBaseStats on known species falls back to CONTENT_PACK seal_stele stats
      const stele = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
      const statsText = activeHarness.host.findByClass('nc-pact-replace-target-stats-text')!;
      expect(statsText.hidden).toBe(false);
      expect(statsText.textContent).toBe(
        `定位：叠印·厚盾 · 气血 ${stele.baseStats.maxHp} · 攻 ${stele.baseStats.atk} · 防 ${stele.baseStats.def} · 速 ${stele.baseStats.spd}`,
      );

      // Only the 2 renderable slots (slotIndex 1 & slotIndex 3) are rendered; null & NaN slotIndex skipped
      const slotBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(slotBtns).toHaveLength(2);
      // [#6b] displayIdx=1 renders positional [2]; displayIdx=3 omits phantom unreachable [4] badge
      expect(slotBtns[0]!.findByClass('nc-pact-replace-key')?.textContent).toBe('[2]');
      expect(slotBtns[1]!.findByClass('nc-pact-replace-key')).toBeNull();
      expect(slotBtns[1]!.textContent).not.toContain('[4]');
      // Slot 1 had hp: NaN -> treated consistently as fainted (已力竭 0/1)
      expect(slotBtns[0]!.textContent).toContain('已力竭');
      expect(slotBtns[0]!.textContent).toContain('0/1');
      // Slot 3 had non-string name & hp: Infinity -> falls back cleanly to 未知异兽 & 84/84
      expect(slotBtns[1]!.textContent).toContain('未知异兽');
      expect(slotBtns[1]!.textContent).toContain('气血 84/84');
      expect(slotBtns[1]!.getAttribute('aria-label')).toContain('未知异兽');

      // Whole rendered DOM must NEVER leak undefined, null, NaN, Infinity, or [object Object]
      const renderedText = activeHarness.host.textContent;
      expect(renderedText).not.toContain('undefined');
      expect(renderedText).not.toContain('null');
      expect(renderedText).not.toContain('NaN');
      expect(renderedText).not.toContain('Infinity');
      expect(renderedText).not.toContain('[object Object]');

      // Digit1 (null hole) and Digit3 (NaN slotIndex hole) are safe no-ops; Digit2 selects slot 1 with safe targetIndex 0
      expect(() => activeHarness!.dispatchKeyDown({ code: 'Digit1', key: '1' })).not.toThrow();
      expect(() => activeHarness!.dispatchKeyDown({ code: 'Digit3', key: '3' })).not.toThrow();
      expect(onSelectSlot).not.toHaveBeenCalled();

      activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // Case B: all-NaN targetBaseStats on unknown species omits bogus stats cleanly (no fake 1/1/0/1)
      const unknownBadStatsReq = {
        targetIndex: -5,
        targetName: '   ',
        targetSpeciesId: 'unknown_species_abc',
        targetBaseStats: {
          maxHp: Number.NaN,
          atk: Number.NaN,
          def: Number.NaN,
          spd: Number.NaN,
        },
        chancePct: Number.POSITIVE_INFINITY,
        slots: null,
      } as unknown as PactReplaceRequest;

      expect(() => modal.open(unknownBadStatsReq)).not.toThrow();
      expect(statsText.hidden).toBe(true);
      expect(activeHarness.host.findByClass('nc-pact-replace-target-stats')!.hidden).toBe(true);
      expect(title.textContent).toBe('满编结契 · 选择替换位（目标：「未知异兽」 0%）');

      // With slots: null, [0] still confirms (safe targetIndex 0, -1)
      activeHarness.dispatchKeyDown({ code: 'Digit0', key: '0' });
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, -1);

      // Case C: partially finite targetBaseStats keeps valid numbers and replaces NaN/Infinity safely
      const partialStatsReq = makeFirstNightRequest({
        targetSpeciesId: 'seal_stele',
        targetBaseStats: {
          maxHp: 96,
          atk: Number.NaN,
          def: 17,
          spd: Number.POSITIVE_INFINITY,
        },
        chancePct: 145,
      });
      modal.open(partialStatsReq);
      expect(title.textContent).toContain('100%');
      expect(statsText.textContent).toBe(
        `定位：叠印·厚盾 · 气血 96 · 攻 ${stele.baseStats.atk} · 防 17 · 速 ${stele.baseStats.spd}`,
      );
    } finally {
      modal.destroy();
    }
  });

  it('[#6a] unknown species emits ONLY individually valid finite stats and hides stats bar when none are valid (never fabricating 1/1/0/1)', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    try {
      // Partial valid finite stats on unknown species: only maxHp (96) and def (17) are valid
      modal.open({
        targetIndex: 0,
        targetName: '玄影兽',
        targetSpeciesId: 'unknown_species_partial',
        targetBaseStats: {
          maxHp: 96,
          atk: Number.NaN,
          def: 17,
          spd: Number.POSITIVE_INFINITY,
        },
        chancePct: 62,
        slots: makeStarterSlots(),
        recommendedSlotIndex: 2,
      });
      const statsBar = activeHarness.host.findByClass('nc-pact-replace-target-stats')!;
      const statsText = activeHarness.host.findByClass('nc-pact-replace-target-stats-text')!;
      expect(statsBar.hidden).toBe(false);
      expect(statsText.hidden).toBe(false);
      expect(statsText.textContent).toBe('气血 96 · 防 17');
      expect(statsText.textContent).not.toContain('攻 1');
      expect(statsText.textContent).not.toContain('速 1');
      assertCleanPlayerCopy(statsText.textContent, 'unknown species partial stats');

      // All invalid / below-minimum stats on unknown species: hides stats bar cleanly
      for (const invalidStats of [
        { maxHp: -5, atk: Number.NaN, def: Number.NaN, spd: Number.NaN },
        { maxHp: 0, atk: 0.4, def: -1, spd: 0 },
      ]) {
        modal.open({
          targetIndex: 0,
          targetName: '玄影兽',
          targetSpeciesId: 'unknown_species_invalid',
          targetBaseStats: invalidStats,
          chancePct: 50,
          slots: makeStarterSlots(),
          recommendedSlotIndex: 2,
        });
        expect(statsText.hidden).toBe(true);
        expect(statsText.textContent).toBe('');
        expect(statsBar.hidden).toBe(true);
      }

      // Single valid zero def (def >= 0 is valid) emits ONLY 防 0
      modal.open({
        targetIndex: 0,
        targetName: '玄影兽',
        targetSpeciesId: 'unknown_species_zero_def',
        targetBaseStats: {
          maxHp: -10,
          atk: Number.NaN,
          def: 0,
          spd: Number.NEGATIVE_INFINITY,
        },
        chancePct: 55,
        slots: makeStarterSlots(),
        recommendedSlotIndex: 2,
      });
      expect(statsBar.hidden).toBe(false);
      expect(statsText.hidden).toBe(false);
      expect(statsText.textContent).toBe('防 0');

      // Known species with negative/NaN stats still falls back to exact CONTENT_PACK speciesPreview
      const stele = CONTENT_PACK.species.find((s) => s.id === 'seal_stele')!;
      modal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        targetBaseStats: {
          maxHp: -5,
          atk: Number.NaN,
          def: -2,
          spd: 0,
        },
        chancePct: 70,
        slots: makeStarterSlots(),
        recommendedSlotIndex: 2,
      });
      expect(statsText.textContent).toBe(
        `定位：叠印·厚盾 · 气血 ${stele.baseStats.maxHp} · 攻 ${stele.baseStats.atk} · 防 ${stele.baseStats.def} · 速 ${stele.baseStats.spd}`,
      );
    } finally {
      modal.destroy();
    }
  });

  it('[#6b] omits phantom [4] hotkey badge for displayIdx >= 3 on both sparse and 4-valid-slot arrays while preserving positional Digit1..Digit3 and click/Enter reachability', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
    });

    const fourthUnit = makeUnit({
      speciesId: 'seal_stele',
      name: '碑印兽',
      clan: 'seal',
      element: 'earth',
      row: 'back',
      hp: 66,
      maxHp: 104,
    });

    try {
      // Case 1: Sparse 4-slot array [null, slot1, NaN-slot, slot3]
      const sparseFourReq = {
        targetIndex: 1,
        targetName: '雾狐',
        targetSpeciesId: 'echo_eave',
        chancePct: 64,
        slots: [
          null,
          makeStarterSlots()[1]!,
          { slotIndex: Number.NaN, unit: fourthUnit, isLivingActive: false, isRecommended: false },
          { slotIndex: 3, unit: fourthUnit, isLivingActive: false, isRecommended: false },
        ],
      } as unknown as PactReplaceRequest;
      modal.open(sparseFourReq);

      const sparseBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(sparseBtns).toHaveLength(2);
      expect(sparseBtns[0]!.findByClass('nc-pact-replace-key')?.textContent).toBe('[2]');
      expect(sparseBtns[1]!.findByClass('nc-pact-replace-key')).toBeNull();
      expect(activeHarness.host.textContent).not.toContain('[4]');

      // Digit1 (null hole) and Digit3 (NaN hole) are safe no-ops
      activeHarness.dispatchKeyDown({ code: 'Digit1', key: '1' });
      activeHarness.dispatchKeyDown({ code: 'Digit3', key: '3' });
      expect(onSelectSlot).not.toHaveBeenCalled();

      // Digit2 selects positional slot1 (slotIndex 1)
      activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 1);

      // Reopen: slot3 (displayIdx=3, no [4] badge) remains selectable via click and keyboard focus+Enter
      modal.open(sparseFourReq);
      const reopenedSparseBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      reopenedSparseBtns[1]!.click();
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 3);

      modal.open(sparseFourReq);
      const focusSparseBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      focusSparseBtns[1]!.focus();
      activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
      expect(onSelectSlot).toHaveBeenCalledTimes(3);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 3);

      // Case 2: 4 valid slots [s0, s1, s2, s3] -> badges [1], [2], [3], NONE (never [4]!)
      onSelectSlot.mockClear();
      const fourValidReq: PactReplaceRequest = {
        targetIndex: 2,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        chancePct: 75,
        recommendedSlotIndex: 2,
        slots: [
          ...makeStarterSlots(),
          { slotIndex: 3, unit: fourthUnit, isLivingActive: false, isRecommended: false },
        ],
      };
      modal.open(fourValidReq);

      const fourBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(fourBtns).toHaveLength(4);
      expect(fourBtns[0]!.findByClass('nc-pact-replace-key')?.textContent).toBe('[1]');
      expect(fourBtns[1]!.findByClass('nc-pact-replace-key')?.textContent).toBe('[2]');
      expect(fourBtns[2]!.findByClass('nc-pact-replace-key')?.textContent).toBe('[3]');
      expect(fourBtns[3]!.findByClass('nc-pact-replace-key')).toBeNull();
      expect(activeHarness.host.textContent).not.toContain('[4]');

      // Digit1 (living active s0 -> focus only), Digit2 -> slot 1, Digit3 -> slot 2
      activeHarness.dispatchKeyDown({ code: 'Digit1', key: '1' });
      expect(onSelectSlot).not.toHaveBeenCalled();
      activeHarness.dispatchKeyDown({ code: 'Digit2', key: '2' });
      expect(onSelectSlot).toHaveBeenLastCalledWith(2, 1);

      modal.open(fourValidReq);
      activeHarness.dispatchKeyDown({ code: 'Digit3', key: '3' });
      expect(onSelectSlot).toHaveBeenLastCalledWith(2, 2);

      // 4th slot remains clickable without a phantom [4] hotkey badge
      modal.open(fourValidReq);
      const freshFourBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      freshFourBtns[3]!.click();
      expect(onSelectSlot).toHaveBeenLastCalledWith(2, 3);
    } finally {
      modal.destroy();
    }
  });

  it('[#6c] hasMatchingLivingSlot agrees 100% with resolveUnitHpState().isFainted (hp: 0.4 and isLivingActive:true with hp: NaN/0 are NOT living duplicates)', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const cases = [
      { label: 'fractional hp 0.4 (rounds to 0/40 fainted)', hp: 0.4, isLivingActive: false },
      { label: 'isLivingActive true with hp NaN', hp: Number.NaN, isLivingActive: true },
      { label: 'isLivingActive true with hp 0', hp: 0, isLivingActive: true },
    ] as const;

    try {
      for (const c of cases) {
        const req = makeFirstNightRequest({
          targetName: '檐鸣兽',
          targetSpeciesId: 'echo_eave',
          targetClan: 'echo',
          targetElement: 'water',
          targetAlreadyInCodex: true,
          recommendedSlotIndex: -1,
          slots: [
            {
              slotIndex: 0,
              unit: makeUnit({
                speciesId: 'echo_eave',
                name: '檐鸣兽',
                clan: 'echo',
                element: 'water',
                isActive: c.isLivingActive,
                hp: c.hp,
                maxHp: 40,
              }),
              isLivingActive: c.isLivingActive,
              isRecommended: false,
            },
            makeStarterSlots()[1]!,
            makeStarterSlots()[2]!,
          ],
        });

        const note = resolvePactReplaceGuidanceNote(req);
        expect(note, c.label).toBe('◆ 当前无建议替换席位，推荐 [0] 仅结契入谱');
        expect(note, c.label).not.toContain('队内已有同名夜兽');

        modal.open(req);
        const slotBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
        expect(slotBtns[0]!.textContent, `${c.label} renders fainted`).toContain('已力竭');
        expect(slotBtns[0]!.textContent, `${c.label} renders 0/40`).toContain('0/40');
        const recommendNote = activeHarness.host.findByClass('nc-pact-replace-recommend-note')!;
        expect(recommendNote.hidden).toBe(false);
        expect(recommendNote.textContent, c.label).toBe('◆ 当前无建议替换席位，推荐 [0] 仅结契入谱');
      }

      // Contrast: hp: 0.6 rounds to 1/40 (living) -> IS treated as a living duplicate
      const livingFractionReq = makeFirstNightRequest({
        targetName: '檐鸣兽',
        targetSpeciesId: 'echo_eave',
        targetClan: 'echo',
        targetElement: 'water',
        targetAlreadyInCodex: true,
        recommendedSlotIndex: -1,
        slots: [
          {
            slotIndex: 0,
            unit: makeUnit({
              speciesId: 'echo_eave',
              name: '檐鸣兽',
              clan: 'echo',
              element: 'water',
              isActive: true,
              hp: 0.6,
              maxHp: 40,
            }),
            isLivingActive: true,
            isRecommended: false,
          },
          makeStarterSlots()[1]!,
          makeStarterSlots()[2]!,
        ],
      });
      expect(resolvePactReplaceGuidanceNote(livingFractionReq)).toBe(
        '◆ 队内已有同名夜兽，建议 [0] 仅结契入谱不换位',
      );
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. Source Copy Hygiene & Nightcodex Red-Line Verification
// =============================================================================

describe('PactReplaceModal source hygiene & Nightcodex hard redlines', () => {
  it('contains zero forbidden terms, zero slang, zero false HP-pact claims, zero ★, zero Math.random, and zero deep sim imports', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src/ui/pactReplaceModal.ts'),
      'utf8',
    );
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(MODERN_SLANG_RE);
    expect(src).not.toMatch(FALSE_HP_PACT_RE);
    expect(src).not.toContain('★');
    expect(src).not.toContain('Math.' + 'random');
    expect(src).not.toMatch(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);
  });

  it('[#8b] & [616788b4 P2-2] styles.css owns .nc-pact-replace-guidance classes + compact media override with zero inline guidance style, and collapses duplicate .nc-basecamp-harvest rule', () => {
    const modalSrc = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src/ui/pactReplaceModal.ts'),
      'utf8',
    );
    expect(modalSrc).not.toContain('guidanceNoteEl.style.');

    const rawCss = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src/ui/styles.css'),
      'utf8',
    );
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    // 1. Base & tone classes for .nc-pact-replace-guidance exist in styles.css
    const baseRule = /(?:^|\})\s*\.nc-pact-replace-guidance\s*\{([^}]*)\}/.exec(css);
    expect(baseRule, 'Missing .nc-pact-replace-guidance base rule').not.toBeNull();
    expect(baseRule![1]).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(baseRule![1]).toMatch(/padding:\s*4px\s+9px/);

    const newSpeciesRule =
      /(?:^|\})\s*\.nc-pact-replace-guidance--new-species\s*\{([^}]*)\}/.exec(css);
    expect(newSpeciesRule, 'Missing .nc-pact-replace-guidance--new-species rule').not.toBeNull();
    expect(newSpeciesRule![1]).toContain('var(--nc-ally-teal)');

    const generalRule = /(?:^|\})\s*\.nc-pact-replace-guidance--general\s*\{([^}]*)\}/.exec(css);
    expect(generalRule, 'Missing .nc-pact-replace-guidance--general rule').not.toBeNull();
    expect(generalRule![1]).toContain('var(--nc-border-strong)');

    // 2. Compact viewport media query includes .nc-pact-replace-guidance alongside .nc-pact-replace-recommend-note
    const compactMediaIdx = css.indexOf('@media (max-width: 1240px), (max-height: 680px)');
    expect(compactMediaIdx).toBeGreaterThan(-1);
    const compactSlice = css.slice(compactMediaIdx, compactMediaIdx + 5500);
    expect(compactSlice).toMatch(
      /\.nc-pact-replace-guidance[\s\S]{0,120}\.nc-pact-replace-recommend-note\s*\{[^}]*padding:\s*3px\s+8px/,
    );

    // 3. [616788b4 P2-2] Single .nc-basecamp-harvest rule inside @media (max-width: 1120px), (max-height: 680px)
    const basecampCompactStart = css.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-basecamp-backdrop',
    );
    expect(basecampCompactStart).toBeGreaterThan(-1);
    const basecampCompactSlice = css.slice(basecampCompactStart, basecampCompactStart + 1500);
    const harvestRuleMatches = basecampCompactSlice.match(/\.nc-basecamp-harvest\s*\{[^}]*\}/g);
    expect(harvestRuleMatches).toHaveLength(1);
    expect(harvestRuleMatches![0]).toMatch(/padding:\s*2px\s+12px/);
    expect(harvestRuleMatches![0]).toMatch(/gap:\s*2px/);
  });

  it('[74019aa4 P0-4 & P1-1] bounds sparse 1e7 slots/affixes, caps dense slots <= 12, blocks Array.prototype[0] hotkey hijack, rejects slotIndex=1e25 parseInt aliasing, clamps 1e25 stats & strips control chars', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
    });
    const arrayProto = Array.prototype as unknown as Record<number, unknown>;
    const origProto0 = Object.getOwnPropertyDescriptor(arrayProto, 0);
    try {
      // 1. Sparse 1e7 slots + sparse 1e7 affixes + Array.prototype[0] hotkey hijack
      const protoUnit = makeUnit({ speciesId: 'seal_stele', name: '原型污染兽' });
      Object.defineProperty(arrayProto, 0, {
        value: {
          slotIndex: 0,
          isLivingActive: false,
          unit: protoUnit,
          id: 'proto_affix',
          name: '原型污染词条',
          summary: '不应出现',
          polarity: 'positive',
        },
        configurable: true,
        writable: true,
        enumerable: false,
      });

      const sparseAffixes = new Array(1e7);
      const benchWithSparseAffixes = makeUnit({
        speciesId: 'corrode_moss',
        name: '苔蚀\u0000兽\n测试',
        hp: 1e25,
        maxHp: 1e25,
        shield: 1e25,
        affixes: sparseAffixes as unknown as UnitView['affixes'],
      });
      const sparseSlots = new Array(1e7);
      sparseSlots[1] = {
        slotIndex: 1,
        isLivingActive: false,
        unit: benchWithSparseAffixes,
      };

      const t0 = performance.now();
      modal.open({
        targetIndex: 0,
        targetName: '残薪\u0007兽',
        targetRoleLabel: '速攻\u001f定位',
        targetBaseStats: { maxHp: 1e25, atk: 1e25, def: 1e25, spd: 1e25 },
        chancePct: 50,
        slots: sparseSlots as unknown as PactReplaceRequest['slots'],
      });
      expect(performance.now() - t0).toBeLessThan(200);

      // Pressing [1] must NOT confirm Array.prototype[0] slotIndex=0
      activeHarness.dispatchKeyDown({ code: 'Digit1', key: '1' });
      expect(onSelectSlot).not.toHaveBeenCalled();

      const modalText = activeHarness.host.textContent;
      expect(modalText).not.toContain('原型污染兽');
      expect(modalText).not.toContain('原型污染词条');
      expect(modalText).not.toMatch(/\d+e\+\d+/i);
      expect(modalText).not.toMatch(/[\u0000-\u001f\u007f]/);

      // 2. Dense 1000 slots capped strictly <= 12 rendered buttons & canvases
      const denseSlots = Array.from({ length: 1000 }, (_, i) => ({
        slotIndex: i,
        isLivingActive: false,
        isRecommended: false,
        unit: makeUnit({ speciesId: 'corrode_moss', name: `后备兽${i}` }),
      }));
      modal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        chancePct: 50,
        slots: denseSlots,
      });
      expect(activeHarness.host.findAllByClass('nc-pact-replace-slot').length).toBeLessThanOrEqual(
        12,
      );

      // 3. [P1-1] slotIndex: 1e25 MUST NOT render or parseInt("1e+25", 10) -> 1 replacing slot 1!
      onSelectSlot.mockClear();
      modal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        chancePct: 50,
        slots: [
          {
            slotIndex: 1,
            isLivingActive: false,
            isRecommended: false,
            unit: makeUnit({ speciesId: 'corrode_moss', name: '真实一号位' }),
          },
          {
            slotIndex: 1e25,
            isLivingActive: false,
            isRecommended: false,
            unit: makeUnit({ speciesId: 'ember_candle', name: '越界槽位' }),
          },
        ],
      });
      const renderedBtns = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(renderedBtns.length).toBe(1);
      expect(renderedBtns[0]!.textContent).toContain('真实一号位');
      expect(renderedBtns[0]!.textContent).not.toContain('越界槽位');
    } finally {
      if (origProto0 === undefined) {
        delete arrayProto[0];
      } else {
        Object.defineProperty(arrayProto, 0, origProto0);
      }
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. W21: cancelBtn Tooltip, aria-label, 0 Steady-Frame Writes & Minimal-Mock-DOM Safety
// =============================================================================

describe('W21: PactReplaceModal cancelBtn clarity & minimal-mock-DOM hardening', () => {
  it('equips cancelBtn at mount-once with truthful Chinese title & aria-label and performs 0 writes to cancelBtn across repeated open()/close()', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });

    try {
      const cancelBtn = activeHarness.host.findByClass('nc-pact-replace-cancel')!;
      expect(cancelBtn).not.toBeNull();
      expect(cancelBtn.textContent).toBe('取消 [Esc]');

      // Equipped at mount-once BEFORE open()
      expect(cancelBtn.title.length).toBeGreaterThan(0);
      expect(cancelBtn.title).toContain('[Esc]');
      expect(cancelBtn.title).toContain('取消');
      expect(cancelBtn.title).toContain('不消耗');
      expect(cancelBtn.title).toContain('结契');
      expect(cancelBtn.title).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanPlayerCopy(cancelBtn.title, 'cancelBtn title');

      const ariaLabel = cancelBtn.getAttribute('aria-label') ?? '';
      expect(ariaLabel.length).toBeGreaterThan(0);
      expect(ariaLabel).toContain('Esc');
      expect(ariaLabel).toContain('取消');
      expect(ariaLabel).toContain('不消耗');
      expect(ariaLabel).toContain('结契');
      expect(ariaLabel).not.toMatch(/[\u0000-\u001f\u007f]/);
      assertCleanPlayerCopy(ariaLabel, 'cancelBtn aria-label');

      // Track writes to cancelBtn.title and cancelBtn.setAttribute across open/reopen/close
      let cancelTitleWrites = 0;
      let cancelAttrWrites = 0;
      let curTitle = cancelBtn.title;
      Object.defineProperty(cancelBtn, 'title', {
        configurable: true,
        get: () => curTitle,
        set: (v: string) => {
          cancelTitleWrites += 1;
          curTitle = v;
        },
      });
      const origSetAttr = cancelBtn.setAttribute.bind(cancelBtn);
      cancelBtn.setAttribute = (name: string, value: string): void => {
        cancelAttrWrites += 1;
        origSetAttr(name, value);
      };

      const reqNormal = makeFirstNightRequest({ targetAlreadyInCodex: false, recommendedSlotIndex: 2 });
      const reqBound = makeFirstNightRequest({ targetAlreadyInCodex: true, recommendedSlotIndex: 2 });
      const reqDup = makeFirstNightRequest({
        targetName: '檐鸣兽',
        targetSpeciesId: 'echo_eave',
        targetAlreadyInCodex: true,
        recommendedSlotIndex: -1,
      });

      modal.open(reqNormal);
      modal.open(reqNormal);
      modal.open(reqBound);
      modal.open(reqDup);
      modal.close();

      expect(cancelTitleWrites).toBe(0);
      expect(cancelAttrWrites).toBe(0);

      // Existing locked contracts preserved
      modal.open(reqNormal);
      const recommendNote = activeHarness.host.findByClass('nc-pact-replace-recommend-note')!;
      const codexBtn = activeHarness.host.findByClass('nc-pact-replace-codex-btn')!;
      expect(recommendNote.hidden).toBe(true);
      expect(codexBtn.title).toContain('永久收录新种进兽谱并计入共鸣');
      expect(codexBtn.getAttribute('aria-label')).toContain('仅结契入谱');
    } finally {
      modal.destroy();
    }
  });

  it('survives bare minimal mock DOM (missing setAttribute/removeAttribute/classList/replaceChildren/remove/style/blur/getContext & undefined global DOM constructors) across mount -> open -> click -> close -> destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
      'HTMLCanvasElement',
    ] as const;
    const saved = new Map<string, PropertyDescriptor | undefined>();
    for (const key of GLOBAL_KEYS) {
      saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    }

    interface BareMockEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      title?: string;
      width: number;
      height: number;
      parentNode: BareMockEl | null;
      readonly children: BareMockEl[];
      readonly listeners: Array<{ type: string; listener: (event: unknown) => void }>;
      appendChild(child: BareMockEl): BareMockEl;
      removeChild(child: BareMockEl): BareMockEl;
      addEventListener(type: string, listener: (event: unknown) => void): void;
      removeEventListener(type: string, listener: (event: unknown) => void): void;
      click(): void;
    }

    const createBareEl = (tag: string): BareMockEl => {
      const el: BareMockEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        width: 0,
        height: 0,
        parentNode: null,
        children: [],
        listeners: [],
        appendChild(child: BareMockEl): BareMockEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareMockEl): BareMockEl {
          const idx = el.children.indexOf(child);
          if (idx >= 0) {
            el.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener(type: string, listener: (event: unknown) => void): void {
          el.listeners.push({ type, listener });
        },
        removeEventListener(type: string, listener: (event: unknown) => void): void {
          const idx = el.listeners.findIndex((e) => e.type === type && e.listener === listener);
          if (idx >= 0) el.listeners.splice(idx, 1);
        },
        click(): void {
          for (const entry of [...el.listeners]) {
            if (entry.type === 'click') entry.listener({ target: el });
          }
        },
      };
      return el;
    };

    const findAllBare = (root: BareMockEl, pred: (n: BareMockEl) => boolean): BareMockEl[] => {
      const out: BareMockEl[] = [];
      const walk = (n: BareMockEl): void => {
        if (pred(n)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(root);
      return out;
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
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node', 'HTMLCanvasElement'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const onSelectSlot = vi.fn();
      const onCancel = vi.fn();
      const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
        onSelectSlot,
        onCancel,
      });

      const richSlots: readonly PactReplaceSlotOption[] = [
        makeStarterSlots()[0]!,
        {
          ...makeStarterSlots()[1]!,
          unit: makeUnit({
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            hp: 60,
            maxHp: 84,
            affixes: [
              { id: 'affix_a', name: '迅捷', summary: '速度 +2', polarity: 'positive' },
              { id: 'affix_b', name: '铁甲', summary: '防御 +3', polarity: 'tradeoff' },
            ],
          }),
        },
        makeStarterSlots()[2]!,
      ];

      const normalReq = makeFirstNightRequest({
        slots: richSlots,
        targetAlreadyInCodex: false,
        recommendedSlotIndex: 2,
      });
      const codexRecReq = makeFirstNightRequest({
        targetName: '檐鸣兽',
        targetSpeciesId: 'echo_eave',
        targetAlreadyInCodex: true,
        recommendedSlotIndex: -1,
      });

      expect(() => modal.open(normalReq)).not.toThrow();
      const cancelBtn = findAllBare(host, (n) => n.className.includes('nc-pact-replace-cancel'))[0]!;
      const codexBtn = findAllBare(host, (n) => n.className.includes('nc-pact-replace-codex-btn'))[0]!;
      expect(cancelBtn.title).toContain('[Esc]');
      expect(cancelBtn.title).toContain('不消耗');

      // Click cancel (exercises cancelBtn.blur?.() + safeClearChildren + safeRemoveClass)
      expect(() => cancelBtn.click()).not.toThrow();
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(modal.isOpen()).toBe(false);

      // Reopen codex-recommended -> click codexOnlyBtn (exercises codexOnlyBtn.blur?.())
      expect(() => modal.open(codexRecReq)).not.toThrow();
      expect(() => codexBtn.click()).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledWith(0, -1);

      // Reopen normal -> click bench slot on dataset-less BareMockEl (W21 P2-1) -> verify onSelectSlot(0, 1) fires
      expect(() => modal.open(normalReq)).not.toThrow();
      const slotsGrid = findAllBare(host, (n) => n.className.includes('nc-pact-replace-slots'))[0]!;
      expect(slotsGrid.children.length).toBe(3);
      const benchSlotBtn = slotsGrid.children[1]!;
      expect(() => {
        for (const l of slotsGrid.listeners) {
          if (l.type === 'click') {
            l.listener({ target: benchSlotBtn });
          }
        }
      }).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);

      // Reopen normal -> close -> verify safeClearChildren drained slotsGrid via removeChild -> destroy removes backdrop via safeRemoveNode
      expect(() => modal.open(normalReq)).not.toThrow();
      expect(slotsGrid.children.length).toBe(3);
      expect(() => modal.close()).not.toThrow();
      expect(slotsGrid.children.length).toBe(0);
      expect(() => modal.destroy()).not.toThrow();
      expect(host.children.length).toBe(0);
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[492b68d7 B-P2-1 & B-P2-2] handles dataset: null slot click fallback without TypeError and terminates safeClearChildren on stubborn no-op removeChild', () => {
    const saved = new Map<string, PropertyDescriptor | undefined>();
    const keysToSave = ['document', 'window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node'] as const;
    for (const k of keysToSave) {
      saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    }

    interface NullDatasetMockEl {
      tagName: string;
      className: string;
      hidden: boolean;
      disabled: boolean;
      type: string;
      title: string;
      textContent: string;
      dataset: null;
      children: NullDatasetMockEl[];
      parentNode: NullDatasetMockEl | null;
      listeners: Array<{ type: string; listener: (ev: unknown) => void }>;
      appendChild(child: NullDatasetMockEl): NullDatasetMockEl;
      removeChild(child: NullDatasetMockEl): NullDatasetMockEl;
      addEventListener(type: string, listener: (ev: unknown) => void): void;
      removeEventListener(type: string, listener: (ev: unknown) => void): void;
    }

    const createNullDatasetEl = (tag: string, stubbornRemove = false): NullDatasetMockEl => {
      const node: NullDatasetMockEl = {
        tagName: tag.toUpperCase(),
        className: '',
        hidden: false,
        disabled: false,
        type: '',
        title: '',
        textContent: '',
        dataset: null,
        children: [],
        parentNode: null,
        listeners: [],
        appendChild(child) {
          child.parentNode = node;
          node.children.push(child);
          return child;
        },
        removeChild(child) {
          if (!stubbornRemove) {
            const idx = node.children.indexOf(child);
            if (idx >= 0) node.children.splice(idx, 1);
            child.parentNode = null;
          }
          return child;
        },
        addEventListener(type, listener) {
          node.listeners.push({ type, listener });
        },
        removeEventListener(type, listener) {
          const idx = node.listeners.findIndex((l) => l.type === type && l.listener === listener);
          if (idx >= 0) node.listeners.splice(idx, 1);
        },
      };
      return node;
    };

    const findAll = (root: NullDatasetMockEl, pred: (n: NullDatasetMockEl) => boolean): NullDatasetMockEl[] => {
      const out: NullDatasetMockEl[] = [];
      const walk = (n: NullDatasetMockEl) => {
        if (pred(n)) out.push(n);
        for (const c of n.children) walk(c);
      };
      walk(root);
      return out;
    };

    try {
      const host = createNullDatasetEl('div');
      Object.defineProperty(globalThis, 'document', {
        value: { activeElement: null, createElement: (tag: string) => createNullDatasetEl(tag, false) },
        configurable: true,
        writable: true,
      });
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const onSelectSlot = vi.fn();
      const modal = mountPactReplaceModal(host as unknown as HTMLElement, { onSelectSlot });
      const req = makeFirstNightRequest({
        slots: makeStarterSlots(),
        targetAlreadyInCodex: false,
        recommendedSlotIndex: 2,
      });
      modal.open(req);
      const slotsGrid = findAll(host, (n) => n.className.includes('nc-pact-replace-slots'))[0]!;
      const benchSlotBtn = slotsGrid.children[1]!;
      expect(() => {
        for (const l of slotsGrid.listeners) {
          if (l.type === 'click') l.listener({ target: benchSlotBtn });
        }
      }).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
      modal.destroy();

      // Static prevLen check + stubborn removeChild termination check
      const src = fs.readFileSync(
        path.resolve(import.meta.dirname, '..', 'src/ui/pactReplaceModal.ts'),
        'utf8',
      );
      expect(src).toMatch(/if\s*\(\s*el\.children\.length\s*>=\s*prevLen\s*\)\s*break\s*;/);

      const stubbornHost = createNullDatasetEl('div', true);
      Object.defineProperty(globalThis, 'document', {
        value: { activeElement: null, createElement: (tag: string) => createNullDatasetEl(tag, true) },
        configurable: true,
        writable: true,
      });
      const stubbornModal = mountPactReplaceModal(stubbornHost as unknown as HTMLElement, {
        onSelectSlot: vi.fn(),
      });
      expect(() => stubbornModal.open(req)).not.toThrow();
      expect(() => stubbornModal.close()).not.toThrow();
      expect(() => stubbornModal.destroy()).not.toThrow();
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('enforces W21 static guardrails on src/ui/pactReplaceModal.ts (zero .title.length, zero bare setAttribute/removeAttribute/replaceChildren/remove/blur)', () => {
    const src = fs.readFileSync(
      path.resolve(import.meta.dirname, '..', 'src/ui/pactReplaceModal.ts'),
      'utf8',
    );
    expect(src).not.toContain('.title.length');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src.match(/\.setAttribute\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeSetAttr\b/);
    expect(src.match(/\.removeAttribute\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeRemoveAttr\b/);
    expect(src.match(/\.replaceChildren\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeClearChildren\b/);
    expect(src.match(/(?<!classList)\.remove\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeRemoveNode\b/);
    expect(src).not.toMatch(/\.blur\s*\(/);
  });
});
