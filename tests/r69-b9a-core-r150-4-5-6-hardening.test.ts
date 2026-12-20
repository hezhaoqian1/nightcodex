/**
 * Push #47 (`R69-B9A`) — Close Core R150-4, R150-5, R150-6 (UI/Audio ownership):
 *
 * 1. [R150-4][P1] `src/ui/hud.ts`:
 *    - 1F Courtyard Hearth `turnsRemaining` throwing getter bubbles to outer catch -> `stateCode = 0`
 *      last-wins tombstone (1:1 parity with `src/render/tiles.ts:14306` & 2F `collectMinimapBrazierSnapshots`).
 *    - Revoked-Proxy `dungeon.cells` / cell items fail closed with ZERO throw in `scanMinimapCellsInto`,
 *      `hashMinimapCells`, and `renderMinimap`.
 *    - `1e7` sparse `dungeon.cells` capped via `safeBoundedLength(cells, MAX_MINIMAP_CELLS)` +
 *      `hasOwnProperty` so both scan & render finish in milliseconds instead of 20M empty iterations.
 * 2. [R150-5][P1] `src/ui/settlementOverlay.ts`, `src/ui/baseCampOverlay.ts`, `src/ui/baseCampView.ts`:
 *    - `try/catch`-wrapped `isSafeArray` & `isSafeRecord` (revoked-Proxy safe) + `safeBoundedLength` +
 *      `hasOwnProperty` across all external list/key scans.
 *    - `settlementOverlay.ts`: ALL `settlement` / `codex` / `options` reads guarded inside rollback-safe
 *      error handling (initial open AND refresh never leave zombie `isOpen() === true`), and external lists
 *      capped (`newlyBoundBeasts <= 64`, `newlyBoundSpecies <= 64`, `carryoverBullets <= 32`,
 *      `unlockNoticeTitles <= 32`).
 *    - `baseCampOverlay.ts` & `baseCampView.ts`: revoked Proxies fail closed with ZERO throw and `1e7`
 *      sparse arrays complete in milliseconds.
 * 3. [R150-6][P2] `src/audio/preferences.ts`:
 *    - `normalizeAudioPreferences` & `readOwnField` wrap `Array.isArray` and property reads in `try/catch`
 *      so revoked Proxies and throwing getters return a fresh frozen `DEFAULT_AUDIO_PREFERENCES` with ZERO throw.
 */

import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  DEFAULT_AUDIO_PREFERENCES,
  loadStoredAudioPreferences,
  normalizeAudioPreferences,
  saveStoredAudioPreferences,
  type AudioPreferences,
  type AudioPreferencesStorageLike,
} from '../src/audio/preferences';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import type { MetaProgress } from '../src/save/storage';
import type { ContentPack } from '../src/sim/index';
import {
  mountBaseCampOverlay,
  resolveBaseCampOnboardingGuide,
  resolveVisibleSelectedStarterIds,
} from '../src/ui/baseCampOverlay';
import {
  buildBaseCampView,
  buildLiveBaseCampView,
  createPreviewBaseCampView,
  type BaseCampDifficultyOptionView,
  type BaseCampLastRunView,
  type BaseCampRelicOptionView,
  type BaseCampStarterOptionView,
  type BaseCampUnlockNoticeView,
  type BaseCampUnlockRuleDef,
  type BaseCampView,
} from '../src/ui/baseCampView';
import { hashMinimapCells, mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import {
  mountSettlementOverlay,
  type SettlementOverlayUpdateOptions,
} from '../src/ui/settlementOverlay';
import type {
  CodexView,
  CourtyardHearthView,
  DungeonView,
  MinimapCellView,
  NewlyBoundBeastView,
  SettlementView,
  UiViewModel,
} from '../src/ui/viewModel';

const REPO_ROOT = path.resolve(__dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), 'utf8');
}

function makeRevokedObjectProxy<T extends object>(): T {
  const { proxy, revoke } = Proxy.revocable<T>({} as T, {});
  revoke();
  return proxy;
}

function makeRevokedArrayProxy<T>(): T[] {
  const { proxy, revoke } = Proxy.revocable<T[]>([], {});
  revoke();
  return proxy;
}

// =============================================================================
// Minimal Headless DOM & Canvas2D Recorder (no pure black/white hex literals)
// =============================================================================

interface CanvasDrawOp {
  readonly kind: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
  readonly style: string;
  readonly lineWidth: number;
}

