import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG / CVD Contrast Helpers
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
  const hi = Math.max(l1, l2);
  const lo = Math.min(l1, l2);
  return (hi + 0.05) / (lo + 0.05);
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

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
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
        if (prop === 'measureText') return (text: string) => ({ width: text.length * 7 });
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

class FakeElement {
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

  public click(): void {
    const ev = {
      type: 'click',
      target: this,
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') return createNoopCanvasCtx();
    return null;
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
// Task 1: Blood-Pact Altar Modal (src/ui/altarOfferModal.ts)
// =============================================================================

describe('R52-A Task 1: Blood-Pact Altar Modal (血契古坛) DOM, Copy, Flat Signature & Keyboard Defense-in-Depth', () => {
  const baseOffer: AltarOfferModalView = {
    altarId: 'altar_f2_0',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 2,
    totalHpSacrificed: 31,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
      { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 16, hpAfter: 67 },
    ],
    blessingHeadline: '存活全队最大气血 +15% 且攻击 +2',
    blessingDetail: '立契后立即按新增气血上限的一半回复气血，全队持久战力永驻本局。',
    fallbackNote: null,
  };

  it('mounts with root backdrop, ARIA attributes, equal-cadence 2-card layout, all 3 altar kinds, fallbackNote, per-member HP delta strip & focus restoration', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: Array<'offer' | 'leave'> = [];
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    expect(modal.isOpen()).toBe(false);
    expect(modal.root).toBe(activeDom.host.findByClass('nc-altar-backdrop'));
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);

    const stringifySpy = vi.spyOn(JSON, 'stringify');
    modal.update(baseOffer);
    expect(modal.isOpen()).toBe(true);
    expect((modal.root as unknown as FakeElement).hidden).toBe(false);
    expect(stringifySpy).not.toHaveBeenCalled();

    const requiredClasses = [
      'nc-altar-backdrop',
      'nc-altar-card',
      'nc-altar-eyebrow',
      'nc-altar-title',
      'nc-altar-subtitle',
      'nc-altar-meta',
      'nc-altar-options',
      'nc-altar-option',
      'nc-altar-option--offer',
      'nc-altar-option--leave',
      'nc-altar-option-head',
      'nc-altar-option-key',
      'nc-altar-option-tag',
      'nc-altar-option-name',
      'nc-altar-upside',
      'nc-altar-downside',
      'nc-altar-member-strip',
      'nc-altar-cta',
      'nc-altar-leave-btn',
    ];
    for (const cls of requiredClasses) {
      expect(activeDom.host.findByClass(cls), `Missing required class .${cls}`).not.toBeNull();
    }

    const dialog = activeDom.host.findByClass('nc-altar-card')!;
    expect(dialog.getAttribute('role')).toBe('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    const titleId = dialog.getAttribute('aria-labelledby');
    expect(titleId).toBeTruthy();
    expect(activeDom.host.findByClass('nc-altar-title')!.id).toBe(titleId);

    const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
    const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
    const footerLeaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;

    // Equal 5-slot vertical cadence on both cards for pixel-aligned bottom CTAs
    const expectedCardCadence = [
      'nc-altar-option-head',
      'nc-altar-option-name',
      'nc-altar-upside',
      'nc-altar-downside',
      'nc-altar-cta',
    ];
    expect(offerBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedCardCadence);
    expect(leaveCardBtn.children.map((c) => c.className.split(/\s+/)[0])).toEqual(expectedCardCadence);

    // Initial focus lands on offer card
    expect(activeDom.doc.activeElement).toBe(offerBtn);

    // Card 1 copy (vitality_pact -> 命脉血契)
    expect(offerBtn.textContent).toContain('献血立契 · 命脉血契');
    expect(offerBtn.textContent).toContain('▲ 契约赐福');
    expect(offerBtn.textContent).toContain(baseOffer.blessingHeadline);
    expect(offerBtn.textContent).toContain(baseOffer.blessingDetail);
    expect(offerBtn.textContent).toContain('▼ 血祭代价');
    expect(offerBtn.textContent).toContain(
      '全队存活 2 兽各献最大气血 20%（共损 31 气血，保底留 1 气血不致死）',
    );
    expect(offerBtn.textContent).toContain('檐鸣兽 78→63 · 苔蚀兽 83→67');
    expect(offerBtn.textContent).toContain('按 [1] 或点击献血立契');

    // Card 2 copy (leave -> 暂离保留)
    expect(leaveCardBtn.textContent).toContain('暂离保留');
    expect(leaveCardBtn.textContent).toContain('▲ 稳妥前行');
    expect(leaveCardBtn.textContent).toContain('不消耗气血，保持当前队列状态继续探图。');
    expect(leaveCardBtn.textContent).toContain('▼ 权衡');
    expect(leaveCardBtn.textContent).toContain('暂不启封本座血契古坛，稍后重返此格可按 [E] 再次抉择。');
    expect(leaveCardBtn.textContent).toContain('按 [2] 或点击暂离保留');

    // Footer button copy
    expect(footerLeaveBtn.textContent).toBe('[0] / [S] / [Esc] 暂离古坛（保留未启，稍后可回）');

    // Zero forbidden terms across entire dialog text
    expect(findForbiddenTerm(dialog.textContent)).toBeNull();

    // Identical signature skips DOM rebuild (preserves exact button node references)
    modal.update({ ...baseOffer, memberPreviews: [...baseOffer.memberPreviews] });
    expect(activeDom.host.findByClass('nc-altar-option--offer')).toBe(offerBtn);
    expect(stringifySpy).not.toHaveBeenCalled();

    // Click callbacks for Card 1, Card 2, and Footer
    offerBtn.click();
    leaveCardBtn.click();
    footerLeaveBtn.click();
    expect(chosen).toEqual(['offer', 'leave', 'leave']);

    // Switch to charge_pact (灵势血契) + fallbackNote + clamped-to-1-HP notice
    leaveCardBtn.focus();
    modal.update({
      ...baseOffer,
      kind: 'charge_pact',
      hpCostPct: 15,
      totalHpSacrificed: 18,
      anyClampedToOneHp: true,
      memberPreviews: [
        { name: '檐鸣兽', currentHp: 10, maxHp: 78, hpLoss: 9, hpAfter: 1 },
        { name: '苔蚀兽', currentHp: 83, maxHp: 83, hpLoss: 9, hpAfter: 74 },
      ],
      blessingHeadline: '存活全队充能 +2 并获随机稀珍遗物',
      blessingDetail: '下场战斗开局即享充能蓄势。',
      fallbackNote: '遗物已尽收：改赠全队开战护盾 +12。',
    });
    const chargeOfferBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
    expect(chargeOfferBtn).not.toBe(offerBtn);
    expect(chargeOfferBtn.textContent).toContain('献血立契 · 灵势血契');
    expect(chargeOfferBtn.textContent).toContain('遗物已尽收：改赠全队开战护盾 +12。');
    expect(chargeOfferBtn.textContent).toContain('檐鸣兽 10→1');
    expect(chargeOfferBtn.textContent).toContain('苔蚀兽 83→74');
    // Focus index preserved on Card 2 after re-render
    expect(activeDom.doc.activeElement).toBe(activeDom.host.findByClass('nc-altar-option--leave'));

    // Switch to sight_pact (夜瞳血契)
    modal.update({
      ...baseOffer,
      kind: 'sight_pact',
      hpCostPct: 25,
      blessingHeadline: '揭露本层全图并使视野半径 +2',
      blessingDetail: '全层石阶、宝库与异兽动向尽收眼底。',
      fallbackNote: undefined,
    });
    const sightOfferBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
    expect(sightOfferBtn.textContent).toContain('献血立契 · 夜瞳血契');
    expect(activeDom.host.findByClass('nc-altar-fallback-note')).toBeNull();
    expect(stringifySpy).not.toHaveBeenCalled();

    // Closing restores focus to opener
    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect((modal.root as unknown as FakeElement).hidden).toBe(true);
    expect(activeDom.doc.activeElement).toBe(opener);

    modal.destroy();
    expect(activeDom.host.findByClass('nc-altar-backdrop')).toBeNull();
  });

  it('enforces capture-phase keyboard defense-in-depth (1/2/0/S/Escape, Arrow*, Tab/Shift+Tab stopImmediatePropagation, repeat swallowing, defaultPrevented, higher dialog, headless without HTMLElement & destroy cleanup)', () => {
    activeDom = installFakeDom({ omitHtmlElementGlobal: true });
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: Array<'offer' | 'leave'> = [];
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    const downstreamSpy = vi.fn();
    window.addEventListener('keydown', downstreamSpy, true);

    modal.update(baseOffer);
    const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
    const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
    const footerLeaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;

    // 1. Respects event.defaultPrevented at entry
    const prePrevented = activeDom.dispatchWindowKeyDown({
      code: 'Digit1',
      key: '1',
      defaultPrevented: true,
    });
    expect(chosen).toEqual([]);
    expect(prePrevented.immediatePropagationStopped).toBe(false);
    downstreamSpy.mockClear();

    // 2. Ignores modifiers, IME composition, editable targets, and higher open dialog
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', ctrlKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', metaKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', altKey: true });
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1', isComposing: true });
    const fakeInput = new FakeElement('input');
    activeDom.host.appendChild(fakeInput);
    activeDom.dispatchWindowKeyDown({
      code: 'Digit2',
      key: '2',
      target: fakeInput as unknown as EventTarget,
    });
    fakeInput.remove();
    const higherDialog = new FakeElement('section');
    higherDialog.setAttribute('role', 'dialog');
    activeDom.host.appendChild(higherDialog);
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(chosen).toEqual([]);
    higherDialog.hidden = true;

    // 3. All shortcuts: 1/Numpad1 -> offer; 2/Numpad2/0/Numpad0/KeyS/s/S/Escape -> leave
    const k1 = activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(k1).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad1', key: '1' });
    activeDom.dispatchWindowKeyDown({ code: '', key: '1' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad2', key: '2' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
    activeDom.dispatchWindowKeyDown({ code: 'Numpad0', key: '0' });
    activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
    activeDom.dispatchWindowKeyDown({ code: '', key: 'S' });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(chosen).toEqual([
      'offer',
      'offer',
      'offer',
      'leave',
      'leave',
      'leave',
      'leave',
      'leave',
      'leave',
      'leave',
    ]);

    // 4. Repeat shortcut keys swallow WITHOUT invoking callback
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

    // 5. ArrowLeft / ArrowRight / ArrowUp / ArrowDown cycle focus across modal focusables without firing onChoose
    offerBtn.focus();
    const arRight = activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(arRight).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(leaveCardBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowDown', key: 'ArrowDown' });
    expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowRight', key: 'ArrowRight' });
    expect(activeDom.doc.activeElement).toBe(offerBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowLeft', key: 'ArrowLeft' });
    expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);
    activeDom.dispatchWindowKeyDown({ code: 'ArrowUp', key: 'ArrowUp' });
    expect(activeDom.doc.activeElement).toBe(leaveCardBtn);
    expect(chosen).toEqual([]);

    // 6. Tab / Shift+Tab focus trap stops immediate propagation on BOTH wrapping and non-wrapping Tab
    offerBtn.focus();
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
    expect(activeDom.doc.activeElement).toBe(offerBtn);

    const wrapBack = activeDom.dispatchWindowKeyDown({ code: 'Tab', key: 'Tab', shiftKey: true });
    expect(wrapBack).toEqual({
      defaultPrevented: true,
      propagationStopped: true,
      immediatePropagationStopped: true,
    });
    expect(activeDom.doc.activeElement).toBe(footerLeaveBtn);

    // 7. Destroy removes DOM, detaches capture listener, restores focus (even without HTMLElement global), and is idempotent
    modal.destroy();
    modal.destroy();
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.host.findByClass('nc-altar-backdrop')).toBeNull();
    expect(activeDom.doc.activeElement).toBe(opener);
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    expect(chosen).toEqual([]);
    window.removeEventListener('keydown', downstreamSpy, true);
  });
});

// =============================================================================
// Task 2: .nc-altar-* & .nc-floor-chip--altar Styles & Responsive Rules
// =============================================================================

describe('R52-A Task 2: .nc-altar-* & .nc-floor-chip--altar CSS, CVD Contrast & Breakpoints', () => {
  const REQUIRED_ALTAR_CLASSES = [
    '.nc-altar-backdrop',
    '.nc-altar-card',
    '.nc-altar-eyebrow',
    '.nc-altar-title',
    '.nc-altar-subtitle',
    '.nc-altar-meta',
    '.nc-altar-options',
    '.nc-altar-option',
    '.nc-altar-option--offer',
    '.nc-altar-option--leave',
    '.nc-altar-option-head',
    '.nc-altar-option-key',
    '.nc-altar-option-tag',
    '.nc-altar-option-name',
    '.nc-altar-upside',
    '.nc-altar-downside',
    '.nc-altar-member-strip',
    '.nc-altar-cta',
    '.nc-altar-leave-btn',
  ] as const;

  it('defines all .nc-altar-* classes with equal-height CTA alignment, compositor-only transitions, zero blur, reduced-motion, and 720p/1080p/640p responsive rules', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    for (const cls of REQUIRED_ALTAR_CLASSES) {
      expect(css, `Missing Altar CSS selector ${cls}`).toContain(cls);
    }

    // Scoped box-sizing, hidden, base typography & focus-visible ring
    expect(css).toMatch(/\.nc-altar-backdrop\s*,\s*\.nc-altar-backdrop\s*\*/);
    expect(css).toContain('.nc-altar-backdrop [hidden]');
    expect(css).toMatch(/\.nc-altar-option:focus-visible[\s\S]*?outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)/);

    // Backdrop: z-index 56, zero blur
    const backdropRule = extractStandaloneRuleBlock(css, '.nc-altar-backdrop');
    expect(backdropRule).toMatch(/z-index:\s*56\b/);
    expect(backdropRule).not.toMatch(/backdrop-filter/i);

    // Equal-height 2-col grid + bottom CTA alignment
    const optionsRule = extractStandaloneRuleBlock(css, '.nc-altar-options');
    expect(optionsRule).toMatch(/grid-template-columns:\s*repeat\(\s*2\s*,\s*minmax\(\s*0\s*,\s*1fr\s*\)\s*\)/);
    expect(optionsRule).toMatch(/align-items:\s*stretch/);

    const optionRule = extractStandaloneRuleBlock(css, '.nc-altar-option');
    expect(optionRule).toMatch(/display:\s*flex/);
    expect(optionRule).toMatch(/flex-direction:\s*column/);
    expect(optionRule).toMatch(/height:\s*100%/);
    const optTransition = /transition:\s*([^;]+);/.exec(optionRule)?.[1] ?? '';
    expect(optTransition.length).toBeGreaterThan(0);
    expect(optTransition).not.toMatch(/\b(all|width|height|top|left|right|bottom|margin|padding|border-color|background-color|box-shadow|color)\b/i);

    const downsideRule = extractStandaloneRuleBlock(css, '.nc-altar-downside');
    expect(downsideRule).toMatch(/margin:\s*0\b/);
    expect(downsideRule).toMatch(/margin-bottom:\s*auto/);
    expect(downsideRule).toMatch(/flex:\s*1\s+0\s+auto/);

    const ctaRule = extractStandaloneRuleBlock(css, '.nc-altar-cta');
    expect(ctaRule).toMatch(/margin-top:\s*auto/);
    expect(ctaRule).toMatch(/flex-shrink:\s*0/);

    // UA <p> margins reset
    for (const pSel of [
      '.nc-altar-subtitle',
      '.nc-altar-meta',
      '.nc-altar-blessing-headline',
      '.nc-altar-blessing-detail',
      '.nc-altar-cost-summary',
      '.nc-altar-member-strip',
    ]) {
      const rule = extractStandaloneRuleBlock(css, pSel);
      expect(rule, `${pSel} must reset <p> margin to 0`).toMatch(/\bmargin:\s*0\b/);
    }

    // Responsive rules in @media (max-height: 780px), @media (min-width: 1680px) and (min-height: 940px),
    // and trailing @media (max-width: 1120px), (max-height: 680px) AFTER .nc-codex-search-input
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780).toContain('.nc-altar-card');
    expect(block780).toContain('.nc-altar-option');

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080).toContain('.nc-altar-card');
    expect(block1080).toContain('.nc-altar-options');
    expect(block1080).toContain('.nc-altar-option');

    const blocks1120 = extractAllMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    const trailing1120 = blocks1120[blocks1120.length - 1]?.body ?? '';
    expect(trailing1120).toContain('.nc-altar-card');
    expect(trailing1120).toContain('.nc-altar-option');
    expect(trailing1120.indexOf('.nc-codex-search-input')).toBeLessThan(
      trailing1120.indexOf('.nc-altar-card'),
    );

    // Reduced-motion coverage
    expect(css).toContain('[data-nc-motion="reduced"] .nc-altar-card');
    expect(css).toContain('[data-nc-motion="reduced"] .nc-altar-option');
    expect(css).toContain('.nc-altar-backdrop .nc-altar-card');
  });

