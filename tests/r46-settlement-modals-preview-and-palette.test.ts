import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  PALETTE,
  hexToRgb,
  registerAlphaTableHex,
  registerAlphaTableHexes,
  withAlpha,
} from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSanctuaryModal } from '../src/ui/sanctuaryModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  SanctuaryPromptView,
  SettlementView,
  ShrineOfferView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM Harness for R46-A Tests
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
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly children: FakeElement[] = [];
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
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
    if (this.children.length === 0) {
      return this._text;
    }
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }

  public findAllByClass(token: string): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (node.classList.contains(token)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

interface FakeDoc {
  activeElement: FakeElement | null;
  createElement(tag: string): FakeElement;
}

interface InstalledDom {
  readonly host: FakeElement;
  restore(): void;
}

let activeDoc: FakeDoc | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const host = new FakeElement('div');
  const windowListeners: ListenerEntry[] = [];

  const doc: FakeDoc = {
    activeElement: null,
    createElement(tag: string) {
      return new FakeElement(tag);
    },
  };
  activeDoc = doc;

  const win = {
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore() {
      activeDoc = null;
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        Object.defineProperty(globalThis, 'document', { value: prevDoc, configurable: true, writable: true });
      }
      if (prevWin === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        Object.defineProperty(globalThis, 'window', { value: prevWin, configurable: true, writable: true });
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. mon-qa [20:55] [P1]: Settlement Card #3 Codex Delta Arithmetic Consistency
// =============================================================================

describe('R46-A Item 1: Settlement Card #3 codex delta arithmetic consistency', () => {
  it('uses totalCodexDelta = max(newlyBoundCount, boundCount - prevBoundCount) in powerSub and fallback carryover bullets while keeping pactSub wild-only', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onReturnToBaseCamp: vi.fn(),
    });

    // Case A: First run enters 3 starters + 2 wild species (0 -> 5, newlyBoundCount = 2)
    // Arithmetic MUST read `兽谱 0/48 → 5/48（+5）` (0 + 5 === 5), NEVER `(+2)`!
    const firstRunSettlement: SettlementView = {
      outcome: 'victory',
      floorReached: 5,
      maxFloor: 5,
      turnsElapsed: 60,
      battlesWon: 8,
      pactsSucceeded: 2,
      pactsAttempted: 3,
      relicsCollected: 3,
      previousCodexBoundCount: 0,
      codexBoundCount: 5,
      codexTotalSpecies: 48,
      nextRunBonusPct: 1.0,
      nextRunBonusLabel: '+1.0%',
      runBonusDeltaLabel: '+1.0%',
      newlyBoundSpecies: ['苔蚀兽', '磬鸣兽'],
      newlyBoundBeasts: [
        { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
        { speciesId: 'echo_chime', name: '磬鸣兽', clan: 'echo', element: 'earth' },
      ],
    };

    overlay.update(firstRunSettlement, codex, false, { reducedMotion: true });

    const metricSubs = activeDom.host.findAllByClass('nc-settlement-metric-sub');
    expect(metricSubs).toHaveLength(3);
    const pactSub = metricSubs[1]!;
    const powerSub = metricSubs[2]!;
    const growthItems = activeDom.host.findAllByClass('nc-settlement-growth-item');
    const boundHead = activeDom.host.findByClass('nc-settlement-bound-title')!;

    expect(powerSub.textContent).toBe('兽谱 0/48 → 5/48（+5）');
    expect(growthItems[0]?.textContent).toBe('兽谱进度永久继承：0/48 → 5/48（本局新增 +5 种）');
    expect(pactSub.textContent).toBe('新入谱 2 种 · 遗物 3 件');
    expect(boundHead.textContent).toBe('本局新入谱之兽（+2 种，永久保留）');

    // Case B: Starter unlocked during run with 0 wild pacts (5 -> 6, newlyBoundCount = 0)
    // Must keep the `→` arrow and report `(+1)` in both powerSub and fallback bullet!
    const starterOnlySettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 24,
      battlesWon: 3,
      pactsSucceeded: 0,
      pactsAttempted: 1,
      relicsCollected: 2,
      previousCodexBoundCount: 5,
      codexBoundCount: 6,
      codexTotalSpecies: 48,
      nextRunBonusPct: 1.3,
      nextRunBonusLabel: '+1.3%',
      runBonusDeltaLabel: '+0.3%',
      newlyBoundSpecies: [],
      newlyBoundBeasts: [],
    };

    overlay.update(starterOnlySettlement, codex, false, { reducedMotion: true });
    const growthItemsB = activeDom.host.findAllByClass('nc-settlement-growth-item');

    expect(powerSub.textContent).toBe('兽谱 5/48 → 6/48（+1）');
    expect(growthItemsB[0]?.textContent).toBe('兽谱进度永久继承：5/48 → 6/48（本局新增 +1 种）');
    expect(pactSub.textContent).toBe('新入谱 0 种 · 遗物 2 件');

    // Case C: Zero codex growth (6 -> 6, newlyBoundCount = 0) -> no arrow, shows missing count
    const noGrowthSettlement: SettlementView = {
      ...starterOnlySettlement,
      previousCodexBoundCount: 6,
      codexBoundCount: 6,
      runBonusDeltaLabel: null,
    };

    overlay.update(noGrowthSettlement, codex, false, { reducedMotion: true });
    const growthItemsC = activeDom.host.findAllByClass('nc-settlement-growth-item');

    expect(powerSub.textContent).toBe('兽谱 6/48（13%）· 尚缺 42 种');
    expect(growthItemsC[0]?.textContent).toBe('兽谱进度永久保留：6/48 种，重开直接继承');

    overlay.destroy();
  });
});

