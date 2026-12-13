import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM Harness (throws on innerHTML to enforce XSS safety)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public title = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, false);
      }
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get innerHTML(): string {
    return '';
  }

  public set innerHTML(_value: string) {
    throw new Error('XSS redline violation: innerHTML assignment is forbidden');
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

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    this.listeners.push({ type, listener, capture });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    options?: boolean | { readonly capture?: boolean },
  ): void {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

const GLOBAL_KEYS = ['document', 'window', 'Node', 'Element', 'HTMLElement', 'HTMLButtonElement'] as const;

function installFakeDom() {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const host = new FakeElement('div');
  const winListeners: ListenerEntry[] = [];

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    querySelectorAll(): FakeElement[] {
      return [];
    },
  };

  const fakeWindow = {
    devicePixelRatio: 1,
    addEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      winListeners.push({ type, listener, capture });
    },
    removeEventListener(
      type: string,
      listener: (event: unknown) => void,
      options?: boolean | { readonly capture?: boolean },
    ) {
      const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
      const idx = winListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === capture,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  return {
    host,
    winListeners,
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else delete (globalThis as Record<string, unknown>)[k];
      }
    },
  };
}

let activeDom: ReturnType<typeof installFakeDom> | null = null;

afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

function makeUnit(overrides: Partial<UnitView>): UnitView {
  return {
    instanceId: 'u_1',
    speciesId: 'corrode_moss',
    name: '苔蚀兽',
    side: 'ally',
    row: 'back',
    clan: 'corrode',
    element: 'wood',
    hp: 60,
    maxHp: 80,
    shield: 0,
    charge: 1,
    maxCharge: 3,
    weakness: 0,
    hostility: 0,
    isActive: false,
    isBoss: false,
    affixes: [],
    statuses: [],
    ...overrides,
  };
}

function makeSlot(
  slotIndex: number,
  unit: UnitView,
  opts?: { readonly isLivingActive?: boolean; readonly isRecommended?: boolean },
): PactReplaceSlotOption {
  return {
    slotIndex,
    unit,
    isLivingActive: opts?.isLivingActive ?? false,
    isRecommended: opts?.isRecommended ?? false,
  };
}

// =============================================================================
// Contrast Helpers (WCAG 2.1 AA >= 4.5:1)
// =============================================================================

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function relLuminance([r, g, b]: Rgb): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * lin[0]! + 0.7152 * lin[1]! + 0.0722 * lin[2]!;
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relLuminance(a);
  const l2 = relLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

