/**
 * Onboard 4-Category Audit (Batch 2) Strict RED -> GREEN Verification Suite:
 * - [ONB-AUD-6][P1]  r65-c CSS >=12px floor test must genuinely parse & assert font-size rules
 * - [ONB-AUD-7][P2]  r65-c liveAdapter latestEventLine checks must assert truthiness unconditionally
 * - [ONB-AUD-8][P1]  src/ui/hud.ts sparse/null-array guards (minimap cells, relics, party/affixes/statuses)
 * - [ONB-AUD-9][P1]  src/ui/baseCampView.ts safeMeta.boundSpeciesIds & rule.conditionLabel string guards
 * - [ONB-AUD-10][P1] src/ui/codexModal.ts sparse/null-array & lore string guards
 * - [ONB-AUD-12][P2] src/ui/vaultOfferModal.ts finite integer normalization (zero NaN/Infinity leaks)
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  createRun,
  type ContentPack,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import { buildBaseCampView } from '../src/ui/baseCampView';
import { mountCodexModal } from '../src/ui/codexModal';
import { hashMinimapCells, mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type {
  CodexEntryView,
  CodexView,
  MinimapCellView,
  RelicView,
  UiViewModel,
  UnitView,
  VaultPromptView,
} from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(WORKTREE_ROOT, relPath), 'utf8');
}

// =============================================================================
// Minimal Headless DOM + Canvas2D Harness
// =============================================================================

function createNoopCanvasCtx(
  fillRectLog?: Array<readonly [number, number, number, number]>,
): CanvasRenderingContext2D {
  const noop = (): void => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      globalCompositeOperation: 'source-over',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        if (prop === 'fillRect') {
          return (x: number, y: number, w: number, h: number) => {
            fillRectLog?.push([x, y, w, h]);
          };
        }
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        if (prop === 'getTransform') {
          return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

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
  public type = '';
  public title = '';
  public value = '';
  public placeholder = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 0;
  public clientHeight = 0;
  public scrollWidth = 0;
  public clientWidth = 0;
  public scrollLeft = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
  public readonly fillRectCalls: Array<readonly [number, number, number, number]> = [];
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

  public get parentElement(): FakeElement | null {
    return this.parentNode;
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
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public insertBefore<T extends FakeElement>(newNode: T, refNode: FakeElement | null): T {
    if (newNode.parentNode !== null) newNode.parentNode.removeChild(newNode);
    newNode.parentNode = this;
    if (refNode === null) {
      this.children.push(newNode);
      return newNode;
    }
    const idx = this.children.indexOf(refNode);
    if (idx < 0) {
      this.children.push(newNode);
    } else {
      this.children.splice(idx, 0, newNode);
    }
    return newNode;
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
    capture?: boolean,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture?: boolean,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatchEvent(partial: {
    readonly type: string;
    readonly target?: FakeElement;
    readonly relatedTarget?: FakeElement | null;
  }): void {
    const ev = {
      type: partial.type,
      target: partial.target ?? this,
      relatedTarget: partial.relatedTarget ?? null,
      currentTarget: this,
      defaultPrevented: false,
      preventDefault() {
        this.defaultPrevented = true;
      },
      stopPropagation() {},
      stopImmediatePropagation() {},
    };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === partial.type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentNode;
    }
  }

  public click(): void {
    this.dispatchEvent({ type: 'click', target: this });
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
    if (sel === '[data-slot-index]') return this.dataset.slotIndex !== undefined;
    if (sel === 'button[data-relic-id]') {
      return this.tagName === 'BUTTON' && this.dataset.relicId !== undefined;
    }
    if (sel === 'button[data-synergy-tag]') {
      return this.tagName === 'BUTTON' && this.dataset.synergyTag !== undefined;
    }
    if (sel === 'button[data-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.speciesId !== undefined;
    }
    if (sel === 'button[data-slot-index]') {
      return this.tagName === 'BUTTON' && this.dataset.slotIndex !== undefined;
    }
    if (sel === 'button[data-filter-kind]') {
      return this.tagName === 'BUTTON' && this.dataset.filterKind !== undefined;
    }
    if (sel === 'button[data-skip-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.skipSpeciesId !== undefined;
    }
    if (sel === 'button[data-reset-filters]') {
      return this.tagName === 'BUTTON' && this.dataset.resetFilters !== undefined;
    }
    if (sel === 'button[data-toggle-undiscovered]') {
      return this.tagName === 'BUTTON' && this.dataset.toggleUndiscovered !== undefined;
    }
    if (sel.startsWith('.')) return this.classList.contains(sel.slice(1));
    return this.tagName === sel.toUpperCase();
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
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

  public getBoundingClientRect(): {
    top: number;
    left: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return { top: 0, left: 0, right: 120, bottom: 40, width: 120, height: 40 };
  }

  public getClientRects(): readonly { readonly width: number; readonly height: number }[] {
    return this.hidden ? [] : [{ width: 120, height: 40 }];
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

  public getContext(kind: string): CanvasRenderingContext2D | null {
    if (this.tagName === 'CANVAS' && kind === '2d') {
      return createNoopCanvasCtx(this.fillRectCalls);
    }
    return null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
  'HTMLInputElement',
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
  const docListeners: ListenerEntry[] = [];

  const doc = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return new FakeElement(tag);
    },
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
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
    devicePixelRatio: 1,
    matchMedia: () => ({
      matches: false,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture = false): void {
      const cap = Boolean(capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLInputElement', { value: FakeElement, configurable: true, writable: true });

  return {
    host,
    restore(): void {
      activeHost = null;
      activeDoc = null;
      for (const key of DOM_KEYS) {
        const desc = saved.get(key);
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// 1. [ONB-AUD-6] & [ONB-AUD-7] Weakened Test Hardening Verification
// =============================================================================

function collectCssFloorAndRedlineViolations(css: string): readonly string[] {
  const violations: string[] = [];
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const validTokens = new Set<string>();

  for (const m of cssNoComments.matchAll(
    /(?:^|[;{])\s*(--nc-fs-[a-z0-9-]+)\s*:\s*([^;}\r\n]+)/gi,
  )) {
    const token = m[1]!;
    const rawVal = m[2]!.replace(/\s*!important\s*$/i, '').trim();
    const lit = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(rawVal);
    if (!lit) {
      violations.push(`non-px/rem token ${token}: ${rawVal}`);
      continue;
    }
    const num = Number(lit[1]);
    const unit = lit[2]!.toLowerCase();
    if ((unit === 'px' && num < 12) || (unit === 'rem' && num < 0.75)) {
      violations.push(`sub-floor token ${token}: ${rawVal}`);
      continue;
    }
    validTokens.add(token);
  }

  const checkSizeExpr = (expr: string, label: string): void => {
    const val = expr.replace(/\s*!important\s*$/i, '').trim();
    const lit = /^([0-9]*\.?[0-9]+)(px|rem)$/i.exec(val);
    if (lit) {
      const num = Number(lit[1]);
      const unit = lit[2]!.toLowerCase();
      if ((unit === 'px' && num < 12) || (unit === 'rem' && num < 0.75)) {
        violations.push(`sub-floor ${label}: ${val}`);
      }
      return;
    }
    const varM = /^var\(\s*(--[a-z0-9-]+)(?:\s*,\s*([0-9]*\.?[0-9]+)(px|rem))?\s*\)$/i.exec(val);
    if (!varM) {
      violations.push(`unsupported ${label}: ${val}`);
      return;
    }
    if (!validTokens.has(varM[1]!)) {
      violations.push(`unchecked token in ${label}: ${val}`);
    }
    if (varM[2] && varM[3]) {
      const num = Number(varM[2]);
      const unit = varM[3].toLowerCase();
      if ((unit === 'px' && num < 12) || (unit === 'rem' && num < 0.75)) {
        violations.push(`sub-floor fallback in ${label}: ${val}`);
      }
    }
  };

  for (const m of cssNoComments.matchAll(/(?:^|[;{])\s*font-size\s*:\s*([^;}\r\n]+)/gi)) {
    checkSizeExpr(m[1]!, 'font-size');
  }

  const fontPrefixRe =
    /^(?:normal|italic|oblique|small-caps|bold|bolder|lighter|[1-9]\d{0,2}|1000|ultra-condensed|extra-condensed|condensed|semi-condensed|semi-expanded|expanded|extra-expanded|ultra-expanded)$/i;
  for (const m of cssNoComments.matchAll(/(?:^|[;{])\s*font\s*:\s*([^;}\r\n]+)/gi)) {
    const rawVal = m[1]!.replace(/\s*!important\s*$/i, '').trim();
    if (/^(?:inherit|initial|unset|revert|revert-layer)$/i.test(rawVal)) {
      continue;
    }
    const tokens =
      rawVal.match(/(?:var\([^)]*\)|calc\([^)]*\)|clamp\([^)]*\)|"[^"]*"|'[^']*'|\S+)/gi) ?? [];
    let idx = 0;
    while (idx < tokens.length && fontPrefixRe.test(tokens[idx]!)) {
      idx += 1;
    }
    const sizeToken = (tokens[idx] ?? '').split('/')[0] ?? '';
    checkSizeExpr(sizeToken, 'font shorthand');
  }

  for (const m of cssNoComments.matchAll(
    /#(?:000(?:[0f])?|fff(?:[0f])?|000000(?:ff)?|ffffff(?:ff)?)\b/gi,
  )) {
    violations.push(`pure black/white hex: ${m[0]}`);
  }

  for (const m of cssNoComments.matchAll(/\bblur\s*\(/gi)) {
    violations.push(`forbidden blur(): ${m[0]}`);
  }

  return violations;
}

describe('ONB-AUD-6 / ONB-AUD-7: r65-c weakened assertion hardening', () => {
  it('[ONB-AUD-6 / #11] behaviorally validates CSS >=12px floor, font shorthand, @media --nc-fs-* tokens, pure black/white hex, and blur() on src/ui/styles.css', () => {
    // 1. Real src/ui/styles.css passes every strict CSS redline check with 0 violations
    const css = readWorkspaceFile('src/ui/styles.css');
    expect(collectCssFloorAndRedlineViolations(css)).toEqual([]);

    // 2. Behavioral negative checks prove each bypass vector is actively rejected
    expect(
      collectCssFloorAndRedlineViolations('.a { font: 600 10px/1.2 sans-serif; }').length,
    ).toBeGreaterThan(0);
    expect(
      collectCssFloorAndRedlineViolations(
        ':root { --nc-fs-xs: 12px; } @media (max-width: 900px) { :root { --nc-fs-xs: 0.6em; } }',
      ).length,
    ).toBeGreaterThan(0);
    expect(
      collectCssFloorAndRedlineViolations(
        ':root { --nc-fs-xs: 12px; } @media (max-width: 900px) { :root { --nc-fs-xs: 10px; } }',
      ).length,
    ).toBeGreaterThan(0);
    for (const hex of ['#000', '#fff', '#0000', '#ffff', '#000000', '#ffffff', '#000000ff', '#ffffffff']) {
      expect(
        collectCssFloorAndRedlineViolations(`.a { color: ${hex}; }`).length,
        `expected ${hex} rejected`,
      ).toBeGreaterThan(0);
    }
    expect(
      collectCssFloorAndRedlineViolations('.a { filter: blur(4px); }').length,
    ).toBeGreaterThan(0);
    expect(
      collectCssFloorAndRedlineViolations('.a { backdrop-filter: saturate(1.1) blur (6px); }').length,
    ).toBeGreaterThan(0);
  });

  it('[ONB-AUD-7] r65-c liveAdapter test asserts exploreVm.latestEventLine and protoVm.latestEventLine unconditionally', () => {
    const testSrc = readWorkspaceFile('tests/r65-c-defensive-and-ux-polish.test.ts');
    expect(testSrc).not.toMatch(/if\s*\(\s*exploreVm\.latestEventLine\s*\)/);
    expect(testSrc).not.toMatch(/if\s*\(\s*protoVm\.latestEventLine\s*\)/);
    expect(testSrc).toContain('expect(exploreVm.latestEventLine).toBeTruthy()');
    expect(testSrc).toContain('expect(protoVm.latestEventLine).toBeTruthy()');

    // Confirm both runtime cases genuinely produce non-empty latestEventLine values
    const freshRun = createRun(102, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });
    const exploreVm = projectRunStateToViewModel(
      { ...freshRun, codex: null as unknown as RunState['codex'] },
      { content: CONTENT_PACK },
    );
    expect(exploreVm.latestEventLine).toBeTruthy();

    const protoSpecies: SpeciesDef = {
      ...CONTENT_PACK.species[0]!,
      id: 'proto_test_beast',
      name: '异相兽',
      clan: 'toString' as unknown as SpeciesDef['clan'],
      element: 'constructor' as unknown as SpeciesDef['element'],
    };
    const protoPack: ContentPack = { ...CONTENT_PACK, species: [protoSpecies] };
    const protoRun: RunState = {
      ...freshRun,
      codex: { entries: {}, pactedSpeciesCount: 0, totalSpeciesCount: 1, globalBonusBp: 0 },
      lastEvents: [
        { type: 'move_blocked', dir: 'toString' as unknown as 'up', pos: { x: 1, y: 1 } },
      ],
    };
    const protoVm = projectRunStateToViewModel(protoRun, { content: protoPack });
    expect(protoVm.latestEventLine).toBeTruthy();
  });
});

// =============================================================================
// 2. [ONB-AUD-8] src/ui/hud.ts Sparse-Array & Non-Array Crash Guards
// =============================================================================

describe('ONB-AUD-8: hud.ts sparse/null-array guards (minimap, relics, party/affixes/statuses)', () => {
  it('tolerates null elements and non-array dungeon.cells across renderMinimap, hashMinimapCells, and legend scanners', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const makeCell = (x: number, y: number, marker: MinimapCellView['marker']): MinimapCellView => ({
        x,
        y,
        walkable: true,
        fog: 'visible',
        marker,
        hasLantern: true,
      });

      const sparseCells = [
        null,
        undefined,
        makeCell(1, 1, 'vault'),
        makeCell(2, 1, 'trap'),
        makeCell(3, 1, 'altar'),
        makeCell(4, 1, 'elite'),
        makeCell(5, 1, 'secret'),
      ] as unknown as readonly MinimapCellView[];

      expect(() => hashMinimapCells(null as unknown as readonly MinimapCellView[])).not.toThrow();
      expect(() => hashMinimapCells(sparseCells)).not.toThrow();

      // Sparse [null, undefined, validCell] dungeon.cells in explore phase
      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: {
            ...baseExplore.dungeon,
            width: 8,
            height: 8,
            cells: sparseCells,
          },
        }),
      ).not.toThrow();

      // Verify legend scanners processed past leading null/undefined holes
      const legendEl = activeDom.host.findByClass('nc-minimap-legend');
      expect(legendEl).not.toBeNull();
      expect(legendEl!.classList.contains('nc-minimap-legend--dense')).toBe(true);
      const visibleLegendItems = legendEl!.findAll(
        (el) => el.classList.contains('nc-legend-item') && !el.hidden,
      );
      expect(visibleLegendItems.length).toBeGreaterThanOrEqual(11);
      for (const marker of ['vault', 'trap', 'altar', 'elite', 'secret'] as const) {
        const markerItem = legendEl!.findAll((el) => el.dataset.legendMarker === marker)[0];
        expect(markerItem, `legend marker ${marker} missing`).toBeDefined();
        expect(markerItem!.hidden, `legend marker ${marker} should be visible`).toBe(false);
      }

      // Non-array dungeon.cells
      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: {
            ...baseExplore.dungeon,
            cells: null as unknown as readonly MinimapCellView[],
          },
        }),
      ).not.toThrow();
      expect(legendEl!.classList.contains('nc-minimap-legend--dense')).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('tolerates sparse/null elements and non-array vm.relics & relic.synergyTags across renderRelics, signature, and popover', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const validRelic: RelicView = {
        id: 'relic_sparse_guard',
        name: '青铜灯芯',
        category: 'dungeon',
        upside: '探索视野 +1',
        downside: '敌意增幅 +1',
        charges: 2,
        active: true,
        synergyTags: [
          null as unknown as NonNullable<RelicView['synergyTags']>[number],
          undefined as unknown as NonNullable<RelicView['synergyTags']>[number],
          { tag: 'echo', label: '回声' },
        ],
      };

      const sparseRelics = [
        null,
        undefined,
        validRelic,
      ] as unknown as readonly RelicView[];

      expect(() =>
        hud.update({
          ...baseExplore,
          relics: sparseRelics,
        }),
      ).not.toThrow();

      const countEl = activeDom.host.findByClass('nc-relic-count');
      expect(countEl?.textContent).toBe('1 件');

      // Clicking valid relic button triggers syncRelicPopover() against currentRelics
      const relicBtn = activeDom.host.findAll((el) => el.dataset.relicId === 'relic_sparse_guard')[0];
      expect(relicBtn).toBeDefined();
      expect(relicBtn!.getAttribute('aria-label')).toContain('共鸣：回声');
      expect(() => relicBtn!.click()).not.toThrow();

      const popName = activeDom.host.findByClass('nc-relic-pop-name');
      expect(popName?.textContent).toBe('青铜灯芯');

      // Non-array vm.relics
      expect(() =>
        hud.update({
          ...baseExplore,
          relics: null as unknown as readonly RelicView[],
        }),
      ).not.toThrow();
      expect(countEl?.textContent).toBe('0 件 · 探古坛');
    } finally {
      hud.destroy();
    }
  });

  it('tolerates sparse/null elements and non-array vm.party, unit.affixes, and unit.statuses across slot sync & affix popover', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const templateUnit = baseBattle.party[0]!;

      const sparseUnit: UnitView = {
        ...templateUnit,
        instanceId: 'sparse_unit_1',
        name: '残影兽',
        hp: 42,
        maxHp: 60,
        affixes: [
          null as unknown as UnitView['affixes'][number],
          undefined as unknown as UnitView['affixes'][number],
          {
            id: 'affix_keen',
            name: '锐爪',
            polarity: 'positive',
            summary: '攻击 +12%',
          },
        ],
        statuses: [
          null as unknown as NonNullable<UnitView['statuses']>[number],
          undefined as unknown as NonNullable<UnitView['statuses']>[number],
          {
            id: 'corrode',
            shortLabel: '蚀',
            stacks: 2,
            duration: 2,
            tone: 'corrode',
          },
        ],
      };

      const nonArrayUnit: UnitView = {
        ...templateUnit,
        instanceId: 'non_array_unit_2',
        name: '幽苔兽',
        isActive: false,
        affixes: null as unknown as UnitView['affixes'],
        statuses: null as unknown as UnitView['statuses'],
      };

      const sparseParty = [
        null,
        sparseUnit,
        nonArrayUnit,
      ] as unknown as readonly UnitView[];

      expect(() =>
        hud.update({
          ...baseBattle,
          party: sparseParty,
        }),
      ).not.toThrow();

      // Trigger syncPartyAffixPopover on slot index 1 (sparseUnit with [null, undefined, validAffix])
      const slot1Wrap = activeDom.host.findAll((el) => el.dataset.slotIndex === '1')[0];
      expect(slot1Wrap).toBeDefined();
      expect(() => slot1Wrap!.dispatchEvent({ type: 'mouseover', target: slot1Wrap! })).not.toThrow();

      const popCount = activeDom.host.findByClass('nc-party-affix-pop-count');
      expect(popCount?.textContent).toBe('共 1 条词条');
      const popList = activeDom.host.findByClass('nc-party-affix-pop-list');
      expect(popList?.textContent).toContain('锐爪');
      expect(slot1Wrap!.textContent).toContain('蚀');

      // Non-array vm.party
      expect(() =>
        hud.update({
          ...baseBattle,
          party: null as unknown as UiViewModel['party'],
        }),
      ).not.toThrow();
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 3. [ONB-AUD-9] src/ui/baseCampView.ts safeMeta & conditionLabel Guards
// =============================================================================

describe('ONB-AUD-9: baseCampView.ts safeMeta.boundSpeciesIds & rule.conditionLabel guards', () => {
  it('tolerates rule.conditionLabel null/undefined on both locked and unlocked starters without throwing', () => {
    const unlockedId = 'echo_eave';
    const lockedSpecies = CONTENT_PACK.species.find(
      (s) => s.id !== 'echo_eave' && s.id !== 'corrode_moss' && s.id !== 'ember_candle',
    )!;

    const view = buildBaseCampView({
      content: CONTENT_PACK,
      meta: null as unknown as Parameters<typeof buildBaseCampView>[0]['meta'],
      starterUnlockRules: [
        {
          speciesId: unlockedId,
          conditionLabel: null as unknown as string,
        },
        {
          speciesId: lockedSpecies.id,
          conditionLabel: undefined as unknown as string,
        },
      ],
    });

    const unlockedOpt = view.starters.find((s) => s.speciesId === unlockedId);
    const lockedOpt = view.starters.find((s) => s.speciesId === lockedSpecies.id);
    expect(unlockedOpt?.unlockConditionLabel.length).toBeGreaterThan(0);
    expect(lockedOpt?.unlockConditionLabel.length).toBeGreaterThan(0);
  });

  it('guards resolveBaseCampCodexMetrics boundSpeciesIds access through safeMeta instead of raw meta', () => {
    const src = readWorkspaceFile('src/ui/baseCampView.ts');
    const fnStart = src.indexOf('function resolveBaseCampCodexMetrics(');
    const fnEnd = src.indexOf('function safeNonNegInt(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const body = src.slice(fnStart, fnEnd);

    expect(body).not.toContain('meta.boundSpeciesIds');
    expect(body).toContain('safeMeta !== null && Array.isArray(safeMeta.boundSpeciesIds)');
  });
});

// =============================================================================
// 4. [ONB-AUD-10] src/ui/codexModal.ts Sparse-Array & Lore String Guards
// =============================================================================

describe('ONB-AUD-10: codexModal.ts sparse/null-array & lore string guards', () => {
  it('tolerates null/non-array codex.entries, sparse skills/signatureAffixes, and non-string lore across open/filter/search/detail', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      const sampleEntry = baseCodex.entries.find((e) => e.discovered || e.boundCount > 0) ?? baseCodex.entries[0]!;

      // 1. Non-array codex.entries
      expect(() =>
        modal.open({
          ...baseCodex,
          entries: null as unknown as CodexView['entries'],
        }),
      ).not.toThrow();

      // 2. Sparse entries + sparse skills + sparse signatureAffixes + null lore
      const malformedSparseEntry: CodexEntryView = {
        ...sampleEntry,
        speciesId: 'sparse_codex_beast',
        name: '稀疏测试兽',
        discovered: true,
        boundCount: 1,
        lore: null as unknown as string,
        skills: [
          null as unknown as NonNullable<CodexEntryView['skills']>[number],
          undefined as unknown as NonNullable<CodexEntryView['skills']>[number],
          {
            id: 'probe_weakness',
            name: '探隙',
            trigger: 'active',
            description: '施加虚弱，便于结契。',
          },
        ],
        signatureAffixes: [
          null as unknown as CodexEntryView['signatureAffixes'][number],
          undefined as unknown as CodexEntryView['signatureAffixes'][number],
          {
            id: 'affix_echo_mark',
            name: '余响印',
            polarity: 'positive',
            summary: '回声层数 +1',
          },
        ],
      };

      const nonArrayFieldsEntry: CodexEntryView = {
        ...sampleEntry,
        speciesId: 'non_array_codex_beast',
        name: '空数组测试兽',
        discovered: true,
        boundCount: 0,
        lore: undefined as unknown as string,
        skills: null as unknown as CodexEntryView['skills'],
        signatureAffixes: null as unknown as CodexEntryView['signatureAffixes'],
        floors: null as unknown as CodexEntryView['floors'],
      };

      expect(() =>
        modal.update({
          ...baseCodex,
          entries: [
            null,
            undefined,
            malformedSparseEntry,
            nonArrayFieldsEntry,
          ] as unknown as CodexView['entries'],
        }),
      ).not.toThrow();

      // Exercise entryHasWeaknessSkill via weakness filter chip
      const weaknessChip = activeDom.host.findAll(
        (el) => el.dataset.filterKind === 'weakness',
      )[0];
      expect(weaknessChip).toBeDefined();
      expect(() => weaknessChip!.click()).not.toThrow();

      // Exercise entryMatchesSearchQuery via search input
      const searchInput = activeDom.host.findByClass('nc-codex-search-input');
      expect(searchInput).not.toBeNull();
      searchInput!.value = '探隙';
      expect(() => searchInput!.dispatchEvent({ type: 'input', target: searchInput! })).not.toThrow();

      const cards = activeDom.host.findAll((el) => el.classList.contains('nc-codex-card'));
      expect(cards.length).toBe(1);
      expect(cards[0]!.dataset.speciesId).toBe('sparse_codex_beast');
      expect(() => cards[0]!.click()).not.toThrow();
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane');
      expect(detailPane).not.toBeNull();
      expect(detailPane!.textContent).toContain('探隙');
      expect(detailPane!.textContent).toContain('余响印');

      // Also exercise renderDetail on nonArrayFieldsEntry (undefined lore, null skills/signatureAffixes)
      searchInput!.value = '';
      expect(() => searchInput!.dispatchEvent({ type: 'input', target: searchInput! })).not.toThrow();
      expect(() => weaknessChip!.click()).not.toThrow();
      const nonArrayCard = activeDom.host.findAll(
        (el) => el.dataset.speciesId === 'non_array_codex_beast',
      )[0];
      expect(nonArrayCard).toBeDefined();
      expect(() => nonArrayCard!.click()).not.toThrow();
      expect(detailPane!.textContent).toContain('空数组测试兽');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 5. [ONB-AUD-12] src/ui/vaultOfferModal.ts NaN / Infinity Normalization
// =============================================================================

describe('ONB-AUD-12: vaultOfferModal.ts finite integer normalization', () => {
  it('never leaks NaN or Infinity into title, meta, upside, or downside copy across active & calm vault prompts', () => {
    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      const nanActivePrompt: VaultPromptView = {
        vaultId: 'vault_nan_active',
        floor: Number.NaN,
        floorHostility: Number.NaN,
        plunderHostilityAfter: Number.NaN,
        alertRadius: Number.NaN,
        nearbyAlertableCount: 2,
        hasUnownedHighTierRelic: false,
        hasUnownedCommonRelic: false,
        plunderFallbackTotalHeal: Number.POSITIVE_INFINITY,
        skimFallbackHeal: Number.NaN,
      };

      modal.update(nanActivePrompt);
      const activeText = activeDom.host.textContent;
      expect(activeText).not.toContain('NaN');
      expect(activeText).not.toContain('Infinity');
      expect(activeDom.host.findByClass('nc-vault-title')?.textContent).toBe('第 1 层 · 藏器宝库');
      expect(activeDom.host.findByClass('nc-vault-meta')?.textContent).toContain(
        '本层敌意 0 · 惊动直距 0 格（步距上限 4 格） · 附近可惊动非首领异兽 2 只',
      );
      expect(
        activeDom.host.findByClass('nc-vault-option--plunder')?.findByClass('nc-vault-downside')
          ?.textContent,
      ).toContain('且本层敌意维持 0');

      const infCalmPrompt: VaultPromptView = {
        vaultId: 'vault_inf_calm',
        floor: Number.POSITIVE_INFINITY,
        floorHostility: Number.NEGATIVE_INFINITY,
        plunderHostilityAfter: Number.POSITIVE_INFINITY,
        alertRadius: Number.POSITIVE_INFINITY,
        nearbyAlertableCount: 0,
        hasUnownedHighTierRelic: true,
        hasUnownedCommonRelic: true,
        plunderFallbackTotalHeal: Number.NaN,
        skimFallbackHeal: Number.POSITIVE_INFINITY,
      };

      modal.update(infCalmPrompt);
      const calmText = activeDom.host.textContent;
      expect(calmText).not.toContain('NaN');
      expect(calmText).not.toContain('Infinity');
      expect(activeDom.host.findByClass('nc-vault-title')?.textContent).toBe('第 1 层 · 藏器宝库');
      expect(activeDom.host.findByClass('nc-vault-meta')?.textContent).toContain('本层敌意 0');

      // Undefined prompt closes cleanly without throwing
      expect(() => modal.update(undefined as unknown as VaultPromptView | null)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 6. Deep Adversarial Audit (c7395be7) Branch 2: #4(B), #5, #6, #7
// =============================================================================

describe('Audit c7395be7 #4(B): explore coachStrip suppressed during blocking explore modals', () => {
  it('hides coachStrip and removes nc-hud--explore-coach-open when an explore blocking modal is open, while keeping battle onboarding intact', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const exploreOnboarding: NonNullable<UiViewModel['onboarding']> = {
        mode: 'explore',
        stepTag: '初夜指引',
        text: '先寻遗物古坛或异兽交锋，收集本层线索。',
      };
      const battleOnboarding: NonNullable<UiViewModel['onboarding']> = {
        mode: 'battle_pact',
        stepTag: '结契时机',
        text: '先施加虚弱再按 [P] 结契。',
        highlightAction: 'pact',
      };

      const root = activeDom.host.findByClass('nc-hud')!;
      const coachStrip = activeDom.host.findByClass('nc-coach-strip')!;
      expect(root).not.toBeNull();
      expect(coachStrip).not.toBeNull();

      // Baseline: Floor 1 explore onboarding with NO blocking modal shows coachStrip & class
      hud.update({
        ...baseExplore,
        onboarding: exploreOnboarding,
        shrineOffer: null,
        sanctuaryPrompt: null,
        pendingVault: null,
        altarOffer: null,
        eliteTrialOffer: null,
      });
      expect(coachStrip.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--explore-coach-open')).toBe(true);

      // Each of the 5 blocking explore modals must suppress explore-mode coachStrip & root class
      const blockingModalPatches: Array<readonly [string, Partial<UiViewModel>]> = [
        ['shrineOffer', { shrineOffer: { shrineId: 'shrine_1', choices: [] } as unknown as UiViewModel['shrineOffer'] }],
        ['sanctuaryPrompt', { sanctuaryPrompt: { sanctuaryId: 'sanc_1' } as unknown as UiViewModel['sanctuaryPrompt'] }],
        ['pendingVault', { pendingVault: { vaultId: 'vault_1' } as unknown as UiViewModel['pendingVault'] }],
        ['altarOffer', { altarOffer: { altarId: 'altar_1' } as unknown as UiViewModel['altarOffer'] }],
        ['eliteTrialOffer', { eliteTrialOffer: { trialId: 'trial_1' } as unknown as UiViewModel['eliteTrialOffer'] }],
      ];

      for (const [label, patch] of blockingModalPatches) {
        hud.update({
          ...baseExplore,
          onboarding: exploreOnboarding,
          shrineOffer: null,
          sanctuaryPrompt: null,
          pendingVault: null,
          altarOffer: null,
          eliteTrialOffer: null,
          ...patch,
        });
        expect(coachStrip.hidden, `${label} should hide explore coachStrip`).toBe(true);
        expect(
          root.classList.contains('nc-hud--explore-coach-open'),
          `${label} should remove nc-hud--explore-coach-open from root`,
        ).toBe(false);
      }

      // Closing the blocking modal restores explore coachStrip & root class
      hud.update({
        ...baseExplore,
        onboarding: exploreOnboarding,
        shrineOffer: null,
        sanctuaryPrompt: null,
        pendingVault: null,
        altarOffer: null,
        eliteTrialOffer: null,
      });
      expect(coachStrip.hidden).toBe(false);
      expect(root.classList.contains('nc-hud--explore-coach-open')).toBe(true);

      // Battle onboarding with no explore modal still renders normally
      hud.update({
        ...baseBattle,
        onboarding: battleOnboarding,
        shrineOffer: null,
        sanctuaryPrompt: null,
        pendingVault: null,
        altarOffer: null,
        eliteTrialOffer: null,
      });
      expect(coachStrip.hidden).toBe(false);
      expect(coachStrip.classList.contains('nc-coach-strip--battle')).toBe(true);
      expect(root.classList.contains('nc-hud--explore-coach-open')).toBe(false);
    } finally {
      hud.destroy();
    }
  });
});

describe('Audit c7395be7 #5: hud.ts non-string fields, null breakdown, huge minimap & fractional coords', () => {
  it('survives malformed floorTheme, forecast/eotWarning tooltips, null binding.breakdown, and non-string text fields without throwing', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();
      const baseBattle = createPreviewViewModelSource('battle').getSnapshot();
      const templateUnit = baseBattle.party[0]!;

      // Explore payload with non-string floorTheme.title/detail, seedLabel, saveNotice.text, latestEventLine, onboarding.text, relicToast.name
      expect(() =>
        hud.update({
          ...baseExplore,
          seedLabel: 42 as unknown as string,
          saveStatusLabel: 7 as unknown as string,
          saveNotice: {
            tone: 'saved',
            text: null as unknown as string,
          },
          latestEventLine: 99 as unknown as string,
          onboarding: {
            mode: 'explore',
            stepTag: 123 as unknown as string,
            text: 456 as unknown as string,
          },
          relicToast: {
            id: 'relic_toast_malformed',
            name: null as unknown as string,
            category: 'dungeon',
            upside: '视野 +1',
            downside: '敌意 +1',
            totalRelics: 1,
          },
          dungeon: {
            ...baseExplore.dungeon,
            floorTheme: {
              ruleId: 'lantern_mist' as unknown as NonNullable<UiViewModel['dungeon']['floorTheme']>['ruleId'],
              turn: 3,
              chipLabel: '迷雾夜潮',
              title: undefined as unknown as string,
              detail: null as unknown as string,
              tone: 'mist',
            },
          },
        }),
      ).not.toThrow();

      // Verify floorThemeChip rendered chipLabel cleanly without leaking 'undefined' or 'null'
      const floorThemeChip = activeDom.host.findByClass('nc-floor-chip--theme');
      expect(floorThemeChip).not.toBeNull();
      expect(floorThemeChip!.hidden).toBe(false);
      expect(floorThemeChip!.textContent).toBe('迷雾夜潮');
      expect(floorThemeChip!.title).not.toContain('undefined');
      expect(floorThemeChip!.title).not.toContain('null');

      // Battle payload with forecast.tooltip: null, eotWarning.tooltip: 123, binding.breakdown: null, non-string bondConditionLabel/Progress
      const benchUnit: UnitView = {
        ...templateUnit,
        instanceId: 'bench_malformed_tooltip',
        isActive: false,
        hp: 40,
        maxHp: 60,
        switchForecast: {
          matchup: 'advantage',
          counteredByEnemyElement: null,
          countersEnemyElement: 'wood',
          estimatedIncomingDamage: 12,
          estimatedNetDamage: 8,
          highRisk: false,
          lethalRisk: false,
          isForcedSwitch: false,
          badgeLabel: '克制',
          badgeTone: 'advantage',
          tooltip: null as unknown as string,
        },
        eotWarning: {
          corrodeDamage: 6,
          echoDamage: 0,
          totalDamage: 6,
          netHpDamage: 6,
          lethalRisk: false,
          badgeLabel: '蚀-6',
          tooltip: 123 as unknown as string,
        },
      };

      expect(baseBattle.battle).not.toBeNull();
      expect(baseBattle.battle!.binding).not.toBeNull();
      const baseBinding = baseBattle.battle!.binding!;

      expect(() =>
        hud.update({
          ...baseBattle,
          party: [templateUnit, benchUnit],
          battle: {
            ...baseBattle.battle!,
            binding: {
              ...baseBinding,
              bondConditionLabel: 123 as unknown as string,
              bondConditionProgress: { bad: true } as unknown as string,
              pactSetupHint: 789 as unknown as string,
              breakdown: null as unknown as NonNullable<typeof baseBinding>['breakdown'],
            },
          },
        }),
      ).not.toThrow();
    } finally {
      hud.destroy();
    }
  });

  it('bails safely on huge corrupted minimap dimensions (no RangeError) and ignores fractional minimap cell coords', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const baseExplore = createPreviewViewModelSource('dungeon').getSnapshot();

      // Huge corrupted minimap dimensions (1e8 x 1e8 triggers RangeError on 64-bit V8; 100000 x 100000 stalls 10B cells)
      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: {
            ...baseExplore.dungeon,
            width: 100000000,
            height: 100000000,
            cells: [
              { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
            ],
          },
        }),
      ).not.toThrow();

      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: {
            ...baseExplore.dungeon,
            width: 100000,
            height: 100000,
            cells: [
              { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
            ],
          },
        }),
      ).not.toThrow();

      // Fractional minimap cell coordinates { x: 1.5, y: 2.5 } must NOT throw or draw a stray half-tile
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      expect(minimapCanvas).not.toBeNull();
      minimapCanvas.fillRectCalls.length = 0;

      expect(() =>
        hud.update({
          ...baseExplore,
          dungeon: {
            ...baseExplore.dungeon,
            width: 8,
            height: 8,
            cells: [
              { x: 1.5, y: 2.5, walkable: true, fog: 'visible', marker: 'relic', hasLantern: false },
            ],
          },
        }),
      ).not.toThrow();

      // Only the 1 background fillRect(0, 0, minimapW, minimapH) should be drawn; the fractional cell must be skipped
      expect(minimapCanvas.fillRectCalls.length).toBe(1);

      // Control check: a valid integer cell { x: 1, y: 2 } IS drawn normally (background + 1 cell)
      minimapCanvas.fillRectCalls.length = 0;
      hud.update({
        ...baseExplore,
        dungeon: {
          ...baseExplore.dungeon,
          width: 8,
          height: 8,
          cells: [
            { x: 1, y: 2, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
          ],
        },
      });
      expect(minimapCanvas.fillRectCalls.length).toBe(2);
    } finally {
      hud.destroy();
    }
  });
});

describe('Audit c7395be7 #6: codexModal.ts null/undefined open/update & non-string habitatLabel', () => {
  it('bails cleanly on open(null) / update(undefined) and survives numeric habitatLabel across card & detail rendering', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    try {
      expect(() => modal.open(null as unknown as CodexView)).not.toThrow();
      expect(modal.isOpen()).toBe(false);
      expect(() => modal.update(undefined as unknown as CodexView)).not.toThrow();

      const baseCodex = createPreviewViewModelSource('dungeon').getSnapshot().codex;
      const sampleEntry = baseCodex.entries[0]!;
      const numericHabitatEntry: CodexEntryView = {
        ...sampleEntry,
        speciesId: 'numeric_habitat_beast',
        name: '数值栖地兽',
        discovered: true,
        boundCount: 1,
        habitatLabel: 123 as unknown as string,
      };

      expect(() =>
        modal.open({
          ...baseCodex,
          entries: [numericHabitatEntry],
        }),
      ).not.toThrow();
      expect(modal.isOpen()).toBe(true);

      const card = activeDom.host.findAll((el) => el.dataset.speciesId === 'numeric_habitat_beast')[0];
      expect(card).toBeDefined();
      expect(() => card!.click()).not.toThrow();
      const detailPane = activeDom.host.findByClass('nc-codex-detail-pane');
      expect(detailPane?.textContent).toContain('数值栖地兽');
      expect(detailPane?.textContent).not.toContain('出没 · 123');

      // Calling update(undefined) while open must not throw or crash
      expect(() => modal.update(undefined as unknown as CodexView)).not.toThrow();
    } finally {
      modal.destroy();
    }
  });
});

describe('Audit c7395be7 #7: baseCampView.ts sparse species/encounters, non-string title/silhouetteId & NaN baseStats', () => {
  it('survives sparse content.species/encounters, non-string title/silhouetteId, and NaN baseStats without throwing or leaking NaN', () => {
    const sampleSpecies = CONTENT_PACK.species[0]!;
    const malformedSpecies: SpeciesDef = {
      ...sampleSpecies,
      id: 'malformed_bc_beast',
      name: '残缺测试兽',
      title: 123 as unknown as string,
      silhouetteId: null as unknown as string,
      baseStats: {
        maxHp: Number.NaN,
        atk: Number.NaN,
        def: Number.NaN,
        spd: Number.NaN,
      },
    };
    const malformedContent: ContentPack = {
      ...CONTENT_PACK,
      species: [
        null as unknown as SpeciesDef,
        undefined as unknown as SpeciesDef,
        malformedSpecies,
        sampleSpecies,
      ],
      encounters: [
        null as unknown as ContentPack['encounters'][number],
        undefined as unknown as ContentPack['encounters'][number],
        {
          ...CONTENT_PACK.encounters[0]!,
          speciesId: 999 as unknown as string,
          partnerSpeciesId: 456 as unknown as string,
        },
        CONTENT_PACK.encounters[0]!,
      ],
    };

    const view = buildBaseCampView({
      content: malformedContent,
      meta: null as unknown as Parameters<typeof buildBaseCampView>[0]['meta'],
    });

    const malformedOpt = view.starters.find((s) => s.speciesId === 'malformed_bc_beast');
    expect(malformedOpt).toBeDefined();
    expect(Number.isFinite(malformedOpt!.maxHp)).toBe(true);
    expect(Number.isFinite(malformedOpt!.atk)).toBe(true);
    expect(Number.isFinite(malformedOpt!.def)).toBe(true);
    expect(Number.isFinite(malformedOpt!.spd)).toBe(true);
    expect(malformedOpt!.maxHp).toBeGreaterThanOrEqual(1);
    expect(malformedOpt!.atk).toBeGreaterThanOrEqual(1);
    expect(malformedOpt!.def).toBeGreaterThanOrEqual(0);
    expect(malformedOpt!.spd).toBeGreaterThanOrEqual(1);
    expect(malformedOpt!.roleLabel.length).toBeGreaterThan(0);
  });
});