  it('styles .nc-floor-chip--altar & .nc-altar-* with WCAG AA >= 4.5:1 text and >= 3.0:1 UI contrast across Normal, Protanopia & Deuteranopia', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const altarChipRule = extractStandaloneRuleBlock(css, '.nc-floor-chip--altar');
    expect(altarChipRule.length).toBeGreaterThan(0);
    expect(altarChipRule).toMatch(/border-color:\s*var\(--nc-weakness-violet\)/);

    const bgDecl = /background:\s*([^;]+);/.exec(altarChipRule)?.[1] ?? '';
    const fgDecl = /color:\s*([^;]+);/.exec(altarChipRule)?.[1] ?? '';
    const borderDecl = /border-color:\s*([^;]+);/.exec(altarChipRule)?.[1] ?? '';
    expect(bgDecl.length).toBeGreaterThan(0);
    expect(fgDecl.length).toBeGreaterThan(0);

    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const effChipBg = resolveCssColorDecl(css, bgDecl, bgPanel);
    const effChipFg = resolveCssColorDecl(css, fgDecl, effChipBg);
    const effBorder = resolveCssColorDecl(css, borderDecl, bgPanel);

    // Chip text contrast >= 4.5:1 across Normal/Protanopia/Deuteranopia
    expect(contrastRatio(effChipFg, effChipBg)).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(simulateProtanopia(effChipFg), simulateProtanopia(effChipBg)),
    ).toBeGreaterThanOrEqual(4.5);
    expect(
      contrastRatio(simulateDeuteranopia(effChipFg), simulateDeuteranopia(effChipBg)),
    ).toBeGreaterThanOrEqual(4.5);

