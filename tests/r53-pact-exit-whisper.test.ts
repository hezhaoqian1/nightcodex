import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => ({
          getContext: () => null,
          refresh: () => {},
        }),
      };
      public readonly add = {
        image: () => ({ destroy: () => {} }),
      };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        once: () => {},
        off: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  ExploreScene,
  resolveExploreLatestEventLine,
} from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type CreatureInstance,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM Harness for ExploreScene
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public title = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, true);
      }
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) {
        this.classList.toggle(token, false);
      }
    },
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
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
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
    this.isConnected = false;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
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

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  public getContext(): null {
    return null;
  }

  public getBoundingClientRect(): DOMRect {
    return {
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 120,
      bottom: 36,
      width: 120,
      height: 36,
      toJSON: () => ({}),
    } as DOMRect;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.tabIndex = 0;
  }
}

const ENV_GLOBALS = [
  'document',
  'window',
  'localStorage',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

interface TestEnv {
  readonly host: FakeElement;
  dispatchWindowKeyDown(init: {
    code: string;
    key?: string;
    shiftKey?: boolean;
    repeat?: boolean;
  }): { readonly defaultPrevented: boolean };
  restore(): void;
}

function installTestEnv(search = ''): TestEnv {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of ENV_GLOBALS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }

  const host = new FakeElement('div');
  const storage = new Map<string, string>();
  const windowListeners: ListenerEntry[] = [];
  const doc = {
    body: host,
    activeElement: null as unknown,
    visibilityState: 'visible',
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };

  const localStorageStub = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => {
      storage.set(key, value);
    },
    removeItem: (key: string) => {
      storage.delete(key);
    },
    clear: () => {
      storage.clear();
    },
  };

  const win = {
    location: { search },
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    localStorage: localStorageStub,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      windowListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
      const idx = windowListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === Boolean(capture),
      );
      if (idx >= 0) windowListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', {
    value: localStorageStub,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    dispatchWindowKeyDown(init) {
      let defaultPrevented = false;
      let immediateStopped = false;
      const ev = {
        code: init.code,
        key: init.key ?? init.code,
        shiftKey: Boolean(init.shiftKey),
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: Boolean(init.repeat),
        isComposing: false,
        target: null,
        get defaultPrevented(): boolean {
          return defaultPrevented;
        },
        preventDefault(): void {
          defaultPrevented = true;
        },
        stopPropagation(): void {},
        stopImmediatePropagation(): void {
          immediateStopped = true;
        },
      };
      const captureListeners = windowListeners.filter((e) => e.type === 'keydown' && e.capture);
      const bubbleListeners = windowListeners.filter((e) => e.type === 'keydown' && !e.capture);
      for (const entry of [...captureListeners, ...bubbleListeners]) {
        if (immediateStopped) break;
        entry.listener(ev);
      }
      return { defaultPrevented };
    },
    restore() {
      for (const key of ENV_GLOBALS) {
        const desc = prev.get(key);
        if (desc !== undefined) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          Reflect.deleteProperty(globalThis, key);
        }
      }
    },
  };
}

interface SceneInternals {
  runState: RunState | null;
  currentVm: UiViewModel;
  selectedTargetIndex: number;
  pactReplaceModal: { isOpen(): boolean } | null;
  create(): void;
  dispose(): void;
  refreshViewModel(): void;
}

function walkIntoFirstEncounter(seed: number): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const enc = state.dungeon.encounters.find((e) => !e.resolved);
  if (!enc) throw new Error(`Seed ${seed} has no encounters`);
  const { width, height, tiles } = state.dungeon;
  const start = state.dungeon.playerPos;
  const targetKey = `${enc.pos.x},${enc.pos.y}`;
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  const queue: Array<{ x: number; y: number; path: Array<'up' | 'down' | 'left' | 'right'> }> = [
    { x: start.x, y: start.y, path: [] },
  ];
  const visited = new Set<string>([`${start.x},${start.y}`]);
  let foundPath: Array<'up' | 'down' | 'left' | 'right'> | null = null;
  while (queue.length > 0) {
    const cur = queue.shift()!;
    if (`${cur.x},${cur.y}` === targetKey) {
      foundPath = cur.path;
      break;
    }
    for (const d of dirs) {
      const nx = cur.x + d.dx;
      const ny = cur.y + d.dy;
      if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
      if (tiles[ny * width + nx] === 'wall') continue;
      const key = `${nx},${ny}`;
      if (visited.has(key)) continue;
      visited.add(key);
      queue.push({ x: nx, y: ny, path: [...cur.path, d.dir] });
    }
  }
  if (!foundPath) throw new Error(`No path to encounter for seed ${seed}`);
  for (const dir of foundPath) {
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (state.phase === 'battle') return state;
  }
  throw new Error(`Did not enter battle on seed ${seed}`);
}

