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
import {
  type BattleEntranceDirector,
  type BattleEntranceSnapshot,
} from '../src/render/battleEntrance';
import { VIEWPORT, type Point2D } from '../src/render/coords';
import type { DungeonRenderView } from '../src/render/tiles';
import type { BattleVfxDirector } from '../src/render/vfx';
import type { NightcodexAudio } from '../src/audio/synth';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type Input,
  type Point,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { mountHud, type HudController, type HudUpdateOptions } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM & Recording Canvas2D Harness
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const child of this.children) {
      if (child.contains(target)) return true;
    }
    return false;
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;

  constructor(el: FakeElement) {
    this.el = el;
  }

  public add(token: string): void {
    this.toggle(token, true);
  }

  public remove(token: string): void {
    this.toggle(token, false);
  }

  public contains(token: string): boolean {
    return this.el.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const has = tokens.has(token);
    const shouldHave = force !== undefined ? force : !has;
    if (shouldHave) {
      tokens.add(token);
    } else {
      tokens.delete(token);
    }
    this.el.className = Array.from(tokens).join(' ');
    return shouldHave;
  }
}

function createNoopCtx(): CanvasRenderingContext2D {
  let currentAlpha = 1;
  let currentFont = '600 12px monospace';
  const alphaStack: number[] = [];
  const ctx = {
    fillStyle: '#000000',
    strokeStyle: '#000000',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    textAlign: 'left',
    textBaseline: 'alphabetic',
    get font() {
      return currentFont;
    },
    set font(v: string) {
      currentFont = v;
    },
    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(v: number) {
      currentAlpha = v;
    },
    save() {
      alphaStack.push(currentAlpha);
    },
    restore() {
      const prev = alphaStack.pop();
      if (prev !== undefined) {
        currentAlpha = prev;
      }
    },
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    setLineDash() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    drawImage() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    fill() {},
    stroke() {},
    strokeText() {},
    fillText() {},
    measureText(text: string) {
      return { width: text.length * 9 };
    },
    createLinearGradient() {
      return { addColorStop() {} };
    },
    createRadialGradient() {
      return { addColorStop() {} };
    },
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: ListenerEntry[] = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public blur(): void {}
  public focus(): void {}
  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 0, height: 0 };
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    for (const child of this.children) visit(child);
    return out;
  }

  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(cls))[0] ?? null;
  }

  public getContext(): CanvasRenderingContext2D {
    return createNoopCtx();
  }
}

class FakeDocument {
  public readonly body = new FakeElement('body');
  public readonly listeners: ListenerEntry[] = [];
  public visibilityState = 'visible';

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  public getElementById(): null {
    return null;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }
}

interface StageEncounterSpriteView {
  readonly id: string;
  readonly speciesId: string;
  readonly pos: Point;
  readonly tier: 'common' | 'elite' | 'boss';
  readonly chasing: boolean;
}

interface ExploreSceneTestAccess {
  runState: RunState | null;
  currentVm: UiViewModel;
  stageDungeonView: DungeonRenderView;
  reducedMotion: boolean;
  osReducedMotion: boolean;
  storedMotionChoice: 'full' | 'reduced' | null;
  hud: HudController | null;
  vfx: BattleVfxDirector;
  audio: NightcodexAudio;
  battleEntrance: BattleEntranceDirector;
  pendingBattleStartFeedback?: unknown;
  selectedTargetIndex: number;
  hasManualTargetSelection: boolean;
  onKeyDown(ev: KeyboardEvent): void;
  onKeyUp(ev: KeyboardEvent): void;
  dispatch(input: Input, isRepeat?: boolean, glideCarryoverSec?: number): void;
  toggleMotionMode(): void;
  syncMotionStimulusMode(): void;
  skipBattleEntrance(): void;
  renderBattleStage(
    ctx: CanvasRenderingContext2D,
    battle: BattleView,
    width: number,
    height: number,
    hidePrimaryFoePlate?: boolean,
    entrance?: BattleEntranceSnapshot | null,
  ): void;
  renderExploreStage(
    ctx: CanvasRenderingContext2D,
    vm: UiViewModel,
    width: number,
    height: number,
    entranceOpts?: {
      readonly dungeonView: DungeonRenderView;
      readonly cameraOverride: Point2D;
      readonly spritesOverride: readonly StageEncounterSpriteView[];
    },
  ): void;
  drawTargetLockReticle(ctx: CanvasRenderingContext2D, entry: unknown): void;
  drawBackSnipeIndicator(ctx: CanvasRenderingContext2D, entry: unknown): void;
  drawEncounterStatusPill(
    ctx: CanvasRenderingContext2D,
    cx: number,
    topY: number,
    label: string,
    chasing: boolean,
    viewportWidth: number,
  ): void;
  update(time: number, delta: number): void;
  dispose(): void;
}