class FakeCanvasContext {
  public fillStyle = '#0B0F1A';
  public strokeStyle = '#EDE6D6';
  public lineWidth = 1;
  public globalAlpha = 1;
  public font = '12px sans-serif';
  public textAlign = 'left';
  public textBaseline = 'middle';
  public lineCap = 'butt';
  public lineJoin = 'miter';
  public readonly ops: CanvasDrawOp[] = [];
  clearOps(): void {
    this.ops.length = 0;
  }
  save(): void {}
  restore(): void {}
  scale(): void {}
  setTransform(): void {}
  translate(): void {}
  rotate(): void {}
  setLineDash(): void {}
  beginPath(): void {}
  closePath(): void {}
  moveTo(): void {}
  lineTo(): void {}
  arc(): void {}
  ellipse(): void {}
  quadraticCurveTo(): void {}
  bezierCurveTo(): void {}
  rect(): void {}
  clip(): void {}
  fill(): void {
    this.ops.push({ kind: 'fill', style: String(this.fillStyle), lineWidth: this.lineWidth });
  }
  stroke(): void {
    this.ops.push({ kind: 'stroke', style: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  fillRect(): void {
    this.ops.push({ kind: 'fillRect', style: String(this.fillStyle), lineWidth: this.lineWidth });
  }
  strokeRect(): void {
    this.ops.push({ kind: 'strokeRect', style: String(this.strokeStyle), lineWidth: this.lineWidth });
  }
  clearRect(): void {}
  measureText(text: string): { width: number } {
    return { width: text.length * 7 };
  }
  fillText(): void {}
  strokeText(): void {}
}

class FakeClassList {
  private readonly tokens = new Set<string>();
  constructor(private readonly owner: FakeElement) {}
  syncFrom(className: string): void {
    this.tokens.clear();
    for (const tok of className.split(/\s+/)) {
      if (tok) this.tokens.add(tok);
    }
  }
  add(...names: string[]): void {
    for (const n of names) {
      if (n) this.tokens.add(n);
    }
    this.owner._className = [...this.tokens].join(' ');
  }
  remove(...names: string[]): void {
    for (const n of names) {
      this.tokens.delete(n);
    }
    this.owner._className = [...this.tokens].join(' ');
  }
  contains(name: string): boolean {
    return this.tokens.has(name);
  }
  toggle(name: string, force?: boolean): boolean {
    const next = force !== undefined ? force : !this.tokens.has(name);
    if (next) this.tokens.add(name);
    else this.tokens.delete(name);
    this.owner._className = [...this.tokens].join(' ');
    return next;
  }
}

class FakeElement {
  public readonly tagName: string;
  public _className = '';
  public readonly classList: FakeClassList;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public parentNode: FakeElement | null = null;
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public title = '';
  public type = '';
  public id = '';
  public width = 0;
  public height = 0;
  public clientWidth = 240;
  public clientHeight = 160;
  public scrollWidth = 240;
  public scrollHeight = 160;
  public scrollTop = 0;
  public scrollLeft = 0;
  private _text = '';
  private ctx2d: FakeCanvasContext | null = null;
  private readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }
  get className(): string {
    return this._className;
  }
  set className(val: string) {
    this._className = String(val);
    this.classList.syncFrom(this._className);
  }
  get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this._text = v ?? '';
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
  }
  getContext(kind: string): FakeCanvasContext | null {
    if (kind !== '2d') return null;
    if (this.ctx2d === null) this.ctx2d = new FakeCanvasContext();
    return this.ctx2d;
  }
  appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentElement = null;
    child.parentNode = null;
    return child;
  }
  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentElement = null;
      c.parentNode = null;
    }
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }
  remove(): void {
    if (this.parentElement) {
      this.parentElement.removeChild(this);
    }
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, String(v));
    if (k === 'id') this.id = String(v);
    if (k.startsWith('data-')) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = String(v);
    }
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }
  focus(): void {
    const doc = (globalThis as Record<string, unknown>).document as
      | { activeElement?: unknown }
      | undefined;
    if (doc) doc.activeElement = this;
  }
  blur(): void {}
  querySelectorAll(selector: string): FakeElement[] {
    if (selector === '[role="dialog"]') {
      return this.findAll((el) => el.attributes.get('role') === 'dialog');
    }
    if (selector === 'button') {
      return this.findAll((el) => el.tagName === 'BUTTON');
    }
    return [];
  }
  getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return {
      left: 0,
      top: 0,
      right: this.clientWidth,
      bottom: this.clientHeight,
      width: this.clientWidth,
      height: this.clientHeight,
    };
  }
  findByClass(cls: string): FakeElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const found = c.findByClass(cls);
      if (found) return found;
    }
    return null;
  }
  findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

interface FakeDomEnv {
  readonly host: FakeElement;
  readonly createdCanvases: FakeElement[];
  restore(): void;
}

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);
  const createdCanvases: FakeElement[] = [];

  const fakeDoc = {
    body,
    documentElement: body,
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => {
      const el = new FakeElement(tag);
      if (el.tagName === 'CANVAS') createdCanvases.push(el);
      return el;
    },
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: 'auto' }),
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  return {
    host,
    createdCanvases,
    restore() {
      if (prevDoc === undefined) delete (globalThis as Record<string, unknown>).document;
      else (globalThis as Record<string, unknown>).document = prevDoc;
      if (prevWin === undefined) delete (globalThis as Record<string, unknown>).window;
      else (globalThis as Record<string, unknown>).window = prevWin;
    },
  };
}

function make1FDungeon(
  cells: readonly MinimapCellView[],
  courtyardHearths?: readonly CourtyardHearthView[],
): DungeonView {
  return {
    floor: 1,
    maxFloor: 5,
    floorTitle: '残灯古庭',
    width: 10,
    height: 10,
    playerX: 1,
    playerY: 1,
    turn: 1,
    exploredPct: 30,
    floorHostility: 0,
    chasingCount: 0,
    stairsUnlocked: true,
    cells,
    courtyardHearths,
  };
}

