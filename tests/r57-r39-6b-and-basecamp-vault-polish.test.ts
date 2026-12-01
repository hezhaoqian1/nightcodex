import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { findForbiddenTerm } from '../src/data/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  createPreviewBaseCampView,
  type BaseCampRelicOptionView,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { RelicSynergyBadgeView, UiViewModel, VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness (tracks window/document listeners)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  const noop = (): void => {};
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
        if (prop === 'getLineDash') return () => [];
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

function matchesSelector(el: FakeElement, selector: string): boolean {
  const sel = selector.trim();
  if (sel === 'button[data-synergy-tag]') {
    return el.tagName === 'BUTTON' && typeof el.dataset.synergyTag === 'string';
  }
  if (sel === 'button[data-relic-id]') {
    return el.tagName === 'BUTTON' && typeof el.dataset.relicId === 'string';
  }
  if (sel === '[role="dialog"]') {
    return el.getAttribute('role') === 'dialog';
  }
  if (sel === '[hidden]') {
    return el.hidden === true;
  }
  if (sel === 'button:not([disabled])') {
    return el.tagName === 'BUTTON' && !el.disabled;
  }
  if (sel === '[tabindex]:not([tabindex="-1"])') {
    return el.tabIndex >= 0;
  }
  if (sel.startsWith('.')) {
    return el.classList.contains(sel.slice(1));
  }
  return el.tagName === sel.toUpperCase();
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _className = '';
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
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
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
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { capture?: boolean; passive?: boolean },
  ): void {
    const capture =
      typeof options === 'object' && options !== null ? Boolean(options.capture) : Boolean(options);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, eventInit: Record<string, unknown> = {}): void {
    const event: Record<string, unknown> = {
      type,
      target: this,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault(): void {
        this.defaultPrevented = true;
      },
      stopPropagation(): void {},
      ...eventInit,
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          event.currentTarget = cur;
          entry.listener(event);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatch('click');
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

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => matchesSelector(child, p))) found.push(child);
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

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') return createNoopCanvasCtx();
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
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

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      documentListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = documentListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) documentListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  let nextRafId = 1;
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    requestAnimationFrame(cb: FrameRequestCallback): number {
      const id = nextRafId++;
      cb(0);
      return id;
    },
    cancelAnimationFrame(): void {},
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
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    windowListeners,
    documentListeners,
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

function makeSynergyBadge(
  tag: RelicSynergyBadgeView['tag'],
  label: string,
  tier: 0 | 1 | 2,
  bonus: string,
): RelicSynergyBadgeView {
  const count = tier === 2 ? 3 : tier === 1 ? 2 : 1;
  return {
    tag,
    label,
    count,
    tier,
    nextThreshold: tier === 2 ? null : tier === 1 ? 3 : 2,
    pillLabel:
      tier === 2
        ? `❖ ${label} ${count}件·极鸣`
        : tier === 1
          ? `✦ ${label} ${count}件`
          : `${label} 1/2`,
    activeBonusSummary: tier === 0 ? '' : bonus,
    nextBonusSummary: tier === 2 ? null : `${bonus}（升阶）`,
    tooltip: `${label}共鸣（${count}件）：${bonus}`,
  };
}

function makeStartingRelicOptions(total: number, unlockedCount: number): BaseCampRelicOptionView[] {
  const out: BaseCampRelicOptionView[] = [];
  for (let i = 0; i < total; i += 1) {
    const unlocked = i < unlockedCount;
    out.push({
      id: `relic_test_${i}`,
      name: `测试古器${i + 1}`,
      upside: `全队气血上限提高 ${4 + i}%`,
      downside: `开战敌意提高 ${2 + i}`,
      unlocked,
      selected: false,
      conditionLabel: `兽谱累计入谱 ${2 + i} 种夜兽`,
      progressLabel: unlocked ? null : `1/${2 + i}`,
    });
  }
  return out;
}

// =============================================================================
// 1. [R39-6b][P2]: HUD Stale pinnedSynergyTag / hoveredSynergyTag Cleanup
// =============================================================================

