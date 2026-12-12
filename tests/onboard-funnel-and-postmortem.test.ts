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
  type Input,
  type RunState,
  type SimEvent,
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
    const storage = new MemoryStorage();

    const assertSaveableCanonical = (result: OnboardingFunnelState, label: string): void => {
      expect(saveOnboardingFunnel(result, storage), `${label}: saveOnboardingFunnel`).toBe(true);
      const summary = summarizeOnboardingFunnel(result);
      expect(summary.totalSteps, `${label}: totalSteps`).toBe(14);
      expect(summary.completedCount, `${label}: completedCount`).toBeGreaterThanOrEqual(0);
      expect(summary.completedCount, `${label}: completedCount <= 14`).toBeLessThanOrEqual(14);
    };

    assertSaveableCanonical(
      recordFunnelMilestone(null as unknown as OnboardingFunnelState, 'run1_started', { nowMs: 100 }),
      'recordFunnelMilestone(null)',
    );
    assertSaveableCanonical(
      recordFunnelMilestone(
        undefined as unknown as OnboardingFunnelState,
        'run1_started',
        undefined as unknown as { nowMs: number },
      ),
      'recordFunnelMilestone(undefined, undefined)',
    );
    assertSaveableCanonical(
      recordFunnelMilestone(empty, 'run1_started', null as unknown as { nowMs: number }),
      'recordFunnelMilestone(empty, null ctx)',
    );
    assertSaveableCanonical(
      recordFunnelMilestone(
        { ...empty, milestones: null as unknown as OnboardingFunnelState['milestones'] },
        'run1_started',
        { nowMs: 100 },
      ),
      'recordFunnelMilestone(null milestones)',
    );

    assertSaveableCanonical(
      observeRunStartForFunnel(null as unknown as OnboardingFunnelState, run, 0, 100),
      'observeRunStartForFunnel(null funnel)',
    );
    assertSaveableCanonical(
      observeRunStartForFunnel(empty, null as unknown as RunState, 0, 100),
      'observeRunStartForFunnel(null state)',
    );
    assertSaveableCanonical(
      observeRunStartForFunnel(
        undefined as unknown as OnboardingFunnelState,
        undefined as unknown as RunState,
        0,
        100,
      ),
      'observeRunStartForFunnel(undefined, undefined)',
    );

    assertSaveableCanonical(
      observeRunStepForFunnel(
        null as unknown as OnboardingFunnelState,
        undefined as unknown as RunState | null,
        run,
        100,
      ),
      'observeRunStepForFunnel(null funnel)',
    );
    assertSaveableCanonical(
      observeRunStepForFunnel(empty, undefined as unknown as RunState | null, run, 100),
      'observeRunStepForFunnel(undefined prev)',
    );
    assertSaveableCanonical(
      observeRunStepForFunnel(empty, run, null as unknown as RunState, 100),
      'observeRunStepForFunnel(null next)',
    );
    assertSaveableCanonical(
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
      'observeRunStepForFunnel(null party & undefined battle)',
    );

    assertSaveableCanonical(
      observeBaseCampVisitForFunnel(null as unknown as OnboardingFunnelState, 1, 100),
      'observeBaseCampVisitForFunnel(null)',
    );
    assertSaveableCanonical(
      observeBaseCampVisitForFunnel(undefined as unknown as OnboardingFunnelState, 1, 100),
      'observeBaseCampVisitForFunnel(undefined)',
    );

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
// Part 2C: Track C Post-Merge Audit Regressions (F-02, F-03, F-06, F-08, F-10, F-11)
// =============================================================================

describe('Track C Post-Merge Audit regressions (F-02, F-03, F-06, F-08, F-10, F-11)', () => {
  it('[F-02][P1] eliminates first_skill_cast FP-A (faster enemy KO skips attempt_pact/switch_active) both with and without input', () => {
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
    const mossUid = inBattle.party.members[0]!.uid;

    // Faster enemy KO's fragile active lead BEFORE player's speed slot; bench is ember_candle (no on_turn_end attack)
    const fastEnemyKoBattle: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        activeIndex: 0,
        members: inBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: 1, shield: 0, def: 0, spd: 1 } : m,
        ),
      },
      battle: {
        ...inBattle.battle!,
        enemies: inBattle.battle!.enemies.map((e) => ({ ...e, spd: 99, atk: 80 })),
      },
    };
    const pactInput: Input = { type: 'attempt_pact', targetIndex: 0 };
    const afterSkippedPact = step(fastEnemyKoBattle, pactInput, CONTENT_PACK);
    expect(afterSkippedPact.phase).toBe('battle');
    expect(afterSkippedPact.battle!.turn).toBeGreaterThan(fastEnemyKoBattle.battle!.turn);
    expect(
      afterSkippedPact.lastEvents.some(
        (e) => e.type === 'unit_fainted' && e.side === 'player' && e.uid === mossUid,
      ),
    ).toBe(true);
    expect(afterSkippedPact.lastEvents.some((e) => e.type === 'active_switched')).toBe(true);
    expect(afterSkippedPact.lastEvents.some((e) => e.type === 'pact_attempted')).toBe(false);

    let baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    baseFunnel = observeRunStepForFunnel(baseFunnel, run, fastEnemyKoBattle, 2_000);

    // Without input (fallback heuristic)
    const fpANoInput = observeRunStepForFunnel(baseFunnel, fastEnemyKoBattle, afterSkippedPact, 3_000);
    expect(fpANoInput.milestones.first_skill_cast).toBeUndefined();
    expect(fpANoInput.milestones.first_party_switch).toBeUndefined();

    // With explicit attempt_pact input
    const fpAWithInput = observeRunStepForFunnel(
      baseFunnel,
      fastEnemyKoBattle,
      afterSkippedPact,
      3_000,
      pactInput,
    );
    expect(fpAWithInput.milestones.first_skill_cast).toBeUndefined();
    expect(fpAWithInput.milestones.first_party_switch).toBeUndefined();

    // Even when replacement is echo_eave (whose on_turn_end passive fires attack_resolved AFTER KO)
    const echoBenchBattle: RunState = {
      ...fastEnemyKoBattle,
      party: {
        ...fastEnemyKoBattle.party,
        members: [fastEnemyKoBattle.party.members[0]!, fastEnemyKoBattle.party.members[2]!],
      },
    };
    const afterEchoPromotedSkip = step(echoBenchBattle, pactInput, CONTENT_PACK);
    expect(afterEchoPromotedSkip.phase).toBe('battle');
    expect(
      afterEchoPromotedSkip.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === echoBenchBattle.party.members[1]!.uid,
      ),
    ).toBe(true);
    const fpAEchoNoInput = observeRunStepForFunnel(
      baseFunnel,
      echoBenchBattle,
      afterEchoPromotedSkip,
      3_200,
    );
    expect(fpAEchoNoInput.milestones.first_skill_cast).toBeUndefined();

    // Faster enemy KO skipping player's use_skill MUST ALSO NOT record first_skill_cast even with input
    const useSkillInput: Input = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    const afterSkippedSkill = step(fastEnemyKoBattle, useSkillInput, CONTENT_PACK);
    expect(afterSkippedSkill.battle!.turn).toBeGreaterThan(fastEnemyKoBattle.battle!.turn);
    const fpASkippedSkillWithInput = observeRunStepForFunnel(
      baseFunnel,
      fastEnemyKoBattle,
      afterSkippedSkill,
      3_400,
      useSkillInput,
    );
    expect(fpASkippedSkillWithInput.milestones.first_skill_cast).toBeUndefined();
  });

  it('[F-02][P1] eliminates first_skill_cast FP-B (mid-turn action_ignored: pact_condition_invalidated_mid_turn & stacks_lost_mid_turn)', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const baseEnemy = inBattle.battle!.enemies[0]!;

    // 1. Real-sim pact_condition_invalidated_mid_turn:
    //    ember_kiln starts at 49/100 HP (hp_below_pct: 50 satisfied); faster echo_well heals it via echo_lullaby above 50% HP!
    const midTurnInvalidBattle: RunState = {
      ...inBattle,
      party: {
        ...inBattle.party,
        members: inBattle.party.members.map((m, idx) =>
          idx === 0 ? { ...m, hp: m.maxHp, spd: 1 } : m,
        ),
      },
      battle: {
        ...inBattle.battle!,
        enemies: [
          {
            ...baseEnemy,
            uid: 'enemy_kiln_target',
            speciesId: 'ember_kiln',
            hp: 49,
            maxHp: 100,
            shield: 0,
            spd: 1,
            skillIds: ['ember_kindle'],
          },
          {
            ...baseEnemy,
            uid: 'enemy_well_healer',
            speciesId: 'echo_well',
            row: 'back',
            hp: 20,
            maxHp: 100,
            shield: 0,
            spd: 99,
            skillIds: ['echo_lullaby'],
          },
        ],
      },
    };
    const pactInput: Input = { type: 'attempt_pact', targetIndex: 0 };
    const afterInvalidatedPact = step(midTurnInvalidBattle, pactInput, CONTENT_PACK);
    expect(afterInvalidatedPact.phase).toBe('battle');
    expect(afterInvalidatedPact.battle!.turn).toBeGreaterThan(midTurnInvalidBattle.battle!.turn);
    expect(
      afterInvalidatedPact.lastEvents.some(
        (e) =>
          e.type === 'action_ignored' &&
          e.inputType === 'attempt_pact' &&
          e.reason === 'pact_condition_invalidated_mid_turn',
      ),
    ).toBe(true);

    let baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    baseFunnel = observeRunStepForFunnel(baseFunnel, run, midTurnInvalidBattle, 2_000);

    expect(
      observeRunStepForFunnel(baseFunnel, midTurnInvalidBattle, afterInvalidatedPact, 3_000)
        .milestones.first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(baseFunnel, midTurnInvalidBattle, afterInvalidatedPact, 3_000, pactInput)
        .milestones.first_skill_cast,
    ).toBeUndefined();

    // 2. stacks_lost_mid_turn with battle.turn increment must NOT record first_skill_cast (with or without input)
    const afterStacksLost: RunState = {
      ...inBattle,
      tick: inBattle.tick + 1,
      battle: {
        ...inBattle.battle!,
        turn: inBattle.battle!.turn + 1,
      },
      lastEvents: [
        { type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' },
      ],
    };
    const useSkillInput: Input = { type: 'use_skill', skillIndex: 1, targetIndex: 0 };
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, afterStacksLost, 3_500).milestones.first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, afterStacksLost, 3_500, useSkillInput).milestones
        .first_skill_cast,
    ).toBeUndefined();
  });

  it('[F-02][P1] eliminates FP-C (enemy status_applied on ally -> gameover) and fixes FN-D (echo_well echo_lullaby + same-turn gameover)', () => {
    // 1. FP-C: Solo ally killed into gameover after enemy applies status_applied on ally during attempt_pact
    const soloMossRun = createRun(20261206, {
      starterParty: [{ speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const soloBattle = stepIntoEncounter(
      soloMossRun,
      soloMossRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const mossUid = soloBattle.party.members[0]!.uid;
    const baseEnemy = soloBattle.battle!.enemies[0]!;
    const statusThenKillBattle: RunState = {
      ...soloBattle,
      party: {
        ...soloBattle.party,
        members: [{ ...soloBattle.party.members[0]!, hp: 5, shield: 0, def: 0, spd: 1 }],
      },
      battle: {
        ...soloBattle.battle!,
        enemies: [
          {
            ...baseEnemy,
            uid: 'enemy_status_applier',
            speciesId: 'seal_stele',
            spd: 99,
            atk: 10,
            skillIds: ['seal_bulwark'],
          },
          {
            ...baseEnemy,
            uid: 'enemy_finisher',
            row: 'back',
            spd: 50,
            atk: 80,
          },
        ],
      },
    };
    const pactInput: Input = { type: 'attempt_pact', targetIndex: 0 };
    const afterStatusGameover = step(statusThenKillBattle, pactInput, CONTENT_PACK);
    expect(afterStatusGameover.phase).toBe('gameover');
    expect(afterStatusGameover.battle).toBeNull();
    expect(
      afterStatusGameover.lastEvents.some(
        (e) => e.type === 'status_applied' && e.targetUid === mossUid,
      ),
    ).toBe(true);
    expect(afterStatusGameover.lastEvents.some((e) => e.type === 'pact_attempted')).toBe(false);

    let fpCFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloMossRun, 0, 1_000);
    fpCFunnel = observeRunStepForFunnel(fpCFunnel, soloMossRun, statusThenKillBattle, 2_000);

    expect(
      observeRunStepForFunnel(fpCFunnel, statusThenKillBattle, afterStatusGameover, 3_000).milestones
        .first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(fpCFunnel, statusThenKillBattle, afterStatusGameover, 3_000, pactInput)
        .milestones.first_skill_cast,
    ).toBeUndefined();

    // 2. FN-D: Solo echo_well casts echo_lullaby (pure support heal_resolved) then dies same turn -> gameover
    const soloWellRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const wellBattle = stepIntoEncounter(
      soloWellRun,
      soloWellRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const well = wellBattle.party.members[0]!;
    const lullabyIdx = well.skillIds.indexOf('echo_lullaby');
    expect(lullabyIdx).toBeGreaterThanOrEqual(0);

    const lullabyGameoverBattle: RunState = {
      ...wellBattle,
      party: {
        ...wellBattle.party,
        members: [{ ...well, hp: 1, shield: 0, def: 0, spd: 99 }],
      },
      battle: {
        ...wellBattle.battle!,
        enemies: wellBattle.battle!.enemies.map((e) => ({ ...e, spd: 1, atk: 200 })),
      },
    };
    const lullabyInput: Input = { type: 'use_skill', skillIndex: lullabyIdx, targetIndex: 0 };
    const afterLullabyGameover = step(lullabyGameoverBattle, lullabyInput, CONTENT_PACK);
    expect(afterLullabyGameover.phase).toBe('gameover');
    expect(afterLullabyGameover.battle).toBeNull();
    expect(
      afterLullabyGameover.lastEvents.some(
        (e) => e.type === 'heal_resolved' && e.actorUid === well.uid,
      ),
    ).toBe(true);
    expect(
      afterLullabyGameover.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === well.uid,
      ),
    ).toBe(false);

    let fnDFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloWellRun, 0, 1_000);
    fnDFunnel = observeRunStepForFunnel(fnDFunnel, soloWellRun, lullabyGameoverBattle, 2_000);

    // Without input
    const fnDNoInput = observeRunStepForFunnel(
      fnDFunnel,
      lullabyGameoverBattle,
      afterLullabyGameover,
      3_000,
    );
    expect(fnDNoInput.milestones.first_skill_cast).toBeDefined();
    expect(fnDNoInput.milestones.first_run_ended).toBeDefined();

    // With explicit use_skill input (and also verifying 6-arg input + deathCauseName interoperability)
    const fnDWithInput = observeRunStepForFunnel(
      fnDFunnel,
      lullabyGameoverBattle,
      afterLullabyGameover,
      3_000,
      lullabyInput,
      '锈甲兽',
    );
    expect(fnDWithInput.milestones.first_skill_cast).toBeDefined();
    expect(fnDWithInput.firstRunDeathCause).toBe('锈甲兽');
  });

  it('[F-02][P1] supports optional 5th param input?: Input direct classification while preserving 3/4/5-arg backward compatibility', () => {
    const run = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    let baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    baseFunnel = observeRunStepForFunnel(baseFunnel, run, inBattle, 2_000);

    // 1. Direct use_skill input records first_skill_cast
    const skillInput: Input = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    const afterSkill = step(inBattle, skillInput, CONTENT_PACK);
    const withSkillInput = observeRunStepForFunnel(baseFunnel, inBattle, afterSkill, 3_000, skillInput);
    expect(withSkillInput.milestones.first_skill_cast).toBeDefined();

    // 2. Direct attempt_pact / switch_active / flee inputs suppress first_skill_cast even if turn advanced
    const pactInput: Input = { type: 'attempt_pact', targetIndex: 0 };
    const afterPact = step(inBattle, pactInput, CONTENT_PACK);
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, afterPact, 3_000, pactInput).milestones
        .first_skill_cast,
    ).toBeUndefined();

    const switchInput: Input = { type: 'switch_active', memberIndex: 1 };
    const afterSwitch = step(inBattle, switchInput, CONTENT_PACK);
    const afterSwitchFunnel = observeRunStepForFunnel(
      baseFunnel,
      inBattle,
      afterSwitch,
      3_000,
      switchInput,
    );
    expect(afterSwitchFunnel.milestones.first_party_switch).toBeDefined();
    expect(afterSwitchFunnel.milestones.first_skill_cast).toBeUndefined();

    const fleeInput: Input = { type: 'flee' };
    const afterFlee = step(inBattle, fleeInput, CONTENT_PACK);
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, afterFlee, 3_000, fleeInput).milestones
        .first_skill_cast,
    ).toBeUndefined();

    // 3. Synthetic turn-advance state passed with non-skill input MUST STILL suppress first_skill_cast
    const turnAdvancedOnly: RunState = {
      ...inBattle,
      tick: inBattle.tick + 1,
      battle: { ...inBattle.battle!, turn: inBattle.battle!.turn + 1 },
      lastEvents: [],
    };
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, turnAdvancedOnly, 3_000, pactInput).milestones
        .first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, turnAdvancedOnly, 3_000, switchInput).milestones
        .first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(baseFunnel, inBattle, turnAdvancedOnly, 3_000, fleeInput).milestones
        .first_skill_cast,
    ).toBeUndefined();

    // 4. 3-arg call remains backward-compatible and saveable
    const storage = new MemoryStorage();
    const after3Arg = observeRunStepForFunnel(baseFunnel, inBattle, afterSkill);
    expect(after3Arg.milestones.first_skill_cast).toBeDefined();
    expect(saveOnboardingFunnel(after3Arg, storage)).toBe(true);
  });

  it('[F-03][P1] blocks Run-1 [R] quick-restart from recording second_night_started and isolates same-seed restart from leaking switch/relic milestones', () => {
    const storage = new MemoryStorage();
    const validStartingRelicId = CONTENT_PACK.relics[0]!.id;
    const run1 = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      startingRelicIds: [validStartingRelicId],
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // (a) Run-1 [R] quick-restart (new seed, metaRunsAttempted === 0, !first_run_ended) MUST NOT record second_night_started
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run1, 0, 10_000);
    expect(funnel.milestones.run1_started).toBeDefined();
    expect(funnel.milestones.second_night_started).toBeUndefined();

    const quickRestarted = step(run1, { type: 'restart' }, CONTENT_PACK);
    expect(quickRestarted.seed).not.toBe(run1.seed);
    expect(quickRestarted.lastEvents.some((e) => e.type === 'run_restarted')).toBe(true);

    const afterQuickRestart = observeRunStartForFunnel(funnel, quickRestarted, 0, 15_000);
    expect(afterQuickRestart.milestones.second_night_started).toBeUndefined();
    expect(saveOnboardingFunnel(afterQuickRestart, storage)).toBe(true);

    // After first_run_ended (even if metaRunsAttempted === 0), starting a new run DOES record second_night_started
    const afterRun1Ended = recordFunnelMilestone(afterQuickRestart, 'first_run_ended', {
      nowMs: 20_000,
      runNumber: 1,
      floor: 1,
    });
    const afterEndedNextStart = observeRunStartForFunnel(afterRun1Ended, quickRestarted, 0, 25_000);
    expect(afterEndedNextStart.milestones.second_night_started).toBeDefined();

    // (b) Same-seed restart from activeIndex: 1 -> 0 with startingRelicIds MUST NOT leak first_party_switch or first_relic_claimed
    const run1Slot1NoRelic: RunState = {
      ...run1,
      tick: 5,
      party: { ...run1.party, activeIndex: 1 },
      relics: [],
    };
    const sameSeedRestarted = step(
      run1Slot1NoRelic,
      { type: 'restart', seed: run1.seed },
      CONTENT_PACK,
    );
    expect(sameSeedRestarted.seed).toBe(run1.seed);
    expect(sameSeedRestarted.party.activeIndex).toBe(0);
    expect(sameSeedRestarted.relics.length).toBe(1);
    expect(sameSeedRestarted.lastEvents.some((e) => e.type === 'run_restarted')).toBe(true);

    const afterSameSeedRestart = observeRunStepForFunnel(
      funnel,
      run1Slot1NoRelic,
      sameSeedRestarted,
      16_000,
    );
    expect(afterSameSeedRestart.milestones.first_party_switch).toBeUndefined();
    expect(afterSameSeedRestart.milestones.first_relic_claimed).toBeUndefined();

    // Also verify same-seed fresh createRun (tick regression: 5 -> 0, even if lastEvents cleared) does NOT leak switch/relic
    const freshSameSeedNoEvents: RunState = {
      ...createRun(run1.seed, {
        starterParty: [
          { speciesId: 'echo_eave' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        startingRelicIds: [validStartingRelicId],
        maxFloors: 5,
        content: CONTENT_PACK,
      }),
      lastEvents: [],
    };
    expect(freshSameSeedNoEvents.relics.length).toBe(1);
    expect(freshSameSeedNoEvents.tick).toBeLessThan(run1Slot1NoRelic.tick);
    const afterTickRegression = observeRunStepForFunnel(
      funnel,
      run1Slot1NoRelic,
      freshSameSeedNoEvents,
      17_000,
    );
    expect(afterTickRegression.milestones.first_party_switch).toBeUndefined();
    expect(afterTickRegression.milestones.first_relic_claimed).toBeUndefined();
  });

  it('[F-06][F-11][P1] heals poisoned milestones, NaN startedAtMs, and extra keys into strictly valid canonical 7-key states', () => {
    const storage = new MemoryStorage();

    // (a) Poisoned milestone `{ first_move: {} }` passed to recordFunnelMilestone must heal/overwrite and remain saveable
    const poisonedMilestoneFunnel = {
      ...createEmptyOnboardingFunnel(),
      startedAtMs: 1_000,
      milestones: {
        first_move: {} as unknown as OnboardingFunnelState['milestones']['first_move'],
      },
    } as OnboardingFunnelState;

    const healedMilestone = recordFunnelMilestone(poisonedMilestoneFunnel, 'first_move', {
      nowMs: 2_500,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    expect(healedMilestone.milestones.first_move).toEqual({
      reachedAtMs: 2_500,
      elapsedFromStartMs: 1_500,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    expect(saveOnboardingFunnel(healedMilestone, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage)).toEqual(healedMilestone);
    expect(summarizeOnboardingFunnel(healedMilestone).completedCount).toBe(1);

    // Even when ctx is invalid, poisoned milestone must be stripped so returned state is canonical & saveable
    const healedOnBadCtx = recordFunnelMilestone(
      poisonedMilestoneFunnel,
      'first_move',
      null as unknown as { nowMs: number },
    );
    expect(saveOnboardingFunnel(healedOnBadCtx, storage)).toBe(true);
    expect(summarizeOnboardingFunnel(healedOnBadCtx).completedCount).toBe(0);

    // (b) `startedAtMs: NaN` + valid milestone passed to observeRunStartForFunnel must produce a saveable canonical state
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const nanStartedWithMilestone = {
      ...createEmptyOnboardingFunnel(),
      startedAtMs: Number.NaN,
      runsObserved: 1,
      milestones: {
        first_move: {
          reachedAtMs: 5_000,
          elapsedFromStartMs: 0,
          runNumber: 1,
          floor: 1,
          stepsTaken: 1,
        },
      },
    } as OnboardingFunnelState;

    // metaRunsAttempted = 1 -> neither run1_started nor second_night_started is recorded, so startedAtMs MUST be healed from milestone!
    const healedStart = observeRunStartForFunnel(nanStartedWithMilestone, run, 1, 10_000);
    expect(healedStart.startedAtMs).toBe(5_000);
    expect(saveOnboardingFunnel(healedStart, storage)).toBe(true);
    expect(loadOnboardingFunnel(storage)).toEqual(healedStart);
    expect(summarizeOnboardingFunnel(healedStart).completedCount).toBe(1);

    // Same-seed Run-1 early-return path with startedAtMs: NaN must also return a healed canonical state
    const nanRun1SameSeed = {
      ...createEmptyOnboardingFunnel(),
      startedAtMs: Number.NaN,
      runsObserved: 1,
      milestones: {
        run1_started: {
          reachedAtMs: 4_000,
          elapsedFromStartMs: 0,
          runNumber: 1,
          floor: 1,
          stepsTaken: 0,
          detail: `seed:${run.seed}`,
        },
      },
    } as OnboardingFunnelState;
    const healedReload = observeRunStartForFunnel(nanRun1SameSeed, run, 0, 12_000);
    expect(healedReload.startedAtMs).toBe(4_000);
    expect(saveOnboardingFunnel(healedReload, storage)).toBe(true);
    expect(summarizeOnboardingFunnel(healedReload).completedCount).toBe(1);

    // (c) Extra top-level keys on input funnel are stripped to explicit 7-key canonical object on defeat path
    const extraKeyFunnel = {
      ...recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
        nowMs: 1_000,
        runNumber: 1,
        floor: 1,
      }),
      rogueExtraKey: 'must_not_survive',
    } as unknown as OnboardingFunnelState;
    const defeatState: RunState = {
      ...run,
      phase: 'gameover',
      battle: null,
      stats: { ...run.stats, deathFloor: 1, deathCause: 'corrode_moss' },
    };
    const afterDefeat = observeRunStepForFunnel(extraKeyFunnel, run, defeatState, 5_000, '苔蚀兽');
    expect(Object.keys(afterDefeat).sort()).toEqual([
      'firstRunDeathCause',
      'firstRunFloorReached',
      'firstRunOutcome',
      'milestones',
      'runsObserved',
      'schemaVersion',
      'startedAtMs',
    ]);
    expect(saveOnboardingFunnel(afterDefeat, storage)).toBe(true);
  });

  it('[F-08][P2] rounds duration tenths before splitting minutes so 59_960ms -> "1m 0.0s" and 119_960ms -> "2m 0.0s"', () => {
    let funnel59 = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
      nowMs: 1_000,
      runNumber: 1,
      floor: 1,
    });
    funnel59 = recordFunnelMilestone(funnel59, 'first_move', {
      nowMs: 1_000 + 59_960,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    const md59 = formatOnboardingFunnelMarkdown(funnel59);
    expect(md59).toContain('1m 0.0s');
    expect(md59).not.toContain('60.0s');

    let funnel119 = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
      nowMs: 1_000,
      runNumber: 1,
      floor: 1,
    });
    funnel119 = recordFunnelMilestone(funnel119, 'first_move', {
      nowMs: 1_000 + 119_960,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    const md119 = formatOnboardingFunnelMarkdown(funnel119);
    expect(md119).toContain('2m 0.0s');
    expect(md119).not.toContain('1m 60.0s');

    // Non-overflowing boundaries remain accurate
    let funnel594 = recordFunnelMilestone(createEmptyOnboardingFunnel(), 'run1_started', {
      nowMs: 1_000,
      runNumber: 1,
      floor: 1,
    });
    funnel594 = recordFunnelMilestone(funnel594, 'first_move', {
      nowMs: 1_000 + 59_940,
      runNumber: 1,
      floor: 1,
      stepsTaken: 1,
    });
    expect(formatOnboardingFunnelMarkdown(funnel594)).toContain('59.9s');
  });

  it('[F-10][P2] avoids scanning party.members or battle.enemies on steady explore-to-explore movement steps', () => {
    const run = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const dir = findWalkableMoveDir(run);
    const moved1 = step(run, { type: 'move', dir }, CONTENT_PACK);
    const dir2 = findWalkableMoveDir(moved1);
    const moved2 = step(moved1, { type: 'move', dir: dir2 }, CONTENT_PACK);
    expect(moved1.phase).toBe('explore');
    expect(moved2.phase).toBe('explore');

    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, moved1, 2_000);
    expect(funnel.milestones.first_move).toBeDefined();

    let partyMembersReads = 0;
    let battleEnemiesReads = 0;

    const spyPartyPrev = { activeIndex: moved1.party.activeIndex, maxSize: moved1.party.maxSize };
    Object.defineProperty(spyPartyPrev, 'members', {
      enumerable: true,
      get() {
        partyMembersReads += 1;
        return moved1.party.members;
      },
    });
    const spyPartyNext = { activeIndex: moved2.party.activeIndex, maxSize: moved2.party.maxSize };
    Object.defineProperty(spyPartyNext, 'members', {
      enumerable: true,
      get() {
        partyMembersReads += 1;
        return moved2.party.members;
      },
    });
    const spyBattleNext = {};
    Object.defineProperty(spyBattleNext, 'enemies', {
      enumerable: true,
      get() {
        battleEnemiesReads += 1;
        return [];
      },
    });

    const prevExploreSpy = {
      ...moved1,
      party: spyPartyPrev,
    } as unknown as RunState;
    const nextExploreSpy = {
      ...moved2,
      party: spyPartyNext,
      battle: spyBattleNext,
      lastEvents: [
        ...moved2.lastEvents.filter((e) => e.type === 'moved' || e.type === 'encounter_moved'),
        {
          type: 'encounter_moved' as const,
          encounterId: 'enc_spy',
          from: { x: 1, y: 1 },
          to: { x: 2, y: 1 },
          aiState: 'patrol' as const,
        },
      ],
    } as unknown as RunState;

    const afterSteadyMove = observeRunStepForFunnel(funnel, prevExploreSpy, nextExploreSpy, 3_000);
    expect(afterSteadyMove).toBe(funnel);
    expect(partyMembersReads).toBe(0);
    expect(battleEnemiesReads).toBe(0);
  });
});

