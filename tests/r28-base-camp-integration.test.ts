import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: { style: { cursor: '' } } };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm, SANCTUARY_UNLOCK_RULES } from '../src/data/index';
import {
  createDefaultMetaProgress,
  evaluateMetaProgress,
  settleRunToMeta,
  type MetaProgress,
} from '../src/save/storage';
import {
  buildPreRunSettlementBaseline,
  ExploreScene,
} from '../src/scenes/ExploreScene';
import { createRun, type RunState } from '../src/sim/index';
import { mountBaseCampOverlay } from '../src/ui/baseCampOverlay';
import {
  buildLiveBaseCampView,
  createPreviewBaseCampView,
} from '../src/ui/baseCampView';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  createPreviewViewModelSource,
  parsePreviewScenario,
} from '../src/ui/previewAdapter';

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

  public appendChild<T extends FakeEl>(c: T): T {
    c.parentNode = this;
    this.children.push(c);
    return c;
  }

  public removeChild(c: FakeEl): void {
    const idx = this.children.indexOf(c);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      c.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    this.parentNode?.removeChild(this);
  }

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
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

  public click(): void {
    for (const fn of this.listeners.get('click') ?? []) {
      fn({ target: this, currentTarget: this, preventDefault() {}, stopPropagation() {} });
    }
  }

  public focus(): void {}
  public blur(): void {}

  public closest(sel: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (sel === '[role="dialog"]' && cur.getAttribute('role') === 'dialog') return cur;
      if (sel === '[hidden]' && cur.hidden) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(sel: string): FakeEl[] {
    const out: FakeEl[] = [];
    const visit = (n: FakeEl): void => {
      if (sel === '[role="dialog"]' && n.getAttribute('role') === 'dialog') out.push(n);
      else if (sel.startsWith('.') && n.classList.contains(sel.slice(1))) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return new Proxy(
      {},
      {
        get(_t, prop) {
          if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
            return () => ({ addColorStop: noop });
          }
          if (prop === 'measureText') return () => ({ width: 40 });
          if (prop === 'getTransform') return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
          return noop;
        },
        set() {
          return true;
        },
      },
    ) as unknown as CanvasRenderingContext2D;
  }
}

const DOM_KEYS = ['document', 'window', 'Element', 'HTMLElement', 'HTMLButtonElement', 'Node'] as const;

let restoreDom: (() => void) | null = null;

function installDom(): FakeEl {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  const host = new FakeEl('div');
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

function makeMetaWithBoundSpecies(boundIds: readonly string[], runsCompleted = 0): MetaProgress {
  const base = createDefaultMetaProgress(CONTENT_PACK);
  const entries = { ...base.codex.entries };
  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  const pactedSpeciesCount = Object.values(entries).filter((e) => e.pactedCount > 0).length;
  const totalSpeciesCount = CONTENT_PACK.species.length;
  const globalBonusBp = Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount));
  return {
    ...base,
    codex: {
      entries,
      pactedSpeciesCount,
      totalSpeciesCount,
      globalBonusBp,
    },
    bestFloor: runsCompleted > 0 ? 5 : 3,
    runsAttempted: 4,
    runsCompleted,
  };
}

