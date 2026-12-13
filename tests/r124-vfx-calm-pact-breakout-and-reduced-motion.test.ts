/**
 * R124 — Combat VFX Calm Pact Breakout, Live Reduced-Motion Lockstep, & Sim->HUD Ambush Filter Parity
 *
 * Covers:
 * 1. Calm pact breakout (`pact_resolved { succeeded: false, enraged: false }` -> `label: '结契失败 · 挣脱封印'`):
 *    - Muted slate/amber seal-shatter VFX (`color: PALETTE.textSecondary`, `secondaryColor: PALETTE.amberMuted`, `isHeavy: false`)
 *    - Milder camera shake (1.5px / 80ms), ZERO `rage_surge` unit motion, 4 muted slate/amber shards
 *    - Callout `'结契未成 · 挣脱'` in `PALETTE.textSecondary` (size 17, priority 3)
 *    - `drawBindFailRage` draws 3 fractured seal arcs (`arc`) WITHOUT rising rage fangs (`closePath` = 0)
 *    - True enraged failure preserves 100% existing coral `'结契失败 · 激怒'`, `rage_surge`, 8 shards, 4px/140ms shake, and 3 rising fangs
 *    - End-to-end `projectSimBattleEvents` -> `BattleVfxDirector.trigger` parity for both `enraged: false` and `enraged: true`
 * 2. Live `setReducedMotion(true)` mid-bind delay clamping lockstep:
 *    - Enraged `bind_fail_rage` (`delayMs: 420`, both intact and stageEffect-evicted/orphaned):
 *      clamps stageEffect, `'结契失败 · 激怒'` callout, `pendingBindClearTimers`, AND `rage_surge` unitMotion to <= 160ms,
 *      purges pending burst particles & future shakes, while leaving unrelated `ember_recoil` `rage_surge` untouched
 *    - Calm `bind_fail_rage` (`delayMs: 420`, both intact and orphaned):
 *      clamps stageEffect, `'结契未成 · 挣脱'` callout, and `pendingBindClearTimers` to <= 160ms without inflating shorter (<160ms) delays
 * 3. Deterministic `sim` -> `liveAdapter` -> `hud.ts` ambush (`turn: 0` `开场遭追袭`) integration test:
 *    - Covers `[H]` `全部` vs `关键` filter behavior on `data-turn="0"` opener events (`@mon-core [R124-Play-6]` companion)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { PALETTE } from '../src/render/palette';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  createRun,
  step,
  type Direction,
  type DungeonFloor,
  type EncounterNode,
  type Point,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  projectRunStateToViewModel,
  projectSimBattleEvents,
} from '../src/ui/liveAdapter';
import type { BattleEventView } from '../src/ui/viewModel';

// =============================================================================
// Typed VFX Internals & Canvas Recorder (strictly typed, finite checks)
// =============================================================================

interface InternalStageEffect {
  kind: string;
  ageMs: number;
  durationMs: number;
  x: number;
  y: number;
  color: string;
  secondaryColor: string;
  targetId: string | null;
  isHeavy: boolean;
  suppressCoreFlare?: boolean;
}

interface InternalParticleSlot {
  active: boolean;
  kind: string;
  ageMs: number;
  durationMs: number;
  color: string;
  accentColor: string;
}

interface InternalCallout {
  text: string;
  baseText: string;
  ageMs: number;
  color: string;
  fontSize: number;
  priority: number;
  targetId: string | null;
}

interface InternalPendingBindClear {
  delayRemainingMs: number;
  targetId: string | null;
}

interface InternalUnitMotion {
  unitId: string;
  kind: string;
  ageMs: number;
  delayMs: number;
  durationMs: number;
  distance: number;
}

interface InternalCameraShake {
  ageMs: number;
  durationMs: number;
  amplitude: number;
}

interface DirectorInternals {
  stageEffects: InternalStageEffect[];
  particles: InternalParticleSlot[];
  activeParticleCount: number;
  callouts: InternalCallout[];
  pendingBindClearTimers: InternalPendingBindClear[];
  unitMotions: InternalUnitMotion[];
  shakes: InternalCameraShake[];
}

function getInternals(director: BattleVfxDirector): DirectorInternals {
  return director as unknown as DirectorInternals;
}

function makeEvent(
  overrides: Partial<BattleEventView> & {
    readonly id: string;
    readonly kind: BattleEventView['kind'];
  },
): BattleEventView {
  return {
    sourceId: 'ally_1',
    targetId: 'foe_1',
    value: 45,
    effectiveness: null,
    label: '',
    ...overrides,
  };
}

interface RecordedText {
  readonly text: string;
  readonly fillStyle: string;
  readonly font: string;
}

interface RecordedArc {
  readonly r: number;
  readonly strokeStyle: string;
}

interface CanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly arcs: RecordedArc[];
  readonly closePathCount: () => number;
  readonly fillCount: () => number;
  readonly texts: RecordedText[];
  readonly nonFiniteCalls: string[];
}

function createCanvasRecorder(): CanvasRecorder {
  const arcs: RecordedArc[] = [];
  const texts: RecordedText[] = [];
  const nonFiniteCalls: string[] = [];
  let closePaths = 0;
  let fills = 0;

  let fillStyle: string = PALETTE.textPrimary;
  let strokeStyle: string = PALETTE.textPrimary;
  let font = '700 18px sans-serif';
  let globalAlpha = 1;
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let miterLimit = 10;
  let textAlign: CanvasTextAlign = 'center';
  let textBaseline: CanvasTextBaseline = 'middle';
  let shadowBlur = 0;

  const stack: Array<{
    fillStyle: string;
    strokeStyle: string;
    font: string;
    globalAlpha: number;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    miterLimit: number;
    textAlign: CanvasTextAlign;
    textBaseline: CanvasTextBaseline;
    shadowBlur: number;
  }> = [];

  const checkNums = (op: string, nums: readonly number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) {
        nonFiniteCalls.push(`${op}(${String(n)})`);
      }
    }
  };

  const ctxObj = {
    get fillStyle(): string {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle(): string {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get font(): string {
      return font;
    },
    set font(v: string) {
      font = String(v);
    },
    get globalAlpha(): number {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkNums('globalAlpha', [v]);
      globalAlpha = v;
    },
    get lineWidth(): number {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkNums('lineWidth', [v]);
      lineWidth = v;
    },
    get lineCap(): CanvasLineCap {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin(): CanvasLineJoin {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    get miterLimit(): number {
      return miterLimit;
    },
    set miterLimit(v: number) {
      miterLimit = v;
    },
    get textAlign(): CanvasTextAlign {
      return textAlign;
    },
    set textAlign(v: CanvasTextAlign) {
      textAlign = v;
    },
    get textBaseline(): CanvasTextBaseline {
      return textBaseline;
    },
    set textBaseline(v: CanvasTextBaseline) {
      textBaseline = v;
    },
    get shadowBlur(): number {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
    },
    save(): void {
      stack.push({
        fillStyle,
        strokeStyle,
        font,
        globalAlpha,
        lineWidth,
        lineCap,
        lineJoin,
        miterLimit,
        textAlign,
        textBaseline,
        shadowBlur,
      });
    },
    restore(): void {
      const prev = stack.pop();
      if (prev !== undefined) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        font = prev.font;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
        lineJoin = prev.lineJoin;
        miterLimit = prev.miterLimit;
        textAlign = prev.textAlign;
        textBaseline = prev.textBaseline;
        shadowBlur = prev.shadowBlur;
      }
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number): void {
      checkNums('setTransform', [a, b, c, d, e, f]);
    },
    getTransform(): DOMMatrix2DInit {
      return { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
    },
    translate(x: number, y: number): void {
      checkNums('translate', [x, y]);
    },
    rotate(a: number): void {
      checkNums('rotate', [a]);
    },
    scale(x: number, y: number): void {
      checkNums('scale', [x, y]);
    },
    beginPath(): void {},
    closePath(): void {
      closePaths += 1;
    },
    moveTo(x: number, y: number): void {
      checkNums('moveTo', [x, y]);
    },
    lineTo(x: number, y: number): void {
      checkNums('lineTo', [x, y]);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void {
      checkNums('quadraticCurveTo', [cpx, cpy, x, y]);
    },
    bezierCurveTo(
      cp1x: number,
      cp1y: number,
      cp2x: number,
      cp2y: number,
      x: number,
      y: number,
    ): void {
      checkNums('bezierCurveTo', [cp1x, cp1y, cp2x, cp2y, x, y]);
    },
    arc(x: number, y: number, r: number, s: number, e: number): void {
      checkNums('arc', [x, y, r, s, e]);
      arcs.push({ r, strokeStyle });
    },
    ellipse(
      x: number,
      y: number,
      rx: number,
      ry: number,
      rot: number,
      s: number,
      e: number,
    ): void {
      checkNums('ellipse', [x, y, rx, ry, rot, s, e]);
    },
    rect(x: number, y: number, w: number, h: number): void {
      checkNums('rect', [x, y, w, h]);
    },
    fill(): void {
      fills += 1;
    },
    stroke(): void {},
    fillRect(x: number, y: number, w: number, h: number): void {
      checkNums('fillRect', [x, y, w, h]);
    },
    strokeRect(x: number, y: number, w: number, h: number): void {
      checkNums('strokeRect', [x, y, w, h]);
    },
    clearRect(x: number, y: number, w: number, h: number): void {
      checkNums('clearRect', [x, y, w, h]);
    },
    setLineDash(): void {},
    fillText(text: string, x: number, y: number): void {
      checkNums('fillText', [x, y]);
      texts.push({ text: String(text), fillStyle, font });
    },
    strokeText(text: string, x: number, y: number): void {
      checkNums('strokeText', [x, y]);
      void text;
    },
    measureText(text: string): { readonly width: number } {
      return { width: String(text).length * 9 };
    },
    createLinearGradient(): { addColorStop: (offset: number, color: string) => void } {
      return { addColorStop: () => {} };
    },
    createRadialGradient(): { addColorStop: (offset: number, color: string) => void } {
      return { addColorStop: () => {} };
    },
  };

  return {
    ctx: ctxObj as unknown as CanvasRenderingContext2D,
    arcs,
    closePathCount: () => closePaths,
    fillCount: () => fills,
    texts,
    nonFiniteCalls,
  };
}

function assertCleanCopy(text: string, label: string): void {
  expect(text.length, `${label}: expected non-empty text`).toBeGreaterThan(0);
  expect(text, `${label}: must not contain NaN`).not.toContain('NaN');
  expect(text, `${label}: must not contain banned star glyph`).not.toContain('\u2605');
  expect(findForbiddenTerm(text), `${label}: forbidden term in "${text}"`).toBeNull();
}

// =============================================================================
// Minimal Headless Fake DOM Harness (strict textContent-only)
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

function hasToken(className: string, token: string): boolean {
  return className.split(/\s+/).filter(Boolean).includes(token);
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly listeners: ListenerEntry[] = [];
  public readonly style: Record<string, string> = {};
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _text = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this._className = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    this._hidden = Boolean(v);
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this._disabled = Boolean(v);
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    this._title = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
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
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public contains(other: FakeNode | null): boolean {
    let cur: FakeNode | null = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public click(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public focus(): void {}

  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? createCanvasRecorder().ctx : null;
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const child of this.children) {
      child.findAll(pred, out);
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => hasToken(el.className, token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.type = 'submit';
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom() {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    querySelectorAll(): FakeElement[] {
      return [];
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      winListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  return {
    body,
    host,
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

// =============================================================================
// Deterministic Sim Ambush Setup Helper (open 3-tile floor chain A -> B <- C)
// =============================================================================

const CARDINAL_DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] =
  [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'right', dx: 1, dy: 0 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
  ];

function collectBlockedStaticIndices(floor: DungeonFloor): Set<number> {
  const blocked = new Set<number>();
  const add = (p: Point | undefined): void => {
    if (p !== undefined) {
      blocked.add(p.y * floor.width + p.x);
    }
  };
  add(floor.stairsPos);
  for (const s of floor.shrines) add(s.pos);
  for (const s of floor.sanctuaries ?? []) add(s.pos);
  for (const v of floor.vaults ?? []) add(v.pos);
  for (const a of floor.altars ?? []) add(a.pos);
  for (const t of floor.eliteTrials ?? []) add(t.pos);
  for (const tr of floor.traps ?? []) add(tr.pos);
  for (const sr of floor.secretRooms ?? []) {
    add(sr.pos);
    add(sr.crackedWallPos);
    for (const ct of sr.chamberTiles) add(ct);
  }
  return blocked;
}

function findOpenAmbushCorridor(floor: DungeonFloor): {
  readonly startPos: Point;
  readonly moveDir: Direction;
  readonly stepPos: Point;
  readonly chaserPos: Point;
} {
  const blocked = collectBlockedStaticIndices(floor);
  const isCleanFloor = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= floor.width || y >= floor.height) return false;
    const idx = y * floor.width + x;
    return floor.tiles[idx] === 'floor' && !blocked.has(idx);
  };

  for (let y = 1; y < floor.height - 1; y += 1) {
    for (let x = 1; x < floor.width - 1; x += 1) {
      if (!isCleanFloor(x, y)) continue;
      for (const d1 of CARDINAL_DIRS) {
        const bx = x + d1.dx;
        const by = y + d1.dy;
        if (!isCleanFloor(bx, by)) continue;
        for (const d2 of CARDINAL_DIRS) {
          const cx = bx + d2.dx;
          const cy = by + d2.dy;
          if ((cx === x && cy === y) || !isCleanFloor(cx, cy)) continue;
          return {
            startPos: { x, y },
            moveDir: d1.dir,
            stepPos: { x: bx, y: by },
            chaserPos: { x: cx, y: cy },
          };
        }
      }
    }
  }
  throw new Error('Could not find a 3-tile clean floor corridor for deterministic ambush test');
}

function triggerDeterministicSimAmbush(opts: {
  readonly seed: number;
  readonly starterSpeciesId: string;
  readonly chaserSpeciesId: string;
}): RunState {
  const base = createRun(opts.seed, {
    starterParty: [{ speciesId: opts.starterSpeciesId }],
    content: CONTENT_PACK,
  });
  const { startPos, moveDir, stepPos, chaserPos } = findOpenAmbushCorridor(base.dungeon);
  const width = base.dungeon.width;
  const nextVisible = [...base.dungeon.visible];
  const nextExplored = [...base.dungeon.explored];
  for (const p of [startPos, stepPos, chaserPos]) {
    const idx = p.y * width + p.x;
    nextVisible[idx] = true;
    nextExplored[idx] = true;
  }

  const chaser: EncounterNode = {
    id: `enc_r124_ambush_${opts.chaserSpeciesId}`,
    speciesId: opts.chaserSpeciesId,
    pos: chaserPos,
    tier: 'common',
    aiState: 'chasing',
    aggroRadius: 5,
    resolved: false,
  };
  const existingResolved = base.dungeon.encounters.map((e) => ({ ...e, resolved: true }));
  const preAmbush: RunState = {
    ...base,
    dungeon: {
      ...base.dungeon,
      playerPos: startPos,
      visible: nextVisible,
      explored: nextExplored,
      encounters: [chaser, ...existingResolved],
    },
  };

  const ambushed = step(preAmbush, { type: 'move', dir: moveDir }, CONTENT_PACK);
  expect(ambushed.phase).toBe('battle');
  expect(ambushed.battle).not.toBeNull();
  const trig = ambushed.lastEvents.find((ev) => ev.type === 'encounter_triggered');
  expect(trig?.type).toBe('encounter_triggered');
  if (trig?.type === 'encounter_triggered') {
    expect(trig.initiatedBy).toBe('enemy');
  }
  return ambushed;
}

// =============================================================================
// 1. Calm Pact Breakout vs Enraged Pact Failure VFX Parity
// =============================================================================

describe('R124 Problem 1 — Calm Pact Breakout VFX Parity (结契失败 · 挣脱封印)', () => {
  it('renders muted slate/amber seal-shatter VFX with zero rage_surge, zero coral shards, zero rage fangs, and calm callout for 结契失败 · 挣脱封印', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({ id: 'calm_attempt', kind: 'bind_attempt', targetId: 'foe_1', value: 48 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 48 },
    );
    dir.trigger(
      makeEvent({
        id: 'calm_breakout',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 48,
        label: '结契失败 · 挣脱封印',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );

    // 1. Callout MUST be '结契未成 · 挣脱' in PALETTE.textSecondary (size 17, priority 3), NEVER '结契失败 · 激怒'
    const calmCallout = internals.callouts.find((c) => c.text === '结契未成 · 挣脱');
    expect(calmCallout, 'calm breakout callout 结契未成 · 挣脱 must spawn').toBeDefined();
    expect(calmCallout?.color).toBe(PALETTE.textSecondary);
    expect(calmCallout?.fontSize).toBe(17);
    expect(calmCallout?.priority).toBe(3);
    assertCleanCopy(calmCallout!.text, 'calm breakout callout');
    expect(
      internals.callouts.some((c) => c.text.includes('激怒')),
      'calm breakout must NEVER spawn 激怒 callout',
    ).toBe(false);

    // 2. StageEffect uses muted palette and isHeavy === false
    const stageFx = internals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage');
    expect(stageFx).toBeDefined();
    expect(stageFx?.color).toBe(PALETTE.textSecondary);
    expect(stageFx?.secondaryColor).toBe(PALETTE.amberMuted);
    expect(stageFx?.isHeavy).toBe(false);

    // 3. ZERO rage_surge unit motion (and prior bind_tremor cleared)
    expect(
      internals.unitMotions.filter((m) => m.kind === 'rage_surge'),
      'calm breakout must push ZERO rage_surge unit motions',
    ).toHaveLength(0);
    expect(
      internals.unitMotions.filter((m) => m.kind === 'bind_tremor'),
      'calm breakout must clear prior bind_tremor',
    ).toHaveLength(0);

    // 4. Milder seal-shatter shake (1.5px / 80ms)
    expect(internals.shakes.length).toBe(1);
    expect(internals.shakes[0]?.amplitude).toBe(1.5);
    expect(internals.shakes[0]?.durationMs).toBe(80);

    // 5. 4 muted slate/amber shards (PALETTE.textSecondary / PALETTE.amberPrimary), zero dangerCoral
    const activeShards = internals.particles.filter((p) => p.active && p.kind === 'shard');
    expect(activeShards).toHaveLength(4);
    expect(activeShards.map((p) => p.color)).toEqual([
      PALETTE.textSecondary,
      PALETTE.amberPrimary,
      PALETTE.textSecondary,
      PALETTE.amberPrimary,
    ]);
    expect(activeShards.some((p) => p.color === PALETTE.dangerCoral)).toBe(false);

    // 6. drawBindFailRage draws 3 fractured seal arcs and ZERO rising rage fangs (closePath === 0)
    // Clear particles so the world-layer draw isolates drawBindFailRage geometry cleanly
    for (const p of internals.particles) {
      p.active = false;
    }
    internals.activeParticleCount = 0;
    dir.update(0.08);
    const rec = createCanvasRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rec.nonFiniteCalls).toEqual([]);
    expect(rec.arcs.length, 'calm breakout must still draw 3 fractured seal arcs').toBe(3);
    expect(
      rec.closePathCount(),
      'calm breakout drawBindFailRage must render 0 rising rage fang polygons (closePath === 0)',
    ).toBe(0);
    expect(
      rec.fillCount(),
      'calm breakout drawBindFailRage must not fill rage fangs',
    ).toBe(0);
  });

  it('preserves 100% existing enraged bind_fail_rage VFX (coral callout, rage_surge, 8 shards, 4px/140ms shake, 3 rising fangs)', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({
        id: 'enrage_fail',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 30,
        label: '结契失败 · 激怒（1层：攻+25%/防+15%）',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 },
    );

    const callout = internals.callouts.find((c) => c.text === '结契失败 · 激怒');
    expect(callout).toBeDefined();
    expect(callout?.color).toBe(PALETTE.dangerCoral);
    expect(callout?.fontSize).toBe(18);
    expect(callout?.priority).toBe(3);

    const stageFx = internals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage');
    expect(stageFx?.color).toBe(PALETTE.dangerCoral);
    expect(stageFx?.secondaryColor).toBe(PALETTE.amberBright);
    expect(stageFx?.isHeavy).toBe(true);

    const surge = internals.unitMotions.find((m) => m.kind === 'rage_surge' && m.unitId === 'foe_1');
    expect(surge).toBeDefined();
    expect(surge?.durationMs).toBe(260);
    expect(surge?.distance).toBe(2.5);

    expect(internals.shakes[0]?.amplitude).toBe(4);
    expect(internals.shakes[0]?.durationMs).toBe(140);

    const activeShards = internals.particles.filter((p) => p.active && p.kind === 'shard');
    expect(activeShards).toHaveLength(8);
    expect(activeShards.every((p, idx) => p.color === (idx % 2 === 0 ? PALETTE.dangerCoral : PALETTE.amberBright))).toBe(true);

    // Isolate drawBindFailRage geometry: 3 fractured arcs + 3 rising coral/amber rage fangs
    for (const p of internals.particles) {
      p.active = false;
    }
    internals.activeParticleCount = 0;
    dir.update(0.08);
    const rec = createCanvasRecorder();
    dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(rec.nonFiniteCalls).toEqual([]);
    expect(rec.arcs.length).toBe(3);
    expect(rec.closePathCount(), 'enraged bind_fail_rage must render 3 rising rage fangs').toBe(3);
    expect(rec.fillCount()).toBe(3);
  });

  it('end-to-end projectSimBattleEvents (pact_resolved enraged: false vs true) -> BattleVfxDirector matches calm breakout vs coral enrage', () => {
    const calmSimEvents: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        targetUid: 'foe_1',
        speciesId: 'corrode_moss',
        chanceBp: 4800,
      },
      {
        type: 'pact_resolved',
        speciesId: 'corrode_moss',
        succeeded: false,
        chanceBp: 4800,
        enraged: false,
      },
    ];
    const calmProjected = projectSimBattleEvents(calmSimEvents, 41, [], 2, 0);
    expect(calmProjected).toHaveLength(2);
    expect(calmProjected[1]?.kind).toBe('bind_fail_rage');
    expect(calmProjected[1]?.label).toBe('结契失败 · 挣脱封印');

    const calmDir = new BattleVfxDirector({ maxParticles: 80 });
    const calmInt = getInternals(calmDir);
    for (const ev of calmProjected) {
      calmDir.trigger(ev, { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 });
    }
    expect(calmInt.callouts.map((c) => c.text)).toContain('结契未成 · 挣脱');
    expect(calmInt.callouts.some((c) => c.text.includes('激怒'))).toBe(false);
    expect(calmInt.unitMotions.some((m) => m.kind === 'rage_surge')).toBe(false);
    expect(calmInt.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.isHeavy).toBe(false);
    expect(calmInt.particles.filter((p) => p.active && p.kind === 'shard')).toHaveLength(4);

    // Clear particles to verify canvas fang count = 0
    for (const p of calmInt.particles) p.active = false;
    calmInt.activeParticleCount = 0;
    calmDir.update(0.08);
    const calmRec = createCanvasRecorder();
    calmDir.draw(calmRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(calmRec.arcs.length).toBe(3);
    expect(calmRec.closePathCount()).toBe(0);

    // Enraged parity: pact_resolved { succeeded: false, enraged: true } -> coral + rage_surge + 3 fangs
    const enragedSimEvents: readonly SimEvent[] = [
      {
        type: 'pact_attempted',
        targetUid: 'foe_1',
        speciesId: 'corrode_moss',
        chanceBp: 3500,
      },
      {
        type: 'pact_resolved',
        speciesId: 'corrode_moss',
        succeeded: false,
        chanceBp: 3500,
        enraged: true,
      },
    ];
    const enragedProjected = projectSimBattleEvents(enragedSimEvents, 42, [], 2, 1);
    expect(enragedProjected[1]?.kind).toBe('bind_fail_rage');
    expect(enragedProjected[1]?.label).toContain('结契失败 · 激怒');

    const enragedDir = new BattleVfxDirector({ maxParticles: 80 });
    const enragedInt = getInternals(enragedDir);
    for (const ev of enragedProjected) {
      enragedDir.trigger(ev, { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 0 });
    }
    expect(enragedInt.callouts.map((c) => c.text)).toContain('结契失败 · 激怒');
    expect(
      enragedInt.unitMotions.some((m) => m.kind === 'rage_surge' && m.unitId === 'foe_1'),
      'enraged pact_resolved resolves targetId from prior bind_attempt and pushes rage_surge',
    ).toBe(true);
    expect(enragedInt.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.isHeavy).toBe(true);
    expect(enragedInt.particles.filter((p) => p.active && p.kind === 'shard')).toHaveLength(8);

    for (const p of enragedInt.particles) p.active = false;
    enragedInt.activeParticleCount = 0;
    enragedDir.update(0.08);
    const enragedRec = createCanvasRecorder();
    enragedDir.draw(enragedRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    expect(enragedRec.arcs.length).toBe(3);
    expect(enragedRec.closePathCount()).toBe(3);
  });
});

// =============================================================================
// 2. Live setReducedMotion(true) Mid-Bind Delay Clamping Lockstep
// =============================================================================

describe('R124 Problem 2 — Live setReducedMotion(true) Bind Fail & Calm Breakout Lockstep', () => {
  it('clamps enraged bind_fail_rage (delayMs: 420) stageEffect, callout, pendingBindClearTimers, and rage_surge in lockstep (including when stageEffect is evicted) while leaving ember_recoil untouched', () => {
    // Part A: Intact stageEffect + unrelated ember_recoil on ally_1
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({ id: 'rm_enrage_att', kind: 'bind_attempt', targetId: 'foe_1', value: 35 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 35 },
    );
    dir.trigger(
      makeEvent({
        id: 'rm_enrage_fail',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 35,
        label: '结契失败 · 激怒',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 420 },
    );
    dir.trigger(
      makeEvent({
        id: 'rm_unrelated_ember',
        kind: 'ember_recoil',
        targetId: 'ally_1',
        value: 10,
        label: '烬噬 -10',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.allyFront, delayMs: 420 },
    );

    expect(dir.getActiveParticleCount()).toBeGreaterThan(0);
    dir.setReducedMotion(true);

    expect(internals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.ageMs).toBe(-160);
    expect(internals.callouts.find((c) => c.text === '结契失败 · 激怒')?.ageMs).toBe(-160);
    expect(internals.pendingBindClearTimers[0]?.delayRemainingMs).toBe(160);

    const enragedSurge = internals.unitMotions.find(
      (m) => m.kind === 'rage_surge' && m.unitId === 'foe_1',
    );
    expect(enragedSurge).toBeDefined();
    expect(enragedSurge!.delayMs - enragedSurge!.ageMs).toBeLessThanOrEqual(160);
    expect(enragedSurge!.delayMs - enragedSurge!.ageMs).toBe(160);

    // Pending burst particles & future shakes are cleanly purged under reducedMotion
    expect(dir.getActiveParticleCount()).toBe(0);
    expect(internals.shakes).toHaveLength(0);

    // Unrelated ember_recoil rage_surge is NOT spuriously clamped
    const emberSurge = internals.unitMotions.find(
      (m) => m.kind === 'rage_surge' && m.unitId === 'ally_1',
    );
    expect(emberSurge).toBeDefined();
    expect(emberSurge!.delayMs - emberSurge!.ageMs).toBe(420);

    // Part B: Orphaned enraged bind_fail_rage (stageEffect evicted under cap before setReducedMotion(true))
    // L4068-4078 MUST still clamp bind_fail_rage's rage_surge in lockstep with callout & pendingBindClearTimers!
    const orphanDir = new BattleVfxDirector({ maxParticles: 80 });
    const orphanInt = getInternals(orphanDir);

    orphanDir.trigger(
      makeEvent({ id: 'rm_orphan_att', kind: 'bind_attempt', targetId: 'foe_1', value: 30 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 30 },
    );
    orphanDir.trigger(
      makeEvent({
        id: 'rm_orphan_fail',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 30,
        label: '结契失败 · 激怒',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 420 },
    );
    orphanInt.stageEffects.length = 0; // simulate stageEffect cap eviction
    orphanDir.setReducedMotion(true);

    expect(orphanInt.callouts.find((c) => c.text === '结契失败 · 激怒')?.ageMs).toBe(-160);
    expect(orphanInt.pendingBindClearTimers[0]?.delayRemainingMs).toBe(160);
    const orphanSurge = orphanInt.unitMotions.find(
      (m) => m.kind === 'rage_surge' && m.unitId === 'foe_1',
    );
    expect(orphanSurge).toBeDefined();
    expect(
      orphanSurge!.delayMs - orphanSurge!.ageMs,
      'orphaned enraged rage_surge must still clamp to <= 160ms in lockstep with callout & clear timer',
    ).toBe(160);
  });

  it('clamps queued calm breakout bind_fail_rage (delayMs: 420) stageEffect, 结契未成 · 挣脱 callout, and pendingBindClearTimers to <= 160ms without inflating shorter delays', () => {
    const dir = new BattleVfxDirector({ maxParticles: 80 });
    const internals = getInternals(dir);

    dir.trigger(
      makeEvent({ id: 'rm_calm_att', kind: 'bind_attempt', targetId: 'foe_1', value: 48 }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, bindChancePct: 48 },
    );
    dir.trigger(
      makeEvent({
        id: 'rm_calm_fail',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 48,
        label: '结契失败 · 挣脱封印',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 420 },
    );

    dir.setReducedMotion(true);

    expect(internals.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.ageMs).toBe(-160);
    expect(
      internals.callouts.find((c) => c.text === '结契未成 · 挣脱')?.ageMs,
      'calm breakout callout 结契未成 · 挣脱 must clamp to -160ms under setReducedMotion(true)',
    ).toBe(-160);
    expect(internals.pendingBindClearTimers[0]?.delayRemainingMs).toBe(160);
    expect(internals.unitMotions.filter((m) => m.kind === 'rage_surge')).toHaveLength(0);
    expect(dir.getActiveParticleCount()).toBe(0);

    // Orphaned calm breakout callout (after stageEffect eviction) still clamps to -160ms
    const orphanCalm = new BattleVfxDirector({ maxParticles: 80 });
    const orphanCalmInt = getInternals(orphanCalm);
    orphanCalm.trigger(
      makeEvent({
        id: 'rm_calm_orphan',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 48,
        label: '结契失败 · 挣脱封印',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 420 },
    );
    orphanCalmInt.stageEffects.length = 0;
    orphanCalm.setReducedMotion(true);
    expect(orphanCalmInt.callouts.find((c) => c.text === '结契未成 · 挣脱')?.ageMs).toBe(-160);

    // Shorter delay (80ms < 160ms) is NEVER inflated to 160ms
    const shortCalm = new BattleVfxDirector({ maxParticles: 80 });
    const shortCalmInt = getInternals(shortCalm);
    shortCalm.trigger(
      makeEvent({
        id: 'rm_calm_short',
        kind: 'bind_fail_rage',
        targetId: 'foe_1',
        value: 48,
        label: '结契失败 · 挣脱封印',
      }),
      { targetPos: BATTLE_STAGE_SLOTS.foeFront, delayMs: 80 },
    );
    shortCalm.setReducedMotion(true);
    expect(shortCalmInt.stageEffects.find((fx) => fx.kind === 'bind_fail_rage')?.ageMs).toBe(-80);
    expect(shortCalmInt.callouts.find((c) => c.text === '结契未成 · 挣脱')?.ageMs).toBe(-80);
  });
});

// =============================================================================
// 3. Deterministic Sim -> liveAdapter -> hud.ts Ambush (turn: 0 开场遭追袭)
//    [H] 全部 vs 关键 Filter Integration (@mon-core [R124-Play-6] companion)
// =============================================================================

describe('R124 Ambush Integration — Sim -> liveAdapter -> hud.ts [H] 全部 vs 关键 on data-turn="0" (开场遭追袭)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('filters mixed key + non-key real sim ambush opener events on data-turn="0" cleanly between 全部 and 关键 in [H] drawer', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // Real sim ambush: chasing ember_forge catches ember_forge starter ->
      // on_enter ember_quench strips 10 shield (breaking 6-shield -> shield_broken [KEY]) + applies vulnerable [NON-KEY]
      const ambushed = triggerDeterministicSimAmbush({
        seed: 20261213,
        starterSpeciesId: 'ember_forge',
        chaserSpeciesId: 'ember_forge',
      });

      const vmAmbush = projectRunStateToViewModel(ambushed, { content: CONTENT_PACK });
      expect(vmAmbush.phase).toBe('battle');
      expect(vmAmbush.battle).not.toBeNull();
      const openerEvents = vmAmbush.battle!.recentEvents;
      expect(openerEvents.length).toBeGreaterThanOrEqual(2);
      for (const ev of openerEvents) {
        expect(ev.turn, `real ambush opener event "${ev.label}" must be tagged turn=0`).toBe(0);
      }
      expect(openerEvents.some((e) => e.kind === 'shield_break')).toBe(true);
      expect(openerEvents.some((e) => e.kind === 'weakness_add')).toBe(true);
      hud.update(vmAmbush);

      // Step Turn 1 with real sim use_skill so [H] drawer has both turn=1 and turn=0 groups
      const tankyAmbush: RunState = {
        ...ambushed,
        battle: {
          ...ambushed.battle!,
          enemies: ambushed.battle!.enemies.map((e) => ({
            ...e,
            hp: Math.max(e.hp, 260),
            maxHp: Math.max(e.maxHp, 260),
          })),
        },
      };
      const afterT1 = step(tankyAmbush, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterT1.phase).toBe('battle');
      expect(afterT1.battle!.turn).toBe(2);
      const vmT1 = projectRunStateToViewModel(afterT1, { content: CONTENT_PACK });
      hud.update(vmT1);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const filterBtns = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-filter'));
      const allBtn = filterBtns.find((b) => b.dataset.logFilter === 'all')!;
      const keyBtn = filterBtns.find((b) => b.dataset.logFilter === 'key')!;
      expect(allBtn).toBeDefined();
      expect(keyBtn).toBeDefined();
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      expect(keyBtn.getAttribute('aria-pressed')).toBe('false');

      // In 全部 mode: both turn=1 (第 1 回合) and turn=0 (开场遭追袭) exist; turn=0 contains both key & non-key entries
      const allGroups = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(allGroups.map((g) => g.dataset.turn)).toEqual(['1', '0']);
      const ambushGroupAll = allGroups.find((g) => g.dataset.turn === '0')!;
      expect(ambushGroupAll.findByClass('nc-battle-log-turn')?.textContent).toBe('开场遭追袭');
      const ambushItemsAll = ambushGroupAll.findAll((el) =>
        hasToken(el.className, 'nc-battle-log-item'),
      );
      expect(ambushItemsAll.length).toBeGreaterThanOrEqual(2);
      expect(ambushGroupAll.textContent).toContain('破盾');
      expect(ambushGroupAll.textContent).toContain('状态');
      assertCleanCopy(drawer.textContent, 'ambush drawer 全部 mode');

      // Switch to 关键 mode: data-turn="0" (开场遭追袭) persists with ONLY key opener event(s) (破盾), dropping non-key 状态
      keyBtn.click();
      expect(allBtn.getAttribute('aria-pressed')).toBe('false');
      expect(keyBtn.getAttribute('aria-pressed')).toBe('true');
      const countTextKey = drawer.findByClass('nc-battle-log-count')?.textContent ?? '';
      expect(countTextKey).toContain('关键 ');

      const keyGroups = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      const ambushGroupKey = keyGroups.find((g) => g.dataset.turn === '0');
      expect(
        ambushGroupKey,
        'data-turn="0" (开场遭追袭) must stay visible in 关键 mode when it holds key opener events',
      ).toBeDefined();
      expect(ambushGroupKey!.findByClass('nc-battle-log-turn')?.textContent).toBe('开场遭追袭');
      const ambushItemsKey = ambushGroupKey!.findAll((el) =>
        hasToken(el.className, 'nc-battle-log-item'),
      );
      expect(ambushItemsKey.length).toBeGreaterThanOrEqual(1);
      expect(ambushItemsKey.length).toBeLessThan(ambushItemsAll.length);
      expect(ambushGroupKey!.textContent).toContain('破盾');
      expect(ambushGroupKey!.textContent).not.toContain('状态');
      assertCleanCopy(drawer.textContent, 'ambush drawer 关键 mode');

      // Switch back to 全部 mode: full opener entries cleanly restored
      allBtn.click();
      expect(allBtn.getAttribute('aria-pressed')).toBe('true');
      const restoredAmbush = drawer
        .findAll((el) => hasToken(el.className, 'nc-battle-log-group'))
        .find((g) => g.dataset.turn === '0')!;
      expect(
        restoredAmbush.findAll((el) => hasToken(el.className, 'nc-battle-log-item')).length,
      ).toBe(ambushItemsAll.length);
    } finally {
      hud.destroy();
    }
  });

  it('hides data-turn="0" (开场遭追袭) with zero orphan group headers in 关键 mode when ambush opener has only non-key events, and restores on 全部', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // Real sim ambush: chasing corrode_silt (water) catches corrode_moss (wood, 0 shield) ->
      // on_enter corrode_ambush emits neutral water hit + corrode status (non-key opener events only)
      const ambushed = triggerDeterministicSimAmbush({
        seed: 20261214,
        starterSpeciesId: 'corrode_moss',
        chaserSpeciesId: 'corrode_silt',
      });

      const vmAmbush = projectRunStateToViewModel(ambushed, { content: CONTENT_PACK });
      const openerEvents = vmAmbush.battle!.recentEvents;
      expect(openerEvents.length).toBeGreaterThanOrEqual(2);
      for (const ev of openerEvents) {
        expect(ev.turn).toBe(0);
        // Confirm real sim opener is purely non-key (no crit, no advantage, no shield_break)
        expect(ev.kind).not.toBe('crit');
        expect(ev.kind).not.toBe('shield_break');
        expect(ev.effectiveness).not.toBe('advantage');
      }
      hud.update(vmAmbush);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const filterBtns = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-filter'));
      const allBtn = filterBtns.find((b) => b.dataset.logFilter === 'all')!;
      const keyBtn = filterBtns.find((b) => b.dataset.logFilter === 'key')!;

      // 全部 mode displays data-turn="0" (开场遭追袭) with all non-key opener entries
      const allGroups = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(allGroups.map((g) => g.dataset.turn)).toEqual(['0']);
      expect(allGroups[0]!.findByClass('nc-battle-log-turn')?.textContent).toBe('开场遭追袭');
      const nonKeyCount = allGroups[0]!.findAll((el) =>
        hasToken(el.className, 'nc-battle-log-item'),
      ).length;
      expect(nonKeyCount).toBeGreaterThanOrEqual(2);

      // 关键 mode hides data-turn="0" cleanly (0 empty orphan group headers) and shows filtered empty notice
      keyBtn.click();
      expect(drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'))).toHaveLength(0);
      expect(drawer.textContent).not.toContain('开场遭追袭');
      expect(drawer.findByClass('nc-battle-log-empty--filtered')).not.toBeNull();
      assertCleanCopy(drawer.textContent, 'non-key ambush drawer 关键 mode');

      // Switching back to 全部 restores data-turn="0" (开场遭追袭) identically
      allBtn.click();
      const restored = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(restored.map((g) => g.dataset.turn)).toEqual(['0']);
      expect(restored[0]!.findAll((el) => hasToken(el.className, 'nc-battle-log-item'))).toHaveLength(
        nonKeyCount,
      );
    } finally {
      hud.destroy();
    }
  });
});
