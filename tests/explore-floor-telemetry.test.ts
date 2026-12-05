import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { VIEWPORT } from '../src/render/coords';
import { computeRoamerScoutPillRect } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type SanctuaryNode,
  type ShrineNode,
  type TileKind,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { FloorTelemetryView, UiViewModel } from '../src/ui/viewModel';

const FORBIDDEN_TERMS_RE =
  /野兽|收服|驯兽|捕兽|精灵|捕获|捕捉|抓捕|图鉴|道馆|训练家|训练师/;

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (!Object.isFrozen(value)) {
    Object.freeze(value);
  }
  for (const key of Object.keys(value)) {
    const child = (value as Record<string, unknown>)[key];
    if (child !== null && typeof child === 'object') {
      deepFreeze(child);
    }
  }
  return value;
}

/**
 * Builds a deterministic 5x5 dungeon floor with a 3x3 walkable interior (9 walkable tiles, 16 outer walls).
 * Coordinates:
 * - Walkable interior: x in [1..3], y in [1..3]
 * - Default playerPos: (1, 1), stairsPos: (3, 3) (`stairs_down`)
 */
function buildSyntheticFloor(overrides?: {
  readonly width?: number;
  readonly height?: number;
  readonly floorIndex?: number;
  readonly isBossFloor?: boolean;
  readonly stairsUnlocked?: boolean;
  readonly tiles?: readonly TileKind[];
  readonly exploredCoords?: readonly (readonly [number, number])[];
  readonly visibleCoords?: readonly (readonly [number, number])[];
  readonly shrines?: readonly ShrineNode[];
  readonly sanctuaries?: readonly SanctuaryNode[];
  readonly encounters?: readonly EncounterNode[];
  readonly stairsPos?: { readonly x: number; readonly y: number };
}): DungeonFloor {
  const width = overrides?.width ?? 5;
  const height = overrides?.height ?? 5;
  const stairsPos = overrides?.stairsPos ?? { x: 3, y: 3 };
  const total = Math.max(0, width * height);

  const tiles: TileKind[] = overrides?.tiles
    ? [...overrides.tiles]
    : Array.from({ length: total }, (_, idx) => {
        const x = idx % width;
        const y = Math.floor(idx / width);
        if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
          return 'wall';
        }
        if (x === stairsPos.x && y === stairsPos.y) {
          return 'stairs_down';
        }
        return 'floor';
      });

  const explored = new Array<boolean>(total).fill(false);
  for (const [x, y] of overrides?.exploredCoords ?? []) {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      explored[y * width + x] = true;
    }
  }

  const visible = new Array<boolean>(total).fill(false);
  for (const [x, y] of overrides?.visibleCoords ?? []) {
    if (x >= 0 && x < width && y >= 0 && y < height) {
      visible[y * width + x] = true;
    }
  }

  return {
    width,
    height,
    floorIndex: overrides?.floorIndex ?? 1,
    isBossFloor: overrides?.isBossFloor ?? false,
    stairsUnlocked: overrides?.stairsUnlocked ?? true,
    tiles,
    rooms: [
      {
        id: 0,
        x: 1,
        y: 1,
        width: Math.max(1, width - 2),
        height: Math.max(1, height - 2),
        center: { x: 2, y: 2 },
        kind: 'spawn',
      },
    ],
    playerPos: { x: 1, y: 1 },
    stairsPos,
    encounters: overrides?.encounters ?? [],
    shrines: overrides?.shrines ?? [],
    sanctuaries: overrides?.sanctuaries ?? [],
    visionRadius: 5,
    visible,
    explored,
  };
}

