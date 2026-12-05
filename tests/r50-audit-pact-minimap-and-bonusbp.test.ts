import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RelicInstance,
  type RunState,
  type SimEvent,
  type TileKind,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BindingTelemetryView,
  DungeonView,
  MinimapCellView,
  SkillSlotView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Recording Canvas & Lightweight Headless DOM Harness
// =============================================================================

type DrawOpKind =
  | 'fillRect'
  | 'strokeRect'
  | 'stroke'
  | 'fill'
  | 'arc'
  | 'save'
  | 'restore';

interface RecordedDrawOp {
  readonly index: number;
  readonly kind: DrawOpKind;
  readonly fillStyle: string;
  readonly strokeStyle: string;
  readonly x?: number;
  readonly y?: number;
  readonly w?: number;
  readonly h?: number;
  readonly r?: number;
  readonly pathPoints: number;
}

class RecordingCanvasSpy {
  public readonly ops: RecordedDrawOp[] = [];
  public readonly ctx: CanvasRenderingContext2D;

  private _fillStyle = '';
  private _strokeStyle = '';
  private _lineWidth = 1;
  private _globalAlpha = 1;
  private _pathPoints = 0;

  constructor() {
    const self = this;
    const pushOp = (
      kind: DrawOpKind,
      extra?: Partial<Omit<RecordedDrawOp, 'index' | 'kind' | 'fillStyle' | 'strokeStyle' | 'pathPoints'>>,
    ): void => {
      self.ops.push({
        index: self.ops.length,
        kind,
        fillStyle: self._fillStyle,
        strokeStyle: self._strokeStyle,
        pathPoints: self._pathPoints,
        ...extra,
      });
    };

    this.ctx = {
      get fillStyle() {
        return self._fillStyle;
      },
      set fillStyle(val: string) {
        self._fillStyle = String(val);
      },
      get strokeStyle() {
        return self._strokeStyle;
      },
      set strokeStyle(val: string) {
        self._strokeStyle = String(val);
      },
      get lineWidth() {
        return self._lineWidth;
      },
      set lineWidth(val: number) {
        self._lineWidth = val;
      },
      get globalAlpha() {
        return self._globalAlpha;
      },
      set globalAlpha(val: number) {
        self._globalAlpha = val;
      },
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
      beginPath() {
        self._pathPoints = 0;
      },
      closePath() {},
      moveTo() {
        self._pathPoints += 1;
      },
      lineTo() {
        self._pathPoints += 1;
      },
      quadraticCurveTo() {
        self._pathPoints += 1;
      },
      bezierCurveTo() {
        self._pathPoints += 1;
      },
      arc(x: number, y: number, r: number) {
        self._pathPoints += 1;
        pushOp('arc', { x, y, r });
      },
      ellipse() {
        self._pathPoints += 1;
      },
      rect() {
        self._pathPoints += 4;
      },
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
    this._pathPoints = 0;
  }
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
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  public readonly canvasSpy: RecordingCanvasSpy | null;
  public textWriteCount = 0;
  public replaceChildrenCount = 0;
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
    this.canvasSpy = this.tagName === 'CANVAS' ? new RecordingCanvasSpy() : null;
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textWriteCount += 1;
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode instanceof FakeElement) {
      const prevIdx = child.parentNode.children.indexOf(child);
      if (prevIdx >= 0) child.parentNode.children.splice(prevIdx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.replaceChildrenCount += 1;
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
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(listener);
  }

  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public dispatch(type: string, event: Record<string, unknown> = {}): void {
    const ev = { target: this, currentTarget: this, preventDefault: () => {}, ...event };
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of Array.from(set)) fn(ev);
    }
  }

  public blur(): void {}
  public focus(): void {}

  public contains(other: FakeNode | null): boolean {
    let cur = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      cur = cur.parentElement;
    }
    return null;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || type !== '2d' || !this.canvasSpy) return null;
    return this.canvasSpy.ctx;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

interface InstalledFakeDom {
  readonly host: FakeElement;
  readonly docListeners: Map<string, Set<(ev: unknown) => void>>;
  restore(): void;
}

function installFakeDom(): InstalledFakeDom {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;
  const prevElement = (globalThis as Record<string, unknown>).Element;

  const host = new FakeElement('div');
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      docListeners.get(type)?.delete(fn);
    },
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
  };

  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).Element = FakeElement;

  return {
    host,
    docListeners,
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
      (globalThis as Record<string, unknown>).Element = prevElement;
    },
  };
}

let activeDom: InstalledFakeDom | null = null;
afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Live-Sim Fixture Builders
// =============================================================================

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

