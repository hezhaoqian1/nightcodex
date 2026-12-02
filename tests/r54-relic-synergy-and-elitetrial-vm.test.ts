import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { PALETTE } from '../src/render/palette';
import {
  EMPTY_RELIC_SYNERGY_EVALUATION,
  RELIC_SYNERGY_TAGS,
  RELIC_SYNERGY_TIER_RULES,
  evaluateRelicSynergies,
} from '../src/sim/battle/relicSynergy';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EliteTrialKind,
  type EliteTrialNode,
  type EliteTrialRewardKind,
  type Point,
  type RelicInstance,
  type RelicSynergyTag,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  RELIC_SYNERGY_TAG_LABELS,
  createLiveViewModelSource,
  evaluateRelicSynergiesReadOnly,
  formatRelicSynergyBonusSummary,
  projectRunStateToViewModel,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountShrineOfferModal } from '../src/ui/shrineOfferModal';
import type {
  DungeonView,
  EliteTrialOfferView,
  FloorTelemetryView,
  MinimapCellView,
  RelicOfferSynergyPreview,
  RelicSynergyBadgeView,
  RoomMarker,
  ShrineOfferOptionView,
  ShrineOfferView,
  UiViewModel,
} from '../src/ui/viewModel';

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object') {
    if (!Object.isFrozen(value)) {
      Object.freeze(value);
    }
    for (const key of Object.keys(value as Record<string, unknown>)) {
      deepFreeze((value as Record<string, unknown>)[key]);
    }
  }
  return value;
}

function makeRelicInst(id: string, active = true): RelicInstance {
  return {
    id,
    active,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function findRelicsWithTag(tag: RelicSynergyTag, count: number): readonly string[] {
  const found: string[] = [];
  for (const r of CONTENT_PACK.relics) {
    if (r.synergyTags.includes(tag)) {
      found.push(r.id);
      if (found.length >= count) {
        break;
      }
    }
  }
  if (found.length < count) {
    throw new Error(`Expected at least ${String(count)} relics with tag "${tag}"`);
  }
  return found;
}

function descendToFloor(initial: RunState, targetFloor: number, content?: ContentPack): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = deepFreeze({
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    });
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepOntoTile(
  state: RunState,
  target: Point,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const blockedEnc = new Set(
    encounters
      .filter((e) => !e.resolved)
      .map((e) => `${String(e.pos.x)},${String(e.pos.y)}`),
  );
  const activeTraps = new Set(
    (state.dungeon.traps ?? [])
      .filter((t) => !t.triggered && !t.disarmed)
      .map((t) => `${String(t.pos.x)},${String(t.pos.y)}`),
  );
  for (const d of DIRS) {
    const px = target.x - d.dx;
    const py = target.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    const key = `${String(px)},${String(py)}`;
    if (tiles[py * width + px] === 'wall' || blockedEnc.has(key) || activeTraps.has(key)) {
      continue;
    }
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = deepFreeze({
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    });
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (
      next.phase === 'battle' ||
      (next.dungeon.playerPos.x === target.x && next.dungeon.playerPos.y === target.y)
    ) {
      return next;
    }
  }
  throw new Error(
    `Could not step onto tile (${String(target.x)}, ${String(target.y)}) on floor ${String(state.floor)}`,
  );
}

function findSeedWithEliteTrial(options: {
  readonly kind?: EliteTrialKind;
  readonly rewardKind?: EliteTrialRewardKind;
  readonly floor?: number;
  readonly extraLoadout?: Partial<Parameters<typeof createRun>[1]>;
  readonly startSeed?: number;
}): { readonly seed: number; readonly state: RunState; readonly trial: EliteTrialNode } {
  const floor = options.floor ?? 1;
  const startSeed = options.startSeed ?? 54_100;
  for (let seed = startSeed; seed < startSeed + 1200; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: Math.max(5, floor),
      eliteTrialMode: true,
      ...(options.extraLoadout ?? {}),
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor, CONTENT_PACK) : base;
    const trial = atFloor.dungeon.eliteTrials?.find(
      (t) =>
        !t.resolved &&
        (options.kind === undefined || t.kind === options.kind) &&
        (options.rewardKind === undefined || t.rewardKind === options.rewardKind),
    );
    if (trial !== undefined) {
      return { seed, state: atFloor, trial };
    }
  }
  throw new Error(
    `No seed found with elite trial kind="${String(options.kind)}" rewardKind="${String(options.rewardKind)}"`,
  );
}

function winBattleViaRealSkills(battleState: RunState): RunState {
  if (battleState.phase !== 'battle' || battleState.battle === null) {
    throw new Error('Expected active battle state');
  }
  const activeIdx = battleState.party.activeIndex;
  const boostedMembers: CreatureInstance[] = battleState.party.members.map((m, idx) => ({
    ...m,
    hp: Math.max(1, Math.floor(m.maxHp / 2)),
    shield: idx === activeIdx ? 999 : m.shield,
    atk: idx === activeIdx ? 500 : m.atk,
    spd: idx === activeIdx ? 99 : m.spd,
  }));
  let cur: RunState = {
    ...battleState,
    party: { ...battleState.party, members: boostedMembers },
  };
  let guard = 0;
  while (cur.phase === 'battle' && cur.battle !== null && guard < 12) {
    guard += 1;
    const targetIdx = cur.battle.enemies.findIndex((e) => e.hp > 0);
    if (targetIdx === -1) break;
    cur = step(deepFreeze(cur), { type: 'use_skill', skillIndex: 0, targetIndex: targetIdx }, CONTENT_PACK);
  }
  return cur;
}

// =============================================================================
// Headless DOM & Canvas Spy Harness for HUD & Modal Tests
// =============================================================================

interface RecordedFillPath {
  readonly fillStyle: string;
}

interface RecordedStroke {
  readonly strokeStyle: string;
  readonly lineWidth: number;
}

interface CanvasSpy {
  readonly ctx: CanvasRenderingContext2D;
  readonly fillPaths: RecordedFillPath[];
  readonly strokes: RecordedStroke[];
  readonly saveCount: () => number;
  readonly restoreCount: () => number;
  readonly maxShadowBlur: () => number;
  readonly nonFiniteCount: () => number;
  reset(): void;
}

function createCanvasSpy(): CanvasSpy {
  let fillStyle = '';
  let strokeStyle = '';
  let lineWidth = 1;
  let shadowBlur = 0;
  let maxShadowBlurVal = 0;
  let saveCalls = 0;
  let restoreCalls = 0;
  let nonFiniteHits = 0;

  const fillPaths: RecordedFillPath[] = [];
  const strokes: RecordedStroke[] = [];

  const checkFinite = (...nums: number[]): void => {
    for (const n of nums) {
      if (!Number.isFinite(n)) nonFiniteHits += 1;
    }
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = String(v);
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = String(v);
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = Number(v);
      checkFinite(lineWidth);
    },
    get shadowBlur() {
      return shadowBlur;
    },
    set shadowBlur(v: number) {
      shadowBlur = Number(v);
      if (shadowBlur > maxShadowBlurVal) maxShadowBlurVal = shadowBlur;
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    setLineDash() {},
    getLineDash: () => [],
    save() {
      saveCalls += 1;
    },
    restore() {
      restoreCalls += 1;
    },
    setTransform(a: number, b: number, c: number, d: number, e: number, f: number) {
      checkFinite(a, b, c, d, e, f);
    },
    translate(x: number, y: number) {
      checkFinite(x, y);
    },
    scale(x: number, y: number) {
      checkFinite(x, y);
    },
    rotate(a: number) {
      checkFinite(a);
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
      strokes.push({ strokeStyle, lineWidth });
    },
    beginPath() {},
    closePath() {},
    moveTo(x: number, y: number) {
      checkFinite(x, y);
    },
    lineTo(x: number, y: number) {
      checkFinite(x, y);
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      checkFinite(x, y, r, s, e);
    },
    ellipse(x: number, y: number, rx: number, ry: number) {
      checkFinite(x, y, rx, ry);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      checkFinite(cpx, cpy, x, y);
    },
    bezierCurveTo(cp1x: number, cp1y: number, cp2x: number, cp2y: number, x: number, y: number) {
      checkFinite(cp1x, cp1y, cp2x, cp2y, x, y);
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite(x, y, w, h);
    },
    clip() {},
    fill() {
      fillPaths.push({ fillStyle });
    },
    stroke() {
      strokes.push({ strokeStyle, lineWidth });
    },
    fillText() {},
    strokeText() {},
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
  };

  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    fillPaths,
    strokes,
    saveCount: () => saveCalls,
    restoreCount: () => restoreCalls,
    maxShadowBlur: () => maxShadowBlurVal,
    nonFiniteCount: () => nonFiniteHits,
    reset() {
      fillPaths.length = 0;
      strokes.length = 0;
      saveCalls = 0;
      restoreCalls = 0;
      maxShadowBlurVal = 0;
      nonFiniteHits = 0;
    },
  };
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public replaceChildrenCalls = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public canvasSpy: CanvasSpy | null = null;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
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
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCalls += 1;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._text = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode instanceof FakeElement) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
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

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (type !== '2d') return null;
    if (this.canvasSpy === null) {
      this.canvasSpy = createCanvasSpy();
    }
    return this.canvasSpy.ctx;
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(token);
      if (hit) return hit;
    }
    return null;
  }

  public findAllByClass(token: string, out: FakeElement[] = []): FakeElement[] {
    if (this.classList.contains(token)) out.push(this);
    for (const c of this.children) c.findAllByClass(token, out);
    return out;
  }
}