// =============================================================================
// Minimal Headless DOM Harness for HUD Telemetry & Memoization Tests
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
    if (target === this) {
      return true;
    }
    for (const child of this.children) {
      if (child.contains(target)) {
        return true;
      }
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

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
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
    if (this.children.length === 0) {
      return this._textContent;
    }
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
  public scrollIntoView(): void {}
  public getContext(): null {
    return null;
  }

  public closest(_selector: string): FakeElement | null {
    return null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) {
        out.push(node);
      }
      for (const child of node.children) {
        visit(child);
      }
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  readonly windowListeners: ListenerEntry[];
  readonly documentListeners: ListenerEntry[];
  readonly restore: () => void;
}

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom(): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const windowListeners: ListenerEntry[] = [];
  const documentListeners: ListenerEntry[] = [];

  const fakeDocument = {
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(type: string, listener: (event: unknown) => void): void {
      documentListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      const idx = documentListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) {
        documentListeners.splice(idx, 1);
      }
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void): void {
      windowListeners.push({ type, listener });
    },
    removeEventListener(type: string, listener: (event: unknown) => void): void {
      const idx = windowListeners.findIndex((e) => e.type === type && e.listener === listener);
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const host = new FakeElement('div');
  return {
    host,
    windowListeners,
    documentListeners,
    restore() {
      for (const key of GLOBAL_DOM_KEYS) {
        const desc = prevDescriptors.get(key);
        if (desc === undefined) {
          Reflect.deleteProperty(globalThis, key);
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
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
// 1. Pure computeFloorTelemetry Anti-Spoiler & State Transition Tests
// =============================================================================

describe('computeFloorTelemetry — strict anti-spoiler invariants & accuracy', () => {
  it('never leaks unexplored shrines, sanctuaries, or stairs lock status', () => {
    const floor = deepFreeze(
      buildSyntheticFloor({
        isBossFloor: true,
        stairsUnlocked: false,
        exploredCoords: [
          [1, 1],
          [0, 0], // wall explored should not inflate walkable exploredPct
        ],
        visibleCoords: [
          [2, 1], // even if visible were out-of-sync, strict anti-spoiler checks explored === true
          [1, 2],
          [3, 3],
        ],
        shrines: [
          { id: 'shrine_hidden_1', pos: { x: 2, y: 1 }, claimed: false },
          { id: 'shrine_hidden_2', pos: { x: 2, y: 2 }, claimed: false },
        ],
        sanctuaries: [{ id: 'sanc_hidden', pos: { x: 1, y: 2 }, used: false }],
        encounters: [
          {
            id: 'enc_1',
            speciesId: 'corrode_moss',
            pos: { x: 2, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: false,
          },
          {
            id: 'enc_boss',
            speciesId: 'boss_ruin_warden',
            pos: { x: 3, y: 2 },
            tier: 'boss',
            aiState: 'idle',
            aggroRadius: 6,
            resolved: false,
          },
          {
            id: 'enc_defeated',
            speciesId: 'echo_eave',
            pos: { x: 1, y: 3 },
            tier: 'common',
            aiState: 'idle',
            aggroRadius: 5,
            resolved: true,
          },
        ],
      }),
    );

    const telemetry = computeFloorTelemetry(floor);
    // 1 of 9 walkable tiles explored => Math.floor(100 / 9) = 11
    expect(telemetry.exploredPct).toBe(11);
    expect(Number.isInteger(telemetry.exploredPct)).toBe(true);
    // 2 undefeated roamers (enc_1 + enc_boss), defeated enc_defeated excluded
    expect(telemetry.remainingRoamers).toBe(2);
    // Anti-spoiler: unexplored shrines & sanctuaries MUST stay 0
    expect(telemetry.discoveredUnclaimedRelics).toBe(0);
    expect(telemetry.discoveredUnclaimedSanctuaries).toBe(0);
    // Anti-spoiler: unexplored boss-locked stairs MUST report 'undiscovered' (never leak lock status)
    expect(telemetry.stairsStatus).toBe('undiscovered');
    expect(telemetry.stairsLabel).toBe('石阶·未寻');
  });

  it('counts explored unclaimed shrines & sanctuaries accurately and drops to 0 once claimed/used', () => {
    const partiallyExplored = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1], // shrine_1 explored
        [1, 2], // sanc_1 explored
      ],
      shrines: [
        { id: 'shrine_1', pos: { x: 2, y: 1 }, claimed: false },
        { id: 'shrine_2_hidden', pos: { x: 3, y: 1 }, claimed: false },
      ],
      sanctuaries: [
        { id: 'sanc_1', pos: { x: 1, y: 2 }, used: false },
        { id: 'sanc_2_hidden', pos: { x: 3, y: 2 }, used: false },
      ],
    });

    const t1 = computeFloorTelemetry(partiallyExplored);
    // 3 / 9 walkable explored => 33%
    expect(t1.exploredPct).toBe(33);
    expect(t1.discoveredUnclaimedRelics).toBe(1);
    expect(t1.discoveredUnclaimedSanctuaries).toBe(1);

    // Reveal the second shrine & sanctuary too -> counts rise to 2 & 2
    const bothExplored = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1],
        [3, 1],
        [1, 2],
        [3, 2],
      ],
      shrines: partiallyExplored.shrines,
      sanctuaries: partiallyExplored.sanctuaries,
    });
    const t2 = computeFloorTelemetry(bothExplored);
    expect(t2.exploredPct).toBe(55); // Math.floor(500 / 9) = 55
    expect(t2.discoveredUnclaimedRelics).toBe(2);
    expect(t2.discoveredUnclaimedSanctuaries).toBe(2);

    // Claim both shrines and use both sanctuaries -> counts drop to 0
    const allClaimed = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1],
        [3, 1],
        [1, 2],
        [3, 2],
      ],
      shrines: partiallyExplored.shrines.map((s) => ({ ...s, claimed: true })),
      sanctuaries: (partiallyExplored.sanctuaries ?? []).map((s) => ({ ...s, used: true })),
    });
    const t3 = computeFloorTelemetry(allClaimed);
    expect(t3.discoveredUnclaimedRelics).toBe(0);
    expect(t3.discoveredUnclaimedSanctuaries).toBe(0);
  });

  it('transitions stairs cleanly: undiscovered -> locked_boss -> unlocked (and Floor 1 starts unlocked once discovered)', () => {
    // Boss floor (Floor 3): undiscovered -> locked_boss -> unlocked
    const bossUndiscovered = buildSyntheticFloor({
      floorIndex: 3,
      isBossFloor: true,
      stairsUnlocked: false,
      exploredCoords: [[1, 1]],
    });
    expect(computeFloorTelemetry(bossUndiscovered)).toMatchObject({
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });

    const bossDiscoveredLocked = buildSyntheticFloor({
      floorIndex: 3,
      isBossFloor: true,
      stairsUnlocked: false,
      exploredCoords: [
        [1, 1],
        [3, 3],
      ],
    });
    expect(computeFloorTelemetry(bossDiscoveredLocked)).toMatchObject({
      stairsStatus: 'locked_boss',
      stairsLabel: '石阶·镇守锁',
    });

    const bossUnlocked = buildSyntheticFloor({
      floorIndex: 3,
      isBossFloor: true,
      stairsUnlocked: true,
      exploredCoords: [
        [1, 1],
        [3, 3],
      ],
    });
    expect(computeFloorTelemetry(bossUnlocked)).toMatchObject({
      stairsStatus: 'unlocked',
      stairsLabel: '石阶·已启',
    });

    // Floor 1 (non-boss, stairsUnlocked: true): undiscovered before finding, unlocked immediately when explored
    const floor1Undiscovered = buildSyntheticFloor({
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      exploredCoords: [[1, 1]],
    });
    expect(computeFloorTelemetry(floor1Undiscovered)).toMatchObject({
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });

    const floor1Discovered = buildSyntheticFloor({
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      exploredCoords: [
        [1, 1],
        [3, 3],
      ],
    });
    expect(computeFloorTelemetry(floor1Discovered)).toMatchObject({
      stairsStatus: 'unlocked',
      stairsLabel: '石阶·已启',
    });
  });

  it('computes pure integer exploredPct 0..100 across empty, partial, full, and malformed grids defensively', () => {
    // Full exploration of all 9 walkable tiles (even if outer walls are NOT explored) -> 100%
    const allWalkableExplored = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [2, 1],
        [3, 1],
        [1, 2],
        [2, 2],
        [3, 2],
        [1, 3],
        [2, 3],
        [3, 3],
      ],
    });
    expect(computeFloorTelemetry(allWalkableExplored).exploredPct).toBe(100);

    // Zero walkable tiles (all walls) -> 0%, never NaN
    const allWalls = buildSyntheticFloor({
      tiles: new Array<TileKind>(25).fill('wall'),
      exploredCoords: [[2, 2]],
    });
    expect(computeFloorTelemetry(allWalls).exploredPct).toBe(0);

    // Empty 0x0 grid -> safe zeros
    const emptyFloor = buildSyntheticFloor({
      width: 0,
      height: 0,
      tiles: [],
      stairsPos: { x: 0, y: 0 },
    });
    expect(computeFloorTelemetry(emptyFloor)).toEqual({
      exploredPct: 0,
      remainingRoamers: 0,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });

    // Malformed / NaN / out-of-bounds coordinates -> never throws, never NaN, never negative
    const malformed = {
      width: Number.NaN,
      height: -5,
      floorIndex: 1,
      isBossFloor: false,
      stairsUnlocked: true,
      tiles: ['floor', 'corridor'] as readonly TileKind[],
      rooms: [],
      playerPos: { x: -1, y: Number.NaN },
      stairsPos: { x: 99, y: -3 },
      encounters: [
        {
          id: 'e1',
          speciesId: 'corrode_moss',
          pos: { x: 0, y: 0 },
          tier: 'common' as const,
          aiState: 'idle' as const,
          aggroRadius: 5,
          resolved: false,
        },
      ],
      shrines: [{ id: 's1', pos: { x: Number.NaN, y: 0 }, claimed: false }],
      sanctuaries: [{ id: 'h1', pos: { x: 100, y: 100 }, used: false }],
      visionRadius: 5,
      visible: [],
      explored: [],
    } as unknown as DungeonFloor;

    const safeResult = computeFloorTelemetry(malformed);
    expect(safeResult.exploredPct).toBe(0);
    expect(safeResult.remainingRoamers).toBe(1);
    expect(safeResult.discoveredUnclaimedRelics).toBe(0);
    expect(safeResult.discoveredUnclaimedSanctuaries).toBe(0);
    expect(safeResult.stairsStatus).toBe('undiscovered');
    expect(safeResult.stairsLabel).toBe('石阶·未寻');

    // [P2-3] Fractional coordinates (e.g. { x: 1.9, y: 2.1 }) and null/unknown tiles must be strictly rejected
    const fractionalAndBadTiles = buildSyntheticFloor({
      exploredCoords: [
        [1, 1],
        [1, 2],
        [2, 2],
      ],
      shrines: [{ id: 'shrine_frac', pos: { x: 1.9, y: 2.1 }, claimed: false }],
      sanctuaries: [{ id: 'sanc_frac', pos: { x: 1.5, y: 1.5 }, used: false }],
      stairsPos: { x: 2.4, y: 2.7 },
      tiles: [
        'wall', 'wall', 'wall', 'wall', 'wall',
        'wall', 'floor', null as unknown as TileKind, 'bogus_tile' as unknown as TileKind, 'wall',
        'wall', 'corridor', 'floor', 'wall', 'wall',
        'wall', 'wall', 'wall', 'wall', 'wall',
        'wall', 'wall', 'wall', 'wall', 'wall',
      ],
    });
    const strictResult = computeFloorTelemetry(fractionalAndBadTiles);
    // Only 3 valid walkable tiles exist: (1,1) floor, (1,2) corridor, (2,2) floor — all 3 explored => 100%
    // (null and 'bogus_tile' must NOT be treated as walkable!)
    expect(strictResult.exploredPct).toBe(100);
    expect(strictResult.discoveredUnclaimedRelics).toBe(0);
    expect(strictResult.discoveredUnclaimedSanctuaries).toBe(0);
    expect(strictResult.stairsStatus).toBe('undiscovered');
    expect(strictResult.stairsLabel).toBe('石阶·未寻');
  });
});

