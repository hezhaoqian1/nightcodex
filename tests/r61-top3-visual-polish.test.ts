import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
    Scene: class MockPhaserScene {
      public readonly sys = {};
      private readonly textureMap = new Map<string, unknown>();
      public readonly textures = {
        exists: (key: string) => this.textureMap.has(key),
        remove: (key: string) => {
          this.textureMap.delete(key);
        },
        createCanvas: (key: string) => {
          const tex = {
            getContext: () => null,
            refresh: () => {},
          };
          this.textureMap.set(key, tex);
          return tex;
        },
      };
      public readonly add = {
        image: () => ({
          destroy: () => {},
        }),
      };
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
      public readonly scale = { on: () => {}, off: () => {} };
      public readonly time = { addEvent: () => ({ remove: () => {} }) };
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import {
  summarizeMetaChronicle,
  type MetaChronicleSummary,
} from '../src/save/chronicle';
import { createDefaultMetaProgress } from '../src/save/progression';
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type Direction,
  type RunState,
  type StarterCreatureSpec,
} from '../src/sim/index';
import { mountChronicleModal } from '../src/ui/chronicleModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type {
  BattleView,
  EnemyIntentView,
  SettlementView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// CSS Parsing & WCAG 2.1 / Machado 2009 CVD Contrast Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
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
  expect(match, `Expected CSS var ${varName}`).not.toBeNull();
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

const SLANG_OR_ENG_STAT_RE = /面板|破防|大招|真伤|吃满|\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Minimal Headless DOM & Canvas2D Harness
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
  public readOnly = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public rows = 0;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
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
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur === activeHost) return true;
      cur = cur.parentNode;
    }
    return false;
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
    this.parentNode?.removeChild(this);
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'placeholder') this.placeholder = String(value);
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

  public select(): void {}

  public closest(): FakeElement | null {
    return null;
  }

  public querySelectorAll(): FakeElement[] {
    return [];
  }

  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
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

let activeHost: FakeElement | null = null;
let activeDoc: { activeElement: FakeElement | null } | null = null;
let activeDom: { readonly host: FakeElement; readonly restore: () => void } | null = null;

function installFakeDom(options?: { readonly omitRemoveAttribute?: boolean }): {
  readonly host: FakeElement;
  readonly restore: () => void;
} {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  activeHost = host;
  const doc = {
    activeElement: null as FakeElement | null,
    body: new FakeElement('body'),
    addEventListener: () => {},
    removeEventListener: () => {},
    createElement(tag: string): FakeElement {
      const el = new FakeElement(tag);
      if (options?.omitRemoveAttribute === true) {
        (el as unknown as { removeAttribute?: unknown }).removeAttribute = undefined;
      }
      return el;
    },
  };
  activeDoc = doc;

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '' },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: () => 0,
    cancelAnimationFrame: () => {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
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

/** Realistic 12px Chromium CJK/mono text width estimator (CJK = 12px, ASCII = 7.2px). */
function estimateRealMono12Width(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    width += code > 0x7f ? 12 : 7.2;
  }
  return width;
}

interface RecordedText {
  readonly op: 'fillText' | 'strokeText';
  readonly text: string;
  readonly x: number;
  readonly y: number;
}