/**
 * Reproduce the exact R53 live playtest Battle #3 Turn 4 condition:
 * Full 3/3 party led by `echo_eave` (which has on_turn_end passive `echo_wind`「断檐余鸣」),
 * facing a low-HP `seal_tile` (瓦印兽) that casts `seal_eave_tile` (+shield) after a failed
 * `[Shift+P]` codex-only pact attempt, and then dies to `echo_wind` breaking its newly gained
 * shield on the very same tick — transitioning `battle -> explore`!
 */
function findDeterministicShiftPFailEotShieldBreakWinBattle(): RunState {
  const sealTileSpec = CONTENT_PACK.species.find((s) => s.id === 'seal_tile');
  if (!sealTileSpec) throw new Error('Expected seal_tile species in CONTENT_PACK');

  for (let seed = 5301; seed <= 5380; seed += 1) {
    const baseBattle = walkIntoFirstEncounter(seed);
    if (baseBattle.phase !== 'battle' || baseBattle.battle === null) continue;
    const baseEnemy = baseBattle.battle.enemies[0]!;
    const sealTileEnemy: CreatureInstance = {
      ...baseEnemy,
      speciesId: 'seal_tile',
      clan: sealTileSpec.clan,
      element: sealTileSpec.element,
      row: 'front',
      hp: 4,
      maxHp: 52,
      shield: 0,
      atk: 14,
      def: 10,
      spd: 10,
      charge: 0,
      hostility: 38,
      skillIds: ['seal_eave_tile'],
      statuses: [],
    };
    const lead = baseBattle.party.members[baseBattle.party.activeIndex]!;
    const boostedLead: CreatureInstance = {
      ...lead,
      hp: Math.max(1, lead.maxHp - 25),
      atk: Math.max(lead.atk, 32), // Ensures `echo_wind` breaks `seal_eave_tile` shield AND KOs 4 HP seal_tile
      spd: 17,
    };
    const candidate: RunState = {
      ...baseBattle,
      party: {
        ...baseBattle.party,
        members: baseBattle.party.members.map((m, idx) =>
          idx === baseBattle.party.activeIndex ? boostedLead : m,
        ),
      },
      battle: {
        ...baseBattle.battle,
        isBoss: false,
        enemies: [sealTileEnemy],
        pactTargetUid: sealTileEnemy.uid,
        pactAttempts: 0,
        enemyShieldBroken: true,
        brokenEnemyUids: [sealTileEnemy.uid],
      },
    };
    const after = step(
      candidate,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
      CONTENT_PACK,
    );
    const hasFailedPact = after.lastEvents.some(
      (ev) => ev.type === 'pact_resolved' && ev.succeeded === false,
    );
    const hasEnemyShieldBreak = after.lastEvents.some(
      (ev) => ev.type === 'shield_broken' && ev.targetUid === sealTileEnemy.uid,
    );
    const hasBattleToExplore = after.lastEvents.some(
      (ev) => ev.type === 'phase_changed' && ev.from === 'battle' && ev.to === 'explore',
    );
    if (
      after.phase === 'explore' &&
      after.battle === null &&
      hasFailedPact &&
      hasEnemyShieldBreak &&
      hasBattleToExplore
    ) {
      return candidate;
    }
  }
  throw new Error('Failed to find deterministic [Shift+P] fail + EOT shield-break KO battle');
}