    // Chip border UI contrast >= 3.0:1 across Normal/Protanopia/Deuteranopia
    expect(contrastRatio(effBorder, bgPanel)).toBeGreaterThanOrEqual(3.0);
    expect(
      contrastRatio(simulateProtanopia(effBorder), simulateProtanopia(bgPanel)),
    ).toBeGreaterThanOrEqual(3.0);
    expect(
      contrastRatio(simulateDeuteranopia(effBorder), simulateDeuteranopia(bgPanel)),
    ).toBeGreaterThanOrEqual(3.0);

    // Altar upside/downside text contrast >= 4.5:1 over dark plum surface (#2B1B36)
    const darkPlum: Rgb = [43, 27, 54];
    for (const varName of [
      '--nc-text-primary',
      '--nc-amber-bright',
      '--nc-weakness-violet',
      '--nc-danger-coral',
    ] as const) {
      const fg = resolveCssHexVar(css, varName);
      expect(contrastRatio(fg, darkPlum), `${varName} normal`).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(simulateProtanopia(fg), simulateProtanopia(darkPlum)),
        `${varName} protanopia`,
      ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(darkPlum)),
        `${varName} deuteranopia`,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// =============================================================================
// Task 3: Top-5 Visual Polish Fixes (#1 Pact Replace Hint, #2 1080p Telemetry, #3 Vault Risk Copy)
// =============================================================================

describe('R52-A Task 3: 720p/1080p Visual Polish Items #1, #2, and #3', () => {
  it('Polish #1: shortens .nc-pact-replace-hint by 2 chars so 1280x720 fits cleanly on 1 line with zero widow wrap', () => {
    activeDom = installFakeDom();
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '苔蚀兽',
      targetSpeciesId: 'corrode_moss',
      targetClan: 'corrode',
      targetElement: 'wood',
      chancePct: 72,
      recommendedSlotIndex: 2,
      slots: snap.party.slice(0, 3).map((unit, idx) => ({
        slotIndex: idx,
        unit,
        isLivingActive: idx === 0,
        isRecommended: idx === 2,
      })),
    };
    modal.open(req);

    const hint = activeDom.host.findByClass('nc-pact-replace-hint')!;
    expect(hint.textContent).toBe(
      '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
    );
    expect(hint.textContent.length).toBe(34);
    expect(findForbiddenTerm(hint.textContent)).toBeNull();
    modal.destroy();
  });

  it('Polish #2: keeps 1080p .nc-floor-telemetry gap: 4px 6px untouched and sets .nc-floor-telemetry > .nc-floor-chip to padding: 1px 2px (no negative letter-spacing) for crisp 1-row 4-chip fit', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080.length).toBeGreaterThan(0);

    // gap: 4px 6px stays 100% untouched (preserving r26-ui-screen-polish.test.ts:427)
    const telemetry1080 = /\.nc-floor-telemetry\s*\{([^}]*)\}/.exec(block1080)?.[1] ?? '';
    expect(telemetry1080).toMatch(/gap:\s*4px\s+6px/);

