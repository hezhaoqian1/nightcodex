import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPreviewBaseCampView, type BaseCampView } from '../src/ui/baseCampView.js';
import type { MetaChronicleSummary } from '../src/save/chronicle.js';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter.js';
import { mountAltarOfferModal } from '../src/ui/altarOfferModal.js';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal.js';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal.js';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal.js';
import { mountEliteTrialModal, type EliteTrialModalView } from '../src/ui/eliteTrialModal.js';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay.js';
import { mountChronicleModal } from '../src/ui/chronicleModal.js';
import { mountCodexModal } from '../src/ui/codexModal.js';
import { mountPactReplaceModal, type PactReplaceRequest } from '../src/ui/pactReplaceModal.js';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay.js';
import type {
  AltarOfferView,
  SanctuaryPromptView,
  ShrineOfferView,
  VaultPromptView,
} from '../src/ui/viewModel.js';

/**
 * R69-B8A — Close @mon-core [16:37] R117 Strict Audit dispatches:
 * - [R117-1][P1]: Strict antisymmetric same-z modal ordering across all 8 modals
 *   (altar, sanctuary, vault, shrine, eliteTrial, baseCamp, chronicle, codex) —
 *   eliminates bidirectional keyboard deadlock on shared positive z-index (e.g. z=56 / z=85)
 *   while preserving unstyled z=0 DOM-order parity & higher-z precedence.
 * - [R117-3][P1]: pactReplaceModal.ts null/throwing ctx canvas zeroing (0 GPU backing leak),
 *   guarded .dataset/canvas writes, and open() exception rollback (0 invisible zombie modal).
 * - [R117-4][P2]: altarOfferModal.ts & settlementOverlay.ts render-throw rollback, guarded
 *   btn.setAttribute, and settlementOverlay.destroy() dual remove()/removeChild() fallback.
 */

type Listener = (event: unknown) => void;

class FakeClassList {
  private readonly tokens = new Set<string>();
  public constructor(initial = '') {
    this.setFromString(initial);
  }
  public setFromString(v: string): void {
    this.tokens.clear();
    for (const t of v.split(/\s+/)) {
      if (t.length > 0) this.tokens.add(t);
    }
  }
  public add(...items: string[]): void {
    for (const item of items) if (item.length > 0) this.tokens.add(item);
  }
  public remove(...items: string[]): void {
    for (const item of items) this.tokens.delete(item);
  }
  public toggle(item: string, force?: boolean): boolean {
    if (force === undefined) {
      if (this.tokens.has(item)) {
        this.tokens.delete(item);
        return false;
      }
      this.tokens.add(item);
      return true;
    }
    if (force) this.tokens.add(item);
    else this.tokens.delete(item);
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
  public position = 'fixed';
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
  public transform = '';
  public setProperty(_k: string, _v: string): void {}
  public removeProperty(_k: string): void {}
}

class FakeElement {
  public readonly tagName: string;
  public readonly nodeType = 1;
  public readonly classList = new FakeClassList();
  public readonly style = new FakeStyle();
  public dataset: Record<string, string> = {};
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly listeners = new Map<string, Listener[]>();
  public parentNode: FakeElement | null = null;
  public isConnected = true;
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public value = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public clientWidth = 0;
  public scrollWidth = 0;
  private _textContent = '';
  public readonly ownerDocument: FakeDocument;

  public constructor(tag: string, ownerDoc: FakeDocument) {
    this.tagName = tag.toUpperCase();
    this.ownerDocument = ownerDoc;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
  }

