import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type Loadout,
  type Point,
  type RunState,
} from '../src/sim/index';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import { mountEliteTrialModal, type EliteTrialModalView } from '../src/ui/eliteTrialModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS var ${varName}`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      trimmed,
    );
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseFloat(rgbaMatch[1]!),
      Number.parseFloat(rgbaMatch[2]!),
      Number.parseFloat(rgbaMatch[3]!),
    ];
    const alpha = rgbaMatch[4] !== undefined ? Number.parseFloat(rgbaMatch[4]!) : 1;
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color decl: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

const SLANG_RE = /(?:构筑|面板|破防|大招|真伤|吃满|普攻|掉血|遗物池|集火)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Minimal Headless DOM Harness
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
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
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
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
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
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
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
    for (const child of this.children) {
      if (child.contains(target)) return true;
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

  public click(): void {
    if (this.disabled) return;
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
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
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
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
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
    hp: overrides.hp ?? 52,
    maxHp: overrides.maxHp ?? 78,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

// =============================================================================
// Deliverable 1A: Explicit recommendedSlotIndex === -1 in pactReplaceModal.ts
// =============================================================================

describe('R63-A Deliverable 1A: PactReplaceModal explicit recommendedSlotIndex === -1 support', () => {
  it('never falls back to tagging any bench slot, highlights & focuses codexOnlyBtn, displays duplicate-lead note, and confirms -1 on [P]/[Enter] while preserving overrides', () => {
    activeHarness = installDomHarness();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });

    const dupLeadReq: PactReplaceRequest = {
      targetIndex: 1,
      targetName: '檐鸣兽',
      targetSpeciesId: 'echo_eave',
      targetClan: 'echo',
      targetElement: 'water',
      targetAlreadyInCodex: true,
      chancePct: 74,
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
            hp: 64,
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
            hp: 70,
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
            hp: 30,
            maxHp: 84,
          }),
          isLivingActive: false,
          isRecommended: false,
        },
      ],
    };

    try {
      modal.open(dupLeadReq);

      // 1. ZERO slot cards tagged as recommended even though slots 1 & 2 are selectable
      const slotButtons = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(slotButtons).toHaveLength(3);
      for (const btn of slotButtons) {
        expect(btn.classList.contains('nc-pact-replace-slot--recommended')).toBe(false);
        expect(btn.getAttribute('aria-current')).toBeNull();
        expect(btn.textContent).not.toContain('推荐替换');
        expect(btn.textContent).not.toContain('同名推荐');
      }
      expect(slotButtons[1]!.disabled).toBe(false);
      expect(slotButtons[2]!.disabled).toBe(false);

      // 2. codexOnlyBtn gets recommended styling, aria-current, badge copy, AND initial keyboard focus
      const codexOnlyBtn = activeHarness.host.findByClass('nc-pact-replace-codex-btn')!;
      expect(codexOnlyBtn.classList.contains('nc-pact-replace-codex-btn--recommended')).toBe(true);
      expect(codexOnlyBtn.getAttribute('aria-current')).toBe('true');
      expect(codexOnlyBtn.textContent).toContain('◆ 推荐仅入谱');
      expect(codexOnlyBtn.textContent).toContain('[0]');
      expect(activeHarness.doc.activeElement).toBe(codexOnlyBtn);

      // 3. Duplicate-active-species recommendation note rendered cleanly
      const recommendNote = activeHarness.host.findByClass('nc-pact-replace-recommend-note')!;
      expect(recommendNote).not.toBeNull();
      expect(recommendNote.hidden).toBe(false);
      expect(recommendNote.textContent).toContain('队内已有同名夜兽，建议 [0] 仅结契入谱不换位');
      expect(findForbiddenTerm(recommendNote.textContent)).toBeNull();

      // 4. Plain [P] confirms -1 (codex-only)
      const resP = activeHarness.dispatchKeyDown({ code: 'KeyP', key: 'p', shiftKey: false });
      expect(resP.defaultPrevented).toBe(true);
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(modal.isOpen()).toBe(false);

      // 5. Reopen & press [Enter] (default focus on codexOnlyBtn) confirms -1
      modal.open(dupLeadReq);
      activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
      expect(onSelectSlot).toHaveBeenCalledTimes(2);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(modal.isOpen()).toBe(false);

      // 6. Reopen, blur to dialog card, press [Enter] -> fallback still confirms -1 (never slot 1!)
      modal.open(dupLeadReq);
      const card = activeHarness.host.findByClass('nc-pact-replace-card')!;
      card.focus();
      activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
      expect(onSelectSlot).toHaveBeenCalledTimes(3);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, -1);
      expect(modal.isOpen()).toBe(false);

      // 7. Reopen, focus selectable bench slot 1, press [Enter] -> respects explicit focus override (slot 1)
      modal.open(dupLeadReq);
      const freshSlots = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      freshSlots[1]!.focus();
      activeHarness.dispatchKeyDown({ code: 'Enter', key: 'Enter' });
      expect(onSelectSlot).toHaveBeenCalledTimes(4);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 1);
      expect(modal.isOpen()).toBe(false);

      // 8. Reopen & press [3] -> digit override selects bench slot 2
      modal.open(dupLeadReq);
      activeHarness.dispatchKeyDown({ code: 'Digit3', key: '3' });
      expect(onSelectSlot).toHaveBeenCalledTimes(5);
      expect(onSelectSlot).toHaveBeenLastCalledWith(1, 2);
      expect(modal.isOpen()).toBe(false);

      // 9. Reopen with non-matching target + recommendedSlotIndex === -1 -> generic no-recommended-slot note
      modal.open({
        ...dupLeadReq,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        recommendedSlotIndex: -1,
      });
      const genericNote = activeHarness.host.findByClass('nc-pact-replace-recommend-note')!;
      expect(genericNote.hidden).toBe(false);
      expect(genericNote.textContent).toContain('当前无建议替换席位，推荐 [0] 仅结契入谱');

      // 10. Reopen with normal recommendedSlotIndex: 2 -> clears codexOnlyBtn recommended state & hides note
      modal.open({
        ...dupLeadReq,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        recommendedSlotIndex: 2,
      });
      expect(codexOnlyBtn.classList.contains('nc-pact-replace-codex-btn--recommended')).toBe(false);
      expect(codexOnlyBtn.getAttribute('aria-current')).toBeNull();
      expect(codexOnlyBtn.textContent).toBe('[0] 仅结契入谱（保留当前三兽）');
      expect(genericNote.hidden).toBe(true);
      const normalSlots = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(normalSlots[2]!.classList.contains('nc-pact-replace-slot--recommended')).toBe(true);
      expect(activeHarness.doc.activeElement).toBe(normalSlots[2]);

      // 11. Legacy caller omitting recommendedSlotIndex preserves fallback (isRecommended -> first selectable)
      const legacyReq = {
        ...dupLeadReq,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal' as const,
        targetElement: 'earth' as const,
        slots: dupLeadReq.slots.map((s) => ({ ...s, isRecommended: s.slotIndex === 1 })),
      };
      delete (legacyReq as { recommendedSlotIndex?: number }).recommendedSlotIndex;
      modal.open(legacyReq);
      const legacySlots = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(legacySlots[1]!.classList.contains('nc-pact-replace-slot--recommended')).toBe(true);
      expect(codexOnlyBtn.classList.contains('nc-pact-replace-codex-btn--recommended')).toBe(false);
      expect(activeHarness.doc.activeElement).toBe(legacySlots[1]);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// Deliverable 1B: Target Beast 4-Base-Stat + Role + Codex Status Preview
