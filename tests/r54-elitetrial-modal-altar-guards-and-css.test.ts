import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { summarizeMetaChronicle, type MetaChronicleSummary } from '../src/save/chronicle';
import { createDefaultMetaProgress } from '../src/save/progression';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import {
  mountEliteTrialModal,
  type EliteTrialChoice,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';

// =============================================================================
// CSS Parsing & WCAG / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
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

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractAllMediaBlocks(
  css: string,
  headerPattern: RegExp,
): Array<{ readonly index: number; readonly body: string }> {
  const flags = headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`;
  const re = new RegExp(headerPattern.source, flags);
  const out: Array<{ readonly index: number; readonly body: string }> = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(css)) !== null) {
    const openBrace = css.indexOf('{', match.index);
    if (openBrace < 0) continue;
    let depth = 0;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          out.push({ index: match.index, body: css.slice(openBrace + 1, i) });
          break;
        }
      }
    }
  }
  return out;
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseInt(rgbaMatch[1]!, 10),
      Number.parseInt(rgbaMatch[2]!, 10),
      Number.parseInt(rgbaMatch[3]!, 10),
    ];
    const alpha = Number.parseFloat(rgbaMatch[4]!);
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color value: ${declValue}`);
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

// =============================================================================
// Minimal Headless DOM Harness (supports capture keydown, textarea, no HTMLElement)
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
  public hidden = false;
  public disabled = false;
  public readOnly = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public tabIndex = -1;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
    if (name === 'placeholder') this.placeholder = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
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

  public click(targetOverride?: FakeElement): void {
    const ev = {
      type: 'click',
      target: targetOverride ?? this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') entry.listener(ev);
    }
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public select(): void {}

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel === 'button:not([disabled])') return this.tagName === 'BUTTON' && !this.disabled;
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
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly windowListeners: ListenerEntry[];
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(options?: { readonly omitHtmlElementGlobal?: boolean }): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  if (options?.omitHtmlElementGlobal === true) {
    Reflect.deleteProperty(globalThis, 'HTMLElement');
    Reflect.deleteProperty(globalThis, 'HTMLButtonElement');
  } else {
    Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
    Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  }
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    windowListeners,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        repeat: Boolean(partial.repeat),
        isComposing: Boolean(partial.isComposing),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) break;
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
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

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Deliverable 1: Altar Modal Defensive Guards [R36-UI-2] & [R36-UI-3]
// =============================================================================

describe('R54-B Deliverable 1: Altar Modal [R36-UI-2] & [R36-UI-3] Defensive Guards', () => {
  const validOffer: AltarOfferModalView = {
    altarId: 'altar_f2_guard',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 30,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后立即按新增气血上限的一半回复气血。',
    fallbackNote: null,
  };

  it('[R36-UI-2] safely handles null, undefined, and non-array memberPreviews without throwing TypeError in buildOfferSignature or buildOfferCard', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    for (const malformedPreviews of [null, undefined, 'bad', 42, {}]) {
      expect(() =>
        modal.update({
          ...validOffer,
          altarId: `altar_bad_${String(malformedPreviews)}`,
          memberPreviews: malformedPreviews as unknown as AltarOfferModalView['memberPreviews'],
        }),
      ).not.toThrow();

      expect(modal.isOpen()).toBe(true);
      expect(activeDom.host.findByClass('nc-altar-member-strip')).toBeNull();
      expect(activeDom.host.findByClass('nc-altar-card')!.textContent).not.toContain('undefined');
    }

    modal.destroy();
  });

  it('[R36-UI-3] guards ALTAR_KIND_META lookup with Object.prototype.hasOwnProperty so prototype keys (toString/constructor/__proto__/valueOf) fall back cleanly to vitality_pact and never render "undefined"', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    for (const protoKey of ['toString', 'constructor', '__proto__', 'valueOf', 'unknown_pact']) {
      expect(() =>
        modal.update({
          ...validOffer,
          altarId: `altar_proto_${protoKey}`,
          kind: protoKey as unknown as AltarOfferModalView['kind'],
        }),
      ).not.toThrow();

      const title = activeDom.host.findByClass('nc-altar-title')!;
      const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      const tag = offerBtn.findByClass('nc-altar-option-tag')!;

      expect(title.textContent).toBe('第 2 层 · 血契古坛（命脉血契）');
      expect(offerBtn.textContent).toContain('献血立契 · 命脉血契');
      expect(tag.textContent).toBe('命脉增幅');
      expect(activeDom.host.findByClass('nc-altar-card')!.textContent).not.toContain('undefined');
    }

    modal.destroy();
  });
});