describe('R28 Base Camp End-to-End M3 Integration (Save v2 + Loadout + Preview + Ink-Ash CSS)', () => {
  it('parses ?preview=base_camp / basecamp / hub and produces frozen preview BaseCampView with M3 loadout options', () => {
    expect(parsePreviewScenario('?preview=base_camp')).toBe('base_camp');
    expect(parsePreviewScenario('?preview=basecamp')).toBe('base_camp');
    expect(parsePreviewScenario('?preview=hub')).toBe('base_camp');

    const src = createPreviewViewModelSource('base_camp');
    expect(src.mode).toBe('preview');
    expect(src.getSnapshot().phase).toBe('explore');

    const bc = createPreviewBaseCampView();
    expect(Object.isFrozen(bc)).toBe(true);
    expect(bc.selectedStarterIds.length).toBe(3);
    expect(bc.lastRun?.newlyBoundBeasts.length).toBeGreaterThanOrEqual(2);
    expect(bc.lastRun?.unlockNotices.length).toBeGreaterThanOrEqual(2);
    expect(bc.startingRelicOptions?.length).toBeGreaterThan(0);
    expect(bc.difficultyOptions?.length).toBeGreaterThanOrEqual(2);
  });

  it('buildLiveBaseCampView projects exact M3 evaluateMetaProgress starter rules, starting relics, difficulties, and lastRunUnlocks', () => {
    // 3 corrode + 3 others = 6 bound unlocks corrode_rust (corrode>=3) + relic_night_lantern (6 bound) + abyssal (1 win)
    const corrodeIds = CONTENT_PACK.species.filter((s) => s.clan === 'corrode').slice(0, 3).map((s) => s.id);
    const sixBound = [...corrodeIds, 'echo_eave', 'ember_candle', 'seal_stele'];
    const baseMeta = makeMetaWithBoundSpecies(sixBound, 1);
    const evalRes = evaluateMetaProgress(baseMeta, CONTENT_PACK);
    expect(evalRes.unlockedStarterIds).toContain('corrode_rust');
    expect(evalRes.unlockedStartingRelicIds.length).toBeGreaterThanOrEqual(1);
    expect(evalRes.unlockedDifficultyIds).toContain('abyssal');

    const view = buildLiveBaseCampView({
      content: CONTENT_PACK,
      meta: baseMeta,
      relicsCollected: 3,
    });

    const expectedStarterPool = new Set<string>(evalRes.unlockedStarterIds);
    for (const r of evalRes.rules) {
      if (r.rule.reward.kind === 'starter_species') {
        expectedStarterPool.add(r.rule.reward.speciesId);
      }
    }

    // Live Base Camp restricts roster to the true M3 unlockable starter pool
    expect(view.starters.length).toBe(expectedStarterPool.size);
    expect(view.unlockedCount).toBe(evalRes.unlockedStarterIds.length);
    expect(view.lockedCount).toBe(expectedStarterPool.size - evalRes.unlockedStarterIds.length);

    // Every locked starter shows exact missing unlock condition and X/Y progress
    const locked = view.starters.filter((s) => s.state === 'locked');
    expect(locked.length).toBeGreaterThan(0);
    for (const entry of locked) {
      expect(entry.unlockConditionLabel).toContain('差：');
      expect(entry.unlockProgressLabel).toMatch(/\d+\/\d+/);
    }

    // Starting relics & difficulties project unlocked vs locked cleanly
    expect(view.startingRelicOptions!.some((r) => r.unlocked)).toBe(true);
    expect(view.startingRelicOptions!.some((r) => !r.unlocked)).toBe(true);
    expect(view.difficultyOptions!.some((d) => d.id === 'standard' && d.unlocked)).toBe(true);
    expect(view.difficultyOptions!.some((d) => d.id === 'abyssal' && d.unlocked)).toBe(true);
  });

  it('baseCampOverlay renders starting relic & difficulty chips, fires selection callbacks on unlocked chips, and blocks locked chips', () => {
    const host = installDom();
    const onSelectRelic = vi.fn();
    const onSelectDiff = vi.fn();

    const meta = makeMetaWithBoundSpecies(
      ['echo_eave', 'corrode_moss', 'ember_candle', 'seal_stele', 'corrode_rust', 'echo_well'],
      1,
    );
    const view = buildLiveBaseCampView({ content: CONTENT_PACK, meta });

    const ctrl = mountBaseCampOverlay(host as unknown as HTMLElement, {
      onSelectStartingRelic: onSelectRelic,
      onSelectDifficulty: onSelectDiff,
      onStartRun: vi.fn(),
    });
    ctrl.update(view, { isPreview: false, reducedMotion: true });

    const chips = host.querySelectorAll('.nc-basecamp-loadout-chip');
    expect(chips.length).toBeGreaterThanOrEqual(4);

    // Click unlocked difficulty ('abyssal')
    const abyssalBtn = chips.find((c) => c.dataset.difficultyId === 'abyssal');
    expect(abyssalBtn).toBeDefined();
    expect(abyssalBtn!.disabled).toBe(false);
    abyssalBtn!.click();
    expect(onSelectDiff).toHaveBeenCalledWith('abyssal');

    // Locked difficulty ('ashen' requires 12 bound) uses aria-disabled so users can inspect its unlock rule while blocking selection
    const ashenBtn = chips.find((c) => c.dataset.difficultyId === 'ashen');
    expect(ashenBtn).toBeDefined();
    expect(ashenBtn!.getAttribute('aria-disabled')).toBe('true');
    expect(ashenBtn!.title).toContain('未解锁');
    ashenBtn!.click();
    expect(onSelectDiff).not.toHaveBeenCalledWith('ashen');

    // Click unlocked starting relic
    const unlockedRelic = view.startingRelicOptions!.find((r) => r.unlocked)!;
    const relicBtn = chips.find((c) => c.dataset.relicId === unlockedRelic.id);
    expect(relicBtn).toBeDefined();
    expect(relicBtn!.disabled).toBe(false);
    relicBtn!.click();
    expect(onSelectRelic).toHaveBeenCalledWith(unlockedRelic.id);

    ctrl.destroy();
    expect(host.children).toHaveLength(0);
  });

  it('ExploreScene runs full M3 Base Camp flow (Settlement -> Base Camp -> select unlocked squad/relic/difficulty -> Embark with real Loadout)', () => {
    installDom();
    const corrodeIds = CONTENT_PACK.species.filter((s) => s.clan === 'corrode').slice(0, 3).map((s) => s.id);
    const sixBound = [...corrodeIds, 'echo_eave', 'ember_candle', 'seal_stele'];
    const baseMeta = makeMetaWithBoundSpecies(sixBound, 1);
    const baseRun = createRun(42, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    // Synthesize terminal victory state to verify settleRunToMeta + victory carryover copy
    const terminalRun: RunState = {
      ...baseRun,
      phase: 'victory',
      codex: baseMeta.codex,
      stats: {
        ...baseRun.stats,
        maxFloorReached: 5,
        battlesWon: 9,
        newlyPactedSpeciesIds: ['corrode_rust'],
      },
    };

    // Verify liveAdapter victory carryover text says 跨局永久留存 (NOT 战败不重置)
    const victoryVm = projectRunStateToViewModel(terminalRun, { content: CONTENT_PACK });
    expect(victoryVm.settlement?.carryoverBullets?.join(' ')).toContain('跨局永久留存');
    expect(victoryVm.settlement?.carryoverBullets?.join(' ')).not.toContain('战败不重置');

    const defeatVm = projectRunStateToViewModel(
      { ...terminalRun, phase: 'gameover' },
      { content: CONTENT_PACK },
    );
    expect(defeatVm.settlement?.carryoverBullets?.join(' ')).toContain('战败不重置');

    // Wire ExploreScene internal Base Camp methods against real M3 progression APIs
    const settledMeta = settleRunToMeta(baseMeta, terminalRun, CONTENT_PACK);
    const scene = new ExploreScene() as unknown as Record<string, unknown>;
    const audioSpy = vi.fn();
    scene.isPreview = false;
    scene.persistRun = false;
    scene.persistMeta = false;
    scene.runState = terminalRun;
    scene.metaProgress = settledMeta;
    scene.audio = {
      playCue: audioSpy,
      unlock: vi.fn(),
      isUnlocked: () => true,
      startAmbience: vi.fn(),
      prewarm: vi.fn(),
    };
    scene.bossCoachDismissed = true;
    scene.vfx = { clear: vi.fn() };
    scene.battleEntrance = { reset: vi.fn(), isActive: () => false, getSnapshot: () => ({ active: false, renderScene: 'explore', hudAlpha: 1 }) };
    scene.hud = { clearSkillInspect: vi.fn(), update: vi.fn() };
    const prewarmSpy = vi.fn();
    scene.prewarmFloorAssets = prewarmSpy;
    scene.refreshViewModel = vi.fn();
    scene.redrawStage = vi.fn();

    // 1. Enter Base Camp from Settlement
    (scene.openBaseCampFromSettlement as () => void).call(scene);
    expect(scene.baseCampOpen).toBe(true);

    // 2. Replace ember_candle with newly unlocked corrode_rust, promote corrode_rust to lead, select unlocked starting relic & abyssal difficulty
    const unlockedRelicId = evaluateMetaProgress(settledMeta, CONTENT_PACK).unlockedStartingRelicIds[0]!;
    (scene.handleBaseCampToggleStarter as (id: string) => void).call(scene, 'ember_candle');
    (scene.handleBaseCampToggleStarter as (id: string) => void).call(scene, 'corrode_rust');
    (scene.handleBaseCampPromoteLead as (id: string) => void).call(scene, 'corrode_rust');
    (scene.handleBaseCampSelectRelic as (id: string | null) => void).call(scene, unlockedRelicId);
    (scene.handleBaseCampSelectDifficulty as (id: string) => void).call(scene, 'abyssal');

    const updatedMeta = scene.metaProgress as MetaProgress;
    expect(updatedMeta.selectedStarterIds).toEqual(['corrode_rust', 'echo_eave', 'corrode_moss']);
    expect(updatedMeta.selectedStartingRelicId).toBe(unlockedRelicId);
    expect(updatedMeta.selectedDifficultyId).toBe('abyssal');

    // 3. Embark from Base Camp -> creates fresh live RunState with chosen squad, starting relic, and difficulty!
    (scene.embarkFromBaseCamp as () => void).call(scene);
    expect(scene.baseCampOpen).toBe(false);
    expect(scene.bossCoachDismissed).toBe(false);
    expect(prewarmSpy).toHaveBeenCalledTimes(1);
    const embarked = scene.runState as RunState;
    expect(embarked.phase).toBe('explore');
    expect(embarked.floor).toBe(1);
    expect(embarked.party.members.map((m) => m.speciesId)).toEqual([
      'corrode_rust',
      'echo_eave',
      'corrode_moss',
    ]);
    expect(embarked.relics.some((r) => r.id === unlockedRelicId)).toBe(true);
    expect(embarked.difficultyId).toBe('abyssal');
  });

  it('enforces Base Camp & Settlement CSS redlines (z-index stack, >=12px floor, zero #FFF/#000, zero forbidden terms)', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const baseCampViewSrc = fs.readFileSync(path.resolve('src/ui/baseCampView.ts'), 'utf8');
    const baseCampOverlaySrc = fs.readFileSync(path.resolve('src/ui/baseCampOverlay.ts'), 'utf8');
    const settlementSrc = fs.readFileSync(path.resolve('src/ui/settlementOverlay.ts'), 'utf8');

    // Strict z-index hierarchy: settlement(60) < basecamp(65) < pact-replace(75) < codex(90)
    const zOf = (cls: string): number => {
      const m = new RegExp(`\\.${cls}\\s*\\{[^}]*z-index:\\s*(\\d+)`).exec(css);
      return Number.parseInt(m?.[1] ?? '-1', 10);
    };
    expect(zOf('nc-settlement-backdrop')).toBe(60);
    expect(zOf('nc-basecamp-backdrop')).toBe(65);
    expect(zOf('nc-pact-replace-backdrop')).toBe(75);
    expect(zOf('nc-codex-backdrop')).toBe(90);

    // Key new Base Camp & flip/ding selectors exist in stylesheet
    for (const token of [
      '.nc-settlement-beast-chip--sealed',
      '.nc-settlement-beast-chip--revealed',
      '.nc-settlement-unlock-banner--ding',
      '.nc-basecamp-backdrop',
      '.nc-basecamp-shell',
      '.nc-basecamp-loadout-section',
      '.nc-btn.nc-basecamp-loadout-chip.nc-basecamp-loadout-chip--selected',
      '.nc-btn.nc-basecamp-loadout-chip--locked',
      '.nc-starter-card--selected',
      '.nc-starter-card--unlocked',
      '.nc-starter-card--locked',
      '.nc-starter-lock-reason',
    ]) {
      expect(css, `CSS defines ${token}`).toContain(token);
    }

    // R35 P1-1: sealed cards/chips keep opacity: 1 (no 0.60 contrast degradation) & .nc-starter-habitat uses --nc-text-secondary
    const sealedSettlementBlock = /\.nc-settlement-beast-chip--sealed[\s\S]*?\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(sealedSettlementBlock).not.toMatch(/opacity:\s*0\.[0-8]/);
    const sealedHarvestBlock = /\.nc-basecamp-harvest-card--sealed\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(sealedHarvestBlock).not.toMatch(/opacity:\s*0\.[0-8]/);
    const habitatBlock = /\.nc-starter-habitat\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(habitatBlock).toMatch(/color:\s*var\(--nc-text-secondary\)/);

    // R35 P1-2 + R36 P1-2: selected loadout chip keeps golden lacquer styling in disabled AND live hover states
    expect(css).toContain(
      '.nc-btn.nc-basecamp-loadout-chip:hover:not(:disabled):not(.nc-basecamp-loadout-chip--locked):not(.nc-basecamp-loadout-chip--selected)',
    );
    expect(css).toContain(
      '.nc-btn.nc-basecamp-loadout-chip.nc-basecamp-loadout-chip--selected:disabled',
    );
    expect(css).toContain(
      '.nc-btn.nc-basecamp-loadout-chip.nc-basecamp-loadout-chip--selected:hover:not(:disabled)',
    );

    // R36 P2 + Track B S2: compact <=1120px/<=680px breakpoint keeps squad-col & slot padding/gap <= base 1280x720
    const baseCampCompactBlock =
      /@media\s*\(max-width:\s*1120px\),\s*\(max-height:\s*680px\)\s*\{(?:(?!@media)[\s\S])*?\.nc-basecamp-squad-col[\s\S]*?\n\}/.exec(
        css,
      )?.[0] ?? '';
    expect(baseCampCompactBlock).toContain('.nc-basecamp-squad-col');
    const compactSquadColBlock =
      /\.nc-basecamp-squad-col\s*\{([^}]*)\}/.exec(baseCampCompactBlock)?.[1] ?? '';
    expect(compactSquadColBlock).toContain('padding: 6px 8px 0;');
    const compactSquadGapMatch = /gap:\s*(\d+)px;/.exec(compactSquadColBlock);
    expect(compactSquadGapMatch).not.toBeNull();
    expect(Number(compactSquadGapMatch![1])).toBeGreaterThan(0);
    expect(Number(compactSquadGapMatch![1])).toBeLessThanOrEqual(4);
    const compactSlotBlock =
      /\.nc-basecamp-slot\s*\{([^}]*)\}/.exec(baseCampCompactBlock)?.[1] ?? '';
    expect(compactSlotBlock).toContain('padding: 4px 7px;');
    expect(compactSlotBlock).toContain('gap: 2px 5px;');

    // Live 1280x720 screenshot regression guard: single-row harvest/unlock ribbons + zero sticky-bar bottom peek
    const harvestCardsBlock = /\.nc-basecamp-harvest-cards\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(harvestCardsBlock).toMatch(/flex-wrap:\s*nowrap/);
    const unlockStripBlock = /\.nc-basecamp-unlock-strip\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(unlockStripBlock).toMatch(/flex-wrap:\s*nowrap/);
    const squadColBlock = /\.nc-basecamp-squad-col\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(squadColBlock).toMatch(/padding:\s*\d+px\s+\d+px\s+0;/);

    // R35 P1-3: Settlement overlay banner copy is truthful (never falsely claims every newly bound beast unlocks a starter)
    expect(settlementSrc).not.toContain('解锁据点新可选夜兽（+${newlyBoundCount} 种）');
    expect(settlementSrc).toContain('unlockNoticeTitles');

    // R35 P2-2: Base Camp overlay ARIA & IME/repeat guards
    expect(baseCampOverlaySrc).toContain("aria-label', '兽谱收录进度'");
    expect(baseCampOverlaySrc).toContain("role', 'status'");
    expect(baseCampOverlaySrc).toContain('event.isComposing');

    // Zero forbidden terms and zero pure #FFF/#000 across all Base Camp & Settlement files
    for (const [name, src] of [
      ['styles.css', css],
      ['baseCampView.ts', baseCampViewSrc],
      ['baseCampOverlay.ts', baseCampOverlaySrc],
      ['settlementOverlay.ts', settlementSrc],
    ] as const) {
      expect(findForbiddenTerm(src), `No forbidden terms in ${name}`).toBeNull();
      expect(src, `No pure #FFF/#000 in ${name}`).not.toMatch(/#(?:fff|ffffff|000|000000)\b/i);
    }
  });

  it('preserves real M3 lastRunUnlocks in live persistent play after mid-run codex persistence (R36 P1-3)', () => {
    const store = new Map<string, string>();
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, String(v));
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
        clear: () => {
          store.clear();
        },
      },
    });

    try {
      const sealSteleRule = SANCTUARY_UNLOCK_RULES.find(
        (r) => r.reward.kind === 'starter_species' && r.reward.speciesId === 'seal_stele',
      );
      expect(sealSteleRule).toBeDefined();
      const sealSteleThreshold =
        sealSteleRule!.condition.kind === 'codex_bound_count' ? sealSteleRule!.condition.count : 5;

      const nightLanternRule = SANCTUARY_UNLOCK_RULES.find(
        (r) => r.reward.kind === 'starting_relic' && r.reward.relicId === 'relic_night_lantern',
      );
      expect(nightLanternRule).toBeDefined();
      const nightLanternThreshold =
        nightLanternRule!.condition.kind === 'codex_bound_count'
          ? nightLanternRule!.condition.count
          : 6;
      const nightLanternTitle = nightLanternRule!.title;

      const corrodeRustRule = SANCTUARY_UNLOCK_RULES.find(
        (r) => r.reward.kind === 'starter_species' && r.reward.speciesId === 'corrode_rust',
      );
      const corrodeRustThreshold =
        corrodeRustRule?.condition.kind === 'clan_bound_count' ? corrodeRustRule.condition.count : 3;

      // Dynamically derive Run-1 pre-run & mid-run species counts from SANCTUARY_UNLOCK_RULES
      // so the test stays green under both the 5/6 curve and @mon-content's 4/5 Run-1 unlock curve.
      const defaultStarterIds = ['echo_eave', 'corrode_moss', 'ember_candle'] as const;
      const corrodeExtras = ['corrode_salt', 'corrode_rust'] as const;
      const preRunExtraCount = Math.max(0, sealSteleThreshold - defaultStarterIds.length - 1);
      const preRunSpeciesIds: readonly string[] = [
        ...defaultStarterIds,
        ...corrodeExtras.slice(0, preRunExtraCount),
      ];
      const run1PactSpeciesId = corrodeExtras[preRunExtraCount] ?? 'corrode_thorn';
      const midRunSpeciesIds: readonly string[] = [...preRunSpeciesIds, run1PactSpeciesId];
      const run1CorrodeCount = midRunSpeciesIds.filter(
        (id) => CONTENT_PACK.species.find((s) => s.id === id)?.clan === 'corrode',
      ).length;
      const run1CrossesCorrodeRust = run1CorrodeCount >= corrodeRustThreshold;

      const preRunMeta = makeMetaWithBoundSpecies(preRunSpeciesIds);
      const baseRun = createRun(90210, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        maxFloors: 5,
        content: CONTENT_PACK,
        codex: preRunMeta.codex,
      });

      // Step 1 (mid-run): player pacts run1PactSpeciesId -> codex reaches sealSteleThreshold, still non-terminal
      const midRunCodex = makeMetaWithBoundSpecies(midRunSpeciesIds).codex;
      const afterPactState: RunState = {
        ...baseRun,
        codex: midRunCodex,
        stats: {
          ...baseRun.stats,
          newlyPactedSpeciesIds: [run1PactSpeciesId],
        },
      };

      // Construct minimal live ExploreScene with persistMeta=true and execute real persistProgressAfterStep()
      const scene = Object.create(ExploreScene.prototype) as Record<string, unknown>;
      scene.isPreview = false;
      scene.persistRun = false;
      scene.persistMeta = true;
      scene.metaProgress = preRunMeta;
      scene.preRunBestFloor = preRunMeta.bestFloor;
      scene.preRunUnlockedRelicIds = [...preRunMeta.unlockedRelicIds];
      scene.hasSavedProgress = false;
      scene.saveWriteFailed = false;
      scene.saveNotice = null;
      scene.runSaveDirty = false;
      scene.pendingRunSaveTimer = null;
      scene.cancelPendingRunSave = () => {};
      scene.scheduleDebouncedRunSave = () => {};

      // Mid-run persistence immediately writes the new codex to metaProgress (crash-safe)
      (
        scene.persistProgressAfterStep as (
          prevState: RunState,
          nextState: RunState,
          input: { type: string },
        ) => void
      ).call(scene, baseRun, afterPactState, { type: 'attempt_pact' });

      const midMeta = scene.metaProgress as MetaProgress;
      expect(midMeta.codex.pactedSpeciesCount).toBe(sealSteleThreshold);

      // Step 2 (run end): party falls -> gameover!
      const terminalState: RunState = {
        ...afterPactState,
        phase: 'gameover',
      };
      (
        scene.persistProgressAfterStep as (
          prevState: RunState,
          nextState: RunState,
          input: { type: string },
        ) => void
      ).call(scene, afterPactState, terminalState, { type: 'use_skill' });

      const settledMeta = scene.metaProgress as MetaProgress;
      expect(settledMeta.codex.pactedSpeciesCount).toBe(sealSteleThreshold);
      const unlockTitles = (settledMeta.lastRunUnlocks ?? []).map((u) => u.title);
      expect(unlockTitles).toContain(sealSteleRule!.title);
      expect(settledMeta.unlockedStarterIds).toContain('seal_stele');
      if (run1CrossesCorrodeRust) {
        expect(unlockTitles).toContain(corrodeRustRule?.title ?? '锈蚀兽');
        expect(settledMeta.unlockedStarterIds).toContain('corrode_rust');
      }

      // Prepare Run-2 pre-threshold meta at `nightLanternThreshold - 1` (identical to `settledMeta` under both 5/6 and 4/5)
      const run2PreSpeciesIds = [...midRunSpeciesIds];
      const padCandidates = ['ember_shrine', 'seal_vermilion', 'corrode_thorn'] as const;
      for (const candidate of padCandidates) {
        if (run2PreSpeciesIds.length >= nightLanternThreshold - 1) break;
        if (!run2PreSpeciesIds.includes(candidate)) {
          run2PreSpeciesIds.push(candidate);
        }
      }
      const run2PreMeta: MetaProgress =
        run2PreSpeciesIds.length === settledMeta.codex.pactedSpeciesCount
          ? settledMeta
          : {
              ...settledMeta,
              codex: makeMetaWithBoundSpecies(run2PreSpeciesIds).codex,
            };

      // Step 3 (Run 2): re-settling at `nightLanternThreshold` ONLY emits the newly crossed Run-2 unlock (夜巡竹灯), never duplicates Run-1 unlocks
      const run2NewSpeciesId = 'echo_well';
      const run2Codex = makeMetaWithBoundSpecies([...run2PreSpeciesIds, run2NewSpeciesId]).codex;
      const run2Terminal: RunState = {
        ...terminalState,
        codex: run2Codex,
        stats: {
          ...terminalState.stats,
          newlyPactedSpeciesIds: [run2NewSpeciesId],
        },
      };
      const midRun2Meta: MetaProgress = {
        ...run2PreMeta,
        codex: run2Codex,
      };
      const run2Baseline = buildPreRunSettlementBaseline(midRun2Meta, run2Terminal, 1, []);
      const settledRun2 = settleRunToMeta(run2Baseline, run2Terminal, CONTENT_PACK);
      const run2UnlockTitles = (settledRun2.lastRunUnlocks ?? []).map((u) => u.title);
      expect(run2UnlockTitles).toEqual([nightLanternTitle]);
      expect(settledRun2.codex.pactedSpeciesCount).toBe(nightLanternThreshold);

      // Step 4 (R37 P1): Embarking Run 2 with newly unlocked unbound starter `seal_stele`
      // (`nightLanternThreshold - 1` -> `nightLanternThreshold` via createRun without entering newlyPactedSpeciesIds),
      // followed by mid-run codex persistence (e.g. seeing a wild foe) and gameover,
      // MUST still emit `夜巡竹灯` and report `lastRunPrevCodexCount === nightLanternThreshold - 1`!
      const embarkScene = Object.create(ExploreScene.prototype) as Record<string, unknown>;
      embarkScene.isPreview = false;
      embarkScene.persistRun = false;
      embarkScene.persistMeta = true;
      embarkScene.baseCampOpen = true;
      embarkScene.metaProgress = {
        ...run2PreMeta,
        selectedStarterIds: ['seal_stele', 'echo_eave', 'corrode_moss'],
      };
      embarkScene.runState = terminalState;
      embarkScene.preRunBestFloor = run2PreMeta.bestFloor;
      embarkScene.preRunUnlockedRelicIds = [...run2PreMeta.unlockedRelicIds];
      embarkScene.preRunUnboundStarterIds = [];
      embarkScene.hasSavedProgress = false;
      embarkScene.saveWriteFailed = false;
      embarkScene.saveNotice = null;
      embarkScene.runSaveDirty = false;
      embarkScene.pendingRunSaveTimer = null;
      embarkScene.chasingTrails = new Map();
      embarkScene.pactedEncounterIds = new Set();
      embarkScene.boundOutroUnitIds = new Set();
      embarkScene.encounterGlides = new Map();
      embarkScene.foeTrailHpByUid = new Map();
      embarkScene.foeTrailToneByUid = new Map();
      embarkScene.railSpriteCache = new Map();
      embarkScene.vfx = { clear: () => {} };
      embarkScene.battleEntrance = { reset: () => {} };
      embarkScene.audio = { playCue: () => {} };
      embarkScene.cancelPendingRunSave = () => {};
      embarkScene.scheduleDebouncedRunSave = () => {};
      embarkScene.clearHeldMovement = () => {};
      embarkScene.clearBattleStageHover = () => {};
      embarkScene.prewarmFloorAssets = () => {};
      embarkScene.refreshViewModel = () => {};
      embarkScene.syncAmbience = () => {};
      embarkScene.redrawStage = () => {};

      (embarkScene.embarkFromBaseCamp as () => void).call(embarkScene);
      const run2Fresh = embarkScene.runState as RunState;
      expect(run2Fresh.codex.pactedSpeciesCount).toBe(nightLanternThreshold);
      expect(run2Fresh.stats.newlyPactedSpeciesIds).toEqual([]);

      // Mid-run encounter updates seenCount -> hasCodexChanged === true -> mergeMetaFromRun persists `nightLanternThreshold`
      const run2AfterSeen: RunState = {
        ...run2Fresh,
        codex: {
          ...run2Fresh.codex,
          entries: {
            ...run2Fresh.codex.entries,
            seal_jade: {
              speciesId: 'seal_jade',
              seenCount: 1,
              pactedCount: 0,
              discoveredAffixes: [],
            },
          },
        },
      };
      (
        embarkScene.persistProgressAfterStep as (
          prevState: RunState,
          nextState: RunState,
          input: { type: string },
        ) => void
      ).call(embarkScene, run2Fresh, run2AfterSeen, { type: 'move' });
      expect((embarkScene.metaProgress as MetaProgress).codex.pactedSpeciesCount).toBe(
        nightLanternThreshold,
      );

      // Run 2 ends in gameover without wild pacts -> `夜巡竹灯` milestone MUST still unlock!
      const run2GameOver: RunState = {
        ...run2AfterSeen,
        phase: 'gameover',
      };
      (
        embarkScene.persistProgressAfterStep as (
          prevState: RunState,
          nextState: RunState,
          input: { type: string },
        ) => void
      ).call(embarkScene, run2AfterSeen, run2GameOver, { type: 'use_skill' });

      const run2Settled = embarkScene.metaProgress as MetaProgress;
      expect(run2Settled.codex.pactedSpeciesCount).toBe(nightLanternThreshold);
      expect((run2Settled.lastRunUnlocks ?? []).map((u) => u.title)).toContain(nightLanternTitle);
      expect(embarkScene.lastRunPrevCodexCount).toBe(nightLanternThreshold - 1);
    } finally {
      if (prevStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevStorage);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });
});
