import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createDefaultMetaProgress,
  settleRunToMeta,
  type MetaProgress,
} from '../src/save/progression';
import {
  createRun,
  step,
  type CodexSnapshot,
  type ContentPack,
  type Direction,
  type EncounterNode,
  type FloorEncounterEntry,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness for Settlement Overlay Verification
// =============================================================================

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
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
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
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public closest(): FakeElement | null {
    return null;
  }
  public getContext(): CanvasRenderingContext2D | null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeDom: { readonly host: FakeElement; readonly restore: () => void } | null = null;

function installFakeDom(): { readonly host: FakeElement; readonly restore: () => void } {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
  };
  const win = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Sim Helpers
// =============================================================================

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${px},${py}`)) continue;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

function makeFloor1Pack(
  transformEntry: (entry: FloorEncounterEntry) => FloorEncounterEntry,
): ContentPack {
  return {
    ...CONTENT_PACK,
    encounters: CONTENT_PACK.encounters.map((entry) =>
      entry.floorMin <= 1 && entry.floorMax >= 1 ? transformEntry(entry) : entry,
    ),
  };
}

function makeCodex(
  boundIds: readonly string[],
  seenOnlyIds: readonly string[] = [],
  totalSpeciesCount: number = CONTENT_PACK.species.length,
): CodexSnapshot {
  const entries: Record<
    string,
    {
      readonly speciesId: string;
      readonly seenCount: number;
      readonly pactedCount: number;
      readonly discoveredAffixes: readonly string[];
    }
  > = {};
  for (const id of boundIds) {
    entries[id] = {
      speciesId: id,
      seenCount: 2,
      pactedCount: 1,
      discoveredAffixes: [],
    };
  }
  for (const id of seenOnlyIds) {
    if (!Object.prototype.hasOwnProperty.call(entries, id)) {
      entries[id] = {
        speciesId: id,
        seenCount: 1,
        pactedCount: 0,
        discoveredAffixes: [],
      };
    }
  }
  const pactedSpeciesCount = boundIds.length;
  return {
    entries,
    pactedSpeciesCount,
    totalSpeciesCount,
    globalBonusBp:
      totalSpeciesCount > 0
        ? Math.min(1000, Math.floor((pactedSpeciesCount * 1000) / totalSpeciesCount))
        : 0,
  };
}

const SLANG_OR_ENG_STAT_RE = /面板|破防|大招|真伤|吃满|\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// Deliverable 1: battle.allowEvade === false & cannot_flee_encounter
// =============================================================================

describe('R60-C Deliverable 1: allowEvade: false, cannot_flee_encounter headline & non-boss fled distinction', () => {
  it('sets battle.canFlee === false when battle.allowEvade === false, surfaces headline whisper for cannot_flee_encounter, and preserves evadable/boss parity', () => {
    const noFleePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: false,
    }));
    const run = createRun(20261202, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: noFleePack,
    });
    const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
    const battleState = stepIntoEncounter(run, enc, noFleePack);

    expect(battleState.phase).toBe('battle');
    expect(battleState.battle).not.toBeNull();
    expect(battleState.battle!.isBoss).toBe(false);
    expect(battleState.battle!.eliteTrialId).toBeUndefined();
    expect(battleState.battle!.allowEvade).toBe(false);

    // 1. projectBattle sets canFlee === false strictly due to allowEvade === false
    const vmLocked = projectRunStateToViewModel(battleState, { content: noFleePack });
    expect(vmLocked.battle).not.toBeNull();
    expect(vmLocked.battle!.isBoss).toBe(false);
    expect(vmLocked.battle!.isEliteTrial).toBeUndefined();
    expect(vmLocked.battle!.canFlee).toBe(false);

    // 2. Real sim flee step emits action_ignored: cannot_flee_encounter -> crisp classical whisper
    const afterFlee = step(battleState, { type: 'flee' }, noFleePack);
    expect(afterFlee.phase).toBe('battle');
    expect(afterFlee.lastEvents).toEqual([
      {
        type: 'action_ignored',
        inputType: 'flee',
        reason: 'cannot_flee_encounter',
      },
    ]);
    const vmAfterFlee = projectRunStateToViewModel(afterFlee, { content: noFleePack });
    expect(vmAfterFlee.battle?.canFlee).toBe(false);
    expect(vmAfterFlee.latestEventLine).toBe(`#${afterFlee.tick} 此战绝路封锁，不可撤退`);
    expect(vmAfterFlee.latestEventLine).not.toContain('镇守不可撤退');
    expect(findForbiddenTerm(vmAfterFlee.latestEventLine ?? '')).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(vmAfterFlee.latestEventLine ?? '')).toBe(false);

    // 3. Headline priority: cannot_flee_encounter in HEADLINE_ACTION_IGNORED_REASONS beats trailing non-headline events
    const withTrailingEvent: RunState = {
      ...afterFlee,
      lastEvents: [...afterFlee.lastEvents, { type: 'waited', tick: afterFlee.tick }],
    };
    const vmHeadline = projectRunStateToViewModel(withTrailingEvent, { content: noFleePack });
    expect(vmHeadline.latestEventLine).toBe(`#${afterFlee.tick} 此战绝路封锁，不可撤退`);

    // 4. Normal evadable encounter (allowEvade omitted / true) keeps canFlee === true
    const normalRun = createRun(20261202, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const normalEnc = normalRun.dungeon.encounters.find((e) => !e.resolved)!;
    const normalBattle = stepIntoEncounter(normalRun, normalEnc, CONTENT_PACK);
    expect(normalBattle.battle?.allowEvade).toBeUndefined();
    expect(projectRunStateToViewModel(normalBattle, { content: CONTENT_PACK }).battle?.canFlee).toBe(
      true,
    );
  });

  it('distinguishes isBoss vs allowEvade: false in case fled (succeeded: false) so 5F non-boss un-evadable battles never falsely say 镇守不可撤退', () => {
    const noFleePack = makeFloor1Pack((entry) => ({
      ...entry,
      allowEvade: false,
    }));
    const run = createRun(20261203, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: noFleePack,
    });
    const enc = run.dungeon.encounters.find((e) => !e.resolved)!;
    const battleState = stepIntoEncounter(run, enc, noFleePack);

    const failedFleeEvent: SimEvent = {
      type: 'fled',
      succeeded: false,
      hostilityDelta: 0,
    };

    // 1. Non-boss un-evadable battle (isBoss: false, allowEvade: false) -> 此战绝路封锁，不可撤退
    const nonBossFailedFlee: RunState = {
      ...battleState,
      tick: 19,
      battle: {
        ...battleState.battle!,
        isBoss: false,
        allowEvade: false,
      },
      lastEvents: [failedFleeEvent],
    };
    const vmNonBoss = projectRunStateToViewModel(nonBossFailedFlee, { content: noFleePack });
    expect(vmNonBoss.latestEventLine).toBe('#19 此战绝路封锁，不可撤退');
    expect(vmNonBoss.latestEventLine).not.toContain('镇守不可撤退');
    expect(findForbiddenTerm(vmNonBoss.latestEventLine ?? '')).toBeNull();
    expect(SLANG_OR_ENG_STAT_RE.test(vmNonBoss.latestEventLine ?? '')).toBe(false);

    // 2. Boss battle (isBoss: true, even with allowEvade: false) -> 镇守不可撤退 (boss precedence)
    const bossFailedFlee: RunState = {
      ...battleState,
      tick: 20,
      battle: {
        ...battleState.battle!,
        isBoss: true,
        allowEvade: false,
      },
      lastEvents: [failedFleeEvent],
    };
    const vmBoss = projectRunStateToViewModel(bossFailedFlee, { content: noFleePack });
    expect(vmBoss.latestEventLine).toBe('#20 镇守不可撤退');

    // 3. Boss battle without allowEvade -> 镇守不可撤退
    const bossLegacyFailedFlee: RunState = {
      ...battleState,
      tick: 21,
      battle: {
        ...battleState.battle!,
        isBoss: true,
        allowEvade: undefined,
      },
      lastEvents: [failedFleeEvent],
    };
    expect(
      projectRunStateToViewModel(bossLegacyFailedFlee, { content: noFleePack }).latestEventLine,
    ).toBe('#21 镇守不可撤退');

    // 4. Null battle fallback with failed fled event never throws
    const nullBattleFailedFlee: RunState = {
      ...run,
      tick: 22,
      battle: null,
      lastEvents: [failedFleeEvent],
    };
    expect(() =>
      projectRunStateToViewModel(nullBattleFailedFlee, { content: CONTENT_PACK }),
    ).not.toThrow();
    expect(
      projectRunStateToViewModel(nullBattleFailedFlee, { content: CONTENT_PACK }).latestEventLine,
    ).toBe('#22 镇守不可撤退');
  });
});