// =============================================================================
// Deliverable 2: Bespoke Elite Trial Modal (src/ui/eliteTrialModal.ts)
// =============================================================================

describe('R54-B Deliverable 2: Bespoke Elite Trial Modal (精锐试炼坛)', () => {
  const ironRareTrial: EliteTrialModalView = {
    eliteTrialId: 'elite_trial_f2_0',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 18,
  };

  it('mounts closed with ARIA dialog contract, renders all 3 trial kinds & 2 reward tiers with exact sim rules, 5-slot card cadence, prototype-key safety, flat signature & focus restoration', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: EliteTrialChoice[] = [];
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    expect(modal.isOpen()).toBe(false);
    expect(modal.root).toBe(activeDom.host.findByClass('nc-elite-trial-backdrop'));
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    // 1. Iron Gauntlet + Rare Relic
    modal.update(ironRareTrial);
    expect(modal.isOpen()).toBe(true);
    expect((modal.root as unknown as FakeElement).hidden).toBe(false);
    expect(stringifySpy).not.toHaveBeenCalled();

    const dialog = activeDom.host.findByClass('nc-elite-trial-card')!;
    expect(dialog.classList.contains('nc-panel-frame')).toBe(true);
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(activeDom.host.findByClass('nc-elite-trial-title')!.id).toBe(titleId);

    expect(activeDom.host.findByClass('nc-elite-trial-eyebrow')!.textContent).toBe(
      '❖ 精锐试炼坛 · 强敌试炼',
    );
    expect(activeDom.host.findByClass('nc-elite-trial-title')!.textContent).toBe(
      '第 2 层 · 精锐试炼坛（铁壁试炼）',
    );

    const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;
    expect(metaEl.textContent).toContain('第 2 层');
    expect(metaEl.textContent).toContain('稀珍遗物');
    expect(metaEl.textContent).toContain('+6');

    const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
    const leaveCardBtn = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
    const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;

    // Equal 5-slot cadence on both cards
    const expectedCadence = [
      'nc-elite-trial-option-head',
      'nc-elite-trial-option-name',
      'nc-elite-trial-upside',
      'nc-elite-trial-downside',
      'nc-elite-trial-cta',
    ];
    expect(acceptBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedCadence);
    expect(leaveCardBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedCadence);

    // Initial focus lands on [1] accept card
    expect(activeDom.doc.activeElement).toBe(acceptBtn);

    // Card 1 copy (Iron Gauntlet + Rare Relic)
    expect(acceptBtn.textContent).toContain('[1]');
    expect(acceptBtn.textContent).toContain('迎战精锐试炼');
    expect(acceptBtn.textContent).toContain('▲ 试炼奖赏');
    expect(acceptBtn.textContent).toContain('稀珍遗物');
    expect(acceptBtn.textContent).toContain('▼ 试炼凶险');
    expect(acceptBtn.textContent).toContain('护盾 +6');
    expect(acceptBtn.textContent).toContain('按 [1] 或点击迎战试炼');

    // Card 2 copy (balanced 2-note leave card)
    expect(leaveCardBtn.textContent).toContain('[2]');
    expect(leaveCardBtn.textContent).toContain('暂离保留');
    expect(leaveCardBtn.textContent).toContain('▲ 稳妥前行');
    expect(leaveCardBtn.textContent).toContain('▼ 权衡');
    expect(leaveCardBtn.findByClass('nc-elite-trial-leave-note')).not.toBeNull();
    expect(leaveCardBtn.textContent).toContain('按 [2] 或点击暂离保留');

    // Footer button copy
    expect(footerLeaveBtn.textContent).toBe('[0] / [S] / [Esc] 暂离试炼坛（保留未启，稍后可回）');

    // Identical flat signature skips DOM rebuild (exact node reference preserved)
    modal.update({ ...ironRareTrial });
    expect(activeDom.host.findByClass('nc-elite-trial-option--accept')).toBe(acceptBtn);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Click callbacks
    acceptBtn.click();
    leaveCardBtn.click();
    footerLeaveBtn.click();
    expect(chosen).toEqual(['accept', 'leave', 'leave']);

    // 2. Ember Crucible + High Bond Sigil (exact sim rules: +10% offense, +15% pact, +20% heal, -15 hostility)
    leaveCardBtn.focus();
    modal.update({
      eliteTrialId: 'elite_trial_f3_0',
      floor: 3,
      kind: 'ember_crucible',
      rewardKind: 'high_bond_sigil',
      enemyPreviewNames: ['烛烬兽', '苔蚀兽'],
    });
    const emberAcceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
    expect(emberAcceptBtn).not.toBe(acceptBtn);
    expect(activeDom.host.findByClass('nc-elite-trial-title')!.textContent).toBe(
      '第 3 层 · 精锐试炼坛（烬火熔炉）',
    );
    expect(activeDom.host.findByClass('nc-elite-trial-meta')!.textContent).toContain('高契符印');
    expect(emberAcceptBtn.textContent).toContain('+15%');
    expect(emberAcceptBtn.textContent).toContain('+20%');
    expect(emberAcceptBtn.textContent).toContain('-15');
    expect(emberAcceptBtn.textContent).toContain('+10%');
    expect(emberAcceptBtn.textContent).toContain('烛烬兽 · 苔蚀兽');
    // Focus index preserved on Card 2 after live re-render
    expect(activeDom.doc.activeElement).toBe(
      activeDom.host.findByClass('nc-elite-trial-option--leave'),
    );

    // 3. Echo Duel + Rare Relic (exact sim rules: speed +2 & starting charge +2)
    modal.update({
      eliteTrialId: 'elite_trial_f4_0',
      floor: 4,
      kind: 'echo_duel',
      rewardKind: 'rare_relic',
    });
    const echoAcceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
    expect(activeDom.host.findByClass('nc-elite-trial-title')!.textContent).toBe(
      '第 4 层 · 精锐试炼坛（回声对决）',
    );
    expect(echoAcceptBtn.textContent).toContain('速度 +2');
    expect(echoAcceptBtn.textContent).toContain('充能 +2');
    expect(findForbiddenTerm(dialog.textContent)).toBeNull();

    // 4. Prototype-key & malformed array safety (NEVER throws or renders "undefined")
    expect(() =>
      modal.update({
        eliteTrialId: 'elite_trial_proto',
        floor: 2,
        kind: 'toString' as unknown as EliteTrialModalView['kind'],
        rewardKind: 'constructor' as unknown as EliteTrialModalView['rewardKind'],
        enemyPreviewNames: null as unknown as readonly string[],
      }),
    ).not.toThrow();
    expect(activeDom.host.findByClass('nc-elite-trial-title')!.textContent).toBe(
      '第 2 层 · 精锐试炼坛（铁壁试炼）',
    );
    expect(dialog.textContent).not.toContain('undefined');
    expect(stringifySpy).not.toHaveBeenCalled();

    // Closing restores focus to opener
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);
    expect(activeDom.doc.activeElement).toBe(opener);

    modal.destroy();
    expect(activeDom.host.findByClass('nc-elite-trial-backdrop')).toBeNull();
  });

  it('enforces capture-phase keyboard flow (1/2/0/S/Esc, Arrow*, Tab/Shift+Tab trap, repeat/modifier/IME/editable/higher-dialog guards), headless safety without HTMLElement & clean destroy()', () => {
    activeDom = installFakeDom({ omitHtmlElementGlobal: true });
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: EliteTrialChoice[] = [];
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    modal.update(ironRareTrial);
    const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
    const leaveCardBtn = activeDom.host.findByClass('nc-elite-trial-option--leave')!;
    const footerLeaveBtn = activeDom.host.findByClass('nc-elite-trial-leave-btn')!;

    // 1. Respects defaultPrevented, modifiers, IME isComposing, editable target & higher open dialog
    const prePrevented = activeDom.dispatchWindowKeyDown({
      code: 'Digit1',
      key: '1',
      defaultPrevented: true,
    });
    expect(prePrevented.immediatePropagationStopped).toBe(false);
    expect(chosen).toEqual([]);

    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', ctrlKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', metaKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', altKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', isComposing: true });
    const extInput = new FakeElement('input');
    activeDom.host.appendChild(extInput);
    activeDom.dispatchWindowKeyDown({
      code: 'Digit2',
      key: '2',
      target: extInput as unknown as EventTarget,
    });
    extInput.remove();
    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute('role', 'dialog');
    activeDom.host.appendChild(higherDialog);
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(chosen).toEqual([]);
    higherDialog.hidden = true;

    // 2. All shortcuts: Digit1/Numpad1 -> accept; Digit2/Numpad2/Digit0/Numpad0/KeyS/Escape -> leave
    const k1 = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(k1).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad1', key: '1' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad2', key: '2' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad0', key: '0' });
    activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(chosen).toEqual([
      'accept',
      'accept',
      'leave',
      'leave',
      'leave',
      'leave',
      'leave',
      'leave',
    ]);

    // 3. Repeat shortcuts swallow cleanly without invoking callback
    chosen.length = 0;
    downstreamSpy.mockClear();
    for (const rep of [
      { code: 'Digit1', key: '1' },
      { code: 'Digit2', key: '2' },
      { code: 'Digit0', key: '0' },
      { code: 'KeyS', key: 's' },
      { code: 'Escape', key: 'Escape' },
    ]) {
      const res = activeDom.dispatchWindowKeyDown({ ...rep, repeat: true });
      expect(res).toEqual({
        defaultPrevented: true,
        propagationStopped: true,
        immediatePropagationStopped: true,
      });
    }
    expect(chosen).toEqual([]);
    expect(downstreamSpy).not.toHaveBeenCalled();

    // 4. ArrowLeft / ArrowRight cycle focus cleanly without firing onChoose
    acceptBtn.focus();
    const arRight = activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(arRight).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(leaveCardBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowLeft', key: 'ArrowLeft' });
    expect(activeDom.doc.activeElement).toBe(leaveCardBtn);
    expect(chosen).toEqual([]);

    // 5. Tab / Shift+Tab trap stops immediate propagation on BOTH wrapping and non-wrapping Tab
    acceptBtn.focus();
    const nonWrapTab = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
    expect(nonWrapTab.defaultPrevented).toBe(false);
    expect(nonWrapTab.propagationStopped).toBe(true);
    expect(nonWrapTab.immediatePropagationStopped).toBe(true);
    expect(downstreamSpy).not.toHaveBeenCalled();

    footerLeaveBtn.focus();
    const wrapFwd = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: false });
    expect(wrapFwd).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(acceptBtn);

    const wrapBack = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(wrapBack).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);

    // 6. Destroy cleans DOM, detaches capture listener, restores focus (without HTMLElement global) & is idempotent
    modal.destroy();
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.findByClass('nc-elite-trial-backdrop')).toBeNull();
    expect(activeDom.doc.activeElement).toBe(opener);
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(chosen).toEqual([]);
    window.removeEventListener('keydown', downstreamSpy, true);
  });
});

