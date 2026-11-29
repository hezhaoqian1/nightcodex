import { afterEach, describe, expect, it } from 'vitest';

import { CONTENT_PACK } from '../src/data/content-pack';
import {
  loadRunSave,
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  saveRunState,
  type StorageLike,
} from '../src/save/storage';
import { createRun, stateHash, step, type RunState } from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, RelicView, SettlementView } from '../src/ui/viewModel';

class FakeEl {
  public readonly tagName: string;
  public readonly children: FakeEl[] = [];
  public parentNode: FakeEl | null = null;
  public parentElement: FakeEl | null = null;
  public readonly dataset: Record<string, string> = {};
  public readonly style: Record<string, string> = {};
  public className = '';
  public textContent = '';
  public title = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  private readonly classes = new Set<string>();

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) if (t) this.classes.add(t);
      this.className = [...this.classes].join(' ');
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) this.classes.delete(t);
      this.className = [...this.classes].join(' ');
    },
    toggle: (token: string, force?: boolean) => {
      const next = force !== undefined ? force : !this.classes.has(token);
      if (next) this.classes.add(token);
      else this.classes.delete(token);
      this.className = [...this.classes].join(' ');
      return next;
    },
    contains: (token: string) => this.classes.has(token),
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    if (this.tagName === 'CANVAS') {
      // Match HTML5 <canvas> default backing-store dimensions so even undrawn canvases are verified on destroy().
      this.width = 300;
      this.height = 150;
    }
  }

  get isConnected(): boolean {
    return this.parentNode !== null;
  }

  appendChild(child: FakeEl): FakeEl {
    child.parentNode = this;
    child.parentElement = this;
    this.children.push(child);
    return child;
  }

  replaceChildren(...nodes: FakeEl[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.parentElement = null;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }

  remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
  }

  contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  closest(selector: string): FakeEl | null {
    let cur: FakeEl | null = this;
    while (cur !== null) {
      if (
        selector === 'button[data-species-id]' &&
        cur.tagName === 'BUTTON' &&
        typeof cur.dataset.speciesId === 'string' &&
        cur.dataset.speciesId.length > 0
      ) {
        return cur;
      }
      if (
        selector === 'button[data-relic-id]' &&
        cur.tagName === 'BUTTON' &&
        typeof cur.dataset.relicId === 'string' &&
        cur.dataset.relicId.length > 0
      ) {
        return cur;
      }
      if (selector.startsWith('.') && cur.className.split(/\s+/).includes(selector.slice(1))) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  focus(): void {}
  blur(): void {}
  scrollIntoView(): void {}

  getContext(): Record<string, unknown> {
    const noop = () => {};
    return {
      save: noop,
      restore: noop,
      setTransform: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      clearRect: noop,
      fillRect: noop,
      strokeRect: noop,
      rect: noop,
      roundRect: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      fill: noop,
      stroke: noop,
      clip: noop,
      drawImage: noop,
      fillText: noop,
      strokeText: noop,
      measureText: () => ({ width: 32 }),
      setLineDash: noop,
      createRadialGradient: () => ({ addColorStop: noop }),
      createLinearGradient: () => ({ addColorStop: noop }),
    };
  }

  getBoundingClientRect() {
    return { left: 0, top: 0, width: 120, height: 32, right: 120, bottom: 32 };
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  dispatchEvent(ev: { type: string; target?: FakeEl }): void {
    const target = ev.target ?? this;
    let cur: FakeEl | null = this;
    while (cur !== null) {
      const fns = cur.listeners.get(ev.type);
      if (fns) {
        for (const fn of [...fns]) {
          fn({ ...ev, target, currentTarget: cur, stopPropagation: () => {}, preventDefault: () => {} });
        }
      }
      cur = cur.parentElement;
    }
  }

  findAll(pred: (el: FakeEl) => boolean, out: FakeEl[] = []): FakeEl[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
}

function createMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k) => (map.has(k) ? (map.get(k) ?? null) : null),
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  };
}

function writeRawRunPayload(storage: StorageLike, state: RunState): void {
  storage.setItem(
    RUN_STORAGE_KEY,
    JSON.stringify({
      schemaVersion: SAVE_SCHEMA_VERSION,
      savedAt: 1700000000000,
      stateHash: stateHash(state),
      state,
    }),
  );
}