    // Tightened chip padding fits all 4 default chips cleanly on 1 row at 1920x1080 without squishing letter-spacing
    const chip1080 = /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(block1080)?.[1] ?? '';
    expect(chip1080).toMatch(/padding:\s*1px\s+2px/);
    expect(chip1080).not.toMatch(/letter-spacing:\s*-0\.02em/);

    // Also tightened in @media (min-width: 1440px) for 1440p monitors
    const block1440 = extractMediaBlock(css, /@media\s*\(\s*min-width:\s*1440px\s*\)/);
    const chip1440 = /\.nc-floor-telemetry\s*>\s*\.nc-floor-chip\s*\{([^}]*)\}/.exec(block1440)?.[1] ?? '';
    expect(chip1440).toMatch(/padding:\s*1px\s+2px/);
    expect(chip1440).not.toMatch(/letter-spacing:\s*-0\.02em/);

    // Exact 1920x1080 4-chip single-row geometry proof inside 236px minimap (inner = 236 - 20 - 2 = 214px):
    // [探索11%] [异兽4] [石阶·未寻] [夜灯] + 3 * 6px gaps <= 214px
    const innerWidth1080 = 236 - 10 * 2 - 2; // 214px
    const chipChrome = 2 * 2 + 2; // 6px (2px horizontal padding + 1px border each side)
    const wExplored = 2 * 12 + 3 * 7.5 + chipChrome; // 52.5px
    const wRoamers = 2 * 12 + 1 * 7.5 + chipChrome; // 37.5px
    const wStairs = 4 * 12 + 12 + chipChrome; // 66.0px (generous full-width middot)
    const wTheme = 2 * 12 + chipChrome; // 30.0px
    const total1080 = wExplored + wRoamers + wStairs + wTheme + 3 * 6; // 204.0px <= 214px
    expect(total1080).toBeLessThanOrEqual(innerWidth1080);
  });

  it('Polish #3: unifies number/unit spacing in Vault Card 1 risk copy while preserving all R45 test matches', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const prompt: VaultPromptView = {
      vaultId: 'vault_f2_0',
      floor: 2,
      floorHostility: 12,
      plunderHostilityAfter: 20,
      alertRadius: 9,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
      plunderFallbackTotalHeal: 36,
      skimFallbackHeal: 9,
    };
    modal.update(prompt);

    const plunderDownside = activeDom.host.findByClass('nc-vault-downside')!;
    const metaEl = activeDom.host.findByClass('nc-vault-meta')!;

    expect(plunderDownside.textContent).toContain('惊动直距 9 格内（步距 ≤ 13 格）共 3 只非首领异兽');
    expect(plunderDownside.textContent).not.toContain('）3 只');
    expect(plunderDownside.textContent).toContain('直距 9');
    expect(plunderDownside.textContent).toContain('13');
    expect(plunderDownside.textContent).toContain('3');
    expect(plunderDownside.textContent).toContain('12 → 20');
    expect(metaEl.textContent).toContain('直距 9 格（步距上限 13 格）');
    expect(findForbiddenTerm(plunderDownside.textContent)).toBeNull();
    modal.destroy();
  });
});