// =============================================================================
// Part 2D: Adversarial Audit a919dff2 Batch A2 Regressions (#2, #8a, #9(1))
// =============================================================================

describe('Adversarial Audit a919dff2 Batch A2 regressions (#2, #8a, #9(1))', () => {
  it('[#2-A][P1] records first_skill_cast for full-HP echo_well echo_lullaby + same-turn KO on both gameover and bench promotion (with and without stepInput) while blocking outsped promoted-passive FPs', () => {
    // 1. Solo full-HP echo_well (charge 0 -> 1) -> echo_lullaby -> same-turn enemy KO -> gameover
    const soloWellRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const soloWellEntered = stepIntoEncounter(
      soloWellRun,
      soloWellRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const well = soloWellEntered.party.members[0]!;
    const lullabyIdx = well.skillIds.indexOf('echo_lullaby');
    expect(lullabyIdx).toBeGreaterThanOrEqual(0);
    const lullabyInput: Input = { type: 'use_skill', skillIndex: lullabyIdx, targetIndex: 0 };

    const fullHpCharge0Battle: RunState = {
      ...soloWellEntered,
      party: {
        ...soloWellEntered.party,
        members: [{ ...well, hp: well.maxHp, shield: 0, def: 0, spd: 99, charge: 0 }],
      },
      battle: {
        ...soloWellEntered.battle!,
        enemies: soloWellEntered.battle!.enemies.map((e) => ({
          ...e,
          speciesId: 'seal_stele',
          skillIds: ['seal_etch'],
          spd: 1,
          atk: 500,
          hostility: 30,
        })),
      },
    };
    const afterSoloCharge0 = step(fullHpCharge0Battle, lullabyInput, CONTENT_PACK);
    expect(afterSoloCharge0.phase).toBe('gameover');
    expect(afterSoloCharge0.battle).toBeNull();
    expect(afterSoloCharge0.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(
      afterSoloCharge0.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === well.uid),
    ).toBe(false);
    expect(afterSoloCharge0.party.members[0]!.charge).toBe(1);

    let baseSoloFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloWellRun, 0, 1_000);
    baseSoloFunnel = observeRunStepForFunnel(baseSoloFunnel, soloWellRun, fullHpCharge0Battle, 2_000);

    expect(
      observeRunStepForFunnel(baseSoloFunnel, fullHpCharge0Battle, afterSoloCharge0, 3_000, lullabyInput)
        .milestones.first_skill_cast,
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(baseSoloFunnel, fullHpCharge0Battle, afterSoloCharge0, 3_000)
        .milestones.first_skill_cast,
    ).toBeDefined();

    // 2. Solo full-HP + FULL-CHARGE echo_well (charge === maxCharge) -> echo_lullaby -> same-turn KO -> gameover
    const fullHpFullChargeBattle: RunState = {
      ...fullHpCharge0Battle,
      party: {
        ...fullHpCharge0Battle.party,
        members: [{ ...well, hp: well.maxHp, shield: 0, def: 0, spd: 99, charge: well.maxCharge }],
      },
    };
    const afterSoloFullCharge = step(fullHpFullChargeBattle, lullabyInput, CONTENT_PACK);
    expect(afterSoloFullCharge.phase).toBe('gameover');
    expect(afterSoloFullCharge.battle).toBeNull();
    expect(afterSoloFullCharge.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(afterSoloFullCharge.party.members[0]!.charge).toBe(well.maxCharge);

    expect(
      observeRunStepForFunnel(
        baseSoloFunnel,
        fullHpFullChargeBattle,
        afterSoloFullCharge,
        3_100,
        lullabyInput,
      ).milestones.first_skill_cast,
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(baseSoloFunnel, fullHpFullChargeBattle, afterSoloFullCharge, 3_100)
        .milestones.first_skill_cast,
    ).toBeDefined();

    // 3. Bench-promotion full-HP + FULL-CHARGE echo_well -> echo_lullaby -> same-turn KO -> phase: 'battle'
    const duoWellRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const duoEntered = stepIntoEncounter(
      duoWellRun,
      duoWellRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const duoWell = duoEntered.party.members[0]!;
    const duoBench = duoEntered.party.members[1]!;
    const duoFullHpBattle: RunState = {
      ...duoEntered,
      party: {
        ...duoEntered.party,
        members: [
          { ...duoWell, hp: duoWell.maxHp, shield: 0, def: 0, spd: 99, charge: duoWell.maxCharge },
          { ...duoBench, hp: duoBench.maxHp, charge: duoBench.maxCharge },
        ],
      },
      battle: {
        ...duoEntered.battle!,
        enemies: [
          {
            ...duoEntered.battle!.enemies[0]!,
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            spd: 1,
            atk: 500,
            hostility: 30,
          },
        ],
      },
    };
    const duoLullabyInput: Input = {
      type: 'use_skill',
      skillIndex: duoWell.skillIds.indexOf('echo_lullaby'),
      targetIndex: 0,
    };
    const afterDuoBench = step(duoFullHpBattle, duoLullabyInput, CONTENT_PACK);
    expect(afterDuoBench.phase).toBe('battle');
    expect(afterDuoBench.party.activeIndex).toBe(1);
    expect(afterDuoBench.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(afterDuoBench.battle!.skillCooldowns[`${duoWell.uid}:echo_lullaby`]).toBe(2);

    let baseDuoFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), duoWellRun, 0, 1_000);
    baseDuoFunnel = observeRunStepForFunnel(baseDuoFunnel, duoWellRun, duoFullHpBattle, 2_000);

    const duoWithInput = observeRunStepForFunnel(
      baseDuoFunnel,
      duoFullHpBattle,
      afterDuoBench,
      3_200,
      duoLullabyInput,
    );
    expect(duoWithInput.milestones.first_skill_cast).toBeDefined();
    expect(duoWithInput.milestones.first_party_switch).toBeUndefined();

    const duoNoInput = observeRunStepForFunnel(baseDuoFunnel, duoFullHpBattle, afterDuoBench, 3_200);
    expect(duoNoInput.milestones.first_skill_cast).toBeDefined();
    expect(duoNoInput.milestones.first_party_switch).toBeUndefined();

    // 4. Negative control: faster enemy KOs slow echo_well before its speed slot, promoting a bench ally with seal_decree (on_enter calm_hostility) -> MUST NOT FP!
    const decreeSpecies = CONTENT_PACK.species.find((sp) => sp.skillIds.includes('seal_decree'))!;
    expect(decreeSpecies).toBeDefined();
    const outspedRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: decreeSpecies.id }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const outspedEntered = stepIntoEncounter(
      outspedRun,
      outspedRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const outspedWell = outspedEntered.party.members[0]!;
    const outspedBattle: RunState = {
      ...outspedEntered,
      party: {
        ...outspedEntered.party,
        members: [
          { ...outspedWell, hp: 1, shield: 0, def: 0, spd: 1, charge: 0 },
          outspedEntered.party.members[1]!,
        ],
      },
      battle: {
        ...outspedEntered.battle!,
        enemies: [
          {
            ...outspedEntered.battle!.enemies[0]!,
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            spd: 99,
            atk: 500,
            hostility: 30,
          },
        ],
      },
    };
    const outspedInput: Input = {
      type: 'use_skill',
      skillIndex: outspedWell.skillIds.indexOf('echo_lullaby'),
      targetIndex: 0,
    };
    const afterOutsped = step(outspedBattle, outspedInput, CONTENT_PACK);
    expect(afterOutsped.phase).toBe('battle');
    expect(afterOutsped.party.activeIndex).toBe(1);
    expect(afterOutsped.battle!.enemies[0]!.hostility).toBeLessThan(30);

    let outspedFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), outspedRun, 0, 1_000);
    outspedFunnel = observeRunStepForFunnel(outspedFunnel, outspedRun, outspedBattle, 2_000);
    expect(
      observeRunStepForFunnel(outspedFunnel, outspedBattle, afterOutsped, 3_300, outspedInput)
        .milestones.first_skill_cast,
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(outspedFunnel, outspedBattle, afterOutsped, 3_300).milestones
        .first_skill_cast,
    ).toBeUndefined();
  });

  it('[#2-A][P1] records first_skill_cast for full-HP ember_hearth casting ember_hearth_wall + same-turn KO on both gameover and bench promotion (with and without stepInput)', () => {
    // 1. Solo full-HP ember_hearth -> ember_hearth_wall (charge 2 -> 0, shield +8, full-HP heal skipped) -> gameover
    const soloHearthRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_hearth' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const soloEntered = stepIntoEncounter(
      soloHearthRun,
      soloHearthRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const hearth = soloEntered.party.members[0]!;
    const hearthWallIdx = hearth.skillIds.indexOf('ember_hearth_wall');
    expect(hearthWallIdx).toBeGreaterThanOrEqual(0);
    const hearthInput: Input = { type: 'use_skill', skillIndex: hearthWallIdx, targetIndex: 0 };

    const soloHearthBattle: RunState = {
      ...soloEntered,
      party: {
        ...soloEntered.party,
        members: [{ ...hearth, hp: hearth.maxHp, shield: 0, def: 0, spd: 99, charge: 2 }],
      },
      battle: {
        ...soloEntered.battle!,
        enemies: [
          {
            ...soloEntered.battle!.enemies[0]!,
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            spd: 1,
            atk: 500,
            hostility: 30,
          },
        ],
      },
    };
    const afterSoloHearth = step(soloHearthBattle, hearthInput, CONTENT_PACK);
    expect(afterSoloHearth.phase).toBe('gameover');
    expect(afterSoloHearth.battle).toBeNull();
    expect(afterSoloHearth.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
    expect(
      afterSoloHearth.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === hearth.uid),
    ).toBe(false);
    expect(afterSoloHearth.party.members[0]!.charge).toBe(0);

    let soloFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloHearthRun, 0, 1_000);
    soloFunnel = observeRunStepForFunnel(soloFunnel, soloHearthRun, soloHearthBattle, 2_000);
    expect(
      observeRunStepForFunnel(soloFunnel, soloHearthBattle, afterSoloHearth, 3_000, hearthInput)
        .milestones.first_skill_cast,
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(soloFunnel, soloHearthBattle, afterSoloHearth, 3_000).milestones
        .first_skill_cast,
    ).toBeDefined();

    // 2. Bench-promotion full-HP ember_hearth -> ember_hearth_wall -> same-turn KO -> phase: 'battle'
    const duoHearthRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_hearth' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const duoEntered = stepIntoEncounter(
      duoHearthRun,
      duoHearthRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const duoHearth = duoEntered.party.members[0]!;
    const duoHearthBattle: RunState = {
      ...duoEntered,
      party: {
        ...duoEntered.party,
        members: [
          { ...duoHearth, hp: duoHearth.maxHp, shield: 0, def: 0, spd: 99, charge: 2 },
          duoEntered.party.members[1]!,
        ],
      },
      battle: {
        ...duoEntered.battle!,
        enemies: [
          {
            ...duoEntered.battle!.enemies[0]!,
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            spd: 1,
            atk: 500,
            hostility: 30,
          },
        ],
      },
    };
    const duoHearthInput: Input = {
      type: 'use_skill',
      skillIndex: duoHearth.skillIds.indexOf('ember_hearth_wall'),
      targetIndex: 0,
    };
    const afterDuoHearth = step(duoHearthBattle, duoHearthInput, CONTENT_PACK);
    expect(afterDuoHearth.phase).toBe('battle');
    expect(afterDuoHearth.party.activeIndex).toBe(1);
    expect(afterDuoHearth.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);

    let duoFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), duoHearthRun, 0, 1_000);
    duoFunnel = observeRunStepForFunnel(duoFunnel, duoHearthRun, duoHearthBattle, 2_000);

    const duoWithInput = observeRunStepForFunnel(
      duoFunnel,
      duoHearthBattle,
      afterDuoHearth,
      3_200,
      duoHearthInput,
    );
    expect(duoWithInput.milestones.first_skill_cast).toBeDefined();
    expect(duoWithInput.milestones.first_party_switch).toBeUndefined();

    const duoNoInput = observeRunStepForFunnel(duoFunnel, duoHearthBattle, afterDuoHearth, 3_200);
    expect(duoNoInput.milestones.first_skill_cast).toBeDefined();
    expect(duoNoInput.milestones.first_party_switch).toBeUndefined();
  });

  it('[#2-B][P1] records first_skill_cast symmetrically without stepInput for seal_bulwark + same-turn KO (bench promotion and gameover)', () => {
    const duoSealRun = createRun(20261206, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const duoEntered = stepIntoEncounter(
      duoSealRun,
      duoSealRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const stele = duoEntered.party.members[0]!;
    const bulwarkIdx = stele.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const bulwarkInput: Input = { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 };

    const benchSealBattle: RunState = {
      ...duoEntered,
      party: {
        ...duoEntered.party,
        members: [
          { ...stele, hp: stele.maxHp, shield: 0, def: 0, spd: 99, charge: stele.maxCharge },
          duoEntered.party.members[1]!,
        ],
      },
      battle: {
        ...duoEntered.battle!,
        enemies: [
          {
            ...duoEntered.battle!.enemies[0]!,
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            spd: 1,
            atk: 500,
            hostility: 30,
          },
        ],
      },
    };
    const afterBenchBulwark = step(benchSealBattle, bulwarkInput, CONTENT_PACK);
    expect(afterBenchBulwark.phase).toBe('battle');
    expect(afterBenchBulwark.party.activeIndex).toBe(1);
    expect(
      afterBenchBulwark.lastEvents.some(
        (e) => e.type === 'status_applied' && e.statusId === 'seal',
      ),
    ).toBe(true);
    expect(
      afterBenchBulwark.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === stele.uid),
    ).toBe(false);

    let sealFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), duoSealRun, 0, 1_000);
    sealFunnel = observeRunStepForFunnel(sealFunnel, duoSealRun, benchSealBattle, 2_000);

    // Without stepInput (previously failed asymmetrically because L1280 omitted hasEnemyNonEmberStatusBeforeFaint)
    const benchNoInput = observeRunStepForFunnel(sealFunnel, benchSealBattle, afterBenchBulwark, 3_000);
    expect(benchNoInput.milestones.first_skill_cast).toBeDefined();
    expect(benchNoInput.milestones.first_party_switch).toBeUndefined();

    // With stepInput
    const benchWithInput = observeRunStepForFunnel(
      sealFunnel,
      benchSealBattle,
      afterBenchBulwark,
      3_000,
      bulwarkInput,
    );
    expect(benchWithInput.milestones.first_skill_cast).toBeDefined();
    expect(benchWithInput.milestones.first_party_switch).toBeUndefined();

    // Also verify solo seal_bulwark -> gameover without stepInput (even with stripped state deltas, status_applied before faint suffices)
    const soloSealBattle: RunState = {
      ...benchSealBattle,
      party: {
        ...benchSealBattle.party,
        members: [{ ...stele, hp: stele.maxHp, shield: 0, def: 0, spd: 99, charge: stele.maxCharge }],
      },
    };
    const afterSoloBulwark = step(soloSealBattle, bulwarkInput, CONTENT_PACK);
    expect(afterSoloBulwark.phase).toBe('gameover');
    expect(afterSoloBulwark.battle).toBeNull();
    expect(
      observeRunStepForFunnel(sealFunnel, soloSealBattle, afterSoloBulwark, 3_100).milestones
        .first_skill_cast,
    ).toBeDefined();
  });

  it('[#2-C][P1] does not falsely record first_skill_cast when safePrev === null + use_skill + gameover emits only phase_changed(battle->gameover)', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const alreadyFaintedBattle: RunState = {
      ...entered,
      party: {
        ...entered.party,
        members: entered.party.members.map((m) => ({ ...m, hp: 0 })),
      },
    };
    const skillInput: Input = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    const gameoverOnly = step(alreadyFaintedBattle, skillInput, CONTENT_PACK);
    expect(gameoverOnly.phase).toBe('gameover');
    expect(gameoverOnly.battle).toBeNull();
    expect(gameoverOnly.lastEvents).toEqual([{ type: 'phase_changed', from: 'battle', to: 'gameover' }]);

    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, entered, 2_000);

    const afterNullPrevGameover = observeRunStepForFunnel(
      funnel,
      null,
      gameoverOnly,
      3_000,
      skillInput,
    );
    expect(afterNullPrevGameover.milestones.first_skill_cast).toBeUndefined();
    expect(afterNullPrevGameover.milestones.first_run_ended).toBeDefined();

    // Positive control: safePrev === null + use_skill + gameover WITH genuine ally attack_resolved DOES record first_skill_cast
    const gameoverWithAllyAction: RunState = {
      ...gameoverOnly,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: entered.party.members[0]!.uid,
          targetUid: entered.battle!.enemies[0]!.uid,
          skillId: 'echo_bell',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: entered.party.members[0]!.uid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, null, gameoverWithAllyAction, 3_500, skillInput).milestones
        .first_skill_cast,
    ).toBeDefined();
  });

  it('[#8a][P2] caches deeply frozen canonical funnel states in a tamper-proof WeakSet for O(1) steady-step fast-path with zero regex re-validation', () => {
    const storage = new MemoryStorage();
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const dir1 = findWalkableMoveDir(run);
    const moved1 = step(run, { type: 'move', dir: dir1 }, CONTENT_PACK);
    const dir2 = findWalkableMoveDir(moved1);
    const moved2 = step(moved1, { type: 'move', dir: dir2 }, CONTENT_PACK);
    expect(moved1.phase).toBe('explore');
    expect(moved2.phase).toBe('explore');

    const empty = createEmptyOnboardingFunnel();
    expect(Object.isFrozen(empty)).toBe(true);
    expect(Object.isFrozen(empty.milestones)).toBe(true);

    let funnel = observeRunStartForFunnel(empty, run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, moved1, 2_000);
    expect(Object.isFrozen(funnel)).toBe(true);
    expect(Object.isFrozen(funnel.milestones)).toBe(true);
    expect(Object.isFrozen(funnel.milestones.run1_started)).toBe(true);
    expect(Object.isFrozen(funnel.milestones.first_move)).toBe(true);

    // Tamper immunity: mutating top-level, milestones map, or milestone record throws TypeError in strict mode
    expect(() => {
      (funnel as { runsObserved: number }).runsObserved = -999;
    }).toThrow(TypeError);
    expect(() => {
      (funnel.milestones as Record<string, unknown>).first_battle_entered = {};
    }).toThrow(TypeError);
    expect(() => {
      (funnel.milestones.first_move as { reachedAtMs: number }).reachedAtMs = -1;
    }).toThrow(TypeError);
    expect(funnel.runsObserved).toBe(1);
    expect(funnel.milestones.first_battle_entered).toBeUndefined();
    expect(funnel.milestones.first_move!.reachedAtMs).toBe(2_000);

    // Corrupted fresh spread copy bypasses WeakSet and is strictly rejected / sanitized
    const corruptedCopy = {
      ...funnel,
      runsObserved: -5,
      milestones: {
        ...funnel.milestones,
        first_battle_entered: {} as unknown as OnboardingFunnelState['milestones']['first_battle_entered'],
      },
    } as OnboardingFunnelState;
    expect(saveOnboardingFunnel(corruptedCopy, storage)).toBe(false);
    const healed = observeRunStepForFunnel(corruptedCopy, moved1, moved2, 3_000);
    expect(healed.runsObserved).toBe(0);
    expect(healed.milestones.first_battle_entered).toBeUndefined();
    expect(Object.isFrozen(healed)).toBe(true);
    expect(saveOnboardingFunnel(healed, storage)).toBe(true);

    // External unfrozen valid copy is NEVER inserted into the WeakSet cache, so subsequent mutation cannot poison validation
    const unfrozenCopy = {
      ...funnel,
      milestones: { ...funnel.milestones },
    } as { runsObserved: number; milestones: Record<string, unknown> } & OnboardingFunnelState;
    expect(observeRunStepForFunnel(unfrozenCopy, moved1, moved2, 3_100)).toBe(unfrozenCopy);
    unfrozenCopy.runsObserved = -77;
    expect(saveOnboardingFunnel(unfrozenCopy, storage)).toBe(false);

    // Loaded state from storage is also frozen & cached canonical
    const loaded = loadOnboardingFunnel(storage);
    expect(Object.isFrozen(loaded)).toBe(true);
    expect(Object.isFrozen(loaded.milestones)).toBe(true);

    // O(1) steady explore step: zero RegExp.prototype.test / String.prototype.trim re-validation & exact ref return (0-alloc)
    const regexTestSpy = vi.spyOn(RegExp.prototype, 'test');
    const stringTrimSpy = vi.spyOn(String.prototype, 'trim');
    const steadyResult = observeRunStepForFunnel(funnel, moved1, moved2, 3_500);
    expect(steadyResult).toBe(funnel);
    expect(regexTestSpy).not.toHaveBeenCalled();
    expect(stringTrimSpy).not.toHaveBeenCalled();
  });
});