  public get className(): string {
    return this.classList.toString();
  }
  public set className(v: string) {
    this.classList.setFromString(v);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._textContent = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get firstChild(): FakeElement | null {
    return this.children[0] ?? null;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      try {
        this.dataset[camel] = value;
      } catch {
        // Allow tests to define throwing dataset getters while setAttribute still records attributes.
      }
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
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
    this.ownerDocument.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = null;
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
    if (s === '[hidden]') return this.hidden || this.attributes.has('hidden');
    if (s === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (s.includes(':not([disabled])')) {
      if (this.disabled) return false;
      const base = s.replace(/:not\(\[disabled\]\)/g, '').trim();
      return this.matchesSelector(base);
    }
    if (s.startsWith('.')) return this.classList.contains(s.slice(1));
    if (s.startsWith('button[')) {
      if (this.tagName !== 'BUTTON') return false;
      const m = /^button\[([^\]]+)\]$/.exec(s);
      if (!m) return false;
      const attr = m[1]!;
      if (this.attributes.has(attr)) return true;
      if (attr.startsWith('data-')) {
        const camel = attr.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
        try {
          return this.dataset[camel] !== undefined;
        } catch {
          return false;
        }
      }
      return false;
    }
    if (s === '[tabindex]:not([tabindex="-1"])') {
      return this.attributes.has('tabindex') && this.getAttribute('tabindex') !== '-1';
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

  public getContext(_type: string): Record<string, unknown> | null {
    if (this.ownerDocument.canvasContextMode === 'null') {
      return null;
    }
    if (this.ownerDocument.canvasContextMode === 'throw') {
      throw new Error('getContext 2d unavailable');
    }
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
  public canvasContextMode: 'ok' | 'null' | 'throw' = 'ok';
  public onCreateElement: ((el: FakeElement) => void) | null = null;

  public constructor() {
    this.documentElement = new FakeElement('html', this);
    this.body = new FakeElement('body', this);
    this.documentElement.appendChild(this.body);
  }

  public createElement(tag: string): FakeElement {
    const el = new FakeElement(tag, this);
    this.onCreateElement?.(el);
    return el;
  }

  public querySelectorAll(sel: string): FakeElement[] {
    return this.body.querySelectorAll(sel);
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
}

interface KeyEventStub {
  readonly type: 'keydown';
  readonly key: string;
  readonly code: string;
  readonly target: unknown;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  defaultPrevented: boolean;
  preventDefault(): void;
  stopPropagation(): void;
  stopImmediatePropagation(): void;
}

interface FakeEnv {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly dispatchWindowKeyDown: (opts: { key: string; code: string; target?: unknown; shiftKey?: boolean }) => KeyEventStub;
  readonly cleanup: () => void;
}

function installFakeDom(classZIndexMap?: Readonly<Record<string, string>>): FakeEnv {
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const winListeners = new Map<string, Listener[]>();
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
    requestAnimationFrame(_cb: FrameRequestCallback): number {
      return 1;
    },
    cancelAnimationFrame(_id: number): void {},
    getComputedStyle(el: unknown): CSSStyleDeclaration {
      const fakeEl = el as FakeElement | null;
      let z = fakeEl?.style.zIndex ?? '';
      if ((!z || z === 'auto') && fakeEl && classZIndexMap) {
        for (const [cls, mapped] of Object.entries(classZIndexMap)) {
          if (fakeEl.classList.contains(cls)) {
            z = mapped;
            break;
          }
        }
      }
      return {
        display: fakeEl?.style.display || 'block',
        visibility: fakeEl?.style.visibility || 'visible',
        position: fakeEl?.style.position || 'fixed',
        zIndex: z || 'auto',
      } as CSSStyleDeclaration;
    },
  };

  (globalThis as Record<string, unknown>).document = doc;
  (globalThis as Record<string, unknown>).window = fakeWindow;

  const dispatchWindowKeyDown = (opts: { key: string; code: string; target?: unknown; shiftKey?: boolean }): KeyEventStub => {
    let stopped = false;
    const ev: KeyEventStub = {
      type: 'keydown',
      key: opts.key,
      code: opts.code,
      target: opts.target ?? doc.activeElement ?? doc.body,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: Boolean(opts.shiftKey),
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {
        stopped = true;
      },
    };
    const list = winListeners.get('keydown') ?? [];
    for (const fn of [...list]) {
      if (stopped) break;
      fn(ev);
    }
    return ev;
  };

  const cleanup = (): void => {
    (globalThis as Record<string, unknown>).document = prevDoc;
    (globalThis as Record<string, unknown>).window = prevWin;
  };

  return { doc, host, dispatchWindowKeyDown, cleanup };
}

let activeEnv: FakeEnv | null = null;
afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
  vi.restoreAllMocks();
});

function makeAltarOffer(overrides?: Partial<AltarOfferView>): AltarOfferView {
  return {
    altarId: 'altar_r117',
    floor: 2,
    kind: 'charge_pact',
    hpCostPct: 20,
    livingCount: 3,
    totalHpSacrificed: 36,
    anyClampedToOneHp: false,
    blessingHeadline: '全队本局初始充能 +1（合计 +3）。',
    blessingDetail: '首回合额外护盾 +15%。',
    memberPreviews: [
      { name: '烛烬兽', currentHp: 80, maxHp: 100, hpLoss: 16, hpAfter: 64 },
    ],
    ...overrides,
  };
}

function makeVaultOffer(): VaultPromptView {
  return {
    vaultId: 'vault_r117',
    floor: 2,
    floorHostility: 0,
    plunderHostilityAfter: 8,
    alertRadius: 4,
    nearbyAlertableCount: 0,
    hasUnownedHighTierRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 40,
    skimFallbackHeal: 18,
  };
}

function makeSanctuaryOffer(): SanctuaryPromptView {
  return {
    sanctuaryId: 'sanc_r117',
    floor: 2,
    floorHostility: 2,
    livingCount: 3,
    faintedCount: 0,
    partyCount: 3,
    kindleLivingHealPct: 45,
    kindleRevivePct: 50,
    kindleHostilityDelta: 4,
    kindleTotalHeal: 66,
    meditateHostilityRelief: 2,
    meditateActualHostilityDelta: -2,
    meditateLivingHealPct: 20,
    meditateTotalHeal: 30,
    meditateChargeGain: 1,
  };
}

function makeShrineOffer(): ShrineOfferView {
  return {
    shrineId: 'shrine_r117',
    options: [
      {
        id: 'ember_tongs',
        name: '焦铁火钳',
        category: 'combat',
        active: true,
        charges: null,
        upside: '伤害 +18%',
        downside: '最大气血 -8%',
        synergyTags: [{ tag: 'ember', label: '薪火' }],
      },
    ],
  };
}

function makeEliteTrialOffer(): EliteTrialModalView {
  return {
    eliteTrialId: 'trial_r117',
    floor: 2,
    kind: 'iron_gauntlet',
    rewardKind: 'rare_relic',
    title: '铁壁试炼',
    subtitle: '连续迎战精锐敌兽',
    rewardHeadline: '稀有遗物 ×1',
    modifierHeadline: '敌意 +6',
    floorHostility: 2,
  };
}

function makeChronicleSummary(): MetaChronicleSummary {
  return {
    totalRuns: 3,
    totalVictories: 1,
    winRateBp: 3333,
    bestFloor: 5,
    bestWinStreak: 1,
    currentBestStreak: 1,
    fastestVictoryTurns: 120,
    clearedDifficultyCount: 1,
    totalDifficultyCount: 3,
    difficulties: [],
    recentRuns: [],
  };
}

function makePactRequest(): PactReplaceRequest {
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

describe('[R69-B8A] 1. @mon-core [R117-1][P1] Strict antisymmetric same-z modal ordering (zero bidirectional keyboard deadlock)', () => {
  it('breaks mutual keyboard deadlock on shared z=56 explore modals (altar+vault, sanctuary+shrine, eliteTrial+altar)', () => {
    activeEnv = installFakeDom({
      'nc-altar-backdrop': '56',
      'nc-vault-backdrop': '56',
      'nc-sanctuary-backdrop': '56',
      'nc-shrine-backdrop': '56',
      'nc-elite-trial-backdrop': '56',
    });
    const { host, dispatchWindowKeyDown } = activeEnv;

    // Pair A: Altar (i=0, z=56) + Vault (i=1, z=56)
    const altarChoices: string[] = [];
    const vaultChoices: string[] = [];
    const altar = mountAltarOfferModal(host as unknown as HTMLElement, {
      onChoose: (c) => altarChoices.push(c),
    });
    const vault = mountVaultOfferModal(host as unknown as HTMLElement, {
      onChoose: (c) => vaultChoices.push(c),
    });
    try {
      altar.update(makeAltarOffer());
      vault.update(makeVaultOffer());

      // Focus inside earlier same-z modal (Altar) -> Escape MUST go to Altar (NOT deadlocked!) while Vault yields
      const altarBtn = host.findByClass('nc-altar-option--offer')!;
      altarBtn.focus();
      const evAltar = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: altarBtn });
      expect(evAltar.defaultPrevented, 'Earlier focused z=56 Altar must NOT deadlock against later z=56 Vault').toBe(true);
      expect(altarChoices).toEqual(['leave']);
      expect(vaultChoices).toEqual([]);

      // Re-open Altar, focus inside later same-z Vault -> Escape goes to Vault while Altar yields
      altar.update(makeAltarOffer());
      const vaultBtn = host.findByClass('nc-vault-option--plunder')!;
      vaultBtn.focus();
      const evVault = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: vaultBtn });
      expect(evVault.defaultPrevented).toBe(true);
      expect(vaultChoices).toEqual(['leave']);
      expect(altarChoices).toEqual(['leave']);
    } finally {
      altar.destroy();
      vault.destroy();
    }

    // Pair B: Sanctuary (i=0, z=56) + Shrine (i=1, z=56) + EliteTrial (i=2, z=56)
    const sancChoices: string[] = [];
    const shrineSkipped: number[] = [];
    const trialChoices: string[] = [];
    const sanc = mountSanctuaryModal(host as unknown as HTMLElement, {
      onChoose: (c) => sancChoices.push(c),
    });
    const shrine = mountShrineOfferModal(host as unknown as HTMLElement, {
      onPick: () => {},
      onSkip: () => shrineSkipped.push(1),
    });
    const trial = mountEliteTrialModal(host as unknown as HTMLElement, {
      onChoose: (c) => trialChoices.push(c),
    });
    try {
      sanc.update(makeSanctuaryOffer());
      shrine.update(makeShrineOffer());
      trial.update(makeEliteTrialOffer());

      // Focus inside Sanctuary (i=0, z=56) -> Sanctuary handles Escape uniquely (0 deadlock, Shrine & EliteTrial yield)
      const sancBtn = host.findByClass('nc-sanctuary-card')!;
      sancBtn.focus();
      const evSanc = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: sancBtn });
      expect(evSanc.defaultPrevented).toBe(true);
      expect(sancChoices).toEqual(['leave']);
      expect(shrineSkipped).toEqual([]);
      expect(trialChoices).toEqual([]);

      // Focus inside middle Shrine (i=1, z=56) -> Shrine handles Escape uniquely while EliteTrial yields
      const shrineBtn = host.findByClass('nc-shrine-card')!;
      shrineBtn.focus();
      const evShrine = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: shrineBtn });
      expect(evShrine.defaultPrevented).toBe(true);
      expect(shrineSkipped).toEqual([1]);
      expect(trialChoices).toEqual([]);

