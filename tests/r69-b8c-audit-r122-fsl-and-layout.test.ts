import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter.js';
import { mountHud } from '../src/ui/hud.js';
import { mountCodexModal } from '../src/ui/codexModal.js';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal.js';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay.js';
import type { AltarOfferView, CodexView, RelicSynergyBadgeView, SettlementView, UiViewModel } from '../src/ui/viewModel.js';

/**
 * R69-B8C — RED-to-GREEN Closure of:
 * - Read-Only 5-Class Audit R122 (`6 P1 + 4 P2`)
 * - `@mon-core [R120-1][P1]` (pinnedPartySlot Phase-1 FSL hoist + two-pass zero-getComputedStyle isDialogElementHidden)
 * - `@mon-core [R120-4][P2]` (altarOfferModal populateAltarNowrapText non-string guard)
 * - `@mon-core [R120-Play-1][P1]` & `[R121-Play-3][P2]` (Codex pre-unhide mount, CSS contain/content-visibility, batch 12->10)
 * - `@mon-core [R121-Play-2][P1]` (5F 20-relic 6-synergy compact pill labels + flex-shrink: 0 + >=0.82 edge fade)
 * - `@mon-core [R120-Play-3][P2]` (Run-1 settlement boundHead + pactSub tooltip clarifying starter vs wild pacts)
 * - Live 16781 Visual QA R122 Top-5 #2/#3/#4/#5 (Codex veil, 720p party status row, Boss dashed flee lock, BaseCamp fade)
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  private tokens(): string[] {
    return this.el.className
      .split(/\s+/)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
  private write(list: string[]): void {
    this.el.className = list.join(' ');
  }
  add(...names: string[]): void {
    const set = new Set(this.tokens());
    for (const n of names) if (n) set.add(n);
    this.write([...set]);
  }
  remove(...names: string[]): void {
    const rm = new Set(names);
    this.write(this.tokens().filter((t) => !rm.has(t)));
  }
  contains(name: string): boolean {
    return this.tokens().includes(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const has = this.contains(name);
    const next = force ?? !has;
    if (next && !has) this.add(name);
    else if (!next && has) this.remove(name);
    return next;
  }
}

class FakeElement {
  public readonly tagName: string;
  public readonly ownerDocument: FakeDocument;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public value = '';
  public min = '';
  public max = '';
  public step = '';
  public width: number;
  public height: number;
  public scrollHeight = 400;
  public clientHeight = 300;
  public isConnected = true;
  public parentNode: FakeElement | null = null;
  public parentElement: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly classList: FakeClassList;
  private readonly listeners = new Map<string, Listener[]>();
  private _text = '';
  private _scrollTop = 0;

  constructor(tagName: string, ownerDocument: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDocument = ownerDocument;
    this.width = this.tagName === 'CANVAS' ? 300 : 0;
    this.height = this.tagName === 'CANVAS' ? 150 : 0;
    this.classList = new FakeClassList(this);
  }

  get scrollTop(): number {
    return this._scrollTop;
  }

  set scrollTop(v: number) {
    this._scrollTop = v;
    this.ownerDocument.onScrollTopWrite?.(this, v);
  }

  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  set textContent(val: string) {
    this.ownerDocument.onDomWrite?.(this, 'textContent');
    this._text = val ?? '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
  }

  get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    this.ownerDocument.onDomWrite?.(this, 'appendChild');
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  insertBefore(child: FakeElement, ref: FakeElement | null): FakeElement {
    this.ownerDocument.onDomWrite?.(this, 'insertBefore');
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, child);
    else this.children.push(child);
    return child;
  }

  removeChild(child: FakeElement): FakeElement {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
      child.parentElement = null;
    }
    return child;
  }

  replaceChildren(...nodes: FakeElement[]): void {
    this.ownerDocument.onDomWrite?.(this, 'replaceChildren');
    this._text = '';
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  setAttribute(name: string, value: string): void {
    this.ownerDocument.onDomWrite?.(this, `setAttribute:${name}`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.has(name) ? this.attributes.get(name)! : null;
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name) || (name === 'hidden' && this.hidden);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  contains(other: unknown): boolean {
    let cur = other as FakeElement | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  dispatchEvent(ev: Record<string, unknown>): void {
    const list = [...(this.listeners.get(String(ev.type)) ?? [])];
    for (const fn of list) fn(ev);
  }

  click(): void {
    this.dispatchEvent({ type: 'click', target: this, preventDefault() {}, stopPropagation() {} });
  }

  focus(): void {
    this.ownerDocument.activeElement = this;
  }

  blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
  }

  getContext(_kind: string): Record<string, unknown> {
    return {
      setTransform() {},
      clearRect() {},
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      translate() {},
      rotate() {},
      scale() {},
      clip() {},
      setLineDash() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
      measureText() {
        return { width: 10 };
      },
    };
  }

  getBoundingClientRect(): DOMRect {
    return {
      left: 0,
      top: 0,
      right: 120,
      bottom: 40,
      width: 120,
      height: 40,
      x: 0,
      y: 0,
      toJSON() {
        return {};
      },
    };
  }

  matches(selector: string): boolean {
    const trimmed = selector.trim();
    if (trimmed === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (trimmed === '[hidden]') return this.hidden;
    if (trimmed.startsWith('.')) return this.classList.contains(trimmed.slice(1));
    if (trimmed.startsWith('#')) return this.id === trimmed.slice(1);
    return this.tagName === trimmed.toUpperCase();
  }

  closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const child of node.children) {
        if (child.matches(selector)) out.push(child);
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  findAllByClass(cls: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(cls)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  public readonly documentElement: FakeElement;
  public readonly body: FakeElement;
  public activeElement: FakeElement | null = null;
  public onDomWrite: ((el: FakeElement, op: string) => void) | null = null;
  public onScrollTopWrite: ((el: FakeElement, val: number) => void) | null = null;
  private readonly listeners = new Map<string, Listener[]>();

  constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
    this.activeElement = this.body;
  }

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  addEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type) ?? [];
    list.push(fn);
    this.listeners.set(type, list);
  }

  removeEventListener(type: string, fn: Listener): void {
    const list = this.listeners.get(type);
    if (!list) return;
    const idx = list.indexOf(fn);
    if (idx >= 0) list.splice(idx, 1);
  }

  querySelectorAll(selector: string): FakeElement[] {
    return this.documentElement.querySelectorAll(selector);
  }
}

interface FakeDomEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly onGetComputedStyle: Array<(el: unknown) => void>;
  readonly flushOneRaf: () => number;
  readonly cleanup: () => void;
}

function installFakeDom(): FakeDomEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
  const onGetComputedStyle: Array<(el: unknown) => void> = [];
  const pendingRafs = new Map<number, FrameRequestCallback>();
  let nextRafId = 1;
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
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
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number): void {
      pendingRafs.delete(id);
    },
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      for (const hook of onGetComputedStyle) hook(el);
      const fakeEl = el as FakeElement | null;
      return {
        display: fakeEl?.style.display || 'block',
        visibility: fakeEl?.style.visibility || 'visible',
        position: fakeEl?.style.position || 'fixed',
        zIndex: fakeEl?.style.zIndex || 'auto',
      } as CSSStyleDeclaration;
    },
    matchMedia() {
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    },
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = fakeWindow;

  return {
    doc,
    host,
    onGetComputedStyle,
    flushOneRaf(): number {
      const batch = [...pendingRafs.entries()];
      pendingRafs.clear();
      for (const [, cb] of batch) cb(16);
      return batch.length;
    },
    cleanup() {
      pendingRafs.clear();
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function readStrippedCss(): string {
  const raw = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
  return raw.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractMediaBlocks(css: string, headerRe: RegExp): Array<{ readonly index: number; readonly body: string }> {
  const results: Array<{ readonly index: number; readonly body: string }> = [];
  const globalRe = new RegExp(headerRe.source, 'g');
  let m: RegExpExecArray | null;
  while ((m = globalRe.exec(css)) !== null) {
    const startBrace = css.indexOf('{', m.index + m[0].length);
    if (startBrace < 0) continue;
    let depth = 0;
    let endBrace = -1;
    for (let i = startBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          endBrace = i;
          break;
        }
      }
    }
    if (endBrace > startBrace) {
      results.push({ index: m.index, body: css.slice(startBrace + 1, endBrace) });
    }
  }
  return results;
}

function makeSynergyBadge(
  tag: RelicSynergyBadgeView['tag'],
  label: string,
  tier: 1 | 2 = 2,
): RelicSynergyBadgeView {
  const count = tier === 2 ? 3 : 2;
  return {
    tag,
    label,
    count,
    tier,
    nextThreshold: tier === 2 ? null : 3,
    pillLabel: tier === 2 ? `❖ ${label} ${count}件·极鸣` : `✦ ${label} ${count}件`,
    activeBonusSummary: `${label}全队强化 +12%`,
    nextBonusSummary: null,
    tooltip: `${label}共鸣（${count}件 · ${tier === 2 ? '极鸣' : '初鸣'}）：全队强化 +12%`,
  };
}

let activeEnv: FakeDomEnv | null = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

describe('[R69-B8C] Audit R122 (6 P1 + 4 P2) + [R120-1/4] + [R120-Play-1/3] + [R121-Play-2/3] + Top-5 Visual Fixes', () => {
  it('1. [R120-1][Audit-R122 #1][P1 FSL]: hoists pinnedPartySlot hasOtherVisibleDialog() to Phase 1 Pure Reads (0 Write->Read FSL) and skips getComputedStyle on hidden modal ancestors', () => {
    activeEnv = installFakeDom();
    const { doc, host, onGetComputedStyle } = activeEnv;
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onToggleMute: vi.fn(),
    });
    try {
      const battleSnap = createPreviewViewModelSource('battle').getSnapshot();
      hud.update(battleSnap);

      // Pin party slot 0 affix popover via delegated mouseover on partyStrip + pin button click
      const partyStrip = host.findByClass('nc-party-strip')!;
      const partyWrap0 = host.findAllByClass('nc-party-slot-wrap')[0]!;
      partyStrip.dispatchEvent({ type: 'mouseover', target: partyWrap0 });
      const pinBtn = host.findByClass('nc-party-affix-pin-btn')!;
      pinBtn.click();
      expect(host.findByClass('nc-party-affix-popover')!.hidden).toBe(false);

      // A) Hidden backdrop wrapping a non-hidden role="dialog" child must cause 0 getComputedStyle() calls (two-pass check!)
      const closedBackdrop = doc.createElement('div');
      closedBackdrop.hidden = true;
      const closedDialog = doc.createElement('div');
      closedDialog.setAttribute('role', 'dialog');
      closedDialog.hidden = false;
      closedBackdrop.appendChild(closedDialog);
      host.appendChild(closedBackdrop);

      let totalStyleCallsClosed = 0;
      const trackClosed = (): void => {
        totalStyleCallsClosed += 1;
      };
      onGetComputedStyle.push(trackClosed);
      hud.update({
        ...battleSnap,
        dungeon: { ...battleSnap.dungeon, turn: battleSnap.dungeon.turn + 1 },
      });
      onGetComputedStyle.pop();
      expect(
        totalStyleCallsClosed,
        'Two-pass isDialogElementHidden must short-circuit on hidden ancestor with 0 getComputedStyle calls',
      ).toBe(0);

      // B) Now unhide sibling dialog -> hud.update() must check it BEFORE DOM writes (0 Write->Read FSL!)
      closedBackdrop.hidden = false;
      let domWrites = 0;
      let postWriteStyleCalls = 0;
      doc.onDomWrite = () => {
        domWrites += 1;
      };
      onGetComputedStyle.push(() => {
        if (domWrites > 0) postWriteStyleCalls += 1;
      });
      hud.update({
        ...battleSnap,
        dungeon: { ...battleSnap.dungeon, turn: battleSnap.dungeon.turn + 2 },
      });
      expect(domWrites).toBeGreaterThan(0);
      expect(
        postWriteStyleCalls,
        '[R120-1] pinnedPartySlot hasOtherVisibleDialog() must execute in Phase 1 Pure Reads before DOM writes (0 Write->Read FSL)',
      ).toBe(0);
      // And the visible sibling dialog still closed the pinned party popover cleanly!
      expect(host.findByClass('nc-party-affix-popover')!.hidden).toBe(true);
    } finally {
      doc.onDomWrite = null;
      hud.destroy();
    }
  });

  it('2. [R120-Play-1][R121-Play-3][Audit-R122 #9]: codexModal renders BEFORE unhiding backdrop (0 scrollTop FSL on visible tree), uses 10-card rAF batch, adds CSS contain/content-visibility & reduced-motion .nc-target-pop-tab', () => {
    activeEnv = installFakeDom();
    const { doc, host, flushOneRaf } = activeEnv;
    const modal = mountCodexModal(host as unknown as HTMLElement, undefined, { persistSkipState: false });
    try {
      const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      const entries84: CodexView['entries'] = Array.from({ length: 84 }, (_, idx) => {
        const src = baseCodex.entries[idx % baseCodex.entries.length]!;
        return { ...src, speciesId: `sp_b8c_${idx}`, name: `夜兽${idx}` };
      });
      const codex84: CodexView = {
        ...baseCodex,
        entries: entries84,
        totalSpecies: 84,
      };
      const backdrop = host.findByClass('nc-codex-backdrop')!;
      expect(backdrop.hidden).toBe(true);

      const hiddenStatesOnScrollTopWrite: boolean[] = [];
      doc.onScrollTopWrite = () => {
        hiddenStatesOnScrollTopWrite.push(backdrop.hidden);
      };

      modal.open(codex84);
      expect(backdrop.hidden, 'Backdrop must be visible after open() completes').toBe(false);
      expect(hiddenStatesOnScrollTopWrite.length).toBeGreaterThan(0);
      expect(
        hiddenStatesOnScrollTopWrite.every((wasHidden) => wasHidden === true),
        'codexModal.open() must execute renderCodexView()/scrollTop=0 BEFORE backdrop.hidden=false (0 live-tree FSL)',
      ).toBe(true);

      // Deferred rAF portrait batch size reduced 12 -> 10 (still satisfies r65-b 10..12 range)
      const countDrawn = (): number =>
        host.findAllByClass('nc-codex-card').filter((card) => {
          const stageCanvas = card.findByClass('nc-codex-card-stage')?.querySelectorAll('canvas')[0];
          return stageCanvas !== undefined && stageCanvas.width > 0;
        }).length;
      expect(countDrawn()).toBe(20);
      flushOneRaf();
      expect(countDrawn() - 20, 'Deferred batch size must be 10 cards/frame to cut 2nd LongTask while honoring r65-b').toBe(10);

      // R69-B8C R2 ([P1-3]): If renderCodexView() throws during open(), modal rolls back cleanly (zero invisible wedged openState)
      modal.close();
      expect(modal.isOpen()).toBe(false);
      const throwingCodex: CodexView = {
        ...codex84,
        entries: [{ ...entries84[0]!, speciesId: 'sp_throw_test' }],
      };
      const origOnWrite = doc.onDomWrite;
      let shouldThrow = true;
      doc.onDomWrite = (el, op) => {
        origOnWrite?.(el, op);
        if (shouldThrow && op === 'replaceChildren' && (el.classList.contains('nc-codex-sections') || el.classList.contains('nc-codex-grid'))) {
          shouldThrow = false;
          throw new Error('simulated codex render throw');
        }
      };
      expect(() => modal.open(throwingCodex)).toThrow('simulated codex render throw');
      doc.onDomWrite = origOnWrite;
      expect(modal.isOpen(), '[P1-3] Failed codexModal.open() must roll back openState to false').toBe(false);
      expect(backdrop.hidden, '[P1-3] Failed codexModal.open() must keep backdrop hidden').toBe(true);
      // Retrying open(throwingCodex) recovers cleanly without getting wedged on stale lastCodexSignature
      modal.open(throwingCodex);
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
    } finally {
      doc.onDomWrite = null;
      doc.onScrollTopWrite = null;
      modal.destroy();
    }

    const css = readStrippedCss();
    for (const sel of ['.nc-codex-backdrop', '.nc-codex-modal', '.nc-settlement-backdrop', '.nc-settlement-card']) {
      const re = new RegExp(`\\${sel}\\s*\\{[^}]*contain:\\s*layout\\s+style`);
      expect(css, `${sel} must declare contain: layout style to isolate modal focus layout`).toMatch(re);
    }
    expect(css, '.nc-codex-card must declare content-visibility: auto to skip offscreen card layout during cold open').toMatch(
      /\.nc-codex-card\s*\{[^}]*content-visibility:\s*auto[^}]*contain-intrinsic-size:/s,
    );
    expect(css, '[data-nc-motion="reduced"] must zero .nc-target-pop-tab transition').toMatch(
      /\[data-nc-motion="reduced"\]\s+\.nc-target-pop-tab/,
    );
    expect(css, '@media (prefers-reduced-motion: reduce) must zero .nc-target-pop-tab transition').toMatch(
      /prefers-reduced-motion:\s*reduce[\s\S]*\.nc-target-pop-tab/,
    );
  });

  it('3. [R121-Play-2][Audit-R122 #5/#6][P1]: compacts 5-6 synergy pills (0px 1280x720 overflow), adds flex-shrink:0 on header/synergy strip, and keeps overflow fade >=0.82 alpha', () => {
    activeEnv = installFakeDom();
    const hud = mountHud(activeEnv.host as unknown as HTMLElement);
    try {
      const snap = createPreviewViewModelSource('battle').getSnapshot();
      const sixSynergies: readonly RelicSynergyBadgeView[] = [
        makeSynergyBadge('corrode', '蚀渊', 2),
        makeSynergyBadge('seal', '刻印', 2),
        makeSynergyBadge('echo', '幽鸣', 2),
        makeSynergyBadge('ember', '残薪', 2),
        makeSynergyBadge('breaker', '破盾', 2),
        makeSynergyBadge('bond', '灵契', 2),
      ];
      hud.update({ ...snap, relicSynergies: sixSynergies });
      const crowdedPills = activeEnv.host.findAllByClass('nc-synergy-pill');
      expect(crowdedPills).toHaveLength(6);
      for (const pill of crowdedPills) {
        expect(
          pill.textContent.length,
          `Crowded 6-synergy pill "${pill.textContent}" must stay compact (<= 8 chars) so all 6 fit inside 510px at 1280x720`,
        ).toBeLessThanOrEqual(8);
        expect(pill.textContent).toContain('极');
        expect(pill.title).toContain('极鸣');
      }

      // R69-B8C R2 ([P2-2]): Mutating badge.label on a crowded 6-synergy strip invalidates memoization & guards non-string labels
      const renamedSynergies: readonly RelicSynergyBadgeView[] = [
        { ...sixSynergies[0]!, label: '深蚀' },
        { ...sixSynergies[1]!, label: null as unknown as string },
        ...sixSynergies.slice(2),
      ];
      hud.update({ ...snap, relicSynergies: renamedSynergies });
      const renamedPills = activeEnv.host.findAllByClass('nc-synergy-pill');
      expect(renamedPills[0]!.textContent).toBe('❖ 深蚀3·极');
      expect(renamedPills[1]!.textContent).toBe('❖ seal3·极');

      // With <= 4 synergies, preserve verbatim full label for r54 parity
      hud.update({ ...snap, relicSynergies: sixSynergies.slice(0, 2) });
      const normalPills = activeEnv.host.findAllByClass('nc-synergy-pill');
      expect(normalPills).toHaveLength(2);
      expect(normalPills[0]!.textContent).toBe('❖ 蚀渊 3件·极鸣');
    } finally {
      hud.destroy();
    }

    const css = readStrippedCss();
    expect(css, '.nc-relic-header must have flex-shrink: 0').toMatch(/\.nc-relic-header\s*\{[^}]*flex-shrink:\s*0/);
    expect(css, '.nc-synergy-strip must have flex-shrink: 0').toMatch(/\.nc-synergy-strip\s*\{[^}]*flex-shrink:\s*0/);
    expect(css, '.nc-relic-list must have min-height: 0 and flex: 1 1 auto').toMatch(
      /\.nc-relic-list\s*\{[^}]*min-height:\s*0[^}]*flex:\s*1\s+1\s+auto/s,
    );
    const overflowRule = /\.nc-synergy-strip\.nc-synergy-strip--overflow\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(overflowRule, '.nc-synergy-strip.nc-synergy-strip--overflow must NOT attenuate text down to 0.35 alpha').not.toContain('0.35');
    expect(overflowRule, '.nc-synergy-strip.nc-synergy-strip--overflow must keep >= 0.82 edge mask alpha').toMatch(/0\.8[2-9]/);
  });

  it('4. [Audit-R122 #2/#3/#4][P1]: compacts .nc-target-pop-switcher at <=780px/<=680px, keeps compact .nc-binding-top at <=1120px/<=680px & caps non-synergy 720p/1200x720 skill popover <=136px', () => {
    const css = readStrippedCss();
    const body780 = extractMediaBlocks(css, /@media\s*\(\s*max-height:\s*780px\s*\)/).map((b) => b.body).join('\n');
    expect(body780, '720p must visually collapse verbose .nc-target-pop-switch-hint so Boss phase fits above fold').toMatch(
      /\.nc-target-pop-switch-hint\s*\{[^}]*width:\s*1px/,
    );
    expect(body780, '720p non-synergy battle impact popover must be capped <= 136px to clear y=444px back-row mini-plates').toMatch(
      /\.nc-hud--battle\s+\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*13[2-6]px/,
    );

    const h1200x720 = extractMediaBlocks(
      css,
      /@media\s*\(\s*min-width:\s*1121px\s*\)\s*and\s*\(\s*max-width:\s*1220px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(h1200x720.length, 'Missing 1200x720 (<=780px) cap overriding trailing 164px skill popover').toBeGreaterThan(0);
    expect(h1200x720[h1200x720.length - 1]!.body).toMatch(
      /\.nc-binding-bar\s*>\s*\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*13[2-6]px/,
    );

    const h1120 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/);
    const last1120Body = h1120[h1120.length - 1]!.body;
    expect(last1120Body, '<=1120px/<=680px must keep compact 1px 4px .nc-meta-pill padding (not re-inflate to 6px)').toMatch(
      /\.nc-binding-target\s+\.nc-meta-pill\s*\{[^}]*padding:\s*1px\s+4px/,
    );
    expect(last1120Body, '<=1120px/<=680px must keep compact 1px 5px .nc-binding-chance padding (not re-inflate to 2px 8px)').toMatch(
      /\.nc-binding-chance\s*\{[^}]*padding:\s*1px\s+5px/,
    );
  });

  it('5. [Audit-R122 #5/#8/#10][P1/P2]: enforces >=3.0:1 WCAG 1.4.11 borders, 22px pin btn, distinct active hover borders & CVD non-hue border redundancy', () => {
    const css = readStrippedCss();
    expect(css, '.nc-binding-target-meta border must lift from 0.56 to >= 0.82 alpha (>=3.3:1)').toMatch(
      /\.nc-binding-target-meta\s*\{[^}]*border:\s*1px\s+solid\s+rgba\(101,\s*123,\s*168,\s*0\.82\)/,
    );
    expect(css, '.nc-target-pop-role-badge--locked border must use var(--nc-ally-teal) (4.64:1)').toMatch(
      /\.nc-target-pop-role-badge--locked\s*\{[^}]*border-color:\s*var\(--nc-ally-teal\)/,
    );
    expect(css, '.nc-target-pop-switcher divider must use var(--nc-border-strong) (4.34:1)').toMatch(
      /\.nc-target-pop-switcher\s*\{[^}]*border-bottom:\s*1px\s+solid\s+var\(--nc-border-strong\)/,
    );
    expect(css, '.nc-party-affix-pin-btn must keep >= 22px min-height').toMatch(
      /\.nc-party-affix-pin-btn\s*\{[^}]*min-height:\s*22px/,
    );
    expect(css, '.nc-party-affix-pin-btn--active:hover must use var(--nc-text-primary) border').toMatch(
      /\.nc-party-affix-pin-btn--active:hover\s*\{[^}]*border-color:\s*var\(--nc-text-primary\)/,
    );
    expect(css, '.nc-target-pop-tab--active:hover must use var(--nc-text-primary) border').toMatch(
      /\.nc-target-pop-tab--active:hover\s*\{[^}]*border-color:\s*var\(--nc-text-primary\)/,
    );
    expect(css, '.nc-battle-log-badge--phase must add border-style: dashed for CVD redundancy').toMatch(
      /\.nc-battle-log-badge--phase\s*\{[^}]*border-style:\s*dashed/,
    );
    expect(css, '.nc-target-pop-tab--locked:not(.nc-target-pop-tab--active) must add double border-left for CVD redundancy').toMatch(
      /\.nc-target-pop-tab--locked:not\(\.nc-target-pop-tab--active\)\s*\{[^}]*border-left:\s*3px\s+double/,
    );
  });

  it('6. [R120-4][R120-Play-3][Top-5 #2/#3/#4/#5]: guards non-string altar text, clarifies Run-1 settlement boundHead & pactSub title, and applies Visual QA Top-5 #2/#3/#4/#5 CSS', () => {
    activeEnv = installFakeDom();
    const { host } = activeEnv;

    // A) [R120-4]: altarOfferModal survives non-string blessingHeadline / blessingDetail
    const altar = mountAltarOfferModal(host as unknown as HTMLElement, { onChoose: vi.fn() });
    try {
      const malformedOffer = {
        floor: 2,
        hpCostPct: 20,
        totalHpSacrificed: 12,
        livingCount: 3,
        canAfford: true,
        offerBlockedReason: null,
        kind: 'blood_forged_relic',
        blessingHeadline: { toString: () => '赐福 +12% 伤害' } as unknown as string,
        blessingDetail: { toString: () => '全队 +8 气血' } as unknown as string,
        fallbackNote: null,
        partyPreview: [],
      } as unknown as AltarOfferView;
      expect(() => altar.update(malformedOffer), '[R120-4] Non-string altar blessing text must not throw TypeError').not.toThrow();
      expect(altar.isOpen()).toBe(true);
    } finally {
      altar.destroy();
    }

    // B) [R120-Play-3]: Run-1 settlement clarifies wild vs starter pacts on boundHead & pactSub.title while preserving r60 pactSub textContent
    const settlementOverlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    try {
      const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
      const run1Settlement: SettlementView = {
        outcome: 'victory',
        floorReached: 3,
        maxFloor: 5,
        turnsElapsed: 80,
        newlyBoundSpecies: ['苔蚀兽', '檐鸣兽'],
        newlyBoundBeasts: [
          { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
          { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
        ],
        relicsCollected: 4,
        battlesWon: 8,
        pactsSucceeded: 2,
        pactsAttempted: 3,
        codexBoundCount: 5,
        codexTotalSpecies: 84,
        codexDiscoveredCount: 12,
        previousCodexBoundCount: 0,
        nextRunBonusLabel: '+0.6%',
        runBonusDeltaLabel: '+0.6%',
      };
      settlementOverlay.update(
        run1Settlement,
        { ...codex, boundSpeciesCount: 5, totalSpecies: 84, discoveredCount: 12, completionPct: 6, globalBonusPct: 0.6 },
        false,
        { reducedMotion: true },
      );
      const pactSub = host.findAllByClass('nc-settlement-metric-sub')[1]!;
      const boundHead = host.findByClass('nc-settlement-bound-title')!;
      expect(pactSub.textContent, 'Preserve r60 pactSub textContent contract').toBe('新入谱 2 种 · 遗物 4 件');
      expect(pactSub.title, '[R120-Play-3] pactSub title must disambiguate wild vs starter first-time pacts').toContain('首发首次入谱 3 种');
      expect(boundHead.textContent, '[R120-Play-3] Run-1 boundHead must clarify wild pacts + starter first-time pacts').toContain('野生');
      expect(boundHead.textContent).toContain('含首发首次入谱 3 种');
    } finally {
      settlementOverlay.destroy();
    }

    // C) Visual QA Top-5 #2/#3/#4/#5 CSS polish (including R2 P1-1 & P1-2 cascade ordering)
    const css = readStrippedCss();
    expect(css, 'Top-5 #2: Codex active scroll cue extended to 40px opaque veil').toMatch(
      /\.nc-codex-detail-wrap\.nc-codex-detail-wrap--has-more-below\s*>\s*\.nc-codex-scroll-cue\s*\{[^}]*height:\s*40px/,
    );
    const genericDisabledIdx = css.indexOf('.nc-battle-action-btn:disabled');
    const fleeDisabledIdx = css.indexOf('.nc-battle-action-btn.nc-battle-action-btn--flee:disabled');
    expect(genericDisabledIdx).toBeGreaterThan(-1);
    expect(fleeDisabledIdx, '[P1-1] Boss flee disabled rule must cascade AFTER .nc-battle-action-btn:disabled').toBeGreaterThan(genericDisabledIdx);
    expect(css, 'Top-5 #4: Disabled Boss flee button uses >=4.68:1 dashed lock border #7C92BE').toMatch(
      /\.nc-battle-action-btn\.nc-battle-action-btn--flee:disabled\s*\{[^}]*border-style:\s*dashed[^}]*border-color:\s*#7C92BE/is,
    );
    expect(css, 'Top-5 #5: BaseCamp roster scroll fade extended from 22px to 32px').toMatch(
      /\.nc-basecamp-roster-scroll-cue::before\s*\{[^}]*height:\s*32px/,
    );
    const h1600x780 = extractMediaBlocks(css, /@media\s*\(\s*max-width:\s*1600px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/);
    expect(h1600x780.length).toBeGreaterThan(0);
    expect(
      h1600x780.map((b) => b.body).join('\n'),
      '[P1-2] <=1600x780 media query must override 26px baseline to 32px via .nc-basecamp-roster-col > .nc-basecamp-roster-scroll-cue::before',
    ).toMatch(/\.nc-basecamp-roster-col\s*>\s*\.nc-basecamp-roster-scroll-cue::before\s*\{[^}]*height:\s*32px/);
  });
});