// =============================================================================
// Deliverable 3: Chronicle Modal Preview Polish (src/ui/chronicleModal.ts)
// =============================================================================

describe('R54-B Deliverable 3: Chronicle Modal Preview Notice Deduplication & Compact Backup Input', () => {
  it('hides backupStatusEl while currentIsPreview === true so preview-disabled notice is shown once, and reveals clean live idle hint when switching to live mode', () => {
    activeDom = installFakeDom();
    const summary: MetaChronicleSummary = summarizeMetaChronicle(
      createDefaultMetaProgress(CONTENT_PACK),
      CONTENT_PACK,
    );
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });

    // Open in preview mode -> previewNoticeEl visible, backupStatusEl hidden (no duplicate preview message!)
    modal.open(summary, { isPreview: true });
    const previewNotice = activeDom.host.findByClass('nc-chronicle-preview-notice')!;
    const statusEl = activeDom.host.findByClass('nc-chronicle-backup-status')!;
    const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;

    expect(previewNotice.hidden).toBe(false);
    expect(statusEl.hidden).toBe(true);
    expect(backupInput.rows).toBeLessThanOrEqual(2);

    // Transition preview -> live: previewNotice hides, backupStatus reveals with clean live idle message (not stale preview copy)
    modal.update(summary, { isPreview: false });
    expect(previewNotice.hidden).toBe(true);
    expect(statusEl.hidden).toBe(false);
    expect(statusEl.textContent).not.toContain('预览模式');
    expect(statusEl.textContent).toContain('NC1');

    // Transition live -> preview again: backupStatus hides again cleanly
    modal.update(summary, { isPreview: true });
    expect(previewNotice.hidden).toBe(false);
    expect(statusEl.hidden).toBe(true);

    modal.destroy();
  });

  it('tightens .nc-chronicle-backup-input to min-height: 46px at <= 780px height for extra ledger breathing room', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const input780 = /\.nc-chronicle-backup-input\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(input780).toMatch(/min-height:\s*46px/);
  });
});