// =============================================================================
// Deliverable 2: @mon-core [08:35] 16780 Settlement Codex Baseline Honesty
// =============================================================================

describe('R60-C Deliverable 2: Settlement codex starter-baseline honesty (16780 fresh Run-1 0->4 vs 3->4)', () => {
  it('bridges initial HUD 3/72 (+0.4%) and Run-1 settlement 0/72 -> 4/72 (+0% -> +0.6%) across liveAdapter (pre-run & settled meta) and settlementOverlay', () => {
    const total = CONTENT_PACK.species.length;
    const freshMeta: MetaProgress = createDefaultMetaProgress(CONTENT_PACK);
    expect(freshMeta.codex.pactedSpeciesCount).toBe(0);

    // Seed 16780 fresh Run-1 start: HUD immediately shows 3/total (starter-seeded)
    const run1Start = createRun(16780, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(run1Start.codex.pactedSpeciesCount).toBe(3);
    const startVm = projectRunStateToViewModel(run1Start, { content: CONTENT_PACK });
    expect(startVm.codex.boundSpeciesCount).toBe(3);
    expect(startVm.codex.totalSpecies).toBe(total);

    const bp3 = Math.floor((3 * 1000) / total);
    const bp4 = Math.floor((4 * 1000) / total);
    const tenths3 = Math.round(bp3 / 10);
    const tenths4 = Math.round(bp4 / 10);
    const wildDeltaTenths = Math.max(0, tenths4 - tenths3);
    const fmtTenths = (t: number): string => (t % 10 === 0 ? `${t / 10}%` : `${(t / 10).toFixed(1)}%`);
    const starterPctLabel = `+${fmtTenths(tenths3)}`;
    const currPctLabel = `+${fmtTenths(tenths4)}`;
    const wildPctLabel = `+${fmtTenths(wildDeltaTenths)}`;

    // Player pacts 1 wild species (seal_ink) and sees 5 more species, then falls on Floor 2
    const seenOnly = CONTENT_PACK.species
      .filter((s) => !['echo_eave', 'corrode_moss', 'ember_candle', 'seal_ink'].includes(s.id))
      .slice(0, 5)
      .map((s) => s.id);
    const defeatRun1: RunState = {
      ...run1Start,
      phase: 'gameover',
      floor: 2,
      codex: makeCodex(['echo_eave', 'corrode_moss', 'ember_candle', 'seal_ink'], seenOnly, total),
      stats: {
        ...run1Start.stats,
        maxFloorReached: 2,
        stepsTaken: 44,
        battlesWon: 3,
        pactsAttempted: 2,
        pactsSucceeded: 1,
        newlyPactedSpeciesIds: ['seal_ink'],
        deathFloor: 2,
        deathCause: 'corrode_abyss',
      },
    };

    // 1. Pre-run freshMeta (meta.codex.pactedSpeciesCount === 0)
    const vmPreMeta = projectRunStateToViewModel(defeatRun1, {
      content: CONTENT_PACK,
      meta: freshMeta,
    });
    // 2. Post-settled meta (matching ExploreScene.persistProgressAfterStep where meta.codex === 4 AND lastRunSummary.codexBoundBefore === 0)
    const settledRun1Meta = settleRunToMeta(freshMeta, defeatRun1, CONTENT_PACK);
    expect(settledRun1Meta.codex.pactedSpeciesCount).toBe(4);
    expect(settledRun1Meta.lastRunSummary?.codexBoundBefore).toBe(0);
    const vmSettledMeta = projectRunStateToViewModel(defeatRun1, {
      content: CONTENT_PACK,
      meta: settledRun1Meta,
    });

    for (const [label, vm] of [
      ['freshMeta', vmPreMeta],
      ['settledRun1Meta', vmSettledMeta],
    ] as const) {
      const s = vm.settlement!;
      expect(s, label).not.toBeNull();
      expect(s.previousCodexBoundCount, label).toBe(0);
      expect(s.codexBoundCount, label).toBe(4);
      expect(s.codexDiscoveredCount, label).toBe(9);
      expect(s.newlyBoundSpecies, label).toHaveLength(1);
      expect(s.nextRunBonusLabel, label).toBe(currPctLabel);
      expect(s.runBonusDeltaLabel, label).toBe(currPctLabel);

      // Bullet 0 explicitly states 0 -> 4 with 含首发首次入谱 3 种
      expect(s.carryoverBullets?.[0], label).toContain(`已结契 0/${total} → 4/${total}`);
      expect(s.carryoverBullets?.[0], label).toContain('本局新增 +4 种，含首发首次入谱 3 种');

      // Bullet 1 explicitly bridges initial HUD starter resonance (+0.4%) + wild pact resonance (+0.2%) = +0.6%
      expect(s.carryoverBullets?.[1], label).toContain(`+0% → ${currPctLabel}`);
      expect(s.carryoverBullets?.[1], label).toContain(`含首发首次入谱 ${starterPctLabel}`);
      if (wildDeltaTenths > 0) {
        expect(s.carryoverBullets?.[1], label).toContain(`野生新契 ${wildPctLabel}`);
      }
      for (const line of s.carryoverBullets ?? []) {
        expect(findForbiddenTerm(line), `${label}: ${line}`).toBeNull();
        expect(SLANG_OR_ENG_STAT_RE.test(line), `${label}: ${line}`).toBe(false);
      }
    }

    // 3. Render in SettlementOverlay DOM: Card 3 powerSub & unlockBanner explicitly clarify starter baseline!
    activeDom = installFakeDom();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(vmSettledMeta.settlement, vmSettledMeta.codex, false, { reducedMotion: true });

    const metricSubs = activeDom.host.findAllByClass('nc-settlement-metric-sub');
    expect(metricSubs).toHaveLength(3);
    const pactSub = metricSubs[1]!;
    const powerSub = metricSubs[2]!;
    const powerVal = activeDom.host.findByClass('nc-settlement-metric-val--amber')!;
    const banner = activeDom.host.findByClass('nc-settlement-unlock-banner')!;

    // Card 2 stays wild-only
    expect(pactSub.textContent).toBe('新入谱 1 种 · 遗物 0 件');

    // Card 3 meter subtext explicitly explains why 0 -> 4 (+4) includes the 3 starters shown on initial HUD!
    expect(powerSub.textContent).toBe(
      `已结契 0/${total} → 4/${total}（+4，含首发首次入谱 3 种）· 已目击 9/${total}`,
    );
    expect(powerVal.title).toContain('含首发首次入谱 3 种');
    expect(powerVal.getAttribute('aria-label')).toContain('含首发首次入谱 3 种');

    // Unlock banner cleanly separates 野生新契 +1 种 & 首发首次入谱 +3 种
    expect(banner.hidden).toBe(false);
    expect(banner.textContent).toContain('野生新契 +1 种');
    expect(banner.textContent).toContain('首发首次入谱 +3 种');
    expect(banner.textContent).not.toContain('[B]');

    for (const txt of [powerSub.textContent, powerVal.title, banner.textContent]) {
      expect(findForbiddenTerm(txt)).toBeNull();
      expect(SLANG_OR_ENG_STAT_RE.test(txt)).toBe(false);
    }

    overlay.destroy();
  });

  it('clarifies Run-1 defeat with 0 wild pacts (0 -> 3) cleanly across liveAdapter and settlementOverlay without mentioning wild pacts', () => {
    const total = CONTENT_PACK.species.length;
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run1Start = createRun(16780, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const defeatZeroWild: RunState = {
      ...run1Start,
      phase: 'gameover',
      floor: 1,
      stats: {
        ...run1Start.stats,
        maxFloorReached: 1,
        battlesWon: 1,
        pactsAttempted: 1,
        pactsSucceeded: 0,
        newlyPactedSpeciesIds: [],
        deathFloor: 1,
        deathCause: 'party_defeated',
      },
    };

    const settledMeta = settleRunToMeta(freshMeta, defeatZeroWild, CONTENT_PACK);
    const vm = projectRunStateToViewModel(defeatZeroWild, {
      content: CONTENT_PACK,
      meta: settledMeta,
    });
    const s = vm.settlement!;
    const bp3 = Math.floor((3 * 1000) / total);
    const tenths3 = Math.round(bp3 / 10);
    const starterPct = tenths3 % 10 === 0 ? `+${tenths3 / 10}%` : `+${(tenths3 / 10).toFixed(1)}%`;

    expect(s.previousCodexBoundCount).toBe(0);
    expect(s.codexBoundCount).toBe(3);
    expect(s.carryoverBullets?.[0]).toContain(`已结契 0/${total} → 3/${total}`);
    expect(s.carryoverBullets?.[0]).toContain('含首发首次入谱 3 种');
    expect(s.carryoverBullets?.[1]).toContain(`含首发首次入谱 ${starterPct}`);
    expect(s.carryoverBullets?.[1]).not.toContain('野生新契');

    activeDom = installFakeDom();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    overlay.update(s, vm.codex, false, { reducedMotion: true });

    const powerSub = activeDom.host.findAllByClass('nc-settlement-metric-sub')[2]!;
    const boundHead = activeDom.host.findByClass('nc-settlement-bound-title')!;
    const banner = activeDom.host.findByClass('nc-settlement-unlock-banner')!;

    expect(powerSub.textContent).toContain(`已结契 0/${total} → 3/${total}（+3，含首发首次入谱 3 种）`);
    expect(boundHead.textContent).toBe('本局尚未新契野生夜兽（首发首次入谱 3 种已永久保留）');
    expect(banner.textContent).toBe(`✦ 首发首次入谱 +3 种 · 兽谱共鸣提升 ${starterPct}`);

    for (const txt of [powerSub.textContent, boundHead.textContent, banner.textContent]) {
      expect(findForbiddenTerm(txt)).toBeNull();
      expect(SLANG_OR_ENG_STAT_RE.test(txt)).toBe(false);
    }

    overlay.destroy();
  });

  it('guards stale/malformed lastRunSummary and excessive starter gaps so Run-2+ and corrupted inputs never fabricate starter counts', () => {
    const total = CONTENT_PACK.species.length;
    const freshMeta = createDefaultMetaProgress(CONTENT_PACK);
    const run1Start = createRun(16780, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });

    // Run 2 with 7 bound species (1 wild pact this run) paired with a STALE Run-1 meta whose lastRunSummary had codexBoundBefore: 0
    const bound7 = CONTENT_PACK.species.slice(0, 7).map((s) => s.id);
    const run2Defeat: RunState = {
      ...run1Start,
      phase: 'gameover',
      floor: 3,
      codex: makeCodex(bound7, [], total),
      stats: {
        ...run1Start.stats,
        maxFloorReached: 3,
        battlesWon: 6,
        pactsSucceeded: 1,
        newlyPactedSpeciesIds: [bound7[6]!],
        deathFloor: 3,
        deathCause: 'party_defeated',
      },
    };
    const staleRun1Meta = settleRunToMeta(
      freshMeta,
      { ...run1Start, phase: 'gameover', floor: 1 },
      CONTENT_PACK,
    );
    expect(staleRun1Meta.lastRunSummary?.codexBoundBefore).toBe(0);

    const vmStale = projectRunStateToViewModel(run2Defeat, {
      content: CONTENT_PACK,
      meta: staleRun1Meta,
    });
    expect(vmStale.settlement?.previousCodexBoundCount).toBe(6);
    expect(vmStale.settlement?.carryoverBullets?.[0]).toContain(`已结契 6/${total} → 7/${total}`);
    expect(vmStale.settlement?.carryoverBullets?.[0]).not.toContain('含首发首次入谱');
    expect(vmStale.settlement?.carryoverBullets?.[1]).not.toContain('含首发首次入谱');

    // Hostile/malformed lastRunSummary must never throw or emit NaN
    const hostileMeta = {
      ...staleRun1Meta,
      codex: run2Defeat.codex,
      lastRunSummary: {
        outcome: 'gameover',
        floorReached: 3,
        maxFloors: 5,
        battlesWon: 6,
        newlyPactedSpeciesIds: 'not-an-array',
        codexBoundBefore: Number.NaN,
      },
    } as unknown as MetaProgress;
    expect(() =>
      projectRunStateToViewModel(run2Defeat, { content: CONTENT_PACK, meta: hostileMeta }),
    ).not.toThrow();
    const vmHostile = projectRunStateToViewModel(run2Defeat, {
      content: CONTENT_PACK,
      meta: hostileMeta,
    });
    expect(vmHostile.settlement?.previousCodexBoundCount).toBe(6);
    expect(vmHostile.settlement?.carryoverBullets?.[0]).not.toContain('NaN');

    // SettlementOverlay fallback bullets & powerSub guard rawStarterGap > 3 against fabricating starter counts
    activeDom = installFakeDom();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
    });
    const oversizedGapSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 3,
      maxFloor: 5,
      turnsElapsed: 50,
      battlesWon: 5,
      pactsSucceeded: 0,
      pactsAttempted: 0,
      relicsCollected: 1,
      previousCodexBoundCount: 0,
      codexBoundCount: 10,
      codexDiscoveredCount: 12,
      codexTotalSpecies: total,
      nextRunBonusPct: 1.4,
      nextRunBonusLabel: '+1.4%',
      runBonusDeltaLabel: '+1.4%',
      newlyBoundSpecies: [],
      newlyBoundBeasts: [],
    };
    overlay.update(oversizedGapSettlement, vmStale.codex, false, { reducedMotion: true });
    const powerSub = activeDom.host.findAllByClass('nc-settlement-metric-sub')[2]!;
    const growthItem0 = activeDom.host.findAllByClass('nc-settlement-growth-item')[0]!;
    expect(powerSub.textContent).not.toContain('含首发首次入谱');
    expect(growthItem0.textContent).not.toContain('含首发首次入谱');
    overlay.destroy();
  });
});

