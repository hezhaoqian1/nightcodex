import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { getFloorMinimapPalette, resolveFloorNumber } from '../src/render/floorThemes';
import { createRun, step, type Direction, type EliteTrialKind, type EliteTrialNode, type Point, type RunState } from '../src/sim/index';
import {
  mountEliteTrialModal,
  type EliteTrialChoice,
  type EliteTrialModalView,
} from '../src/ui/eliteTrialModal';
import {
  encodeMinimapMarkerCode,
  hashMinimapCells,
  mountHud,
} from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  DungeonView,
  MinimapCellView,
  RelicOfferSynergyPreview,
  RoomMarker,
  ShrineOfferView,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas2D Spy Harness
// =============================================================================

interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly fillStyle: string;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillRects: RecordedRect[];
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly nonFiniteCount: () => number;
  reset(): void;
}

function createCanvasSpy(): CanvasSpy {
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let saveCalls = 0;
  let restoreCalls = 0;
  let nonFiniteHits = 0;
  const fillRects: RecordedRect[] = [];

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) nonFiniteHits += 1;
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
      checkFinite(lineWidth);
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    setLineDash() {},
    getLineDash: () => [],
    save() {
      saveCalls += 1;
    },
    restore() {
      restoreCalls += 1;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      fillRects.push({ x, y, w, h, fillStyle });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite(x, y, rx, ry);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    clip() {},
    fill() {},
    stroke() {},
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillRects,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    nonFiniteCount: () => nonFiniteHits,
    reset() {
      fillRects.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      nonFiniteHits = 0;
    },
  };
}

class FakeNode {
  public parentNode: FakeNode | null = null;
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
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public canvasSpy: CanvasSpy | null = null;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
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
    super();
    this.tagName = tagName.toUpperCase();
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

  public get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      child.parentNode.removeChild(child);
    }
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
    for (const c of [...this.children]) this.removeChild(c);
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      this.parentNode.removeChild(this);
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

  public focus(): void {
    if (activeDoc) activeDoc.activeElement = this;
  }

  public blur(): void {
    if (activeDoc && activeDoc.activeElement === this) activeDoc.activeElement = null;
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public matches(selector: string): boolean {
    const sel = selector.trim();
    if (sel === '[role="dialog"]') return this.getAttribute('role') === 'dialog';
    if (sel === '[hidden]') return this.hidden === true;
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode instanceof FakeElement ? cur.parentNode : null;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const parts = selector.split(',').map((s) => s.trim());
    const found: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const child of node.children) {
        if (parts.some((p) => child.matches(p))) found.push(child);
        walk(child);
      }
    };
    walk(this);
    return found;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || type !== '2d') return null;
    if (this.canvasSpy === null) this.canvasSpy = createCanvasSpy();
    return this.canvasSpy.ctx;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly doc: { activeElement: FakeElement | null; createElement: (tag: string) => FakeElement };
  readonly dispatchWindowKeyDown: (partial: Partial<KeyboardEvent>) => {
    readonly defaultPrevented: boolean;
    readonly propagationStopped: boolean;
    readonly immediatePropagationStopped: boolean;
  };
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener() {},
    removeEventListener() {},
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
    requestAnimationFrame(cb: () => void) {
      cb();
      return 1;
    },
    cancelAnimationFrame() {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    doc,
    dispatchWindowKeyDown(partial: Partial<KeyboardEvent>) {
      let prevented = Boolean(partial.defaultPrevented);
      let stopped = false;
      let immediateStopped = false;
      const ev = {
        key: partial.key ?? '',
        code: partial.code ?? '',
        shiftKey: Boolean(partial.shiftKey),
        ctrlKey: Boolean(partial.ctrlKey),
        metaKey: Boolean(partial.metaKey),
        altKey: Boolean(partial.altKey),
        repeat: Boolean(partial.repeat),
        isComposing: Boolean(partial.isComposing),
        target: partial.target ?? null,
        get defaultPrevented() {
          return prevented;
        },
        preventDefault() {
          prevented = true;
        },
        stopPropagation() {
          stopped = true;
        },
        stopImmediatePropagation() {
          immediateStopped = true;
        },
      };
      for (const entry of [...windowListeners]) {
        if (immediateStopped) break;
        if (entry.type === 'keydown') entry.listener(ev);
      }
      return {
        defaultPrevented: prevented,
        propagationStopped: stopped,
        immediatePropagationStopped: immediateStopped,
      };
    },
    restore() {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function buildMinimapDungeon(options?: {
  readonly floor?: number;
  readonly specialCell?: {
    readonly x: number;
    readonly y: number;
    readonly fog: MinimapCellView['fog'];
    readonly marker: string | undefined;
    readonly walkable?: boolean;
    readonly hasLantern?: boolean;
    readonly chasing?: boolean;
  };
}): DungeonView {
  const width = 12;
  const height = 12;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inRoom = x >= 2 && x <= 6 && y >= 2 && y <= 6;
      let fog: MinimapCellView['fog'] = inRoom ? 'visible' : 'hidden';
      let walkable = inRoom;
      let marker: RoomMarker = 'none';
      let hasLantern = false;
      let chasing = false;

      if (options?.specialCell && x === options.specialCell.x && y === options.specialCell.y) {
        fog = options.specialCell.fog;
        walkable = options.specialCell.walkable ?? true;
        marker = options.specialCell.marker as unknown as RoomMarker;
        hasLantern = options.specialCell.hasLantern ?? false;
        chasing = options.specialCell.chasing ?? false;
      }

      cells.push({ x, y, walkable, fog, marker, hasLantern, chasing });
    }
  }

  return {
    floor: options?.floor ?? 1,
    maxFloor: 5,
    floorTitle: '残灯外庭',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 1,
    exploredPct: 25,
    cells,
  };
}

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function stepOntoTile(state: RunState, target: Point): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(`${px},${py}`)) continue;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y) {
      return next;
    }
  }
  throw new Error(`Could not step onto (${target.x}, ${target.y})`);
}