// =============================================================================
// 2. LiveAdapter Wiring Tests
// =============================================================================

describe('LiveAdapter projectDungeon -> floorTelemetry wiring', () => {
  it('populates floorTelemetry accurately on real createRun() state and updates on live transitions', () => {
    const run = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
      sanctuaryMode: true,
    });

    let currentState: RunState = run;
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

    const vm1 = source.getSnapshot();
    const expected1 = computeFloorTelemetry(run.dungeon);
    expect(vm1.dungeon.floorTelemetry).toEqual(expected1);
    // [P2-1] DungeonView.exploredPct must stay strictly unified with floorTelemetry.exploredPct
    expect(vm1.dungeon.exploredPct).toBe(vm1.dungeon.floorTelemetry?.exploredPct);
    expect(vm1.dungeon.floorTelemetry?.exploredPct).toBeGreaterThan(0);
    expect(vm1.dungeon.floorTelemetry?.exploredPct).toBeLessThanOrEqual(100);
    expect(vm1.dungeon.floorTelemetry?.remainingRoamers).toBe(
      run.dungeon.encounters.filter((e) => !e.resolved).length,
    );

    // Unchanged state preserves cached dungeon & floorTelemetry reference
    const vm1Cached = source.getSnapshot();
    expect(vm1Cached.dungeon.floorTelemetry).toBe(vm1.dungeon.floorTelemetry);

    // Claiming a discovered shrine via synthetic live projection immediately drops discoveredUnclaimedRelics
    const firstShrine = run.dungeon.shrines[0];
    expect(firstShrine).toBeDefined();
    if (firstShrine) {
      const shrineIdx = firstShrine.pos.y * run.dungeon.width + firstShrine.pos.x;
      const revealedExplored = [...run.dungeon.explored];
      revealedExplored[shrineIdx] = true;

      const withRevealedShrine: RunState = {
        ...run,
        dungeon: {
          ...run.dungeon,
          explored: revealedExplored,
        },
      };
      const vmRevealed = projectRunStateToViewModel(withRevealedShrine, { content: CONTENT_PACK });
      expect(vmRevealed.dungeon.floorTelemetry?.discoveredUnclaimedRelics).toBeGreaterThanOrEqual(1);

      const withClaimedShrine: RunState = {
        ...withRevealedShrine,
        dungeon: {
          ...withRevealedShrine.dungeon,
          shrines: withRevealedShrine.dungeon.shrines.map((s) =>
            s.id === firstShrine.id ? { ...s, claimed: true } : s,
          ),
        },
      };
      const vmClaimed = projectRunStateToViewModel(withClaimedShrine, { content: CONTENT_PACK });
      expect(vmClaimed.dungeon.floorTelemetry?.discoveredUnclaimedRelics).toBe(
        (vmRevealed.dungeon.floorTelemetry?.discoveredUnclaimedRelics ?? 1) - 1,
      );
    }

    // Descend to Floor 3 (Boss floor) via live step and verify stairs status progression
    const atFloor1Stairs: RunState = {
      ...run,
      dungeon: { ...run.dungeon, playerPos: run.dungeon.stairsPos, stairsUnlocked: true },
    };
    const floor2 = step(atFloor1Stairs, { type: 'descend' }, CONTENT_PACK);
    const atFloor2Stairs: RunState = {
      ...floor2,
      dungeon: { ...floor2.dungeon, playerPos: floor2.dungeon.stairsPos, stairsUnlocked: true },
    };
    const floor3 = step(atFloor2Stairs, { type: 'descend' }, CONTENT_PACK);
    expect(floor3.floor).toBe(3);
    expect(floor3.dungeon.isBossFloor).toBe(true);
    expect(floor3.dungeon.stairsUnlocked).toBe(false);

    const f3StairsIdx = floor3.dungeon.stairsPos.y * floor3.dungeon.width + floor3.dungeon.stairsPos.x;
    const f3HiddenExplored = [...floor3.dungeon.explored];
    f3HiddenExplored[f3StairsIdx] = false;
    currentState = {
      ...floor3,
      dungeon: { ...floor3.dungeon, explored: f3HiddenExplored },
    };
    expect(source.getSnapshot().dungeon.floorTelemetry?.stairsStatus).toBe('undiscovered');

    const f3RevealedExplored = [...floor3.dungeon.explored];
    f3RevealedExplored[f3StairsIdx] = true;
    currentState = {
      ...floor3,
      dungeon: { ...floor3.dungeon, explored: f3RevealedExplored },
    };
    expect(source.getSnapshot().dungeon.floorTelemetry?.stairsStatus).toBe('locked_boss');
    expect(source.getSnapshot().dungeon.floorTelemetry?.stairsLabel).toBe('石阶·镇守锁');

    currentState = {
      ...currentState,
      dungeon: { ...currentState.dungeon, stairsUnlocked: true },
    };
    expect(source.getSnapshot().dungeon.floorTelemetry?.stairsStatus).toBe('unlocked');
    expect(source.getSnapshot().dungeon.floorTelemetry?.stairsLabel).toBe('石阶·已启');

    // Live sanctuary resolution (step choose_sanctuary) drops discoveredUnclaimedSanctuaries to 0
    const sancFloor = floor2.dungeon.sanctuaries?.length ? floor2 : floor3;
    const firstSanc = sancFloor.dungeon.sanctuaries?.[0];
    if (firstSanc) {
      const sancIdx = firstSanc.pos.y * sancFloor.dungeon.width + firstSanc.pos.x;
      const hiddenExplored = [...sancFloor.dungeon.explored];
      hiddenExplored[sancIdx] = false;
      const hiddenVm = projectRunStateToViewModel(
        { ...sancFloor, dungeon: { ...sancFloor.dungeon, explored: hiddenExplored } },
        { content: CONTENT_PACK },
      );
      expect(hiddenVm.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);

      const seenExplored = [...sancFloor.dungeon.explored];
      seenExplored[sancIdx] = true;
      const pendingSancState: RunState = {
        ...sancFloor,
        sanctuaryMode: true,
        pendingSanctuaryId: firstSanc.id,
        dungeon: { ...sancFloor.dungeon, playerPos: firstSanc.pos, explored: seenExplored },
      };
      const seenVm = projectRunStateToViewModel(pendingSancState, { content: CONTENT_PACK });
      expect(seenVm.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(1);

      const resolvedSanc = step(
        pendingSancState,
        { type: 'choose_sanctuary', choice: 'meditate' },
        CONTENT_PACK,
      );
      const afterSancVm = projectRunStateToViewModel(resolvedSanc, { content: CONTENT_PACK });
      expect(afterSancVm.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);
    }
  });
});