interface FakeDomHandle {
  readonly host: FakeElement;
  readonly windowObj: {
    innerWidth: number;
    innerHeight: number;
    devicePixelRatio: number;
  };
  dispatchWindowResize(): void;
  restore(): void;
}

function installFakeDom(dpr = 1): FakeDomHandle {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevHtml = (globalThis as Record<string, unknown>).HTMLElement;

  const host = new FakeElement('div');
  const windowListeners = new Map<string, Set<() => void>>();
  const rafQueue: Array<() => void> = [];

  const windowObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: dpr,
    matchMedia: () => ({ matches: false }),
    addEventListener(type: string, fn: () => void) {
      let set = windowListeners.get(type);
      if (!set) {
        set = new Set();
        windowListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      windowListeners.get(type)?.delete(fn);
    },
    requestAnimationFrame(cb: () => void) {
      rafQueue.push(cb);
      return rafQueue.length;
    },
    cancelAnimationFrame() {},
  };

  const docObj = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener() {},
    removeEventListener() {},
  };

  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: windowObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });

  return {
    host,
    windowObj,
    dispatchWindowResize() {
      for (const fn of windowListeners.get('resize') ?? []) {
        fn();
      }
      while (rafQueue.length > 0) {
        const cb = rafQueue.shift();
        cb?.();
      }
    },
    restore() {
      Object.defineProperty(globalThis, 'document', {
        value: prevDoc,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'window', {
        value: prevWin,
        configurable: true,
        writable: true,
      });
      Object.defineProperty(globalThis, 'HTMLElement', {
        value: prevHtml,
        configurable: true,
        writable: true,
      });
    },
  };
}

let activeDom: FakeDomHandle | null = null;
afterEach(() => {
  vi.restoreAllMocks();
  activeDom?.restore();
  activeDom = null;
});

function buildMinimapDungeon(options?: {
  readonly floor?: number;
  readonly specials?: readonly {
    readonly x: number;
    readonly y: number;
    readonly fog: MinimapCellView['fog'];
    readonly marker: RoomMarker;
  }[];
  readonly floorTelemetry?: FloorTelemetryView;
}): DungeonView {
  const width = 16;
  const height = 16;
  const cells: MinimapCellView[] = [];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const inVisRoom = x >= 2 && x <= 5 && y >= 2 && y <= 4;
      const inExpRoom = x >= 9 && x <= 12 && y >= 8 && y <= 10;
      let fog: MinimapCellView['fog'] = 'hidden';
      let walkable = false;
      let marker: RoomMarker = 'none';

      if (inVisRoom) {
        fog = 'visible';
        walkable = true;
      } else if (inExpRoom) {
        fog = 'explored';
        walkable = true;
      }

      const sp = options?.specials?.find((s) => s.x === x && s.y === y);
      if (sp) {
        fog = sp.fog;
        walkable = true;
        marker = sp.marker;
      }

      cells.push({ x, y, walkable, fog, marker, hasLantern: false });
    }
  }

  return {
    floor: options?.floor ?? 2,
    maxFloor: 5,
    floorTitle: '残碑回廊',
    width,
    height,
    playerX: 3,
    playerY: 3,
    turn: 5,
    exploredPct: 30,
    ...(options?.floorTelemetry !== undefined ? { floorTelemetry: options.floorTelemetry } : {}),
    cells,
  };
}

// =============================================================================
// 1. Relic Synergy ViewModel Parity, Formatting & Offer Previews
// =============================================================================