function findSeedWithEliteTrial(kind: EliteTrialKind): {
  readonly state: RunState;
  readonly trial: EliteTrialNode;
} {
  for (let seed = 55_000; seed < 56_500; seed += 1) {
    const state = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      eliteTrialMode: true,
      battleRewardMode: true,
    });
    const trial = state.dungeon.eliteTrials?.find((t) => !t.resolved && t.kind === kind);
    if (trial !== undefined) {
      return { state, trial };
    }
  }
  throw new Error(`No seed found for elite trial kind=${kind}`);
}

// =============================================================================
// Deliverable 1: Minimap Hash Marker Bijection, Same-Tile Transitions & Floor Palette
// =============================================================================

describe('R55-B Deliverable 1: Minimap hash covers ALL 11+ markers without collision & floor palette wiring', () => {
  it('assigns exact non-zero integer codes to all 11 specified markers + extra RoomMarkers and 0 to undefined/none', () => {
    expect(encodeMinimapMarkerCode(undefined)).toBe(0);
    expect(encodeMinimapMarkerCode('')).toBe(0);
    expect(encodeMinimapMarkerCode('none')).toBe(0);

    const expectedCodes: ReadonlyArray<readonly [string, number]> = [
      ['player', 1],
      ['stairs', 2],
      ['shrine', 3],
      ['sanctuary', 4],
      ['boss', 5],
      ['encounter', 6],
      ['vault', 7],
      ['trap', 8],
      ['altar', 9],
      ['elite', 10],
      ['secret', 11],
      ['relic', 12],
      ['exit', 13],
      ['entrance', 14],
      ['start', 15],
      ['elite_trial', 16],
    ];

    const seenCodes = new Set<number>([0]);
    for (const [marker, expected] of expectedCodes) {
      const code = encodeMinimapMarkerCode(marker);
      expect(code, `marker '${marker}' code`).toBe(expected);
      expect(seenCodes.has(code), `duplicate code for marker '${marker}'`).toBe(false);
      seenCodes.add(code);
    }

    // Unknown fallback code is non-zero and distinct from every named marker
    const unknownCode = encodeMinimapMarkerCode('unknown_future_marker');
    expect(unknownCode).toBeGreaterThan(0);
    expect(seenCodes.has(unknownCode)).toBe(false);
  });

  it('produces pairwise-distinct hashes across all markers on the exact same tile and invalidates minimap redraw on every same-tile transition', () => {
    const allMarkers = [
      'none',
      'player',
      'stairs',
      'shrine',
      'sanctuary',
      'boss',
      'encounter',
      'vault',
      'trap',
      'altar',
      'elite',
      'secret',
      'relic',
      'exit',
      'entrance',
      'start',
      'elite_trial',
    ] as const;

    const hashByMarker = new Map<string, number>();
    for (const marker of allMarkers) {
      const dungeon = buildMinimapDungeon({
        floor: 2,
        specialCell: { x: 4, y: 4, fog: 'visible', marker },
      });
      hashByMarker.set(marker, hashMinimapCells(dungeon.cells));
    }

    // All 17 marker states on tile (4,4) must produce 17 unique hashes
    expect(new Set(hashByMarker.values()).size).toBe(allMarkers.length);

    // undefined marker matches 'none' (code 0) and differs from every special marker
    const undefinedHash = hashMinimapCells(
      buildMinimapDungeon({
        floor: 2,
        specialCell: { x: 4, y: 4, fog: 'visible', marker: undefined },
      }).cells,
    );
    expect(undefinedHash).toBe(hashByMarker.get('none'));

    // Bit-packing isolation: high-bit markers ('elite_trial'=16, 'secret'=11, 'player'=1) never collide with fog/lantern/chasing/walkable
    for (const marker of ['player', 'vault', 'trap', 'altar', 'elite', 'secret', 'elite_trial'] as const) {
      const baseHash = hashMinimapCells(
        buildMinimapDungeon({
          specialCell: { x: 4, y: 4, fog: 'visible', marker, walkable: true, hasLantern: false, chasing: false },
        }).cells,
      );
      expect(
        hashMinimapCells(
          buildMinimapDungeon({
            specialCell: { x: 4, y: 4, fog: 'explored', marker, walkable: true, hasLantern: false, chasing: false },
          }).cells,
        ),
        `${marker}: fog change`,
      ).not.toBe(baseHash);
      expect(
        hashMinimapCells(
          buildMinimapDungeon({
            specialCell: { x: 4, y: 4, fog: 'visible', marker, walkable: false, hasLantern: false, chasing: false },
          }).cells,
        ),
        `${marker}: walkable change`,
      ).not.toBe(baseHash);
      expect(
        hashMinimapCells(
          buildMinimapDungeon({
            specialCell: { x: 4, y: 4, fog: 'visible', marker, walkable: true, hasLantern: true, chasing: false },
          }).cells,
        ),
        `${marker}: hasLantern change`,
      ).not.toBe(baseHash);
      expect(
        hashMinimapCells(
          buildMinimapDungeon({
            specialCell: { x: 4, y: 4, fog: 'visible', marker, walkable: true, hasLantern: false, chasing: true },
          }).cells,
        ),
        `${marker}: chasing change`,
      ).not.toBe(baseHash);
    }

    // End-to-end HUD minimap repaint verification across same-tile special transitions (vault/trap/altar/elite/secret <-> none & pairwise)
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    const transitions: ReadonlyArray<readonly [string, string]> = [
      ['none', 'vault'],
      ['vault', 'none'],
      ['none', 'trap'],
      ['trap', 'altar'],
      ['altar', 'elite'],
      ['elite', 'secret'],
      ['secret', 'player'],
      ['player', 'stairs'],
      ['stairs', 'shrine'],
      ['shrine', 'sanctuary'],
      ['sanctuary', 'boss'],
      ['boss', 'encounter'],
      ['encounter', 'none'],
    ];

    hud.update(
      { ...baseVm, dungeon: buildMinimapDungeon({ floor: 2, specialCell: { x: 4, y: 4, fog: 'visible', marker: 'none' } }) },
      { isPreview: false },
    );
    const spy = minimapCanvas.canvasSpy!;
    expect(spy).not.toBeNull();

    for (const [fromMarker, toMarker] of transitions) {
      hud.update(
        { ...baseVm, dungeon: buildMinimapDungeon({ floor: 2, specialCell: { x: 4, y: 4, fog: 'visible', marker: fromMarker } }) },
        { isPreview: false },
      );
      spy.reset();
      hud.update(
        { ...baseVm, dungeon: buildMinimapDungeon({ floor: 2, specialCell: { x: 4, y: 4, fog: 'visible', marker: toMarker } }) },
        { isPreview: false },
      );
      expect(
        spy.fillRects.length,
        `HUD minimap must repaint on same-tile transition '${fromMarker}' -> '${toMarker}'`,
      ).toBeGreaterThan(0);
    }

    // Floor palette wiring: renderMinimap passes resolvedFloor into getFloorMinimapPalette across floors 1..5
    for (const floor of [1, 2, 3, 4, 5] as const) {
      spy.reset();
      hud.update(
        { ...baseVm, dungeon: buildMinimapDungeon({ floor }) },
        { isPreview: false },
      );
      const expectedBg = getFloorMinimapPalette(resolveFloorNumber(floor)).bg;
      expect(
        spy.fillRects[0]?.fillStyle,
        `floor ${floor} minimap background must match getFloorMinimapPalette(${floor}).bg`,
      ).toBe(expectedBg);
      expect(spy.saveCount()).toBe(spy.restoreCount());
      expect(spy.nonFiniteCount()).toBe(0);
    }

    hud.destroy();
  });

  it('keeps hashMinimapCells strictly zero-allocation (no Object.keys, arrays, or strings inside the loop)', () => {
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    const fnStart = hudSrc.indexOf('export function hashMinimapCells(');
    expect(fnStart).toBeGreaterThan(-1);
    const fnEnd = hudSrc.indexOf('\nfunction dungeonHasVault(', fnStart);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const fnBody = hudSrc.slice(fnStart, fnEnd);

    expect(fnBody).not.toContain('Object.keys');
    expect(fnBody).not.toContain('Object.entries');
    expect(fnBody).not.toContain('JSON.stringify');
    expect(fnBody).not.toContain('new Set');
    expect(fnBody).not.toContain('new Map');
    expect(fnBody).not.toContain('.join(');
  });
});

