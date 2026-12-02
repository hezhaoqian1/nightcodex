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
      public readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null } = {
        canvas: null,
      };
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

import type { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import type { BossStageDirector } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState, type SimEvent } from '../src/sim/index';
import type {
  BattleEventView,
  BattleView,
  RelicSynergyBadgeView,
  RelicView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Scene Test Harness (strict TS, zero `any`)
// =============================================================================

function makeDomRect(left: number, top: number, width: number, height: number): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    toJSON: () => ({}),
  } as DOMRect;
}

class FakeDomElement {
  public readonly tagName: string;
  public className = '';
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public textContent = '';
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeDomElement[] = [];
  public parentNode: FakeDomElement | null = null;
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

  public appendChild(child: FakeDomElement): FakeDomElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }
  public replaceChildren(...nodes: FakeDomElement[]): void {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(): void {}
  public removeEventListener(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public focus(): void {}
  public querySelector(_sel: string): FakeDomElement | null {
    return null;
  }
  public getBoundingClientRect(): DOMRect {
    return makeDomRect(0, 0, 120, 36);
  }
  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }
}

interface VfxInternalFlashInspection {
  readonly stageEffects: ReadonlyArray<{
    readonly kind: string;
    readonly ageMs: number;
  }>;
  readonly hitFlashes: ReadonlyArray<{
    readonly unitId: string;
    readonly ageMs: number;
  }>;
}

interface SceneInternals {
  create(): void;
  dispose(): void;
  runState: RunState | null;
  currentVm: UiViewModel;
  uiContainer: FakeDomElement | null;
  readonly game: { canvas: { getBoundingClientRect: () => DOMRect } | null };
  readonly vfx: BattleVfxDirector;
  readonly audio: NightcodexAudio;
  readonly bossStageDirector: BossStageDirector;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  battleSynergyHudBoundsDirty: boolean;
  hasCachedBattleSynergyHudRect: boolean;
  readSnapshot(): UiViewModel;
  refreshViewModel(): void;
  triggerFeedbackForStep(
    state: RunState,
    vm: UiViewModel,
    prevBattleView: BattleView | null,
    isDeferredBattleStartFlush?: boolean,
  ): void;
}

const DOM_KEYS = [
  'window',
  'document',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledEnv {
  readonly host: FakeDomElement;
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

let activeEnv: InstalledEnv | null = null;

function installEnv(options?: { readonly osReducedMotion?: boolean }): InstalledEnv {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of DOM_KEYS) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }
  const store = new Map<string, string>();
  const storage = {
    get length() {
      return store.size;
    },
    clear: () => store.clear(),
    getItem: (k: string) => store.get(k) ?? null,
    key: (idx: number) => [...store.keys()][idx] ?? null,
    removeItem: (k: string) => {
      store.delete(k);
    },
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
  };
  const windowListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const host = new FakeDomElement('div');
  const fakeDoc = {
    activeElement: null,
    visibilityState: 'visible',
    body: new FakeDomElement('body'),
    createElement: (tag: string) => new FakeDomElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: VIEWPORT.width,
    innerHeight: VIEWPORT.height,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=20261202' },
    localStorage: storage,
    matchMedia: (q: string) => ({
      matches: Boolean(options?.osReducedMotion) && q.includes('prefers-reduced-motion: reduce'),
      media: q,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };

  const setG = (k: string, v: unknown): void => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeDomElement);
  setG('Element', FakeDomElement);
  setG('HTMLElement', FakeDomElement);
  setG('HTMLButtonElement', FakeDomElement);
  setG('HTMLCanvasElement', FakeDomElement);
  setG('document', fakeDoc);
  setG('window', fakeWin);
  setG('localStorage', storage);

  const env: InstalledEnv = {
    host,
    dispatchWindowResize: () => {
      for (const fn of Array.from(windowListeners.get('resize') ?? [])) {
        fn();
      }
    },
    restore: () => {
      for (const k of DOM_KEYS) {
        const desc = saved.get(k);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, k);
        } else {
          Object.defineProperty(globalThis, k, desc);
        }
      }
    },
  };
  activeEnv = env;
  return env;
}