function findWallPos(run: RunState): { readonly x: number; readonly y: number } {
  const { width, height, tiles } = run.dungeon;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (tiles[y * width + x] === 'wall') {
        return { x, y };
      }
    }
  }
  throw new Error('Expected at least one wall tile in dungeon');
}

const origGlobalPresence = {
  window: Object.prototype.hasOwnProperty.call(globalThis, 'window'),
  document: Object.prototype.hasOwnProperty.call(globalThis, 'document'),
  Element: Object.prototype.hasOwnProperty.call(globalThis, 'Element'),
  HTMLElement: Object.prototype.hasOwnProperty.call(globalThis, 'HTMLElement'),
  HTMLButtonElement: Object.prototype.hasOwnProperty.call(globalThis, 'HTMLButtonElement'),
  Node: Object.prototype.hasOwnProperty.call(globalThis, 'Node'),
};

const origGlobals = {
  window: (globalThis as Record<string, unknown>).window,
  document: (globalThis as Record<string, unknown>).document,
  Element: (globalThis as Record<string, unknown>).Element,
  HTMLElement: (globalThis as Record<string, unknown>).HTMLElement,
  HTMLButtonElement: (globalThis as Record<string, unknown>).HTMLButtonElement,
  Node: (globalThis as Record<string, unknown>).Node,
};

function installFakeDom() {
  const createdCanvases: FakeEl[] = [];
  const docListeners = new Map<string, Array<(ev: unknown) => void>>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();

  const fakeDocument = {
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => {
      const el = new FakeEl(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type) ?? [];
      arr.push(fn);
      docListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = docListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 2,
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    requestAnimationFrame: (_cb: () => void) => 1,
    cancelAnimationFrame: () => {},
  };

  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).Element = FakeEl;
  (globalThis as Record<string, unknown>).HTMLElement = FakeEl;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeEl;
  (globalThis as Record<string, unknown>).Node = FakeEl;

  return { createdCanvases, host: new FakeEl('div') };
}

afterEach(() => {
  const g = globalThis as Record<string, unknown>;
  for (const key of [
    'window',
    'document',
    'Element',
    'HTMLElement',
    'HTMLButtonElement',
    'Node',
  ] as const) {
    if (origGlobalPresence[key]) {
      g[key] = origGlobals[key];
    } else {
      delete g[key];
    }
  }
});

