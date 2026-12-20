import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { FLEE_DISENGAGE_GRACE_STEPS } from '../src/sim/dungeon/movement';
import {
  createRun,
  step,
  type DungeonFloor,
  type EncounterNode,
  type RunState,
  type TileKind,
  type VaultChoice,
} from '../src/sim/index';
import * as liveAdapter from '../src/ui/liveAdapter';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountVaultOfferModal } from '../src/ui/vaultOfferModal';
import type { VaultPromptView } from '../src/ui/viewModel';

// =============================================================================
// Copy & Width Helpers
// =============================================================================

const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanCopy(text: string | null | undefined, label: string): void {
  expect(text, `${label}: expected non-empty copy`).toBeTruthy();
  const s = text!;
  expect(findForbiddenTerm(s), `${label}: forbidden term`).toBeNull();
  expect(s, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(s, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(s, `${label}: leaked undefined`).not.toContain('undefined');
  expect(s, `${label}: leaked NaN`).not.toContain('NaN');
}

function estimateMono12WidthPx(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12.2 : 7.4;
  }
  return width;
}

function countOpenParens(text: string): number {
  return (text.match(/（/g) ?? []).length;
}

function countCloseParens(text: string): number {
  return (text.match(/）/g) ?? []).length;
}

// =============================================================================
// Minimal Headless DOM Harness for VaultOfferModal
// =============================================================================

interface WindowListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeElement {
  public readonly tagName: string;
  public nodeType = 1;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | FakeDocument | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{
    readonly type: string;
    readonly listener: (ev: unknown) => void;
  }> = [];
  private _textContent = '';
  private readonly ownerDoc: FakeDocument;

  constructor(tagName: string, ownerDoc: FakeDocument) {
    this.tagName = tagName.toUpperCase();
    this.ownerDoc = ownerDoc;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public get isConnected(): boolean {
    let cur: FakeElement | FakeDocument | null = this;
    while (cur !== null) {
      if (cur === this.ownerDoc.root) {
        return true;
      }
      cur = cur instanceof FakeElement ? cur.parentNode : null;
    }
    return false;
  }

  public hasToken(token: string): boolean {
    return this.className.split(/\s+/).filter(Boolean).includes(token);
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      child.remove();
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) {
        this.parentNode.children.splice(idx, 1);
      }
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') {
      this.id = value;
    }
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) {
      this.listeners.splice(idx, 1);
    }
  }

  public focus(): void {
    this.ownerDoc.activeElement = this;
  }

  public blur(): void {
    if (this.ownerDoc.activeElement === this) {
      this.ownerDoc.activeElement = this.ownerDoc.body;
    }
  }

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.hasToken(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const wantDialog = selector.includes('[role="dialog"]');
    const visit = (el: FakeElement): void => {
      if (wantDialog && el.getAttribute('role') === 'dialog') {
        out.push(el);
      }
      for (const c of el.children) {
        visit(c);
      }
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  public readonly root: FakeElement;
  public readonly body: FakeElement;
  public readonly documentElement: FakeElement;
  public activeElement: FakeElement;

  constructor() {
    this.root = new FakeElement('html', this);
    this.documentElement = this.root;
    this.body = new FakeElement('body', this);
    this.root.appendChild(this.body);
    this.activeElement = this.body;
  }

  public createElement(tag: string): FakeElement {
    return new FakeElement(tag, this);
  }

  public querySelectorAll(selector: string): FakeElement[] {
    return this.root.querySelectorAll(selector);
  }
}

interface InstalledFakeDom {
  readonly doc: FakeDocument;
  readonly host: FakeElement;
  readonly cleanup: () => void;
}

function installFakeDom(): InstalledFakeDom {
  const prevDoc = (globalThis as { document?: unknown }).document;
  const prevWin = (globalThis as { window?: unknown }).window;
  const doc = new FakeDocument();
  const host = doc.createElement('div');
  doc.body.appendChild(host);
  const windowListeners: WindowListenerEntry[] = [];
  const win = {
    document: doc,
    addEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean | AddEventListenerOptions) {
      const cap = typeof capture === 'boolean' ? capture : Boolean(capture?.capture);
      windowListeners.push({ type, listener, capture: cap });
    },
    removeEventListener(type: string, listener: (ev: unknown) => void, capture?: boolean | AddEventListenerOptions) {
      const cap = typeof capture === 'boolean' ? capture : Boolean(capture?.capture);
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) {
        windowListeners.splice(idx, 1);
      }
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', zIndex: '0' }),
  };

  (globalThis as { document?: unknown }).document = doc;
  (globalThis as { window?: unknown }).window = win;

  return {
    doc,
    host,
    cleanup: () => {
      if (prevDoc === undefined) {
        delete (globalThis as { document?: unknown }).document;
      } else {
        (globalThis as { document?: unknown }).document = prevDoc;
      }
      if (prevWin === undefined) {
        delete (globalThis as { window?: unknown }).window;
      } else {
        (globalThis as { window?: unknown }).window = prevWin;
      }
    },
  };
}

let activeDom: InstalledFakeDom | null = null;
afterEach(() => {
  activeDom?.cleanup();
  activeDom = null;
});

// =============================================================================
// Fixture Helpers
// =============================================================================

function createExploreBase(seed = 16780): RunState {
  const base = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: 5,
    content: CONTENT_PACK,
    sanctuaryMode: true,
    vaultMode: true,
    secretRoomMode: true,
    floorThemeMode: true,
  });
  return {
    ...base,
    tick: 15,
    dungeon: {
      ...base.dungeon,
      playerPos: { x: 4, y: 4 },
      visible: base.dungeon.visible.map(() => true),
      explored: base.dungeon.explored.map(() => true),
    },
  };
}

