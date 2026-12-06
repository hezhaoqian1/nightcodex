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

import type { NightcodexAudio } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { hexToRgb, PALETTE } from '../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../src/render/statusAura';
import { BattleVfxDirector } from '../src/render/vfx';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, type Input, type RunState } from '../src/sim/index';
import type {
  BattleEventView,
  BattleView,
  StatusEffectView,
  UnitClanTelemetryView,
} from '../src/ui/viewModel';

// =============================================================================
// Helpers
// =============================================================================

function makeBattleEvent(overrides: Partial<BattleEventView>): BattleEventView {
  return {
    id: overrides.id ?? 'ev_415d_1',
    kind: overrides.kind ?? 'hit',
    sourceId: overrides.sourceId !== undefined ? overrides.sourceId : 'ally_1',
    targetId: overrides.targetId !== undefined ? overrides.targetId : 'foe_1',
    value: overrides.value !== undefined ? overrides.value : 28,
    effectiveness: overrides.effectiveness !== undefined ? overrides.effectiveness : 'neutral',
    label: overrides.label ?? '',
  };
}

const ZERO_TELEMETRY: UnitClanTelemetryView = {
  corrodeStacks: 0,
  corrodeDefShred: 0,
  corrodeEotDamage: 0,
  sealStacks: 0,
  sealSlow: 0,
  echoStacks: 0,
  pendingEcho: 0,
  emberStacks: 0,
  emberBonusPct: 0,
};

function makeStatus(id: string, stacks = 1): StatusEffectView {
  return {
    id,
    shortLabel: id,
    stacks,
    duration: 2,
    tone: id === 'corrode' || id === 'seal' || id === 'echo' || id === 'ember' ? id : 'debuff',
  };
}

function makeAllEightAuraInput(overrides: Partial<UnitStatusAuraInput> = {}): UnitStatusAuraInput {
  const size = overrides.size ?? 128;
  const x = overrides.x ?? 420;
  const y = overrides.y ?? 320;
  return {
    x,
    y,
    plinthX: overrides.plinthX ?? x,
    plinthY: overrides.plinthY ?? y + size * 0.37,
    size,
    isFront: overrides.isFront ?? true,
    shield: overrides.shield ?? 40,
    maxHp: overrides.maxHp ?? 100,
    weakness: overrides.weakness ?? 3,
    clanTelemetry: overrides.clanTelemetry ?? {
      ...ZERO_TELEMETRY,
      corrodeStacks: 3,
      corrodeDefShred: 4,
      corrodeEotDamage: 9,
      sealStacks: 4,
      sealSlow: 2,
      echoStacks: 2,
      pendingEcho: 12,
      emberStacks: 3,
      emberBonusPct: 24,
    },
    statuses: overrides.statuses ?? [makeStatus('vulnerable', 2), makeStatus('charge_lock', 1)],
    animTimeSec: overrides.animTimeSec ?? 0.5,
    reducedMotion: overrides.reducedMotion ?? false,
    reducedStimulus: overrides.reducedStimulus,
    layer: overrides.layer,
  };
}

function parseStyleAlpha(style: string): number {
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function styleMatchesHex(style: string, hex: string): boolean {
  const s = style.trim().toLowerCase();
  if (s === hex.toLowerCase()) {
    return true;
  }
  const { r, g, b } = hexToRgb(hex);
  const m = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(s);
  return m !== null && Number(m[1]) === r && Number(m[2]) === g && Number(m[3]) === b;
}

interface RecordedAuraPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly globalAlpha: number;
  readonly effectiveAlpha: number;
  readonly points: ReadonlyArray<{ readonly x: number; readonly y: number }>;
  readonly arcs: ReadonlyArray<{ readonly r: number; readonly start: number; readonly end: number }>;
  readonly ellipses: ReadonlyArray<{ readonly rx: number; readonly ry: number }>;
  readonly closed: boolean;
}