describe('R54-A Item 1: Relic Synergy ViewModel parity, localized metadata, sorting & offer previews', () => {
  it('mirrors src/sim/battle/relicSynergy.ts bit-for-bit across all 8 tags, 16 tier rules, dedupe, inactive relics, and formats crisp Chinese summaries', () => {
    expect(RELIC_SYNERGY_TAG_LABELS).toEqual({
      corrode: '蚀渊',
      ember: '残薪',
      echo: '幽鸣',
      seal: '刻印',
      bond: '灵契',
      breaker: '破盾',
      sustain: '续命',
      burst: '迸发',
    });

    // Empty / undefined content matches EMPTY_RELIC_SYNERGY_EVALUATION
    expect(evaluateRelicSynergiesReadOnly([], CONTENT_PACK)).toEqual(EMPTY_RELIC_SYNERGY_EVALUATION);
    expect(evaluateRelicSynergiesReadOnly([makeRelicInst(CONTENT_PACK.relics[0]!.id)], undefined)).toEqual(
      EMPTY_RELIC_SYNERGY_EVALUATION,
    );

    // Every single one of the 8 tags across 0, 1, 2, 3, 4 relics matches evaluateRelicSynergies bit-for-bit
    for (const tag of RELIC_SYNERGY_TAGS) {
      const ids = findRelicsWithTag(tag, 4);
      for (const n of [1, 2, 3, 4]) {
        const insts = ids.slice(0, n).map((id) => makeRelicInst(id));
        expect(evaluateRelicSynergiesReadOnly(insts, CONTENT_PACK)).toEqual(
          evaluateRelicSynergies(insts, CONTENT_PACK),
        );
      }

      // Duplicate IDs & inactive relics match sim deduplication exactly
      const dupAndInactive = [
        makeRelicInst(ids[0]!, true),
        makeRelicInst(ids[0]!, true),
        makeRelicInst(ids[1]!, false),
      ];
      expect(evaluateRelicSynergiesReadOnly(dupAndInactive, CONTENT_PACK)).toEqual(
        evaluateRelicSynergies(dupAndInactive, CONTENT_PACK),
      );
    }

    // Combined multi-tag build (multiple active Tier 1 & Tier 2 synergies stacking bonuses)
    const comboIds = Array.from(
      new Set([
        ...findRelicsWithTag('corrode', 3),
        ...findRelicsWithTag('ember', 2),
        ...findRelicsWithTag('echo', 2),
        ...findRelicsWithTag('burst', 3),
      ]),
    );
    const comboInsts = comboIds.map((id) => makeRelicInst(id));
    expect(evaluateRelicSynergiesReadOnly(comboInsts, CONTENT_PACK)).toEqual(
      evaluateRelicSynergies(comboInsts, CONTENT_PACK),
    );

    // Defensive guard against malformed/prototype-key relics
    const malformedRelics = [
      null as unknown as RelicInstance,
      { id: 123 as unknown as string, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      makeRelicInst('__proto__', true),
      makeRelicInst('constructor', true),
    ];
    expect(() => evaluateRelicSynergiesReadOnly(malformedRelics, CONTENT_PACK)).not.toThrow();
    expect(evaluateRelicSynergiesReadOnly(malformedRelics, CONTENT_PACK)).toEqual(
      evaluateRelicSynergies(malformedRelics, CONTENT_PACK),
    );

    // All 16 RELIC_SYNERGY_TIER_RULES format into non-empty integer-% Chinese summaries with zero forbidden terms
    for (const rule of RELIC_SYNERGY_TIER_RULES) {
      const summary = formatRelicSynergyBonusSummary(rule.bonus);
      expect(summary.length).toBeGreaterThan(0);
      expect(summary).not.toMatch(/\.\d+%/);
      expect(findForbiddenTerm(summary)).toBeNull();
    }
    expect(formatRelicSynergyBonusSummary({})).toBe('');
  });

  it('omits relicSynergies, synergyTags & synergyPreviews when relicSynergyMode is inactive (zero legacy snapshot drift)', () => {
    const corrodeIds = findRelicsWithTag('corrode', 3);
    const base = createRun(54001, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const state: RunState = deepFreeze({
      ...base,
      relics: [makeRelicInst(corrodeIds[0]!), makeRelicInst(corrodeIds[1]!)],
      pendingShrineOffer: {
        shrineId: 'shrine_test_off',
        relicIds: [corrodeIds[2]!],
      },
    });
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });

    expect('relicSynergies' in vm).toBe(false);
    expect(vm.relicSynergies).toBeUndefined();
    expect(vm.relics.every((r) => !('synergyTags' in r))).toBe(true);
    expect(vm.shrineOffer?.options.every((o) => !('synergyPreviews' in o))).toBe(true);
  });

  it('projects sorted relicSynergies (tier desc, count desc), RelicView.synergyTags, and ShrineOffer/BattleReward synergyPreviews (0->1, 1->2, 2->3, 3->4, duplicate dedupe)', () => {
    const corrodeIds = findRelicsWithTag('corrode', 4);
    const bondIds = findRelicsWithTag('bond', 3).filter((id) => !corrodeIds.includes(id));
    const emberOnly = CONTENT_PACK.relics.find(
      (r) =>
        r.synergyTags.includes('ember') &&
        !r.synergyTags.includes('corrode') &&
        !r.synergyTags.includes('bond'),
    )!;
    const noCanonicalRelic = CONTENT_PACK.relics.find(
      (r) => !r.synergyTags.some((t) => (RELIC_SYNERGY_TAGS as readonly string[]).includes(t)),
    )!;

    const base = createRun(54002, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      relicSynergyMode: true,
    });

    // Build custom isolated ContentPack for crisp deterministic tag counts
    const customContent: ContentPack = {
      ...CONTENT_PACK,
      relics: [
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_corrode_1',
          name: '蚀甲一',
          synergyTags: ['corrode', 'debuff'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_corrode_2',
          name: '蚀甲二',
          synergyTags: ['corrode'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_corrode_3',
          name: '蚀甲三',
          synergyTags: ['corrode', 'burst'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_corrode_4',
          name: '蚀甲四',
          synergyTags: ['corrode'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_bond_1',
          name: '灵契一',
          synergyTags: ['bond'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_bond_2',
          name: '灵契二',
          synergyTags: ['bond'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_bond_3',
          name: '灵契三',
          synergyTags: ['bond'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_ember_1',
          name: '残薪一',
          synergyTags: ['ember'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_ember_2',
          name: '残薪二',
          synergyTags: ['ember'],
        },
        {
          ...CONTENT_PACK.relics[0]!,
          id: 'syn_sustain_1',
          name: '续命一',
          synergyTags: ['sustain'],
        },
        {
          ...noCanonicalRelic,
          id: 'syn_none',
          name: '无纹灯',
          synergyTags: ['dungeon', 'scout'],
        },
      ],
    };

    // Held: 3 corrode (tier 2), 2 bond (tier 1), 1 ember (tier 0)
    const state: RunState = deepFreeze({
      ...base,
      relics: [
        makeRelicInst('syn_corrode_1'),
        makeRelicInst('syn_corrode_2'),
        makeRelicInst('syn_corrode_3'),
        makeRelicInst('syn_bond_1'),
        makeRelicInst('syn_bond_2'),
        makeRelicInst('syn_ember_1'),
      ],
      pendingShrineOffer: {
        shrineId: 'shrine_synergy_1',
        relicIds: ['syn_bond_3', 'syn_ember_2', 'syn_sustain_1'],
      },
    });

    const vm = projectRunStateToViewModel(state, { content: customContent });
    expect(vm.relicSynergies).toBeDefined();
    const synergies = vm.relicSynergies!;
    // Tier 2 (corrode, count 3) first, then Tier 1 (bond, count 2), then Tier 0 (ember, count 1) & burst (count 1)
    expect(synergies[0]?.tag).toBe('corrode');
    expect(synergies[0]?.tier).toBe(2);
    expect(synergies[0]?.count).toBe(3);
    expect(synergies[0]?.nextThreshold).toBeNull();
    expect(synergies[0]?.pillLabel).toBe('❖ 蚀渊 3件·极鸣');
    expect(synergies[0]?.activeBonusSummary).toContain('引爆伤 +15%');
    expect(synergies[0]?.activeBonusSummary).toContain('全伤 +4%');
    expect(synergies[0]?.nextBonusSummary).toBeNull();

    expect(synergies[1]?.tag).toBe('bond');
    expect(synergies[1]?.tier).toBe(1);
    expect(synergies[1]?.count).toBe(2);
    expect(synergies[1]?.nextThreshold).toBe(3);
    expect(synergies[1]?.pillLabel).toBe('✦ 灵契 2件');
    expect(synergies[1]?.activeBonusSummary).toContain('结契率 +7%');
    expect(synergies[1]?.nextBonusSummary).toContain('结契率 +14%');
    expect(synergies[1]?.tooltip).toContain('满3件极鸣');

    const emberBadge = synergies.find((s) => s.tag === 'ember');
    expect(emberBadge?.tier).toBe(0);
    expect(emberBadge?.count).toBe(1);
    expect(emberBadge?.nextThreshold).toBe(2);

    // RelicView.synergyTags filters strictly to canonical 8 tags
    expect(vm.relics[0]?.synergyTags).toEqual([{ tag: 'corrode', label: '蚀渊' }]);
    expect(vm.relics[2]?.synergyTags).toEqual([
      { tag: 'corrode', label: '蚀渊' },
      { tag: 'burst', label: '迸发' },
    ]);

    // ShrineOfferOptionView.synergyPreviews:
    // Option 0: syn_bond_3 -> bond 2->3 · 升格极鸣 (willActivateTier: 2)
    const optBond = vm.shrineOffer!.options[0]!;
    expect(optBond.synergyPreviews).toHaveLength(1);
    expect(optBond.synergyPreviews![0]).toMatchObject({
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 2,
      nextCount: 3,
      currentTier: 1,
      nextTier: 2,
      willActivateTier: 2,
      threshold: 3,
      chipLabel: '灵契 2→3 · 升格极鸣',
    });
    expect(optBond.synergyPreviews![0]!.bonusSummary).toContain('结契率 +14%');

    // Option 1: syn_ember_2 -> ember 1->2 · 激活共鸣 (willActivateTier: 1)
    const optEmber = vm.shrineOffer!.options[1]!;
    expect(optEmber.synergyPreviews).toHaveLength(1);
    expect(optEmber.synergyPreviews![0]).toMatchObject({
      tag: 'ember',
      tagLabel: '残薪',
      currentCount: 1,
      nextCount: 2,
      currentTier: 0,
      nextTier: 1,
      willActivateTier: 1,
      threshold: 2,
      chipLabel: '残薪 1→2 · 激活共鸣',
    });
    expect(optEmber.synergyPreviews![0]!.bonusSummary).toContain('全伤 +6%');

    // Option 2: syn_sustain_1 -> sustain 0->1（差1共鸣） (willActivateTier: null)
    const optSustain = vm.shrineOffer!.options[2]!;
    expect(optSustain.synergyPreviews).toHaveLength(1);
    expect(optSustain.synergyPreviews![0]).toMatchObject({
      tag: 'sustain',
      tagLabel: '续命',
      currentCount: 0,
      nextCount: 1,
      currentTier: 0,
      nextTier: 0,
      willActivateTier: null,
      threshold: 2,
      chipLabel: '续命 0→1（差1共鸣）',
    });

    // Also test battleReward offer: 3->4 already maxed, duplicate already-owned relic dedupe, and no-canonical-tag relic
    const battleRewardState: RunState = deepFreeze({
      ...base,
      battleRewardMode: true,
      relics: state.relics,
      pendingBattleReward: {
        encounterId: 'enc_elite_syn',
        source: 'elite',
        relicIds: ['syn_corrode_4', 'syn_bond_1', 'syn_none'],
      },
    });
    const brVm = projectRunStateToViewModel(battleRewardState, { content: customContent });
    expect(brVm.shrineOffer?.source).toBe('elite');
    // 3->4 already maxed -> willActivateTier: null
    expect(brVm.shrineOffer!.options[0]!.synergyPreviews![0]).toMatchObject({
      tag: 'corrode',
      currentCount: 3,
      nextCount: 4,
      willActivateTier: null,
      threshold: 3,
    });
    // Duplicate owned syn_bond_1 -> deduplicated by evaluateRelicSynergies (nextCount === currentCount === 2, willActivateTier: null)
    expect(brVm.shrineOffer!.options[1]!.synergyPreviews![0]).toMatchObject({
      tag: 'bond',
      currentCount: 2,
      nextCount: 2,
      willActivateTier: null,
    });
    // No canonical synergy tags -> synergyPreviews omitted
    expect(brVm.shrineOffer!.options[2]!.synergyPreviews).toBeUndefined();

    // Real CONTENT_PACK check (zero exceptions, zero forbidden terms)
    const realState: RunState = deepFreeze({
      ...base,
      relics: [makeRelicInst(corrodeIds[0]!), makeRelicInst(emberOnly.id)],
      pendingShrineOffer: {
        shrineId: 'shrine_real',
        relicIds: [corrodeIds[1]!, bondIds[0] ?? corrodeIds[2]!],
      },
    });
    const realVm = projectRunStateToViewModel(realState, { content: CONTENT_PACK });
    expect(realVm.shrineOffer?.options[0]?.synergyPreviews?.some((p) => p.willActivateTier === 1)).toBe(true);
    for (const opt of realVm.shrineOffer?.options ?? []) {
      for (const p of opt.synergyPreviews ?? []) {
        expect(findForbiddenTerm(p.chipLabel)).toBeNull();
        expect(findForbiddenTerm(p.bonusSummary)).toBeNull();
      }
    }
  });
});

// =============================================================================
// 2. Elite Trial ViewModel, Minimap Anti-Spoiler & Whispers
// =============================================================================

describe('R54-A Item 2: Elite Trial OfferView, anti-spoiler minimap/telemetry & classical whispers', () => {
  it('omits eliteTrialOffer and eliteTrialUnresolved when eliteTrialMode is inactive (zero legacy snapshot drift)', () => {
    const legacy = createRun(54101, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const vm = projectRunStateToViewModel(legacy, { content: CONTENT_PACK });

    expect('eliteTrialOffer' in vm).toBe(false);
    expect(vm.eliteTrialOffer).toBeUndefined();
    expect('eliteTrialUnresolved' in vm.dungeon.floorTelemetry!).toBe(false);
    expect(vm.dungeon.cells.some((c) => c.marker === 'elite')).toBe(false);
  });

  it('gates elite minimap marker & eliteTrialUnresolved behind fog-of-war, preserves encounter/boss precedence, and clears on resolution', () => {
    const { state, trial } = findSeedWithEliteTrial({ startSeed: 54_200 });
    const { width } = state.dungeon;
    const trialIdx = trial.pos.y * width + trial.pos.x;

    // 1. Hidden in fog -> ZERO marker & ZERO eliteTrialUnresolved leak
    const hiddenExplored = [...state.dungeon.explored];
    const hiddenVisible = [...state.dungeon.visible];
    hiddenExplored[trialIdx] = false;
    hiddenVisible[trialIdx] = false;
    const hiddenState: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        explored: hiddenExplored,
        visible: hiddenVisible,
      },
    };
    const hiddenVm = projectRunStateToViewModel(hiddenState, { content: CONTENT_PACK });
    expect(hiddenVm.dungeon.cells[trialIdx]?.fog).toBe('hidden');
    expect(hiddenVm.dungeon.cells[trialIdx]?.marker).toBe('none');
    expect('eliteTrialUnresolved' in hiddenVm.dungeon.floorTelemetry!).toBe(false);

    // 2. Explored (explored=true, visible=false) -> marker='elite' & eliteTrialUnresolved=1
    const exploredOnly = [...hiddenExplored];
    exploredOnly[trialIdx] = true;
    const exploredState: RunState = {
      ...hiddenState,
      dungeon: {
        ...hiddenState.dungeon,
        explored: exploredOnly,
      },
    };
    const exploredVm = projectRunStateToViewModel(exploredState, { content: CONTENT_PACK });
    expect(exploredVm.dungeon.cells[trialIdx]?.fog).toBe('explored');
    expect(exploredVm.dungeon.cells[trialIdx]?.marker).toBe('elite');
    expect(exploredVm.dungeon.floorTelemetry?.eliteTrialUnresolved).toBe(1);

    // 3. Visible encounter/boss standing on trial tile ALWAYS takes precedence over 'elite'
    const visAtTrial = [...hiddenVisible];
    visAtTrial[trialIdx] = true;
    const encOnTrialVm = projectRunStateToViewModel(
      {
        ...exploredState,
        dungeon: {
          ...exploredState.dungeon,
          visible: visAtTrial,
          encounters: [
            ...exploredState.dungeon.encounters,
            {
              id: 'enc_on_trial',
              pos: { ...trial.pos },
              speciesId: 'echo_eave',
              tier: 'common',
              resolved: false,
              aiState: 'chasing',
              aggroRadius: 6,
            },
          ],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(encOnTrialVm.dungeon.cells[trialIdx]?.marker).toBe('encounter');
    expect(encOnTrialVm.dungeon.cells[trialIdx]?.chasing).toBe(true);

    const bossOnTrialVm = projectRunStateToViewModel(
      {
        ...exploredState,
        dungeon: {
          ...exploredState.dungeon,
          visible: visAtTrial,
          encounters: [
            ...exploredState.dungeon.encounters,
            {
              id: 'boss_on_trial',
              pos: { ...trial.pos },
              speciesId: 'echo_eave',
              tier: 'boss',
              resolved: false,
              aiState: 'idle',
              aggroRadius: 7,
            },
          ],
        },
      },
      { content: CONTENT_PACK },
    );
    expect(bossOnTrialVm.dungeon.cells[trialIdx]?.marker).toBe('boss');

    // 4. Resolved trial clears marker and omits eliteTrialUnresolved
    const resolvedVm = projectRunStateToViewModel(
      {
        ...exploredState,
        dungeon: {
          ...exploredState.dungeon,
          eliteTrials: (exploredState.dungeon.eliteTrials ?? []).map((t) =>
            t.id === trial.id ? { ...t, resolved: true } : t,
          ),
        },
      },
      { content: CONTENT_PACK },
    );
    expect(resolvedVm.dungeon.cells[trialIdx]?.marker).toBe('none');
    expect('eliteTrialUnresolved' in resolvedVm.dungeon.floorTelemetry!).toBe(false);

    // 5. Defensive guard against malformed eliteTrials entries
    const malformedVm = projectRunStateToViewModel(
      {
        ...exploredState,
        dungeon: {
          ...exploredState.dungeon,
          eliteTrials: [
            null as unknown as EliteTrialNode,
            {
              id: 'bad_nan',
              pos: { x: Number.NaN, y: 1 },
              kind: 'iron_gauntlet',
              rewardKind: 'rare_relic',
              resolved: false,
            },
            {
              id: 'bad_oob',
              pos: { x: 999, y: -3 },
              kind: 'echo_duel',
              rewardKind: 'high_bond_sigil',
              resolved: false,
            },
          ],
        },
      },
      { content: CONTENT_PACK },
    );
    expect('eliteTrialUnresolved' in malformedVm.dungeon.floorTelemetry!).toBe(false);
  });

  it('projects EliteTrialOfferView accurately for all 3 EliteTrialKinds x 2 RewardKinds, handles exhausted relics & battleRewardMode, and invalidates live source cache', () => {
    const kinds: readonly {
      readonly kind: EliteTrialKind;
      readonly title: string;
      readonly modToken: string;
    }[] = [
      { kind: 'iron_gauntlet', title: '铁壁试炼', modToken: '+6' },
      { kind: 'ember_crucible', title: '烬火熔炉', modToken: '+10%' },
      { kind: 'echo_duel', title: '回声对决', modToken: '+2' },
    ];

    for (const item of kinds) {
      const { state, trial } = findSeedWithEliteTrial({ kind: item.kind, startSeed: 54_400 });
      const entered = stepOntoTile(state, trial.pos, CONTENT_PACK);
      const vm = projectRunStateToViewModel(entered, { content: CONTENT_PACK });

      expect(vm.eliteTrialOffer).toBeDefined();
      const offer = vm.eliteTrialOffer!;
      expect(offer.eliteTrialId).toBe(trial.id);
      expect(offer.kind).toBe(item.kind);
      expect(offer.rewardKind).toBe(trial.rewardKind);
      expect(offer.title).toBe(item.title);
      expect(offer.modifierHeadline).toContain(item.modToken);
      expect(offer.livingCount).toBe(3);
      expect(offer.partyCount).toBe(3);
      expect(findForbiddenTerm(offer.title)).toBeNull();
      expect(findForbiddenTerm(offer.modifierHeadline)).toBeNull();
      expect(findForbiddenTerm(offer.modifierDetail)).toBeNull();
      expect(findForbiddenTerm(offer.rewardHeadline)).toBeNull();
      expect(findForbiddenTerm(offer.rewardDetail)).toBeNull();
    }

    // Check high_bond_sigil specific fields
    const bondSeed = findSeedWithEliteTrial({ rewardKind: 'high_bond_sigil', startSeed: 54_800 });
    const bondEntered = stepOntoTile(bondSeed.state, bondSeed.trial.pos, CONTENT_PACK);
    const bondOffer = projectRunStateToViewModel(bondEntered, { content: CONTENT_PACK }).eliteTrialOffer!;
    expect(bondOffer.rewardKind).toBe('high_bond_sigil');
    expect(bondOffer.pactBonusPct).toBe(15);
    expect(bondOffer.victoryHealPct).toBe(20);
    expect(bondOffer.hostilityRelief).toBe(15);
    expect(bondOffer.isRareRelicOfferChoice).toBe(false);
    expect(bondOffer.rewardHeadline).toContain('+15%');
    expect(bondOffer.rewardHeadline).toContain('20%');
    expect(bondOffer.rewardHeadline).toContain('-15');

    // Check rare_relic with battleRewardMode: true vs false vs all relics owned
    const rareSeed = findSeedWithEliteTrial({
      rewardKind: 'rare_relic',
      extraLoadout: { battleRewardMode: true },
      startSeed: 55_100,
    });
    const rareEntered = stepOntoTile(rareSeed.state, rareSeed.trial.pos, CONTENT_PACK);
    const rareChoiceOffer = projectRunStateToViewModel(rareEntered, { content: CONTENT_PACK }).eliteTrialOffer!;
    expect(rareChoiceOffer.rewardKind).toBe('rare_relic');
    expect(rareChoiceOffer.isRareRelicOfferChoice).toBe(true);
    expect(rareChoiceOffer.hasUnownedRelic).toBe(true);
    expect(rareChoiceOffer.rewardHeadline).toContain('2选1');

    const rareDirectOffer = projectRunStateToViewModel(
      { ...rareEntered, battleRewardMode: false },
      { content: CONTENT_PACK },
    ).eliteTrialOffer!;
    expect(rareDirectOffer.isRareRelicOfferChoice).toBe(false);
    expect(rareDirectOffer.rewardHeadline).toContain('直获');

    const rareExhaustedOffer = projectRunStateToViewModel(
      {
        ...rareEntered,
        relics: CONTENT_PACK.relics.map((r) => makeRelicInst(r.id)),
      },
      { content: CONTENT_PACK },
    ).eliteTrialOffer!;
    expect(rareExhaustedOffer.hasUnownedRelic).toBe(false);
    expect(rareExhaustedOffer.rewardHeadline).toContain('已满');

    // Live source cache invalidation across entry -> leave -> re-enter -> accept -> victory
    let current = bondSeed.state;
    const source = createLiveViewModelSource(() => current, { content: CONTENT_PACK });
    expect(source.getSnapshot().eliteTrialOffer).toBeUndefined();

    // Defensive guards: invalid/blank/mismatched pendingEliteTrialId or wrong phase never produce an offer
    expect(
      projectRunStateToViewModel(
        { ...bondEntered, pendingEliteTrialId: '   ' },
        { content: CONTENT_PACK },
      ).eliteTrialOffer,
    ).toBeUndefined();
    expect(
      projectRunStateToViewModel(
        { ...bondEntered, eliteTrialMode: false },
        { content: CONTENT_PACK },
      ).eliteTrialOffer,
    ).toBeUndefined();
    expect(
      projectRunStateToViewModel(
        {
          ...bondEntered,
          dungeon: {
            ...bondEntered.dungeon,
            eliteTrials: (bondEntered.dungeon.eliteTrials ?? []).map((t) => ({
              ...t,
              kind: 'invalid_kind' as unknown as EliteTrialKind,
            })),
          },
        },
        { content: CONTENT_PACK },
      ).eliteTrialOffer,
    ).toBeUndefined();

    current = stepOntoTile(current, bondSeed.trial.pos, CONTENT_PACK);
    expect(source.getSnapshot().eliteTrialOffer?.eliteTrialId).toBe(bondSeed.trial.id);
    expect(source.getSnapshot().dungeon.floorTelemetry?.eliteTrialUnresolved).toBe(1);

    current = step(current, { type: 'choose_elite_trial', choice: 'leave' }, CONTENT_PACK);
    expect(source.getSnapshot().eliteTrialOffer).toBeUndefined();
    expect(source.getSnapshot().dungeon.floorTelemetry?.eliteTrialUnresolved).toBe(1);

    current = step(current, { type: 'interact' }, CONTENT_PACK);
    expect(source.getSnapshot().eliteTrialOffer?.eliteTrialId).toBe(bondSeed.trial.id);

    current = step(current, { type: 'choose_elite_trial', choice: 'accept' }, CONTENT_PACK);
    expect(current.phase).toBe('battle');
    expect(source.getSnapshot().eliteTrialOffer).toBeUndefined();

    current = winBattleViaRealSkills(current);
    expect(current.phase).toBe('explore');
    expect(source.getSnapshot().dungeon.floorTelemetry?.eliteTrialUnresolved).toBeUndefined();
  });

  it('formats crisp Nightcodex whispers for pending elite trial, elite_trial_entered, all elite_trial_resolved outcomes, and pending_elite_trial_choice', () => {
    const { state, trial } = findSeedWithEliteTrial({ kind: 'iron_gauntlet', startSeed: 55_600 });
    const entered = stepOntoTile(state, trial.pos, CONTENT_PACK);

    // 1. Active pendingEliteTrialId prompt whisper
    const pendingLine = projectRunStateToViewModel(entered, { content: CONTENT_PACK }).latestEventLine;
    expect(pendingLine).toBe('精锐试炼 · [1]迎战试炼 / [2]暂离保留');

    const { pendingEliteTrialId: _omit, ...noPending } = entered;
    const whisperFor = (events: readonly SimEvent[]): string | null =>
      projectRunStateToViewModel(
        {
          ...noPending,
          tick: 24,
          lastEvents: events,
        },
        { content: CONTENT_PACK },
      ).latestEventLine ?? null;

    // 2. elite_trial_entered takes headline priority over trailing waited event
    const enteredLine = whisperFor([
      {
        type: 'elite_trial_entered',
        eliteTrialId: trial.id,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        pos: trial.pos,
      },
      { type: 'waited', tick: 24 },
    ]);
    expect(enteredLine).toContain('#24 ');
    expect(enteredLine).toContain('精锐试炼');
    expect(enteredLine).toContain('铁壁试炼');
    expect(enteredLine).toContain('稀珍遗物');

    // 3. elite_trial_resolved: leave
    const leftLine = whisperFor([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: trial.id,
        kind: 'iron_gauntlet',
        rewardKind: 'rare_relic',
        choice: 'leave',
      },
      { type: 'waited', tick: 24 },
    ]);
    expect(leftLine).toContain('#24 ');
    expect(leftLine).toContain('暂离精锐试炼');

    // 4. elite_trial_resolved: accept + rare_relic with relicId
    const sampleRelic = CONTENT_PACK.relics[0]!;
    const rareRelicLine = whisperFor([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: trial.id,
        kind: 'ember_crucible',
        rewardKind: 'rare_relic',
        choice: 'accept',
        relicId: sampleRelic.id,
      },
    ]);
    expect(rareRelicLine).toContain('烬火熔炉');
    expect(rareRelicLine).toContain(sampleRelic.name);

    // 5. elite_trial_resolved: accept + rare_relic without relicId
    const rareNoRelicLine = whisperFor([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: trial.id,
        kind: 'echo_duel',
        rewardKind: 'rare_relic',
        choice: 'accept',
      },
    ]);
    expect(rareNoRelicLine).toContain('回声对决');
    expect(rareNoRelicLine).toContain('告捷');

    // 6. elite_trial_resolved: accept + high_bond_sigil
    const bondWinLine = whisperFor([
      {
        type: 'elite_trial_resolved',
        eliteTrialId: trial.id,
        kind: 'echo_duel',
        rewardKind: 'high_bond_sigil',
        choice: 'accept',
        healed: 18,
        hostilityDelta: -15,
      },
    ]);
    expect(bondWinLine).toContain('回声对决');
    expect(bondWinLine).toContain('+18');
    expect(bondWinLine).toContain('-15');

    // 7. action_ignored: pending_elite_trial_choice
    const blockedLine = whisperFor([
      { type: 'action_ignored', inputType: 'move', reason: 'pending_elite_trial_choice' },
    ]);
    expect(blockedLine).toContain('精锐试炼');
    expect(blockedLine).toContain('[1]');
    expect(blockedLine).toContain('[2]');

    for (const line of [
      pendingLine,
      enteredLine,
      leftLine,
      rareRelicLine,
      rareNoRelicLine,
      bondWinLine,
      blockedLine,
    ]) {
      expect(line).toBeTruthy();
      expect(findForbiddenTerm(line!)).toBeNull();
    }
  });
});

// =============================================================================
// 3. HUD Relic Synergy Pills & Elite Trial Minimap Legend / Telemetry Chip
// =============================================================================

describe('R54-A Item 3: HUD .nc-synergy-strip pills, memoization & fog-safe 试炼 legend/chip', () => {
  it('hides .nc-synergy-strip when empty/inactive, renders Tier 1 & Tier 2 pills with rich tooltips, and memoizes DOM updates with zero JSON.stringify', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    const synergyStrip = activeDom.host.findByClass('nc-synergy-strip');
    expect(synergyStrip, '.nc-synergy-strip must exist in relic panel DOM').not.toBeNull();
    expect(synergyStrip!.hidden).toBe(true);

    // 1. No active synergies (only tier=0 approaching badge) -> stays hidden & compact
    const approachingOnly: readonly RelicSynergyBadgeView[] = [
      {
        tag: 'corrode',
        label: '蚀渊',
        count: 1,
        tier: 0,
        nextThreshold: 2,
        pillLabel: '蚀渊 1/2',
        activeBonusSummary: '',
        nextBonusSummary: '引爆伤 +8%',
        tooltip: '蚀渊（1/2，差1件激活共鸣）：引爆伤 +8%',
      },
    ];
    hud.update({ ...baseVm, relicSynergies: approachingOnly }, { isPreview: false });
    expect(synergyStrip!.hidden).toBe(true);
    expect(synergyStrip!.children).toHaveLength(0);

    // 2. Active Tier 2 + Tier 1 synergies -> renders crisp pills with modifier class & hover tooltips
    const activeSynergies: readonly RelicSynergyBadgeView[] = [
      {
        tag: 'corrode',
        label: '蚀渊',
        count: 3,
        tier: 2,
        nextThreshold: null,
        pillLabel: '❖ 蚀渊 3件·极鸣',
        activeBonusSummary: '全伤 +4% · 引爆伤 +15%',
        nextBonusSummary: null,
        tooltip: '蚀渊共鸣（3件 · 极鸣已满）：全伤 +4% · 引爆伤 +15%',
      },
      {
        tag: 'bond',
        label: '灵契',
        count: 2,
        tier: 1,
        nextThreshold: 3,
        pillLabel: '✦ 灵契 2件',
        activeBonusSummary: '结契率 +7%',
        nextBonusSummary: '结契率 +14% · 敌方初始敌意 -8',
        tooltip: '灵契共鸣（2件）：结契率 +7%｜满3件极鸣：结契率 +14% · 敌方初始敌意 -8',
      },
      ...approachingOnly,
    ];
    hud.update({ ...baseVm, relicSynergies: activeSynergies }, { isPreview: false });
    expect(synergyStrip!.hidden).toBe(false);
    const pills = synergyStrip!.findAllByClass('nc-synergy-pill');
    expect(pills).toHaveLength(2);
    expect(pills[0]!.classList.contains('nc-synergy-pill--tier2')).toBe(true);
    expect(pills[0]!.textContent).toBe('❖ 蚀渊 3件·极鸣');
    expect(pills[0]!.title).toContain('全伤 +4%');
    expect(pills[1]!.classList.contains('nc-synergy-pill--tier2')).toBe(false);
    expect(pills[1]!.textContent).toBe('✦ 灵契 2件');
    expect(pills[1]!.title).toContain('满3件极鸣');

    // 3. Flat string signature caching skips redundant replaceChildren on identical data
    const callsBefore = synergyStrip!.replaceChildrenCalls;
    hud.update(
      { ...baseVm, relicSynergies: activeSynergies.map((s) => ({ ...s })) },
      { isPreview: false },
    );
    expect(synergyStrip!.replaceChildrenCalls).toBe(callsBefore);
    expect(stringifySpy).not.toHaveBeenCalled();

    // 4. Clearing relicSynergies hides strip cleanly again
    hud.update({ ...baseVm, relicSynergies: undefined }, { isPreview: false });
    expect(synergyStrip!.hidden).toBe(true);
    expect(synergyStrip!.children).toHaveLength(0);

    hud.destroy();
  });

  it('hides 试炼 minimap legend in fog, reveals on explored/visible with dense grid & foeOchre trial crown, renders memoized .nc-floor-chip--elite-trial, and suppresses whisperBar while eliteTrialOffer is open', () => {
    activeDom = installFakeDom(1);
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const legendEl = activeDom.host.findByClass('nc-minimap-legend')!;
    const allLegendItems = activeDom.host.findAllByClass('nc-legend-item');
    const eliteLegendItem = allLegendItems.find((el) => el.dataset.legendMarker === 'elite');
    expect(eliteLegendItem, '试炼 legend item must exist in minimap legend DOM').toBeDefined();
    expect(eliteLegendItem!.textContent).toBe('试炼');
    expect(eliteLegendItem!.hidden).toBe(true);

    const eliteLegendCanvas = eliteLegendItem!.findByClass('nc-legend-canvas')!;
    expect(eliteLegendCanvas.width).toBe(12);
    expect(eliteLegendCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.foeOchre)).toBe(true);
    expect(eliteLegendCanvas.canvasSpy!.saveCount()).toBe(eliteLegendCanvas.canvasSpy!.restoreCount());
    expect(eliteLegendCanvas.canvasSpy!.maxShadowBlur()).toBe(0);
    expect(eliteLegendCanvas.canvasSpy!.nonFiniteCount()).toBe(0);

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;

    // 1. Hidden elite cell in fog -> legend hidden (6 items), dense OFF
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 14, y: 14, fog: 'hidden', marker: 'elite' }],
        }),
      },
      { isPreview: false },
    );
    expect(eliteLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);

    // 2. Discovered elite cell (fog='explored') -> legend reveals (7 items), dense ON, draws foeOchre
    minimapCanvas.canvasSpy!.reset();
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 10, y: 9, fog: 'explored', marker: 'elite' }],
          floorTelemetry: {
            exploredPct: 30,
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            eliteTrialUnresolved: 1,
            stairsStatus: 'undiscovered',
            stairsLabel: '石阶·未寻',
          },
        }),
      },
      { isPreview: false },
    );
    expect(eliteLegendItem!.hidden).toBe(false);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(7);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(true);
    expect(minimapCanvas.canvasSpy!.fillPaths.some((p) => p.fillStyle === PALETTE.foeOchre)).toBe(true);
    expect(minimapCanvas.canvasSpy!.saveCount()).toBe(minimapCanvas.canvasSpy!.restoreCount());

    const telemetryEl = activeDom.host.findByClass('nc-floor-telemetry')!;
    const trialChip = telemetryEl.findByClass('nc-floor-chip--elite-trial');
    expect(trialChip).not.toBeNull();
    expect(trialChip!.textContent).toBe('试炼1');
    expect(trialChip!.dataset.telemetryKind).toBe('elite_trial');
    expect(telemetryEl.getAttribute('aria-label') ?? '').toContain('未决试炼 1 座');

    // 3. DPR resize redraws 试炼 legend canvas cleanly, and clearing elite marker hides legend & chip again
    activeDom.windowObj.devicePixelRatio = 2;
    activeDom.dispatchWindowResize();
    expect(eliteLegendCanvas.width).toBe(24);
    expect(eliteLegendCanvas.height).toBe(24);

    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimapDungeon({
          specials: [{ x: 10, y: 9, fog: 'explored', marker: 'none' }],
          floorTelemetry: {
            exploredPct: 30,
            remainingRoamers: 3,
            discoveredUnclaimedRelics: 0,
            discoveredUnclaimedSanctuaries: 0,
            eliteTrialUnresolved: Number.NaN,
            stairsStatus: 'undiscovered',
            stairsLabel: '石阶·未寻',
          },
        }),
      },
      { isPreview: false },
    );
    expect(eliteLegendItem!.hidden).toBe(true);
    expect(allLegendItems.filter((el) => !el.hidden)).toHaveLength(6);
    expect(legendEl.classList.contains('nc-minimap-legend--dense')).toBe(false);
    expect(telemetryEl.findByClass('nc-floor-chip--elite-trial')).toBeNull();

    // 4. Active eliteTrialOffer suppresses whisperBar while modal is open
    const whisperBar = activeDom.host.findByClass('nc-whisper-bar')!;
    const sampleOffer: EliteTrialOfferView = {
      eliteTrialId: 'elite_trial_f1_0',
      floor: 1,
      kind: 'iron_gauntlet',
      rewardKind: 'rare_relic',
      title: '铁壁试炼',
      tag: '重盾守阵',
      modifierHeadline: '双精锐阵 · 全敌开场护盾 +6',
      modifierDetail: '迎战前后排双精锐异兽；敌方全员开场护盾 +6（前锋另享 +4 基础护盾），宜先破盾压弱。',
      rewardBadge: '秘藏珍遗',
      rewardHeadline: '胜后启封稀珍战利（2选1）',
      rewardDetail: '克敌取胜后可于 2 件稀珍优先遗物中择一留用（亦可跳过）。',
      floorHostility: 0,
      livingCount: 3,
      partyCount: 3,
      isRareRelicOfferChoice: true,
      hasUnownedRelic: true,
      pactBonusPct: 0,
      victoryHealPct: 0,
      hostilityRelief: 0,
    };
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        latestEventLine: '精锐试炼 · [1]迎战试炼 / [2]暂离保留',
        eliteTrialOffer: sampleOffer,
      },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(true);

    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        latestEventLine: '#25 暂离精锐试炼 · 旁按 [E] 可再启',
        eliteTrialOffer: null,
      },
      { isPreview: false },
    );
    expect(whisperBar.hidden).toBe(false);
    expect(whisperBar.textContent).toBe('#25 暂离精锐试炼 · 旁按 [E] 可再启');

    hud.destroy();
    expect(eliteLegendCanvas.width).toBe(0);
    expect(eliteLegendCanvas.height).toBe(0);
  });
});