function makeRoomVaultState(options: {
  readonly encounters: readonly EncounterNode[];
  readonly alertRadius?: number;
  readonly width?: number;
  readonly height?: number;
  readonly tilesOverride?: TileKind[];
  readonly wallColumnX?: number;
}): RunState {
  const base = createExploreBase(16780);
  const width = options.width ?? 12;
  const height = options.height ?? 7;
  const tiles =
    options.tilesOverride ??
    (() => {
      const arr = new Array<TileKind>(width * height).fill('floor');
      for (let x = 0; x < width; x += 1) {
        arr[x] = 'wall';
        arr[(height - 1) * width + x] = 'wall';
      }
      for (let y = 0; y < height; y += 1) {
        arr[y * width] = 'wall';
        arr[y * width + (width - 1)] = 'wall';
      }
      if (options.wallColumnX !== undefined) {
        for (let y = 0; y < height; y += 1) {
          arr[y * width + options.wallColumnX] = 'wall';
        }
      }
      return arr;
    })();
  const vaultPos = { x: 3, y: 3 };
  const safeVisLen = Math.min(width * height, 4096);
  return {
    ...base,
    phase: 'explore',
    vaultMode: true,
    pendingVaultId: 'vault_r115',
    floorHostility: 12,
    dungeon: {
      ...base.dungeon,
      width,
      height,
      tiles,
      visible: new Array<boolean>(safeVisLen).fill(true),
      explored: new Array<boolean>(safeVisLen).fill(true),
      playerPos: vaultPos,
      stairsPos: { x: Math.min(width - 2, 10), y: Math.min(height - 2, 5) },
      shrines: [],
      sanctuaries: [],
      altars: [],
      traps: [],
      eliteTrials: [],
      secretRooms: [],
      vaults: [
        {
          id: 'vault_r115',
          pos: vaultPos,
          opened: false,
          alertRadius: options.alertRadius ?? 6,
        },
      ],
      encounters: options.encounters,
    },
  };
}

function makeVaultPrompt(overrides: Partial<VaultPromptView> = {}): VaultPromptView {
  return {
    vaultId: 'vault_r115',
    floor: 3,
    floorHostility: 12,
    plunderHostilityAfter: 20,
    alertRadius: 6,
    nearbyAlertableCount: 0,
    hasUnownedHighTierRelic: true,
    hasUnownedUncommonRelic: true,
    hasUnownedCommonRelic: true,
    plunderFallbackTotalHeal: 24,
    skimFallbackHeal: 10,
    ...overrides,
  };
}

// =============================================================================
// 1. [R115-Play-1][P1] Vault Pre-Choice Honesty vs Active Chasers / Bosses
// =============================================================================