function createAuraAlphaRecorder(initialGlobalAlpha = 1) {
  const paints: RecordedAuraPaint[] = [];
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let globalAlpha = initialGlobalAlpha;
  let lineWidth = 1;
  let lineCap = 'butt';
  let lineJoin = 'miter';
  let miterLimit = 10;
  let lineDashOffset = 0;
  let lineDash: number[] = [];
  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    lineDashOffset: number;
    lineDash: number[];
  }> = [];
  let points: Array<{ x: number; y: number }> = [];
  let arcs: Array<{ r: number; start: number; end: number }> = [];
  let ellipses: Array<{ rx: number; ry: number }> = [];
  let closed = false;

  const ctx = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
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
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get lineDashOffset(): number {
      return lineDashOffset;
    },
    set lineDashOffset(v: number) {
      lineDashOffset = v;
    },
    save(): void {
      stack.push({
        fillStyle,
        strokeStyle,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        lineDashOffset,
        lineDash: lineDash.slice(),
      });
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        lineDashOffset = prev.lineDashOffset;
        lineDash = prev.lineDash;
      }
    },
    beginPath(): void {
      points = [];
      arcs = [];
      ellipses = [];
      closed = false;
    },
    closePath(): void {
      closed = true;
    },
    moveTo(x: number, y: number): void {
      points.push({ x, y });
    },
    lineTo(x: number, y: number): void {
      points.push({ x, y });
    },
    quadraticCurveTo(_cpx: number, _cpy: number, x: number, y: number): void {
      points.push({ x, y });
    },
    arc(_x: number, _y: number, r: number, start: number, end: number): void {
      arcs.push({ r, start, end });
    },
    ellipse(_x: number, _y: number, rx: number, ry: number): void {
      ellipses.push({ rx, ry });
    },
    setLineDash(segments: number[]): void {
      lineDash = segments.slice();
    },
    getLineDash(): number[] {
      return lineDash.slice();
    },
    fill(): void {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
        points: points.slice(),
        arcs: arcs.slice(),
        ellipses: ellipses.slice(),
        closed,
      });
    },
    stroke(): void {
      paints.push({
        kind: 'stroke',
        style: strokeStyle,
        globalAlpha,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
        points: points.slice(),
        arcs: arcs.slice(),
        ellipses: ellipses.slice(),
        closed,
      });
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, paints };
}

function createWorldBoundsRecorder() {
  let tx = 0;
  let ty = 0;
  let rot = 0;
  const stack: Array<{ tx: number; ty: number; rot: number }> = [];
  let curYs: number[] = [];
  let minY = Number.POSITIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let strokeCount = 0;
  let lineWidth = 1;

  const toWorldY = (lx: number, ly: number): number => ty + lx * Math.sin(rot) + ly * Math.cos(rot);

  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineCap: 'butt',
    lineJoin: 'miter',
    globalAlpha: 1,
    font: '14px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    save(): void {
      stack.push({ tx, ty, rot });
    },
    restore(): void {
      const top = stack.pop();
      if (top !== undefined) {
        tx = top.tx;
        ty = top.ty;
        rot = top.rot;
      }
    },
    translate(dx: number, dy: number): void {
      const c = Math.cos(rot);
      const s = Math.sin(rot);
      tx += dx * c - dy * s;
      ty += dx * s + dy * c;
    },
    rotate(rad: number): void {
      rot += rad;
    },
    scale(): void {},
    beginPath(): void {
      curYs = [];
    },
    closePath(): void {},
    moveTo(x: number, y: number): void {
      curYs.push(toWorldY(x, y));
    },
    lineTo(x: number, y: number): void {
      curYs.push(toWorldY(x, y));
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      curYs.push(toWorldY(cpx, cpy), toWorldY(x, y));
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      curYs.push(toWorldY(cp1x, cp1y), toWorldY(cp2x, cp2y), toWorldY(x, y));
    },
    arc(x: number, y: number, r: number): void {
      const wy = toWorldY(x, y);
      curYs.push(wy - r, wy + r);
    },
    ellipse(x: number, y: number, _rx: number, ry: number): void {
      const wy = toWorldY(x, y);
      curYs.push(wy - ry, wy + ry);
    },
    stroke(): void {
      strokeCount += 1;
      const halfLw = lineWidth * 0.5;
      for (const y of curYs) {
        if (y - halfLw < minY) minY = y - halfLw;
        if (y + halfLw > maxY) maxY = y + halfLw;
      }
    },
    fill(): void {},
    fillText(): void {},
    strokeText(): void {},
    measureText: (t: string) => ({ width: t.length * 10 }),
    setLineDash(): void {},
    clearRect(): void {},
    fillRect(): void {},
    strokeRect(): void {},
    rect(): void {},
    roundRect(): void {},
    clip(): void {},
    setTransform(): void {},
    resetTransform(): void {},
    drawImage(): void {},
    createLinearGradient: () => ({ addColorStop: () => {} }),
    createRadialGradient: () => ({ addColorStop: () => {} }),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    getBounds: () => ({ minY, maxY, strokeCount }),
  };
}