// =============================================================================
// Deliverable 2: Keyboard-Visible Inline Synergy Bonus in ShrineOfferModal
// =============================================================================

describe('R55-B Deliverable 2: Keyboard-visible inline synergy bonus in shrineOfferModal', () => {
  it('renders inline .nc-shrine-synergy-bonus ONLY for activating/upgrading chips while keeping chip text, hover title, compact neutral/duplicate chips & 5-slot card cadence intact', () => {
    activeDom = installFakeDom();
    const picked: number[] = [];
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: (i) => picked.push(i),
      onSkip: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    const activatePreview: RelicOfferSynergyPreview = {
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 1,
      nextCount: 2,
      currentTier: 0,
      nextTier: 1,
      willActivateTier: 1,
      threshold: 2,
      chipLabel: '灵契 1→2 · 激活共鸣',
      bonusSummary: '结契率 +7%',
    };
    const maxPreview: RelicOfferSynergyPreview = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      currentCount: 2,
      nextCount: 3,
      currentTier: 1,
      nextTier: 2,
      willActivateTier: 2,
      threshold: 3,
      chipLabel: '蚀渊 2→3 · 升格极鸣',
      bonusSummary: '全伤 +4% · 引爆伤 +15%',
    };
    const neutralApproaching: RelicOfferSynergyPreview = {
      tag: 'ember',
      tagLabel: '残薪',
      currentCount: 0,
      nextCount: 1,
      currentTier: 0,
      nextTier: 0,
      willActivateTier: null,
      threshold: 2,
      chipLabel: '残薪 0→1（差1共鸣）',
      bonusSummary: '全伤 +6% · 血耗 -15%',
    };
    const duplicateOwned: RelicOfferSynergyPreview = {
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 2,
      nextCount: 2,
      currentTier: 1,
      nextTier: 1,
      willActivateTier: null,
      threshold: 3,
      chipLabel: '灵契 2→2（已持同名）',
      bonusSummary: '结契率 +14%',
    };

    const offer: ShrineOfferView = {
      shrineId: 'shrine_r55_inline_bonus',
      source: 'shrine',
      options: [
        {
          id: 'rel_bond_activate',
          name: '赤丝缚铃',
          category: 'pact',
          upside: '结契率 +12%',
          downside: '直伤 -10%',
          charges: null,
          active: true,
          synergyPreviews: [activatePreview, neutralApproaching],
        },
        {
          id: 'rel_corrode_max',
          name: '蚀铜残炉',
          category: 'combat',
          upside: '腐蚀 +1 层',
          downside: '承伤 +8%',
          charges: null,
          active: true,
          synergyPreviews: [maxPreview],
        },
        {
          id: 'rel_dup_owned',
          name: '旧契灯芯',
          category: 'dungeon',
          upside: '视野 +1',
          downside: '敌意 +4',
          charges: null,
          active: true,
          synergyPreviews: [duplicateOwned],
        },
      ],
    };

    modal.update(offer);
    const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
    const cards = cardsRow.children;
    expect(cards).toHaveLength(3);

    // Card 0: activating chip keeps exact chip text AND adds inline keyboard-visible bonus cue; neutral chip stays compact
    const card0 = cards[0]!;
    expect(card0.children.map((c) => c.className.split(/\s+/)[0])).toEqual([
      'nc-shrine-card-head',
      'nc-shrine-name',
      'nc-shrine-synergy-row',
      'nc-shrine-effects',
      'nc-shrine-card-cta',
    ]);
    const card0Chips = card0.findAllByClass('nc-shrine-synergy-chip');
    expect(card0Chips).toHaveLength(2);
    expect(card0Chips[0]!.textContent).toBe('灵契 1→2 · 激活共鸣');
    expect(card0Chips[0]!.title).toBe('灵契 1→2 · 激活共鸣：结契率 +7%');
    expect(card0Chips[1]!.textContent).toBe('残薪 0→1（差1共鸣）');

    const card0Bonuses = card0.findAllByClass('nc-shrine-synergy-bonus');
    expect(card0Bonuses).toHaveLength(1);
    expect(card0Bonuses[0]!.classList.contains('nc-shrine-synergy-bonus--activate')).toBe(true);
    expect(card0Bonuses[0]!.dataset.synergyTag).toBe('bond');
    expect(card0Bonuses[0]!.dataset.activateTier).toBe('1');
    expect(card0Bonuses[0]!.textContent).toContain('结契率 +7%');
    expect(card0.textContent).toContain('结契率 +7%');
    expect(card0.textContent).not.toContain('血耗 -15%');

    // Card 1: max-tier upgrade chip renders --max inline bonus cue
    const card1 = cards[1]!;
    const card1Chips = card1.findAllByClass('nc-shrine-synergy-chip');
    expect(card1Chips).toHaveLength(1);
    expect(card1Chips[0]!.textContent).toBe('蚀渊 2→3 · 升格极鸣');
    const card1Bonuses = card1.findAllByClass('nc-shrine-synergy-bonus');
    expect(card1Bonuses).toHaveLength(1);
    expect(card1Bonuses[0]!.classList.contains('nc-shrine-synergy-bonus--max')).toBe(true);
    expect(card1Bonuses[0]!.dataset.activateTier).toBe('2');
    expect(card1Bonuses[0]!.textContent).toContain('全伤 +4% · 引爆伤 +15%');

    // Card 2: duplicateOwned (willActivateTier: null) stays compact with ZERO inline bonus span
    const card2 = cards[2]!;
    expect(card2.findAllByClass('nc-shrine-synergy-chip')).toHaveLength(1);
    expect(card2.findAllByClass('nc-shrine-synergy-bonus')).toHaveLength(0);

    // Blank/whitespace bonusSummary on activating preview omits empty inline bonus cleanly
    modal.update({
      ...offer,
      shrineId: 'shrine_r55_blank_bonus',
      options: [
        {
          ...offer.options[0]!,
          synergyPreviews: [{ ...activatePreview, bonusSummary: '   ' }],
        },
      ],
    });
    expect(activeDom.host.findAllByClass('nc-shrine-synergy-bonus')).toHaveLength(0);

    // Signature invalidation when ONLY bonusSummary changes
    modal.update(offer);
    const beforeCard0 = cardsRow.children[0]!;
    modal.update({
      ...offer,
      options: [
        {
          ...offer.options[0]!,
          synergyPreviews: [{ ...activatePreview, bonusSummary: '结契率 +9%' }, neutralApproaching],
        },
        offer.options[1]!,
        offer.options[2]!,
      ],
    });
    expect(cardsRow.children[0]).not.toBe(beforeCard0);
    expect(cardsRow.children[0]!.findByClass('nc-shrine-synergy-bonus')?.textContent).toContain(
      '结契率 +9%',
    );

    // Keyboard [1]/[2]/[3] still works seamlessly alongside inline bonus cues
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    expect(picked).toEqual([0, 1]);
    expect(stringifySpy).not.toHaveBeenCalled();

    modal.destroy();
  });
});