describe('R57-A Item 1 ([R39-6b][P2]): HUD renderRelicSynergies stale synergy tag cleanup', () => {
  it('clears pinnedSynergyTag immediately when pinned synergy drops out while another synergy remains active, and never resurrects popover on re-activation', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    const corrode = makeSynergyBadge('corrode', '蚀渊', 1, '引爆伤 +8%');
    const bond = makeSynergyBadge('bond', '灵契', 1, '结契率 +7%');
    const corrodeApproaching = makeSynergyBadge('corrode', '蚀渊', 0, '引爆伤 +8%');

    const root = activeDom.host.findByClass('nc-hud')!;
    const popover = activeDom.host.findByClass('nc-relic-popover')!;

    try {
      // 1. Activate 2 synergies and pin 'corrode'
      hud.update({ ...baseVm, relicSynergies: [corrode, bond] });
      const corrodePill = activeDom.host
        .findAllByClass('nc-synergy-pill')
        .find((el) => el.dataset.synergyTag === 'corrode')!;
      expect(corrodePill).toBeDefined();
      corrodePill.click();

      expect(popover.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(true);
      expect(popover.textContent).toContain('蚀渊');
      expect(corrodePill.getAttribute('aria-expanded')).toBe('true');

      // 2. 'corrode' drops out (downgraded to tier 0) while 'bond' stays active (active.length === 1 > 0)
      hud.update({ ...baseVm, relicSynergies: [corrodeApproaching, bond] });
      expect(popover.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(false);
      const bondPillOnly = activeDom.host
        .findAllByClass('nc-synergy-pill')
        .find((el) => el.dataset.synergyTag === 'bond')!;
      expect(bondPillOnly.getAttribute('aria-expanded')).toBe('false');

      // 3. 'corrode' later re-activates -> stale popover MUST NOT spontaneously auto-pop!
      hud.update({ ...baseVm, relicSynergies: [corrode, bond] });
      expect(popover.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(false);
      const reactivatedCorrodePill = activeDom.host
        .findAllByClass('nc-synergy-pill')
        .find((el) => el.dataset.synergyTag === 'corrode')!;
      expect(reactivatedCorrodePill.getAttribute('aria-expanded')).toBe('false');
      expect(reactivatedCorrodePill.classList.contains('nc-synergy-pill--selected')).toBe(false);

      // 4. Explicit new click on re-activated pill works cleanly again
      reactivatedCorrodePill.click();
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('蚀渊');
    } finally {
      hud.destroy();
    }

    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.documentListeners).toHaveLength(0);
  });

  it('clears hoveredSynergyTag immediately when hovered synergy drops out while another stays active, and switches smoothly if hovered remains after pinned drops', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    const corrode = makeSynergyBadge('corrode', '蚀渊', 1, '引爆伤 +8%');
    const bond = makeSynergyBadge('bond', '灵契', 1, '结契率 +7%');
    const ember = makeSynergyBadge('ember', '残薪', 1, '灼烧伤 +10%');

    const root = activeDom.host.findByClass('nc-hud')!;
    const popover = activeDom.host.findByClass('nc-relic-popover')!;

    try {
      // A. Hover 'corrode' -> drop 'corrode' while 'bond' stays active -> closes immediately & never resurrects
      hud.update({ ...baseVm, relicSynergies: [corrode, bond] });
      const corrodePill = activeDom.host
        .findAllByClass('nc-synergy-pill')
        .find((el) => el.dataset.synergyTag === 'corrode')!;
      corrodePill.dispatch('mouseover');
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('蚀渊');

      hud.update({ ...baseVm, relicSynergies: [bond] });
      expect(popover.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(false);

      hud.update({ ...baseVm, relicSynergies: [corrode, bond] });
      expect(popover.hidden).toBe(true);
      expect(root.classList.contains('nc-hud--relic-open')).toBe(false);

      // B. Pin 'corrode' AND hover 'bond' -> drop 'corrode' while 'bond' remains -> popover transitions cleanly to 'bond'
      const pills2 = activeDom.host.findAllByClass('nc-synergy-pill');
      pills2.find((el) => el.dataset.synergyTag === 'corrode')!.click();
      pills2.find((el) => el.dataset.synergyTag === 'bond')!.dispatch('mouseover');
      expect(popover.textContent).toContain('蚀渊'); // pinned wins over hover

      hud.update({ ...baseVm, relicSynergies: [bond, ember] });
      expect(popover.hidden).toBe(false);
      expect(popover.textContent).toContain('灵契');
      const bondPillAfter = activeDom.host
        .findAllByClass('nc-synergy-pill')
        .find((el) => el.dataset.synergyTag === 'bond')!;
      expect(bondPillAfter.getAttribute('aria-expanded')).toBe('true');

      // C. Now drop 'bond' while 'ember' remains -> hover clears & popover closes; re-activating 'corrode' or 'bond' stays closed
      hud.update({ ...baseVm, relicSynergies: [ember] });
      expect(popover.hidden).toBe(true);
      hud.update({ ...baseVm, relicSynergies: [corrode, bond, ember] });
      expect(popover.hidden).toBe(true);
    } finally {
      hud.destroy();
    }

    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.documentListeners).toHaveLength(0);
  });
});