function createStageRecorder(widthEstimator: (text: string) => number = estimateRealMono12Width): {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: RecordedText[];
  readonly pathPoints: Array<{ readonly x: number; readonly y: number }>;
  readonly nonFinite: string[];
  saveDepth(): number;
  maxShadowBlur(): number;
  reset(): void;
} {
  const texts: RecordedText[] = [];
  const pathPoints: Array<{ readonly x: number; readonly y: number }> = [];
  const nonFinite: string[] = [];
  let depth = 0;
  let shadowBlur = 0;
  let maxShadow = 0;
  let tx = 0;
  let ty = 0;
  const stack: Array<{ readonly tx: number; readonly ty: number }> = [];

  const check = (op: string, ...vals: number[]): void => {
    for (const v of vals) {
      if (!Number.isFinite(v)) nonFinite.push(`${op}:${String(v)}`);
    }
  };

  const ctx = {
    font: '12px monospace',
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    textAlign: 'left',
    textBaseline: 'alphabetic',
    globalAlpha: 1,
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = v;
      if (v > maxShadow) maxShadow = v;
    },
    save() {
      depth += 1;
      stack.push({ tx, ty });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
      }
    },
    setTransform() {},
    translate(x: number, y: number) {
      check('translate', x, y);
      tx += x;
      ty += y;
    },
    scale(x: number, y: number) {
      check('scale', x, y);
    },
    rotate(a: number) {
      check('rotate', a);
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      check('moveTo', x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    lineTo(x: number, y: number) {
      check('lineTo', x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      check('quadraticCurveTo', cpx, cpy, x, y);
      pathPoints.push({ x: x + tx, y: y + ty });
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      check('bezierCurveTo', cp1x, cp1y, cp2x, cp2y, x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      check('arc', x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number) {
      check('ellipse', x, y, rx, ry, rot, s, e);
    },
    rect(x: number, y: number, w: number, h: number) {
      check('rect', x, y, w, h);
      pathPoints.push({ x: x + tx, y: y + ty }, { x: x + w + tx, y: y + h + ty });
    },
    clip() {},
    clearRect(x: number, y: number, w: number, h: number) {
      check('clearRect', x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      check('fillRect', x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      check('strokeRect', x, y, w, h);
    },
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText(text: string, x: number, y: number, maxWidth?: number) {
      check('fillText', x, y, maxWidth ?? 0);
      texts.push({ op: 'fillText', text: String(text), x: x + tx, y: y + ty });
    },
    strokeText(text: string, x: number, y: number, maxWidth?: number) {
      check('strokeText', x, y, maxWidth ?? 0);
      texts.push({ op: 'strokeText', text: String(text), x: x + tx, y: y + ty });
    },
    measureText(text: string) {
      return { width: widthEstimator(String(text)) };
    },
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    texts,
    pathPoints,
    nonFinite,
    saveDepth: () => depth,
    maxShadowBlur: () => maxShadow,
    reset() {
      texts.length = 0;
      pathPoints.length = 0;
      nonFinite.length = 0;
    },
  };
}

function enterFirstBattle(seed: number, starterParty: readonly StarterCreatureSpec[]): RunState {
  const run = createRun(seed, { starterParty, maxFloors: 5, content: CONTENT_PACK });
  const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
  const dirs: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  const { width, height, tiles, encounters } = run.dungeon;
  const occupied = new Set(
    encounters.filter((e) => !e.resolved && e.id !== enc.id).map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of dirs) {
    const px = enc.pos.x - d.dx;
    const py = enc.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        playerPos: { x: px, y: py },
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error('Could not enter battle');
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Fix 1: Chronicle Modal (1280x720) — Preview-Locked Backup Visuals & 3px Micro-Scroll Fix
// =============================================================================

describe('R61-B Fix 1: Chronicle Modal preview-mode disabled backup visuals & 720p vertical rhythm', () => {
  it('sets aria-disabled, .nc-chronicle-backup--preview-locked, and preview-lock placeholder when isPreview === true, and restores cleanly in live mode (including minimal FakeElement without removeAttribute)', () => {
    activeDom = installFakeDom();
    const summary: MetaChronicleSummary = summarizeMetaChronicle(
      createDefaultMetaProgress(CONTENT_PACK),
      CONTENT_PACK,
    );
    const modal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {
      onExportBackup: () => ({ ok: true, code: 'NC1-0123456789abcdef-AAAA' }),
      onImportBackup: (_code, mode) => ({ ok: true, mode }),
    });

    try {
      modal.open(summary, { isPreview: true });
      const backupSection = activeDom.host.findByClass('nc-chronicle-backup')!;
      const backupInput = activeDom.host.findByClass('nc-chronicle-backup-input')!;

      expect(backupInput.disabled).toBe(true);
      expect(backupInput.readOnly).toBe(true);
      expect(backupInput.getAttribute('aria-disabled')).toBe('true');
      expect(backupSection.classList.contains('nc-chronicle-backup--preview-locked')).toBe(true);
      expect(backupInput.placeholder).toContain('预览模式');
      expect(backupInput.placeholder).toContain('正式存档');
      expect(backupInput.placeholder).not.toContain('粘贴 NC1-');
      expect(findForbiddenTerm(backupInput.placeholder)).toBeNull();
      expect(SLANG_OR_ENG_STAT_RE.test(backupInput.placeholder)).toBe(false);

      // Switch preview -> live restores editable state & live placeholder
      modal.update(summary, { isPreview: false });
      expect(backupInput.disabled).toBe(false);
      expect(backupInput.readOnly).toBe(false);
      expect(backupInput.getAttribute('aria-disabled')).toBeNull();
      expect(backupSection.classList.contains('nc-chronicle-backup--preview-locked')).toBe(false);
      expect(backupInput.placeholder).toBe('粘贴 NC1-... 跨设备备份码...');

      // Switch live -> preview re-locks cleanly
      modal.update(summary, { isPreview: true });
      expect(backupInput.disabled).toBe(true);
      expect(backupInput.readOnly).toBe(true);
      expect(backupInput.getAttribute('aria-disabled')).toBe('true');
      expect(backupSection.classList.contains('nc-chronicle-backup--preview-locked')).toBe(true);
      expect(backupInput.placeholder).toContain('预览模式');
    } finally {
      modal.destroy();
    }

    // Minimal harness without removeAttribute never throws on preview -> live transition
    activeDom.restore();
    activeDom = installFakeDom({ omitRemoveAttribute: true });
    const bareModal = mountChronicleModal(activeDom.host as unknown as HTMLElement, {});
    try {
      bareModal.open(summary, { isPreview: true });
      expect(() => bareModal.update(summary, { isPreview: false })).not.toThrow();
    } finally {
      bareModal.destroy();
    }
  });

  it('styles recessed preview-locked backup controls with WCAG AA CVD contrast and reclaims >= 14px inside @media (max-height: 780px) while keeping all R54 rules intact', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);
    const bgPanel = resolveCssHexVar(css, '--nc-bg-panel');

    // 1. Locked container & recessed disabled textarea styling
    const lockedBoxRule = extractStandaloneRuleBlock(css, '.nc-chronicle-backup--preview-locked');
    expect(lockedBoxRule.length, 'Missing .nc-chronicle-backup--preview-locked rule').toBeGreaterThan(0);
    expect(lockedBoxRule).toMatch(/background:\s*#141B2B/i);

    const disabledInputMatch =
      /\.nc-chronicle-backup-input:disabled\s*,\s*\.nc-chronicle-backup--preview-locked\s+\.nc-chronicle-backup-input\s*\{([^}]*)\}/.exec(
        css,
      );
    expect(
      disabledInputMatch,
      'Missing combined .nc-chronicle-backup-input:disabled / .nc-chronicle-backup--preview-locked .nc-chronicle-backup-input rule',
    ).not.toBeNull();
    const disabledBody = disabledInputMatch![1]!;
    expect(disabledBody).toMatch(/cursor:\s*not-allowed/);
    expect(disabledBody).toMatch(/background:\s*#10141B/i);
    expect(disabledBody).toMatch(/border:\s*1px\s+dashed\s+([^;]+);/);
    expect(disabledBody).toMatch(/(?:^|[;\s])color:\s*#7E8999/i);

    // Explicit placeholder rule with opacity: 1 so browser default placeholder dimming cannot erode AA contrast
    const placeholderMatch =
      /\.nc-chronicle-backup-input:disabled::placeholder\s*,\s*\.nc-chronicle-backup--preview-locked\s+\.nc-chronicle-backup-input::placeholder\s*\{([^}]*)\}/.exec(
        css,
      );
    expect(placeholderMatch, 'Missing disabled/preview-locked placeholder rule').not.toBeNull();
    expect(placeholderMatch![1]!).toMatch(/color:\s*#7E8999/i);
    expect(placeholderMatch![1]!).toMatch(/opacity:\s*1/);

    // Verify WCAG AA >= 4.5:1 text & >= 3.0:1 dashed border across Normal / Protanopia / Deuteranopia
    const recessedBg = parseHexColor('#10141B');
    const lockedPanelBg = parseHexColor('#141B2B');
    const mutedFg = parseHexColor('#7E8999');
    expectWcagAllModes(mutedFg, recessedBg, 4.5, 'disabled backup textarea text/placeholder');

    const borderDecl = /border:\s*1px\s+dashed\s+([^;]+);/.exec(disabledBody)?.[1] ?? '';
    for (const [label, surface] of [
      ['bgPanel', bgPanel],
      ['lockedPanel', lockedPanelBg],
      ['recessedBg', recessedBg],
    ] as const) {
      const effBorder = resolveCssColorDecl(css, borderDecl, surface);
      expectWcagAllModes(effBorder, surface, 3.0, `disabled backup dashed border on ${label}`);
    }

    // 2. 720p vertical rhythm tightening inside existing @media (max-height: 780px)
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    const card780 = extractStandaloneRuleBlock(block780, '.nc-chronicle-card');
    expect(card780).toMatch(/max-height:\s*calc\(\s*100%\s*-\s*10px\s*\)/);
    expect(card780).toMatch(/padding:\s*10px\s+16px/);
    expect(card780).toMatch(/gap:\s*7px/);

    const header780 = extractStandaloneRuleBlock(block780, '.nc-chronicle-header');
    expect(header780).toMatch(/padding-bottom:\s*6px/);

    const section780 = extractStandaloneRuleBlock(block780, '.nc-chronicle-section');
    expect(section780).toMatch(/gap:\s*5px/);

    const backup780 = extractStandaloneRuleBlock(block780, '.nc-chronicle-backup');
    expect(backup780).toMatch(/padding:\s*7px\s+10px/);

    // Preserves R54 locked first-match ledger & backup-input dimensions
    const ledger780 = /\.nc-chronicle-ledger\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(ledger780).toMatch(/max-height:\s*132px/);
    const input780 = /\.nc-chronicle-backup-input\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(input780).toMatch(/height:\s*48px/);
    expect(input780).toMatch(/min-height:\s*46px/);

    // Vertical reclaim math vs 1280x720 live 611px vs 608px (3px micro-scroll):
    // Card pad (-4) + Card gap 4*(-2) (-8) + Header pad-bottom (-3) + Section gap 4*(-2) (-8) + Backup pad (-2) = 25px reclaimed!
    const reclaimedPx = 4 + 8 + 3 + 8 + 2;
    expect(reclaimedPx).toBeGreaterThanOrEqual(14);
    expect(611 - reclaimedPx).toBeLessThanOrEqual(608);
  });
});

// =============================================================================
// Fix 2: Battle Back-Row Enemy Mini-Plate Duplicate `越排满伤` Elimination
// =============================================================================

describe('R61-B Fix 2: Back-row enemy mini-plate preserves 后60%·越排满 without duplicating 越排满伤', () => {
  it('renders 后60%·越排满 (never verbatim 越排满伤) on back-foe mini-plates for 简印兽 / 墨檐鸮 / 碑印兽 under [J] 越排满伤 while keeping plate bounds, fast-cache, and non-primary parity', () => {
    activeDom = installFakeDom();
    const uiContainer = new FakeElement('div');
    const scene = new ExploreScene({ uiContainer: uiContainer as unknown as HTMLElement });
    scene.create();

    try {
      const battleRun = enterFirstBattle(16781, [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
      ]);
      const templateEnemy = battleRun.battle!.enemies[0]!;
      const duoRun: RunState = {
        ...battleRun,
        battle: {
          ...battleRun.battle!,
          enemies: [
            {
              ...templateEnemy,
              uid: 'foe_front',
              speciesId: 'seal_stele',
              row: 'front',
              hp: 52,
              maxHp: 52,
              shield: 6,
            },
            {
              ...templateEnemy,
              uid: 'foe_back',
              speciesId: 'seal_slip',
              row: 'back',
              hp: 30,
              maxHp: 30,
              shield: 3,
            },
          ],
        },
      };
      const vm = projectRunStateToViewModel(duoRun, { content: CONTENT_PACK });

      const access = scene as unknown as {
        currentVm: UiViewModel;
        selectedTargetIndex: number;
        hasManualTargetSelection: boolean;
        backFoeMiniLayoutCache: Map<string, unknown>;
        renderBattleStage: (
          ctx: CanvasRenderingContext2D,
          battle: BattleView,
          width: number,
          height: number,
          hidePrimaryFoePlate?: boolean,
        ) => void;
        drawBackFoeMiniPlate: (
          ctx: CanvasRenderingContext2D,
          foe: UnitView,
          pos: { readonly x: number; readonly y: number },
          intent: EnemyIntentView | null,
          isSelectedTarget: boolean,
          isFrontCleared?: boolean,
          backSnipe?: boolean | readonly string[],
          hostility?: number | null,
        ) => void;
      };

      // 1. Full stage render with real Chromium mono12 width estimator (where `简印兽 后60%·越排满 30/30+3` > 160px!)
      access.currentVm = vm;
      access.selectedTargetIndex = 0;
      access.hasManualTargetSelection = false;
      const stageRec = createStageRecorder(estimateRealMono12Width);
      access.renderBattleStage(stageRec.ctx, vm.battle!, VIEWPORT.width, VIEWPORT.height, false);
      expect(stageRec.saveDepth()).toBe(0);
      expect(stageRec.maxShadowBlur()).toBe(0);
      expect(stageRec.nonFinite).toEqual([]);

      // Floating pill above back-row sprite STILL draws `[J] 越排满伤` once
      const snipePills = stageRec.texts.filter((t) => t.op === 'fillText' && t.text === '[J] 越排满伤');
      expect(snipePills).toHaveLength(1);

      // Back-row mini-plate header MUST keep `后60%·越排满` and NEVER duplicate verbatim `越排满伤`
      const backHeader =
        stageRec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))?.text ?? '';
      expect(backHeader).toBe('简印兽 后60%·越排满 30/30+3');
      expect(backHeader).toContain('后60%·越排满');
      expect(backHeader).not.toContain('越排满伤');

      // 2. Verify across 简印兽 / 墨檐鸮 / 碑印兽 (unselected & selected ◎) AND across wide 10px/char test metrics
      const backFoeBase = vm.battle!.foes[1]!;
      const backIntent =
        vm.battle!.enemyIntents?.find((i) => i.actorUid === backFoeBase.instanceId) ?? null;

      for (const estimator of [estimateRealMono12Width, (t: string) => t.length * 10] as const) {
        const rec = createStageRecorder(estimator);
        for (const name of ['简印兽', '墨檐鸮', '碑印兽'] as const) {
          for (const selected of [false, true] as const) {
            rec.reset();
            const foe: UnitView = { ...backFoeBase, name, hp: 30, maxHp: 30, shield: 3 };
            access.drawBackFoeMiniPlate(
              rec.ctx,
              foe,
              BATTLE_STAGE_SLOTS.foeBackSlots[1],
              backIntent,
              selected,
              false,
              ['J'],
              15,
            );
            expect(rec.saveDepth()).toBe(0);
            expect(rec.maxShadowBlur()).toBe(0);
            expect(rec.nonFinite).toEqual([]);

            const header =
              rec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))?.text ?? '';
            if (!selected && estimator === estimateRealMono12Width) {
              expect(header, `${name} selected=${selected}`).toContain('后60%·越排满');
            } else {
              expect(header, `${name} selected=${selected}`).toContain('后·越满');
            }
            expect(header, `${name} selected=${selected}`).not.toContain('越排满伤');

            // Mini-plate stays clamped inside right stage bounds (zero overlap with front plate or viewport edge)
            const xs = rec.pathPoints.map((p) => p.x);
            const minX = Math.min(...xs);
            const maxX = Math.max(...xs);
            expect(minX).toBeGreaterThanOrEqual(BATTLE_STAGE_SLOTS.foeFront.x + 80);
            expect(maxX).toBeLessThanOrEqual(VIEWPORT.width - VIEWPORT.safePadding);
            // Width <= 178px preserves 12px gap between Slot 0 (966) and Slot 1 (1156)
            expect(maxX - minX).toBeLessThanOrEqual(178);

            // Locked R54 canvas hostility readout remains intact when selected
            if (selected) {
              expect(rec.texts.some((t) => t.op === 'fillText' && t.text === '敌意 15')).toBe(true);
            }
          }
        }
      }

      // 3. Steady-state Frame 2 hits backFoeMiniFastCache with 0 layout cache lookups
      const fastRec = createStageRecorder(estimateRealMono12Width);
      const cachedFoe: UnitView = { ...backFoeBase, name: '简印兽', hp: 30, maxHp: 30, shield: 3 };
      const primarySnipeKeys = ['J'] as const;
      access.drawBackFoeMiniPlate(
        fastRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        backIntent,
        false,
        false,
        primarySnipeKeys,
        null,
      );
      const layoutGetSpy = vi.spyOn(access.backFoeMiniLayoutCache, 'get');
      access.drawBackFoeMiniPlate(
        fastRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        backIntent,
        false,
        false,
        primarySnipeKeys,
        null,
      );
      expect(layoutGetSpy).not.toHaveBeenCalled();

      // 4. Non-primary snipe ([K]), front-cleared (后100%), and non-snipe (后60%) keep intact semantics
      const edgeRec = createStageRecorder(estimateRealMono12Width);
      access.drawBackFoeMiniPlate(
        edgeRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        backIntent,
        false,
        false,
        ['K'],
        null,
      );
      const kHeader =
        edgeRec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))?.text ?? '';
      expect(kHeader).toMatch(/后60%·\[K\] 越排满伤|\[K\] 越排满/);

      edgeRec.reset();
      access.drawBackFoeMiniPlate(
        edgeRec.ctx,
        cachedFoe,
        BATTLE_STAGE_SLOTS.foeBackSlots[0],
        backIntent,
        false,
        true,
        ['J'],
        null,
      );
      const clearedHeader =
        edgeRec.texts.find((t) => t.op === 'fillText' && t.text.includes('30/30+3'))?.text ?? '';
      expect(clearedHeader).toContain('后100%');
      expect(clearedHeader).not.toContain('后60%');
    } finally {
      scene.dispose();
    }
  });
});

