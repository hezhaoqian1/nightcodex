/**
 * Regression Guards for `github/main @ d26e422` (updated for `main @ 717a7cd`):
 * - Guard #1 (`4dd5ab7 + d26e422 + cc02159`): Browser default 7-mode boot (incl. `battleRewardMode`), `?legacy=1` fallback, per-flag overrides & `createRun`/save roundtrip
 * - Guard #2 (`4ab8cfd`): Core R30 save guard (invalid shape + oversized non-clobber), re-signed inner whitelists (`BattleState` + `SimEvent`), `enterBattle` early promotion, and ContentPack permutation invariance (`rollDeterministicAffixes` & `buildDungeonConfig`)
 * - Guard #3 (`7466d2d` / R50 + R51): Pact passive safety (`on_enter` & `on_turn_end`), honest `bonusBp` projection + mounted HUD 5th chip (`契修` full & `.nc-binding-factors--compact` `▲契+N%`/`▼契-N%`), 3-pass `renderMinimap` + `isCorridor`, `sanctuaryModal.ts` copy & CVD `.nc-condition-pill--unmet`
 * - Guard #4 (`91bebfe + 48d19af`): FX R4 Audio cue anti-stacking & multi-element peak headroom (`< 1.0`), VFX Split 1 five-element hit choreography, `< 3Hz (334ms)` flash governor, row-bounded frost ring (`<= 58px` back / `<= 88px` front), `reducedMotion` 0-particle allocation, `beginTurnStep()` delayed cleanup, and `statusAura` `reducedStimulus` dampening + `dense >= 3`
 * - Guard #5 (`8a01bd4 + 1e7d5cf + 9498a1e`): World `DungeonRenderCell.isCorridor` + 8-neighbor isolated-pillar exclusion & full-vs-incremental cache parity, 7px `exit`/`entrance` emblem clearance & lintel slot integrity, and 5F explicit `kind: 'boss'` (`tier: 'boss'`) `boss_locks_stairs` + `isBoss` end-to-end lifecycle
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

import {
  AUDIO_GAIN_DEFAULTS,
  NightcodexAudio,
  PENTATONIC_D_HZ,
  type CombatAudioTier,
} from '../../src/audio/synth';
import { CONTENT_PACK } from '../../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT, type FogState, type Point2D } from '../../src/render/coords';
import { drawRoomMarker } from '../../src/render/emblems';
import { buildSkillVfxCatalog, resolveSimEventSkillId } from '../../src/render/fxSkillCatalog';
import { PALETTE, contrastRatio, hexToRgb, type ElementId } from '../../src/render/palette';
import { drawUnitStatusAuras, type UnitStatusAuraInput } from '../../src/render/statusAura';
import {
  disposeTileCaches,
  drawDungeonTile,
  drawDungeonViewport,
  type DungeonRenderCell,
  type DungeonRenderView,
} from '../../src/render/tiles';
import { BattleVfxDirector } from '../../src/render/vfx';
import {
  BROWSER_PREVIEW_RUN_MODE_FLAGS,
  DEFAULT_BROWSER_RUN_MODE_FLAGS,
  buildBrowserRunModeLoadoutPatch,
  resolveBrowserRunModeFlags,
} from '../../src/save/browserModes';
import {
  RUN_STORAGE_KEY,
  SAVE_SCHEMA_VERSION,
  loadRunSave,
  saveRunState,
  type StorageLike,
} from '../../src/save/storage';
import { rollDeterministicAffixes } from '../../src/sim/battle/index';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type PactConditionDef,
  type RelicInstance,
  type RunState,
  type SimEvent,
  type StarterCreatureSpec,
  type TileKind,
} from '../../src/sim/index';
import { createRngCursor, createRngState } from '../../src/sim/rng';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import { mountSanctuaryModal } from '../../src/ui/sanctuaryModal';
import type {
  BattleEventKind,
  BattleEventView,
  DungeonView,
  MinimapCellView,
  SanctuaryPromptView,
  StatusEffectView,
  UnitClanTelemetryView,
} from '../../src/ui/viewModel';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const MAX_RUN_SAVE_CHARS = 1024 * 1024;
const ALL_ELEMENTS: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
const DEFAULT_STARTERS: readonly StarterCreatureSpec[] = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
];
const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

// =============================================================================
// Shared Harnesses (Storage, Sim Helpers, FakeDOM, Audio Mock, Canvas Recorders)
// =============================================================================

function createMemoryStorage(): { readonly storage: StorageLike; readonly store: Map<string, string> } {
  const store = new Map<string, string>();
  const storage: StorageLike = {
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
  return { storage, store };
}

/**
 * Writes a tampered RunState into storage AFTER recomputing a valid `stateHash`
 * so `loadRunSave` genuinely exercises structural / inner-whitelist validation
 * rather than failing early on `hash_mismatch`.
 */
function loadResignedTamperedRun(tamperedState: unknown): ReturnType<typeof loadRunSave> {
  const { storage } = createMemoryStorage();
  const payload = {
    schemaVersion: SAVE_SCHEMA_VERSION,
    savedAt: 1_700_000_000_000,
    stateHash: stateHash(tamperedState as RunState),
    state: tamperedState,
  };
  storage.setItem(RUN_STORAGE_KEY, JSON.stringify(payload));
  return loadRunSave(storage);
}

function stepOntoTile(
  state: RunState,
  target: { readonly x: number; readonly y: number },
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles } = state.dungeon;
  for (const { dir, dx, dy } of DIRS) {
    const nx = target.x - dx;
    const ny = target.y - dy;
    if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
    if (tiles[ny * width + nx] === 'wall') continue;
    if (state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === nx && e.pos.y === ny)) {
      continue;
    }
    const positioned: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: nx, y: ny },
      },
    };
    return step(positioned, { type: 'move', dir }, content);
  }
  throw new Error(`No walkable non-encounter neighbor for (${target.x},${target.y})`);
}

function enterEncounterBattle(
  state: RunState,
  encounter?: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const target = encounter ?? state.dungeon.encounters.find((e) => !e.resolved);
  if (target === undefined) {
    throw new Error('No unresolved encounter on floor');
  }
  const entered = stepOntoTile(state, target.pos, content);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering ${target.id}, got ${entered.phase}`);
  }
  return entered;
}

function descendToFloor(
  seed: number,
  targetFloor: number,
  content: ContentPack = CONTENT_PACK,
  overrides: Partial<Parameters<typeof createRun>[1]> = {},
): RunState {
  let state = createRun(seed, {
    starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
    maxFloors: Math.max(5, targetFloor),
    content,
    ...overrides,
  });
  for (let floor = 1; floor < targetFloor; floor += 1) {
    state = step(
      {
        ...state,
        dungeon: {
          ...state.dungeon,
          stairsUnlocked: true,
          playerPos: state.dungeon.stairsPos,
        },
      },
      { type: 'descend' },
      content,
    );
  }
  return state;
}

function deterministicPermute<T>(items: readonly T[], salt: number): T[] {
  const out = [...items];
  const cursor = createRngCursor(createRngState(salt));
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = cursor.nextUint32() % (i + 1);
    const tmp = out[i]!;
    out[i] = out[j]!;
    out[j] = tmp;
  }
  return out;
}

function makeUnitFromContent(
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown speciesId: ${speciesId}`);
  }
  return {
    uid: overrides.uid ?? `unit_${speciesId}`,
    speciesId: sp.id,
    element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan,
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? sp.baseStats.maxHp,
    maxHp: overrides.maxHp ?? sp.baseStats.maxHp,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? sp.baseStats.atk,
    def: overrides.def ?? sp.baseStats.def,
    spd: overrides.spd ?? sp.baseStats.spd,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? sp.baseHostility,
    skillIds: overrides.skillIds ?? [...sp.skillIds],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function withSyntheticBattle(
  base: RunState,
  overrides: {
    readonly enemies: readonly CreatureInstance[];
    readonly partyMembers: readonly CreatureInstance[];
    readonly activeIndex?: number;
    readonly relics?: readonly RelicInstance[];
    readonly floorHostility?: number;
    readonly bonusBp?: number;
    readonly bondCondition?: PactConditionDef | null;
    readonly conditionMet?: boolean;
  },
): RunState {
  const activeIndex = overrides.activeIndex ?? 0;
  const syncedMembers = overrides.partyMembers.map((m, idx) => ({
    ...m,
    row: idx === activeIndex ? ('front' as const) : ('back' as const),
  }));
  const primary = overrides.enemies[0]!;
  const floorHostility = overrides.floorHostility ?? 0;
  const effectiveHostility = Math.max(0, floorHostility + primary.hostility);
  const sp = CONTENT_PACK.species.find((s) => s.id === primary.speciesId);
  const baseBp = sp?.basePactBp ?? 2500;
  const sameClanCount = syncedMembers.filter((m) => m.hp > 0 && m.clan === primary.clan).length;
  const weaknessBp = primary.weakness * 800;
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = effectiveHostility * 50;
  const bonusBp = overrides.bonusBp ?? 0;
  const chanceBp = Math.max(
    500,
    Math.min(9500, baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + bonusBp),
  );
  const battle: BattleState = {
    turn: 1,
    encounterId: 'enc_reg_r50',
    enemies: overrides.enemies,
    enemyIntents: [
      {
        actorUid: primary.uid,
        skillId: primary.skillIds[0] ?? 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 6,
      },
    ],
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: {},
    pactAttempts: 0,
    maxPactAttempts: 3,
    pactTargetUid: primary.uid,
    pactFactors: {
      weakness: primary.weakness,
      sameClanCount,
      hostility: effectiveHostility,
      chanceBp,
      breakdown: {
        baseBp,
        weaknessBp,
        sameClanBp,
        hostilityPenaltyBp,
        ...(bonusBp !== 0 ? { bonusBp } : {}),
      },
      bondCondition: overrides.bondCondition ?? null,
      conditionMet: overrides.conditionMet ?? true,
    },
    awaitingAction: 'player',
    isBoss: false,
  };
  return {
    ...base,
    phase: 'battle',
    floorHostility,
    relics: overrides.relics ?? [],
    party: {
      ...base.party,
      members: syncedMembers,
      activeIndex,
    },
    battle,
  };
}

// -----------------------------------------------------------------------------
// Headless Fake DOM + Minimap Recording Canvas (Guard #3)
// -----------------------------------------------------------------------------

interface RecordedMinimapOp {
  readonly index: number;
  readonly kind: 'fillRect' | 'strokeRect' | 'stroke' | 'fill' | 'arc' | 'save' | 'restore';
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number;
}

class MinimapCanvasSpy {
  public readonly ops: RecordedMinimapOp[] = [];
  public readonly ctx: CanvasRenderingContext2D;

  constructor() {
    const self = this;
    const pushOp = (
      kind: RecordedMinimapOp['kind'],
      extra?: Partial<Omit<RecordedMinimapOp, 'index' | 'kind'>>,
    ): void => {
      self.ops.push({ index: self.ops.length, kind, ...extra });
    };
    this.ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      globalAlpha: 1,
      shadowBlur: 0,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      setLineDash() {},
      getLineDash: () => [],
      save() {
        pushOp('save');
      },
      restore() {
        pushOp('restore');
      },
      setTransform() {},
      translate() {},
      scale() {},
      rotate() {},
      clearRect() {},
      fillRect(x: number, y: number, w: number, h: number) {
        pushOp('fillRect', { x, y, w, h });
      },
      strokeRect(x: number, y: number, w: number, h: number) {
        pushOp('strokeRect', { x, y, w, h });
      },
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      arc(x: number, y: number) {
        pushOp('arc', { x, y });
      },
      ellipse() {},
      rect() {},
      clip() {},
      fill() {
        pushOp('fill');
      },
      stroke() {
        pushOp('stroke');
      },
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 20 }),
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
    } as unknown as CanvasRenderingContext2D;
  }

  public reset(): void {
    this.ops.length = 0;
  }
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  public readonly canvasSpy: MinimapCanvasSpy | null;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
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
    this.canvasSpy = this.tagName === 'CANVAS' ? new MinimapCanvasSpy() : null;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode;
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
    if (child.parentNode !== null) {
      const prevIdx = child.parentNode.children.indexOf(child);
      if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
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

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public blur(): void {}
  public focus(): void {}

  public contains(other: FakeElement | null): boolean {
    let cur = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public querySelectorAll(_sel: string): FakeElement[] {
    return [];
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' && type === '2d' && this.canvasSpy ? this.canvasSpy.ctx : null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledGlobalEnv {
  readonly restore: () => void;
}

let activeGlobalEnv: InstalledGlobalEnv | null = null;

function installFakeHudDom(): { readonly host: FakeElement; readonly restore: () => void } {
  const prevWin = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const prevHtml = Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement');
  const prevEl = Object.getOwnPropertyDescriptor(globalThis, 'Element');

  const host = new FakeElement('div');
  const fakeDoc = {
    activeElement: null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
  };

  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWin, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });

  const restore = (): void => {
    const restoreProp = (key: string, desc: PropertyDescriptor | undefined): void => {
      if (desc === undefined) Reflect.deleteProperty(globalThis, key);
      else Object.defineProperty(globalThis, key, desc);
    };
    restoreProp('window', prevWin);
    restoreProp('document', prevDoc);
    restoreProp('HTMLElement', prevHtml);
    restoreProp('Element', prevEl);
  };
  activeGlobalEnv = { restore };
  return { host, restore };
}

// -----------------------------------------------------------------------------
// Headless WebAudio Mock (Guard #4)
// -----------------------------------------------------------------------------

interface ScheduledPoint {
  readonly kind: 'set' | 'linear' | 'exp' | 'hold';
  readonly value: number;
  readonly time: number;
}

class MockAudioParam {
  public readonly events: Array<{ readonly kind: string; readonly value: number | null; readonly time: number }> = [];
  private intrinsicValue: number;
  private schedule: ScheduledPoint[] = [];

  constructor(
    defaultValue: number,
    private readonly getCurrentTime: () => number,
  ) {
    this.intrinsicValue = defaultValue;
  }

  public get value(): number {
    return this.evaluateAt(this.getCurrentTime());
  }

  public set value(next: number) {
    this.intrinsicValue = next;
  }

  public setValueAtTime(value: number, time: number): this {
    this.insert({ kind: 'set', value, time });
    this.events.push({ kind: 'setValueAtTime', value, time });
    return this;
  }

  public linearRampToValueAtTime(value: number, time: number): this {
    this.insert({ kind: 'linear', value, time });
    this.events.push({ kind: 'linearRampToValueAtTime', value, time });
    return this;
  }

  public exponentialRampToValueAtTime(value: number, time: number): this {
    this.insert({ kind: 'exp', value, time });
    this.events.push({ kind: 'exponentialRampToValueAtTime', value, time });
    return this;
  }

  public cancelAndHoldAtTime(cancelTime: number): this {
    const held = this.evaluateAt(cancelTime);
    this.schedule = this.schedule.filter((pt) => pt.time <= cancelTime);
    this.insert({ kind: 'hold', value: held, time: cancelTime });
    this.events.push({ kind: 'cancelAndHoldAtTime', value: null, time: cancelTime });
    return this;
  }

  public cancelScheduledValues(cancelTime: number): this {
    this.schedule = this.schedule.filter((pt) => pt.time < cancelTime);
    this.events.push({ kind: 'cancelScheduledValues', value: null, time: cancelTime });
    return this;
  }

  public evaluateAt(timeSec: number): number {
    let prevVal = this.intrinsicValue;
    let prevTime = 0;
    for (const pt of this.schedule) {
      if (pt.time <= timeSec) {
        prevVal = pt.value;
        prevTime = pt.time;
        continue;
      }
      if (pt.kind === 'linear' && pt.time > prevTime) {
        return prevVal + ((pt.value - prevVal) * (timeSec - prevTime)) / (pt.time - prevTime);
      }
      if (pt.kind === 'exp' && pt.time > prevTime && prevVal > 0 && pt.value > 0) {
        return prevVal * Math.pow(pt.value / prevVal, (timeSec - prevTime) / (pt.time - prevTime));
      }
      return prevVal;
    }
    return prevVal;
  }

  private insert(pt: ScheduledPoint): void {
    this.schedule.push(pt);
    this.schedule.sort((a, b) => a.time - b.time);
  }
}

class MockAudioNode {
  public readonly connectionHistory: unknown[] = [];
  public connect<T>(dest: T): T {
    this.connectionHistory.push(dest);
    return dest;
  }
  public disconnect(): void {}
}

class MockGainNode extends MockAudioNode {
  public readonly gain: MockAudioParam;
  constructor(getTime: () => number) {
    super();
    this.gain = new MockAudioParam(1, getTime);
  }
}

class MockCompressorNode extends MockAudioNode {
  public readonly threshold: MockAudioParam;
  public readonly knee: MockAudioParam;
  public readonly ratio: MockAudioParam;
  public readonly attack: MockAudioParam;
  public readonly release: MockAudioParam;
  constructor(getTime: () => number) {
    super();
    this.threshold = new MockAudioParam(-24, getTime);
    this.knee = new MockAudioParam(30, getTime);
    this.ratio = new MockAudioParam(12, getTime);
    this.attack = new MockAudioParam(0.003, getTime);
    this.release = new MockAudioParam(0.25, getTime);
  }
}

class MockFilterNode extends MockAudioNode {
  public type: BiquadFilterType = 'lowpass';
  public readonly frequency: MockAudioParam;
  public readonly Q: MockAudioParam;
  constructor(getTime: () => number) {
    super();
    this.frequency = new MockAudioParam(350, getTime);
    this.Q = new MockAudioParam(1, getTime);
  }
}

