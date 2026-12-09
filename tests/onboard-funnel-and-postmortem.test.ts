import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  ONBOARDING_FUNNEL_SCHEMA_VERSION,
  ONBOARDING_FUNNEL_STEPS,
  ONBOARDING_FUNNEL_STEP_LABELS,
  ONBOARDING_FUNNEL_STORAGE_KEY,
  clearOnboardingFunnel,
  createEmptyOnboardingFunnel,
  formatOnboardingFunnelMarkdown,
  loadOnboardingFunnel,
  observeBaseCampVisitForFunnel,
  observeRunStartForFunnel,
  observeRunStepForFunnel,
  recordFunnelMilestone,
  saveOnboardingFunnel,
  summarizeOnboardingFunnel,
  type OnboardingFunnelState,
  type OnboardingFunnelStepId,
  type OnboardingFunnelStorageLike,
} from '../src/save/onboardingFunnel';
import {
  createRun,
  stateHash,
  step,
  type Direction,
  type EncounterNode,
  type RunState,
} from '../src/sim/index';
import {
  buildDefeatPostmortemTip,
  createLiveViewModelSource,
  projectRunStateToViewModel,
  type DefeatPostmortemInput,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

const WORKTREE_ROOT = path.resolve(__dirname, '..');
const SLANG_RE =
  /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池|血线|气血压线|爆发输出|速攻收割)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;
const FALSE_OPTION_B_HP_RE = /(?:压低敌兽血量|血量压低|压低血量)/;

function assertCleanCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label}: forbidden term`).toBeNull();
  expect(text, `${label}: modern slang`).not.toMatch(SLANG_RE);
  expect(text, `${label}: English stat abbrev`).not.toMatch(ENG_STAT_RE);
  expect(text, `${label}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
  expect(text, `${label}: Western star`).not.toContain('★');
  expect(text, `${label}: leaked undefined`).not.toContain('undefined');
  expect(text, `${label}: leaked NaN`).not.toContain('NaN');
  expect(text, `${label}: leaked function`).not.toContain('function ');
}

// =============================================================================
// Minimal Headless DOM Harness for SettlementOverlay Verification
// =============================================================================

class StubElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public parentNode: StubElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (ev: unknown) => void }> = [];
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

  public appendChild<T extends StubElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public getContext(): null {
    return null;
  }

  public findAll(pred: (el: StubElement) => boolean): StubElement[] {
    const out: StubElement[] = [];
    const walk = (node: StubElement): void => {
      if (pred(node)) out.push(node);
      for (const child of node.children) walk(child);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): StubElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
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

let activeDomRestore: (() => void) | null = null;

function installFakeDom(): { readonly host: StubElement; readonly restore: () => void } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new StubElement('div');
  const doc = {
    activeElement: null as StubElement | null,
    createElement: (tag: string) => new StubElement(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  Object.defineProperty(globalThis, 'Node', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: StubElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  const restore = (): void => {
    for (const key of DOM_KEYS) {
      const desc = saved.get(key);
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    }
  };
  activeDomRestore = restore;
  return { host, restore };
}

class MemoryStorage implements OnboardingFunnelStorageLike {
  private readonly store = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.store.has(key) ? this.store.get(key)! : null;
  }
  public setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
  public removeItem(key: string): void {
    this.store.delete(key);
  }
}

// =============================================================================
// Deterministic Sim Helpers for 14-Step Funnel Simulation
// =============================================================================

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function findWalkableMoveDir(state: RunState): Direction {
  const { width, height, tiles, playerPos, encounters, shrines } = state.dungeon;
  const occupied = new Set<string>([
    ...encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
  ]);
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] !== 'wall' && !occupied.has(`${nx},${ny}`)) {
      return d.dir;
    }
  }
  for (const d of DIRS) {
    const nx = playerPos.x + d.dx;
    const ny = playerPos.y + d.dy;
    if (nx >= 0 && ny >= 0 && nx < width && ny < height && tiles[ny * width + nx] !== 'wall') {
      return d.dir;
    }
  }
  throw new Error('Expected at least one walkable direction from spawn');
}

function stepIntoEncounter(state: RunState, encounter: EncounterNode): RunState {
  const { width, height, tiles, encounters, shrines } = state.dungeon;
  const blocked = new Set<string>([
    ...encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
    ...shrines.filter((s) => !s.claimed).map((s) => `${s.pos.x},${s.pos.y}`),
  ]);
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: { ...state.dungeon, playerPos: { x: px, y: py } },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle?.encounterId === encounter.id) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

function stepOntoShrine(state: RunState): RunState {
  const shrine = state.dungeon.shrines.find((s) => !s.claimed);
  if (!shrine) {
    throw new Error('Expected at least one unclaimed shrine on floor');
  }
  const { width, height, tiles, encounters } = state.dungeon;
  const blocked = new Set(
    encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = shrine.pos.x - d.dx;
    const py = shrine.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || blocked.has(`${px},${py}`)) continue;
    const pre: RunState = {
      ...state,
      dungeon: { ...state.dungeon, playerPos: { x: px, y: py } },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, CONTENT_PACK);
    if (next.relics.length > state.relics.length || next.lastEvents.some((e) => e.type === 'shrine_claimed')) {
      return next;
    }
  }
  throw new Error('Could not step onto shrine');
}

function descendOneFloor(state: RunState): RunState {
  const onStairs: RunState = {
    ...state,
    phase: 'explore',
    battle: null,
    dungeon: {
      ...state.dungeon,
      playerPos: state.dungeon.stairsPos,
      stairsUnlocked: true,
      encounters: state.dungeon.encounters.map((enc) =>
        enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
      ),
    },
  };
  return step(onStairs, { type: 'interact' }, CONTENT_PACK);
}

afterEach(() => {
  vi.restoreAllMocks();
  activeDomRestore?.();
  activeDomRestore = null;
});

// =============================================================================
// Part 1: M3-1 Actionable Defeat Postmortem (liveAdapter + viewModel)
// =============================================================================