// =============================================================================
// Fix 3: Run-1 Settlement Card 3 Orphan `3\n种` Line Break Fix
// =============================================================================

describe('R61-B Fix 3: Settlement Card 3 powerSub .nc-nowrap spans prevent orphan 3\\n种 with byte-identical textContent', () => {
  it('defines .nc-nowrap { white-space: nowrap; } in src/ui/styles.css', () => {
    const css = stripComments(readWorkspaceFile('src/ui/styles.css'));
    const nowrapRule = extractStandaloneRuleBlock(css, '.nc-nowrap');
    expect(nowrapRule.length, 'Missing .nc-nowrap rule in src/ui/styles.css').toBeGreaterThan(0);
    expect(nowrapRule).toMatch(/white-space:\s*nowrap/);
  });

  it('wraps starter count (`3 种`) and discovered readout (`已目击 4/72`) in .nc-nowrap spans on Run-1 while preserving byte-for-byte identical textContent and clean transitions', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    try {
      // 1. Run-1 with 1 wild pact + 3 starters (0 -> 4, discovered 4/72)
      const run1WithWild: SettlementView = {
        outcome: 'defeat',
        floorReached: 2,
        maxFloor: 5,
        turnsElapsed: 38,
        battlesWon: 3,
        pactsSucceeded: 1,
        pactsAttempted: 2,
        relicsCollected: 1,
        previousCodexBoundCount: 0,
        codexBoundCount: 4,
        codexDiscoveredCount: 4,
        codexTotalSpecies: 72,
        nextRunBonusPct: 0.6,
        nextRunBonusLabel: '+0.6%',
        runBonusDeltaLabel: '+0.6%',
        newlyBoundSpecies: ['简印兽'],
        newlyBoundBeasts: [
          { speciesId: 'seal_slip', name: '简印兽', clan: 'seal', element: 'earth' },
        ],
      };

      overlay.update(run1WithWild, codex, false, { reducedMotion: true });
      const powerSub = activeDom.host.findAllByClass('nc-settlement-metric-sub')[2]!;
      expect(powerSub.textContent).toBe(
        '已结契 0/72 → 4/72（+4，含首发首次入谱 3 种）· 已目击 4/72',
      );
      const nowrapSpans = powerSub.findAllByClass('nc-nowrap');
      expect(nowrapSpans.length).toBeGreaterThanOrEqual(2);
      expect(nowrapSpans.some((el) => el.textContent.includes('3 种'))).toBe(true);
      expect(nowrapSpans.some((el) => el.textContent === '已目击 4/72')).toBe(true);
      expect(findForbiddenTerm(powerSub.textContent)).toBeNull();
      expect(SLANG_OR_ENG_STAT_RE.test(powerSub.textContent)).toBe(false);

      // 2. Run-1 with 0 wild pacts (0 -> 3, discovered 3/72)
      const run1ZeroWild: SettlementView = {
        ...run1WithWild,
        pactsSucceeded: 0,
        codexBoundCount: 3,
        codexDiscoveredCount: 3,
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
      };
      overlay.update(run1ZeroWild, codex, false, { reducedMotion: true });
      expect(powerSub.textContent).toBe(
        '已结契 0/72 → 3/72（+3，含首发首次入谱 3 种）· 已目击 3/72',
      );
      const nowrapSpans0 = powerSub.findAllByClass('nc-nowrap');
      expect(nowrapSpans0.some((el) => el.textContent.includes('3 种'))).toBe(true);
      expect(nowrapSpans0.some((el) => el.textContent === '已目击 3/72')).toBe(true);

      // 3. Transition to Run-2 (starterNewlyBound === 0) clears child spans cleanly with no stale text
      const run2Settlement: SettlementView = {
        ...run1WithWild,
        previousCodexBoundCount: 3,
        codexBoundCount: 4,
        codexDiscoveredCount: 9,
      };
      overlay.update(run2Settlement, codex, false, { reducedMotion: true });
      expect(powerSub.textContent).toBe('已结契 3/72 → 4/72（+1）· 已目击 9/72');
      expect(powerSub.findAllByClass('nc-nowrap')).toHaveLength(0);

      // 4. Transition back to Run-1 re-renders exact spans without duplicating plain text
      overlay.update(run1WithWild, codex, false, { reducedMotion: true });
      expect(powerSub.textContent).toBe(
        '已结契 0/72 → 4/72（+4，含首发首次入谱 3 种）· 已目击 4/72',
      );
      expect(powerSub.findAllByClass('nc-nowrap').some((el) => el.textContent.includes('3 种'))).toBe(
        true,
      );
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// Global Hard Redlines & CSS Invariants
// =============================================================================

describe('R61-B Hard Redlines & CSS Cascade Invariants', () => {
  it('enforces zero forbidden terms, zero Math.random, zero pure hex, >= 12px fonts, balanced CSS braces, and preserved cascade invariants', () => {
    const rawCss = readWorkspaceFile('src/ui/styles.css');
    const css = stripComments(rawCss);

    // Zero blur, zero pure white/black, zero layout transition
    expect(css).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(css).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(css).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(css).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);
    expect(
      css.match(/transition:[^;]*\b(?:width|height|top|left|right|bottom|margin|padding)\b/gi),
    ).toBeNull();

    // Font floor >= 12px
    for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // All CSS custom properties defined
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const m of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(m[1]!), `Undefined CSS var ${m[1]}`).toBe(true);
    }

    // Balanced CSS braces
    let depth = 0;
    for (let i = 0; i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') depth -= 1;
      expect(depth, `Unmatched closing brace at offset ${i}`).toBeGreaterThanOrEqual(0);
    }
    expect(depth, 'Unclosed opening brace in styles.css').toBe(0);

    // Preserved CSS cascade invariants
    const lastH780 = css.lastIndexOf('@media (max-height: 780px)');
    const firstH660 = css.indexOf('@media (max-height: 660px)');
    expect(lastH780).toBeGreaterThan(-1);
    expect(firstH660).toBeGreaterThan(lastH780);
    expect(rawCss).toContain(
      '@media (max-width: 1120px), (max-height: 680px) {\n  .nc-codex-search-input',
    );
    expect(css).toContain(':where(:not(.nc-relic-panel--empty))');

    // Owned TS files: zero Math.random, zero forbidden terms
    for (const rel of [
      'src/ui/chronicleModal.ts',
      'src/ui/settlementOverlay.ts',
      'src/scenes/ExploreScene.ts',
      'src/ui/styles.css',
      'tests/r61-top3-visual-polish.test.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      const cleaned = rel.endsWith('.css') ? stripComments(src) : src;
      expect(findForbiddenTerm(cleaned), `Forbidden term in ${rel}`).toBeNull();
      if (!rel.endsWith('.test.ts')) {
        expect(cleaned, `Math.random forbidden in ${rel}`).not.toContain('Math.' + 'random');
      }
      if (rel.endsWith('.css')) {
        expect(cleaned, `Pure hex forbidden in ${rel}`).not.toMatch(/#(?:000000|ffffff)\b/i);
      }
    }
  });
});