      // Focus inside EliteTrial (i=2, z=56) -> EliteTrial handles Escape cleanly
      const trialBtn = host.findByClass('nc-elite-trial-option')!;
      trialBtn.focus();
      const evTrial = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: trialBtn });
      expect(evTrial.defaultPrevented).toBe(true);
      expect(trialChoices).toEqual(['leave']);
    } finally {
      sanc.destroy();
      shrine.destroy();
      trial.destroy();
    }
  });

  it('breaks mutual keyboard deadlock on shared positive z=85 (baseCamp + chronicle + codex) and keeps z=0 unstyled DOM-order parity', () => {
    activeEnv = installFakeDom({
      'nc-basecamp-backdrop': '85',
      'nc-chronicle-backdrop': '85',
      'nc-codex-backdrop': '85',
    });
    const { doc, host, dispatchWindowKeyDown } = activeEnv;
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const baseCampView: BaseCampView = createPreviewBaseCampView();

    const baseCampCodexOpens: number[] = [];
    const chronicleCloses: number[] = [];
    const codexCloses: number[] = [];
    const baseCamp = mountBaseCampOverlay(host as unknown as HTMLElement, {
      onStartRun: () => {},
      onOpenCodex: () => baseCampCodexOpens.push(1),
    });
    const chronicle = mountChronicleModal(host as unknown as HTMLElement, {
      onClose: () => {
        chronicleCloses.push(1);
      },
    });
    const codex = mountCodexModal(host as unknown as HTMLElement, () => {
      codexCloses.push(1);
    }, { persistSkipState: false });

    try {
      baseCamp.update(baseCampView);
      chronicle.open(makeChronicleSummary());
      codex.open(snap.codex);

      // 1. Focus inside Chronicle (i=1, z=85) while Codex (i=2, z=85) is also open:
      //    Chronicle MUST handle Escape uniquely (not deadlocked!) while BaseCamp & Codex yield.
      const chronCloseBtn = host.findByClass('nc-chronicle-close-btn')!;
      chronCloseBtn.focus();
      const evChron = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: chronCloseBtn });
      expect(evChron.defaultPrevented, 'Focused z=85 Chronicle must NOT deadlock against z=85 Codex').toBe(true);
      expect(chronicleCloses).toEqual([1]);
      expect(codexCloses).toEqual([]);

      // 2. Focus inside BaseCamp (i=0, z=85) while Codex (i=2, z=85) is open:
      //    Tab MUST stay handled by BaseCamp (not deadlocked!) while Codex yields.
      const baseCampBtn = host.findByClass('nc-basecamp-start-btn')!;
      baseCampBtn.focus();
      const evKeyC = dispatchWindowKeyDown({ key: 'c', code: 'KeyC', target: baseCampBtn });
      expect(evKeyC.defaultPrevented, 'Focused z=85 BaseCamp must NOT deadlock against z=85 Codex').toBe(true);
      expect(baseCampCodexOpens).toEqual([1]);
      expect(codexCloses).toEqual([]);

      // 3. Unstyled z=0 parity (Batch 8J 65639cb5): when both BaseCamp & Chronicle have z=0,
      //    later-DOM Chronicle wins Escape even if focus stayed in BaseCamp (0 deadlock).
      const bcBackdrop = host.findByClass('nc-basecamp-backdrop')!;
      const chrBackdrop = host.findByClass('nc-chronicle-backdrop')!;
      const cdxBackdrop = host.findByClass('nc-codex-backdrop')!;
      codex.close();
      bcBackdrop.style.zIndex = '0';
      chrBackdrop.style.zIndex = '0';
      cdxBackdrop.style.zIndex = '0';
      chronicle.open(makeChronicleSummary());
      baseCampBtn.focus();
      const evUnstyled = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', target: baseCampBtn });
      expect(evUnstyled.defaultPrevented).toBe(true);
      expect(chronicle.isOpen()).toBe(false);
      expect(doc.activeElement).not.toBeNull();
    } finally {
      codex.destroy();
      chronicle.destroy();
      baseCamp.destroy();
    }
  });
});