// =============================================================================
// Minimal Headless DOM Harness for Runtime ExploreScene Tests
// =============================================================================

interface MiniEl {
  tagName: string;
  className: string;
  id: string;
  textContent: string;
  innerHTML: string;
  dataset: Record<string, string>;
  style: Record<string, string>;
  children: MiniEl[];
  parentNode: MiniEl | null;
  classList: {
    add: (...tokens: string[]) => void;
    remove: (...tokens: string[]) => void;
    toggle: (token: string, force?: boolean) => boolean;
    contains: (token: string) => boolean;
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
  querySelector: () => null;
  querySelectorAll: () => never[];
  getBoundingClientRect: () => DOMRect;
  getContext?: () => CanvasRenderingContext2D;
  width?: number;
  height?: number;
}

function makeMiniEl(tag: string): MiniEl {
  const classes = new Set<string>();
  const attrs = new Map<string, string>();
  const el: MiniEl = {
    tagName: tag.toUpperCase(),
    className: '',
    id: '',
    textContent: '',
    innerHTML: '',
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    classList: {
      add: (...ts: string[]) => {
        for (const t of ts) classes.add(t);
      },
      remove: (...ts: string[]) => {
        for (const t of ts) classes.delete(t);
      },
      toggle: (t: string, f?: boolean) => {
        const next = f !== undefined ? f : !classes.has(t);
        if (next) classes.add(t);
        else classes.delete(t);
        return next;
      },
      contains: (t: string) => classes.has(t),
    },
    appendChild(c: MiniEl): MiniEl {
      c.parentNode = el;
      el.children.push(c);
      return c;
    },
    removeChild(c: MiniEl): MiniEl {
      const idx = el.children.indexOf(c);
      if (idx >= 0) el.children.splice(idx, 1);
      c.parentNode = null;
      return c;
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
        right: 1280,
        bottom: 720,
        width: 1280,
        height: 720,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      }) as DOMRect,
  };
  if (tag.toLowerCase() === 'canvas') {
    el.width = 1280;
    el.height = 720;
    el.getContext = () => createWorldBoundsRecorder().ctx;
  }
  return el;
}

interface BootedSceneAccess {
  create(): void;
  dispose(): void;
  audio: NightcodexAudio;
  vfx: BattleVfxDirector;
  storedMotionChoice: 'full' | 'reduced' | null;
  osReducedMotion: boolean;
  reducedMotion: boolean;
  battleOutroHideFoePlate: boolean;
  battleOutroRemainingSec: number;
  boundOutroConvergeRemainingSec: number;
  syncMotionStimulusMode(): void;
  updatePresentationState(
    input: Input,
    prevState: RunState,
    nextState: RunState,
    prevBattleView?: BattleView | null,
  ): void;
}

let restoreDom: (() => void) | null = null;
afterEach(() => {
  if (restoreDom !== null) {
    restoreDom();
    restoreDom = null;
  }
});