describe('R53 Live Playtest Regression — Failed [Shift+P] + Same-Tick EOT Kill Whisper Overwrite', () => {
  let activeEnv: TestEnv | null = null;

  afterEach(() => {
    activeEnv?.restore();
    activeEnv = null;
  });

  it('sanitizes failed pact_resolved + enemy shield_broken + battle->explore victory in resolveExploreLatestEventLine instead of leaking #164 护盾碎裂！破绽大开', () => {
    const baseExplore = createRun(53001, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // 1. Exact R53 Battle #3 tick #164 event trace: failed pact -> enemy shield gain & EOT shield_broken -> KO -> heal +20 -> explore
    const r53Events: readonly SimEvent[] = [
      { type: 'pact_attempted', speciesId: 'seal_tile', targetUid: 'enemy_tile_0', chanceBp: 2300 },
      { type: 'pact_resolved', speciesId: 'seal_tile', succeeded: false, chanceBp: 2300, enraged: true },
      { type: 'shield_broken', targetUid: 'enemy_tile_0' },
      { type: 'unit_fainted', uid: 'enemy_tile_0', side: 'enemy' },
      {
        type: 'heal_resolved',
        actorUid: baseExplore.party.members[0]!.uid,
        targetUid: baseExplore.party.members[0]!.uid,
        amount: 20,
        resultingHp: baseExplore.party.members[0]!.maxHp,
      },
      { type: 'phase_changed', from: 'battle', to: 'explore' },
    ];
    const r53State: RunState = {
      ...baseExplore,
      tick: 164,
      phase: 'explore',
      battle: null,
      lastEvents: r53Events,
    };

    // With [R90-Play-2], raw liveAdapter already prioritizes pact_resolved over trailing shield_broken,
    // and resolveExploreLatestEventLine cleanly sanitizes both the raw whisper and any stale '#164 护盾碎裂！破绽大开'
    const rawVm = projectRunStateToViewModel(r53State, { content: CONTENT_PACK });
    expect(rawVm.latestEventLine ?? '').toContain('结契未果');
    expect(rawVm.latestEventLine ?? '').not.toContain('护盾碎裂');

    const resolved = resolveExploreLatestEventLine(r53State, rawVm.latestEventLine) ?? '';
    expect(resolved).toBe('#164 结契未果（23%）· 胜出脱战 · 休整回复 +20 气血');
    expect(resolveExploreLatestEventLine(r53State, '#164 护盾碎裂！破绽大开')).toBe(
      '#164 结契未果（23%）· 胜出脱战 · 休整回复 +20 气血',
    );
    expect(resolved).not.toContain('护盾碎裂');
    expect(resolved).not.toContain('破绽大开');
    expect(resolved).not.toContain('Shift+P');
    expect(resolved).not.toContain('入谱');
    expect(findForbiddenTerm(resolved)).toBeNull();

    // 2. Failed pact + EOT kill WITHOUT shield_broken and WITHOUT post-battle heal:
    //    must replace dead-enemy `陷入激怒！攻防跃升` with clean failed-pact victory exit whisper
    const noShieldBreakState: RunState = {
      ...baseExplore,
      tick: 165,
      phase: 'explore',
      battle: null,
      lastEvents: [
        { type: 'pact_attempted', speciesId: 'seal_tile', targetUid: 'enemy_tile_0', chanceBp: 2300 },
        { type: 'pact_resolved', speciesId: 'seal_tile', succeeded: false, chanceBp: 2300, enraged: true },
        { type: 'unit_fainted', uid: 'enemy_tile_0', side: 'enemy' },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const rawNoShieldVm = projectRunStateToViewModel(noShieldBreakState, { content: CONTENT_PACK });
    expect(rawNoShieldVm.latestEventLine ?? '').toContain('陷入激怒');
    const resolvedNoShield =
      resolveExploreLatestEventLine(noShieldBreakState, rawNoShieldVm.latestEventLine) ?? '';
    expect(resolvedNoShield).toBe('#165 结契未果（23%）· 胜出脱战 · 继续探索夜墟');
    expect(resolvedNoShield).not.toContain('陷入激怒');
    expect(findForbiddenTerm(resolvedNoShield)).toBeNull();

    // 3. Multi-enemy turn: foe #1 pacted (succeeded: true), then foe #2 suffers shield_broken + EOT KO -> explore
    //    must NEVER leak stale `护盾碎裂！破绽大开` AND must preserve pact success + victory exit!
    const multiEnemyPactWinState: RunState = {
      ...baseExplore,
      tick: 166,
      phase: 'explore',
      battle: null,
      lastEvents: [
        { type: 'pact_attempted', speciesId: 'seal_tile', targetUid: 'enemy_tile_0', chanceBp: 5200 },
        { type: 'pact_resolved', speciesId: 'seal_tile', succeeded: true, chanceBp: 5200, enraged: false },
        { type: 'shield_broken', targetUid: 'enemy_tile_1' },
        { type: 'unit_fainted', uid: 'enemy_tile_1', side: 'enemy' },
        {
          type: 'heal_resolved',
          actorUid: baseExplore.party.members[0]!.uid,
          targetUid: baseExplore.party.members[0]!.uid,
          amount: 12,
          resultingHp: baseExplore.party.members[0]!.maxHp,
        },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const rawMultiVm = projectRunStateToViewModel(multiEnemyPactWinState, { content: CONTENT_PACK });
    expect(rawMultiVm.latestEventLine ?? '').toContain('#166 结契成功！瓦印兽');
    expect(rawMultiVm.latestEventLine ?? '').toContain('52%');
    expect(rawMultiVm.latestEventLine ?? '').not.toContain('护盾碎裂');
    const resolvedMulti =
      resolveExploreLatestEventLine(multiEnemyPactWinState, rawMultiVm.latestEventLine) ?? '';
    expect(resolvedMulti).toContain('#166 结契成功！瓦印兽');
    expect(resolvedMulti).toContain('52%');
    expect(resolvedMulti).not.toContain('护盾碎裂');
    expect(resolvedMulti).not.toContain('破绽大开');
    expect(findForbiddenTerm(resolvedMulti)).toBeNull();
    const resolvedMultiFromStale =
      resolveExploreLatestEventLine(multiEnemyPactWinState, '#166 护盾碎裂！破绽大开') ?? '';
    expect(resolvedMultiFromStale).toContain('#166 结契成功！瓦印兽');
    expect(resolvedMultiFromStale).toContain('52%');
    expect(resolvedMultiFromStale).toContain('胜出脱战 · 休整回复 +12 气血');
    expect(resolvedMultiFromStale).not.toContain('护盾碎裂');
    expect(resolvedMultiFromStale).not.toContain('破绽大开');
    expect(findForbiddenTerm(resolvedMultiFromStale)).toBeNull();

    // 4. Positive controls: clean pact success, boss defeat after failed pact, pending explore offer, and stale non-transition explore
    const cleanPactWinState: RunState = {
      ...baseExplore,
      tick: 167,
      phase: 'explore',
      battle: null,
      lastEvents: [
        { type: 'pact_attempted', speciesId: 'seal_tile', targetUid: 'enemy_tile_0', chanceBp: 6400 },
        { type: 'pact_resolved', speciesId: 'seal_tile', succeeded: true, chanceBp: 6400, enraged: false },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const rawCleanPactVm = projectRunStateToViewModel(cleanPactWinState, { content: CONTENT_PACK });
    expect(resolveExploreLatestEventLine(cleanPactWinState, rawCleanPactVm.latestEventLine)).toBe(
      rawCleanPactVm.latestEventLine,
    );

    const bossSlainAfterFailedPactState: RunState = {
      ...baseExplore,
      floor: 3,
      tick: 168,
      phase: 'explore',
      battle: null,
      lastEvents: [
        { type: 'pact_attempted', speciesId: 'corrode_fume', targetUid: 'boss_0', chanceBp: 1500 },
        { type: 'pact_resolved', speciesId: 'corrode_fume', succeeded: false, chanceBp: 1500, enraged: true },
        { type: 'shield_broken', targetUid: 'boss_0' },
        { type: 'unit_fainted', uid: 'boss_0', side: 'enemy' },
        {
          type: 'boss_defeated',
          bossUid: 'boss_0',
          archetypeId: 'f3_fume',
          floor: 3,
          finalPhase: 2,
          outcome: 'slain',
          partyHealAmount: 20,
          relicRewardGranted: false,
        },
        { type: 'phase_changed', from: 'battle', to: 'explore' },
      ],
    };
    const rawBossVm = projectRunStateToViewModel(bossSlainAfterFailedPactState, { content: CONTENT_PACK });
    expect(rawBossVm.latestEventLine ?? '').toContain('伏诛退散');
    expect(resolveExploreLatestEventLine(bossSlainAfterFailedPactState, rawBossVm.latestEventLine)).toBe(
      rawBossVm.latestEventLine,
    );

    expect(
      resolveExploreLatestEventLine(r53State, rawVm.latestEventLine, { hasPendingExploreOffer: true }),
    ).toBe(rawVm.latestEventLine);

    const staleNonTransitionExplore: RunState = {
      ...baseExplore,
      tick: 169,
      phase: 'explore',
      battle: null,
      lastEvents: [
        { type: 'pact_attempted', speciesId: 'seal_tile', targetUid: 'enemy_tile_0', chanceBp: 2300 },
        { type: 'pact_resolved', speciesId: 'seal_tile', succeeded: false, chanceBp: 2300, enraged: true },
        { type: 'shield_broken', targetUid: 'enemy_tile_0' },
      ],
    };
    expect(resolveExploreLatestEventLine(staleNonTransitionExplore, '#169 护盾碎裂！破绽大开')).toBeNull();
  });

  it('guards malformed speciesId (undefined/null/whitespace) and non-finite/missing chanceBp on pact_resolved battle-exit whispers', () => {
    const baseExplore = createRun(53002, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
      maxFloors: 5,
    });

    // 1. Succeeded pact with malformed speciesId (undefined / null / blank) + non-finite/missing chanceBp
    const malformedSuccessCases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: unknown;
      readonly chanceBp: unknown;
      readonly expectedName: string;
      readonly expectedPct: string;
    }> = [
      { label: 'undefined speciesId + valid chanceBp', speciesId: undefined, chanceBp: 5200, expectedName: '未知异兽', expectedPct: '（52%）· ' },
      { label: 'null speciesId + NaN chanceBp', speciesId: null, chanceBp: Number.NaN, expectedName: '未知异兽', expectedPct: ' · ' },
      { label: 'whitespace speciesId + missing chanceBp', speciesId: '   ', chanceBp: undefined, expectedName: '未知异兽', expectedPct: ' · ' },
      { label: 'padded valid speciesId + valid chanceBp', speciesId: '  seal_tile  ', chanceBp: 4800, expectedName: '瓦印兽', expectedPct: '（48%）· ' },
    ];

    for (const tc of malformedSuccessCases) {
      const state: RunState = {
        ...baseExplore,
        tick: 170,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: tc.speciesId as string,
            succeeded: true,
            chanceBp: tc.chanceBp as number,
            enraged: false,
          },
          { type: 'shield_broken', targetUid: 'enemy_tile_1' },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
        ],
      };
      const line = resolveExploreLatestEventLine(state, '#170 护盾碎裂！破绽大开') ?? '';
      expect(line, tc.label).toBe(
        `#170 结契成功！${tc.expectedName} 已结契入谱${tc.expectedPct}胜出脱战 · 继续探索夜墟`,
      );
      expect(line, tc.label).not.toContain('undefined');
      expect(line, tc.label).not.toContain('null');
      expect(line, tc.label).not.toContain('NaN');
      expect(line, tc.label).not.toMatch(/\s{2,}/);
      expect(findForbiddenTerm(line), tc.label).toBeNull();
    }

    // 2. Failed pact with NaN / missing chanceBp omits pct cleanly without NaN or double spaces
    for (const badChanceBp of [Number.NaN, undefined] as const) {
      const state: RunState = {
        ...baseExplore,
        tick: 171,
        phase: 'explore',
        battle: null,
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: undefined as unknown as string,
            succeeded: false,
            chanceBp: badChanceBp as unknown as number,
            enraged: true,
          },
          { type: 'shield_broken', targetUid: 'enemy_tile_0' },
          { type: 'phase_changed', from: 'battle', to: 'explore' },
        ],
      };
      const line = resolveExploreLatestEventLine(state, '#171 护盾碎裂！破绽大开') ?? '';
      expect(line).toBe('#171 结契未果 · 胜出脱战 · 继续探索夜墟');
      expect(line).not.toContain('undefined');
      expect(line).not.toContain('NaN');
      expect(line).not.toMatch(/\s{2,}/);
      expect(findForbiddenTerm(line)).toBeNull();
    }
  });

  it('reproduces real [Shift+P] in ExploreScene with echo_eave EOT passive breaking seal_tile shield & ending battle without leaking 护盾碎裂！破绽大开', () => {
    activeEnv = installTestEnv('?new=1&seed=5301');
    const scene = new ExploreScene({
      uiContainer: activeEnv.host as unknown as HTMLElement,
    }) as unknown as SceneInternals;
    scene.create();

    try {
      const battleState = findDeterministicShiftPFailEotShieldBreakWinBattle();
      scene.runState = battleState;
      scene.selectedTargetIndex = 0;
      scene.refreshViewModel();

      // Dispatch genuine [Shift+P] keydown through ExploreScene
      activeEnv.dispatchWindowKeyDown({ code: 'KeyP', key: 'P', shiftKey: true });

      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      expect(scene.runState?.phase).toBe('explore');
      expect(scene.runState?.battle).toBeNull();

      // With [R90-Play-2], raw projection already prioritizes pact_resolved over trailing shield_broken
      const rawSnapshot = projectRunStateToViewModel(scene.runState!, { content: CONTENT_PACK });
      expect(rawSnapshot.latestEventLine ?? '').toContain('结契未果');
      expect(rawSnapshot.latestEventLine ?? '').not.toContain('护盾碎裂');

      // Verify ExploreScene sanitized whisper reports failed pact + battle victory cleanly
      const sceneWhisper = scene.currentVm.latestEventLine ?? '';
      expect(sceneWhisper).toMatch(/^#\d+\s+结契未果（\d+%）· 胜出脱战/);
      expect(sceneWhisper).not.toContain('护盾碎裂');
      expect(sceneWhisper).not.toContain('破绽大开');
      expect(sceneWhisper).not.toContain('Shift+P');
      expect(sceneWhisper).not.toContain('入谱');
      expect(findForbiddenTerm(sceneWhisper)).toBeNull();
    } finally {
      scene.dispose();
    }
  });
});