// =============================================================================
// Deliverable 3: EliteTrialModal Optional Localized Passthrough & Safe Fallback
// =============================================================================

describe('R55-B Deliverable 3: EliteTrialModal passes through sanitized title/subtitle/tag/rewardBadge with safe fallback', () => {
  it('honors localized liveAdapter EliteTrialOfferView fields (title, tag, rewardBadge, modifierHeadline, modifierDetail, rewardHeadline, rewardDetail) across all 3 kinds', () => {
    activeDom = installFakeDom();
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });

    const cases: ReadonlyArray<{
      readonly kind: EliteTrialKind;
      readonly expectedTitle: string;
      readonly expectedTag: string;
    }> = [
      { kind: 'iron_gauntlet', expectedTitle: '铁壁试炼', expectedTag: '重盾守阵' },
      { kind: 'ember_crucible', expectedTitle: '残薪试炼', expectedTag: '烈焰狂攻' },
      { kind: 'echo_duel', expectedTitle: '幽鸣试炼', expectedTag: '疾速先手' },
    ];

    for (const item of cases) {
      const { state, trial } = findSeedWithEliteTrial(item.kind);
      const entered = stepOntoTile(state, trial.pos);
      const vm = projectRunStateToViewModel(entered, { content: CONTENT_PACK });
      expect(vm.eliteTrialOffer).toBeDefined();
      const offer = vm.eliteTrialOffer!;

      modal.update(offer);

      const titleEl = activeDom.host.findByClass('nc-elite-trial-title')!;
      const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;
      const acceptBtn = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
      const acceptTag = acceptBtn.findByClass('nc-elite-trial-option-tag')!;

      expect(titleEl.textContent).toBe(`第 ${offer.floor} 层 · 精锐试炼坛（${item.expectedTitle}）`);
      expect(acceptTag.textContent).toBe(item.expectedTag);
      expect(metaEl.textContent).toContain(offer.rewardBadge);
      expect(metaEl.textContent).toContain(offer.modifierHeadline);
      expect(acceptBtn.textContent).toContain(offer.rewardHeadline);
      expect(acceptBtn.textContent).toContain(offer.rewardDetail);
      expect(acceptBtn.textContent).toContain(offer.modifierHeadline);
      expect(acceptBtn.textContent).toContain(offer.modifierDetail);
      expect(findForbiddenTerm(activeDom.host.findByClass('nc-elite-trial-card')!.textContent)).toBeNull();
    }

    modal.destroy();
  });

  it('sanitizes custom subtitle/title/tag/rewardBadge, invalidates signature on field changes, restores defaults when omitted/malformed, and preserves prototype-key & keyboard guards', () => {
    activeDom = installFakeDom();
    const opener = new FakeElement('button');
    activeDom.host.appendChild(opener);
    opener.focus();

    const choices: EliteTrialChoice[] = [];
    const modal = mountEliteTrialModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => choices.push(c),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    const baseTrial: EliteTrialModalView = {
      eliteTrialId: 'elite_r55_custom',
      floor: 3,
      kind: 'ember_crucible',
      rewardKind: 'rare_relic',
      title: '  残薪试炼\u001f  ',
      subtitle: '  炉火已燃，择机决战或暂避锋芒。  ',
      tag: '  烈焰狂攻\t ',
      rewardBadge: '  秘藏珍遗\u001e ',
      modifierHeadline: '双精锐阵 · 全敌攻势 +10%',
      rewardHeadline: '胜后启封稀珍战利（2选1）',
      floorHostility: 12,
    };

    modal.update(baseTrial);
    const titleEl = activeDom.host.findByClass('nc-elite-trial-title')!;
    const subtitleEl = activeDom.host.findByClass('nc-elite-trial-subtitle')!;
    const metaEl = activeDom.host.findByClass('nc-elite-trial-meta')!;
    const acceptBtn1 = activeDom.host.findByClass('nc-elite-trial-option--accept')!;

    expect(titleEl.textContent).toBe('第 3 层 · 精锐试炼坛（残薪试炼）');
    expect(subtitleEl.textContent).toBe('炉火已燃，择机决战或暂避锋芒。');
    expect(acceptBtn1.findByClass('nc-elite-trial-option-tag')!.textContent).toBe('烈焰狂攻');
    expect(metaEl.textContent).toContain('奖赏品阶：秘藏珍遗');
    expect(metaEl.textContent).toContain('试炼法则：双精锐阵 · 全敌攻势 +10%');

    // Mutating ONLY tag must invalidate flat signature and rebuild card
    modal.update({ ...baseTrial, tag: '炽焰破阵' });
    const acceptBtn2 = activeDom.host.findByClass('nc-elite-trial-option--accept')!;
    expect(acceptBtn2).not.toBe(acceptBtn1);
    expect(acceptBtn2.findByClass('nc-elite-trial-option-tag')!.textContent).toBe('炽焰破阵');

    // Mutating ONLY title, subtitle, or rewardBadge must each invalidate & update DOM
    modal.update({ ...baseTrial, title: '赤炉试炼' });
    expect(titleEl.textContent).toBe('第 3 层 · 精锐试炼坛（赤炉试炼）');

    modal.update({ ...baseTrial, subtitle: '自定义试炼副标题。' });
    expect(subtitleEl.textContent).toBe('自定义试炼副标题。');

    modal.update({ ...baseTrial, rewardBadge: '古坛重赏' });
    expect(metaEl.textContent).toContain('奖赏品阶：古坛重赏');

    // Malformed / whitespace / non-string overrides + prototype kind/rewardKind fall back cleanly via hasOwnProperty
    expect(() =>
      modal.update({
        eliteTrialId: 'elite_r55_malformed',
        floor: 2,
        kind: '__proto__' as unknown as EliteTrialModalView['kind'],
        rewardKind: 'valueOf' as unknown as EliteTrialModalView['rewardKind'],
        title: '  \u001f\n  ',
        subtitle: 404 as unknown as string,
        tag: null as unknown as string,
        rewardBadge: {} as unknown as string,
        modifierHeadline: '   ',
        rewardHeadline: undefined,
      }),
    ).not.toThrow();

    expect(titleEl.textContent).toBe('第 2 层 · 精锐试炼坛（铁壁试炼）');
    expect(subtitleEl.textContent).toBe(
      '古坛试炼阵石犹炽，迎战双精锐强敌即可赢取厚赏，或暂离试炼坛整备后再行启战。',
    );
    expect(
      activeDom.host.findByClass('nc-elite-trial-option--accept')!.findByClass('nc-elite-trial-option-tag')!
        .textContent,
    ).toBe('重盾压阵');
    expect(metaEl.textContent).toContain('奖赏品阶：稀珍遗物');
    expect(activeDom.host.findByClass('nc-elite-trial-card')!.textContent).not.toContain('undefined');

    // Keyboard [1]/[2]/[Esc] & focus restoration remain intact
    activeDom.dispatchWindowKeyDown({ code: 'Digit1', key: '1' });
    activeDom.dispatchWindowKeyDown({ code: 'Digit2', key: '2' });
    activeDom.dispatchWindowKeyDown({ code: 'Escape', key: 'Escape' });
    expect(choices).toEqual(['accept', 'leave', 'leave']);

    modal.update(null);
    expect(modal.isOpen()).toBe(false);
    expect(activeDom.doc.activeElement).toBe(opener);
    expect(stringifySpy).not.toHaveBeenCalled();

    modal.destroy();
  });
});