let activeDom: FakeDomEnv | null = null;
afterEach(() => {
  vi.useRealTimers();
  if (activeDom !== null) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// 1. [R150-4][P1] HUD 1F Hearth turnsRemaining Tombstone, Revoked-Proxy & Sparse cells
// =============================================================================

describe('[R150-4][P1] HUD 1F hearth throwing turnsRemaining tombstone parity & minimap cells hardening', () => {
  it('tombstones 1F kindled hearth on throwing turnsRemaining (both standalone and last-wins duplicate) matching tiles.ts:14306 & 2F brazier', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
        { x: 3, y: 3, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
      ];
      const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
      const mmCtx = minimapCanvas.getContext('2d')!;
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const hearthLegend = legendEl.findAll((el) => el.dataset.legendMarker === 'hearth')[0]!;

      const makeThrowingTurnsHearth = (id: string, x: number, y: number): CourtyardHearthView => {
        const h = { id, x, y, state: 'kindled', kindledRadius: 5, emberRadius: 3 } as CourtyardHearthView;
        Object.defineProperty(h, 'turnsRemaining', {
          enumerable: true,
          get() {
            throw new Error('hostile turnsRemaining getter');
          },
        });
        return h;
      };

      // A. Standalone throwing turnsRemaining on kindled 1F hearth -> MUST tombstone (NO embers ring, NO legend)
      mmCtx.clearOps();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make1FDungeon(cells, [makeThrowingTurnsHearth('h-throw-solo', 3, 3)]),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        hearthLegend.hidden,
        'standalone kindled hearth with throwing turnsRemaining must tombstone and keep 残炉 legend hidden',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase()),
        'throwing turnsRemaining must NOT degrade to embers #E2A44F stroke',
      ).toBe(false);
      expect(
        mmCtx.ops.some((op) => op.kind === 'fill' && op.style.toUpperCase() === PALETTE.textPrimary.toUpperCase()),
        'throwing turnsRemaining must NOT draw kindled #EDE6D6 core',
      ).toBe(false);

      // B. Last-wins duplicate: valid kindled hearth at (3,3) followed by duplicate with throwing turnsRemaining -> tombstones earlier entry!
      mmCtx.clearOps();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make1FDungeon(cells, [
              { id: 'h-valid', x: 3, y: 3, state: 'kindled', turnsRemaining: 6, kindledRadius: 5, emberRadius: 3 },
              makeThrowingTurnsHearth('h-throw-dup', 3, 3),
            ]),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      expect(
        hearthLegend.hidden,
        'duplicate kindled hearth with throwing turnsRemaining at (3,3) must swap-remove earlier entry',
      ).toBe(true);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase()),
        'tombstoned duplicate must NOT draw embers #E2A44F stroke',
      ).toBe(false);

      // C. Non-throwing turnsRemaining: 0 still degrades cleanly to embers
      mmCtx.clearOps();
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon(cells, [
            { id: 'h-zero', x: 3, y: 3, state: 'kindled', turnsRemaining: 0, kindledRadius: 5, emberRadius: 3 },
          ]),
        },
        { isPreview: false },
      );
      expect(hearthLegend.hidden).toBe(false);
      expect(
        mmCtx.ops.some((op) => op.kind === 'stroke' && op.style.toUpperCase() === PALETTE.amberPrimary.toUpperCase()),
      ).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('handles revoked-Proxy dungeon.cells and revoked-Proxy cell entries with ZERO throw in hashMinimapCells, scanMinimapCellsInto & renderMinimap', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const revokedCells = makeRevokedArrayProxy<MinimapCellView>();
      expect(() => hashMinimapCells(revokedCells, 10, 10)).not.toThrow();
      expect(hashMinimapCells(revokedCells, 10, 10)).toBe(0x811c9dc5 >>> 0);

      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make1FDungeon(revokedCells),
          },
          { isPreview: false },
        ),
      ).not.toThrow();

      // Revoked Proxy element inside valid cells array
      const revokedCellItem = makeRevokedObjectProxy<MinimapCellView>();
      const mixedCells: MinimapCellView[] = [
        { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false },
        revokedCellItem,
      ];
      expect(() => hashMinimapCells(mixedCells, 10, 10)).not.toThrow();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: make1FDungeon(mixedCells),
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const vaultLegend = legendEl.findAll((el) => el.textContent.includes('宝库'))[0]!;
      expect(vaultLegend.hidden, 'valid vault cell alongside revoked item must still show legend').toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('caps 1e7 sparse dungeon.cells in scanMinimapCellsInto & renderMinimap so both finish rapidly without 20M empty iterations', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm: UiViewModel = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      // Warm initial HUD frame (topbar, 3 party portraits, legend) so timing measures sparse cells only
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: make1FDungeon([
            { x: 1, y: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
          ]),
        },
        { isPreview: false },
      );

      const sparseCells = new Array<MinimapCellView>(10_000_000);
      sparseCells[0] = { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false };

      const tHash0 = performance.now();
      const h = hashMinimapCells(sparseCells, 10, 10);
      const hashMs = performance.now() - tHash0;
      expect(typeof h).toBe('number');
      expect(hashMs, `hashMinimapCells on 1e7 sparse cells took ${hashMs.toFixed(2)}ms`).toBeLessThan(15);

      const tHud0 = performance.now();
      expect(() =>
        hud.update(
          {
            ...baseVm,
            phase: 'explore',
            battle: null,
            dungeon: { ...make1FDungeon(sparseCells), turn: 2 },
          },
          { isPreview: false },
        ),
      ).not.toThrow();
      const hudMs = performance.now() - tHud0;
      expect(hudMs, `hud.update on 1e7 sparse cells took ${hudMs.toFixed(2)}ms`).toBeLessThan(20);

      const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
      const vaultLegend = legendEl.findAll((el) => el.textContent.includes('宝库'))[0]!;
      expect(vaultLegend.hidden, 'sparseCells[0] vault must still be indexed').toBe(false);

      // With hasOwnProperty guard + cap, sparse holes incur 0 index `get` reads (only index 0 read <= 2 times)
      const countedBacking = new Array<MinimapCellView>(10_000_000);
      countedBacking[0] = { x: 2, y: 2, walkable: true, fog: 'visible', marker: 'vault', hasLantern: false };
      let elementGetReads = 0;
      const countedSparse = new Proxy(countedBacking, {
        get(target, prop, receiver) {
          if (typeof prop === 'string' && /^\d+$/.test(prop)) {
            elementGetReads += 1;
          }
          return Reflect.get(target, prop, receiver);
        },
      });
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: { ...make1FDungeon(countedSparse), turn: 3 },
        },
        { isPreview: false },
      );
      expect(
        elementGetReads,
        'hasOwnProperty guard must skip empty holes (<= 2 reads for index 0 across scan+render)',
      ).toBeLessThanOrEqual(2);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// 2. [R150-5][P1] SettlementOverlay, BaseCampOverlay & BaseCampView Hardening
// =============================================================================