describe('[R115-Play-1][P1] Vault pre-choice honesty when pursuers or Bosses are already chasing nearby', () => {
  it('counts nearby chasing common/elite/boss encounters separately while preserving 1:1 sim parity on nearbyAlertableCount', () => {
    // 1. Active chaser 2 tiles away, 0 idle alertable enemies
    const singleChaserState = makeRoomVaultState({
      encounters: [
        {
          id: 'enc_chase_near',
          speciesId: 'seal_tile',
          tier: 'common',
          pos: { x: 5, y: 3 }, // md = 2
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
      ],
    });
    const vm1 = projectRunStateToViewModel(singleChaserState, { content: CONTENT_PACK });
    const afterPlunder1 = step(
      singleChaserState,
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    const resolvedEv1 = afterPlunder1.lastEvents.find((e) => e.type === 'vault_resolved');
    const actualAlerted1 =
      resolvedEv1?.type === 'vault_resolved' ? (resolvedEv1.alertedEncounterIds?.length ?? 0) : -1;

    expect(actualAlerted1).toBe(0);
    expect(vm1.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(vm1.pendingVault?.nearbyChasingCount).toBe(1);
    expect(vm1.pendingVault?.nearbyChasingHasBoss).toBe(false);

    // 2. Active 3F Boss chasing 1 tile away (md <= 1 from playerPos MUST still be counted!)
    const bossChasingState = makeRoomVaultState({
      encounters: [
        {
          id: 'enc_boss_chase',
          speciesId: 'corrode_fume',
          tier: 'boss',
          pos: { x: 4, y: 3 }, // md = 1
          aiState: 'chasing',
          aggroRadius: 5,
          resolved: false,
        },
      ],
    });
    const vmBoss = projectRunStateToViewModel(bossChasingState, { content: CONTENT_PACK });
    expect(vmBoss.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(vmBoss.pendingVault?.nearbyChasingCount).toBe(1);
    expect(vmBoss.pendingVault?.nearbyChasingHasBoss).toBe(true);

    // 3. Legacy isBoss: true chasing encounter also sets nearbyChasingHasBoss: true
    const legacyBossState = makeRoomVaultState({
      encounters: [
        {
          id: 'enc_legacy_boss',
          speciesId: 'corrode_fume',
          tier: 'common',
          pos: { x: 4, y: 3 },
          aiState: 'chasing',
          aggroRadius: 5,
          resolved: false,
          isBoss: true,
        } as unknown as EncounterNode,
      ],
    });
    const vmLegacyBoss = projectRunStateToViewModel(legacyBossState, { content: CONTENT_PACK });
    expect(vmLegacyBoss.pendingVault?.nearbyChasingCount).toBe(1);
    expect(vmLegacyBoss.pendingVault?.nearbyChasingHasBoss).toBe(true);

    // 4. Both idle-alertable AND already-chasing nearby
    const mixedState = makeRoomVaultState({
      encounters: [
        {
          id: 'enc_idle_far',
          speciesId: 'echo_eave',
          tier: 'common',
          pos: { x: 6, y: 3 }, // md = 3 -> alertable!
          aiState: 'idle',
          aggroRadius: 3,
          resolved: false,
        },
        {
          id: 'enc_chase_elite',
          speciesId: 'corrode_bronze',
          tier: 'elite',
          pos: { x: 4, y: 3 }, // md = 1 -> already chasing!
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
      ],
    });
    const vmMixed = projectRunStateToViewModel(mixedState, { content: CONTENT_PACK });
    const afterMixed = step(mixedState, { type: 'choose_vault', choice: 'plunder' }, CONTENT_PACK);
    const mixedEv = afterMixed.lastEvents.find((e) => e.type === 'vault_resolved');
    const actualMixedAlerted =
      mixedEv?.type === 'vault_resolved' ? (mixedEv.alertedEncounterIds?.length ?? 0) : -1;
    expect(actualMixedAlerted).toBe(1);
    expect(vmMixed.pendingVault?.nearbyAlertableCount).toBe(1);
    expect(vmMixed.pendingVault?.nearbyChasingCount).toBe(1);
    expect(vmMixed.pendingVault?.nearbyChasingHasBoss).toBe(false);

    // 5. Excludes disengaged (disengageGraceSteps > 0), resolved, out-of-radius, and wall-sealed chasers
    const filteredState = makeRoomVaultState({
      alertRadius: 4,
      wallColumnX: 5,
      encounters: [
        {
          id: 'enc_grace',
          speciesId: 'seal_tile',
          tier: 'common',
          pos: { x: 4, y: 3 },
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
          disengageGraceSteps: 2,
        },
        {
          id: 'enc_resolved',
          speciesId: 'seal_tile',
          tier: 'common',
          pos: { x: 4, y: 4 },
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: true,
        },
        {
          id: 'enc_behind_wall',
          speciesId: 'corrode_bronze',
          tier: 'elite',
          pos: { x: 6, y: 3 }, // md = 3 <= 4, but sealed behind solid wall column x=5!
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
        {
          id: 'enc_too_far',
          speciesId: 'echo_eave',
          tier: 'common',
          pos: { x: 8, y: 3 }, // md = 5 > 4
          aiState: 'chasing',
          aggroRadius: 4,
          resolved: false,
        },
      ],
    });
    const vmFiltered = projectRunStateToViewModel(filteredState, { content: CONTENT_PACK });
    expect(vmFiltered.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(vmFiltered.pendingVault?.nearbyChasingCount).toBe(0);
    expect(vmFiltered.pendingVault?.nearbyChasingHasBoss).toBe(false);
  });

  it('never displays 静谧夺珍 or 近邻无游荡敌兽/开启不会引动追击 in vaultOfferModal when nearbyChasingCount > 0, and re-renders on chaser state change', () => {
    activeDom = installFakeDom();
    const chosen: VaultChoice[] = [];
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: (c) => chosen.push(c),
    });
    try {
      // 1. Calm room first (0 alertable, 0 chasing) -> baseline calm copy still works
      modal.update(makeVaultPrompt({ nearbyAlertableCount: 0, nearbyChasingCount: 0 }));
      expect(activeDom.host.findByClass('nc-vault-option-tag')!.textContent).toBe('静谧夺珍');
      expect(activeDom.host.findByClass('nc-vault-meta')!.textContent).toContain('近邻无游荡敌兽');

      // 2. Same vault, now 2 active chasers nearby (signature MUST change & re-render!)
      modal.update(
        makeVaultPrompt({
          nearbyAlertableCount: 0,
          nearbyChasingCount: 2,
          nearbyChasingHasBoss: false,
        }),
      );
      const tag2 = activeDom.host.findByClass('nc-vault-option-tag')!.textContent;
      const meta2 = activeDom.host.findByClass('nc-vault-meta')!.textContent;
      const subtitle2 = activeDom.host.findByClass('nc-vault-subtitle')!.textContent;
      const downside2 = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-downside')!.textContent;

      expect(tag2).toBe('追兵临近');
      expect(tag2).not.toContain('静谧');
      expect(meta2).toContain('2 股追兵');
      expect(meta2).not.toContain('近邻无游荡敌兽');
      expect(meta2).not.toContain('开启不会引动追击');
      expect(downside2).toContain('2 股追兵');
      expect(downside2).toContain('防范合围');
      expect(downside2).not.toContain('近邻无游荡敌兽');
      expect(downside2).not.toContain('开启不会引动追击');
      expect(subtitle2).not.toContain('不惊动追击');
      expect(subtitle2).toContain('追兵');
      assertCleanCopy(activeDom.host.textContent, 'vault 2 chasers 0 idle');

      // 3. Boss actively chasing (1 chaser, nearbyChasingHasBoss: true)
      modal.update(
        makeVaultPrompt({
          nearbyAlertableCount: 0,
          nearbyChasingCount: 1,
          nearbyChasingHasBoss: true,
        }),
      );
      const tagBoss = activeDom.host.findByClass('nc-vault-option-tag')!.textContent;
      const metaBoss = activeDom.host.findByClass('nc-vault-meta')!.textContent;
      const downsideBoss = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-downside')!.textContent;
      expect(tagBoss).toBe('镇守临近');
      expect(metaBoss).toContain('含镇守');
      expect(downsideBoss).toContain('含镇守');
      expect(downsideBoss).not.toContain('近邻无游荡敌兽');
      assertCleanCopy(activeDom.host.textContent, 'vault boss chasing');

      // 4. Both active chasers AND idle-alertable enemies -> mentions BOTH clearly
      modal.update(
        makeVaultPrompt({
          nearbyAlertableCount: 2,
          nearbyChasingCount: 1,
          nearbyChasingHasBoss: false,
        }),
      );
      const tagBoth = activeDom.host.findByClass('nc-vault-option-tag')!.textContent;
      const metaBoth = activeDom.host.findByClass('nc-vault-meta')!.textContent;
      const downsideBoth = activeDom.host
        .findByClass('nc-vault-option--plunder')!
        .findByClass('nc-vault-downside')!.textContent;
      expect(tagBoth).toBe('追兵合围');
      expect(metaBoth).toContain('1 股追兵');
      expect(metaBoth).toContain('2 只');
      expect(downsideBoth).toContain('1 股追兵');
      expect(downsideBoth).toContain('2 只非首领异兽');
      assertCleanCopy(activeDom.host.textContent, 'vault chasers + idle alertable');

      // 5. Exhausted relics + chasers never display 静谧取器/静谧回元 or promise 稀珍/夺珍
      for (const patch of [
        { hasUnownedHighTierRelic: false, hasUnownedUncommonRelic: false, hasUnownedCommonRelic: true },
        { hasUnownedHighTierRelic: false, hasUnownedUncommonRelic: false, hasUnownedCommonRelic: false },
      ]) {
        modal.update(makeVaultPrompt({ ...patch, nearbyAlertableCount: 0, nearbyChasingCount: 1 }));
        const tagEx = activeDom.host.findByClass('nc-vault-option-tag')!.textContent;
        const subEx = activeDom.host.findByClass('nc-vault-subtitle')!.textContent;
        expect(tagEx).not.toContain('静谧');
        expect(tagEx).not.toContain('稀珍');
        expect(tagEx).not.toContain('夺珍');
        expect(subEx).not.toContain('不惊动追击');
        assertCleanCopy(activeDom.host.textContent, 'vault exhausted relics with chaser');
      }

      // 6. Malformed/NaN/negative nearbyChasingCount and phantom nearbyChasingHasBoss with 0 count degrade cleanly
      modal.update(
        makeVaultPrompt({
          nearbyAlertableCount: 0,
          nearbyChasingCount: Number.NaN,
          nearbyChasingHasBoss: true,
        }),
      );
      expect(activeDom.host.textContent).not.toContain('NaN');
      expect(activeDom.host.textContent).not.toContain('含镇守');
      expect(activeDom.host.findByClass('nc-vault-option-tag')!.textContent).toBe('静谧夺珍');
    } finally {
      modal.destroy();
    }
  });
});

// =============================================================================
// 2. [R115-4][P2] Vault Grid Strictness & Huge-Grid OOM Guard
// =============================================================================

describe('[R115-4][P2] countAlertableEncountersNearVault strict tiles length & 65536 cell OOM cap', () => {
  it('returns 0 counts on trailing-tile mismatch (matching sim isValidGrid) and huge grids (> 65536 cells) without throwing', () => {
    const idleEnc: EncounterNode = {
      id: 'enc_idle_grid',
      speciesId: 'echo_eave',
      tier: 'common',
      pos: { x: 5, y: 3 },
      aiState: 'idle',
      aggroRadius: 3,
      resolved: false,
    };

    // 1. Trailing extra tile (tiles.length = width * height + 1) -> sim isValidGrid rejects -> preview MUST return 0!
    const width = 10;
    const height = 7;
    const trailingTiles = new Array<TileKind>(width * height + 1).fill('floor');
    const trailingState = makeRoomVaultState({
      width,
      height,
      tilesOverride: trailingTiles,
      encounters: [idleEnc],
    });
    const trailingVm = projectRunStateToViewModel(trailingState, { content: CONTENT_PACK });
    const afterTrailing = step(
      trailingState,
      { type: 'choose_vault', choice: 'plunder' },
      CONTENT_PACK,
    );
    const trailingEv = afterTrailing.lastEvents.find((e) => e.type === 'vault_resolved');
    const simAlerted =
      trailingEv?.type === 'vault_resolved' ? (trailingEv.alertedEncounterIds?.length ?? 0) : 0;
    expect(simAlerted).toBe(0);
    expect(trailingVm.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(trailingVm.pendingVault?.nearbyChasingCount).toBe(0);

    // 2. Huge corrupted grid (width: 20000, height: 20000) with sparse length -> MUST NOT throw RangeError / OOM!
    const spoofedHugeTiles = new Array<TileKind>(20000 * 20000);
    spoofedHugeTiles[3 * 20000 + 3] = 'floor';
    const hugeState = makeRoomVaultState({
      width: 20000,
      height: 20000,
      tilesOverride: spoofedHugeTiles,
      encounters: [idleEnc],
    });
    let hugeVm: ReturnType<typeof projectRunStateToViewModel> | null = null;
    expect(() => {
      hugeVm = projectRunStateToViewModel(hugeState, { content: CONTENT_PACK });
    }).not.toThrow();
    expect(hugeVm!.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(hugeVm!.pendingVault?.nearbyChasingCount).toBe(0);

    // 3. Over-cap boundary 257 * 256 = 65792 > 65536 returns 0 cleanly
    const overCapTiles = new Array<TileKind>(257 * 256).fill('floor');
    const overCapState = makeRoomVaultState({
      width: 257,
      height: 256,
      tilesOverride: overCapTiles,
      encounters: [idleEnc],
    });
    const overCapVm = projectRunStateToViewModel(overCapState, { content: CONTENT_PACK });
    expect(overCapVm.pendingVault?.nearbyAlertableCount).toBe(0);
    expect(overCapVm.pendingVault?.nearbyChasingCount).toBe(0);

    // 4. Exact cap boundary 256 * 256 = 65536 is still accepted cleanly
    const exactCapTiles = new Array<TileKind>(256 * 256).fill('floor');
    const exactCapState = makeRoomVaultState({
      width: 256,
      height: 256,
      tilesOverride: exactCapTiles,
      encounters: [idleEnc],
    });
    const exactCapVm = projectRunStateToViewModel(exactCapState, { content: CONTENT_PACK });
    expect(exactCapVm.pendingVault?.nearbyAlertableCount).toBe(1);
    expect(exactCapVm.pendingVault?.nearbyChasingCount).toBe(0);
  });
});

// =============================================================================
// 3. [R114-Play-1][P1] Shrine Relic-Gain Whisper Numeric Preservation
// =============================================================================

describe('[R114-Play-1][P1] Shrine relic-gain whisper preserves concrete numbers across all 120 relics within <= 42 chars', () => {
  it('preserves exact numeric payoffs & drawbacks for 赤炭铜盆 (#15) and 寒玉残璧 (#27)', () => {
    const base = createExploreBase(16780);

    const cinderVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        relics: [{ id: 'relic_cinder_basin', charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's1', pos: { x: 4, y: 4 } }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(cinderVm.latestEventLine, '赤炭铜盆 shrine_claimed');
    expect(cinderVm.latestEventLine!.length).toBeLessThanOrEqual(42);
    expect(cinderVm.latestEventLine).toContain('获「赤炭铜盆」(战斗)');
    expect(cinderVm.latestEventLine).toContain('37%');
    expect(cinderVm.latestEventLine).toContain('7%');

    const jadeVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 27,
        relics: [{ id: 'relic_jade_bi', charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's2', pos: { x: 4, y: 4 } }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(jadeVm.latestEventLine, '寒玉残璧 shrine_claimed');
    expect(jadeVm.latestEventLine!.length).toBeLessThanOrEqual(42);
    expect(jadeVm.latestEventLine).toContain('获「寒玉残璧」(战斗)');
    expect(jadeVm.latestEventLine).toContain('16');
    expect(jadeVm.latestEventLine).toContain('12%');
  });

  it('preserves numeric values in BOTH ▲ and ▼ clauses with balanced parens and <= 42 chars across ALL 120 relics (ticks 0, 15, 120)', () => {
    const base = createExploreBase(16780);
    for (const tick of [0, 15, 120]) {
      for (const relic of CONTENT_PACK.relics) {
        const vm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            relics: [{ id: relic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
            lastEvents: [{ type: 'shrine_claimed', shrineId: 's_all', pos: { x: 4, y: 4 } }],
          },
          { content: CONTENT_PACK },
        );
        const line = vm.latestEventLine ?? '';
        assertCleanCopy(line, `relic ${relic.id} @ tick ${tick}`);
        expect(line.length, `${relic.id} @ tick ${tick}: "${line}"`).toBeLessThanOrEqual(42);
        expect(line, `${relic.id} @ tick ${tick}: zero ellipsis truncation in "${line}"`).not.toContain('…');
        expect(
          countOpenParens(line),
          `${relic.id} @ tick ${tick}: balanced parens in "${line}"`,
        ).toBe(countCloseParens(line));

        const cueMatch = line.match(/（▲([^；）]+)(?:；▼([^）]+))?）/);
        expect(cueMatch, `${relic.id} @ tick ${tick}: expected ▲/▼ cue in "${line}"`).not.toBeNull();
        const upClause = cueMatch?.[1] ?? '';
        const downClause = cueMatch?.[2] ?? '';
        if (/\d/.test(relic.upsideSummary)) {
          expect(upClause, `${relic.id} @ tick ${tick} ▲ must keep number: "${line}"`).toMatch(/\d/);
        }
        if (/\d/.test(relic.downsideSummary)) {
          expect(downClause, `${relic.id} @ tick ${tick} ▼ must keep number: "${line}"`).toMatch(/\d/);
        }
      }
    }
  });

  it('preserves trailing numbers via generic numeric fallback even for unseen custom relic prose', () => {
    const base = createExploreBase(16780);
    const customRelic = {
      ...CONTENT_PACK.relics[0]!,
      id: 'relic_custom_unseen_prose',
      name: '秘纹古匣',
      upsideSummary: '在深渊回廊极夜条件下持续积蓄古阵威能使伤害提升 42%',
      downsideSummary: '每逢踏入未知石廊区域时额外招致异兽警觉增幅 19点',
    };
    const customPack = {
      ...CONTENT_PACK,
      relics: [...CONTENT_PACK.relics, customRelic],
    };
    const vm = projectRunStateToViewModel(
      {
        ...base,
        tick: 15,
        relics: [{ id: customRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
        lastEvents: [{ type: 'shrine_claimed', shrineId: 's_custom', pos: { x: 4, y: 4 } }],
      },
      { content: customPack },
    );
    const line = vm.latestEventLine ?? '';
    assertCleanCopy(line, 'custom unseen relic prose');
    expect(line.length).toBeLessThanOrEqual(42);
    expect(line).toContain('42%');
    expect(line).toContain('19点');
  });
});

// =============================================================================
// 4. [R115-Play-4][P2] Unified Chase Whisper Spacing Within 277px Width Budget
// =============================================================================

describe('[R115-Play-4][P2] Unified chase whisper bearing & distance spacing across equal-width pursuers', () => {
  it('uses unified spaced 自<方位>逼近 · 距 d 格 (zero raw coords) for 4-char unseen elite/boss and common pursuers while staying <= 277px', () => {
    const base = createExploreBase(16780);
    const width = 44;
    const height = 24;
    const wideFloor: DungeonFloor = {
      ...base.dungeon,
      width,
      height,
      tiles: new Array<TileKind>(width * height).fill('floor'),
      visible: new Array<boolean>(width * height).fill(true),
      explored: new Array<boolean>(width * height).fill(true),
      playerPos: { x: 32, y: 14 },
    };

    const cases: ReadonlyArray<{
      readonly label: string;
      readonly tick: number;
      readonly tier: 'common' | 'elite' | 'boss';
      readonly expectedName: string;
      readonly pos: { readonly x: number; readonly y: number };
      readonly expectedBearing: string;
      readonly expectedDist: number;
    }> = [
      {
        label: 'unseen common',
        tick: 24,
        tier: 'common',
        expectedName: '未知夜兽',
        pos: { x: 32, y: 19 },
        expectedBearing: '南侧',
        expectedDist: 5,
      },
      {
        label: 'unseen elite',
        tick: 24,
        tier: 'elite',
        expectedName: '未知精锐',
        pos: { x: 38, y: 14 },
        expectedBearing: '东侧',
        expectedDist: 6,
      },
      {
        label: 'unseen boss at 3-digit tick',
        tick: 120,
        tier: 'boss',
        expectedName: '未知镇守',
        pos: { x: 38, y: 14 },
        expectedBearing: '东侧',
        expectedDist: 6,
      },
    ];

    for (const tc of cases) {
      const vm = projectRunStateToViewModel(
        {
          ...base,
          tick: tc.tick,
          codex: {
            ...base.codex,
            entries: {
              ...base.codex.entries,
              corrode_bronze: {
                speciesId: 'corrode_bronze',
                seenCount: 0,
                pactedCount: 0,
                discoveredAffixes: [],
              },
            },
          },
          dungeon: {
            ...wideFloor,
            encounters: [
              {
                id: 'enc_u',
                speciesId: 'corrode_bronze',
                tier: tc.tier,
                pos: tc.pos,
                aiState: 'chasing',
                aggroRadius: 6,
                resolved: false,
              },
            ],
          },
          lastEvents: [
            {
              type: 'encounter_moved',
              encounterId: 'enc_u',
              from: { x: tc.pos.x + 1, y: tc.pos.y },
              to: tc.pos,
              aiState: 'chasing',
            },
          ],
        },
        { content: CONTENT_PACK },
      );
      assertCleanCopy(vm.latestEventLine, tc.label);
      expect(vm.latestEventLine).toBe(
        `#${tc.tick} ${tc.expectedName} 自${tc.expectedBearing}逼近 · 距 ${tc.expectedDist} 格`,
      );
      expect(vm.latestEventLine).not.toMatch(/\(\s*\d+\s*,\s*\d+\s*\)/);
      expect(estimateMono12WidthPx(vm.latestEventLine!)).toBeLessThanOrEqual(277);
    }

    // Over-budget huge tick (#9999) + 2-digit coords auto-compacts cleanly to stay <= 277px
    const hugeTickVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 9999,
        dungeon: {
          ...wideFloor,
          encounters: [
            {
              id: 'enc_huge_tick',
              speciesId: 'corrode_bronze',
              tier: 'common',
              pos: { x: 38, y: 19 },
              aiState: 'chasing',
              aggroRadius: 6,
              resolved: false,
            },
          ],
        },
        lastEvents: [
          {
            type: 'encounter_moved',
            encounterId: 'enc_huge_tick',
            from: { x: 39, y: 19 },
            to: { x: 38, y: 19 },
            aiState: 'chasing',
          },
        ],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(hugeTickVm.latestEventLine, 'huge tick auto-compact');
    expect(estimateMono12WidthPx(hugeTickVm.latestEventLine!)).toBeLessThanOrEqual(277);
  });
});

// =============================================================================
// 5. [R112-Play-2][P2] Explicit "3 步" Flee Disengage Whisper
// =============================================================================

describe('[R112-Play-2][P2] Flee disengage whisper explicitly states the 3-step grace window', () => {
  it('states 3 步内可穿身脱离 matching sim FLEE_DISENGAGE_GRACE_STEPS instead of vague 可短暂穿身脱离', () => {
    const base = createExploreBase(16780);
    const vm = projectRunStateToViewModel(
      {
        ...base,
        tick: 31,
        lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: 10 }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(vm.latestEventLine, 'fled succeeded whisper');
    expect(FLEE_DISENGAGE_GRACE_STEPS).toBe(3);
    expect(vm.latestEventLine).toBe(
      `#31 撤退脱战（本层敌意 +10，${FLEE_DISENGAGE_GRACE_STEPS} 步内可穿身脱离）`,
    );
    expect(vm.latestEventLine).not.toContain('可短暂穿身脱离');

    // Defensive NaN hostilityDelta guard
    const nanVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 32,
        lastEvents: [{ type: 'fled', succeeded: true, hostilityDelta: Number.NaN }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanCopy(nanVm.latestEventLine, 'fled NaN hostilityDelta');
    expect(nanVm.latestEventLine).toBe('#32 撤退脱战（本层敌意 +0，3 步内可穿身脱离）');
  });
});

// =============================================================================
// 6. [R115-RedTeam-R2] 4 Security / Boundary / Parity Hardening Regressions
// =============================================================================

describe('[R115-RedTeam-R2] ReDoS, orphan parens, tight budget / NaN maxLen, and boss disengageGraceSteps parity', () => {
  it('[P1] strips 50,000 unbalanced Chinese and ASCII opening parentheses in linear time (< 50ms) without leaking parens', () => {
    const base = createExploreBase(16780);
    const hostileCases: ReadonlyArray<{ readonly label: string; readonly raw: string }> = [
      { label: '50k fullwidth open parens', raw: '（'.repeat(50_000) },
      { label: '50k ASCII open parens', raw: '('.repeat(50_000) },
    ];

    for (const hc of hostileCases) {
      const customRelic = {
        ...CONTENT_PACK.relics[0]!,
        id: `relic_redos_${hc.label.slice(0, 6)}`,
        name: '测速铜鉴',
        upsideSummary: hc.raw,
        downsideSummary: '全队直接伤害降低 5%',
      };
      const customPack = {
        ...CONTENT_PACK,
        relics: [...CONTENT_PACK.relics, customRelic],
      };
      const t0 = performance.now();
      const vm = projectRunStateToViewModel(
        {
          ...base,
          tick: 15,
          relics: [{ id: customRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
          lastEvents: [{ type: 'shrine_claimed', shrineId: 's_redos', pos: { x: 4, y: 4 } }],
        },
        { content: customPack },
      );
      const elapsedMs = performance.now() - t0;
      expect(elapsedMs, `${hc.label} took ${elapsedMs.toFixed(1)}ms`).toBeLessThan(50);
      assertCleanCopy(vm.latestEventLine, hc.label);
      expect(countOpenParens(vm.latestEventLine!)).toBe(countCloseParens(vm.latestEventLine!));
      expect(vm.latestEventLine).not.toContain('（（');
      expect(vm.latestEventLine).not.toContain('((');
    }
  });

  it('[P2] returns empty clause for paren-only or punctuation-only summaries and falls back cleanly without orphan parens', () => {
    const base = createExploreBase(16780);
    const badInputs = ['（）', '()', '（（（（（（', '，，；；。。！？'] as const;

    for (const bad of badInputs) {
      // 1. One bad side + one valid side -> cleanly renders only the valid side (zero leaked parens)
      const oneGoodRelic = {
        ...CONTENT_PACK.relics[0]!,
        id: 'relic_orphan_one',
        name: '青铜小鉴',
        upsideSummary: bad,
        downsideSummary: '全队直接伤害降低 5%',
      };
      const vmOne = projectRunStateToViewModel(
        {
          ...base,
          tick: 15,
          relics: [{ id: oneGoodRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
          lastEvents: [{ type: 'shrine_claimed', shrineId: 's_orphan1', pos: { x: 4, y: 4 } }],
        },
        { content: { ...CONTENT_PACK, relics: [...CONTENT_PACK.relics, oneGoodRelic] } },
      );
      const lineOne = vmOne.latestEventLine ?? '';
      assertCleanCopy(lineOne, `orphan one-good ${bad}`);
      expect(countOpenParens(lineOne)).toBe(countCloseParens(lineOne));
      expect(lineOne).not.toContain('▲');
      expect(lineOne).toContain('▼');
      expect(lineOne).toContain('5%');
      expect(lineOne).not.toContain('（）');
      expect(lineOne).not.toContain('()');
      expect(lineOne).not.toContain('（（');

      // 2. Both sides paren-only -> cleanly skips cue with balanced parens
      const bothBadRelic = {
        ...CONTENT_PACK.relics[0]!,
        id: 'relic_orphan_both',
        name: '空纹石片',
        upsideSummary: bad,
        downsideSummary: bad,
      };
      const vmBoth = projectRunStateToViewModel(
        {
          ...base,
          tick: 15,
          relics: [{ id: bothBadRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
          lastEvents: [{ type: 'shrine_claimed', shrineId: 's_orphan2', pos: { x: 4, y: 4 } }],
        },
        { content: { ...CONTENT_PACK, relics: [...CONTENT_PACK.relics, bothBadRelic] } },
      );
      const lineBoth = vmBoth.latestEventLine ?? '';
      assertCleanCopy(lineBoth, `orphan both-bad ${bad}`);
      expect(countOpenParens(lineBoth)).toBe(countCloseParens(lineBoth));
      expect(lineBoth).not.toContain('▲');
      expect(lineBoth).not.toContain('▼');
    }
  });

  it('[P2] strictly enforces tight totalCueBudget (6..14 compact & spaced), guards NaN/Infinity maxLen, and keeps long custom relic names <= 42 chars', () => {
    const base = createExploreBase(16780);
    const sampleRelic = CONTENT_PACK.relics[0]!;

    // 1. Long custom relic names producing head.length in 30..36 (totalCueBudget in 12..6) stay <= 42 chars with a real cue
    for (let nameLen = 19; nameLen <= 25; nameLen += 1) {
      // prefix '#15 ' (4) + '获「' (2) + name (nameLen) + '」(战斗)' (5) => head.length = 11 + nameLen = 30..36
      const longName = '古'.repeat(nameLen);
      const customRelic = {
        ...sampleRelic,
        id: `relic_long_${nameLen}`,
        name: longName,
      };
      const vm = projectRunStateToViewModel(
        {
          ...base,
          tick: 15,
          relics: [{ id: customRelic.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
          lastEvents: [{ type: 'shrine_claimed', shrineId: 's_long', pos: { x: 4, y: 4 } }],
        },
        { content: { ...CONTENT_PACK, relics: [...CONTENT_PACK.relics, customRelic] } },
      );
      const line = vm.latestEventLine ?? '';
      assertCleanCopy(line, `long relic name len=${nameLen}`);
      expect(line.length, `headLen=${11 + nameLen}: "${line}"`).toBeLessThanOrEqual(42);
      expect(line, `headLen=${11 + nameLen}: expected cue in "${line}"`).toContain('▲');
    }

    // 2. Direct unit checks for NaN/Infinity maxLen and exact totalCueBudget 6..14 (compact & spaced)
    const summarizeFn = (
      liveAdapter as unknown as {
        readonly summarizeRelicWhisperClause?: (raw: string | undefined, maxLen?: number) => string;
      }
    ).summarizeRelicWhisperClause;
    const formatCueFn = (
      liveAdapter as unknown as {
        readonly formatRelicUpsideDownsideCue?: (
          relicDef: typeof sampleRelic | undefined,
          maxClauseLen?: number,
          compact?: boolean,
          totalCueBudget?: number,
        ) => string;
      }
    ).formatRelicUpsideDownsideCue;

    expect(typeof summarizeFn).toBe('function');
    expect(typeof formatCueFn).toBe('function');

    for (const badMax of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const res = summarizeFn!(sampleRelic.upsideSummary, badMax);
      expect(res.length, `maxLen=${String(badMax)}`).toBeGreaterThan(0);
      expect(res.length, `maxLen=${String(badMax)}`).toBeLessThanOrEqual(24);
      expect(res).toContain('1');
    }

    const singleSideRelic = { ...sampleRelic, downsideSummary: '' };
    for (const compact of [true, false]) {
      for (let budget = 6; budget <= 14; budget += 1) {
        const dualCue = formatCueFn!(sampleRelic, 24, compact, budget);
        expect(
          dualCue.length,
          `dual compact=${String(compact)} budget=${budget}: "${dualCue}"`,
        ).toBeLessThanOrEqual(budget);
        expect(dualCue.length).toBeGreaterThan(0);

        const singleCue = formatCueFn!(singleSideRelic, 24, compact, budget);
        expect(
          singleCue.length,
          `single compact=${String(compact)} budget=${budget}: "${singleCue}"`,
        ).toBeLessThanOrEqual(budget);
        expect(singleCue.length).toBeGreaterThan(0);
      }
    }
  });

  it('[P2] ignores stale disengageGraceSteps > 0 on chasing Boss encounters (tier: boss and legacy isBoss: true) in parity with sim', () => {
    const bossCases: ReadonlyArray<{ readonly label: string; readonly enc: EncounterNode }> = [
      {
        label: 'tier: boss with stale disengageGraceSteps: 3',
        enc: {
          id: 'enc_boss_stale_grace',
          speciesId: 'corrode_fume',
          tier: 'boss',
          pos: { x: 4, y: 3 },
          aiState: 'chasing',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 3,
        },
      },
      {
        label: 'legacy isBoss: true with stale disengageGraceSteps: 3',
        enc: {
          id: 'enc_legacy_boss_stale_grace',
          speciesId: 'corrode_fume',
          tier: 'common',
          pos: { x: 4, y: 3 },
          aiState: 'chasing',
          aggroRadius: 5,
          resolved: false,
          disengageGraceSteps: 3,
          isBoss: true,
        } as unknown as EncounterNode,
      },
    ];

    activeDom = installFakeDom();
    const modal = mountVaultOfferModal(activeDom.host as unknown as HTMLElement, {
      onChoose: vi.fn(),
    });
    try {
      for (const bc of bossCases) {
        const state = makeRoomVaultState({ encounters: [bc.enc] });
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        expect(vm.pendingVault?.nearbyAlertableCount, bc.label).toBe(0);
        expect(vm.pendingVault?.nearbyChasingCount, bc.label).toBe(1);
        expect(vm.pendingVault?.nearbyChasingHasBoss, bc.label).toBe(true);

        modal.update(vm.pendingVault!);
        const tag = activeDom.host.findByClass('nc-vault-option-tag')!.textContent;
        const downside = activeDom.host
          .findByClass('nc-vault-option--plunder')!
          .findByClass('nc-vault-downside')!.textContent;
        expect(tag, bc.label).toBe('镇守临近');
        expect(tag, bc.label).not.toContain('静谧');
        expect(downside, bc.label).toContain('含镇守');
        expect(downside, bc.label).not.toContain('近邻无游荡敌兽');
      }
    } finally {
      modal.destroy();
    }
  });

  it('[R3][dev-content parity] splits explanatory colon clauses (： / :) and condenses 常规技能直伤降低 without ellipsis across ticks 0, 15, 120', () => {
    const base = createExploreBase(16780);
    const wellChimeDaA9 = {
      ...CONTENT_PACK.relics.find((r) => r.id === 'relic_well_chime')!,
      upsideSummary:
        '井铃清颤牵引破绽，全队任意夜兽施加「虚弱」时额外 +1 层（受 5 层上限约束）且保留满额火力，加速叠弱压攻（每层削敌伤 7%、5 层封顶 -35%）并凑齐「结契」2/3 件共鸣（+7%/+14% 结契率，3 件另降开场敌意 8）',
      downsideSummary:
        '铜铃入廊惊扰兽性，敌方开场初始敌意提高 15 点（折合 -7.5% 结契率）：未叠弱（0 层）或目标已满 5 层虚弱遭上限截断时净 -7.5%；单次额外 +1 层虚弱仅净 +0.5%，连续低层叠弱未触顶累计额外 +2 层时单件可达净 +8.5%，须凭多次低层叠弱、配安抚消敌意或激活「结契」共鸣方显稳定结契收益',
    };
    const kilnBellowsDaA9 = {
      ...CONTENT_PACK.relics.find((r) => r.id === 'relic_kiln_bellows')!,
      downsideSummary:
        '风箱急鼓散焰耗势，全队常规技能直伤降低 5%（引爆不受减成；多件直伤减成叠加至多 -75% / ×0.25），与余烬灯芯结契代价及残炭火折回血代价正交分轨，更宜走叠薪引爆推进',
    };
    const asciiColonRelic = {
      ...CONTENT_PACK.relics[0]!,
      id: 'relic_ascii_colon_probe',
      name: '青铜小钟',
      upsideSummary: '探索视野 +1: 照亮暗廊转角并提前识破巡兽动向',
      downsideSummary: '开场敌意+15点: 未叠弱或目标已满5层时净结契率 -7.5%，每次额外叠弱 +0.5%',
    };
    const customPack = {
      ...CONTENT_PACK,
      relics: [
        ...CONTENT_PACK.relics.filter(
          (r) => r.id !== 'relic_well_chime' && r.id !== 'relic_kiln_bellows',
        ),
        wellChimeDaA9,
        kilnBellowsDaA9,
        asciiColonRelic,
      ],
    };

    const cases: ReadonlyArray<{
      readonly id: string;
      readonly expectedUpToken: string;
      readonly expectedDownToken: string;
    }> = [
      { id: 'relic_well_chime', expectedUpToken: '1', expectedDownToken: '15' },
      { id: 'relic_kiln_bellows', expectedUpToken: '2', expectedDownToken: '5%' },
      { id: 'relic_ascii_colon_probe', expectedUpToken: '+1', expectedDownToken: '15' },
    ];

    for (const tick of [0, 15, 120]) {
      for (const tc of cases) {
        const vm = projectRunStateToViewModel(
          {
            ...base,
            tick,
            relics: [{ id: tc.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }],
            lastEvents: [{ type: 'shrine_claimed', shrineId: 's_colon', pos: { x: 4, y: 4 } }],
          },
          { content: customPack },
        );
        const line = vm.latestEventLine ?? '';
        assertCleanCopy(line, `${tc.id} @ tick ${tick}`);
        expect(line.length, `${tc.id} @ tick ${tick}: "${line}"`).toBeLessThanOrEqual(42);
        expect(line, `${tc.id} @ tick ${tick}: zero ellipsis in "${line}"`).not.toContain('…');
        expect(line, `${tc.id} @ tick ${tick}: no trailing colon prose in "${line}"`).not.toMatch(
          /[：:]/,
        );
        expect(countOpenParens(line)).toBe(countCloseParens(line));
        const cueMatch = line.match(/（▲([^；）]+)；▼([^）]+)）/);
        expect(cueMatch, `${tc.id} @ tick ${tick}: expected ▲/▼ cue in "${line}"`).not.toBeNull();
        expect(cueMatch![1]).toContain(tc.expectedUpToken);
        expect(cueMatch![2]).toContain(tc.expectedDownToken);
      }
    }
  });
});
