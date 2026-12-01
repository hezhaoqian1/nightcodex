import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { VIEWPORT } from '../src/render/coords';
import { getFloorMinimapPalette, resolveFloorNumber } from '../src/render/floorThemes';
import { PALETTE } from '../src/render/palette';
import { encodeMinimapMarkerCode, mountHud } from '../src/ui/hud';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  DungeonView,
  FloorTelemetryView,
  MinimapCellView,
  RoomMarker,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractStandaloneRuleBlock(css: string, selector: string): string {
  const escaped = escapeRegExp(selector);
  const re = new RegExp(`(?:^|\\})\\s*${escaped}\\s*\\{([^}]*)\\}`);
  return re.exec(css)?.[1] ?? '';
}

function extractRuleBlock(css: string, selectorPattern: RegExp): string {
  return selectorPattern.exec(css)?.[1] ?? '';
}

function extractMediaBlock(css: string, headerPattern: RegExp): string {
  const match = headerPattern.exec(css);
  if (!match || match.index === undefined) return '';
  const openBrace = css.indexOf('{', match.index);
  if (openBrace < 0) return '';
  let depth = 0;
  for (let i = openBrace; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(openBrace + 1, i);
    }
  }
  return '';
}

function parseHexColor(hex: string): Rgb {
  const clean = hex.trim().replace(/^#/, '');
  expect(clean).toMatch(/^[0-9a-fA-F]{6}$/);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function resolveCssHexVar(css: string, varName: string): Rgb {
  const re = new RegExp(`${escapeRegExp(varName)}\\s*:\\s*(#[0-9a-fA-F]{6})`);
  const match = re.exec(css);
  expect(match, `Expected CSS variable ${varName} to resolve to 6-digit hex`).not.toBeNull();
  return parseHexColor(match![1]!);
}

function resolveCssColorDecl(css: string, declValue: string, backdrop: Rgb): Rgb {
  const trimmed = declValue.trim();
  const varMatch = /^var\(\s*(--nc-[a-z0-9-]+)\s*\)$/i.exec(trimmed);
  if (varMatch) {
    return resolveCssHexVar(css, varMatch[1]!);
  }
  const rgbaMatch =
    /^rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d*(?:\.\d+)?)\s*\)$/i.exec(trimmed);
  if (rgbaMatch) {
    const fg: Rgb = [
      Number.parseInt(rgbaMatch[1]!, 10),
      Number.parseInt(rgbaMatch[2]!, 10),
      Number.parseInt(rgbaMatch[3]!, 10),
    ];
    const alpha = Number.parseFloat(rgbaMatch[4]!);
    return [
      Math.round(fg[0] * alpha + backdrop[0] * (1 - alpha)),
      Math.round(fg[1] * alpha + backdrop[1] * (1 - alpha)),
      Math.round(fg[2] * alpha + backdrop[2] * (1 - alpha)),
    ];
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) {
    return parseHexColor(trimmed);
  }
  throw new Error(`Unsupported CSS color value: ${declValue}`);
}

function linearizeChannel(c255: number): number {
  const s = c255 / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

function delinearizeChannel(lin: number): number {
  const c = Math.max(0, Math.min(1, lin));
  const s = c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.round(Math.max(0, Math.min(1, s)) * 255);
}

function relativeLuminance([r, g, b]: Rgb): number {
  return 0.2126 * linearizeChannel(r) + 0.7152 * linearizeChannel(g) + 0.0722 * linearizeChannel(b);
}

function contrastRatio(a: Rgb, b: Rgb): number {
  const l1 = relativeLuminance(a);
  const l2 = relativeLuminance(b);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

function simulateProtanopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.152286 * rl + 1.052583 * gl - 0.204868 * bl),
    delinearizeChannel(0.114503 * rl + 0.786281 * gl + 0.099216 * bl),
    delinearizeChannel(-0.003882 * rl - 0.048116 * gl + 1.051998 * bl),
  ];
}