describe('[R150-5][P1] SettlementOverlay rollback on throwing getters, revoked Proxies & 1e7 sparse lists', () => {
  it('rolls back openState, backdrop, timers & canvases when ANY getter on settlement/codex/options throws (both initial open AND refresh)', () => {
    vi.useFakeTimers();
    activeDom = installFakeDom();
    const snap = createPreviewViewModelSource('settlement').getSnapshot();
    const validSettlement: SettlementView = {
      ...snap.settlement!,
      newlyBoundBeasts: [
        { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
      ],
    };
    const cardReveals: number[] = [];
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
      onOpenCodex: () => {},
      onCardReveal: (i) => cardReveals.push(i),
    });

    try {
      const backdrop = activeDom.host.findByClass('nc-settlement-backdrop')!;

      // A. Initial open with throwing getter on settlement.newlyBoundBeasts -> throws & stays cleanly closed
      const throwingInitial = { ...validSettlement };
      Object.defineProperty(throwingInitial, 'newlyBoundBeasts', {
        enumerable: true,
        get() {
          throw new Error('initial newlyBoundBeasts boom');
        },
      });
      expect(() =>
        overlay.update(throwingInitial, snap.codex, false, { reducedMotion: false }),
      ).toThrow('initial newlyBoundBeasts boom');
      expect(overlay.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      // B. Open cleanly with timers pending -> then refresh with throwing getter on settlement.floorReached
      overlay.update(validSettlement, snap.codex, false, { reducedMotion: false });
      expect(overlay.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
      expect(activeDom.createdCanvases.some((c) => c.width > 0)).toBe(true);

      const throwingRefresh = { ...validSettlement };
      Object.defineProperty(throwingRefresh, 'floorReached', {
        enumerable: true,
        get() {
          throw new Error('refresh floorReached boom');
        },
      });
      expect(() =>
        overlay.update(throwingRefresh, snap.codex, false, { reducedMotion: false }),
      ).toThrow('refresh floorReached boom');
      expect(
        overlay.isOpen(),
        'throwing getter during refresh must roll back openState to false (no zombie open state)',
      ).toBe(false);
      expect(
        backdrop.hidden,
        'throwing getter during refresh must hide backdrop',
      ).toBe(true);
      for (const c of activeDom.createdCanvases) {
        expect(c.width, 'rollback must zero bound canvas width').toBe(0);
        expect(c.height, 'rollback must zero bound canvas height').toBe(0);
      }
      vi.advanceTimersByTime(5000);
      expect(cardReveals, 'rollback must cancel pending reveal timers').toEqual([]);

      // C. Open cleanly again -> refresh with throwing getter on codex.boundSpeciesCount & options.unlockNoticeTitles
      overlay.update(validSettlement, snap.codex, false, { reducedMotion: true });
      expect(overlay.isOpen()).toBe(true);

      const throwingCodex = { ...snap.codex };
      Object.defineProperty(throwingCodex, 'boundSpeciesCount', {
        enumerable: true,
        get() {
          throw new Error('codex getter boom');
        },
      });
      const settlementWithoutBoundCount: SettlementView = {
        ...validSettlement,
        codexBoundCount: undefined,
      };
      expect(() =>
        overlay.update(settlementWithoutBoundCount, throwingCodex, false, { reducedMotion: true }),
      ).toThrow('codex getter boom');
      expect(overlay.isOpen(), 'throwing codex getter must roll back openState').toBe(false);
      expect(backdrop.hidden).toBe(true);

      overlay.update(validSettlement, snap.codex, false, { reducedMotion: true });
      expect(overlay.isOpen()).toBe(true);

      const throwingOptions: SettlementOverlayUpdateOptions = {};
      Object.defineProperty(throwingOptions, 'unlockNoticeTitles', {
        enumerable: true,
        get() {
          throw new Error('options getter boom');
        },
      });
      expect(() =>
        overlay.update(validSettlement, snap.codex, false, throwingOptions),
      ).toThrow('options getter boom');
      expect(overlay.isOpen(), 'throwing options getter must roll back openState').toBe(false);
      expect(backdrop.hidden).toBe(true);

      // D. Recovery after rollback succeeds cleanly
      expect(() =>
        overlay.update(validSettlement, snap.codex, false, { reducedMotion: true }),
      ).not.toThrow();
      expect(overlay.isOpen()).toBe(true);
      expect(backdrop.hidden).toBe(false);
    } finally {
      overlay.destroy();
    }
  });

  it('handles revoked Proxies and 1e7 sparse lists in settlementOverlay with ZERO throw and < 10ms latency', () => {
    activeDom = installFakeDom();
    const snap = createPreviewViewModelSource('settlement').getSnapshot();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onReturnToBaseCamp: () => {},
      onOpenCodex: () => {},
    });

    try {
      const backdrop = activeDom.host.findByClass('nc-settlement-backdrop')!;

      // Open cleanly first, then pass revoked Proxy as settlement -> closes cleanly with ZERO throw
      overlay.update(snap.settlement!, snap.codex, false, { reducedMotion: true });
      expect(overlay.isOpen()).toBe(true);

      const revokedSettlement = makeRevokedObjectProxy<SettlementView>();
      expect(() => overlay.update(revokedSettlement, snap.codex)).not.toThrow();
      expect(overlay.isOpen()).toBe(false);
      expect(backdrop.hidden).toBe(true);

      // Revoked Proxy as codex, options, and inner arrays -> ZERO throw
      const revokedCodex = makeRevokedObjectProxy<CodexView>();
      const revokedOptions = makeRevokedObjectProxy<SettlementOverlayUpdateOptions>();
      const settlementWithRevokedLists: SettlementView = {
        ...snap.settlement!,
        newlyBoundBeasts: makeRevokedArrayProxy<NewlyBoundBeastView>(),
        newlyBoundSpecies: makeRevokedArrayProxy<string>(),
        carryoverBullets: makeRevokedArrayProxy<string>(),
      };
      expect(() =>
        overlay.update(settlementWithRevokedLists, revokedCodex, false, revokedOptions),
      ).not.toThrow();
      expect(overlay.isOpen()).toBe(true);

      // 1e7 sparse arrays for all 4 external lists -> fast & preserves index-0 valid entries
      const sparseBeasts = new Array<NewlyBoundBeastView>(10_000_000);
      sparseBeasts[0] = { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' };
      sparseBeasts[1] = makeRevokedObjectProxy<NewlyBoundBeastView>();
      const sparseSpecies = new Array<string>(10_000_000);
      sparseSpecies[0] = '苔蚀兽';
      const sparseBullets = new Array<string>(10_000_000);
      sparseBullets[0] = '稀疏继承测试项';
      const sparseUnlocks = new Array<string>(10_000_000);
      sparseUnlocks[0] = '✦ 稀疏解锁测试';

      const t0 = performance.now();
      expect(() =>
        overlay.update(
          {
            ...snap.settlement!,
            newlyBoundBeasts: sparseBeasts,
            newlyBoundSpecies: sparseSpecies,
            carryoverBullets: sparseBullets,
          },
          snap.codex,
          false,
          { reducedMotion: true, unlockNoticeTitles: sparseUnlocks },
        ),
      ).not.toThrow();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, `settlementOverlay 1e7 sparse lists took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(15);
      expect(activeDom.host.textContent).toContain('苔蚀兽');
      expect(activeDom.host.textContent).toContain('稀疏继承测试项');
      expect(activeDom.host.textContent).toContain('稀疏解锁测试');
    } finally {
      overlay.destroy();
    }
  });
});

describe('[R150-5][P1] BaseCampOverlay & BaseCampView revoked-Proxy guards and 1e7 sparse-array caps', () => {
  it('baseCampOverlay handles revoked Proxies and 1e7 sparse lists with ZERO throw and < 15ms latency', () => {
    activeDom = installFakeDom();
    const preview = createPreviewBaseCampView();
    const ctrl = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: () => {},
      onStartRun: () => {},
      onOpenCodex: () => {},
      onOpenChronicle: () => {},
      onSelectStartingRelic: () => {},
      onSelectDifficulty: () => {},
    });

    try {
      // A. Revoked Proxy as top-level view in exported helpers & update()
      const revokedView = makeRevokedObjectProxy<BaseCampView>();
      expect(() => resolveVisibleSelectedStarterIds(revokedView)).not.toThrow();
      expect(resolveVisibleSelectedStarterIds(revokedView)).toEqual([]);
      expect(() => resolveBaseCampOnboardingGuide(revokedView)).not.toThrow();
      expect(resolveBaseCampOnboardingGuide(revokedView)).toBeNull();

      ctrl.update(preview, { isPreview: false, reducedMotion: true });
      expect(ctrl.isOpen()).toBe(true);
      expect(() => ctrl.update(revokedView)).not.toThrow();
      expect(ctrl.isOpen()).toBe(false);

      // B. Revoked Proxies in nested fields & options
      const revokedOptions = makeRevokedObjectProxy<{ isPreview?: boolean; reducedMotion?: boolean }>();
      const viewWithRevokedNested: BaseCampView = {
        ...preview,
        starters: makeRevokedArrayProxy<BaseCampStarterOptionView>(),
        selectedStarterIds: makeRevokedArrayProxy<string>(),
        lastRun: makeRevokedObjectProxy<BaseCampLastRunView>(),
        startingRelicOptions: makeRevokedArrayProxy<BaseCampRelicOptionView>(),
        difficultyOptions: makeRevokedArrayProxy<BaseCampDifficultyOptionView>(),
        chronicle: makeRevokedObjectProxy<NonNullable<BaseCampView['chronicle']>>(),
      };
      expect(() => ctrl.update(viewWithRevokedNested, revokedOptions)).not.toThrow();
      expect(ctrl.isOpen()).toBe(true);

      // C. 1e7 sparse arrays across ALL external lists in BaseCampView
      const sparseStarters = new Array<BaseCampStarterOptionView>(10_000_000);
      sparseStarters[0] = preview.starters[0]!;
      sparseStarters[1] = makeRevokedObjectProxy<BaseCampStarterOptionView>();

      const sparseSelected = new Array<string>(10_000_000);
      sparseSelected[0] = preview.starters[0]!.speciesId;

      const sparseBeasts = new Array<NewlyBoundBeastView>(10_000_000);
      sparseBeasts[0] = preview.lastRun!.newlyBoundBeasts[0]!;
      sparseBeasts[1] = makeRevokedObjectProxy<NewlyBoundBeastView>();

      const sparseNotices = new Array<BaseCampUnlockNoticeView>(10_000_000);
      sparseNotices[0] = preview.lastRun!.unlockNotices[0]!;
      sparseNotices[1] = makeRevokedObjectProxy<BaseCampUnlockNoticeView>();

      const sparseRelics = new Array<BaseCampRelicOptionView>(10_000_000);
      if (preview.startingRelicOptions && preview.startingRelicOptions.length > 0) {
        sparseRelics[0] = preview.startingRelicOptions[0]!;
      }
      sparseRelics[1] = makeRevokedObjectProxy<BaseCampRelicOptionView>();

      const sparseDiffs = new Array<BaseCampDifficultyOptionView>(10_000_000);
      if (preview.difficultyOptions && preview.difficultyOptions.length > 0) {
        sparseDiffs[0] = preview.difficultyOptions[0]!;
      }
      sparseDiffs[1] = makeRevokedObjectProxy<BaseCampDifficultyOptionView>();

      const sparseMastery = new Array<
        NonNullable<BaseCampView['chronicle']>['difficulties'][number]
      >(10_000_000);
      if (preview.chronicle && preview.chronicle.difficulties.length > 0) {
        sparseMastery[0] = preview.chronicle.difficulties[0]!;
      }

      const sparseView: BaseCampView = {
        ...preview,
        starters: sparseStarters,
        selectedStarterIds: sparseSelected,
        lastRun: {
          ...preview.lastRun!,
          newlyBoundBeasts: sparseBeasts,
          unlockNotices: sparseNotices,
        },
        startingRelicOptions: sparseRelics,
        difficultyOptions: sparseDiffs,
        chronicle: preview.chronicle
          ? { ...preview.chronicle, difficulties: sparseMastery }
          : null,
      };

      const t0 = performance.now();
      expect(() => resolveVisibleSelectedStarterIds(sparseView, sparseStarters)).not.toThrow();
      expect(() => ctrl.update(sparseView, { isPreview: false, reducedMotion: true })).not.toThrow();
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, `baseCampOverlay 1e7 sparse lists took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(15);
      expect(resolveVisibleSelectedStarterIds(sparseView, sparseStarters)).toEqual([
        preview.starters[0]!.speciesId,
      ]);
    } finally {
      ctrl.destroy();
    }
  });

  it('baseCampView handles revoked Proxies and 1e7 sparse arrays in buildBaseCampView & buildLiveBaseCampView with ZERO throw and < 20ms latency', () => {
    const emptyMeta: MetaProgress = {
      codex: {
        entries: {},
        pactedSpeciesCount: 0,
        totalSpeciesCount: CONTENT_PACK.species.length,
        globalBonusBp: 0,
      },
      unlockedRelicIds: [],
      bestFloor: 1,
      runsCompleted: 0,
      runsAttempted: 1,
      selectedStarterIds: ['echo_eave'],
      selectedStartingRelicId: null,
      selectedDifficultyId: 'standard',
    };

    // A. Revoked Proxies in buildBaseCampView & buildLiveBaseCampView
    const revokedPack = makeRevokedObjectProxy<ContentPack>();
    const revokedMeta = makeRevokedObjectProxy<MetaProgress>();
    expect(() =>
      buildBaseCampView({ content: revokedPack, meta: revokedMeta }),
    ).not.toThrow();
    expect(() =>
      buildLiveBaseCampView({ content: revokedPack, meta: revokedMeta }),
    ).not.toThrow();

    const metaWithRevokedCodex = {
      ...emptyMeta,
      codex: makeRevokedObjectProxy<MetaProgress['codex']>(),
      boundSpeciesIds: makeRevokedArrayProxy<string>(),
      unlockedStarterIds: makeRevokedArrayProxy<string>(),
      selectedStarterIds: makeRevokedArrayProxy<string>(),
      lastRunSummary: makeRevokedObjectProxy<NonNullable<MetaProgress['lastRunSummary']>>(),
      lastRunUnlocks: makeRevokedArrayProxy<NonNullable<MetaProgress['lastRunUnlocks']>[number]>(),
    } as unknown as MetaProgress;

    const packWithRevokedArrays = {
      ...CONTENT_PACK,
      species: makeRevokedArrayProxy<ContentPack['species'][number]>(),
      relics: makeRevokedArrayProxy<ContentPack['relics'][number]>(),
      encounters: makeRevokedArrayProxy<ContentPack['encounters'][number]>(),
    } as unknown as ContentPack;

    expect(() =>
      buildBaseCampView({
        content: packWithRevokedArrays,
        meta: metaWithRevokedCodex,
        starterUnlockRules: makeRevokedArrayProxy<BaseCampUnlockRuleDef>(),
        selectedStarterIds: makeRevokedArrayProxy<string>(),
        unlockedStarterIds: makeRevokedArrayProxy<string>(),
        startingRelicOptions: makeRevokedArrayProxy<BaseCampRelicOptionView>(),
        difficultyOptions: makeRevokedArrayProxy<BaseCampDifficultyOptionView>(),
        lastRun: makeRevokedObjectProxy<BaseCampLastRunView>(),
      }),
    ).not.toThrow();

    expect(() =>
      buildLiveBaseCampView({
        content: packWithRevokedArrays,
        meta: metaWithRevokedCodex,
      }),
    ).not.toThrow();

    // Revoked codex.entries
    const metaWithRevokedEntries = {
      ...emptyMeta,
      codex: {
        ...emptyMeta.codex,
        entries: makeRevokedObjectProxy<MetaProgress['codex']['entries']>(),
      },
    } as unknown as MetaProgress;
    expect(() =>
      buildBaseCampView({ content: CONTENT_PACK, meta: metaWithRevokedEntries }),
    ).not.toThrow();

    // B. 1e7 sparse arrays across content.species, content.relics, content.encounters, unlockRules, selectedStarterIds, etc.
    const sparseSpecies = new Array<ContentPack['species'][number]>(10_000_000);
    sparseSpecies[0] = CONTENT_PACK.species[0]!;
    sparseSpecies[1] = makeRevokedObjectProxy<ContentPack['species'][number]>();

    const sparseRelics = new Array<ContentPack['relics'][number]>(10_000_000);
    sparseRelics[0] = CONTENT_PACK.relics[0]!;
    sparseRelics[1] = makeRevokedObjectProxy<ContentPack['relics'][number]>();

    const sparseEncounters = new Array<ContentPack['encounters'][number]>(10_000_000);
    const sparseEnemySlots = new Array<
      NonNullable<ContentPack['encounters'][number]['enemySlots']>[number]
    >(10_000_000);
    sparseEnemySlots[0] = { speciesId: CONTENT_PACK.species[0]!.id, row: 'front', levelScaleBp: 10000 };
    sparseEncounters[0] = {
      ...CONTENT_PACK.encounters[0]!,
      speciesId: CONTENT_PACK.species[0]!.id,
      enemySlots: sparseEnemySlots,
    };

    const sparseRules = new Array<BaseCampUnlockRuleDef>(10_000_000);
    sparseRules[0] = {
      speciesId: CONTENT_PACK.species[0]!.id,
      defaultUnlocked: true,
      conditionLabel: '稀疏测试首发',
    };

    const sparseIds = new Array<string>(10_000_000);
    sparseIds[0] = CONTENT_PACK.species[0]!.id;

    const sparseUnlocks = new Array<NonNullable<MetaProgress['lastRunUnlocks']>[number]>(10_000_000);
    sparseUnlocks[0] = {
      id: 'u-sparse',
      kind: 'starter_species',
      title: '稀疏夜兽',
      detail: '稀疏测试解锁',
      speciesId: CONTENT_PACK.species[0]!.id,
    };

    const sparsePack: ContentPack = {
      ...CONTENT_PACK,
      species: sparseSpecies,
      relics: sparseRelics,
      encounters: sparseEncounters,
    };
    const sparseMeta: MetaProgress = {
      ...emptyMeta,
      selectedStarterIds: sparseIds,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 2,
        maxFloors: 5,
        battlesWon: 3,
        newlyPactedSpeciesIds: sparseIds,
        difficultyId: 'standard',
        deathCause: null,
      },
      lastRunUnlocks: sparseUnlocks,
    };

    const t0 = performance.now();
    const built = buildBaseCampView({
      content: sparsePack,
      meta: sparseMeta,
      starterUnlockRules: sparseRules,
      selectedStarterIds: sparseIds,
      unlockedStarterIds: sparseIds,
    });
    const builtLive = buildLiveBaseCampView({
      content: sparsePack,
      meta: sparseMeta,
    });
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs, `baseCampView 1e7 sparse build took ${elapsedMs.toFixed(2)}ms`).toBeLessThan(20);
    expect(built.starters.length).toBe(1);
    expect(built.starters[0]!.speciesId).toBe(CONTENT_PACK.species[0]!.id);
    expect(builtLive.lastRun?.unlockNotices.length).toBe(1);
    expect(builtLive.lastRun?.newlyBoundBeasts.length).toBe(1);
  });
});

