import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter.js';
import { mountHud } from '../src/ui/hud.js';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay.js';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal.js';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal.js';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal.js';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal.js';
import { mountCodexModal } from '../src/ui/codexModal.js';
import type {
  AltarOfferView,
  CodexView,
  RelicView,
  SanctuaryPromptView,
  SettlementView,
  UiViewModel,
  VaultPromptView,
} from '../src/ui/viewModel.js';

/**
 * R69-B7Z — Close R113 Deep Quality Audit (2 P1 + 5 P2) + @mon-core R114 Strict Audit
 * ([R114-1..3][P2]) + @mon-core [R114-Play-1][P1] / [R114-Play-4][P2] + V7-R113 07-battle polish:
 *
 * 1. [R113 P1-1] Defeat/victory settlement mount zero-FSL & zero hidden minimap redraw:
 *    - settlementOverlay.ts: hoist pre-write hasHigherOpenDialog(false) before any DOM mutation +
 *      two-pass isElementVisible with per-call styleCache (0 getComputedStyle when siblings are hidden,
 *      0 post-write getComputedStyle when a sibling is open).
 *    - hud.ts: keep minimapPanel.hidden=true & skip invisible minimap scan/render on gameover/victory/
 *      settlement!=null while still clearing .nc-hud--battle & .nc-relic-toast-layer--battle.
 * 2. [R113 P1-2] + @mon-core [R114-1][P2] hud.ts downside-ledger shared rAF & hidden-ancestor guards:
 *    - Preserve pending downside-ledger rAF across sibling synergy/relic overflow syncs & cancels.
 *    - Guard hidden ancestor in measure/schedule/resize and re-measure when unhidden.
 *    - Cancel pending coalesced rAF on resize when downside ledger is open and clear flag in applyMinimapResize.
 * 3. @mon-core [R114-2][P2] & [R114-3][P2] pactReplaceModal.ts strict boundary guard:
 *    - Reject external plain-object stub buttons without parent/boundary ownership.
 *    - Guard throwing `root.contains` getter inside try/catch in `isNodeInside`.
 * 4. [R113 P2-1] altarOfferModal.ts nowrap blessing numeric clauses & zero hanging ' · ' in 3-beast strip.
 * 5. [R113 P2-2] vaultOfferModal.ts visually hide trailing '：' on block heading via .nc-sr-only while
 *    preserving exact accessible textContent ('▲ 增益：').
 * 6. [R113 P2-3] hud.ts battle party status +N overflow chip CVD warning tone (.nc-status-badge--overflow / --overflow-warn).
 * 7. [R113 P2-4/P2-5] + [R114-Play-1][P1] + [R114-Play-4][P2] + V7-R113 styles.css:
 *    - 720p left-offset downside-ledger hover bridge + >=1680x681..780 centered clamp.
 *    - 720p Codex detail-wrap widened to 376px & compact upper spacing clearing the 34px scroll cue.
 *    - Explore whisper 3-line left-of-toast budget during .nc-hud--relic-toast-open.
 *    - Battle cross-element .nc-skill-el-tag & [P] action-bar spacing.
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  public onMutate: (() => void) | null = null;

  public constructor(initial = '') {
    this.setFromString(initial);
  }

  public setFromString(value: string): void {
    this.tokens.clear();
    for (const part of value.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }

  public add(...items: string[]): void {
    for (const item of items) {
      if (item.length > 0) this.tokens.add(item);
    }
    this.onMutate?.();
  }

  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item);
    }
    this.onMutate?.();
  }

  public toggle(item: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(item)) {
        this.tokens.delete(item);
        this.onMutate?.();
        return false;
      }
      this.tokens.add(item);
      this.onMutate?.();
      return true;
    }
    if (force) this.tokens.add(item);
    else this.tokens.delete(item);
    this.onMutate?.();
    return force;
  }

  public contains(item: string): boolean {
    return this.tokens.has(item);
  }

  public toString(): string {
    return Array.from(this.tokens).join(' ');
  }
}

class FakeStyle {
  public display = '';
  public visibility = '';
  public zIndex = '';
  public width = '';
  public height = '';
  public padding = '';
  public margin = '';
  public border = '';
  public borderRadius = '';
  public background = '';
  public fontSize = '';
  public lineHeight = '';
  public color = '';
  public fontWeight = '';
  public gap = '';
  public flexWrap = '';
  public alignItems = '';
  public setProperty(_k: string, _v: string): void {}
  public removeProperty(_k: string): void {}
}

class FakeElement {
  public readonly tagName: string;
  public readonly nodeType = 1;
  public readonly classList = new FakeClassList();
  public readonly style = new FakeStyle();
  public readonly dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Listener[]>();
  public parentNode: FakeElement | null = null;
  public isConnected = true;
  public title = '';
  public disabled = false;
  public type = '';
  public value = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  public scrollLeft = 0;
  public clientHeight = 0;
  public scrollHeight = 0;
  public scrollTop = 0;
  public onScrollHeightRead: (() => void) | null = null;
  public onMutation: (() => void) | null = null;
  private _hidden = false;
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  public constructor(tag: string, ownerDoc: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDoc = ownerDoc;
    this.classList.onMutate = () => this.recordMutation();
  }

  private recordMutation(): void {
    this.onMutation?.();
    this.ownerDoc.mutationCount += 1;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get hidden(): boolean {
    return this._hidden;
  }

  public set hidden(val: boolean) {
    this._hidden = Boolean(val);
    this.recordMutation();
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(val: string) {
    this.classList.setFromString(val);
    this.recordMutation();
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this.recordMutation();
  }

  public get lastElementChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[this.children.length - 1]! : null;
  }

  public get firstChild(): FakeElement | null {
    return this.children.length > 0 ? this.children[0]! : null;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) {
      child.parentNode.removeChild(child);
    }
    child.parentNode = this;
    this.children.push(child);
    this.recordMutation();
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      this.recordMutation();
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
    this.recordMutation();
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith('data-')) {
      const camel = name
        .slice(5)
        .replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
    this.recordMutation();
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
    this.recordMutation();
  }

  public addEventListener(type: string, fn: Listener): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: Listener): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public dispatchEvent(event: { readonly type: string; [key: string]: unknown }): void {
    const arr = this.listeners.get(event.type) ?? [];
    for (const fn of [...arr]) fn(event);
  }

  public focus(): void {
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = null;
    }
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    let cur = (other as FakeElement | null)?.parentNode ?? null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public matchesSelector(sel: string): boolean {
    const s = sel.trim();
    if (s === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (s.startsWith('.')) return this.classList.contains(s.slice(1));
    if (s.startsWith('button[')) {
      if (this.tagName !== 'BUTTON') return false;
      const m = /^button\[([^\]]+)\]$/.exec(s);
      if (!m) return false;
      const attr = m[1]!;
      if (this.attributes.has(attr)) return true;
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        return this.dataset[camel] !== undefined;
      }
      return false;
    }
    return this.tagName === s.toUpperCase();
  }

  public closest(sel: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matchesSelector(sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeElement[] {
    const parts = sel.split(',').map((p) => p.trim());
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matchesSelector(p))) {
          out.push(child);
        }
        walk(child);
      }
    };
    walk(this);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) walk(c);
    };
    walk(this);
    return out;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
      toJSON: () => ({}),
    } as DOMRect;
  }

  public getContext(_type: string): Record<string, unknown> {
    this.ownerDoc.canvasContextCount += 1;
    return {
      clearRect: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      fill: () => {},
      stroke: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      rotate: () => {},
      scale: () => {},
      setTransform: () => {},
      setLineDash: () => {},
      createLinearGradient: () => ({ addColorStop: () => {} }),
      createRadialGradient: () => ({ addColorStop: () => {} }),
      fillText: () => {},
      strokeText: () => {},
      measureText: (t: string) => ({ width: t.length * 7 }),
      drawImage: () => {},
      clip: () => {},
      rect: () => {},
    };
  }
}

class FakeDocument {
  public readonly body: FakeElement;
  public readonly documentElement: FakeElement;
  public readonly listeners = new Map<string, Listener[]>();
  public activeElement: FakeElement | null = null;
  public mutationCount = 0;
  public canvasContextCount = 0;

  public constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
  }

  public addEventListener(type: string, fn: Listener): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: Listener): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  public querySelectorAll(sel: string): FakeElement[] {
    return this.body.querySelectorAll(sel);
  }
}

interface FakeEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly winListeners: Map<string, Listener[]>;
  readonly rafQueue: Array<{ readonly id: number; readonly cb: FrameRequestCallback; cancelled: boolean }>;
  readonly flushRafs: () => number;
  readonly computedStyleCalls: Array<{ readonly el: unknown; readonly mutationsAtCall: number }>;
  readonly computedStyleOverrides: Map<unknown, Partial<CSSStyleDeclaration>>;
  readonly cleanup: () => void;
}

function installFakeDom(options?: { innerWidth?: number; innerHeight?: number }): FakeEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const rafQueue: Array<{ readonly id: number; readonly cb: FrameRequestCallback; cancelled: boolean }> = [];
  let nextRafId = 1;
  const computedStyleCalls: Array<{ readonly el: unknown; readonly mutationsAtCall: number }> = [];
  const computedStyleOverrides = new Map<unknown, Partial<CSSStyleDeclaration>>();

  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;

  const fakeWindow = {
    innerWidth: options?.innerWidth ?? 1280,
    innerHeight: options?.innerHeight ?? 720,
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(event: { readonly type: string; [key: string]: unknown }) {
      const list = winListeners.get(event.type) ?? [];
      for (const fn of [...list]) fn(event);
    },
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.push({ id, cb, cancelled: false });
      return id;
    },
    cancelAnimationFrame(id: number): void {
      for (const item of rafQueue) {
        if (item.id === id) item.cancelled = true;
      }
    },
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      computedStyleCalls.push({ el, mutationsAtCall: doc.mutationCount });
      const override = computedStyleOverrides.get(el);
      const fakeEl = el as FakeElement | null;
      return {
        display: override?.display ?? fakeEl?.style.display ?? 'block',
        visibility: override?.visibility ?? fakeEl?.style.visibility ?? 'visible',
        zIndex: override?.zIndex ?? fakeEl?.style.zIndex ?? 'auto',
      } as CSSStyleDeclaration;
    },
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = fakeWindow;

  const flushRafs = (): number => {
    let executed = 0;
    const batch = rafQueue.splice(0, rafQueue.length);
    for (const item of batch) {
      if (!item.cancelled) {
        executed += 1;
        item.cb(16);
      }
    }
    return executed;
  };

  const cleanup = (): void => {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  };

  return {
    doc,
    host,
    winListeners,
    rafQueue,
    flushRafs,
    computedStyleCalls,
    computedStyleOverrides,
    cleanup,
  };
}

function readStylesCss(): string {
  return readFileSync(resolve(process.cwd(), 'src/ui/styles.css'), 'utf8');
}

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerPattern: RegExp): string[] {
  const clean = stripCssComments(css);
  const blocks: string[] = [];
  const re = new RegExp(headerPattern.source, headerPattern.flags.includes('g') ? headerPattern.flags : `${headerPattern.flags}g`);
  let m: RegExpExecArray | null;
  while ((m = re.exec(clean)) !== null) {
    const startBrace = clean.indexOf('{', m.index);
    if (startBrace < 0) continue;
    let depth = 0;
    for (let i = startBrace; i < clean.length; i += 1) {
      if (clean[i] === '{') depth += 1;
      else if (clean[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          blocks.push(clean.slice(startBrace + 1, i));
          break;
        }
      }
    }
  }
  return blocks;
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
  vi.restoreAllMocks();
});

function makeSettlementFixtures(): { readonly settlement: SettlementView; readonly codex: CodexView } {
  const snap = createPreviewViewModelSource('settlement').getSnapshot();
  const settlement: SettlementView = {
    ...(snap.settlement ?? {
      outcome: 'defeat',
      floorReached: 3,
      maxFloor: 5,
      turnsElapsed: 142,
      battlesWon: 7,
      pactsSucceeded: 3,
      pactsAttempted: 5,
      relicsCollected: 6,
      codexBoundCount: 9,
      codexTotalSpecies: 84,
      nextRunBonusPct: 12,
      newlyBoundSpecies: [],
    }),
    outcome: 'defeat',
    deathCauseName: '锈蚀残将',
    defeatPostmortem: '终战连续吃满蚀毒未及时换阵清层。',
  };
  return { settlement, codex: snap.codex };
}

describe('[R69-B7Z] 1. [R113 P1-1] Defeat settlement zero-FSL pre-write dialog probe & zero hidden minimap redraw', () => {
  it('makes 0 getComputedStyle calls when all sibling modals have hidden backdrops, and 0 post-write getComputedStyle calls when a sibling modal is visible', () => {
    activeEnv = installFakeDom();
    const { doc, host, computedStyleCalls, computedStyleOverrides } = activeEnv;

    // Mount 3 sibling closed modals (just like real Codex / BaseCamp / Vault backdrops)
    for (const cls of ['nc-codex-backdrop', 'nc-basecamp-backdrop', 'nc-vault-backdrop']) {
      const siblingBackdrop = doc.createElement('div');
      siblingBackdrop.className = cls;
      siblingBackdrop.hidden = true;
      const siblingDialog = doc.createElement('div');
      siblingDialog.setAttribute('role', 'dialog');
      siblingBackdrop.appendChild(siblingDialog);
      host.appendChild(siblingBackdrop);
    }

    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: () => {},
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });
    const { settlement, codex } = makeSettlementFixtures();

    // Case A: All sibling modals are hidden -> opening settlement triggers 0 getComputedStyle calls
    computedStyleCalls.length = 0;
    doc.mutationCount = 0;
    overlay.update(settlement, codex, false, { reducedMotion: true });
    expect(
      computedStyleCalls.length,
      'Hidden sibling backdrops must short-circuit in Pass 1 before calling getComputedStyle',
    ).toBe(0);
    const baseCampBtn = host.findByClass('nc-settlement-cta--primary');
    expect(doc.activeElement).toBe(baseCampBtn);

    // Close settlement, open a visible lower-z sibling dialog (z-index: 40 < settlement 60)
    overlay.update(null, codex, false, { reducedMotion: true });
    const visibleBackdrop = doc.createElement('div');
    visibleBackdrop.className = 'nc-shrine-backdrop';
    visibleBackdrop.hidden = false;
    visibleBackdrop.style.zIndex = '40';
    const visibleDialog = doc.createElement('div');
    visibleDialog.setAttribute('role', 'dialog');
    visibleBackdrop.appendChild(visibleDialog);
    host.appendChild(visibleBackdrop);

    const settlementBackdrop = host.findByClass('nc-settlement-backdrop')!;
    computedStyleOverrides.set(settlementBackdrop, { zIndex: '60', display: 'flex', visibility: 'visible' });
    computedStyleOverrides.set(visibleBackdrop, { zIndex: '40', display: 'flex', visibility: 'visible' });

    computedStyleCalls.length = 0;
    doc.mutationCount = 0;
    overlay.update(settlement, codex, false, { reducedMotion: true });

    // Every getComputedStyle call during mount MUST happen BEFORE any DOM write (mutationsAtCall === 0)
    expect(computedStyleCalls.length).toBeGreaterThan(0);
    for (const call of computedStyleCalls) {
      expect(
        call.mutationsAtCall,
        'hasHigherOpenDialog must execute BEFORE DOM writes so settlement open never triggers Write->Sync-Read FSL',
      ).toBe(0);
    }
    expect(doc.activeElement).toBe(baseCampBtn);

    // Case C: Higher-z visible sibling dialog (z-index: 80 > 60) blocks focus steal, still 0 post-write FSL
    overlay.update(null, codex, false, { reducedMotion: true });
    visibleBackdrop.style.zIndex = '80';
    computedStyleOverrides.set(visibleBackdrop, { zIndex: '80', display: 'flex', visibility: 'visible' });
    doc.activeElement = visibleDialog;
    computedStyleCalls.length = 0;
    doc.mutationCount = 0;
    overlay.update(settlement, codex, false, { reducedMotion: true });
    for (const call of computedStyleCalls) {
      expect(call.mutationsAtCall).toBe(0);
    }
    expect(doc.activeElement).toBe(visibleDialog);

    overlay.destroy();
  });

  it('keeps minimapPanel hidden and skips invisible minimap redraw on battle -> gameover/victory while still clearing .nc-hud--battle', () => {
    activeEnv = installFakeDom();
    const { doc, host } = activeEnv;
    const hud = mountHud(host as unknown as HTMLElement, {});
    const battleVm: UiViewModel = {
      ...createPreviewViewModelSource('battle').getSnapshot(),
      phase: 'battle',
      settlement: null,
    };
    hud.update(battleVm, { isPreview: false });

    const root = host.findByClass('nc-hud')!;
    const toastLayer = host.findByClass('nc-relic-toast-layer')!;
    const minimapPanel = host.findByClass('nc-minimap-panel')!;
    expect(minimapPanel.hidden).toBe(true);
    expect(root.classList.contains('nc-hud--battle')).toBe(true);

    // Transition battle -> gameover (defeat settlement active)
    const { settlement } = makeSettlementFixtures();
    const ctxCallsBeforeDefeat = doc.canvasContextCount;
    hud.update(
      {
        ...battleVm,
        phase: 'gameover',
        battle: null,
        settlement,
      },
      { isPreview: false },
    );

    expect(
      minimapPanel.hidden,
      'Minimap must stay hidden behind 92%-opaque settlement backdrop on gameover',
    ).toBe(true);
    expect(
      doc.canvasContextCount,
      'Defeat settlement mount must NOT trigger invisible minimap canvas redraw',
    ).toBe(ctxCallsBeforeDefeat);
    expect(root.classList.contains('nc-hud--battle')).toBe(false);
    expect(toastLayer.classList.contains('nc-relic-toast-layer--battle')).toBe(false);

    // Transition to victory keeps minimap hidden & clears battle class (r63 contract)
    hud.update(
      {
        ...battleVm,
        phase: 'victory',
        battle: null,
        settlement: { ...settlement, outcome: 'victory' },
      },
      { isPreview: false },
    );
    expect(minimapPanel.hidden).toBe(true);
    expect(root.classList.contains('nc-hud--battle')).toBe(false);
    expect(toastLayer.classList.contains('nc-relic-toast-layer--victory')).toBe(true);

    // Returning to explore restores minimap cleanly
    hud.update(
      {
        ...battleVm,
        phase: 'explore',
        battle: null,
        settlement: null,
      },
      { isPreview: false },
    );
    expect(minimapPanel.hidden).toBe(false);

    hud.destroy();
  });
});

describe('[R69-B7Z] 2. [R113 P1-2] + @mon-core [R114-1][P2] HUD downside-ledger coalesced rAF & ancestor-hidden guards', () => {
  function makeDownsideRelics(count: number): RelicView[] {
    return Array.from({ length: count }, (_, idx) => ({
      id: `dual_edge_${idx}`,
      name: `双刃遗物${idx + 1}`,
      category: 'combat',
      charges: null,
      active: true,
      upside: `攻击 +${idx + 2}`,
      downside: `气血上限 -${idx + 1}%`,
      synergyTags: [{ tag: 'ember', label: '薪火' }],
    }));
  }

  it('preserves pending downside-ledger rAF across sibling relic/synergy syncs, guards hidden ancestors, and coalesces window resize without double rAF', () => {
    activeEnv = installFakeDom();
    const { host, rafQueue, flushRafs } = activeEnv;
    const hud = mountHud(host as unknown as HTMLElement, {});
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const relics = makeDownsideRelics(6);
    const vm: UiViewModel = {
      ...baseVm,
      phase: 'explore',
      relics,
      relicSynergies: [
        {
          tag: 'ember',
          label: '薪火',
          tier: 1,
          count: 2,
          nextThreshold: 3,
          pillLabel: '薪火×2',
          activeBonusSummary: '薪火共鸣 2件生效',
          nextBonusSummary: '3件再+10%',
          tooltip: '薪火共鸣',
        },
      ],
    };
    hud.update(vm, { isPreview: false });
    flushRafs();

    const downsideBtn = host.findByClass('nc-relic-downside-badge')!;
    const ledgerList = host.findByClass('nc-downside-ledger-list')!;
    const popFoot = host.findByClass('nc-relic-pop-foot')!;
    const chargeInfo = popFoot.children[0]!;

    // Simulate scrollable ledger (scrollHeight > clientHeight) on 6-item grid
    ledgerList.clientHeight = 180;
    ledgerList.scrollHeight = 260;

    // Click downside badge -> opens ledger and schedules coalesced rAF for downside overflow
    downsideBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    expect(rafQueue.some((r) => !r.cancelled)).toBe(true);

    // Trigger sibling relic/synergy sync BEFORE the rAF runs (e.g. relics cleared/re-updated or ancestor toggle)
    const relicList = host.findByClass('nc-relic-list')!;
    relicList.clientHeight = 56;
    relicList.scrollHeight = 56;
    relicList.dispatchEvent({ type: 'scroll' });

    // The pending rAF MUST remain active (not cancelled by sibling syncRelicListOverflow)
    expect(
      rafQueue.some((r) => !r.cancelled),
      'Sibling syncRelicListOverflow must not cancel pending downside-ledger overflow rAF',
    ).toBe(true);

    flushRafs();
    expect(chargeInfo.textContent).toContain('可上下滚');

    // Window resize while downside ledger is open and a coalesced rAF is queued must cancel the old rAF
    // so only 1 rAF runs in that frame (no double-rAF Write->Sync-Read)
    ledgerList.scrollHeight = 180; // no longer overflows after resize
    hud.update(
      { ...vm, relics: makeDownsideRelics(5) },
      { isPreview: false },
    );
    expect(rafQueue.filter((r) => !r.cancelled).length).toBeGreaterThanOrEqual(1);
    (globalThis.window as unknown as { dispatchEvent: (e: { type: string }) => void }).dispatchEvent({
      type: 'resize',
    });
    const activeAfterResize = rafQueue.filter((r) => !r.cancelled);
    expect(
      activeAfterResize.length,
      'onWindowResize must cancel pending coalesced overflow rAF when downside ledger is open',
    ).toBe(1);
    flushRafs();
    expect(chargeInfo.textContent).not.toContain('可上下滚');

    // Hidden ancestor guard: when container.hidden=true, opening/resizing must NOT measure scrollHeight
    let scrollHeightReadsWhileHidden = 0;
    Object.defineProperty(ledgerList, 'scrollHeight', {
      configurable: true,
      get() {
        scrollHeightReadsWhileHidden += 1;
        return 300;
      },
    });
    host.hidden = true;
    scrollHeightReadsWhileHidden = 0;
    (globalThis.window as unknown as { dispatchEvent: (e: { type: string }) => void }).dispatchEvent({
      type: 'resize',
    });
    flushRafs();
    expect(
      scrollHeightReadsWhileHidden,
      'Hidden ancestor must prevent measureDownsideLedgerOverflow from reading scrollHeight on resize',
    ).toBe(0);

    // Unhiding container + next hud.update() re-measures and restores 可上下滚
    host.hidden = false;
    hud.update({ ...vm, relics: makeDownsideRelics(5) }, { isPreview: false });
    flushRafs();
    expect(scrollHeightReadsWhileHidden).toBeGreaterThan(0);
    expect(chargeInfo.textContent).toContain('可上下滚');

    // [A-1] Switching directly from downside ledger to a single-relic popover clears pending downside rAF
    downsideBtn.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    const firstRelicSlot = host.findByClass('nc-relic-slot')!;
    firstRelicSlot.dispatchEvent({ type: 'click', stopPropagation: () => {} });
    expect(
      rafQueue.filter((r) => !r.cancelled).length,
      'Switching from downside ledger to single-relic popover must cancel idle downside overflow rAF',
    ).toBe(0);

    hud.destroy();
  });
});

describe('[R69-B7Z] 3. @mon-core [R114-2/3][P2] pactReplaceModal strict boundary & hostile contains guard', () => {
  function makePactReq(): PactReplaceRequest {
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const u0 = snap.party[0]!;
    return {
      targetIndex: 0,
      targetName: '冷苔龟',
      targetSpeciesId: 'corrode_moss_turtle',
      targetElement: 'water',
      targetClan: 'corrode',
      chancePct: 68,
      targetAlreadyInCodex: false,
      recommendedSlotIndex: 1,
      slots: [
        { slotIndex: 0, unit: u0, isLivingActive: true, isRecommended: false },
        { slotIndex: 1, unit: { ...u0, name: '松烬兽' }, isLivingActive: false, isRecommended: true },
      ],
    };
  }

  it('rejects detached/foreign buttons and survives hostile throwing contains getters while preserving real child & cross-realm synthetic clicks', () => {
    activeEnv = installFakeDom();
    const { doc, host } = activeEnv;
    const confirmed: number[] = [];
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: (_targetIdx, slotIndex) => confirmed.push(slotIndex),
      onCancel: () => {},
    });
    modal.open(makePactReq());

    const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
    const foreignContainer = doc.createElement('div');
    host.appendChild(foreignContainer);

    // 1. Detached or foreign-parented button outside slotsGrid must NOT confirm
    const detachedForeignBtn = {
      tagName: 'BUTTON',
      isConnected: false,
      parentNode: foreignContainer,
      dataset: { slotIndex: '1' },
      getAttribute: (name: string) => (name === 'data-slot-index' ? '1' : null),
    };
    slotsGrid.dispatchEvent({ type: 'click', target: detachedForeignBtn });
    expect(
      confirmed,
      'Foreign/detached button outside slotsGrid must be rejected by boundary guard',
    ).toEqual([]);

    // 2. [R114-2] Hostile foreign stub whose `contains` getter throws must NOT throw uncaught or confirm
    const hostileForeignBtn = {
      tagName: 'BUTTON',
      parentNode: foreignContainer,
      dataset: { slotIndex: '1' },
      getAttribute: (name: string) => (name === 'data-slot-index' ? '1' : null),
      get contains(): never {
        throw new Error('hostile contains getter');
      },
    };
    expect(() => {
      slotsGrid.dispatchEvent({ type: 'click', target: hostileForeignBtn });
    }).not.toThrow();
    expect(confirmed).toEqual([]);

    // 3. Real button inside slotsGrid STILL confirms normally
    const realBtns = slotsGrid.querySelectorAll('button[data-slot-index]');
    expect(realBtns.length).toBeGreaterThanOrEqual(2);
    slotsGrid.dispatchEvent({ type: 'click', target: realBtns[1]! });
    expect(confirmed).toEqual([1]);

    modal.destroy();
  });
});

describe('[R69-B7Z] 4. [R113 P2-1/P2-2/P2-3] Altar nowrap & wrap-clean strip, Vault sr-only colon & Battle status overflow CVD warning', () => {
  it('wraps Altar blessing numeric clauses in .nc-nowrap-token and hides hanging · separator via .nc-sr-only while keeping exact textContent', () => {
    activeEnv = installFakeDom();
    const { host } = activeEnv;
    const modal = mountAltarOfferModal(host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    const offer: AltarOfferView = {
      altarId: 'altar_f2_charge',
      floor: 2,
      kind: 'charge_pact',
      hpCostPct: 20,
      livingCount: 3,
      totalHpSacrificed: 36,
      anyClampedToOneHp: false,
      blessingHeadline: '全队本局初始充能 +1（合计 +3）。',
      blessingDetail: '下次战斗首回合额外获得 +15% 护盾（保底 +6）。',
      memberPreviews: [
        { name: '烛烬兽', currentHp: 80, maxHp: 100, hpLoss: 16, hpAfter: 64 },
        { name: '冷苔龟', currentHp: 60, maxHp: 80, hpLoss: 12, hpAfter: 48 },
        { name: '檐鸣兽', currentHp: 40, maxHp: 50, hpLoss: 8, hpAfter: 32 },
      ],
    };
    modal.update(offer);

    const headline = host.findByClass('nc-altar-blessing-headline')!;
    const detail = host.findByClass('nc-altar-blessing-detail')!;
    expect(headline.textContent).toBe(offer.blessingHeadline);
    expect(detail.textContent).toBe(offer.blessingDetail);
    expect(
      headline.findAllByClass('nc-nowrap-token').map((el) => el.textContent),
    ).toContain('（合计 +3）');
    expect(
      detail.findAllByClass('nc-nowrap-token').map((el) => el.textContent),
    ).toContain('（保底 +6）');

    const stripRow = host.findByClass('nc-altar-member-strip-row')!;
    const strip = host.findByClass('nc-altar-member-strip')!;
    expect(stripRow.style.display).toBe('flex');
    expect(strip.style.display).toBe('contents');
    expect(strip.textContent).toBe('烛烬兽 80→64 · 冷苔龟 60→48 · 檐鸣兽 40→32');
    const seps = strip.findAllByClass('nc-altar-member-sep');
    expect(seps.length).toBe(2);
    for (const sep of seps) {
      expect(sep.classList.contains('nc-sr-only')).toBe(true);
    }

    modal.destroy();
  });

  it('visually hides trailing colon on Vault block heading inside .nc-sr-only while keeping exact accessible textContent', () => {
    activeEnv = installFakeDom();
    const { host } = activeEnv;
    const modal = mountVaultOfferModal(host as unknown as HTMLElement, {
      onChoose: () => {},
    });
    const offer: VaultPromptView = {
      vaultId: 'vault_f2_01',
      floor: 2,
      floorHostility: 0,
      plunderHostilityAfter: 8,
      alertRadius: 4,
      nearbyAlertableCount: 1,
      hasUnownedHighTierRelic: true,
      hasUnownedUncommonRelic: true,
      hasUnownedCommonRelic: true,
      plunderFallbackTotalHeal: 40,
      skimFallbackHeal: 18,
    };
    modal.update(offer);

    const upsideTag = host.findByClass('nc-vault-effect-tag--upside')!;
    const downsideTag = host.findByClass('nc-vault-effect-tag--downside')!;
    expect(upsideTag.textContent).toBe('▲ 增益：');
    expect(downsideTag.textContent).toBe('▼ 风险：');
    expect(upsideTag.findByClass('nc-sr-only')?.textContent).toBe('：');
    expect(downsideTag.findByClass('nc-sr-only')?.textContent).toBe('：');

    modal.destroy();
  });

  it('applies .nc-status-badge--overflow and CVD warning .nc-status-badge--overflow-warn when hidden party statuses include a debuff', () => {
    activeEnv = installFakeDom();
    const { host } = activeEnv;
    const hud = mountHud(host as unknown as HTMLElement, {});
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const activeUnit = snap.party[0]!;
    const benchUnit = snap.party[1]!;

    // Populate >3 status badges on bench slot (maxVisibleStatusChips=3) with debuff overflowing to hidden list
    const vm: UiViewModel = {
      ...snap,
      phase: 'battle',
      party: [
        activeUnit,
        {
          ...benchUnit,
          shield: 12,
          charge: 3,
          statuses: [
            { id: 'echo', shortLabel: '余', stacks: 2, duration: 2, tone: 'echo' },
            { id: 'ember', shortLabel: '烬', stacks: 2, duration: 2, tone: 'ember' },
            { id: 'pending_echo', shortLabel: '响', stacks: 2, duration: 1, tone: 'echo' },
            { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
          ],
        },
      ],
    };
    hud.update(vm, { isPreview: false });

    const slots = host.findAllByClass('nc-party-slot');
    const benchOverflow = slots[1]!.findByClass('nc-status-badge--overflow');
    expect(benchOverflow, 'Expected .nc-status-badge--overflow on overflow chip').not.toBeNull();
    expect(
      benchOverflow!.classList.contains('nc-status-badge--overflow-warn'),
      'Overflow chip hiding a corrode/debuff/seal/weakness badge must carry CVD warning class',
    ).toBe(true);

    hud.destroy();
  });
});

describe('[R69-B7Z] 5. CSS Contracts: 720p Codex clearance, downside-ledger hover bridge, relic-toast whisper & 07-battle polish', () => {
  it('verifies all R113 P2-4/P2-5, [R114-Play-1][P1], [R114-Play-4][P2] & V7-R113 CSS rules', () => {
    const css = readStylesCss();
    const clean = stripCssComments(css);

    // 1. .nc-sr-only utility rule exists for visually-hidden colons/separators
    expect(clean).toMatch(/\.nc-sr-only\s*\{[^}]*position:\s*absolute/);

    // 2. [R113 P2-3] .nc-status-badge--overflow-warn has dashed CVD border + AA coral ink
    expect(clean).toMatch(/\.nc-status-badge--overflow-warn\s*\{[^}]*border-style:\s*dashed/);

    // 3. [R113 P2-4 / RedTeam R115 A-4] 720p left-offset downside-ledger hover bridge strictly scoped to explore mode (.nc-binding-bar[hidden] + .nc-bottom-dock) + >=1680x681..780 centered clamp
    expect(clean).toMatch(
      /\.nc-hud--relic-open\s+\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-panel:has\(\.nc-relic-popover--downside-grid:not\(\[hidden\]\)\)::before\s*\{[^}]*right:\s*0/,
    );
    expect(clean).not.toMatch(
      /\.nc-hud--relic-open\s+\.nc-relic-panel:has\(\.nc-relic-popover--downside-grid:not\(\[hidden\]\)\)::before/,
    );
    const wideShortBlocks = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(wideShortBlocks.length, 'Missing >=1680x681..780 downside-ledger clamp').toBeGreaterThan(0);
    expect(wideShortBlocks.join('\n')).toContain('.nc-relic-popover--downside-grid');

    // 4. [R113 P2-5] + [R114-Play-4][P2] 720p Codex detail-wrap widened (>=372px) at min-width:1121px & max-height:780px
    const codex720Blocks = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(codex720Blocks.join('\n')).toMatch(/\.nc-codex-modal\s+\.nc-codex-detail-wrap\s*\{[^}]*width:\s*376px/);

    // 5. [R114-Play-1][P1 / RedTeam R115 A-5] Explore whisper keeps 3 lines on desktop and 2-line compact override at <=1240px / <=680px during .nc-hud--relic-toast-open
    expect(clean).toMatch(
      /\.nc-hud--relic-toast-open:not\(\.nc-hud--battle\):not\(\.nc-hud--explore-coach-open\):not\(\.nc-hud--mixer-open\)\s*>\s*\.nc-whisper-bar\s*\{[^}]*line-clamp:\s*3/,
    );
    const compact1240Blocks = extractMediaBlocks(
      css,
      /@media\s*\(\s*max-width:\s*1240px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(compact1240Blocks.join('\n')).toMatch(
      /\.nc-hud--relic-toast-open:not\(\.nc-hud--battle\):not\(\.nc-hud--explore-coach-open\):not\(\.nc-hud--mixer-open\)\s*>\s*\.nc-whisper-bar\s*\{[^}]*line-clamp:\s*2/,
    );

    // 6. V7-R113 07-battle .nc-skill-el-tag breathing room & V8-R114 #4 BaseCamp amber scrollbar-color
    expect(clean).toMatch(/\.nc-skill-el-tag\s*\{[^}]*margin-left:\s*4px[^}]*padding:\s*0\s+4px/);
    expect(clean).toMatch(/\.nc-basecamp-roster-grid\s*\{[^}]*scrollbar-color:\s*var\(--nc-amber-primary\)\s+var\(--nc-ink-deep\)/);
  });

  it('[RedTeam R115 LB-1/LB-3/LB-4] populates skillPopDesc/roleEl tooltips, wraps Sanctuary （0 → 4） nowrap token, and caches Codex active bottom padding across scroll rAFs', () => {
    activeEnv = installFakeDom();
    const { host, computedStyleCalls, computedStyleOverrides, flushRafs } = activeEnv;

    // LB-1a: HUD battle skill popover sets .title on .nc-skill-pop-desc
    const hud = mountHud(host as unknown as HTMLElement, { onUseSkill: () => {} });
    const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
    hud.update(battleSnap, { isPreview: false });
    const skillInspectBtn = host.findByClass('nc-skill-inspect-btn')!;
    skillInspectBtn.dispatchEvent({ type: 'click' });
    const popDesc = host.findByClass('nc-skill-pop-desc')!;
    expect(popDesc.title.length).toBeGreaterThan(0);
    expect(popDesc.title).toBe(popDesc.textContent);
    hud.destroy();

    // LB-3: Sanctuary modal wraps full parenthesized hostility transition （0 → 4） in .nc-nowrap-token
    const sanctuary = mountSanctuaryModal(host as unknown as HTMLElement, { onChoose: () => {} });
    const sPrompt: SanctuaryPromptView = {
      sanctuaryId: 'sanc_f2',
      floor: 2,
      floorHostility: 0,
      livingCount: 3,
      faintedCount: 0,
      partyCount: 3,
      kindleLivingHealPct: 45,
      kindleRevivePct: 50,
      kindleHostilityDelta: 4,
      kindleTotalHeal: 66,
      meditateHostilityRelief: 2,
      meditateActualHostilityDelta: 0,
      meditateLivingHealPct: 20,
      meditateTotalHeal: 30,
      meditateChargeGain: 2,
    };
    sanctuary.update(sPrompt);
    const nowrapTexts = host
      .findAllByClass('nc-nowrap-token')
      .map((el) => el.textContent);
    expect(nowrapTexts).toContain('（0 → 4）');
    sanctuary.destroy();

    // LB-1b & LB-4: Codex sets roleEl.title and caches active padding-bottom across repeated scroll rAFs
    const codex = mountCodexModal(host as unknown as HTMLElement, () => {});
    codex.open(battleSnap.codex);
    const firstRole = host.findByClass('nc-codex-card-role')!;
    expect(firstRole.title).toBe(firstRole.textContent);

    const detailPane = host.findByClass('nc-codex-detail-pane')!;
    detailPane.clientHeight = 200;
    detailPane.scrollHeight = 520;
    computedStyleOverrides.set(detailPane, { paddingBottom: '48px' } as Partial<CSSStyleDeclaration>);
    flushRafs();

    computedStyleCalls.length = 0;
    // Scroll multiple times while cue stays active -> at most 1 getComputedStyle(detailPane) call total
    detailPane.scrollTop = 20;
    detailPane.dispatchEvent({ type: 'scroll' });
    flushRafs();
    detailPane.scrollTop = 40;
    detailPane.dispatchEvent({ type: 'scroll' });
    flushRafs();
    detailPane.scrollTop = 60;
    detailPane.dispatchEvent({ type: 'scroll' });
    flushRafs();
    const detailStyleReads = computedStyleCalls.filter((c) => c.el === detailPane).length;
    expect(detailStyleReads).toBeLessThanOrEqual(1);
    codex.destroy();
  });
});
