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
      public readonly game = { canvas: null };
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
import type { BossStageDirector } from '../src/render/bossStage';
import { VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import type { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type RunState } from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventView, BattleView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless Canvas & DOM Harness (zero `any`, zero ctor param props)
// =============================================================================

interface RecordedTranslate {
  readonly x: number;
  readonly y: number;
}

interface TranslateRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly translates: RecordedTranslate[];
  readonly nonFinite: string[];
  saveDepth(): number;
}

function createTranslateRecorder(): TranslateRecorder {
  const translates: RecordedTranslate[] = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let font = '14px sans-serif';
  let textAlign = 'left';
  let textBaseline = 'alphabetic';
  let shadowBlur = 0;
  let shadowColor = 'transparent';
  let lineDash: number[] = [];

  const checkFinite = (label: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) {
        nonFinite.push(`${label}=${String(v)}`);
      }
    }
  };

  const fakeGradient = { addColorStop: () => {} };

  const ctx = {
    canvas: { width: VIEWPORT.width, height: VIEWPORT.height },
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = typeof v === 'string' ? v : '<grad>';
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = typeof v === 'string' ? v : '<grad>';
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', v);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', v);
      lineWidth = v;
    },
    get lineCap(): string {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    get lineJoin(): string {
      return lineJoin;
    },
    set lineJoin(v: string) {
      lineJoin = v;
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = v;
    },
    get textAlign(): string {
      return textAlign;
    },
    set textAlign(v: string) {
      textAlign = v;
    },
    get textBaseline(): string {
      return textBaseline;
    },
    set textBaseline(v: string) {
      textBaseline = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      checkFinite('shadowBlur', v);
      shadowBlur = v;
    },
    get shadowColor(): string {
      return shadowColor;
    },
    set shadowColor(v: string) {
      shadowColor = v;
    },
    save(): void {
      depth += 1;
    },
    restore(): void {
      depth -= 1;
    },
    setLineDash(segments: Iterable<number>): void {
      lineDash = Array.from(segments);
    },
    getLineDash(): number[] {
      return [...lineDash];
    },
    beginPath(): void {},
    closePath(): void {},
    moveTo(x: number, y: number): void {
      checkFinite('moveTo', x, y);
    },
    lineTo(x: number, y: number): void {
      checkFinite('lineTo', x, y);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkFinite('quadraticCurveTo', cpx, cpy, x, y);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkFinite('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
    },
    arc(x: number, y: number, r: number, start: number, end: number): void {
      checkFinite('arc', x, y, r, start, end);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number): void {
      checkFinite('ellipse', x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkFinite('rect', x, y, w, h);
    },
    roundRect(x: number, y: number, w: number, h: number): void {
      checkFinite('roundRect', x, y, w, h);
    },
    clip(): void {},
    fill(): void {},
    stroke(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      checkFinite('fillRect', x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkFinite('strokeRect', x, y, w, h);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkFinite('clearRect', x, y, w, h);
    },
    fillText(_text: string, x: number, y: number): void {
      checkFinite('fillText', x, y);
    },
    strokeText(_text: string, x: number, y: number): void {
      checkFinite('strokeText', x, y);
    },
    measureText(text: string): TextMetrics {
      return { width: text.length * 8 } as TextMetrics;
    },
    translate(x: number, y: number): void {
      checkFinite('translate', x, y);
      translates.push({ x, y });
    },
    rotate(angle: number): void {
      checkFinite('rotate', angle);
    },
    scale(x: number, y: number): void {
      checkFinite('scale', x, y);
    },
    setTransform(): void {},
    resetTransform(): void {},
    drawImage(): void {},
    createLinearGradient(): CanvasGradient {
      return fakeGradient as unknown as CanvasGradient;
    },
    createRadialGradient(): CanvasGradient {
      return fakeGradient as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    translates,
    nonFinite,
    saveDepth: () => depth,
  };
}

interface MiniEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  innerHTML: string;
  style: Record<string, string>;
  dataset: Record<string, string>;
  children: MiniEl[];
  parentNode: MiniEl | null;
  width?: number;
  height?: number;
  getContext?: () => CanvasRenderingContext2D;
  classList: {
    add: (...cs: string[]) => void;
    remove: (...cs: string[]) => void;
    toggle: (c: string, force?: boolean) => boolean;
    contains: (c: string) => boolean;
  };
  appendChild: (c: MiniEl) => MiniEl;
  removeChild: (c: MiniEl) => MiniEl;
  replaceChildren: (...nodes: Array<MiniEl | string>) => void;
  insertBefore: (c: MiniEl, r: MiniEl | null) => MiniEl;
  remove: () => void;
  focus: () => void;
  blur: () => void;
  setAttribute: (k: string, v: string) => void;
  removeAttribute: (k: string) => void;
  getAttribute: (k: string) => string | null;
  addEventListener: () => void;
  removeEventListener: () => void;
  querySelector: () => MiniEl | null;
  querySelectorAll: () => MiniEl[];
  getBoundingClientRect: () => DOMRect;
}

function makeMiniEl(tag: string): MiniEl {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: MiniEl = {
    tagName: tag.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    innerHTML: '',
    style: {},
    dataset: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...cs: string[]) => {
        for (const c of cs) classes.add(c);
        el.className = Array.from(classes).join(' ');
      },
      remove: (...cs: string[]) => {
        for (const c of cs) classes.delete(c);
        el.className = Array.from(classes).join(' ');
      },
      toggle: (c: string, force?: boolean) => {
        const next = force ?? !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        el.className = Array.from(classes).join(' ');
        return next;
      },
      contains: (c: string) => classes.has(c),
    },
    appendChild(child: MiniEl): MiniEl {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child: MiniEl): MiniEl {
      const idx = el.children.indexOf(child);
      if (idx >= 0) el.children.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    replaceChildren(...nodes: Array<MiniEl | string>): void {
      for (const ch of el.children) ch.parentNode = null;
      el.children.length = 0;
      for (const n of nodes) {
        if (typeof n !== 'string') {
          n.parentNode = el;
          el.children.push(n);
        }
      }
    },
    insertBefore(c: MiniEl, r: MiniEl | null): MiniEl {
      c.parentNode = el;
      const idx = r !== null ? el.children.indexOf(r) : -1;
      if (idx >= 0) el.children.splice(idx, 0, c);
      else el.children.push(c);
      return c;
    },
    remove(): void {
      if (el.parentNode !== null) el.parentNode.removeChild(el);
    },
    focus(): void {},
    blur(): void {},
    setAttribute: (k: string, v: string) => {
      attrs.set(k, v);
    },
    removeAttribute: (k: string) => {
      attrs.delete(k);
    },
    getAttribute: (k: string) => attrs.get(k) ?? null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: () => null,
    querySelectorAll: () => [],
    getBoundingClientRect: () =>
      ({
        left: 0,
        top: 0,
        right: VIEWPORT.width,
        bottom: VIEWPORT.height,
        width: VIEWPORT.width,
        height: VIEWPORT.height,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  };
  if (tag.toLowerCase() === 'canvas') {
    el.width = VIEWPORT.width;
    el.height = VIEWPORT.height;
    el.getContext = () => createTranslateRecorder().ctx;
  }
  return el;
}

interface SceneAccess {
  create(): void;
  dispose(): void;
  vfx: BattleVfxDirector;
  bossStageDirector: BossStageDirector;
  storedMotionChoice: 'full' | 'reduced' | null;
  osReducedMotion: boolean;
  reducedMotion: boolean;
  reducedStimulus: boolean;
  syncMotionStimulusMode(): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
  ): void;
}

const activeDisposers: Array<() => void> = [];

afterEach(() => {
  vi.restoreAllMocks();
  while (activeDisposers.length > 0) {
    const fn = activeDisposers.pop();
    fn?.();
  }
});

function bootScene(options: {
  readonly osReducedMotion: boolean;
  readonly storedMotionChoice?: 'full' | 'reduced' | null;
}): SceneAccess {
  const keys = ['document', 'window', 'localStorage'] as const;
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const k of keys) saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));

  const host = makeMiniEl('div');
  const body = makeMiniEl('body');
  const head = makeMiniEl('head');
  body.appendChild(host);

  const store = new Map<string, string>();
  const fakeStorage = {
    get length(): number {
      return store.size;
    },
    key: (i: number) => Array.from(store.keys())[i] ?? null,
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
  };

  Object.defineProperty(globalThis, 'document', {
    value: {
      body,
      head,
      hidden: false,
      visibilityState: 'visible',
      createElement: (tag: string) => makeMiniEl(tag),
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      removeEventListener: () => {},
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'window', {
    value: {
      location: {
        search: '?new=1&seed=20261224',
        href: 'http://127.0.0.1:16791/',
      },
      innerWidth: VIEWPORT.width,
      innerHeight: VIEWPORT.height,
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      requestAnimationFrame: () => 1,
      cancelAnimationFrame: () => {},
      matchMedia: (query: string) => ({
        matches: options.osReducedMotion && query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
    },
    configurable: true,
    writable: true,
  });

  Object.defineProperty(globalThis, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });

  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as SceneAccess;
  scene.create();

  if (options.storedMotionChoice !== undefined) {
    scene.storedMotionChoice = options.storedMotionChoice;
    scene.syncMotionStimulusMode();
  }

  activeDisposers.push(() => {
    scene.dispose();
    for (const k of keys) {
      const desc = saved.get(k);
      if (desc !== undefined) Object.defineProperty(globalThis, k, desc);
      else Reflect.deleteProperty(globalThis, k);
    }
  });

  return scene;
}

function makeBossBattleView(): BattleView {
  const base = createRun(42, {
    starterParty: [{ speciesId: 'corrode_rust' }, { speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
  });
  const baseUnit = base.party.members[0]!;
  const boss = {
    ...baseUnit,
    uid: 'foe_boss',
    speciesId: 'corrode_abyss',
    clan: 'corrode' as const,
    element: 'water' as const,
    skillIds: ['corrode_spore', 'corrode_miasma', 'corrode_seep'],
    row: 'front' as const,
    hp: 96,
    maxHp: 140,
    shield: 25,
    weakness: 2,
    statuses: [],
  };
  const bossRun: RunState = {
    ...base,
    floor: 3,
    phase: 'battle',
    battle: {
      encounterId: 'enc_f3_boss',
      turn: 2,
      awaitingAction: 'player',
      enemies: [boss],
      enemyIntents: [],
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactTargetUid: 'foe_boss',
      pactAttempts: 0,
      maxPactAttempts: 2,
      enemyEnrageStacks: 0,
      pactFactors: {
        weakness: boss.weakness,
        sameClanCount: 1,
        hostility: 10,
        chanceBp: 4800,
        breakdown: { baseBp: 2500, weaknessBp: 1600, sameClanBp: 800, hostilityPenaltyBp: 500 },
        bondCondition: { kind: 'min_weakness', value: 3 },
        conditionMet: false,
      },
      isBoss: true,
      bossState: {
        archetypeId: 'f3_abyss',
        bossUid: 'foe_boss',
        phase: 1,
        maxPhases: 2,
        phaseThresholdsBp: [5000],
        turnsSinceCharge: 0,
        summonCount: 0,
        charge: {
          ultimateId: 'abyss_deluge',
          element: 'water',
          targetRow: 'all',
          basePower: 44,
          pierceShield: false,
          remainingTurns: 1,
          totalTurns: 1,
          interruptKinds: ['shield_break'],
          backlashDamageBp: 800,
          backlashWeakness: 2,
          backlashVulnerable: 1,
        },
      },
    },
  };
  const vm = projectRunStateToViewModel(bossRun);
  if (vm.battle === null) {
    throw new Error('Expected non-null Boss BattleView');
  }
  return vm.battle;
}

function makeShieldBreakEvent(id: string): BattleEventView {
  return {
    id,
    kind: 'shield_break',
    sourceId: 'ally_0',
    targetId: 'foe_boss',
    value: 32,
    effectiveness: 'advantage',
    label: '破盾',
  };
}

function renderStageCameraTranslate(scene: SceneAccess, battle: BattleView): RecordedTranslate {
  const rec = createTranslateRecorder();
  scene.renderBattleStage(rec.ctx, battle, VIEWPORT.width, VIEWPORT.height, false);
  expect(rec.saveDepth()).toBe(0);
  expect(rec.nonFinite).toEqual([]);
  const first = rec.translates[0];
  expect(first).toBeDefined();
  return first!;
}

// =============================================================================
// [NEW-6] Combined vfx + bossStageDirector Camera Shake Cap in ExploreScene
// =============================================================================

describe('[NEW-6] ExploreScene combined vfx + bossStageDirector camera shake cap', () => {
  it('caps combined real vfx heavy shake + bossStageDirector unleash/phase shake to [-1, 1] under reducedStimulus && !reducedMotion', () => {
    const scene = bootScene({ osReducedMotion: true, storedMotionChoice: null });
    expect(scene.reducedStimulus).toBe(true);
    expect(scene.reducedMotion).toBe(false);

    const battle = makeBossBattleView();

    // 1) Real simultaneous vfx shield_break stack + bossStageDirector.triggerUltimateUnleashed
    // Sweep deterministic totalDamage/event seeds to find sign-aligned dual shakes whose raw sum
    // genuinely exceeds 1px on both X and Y (non-vacuous proof against un-clamped ~2px sums).
    let maxRawCombinedX = 0;
    let maxRawCombinedY = 0;

    for (let variant = 0; variant < 8; variant += 1) {
      scene.vfx.clear();
      scene.bossStageDirector.reset();

      scene.bossStageDirector.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'water',
        totalDamage: 36 + variant * 7,
        targetsHit: 2,
        delayMs: 0,
      });
      scene.bossStageDirector.update(16);

      scene.vfx.trigger(makeShieldBreakEvent(`r24_unleash_sb_a_${variant}`));
      scene.vfx.trigger(makeShieldBreakEvent(`r24_unleash_sb_b_${variant}`));
      scene.vfx.update(0.016);

      const vfxCam = scene.vfx.getCameraOffset();
      const bossShake = scene.bossStageDirector.getShakeOffset();
      maxRawCombinedX = Math.max(maxRawCombinedX, Math.abs(vfxCam.x + bossShake.x));
      maxRawCombinedY = Math.max(maxRawCombinedY, Math.abs(vfxCam.y + bossShake.y));

      const tr = renderStageCameraTranslate(scene, battle);
      expect(Math.abs(tr.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(tr.y)).toBeLessThanOrEqual(1);
    }

    // Non-vacuous: raw sum from real directors genuinely exceeds 1.5px on X and 1.0px on Y
    expect(maxRawCombinedX).toBeGreaterThan(1.5);
    expect(maxRawCombinedY).toBeGreaterThan(1.0);

    // 2) Real simultaneous vfx shield_break + bossStageDirector.triggerPhaseChange
    let maxPhaseRawX = 0;
    for (let seed = 1; seed <= 16; seed += 1) {
      scene.vfx.clear();
      scene.bossStageDirector.reset();

      scene.bossStageDirector.triggerPhaseChange({
        fromPhase: 1,
        toPhase: 2,
        phaseTitle: '浊渊唤潮',
        detailTag: '渊潮奔涌',
        seed: seed * 101,
      });
      scene.bossStageDirector.update(16);

      scene.vfx.trigger(makeShieldBreakEvent(`r24_phase_sb_${seed}`));
      scene.vfx.update(0.016);

      const vfxCam = scene.vfx.getCameraOffset();
      const bossShake = scene.bossStageDirector.getShakeOffset();
      maxPhaseRawX = Math.max(maxPhaseRawX, Math.abs(vfxCam.x + bossShake.x));

      const tr = renderStageCameraTranslate(scene, battle);
      expect(Math.abs(tr.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(tr.y)).toBeLessThanOrEqual(1);
    }
    expect(maxPhaseRawX).toBeGreaterThan(1.4);

    // 3) Exact ±1 boundary clamp in both positive and negative polarities under reducedStimulus
    vi.spyOn(scene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
      out.x = 1.15;
      out.y = -1.15;
      return out;
    });
    vi.spyOn(scene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: 1, y: -1 });
    expect(renderStageCameraTranslate(scene, battle)).toEqual({ x: 1, y: -1 });

    vi.spyOn(scene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
      out.x = -1.15;
      out.y = 1.15;
      return out;
    });
    vi.spyOn(scene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: -1, y: 1 });
    expect(renderStageCameraTranslate(scene, battle)).toEqual({ x: -1, y: 1 });
  });

  it('clamps combined camera shake to exact 0 under reducedMotion: true', () => {
    const scene = bootScene({ osReducedMotion: false, storedMotionChoice: 'reduced' });
    expect(scene.reducedMotion).toBe(true);

    const battle = makeBossBattleView();

    // 1) Real simultaneous triggers produce exact (0, 0)
    scene.bossStageDirector.triggerUltimateUnleashed({
      archetypeId: 'f3_abyss',
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      totalDamage: 48,
      targetsHit: 2,
      delayMs: 0,
    });
    scene.bossStageDirector.update(16);
    scene.vfx.trigger(makeShieldBreakEvent('r24_rm_sb_1'));
    scene.vfx.update(0.016);

    const realTr = renderStageCameraTranslate(scene, battle);
    expect(Object.is(realTr.x, 0)).toBe(true);
    expect(Object.is(realTr.y, 0)).toBe(true);

    // 2) Defense-in-depth: even if child directors returned residual non-zero offsets,
    // ExploreScene enforces exact 0 when reducedMotion is true.
    vi.spyOn(scene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
      out.x = 2.5;
      out.y = -2.5;
      return out;
    });
    vi.spyOn(scene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: 1.5, y: -1.5 });
    const forcedTr = renderStageCameraTranslate(scene, battle);
    expect(Object.is(forcedTr.x, 0)).toBe(true);
    expect(Object.is(forcedTr.y, 0)).toBe(true);
  });

  it('positive control: full mode allows combined shake > 1px and keeps clamp at [-6, 6]', () => {
    const scene = bootScene({ osReducedMotion: false, storedMotionChoice: null });
    expect(scene.reducedMotion).toBe(false);
    expect(scene.reducedStimulus).toBe(false);

    const battle = makeBossBattleView();

    // 1) Real simultaneous vfx + bossStageDirector unleash exceeds 1px while staying within [-6, 6]
    let maxFullX = 0;
    let maxFullY = 0;
    for (let variant = 0; variant < 6; variant += 1) {
      scene.vfx.clear();
      scene.bossStageDirector.reset();

      scene.bossStageDirector.triggerUltimateUnleashed({
        archetypeId: 'f3_abyss',
        ultimateId: 'abyss_deluge',
        ultimateName: '渊潮覆坛',
        element: 'water',
        totalDamage: 40 + variant * 5,
        targetsHit: 2,
        delayMs: 0,
      });
      scene.bossStageDirector.update(16);

      scene.vfx.trigger(makeShieldBreakEvent(`r24_full_sb_${variant}`));
      scene.vfx.update(0.016);

      const tr = renderStageCameraTranslate(scene, battle);
      expect(Math.abs(tr.x)).toBeLessThanOrEqual(6);
      expect(Math.abs(tr.y)).toBeLessThanOrEqual(6);
      maxFullX = Math.max(maxFullX, Math.abs(tr.x));
      maxFullY = Math.max(maxFullY, Math.abs(tr.y));
    }
    expect(Math.max(maxFullX, maxFullY)).toBeGreaterThan(1);

    // 2) Full-mode combined saturation stays at [-6, 6]
    vi.spyOn(scene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
      out.x = 5.5;
      out.y = -5.5;
      return out;
    });
    vi.spyOn(scene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: 4, y: -4 });
    expect(renderStageCameraTranslate(scene, battle)).toEqual({ x: 6, y: -6 });

    vi.spyOn(scene.vfx, 'getCameraOffsetInto').mockImplementation((out) => {
      out.x = -5.5;
      out.y = 5.5;
      return out;
    });
    vi.spyOn(scene.bossStageDirector, 'getShakeOffset').mockReturnValue({ x: -4, y: 4 });
    expect(renderStageCameraTranslate(scene, battle)).toEqual({ x: -6, y: 6 });
  });
});