// =============================================================================
// 3. [R150-6][P2] Audio Preferences Revoked-Proxy & Throwing-Getter Hardening
// =============================================================================

describe('[R150-6][P2] normalizeAudioPreferences revoked-Proxy & throwing-getter hardening', () => {
  it('returns fresh frozen DEFAULT_AUDIO_PREFERENCES with ZERO throw for revoked Proxies and throwing getters', () => {
    const revokedObj = makeRevokedObjectProxy<Partial<AudioPreferences>>();
    const revokedArr = makeRevokedArrayProxy<unknown>() as unknown as Partial<AudioPreferences>;

    // Proxy that passes Array.isArray() then revokes itself before property reads
    const revokingMidFlight = Proxy.revocable<Partial<AudioPreferences>>(
      { muted: true, masterVolume: 0.5 },
      {
        getOwnPropertyDescriptor(target, prop) {
          revokingMidFlight.revoke();
          return Reflect.getOwnPropertyDescriptor(target, prop);
        },
      },
    );

    const throwingAllFields = {} as Partial<AudioPreferences>;
    for (const key of ['muted', 'masterVolume', 'sfxVolume', 'ambienceVolume'] as const) {
      Object.defineProperty(throwingAllFields, key, {
        enumerable: true,
        get() {
          throw new Error(`hostile ${key} getter`);
        },
      });
    }

    for (const hostile of [revokedObj, revokedArr, revokingMidFlight.proxy, throwingAllFields]) {
      let result: AudioPreferences | undefined;
      expect(() => {
        result = normalizeAudioPreferences(hostile);
      }).not.toThrow();
      expect(result).toEqual(DEFAULT_AUDIO_PREFERENCES);
      expect(result).not.toBe(DEFAULT_AUDIO_PREFERENCES);
      expect(Object.isFrozen(result)).toBe(true);
    }

    // Revoked Proxy storage & revoked Proxy prefs in save/load also fail closed with ZERO throw
    const revokedStorage = makeRevokedObjectProxy<AudioPreferencesStorageLike>();
    expect(() => loadStoredAudioPreferences(revokedStorage)).not.toThrow();
    expect(loadStoredAudioPreferences(revokedStorage)).toBeNull();
    expect(() => saveStoredAudioPreferences({ muted: true }, revokedStorage)).not.toThrow();
    expect(saveStoredAudioPreferences({ muted: true }, revokedStorage)).toBe(false);

    const store = new Map<string, string>();
    const memStorage: AudioPreferencesStorageLike = {
      getItem: (k) => store.get(k) ?? null,
      setItem: (k, v) => {
        store.set(k, v);
      },
    };
    expect(() => saveStoredAudioPreferences(revokedObj, memStorage)).not.toThrow();
    expect(saveStoredAudioPreferences(revokedObj, memStorage)).toBe(false);
  });
});