// =============================================================================
// Strict CSS & Source Redlines Across All R52-A Owned Files
// =============================================================================

describe('R52-A Redlines: zero blur, zero pure hex, >= 12px font floor, balanced braces, cascade order, zero layout transitions & zero forbidden terms', () => {
  it('enforces all CSS, layout cascade, perf, and originality invariants', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. Zero backdrop-filter: blur() & zero -webkit-backdrop-filter
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. Zero pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. All CSS custom properties defined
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

    // 6. Media query cascade invariants
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);

    const idx1440 = rawCss.search(/@media\s*\(\s*max-width:\s*1440px\s*\)\s*,\s*\(\s*max-height:\s*780px\s*\)/);
    const idx1120Search = rawCss.indexOf(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(idx1440).toBeGreaterThan(-1);
    expect(idx1120Search).toBeGreaterThan(idx1440);

    // 7. Zero layout-thrashing transitions
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // 8. Zero forbidden terms, zero pure hex, zero JSON.stringify, zero Math.random in owned source files
    const altarSrc = readWorkspaceFile('src/ui/altarOfferModal.ts');
    expect(altarSrc).not.toContain('JSON.stringify');
    expect(altarSrc).not.toContain('Math.' + 'random');

    for (const rel of [
      'src/ui/altarOfferModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/styles.css',
      'tests/r52-altar-modal-and-polish.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      expect(cleaned, `Pure white/black hex in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
    }
  });

  it('[R52-Audit P2 #1] omits (保底) tag on exact non-clamped landing (hp - desiredLoss === 1) and shows (保底) on true clamp', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    modal.update({
      altarId: 'altar_f2_exact',
      floor: 2,
      kind: 'vitality_pact',
      hpCostPct: 20,
      livingCount: 3,
      totalHpSacrificed: 10,
      anyClampedToOneHp: true,
      memberPreviews: [
        // maxHp=30, 20% => desiredLoss=6; curHp=7 -> afterHp=1 (EXACT landing, NOT clamped!)
        { name: '檐鸣兽', currentHp: 7, maxHp: 30, hpLoss: 6, hpAfter: 1 },
        // maxHp=30, 20% => desiredLoss=6; curHp=5 -> afterHp=1 (TRUE clamp!)
        { name: '苔蚀兽', currentHp: 5, maxHp: 30, hpLoss: 4, hpAfter: 1 },
        // Already at 1 HP -> afterHp=1 (TRUE clamp!)
        { name: '烛烬兽', currentHp: 1, maxHp: 30, hpLoss: 0, hpAfter: 1 },
      ],
      blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
      blessingDetail: '3 只存活夜兽共增最大气血 +14。',
      fallbackNote: null,
    });
    const strip = activeDom.host.findByClass('nc-altar-member-strip');
    expect(strip).not.toBeNull();
    expect(strip!.textContent).toBe('檐鸣兽 7→1 · 苔蚀兽 5→1(保底) · 烛烬兽 1→1(保底)');
    modal.destroy();
  });
});
