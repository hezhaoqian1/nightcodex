import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = { exists: () => false, remove: () => {}, createCanvas: () => null };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = { off: () => {}, once: () => {} };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: { Events: { SHUTDOWN: 'shutdown', DESTROY: 'destroy' } },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
  SANCTUARY_UNLOCK_RULES,
  findForbiddenTerm,
} from '../src/data/index';
import { createDefaultMetaProgress, type MetaProgress } from '../src/save/storage';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import { buildLiveBaseCampView, createPreviewBaseCampView } from '../src/ui/baseCampView';
import { mountHud } from '../src/ui/hud';
import { mountPactReplaceModal } from '../src/ui/pactReplaceModal';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness
// =============================================================================

class FakeEl {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeEl | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeEl[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean) => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string) => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  public get textContent(): string {
    return this.children.length === 0
      ? this._text
      : this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (cur === activeRoot) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeEl>(child: T): T {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeEl>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
    return child;
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatchEvent(ev: { type: string; target?: unknown }): boolean {
    const eventObj = { target: this, preventDefault: () => {}, stopPropagation: () => {}, ...ev };
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) {
      fn(eventObj);
    }
    return true;
  }

  public click(): void {
    if (this.disabled) return;
    this.dispatchEvent({ type: 'click' });
  }

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
    this.dispatchEvent({ type: 'focus' });
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) {
      activeDoc.activeElement = null;
    }
  }

  public contains(other: unknown): boolean {
    let cur = other as FakeEl | null;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode ?? null;
    }
    return false;
  }

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur) {
      if (matchesSel(cur, sel)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (node: FakeEl): void => {
      for (const c of node.children) {
        if (matchesSel(c, sel)) out.push(c);
        visit(c);
      }
    };
    visit(this);
    return out;
  }

  public querySelector(sel: string): FakeEl | null {
    return this.querySelectorAll(sel)[0] ?? null;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    let alpha = 1;
    const alphaStack: number[] = [];
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'globalAlpha') return alpha;
          if (prop === 'save') {
            return () => {
              alphaStack.push(alpha);
            };
          }
          if (prop === 'restore') {
            return () => {
              if (alphaStack.length > 0) {
                alpha = alphaStack.pop()!;
              }
            };
          }
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set(_t, prop, value) {
          if (prop === 'globalAlpha' && typeof value === 'number') {
            alpha = value;
            recordedCanvasAlphas.push(value);
          }
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

function matchesSel(el: FakeEl, sel: string): boolean {
  if (sel === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
  if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
  return el.tagName === sel.toUpperCase();
}

const DOM_KEYS = ['document', 'window', 'Element', 'HTMLElement', 'HTMLButtonElement', 'Node'] as const;
let activeRoot: FakeEl | null = null;
let activeDoc: { activeElement: FakeEl | null } | null = null;
let recordedCanvasAlphas: number[] = [];
let restoreDom: (() => void) | null = null;

function installDom(): FakeEl {
  recordedCanvasAlphas = [];
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  const host = new FakeEl('div');
  activeRoot = host;
  const doc = {
    activeElement: null as FakeEl | null,
    head: new FakeEl('head'),
    body: host,
    visibilityState: 'visible',
    createElement: (tag: string) => new FakeEl(tag),
    getElementById: () => null,
    querySelectorAll: (sel: string) => host.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  activeDoc = doc;
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    location: { search: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    setTimeout,
    clearTimeout,
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeEl, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeEl, configurable: true, writable: true });

  restoreDom = () => {
    activeRoot = null;
    activeDoc = null;
    for (const k of DOM_KEYS) {
      const d = prev.get(k);
      if (d === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, d);
    }
  };
  return host;
}

afterEach(() => {
  restoreDom?.();
  restoreDom = null;
});

function makeMetaWithBoundAndSeen(
  boundIds: readonly string[],
  seenOnlyIds: readonly string[] = [],
): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of boundIds) {
    entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
  }
  for (const id of seenOnlyIds) {
    entries[id] = { speciesId: id, seenCount: 1, pactedCount: 0, discoveredAffixes: [] };
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  return {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp: Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount)),
    },
    bestFloor: 3,
    runsAttempted: 4,
    runsCompleted: 0,
  };
}

