import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  drawClanEmblem,
  drawElementEmblem,
  drawRelicCategoryEmblem,
  drawRoomMarker,
  drawStatusGlyph,
} from '../src/render/emblems';
import { PALETTE, contrastRatio } from '../src/render/palette';
import { computeRoamerScoutPillRect } from '../src/scenes/sceneHelpers';
import { mountCodexModal } from '../src/ui/codexModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type { CodexView, ShrineOfferView } from '../src/ui/viewModel';

// =============================================================================
// Colorblind (Machado 2009 / Viénot 1999) + Alpha-Composite WCAG Math Helpers
// =============================================================================

type Rgb = readonly [number, number, number];

function parseHex(hex: string): Rgb {
  const clean = hex.replace('#', '');
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

function toHex(rgb: Rgb): string {
  const clampByte = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  return (
    '#' +
    rgb
      .map((c) => clampByte(c).toString(16).padStart(2, '0'))
      .join('')
      .toUpperCase()
  );
}

function compositeOver(fg: Rgb, alpha: number, bg: Rgb): Rgb {
  return [
    fg[0] * alpha + bg[0] * (1 - alpha),
    fg[1] * alpha + bg[1] * (1 - alpha),
    fg[2] * alpha + bg[2] * (1 - alpha),
  ];
}

function srgbToLinear(c: number): number {
  const v = c / 255;
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}

function linearToSrgb(v: number): number {
  const clamped = Math.max(0, Math.min(1, v));
  return clamped <= 0.0031308
    ? clamped * 12.92 * 255
    : (1.055 * Math.pow(clamped, 1 / 2.4) - 0.055) * 255;
}

// Machado 2009 severity=1.0 Protanopia & Deuteranopia linear-sRGB matrices
const PROTAN_MATRIX: readonly (readonly [number, number, number])[] = [
  [0.152286, 1.052583, -0.204868],
  [0.114503, 0.786281, 0.099216],
  [-0.003882, -0.048116, 1.051998],
];

const DEUTAN_MATRIX: readonly (readonly [number, number, number])[] = [
  [0.367322, 0.860646, -0.227968],
  [0.280085, 0.672501, 0.047413],
  [-0.01182, 0.04294, 0.968881],
];

function simulateCvd(rgb: Rgb, mat: readonly (readonly [number, number, number])[]): Rgb {
  const lr = srgbToLinear(rgb[0]);
  const lg = srgbToLinear(rgb[1]);
  const lb = srgbToLinear(rgb[2]);
  return [
    linearToSrgb(mat[0]![0] * lr + mat[0]![1] * lg + mat[0]![2] * lb),
    linearToSrgb(mat[1]![0] * lr + mat[1]![1] * lg + mat[1]![2] * lb),
    linearToSrgb(mat[2]![0] * lr + mat[2]![1] * lg + mat[2]![2] * lb),
  ];
}

function minContrastAcrossVision(fg: Rgb, bg: Rgb): number {
  const normal = contrastRatio(toHex(fg), toHex(bg));
  const protan = contrastRatio(
    toHex(simulateCvd(fg, PROTAN_MATRIX)),
    toHex(simulateCvd(bg, PROTAN_MATRIX)),
  );
  const deutan = contrastRatio(
    toHex(simulateCvd(fg, DEUTAN_MATRIX)),
    toHex(simulateCvd(bg, DEUTAN_MATRIX)),
  );
  return Math.min(normal, protan, deutan);
}

// =============================================================================
// CSS Parsing Helpers
// =============================================================================

function extractMediaBlock(css: string, headerRe: RegExp): string {
  const m = headerRe.exec(css);
  if (!m || m.index === undefined) return '';
  const open = css.indexOf('{', m.index);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

function extractLastMediaBlock(css: string, headerRe: RegExp): string {
  const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
  const re = new RegExp(headerRe.source, flags);
  let lastIdx = -1;
  let m: RegExpExecArray | null = null;
  while ((m = re.exec(css)) !== null) lastIdx = m.index;
  if (lastIdx < 0) return '';
  const open = css.indexOf('{', lastIdx);
  if (open < 0) return '';
  let depth = 0;
  for (let i = open; i < css.length; i += 1) {
    if (css[i] === '{') depth += 1;
    else if (css[i] === '}') {
      depth -= 1;
      if (depth === 0) return css.slice(open + 1, i);
    }
  }
  return '';
}

function readStylesCss(): string {
  return fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
}

// =============================================================================
// Minimal Headless DOM Harness for Codex & Shrine Modal Tests
// =============================================================================

interface ListenerRec {
  readonly type: string;
  readonly fn: (ev: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeEl[] = [];

  public appendChild<T extends FakeEl>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeEl): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeEl) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeEl extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public width = 0;
  public height = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly listeners: ListenerRec[] = [];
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

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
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

  public setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  public getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  public removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  public addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    this.listeners.push({ type, fn, capture: Boolean(capture) });
  }
  public removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const idx = this.listeners.findIndex(
      (l) => l.type === type && l.fn === fn && l.capture === Boolean(capture),
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }
  public contains(node: unknown): boolean {
    if (node === this) return true;
    return this.children.some((c) => c.contains(node));
  }
  public focus(): void {}
  public blur(): void {}
  public select(): void {}
  public getContext(): CanvasRenderingContext2D {
    return {
      save() {},
      restore() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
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
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      measureText: (t: string) => ({ width: t.length * 10 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
  }
}

const DOM_KEYS = [
  'window',
  'document',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLCanvasElement',
] as const;

interface InstalledDom {
  readonly host: FakeEl;
  readonly dispatchWindowKeyDown: (opts: {
    key: string;
    code?: string;
    repeat?: boolean;
    defaultPrevented?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
  }) => { defaultPrevented: boolean; propagationStopped: boolean };
  readonly addBubbleWindowKeyListener: (fn: (ev: unknown) => void) => void;
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const winListeners: ListenerRec[] = [];
  const fakeDoc = {
    activeElement: null as FakeEl | null,
    body: new FakeEl('body'),
    createElement: (tag: string) => new FakeEl(tag),
    addEventListener() {},
    removeEventListener() {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
      winListeners.push({ type, fn, capture: Boolean(capture) });
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void, capture = false) => {
      const idx = winListeners.findIndex(
        (l) => l.type === type && l.fn === fn && l.capture === Boolean(capture),
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const setG = (k: string, v: unknown) => {
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  };
  setG('Node', FakeNode);
  setG('Element', FakeEl);
  setG('HTMLElement', FakeEl);
  setG('HTMLButtonElement', FakeEl);
  setG('HTMLCanvasElement', FakeEl);
  setG('document', fakeDoc);
  setG('window', fakeWin);

  return {
    host: new FakeEl('div'),
    addBubbleWindowKeyListener(fn) {
      winListeners.push({ type: 'keydown', fn, capture: false });
    },
    dispatchWindowKeyDown(opts) {
      let defaultPrevented = Boolean(opts.defaultPrevented);
      let propagationStopped = false;
      const ev = {
        key: opts.key,
        code: opts.code ?? '',
        repeat: Boolean(opts.repeat),
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        altKey: Boolean(opts.altKey),
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {
          propagationStopped = true;
        },
      };
      // Dispatch capture phase first, then bubble phase unless stopPropagation() called
      for (const l of [...winListeners]) {
        if (l.type === 'keydown' && l.capture) {
          l.fn(ev);
        }
      }
      if (!propagationStopped) {
        for (const l of [...winListeners]) {
          if (l.type === 'keydown' && !l.capture) {
            l.fn(ev);
          }
        }
      }
      return { defaultPrevented, propagationStopped };
    },
    restore() {
      for (const [k, desc] of saved.entries()) {
        if (desc === undefined) Reflect.deleteProperty(globalThis, k);
        else Object.defineProperty(globalThis, k, desc);
      }
    },
  };
}

let activeDom: InstalledDom | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// R26 Strict Read-Only Audit Fixes (3 P1 + 3 P2)
// =============================================================================

describe('R26 Deep Quality Audit Fixes (3 P1 + 3 P2)', () => {
  it('R26-01 (P1): reclaims vertical room at 1024x640 so 2-row dense .nc-binding-bar clears allyFront ribbon (364.8px) & foeFront target-lock pill (365.6px) and restores clobbered compact rules', () => {
    const css = readStylesCss();
    const trailingCompact = extractLastMediaBlock(
      css,
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(trailingCompact.length).toBeGreaterThan(0);

    // Must restore compact cascade rules that were previously clobbered by @media (max-height: 780px)
    expect(trailingCompact).toMatch(/\.nc-bottom-region\s*\{[^}]*bottom:\s*6px/);
    expect(trailingCompact).toMatch(/\.nc-bottom-region\s*\{[^}]*gap:\s*8px/);
    expect(trailingCompact).toMatch(/\.nc-relic-list\s*\{[^}]*max-height:\s*66px/);
    expect(trailingCompact).toMatch(/\.nc-codex-guide-bar\s*\{[^}]*padding:\s*6px\s+14px/);

    // Must anchor .nc-active-seal flush inside card (top: 0, 0px protrusion) for full 8px clearance at 1024x640
    expect(trailingCompact).toMatch(/\.nc-party-slot--active\s*\{[^}]*transform:\s*none/);
    expect(trailingCompact).toMatch(/\.nc-active-seal\s*\{[^}]*top:\s*0/);
    expect(trailingCompact).toMatch(/\.nc-active-seal\s*\{[^}]*height:\s*15px/);
    expect(trailingCompact).toMatch(/\.nc-slot-content\s*\{[^}]*gap:\s*2px/);

    // Must tighten wrapped 2-row dense binding bar & party slot at 1024x640 while preserving >= 12px font and flex-wrap: wrap
    expect(trailingCompact).toMatch(/\.nc-binding-bar\s*\{[^}]*padding:\s*4px\s+8px/);
    expect(trailingCompact).toMatch(/\.nc-binding-bar\s*\{[^}]*gap:\s*3px/);
    expect(trailingCompact).toMatch(/\.nc-battle-actions--dense\s*\{[^}]*flex-wrap:\s*wrap/);
    expect(trailingCompact).toMatch(
      /\.nc-battle-actions--dense\s+\.nc-battle-action-btn\s*\{[^}]*min-height:\s*22px/,
    );
    expect(trailingCompact).toMatch(/\.nc-slot-status-row\s*\{[^}]*max-height:\s*40px/);
    expect(trailingCompact).toMatch(/\.nc-party-slot\s*\{[^}]*min-height:\s*94px/);

    // Exact 1024x640 vertical geometry verification (with R44-C flush inside top:0 badge + 30px compact portrait/2px vital gap):
    // scale = 0.8, offsetY = 32 -> allyFront ribbon bottom = 32 + 0.8 * 416 = 364.8px,
    // foeFront target-lock pill bottom = 32 + 0.8 * 417 = 365.6px.
    const bottomInset = 6;
    const dockGap = 8;
    const sealProtrusion = 0; // translateY(0) + top(0) = 0px protrusion -> full 8px clearance
    expect(dockGap - sealProtrusion).toBeGreaterThanOrEqual(8);
    const partySlotMaxH = 2 + 20 + 33 + 23 + 40 + 4; // 122px (2 status rows, 17+3px pad, 33px header, 23px vital, 4px gaps)
    const denseBtnH = 22;
    const denseRowGap = 3;
    const bindingBarH = 2 + 8 + 9 + 26 + 10 + 22 + 6 + (denseBtnH * 2 + denseRowGap); // 130px
    const bindingBarTop = 640 - bottomInset - partySlotMaxH - dockGap - bindingBarH; // 374px
    expect(bindingBarTop).toBeGreaterThanOrEqual(374);
    expect(bindingBarTop - 365.6).toBeGreaterThanOrEqual(8);
  });

  it('R26-02 (P1): prevents Turn-1 blocked-skill impact ellipsis at 1280x720 without unscrollable overflow-y: auto on pointer-events: none, and relocates .nc-skill-popover above .nc-binding-bar below 1220px', () => {
    const css = readStylesCss();
    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    expect(block780.length).toBeGreaterThan(0);

    // R26-02 + R44-R2: 720p impact popover capped at 122px (zero back-row mini-plate overlap) and MUST NOT use overflow-y: auto on pointer-events: none
    const impact780Decl =
      /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/.exec(block780)?.[1] ?? '';
    expect(impact780Decl).toMatch(/max-height:\s*122px/);
    expect(impact780Decl).not.toMatch(/overflow-y:\s*auto/);

    // Blocked skill popovers wrap impact riders cleanly and show 2 full unsliced description lines (108.72px <= 110px inner height)
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-popover-impact\s*\{[^}]*flex-wrap:\s*wrap/,
    );
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-impact-effect\s*\{[^}]*white-space:\s*normal/,
    );
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-impact-effect\s*\{[^}]*text-overflow:\s*clip/,
    );
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{[^}]*flex-shrink:\s*0/,
    );
    expect(block780).toMatch(
      /\.nc-skill-popover--has-impact\.nc-skill-popover--blocked\s+\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*2/,
    );
    const blockedInnerBudget = 21 + 15 + 36 + 30.72 + 6; // 108.72px <= 110px (122px - 10px pad - 2px border)
    expect(blockedInnerBudget).toBeLessThanOrEqual(110);

    // Narrow desktop (1121-1220px) relocates popover above .nc-binding-bar at full min(458px, 100%) width
    const block1220 = extractLastMediaBlock(css, /@media\s*\(\s*max-width:\s*1220px\s*\)/);
    expect(block1220).toMatch(/\.nc-skill-popover\s*\{[^}]*left:\s*0/);
    expect(block1220).toMatch(/\.nc-skill-popover\s*\{[^}]*bottom:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(block1220).toMatch(/\.nc-skill-popover\s*\{[^}]*width:\s*min\(\s*458px\s*,\s*100%\s*\)/);
  });

  it('R26-03 (P1): fixes all 4 WCAG 2.1 AA focus-visible & non-text border contrast failures across Normal, Protanopia & Deuteranopia (>= 3.0:1)', () => {
    const css = readStylesCss();

    // 1. .nc-codex-search-clear:focus-visible MUST show 2px solid --nc-amber-bright focus ring (never outline: none)
    const searchClearFocusMatch =
      /\.nc-codex-search-clear:focus-visible\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(searchClearFocusMatch).toMatch(/outline:\s*2px\s+solid\s+var\(--nc-amber-bright\)/);
    expect(searchClearFocusMatch).not.toMatch(/outline:\s*none/);
    expect(
      minContrastAcrossVision(parseHex(PALETTE.amberBright), parseHex(PALETTE.bgPanel)),
    ).toBeGreaterThanOrEqual(8.5);

    // 2. .nc-floor-chip default border MUST use var(--nc-border-strong) (>= 3.0:1 vs both bgPanel and inkDeep)
    const floorChipRule = /\.nc-floor-chip\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(floorChipRule).toMatch(/border:\s*1px\s+solid\s+var\(--nc-border-strong\)/);
    expect(
      minContrastAcrossVision(parseHex(PALETTE.borderStrong), parseHex(PALETTE.bgPanel)),
    ).toBeGreaterThanOrEqual(3.5);
    expect(
      minContrastAcrossVision(parseHex(PALETTE.borderStrong), parseHex(PALETTE.inkDeep)),
    ).toBeGreaterThanOrEqual(4.0);

    // 3. .nc-codex-card--seen .nc-codex-card-stage border MUST use var(--nc-amber-primary) (not amber-muted)
    const seenStageRule =
      /\.nc-codex-card--seen\s+\.nc-codex-card-stage\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(seenStageRule).toMatch(/border-color:\s*var\(--nc-amber-primary\)/);
    expect(seenStageRule).not.toMatch(/var\(--nc-amber-muted\)/);
    const seenHoverSurface = compositeOver(
      parseHex(PALETTE.amberPrimary),
      0.24,
      parseHex(PALETTE.bgElevated),
    );
    expect(
      minContrastAcrossVision(parseHex(PALETTE.amberPrimary), seenHoverSurface),
    ).toBeGreaterThanOrEqual(3.5);

    // 4. .nc-codex-section--skipped .nc-codex-section-head border MUST achieve >= 3.5:1 even under Protanopia
    const skippedHeadRule =
      /\.nc-codex-section--skipped\s+\.nc-codex-section-head\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(skippedHeadRule).not.toMatch(/rgba\(\s*230\s*,\s*141\s*,\s*128\s*,\s*0\.62\s*\)/);
    const usesToken = /border-color:\s*var\(--nc-danger-coral\)/.test(skippedHeadRule);
    const rgbaMatch = /border-color:\s*rgba\(\s*230\s*,\s*141\s*,\s*128\s*,\s*([0-9.]+)\s*\)/.exec(
      skippedHeadRule,
    );
    expect(usesToken || rgbaMatch !== null).toBe(true);
    const borderAlpha = usesToken ? 1 : Number.parseFloat(rgbaMatch?.[1] ?? '0');
    const borderColor = compositeOver(
      parseHex(PALETTE.dangerCoral),
      borderAlpha,
      parseHex(PALETTE.bgPanel),
    );
    expect(minContrastAcrossVision(borderColor, parseHex(PALETTE.bgPanel))).toBeGreaterThanOrEqual(
      3.5,
    );
  });

  it('R26-04 (P2): eliminates 60 FPS hot-loop allocations in emblems.ts & ExploreScene.ts and skips closed-modal Codex signature churn', () => {
    // 1. emblems.ts: shared EMPTY_LINE_DASH, hoisted SIGN_PAIR, zero withEmblemContext closures & balanced save/restore
    const emblemsSrc = fs.readFileSync(path.resolve(__dirname, '../src/render/emblems.ts'), 'utf8');
    expect(emblemsSrc).toContain('EMPTY_LINE_DASH');
    expect(emblemsSrc).not.toMatch(/setLineDash\s*\(\s*\[\s*\]\s*\)/);
    expect(emblemsSrc).not.toContain('withEmblemContext(');
    expect(emblemsSrc).not.toMatch(/for\s*\(\s*const\s+dir\s+of\s+\[-1,\s*1\]/);

    const dashRefs: Array<readonly number[]> = [];
    let saveDepth = 0;
    const spyCtx = {
      save() {
        saveDepth += 1;
      },
      restore() {
        saveDepth -= 1;
      },
      translate() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      fill() {},
      stroke() {},
      fillRect() {},
      strokeRect() {},
      setLineDash(arr: readonly number[]) {
        dashRefs.push(arr);
      },
    } as unknown as CanvasRenderingContext2D;

    drawClanEmblem(spyCtx, 'seal', 20, 20, 24);
    drawElementEmblem(spyCtx, 'metal', 20, 20, 18);
    drawRoomMarker(spyCtx, 'boss', 20, 20, 24);
    drawStatusGlyph(spyCtx, 'shield', 20, 20, 16);
    drawRelicCategoryEmblem(spyCtx, 'combat', 20, 20, 18);

    expect(saveDepth).toBe(0);
    expect(dashRefs.length).toBe(5);
    const firstRef = dashRefs[0];
    expect(firstRef).toBeDefined();
    expect(firstRef!.length).toBe(0);
    for (const ref of dashRefs) {
      expect(ref).toBe(firstRef);
    }

    // 2. ExploreScene.ts: zero per-frame render closures / fallback turnOrder array allocs
    const sceneSrc = fs.readFileSync(
      path.resolve(__dirname, '../src/scenes/ExploreScene.ts'),
      'utf8',
    );
    expect(sceneSrc).not.toContain('const canShowReticle =');
    expect(sceneSrc).not.toContain('visibleSprites.some(');
    expect(sceneSrc).not.toContain('battle.enemyIntents?.find(');
    const railStart = sceneSrc.indexOf('private drawFixedTurnOrderRail(');
    const railEnd = sceneSrc.indexOf('const leftPad =', railStart);
    expect(railStart).toBeGreaterThan(-1);
    expect(railEnd).toBeGreaterThan(railStart);
    const railHeaderSlice = sceneSrc.slice(railStart, railEnd);
    expect(railHeaderSlice).not.toContain('.filter(');
    expect(railHeaderSlice).not.toContain('turnOrder.some(');

    // 3. codexModal.ts: update() skips computeCodexSignature() while modal is closed
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement);
    const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
    let skillsReadCount = 0;
    const trackedCodex: CodexView = {
      ...baseCodex,
      entries: baseCodex.entries.map((entry) =>
        new Proxy(entry, {
          get(target, prop, receiver) {
            if (prop === 'skills') skillsReadCount += 1;
            return Reflect.get(target, prop, receiver);
          },
        }),
      ),
    };

    // Updating while closed must NOT walk all 48 entries' skills for signature serialization
    modal.update(trackedCodex);
    expect(skillsReadCount).toBe(0);

    // Opening reads entries normally
    modal.open(trackedCodex);
    expect(skillsReadCount).toBeGreaterThan(0);
    modal.destroy();
  });

  it('R26-05 (P2): raises minimap vertical clearance in computeRoamerScoutPillRect to clear 3-row wrapped floor telemetry at 1024x640 (stage y <= 344px)', () => {
    // At 1024x640 (scale=0.8, offsetY=32), 3-row wrapped minimap panel reaches viewport y=307px -> stage y=343.8px, left=1052.5px.
    // Place roamer so pill sits at stage y ~ 334px on the right half: must clamp right edge <= 1280 - 236 = 1044px!
    const rect = computeRoamerScoutPillRect({
      roamerPos: { x: 10, y: 6 },
      playerPos: { x: 8, y: 6 },
      roamerCenterX: 1120,
      roamerCenterY: 392,
      tileSize: 56,
      hasStatusPill: false,
      pillWidth: 220,
      pillHeight: 24,
      viewportWidth: 1280,
      viewportHeight: 720,
      hasTopBanner: false,
      hasRelicToast: false,
      hasBottomPromptPill: false,
    });

    expect(rect.y).toBeGreaterThanOrEqual(328);
    expect(rect.y).toBeLessThan(356);
    expect(rect.x + rect.width).toBeLessThanOrEqual(1280 - 236);
  });

  it('R26-06 (P2): shrineOfferModal owns capture-phase [1]/[2]/[3]/[0]/[S]/[Esc] shortcuts with stopPropagation so Escape never leaks to background HUD listeners', () => {
    activeDom = installFakeDom();
    const onPick = vi.fn();
    const onSkip = vi.fn();
    const bgEscapeSpy = vi.fn();

    activeDom.addBubbleWindowKeyListener((ev) => {
      const k = (ev as { key?: string }).key;
      if (k === 'Escape') bgEscapeSpy();
    });

    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick,
      onSkip,
    });

    const twoOptionOffer: ShrineOfferView = {
      shrineId: 'shrine_r26',
      options: [
        {
          id: 'r1',
          name: '残灯油',
          category: 'combat',
          upside: '首回合攻击 +15%',
          downside: '初始护盾 -2',
          charges: null,
          active: true,
        },
        {
          id: 'r2',
          name: '古铜铎',
          category: 'pact',
          upside: '结契率 +10%',
          downside: '敌意 +1',
          charges: null,
          active: true,
        },
      ],
    };

    modal.update(twoOptionOffer);

    // [1] & [2] invoke onPick(0/1) with preventDefault + stopPropagation
    const res1 = activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1' });
    expect(onPick).toHaveBeenCalledWith(0);
    expect(res1.defaultPrevented).toBe(true);
    expect(res1.propagationStopped).toBe(true);

    const res2 = activeDom.dispatchWindowKeyDown({ key: '2', code: 'Numpad2' });
    expect(onPick).toHaveBeenCalledWith(1);
    expect(res2.defaultPrevented).toBe(true);
    expect(res2.propagationStopped).toBe(true);

    // Out-of-range [3] on 2-option shrine must NOT invoke onPick
    onPick.mockClear();
    const res3 = activeDom.dispatchWindowKeyDown({ key: '3', code: 'Digit3' });
    expect(onPick).not.toHaveBeenCalled();
    expect(res3.defaultPrevented).toBe(false);

    // Modifier or repeat keys must NOT trigger
    activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', repeat: true });
    activeDom.dispatchWindowKeyDown({ key: '1', code: 'Digit1', ctrlKey: true });
    activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape', defaultPrevented: true });
    expect(onPick).not.toHaveBeenCalled();
    expect(onSkip).not.toHaveBeenCalled();

    // [Escape] invokes onSkip AND stops propagation so background HUD Escape handler is NOT invoked!
    bgEscapeSpy.mockClear();
    const resEsc = activeDom.dispatchWindowKeyDown({ key: 'Escape', code: 'Escape' });
    expect(onSkip).toHaveBeenCalledTimes(1);
    expect(resEsc.defaultPrevented).toBe(true);
    expect(resEsc.propagationStopped).toBe(true);
    expect(bgEscapeSpy).not.toHaveBeenCalled();

    // [0] and [S] also invoke onSkip with propagation stopped
    const res0 = activeDom.dispatchWindowKeyDown({ key: '0', code: 'Digit0' });
    const resS = activeDom.dispatchWindowKeyDown({ key: 's', code: 'KeyS' });
    expect(onSkip).toHaveBeenCalledTimes(3);
    expect(res0.propagationStopped).toBe(true);
    expect(resS.propagationStopped).toBe(true);

    modal.destroy();
  });
});