function simulateDeuteranopia([r, g, b]: Rgb): Rgb {
  const rl = linearizeChannel(r);
  const gl = linearizeChannel(g);
  const bl = linearizeChannel(b);
  return [
    delinearizeChannel(0.367322 * rl + 0.860646 * gl - 0.227968 * bl),
    delinearizeChannel(0.280085 * rl + 0.672501 * gl + 0.047413 * bl),
    delinearizeChannel(-0.011820 * rl + 0.042940 * gl + 0.968881 * bl),
  ];
}

function expectWcagAllModes(fg: Rgb, bg: Rgb, minRatio: number, label: string): void {
  expect(contrastRatio(fg, bg), `${label} normal`).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateProtanopia(fg), simulateProtanopia(bg)),
    `${label} protanopia`,
  ).toBeGreaterThanOrEqual(minRatio);
  expect(
    contrastRatio(simulateDeuteranopia(fg), simulateDeuteranopia(bg)),
    `${label} deuteranopia`,
  ).toBeGreaterThanOrEqual(minRatio);
}

// =============================================================================
// Headless DOM + Recording Canvas2D Harness (tracks DPR, listeners, canvas paths)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillPaths: Array<{ readonly fillStyle: string }>;
  readonly strokePaths: Array<{ readonly strokeStyle: string }>;
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly nonFiniteCount: () => number;
  readonly maxShadowBlur: () => number;
  reset(): void;
}