// =============================================================================

describe('R63-A Deliverable 1B: PactReplaceModal target beast 4-stat, role & codex-status preview', () => {
  it('renders Chinese role + 4 base stats from CONTENT_PACK.species with optional codex status pill (and omits pill cleanly when undefined)', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const baseSlots: PactReplaceRequest['slots'] = [
      {
        slotIndex: 0,
        unit: makeUnit({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true }),
        isLivingActive: true,
        isRecommended: false,
      },
      {
        slotIndex: 1,
        unit: makeUnit({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back' }),
        isLivingActive: false,
        isRecommended: false,
      },
      {
        slotIndex: 2,
        unit: makeUnit({ speciesId: 'ember_candle', name: '烛烬兽', row: 'back' }),
        isLivingActive: false,
        isRecommended: true,
      },
    ];

    try {
      // 1. seal_stele with targetAlreadyInCodex === false -> shows role + exact 4 stats + ✦ 新种未入谱
      modal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        targetAlreadyInCodex: false,
        chancePct: 80,
        recommendedSlotIndex: 2,
        slots: baseSlots,
      });
      const statsBar = activeHarness.host.findByClass('nc-pact-replace-target-stats')!;
      const statsText = activeHarness.host.findByClass('nc-pact-replace-target-stats-text')!;
      const codexBadge = activeHarness.host.findByClass('nc-pact-replace-codex-badge')!;
      expect(statsBar).not.toBeNull();
      expect(statsBar.hidden).toBe(false);
      expect(statsText.textContent).toBe('定位：叠印·厚盾 · 气血 104 · 攻 14 · 防 15 · 速 8');
      expect(ENG_STAT_RE.test(statsText.textContent)).toBe(false);
      expect(SLANG_RE.test(statsText.textContent)).toBe(false);
      expect(findForbiddenTerm(statsText.textContent)).toBeNull();

      expect(codexBadge.hidden).toBe(false);
      expect(codexBadge.classList.contains('nc-pact-replace-codex-badge--new')).toBe(true);
      expect(codexBadge.classList.contains('nc-pact-replace-codex-badge--bound')).toBe(false);
      expect(codexBadge.textContent).toBe('✦ 新种未入谱');
      expect(codexBadge.textContent).not.toContain('★');

      // 2. corrode_moss with targetAlreadyInCodex === true -> shows ✓ 兽谱已收录
      const mossDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        targetClan: 'corrode',
        targetElement: 'wood',
        targetAlreadyInCodex: true,
        chancePct: 68,
        recommendedSlotIndex: 1,
        slots: baseSlots,
      });
      expect(statsText.textContent).toBe(
        `定位：侵蚀·削甲 · 气血 ${mossDef.baseStats.maxHp} · 攻 ${mossDef.baseStats.atk} · 防 ${mossDef.baseStats.def} · 速 ${mossDef.baseStats.spd}`,
      );
      expect(codexBadge.hidden).toBe(false);
      expect(codexBadge.classList.contains('nc-pact-replace-codex-badge--bound')).toBe(true);
      expect(codexBadge.classList.contains('nc-pact-replace-codex-badge--new')).toBe(false);
      expect(codexBadge.textContent).toBe('✓ 兽谱已收录');

      // 3. targetAlreadyInCodex omitted (undefined) -> omits codex pill rather than guessing!
      modal.open({
        targetIndex: 0,
        targetName: '碑印兽',
        targetSpeciesId: 'seal_stele',
        targetClan: 'seal',
        targetElement: 'earth',
        chancePct: 80,
        recommendedSlotIndex: 2,
        slots: baseSlots,
      });
      expect(statsBar.hidden).toBe(false);
      expect(statsText.textContent).toBe('定位：叠印·厚盾 · 气血 104 · 攻 14 · 防 15 · 速 8');
      expect(codexBadge.hidden).toBe(true);

      // 4. Prototype-pollution & unknown speciesId never throws or prints undefined/NaN
      for (const weirdId of ['__proto__', 'constructor', 'toString', 'unknown_species_xyz']) {
        expect(() =>
          modal.open({
            targetIndex: 0,
            targetName: '异兽',
            targetSpeciesId: weirdId,
            chancePct: 50,
            recommendedSlotIndex: 2,
            slots: baseSlots,
          }),
        ).not.toThrow();
        expect(statsBar.hidden).toBe(true);
        expect(activeHarness!.host.textContent).not.toContain('undefined');
        expect(activeHarness!.host.textContent).not.toContain('NaN');
      }
    } finally {
      modal.destroy();
    }
  });

  it('meets WCAG 2.1 AA >= 4.5:1 text & >= 3.0:1 border contrast across Normal, Protanopia & Deuteranopia for all new pactReplaceModal CSS classes', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);
    const bgIndigo = resolveCssHexVar(css, '--nc-bg-indigo');
    const inkDeep = resolveCssHexVar(css, '--nc-ink-deep');

    const checkBoxContrast = (selector: string, backdrop: Rgb): void => {
      const rule = extractStandaloneRuleBlock(css, selector);
      expect(rule.length, `Missing CSS rule ${selector}`).toBeGreaterThan(0);
      const bgDecl = /background:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const borderDecl =
        /border-color:\s*([^;]+);/.exec(rule)?.[1] ??
        /border:\s*1px\s+(?:solid|dashed|dotted)\s+([^;]+);/.exec(rule)?.[1] ??
        '';
      expect(bgDecl.length, `${selector} background`).toBeGreaterThan(0);
      expect(fgDecl.length, `${selector} color`).toBeGreaterThan(0);
      expect(borderDecl.length, `${selector} border`).toBeGreaterThan(0);

      const effBg = resolveCssColorDecl(css, bgDecl, backdrop);
      const effFg = resolveCssColorDecl(css, fgDecl, effBg);
      const effBorder = resolveCssColorDecl(css, borderDecl, backdrop);

      expectWcagAllModes(effFg, effBg, 4.5, `${selector} text`);
      expectWcagAllModes(effBorder, backdrop, 3.0, `${selector} border`);
    };

    checkBoxContrast('.nc-pact-replace-target-stats', bgIndigo);
    checkBoxContrast('.nc-pact-replace-codex-badge--new', inkDeep);
    checkBoxContrast('.nc-pact-replace-codex-badge--bound', inkDeep);
    checkBoxContrast('.nc-pact-replace-recommend-note', bgIndigo);
    checkBoxContrast('.nc-pact-replace-codex-btn--recommended', bgIndigo);
  });
});