const DIR_TO_KEY: Readonly<Record<Direction, string>> = {
  right: 'ArrowRight',
  left: 'ArrowLeft',
  down: 'ArrowDown',
  up: 'ArrowUp',
};

function makeKey(code: string, repeat = false): KeyboardEvent {
  return {
    code,
    repeat,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    defaultPrevented: false,
    target: null,
    preventDefault() {},
  } as unknown as KeyboardEvent;
}

function findEncounterApproach(
  seed: number,
  starterParty: readonly StarterCreatureSpec[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'up', dx: 0, dy: -1 },
  ];
  let st = createRun(seed, {
    starterParty,
    content: CONTENT_PACK,
    rollStarterAffixes: true,
    shrineChoiceMode: true,
  });
  const d = st.dungeon;
  const enc = d.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error('No unresolved encounter');
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  let path: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (Math.abs(cur.x - enc.pos.x) + Math.abs(cur.y - enc.pos.y) <= 1) {
      path = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of path) {
    const next = step(st, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle') {
      return { preState: st, triggerDir: dir };
    }
    st = next;
  }
  throw new Error('Failed to reach battle trigger step');
}

function makeBossPreState(
  seed: number,
  starterParty: readonly StarterCreatureSpec[],
): { readonly preState: RunState; readonly triggerDir: Direction } {
  const { preState, triggerDir } = findEncounterApproach(seed, starterParty);
  // Promote the adjacent unresolved encounter to tier 'boss' so stepping into it triggers a real boss battle
  const bossEncs = preState.dungeon.encounters.map((e) =>
    !e.resolved ? { ...e, tier: 'boss' as const } : e,
  );
  return {
    preState: {
      ...preState,
      dungeon: {
        ...preState.dungeon,
        encounters: bossEncs,
      },
    },
    triggerDir,
  };
}

function makeEntranceSnap(overrides: Partial<BattleEntranceSnapshot>): BattleEntranceSnapshot {
  return {
    active: true,
    mode: 'normal',
    phase: 'arrive',
    renderScene: 'battle',
    inputLocked: true,
    elapsedMs: 700,
    totalMs: 1020,
    cameraZoom: 1,
    cameraFocusX: 5,
    cameraFocusY: 5,
    enemyWorldPos: { x: 6, y: 5 },
    alertProgress: 0,
    wipeProgress: 0,
    allySlideX: 0,
    allyBackSlideX: 0,
    foeSlideX: 0,
    foeBackSlideX: 0,
    unitAlpha: 1,
    plateOffsetY: 0,
    plateAlpha: 1,
    bannerAlpha: 0.5,
    bannerScale: 1,
    hudAlpha: 0.5,
    ...overrides,
  };
}

// =============================================================================
// Test Suite
// =============================================================================

