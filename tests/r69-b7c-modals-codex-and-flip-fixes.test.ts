/**
 * R69-B7C Regression Tests — Five-Dimension Audit P1 Closures, LCA Stacking, Restricted-DOM Leak Immunity,
 * Codex Scroll-Cue Clearance Parity, Shrine Dual-Tag Teaser Width, Stub DOM Guards, & Settlement Flip Anti-Blank.
 *
 * Covers:
 * 1. [AUD-8b0e P1-1] + [R98-3][P2] Codex detail scroll-cue 34px alignment, zero phantom scrollbar/jitter,
 *    and defensive `getFocusableElements` (`querySelectorAll` / `getClientRects`) Tab trap safety
 *    (`src/ui/codexModal.ts`, `src/ui/styles.css`).
 * 2. [AUD-8b0e P1-2] Shrine modal 3-card width expansion across 640p / 720p / 1080p so dual-tag
 *    single-line synergy teasers (up to 244px) never truncate core numbers (`src/ui/styles.css`).
 * 3. [AUD-8b0e P1-3] + [R96-1][P1] + [R99-1][P1] + [c5e4505f P1-5] Vault / Sanctuary / EliteTrial modals:
 *    - LCA-scoped z-index comparison (unlocks shared z-index host shells like `<div id="app" style="z-index:1">`),
 *    - `getAttribute('hidden') != null` visibility guard,
 *    - `try/catch` + `try/finally` restricted/Proxy DOM teardown (including throwing `.style` getters,
 *      `closest()`, `getAttribute()`, `querySelectorAll()`, `focus()`, `remove()`) with 0 leaked window listeners,
 *    - truthful non-rare plunder tag when `!hasHighTier`, optional `.blur?.()` / `.remove?.()`,
 *      and vault reduced-motion CSS (`src/ui/vaultOfferModal.ts`, `src/ui/sanctuaryModal.ts`,
 *      `src/ui/eliteTrialModal.ts`, `src/ui/styles.css`).
 * 4. [AUD-8b0e P2-1/2] `baseCampOverlay.ts` (`isConnected === false`) & `pactReplaceModal.ts`
 *    (minimal stub DOM without `HTMLElement`/`HTMLButtonElement`/`classList`/`isConnected`, plus
 *    `.nc-pact-replace-slot:hover/:focus-visible .nc-pact-replace-slot-cta` CSS).
 * 5. [QA-Visual-Settlement-BlankFirstChip] `@keyframes nc-settlement-card-flip` minimum opacity >= 0.85
 *    (zero first-frame `opacity: 0` flash) while staying strictly compositor-only (`src/ui/styles.css`).
 * 6. [AUD-23c8 P2-1] Battle relic toast high-specificity width clearance against Boss HUD at
 *    1280x720 (`x=[948, 1264]`, 8px clear of 940px) & 1024x640 (`x=[832, 1012]`, 12px clear of 820px)
 *    while preserving R63 baseline selector compatibility (`src/ui/styles.css`).
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import type { BaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountEliteTrialModal, type EliteTrialChoice, type EliteTrialModalView } from '../src/ui/eliteTrialModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexView,
  SanctuaryPromptView,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';
import type { SanctuaryChoice, VaultChoice } from '../src/sim/index';

// =============================================================================
// Shared CSS & Color Contrast Helpers
// =============================================================================

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractKeyframesBlock(css: string, name: string): string {
  const re = new RegExp(`@keyframes\\s+${name}\\s*\\{`);
  const match = re.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    const ch = css[i];
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function extractAllStandaloneRuleBlocks(css: string, selector: string): string[] {
  const normalizedTarget = selector.replace(/\s+/g, ' ').trim();
  const blocks: string[] = [];
  let i = 0;
  while (i < css.length) {
    const brace = css.indexOf('{', i);
    if (brace < 0) break;
    const header = css.slice(i, brace).trim();
    let depth = 0;
    let end = brace;
    for (let j = brace; j < css.length; j += 1) {
      if (css[j] === '{') depth += 1;
      else if (css[j] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = j;
          break;
        }
      }
    }
    const body = css.slice(brace + 1, end);
    if (!header.startsWith('@')) {
      const selectors = header
        .split(',')
        .map((s) => s.replace(/\s+/g, ' ').trim())
        .filter((s) => s.length > 0);
      if (selectors.includes(normalizedTarget)) {
        blocks.push(body);
      }
    }
    i = end + 1;
  }
  return blocks;
}

function resolveCssHexVar(css: string, varName: string): string {
  const escaped = varName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!match) {
    throw new Error(`Missing CSS color variable ${varName}`);
  }
  return match[1]!;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace('#', '');
  const rgb = [0, 2, 4].map((idx) => {
    const c = Number.parseInt(clean.slice(idx, idx + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0]! + 0.7152 * rgb[1]! + 0.0722 * rgb[2]!;
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

// =============================================================================
// Flexible Fake DOM Harness (supports full, minimal stub, and throwing Proxy modes)
// =============================================================================

interface FakeRect {
  top: number;
  bottom: number;
  left: number;
  right: number;
  width: number;
  height: number;
}

type ListenerFn = (event: unknown) => void;

interface FakeDomOptions {
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly omitClassList?: boolean;
  readonly omitIsConnected?: boolean;
  readonly omitHtmlElementGlobals?: boolean;
  readonly omitBlurAndRemove?: boolean;
  readonly omitBoundingRect?: boolean;
}

class FakeClassList {
  private readonly owner: FakeElement;
  constructor(owner: FakeElement) {
    this.owner = owner;
  }
  private tokens(): string[] {
    return this.owner.className
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => t.length > 0);
  }
  contains(token: string): boolean {
    return this.tokens().includes(token);
  }
  add(...tokens: string[]): void {
    const set = new Set(this.tokens());
    for (const t of tokens) {
      if (t) set.add(t);
    }
    this.owner.className = Array.from(set).join(' ');
  }
  remove(...tokens: string[]): void {
    const drop = new Set(tokens);
    this.owner.className = this.tokens()
      .filter((t) => !drop.has(t))
      .join(' ');
  }
  toggle(token: string, force?: boolean): boolean {
    const has = this.contains(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave) {
      this.add(token);
    } else {
      this.remove(token);
    }
    return shouldHave;
  }
}

class FakeElement {
  readonly nodeType = 1;
  readonly tagName: string;
  className = '';
  id = '';
  title = '';
  type = '';
  value = '';
  tabIndex = 0;
  hidden = false;
  disabled = false;
  width = 0;
  height = 0;
  scrollTop = 0;
  scrollHeight = 0;
  clientHeight = 0;
  parentElement: FakeElement | null = null;
  parentNode: unknown = null;
  children: FakeElement[] = [];
  dataset: Record<string, string | undefined> = {};
  style: Record<string, string> = {};
  classList?: FakeClassList;
  isConnected?: boolean;
  rect: FakeRect = { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
  focusCount = 0;
  blurCount = 0;
  querySelectorAllCount = 0;
  blur?: () => void;
  remove?: () => void;
  getBoundingClientRect?: () => FakeRect;
  getClientRects?: () => ArrayLike<FakeRect> | null;
  closest?: (selector: string) => FakeElement | null;

  private _textContent = '';
  private readonly attrs = new Map<string, string>();
  private readonly listeners = new Map<string, Set<ListenerFn>>();
  private readonly docRef: FakeDocument;

  constructor(tag: string, docRef: FakeDocument, opts: FakeDomOptions) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    if (!opts.omitClassList) {
      this.classList = new FakeClassList(this);
    }
    if (!opts.omitIsConnected) {
      this.isConnected = true;
    }
    if (!opts.omitBlurAndRemove) {
      this.blur = () => {
        this.blurCount += 1;
        if (this.docRef.activeElement === this) {
          this.docRef.activeElement = null;
        }
      };
      this.remove = () => {
        if (this.parentElement) {
          const idx = this.parentElement.children.indexOf(this);
          if (idx >= 0) this.parentElement.children.splice(idx, 1);
          this.parentElement = null;
          this.parentNode = null;
        }
        if (!opts.omitIsConnected) {
          this.isConnected = false;
        }
      };
    }
    if (!opts.omitBoundingRect) {
      this.getBoundingClientRect = () => ({ ...this.rect });
    }
    this.closest = (selector: string): FakeElement | null => {
      let cur: FakeElement | null = this;
      while (cur) {
        if (matchesSimpleSelector(cur, selector)) {
          return cur;
        }
        cur = cur.parentElement;
      }
      return null;
    };
  }

  get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this._textContent = val;
    this.children = [];
  }

  getAttribute(name: string): string | null {
    if (name === 'id') return this.id || null;
    if (name === 'class') return this.className || null;
    return this.attrs.has(name) ? (this.attrs.get(name) ?? null) : null;
  }

  setAttribute(name: string, value: string): void {
    const str = String(value);
    this.attrs.set(name, str);
    if (name === 'id') this.id = str;
    if (name === 'class') this.className = str;
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = str;
    }
  }

  removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentElement = null;
      child.parentNode = null;
    }
    this.children = [];
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  focus(): void {
    this.focusCount += 1;
    this.docRef.activeElement = this;
  }

  addEventListener(type: string, fn: ListenerFn): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  removeEventListener(type: string, fn: ListenerFn): void {
    this.listeners.get(type)?.delete(fn);
  }

  listenerCount(type?: string): number {
    if (type) return this.listeners.get(type)?.size ?? 0;
    let total = 0;
    for (const set of this.listeners.values()) total += set.size;
    return total;
  }

  dispatch(type: string, eventInit: Record<string, unknown> = {}): void {
    const evt: Record<string, unknown> = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
      ...eventInit,
    };
    let cur: FakeElement | null = this;
    while (cur) {
      evt.currentTarget = cur;
      const set = cur.listeners.get(type);
      if (set) {
        for (const fn of Array.from(set)) {
          fn(evt);
        }
      }
      cur = type === 'click' ? cur.parentElement : null;
    }
  }

  click(): void {
    if (this.disabled) return;
    this.dispatch('click');
  }

  getContext(): Record<string, unknown> {
    return {
      clearRect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      closePath: () => {},
      fill: () => {},
      stroke: () => {},
      arc: () => {},
      ellipse: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      setTransform: () => {},
      drawImage: () => {},
      fillText: () => {},
      measureText: () => ({ width: 20 }),
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }

  hasClass(cls: string): boolean {
    return this.className.split(/\s+/).includes(cls);
  }

  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      if (el.hasClass(cls)) out.push(el);
      for (const c of el.children) visit(c);
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    return this.findAllByClass(cls)[0] ?? null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    this.querySelectorAllCount += 1;
    const out: FakeElement[] = [];
    const visit = (el: FakeElement): void => {
      for (const c of el.children) {
        if (matchesSimpleSelector(c, selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  const s = selector.trim();
  if (s === '[hidden]') {
    return el.hidden === true || el.getAttribute('hidden') !== null;
  }
  if (s === '[role="dialog"]') {
    return el.getAttribute('role') === 'dialog';
  }
  if (s === 'button[data-slot-index]') {
    return el.tagName === 'BUTTON' && el.dataset.slotIndex !== undefined;
  }
  if (s === 'button') {
    return el.tagName === 'BUTTON';
  }
  if (s.includes('button:not([disabled])')) {
    return (el.tagName === 'BUTTON' || el.tagName === 'INPUT') && !el.disabled;
  }
  if (s.startsWith('.')) {
    return el.hasClass(s.slice(1));
  }
  return false;
}

class FakeDocument {
  activeElement: FakeElement | null = null;
  body: FakeElement;
  hidden = false;
  private readonly opts: FakeDomOptions;

  constructor(opts: FakeDomOptions) {
    this.opts = opts;
    this.body = new FakeElement('body', this, opts);
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this, this.opts);
  }
}

interface InstalledDom {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly winObj: Record<string, unknown>;
  readonly windowListeners: Array<{ readonly type: string; readonly fn: ListenerFn; readonly capture: boolean }>;
  readonly flushRafs: () => void;
  readonly dispatchWindowKeyDown: (init: Record<string, unknown>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
  };
  readonly restore: () => void;
}

function installFakeDom(opts: FakeDomOptions = {}): InstalledDom {
  const g = globalThis as Record<string, unknown>;
  const origWindow = g.window;
  const origDocument = g.document;
  const origHTMLElement = g.HTMLElement;
  const origHTMLButtonElement = g.HTMLButtonElement;
  const origRAF = g.requestAnimationFrame;
  const origCAF = g.cancelAnimationFrame;

  const doc = new FakeDocument(opts);
  const host = doc.createElement('div');
  host.id = 'nc-test-host';
  doc.body.appendChild(host);

  const windowListeners: Array<{ readonly type: string; readonly fn: ListenerFn; readonly capture: boolean }> = [];
  let rafId = 1;
  const rafQueue = new Map<number, () => void>();

  const winObj: Record<string, unknown> = {
    innerWidth: opts.innerWidth ?? 1280,
    innerHeight: opts.innerHeight ?? 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: ListenerFn, capture?: boolean | { capture?: boolean }) {
      const cap = typeof capture === 'boolean' ? capture : Boolean(capture?.capture);
      windowListeners.push({ type, fn, capture: cap });
    },
    removeEventListener(type: string, fn: ListenerFn, capture?: boolean | { capture?: boolean }) {
      const cap = typeof capture === 'boolean' ? capture : Boolean(capture?.capture);
      const idx = windowListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame(cb: () => void): number {
      const id = rafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      rafQueue.delete(id);
    },
    getComputedStyle(el: unknown) {
      if (!(el instanceof FakeElement) || el.nodeType !== 1) {
        throw new TypeError('Not an Element');
      }
      return {
        zIndex: el.style.zIndex || 'auto',
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
        paddingBottom: el.style.paddingBottom || '',
      };
    },
  };

  g.window = winObj;
  g.document = doc;
  g.requestAnimationFrame = winObj.requestAnimationFrame;
  g.cancelAnimationFrame = winObj.cancelAnimationFrame;

  if (opts.omitHtmlElementGlobals) {
    delete g.HTMLElement;
    delete g.HTMLButtonElement;
  } else {
    g.HTMLElement = FakeElement;
    g.HTMLButtonElement = FakeElement;
  }

  return {
    doc,
    host,
    winObj,
    windowListeners,
    flushRafs() {
      const pending = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of pending) {
        cb();
      }
    },
    dispatchWindowKeyDown(init: Record<string, unknown>) {
      let defaultPrevented = Boolean(init.defaultPrevented);
      let propagationStopped = false;
      const evt = {
        key: '',
        code: '',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        target: doc.activeElement ?? doc.body,
        ...init,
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
          propagationStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (entry.type === 'keydown') {
          entry.fn(evt);
        }
      }
      return { defaultPrevented, propagationStopped };
    },
    restore() {
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
      if (origDocument === undefined) delete g.document;
      else g.document = origDocument;
      if (origHTMLElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = origHTMLElement;
      if (origHTMLButtonElement === undefined) delete g.HTMLButtonElement;
      else g.HTMLButtonElement = origHTMLButtonElement;
      if (origRAF === undefined) delete g.requestAnimationFrame;
      else g.requestAnimationFrame = origRAF;
      if (origCAF === undefined) delete g.cancelAnimationFrame;
      else g.cancelAnimationFrame = origCAF;
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function makeVaultPrompt(patch: Partial<VaultPromptView> = {}): VaultPromptView {
  return {
    vaultId: 'vault_r69_b7c',
    floor: 2,
    floorHostility: 12,
    plunderHostilityAfter: 20,
    alertRadius: 9,
    nearbyAlertableCount: 3,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 36,
    skimFallbackHeal: 14,
    ...patch,
  };
}

function makeSanctuaryPrompt(patch: Partial<SanctuaryPromptView> = {}): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanctuary_r69_b7c',
    floor: 2,
    floorHostility: 16,
    livingCount: 2,
    faintedCount: 1,
    partyCount: 3,
    kindleLivingHealPct: 50,
    kindleRevivePct: 50,
    kindleHostilityDelta: 12,
    kindleTotalHeal: 64,
    meditateHostilityRelief: 20,
    meditateActualHostilityDelta: -16,
    meditateLivingHealPct: 20,
    meditateTotalHeal: 24,
    meditateChargeGain: 1,
    ...patch,
  };
}

function makeEliteTrialPrompt(patch: Partial<EliteTrialModalView> = {}): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_r69_b7c',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    floorHostility: 14,
    enemyPreviewNames: ['碑印兽', '铁甲兽'],
    ...patch,
  };
}

function makeUnit(overrides: Partial<UnitView> = {}): UnitView {
  return {
    instanceId: 'u1',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'metal',
    side: 'ally',
    row: 'front',
    isActive: false,
    isBoss: false,
    hp: 42,
    maxHp: 56,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeBaseCampView(selectedStarterIds: readonly string[] = ['echo_eave']): BaseCampView {
  const slotNum = (id: string): 1 | 2 | 3 | null => {
    const idx = selectedStarterIds.indexOf(id);
    if (idx === 0) return 1;
    if (idx === 1) return 2;
    if (idx === 2) return 3;
    return null;
  };
  const starters: BaseCampView['starters'] = [
    {
      speciesId: 'echo_eave',
      name: '檐鸣兽',
      clan: 'echo',
      element: 'metal',
      rarity: 'common',
      roleLabel: '先手·连鸣',
      habitatLabel: '第 1 层起',
      minFloor: 1,
      maxHp: 78,
      atk: 14,
      def: 10,
      spd: 14,
      state: selectedStarterIds.includes('echo_eave') ? 'selected' : 'unlocked',
      selectedSlotNumber: slotNum('echo_eave'),
      unlockConditionLabel: '初始首发',
      unlockProgressLabel: null,
      unlockedJustNow: false,
      discovered: true,
    },
    {
      speciesId: 'corrode_moss',
      name: '苔蚀兽',
      clan: 'corrode',
      element: 'wood',
      rarity: 'common',
      roleLabel: '侵蚀·削甲',
      habitatLabel: '第 1 层起',
      minFloor: 1,
      maxHp: 84,
      atk: 13,
      def: 11,
      spd: 12,
      state: selectedStarterIds.includes('corrode_moss') ? 'selected' : 'unlocked',
      selectedSlotNumber: slotNum('corrode_moss'),
      unlockConditionLabel: '初始首发',
      unlockProgressLabel: null,
      unlockedJustNow: false,
      discovered: true,
    },
  ];
  return {
    codexBoundCount: 6,
    codexTotalSpecies: 48,
    globalBonusPct: 1.2,
    globalBonusSummary: '已结契 6/48，全员属性 +1.2%',
    runsAttempted: 1,
    runsCompleted: 0,
    bestFloor: 2,
    maxPartySize: 3,
    defaultStarterIds: ['echo_eave', 'corrode_moss'],
    selectedStarterIds,
    unlockedCount: starters.length,
    lockedCount: 0,
    starters,
    lastRun: null,
  };
}

function makePactRequest(overrides: Partial<PactReplaceRequest> = {}): PactReplaceRequest {
  const slots: PactReplaceSlotOption[] = [
    {
      slotIndex: 0,
      unit: makeUnit({ instanceId: 'u0', speciesId: 'echo_eave', name: '檐鸣兽', isActive: true, hp: 50 }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeUnit({ instanceId: 'u1', speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood', row: 'back', hp: 38 }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeUnit({ instanceId: 'u2', speciesId: 'ember_wisp', name: '烬火灵', clan: 'ember', element: 'fire', row: 'back', hp: 16 }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
  return {
    targetIndex: 0,
    targetSpeciesId: 'seal_stele',
    targetName: '碑印兽',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 68,
    recommendedSlotIndex: 2,
    slots,
    ...overrides,
  };
}

// =============================================================================
// 1. [AUD-8b0e P1-1] Codex detail scroll-cue 34px alignment & zero phantom scrollbar
// =============================================================================

describe('R69-B7C Fix 1 [AUD-8b0e P1-1]: Codex detail 34px cue alignment & anti-phantom-scrollbar padding', () => {
  it('preserves R69-B6B 34px cue / 44px active pad rules and adds higher-specificity 12px resting pad when no overflow below', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));

    const activePaneBlocks = extractAllStandaloneRuleBlocks(
      css,
      '.nc-codex-detail-wrap > .nc-codex-detail-pane',
    );
    expect(activePaneBlocks.length).toBeGreaterThanOrEqual(2);
    expect(activePaneBlocks[activePaneBlocks.length - 1]).toMatch(/padding-bottom:\s*44px/);

    const restingSelector =
      '.nc-codex-detail-wrap:not(.nc-codex-detail-wrap--has-more-below) > .nc-codex-detail-pane';
    const restingBlocks = extractAllStandaloneRuleBlocks(css, restingSelector);
    expect(restingBlocks.length, `Expected ${restingSelector} rule`).toBeGreaterThan(0);
    expect(restingBlocks[restingBlocks.length - 1]).toMatch(/padding-bottom:\s*12px/);

    // Cascade order: resting rule appears after active 44px rule
    const idxActive44 = css.lastIndexOf('.nc-codex-detail-wrap > .nc-codex-detail-pane');
    const idxResting12 = css.indexOf(restingSelector);
    expect(idxResting12).toBeGreaterThan(idxActive44);
  });

  it('uses defaultCueH=34 when cue is initially hidden so a skill card inside the 34px veil stays 查看更多技能 (720p & 1080p)', () => {
    for (const vp of [
      { label: '720p', w: 1280, h: 720 },
      { label: '1080p', w: 1920, h: 1080 },
    ]) {
      activeDom?.restore();
      activeDom = installFakeDom({ innerWidth: vp.w, innerHeight: vp.h });
      const codexSnap = createPreviewViewModelSource().getSnapshot().codex as CodexView;
      const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
        persistSkipState: false,
      });
      try {
        modal.open(codexSnap);
        const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
        const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue')!;
        const skillCards = detailPane.findAllByClass('nc-codex-skill-card');
        expect(skillCards.length).toBeGreaterThanOrEqual(3);

        // Cue is still hidden prior to first overflow sync (measuredCueH = 0 -> falls back to defaultCueH = 34)
        expect(scrollCue.hidden).toBe(true);
        detailPane.scrollHeight = 760;
        detailPane.clientHeight = 520;
        detailPane.scrollTop = 0;
        detailPane.rect = { top: 100, bottom: 620, left: 880, right: 1240, width: 360, height: 520 };
        scrollCue.rect = { top: 586, bottom: 620, left: 880, right: 1240, width: 360, height: 34 };

        // Last skill card bottom = 594 (26px above pane bottom: clears old 20/24px cue, but OVERLAPS 8px into real 34px veil!)
        const lastCard = skillCards[skillCards.length - 1]!;
        lastCard.rect = { top: 524, bottom: 594, left: 890, right: 1230, width: 340, height: 70 };
        detailPane.dispatch('scroll');
        activeDom.flushRafs();

        expect(scrollCue.hidden, `${vp.label}: cue must activate`).toBe(false);
        expect(
          scrollCue.textContent,
          `${vp.label}: card overlapping 34px veil while cue was hidden must NOT prematurely switch to 兽谱纪要`,
        ).toBe('↓ 下滑查看更多技能');

        // Once scrolled so last card bottom = 588 <= 620 - 34 + 2 = 588 -> switches cleanly to 兽谱纪要
        lastCard.rect = { top: 518, bottom: 588, left: 890, right: 1230, width: 340, height: 70 };
        detailPane.dispatch('scroll');
        activeDom.flushRafs();
        expect(scrollCue.hidden).toBe(false);
        expect(scrollCue.textContent).toBe('↓ 下滑查看兽谱纪要');
      } finally {
        modal.destroy();
      }
    }
  });

  it('prevents 44px active padding-bottom from causing phantom overflow or state oscillation (both with getBoundingClientRect and headless computedStyle fallback)', () => {
    // 1. With real child getBoundingClientRect: content fits within viewport + 12px resting pad,
    //    even while active 44px padding temporarily inflates scrollHeight from 512 to 544 (> clientHeight 520).
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720 });
    const codexSnap = createPreviewViewModelSource().getSnapshot().codex as CodexView;
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codexSnap);
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
      const detailWrap = activeDom.host.findByClass('nc-codex-detail-wrap')!;
      const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue')!;
      const lastVisibleChild = detailPane.children[detailPane.children.length - 1]!;

      // Step A: Initially overflowing (content bottom 660 > pane bottom 620) -> activates has-more-below
      detailPane.clientHeight = 520;
      detailPane.scrollHeight = 584;
      detailPane.scrollTop = 0;
      detailPane.rect = { top: 100, bottom: 620, left: 880, right: 1240, width: 360, height: 520 };
      lastVisibleChild.rect = { top: 610, bottom: 660, left: 890, right: 1230, width: 340, height: 50 };
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden).toBe(false);
      expect(detailWrap.hasClass('nc-codex-detail-wrap--has-more-below')).toBe(true);

      // Step B: Viewport grows so actual content fits (lastChild.bottom = 604, +12px resting pad = 616 <= 620),
      //         while the active 44px pad STILL leaves scrollHeight = 544 > clientHeight = 520!
      detailPane.scrollHeight = 544;
      detailPane.clientHeight = 520;
      detailPane.scrollTop = 0;
      lastVisibleChild.rect = { top: 554, bottom: 604, left: 890, right: 1230, width: 340, height: 50 };
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden, 'Must clear cue instead of trapping in 44px phantom overflow').toBe(true);
      expect(detailWrap.hasClass('nc-codex-detail-wrap--has-more-below')).toBe(false);

      // Step C: Repeating sync remains stable (0 oscillation)
      detailPane.scrollHeight = 512;
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden).toBe(true);
      expect(detailWrap.hasClass('nc-codex-detail-wrap--has-more-below')).toBe(false);
    } finally {
      modal.destroy();
    }

    // 2. Headless DOM stub WITHOUT getBoundingClientRect: deducts extra active bottom pad (44 - 12 = 32px)
    //    via getComputedStyle(detailPane).paddingBottom so active 44px pad never causes phantom overflow.
    activeDom.restore();
    activeDom = installFakeDom({ innerWidth: 1280, innerHeight: 720, omitBoundingRect: true });
    const modalHeadless = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modalHeadless.open(codexSnap);
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane')!;
      const detailWrap = activeDom.host.findByClass('nc-codex-detail-wrap')!;
      const scrollCue = activeDom.host.findByClass('nc-codex-scroll-cue')!;

      // First trigger real overflow
      detailPane.clientHeight = 520;
      detailPane.scrollHeight = 600;
      detailPane.scrollTop = 0;
      detailPane.style.paddingBottom = '12px';
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden).toBe(false);

      // Now simulate active 44px pad inflating a fitting 512px content pane to scrollHeight=544
      detailPane.style.paddingBottom = '44px';
      detailPane.scrollHeight = 544;
      detailPane.clientHeight = 520;
      detailPane.scrollTop = 0;
      detailPane.dispatch('scroll');
      activeDom.flushRafs();
      expect(scrollCue.hidden, 'Headless fallback must deduct 32px active pad delta').toBe(true);
      expect(detailWrap.hasClass('nc-codex-detail-wrap--has-more-below')).toBe(false);
    } finally {
      modalHeadless.destroy();
    }
  });

  it('[R98-3][P2] guards missing/throwing querySelectorAll and null/throwing getClientRects during Tab focus trapping without crashing', () => {
    const dom = installFakeDom({ innerWidth: 1280, innerHeight: 720 });
    activeDom = dom;
    const codexSnap = createPreviewViewModelSource().getSnapshot().codex as CodexView;
    const modal = mountCodexModal(dom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      modal.open(codexSnap);
      const dialog = dom.host.findByClass('nc-codex-modal')!;
      const origQsa = dialog.querySelectorAll.bind(dialog);

      // 1. Focusable buttons with getClientRects() returning null, throwing, and returning empty []
      const buttons = origQsa('button').filter((b) => !b.disabled && !b.hidden);
      expect(buttons.length).toBeGreaterThanOrEqual(3);
      const btnNullRects = buttons[0]!;
      const btnThrowRects = buttons[1]!;
      const btnZeroRects = buttons[2]!;
      btnNullRects.getClientRects = () => null;
      btnThrowRects.getClientRects = () => {
        throw new Error('Restricted DOM getClientRects()');
      };
      btnZeroRects.getClientRects = () => [];

      // Focus outside dialog -> Tab must NOT crash and must cycle to first non-hidden focusable (btnNullRects)
      dom.doc.activeElement = dom.doc.body;
      expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();
      expect(dom.doc.activeElement).toBe(btnNullRects);

      // Shift+Tab from first -> wraps cleanly without throwing
      expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true })).not.toThrow();
      expect(dom.doc.activeElement).not.toBe(btnZeroRects);

      // 2. Sabotage dialog.querySelectorAll to throw -> Tab safely falls back to dialog focus
      dialog.querySelectorAll = () => {
        throw new Error('Restricted DOM querySelectorAll()');
      };
      dom.doc.activeElement = dom.doc.body;
      const throwTabRes = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(throwTabRes.defaultPrevented).toBe(true);
      expect(dom.doc.activeElement).toBe(dialog);

      // 3. Delete dialog.querySelectorAll (minimal stub lacking method) -> Tab still falls back cleanly
      Object.defineProperty(dialog, 'querySelectorAll', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      dom.doc.activeElement = dom.doc.body;
      const missingTabRes = dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' });
      expect(missingTabRes.defaultPrevented).toBe(true);
      expect(dom.doc.activeElement).toBe(dialog);

      // 4. R2 [P2-2]: Throwing getClientRects property getter & throwing/undefined getBoundingClientRect in syncDetailScrollCue never crash
      dialog.querySelectorAll = origQsa;
      const throwGetterBtn = dom.doc.createElement('button');
      throwGetterBtn.className = 'nc-codex-throw-getter-btn';
      Object.defineProperty(throwGetterBtn, 'getClientRects', {
        configurable: true,
        get() {
          throw new Error('Restricted getClientRects getter');
        },
      });
      dialog.appendChild(throwGetterBtn);
      dom.doc.activeElement = dom.doc.body;
      expect(() => dom.dispatchWindowKeyDown({ key: 'Tab', code: 'Tab' })).not.toThrow();

      const detailPane = dom.host.findByClass('nc-codex-detail-pane')!;
      detailPane.scrollHeight = 620;
      detailPane.clientHeight = 520;
      detailPane.getBoundingClientRect = () => {
        throw new Error('Restricted getBoundingClientRect');
      };
      expect(() => {
        detailPane.dispatch('scroll');
        dom.flushRafs();
      }).not.toThrow();
      detailPane.getBoundingClientRect = () => undefined as unknown as FakeRect;
      expect(() => {
        detailPane.dispatch('scroll');
        dom.flushRafs();
      }).not.toThrow();
    } finally {
      modal.destroy();
    }
    expect(dom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 2. [AUD-8b0e P1-2] Shrine 3-card modal width across 640p / 720p / 1080p
// =============================================================================

describe('R69-B7C Fix 2 [AUD-8b0e P1-2]: Shrine modal width guarantees >= 244px single-line teaser clearance at 640p/720p/1080p', () => {
  it('widens non-compact 3-card .nc-shrine-modal across base/720p (1040px), 640p (1000px), and 1080p (1140px) without breaking compact or r22/r26 locks', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const selector = '.nc-shrine-modal:not(.nc-shrine-modal--compact)';

    // Base / 720p rule
    const baseBlocks = extractAllStandaloneRuleBlocks(css, selector);
    expect(baseBlocks.length, `Missing top-level ${selector} rule`).toBeGreaterThan(0);
    const baseDecl = baseBlocks[baseBlocks.length - 1]!;
    expect(baseDecl).toMatch(/width:\s*min\(\s*1040px\s*,\s*calc\(\s*100vw\s*-\s*32px\s*\)\s*\)/);
    expect(baseDecl).toMatch(/max-width:\s*min\(\s*1040px\s*,\s*calc\(\s*100vw\s*-\s*32px\s*\)\s*\)/);

    // 640p / <=1240px compact media block
    const block640 = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(block640.length).toBeGreaterThan(0);
    const compactBlocks = extractAllStandaloneRuleBlocks(block640, selector);
    expect(compactBlocks.length, `Missing 640p ${selector} rule`).toBeGreaterThan(0);
    const decl640 = compactBlocks[compactBlocks.length - 1]!;
    expect(decl640).toMatch(/width:\s*min\(\s*1000px\s*,\s*calc\(\s*100vw\s*-\s*24px\s*\)\s*\)/);
    expect(decl640).toMatch(/max-width:\s*min\(\s*1000px\s*,\s*calc\(\s*100vw\s*-\s*24px\s*\)\s*\)/);

    // 1080p widescreen media block
    const block1080 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1080.length).toBeGreaterThan(0);
    const wsBlocks = extractAllStandaloneRuleBlocks(block1080, selector);
    expect(wsBlocks.length, `Missing 1080p ${selector} rule`).toBeGreaterThan(0);
    const decl1080 = wsBlocks[wsBlocks.length - 1]!;
    expect(decl1080).toMatch(/width:\s*min\(\s*1140px\s*,\s*calc\(\s*100vw\s*-\s*64px\s*\)\s*\)/);
    expect(decl1080).toMatch(/max-width:\s*min\(\s*1140px\s*,\s*calc\(\s*100vw\s*-\s*64px\s*\)\s*\)/);

    // Exact 3-column single-line teaser net text width invariants (> 244px longest `seal` 2-piece teaser)
    const longestTeaserPx = 244;
    const net640 = (1000 - 28 - 2 - 18) / 3 - 22 - 2 - 39; // 254.33px
    const net720 = (1040 - 36 - 2 - 20) / 3 - 24 - 2 - 43; // 258.33px
    const net1080 = (1140 - 56 - 2 - 36) / 3 - 36 - 2 - 45; // 267.67px
    expect(net640).toBeGreaterThan(longestTeaserPx);
    expect(net720).toBeGreaterThan(longestTeaserPx);
    expect(net1080).toBeGreaterThan(longestTeaserPx);

    // Preserve shrineOfferModal single-line teaser nowrap lock
    const shrineSrc = readRepoFile('src/ui/shrineOfferModal.ts');
    expect(shrineSrc).toContain("whiteSpace = 'nowrap'");
  });
});

// =============================================================================
// 3. [AUD-8b0e P1-3] + [R96-1][P1] + [c5e4505f P1-5] Three Modals LCA, Leak Immunity & Vault Polish
// =============================================================================

describe('R69-B7C Fix 3: Vault / Sanctuary / EliteTrial LCA z-index, hidden attr, restricted-DOM 0-leak teardown & Vault tag/motion', () => {
  interface ModalHarnessCase {
    readonly name: string;
    readonly backdropClass: string;
    readonly firstOptionClass: string;
    readonly mount: (container: HTMLElement) => {
      readonly open: () => void;
      readonly close: () => void;
      readonly isOpen: () => boolean;
      readonly destroy: () => void;
      readonly choices: readonly string[];
    };
  }

  const MODAL_CASES: readonly ModalHarnessCase[] = [
    {
      name: 'vaultOfferModal',
      backdropClass: 'nc-vault-backdrop',
      firstOptionClass: 'nc-vault-option--plunder',
      mount(container) {
        const choices: VaultChoice[] = [];
        const ctrl = mountVaultOfferModal(container, { onChoose: (c) => choices.push(c) });
        return {
          open: () => ctrl.update(makeVaultPrompt()),
          close: () => ctrl.update(null),
          isOpen: () => ctrl.isOpen(),
          destroy: () => ctrl.destroy(),
          choices,
        };
      },
    },
    {
      name: 'sanctuaryModal',
      backdropClass: 'nc-sanctuary-backdrop',
      firstOptionClass: 'nc-sanctuary-card--kindle',
      mount(container) {
        const choices: SanctuaryChoice[] = [];
        const ctrl = mountSanctuaryModal(container, { onChoose: (c) => choices.push(c) });
        return {
          open: () => ctrl.update(makeSanctuaryPrompt()),
          close: () => ctrl.update(null),
          isOpen: () => ctrl.isOpen(),
          destroy: () => ctrl.destroy(),
          choices,
        };
      },
    },
    {
      name: 'eliteTrialModal',
      backdropClass: 'nc-elite-trial-backdrop',
      firstOptionClass: 'nc-elite-trial-option--accept',
      mount(container) {
        const choices: EliteTrialChoice[] = [];
        const ctrl = mountEliteTrialModal(container, { onChoose: (c) => choices.push(c) });
        return {
          open: () => ctrl.update(makeEliteTrialPrompt()),
          close: () => ctrl.update(null),
          isOpen: () => ctrl.isOpen(),
          destroy: () => ctrl.destroy(),
          choices,
        };
      },
    },
  ];

  it.each(MODAL_CASES)(
    '$name compares external dialogs relative to LCA (unlocks shared z-index: 1 host shell) and treats getAttribute("hidden") != null as hidden',
    (mc) => {
      activeDom = installFakeDom();
      // Build `<div id="app" style="z-index: 1">` shared host shell containing BOTH container and sibling portal
      const appShell = activeDom.doc.createElement('div');
      appShell.id = 'app';
      appShell.style.zIndex = '1';
      activeDom.doc.body.appendChild(appShell);

      const modalContainer = activeDom.doc.createElement('div');
      appShell.appendChild(modalContainer);

      const lowerPortalBackdrop = activeDom.doc.createElement('div');
      lowerPortalBackdrop.style.zIndex = '10';
      const lowerPortalDialog = activeDom.doc.createElement('section');
      lowerPortalDialog.setAttribute('role', 'dialog');
      const lowerPortalBtn = activeDom.doc.createElement('button');
      lowerPortalDialog.appendChild(lowerPortalBtn);
      lowerPortalBackdrop.appendChild(lowerPortalDialog);
      appShell.appendChild(lowerPortalBackdrop);

      const h = mc.mount(modalContainer as unknown as HTMLElement);
      const modalBackdrop = modalContainer.findByClass(mc.backdropClass)!;
      modalBackdrop.style.zIndex = '56';

      try {
        // 1. Focus is on lower-z (10 < 56) sibling portal inside shared z-index: 1 appShell:
        //    LCA is appShell -> selfLcaZ=56 > activeLcaZ=10 -> modal MUST NOT deadlock!
        lowerPortalBtn.focus();
        h.open();
        const firstOpt = modalContainer.findByClass(mc.firstOptionClass)!;
        expect(activeDom.doc.activeElement, `${mc.name} must claim focus above lower-z sibling inside z=1 shell`).toBe(firstOpt);

        // Even if focus moves back to lowerPortalBtn while open, shortcut [1] MUST still work (56 > 10)
        lowerPortalBtn.focus();
        const resLower = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
        expect(resLower.defaultPrevented, `${mc.name} must NOT deadlock hotkey under z=1 shell`).toBe(true);
        expect(h.choices).toHaveLength(1);

        // 2. Raise sibling portal to z=80 (> 56) -> MUST yield focus & hotkeys cleanly
        h.close();
        lowerPortalBackdrop.style.zIndex = '80';
        lowerPortalBtn.focus();
        h.open();
        expect(activeDom.doc.activeElement).toBe(lowerPortalBtn);
        expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(false);
        expect(h.choices).toHaveLength(1);

        // 3. Hide higher-z portal via raw `hidden` attribute ONLY (without `.hidden = true` and without `closest()`):
        //    `isElementVisible` MUST detect `getAttribute('hidden') != null` and unblock modal!
        h.close();
        lowerPortalBackdrop.setAttribute('hidden', '');
        lowerPortalBackdrop.hidden = false;
        lowerPortalDialog.closest = undefined;
        lowerPortalBtn.focus();
        h.open();
        expect(activeDom.doc.activeElement).toBe(modalContainer.findByClass(mc.firstOptionClass));
        expect(activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' }).defaultPrevented).toBe(true);
        expect(h.choices).toHaveLength(2);
      } finally {
        h.destroy();
      }
      expect(activeDom.windowListeners).toHaveLength(0);
    },
  );

  it.each(MODAL_CASES)(
    '$name guarantees 0 leaked window listeners and complete teardown when restricted/Proxy DOM throws inside style/closest/querySelectorAll/getAttribute/focus/remove ([R96-1] + [R99-1])',
    (mc) => {
      activeDom = installFakeDom();
      const hostileContainer = activeDom.doc.createElement('div');
      activeDom.host.appendChild(hostileContainer);

      let styleGetterHits = 0;
      const hostileOpener = activeDom.doc.createElement('button');
      hostileOpener.focus = () => {
        throw new Error('Restricted DOM focus()');
      };
      hostileOpener.closest = () => {
        throw new Error('Restricted DOM closest()');
      };
      hostileOpener.getAttribute = () => {
        throw new Error('Restricted DOM getAttribute()');
      };
      Object.defineProperty(hostileOpener, 'style', {
        get() {
          styleGetterHits += 1;
          throw new Error('Restricted DOM opener style');
        },
        configurable: true,
      });
      activeDom.doc.activeElement = hostileOpener;

      // Also mount a sibling dialog whose `.style` getter throws to cover [R99-1] in isElementVisible & getEffectiveZIndex
      const hostileSiblingBackdrop = activeDom.doc.createElement('div');
      const hostileSiblingDialog = activeDom.doc.createElement('section');
      hostileSiblingDialog.setAttribute('role', 'dialog');
      Object.defineProperty(hostileSiblingDialog, 'style', {
        get() {
          styleGetterHits += 1;
          throw new Error('Restricted DOM sibling style');
        },
        configurable: true,
      });
      hostileSiblingBackdrop.appendChild(hostileSiblingDialog);
      hostileContainer.appendChild(hostileSiblingBackdrop);

      const h = mc.mount(hostileContainer as unknown as HTMLElement);
      expect(activeDom.windowListeners).toHaveLength(1);

      // Phase A: container.querySelectorAll works so isElementVisible & getEffectiveZIndex hit hostileSiblingDialog.style getter!
      expect(() => h.open()).not.toThrow();
      expect(h.isOpen()).toBe(true);
      const dom = activeDom!;
      dom.doc.activeElement = hostileOpener;
      expect(() => dom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).not.toThrow();
      // Move focus back into modal so close() exercises restoreFocus(true) -> isElementVisible(hostileOpener) & focus(hostileOpener)
      hostileContainer.findByClass(mc.firstOptionClass)?.focus();
      expect(() => h.close()).not.toThrow();
      expect(h.isOpen()).toBe(false);
      expect(styleGetterHits, `${mc.name} test must actually exercise throwing .style getter`).toBeGreaterThan(0);

      // Phase B: Sabotage container.querySelectorAll & backdrop.remove -> MUST STILL close & destroy cleanly with 0 leaks
      hostileContainer.querySelectorAll = () => {
        throw new Error('Restricted DOM querySelectorAll()');
      };

      expect(() => h.open()).not.toThrow();
      expect(h.isOpen()).toBe(true);

      // Keydown while activeElement throws in closest() & style must not throw
      dom.doc.activeElement = hostileOpener;
      expect(() => dom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' })).not.toThrow();

      // Closing while restricted DOM throws must still close cleanly
      expect(() => h.close()).not.toThrow();
      expect(h.isOpen()).toBe(false);

      // Re-open, then sabotage backdrop.remove and destroy() -> MUST STILL detach window keydown listener & set destroyed
      expect(() => h.open()).not.toThrow();
      expect(h.isOpen()).toBe(true);
      const modalBackdrop = hostileContainer.findByClass(mc.backdropClass)!;
      let removeAttempted = false;
      modalBackdrop.remove = () => {
        removeAttempted = true;
        throw new Error('Restricted DOM remove()');
      };

      expect(() => h.destroy()).not.toThrow();
      expect(h.isOpen()).toBe(false);
      expect(removeAttempted).toBe(true);
      expect(activeDom.windowListeners, `${mc.name} leaked window keydown listener on hostile destroy()`).toHaveLength(0);

      // Post-destroy open() must be a no-op
      h.open();
      expect(h.isOpen()).toBe(false);
    },
  );

  it('vaultOfferModal [c5e4505f P1-5] renders truthful plunder tag across all 6 (hasHighTier, hasCommon, nearby) branches, guards missing blur/remove, and adds reduced-motion CSS', () => {
    activeDom = installFakeDom({ omitBlurAndRemove: true });
    const chosen: VaultChoice[] = [];
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });

    try {
      const tagCases: ReadonlyArray<{
        readonly hasHigh: boolean;
        readonly hasCommon: boolean;
        readonly nearby: number;
        readonly expectedTag: string;
      }> = [
        { hasHigh: true, hasCommon: true, nearby: 2, expectedTag: '高险稀珍' },
        { hasHigh: true, hasCommon: true, nearby: 0, expectedTag: '静谧夺珍' },
        { hasHigh: false, hasCommon: true, nearby: 2, expectedTag: '高险取器' },
        { hasHigh: false, hasCommon: true, nearby: 0, expectedTag: '静谧取器' },
        { hasHigh: false, hasCommon: false, nearby: 2, expectedTag: '高险回元' },
        { hasHigh: false, hasCommon: false, nearby: 0, expectedTag: '静谧回元' },
      ];

      for (const tc of tagCases) {
        modal.update(
          makeVaultPrompt({
            hasUnownedHighTierRelic: tc.hasHigh,
            hasUnownedUncommonRelic: tc.hasHigh,
            hasUnownedCommonRelic: tc.hasCommon,
            nearbyAlertableCount: tc.nearby,
          }),
        );
        const plunderCard = activeDom.host.findByClass('nc-vault-option--plunder')!;
        const tagEl = plunderCard.findByClass('nc-vault-option-tag')!;
        expect(tagEl.textContent).toBe(tc.expectedTag);
        if (!tc.hasHigh) {
          expect(tagEl.textContent).not.toContain('稀珍');
          expect(tagEl.textContent).not.toContain('夺珍');
        }
      }

      // Clicking option & leave buttons on minimal stubs WITHOUT `.blur()` must NOT throw
      const dom = activeDom!;
      expect(() => dom.host.findByClass('nc-vault-option--plunder')!.click()).not.toThrow();
      expect(() => dom.host.findByClass('nc-vault-leave-btn')!.click()).not.toThrow();
      expect(chosen).toEqual(['plunder', 'leave']);

      // Card [2] upside exposes plain-Chinese hover tooltip while keeping r57-locked visible text intact
      modal.update(makeVaultPrompt({ hasUnownedCommonRelic: true, hasUnownedHighTierRelic: true }));
      const skimUpside = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-upside')!;
      expect(skimUpside.title).toContain('若均已持有');
    } finally {
      // Destroying on minimal stub WITHOUT `.remove()` must NOT throw
      expect(() => modal.destroy()).not.toThrow();
    }
    expect(activeDom.windowListeners).toHaveLength(0);

    // Reduced-motion CSS covers BOTH .nc-vault-card and .nc-vault-option transition suppression
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect(css).toMatch(/\[data-nc-motion="reduced"\]\s+\.nc-vault-card[\s\S]*?transition/);
    expect(css).toMatch(/\.nc-motion--reduced\s+\.nc-vault-card[\s\S]*?transition/);
    expect(css).toMatch(
      /@media\s*\(\s*prefers-reduced-motion:\s*reduce\s*\)[\s\S]*?\.nc-vault-backdrop\s+\.nc-vault-card[\s\S]*?transition/,
    );
  });
});

// =============================================================================
// 4. [AUD-8b0e P2-1/2] baseCampOverlay & pactReplaceModal minimal stub DOM guards + CTA hover CSS
// =============================================================================

describe('R69-B7C Fix 4 [AUD-8b0e P2-1/2]: baseCampOverlay & pactReplaceModal minimal stub DOM safety & CTA hover CSS', () => {
  it('baseCampOverlay treats undefined activeElement.isConnected as connected (no spurious focus loss/re-focus), while restoring when isConnected === false', () => {
    const dom = installFakeDom({ omitIsConnected: true });
    activeDom = dom;
    const baseCamp = makeBaseCampView(['echo_eave']);
    const overlay = mountBaseCampOverlay(dom.host as unknown as HTMLElement, {
      onToggleStarter: vi.fn(),
      onSelectDifficulty: vi.fn(),
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });
    try {
      overlay.update(baseCamp, { isPreview: false, reducedMotion: true });
      const shell = dom.host.findByClass('nc-basecamp-shell')!;
      const starterBtn = dom.host.findByClass('nc-starter-card')!;
      expect(starterBtn.isConnected).toBeUndefined();

      starterBtn.focus();
      const focusBefore = starterBtn.focusCount;
      shell.querySelectorAllCount = 0;

      // Update with identical state while starterBtn has `isConnected === undefined` and stays inside shell
      overlay.update(makeBaseCampView(['echo_eave']), { isPreview: false, reducedMotion: true });
      expect(shell.querySelectorAllCount, 'Must NOT misclassify undefined isConnected as lost focus').toBe(0);
      expect(starterBtn.focusCount).toBe(focusBefore);

      // Explicit `isConnected === false` MUST trigger focus recovery
      starterBtn.isConnected = false;
      overlay.update(makeBaseCampView(['echo_eave']), { isPreview: false, reducedMotion: true });
      expect(shell.querySelectorAllCount).toBeGreaterThan(0);
    } finally {
      overlay.destroy();
    }
  });

  it('pactReplaceModal works cleanly with undefined HTMLElement/HTMLButtonElement, missing classList, and undefined isConnected, plus hover/focus-visible CTA CSS with WCAG AA >= 4.5:1', () => {
    activeDom = installFakeDom({
      omitHtmlElementGlobals: true,
      omitClassList: true,
      omitIsConnected: true,
      omitBlurAndRemove: true,
    });
    expect(typeof globalThis.HTMLElement).toBe('undefined');
    expect(typeof (globalThis as Record<string, unknown>).HTMLButtonElement).toBe('undefined');

    const opener = activeDom.doc.createElement('button');
    expect(opener.isConnected).toBeUndefined();
    expect(opener.classList).toBeUndefined();
    opener.focus();
    const openerFocusBefore = opener.focusCount;

    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
    });

    try {
      // Open without HTMLElement / classList -> applies classes cleanly via className fallback
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      const slots = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(slots).toHaveLength(3);
      expect(slots[0]!.hasClass('nc-pact-replace-slot--disabled')).toBe(true);
      expect(slots[2]!.hasClass('nc-pact-replace-slot--recommended')).toBe(true);

      const guidanceEl = activeDom.host.findByClass('nc-pact-replace-guidance')!;
      expect(guidanceEl.hasClass('nc-pact-replace-guidance--new-species')).toBe(true);

      // Clicking nested CTA child inside slot 1 resolves slot button without HTMLElement/HTMLButtonElement
      const cta1 = slots[1]!.findByClass('nc-pact-replace-slot-cta')!;
      expect(() => cta1.click()).not.toThrow();
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenLastCalledWith(0, 1);

      // Closing restored focus to opener even though opener.isConnected === undefined
      expect(opener.focusCount).toBe(openerFocusBefore + 1);
      expect(guidanceEl.hasClass('nc-pact-replace-guidance--new-species')).toBe(false);

      // Re-open with codex-only recommendation + keyboard Enter works without HTMLElement
      expect(() =>
        modal.open(makePactRequest({ recommendedSlotIndex: -1 })),
      ).not.toThrow();
      const codexBtn = activeDom.host.findByClass('nc-pact-replace-codex-btn')!;
      expect(codexBtn.hasClass('nc-pact-replace-codex-btn--recommended')).toBe(true);

      // Explicit `isConnected === false` on opener skips focus restoration on close
      opener.isConnected = false;
      const openerFocusBeforeCancel = opener.focusCount;
      const dom = activeDom!;
      expect(() => dom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' })).not.toThrow();
      expect(onCancel).toHaveBeenCalledTimes(1);
      expect(opener.focusCount).toBe(openerFocusBeforeCancel);
    } finally {
      expect(() => modal.destroy()).not.toThrow();
    }
    expect(activeDom.windowListeners).toHaveLength(0);

    // CSS interactive states on .nc-pact-replace-slot-cta + WCAG AA >= 4.5:1 contrast
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    expect(css).toMatch(/\.nc-pact-replace-slot:hover(?::not\(:disabled\))?\s+\.nc-pact-replace-slot-cta/);
    expect(css).toMatch(/\.nc-pact-replace-slot:focus-visible(?::not\(:disabled\))?\s+\.nc-pact-replace-slot-cta/);
    const amberBright = resolveCssHexVar(css, '--nc-amber-bright');
    const inkMid = resolveCssHexVar(css, '--nc-ink-mid');
    expect(contrastRatio(amberBright, inkMid)).toBeGreaterThanOrEqual(4.5);
  });
});

// =============================================================================
// 5. [QA-Visual-Settlement-BlankFirstChip] Settlement card flip never flashes opacity: 0
// =============================================================================

describe('R69-B7C Fix 5 [QA-Visual-Settlement-BlankFirstChip]: @keyframes nc-settlement-card-flip minimum opacity >= 0.85 & strictly compositor-only', () => {
  it('replaces 0% opacity: 0 flash with 0.85 -> 1 -> 1 compositor-only ink-seal reveal', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const kfBody = extractKeyframesBlock(css, 'nc-settlement-card-flip');
    expect(kfBody.length, 'Missing @keyframes nc-settlement-card-flip').toBeGreaterThan(0);

    // Every opacity declaration in nc-settlement-card-flip MUST be >= 0.85 (zero invisible first frame!)
    const opacityMatches = Array.from(kfBody.matchAll(/opacity:\s*([0-9.]+)/g));
    expect(opacityMatches.length).toBeGreaterThanOrEqual(3);
    for (const m of opacityMatches) {
      expect(Number.parseFloat(m[1]!), `Found sub-0.85 opacity "${m[0]}" in nc-settlement-card-flip`).toBeGreaterThanOrEqual(0.85);
    }

    // Exact 0% / 55% / 100% keyframe stops
    expect(kfBody).toMatch(/0%\s*\{[^}]*opacity:\s*0\.85[^}]*transform:\s*translateY\(\s*4px\s*\)\s+scale\(\s*0\.96\s*\)/s);
    expect(kfBody).toMatch(/55%\s*\{[^}]*opacity:\s*1\b[^}]*transform:\s*translateY\(\s*-2px\s*\)\s+scale\(\s*1\.02\s*\)/s);
    expect(kfBody).toMatch(/100%\s*\{[^}]*opacity:\s*1\b[^}]*transform:\s*translateY\(\s*0(?:px)?\s*\)\s+scale\(\s*1\s*\)/s);

    // Strictly compositor-only (matches R44 invariant)
    expect(kfBody).not.toMatch(/box-shadow|border-color|rotateY|perspective|filter|background/i);
  });
});

// =============================================================================
// 6. [AUD-23c8 P2-1] Battle Relic Toast Clearance Against Boss HUD (1280x720 & 1024x640)
// =============================================================================

describe('R69-B7C Fix 6 [AUD-23c8 P2-1]: Battle relic toast clears Boss HUD at 1280x720 & 1024x640 while preserving R63 baseline rules', () => {
  it('overrides battle relic toast width with higher-specificity child rules (316px/964px at 720p, 192px/844px at 640p) for 0px Boss HUD overlap', () => {
    const css = stripCssComments(readRepoFile('src/ui/styles.css'));
    const overrideSelector =
      '.nc-relic-toast-layer--battle:not(.nc-relic-toast-layer--victory) > .nc-relic-toast';

    // 1. Base / 1280x720 high-specificity rule: min(316px, calc(100vw - 964px)) -> x=[948, 1264], 8px clear of 940px Boss HUD
    const baseBlocks = extractAllStandaloneRuleBlocks(css, overrideSelector);
    expect(baseBlocks.length, `Missing top-level ${overrideSelector} rule`).toBeGreaterThan(0);
    const baseDecl = baseBlocks[baseBlocks.length - 1]!;
    expect(baseDecl).toMatch(/width:\s*min\(\s*316px\s*,\s*calc\(\s*100vw\s*-\s*964px\s*\)\s*\)/);

    const width720 = Math.min(316, 1280 - 964);
    const left720 = 1280 - 16 - width720;
    expect(width720).toBe(316);
    expect(left720).toBe(948);
    expect(left720 - 940).toBeGreaterThanOrEqual(8);

    // 2. Compact 1024x640 high-specificity rule: min(192px, calc(100vw - 844px)) -> x=[832, 1012], 12px clear of 820px Boss HUD status badge
    const compactBlock = extractMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compactBlock.length).toBeGreaterThan(0);
    const compactOverrideBlocks = extractAllStandaloneRuleBlocks(compactBlock, overrideSelector);
    expect(compactOverrideBlocks.length, `Missing 640p ${overrideSelector} rule`).toBeGreaterThan(0);
    const compactDecl = compactOverrideBlocks[compactOverrideBlocks.length - 1]!;
    expect(compactDecl).toMatch(/width:\s*min\(\s*192px\s*,\s*calc\(\s*100vw\s*-\s*844px\s*\)\s*\)/);

    const width640 = Math.min(192, 1024 - 844);
    const left640 = 1024 - 12 - width640;
    expect(width640).toBe(180);
    expect(left640).toBe(832);
    expect(left640 - 820).toBeGreaterThanOrEqual(8);

    // R2 [P2-1]: Compact battle relic toast name resets white-space: normal so overflow-wrap: anywhere actually wraps long names
    const toastNameBlocks = extractAllStandaloneRuleBlocks(
      compactBlock,
      '.nc-relic-toast-layer--battle:not(.nc-relic-toast-layer--victory) > .nc-relic-toast .nc-relic-toast-name',
    );
    expect(toastNameBlocks.length).toBeGreaterThan(0);
    expect(toastNameBlocks[toastNameBlocks.length - 1]!).toMatch(/white-space:\s*normal/);
    expect(toastNameBlocks[toastNameBlocks.length - 1]!).toMatch(/overflow-wrap:\s*anywhere/);

    // 3. Preserve R63 baseline rules for existing test compatibility
    const r63BaseBlocks = extractAllStandaloneRuleBlocks(css, '.nc-relic-toast-layer--battle .nc-relic-toast');
    expect(r63BaseBlocks.length).toBeGreaterThanOrEqual(1);
    expect(r63BaseBlocks[0]!).toMatch(/width:\s*min\(\s*328px\s*,\s*calc\(\s*100vw\s*-\s*944px\s*\)\s*\)/);
    expect(compactBlock).toMatch(
      /\.nc-relic-toast-layer--battle\s+\.nc-relic-toast\s*\{[^}]*width:\s*min\(\s*272px\s*,\s*calc\(\s*100vw\s*-\s*744px\s*\)\s*\)/,
    );
  });
});

// =============================================================================
// 7. Hard Redlines Across All Owned Files
// =============================================================================

describe('R69-B7C Hard Redlines', () => {
  it('enforces zero forbidden terms, explicit any, suppression directives, unseeded RNG, or serialization across all owned files', () => {
    const ownedTsFiles = [
      'src/ui/codexModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/eliteTrialModal.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/pactReplaceModal.ts',
      'tests/r69-b7c-modals-codex-and-flip-fixes.test.ts',
    ] as const;

    const tsIgnoreDirective = '@' + 'ts-ignore';
    const eslintDisableDirective = 'eslint-' + 'disable';
    const unseededRng = 'Math.' + 'random';
    const jsonStringify = 'JSON.' + 'stringify';

    for (const rel of ownedTsFiles) {
      const src = readRepoFile(rel);
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(src, `ts suppression directive in ${rel}`).not.toContain(tsIgnoreDirective);
      expect(src, `lint suppression directive in ${rel}`).not.toContain(eslintDisableDirective);
      if (rel.startsWith('src/ui/')) {
        expect(src, `unseeded RNG in ${rel}`).not.toContain(unseededRng);
        if (rel !== 'src/ui/codexModal.ts') {
          expect(src, `serialization in ${rel}`).not.toContain(jsonStringify);
        }
        expect(src, `pure #000/#FFF in ${rel}`).not.toMatch(/#(?:000|fff|000000|ffffff)\b/i);
      }
    }

    const css = readRepoFile('src/ui/styles.css');
    expect(findForbiddenTerm(css), 'Forbidden term in src/ui/styles.css').toBeNull();
  });
});