// =============================================================================
// Static Hygiene Guardrails Across All 4 R55-B Owned Files
// =============================================================================

describe('R55-B Guardrails: zero forbidden terms, zero Math.random, zero JSON.stringify, zero deep sim imports', () => {
  it('passes static hygiene across all 4 owned files', () => {
    const ownedFiles = [
      'src/ui/hud.ts',
      'src/ui/shrineOfferModal.ts',
      'src/ui/eliteTrialModal.ts',
      'tests/r55-minimap-hash-and-modal-polish.test.ts',
    ] as const;

    for (const rel of ownedFiles) {
      const text = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(findForbiddenTerm(text), `Forbidden term found in ${rel}`).toBeNull();
    }

    for (const rel of ['src/ui/hud.ts', 'src/ui/shrineOfferModal.ts', 'src/ui/eliteTrialModal.ts'] as const) {
      const text = fs.readFileSync(path.resolve(__dirname, '..', rel), 'utf8');
      expect(text, `Math.random forbidden in ${rel}`).not.toMatch(/\bMath\.random\b/);
      expect(text, `JSON.stringify forbidden in ${rel}`).not.toContain('JSON.stringify');
      for (const m of text.matchAll(/(?:from\s+|import\s*\(?)\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1] ?? '';
        const deepSim = /(?:^|\/)sim\/(.+)$/.exec(spec);
        if (deepSim !== null) {
          expect(deepSim[1], `${rel} has forbidden deep sim import "${spec}"`).toBe('index');
        }
      }
    }

    const eliteSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/eliteTrialModal.ts'), 'utf8');
    expect(eliteSrc).not.toContain('viewModel');
  });
});