// =============================================================================
// 4. Shrine / Elite / Boss Reward Modal Synergy Preview Badges
// =============================================================================

describe('R54-A Item 4: ShrineOfferModal .nc-shrine-synergy-row chips, placement & signature caching', () => {
  it('renders activate, max, and neutral synergy chips between card title and effects box, omits row when empty, and caches via flat signature without JSON.stringify', () => {
    activeDom = installFakeDom(1);
    const modal = mountShrineOfferModal(activeDom.host as unknown as HTMLElement, {
      onPick: vi.fn(),
      onSkip: vi.fn(),
    });
    const stringifySpy = vi.spyOn(JSON, 'stringify');

    const activatePreview: RelicOfferSynergyPreview = {
      tag: 'corrode',
      tagLabel: '蚀渊',
      currentCount: 1,
      nextCount: 2,
      currentTier: 0,
      nextTier: 1,
      willActivateTier: 1,
      threshold: 2,
      chipLabel: '蚀渊 1→2 · 激活共鸣',
      bonusSummary: '引爆伤 +8%',
    };
    const maxPreview: RelicOfferSynergyPreview = {
      tag: 'bond',
      tagLabel: '灵契',
      currentCount: 2,
      nextCount: 3,
      currentTier: 1,
      nextTier: 2,
      willActivateTier: 2,
      threshold: 3,
      chipLabel: '灵契 2→3 · 升格极鸣',
      bonusSummary: '结契率 +14% · 敌方初始敌意 -8',
    };
    const neutralPreview: RelicOfferSynergyPreview = {
      tag: 'ember',
      tagLabel: '残薪',
      currentCount: 0,
      nextCount: 1,
      currentTier: 0,
      nextTier: 0,
      willActivateTier: null,
      threshold: 2,
      chipLabel: '残薪 0→1（差1共鸣）',
      bonusSummary: '全伤 +6% · 血耗 -15%',
    };

    const options: readonly ShrineOfferOptionView[] = [
      {
        id: 'rel_opt_1',
        name: '蚀铜残炉',
        category: 'combat',
        upside: '腐蚀 +1 层',
        downside: '承伤 +9%',
        charges: null,
        active: true,
        synergyPreviews: [activatePreview, neutralPreview],
      },
      {
        id: 'rel_opt_2',
        name: '朱砂契绳',
        category: 'pact',
        upside: '结契率 +18%',
        downside: '直伤 -17%',
        charges: null,
        active: true,
        synergyPreviews: [maxPreview],
      },
      {
        id: 'rel_opt_3',
        name: '夜巡竹灯',
        category: 'dungeon',
        upside: '视野 +1',
        downside: '敌意 +5',
        charges: null,
        active: true,
      },
    ];

    const offer: ShrineOfferView = {
      shrineId: 'shrine_preview_1',
      source: 'elite',
      options,
    };
    modal.update(offer);

    const cardsRow = activeDom.host.findByClass('nc-shrine-cards')!;
    const cards = cardsRow.children;
    expect(cards).toHaveLength(3);

    // Card 0: .nc-shrine-synergy-row placed strictly between .nc-shrine-name and .nc-shrine-effects
    const card0 = cards[0]!;
    const card0Classes = card0.children.map((c) => c.className.split(/\s+/)[0]);
    expect(card0Classes).toEqual([
      'nc-shrine-card-head',
      'nc-shrine-name',
      'nc-shrine-synergy-row',
      'nc-shrine-effects',
      'nc-shrine-card-cta',
    ]);
    const card0Chips = card0.findAllByClass('nc-shrine-synergy-chip');
    expect(card0Chips).toHaveLength(2);
    expect(card0Chips[0]!.classList.contains('nc-shrine-synergy-chip--activate')).toBe(true);
    expect(card0Chips[0]!.textContent).toBe('蚀渊 1→2 · 激活共鸣');
    expect(card0Chips[0]!.title).toContain('引爆伤 +8%');
    expect(card0Chips[1]!.classList.contains('nc-shrine-synergy-chip--activate')).toBe(false);
    expect(card0Chips[1]!.classList.contains('nc-shrine-synergy-chip--max')).toBe(false);
    expect(card0Chips[1]!.textContent).toBe('残薪 0→1（差1共鸣）');

    // Card 1: --max chip
    const card1Chips = cards[1]!.findAllByClass('nc-shrine-synergy-chip');
    expect(card1Chips).toHaveLength(1);
    expect(card1Chips[0]!.classList.contains('nc-shrine-synergy-chip--max')).toBe(true);
    expect(card1Chips[0]!.textContent).toBe('灵契 2→3 · 升格极鸣');

    // Card 2: no synergyPreviews -> row omitted cleanly
    expect(cards[2]!.findByClass('nc-shrine-synergy-row')).toBeNull();

    // Identical offer skips DOM rebuild (cached via flat string signature)
    const snapshotCards = [...cardsRow.children];
    modal.update({ ...offer, options: options.map((o) => ({ ...o })) });
    expect(cardsRow.children).toEqual(snapshotCards);

    // Mutating ONLY synergyPreviews invalidates signature and rebuilds cleanly
    const upgradedOptions: readonly ShrineOfferOptionView[] = [
      {
        ...options[0]!,
        synergyPreviews: [maxPreview],
      },
      options[1]!,
      options[2]!,
    ];
    modal.update({ ...offer, options: upgradedOptions });
    expect(cardsRow.children[0]).not.toBe(snapshotCards[0]);
    expect(cardsRow.children[0]!.findAllByClass('nc-shrine-synergy-chip')[0]!.classList.contains('nc-shrine-synergy-chip--max')).toBe(true);
    expect(stringifySpy).not.toHaveBeenCalled();

    modal.destroy();
  });
});