describe('[R69-B8A] 2. @mon-core [R117-3][P1] pactReplaceModal null-ctx zeroing, guarded dataset/canvas & open() rollback', () => {
  it('zeroes canvas width/height when getContext(2d) returns null or throws, and survives throwing dataset', () => {
    activeEnv = installFakeDom();
    const { doc, host } = activeEnv;
    doc.canvasContextMode = 'null';

    const confirmed: number[] = [];
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: (_t, slotIndex) => confirmed.push(slotIndex),
      onCancel: () => {},
    });

    try {
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      // Every canvas inside pactReplaceModal MUST be zeroed (0x0) when ctx === null
      const canvases = host.querySelectorAll('canvas');
      expect(canvases.length).toBeGreaterThan(0);
      for (const c of canvases) {
        expect(c.width, 'Canvas width must be reset to 0 when getContext(2d) returns null').toBe(0);
        expect(c.height, 'Canvas height must be reset to 0 when getContext(2d) returns null').toBe(0);
      }

      // Throwing getContext('2d') ALSO zeroes canvases and does not crash open()
      modal.close();
      doc.canvasContextMode = 'throw';
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      for (const c of host.querySelectorAll('canvas')) {
        expect(c.width).toBe(0);
        expect(c.height).toBe(0);
      }

      // Throwing dataset getter on newly created slot buttons, diff rows, AND guidanceNoteEl falls back cleanly on open() AND close()
      modal.close();
      doc.canvasContextMode = 'ok';
      const guidanceNote = host.findByClass('nc-pact-replace-guidance')!;
      Object.defineProperty(guidanceNote, 'dataset', {
        configurable: true,
        get() {
          throw new Error('restricted guidance dataset');
        },
      });
      doc.onCreateElement = (el) => {
        if (el.tagName === 'BUTTON' || el.tagName === 'DIV') {
          Object.defineProperty(el, 'dataset', {
            configurable: true,
            get() {
              throw new Error('restricted dataset');
            },
          });
        }
      };
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(guidanceNote.getAttribute('data-guidance-tone')).toBe('new-species');
      expect(guidanceNote.classList.contains('nc-pact-replace-guidance--new-species')).toBe(true);
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const realBtns = slotsGrid.querySelectorAll('button[data-slot-index]');
      expect(realBtns.length).toBeGreaterThanOrEqual(2);
      slotsGrid.dispatchEvent({ type: 'click', target: realBtns[1]! });
      expect(confirmed).toEqual([1]);
      // [R119-B8A P2-1]: closeInternal() must remove data-guidance-tone & tone classes via setDatasetSafe even when .dataset throws
      expect(guidanceNote.getAttribute('data-guidance-tone')).toBeNull();
      expect(guidanceNote.classList.contains('nc-pact-replace-guidance--new-species')).toBe(false);
      expect(guidanceNote.classList.contains('nc-pact-replace-guidance--general')).toBe(false);
    } finally {
      doc.onCreateElement = null;
      modal.destroy();
    }
  });

  it('rolls back openState, lastRenderSignature, and backdrop.hidden if renderSlots throws (zero invisible zombie modal)', () => {
    activeEnv = installFakeDom();
    const { host, dispatchWindowKeyDown } = activeEnv;
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: () => {},
      onCancel: () => {},
    });

    try {
      const slotsGrid = host.findByClass('nc-pact-replace-slots')!;
      const backdrop = host.findByClass('nc-pact-replace-backdrop')!;
      const origReplace = slotsGrid.replaceChildren.bind(slotsGrid);
      slotsGrid.replaceChildren = () => {
        throw new Error('simulated DOM render failure');
      };

      expect(() => modal.open(makePactRequest())).toThrow('simulated DOM render failure');
      expect(modal.isOpen(), 'Failed open() must roll back openState to false').toBe(false);
      expect(backdrop.hidden, 'Failed open() must keep backdrop.hidden = true').toBe(true);
      const escEv = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escEv.defaultPrevented, 'Rolled-back modal must NOT swallow window Escape').toBe(false);

      // Subsequent open() with identical request recovers cleanly (lastRenderSignature was rolled back!)
      slotsGrid.replaceChildren = origReplace;
      expect(() => modal.open(makePactRequest())).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