describe('R13 Entrance HUD Sync, Deferred Battle-Start VFX & Polish', () => {
  const origWindow = (globalThis as { window?: unknown }).window;
  const origDocument = (globalThis as { document?: unknown }).document;
  const origNode = (globalThis as { Node?: unknown }).Node;
  const origElement = (globalThis as { Element?: unknown }).Element;
  const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
  const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;

  function installGlobals(reducedMotion = false, installFakeDom = false): FakeDocument | null {
    const store = new Map<string, string>();
    (globalThis as { window?: unknown }).window = {
      innerWidth: 1280,
      innerHeight: 720,
      devicePixelRatio: 1,
      location: { search: '?new=1&seed=3' },
      matchMedia: (query: string) => ({
        matches: reducedMotion && query.includes('prefers-reduced-motion: reduce'),
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }),
      localStorage: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => {
          store.set(k, v);
        },
        removeItem: (k: string) => {
          store.delete(k);
        },
      },
      addEventListener: () => {},
      removeEventListener: () => {},
    };
    if (installFakeDom) {
      const fakeDoc = new FakeDocument();
      (globalThis as { document?: unknown }).document = fakeDoc;
      (globalThis as { Node?: unknown }).Node = FakeNode;
      (globalThis as { Element?: unknown }).Element = FakeElement;
      (globalThis as { HTMLElement?: unknown }).HTMLElement = FakeElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = FakeElement;
      return fakeDoc;
    }
    if (typeof (globalThis as { HTMLElement?: unknown }).HTMLElement === 'undefined') {
      class MockHTMLElement {}
      class MockHTMLButtonElement extends MockHTMLElement {}
      (globalThis as { HTMLElement?: unknown }).HTMLElement = MockHTMLElement;
      (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = MockHTMLButtonElement;
    }
    return null;
  }

  afterEach(() => {
    if (origWindow === undefined) delete (globalThis as { window?: unknown }).window;
    else (globalThis as { window?: unknown }).window = origWindow;
    if (origDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = origDocument;
    if (origNode === undefined) delete (globalThis as { Node?: unknown }).Node;
    else (globalThis as { Node?: unknown }).Node = origNode;
    if (origElement === undefined) delete (globalThis as { Element?: unknown }).Element;
    else (globalThis as { Element?: unknown }).Element = origElement;
    if (origHTMLElement === undefined) delete (globalThis as { HTMLElement?: unknown }).HTMLElement;
    else (globalThis as { HTMLElement?: unknown }).HTMLElement = origHTMLElement;
    if (origHTMLButtonElement === undefined) delete (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
    else (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = origHTMLButtonElement;
  });

  // ===========================================================================
  // 1. R13 P1-2: BattleEntranceSnapshot.hudAlpha wired into hud.ts & ExploreScene
  // ===========================================================================

  describe('P1-2: battleHudAlpha HUD sync', () => {
    it('hides bindingBar & battle coachStrip at alpha <= 0.01, fades with pointerEvents=none in (0.01, 0.99), and clears inline styles at >= 0.99', () => {
      installGlobals(false, true);
      const container = new FakeElement('div');
      const hud = mountHud(container as unknown as HTMLElement, {
        onUseSkill: () => {},
        onAttemptPact: () => {},
        onFlee: () => {},
      });

      const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
      const battleVmWithCoach: UiViewModel = {
        ...baseBattleVm,
        phase: 'battle',
        onboarding: {
          mode: 'battle_attack',
          stepTag: '战斗引导',
          text: '按 [J] 出招压低气血并叠加虚弱，达标后按 [P] 结契。',
          highlightAction: 'skill0',
        },
      };
      const battleVmPactCoach: UiViewModel = {
        ...baseBattleVm,
        phase: 'battle',
        onboarding: {
          mode: 'battle_pact',
          stepTag: '结契引导',
          text: '条件已达成，按 [P] 结契收编！',
          highlightAction: 'pact',
        },
      };

      try {
        // 1. Alpha <= 0.01 (behind opaque ink wipe): bindingBar & battle coachStrip hidden
        hud.update(battleVmWithCoach, { battleHudAlpha: 0 });
        const bindingBar = container.findByClass('nc-binding-bar')!;
        const coachStrip = container.findByClass('nc-coach-strip')!;
        expect(bindingBar).not.toBeNull();
        expect(coachStrip).not.toBeNull();
        expect(bindingBar.hidden).toBe(true);
        expect(coachStrip.hidden).toBe(true);

        hud.update(battleVmPactCoach, { battleHudAlpha: 0.01 });
        expect(bindingBar.hidden).toBe(true);
        expect(coachStrip.hidden).toBe(true);

        // 2. Intermediate arrival alpha (0.01 < alpha < 0.99): visible, opacity formatted to 3 decimals, pointerEvents='none'
        hud.update(battleVmWithCoach, { battleHudAlpha: 0.45 });
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('0.450');
        expect(bindingBar.style.pointerEvents).toBe('none');
        expect(coachStrip.hidden).toBe(false);
        expect(coachStrip.style.opacity).toBe('0.450');
        expect(coachStrip.style.pointerEvents).toBe('none');

        // 3. Settled alpha >= 1 (matches BattleEntranceDirector inputLocked = hudAlpha < 1): inline opacity & pointerEvents cleared cleanly
        hud.update(battleVmWithCoach, { battleHudAlpha: 1 });
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('');
        expect(bindingBar.style.pointerEvents).toBe('');
        expect(coachStrip.hidden).toBe(false);
        expect(coachStrip.style.opacity).toBe('');
        expect(coachStrip.style.pointerEvents).toBe('');

        // 4. Omitted option / non-finite value defaults cleanly to full visibility
        hud.update(battleVmWithCoach, { battleHudAlpha: 0.4 });
        hud.update(battleVmWithCoach);
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('');
        expect(bindingBar.style.pointerEvents).toBe('');
        expect(coachStrip.style.opacity).toBe('');
        expect(coachStrip.style.pointerEvents).toBe('');

        hud.update(battleVmWithCoach, { battleHudAlpha: Number.NaN });
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('');
        expect(bindingBar.style.pointerEvents).toBe('');

        // 5. Preview and outro bypass entrance hudAlpha gating & clear inline styles
        hud.update(battleVmWithCoach, { battleHudAlpha: 0.35 });
        hud.update(battleVmWithCoach, { isPreview: true, battleHudAlpha: 0 });
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('');
        expect(bindingBar.style.pointerEvents).toBe('');

        hud.update(battleVmWithCoach, { battleHudAlpha: 0.35 });
        hud.update(battleVmWithCoach, { inBattleOutro: true, battleHudAlpha: 0 });
        expect(bindingBar.hidden).toBe(false);
        expect(bindingBar.style.opacity).toBe('');
        expect(bindingBar.style.pointerEvents).toBe('');
        expect(coachStrip.hidden).toBe(false);
        expect(coachStrip.style.opacity).toBe('');
        expect(coachStrip.style.pointerEvents).toBe('');

        // 6. Explore phase clears any stale battle inline styles on coachStrip
        const exploreVm: UiViewModel = {
          ...createPreviewViewModelSource('dungeon').getSnapshot(),
          phase: 'explore',
          onboarding: {
            mode: 'explore',
            stepTag: '探索引导',
            text: '方向键移动探索地牢。',
            highlightAction: null,
          },
        };
        hud.update(battleVmWithCoach, { battleHudAlpha: 0.4 });
        hud.update(exploreVm, { battleHudAlpha: 0 });
        expect(coachStrip.hidden).toBe(false);
        expect(coachStrip.style.opacity).toBe('');
        expect(coachStrip.style.pointerEvents).toBe('');
      } finally {
        hud.destroy();
      }
    });

    it('ExploreScene passes battleHudAlpha to hud.update with zero redundant churn during alert/wipe and ramps smoothly during arrive', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = findEncounterApproach(3);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const hudCalls: Array<{ readonly phase: UiViewModel['phase']; readonly alpha: number | undefined }> = [];
      scene.hud = {
        update(vm: UiViewModel, opts?: HudUpdateOptions) {
          hudCalls.push({ phase: vm.phase, alpha: opts?.battleHudAlpha });
        },
        destroy() {},
      };

      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        // Initial trigger synced once while renderScene === 'explore' with battleHudAlpha === 0
        expect(hudCalls.length).toBe(1);
        expect(hudCalls[0]?.phase).toBe('explore');
        expect(hudCalls[0]?.alpha).toBe(0);

        // Advance through alert + wipe first half (still explore renderScene): ZERO redundant HUD calls
        let time = 1000;
        let exploreFrames = 0;
        while (scene.battleEntrance.getSnapshot().renderScene === 'explore') {
          scene.update(time, 16.67);
          time += 16.67;
          exploreFrames += 1;
          if (scene.battleEntrance.getSnapshot().renderScene === 'explore') {
            expect(hudCalls.length).toBe(1);
          }
          if (exploreFrames > 40) break;
        }
        expect(exploreFrames).toBeGreaterThan(5);

        // At wipe midpoint flip to renderScene === 'battle', HUD syncs ONCE with battle phase & alpha 0
        expect(scene.battleEntrance.getSnapshot().renderScene).toBe('battle');
        expect(scene.battleEntrance.getSnapshot().phase).toBe('wipe');
        expect(hudCalls.length).toBe(2);
        expect(hudCalls[1]?.phase).toBe('battle');
        expect(hudCalls[1]?.alpha).toBe(0);

        // Remaining wipe frames (hudAlpha stays 0): ZERO redundant HUD calls!
        let secondHalfWipeFrames = 0;
        while (scene.battleEntrance.getSnapshot().phase === 'wipe') {
          scene.update(time, 16.67);
          time += 16.67;
          if (scene.battleEntrance.getSnapshot().phase === 'wipe') {
            secondHalfWipeFrames += 1;
            expect(hudCalls.length).toBe(2);
          }
          if (secondHalfWipeFrames > 30) break;
        }
        expect(secondHalfWipeFrames).toBeGreaterThan(2);

        // During arrive, hudAlpha ramps from >0 to 1
        const arriveAlphas: number[] = [];
        for (let i = 0; i < 40 && scene.battleEntrance.isActive(); i += 1) {
          const before = hudCalls.length;
          scene.update(time, 16.67);
          time += 16.67;
          if (hudCalls.length > before) {
            arriveAlphas.push(hudCalls[hudCalls.length - 1]!.alpha ?? -1);
          }
        }

        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(arriveAlphas.some((a) => a > 0.01 && a < 0.99)).toBe(true);
        expect(hudCalls[hudCalls.length - 1]?.alpha).toBe(1);
      } finally {
        scene.dispose();
      }
    });
  });

  // ===========================================================================
  // 2. R13 P1-3: Defer Battle-Start on_enter Passive & Relic VFX/SFX Until arrive
  // ===========================================================================

  describe('P1-3: deferred battle-start passive & relic VFX/SFX', () => {
    const ON_ENTER_STARTERS: readonly StarterCreatureSpec[] = [
      { speciesId: 'seal_edict' }, // has on_enter passive `seal_decree` (shield + enemy seal + calm)
      { speciesId: 'echo_chime' }, // has on_enter passive `echo_toll`
      { speciesId: 'echo_bamboo' }, // has on_enter passive `echo_rustle`
    ];

    it('defers on_enter passive VFX & SFX during alert/wipe and flushes them once on entering arrive', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = findEncounterApproach(3, ON_ENTER_STARTERS);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');
      const cueSpy = vi.spyOn(scene.audio, 'playCue');

      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        expect(scene.runState?.phase).toBe('battle');
        const battleStartEvents = scene.currentVm.battle?.recentEvents ?? [];
        const nonBossEvents = battleStartEvents.filter((ev) => ev.kind !== 'boss_intro');
        expect(nonBossEvents.length).toBeGreaterThan(0);

        // At t = 0 (alert): ZERO battle-start passive VFX/SFX fired behind explore alert!
        expect(scene.battleEntrance.getSnapshot().phase).toBe('alert');
        expect(vfxSpy).toHaveBeenCalledTimes(0);
        expect(battleAudioSpy).toHaveBeenCalledTimes(0);
        expect(scene.vfx.getActiveEffectCount()).toBe(0);

        const footstepsAtTrigger = cueSpy.mock.calls.filter((c) => c[0] === 'footstep').length;

        // Step across alert & wipe (until right before arrive): STILL zero passive VFX/SFX
        let time = 1000;
        let guard = 0;
        while (scene.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 60) {
          scene.update(time, 16.67);
          time += 16.67;
          guard += 1;
          if (scene.battleEntrance.getSnapshot().phase !== 'arrive') {
            expect(vfxSpy).toHaveBeenCalledTimes(0);
            expect(battleAudioSpy).toHaveBeenCalledTimes(0);
          }
        }

        // Exact frame entering `arrive`: deferred battle-start VFX & SFX flush immediately!
        expect(scene.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(vfxSpy).toHaveBeenCalledTimes(nonBossEvents.length);
        expect(battleAudioSpy.mock.calls.length).toBeGreaterThan(0);
        expect(scene.vfx.getActiveEffectCount()).toBeGreaterThan(0);

        // Explore cues (footstep) MUST NOT replay on deferred flush!
        const footstepsAfterFlush = cueSpy.mock.calls.filter((c) => c[0] === 'footstep').length;
        expect(footstepsAfterFlush).toBe(footstepsAtTrigger);

        // Finishing arrive MUST NOT double-fire the deferred events!
        const vfxCountAtArrive = vfxSpy.mock.calls.length;
        const audioCountAtArrive = battleAudioSpy.mock.calls.length;
        while (scene.battleEntrance.isActive()) {
          scene.update(time, 16.67);
          time += 16.67;
        }
        expect(vfxSpy).toHaveBeenCalledTimes(vfxCountAtArrive);
        expect(battleAudioSpy).toHaveBeenCalledTimes(audioCountAtArrive);
      } finally {
        scene.dispose();
      }
    });

    it('flushes deferred battle-start VFX/SFX immediately on skipBattleEntrance()', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = findEncounterApproach(3, ON_ENTER_STARTERS);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');
      const battleAudioSpy = vi.spyOn(scene.audio, 'playBattleEvent');

      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        const nonBossEvents = (scene.currentVm.battle?.recentEvents ?? []).filter(
          (ev) => ev.kind !== 'boss_intro',
        );
        expect(nonBossEvents.length).toBeGreaterThan(0);
        expect(vfxSpy).toHaveBeenCalledTimes(0);
        expect(battleAudioSpy).toHaveBeenCalledTimes(0);

        // Press any key to skip entrance during alert -> pending feedback flushes immediately
        scene.onKeyDown(makeKey('KeyJ'));
        expect(scene.battleEntrance.isActive()).toBe(false);
        expect(vfxSpy).toHaveBeenCalledTimes(nonBossEvents.length);
        expect(battleAudioSpy.mock.calls.length).toBeGreaterThan(0);
      } finally {
        scene.dispose();
      }
    });

    it('plays boss_intro audio immediately at t=0, defers on_enter passives until arrive, and never double-plays boss_intro on flush or skip', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = makeBossPreState(3, ON_ENTER_STARTERS);

      // Case A: Natural arrival
      const sceneA = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpyA = vi.spyOn(sceneA.vfx, 'trigger');
      const audioSpyA = vi.spyOn(sceneA.audio, 'playBattleEvent');
      try {
        sceneA.runState = preState;
        sceneA.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        sceneA.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        const allEvents = sceneA.currentVm.battle?.recentEvents ?? [];
        const bossIntroEvents = allEvents.filter((ev) => ev.kind === 'boss_intro');
        const passiveEvents = allEvents.filter((ev) => ev.kind !== 'boss_intro');
        expect(bossIntroEvents.length).toBe(1);
        expect(passiveEvents.length).toBeGreaterThan(0);

        // At t=0: boss_intro audio played immediately, passive VFX & passive audio deferred
        expect(audioSpyA.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(1);
        expect(audioSpyA.mock.calls.filter((c) => c[0].kind !== 'boss_intro').length).toBe(0);
        expect(vfxSpyA).toHaveBeenCalledTimes(0);

        // Advance to arrive
        let time = 1000;
        let guard = 0;
        while (sceneA.battleEntrance.getSnapshot().phase !== 'arrive' && guard < 80) {
          sceneA.update(time, 16.67);
          time += 16.67;
          guard += 1;
        }
        expect(sceneA.battleEntrance.getSnapshot().phase).toBe('arrive');
        expect(vfxSpyA).toHaveBeenCalledTimes(passiveEvents.length);
        expect(vfxSpyA.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(0);
        // boss_intro audio still played ONLY ONCE
        expect(audioSpyA.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(1);
        expect(audioSpyA.mock.calls.filter((c) => c[0].kind !== 'boss_intro').length).toBeGreaterThan(0);
      } finally {
        sceneA.dispose();
      }

      // Case B: Skip mid-alert also never double-plays boss_intro
      const sceneB = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpyB = vi.spyOn(sceneB.vfx, 'trigger');
      const audioSpyB = vi.spyOn(sceneB.audio, 'playBattleEvent');
      try {
        sceneB.runState = preState;
        sceneB.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        sceneB.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        expect(audioSpyB.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(1);
        sceneB.skipBattleEntrance();
        expect(audioSpyB.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(1);
        expect(vfxSpyB.mock.calls.filter((c) => c[0].kind === 'boss_intro').length).toBe(0);
        expect(vfxSpyB.mock.calls.length).toBeGreaterThan(0);
      } finally {
        sceneB.dispose();
      }
    });

    it('clears pendingBattleStartFeedback on restart and teardownResources()', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = findEncounterApproach(3, ON_ENTER_STARTERS);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpy = vi.spyOn(scene.vfx, 'trigger');

      try {
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        expect(scene.pendingBattleStartFeedback).not.toBeNull();

        // Restart mid-entrance clears pending feedback cleanly
        scene.dispatch({ type: 'restart' });
        expect(scene.pendingBattleStartFeedback).toBeNull();
        expect(vfxSpy).toHaveBeenCalledTimes(0);

        // Re-trigger and dispose clears pending feedback cleanly
        scene.runState = preState;
        scene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        scene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));
        expect(scene.pendingBattleStartFeedback).not.toBeNull();
      } finally {
        scene.dispose();
      }
      expect(scene.pendingBattleStartFeedback).toBeNull();
    });
  });

  // ===========================================================================
  // 3. R13 P2-5: Visual Polish & Mid-Entrance reducedMotion Toggle
  // ===========================================================================

  describe('P2-5: battle entrance visual polish & mid-entrance reducedMotion toggle', () => {
    it('gates target lock reticle & back-row snipe indicator on unit arrival (|slideX| <= 4) and scales by plateAlpha', () => {
      installGlobals(false, false);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot().battle!;
      const leadFoe = baseBattle.foes[0]!;
      const backFoe = {
        ...leadFoe,
        instanceId: 'foe_back_snipe_1',
        name: '影尾兽',
        row: 'back' as const,
        isActive: false,
        hp: 40,
        maxHp: 40,
      };
      const dualBattle: BattleView = {
        ...baseBattle,
        foes: [{ ...leadFoe, row: 'front', isActive: true, hp: 50, maxHp: 50 }, backFoe],
        livingFoeCount: 2,
        activeSkills: [
          {
            skillIndex: 0,
            id: 'snipe_test',
            name: '穿影针',
            keyHint: 'J',
            description: '越排狙击后排',
            rowTarget: 'back',
            castable: true,
          },
        ],
      };

      scene.currentVm = { ...scene.currentVm, phase: 'battle', battle: dualBattle };
      scene.selectedTargetIndex = 0;
      scene.hasManualTargetSelection = false;

      const reticleAlphas: number[] = [];
      const snipeAlphas: number[] = [];
      vi.spyOn(scene, 'drawTargetLockReticle').mockImplementation((ctx) => {
        reticleAlphas.push(ctx.globalAlpha);
      });
      vi.spyOn(scene, 'drawBackSnipeIndicator').mockImplementation((ctx) => {
        snipeAlphas.push(ctx.globalAlpha);
      });

      const ctx = createNoopCtx();
      try {
        // 1. Early arrive: plateAlpha = 0.5, BOTH foes still sliding (> 4px) -> ZERO reticles on empty pedestals!
        scene.renderBattleStage(
          ctx,
          dualBattle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          makeEntranceSnap({ plateAlpha: 0.5, foeSlideX: 72, foeBackSlideX: 135 }),
        );
        expect(reticleAlphas.length).toBe(0);
        expect(snipeAlphas.length).toBe(0);

        // 2. Front foe arrived (|foeSlideX| <= 4), back foe still sliding (|foeBackSlideX| = 28 > 4):
        //    Only front reticle renders, with globalAlpha multiplied by plateAlpha (0.72)!
        scene.renderBattleStage(
          ctx,
          dualBattle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          makeEntranceSnap({ plateAlpha: 0.72, foeSlideX: 2.5, foeBackSlideX: 28 }),
        );
        expect(reticleAlphas.length).toBe(1);
        expect(reticleAlphas[0]).toBeCloseTo(0.72, 3);
        expect(snipeAlphas.length).toBe(0);

        // 3. Both arrived (|foeSlideX| <= 4, |foeBackSlideX| <= 4): both render scaled by plateAlpha (0.85)!
        reticleAlphas.length = 0;
        snipeAlphas.length = 0;
        scene.renderBattleStage(
          ctx,
          dualBattle,
          VIEWPORT.width,
          VIEWPORT.height,
          false,
          makeEntranceSnap({ plateAlpha: 0.85, foeSlideX: 0, foeBackSlideX: 3.5 }),
        );
        expect(reticleAlphas.length).toBe(1);
        expect(reticleAlphas[0]).toBeCloseTo(0.85, 3);
        expect(snipeAlphas.length).toBe(1);
        expect(snipeAlphas[0]).toBeCloseTo(0.85, 3);
        expect(ctx.globalAlpha).toBeCloseTo(1, 5);
      } finally {
        scene.dispose();
      }
    });

    it('omits explore encounter status pill for triggered foe during battle entrance alert to prevent ! collision, while keeping other foes pills', () => {
      installGlobals(false, false);
      const scene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const pillLabels: string[] = [];
      vi.spyOn(scene, 'drawEncounterStatusPill').mockImplementation((_ctx, _cx, _y, label) => {
        pillLabels.push(label);
      });

      const exploreVm = createPreviewViewModelSource('dungeon').getSnapshot();
      const playerPos = { x: exploreVm.dungeon.playerX, y: exploreVm.dungeon.playerY };
      const triggeredPos = { x: playerPos.x, y: Math.max(0, playerPos.y - 1) }; // South approach (enemy north of player)
      const otherPos = { x: Math.min(exploreVm.dungeon.width - 1, playerPos.x + 2), y: playerPos.y };

      const sprites: readonly StageEncounterSpriteView[] = [
        { id: 'enc_triggered', speciesId: 'corrode_moss', pos: triggeredPos, tier: 'common', chasing: true },
        { id: 'enc_other', speciesId: 'seal_stele', pos: otherPos, tier: 'boss', chasing: false },
      ];

      scene.battleEntrance.start({
        isBoss: false,
        reducedMotion: false,
        enemyWorldPos: triggeredPos,
        playerWorldPos: playerPos,
        seed: 42,
      });

      const ctx = createNoopCtx();
      try {
        scene.renderExploreStage(ctx, exploreVm, VIEWPORT.width, VIEWPORT.height, {
          dungeonView: scene.stageDungeonView,
          cameraOverride: playerPos,
          spritesOverride: sprites,
        });

        // Triggered chasing foe's `追击 · 距1` pill MUST be omitted while `!` seal diamond is showing
        expect(pillLabels.some((l) => l.startsWith('追击'))).toBe(false);
        // Non-triggered boss encounter's `镇守 · 距2` pill still renders cleanly
        expect(pillLabels.some((l) => l.startsWith('镇守'))).toBe(true);
      } finally {
        scene.dispose();
      }
    });

    it('immediately skips an active full-motion entrance when reducedMotion is toggled on mid-entrance, without skipping an already-reduced entrance', () => {
      installGlobals(false, false);
      const { preState, triggerDir } = findEncounterApproach(3, [
        { speciesId: 'seal_edict' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ]);

      // 1. Normal mode -> toggle reducedMotion mid-entrance -> skips immediately & flushes pending feedback
      const normalScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      const vfxSpy = vi.spyOn(normalScene.vfx, 'trigger');
      const hudAlphas: Array<number | undefined> = [];
      normalScene.hud = {
        update(_vm, opts) {
          hudAlphas.push(opts?.battleHudAlpha);
        },
        destroy() {},
      };
      try {
        normalScene.runState = preState;
        normalScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        normalScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        expect(normalScene.reducedMotion).toBe(false);
        expect(normalScene.battleEntrance.isActive()).toBe(true);
        expect(normalScene.battleEntrance.getSnapshot().mode).toBe('normal');
        expect(vfxSpy).toHaveBeenCalledTimes(0);

        // Toggle motion mode to reduced mid-entrance
        normalScene.toggleMotionMode();

        expect(normalScene.reducedMotion).toBe(true);
        expect(normalScene.battleEntrance.isActive()).toBe(false);
        expect(normalScene.battleEntrance.getSnapshot().cameraZoom).toBe(1);
        expect(vfxSpy.mock.calls.length).toBeGreaterThan(0);
        expect(hudAlphas[hudAlphas.length - 1]).toBe(1);
      } finally {
        normalScene.dispose();
      }

      // 2. Already-reduced entrance stays active if syncMotionStimulusMode() runs while reducedMotion stays true
      installGlobals(false, false);
      const reducedScene = new ExploreScene() as unknown as ExploreSceneTestAccess;
      try {
        reducedScene.toggleMotionMode();
        reducedScene.runState = preState;
        reducedScene.onKeyDown(makeKey(DIR_TO_KEY[triggerDir]));
        reducedScene.onKeyUp(makeKey(DIR_TO_KEY[triggerDir]));

        expect(reducedScene.reducedMotion).toBe(true);
        expect(reducedScene.battleEntrance.isActive()).toBe(true);
        expect(reducedScene.battleEntrance.getSnapshot().mode).toBe('reduced');

        reducedScene.syncMotionStimulusMode();
        expect(reducedScene.battleEntrance.isActive()).toBe(true);
      } finally {
        reducedScene.dispose();
      }
    });
  });
});