// =============================================================================
// Part 2E: Adversarial Audit f4b2c576 C-Fix1 Regressions (P1-1, P1-2, P2-1)
// =============================================================================

describe('Adversarial Audit f4b2c576 C-Fix1 regressions (P1-1, P1-2, P2-1)', () => {
  it('[f4b2c576 P1-1] blocks faster 2-enemy on_hit passive false positives (seal_glare, uni_rubble_ward, uni_tide_calm) across attempt_pact, switch_active, and outsped use_skill', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: string;
      readonly expectEventType: 'status_applied' | 'weakness_applied' | 'heal_resolved';
    }> = [
      { label: 'seal_glare', speciesId: 'seal_mirror', expectEventType: 'status_applied' },
      { label: 'uni_rubble_ward', speciesId: 'corrode_salt', expectEventType: 'weakness_applied' },
      { label: 'uni_tide_calm', speciesId: 'echo_tide', expectEventType: 'heal_resolved' },
      { label: 'corrode_lime', speciesId: 'corrode_loam', expectEventType: 'status_applied' },
    ];

    for (const tc of cases) {
      const run = createRun(20261206, {
        starterParty: [{ speciesId: tc.speciesId }, { speciesId: 'ember_candle' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
      const lead = entered.party.members[0]!;
      const bench = entered.party.members[1]!;
      const baseEnemy = entered.battle!.enemies[0]!;

      // E1 (spd 20) deals non-lethal chip damage -> triggers lead's on_hit passive.
      // E2 (spd 15) KOs slow lead (spd 1) BEFORE lead's speed slot -> combat.ts skips lead's turn.
      const twoFastEnemiesBattle: RunState = {
        ...entered,
        party: {
          ...entered.party,
          activeIndex: 0,
          members: [
            { ...lead, hp: 20, maxHp: 40, shield: 0, def: 10, spd: 1, charge: 0 },
            { ...bench, hp: bench.maxHp },
          ],
        },
        battle: {
          ...entered.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: `enemy_chip_${tc.label}`,
              speciesId: 'seal_stele',
              skillIds: ['seal_etch'],
              row: 'front',
              spd: 20,
              atk: 1,
              hostility: 30,
            },
            {
              ...baseEnemy,
              uid: `enemy_lethal_${tc.label}`,
              speciesId: 'seal_stele',
              skillIds: ['seal_etch'],
              row: 'back',
              spd: 15,
              atk: 500,
              hostility: 30,
            },
          ],
        },
      };

      let baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
      baseFunnel = observeRunStepForFunnel(baseFunnel, run, twoFastEnemiesBattle, 2_000);

      const inputs: readonly Input[] = [
        { type: 'attempt_pact', targetIndex: 0 },
        { type: 'switch_active', memberIndex: 1 },
        { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      ];

      for (const inp of inputs) {
        const after = step(twoFastEnemiesBattle, inp, CONTENT_PACK);
        expect(after.phase, `${tc.label}/${inp.type}: battle continues`).toBe('battle');
        expect(after.party.activeIndex, `${tc.label}/${inp.type}: bench promoted`).toBe(1);
        expect(
          after.lastEvents.some(
            (e) => e.type === 'unit_fainted' && e.side === 'player' && e.uid === lead.uid,
          ),
          `${tc.label}/${inp.type}: lead fainted`,
        ).toBe(true);
        expect(
          after.lastEvents.some((e) => e.type === 'attack_resolved' && e.actorUid === lead.uid),
          `${tc.label}/${inp.type}: outsped lead never attacked`,
        ).toBe(false);
        expect(
          after.lastEvents.some((e) => e.type === tc.expectEventType),
          `${tc.label}/${inp.type}: on_hit passive really emitted ${tc.expectEventType}`,
        ).toBe(true);

        // Both without stepInput and with stepInput, first_skill_cast MUST stay undefined!
        const resNoInput = observeRunStepForFunnel(baseFunnel, twoFastEnemiesBattle, after, 3_000);
        expect(
          resNoInput.milestones.first_skill_cast,
          `${tc.label}/${inp.type} without stepInput`,
        ).toBeUndefined();

        const resWithInput = observeRunStepForFunnel(
          baseFunnel,
          twoFastEnemiesBattle,
          after,
          3_000,
          inp,
        );
        expect(
          resWithInput.milestones.first_skill_cast,
          `${tc.label}/${inp.type} with stepInput`,
        ).toBeUndefined();
      }
    }

    // Positive control: slow prevActive genuinely executes an active attack_resolved before dying
    // to a faster enemy counter -> first_skill_cast MUST still be recorded.
    const counterRun = createRun(20261206, {
      starterParty: [{ speciesId: 'seal_mirror' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const counterEntered = stepIntoEncounter(
      counterRun,
      counterRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const mirror = counterEntered.party.members[0]!;
    const fastEnemy = { ...counterEntered.battle!.enemies[0]!, spd: 99 };
    const prevCounterBattle: RunState = {
      ...counterEntered,
      party: {
        ...counterEntered.party,
        members: [{ ...mirror, spd: 1, hp: 10 }, counterEntered.party.members[1]!],
      },
      battle: { ...counterEntered.battle!, enemies: [fastEnemy] },
    };
    const nextCounterBattle: RunState = {
      ...prevCounterBattle,
      tick: prevCounterBattle.tick + 1,
      party: {
        ...prevCounterBattle.party,
        activeIndex: 1,
        members: [{ ...prevCounterBattle.party.members[0]!, hp: 0 }, prevCounterBattle.party.members[1]!],
      },
      battle: { ...prevCounterBattle.battle!, turn: prevCounterBattle.battle!.turn + 1 },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: mirror.uid,
          targetUid: fastEnemy.uid,
          skillId: 'seal_wash',
          damage: 12,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: fastEnemy.uid,
          targetUid: mirror.uid,
          skillId: 'counter_strike',
          damage: 10,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: mirror.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ],
    };
    let counterFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), counterRun, 0, 1_000);
    counterFunnel = observeRunStepForFunnel(counterFunnel, counterRun, prevCounterBattle, 2_000);
    expect(
      observeRunStepForFunnel(counterFunnel, prevCounterBattle, nextCounterBattle, 3_000).milestones
        .first_skill_cast,
      'slow player active attack + faster enemy counter kill without stepInput',
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(counterFunnel, prevCounterBattle, nextCounterBattle, 3_000, {
        type: 'use_skill',
        skillIndex: 0,
        targetIndex: 0,
      }).milestones.first_skill_cast,
      'slow player active attack + faster enemy counter kill with stepInput',
    ).toBeDefined();
  });

  it('[f4b2c576 P1-2] records first_skill_cast when solo full-HP echo_well casts echo_lullaby and is KOed at EOT by faster echo_discharge or enemy on_turn_end passive', () => {
    const soloWellRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(
      soloWellRun,
      soloWellRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const well = entered.party.members[0]!;
    const baseEnemy = entered.battle!.enemies[0]!;
    const lullabyIdx = well.skillIds.indexOf('echo_lullaby');
    expect(lullabyIdx).toBeGreaterThanOrEqual(0);
    const lullabyInput: Input = { type: 'use_skill', skillIndex: lullabyIdx, targetIndex: 0 };

    // 1. Faster echo_eave (spd 99) hits well's shield with echo_bell (0 HP damage -> well stays at full HP 5/5),
    //    well (spd 1) casts echo_lullaby at full HP (zero events), then EOT echo_discharge KOs well -> gameover!
    //    Test BOTH charge: 0 and charge: maxCharge, BOTH with and without stepInput.
    for (const startCharge of [0, well.maxCharge] as const) {
      const echoDischargeBattle: RunState = {
        ...entered,
        party: {
          ...entered.party,
          members: [
            {
              ...well,
              hp: 5,
              maxHp: 5,
              shield: 20,
              def: 10,
              spd: 1,
              charge: startCharge,
            },
          ],
        },
        battle: {
          ...entered.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: `enemy_echo_eave_c${startCharge}`,
              speciesId: 'echo_eave',
              skillIds: ['echo_bell'],
              spd: 99,
              atk: 20,
              hostility: 30,
            },
          ],
        },
      };

      const afterDischarge = step(echoDischargeBattle, lullabyInput, CONTENT_PACK);
      expect(afterDischarge.phase, `echo_discharge charge=${startCharge}: gameover`).toBe('gameover');
      expect(afterDischarge.battle).toBeNull();
      expect(afterDischarge.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
      expect(
        afterDischarge.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'echo_bell' && e.damage === 0,
        ),
        `echo_discharge charge=${startCharge}: echo_bell fully absorbed by shield`,
      ).toBe(true);
      expect(
        afterDischarge.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === 'echo_discharge' && e.damage > 0,
        ),
        `echo_discharge charge=${startCharge}: EOT echo_discharge dealt lethal HP damage`,
      ).toBe(true);

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloWellRun, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, soloWellRun, echoDischargeBattle, 2_000);

      expect(
        observeRunStepForFunnel(funnel, echoDischargeBattle, afterDischarge, 3_000, lullabyInput)
          .milestones.first_skill_cast,
        `echo_discharge charge=${startCharge} with stepInput`,
      ).toBeDefined();
      expect(
        observeRunStepForFunnel(funnel, echoDischargeBattle, afterDischarge, 3_000).milestones
          .first_skill_cast,
        `echo_discharge charge=${startCharge} without stepInput`,
      ).toBeDefined();
    }

    // 2. Faster enemy on_turn_end passive KO (corrode_seep & echo_wind):
    //    Enemy uses non-damaging seal_bulwark in its fast turn slot (spd 99), well (spd 1) casts echo_lullaby
    //    at full HP & full charge (zero events), then enemy on_turn_end passive KOs well -> gameover!
    const eotPassives: ReadonlyArray<{
      readonly speciesId: string;
      readonly passiveId: string;
    }> = [
      { speciesId: 'corrode_abyss', passiveId: 'corrode_seep' },
      { speciesId: 'echo_eave', passiveId: 'echo_wind' },
    ];

    for (const ep of eotPassives) {
      const eotPassiveBattle: RunState = {
        ...entered,
        party: {
          ...entered.party,
          members: [
            {
              ...well,
              hp: 5,
              maxHp: 5,
              shield: 0,
              def: 0,
              spd: 1,
              charge: well.maxCharge,
            },
          ],
        },
        battle: {
          ...entered.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: `enemy_eot_${ep.passiveId}`,
              speciesId: ep.speciesId,
              skillIds: ['seal_bulwark', ep.passiveId],
              spd: 99,
              atk: 100,
              hostility: 30,
            },
          ],
        },
      };

      const afterEotPassive = step(eotPassiveBattle, lullabyInput, CONTENT_PACK);
      expect(afterEotPassive.phase, `${ep.passiveId}: gameover`).toBe('gameover');
      expect(afterEotPassive.battle).toBeNull();
      expect(afterEotPassive.lastEvents.some((e) => e.type === 'heal_resolved')).toBe(false);
      expect(
        afterEotPassive.lastEvents.some(
          (e) => e.type === 'attack_resolved' && e.skillId === ep.passiveId && e.damage > 0,
        ),
        `${ep.passiveId}: EOT passive dealt lethal damage`,
      ).toBe(true);

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloWellRun, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, soloWellRun, eotPassiveBattle, 2_000);

      expect(
        observeRunStepForFunnel(funnel, eotPassiveBattle, afterEotPassive, 3_000, lullabyInput)
          .milestones.first_skill_cast,
        `${ep.passiveId} with stepInput`,
      ).toBeDefined();
      expect(
        observeRunStepForFunnel(funnel, eotPassiveBattle, afterEotPassive, 3_000).milestones
          .first_skill_cast,
        `${ep.passiveId} without stepInput`,
      ).toBeDefined();
    }
  });

  it('[f4b2c576 P2-1a] clamps malformed spd: 0 / NaN to 1 (matching effectiveUnitSpd) so outsped seal_decree promotion never records first_skill_cast', () => {
    // (a) Malformed prevActive with spd: 0 (and spd: NaN) outsped by spd: 99 enemy promoting seal_decree
    const decreeSpecies = CONTENT_PACK.species.find((sp) => sp.skillIds.includes('seal_decree'))!;
    expect(decreeSpecies).toBeDefined();
    const zeroSpdRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }, { speciesId: decreeSpecies.id }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const zeroSpdEntered = stepIntoEncounter(
      zeroSpdRun,
      zeroSpdRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const well = zeroSpdEntered.party.members[0]!;
    for (const badSpd of [0, Number.NaN] as const) {
      const badSpdBattle: RunState = {
        ...zeroSpdEntered,
        party: {
          ...zeroSpdEntered.party,
          members: [
            { ...well, hp: 1, shield: 0, def: 0, spd: badSpd, charge: 0 },
            zeroSpdEntered.party.members[1]!,
          ],
        },
        battle: {
          ...zeroSpdEntered.battle!,
          enemies: [
            {
              ...zeroSpdEntered.battle!.enemies[0]!,
              speciesId: 'seal_stele',
              skillIds: ['seal_etch'],
              spd: 99,
              atk: 500,
              hostility: 30,
            },
          ],
        },
      };
      const lullabyInput: Input = {
        type: 'use_skill',
        skillIndex: well.skillIds.indexOf('echo_lullaby'),
        targetIndex: 0,
      };
      const afterBadSpd = step(badSpdBattle, lullabyInput, CONTENT_PACK);
      expect(afterBadSpd.phase).toBe('battle');
      expect(afterBadSpd.party.activeIndex).toBe(1);
      expect(afterBadSpd.battle!.enemies[0]!.hostility).toBeLessThan(30);

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), zeroSpdRun, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, zeroSpdRun, badSpdBattle, 2_000);
      expect(
        observeRunStepForFunnel(funnel, badSpdBattle, afterBadSpd, 3_000, lullabyInput).milestones
          .first_skill_cast,
        `badSpd=${String(badSpd)} with stepInput`,
      ).toBeUndefined();
      expect(
        observeRunStepForFunnel(funnel, badSpdBattle, afterBadSpd, 3_000).milestones
          .first_skill_cast,
        `badSpd=${String(badSpd)} without stepInput`,
      ).toBeUndefined();
    }
  });

  it('[f4b2c576 P2-1b] skips sparse-compacted promoted active ally by UID on prevParty.members [null, active, bench]', () => {
    // (b) Sparse prevParty.members [null, active, bench] compaction skips promoted active by UID cleanly
    const sparseRun = createRun(20261206, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'seal_mirror' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const sparseEntered = stepIntoEncounter(
      sparseRun,
      sparseRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const activeNoSpd = { ...sparseEntered.party.members[0]!, hp: 1, shield: 0, def: 0, charge: 0 };
    delete (activeNoSpd as { spd?: number }).spd;
    const mirrorBench = { ...sparseEntered.party.members[1]!, hp: 50, maxHp: 50, shield: 0, def: 10, charge: 0 };
    const sparseBaseEnemy = sparseEntered.battle!.enemies[0]!;
    const sparseBattle: RunState = {
      ...sparseEntered,
      party: {
        ...sparseEntered.party,
        activeIndex: 1,
        members: [
          null as unknown as RunState['party']['members'][number],
          activeNoSpd,
          mirrorBench,
        ],
      },
      battle: {
        ...sparseEntered.battle!,
        enemies: [
          {
            ...sparseBaseEnemy,
            uid: 'enemy_sparse_killer',
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            row: 'front',
            spd: 50,
            atk: 500,
          },
          {
            ...sparseBaseEnemy,
            uid: 'enemy_sparse_chip',
            speciesId: 'seal_stele',
            skillIds: ['seal_etch'],
            row: 'back',
            spd: 40,
            atk: 1,
          },
        ],
      },
    };
    const afterSparse = step(sparseBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK);
    expect(afterSparse.phase).toBe('battle');
    expect(afterSparse.party.members.length).toBe(2);
    expect(afterSparse.party.activeIndex).toBe(1);
    expect(afterSparse.party.members[1]!.uid).toBe(mirrorBench.uid);
    expect(afterSparse.party.members[1]!.charge).toBe(1);
    expect(afterSparse.lastEvents.some((e) => e.type === 'pact_attempted')).toBe(false);

    let sparseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), sparseRun, 0, 1_000);
    sparseFunnel = observeRunStepForFunnel(sparseFunnel, sparseRun, sparseBattle, 2_000);
    expect(
      observeRunStepForFunnel(sparseFunnel, sparseBattle, afterSparse, 3_000).milestones
        .first_skill_cast,
      'sparse [null, active, bench] must skip promoted active by UID',
    ).toBeUndefined();
  });

  it('[f4b2c576 P2-1c] guards branch (c) with !otherAllyFaintedBeforePrevActive so ember_stoke failed switch_active never triggers false positive', () => {
    // (c) ember_stoke + otherAllyFaintedBeforePrevActive failed switch_active must NOT trigger branch (c) FP
    const stokeRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_brazier' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const stokeEntered = stepIntoEncounter(
      stokeRun,
      stokeRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const brazier = stokeEntered.party.members[0]!;
    const mossBench = stokeEntered.party.members[1]!;
    const stokeBaseEnemy = stokeEntered.battle!.enemies[0]!;
    const stokeBattle: RunState = {
      ...stokeEntered,
      party: {
        ...stokeEntered.party,
        activeIndex: 0,
        members: [
          { ...brazier, hp: 5, maxHp: 50, shield: 0, def: 0, spd: 10, charge: 0 },
          { ...mossBench, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
        ],
      },
      battle: {
        ...stokeEntered.battle!,
        enemies: [
          {
            ...stokeBaseEnemy,
            uid: 'enemy_back_sniper',
            speciesId: 'seal_stele',
            skillIds: ['seal_pin'],
            row: 'front',
            spd: 99,
            atk: 80,
          },
          {
            ...stokeBaseEnemy,
            uid: 'enemy_eot_finisher',
            speciesId: 'seal_slip',
            skillIds: ['seal_bulwark', 'seal_flutter'],
            row: 'back',
            spd: 5,
            atk: 120,
          },
        ],
      },
    };
    const failedSwitchInput: Input = { type: 'switch_active', memberIndex: 1 };
    const afterFailedSwitch = step(stokeBattle, failedSwitchInput, CONTENT_PACK);
    expect(afterFailedSwitch.phase).toBe('gameover');
    expect(afterFailedSwitch.battle).toBeNull();
    const mossFaintIdx = afterFailedSwitch.lastEvents.findIndex(
      (e) => e.type === 'unit_fainted' && e.uid === mossBench.uid,
    );
    const brazierFaintIdx = afterFailedSwitch.lastEvents.findIndex(
      (e) => e.type === 'unit_fainted' && e.uid === brazier.uid,
    );
    expect(mossFaintIdx).toBeGreaterThanOrEqual(0);
    expect(brazierFaintIdx).toBeGreaterThan(mossFaintIdx);
    expect(afterFailedSwitch.lastEvents.some((e) => e.type === 'active_switched')).toBe(false);
    expect(
      afterFailedSwitch.lastEvents.some(
        (e) =>
          e.type === 'attack_resolved' &&
          e.targetUid === brazier.uid &&
          e.skillId === 'seal_flutter' &&
          e.blockedByShield > 0,
      ),
      'ember_stoke granted shield that seal_flutter broke before KO',
    ).toBe(true);

    let stokeFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), stokeRun, 0, 1_000);
    stokeFunnel = observeRunStepForFunnel(stokeFunnel, stokeRun, stokeBattle, 2_000);
    expect(
      observeRunStepForFunnel(stokeFunnel, stokeBattle, afterFailedSwitch, 3_000).milestones
        .first_skill_cast,
      'ember_stoke failed switch_active without stepInput',
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(stokeFunnel, stokeBattle, afterFailedSwitch, 3_000, failedSwitchInput)
        .milestones.first_skill_cast,
      'ember_stoke failed switch_active with stepInput',
    ).toBeUndefined();
  });

  it('[f4b2c576 P2-1d] accumulates status_damage blockedByShield before flipping prevActiveTookHpDamageBeforeFaint', () => {
    // (d) status_damage accumulates ev.blockedByShield into prevActiveShieldConsumedBeforeFirstHpHit
    const dotShieldRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_hearth' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const dotShieldEntered = stepIntoEncounter(
      dotShieldRun,
      dotShieldRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const hearth = dotShieldEntered.party.members[0]!;
    const prevDotShieldBattle: RunState = {
      ...dotShieldEntered,
      party: {
        ...dotShieldEntered.party,
        activeIndex: 0,
        members: [
          { ...hearth, hp: 5, maxHp: 50, shield: 2, charge: 2, spd: 99 },
          dotShieldEntered.party.members[1]!,
        ],
      },
    };
    // Simulate a shield-granting skill (2 -> 10 shield) with no charge/cooldown/hostility delta
    // where EOT corrode status_damage absorbs all 10 shield and KOs hearth, promoting bench ally.
    const nextDotShieldBattle: RunState = {
      ...prevDotShieldBattle,
      tick: prevDotShieldBattle.tick + 1,
      party: {
        ...prevDotShieldBattle.party,
        activeIndex: 1,
        members: [
          { ...prevDotShieldBattle.party.members[0]!, hp: 0, shield: 0, charge: 2 },
          prevDotShieldBattle.party.members[1]!,
        ],
      },
      battle: {
        ...prevDotShieldBattle.battle!,
        turn: prevDotShieldBattle.battle!.turn + 1,
      },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: hearth.uid,
          statusId: 'corrode',
          damage: 5,
          blockedByShield: 10,
          remainingHp: 0,
          stacks: 7,
        },
        { type: 'shield_broken', targetUid: hearth.uid },
        { type: 'unit_fainted', uid: hearth.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ],
    };

    let dotFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), dotShieldRun, 0, 1_000);
    dotFunnel = observeRunStepForFunnel(dotFunnel, dotShieldRun, prevDotShieldBattle, 2_000);
    expect(
      observeRunStepForFunnel(dotFunnel, prevDotShieldBattle, nextDotShieldBattle, 3_000).milestones
        .first_skill_cast,
      'status_damage blockedByShield > prevShield should record first_skill_cast',
    ).toBeDefined();
  });
});