function createBootedScene(options?: { readonly osReducedMotion?: boolean }): {
  readonly scene: SceneInternals;
  readonly env: InstalledEnv;
} {
  const env = installEnv(options);
  const scene = new ExploreScene({
    uiContainer: env.host as unknown as HTMLElement,
  }) as unknown as SceneInternals;
  scene.create();
  return { scene, env };
}

function makeUnit(overrides?: Partial<UnitView>): UnitView {
  return {
    instanceId: 'a0',
    speciesId: 'echo_eave',
    name: '檐鸣兽',
    clan: 'echo',
    element: 'wood',
    side: 'ally',
    row: 'front',
    isActive: true,
    isBoss: false,
    hp: 90,
    maxHp: 100,
    shield: 0,
    weakness: 0,
    hostility: 0,
    charge: 2,
    maxCharge: 3,
    spd: 14,
    statuses: [],
    clanTelemetry: undefined,
    affixes: [],
    ...overrides,
  };
}

function makeThreeFoeBattleView(overrides?: Partial<BattleView>): BattleView {
  return {
    turn: 1,
    isBoss: false,
    allies: [
      makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'fire', isActive: true }),
      makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', element: 'metal', isActive: false }),
    ],
    foes: [
      makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', element: 'wood', isActive: true }),
      makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', element: 'water', isActive: false }),
      makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', element: 'earth', isActive: false }),
    ],
    binding: null,
    canFlee: true,
    recentEvents: [],
    ...overrides,
  };
}

function makeBossBattleView(overrides?: Partial<BattleView>): BattleView {
  return {
    turn: 2,
    isBoss: true,
    allies: [
      makeUnit({ instanceId: 'a0', side: 'ally', row: 'front', element: 'metal', isActive: true }),
      makeUnit({ instanceId: 'a1', side: 'ally', row: 'back', element: 'wood', isActive: false }),
    ],
    foes: [
      makeUnit({
        instanceId: 'boss_0',
        speciesId: 'corrode_abyss',
        name: '渊蚀龙',
        clan: 'corrode',
        element: 'water',
        side: 'foe',
        row: 'front',
        isActive: true,
        isBoss: true,
        hp: 180,
        maxHp: 240,
      }),
    ],
    binding: null,
    canFlee: false,
    recentEvents: [],
    bossStage: {
      archetypeId: 'f3_abyss',
      bossTitle: '渊墟镇守',
      bossName: '渊蚀龙',
      clan: 'corrode',
      element: 'water',
      hp: 180,
      maxHp: 240,
      shield: 0,
      phase: 1,
      maxPhases: 2,
      phaseTitle: '渊墟潮起',
      phaseThresholdsBp: [5000],
      weakness: 0,
      enrageStacks: 0,
      effectiveHostility: 0,
      charge: null,
      intentSummary: null,
    },
    ...overrides,
  };
}

function makeRunBase(seed: number): RunState {
  return createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_rust' }],
    content: CONTENT_PACK,
    relicSynergyMode: true,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  activeEnv?.restore();
  activeEnv = null;
});

// =============================================================================
// Defect 1: [AUDIT-2][P1] Forced Synchronous DOM Reflow & Unconditional Dirtying
// =============================================================================