function bootExploreScene(): BootedSceneAccess {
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
      location: { search: '', href: 'http://127.0.0.1:16791/' },
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      addEventListener: () => {},
      removeEventListener: () => {},
      setTimeout: () => 1,
      clearTimeout: () => {},
      matchMedia: () => ({
        matches: false,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: fakeStorage,
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'localStorage', {
    value: fakeStorage,
    configurable: true,
    writable: true,
  });
  restoreDom = () => {
    for (const k of keys) {
      const desc = saved.get(k);
      if (desc === undefined) Reflect.deleteProperty(globalThis, k);
      else Object.defineProperty(globalThis, k, desc);
    }
  };
  const scene = new ExploreScene({
    uiContainer: host as unknown as HTMLElement,
  }) as unknown as BootedSceneAccess;
  scene.create();
  return scene;
}

// =============================================================================
// Finding #1 [P1]: Preserve <3Hz flash clock when Tier-1 impact_flash is dropped
// or evicted at MAX_STAGE_EFFECTS = 24
// =============================================================================

describe('[415d-#1][P1] Preserve <3Hz flash clock when Tier-1 impact_flash is dropped or evicted at MAX_STAGE_EFFECTS=24', () => {
  interface VfxInternals {
    stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }>;
    pendingDroppedFlashClocksMs?: number[];
  }

  function fillTwentyFourHeals(dir: BattleVfxDirector, prefix: string): void {
    for (let i = 0; i < 24; i += 1) {
      dir.trigger(
        makeBattleEvent({
          id: `${prefix}_heal_${i}`,
          kind: 'heal',
          sourceId: null,
          targetId: `ally_${i}`,
          value: 10,
        }),
        { targetPos: BATTLE_STAGE_SLOTS.allyFront },
      );
    }
  }

  it('commits <3Hz flash clock when an immediate (ageMs>=0) Tier-1 impact_flash is dropped at 24 Tier-3 slots', () => {
    const dir = new BattleVfxDirector({ maxParticles: 0 });
    const internals = dir as unknown as VfxInternals;
    fillTwentyFourHeals(dir, 'imm');
    expect(internals.stageEffects).toHaveLength(24);

    // Trigger immediate heavy elemental hit with targetId=null (emits impact_flash, no UnitHitFlash to mask drop)
    dir.trigger(
      makeBattleEvent({ id: 'imm_hit_0', kind: 'hit', targetId: null, value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
      },
    );

    // Tier-1 impact_flash stays dropped (never promoted above Tier 1!)
    expect(internals.stageEffects).toHaveLength(24);
    expect(internals.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);
    expect(internals.stageEffects.some((fx) => fx.kind === 'strike_arc')).toBe(true);

    // <3Hz reservation MUST remain committed: 160ms (~6.25Hz) must be blocked, 340ms (<3Hz) allowed
    expect(
      dir.wouldExceedFlashRateAt(160),
      '160ms after dropped Beat-0 impact_flash must still be throttled (<3Hz)',
    ).toBe(true);
    expect(
      dir.wouldExceedFlashRateAt(340),
      '340ms (>=334ms) after dropped Beat-0 impact_flash must be allowed',
    ).toBe(false);

    // Advance 160ms and fire a second heavy hit on a fresh target -> its core flare MUST be suppressed!
    dir.update(0.16);
    dir.trigger(
      makeBattleEvent({ id: 'imm_hit_1', kind: 'hit', targetId: 'foe_2', value: 26 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeBackSlots[0],
        element: 'metal',
        skillTier: 'heavy',
      },
    );
    const secondStrike = internals.stageEffects.find(
      (fx) => fx.kind === 'strike_arc' && fx.ageMs === 0,
    );
    expect(secondStrike?.suppressCoreFlare).toBe(true);
  });

  it('preserves scheduled <3Hz clock when a delayed Tier-1 impact_flash is dropped on push or evicted from stageEffects, and bounds/prunes cleanly', () => {
    // Part A: Incoming delayed impact_flash (delayMs=200) dropped at 24 Tier-3 slots
    const dropDir = new BattleVfxDirector({ maxParticles: 0 });
    const dropInt = dropDir as unknown as VfxInternals;
    fillTwentyFourHeals(dropDir, 'del_drop');

    dropDir.trigger(
      makeBattleEvent({ id: 'del_drop_hit', kind: 'hit', targetId: null, value: 32 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'water',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    expect(dropInt.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);
    expect(
      dropDir.wouldExceedFlashRateAt(40),
      '40ms (160ms before dropped delayed impact_flash at 200ms) must be throttled',
    ).toBe(true);
    expect(
      dropDir.wouldExceedFlashRateAt(360),
      '360ms (160ms after dropped delayed impact_flash at 200ms) must be throttled',
    ).toBe(true);
    expect(dropDir.wouldExceedFlashRateAt(540)).toBe(false);

    // Advance past t=200ms (delayed beat lands) + 160ms -> must STILL throttle at t=360ms AND prune pending array
    dropDir.update(0.2);
    expect(dropInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);
    dropDir.update(0.16);
    expect(
      dropDir.wouldExceedFlashRateAt(0),
      't=360ms (160ms after matured dropped delayed flash at 200ms) must remain throttled',
    ).toBe(true);
    dropDir.update(0.18); // t=540ms
    expect(dropDir.wouldExceedFlashRateAt(0)).toBe(false);

    // Part B: Existing unshown delayed impact_flash (ageMs=-200) evicted when 24 Tier-3 effects arrive
    const evictDir = new BattleVfxDirector({ maxParticles: 0 });
    const evictInt = evictDir as unknown as VfxInternals;
    evictDir.trigger(
      makeBattleEvent({ id: 'evict_hit_0', kind: 'hit', targetId: null, value: 34 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    expect(evictInt.stageEffects.some((fx) => fx.kind === 'impact_flash' && fx.ageMs < 0)).toBe(true);

    // Flood 24 Tier-3 heals to evict the unshown delayed Tier-1 impact_flash
    fillTwentyFourHeals(evictDir, 'evict_flood');
    expect(evictInt.stageEffects.some((fx) => fx.kind === 'impact_flash')).toBe(false);

    // Evicted delayed impact_flash clock at t=200ms MUST still throttle 40ms and 360ms
    expect(
      evictDir.wouldExceedFlashRateAt(40),
      '40ms (160ms before evicted delayed impact_flash at 200ms) must be throttled',
    ).toBe(true);
    expect(
      evictDir.wouldExceedFlashRateAt(360),
      '360ms (160ms after evicted delayed impact_flash at 200ms) must be throttled',
    ).toBe(true);

    // clear() & setReducedMotion(true) & beginTurnStep() prune pendingDroppedFlashClocksMs cleanly
    evictDir.beginTurnStep();
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);
    expect(evictDir.wouldExceedFlashRateAt(40)).toBe(false);

    // Re-evict and verify clear() and setReducedMotion(true) also prune cleanly
    evictDir.clear();
    evictDir.trigger(
      makeBattleEvent({ id: 'evict_hit_1', kind: 'hit', targetId: null, value: 34 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    fillTwentyFourHeals(evictDir, 'evict_flood2');
    expect((evictInt.pendingDroppedFlashClocksMs ?? []).length).toBeGreaterThan(0);
    evictDir.setReducedMotion(true);
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);

    // Bounded capacity check:
    // (1) Multiple <3Hz-spaced dropped delayed flashes accumulate genuinely (>1 entry) and reset to 0 on clear()
    evictDir.setReducedMotion(false);
    evictDir.clear();
    fillTwentyFourHeals(evictDir, 'cap_flood');
    for (const delayMs of [100, 450, 800] as const) {
      evictDir.trigger(
        makeBattleEvent({ id: `cap_spaced_${delayMs}`, kind: 'hit', targetId: null, value: 30 }),
        {
          sourcePos: BATTLE_STAGE_SLOTS.allyFront,
          targetPos: BATTLE_STAGE_SLOTS.foeFront,
          element: 'fire',
          skillTier: 'heavy',
          delayMs,
        },
      );
    }
    expect((evictInt.pendingDroppedFlashClocksMs ?? []).length).toBe(3);
    evictDir.clear();
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);

    // (2) Direct cap eviction check: MAX_PENDING_DROPPED_FLASH_CLOCKS = 16 bounds repeated inserts
    const capHelper = evictDir as unknown as {
      recordPendingDroppedFlashClock(clockMs: number): void;
      pendingDroppedFlashClocksMs: number[];
    };
    for (let k = 0; k < 24; k += 1) {
      capHelper.recordPendingDroppedFlashClock((k + 1) * 400);
    }
    expect(capHelper.pendingDroppedFlashClocksMs.length).toBe(16);
    expect(capHelper.pendingDroppedFlashClocksMs[0]).toBe(9 * 400);
    expect(capHelper.pendingDroppedFlashClocksMs[15]).toBe(24 * 400);
    evictDir.clear();
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);

    // (3) recordExternalFlash(0) prunes a 200ms dropped clock (<334ms window) while preserving a 500ms dropped clock
    fillTwentyFourHeals(evictDir, 'ext_prune_flood');
    evictDir.trigger(
      makeBattleEvent({ id: 'ext_drop_200', kind: 'hit', targetId: null, value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    evictDir.trigger(
      makeBattleEvent({ id: 'ext_drop_550', kind: 'hit', targetId: null, value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 550,
      },
    );
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(2);
    evictDir.recordExternalFlash(0);
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(1);
    expect((evictInt.pendingDroppedFlashClocksMs ?? [])[0]).toBeCloseTo(550, 4);
    expect(evictDir.wouldExceedFlashRateAt(400)).toBe(true);

    // (4) setReducedStimulus(true) prunes pre-existing pendingDroppedFlashClocksMs so unrendered flashes never commit later
    evictDir.clear();
    fillTwentyFourHeals(evictDir, 'rs_prune_flood');
    evictDir.trigger(
      makeBattleEvent({ id: 'rs_drop_200', kind: 'hit', targetId: null, value: 30 }),
      {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element: 'fire',
        skillTier: 'heavy',
        delayMs: 200,
      },
    );
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(1);
    expect(evictDir.wouldExceedFlashRateAt(40)).toBe(true);
    evictDir.setReducedStimulus(true);
    expect(evictInt.pendingDroppedFlashClocksMs ?? []).toHaveLength(0);
    expect(evictDir.wouldExceedFlashRateAt(40)).toBe(false);
    // Restoring full stimulus and advancing past t=200ms must NOT poison t=200..533ms with an unrendered flash
    evictDir.setReducedStimulus(false);
    evictDir.update(0.2);
    evictDir.update(0.16);
    expect(evictDir.wouldExceedFlashRateAt(0)).toBe(false);
    evictDir.clear();
  });
});

// =============================================================================
// Finding #4b [P1]: Clamp active battle outro timers on live reducedMotion toggle
// =============================================================================

describe('[415d-#4b][P1] Clamp active battle outro timers on live reducedMotion toggle', () => {
  it('clamps boundOutroConvergeRemainingSec <= 0.16 and battleOutroRemainingSec <= 0.62 (pact) / 0.42 (non-pact) in syncMotionStimulusMode()', () => {
    const scene = bootExploreScene();
    try {
      // 1. Live toggle into reducedMotion during a full-motion staged pact outro
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(false);

      scene.battleOutroHideFoePlate = true;
      scene.boundOutroConvergeRemainingSec = 0.44;
      scene.battleOutroRemainingSec = 1.18;

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.reducedMotion).toBe(true);
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.16, 4);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.62, 4);

      // 2. Live toggle into reducedMotion during a full-motion non-pact defeat outro
      scene.storedMotionChoice = 'full';
      scene.syncMotionStimulusMode();
      scene.battleOutroHideFoePlate = false;
      scene.boundOutroConvergeRemainingSec = 0;
      scene.battleOutroRemainingSec = 0.74;

      scene.storedMotionChoice = 'reduced';
      scene.syncMotionStimulusMode();
      expect(scene.boundOutroConvergeRemainingSec).toBe(0);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.42, 4);

      // 3. Already-shorter remaining timers are never inflated
      scene.battleOutroHideFoePlate = true;
      scene.boundOutroConvergeRemainingSec = 0.05;
      scene.battleOutroRemainingSec = 0.19;
      scene.syncMotionStimulusMode();
      expect(scene.boundOutroConvergeRemainingSec).toBeCloseTo(0.05, 4);
      expect(scene.battleOutroRemainingSec).toBeCloseTo(0.19, 4);
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Finding #5 [P1]: statusAura heavyCalmTrim + Layer-4 calm opacity & back-row drawDefeatRing < 384
// =============================================================================

describe('[415d-#5][P1] statusAura calmMotion veryDense trim & Layer-4 opacity cap + back-row drawDefeatRing clearance', () => {
  it('trims corrode bubbles on veryDense (4+) stacks under reducedStimulus while preserving reducedMotion < reducedStimulus < normal ordering', () => {
    const countBubbles = (paints: readonly RecordedAuraPaint[]): number =>
      paints.filter(
        (p) =>
          p.kind === 'stroke' &&
          p.arcs.length === 1 &&
          Math.abs(p.arcs[0]!.end - p.arcs[0]!.start - Math.PI * 2) < 1e-4,
      ).length;

    const allNormal = createAuraAlphaRecorder();
    const allStimulus = createAuraAlphaRecorder();
    const allReduced = createAuraAlphaRecorder();

    drawUnitStatusAuras(allNormal.ctx, makeAllEightAuraInput({ reducedMotion: false, reducedStimulus: false }));
    drawUnitStatusAuras(allStimulus.ctx, makeAllEightAuraInput({ reducedMotion: false, reducedStimulus: true }));
    drawUnitStatusAuras(allReduced.ctx, makeAllEightAuraInput({ reducedMotion: true, reducedStimulus: false }));

    expect(countBubbles(allNormal.paints)).toBe(2);
    expect(
      countBubbles(allStimulus.paints),
      'reducedStimulus on 4+ veryDense stacks must apply heavyCalmTrim (0 corrode bubbles)',
    ).toBe(0);
    expect(countBubbles(allReduced.paints)).toBe(0);

    // Locked-test strict ordering invariant preserved: allReduced < allStimulus < allNormal
    expect(allStimulus.paints.length).toBeLessThan(allNormal.paints.length);
    expect(allReduced.paints.length).toBeLessThan(allStimulus.paints.length);
    expect(allReduced.paints.length).toBeGreaterThan(35);
  });

  it('caps Layer-4 foreground markers and echo diamond fill effective alpha <= 0.82 under calmMotion && dense while preserving caller globalAlpha', () => {
    for (const mode of [
      { label: 'reducedMotion', reducedMotion: true, reducedStimulus: false },
      { label: 'reducedStimulus', reducedMotion: false, reducedStimulus: true },
    ] as const) {
      const rec = createAuraAlphaRecorder(1);
      drawUnitStatusAuras(
        rec.ctx,
        makeAllEightAuraInput({
          reducedMotion: mode.reducedMotion,
          reducedStimulus: mode.reducedStimulus,
        }),
      );

      // 1. drawSealTablets: 8-vertex chamfered polygons
      const sealFills = rec.paints.filter((p) => p.kind === 'fill' && p.closed && p.points.length === 8);
      const sealStrokes = rec.paints.filter((p) => p.kind === 'stroke' && p.closed && p.points.length === 8);
      expect(sealFills.length, `${mode.label}: seal tablets must still render`).toBeGreaterThan(0);
      for (const p of [...sealFills, ...sealStrokes]) {
        expect(p.effectiveAlpha, `${mode.label}: seal tablet alpha <= 0.82`).toBeLessThanOrEqual(0.82 + 1e-6);
        expect(p.effectiveAlpha, `${mode.label}: seal tablet still readable`).toBeGreaterThanOrEqual(0.5);
      }

      // 2. drawVulnerableBreachMarks: 7-point jagged open chevrons (both ink backing & dangerCoral)
      const vulnChevrons = rec.paints.filter(
        (p) => p.kind === 'stroke' && !p.closed && p.points.length === 7,
      );
      expect(vulnChevrons.length, `${mode.label}: vulnerable chevrons must still render`).toBe(4);
      for (const p of vulnChevrons) {
        expect(p.effectiveAlpha, `${mode.label}: vulnerable chevron alpha <= 0.82`).toBeLessThanOrEqual(0.82 + 1e-6);
        expect(p.effectiveAlpha, `${mode.label}: vulnerable chevron still readable`).toBeGreaterThanOrEqual(0.5);
      }

      // 3. drawWeaknessCrown: weaknessViolet arcs & downward chevrons
      const weaknessPaints = rec.paints.filter((p) => styleMatchesHex(p.style, PALETTE.weaknessViolet));
      expect(weaknessPaints.length, `${mode.label}: weakness crown must still render`).toBeGreaterThan(0);
      for (const p of weaknessPaints) {
        expect(p.effectiveAlpha, `${mode.label}: weakness crown alpha <= 0.82`).toBeLessThanOrEqual(0.82 + 1e-6);
        expect(p.effectiveAlpha, `${mode.label}: weakness crown still readable`).toBeGreaterThanOrEqual(0.5);
      }

      // 4. drawEchoAura diamond fill: batched 16-point jadeBright fill
      const echoDiamonds = rec.paints.filter(
        (p) => p.kind === 'fill' && p.closed && p.points.length === 16 && styleMatchesHex(p.style, PALETTE.jadeBright),
      );
      expect(echoDiamonds.length, `${mode.label}: echo pending diamond nodes must still render`).toBe(1);
      expect(echoDiamonds[0]!.effectiveAlpha, `${mode.label}: echo diamond alpha <= 0.82`).toBeLessThanOrEqual(
        0.82 + 1e-6,
      );
      expect(echoDiamonds[0]!.effectiveAlpha).toBeGreaterThanOrEqual(0.5);

      // Caller globalAlpha must be cleanly restored
      expect(rec.ctx.globalAlpha).toBe(1);
    }

    // Verify non-1 caller globalAlpha (e.g., 0.60 defeat fade) is preserved after drawUnitStatusAuras
    const fadedRec = createAuraAlphaRecorder(0.6);
    drawUnitStatusAuras(fadedRec.ctx, makeAllEightAuraInput({ reducedMotion: true }));
    expect(fadedRec.ctx.globalAlpha).toBeCloseTo(0.6, 5);
  });

  it('keeps back-row drawDefeatRing shatter rays and boss concentric rings strictly clear of mini-plate (y < 384) at downward cardinal angles', () => {
    const backPos = BATTLE_STAGE_SLOTS.foeBackSlots[0]!; // y = 334
    for (const isBoss of [false, true]) {
      for (const frac of [0.25, 0.45, 0.65, 0.85]) {
        const dir = new BattleVfxDirector({ maxParticles: 0 });
        dir.triggerUnitDefeat('foe_back_ko', backPos, 0, { isBoss, element: 'fire' });
        const internals = dir as unknown as {
          stageEffects: Array<{ kind: string; ageMs: number; durationMs: number; angle: number }>;
        };
        const defeatFx = internals.stageEffects.find((fx) => fx.kind === 'defeat_ring')!;
        expect(defeatFx).toBeDefined();
        defeatFx.ageMs = defeatFx.durationMs * frac;
        // Align cleave ray i=0 directly downward (+Y, sin(ang) === 1)
        const cleaveSpin = frac * 0.45;
        defeatFx.angle = Math.PI * 0.5 - cleaveSpin;

        const rec = createWorldBoundsRecorder();
        dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
        const bounds = rec.getBounds();
        expect(bounds.strokeCount).toBeGreaterThan(0);
        expect(
          bounds.maxY,
          `back-row drawDefeatRing (isBoss=${String(isBoss)}, frac=${frac}) maxY=${bounds.maxY.toFixed(2)} must stay strictly < 384`,
        ).toBeLessThan(384);
      }
    }
  });
});

// =============================================================================
// Finding #6 [P1]: Stop stale SFX across explore -> battle and battle -> gameover/victory
// =============================================================================

describe('[415d-#6][P1] ExploreScene stops stale SFX on explore->battle and battle->gameover/victory transitions', () => {
  it('calls audio.stopAllSfx() on explore->battle, battle->gameover, and battle->victory, and tolerates partial audio stubs', () => {
    const scene = bootExploreScene();
    try {
      const stopSpy = vi.spyOn(scene.audio, 'stopAllSfx');
      const baseRun = createRun(20261209, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const fakeBattle = {
        turn: 1,
        isBoss: false,
        encounterId: 'enc_test',
        enemies: [],
        turnOrder: [],
        activeActorUid: 'ally_1',
        pactAttempts: 0,
      } as unknown as NonNullable<RunState['battle']>;

      // 1. explore -> battle stops lingering explore SFX before battle-enter feedback plays
      const exploreState: RunState = { ...baseRun, phase: 'explore', battle: null, lastEvents: [] };
      const battleState: RunState = {
        ...baseRun,
        tick: baseRun.tick + 1,
        phase: 'battle',
        battle: fakeBattle,
        lastEvents: [],
      };
      scene.updatePresentationState({ type: 'move', dir: 'right' }, exploreState, battleState, null);
      expect(stopSpy, 'explore -> battle must call stopAllSfx()').toHaveBeenCalledTimes(1);

      // 2. battle -> gameover stops lingering battle SFX
      const gameoverState: RunState = {
        ...battleState,
        tick: battleState.tick + 1,
        phase: 'gameover',
        battle: null,
        lastEvents: [],
      };
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleState,
        gameoverState,
        null,
      );
      expect(stopSpy, 'battle -> gameover must call stopAllSfx()').toHaveBeenCalledTimes(2);

      // 3. battle -> victory stops lingering battle SFX
      const victoryState: RunState = {
        ...battleState,
        tick: battleState.tick + 1,
        phase: 'victory',
        battle: null,
        lastEvents: [],
      };
      scene.updatePresentationState(
        { type: 'use_skill', skillIndex: 0 },
        battleState,
        victoryState,
        null,
      );
      expect(stopSpy, 'battle -> victory must call stopAllSfx()').toHaveBeenCalledTimes(3);

      // 4. Partial audio stub without stopAllSfx method must not throw on either transition
      const partialAudio = { playCue: vi.fn() } as unknown as NightcodexAudio;
      const realAudio = scene.audio;
      scene.audio = partialAudio;
      try {
        expect(() =>
          scene.updatePresentationState({ type: 'move', dir: 'right' }, exploreState, battleState, null),
        ).not.toThrow();
        expect(() =>
          scene.updatePresentationState(
            { type: 'use_skill', skillIndex: 0 },
            battleState,
            gameoverState,
            null,
          ),
        ).not.toThrow();
      } finally {
        scene.audio = realAudio;
      }
    } finally {
      scene.dispose();
    }
  });
});