// =============================================================================
// Deliverable 2: liveAdapter.ts sight_pact Preview Alignment with Real Sim
// =============================================================================

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'right', dx: 1, dy: 0 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
];

function descendToFloor(initial: RunState, targetFloor: number): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    state = step(ready, { type: 'descend' }, CONTENT_PACK);
  }
  return state;
}

function findApproachNeighbor(
  floor: DungeonFloor,
  poiPos: Point,
): { readonly approachPos: Point; readonly dirToPoi: Direction } {
  const blocked = new Set<number>();
  const add = (p: Point | undefined): void => {
    if (p !== undefined) blocked.add(p.y * floor.width + p.x);
  };
  add(floor.stairsPos);
  for (const s of floor.shrines) add(s.pos);
  for (const s of floor.sanctuaries ?? []) add(s.pos);
  for (const v of floor.vaults ?? []) add(v.pos);
  for (const a of floor.altars ?? []) add(a.pos);
  for (const t of floor.eliteTrials ?? []) add(t.pos);
  for (const tr of floor.traps ?? []) add(tr.pos);
  for (const sr of floor.secretRooms ?? []) {
    add(sr.pos);
    add(sr.crackedWallPos);
    for (const ct of sr.chamberTiles) add(ct);
  }
  for (const d of DIRS) {
    const ax = poiPos.x - d.dx;
    const ay = poiPos.y - d.dy;
    if (ax < 0 || ay < 0 || ax >= floor.width || ay >= floor.height) continue;
    const idx = ay * floor.width + ax;
    if (floor.tiles[idx] === 'wall' || blocked.has(idx)) continue;
    return { approachPos: { x: ax, y: ay }, dirToPoi: d.dir };
  }
  for (const d of DIRS) {
    const ax = poiPos.x - d.dx;
    const ay = poiPos.y - d.dy;
    if (ax < 0 || ay < 0 || ax >= floor.width || ay >= floor.height) continue;
    const idx = ay * floor.width + ax;
    if (floor.tiles[idx] === 'wall') continue;
    return { approachPos: { x: ax, y: ay }, dirToPoi: d.dir };
  }
  throw new Error(`No walkable neighbor for (${poiPos.x}, ${poiPos.y})`);
}