describe('[AUDIT-2][P1] ExploreScene synergy HUD bounds zero-reflow explore & cached steady combat', () => {
  it('performs 0 getBoundingClientRect calls across 10 pure explore steps, <= 1 across 5 unchanged combat turns, and invalidates cleanly on relic/synergy change or resize', () => {
    const { scene, env } = createBootedScene();
    try {
      let hudRectCalls = 0;
      let panelRectCalls = 0;
      let canvasRectCalls = 0;
      let currentHudRect = makeDomRect(920, 64, 320, 140);

      const fakeHudEl = new FakeDomElement('div');
      fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return currentHudRect;
      };

      const fakePanelEl = new FakeDomElement('section');
      fakePanelEl.hidden = true;
      fakePanelEl.getBoundingClientRect = () => {
        panelRectCalls += 1;
        return makeDomRect(0, 0, 0, 0);
      };

      const instrumentedContainer = new FakeDomElement('div');
      instrumentedContainer.querySelector = (sel: string) => {
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      };

      scene.uiContainer = instrumentedContainer;
      scene.game.canvas = {
        getBoundingClientRect: () => {
          canvasRectCalls += 1;
          return makeDomRect(0, 0, 1280, 720);
        },
      };

      const baseRun = makeRunBase(1001);
      scene.runState = baseRun;
      const baseVm = scene.readSnapshot();

      let activeSnapshotVm: UiViewModel = {
        ...baseVm,
        phase: 'explore',
        battle: null,
        relics: [],
        relicSynergies: [],
      };
      vi.spyOn(scene, 'readSnapshot').mockImplementation(() => activeSnapshotVm);
      const setBoundsSpy = vi.spyOn(scene.vfx, 'setRelicSynergyHudBounds');

      // 1) 10 pure explore steps (refreshViewModel + triggerFeedbackForStep) -> ZERO getBoundingClientRect calls!
      hudRectCalls = 0;
      panelRectCalls = 0;
      canvasRectCalls = 0;
      setBoundsSpy.mockClear();

      for (let stepIdx = 0; stepIdx < 10; stepIdx += 1) {
        scene.refreshViewModel();
        scene.triggerFeedbackForStep(
          {
            ...baseRun,
            tick: stepIdx + 1,
            phase: 'explore',
            lastEvents: [
              { type: 'moved', dir: 'right', from: { x: 1, y: 1 }, to: { x: 2, y: 1 }, floor: 1 },
            ],
          },
          scene.currentVm,
          null,
        );
      }

      expect(hudRectCalls, 'explore steps must not call hud getBoundingClientRect').toBe(0);
      expect(panelRectCalls, 'explore steps must not call panel getBoundingClientRect').toBe(0);
      expect(canvasRectCalls, 'explore steps must not call canvas getBoundingClientRect').toBe(0);
      expect(setBoundsSpy).toHaveBeenLastCalledWith(null);

      // 2) Enter battle and run 5 unchanged combat turns -> <= 1 total measurement cycle!
      const battleView = makeThreeFoeBattleView();
      const synergyTier1: RelicSynergyBadgeView = {
        tag: 'corrode',
        label: '蚀印',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '蚀印 2/3',
        activeBonusSummary: '2件：腐蚀+1',
        nextBonusSummary: '3件：腐蚀+2',
        tooltip: '蚀印 2/3',
      };
      const sampleRelic: RelicView = {
        id: 'relic_a',
        name: '青铜残灯',
        category: 'combat',
        upside: '伤害+10%',
        downside: '无',
        charges: null,
        active: true,
      };

      activeSnapshotVm = {
        ...baseVm,
        phase: 'battle',
        battle: battleView,
        relics: [sampleRelic],
        relicSynergies: [synergyTier1],
      };

      hudRectCalls = 0;
      canvasRectCalls = 0;
      setBoundsSpy.mockClear();

      for (let turnIdx = 0; turnIdx < 5; turnIdx += 1) {
        scene.refreshViewModel();
        scene.triggerFeedbackForStep(
          { ...baseRun, tick: 20 + turnIdx, phase: 'battle', lastEvents: [] },
          scene.currentVm,
          battleView,
        );
      }

      expect(hudRectCalls, '5 unchanged combat turns should measure HUD at most once').toBeLessThanOrEqual(1);
      expect(hudRectCalls, 'battle entry should measure HUD once').toBe(1);
      expect(canvasRectCalls, '5 unchanged combat turns should measure canvas at most once').toBeLessThanOrEqual(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 920,
        y: 64,
        width: 320,
        height: 140,
      });

      // 3) Mutate relic/synergy state -> invalidates cache and re-measures cleanly ONCE
      currentHudRect = makeDomRect(890, 70, 350, 168);
      const secondRelic: RelicView = {
        id: 'relic_b',
        name: '蚀骨青佩',
        category: 'combat',
        upside: '腐蚀+1',
        downside: '无',
        charges: null,
        active: true,
      };
      const synergyTier2: RelicSynergyBadgeView = {
        ...synergyTier1,
        count: 3,
        tier: 2,
        nextThreshold: null,
        pillLabel: '蚀印 3/3',
      };
      activeSnapshotVm = {
        ...activeSnapshotVm,
        relics: [sampleRelic, secondRelic],
        relicSynergies: [synergyTier2],
      };

      hudRectCalls = 0;
      canvasRectCalls = 0;
      scene.refreshViewModel();
      scene.triggerFeedbackForStep(
        { ...baseRun, tick: 30, phase: 'battle', lastEvents: [] },
        scene.currentVm,
        battleView,
      );
      expect(hudRectCalls, 'relic/synergy mutation invalidates cache once').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 890,
        y: 70,
        width: 350,
        height: 168,
      });

      // 4) Window resize -> invalidates cache and re-measures cleanly ONCE
      currentHudRect = makeDomRect(860, 76, 370, 176);
      hudRectCalls = 0;
      canvasRectCalls = 0;
      env.dispatchWindowResize();
      scene.refreshViewModel();
      scene.triggerFeedbackForStep(
        { ...baseRun, tick: 31, phase: 'battle', lastEvents: [] },
        scene.currentVm,
        battleView,
      );
      expect(hudRectCalls, 'window resize invalidates cache once').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 860,
        y: 76,
        width: 370,
        height: 176,
      });

      // 5) Subsequent unchanged turns remain cached at 0 reads
      hudRectCalls = 0;
      canvasRectCalls = 0;
      for (let t = 0; t < 3; t += 1) {
        scene.refreshViewModel();
        scene.triggerFeedbackForStep(
          { ...baseRun, tick: 32 + t, phase: 'battle', lastEvents: [] },
          scene.currentVm,
          battleView,
        );
      }
      expect(hudRectCalls).toBe(0);
      expect(canvasRectCalls).toBe(0);
    } finally {
      scene.dispose();
    }
  });

  it('forwards bottom-dock .nc-relic-panel (y >= 400) for explore floor_descended level-up without poisoning subsequent battle cache', () => {
    const { scene } = createBootedScene();
    try {
      let hudRect = makeDomRect(0, 0, 0, 0);
      let panelRect = makeDomRect(740, 530, 528, 178);
      let hudRectCalls = 0;
      let panelRectCalls = 0;

      const fakeHudEl = new FakeDomElement('div');
      fakeHudEl.setAttribute('data-relic-synergy-hud', 'active');
      fakeHudEl.getBoundingClientRect = () => {
        hudRectCalls += 1;
        return hudRect;
      };

      const fakePanelEl = new FakeDomElement('section');
      fakePanelEl.hidden = false;
      fakePanelEl.getBoundingClientRect = () => {
        panelRectCalls += 1;
        return panelRect;
      };

      const instrumentedContainer = new FakeDomElement('div');
      instrumentedContainer.querySelector = (sel: string) => {
        if (sel === '.nc-relic-synergy-hud') return fakeHudEl;
        if (sel === '.nc-relic-panel') return fakePanelEl;
        return null;
      };

      scene.uiContainer = instrumentedContainer;
      scene.game.canvas = {
        getBoundingClientRect: () => makeDomRect(0, 0, 1280, 720),
      };

      const baseRun = makeRunBase(1002);
      scene.runState = baseRun;
      const baseVm = scene.readSnapshot();
      const setBoundsSpy = vi.spyOn(scene.vfx, 'setRelicSynergyHudBounds');
      const levelUpSpy = vi.spyOn(scene.vfx, 'triggerLevelUp');

      // Explore-stage floor_descended triggers level-up and resolves bottom-dock .nc-relic-panel (y >= 400)
      scene.triggerFeedbackForStep(
        {
          ...baseRun,
          tick: 10,
          phase: 'explore',
          lastEvents: [{ type: 'floor_descended', floor: 2, isBossFloor: false }],
        },
        { ...baseVm, phase: 'explore', battle: null },
        null,
      );

      expect(levelUpSpy).toHaveBeenCalledTimes(1);
      expect(panelRectCalls).toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 740,
        y: 530,
        width: 528,
        height: 178,
      });

      // Now enter battle where top-right .nc-relic-synergy-hud is visible: explore measurement MUST NOT poison battle cache!
      hudRect = makeDomRect(916, 64, 336, 150);
      panelRect = makeDomRect(960, 598, 308, 110);
      hudRectCalls = 0;
      panelRectCalls = 0;
      setBoundsSpy.mockClear();

      const battleView = makeThreeFoeBattleView();
      scene.triggerFeedbackForStep(
        { ...baseRun, tick: 11, phase: 'battle', lastEvents: [] },
        { ...baseVm, phase: 'battle', battle: battleView },
        battleView,
      );

      expect(hudRectCalls, 'entering battle after explore level-up must re-measure battle HUD').toBe(1);
      expect(setBoundsSpy).toHaveBeenLastCalledWith({
        x: 916,
        y: 64,
        width: 336,
        height: 150,
      });
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Defect 2: [AUDIT-N1][P1] Calm-Mode Single-Hit AoE & AoE+Detonate Audio Collapse
// =============================================================================

describe('[AUDIT-N1][P1] Calm-mode single-hit AoE (corrode_miasma) & AoE+Detonate (ember_pyre) audio collapse & crit promotion', () => {
  const calmModes = [
    { label: 'reducedMotion', osReducedMotion: true, reducedMotion: true, reducedStimulus: false },
    { label: 'reducedStimulus', osReducedMotion: true, reducedMotion: false, reducedStimulus: true },
  ] as const;

  for (const mode of calmModes) {
    it(`collapses corrode_miasma 3-foe AoE under ${mode.label} to 1 voice at delaySec 0 promoting Target-2 crit (and ahead of Target-0 shield_break)`, () => {
      const { scene } = createBootedScene({ osReducedMotion: mode.osReducedMotion });
      scene.reducedMotion = mode.reducedMotion;
      scene.reducedStimulus = mode.reducedStimulus;
      try {
        const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
        const callOrder: string[] = [];
        const origElem = scene.audio.playElementalCombatSfx.bind(scene.audio);
        const origCue = scene.audio.playCue.bind(scene.audio);
        const elemSfxSpy = vi
          .spyOn(scene.audio, 'playElementalCombatSfx')
          .mockImplementation((params) => {
            callOrder.push(`elem:${params.isCrit ? 'crit' : 'hit'}`);
            return origElem(params);
          });
        const cueSpy = vi.spyOn(scene.audio, 'playCue').mockImplementation((cue, opts) => {
          callOrder.push(`cue:${cue}`);
          return origCue(cue, opts);
        });

        const runBase = makeRunBase(2001);

        // (a) Pure 3-foe corrode_miasma: f0 neutral, f1 neutral, f2 crit
        const miasmaRecent: BattleEventView[] = [
          { id: 'sim_20_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_20_1', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 14, effectiveness: 'neutral', label: '14' },
          { id: 'sim_20_2', kind: 'crit', sourceId: 'a0', targetId: 'f2', value: 26, effectiveness: 'neutral', label: '26!' },
        ];
        const miasmaSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_miasma', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'corrode_miasma', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'corrode_miasma', damage: 26, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        ];
        const miasmaBattle = makeThreeFoeBattleView({ recentEvents: miasmaRecent });
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 20, phase: 'battle', lastEvents: miasmaSim },
          { ...scene.currentVm, phase: 'battle', battle: miasmaBattle },
          miasmaBattle,
        );

        expect(vfxSpy, `${mode.label} corrode_miasma VFX count`).toHaveBeenCalledTimes(3);
        expect(elemSfxSpy, `${mode.label} corrode_miasma strictly 1 audio call`).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
          isAoe: true,
          isCrit: true,
        });
        expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBe(0);

        // (b) Target-0 breaks shield before Target-2 crits -> promoted Target-2 crit fires FIRST ahead of shield-break
        callOrder.length = 0;
        elemSfxSpy.mockClear();
        cueSpy.mockClear();
        const prevShieldBattle = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 80, shield: 5, isActive: true }),
            makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
            makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 80, shield: 0, isActive: false }),
          ],
        });
        const nextShieldBattle = makeThreeFoeBattleView({
          foes: [
            makeUnit({ instanceId: 'f0', side: 'foe', row: 'front', hp: 70, shield: 0, isActive: true }),
            makeUnit({ instanceId: 'f1', side: 'foe', row: 'back', hp: 66, shield: 0, isActive: false }),
            makeUnit({ instanceId: 'f2', side: 'foe', row: 'back', hp: 54, shield: 0, isActive: false }),
          ],
          recentEvents: [
            { id: 'sim_21_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 10, effectiveness: 'neutral', label: '10' },
            { id: 'sim_21_1', kind: 'shield_break', sourceId: 'a0', targetId: 'f0', value: null, effectiveness: null, label: '破盾' },
            { id: 'sim_21_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 14, effectiveness: 'neutral', label: '14' },
            { id: 'sim_21_3', kind: 'crit', sourceId: 'a0', targetId: 'f2', value: 26, effectiveness: 'neutral', label: '26!' },
          ],
        });
        const shieldSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'corrode_miasma', damage: 10, relation: 'neutral', isCrit: false, blockedByShield: 5 },
          { type: 'shield_broken', targetUid: 'f0' },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'corrode_miasma', damage: 14, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'corrode_miasma', damage: 26, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        ];
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 21, phase: 'battle', lastEvents: shieldSim },
          { ...scene.currentVm, phase: 'battle', battle: nextShieldBattle },
          prevShieldBattle,
        );

        expect(elemSfxSpy, `${mode.label} shield+crit strictly 1 audio call`).toHaveBeenCalledTimes(1);
        expect(callOrder, `${mode.label} promoted AoE crit precedes shield-break`).toEqual([
          'elem:crit',
          'cue:shield-break',
        ]);
      } finally {
        scene.dispose();
      }
    });

    it(`collapses compound AoE+Detonate ember_pyre (3 foes x 2 = 6 events) under ${mode.label} to 1 voice at delaySec 0 promoting Target-2 crit`, () => {
      const { scene } = createBootedScene({ osReducedMotion: mode.osReducedMotion });
      scene.reducedMotion = mode.reducedMotion;
      scene.reducedStimulus = mode.reducedStimulus;
      try {
        const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
        const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
        const runBase = makeRunBase(2002);

        const pyreRecent: BattleEventView[] = [
          { id: 'sim_22_0', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_22_1', kind: 'hit', sourceId: 'a0', targetId: 'f0', value: 18, effectiveness: 'neutral', label: '18' },
          { id: 'sim_22_2', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_22_3', kind: 'hit', sourceId: 'a0', targetId: 'f1', value: 18, effectiveness: 'neutral', label: '18' },
          { id: 'sim_22_4', kind: 'hit', sourceId: 'a0', targetId: 'f2', value: 12, effectiveness: 'neutral', label: '12' },
          { id: 'sim_22_5', kind: 'crit', sourceId: 'a0', targetId: 'f2', value: 32, effectiveness: 'neutral', label: '32!' },
        ];
        const pyreSim: SimEvent[] = [
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'ember_pyre', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f0', skillId: 'ember_pyre', damage: 18, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'ember_pyre', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f1', skillId: 'ember_pyre', damage: 18, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'ember_pyre', damage: 12, relation: 'neutral', isCrit: false, blockedByShield: 0 },
          { type: 'attack_resolved', actorUid: 'a0', targetUid: 'f2', skillId: 'ember_pyre', damage: 32, relation: 'neutral', isCrit: true, blockedByShield: 0 },
        ];
        const pyreBattle = makeThreeFoeBattleView({ recentEvents: pyreRecent });
        scene.triggerFeedbackForStep(
          { ...runBase, tick: 22, phase: 'battle', lastEvents: pyreSim },
          { ...scene.currentVm, phase: 'battle', battle: pyreBattle },
          pyreBattle,
        );

        expect(vfxSpy, `${mode.label} ember_pyre VFX count`).toHaveBeenCalledTimes(6);
        expect(elemSfxSpy, `${mode.label} ember_pyre strictly 1 audio call`).toHaveBeenCalledTimes(1);
        expect(elemSfxSpy.mock.calls[0]?.[0]).toMatchObject({
          element: 'fire',
          isAoe: true,
          isCrit: true,
        });
        expect(elemSfxSpy.mock.calls[0]?.[0]?.delaySec ?? 0).toBe(0);
      } finally {
        scene.dispose();
      }
    });
  }

  it('preserves full-motion multi-target AoE call behavior for corrode_miasma and ember_pyre', () => {
    const { scene } = createBootedScene({ osReducedMotion: false });
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const elemSfxSpy = vi.spyOn(scene.audio, 'playElementalCombatSfx');
      const runBase = makeRunBase(2003);
      const targets = ['f0', 'f1', 'f2'] as const;

      const miasmaBattle = makeThreeFoeBattleView({
        recentEvents: targets.map((tid, idx) => ({
          id: `sim_23_${idx}`,
          kind: idx === 2 ? 'crit' : 'hit',
          sourceId: 'a0',
          targetId: tid,
          value: idx === 2 ? 26 : 14,
          effectiveness: 'neutral',
          label: idx === 2 ? '26!' : '14',
        })),
      });
      const miasmaSim: SimEvent[] = targets.map((tid, idx) => ({
        type: 'attack_resolved',
        actorUid: 'a0',
        targetUid: tid,
        skillId: 'corrode_miasma',
        damage: idx === 2 ? 26 : 14,
        relation: 'neutral',
        isCrit: idx === 2,
        blockedByShield: 0,
      }));
      scene.triggerFeedbackForStep(
        { ...runBase, tick: 23, phase: 'battle', lastEvents: miasmaSim },
        { ...scene.currentVm, phase: 'battle', battle: miasmaBattle },
        miasmaBattle,
      );

      expect(elemSfxSpy).toHaveBeenCalledTimes(3);
      expect(elemSfxSpy.mock.calls[0]?.[0]?.isAoe).toBe(true);
      expect(elemSfxSpy.mock.calls[1]?.[0]?.isAoe).toBeUndefined();
      expect(elemSfxSpy.mock.calls[2]?.[0]?.isAoe).toBeUndefined();
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Defect 3: [AUDIT-6][P1] Phantom recordExternalFlash When Boss Ult Suppressed
// =============================================================================

describe('[AUDIT-6][P1] No phantom recordExternalFlash when Boss ultimate flash is suppressed', () => {
  it('does not record phantom 200ms external flash when Beat-1 boss_ultimate_unleashed is suppressed, preserving legitimate Beat-2 (400ms) impact_flash & hitFlashes', () => {
    const { scene } = createBootedScene({ osReducedMotion: false });
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const recordExternalFlashSpy = vi.spyOn(scene.vfx, 'recordExternalFlash');
      const ultUnleashedSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const runBase = makeRunBase(3001);

      const bossBattle = makeBossBattleView({
        recentEvents: [
          // Beat 0 (0ms): ally a0 crits boss_0 -> legal flash at 0ms
          {
            id: 'sim_30_0',
            kind: 'crit',
            sourceId: 'a0',
            targetId: 'boss_0',
            value: 34,
            effectiveness: 'advantage',
            label: '34!',
          },
          // Beat 1 (200ms): boss_0 unleashes abyss_deluge hitting ally a0 -> inside (30, 334) refractory band of Beat 0!
          {
            id: 'sim_30_1',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 28,
            effectiveness: 'neutral',
            label: '28',
          },
          // Beat 2 (400ms): ally a1 crits boss_0 -> >= 334ms after Beat 0, 100% legal <3Hz flash!
          {
            id: 'sim_30_2',
            kind: 'crit',
            sourceId: 'a1',
            targetId: 'boss_0',
            value: 31,
            effectiveness: 'advantage',
            label: '31!',
          },
        ],
      });

      const stepSimEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'a0',
          targetUid: 'boss_0',
          skillId: 'echo_bolt',
          damage: 34,
          relation: 'advantage',
          isCrit: true,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'boss_0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 28,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: 'a1',
          targetUid: 'boss_0',
          skillId: 'echo_bolt',
          damage: 31,
          relation: 'advantage',
          isCrit: true,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 28,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 30, phase: 'battle', lastEvents: stepSimEvents },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );

      expect(ultUnleashedSpy).toHaveBeenCalledTimes(1);
      expect(ultUnleashedSpy.mock.calls[0]?.[0]).toMatchObject({
        delayMs: 200,
        suppressFlash: true,
      });

      expect(
        recordExternalFlashSpy,
        'suppressed boss ult flash must NOT call recordExternalFlash',
      ).not.toHaveBeenCalled();

      expect(
        scene.vfx.wouldExceedFlashRateAt(400),
        '400ms Beat-2 flash must NOT be blocked by a phantom 200ms external flash',
      ).toBe(false);

      const vfxInspect = scene.vfx as unknown as VfxInternalFlashInspection;
      const beat2ImpactFlashes = vfxInspect.stageEffects.filter(
        (fx) => fx.kind === 'impact_flash' && fx.ageMs === -400,
      );
      const beat2HitFlashes = vfxInspect.hitFlashes.filter(
        (hf) => hf.unitId === 'boss_0' && hf.ageMs === -400,
      );
      expect(beat2ImpactFlashes.length, 'Beat-2 impact_flash at 400ms must survive').toBeGreaterThanOrEqual(1);
      expect(beat2HitFlashes.length, 'Beat-2 hitFlash at 400ms must survive').toBeGreaterThanOrEqual(1);
    } finally {
      scene.dispose();
    }
  });

  it('still calls recordExternalFlash when Boss ultimate flash is NOT suppressed so subsequent flashes within 334ms are properly rate-limited', () => {
    const { scene } = createBootedScene({ osReducedMotion: false });
    scene.reducedMotion = false;
    scene.reducedStimulus = false;
    try {
      const recordExternalFlashSpy = vi.spyOn(scene.vfx, 'recordExternalFlash');
      const ultUnleashedSpy = vi.spyOn(scene.bossStageDirector, 'triggerUltimateUnleashed');
      const runBase = makeRunBase(3002);

      const bossBattle = makeBossBattleView({
        recentEvents: [
          // Beat 0 (0ms): boss_0 unleashes abyss_deluge with no prior flash -> NOT suppressed
          {
            id: 'sim_31_0',
            kind: 'hit',
            sourceId: 'boss_0',
            targetId: 'a0',
            value: 28,
            effectiveness: 'neutral',
            label: '28',
          },
        ],
      });
      const stepSimEvents: SimEvent[] = [
        {
          type: 'attack_resolved',
          actorUid: 'boss_0',
          targetUid: 'a0',
          skillId: 'abyss_deluge',
          damage: 28,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: 'boss_0',
          ultimateId: 'abyss_deluge',
          element: 'water',
          totalDamage: 28,
          targetsHit: 1,
          phase: 1,
          targetRow: 'all',
        },
      ];

      scene.triggerFeedbackForStep(
        { ...runBase, tick: 31, phase: 'battle', lastEvents: stepSimEvents },
        { ...scene.currentVm, phase: 'battle', battle: bossBattle },
        bossBattle,
      );

      expect(ultUnleashedSpy).toHaveBeenCalledTimes(1);
      expect(ultUnleashedSpy.mock.calls[0]?.[0]?.suppressFlash).toBeUndefined();
      expect(recordExternalFlashSpy).toHaveBeenCalledTimes(1);
      expect(recordExternalFlashSpy).toHaveBeenCalledWith(0);

      // Subsequent flash within (30ms, 334ms) IS rate-limited; >=334ms is permitted
      expect(scene.vfx.wouldExceedFlashRateAt(200)).toBe(true);
      expect(scene.vfx.wouldExceedFlashRateAt(400)).toBe(false);
    } finally {
      scene.dispose();
    }
  });
});
