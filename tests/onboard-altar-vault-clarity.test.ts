/**
 * W5: Blood-Pact Altar (血契古坛) & Treasure Vault (藏器宝库)
 * Situational Decision Clarity & Boundary Hardening — Strict RED -> GREEN Suite.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { contrastRatio, hexToRgb } from '../src/render/palette';
import { createRun, step, type RunState } from '../src/sim/index';
import {
  mountAltarOfferModal,
  resolveAltarDecisionAdvice,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountVaultOfferModal,
  resolveVaultDecisionAdvice,
} from '../src/ui/vaultOfferModal';
import type { VaultPromptView } from '../src/ui/viewModel';
import {
  auditStylesCssRedlines,
  stripCssCommentsAndStrings,
} from './helpers/stylesCssRedlines';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:拉满|起飞|白给|硬刚|秒杀|爆杀|翻车|普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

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
  expect(text, `${label} contains Western star`).not.toContain('★');
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/1e\+\d+/i);
}

// =============================================================================
// Minimal Headless DOM Harness with Optional Write Instrumentation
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
  public titleWriteCount = 0;
  public attrWriteCount = 0;
  private _hidden = false;
  private _text = '';
  private _title = '';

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

  constructor(tagName: string, omitStyle = false) {
    this.tagName = tagName.toUpperCase();
    if (omitStyle) {
      this.style = undefined;
    }
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(value: boolean) {
    this.hiddenWriteCount += 1;
    this._hidden = Boolean(value);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this.textWriteCount += 1;
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get title(): string {
    return this._title;
  }

  public set title(value: string) {
    this.titleWriteCount += 1;
    this._title = String(value);
  }

  public resetWriteCounters(): void {
    this.textWriteCount = 0;
    this.hiddenWriteCount = 0;
    this.replaceChildrenCount = 0;
    this.titleWriteCount = 0;
    this.attrWriteCount = 0;
    for (const c of this.children) {
      c.resetWriteCounters();
    }
  }

  public totalSubtreeWrites(): number {
    let total =
      this.textWriteCount +
      this.hiddenWriteCount +
      this.replaceChildrenCount +
      this.titleWriteCount +
      this.attrWriteCount;
    for (const c of this.children) {
      total += c.totalSubtreeWrites();
    }
    return total;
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
    this.replaceChildrenCount += 1;
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attrWriteCount += 1;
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

function installFakeDom(options?: {
  readonly omitHtmlElementGlobal?: boolean;
  readonly omitStyle?: boolean;
}): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const omitStyle = options?.omitStyle === true;
  const host = new FakeElement('div', omitStyle);
  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string): FakeElement => new FakeElement(tag, omitStyle),
  };
  const windowListeners: ListenerEntry[] = [];
  const win = {
    addEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  activeHost = host;
  activeDoc = doc;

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
// Shared Fixtures
// =============================================================================

const BASE_ALTAR_OFFER: AltarOfferModalView = {
  altarId: 'altar_w5_base',
  floor: 2,
  kind: 'vitality_pact',
  hpCostPct: 20,
  livingCount: 2,
  totalHpSacrificed: 30,
  anyClampedToOneHp: false,
  memberPreviews: [
    { name: '檐鸣兽', currentHp: 78, maxHp: 78, hpLoss: 15, hpAfter: 63 },
    { name: '苔蚀兽', currentHp: 80, maxHp: 80, hpLoss: 15, hpAfter: 65 },
  ],
  blessingHeadline: '存活全队最大气血 +15% 且攻击 +1',
  blessingDetail: '立契后立即按新增气血上限的一半回复气血。',
  fallbackNote: null,
};

const BASE_VAULT_PROMPT: VaultPromptView = {
  vaultId: 'vault_w5_base',
  floor: 2,
  floorHostility: 12,
  plunderHostilityAfter: 20,
  alertRadius: 9,
  nearbyAlertableCount: 3,
  hasUnownedHighTierRelic: true,
  hasUnownedCommonRelic: true,
  plunderFallbackTotalHeal: 36,
  skimFallbackHeal: 14,
};

// =============================================================================
// 1. Blood-Pact Altar: resolveAltarDecisionAdvice (All 5 Branches + DOM + Copy)
// =============================================================================

describe('W5 Altar Decision Clarity (src/ui/altarOfferModal.ts)', () => {
  it('resolves all 5 decision advice branches accurately with <= 48 char clean copy and returns "" on non-object inputs', () => {
    // Malformed / non-object inputs return ''
    for (const bad of [null, undefined, [], 'vitality_pact', 42, true]) {
      expect(resolveAltarDecisionAdvice(bad as unknown as AltarOfferModalView)).toBe('');
    }

    // 1. anyClampedToOneHp === true takes highest priority across all kinds
    for (const kind of ['vitality_pact', 'sight_pact', 'charge_pact', 'unknown_pact'] as const) {
      const clampedAdvice = resolveAltarDecisionAdvice({
        ...BASE_ALTAR_OFFER,
        kind: kind as AltarOfferModalView['kind'],
        anyClampedToOneHp: true,
      });
      expect(clampedAdvice).toBe(
        '提示：献血后有夜兽将降至 1 气血！若前路尚有强敌，建议先按 [2] 暂留，回血后再折返。',
      );
      assertCleanAdviceCopy(clampedAdvice, `altar clamped (${kind})`);
    }

    // 2. vitality_pact
    const vitalityAdvice = resolveAltarDecisionAdvice({
      ...BASE_ALTAR_OFFER,
      kind: 'vitality_pact',
      anyClampedToOneHp: false,
    });
    expect(vitalityAdvice).toBe(
      '提示：命脉血契可提升全队气血上限并即时回血，收益稳健，按 [1] 即可立契。',
    );
    assertCleanAdviceCopy(vitalityAdvice, 'altar vitality_pact');

    // 3. sight_pact (current-floor vision + full-floor nodes/traps reveal; never claims 2F carry-over)
    const sightAdvice = resolveAltarDecisionAdvice({
      ...BASE_ALTAR_OFFER,
      kind: 'sight_pact',
      anyClampedToOneHp: false,
    });
    expect(sightAdvice).toBe(
      '提示：夜瞳血契可扩大本层视野并显形全层节点与机关，适合探图初期；也可 [2] 暂留。',
    );
    expect(sightAdvice).not.toContain('第 2 层');
    assertCleanAdviceCopy(sightAdvice, 'altar sight_pact');

    // 4. charge_pact (immediate full charge + high-tier relic or ATK fallback; never claims passive charge speed)
    const chargeAdvice = resolveAltarDecisionAdvice({
      ...BASE_ALTAR_OFFER,
      kind: 'charge_pact',
      anyClampedToOneHp: false,
    });
    expect(chargeAdvice).toBe(
      '提示：灵势血契令全队即刻满充能并直获高阶遗物，若全拥有则改加攻击；血紧可 [2] 暂留。',
    );
    expect(chargeAdvice).not.toContain('更快攒满');
    assertCleanAdviceCopy(chargeAdvice, 'altar charge_pact');

    // 5. unknown / malformed / prototype-key kind
    for (const badKind of ['unknown_pact', 'toString', 'constructor', '__proto__', '', 123, null]) {
      const fallbackAdvice = resolveAltarDecisionAdvice({
        ...BASE_ALTAR_OFFER,
        kind: badKind as unknown as AltarOfferModalView['kind'],
        anyClampedToOneHp: false,
      });
      expect(fallbackAdvice).toBe(
        '提示：献血立契可换取本局常驻增益，暂留不消耗古坛，可按 [2] 稍后折返。',
      );
      assertCleanAdviceCopy(fallbackAdvice, `altar fallback (${String(badKind)})`);
    }
  });

  it('mounts <p class="nc-altar-advice" hidden> styled via stylesheet (no inline adviceEl.style), live-updates across branches, keeps 0 DOM writes on unchanged update, and resets on update(null)/destroy', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: Array<'offer' | 'leave'> = [];
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    try {
      const dialog = activeDom.host.findByClass('nc-altar-card')!;
      const subtitleEl = activeDom.host.findByClass('nc-altar-subtitle')!;
      const optionsWrap = activeDom.host.findByClass('nc-altar-options')!;
      const adviceEl = activeDom.host.findByClass('nc-altar-advice')!;

      expect(adviceEl, 'Missing .nc-altar-advice element').not.toBeNull();
      expect(adviceEl.tagName).toBe('P');
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(adviceEl.parentNode).toBe(dialog);
      expect(dialog.children.indexOf(adviceEl)).toBeGreaterThan(dialog.children.indexOf(subtitleEl));
      expect(dialog.children.indexOf(adviceEl)).toBeLessThan(dialog.children.indexOf(optionsWrap));

      // No hardcoded inline styles on adviceEl — styled declaratively in src/ui/styles.css
      expect(Object.keys(adviceEl.style ?? {})).toEqual([]);

      const stringifySpy = vi.spyOn(JSON, 'stringify');

      // Open with vitality_pact
      modal.update(BASE_ALTAR_OFFER);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveAltarDecisionAdvice(BASE_ALTAR_OFFER));
      assertCleanAdviceCopy(adviceEl.textContent, 'live altar vitality');

      // Zero DOM writes on unchanged update()
      const offerBtnBefore = activeDom.host.findByClass('nc-altar-option--offer')!;
      const backdrop = activeDom.host.findByClass('nc-altar-backdrop')!;
      backdrop.resetWriteCounters();
      modal.update({
        ...BASE_ALTAR_OFFER,
        memberPreviews: [...BASE_ALTAR_OFFER.memberPreviews],
      });
      expect(activeDom.host.findByClass('nc-altar-option--offer')).toBe(offerBtnBefore);
      expect(adviceEl.textWriteCount).toBe(0);
      expect(adviceEl.hiddenWriteCount).toBe(0);
      expect(backdrop.hiddenWriteCount).toBe(0);
      expect(optionsWrap.replaceChildrenCount).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();

      // Switch to clamped 1 HP
      const clampedOffer: AltarOfferModalView = {
        ...BASE_ALTAR_OFFER,
        kind: 'charge_pact',
        anyClampedToOneHp: true,
      };
      modal.update(clampedOffer);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveAltarDecisionAdvice(clampedOffer));

      // Keyboard shortcuts [1] / [2] / [0] / [S] / [Esc] remain intact
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
      activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
      expect(chosen).toEqual(['offer', 'leave', 'leave', 'leave', 'leave']);

      // update(null) clears and hides adviceEl + restores focus
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.doc.activeElement).toBe(opener);

      // Re-open then destroy() clears & hides adviceEl/backdrop/optionsWrap + cleans listeners + restores focus
      modal.update({ ...BASE_ALTAR_OFFER, kind: 'sight_pact' });
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toContain('夜瞳血契');
      expect(optionsWrap.children.length).toBeGreaterThan(0);
      modal.destroy();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children).toHaveLength(0);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.windowListeners).toHaveLength(0);
      expect(activeDom.doc.activeElement).toBe(opener);
    } finally {
      modal.destroy();
    }
  });

  it('survives style:undefined mocks, non-object/array/primitive updates, and extreme numeric values (NaN/Infinity/-5/1e25) with floor capped at 99 and zero NaN/1e+25 leaks', () => {
    activeDom = installFakeDom({ omitStyle: true });
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-altar-advice')!;
      const titleEl = activeDom.host.findByClass('nc-altar-title')!;
      const cardEl = activeDom.host.findByClass('nc-altar-card')!;

      // Extreme huge values (1e25) -> floor capped to 99, zero scientific notation anywhere
      expect(() =>
        modal.update({
          ...BASE_ALTAR_OFFER,
          altarId: 'altar_huge_1e25',
          floor: 1e25,
          hpCostPct: 1e25,
          livingCount: 1e25,
          totalHpSacrificed: 1e25,
          totalHpHealed: 1e25,
          memberPreviews: [
            { name: '檐鸣兽', currentHp: 1e25, maxHp: 1e25, hpLoss: 1e25, hpAfter: 1e25 },
          ],
        }),
      ).not.toThrow();
      expect(titleEl.textContent).toBe('第 99 层 · 血契古坛（命脉血契）');
      expect(cardEl.textContent).not.toMatch(/1e\+\d+/i);
      expect(cardEl.textContent).not.toContain('NaN');
      expect(cardEl.textContent).not.toContain('Infinity');

      // NaN / Infinity / -5 -> floor clamped to 1, zero NaN/Infinity leaks
      for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
        expect(() =>
          modal.update({
            ...BASE_ALTAR_OFFER,
            altarId: `altar_bad_${String(badNum)}`,
            floor: badNum,
            hpCostPct: badNum,
            livingCount: badNum,
            totalHpSacrificed: badNum,
            totalHpHealed: badNum,
            memberPreviews: [
              { name: '檐鸣兽', currentHp: badNum, maxHp: badNum, hpLoss: badNum, hpAfter: badNum },
            ],
          }),
        ).not.toThrow();
        expect(titleEl.textContent).toBe('第 1 层 · 血契古坛（命脉血契）');
        expect(cardEl.textContent).not.toContain('NaN');
        expect(cardEl.textContent).not.toContain('Infinity');
        expect(cardEl.textContent).not.toMatch(/1e\+\d+/i);
      }

      // Non-object / array / primitive updates close cleanly without throwing and clear adviceEl
      for (const badOffer of [undefined, [], 'bad', 42, false, null]) {
        modal.update(BASE_ALTAR_OFFER);
        expect(modal.isOpen()).toBe(true);
        expect(() => modal.update(badOffer as unknown as AltarOfferModalView | null)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(adviceEl.hidden).toBe(true);
        expect(adviceEl.textContent).toBe('');
        expect(activeDom.doc.activeElement).toBe(opener);
      }
    } finally {
      modal.destroy();
    }
  });

  it('[H1 P1-3] bounds memberPreviews scan against 10_000_000 sparse arrays + Array.prototype[0] pollution, caps count & vitality heal, and sanitizes control chars & unsafe member keys', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const hugeSparse: AltarOfferModalView['memberPreviews'][number][] = new Array(10_000_000);
      hugeSparse[1] = {
        name: '  苔蚀兽\u001f\n ',
        currentHp: 60,
        maxHp: 80,
        hpLoss: 16,
        hpAfter: 44,
      };
      hugeSparse[2] = {
        name: 'ToString',
        currentHp: 50,
        maxHp: 70,
        hpLoss: 14,
        hpAfter: 36,
      };
      hugeSparse[3] = {
        name: '__proto__ 兽',
        currentHp: 40,
        maxHp: 60,
        hpLoss: 12,
        hpAfter: 28,
      };
      hugeSparse[20] = {
        name: '越界夜兽',
        currentHp: 80,
        maxHp: 80,
        hpLoss: 16,
        hpAfter: 64,
      };

      Object.defineProperty(Array.prototype, 0, {
        value: {
          name: '恶意原型兽',
          currentHp: 90,
          maxHp: 90,
          hpLoss: 18,
          hpAfter: 72,
        },
        configurable: true,
        writable: true,
      });
      try {
        const started = performance.now();
        expect(() =>
          modal.update({
            ...BASE_ALTAR_OFFER,
            altarId: 'altar_sparse\u001f_trap',
            memberPreviews: hugeSparse,
          }),
        ).not.toThrow();
        expect(performance.now() - started).toBeLessThan(1000);

        const stripEl = activeDom.host.findByClass('nc-altar-member-strip')!;
        expect(stripEl).not.toBeNull();
        expect(stripEl.textContent).toContain('苔蚀兽 60→44');
        expect(stripEl.textContent).toContain('夜兽 50→36');
        expect(stripEl.textContent).toContain('夜兽 40→28');
        expect(stripEl.textContent).not.toContain('恶意原型兽');
        expect(stripEl.textContent).not.toContain('越界夜兽');
        expect(stripEl.textContent).not.toContain('ToString');
        expect(stripEl.textContent).not.toContain('__proto__');
        expect(stripEl.textContent).not.toMatch(/[\u0000-\u001f\u007f]/);
      } finally {
        Reflect.deleteProperty(Array.prototype, 0);
      }

      // Control characters inside altarId/blessingHeadline cannot collide across distinct fields in signature
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_sig_a',
        blessingHeadline: '赐福甲\u001f段',
        blessingDetail: '详情一',
      });
      const headBefore = activeDom.host.findByClass('nc-altar-blessing-headline')!.textContent;
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_sig_a',
        blessingHeadline: '赐福乙',
        blessingDetail: '详情一',
      });
      expect(activeDom.host.findByClass('nc-altar-blessing-headline')!.textContent).not.toBe(
        headBefore,
      );

      // More than 6 valid members are bounded to MAX_MEMBER_PREVIEW_COUNT = 6
      const manyMembers = Array.from({ length: 12 }, (_, idx) => ({
        name: `夜兽甲${idx + 1}`,
        currentHp: 500_000,
        maxHp: 800_000,
        hpLoss: 100_000,
        hpAfter: 400_000,
      }));
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_many_members',
        kind: 'vitality_pact',
        totalHpSacrificed: 600_000,
        totalHpHealed: undefined,
        memberPreviews: manyMembers,
      });
      const boundedStrip = activeDom.host.findByClass('nc-altar-member-strip')!;
      expect(boundedStrip.textContent).toContain('夜兽甲6');
      expect(boundedStrip.textContent).not.toContain('夜兽甲7');
      const netEl = activeDom.host.findByClass('nc-altar-net-preview')!;
      const healMatch = /回 \+(\d+)/.exec(netEl.textContent);
      expect(healMatch).not.toBeNull();
      expect(Number(healMatch![1])).toBeLessThanOrEqual(1_000_000);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. Treasure Vault: resolveVaultDecisionAdvice (All 4 Branches + DOM + Copy)
// =============================================================================

describe('W5 Vault Decision Clarity (src/ui/vaultOfferModal.ts)', () => {
  it('resolves all decision advice branches accurately across relic pools & nearby danger with <= 48 char clean copy, nearby capped at 99, and returns "" on non-object inputs', () => {
    // Malformed / non-object inputs return ''
    for (const bad of [null, undefined, [], 'vault', 42, true]) {
      expect(resolveVaultDecisionAdvice(bad as unknown as VaultPromptView)).toBe('');
    }

    // 1a. All relics exhausted (!hasHigh && !hasCommon) WITH nearbyAlertableCount > 0 — must warn about [1] alarm & distinguish [1] vs [2] heal scopes
    const exhaustedDangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      hasUnownedHighTierRelic: false,
      hasUnownedCommonRelic: false,
      nearbyAlertableCount: 4,
    });
    expect(exhaustedDangerAdvice).toBe(
      '提示：遗物已收齐，[1] 全队回血充能惊动 4 处；[2] 零惊动主战回血，[0] 可暂留。',
    );
    assertCleanAdviceCopy(exhaustedDangerAdvice, 'vault exhausted nearby=4');

    const exhaustedCappedAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      hasUnownedHighTierRelic: false,
      hasUnownedCommonRelic: false,
      nearbyAlertableCount: 1e25,
    });
    expect(exhaustedCappedAdvice).toBe(
      '提示：遗物已收齐，[1] 全队回血充能惊动 99 处；[2] 零惊动主战回血，[0] 可暂留。',
    );
    assertCleanAdviceCopy(exhaustedCappedAdvice, 'vault exhausted nearby=1e25 capped');

    // 1b. All relics exhausted (!hasHigh && !hasCommon) with safeNearby === 0
    for (const calmCount of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const exhaustedCalmAdvice = resolveVaultDecisionAdvice({
        ...BASE_VAULT_PROMPT,
        hasUnownedHighTierRelic: false,
        hasUnownedCommonRelic: false,
        nearbyAlertableCount: calmCount,
      });
      expect(exhaustedCalmAdvice).toBe(
        '提示：遗物已收齐，[1] 全队回血充能、[2] 零敌意主战回血；满血可 [0] 暂留折返。',
      );
      assertCleanAdviceCopy(exhaustedCalmAdvice, `vault exhausted calm (${String(calmCount)})`);
    }

    // 2a. !hasHigh && hasCommon with safeNearby > 0 — [2] strictly dominates [1] (same common pool, 0 alert & 0 hostility)
    const commonOnlyDangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 1e25,
      hasUnownedHighTierRelic: false,
      hasUnownedCommonRelic: true,
    });
    expect(commonOnlyDangerAdvice).toBe(
      '提示：高阶遗物已齐，破印将惊动 99 处异兽；直接选 [2] 慎启偏匣零惊动零敌意取常品。',
    );
    assertCleanAdviceCopy(commonOnlyDangerAdvice, 'vault common-only nearby=1e25 capped');

    // 2b. !hasHigh && hasCommon with safeNearby === 0 — steer directly to [2] (never recommend strictly dominated [1])
    const safeCommonAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 0,
      hasUnownedHighTierRelic: false,
      hasUnownedCommonRelic: true,
    });
    expect(safeCommonAdvice).toBe(
      '提示：高阶遗物已收齐，按 [2] 慎启偏匣即可零敌意取常品遗物，暂留不会关闭宝库。',
    );
    expect(safeCommonAdvice).not.toContain('[1]');
    assertCleanAdviceCopy(safeCommonAdvice, 'vault calm common only');

    // 2c. [H1 P2-1 / 82b90c4a P1-2] hasHigh && !hasCommon (all common relics owned; [1] prioritizes rare with dynamic hostility delta, [2] draws unowned high-tier uncommon/rare with 0 alert & 0 hostility)
    const highOnlyDangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyDangerAdvice).toBe(
      '提示：常品已齐，[1] 稀珍优先惊动 3 处敌意 +8；[2] 零惊动取精良/稀珍。',
    );
    expect(highOnlyDangerAdvice).not.toContain('锁稀珍');
    assertCleanAdviceCopy(highOnlyDangerAdvice, 'vault high-only nearby=3');

    const highOnlyCappedDangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 1e25,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyCappedDangerAdvice).toBe(
      '提示：常品已齐，[1] 稀珍优先惊动 99 处敌意 +8；[2] 零惊动取精良/稀珍。',
    );
    expect(highOnlyCappedDangerAdvice).not.toContain('锁稀珍');
    assertCleanAdviceCopy(highOnlyCappedDangerAdvice, 'vault high-only nearby=1e25 capped');

    for (const calmCount of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const highOnlyCalmAdvice = resolveVaultDecisionAdvice({
        ...BASE_VAULT_PROMPT,
        nearbyAlertableCount: calmCount,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: false,
      });
      expect(highOnlyCalmAdvice).toBe(
        '提示：常品已齐，[2] 零敌意取精良/稀珍；求稀珍优先选 [1] 破印（敌意 +8）。',
      );
      expect(highOnlyCalmAdvice).toContain('[2]');
      expect(highOnlyCalmAdvice).toContain('[1]');
      expect(highOnlyCalmAdvice).toContain('稀珍优先');
      expect(highOnlyCalmAdvice).toContain('敌意 +8');
      expect(highOnlyCalmAdvice).not.toContain('+12');
      expect(highOnlyCalmAdvice).not.toContain('锁稀珍');
      assertCleanAdviceCopy(highOnlyCalmAdvice, `vault high-only calm (${String(calmCount)})`);
    }

    // Extreme delta boundary (0 -> 1e25 clamped to 999999) still stays <= 48 chars with zero scientific notation
    assertCleanAdviceCopy(
      resolveVaultDecisionAdvice({
        ...BASE_VAULT_PROMPT,
        floorHostility: 0,
        plunderHostilityAfter: 1e25,
        nearbyAlertableCount: 1e25,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: false,
      }),
      'vault high-only extreme delta danger',
    );
    assertCleanAdviceCopy(
      resolveVaultDecisionAdvice({
        ...BASE_VAULT_PROMPT,
        floorHostility: 0,
        plunderHostilityAfter: 1e25,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: false,
      }),
      'vault high-only extreme delta calm',
    );

    // 2d. [82b90c4a P1-2] Dynamic hostility delta near/at MAX_VAULT_FLOOR_HOSTILITY (100):
    // floorHostility=96 -> plunderHostilityAfter=100 (+4), and floorHostility=100 -> 100 (capped / 0 delta)
    const highOnlyPartialDeltaDanger = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      floorHostility: 96,
      plunderHostilityAfter: 100,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyPartialDeltaDanger).toContain('敌意 +4');
    expect(highOnlyPartialDeltaDanger).toContain('稀珍优先');
    expect(highOnlyPartialDeltaDanger).toContain('精良/稀珍');
    expect(highOnlyPartialDeltaDanger).not.toContain('+8');
    expect(highOnlyPartialDeltaDanger).not.toContain('涨敌意');
    expect(highOnlyPartialDeltaDanger).not.toContain('锁稀珍');
    assertCleanAdviceCopy(highOnlyPartialDeltaDanger, 'vault high-only 96->100 nearby=3');

    const highOnlyPartialDeltaCalm = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      floorHostility: 96,
      plunderHostilityAfter: 100,
      nearbyAlertableCount: 0,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyPartialDeltaCalm).toContain('敌意 +4');
    expect(highOnlyPartialDeltaCalm).toContain('稀珍优先');
    expect(highOnlyPartialDeltaCalm).toContain('精良/稀珍');
    expect(highOnlyPartialDeltaCalm).not.toContain('+8');
    expect(highOnlyPartialDeltaCalm).not.toContain('涨敌意');
    expect(highOnlyPartialDeltaCalm).not.toContain('锁稀珍');
    assertCleanAdviceCopy(highOnlyPartialDeltaCalm, 'vault high-only 96->100 calm');

    const highOnlyMaxHostilityDanger = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      floorHostility: 100,
      plunderHostilityAfter: 100,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyMaxHostilityDanger).toContain('敌意已满不增');
    expect(highOnlyMaxHostilityDanger).toContain('稀珍优先');
    expect(highOnlyMaxHostilityDanger).toContain('精良/稀珍');
    expect(highOnlyMaxHostilityDanger).not.toContain('+8');
    expect(highOnlyMaxHostilityDanger).not.toContain('涨敌意');
    expect(highOnlyMaxHostilityDanger).not.toContain('锁稀珍');
    expect(highOnlyMaxHostilityDanger).not.toContain('敌意 +');
    assertCleanAdviceCopy(highOnlyMaxHostilityDanger, 'vault high-only 100->100 nearby=3');

    const highOnlyMaxHostilityCalm = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      floorHostility: 100,
      plunderHostilityAfter: 100,
      nearbyAlertableCount: 0,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: false,
    });
    expect(highOnlyMaxHostilityCalm).toContain('敌意已满不增');
    expect(highOnlyMaxHostilityCalm).toContain('稀珍优先');
    expect(highOnlyMaxHostilityCalm).toContain('精良/稀珍');
    expect(highOnlyMaxHostilityCalm).not.toContain('+8');
    expect(highOnlyMaxHostilityCalm).not.toContain('涨敌意');
    expect(highOnlyMaxHostilityCalm).not.toContain('锁稀珍');
    expect(highOnlyMaxHostilityCalm).not.toContain('敌意 +');
    assertCleanAdviceCopy(highOnlyMaxHostilityCalm, 'vault high-only 100->100 calm');

    // 3. hasHigh && hasCommon && safeNearby > 0 — normal count & capped at 99
    const dangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 3,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
    });
    expect(dangerAdvice).toBe(
      '提示：破印将惊动周边 3 处异兽追击！若队内残血，建议选 [2] 慎启偏匣零惊动取遗物。',
    );
    assertCleanAdviceCopy(dangerAdvice, 'vault high nearby=3');

    const cappedHighDangerAdvice = resolveVaultDecisionAdvice({
      ...BASE_VAULT_PROMPT,
      nearbyAlertableCount: 1e25,
      hasUnownedHighTierRelic: true,
      hasUnownedCommonRelic: true,
    });
    expect(cappedHighDangerAdvice).toBe(
      '提示：破印将惊动周边 99 处异兽追击！若队内残血，建议选 [2] 慎启偏匣零惊动取遗物。',
    );
    assertCleanAdviceCopy(cappedHighDangerAdvice, 'vault high+common nearby=1e25 capped');

    // 4. hasHigh && safeNearby === 0 (including negative / NaN / Infinity sanitized to 0)
    for (const calmCount of [0, -5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const safeHighAdvice = resolveVaultDecisionAdvice({
        ...BASE_VAULT_PROMPT,
        nearbyAlertableCount: calmCount,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
      });
      expect(safeHighAdvice).toBe(
        '提示：周边暂无异兽会被惊动，此时按 [1] 破印夺珍可低风险直取高阶遗物！',
      );
      assertCleanAdviceCopy(safeHighAdvice, `vault calm high (${String(calmCount)})`);
    }
  });

  it('mounts <p class="nc-vault-advice" hidden> styled via stylesheet (no inline adviceEl.style), live-updates across branches, keeps 0 DOM writes on unchanged update, and resets on update(null)/destroy', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const chosen: Array<'plunder' | 'skim' | 'leave'> = [];
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (choice) => chosen.push(choice),
    });

    try {
      const dialog = activeDom.host.findByClass('nc-vault-card')!;
      const subtitleEl = activeDom.host.findByClass('nc-vault-subtitle')!;
      const optionsWrap = activeDom.host.findByClass('nc-vault-options')!;
      const adviceEl = activeDom.host.findByClass('nc-vault-advice')!;

      expect(adviceEl, 'Missing .nc-vault-advice element').not.toBeNull();
      expect(adviceEl.tagName).toBe('P');
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(adviceEl.parentNode).toBe(dialog);
      expect(dialog.children.indexOf(adviceEl)).toBeGreaterThan(dialog.children.indexOf(subtitleEl));
      expect(dialog.children.indexOf(adviceEl)).toBeLessThan(dialog.children.indexOf(optionsWrap));

      // No hardcoded inline styles on adviceEl — styled declaratively in src/ui/styles.css
      expect(Object.keys(adviceEl.style ?? {})).toEqual([]);

      const stringifySpy = vi.spyOn(JSON, 'stringify');

      // Open with nearby enemies
      modal.update(BASE_VAULT_PROMPT);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveVaultDecisionAdvice(BASE_VAULT_PROMPT));
      assertCleanAdviceCopy(adviceEl.textContent, 'live vault danger');

      // Zero DOM writes on unchanged update()
      const plunderBtnBefore = activeDom.host.findByClass('nc-vault-option--plunder')!;
      const backdrop = activeDom.host.findByClass('nc-vault-backdrop')!;
      backdrop.resetWriteCounters();
      modal.update({ ...BASE_VAULT_PROMPT });
      expect(activeDom.host.findByClass('nc-vault-option--plunder')).toBe(plunderBtnBefore);
      expect(adviceEl.textWriteCount).toBe(0);
      expect(adviceEl.hiddenWriteCount).toBe(0);
      expect(backdrop.hiddenWriteCount).toBe(0);
      expect(optionsWrap.replaceChildrenCount).toBe(0);
      expect(stringifySpy).not.toHaveBeenCalled();

      // Switch to calm high-tier grab
      const calmHighPrompt: VaultPromptView = { ...BASE_VAULT_PROMPT, nearbyAlertableCount: 0 };
      modal.update(calmHighPrompt);
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toBe(resolveVaultDecisionAdvice(calmHighPrompt));

      // [82b90c4a P1-2] Live transition across 96->100 (+4) and 100->100 (capped) in hasHigh && !hasCommon
      modal.update({
        ...BASE_VAULT_PROMPT,
        floorHostility: 96,
        plunderHostilityAfter: 100,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: false,
      });
      expect(adviceEl.textContent).toContain('敌意 +4');
      expect(adviceEl.textContent).toContain('稀珍优先');
      expect(adviceEl.textContent).not.toContain('+8');
      expect(adviceEl.textContent).not.toContain('锁稀珍');

      modal.update({
        ...BASE_VAULT_PROMPT,
        floorHostility: 100,
        plunderHostilityAfter: 100,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: false,
      });
      expect(adviceEl.textContent).toContain('敌意已满不增');
      expect(adviceEl.textContent).toContain('稀珍优先');
      expect(adviceEl.textContent).not.toContain('+8');
      expect(adviceEl.textContent).not.toContain('涨敌意');
      expect(adviceEl.textContent).not.toContain('锁稀珍');

      // Keyboard shortcuts [1] / [2] / [0] / [S] / [Esc] remain intact
      activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
      activeDom.dispatchWindowKeyDown({ code: 'Digit0', key: '0' });
      activeDom.dispatchWindowKeyDown({ code: 'KeyS', key: 's' });
      activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
      expect(chosen).toEqual(['plunder', 'skim', 'leave', 'leave', 'leave']);

      // update(null) clears and hides adviceEl + restores focus
      modal.update(null);
      expect(modal.isOpen()).toBe(false);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.doc.activeElement).toBe(opener);

      // Re-open then destroy() clears & hides adviceEl/backdrop/optionsWrap + cleans listeners + restores focus
      modal.update({
        ...BASE_VAULT_PROMPT,
        hasUnownedHighTierRelic: false,
        hasUnownedCommonRelic: false,
      });
      expect(adviceEl.hidden).toBe(false);
      expect(adviceEl.textContent).toContain('遗物已收齐');
      expect(optionsWrap.children.length).toBeGreaterThan(0);
      modal.destroy();
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children).toHaveLength(0);
      expect(adviceEl.hidden).toBe(true);
      expect(adviceEl.textContent).toBe('');
      expect(activeDom.windowListeners).toHaveLength(0);
      expect(activeDom.doc.activeElement).toBe(opener);
    } finally {
      modal.destroy();
    }
  });

  it('survives style:undefined mocks, non-object/array/primitive updates, and extreme numeric values (NaN/Infinity/-5/1e25) with floor & nearbyAlertableCount capped at 99 and zero NaN/1e+25 leaks', () => {
    activeDom = installFakeDom({ omitStyle: true });
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const adviceEl = activeDom.host.findByClass('nc-vault-advice')!;
      const titleEl = activeDom.host.findByClass('nc-vault-title')!;
      const metaEl = activeDom.host.findByClass('nc-vault-meta')!;
      const cardEl = activeDom.host.findByClass('nc-vault-card')!;

      // Extreme huge values (1e25) -> floor & nearby capped to 99, zero scientific notation anywhere
      expect(() =>
        modal.update({
          ...BASE_VAULT_PROMPT,
          vaultId: 'vault_huge_1e25',
          floor: 1e25,
          floorHostility: 1e25,
          plunderHostilityAfter: 1e25,
          alertRadius: 1e25,
          nearbyAlertableCount: 1e25,
          plunderFallbackTotalHeal: 1e25,
          skimFallbackHeal: 1e25,
        }),
      ).not.toThrow();
      expect(titleEl.textContent).toBe('第 99 层 · 藏器宝库');
      expect(adviceEl.textContent).toContain('周边 99 处异兽追击');
      expect(metaEl.textContent).toContain('99 只');
      expect(cardEl.textContent).not.toMatch(/1e\+\d+/i);
      expect(cardEl.textContent).not.toContain('NaN');
      expect(cardEl.textContent).not.toContain('Infinity');

      // NaN / Infinity / -5 -> floor clamped to 1, nearby clamped to 0, zero NaN/Infinity leaks
      for (const badNum of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -5]) {
        expect(() =>
          modal.update({
            ...BASE_VAULT_PROMPT,
            vaultId: `vault_bad_${String(badNum)}`,
            floor: badNum,
            floorHostility: badNum,
            plunderHostilityAfter: badNum,
            alertRadius: badNum,
            nearbyAlertableCount: badNum,
            plunderFallbackTotalHeal: badNum,
            skimFallbackHeal: badNum,
          }),
        ).not.toThrow();
        expect(titleEl.textContent).toBe('第 1 层 · 藏器宝库');
        expect(adviceEl.textContent).toContain('周边暂无异兽会被惊动');
        expect(cardEl.textContent).not.toContain('NaN');
        expect(cardEl.textContent).not.toContain('Infinity');
        expect(cardEl.textContent).not.toMatch(/1e\+\d+/i);
      }

      // Non-object / array / primitive updates close cleanly without throwing and clear adviceEl
      for (const badPrompt of [undefined, [], 'bad', 42, false, null]) {
        modal.update(BASE_VAULT_PROMPT);
        expect(modal.isOpen()).toBe(true);
        expect(() => modal.update(badPrompt as unknown as VaultPromptView | null)).not.toThrow();
        expect(modal.isOpen()).toBe(false);
        expect(adviceEl.hidden).toBe(true);
        expect(adviceEl.textContent).toBe('');
        expect(activeDom.doc.activeElement).toBe(opener);
      }
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. Static Source Hygiene & Strict Boundary Guardrails
// =============================================================================

describe('W5 Source Hygiene Guardrails', () => {
  it('enforces zero forbidden terms, zero slang, zero false Option B claims, zero Math.random/JSON.stringify/innerHTML/blur/#000/#fff in both modal files', () => {
    for (const relPath of ['src/ui/altarOfferModal.ts', 'src/ui/vaultOfferModal.ts'] as const) {
      const src = readWorkspaceFile(relPath);
      expect(findForbiddenTerm(src), `${relPath} forbidden term`).toBeNull();
      expect(src, `${relPath} slang`).not.toMatch(SLANG_RE);
      expect(src, `${relPath} false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
      expect(src, `${relPath} Math.random`).not.toContain('Math.' + 'random');
      expect(src, `${relPath} JSON.stringify`).not.toContain('JSON.' + 'stringify');
      expect(src, `${relPath} innerHTML`).not.toContain('inner' + 'HTML');
      expect(src, `${relPath} CSS blur`).not.toMatch(/(?:backdrop-)?filter[^;\n]*blur\s*\(/i);
      expect(src, `${relPath} CSS blur value`).not.toMatch(/(?<!\.)\bblur\s*\(\s*\d/i);
      expect(src, `${relPath} pure black/white hex`).not.toMatch(/#(?:000|fff|000000|ffffff)\b/i);
      expect(src, `${relPath} Western star`).not.toContain('★');
    }
  });

  it('styles .nc-altar-advice & .nc-vault-advice declaratively in src/ui/styles.css with 640p compaction rules and passes full auditStylesCssRedlines', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const audit = auditStylesCssRedlines(rawCss);
    expect(audit.violations).toEqual([]);

    const css = stripCssCommentsAndStrings(rawCss);

    // .nc-vault-advice declared right after .nc-vault-meta and before .nc-vault-options
    const vaultMetaIdx = css.indexOf('.nc-vault-meta {');
    const vaultAdviceIdx = css.indexOf('.nc-vault-advice {');
    const vaultOptionsIdx = css.indexOf('.nc-vault-options {');
    expect(vaultMetaIdx).toBeGreaterThan(-1);
    expect(vaultAdviceIdx).toBeGreaterThan(vaultMetaIdx);
    expect(vaultOptionsIdx).toBeGreaterThan(vaultAdviceIdx);

    const vaultAdviceRule = /\.nc-vault-advice\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(vaultAdviceRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(vaultAdviceRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(vaultAdviceRule).toMatch(/background:\s*rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.08\s*\)/);
    expect(vaultAdviceRule).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.28\s*\)/);

    // .nc-altar-advice declared right after .nc-altar-meta and before .nc-altar-options
    const altarMetaIdx = css.indexOf('.nc-altar-meta {');
    const altarAdviceIdx = css.indexOf('.nc-altar-advice {');
    const altarOptionsIdx = css.indexOf('.nc-altar-options {');
    expect(altarMetaIdx).toBeGreaterThan(-1);
    expect(altarAdviceIdx).toBeGreaterThan(altarMetaIdx);
    expect(altarOptionsIdx).toBeGreaterThan(altarAdviceIdx);

    const altarAdviceRule = /\.nc-altar-advice\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(altarAdviceRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(altarAdviceRule).toMatch(/color:\s*var\(--nc-amber-bright\)/);
    expect(altarAdviceRule).toMatch(/background:\s*rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.08\s*\)/);
    expect(altarAdviceRule).toMatch(/border:\s*1px\s+solid\s+rgba\(\s*212\s*,\s*168\s*,\s*83\s*,\s*0\.28\s*\)/);

    // WCAG AA >= 4.5:1 contrast on both altar plum (#2B1B36) and vault slate (#181E30) cards
    const amberBright = /--nc-amber-bright:\s*(#[0-9a-fA-F]{6})/.exec(css)?.[1] ?? '';
    expect(amberBright).toMatch(/^#[0-9a-fA-F]{6}$/);
    const blend = (bgHex: string): string => {
      const bg = hexToRgb(bgHex);
      const ch = (fg: number, b: number) =>
        Math.round(fg * 0.08 + b * 0.92)
          .toString(16)
          .padStart(2, '0');
      return `#${ch(212, bg.r)}${ch(168, bg.g)}${ch(83, bg.b)}`;
    };
    expect(contrastRatio(amberBright, blend('#2B1B36'))).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(amberBright, blend('#181E30'))).toBeGreaterThanOrEqual(4.5);

    // 640p compaction rules present in trailing @media (max-width: 1120px), (max-height: 680px)
    const media1120Header = '@media (max-width: 1120px), (max-height: 680px)';
    const last1120Idx = css.lastIndexOf(media1120Header);
    expect(last1120Idx).toBeGreaterThan(-1);
    const trailing1120 = css.slice(last1120Idx);
    for (const sel of [
      '.nc-altar-advice',
      '.nc-vault-backdrop',
      '.nc-vault-card',
      '.nc-vault-advice',
      '.nc-vault-option',
      '.nc-sanctuary-backdrop',
      '.nc-sanctuary-modal',
      '.nc-sanctuary-advice',
      '.nc-sanctuary-card',
    ] as const) {
      expect(trailing1120, `Missing 640p compaction rule for ${sel}`).toContain(sel);
    }
  });

  it('integrates real createRun + step(interact) + projectRunStateToViewModel for both Vault and Altar into live modals', () => {
    const findRunWithFloorFeature = (
      feature: 'vaults' | 'altars',
    ): RunState => {
      for (let seed = 202601; seed <= 202660; seed += 1) {
        let state = createRun(seed, {
          starterParty: [
            { speciesId: 'echo_eave' },
            { speciesId: 'corrode_moss' },
            { speciesId: 'ember_candle' },
          ],
          maxFloors: 5,
          vaultMode: true,
          altarMode: true,
          content: CONTENT_PACK,
        });
        for (let floorStep = 0; floorStep < 3; floorStep += 1) {
          const list = state.dungeon[feature];
          if (Array.isArray(list) && list.length > 0) {
            return state;
          }
          state = step(
            {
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
            },
            { type: 'interact' },
            CONTENT_PACK,
          );
        }
      }
      throw new Error(`Could not locate real ${feature} in createRun seeds`);
    };

    activeDom = installFakeDom();

    // 1. Real Vault projection -> mountVaultOfferModal (including common-relics-owned high-only branch!)
    const vaultBase = findRunWithFloorFeature('vaults');
    const vault = vaultBase.dungeon.vaults![0]!;
    const allCommonRelics: RunState['relics'] = CONTENT_PACK.relics
      .filter((r) => r.rarity === 'common')
      .map((r) => ({
        id: r.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      }));
    const openedVault = step(
      {
        ...vaultBase,
        relics: allCommonRelics,
        dungeon: { ...vaultBase.dungeon, playerPos: vault.pos },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
    expect(openedVault.pendingVaultId).toBe(vault.id);
    const vaultVm = projectRunStateToViewModel(openedVault, { content: CONTENT_PACK });
    expect(vaultVm.pendingVault).not.toBeNull();
    expect(vaultVm.pendingVault!.hasUnownedCommonRelic).toBe(false);
    expect(vaultVm.pendingVault!.hasUnownedHighTierRelic).toBe(true);

    const vaultModal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      vaultModal.update(vaultVm.pendingVault!);
      const vaultAdviceEl = activeDom.host.findByClass('nc-vault-advice')!;
      expect(vaultModal.isOpen()).toBe(true);
      expect(vaultAdviceEl.hidden).toBe(false);
      expect(vaultAdviceEl.textContent).toBe(resolveVaultDecisionAdvice(vaultVm.pendingVault!));
      expect(vaultAdviceEl.textContent).toContain('[2]');
      expect(vaultAdviceEl.textContent).toContain('[1]');
      expect(vaultAdviceEl.textContent).toContain('精良/稀珍');
      assertCleanAdviceCopy(vaultAdviceEl.textContent, 'real sim vault projection');
    } finally {
      vaultModal.destroy();
    }

    // 2. Real Altar projection -> mountAltarOfferModal
    const altarBase = findRunWithFloorFeature('altars');
    const altar = altarBase.dungeon.altars![0]!;
    const openedAltar = step(
      {
        ...altarBase,
        dungeon: { ...altarBase.dungeon, playerPos: altar.pos },
      },
      { type: 'interact' },
      CONTENT_PACK,
    );
    expect(openedAltar.pendingAltarId).toBe(altar.id);
    const altarVm = projectRunStateToViewModel(openedAltar, { content: CONTENT_PACK });
    expect(altarVm.altarOffer).toBeDefined();

    const altarModal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      altarModal.update(altarVm.altarOffer!);
      const altarAdviceEl = activeDom.host.findByClass('nc-altar-advice')!;
      expect(altarModal.isOpen()).toBe(true);
      expect(altarAdviceEl.hidden).toBe(false);
      expect(altarAdviceEl.textContent).toBe(resolveAltarDecisionAdvice(altarVm.altarOffer!));
      assertCleanAdviceCopy(altarAdviceEl.textContent, 'real sim altar projection');
    } finally {
      altarModal.destroy();
    }
  });
});

// =============================================================================
// 4. W21: Vault Option Buttons & Leave Button Tooltips, aria-label & Minimal-Mock-DOM Hardening
// =============================================================================

function assertCleanVaultTooltip(text: string, label: string): void {
  expect(text.length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} contains Western star`).not.toContain('★');
  expect(text, `${label} contains control chars`).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/1e\+\d+/i);
}

describe('W21: VaultOfferModal option/leave tooltips, aria-labels & minimal-mock-DOM hardening', () => {
  it('equips both plunder [1] & skim [2] cards and leaveBtn with truthful Chinese title & aria-label, updates dynamically across pools, and keeps 0 steady-frame writes', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const leaveBtn = activeDom.host.findByClass('nc-vault-leave-btn')!;
      expect(leaveBtn.title.length).toBeGreaterThan(0);
      expect(leaveBtn.title).toContain('[0]');
      expect(leaveBtn.title).toContain('[Esc]');
      expect(leaveBtn.title).toContain('暂离');
      assertCleanVaultTooltip(leaveBtn.title, 'vault leaveBtn title');

      const leaveAria = leaveBtn.getAttribute('aria-label') ?? '';
      expect(leaveAria.length).toBeGreaterThan(0);
      expect(leaveAria).toContain('暂离');
      assertCleanVaultTooltip(leaveAria, 'vault leaveBtn aria-label');

      modal.update(BASE_VAULT_PROMPT);
      const plunderBtn = activeDom.host.findByClass('nc-vault-option--plunder')!;
      const skimBtn = activeDom.host.findByClass('nc-vault-option--skim')!;
      expect(plunderBtn).not.toBeNull();
      expect(skimBtn).not.toBeNull();

      // Plunder [1] tooltip & aria-label summarize keybinding, name, upside & downside
      expect(plunderBtn.title).toContain('[1]');
      expect(plunderBtn.title).toContain('破印夺珍');
      expect(plunderBtn.title).toContain('优先启封稀珍遗物');
      expect(plunderBtn.title).toContain('惊动直距 9 格内');
      expect(plunderBtn.title).toContain('3 只非首领异兽');
      expect(plunderBtn.title).toContain('12 → 20');
      expect(plunderBtn.getAttribute('aria-label')).toBe(plunderBtn.title);
      assertCleanVaultTooltip(plunderBtn.title, 'plunderBtn danger title');

      // Skim [2] tooltip & aria-label summarize keybinding, name, upside & downside
      expect(skimBtn.title).toContain('[2]');
      expect(skimBtn.title).toContain('慎启偏匣');
      expect(skimBtn.title).toContain('优先取用常品遗物');
      expect(skimBtn.title).toContain('零敌意增幅');
      expect(skimBtn.title).toContain('不惊动周边异兽');
      expect(skimBtn.title).toContain('启封后宝匣即空');
      expect(skimBtn.getAttribute('aria-label')).toBe(skimBtn.title);
      assertCleanVaultTooltip(skimBtn.title, 'skimBtn danger title');

      // Steady-frame identical update -> 0 DOM writes across entire subtree (including title & aria-label)
      activeDom.host.resetWriteCounters();
      for (let i = 0; i < 6; i += 1) {
        modal.update({ ...BASE_VAULT_PROMPT });
      }
      expect(activeDom.host.totalSubtreeWrites()).toBe(0);

      // Calm & exhausted pool state updates tooltips truthfully
      modal.update({
        ...BASE_VAULT_PROMPT,
        nearbyAlertableCount: 0,
        floorHostility: 100,
        plunderHostilityAfter: 100,
        hasUnownedHighTierRelic: false,
        hasUnownedCommonRelic: false,
        plunderFallbackTotalHeal: 42,
        skimFallbackHeal: 18,
      });
      const exhaustedPlunder = activeDom.host.findByClass('nc-vault-option--plunder')!;
      const exhaustedSkim = activeDom.host.findByClass('nc-vault-option--skim')!;
      expect(exhaustedPlunder.title).toContain('遗物已尽收');
      expect(exhaustedPlunder.title).toContain('+42 气血');
      expect(exhaustedPlunder.title).toContain('近邻无游荡敌兽');
      expect(exhaustedPlunder.getAttribute('aria-label')).toBe(exhaustedPlunder.title);
      expect(exhaustedSkim.title).toContain('遗物已尽收');
      expect(exhaustedSkim.title).toContain('+18 气血');
      expect(exhaustedSkim.getAttribute('aria-label')).toBe(exhaustedSkim.title);
      assertCleanVaultTooltip(exhaustedPlunder.title, 'plunderBtn exhausted title');
      assertCleanVaultTooltip(exhaustedSkim.title, 'skimBtn exhausted title');
    } finally {
      modal.destroy();
    }
  });

  it('survives bare minimal mock DOM (missing setAttribute/removeAttribute/classList/replaceChildren/remove/style/blur & undefined global DOM constructors) across mount -> update -> click -> update(null) -> destroy', () => {
    const GLOBAL_KEYS = [
      'document',
      'window',
      'HTMLElement',
      'Element',
      'HTMLButtonElement',
      'Node',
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
      for (const k of ['window', 'HTMLElement', 'Element', 'HTMLButtonElement', 'Node'] as const) {
        Object.defineProperty(globalThis, k, { value: undefined, configurable: true, writable: true });
      }

      const chosen: string[] = [];
      const modal = mountVaultOfferModal(host as unknown as HTMLElement, {
        onChoose: (choice) => chosen.push(choice),
      });

      expect(() => modal.update(BASE_VAULT_PROMPT)).not.toThrow();
      expect(() => modal.update({ ...BASE_VAULT_PROMPT })).not.toThrow();

      const plunderBtn = findAllBare(host, (n) =>
        n.className.includes('nc-vault-option--plunder'),
      )[0]!;
      const skimBtn = findAllBare(host, (n) => n.className.includes('nc-vault-option--skim'))[0]!;
      const leaveBtn = findAllBare(host, (n) => n.className.includes('nc-vault-leave-btn'))[0]!;
      expect(plunderBtn.title).toContain('[1]');
      expect(plunderBtn.title).toContain('破印夺珍');
      expect(skimBtn.title).toContain('[2]');
      expect(skimBtn.title).toContain('慎启偏匣');
      expect(leaveBtn.title).toContain('[Esc]');

      // Click all 3 buttons to exercise .blur?.() on bare mock
      expect(() => plunderBtn.click()).not.toThrow();
      expect(() => skimBtn.click()).not.toThrow();
      expect(() => leaveBtn.click()).not.toThrow();
      expect(chosen).toEqual(['plunder', 'skim', 'leave']);

      const optionsWrap = findAllBare(host, (n) => n.className.includes('nc-vault-options'))[0]!;
      expect(optionsWrap.children.length).toBe(2);
      expect(() => modal.update(null)).not.toThrow();
      expect(optionsWrap.children.length).toBe(0);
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

  it('enforces W21 static guardrails on src/ui/vaultOfferModal.ts (zero .title.length, zero bare setAttribute/removeAttribute/replaceChildren/remove/blur)', () => {
    const src = readWorkspaceFile('src/ui/vaultOfferModal.ts');
    expect(src).not.toContain('.title.length');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src).not.toContain('★');
    expect(src.match(/\.setAttribute\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeSetAttr\b/);
    expect(src.match(/\.removeAttribute\s*\(/g) ?? []).toHaveLength(0);
    expect(src.match(/\.replaceChildren\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeClearChildren\b/);
    expect(src.match(/(?<!classList)\.remove\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeRemoveNode\b/);
    expect(src).not.toMatch(/\.blur\s*\(/);
  });
});

// =============================================================================
// 5. W23: Blood-Pact Altar Option/Leave Tooltips, ARIA Labels & Minimal-Mock-DOM Hardening
// =============================================================================

function assertCleanAltarTooltip(text: string, label: string): void {
  expect(text.length, `${label} must be non-empty`).toBeGreaterThan(0);
  expect(findForbiddenTerm(text), `${label} contains forbidden term`).toBeNull();
  expect(text, `${label} contains modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label} contains English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label} contains false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label} contains Western star`).not.toContain('★');
  expect(text, `${label} contains control chars`).not.toMatch(/[\u0000-\u001f\u007f]/);
  expect(text, `${label} leaked undefined`).not.toContain('undefined');
  expect(text, `${label} leaked NaN`).not.toContain('NaN');
  expect(text, `${label} leaked Infinity`).not.toContain('Infinity');
  expect(text, `${label} leaked scientific notation`).not.toMatch(/1e\+\d+/i);
}

describe('W23: AltarOfferModal option/leave tooltips, aria-labels & minimal-mock-DOM hardening', () => {
  it('equips [1] offer card across all 3 altar kinds (clamp, net HP preview, control-char sanitization), [2] leave card, and mount-once footer leaveBtn with truthful Chinese title & aria-label', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      // Mount-once footer leave button has truthful title & aria-label immediately before any update()
      const footerLeaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;
      expect(footerLeaveBtn).not.toBeNull();
      expect(footerLeaveBtn.title.length).toBeGreaterThan(15);
      expect(footerLeaveBtn.getAttribute('aria-label')).toBe(footerLeaveBtn.title);
      expect(footerLeaveBtn.title).toContain('[0]');
      expect(footerLeaveBtn.title).toContain('[S]');
      expect(footerLeaveBtn.title).toContain('[Esc]');
      expect(footerLeaveBtn.title).toContain('暂离古坛');
      expect(footerLeaveBtn.title).toContain('零损气血');
      expect(footerLeaveBtn.title).toContain('不惊动游荡异兽');
      expect(footerLeaveBtn.title).toContain('不增本层敌意');
      expect(footerLeaveBtn.title).toContain('保留古坛印记');
      expect(footerLeaveBtn.title).toContain('[E]');
      assertCleanAltarTooltip(footerLeaveBtn.title, 'altar footerLeaveBtn.title');

      // 1a. vitality_pact (unclamped, full HP -> includes net HP preview, omits clamp note)
      modal.update(BASE_ALTAR_OFFER);
      const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
      const stripEl = activeDom.host.findByClass('nc-altar-member-strip')!;
      expect(offerBtn).not.toBeNull();
      expect(leaveCardBtn).not.toBeNull();

      expect(offerBtn.title).toContain('[1] 献血立契 · 命脉血契');
      expect(offerBtn.title).toContain('存活全队最大气血 +15% 且攻击 +1');
      expect(offerBtn.title).toContain(
        '全队存活 2 兽各献最大气血 20%，共损 30 气血，保底留 1 气血不致死',
      );
      expect(offerBtn.title).not.toContain('已有夜兽触发 1 气血保底');
      expect(offerBtn.title).toContain('净气血：先损 30 · 回 +11（满血净 -19）');
      expect(offerBtn.getAttribute('aria-label')).toBe(offerBtn.title);
      assertCleanAltarTooltip(offerBtn.title, 'altar vitality_pact unclamped');

      // Existing per-member strip tooltip preserved
      expect(stripEl.title).toContain('檐鸣兽 78/78 → 63/78（-15）');
      expect(stripEl.title).toContain('苔蚀兽 80/80 → 65/80（-15）');

      // [2] leave card tooltip & aria-label aligned with sim leave semantics
      expect(leaveCardBtn.title.length).toBeGreaterThan(15);
      expect(leaveCardBtn.getAttribute('aria-label')).toBe(leaveCardBtn.title);
      expect(leaveCardBtn.title).toContain('[2] 暂离保留');
      expect(leaveCardBtn.title).toContain('零损气血');
      expect(leaveCardBtn.title).toContain('不惊动游荡异兽');
      expect(leaveCardBtn.title).toContain('不增本层敌意');
      expect(leaveCardBtn.title).toContain('保留古坛印记');
      expect(leaveCardBtn.title).toContain('[E]');
      assertCleanAltarTooltip(leaveCardBtn.title, 'altar leaveCardBtn.title');

      // 1b. vitality_pact (clamped to 1 HP + wounded net gain)
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_w23_vitality_clamped',
        totalHpSacrificed: 4,
        totalHpHealed: 11,
        anyClampedToOneHp: true,
        memberPreviews: [
          { name: '檐鸣兽', currentHp: 5, maxHp: 78, hpLoss: 4, hpAfter: 1 },
          { name: '苔蚀兽', currentHp: 1, maxHp: 80, hpLoss: 0, hpAfter: 1 },
        ],
      });
      const clampedVitalityBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      expect(clampedVitalityBtn.title).toContain('[1] 献血立契 · 命脉血契');
      expect(clampedVitalityBtn.title).toContain(
        '全队存活 2 兽各献最大气血 20%，共损 4 气血，保底留 1 气血不致死',
      );
      expect(clampedVitalityBtn.title).toContain('已有夜兽触发 1 气血保底');
      expect(clampedVitalityBtn.title).toContain('净气血：先损 4 · 回 +11（净 +7）');
      expect(clampedVitalityBtn.getAttribute('aria-label')).toBe(clampedVitalityBtn.title);
      assertCleanAltarTooltip(clampedVitalityBtn.title, 'altar vitality_pact clamped');

      // 2. charge_pact (no net HP preview, sanitizes injected control chars in blessingHeadline)
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_w23_charge',
        kind: 'charge_pact',
        hpCostPct: 25,
        livingCount: 3,
        totalHpSacrificed: 45,
        anyClampedToOneHp: false,
        blessingHeadline: '全队满充能\u0007\n · \u001f启封 1 件高阶遗物\r\t',
        blessingDetail: '存活成员充能回满，并按稀珍优先直获 1 件未持遗物。',
      });
      const chargeBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      expect(chargeBtn.title).toContain('[1] 献血立契 · 灵势血契');
      expect(chargeBtn.title).toContain('全队满充能 · 启封 1 件高阶遗物');
      expect(chargeBtn.title).toContain(
        '全队存活 3 兽各献最大气血 25%，共损 45 气血，保底留 1 气血不致死',
      );
      expect(chargeBtn.title).not.toContain('净气血');
      expect(chargeBtn.title).not.toContain('已有夜兽触发 1 气血保底');
      expect(chargeBtn.getAttribute('aria-label')).toBe(chargeBtn.title);
      assertCleanAltarTooltip(chargeBtn.title, 'altar charge_pact sanitized');

      // 3. sight_pact (clamped, no net HP preview)
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_w23_sight',
        kind: 'sight_pact',
        hpCostPct: 15,
        livingCount: 1,
        totalHpSacrificed: 10,
        anyClampedToOneHp: true,
        blessingHeadline: '本层视野扩大 · 显形全层节点与机关',
        blessingDetail: '视野半径扩展并显形本层全部节点与机关位置。',
      });
      const sightBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      expect(sightBtn.title).toContain('[1] 献血立契 · 夜瞳血契');
      expect(sightBtn.title).toContain('本层视野扩大 · 显形全层节点与机关');
      expect(sightBtn.title).toContain(
        '全队存活 1 兽各献最大气血 15%，共损 10 气血，保底留 1 气血不致死',
      );
      expect(sightBtn.title).toContain('已有夜兽触发 1 气血保底');
      expect(sightBtn.title).not.toContain('净气血');
      expect(sightBtn.getAttribute('aria-label')).toBe(sightBtn.title);
      assertCleanAltarTooltip(sightBtn.title, 'altar sight_pact clamped');

      // 4. Blank / non-string blessingHeadline omits dangling blessing segment cleanly
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_w23_blank_headline',
        kind: 'sight_pact',
        blessingHeadline: ' \u001f\n ',
      });
      const blankHeadlineBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      expect(blankHeadlineBtn.title).toContain('[1] 献血立契 · 夜瞳血契');
      expect(blankHeadlineBtn.title).not.toContain('契约赐福：');
      expect(blankHeadlineBtn.getAttribute('aria-label')).toBe(blankHeadlineBtn.title);
      assertCleanAltarTooltip(blankHeadlineBtn.title, 'altar blank headline');
    } finally {
      modal.destroy();
    }
  });

  it('keeps steady-frame identical update() and closed update(null) at strictly 0 DOM writes (including title & setAttribute)', () => {
    activeDom = installFakeDom();
    const modal = mountAltarOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      modal.update(BASE_ALTAR_OFFER);

      const dialog = activeDom.host.findByClass('nc-altar-card')!;
      const offerBtn = activeDom.host.findByClass('nc-altar-option--offer')!;
      const leaveCardBtn = activeDom.host.findByClass('nc-altar-option--leave')!;
      const footerLeaveBtn = activeDom.host.findByClass('nc-altar-leave-btn')!;

      expect(offerBtn.title.length).toBeGreaterThan(0);
      expect(leaveCardBtn.title.length).toBeGreaterThan(0);
      expect(footerLeaveBtn.title.length).toBeGreaterThan(0);

      const spyDialogAttr = vi.spyOn(dialog, 'setAttribute');
      const spyOfferAttr = vi.spyOn(offerBtn, 'setAttribute');
      const spyLeaveCardAttr = vi.spyOn(leaveCardBtn, 'setAttribute');
      const spyFooterAttr = vi.spyOn(footerLeaveBtn, 'setAttribute');

      activeDom.host.resetWriteCounters();
      for (let i = 0; i < 6; i += 1) {
        modal.update({
          ...BASE_ALTAR_OFFER,
          memberPreviews: [...BASE_ALTAR_OFFER.memberPreviews],
        });
      }
      expect(activeDom.host.totalSubtreeWrites()).toBe(0);
      expect(spyDialogAttr).not.toHaveBeenCalled();
      expect(spyOfferAttr).not.toHaveBeenCalled();
      expect(spyLeaveCardAttr).not.toHaveBeenCalled();
      expect(spyFooterAttr).not.toHaveBeenCalled();

      // Close modal, then verify repeated closed update(null) writes strictly 0 DOM mutations
      modal.update(null);
      activeDom.host.resetWriteCounters();
      for (let i = 0; i < 4; i += 1) {
        modal.update(null);
      }
      expect(activeDom.host.totalSubtreeWrites()).toBe(0);
      expect(spyDialogAttr).not.toHaveBeenCalled();
      expect(spyFooterAttr).not.toHaveBeenCalled();
    } finally {
      modal.destroy();
    }
  });

  it('survives full-tree bare dataset-less minimal mock DOM (missing setAttribute/removeAttribute/classList/replaceChildren/remove/style/dataset/blur & undefined global DOM constructors) across mount -> open -> click -> re-render -> update(null) -> destroy with host.children.length === 0', () => {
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

    interface BareAltarEl {
      readonly tagName: string;
      id: string;
      type: string;
      tabIndex: number;
      hidden: boolean;
      disabled: boolean;
      className: string;
      textContent: string;
      title?: string;
      parentNode: BareAltarEl | null;
      readonly children: BareAltarEl[];
      readonly listeners: Array<{ type: string; listener: (event: unknown) => void }>;
      appendChild(child: BareAltarEl): BareAltarEl;
      removeChild(child: BareAltarEl): BareAltarEl;
      addEventListener(type: string, listener: (event: unknown) => void): void;
      removeEventListener(type: string, listener: (event: unknown) => void): void;
      click(): void;
      findByClass(cls: string): BareAltarEl | null;
    }

    const createBareEl = (tag: string, stubbornRemove = false): BareAltarEl => {
      const el: BareAltarEl = {
        tagName: tag.toUpperCase(),
        id: '',
        type: '',
        tabIndex: -1,
        hidden: false,
        disabled: false,
        className: '',
        textContent: '',
        parentNode: null,
        children: [],
        listeners: [],
        appendChild(child: BareAltarEl): BareAltarEl {
          if (child.parentNode && child.parentNode !== el) {
            child.parentNode.removeChild(child);
          }
          child.parentNode = el;
          el.children.push(child);
          return child;
        },
        removeChild(child: BareAltarEl): BareAltarEl {
          if (stubbornRemove) {
            return child;
          }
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
        findByClass(cls: string): BareAltarEl | null {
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

      const chosen: Array<'offer' | 'leave'> = [];
      const modal = mountAltarOfferModal(host as unknown as HTMLElement, {
        onChoose: (choice) => chosen.push(choice),
      });

      const optionsWrap = host.findByClass('nc-altar-options')!;
      const footerLeaveBtn = host.findByClass('nc-altar-leave-btn')!;
      expect(optionsWrap).not.toBeNull();
      expect(footerLeaveBtn.title).toContain('暂离古坛');
      expect(footerLeaveBtn.title).toContain('[Esc]');

      // Open frame 1 (vitality_pact)
      expect(() => modal.update(BASE_ALTAR_OFFER)).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);
      const offerBtn1 = host.findByClass('nc-altar-option--offer')!;
      const leaveCard1 = host.findByClass('nc-altar-option--leave')!;
      expect(offerBtn1.title).toContain('[1] 献血立契 · 命脉血契');
      expect(leaveCard1.title).toContain('[2] 暂离保留');

      // Clicking all buttons without .blur() or .dataset must not throw
      expect(() => offerBtn1.click()).not.toThrow();
      expect(() => leaveCard1.click()).not.toThrow();
      expect(() => footerLeaveBtn.click()).not.toThrow();
      expect(chosen).toEqual(['offer', 'leave', 'leave']);

      // Re-render frame 2 must drain previous optionsWrap children (stays 2, never accumulates)
      expect(() =>
        modal.update({
          ...BASE_ALTAR_OFFER,
          altarId: 'bare_altar_2',
          kind: 'charge_pact',
          blessingHeadline: '全队满充能 · 启封 1 件高阶遗物',
        }),
      ).not.toThrow();
      expect(optionsWrap.children.length).toBe(2);

      // update(null) closes and drains optionsWrap cleanly
      expect(() => modal.update(null)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(optionsWrap.children.length).toBe(0);

      // Re-open then destroy removes backdrop from host cleanly
      expect(() =>
        modal.update({
          ...BASE_ALTAR_OFFER,
          altarId: 'bare_altar_3',
          kind: 'sight_pact',
        }),
      ).not.toThrow();
      expect(optionsWrap.children.length).toBe(2);
      expect(() => modal.destroy()).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(optionsWrap.children.length).toBe(0);
      expect(host.children.length).toBe(0);

      // Secondary edge checks: non-function HTMLElement global, window without removeEventListener,
      // and stubborn removeChild (prevLen loop termination guard)
      const stubbornHost = createBareEl('div');
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: {},
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: {
          addEventListener() {},
        },
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'document', {
        value: {
          activeElement: { focus() {} },
          createElement: (tag: string) => createBareEl(tag, true),
        },
        configurable: true,
        writable: true,
      });
      const stubbornModal = mountAltarOfferModal(stubbornHost as unknown as HTMLElement, {
        onChoose: vi.fn(),
      });
      expect(() => stubbornModal.update(BASE_ALTAR_OFFER)).not.toThrow();
      expect(() => stubbornModal.update(null)).not.toThrow();
      expect(() => stubbornModal.destroy()).not.toThrow();
    } finally {
      for (const [key, desc] of saved) {
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    }
  });

  it('[492b68d7 W23 P2-1 & B-P2-2] includes sanitized fallbackNote in altar offer tooltip/aria-label (deduped) and enforces vault safeClearChildren prevLen termination guard', () => {
    const dom = installFakeDom();
    try {
      const modal = mountAltarOfferModal(dom.host as unknown as HTMLElement, {
        onChoose: vi.fn(),
      });
      modal.update({
        ...BASE_ALTAR_OFFER,
        kind: 'charge_pact',
        blessingHeadline: '全队满充能 · 全队攻击 +2',
        blessingDetail: '全队立即满充能，且遗物全拥时改赐永久攻击增幅。',
        fallbackNote: '遗物已全拥，改赐全队攻击 +2\u0007',
      });
      const offerBtn = dom.host.findByClass('nc-altar-option--offer')!;
      expect(offerBtn.title).toContain('遗物已全拥，改赐全队攻击 +2');
      expect(offerBtn.getAttribute('aria-label')).toContain('遗物已全拥，改赐全队攻击 +2');
      expect(offerBtn.title).not.toContain('\u0007');

      // When fallbackNote is already contained in blessingHeadline, do not duplicate it
      modal.update({
        ...BASE_ALTAR_OFFER,
        altarId: 'altar_dedup',
        kind: 'charge_pact',
        blessingHeadline: '遗物已全拥，改赐全队攻击 +2',
        fallbackNote: '遗物已全拥，改赐全队攻击 +2',
      });
      const offerBtnDedup = dom.host.findByClass('nc-altar-option--offer')!;
      expect(offerBtnDedup.title.split('遗物已全拥，改赐全队攻击 +2').length - 1).toBe(1);
      modal.destroy();
    } finally {
      dom.restore();
    }

    const vaultSrc = readWorkspaceFile('src/ui/vaultOfferModal.ts');
    expect(vaultSrc).toMatch(/if\s*\(\s*el\.children\.length\s*>=\s*prevLen\s*\)\s*break\s*;/);
  });

  it('enforces W23 static guardrails on src/ui/altarOfferModal.ts (zero .title.length, single .setAttribute/.replaceChildren/.remove, prevLen guard, zero bare .blur, guarded HTMLElement & window.removeEventListener, clean copy)', () => {
    const src = readWorkspaceFile('src/ui/altarOfferModal.ts');
    expect(src).not.toContain('.title.length');
    expect(findForbiddenTerm(src)).toBeNull();
    expect(src).not.toMatch(SLANG_RE);
    expect(src).not.toMatch(FALSE_OPTION_B_HP_RE);
    expect(src).not.toContain('★');
    expect(src.match(/\.setAttribute\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeSetAttr\b/);
    expect(src.match(/\.removeAttribute\s*\(/g) ?? []).toHaveLength(0);
    expect(src.match(/\.replaceChildren\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeClearChildren\b/);
    expect(src).toMatch(/if\s*\(\s*el\.children\.length\s*>=\s*prevLen\s*\)\s*break\s*;/);
    expect(src.match(/(?<!classList)\.remove\s*\(/g) ?? []).toHaveLength(1);
    expect(src).toMatch(/function\s+safeRemoveNode\b/);
    expect(src).not.toMatch(/\.blur\s*\(/);
    expect(src).not.toMatch(/\.classList\./);
    expect(src).toMatch(/typeof\s+HTMLElement\s*===\s*'function'/);
    expect(src).toMatch(/typeof\s+window\.removeEventListener\s*===\s*'function'/);
  });
});