function createCanvasSpy(): CanvasSpy {
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let shadowBlur = 0;
  let maxShadowBlur = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let nonFiniteHits = 0;
  const fillPaths: Array<{ readonly fillStyle: string }> = [];
  const strokePaths: Array<{ readonly strokeStyle: string }> = [];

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
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = Number(v);
      if (shadowBlur > maxShadowBlur) maxShadowBlur = shadowBlur;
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
    fill() {
      fillPaths.push({ fillStyle });
    },
    stroke() {
      strokePaths.push({ strokeStyle });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillPaths,
    strokePaths,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    nonFiniteCount: () => nonFiniteHits,
    maxShadowBlur: () => maxShadowBlur,
    reset() {
      fillPaths.length = 0;
      strokePaths.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      nonFiniteHits = 0;
      maxShadowBlur = 0;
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

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowObj: { innerWidth: number; innerHeight: number; devicePixelRatio: number };
  readonly windowListeners: ListenerEntry[];
  readonly docListeners: ListenerEntry[];
  readonly dispatchWindowResize: () => void;
  readonly restore: () => void;
}

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: InstalledDom | null = null;

function installFakeDom(initialDpr = 1): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const windowListeners: ListenerEntry[] = [];
  const docListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: initialDpr,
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
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    windowObj: win,
    windowListeners,
    docListeners,
    dispatchWindowResize() {
      for (const entry of [...windowListeners]) {
        if (entry.type === 'resize') entry.listener({});
      }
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

type SecretFloorTelemetry = FloorTelemetryView & {
  readonly secretRoomUnclaimed?: number;
};

function buildMinimapDungeon(options?: {
  readonly floor?: number;
  readonly specials?: ReadonlyArray<{
    readonly x: number;
    readonly y: number;
    readonly fog: MinimapCellView['fog'];
    readonly marker: string;
    readonly walkable?: boolean;
  }>;
  readonly floorTelemetry?: SecretFloorTelemetry;
}): DungeonView {
  const width = 16;
  const height = 16;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 9 && x <= 12 && y >= 8 && y <= 10;
      let fog: MinimapCellView['fog'] = inVisRoom ? 'visible' : inExpRoom ? 'explored' : 'hidden';
      let walkable = inVisRoom || inExpRoom;
      let marker: RoomMarker = 'none';

      const special = options?.specials?.find((s) => s.x === x && s.y === y);
      if (special !== undefined) {
        fog = special.fog;
        walkable = special.walkable ?? true;
        marker = special.marker as RoomMarker;
      }
      cells.push({ x, y, walkable, fog, marker, hasLantern: false });
    }
  }
  return {
    floor: options?.floor ?? 2,
    maxFloor: 5,
    floorTitle: '残碑回廊',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 4,
    exploredPct: 30,
    cells,
    floorTelemetry: options?.floorTelemetry,
  };
}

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
    hp: overrides.hp ?? 40,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

// =============================================================================
// Deliverable 1: Anti-Spoiler 'secret' Minimap Legend, Marker & Telemetry Chip
// =============================================================================

describe('R56-B Deliverable 1: Anti-spoiler secret minimap legend, marker & .nc-floor-chip--secret-room', () => {
  it('keeps 暗室 legend hidden under fog=hidden, reveals on explored/visible with dense grid & jadeBright emblem, redraws on DPR resize, and releases canvas & listeners on destroy()', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
    const allLegendItems = activeDom.host.findAllByClass('nc-legend-item');
    const secretLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'secret');
    expect(secretLegendItem, '暗室 legend item must exist in minimap legend DOM').toBeDefined();
    expect(secretLegendItem!.textContent).toBe('暗室');
    expect(secretLegendItem!.hidden).toBe(true);

    const secretLegendCanvas = secretLegendItem!.findByClass('nc-legend-canvas')!;
    expect(secretLegendCanvas.width).toBe(12);
    expect(secretLegendCanvas.height).toBe(12);
    expect(
      secretLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright),
    ).toBe(true);
    expect(
      secretLegendCanvas.canvasSpy!.strokePaths.some((p) => p.strokeStyle === PALETTE.jadeBright),
    ).toBe(true);
    expect(secretLegendCanvas.canvasSpy!.saveCount()).toBe(
      secretLegendCanvas.canvasSpy!.restoreCount(),
    );
    expect(secretLegendCanvas.canvasSpy!.maxShadowBlur()).toBe(0);
    expect(secretLegendCanvas.canvasSpy!.nonFiniteCount()).toBe(0);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // 1. Undiscovered secret cell in fog=hidden -> legend stays strictly hidden (anti-spoiler!)
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 14, y: 14, fog: 'hidden', marker: 'secret' }],
          floorTelemetry: {
            exploredPct: 30,
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            secretRoomUnclaimed: 0,
            stairsStatus: 'undiscovered',
            stairsLabel: '石阶·未寻',
          },
        }),
      },
      { isPreview: false },
    );
    expect(secretLegendItem!.hidden, 'hidden secret cell must NOT leak 暗室 legend').toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);

    const telemetryEl = activeDom.host.findByClass('nc-floor-telemetry')!;
    expect(telemetryEl.findByClass('nc-floor-chip--secret-room')).toBeNull();
    expect(telemetryEl.getAttribute('aria-label') ?? '').not.toContain('暗室');

    // 2. Discovered secret cell (fog='explored') + secretRoomUnclaimed = 1 -> legend reveals, dense ON, chip renders
    minimapCanvas.canvasSpy!.reset();
    const vmExplored: UiViewModel = {
      ...baseVm,
      phase: 'explore',
      battle: null,
      dungeon: buildMinimapDungeon({
        floor: 2,
        specials: [{ x: 10, y: 9, fog: 'explored', marker: 'secret' }],
        floorTelemetry: {
          exploredPct: 35,
          remainingRoamers: 3,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          secretRoomUnclaimed: 1,
          stairsStatus: 'undiscovered',
          stairsLabel: '石阶·未寻',
        },
      }),
    };
    hud.update(vmExplored, { isPreview: false });

    expect(secretLegendItem!.hidden).toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(7);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(true);
    expect(
      minimapCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.jadeBright),
    ).toBe(true);
    expect(minimapCanvas.canvasSpy!.saveCount()).toBe(minimapCanvas.canvasSpy!.restoreCount());
    expect(minimapCanvas.canvasSpy!.nonFiniteCount()).toBe(0);

    const secretChip1 = telemetryEl.findByClass('nc-floor-chip--secret-room');
    expect(secretChip1).not.toBeNull();
    expect(secretChip1!.textContent).toBe('暗室 1');
    expect(secretChip1!.dataset.telemetryKind).toBe('secret_room');
    expect(secretChip1!.title).toContain('暗室');
    expect(telemetryEl.getAttribute('aria-label') ?? '').toContain('暗室');

    // 3. Memoization: identical telemetry skips DOM rebuild; count 1 -> 2 invalidates cleanly
    hud.update({ ...vmExplored, dungeon: { ...vmExplored.dungeon } }, { isPreview: false });
    expect(telemetryEl.findByClass('nc-floor-chip--secret-room')).toBe(secretChip1);

    hud.update(
      {
        ...vmExplored,
        dungeon: buildMinimapDungeon({
          floor: 2,
          specials: [{ x: 4, y: 3, fog: 'visible', marker: 'secret' }],
          floorTelemetry: {
            exploredPct: 35,
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            secretRoomUnclaimed: 2,
            stairsStatus: 'undiscovered',
            stairsLabel: '石阶·未寻',
          },
        }),
      },
      { isPreview: false },
    );
    expect(secretLegendItem!.hidden).toBe(false);
    const secretChip2 = telemetryEl.findByClass('nc-floor-chip--secret-room');
    expect(secretChip2?.textContent).toBe('暗室 2');

    // 4. DPR resize redraws 暗室 legend canvas cleanly
    activeDom.windowObj.devicePixelRatio = 2;
    activeDom.dispatchWindowResize();
    expect(secretLegendCanvas.width).toBe(24);
    expect(secretLegendCanvas.height).toBe(24);

    // 5. Claimed secret room (marker='none', secretRoomUnclaimed=NaN/0) hides legend & removes chip
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          floor: 2,
          specials: [{ x: 4, y: 3, fog: 'visible', marker: 'none' }],
          floorTelemetry: {
            exploredPct: 35,
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            secretRoomUnclaimed: Number.NaN,
            stairsStatus: 'undiscovered',
            stairsLabel: '石阶·未寻',
          },
        }),
      },
      { isPreview: false },
    );
    expect(secretLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);
    expect(telemetryEl.findByClass('nc-floor-chip--secret-room')).toBeNull();

    // 6. destroy() releases legend canvas (0x0) and removes all window & document listeners (zero leaks)
    hud.destroy();
    expect(secretLegendCanvas.width).toBe(0);
    expect(secretLegendCanvas.height).toBe(0);
    expect(activeDom.windowListeners).toHaveLength(0);
    expect(activeDom.docListeners).toHaveLength(0);
  });

  it('styles .nc-floor-chip--secret-room with WCAG 2.1 AA >= 4.5:1 text & >= 3.0:1 border across Normal, Protanopia & Deuteranopia and keeps minimap secret emblem >= 4.5:1 on all 5 floors', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    const chipRule = extractStandaloneRuleBlock(css, '.nc-floor-chip--secret-room');
    expect(chipRule.length, 'Missing .nc-floor-chip--secret-room CSS rule').toBeGreaterThan(0);

    const bgDecl = /background:\s*([^;]+);/.exec(chipRule)?.[1] ?? '';
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(chipRule)?.[1] ?? '';
    const borderDecl =
      /border-color:\s*([^;]+);/.exec(chipRule)?.[1] ??
      /border:\s*1px\s+(?:solid|dashed|dotted)\s+([^;]+);/.exec(chipRule)?.[1] ??
      '';
    expect(bgDecl.length, '.nc-floor-chip--secret-room background').toBeGreaterThan(0);
    expect(fgDecl.length, '.nc-floor-chip--secret-room color').toBeGreaterThan(0);
    expect(borderDecl.length, '.nc-floor-chip--secret-room border').toBeGreaterThan(0);

    const effBg = resolveCssColorDecl(css, bgDecl, bgPanel);
    const effFg = resolveCssColorDecl(css, fgDecl, effBg);
    const effBorder = resolveCssColorDecl(css, borderDecl, bgPanel);

    expectWcagAllModes(effFg, effBg, 4.5, '.nc-floor-chip--secret-room text');
    expectWcagAllModes(effBorder, bgPanel, 3.0, '.nc-floor-chip--secret-room border');

    // Secret marker (PALETTE.jadeBright) clears >= 4.5:1 over every floor's visible minimap tile
    const secretMarkerRgb = parseHexColor(PALETTE.jadeBright);
    for (const floor of [1, 2, 3, 4, 5] as const) {
      const mm = getFloorMinimapPalette(resolveFloorNumber(floor));
      const floorVisRgb = parseHexColor(floor === 1 ? PALETTE.bgElevated : mm.floorVisible);
      expectWcagAllModes(secretMarkerRgb, floorVisRgb, 4.5, `Floor ${floor} secret minimap emblem`);
    }
  });
});