describe('M3-1 buildDefeatPostmortemTip & liveAdapter settlement projection', () => {
  const baseInput: DefeatPostmortemInput = {
    outcome: 'defeat',
    floorReached: 3,
    battlesWon: 5,
    pactsAttempted: 2,
    pactsSucceeded: 1,
    relicsCollected: 2,
    deathCauseName: '檐鸣兽',
    wasBossDefeat: false,
    codexBoundCount: 4,
  };

  it('returns null for victories both in pure helper and in liveAdapter projection', () => {
    expect(buildDefeatPostmortemTip({ ...baseInput, outcome: 'victory' })).toBeNull();
    expect(
      buildDefeatPostmortemTip({ ...baseInput, outcome: 'victory', wasBossDefeat: true }),
    ).toBeNull();

    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const victoryVm = projectRunStateToViewModel(
      { ...run, phase: 'victory', floor: 5, stats: { ...run.stats, maxFloorReached: 5 } },
      { content: CONTENT_PACK },
    );
    expect(victoryVm.settlement?.outcome).toBe('victory');
    expect(victoryVm.settlement?.defeatPostmortem).toBeNull();
  });

  it('covers all 6 defeat postmortem priority branches with concise <= 65-char clean copy', () => {
    // Case 1: Boss defeat (takes top priority even if pactsAttempted === 0 & relicsCollected === 0)
    const case1Named = buildDefeatPostmortemTip({
      ...baseInput,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      relicsCollected: 0,
      wasBossDefeat: true,
      deathCauseName: '渊蚀兽',
    });
    expect(case1Named).not.toBeNull();
    expect(case1Named!).toContain('镇守');
    expect(case1Named!).toContain('渊蚀兽');
    expect(case1Named!).toContain('破盾');
    expect(case1Named!).toContain('[1/2/3]');
    expect(case1Named!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case1Named!, 'Case 1 named boss');

    // Case 1 with status + enemy suffix extracts clean enemy name
    const case1DotBoss = buildDefeatPostmortemTip({
      ...baseInput,
      wasBossDefeat: true,
      deathCauseName: '侵蚀余毒 · 瘴蚀兽',
    });
    expect(case1DotBoss!).toContain('「瘴蚀兽」');
    expect(case1DotBoss!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case1DotBoss!, 'Case 1 DoT boss');

    // Case 1 with null / pure status / party_defeated falls back gracefully
    for (const cause of [null, '', '全队力竭', '侵蚀余毒']) {
      const tip = buildDefeatPostmortemTip({
        ...baseInput,
        wasBossDefeat: true,
        deathCauseName: cause,
      });
      expect(tip!).toContain('遇镇守强敌时');
      expect(tip!.length).toBeLessThanOrEqual(65);
      assertCleanCopy(tip!, `Case 1 fallback (${String(cause)})`);
    }

    // Case 2: Never attempted pact
    const case2 = buildDefeatPostmortemTip({
      ...baseInput,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      relicsCollected: 0,
      floorReached: 1,
    });
    expect(case2!).toContain('尚未尝试结契');
    expect(case2!).toContain('[2]');
    expect(case2!).toContain('苔蚀兽');
    expect(case2!).toContain('冷苔润契');
    expect(case2!).toContain('+8%');
    expect(case2!).toContain('[P]');
    expect(case2!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case2!, 'Case 2 zero pacts attempted');

    // Case 3: Attempted pact(s) but 0 succeeded
    const case3 = buildDefeatPostmortemTip({
      ...baseInput,
      pactsAttempted: 2,
      pactsSucceeded: 0,
      relicsCollected: 0,
      floorReached: 2,
    });
    expect(case3!).toContain('结契暂未成功');
    expect(case3!).toContain('2 层');
    expect(case3!).toContain('虚弱');
    expect(case3!).toContain('[P]');
    expect(case3!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case3!, 'Case 3 zero pacts succeeded');

    // Case 4: Collected 0 relics
    const case4 = buildDefeatPostmortemTip({
      ...baseInput,
      pactsAttempted: 1,
      pactsSucceeded: 1,
      relicsCollected: 0,
      floorReached: 2,
    });
    expect(case4!).toContain('未拾取遗物');
    expect(case4!).toContain('祭坛');
    expect(case4!).toContain('神龛');
    expect(case4!).toContain('石阶');
    expect(case4!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case4!, 'Case 4 zero relics');

    // Case 5: Floor 2 escalation
    const case5 = buildDefeatPostmortemTip({
      ...baseInput,
      floorReached: 2,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 1,
    });
    expect(case5!).toContain('第 2 层');
    expect(case5!).toContain('第 1 层');
    expect(case5!).toContain('五行克制');
    expect(case5!).toContain('[1/2/3]');
    expect(case5!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case5!, 'Case 5 floor 2');

    // Case 6: Fallback defeat on Floor 1 or Floor 3+ (with named enemy and without)
    const case6Named = buildDefeatPostmortemTip({
      ...baseInput,
      floorReached: 4,
      deathCauseName: '锈甲兽',
    });
    expect(case6Named!).toContain('面对「锈甲兽」');
    expect(case6Named!).toContain('五行克制');
    expect(case6Named!).toContain('[1/2/3]');
    expect(case6Named!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case6Named!, 'Case 6 named enemy');

    const case6Floor1NoCause = buildDefeatPostmortemTip({
      ...baseInput,
      floorReached: 1,
      deathCauseName: null,
    });
    expect(case6Floor1NoCause!).toContain('遇强敌可借五行克制');
    expect(case6Floor1NoCause!).toContain('[1/2/3]');
    expect(case6Floor1NoCause!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(case6Floor1NoCause!, 'Case 6 fallback no cause');
  });

  it('hardens against malformed / prototype-key inputs and projects live boss vs non-boss defeats accurately', () => {
    const hostileTip = buildDefeatPostmortemTip({
      outcome: 'defeat',
      floorReached: Number.NaN,
      battlesWon: -3,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 1,
      deathCauseName: '__proto__',
      wasBossDefeat: false,
      codexBoundCount: Number.POSITIVE_INFINITY,
    });
    expect(hostileTip).not.toBeNull();
    expect(hostileTip!).not.toContain('__proto__');
    assertCleanCopy(hostileTip!, 'hostile postmortem input');

    // Live Boss battle observed by createLiveViewModelSource -> gameover (sim clears battle: null)
    let run = createRun(17, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    run = descendOneFloor(run);
    run = descendOneFloor(run);
    const bossNode = run.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved);
    expect(bossNode).toBeDefined();
    const inBossBattle = stepIntoEncounter(run, bossNode!);
    expect(inBossBattle.battle?.isBoss).toBe(true);

    let liveState: RunState = inBossBattle;
    const source = createLiveViewModelSource(() => liveState, { content: CONTENT_PACK });
    expect(source.getSnapshot().battle?.isBoss).toBe(true);

    liveState = {
      ...inBossBattle,
      phase: 'gameover',
      battle: null,
      stats: {
        ...inBossBattle.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        deathCause: bossNode!.speciesId,
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const bossDefeatVm = source.getSnapshot();
    expect(bossDefeatVm.settlement?.outcome).toBe('defeat');
    expect(bossDefeatVm.settlement?.defeatPostmortem).toContain('镇守');
    assertCleanCopy(bossDefeatVm.settlement!.defeatPostmortem!, 'live boss defeat postmortem');

    // Non-boss battle on Floor 3/5 observed via createLiveViewModelSource does NOT misclassify as Boss
    const nonBossBattle: RunState = {
      ...inBossBattle,
      battle: {
        ...inBossBattle.battle!,
        isBoss: false,
        bossState: undefined,
      },
    };
    let nonBossState: RunState = nonBossBattle;
    const nonBossSource = createLiveViewModelSource(() => nonBossState, { content: CONTENT_PACK });
    expect(nonBossSource.getSnapshot().battle?.isBoss).toBe(false);

    nonBossState = {
      ...nonBossBattle,
      phase: 'gameover',
      battle: null,
      stats: {
        ...nonBossBattle.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_abyss',
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const nonBossVm = nonBossSource.getSnapshot();
    expect(nonBossVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');
    expect(nonBossVm.settlement?.defeatPostmortem).not.toContain('镇守');
  });
});

// =============================================================================
// Part 1B: SettlementOverlay Postmortem Rendering & Compatibility Contracts
// =============================================================================

describe('M3-1 settlementOverlay renders defeatPostmortem cleanly while preserving all contracts', () => {
  it('shows .nc-settlement-postmortem on defeat, updates on signature change, hides on victory/null, and preserves existing selectors without JSON.stringify', () => {
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const stringifySpy = vi.spyOn(JSON, 'stringify');
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });

    const baseDefeat: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 24,
      battlesWon: 2,
      pactsAttempted: 0,
      pactsSucceeded: 0,
      newlyBoundSpecies: [],
      newlyBoundBeasts: [],
      relicsCollected: 0,
      deathCauseName: '锈蚀兽',
      nextTargetHint: '第 1 层尚缺苔蚀兽',
      defeatPostmortem:
        '复盘：本局尚未尝试结契。下局遇敌可先按 [2] 切「苔蚀兽」施放「冷苔润契」叠虚弱（每层 +8%），再按 [P] 结契壮大兽谱。',
    };

    // 1. Defeat renders both nextHook (first .nc-settlement-next-hook) and .nc-settlement-postmortem
    overlay.update(baseDefeat, codex, false, { reducedMotion: true });
    const nextHook = dom.host.findByClass('nc-settlement-next-hook')!;
    const postmortem = dom.host.findByClass('nc-settlement-postmortem')!;
    const boundEmpty = dom.host.findByClass('nc-settlement-bound-empty')!;
    const growthBox = dom.host.findByClass('nc-settlement-growth-box')!;

    expect(nextHook).not.toBeNull();
    expect(nextHook.textContent).toContain('◎ 下一夜追寻建议：第 1 层尚缺苔蚀兽');
    expect(postmortem).not.toBeNull();
    expect(postmortem.classList.contains('nc-settlement-next-hook')).toBe(true);
    expect(postmortem.hidden).toBe(false);
    expect(postmortem.textContent).toBe(baseDefeat.defeatPostmortem);
    expect(boundEmpty.textContent).toContain('苔蚀兽');
    expect(boundEmpty.textContent).toContain('虚弱');
    expect(growthBox.hidden).toBe(false);

    // 2. Signature change on ONLY defeatPostmortem refreshes text cleanly
    const updatedTip =
      '复盘：结契暂未成功。直接强契易激怒敌兽，建议先叠 2 层以上「虚弱」把成功率抬高后再按 [P]。';
    overlay.update({ ...baseDefeat, defeatPostmortem: updatedTip }, codex, false, {
      reducedMotion: true,
    });
    expect(postmortem.hidden).toBe(false);
    expect(postmortem.textContent).toBe(updatedTip);

    // 3. Clearing defeatPostmortem to null hides the element
    overlay.update({ ...baseDefeat, defeatPostmortem: null }, codex, false, {
      reducedMotion: true,
    });
    expect(postmortem.hidden).toBe(true);
    expect(postmortem.textContent).toBe('');

    // 4. Victory hides .nc-settlement-postmortem even if caller accidentally passed a string
    overlay.update(
      { ...baseDefeat, outcome: 'victory', defeatPostmortem: updatedTip },
      codex,
      false,
      { reducedMotion: true },
    );
    expect(postmortem.hidden).toBe(true);
    expect(postmortem.textContent).toBe('');

    // 5. Closing via update(null) keeps it hidden & empty
    overlay.update(baseDefeat, codex, false, { reducedMotion: true });
    expect(postmortem.hidden).toBe(false);
    overlay.update(null, codex, false);
    expect(postmortem.hidden).toBe(true);
    expect(postmortem.textContent).toBe('');

    expect(stringifySpy).not.toHaveBeenCalled();
    overlay.destroy();
  });
});

// =============================================================================
// Part 2: M5-1 Pure Local 14-Step Onboarding Funnel Telemetry
// =============================================================================

describe('M5-1 onboardingFunnel 14-step full Run 1 -> BaseCamp -> Run 2 simulation', () => {
  it('tracks all 14 milestones monotonically across Run 1 -> BaseCamp -> Run 2 with bit-exact stateHash preservation', () => {
    let funnel = createEmptyOnboardingFunnel();
    const initialReport = summarizeOnboardingFunnel(funnel);
    expect(initialReport.completedCount).toBe(0);
    expect(initialReport.totalSteps).toBe(14);
    expect(initialReport.completionPct).toBe(0);
    expect(initialReport.firstMissingStep).toBe('run1_started');

    const assertHashUnchanged = (state: RunState, fn: () => OnboardingFunnelState): OnboardingFunnelState => {
      const before = stateHash(state);
      const result = fn();
      const after = stateHash(state);
      expect(after).toBe(before);
      return result;
    };

    let nowMs = 1_700_000_000_000;
    const advance = (deltaMs: number): number => {
      nowMs += deltaMs;
      return nowMs;
    };

    // 1. run1_started
    let run1 = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    funnel = assertHashUnchanged(run1, () => observeRunStartForFunnel(funnel, run1, 0, nowMs));
    expect(funnel.startedAtMs).toBe(nowMs);
    expect(funnel.runsObserved).toBe(1);
    expect(funnel.milestones.run1_started?.elapsedFromStartMs).toBe(0);
    expect(funnel.milestones.run1_started?.runNumber).toBe(1);

    // 2. first_move
    const prevMove = run1;
    run1 = step(run1, { type: 'move', dir: findWalkableMoveDir(run1) }, CONTENT_PACK);
    funnel = assertHashUnchanged(run1, () =>
      observeRunStepForFunnel(funnel, prevMove, run1, advance(1_500)),
    );
    expect(funnel.milestones.first_move?.elapsedFromStartMs).toBe(1_500);
    expect(funnel.milestones.first_move?.stepsTaken).toBeGreaterThan(0);

    // 3. first_battle_entered (must NOT falsely trigger first_skill_cast)
    const firstEnc = run1.dungeon.encounters.find((e) => !e.resolved)!;
    const preBattle = run1;
    run1 = stepIntoEncounter(run1, firstEnc);
    funnel = assertHashUnchanged(run1, () =>
      observeRunStepForFunnel(funnel, preBattle, run1, advance(4_000)),
    );
    expect(funnel.milestones.first_battle_entered?.elapsedFromStartMs).toBe(5_500);
    expect(funnel.milestones.first_skill_cast).toBeUndefined();
    expect(funnel.milestones.first_party_switch).toBeUndefined();

    // 4. first_party_switch ([2] 苔蚀兽) — pure switch must NOT falsely trigger first_skill_cast
    const preSwitch = run1;
    run1 = step(run1, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    funnel = assertHashUnchanged(run1, () =>
      observeRunStepForFunnel(funnel, preSwitch, run1, advance(2_000)),
    );
    expect(funnel.milestones.first_party_switch?.elapsedFromStartMs).toBe(7_500);
    expect(funnel.milestones.first_skill_cast).toBeUndefined();

    // 5 & 6. first_skill_cast + first_weakness_applied (cast 苔蚀兽's 冷苔润契)
    const preSkill = run1;
    const mossSkills = run1.party.members[run1.party.activeIndex]!.skillIds;
    const weakSkillId = CONTENT_PACK.skills.find((s) => s.name === '冷苔润契')?.id ?? '';
    const weakSkillIdx = mossSkills.indexOf(weakSkillId);
    expect(weakSkillIdx).toBeGreaterThanOrEqual(0);
    run1 = step(run1, { type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 }, CONTENT_PACK);
    funnel = assertHashUnchanged(run1, () =>
      observeRunStepForFunnel(funnel, preSkill, run1, advance(3_000)),
    );
    expect(funnel.milestones.first_skill_cast?.elapsedFromStartMs).toBe(10_500);
    expect(funnel.milestones.first_weakness_applied?.elapsedFromStartMs).toBe(10_500);

    // 7 & 8. first_pact_attempted + first_pact_succeeded via genuine real-sim weakness stacking + attempt_pact
    // (Zero synthetic pactFactors mutation, zero conditional event fabrication!)
    for (let stackTurn = 0; stackTurn < 2; stackTurn += 1) {
      if (run1.phase !== 'battle' || run1.battle === null) break;
      const targetEnemy = run1.battle.enemies[0];
      if (!targetEnemy || targetEnemy.weakness >= 2) break;
      const prevStack = run1;
      run1 = step(run1, { type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 }, CONTENT_PACK);
      funnel = assertHashUnchanged(run1, () =>
        observeRunStepForFunnel(funnel, prevStack, run1, advance(1_000)),
      );
    }

    let pactAttemptTimeMs: number | null = null;
    let pactSuccessTimeMs: number | null = null;
    for (let attempt = 0; attempt < 5; attempt += 1) {
      if (run1.phase !== 'battle' || run1.battle === null || run1.stats.pactsSucceeded >= 1) {
        break;
      }
      const prevPact = run1;
      const stepTime = advance(2_500);
      run1 = step(run1, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
      if (pactAttemptTimeMs === null) {
        pactAttemptTimeMs = stepTime;
      }
      funnel = assertHashUnchanged(run1, () =>
        observeRunStepForFunnel(funnel, prevPact, run1, stepTime),
      );
      if (run1.stats.pactsSucceeded >= 1 && pactSuccessTimeMs === null) {
        pactSuccessTimeMs = stepTime;
        break;
      }
      if (run1.phase === 'battle' && run1.battle !== null) {
        const prevBoost = run1;
        run1 = step(run1, { type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 }, CONTENT_PACK);
        funnel = assertHashUnchanged(run1, () =>
          observeRunStepForFunnel(funnel, prevBoost, run1, advance(1_000)),
        );
      }
    }
    const afterPact = run1;
    expect(afterPact.stats.pactsAttempted).toBeGreaterThanOrEqual(1);
    expect(afterPact.stats.pactsSucceeded).toBeGreaterThanOrEqual(1);
    expect(pactAttemptTimeMs).not.toBeNull();
    expect(pactSuccessTimeMs).not.toBeNull();
    expect(funnel.milestones.first_pact_attempted?.elapsedFromStartMs).toBe(
      pactAttemptTimeMs! - funnel.startedAtMs!,
    );
    expect(funnel.milestones.first_pact_succeeded?.elapsedFromStartMs).toBe(
      pactSuccessTimeMs! - funnel.startedAtMs!,
    );

    // 9. first_relic_claimed (claim Floor 1 shrine)
    const exploreAfterBattle: RunState = {
      ...afterPact,
      phase: 'explore',
      battle: null,
    };
    const claimedRelic = stepOntoShrine(exploreAfterBattle);
    expect(claimedRelic.relics.length).toBeGreaterThan(exploreAfterBattle.relics.length);
    const relicTime = advance(5_000);
    funnel = assertHashUnchanged(claimedRelic, () =>
      observeRunStepForFunnel(funnel, exploreAfterBattle, claimedRelic, relicTime),
    );
    expect(funnel.milestones.first_relic_claimed?.elapsedFromStartMs).toBe(
      relicTime - funnel.startedAtMs!,
    );

    // 10. first_floor_descended (Floor 1 -> Floor 2)
    const floor2 = descendOneFloor(claimedRelic);
    expect(floor2.floor).toBe(2);
    const floor2Time = advance(6_000);
    funnel = assertHashUnchanged(floor2, () =>
      observeRunStepForFunnel(funnel, claimedRelic, floor2, floor2Time),
    );
    expect(funnel.milestones.first_floor_descended?.elapsedFromStartMs).toBe(
      floor2Time - funnel.startedAtMs!,
    );
    expect(funnel.milestones.first_floor_descended?.floor).toBe(2);

    // 11. first_boss_encountered (Floor 2 -> Floor 3 Boss)
    const floor3 = descendOneFloor(floor2);
    const bossNode = floor3.dungeon.encounters.find((e) => e.tier === 'boss' && !e.resolved)!;
    const bossBattle = stepIntoEncounter(floor3, bossNode);
    expect(bossBattle.battle?.isBoss).toBe(true);
    const bossTime = advance(10_000);
    funnel = assertHashUnchanged(bossBattle, () =>
      observeRunStepForFunnel(funnel, floor3, bossBattle, bossTime),
    );
    expect(funnel.milestones.first_boss_encountered?.elapsedFromStartMs).toBe(
      bossTime - funnel.startedAtMs!,
    );
    expect(funnel.milestones.first_boss_encountered?.floor).toBe(3);

    // 12. first_run_ended (defeat on Floor 3 Boss)
    const run1Defeat: RunState = {
      ...bossBattle,
      phase: 'gameover',
      battle: null,
      stats: {
        ...bossBattle.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        deathCause: bossNode.speciesId,
      },
      lastEvents: [{ type: 'phase_changed', from: 'battle', to: 'gameover' }],
    };
    const defeatTime = advance(4_000);
    funnel = assertHashUnchanged(run1Defeat, () =>
      observeRunStepForFunnel(funnel, bossBattle, run1Defeat, defeatTime, '渊蚀兽'),
    );
    expect(funnel.milestones.first_run_ended?.elapsedFromStartMs).toBe(
      defeatTime - funnel.startedAtMs!,
    );
    expect(funnel.firstRunOutcome).toBe('defeat');
    expect(funnel.firstRunFloorReached).toBe(3);
    expect(funnel.firstRunDeathCause).toBe('渊蚀兽');

    // 13. first_basecamp_visited
    const baseCampTime = advance(3_000);
    funnel = observeBaseCampVisitForFunnel(funnel, 1, baseCampTime);
    expect(funnel.milestones.first_basecamp_visited?.elapsedFromStartMs).toBe(
      baseCampTime - funnel.startedAtMs!,
    );

    // 14. second_night_started (Run 2 with a starting relic — must keep first_relic_claimed intact!)
    const run2 = createRun(20261207, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      startingRelicIds: ['relic_moon_lantern'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const run2Time = advance(5_000);
    funnel = assertHashUnchanged(run2, () =>
      observeRunStartForFunnel(funnel, run2, 1, run2Time),
    );
    expect(funnel.runsObserved).toBe(2);
    expect(funnel.milestones.second_night_started?.elapsedFromStartMs).toBe(
      run2Time - funnel.startedAtMs!,
    );
    expect(funnel.milestones.second_night_started?.runNumber).toBe(2);

    // Verify ALL 14 steps completed
    const fullReport = summarizeOnboardingFunnel(funnel);
    expect(fullReport.completedCount).toBe(14);
    expect(fullReport.totalSteps).toBe(14);
    expect(fullReport.completionPct).toBe(100);
    expect(fullReport.reachedSteps).toEqual(ONBOARDING_FUNNEL_STEPS);
    expect(fullReport.missingSteps).toEqual([]);
    expect(fullReport.firstMissingStep).toBeNull();
    expect(fullReport.medianOrElapsedSummary.totalElapsedMs).toBe(run2Time - funnel.startedAtMs!);
    expect(fullReport.medianOrElapsedSummary.medianStepElapsedMs).not.toBeNull();
    expect(fullReport.medianOrElapsedSummary.medianStepGapMs).not.toBeNull();
    expect(fullReport.medianOrElapsedSummary.slowestTransition?.deltaMs).toBe(10_000);

    // Monotonicity check: Run 2 victory & repeated events NEVER overwrite Run 1 timestamps or firstRunOutcome
    const run2Victory: RunState = {
      ...run2,
      phase: 'victory',
      floor: 5,
      stats: { ...run2.stats, maxFloorReached: 5 },
    };
    const afterRun2Victory = observeRunStepForFunnel(funnel, run2, run2Victory, advance(20_000));
    expect(afterRun2Victory.firstRunOutcome).toBe('defeat');
    expect(afterRun2Victory.firstRunFloorReached).toBe(3);
    expect(afterRun2Victory.firstRunDeathCause).toBe('渊蚀兽');
    expect(afterRun2Victory.milestones.first_run_ended?.elapsedFromStartMs).toBe(
      defeatTime - funnel.startedAtMs!,
    );
    expect(afterRun2Victory.milestones.run1_started?.elapsedFromStartMs).toBe(0);

    // Monotonicity on recordFunnelMilestone + negative/NaN timestamp clamping
    const clamped = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
      nowMs: Number.NaN,
      runNumber: -5,
      floor: Number.POSITIVE_INFINITY,
      stepsTaken: -10,
      detail: '  hello\u0000world  ',
    });
    expect(clamped.startedAtMs).toBe(0);
    expect(clamped.milestones.run1_started).toEqual({
      reachedAtMs: 0,
      elapsedFromStartMs: 0,
      runNumber: 0,
      floor: 0,
      stepsTaken: 0,
      detail: 'helloworld',
    });
    // Starting relics alone on fresh funnel do NOT falsely claim first_relic_claimed
    const run2StartFresh = observeRunStepForFunnel(
      createEmptyOnboardingFunnel(),
      null,
      run2,
      5_000,
    );
    expect(run2StartFresh.milestones.first_relic_claimed).toBeUndefined();

    // Markdown report formatting & cleanliness
    const md = formatOnboardingFunnelMarkdown(funnel);
    expect(md).toContain('# Nightcodex 新手 14 步漏斗报告');
    expect(md).toContain('14/14（100%）');
    expect(md).toContain('无（14 步全部达成）');
    expect(md).toContain('止步第 3 层 · 渊蚀兽');
    for (const stepId of ONBOARDING_FUNNEL_STEPS) {
      expect(md).toContain(`\`${stepId}\``);
      expect(md).toContain(ONBOARDING_FUNNEL_STEP_LABELS[stepId]);
    }
    assertCleanCopy(md, 'onboarding funnel markdown report');
  });

  it('persists safely and recovers gracefully from corrupted JSON, prototype pollution, bad schema, and throwing storage', () => {
    const storage = new MemoryStorage();

    // 1. Clean round-trip save -> load -> clear
    let funnel = createEmptyOnboardingFunnel();
    funnel = recordFunnelMilestone(funnel, 'run1_started', {
      nowMs: 10_000,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
      detail: 'seed:42',
    });
    funnel = recordFunnelMilestone(funnel, 'first_move', {
      nowMs: 12_500,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    expect(saveOnboardingFunnel(funnel, storage)).toBe(true);
    const loaded = loadOnboardingFunnel(storage);
    expect(loaded).toEqual(funnel);

    // Partial drop-off summary
    const partialReport = summarizeOnboardingFunnel(loaded);
    expect(partialReport.completedCount).toBe(2);
    expect(partialReport.completionPct).toBe(Math.round((2 / 14) * 100));
    expect(partialReport.firstMissingStep).toBe('first_battle_entered');
    const partialMd = formatOnboardingFunnelMarkdown(loaded);
    expect(partialMd).toContain('first_battle_entered（首次遭遇战斗）');
    assertCleanCopy(partialMd, 'partial funnel markdown');

    expect(clearOnboardingFunnel(storage)).toBe(true);
    expect(storage.getItem(ONBOARDING_FUNNEL_STORAGE_KEY)).toBeNull();
    expect(loadOnboardingFunnel(storage)).toEqual(createEmptyOnboardingFunnel());

    // 2. Hostile / corrupted payloads MUST all recover cleanly to empty state
    const hostilePayloads: readonly string[] = [
      '{not valid json',
      'null',
      '[]',
      '"string"',
      '42',
      JSON.stringify({ schemaVersion: 999, startedAtMs: null, runsObserved: 0, firstRunOutcome: null, firstRunFloorReached: null, firstRunDeathCause: null, milestones: {} }),
      // Prototype pollution at top level
      '{"schemaVersion":1,"startedAtMs":100,"runsObserved":1,"firstRunOutcome":null,"firstRunFloorReached":null,"firstRunDeathCause":null,"__proto__":{"polluted":true},"milestones":{}}',
      // Prototype pollution inside milestones
      '{"schemaVersion":1,"startedAtMs":100,"runsObserved":1,"firstRunOutcome":null,"firstRunFloorReached":null,"firstRunDeathCause":null,"milestones":{"__proto__":{"reachedAtMs":100,"elapsedFromStartMs":0,"runNumber":1,"floor":1,"stepsTaken":0}}}',
      '{"schemaVersion":1,"startedAtMs":100,"runsObserved":1,"firstRunOutcome":null,"firstRunFloorReached":null,"firstRunDeathCause":null,"milestones":{"constructor":{"reachedAtMs":100,"elapsedFromStartMs":0,"runNumber":1,"floor":1,"stepsTaken":0}}}',
      // Unknown step ID
      JSON.stringify({
        schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
        startedAtMs: 100,
        runsObserved: 1,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones: {
          bogus_step: { reachedAtMs: 100, elapsedFromStartMs: 0, runNumber: 1, floor: 1, stepsTaken: 0 },
        },
      }),
      // Negative / float / inconsistent startedAtMs === null with milestones
      JSON.stringify({
        schemaVersion: 1,
        startedAtMs: null,
        runsObserved: 1,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones: {
          run1_started: { reachedAtMs: 100, elapsedFromStartMs: 0, runNumber: 1, floor: 1, stepsTaken: 0 },
        },
      }),
      JSON.stringify({
        schemaVersion: 1,
        startedAtMs: 100,
        runsObserved: -1,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones: {},
      }),
      JSON.stringify({
        schemaVersion: 1,
        startedAtMs: 100.5,
        runsObserved: 1,
        firstRunOutcome: null,
        firstRunFloorReached: null,
        firstRunDeathCause: null,
        milestones: {},
      }),
    ];

    for (const raw of hostilePayloads) {
      storage.setItem(ONBOARDING_FUNNEL_STORAGE_KEY, raw);
      expect(loadOnboardingFunnel(storage)).toEqual(createEmptyOnboardingFunnel());
      expect(({} as { polluted?: unknown }).polluted).toBeUndefined();
    }

    // 3. Invalid in-memory object refused by saveOnboardingFunnel
    const forgedState = {
      ...funnel,
      milestones: {
        ...funnel.milestones,
        ['invalid_step' as OnboardingFunnelStepId]: {
          reachedAtMs: 100,
          elapsedFromStartMs: 0,
          runNumber: 1,
          floor: 1,
          stepsTaken: 0,
        },
      },
    } as OnboardingFunnelState;
    expect(saveOnboardingFunnel(forgedState, storage)).toBe(false);

    // 4. Null / throwing localStorage degrades gracefully without throwing
    expect(loadOnboardingFunnel(null)).toEqual(createEmptyOnboardingFunnel());
    expect(saveOnboardingFunnel(funnel, null)).toBe(false);
    expect(clearOnboardingFunnel(null)).toBe(false);

    const throwingStorage: OnboardingFunnelStorageLike = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
      removeItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(loadOnboardingFunnel(throwingStorage)).toEqual(createEmptyOnboardingFunnel());
    expect(saveOnboardingFunnel(funnel, throwingStorage)).toBe(false);
    expect(clearOnboardingFunnel(throwingStorage)).toBe(false);
  });
});

// =============================================================================
// Part 2B: Track C R1 Red-Team Regression & Boundary Hardening (All 14 Findings)
// =============================================================================

describe('Track C R1 Red-Team regression suite (Findings #1-#14 & ONB-AUD-10/12)', () => {
  it('[Finding #1][P0] trims AFTER slicing in sanitizeOptionalText so whitespace at index maxLen-1 never bricks save/summarize', () => {
    const storage = new MemoryStorage();
    const detailAtBoundary = `${'a'.repeat(63)} b`;
    let funnel = createEmptyOnboardingFunnel();
    funnel = recordFunnelMilestone(funnel, 'run1_started', {
      nowMs: 1_000,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
      detail: detailAtBoundary,
    });
    expect(funnel.milestones.run1_started?.detail).toBe('a'.repeat(63));
    expect(saveOnboardingFunnel(funnel, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage)).toEqual(funnel);
    const report = summarizeOnboardingFunnel(funnel);
    expect(report.completedCount).toBe(1);

    // Also verify MAX_DEATH_CAUSE_LEN (128) boundary whitespace + unsafe key after truncation
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const defeatAtBoundary: RunState = {
      ...run,
      phase: 'gameover',
      battle: null,
      stats: { ...run.stats, deathFloor: 1, deathCause: `${'c'.repeat(127)} d` },
    };
    const afterDefeat = observeRunStepForFunnel(
      funnel,
      run,
      defeatAtBoundary,
      2_000,
      `${'c'.repeat(127)} d`,
    );
    expect(afterDefeat.firstRunDeathCause).toBe('c'.repeat(127));
    expect(saveOnboardingFunnel(afterDefeat, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage)).toEqual(afterDefeat);
    expect(summarizeOnboardingFunnel(afterDefeat).completedCount).toBe(2);

    // Unsafe key revealed after truncation must be dropped
    const unsafeTruncated = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'first_move', {
      nowMs: 3_000,
      detail: `${'__proto__'.padEnd(64, ' ')}tail`,
    });
    expect(unsafeTruncated.milestones.first_move?.detail).toBeUndefined();
    expect(saveOnboardingFunnel(unsafeTruncated, storage)).toBe(true);
  });

  it('[Finding #2][P1] does not falsely trigger first_relic_claimed on shrineChoiceMode open+skip or 0-relic shrine, and claims on pick', () => {
    const choiceRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      shrineChoiceMode: true,
      content: CONTENT_PACK,
    });
    const openedShrine = stepOntoShrine(choiceRun);
    expect(openedShrine.pendingShrineOffer).not.toBeNull();
    expect(openedShrine.pendingShrineOffer).toBeDefined();
    expect(openedShrine.relics.length).toBe(choiceRun.relics.length);
    expect(openedShrine.lastEvents.some((e) => e.type === 'shrine_claimed')).toBe(true);

    let funnel = createEmptyOnboardingFunnel();
    funnel = observeRunStartForFunnel(funnel, choiceRun, 0, 1_000);
    // 1. Opening shrine modal must NOT trigger first_relic_claimed
    funnel = observeRunStepForFunnel(funnel, choiceRun, openedShrine, 2_000);
    expect(funnel.milestones.first_relic_claimed).toBeUndefined();

    // 2. Skipping shrine modal (optionIndex: -1) must NOT trigger first_relic_claimed
    const skippedShrine = step(openedShrine, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    expect(skippedShrine.relics.length).toBe(0);
    const funnelAfterSkip = observeRunStepForFunnel(funnel, openedShrine, skippedShrine, 3_000);
    expect(funnelAfterSkip.milestones.first_relic_claimed).toBeUndefined();

    // 3. Picking option 0 from openedShrine DOES trigger first_relic_claimed
    const pickedShrine = step(openedShrine, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    expect(pickedShrine.relics.length).toBe(1);
    const funnelAfterPick = observeRunStepForFunnel(funnel, openedShrine, pickedShrine, 3_500);
    expect(funnelAfterPick.milestones.first_relic_claimed).toBeDefined();

    // 4. Legacy shrine AND shrineChoiceMode shrine with 0 available relics (all relics already owned) must NOT trigger first_relic_claimed
    const allRelicInstances = CONTENT_PACK.relics.map((r) => ({
      id: r.id,
      active: true,
      charges: 0,
      maxCharges: null,
      triggeredCount: 0,
    }));
    const baseLegacyRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      shrineChoiceMode: false,
      content: CONTENT_PACK,
    });
    const fullRelicRun: RunState = {
      ...baseLegacyRun,
      relics: allRelicInstances,
    };
    const emptyShrineAfter = stepOntoShrine(fullRelicRun);
    expect(emptyShrineAfter.relics.length).toBe(fullRelicRun.relics.length);
    expect(emptyShrineAfter.lastEvents.some((e) => e.type === 'shrine_claimed')).toBe(true);
    const fullRelicFunnel = observeRunStepForFunnel(
      observeRunStartForFunnel(createEmptyOnboardingFunnel(), fullRelicRun, 0, 1_000),
      fullRelicRun,
      emptyShrineAfter,
      2_000,
    );
    expect(fullRelicFunnel.milestones.first_relic_claimed).toBeUndefined();

    // 5. Explicit non-skip relic-grant events (battle_reward_claimed, vault_resolved, boss_defeated) DO trigger, empty relicId does NOT
    const emptyVaultEventRun: RunState = {
      ...baseLegacyRun,
      lastEvents: [
        { type: 'vault_resolved', vaultId: 'v1', choice: 'leave', relicId: '' },
      ],
    };
    expect(
      observeRunStepForFunnel(
        createEmptyOnboardingFunnel(),
        baseLegacyRun,
        emptyVaultEventRun,
        2_000,
      ).milestones.first_relic_claimed,
    ).toBeUndefined();

    const grantedRewardEventRun: RunState = {
      ...baseLegacyRun,
      lastEvents: [
        {
          type: 'battle_reward_claimed',
          encounterId: 'e1',
          source: 'elite',
          relicId: CONTENT_PACK.relics[0]!.id,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(
        createEmptyOnboardingFunnel(),
        baseLegacyRun,
        grantedRewardEventRun,
        2_500,
      ).milestones.first_relic_claimed,
    ).toBeDefined();
  });

  it('[Finding #3][P1] does not falsely trigger first_skill_cast on echo_eave on_turn_end passive during Turn-1 [P]/switch or on_enter passives', () => {
    // 1. Default starter echo_eave Turn-1 [P] attempt_pact -> echo_wind fires attack_resolved at turn end
    const run = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
    const inBattle = stepIntoEncounter(run, enc);
    const echoUid = inBattle.party.members[0]!.uid;
    expect(inBattle.party.members[inBattle.party.activeIndex]!.speciesId).toBe('echo_eave');

    const afterTurn1Pact = step(inBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(
      afterTurn1Pact.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === echoUid),
    ).toBe(true);

    let pactFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    pactFunnel = observeRunStepForFunnel(pactFunnel, run, inBattle, 2_000);
    pactFunnel = observeRunStepForFunnel(pactFunnel, inBattle, afterTurn1Pact, 3_000);
    expect(pactFunnel.milestones.first_pact_attempted).toBeDefined();
    expect(pactFunnel.milestones.first_skill_cast).toBeUndefined();

    // 2. Switch TO echo_eave on Turn 1 -> echo_wind fires attack_resolved at turn end
    const mossLeadRun = createRun(20261206, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'echo_eave' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const mossBattle = stepIntoEncounter(
      mossLeadRun,
      mossLeadRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const echoBenchUid = mossBattle.party.members[1]!.uid;
    const afterSwitchToEcho = step(mossBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterSwitchToEcho.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === echoBenchUid,
      ),
    ).toBe(true);

    let switchFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), mossLeadRun, 0, 1_000);
    switchFunnel = observeRunStepForFunnel(switchFunnel, mossLeadRun, mossBattle, 2_000);
    switchFunnel = observeRunStepForFunnel(switchFunnel, mossBattle, afterSwitchToEcho, 3_000);
    expect(switchFunnel.milestones.first_party_switch).toBeDefined();
    expect(switchFunnel.milestones.first_skill_cast).toBeUndefined();

    // 3. Battle entry with on_enter attacking passive (ember_billow) -> fires attack_resolved on enter
    const billowRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_billow' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const billowBattle = stepIntoEncounter(
      billowRun,
      billowRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const billowUid = billowBattle.party.members[0]!.uid;
    expect(
      billowBattle.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === billowUid),
    ).toBe(true);

    let enterFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), billowRun, 0, 1_000);
    enterFunnel = observeRunStepForFunnel(enterFunnel, billowRun, billowBattle, 2_000);
    expect(enterFunnel.milestones.first_battle_entered).toBeDefined();
    expect(enterFunnel.milestones.first_skill_cast).toBeUndefined();
  });

  it('[Finding #4][P1] distinguishes KO / battle-entry / flee auto-promotion from manual switch and does not suppress zero-damage first_skill_cast', () => {
    // 1. KO auto-promotion after casting zero-damage 冷苔润契:
    //    MUST NOT trigger first_party_switch AND MUST still trigger first_skill_cast!
    const run = createRun(20261206, {
      starterParty: [
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
        { speciesId: 'echo_eave' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const moss = inBattle.party.members[0]!;
    const weakSkillId = CONTENT_PACK.skills.find((s) => s.name === '冷苔润契')?.id ?? '';
    const weakSkillIdx = moss.skillIds.indexOf(weakSkillId);
    expect(weakSkillIdx).toBeGreaterThanOrEqual(0);

    // Ensure moss acts first (spd: 99) and is guaranteed KO'd by the enemy's retaliation (hp: 1, shield: 0, def: 0)
    const fragileBattle: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        members: inBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1, shield: 0, def: 0, spd: 99 } : m,
        ),
      },
      battle: {
        ...inBattle.battle!,
        enemies: inBattle.battle!.enemies.map((e) => ({ ...e, atk: Math.max(e.atk, 80) })),
      },
    };
    const afterKoTurn = step(
      fragileBattle,
      { type: 'use_skill', skillIndex: weakSkillIdx, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterKoTurn.lastEvents.some((e) => e.type === 'unit_fainted' && e.side === 'player' && e.uid === moss.uid),
    ).toBe(true);
    expect(afterKoTurn.lastEvents.some((e) => e.type === 'active_switched')).toBe(true);
    expect(afterKoTurn.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === moss.uid)).toBe(
      false,
    );
    expect(afterKoTurn.party.activeIndex).toBe(1);

    let koFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    koFunnel = observeRunStepForFunnel(koFunnel, run, fragileBattle, 2_000);
    koFunnel = observeRunStepForFunnel(koFunnel, fragileBattle, afterKoTurn, 3_000);
    expect(koFunnel.milestones.first_party_switch).toBeUndefined();
    expect(koFunnel.milestones.first_skill_cast).toBeDefined();
    expect(koFunnel.milestones.first_weakness_applied).toBeDefined();

    // 2. Battle-entry auto-promotion when active slot 0 is already KO'd -> must NOT trigger first_party_switch
    const faintedLeadRun: RunState = {
      ...run,
      party: {
        ...run.party,
        activeIndex: 0,
        members: run.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const enteredPromoted = stepIntoEncounter(
      faintedLeadRun,
      faintedLeadRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    expect(enteredPromoted.lastEvents.some((e) => e.type === 'active_switched')).toBe(true);
    const enterPromFunnel = observeRunStepForFunnel(
      observeRunStartForFunnel(createEmptyOnboardingFunnel(), faintedLeadRun, 0, 1_000),
      faintedLeadRun,
      enteredPromoted,
      2_000,
    );
    expect(enterPromFunnel.milestones.first_party_switch).toBeUndefined();
    expect(enterPromFunnel.milestones.first_skill_cast).toBeUndefined();

    // 3. Flee auto-promotion when active slot 0 is KO'd -> must NOT trigger first_party_switch or first_skill_cast
    const fleeFromFaintedLead: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        activeIndex: 0,
        members: inBattle.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
    };
    const afterFlee = step(fleeFromFaintedLead, { type: 'flee' }, CONTENT_PACK);
    expect(afterFlee.lastEvents.some((e) => e.type === 'fled')).toBe(true);
    expect(afterFlee.lastEvents.some((e) => e.type === 'active_switched')).toBe(true);
    const fleeFunnel = observeRunStepForFunnel(
      observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000),
      fleeFromFaintedLead,
      afterFlee,
      2_000,
    );
    expect(fleeFunnel.milestones.first_party_switch).toBeUndefined();
    expect(fleeFunnel.milestones.first_skill_cast).toBeUndefined();
  });

  it('[Finding #6][P1] guards null/undefined inputs across all 4 funnel exports and state.battle === undefined in liveAdapter', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const empty = createEmptyOnboardingFunnel();

    expect(() => recordFunnelMilestone(null as unknown as OnboardingFunnelState, 'run1_started', { nowMs: 100 })).not.toThrow();
    expect(() => recordFunnelMilestone(undefined as unknown as OnboardingFunnelState, 'run1_started', undefined as unknown as { nowMs: number })).not.toThrow();
    expect(() => recordFunnelMilestone(empty, 'run1_started', null as unknown as { nowMs: number })).not.toThrow();
    expect(() =>
      recordFunnelMilestone(
        { ...empty, milestones: null as unknown as OnboardingFunnelState['milestones'] },
        'run1_started',
        { nowMs: 100 },
      ),
    ).not.toThrow();

    expect(() => observeRunStartForFunnel(null as unknown as OnboardingFunnelState, run, 0, 100)).not.toThrow();
    expect(() => observeRunStartForFunnel(empty, null as unknown as RunState, 0, 100)).not.toThrow();
    expect(() =>
      observeRunStartForFunnel(
        undefined as unknown as OnboardingFunnelState,
        undefined as unknown as RunState,
        0,
        100,
      ),
    ).not.toThrow();

    expect(() =>
      observeRunStepForFunnel(null as unknown as OnboardingFunnelState, undefined as unknown as RunState | null, run, 100),
    ).not.toThrow();
    expect(() =>
      observeRunStepForFunnel(empty, undefined as unknown as RunState | null, run, 100),
    ).not.toThrow();
    expect(() =>
      observeRunStepForFunnel(empty, run, null as unknown as RunState, 100),
    ).not.toThrow();
    expect(() =>
      observeRunStepForFunnel(
        empty,
        {
          ...run,
          phase: 'battle',
          party: null as unknown as RunState['party'],
          battle: undefined as unknown as RunState['battle'],
        },
        {
          ...run,
          phase: 'battle',
          party: null as unknown as RunState['party'],
          battle: undefined as unknown as RunState['battle'],
        },
        100,
      ),
    ).not.toThrow();

    expect(() => observeBaseCampVisitForFunnel(null as unknown as OnboardingFunnelState, 1, 100)).not.toThrow();
    expect(() => observeBaseCampVisitForFunnel(undefined as unknown as OnboardingFunnelState, 1, 100)).not.toThrow();

    // liveAdapter createLiveViewModelSource with state.phase === 'battle' && state.battle === undefined
    const malformedBattleState = {
      ...run,
      phase: 'battle' as const,
      battle: undefined as unknown as RunState['battle'],
    };
    const liveSource = createLiveViewModelSource(() => malformedBattleState, { content: CONTENT_PACK });
    expect(() => liveSource.getSnapshot()).not.toThrow();
    expect(liveSource.getSnapshot().battle).toBeNull();
  });

  it('[Finding #7][P2] does not misclassify F5 normal ember_kiln or F3 elite corrode_fume as Boss defeats when lastBattleWasBoss is omitted', () => {
    let run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    run = descendOneFloor(run);
    run = descendOneFloor(run); // Floor 3

    // 1. Floor 3 elite corrode_fume defeat when floor boss is a DIFFERENT species (ember_kiln)
    const f3DifferentBoss: RunState = {
      ...run,
      phase: 'gameover',
      floor: 3,
      battle: null,
      dungeon: {
        ...run.dungeon,
        isBossFloor: true,
        playerPos: { x: 1, y: 1 },
        encounters: [
          {
            id: 'enc_f3_elite_test',
            speciesId: 'corrode_fume',
            tier: 'elite',
            pos: { x: 2, y: 1 },
            aggroRadius: 3,
            resolved: false,
            aiState: 'idle',
          },
          {
            id: 'enc_f3_boss_test',
            speciesId: 'ember_kiln',
            tier: 'boss',
            pos: { x: 10, y: 10 },
            aggroRadius: 4,
            resolved: false,
            aiState: 'idle',
          },
        ],
      },
      stats: {
        ...run.stats,
        maxFloorReached: 3,
        deathFloor: 3,
        pactsAttempted: 0,
        pactsSucceeded: 0,
        deathCause: 'corrode_fume',
      },
    };
    const f3EliteVm = projectRunStateToViewModel(f3DifferentBoss, { content: CONTENT_PACK });
    expect(f3EliteVm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(f3EliteVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');

    // 2. Floor 3 defeat to corrode_fume AFTER boss corrode_fume was already resolved (resolved: true)
    const f3ResolvedBoss: RunState = {
      ...f3DifferentBoss,
      dungeon: {
        ...f3DifferentBoss.dungeon,
        encounters: [
          {
            id: 'enc_f3_boss_resolved',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
            aggroRadius: 4,
            resolved: true,
            aiState: 'idle',
          },
        ],
      },
    };
    const f3ResolvedVm = projectRunStateToViewModel(f3ResolvedBoss, { content: CONTENT_PACK });
    expect(f3ResolvedVm.settlement?.defeatPostmortem).not.toContain('镇守');

    // 3. Floor 5 normal ember_kiln (enc_f5_kiln_thorn) when Floor 5 boss is corrode_fume
    const f5NormalKiln: RunState = {
      ...f3DifferentBoss,
      floor: 5,
      dungeon: {
        ...f3DifferentBoss.dungeon,
        isBossFloor: true,
        playerPos: { x: 1, y: 1 },
        encounters: [
          {
            id: 'enc_f5_kiln_thorn',
            speciesId: 'ember_kiln',
            tier: 'common',
            pos: { x: 2, y: 1 },
            aggroRadius: 3,
            resolved: false,
            aiState: 'idle',
          },
          {
            id: 'enc_f5_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
            aggroRadius: 4,
            resolved: false,
            aiState: 'idle',
          },
        ],
      },
      stats: {
        ...f3DifferentBoss.stats,
        maxFloorReached: 5,
        deathFloor: 5,
        deathCause: 'ember_kiln',
      },
    };
    const f5NormalVm = projectRunStateToViewModel(f5NormalKiln, { content: CONTENT_PACK });
    expect(f5NormalVm.settlement?.defeatPostmortem).not.toContain('镇守');
    expect(f5NormalVm.settlement?.defeatPostmortem).toContain('尚未尝试结契');

    // 4. Genuine Floor 3 Boss defeat (unresolved boss matches deathCause) still classifies as Boss
    const f3RealBoss: RunState = {
      ...f3DifferentBoss,
      dungeon: {
        ...f3DifferentBoss.dungeon,
        playerPos: { x: 9, y: 10 },
        encounters: [
          {
            id: 'enc_f3_boss_fume',
            speciesId: 'corrode_fume',
            tier: 'boss',
            pos: { x: 10, y: 10 },
            aggroRadius: 4,
            resolved: false,
            aiState: 'idle',
          },
        ],
      },
    };
    const f3RealBossVm = projectRunStateToViewModel(f3RealBoss, { content: CONTENT_PACK });
    expect(f3RealBossVm.settlement?.defeatPostmortem).toContain('镇守');
  });

  it('[Finding #8][P2] strips status prefixes and enforces <= 65 chars on Case 6 postmortem', () => {
    const baseCase6: DefeatPostmortemInput = {
      outcome: 'defeat',
      floorReached: 4,
      battlesWon: 5,
      pactsAttempted: 2,
      pactsSucceeded: 1,
      relicsCollected: 2,
      deathCauseName: null,
      wasBossDefeat: false,
      codexBoundCount: 4,
    };

    const dotWithEnemy = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: '侵蚀余毒 · 锈甲兽',
    });
    expect(dotWithEnemy!).toContain('面对「锈甲兽」');
    expect(dotWithEnemy!).not.toContain('侵蚀余毒');
    expect(dotWithEnemy!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(dotWithEnemy!, 'Case 6 status + enemy');

    const pureStatus = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: '侵蚀余毒',
    });
    expect(pureStatus!).toContain('遇强敌可借五行克制');
    expect(pureStatus!).not.toContain('面对「侵蚀余毒」');
    expect(pureStatus!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(pureStatus!, 'Case 6 pure status');

    const longName = buildDefeatPostmortemTip({
      ...baseCase6,
      deathCauseName: '甲乙丙丁戊己庚辛壬癸子丑寅卯辰巳午未申酉戌亥甲乙',
    });
    expect(longName!.length).toBeLessThanOrEqual(65);
    assertCleanCopy(longName!, 'Case 6 long name');
  });

  it('[Finding #9][P2] keeps observeRunStartForFunnel idempotent on Run-1 reload before first_run_ended', () => {
    const run1 = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const started = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run1, 0, 10_000);
    expect(started.runsObserved).toBe(1);
    expect(started.milestones.run1_started?.detail).toBe('seed:20261206');
    expect(started.milestones.second_night_started).toBeUndefined();

    // Reload / re-mount with same seed, metaRunsAttempted === 0, before first_run_ended
    const reloaded = observeRunStartForFunnel(started, run1, 0, 15_000);
    expect(reloaded).toBe(started);
    expect(reloaded.runsObserved).toBe(1);
    expect(reloaded.milestones.second_night_started).toBeUndefined();

    // After first_run_ended, starting a new night DOES record second_night_started
    const ended = recordFunnelMilestone(started, 'first_run_ended', { nowMs: 20_000, floor: 1 });
    const run2Started = observeRunStartForFunnel(ended, run1, 1, 25_000);
    expect(run2Started.runsObserved).toBe(2);
    expect(run2Started.milestones.second_night_started).toBeDefined();
  });

  it('[Finding #10][P2] short-circuits repeated settlementOverlay.update(null) and early-returns observeRunStepForFunnel once 11 step milestones + firstRunOutcome are done', () => {
    // 1. settlementOverlay.update(null) short-circuit
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    const boundList = dom.host.findByClass('nc-settlement-bound-list')!;
    const replaceSpy = vi.spyOn(boundList, 'replaceChildren');

    // Fresh closed overlay calling update(null) does zero DOM clears
    overlay.update(null, codex, false);
    overlay.update(null, codex, false);
    expect(replaceSpy).toHaveBeenCalledTimes(0);

    // Open -> close clears once, subsequent update(null) calls do zero clears
    overlay.update(
      {
        outcome: 'defeat',
        floorReached: 1,
        maxFloor: 5,
        turnsElapsed: 5,
        newlyBoundSpecies: [],
        relicsCollected: 0,
      },
      codex,
      false,
      { reducedMotion: true },
    );
    replaceSpy.mockClear();
    overlay.update(null, codex, false);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    overlay.update(null, codex, false);
    overlay.update(null, codex, false);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    overlay.destroy();

    // 2. observeRunStepForFunnel early-return once all 11 step-observable milestones + firstRunOutcome are recorded
    let saturated = createEmptyOnboardingFunnel();
    const stepObservable: readonly OnboardingFunnelStepId[] = [
      'first_move',
      'first_battle_entered',
      'first_skill_cast',
      'first_weakness_applied',
      'first_party_switch',
      'first_pact_attempted',
      'first_pact_succeeded',
      'first_relic_claimed',
      'first_floor_descended',
      'first_boss_encountered',
      'first_run_ended',
    ];
    for (let i = 0; i < stepObservable.length; i += 1) {
      saturated = recordFunnelMilestone(saturated, stepObservable[i]!, {
        nowMs: 1_000 + i * 100,
        runNumber: 1,
        floor: 1,
        stepsTaken: i,
      });
    }
    saturated = { ...saturated, firstRunOutcome: 'defeat', firstRunFloorReached: 1 };

    let lastEventsReadCount = 0;
    const probeState = {
      seed: 1,
      floor: 1,
      phase: 'explore',
      get lastEvents() {
        lastEventsReadCount += 1;
        return [];
      },
    } as unknown as RunState;
    const afterProbe = observeRunStepForFunnel(saturated, null, probeState, 99_000);
    expect(afterProbe).toBe(saturated);
    expect(lastEventsReadCount).toBe(0);
  });

  it('[Finding #11 & #12][P2] clamps clock rollback (nowMs < startedAtMs) cleanly and ignores sparse [null] relics', () => {
    const storage = new MemoryStorage();
    let funnel = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
      nowMs: 50_000,
      runNumber: 1,
      floor: 1,
      stepsTaken: 0,
    });
    // Clock rollback: nowMs < startedAtMs
    funnel = recordFunnelMilestone(funnel, 'first_move', {
      nowMs: 12_000,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    expect(funnel.startedAtMs).toBe(50_000);
    expect(funnel.milestones.first_move?.reachedAtMs).toBe(12_000);
    expect(funnel.milestones.first_move?.elapsedFromStartMs).toBe(0);
    expect(saveOnboardingFunnel(funnel, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage)).toEqual(funnel);
    const report = summarizeOnboardingFunnel(funnel);
    expect(report.completedCount).toBe(2);
    expect(report.medianOrElapsedSummary.totalElapsedMs).toBe(0);
    expect(report.medianOrElapsedSummary.medianStepGapMs).toBe(0);

    // Sparse [null] in nextState.relics must NOT trigger first_relic_claimed
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const sparseRelicsState: RunState = {
      ...run,
      relics: [null as unknown as RunState['relics'][number]],
    };
    const afterSparseSameRun = observeRunStepForFunnel(funnel, run, sparseRelicsState, 60_000);
    expect(afterSparseSameRun.milestones.first_relic_claimed).toBeUndefined();

    const afterSparseNoPrev = observeRunStepForFunnel(funnel, null, sparseRelicsState, 61_000);
    expect(afterSparseNoPrev.milestones.first_relic_claimed).toBeUndefined();
  });

  it('[Finding #13][ONB-AUD-10][P1] guards sparse/non-array carryoverBullets and unlockNoticeTitles in settlementOverlay', () => {
    const dom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const overlay = mountSettlementOverlay(dom.host as unknown as HTMLElement, {
      onRestartRun: vi.fn(),
    });
    const baseSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 2,
      maxFloor: 5,
      turnsElapsed: 10,
      newlyBoundSpecies: [],
      relicsCollected: 0,
      carryoverBullets: [null as unknown as string, undefined as unknown as string, 42 as unknown as string, '  兽谱保留  '],
    };

    expect(() =>
      overlay.update(baseSettlement, codex, false, {
        reducedMotion: true,
        unlockNoticeTitles: [null as unknown as string, 123 as unknown as string, ' 夜巡竹灯 '],
      }),
    ).not.toThrow();
    const items = dom.host.findAll((el) => el.classList.contains('nc-settlement-growth-item'));
    expect(items.length).toBe(1);
    expect(items[0]!.textContent).toBe('兽谱保留');

    // Non-array carryoverBullets & unlockNoticeTitles must not throw and should fall back cleanly
    expect(() =>
      overlay.update(
        {
          ...baseSettlement,
          carryoverBullets: 'not-an-array' as unknown as readonly string[],
        },
        codex,
        false,
        {
          reducedMotion: true,
          unlockNoticeTitles: { bad: true } as unknown as readonly string[],
        },
      ),
    ).not.toThrow();
    overlay.destroy();
  });

  it('[Finding #14][ONB-AUD-12][P2] guards encounter_moved whisper against dungeon: null, sparse encounters, and malformed playerPos in liveAdapter', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const moveEv = {
      type: 'encounter_moved' as const,
      encounterId: run.dungeon.encounters[0]?.id ?? 'e1',
      from: { x: 1, y: 1 },
      to: { x: 2, y: 1 },
      aiState: 'chasing' as const,
    };

    // 1. dungeon: null
    expect(() =>
      projectRunStateToViewModel(
        {
          ...run,
          dungeon: null as unknown as RunState['dungeon'],
          lastEvents: [moveEv],
        },
        { content: CONTENT_PACK },
      ),
    ).not.toThrow();

    // 2. Sparse dungeon.encounters = [null, ...]
    const sparseEncVm = projectRunStateToViewModel(
      {
        ...run,
        dungeon: {
          ...run.dungeon,
          visible: run.dungeon.visible.map(() => true),
          encounters: [null as unknown as EncounterNode, ...run.dungeon.encounters],
        },
        lastEvents: [moveEv],
      },
      { content: CONTENT_PACK },
    );
    expect(sparseEncVm.latestEventLine).toBeTruthy();
    assertCleanCopy(sparseEncVm.latestEventLine!, 'encounter_moved sparse encounters');

    // 3. Malformed dungeon.playerPos = null
    const nullPosVm = projectRunStateToViewModel(
      {
        ...run,
        dungeon: {
          ...run.dungeon,
          visible: run.dungeon.visible.map(() => true),
          playerPos: null as unknown as RunState['dungeon']['playerPos'],
        },
        lastEvents: [moveEv],
      },
      { content: CONTENT_PACK },
    );
    expect(nullPosVm.latestEventLine).toBeTruthy();
    assertCleanCopy(nullPosVm.latestEventLine!, 'encounter_moved null playerPos');
  });
});