// =============================================================================
// 2. Post-R56 Top-3 #1: Base Camp Starting Relics Count & Scroll Hint
// =============================================================================

describe('R57-A Item 2 (Post-R56 Top-3 #1): Base Camp starting relics subheader unlocked/total count & scroll hint', () => {
  it('renders unlocked/total count and compact scroll hint on preview (> 6 starting relics) and toggles scroll hint cleanly at the 6-item threshold', () => {
    activeDom = installFakeDom();
    const preview = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onSelectStartingRelic: vi.fn(),
      onStartRun: vi.fn(),
    });

    try {
      // 1. Preview view (current pack has 9 starting relics > 6)
      ctrl.update(preview, { isPreview: true, reducedMotion: true });
      const previewRelics = preview.startingRelicOptions ?? [];
      expect(previewRelics.length).toBeGreaterThan(6);
      const previewUnlocked = previewRelics.filter((r) => r.unlocked).length;

      const findRelicLabel = (): FakeElement =>
        activeDom!.host
          .findAllByClass('nc-basecamp-loadout-label')
          .find((el) => el.textContent.startsWith('开局遗物'))!;

      const previewLabel = findRelicLabel();
      expect(previewLabel).toBeDefined();
      expect(previewLabel.textContent).toBe(
        `开局遗物（已解锁 ${previewUnlocked}/${previewRelics.length} · 可选 1 件 · 可下滑）`,
      );
      expect(previewLabel.title).toContain(`${previewUnlocked}/${previewRelics.length}`);
      expect(previewLabel.title).toContain('滑动');
      expect(findForbiddenTerm(previewLabel.textContent)).toBeNull();
      expect(findForbiddenTerm(previewLabel.title)).toBeNull();

      // 2. Compact list (<= 6 relics): shows unlocked/total count WITHOUT '可下滑'
      const sixView: BaseCampView = {
        ...preview,
        startingRelicOptions: makeStartingRelicOptions(6, 2),
      };
      ctrl.update(sixView, { isPreview: false, reducedMotion: true });
      const sixLabel = findRelicLabel();
      expect(sixLabel.textContent).toBe('开局遗物（已解锁 2/6 · 可选 1 件）');
      expect(sixLabel.textContent).not.toContain('可下滑');
      expect(sixLabel.title).toContain('2/6');
      expect(findForbiddenTerm(sixLabel.textContent)).toBeNull();
      expect(findForbiddenTerm(sixLabel.title)).toBeNull();

      // 3. Unlock count changes on same total (2/6 -> 3/6): signature invalidates and updates label live
      const sixUpdatedView: BaseCampView = {
        ...preview,
        startingRelicOptions: makeStartingRelicOptions(6, 3),
      };
      ctrl.update(sixUpdatedView, { isPreview: false, reducedMotion: true });
      expect(findRelicLabel().textContent).toBe('开局遗物（已解锁 3/6 · 可选 1 件）');

      // 4. Expanded 36-unlock relic list (e.g. 16 starting relics > 6): shows unlocked/total + compact scroll hint without overflowing 1 line
      const expandedView: BaseCampView = {
        ...preview,
        startingRelicOptions: makeStartingRelicOptions(16, 12),
      };
      ctrl.update(expandedView, { isPreview: false, reducedMotion: true });
      const expandedLabel = findRelicLabel();
      expect(expandedLabel.textContent).toBe('开局遗物（已解锁 12/16 · 可选 1 件 · 可下滑）');
      // 1-line budget check at 12px font inside 324px-356px left column (<= 26 full-width ems)
      const visualEmWidth = Array.from(expandedLabel.textContent).reduce(
        (sum, ch) => sum + (ch.charCodeAt(0) > 0x7f && ch !== '·' ? 1 : 0.55),
        0,
      );
      expect(visualEmWidth).toBeLessThanOrEqual(25);
      expect(expandedLabel.title).toContain('12/16');
      expect(expandedLabel.title).toContain('滑动');
      expect(findForbiddenTerm(expandedLabel.textContent)).toBeNull();
      expect(findForbiddenTerm(expandedLabel.title)).toBeNull();
    } finally {
      ctrl.destroy();
    }

    expect(activeDom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 3. Post-R56 Top-3 #3: Vault Right Card (慎启偏匣) Balanced 2-Line Upside Copy
// =============================================================================

describe('R57-A Item 3 (Post-R56 Top-3 #3): Vault right card (慎启偏匣) visual line balance', () => {
  const basePrompt: VaultPromptView = {
    vaultId: 'vault_f2_0',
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

  it('enhances skim upside copy across all 3 availability branches into balanced 2-line prose while preserving core phrases and exact downside copy', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      // 1. Default branch (common relic available)
      modal.update(basePrompt);
      const plunderUpside = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-upside')!;
      const skimCard = activeDom.host.findByClass('nc-vault-option--skim')!;
      const skimUpside = skimCard.findByClass('nc-vault-upside')!;
      const skimDownside = skimCard.findByClass('nc-vault-downside')!;

      expect(skimUpside.textContent).toContain('优先取用常品遗物（全拥则主战回血 +15%）。');
      expect(skimUpside.textContent).toContain('全程零敌意增幅，适合低血稳健探路。');
      // Balanced 2-line length: comfortably matches left card upside (>= 34 chars, <= 48 chars)
      expect(skimUpside.textContent.length).toBeGreaterThanOrEqual(plunderUpside.textContent.length);
      expect(skimUpside.textContent.length).toBeLessThanOrEqual(48);
      expect(skimDownside.textContent).toBe(
        '▼ 权衡：零敌意增幅、不惊动周边异兽，仅取偏匣常品而不启主匣稀珍；启封后宝匣即空。',
      );
      expect(findForbiddenTerm(activeDom.host.textContent)).toBeNull();

      // 2. Common exhausted, high-tier unowned
      modal.update({ ...basePrompt, hasUnownedCommonRelic: false, hasUnownedHighTierRelic: true });
      const skimCard2 = activeDom.host.findByClass('nc-vault-option--skim')!;
      const skimUpside2 = skimCard2.findByClass('nc-vault-upside')!;
      const skimDownside2 = skimCard2.findByClass('nc-vault-downside')!;
      expect(skimUpside2.textContent).toContain('常品遗物已全拥，改取未持遗物（全拥则主战回血 +15%）。');
      expect(skimUpside2.textContent).toContain('无敌意增幅');
      expect(skimUpside2.textContent.length).toBeLessThanOrEqual(48);
      expect(skimDownside2.textContent).toBe(
        '▼ 权衡：零敌意增幅、不惊动周边异兽；启封后宝匣即空。',
      );
      expect(findForbiddenTerm(activeDom.host.textContent)).toBeNull();

      // 3. All relics exhausted (fallback heal > 0 and full HP)
      modal.update({
        ...basePrompt,
        hasUnownedCommonRelic: false,
        hasUnownedHighTierRelic: false,
        skimFallbackHeal: 14,
      });
      const skimUpside3 = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-upside')!;
      expect(skimUpside3.textContent).toContain('遗物已尽收，主战回血 +15%（预计回复 +14 气血）。');
      expect(skimUpside3.textContent).toContain('全程零敌意增幅');
      expect(skimUpside3.textContent.length).toBeLessThanOrEqual(48);
      expect(findForbiddenTerm(activeDom.host.textContent)).toBeNull();

      modal.update({
        ...basePrompt,
        hasUnownedCommonRelic: false,
        hasUnownedHighTierRelic: false,
        skimFallbackHeal: 0,
      });
      const skimUpsideFullHp = activeDom.host
        .findByClass('nc-vault-option--skim')!
        .findByClass('nc-vault-upside')!;
      expect(skimUpsideFullHp.textContent).toContain('当前主战已满血');
      expect(skimUpsideFullHp.textContent).toContain('全程零敌意增幅');
      expect(findForbiddenTerm(activeDom.host.textContent)).toBeNull();
    } finally {
      modal.destroy();
    }

    expect(activeDom.windowListeners).toHaveLength(0);
  });
});

// =============================================================================
// 4. R57-A Guardrails & Static Source Hygiene
// =============================================================================

describe('R57-A Guardrails: forbidden terms, zero unseeded RNG, zero deep sim imports', () => {
  it('verifies all 4 owned files uphold Nightcodex originality, RNG, and boundary contracts', () => {
    const rootDir = path.resolve(process.cwd());
    const ownedFiles = [
      'src/ui/hud.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/vaultOfferModal.ts',
      'tests/r57-r39-6b-and-basecamp-vault-polish.test.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const src = fs.readFileSync(path.join(rootDir, rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
      expect(src, `Unseeded RNG call in ${rel}`).not.toContain('Math.' + 'random');
      expect(src, `Pure hex in ${rel}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
      // Any sim import must strictly target the public barrel `../sim/index`
      const deepSimImport = src.match(/from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/);
      expect(deepSimImport, `Deep sim import in ${rel}`).toBeNull();
    }
  });
});