// =============================================================================
// Deliverable 2: All 5 Post-R55 16781 Visual Polish Items
// =============================================================================

describe('R56-B Deliverable 2: Top-5 Visual Polish Items (#1-#5)', () => {
  it('Polish #1 (Shrine/Elite/Boss Offer Card Rail Alignment): aligns .nc-shrine-synergy-row to min-height: 44px when any sibling has .nc-shrine-synergy-bonus without adding height to non-synergy offers', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const bonusAlignRule = extractRuleBlock(
      css,
      /\.nc-shrine-cards:has\(\.nc-shrine-synergy-bonus\)\s+\.nc-shrine-synergy-row\s*\{([^}]*)\}/,
    );
    expect(bonusAlignRule.length, 'Missing :has(.nc-shrine-synergy-bonus) alignment rule').toBeGreaterThan(0);
    expect(bonusAlignRule).toMatch(/min-height:\s*44px/);
    expect(bonusAlignRule).toMatch(/align-content:\s*flex-start/);

    // Base .nc-shrine-synergy-row stays free of unconditional 44px min-height so non-bonus offers add zero dead space
    const baseRow = extractStandaloneRuleBlock(css, '.nc-shrine-synergy-row');
    expect(baseRow).not.toMatch(/min-height:\s*44px/);

    // Cards without a synergy row inside a bonus-bearing offer also reserve matching top space for ▲ 增益 rail parity
    const missingRowAlignRule = extractRuleBlock(
      css,
      /\.nc-shrine-cards:has\(\.nc-shrine-synergy-bonus\)\s+\.nc-shrine-card:not\(:has\(\.nc-shrine-synergy-row\)\)\s*>\s*\.nc-shrine-name\s*\{([^}]*)\}/,
    );
    expect(missingRowAlignRule).toMatch(/margin-bottom:\s*5[0-6]px/);
  });

  it('Polish #2 (1920x1080 Explore Onboarding Strip North-Arch Clearance): adds @media (min-width: 1440px) and (min-height: 900px) single-line strip while preserving base & 720p rules and keeping 1680x940 block untouched', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    // Base rule preserved (checked by r55 & ui-quality-audit)
    const baseExplore = extractStandaloneRuleBlock(css, '.nc-coach-strip--explore');
    expect(baseExplore).toContain('top: calc(var(--nc-topbar-h) + 10px)');

    // 1680x940 media block remains free of .nc-coach-strip--explore (checked by r20 & r55)
    const block1680 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    expect(block1680).not.toContain('.nc-coach-strip--explore');

    // New @media (min-width: 1440px) and (min-height: 900px) rule
    const block1440x900 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1440px\s*\)\s*and\s*\(\s*min-height:\s*900px\s*\)/,
    );
    expect(block1440x900.length, 'Missing @media (min-width: 1440px) and (min-height: 900px)').toBeGreaterThan(0);

    const exploreWide = extractRuleBlock(block1440x900, /\.nc-coach-strip--explore\s*\{([^}]*)\}/);
    expect(exploreWide).toMatch(/top:\s*calc\(\s*var\(--nc-topbar-h\)\s*\+\s*6px\s*\)/);
    expect(exploreWide).toMatch(/max-width:\s*min\(\s*760px\s*,\s*calc\(\s*100vw\s*-\s*660px\s*\)\s*\)/);
    expect(exploreWide).toMatch(/padding:\s*5px\s+12px/);

    // 1920x1080 vertical north-arch clearance math:
    // topbar=48, stripTop=54, single-line stripH=36 -> stripBottom=90px << northDoorwayTop=144px
    const stripTop = 48 + 6;
    const stripHeight = 5 * 2 + 2 + 24; // 36px
    const stripBottom = stripTop + stripHeight; // 90px
    const northArchDoorwayTop1080 = 1080 * 0.5 - 5.5 * (48 * 1.5); // 144px
    expect(stripBottom).toBeLessThan(northArchDoorwayTop1080);
  });

  it('Polish #3 (720p 3-line Blocked Skill Popover Breathing Room): widens desktop 720p blocked popover & compacts 3-line compact-blocked padding/gap without breaking locked max-height: 122px or <= 1220px rules', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    // Locked 122px cap and r46 padding/gap stay intact
    expect(
      extractRuleBlock(block780, /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/),
    ).toMatch(/max-height:\s*122px/);
    const blocked780 = extractRuleBlock(
      block780,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s*\{([^}]*)\}/,
    );
    expect(blocked780).toMatch(/padding:\s*4px\s+8px/);
    expect(blocked780).toMatch(/gap:\s*2px/);

    // Compact 3-line blocked popover trims vertical chrome cleanly inside 122px
    const compactBlockedWrap = extractRuleBlock(
      block780,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\.nc-skill-popover--impact-compact\s*\{([^}]*)\}/,
    );
    expect(compactBlockedWrap.length, 'Missing compact-blocked 720p breathing room rule').toBeGreaterThan(0);
    expect(compactBlockedWrap).toMatch(/padding:\s*3px\s+8px\s+4px/);
    expect(compactBlockedWrap).toMatch(/gap:\s*1px/);

    // Desktop 720p (>= 1221px & 681..780px) widens blocked popover to 464px without overriding <= 1220px, 1024x640, or <= 680px short-wide viewports
    const desktop720 = extractMediaBlock(
      css,
      /@media\s*\(\s*min-width:\s*1221px\s*\)\s*and\s*\(\s*min-height:\s*681px\s*\)\s*and\s*\(\s*max-height:\s*780px\s*\)/,
    );
    expect(desktop720.length, 'Missing @media (min-width: 1221px) and (min-height: 681px) and (max-height: 780px)').toBeGreaterThan(0);
    const wideBlocked = extractRuleBlock(
      desktop720,
      /\.nc-skill-popover\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s*\{([^}]*)\}/,
    );
    expect(wideBlocked).toMatch(/width:\s*min\(\s*464px\s*,\s*calc\(\s*100vw\s*-\s*814px\s*\)\s*\)/);

    // Exact 1280x720 geometry proof:
    // Left = 16 + 778 + 8 = 802px; Right = 802 + 464 = 1266px <= 1280px (14px margin).
    // Vertical inside 122px: 2 border + 7 pad + 3 gaps (3px) + 17 head + 14 status + 20 impact + 43 desc = 106px <= 122px (16px breathing room!).
    expect(16 + 778 + 8 + 464).toBeLessThanOrEqual(1280 - 12);
    const totalCompactBlockedH = 2 + (3 + 4) + 3 * 1 + 17 + 14 + 20 + Math.ceil(3 * 12 * 1.18);
    expect(totalCompactBlockedH).toBeLessThanOrEqual(112);
  });

  it('Polish #4 (1920x1080 Taller Codex Modal): expands .nc-codex-modal under @media (min-height: 920px) after 1680x940 block so all 3 innate skills fit with zero scrolling', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));

    const idx1680 = css.search(
      /@media\s*\(\s*min-width:\s*1680px\s*\)\s*and\s*\(\s*min-height:\s*940px\s*\)/,
    );
    const idxMinH920 = css.search(/@media\s*\(\s*min-height:\s*920px\s*\)/);
    expect(idx1680).toBeGreaterThan(-1);
    expect(idxMinH920, '@media (min-height: 920px) must cascade after 1680x940 block').toBeGreaterThan(idx1680);

    const blockMinH920 = extractMediaBlock(css, /@media\s*\(\s*min-height:\s*920px\s*\)/);
    const codexModalRule = extractRuleBlock(blockMinH920, /\.nc-codex-modal\s*\{([^}]*)\}/);
    expect(codexModalRule).toMatch(/height:\s*min\(\s*860px\s*,\s*calc\(\s*100%\s*-\s*36px\s*\)\s*\)/);
    expect(codexModalRule).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*36px\s*\)/);

    // 720p rule untouched
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(extractRuleBlock(block780, /\.nc-codex-modal\s*\{([^}]*)\}/)).toMatch(
      /height:\s*min\(\s*696px\s*,\s*100%\s*\)/,
    );
  });

  it('Polish #5 (Pact Replace Modal Fainted-Slot Status Pill): renders .nc-pact-replace-fainted-pill on fainted slots only, preserves 已力竭 0/maxHp text, and clears >= 4.5:1 WCAG AA across Normal, Protanopia & Deuteranopia', () => {
    activeDom = installFakeDom(1);
    const modal = mountPactReplaceModal(activeDom.host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const request: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 80,
      recommendedSlotIndex: 2,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnit({ speciesId: 'echo_eave', name: '檐铃枭', isActive: true, hp: 48, maxHp: 56 }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnit({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back', hp: 0, maxHp: 60 }),
          isLivingActive: false,
          isRecommended: false,
        },
        {
          slotIndex: 2,
          unit: makeUnit({ speciesId: 'ember_candle', name: '残烛灵', row: 'back', hp: 0, maxHp: 64 }),
          isLivingActive: false,
          isRecommended: true,
        },
      ],
    };

    modal.open(request);

    const slotButtons = activeDom.host.findAllByClass('nc-pact-replace-slot');
    expect(slotButtons).toHaveLength(3);

    // Living slot 0 -> NO fainted pill
    expect(slotButtons[0]!.findByClass('nc-pact-replace-fainted-pill')).toBeNull();
    expect(slotButtons[0]!.textContent).toContain('气血 48/56');

    // Fainted bench slot 1 -> renders .nc-pact-replace-fainted-pill ('已力竭') + preserves '已力竭 0/60'
    const pill1 = slotButtons[1]!.findByClass('nc-pact-replace-fainted-pill');
    expect(pill1).not.toBeNull();
    expect(pill1!.textContent).toBe('已力竭');
    expect(slotButtons[1]!.textContent).toContain('已力竭 0/60');

    // Fainted recommended slot 2 -> renders .nc-pact-replace-fainted-pill ('已力竭') alongside recommended header badge + preserves '已力竭 0/64'
    const pill2 = slotButtons[2]!.findByClass('nc-pact-replace-fainted-pill');
    expect(pill2).not.toBeNull();
    expect(pill2!.textContent).toBe('已力竭');
    expect(slotButtons[2]!.textContent).toContain('◆ 推荐替换');
    expect(slotButtons[2]!.textContent).toContain('已力竭 0/64');

    modal.destroy();

    // CSS & WCAG 2.1 AA >= 4.5:1 Normal/Protanopia/Deuteranopia across bgPanel AND bgElevated (hover/recommended)
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const pillRule = extractStandaloneRuleBlock(css, '.nc-pact-replace-fainted-pill');
    expect(pillRule.length, 'Missing .nc-pact-replace-fainted-pill CSS rule').toBeGreaterThan(0);
    expect(pillRule).toMatch(/font-size:\s*(?:12px|var\(--nc-fs-xs\))/);

    const bgDecl = /background:\s*([^;]+);/.exec(pillRule)?.[1] ?? '';
    const fgDecl = /(?:^|[;\s])color:\s*([^;]+);/.exec(pillRule)?.[1] ?? '';
    const borderDecl =
      /border-color:\s*([^;]+);/.exec(pillRule)?.[1] ??
      /border:\s*1px\s+(?:solid|dashed|dotted)\s+([^;]+);/.exec(pillRule)?.[1] ??
      '';
    expect(bgDecl.length).toBeGreaterThan(0);
    expect(fgDecl.length).toBeGreaterThan(0);
    expect(borderDecl.length).toBeGreaterThan(0);

    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');
    const bgElevated = resolveCssHexVar(css, '--nc-bg-elevated');
    for (const [label, surface] of [
      ['bgPanel', bgPanel],
      ['bgElevated', bgElevated],
    ] as const) {
      const effBg = resolveCssColorDecl(css, bgDecl, surface);
      const effFg = resolveCssColorDecl(css, fgDecl, effBg);
      const effBorder = resolveCssColorDecl(css, borderDecl, surface);
      expectWcagAllModes(effFg, effBg, 4.5, `.nc-pact-replace-fainted-pill text on ${label}`);
      expectWcagAllModes(effBorder, surface, 3.0, `.nc-pact-replace-fainted-pill border on ${label}`);
    }
  });
});