// =============================================================================
// Part 3: Static Source Red-Line & Boundary Audit Across All Owned Files
// =============================================================================

describe('Track C static red-line & boundary guardrails', () => {
  it('enforces zero forbidden terms, zero slang, zero false Option B HP claims, zero Math.random, zero deep sim imports, and zero network calls', () => {
    const ownedSourceFiles = [
      'src/save/onboardingFunnel.ts',
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/settlementOverlay.ts',
    ] as const;

    for (const rel of ownedSourceFiles) {
      const src = fs.readFileSync(path.resolve(WORKTREE_ROOT, rel), 'utf8');
      expect(findForbiddenTerm(src), `${rel}: forbidden term`).toBeNull();
      expect(src, `${rel}: Math.random`).not.toMatch(/\bMath\.random\b/);
      expect(src, `${rel}: false Option B HP claim`).not.toMatch(FALSE_OPTION_B_HP_RE);
      expect(src, `${rel}: deep sim import`).not.toMatch(
        /from\s+['"]\.\.\/sim\/(?!index['"])[^'"]+['"]/,
      );
    }

    const funnelSrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/save/onboardingFunnel.ts'),
      'utf8',
    );
    expect(funnelSrc).not.toMatch(SLANG_RE);
    expect(funnelSrc).not.toMatch(/\b(?:fetch|XMLHttpRequest|sendBeacon|WebSocket)\b/);

    const overlaySrc = fs.readFileSync(
      path.resolve(WORKTREE_ROOT, 'src/ui/settlementOverlay.ts'),
      'utf8',
    );
    expect(overlaySrc).not.toContain('JSON.stringify');
  });
});
