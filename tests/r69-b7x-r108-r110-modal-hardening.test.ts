/**
 * R69-B7X Regression & Hardening Suite (RED-FIRST) closing ALL R108 strict audit findings
 * (`a5cfe149`: P1-1, P1-2, P1-3, P2-1, P2-2) + `@mon-core [R110-2][P1]`:
 *
 * 1. R108 [P1-1]: Zero Write->Sync-Read `getComputedStyle` reflow on close/destroy across
 *    `eliteTrialModal`, `sanctuaryModal`, `shrineOfferModal`, and `vaultOfferModal`
 *    (hoist `!isDocumentRootElement(target) && isElementVisible(target)` before DOM writes).
 * 2. R108 [P1-2]: `pactReplaceModal` capture-phase `keydown` honors `isEditableEventTarget`
 *    (`<input>`, `<textarea>`, `<select>`, `[contenteditable="true"]` & descendants).
 * 3. @mon-core [R110-2][P1]: `pactReplaceModal.findAncestorButtonWithAttr` never accepts
 *    detached hop-0 buttons (`parentNode === null`) or outer ancestor buttons wrapping `slotsGrid`.
 * 4. R108 [P2-2]: `pactReplaceModal.isStaticPositionIgnoringZIndex` skips `getComputedStyle`
 *    when inline `position` / parent `display` are explicit non-CSS-wide values.
 * 5. R108 [P1-3]: `chronicleModal` & `altarOfferModal` scan `document` first (catching sibling
 *    portals even when `activeElement === document.body`) and properly handle nested
 *    `lca === other` / `lca === dialog` relations including negative relative `z-index`.
 * 6. R108 [P2-1]: All 4 exploration modals (`eliteTrial`, `sanctuary`, `shrineOffer`, `vaultOffer`)
 *    handle CSS-wide keywords (`inherit`/`initial`/`unset`/`revert`/`revert-layer`) in
 *    `isStaticNonFlexGridItem` and respect negative relative `z-index` for nested dialogs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mountEliteTrialModal, type EliteTrialModalView } from '../src/ui/eliteTrialModal';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { mountAltarOfferModal, type AltarOfferModalView } from '../src/ui/altarOfferModal';
import type {
  SanctuaryPromptView,
  ShrineOfferView,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';
import type { MetaChronicleSummary } from '../src/save/chronicle';

const REPO_ROOT = process.cwd();

interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
  readonly capture: boolean;
}

class FakeClassList {
  private readonly tokens = new Set<string>();

  public add(...items: string[]): void {
    for (const item of items) {
      if (item.trim().length > 0) this.tokens.add(item.trim());
    }
  }

  public remove(...items: string[]): void {
    for (const item of items) {
      this.tokens.delete(item.trim());
    }
  }

  public toggle(token: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(token)) {
        this.tokens.delete(token);
        return false;
      }
      this.tokens.add(token);
      return true;
    }
    if (force) {
      this.tokens.add(token);
      return true;
    }
    this.tokens.delete(token);
    return false;
  }

  public contains(token: string): boolean {
    return this.tokens.has(token);
  }

  public setFromString(raw: string): void {
    this.tokens.clear();
    for (const part of raw.split(/\s+/)) {
      if (part.length > 0) this.tokens.add(part);
    }
  }

  public toString(): string {
    return [...this.tokens].join(' ');
  }
}

interface FakeDomHooks {
  onDomWrite?: (op: string, el: FakeElement) => void;
}

class FakeElement {
  public readonly nodeType = 1;
  public readonly tagName: string;
  public readonly classList = new FakeClassList();
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public parentNode: FakeElement | null = null;
  public disabled = false;
  public type = '';
  public title = '';
  public textContent = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public computedStyle: Record<string, string> = {
    display: 'block',
    visibility: 'visible',
    position: 'static',
    zIndex: 'auto',
  };
  public focusCalls = 0;
  private hiddenVal = false;
  private readonly domRef: { activeElement: FakeElement | null; body: FakeElement; hooks: FakeDomHooks };

  constructor(
    tag: string,
    domRef: { activeElement: FakeElement | null; body: FakeElement; hooks: FakeDomHooks },
  ) {
    this.tagName = tag.toUpperCase();
    this.domRef = domRef;
  }

  public get hidden(): boolean {
    return this.hiddenVal;
  }

  public set hidden(v: boolean) {
    if (this.hiddenVal !== Boolean(v)) {
      this.domRef.hooks.onDomWrite?.(`hidden=${Boolean(v)}`, this);
    }
    this.hiddenVal = Boolean(v);
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    let hops = 0;
    while (cur !== null && hops < 64) {
      if (cur === this.domRef.body) return true;
      cur = cur.parentNode;
      hops += 1;
    }
    return false;
  }

  public get className(): string {
    return this.classList.toString();
  }

  public set className(value: string) {
    this.classList.setFromString(value);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public appendChild(child: FakeElement): FakeElement {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): FakeElement {
    this.domRef.hooks.onDomWrite?.('removeChild', this);
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public remove(): void {
    this.domRef.hooks.onDomWrite?.('remove', this);
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.domRef.hooks.onDomWrite?.('replaceChildren', this);
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public contains(node: unknown): boolean {
    let cur = node as FakeElement | null;
    let hops = 0;
    while (cur && hops < 64) {
      if (cur === this) return true;
      cur = cur.parentNode;
      hops += 1;
    }
    return false;
  }

  public matches(selector: string): boolean {
    if (selector === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (selector === '[hidden]') return this.hidden || this.getAttribute('hidden') !== null;
    if (selector === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && (this.dataset.slotIndex !== undefined || this.getAttribute('data-slot-index') !== null);
    }
    if (selector.includes('contenteditable')) {
      const attr = this.getAttribute('contenteditable');
      return attr !== null && attr.toLowerCase() !== 'false';
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    let hops = 0;
    while (cur !== null && hops < 64) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
      hops += 1;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(type: string, ev: unknown = {}): void {
    for (const entry of [...this.listeners]) {
      if (entry.type === type) entry.listener(ev);
    }
  }

  public focus(): void {
    this.focusCalls += 1;
    this.domRef.activeElement = this;
  }

  public blur(): void {
    if (this.domRef.activeElement === this) {
      this.domRef.activeElement = this.domRef.body;
    }
  }

  public getContext(): Record<string, unknown> {
    return {
      save() {},
      restore() {},
      scale() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clip() {},
      translate() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      drawImage() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    };
  }
}

interface InstalledFakeDom {
  readonly docEl: FakeElement;
  readonly body: FakeElement;
  readonly host: FakeElement;
  readonly hooks: FakeDomHooks;
  readonly computedStyleLog: Array<{ readonly el: unknown; readonly afterWrite: boolean }>;
  setActive(el: FakeElement | null): void;
  getActive(): FakeElement | null;
  markWritePhase(written: boolean): void;
  resetLogs(): void;
  createEl(tag: string): FakeElement;
  dispatchKeyDown(opts: {
    readonly code: string;
    readonly key: string;
    readonly target?: unknown;
  }): { readonly defaultPrevented: boolean };
  restore(): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

let activeDom: InstalledFakeDom | null = null;

function installFakeDom(): InstalledFakeDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  let wroteDom = false;
  const hooks: FakeDomHooks = {
    onDomWrite() {
      wroteDom = true;
    },
  };
  const domRef = { activeElement: null as FakeElement | null, body: null as unknown as FakeElement, hooks };
  const docEl = new FakeElement('html', domRef);
  const body = new FakeElement('body', domRef);
  domRef.body = body;
  docEl.appendChild(body);
  const host = new FakeElement('div', domRef);
  body.appendChild(host);
  domRef.activeElement = body;

  const computedStyleLog: Array<{ readonly el: unknown; readonly afterWrite: boolean }> = [];
  const winListeners: ListenerEntry[] = [];

  const doc = {
    documentElement: docEl,
    body,
    get activeElement(): FakeElement | null {
      return domRef.activeElement;
    },
    createElement: (tag: string) => new FakeElement(tag, domRef),
    querySelectorAll: (sel: string) => docEl.querySelectorAll(sel),
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      winListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false) {
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle(el: unknown) {
      computedStyleLog.push({ el, afterWrite: wroteDom });
      if (el instanceof FakeElement) {
        return el.computedStyle;
      }
      return { display: 'block', visibility: 'visible', position: 'static', zIndex: 'auto' };
    },
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    docEl,
    body,
    host,
    hooks,
    computedStyleLog,
    setActive(el) {
      domRef.activeElement = el;
    },
    getActive() {
      return domRef.activeElement;
    },
    markWritePhase(written) {
      wroteDom = written;
    },
    resetLogs() {
      wroteDom = false;
      computedStyleLog.length = 0;
    },
    createEl(tag) {
      return new FakeElement(tag, domRef);
    },
    dispatchKeyDown({ code, key, target }) {
      const ev = {
        code,
        key,
        target: target ?? domRef.activeElement ?? body,
        defaultPrevented: false,
        repeat: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
        isComposing: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
        stopPropagation() {},
        stopImmediatePropagation() {},
      };
      for (const entry of [...winListeners]) {
        if (entry.type === 'keydown') {
          entry.listener(ev);
        }
      }
      return { defaultPrevented: ev.defaultPrevented };
    },
    restore() {
      for (const k of DOM_KEYS) {
        const desc = saved.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete (globalThis as Record<string, unknown>)[k];
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fixture Builders
// =============================================================================

function makeEliteTrialView(): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_f1',
    floor: 1,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    title: '铁壁试炼',
    subtitle: '高风险挑战',
    rewardDetail: '必得稀有双刃遗物',
  };
}

function makeSanctuaryView(): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanc_f1',
    floor: 1,
    floorHostility: 12,
    livingCount: 3,
    faintedCount: 0,
    partyCount: 3,
    kindleLivingHealPct: 35,
    kindleRevivePct: 35,
    kindleHostilityDelta: 8,
    kindleTotalHeal: 45,
    meditateHostilityRelief: 10,
    meditateActualHostilityDelta: -10,
    meditateLivingHealPct: 15,
    meditateTotalHeal: 20,
    meditateChargeGain: 1,
  };
}

function makeShrineView(): ShrineOfferView {
  return {
    shrineId: 'shrine_f1',
    source: 'shrine',
    options: [
      {
        id: 'relic_a',
        name: '青铜残灯',
        category: 'combat',
        charges: null,
        active: true,
        synergyTags: [],
        upside: '首回合护盾 +10',
        downside: '敌方首攻 +5%',
      },
    ],
  };
}

function makeVaultView(): VaultPromptView {
  return {
    vaultId: 'vault_f1',
    floor: 1,
    floorHostility: 10,
    plunderHostilityAfter: 18,
    alertRadius: 6,
    nearbyAlertableCount: 1,
    hasUnownedHighTierRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 30,
    skimFallbackHeal: 15,
  };
}

function makeAltarView(): AltarOfferModalView {
  return {
    altarId: 'altar_f1',
    floor: 1,
    kind: 'vitality_pact',
    hpCostPct: 15,
    livingCount: 3,
    totalHpSacrificed: 40,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 83, maxHp: 86, hpLoss: 17, hpAfter: 66 },
    ],
    blessingHeadline: '全队攻击 +18%',
    blessingDetail: '立下血契获得持续增益',
  };
}

function makeChronicleView(): MetaChronicleSummary {
  return {
    totalRuns: 3,
    totalVictories: 2,
    winRateBp: 6666,
    bestFloor: 5,
    bestWinStreak: 2,
    currentBestStreak: 1,
    fastestVictoryTurns: 28,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties: [
      {
        difficulty: 'standard',
        unlocked: true,
        cleared: true,
        runs: 2,
        victories: 2,
        winRateBp: 10000,
        currentStreak: 2,
        bestStreak: 2,
        bestFloor: 5,
        fastestVictoryTurns: 28,
      },
    ],
    recentRuns: [],
  };
}

function makePactRequest(): PactReplaceRequest {
  const unit: UnitView = {
    instanceId: 'u1',
    speciesId: 'corrode_moss',
    name: '苔蚀兽',
    clan: 'corrode',
    element: 'wood',
    side: 'ally',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 40,
    maxHp: 60,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 1,
    maxCharge: 3,
    statuses: [],
    affixes: [],
  };
  return {
    targetIndex: 0,
    targetName: '幽铃兽',
    targetSpeciesId: 'echo_ocarina',
    targetClan: 'echo',
    targetElement: 'metal',
    targetAlreadyInCodex: false,
    chancePct: 43,
    recommendedSlotIndex: 1,
    slots: [
      { slotIndex: 0, unit: { ...unit, instanceId: 'u0', row: 'front', isActive: true }, isLivingActive: true, isRecommended: false },
      { slotIndex: 1, unit, isLivingActive: false, isRecommended: true },
      { slotIndex: 2, unit: { ...unit, instanceId: 'u2', name: '碑印兽' }, isLivingActive: false, isRecommended: false },
    ],
  };
}

// =============================================================================
// 1. R108 [P1-1]: Zero Write->Sync-Read `getComputedStyle` on Close & Destroy
// =============================================================================

describe('R69-B7X [R108 P1-1]: Zero post-write getComputedStyle forced reflow on close/destroy across all 4 exploration modals', () => {
  const modalFactories = [
    {
      name: 'eliteTrialModal',
      mount: (host: FakeElement) => {
        const ctrl = mountEliteTrialModal(host as unknown as HTMLElement, {
          onChoose: vi.fn(),
        });
        return {
          open: () => ctrl.update(makeEliteTrialView()),
          close: () => ctrl.update(null),
          destroy: () => ctrl.destroy(),
        };
      },
    },
    {
      name: 'sanctuaryModal',
      mount: (host: FakeElement) => {
        const ctrl = mountSanctuaryModal(host as unknown as HTMLElement, {
          onChoose: vi.fn(),
        });
        return {
          open: () => ctrl.update(makeSanctuaryView()),
          close: () => ctrl.update(null),
          destroy: () => ctrl.destroy(),
        };
      },
    },
    {
      name: 'shrineOfferModal',
      mount: (host: FakeElement) => {
        const ctrl = mountShrineOfferModal(host as unknown as HTMLElement, {
          onPick: vi.fn(),
          onSkip: vi.fn(),
        });
        return {
          open: () => ctrl.update(makeShrineView()),
          close: () => ctrl.update(null),
          destroy: () => ctrl.destroy(),
        };
      },
    },
    {
      name: 'vaultOfferModal',
      mount: (host: FakeElement) => {
        const ctrl = mountVaultOfferModal(host as unknown as HTMLElement, {
          onChoose: vi.fn(),
        });
        return {
          open: () => ctrl.update(makeVaultView()),
          close: () => ctrl.update(null),
          destroy: () => ctrl.destroy(),
        };
      },
    },
  ] as const;

  for (const spec of modalFactories) {
    it(`${spec.name}: performs 0 getComputedStyle reads after DOM writes during close() and destroy() while still guarding hidden openers`, () => {
      activeDom = installFakeDom();
      const opener = activeDom.createEl('button');
      activeDom.host.appendChild(opener);
      opener.focus();

      const modal = spec.mount(activeDom.host);
      try {
        modal.open();
        activeDom.resetLogs();

        // 1. Close via update(null) -> restores visible opener with 0 post-write getComputedStyle
        modal.close();
        const postWriteOnClose = activeDom.computedStyleLog.filter((e) => e.afterWrite);
        expect(
          postWriteOnClose.length,
          `${spec.name} close() must not call getComputedStyle after DOM writes`,
        ).toBe(0);
        expect(activeDom.getActive()).toBe(opener);

        // 2. Re-open, hide opener via computed display:none, then destroy() -> skips restore AND 0 post-write getComputedStyle
        modal.open();
        opener.computedStyle = { ...opener.computedStyle, display: 'none' };
        activeDom.resetLogs();
        modal.destroy();
        const postWriteOnDestroy = activeDom.computedStyleLog.filter((e) => e.afterWrite);
        expect(
          postWriteOnDestroy.length,
          `${spec.name} destroy() must not call getComputedStyle after DOM writes`,
        ).toBe(0);
        expect(activeDom.getActive()).not.toBe(opener);
      } finally {
        modal.destroy();
      }
    });
  }
});

// =============================================================================
// 2. R108 [P1-2], @mon-core [R110-2][P1], and R108 [P2-2] on `pactReplaceModal`
// =============================================================================

describe('R69-B7X: pactReplaceModal editable guard (R108 P1-2), boundary walk guard (R110-2 P1), and static fast-path (R108 P2-2)', () => {
  it('R108 [P1-2]: ignores capture-phase hotkeys when target is input/textarea/select/contenteditable', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const onCancel = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel,
      onUiSound: vi.fn(),
    });
    try {
      modal.open(makePactRequest());

      const input = activeDom.createEl('input');
      const textarea = activeDom.createEl('textarea');
      const select = activeDom.createEl('select');
      const editableHost = activeDom.createEl('div');
      editableHost.setAttribute('contenteditable', 'true');
      const editableChild = activeDom.createEl('span');
      editableHost.appendChild(editableChild);
      activeDom.body.appendChild(input);
      activeDom.body.appendChild(textarea);
      activeDom.body.appendChild(select);
      activeDom.body.appendChild(editableHost);

      const targets = [input, textarea, select, editableHost, editableChild];
      const keys = [
        { code: 'Digit2', key: '2' },
        { code: 'Digit0', key: '0' },
        { code: 'KeyP', key: 'p' },
        { code: 'Enter', key: 'Enter' },
        { code: 'Escape', key: 'Escape' },
      ];

      for (const target of targets) {
        activeDom.setActive(target);
        for (const k of keys) {
          const res = activeDom.dispatchKeyDown({ ...k, target });
          expect(res.defaultPrevented, `must not intercept ${k.code} on ${target.tagName}`).toBe(false);
        }
      }
      expect(onSelectSlot).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      expect(modal.isOpen()).toBe(true);
    } finally {
      modal.destroy();
    }
  });

  it('@mon-core [R110-2][P1]: rejects detached hop-0 stale slot buttons and outer ancestor buttons wrapping slotsGrid', () => {
    activeDom = installFakeDom();
    const onSelectSlot = vi.fn();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot,
      onCancel: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      modal.open(makePactRequest());
      const slotsGrid = activeDom.host.findByClass('nc-pact-replace-slots')!;

      // 1. Detached stale button (parentNode === null) dispatched as direct click target (hop 0)
      const detachedBtn = activeDom.createEl('button');
      detachedBtn.dataset.slotIndex = '1';
      detachedBtn.setAttribute('data-slot-index', '1');
      slotsGrid.dispatchEvent('click', { target: detachedBtn });
      expect(onSelectSlot, 'detached hop-0 stale button must not trigger confirmSlot').not.toHaveBeenCalled();

      // 2. Outer ancestor button wrapping slotsGrid dispatched as direct click target (hop 0)
      const outerBtn = activeDom.createEl('button');
      outerBtn.dataset.slotIndex = '2';
      outerBtn.setAttribute('data-slot-index', '2');
      const origParent = slotsGrid.parentNode;
      slotsGrid.parentNode = outerBtn;
      slotsGrid.dispatchEvent('click', { target: outerBtn });
      expect(onSelectSlot, 'outer ancestor button wrapping slotsGrid must not trigger confirmSlot').not.toHaveBeenCalled();
      slotsGrid.parentNode = origParent;

      // 3. Legitimate child span inside real slot button inside slotsGrid STILL confirms slot 1
      const realSlots = slotsGrid.children;
      const innerSpan = activeDom.createEl('span');
      realSlots[1]!.appendChild(innerSpan);
      slotsGrid.dispatchEvent('click', { target: innerSpan });
      expect(onSelectSlot).toHaveBeenCalledTimes(1);
      expect(onSelectSlot).toHaveBeenCalledWith(0, 1);
    } finally {
      modal.destroy();
    }
  });

  it('R108 [P2-2]: skips getComputedStyle when inline position and parent display are explicit non-CSS-wide values', () => {
    activeDom = installFakeDom();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
      onUiSound: vi.fn(),
    });
    try {
      // Explicit inline fixed higher dialog (z=90) — isStaticPositionIgnoringZIndex must NOT call getComputedStyle on el
      const higher = activeDom.createEl('div');
      higher.setAttribute('role', 'dialog');
      higher.style.position = 'fixed';
      higher.style.zIndex = '90';
      activeDom.host.appendChild(higher);

      const modalCard = activeDom.host.findByClass('nc-pact-replace-card')!;
      modalCard.style.position = 'fixed';
      modalCard.style.zIndex = '50';

      activeDom.resetLogs();
      modal.open(makePactRequest());
      // inspectVisibleDialogZIndex checks computed display/visibility once per node,
      // while getEffectiveZIndex(card) with explicit inline zIndex & position MUST NOT call getComputedStyle on card!
      const cardComputedCalls = activeDom.computedStyleLog.filter((e) => e.el === modalCard);
      expect(
        cardComputedCalls.length,
        'explicit inline position:fixed + zIndex:50 must skip getComputedStyle on self card',
      ).toBe(0);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 3. R108 [P1-3]: `chronicleModal` & `altarOfferModal` document-level portals & nested dialogs
// =============================================================================

describe('R69-B7X [R108 P1-3]: chronicleModal & altarOfferModal detect sibling document portals and nested ancestor dialogs', () => {
  it('chronicleModal detects higher document portal when activeElement is body and handles nested dialogs (normal & z=-1)', () => {
    activeDom = installFakeDom();
    const onClose = vi.fn();
    const modalContainer = activeDom.createEl('div');
    const portalContainer = activeDom.createEl('div');
    activeDom.body.appendChild(modalContainer);
    activeDom.body.appendChild(portalContainer);

    const chronicle = mountChronicleModal(modalContainer as unknown as HTMLElement, { onClose });
    try {
      const portalDialog = activeDom.createEl('div');
      portalDialog.setAttribute('role', 'dialog');
      portalDialog.style.position = 'fixed';
      portalDialog.style.zIndex = '95';
      portalContainer.appendChild(portalDialog);

      const chronicleCard = modalContainer.findByClass('nc-chronicle-card')!;
      chronicleCard.style.position = 'fixed';
      chronicleCard.style.zIndex = '85';

      activeDom.setActive(activeDom.body);
      chronicle.open(makeChronicleView());
      expect(activeDom.getActive(), 'must not steal focus under higher document portal').toBe(activeDom.body);

      const escUnderPortal = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
      expect(escUnderPortal.defaultPrevented, 'must yield Escape to higher document portal').toBe(false);
      expect(onClose).not.toHaveBeenCalled();

      // Hide portal, wrap chronicle inside an outer [role="dialog"] (lca === outer) with focus inside outer
      portalDialog.hidden = true;
      const outerDialog = activeDom.createEl('div');
      outerDialog.setAttribute('role', 'dialog');
      const outerBtn = activeDom.createEl('button');
      outerDialog.appendChild(outerBtn);
      activeDom.body.appendChild(outerDialog);
      outerDialog.appendChild(modalContainer);
      chronicleCard.style.zIndex = '';
      activeDom.setActive(outerBtn);

      const escNestedTop = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape', target: outerBtn });
      expect(escNestedTop.defaultPrevented, 'innermost nested chronicleModal must handle Escape').toBe(true);
      expect(onClose).toHaveBeenCalledTimes(1);

      // Re-open with z-index: -1 (painted behind outer parent) -> must yield Escape
      chronicle.open(makeChronicleView());
      chronicleCard.style.position = 'relative';
      chronicleCard.style.zIndex = '-1';
      activeDom.setActive(outerBtn);
      const escNestedBehind = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape', target: outerBtn });
      expect(escNestedBehind.defaultPrevented, 'z-index:-1 child dialog must yield Escape to outer parent').toBe(false);
    } finally {
      chronicle.destroy();
    }
  });

  it('altarOfferModal detects higher document portal when activeElement is body and handles nested dialogs (normal & z=-1)', () => {
    activeDom = installFakeDom();
    const onLeave = vi.fn();
    const modalContainer = activeDom.createEl('div');
    const portalContainer = activeDom.createEl('div');
    activeDom.body.appendChild(modalContainer);
    activeDom.body.appendChild(portalContainer);

    const altar = mountAltarOfferModal(modalContainer as unknown as HTMLElement, {
      onChoose: onLeave,
    });
    try {
      const portalDialog = activeDom.createEl('div');
      portalDialog.setAttribute('role', 'dialog');
      portalDialog.style.position = 'fixed';
      portalDialog.style.zIndex = '95';
      portalContainer.appendChild(portalDialog);

      const altarCard = modalContainer.querySelectorAll('[role="dialog"]')[0]!;
      altarCard.style.position = 'fixed';
      altarCard.style.zIndex = '60';

      activeDom.setActive(activeDom.body);
      altar.update(makeAltarView());
      expect(activeDom.getActive(), 'altarOfferModal must not steal focus under higher document portal').toBe(activeDom.body);

      const escUnderPortal = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
      expect(escUnderPortal.defaultPrevented, 'altarOfferModal must yield Escape to higher document portal').toBe(false);
      expect(onLeave).not.toHaveBeenCalled();

      // Nest altar inside an outer [role="dialog"] with focus on outer button -> inner altar still handles Escape
      portalDialog.hidden = true;
      const outerDialog = activeDom.createEl('div');
      outerDialog.setAttribute('role', 'dialog');
      const outerBtn = activeDom.createEl('button');
      outerDialog.appendChild(outerBtn);
      activeDom.body.appendChild(outerDialog);
      outerDialog.appendChild(modalContainer);
      altarCard.style.zIndex = '';
      activeDom.setActive(outerBtn);

      const escNestedTop = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape', target: outerBtn });
      expect(escNestedTop.defaultPrevented, 'innermost nested altarOfferModal must handle Escape').toBe(true);
      expect(onLeave).toHaveBeenCalledTimes(1);

      // Re-open with z-index: -1 painted behind outer parent -> yields Escape
      altar.update(makeAltarView());
      altarCard.style.position = 'relative';
      altarCard.style.zIndex = '-1';
      activeDom.setActive(outerBtn);
      const escNestedBehind = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape', target: outerBtn });
      expect(escNestedBehind.defaultPrevented, 'z-index:-1 child altarOfferModal must yield to outer parent').toBe(false);
    } finally {
      altar.destroy();
    }
  });
});

// =============================================================================
// 4. R108 [P2-1]: CSS-wide keywords & negative-z nested dialogs across 4 exploration modals
// =============================================================================

describe('R69-B7X [R108 P2-1]: CSS-wide keywords & negative-z nested dialogs across eliteTrial/sanctuary/shrineOffer/vaultOffer', () => {
  const modalSpecs = [
    {
      name: 'eliteTrialModal',
      mount: (host: FakeElement, onCancel: () => void) => {
        const ctrl = mountEliteTrialModal(host as unknown as HTMLElement, {
          onChoose: onCancel,
        });
        return {
          open: () => ctrl.update(makeEliteTrialView()),
          destroy: () => ctrl.destroy(),
          dialogEl: () => host.querySelectorAll('[role="dialog"]')[0]!,
        };
      },
    },
    {
      name: 'sanctuaryModal',
      mount: (host: FakeElement, onCancel: () => void) => {
        const ctrl = mountSanctuaryModal(host as unknown as HTMLElement, {
          onChoose: onCancel,
        });
        return {
          open: () => ctrl.update(makeSanctuaryView()),
          destroy: () => ctrl.destroy(),
          dialogEl: () => host.querySelectorAll('[role="dialog"]')[0]!,
        };
      },
    },
    {
      name: 'shrineOfferModal',
      mount: (host: FakeElement, onCancel: () => void) => {
        const ctrl = mountShrineOfferModal(host as unknown as HTMLElement, {
          onPick: vi.fn(),
          onSkip: onCancel,
        });
        return {
          open: () => ctrl.update(makeShrineView()),
          destroy: () => ctrl.destroy(),
          dialogEl: () => host.querySelectorAll('[role="dialog"]')[0]!,
        };
      },
    },
    {
      name: 'vaultOfferModal',
      mount: (host: FakeElement, onCancel: () => void) => {
        const ctrl = mountVaultOfferModal(host as unknown as HTMLElement, {
          onChoose: onCancel,
        });
        return {
          open: () => ctrl.update(makeVaultView()),
          destroy: () => ctrl.destroy(),
          dialogEl: () => host.querySelectorAll('[role="dialog"]')[0]!,
        };
      },
    },
  ] as const;

  for (const spec of modalSpecs) {
    it(`${spec.name}: ignores z-index on inline position:initial (computed static), honors flex-inherited parent, and respects negative-z nested child`, () => {
      activeDom = installFakeDom();
      const onCancel = vi.fn();
      // Place fake static sibling BEFORE modal so equal-z order does not mask it
      const fakeHigher = activeDom.createEl('div');
      fakeHigher.setAttribute('role', 'dialog');
      fakeHigher.style.position = 'initial';
      fakeHigher.style.zIndex = '999';
      fakeHigher.computedStyle = { display: 'block', visibility: 'visible', position: 'static', zIndex: '999' };
      activeDom.host.appendChild(fakeHigher);

      const modal = spec.mount(activeDom.host, onCancel);
      try {
        const selfDialog = activeDom.host.querySelectorAll('[role="dialog"]')[1]!;
        selfDialog.style.position = 'fixed';
        selfDialog.style.zIndex = '50';

        // 1. position: initial (computed static) under block parent -> z=999 MUST be ignored -> modal handles Escape
        modal.open();
        const esc1 = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
        expect(esc1.defaultPrevented, `${spec.name}: position:initial static z=999 must be ignored`).toBe(true);
        expect(onCancel).toHaveBeenCalledTimes(1);

        // 2. Parent has style.display = 'inherit' resolving to computed 'flex' -> z=999 MUST be honored -> yields Escape
        activeDom.host.style.display = 'inherit';
        activeDom.host.computedStyle = { ...activeDom.host.computedStyle, display: 'flex' };
        modal.open();
        const esc2 = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
        expect(esc2.defaultPrevented, `${spec.name}: flex-inherited parent must honor static child z=999`).toBe(false);
        expect(onCancel).toHaveBeenCalledTimes(1);

        // 3. Hide sibling; add nested child [role="dialog"] inside self with z-index: -1 -> MUST NOT block self Escape
        fakeHigher.hidden = true;
        activeDom.host.style.display = '';
        const behindChild = activeDom.createEl('div');
        behindChild.setAttribute('role', 'dialog');
        behindChild.style.position = 'relative';
        behindChild.style.zIndex = '-1';
        selfDialog.appendChild(behindChild);

        const esc3 = activeDom.dispatchKeyDown({ code: 'Escape', key: 'Escape' });
        expect(esc3.defaultPrevented, `${spec.name}: z-index:-1 nested child must not block self Escape`).toBe(true);
        expect(onCancel).toHaveBeenCalledTimes(2);
      } finally {
        modal.destroy();
      }
    });
  }
});

// =============================================================================
// 5. Hard Source Hygiene Redlines
// =============================================================================

describe('R69-B7X Redlines: zero forbidden patterns across all 7 hardened modals', () => {
  it('maintains zero any/suppression/innerHTML/Math.random/JSON.stringify/star & zero instanceof HTMLElement in pactReplaceModal', () => {
    const tsIgnore = '@' + 'ts-ignore';
    const eslintDisable = 'eslint-' + 'disable';
    const star = '\u2605';
    const files = [
      'src/ui/eliteTrialModal.ts',
      'src/ui/sanctuaryModal.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/vaultOfferModal.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/chronicleModal.ts',
      'src/ui/altarOfferModal.ts',
      'tests/r69-b7x-r108-r110-modal-hardening.test.ts',
    ];
    for (const rel of files) {
      const raw = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
      const code = raw.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
      expect(code, `explicit any in ${rel}`).not.toMatch(/:\s*any\b|\bas\s+any\b/);
      expect(raw, `ts suppression in ${rel}`).not.toContain(tsIgnore);
      expect(raw, `lint suppression in ${rel}`).not.toContain(eslintDisable);
      expect(raw, `Western star in ${rel}`).not.toContain(star);
      if (rel.startsWith('src/')) {
        expect(code, `innerHTML in ${rel}`).not.toContain('.innerHTML');
        expect(code, `Math.random in ${rel}`).not.toContain('Math.random');
        expect(code, `JSON.stringify in ${rel}`).not.toContain('JSON.stringify');
      }
      if (rel === 'src/ui/pactReplaceModal.ts') {
        expect(code).not.toMatch(/\binstanceof\s+HTMLElement\b/);
        expect(code).not.toMatch(/\binstanceof\s+HTMLButtonElement\b/);
      }
    }
  });
});