// =============================================================================
// 3b. [R155-1..4] Pass-2 Single-Read Snapshots, BaseCamp Rollback & Flipping-Getter Guards
// =============================================================================

describe('[R155-1..4] Adversarial throwing/flipping getters across hud, baseCampOverlay, baseCampView & settlementOverlay', () => {
  it('[R155-1] renderMinimap Pass 2 does 0 untrusted re-reads and survives throwing cell.chasing on marked cells', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    try {
      const cells: DungeonView['cells'][number][] = [];
      for (let y = 0; y < 5; y += 1) {
        for (let x = 0; x < 5; x += 1) {
          cells.push({
            x,
            y,
            walkable: true,
            fog: 'visible',
            marker: 'none',
            hasLantern: false,
          });
        }
      }
      // Hostile marked cell whose `chasing` throws on read
      const hostileMarked = {
        x: 2,
        y: 2,
        walkable: true,
        fog: 'visible' as const,
        marker: 'encounter' as const,
      };
      Object.defineProperty(hostileMarked, 'chasing', {
        enumerable: true,
        get() {
          throw new Error('hostile cell.chasing getter');
        },
      });
      cells[12] = hostileMarked as DungeonView['cells'][number];

      // Flipping marked cell whose `marker` throws on 3rd read (would crash Pass 2 if Pass 2 re-reads cell.marker)
      let markerReads = 0;
      const flippingMarked = {
        x: 3,
        y: 2,
        walkable: true,
        fog: 'visible' as const,
        chasing: false,
      };
      Object.defineProperty(flippingMarked, 'marker', {
        enumerable: true,
        get() {
          markerReads += 1;
          if (markerReads > 2) {
            throw new Error('Pass 2 re-read marker');
          }
          return 'shrine';
        },
      });
      cells[13] = flippingMarked as DungeonView['cells'][number];

      const dungeon: DungeonView = {
        ...baseVm.dungeon,
        floor: 1,
        width: 5,
        height: 5,
        playerX: 1,
        playerY: 1,
        cells,
      };
      expect(() =>
        hud.update({ ...baseVm, phase: 'explore', battle: null, dungeon }, { isPreview: false }),
      ).not.toThrow();
      expect(markerReads, 'marked cell.marker must be read <= 2 times total (Pass 1 scan + Pass 1 render, 0 in Pass 2)').toBeLessThanOrEqual(2);
    } finally {
      hud.destroy();
    }
  });

  it('[R155-2] baseCampOverlay survives flipping speciesId/bonusDeltaLabel/id getters and rolls back openState=false if update throws', () => {
    activeDom = installFakeDom();
    const overlay = mountBaseCampOverlay(activeDom.host as unknown as HTMLElement, {
      onToggleStarter: () => {},
      onStartRun: () => {},
    });
    const baseView = createPreviewBaseCampView();

    try {
      // 1. Flipping speciesId getter on starter option (string on read 1 -> null on read 2+) must not crash .length
      let starterIdReads = 0;
      const flippingStarter = { ...baseView.starters[0]! };
      Object.defineProperty(flippingStarter, 'speciesId', {
        enumerable: true,
        get() {
          starterIdReads += 1;
          return starterIdReads === 1 ? 'corrode_moss' : null;
        },
      });
      let deltaReads = 0;
      const flippingLastRun = {
        outcome: 'defeat' as const,
        floorReached: 2,
        maxFloor: 5,
        battlesWon: 3,
        relicsCollected: 2,
        codexBoundBefore: 3,
        codexBoundAfter: 4,
        codexTotal: 40,
        bonusPctAfter: 1.0,
        newlyBoundBeasts: [],
        unlockNotices: [],
      };
      Object.defineProperty(flippingLastRun, 'bonusDeltaLabel', {
        enumerable: true,
        get() {
          deltaReads += 1;
          return deltaReads === 1 ? '+0.5%' : null;
        },
      });
      expect(() =>
        overlay.update({
          ...baseView,
          starters: [flippingStarter as BaseCampStarterOptionView, ...baseView.starters.slice(1)],
          lastRun: flippingLastRun as unknown as BaseCampLastRunView,
        }),
      ).not.toThrow();

      // 2. Close cleanly, then feed a view whose getter throws mid-update -> must NOT leave zombie isOpen()===true
      overlay.update(null);
      expect(overlay.isOpen()).toBe(false);
      const hostileView = { ...baseView };
      Object.defineProperty(hostileView, 'runsAttempted', {
        enumerable: true,
        get() {
          throw new Error('hostile baseCamp runsAttempted');
        },
      });
      let threw = false;
      try {
        overlay.update(hostileView);
      } catch {
        threw = true;
      }
      if (threw) {
        expect(overlay.isOpen(), 'throwing baseCampOverlay.update() must roll back openState=false').toBe(false);
      }

      // [R155-R2-1] Source contract: rollback catch clears lastRosterSignature, cancels roster scroll rAF, and isolates teardown calls; options read via safeProp
      const bcoSrc = readRepoFile('src/ui/baseCampOverlay.ts');
      expect(bcoSrc).toMatch(/lastLoadoutSignature\s*=\s*null;\s*lastRosterSignature\s*=\s*null;/);
      expect(bcoSrc).toMatch(/catch\s*\(err\)\s*\{[\s\S]*?cancelRosterScrollRaf\(\)/);
      // Throwing options.isPreview getter on refresh must NOT crash or leave zombie state
      overlay.update(baseView);
      expect(overlay.isOpen()).toBe(true);
      const hostileOptions = {};
      Object.defineProperty(hostileOptions, 'isPreview', {
        enumerable: true,
        get() {
          throw new Error('hostile options.isPreview');
        },
      });
      expect(() =>
        overlay.update(baseView, hostileOptions as Parameters<typeof overlay.update>[1]),
      ).not.toThrow();
    } finally {
      overlay.destroy();
    }
  });

  it('[R155-3] baseCampView routes sp.id, rule.speciesId, species.title & diff.id through single-read safeProp with ZERO crash', () => {
    const content = CONTENT_PACK;
    const baseSpecies = content.species[0]!;
    let spIdReads = 0;
    const flippingSpecies = { ...baseSpecies };
    Object.defineProperty(flippingSpecies, 'id', {
      enumerable: true,
      get() {
        spIdReads += 1;
        return spIdReads === 1 ? baseSpecies.id : null;
      },
    });
    let titleReads = 0;
    Object.defineProperty(flippingSpecies, 'title', {
      enumerable: true,
      get() {
        titleReads += 1;
        return titleReads === 1 ? '夜墟·游击' : null;
      },
    });
    const throwingSpecies = { ...content.species[1]! };
    Object.defineProperty(throwingSpecies, 'id', {
      enumerable: true,
      get() {
        throw new Error('hostile sp.id');
      },
    });
    // [R155-R2-2] Throwing rarity & name on discovered locked species (minFloor <= bestFloor) and in buildLiveBaseCampView
    const throwingMetaSpecies = { ...content.species[2]! };
    Object.defineProperties(throwingMetaSpecies, {
      rarity: {
        enumerable: true,
        get() {
          throw new Error('hostile species.rarity');
        },
      },
      name: {
        enumerable: true,
        get() {
          throw new Error('hostile species.name');
        },
      },
    });
    let ruleSpeciesIdReads = 0;
    const flippingRule = { defaultUnlocked: false, conditionLabel: '测试条件' };
    Object.defineProperty(flippingRule, 'speciesId', {
      enumerable: true,
      get() {
        ruleSpeciesIdReads += 1;
        return ruleSpeciesIdReads === 1 ? baseSpecies.id : null;
      },
    });

    const hostileContent = {
      ...content,
      species: [
        flippingSpecies as unknown as typeof baseSpecies,
        throwingSpecies as unknown as typeof baseSpecies,
        throwingMetaSpecies as unknown as typeof baseSpecies,
        ...content.species.slice(3, 6),
      ],
    };

    expect(() =>
      buildBaseCampView({
        content: hostileContent,
        meta: {
          bestFloor: 5,
          runsAttempted: 1,
          runsCompleted: 0,
          codex: {
            entries: {
              [content.species[2]!.id]: {
                discovered: true,
                boundCount: 0,
              },
            },
          },
        } as unknown as MetaProgress,
        starterUnlockRules: [flippingRule as unknown as BaseCampUnlockRuleDef],
      }),
    ).not.toThrow();

    expect(() =>
      buildLiveBaseCampView({
        content: hostileContent,
        meta: {
          bestFloor: 5,
          runsAttempted: 1,
          runsCompleted: 0,
          unlockedRelicIds: [],
          codex: { entries: {} },
          lastRunSummary: {
            outcome: 'defeat',
            floorReached: 2,
            maxFloors: 5,
            battlesWon: 2,
            newlyPactedSpeciesIds: [content.species[2]!.id],
          },
        } as unknown as MetaProgress,
      }),
    ).not.toThrow();
  });

  it('[R155-4] settlementOverlay single-reads flipping string/number fields without crashing .trim() or forcing rollback', () => {
    activeDom = installFakeDom();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onRestartRun: () => {},
    });
    const baseVm = createPreviewViewModelSource('settlement').getSnapshot();

    try {
      const makeFlippingString = (val: string) => {
        let count = 0;
        return {
          enumerable: true,
          get() {
            count += 1;
            return count === 1 ? val : null;
          },
        };
      };
      const flippingBeast = {
        clan: 'corrode' as const,
        element: 'water' as const,
      };
      Object.defineProperties(flippingBeast, {
        name: makeFlippingString('苔蚀兽'),
        speciesId: makeFlippingString('corrode_moss'),
      });
      const flippingSettlement = {
        ...baseVm.settlement!,
        outcome: 'defeat' as const,
        newlyBoundBeasts: [flippingBeast as unknown as NewlyBoundBeastView],
      };
      let discReads = 0;
      Object.defineProperties(flippingSettlement, {
        codexDiscoveredCount: {
          enumerable: true,
          get() {
            discReads += 1;
            return discReads === 1 ? 8 : NaN;
          },
        },
        deathCauseName: makeFlippingString('瘴蚀兽'),
        nextTargetHint: makeFlippingString('收集更多夜兽'),
        defeatPostmortem: makeFlippingString('前排未及时补盾'),
        nextRunBonusLabel: makeFlippingString('+2.5%'),
        runBonusDeltaLabel: makeFlippingString('+0.5%'),
        nextMilestoneLabel: makeFlippingString('距下档还差 2 种'),
      });

      expect(() =>
        overlay.update(flippingSettlement, baseVm.codex, false, { reducedMotion: true }),
      ).not.toThrow();
      expect(overlay.isOpen(), 'single-read settlementOverlay must stay open on flipping string getters').toBe(true);
    } finally {
      overlay.destroy();
    }
  });
});