// =============================================================================
// 2. LIVE-1 Hot-Update Alloc: Flat Control-Delimiter Signatures in Modals
// =============================================================================

describe('R46-A Item 2: Zero JSON.stringify render signatures in shrineOfferModal and sanctuaryModal', () => {
  it('eliminates JSON.stringify from src/ui/shrineOfferModal.ts and src/ui/sanctuaryModal.ts source', () => {
    const shrineSrc = fs.readFileSync(path.resolve('src/ui/shrineOfferModal.ts'), 'utf8');
    const sanctuarySrc = fs.readFileSync(path.resolve('src/ui/sanctuaryModal.ts'), 'utf8');

    expect(shrineSrc).not.toContain('JSON.stringify');
    expect(sanctuarySrc).not.toContain('JSON.stringify');
  });

  it('skips redundant DOM rebuilds with 0 JSON.stringify calls on repeated identical shrine offers and updates cleanly on field changes', () => {
    activeDom = installFakeDom();
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });

    const baseOffer: ShrineOfferView = {
      shrineId: 'shrine_f2_01',
      options: [
        {
          id: 'rel_bronze_lantern',
          name: '青铜夜灯',
          category: 'dungeon',
          upside: '视野 +1',
          downside: '敌意 +6',
          charges: null,
          active: true,
        },
        {
          id: 'rel_jade_tally',
          name: '半璧契符',
          category: 'pact',
          upside: '虚弱结契 +8%',
          downside: '失败激怒 +1',
          charges: 2,
          active: true,
        },
        {
          id: 'rel_cracked_chime',
          name: '裂纹编磬',
          category: 'combat',
          upside: '破盾充能 +1',
          downside: '换人护盾 -25%',
          charges: 3,
          active: true,
        },
      ],
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    modal.update(baseOffer);
    const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
    const initialCards = [...cardsRow.children];
    expect(initialCards).toHaveLength(3);

    // 10 hot updates with equivalent clones -> 0 JSON.stringify calls, exact same DOM card references
    for (let i = 0; i < 10; i += 1) {
      modal.update({
        shrineId: baseOffer.shrineId,
        options: baseOffer.options.map((opt) => ({ ...opt })),
      });
    }
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(cardsRow.children).toEqual(initialCards);

    // Changing a single option upside invalidates flat signature and rebuilds DOM
    modal.update({
      shrineId: baseOffer.shrineId,
      options: [
        { ...baseOffer.options[0]!, upside: '视野 +2' },
        baseOffer.options[1]!,
      ],
    });
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(cardsRow.children).toHaveLength(2);
    expect(cardsRow.children[0]).not.toBe(initialCards[0]);
    expect(cardsRow.children[0]?.textContent).toContain('视野 +2');

    modal.destroy();
  });

  it('skips redundant DOM rebuilds with 0 JSON.stringify calls on repeated identical sanctuary prompts and updates cleanly on field changes', () => {
    activeDom = installFakeDom();
    const modal = mountSanctuaryModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const basePrompt: SanctuaryPromptView = {
      sanctuaryId: 'sanc_f2_01',
      floor: 2,
      floorHostility: 14,
      livingCount: 2,
      faintedCount: 1,
      partyCount: 3,
      kindleLivingHealPct: 55,
      kindleRevivePct: 40,
      kindleHostilityDelta: 12,
      kindleTotalHeal: 96,
      meditateHostilityRelief: 10,
      meditateActualHostilityDelta: -10,
      meditateLivingHealPct: 25,
      meditateTotalHeal: 34,
      meditateChargeGain: 2,
    };

    const stringifySpy = vi.spyOn(JSON, 'stringify');

    modal.update(basePrompt);
    const cardsRow = activeDom.host.findByClass('nc-sanctuary-cards')!;
    const initialCards = [...cardsRow.children];
    expect(initialCards).toHaveLength(2);

    for (let i = 0; i < 10; i += 1) {
      modal.update({ ...basePrompt });
    }
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(cardsRow.children).toEqual(initialCards);

    // Changing floorHostility invalidates signature and rebuilds cards
    modal.update({ ...basePrompt, floorHostility: 22, meditateChargeGain: 3 });
    expect(stringifySpy).not.toHaveBeenCalled();
    expect(cardsRow.children[0]).not.toBe(initialCards[0]);
    expect(activeDom.host.findByClass('nc-sanctuary-status')?.textContent).toContain('22');
    expect(cardsRow.children[1]?.textContent).toContain('+3');

    modal.destroy();
  });
});