function findLiveSightPactFloorWithTrapsAndSecretRoom(): RunState {
  const loadout: Loadout = {
    starterParty: DEFAULT_STARTERS,
    content: CONTENT_PACK,
    maxFloors: 5,
    altarMode: true,
    trapMode: true,
    secretRoomMode: true,
    sanctuaryMode: true,
    vaultMode: true,
    eliteTrialMode: true,
  };
  for (let seed = 66_000; seed < 66_500; seed += 1) {
    const f2 = descendToFloor(createRun(seed, loadout), 2);
    const sightAltar = f2.dungeon.altars?.find((a) => !a.used && a.kind === 'sight_pact');
    if (!sightAltar) continue;
    const { approachPos, dirToPoi } = findApproachNeighbor(f2.dungeon, sightAltar.pos);
    const width = f2.dungeon.width;
    const nextVisible = [...f2.dungeon.visible];
    const nextExplored = [...f2.dungeon.explored];
    nextVisible[approachPos.y * width + approachPos.x] = true;
    nextExplored[approachPos.y * width + approachPos.x] = true;
    const pre: RunState = {
      ...f2,
      dungeon: {
        ...f2.dungeon,
        playerPos: approachPos,
        visible: nextVisible,
        explored: nextExplored,
        encounters: f2.dungeon.encounters.map((e) => ({ ...e, resolved: true })),
      },
    };
    const entered = step(pre, { type: 'move', dir: dirToPoi }, CONTENT_PACK);
    if (entered.pendingAltarId !== sightAltar.id) continue;
    const unexploredTraps = (entered.dungeon.traps ?? []).filter(
      (t) =>
        !t.triggered &&
        !t.disarmed &&
        t.visible === true &&
        entered.dungeon.explored[t.pos.y * width + t.pos.x] !== true,
    );
    const unexploredSecrets = (entered.dungeon.secretRooms ?? []).filter(
      (sr) =>
        !sr.revealed &&
        !sr.claimed &&
        entered.dungeon.explored[sr.crackedWallPos.y * width + sr.crackedWallPos.x] !== true,
    );
    if (unexploredTraps.length > 0 && unexploredSecrets.length > 0) {
      return entered;
    }
  }
  throw new Error('Could not find live sight_pact floor with unexplored traps & secret room');
}