// =============================================================================
// Static Redlines & Architecture Guardrails
// =============================================================================

describe('R60-C Static Redlines & Guardrails', () => {
  it('enforces zero forbidden terms, zero Math.random, zero deep sim imports, and zero string Map/Set/coord templates in projectDungeon..projectRelics', () => {
    const repoRoot = path.resolve(import.meta.dirname, '..');
    const files = [
      'src/ui/liveAdapter.ts',
      'src/ui/settlementOverlay.ts',
      'tests/r60-allow-evade-and-settlement-baseline.test.ts',
    ] as const;

    for (const rel of files) {
      const src = fs.readFileSync(path.join(repoRoot, rel), 'utf8');
      expect(findForbiddenTerm(src), `${rel} contains forbidden term`).toBeNull();
      if (rel.startsWith('src/')) {
        expect(src, `${rel} must not call Math.random()`).not.toMatch(/\bMath\.random\s*\(/);
        expect(src, `${rel} must not deep-import src/sim/*`).not.toMatch(
          /from\s+['"]\.\.\/sim\/(?!index['"])/,
        );
      }
    }

    const adapterSrc = fs.readFileSync(path.join(repoRoot, 'src/ui/liveAdapter.ts'), 'utf8');
    const fnStart = adapterSrc.indexOf('function projectDungeon(');
    const fnEnd = adapterSrc.indexOf('function projectRelics(', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const slice = adapterSrc.slice(fnStart, fnEnd);
    expect(slice).not.toContain('new Map<string');
    expect(slice).not.toContain('new Set<string');
    expect(slice).not.toMatch(/`\$\{[^}]+\},\$\{[^}]+\}`/);
  });
});