// =============================================================================
// 3. R46 [P2] 1.2: Preview Adapter Data Self-Consistency
// =============================================================================

describe('R46-A Item 3: Preview adapter battle binding & settlement floor self-consistency', () => {
  it('makes PREVIEW_BATTLE.binding breakdown arithmetically consistent with PREVIEW_PARTY clans and chancePct', () => {
    const snap = createPreviewViewModelSource('battle').getSnapshot();
    const battle = snap.battle!;
    const binding = battle.binding!;

    const targetFoe = battle.foes.find((f) => f.instanceId === binding.targetInstanceId);
    expect(targetFoe).toBeDefined();

    const actualSameClanAllies = battle.allies.filter(
      (ally) => ally.hp > 0 && ally.clan === targetFoe!.clan,
    ).length;

    expect(binding.breakdown.sameClanCount).toBe(actualSameClanAllies);
    if (actualSameClanAllies === 0) {
      expect(binding.breakdown.sameClanBonusPct).toBe(0);
    }

    expect(typeof binding.breakdown.basePct).toBe('number');
    expect(Number.isFinite(binding.breakdown.basePct)).toBe(true);

    const computedPct =
      (binding.breakdown.basePct ?? 0) +
      binding.breakdown.weaknessBonusPct +
      binding.breakdown.sameClanBonusPct -
      binding.breakdown.hostilityPenaltyPct;
    expect(computedPct).toBe(binding.chancePct);
    expect(binding.chancePct).toBe(62);
  });

  it('makes PREVIEW_SETTLEMENT victory floor consistent with maxFloor (5/5) and settlement dungeon floor', () => {
    const snap = createPreviewViewModelSource('settlement').getSnapshot();
    expect(snap.phase).toBe('victory');
    expect(snap.settlement?.outcome).toBe('victory');
    expect(snap.settlement?.maxFloor).toBe(5);
    expect(snap.settlement?.floorReached).toBe(5);
    expect(snap.dungeon.floor).toBe(5);
    expect(snap.dungeon.maxFloor).toBe(5);
    expect(snap.dungeon.floorTitle).not.toMatch(/^第\s*\d+\s*层/);
  });
});

// =============================================================================
// 4. R46 [P1] 3.1: Extensible Tier-1 withAlpha Registration (palette.ts + vfx.ts)
// =============================================================================