describe('R9 quality audit fixes (canvas backing-store leaks + save soft-lock validation)', () => {
  // ---------------------------------------------------------------------------
  // [R9-P2-1] codexModal zeroes detached detail canvases, overwritten card caches, and all canvases on destroy
  // ---------------------------------------------------------------------------
  it('[R9-P2-1] zeroes detached detail canvases, evicted card caches, and all canvases on codexModal destroy() while preserving O(1) reopen cache', () => {
    const dom = installFakeDom();
    const previewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const codex = mountCodexModal(dom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });

    codex.open(previewVm.codex);
    const detailPane = dom.host.findAll((el) => el.className.includes('nc-codex-detail'))[0]!;
    const firstDetailCanvases = detailPane.findAll((el) => el.tagName === 'CANVAS');
    expect(firstDetailCanvases.length).toBe(3);
    expect(firstDetailCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    // 1. Clicking another card replaces detailPane -> prior 3 detail canvases MUST be zeroed!
    const cards = dom.host.findAll((el) => el.className.includes('nc-codex-card') && el.tagName === 'BUTTON');
    expect(cards.length).toBeGreaterThanOrEqual(3);
    cards[1]!.dispatchEvent({ type: 'click', target: cards[1]! });
    for (const c of firstDetailCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    const secondDetailCanvases = detailPane.findAll((el) => el.tagName === 'CANVAS');
    expect(secondDetailCanvases.length).toBe(3);
    expect(secondDetailCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    // 2. O(1) close + reopen with unchanged codex preserves card cache & live detail canvases without recreating canvases
    const canvasCountBeforeReopen = dom.createdCanvases.length;
    codex.close();
    codex.open(previewVm.codex);
    expect(dom.createdCanvases.length).toBe(canvasCountBeforeReopen);
    expect(secondDetailCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    // 2b. update() while closed defers rendering until reopen and does not double-zero live canvases
    codex.close();
    codex.update(previewVm.codex);
    expect(secondDetailCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    codex.open(previewVm.codex);

    // 3. Updating a species entry overwrites its cardCacheBySpecies slot -> old 3 card canvases MUST be zeroed!
    const targetEntry = previewVm.codex.entries[0]!;
    const oldCard = dom.host.findAll(
      (el) => el.tagName === 'BUTTON' && el.dataset.speciesId === targetEntry.speciesId,
    )[0]!;
    const oldCardCanvases = oldCard.findAll((el) => el.tagName === 'CANVAS');
    expect(oldCardCanvases.length).toBe(3);
    expect(oldCardCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    const updatedCodex: CodexView = {
      ...previewVm.codex,
      entries: previewVm.codex.entries.map((entry, idx) =>
        idx === 0
          ? {
              ...entry,
              discovered: true,
              boundCount: entry.boundCount + 1,
            }
          : entry,
      ),
    };
    codex.update(updatedCodex);
    for (const c of oldCardCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // 3b. Removing a species from codex.entries prunes its cardCacheBySpecies entry and zeroes its 3 canvases!
    const removedSpeciesId = updatedCodex.entries[1]!.speciesId;
    const removedCard = dom.host.findAll(
      (el) => el.tagName === 'BUTTON' && el.dataset.speciesId === removedSpeciesId,
    )[0]!;
    const removedCardCanvases = removedCard.findAll((el) => el.tagName === 'CANVAS');
    expect(removedCardCanvases.length).toBe(3);
    expect(removedCardCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    const prunedCodex: CodexView = {
      ...updatedCodex,
      entries: updatedCodex.entries.filter((e) => e.speciesId !== removedSpeciesId),
    };
    codex.update(prunedCodex);
    for (const c of removedCardCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // 3c. Empty entry list triggers renderDetailPanel(null) -> prior detail canvases MUST be zeroed!
    const liveDetailBeforeEmpty = detailPane.findAll((el) => el.tagName === 'CANVAS');
    expect(liveDetailBeforeEmpty.length).toBe(3);
    codex.update({ ...prunedCodex, entries: [] });
    for (const c of liveDetailBeforeEmpty) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Re-populate entries then test idempotent destroy() zeroes EVERY canvas created by codexModal
    codex.update(updatedCodex);
    codex.destroy();
    codex.destroy();
    const leaked = dom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked.length).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // [R9-P2-2] hud zeroes detached relic canvases on renderRelics() and all HUD canvases on destroy()
  // ---------------------------------------------------------------------------
  it('[R9-P2-2] zeroes detached relic icon canvases on renderRelics() rebuild and zeroes all HUD canvases on destroy()', () => {
    const dom = installFakeDom();
    const dungeonVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(dom.host as unknown as HTMLElement);

    const relicA: RelicView = {
      id: 'relic_a',
      name: '古镜残片',
      category: 'combat',
      upside: '伤害 +10%',
      downside: '敌意 +2',
      charges: 2,
      active: true,
    };
    const relicB: RelicView = {
      id: 'relic_b',
      name: '铜铃旧穗',
      category: 'pact',
      upside: '结契率 +15%',
      downside: '防御 -1',
      charges: null,
      active: true,
    };
    const relicC: RelicView = {
      id: 'relic_c',
      name: '引路石灯',
      category: 'dungeon',
      upside: '视野 +1',
      downside: '速度 -1',
      charges: 1,
      active: true,
    };

    // Exercise dungeon phase first so minimapCanvas is genuinely drawn & non-default sized
    hud.update({ ...dungeonVm, relics: [relicA, relicB] }, { isPreview: false });
    const minimapCanvas = dom.host.findAll((el) => el.className.includes('nc-minimap-canvas'))[0]!;
    expect(minimapCanvas.width).toBeGreaterThan(0);
    expect(minimapCanvas.height).toBeGreaterThan(0);
    expect(minimapCanvas.width).not.toBe(300);

    // Switch to battle phase with identical relic signature -> relic canvases MUST stay live & un-rebuilt
    const relicList = dom.host.findAll((el) => el.className.includes('nc-relic-list'))[0]!;
    const firstRelicCanvases = relicList.findAll((el) => el.tagName === 'CANVAS');
    expect(firstRelicCanvases.length).toBe(2);
    expect(firstRelicCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    hud.update({ ...battleVm, relics: [relicA, relicB] }, { isPreview: false });
    expect(firstRelicCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);
    expect(relicList.findAll((el) => el.tagName === 'CANVAS')).toEqual(firstRelicCanvases);

    // Rebuild relic list with a 3rd relic -> prior 2 detached relic canvases MUST be zeroed!
    hud.update({ ...battleVm, relics: [relicA, relicB, relicC] }, { isPreview: false });
    for (const c of firstRelicCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    const secondRelicCanvases = relicList.findAll((el) => el.tagName === 'CANVAS');
    expect(secondRelicCanvases.length).toBe(3);
    expect(secondRelicCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    // Clearing relics -> prior 3 detached relic canvases MUST be zeroed!
    hud.update({ ...battleVm, relics: [] }, { isPreview: false });
    for (const c of secondRelicCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }

    // Re-populate one relic, then idempotent destroy() -> EVERY HUD canvas (minimap, legend, slots, factors, relics) MUST be zeroed!
    hud.update({ ...dungeonVm, relics: [relicA] }, { isPreview: false });
    expect(minimapCanvas.width).toBeGreaterThan(0);

    hud.destroy();
    hud.destroy();
    expect(minimapCanvas.width).toBe(0);
    expect(minimapCanvas.height).toBe(0);
    const leaked = dom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked.length).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // [R9-P2-3] settlementOverlay zeroes newly-bound beast canvases on rebuild, hide(null), and destroy()
  // ---------------------------------------------------------------------------
  it('[R9-P2-3] zeroes bound-beast canvases on settlement rebuild, update(null) close, and destroy()', () => {
    const dom = installFakeDom();
    const previewVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: () => {},
      onOpenCodex: () => {},
    });

    const baseSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 42,
      battlesWon: 3,
      pactsSucceeded: 2,
      pactsAttempted: 3,
      relicsCollected: 1,
      newlyBoundSpecies: ['檐鸣兽', '苔蚀兽'],
      newlyBoundBeasts: [
        { speciesId: 'echo_eave', name: '檐鸣兽', clan: 'echo', element: 'metal' },
        { speciesId: 'corrode_moss', name: '苔蚀兽', clan: 'corrode', element: 'wood' },
      ],
      deathCauseName: '锈蚀兽',
    };

    overlay.update(baseSettlement, previewVm.codex, false);
    const boundList = dom.host.findAll((el) => el.className.includes('nc-settlement-bound-list'))[0]!;
    const firstCanvases = boundList.findAll((el) => el.tagName === 'CANVAS');
    expect(firstCanvases.length).toBe(2);
    expect(firstCanvases.every((c) => c.width > 0 && c.height > 0)).toBe(true);

    // 1. Rebuild with different settlement -> prior 2 detached canvases MUST be zeroed!
    const nextSettlement: SettlementView = {
      ...baseSettlement,
      outcome: 'victory',
      floorReached: 5,
      newlyBoundSpecies: ['烬烛兽'],
      newlyBoundBeasts: [
        { speciesId: 'ember_candle', name: '烬烛兽', clan: 'ember', element: 'fire' },
      ],
    };
    overlay.update(nextSettlement, previewVm.codex, false);
    for (const c of firstCanvases) {
      expect(c.width).toBe(0);
      expect(c.height).toBe(0);
    }
    const secondCanvases = boundList.findAll((el) => el.tagName === 'CANVAS');
    expect(secondCanvases.length).toBe(1);
    expect(secondCanvases[0]!.width).toBeGreaterThan(0);

    // 2. Closing via update(null, ...) MUST zero canvases and clear boundList!
    overlay.update(null, previewVm.codex, false);
    expect(secondCanvases[0]!.width).toBe(0);
    expect(secondCanvases[0]!.height).toBe(0);
    expect(boundList.children.length).toBe(0);

    // 3. Re-opening with the IDENTICAL signature (nextSettlement) MUST rebuild live canvases cleanly (proving lastRenderSignature was reset),
    //    and a repeated identical update() while open MUST NOT zero or rebuild them.
    overlay.update(nextSettlement, previewVm.codex, false);
    const reopenedCanvases = boundList.findAll((el) => el.tagName === 'CANVAS');
    expect(reopenedCanvases.length).toBe(1);
    expect(reopenedCanvases[0]!.width).toBeGreaterThan(0);
    expect(reopenedCanvases[0]!.height).toBeGreaterThan(0);

    overlay.update(nextSettlement, previewVm.codex, false);
    expect(boundList.findAll((el) => el.tagName === 'CANVAS')).toEqual(reopenedCanvases);
    expect(reopenedCanvases[0]!.width).toBeGreaterThan(0);

    // 4. Idempotent destroy() MUST zero every canvas ever created!
    overlay.destroy();
    overlay.destroy();
    const leaked = dom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked.length).toBe(0);
  });

  // ---------------------------------------------------------------------------
  // [R9-P2-4] storage.ts rejects wall-trapped stairs/encounters/shrines & un-unlockable stairsUnlocked=false saves
  // ---------------------------------------------------------------------------
  it('[R9-P2-4] rejects tampered saves with stairs/encounters/shrines on walls or stairsUnlocked=false without an unresolved boss', () => {
    const base = createRun(20260418, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      shrineChoiceMode: true,
    });
    const wallPos = findWallPos(base);

    // Sanity: legitimate Floor 1 save loads as 'ok'
    const validStorage = createMemoryStorage();
    expect(saveRunState(base, validStorage).ok).toBe(true);
    expect(loadRunSave(validStorage).status).toBe('ok');

    // 1. stairsPos on a 'wall' tile -> permanent descend soft-lock -> MUST reject
    const s1 = createMemoryStorage();
    writeRawRunPayload(s1, {
      ...base,
      dungeon: {
        ...base.dungeon,
        stairsPos: wallPos,
      },
    });
    expect(loadRunSave(s1).status).toBe('corrupted');

    // 2. Unresolved encounter on a 'wall' tile -> unreachable boss/encounter -> MUST reject
    expect(base.dungeon.encounters.length).toBeGreaterThan(0);
    const s2 = createMemoryStorage();
    writeRawRunPayload(s2, {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: base.dungeon.encounters.map((e, i) =>
          i === 0 ? { ...e, pos: wallPos, resolved: false } : e,
        ),
      },
    });
    expect(loadRunSave(s2).status).toBe('corrupted');

    // 3. Resolved encounter on a 'wall' tile -> impossible geometry -> MUST reject
    const s3 = createMemoryStorage();
    writeRawRunPayload(s3, {
      ...base,
      dungeon: {
        ...base.dungeon,
        encounters: base.dungeon.encounters.map((e, i) =>
          i === 0 ? { ...e, pos: wallPos, resolved: true } : e,
        ),
      },
    });
    expect(loadRunSave(s3).status).toBe('corrupted');

    // 4. Shrine on a 'wall' tile -> unreachable shrine -> MUST reject
    expect(base.dungeon.shrines.length).toBeGreaterThan(0);
    const s4 = createMemoryStorage();
    writeRawRunPayload(s4, {
      ...base,
      dungeon: {
        ...base.dungeon,
        shrines: base.dungeon.shrines.map((sh, i) => (i === 0 ? { ...sh, pos: wallPos } : sh)),
      },
    });
    expect(loadRunSave(s4).status).toBe('corrupted');

    // 5. Boss floor with stairsUnlocked: false but NO unresolved boss encounter -> permanent stairs_locked soft-lock -> MUST reject
    const s5 = createMemoryStorage();
    writeRawRunPayload(s5, {
      ...base,
      dungeon: {
        ...base.dungeon,
        isBossFloor: true,
        stairsUnlocked: false,
        encounters: base.dungeon.encounters.map((e) => ({ ...e, tier: 'common', resolved: false })),
      },
    });
    expect(loadRunSave(s5).status).toBe('corrupted');

    // 6. Boss floor with stairsUnlocked: false where the only boss encounter is already resolved -> MUST reject
    const s6 = createMemoryStorage();
    writeRawRunPayload(s6, {
      ...base,
      dungeon: {
        ...base.dungeon,
        isBossFloor: true,
        stairsUnlocked: false,
        encounters: base.dungeon.encounters.map((e, i) =>
          i === 0 ? { ...e, tier: 'boss', resolved: true } : e,
        ),
      },
    });
    expect(loadRunSave(s6).status).toBe('corrupted');

    // 7. Non-boss floor with stairsUnlocked: false -> permanent stairs_locked soft-lock -> MUST reject
    const s7 = createMemoryStorage();
    writeRawRunPayload(s7, {
      ...base,
      dungeon: {
        ...base.dungeon,
        isBossFloor: false,
        stairsUnlocked: false,
      },
    });
    expect(loadRunSave(s7).status).toBe('corrupted');

    // 8. Duplicate encounter.id (soft-lock bypass where [0] is resolved & [1] is unresolved boss) -> MUST reject!
    expect(base.dungeon.encounters.length).toBeGreaterThanOrEqual(2);
    const s8 = createMemoryStorage();
    writeRawRunPayload(s8, {
      ...base,
      dungeon: {
        ...base.dungeon,
        isBossFloor: true,
        stairsUnlocked: false,
        encounters: base.dungeon.encounters.map((e, i) =>
          i === 0
            ? { ...e, id: 'dup-enc-0', tier: 'common', resolved: true }
            : i === 1
              ? { ...e, id: 'dup-enc-0', tier: 'boss', resolved: false }
              : e,
        ),
      },
    });
    expect(loadRunSave(s8).status).toBe('corrupted');

    // 9. Duplicate shrine.id (infinite-claim / ambiguous pendingShrineOffer exploit) -> MUST reject!
    const s9 = createMemoryStorage();
    const firstShrine = base.dungeon.shrines[0]!;
    writeRawRunPayload(s9, {
      ...base,
      dungeon: {
        ...base.dungeon,
        shrines: [
          { ...firstShrine, id: 'dup-shrine-0', claimed: true },
          { ...firstShrine, id: 'dup-shrine-0', claimed: false },
        ],
      },
    });
    expect(loadRunSave(s9).status).toBe('corrupted');

    // 10. Legitimate Floor 3 boss floor (phase === 'explore' AND active phase === 'battle' with stairsUnlocked: false) MUST STILL load as 'ok'!
    let floor3 = base;
    for (let f = 1; f < 3; f += 1) {
      floor3 = step(
        {
          ...floor3,
          dungeon: {
            ...floor3.dungeon,
            playerPos: floor3.dungeon.stairsPos,
            stairsUnlocked: true,
          },
        },
        { type: 'descend' },
        CONTENT_PACK,
      );
    }
    expect(floor3.floor).toBe(3);
    expect(floor3.dungeon.isBossFloor).toBe(true);
    expect(floor3.dungeon.stairsUnlocked).toBe(false);
    const validBossStorage = createMemoryStorage();
    expect(saveRunState(floor3, validBossStorage).ok).toBe(true);
    expect(loadRunSave(validBossStorage).status).toBe('ok');

    // Enter active boss battle on Floor 3 and verify mid-battle save loads as 'ok'!
    const bossEnc = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    expect(bossEnc).toBeDefined();
    const dirs: readonly [
      'up' | 'right' | 'down' | 'left',
      number,
      number,
    ][] = [
      ['right', -1, 0],
      ['left', 1, 0],
      ['down', 0, -1],
      ['up', 0, 1],
    ];
    let bossBattleState: RunState | null = null;
    for (const [dir, dx, dy] of dirs) {
      const px = bossEnc.pos.x + dx;
      const py = bossEnc.pos.y + dy;
      if (
        px >= 0 &&
        py >= 0 &&
        px < floor3.dungeon.width &&
        py < floor3.dungeon.height &&
        floor3.dungeon.tiles[py * floor3.dungeon.width + px] !== 'wall'
      ) {
        const adjacent: RunState = {
          ...floor3,
          dungeon: {
            ...floor3.dungeon,
            playerPos: { x: px, y: py },
            encounters: floor3.dungeon.encounters.map((e) =>
              e.id === bossEnc.id ? e : { ...e, resolved: true },
            ),
          },
        };
        const entered = step(adjacent, { type: 'move', dir }, CONTENT_PACK);
        if (entered.phase === 'battle') {
          bossBattleState = entered;
          break;
        }
      }
    }
    expect(bossBattleState).not.toBeNull();
    expect(bossBattleState!.phase).toBe('battle');
    expect(bossBattleState!.dungeon.stairsUnlocked).toBe(false);
    const validBossBattleStorage = createMemoryStorage();
    expect(saveRunState(bossBattleState!, validBossBattleStorage).ok).toBe(true);
    expect(loadRunSave(validBossBattleStorage).status).toBe('ok');
  });
});