function makeRelic(id: string): RelicInstance {
  return { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
}

function withSyntheticBattle(
  base: RunState,
  overrides: {
    readonly enemies: readonly CreatureInstance[];
    readonly partyMembers: readonly CreatureInstance[];
    readonly activeIndex?: number;
    readonly relics?: readonly RelicInstance[];
    readonly floorHostility?: number;
    readonly enemyIntents?: BattleState['enemyIntents'];
    readonly chanceBp?: number;
    readonly bonusBp?: number;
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
  const chanceBp =
    overrides.chanceBp ??
    Math.max(500, Math.min(9500, baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + bonusBp));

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
    battle: {
      turn: 1,
      encounterId: 'enc_r50_audit',
      enemies: overrides.enemies,
      enemyIntents: overrides.enemyIntents ?? [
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
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      isBoss: false,
    },
  };
}

function stepIntoEncounter(state: RunState, targetEncounter: EncounterNode): RunState {
  const approachDirs: readonly { readonly dx: number; readonly dy: number; readonly dir: Direction }[] = [
    { dx: 0, dy: 1, dir: 'up' },
    { dx: 0, dy: -1, dir: 'down' },
    { dx: 1, dy: 0, dir: 'left' },
    { dx: -1, dy: 0, dir: 'right' },
  ];
  const spot = approachDirs.find((d) => {
    const x = targetEncounter.pos.x + d.dx;
    const y = targetEncounter.pos.y + d.dy;
    return (
      x >= 0 &&
      x < state.dungeon.width &&
      y >= 0 &&
      y < state.dungeon.height &&
      state.dungeon.tiles[y * state.dungeon.width + x] !== 'wall' &&
      !state.dungeon.encounters.some((e) => !e.resolved && e.pos.x === x && e.pos.y === y)
    );
  });
  if (!spot) {
    throw new Error(`No open adjacent tile for encounter ${targetEncounter.id}`);
  }
  const positioned: RunState = {
    ...state,
    dungeon: {
      ...state.dungeon,
      playerPos: {
        x: targetEncounter.pos.x + spot.dx,
        y: targetEncounter.pos.y + spot.dy,
      },
    },
  };
  const entered = step(positioned, { type: 'move', dir: spot.dir }, CONTENT_PACK);
  if (entered.phase !== 'battle' || entered.battle === null) {
    throw new Error(`Expected battle phase entering ${targetEncounter.id}`);
  }
  return entered;
}

// =============================================================================
// Finding 1: computePactSetupHint on_enter & on_turn_end Damaging Passives
// =============================================================================

describe('[R50-Audit Finding 1 | P1] computePactSetupHint simulates on_enter and on_turn_end passives', () => {
  it('refuses to recommend switching bench echo_chime (echo_toll on_enter) against 10-HP unbound seal_stele on both voluntary and forced switch', () => {
    const base = createRun(2026050, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'echo_chime' }],
      content: CONTENT_PACK,
    });
    const activeEave = makeUnitFromContent('echo_eave', {
      uid: 'ally_eave',
      spd: 22,
      charge: 0,
      skillIds: ['echo_bell'],
    });
    const benchChime = makeUnitFromContent('echo_chime', {
      uid: 'ally_chime',
      row: 'back',
      charge: 2, // allows [K] echo_shatter (+1 weakness, 0 dmg at 0 echo)
    });
    const lowHpStele = makeUnitFromContent('seal_stele', {
      uid: 'enemy_stele_10hp',
      row: 'front',
      hp: 10,
      maxHp: 104,
      shield: 0,
      spd: 6,
      hostility: 22,
      skillIds: ['basic_strike'],
    });

    // 1. Voluntary living switch: live sim echo_toll KOs 10-HP seal_stele -> hint MUST be null!
    const livingSwitchState = withSyntheticBattle(base, {
      enemies: [lowHpStele],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    const afterSwitch = step(
      livingSwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(livingSwitchState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Forced switch (active HP === 0): live sim echo_toll STILL fires on_enter and KOs 10-HP seal_stele!
    const forcedSwitchState = withSyntheticBattle(base, {
      enemies: [lowHpStele],
      partyMembers: [{ ...activeEave, hp: 0 }, benchChime],
      activeIndex: 0,
    });
    const afterForced = step(
      forcedSwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterForced.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(forcedSwitchState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 3. Switch-turn on_enter + EOT pending_echo combined lethality:
    // Measure exact total switch-turn damage from echo_toll + its pending_echo discharge in live sim.
    const probeState = withSyntheticBattle(base, {
      enemies: [{ ...lowHpStele, hp: 100 }],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    const afterProbeSwitch = step(
      probeState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const switchTotalDmg = 100 - afterProbeSwitch.battle!.enemies[0]!.hp;
    const tollDirectDmg = afterProbeSwitch.lastEvents
      .filter((ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_toll')
      .reduce((sum, ev) => sum + (ev.type === 'attack_resolved' ? ev.damage : 0), 0);
    expect(switchTotalDmg).toBeGreaterThan(tollDirectDmg);

    // At HP === switchTotalDmg, seal_stele survives echo_toll direct hits, then dies to EOT pending_echo!
    const echoEotKoState = withSyntheticBattle(base, {
      enemies: [{ ...lowHpStele, hp: switchTotalDmg }],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    expect(
      step(echoEotKoState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK).phase,
    ).toBe('explore');
    expect(
      projectRunStateToViewModel(echoEotKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 4. Sturdy target survives switch + echo_shatter (including detonating the 1 echo from echo_toll!) -> recommended
    const sturdyState = withSyntheticBattle(base, {
      enemies: [{ ...lowHpStele, hp: 104 }],
      partyMembers: [activeEave, benchChime],
      activeIndex: 0,
    });
    const vmSturdy = projectRunStateToViewModel(sturdyState, { content: CONTENT_PACK });
    expect(vmSturdy.battle?.binding?.pactSetupHint).toBe('提契：切[2]磬鸣兽→[K]余音震律 (+8%)');
  });

  it('refuses to recommend [J]墟砾压蚀 for active corrode_ruin (corrode_seep on_turn_end) against 14-HP unbound seal_stele, and allows exact +1 HP survival', () => {
    const base = createRun(2026051, {
      starterParty: [{ speciesId: 'corrode_ruin' }],
      content: CONTENT_PACK,
    });
    const activeRuin = makeUnitFromContent('corrode_ruin', {
      uid: 'ally_ruin',
      row: 'front',
      spd: 20,
      charge: 0,
    });
    const stele14 = makeUnitFromContent('seal_stele', {
      uid: 'enemy_stele_14hp',
      row: 'front',
      hp: 14,
      maxHp: 104,
      shield: 0,
      spd: 6,
      hostility: 22,
      skillIds: ['basic_strike'],
    });

    // 1. 14-HP seal_stele dies to corrode_scree + corrode_seep (+1 corrode & 4 water dmg) + 2-stack corrode DoT (6)!
    const lethalState = withSyntheticBattle(base, {
      enemies: [stele14],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    const afterCast = step(lethalState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterCast.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(lethalState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Probe exact turn-1 damage in live sim and assert exact boundary: totalDmg -> null, totalDmg + 1 -> recommended!
    const probeState = withSyntheticBattle(base, {
      enemies: [{ ...stele14, hp: 100 }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    const afterProbe = step(probeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const totalTurnDmg = 100 - afterProbe.battle!.enemies[0]!.hp;
    expect(totalTurnDmg).toBeGreaterThanOrEqual(14);

    const exactBoundaryKo = withSyntheticBattle(base, {
      enemies: [{ ...stele14, hp: totalTurnDmg }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    expect(step(exactBoundaryKo, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe(
      'explore',
    );
    expect(
      projectRunStateToViewModel(exactBoundaryKo, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    const exactBoundarySurvive = withSyntheticBattle(base, {
      enemies: [{ ...stele14, hp: totalTurnDmg + 1 }],
      partyMembers: [activeRuin],
      activeIndex: 0,
    });
    const vmSurvive = projectRunStateToViewModel(exactBoundarySurvive, { content: CONTENT_PACK });
    expect(vmSurvive.battle?.binding?.pactSetupHint).toBe('提契：[J]墟砾压蚀 (+3%)');
    const afterSurvive = step(
      exactBoundarySurvive,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterSurvive.phase).toBe('battle');
    expect(afterSurvive.battle!.enemies[0]!.hp).toBe(1);
  });

  it('catches Batch 6A ember_glimmer on_turn_end lethality and unlocks bench stack-cost skill via on_enter corrode_ambush on forced switch', () => {
    const base = createRun(2026052, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }],
      content: CONTENT_PACK,
    });

    // 1. Batch 6A ember_glimmer (on_turn_end backline 4 fire dmg) KOs low-HP foe after zero-damage [J]冷苔润契
    const glimmerCaster = makeUnitFromContent('ember_candle', {
      uid: 'ally_glimmer',
      spd: 20,
      skillIds: ['uni_moss_dew', 'ember_glimmer'],
    });
    const lowHpFoe = makeUnitFromContent('seal_stele', {
      uid: 'enemy_glimmer_ko',
      row: 'front',
      hp: 4,
      maxHp: 104,
      shield: 0,
      spd: 6,
      hostility: 22,
      skillIds: ['basic_strike'],
    });
    const glimmerState = withSyntheticBattle(base, {
      enemies: [lowHpFoe],
      partyMembers: [glimmerCaster],
      activeIndex: 0,
    });
    expect(step(glimmerState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe(
      'explore',
    );
    expect(
      projectRunStateToViewModel(glimmerState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Active echo_eave (echo_wind on_turn_end + pending_echo discharge) casting echo_shatter vs low-HP foe
    const activeEaveWind = makeUnitFromContent('echo_eave', {
      uid: 'ally_eave_wind',
      spd: 20,
      charge: 2,
      skillIds: ['echo_bell', 'echo_shatter', 'echo_wind'],
    });
    const windProbe = withSyntheticBattle(base, {
      enemies: [{ ...lowHpFoe, hp: 100 }],
      partyMembers: [activeEaveWind],
      activeIndex: 0,
    });
    const afterWindProbe = step(windProbe, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const windTurnDmg = 100 - afterWindProbe.battle!.enemies[0]!.hp;
    expect(windTurnDmg).toBeGreaterThan(0);

    const windLethalState = withSyntheticBattle(base, {
      enemies: [{ ...lowHpFoe, hp: windTurnDmg }],
      partyMembers: [activeEaveWind],
      activeIndex: 0,
    });
    expect(step(windLethalState, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK).phase).toBe(
      'explore',
    );
    expect(
      projectRunStateToViewModel(windLethalState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 3. Forced bench switch with corrode_ambush (on_enter: +2 corrode) unlocks corrode_bloom (cost: corrode >= 2)
    //    because isSkillImmediatelyCastable now receives post-on_enter simPactTarget instead of stale rawPactTarget!
    const faintedActive = makeUnitFromContent('echo_eave', {
      uid: 'ally_fainted',
      hp: 0,
      skillIds: ['echo_bell'],
    });
    const benchAmbushBloom = makeUnitFromContent('corrode_moss', {
      uid: 'ally_ambush_bloom',
      row: 'back',
      spd: 20,
      skillIds: ['corrode_bloom', 'corrode_ambush'],
    });
    const sturdyTarget = makeUnitFromContent('seal_stele', {
      uid: 'enemy_ambush_target',
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      spd: 6,
      hostility: 22,
      statuses: [], // 0 corrode pre-switch; corrode_ambush applies 2 corrode on forced switch!
      skillIds: ['basic_strike'],
    });
    const forcedUnlockState = withSyntheticBattle(base, {
      enemies: [sturdyTarget],
      partyMembers: [faintedActive, benchAmbushBloom],
      activeIndex: 0,
    });
    const vmUnlock = projectRunStateToViewModel(forcedUnlockState, { content: CONTENT_PACK });
    expect(vmUnlock.battle?.binding?.pactSetupHint).toContain('切[2]苔蚀兽→[J]腐渊溃爆');
    // Verify live sim actually executes forced switch -> corrode_bloom cleanly!
    const afterForcedSwitch = step(
      forcedUnlockState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const afterBloomCast = step(
      afterForcedSwitch,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterBloomCast.lastEvents.some((ev) => ev.type === 'action_ignored')).toBe(false);
    const vmAfterBloom = projectRunStateToViewModel(afterBloomCast, { content: CONTENT_PACK });
    const actualDelta =
      (vmAfterBloom.battle?.binding?.chancePct ?? 0) - (vmUnlock.battle?.binding?.chancePct ?? 0);
    expect(vmUnlock.battle?.binding?.pactSetupHint).toBe(
      `提契：切[2]苔蚀兽→[J]腐渊溃爆 (+${actualDelta}%)`,
    );
  });
});

// =============================================================================
// Finding 2: PactBreakdown.bonusBp Projection, HUD 5th Chip, Mid-turn Whispers & Popover
// =============================================================================

describe('[R50-Audit Finding 2 | P1] Honest bonusBp projection, Battle HUD chip, mid-turn whispers & popover order', () => {
  it('projects relic_vermilion_cord (+18%), relic_bastion_mail + affix_calm_tide (-19%), [Tab] alt target bonusBp, and omits 0', () => {
    // 1. Live sim battle with relic_vermilion_cord (+18%)
    const runCord = createRun(2026053, {
      starterParty: [{ speciesId: 'echo_eave' }],
      startingRelicIds: ['relic_vermilion_cord'],
      content: CONTENT_PACK,
    });
    const encCord = runCord.dungeon.encounters.find((e) => !e.resolved)!;
    const battleCord = stepIntoEncounter(runCord, encCord);
    expect(battleCord.battle!.pactFactors.breakdown.bonusBp).toBe(1800);

    const vmCordDefault = projectRunStateToViewModel(battleCord, { content: CONTENT_PACK });
    expect(vmCordDefault.battle?.binding?.breakdown.relicAffixBonusPct).toBe(18);

    // Ensure a 2nd living foe exists to test [Tab] alternate-target recalculation path
    const twoEnemyBattleCord: RunState =
      battleCord.battle!.enemies.length >= 2
        ? battleCord
        : {
            ...battleCord,
            battle: {
              ...battleCord.battle!,
              enemies: [
                battleCord.battle!.enemies[0]!,
                makeUnitFromContent('seal_stele', { uid: 'alt_foe_1', row: 'back' }),
              ],
            },
          };
    const vmCordAlt = projectRunStateToViewModel(twoEnemyBattleCord, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmCordAlt.battle?.binding?.targetInstanceId).toBe(
      twoEnemyBattleCord.battle!.enemies[1]!.uid,
    );
    expect(vmCordAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBe(18);

    // 2. Live sim battle with relic_bastion_mail (-24%) + active affix_calm_tide (+5%) = -19%
    const runNeg = createRun(2026054, {
      starterParty: [{ speciesId: 'echo_eave', affixes: ['affix_calm_tide'] }],
      startingRelicIds: ['relic_bastion_mail'],
      content: CONTENT_PACK,
    });
    const encNeg = runNeg.dungeon.encounters.find((e) => !e.resolved)!;
    const battleNeg = stepIntoEncounter(runNeg, encNeg);
    expect(battleNeg.battle!.pactFactors.breakdown.bonusBp).toBe(-1900);

    const vmNegDefault = projectRunStateToViewModel(battleNeg, { content: CONTENT_PACK });
    expect(vmNegDefault.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-19);

    const twoEnemyBattleNeg: RunState =
      battleNeg.battle!.enemies.length >= 2
        ? battleNeg
        : {
            ...battleNeg,
            battle: {
              ...battleNeg.battle!,
              enemies: [
                battleNeg.battle!.enemies[0]!,
                makeUnitFromContent('seal_stele', { uid: 'alt_foe_neg_1', row: 'back' }),
              ],
            },
          };
    const vmNegAlt = projectRunStateToViewModel(twoEnemyBattleNeg, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmNegAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBe(-19);

    // 3. Zero bonusBp strictly omitted in BOTH default and [Tab] alternate paths
    const runZero = createRun(2026055, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const encZero = runZero.dungeon.encounters.find((e) => !e.resolved)!;
    const battleZero = stepIntoEncounter(runZero, encZero);
    expect(battleZero.battle!.pactFactors.breakdown.bonusBp).toBeUndefined();

    const vmZeroDefault = projectRunStateToViewModel(battleZero, { content: CONTENT_PACK });
    expect(vmZeroDefault.battle?.binding?.breakdown.relicAffixBonusPct).toBeUndefined();
    expect('relicAffixBonusPct' in vmZeroDefault.battle!.binding!.breakdown).toBe(false);

    const twoEnemyBattleZero: RunState =
      battleZero.battle!.enemies.length >= 2
        ? battleZero
        : {
            ...battleZero,
            battle: {
              ...battleZero.battle!,
              enemies: [
                battleZero.battle!.enemies[0]!,
                makeUnitFromContent('seal_stele', { uid: 'alt_foe_zero_1', row: 'back' }),
              ],
            },
          };
    const vmZeroAlt = projectRunStateToViewModel(twoEnemyBattleZero, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmZeroAlt.battle?.binding?.breakdown.relicAffixBonusPct).toBeUndefined();
    expect('relicAffixBonusPct' in vmZeroAlt.battle!.binding!.breakdown).toBe(false);

    // 4. Symmetric integer rounding for odd half-percent bp values (+150 -> +2, -150 -> -2)
    const symPos = withSyntheticBattle(runZero, {
      enemies: [makeUnitFromContent('seal_stele', { uid: 'sym_foe' })],
      partyMembers: [makeUnitFromContent('echo_eave')],
      bonusBp: 150,
    });
    const symNeg = withSyntheticBattle(runZero, {
      enemies: [makeUnitFromContent('seal_stele', { uid: 'sym_foe' })],
      partyMembers: [makeUnitFromContent('echo_eave')],
      bonusBp: -150,
    });
    expect(
      projectRunStateToViewModel(symPos, { content: CONTENT_PACK }).battle?.binding?.breakdown
        .relicAffixBonusPct,
    ).toBe(2);
    expect(
      projectRunStateToViewModel(symNeg, { content: CONTENT_PACK }).battle?.binding?.breakdown
        .relicAffixBonusPct,
    ).toBe(-2);
  });

  it('renders conditional 5th factorBonusChip in Battle HUD for +18% / -19%, memoizes writes, and hides when 0/undefined', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const battleBaseVm = createPreviewViewModelSource('battle').getSnapshot();

    const makeVmWithBonus = (relicAffixBonusPct: number | undefined): UiViewModel => {
      const baseBinding = battleBaseVm.battle!.binding!;
      const nextBinding: BindingTelemetryView = {
        ...baseBinding,
        breakdown: {
          ...baseBinding.breakdown,
          ...(relicAffixBonusPct !== undefined ? { relicAffixBonusPct } : {}),
        },
      };
      return {
        ...battleBaseVm,
        phase: 'battle',
        battle: {
          ...battleBaseVm.battle!,
          binding: nextBinding,
        },
      };
    };

    const bindingFactors = activeDom.host.findByClass('nc-binding-factors')!;
    expect(bindingFactors.children.length).toBe(5);
    const factorBonusChip = bindingFactors.children[4]!;

    // 1. Undefined -> hidden
    hud.update(makeVmWithBonus(undefined), { isPreview: false });
    expect(factorBonusChip.hidden).toBe(true);

    // 2. Positive +18% -> visible, --pos class, exact copy & tooltip
    hud.update(makeVmWithBonus(18), { isPreview: false });
    expect(factorBonusChip.hidden).toBe(false);
    expect(factorBonusChip.classList.contains('nc-factor-chip--pos')).toBe(true);
    expect(factorBonusChip.classList.contains('nc-factor-chip--neg')).toBe(false);
    expect(factorBonusChip.textContent).toBe('▲ 契修 +18%');
    expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（+18%）');

    // 3. Memoization: identical value performs zero extra textContent writes
    const writesAfterPos = factorBonusChip.textWriteCount;
    hud.update(makeVmWithBonus(18), { isPreview: false });
    expect(factorBonusChip.textWriteCount).toBe(writesAfterPos);

    // 4. Negative -19% -> visible, --neg class, exact copy & tooltip
    hud.update(makeVmWithBonus(-19), { isPreview: false });
    expect(factorBonusChip.hidden).toBe(false);
    expect(factorBonusChip.classList.contains('nc-factor-chip--neg')).toBe(true);
    expect(factorBonusChip.classList.contains('nc-factor-chip--pos')).toBe(false);
    expect(factorBonusChip.textContent).toBe('▼ 契修 -19%');
    expect(factorBonusChip.title).toBe('遗物与当前主战词条净结契修正（-19%）');

    // 5. Back to 0 -> hidden cleanly
    hud.update(makeVmWithBonus(0), { isPreview: false });
    expect(factorBonusChip.hidden).toBe(true);
    expect(factorBonusChip.textContent).toBe('');
    expect(factorBonusChip.getAttribute('aria-label')).toBeNull();

    hud.destroy();
  });

  it('formats mid-turn stacks_lost_mid_turn and pact_condition_invalidated_mid_turn whispers with headline priority', () => {
    const base = createRun(2026056, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const foe = makeUnitFromContent('seal_stele', { uid: 'foe_whisper' });
    const battleState = withSyntheticBattle(base, {
      enemies: [foe],
      partyMembers: [base.party.members[0]!],
    });

    const stacksLostEvents: readonly SimEvent[] = [
      { type: 'action_ignored', inputType: 'use_skill', reason: 'stacks_lost_mid_turn' },
      {
        type: 'attack_resolved',
        actorUid: foe.uid,
        targetUid: base.party.members[0]!.uid,
        skillId: 'basic_strike',
        damage: 5,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      },
    ];
    const vmStacks = projectRunStateToViewModel(
      { ...battleState, tick: 12, lastEvents: stacksLostEvents },
      { content: CONTENT_PACK },
    );
    expect(vmStacks.latestEventLine).toBe('#12 状态层数被敌方提前清除，技能未消耗取消');

    const pactInvalidEvents: readonly SimEvent[] = [
      {
        type: 'action_ignored',
        inputType: 'attempt_pact',
        reason: 'pact_condition_invalidated_mid_turn',
      },
      {
        type: 'status_damage',
        targetUid: base.party.members[0]!.uid,
        statusId: 'corrode',
        damage: 3,
        blockedByShield: 0,
        remainingHp: 67,
        stacks: 1,
      },
    ];
    const vmPact = projectRunStateToViewModel(
      { ...battleState, tick: 19, lastEvents: pactInvalidEvents },
      { content: CONTENT_PACK },
    );
    expect(vmPact.latestEventLine).toBe(
      '#19 敌方气血或状态变动导致结契条件失效，本次结契未消耗次数',
    );
  });

  it('[d9fae81c P2-2] closes unpinned skill popover BEFORE syncSkillPopover on target change (zero wasted DOM rebuild)', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onCycleTarget: () => {},
    });
    const battleBaseVm = createPreviewViewModelSource('battle').getSnapshot();

    const makeTargetVm = (targetId: string, targetName: string, effectSummary: string): UiViewModel => {
      const skills: readonly SkillSlotView[] = [
        {
          id: 'echo_bell',
          name: '檐铃惊夜',
          keyHint: 'J',
          skillIndex: 0,
          castable: true,
          description: '越排击打后排',
          impactPreview: {
            targetSummary: `目标：${targetName}`,
            matchupTag: null,
            matchupTone: 'neutral',
            effectSummary,
          },
        },
      ];
      return {
        ...battleBaseVm,
        phase: 'battle',
        battle: {
          ...battleBaseVm.battle!,
          activeSkills: skills,
          selectedTargetName: targetName,
          livingFoeCount: 2,
          binding: {
            ...battleBaseVm.battle!.binding!,
            targetInstanceId: targetId,
            targetName,
          },
        },
      };
    };

    hud.update(makeTargetVm('foe_a', '碑印兽', '预计 12 伤'), { isPreview: false });

    // Hover slot 0 to open UNPINNED skill popover
    const skillBtn0 = activeDom.host.findAll((el) => el.dataset.skillSlot === '0' && el.tagName === 'BUTTON')[0]!;
    const battleActions = activeDom.host.findByClass('nc-battle-actions')!;
    battleActions.dispatch('mouseover', { target: skillBtn0 });

    const popover = activeDom.host.findByClass('nc-skill-popover')!;
    const popTitle = activeDom.host.findByClass('nc-skill-pop-title')!;
    const popBadges = activeDom.host.findByClass('nc-skill-pop-badges')!;
    expect(popover.hidden).toBe(false);

    const titleWritesBefore = popTitle.textWriteCount;
    const badgeReplacesBefore = popBadges.replaceChildrenCount;

    // Target changes -> unpinned popover MUST close BEFORE syncSkillPopover rebuilds DOM for new target!
    hud.update(makeTargetVm('foe_b', '墨印兽', '预计 18 伤'), { isPreview: false });
    expect(popover.hidden).toBe(true);
    expect(popTitle.textWriteCount).toBe(titleWritesBefore);
    expect(popBadges.replaceChildrenCount).toBe(badgeReplacesBefore);

    hud.destroy();
  });
});

// =============================================================================
// Finding 3: renderMinimap Draw Order & MinimapCellView.isCorridor
// =============================================================================

describe('[mon-world 09:49 P1] renderMinimap multi-pass draw order & MinimapCellView.isCorridor', () => {
  it('draws ALL room markers strictly AFTER the last terrain fillRect and wall-rim stroke, and BEFORE drawPlayerDiamond', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    // 6x6 grid with markers in top-left/interior cells followed by many subsequent (x+1, y) & (x, y+1) tiles
    const width = 6;
    const height = 6;
    const cells: MinimapCellView[] = [];
    const markerAt = new Map<string, MinimapCellView['marker']>([
      ['1,1', 'entrance'],
      ['2,1', 'relic'],
      ['1,2', 'sanctuary'],
      ['3,2', 'vault'],
      ['2,3', 'trap'],
      ['3,3', 'encounter'],
      ['4,3', 'exit'],
    ]);
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const isBorder = x === 0 || y === 0 || x === width - 1 || y === height - 1;
        const marker = markerAt.get(`${x},${y}`) ?? 'none';
        cells.push({
          x,
          y,
          walkable: !isBorder,
          fog: isBorder ? 'explored' : 'visible',
          marker,
          hasLantern: false,
          isCorridor: x === 2 && y === 2,
          ...(x === 3 && y === 3 ? { chasing: true } : {}),
        });
      }
    }

    const dungeon: DungeonView = {
      ...baseVm.dungeon,
      floor: 2,
      width,
      height,
      playerX: 4,
      playerY: 4,
      cells,
    };

    const minimapCanvas = activeDom.host.findByClass('nc-minimap-canvas')!;
    const spy = minimapCanvas.canvasSpy!;
    spy.reset();

    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon,
      },
      { isPreview: false },
    );

    // Every terrain tile fillRect uses w === h === cellSize (square cell >= 4px), while bgFill is full minimapW x minimapH.
    // Find the LAST terrain fillRect (after background fillRect, with w === h >= 4).
    const terrainFillRects = spy.ops.filter(
      (op) => op.kind === 'fillRect' && op.index > 0 && op.w !== undefined && op.w === op.h && op.w >= 4,
    );
    expect(terrainFillRects.length).toBeGreaterThanOrEqual(width * height);
    const lastTerrainFillIdx = terrainFillRects[terrainFillRects.length - 1]!.index;

    // Wall-rim strokes execute right after Pass 1 terrain fillRects, before Pass 2 markers.
    // Identify Pass 2 marker save/restore blocks (each marker in renderMinimap is wrapped in ctx.save() .. ctx.restore()
    // after the survey frame's save/restore at the start).
    // The survey frame is the very first save/restore (before terrainFillRects).
    const postTerrainSaves = spy.ops.filter(
      (op) => op.kind === 'save' && op.index > lastTerrainFillIdx,
    );
    // At least 7 marked cells (+ nested saves inside drawRoomMarker / drawPlayerDiamond)
    expect(postTerrainSaves.length).toBeGreaterThanOrEqual(7);

    // Verify NO terrain cell fillRect occurs after the first marker save!
    const firstMarkerSaveIdx = postTerrainSaves[0]!.index;
    const terrainFillsAfterMarker = terrainFillRects.filter((op) => op.index > firstMarkerSaveIdx);
    expect(terrainFillsAfterMarker).toHaveLength(0);

    // Verify batched wall-rim strokes occurred strictly BETWEEN lastTerrainFillIdx and firstMarkerSaveIdx!
    const wallRimStrokes = spy.ops.filter(
      (op) => op.kind === 'stroke' && op.index > lastTerrainFillIdx && op.index < firstMarkerSaveIdx,
    );
    expect(wallRimStrokes.length).toBeGreaterThanOrEqual(1);
    expect(wallRimStrokes.length).toBeLessThanOrEqual(2);

    // Verify drawPlayerDiamond executes strictly AFTER the last room marker (its halo arc + diamond fills/strokes
    // appear at the very end of the draw op stream).
    // Chasing ring arc is drawn for (3,3); player diamond halo arc is drawn at (4,4) (largest x,y).
    const arcsAfterWallRim = spy.ops.filter(
      (op) => op.kind === 'arc' && op.index > firstMarkerSaveIdx,
    );
    expect(arcsAfterWallRim.length).toBeGreaterThanOrEqual(2);
    const lastArc = arcsAfterWallRim[arcsAfterWallRim.length - 1]!;
    // All chasing halo arcs (at cell 3,3) must precede the player diamond halo/beacon arcs (at cell 4,4)
    const earlierArcs = arcsAfterWallRim.slice(0, -1);
    expect(earlierArcs.some((a) => a.x! < lastArc.x! && a.y! < lastArc.y!)).toBe(true);

    // Source verification: zero per-frame allocation scratch array cleared in finally
    const hudSrc = fs.readFileSync(path.resolve(__dirname, '../src/ui/hud.ts'), 'utf8');
    expect(hudSrc).toContain('minimapMarkedCellsScratch');
    expect(hudSrc).toMatch(/finally\s*\{\s*minimapMarkedCellsScratch\.length\s*=\s*0/);

    hud.destroy();
  });

  it('projects MinimapCellView.isCorridor accurately from state.dungeon.tiles === "corridor" on both live and synthetic floors', () => {
    const run = createRun(2026057, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
    });
    const vm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    expect(vm.dungeon.cells.length).toBe(run.dungeon.tiles.length);

    let corridorCount = 0;
    let floorCount = 0;
    for (let i = 0; i < run.dungeon.tiles.length; i += 1) {
      const tile = run.dungeon.tiles[i];
      const cell = vm.dungeon.cells[i]!;
      expect(cell.isCorridor).toBe(tile === 'corridor');
      if (tile === 'corridor') corridorCount += 1;
      if (tile === 'floor') floorCount += 1;
    }
    expect(corridorCount).toBeGreaterThan(0);
    expect(floorCount).toBeGreaterThan(0);

    // Synthetic 4-tile check covering all TileKind variants
    const syntheticTiles: readonly TileKind[] = ['wall', 'floor', 'corridor', 'stairs_down'];
    const syntheticState: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        width: 2,
        height: 2,
        tiles: syntheticTiles,
        visible: [true, true, true, true],
        explored: [true, true, true, true],
        rooms: [],
        encounters: [],
        shrines: [],
        sanctuaries: [],
        vaults: [],
        traps: [],
        stairsPos: { x: 1, y: 1 },
        playerPos: { x: 1, y: 0 },
      },
    };
    const vmSyn = projectRunStateToViewModel(syntheticState, { content: CONTENT_PACK });
    expect(vmSyn.dungeon.cells.map((c) => c.isCorridor)).toEqual([false, false, true, false]);
  });

  it('keeps dynamic 60+-species CONTENT_PACK compatibility and zero forbidden terms across all owned files', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(60);
    for (const relPath of ['src/ui/viewModel.ts', 'src/ui/liveAdapter.ts', 'src/ui/hud.ts'] as const) {
      const content = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      expect(findForbiddenTerm(content), `${relPath} violated forbidden term redline`).toBeNull();
    }
  });
});