class MockOscNode extends MockAudioNode {
  public type: OscillatorType = 'sine';
  public readonly frequency: MockAudioParam;
  public onended: unknown = null;
  public startTime: number | null = null;
  public stopTime: number | null = null;
  constructor(private readonly getTime: () => number) {
    super();
    this.frequency = new MockAudioParam(440, getTime);
  }
  public start(when = 0): void {
    this.startTime = when;
  }
  public stop(when?: number): void {
    this.stopTime = when ?? this.getTime();
  }
}

class MockBuffer {
  public readonly duration: number;
  private readonly channels: Float32Array[];
  constructor(
    public readonly numberOfChannels: number,
    public readonly length: number,
    public readonly sampleRate: number,
  ) {
    this.duration = length / sampleRate;
    this.channels = Array.from({ length: numberOfChannels }, () => new Float32Array(length));
  }
  public getChannelData(ch: number): Float32Array {
    return this.channels[ch]!;
  }
}

class MockBufferSourceNode extends MockAudioNode {
  public buffer: MockBuffer | null = null;
  public loop = false;
  public onended: unknown = null;
  public startTime: number | null = null;
  public startDuration: number | undefined = undefined;
  public stopTime: number | null = null;
  constructor(private readonly getTime: () => number) {
    super();
  }
  public start(when = 0, _offset = 0, duration?: number): void {
    this.startTime = when;
    this.startDuration = duration;
  }
  public stop(when?: number): void {
    this.stopTime = when ?? this.getTime();
  }
}

class MockAudioContext {
  public state: AudioContextState = 'running';
  public currentTime: number;
  public readonly sampleRate = 44100;
  public readonly destination = new MockAudioNode();
  public readonly gains: MockGainNode[] = [];
  public readonly compressors: MockCompressorNode[] = [];
  public readonly oscs: MockOscNode[] = [];
  public readonly bufs: MockBufferSourceNode[] = [];
  public readonly allNodes: MockAudioNode[] = [];

  constructor(initialTimeSec = 3.0) {
    this.currentTime = initialTimeSec;
  }
  public asAudioContext(): AudioContext {
    return this as unknown as AudioContext;
  }
  public advanceTime(dt: number): void {
    this.currentTime += dt;
  }
  public resume(): Promise<void> {
    this.state = 'running';
    return Promise.resolve();
  }
  public close(): Promise<void> {
    this.state = 'closed';
    return Promise.resolve();
  }
  public createGain(): MockGainNode {
    const n = new MockGainNode(() => this.currentTime);
    this.gains.push(n);
    this.allNodes.push(n);
    return n;
  }
  public createDynamicsCompressor(): MockCompressorNode {
    const n = new MockCompressorNode(() => this.currentTime);
    this.compressors.push(n);
    this.allNodes.push(n);
    return n;
  }
  public createBiquadFilter(): MockFilterNode {
    const n = new MockFilterNode(() => this.currentTime);
    this.allNodes.push(n);
    return n;
  }
  public createOscillator(): MockOscNode {
    const n = new MockOscNode(() => this.currentTime);
    this.oscs.push(n);
    this.allNodes.push(n);
    return n;
  }
  public createBuffer(ch: number, len: number, sr: number): MockBuffer {
    return new MockBuffer(ch, len, sr);
  }
  public createBufferSource(): MockBufferSourceNode {
    const n = new MockBufferSourceNode(() => this.currentTime);
    this.bufs.push(n);
    this.allNodes.push(n);
    return n;
  }
  public getBusNodes(): { readonly sfxGain: MockGainNode; readonly ambienceGain: MockGainNode } {
    const compressor = this.compressors[0]!;
    const masterGain = this.gains.find((g) => g.connectionHistory.includes(compressor))!;
    const feeders = this.gains.filter((g) => g !== masterGain && g.connectionHistory.includes(masterGain));
    const sfxGain = feeders.find((g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.sfx) < 1e-6)!;
    const ambienceGain = feeders.find(
      (g) => Math.abs(g.gain.evaluateAt(0) - AUDIO_GAIN_DEFAULTS.ambience) < 1e-6,
    )!;
    return { sfxGain, ambienceGain };
  }
}

interface AudioVoiceCapture {
  readonly oscs: readonly MockOscNode[];
  readonly bufs: readonly MockBufferSourceNode[];
  readonly gains: readonly MockGainNode[];
}

function captureAudioVoice(
  ctx: MockAudioContext,
  invoke: () => boolean,
): { readonly played: boolean; readonly capture: AudioVoiceCapture } {
  const o0 = ctx.oscs.length;
  const b0 = ctx.bufs.length;
  const g0 = ctx.gains.length;
  const played = invoke();
  return {
    played,
    capture: {
      oscs: ctx.oscs.slice(o0),
      bufs: ctx.bufs.slice(b0),
      gains: ctx.gains.slice(g0),
    },
  };
}

function measureSummedPeakIntoSfxBus(
  ctx: MockAudioContext,
  captures: readonly AudioVoiceCapture[],
): number {
  const { sfxGain } = ctx.getBusNodes();
  const collectChains = (node: MockAudioNode, gains: MockGainNode[], seen: Set<MockAudioNode>): MockGainNode[][] => {
    if (node === sfxGain) return [[...gains]];
    if (seen.has(node)) return [];
    seen.add(node);
    const nextGains = node instanceof MockGainNode ? [...gains, node] : gains;
    const out: MockGainNode[][] = [];
    for (const next of node.connectionHistory) {
      if (next instanceof MockAudioNode) {
        out.push(...collectChains(next, nextGains, seen));
      }
    }
    seen.delete(node);
    return out;
  };

  interface Branch {
    readonly start: number;
    readonly end: number;
    readonly gains: readonly MockGainNode[];
  }
  const branches: Branch[] = [];
  const sampleTimes = new Set<number>();
  let minT = Number.POSITIVE_INFINITY;
  let maxT = 0;

  for (const cap of captures) {
    for (const src of [...cap.oscs, ...cap.bufs]) {
      const start = src.startTime ?? 0;
      const end =
        src instanceof MockBufferSourceNode ? start + (src.startDuration ?? 0) : (src.stopTime ?? start);
      if (end <= start) continue;
      minT = Math.min(minT, start);
      maxT = Math.max(maxT, end);
      for (const gains of collectChains(src, [], new Set())) {
        branches.push({ start, end, gains });
        sampleTimes.add(start);
        for (const g of gains) {
          for (const ev of g.gain.events) {
            if (ev.time >= start && ev.time <= end) sampleTimes.add(ev.time);
          }
        }
      }
    }
  }
  if (!Number.isFinite(minT) || maxT <= minT) return 0;
  for (let t = minT; t <= maxT; t += 0.002) {
    sampleTimes.add(t);
  }
  let peak = 0;
  for (const t of sampleTimes) {
    let total = 0;
    for (const br of branches) {
      if (t < br.start || t >= br.end) continue;
      let amp = 1;
      for (const g of br.gains) amp *= Math.max(0, g.gain.evaluateAt(t));
      total += amp;
    }
    if (total > peak) peak = total;
  }
  return peak;
}

// -----------------------------------------------------------------------------
// Canvas Recorders (VFX, StatusAura, Emblems, World Tiles)
// -----------------------------------------------------------------------------

interface RecordedGradient {
  readonly stops: Array<{ readonly offset: number; readonly color: string }>;
  addColorStop(offset: number, color: string): void;
}

type PaintVal = string | RecordedGradient;

function parseStyleAlpha(style: PaintVal): number {
  if (typeof style !== 'string') {
    return Math.max(0, ...style.stops.map((s) => parseStyleAlpha(s.color)));
  }
  const m = /rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)/i.exec(style);
  return m?.[1] !== undefined ? Number(m[1]) : 1;
}

function isPureWhiteStyle(style: PaintVal): boolean {
  if (typeof style !== 'string') return style.stops.some((s) => isPureWhiteStyle(s.color));
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return (
    low === '#fff' ||
    low === '#ffffff' ||
    low === 'white' ||
    low === 'rgb(255,255,255)' ||
    low.startsWith('rgba(255,255,255,')
  );
}

function isWarmIvoryStyle(style: PaintVal): boolean {
  if (typeof style !== 'string') return style.stops.some((s) => isWarmIvoryStyle(s.color));
  const low = style.trim().toLowerCase().replace(/\s+/g, '');
  return low === '#fff6df' || low.startsWith('rgba(255,246,223,') || low === 'rgb(255,246,223)';
}

interface VfxCanvasRecorder {
  readonly ctx: CanvasRenderingContext2D;
  readonly opNames: string[];
  readonly worldPts: Point2D[];
  readonly arcs: Array<{ readonly worldX: number; readonly worldY: number; readonly worldRadius: number }>;
  readonly ellipses: Array<{
    readonly worldX: number;
    readonly worldY: number;
    readonly worldRx: number;
    readonly worldRy: number;
  }>;
  readonly paints: Array<{
    readonly op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
    readonly style: PaintVal;
    readonly effectiveAlpha: number;
  }>;
  readonly beziers: () => number;
  readonly nonFiniteCalls: string[];
  readonly domainViolations: string[];
  readonly saveDepth: () => number;
}

function createVfxRecorder(): VfxCanvasRecorder {
  const opNames: string[] = [];
  const worldPts: Point2D[] = [];
  const arcs: Array<{ worldX: number; worldY: number; worldRadius: number }> = [];
  const ellipses: Array<{ worldX: number; worldY: number; worldRx: number; worldRy: number }> = [];
  const paints: Array<{
    op: 'fill' | 'stroke' | 'fillRect' | 'strokeRect';
    style: PaintVal;
    effectiveAlpha: number;
  }> = [];
  const nonFiniteCalls: string[] = [];
  const domainViolations: string[] = [];

  let depth = 0;
  let bezierCount = 0;
  let m = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
  let fillStyle: PaintVal = PALETTE.inkDeep;
  let strokeStyle: PaintVal = PALETTE.inkDeep;
  let globalAlpha = 1;
  let lineWidth = 1;
  const stack: Array<{
    mat: typeof m;
    fillStyle: PaintVal;
    strokeStyle: PaintVal;
    globalAlpha: number;
    lineWidth: number;
  }> = [];

  const toWorld = (x: number, y: number): Point2D => ({
    x: m.a * x + m.c * y + m.e,
    y: m.b * x + m.d * y + m.f,
  });
  const checkFinite = (label: string, vals: readonly number[]): void => {
    for (let i = 0; i < vals.length; i += 1) {
      if (!Number.isFinite(vals[i])) nonFiniteCalls.push(`${label}[${i}]=${String(vals[i])}`);
    }
  };
  const makeGrad = (coords: readonly number[]): RecordedGradient => {
    checkFinite('gradient', coords);
    const stops: Array<{ offset: number; color: string }> = [];
    return {
      stops,
      addColorStop(offset: number, color: string) {
        checkFinite('stop', [offset]);
        if (offset < 0 || offset > 1) domainViolations.push(`stop:${offset}`);
        stops.push({ offset, color });
      },
    };
  };

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: PaintVal) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: PaintVal) {
      strokeStyle = v;
    },
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      checkFinite('globalAlpha', [v]);
      if (v < 0 || v > 1) domainViolations.push(`globalAlpha:${v}`);
      globalAlpha = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      checkFinite('lineWidth', [v]);
      if (v <= 0) domainViolations.push(`lineWidth:${v}`);
      lineWidth = v;
    },
    globalCompositeOperation: 'source-over',
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    font: '12px sans-serif',
    textAlign: 'start',
    textBaseline: 'alphabetic',
    save() {
      depth += 1;
      stack.push({ mat: { ...m }, fillStyle, strokeStyle, globalAlpha, lineWidth });
      opNames.push('save');
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        m = prev.mat;
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        globalAlpha = prev.globalAlpha;
        lineWidth = prev.lineWidth;
      }
      opNames.push('restore');
    },
    translate(tx: number, ty: number) {
      checkFinite('translate', [tx, ty]);
      m = { ...m, e: m.a * tx + m.c * ty + m.e, f: m.b * tx + m.d * ty + m.f };
      opNames.push('translate');
    },
    scale(sx: number, sy: number) {
      checkFinite('scale', [sx, sy]);
      m = { ...m, a: m.a * sx, b: m.b * sx, c: m.c * sy, d: m.d * sy };
      opNames.push('scale');
    },
    rotate(ang: number) {
      checkFinite('rotate', [ang]);
      const cos = Math.cos(ang);
      const sin = Math.sin(ang);
      m = {
        a: m.a * cos + m.c * sin,
        b: m.b * cos + m.d * sin,
        c: m.c * cos - m.a * sin,
        d: m.d * cos - m.b * sin,
        e: m.e,
        f: m.f,
      };
      opNames.push('rotate');
    },
    beginPath() {
      opNames.push('beginPath');
    },
    closePath() {
      opNames.push('closePath');
    },
    moveTo(x: number, y: number) {
      checkFinite('moveTo', [x, y]);
      worldPts.push(toWorld(x, y));
      opNames.push('moveTo');
    },
    lineTo(x: number, y: number) {
      checkFinite('lineTo', [x, y]);
      worldPts.push(toWorld(x, y));
      opNames.push('lineTo');
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      checkFinite('quadraticCurveTo', [cx, cy, x, y]);
      worldPts.push(toWorld(x, y));
      opNames.push('quadraticCurveTo');
    },
    bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number) {
      checkFinite('bezierCurveTo', [c1x, c1y, c2x, c2y, x, y]);
      bezierCount += 1;
      worldPts.push(toWorld(x, y));
      opNames.push('bezierCurveTo');
    },
    arc(x: number, y: number, r: number, sa: number, ea: number) {
      checkFinite('arc', [x, y, r, sa, ea]);
      if (r < 0) domainViolations.push(`arc:${r}`);
      const w = toWorld(x, y);
      const sf = Math.max(Math.hypot(m.a, m.b), Math.hypot(m.c, m.d));
      arcs.push({ worldX: w.x, worldY: w.y, worldRadius: r * sf });
      opNames.push('arc');
    },
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, sa: number, ea: number) {
      checkFinite('ellipse', [x, y, rx, ry, rot, sa, ea]);
      if (rx < 0 || ry < 0) domainViolations.push(`ellipse:${rx},${ry}`);
      const w = toWorld(x, y);
      ellipses.push({
        worldX: w.x,
        worldY: w.y,
        worldRx: rx * Math.hypot(m.a, m.b),
        worldRy: ry * Math.hypot(m.c, m.d),
      });
      opNames.push('ellipse');
    },
    rect(x: number, y: number, w: number, h: number) {
      checkFinite('rect', [x, y, w, h]);
      opNames.push('rect');
    },
    clip() {
      opNames.push('clip');
    },
    setLineDash(seg: readonly number[]) {
      checkFinite('setLineDash', seg);
    },
    fill() {
      paints.push({ op: 'fill', style: fillStyle, effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle) });
      opNames.push('fill');
    },
    stroke() {
      paints.push({
        op: 'stroke',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
      });
      opNames.push('stroke');
    },
    fillRect(x: number, y: number, w: number, h: number) {
      checkFinite('fillRect', [x, y, w, h]);
      paints.push({
        op: 'fillRect',
        style: fillStyle,
        effectiveAlpha: globalAlpha * parseStyleAlpha(fillStyle),
      });
      opNames.push('fillRect');
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      checkFinite('strokeRect', [x, y, w, h]);
      paints.push({
        op: 'strokeRect',
        style: strokeStyle,
        effectiveAlpha: globalAlpha * parseStyleAlpha(strokeStyle),
      });
      opNames.push('strokeRect');
    },
    clearRect(x: number, y: number, w: number, h: number) {
      checkFinite('clearRect', [x, y, w, h]);
      opNames.push('clearRect');
    },
    fillText(_t: string, x: number, y: number) {
      checkFinite('fillText', [x, y]);
      opNames.push('fillText');
    },
    strokeText(_t: string, x: number, y: number) {
      checkFinite('strokeText', [x, y]);
      opNames.push('strokeText');
    },
    measureText: (t: string) => ({ width: t.length * 10 }),
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => makeGrad([x0, y0, x1, y1]),
    createRadialGradient: (x0: number, y0: number, r0: number, x1: number, y1: number, r1: number) =>
      makeGrad([x0, y0, r0, x1, y1, r1]),
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    opNames,
    worldPts,
    arcs,
    ellipses,
    paints,
    beziers: () => bezierCount,
    nonFiniteCalls,
    domainViolations,
    saveDepth: () => depth,
  };
}

interface StatusAuraPaint {
  readonly kind: 'fill' | 'stroke';
  readonly style: string;
  readonly points: readonly Point2D[];
  readonly quadratics: number;
  readonly arcs: ReadonlyArray<{ readonly start: number; readonly end: number }>;
  readonly closed: boolean;
}

function createStatusAuraRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly opLog: string[];
  readonly paints: StatusAuraPaint[];
  readonly saveDepth: () => number;
} {
  const opLog: string[] = [];
  const paints: StatusAuraPaint[] = [];
  let depth = 0;
  let fillStyle: string = PALETTE.inkDeep;
  let strokeStyle: string = PALETTE.inkDeep;
  let lineWidth = 1;
  let lineDash: number[] = [];
  let points: Point2D[] = [];
  let quadratics = 0;
  let arcs: Array<{ start: number; end: number }> = [];
  let closed = false;
  const stack: Array<{ fillStyle: string; strokeStyle: string; lineWidth: number; lineDash: number[] }> = [];

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: string) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: string) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    lineDashOffset: 0,
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineDash: [...lineDash] });
      opLog.push('save');
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        fillStyle = prev.fillStyle;
        strokeStyle = prev.strokeStyle;
        lineWidth = prev.lineWidth;
        lineDash = prev.lineDash;
      }
      opLog.push('restore');
    },
    setLineDash(seg: number[]) {
      lineDash = [...seg];
      opLog.push(`dash:${seg.join(',')}`);
    },
    beginPath() {
      points = [];
      quadratics = 0;
      arcs = [];
      closed = false;
      opLog.push('beginPath');
    },
    closePath() {
      closed = true;
      opLog.push('closePath');
    },
    moveTo(x: number, y: number) {
      points.push({ x, y });
      opLog.push(`M:${x.toFixed(3)},${y.toFixed(3)}`);
    },
    lineTo(x: number, y: number) {
      points.push({ x, y });
      opLog.push(`L:${x.toFixed(3)},${y.toFixed(3)}`);
    },
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number) {
      quadratics += 1;
      points.push({ x, y });
      opLog.push(`Q:${cpx.toFixed(3)},${cpy.toFixed(3)},${x.toFixed(3)},${y.toFixed(3)}`);
    },
    arc(x: number, y: number, r: number, start: number, end: number) {
      arcs.push({ start, end });
      opLog.push(`A:${x.toFixed(3)},${y.toFixed(3)},${r.toFixed(3)},${start.toFixed(3)},${end.toFixed(3)}`);
    },
    ellipse(x: number, y: number, rx: number, ry: number, _rot: number, s: number, e: number) {
      opLog.push(`E:${x.toFixed(3)},${y.toFixed(3)},${rx.toFixed(3)},${ry.toFixed(3)},${s.toFixed(3)},${e.toFixed(3)}`);
    },
    fill() {
      paints.push({
        kind: 'fill',
        style: fillStyle,
        points: [...points],
        quadratics,
        arcs: [...arcs],
        closed,
      });
      opLog.push(`fill:${fillStyle}`);
    },
    stroke() {
      paints.push({
        kind: 'stroke',
        style: strokeStyle,
        points: [...points],
        quadratics,
        arcs: [...arcs],
        closed,
      });
      opLog.push(`stroke:${strokeStyle}`);
    },
  } as unknown as CanvasRenderingContext2D;

  return { ctx, opLog, paints, saveDepth: () => depth };
}

interface RecordedTileOp {
  readonly op: string;
  readonly geometry: string;
  readonly style?: string;
  readonly lineCap?: CanvasLineCap;
  readonly lineJoin?: CanvasLineJoin;
}

interface TileRecordingCtx {
  readonly ctx: CanvasRenderingContext2D;
  readonly ops: RecordedTileOp[];
  readonly counts: { clearRect: number; drawImage: number; stroke: number };
  readonly getSaveDepth: () => number;
  readonly reset: () => void;
}