describe('[R69-B8A] 3. @mon-core [R117-4][P2] altarOfferModal & settlementOverlay rollback + dual destroy removal', () => {
  it('altarOfferModal survives throwing btn.setAttribute on blocked offer and rolls back cleanly on render throw', () => {
    activeEnv = installFakeDom();
    const { doc, host, dispatchWindowKeyDown } = activeEnv;
    const modal = mountAltarOfferModal(host as unknown as HTMLElement, { onChoose: () => {} });

    try {
      // 1. Throwing setAttribute on blocked offer button does not crash update()
      doc.onCreateElement = (el) => {
        if (el.tagName === 'BUTTON') {
          el.setAttribute = () => {
            throw new Error('hostile setAttribute');
          };
        }
      };
      expect(() =>
        modal.update(makeAltarOffer({ offerBlockedReason: '全队仅剩 1 血不可献祭' })),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      modal.update(null);
      doc.onCreateElement = null;

      // 2. Render throw during initial update() rolls back openState & backdrop.hidden
      const optionsWrap = host.findByClass('nc-altar-options')!;
      const backdrop = host.findByClass('nc-altar-backdrop')!;
      const origReplace = optionsWrap.replaceChildren.bind(optionsWrap);
      optionsWrap.replaceChildren = () => {
        throw new Error('altar render failure');
      };

      expect(() => modal.update(makeAltarOffer())).toThrow('altar render failure');
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      const escEv = dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
      expect(escEv.defaultPrevented).toBe(false);

      // Identical offer opens cleanly once DOM recovers
      optionsWrap.replaceChildren = origReplace;
      expect(() => modal.update(makeAltarOffer())).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
      expect(optionsWrap.children.length).toBe(2);

      // [R119-B8A P2-2]: wasOpen refresh throw must ALSO clear optionsWrap so stale dead buttons never remain attached
      let throwOnOpen = true;
      let hiddenVal = backdrop.hidden;
      Object.defineProperty(backdrop, 'hidden', {
        configurable: true,
        get() {
          return hiddenVal;
        },
        set(v: boolean) {
          if (!v && throwOnOpen) {
            throw new Error('backdrop show failure');
          }
          hiddenVal = v;
        },
      });
      backdrop.hidden = true;
      expect(() => modal.update(makeAltarOffer({ floor: 3 }))).toThrow('backdrop show failure');
      expect(modal.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);
      expect(optionsWrap.children.length, 'Failed altar update() rollback must clear stale option nodes').toBe(0);
      throwOnOpen = false;
      expect(() => modal.update(makeAltarOffer({ floor: 3 }))).not.toThrow();
      expect(modal.isOpen()).toBe(true);
      expect(optionsWrap.children.length).toBe(2);
    } finally {
      doc.onCreateElement = null;
      modal.destroy();
    }
  });

  it('settlementOverlay rolls back openState, timers & canvases on render throw and falls back to parentNode.removeChild when backdrop.remove throws or no-ops', () => {
    vi.useFakeTimers();
    activeEnv = installFakeDom();
    const { host, dispatchWindowKeyDown } = activeEnv;
    const snap = createPreviewViewModelSource('settlement').getSnapshot();
    const settlement = {
      ...snap.settlement!,
      newlyBoundBeasts: [
        { speciesId: 'corrode_moss_turtle', name: '冷苔龟', clan: 'corrode' as const, element: 'water' as const },
      ],
    };

    const cardReveals: number[] = [];
    const unlockHighlights: number[] = [];
    const overlay = mountSettlementOverlay(host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
      onOpenCodex: () => {},
      onCardReveal: (idx) => cardReveals.push(idx),
      onUnlockHighlight: (count) => unlockHighlights.push(count),
    });

    try {
      const backdrop = host.findByClass('nc-settlement-backdrop')!;

      // 1. Mid/late render throw (on backdrop.hidden = false after canvases & reveal timers were scheduled)
      //    rolls back openState, clears revealTimers & zeroes boundCanvases, and keeps backdrop hidden.
      let throwOnShow = true;
      let hiddenVal = true;
      Object.defineProperty(backdrop, 'hidden', {
        configurable: true,
        get() {
          return hiddenVal;
        },
        set(v: boolean) {
          if (!v && throwOnShow) {
            throw new Error('settlement show failure');
          }
          hiddenVal = v;
        },
      });
      const createdCanvases: FakeElement[] = [];
      activeEnv.doc.onCreateElement = (el) => {
        if (el.tagName === 'CANVAS') {
          createdCanvases.push(el);
        }
      };

      expect(() => overlay.update(settlement, snap.codex, false, { reducedMotion: false })).toThrow(
        'settlement show failure',
      );
      expect(overlay.isOpen(), 'Failed settlement update() must roll back openState to false').toBe(false);
      expect(backdrop.hidden, 'Failed settlement update() must keep backdrop.hidden = true').toBe(true);
      expect(createdCanvases.length).toBeGreaterThan(0);
      for (const c of createdCanvases) {
        expect(c.width, 'Rolled-back settlement must zero bound canvas width').toBe(0);
        expect(c.height, 'Rolled-back settlement must zero bound canvas height').toBe(0);
      }

      // Advance fake timers: cleared revealTimers must NOT fire any card reveal / unlock highlight
      vi.advanceTimersByTime(5000);
      expect(cardReveals).toEqual([]);
      expect(unlockHighlights).toEqual([]);

      // Rolled-back overlay must NOT intercept Tab / Shift+Tab (the actual key settlementOverlay traps)
      const tabRolledBack = dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(tabRolledBack.defaultPrevented, 'Rolled-back settlement overlay must NOT intercept Shift+Tab').toBe(false);

      // Recovery: identical payload succeeds after DOM recovers (signatures were rolled back!) and traps Shift+Tab on first button
      throwOnShow = false;
      activeEnv.doc.onCreateElement = null;
      expect(() => overlay.update(settlement, snap.codex, false, { reducedMotion: true })).not.toThrow();
      expect(overlay.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
      const tabOpen = dispatchWindowKeyDown({ key: 'Tab', code: 'Tab', shiftKey: true });
      expect(tabOpen.defaultPrevented, 'Recovered open settlement overlay must trap Shift+Tab wrap').toBe(true);

      // 2. destroy() falls back to parentNode.removeChild when backdrop.remove() throws
      backdrop.remove = () => {
        throw new Error('hostile remove()');
      };
      expect(backdrop.parentNode).toBe(host);
      expect(() => overlay.destroy()).not.toThrow();
      expect(
        backdrop.parentNode,
        'settlementOverlay.destroy() must detach backdrop via parentNode.removeChild when backdrop.remove() throws',
      ).toBeNull();
    } finally {
      activeEnv.doc.onCreateElement = null;
      overlay.destroy();
      vi.useRealTimers();
    }

    // 3. destroy() also falls back to parentNode.removeChild when backdrop.remove() is a silent no-op
    const overlay2 = mountSettlementOverlay(host as unknown as HTMLElement, {
      onRestartRun: () => {},
    });
    const backdrop2 = host.findByClass('nc-settlement-backdrop')!;
    backdrop2.remove = () => {
      // Silent no-op stub leaving backdrop attached
    };
    expect(backdrop2.parentNode).toBe(host);
    overlay2.destroy();
    expect(backdrop2.parentNode).toBeNull();
  });
});