describe('R39 Strict 5-Pillar Quality Audit Fixes', () => {
  it('R39 P1-1 + P2-13: Base Camp loadout provides inline detail readout, inspectable locked chips via aria-disabled, and zero raw 🔒 emoji', () => {
    const host = installDom();
    const meta = makeMetaWithBoundAndSeen([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'corrode_salt',
      'corrode_rust',
      'seal_stele',
    ]);
    const view = buildLiveBaseCampView({ meta, content: CONTENT_PACK });
    const onSelectDiff = vi.fn();
    const onSelectRelic = vi.fn();
    const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
      onSelectDifficulty: onSelectDiff,
      onSelectStartingRelic: onSelectRelic,
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    // P2-13: zero OS color emoji 🔒 anywhere in Base Camp rendered DOM
    expect(host.textContent).not.toContain('\u{1F512}');

    // P1-1: inline readout exists inside loadout section showing current selection details
    const detailEl = host.querySelector('.nc-basecamp-loadout-detail');
    expect(detailEl).not.toBeNull();
    expect(detailEl!.textContent).toContain('常规夜行');

    // Locked difficulty ('ashen') is keyboard/click inspectable (aria-disabled="true", NOT disabled=true)
    const chips = host.querySelectorAll('.nc-basecamp-loadout-chip');
    const ashenBtn = chips.find((c) => c.dataset.difficultyId === 'ashen')!;
    expect(ashenBtn).toBeDefined();
    expect(ashenBtn.disabled).toBe(false);
    expect(ashenBtn.getAttribute('aria-disabled')).toBe('true');

    // Clicking locked chip NEVER selects it, AND updates inline detail readout with exact unlock condition!
    ashenBtn.click();
    expect(onSelectDiff).not.toHaveBeenCalled();
    expect(detailEl!.textContent).toContain('灰烬深夜');
    expect(detailEl!.textContent).toContain('12');

    // Focusing an unlocked starting relic shows its upside/downside inline
    const lanternBtn = chips.find((c) => c.dataset.relicId === 'relic_night_lantern')!;
    expect(lanternBtn).toBeDefined();
    lanternBtn.focus();
    expect(detailEl!.textContent).toContain('夜巡竹灯');
    expect(detailEl!.textContent).toMatch(/增益|视野/);

    ctrl.destroy();
  });

  it('R39 P1-2: pactReplaceModal displays incoming creature Clan & WuXing Element in text header', () => {
    const host = installDom();
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
      onCancel: vi.fn(),
    });
    modal.open({
      targetIndex: 0,
      targetName: '铭印兽',
      targetSpeciesId: 'seal_inscribe',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 68,
      recommendedSlotIndex: 1,
      slots: [
        {
          slotIndex: 0,
          unit: {
            instanceId: 'a0',
            speciesId: 'echo_eave',
            name: '檐鸣兽',
            clan: 'echo',
            element: 'metal',
            hp: 78,
            maxHp: 100,
            shield: 0,
            charge: 2,
            maxCharge: 4,
            weakness: 0,
            isActive: true,
            isBoss: false,
            hostility: 0,
            row: 'front',
            side: 'ally',
            affixes: [],
          },
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: {
            instanceId: 'a1',
            speciesId: 'corrode_moss',
            name: '苔蚀兽',
            clan: 'corrode',
            element: 'wood',
            hp: 0,
            maxHp: 86,
            shield: 0,
            charge: 0,
            maxCharge: 4,
            weakness: 0,
            isActive: false,
            isBoss: false,
            hostility: 0,
            row: 'back',
            side: 'ally',
            affixes: [],
          },
          isLivingActive: false,
          isRecommended: true,
        },
      ],
    });

    const header = host.querySelector('.nc-pact-replace-header');
    expect(header).not.toBeNull();
    expect(header!.textContent).toContain('铭印兽');
    expect(header!.textContent).toContain('刻印族');
    expect(header!.textContent).toContain('土行');
    modal.destroy();
  });

  it('R39 P1-3 + mon-core FYI: HUD topbar labels 本层敌意 with tooltip/aria-label and hides explore chasing pill during battle', () => {
    const host = installDom();
    const hud = mountHud(host as unknown as HTMLElement);
    const baseVm: UiViewModel = {
      phase: 'explore',
      seedLabel: '种子 · 42',
      dungeon: {
        floor: 1,
        maxFloor: 5,
        floorTitle: '残灯外庭',
        turn: 6,
        floorHostility: 12,
        chasingCount: 1,
        playerX: 4,
        playerY: 4,
        width: 10,
        height: 10,
        cells: [],
        encounters: [],
        shrines: [],
        sanctuaries: [],
      } as unknown as UiViewModel['dungeon'],
      party: [],
      relics: [],
      codex: {
        boundSpeciesCount: 3,
        totalSpecies: 48,
        completionPct: 6,
        globalBonusPct: 0.6,
        globalBonusSummary: '下局全员 +0.6%',
        discoveredCount: 3,
        entries: [],
      },
      battle: null,
      settlement: null,
      latestEventLine: '',
      audioMuted: false,
    };

    hud.update(baseVm);
    const metaPills = host.querySelectorAll('.nc-meta-pill');
    const hostilityPill = metaPills.find((p) => p.textContent.includes('本层敌意'));
    expect(hostilityPill, 'Topbar hostility pill should explicitly say 本层敌意').toBeDefined();
    expect(hostilityPill!.title.length).toBeGreaterThan(6);
    expect(hostilityPill!.getAttribute('aria-label')).toContain('本层敌意');

    const chasingPill = host.querySelector('.nc-chasing-pill');
    expect(chasingPill?.hidden).toBe(false);

    // Entering battle MUST hide the exploration-only chasing pill
    hud.update({ ...baseVm, phase: 'battle' });
    expect(chasingPill?.hidden).toBe(true);

    hud.destroy();
  });

  it('R39 P1-4: Base Camp discovered-but-locked starter portrait keeps globalAlpha >= 0.75 (never 0.42)', () => {
    const host = installDom();
    // seal_vermilion is discovered (seenCount=1) but locked (<3 seal clan bound)
    const meta = makeMetaWithBoundAndSeen(
      ['echo_eave', 'corrode_moss', 'ember_candle'],
      ['seal_vermilion'],
    );
    const view = buildLiveBaseCampView({ meta, content: CONTENT_PACK });
    const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const lowAlphas = recordedCanvasAlphas.filter((a) => a > 0 && a < 0.75);
    expect(lowAlphas, 'No locked-discovered portrait should drop below 0.75 alpha').toEqual([]);
    ctrl.destroy();
  });

  it('R39 P1-5: Rapid double-click on battle back-row ally pedestal within 300ms dispatches only 1 switch_active', () => {
    installDom();
    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    const canvas = (scene.game as { canvas: unknown }).canvas;
    const dispatched: unknown[] = [];
    scene.battleEntrance = {
      isActive: () => false,
      getSnapshot: () => ({ active: false, renderScene: 'battle', phase: 'idle', hudAlpha: 1 }),
      update: () => false,
    };
    scene.currentVm = { phase: 'battle', battle: { phase: 'battle', foes: [] } };
    scene.unlockAudioIfNeeded = () => {};
    scene.canInteractWithBattleStage = () => true;
    scene.clearBattleStageHover = () => {};
    scene.hitTestStageBackAllyPartyIndex = () => 1;
    scene.hitTestStageClickableFoeSlotIndex = () => null;
    scene.redrawStage = () => {};
    scene.dispatch = (input: unknown) => {
      dispatched.push(input);
    };

    const pointer = { button: 0, x: 196, y: 222, event: { target: canvas } };
    const handler = scene.handleStagePointerDown as (p: unknown) => void;
    const update = (scene.update as (time: number, delta: number) => void).bind(scene);

    // Click 1 -> switches to slot 1
    handler(pointer);
    // Rapid double-click 120ms later (monotonic dtSec) on same pedestal coordinates -> MUST be ignored!
    update(50, 50);
    update(100, 50);
    update(120, 20);
    handler(pointer);
    expect(dispatched).toHaveLength(1);

    // Click after 320ms total monotonic cooldown -> allowed!
    update(170, 50);
    update(220, 50);
    update(270, 50);
    update(320, 50);
    handler(pointer);
    expect(dispatched).toHaveLength(2);
  });

  it('R39 P1-6 + P2-7 + P2-10: sole squad member disables remove, synergy wraps cleanly with title, and keyboard focus survives click re-render', () => {
    const host = installDom();
    const meta = makeMetaWithBoundAndSeen([
      'echo_eave',
      'corrode_moss',
      'ember_candle',
      'corrode_salt',
      'corrode_rust',
    ]);
    const singleView = buildLiveBaseCampView({
      meta: { ...meta, selectedStarterIds: ['echo_eave'] },
      content: CONTENT_PACK,
    });

    let currentView = singleView;
    const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
      onToggleStarter: (id) => {
        const nextIds = currentView.selectedStarterIds.includes(id)
          ? currentView.selectedStarterIds.filter((s) => s !== id)
          : [...currentView.selectedStarterIds, id];
        currentView = buildLiveBaseCampView({
          meta: { ...meta, selectedStarterIds: nextIds },
          content: CONTENT_PACK,
        });
        ctrl.update(currentView, { isPreview: false, reducedMotion: true });
      },
      onStartRun: vi.fn(),
    });
    ctrl.update(currentView, { isPreview: false, reducedMotion: true });

    // P2-7: sole remaining squad member disables 移出 button AND sole selected roster card
    const removeBtn = host.querySelector('.nc-basecamp-remove-btn');
    expect(removeBtn?.disabled).toBe(true);
    expect(removeBtn?.title).toContain('至少保留 1 只');
    const selectedCard = host.querySelector('.nc-starter-card--selected');
    expect(selectedCard?.disabled).toBe(true);
    expect(selectedCard?.textContent).toContain('至少保留 1 只');

    // P1-6: synergy element carries full title attribute
    const synergyEl = host.querySelector('.nc-basecamp-synergy');
    expect(synergyEl?.title).toBe(synergyEl?.textContent);

    // P2-10: clicking an unlocked starter card with focus preserves focus on that species card after re-render
    const unlockCard = host
      .querySelectorAll('.nc-starter-card')
      .find((c) => c.dataset.speciesId === 'corrode_moss')!;
    expect(unlockCard).toBeDefined();
    unlockCard.focus();
    unlockCard.click();
    expect(activeDoc?.activeElement?.dataset.speciesId).toBe('corrode_moss');

    ctrl.destroy();
  });

  it('Live 16781 Catches: preview BaseCamp matches real M3 dynamic starter pool & Settlement omits [B] hint without onReturnToBaseCamp', () => {
    const expectedStarterPoolIds = new Set<string>([
      ...SANCTUARY_DEFAULT_STARTER_SPECIES_IDS,
      ...SANCTUARY_UNLOCK_RULES.flatMap((rule) =>
        rule.reward.kind === 'starter_species' ? [rule.reward.speciesId] : [],
      ),
    ]);
    // Preview Base Camp matches authoritative Sanctuary starter pool dynamically
    const preview = createPreviewBaseCampView();
    expect(preview.starters.length).toBe(expectedStarterPoolIds.size);
    const nonStarterSpecies = CONTENT_PACK.species.find((s) => !expectedStarterPoolIds.has(s.id));
    expect(nonStarterSpecies).toBeDefined();
    expect(preview.starters.some((s) => s.speciesId === nonStarterSpecies!.id)).toBe(false);
    expect(preview.starters.some((s) => s.speciesId === 'seal_stele')).toBe(true);

    // Settlement omits （按 [B] 返回据点整备） when onReturnToBaseCamp is not wired
    const host = installDom();
    const settle = mountSettlementOverlay(host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    settle.update(
      {
        outcome: 'victory',
        floorReached: 5,
        maxFloor: 5,
        turnsElapsed: 20,
        newlyBoundSpecies: ['seal_stele'],
        newlyBoundBeasts: [{ speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' }],
        relicsCollected: 2,
        battlesWon: 8,
        pactsSucceeded: 2,
        pactsAttempted: 3,
        codexBoundCount: 4,
        previousCodexBoundCount: 3,
        codexTotalSpecies: 48,
        nextRunBonusPct: 0.8,
        nextRunBonusLabel: '+0.8%',
        runBonusDeltaLabel: '+0.2%',
      },
      {
        boundSpeciesCount: 4,
        totalSpecies: 48,
        completionPct: 8,
        globalBonusPct: 0.8,
        globalBonusSummary: '下局全员 +0.8%',
        discoveredCount: 6,
        entries: [],
      },
      false,
      { reducedMotion: true },
    );
    const banner = host.querySelector('.nc-settlement-unlock-banner');
    expect(banner?.textContent).not.toContain('按 [B] 返回据点整备');
    settle.destroy();
  });

  it('R39 P2-8, P2-9, P2-11, P2-12 + reduced-motion backdrop-filter & Codex scroll cue CSS guards', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const baseCampSrc = fs.readFileSync(path.resolve('src/ui/baseCampOverlay.ts'), 'utf8');

    // P2-13: zero 🔒 emoji in source
    expect(baseCampSrc).not.toContain('\u{1F512}');
    expect(findForbiddenTerm(baseCampSrc)).toBeNull();

    // P1-6: .nc-basecamp-synergy does NOT clip with white-space: nowrap
    const synergyBlock = /\.nc-basecamp-synergy\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(synergyBlock).not.toMatch(/white-space:\s*nowrap/);

    // P2-8: Base Camp harvest portrait & clan/element pills use --nc-border-strong (>= 3.66:1)
    const harvestPortraitBlock = /\.nc-basecamp-harvest-portrait\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(harvestPortraitBlock).toContain('var(--nc-border-strong)');
    const pillBlock = /\.nc-basecamp-pill-clan,\s*\.nc-basecamp-pill-el\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(pillBlock).toContain('var(--nc-border-strong)');

    // P2-9: .nc-floor-chip--clear uses --nc-ally-teal (>= 6.1:1) instead of --nc-jade-mid (2.81:1)
    const floorClearBlock = /\.nc-floor-chip--clear\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(floorClearBlock).toContain('var(--nc-ally-teal)');

    // P2-11: @media (max-height: 780px) compacts .nc-settlement-card for 1280x720 fit
    expect(css).toMatch(/@media\s*\(max-height:\s*780px\)[\s\S]*?\.nc-settlement-card/);

    // P2-12: narrow breakpoint <=960px docks .nc-coach-strip--battle full-width (never 80px sliver)
    expect(css).toMatch(/@media\s*\(max-width:\s*960px\)[\s\S]*?\.nc-coach-strip--battle/);

    // Low-stimulus / reduced-motion disables expensive backdrop-filter blur
    expect(css).toMatch(/\[data-nc-motion="reduced"\][\s\S]*?backdrop-filter:\s*none/);

    // R40 Blocker 1: Base Camp @media (max-height: 780px) compaction MUST appear AFTER Base Camp base rules
    // and override inline portrait canvas dimensions with !important
    const baseLoadoutDetailIdx = css.indexOf('.nc-basecamp-loadout-detail {');
    const baseCamp780Idx = css.indexOf('/* Base Camp Responsive Proportions: 1280x720');
    expect(baseCamp780Idx).toBeGreaterThan(baseLoadoutDetailIdx);
    const baseCamp780Block = css.slice(baseCamp780Idx, css.indexOf('/* Base Camp Responsive Proportions: 1024x640'));
    expect(baseCamp780Block).toContain('width: 376px;');
    expect(baseCamp780Block).toContain('width: 32px !important;');
    expect(baseCamp780Block).toContain('height: 32px !important;');
    expect(baseCamp780Block).toContain('flex-flow: row wrap;');
    expect(baseCamp780Block).toContain('line-clamp: 2;');

    // R40 Blocker 2 + R44-C: Dedicated non-overlapping .nc-codex-scroll-cue footer keeps >= 24px height for 12px cue text
    expect(css).not.toMatch(/\.nc-codex-detail-pane::after\b/);
    const codexScrollCueBlock = /\.nc-codex-scroll-cue\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(codexScrollCueBlock).not.toMatch(/height:\s*1[0-9]px/);
    expect(codexScrollCueBlock).toMatch(/height:\s*2[4-8]px/);
  });
});