describe('R63-A Deliverable 2: liveAdapter sight_pact preview matches real sim handleChooseAltar', () => {
  it('counts live unexplored active traps (visible === true) and unrevealed/revealed secret room anchors matching sim revealedTraps & revealedNodes 1:1', () => {
    const entered = findLiveSightPactFloorWithTrapsAndSecretRoom();
    const width = entered.dungeon.width;

    // 1. Live floor at vision cap (10) -> preview counts MUST match real sim altar_resolved 1:1
    const atCap: RunState = {
      ...entered,
      dungeon: {
        ...entered.dungeon,
        visionRadius: 10,
      },
    };
    const vm = projectRunStateToViewModel(atCap, { content: CONTENT_PACK });
    const offered = step(atCap, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const ev = offered.lastEvents[0];
    expect(ev?.type).toBe('altar_resolved');
    if (ev?.type !== 'altar_resolved') throw new Error('Expected altar_resolved');

    expect(ev.revealedTraps).toBeGreaterThan(0);
    expect(ev.revealedNodes).toBeGreaterThan(0);
    expect(vm.altarOffer?.blessingDetail).toContain(`识破 ${ev.revealedTraps} 处潜伏机关`);
    expect(vm.altarOffer?.blessingDetail).toContain(`显形 ${ev.revealedNodes} 处未探节点`);

    // 2. Isolate ONLY the unrevealed secret room crackedWallPos (every other node explored) -> preview === 1 & sim === 1
    const firstSr = entered.dungeon.secretRooms![0]!;
    const onlySrUnexplored = [...entered.dungeon.explored];
    const markExplored = (p: Point): void => {
      onlySrUnexplored[p.y * width + p.x] = true;
    };
    markExplored(entered.dungeon.stairsPos);
    for (const s of entered.dungeon.shrines) markExplored(s.pos);
    for (const s of entered.dungeon.sanctuaries ?? []) markExplored(s.pos);
    for (const v of entered.dungeon.vaults ?? []) markExplored(v.pos);
    for (const a of entered.dungeon.altars ?? []) markExplored(a.pos);
    for (const t of entered.dungeon.eliteTrials ?? []) markExplored(t.pos);
    for (const sr of entered.dungeon.secretRooms ?? []) {
      markExplored(sr.pos);
      markExplored(sr.crackedWallPos);
    }
    onlySrUnexplored[firstSr.crackedWallPos.y * width + firstSr.crackedWallPos.x] = false;

    const srOnlyState: RunState = {
      ...atCap,
      dungeon: {
        ...atCap.dungeon,
        explored: onlySrUnexplored,
        traps: (atCap.dungeon.traps ?? []).map((t) => ({
          ...t,
          triggered: true,
          disarmed: false,
          visible: true,
        })),
      },
    };
    const srOnlyVm = projectRunStateToViewModel(srOnlyState, { content: CONTENT_PACK });
    const srOnlyOffered = step(srOnlyState, { type: 'choose_altar', choice: 'offer' }, CONTENT_PACK);
    const srOnlyEv = srOnlyOffered.lastEvents[0];
    expect(srOnlyEv?.type).toBe('altar_resolved');
    if (srOnlyEv?.type === 'altar_resolved') {
      expect(srOnlyEv.revealedNodes).toBe(1);
      expect(srOnlyEv.revealedTraps).toBe(0);
    }
    expect(srOnlyVm.altarOffer?.blessingDetail).toContain('显形 1 处未探节点');
    expect(srOnlyVm.altarOffer?.blessingDetail).not.toContain('机关');

    // 3. Revealed-but-unclaimed secret room checks sr.pos; claimed secret room is skipped; secretRoomMode: false skips secret rooms
    const revealedSrExplored = [...onlySrUnexplored];
    revealedSrExplored[firstSr.crackedWallPos.y * width + firstSr.crackedWallPos.x] = true;
    revealedSrExplored[firstSr.pos.y * width + firstSr.pos.x] = false;
    const revealedSrState: RunState = {
      ...srOnlyState,
      dungeon: {
        ...srOnlyState.dungeon,
        explored: revealedSrExplored,
        secretRooms: srOnlyState.dungeon.secretRooms!.map((sr, idx) =>
          idx === 0 ? { ...sr, revealed: true, claimed: false } : sr,
        ),
      },
    };
    const revealedSrVm = projectRunStateToViewModel(revealedSrState, { content: CONTENT_PACK });
    expect(revealedSrVm.altarOffer?.blessingDetail).toContain('显形 1 处未探节点');

    const claimedSrState: RunState = {
      ...revealedSrState,
      dungeon: {
        ...revealedSrState.dungeon,
        secretRooms: revealedSrState.dungeon.secretRooms!.map((sr, idx) =>
          idx === 0 ? { ...sr, revealed: true, claimed: true } : sr,
        ),
      },
    };
    const claimedSrVm = projectRunStateToViewModel(claimedSrState, { content: CONTENT_PACK });
    expect(claimedSrVm.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

    const secretDisabledVm = projectRunStateToViewModel(
      { ...srOnlyState, secretRoomMode: false },
      { content: CONTENT_PACK },
    );
    expect(secretDisabledVm.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

    // 4. Trap that is BOTH visible: false AND unexplored counts ONCE and stays mutually exclusive with revealedNodes
    const trapPos = entered.dungeon.traps![0]!.pos;
    const trapOnlyExplored = [...onlySrUnexplored];
    trapOnlyExplored[firstSr.crackedWallPos.y * width + firstSr.crackedWallPos.x] = true;
    trapOnlyExplored[trapPos.y * width + trapPos.x] = false;
    const dualTrapState: RunState = {
      ...atCap,
      dungeon: {
        ...atCap.dungeon,
        explored: trapOnlyExplored,
        traps: [
          { ...entered.dungeon.traps![0]!, triggered: false, disarmed: false, visible: false },
        ],
      },
    };
    const dualTrapVm = projectRunStateToViewModel(dualTrapState, { content: CONTENT_PACK });
    expect(dualTrapVm.altarOffer?.blessingDetail).toContain('识破 1 处潜伏机关');
    expect(dualTrapVm.altarOffer?.blessingDetail).toContain('本层特殊节点已尽数探明');

    // Mode gating: trapMode: false skips unexplored/hidden traps
    const trapDisabledVm = projectRunStateToViewModel(
      { ...dualTrapState, trapMode: false },
      { content: CONTENT_PACK },
    );
    expect(trapDisabledVm.altarOffer?.blessingDetail).not.toContain('机关');
  });
});

// =============================================================================
// Deliverable 3: Facility Name Honesty + Non-Null Assertion Cleanup + Redlines
// =============================================================================

describe('R63-A Deliverable 3: eliteTrialModal facility copy honesty, non-null assertion cleanup & global redlines', () => {
  it('replaces stale 灵泉/神龛 copy with 憩息火盆、古坛或遗物 in eliteTrialModal.ts and removes all TypeScript non-null assertions in eliteTrialModal.ts & altarOfferModal.ts', () => {
    const eliteSrc = readWorkspaceFile('src/ui/eliteTrialModal.ts');
    const altarSrc = readWorkspaceFile('src/ui/altarOfferModal.ts');

    expect(eliteSrc).toContain('憩息火盆');
    expect(eliteSrc).toContain('遗物祭坛（古坛）');
    expect(eliteSrc).not.toContain('灵泉');
    expect(eliteSrc).not.toContain('神龛');

    // Zero TypeScript non-null assertions (!) on lookups in both files
    expect(eliteSrc).not.toMatch(/ELITE_TRIAL_KIND_META\[[^\]]+\]!/);
    expect(eliteSrc).not.toMatch(/ELITE_TRIAL_REWARD_META\[[^\]]+\]!/);
    expect(altarSrc).not.toMatch(/ALTAR_KIND_META\[[^\]]+\]!/);

    // Runtime check: rendered leave note + prototype-key safety intact
    activeHarness = installDomHarness();
    const trialModal = mountEliteTrialModal(activeHarness.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const altarModal = mountAltarOfferModal(activeHarness.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const trialView: EliteTrialModalView = {
        eliteTrialId: 'trial_r63_1',
        floor: 2,
        kind: 'toString' as unknown as EliteTrialModalView['kind'],
        rewardKind: '__proto__' as unknown as EliteTrialModalView['rewardKind'],
      };
      expect(() => trialModal.update(trialView)).not.toThrow();
      const leaveNote = activeHarness.host.findByClass('nc-elite-trial-leave-note')!;
      expect(leaveNote.textContent).toContain('憩息火盆');
      expect(leaveNote.textContent).toContain('遗物祭坛（古坛）');
      expect(leaveNote.textContent).not.toContain('灵泉');
      expect(leaveNote.textContent).not.toContain('神龛');

      const altarView: AltarOfferModalView = {
        altarId: 'altar_r63_1',
        floor: 2,
        kind: 'constructor' as unknown as AltarOfferModalView['kind'],
        hpCostPct: 20,
        livingCount: 1,
        totalHpSacrificed: 12,
        anyClampedToOneHp: false,
        memberPreviews: [{ name: '檐鸣兽', currentHp: 60, maxHp: 78, hpLoss: 12, hpAfter: 48 }],
        blessingHeadline: '全队气血上限 +15%',
        blessingDetail: '全队气血上限提升。',
        fallbackNote: null,
      };
      expect(() => altarModal.update(altarView)).not.toThrow();
      expect(activeHarness.host.findByClass('nc-altar-title')!.textContent).toContain('命脉血契');
    } finally {
      trialModal.destroy();
      altarModal.destroy();
    }
  });

  it('enforces all hard redlines across every R63-A modified file and preserves styles.css cascade invariants', () => {
    const ownedTs = [
      'src/ui/pactReplaceModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/altarOfferModal.ts',
    ] as const;

    for (const rel of ownedTs) {
      const src = readWorkspaceFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Modern slang in ${rel}`).not.toMatch(SLANG_RE);
      expect(src, `Math.random in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Deep sim import in ${rel}`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }

    const pactSrc = readWorkspaceFile('src/ui/pactReplaceModal.ts');
    expect(pactSrc, 'Western five-point star forbidden in pactReplaceModal.ts').not.toContain('★');

    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);
    expect(findForbiddenTerm(css)).toBeNull();
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');
  });
});