// =============================================================================
// 3. HUD Rendering, Signature Memoization & Battle Auto-Hide Tests
// =============================================================================

describe('HUD .nc-floor-telemetry ribbon inside .nc-minimap-panel', () => {
  function buildExploreVm(floorTelemetry?: FloorTelemetryView): UiViewModel {
    const base = createPreviewViewModelSource('dungeon').getSnapshot();
    return {
      ...base,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...base.dungeon,
        ...(floorTelemetry !== undefined ? { floorTelemetry } : {}),
      },
    };
  }

  it('renders anti-spoiler telemetry chips inside .nc-minimap-panel, omits 0-count relics/sanctuaries, and memoizes DOM nodes', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);

    // 1. Explore with 0 discovered relics/sanctuaries and undiscovered stairs
    const vmInitial = buildExploreVm({
      exploredPct: 24,
      remainingRoamers: 5,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });
    hud.update(vmInitial, { isPreview: false });

    const minimapPanel = activeDom.host.findByClass('nc-minimap-panel');
    expect(minimapPanel).not.toBeNull();
    expect(minimapPanel?.hidden).toBe(false);

    const telemetryEl = minimapPanel?.findByClass('nc-floor-telemetry') ?? null;
    expect(telemetryEl).not.toBeNull();
    expect(telemetryEl?.hidden).toBe(false);
    expect(telemetryEl?.getAttribute('aria-label')).toContain('已探明');
    expect(telemetryEl?.title).toContain('已探明');

    const initialChips = telemetryEl?.children ?? [];
    expect(initialChips.map((c) => c.textContent)).toEqual(['探索24%', '异兽5', '石阶·未寻']);
    expect(telemetryEl?.textContent).not.toContain('遗物');
    expect(telemetryEl?.textContent).not.toContain('憩息');
    expect(initialChips[0]?.className).toContain('nc-num');
    expect(initialChips[1]?.className).toContain('nc-num');
    expect(initialChips[2]?.className).toContain('nc-floor-chip--stairs-undiscovered');

    // 2. Signature memoization: identical telemetry (even on a freshly cloned ViewModel) must NOT rewrite DOM!
    const replaceSpy = vi.spyOn(telemetryEl!, 'replaceChildren');
    const vmClone = buildExploreVm({
      exploredPct: 24,
      remainingRoamers: 5,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    });
    hud.update(vmClone, { isPreview: false });
    expect(replaceSpy).not.toHaveBeenCalled();
    expect(telemetryEl?.children).toHaveLength(3);
    expect(telemetryEl?.children[0]).toBe(initialChips[0]);
    expect(telemetryEl?.children[1]).toBe(initialChips[1]);
    expect(telemetryEl?.children[2]).toBe(initialChips[2]);

    // 2b. [P2-2] Reference-identity zero-allocation fast path: repeating the exact same floorTelemetry ref
    // must short-circuit BEFORE even reading fields / trimming strings!
    const stairsLabelGetter = vi.fn(() => '石阶·未寻');
    const trackedTelemetry: FloorTelemetryView = {
      exploredPct: 24,
      remainingRoamers: 5,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      get stairsLabel() {
        return stairsLabelGetter();
      },
    };
    const vmSameRef = buildExploreVm(trackedTelemetry);
    hud.update(vmSameRef, { isPreview: false });
    expect(stairsLabelGetter).toHaveBeenCalledTimes(1);
    expect(replaceSpy).not.toHaveBeenCalled();
    hud.update(vmSameRef, { isPreview: false });
    expect(stairsLabelGetter).toHaveBeenCalledTimes(1);
    expect(replaceSpy).not.toHaveBeenCalled();

    // 3. Discover unclaimed relic + sanctuary + boss-locked stairs -> conditional amber/jade chips appear
    hud.update(
      buildExploreVm({
        exploredPct: 68,
        remainingRoamers: 2,
        discoveredUnclaimedRelics: 1,
        discoveredUnclaimedSanctuaries: 1,
        stairsStatus: 'locked_boss',
        stairsLabel: '石阶·镇守锁',
      }),
      { isPreview: false },
    );
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    const activeChips = telemetryEl?.children ?? [];
    expect(activeChips.map((c) => c.textContent)).toEqual([
      '探索68%',
      '异兽2',
      '遗物1',
      '憩息1',
      '石阶·镇守锁',
    ]);
    expect(activeChips[2]?.className).toContain('nc-floor-chip--relic');
    expect(activeChips[3]?.className).toContain('nc-floor-chip--sanctuary');
    expect(activeChips[4]?.className).toContain('nc-floor-chip--stairs-locked');

    // 4. Clear all roamers, claim relic & sanctuary, unlock stairs -> cleared roamer label + jade unlocked stairs
    hud.update(
      buildExploreVm({
        exploredPct: 100,
        remainingRoamers: 0,
        discoveredUnclaimedRelics: 0,
        discoveredUnclaimedSanctuaries: 0,
        stairsStatus: 'unlocked',
        stairsLabel: '石阶·已启',
      }),
      { isPreview: false },
    );
    const clearedChips = telemetryEl?.children ?? [];
    expect(clearedChips.map((c) => c.textContent)).toEqual(['探索100%', '异兽已清', '石阶·已启']);
    expect(clearedChips[1]?.className).toContain('nc-floor-chip--clear');
    expect(clearedChips[2]?.className).toContain('nc-floor-chip--stairs-unlocked');

    // 5. Battle phase & battle outro hide .nc-minimap-panel (and therefore .nc-floor-telemetry) cleanly
    const battleVm = createPreviewViewModelSource('battle').getSnapshot();
    hud.update(battleVm, { isPreview: false });
    expect(minimapPanel?.hidden).toBe(true);
    hud.update(vmInitial, { isPreview: false, inBattleOutro: true });
    expect(minimapPanel?.hidden).toBe(true);

    // 6. Minimap coord avoids duplicate/conflicting % when floorTelemetry is active, and handles malformed values defensively
    const minimapCoord = minimapPanel?.findByClass('nc-minimap-coord');
    hud.update(
      buildExploreVm({
        exploredPct: Number.NaN,
        remainingRoamers: -4,
        discoveredUnclaimedRelics: Number.NaN,
        discoveredUnclaimedSanctuaries: -1,
        stairsStatus: 'undiscovered',
        stairsLabel: '   ',
      }),
      { isPreview: false },
    );
    expect(minimapCoord?.textContent).toBe('(5, 4)');
    expect(telemetryEl?.children.map((c) => c.textContent)).toEqual([
      '探索0%',
      '异兽已清',
      '石阶·未寻',
    ]);

    // 7. Returning to explore without floorTelemetry hides .nc-floor-telemetry cleanly
    // and preserves legacy .nc-minimap-coord % fallback when exploredPct is provided
    const legacyExploreBase = buildExploreVm(undefined);
    hud.update(
      {
        ...legacyExploreBase,
        dungeon: {
          ...legacyExploreBase.dungeon,
          exploredPct: 42,
        },
      },
      { isPreview: false },
    );
    expect(minimapPanel?.hidden).toBe(false);
    expect(telemetryEl?.hidden).toBe(true);
    expect(telemetryEl?.children).toHaveLength(0);
    expect(minimapCoord?.textContent).toBe('(5, 4) · 42%');

    hud.destroy();
    expect(activeDom.windowListeners.length).toBe(0);
    expect(activeDom.documentListeners.length).toBe(0);
  });
});