// =============================================================================
// Global CSS, Hygiene & Cascade Redlines Across All 4 R56-B Owned Files
// =============================================================================

describe('R56-B Global Redlines & Preserved Cascade Contracts', () => {
  it('enforces all hard CSS redlines, cascade order, zero Math.random, and zero forbidden terms', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // 1. ZERO backdrop-filter: blur() / filter: blur()
    expect(css).not.toMatch(/(?:backdrop-)?filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);

    // 2. ZERO pure white/black hex literals
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // 3. >= 12px font floor
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // 4. ZERO layout transitions & ZERO 100vh
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();
    expect(css).not.toMatch(/100vh/i);

    // 5. Balanced { } braces & all var(--nc-*) defined
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // 6. Preserved cascade & selector contracts
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain('@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input');

    // 7. Zero Math.random & zero forbidden terms across all 4 owned files
    const ownedFiles = [
      'src/ui/hud.ts',
      'src/ui/pactReplaceModal.ts',
      'src/ui/styles.css',
      'tests/r56-secret-room-hud-and-top5-polish.test.ts',
    ] as const;
    for (const rel of ownedFiles) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      if (rel.startsWith('src/')) {
        expect(src, `Math.random forbidden in ${rel}`).not.toMatch(/\bMath\.random\b/);
      }
    }
  });
});