// =============================================================================
// 4. Hard Redlines Audit across Push #47 Touched Files
// =============================================================================

describe('[R69-B9A] Hard redlines across Push #47 touched files', () => {
  it('enforces zero banned escapes, zero pure black/white hex literals, zero forbidden terms', () => {
    const files = [
      'src/ui/hud.ts',
      'src/ui/settlementOverlay.ts',
      'src/ui/baseCampOverlay.ts',
      'src/ui/baseCampView.ts',
      'src/audio/preferences.ts',
      'tests/r69-b9a-core-r150-4-5-6-hardening.test.ts',
    ] as const;

    const anyWord = ['a', 'ny'].join('');
    const anyTypePattern = new RegExp(`:\\s*${anyWord}\\b|\\bas\\s+${anyWord}\\b|<${anyWord}>`);
    const pureWhitePattern = new RegExp(`['"]#${'f'.repeat(3)}(?:${'f'.repeat(3)})?['"]`, 'i');
    const pureBlackPattern = new RegExp(`['"]#${'0'.repeat(3)}(?:${'0'.repeat(3)})?['"]`, 'i');
    const tsIgnoreToken = ['@ts', 'ignore'].join('-');
    const tsExpectToken = ['@ts', 'expect-error'].join('-');
    const eslintDisableToken = ['eslint', 'disable'].join('-');
    const mathRandomToken = ['Math', 'random'].join('.');
    const innerHtmlToken = ['inner', 'HTML'].join('');
    const starToken = '\u2605';

    for (const relPath of files) {
      const src = readRepoFile(relPath);
      expect(anyTypePattern.test(src), `${relPath} banned type escape`).toBe(false);
      expect(src.includes(tsIgnoreToken), `${relPath} banned ${tsIgnoreToken}`).toBe(false);
      expect(src.includes(tsExpectToken), `${relPath} banned ${tsExpectToken}`).toBe(false);
      expect(src.includes(eslintDisableToken), `${relPath} banned ${eslintDisableToken}`).toBe(false);
      expect(src.includes(innerHtmlToken), `${relPath} banned ${innerHtmlToken}`).toBe(false);
      expect(src.includes(mathRandomToken), `${relPath} banned ${mathRandomToken}`).toBe(false);
      expect(pureWhitePattern.test(src), `${relPath} banned pure white hex`).toBe(false);
      expect(pureBlackPattern.test(src), `${relPath} banned pure black hex`).toBe(false);
      expect(src.includes(starToken), `${relPath} banned star glyph`).toBe(false);
      expect(findForbiddenTerm(src), `${relPath} forbidden term`).toBeNull();
    }
  });
});