describe('M5-C Slice C6 — Full-Party [P] Pact Replace Modal Tactical Coverage & Clan Diff', () => {
  it('renders element coverage and clan synergy diff chips on selectable bench slots, omits them on locked living-active slot, and mirrors summary in aria-label', () => {
    activeDom = installFakeDom();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      // Squad: Slot 0 (living active, corrode/wood), Slot 1 (bench, seal/earth), Slot 2 (bench, seal/wood)
      // Target: corrode / water ->
      //  - Slot 0: living active -> NO .nc-pact-replace-diff
      //  - Slot 1 (seal/earth -> corrode/water): gains water (▲ 补水行), loses unique earth (▼ 失唯一土行), forges corrode×2 (▲ 凑蚀渊×2), breaks seal×2 (▼ 断刻印×2)
      //  - Slot 2 (seal/wood -> corrode/water): gains water (▲ 补水行), wood is duplicated (2->1) so NO unique-element loss, forges corrode×2 (▲ 凑蚀渊×2), breaks seal×2 (▼ 断刻印×2)
      const req: PactReplaceRequest = {
        targetIndex: 0,
        targetName: '浊潮兽',
        targetSpeciesId: 'corrode_mire',
        targetClan: 'corrode',
        targetElement: 'water',
        chancePct: 72,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'u0', name: '苔蚀兽', clan: 'corrode', element: 'wood', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'u1', name: '碑印兽', clan: 'seal', element: 'earth' })),
          makeSlot(2, makeUnit({ instanceId: 'u2', name: '林印兽', clan: 'seal', element: 'wood' }), {
            isRecommended: true,
          }),
        ],
        recommendedSlotIndex: 2,
      };

      modal.open(req);
      const cards = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(cards).toHaveLength(3);

      // Slot 0 (living active) MUST NOT render tactical diff row
      expect(cards[0]!.findByClass('nc-pact-replace-diff')).toBeNull();

      // Slot 1: unique earth lost + water gained + corrode×2 forged + seal×2 broken
      const diff1 = cards[1]!.findByClass('nc-pact-replace-diff');
      expect(diff1, 'Expected .nc-pact-replace-diff on bench slot 1').not.toBeNull();
      expect(diff1!.dataset.section).toBe('tactical-diff');
      const chips1 = diff1!.findAllByClass('nc-pact-replace-diff-chip');
      const texts1 = chips1.map((c) => c.textContent);
      expect(texts1).toContain('▲ 补水行');
      expect(texts1).toContain('▼ 失唯一土行');
      expect(texts1).toContain('▲ 凑蚀渊×2');
      expect(texts1).toContain('▼ 断刻印×2');
      expect(chips1.find((c) => c.textContent === '▲ 补水行')!.classList.contains('nc-pact-replace-diff-chip--positive')).toBe(true);
      expect(chips1.find((c) => c.textContent === '▼ 失唯一土行')!.classList.contains('nc-pact-replace-diff-chip--warn')).toBe(true);
      expect(chips1.find((c) => c.textContent === '▲ 凑蚀渊×2')!.classList.contains('nc-pact-replace-diff-chip--positive')).toBe(true);
      expect(chips1.find((c) => c.textContent === '▼ 断刻印×2')!.classList.contains('nc-pact-replace-diff-chip--warn')).toBe(true);
      for (const chip of chips1) {
        expect(chip.title.trim().length).toBeGreaterThan(0);
        expect(findForbiddenTerm(chip.textContent)).toBeNull();
        expect(findForbiddenTerm(chip.title)).toBeNull();
      }
      const aria1 = cards[1]!.getAttribute('aria-label') ?? '';
      expect(aria1).toContain('▲ 补水行');
      expect(aria1).toContain('▼ 失唯一土行');
      expect(aria1).toContain('▲ 凑蚀渊×2');
      expect(aria1).toContain('▼ 断刻印×2');

      // Slot 2: duplicate wood replaced by water -> gains water WITHOUT losing unique wood
      const diff2 = cards[2]!.findByClass('nc-pact-replace-diff')!;
      const texts2 = diff2.findAllByClass('nc-pact-replace-diff-chip').map((c) => c.textContent);
      expect(texts2).toContain('▲ 补水行');
      expect(texts2.some((t) => t.includes('失唯一'))).toBe(false);
      expect(texts2).toContain('▲ 凑蚀渊×2');
      expect(texts2).toContain('▼ 断刻印×2');

      // Redlines across rendered text
      const fullText = activeDom.host.textContent;
      expect(fullText).not.toContain('★');
      expect(fullText).not.toContain('⚠');
      expect(fullText).not.toContain('掉血');
      expect(findForbiddenTerm(fullText)).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('handles same-element retention, duplicate-to-covered element swap, 3->2 clan stepdown, 2->2 clan retention, and 1->1 same-clan omission', () => {
    activeDom = installFakeDom();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      // Case A: 3-of-a-kind echo squad (metal, metal, fire); target is ember / metal
      //  - Slot 1 (echo/metal -> ember/metal): same element (◇ 保持金行) + clan 3->2 tradeoff (◆ 降幽鸣×3→2)
      //  - Slot 2 (echo/fire -> ember/metal): unique fire lost (▼ 失唯一火行), metal already covered so NO ▲ 补金行 + clan 3->2 (◆ 降幽鸣×3→2)
      modal.open({
        targetIndex: 0,
        targetName: '炽铁兽',
        targetClan: 'ember',
        targetElement: 'metal',
        chancePct: 60,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'a0', name: '鸣甲兽', clan: 'echo', element: 'metal', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'a1', name: '鸣锋兽', clan: 'echo', element: 'metal' })),
          makeSlot(2, makeUnit({ instanceId: 'a2', name: '鸣焰兽', clan: 'echo', element: 'fire' })),
        ],
      });
      const cardsA = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const chipsA1 = cardsA[1]!.findByClass('nc-pact-replace-diff')!.findAllByClass('nc-pact-replace-diff-chip');
      expect(chipsA1.map((c) => c.textContent)).toEqual(['◇ 保持金行', '◆ 降幽鸣×3→2']);
      expect(chipsA1[0]!.classList.contains('nc-pact-replace-diff-chip--neutral')).toBe(true);
      expect(chipsA1[1]!.classList.contains('nc-pact-replace-diff-chip--tradeoff')).toBe(true);

      const chipsA2 = cardsA[2]!.findByClass('nc-pact-replace-diff')!.findAllByClass('nc-pact-replace-diff-chip');
      expect(chipsA2.map((c) => c.textContent)).toEqual(['▼ 失唯一火行', '◆ 降幽鸣×3→2']);

      // Case B: duplicate-to-already-covered swap & clan retention vs 1->1 same-clan omission
      // Squad: Slot 0 (ember/fire, active), Slot 1 (seal/water), Slot 2 (seal/water); target is seal / fire
      //  - Slot 1 (seal/water -> seal/fire): water is duplicated (2->1) AND fire is already covered -> ◇ 换火行（不失覆盖）, clan same & count>=2 -> ◇ 保刻印×2
      modal.open({
        targetIndex: 0,
        targetName: '赤印兽',
        targetClan: 'seal',
        targetElement: 'fire',
        chancePct: 68,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'b0', name: '烬兽', clan: 'ember', element: 'fire', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'b1', name: '汐印兽', clan: 'seal', element: 'water' })),
          makeSlot(2, makeUnit({ instanceId: 'b2', name: '泉印兽', clan: 'seal', element: 'water' })),
        ],
      });
      const cardsB = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const textsB1 = cardsB[1]!.findByClass('nc-pact-replace-diff')!
        .findAllByClass('nc-pact-replace-diff-chip')
        .map((c) => c.textContent);
      expect(textsB1).toEqual(['◇ 换火行（不失覆盖）', '◇ 保刻印×2']);

      // Case C: 1->1 same-clan replacement omits clan chip cleanly; 2->3 clan upgrade renders ▲ 凑...×3
      // Squad: Slot 0 (corrode/metal), Slot 1 (ember/wood), Slot 2 (corrode/fire); target is ember / water
      //  - Slot 1 (ember/wood -> ember/water): ember count=1 same clan -> NO clan chip; only ▲ 补水行 + ▼ 失唯一木行
      //  - Slot 2 (corrode/fire -> ember/water): wait, swap target to corrode/water -> Slot 1 upgrades corrode 2->3!
      modal.open({
        targetIndex: 0,
        targetName: '渊潮兽',
        targetClan: 'corrode',
        targetElement: 'water',
        chancePct: 65,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'c0', name: '铁蚀兽', clan: 'corrode', element: 'metal', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'c1', name: '木烬兽', clan: 'ember', element: 'wood' })),
          makeSlot(2, makeUnit({ instanceId: 'c2', name: '焰蚀兽', clan: 'corrode', element: 'fire' })),
        ],
      });
      const cardsC = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const textsC1 = cardsC[1]!.findByClass('nc-pact-replace-diff')!
        .findAllByClass('nc-pact-replace-diff-chip')
        .map((c) => c.textContent);
      expect(textsC1).toEqual(['▲ 补水行', '▼ 失唯一木行', '▲ 凑蚀渊×3']);

      // 1->1 same-clan omission check (target ember / fire replacing sole ember / fire slot 1)
      modal.open({
        targetIndex: 0,
        targetName: '赤烬兽',
        targetClan: 'ember',
        targetElement: 'fire',
        chancePct: 65,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'd0', name: '铁蚀兽', clan: 'corrode', element: 'metal', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'd1', name: '火烬兽', clan: 'ember', element: 'fire' })),
          makeSlot(2, makeUnit({ instanceId: 'd2', name: '木印兽', clan: 'seal', element: 'wood' })),
        ],
      });
      const cardsD = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const textsD1 = cardsD[1]!.findByClass('nc-pact-replace-diff')!
        .findAllByClass('nc-pact-replace-diff-chip')
        .map((c) => c.textContent);
      expect(textsD1).toEqual(['◇ 保持火行']);
    } finally {
      modal.destroy();
    }
  });

  it('resolves target clan & element from targetSpeciesId fallback when explicit fields are omitted, and degrades safely on missing/malformed inputs', () => {
    activeDom = installFakeDom();
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });
    try {
      // Fallback via targetSpeciesId ('corrode_moss' -> clan: corrode, element: wood)
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: 'corrode_moss',
        chancePct: 55,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'e0', name: '碑印兽', clan: 'seal', element: 'earth', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'e1', name: '鸣水兽', clan: 'echo', element: 'water' })),
          makeSlot(2, makeUnit({ instanceId: 'e2', name: '烬火兽', clan: 'ember', element: 'fire' })),
        ],
      });
      const cardsFallback = activeDom.host.findAllByClass('nc-pact-replace-slot');
      const fallbackTexts = cardsFallback[1]!
        .findByClass('nc-pact-replace-diff')!
        .findAllByClass('nc-pact-replace-diff-chip')
        .map((c) => c.textContent);
      expect(fallbackTexts).toContain('▲ 补木行');
      expect(fallbackTexts).toContain('▼ 失唯一水行');
      // Audit 4f88159d [P2 #4]: speciesPreview fallback ALSO populates header badge & target sprite
      const metaBadge = activeDom.host.findByClass('nc-pact-replace-target-meta')!;
      const spriteCanvas = activeDom.host.findByClass('nc-pact-replace-target-sprite')!;
      expect(metaBadge.hidden).toBe(false);
      expect(metaBadge.textContent).toBe('蚀渊族 · 木行');
      expect(spriteCanvas.hidden).toBe(false);

      // Padded targetSpeciesId ('  corrode_moss  ') matches ◆ 同名推荐 badge & fainted bench warn tooltip notes 已力竭
      modal.open({
        targetIndex: 0,
        targetName: '苔蚀兽',
        targetSpeciesId: '  corrode_moss  ',
        chancePct: 64,
        recommendedSlotIndex: 1,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'g0', speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'g1', speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood', hp: 0 }), {
            isRecommended: true,
          }),
          makeSlot(2, makeUnit({ instanceId: 'g2', speciesId: 'corrode_fume', name: '瘴蚀兽', clan: 'corrode', element: 'fire', hp: 50 })),
        ],
      });
      const cardsPadded = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(cardsPadded[1]!.findByClass('nc-pact-replace-badge')!.textContent).toBe('◆ 同名推荐');
      // Replace fainted slot 1 with another element/clan to test fainted warn tooltip clarity
      modal.open({
        targetIndex: 0,
        targetName: '鸣甲兽',
        targetClan: 'echo',
        targetElement: 'metal',
        chancePct: 60,
        slots: [
          makeSlot(0, makeUnit({ instanceId: 'h0', speciesId: 'corrode_fume', name: '瘴蚀兽', clan: 'corrode', element: 'fire', isActive: true }), {
            isLivingActive: true,
          }),
          makeSlot(1, makeUnit({ instanceId: 'h1', speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood', hp: 0 })),
          makeSlot(2, makeUnit({ instanceId: 'h2', speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth', hp: 70 })),
        ],
      });
      const faintedWarnChips = activeDom.host
        .findAllByClass('nc-pact-replace-slot')[1]!
        .findByClass('nc-pact-replace-diff')!
        .findAllByClass('nc-pact-replace-diff-chip--warn');
      expect(faintedWarnChips.length).toBeGreaterThanOrEqual(2);
      for (const chip of faintedWarnChips) {
        expect(chip.title).toContain('已力竭');
      }

      // Missing/invalid target clan/element/speciesId -> omits .nc-pact-replace-diff cleanly without throwing
      expect(() =>
        modal.open({
          targetIndex: 0,
          targetName: '<img src=x onerror=alert(1)>',
          targetSpeciesId: 'unknown_species_id',
          targetClan: 'bogus_clan' as unknown as PactReplaceRequest['targetClan'],
          targetElement: 'bogus_el' as unknown as PactReplaceRequest['targetElement'],
          chancePct: Number.NaN,
          slots: [
            makeSlot(0, makeUnit({ instanceId: 'f0', name: '主战', isActive: true }), { isLivingActive: true }),
            makeSlot(
              1,
              makeUnit({
                instanceId: 'f1',
                name: '异常兽',
                clan: 'bad' as unknown as UnitView['clan'],
                element: 'bad' as unknown as UnitView['element'],
              }),
            ),
          ],
        }),
      ).not.toThrow();
      const cardsBad = activeDom.host.findAllByClass('nc-pact-replace-slot');
      expect(cardsBad[1]!.findByClass('nc-pact-replace-diff')).toBeNull();
    } finally {
      modal.destroy();
    }
  });

  it('defines high-contrast colorblind-safe CSS rules for .nc-pact-replace-diff in styles.css with zero #FFF/#000', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(stripped).toMatch(/\.nc-pact-replace-diff\s*\{[^}]*display:\s*flex/);
    expect(stripped).toMatch(/\.nc-pact-replace-diff-chip\s*\{[^}]*background:\s*var\(--nc-ink-deep\)/);
    expect(stripped).toMatch(/\.nc-pact-replace-diff-chip--positive\s*\{[^}]*color:\s*var\(--nc-jade-bright\)/);
    expect(stripped).toMatch(
      /\.nc-pact-replace-diff-chip--tradeoff\s*\{[^}]*border-style:\s*dotted[^}]*color:\s*var\(--nc-amber-bright\)/,
    );
    expect(stripped).toMatch(
      /\.nc-pact-replace-diff-chip--warn\s*\{[^}]*border-style:\s*dashed[^}]*color:\s*var\(--nc-danger-coral\)/,
    );
    expect(stripped).toMatch(/\.nc-pact-replace-diff-chip--neutral\s*\{[^}]*color:\s*var\(--nc-text-secondary\)/);

    // Verify WCAG AA >= 4.5:1 contrast for all 4 chip foregrounds against --nc-ink-deep
    const resolveVar = (name: string): Rgb => {
      const m = new RegExp(`${name}\\s*:\\s*(#[0-9a-fA-F]{6})`).exec(stripped);
      expect(m, `Missing CSS var ${name}`).not.toBeNull();
      return parseHex(m![1]!);
    };
    const bg = resolveVar('--nc-ink-deep');
    for (const fgVar of ['--nc-jade-bright', '--nc-amber-bright', '--nc-danger-coral', '--nc-text-secondary']) {
      expect(contrastRatio(resolveVar(fgVar), bg)).toBeGreaterThanOrEqual(4.5);
    }

    // Zero pure black/white across all diff rules
    const rules = stripped.match(/\.nc-pact-replace-diff[^{]*\{[^}]*\}/g) ?? [];
    expect(rules.length).toBeGreaterThanOrEqual(6);
    for (const rule of rules) {
      expect(rule.toLowerCase()).not.toContain('#ffffff');
      expect(rule.toLowerCase()).not.toContain('#000000');
    }
  });
});