function createTileRecordingCtx(): TileRecordingCtx {
  const ops: RecordedTileOp[] = [];
  const counts = { clearRect: 0, drawImage: 0, stroke: 0 };
  let depth = 0;
  let fillStyle: unknown = '';
  let strokeStyle: unknown = '';
  let lineWidth = 1;
  let lineCap: CanvasLineCap = 'butt';
  let lineJoin: CanvasLineJoin = 'miter';
  let globalAlpha = 1;
  let globalCompositeOperation = 'source-over';
  let tx = 0;
  let ty = 0;
  const stack: Array<{
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: CanvasLineCap;
    lineJoin: CanvasLineJoin;
    globalAlpha: number;
    globalCompositeOperation: string;
    tx: number;
    ty: number;
  }> = [];

  const fmtStyle = (v: unknown): string =>
    typeof v === 'string'
      ? v
      : v !== null && typeof v === 'object' && '__gradKey' in v
        ? String((v as { __gradKey: string }).__gradKey)
        : 'obj';

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v: unknown) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v: unknown) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: CanvasLineCap) {
      lineCap = v;
    },
    get lineJoin() {
      return lineJoin;
    },
    set lineJoin(v: CanvasLineJoin) {
      lineJoin = v;
    },
    miterLimit: 10,
    get globalAlpha() {
      return globalAlpha;
    },
    set globalAlpha(v: number) {
      globalAlpha = v;
    },
    get globalCompositeOperation() {
      return globalCompositeOperation;
    },
    set globalCompositeOperation(v: string) {
      globalCompositeOperation = v;
    },
    save() {
      depth += 1;
      stack.push({ fillStyle, strokeStyle, lineWidth, lineCap, lineJoin, globalAlpha, globalCompositeOperation, tx, ty });
      ops.push({ op: 'save', geometry: 'save' });
    },
    restore() {
      depth -= 1;
      const p = stack.pop();
      if (p) {
        fillStyle = p.fillStyle;
        strokeStyle = p.strokeStyle;
        lineWidth = p.lineWidth;
        lineCap = p.lineCap;
        lineJoin = p.lineJoin;
        globalAlpha = p.globalAlpha;
        globalCompositeOperation = p.globalCompositeOperation;
        tx = p.tx;
        ty = p.ty;
      }
      ops.push({ op: 'restore', geometry: 'restore' });
    },
    translate(x: number, y: number) {
      tx += x;
      ty += y;
      ops.push({ op: 'translate', geometry: `translate(${x.toFixed(1)},${y.toFixed(1)})` });
    },
    scale(sx: number, sy: number) {
      ops.push({ op: 'scale', geometry: `scale(${sx.toFixed(2)},${sy.toFixed(2)})` });
    },
    rotate(a: number) {
      ops.push({ op: 'rotate', geometry: `rotate(${a.toFixed(2)})` });
    },
    beginPath() {
      ops.push({ op: 'beginPath', geometry: 'beginPath' });
    },
    closePath() {
      ops.push({ op: 'closePath', geometry: 'closePath' });
    },
    moveTo(x: number, y: number) {
      ops.push({ op: 'moveTo', geometry: `moveTo(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})` });
    },
    lineTo(x: number, y: number) {
      ops.push({ op: 'lineTo', geometry: `lineTo(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})` });
    },
    quadraticCurveTo(cx: number, cy: number, x: number, y: number) {
      ops.push({
        op: 'qCurve',
        geometry: `qCurve(${(cx + tx).toFixed(1)},${(cy + ty).toFixed(1)},${(x + tx).toFixed(1)},${(y + ty).toFixed(1)})`,
      });
    },
    bezierCurveTo() {
      ops.push({ op: 'bezier', geometry: 'bezier' });
    },
    arc(x: number, y: number, r: number, s: number, e: number) {
      ops.push({
        op: 'arc',
        geometry: `arc(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${r.toFixed(1)},${s.toFixed(2)},${e.toFixed(2)})`,
      });
    },
    rect(x: number, y: number, w: number, h: number) {
      ops.push({
        op: 'rect',
        geometry: `rect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
      });
    },
    clip() {
      ops.push({ op: 'clip', geometry: 'clip' });
    },
    clearRect(x: number, y: number, w: number, h: number) {
      counts.clearRect += 1;
      ops.push({ op: 'clearRect', geometry: `clearRect(${x.toFixed(1)},${y.toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})` });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      ops.push({
        op: 'fillRect',
        geometry: `fillRect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
        style: fmtStyle(fillStyle),
      });
    },
    strokeRect(x: number, y: number, w: number, h: number) {
      counts.stroke += 1;
      ops.push({
        op: 'strokeRect',
        geometry: `strokeRect(${(x + tx).toFixed(1)},${(y + ty).toFixed(1)},${w.toFixed(1)},${h.toFixed(1)})`,
        style: fmtStyle(strokeStyle),
        lineCap,
        lineJoin,
      });
    },
    fill() {
      ops.push({ op: 'fill', geometry: 'fill', style: fmtStyle(fillStyle) });
    },
    stroke() {
      counts.stroke += 1;
      ops.push({ op: 'stroke', geometry: 'stroke', style: fmtStyle(strokeStyle), lineCap, lineJoin });
    },
    drawImage(_img: unknown, dx: number, dy: number) {
      counts.drawImage += 1;
      ops.push({ op: 'drawImage', geometry: `drawImage(${dx.toFixed(1)},${dy.toFixed(1)})` });
    },
    setLineDash(seg: readonly number[]) {
      ops.push({ op: 'setLineDash', geometry: `setLineDash(${seg.length})` });
    },
    createLinearGradient(x0: number, y0: number, x1: number, y1: number) {
      const stops: string[] = [];
      const grad = {
        __gradKey: `L(${Math.round(x0)},${Math.round(y0)},${Math.round(x1)},${Math.round(y1)})`,
        addColorStop(o: number, c: string) {
          stops.push(`${o}:${c}`);
          grad.__gradKey = `L(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
    createRadialGradient() {
      const stops: string[] = [];
      const grad = {
        __gradKey: 'R()',
        addColorStop(o: number, c: string) {
          stops.push(`${o}:${c}`);
          grad.__gradKey = `R(${stops.join(',')})`;
        },
      };
      return grad as unknown as CanvasGradient;
    },
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    ops,
    counts,
    getSaveDepth: () => depth,
    reset: () => {
      ops.length = 0;
      counts.clearRect = 0;
      counts.drawImage = 0;
      counts.stroke = 0;
    },
  };
}

interface SpyCanvas {
  width: number;
  height: number;
  readonly ctxHandle: TileRecordingCtx;
  getContext(kind: string): CanvasRenderingContext2D | null;
}

function installTileSpyDom(): {
  readonly findStaticCanvas: () => SpyCanvas | undefined;
  readonly restore: () => void;
} {
  const prevDoc = Object.getOwnPropertyDescriptor(globalThis, 'document');
  const canvases: SpyCanvas[] = [];
  const fakeDoc = {
    createElement(tag: string) {
      if (tag.toLowerCase() === 'canvas') {
        const ctxHandle = createTileRecordingCtx();
        const canvas: SpyCanvas = {
          width: 0,
          height: 0,
          ctxHandle,
          getContext: (kind: string) => (kind === '2d' ? ctxHandle.ctx : null),
        };
        canvases.push(canvas);
        return canvas;
      }
      return {};
    },
  };
  Object.defineProperty(globalThis, 'document', { value: fakeDoc, configurable: true, writable: true });
  const restore = (): void => {
    if (prevDoc === undefined) Reflect.deleteProperty(globalThis, 'document');
    else Object.defineProperty(globalThis, 'document', prevDoc);
  };
  activeGlobalEnv = { restore };
  return {
    findStaticCanvas: () => canvases.find((c) => c.width > VIEWPORT.width && c.height > VIEWPORT.height),
    restore,
  };
}

function extractTileClipBlock(
  ops: readonly RecordedTileOp[],
  tx: number,
  ty: number,
  tileSize: number,
): RecordedTileOp[] {
  const targetRect = `rect(${tx.toFixed(1)},${ty.toFixed(1)},${tileSize.toFixed(1)},${tileSize.toFixed(1)})`;
  let lastBlock: RecordedTileOp[] | null = null;
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]?.op !== 'save') continue;
    let k = i + 1;
    if (ops[k]?.op === 'setLineDash') k += 1;
    if (
      ops[k]?.op === 'beginPath' &&
      ops[k + 1]?.op === 'rect' &&
      ops[k + 1]?.geometry === targetRect &&
      ops[k + 2]?.op === 'clip' &&
      ops[k + 3]?.op !== 'clearRect'
    ) {
      let depth = 1;
      const block: RecordedTileOp[] = [ops[i]!];
      for (let j = i + 1; j < ops.length && depth > 0; j += 1) {
        const cur = ops[j]!;
        if (cur.op === 'save') depth += 1;
        else if (cur.op === 'restore') depth -= 1;
        block.push(cur);
      }
      lastBlock = block;
    }
  }
  if (lastBlock === null) {
    throw new Error(`Expected clipped tile block ${targetRect} in static canvas ops`);
  }
  return lastBlock;
}

interface EmblemSegment {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly lineWidth: number;
  readonly lineCap: string;
  readonly strokeIndex: number;
}

function createEmblemRecorder(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly segments: EmblemSegment[];
  readonly strokeLineCaps: string[];
  readonly strokeLineWidths: number[];
  readonly maxStrokeExpandedExtent: (cx: number, cy: number) => number;
  readonly saveDepth: () => number;
} {
  const segments: EmblemSegment[] = [];
  const strokeLineCaps: string[] = [];
  const strokeLineWidths: number[] = [];
  let depth = 0;
  let tx = 0;
  let ty = 0;
  let lineWidth = 1;
  let lineCap = 'butt';
  let exactMinX = Number.POSITIVE_INFINITY;
  let exactMaxX = Number.NEGATIVE_INFINITY;
  let exactMinY = Number.POSITIVE_INFINITY;
  let exactMaxY = Number.NEGATIVE_INFINITY;
  let subpaths: Array<{ pts: Point2D[]; closed: boolean }> = [];
  let activeSubpath: { pts: Point2D[]; closed: boolean } | null = null;
  const stack: Array<{ tx: number; ty: number; lineWidth: number; lineCap: string }> = [];

  const expand = (x: number, y: number): void => {
    if (x < exactMinX) exactMinX = x;
    if (x > exactMaxX) exactMaxX = x;
    if (y < exactMinY) exactMinY = y;
    if (y > exactMaxY) exactMaxY = y;
  };

  const ctx = {
    strokeStyle: '',
    fillStyle: '',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v: number) {
      lineWidth = v;
    },
    get lineCap() {
      return lineCap;
    },
    set lineCap(v: string) {
      lineCap = v;
    },
    save() {
      depth += 1;
      stack.push({ tx, ty, lineWidth, lineCap });
    },
    restore() {
      depth -= 1;
      const prev = stack.pop();
      if (prev) {
        tx = prev.tx;
        ty = prev.ty;
        lineWidth = prev.lineWidth;
        lineCap = prev.lineCap;
      }
    },
    translate(dx: number, dy: number) {
      tx += dx;
      ty += dy;
    },
    beginPath() {
      subpaths = [];
      activeSubpath = null;
    },
    closePath() {
      if (activeSubpath) activeSubpath.closed = true;
    },
    moveTo(x: number, y: number) {
      activeSubpath = { pts: [{ x: x + tx, y: y + ty }], closed: false };
      subpaths.push(activeSubpath);
    },
    lineTo(x: number, y: number) {
      if (!activeSubpath) {
        activeSubpath = { pts: [], closed: false };
        subpaths.push(activeSubpath);
      }
      activeSubpath.pts.push({ x: x + tx, y: y + ty });
    },
    arc(x: number, y: number, r: number, start: number, end: number, ccw = false) {
      let s = start;
      let e = end;
      if (!ccw) while (e < s) e += Math.PI * 2;
      else while (e > s) e -= Math.PI * 2;
      const steps = 32;
      if (!activeSubpath) {
        activeSubpath = { pts: [], closed: false };
        subpaths.push(activeSubpath);
      }
      for (let i = 0; i <= steps; i += 1) {
        const a = s + ((e - s) * i) / steps;
        activeSubpath.pts.push({ x: x + tx + Math.cos(a) * r, y: y + ty + Math.sin(a) * r });
      }
    },
    stroke() {
      const strokeIndex = strokeLineWidths.length;
      strokeLineWidths.push(lineWidth);
      strokeLineCaps.push(lineCap);
      const half = lineWidth * 0.5;
      for (const sp of subpaths) {
        const pts = sp.pts;
        const segCount = pts.length < 2 ? 0 : sp.closed ? pts.length : pts.length - 1;
        for (let i = 0; i < segCount; i += 1) {
          const p0 = pts[i]!;
          const p1 = pts[(i + 1) % pts.length]!;
          segments.push({ x0: p0.x, y0: p0.y, x1: p1.x, y1: p1.y, lineWidth, lineCap, strokeIndex });
        }
        for (let i = 0; i < pts.length; i += 1) {
          const pt = pts[i]!;
          if (!sp.closed && (i === 0 || i === pts.length - 1) && pts.length >= 2) {
            const nb = i === 0 ? pts[1]! : pts[pts.length - 2]!;
            const dx = pt.x - nb.x;
            const dy = pt.y - nb.y;
            const len = Math.hypot(dx, dy) || 1;
            const ux = dx / len;
            const uy = dy / len;
            const nx = -uy;
            const ny = ux;
            if (lineCap === 'square') {
              expand(pt.x + (ux + nx) * half, pt.y + (uy + ny) * half);
              expand(pt.x + (ux - nx) * half, pt.y + (uy - ny) * half);
            } else if (lineCap === 'butt') {
              expand(pt.x + nx * half, pt.y + ny * half);
              expand(pt.x - nx * half, pt.y - ny * half);
            } else {
              expand(pt.x - half, pt.y - half);
              expand(pt.x + half, pt.y + half);
            }
          } else {
            expand(pt.x - half, pt.y - half);
            expand(pt.x + half, pt.y + half);
          }
        }
      }
    },
    fill() {},
    setLineDash() {},
  } as unknown as CanvasRenderingContext2D;

  return {
    ctx,
    segments,
    strokeLineCaps,
    strokeLineWidths,
    maxStrokeExpandedExtent: (cx: number, cy: number) =>
      Math.max(
        Math.abs(exactMinX - cx),
        Math.abs(exactMaxX - cx),
        Math.abs(exactMinY - cy),
        Math.abs(exactMaxY - cy),
      ),
    saveDepth: () => depth,
  };
}

afterEach(() => {
  disposeTileCaches();
  if (activeGlobalEnv !== null) {
    activeGlobalEnv.restore();
    activeGlobalEnv = null;
  }
});

// =============================================================================
// Guard #1: 4dd5ab7 + d26e422 + cc02159 Browser Default 7-Mode Boot & ?legacy=1 Fallback
// =============================================================================

describe('Guard #1 (4dd5ab7 + d26e422 + cc02159 + 11-mode default): Browser default 11-mode boot & ?legacy=1 fallback', () => {
  it('enables all 11 mature modes by default (incl. battleRewardMode, relicSynergyMode, eliteTrialMode, altarMode, secretRoomMode), disables all 11 on ?legacy=1, enforces per-flag overrides & null/prevState patch rules', () => {
    expect(DEFAULT_BROWSER_RUN_MODE_FLAGS).toEqual({
      legacy: false,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
      explicitOverrides: {},
    });

    const defaultFlags = resolveBrowserRunModeFlags('');
    expect(defaultFlags.legacy).toBe(false);
    expect(defaultFlags.shrineChoiceMode).toBe(true);
    expect(defaultFlags.sanctuaryMode).toBe(true);
    expect(defaultFlags.vaultMode).toBe(true);
    expect(defaultFlags.trapMode).toBe(true);
    expect(defaultFlags.floorThemeMode).toBe(true);
    expect(defaultFlags.dedupeFloorEncounters).toBe(true);
    expect(defaultFlags.battleRewardMode).toBe(true);
    expect(defaultFlags.relicSynergyMode).toBe(true);
    expect(defaultFlags.eliteTrialMode).toBe(true);
    expect(defaultFlags.altarMode).toBe(true);
    expect(defaultFlags.secretRoomMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(defaultFlags)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    // ?legacy=1 disables all 11 modes cleanly and emits zero `: false` keys
    const legacyFlags = resolveBrowserRunModeFlags('?legacy=1');
    expect(legacyFlags.legacy).toBe(true);
    expect(legacyFlags.shrineChoiceMode).toBe(false);
    expect(legacyFlags.sanctuaryMode).toBe(false);
    expect(legacyFlags.vaultMode).toBe(false);
    expect(legacyFlags.trapMode).toBe(false);
    expect(legacyFlags.floorThemeMode).toBe(false);
    expect(legacyFlags.dedupeFloorEncounters).toBe(false);
    expect(legacyFlags.battleRewardMode).toBe(false);
    expect(legacyFlags.relicSynergyMode).toBe(false);
    expect(legacyFlags.eliteTrialMode).toBe(false);
    expect(legacyFlags.altarMode).toBe(false);
    expect(legacyFlags.secretRoomMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(legacyFlags)).toEqual({});

    // Per-flag overrides take precedence over default ON and over ?legacy=1
    const battleRewardOff = resolveBrowserRunModeFlags('?battleReward=0');
    expect(battleRewardOff.legacy).toBe(false);
    expect(battleRewardOff.battleRewardMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(battleRewardOff)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    const selectiveOff = resolveBrowserRunModeFlags('?trap=0&vault=false&floorTheme=0&dedupe=0');
    expect(buildBrowserRunModeLoadoutPatch(selectiveOff)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    const legacyBattleRewardOnly = resolveBrowserRunModeFlags('?legacy=1&battleReward=1');
    expect(legacyBattleRewardOnly.legacy).toBe(true);
    expect(legacyBattleRewardOnly.battleRewardMode).toBe(true);
    expect(buildBrowserRunModeLoadoutPatch(legacyBattleRewardOnly)).toEqual({
      battleRewardMode: true,
    });

    const legacySelectiveOn = resolveBrowserRunModeFlags('?legacy=1&vault=1&trap=true');
    expect(legacySelectiveOn.legacy).toBe(true);
    expect(legacySelectiveOn.battleRewardMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(legacySelectiveOn)).toEqual({
      vaultMode: true,
      trapMode: true,
    });

    // Hash fragments and prototype keys cannot corrupt mode resolution
    const hardened = resolveBrowserRunModeFlags('?constructor=1&__proto__=0&toString=1#legacy=1&trap=0');
    expect(hardened.legacy).toBe(false);
    expect(hardened.trapMode).toBe(true);
    expect(hardened.battleRewardMode).toBe(true);
    expect(hardened.relicSynergyMode).toBe(true);
    expect(hardened.eliteTrialMode).toBe(true);
    expect(hardened.altarMode).toBe(true);
    expect(hardened.secretRoomMode).toBe(true);
    expect(Object.keys(hardened.explicitOverrides)).toEqual([]);

    // Null/undefined flags safely default to all 11 modes ON
    expect(buildBrowserRunModeLoadoutPatch(null)).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    // prevState active modes are preserved under ?legacy=1 unless explicitly disabled via =0/=false
    const preservedFromPrev = buildBrowserRunModeLoadoutPatch(legacyFlags, {
      vaultMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
    });
    expect(preservedFromPrev).toEqual({
      vaultMode: true,
      floorThemeMode: true,
      battleRewardMode: true,
    });

    const explicitlyDisabledFromPrev = buildBrowserRunModeLoadoutPatch(selectiveOff, {
      trapMode: true,
      vaultMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      sanctuaryMode: true,
    });
    expect(explicitlyDisabledFromPrev).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      battleRewardMode: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    const explicitlyDisabledBattleRewardFromPrev = buildBrowserRunModeLoadoutPatch(battleRewardOff, {
      battleRewardMode: true,
    });
    expect(explicitlyDisabledBattleRewardFromPrev).toEqual({
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
      relicSynergyMode: true,
      eliteTrialMode: true,
      altarMode: true,
      secretRoomMode: true,
    });

    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.legacy).toBe(true);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.battleRewardMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.relicSynergyMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.eliteTrialMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.altarMode).toBe(false);
    expect(BROWSER_PREVIEW_RUN_MODE_FLAGS.secretRoomMode).toBe(false);
    expect(buildBrowserRunModeLoadoutPatch(BROWSER_PREVIEW_RUN_MODE_FLAGS)).toEqual({});
  });

  it('keeps pure createRun() opt-in modes disabled while browser-default patch activates all 11 and roundtrips saveRunState -> loadRunSave', () => {
    const pureRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(pureRun.shrineChoiceMode).toBeUndefined();
    expect(pureRun.sanctuaryMode).toBeUndefined();
    expect(pureRun.vaultMode).toBeUndefined();
    expect(pureRun.trapMode).toBeUndefined();
    expect(pureRun.floorThemeMode).toBeUndefined();
    expect(pureRun.dedupeFloorEncounters).toBeUndefined();
    expect('battleRewardMode' in pureRun).toBe(false);
    expect('relicSynergyMode' in pureRun).toBe(false);
    expect('eliteTrialMode' in pureRun).toBe(false);
    expect('altarMode' in pureRun).toBe(false);
    expect('secretRoomMode' in pureRun).toBe(false);

    const browserPatch = buildBrowserRunModeLoadoutPatch(resolveBrowserRunModeFlags(''));
    const browserRun = createRun(42, {
      starterParty: DEFAULT_STARTERS,
      maxFloors: 5,
      content: CONTENT_PACK,
      ...browserPatch,
    });
    expect(browserRun.shrineChoiceMode).toBe(true);
    expect(browserRun.sanctuaryMode).toBe(true);
    expect(browserRun.vaultMode).toBe(true);
    expect(browserRun.trapMode).toBe(true);
    expect(browserRun.floorThemeMode).toBe(true);
    expect(browserRun.dedupeFloorEncounters).toBe(true);
    expect(browserRun.battleRewardMode).toBe(true);
    expect(browserRun.relicSynergyMode).toBe(true);
    expect(browserRun.eliteTrialMode).toBe(true);
    expect(browserRun.altarMode).toBe(true);
    expect(browserRun.secretRoomMode).toBe(true);
    expect(Array.isArray(browserRun.dungeon.vaults)).toBe(true);
    expect(Array.isArray(browserRun.dungeon.traps)).toBe(true);
    expect(browserRun.floorTheme).toBeDefined();

    const { storage } = createMemoryStorage();
    expect(saveRunState(browserRun, storage, () => 1_700_000_000_000)).toEqual({ ok: true });
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status !== 'ok') {
      throw new Error(`Expected ok reload, got ${JSON.stringify(loaded)}`);
    }
    expect(stateHash(loaded.data.state)).toBe(stateHash(browserRun));
    expect(loaded.data.state.floorThemeMode).toBe(true);
    expect(loaded.data.state.dedupeFloorEncounters).toBe(true);
    expect(loaded.data.state.battleRewardMode).toBe(true);
    expect(loaded.data.state.relicSynergyMode).toBe(true);
    expect(loaded.data.state.eliteTrialMode).toBe(true);
    expect(loaded.data.state.altarMode).toBe(true);
    expect(loaded.data.state.secretRoomMode).toBe(true);
  });
});

// =============================================================================
// Guard #2: 4ab8cfd Core R30 Save Guard, Inner Whitelists & enterBattle Promotion
// =============================================================================

describe('Guard #2 (4ab8cfd): Core R30 save guard, re-signed inner whitelists, enterBattle promotion & ContentPack invariance', () => {
  it('rejects invalid-shape and oversized (> MAX_RUN_SAVE_CHARS) payloads in saveRunState without clobbering prior valid save', () => {
    const { storage } = createMemoryStorage();
    const validRun = createRun(20261201, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    expect(saveRunState(validRun, storage, () => 1_700_000_000_100)).toEqual({ ok: true });
    const rawSavedBefore = storage.getItem(RUN_STORAGE_KEY);
    expect(rawSavedBefore).not.toBeNull();

    // Invalid shape 1: battle phase with null battle
    const invalidNullBattle: RunState = { ...validRun, phase: 'battle', battle: null };
    expect(saveRunState(invalidNullBattle, storage, () => 1_700_000_000_101)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawSavedBefore);

    // Invalid shape 2: non-canonical `: false` opt-in mode flag
    const invalidFalseFlag = { ...validRun, trapMode: false } as unknown as RunState;
    expect(saveRunState(invalidFalseFlag, storage, () => 1_700_000_000_102)).toEqual({
      ok: false,
      reason: 'invalid_run_fields',
    });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawSavedBefore);

    // Shape-valid oversized payload (> MAX_RUN_SAVE_CHARS = 1MB) hits size guard without clobbering
    const allAffixIds = CONTENT_PACK.affixes.map((a) => a.id);
    const buildShapeValidRun = (extraCodexEntries: number): RunState => {
      const entries: Record<
        string,
        {
          readonly speciesId: string;
          readonly seenCount: number;
          readonly pactedCount: number;
          readonly discoveredAffixes: readonly string[];
        }
      > = {};
      for (const sp of CONTENT_PACK.species) {
        entries[sp.id] = { speciesId: sp.id, seenCount: 1, pactedCount: 1, discoveredAffixes: allAffixIds };
      }
      for (let i = 0; i < extraCodexEntries; i += 1) {
        const sid = `reg_sp_${'z'.repeat(80)}_${String(i).padStart(3, '0')}`;
        entries[sid] = { speciesId: sid, seenCount: 1, pactedCount: 1, discoveredAffixes: allAffixIds };
      }
      const w = 128;
      const h = 128;
      const tiles: TileKind[] = Array.from({ length: w * h }, (_, idx) => {
        const x = idx % w;
        const y = Math.floor(idx / w);
        if (x === 2 && y === 2) return 'stairs_down';
        if (x >= 1 && x <= 4 && y >= 1 && y <= 4) return 'floor';
        return 'corridor';
      });
      return {
        ...validRun,
        codex: {
          entries,
          pactedSpeciesCount: CONTENT_PACK.species.length + extraCodexEntries,
          totalSpeciesCount: CONTENT_PACK.species.length + extraCodexEntries,
          globalBonusBp: 1000,
        },
        dungeon: {
          ...validRun.dungeon,
          width: w,
          height: h,
          playerPos: { x: 1, y: 1 },
          stairsPos: { x: 2, y: 2 },
          tiles,
          visible: Array.from({ length: w * h }, () => true),
          explored: Array.from({ length: w * h }, () => true),
          rooms: [{ id: 0, x: 1, y: 1, width: 4, height: 4, center: { x: 2, y: 2 }, kind: 'spawn' }],
          encounters: Array.from({ length: 256 }, (_, i) => ({
            id: `e_${'x'.repeat(115)}_${String(i).padStart(3, '0')}`,
            speciesId: 'echo_eave',
            pos: { x: (i % 100) + 10, y: Math.floor(i / 100) + 10 },
            tier: 'common' as const,
            aiState: 'idle' as const,
            aggroRadius: 3,
            resolved: false,
          })),
          shrines: Array.from({ length: 256 }, (_, i) => ({
            id: `s_${'y'.repeat(115)}_${String(i).padStart(3, '0')}`,
            pos: { x: (i % 100) + 10, y: Math.floor(i / 100) + 20 },
            claimed: false,
          })),
        },
        lastEvents: Array.from({ length: 512 }, (_, i) => ({
          type: 'attack_resolved' as const,
          actorUid: `a_${'u'.repeat(118)}_${String(i).padStart(4, '0')}`,
          targetUid: `t_${'v'.repeat(118)}_${String(i).padStart(4, '0')}`,
          skillId: `k_${'w'.repeat(118)}_${String(i).padStart(4, '0')}`,
          damage: 10,
          relation: 'neutral' as const,
          isCrit: false,
          blockedByShield: 0,
        })),
      };
    };

    // Under-limit control confirms exact shape is valid
    const controlRun = buildShapeValidRun(0);
    expect(JSON.stringify(controlRun).length).toBeLessThan(MAX_RUN_SAVE_CHARS);
    const controlStore = createMemoryStorage().storage;
    expect(saveRunState(controlRun, controlStore, () => 1_700_000_000_103)).toEqual({ ok: true });
    expect(loadRunSave(controlStore).status).toBe('ok');

    // Oversized run (> 1MB) is rejected by size guard and leaves original valid save intact
    const oversizedRun = buildShapeValidRun(220);
    expect(JSON.stringify(oversizedRun).length).toBeGreaterThan(MAX_RUN_SAVE_CHARS);
    expect(saveRunState(oversizedRun, storage, () => 1_700_000_000_104)).toEqual({
      ok: false,
      reason: 'quota_or_write_error',
    });
    expect(storage.getItem(RUN_STORAGE_KEY)).toBe(rawSavedBefore);
    const reloaded = loadRunSave(storage);
    expect(reloaded.status).toBe('ok');
    if (reloaded.status !== 'ok') {
      throw new Error(`Expected untouched valid save, got ${JSON.stringify(reloaded)}`);
    }
    expect(stateHash(reloaded.data.state)).toBe(stateHash(validRun));
  });

  it('rejects re-signed tampered BattleState & SimEvent unknown keys with invalid_run_fields (never masked by hash_mismatch)', () => {
    const exploreRun = createRun(20261202, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const battleRun = enterEncounterBattle(exploreRun);

    // Baseline sanity: untouched battleRun saves & loads cleanly
    const { storage } = createMemoryStorage();
    expect(saveRunState(battleRun, storage, () => 1_700_000_000_200)).toEqual({ ok: true });
    expect(loadRunSave(storage).status).toBe('ok');

    // 1. Unknown injected key inside BattleState (re-signed stateHash!)
    const tamperedBattle = {
      ...battleRun,
      battle: { ...battleRun.battle!, injectedBattleKey: 'tamper' },
    };
    const resBattle = loadResignedTamperedRun(tamperedBattle);
    expect(resBattle.status).toBe('corrupted');
    if (resBattle.status !== 'corrupted') {
      throw new Error(`Expected corrupted BattleState load, got ${JSON.stringify(resBattle)}`);
    }
    expect(resBattle.reason).toBe('invalid_run_fields');
    expect(resBattle.reason).not.toBe('hash_mismatch');

    // 2. Unknown injected key inside SimEvent (re-signed stateHash!)
    const tamperedEvent = {
      ...exploreRun,
      lastEvents: [{ ...exploreRun.lastEvents[0]!, injectedEventKey: 999 }],
    };
    const resEvent = loadResignedTamperedRun(tamperedEvent);
    expect(resEvent.status).toBe('corrupted');
    if (resEvent.status !== 'corrupted') {
      throw new Error(`Expected corrupted SimEvent load, got ${JSON.stringify(resEvent)}`);
    }
    expect(resEvent.reason).toBe('invalid_run_fields');
    expect(resEvent.reason).not.toBe('hash_mismatch');

    // 3. Unknown injected key inside nested PactFactors (re-signed stateHash!)
    const tamperedPactFactors = {
      ...battleRun,
      battle: {
        ...battleRun.battle!,
        pactFactors: { ...battleRun.battle!.pactFactors, sneakyBonus: 5000 },
      },
    };
    const resPact = loadResignedTamperedRun(tamperedPactFactors);
    expect(resPact.status).toBe('corrupted');
    if (resPact.status !== 'corrupted') {
      throw new Error(`Expected corrupted PactFactors load, got ${JSON.stringify(resPact)}`);
    }
    expect(resPact.reason).toBe('invalid_run_fields');
    expect(resPact.reason).not.toBe('hash_mismatch');
  });

  it('promotes living bench BEFORE battle-start relic hooks in enterBattle and preserves ContentPack order invariance across rollDeterministicAffixes & buildDungeonConfig', () => {
    // (a) enterBattle early promotion with relic_bronze_ruler (battle-start ally_active shield)
    const baseRelicRun = createRun(20261203, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'seal_stele' }],
      startingRelicIds: ['relic_bronze_ruler'],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const enc = baseRelicRun.dungeon.encounters.find((e) => !e.resolved)!;
    const controlBattle = enterEncounterBattle(
      {
        ...baseRelicRun,
        party: {
          ...baseRelicRun.party,
          activeIndex: 1,
          members: [
            { ...baseRelicRun.party.members[0]!, hp: 0, row: 'back' },
            { ...baseRelicRun.party.members[1]!, row: 'front' },
          ],
        },
      },
      enc,
    );
    const expectedShield = controlBattle.party.members[1]!.shield;
    expect(expectedShield).toBeGreaterThan(0);

    const deadActiveExplore: RunState = {
      ...baseRelicRun,
      party: {
        ...baseRelicRun.party,
        activeIndex: 0,
        members: [
          { ...baseRelicRun.party.members[0]!, hp: 0, row: 'front' },
          { ...baseRelicRun.party.members[1]!, row: 'back' },
        ],
      },
    };
    const promotedBattle = enterEncounterBattle(deadActiveExplore, enc);
    expect(promotedBattle.party.activeIndex).toBe(1);
    expect(promotedBattle.party.members[1]!.row).toBe('front');
    expect(promotedBattle.party.members[1]!.shield).toBe(expectedShield);

    // Save roundtrip passes after promotion
    const { storage } = createMemoryStorage();
    expect(saveRunState(promotedBattle, storage, () => 1_700_000_000_300)).toEqual({ ok: true });
    expect(loadRunSave(storage).status).toBe('ok');

    // (b) ContentPack permutation invariance: rollDeterministicAffixes + multi-floor buildDungeonConfig
    const reversedPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: [...CONTENT_PACK.affixes].reverse(),
      relics: [...CONTENT_PACK.relics].reverse(),
      species: [...CONTENT_PACK.species].reverse(),
      encounters: [...CONTENT_PACK.encounters].reverse(),
    };
    const shuffledPack: ContentPack = {
      ...CONTENT_PACK,
      affixes: deterministicPermute(CONTENT_PACK.affixes, 101),
      relics: deterministicPermute(CONTENT_PACK.relics, 202),
      species: deterministicPermute(CONTENT_PACK.species, 303),
      encounters: deterministicPermute(CONTENT_PACK.encounters, 404),
    };

    // Direct rollDeterministicAffixes bit-identity across 16 seeds
    for (let s = 1; s <= 16; s += 1) {
      const cOrig = createRngCursor(createRngState(9000 + s));
      const cRev = createRngCursor(createRngState(9000 + s));
      const cShuf = createRngCursor(createRngState(9000 + s));
      const affOrig = rollDeterministicAffixes(CONTENT_PACK, () => cOrig.nextUint32());
      const affRev = rollDeterministicAffixes(reversedPack, () => cRev.nextUint32());
      const affShuf = rollDeterministicAffixes(shuffledPack, () => cShuf.nextUint32());
      expect(affOrig.length).toBeGreaterThanOrEqual(1);
      expect(affRev).toEqual(affOrig);
      expect(affShuf).toEqual(affOrig);
    }

    // End-to-end buildDungeonConfig invariance across 1F -> 3F -> 5F with all mature modes enabled
    const modeOpts = {
      rollStarterAffixes: true,
      shrineChoiceMode: true,
      sanctuaryMode: true,
      vaultMode: true,
      trapMode: true,
      floorThemeMode: true,
      dedupeFloorEncounters: true,
    } as const;
    for (const targetFloor of [1, 3, 5] as const) {
      const runOrig = descendToFloor(20261209, targetFloor, CONTENT_PACK, modeOpts);
      const runRev = descendToFloor(20261209, targetFloor, reversedPack, modeOpts);
      const runShuf = descendToFloor(20261209, targetFloor, shuffledPack, modeOpts);
      expect(runRev.dungeon.encounters.map((e) => `${e.id}:${e.tier}:${e.speciesId}`)).toEqual(
        runOrig.dungeon.encounters.map((e) => `${e.id}:${e.tier}:${e.speciesId}`),
      );
      expect(runShuf.dungeon.encounters.map((e) => `${e.id}:${e.tier}:${e.speciesId}`)).toEqual(
        runOrig.dungeon.encounters.map((e) => `${e.id}:${e.tier}:${e.speciesId}`),
      );
      expect(stateHash(runRev)).toBe(stateHash(runOrig));
      expect(stateHash(runShuf)).toBe(stateHash(runOrig));
    }
  });
});

// =============================================================================
// Guard #3: 7466d2d UI R50 + R51 Pact Passive Safety, bonusBp 5th Chip & Minimap 3-Pass
// =============================================================================

describe('Guard #3 (7466d2d / R50 + R51): Pact passive safety, bonusBp 5th chip (full & compact), minimap 3-pass & UI copy/CVD', () => {
  it('projects non-zero bonusBp (+18% / -19%), omits zero, and renders/hides mounted HUD 5th chip (契修) with ▲/▼', () => {
    const { host } = installFakeHudDom();
    const hud = mountHud(host as unknown as HTMLElement);
    try {
      const bindingFactors = host.findByClass('nc-binding-factors');
      expect(bindingFactors).not.toBeNull();
      expect(bindingFactors!.children).toHaveLength(5);
      const bonusChip = bindingFactors!.children[4]!;

      // 1. Positive bonusBp: relic_vermilion_cord (+1800 bp -> +18%)
      const runPos = createRun(2026301, {
        starterParty: [{ speciesId: 'echo_eave' }],
        startingRelicIds: ['relic_vermilion_cord'],
        content: CONTENT_PACK,
      });
      const battlePos = enterEncounterBattle(runPos);
      expect(battlePos.battle!.pactFactors.breakdown.bonusBp).toBe(1800);
      const vmPos = projectRunStateToViewModel(battlePos, { content: CONTENT_PACK });
      expect(vmPos.battle?.binding?.breakdown.relicAffixBonusPct).toBe(18);
      hud.update(vmPos, { isPreview: false });
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.classList.contains('nc-factor-chip--pos')).toBe(true);
      expect(bonusChip.classList.contains('nc-factor-chip--neg')).toBe(false);
      expect(bonusChip.textContent).toBe('▲ 契修 +18%');

      // 2. Negative bonusBp: relic_bastion_mail (-2400) + affix_calm_tide (+500) = -1900 (-19%)
      const runNeg = createRun(2026302, {
        starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_calm_tide'] }],
        startingRelicIds: ['relic_bastion_mail'],
        content: CONTENT_PACK,
      });
      const battleNeg = enterEncounterBattle(runNeg);
      expect(battleNeg.battle!.pactFactors.breakdown.bonusBp).toBe(-1900);
      const vmNeg = projectRunStateToViewModel(battleNeg, { content: CONTENT_PACK });
      expect(vmNeg.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-19);
      hud.update(vmNeg, { isPreview: false });
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.classList.contains('nc-factor-chip--neg')).toBe(true);
      expect(bonusChip.classList.contains('nc-factor-chip--pos')).toBe(false);
      expect(bonusChip.textContent).toBe('▼ 契修 -19%');

      // 3. Zero bonusBp: omitted in sim breakdown & ViewModel, hidden in HUD
      const runZero = createRun(2026303, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const battleZero = enterEncounterBattle(runZero);
      expect(battleZero.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();
      const vmZero = projectRunStateToViewModel(battleZero, { content: CONTENT_PACK });
      expect(vmZero.battle?.binding?.breakdown.relicAffixBonusPct).toBeUndefined();
      expect('relicAffixBonusPct' in vmZero.battle!.binding!.breakdown).toBe(false);
      hud.update(vmZero, { isPreview: false });
      expect(bonusChip.hidden).toBe(true);
      expect(bonusChip.textContent).toBe('');
    } finally {
      hud.destroy();
    }
  });

  it('toggles mounted HUD .nc-binding-factors--compact and compact 5th chip labels (▲契+N% / ▼契-N%) cleanly alongside full ▲ 契修 +N% under R51 rules', () => {
    const base = createRun(2026309, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const activeEave = makeUnitFromContent('echo_eave', { uid: 'ally_eave_r51' });
    const benchEmber = makeUnitFromContent('ember_candle', { uid: 'ally_ember_r51', row: 'back' });
    const benchMoss = makeUnitFromContent('corrode_moss', { uid: 'ally_moss_r51', row: 'back' });

    const { host } = installFakeHudDom();
    const hud = mountHud(host as unknown as HTMLElement);
    try {
      const bindingFactors = host.findByClass('nc-binding-factors');
      expect(bindingFactors).not.toBeNull();
      expect(bindingFactors!.children).toHaveLength(5);
      const baseChip = bindingFactors!.children[0]!;
      const weakChip = bindingFactors!.children[1]!;
      const clanChip = bindingFactors!.children[2]!;
      const hostChip = bindingFactors!.children[3]!;
      const bonusChip = bindingFactors!.children[4]!;
      const conditionPill = host.findByClass('nc-condition-pill');
      expect(conditionPill).not.toBeNull();

      // 1. No bondCondition + positive bonusBp (+18%): non-compact container, full labels (`▲ 契修 +18%`)
      const noCondBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('seal_stele', { uid: 'foe_stele_r51', weakness: 1 })],
        partyMembers: [activeEave],
        bonusBp: 1800,
        bondCondition: null,
        conditionMet: true,
      });
      hud.update(projectRunStateToViewModel(noCondBattle, { content: CONTENT_PACK }), { isPreview: false });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(false);
      expect(conditionPill!.hidden).toBe(true);
      expect(baseChip.textContent).toBe('基础 44%');
      expect(weakChip.textContent).toBe('▲ 虚弱 +8%');
      expect(clanChip.textContent).toBe('▲ 同族×0 +0%');
      expect(hostChip.textContent).toBe('▼ 敌意 -11%');
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.classList.contains('nc-factor-chip--pos')).toBe(true);
      expect(bonusChip.classList.contains('nc-factor-chip--neg')).toBe(false);
      expect(bonusChip.textContent).toBe('▲ 契修 +18%');

      // 2. Short bondCondition without progress (`seal_script` shield_broken -> length 13 < 16) + bonusBp (+18%):
      //    container gets `.nc-binding-factors--compact`, while labels remain full (`▲ 契修 +18%`).
      const shortCondBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('seal_script', { uid: 'foe_script_r51' })],
        partyMembers: [activeEave],
        bonusBp: 1800,
        bondCondition: { kind: 'shield_broken' },
        conditionMet: false,
      });
      const vmShortCond = projectRunStateToViewModel(shortCondBattle, { content: CONTENT_PACK });
      expect(vmShortCond.battle?.binding?.bondConditionLabel).toBe('需先击破其护盾');
      expect(vmShortCond.battle?.binding?.bondConditionProgress).toBeNull();
      hud.update(vmShortCond, { isPreview: false });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(true);
      expect(conditionPill!.hidden).toBe(false);
      expect(conditionPill!.textContent).toBe('✕ 未满足：需先击破其护盾');
      expect(conditionPill!.textContent.length).toBeLessThan(16);
      expect(baseChip.textContent).toBe('基础 20%');
      expect(bonusChip.textContent).toBe('▲ 契修 +18%');

      // 3. Compact labels (positive +18%): `ember_kiln` hp_below_pct has progress (`100%`) & length >= 16 -> `▲契+18%`
      //    Also verifies cache invalidation when `bonusPct` stays +18 while `useCompactLabels` flips 0 -> 1.
      const compactPosBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('ember_kiln', { uid: 'foe_kiln_r51', weakness: 1 })],
        partyMembers: [activeEave, benchEmber],
        bonusBp: 1800,
        bondCondition: { kind: 'hp_below_pct', value: 50 },
        conditionMet: false,
      });
      const vmCompactPos = projectRunStateToViewModel(compactPosBattle, { content: CONTENT_PACK });
      expect(vmCompactPos.battle?.binding?.bondConditionProgress).toBe('100%');
      hud.update(vmCompactPos, { isPreview: false });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(true);
      expect(conditionPill!.hidden).toBe(false);
      expect(conditionPill!.classList.contains('nc-condition-pill--unmet')).toBe(true);
      expect(conditionPill!.textContent).toBe('✕ 未满足：需将目标生命压至 50% 以下（100%）');
      expect(baseChip.textContent).toBe('基础18%');
      expect(weakChip.textContent).toBe('▲弱+8%');
      expect(clanChip.textContent).toBe('▲同×1+8%');
      expect(hostChip.textContent).toBe('▼敌-26%');
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.classList.contains('nc-factor-chip--pos')).toBe(true);
      expect(bonusChip.classList.contains('nc-factor-chip--neg')).toBe(false);
      expect(bonusChip.textContent).toBe('▲契+18%');
      expect(bonusChip.title).toBe('遗物与当前主战词条净结契修正（+18%）');
      expect(bonusChip.getAttribute('aria-label')).toBe('遗物与当前主战词条净结契修正（+18%）');

      // 4. Compact labels (negative -19%): `corrode_abyss` min_weakness (progress `1/3`) -> `▼契-19%`
      const compactNegBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('corrode_abyss', { uid: 'foe_abyss_r51', weakness: 1 })],
        partyMembers: [activeEave],
        bonusBp: -1900,
        bondCondition: { kind: 'min_weakness', value: 3 },
        conditionMet: false,
      });
      const vmCompactNeg = projectRunStateToViewModel(compactNegBattle, { content: CONTENT_PACK });
      expect(vmCompactNeg.battle?.binding?.bondConditionProgress).toBe('1/3');
      hud.update(vmCompactNeg, { isPreview: false });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(true);
      expect(baseChip.textContent).toBe('基础22%');
      expect(weakChip.textContent).toBe('▲弱+8%');
      expect(clanChip.textContent).toBe('▲同×0+0%');
      expect(hostChip.textContent).toBe('▼敌-22%');
      expect(bonusChip.hidden).toBe(false);
      expect(bonusChip.classList.contains('nc-factor-chip--neg')).toBe(true);
      expect(bonusChip.classList.contains('nc-factor-chip--pos')).toBe(false);
      expect(bonusChip.textContent).toBe('▼契-19%');
      expect(bonusChip.title).toBe('遗物与当前主战词条净结契修正（-19%）');
      expect(bonusChip.getAttribute('aria-label')).toBe('遗物与当前主战词条净结契修正（-19%）');

      // 5. Pure `conditionText.length >= 16` trigger WITHOUT `hasBondProgress`:
      //    `seal_script` shield_broken (progress: null) + conditionMet + fainted active ally appends `（需先换存活主战）` (length 23 >= 16).
      const longNoProgressBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('seal_script', { uid: 'foe_script_met_r51' })],
        partyMembers: [{ ...activeEave, hp: 0 }, benchMoss],
        activeIndex: 0,
        bonusBp: 1800,
        bondCondition: { kind: 'shield_broken' },
        conditionMet: true,
      });
      const vmLongNoProgress = projectRunStateToViewModel(longNoProgressBattle, {
        content: CONTENT_PACK,
      });
      expect(vmLongNoProgress.battle?.binding?.bondConditionProgress).toBeNull();
      hud.update(vmLongNoProgress, { isPreview: false });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(true);
      expect(conditionPill!.textContent).toBe('✓ 条件达成：需先击破其护盾（需先换存活主战）');
      expect(conditionPill!.textContent.length).toBeGreaterThanOrEqual(16);
      expect(baseChip.textContent).toBe('基础20%');
      expect(bonusChip.textContent).toBe('▲契+18%');

      // 6. Clearing bonusBp to 0 while bondCondition remains exits compact mode and restores full labels on chips 1..4
      const zeroBonusWithCondBattle = withSyntheticBattle(base, {
        enemies: [makeUnitFromContent('corrode_abyss', { uid: 'foe_abyss_zero_r51', weakness: 1 })],
        partyMembers: [activeEave],
        bonusBp: 0,
        bondCondition: { kind: 'min_weakness', value: 3 },
        conditionMet: false,
      });
      hud.update(projectRunStateToViewModel(zeroBonusWithCondBattle, { content: CONTENT_PACK }), {
        isPreview: false,
      });
      expect(bindingFactors!.classList.contains('nc-binding-factors--compact')).toBe(false);
      expect(bonusChip.hidden).toBe(true);
      expect(bonusChip.textContent).toBe('');
      expect(baseChip.textContent).toBe('基础 22%');
      expect(weakChip.textContent).toBe('▲ 虚弱 +8%');
      expect(clanChip.textContent).toBe('▲ 同族×0 +0%');
      expect(hostChip.textContent).toBe('▼ 敌意 -22%');
    } finally {
      hud.destroy();
    }
  });

  it('refuses to recommend pact setup switch/move that triggers lethal on_enter or on_turn_end passive damage, while recommending exact surviving controls', () => {
    const base = createRun(2026304, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_chime' }],
      content: CONTENT_PACK,
    });

    // 1. Lethal on_enter passive: bench echo_chime (echo_toll) KOs 10-HP seal_stele on switch
    const activeEave = makeUnitFromContent('echo_eave', {
      uid: 'ally_eave',
      spd: 22,
      charge: 0,
      skillIds: ['echo_bell'],
    });
    const benchChime = makeUnitFromContent('echo_chime', {
      uid: 'ally_chime',
      row: 'back',
      charge: 2,
    });
    const lowStele = makeUnitFromContent('seal_stele', {
      uid: 'enemy_stele_low',
      row: 'front',
      hp: 10,
      maxHp: 104,
      shield: 0,
      spd: 6,
      hostility: 22,
      skillIds: ['basic_strike'],
    });
    const lethalOnEnter = withSyntheticBattle(base, {
      enemies: [lowStele],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    expect(step(lethalOnEnter, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK).phase).toBe(
      'explore',
    );
    expect(
      projectRunStateToViewModel(lethalOnEnter, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // Positive control: full-HP seal_stele survives on_enter echo_toll + echo_shatter -> hint recommended
    const sturdyOnEnter = withSyntheticBattle(base, {
      enemies: [{ ...lowStele, hp: 104 }],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    expect(
      projectRunStateToViewModel(sturdyOnEnter, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toContain('切[2]');

    // 2. Lethal on_turn_end passive: active corrode_ruin (corrode_seep + corrode DoT) KOs 14-HP seal_stele
    const activeRuin = makeUnitFromContent('corrode_ruin', {
      uid: 'ally_ruin',
      row: 'front',
      spd: 20,
      charge: 0,
    });
    const probeRuin = withSyntheticBattle(base, {
      enemies: [{ ...lowStele, hp: 100 }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    const afterProbe = step(probeRuin, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterProbe.phase).toBe('battle');
    const exactTurnDmg = 100 - afterProbe.battle!.enemies[0]!.hp;
    expect(exactTurnDmg).toBeGreaterThanOrEqual(14);

    const lethalEot = withSyntheticBattle(base, {
      enemies: [{ ...lowStele, hp: exactTurnDmg }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    expect(step(lethalEot, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe('explore');
    expect(
      projectRunStateToViewModel(lethalEot, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // Positive control (+1 HP above exactTurnDmg): survives with 1 HP -> hint recommended
    const surviveEot = withSyntheticBattle(base, {
      enemies: [{ ...lowStele, hp: exactTurnDmg + 1 }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    const vmSurvive = projectRunStateToViewModel(surviveEot, { content: CONTENT_PACK });
    expect(vmSurvive.battle?.binding?.pactSetupHint).toBe('提契：[J]墟砾压蚀 (+3%)');
    const afterSurvive = step(surviveEot, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterSurvive.phase).toBe('battle');
    expect(afterSurvive.battle!.enemies[0]!.hp).toBe(1);
  });

  it('draws minimap room markers strictly after terrain fillRect/wall-rim pass (zero clipping), projects isCorridor, and preserves sanctuary copy + CVD unmet pill styling', () => {
    const { host } = installFakeHudDom();
    const hud = mountHud(host as unknown as HTMLElement);
    try {
      // 1. Live floor MinimapCellView.isCorridor parity against state.dungeon.tiles === 'corridor'
      const liveRun = createRun(2026305, {
        starterParty: [{ speciesId: 'echo_eave' }],
        content: CONTENT_PACK,
      });
      const liveVm = projectRunStateToViewModel(liveRun, { content: CONTENT_PACK });
      expect(liveVm.dungeon.cells).toHaveLength(liveRun.dungeon.tiles.length);
      let corridorCount = 0;
      let floorCount = 0;
      for (let i = 0; i < liveRun.dungeon.tiles.length; i += 1) {
        const tile = liveRun.dungeon.tiles[i]!;
        expect(liveVm.dungeon.cells[i]!.isCorridor).toBe(tile === 'corridor');
        if (tile === 'corridor') corridorCount += 1;
        if (tile === 'floor') floorCount += 1;
      }
      expect(corridorCount).toBeGreaterThan(0);
      expect(floorCount).toBeGreaterThan(0);

      // 2. 3-pass renderMinimap draw order: all terrain fillRects + wall-rim strokes precede first room marker save
      const w = 6;
      const h = 6;
      const markerAt = new Map<string, MinimapCellView['marker']>([
        ['1,1', 'entrance'],
        ['2,1', 'relic'],
        ['1,2', 'sanctuary'],
        ['3,2', 'vault'],
        ['2,3', 'trap'],
        ['3,3', 'encounter'],
        ['4,3', 'exit'],
      ]);
      const cells: MinimapCellView[] = [];
      for (let y = 0; y < h; y += 1) {
        for (let x = 0; x < w; x += 1) {
          const isWall = x === 0 || y === 0 || x === w - 1 || y === h - 1;
          cells.push({
            x,
            y,
            walkable: !isWall,
            fog: isWall ? 'explored' : 'visible',
            marker: markerAt.get(`${x},${y}`) ?? 'none',
            hasLantern: false,
            isCorridor: x === 2 && y === 2,
          });
        }
      }
      const syntheticDungeon: DungeonView = {
        ...liveVm.dungeon,
        floor: 2,
        width: w,
        height: h,
        playerX: 4,
        playerY: 4,
        cells,
      };
      const minimapCanvas = host.findByClass('nc-minimap-canvas');
      expect(minimapCanvas?.canvasSpy).not.toBeNull();
      const spy = minimapCanvas!.canvasSpy!;
      spy.reset();

      hud.update({ ...liveVm, phase: 'explore', battle: null, dungeon: syntheticDungeon }, { isPreview: false });

      // Audit 2.4: Inspect ALL spy.ops from index 0 (zero post-terrain pre-filtering tautology)
      let depth = 0;
      const opsWithDepth = spy.ops.map((op) => {
        if (op.kind === 'restore') {
          depth -= 1;
          return { ...op, saveDepth: depth };
        }
        const currentDepth = depth;
        if (op.kind === 'save') {
          depth += 1;
        }
        return { ...op, saveDepth: currentDepth };
      });
      expect(depth).toBe(0);

      const terrainFills = opsWithDepth.filter(
        (op) =>
          op.kind === 'fillRect' &&
          op.saveDepth === 0 &&
          op.index > 0 &&
          op.w !== undefined &&
          op.w === op.h &&
          op.w >= 4,
      );
      expect(terrainFills.length).toBeGreaterThanOrEqual(w * h);
      const firstTerrainFillIdx = terrainFills[0]!.index;
      const lastTerrainFillIdx = terrainFills[terrainFills.length - 1]!.index;

      // Identify the optional outer survey-frame save/restore (strictly before Pass 1 terrain fills)
      const allSaves = opsWithDepth.filter((op) => op.kind === 'save');
      const preTerrainSaves = allSaves.filter((op) => op.index < firstTerrainFillIdx);
      expect(preTerrainSaves.length).toBeLessThanOrEqual(1);
      let surveyFrameEndIdx = -1;
      if (preTerrainSaves.length === 1) {
        const frameSaveIdx = preTerrainSaves[0]!.index;
        const frameRestore = opsWithDepth.find(
          (op) => op.kind === 'restore' && op.index > frameSaveIdx && op.saveDepth === 0,
        );
        expect(frameRestore).toBeDefined();
        surveyFrameEndIdx = frameRestore!.index;
        expect(surveyFrameEndIdx).toBeLessThan(firstTerrainFillIdx);
        const preTerrainMarkerOps = opsWithDepth.filter(
          (op) => op.index <= surveyFrameEndIdx && (op.kind === 'arc' || op.kind === 'fill'),
        );
        expect(preTerrainMarkerOps).toHaveLength(0);
      }

      // Pass-1b wall-rim strokes are emitted at top-level saveDepth === 0 (never filtered by marker index)
      const wallRimStrokes = opsWithDepth.filter((op) => op.kind === 'stroke' && op.saveDepth === 0);
      expect(wallRimStrokes.length).toBeGreaterThanOrEqual(1);
      expect(wallRimStrokes[0]!.index).toBeGreaterThan(lastTerrainFillIdx);
      const lastWallRimStrokeIdx = wallRimStrokes[wallRimStrokes.length - 1]!.index;

      // Pass-2/3 room-marker & player saves across the ENTIRE ops array (excluding only outer survey frame)
      const markerAndPlayerSaves = preTerrainSaves.length === 1 ? allSaves.slice(1) : allSaves;
      expect(markerAndPlayerSaves.length).toBeGreaterThanOrEqual(7);
      const firstMarkerSaveIdx = markerAndPlayerSaves[0]!.index;

      // Every Pass-2/3 marker/glyph draw call (arc, fill, or nested saveDepth>=1 stroke outside survey frame)
      const markerDrawOps = opsWithDepth.filter(
        (op) =>
          op.index > surveyFrameEndIdx &&
          (op.kind === 'arc' || op.kind === 'fill' || (op.kind === 'stroke' && op.saveDepth >= 1)),
      );
      expect(markerDrawOps.length).toBeGreaterThan(0);

      // Unconditional 3-pass ordering assertions:
      // 1) ZERO room-marker draw calls before lastTerrainFillIdx OR before lastWallRimStrokeIdx
      expect(
        markerDrawOps.filter(
          (op) => op.index < lastTerrainFillIdx || op.index < lastWallRimStrokeIdx,
        ),
      ).toHaveLength(0);
      // 2) FIRST room-marker save across the ENTIRE ops array occurs strictly after BOTH terrain fills & wall-rim strokes
      expect(firstMarkerSaveIdx).toBeGreaterThan(lastTerrainFillIdx);
      expect(firstMarkerSaveIdx).toBeGreaterThan(lastWallRimStrokeIdx);
      // 3) ZERO terrain fillRects occur after firstMarkerSaveIdx (non-tautological)
      expect(terrainFills.filter((op) => op.index > firstMarkerSaveIdx)).toHaveLength(0);

      // 3. sanctuaryModal.ts renders exact copy `并存活成员充能` (both live DOM & source check)
      const modalHost = new FakeElement('div');
      const modal = mountSanctuaryModal(modalHost as unknown as HTMLElement, { onChoose: () => {} });
      const prompt: SanctuaryPromptView = {
        sanctuaryId: 'sanct_reg',
        floor: 2,
        floorHostility: 18,
        livingCount: 2,
        faintedCount: 1,
        partyCount: 3,
        kindleLivingHealPct: 45,
        kindleRevivePct: 35,
        kindleHostilityDelta: 10,
        kindleTotalHeal: 72,
        meditateHostilityRelief: 15,
        meditateActualHostilityDelta: -15,
        meditateLivingHealPct: 15,
        meditateTotalHeal: 22,
        meditateChargeGain: 1,
      };
      modal.update(prompt);
      expect(modalHost.textContent).toContain('并存活成员充能 +1');
      modal.destroy();

      const sanctuarySrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/sanctuaryModal.ts'), 'utf8');
      expect(sanctuarySrc).toContain('并存活成员充能');

      // 4. styles.css preserves CVD `.nc-condition-pill--unmet` high-contrast dashed styling (>= 4.5:1)
      const stylesSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui/styles.css'), 'utf8');
      const pillMatch = /\.nc-condition-pill--unmet\s*\{([^}]+)\}/.exec(stylesSrc);
      expect(pillMatch).not.toBeNull();
      const pillRule = pillMatch![1]!;
      expect(pillRule).toMatch(/border:\s*1px\s+dashed\s+var\(--nc-danger-coral\)/);
      expect(pillRule).toMatch(/color:\s*var\(--nc-text-primary\)/);
      const bgMatch = /background:\s*rgba\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*,\s*([0-9.]+)\s*\)/.exec(
        pillRule,
      );
      expect(bgMatch).not.toBeNull();
      const [r, g, b, a] = [Number(bgMatch![1]), Number(bgMatch![2]), Number(bgMatch![3]), Number(bgMatch![4])];
      const baseRgb = hexToRgb(PALETTE.bgPanel);
      const blendCh = (fg: number, bg: number): string =>
        Math.round(fg * a + bg * (1 - a))
          .toString(16)
          .padStart(2, '0');
      const effectiveBgHex = `#${blendCh(r, baseRgb.r)}${blendCh(g, baseRgb.g)}${blendCh(b, baseRgb.b)}`;
      expect(contrastRatio(PALETTE.textPrimary, effectiveBgHex)).toBeGreaterThanOrEqual(4.5);
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// Guard #4: 91bebfe + 48d19af FX R4 Audio Governor & VFX Split 1 Five-Element Hits
// =============================================================================

describe('Guard #4 (91bebfe + 48d19af): FX R4 audio governor, 5-element hit choreography & statusAura', () => {
  it('staggers phase-locked combat cues, raises delaySec clamp to 0.85s, normalizes all 5 elements, and holds multi-element peak headroom < 1.0', () => {
    // 1. Overlapping unit-defeat cues stagger (+65ms), cap at 3, avoid duplicate ambience ducking, and stay < 0.72 (< 1.0)
    const defeatCtx = new MockAudioContext(3.0);
    const defeatAudio = new NightcodexAudio({ createContext: () => defeatCtx.asAudioContext() });
    expect(defeatAudio.unlock()).toBe(true);
    const { ambienceGain } = defeatCtx.getBusNodes();
    const defeatCaps: AudioVoiceCapture[] = [];
    for (let i = 0; i < 3; i += 1) {
      const res = captureAudioVoice(defeatCtx, () => defeatAudio.playCue('unit-defeat'));
      expect(res.played).toBe(true);
      defeatCaps.push(res.capture);
    }
    const nodesBeforeFourth = defeatCtx.allNodes.length;
    const fourthDefeat = captureAudioVoice(defeatCtx, () => defeatAudio.playCue('unit-defeat'));
    expect(fourthDefeat.played).toBe(false);
    expect(defeatCtx.allNodes.length).toBe(nodesBeforeFourth);
    expect(defeatCaps[0]!.oscs[0]!.startTime).toBeCloseTo(3.0, 6);
    expect(defeatCaps[1]!.oscs[0]!.startTime).toBeCloseTo(3.065, 6);
    expect(defeatCaps[2]!.oscs[0]!.startTime).toBeCloseTo(3.13, 6);
    expect(defeatCaps[0]!.oscs[0]!.frequency.evaluateAt(3.0)).toBeCloseTo(PENTATONIC_D_HZ.G3, 4);
    expect(
      defeatCaps[1]!.oscs[0]!.frequency.evaluateAt(3.065) /
        defeatCaps[0]!.oscs[0]!.frequency.evaluateAt(3.0),
    ).not.toBeCloseTo(1.0, 4);
    expect(measureSummedPeakIntoSfxBus(defeatCtx, defeatCaps)).toBeLessThan(0.72);
    expect(ambienceGain.gain.events).toHaveLength(4);
    defeatAudio.dispose();

    // 2. Late Beat-2 delay clamp raised to 0.85s (no collision at legacy 0.45s clamp)
    const delayCtx = new MockAudioContext(5.0);
    const delayAudio = new NightcodexAudio({ createContext: () => delayCtx.asAudioContext() });
    expect(delayAudio.unlock()).toBe(true);
    const lateA = captureAudioVoice(delayCtx, () => delayAudio.playCue('hit-heavy', { delaySec: 0.52 }));
    const lateB = captureAudioVoice(delayCtx, () => delayAudio.playCue('hit-crit', { delaySec: 0.85 }));
    expect(lateA.played).toBe(true);
    expect(lateB.played).toBe(true);
    expect(lateA.capture.oscs[0]!.startTime).toBeCloseTo(5.52, 6);
    expect(lateB.capture.oscs[0]!.startTime).toBeCloseTo(5.85, 6);
    delayAudio.dispose();

    // 3. Per-element normalization (<= 1.00 * basePeak) across all 5 elements
    const tierBases: ReadonlyArray<{ readonly tier: CombatAudioTier; readonly basePeak: number }> = [
      { tier: 'light', basePeak: 0.118 },
      { tier: 'heavy', basePeak: 0.158 },
    ];
    for (const element of ALL_ELEMENTS) {
      for (const { tier, basePeak } of tierBases) {
        const elCtx = new MockAudioContext(2.0);
        const elAudio = new NightcodexAudio({ createContext: () => elCtx.asAudioContext() });
        expect(elAudio.unlock()).toBe(true);
        const res = captureAudioVoice(elCtx, () =>
          elAudio.playElementalCombatSfx({ element, tier, relation: 'neutral', isCrit: false }),
        );
        expect(res.played).toBe(true);
        expect(measureSummedPeakIntoSfxBus(elCtx, [res.capture])).toBeLessThanOrEqual(basePeak + 1e-6);
        elAudio.dispose();
      }
    }

    // 4. Simultaneous 5-element ultimates + shield-break + unit-defeat stay strictly < 0.92 (< 1.0) in both orders
    for (const order of ['ultimates-first', 'accents-first'] as const) {
      const mixCtx = new MockAudioContext(4.0);
      const mixAudio = new NightcodexAudio({ createContext: () => mixCtx.asAudioContext() });
      expect(mixAudio.unlock()).toBe(true);
      const caps: AudioVoiceCapture[] = [];
      const fireUlts = (): void => {
        for (const element of ALL_ELEMENTS) {
          const r = captureAudioVoice(mixCtx, () =>
            mixAudio.playElementalCombatSfx({
              element,
              tier: 'ultimate',
              relation: 'advantage',
              isCrit: true,
            }),
          );
          expect(r.played).toBe(true);
          caps.push(r.capture);
        }
      };
      const fireAccents = (): void => {
        const sb = captureAudioVoice(mixCtx, () => mixAudio.playCue('shield-break'));
        const ko = captureAudioVoice(mixCtx, () => mixAudio.playCue('unit-defeat'));
        expect(sb.played).toBe(true);
        expect(ko.played).toBe(true);
        caps.push(sb.capture, ko.capture);
      };
      if (order === 'ultimates-first') {
        fireUlts();
        fireAccents();
      } else {
        fireAccents();
        fireUlts();
      }
      const peak = measureSummedPeakIntoSfxBus(mixCtx, caps);
      expect(peak, `5-element mixed burst (${order}) peak`).toBeGreaterThan(0.1);
      expect(peak, `5-element mixed burst (${order}) headroom`).toBeLessThan(0.92);
      mixAudio.dispose();
    }
  });

  it('covers all 5 elemental hit choreographies, <3Hz (334ms) flash governor, row-bounded frost rings (<=58 back / <=88 front), reducedMotion 0-particle allocation & beginTurnStep delayed cleanup', () => {
    const makeVfxEv = (
      id: string,
      kind: BattleEventKind,
      targetId = 'foe_1',
      value: number | null = 40,
    ): BattleEventView => ({
      id,
      kind,
      sourceId: 'ally_1',
      targetId,
      value,
      effectiveness: 'neutral',
      label: '',
    });

    // 1. fxSkillCatalog covers all 5 elements and resolveSimEventSkillId resolves attack_resolved
    const catalog = buildSkillVfxCatalog(CONTENT_PACK.skills);
    expect(catalog.size).toBe(CONTENT_PACK.skills.length);
    for (const el of ALL_ELEMENTS) {
      expect(Array.from(catalog.values()).some((p) => p.element === el)).toBe(true);
    }
    const sampleSimEvents: readonly SimEvent[] = [
      {
        type: 'attack_resolved',
        actorUid: 'ally_1',
        targetUid: 'foe_1',
        skillId: 'seal_cinnabar',
        damage: 42,
        relation: 'advantage',
        isCrit: false,
        blockedByShield: 0,
      },
    ];
    expect(resolveSimEventSkillId('sim_8_0', sampleSimEvents)).toBe('seal_cinnabar');

    // 2. All 5 elements produce 5 distinct Canvas2D signatures at impact (t=90ms), metal uses 0 beziers, zero pure white
    const sigs = new Set<string>();
    const beziersByElement = new Map<ElementId, number>();
    for (const element of ALL_ELEMENTS) {
      const dir = new BattleVfxDirector();
      dir.trigger(makeVfxEv(`el_${element}`, 'hit', 'foe_1', 36), {
        sourcePos: BATTLE_STAGE_SLOTS.allyFront,
        targetPos: BATTLE_STAGE_SLOTS.foeFront,
        element,
        skillTier: 'heavy',
      });
      dir.update(0.09);
      const rec = createVfxRecorder();
      dir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toEqual([]);
      expect(rec.domainViolations).toEqual([]);
      expect(rec.opNames.length).toBeGreaterThan(6);
      expect(rec.paints.some((p) => isPureWhiteStyle(p.style))).toBe(false);
      beziersByElement.set(element, rec.beziers());
      sigs.add(rec.opNames.join(','));
    }
    expect(sigs.size).toBe(5);
    expect(beziersByElement.get('metal')).toBe(0);

    // 3. < 3Hz (334ms) global impact_flash & per-unit hitFlash governor (exact boundary ticks + pull-forward guard)
    const rateDir = new BattleVfxDirector();
    const getImpactFlashes = (dir: BattleVfxDirector): Array<{ kind: string; ageMs: number }> =>
      (dir as unknown as { stageEffects: Array<{ kind: string; ageMs: number }> }).stageEffects.filter(
        (e) => e.kind === 'impact_flash',
      );

    // t = 0ms: first crit emits impact_flash
    rateDir.trigger(makeVfxEv('rate_0', 'crit', 'foe_0', 75), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    const flashesAt0 = getImpactFlashes(rateDir);
    expect(flashesAt0).toHaveLength(1);
    expect(flashesAt0[0]!.ageMs).toBe(0);
    const flash0 = flashesAt0[0]!;

    // t = 330ms (< 334ms): trigger on a different target MUST be suppressed by global <3Hz governor
    rateDir.update(0.33);
    rateDir.trigger(makeVfxEv('rate_330', 'crit', 'foe_1', 75), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
      element: 'fire',
      skillTier: 'ultimate',
    });
    expect(getImpactFlashes(rateDir)).toHaveLength(0);

    // t = 335ms (+0.005s >= 334ms): trigger MUST emit a fresh impact_flash
    rateDir.update(0.005);
    rateDir.trigger(makeVfxEv('rate_335', 'crit', 'foe_1', 75), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
      element: 'fire',
      skillTier: 'ultimate',
    });
    const flashesAt335 = getImpactFlashes(rateDir);
    expect(flashesAt335).toHaveLength(1);
    expect(flashesAt335[0]).not.toBe(flash0);
    expect(flashesAt335[0]!.ageMs).toBe(0);
    const flash1 = flashesAt335[0]!;

    // Second exact boundary cycle: +330ms (t=665ms, Δ=330ms < 334ms) suppressed; +5ms (t=670ms, Δ=335ms >= 334ms) emits
    rateDir.update(0.33);
    rateDir.trigger(makeVfxEv('rate_665', 'crit', 'foe_0', 75), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    expect(getImpactFlashes(rateDir)).toHaveLength(0);

    rateDir.update(0.005);
    rateDir.trigger(makeVfxEv('rate_670', 'crit', 'foe_0', 75), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    const flashesAt670 = getImpactFlashes(rateDir);
    expect(flashesAt670).toHaveLength(1);
    expect(flashesAt670[0]).not.toBe(flash1);
    expect(flashesAt670[0]!.ageMs).toBe(0);

    // Per-unit hitFlash: suppressed at 60ms/306ms (even with pull-forward coalescing), re-enabled at 336ms >= 334ms
    const hfDir = new BattleVfxDirector();
    hfDir.trigger(makeVfxEv('hf_0', 'hit', 'foe_1', 24), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
    });
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    hfDir.update(0.306);
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    hfDir.trigger(makeVfxEv('hf_1', 'hit', 'foe_1', 26), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 28,
    });
    hfDir.trigger(makeVfxEv('hf_2', 'hit', 'foe_1', 28), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'earth',
      delayMs: 0,
    });
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    hfDir.update(0.03); // t = 336ms (inside hf_2's 45ms hitstop [306..351ms] -> stays dark, no ghost-flash!)
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBe(0);
    hfDir.update(0.045); // t = 381ms (>= 379ms = 306ms + 45ms hitstop + 28ms delay >= 334ms)
    expect(hfDir.getUnitTransform('foe_1').hitFlash).toBeGreaterThan(0);
    const hfStrikes = (
      hfDir as unknown as { stageEffects: Array<{ kind: string; ageMs: number; suppressCoreFlare?: boolean }> }
    ).stageEffects.filter((e) => e.kind === 'strike_arc');
    expect(hfStrikes.some((s) => s.suppressCoreFlare === false && s.ageMs >= 0)).toBe(true);

    // 4. Row-bounded frost/break ring (<= 58px back vs <= 88px front even at scale=3.0) + reducedStimulus ivory dampening
    const sbFront = new BattleVfxDirector();
    const sbBack = new BattleVfxDirector();
    sbFront.trigger(makeVfxEv('sb_f', 'shield_break', 'foe_1', null), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    sbBack.trigger(makeVfxEv('sb_b', 'shield_break', 'foe_2', null), {
      targetPos: BATTLE_STAGE_SLOTS.foeBack,
    });
    const frontFrost = (
      sbFront as unknown as { stageEffects: Array<{ kind: string; isBackRow?: boolean; scale: number }> }
    ).stageEffects.find((e) => e.kind === 'frost_ring');
    const backFrost = (
      sbBack as unknown as { stageEffects: Array<{ kind: string; isBackRow?: boolean; scale: number }> }
    ).stageEffects.find((e) => e.kind === 'frost_ring');
    expect(frontFrost?.isBackRow).toBe(false);
    expect(backFrost?.isBackRow).toBe(true);
    expect(backFrost!.scale).toBeCloseTo(frontFrost!.scale * 0.74, 4);

    // Public trigger('shield_break') draw verification: render sbFront & sbBack onto recording spy canvases
    // Advance 300ms (95ms hitstop + 205ms active frost_ring expansion; impact_flash & shake expired)
    sbFront.update(0.3);
    sbBack.update(0.3);
    const sbFrontRec = createVfxRecorder();
    const sbBackRec = createVfxRecorder();
    sbFront.draw(sbFrontRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    sbBack.draw(sbBackRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');

    for (const rec of [sbFrontRec, sbBackRec]) {
      expect(rec.saveDepth()).toBe(0);
      expect(rec.nonFiniteCalls).toEqual([]);
      expect(rec.domainViolations).toEqual([]);
      expect(rec.arcs.length).toBeGreaterThanOrEqual(2);
    }
    const measureMaxArcRadius = (rec: VfxCanvasRecorder, anchor: Point2D): number => {
      let maxR = 0;
      for (const a of rec.arcs) {
        maxR = Math.max(maxR, Math.hypot(a.worldX - anchor.x, a.worldY - anchor.y) + a.worldRadius);
      }
      return maxR;
    };
    const frontMaxRadius = measureMaxArcRadius(sbFrontRec, BATTLE_STAGE_SLOTS.foeFront);
    const backMaxRadius = measureMaxArcRadius(sbBackRec, BATTLE_STAGE_SLOTS.foeBack);
    expect(frontMaxRadius).toBeGreaterThan(20);
    expect(frontMaxRadius).toBeLessThanOrEqual(88 + 0.5);
    expect(backMaxRadius).toBeGreaterThan(20);
    expect(backMaxRadius).toBeLessThanOrEqual(58 + 0.5);
    expect(backMaxRadius).toBeLessThan(frontMaxRadius);

    // Extreme scale=3.0 hard clamp verification (back <= 58px, front <= 88px across all frost_ring vertices & arcs)
    for (const isBackRow of [false, true]) {
      const anchor = isBackRow ? BATTLE_STAGE_SLOTS.foeBack : BATTLE_STAGE_SLOTS.foeFront;
      const capDir = new BattleVfxDirector();
      (capDir as unknown as { stageEffects: Array<Record<string, unknown>> }).stageEffects.push({
        kind: 'frost_ring',
        ageMs: 220,
        durationMs: 460,
        freezeDuringHitstop: true,
        x: anchor.x,
        y: anchor.y,
        sourceX: anchor.x,
        sourceY: anchor.y,
        auxX: 0,
        auxY: 0,
        color: PALETTE.elWater,
        secondaryColor: PALETTE.jadeBright,
        angle: 0.4,
        scale: 3.0,
        seedPhase: 0.8,
        bindChancePct: 0,
        targetId: 'foe_1',
        label: '',
        isHeavy: true,
        isBackRow,
      });
      const rec = createVfxRecorder();
      capDir.draw(rec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
      expect(rec.saveDepth()).toBe(0);
      expect(rec.arcs.length + rec.worldPts.length).toBeGreaterThan(0);
      let maxR = 0;
      for (const p of rec.worldPts) maxR = Math.max(maxR, Math.hypot(p.x - anchor.x, p.y - anchor.y));
      for (const a of rec.arcs) {
        maxR = Math.max(maxR, Math.hypot(a.worldX - anchor.x, a.worldY - anchor.y) + a.worldRadius);
      }
      expect(maxR).toBeGreaterThan(20);
      expect(maxR).toBeLessThanOrEqual((isBackRow ? 58 : 88) + 0.5);
    }

    // reducedStimulus frost_ring ivory alpha damped <= 0.36
    const rsFrost = new BattleVfxDirector({ reducedMotion: false, reducedStimulus: true });
    rsFrost.trigger(makeVfxEv('rs_frost', 'shield_break', 'foe_1', null), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rsFrost.update(0.15);
    const rsFrostRec = createVfxRecorder();
    rsFrost.draw(rsFrostRec.ctx, VIEWPORT.width, VIEWPORT.height, 'world');
    const ivoryPaints = rsFrostRec.paints.filter((p) => isWarmIvoryStyle(p.style));
    expect(ivoryPaints.length).toBeGreaterThan(0);
    for (const p of ivoryPaints) {
      expect(p.effectiveAlpha).toBeLessThanOrEqual(0.36);
    }

    // 5. reducedMotion allocates strictly 0 particles (initial and dynamic toggle)
    const rmDir = new BattleVfxDirector({ reducedMotion: true });
    rmDir.trigger(makeVfxEv('rm_crit', 'crit', 'foe_1', 90), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'fire',
      skillTier: 'ultimate',
    });
    rmDir.trigger(makeVfxEv('rm_break', 'shield_break', 'foe_1', null), {
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
    });
    rmDir.triggerUnitDefeat('foe_1', BATTLE_STAGE_SLOTS.foeFront, 0);
    expect(rmDir.getActiveParticleCount()).toBe(0);

    const toggleDir = new BattleVfxDirector({ reducedMotion: false });
    toggleDir.trigger(makeVfxEv('tg_crit', 'crit', 'foe_1', 80), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
    });
    expect(toggleDir.getActiveParticleCount()).toBeGreaterThan(0);
    toggleDir.setReducedMotion(true);
    expect(toggleDir.getActiveParticleCount()).toBe(0);

    // 6. beginTurnStep() discards unshown delayed FX (ageMs < 0) while preserving already-active FX
    const turnDir = new BattleVfxDirector();
    turnDir.trigger(makeVfxEv('t_now', 'crit', 'foe_1', 64), {
      sourcePos: BATTLE_STAGE_SLOTS.allyFront,
      targetPos: BATTLE_STAGE_SLOTS.foeFront,
      element: 'metal',
      delayMs: 0,
    });
    turnDir.trigger(makeVfxEv('t_late', 'crit', 'ally_2', 44), {
      sourcePos: BATTLE_STAGE_SLOTS.foeBack,
      targetPos: BATTLE_STAGE_SLOTS.allyBack,
      element: 'fire',
      delayMs: 220,
    });
    turnDir.update(0.02);
    turnDir.beginTurnStep();

    const internal = turnDir as unknown as {
      stageEffects: Array<{ ageMs: number }>;
      shakes: Array<{ ageMs: number }>;
      hitFlashes: Array<{ ageMs: number; unitId: string }>;
      unitMotions: Array<{ ageMs: number; delayMs: number; unitId: string }>;
      particles: Array<{ active: boolean; ageMs: number }>;
    };
    expect(internal.stageEffects.some((e) => e.ageMs < 0)).toBe(false);
    expect(internal.stageEffects.length).toBeGreaterThan(0);
    expect(internal.shakes.some((s) => s.ageMs < 0)).toBe(false);
    expect(internal.hitFlashes.some((f) => f.ageMs < 0)).toBe(false);
    expect(internal.hitFlashes.some((f) => f.unitId === 'foe_1')).toBe(true);
    expect(internal.unitMotions.some((m) => m.ageMs < m.delayMs)).toBe(false);
    expect(internal.particles.filter((p) => p.active && p.ageMs < 0)).toHaveLength(0);
  });

  it('dampens statusAura under reducedStimulus and enforces dense threshold strictly at activeCount >= 3', () => {
    const zeroTel: UnitClanTelemetryView = {
      corrodeStacks: 0,
      corrodeDefShred: 0,
      corrodeEotDamage: 0,
      sealStacks: 0,
      sealSlow: 0,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 0,
      emberBonusPct: 0,
    };
    const mkStatus = (id: string, stacks = 1): StatusEffectView => ({
      id,
      shortLabel: id,
      stacks,
      duration: 2,
      tone: 'debuff',
    });
    const baseInput = (overrides: Partial<UnitStatusAuraInput>): UnitStatusAuraInput => ({
      x: 420,
      y: 320,
      plinthX: 420,
      plinthY: 320 + 128 * 0.37,
      size: 128,
      isFront: true,
      shield: 0,
      maxHp: 100,
      weakness: 0,
      animTimeSec: 0.5,
      reducedMotion: false,
      ...overrides,
    });

    // 1. reducedStimulus freezes & dampens corrode droplets/bubbles (<= 0.55) and trims 2-status ambient cinders
    const stimA = createStatusAuraRecorder();
    const stimB = createStatusAuraRecorder();
    drawUnitStatusAuras(
      stimA.ctx,
      baseInput({
        clanTelemetry: { ...zeroTel, corrodeStacks: 3 },
        animTimeSec: 0.1,
        reducedStimulus: true,
      }),
    );
    drawUnitStatusAuras(
      stimB.ctx,
      baseInput({
        clanTelemetry: { ...zeroTel, corrodeStacks: 3 },
        animTimeSec: 6.7,
        reducedStimulus: true,
      }),
    );
    expect(stimA.saveDepth()).toBe(0);
    expect(stimA.opLog).toEqual(stimB.opLog);
    const drops = stimA.paints.filter((p) => p.kind === 'fill' && p.quadratics === 4);
    expect(drops).toHaveLength(3);
    for (const d of drops) {
      const a = parseStyleAlpha(d.style);
      expect(a).toBeLessThanOrEqual(0.55);
      expect(a).toBeGreaterThanOrEqual(0.4);
    }

    const twoNorm = createStatusAuraRecorder();
    const twoStim = createStatusAuraRecorder();
    const twoPayload = baseInput({
      clanTelemetry: { ...zeroTel, corrodeStacks: 3, emberStacks: 3, emberBonusPct: 24 },
    });
    drawUnitStatusAuras(twoNorm.ctx, { ...twoPayload, reducedStimulus: false });
    drawUnitStatusAuras(twoStim.ctx, { ...twoPayload, reducedStimulus: true });
    expect(twoStim.paints.length).toBeLessThan(twoNorm.paints.length);

    // 2. Exact dense threshold boundary: activeCount === 2 (non-dense -> keeps 6 shield vertex diamonds)
    //    vs activeCount === 3 (dense -> drops 6 shield vertex diamonds & caps corrode droplets to 2)
    const twoShieldRec = createStatusAuraRecorder();
    drawUnitStatusAuras(
      twoShieldRec.ctx,
      baseInput({
        shield: 40,
        clanTelemetry: { ...zeroTel, corrodeStacks: 4 },
      }),
    );
    const twoDiamonds = twoShieldRec.paints.filter(
      (p) => p.kind === 'fill' && p.closed && p.points.length === 4,
    );
    const twoCorrodeDrops = twoShieldRec.paints.filter((p) => p.kind === 'fill' && p.quadratics === 4);
    expect(twoDiamonds).toHaveLength(6);
    expect(twoCorrodeDrops).toHaveLength(4);

    const threeDenseRec = createStatusAuraRecorder();
    drawUnitStatusAuras(
      threeDenseRec.ctx,
      baseInput({
        shield: 40,
        clanTelemetry: { ...zeroTel, corrodeStacks: 4 },
        statuses: [mkStatus('charge_lock', 1)],
      }),
    );
    const threeDiamonds = threeDenseRec.paints.filter(
      (p) => p.kind === 'fill' && p.closed && p.points.length === 4,
    );
    const threeCorrodeDrops = threeDenseRec.paints.filter((p) => p.kind === 'fill' && p.quadratics === 4);
    expect(threeDiamonds).toHaveLength(0);
    expect(threeCorrodeDrops).toHaveLength(2);
  });
});

// =============================================================================
// Guard #5: 8a01bd4 + 1e7d5cf + 9498a1e World Emblems, isCorridor & 5F Boss Unlock
// =============================================================================

describe('Guard #5 (8a01bd4 + 1e7d5cf + 9498a1e): World isCorridor pillar exclusion, 7px emblems & 5F explicit boss unlock', () => {
  it('excludes isolated interior pillars via 8-neighbor/isCorridor rules and keeps cold vs incremental StaticDungeonCache parity bit-identical', () => {
    const width = 26;
    const height = 13;
    const tileSize = Math.max(
      48,
      Math.min(64, Math.floor(Math.min((VIEWPORT.width * 0.72) / width, (VIEWPORT.height * 0.76) / height))),
    );
    const pad = tileSize * 2;

    const buildPillarView = (
      playerX: number,
      diagFog: FogState,
      explicitCorridorPinch?: boolean,
      symmetricDiagonalProbe = false,
    ): DungeonRenderView => {
      const cells: DungeonRenderCell[] = [];
      for (let y = 0; y < height; y += 1) {
        for (let x = 0; x < width; x += 1) {
          const isOuterWall = x === 0 || y === 0 || x === width - 1 || y === height - 1;
          // 1x1 interior room pillar at (9,2); walkable tile (9,1) sits between outer wall (9,0) and pillar (9,2)
          const isPillar = x === 9 && y === 2;
          // True solid-walled straight horizontal corridor at (4,1) between wall (4,0) and 3-wide solid wall (3..5,2)
          const isSolidCorrWall = y === 2 && x >= 3 && x <= 5;
          const fog: FogState = symmetricDiagonalProbe
            ? (x === 8 || x === 10) && y === 2
              ? diagFog
              : x === 9 && y === 3
                ? 'hidden'
                : 'visible'
            : x === 10 && y === 2
              ? diagFog
              : 'visible';
          const isPinch = x === 9 && y === 1;
          cells.push({
            x,
            y,
            walkable: !isOuterWall && !isPillar && !isSolidCorrWall,
            fog,
            marker: 'none',
            hasLantern: false,
            ...(isPinch && explicitCorridorPinch !== undefined ? { isCorridor: explicitCorridorPinch } : {}),
          });
        }
      }
      return { floor: 3, width, height, playerX, playerY: 6, cells };
    };

    // 1. Compare pinched tile (9,1) and true straight corridor (4,1) against direct drawDungeonTile references
    const spyDom = installTileSpyDom();
    const viewOpen = buildPillarView(8, 'visible');
    const originX8 = Math.round(VIEWPORT.width * 0.5 - (8 + 0.5) * tileSize) + pad;
    const originY6 = Math.round(VIEWPORT.height * 0.5 - (6 + 0.5) * tileSize) + pad;
    const main = createTileRecordingCtx();
    drawDungeonViewport(main.ctx, viewOpen, VIEWPORT.width, VIEWPORT.height, 0, { skipPlayerToken: true });
    const staticCanvas = spyDom.findStaticCanvas()!;
    expect(staticCanvas.ctxHandle.getSaveDepth()).toBe(0);

    const pinchOps = extractTileClipBlock(
      staticCanvas.ctxHandle.ops,
      originX8 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    const roomRef = createTileRecordingCtx();
    drawDungeonTile(
      roomRef.ctx,
      { floor: 3, gridX: 9, gridY: 1, walkable: true, fog: 'visible', marker: 'none', hasLantern: false, corridorAxis: 'none' },
      originX8 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
      0,
    );
    expect(pinchOps).toEqual(roomRef.ops);

    const trueCorrOps = extractTileClipBlock(
      staticCanvas.ctxHandle.ops,
      originX8 + 4 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    const horizRef = createTileRecordingCtx();
    drawDungeonTile(
      horizRef.ctx,
      {
        floor: 3,
        gridX: 4,
        gridY: 1,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
        corridorAxis: 'horizontal',
      },
      originX8 + 4 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
      0,
    );
    expect(trueCorrOps).toEqual(horizRef.ops);

    // Explicit isCorridor: false forces room paving even when diagonal (10,2) is hidden
    disposeTileCaches();
    spyDom.restore();
    const domExplicit = installTileSpyDom();
    const explicitMain = createTileRecordingCtx();
    drawDungeonViewport(
      explicitMain.ctx,
      buildPillarView(8, 'hidden', false),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const explicitPinchOps = extractTileClipBlock(
      domExplicit.findStaticCanvas()!.ctxHandle.ops,
      originX8 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    expect(explicitPinchOps).toEqual(roomRef.ops);

    // Explicit isCorridor: true keeps cardinal corridor paving even when diagonals are visible
    disposeTileCaches();
    domExplicit.restore();
    const domExplicitTrue = installTileSpyDom();
    const explicitTrueMain = createTileRecordingCtx();
    drawDungeonViewport(
      explicitTrueMain.ctx,
      buildPillarView(8, 'visible', true),
      VIEWPORT.width,
      VIEWPORT.height,
      0,
      { skipPlayerToken: true },
    );
    const explicitTruePinchOps = extractTileClipBlock(
      domExplicitTrue.findStaticCanvas()!.ctxHandle.ops,
      originX8 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    const pinchHorizRef = createTileRecordingCtx();
    drawDungeonTile(
      pinchHorizRef.ctx,
      {
        floor: 3,
        gridX: 9,
        gridY: 1,
        walkable: true,
        fog: 'visible',
        marker: 'none',
        hasLantern: false,
        corridorAxis: 'horizontal',
      },
      originX8 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
      0,
    );
    expect(explicitTruePinchOps).toEqual(pinchHorizRef.ops);
    expect(explicitTruePinchOps).not.toEqual(roomRef.ops);

    // 2. Full cold redraw vs incremental StaticDungeonCache parity on simultaneous hasShift scroll + diagonal reveal
    // Keep (9,3) hidden and toggle both diagonal neighbors (8,2) & (10,2) of (9,1) with `diagFog` so
    // `diagFog='hidden'` is visually indistinguishable from a solid corridor wall (compatible with both
    // pre- and post-`3028c47` side-peek heuristics) while strictly exercising diagonal-only cache invalidation.
    const viewStart = buildPillarView(8, 'hidden', undefined, true);
    const viewShiftReveal = buildPillarView(11, 'visible', undefined, true);
    const viewShiftHidden = buildPillarView(11, 'hidden', undefined, true);
    const originX11 = Math.round(VIEWPORT.width * 0.5 - (11 + 0.5) * tileSize) + pad;

    disposeTileCaches();
    domExplicitTrue.restore();
    const coldHiddenDom = installTileSpyDom();
    const coldHiddenMain = createTileRecordingCtx();
    drawDungeonViewport(coldHiddenMain.ctx, viewShiftHidden, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const coldHiddenOps = extractTileClipBlock(
      coldHiddenDom.findStaticCanvas()!.ctxHandle.ops,
      originX11 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );

    disposeTileCaches();
    coldHiddenDom.restore();
    const coldDom = installTileSpyDom();
    const coldMain = createTileRecordingCtx();
    drawDungeonViewport(coldMain.ctx, viewShiftReveal, VIEWPORT.width, VIEWPORT.height, 0, {
      skipPlayerToken: true,
    });
    const coldPinchOps = extractTileClipBlock(
      coldDom.findStaticCanvas()!.ctxHandle.ops,
      originX11 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    expect(coldPinchOps).not.toEqual(coldHiddenOps);

    disposeTileCaches();
    coldDom.restore();
    const incDom = installTileSpyDom();
    const incMain = createTileRecordingCtx();
    drawDungeonViewport(incMain.ctx, viewStart, VIEWPORT.width, VIEWPORT.height, 0.1, {
      skipPlayerToken: true,
    });
    const incStatic = incDom.findStaticCanvas()!;
    incStatic.ctxHandle.reset();
    drawDungeonViewport(incMain.ctx, viewShiftReveal, VIEWPORT.width, VIEWPORT.height, 0.2, {
      skipPlayerToken: true,
    });
    expect(incStatic.ctxHandle.counts.drawImage).toBe(1);
    expect(incStatic.ctxHandle.counts.clearRect).toBe(1);
    const patchedPinchOps = extractTileClipBlock(
      incStatic.ctxHandle.ops,
      originX11 + 9 * tileSize,
      originY6 + 1 * tileSize,
      tileSize,
    );
    expect(patchedPinchOps).toEqual(coldPinchOps);
  });

  it('keeps 7px entrance double-lintel slot open and 7px exit staircase clear of arch legs within strict [-size/2, +size/2] bounds', () => {
    const cx = 32;
    const cy = 32;
    const size = 7;
    const half = size * 0.5;
    const r = size * 0.42;

    for (const monochrome of [false, true]) {
      // 1. 7px entrance: open vertical slot between topY (-0.90*r) and lintelY (-0.08*r), strictly inside [-3.5, +3.5]
      const entRec = createEmblemRecorder();
      drawRoomMarker(entRec.ctx, 'entrance', cx, cy, size, { monochrome });
      expect(entRec.saveDepth()).toBe(0);
      const entHoriz = entRec.segments
        .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
        .sort((a, b) => a.y0 - b.y0);
      expect(entHoriz).toHaveLength(2);
      expect(entHoriz[0]!.y0 - cy).toBeCloseTo(-0.9 * r, 6);
      expect(entHoriz[1]!.y0 - cy).toBeCloseTo(-0.08 * r, 6);
      const lintelGap = entHoriz[1]!.y0 - entHoriz[0]!.y0 - entHoriz[0]!.lineWidth;
      expect(lintelGap).toBeGreaterThanOrEqual(1.0);
      expect(entRec.maxStrokeExpandedExtent(cx, cy)).toBeLessThanOrEqual(half);

      // 2. 7px exit: butt cap on compact staircase, horizontal & radial arch clearance, strictly inside [-3.5, +3.5]
      const exitRec = createEmblemRecorder();
      drawRoomMarker(exitRec.ctx, 'exit', cx, cy, size, { monochrome });
      expect(exitRec.saveDepth()).toBe(0);
      expect(exitRec.strokeLineCaps).toEqual(['square', 'butt']);
      const archLw = exitRec.strokeLineWidths[0]!;
      const stairLw = exitRec.strokeLineWidths[1]!;
      const archLegInnerX = 0.84 * r - archLw * 0.5;
      const stairSegs = exitRec.segments.filter((s) => s.strokeIndex === 1);
      expect(stairSegs.length).toBe(5);
      const stairMaxAbsX = Math.max(...stairSegs.flatMap((s) => [Math.abs(s.x0 - cx), Math.abs(s.x1 - cx)]));
      expect(archLegInnerX - stairMaxAbsX).toBeGreaterThan(0);

      const treads = stairSegs
        .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
        .sort((a, b) => a.y0 - b.y0);
      expect(treads).toHaveLength(3);
      const step1LeftDx = treads[0]!.x0 - cx;
      const step1TopDy = treads[0]!.y0 - stairLw * 0.5 - (cy - 0.06 * r);
      const radialClearance = 0.84 * r - archLw * 0.5 - Math.hypot(step1LeftDx, step1TopDy);
      expect(radialClearance).toBeGreaterThanOrEqual(0.45);
      expect(exitRec.maxStrokeExpandedExtent(cx, cy)).toBeLessThanOrEqual(half);
    }

    // Boundary lock: size=8 entrance keeps -0.78*r / -0.24*r and size=12 exit keeps square caps on both strokes
    const r8 = 8 * 0.42;
    const ent8 = createEmblemRecorder();
    drawRoomMarker(ent8.ctx, 'entrance', cx, cy, 8);
    const ent8Horiz = ent8.segments
      .filter((s) => Math.abs(s.y0 - s.y1) < 1e-6 && Math.abs(s.x0 - s.x1) > 1e-6)
      .sort((a, b) => a.y0 - b.y0);
    expect(ent8Horiz[0]!.y0 - cy).toBeCloseTo(-0.78 * r8, 6);
    expect(ent8Horiz[1]!.y0 - cy).toBeCloseTo(-0.24 * r8, 6);

    const exit12 = createEmblemRecorder();
    drawRoomMarker(exit12.ctx, 'exit', cx, cy, 12);
    expect(exit12.strokeLineCaps).toEqual(['square', 'square']);
  });

  it('runs an explicit Floor-5 tier:"boss" (kind:"boss") encounter end-to-end with boss_locks_stairs, isBoss projection, boss defeat unlock & victory descent', () => {
    const explicitF5Pack: ContentPack = {
      ...CONTENT_PACK,
      encounters: [
        ...CONTENT_PACK.encounters.filter((e) => !(e.tier === 'boss' && e.floorMin <= 5 && e.floorMax >= 5)),
        {
          encounterId: 'enc_f5_explicit_boss_guard',
          floorMin: 5,
          floorMax: 5,
          speciesId: 'ember_kiln',
          partnerSpeciesId: 'seal_edict',
          tier: 'boss',
          weight: 1,
          enemySlots: [
            { speciesId: 'ember_kiln', row: 'front', levelScaleBp: 6100, extraShield: 6 },
            { speciesId: 'seal_edict', row: 'back', levelScaleBp: 5200, extraShield: 3 },
          ],
        },
      ],
    };

    const floor5 = descendToFloor(42, 5, explicitF5Pack);
    expect(floor5.floor).toBe(5);
    expect(floor5.dungeon.stairsUnlocked).toBe(false);

    const bossNode = floor5.dungeon.encounters.find((e) => e.id === 'enc-5-0');
    expect(bossNode).toBeDefined();
    expect(bossNode!.tier).toBe('boss');
    expect(bossNode!.speciesId).toBe('ember_kiln');

    // Descending stairs while Floor-5 explicit boss is alive MUST emit boss_locks_stairs
    const blockedDescent = step(
      {
        ...floor5,
        dungeon: { ...floor5.dungeon, playerPos: floor5.dungeon.stairsPos },
      },
      { type: 'descend' },
      explicitF5Pack,
    );
    expect(blockedDescent.phase).toBe('explore');
    expect(blockedDescent.floor).toBe(5);
    expect(
      blockedDescent.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'boss_locks_stairs',
      ),
    ).toBe(true);

    // Entering the explicit 5F boss encounter aligns front Boss + back partner + boss_appeared + ViewModel isBoss
    const inBoss = enterEncounterBattle(floor5, bossNode!, explicitF5Pack);
    expect(inBoss.battle!.isBoss).toBe(true);
    expect(inBoss.battle!.enemies[0]!.speciesId).toBe('ember_kiln');
    expect(inBoss.battle!.enemies[0]!.row).toBe('front');
    expect(inBoss.battle!.enemies[1]!.speciesId).toBe('seal_edict');
    expect(inBoss.battle!.enemies[1]!.row).toBe('back');
    const bossAppeared = inBoss.lastEvents.find((ev) => ev.type === 'boss_appeared');
    expect(bossAppeared).toBeDefined();
    expect(bossAppeared?.type === 'boss_appeared' && bossAppeared.speciesId).toBe('ember_kiln');

    const bossVm = projectRunStateToViewModel(inBoss, { content: explicitF5Pack });
    expect(bossVm.battle?.foes[0]?.isBoss).toBe(true);
    expect(bossVm.battle?.foes[0]?.speciesId).toBe('ember_kiln');
    expect(bossVm.battle?.foes[1]?.isBoss).toBe(false);
    expect(bossVm.battle?.foes[1]?.speciesId).toBe('seal_edict');

    // Defeating the explicit 5F boss unlocks stairs and allows descending Floor 5 to victory
    const finishingBattle: RunState = {
      ...inBoss,
      party: {
        ...inBoss.party,
        members: inBoss.party.members.map((m, idx) =>
          idx === inBoss.party.activeIndex ? { ...m, atk: 500, spd: 99 } : m,
        ),
      },
      battle: {
        ...inBoss.battle!,
        enemies: [
          { ...inBoss.battle!.enemies[0]!, hp: 1, shield: 0 },
          { ...inBoss.battle!.enemies[1]!, hp: 0, shield: 0 },
        ],
      },
    };
    const afterBossWin = step(finishingBattle, { type: 'use_skill', skillIndex: 0 }, explicitF5Pack);
    expect(afterBossWin.phase).toBe('explore');
    expect(afterBossWin.dungeon.stairsUnlocked).toBe(true);

    const victory = step(
      {
        ...afterBossWin,
        dungeon: { ...afterBossWin.dungeon, playerPos: afterBossWin.dungeon.stairsPos },
      },
      { type: 'descend' },
      explicitF5Pack,
    );
    expect(victory.phase).toBe('victory');
  });
});
