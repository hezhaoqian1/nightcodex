import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  type AltarNode,
  type DungeonFloor,
  type RunState,
  type SanctuaryNode,
  type ShrineNode,
  type TileKind,
  type TrapNode,
  type VaultNode,
} from '../src/sim/index';
import { computeFloorTelemetry } from '../src/ui/floorTelemetry';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { RoomMarker } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness for HUD ARIA Copy Verification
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
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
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

const GLOBAL_DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface InstalledDom {
  readonly host: FakeElement;
  readonly restore: () => void;
}

function installFakeDom(): InstalledDom {
  const prevDescriptors = new Map<string, PropertyDescriptor | undefined>();
  for (const key of GLOBAL_DOM_KEYS) {
    prevDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const fakeDocument = {
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const host = new FakeElement('div');
  return {
    host,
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
// Synthetic Floor Fixture Containing All 4 Gated POI Types + Control Shrine
// =============================================================================

const POS_PLAYER = { x: 1, y: 1 } as const;
const POS_SHRINE = { x: 2, y: 1 } as const;
const POS_SANCTUARY = { x: 3, y: 1 } as const;
const POS_VAULT = { x: 4, y: 1 } as const;
const POS_TRAP = { x: 2, y: 2 } as const;
const POS_ALTAR = { x: 3, y: 2 } as const;
const POS_HIDDEN_ALTAR = { x: 4, y: 2 } as const;
const POS_STAIRS = { x: 5, y: 3 } as const;

function buildAllPoiFloor(): DungeonFloor {
  const width = 7;
  const height = 5;
  const total = width * height;
  const tiles: TileKind[] = new Array<TileKind>(total).fill('wall');
  const explored: boolean[] = new Array<boolean>(total).fill(false);
  const visible: boolean[] = new Array<boolean>(total).fill(false);

  for (let y = 1; y <= 3; y += 1) {
    for (let x = 1; x <= 5; x += 1) {
      const idx = y * width + x;
      tiles[idx] = 'floor';
      explored[idx] = true;
      visible[idx] = true;
    }
  }
  tiles[POS_STAIRS.y * width + POS_STAIRS.x] = 'stairs_down';
  // Keep POS_HIDDEN_ALTAR strictly in fog to double-check anti-spoiler
  explored[POS_HIDDEN_ALTAR.y * width + POS_HIDDEN_ALTAR.x] = false;
  visible[POS_HIDDEN_ALTAR.y * width + POS_HIDDEN_ALTAR.x] = false;

  const shrines: readonly ShrineNode[] = [
    { id: 'shrine_ctrl', pos: { ...POS_SHRINE }, claimed: false },
  ];
  const sanctuaries: readonly SanctuaryNode[] = [
    { id: 'sanc_1', pos: { ...POS_SANCTUARY }, used: false },
  ];
  const vaults: readonly VaultNode[] = [
    { id: 'vault_1', pos: { ...POS_VAULT }, opened: false, alertRadius: 6 },
  ];
  const traps: readonly TrapNode[] = [
    {
      id: 'trap_1',
      pos: { ...POS_TRAP },
      kind: 'spike_plate',
      triggered: false,
      disarmed: false,
      visible: true,
    },
  ];
  const altars: readonly AltarNode[] = [
    { id: 'altar_seen', pos: { ...POS_ALTAR }, kind: 'vitality_pact', used: false, hpCostPct: 20 },
    {
      id: 'altar_hidden',
      pos: { ...POS_HIDDEN_ALTAR },
      kind: 'charge_pact',
      used: false,
      hpCostPct: 20,
    },
  ];

  return {
    width,
    height,
    floorIndex: 2,
    isBossFloor: false,
    stairsUnlocked: true,
    tiles,
    rooms: [
      {
        id: 0,
        kind: 'spawn',
        x: 1,
        y: 1,
        width: 5,
        height: 3,
        center: { ...POS_PLAYER },
      },
    ],
    playerPos: { ...POS_PLAYER },
    stairsPos: { ...POS_STAIRS },
    encounters: [],
    shrines,
    sanctuaries,
    vaults,
    traps,
    altars,
    visionRadius: 6,
    visible,
    explored,
  };
}

function buildBaseRunWithAllPois(
  modeOverrides?: Partial<
    Pick<RunState, 'sanctuaryMode' | 'vaultMode' | 'trapMode' | 'altarMode'>
  >,
): RunState {
  const base = createRun(58001, {
    starterParty: [{ speciesId: 'echo_eave' }],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  return {
    ...base,
    floor: 2,
    dungeon: buildAllPoiFloor(),
    ...modeOverrides,
  };
}

// =============================================================================
// 1. computeFloorTelemetry Optional Mode Gating & Backward Compatibility
// =============================================================================

describe('R58-A [R41-2][P1]: computeFloorTelemetry strict mode gating & backward compatibility', () => {
  it('preserves 100% backward-compatible counting when modes argument is omitted', () => {
    const floor = buildAllPoiFloor();
    const telemetry = computeFloorTelemetry(floor);

    expect(telemetry.discoveredUnclaimedRelics).toBe(1);
    expect(telemetry.discoveredUnclaimedSanctuaries).toBe(1);
    expect(telemetry.discoveredUnopenedVaults).toBe(1);
    expect(telemetry.discoveredActiveTraps).toBe(1);
    // Anti-spoiler: only the explored/visible altar counts, never the fogged altar
    expect(telemetry.altarUnspent).toBe(1);
  });

  it('counts 0 for all 4 gated POI types when modes is provided with false, undefined, or non-boolean truthy flags', () => {
    const floor = buildAllPoiFloor();

    const modeVariants = [
      {},
      { sanctuaryMode: false, vaultMode: false, trapMode: false, altarMode: false },
      {
        sanctuaryMode: 1 as unknown as boolean,
        vaultMode: 'true' as unknown as boolean,
        trapMode: {} as unknown as boolean,
        altarMode: 1 as unknown as boolean,
      },
    ] as const;

    for (const modes of modeVariants) {
      const t = computeFloorTelemetry(floor, modes);
      expect(t.discoveredUnclaimedRelics).toBe(1);
      expect(t.discoveredUnclaimedSanctuaries).toBe(0);
      expect('discoveredUnopenedVaults' in t).toBe(false);
      expect('discoveredActiveTraps' in t).toBe(false);
      expect('altarUnspent' in t).toBe(false);
    }
  });

  it('strictly gates each of sanctuaryMode, vaultMode, trapMode, altarMode independently on === true', () => {
    const floor = buildAllPoiFloor();

    const onlySanctuary = computeFloorTelemetry(floor, { sanctuaryMode: true });
    expect(onlySanctuary.discoveredUnclaimedSanctuaries).toBe(1);
    expect('discoveredUnopenedVaults' in onlySanctuary).toBe(false);
    expect('discoveredActiveTraps' in onlySanctuary).toBe(false);
    expect('altarUnspent' in onlySanctuary).toBe(false);

    const onlyVault = computeFloorTelemetry(floor, { vaultMode: true });
    expect(onlyVault.discoveredUnclaimedSanctuaries).toBe(0);
    expect(onlyVault.discoveredUnopenedVaults).toBe(1);
    expect('discoveredActiveTraps' in onlyVault).toBe(false);
    expect('altarUnspent' in onlyVault).toBe(false);

    const onlyTrap = computeFloorTelemetry(floor, { trapMode: true });
    expect(onlyTrap.discoveredUnclaimedSanctuaries).toBe(0);
    expect('discoveredUnopenedVaults' in onlyTrap).toBe(false);
    expect(onlyTrap.discoveredActiveTraps).toBe(1);
    expect('altarUnspent' in onlyTrap).toBe(false);

    const onlyAltar = computeFloorTelemetry(floor, { altarMode: true });
    expect(onlyAltar.discoveredUnclaimedSanctuaries).toBe(0);
    expect('discoveredUnopenedVaults' in onlyAltar).toBe(false);
    expect('discoveredActiveTraps' in onlyAltar).toBe(false);
    expect(onlyAltar.altarUnspent).toBe(1);

    const allOn = computeFloorTelemetry(floor, {
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      altarMode: true,
    });
    expect(allOn.discoveredUnclaimedSanctuaries).toBe(1);
    expect(allOn.discoveredUnopenedVaults).toBe(1);
    expect(allOn.discoveredActiveTraps).toBe(1);
    expect(allOn.altarUnspent).toBe(1);
  });

  it('safely handles used, hidden, and malformed altar entries without throwing or leaking', () => {
    const floor = buildAllPoiFloor();
    const malformedFloor = {
      ...floor,
      altars: [
        null,
        undefined,
        42,
        { id: 'bad_pos', pos: null, kind: 'vitality_pact', used: false, hpCostPct: 20 },
        { id: 'bad_nan', pos: { x: Number.NaN, y: 2 }, kind: 'vitality_pact', used: false, hpCostPct: 20 },
        { id: 'used_altar', pos: { ...POS_ALTAR }, kind: 'vitality_pact', used: true, hpCostPct: 20 },
        { id: 'hidden_altar', pos: { ...POS_HIDDEN_ALTAR }, kind: 'charge_pact', used: false, hpCostPct: 20 },
      ],
    } as unknown as DungeonFloor;

    const t = computeFloorTelemetry(malformedFloor, { altarMode: true });
    expect('altarUnspent' in t).toBe(false);
  });
});

// =============================================================================
// 2. projectRunStateToViewModel (projectDungeon) Strict === true Gating
// =============================================================================

describe('R58-A [R41-2][P1]: projectDungeon strict === true gating for sanctuaries, vaults, traps, altars', () => {
  const markerAt = (
    cells: readonly { readonly x: number; readonly y: number; readonly marker: RoomMarker }[],
    pos: { readonly x: number; readonly y: number },
  ): RoomMarker | undefined => cells.find((c) => c.x === pos.x && c.y === pos.y)?.marker;

  it('suppresses ghost minimap markers and telemetry counts when modes are omitted, false, or truthy non-boolean', () => {
    const disabledVariants: readonly Partial<
      Pick<RunState, 'sanctuaryMode' | 'vaultMode' | 'trapMode' | 'altarMode'>
    >[] = [
      {},
      { sanctuaryMode: false, vaultMode: false, trapMode: false, altarMode: false },
      {
        sanctuaryMode: 1 as unknown as boolean,
        vaultMode: 'yes' as unknown as boolean,
        trapMode: 1 as unknown as boolean,
        altarMode: 'true' as unknown as boolean,
      },
    ];

    for (const overrides of disabledVariants) {
      const state = buildBaseRunWithAllPois(overrides);
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });

      // Control shrine remains active
      expect(markerAt(vm.dungeon.cells, POS_SHRINE)).toBe('relic');
      expect(vm.dungeon.floorTelemetry?.discoveredUnclaimedRelics).toBe(1);

      // Zero ghost markers for all 4 disabled POI types
      expect(markerAt(vm.dungeon.cells, POS_SANCTUARY)).toBe('none');
      expect(markerAt(vm.dungeon.cells, POS_VAULT)).toBe('none');
      expect(markerAt(vm.dungeon.cells, POS_TRAP)).toBe('none');
      expect(markerAt(vm.dungeon.cells, POS_ALTAR)).toBe('none');
      expect(
        vm.dungeon.cells.some(
          (c) =>
            c.marker === 'sanctuary' ||
            c.marker === 'vault' ||
            c.marker === 'trap' ||
            c.marker === 'altar',
        ),
      ).toBe(false);

      // Zero leaked telemetry counts
      expect(vm.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);
      expect('discoveredUnopenedVaults' in vm.dungeon.floorTelemetry!).toBe(false);
      expect('discoveredActiveTraps' in vm.dungeon.floorTelemetry!).toBe(false);
      expect('altarUnspent' in vm.dungeon.floorTelemetry!).toBe(false);
    }
  });

  it('enables each POI marker and telemetry count strictly and independently when its mode flag === true', () => {
    // 1. sanctuaryMode only
    const vmSanc = projectRunStateToViewModel(buildBaseRunWithAllPois({ sanctuaryMode: true }), {
      content: CONTENT_PACK,
    });
    expect(markerAt(vmSanc.dungeon.cells, POS_SANCTUARY)).toBe('sanctuary');
    expect(markerAt(vmSanc.dungeon.cells, POS_VAULT)).toBe('none');
    expect(markerAt(vmSanc.dungeon.cells, POS_TRAP)).toBe('none');
    expect(markerAt(vmSanc.dungeon.cells, POS_ALTAR)).toBe('none');
    expect(vmSanc.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(1);
    expect('discoveredUnopenedVaults' in vmSanc.dungeon.floorTelemetry!).toBe(false);
    expect('discoveredActiveTraps' in vmSanc.dungeon.floorTelemetry!).toBe(false);
    expect('altarUnspent' in vmSanc.dungeon.floorTelemetry!).toBe(false);

    // 2. vaultMode only
    const vmVault = projectRunStateToViewModel(buildBaseRunWithAllPois({ vaultMode: true }), {
      content: CONTENT_PACK,
    });
    expect(markerAt(vmVault.dungeon.cells, POS_SANCTUARY)).toBe('none');
    expect(markerAt(vmVault.dungeon.cells, POS_VAULT)).toBe('vault');
    expect(markerAt(vmVault.dungeon.cells, POS_TRAP)).toBe('none');
    expect(markerAt(vmVault.dungeon.cells, POS_ALTAR)).toBe('none');
    expect(vmVault.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);
    expect(vmVault.dungeon.floorTelemetry?.discoveredUnopenedVaults).toBe(1);
    expect('discoveredActiveTraps' in vmVault.dungeon.floorTelemetry!).toBe(false);
    expect('altarUnspent' in vmVault.dungeon.floorTelemetry!).toBe(false);

    // 3. trapMode only
    const vmTrap = projectRunStateToViewModel(buildBaseRunWithAllPois({ trapMode: true }), {
      content: CONTENT_PACK,
    });
    expect(markerAt(vmTrap.dungeon.cells, POS_SANCTUARY)).toBe('none');
    expect(markerAt(vmTrap.dungeon.cells, POS_VAULT)).toBe('none');
    expect(markerAt(vmTrap.dungeon.cells, POS_TRAP)).toBe('trap');
    expect(markerAt(vmTrap.dungeon.cells, POS_ALTAR)).toBe('none');
    expect(vmTrap.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);
    expect('discoveredUnopenedVaults' in vmTrap.dungeon.floorTelemetry!).toBe(false);
    expect(vmTrap.dungeon.floorTelemetry?.discoveredActiveTraps).toBe(1);
    expect('altarUnspent' in vmTrap.dungeon.floorTelemetry!).toBe(false);

    // 4. altarMode only (fogged altar still hidden!)
    const vmAltar = projectRunStateToViewModel(buildBaseRunWithAllPois({ altarMode: true }), {
      content: CONTENT_PACK,
    });
    expect(markerAt(vmAltar.dungeon.cells, POS_SANCTUARY)).toBe('none');
    expect(markerAt(vmAltar.dungeon.cells, POS_VAULT)).toBe('none');
    expect(markerAt(vmAltar.dungeon.cells, POS_TRAP)).toBe('none');
    expect(markerAt(vmAltar.dungeon.cells, POS_ALTAR)).toBe('altar');
    expect(markerAt(vmAltar.dungeon.cells, POS_HIDDEN_ALTAR)).toBe('none');
    expect(vmAltar.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);
    expect('discoveredUnopenedVaults' in vmAltar.dungeon.floorTelemetry!).toBe(false);
    expect('discoveredActiveTraps' in vmAltar.dungeon.floorTelemetry!).toBe(false);
    expect(vmAltar.dungeon.floorTelemetry?.altarUnspent).toBe(1);
  });
});

// =============================================================================
// 3. createLiveViewModelSource Cache Invalidation on Mode Flag Flips
// =============================================================================

describe('R58-A [R41-2][P1]: createLiveViewModelSource invalidates cachedDungeonView on mode flag flips', () => {
  it('invalidates cachedDungeonView immediately when sanctuaryMode, vaultMode, trapMode, or altarMode flips true <-> false <-> undefined on the same dungeon ref', () => {
    let currentState: RunState = buildBaseRunWithAllPois();
    const sharedDungeon = currentState.dungeon;
    const source = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });

    const markerAt = (
      cells: readonly { readonly x: number; readonly y: number; readonly marker: RoomMarker }[],
      pos: { readonly x: number; readonly y: number },
    ): RoomMarker | undefined => cells.find((c) => c.x === pos.x && c.y === pos.y)?.marker;

    // Initial snapshot: all 4 modes undefined -> zero markers & zero counts
    const snap0 = source.getSnapshot();
    expect(markerAt(snap0.dungeon.cells, POS_SANCTUARY)).toBe('none');
    expect(markerAt(snap0.dungeon.cells, POS_VAULT)).toBe('none');
    expect(markerAt(snap0.dungeon.cells, POS_TRAP)).toBe('none');
    expect(markerAt(snap0.dungeon.cells, POS_ALTAR)).toBe('none');

    // Unchanged modes + same dungeon ref -> cachedDungeonView reference stays memoized
    currentState = { ...currentState };
    const snap0Memo = source.getSnapshot();
    expect(snap0Memo.dungeon).toBe(snap0.dungeon);

    // 1. Flip sanctuaryMode: undefined -> true -> false -> undefined
    currentState = { ...currentState, dungeon: sharedDungeon, sanctuaryMode: true };
    const snapSancOn = source.getSnapshot();
    expect(snapSancOn.dungeon).not.toBe(snap0.dungeon);
    expect(markerAt(snapSancOn.dungeon.cells, POS_SANCTUARY)).toBe('sanctuary');
    expect(snapSancOn.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(1);

    currentState = { ...currentState, dungeon: sharedDungeon, sanctuaryMode: false };
    const snapSancOff = source.getSnapshot();
    expect(snapSancOff.dungeon).not.toBe(snapSancOn.dungeon);
    expect(markerAt(snapSancOff.dungeon.cells, POS_SANCTUARY)).toBe('none');
    expect(snapSancOff.dungeon.floorTelemetry?.discoveredUnclaimedSanctuaries).toBe(0);

    const { sanctuaryMode: _dropSanc, ...withoutSanc } = currentState;
    currentState = { ...withoutSanc, dungeon: sharedDungeon };
    const snapSancUndef = source.getSnapshot();
    expect(snapSancUndef.dungeon).not.toBe(snapSancOff.dungeon);
    expect(markerAt(snapSancUndef.dungeon.cells, POS_SANCTUARY)).toBe('none');

    // 2. Flip vaultMode: undefined -> true -> false -> undefined
    currentState = { ...currentState, dungeon: sharedDungeon, vaultMode: true };
    const snapVaultOn = source.getSnapshot();
    expect(snapVaultOn.dungeon).not.toBe(snapSancUndef.dungeon);
    expect(markerAt(snapVaultOn.dungeon.cells, POS_VAULT)).toBe('vault');
    expect(snapVaultOn.dungeon.floorTelemetry?.discoveredUnopenedVaults).toBe(1);

    currentState = { ...currentState, dungeon: sharedDungeon, vaultMode: false };
    const snapVaultOff = source.getSnapshot();
    expect(snapVaultOff.dungeon).not.toBe(snapVaultOn.dungeon);
    expect(markerAt(snapVaultOff.dungeon.cells, POS_VAULT)).toBe('none');
    expect('discoveredUnopenedVaults' in snapVaultOff.dungeon.floorTelemetry!).toBe(false);

    const { vaultMode: _dropVault, ...withoutVault } = currentState;
    currentState = { ...withoutVault, dungeon: sharedDungeon };
    const snapVaultUndef = source.getSnapshot();
    expect(snapVaultUndef.dungeon).not.toBe(snapVaultOff.dungeon);

    // 3. Flip trapMode: undefined -> true -> false -> undefined
    currentState = { ...currentState, dungeon: sharedDungeon, trapMode: true };
    const snapTrapOn = source.getSnapshot();
    expect(snapTrapOn.dungeon).not.toBe(snapVaultUndef.dungeon);
    expect(markerAt(snapTrapOn.dungeon.cells, POS_TRAP)).toBe('trap');
    expect(snapTrapOn.dungeon.floorTelemetry?.discoveredActiveTraps).toBe(1);

    currentState = { ...currentState, dungeon: sharedDungeon, trapMode: false };
    const snapTrapOff = source.getSnapshot();
    expect(snapTrapOff.dungeon).not.toBe(snapTrapOn.dungeon);
    expect(markerAt(snapTrapOff.dungeon.cells, POS_TRAP)).toBe('none');
    expect('discoveredActiveTraps' in snapTrapOff.dungeon.floorTelemetry!).toBe(false);

    const { trapMode: _dropTrap, ...withoutTrap } = currentState;
    currentState = { ...withoutTrap, dungeon: sharedDungeon };
    const snapTrapUndef = source.getSnapshot();
    expect(snapTrapUndef.dungeon).not.toBe(snapTrapOff.dungeon);

    // 4. Flip altarMode: undefined -> true -> false -> undefined
    currentState = { ...currentState, dungeon: sharedDungeon, altarMode: true };
    const snapAltarOn = source.getSnapshot();
    expect(snapAltarOn.dungeon).not.toBe(snapTrapUndef.dungeon);
    expect(markerAt(snapAltarOn.dungeon.cells, POS_ALTAR)).toBe('altar');
    expect(snapAltarOn.dungeon.floorTelemetry?.altarUnspent).toBe(1);

    currentState = { ...currentState, dungeon: sharedDungeon, altarMode: false };
    const snapAltarOff = source.getSnapshot();
    expect(snapAltarOff.dungeon).not.toBe(snapAltarOn.dungeon);
    expect(markerAt(snapAltarOff.dungeon.cells, POS_ALTAR)).toBe('none');
    expect('altarUnspent' in snapAltarOff.dungeon.floorTelemetry!).toBe(false);

    const { altarMode: _dropAltar, ...withoutAltar } = currentState;
    currentState = { ...withoutAltar, dungeon: sharedDungeon };
    const snapAltarUndef = source.getSnapshot();
    expect(snapAltarUndef.dungeon).not.toBe(snapAltarOff.dungeon);
    expect(markerAt(snapAltarUndef.dungeon.cells, POS_ALTAR)).toBe('none');
    expect('altarUnspent' in snapAltarUndef.dungeon.floorTelemetry!).toBe(false);
  });
});

// =============================================================================
// 4. HUD Modern-Slang Fix (@mon-content [04:01]) & Static Invariants
// =============================================================================

describe('R58-A HUD copy (@mon-content [04:01]) & static invariants', () => {
  it('mounts .nc-binding-bar with aria-label="结契概率明细" and eliminates modern slang "结契概率面板"', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    try {
      const bindingBar = activeDom.host.findByClass('nc-binding-bar');
      expect(bindingBar).not.toBeNull();
      expect(bindingBar?.getAttribute('aria-label')).toBe('结契概率明细');
    } finally {
      hud.destroy();
    }

    const hudSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/hud.ts'), 'utf8');
    expect(hudSrc).toContain("'结契概率明细'");
    expect(hudSrc).not.toContain('结契概率面板');
  });

  it('preserves zero-alloc hot-path contract in projectDungeon and originality redlines across touched files', () => {
    const adapterSrc = fs.readFileSync(path.resolve(process.cwd(), 'src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const projectDungeonSrc = adapterSrc.slice(fnStart, fnEnd);
    expect(projectDungeonSrc).not.toContain('new Map<string');
    expect(projectDungeonSrc).not.toContain('new Set<string');
    expect(projectDungeonSrc).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);

    for (const rel of ['src/ui/floorTelemetry.ts', 'src/ui/liveAdapter.ts', 'src/ui/hud.ts']) {
      const src = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