describe('R46-A Item 4: Extensible Tier-1 withAlpha registration & VFX warm flash pre-registration', () => {
  it('registers arbitrary valid #RRGGBB colors (case-insensitively and idempotently) into Tier-1 zero-churn lookup tables and ignores invalid inputs', () => {
    expect(typeof registerAlphaTableHex).toBe('function');
    expect(typeof registerAlphaTableHexes).toBe('function');

    // Invalid inputs must safely no-op without throwing
    for (const invalid of ['', '#FFF', 'FFF6DF', '#GGGGGG', '#1234567', 'rgb(1,2,3)']) {
      expect(() => registerAlphaTableHex(invalid)).not.toThrow();
    }

    // Register single mixed-case hex + batch hexes
    registerAlphaTableHex('#12Ab34');
    registerAlphaTableHexes(['#34CD56', '#78ef90']);

    const registeredVariants = [
      '#12Ab34',
      '#12AB34',
      '#12ab34',
      '#34CD56',
      '#34cd56',
      '#78ef90',
      '#78EF90',
    ] as const;
    const sampleAlphas = [0, 0.1455, 0.25, 0.5, 0.78, 0.9995, 1] as const;

    // Warm Tier-1 slots & verify 100% IEEE-754 parity with toFixed(3)
    for (const hex of registeredVariants) {
      const { r, g, b } = hexToRgb(hex);
      for (const a of sampleAlphas) {
        expect(withAlpha(hex, a)).toBe(`rgba(${r}, ${g}, ${b}, ${a.toFixed(3)})`);
      }
      expect(withAlpha(hex, -0.5)).toBe(`rgba(${r}, ${g}, ${b}, 0.000)`);
      expect(withAlpha(hex, 1.5)).toBe(`rgba(${r}, ${g}, ${b}, 1.000)`);
      expect(withAlpha(hex, Number.NaN)).toBe(`rgba(${r}, ${g}, ${b}, 0.000)`);
    }

    // Re-registering already-registered hexes must be idempotent (0 Map.set, does not wipe warmed slots)
    const idempotentSetSpy = vi.spyOn(Map.prototype, 'set');
    registerAlphaTableHex('#12Ab34');
    registerAlphaTableHex('#12AB34');
    registerAlphaTableHex('#12ab34');
    registerAlphaTableHexes(['#34CD56', '#78ef90']);
    expect(idempotentSetSpy).not.toHaveBeenCalled();
    idempotentSetSpy.mockRestore();

    // Flood Tier-2 LRU with 1,500 non-registered transient hexes — registered Tier-1 tables must NEVER evict!
    for (let i = 0; i < 1500; i += 1) {
      const transientHex = `#${(0x660000 + (i % 7)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transientHex, ((i % 250) + 1) / 251);
    }

    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    for (let iter = 0; iter < 10; iter += 1) {
      for (const hex of registeredVariants) {
        for (const a of [0, 0.25, 0.5, 0.78, 1]) {
          expect(withAlpha(hex, a).startsWith('rgba(')).toBe(true);
        }
      }
    }

    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(toFixedSpy).not.toHaveBeenCalled();
  });

  it('auto-registers VFX warm ivory flash color (#FFF6DF) into Tier-1 at vfx.ts module load with zero Tier-2 LRU churn', () => {
    // Reference BattleVfxDirector to ensure vfx.ts module side-effects are evaluated
    expect(typeof BattleVfxDirector).toBe('function');

    const vfxFlashCases = [
      { alpha: 0.25, expected: 'rgba(255, 246, 223, 0.250)' },
      { alpha: 0.5, expected: 'rgba(255, 246, 223, 0.500)' },
      { alpha: 0.78, expected: 'rgba(255, 246, 223, 0.780)' },
      { alpha: 0.94, expected: 'rgba(255, 246, 223, 0.940)' },
      { alpha: 0.95, expected: 'rgba(255, 246, 223, 0.950)' },
    ] as const;
    for (const { alpha, expected } of vfxFlashCases) {
      expect(withAlpha('#FFF6DF', alpha)).toBe(expected);
      expect(withAlpha('#fff6df', alpha)).toBe(expected);
    }

    // Flood Tier-2 LRU with 1,500 transient hexes
    for (let i = 0; i < 1500; i += 1) {
      const transientHex = `#${(0x770000 + (i % 7)).toString(16).toUpperCase().padStart(6, '0')}`;
      withAlpha(transientHex, ((i % 250) + 1) / 251);
    }

    const mapDeleteSpy = vi.spyOn(Map.prototype, 'delete');
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    const toFixedSpy = vi.spyOn(Number.prototype, 'toFixed');

    for (let iter = 0; iter < 50; iter += 1) {
      for (const { alpha, expected } of vfxFlashCases) {
        expect(withAlpha('#FFF6DF', alpha)).toBe(expected);
        expect(withAlpha('#fff6df', alpha)).toBe(expected);
      }
      // Locked PALETTE token sanity alongside VFX flash
      expect(withAlpha(PALETTE.amberPrimary, 0.5)).toBe('rgba(226, 164, 79, 0.500)');
    }

    expect(mapDeleteSpy).not.toHaveBeenCalled();
    expect(mapSetSpy).not.toHaveBeenCalled();
    expect(toFixedSpy).not.toHaveBeenCalled();
  });
});