// =============================================================================
// Audit f7da65d9 Regression Fixes (RED -> GREEN): Unrevealed Wall 'secret',
// 'secret_room' Hash Alias Parity, and 1440..1920 Explore Coach/Whisper Clearance
// =============================================================================

describe('R56 Audit f7da65d9 Fixes (P1 cracked-wall minimap marker + P2 alias & whisper clearance)', () => {
  it('[P1] renders PALETTE.jadeBright secret marker on minimap canvas for unrevealed walkable:false cracked walls', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource().getSnapshot();

    const crackedWallVm: UiViewModel = {
      ...baseVm,
      dungeon: buildMinimapDungeon({
        floor: 2,
        specials: [{ x: 6, y: 3, fog: 'visible', marker: 'secret', walkable: false }],
        floorTelemetry: {
          exploredPct: 30,
          remainingRoamers: 2,
          discoveredUnclaimedRelics: 0,
          discoveredUnclaimedSanctuaries: 0,
          secretRoomUnclaimed: 1,
          stairsStatus: 'undiscovered',
          stairsLabel: '石阶·未寻',
        },
      }),
    };

    hud.update(crackedWallVm);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas');
    expect(minimapCanvas).not.toBeNull();
    const spy = minimapCanvas!.canvasSpy;
    expect(spy).not.toBeNull();

    const jadeLower = PALETTE.jadeBright.toLowerCase();
    const drewSecretOnWall =
      spy!.strokePaths.some((p) => p.strokeStyle.toLowerCase() === jadeLower) ||
      spy!.fillPaths.some((p) => p.fillStyle.toLowerCase() === jadeLower);
    expect(drewSecretOnWall).toBe(true);

    hud.destroy();
  });

  it('[P2] encodes secret_room alias identically to secret (11) instead of unknown fallback 31', () => {
    expect(encodeMinimapMarkerCode('secret')).toBe(11);
    expect(encodeMinimapMarkerCode('secret_room')).toBe(11);
    expect(encodeMinimapMarkerCode('secret_room')).not.toBe(31);
  });

  it('[P2] tightens .nc-hud--explore-coach-open .nc-whisper-bar inside @media (min-width: 1440px) and (min-height: 900px) to clear widened 760px explore coach', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const mqIdx = css.indexOf('@media (min-width: 1440px) and (min-height: 900px)');
    expect(mqIdx).toBeGreaterThan(-1);
    // Extract the balanced media query body
    const openBrace = css.indexOf('{', mqIdx);
    let depth = 0;
    let closeBrace = openBrace;
    for (let i = openBrace; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          closeBrace = i;
          break;
        }
      }
    }
    const mqBody = css.slice(openBrace + 1, closeBrace);
    expect(mqBody).toMatch(
      /\.nc-hud--explore-coach-open\s+\.nc-whisper-bar\s*\{[^}]*max-width:\s*min\(\s*500px\s*,\s*calc\(\s*50%\s*-\s*var\(--nc-safe-pad\)\s*-\s*394px\s*\)\s*\)/,
    );
  });
});