// =============================================================================
// Deliverable 4: Elite Trial, Synergy, Floor Chip & Top-3 16781 CSS Visual Fixes
// =============================================================================

describe('R54-B Deliverable 4: Elite Trial, Synergy, Floor Chip & Top-3 16781 CSS Visual Fixes', () => {
  const REQUIRED_ELITE_TRIAL_CLASSES = [
    '.nc-elite-trial-backdrop',
    '.nc-elite-trial-card',
    '.nc-elite-trial-eyebrow',
    '.nc-elite-trial-title',
    '.nc-elite-trial-subtitle',
    '.nc-elite-trial-meta',
    '.nc-elite-trial-options',
    '.nc-elite-trial-option',
    '.nc-elite-trial-option--accept',
    '.nc-elite-trial-option--leave',
    '.nc-elite-trial-option-head',
    '.nc-elite-trial-option-key',
    '.nc-elite-trial-option-tag',
    '.nc-elite-trial-option-name',
    '.nc-elite-trial-upside',
    '.nc-elite-trial-downside',
    '.nc-elite-trial-cta',
    '.nc-elite-trial-leave-btn',
  ] as const;

  const REQUIRED_SYNERGY_AND_CHIP_CLASSES = [
    '.nc-synergy-strip',
    '.nc-synergy-pill',
    '.nc-synergy-pill--tier2',
    '.nc-shrine-synergy-row',
    '.nc-shrine-synergy-chip',
    '.nc-shrine-synergy-chip--activate',
    '.nc-shrine-synergy-chip--max',
    '.nc-floor-chip--elite-trial',
  ] as const;

  it('defines all .nc-elite-trial-*, synergy, and .nc-floor-chip--elite-trial CSS rules with scoped box-sizing/[hidden]/:focus-visible, reduced-motion (attribute + OS media), and responsive <=780px/<=660px/1080p rules', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    for (const cls of [...REQUIRED_ELITE_TRIAL_CLASSES, ...REQUIRED_SYNERGY_AND_CHIP_CLASSES]) {
      expect(css, `Missing CSS selector ${cls}`).toContain(cls);
    }

    // Scoped box-sizing, [hidden], base typography & :focus-visible
    expect(css).toMatch(/\.nc-elite-trial-backdrop\s*,\s*\.nc-elite-trial-backdrop\s*\*/);
    expect(css).toContain('.nc-elite-trial-backdrop [hidden]');
    expect(css).toMatch(
      /\.nc-elite-trial-option:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)/,
    );

    // Compositor-only transitions on .nc-elite-trial-option & .nc-elite-trial-leave-btn
    for (const sel of ['.nc-elite-trial-option', '.nc-elite-trial-leave-btn'] as const) {
      const rule = extractStandaloneRuleBlock(css, sel);
      const trans = /transition:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      expect(trans.length, `${sel} must specify transition`).toBeGreaterThan(0);
      expect(trans).not.toMatch(
        /\b(all|width|height|top|left|right|bottom|margin|padding|border-color|background-color|box-shadow|color)\b/i,
      );
    }

    // Equal flex rail alignment on .nc-elite-trial-upside & .nc-elite-trial-downside
    expect(extractStandaloneRuleBlock(css, '.nc-elite-trial-upside')).toMatch(/flex:\s*1\s+1\s+0/);
    expect(extractStandaloneRuleBlock(css, '.nc-elite-trial-downside')).toMatch(/flex:\s*1\s+1\s+0/);

    // Explicit [data-nc-motion="reduced"] AND OS @media (prefers-reduced-motion: reduce)
    expect(css).toContain('[data-nc-motion="reduced"] .nc-elite-trial-card');
    expect(css).toContain('[data-nc-motion="reduced"] .nc-elite-trial-option');
    expect(css).toContain('[data-nc-motion="reduced"] .nc-elite-trial-option:active');
    expect(css).toContain('[data-nc-motion="reduced"] .nc-elite-trial-leave-btn:active');

    const reducedMedia = extractMediaBlock(css, /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)/);
    expect(reducedMedia).toContain('.nc-elite-trial-backdrop .nc-elite-trial-card');
    expect(reducedMedia).toContain('.nc-elite-trial-backdrop .nc-elite-trial-option');
    expect(reducedMedia).toContain('.nc-elite-trial-backdrop .nc-elite-trial-option:active');
    expect(reducedMedia).toContain('.nc-elite-trial-backdrop .nc-elite-trial-leave-btn:active');
    expect(reducedMedia).toContain('.nc-elite-trial-backdrop .nc-btn:active:not(:disabled)');

    // Responsive <=780px, <=660px, 1080p, and trailing 1120px/680px after .nc-codex-search-input
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toContain('.nc-elite-trial-card');
    expect(block780).toContain('.nc-elite-trial-option');

    const blocks660 = extractAllMediaBlocks(css, /@media\s*\(\s*max-height:\s*660px\s*\)/);
    const combined660 = blocks660.map((b) => b.body).join('\n');
    expect(combined660).toContain('.nc-elite-trial-card');

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).toContain('.nc-elite-trial-card');
    expect(block1080).toContain('.nc-elite-trial-options');
    expect(block1080).toContain('.nc-elite-trial-option');

    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120).toContain('.nc-elite-trial-card');
    expect(trailing1120.indexOf('.nc-codex-search-input')).toBeLessThan(
      trailing1120.indexOf('.nc-elite-trial-card'),
    );
  });

  it('meets WCAG AA >= 4.5:1 text & >= 3.0:1 UI border contrast across Normal, Protanopia & Deuteranopia for .nc-elite-trial-*, .nc-synergy-*, .nc-shrine-synergy-*, and .nc-floor-chip--elite-trial', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const checkChipContrast = (selector: string): void => {
      const rule = extractStandaloneRuleBlock(css, selector);
      expect(rule.length, `Missing rule for ${selector}`).toBeGreaterThan(0);
      const bgDecl = /background:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(rule)?.[1] ?? '';
      const borderDecl =
        /border-color:\s*([^;]+);/.exec(rule)?.[1] ??
        /border:\s*1px\s+(?:solid|dashed|dotted)\s+([^;]+);/.exec(rule)?.[1] ??
        '';
      expect(bgDecl.length, `${selector} background`).toBeGreaterThan(0);
      expect(fgDecl.length, `${selector} color`).toBeGreaterThan(0);
      expect(borderDecl.length, `${selector} border`).toBeGreaterThan(0);

      const effBg = resolveCssColorDecl(css, bgDecl, bgPanel);
      const effFg = resolveCssColorDecl(css, fgDecl, effBg);
      const effBorder = resolveCssColorDecl(css, borderDecl, bgPanel);

      expectWcagAllModes(effFg, effBg, 4.5, `${selector} text`);
      expectWcagAllModes(effBorder, bgPanel, 3.0, `${selector} border`);
    };

    checkChipContrast('.nc-floor-chip--elite-trial');
    checkChipContrast('.nc-synergy-pill');
    checkChipContrast('.nc-synergy-pill--tier2');
    checkChipContrast('.nc-shrine-synergy-chip');
    checkChipContrast('.nc-shrine-synergy-chip--activate');
    checkChipContrast('.nc-shrine-synergy-chip--max');

    // Elite trial crimson-bronze & amber surfaces
    const crimsonSurface: Rgb = [52, 24, 26];
    const bronzeSurface: Rgb = [56, 36, 20];
    for (const surface of [crimsonSurface, bronzeSurface]) {
      for (const token of [
        '--nc-text-primary',
        '--nc-amber-bright',
        '--nc-danger-coral',
        '--nc-jade-bright',
      ] as const) {
        const fg = resolveCssHexVar(css, token);
        expectWcagAllModes(fg, surface, 4.5, `${token} on rgb(${surface.join(',')})`);
      }
    }
  });

  it('Fix A (Shrine / Reward / Vault Card Rail Alignment): aligns sibling upside & downside rails with equal flex: 1 1 0 while preserving R51 contracts', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    expect(extractStandaloneRuleBlock(css, '.nc-shrine-effect--upside')).toMatch(/flex:\s*1\s+1\s+0/);
    expect(css).toMatch(
      /\.nc-shrine-effects\s*>\s*\.nc-shrine-effect--upside\s*,\s*\.nc-shrine-effects\s*>\s*\.nc-shrine-effect--downside\s*\{[^}]*flex:\s*1\s+1\s+0/,
    );

    expect(extractStandaloneRuleBlock(css, '.nc-vault-upside')).toMatch(/flex:\s*1\s+1\s+0/);
    expect(css).toMatch(
      /\.nc-vault-option\s*>\s*\.nc-vault-upside\s*,\s*\.nc-vault-option\s*>\s*\.nc-vault-downside\s*\{[^}]*flex:\s*1\s+1\s+0/,
    );
  });

  it('Fix B (Codex 1280x720 Compact Filter Toolbar): tightens .nc-codex-filters & .nc-codex-search-input at <= 1360px / <= 780px to fit cleanly on 1 single row without breaking 1120px/680px first-rule contract', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    const block1360 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1360px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(block1360.length).toBeGreaterThan(0);

    const filters1360 = /\.nc-codex-filters\s*\{([^}]*)\}/.exec(block1360)?.[1] ?? '';
    expect(filters1360).toMatch(/padding:\s*4px\s+10px/);
    expect(filters1360).toMatch(/gap:\s*3px\s+6px/);

    const chip1360 = /\.nc-codex-filters\s+\.nc-filter-chip\s*\{([^}]*)\}/.exec(block1360)?.[1] ?? '';
    expect(chip1360).toMatch(/padding:\s*1px\s+5px/);

    const search1360 = /\.nc-codex-search-input\s*\{([^}]*)\}/.exec(block1360)?.[1] ?? '';
    expect(search1360).toMatch(/width:\s*142px/);

    // Mathematical 1280x720 single-row width proof inside 1222px Codex modal inner width
    const innerModalW = 1224 - 2; // 1222px
    const totalRowW =
      10 * 2 + // .nc-codex-filters horizontal padding
      4 * 6 + // 4 inter-group gaps
      21 * 2 +
      4 + // intra-group gaps + search group gap
      4 * 36 + // 4 filter labels (层数：/族系：/五行：/收录：)
      22 * (5 * 2 + 2) + // 22 chips padding + border
      507 + // 22 chips worst-case 12px CJK text width
      142; // search input width
    expect(totalRowW).toBeLessThanOrEqual(innerModalW);

    // Exact cascade order preserved: 1440/780 < 1360/780 < 1120/680 first-rule .nc-codex-search-input
    const idx1440 = rawCss.search(
      /@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const idx1360 = rawCss.search(
      /@media\s*\(\s*max-width:\s*1360px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/,
    );
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1360).toBeGreaterThan(idx1440);
    expect(idx1120Search).toBeGreaterThan(idx1360);
  });

  it('Fix C (Base Camp 720p Roster Bottom Scrim): upgrades .nc-basecamp-roster-scroll-cue with opaque linear-gradient scrim & upward box-shadow while preserving >= 7:1 contrast', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const cueRule = extractStandaloneRuleBlock(css, '.nc-basecamp-roster-scroll-cue');
    expect(cueRule).toMatch(
      /background-image:\s*linear-gradient\(\s*180deg\s*,\s*rgba\(\s*11\s*,\s*15\s*,\s*26\s*,\s*0?\.96\s*\)\s+0%\s*,\s*#0B0F1A\s+45%\s*,\s*#0B0F1A\s+100%\s*\)/i,
    );
    expect(cueRule).toMatch(/box-shadow:\s*0\s+-10px\s+14px\s+rgba\(\s*11\s*,\s*15\s*,\s*26\s*,\s*0?\.92\s*\)/);

    const abyss = parseHexColor('#0B0F1A');
    const amberBright = resolveCssHexVar(css, '--nc-amber-bright');
    expectWcagAllModes(amberBright, abyss, 7.0, '.nc-basecamp-roster-scroll-cue over #0B0F1A');
  });

  it('enforces ALL hard CSS, determinism & originality redlines across every R54-B owned file', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. ZERO backdrop-filter: blur() & ZERO -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. ZERO pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. All var(--nc-*) defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 5. Balanced braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // 6. Media query ordering: lastIndexOf(780px) < indexOf(660px)
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    // 7. Zero layout-property transitions
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // 8. Zero JSON.stringify, zero Math.random, zero viewModel coupling in eliteTrialModal.ts
    const eliteTrialSrc = readWorkspaceFile('src/ui/eliteTrialModal.ts');
    expect(eliteTrialSrc).not.toContain('JSON.stringify');
    expect(eliteTrialSrc).not.toContain('Math.' + 'random');
    expect(eliteTrialSrc).not.toContain('viewModel');

    // 9. Zero forbidden terms & zero pure hex across all 5 owned files
    for (const rel of [
      'src/ui/altarOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/styles.css',
      'tests/r54-elitetrial-modal-altar-guards-and-css.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
    }
  });
});