// =============================================================================
// 5. Static Architectural & Originality Guardrails Across Owned Files
// =============================================================================

describe('R54-A Item 5: Static hygiene (zero forbidden terms, zero Math.random, zero JSON.stringify in HUD/Modal, zero deep sim imports)', () => {
  it('enforces strict hygiene across all 5 R54-A owned files', () => {
    const ownedUiFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/shrineOfferModal.ts',
    ] as const;

    for (const rel of [...ownedUiFiles, 'tests/r54-relic-synergy-and-elitetrial-vm.test.ts']) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(findForbiddenTerm(text), `Forbidden term found in ${rel}`).toBeNull();
    }

    for (const rel of ownedUiFiles) {
      const text = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(text, `Math.random forbidden in ${rel}`).not.toMatch(/\bMath\.random\b/);
      // Strict sim boundary: only ../sim/index imports allowed in src/ui/**
      for (const m of text.matchAll(/(?:from\s+|import\s*\(?)\s*['"]([^'"]+)['"]/g)) {
        const spec = m[1] ?? '';
        const deepSim = /(?:^|\/)sim\/(.+)$/.exec(spec);
        if (deepSim !== null) {
          expect(deepSim[1], `${rel} has forbidden deep sim import "${spec}"`).toBe('index');
        }
      }
    }

    expect(
      fs.readFileSync(path.resolve(process.cwd(), 'src/ui/hud.ts'), 'utf8'),
    ).not.toContain('JSON.stringify');
    expect(
      fs.readFileSync(path.resolve(process.cwd(), 'src/ui/shrineOfferModal.ts'), 'utf8'),
    ).not.toContain('JSON.stringify');
  });
});