// =============================================================================
// Part 2F: Adversarial Audit 31a96347 Bucket D1 Regressions (P1-1, P2-2)
// =============================================================================

describe('Adversarial Audit 31a96347 Bucket D1 regressions (P1-1, P2-2)', () => {
  it('[31a96347 P1-1] keeps observeRunStartForFunnel reference-identical with runsObserved === 1 across mid-Run-1 [R] restarts with incremented seeds, then records Run-2 cleanly', () => {
    const run1 = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const started = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run1, 0, 10_000);
    expect(started.runsObserved).toBe(1);
    expect(started.milestones.run1_started?.detail).toBe(`seed:${run1.seed}`);
    expect(started.milestones.second_night_started).toBeUndefined();

    // Two consecutive mid-Run-1 [R] restarts with distinct incremented seeds (metaRunsAttempted === 0, !first_run_ended)
    const restart1 = step(run1, { type: 'restart' }, CONTENT_PACK);
    const restart2 = step(restart1, { type: 'restart' }, CONTENT_PACK);
    expect(restart1.seed).not.toBe(run1.seed);
    expect(restart2.seed).not.toBe(restart1.seed);

    const afterRestart1 = observeRunStartForFunnel(started, restart1, 0, 12_000);
    expect(afterRestart1).toBe(started);
    expect(afterRestart1.runsObserved).toBe(1);
    expect(afterRestart1.milestones.run1_started).toEqual(started.milestones.run1_started);
    expect(afterRestart1.milestones.second_night_started).toBeUndefined();

    const afterRestart2 = observeRunStartForFunnel(afterRestart1, restart2, 0, 14_000);
    expect(afterRestart2).toBe(started);
    expect(afterRestart2.runsObserved).toBe(1);
    expect(afterRestart2.milestones.run1_started).toEqual(started.milestones.run1_started);
    expect(afterRestart2.milestones.second_night_started).toBeUndefined();

    // Edge case: corrupted/manually constructed funnel with run1_started but runsObserved === 0 still heals to 1
    const zeroRunsWithRun1 = {
      ...started,
      runsObserved: 0,
    } as OnboardingFunnelState;
    const healed = observeRunStartForFunnel(zeroRunsWithRun1, restart2, 0, 15_000);
    expect(healed.runsObserved).toBe(1);
    expect(healed.milestones.second_night_started).toBeUndefined();

    // Once Run 1 ends, embarking Run 2 bumps runsObserved to exactly 2 with runNumber: 2 & detail: 'run:2'
    const ended = recordFunnelMilestone(afterRestart2, 'first_run_ended', {
      nowMs: 20_000,
      runNumber: 1,
      floor: 1,
      detail: 'defeat',
    });
    const run2 = createRun(run1.seed + 100, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const afterRun2Start = observeRunStartForFunnel(ended, run2, 1, 25_000);
    expect(afterRun2Start.runsObserved).toBe(2);
    expect(afterRun2Start.milestones.second_night_started).toBeDefined();
    expect(afterRun2Start.milestones.second_night_started?.runNumber).toBe(2);
    expect(afterRun2Start.milestones.second_night_started?.detail).toBe('run:2');
  });

  it('[31a96347 P2-2] blocks omitted-stepInput failed switch_active false positives from non-attack and EOT ally on_turn_end passives (echo_xiao_lull, uni_ink_mist, ember_bath, corrode_seep) while preserving genuine skill casts', () => {
    const failedSwitchCases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: string;
      readonly expectedPassiveEvent: 'status_applied' | 'heal_resolved';
      readonly expectEotAttackSkillId?: string;
    }> = [
      { label: 'echo_xiao_lull', speciesId: 'echo_xiao', expectedPassiveEvent: 'status_applied' },
      { label: 'uni_ink_mist', speciesId: 'seal_ink', expectedPassiveEvent: 'heal_resolved' },
      { label: 'ember_bath', speciesId: 'ember_spring', expectedPassiveEvent: 'heal_resolved' },
      {
        label: 'corrode_seep',
        speciesId: 'corrode_abyss',
        expectedPassiveEvent: 'status_applied',
        expectEotAttackSkillId: 'corrode_seep',
      },
    ];

    const failedSwitchInput: Input = { type: 'switch_active', memberIndex: 1 };

    for (const tc of failedSwitchCases) {
      const run = createRun(20261206, {
        starterParty: [{ speciesId: tc.speciesId }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
      const lead = entered.party.members[0]!;
      const bench = entered.party.members[1]!;
      const baseEnemy = entered.battle!.enemies[0]!;

      // Enemy 1 (spd 99, seal_pin) KOs bench before player's switch_active slot -> switch_active fails silently.
      // Enemy 2 (spd 5, seal_bulwark + seal_flutter) does not hit lead during turn queue; at EOT lead's on_turn_end
      // passive triggers FIRST, then Enemy 2's seal_flutter KOs lead -> gameover!
      const battle: RunState = {
        ...entered,
        party: {
          ...entered.party,
          activeIndex: 0,
          members: [
            { ...lead, hp: 5, maxHp: 50, shield: 0, def: 0, spd: 10, charge: 0 },
            { ...bench, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
          ],
        },
        battle: {
          ...entered.battle!,
          enemies: [
            {
              ...baseEnemy,
              uid: `enemy_sniper_${tc.label}`,
              speciesId: 'seal_stele',
              skillIds: ['seal_pin'],
              row: 'front',
              spd: 99,
              atk: 80,
              shield: tc.expectEotAttackSkillId ? 1 : 0,
              hostility: 30,
            },
            {
              ...baseEnemy,
              uid: `enemy_finisher_${tc.label}`,
              speciesId: 'seal_slip',
              skillIds: ['seal_bulwark', 'seal_flutter'],
              row: 'back',
              spd: 5,
              atk: 120,
              shield: 0,
              hostility: 30,
            },
          ],
        },
      };

      const after = step(battle, failedSwitchInput, CONTENT_PACK);
      expect(after.phase, `${tc.label}: gameover`).toBe('gameover');
      expect(after.battle, `${tc.label}: battle cleared`).toBeNull();
      const benchFaintIdx = after.lastEvents.findIndex(
        (e) => e.type === 'unit_fainted' && e.uid === bench.uid,
      );
      const leadFaintIdx = after.lastEvents.findIndex(
        (e) => e.type === 'unit_fainted' && e.uid === lead.uid,
      );
      expect(benchFaintIdx, `${tc.label}: bench fainted`).toBeGreaterThanOrEqual(0);
      expect(leadFaintIdx, `${tc.label}: lead fainted after bench`).toBeGreaterThan(benchFaintIdx);
      expect(after.lastEvents.some((e) => e.type === 'active_switched')).toBe(false);
      expect(
        after.lastEvents.some((e) => e.type === tc.expectedPassiveEvent),
        `${tc.label}: EOT passive emitted ${tc.expectedPassiveEvent}`,
      ).toBe(true);
      if (tc.expectEotAttackSkillId !== undefined) {
        expect(
          after.lastEvents.some(
            (e) =>
              e.type === 'attack_resolved' &&
              e.actorUid === lead.uid &&
              e.skillId === tc.expectEotAttackSkillId,
          ),
          `${tc.label}: EOT passive attack fired`,
        ).toBe(true);
      }

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, run, battle, 2_000);

      expect(
        observeRunStepForFunnel(funnel, battle, after, 3_000).milestones.first_skill_cast,
        `${tc.label}: failed switch_active without stepInput must NOT record first_skill_cast`,
      ).toBeUndefined();
      expect(
        observeRunStepForFunnel(funnel, battle, after, 3_000, failedSwitchInput).milestones
          .first_skill_cast,
        `${tc.label}: failed switch_active with stepInput must NOT record first_skill_cast`,
      ).toBeUndefined();
    }

    // 3-member bench-promotion variant (echo_xiao_lull + failed switch_active(1) -> bench 2 promoted, phase === 'battle')
    const trioRun = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_xiao' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const trioEntered = stepIntoEncounter(
      trioRun,
      trioRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const trioLead = trioEntered.party.members[0]!;
    const trioBench1 = trioEntered.party.members[1]!;
    const trioBench2 = trioEntered.party.members[2]!;
    const trioBaseEnemy = trioEntered.battle!.enemies[0]!;
    const trioFailedSwitchBattle: RunState = {
      ...trioEntered,
      party: {
        ...trioEntered.party,
        activeIndex: 0,
        members: [
          { ...trioLead, hp: 5, maxHp: 50, shield: 0, def: 0, spd: 10, charge: 0 },
          { ...trioBench1, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 },
          { ...trioBench2, hp: 200, maxHp: 200, shield: 100, def: 10, spd: 5, charge: 0 },
        ],
      },
      battle: {
        ...trioEntered.battle!,
        enemies: [
          {
            ...trioBaseEnemy,
            uid: 'enemy_trio_sniper',
            speciesId: 'seal_stele',
            skillIds: ['seal_pin'],
            row: 'front',
            spd: 99,
            atk: 80,
            hostility: 30,
          },
          {
            ...trioBaseEnemy,
            uid: 'enemy_trio_finisher',
            speciesId: 'corrode_abyss',
            skillIds: ['seal_bulwark', 'corrode_seep'],
            row: 'back',
            spd: 5,
            atk: 40,
            hostility: 30,
          },
        ],
      },
    };
    const afterTrioFailedSwitch = step(trioFailedSwitchBattle, failedSwitchInput, CONTENT_PACK);
    expect(afterTrioFailedSwitch.phase).toBe('battle');
    expect(afterTrioFailedSwitch.party.activeIndex).toBe(2);
    expect(afterTrioFailedSwitch.lastEvents.some((e) => e.type === 'status_applied')).toBe(true);
    let trioFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), trioRun, 0, 1_000);
    trioFunnel = observeRunStepForFunnel(trioFunnel, trioRun, trioFailedSwitchBattle, 2_000);
    expect(
      observeRunStepForFunnel(trioFunnel, trioFailedSwitchBattle, afterTrioFailedSwitch, 3_000)
        .milestones.first_skill_cast,
      'trio echo_xiao_lull bench promotion failed switch_active without stepInput',
    ).toBeUndefined();

    // Positive controls when otherAllyFaintedBeforePrevActive === true (omitted stepInput):
    // (1) Genuine active attack skill (echo_xiao_note) after bench sniper KO -> MUST record first_skill_cast
    const afterTrioActiveAttack = step(
      trioFailedSwitchBattle,
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterTrioActiveAttack.lastEvents.some(
        (e) => e.type === 'unit_fainted' && e.uid === trioBench1.uid,
      ),
    ).toBe(true);
    expect(
      observeRunStepForFunnel(trioFunnel, trioFailedSwitchBattle, afterTrioActiveAttack, 3_000)
        .milestones.first_skill_cast,
      'positive control: active attack with otherAllyFaintedBeforePrevActive without stepInput',
    ).toBeDefined();

    // (2) Genuine cooldown support skill (echo_lullaby) on 3-member party (bench promotion) -> MUST record
    const wellTrioRun = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_well' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const wellTrioEntered = stepIntoEncounter(
      wellTrioRun,
      wellTrioRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const wellLead = wellTrioEntered.party.members[0]!;
    const wellTrioBattle: RunState = {
      ...wellTrioEntered,
      party: {
        ...wellTrioEntered.party,
        activeIndex: 0,
        members: [
          { ...wellLead, hp: 5, maxHp: 50, shield: 0, def: 0, spd: 10, charge: wellLead.maxCharge },
          { ...wellTrioEntered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5 },
          { ...wellTrioEntered.party.members[2]!, hp: 200, maxHp: 200, shield: 100, def: 10, spd: 5 },
        ],
      },
      battle: {
        ...wellTrioEntered.battle!,
        enemies: [
          {
            ...wellTrioEntered.battle!.enemies[0]!,
            uid: 'enemy_well_sniper',
            speciesId: 'seal_stele',
            skillIds: ['seal_pin'],
            row: 'front',
            spd: 99,
            atk: 80,
          },
          {
            ...wellTrioEntered.battle!.enemies[0]!,
            uid: 'enemy_well_finisher',
            speciesId: 'corrode_abyss',
            skillIds: ['seal_bulwark', 'corrode_seep'],
            row: 'back',
            spd: 5,
            atk: 80,
          },
        ],
      },
    };
    const lullabyInput: Input = {
      type: 'use_skill',
      skillIndex: wellLead.skillIds.indexOf('echo_lullaby'),
      targetIndex: 0,
    };
    const afterWellCooldown = step(wellTrioBattle, lullabyInput, CONTENT_PACK);
    expect(afterWellCooldown.phase).toBe('battle');
    expect(afterWellCooldown.battle!.skillCooldowns[`${wellLead.uid}:echo_lullaby`]).toBeGreaterThan(
      0,
    );
    let wellTrioFunnel = observeRunStartForFunnel(
      createEmptyOnboardingFunnel(),
      wellTrioRun,
      0,
      1_000,
    );
    wellTrioFunnel = observeRunStepForFunnel(wellTrioFunnel, wellTrioRun, wellTrioBattle, 2_000);
    expect(
      observeRunStepForFunnel(wellTrioFunnel, wellTrioBattle, afterWellCooldown, 3_000).milestones
        .first_skill_cast,
      'positive control: cooldown support skill with otherAllyFaintedBeforePrevActive without stepInput',
    ).toBeDefined();

    // (3) Genuine charge-spending support skill (ember_hearth_wall) into gameover -> MUST record
    const hearthDuoRun = createRun(20261206, {
      starterParty: [{ speciesId: 'ember_hearth' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const hearthDuoEntered = stepIntoEncounter(
      hearthDuoRun,
      hearthDuoRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const hearthLead = hearthDuoEntered.party.members[0]!;
    const hearthDuoBattle: RunState = {
      ...hearthDuoEntered,
      party: {
        ...hearthDuoEntered.party,
        activeIndex: 0,
        members: [
          { ...hearthLead, hp: 5, maxHp: 50, shield: 0, def: 0, spd: 10, charge: 2 },
          { ...hearthDuoEntered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5 },
        ],
      },
      battle: {
        ...hearthDuoEntered.battle!,
        enemies: [
          {
            ...hearthDuoEntered.battle!.enemies[0]!,
            uid: 'enemy_hearth_sniper',
            speciesId: 'seal_stele',
            skillIds: ['seal_pin'],
            row: 'front',
            spd: 99,
            atk: 80,
          },
          {
            ...hearthDuoEntered.battle!.enemies[0]!,
            uid: 'enemy_hearth_finisher',
            speciesId: 'seal_slip',
            skillIds: ['seal_bulwark', 'seal_flutter'],
            row: 'back',
            spd: 5,
            atk: 200,
          },
        ],
      },
    };
    const hearthWallInput: Input = {
      type: 'use_skill',
      skillIndex: hearthLead.skillIds.indexOf('ember_hearth_wall'),
      targetIndex: 0,
    };
    const afterHearthSpend = step(hearthDuoBattle, hearthWallInput, CONTENT_PACK);
    expect(afterHearthSpend.phase).toBe('gameover');
    expect(afterHearthSpend.party.members[0]!.charge).toBe(0);
    let hearthFunnel = observeRunStartForFunnel(
      createEmptyOnboardingFunnel(),
      hearthDuoRun,
      0,
      1_000,
    );
    hearthFunnel = observeRunStepForFunnel(hearthFunnel, hearthDuoRun, hearthDuoBattle, 2_000);
    expect(
      observeRunStepForFunnel(hearthFunnel, hearthDuoBattle, afterHearthSpend, 3_000).milestones
        .first_skill_cast,
      'positive control: charge-spend support skill with otherAllyFaintedBeforePrevActive without stepInput',
    ).toBeDefined();

    // (4) Ally EOT passive attack must NOT set hasAllyAttackEvent (non-fainting, non-turn-advancing step with 0 damage),
    //     and strictly-on_turn_end ally passive attack sets inPostTurnQueuePhase = true (while echo_discharge does not)
    const eotOnlyNext: RunState = {
      ...hearthDuoBattle,
      tick: hearthDuoBattle.tick + 1,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: hearthLead.uid,
          targetUid: hearthDuoBattle.battle!.enemies[0]!.uid,
          skillId: 'corrode_seep',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(hearthFunnel, hearthDuoBattle, eotOnlyNext, 3_000).milestones
        .first_skill_cast,
      'strictly-EOT ally attack alone with 0 damage and unchanged turn must not set hasAllyAttackEvent',
    ).toBeUndefined();

    // Strictly-on_turn_end ally attack (corrode_seep) marks inPostTurnQueuePhase = true so a subsequent faster-enemy
    // counter KO into gameover is classified as EOT (not pre-turn outspeeding), preserving a solo zero-event cast.
    const soloRun = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_well' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const soloEntered = stepIntoEncounter(
      soloRun,
      soloRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const soloLead = soloEntered.party.members[0]!;
    const soloEnemy = soloEntered.battle!.enemies[0]!;
    const soloPrevBattle: RunState = {
      ...soloEntered,
      party: {
        ...soloEntered.party,
        members: [{ ...soloLead, hp: 5, maxHp: 5, shield: 0, spd: 1, charge: soloLead.maxCharge }],
      },
      battle: {
        ...soloEntered.battle!,
        enemies: [{ ...soloEnemy, spd: 99, atk: 50 }],
      },
    };
    const soloAfterAllyEotCounterKo: RunState = {
      ...soloPrevBattle,
      tick: soloPrevBattle.tick + 1,
      phase: 'gameover',
      battle: null,
      party: {
        ...soloPrevBattle.party,
        members: [{ ...soloPrevBattle.party.members[0]!, hp: 0 }],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: soloLead.uid,
          targetUid: soloEnemy.uid,
          skillId: 'corrode_seep',
          damage: 4,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: soloEnemy.uid,
          targetUid: soloLead.uid,
          skillId: 'counter_strike',
          damage: 5,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: soloLead.uid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    let soloFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), soloRun, 0, 1_000);
    soloFunnel = observeRunStepForFunnel(soloFunnel, soloRun, soloPrevBattle, 2_000);
    expect(
      observeRunStepForFunnel(soloFunnel, soloPrevBattle, soloAfterAllyEotCounterKo, 3_000)
        .milestones.first_skill_cast,
      'strictly-on_turn_end ally passive attack sets inPostTurnQueuePhase = true before enemy counter KO',
    ).toBeDefined();

    // Contrast: mid-turn ally echo_discharge must NOT prematurely set inPostTurnQueuePhase = true, so a faster
    // enemy killing soloLead right after echo_discharge still classifies as outsped rather than EOT.
    const soloAfterMidTurnEchoDischargeKo: RunState = {
      ...soloAfterAllyEotCounterKo,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: soloLead.uid,
          targetUid: soloEnemy.uid,
          skillId: 'echo_discharge',
          damage: 4,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        {
          type: 'attack_resolved',
          actorUid: soloEnemy.uid,
          targetUid: soloLead.uid,
          skillId: 'seal_etch',
          damage: 5,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: soloLead.uid, side: 'player' },
        { type: 'phase_changed', from: 'battle', to: 'gameover' },
      ],
    };
    expect(
      observeRunStepForFunnel(soloFunnel, soloPrevBattle, soloAfterMidTurnEchoDischargeKo, 3_000)
        .milestones.first_skill_cast,
      'mid-turn ally echo_discharge must NOT set inPostTurnQueuePhase = true',
    ).toBeUndefined();
  });

  it('[9bb137f8 P1-2a] ignores corrode_seep pre-attack status_applied(corrode) across safePrev===null, unchanged-turn EOT, and omitted-stepInput bench-promotion paths while preserving active corrode skills', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'corrode_abyss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const lead = entered.party.members[0]!;
    const bench = entered.party.members[1]!;
    const baseEnemy = entered.battle!.enemies[0]!;
    const enemy1 = { ...baseEnemy, uid: 'enemy_corrode_seep_1', spd: 5, hp: 100, maxHp: 100 };
    const enemy2 = { ...baseEnemy, uid: 'enemy_corrode_seep_2', spd: 5, hp: 100, maxHp: 100 };
    const prevBattle: RunState = {
      ...entered,
      party: {
        ...entered.party,
        activeIndex: 0,
        members: [
          { ...lead, hp: 10, maxHp: 50, shield: 0, spd: 10, charge: 2 },
          { ...bench, hp: 50, maxHp: 50, shield: 0, spd: 5, charge: 0 },
        ],
      },
      battle: {
        ...entered.battle!,
        enemies: [enemy1, enemy2],
      },
    };
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, prevBattle, 2_000);

    const multiEnemyCorrodeSeepEvents: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: enemy1.uid, statusId: 'corrode', stacks: 1 },
      { type: 'status_applied', targetUid: enemy2.uid, statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy1.uid,
        skillId: 'corrode_seep',
        damage: 0,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: enemy2.uid,
        skillId: 'corrode_seep',
        damage: 0,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
    ];

    // 1. safePrev === null + explicit use_skill + EOT corrode_seep only -> must NOT record first_skill_cast
    const nullPrevCorrodeSeepNext: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      lastEvents: multiEnemyCorrodeSeepEvents,
    };
    expect(
      observeRunStepForFunnel(funnel, null, nullPrevCorrodeSeepNext, 3_000, {
        type: 'use_skill',
        skillIndex: 0,
      }).milestones.first_skill_cast,
      'safePrev===null with corrode_seep pre-attack status_applied must NOT record first_skill_cast',
    ).toBeUndefined();

    // 2. Non-fainting unchanged-turn step with 0 damage + corrode_seep pre-attack status_applied -> must NOT record first_skill_cast
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nullPrevCorrodeSeepNext, 3_000).milestones
        .first_skill_cast,
      'non-fainting EOT corrode_seep alone (unchanged turn, 0 dmg) must NOT set hasEnemyStatusAppliedEvent',
    ).toBeUndefined();

    // 3. Omitted stepInput + otherAllyFaintedBeforePrevActive === false + bench promotion (phase === 'battle') after corrode_seep + EOT counter KO -> must NOT record first_skill_cast
    const benchPromoCorrodeSeepNext: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      party: {
        ...prevBattle.party,
        activeIndex: 1,
        members: [{ ...prevBattle.party.members[0]!, hp: 0 }, prevBattle.party.members[1]!],
      },
      battle: { ...prevBattle.battle!, turn: prevBattle.battle!.turn + 1 },
      lastEvents: [
        ...multiEnemyCorrodeSeepEvents,
        {
          type: 'attack_resolved',
          actorUid: enemy1.uid,
          targetUid: lead.uid,
          skillId: 'counter_strike',
          damage: 20,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 0,
        },
        { type: 'unit_fainted', uid: lead.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, benchPromoCorrodeSeepNext, 3_000).milestones
        .first_skill_cast,
      'omitted-stepInput corrode_seep + EOT counter KO bench promotion must NOT record first_skill_cast',
    ).toBeUndefined();

    // 4. Positive control: active corrode skill (e.g. full-HP corrode_distill) with safePrev === null AND immediately before EOT corrode_seep -> MUST record first_skill_cast
    const activeCorrodeBeforeSeepNext: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      lastEvents: [
        { type: 'status_applied', targetUid: enemy1.uid, statusId: 'corrode', stacks: 1 },
        { type: 'status_applied', targetUid: enemy2.uid, statusId: 'corrode', stacks: 1 },
        ...multiEnemyCorrodeSeepEvents,
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, null, activeCorrodeBeforeSeepNext, 3_000, {
        type: 'use_skill',
        skillIndex: 0,
      }).milestones.first_skill_cast,
      'active corrode skill immediately before EOT corrode_seep must still record first_skill_cast',
    ).toBeDefined();
  });

  it('[9bb137f8 P1-2b] evaluates bench-charge (b), shield-gain (c), and calm hostility (d) on explicit use_skill even when otherAllyFaintedBeforePrevActive === true, while keeping omitted-stepInput guarded', () => {
    const run = createRun(20261206, {
      starterParty: [
        { speciesId: 'echo_well' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const lead = { ...entered.party.members[0]!, hp: 15, maxHp: 40, shield: 0, spd: 5, charge: 4 };
    const bench1 = { ...entered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, spd: 5, charge: 0 };
    const bench2 = { ...entered.party.members[2]!, hp: 50, maxHp: 50, shield: 0, spd: 5, charge: 1 };
    const bench3 = { ...bench2, uid: `${bench2.uid}_extra`, charge: 1 };
    const baseEnemy = entered.battle!.enemies[0]!;
    const sniper = {
      ...baseEnemy,
      uid: 'enemy_sniper_funnel_p1_2b',
      spd: 99,
      hostility: 30,
    };
    const prevBattle: RunState = {
      ...entered,
      party: {
        ...entered.party,
        activeIndex: 0,
        members: [lead, bench1, bench2, bench3],
      },
      battle: {
        ...entered.battle!,
        enemies: [sniper],
      },
    };
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, prevBattle, 2_000);

    const summonedKillerUid = 'enemy_summoned_funnel_p1_2b';
    const explicitUseSkill: Input = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    const baseEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: sniper.uid,
        targetUid: bench1.uid,
        skillId: 'seal_pin',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: bench1.uid, side: 'player' },
      {
        type: 'attack_resolved',
        actorUid: summonedKillerUid,
        targetUid: lead.uid,
        skillId: 'seal_etch',
        damage: 20,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 0,
      },
      { type: 'unit_fainted', uid: lead.uid, side: 'player' },
      { type: 'active_switched', fromIndex: 0, toIndex: 2 },
    ];

    // Branch (b): surviving non-promoted bench3 gained charge (+1)
    const nextBenchCharge: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      party: {
        ...prevBattle.party,
        activeIndex: 2,
        members: [
          { ...lead, hp: 0 },
          { ...bench1, hp: 0 },
          bench2,
          { ...bench3, charge: bench3.charge + 1 },
        ],
      },
      battle: { ...prevBattle.battle!, turn: prevBattle.battle!.turn + 1 },
      lastEvents: baseEvents,
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextBenchCharge, 3_000, explicitUseSkill)
        .milestones.first_skill_cast,
      'explicit use_skill branch (b) with otherAllyFaintedBeforePrevActive must record first_skill_cast',
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextBenchCharge, 3_000).milestones
        .first_skill_cast,
      'omitted stepInput branch (b) with otherAllyFaintedBeforePrevActive must stay guarded',
    ).toBeUndefined();

    // Branch (c): lead gained shield absorbed before first HP hit
    const nextShieldDelta: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      party: {
        ...prevBattle.party,
        activeIndex: 2,
        members: [{ ...lead, hp: 0, shield: 0 }, { ...bench1, hp: 0 }, bench2, bench3],
      },
      battle: { ...prevBattle.battle!, turn: prevBattle.battle!.turn + 1 },
      lastEvents: [
        baseEvents[0]!,
        baseEvents[1]!,
        {
          type: 'attack_resolved',
          actorUid: summonedKillerUid,
          targetUid: lead.uid,
          skillId: 'seal_etch',
          damage: 15,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 10,
        },
        { type: 'shield_broken', targetUid: lead.uid },
        { type: 'unit_fainted', uid: lead.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 2 },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextShieldDelta, 3_000, explicitUseSkill)
        .milestones.first_skill_cast,
      'explicit use_skill branch (c) with otherAllyFaintedBeforePrevActive must record first_skill_cast',
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextShieldDelta, 3_000).milestones
        .first_skill_cast,
      'omitted stepInput branch (c) with otherAllyFaintedBeforePrevActive must stay guarded',
    ).toBeUndefined();

    // Branch (d): enemy hostility decreased
    const nextCalmDelta: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      party: {
        ...prevBattle.party,
        activeIndex: 2,
        members: [{ ...lead, hp: 0 }, { ...bench1, hp: 0 }, bench2, bench3],
      },
      battle: {
        ...prevBattle.battle!,
        turn: prevBattle.battle!.turn + 1,
        enemies: [{ ...sniper, hostility: 20 }],
      },
      lastEvents: baseEvents,
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextCalmDelta, 3_000, explicitUseSkill)
        .milestones.first_skill_cast,
      'explicit use_skill branch (d) with otherAllyFaintedBeforePrevActive must record first_skill_cast',
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextCalmDelta, 3_000).milestones.first_skill_cast,
      'omitted stepInput branch (d) with otherAllyFaintedBeforePrevActive must stay guarded',
    ).toBeUndefined();
  });

  it('[9bb137f8 E1-R2 P1-1] bounds isCorrodeSeepPreAttackStatus lookahead to O(1) per event (no O(N^2)/O(N^3) blowup on crafted status_applied arrays)', () => {
    const baseRun = createRun(20261215, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const lead = baseRun.party.members[0]!;
    const funnel = createEmptyOnboardingFunnel();

    // (a) 200 distinct enemy status_applied(corrode) events with no trailing corrode_seep:
    //     unbounded O(N^3) loop performs ~1.33M element reads; bounded MAX_CORRODE_SEEP_LOOKAHEAD=16 performs < 35,000.
    const distinctRaw: SimEvent[] = Array.from({ length: 200 }, (_, i) => ({
      type: 'status_applied',
      targetUid: `foe_dos_${i}`,
      statusId: 'corrode',
      stacks: 1,
    }));
    let distinctReads = 0;
    const distinctProxy = new Proxy(distinctRaw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          distinctReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const distinctState: RunState = {
      ...baseRun,
      phase: 'gameover',
      party: { ...baseRun.party, members: [{ ...lead, hp: 0 }, baseRun.party.members[1]!] },
      lastEvents: distinctProxy,
    };
    const distinctRes = observeRunStepForFunnel(funnel, null, distinctState, 4_000, {
      type: 'use_skill',
      skillIndex: 0,
    });
    expect(distinctRes.milestones.first_skill_cast).toBeDefined();
    expect(distinctReads).toBeLessThan(35_000);

    // (b) 1 enemy status_applied(corrode) followed by 199 null entries:
    //     reset scan (200) + main scan (200) + bounded lookahead (16) = 416 reads (unbounded scans 599).
    const sparseRaw: unknown[] = [
      { type: 'status_applied', targetUid: 'foe_sparse_0', statusId: 'corrode', stacks: 1 },
      ...Array.from({ length: 199 }, () => null),
    ];
    let sparseReads = 0;
    const sparseProxy = new Proxy(sparseRaw, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && /^\d+$/.test(prop)) {
          sparseReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const sparseState: RunState = {
      ...distinctState,
      lastEvents: sparseProxy as unknown as readonly SimEvent[],
    };
    const sparseRes = observeRunStepForFunnel(funnel, null, sparseState, 4_000, {
      type: 'use_skill',
      skillIndex: 0,
    });
    expect(sparseRes.milestones.first_skill_cast).toBeDefined();
    expect(sparseReads).toBe(416);
  });

  it('[2e94ad41 P2-1] suppresses post-turn-queue EOT passive status_applied, shield_broken, and echo_discharge weakness_applied from falsely recording first_skill_cast on unchanged-turn non-fainting steps while preserving first_weakness_applied', () => {
    const baseRun = createRun(20261218, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const lead = baseRun.party.members[0]!;
    const enemy1 = {
      uid: 'enemy_eot_p2_1',
      speciesId: 'seal_stele',
      element: 'earth' as const,
      clan: 'seal' as const,
      row: 'front' as const,
      level: 1,
      hp: 80,
      maxHp: 80,
      shield: 10,
      atk: 12,
      def: 8,
      spd: 5,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 20,
      skillIds: ['seal_pin'],
      affixes: [],
      statuses: [],
    };
    const prevBattle: RunState = {
      ...baseRun,
      phase: 'battle',
      battle: {
        turn: 1,
        encounterId: 'enc-2e94ad41-p2-1',
        enemies: [enemy1],
        enemyIntents: [],
        enemyEnrageStacks: 0,
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        skillCooldowns: {},
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: enemy1.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 2500,
          breakdown: { baseBp: 2500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        awaitingAction: 'player',
        isBoss: false,
      },
    };
    const funnel = createEmptyOnboardingFunnel();

    // (a) EOT echo_wind (damage: 0 blocked by shield) -> trailing status_applied(echo) on same turn
    const nextEchoWind: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: lead.uid,
          targetUid: enemy1.uid,
          skillId: 'echo_wind',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 8,
        },
        {
          type: 'status_applied',
          targetUid: enemy1.uid,
          statusId: 'echo',
          stacks: 1,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, nextEchoWind, 3_000).milestones.first_skill_cast,
      'EOT echo_wind -> status_applied(echo) on unchanged turn must NOT record first_skill_cast',
    ).toBeUndefined();

    // (b) EOT seal_flutter -> trailing shield_broken + weakness_applied on same turn:
    //     must NOT record first_skill_cast, MUST still record first_weakness_applied!
    const nextSealFlutterBreak: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: lead.uid,
          targetUid: enemy1.uid,
          skillId: 'seal_flutter',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 10,
        },
        {
          type: 'shield_broken',
          targetUid: enemy1.uid,
        },
        {
          type: 'weakness_applied',
          targetUid: enemy1.uid,
          stacks: 1,
          totalWeakness: 1,
        },
      ],
    };
    const resSealFlutter = observeRunStepForFunnel(funnel, prevBattle, nextSealFlutterBreak, 3_000);
    expect(
      resSealFlutter.milestones.first_skill_cast,
      'EOT seal_flutter -> shield_broken/weakness_applied must NOT record first_skill_cast',
    ).toBeUndefined();
    expect(
      resSealFlutter.milestones.first_weakness_applied,
      'EOT shield-break weakness_applied must still record first_weakness_applied',
    ).toBeDefined();

    // (c) echo_discharge breaking enemy shield -> trailing shield_broken + weakness_applied on same target:
    //     must NOT record first_skill_cast, MUST still record first_weakness_applied!
    const nextEchoDischargeBreak: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: lead.uid,
          targetUid: enemy1.uid,
          skillId: 'echo_discharge',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 10,
        },
        {
          type: 'shield_broken',
          targetUid: enemy1.uid,
        },
        {
          type: 'weakness_applied',
          targetUid: enemy1.uid,
          stacks: 1,
          totalWeakness: 1,
        },
      ],
    };
    const resEchoDischarge = observeRunStepForFunnel(
      funnel,
      prevBattle,
      nextEchoDischargeBreak,
      3_000,
    );
    expect(
      resEchoDischarge.milestones.first_skill_cast,
      'echo_discharge shield_broken/weakness_applied on same target must NOT record first_skill_cast',
    ).toBeUndefined();
    expect(
      resEchoDischarge.milestones.first_weakness_applied,
      'echo_discharge shield-break weakness_applied must still record first_weakness_applied',
    ).toBeDefined();
  });

  it('[860338e7 P1-2a] gates hasAllyHealEvent behind !inPostTurnQueuePhase so EOT heal after status_damage never falsely records first_skill_cast', () => {
    const baseRun = createRun(20261220, {
      starterParty: [{ speciesId: 'seal_ink' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(
      baseRun,
      baseRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const inkLead = { ...entered.party.members[0]!, hp: 40, maxHp: 90, shield: 0 };
    const plainLead = {
      ...entered.party.members[1]!,
      hp: 40,
      maxHp: 90,
      shield: 0,
      skillIds: ['corrode_spore'],
    };
    const prevBattle: RunState = {
      ...entered,
      party: { ...entered.party, activeIndex: 0, members: [inkLead, plainLead] },
    };
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), baseRun, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, baseRun, prevBattle, 2_000);

    // (a) Ally takes EOT corrode status_damage (non-fainting), then uni_ink_mist heals on unchanged turn
    const postCorrodeEotHeal: RunState = {
      ...prevBattle,
      tick: prevBattle.tick + 1,
      party: {
        ...prevBattle.party,
        members: [{ ...inkLead, hp: 43 }, plainLead],
      },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: inkLead.uid,
          statusId: 'corrode',
          damage: 3,
          blockedByShield: 0,
          remainingHp: 37,
          stacks: 1,
        },
        {
          type: 'heal_resolved',
          actorUid: inkLead.uid,
          targetUid: inkLead.uid,
          amount: 6,
          resultingHp: 43,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevBattle, postCorrodeEotHeal, 3_000).milestones
        .first_skill_cast,
      'omitted stepInput: EOT heal_resolved after corrode status_damage must NOT record first_skill_cast',
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(funnel, prevBattle, postCorrodeEotHeal, 3_000, {
        type: 'use_skill',
        skillIndex: 0,
      }).milestones.first_skill_cast,
      'explicit use_skill unchanged turn: EOT heal_resolved after corrode status_damage must NOT record first_skill_cast',
    ).toBeUndefined();

    // (b) Even for a unit WITHOUT uni_ink_mist/ember_bath, heal_resolved AFTER status_damage (inPostTurnQueuePhase) must NOT set hasAllyHealEvent
    const prevPlainBattle: RunState = {
      ...prevBattle,
      party: { ...prevBattle.party, activeIndex: 1, members: [inkLead, plainLead] },
    };
    const postCorrodePlainHeal: RunState = {
      ...prevPlainBattle,
      tick: prevPlainBattle.tick + 1,
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: plainLead.uid,
          statusId: 'corrode',
          damage: 3,
          blockedByShield: 0,
          remainingHp: 37,
          stacks: 1,
        },
        {
          type: 'heal_resolved',
          actorUid: plainLead.uid,
          targetUid: plainLead.uid,
          amount: 12,
          resultingHp: 49,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevPlainBattle, postCorrodePlainHeal, 3_000).milestones
        .first_skill_cast,
      'any post-turn-queue heal_resolved after status_damage must be gated by !inPostTurnQueuePhase',
    ).toBeUndefined();

    // (c) Positive control: pre-EOT active heal_resolved BEFORE status_damage MUST still record first_skill_cast
    const preCorrodeActiveHeal: RunState = {
      ...prevPlainBattle,
      tick: prevPlainBattle.tick + 1,
      lastEvents: [
        {
          type: 'heal_resolved',
          actorUid: plainLead.uid,
          targetUid: plainLead.uid,
          amount: 12,
          resultingHp: 52,
        },
        {
          type: 'status_damage',
          targetUid: plainLead.uid,
          statusId: 'corrode',
          damage: 3,
          blockedByShield: 0,
          remainingHp: 49,
          stacks: 1,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevPlainBattle, preCorrodeActiveHeal, 3_000).milestones
        .first_skill_cast,
      'pre-EOT active heal_resolved before status_damage MUST record first_skill_cast',
    ).toBeDefined();
  });

  it('[860338e7 P1-2b] blocks non-attack on_turn_end passive false positives (seal_rebound, echo_xiao_lull, uni_ink_mist, ember_bath) while preserving genuine active skills', () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly speciesId: string;
      readonly makeEotEvents: (leadUid: string, enemyUid: string) => readonly SimEvent[];
      readonly leadShieldDelta?: number;
      readonly enemyHostilityDelta?: number;
    }> = [
      {
        label: 'seal_rebound',
        speciesId: 'seal_stele',
        makeEotEvents: (_leadUid, enemyUid) => [
          { type: 'status_applied', targetUid: enemyUid, statusId: 'seal', stacks: 1 },
        ],
        leadShieldDelta: 10,
      },
      {
        label: 'echo_xiao_lull',
        speciesId: 'echo_xiao',
        makeEotEvents: (_leadUid, enemyUid) => [
          { type: 'status_applied', targetUid: enemyUid, statusId: 'echo', stacks: 1 },
        ],
        enemyHostilityDelta: -6,
      },
      {
        label: 'uni_ink_mist',
        speciesId: 'seal_ink',
        makeEotEvents: (leadUid) => [
          {
            type: 'heal_resolved',
            actorUid: leadUid,
            targetUid: leadUid,
            amount: 6,
            resultingHp: 46,
          },
        ],
        enemyHostilityDelta: -6,
      },
      {
        label: 'ember_bath',
        speciesId: 'ember_spring',
        makeEotEvents: (leadUid) => [
          {
            type: 'heal_resolved',
            actorUid: leadUid,
            targetUid: leadUid,
            amount: 3,
            resultingHp: 43,
          },
          { type: 'status_applied', targetUid: leadUid, statusId: 'ember', stacks: 1 },
        ],
        enemyHostilityDelta: -4,
      },
    ];

    for (const tc of cases) {
      const run = createRun(20261221, {
        starterParty: [{ speciesId: tc.speciesId }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
      const lead = { ...entered.party.members[0]!, hp: 40, maxHp: 90, shield: 0, charge: 1, spd: 10 };
      const bench = { ...entered.party.members[1]!, hp: 60, maxHp: 60, shield: 0, charge: 0, spd: 5 };
      const enemy = { ...entered.battle!.enemies[0]!, uid: `foe_${tc.label}`, hostility: 30, spd: 5 };
      const prevBattle: RunState = {
        ...entered,
        party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
        battle: { ...entered.battle!, enemies: [enemy] },
      };
      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, run, prevBattle, 2_000);

      const eotEvents = tc.makeEotEvents(lead.uid, enemy.uid);

      // (1) Unchanged-turn surviving EOT-only events (no preceding status_damage) -> must NOT record first_skill_cast
      const unchangedTurnNext: RunState = {
        ...prevBattle,
        tick: prevBattle.tick + 1,
        party: {
          ...prevBattle.party,
          members: [
            { ...lead, shield: lead.shield + (tc.leadShieldDelta ?? 0) },
            bench,
          ],
        },
        battle: {
          ...prevBattle.battle!,
          enemies: [
            { ...enemy, hostility: enemy.hostility + (tc.enemyHostilityDelta ?? 0) },
          ],
        },
        lastEvents: eotEvents,
      };
      expect(
        observeRunStepForFunnel(funnel, prevBattle, unchangedTurnNext, 3_000).milestones
          .first_skill_cast,
        `${tc.label}: unchanged-turn EOT-only (omitted stepInput) must NOT record first_skill_cast`,
      ).toBeUndefined();
      expect(
        observeRunStepForFunnel(funnel, null, unchangedTurnNext, 3_000, {
          type: 'use_skill',
          skillIndex: 0,
        }).milestones.first_skill_cast,
        `${tc.label}: safePrev===null EOT-only must NOT record first_skill_cast`,
      ).toBeUndefined();

      // (2) Omitted stepInput + bench promotion after EOT passive + EOT counter KO (otherAllyFaintedBeforePrevActive === false) -> must NOT record first_skill_cast
      const eotBenchPromoNext: RunState = {
        ...prevBattle,
        tick: prevBattle.tick + 1,
        party: {
          ...prevBattle.party,
          activeIndex: 1,
          members: [{ ...lead, hp: 0, shield: 0 }, bench],
        },
        battle: {
          ...prevBattle.battle!,
          turn: prevBattle.battle!.turn + 1,
          enemies: [
            { ...enemy, hostility: enemy.hostility + (tc.enemyHostilityDelta ?? 0) },
          ],
        },
        lastEvents: [
          ...eotEvents,
          {
            type: 'attack_resolved',
            actorUid: enemy.uid,
            targetUid: lead.uid,
            skillId: 'seal_flutter',
            damage: 46,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: tc.leadShieldDelta ?? 0,
          },
          ...(tc.leadShieldDelta ? [{ type: 'shield_broken' as const, targetUid: lead.uid }] : []),
          { type: 'unit_fainted', uid: lead.uid, side: 'player' },
          { type: 'active_switched', fromIndex: 0, toIndex: 1 },
        ],
      };
      expect(
        observeRunStepForFunnel(funnel, prevBattle, eotBenchPromoNext, 3_000).milestones
          .first_skill_cast,
        `${tc.label}: omitted-stepInput EOT passive + EOT KO bench promotion must NOT record first_skill_cast`,
      ).toBeUndefined();
    }

    // (3) Positive controls: zero-damage active status skill & zero-cost active heal skill on units WITHOUT those passives MUST record first_skill_cast
    const plainRun = createRun(20261221, {
      starterParty: [{ speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const plainEntered = stepIntoEncounter(
      plainRun,
      plainRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const plainLead = { ...plainEntered.party.members[0]!, hp: 30, maxHp: 80 };
    const plainEnemy = { ...plainEntered.battle!.enemies[0]!, uid: 'foe_plain_pos' };
    const plainBattle: RunState = {
      ...plainEntered,
      party: { ...plainEntered.party, activeIndex: 0, members: [plainLead, plainEntered.party.members[1]!] },
      battle: { ...plainEntered.battle!, enemies: [plainEnemy] },
    };
    let plainFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), plainRun, 0, 1_000);
    plainFunnel = observeRunStepForFunnel(plainFunnel, plainRun, plainBattle, 2_000);

    for (const statusId of ['seal', 'echo'] as const) {
      const zeroDmgStatusNext: RunState = {
        ...plainBattle,
        tick: plainBattle.tick + 1,
        lastEvents: [{ type: 'status_applied', targetUid: plainEnemy.uid, statusId, stacks: 1 }],
      };
      expect(
        observeRunStepForFunnel(plainFunnel, plainBattle, zeroDmgStatusNext, 3_000).milestones
          .first_skill_cast,
        `zero-damage active status (${statusId}) on unit without EOT passive MUST record first_skill_cast`,
      ).toBeDefined();
    }

    const zeroCostHealNext: RunState = {
      ...plainBattle,
      tick: plainBattle.tick + 1,
      lastEvents: [
        {
          type: 'heal_resolved',
          actorUid: plainLead.uid,
          targetUid: plainLead.uid,
          amount: 3,
          resultingHp: 33,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(plainFunnel, plainBattle, zeroCostHealNext, 3_000).milestones
        .first_skill_cast,
      'zero-cost active heal (amount 3) on unit without EOT heal passive MUST record first_skill_cast',
    ).toBeDefined();
  });

  it('[860338e7 P1-2c] does not swallow active corrode status_applied capping an enemy at 99 stacks before EOT corrode_seep', () => {
    const run = createRun(20261222, {
      starterParty: [{ speciesId: 'corrode_abyss' }, { speciesId: 'ember_candle' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const lead = { ...entered.party.members[0]!, hp: 50, maxHp: 50, shield: 0, spd: 10, charge: 1 };
    const bench = { ...entered.party.members[1]!, hp: 50, maxHp: 50, shield: 0, spd: 5, charge: 0 };
    const baseEnemy = entered.battle!.enemies[0]!;
    const cappedEnemy = {
      ...baseEnemy,
      uid: 'enemy_corrode_98',
      hp: 100,
      maxHp: 100,
      statuses: [{ id: 'corrode', stacks: 98, duration: 0 }],
    };
    const lowEnemy = {
      ...baseEnemy,
      uid: 'enemy_corrode_5',
      hp: 100,
      maxHp: 100,
      statuses: [{ id: 'corrode', stacks: 5, duration: 0 }],
    };

    // (1) Enemy starts at 98 corrode stacks: active skill pushes 98 -> 99 (stacks: 1),
    //     then EOT corrode_seep adds 0 stacks (suppressed by 99 cap) and emits attack_resolved(corrode_seep).
    const prevCappedBattle: RunState = {
      ...entered,
      party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
      battle: { ...entered.battle!, enemies: [cappedEnemy] },
    };
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, prevCappedBattle, 2_000);

    const cappedEvents: readonly SimEvent[] = [
      { type: 'status_applied', targetUid: cappedEnemy.uid, statusId: 'corrode', stacks: 1 },
      {
        type: 'attack_resolved',
        actorUid: lead.uid,
        targetUid: cappedEnemy.uid,
        skillId: 'corrode_seep',
        damage: 0,
        relation: 'neutral',
        isCrit: false,
        blockedByShield: 4,
      },
    ];
    const nextCappedUnchanged: RunState = {
      ...prevCappedBattle,
      tick: prevCappedBattle.tick + 1,
      lastEvents: cappedEvents,
    };
    // [860338e7 G2-R2 P1-2] Omitted stepInput with zero active state delta is indistinguishable from failed switch_active at 98 corrode -> MUST NOT falsely record first_skill_cast!
    expect(
      observeRunStepForFunnel(funnel, prevCappedBattle, nextCappedUnchanged, 3_000).milestones
        .first_skill_cast,
      '98->99 corrode status_applied before corrode_seep with zero state delta & omitted stepInput MUST NOT falsely record first_skill_cast',
    ).toBeUndefined();
    // Explicit use_skill OR real cooldown/shield state delta MUST record first_skill_cast
    expect(
      observeRunStepForFunnel(funnel, prevCappedBattle, nextCappedUnchanged, 3_000, {
        type: 'use_skill',
        skillIndex: 0,
      }).milestones.first_skill_cast,
      '98->99 capped corrode status_applied before corrode_seep MUST NOT be swallowed (explicit use_skill)',
    ).toBeDefined();
    const nextCappedWithCooldown: RunState = {
      ...nextCappedUnchanged,
      battle: {
        ...prevCappedBattle.battle!,
        skillCooldowns: { [`${lead.uid}:corrode_distill`]: 2 },
      },
    };
    expect(
      observeRunStepForFunnel(funnel, prevCappedBattle, nextCappedWithCooldown, 3_000).milestones
        .first_skill_cast,
      '98->99 capped corrode with real active skill cooldown delta MUST record first_skill_cast (omitted stepInput)',
    ).toBeDefined();

    // (2) Multi-stack active corrode (stacks: 2, 97->99 or 5->7) before corrode_seep MUST NOT be swallowed
    const prevLowBattle: RunState = {
      ...entered,
      party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
      battle: { ...entered.battle!, enemies: [lowEnemy] },
    };
    const multiStackActiveNext: RunState = {
      ...prevLowBattle,
      tick: prevLowBattle.tick + 1,
      lastEvents: [
        { type: 'status_applied', targetUid: lowEnemy.uid, statusId: 'corrode', stacks: 2 },
        {
          type: 'attack_resolved',
          actorUid: lead.uid,
          targetUid: lowEnemy.uid,
          skillId: 'corrode_seep',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 4,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevLowBattle, multiStackActiveNext, 3_000).milestones
        .first_skill_cast,
      '2-stack corrode status_applied cannot be corrode_seep and MUST record first_skill_cast',
    ).toBeDefined();

    // (3) Negative contrast: uncapped enemy (prevCorrode = 5, 5 + 1 < 99) -> corrode_seep pre-attack status is STILL filtered
    const uncappedSeepOnlyNext: RunState = {
      ...prevLowBattle,
      tick: prevLowBattle.tick + 1,
      lastEvents: [
        { type: 'status_applied', targetUid: lowEnemy.uid, statusId: 'corrode', stacks: 1 },
        {
          type: 'attack_resolved',
          actorUid: lead.uid,
          targetUid: lowEnemy.uid,
          skillId: 'corrode_seep',
          damage: 0,
          relation: 'neutral',
          isCrit: false,
          blockedByShield: 4,
        },
      ],
    };
    expect(
      observeRunStepForFunnel(funnel, prevLowBattle, uncappedSeepOnlyNext, 3_000).milestones
        .first_skill_cast,
      'uncapped 5->6 corrode_seep pre-attack status MUST still be filtered',
    ).toBeUndefined();
  });

  it('[860338e7 P2-2] verifies real createRun + step() combat turns for seal_stele (seal_rebound), seal_ink (uni_ink_mist), and corrode_abyss (corrode_seep at 98->99 corrode)', () => {
    const failedSwitchInput: Input = { type: 'switch_active', memberIndex: 1 };

    // (1) Real step(): seal_stele (seal_rebound) surviving a silently-failed switch_active (bench KO'd by faster seal_pin sniper)
    const steleRun = createRun(20261223, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const steleEntered = stepIntoEncounter(
      steleRun,
      steleRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const steleLead = { ...steleEntered.party.members[0]!, hp: 80, maxHp: 104, shield: 0, spd: 8, charge: 0 };
    const steleBench = { ...steleEntered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 };
    const steleSniper = {
      ...steleEntered.battle!.enemies[0]!,
      uid: 'enemy_real_stele_sniper',
      speciesId: 'seal_stele',
      skillIds: ['seal_pin'],
      row: 'front' as const,
      hp: 150,
      maxHp: 150,
      spd: 99,
      atk: 80,
      shield: 0,
      hostility: 30,
      statuses: [],
    };
    const steleBattle: RunState = {
      ...steleEntered,
      party: { ...steleEntered.party, activeIndex: 0, members: [steleLead, steleBench] },
      battle: { ...steleEntered.battle!, enemies: [steleSniper] },
    };
    const afterSteleFailedSwitch = step(steleBattle, failedSwitchInput, CONTENT_PACK);
    expect(afterSteleFailedSwitch.phase).toBe('battle');
    expect(afterSteleFailedSwitch.party.members[0]!.hp).toBeGreaterThan(0);
    expect(afterSteleFailedSwitch.party.members[1]!.hp).toBe(0);
    expect(afterSteleFailedSwitch.lastEvents.some((e) => e.type === 'active_switched')).toBe(false);
    expect(
      afterSteleFailedSwitch.lastEvents.some(
        (e) =>
          e.type === 'status_applied' &&
          e.targetUid === steleSniper.uid &&
          e.statusId === 'seal' &&
          e.stacks === 1,
      ),
      'real step() must fire seal_rebound status_applied(seal, 1)',
    ).toBe(true);

    let steleFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), steleRun, 0, 1_000);
    steleFunnel = observeRunStepForFunnel(steleFunnel, steleRun, steleBattle, 2_000);
    expect(
      observeRunStepForFunnel(steleFunnel, steleBattle, afterSteleFailedSwitch, 3_000).milestones
        .first_skill_cast,
      'real step() surviving seal_stele failed switch_active (omitted stepInput) must NOT record first_skill_cast',
    ).toBeUndefined();
    expect(
      observeRunStepForFunnel(
        steleFunnel,
        steleBattle,
        afterSteleFailedSwitch,
        3_000,
        failedSwitchInput,
      ).milestones.first_skill_cast,
      'real step() surviving seal_stele failed switch_active (explicit switch_active) must NOT record first_skill_cast',
    ).toBeUndefined();

    // Positive real step() control: seal_stele casts seal_bulwark (zero-damage cooldown skill) in the exact same battle
    const bulwarkIdx = steleLead.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const bulwarkInput: Input = { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 };
    const afterSteleBulwark = step(steleBattle, bulwarkInput, CONTENT_PACK);
    expect(
      observeRunStepForFunnel(steleFunnel, steleBattle, afterSteleBulwark, 3_000).milestones
        .first_skill_cast,
      'real step() seal_stele casting seal_bulwark (omitted stepInput) MUST record first_skill_cast',
    ).toBeDefined();
    expect(
      observeRunStepForFunnel(steleFunnel, steleBattle, afterSteleBulwark, 3_000, bulwarkInput)
        .milestones.first_skill_cast,
      'real step() seal_stele casting seal_bulwark (explicit use_skill) MUST record first_skill_cast',
    ).toBeDefined();

    // (2) Real step(): seal_ink (uni_ink_mist) surviving failed switch_active BOTH with corrode DoT (P1-2a) and without corrode DoT (P1-2b)
    for (const withCorrode of [true, false] as const) {
      const inkRun = createRun(20261224, {
        starterParty: [{ speciesId: 'seal_ink' }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const inkEntered = stepIntoEncounter(
        inkRun,
        inkRun.dungeon.encounters.find((e) => !e.resolved)!,
      );
      const inkLead = {
        ...inkEntered.party.members[0]!,
        hp: 40,
        maxHp: 90,
        shield: 0,
        spd: 10,
        charge: 1,
        statuses: withCorrode ? [{ id: 'corrode', stacks: 2, duration: 0 }] : [],
      };
      const inkBench = {
        ...inkEntered.party.members[1]!,
        hp: 1,
        maxHp: 40,
        shield: 0,
        def: 0,
        spd: 5,
        charge: 0,
      };
      const inkSniper = {
        ...inkEntered.battle!.enemies[0]!,
        uid: `enemy_real_ink_${withCorrode ? 'corrode' : 'clean'}`,
        speciesId: 'seal_stele',
        skillIds: ['seal_pin'],
        row: 'front' as const,
        hp: 150,
        maxHp: 150,
        spd: 99,
        atk: 80,
        shield: 0,
        hostility: 30,
        statuses: [],
      };
      const inkBattle: RunState = {
        ...inkEntered,
        party: { ...inkEntered.party, activeIndex: 0, members: [inkLead, inkBench] },
        battle: { ...inkEntered.battle!, enemies: [inkSniper] },
      };
      const afterInkFailedSwitch = step(inkBattle, failedSwitchInput, CONTENT_PACK);
      expect(afterInkFailedSwitch.phase).toBe('battle');
      expect(afterInkFailedSwitch.party.members[0]!.hp).toBeGreaterThan(0);
      expect(
        afterInkFailedSwitch.lastEvents.some(
          (e) => e.type === 'heal_resolved' && e.actorUid === inkLead.uid,
        ),
        `seal_ink (corrode=${String(withCorrode)}): real step() must fire uni_ink_mist heal_resolved`,
      ).toBe(true);
      if (withCorrode) {
        expect(
          afterInkFailedSwitch.lastEvents.some(
            (e) => e.type === 'status_damage' && e.targetUid === inkLead.uid && e.statusId === 'corrode',
          ),
          'seal_ink with corrode must emit status_damage before uni_ink_mist',
        ).toBe(true);
      }

      let inkFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), inkRun, 0, 1_000);
      inkFunnel = observeRunStepForFunnel(inkFunnel, inkRun, inkBattle, 2_000);
      expect(
        observeRunStepForFunnel(inkFunnel, inkBattle, afterInkFailedSwitch, 3_000).milestones
          .first_skill_cast,
        `seal_ink (corrode=${String(withCorrode)}): real step() failed switch_active (omitted stepInput) must NOT record first_skill_cast`,
      ).toBeUndefined();

      // Positive real step() control: seal_ink casts seal_scroll (zero-damage heal + seal + charge spend)
      const scrollIdx = inkLead.skillIds.indexOf('seal_scroll');
      expect(scrollIdx).toBeGreaterThanOrEqual(0);
      const scrollInput: Input = { type: 'use_skill', skillIndex: scrollIdx, targetIndex: 0 };
      const afterInkScroll = step(inkBattle, scrollInput, CONTENT_PACK);
      expect(
        observeRunStepForFunnel(inkFunnel, inkBattle, afterInkScroll, 3_000).milestones
          .first_skill_cast,
        `seal_ink (corrode=${String(withCorrode)}): real step() seal_scroll MUST record first_skill_cast`,
      ).toBeDefined();
    }

    // (3) Real step(): corrode_abyss (corrode_seep) with enemy at 98 -> 99 max corrode stacks!
    const abyssRun = createRun(20261225, {
      starterParty: [{ speciesId: 'corrode_abyss' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const abyssEntered = stepIntoEncounter(
      abyssRun,
      abyssRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const abyssLead = {
      ...abyssEntered.party.members[0]!,
      hp: 100,
      maxHp: 100,
      shield: 0,
      spd: 16,
      charge: 1,
      skillIds: ['corrode_distill', 'corrode_spore', 'corrode_seep'],
      statuses: [],
    };
    const abyssBench = {
      ...abyssEntered.party.members[1]!,
      hp: 1,
      maxHp: 40,
      shield: 0,
      def: 0,
      spd: 5,
      charge: 0,
    };
    const abyssEnemy98 = {
      ...abyssEntered.battle!.enemies[0]!,
      uid: 'enemy_real_corrode_98',
      speciesId: 'echo_well',
      skillIds: ['echo_lullaby'],
      row: 'front' as const,
      hp: 500,
      maxHp: 500,
      shield: 50,
      spd: 5,
      atk: 10,
      hostility: 30,
      statuses: [{ id: 'corrode', stacks: 98, duration: 0 }],
    };
    const abyssBattle98: RunState = {
      ...abyssEntered,
      party: { ...abyssEntered.party, activeIndex: 0, members: [abyssLead, abyssBench] },
      battle: { ...abyssEntered.battle!, enemies: [abyssEnemy98] },
    };
    const distillInput: Input = { type: 'use_skill', skillIndex: 0, targetIndex: 0 };
    const afterAbyss98 = step(abyssBattle98, distillInput, CONTENT_PACK);
    expect(afterAbyss98.phase).toBe('battle');
    // Verify real step() emitted EXACTLY ONE status_applied(corrode, 1) (98 -> 99) immediately before attack_resolved(corrode_seep)
    const corrodeAppliedEvents = afterAbyss98.lastEvents.filter(
      (e) => e.type === 'status_applied' && e.targetUid === abyssEnemy98.uid && e.statusId === 'corrode',
    );
    expect(corrodeAppliedEvents).toHaveLength(1);
    const statusIdx = afterAbyss98.lastEvents.indexOf(corrodeAppliedEvents[0]!);
    const seepIdx = afterAbyss98.lastEvents.findIndex(
      (e) => e.type === 'attack_resolved' && e.actorUid === abyssLead.uid && e.skillId === 'corrode_seep',
    );
    expect(seepIdx).toBe(statusIdx + 1);

    let abyssFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), abyssRun, 0, 1_000);
    abyssFunnel = observeRunStepForFunnel(abyssFunnel, abyssRun, abyssBattle98, 2_000);
    expect(
      observeRunStepForFunnel(abyssFunnel, abyssBattle98, afterAbyss98, 3_000).milestones
        .first_skill_cast,
      'real step() corrode_abyss 98->99 corrode_distill + corrode_seep MUST record first_skill_cast',
    ).toBeDefined();

    // [860338e7 G2-R2 P1-2] Real step() failed switch_active at 98 corrode (corrode_abyss + 1-HP bench killed by fast enemy -> EOT corrode_seep pushes 98 -> 99) MUST NOT falsely record first_skill_cast!
    const fastSwitchEnemy98 = {
      ...abyssEnemy98,
      uid: 'enemy_fast_switch_98',
      speciesId: 'seal_stele',
      skillIds: ['seal_pin'],
      spd: 30,
      atk: 50,
      statuses: [{ id: 'corrode', stacks: 98, duration: 0 }],
    };
    const abyssFailedSwitch98State: RunState = {
      ...abyssBattle98,
      battle: { ...abyssBattle98.battle!, enemies: [fastSwitchEnemy98] },
    };
    const afterFailedSwitch98 = step(
      abyssFailedSwitch98State,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterFailedSwitch98.phase).toBe('battle');
    expect(
      afterFailedSwitch98.lastEvents.some(
        (e) => e.type === 'attack_resolved' && e.actorUid === abyssLead.uid && e.skillId === 'corrode_seep',
      ),
      'real step() failed switch_active at 98 corrode must fire EOT corrode_seep',
    ).toBe(true);
    let abyssSwitchFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), abyssRun, 0, 1_000);
    abyssSwitchFunnel = observeRunStepForFunnel(abyssSwitchFunnel, abyssRun, abyssFailedSwitch98State, 2_000);
    expect(
      observeRunStepForFunnel(abyssSwitchFunnel, abyssFailedSwitch98State, afterFailedSwitch98, 3_000).milestones
        .first_skill_cast,
      '[860338e7 G2-R2 P1-2] real step() failed switch_active at 98 corrode MUST NOT record first_skill_cast (omitted stepInput)',
    ).toBeUndefined();

    // [860338e7 G2-R2 P1-1] Real step() with clan status-bonus relics (relic_corrode_censer +1, relic_seal_shackle +1, relic_bone_flute +2) MUST still filter EOT passives!
    const relicBonusCases: ReadonlyArray<{
      readonly label: string;
      readonly relicId: string;
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly expectedStacks: number;
      readonly leadSpeciesId: string;
      readonly leadSkillIds: readonly string[];
      readonly enemySpeciesId: string;
    }> = [
      {
        label: 'relic_corrode_censer + corrode_seep (stacks: 2)',
        relicId: 'relic_corrode_censer',
        statusId: 'corrode',
        expectedStacks: 2,
        leadSpeciesId: 'corrode_abyss',
        leadSkillIds: ['corrode_distill', 'corrode_spore', 'corrode_seep'],
        enemySpeciesId: 'seal_stele',
      },
      {
        label: 'relic_seal_shackle + seal_rebound (stacks: 2)',
        relicId: 'relic_seal_shackle',
        statusId: 'seal',
        expectedStacks: 2,
        leadSpeciesId: 'seal_stele',
        leadSkillIds: ['seal_pin', 'seal_bulwark', 'seal_rebound'],
        enemySpeciesId: 'seal_stele',
      },
      {
        label: 'relic_bone_flute + echo_xiao_lull (stacks: 3)',
        relicId: 'relic_bone_flute',
        statusId: 'echo',
        expectedStacks: 3,
        leadSpeciesId: 'echo_xiao',
        leadSkillIds: ['echo_strike', 'echo_lullaby', 'echo_xiao_lull'],
        enemySpeciesId: 'seal_stele',
      },
    ];
    for (const rc of relicBonusCases) {
      const rRun = createRun(20261229, {
        starterParty: [{ speciesId: rc.leadSpeciesId }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const rEntered = stepIntoEncounter(rRun, rRun.dungeon.encounters.find((e) => !e.resolved)!);
      const rLead = {
        ...rEntered.party.members[0]!,
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 5,
        charge: 0,
        skillIds: [...rc.leadSkillIds],
        statuses: [],
      };
      const rBench = { ...rEntered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 };
      const rEnemy = {
        ...rEntered.battle!.enemies[0]!,
        uid: `enemy_relic_${rc.relicId}`,
        speciesId: rc.enemySpeciesId,
        skillIds: ['seal_pin'],
        row: 'front' as const,
        hp: 500,
        maxHp: 500,
        shield: 50,
        spd: 30,
        atk: 50,
        hostility: 30,
        statuses: [],
      };
      const rState: RunState = {
        ...rEntered,
        relics: [{ id: rc.relicId, active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
        party: { ...rEntered.party, activeIndex: 0, members: [rLead, rBench] },
        battle: { ...rEntered.battle!, enemies: [rEnemy] },
      };
      const rAfter = step(rState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
      expect(
        rAfter.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === rEnemy.uid &&
            e.statusId === rc.statusId &&
            e.stacks === rc.expectedStacks,
        ),
        `${rc.label}: real step() must emit status_applied(${rc.statusId}, stacks=${rc.expectedStacks})`,
      ).toBe(true);
      let rFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), rRun, 0, 1_000);
      rFunnel = observeRunStepForFunnel(rFunnel, rRun, rState, 2_000);
      expect(
        observeRunStepForFunnel(rFunnel, rState, rAfter, 3_000).milestones.first_skill_cast,
        `[860338e7 G2-R2 P1-1] ${rc.label} failed switch_active MUST NOT falsely record first_skill_cast`,
      ).toBeUndefined();
    }

    // Real step() positive controls: corrode_spore & uni_moss_dew
    const sporeRes = step(abyssBattle98, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    expect(
      observeRunStepForFunnel(abyssFunnel, abyssBattle98, sporeRes, 3_000).milestones.first_skill_cast,
      'real step() corrode_spore MUST record first_skill_cast',
    ).toBeDefined();
    const mossBattle: RunState = {
      ...abyssBattle98,
      party: {
        ...abyssBattle98.party,
        activeIndex: 1,
        members: [
          abyssLead,
          { ...abyssBench, hp: 30, maxHp: 60 },
        ],
      },
    };
    const mossDewIdx = abyssBench.skillIds.indexOf('uni_moss_dew');
    expect(mossDewIdx).toBeGreaterThanOrEqual(0);
    const dewRes = step(mossBattle, { type: 'use_skill', skillIndex: mossDewIdx, targetIndex: 0 }, CONTENT_PACK);
    expect(
      observeRunStepForFunnel(abyssFunnel, mossBattle, dewRes, 3_000).milestones.first_skill_cast,
      'real step() uni_moss_dew MUST record first_skill_cast',
    ).toBeDefined();
  });

  it('[82b90c4a P1-1] covers all 24 bonusStatus affixes (corrode/seal/echo) on real step() EOT passives with 0 relics, dedup, and MAX_STATUS_BONUS=10 cap', () => {
    const enemyStatusAffixes: Array<{
      readonly affixId: string;
      readonly statusId: 'corrode' | 'seal' | 'echo';
      readonly bonusStacks: number;
    }> = [];
    for (const affix of CONTENT_PACK.affixes) {
      for (const eff of affix.effects ?? []) {
        if (
          eff.hook === 'on_hit' &&
          eff.op.op === 'apply_status' &&
          eff.op.target === 'enemy' &&
          (eff.op.statusId === 'corrode' || eff.op.statusId === 'seal' || eff.op.statusId === 'echo')
        ) {
          enemyStatusAffixes.push({
            affixId: affix.id,
            statusId: eff.op.statusId,
            bonusStacks: eff.op.stacks,
          });
        }
      }
    }
    expect(
      enemyStatusAffixes,
      'CONTENT_PACK.affixes must contain all 24 corrode/seal/echo bonusStatus affixes',
    ).toHaveLength(24);
    expect(enemyStatusAffixes.filter((a) => a.statusId === 'corrode')).toHaveLength(8);
    expect(enemyStatusAffixes.filter((a) => a.statusId === 'seal')).toHaveLength(8);
    expect(enemyStatusAffixes.filter((a) => a.statusId === 'echo')).toHaveLength(8);

    const buildBaseBattle = (
      leadSpeciesId: string,
      leadSkillIds: readonly string[],
      enemyUid: string,
    ): { readonly baseRun: RunState; readonly battle: RunState } => {
      const baseRun = createRun(20261230, {
        starterParty: [{ speciesId: leadSpeciesId }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        content: CONTENT_PACK,
      });
      const entered = stepIntoEncounter(
        baseRun,
        baseRun.dungeon.encounters.find((e) => !e.resolved)!,
      );
      const lead = {
        ...entered.party.members[0]!,
        hp: 100,
        maxHp: 100,
        shield: 0,
        spd: 5,
        charge: 0,
        skillIds: [...leadSkillIds],
        affixes: [] as string[],
        statuses: [],
      };
      const bench = {
        ...entered.party.members[1]!,
        hp: 1,
        maxHp: 40,
        shield: 0,
        def: 0,
        spd: 5,
        charge: 0,
        affixes: [] as string[],
      };
      const enemy = {
        ...entered.battle!.enemies[0]!,
        uid: enemyUid,
        speciesId: 'seal_stele',
        skillIds: ['seal_pin'],
        row: 'front' as const,
        hp: 500,
        maxHp: 500,
        shield: 50,
        spd: 30,
        atk: 50,
        hostility: 30,
        statuses: [],
      };
      const battle: RunState = {
        ...entered,
        relics: [],
        party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
        battle: { ...entered.battle!, enemies: [enemy] },
      };
      return { baseRun, battle };
    };

    const templates = {
      corrode: buildBaseBattle(
        'corrode_abyss',
        ['corrode_distill', 'corrode_spore', 'corrode_seep'],
        'enemy_affix_corrode',
      ),
      seal: buildBaseBattle(
        'seal_stele',
        ['seal_pin', 'seal_bulwark', 'seal_rebound'],
        'enemy_affix_seal',
      ),
      echo: buildBaseBattle(
        'echo_xiao',
        ['echo_strike', 'echo_lullaby', 'echo_xiao_lull'],
        'enemy_affix_echo',
      ),
    } as const;

    const failedSwitchInput: Input = { type: 'switch_active', memberIndex: 1 };

    // 1. Data-driven 100% coverage over all 24 bonusStatus affixes with 0 relics on real step()
    for (const item of enemyStatusAffixes) {
      const tpl = templates[item.statusId];
      const lead = { ...tpl.battle.party.members[0]!, affixes: [item.affixId] };
      const battleWithAffix: RunState = {
        ...tpl.battle,
        relics: [],
        party: { ...tpl.battle.party, members: [lead, tpl.battle.party.members[1]!] },
      };
      const after = step(battleWithAffix, failedSwitchInput, CONTENT_PACK);
      const expectedStacks = 1 + item.bonusStacks;
      const enemyUid = tpl.battle.battle!.enemies[0]!.uid;
      expect(
        after.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyUid &&
            e.statusId === item.statusId &&
            e.stacks === expectedStacks,
        ),
        `[82b90c4a P1-1] ${item.affixId} (${item.statusId}): real step() with 0 relics must emit stacks=${expectedStacks}`,
      ).toBe(true);

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), tpl.baseRun, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, tpl.baseRun, battleWithAffix, 2_000);
      expect(
        observeRunStepForFunnel(funnel, battleWithAffix, after, 3_000).milestones.first_skill_cast,
        `[82b90c4a P1-1] ${item.affixId} (${item.statusId}) failed switch_active with 0 relics MUST NOT record first_skill_cast (omitted stepInput)`,
      ).toBeUndefined();
      expect(
        observeRunStepForFunnel(funnel, battleWithAffix, after, 3_000, failedSwitchInput).milestones
          .first_skill_cast,
        `[82b90c4a P1-1] ${item.affixId} (${item.statusId}) failed switch_active with 0 relics MUST NOT record first_skill_cast (explicit switch_active)`,
      ).toBeUndefined();
    }

    // 2. Two distinct same-status affixes stack (+2 -> stacks: 3) on real step()
    const twoAffixLead = {
      ...templates.corrode.battle.party.members[0]!,
      affixes: ['affix_deep_miasma', 'affix_alkali_frost'],
    };
    const twoAffixBattle: RunState = {
      ...templates.corrode.battle,
      relics: [],
      party: { ...templates.corrode.battle.party, members: [twoAffixLead, templates.corrode.battle.party.members[1]!] },
    };
    const afterTwoAffix = step(twoAffixBattle, failedSwitchInput, CONTENT_PACK);
    expect(
      afterTwoAffix.lastEvents.some(
        (e) =>
          e.type === 'status_applied' &&
          e.targetUid === 'enemy_affix_corrode' &&
          e.statusId === 'corrode' &&
          e.stacks === 3,
      ),
      'two distinct corrode affixes must emit stacks=3 on real step()',
    ).toBe(true);
    let twoAffixFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), templates.corrode.baseRun, 0, 1_000);
    twoAffixFunnel = observeRunStepForFunnel(twoAffixFunnel, templates.corrode.baseRun, twoAffixBattle, 2_000);
    expect(
      observeRunStepForFunnel(twoAffixFunnel, twoAffixBattle, afterTwoAffix, 3_000).milestones
        .first_skill_cast,
      'two distinct corrode affixes on failed switch_active MUST NOT record first_skill_cast',
    ).toBeUndefined();

    // 3. Duplicate identical affix deduplicates to +1 (matching sim oncePerBattle)
    const dupAffixLead = {
      ...templates.seal.battle.party.members[0]!,
      affixes: ['affix_carved_vein', 'affix_carved_vein'],
    };
    const dupAffixBattle: RunState = {
      ...templates.seal.battle,
      relics: [],
      party: { ...templates.seal.battle.party, members: [dupAffixLead, templates.seal.battle.party.members[1]!] },
    };
    const afterDupAffix = step(dupAffixBattle, failedSwitchInput, CONTENT_PACK);
    expect(
      afterDupAffix.lastEvents.some(
        (e) =>
          e.type === 'status_applied' &&
          e.targetUid === 'enemy_affix_seal' &&
          e.statusId === 'seal' &&
          e.stacks === 2,
      ),
      'duplicate identical affix_carved_vein must deduplicate to stacks=2 on real step()',
    ).toBe(true);
    let dupFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), templates.seal.baseRun, 0, 1_000);
    dupFunnel = observeRunStepForFunnel(dupFunnel, templates.seal.baseRun, dupAffixBattle, 2_000);
    expect(
      observeRunStepForFunnel(dupFunnel, dupAffixBattle, afterDupAffix, 3_000).milestones
        .first_skill_cast,
      'duplicate identical affix_carved_vein failed switch_active MUST NOT record first_skill_cast',
    ).toBeUndefined();
    // Excess stacks=3 with duplicate identical affix must still be detected as active skill
    const dupBenchUid = templates.seal.battle.party.members[1]!.uid;
    const dupExcessNext: RunState = {
      ...afterDupAffix,
      lastEvents: [
        { type: 'unit_fainted', uid: dupBenchUid, side: 'player' },
        { type: 'status_applied', targetUid: 'enemy_affix_seal', statusId: 'seal', stacks: 3 },
      ],
    };
    expect(
      observeRunStepForFunnel(dupFunnel, dupAffixBattle, dupExcessNext, 3_000).milestones
        .first_skill_cast,
      'duplicate identical affix must NOT inflate maxExpected to 3; stacks=3 MUST record first_skill_cast',
    ).toBeDefined();

    // 4. MAX_STATUS_BONUS = 10 cap: 4x relic_seal_scepter (+12) + affix_carved_vein (+1) caps bonus at 10 -> max 11
    const cappedLead = { ...templates.seal.battle.party.members[0]!, affixes: ['affix_carved_vein'] };
    const cappedBattle: RunState = {
      ...templates.seal.battle,
      relics: [
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_seal_scepter', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ],
      party: { ...templates.seal.battle.party, members: [cappedLead, templates.seal.battle.party.members[1]!] },
    };
    const afterCappedReal = step(cappedBattle, failedSwitchInput, CONTENT_PACK);
    expect(
      afterCappedReal.lastEvents.some(
        (e) =>
          e.type === 'status_applied' &&
          e.targetUid === 'enemy_affix_seal' &&
          e.statusId === 'seal' &&
          e.stacks === 11,
      ),
      'sim caps combined relic+affix status bonus at MAX_STATUS_BONUS=10 (stacks=11)',
    ).toBe(true);
    let cappedFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), templates.seal.baseRun, 0, 1_000);
    cappedFunnel = observeRunStepForFunnel(cappedFunnel, templates.seal.baseRun, cappedBattle, 2_000);
    expect(
      observeRunStepForFunnel(cappedFunnel, cappedBattle, afterCappedReal, 3_000).milestones
        .first_skill_cast,
      'capped stacks=11 EOT passive MUST NOT record first_skill_cast',
    ).toBeUndefined();
    const uncappedOverflowNext: RunState = {
      ...afterCappedReal,
      lastEvents: [
        { type: 'unit_fainted', uid: dupBenchUid, side: 'player' },
        { type: 'status_applied', targetUid: 'enemy_affix_seal', statusId: 'seal', stacks: 12 },
      ],
    };
    expect(
      observeRunStepForFunnel(cappedFunnel, cappedBattle, uncappedOverflowNext, 3_000).milestones
        .first_skill_cast,
      'stacks=12 exceeds 1+MAX_STATUS_BONUS=11 cap and MUST record first_skill_cast',
    ).toBeDefined();

    // 5. Real step() positive control: affixed seal_stele casting seal_bulwark MUST record first_skill_cast
    const bulwarkIdx = cappedLead.skillIds.indexOf('seal_bulwark');
    expect(bulwarkIdx).toBeGreaterThanOrEqual(0);
    const affixedBulwarkBattle: RunState = {
      ...templates.seal.battle,
      relics: [],
      party: { ...templates.seal.battle.party, members: [cappedLead, templates.seal.battle.party.members[1]!] },
    };
    const afterAffixedBulwark = step(
      affixedBulwarkBattle,
      { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 },
      CONTENT_PACK,
    );
    let posFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), templates.seal.baseRun, 0, 1_000);
    posFunnel = observeRunStepForFunnel(posFunnel, templates.seal.baseRun, affixedBulwarkBattle, 2_000);
    expect(
      observeRunStepForFunnel(posFunnel, affixedBulwarkBattle, afterAffixedBulwark, 3_000).milestones
        .first_skill_cast,
      'affixed seal_stele casting real seal_bulwark MUST record first_skill_cast',
    ).toBeDefined();
  });

  it('[82b90c4a P2-1] hardens relic/affix/skillIds loops against sparse Array.prototype[0] pollution and MAX_SKILL_SCAN=32 bound', () => {
    const baseRun = createRun(20261231, {
      starterParty: [{ speciesId: 'seal_stele' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(
      baseRun,
      baseRun.dungeon.encounters.find((e) => !e.resolved)!,
    );
    const lead = {
      ...entered.party.members[0]!,
      hp: 100,
      maxHp: 100,
      shield: 0,
      spd: 5,
      charge: 0,
      skillIds: ['seal_pin', 'seal_bulwark', 'seal_rebound'],
      affixes: [] as string[],
      statuses: [],
    };
    const bench = { ...entered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 };
    const enemy = {
      ...entered.battle!.enemies[0]!,
      uid: 'enemy_p2_1_sparse',
      hp: 500,
      maxHp: 500,
      hostility: 30,
      statuses: [],
    };
    const baseBattle: RunState = {
      ...entered,
      relics: [],
      party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
      battle: { ...entered.battle!, enemies: [enemy] },
    };
    let baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), baseRun, 0, 1_000);
    baseFunnel = observeRunStepForFunnel(baseFunnel, baseRun, baseBattle, 2_000);

    const makeNextWithEvents = (prevBattle: RunState, evs: readonly SimEvent[], enemyHostility?: number): RunState => ({
      ...prevBattle,
      battle: {
        ...prevBattle.battle!,
        turn: prevBattle.battle!.turn + 1,
        enemies: [{ ...enemy, hostility: enemyHostility ?? enemy.hostility }],
      },
      lastEvents: evs,
    });

    // (a) Sparse relics array with Array.prototype[0] polluted by a seal bonus relic
    const sparseRelics = new Array(1) as unknown as RunState['relics'];
    const sparseRelicBattle: RunState = { ...baseBattle, relics: sparseRelics };
    const sparseRelicNext = makeNextWithEvents(sparseRelicBattle, [
      { type: 'unit_fainted', uid: bench.uid, side: 'player' },
      { type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 2 },
    ]);
    Object.defineProperty(Array.prototype, '0', {
      value: { id: 'relic_seal_shackle', active: true },
      configurable: true,
      writable: true,
    });
    try {
      expect(
        observeRunStepForFunnel(baseFunnel, sparseRelicBattle, sparseRelicNext, 3_000).milestones
          .first_skill_cast,
        '[82b90c4a P2-1] sparse relics must ignore Array.prototype[0] pollution; stacks=2 MUST record first_skill_cast',
      ).toBeDefined();
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    // (b) Sparse affixes array with Array.prototype[0] polluted by 'affix_carved_vein'
    const sparseAffixLead = { ...lead, affixes: new Array(1) as unknown as string[] };
    const sparseAffixBattle: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, members: [sparseAffixLead, bench] },
    };
    const sparseAffixNext = makeNextWithEvents(sparseAffixBattle, [
      { type: 'unit_fainted', uid: bench.uid, side: 'player' },
      { type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 2 },
    ]);
    Object.defineProperty(Array.prototype, '0', {
      value: 'affix_carved_vein',
      configurable: true,
      writable: true,
    });
    try {
      expect(
        observeRunStepForFunnel(baseFunnel, sparseAffixBattle, sparseAffixNext, 3_000).milestones
          .first_skill_cast,
        '[82b90c4a P2-1] sparse affixes must ignore Array.prototype[0] pollution; stacks=2 MUST record first_skill_cast',
      ).toBeDefined();
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    // (c) Sparse skillIds array with Array.prototype[0] polluted by 'seal_rebound'
    const sparseSkillLead = { ...lead, skillIds: new Array(1) as unknown as string[] };
    const sparseSkillBattle: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, members: [sparseSkillLead, bench] },
    };
    const sparseSkillNext = makeNextWithEvents(sparseSkillBattle, [
      { type: 'unit_fainted', uid: bench.uid, side: 'player' },
      { type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 1 },
    ]);
    Object.defineProperty(Array.prototype, '0', {
      value: 'seal_rebound',
      configurable: true,
      writable: true,
    });
    try {
      expect(
        observeRunStepForFunnel(baseFunnel, sparseSkillBattle, sparseSkillNext, 3_000).milestones
          .first_skill_cast,
        '[82b90c4a P2-1] sparse skillIds must ignore Array.prototype[0] pollution; stacks=1 MUST record first_skill_cast',
      ).toBeDefined();
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    // (d) MAX_SKILL_SCAN = 32 bound on unitHasSkillId and unitHasAnySkillId
    const oversizedSkills: string[] = new Array(40).fill('seal_pin');
    oversizedSkills[35] = 'seal_rebound';
    const boundedSkillLead = { ...lead, skillIds: oversizedSkills };
    const boundedSkillBattle: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, members: [boundedSkillLead, bench] },
    };
    const boundedSkillNext = makeNextWithEvents(boundedSkillBattle, [
      { type: 'unit_fainted', uid: bench.uid, side: 'player' },
      { type: 'status_applied', targetUid: enemy.uid, statusId: 'seal', stacks: 1 },
    ]);
    expect(
      observeRunStepForFunnel(baseFunnel, boundedSkillBattle, boundedSkillNext, 3_000).milestones
        .first_skill_cast,
      '[82b90c4a P2-1] skillId at index 35 beyond MAX_SKILL_SCAN=32 must not match unitHasSkillId',
    ).toBeDefined();

    // unitHasAnySkillId bound via hostility-calm passive check (prevActive fainted after slower enemy hit, calm skill at index 35)
    const oversizedCalmSkills: string[] = new Array(40).fill('seal_pin');
    oversizedCalmSkills[35] = 'uni_tide_calm';
    const boundedCalmLead = { ...lead, spd: 20, skillIds: oversizedCalmSkills };
    const boundedCalmBattle: RunState = {
      ...baseBattle,
      party: { ...baseBattle.party, members: [boundedCalmLead, bench] },
      battle: { ...baseBattle.battle!, enemies: [{ ...enemy, spd: 5, hostility: 30 }] },
    };
    const boundedCalmNext: RunState = {
      ...boundedCalmBattle,
      party: {
        ...boundedCalmBattle.party,
        activeIndex: 1,
        members: [{ ...boundedCalmLead, hp: 0 }, bench],
      },
      battle: {
        ...boundedCalmBattle.battle!,
        turn: boundedCalmBattle.battle!.turn + 1,
        enemies: [{ ...enemy, spd: 5, hostility: 20 }],
      },
      lastEvents: [
        { type: 'unit_fainted', uid: boundedCalmLead.uid, side: 'player' },
        { type: 'active_switched', fromIndex: 0, toIndex: 1 },
      ],
    };
    expect(
      observeRunStepForFunnel(baseFunnel, boundedCalmBattle, boundedCalmNext, 3_000).milestones
        .first_skill_cast,
      '[82b90c4a P2-1] calm passive at index 35 beyond MAX_SKILL_SCAN=32 must not suppress unitHasAnySkillId',
    ).toBeDefined();
  });

  it('[6c06064c P1-1] respects battle.triggeredOnceKeys across turns for effectIdx=0 (affix_carved_vein) and effectIdx=1 guard (affix_ancient_bulwark) affixes on real step()', () => {
    // Verify CONTENT_PACK effectIdx truth for all 24 corrode/seal/echo bonusStatus affixes
    const guardEffectIdx1Ids: string[] = [];
    const nonGuardEffectIdx0Ids: string[] = [];
    for (const affix of CONTENT_PACK.affixes) {
      const effects = affix.effects ?? [];
      for (let idx = 0; idx < effects.length; idx += 1) {
        const eff = effects[idx];
        if (
          eff?.hook === 'on_hit' &&
          eff.op.op === 'apply_status' &&
          eff.op.target === 'enemy' &&
          (eff.op.statusId === 'corrode' || eff.op.statusId === 'seal' || eff.op.statusId === 'echo')
        ) {
          expect(eff.oncePerBattle, `${affix.id} must be oncePerBattle`).toBe(true);
          if (idx === 1) {
            guardEffectIdx1Ids.push(affix.id);
          } else if (idx === 0) {
            nonGuardEffectIdx0Ids.push(affix.id);
          }
        }
      }
    }
    expect(guardEffectIdx1Ids.sort()).toEqual([
      'affix_ancient_bulwark',
      'affix_crisp_chime',
      'affix_salt_crust',
    ]);
    expect(nonGuardEffectIdx0Ids).toHaveLength(21);

    // Cases 1 & 2: Real 2-turn createRun + step() flow for effectIdx=0 (affix_carved_vein) and effectIdx=1 (affix_ancient_bulwark):
    // - T1: Solo seal_stele executes failed attempt_pact; EOT seal_rebound applies 2 stacks of seal and consumes
    //   `${lead.uid}:affix:${affixId}:${effectIdx}` into battle.triggeredOnceKeys -> first_skill_cast MUST stay undefined.
    // - T2: Solo seal_stele (at maxCharge) casts seal_bulwark (+2 seal, affix already consumed!) and is KOed into
    //   gameover by 2-hit piercing corrode_smudge -> first_skill_cast MUST be recorded (both with & without stepInput).
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly affixId: string;
      readonly expectedEffectIdx: 0 | 1;
    }> = [
      { label: 'effectIdx=0 affix_carved_vein', affixId: 'affix_carved_vein', expectedEffectIdx: 0 },
      { label: 'effectIdx=1 guard affix_ancient_bulwark', affixId: 'affix_ancient_bulwark', expectedEffectIdx: 1 },
    ];

    for (const tc of cases) {
      const run = createRun(20261210, {
        starterParty: [{ speciesId: 'seal_stele', affixes: [tc.affixId] }],
        maxFloors: 5,
        rollStarterAffixes: false,
        content: CONTENT_PACK,
      });
      const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
      const baseLead = entered.party.members[0]!;
      const baseEnemy = entered.battle!.enemies[0]!;
      const bulwarkIdx = baseLead.skillIds.indexOf('seal_bulwark');
      expect(bulwarkIdx, `${tc.label}: seal_bulwark present`).toBeGreaterThanOrEqual(0);
      expect(baseLead.skillIds, `${tc.label}: seal_rebound present`).toContain('seal_rebound');

      // Calibrate HP so T1 2-hit piercing corrode_smudge leaves lead alive, and T2 2-hit piercing corrode_smudge
      // deals 2 distinct HP hits (lead survives hit 1, faints on hit 2) -> gameover with battle: null.
      const leadT1 = {
        ...baseLead,
        hp: 24,
        maxHp: 60,
        shield: 0,
        def: 10,
        spd: 20,
        charge: baseLead.maxCharge,
        affixes: [tc.affixId],
        statuses: [],
      };
      const enemyT1 = {
        ...baseEnemy,
        uid: `enemy_smudge_${tc.affixId}`,
        speciesId: 'corrode_smudge_foe',
        element: 'fire' as const,
        clan: 'corrode' as const,
        row: 'front' as const,
        hp: 500,
        maxHp: 500,
        shield: 0,
        atk: 12,
        def: 10,
        spd: 10,
        charge: 0,
        maxCharge: 4,
        weakness: 0,
        hostility: 100,
        skillIds: ['corrode_smudge'],
        affixes: [],
        statuses: [],
      };
      const battleT1: RunState = {
        ...entered,
        relics: [],
        party: { ...entered.party, activeIndex: 0, members: [leadT1] },
        battle: {
          ...entered.battle!,
          enemies: [enemyT1],
          triggeredOnceKeys: [],
        },
      };

      const pactInput: Input = { type: 'attempt_pact', targetIndex: 0 };
      const afterT1 = step(battleT1, pactInput, CONTENT_PACK);
      expect(afterT1.phase, `${tc.label}: T1 stays in battle`).toBe('battle');
      expect(
        afterT1.lastEvents.some((e) => e.type === 'pact_resolved' && e.succeeded === false),
        `${tc.label}: T1 attempt_pact failed`,
      ).toBe(true);
      expect(
        afterT1.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyT1.uid &&
            e.statusId === 'seal' &&
            e.stacks === 2,
        ),
        `${tc.label}: T1 EOT seal_rebound applied 2 seal stacks (1 base + 1 affix)`,
      ).toBe(true);
      const expectedOnceKey = `${leadT1.uid}:affix:${tc.affixId}:${tc.expectedEffectIdx}`;
      expect(
        afterT1.battle?.triggeredOnceKeys,
        `${tc.label}: T1 consumed ${expectedOnceKey} into battle.triggeredOnceKeys`,
      ).toContain(expectedOnceKey);

      let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
      funnel = observeRunStepForFunnel(funnel, run, battleT1, 2_000);
      const funnelAfterT1WithInput = observeRunStepForFunnel(funnel, battleT1, afterT1, 3_000, pactInput);
      const funnelAfterT1NoInput = observeRunStepForFunnel(funnel, battleT1, afterT1, 3_000);
      expect(
        funnelAfterT1WithInput.milestones.first_skill_cast,
        `${tc.label}: T1 failed attempt_pact + seal_rebound (with stepInput) must NOT record first_skill_cast`,
      ).toBeUndefined();
      expect(
        funnelAfterT1NoInput.milestones.first_skill_cast,
        `${tc.label}: T1 failed attempt_pact + seal_rebound (without stepInput) must NOT record first_skill_cast`,
      ).toBeUndefined();

      // T2: Cast seal_bulwark (+2 seal, affix already consumed!) and get KOed into gameover by 2-hit piercing corrode_smudge
      const bulwarkInput: Input = { type: 'use_skill', skillIndex: bulwarkIdx, targetIndex: 0 };
      const afterT2 = step(afterT1, bulwarkInput, CONTENT_PACK);
      expect(afterT2.phase, `${tc.label}: T2 reaches gameover`).toBe('gameover');
      expect(afterT2.battle, `${tc.label}: T2 battle cleared`).toBeNull();
      expect(
        afterT2.lastEvents.some(
          (e) =>
            e.type === 'status_applied' &&
            e.targetUid === enemyT1.uid &&
            e.statusId === 'seal' &&
            e.stacks === 2,
        ),
        `${tc.label}: T2 seal_bulwark applied 2 seal stacks (affix already consumed on T1)`,
      ).toBe(true);
      const t2SmudgeHits = afterT2.lastEvents.filter(
        (e) =>
          e.type === 'attack_resolved' &&
          e.actorUid === enemyT1.uid &&
          e.targetUid === leadT1.uid &&
          e.skillId === 'corrode_smudge' &&
          e.damage > 0 &&
          e.blockedByShield === 0,
      );
      expect(t2SmudgeHits.length, `${tc.label}: T2 2-hit piercing corrode_smudge dealt 2 HP hits`).toBe(2);

      expect(
        observeRunStepForFunnel(funnelAfterT1WithInput, afterT1, afterT2, 4_000, bulwarkInput)
          .milestones.first_skill_cast,
        `[6c06064c P1-1] ${tc.label}: T2 seal_bulwark KO into gameover MUST record first_skill_cast (with stepInput)`,
      ).toBeDefined();
      expect(
        observeRunStepForFunnel(funnelAfterT1NoInput, afterT1, afterT2, 4_000).milestones
          .first_skill_cast,
        `[6c06064c P1-1] ${tc.label}: T2 seal_bulwark KO into gameover MUST record first_skill_cast (without stepInput)`,
      ).toBeDefined();
    }

    // Wrong effectIdx key (:0 for guard affix_ancient_bulwark) must NOT prematurely consume the affix
    const guardRun = createRun(20261211, {
      starterParty: [{ speciesId: 'seal_stele', affixes: ['affix_ancient_bulwark'] }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      rollStarterAffixes: false,
      content: CONTENT_PACK,
    });
    const guardEntered = stepIntoEncounter(guardRun, guardRun.dungeon.encounters.find((e) => !e.resolved)!);
    const guardLead = {
      ...guardEntered.party.members[0]!,
      hp: 100,
      maxHp: 100,
      shield: 0,
      spd: 5,
      charge: 0,
      affixes: ['affix_ancient_bulwark'],
      statuses: [],
    };
    const guardBench = { ...guardEntered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 };
    const guardEnemy = {
      ...guardEntered.battle!.enemies[0]!,
      uid: 'enemy_wrong_idx_guard',
      speciesId: 'seal_stele',
      skillIds: ['seal_pin'],
      hp: 500,
      maxHp: 500,
      spd: 30,
      atk: 50,
      statuses: [],
    };
    const wrongIdxBattle: RunState = {
      ...guardEntered,
      relics: [],
      party: { ...guardEntered.party, activeIndex: 0, members: [guardLead, guardBench] },
      battle: {
        ...guardEntered.battle!,
        enemies: [guardEnemy],
        triggeredOnceKeys: [`${guardLead.uid}:affix:affix_ancient_bulwark:0`],
      },
    };
    const afterWrongIdx = step(wrongIdxBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterWrongIdx.lastEvents.some(
        (e) => e.type === 'status_applied' && e.targetUid === guardEnemy.uid && e.statusId === 'seal' && e.stacks === 2,
      ),
      'wrong effectIdx :0 does not stop sim from firing affix_ancient_bulwark:1 (+2 seal)',
    ).toBe(true);
    let guardFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), guardRun, 0, 1_000);
    guardFunnel = observeRunStepForFunnel(guardFunnel, guardRun, wrongIdxBattle, 2_000);
    expect(
      observeRunStepForFunnel(guardFunnel, wrongIdxBattle, afterWrongIdx, 3_000).milestones.first_skill_cast,
      '[6c06064c P1-1] wrong effectIdx :0 for guard affix_ancient_bulwark must NOT skip affix bonus',
    ).toBeUndefined();

    // Also verify the other two effectIdx=1 guard affixes (affix_salt_crust for corrode, affix_crisp_chime for echo):
    // When `${uid}:affix:${id}:1` is already in prevBattle.triggeredOnceKeys, stacks=2 exceeds maxExpected=1 and records first_skill_cast;
    // when wrong index `:0` is in triggeredOnceKeys, stacks=2 still matches EOT passive (undefined).
    const otherGuardAffixes: ReadonlyArray<{
      readonly speciesId: string;
      readonly affixId: string;
      readonly statusId: 'corrode' | 'echo';
      readonly passiveSkillId: string;
      readonly eventsForStacks2: (benchUid: string, enemyUid: string, leadUid: string) => readonly SimEvent[];
    }> = [
      {
        speciesId: 'corrode_abyss',
        affixId: 'affix_salt_crust',
        statusId: 'corrode',
        passiveSkillId: 'corrode_seep',
        eventsForStacks2: (benchUid, enemyUid, leadUid) => [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: enemyUid, statusId: 'corrode', stacks: 2 },
          {
            type: 'attack_resolved',
            actorUid: leadUid,
            targetUid: enemyUid,
            skillId: 'corrode_seep',
            damage: 4,
            relation: 'neutral',
            isCrit: false,
            blockedByShield: 0,
          },
        ],
      },
      {
        speciesId: 'echo_xiao',
        affixId: 'affix_crisp_chime',
        statusId: 'echo',
        passiveSkillId: 'echo_xiao_lull',
        eventsForStacks2: (benchUid, enemyUid) => [
          { type: 'unit_fainted', uid: benchUid, side: 'player' },
          { type: 'status_applied', targetUid: enemyUid, statusId: 'echo', stacks: 2 },
        ],
      },
    ];
    for (const og of otherGuardAffixes) {
      const ogRun = createRun(20261213, {
        starterParty: [{ speciesId: og.speciesId, affixes: [og.affixId] }, { speciesId: 'corrode_moss' }],
        maxFloors: 5,
        rollStarterAffixes: false,
        content: CONTENT_PACK,
      });
      const ogEntered = stepIntoEncounter(ogRun, ogRun.dungeon.encounters.find((e) => !e.resolved)!);
      const ogLead = {
        ...ogEntered.party.members[0]!,
        affixes: [og.affixId],
        statuses: [],
      };
      expect(ogLead.skillIds, `${og.affixId}: has ${og.passiveSkillId}`).toContain(og.passiveSkillId);
      const ogBench = ogEntered.party.members[1]!;
      const ogEnemy = { ...ogEntered.battle!.enemies[0]!, uid: `enemy_${og.affixId}`, statuses: [] };
      const ogPrevConsumed: RunState = {
        ...ogEntered,
        relics: [],
        party: { ...ogEntered.party, activeIndex: 0, members: [ogLead, ogBench] },
        battle: {
          ...ogEntered.battle!,
          enemies: [ogEnemy],
          triggeredOnceKeys: [`${ogLead.uid}:affix:${og.affixId}:1`],
        },
      };
      const ogPrevWrongIdx: RunState = {
        ...ogPrevConsumed,
        battle: {
          ...ogPrevConsumed.battle!,
          triggeredOnceKeys: [`${ogLead.uid}:affix:${og.affixId}:0`],
        },
      };
      const ogNext: RunState = {
        ...ogPrevConsumed,
        battle: { ...ogPrevConsumed.battle!, turn: ogPrevConsumed.battle!.turn + 1 },
        lastEvents: og.eventsForStacks2(ogBench.uid, ogEnemy.uid, ogLead.uid),
      };
      let ogFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), ogRun, 0, 1_000);
      ogFunnel = observeRunStepForFunnel(ogFunnel, ogRun, ogPrevConsumed, 2_000);
      expect(
        observeRunStepForFunnel(ogFunnel, ogPrevConsumed, ogNext, 3_000).milestones.first_skill_cast,
        `[6c06064c P1-1] consumed ${og.affixId}:1 drops maxExpected to 1 so stacks=2 records first_skill_cast`,
      ).toBeDefined();
      expect(
        observeRunStepForFunnel(ogFunnel, ogPrevWrongIdx, ogNext, 3_000).milestones.first_skill_cast,
        `[6c06064c P1-1] wrong index ${og.affixId}:0 keeps maxExpected at 2 so passive stacks=2 stays undefined`,
      ).toBeUndefined();
    }
  });

  it('[6c06064c P1-1] hardens triggeredOnceKeys against huge sparse arrays (1e7), Array.prototype[0] pollution, and prototype-inherited triggeredOnceKeys', () => {
    const run = createRun(20261212, {
      starterParty: [{ speciesId: 'seal_stele', affixes: ['affix_carved_vein'] }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      rollStarterAffixes: false,
      content: CONTENT_PACK,
    });
    const entered = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const lead = {
      ...entered.party.members[0]!,
      hp: 100,
      maxHp: 100,
      shield: 0,
      spd: 5,
      charge: 0,
      affixes: ['affix_carved_vein'],
      statuses: [],
    };
    const bench = { ...entered.party.members[1]!, hp: 1, maxHp: 40, shield: 0, def: 0, spd: 5, charge: 0 };
    const enemy = {
      ...entered.battle!.enemies[0]!,
      uid: 'enemy_sparse_once_keys',
      speciesId: 'seal_stele',
      skillIds: ['seal_pin'],
      hp: 500,
      maxHp: 500,
      spd: 30,
      atk: 50,
      statuses: [],
    };
    const baseBattle: RunState = {
      ...entered,
      relics: [],
      party: { ...entered.party, activeIndex: 0, members: [lead, bench] },
      battle: { ...entered.battle!, enemies: [enemy] },
    };
    const afterRealSwitchFail = step(baseBattle, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(
      afterRealSwitchFail.lastEvents.some(
        (e) => e.type === 'status_applied' && e.targetUid === enemy.uid && e.statusId === 'seal' && e.stacks === 2,
      ),
    ).toBe(true);
    let funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    funnel = observeRunStepForFunnel(funnel, run, baseBattle, 2_000);

    const pollutedKey = `${lead.uid}:affix:affix_carved_vein:0`;

    // (a) Huge sparse array (1e7) + Array.prototype[0] pollution must neither hang/crash nor skip affix
    const sparseOnceKeys = new Array(1e7) as unknown as readonly string[];
    const sparsePrev: RunState = {
      ...baseBattle,
      battle: { ...baseBattle.battle!, triggeredOnceKeys: sparseOnceKeys },
    };
    Object.defineProperty(Array.prototype, '0', {
      value: pollutedKey,
      configurable: true,
      writable: true,
    });
    try {
      expect(
        observeRunStepForFunnel(funnel, sparsePrev, afterRealSwitchFail, 3_000).milestones.first_skill_cast,
        '[6c06064c P1-1] huge sparse triggeredOnceKeys with Array.prototype[0] must not crash or skip affix',
      ).toBeUndefined();
    } finally {
      delete (Array.prototype as unknown as Record<string, unknown>)['0'];
    }

    // (b) Prototype-inherited battle.triggeredOnceKeys via Object.create({ triggeredOnceKeys: [...] })
    const protoBattle = Object.assign(
      Object.create({ triggeredOnceKeys: [pollutedKey] }),
      baseBattle.battle!,
    ) as NonNullable<RunState['battle']>;
    delete (protoBattle as { triggeredOnceKeys?: readonly string[] }).triggeredOnceKeys;
    const protoPrev: RunState = { ...baseBattle, battle: protoBattle };
    expect(
      observeRunStepForFunnel(funnel, protoPrev, afterRealSwitchFail, 3_000).milestones.first_skill_cast,
      '[6c06064c P1-1] Object.create({ triggeredOnceKeys }) must not be treated as own triggeredOnceKeys',
    ).toBeUndefined();

    // (c) Direct Object.prototype.triggeredOnceKeys pollution on a plain battle without own triggeredOnceKeys
    const plainBattleWithoutOwn = { ...baseBattle.battle! };
    delete (plainBattleWithoutOwn as { triggeredOnceKeys?: readonly string[] }).triggeredOnceKeys;
    const plainPrev: RunState = { ...baseBattle, battle: plainBattleWithoutOwn };
    Object.defineProperty(Object.prototype, 'triggeredOnceKeys', {
      value: [pollutedKey],
      configurable: true,
      writable: true,
    });
    try {
      expect(
        observeRunStepForFunnel(funnel, plainPrev, afterRealSwitchFail, 3_000).milestones.first_skill_cast,
        '[6c06064c P1-1] Object.prototype.triggeredOnceKeys must not skip affix',
      ).toBeUndefined();
    } finally {
      delete (Object.prototype as unknown as Record<string, unknown>)['triggeredOnceKeys'];
    }
  });

  it('[d47222b2 P1-3] bounds 1e7 sparse arrays (< 200ms) across summarizeOnboardingFunnel & observeRunStepForFunnel without hanging', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const funnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);
    const storage = new MemoryStorage();

    // 1. summarizeOnboardingFunnel / saveOnboardingFunnel on top-level & nested 1e7 sparse arrays
    const t0 = performance.now();
    const sparseReport = summarizeOnboardingFunnel(new Array(1e7) as unknown as OnboardingFunnelState);
    const saveRes = saveOnboardingFunnel(new Array(1e7) as unknown as OnboardingFunnelState, storage);
    const nestedSparseReport = summarizeOnboardingFunnel({
      schemaVersion: ONBOARDING_FUNNEL_SCHEMA_VERSION,
      startedAtMs: 1_000,
      runsObserved: 1,
      firstRunOutcome: null,
      firstRunFloorReached: null,
      firstRunDeathCause: null,
      milestones: new Array(1e7),
    } as unknown as OnboardingFunnelState);
    const summarizeElapsedMs = performance.now() - t0;

    expect(summarizeElapsedMs).toBeLessThan(200);
    expect(sparseReport.completedCount).toBe(0);
    expect(sparseReport.totalSteps).toBe(14);
    expect(saveRes).toBe(false);
    expect(nestedSparseReport.completedCount).toBe(0);

    // 2. observeRunStepForFunnel on 1e7 sparse relics / lastEvents / enemies / party.members / statuses
    const sparseRelics = new Array(1e7) as unknown as RunState['relics'];
    const sparseEvents = new Array(1e7) as unknown as RunState['lastEvents'];
    const sparseEnemies = new Array(1e7) as unknown as NonNullable<RunState['battle']>['enemies'];
    const sparseStatuses = new Array(1e7);
    const sparseMembers = new Array(1e7) as unknown as RunState['party']['members'];
    (sparseMembers as unknown as Record<number, unknown>)[0] = {
      ...inBattle.party.members[0]!,
      hp: 0,
      statuses: sparseStatuses,
    };
    const sparseEnemyWithStatuses = {
      ...inBattle.battle!.enemies[0]!,
      statuses: sparseStatuses,
    };
    (sparseEnemies as unknown as Record<number, unknown>)[0] = sparseEnemyWithStatuses;

    const sparsePrev: RunState = {
      ...inBattle,
      relics: sparseRelics,
      party: { ...inBattle.party, activeIndex: 0, members: sparseMembers },
      battle: { ...inBattle.battle!, enemies: sparseEnemies },
    };
    const sparseNext: RunState = {
      ...inBattle,
      tick: inBattle.tick + 1,
      relics: sparseRelics,
      startingRelicIds: new Array(1e7) as unknown as RunState['startingRelicIds'],
      lastEvents: sparseEvents,
      party: { ...inBattle.party, activeIndex: 0, members: sparseMembers },
      battle: { ...inBattle.battle!, enemies: sparseEnemies },
    };

    const t1 = performance.now();
    const stepRes = observeRunStepForFunnel(funnel, sparsePrev, sparseNext, 2_000);
    const observeElapsedMs = performance.now() - t1;

    expect(observeElapsedMs).toBeLessThan(200);
    expect(stepRes.milestones.first_relic_claimed).toBeUndefined();
    expect(stepRes.milestones.first_weakness_applied).toBeUndefined();
  });

  it('[d47222b2 P1-3] ignores Array.prototype[0] pollution on sparse relics, enemies, lastEvents, and startingRelicIds', () => {
    const run = createRun(20261206, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const inBattle = stepIntoEncounter(run, run.dungeon.encounters.find((e) => !e.resolved)!);
    const baseFunnel = observeRunStartForFunnel(createEmptyOnboardingFunnel(), run, 0, 1_000);

    const hadProto0 = Object.prototype.hasOwnProperty.call(Array.prototype, 0);
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    try {
      // (a) Array.prototype[0] = { id: 'proto_relic' } with holey relics: new Array(1) must NOT trigger first_relic_claimed
      Object.defineProperty(Array.prototype, 0, {
        value: { id: 'proto_relic' },
        configurable: true,
        writable: true,
      });
      const holeyRelicNext: RunState = {
        ...run,
        tick: run.tick + 1,
        relics: new Array(1) as unknown as RunState['relics'],
        lastEvents: [],
      };
      const afterHoleyRelic = observeRunStepForFunnel(baseFunnel, run, holeyRelicNext, 2_000);
      expect(
        afterHoleyRelic.milestones.first_relic_claimed,
        'sparse relics hole must not read Array.prototype[0] to trigger first_relic_claimed',
      ).toBeUndefined();

      // (b) Array.prototype[0] = 'proto_starting_relic' with holey startingRelicIds: new Array(1) must NOT suppress a real claimed relic
      Object.defineProperty(Array.prototype, 0, {
        value: 'proto_starting_relic',
        configurable: true,
        writable: true,
      });
      const realRelicWithHoleyStarting: RunState = {
        ...run,
        startingRelicIds: new Array(1) as unknown as RunState['startingRelicIds'],
        relics: [
          {
            id: CONTENT_PACK.relics[0]!.id,
            active: true,
            charges: 0,
            maxCharges: null,
            triggeredCount: 0,
          },
        ],
        lastEvents: [],
      };
      const afterRealRelic = observeRunStepForFunnel(
        baseFunnel,
        null,
        realRelicWithHoleyStarting,
        2_200,
      );
      expect(
        afterRealRelic.milestones.first_relic_claimed,
        'sparse startingRelicIds hole must not read Array.prototype[0] to mask a real relic',
      ).toBeDefined();

      // (c) Array.prototype[0] = boss/weakness/relic event with holey lastEvents: new Array(1) must NOT leak prototype event
      Object.defineProperty(Array.prototype, 0, {
        value: {
          type: 'boss_defeated',
          bossUid: 'proto_boss',
          relicRewardGranted: true,
        },
        configurable: true,
        writable: true,
      });
      const holeyEventsNext: RunState = {
        ...run,
        tick: run.tick + 1,
        relics: [],
        lastEvents: new Array(1) as unknown as RunState['lastEvents'],
      };
      const afterHoleyEvents = observeRunStepForFunnel(baseFunnel, run, holeyEventsNext, 2_500);
      expect(
        afterHoleyEvents.milestones.first_boss_encountered,
        'sparse lastEvents hole must not leak Array.prototype[0] boss event',
      ).toBeUndefined();
      expect(
        afterHoleyEvents.milestones.first_relic_claimed,
        'sparse lastEvents hole must not leak Array.prototype[0] relic grant event',
      ).toBeUndefined();

      // (d) Array.prototype[0] = enemy record with hostility: 0 & weakness: 2 on holey enemies: new Array(1)
      // must NOT leak prototype enemy into weakness check or hostility-decrease first_skill_cast check
      const realEnemyUid = inBattle.battle!.enemies[0]!.uid;
      Object.defineProperty(Array.prototype, 0, {
        value: {
          uid: realEnemyUid,
          weakness: 2,
          hostility: 0,
          statuses: [],
        },
        configurable: true,
        writable: true,
      });
      const battleFunnel = observeRunStepForFunnel(baseFunnel, run, inBattle, 2_600);
      const prevEnemyHighHostility: RunState = {
        ...inBattle,
        party: {
          ...inBattle.party,
          activeIndex: 0,
          members: inBattle.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 20, skillIds: [] } : m,
          ),
        },
        battle: {
          ...inBattle.battle!,
          enemies: [{ ...inBattle.battle!.enemies[0]!, hostility: 10, weakness: 0 }],
          pactFactors: { ...inBattle.battle!.pactFactors, weakness: 0 },
        },
      };
      const nextHoleyEnemies: RunState = {
        ...prevEnemyHighHostility,
        tick: prevEnemyHighHostility.tick + 1,
        party: {
          ...prevEnemyHighHostility.party,
          activeIndex: 0,
          members: prevEnemyHighHostility.party.members.map((m, idx) =>
            idx === 0 ? { ...m, hp: 0 } : m,
          ),
        },
        battle: {
          ...prevEnemyHighHostility.battle!,
          enemies: new Array(1) as unknown as NonNullable<RunState['battle']>['enemies'],
          pactFactors: { ...prevEnemyHighHostility.battle!.pactFactors, weakness: 0 },
        },
        lastEvents: [],
      };
      const afterHoleyEnemies = observeRunStepForFunnel(
        battleFunnel,
        prevEnemyHighHostility,
        nextHoleyEnemies,
        3_000,
      );
      expect(
        afterHoleyEnemies.milestones.first_weakness_applied,
        'sparse enemies hole must not leak Array.prototype[0] weakness',
      ).toBeUndefined();
      expect(
        afterHoleyEnemies.milestones.first_skill_cast,
        'sparse enemies hole must not leak Array.prototype[0] hostility decrease',
      ).toBeUndefined();
    } finally {
      if (hadProto0 && prevProto0) {
        Object.defineProperty(Array.prototype, 0, prevProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
    }
  });

  it('[313fcf15 P2-1] summarizeOnboardingFunnel & formatOnboardingFunnelMarkdown ignore Array.prototype[0] when all 14 steps are completed (missingSteps = [])', () => {
    const hadProto0 = Object.prototype.hasOwnProperty.call(Array.prototype, 0);
    const prevProto0 = Object.getOwnPropertyDescriptor(Array.prototype, 0);
    try {
      let fullFunnel: OnboardingFunnelState = {
        ...createEmptyOnboardingFunnel(),
        startedAtMs: 1_000,
        runsObserved: 2,
      };
      ONBOARDING_FUNNEL_STEPS.forEach((stepId, idx) => {
        fullFunnel = recordFunnelMilestone(fullFunnel, stepId, {
          nowMs: 1_000 + (idx + 1) * 100,
          floor: 1,
          stepsTaken: idx + 1,
        });
      });

      Object.defineProperty(Array.prototype, 0, {
        value: Symbol('polluted_step'),
        configurable: true,
        writable: true,
      });

      const report = summarizeOnboardingFunnel(fullFunnel);
      expect(report.completedCount).toBe(14);
      expect(report.missingSteps.length).toBe(0);
      expect(report.firstMissingStep).toBeNull();
      expect(() => formatOnboardingFunnelMarkdown(fullFunnel)).not.toThrow();
    } finally {
      if (hadProto0 && prevProto0) {
        Object.defineProperty(Array.prototype, 0, prevProto0);
      } else {
        delete (Array.prototype as unknown as Record<number, unknown>)[0];
      }
    }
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