// =============================================================================
// 4. Minimap Clearance Geometry, CSS Hygiene & Forbidden Term Audit
// =============================================================================

describe('Floor telemetry layout clearance, CSS hygiene & forbidden-term audit', () => {
  it('[P1-1] clamps roamer scout pill cleanly left of expanded minimap at y = 310 & y = 324 (1280×720 & 1024×640)', () => {
    // desiredY = roamerCenterY - tileSize/2 (26) - pillH (24) - 6 = roamerCenterY - 56
    // roamerCenterY = 366 -> y = 310 (inside 1280×720 bottom 313px & 1024×640 projected bottom 318.75px)
    // roamerCenterY = 380 -> y = 324 (inside 1024×640 projected bottom 318.75px + margin)
    for (const [roamerCenterY, expectedY] of [
      [366, 310],
      [380, 324],
    ] as const) {
      const rect = computeRoamerScoutPillRect({
        roamerPos: { x: 14, y: 7 },
        playerPos: { x: 8, y: 8 },
        roamerCenterX: 1190,
        roamerCenterY,
        tileSize: 52,
        hasStatusPill: false,
        pillWidth: 250,
      });
      expect(rect.y).toBe(expectedY);
      expect(rect.x + rect.width).toBeLessThanOrEqual(VIEWPORT.width - 236);
    }
  });

  it('defines compact .nc-floor-telemetry styles, caps 660px explore relic popover <= 180px, enforces >= 12px fonts, and has zero forbidden terms', () => {
    const rawCss = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const css = rawCss.replace(/\/\*[\s\S]*?\*\//g, '');

    expect(css).toContain('.nc-floor-telemetry');
    expect(css).toContain('.nc-floor-chip');
    expect(css).toContain('.nc-floor-chip--relic');
    expect(css).toContain('.nc-floor-chip--sanctuary');
    expect(css).toContain('.nc-floor-chip--stairs-undiscovered');
    expect(css).toContain('.nc-floor-chip--stairs-locked');
    expect(css).toContain('.nc-floor-chip--stairs-unlocked');

    // [P1-1] Explore-mode .nc-relic-popover cap inside @media (max-height: 660px) must be <= 180px and cascade after max-height: 780px
    const h780Idx = css.lastIndexOf('@media (max-height: 780px)');
    const h660Match = /@media\s*\(max-height:\s*660px\)\s*\{([\s\S]*?)\n\}/.exec(css);
    expect(h660Match).not.toBeNull();
    expect(h660Match?.index ?? -1).toBeGreaterThan(h780Idx);
    const popoverCapMatch = /\.nc-binding-bar\[hidden\]\s*\+\s*\.nc-bottom-dock\s+\.nc-relic-popover\s*\{[^}]*max-height:\s*(\d+)px/i.exec(
      h660Match?.[1] ?? '',
    );
    expect(popoverCapMatch).not.toBeNull();
    expect(Number.parseInt(popoverCapMatch?.[1] ?? '999', 10)).toBeLessThanOrEqual(180);

    // Preserve FHD 236px minimap rule tested by ui-quality-audit
    expect(css).toMatch(/\.nc-minimap-panel\s*\{\s*width:\s*236px;/);

    // Enforce >= 12px minimum font size across entire stylesheet
    for (const match of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(match[1] ?? '0')).toBeGreaterThanOrEqual(VIEWPORT.minFontPx);
    }

    // Every var(--nc-*) referenced must resolve to a defined --nc-* token
    const definedVars = new Set(Array.from(css.matchAll(/(--nc-[a-z0-9-]+)\s*:/gi), (m) => m[1]));
    for (const match of css.matchAll(/var\(\s*(--nc-[a-z0-9-]+)\s*[,)]/gi)) {
      expect(definedVars.has(match[1] ?? '')).toBe(true);
    }

    // Zero forbidden terminology in new helper module AND HUD telemetry copy
    const helperSrc = fs.readFileSync(path.resolve('src/ui/floorTelemetry.ts'), 'utf8');
    const hudSrc = fs.readFileSync(path.resolve('src/ui/hud.ts'), 'utf8');
    expect(helperSrc).not.toMatch(FORBIDDEN_TERMS_RE);
    expect(hudSrc).not.toMatch(FORBIDDEN_TERMS_RE);
    expect(helperSrc).not.toMatch(/from\s+['"]\.\.\/scenes\//);
  });
});
