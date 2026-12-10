import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  mountAltarOfferModal,
  type AltarOfferModalView,
} from '../src/ui/altarOfferModal';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
  type PactReplaceSlotOption,
} from '../src/ui/pactReplaceModal';
import type { UnitView } from '../src/ui/viewModel';

// =============================================================================
// Copy Hygiene & Source Redline Helpers
// =============================================================================

const MODERN_SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENGLISH_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function approxCjkUnits(line: string): number {
  let units = 0;
  for (const ch of line) {
    units += ch.charCodeAt(0) > 0x7f ? 1 : 0.56;
  }
  return units;
}

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} must have zero forbidden terms`).toBeNull();
  expect(text, `${label} must have zero modern slang`).not.toMatch(MODERN_SLANG_RE);
  expect(ENGLISH_STAT_RE.test(text), `${label} must have zero English stat abbreviations`).toBe(
    false,
  );
  expect(text, `${label} must not contain Western star ★`).not.toContain('★');
  expect(text, `${label} must not leak undefined`).not.toContain('undefined');
  expect(text, `${label} must not leak NaN`).not.toContain('NaN');
  expect(text, `${label} must not leak Infinity`).not.toContain('Infinity');
}

// =============================================================================
// Headless DOM Harness (Supports Optional Styleless Stub Mode)
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class StubNode {
  public parentNode: StubNode | null = null;
  public isConnected = true;
}

class StubElement extends StubNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  private _textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style?: Record<string, string>;
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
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

  constructor(tagName: string, options?: { readonly omitStyle?: boolean }) {
    super();
    this.tagName = tagName.toUpperCase();
    if (!options?.omitStyle) {
      this.style = {};
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._textContent = value;
    for (const child of this.children) {
      child.parentNode = null;
      child.isConnected = false;
    }
    this.children.length = 0;
  }

  public appendChild<T extends StubElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof StubElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
      child.isConnected = false;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((entry) => entry.type === type && entry.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  public getContext(): null {
    return null;
  }

  public closest(selector: string): StubElement | null {
    let cur: StubNode | null = this;
    while (cur instanceof StubElement) {
      if (
        selector === 'button[data-slot-index]' &&
        cur.tagName === 'BUTTON' &&
        cur.dataset.slotIndex !== undefined
      ) {
        return cur;
      }
      if (selector === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') {
        return cur;
      }
      if (selector === '[hidden]' && cur.hidden) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): StubElement[] {
    if (selector !== '[role="dialog"]') return [];
    return this.findAll((el) => el.getAttribute('role') === 'dialog');
  }

  public findAll(predicate: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const visit = (node: StubElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): StubElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

class StubButtonElement extends StubElement {
  constructor(options?: { readonly omitStyle?: boolean }) {
    super('button', options);
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface DomHarness {
  readonly host: StubElement;
  readonly doc: { activeElement: unknown };
  readonly windowListeners: WindowListenerEntry[];
  restore(): void;
}

function installDomHarness(options?: { readonly omitStyle?: boolean }): DomHarness {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new StubElement('div', options);
  const windowListeners: WindowListenerEntry[] = [];
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): StubElement {
      return tag.toLowerCase() === 'button'
        ? new StubButtonElement(options)
        : new StubElement(tag, options);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const win = {
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (entry) => entry.type === type && entry.listener === listener && entry.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: StubNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: StubButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    doc,
    windowListeners,
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

let activeHarness: DomHarness | null = null;
afterEach(() => {
  activeHarness?.restore();
  activeHarness = null;
});

// =============================================================================
// Fixture Builders
// =============================================================================

function makeUnit(
  overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string },
): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 60,
    maxHp: overrides.maxHp ?? 78,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    ...(overrides.spd !== undefined ? { spd: overrides.spd } : {}),
    affixes: overrides.affixes ?? [],
  };
}

function makeStandardSlots(): readonly PactReplaceSlotOption[] {
  return [
    {
      slotIndex: 0,
      unit: makeUnit({
        speciesId: 'echo_eave',
        name: '檐鸣兽',
        clan: 'echo',
        element: 'water',
        isActive: true,
        hp: 72,
        maxHp: 78,
      }),
      isLivingActive: true,
      isRecommended: false,
    },
    {
      slotIndex: 1,
      unit: makeUnit({
        speciesId: 'corrode_moss',
        name: '苔蚀兽',
        clan: 'corrode',
        element: 'wood',
        row: 'back',
        hp: 84,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: false,
    },
    {
      slotIndex: 2,
      unit: makeUnit({
        speciesId: 'ember_candle',
        name: '烛烬兽',
        clan: 'ember',
        element: 'fire',
        row: 'back',
        hp: 40,
        maxHp: 84,
      }),
      isLivingActive: false,
      isRecommended: true,
    },
  ];
}

function makePactRequest(overrides?: Partial<PactReplaceRequest>): PactReplaceRequest {
  return {
    targetIndex: 0,
    targetName: '碑印兽',
    targetSpeciesId: 'seal_stele',
    targetClan: 'seal',
    targetElement: 'earth',
    targetAlreadyInCodex: false,
    chancePct: 76,
    slots: makeStandardSlots(),
    recommendedSlotIndex: 2,
    ...overrides,
  };
}

function makeVitalityAltarOffer(
  overrides?: Partial<AltarOfferModalView>,
): AltarOfferModalView {
  return {
    altarId: 'altar_f2_vitality',
    floor: 2,
    kind: 'vitality_pact',
    hpCostPct: 20,
    livingCount: 3,
    totalHpSacrificed: 60,
    totalHpHealed: 22,
    anyClampedToOneHp: false,
    memberPreviews: [
      { name: '檐鸣兽', currentHp: 83, maxHp: 85, hpLoss: 17, hpAfter: 66 },
      { name: '苔蚀兽', currentHp: 123, maxHp: 123, hpLoss: 24, hpAfter: 99 },
      { name: '烛烬兽', currentHp: 98, maxHp: 98, hpLoss: 19, hpAfter: 79 },
    ],
    blessingHeadline: '全队气血上限 +15%（保底 +4）· 攻击 +1',
    blessingDetail: '存活 3 兽永久上限合计 +45，即刻回血 +22，攻击各 +1（合计 +3）。',
    fallbackNote: null,
    ...overrides,
  };
}

// =============================================================================
// 1. PactReplaceModal — Symmetric 攻/防/速 Comparison & Dynamic Key Hint
// =============================================================================

describe('R69-A Item 1: PactReplaceModal symmetric 攻/防/速 stats & dynamic selectable key hint', () => {
  it('renders symmetric .nc-pact-replace-slot-stats.nc-num right below hpWrap matching CONTENT_PACK species stats and includes 定位 in tooltip', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const echo = CONTENT_PACK.species.find((s) => s.id === 'echo_eave')!;
    const moss = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
    const candle = CONTENT_PACK.species.find((s) => s.id === 'ember_candle')!;

    try {
      const slots: readonly PactReplaceSlotOption[] = [
        {
          ...makeStandardSlots()[0]!,
          unit: makeUnit({
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            clan: 'echo',
            element: 'water',
            isActive: true,
            hp: 72,
            maxHp: 78,
            spd: echo.baseStats.spd + 2,
          }),
        },
        makeStandardSlots()[1]!,
        makeStandardSlots()[2]!,
      ];

      modal.open(makePactRequest({ slots }));
      const slotButtons = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(slotButtons).toHaveLength(3);

      const expected = [
        { sp: echo, role: '蓄鸣·先手', liveSpd: echo.baseStats.spd + 2 },
        { sp: moss, role: '侵蚀·削甲', liveSpd: null },
        { sp: candle, role: '燃血·爆发', liveSpd: null },
      ] as const;

      for (let i = 0; i < expected.length; i += 1) {
        const btn = slotButtons[i]!;
        const hpWrapIdx = btn.children.findIndex((c) =>
          c.classList.contains('nc-pact-replace-hp-wrap'),
        );
        const statsIdx = btn.children.findIndex((c) =>
          c.classList.contains('nc-pact-replace-slot-stats'),
        );
        expect(hpWrapIdx, `slot ${i} should have hpWrap`).toBeGreaterThan(-1);
        expect(statsIdx, `slot ${i} should place slot-stats directly below hpWrap`).toBe(
          hpWrapIdx + 1,
        );

        const statsEl = btn.children[statsIdx]!;
        expect(statsEl.classList.contains('nc-num')).toBe(true);
        const { sp, role, liveSpd } = expected[i]!;
        expect(statsEl.textContent).toBe(
          `基础：攻 ${sp.baseStats.atk} · 防 ${sp.baseStats.def} · 速 ${sp.baseStats.spd}`,
        );
        expect(statsEl.title).toContain(`定位：${role}`);
        expect(statsEl.title).toContain(`攻 ${sp.baseStats.atk}`);
        expect(statsEl.title).toContain(`防 ${sp.baseStats.def}`);
        expect(statsEl.title).toContain(`速 ${sp.baseStats.spd}`);
        if (liveSpd !== null) {
          expect(statsEl.title).toContain(`当前速 ${liveSpd}`);
        } else {
          expect(statsEl.title).not.toContain('当前速');
        }
        assertCleanPlayerCopy(statsEl.textContent, `slot ${i} stats text`);
        assertCleanPlayerCopy(statsEl.title, `slot ${i} stats title`);
      }
    } finally {
      modal.destroy();
    }
  });

  it('safely handles unknown or malformed speciesId without NaN, Infinity, or throwing (using finite unit.spd if present, omitting otherwise)', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    try {
      const slots: readonly PactReplaceSlotOption[] = [
        {
          slotIndex: 0,
          unit: makeUnit({
            speciesId: 'unknown_beast_no_spd',
            name: '未知甲',
            clan: 'echo',
            element: 'water',
            isActive: true,
          }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({
            speciesId: 'unknown_beast_with_spd',
            name: '未知乙',
            clan: 'corrode',
            element: 'wood',
            row: 'back',
            spd: 17,
          }),
          isLivingActive: false,
          isRecommended: false,
        },
        {
          slotIndex: 2,
          unit: makeUnit({
            speciesId: null as unknown as string,
            name: '未知丙',
            clan: 'ember',
            element: 'fire',
            row: 'back',
            spd: Number.NaN,
          }),
          isLivingActive: false,
          isRecommended: true,
        },
      ];

      expect(() => modal.open(makePactRequest({ slots }))).not.toThrow();

      const slotButtons = activeHarness.host.findAllByClass('nc-pact-replace-slot');
      expect(slotButtons).toHaveLength(3);

      // Unknown species without finite spd -> cleanly omitted
      expect(slotButtons[0]!.findByClass('nc-pact-replace-slot-stats')).toBeNull();
      // Unknown species with finite spd -> shows ONLY 速 17 (never fabricated 攻/防)
      const spdOnlyEl = slotButtons[1]!.findByClass('nc-pact-replace-slot-stats');
      expect(spdOnlyEl).not.toBeNull();
      expect(spdOnlyEl!.textContent).toBe('速 17');
      expect(spdOnlyEl!.textContent).not.toContain('攻');
      expect(spdOnlyEl!.textContent).not.toContain('防');
      expect(spdOnlyEl!.title).toContain('定位：侵蚀·削甲');
      // Null speciesId + NaN spd -> cleanly omitted
      expect(slotButtons[2]!.findByClass('nc-pact-replace-slot-stats')).toBeNull();

      assertCleanPlayerCopy(activeHarness.host.textContent, 'unknown species modal text');
    } finally {
      modal.destroy();
    }
  });

  it('dynamically formats selectable slot hotkeys in subtitle, keeps 720p line budget <= 54 CJK units, and leaves 0 steady-frame leaks', () => {
    activeHarness = installDomHarness();
    const modal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const getPrimarySubtitleLine = (): string => {
      const subtitle = activeHarness!.host.findByClass('nc-pact-replace-subtitle')!;
      return subtitle.children[0]!.textContent;
    };

    try {
      // 1. Standard 3/3 (slot 0 locked active, slots 1 & 2 selectable) -> 按 [2]/[3] 直选
      modal.open(makePactRequest());
      const standardLine = getPrimarySubtitleLine();
      expect(standardLine).toContain('按 [2]/[3] 直选');
      expect(standardLine).not.toContain('[1]');
      expect(standardLine).toContain('[Enter]/[P] 确认推荐位');
      expect(approxCjkUnits(standardLine)).toBeLessThanOrEqual(54);
      assertCleanPlayerCopy(standardLine, 'standard [2]/[3] subtitle');

      // 2. All 3 slots selectable -> 按 [1]/[2]/[3] 直选
      const allSelectable = makeStandardSlots().map((s) => ({ ...s, isLivingActive: false }));
      modal.open(makePactRequest({ slots: allSelectable }));
      const allThreeLine = getPrimarySubtitleLine();
      expect(allThreeLine).toContain('按 [1]/[2]/[3] 直选');
      expect(approxCjkUnits(allThreeLine)).toBeLessThanOrEqual(54);
      assertCleanPlayerCopy(allThreeLine, 'all-3-selectable subtitle');

      // 3. Duplicate species recommending [0] while slots 2 & 3 remain selectable
      modal.open(
        makePactRequest({
          targetSpeciesId: 'echo_eave',
          targetName: '檐鸣兽',
          recommendedSlotIndex: -1,
        }),
      );
      const dupLine = getPrimarySubtitleLine();
      expect(dupLine).toContain('按 [2]/[3] 直选');
      expect(dupLine).toContain('[Enter]/[P] 确认仅入谱');
      expect(approxCjkUnits(dupLine)).toBeLessThanOrEqual(54);

      // 4. Zero selectable slots -> omits dead number keys cleanly
      modal.open(
        makePactRequest({
          slots: [makeStandardSlots()[0]!],
          recommendedSlotIndex: -1,
        }),
      );
      const noneSelectableLine = getPrimarySubtitleLine();
      expect(noneSelectableLine).not.toContain('直选');
      expect(noneSelectableLine).toContain('[Enter]/[P] 确认仅入谱');
      expect(approxCjkUnits(noneSelectableLine)).toBeLessThanOrEqual(54);

      // 5. Repeated open/close cycles keep exact 1 window listener and reset subtitle & canvases cleanly
      const listenerCountBefore = activeHarness.windowListeners.length;
      for (let i = 0; i < 6; i += 1) {
        modal.open(makePactRequest());
        modal.close();
      }
      expect(activeHarness.windowListeners.length).toBe(listenerCountBefore);
      expect(activeHarness.host.findAllByClass('nc-pact-replace-slot')).toHaveLength(0);
      expect(getPrimarySubtitleLine()).toContain('按 [1]/[2]/[3] 直选');
    } finally {
      modal.destroy();
    }

    expect(activeHarness.windowListeners).toHaveLength(0);
    expect(activeHarness.host.children).toHaveLength(0);
  });
});

// =============================================================================
// 2. AltarOfferModal — Disambiguated Pre-Heal Sacrifice HP Strip
// =============================================================================

describe('R69-A Item 2: AltarOfferModal pre-heal sacrifice HP strip clarity & headless compatibility', () => {
  it('labels vitality_pact HP strip with 血祭先损： alongside net HP accounting while keeping .nc-altar-member-strip exact text intact', () => {
    activeHarness = installDomHarness();
    const modal = mountAltarOfferModal(activeHarness.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    try {
      const offer = makeVitalityAltarOffer();
      modal.update(offer);

      const stripRow = activeHarness.host.findByClass('nc-altar-member-strip-row');
      const stripPrefix = activeHarness.host.findByClass('nc-altar-member-strip-prefix');
      const stripEl = activeHarness.host.findByClass('nc-altar-member-strip');
      const netEl = activeHarness.host.findByClass('nc-altar-net-preview');

      expect(stripRow, 'Expected .nc-altar-member-strip-row wrapper').not.toBeNull();
      expect(stripPrefix, 'Expected .nc-altar-member-strip-prefix label').not.toBeNull();
      expect(stripEl).not.toBeNull();
      expect(netEl).not.toBeNull();

      expect(stripPrefix!.textContent).toBe('血祭先损：');
      expect(stripEl!.textContent).toBe('檐鸣兽 83→66 · 苔蚀兽 123→99 · 烛烬兽 98→79');
      expect(stripRow!.textContent).toBe(
        '血祭先损：檐鸣兽 83→66 · 苔蚀兽 123→99 · 烛烬兽 98→79',
      );
      expect(stripRow!.title).toContain('血祭先损（未计入赐福回血）：');
      expect(netEl!.textContent).toBe('净气血：先损 60 · 回 +22（净 -38）');
      assertCleanPlayerCopy(activeHarness.host.textContent, 'vitality_pact altar modal');

      // Identical snapshot skips DOM rebuild (0 steady-frame allocations / leaks)
      modal.update({ ...offer, memberPreviews: [...offer.memberPreviews] });
      expect(activeHarness.host.findByClass('nc-altar-member-strip-row')).toBe(stripRow);
      expect(activeHarness.host.findByClass('nc-altar-member-strip')).toBe(stripEl);

      // Non-heal altars (charge_pact & sight_pact) label the strip as 血祭后：
      for (const kind of ['charge_pact', 'sight_pact'] as const) {
        modal.update({
          ...offer,
          altarId: `altar_${kind}`,
          kind,
          totalHpHealed: undefined,
        });
        const nonHealRow = activeHarness.host.findByClass('nc-altar-member-strip-row');
        const nonHealPrefix = activeHarness.host.findByClass('nc-altar-member-strip-prefix');
        expect(nonHealRow).not.toBeNull();
        expect(nonHealPrefix?.textContent).toBe('血祭后：');
        expect(nonHealRow!.textContent).toBe(
          '血祭后：檐鸣兽 83→66 · 苔蚀兽 123→99 · 烛烬兽 98→79',
        );
        expect(nonHealRow!.title).toContain('血祭后：');
        expect(nonHealRow!.title).not.toContain('未计入赐福回血');
        expect(activeHarness.host.findByClass('nc-altar-net-preview')).toBeNull();
        assertCleanPlayerCopy(activeHarness.host.textContent, `${kind} altar modal`);
      }

      // vitality_pact with explicit totalHpHealed: 0 also labels as 血祭后：
      modal.update({
        ...offer,
        altarId: 'altar_vitality_zero_heal',
        kind: 'vitality_pact',
        totalHpHealed: 0,
      });
      expect(activeHarness.host.findByClass('nc-altar-member-strip-prefix')?.textContent).toBe(
        '血祭后：',
      );
    } finally {
      modal.destroy();
    }

    expect(activeHarness.windowListeners).toHaveLength(0);
    expect(activeHarness.host.children).toHaveLength(0);
  });

  it('works cleanly on minimal styleless DOM stubs (matching r85-sim-world-audit-86dc FakeElement)', () => {
    activeHarness = installDomHarness({ omitStyle: true });
    const altarModal = mountAltarOfferModal(activeHarness.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    const pactModal = mountPactReplaceModal(activeHarness.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    try {
      expect(() => altarModal.update(makeVitalityAltarOffer())).not.toThrow();
      expect(activeHarness.host.findByClass('nc-altar-member-strip-prefix')?.textContent).toBe(
        '血祭先损：',
      );

      expect(() => pactModal.open(makePactRequest())).not.toThrow();
      expect(activeHarness.host.findAllByClass('nc-pact-replace-slot-stats')).toHaveLength(3);
    } finally {
      altarModal.destroy();
      pactModal.destroy();
    }
  });
});

// =============================================================================
// 3. Source Hygiene & Redline Guard
// =============================================================================

describe('R69-A source hygiene & hard redlines', () => {
  it('enforces zero any/@ts-ignore/eslint-disable/forbidden terms/slang across both modified source files', () => {
    for (const relPath of ['src/ui/pactReplaceModal.ts', 'src/ui/altarOfferModal.ts'] as const) {
      const src = fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
      expect(findForbiddenTerm(src), `${relPath}: forbidden term`).toBeNull();
      expect(src, `${relPath}: modern slang`).not.toMatch(MODERN_SLANG_RE);
      expect(src, `${relPath}: Western star`).not.toContain('★');
      expect(src, `${relPath}: Math.random`).not.toContain('Math.' + 'random');
      expect(src, `${relPath}: deep sim import`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
      expect(src, `${relPath}: @ts-ignore`).not.toContain('@ts-ignore');
      expect(src, `${relPath}: eslint-disable`).not.toContain('eslint-disable');
      expect(src, `${relPath}: explicit any`).not.toMatch(/:\s*any\b|\bas\s+any\b|<any>/);
    }
  });
});
