import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  findCounteringLivingEnemyElement,
  findWeaknessBenchAlly,
  findWeaknessBenchAllyWithRisk,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type CreatureInstance,
  type Element,
  type EnemyIntent,
  type RunState,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel, UnitSwitchForecastView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub with Canvas & Property Mutation Tracking
// =============================================================================

class TrackedElement {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public parentNode: TrackedElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: TrackedElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];

  private _className = '';
  private _textContent = '';
  public classNameWrites = 0;
  public textContentWrites = 0;

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this._className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
    contains: (token: string): boolean => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
    if (this.tagName === 'CANVAS') {
      this.width = 300;
      this.height = 150;
    }
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this.classNameWrites += 1;
    this._className = val;
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textContentWrites += 1;
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild<T extends TrackedElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public replaceChildren(...nodes: TrackedElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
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

  public addEventListener(type: string, listener: (event: unknown) => void): void {
    this.listeners.push({ type, listener });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public closest(): TrackedElement | null {
    return null;
  }

  public focus(): void {}
  public blur(): void {}
  public scrollIntoView(): void {}

  public getContext(): CanvasRenderingContext2D {
    const noop = () => {};
    return {
      setTransform: noop,
      resetTransform: noop,
      clearRect: noop,
      save: noop,
      restore: noop,
      translate: noop,
      scale: noop,
      rotate: noop,
      beginPath: noop,
      closePath: noop,
      moveTo: noop,
      lineTo: noop,
      arc: noop,
      ellipse: noop,
      quadraticCurveTo: noop,
      bezierCurveTo: noop,
      rect: noop,
      roundRect: noop,
      fill: noop,
      stroke: noop,
      fillRect: noop,
      strokeRect: noop,
      fillText: noop,
      strokeText: noop,
      clip: noop,
      setLineDash: noop,
      drawImage: noop,
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: noop }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }

  public findAll(predicate: (el: TrackedElement) => boolean): TrackedElement[] {
    const out: TrackedElement[] = [];
    const visit = (node: TrackedElement): void => {
      if (predicate(node)) out.push(node);
      for (const c of node.children) visit(c);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): TrackedElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

function installFakeDom(): {
  readonly host: TrackedElement;
  readonly createdCanvases: TrackedElement[];
  readonly restore: () => void;
} {
  const host = new TrackedElement('div');
  const createdCanvases: TrackedElement[] = [];
  const g = globalThis as Record<string, unknown>;
  const saved = {
    document: g.document,
    window: g.window,
    Element: g.Element,
    HTMLElement: g.HTMLElement,
    HTMLButtonElement: g.HTMLButtonElement,
    Node: g.Node,
  };

  g.document = {
    body: host,
    activeElement: null,
    createElement: (tag: string) => {
      const el = new TrackedElement(tag);
      if (tag.toLowerCase() === 'canvas') {
        createdCanvases.push(el);
      }
      return el;
    },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.window = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  g.Element = TrackedElement;
  g.HTMLElement = TrackedElement;
  g.HTMLButtonElement = TrackedElement;
  g.Node = TrackedElement;

  return {
    host,
    createdCanvases,
    restore: () => {
      for (const [key, val] of Object.entries(saved)) {
        if (val === undefined) delete g[key];
        else g[key] = val;
      }
    },
  };
}

// =============================================================================
// Battle Fixture Helpers
// =============================================================================

function walkIntoFirstBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK });
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 80 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: 'up' | 'down' | 'left' | 'right' | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: 'up' | 'down' | 'left' | 'right' | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of dirs) {
        const nx = cur.x + d.dx;
        const ny = cur.y + d.dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const key = `${nx},${ny}`;
        if (visited.has(key) || tiles[ny * width + nx] === 'wall') continue;
        visited.add(key);
        const firstDir = cur.firstDir ?? d.dir;
        if (targets.has(key)) {
          chosenDir = firstDir;
          break;
        }
        queue.push({ x: nx, y: ny, firstDir });
      }
    }
    if (chosenDir === null) break;
    state = step(state, { type: 'move', dir: chosenDir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function makeCustomBattleState(
  base: RunState,
  opts: {
    readonly activeIndex?: number;
    readonly partyOverrides?: ReadonlyArray<Partial<CreatureInstance> | undefined>;
    readonly enemies: readonly CreatureInstance[];
    readonly enemyIntents: readonly EnemyIntent[];
  },
): RunState {
  const activeIndex = opts.activeIndex ?? base.party.activeIndex;
  const members = base.party.members.map((m, idx) => {
    const ov = opts.partyOverrides?.[idx];
    return ov ? { ...m, ...ov } : m;
  });
  return {
    ...base,
    party: {
      ...base.party,
      activeIndex,
      members,
    },
    battle: {
      ...base.battle!,
      enemies: opts.enemies,
      enemyIntents: opts.enemyIntents,
      pactTargetUid: opts.enemies.find((e) => e !== undefined && e.hp > 0)?.uid ?? null,
    },
  };
}

// =============================================================================
// Track C: Battle Switch-In WuXing Matchup & Incoming-Risk Forecast
// =============================================================================

describe('Track C: Battle Switch-In WuXing Matchup & Incoming-Risk Forecast', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('Floor 1 Battle 1 (corrode_rust Metal + ember_candle Fire) warns bench [2] 苔蚀兽 as 遭克 ▼ with WuXing-adjusted incoming damage & marks [3] 烛烬兽 (Fire) as 克敌 ▲', () => {
    const liveBattle16780 = walkIntoFirstBattle(16780);
    const liveVm = projectRunStateToViewModel(liveBattle16780, { content: CONTENT_PACK });
    expect(liveVm.party[0]?.isActive).toBe(true);
    expect(liveVm.party[0]?.switchForecast).toBeUndefined();
    expect(liveVm.party[1]?.switchForecast).toBeDefined();
    expect(liveVm.party[2]?.switchForecast).toBeDefined();

    // Pin the exact corrode_rust (metal, 18 dmg) + ember_candle (fire, 23 dmg) duo so assertions stay invariant across 24/36/48+ species pools
    const foeTemplate = liveBattle16780.battle!.enemies[0]!;
    const rustFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_rust_metal',
      speciesId: 'corrode_rust',
      clan: 'corrode',
      element: 'metal',
      row: 'front',
      hp: 64,
      maxHp: 64,
      shield: 6,
      spd: 9,
      weakness: 0,
      statuses: [],
    };
    const candleFoe: CreatureInstance = {
      ...foeTemplate,
      uid: 'foe_candle_fire',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      row: 'back',
      hp: 45,
      maxHp: 45,
      shield: 0,
      spd: 11,
      weakness: 0,
      statuses: [],
    };
    const battle16780 = makeCustomBattleState(liveBattle16780, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 82, maxHp: 82, shield: 0, spd: 16, charge: 1 },
        { hp: 80, maxHp: 80, shield: 0, spd: 14, charge: 1 },
        { hp: 84, maxHp: 84, shield: 0, spd: 11, charge: 1 },
      ],
      enemies: [rustFoe, candleFoe],
      enemyIntents: [
        {
          actorUid: rustFoe.uid,
          skillId: 'corrode_bite',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 18,
        },
        {
          actorUid: candleFoe.uid,
          skillId: 'ember_sear',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 23,
        },
      ],
    });
    const vm = projectRunStateToViewModel(battle16780, { content: CONTENT_PACK });

    // Active [1] 檐鸣兽 must NOT carry switchForecast
    expect(vm.party[0]?.isActive).toBe(true);
    expect(vm.party[0]?.switchForecast).toBeUndefined();

    // Enemies must NEVER carry switchForecast
    for (const foe of vm.battle?.foes ?? []) {
      expect(foe.switchForecast).toBeUndefined();
    }

    // Bench [2] 苔蚀兽 (wood) faces corrode_rust (metal, 18 vs active metal -> 24 vs wood)
    // + ember_candle (fire, 23 vs active metal [×1.35] -> 17 vs wood [×1.0]) = 41 raw incoming damage
    const mossForecast = vm.party[1]?.switchForecast;
    expect(mossForecast).toBeDefined();
    expect(mossForecast?.matchup).toBe('disadvantage');
    expect(mossForecast?.counteredByEnemyElement).toBe('metal');
    expect(mossForecast?.isForcedSwitch).toBe(false);
    expect(mossForecast?.estimatedIncomingDamage).toBe(41);
    expect(mossForecast?.estimatedNetDamage).toBe(41);
    expect(mossForecast?.highRisk).toBe(true);
    expect(mossForecast?.lethalRisk).toBe(false);
    expect(mossForecast?.badgeLabel).toBe('遭克 ▼');
    expect(mossForecast?.badgeTone).toBe('disadvantage');
    expect(mossForecast?.tooltip).toContain('金行克制');
    expect(mossForecast?.tooltip).toContain('41');
    expect(mossForecast?.tooltip).toContain('[J]');
    expect(mossForecast?.tooltip).toContain('[L]冷苔润契');
    expect(findForbiddenTerm(mossForecast!.tooltip)).toBeNull();
    expect(findForbiddenTerm(mossForecast!.badgeLabel!)).toBeNull();

    // Bench [3] 烛烬兽 (fire) counters corrode_rust (metal):
    // corrode_rust (18 × 7500 / 10000 = 14) + ember_candle (23 × 10000 / 13500 = 17) = 31 incoming (< 45% of 84 = 38)
    const candleForecast = vm.party[2]?.switchForecast;
    expect(candleForecast).toBeDefined();
    expect(candleForecast?.matchup).toBe('advantage');
    expect(candleForecast?.counteredByEnemyElement).toBeNull();
    expect(candleForecast?.countersEnemyElement).toBe('metal');
    expect(candleForecast?.isForcedSwitch).toBe(false);
    expect(candleForecast?.estimatedIncomingDamage).toBe(31);
    expect(candleForecast?.estimatedNetDamage).toBe(31);
    expect(candleForecast?.highRisk).toBe(false);
    expect(candleForecast?.lethalRisk).toBe(false);
    expect(candleForecast?.badgeLabel).toBe('克敌 ▲');
    expect(candleForecast?.badgeTone).toBe('advantage');
    expect(candleForecast?.tooltip).toContain('克制敌方金行');
    expect(candleForecast?.tooltip).toContain('31');
    expect(findForbiddenTerm(candleForecast!.tooltip)).toBeNull();

    // Onboarding coach on Seed 16780 Battle 1 must honestly warn about Metal counter instead of blindly feeding 苔蚀兽
    const hint = resolveExploreOnboardingHint(battle16780, vm, 0, false, CONTENT_PACK);
    expect(hint?.mode).toBe('battle_attack');
    expect(hint?.text).toContain('苔蚀兽');
    expect(hint?.text).toContain('（注意遭金行克制，换入承伤较高）');
    expect(findForbiddenTerm(hint!.text)).toBeNull();
  });

  it('uses exact WuXing cycle (metal>wood>earth>water>fire>metal) with 13500/10000/7500 bp integer math, skips 0-damage & fainted intents', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Test reverse resistance (7500 -> 13500): Metal foe attacks Fire active (10 dmg at 7500 bp) -> Wood bench takes round(10 * 13500 / 7500) = 18
    // Also add a non-attack (estimatedDamage: 0) intent and a fainted enemy intent (hp: 0) that must contribute 0!
    const state = makeCustomBattleState(base, {
      activeIndex: 2, // ember_candle (fire) active
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' }, // slot 1 bench: earth (neutral vs metal, counters water)
        { hp: 80, maxHp: 80, shield: 0, element: 'wood' }, // slot 2 bench: wood (countered by metal)
        { hp: 80, maxHp: 80, shield: 0, element: 'fire' }, // slot 3 active: fire (resists metal 7500)
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_metal', element: 'metal', hp: 50, maxHp: 50 },
        { ...templateFoe, uid: 'foe_water_defend', element: 'water', hp: 50, maxHp: 50 },
        { ...templateFoe, uid: 'foe_dead_wood', element: 'wood', hp: 0, maxHp: 50 },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_metal',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
        {
          actorUid: 'foe_water_defend',
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
        {
          actorUid: 'foe_dead_wood',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 40,
        },
      ],
    });

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });

    // Slot 1 (earth): dead wood foe must NOT counter earth! Living water foe IS countered by earth!
    // Metal attack vs fire active (7500) -> earth bench (10000): round(10 * 10000 / 7500) = 13
    const earthForecast = vm.party[0]?.switchForecast;
    expect(earthForecast?.matchup).toBe('advantage');
    expect(earthForecast?.counteredByEnemyElement).toBeNull();
    expect(earthForecast?.countersEnemyElement).toBe('water');
    expect(earthForecast?.estimatedIncomingDamage).toBe(13);
    expect(earthForecast?.badgeLabel).toBe('克敌 ▲');
    expect(earthForecast?.highRisk).toBe(false);

    // Slot 2 (wood): metal foe counters wood! round(10 * 13500 / 7500) = 18
    const woodForecast = vm.party[1]?.switchForecast;
    expect(woodForecast?.matchup).toBe('disadvantage');
    expect(woodForecast?.counteredByEnemyElement).toBe('metal');
    expect(woodForecast?.estimatedIncomingDamage).toBe(18);
    expect(woodForecast?.badgeLabel).toBe('遭克 ▼');
    expect(woodForecast?.highRisk).toBe(true);

    // Verify full 5-element cycle in findCounteringLivingEnemyElement
    const cyclePairs: ReadonlyArray<readonly [Element, Element]> = [
      ['metal', 'wood'],
      ['wood', 'earth'],
      ['earth', 'water'],
      ['water', 'fire'],
      ['fire', 'metal'],
    ];
    for (const [attackerEl, defenderEl] of cyclePairs) {
      const cycleState = makeCustomBattleState(base, {
        enemies: [{ ...templateFoe, uid: 'foe_c', element: attackerEl, hp: 40, maxHp: 40 }],
        enemyIntents: [],
      });
      expect(findCounteringLivingEnemyElement(cycleState.battle, defenderEl)).toBe(attackerEl);
      expect(findCounteringLivingEnemyElement(cycleState.battle, attackerEl)).toBeNull();
    }
  });

  it('handles shield absorption, 45% heavy damage (承压 !), lethal damage (危·致死), and calm neutral (badgeLabel: null)', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Neutral foe (earth vs metal active -> 10000; vs fire bench -> 10000; vs metal bench -> 10000)
    // Case 1: 12 dmg vs 80 HP neutral -> calm (badgeLabel: null, highRisk: false)
    const calmState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 80, maxHp: 80, shield: 0, element: 'fire' },
      ],
      enemies: [{ ...templateFoe, uid: 'foe_e', element: 'earth', hp: 50, maxHp: 50 }],
      enemyIntents: [
        {
          actorUid: 'foe_e',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 12,
        },
      ],
    });
    const calmVm = projectRunStateToViewModel(calmState, { content: CONTENT_PACK });
    expect(calmVm.party[1]?.switchForecast?.matchup).toBe('neutral');
    expect(calmVm.party[1]?.switchForecast?.highRisk).toBe(false);
    expect(calmVm.party[1]?.switchForecast?.badgeLabel).toBeNull();
    expect(calmVm.party[1]?.switchForecast?.badgeTone).toBeNull();

    // Case 2: 36 dmg vs 80 HP neutral (ceil(80 * 0.45) = 36) -> 承压 ! (risk)
    // Slot 2 has 20 shield -> netDamage = 16 < 36 -> calm (badgeLabel: null, highRisk: false, tooltip notes shield!)
    const riskState = makeCustomBattleState(calmState, {
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 80, maxHp: 80, shield: 20, element: 'fire' },
      ],
      enemies: [{ ...templateFoe, uid: 'foe_e', element: 'earth', hp: 50, maxHp: 50 }],
      enemyIntents: [
        {
          actorUid: 'foe_e',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 36,
        },
      ],
    });
    const riskVm = projectRunStateToViewModel(riskState, { content: CONTENT_PACK });
    expect(riskVm.party[1]?.switchForecast?.badgeLabel).toBe('承压 !');
    expect(riskVm.party[1]?.switchForecast?.badgeTone).toBe('risk');
    expect(riskVm.party[1]?.switchForecast?.highRisk).toBe(true);
    expect(riskVm.party[1]?.switchForecast?.lethalRisk).toBe(false);

    // Shield absorbs 20 -> netDamage = 16 < 36 -> drops back to calm!
    expect(riskVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(36);
    expect(riskVm.party[2]?.switchForecast?.estimatedNetDamage).toBe(16);
    expect(riskVm.party[2]?.switchForecast?.badgeLabel).toBeNull();
    expect(riskVm.party[2]?.switchForecast?.highRisk).toBe(false);
    expect(riskVm.party[2]?.switchForecast?.tooltip).toContain('护盾');
    expect(riskVm.party[2]?.switchForecast?.tooltip).toContain('16');

    // Case 3: Lethal netDamage >= hp on both countered AND advantage bench allies!
    // Enemy is Metal (20 dmg vs Earth active -> 27 vs Wood bench; 15 vs Fire bench)
    // Wood bench has 25 HP -> lethal! Fire bench has 15 HP (advantage vs Metal!) -> ALSO lethal!
    const lethalState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 25, maxHp: 84, shield: 0, element: 'wood' },
        { hp: 15, maxHp: 84, shield: 0, element: 'fire' },
      ],
      enemies: [{ ...templateFoe, uid: 'foe_m', element: 'metal', hp: 50, maxHp: 50 }],
      enemyIntents: [
        {
          actorUid: 'foe_m',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
      ],
    });
    const lethalVm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    expect(lethalVm.party[1]?.switchForecast?.matchup).toBe('disadvantage');
    expect(lethalVm.party[1]?.switchForecast?.lethalRisk).toBe(true);
    expect(lethalVm.party[1]?.switchForecast?.highRisk).toBe(true);
    expect(lethalVm.party[1]?.switchForecast?.badgeLabel).toBe('危·致死');
    expect(lethalVm.party[1]?.switchForecast?.badgeTone).toBe('lethal');

    expect(lethalVm.party[2]?.switchForecast?.matchup).toBe('advantage');
    expect(lethalVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(15);
    expect(lethalVm.party[2]?.switchForecast?.lethalRisk).toBe(true);
    expect(lethalVm.party[2]?.switchForecast?.highRisk).toBe(true);
    expect(lethalVm.party[2]?.switchForecast?.badgeLabel).toBe('危·致死');
    expect(lethalVm.party[2]?.switchForecast?.badgeTone).toBe('lethal');

    // Case 4: Advantage bench with non-lethal >= 45% HP net damage keeps 克敌 ▲ with highRisk: true
    const advHeavyState = makeCustomBattleState(lethalState, {
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 84, maxHp: 84, shield: 0, element: 'wood' },
        { hp: 30, maxHp: 84, shield: 0, element: 'fire' }, // 15 >= ceil(30*0.45)=14, non-lethal
      ],
      enemies: [{ ...templateFoe, uid: 'foe_m', element: 'metal', hp: 50, maxHp: 50 }],
      enemyIntents: [
        {
          actorUid: 'foe_m',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
      ],
    });
    const advHeavyVm = projectRunStateToViewModel(advHeavyState, { content: CONTENT_PACK });
    expect(advHeavyVm.party[2]?.switchForecast?.matchup).toBe('advantage');
    expect(advHeavyVm.party[2]?.switchForecast?.badgeLabel).toBe('克敌 ▲');
    expect(advHeavyVm.party[2]?.switchForecast?.highRisk).toBe(true);
    expect(advHeavyVm.party[2]?.switchForecast?.lethalRisk).toBe(false);
  });

  it('forced switch (activeMember.hp <= 0) sets estimatedIncomingDamage=0, highRisk=false, and free-switch tooltip', () => {
    const battle16780 = walkIntoFirstBattle(16780);
    const forcedState = makeCustomBattleState(battle16780, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 0 }, // active 檐鸣兽 fainted!
        { hp: 10 }, // even low-HP 苔蚀兽 takes 0 dmg on forced switch!
        { hp: 84 },
      ],
      enemies: battle16780.battle!.enemies,
      enemyIntents: battle16780.battle!.enemyIntents,
    });
    const vm = projectRunStateToViewModel(forcedState, { content: CONTENT_PACK });

    expect(vm.party[0]?.switchForecast).toBeUndefined();

    const mossForced = vm.party[1]?.switchForecast;
    expect(mossForced).toBeDefined();
    expect(mossForced?.isForcedSwitch).toBe(true);
    expect(mossForced?.estimatedIncomingDamage).toBe(0);
    expect(mossForced?.estimatedNetDamage).toBe(0);
    expect(mossForced?.highRisk).toBe(false);
    expect(mossForced?.lethalRisk).toBe(false);
    expect(mossForced?.matchup).toBe('disadvantage');
    expect(mossForced?.badgeLabel).toBe('遭克 ▼');
    expect(mossForced?.tooltip).toContain('主战已退场：切入「苔蚀兽」不耗回合（免受本回合敌袭）');
    expect(findForbiddenTerm(mossForced!.tooltip)).toBeNull();

    const candleForced = vm.party[2]?.switchForecast;
    expect(candleForced?.isForcedSwitch).toBe(true);
    expect(candleForced?.estimatedIncomingDamage).toBe(0);
    expect(candleForced?.highRisk).toBe(false);
    expect(candleForced?.matchup).toBe('advantage');
    expect(candleForced?.badgeLabel).toBe('克敌 ▲');
    expect(candleForced?.tooltip).toContain('主战已退场：切入「烛烬兽」不耗回合（免受本回合敌袭）');

    // Onboarding coach during forced switch still notes the Metal counter without falsely saying it costs a turn
    const forcedHint = resolveExploreOnboardingHint(forcedState, vm, 0, false, CONTENT_PACK);
    expect(forcedHint?.mode).toBe('battle_attack');
    expect(forcedHint?.text).toContain('苔蚀兽');
    expect(forcedHint?.text).toContain('遭金行克制');
    expect(forcedHint?.text).toContain('不耗回合');
    expect(findForbiddenTerm(forcedHint!.text)).toBeNull();
  });

  it('omits switchForecast in explore phase, on active units, on fainted bench units, and on foes', () => {
    const exploreRun = createRun(16780, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    expect(exploreRun.phase).toBe('explore');
    const exploreVm = projectRunStateToViewModel(exploreRun, { content: CONTENT_PACK });
    for (const unit of exploreVm.party) {
      expect(unit.switchForecast).toBeUndefined();
    }

    const battle16780 = walkIntoFirstBattle(16780);
    const faintedBenchState = makeCustomBattleState(battle16780, {
      activeIndex: 0,
      partyOverrides: [undefined, { hp: 0 }, undefined],
      enemies: battle16780.battle!.enemies,
      enemyIntents: battle16780.battle!.enemyIntents,
    });
    const battleVm = projectRunStateToViewModel(faintedBenchState, { content: CONTENT_PACK });
    expect(battleVm.party[0]?.switchForecast).toBeUndefined();
    expect(battleVm.party[1]?.switchForecast).toBeUndefined();
    expect(battleVm.party[2]?.switchForecast).toBeDefined();
    for (const foe of battleVm.battle?.foes ?? []) {
      expect(foe.switchForecast).toBeUndefined();
    }
  });

  it('sceneHelpers prefers an uncountered ready weakness bench ally over a countered one, and warns when only countered ally exists', () => {
    // Active [1] ember_candle (fire, no weakness skill)
    // Bench [2] corrode_moss (wood, ready 冷苔润契, COUNTERED by living Metal enemy)
    // Bench [3] echo_eave (metal, charge=2 -> ready 余音震律, NOT countered by Metal enemy!)
    const base = walkIntoFirstBattle(16780, [
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'echo_eave' },
    ]);
    const templateFoe = base.battle!.enemies[0]!;
    const metalOnlyFoe = { ...templateFoe, uid: 'foe_metal', element: 'metal' as const, hp: 60, maxHp: 60, weakness: 0 };

    const multiBenchState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80 },
        { hp: 84, maxHp: 84 }, // slot 2: corrode_moss (wood) -> countered by metal!
        { hp: 78, maxHp: 78, charge: 2 }, // slot 3: echo_eave (metal) -> NOT countered by metal!
      ],
      enemies: [metalOnlyFoe],
      enemyIntents: [],
    });
    const multiVm = projectRunStateToViewModel(multiBenchState, { content: CONTENT_PACK });

    // Both helpers must prefer uncountered slot 3 (檐鸣兽) over countered slot 2 (苔蚀兽)!
    expect(findWeaknessBenchAlly(multiBenchState, multiVm, CONTENT_PACK)).toEqual({
      slotNumber: 3,
      name: '檐鸣兽',
      skillName: '余音震律',
    });
    expect(findWeaknessBenchAllyWithRisk(multiBenchState, multiVm, CONTENT_PACK)).toEqual({
      slotNumber: 3,
      name: '檐鸣兽',
      skillName: '余音震律',
      counteredByEnemyElement: null,
    });
    const multiHint = resolveExploreOnboardingHint(multiBenchState, multiVm, 0, false, CONTENT_PACK);
    expect(multiHint?.text).toContain('[3]');
    expect(multiHint?.text).toContain('檐鸣兽');
    expect(multiHint?.text).not.toContain('换入承伤较高');

    // Now drop slot 3 charge to 0 so ONLY countered slot 2 (苔蚀兽) has a ready weakness skill
    const onlyCounteredState = makeCustomBattleState(multiBenchState, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80 },
        { hp: 84, maxHp: 84 },
        { hp: 78, maxHp: 78, charge: 0 },
      ],
      enemies: [metalOnlyFoe],
      enemyIntents: [],
    });
    const onlyCounteredVm = projectRunStateToViewModel(onlyCounteredState, { content: CONTENT_PACK });
    expect(findWeaknessBenchAllyWithRisk(onlyCounteredState, onlyCounteredVm, CONTENT_PACK)).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '冷苔润契',
      counteredByEnemyElement: 'metal',
    });
    const counteredHint = resolveExploreOnboardingHint(
      onlyCounteredState,
      onlyCounteredVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(counteredHint?.text).toContain('[2]');
    expect(counteredHint?.text).toContain('苔蚀兽');
    expect(counteredHint?.text).toContain('（注意遭金行克制，换入承伤较高）');
    expect(findForbiddenTerm(counteredHint!.text)).toBeNull();

    // If the metal enemy fainted and only a non-countering water enemy remains, counteredByEnemyElement becomes null!
    const deadMetalState = makeCustomBattleState(onlyCounteredState, {
      enemies: [
        { ...metalOnlyFoe, hp: 0 },
        { ...templateFoe, uid: 'foe_water', element: 'water', hp: 50, maxHp: 50, weakness: 0 },
      ],
      enemyIntents: [],
    });
    const deadMetalVm = projectRunStateToViewModel(deadMetalState, { content: CONTENT_PACK });
    expect(findWeaknessBenchAllyWithRisk(deadMetalState, deadMetalVm, CONTENT_PACK)).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '冷苔润契',
      counteredByEnemyElement: null,
    });
    const safeHint = resolveExploreOnboardingHint(deadMetalState, deadMetalVm, 0, false, CONTENT_PACK);
    expect(safeHint?.text).not.toContain('换入承伤较高');
  });

  it('HUD renders memoized colorblind-safe .nc-switch-badge pills with zero extra canvases, appends tooltip to title & aria-label, and hides cleanly outside battle', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement);
    const canvasCountAfterMount = dom.createdCanvases.length;

    const battle16780 = walkIntoFirstBattle(16780);
    const battleVm = projectRunStateToViewModel(battle16780, { content: CONTENT_PACK });

    hud.update(battleVm, { isPreview: false });

    // ZERO new <canvas> allocations for switch forecast badges
    expect(dom.createdCanvases.length).toBe(canvasCountAfterMount);

    const slots = dom.host.findAll((el) => el.classList.contains('nc-party-slot'));
    expect(slots).toHaveLength(3);

    const badge0 = slots[0]!.findByClass('nc-switch-badge');
    const badge1 = slots[1]!.findByClass('nc-switch-badge');
    const badge2 = slots[2]!.findByClass('nc-switch-badge');
    expect(badge0).not.toBeNull();
    expect(badge1).not.toBeNull();
    expect(badge2).not.toBeNull();

    // Active slot 0: badge hidden
    expect(badge0!.hidden).toBe(true);
    // Bench slot 1 (苔蚀兽): 遭克 ▼ with --disadvantage modifier
    expect(badge1!.hidden).toBe(false);
    expect(badge1!.textContent).toBe('遭克 ▼');
    expect(badge1!.classList.contains('nc-switch-badge--disadvantage')).toBe(true);
    expect(slots[1]!.title).toContain(battleVm.party[1]!.switchForecast!.tooltip);
    expect(slots[1]!.getAttribute('aria-label')).toContain(battleVm.party[1]!.switchForecast!.tooltip);

    // Bench slot 2 (烛烬兽): 克敌 ▲ with --advantage modifier
    expect(badge2!.hidden).toBe(false);
    expect(badge2!.textContent).toBe('克敌 ▲');
    expect(badge2!.classList.contains('nc-switch-badge--advantage')).toBe(true);
    expect(slots[2]!.title).toContain(battleVm.party[2]!.switchForecast!.tooltip);
    expect(slots[2]!.getAttribute('aria-label')).toContain(battleVm.party[2]!.switchForecast!.tooltip);

    // Memoization: updating again with identical state must NOT churn badge DOM writes
    const writes1Before = badge1!.textContentWrites + badge1!.classNameWrites;
    const writes2Before = badge2!.textContentWrites + badge2!.classNameWrites;
    hud.update(battleVm, { isPreview: false });
    expect(badge1!.textContentWrites + badge1!.classNameWrites).toBe(writes1Before);
    expect(badge2!.textContentWrites + badge2!.classNameWrites).toBe(writes2Before);

    // Render --risk (承压 !) and --lethal (危·致死) tones cleanly
    const riskForecast: UnitSwitchForecastView = {
      matchup: 'neutral',
      counteredByEnemyElement: null,
      countersEnemyElement: null,
      estimatedIncomingDamage: 40,
      estimatedNetDamage: 40,
      highRisk: true,
      lethalRisk: false,
      isForcedSwitch: false,
      badgeLabel: '承压 !',
      badgeTone: 'risk',
      tooltip: '切入「苔蚀兽」：五行持平 · 换入耗1回合，预计承伤 40',
    };
    const lethalForecast: UnitSwitchForecastView = {
      matchup: 'disadvantage',
      counteredByEnemyElement: 'metal',
      countersEnemyElement: null,
      estimatedIncomingDamage: 50,
      estimatedNetDamage: 50,
      highRisk: true,
      lethalRisk: true,
      isForcedSwitch: false,
      badgeLabel: '危·致死',
      badgeTone: 'lethal',
      tooltip: '切入「烛烬兽」：遭敌方金行克制（×1.35） · 换入耗1回合，预计承伤 50（危·致死）',
    };
    const tonesVm: UiViewModel = {
      ...battleVm,
      party: [
        battleVm.party[0]!,
        { ...battleVm.party[1]!, switchForecast: riskForecast },
        { ...battleVm.party[2]!, switchForecast: lethalForecast },
      ],
    };
    hud.update(tonesVm, { isPreview: false });
    expect(badge1!.hidden).toBe(false);
    expect(badge1!.textContent).toBe('承压 !');
    expect(badge1!.classList.contains('nc-switch-badge--risk')).toBe(true);
    expect(badge2!.hidden).toBe(false);
    expect(badge2!.textContent).toBe('危·致死');
    expect(badge2!.classList.contains('nc-switch-badge--lethal')).toBe(true);

    // Neutral calm forecast (badgeLabel: null) hides badge pill while STILL exposing tooltip on button title & aria-label
    const calmForecast: UnitSwitchForecastView = {
      matchup: 'neutral',
      counteredByEnemyElement: null,
      countersEnemyElement: null,
      estimatedIncomingDamage: 12,
      estimatedNetDamage: 12,
      highRisk: false,
      lethalRisk: false,
      isForcedSwitch: false,
      badgeLabel: null,
      badgeTone: null,
      tooltip: '切入「苔蚀兽」：五行持平 · 换入耗1回合，预计承伤 12',
    };
    hud.update(
      {
        ...tonesVm,
        party: [
          tonesVm.party[0]!,
          { ...tonesVm.party[1]!, switchForecast: calmForecast },
          tonesVm.party[2]!,
        ],
      },
      { isPreview: false },
    );
    expect(badge1!.hidden).toBe(true);
    expect(badge1!.textContent).toBe('');
    expect(slots[1]!.title).toContain(calmForecast.tooltip);
    expect(slots[1]!.getAttribute('aria-label')).toContain(calmForecast.tooltip);

    // Transition to explore (switchForecast: undefined) & fainted & empty slot -> all badges hidden cleanly
    const exploreVm: UiViewModel = {
      ...battleVm,
      phase: 'explore',
      battle: null,
      party: [
        { ...battleVm.party[0]!, switchForecast: undefined },
        { ...battleVm.party[1]!, hp: 0, switchForecast: lethalForecast }, // fainted must hide even if synthetic forecast present
      ],
    };
    hud.update(exploreVm, { isPreview: false });
    expect(badge0!.hidden).toBe(true);
    expect(badge1!.hidden).toBe(true);
    expect(badge2!.hidden).toBe(true);
    expect(slots[2]!.title).toBe('');

    hud.destroy();
    const leaked = dom.createdCanvases.filter((c) => c.width > 0 || c.height > 0);
    expect(leaked).toHaveLength(0);
  });

  it('CSS stylesheet defines >=12px colorblind-safe .nc-switch-badge modifiers with valid --nc-* tokens and touched files pass originality scan', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    expect(css).toMatch(/\.nc-switch-badge\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/);
    expect(css).toMatch(/\.nc-switch-badge--advantage\s*\{/);
    expect(css).toMatch(/\.nc-switch-badge--disadvantage\s*\{[^}]*border-style:\s*dashed/);
    expect(css).toMatch(/\.nc-switch-badge--risk\s*\{[^}]*border-style:\s*dotted/);
    expect(css).toMatch(/\.nc-switch-badge--lethal\s*\{/);

    const touchedFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
      'src/scenes/sceneHelpers.ts',
    ];
    for (const rel of touchedFiles) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `${rel} must contain zero forbidden originality terms`).toBeNull();
    }
  });

  // ===========================================================================
  // RedTeam Review Regression Tests (Findings #1-#4)
  // ===========================================================================

  it('RedTeam #1: targetRow === "back" snipes (enc_f1_stele_eave echo_bell) respect backPreviewTarget, SPD order (+ seal slow), and never double-scale WuXing', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;
    // Mirror enc_f1_stele_eave: front seal_stele (earth, buffing 0 dmg) + back echo_eave (metal, echo_bell back-row snipe)
    const steleFoe: CreatureInstance = {
      ...templateFoe,
      uid: 'foe_stele',
      speciesId: 'seal_stele',
      element: 'earth',
      clan: 'seal',
      row: 'front',
      hp: 60,
      maxHp: 60,
      spd: 8,
      statuses: [],
    };
    const eaveFoe: CreatureInstance = {
      ...templateFoe,
      uid: 'foe_eave_back',
      speciesId: 'echo_eave',
      element: 'metal',
      clan: 'echo',
      row: 'back',
      hp: 45,
      maxHp: 45,
      spd: 12,
      statuses: [],
    };
    const backSnipeIntents: readonly EnemyIntent[] = [
      {
        actorUid: 'foe_stele',
        skillId: 'seal_bulwark',
        targetSide: 'enemy',
        targetRow: 'front',
        estimatedDamage: 0,
      },
      {
        actorUid: 'foe_eave_back',
        skillId: 'echo_bell', // rowTarget: 'back', metal, computed by sim against slot 2 corrode_moss (wood)!
        targetSide: 'player',
        targetRow: 'back',
        estimatedDamage: 12,
      },
    ];

    // Case A: Player active SPD === enemy SPD (12 === 12) -> player wins speed tie, switches BEFORE echo_bell!
    // Slot 2 moves to front, active moves to back -> echo_bell hits active in back (0 direct dmg to bench),
    // R13 P1-2A parity: echo_bell (echoRatioBp: 4000) stores same-turn pending_echo = 4 that discharges onto switched-in front at EOT!
    const tieSpeedState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { row: 'front', hp: 78, maxHp: 78, shield: 0, spd: 12, element: 'metal', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, element: 'wood', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [steleFoe, eaveFoe],
      enemyIntents: backSnipeIntents,
    });
    const tieVm = projectRunStateToViewModel(tieSpeedState, { content: CONTENT_PACK });
    // R13 P1-2A real step() parity: 0 direct + 4 EOT echo_discharge from echo_bell hitting outgoing slot 1
    expect(tieVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(4);
    expect(tieVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(4);

    // Case B: Enemy actor is FASTER than active (actor effSpd 14 > active effSpd 12) -> echo_bell fires BEFORE switch!
    // Slot 2 (first living back-row ally === backPreviewTarget) takes exact rawDamage (12), NOT double-scaled (16),
    // plus R13 P1-2A same-turn EOT echo_discharge = round(12 * 4000 / 10000) = 5 -> total 17;
    // Slot 3 (NOT backPreviewTarget) takes 0 direct + 5 EOT echo_discharge once switched to front!
    const fastEnemyState = makeCustomBattleState(tieSpeedState, {
      enemies: [steleFoe, { ...eaveFoe, spd: 14 }],
      enemyIntents: backSnipeIntents,
    });
    const fastVm = projectRunStateToViewModel(fastEnemyState, { content: CONTENT_PACK });
    // R13 P1-2A real step() parity: 12 direct (not double-scaled) + 5 EOT echo_discharge
    expect(fastVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(17);
    expect(fastVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(17);
    // R13 P1-2A real step() parity: 0 direct + 5 EOT echo_discharge onto switched-in front slot 3
    expect(fastVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(5);

    // Case C: Seal slow (4 stacks -> -2 SPD) slows active from 13 to 11 (< enemy 12) -> enemy now acts BEFORE switch!
    const sealedActiveState = makeCustomBattleState(tieSpeedState, {
      partyOverrides: [
        {
          row: 'front',
          hp: 78,
          maxHp: 78,
          shield: 0,
          spd: 13,
          element: 'metal',
          statuses: [{ id: 'seal', stacks: 4, duration: 2 }],
        },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, element: 'wood', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [steleFoe, { ...eaveFoe, spd: 12 }],
      enemyIntents: backSnipeIntents,
    });
    const sealedActiveVm = projectRunStateToViewModel(sealedActiveState, { content: CONTENT_PACK });
    // R13 P1-2A real step() parity: 12 direct + 5 EOT echo_discharge (slot 2), 0 direct + 5 EOT echo_discharge (slot 3)
    expect(sealedActiveVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(17);
    expect(sealedActiveVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(5);

    // Case D: Seal slow (5 stacks -> -3 SPD) slows enemy from 14 to 11 (< active 12) -> player now switches FIRST -> 0 direct + 4 EOT echo!
    const sealedEnemyState = makeCustomBattleState(fastEnemyState, {
      enemies: [
        steleFoe,
        { ...eaveFoe, spd: 14, statuses: [{ id: 'seal', stacks: 5, duration: 2 }] },
      ],
      enemyIntents: backSnipeIntents,
    });
    const sealedEnemyVm = projectRunStateToViewModel(sealedEnemyState, { content: CONTENT_PACK });
    // R13 P1-2A real step() parity: 0 direct + 4 EOT echo_discharge from post-switch echo_bell on outgoing slot 1
    expect(sealedEnemyVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(4);
    expect(sealedEnemyVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(4);
  });

  it('RedTeam #2: unknown/missing Element never triggers undefined === undefined false positive or emits "undefined" in copy', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    const malformedElState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 78, maxHp: 78, charge: 0, element: undefined as unknown as Element },
        { hp: 84, maxHp: 84, element: undefined as unknown as Element },
        { hp: 84, maxHp: 84, element: 'toString' as unknown as Element },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_undef', element: undefined as unknown as Element, hp: 50, maxHp: 50, weakness: 0 },
        { ...templateFoe, uid: 'foe_proto', element: 'void' as unknown as Element, hp: 50, maxHp: 50, weakness: 0 },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_undef',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 10,
        },
      ],
    });

    expect(
      findCounteringLivingEnemyElement(malformedElState.battle, undefined as unknown as Element),
    ).toBeNull();
    expect(
      findCounteringLivingEnemyElement(malformedElState.battle, 'void' as unknown as Element),
    ).toBeNull();
    expect(
      findCounteringLivingEnemyElement(malformedElState.battle, 'toString' as unknown as Element),
    ).toBeNull();

    const vm = projectRunStateToViewModel(malformedElState, { content: CONTENT_PACK });
    for (const benchIdx of [1, 2]) {
      const fc = vm.party[benchIdx]?.switchForecast;
      expect(fc).toBeDefined();
      expect(fc?.matchup).toBe('neutral');
      expect(fc?.counteredByEnemyElement).toBeNull();
      expect(fc?.countersEnemyElement).toBeNull();
      expect(fc?.tooltip).not.toContain('undefined');
      expect(fc?.badgeLabel).toBeNull();
    }

    const hint = resolveExploreOnboardingHint(malformedElState, vm, 0, false, CONTENT_PACK);
    expect(hint?.text).not.toContain('undefined');
    expect(hint?.text).not.toContain('换入承伤较高');
  });

  it('RedTeam #3: pierceShield skills bypass benchShield so lethal switch-ins are never masked and tooltips report true shield absorption', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Case A: Pure shield-piercing skill ember_furnace (earth, pierceShield: true, 30 dmg)
    // vs bench [2] (fire, neutral vs earth) with hp: 25, shield: 40 -> shield absorbs 0 -> netDamage = 30 >= 25 -> 危·致死!
    const pierceLethalState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'earth' },
        { hp: 25, maxHp: 84, shield: 40, element: 'fire' }, // earth vs fire is neutral; shield 40 must NOT block pierce!
        { hp: 40, maxHp: 84, shield: 25, element: 'metal' }, // earth vs metal is neutral
      ],
      enemies: [{ ...templateFoe, uid: 'foe_furnace', element: 'earth', hp: 60, maxHp: 60 }],
      enemyIntents: [
        {
          actorUid: 'foe_furnace',
          skillId: 'ember_furnace', // pierceShield: true
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 30,
        },
      ],
    });
    const pierceLethalVm = projectRunStateToViewModel(pierceLethalState, { content: CONTENT_PACK });
    const fc1 = pierceLethalVm.party[1]?.switchForecast;
    expect(fc1?.estimatedIncomingDamage).toBe(30);
    expect(fc1?.estimatedNetDamage).toBe(30);
    expect(fc1?.lethalRisk).toBe(true);
    expect(fc1?.highRisk).toBe(true);
    expect(fc1?.badgeLabel).toBe('危·致死');
    expect(fc1?.badgeTone).toBe('lethal');
    expect(fc1?.tooltip).toContain('穿盾');
    expect(fc1?.tooltip).not.toContain('护盾抵消 30');
    expect(findForbiddenTerm(fc1!.tooltip)).toBeNull();

    // Case B: Mixed turn — Enemy 1 casts uni_cinder_thrust (fire, pierceShield: true, 14 dmg)
    // + Enemy 2 casts basic_strike (earth, shieldable, 20 dmg)
    // vs bench [3] (fire, hp: 40, shield: 25):
    // shieldAbsorbed = min(20, 25) = 20 (NOT 25!), estimatedNetDamage = 14 + (20 - 20) = 14 (NOT 34 - 25 = 9)!
    const mixedPierceState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, shield: 0, element: 'fire' },
        { hp: 84, maxHp: 84, shield: 0, element: 'fire' },
        { hp: 40, maxHp: 84, shield: 25, element: 'fire' },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_pierce', element: 'fire', hp: 50, maxHp: 50 },
        { ...templateFoe, uid: 'foe_normal', element: 'earth', hp: 50, maxHp: 50 },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_pierce',
          skillId: 'uni_cinder_thrust', // fire, pierceShield: true
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 14,
        },
        {
          actorUid: 'foe_normal',
          skillId: 'basic_strike', // earth, non-piercing
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
      ],
    });
    const mixedVm = projectRunStateToViewModel(mixedPierceState, { content: CONTENT_PACK });
    const fc2 = mixedVm.party[2]?.switchForecast;
    expect(fc2?.estimatedIncomingDamage).toBe(34);
    expect(fc2?.estimatedNetDamage).toBe(14);
    expect(fc2?.lethalRisk).toBe(false);
    expect(fc2?.tooltip).toContain('含穿盾 14');
    expect(fc2?.tooltip).toContain('护盾抵消 20');
    expect(fc2?.tooltip).toContain('净伤 14');
    expect(findForbiddenTerm(fc2!.tooltip)).toBeNull();
  });

  it('RedTeam #4: ignores non-"player" targetSide intents and survives sparse battle.enemies arrays', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;
    const sparseEnemies = [
      undefined as unknown as CreatureInstance,
      { ...templateFoe, uid: 'foe_ok', element: 'earth' as const, hp: 50, maxHp: 50 },
    ];
    const malformedState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { hp: 80, maxHp: 80, element: 'earth' },
        { hp: 80, maxHp: 80, element: 'fire' },
      ],
      enemies: sparseEnemies,
      enemyIntents: [
        {
          actorUid: 'foe_ok',
          skillId: 'basic_strike',
          targetSide: 'self' as unknown as EnemyIntent['targetSide'],
          targetRow: 'front',
          estimatedDamage: 99,
        },
      ],
    });

    expect(() => projectRunStateToViewModel(malformedState, { content: CONTENT_PACK })).not.toThrow();
    const vm = projectRunStateToViewModel(malformedState, { content: CONTENT_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(false);
  });

  // ===========================================================================
  // Round 2 RedTeam Regression Tests (SPD Turn Order, Mixed Pierce Split, Zero-Dmg Copy)
  // ===========================================================================

  it('RedTeam R2 #1a + #3: faster enemy front strike hits slow active before switch (0 dmg to bench) with honest （敌袭落于他位） vs （敌方无直伤） copy', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Slow active seal_stele (SPD 8, hp 80) vs fast enemy seal_script (SPD 19, front strike 22 dmg)
    const fastFrontState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { speciesId: 'seal_stele', element: 'earth', row: 'front', hp: 80, maxHp: 80, shield: 0, spd: 8, statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, element: 'wood', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_fast', speciesId: 'seal_script', element: 'metal', row: 'front', hp: 50, maxHp: 50, spd: 19, statuses: [] },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_fast',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 22,
        },
      ],
    });
    const fastFrontVm = projectRunStateToViewModel(fastFrontState, { content: CONTENT_PACK });

    // Both bench slots take 0 damage because fast enemy strikes activeMember before activeMember's SPD-8 switch slot!
    expect(fastFrontVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(fastFrontVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(0);
    expect(fastFrontVm.party[1]?.switchForecast?.tooltip).toContain('（敌袭落于他位）');
    expect(fastFrontVm.party[1]?.switchForecast?.tooltip).not.toContain('（敌方无直伤）');
    expect(findForbiddenTerm(fastFrontVm.party[1]!.switchForecast!.tooltip)).toBeNull();

    expect(fastFrontVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(fastFrontVm.party[2]?.switchForecast?.tooltip).toContain('（敌袭落于他位）');

    // Contrast: when living enemies have ZERO direct attack intents, tooltip says （敌方无直伤）
    const noAttackState = makeCustomBattleState(fastFrontState, {
      enemies: [
        { ...templateFoe, uid: 'foe_defend', element: 'earth', row: 'front', hp: 50, maxHp: 50, spd: 19, statuses: [] },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_defend',
          skillId: 'seal_bulwark',
          targetSide: 'enemy',
          targetRow: 'front',
          estimatedDamage: 0,
        },
      ],
    });
    const noAttackVm = projectRunStateToViewModel(noAttackState, { content: CONTENT_PACK });
    expect(noAttackVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(noAttackVm.party[1]?.switchForecast?.tooltip).toContain('（敌方无直伤）');
    expect(noAttackVm.party[1]?.switchForecast?.tooltip).not.toContain('（敌袭落于他位）');
  });

  it('RedTeam R2 #1b: faster enemy KOing low-HP active auto-promotes first living bench ally so subsequent faster enemy hits it at front row', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Slow active (SPD 8, hp 15, earth) vs 2 faster enemies:
    // - foe_ko (SPD 19, earth, 20 dmg front) KO's active (15 - 20 <= 0) -> auto-promotes slot 2 (wood) to front!
    // - foe_followup (SPD 15, metal, 18 dmg vs earth active -> round(18 * 13500 / 10000) = 24 vs wood!) hits promoted slot 2!
    // - slot 3 (fire) is NOT first living bench ally -> stays in back row, switch skipped -> takes 0 from both front strikes!
    const midTurnKoState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { row: 'front', hp: 15, maxHp: 80, shield: 0, spd: 8, element: 'earth', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, element: 'wood', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_followup', element: 'metal', row: 'front', hp: 50, maxHp: 50, spd: 15, statuses: [] },
        { ...templateFoe, uid: 'foe_ko', element: 'earth', row: 'back', hp: 50, maxHp: 50, spd: 19, statuses: [] },
      ],
      enemyIntents: [
        // Deliberately placed out of SPD order in enemyIntents to verify SPD-desc sorting!
        {
          actorUid: 'foe_followup',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 18,
        },
        {
          actorUid: 'foe_ko',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
      ],
    });

    const vm = projectRunStateToViewModel(midTurnKoState, { content: CONTENT_PACK });
    // Slot 2 (first living bench ally) is auto-promoted after foe_ko KO's active -> takes 24 from foe_followup!
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(24);
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(24);
    // Slot 3 is NOT auto-promoted and active died before switch slot -> takes 0 from front strikes!
    expect(vm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(0);
    expect(vm.party[2]?.switchForecast?.tooltip).toContain('（敌袭落于他位）');
  });

  it('RedTeam R2 #1c: faster enemy targetRow === "all" AoE hits bench ally at 60% back-row damage (6000 bp) before slow switch', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Metal AoE (20 dmg vs metal active -> front-adjusted vs wood bench = round(20*13500/10000) = 27)
    // Faster enemy (SPD 19 > active SPD 8): bench is still in back row -> round(27 * 6000 / 10000) = 16!
    const fastAoeState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { row: 'front', hp: 80, maxHp: 80, shield: 0, spd: 8, element: 'metal', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 9, element: 'wood', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_aoe', element: 'metal', row: 'front', hp: 60, maxHp: 60, spd: 19, statuses: [] },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_aoe',
          skillId: 'basic_strike',
          targetSide: 'player',
          targetRow: 'all',
          estimatedDamage: 20,
        },
      ],
    });
    const fastAoeVm = projectRunStateToViewModel(fastAoeState, { content: CONTENT_PACK });
    expect(fastAoeVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(16);
    expect(fastAoeVm.party[1]?.switchForecast?.estimatedNetDamage).toBe(16);
    // Fire bench: front-adjusted = round(20 * 7500 / 10000) = 15 -> 60% back-row = round(15 * 6000 / 10000) = 9
    expect(fastAoeVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(9);

    // Slower enemy (SPD 6 <= active SPD 8): player switches first -> bench is in front row -> full 100% (27 & 15)!
    const slowAoeState = makeCustomBattleState(fastAoeState, {
      enemies: [
        { ...templateFoe, uid: 'foe_aoe', element: 'metal', row: 'front', hp: 60, maxHp: 60, spd: 6, statuses: [] },
      ],
      enemyIntents: fastAoeState.battle!.enemyIntents,
    });
    const slowAoeVm = projectRunStateToViewModel(slowAoeState, { content: CONTENT_PACK });
    expect(slowAoeVm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(27);
    expect(slowAoeVm.party[2]?.switchForecast?.estimatedIncomingDamage).toBe(15);
  });

  it('RedTeam R2 #2: power-weighted pierceShield split handles mixed skills (0-stack corrode_gall = 100% piercing; 2-seal seal_cinnabar = proportional piercing + shieldable)', () => {
    const base = walkIntoFirstBattle(16780);
    const templateFoe = base.battle!.enemies[0]!;

    // Case A: corrode_gall (wood, damage 11 pierceShield + detonate corrode 5/stack) with 0 corrode on active
    // -> shieldablePower = 0 -> 100% piercing! Bench (fire, neutral vs wood, hp 18, shield 30) takes 20 net -> 危·致死!
    const gallZeroState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        { row: 'front', hp: 80, maxHp: 80, shield: 0, spd: 16, element: 'wood', statuses: [] },
        { row: 'back', hp: 18, maxHp: 84, shield: 30, spd: 9, element: 'fire', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_gall', element: 'wood', row: 'front', hp: 50, maxHp: 50, spd: 10, statuses: [] },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_gall',
          skillId: 'corrode_gall',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 20,
        },
      ],
    });
    const gallZeroVm = projectRunStateToViewModel(gallZeroState, { content: CONTENT_PACK });
    const gallFc = gallZeroVm.party[1]?.switchForecast;
    expect(gallFc?.estimatedIncomingDamage).toBe(20);
    expect(gallFc?.estimatedNetDamage).toBe(20);
    expect(gallFc?.lethalRisk).toBe(true);
    expect(gallFc?.badgeLabel).toBe('危·致死');
    expect(gallFc?.tooltip).toContain('穿盾直伤无视护盾');

    // Case B: seal_cinnabar (fire, damage 14 pierceShield + detonate seal 13/stack) with 2 seal stacks on active
    // piercingPower = 14, shieldablePower = 2 * 13 = 26, totalPower = 40; adjusted = 40
    // -> piercing = 14, shieldable = 26; bench shield = 20 absorbs 20 -> net = 14 + (26 - 20) = 20!
    const cinnabarState = makeCustomBattleState(base, {
      activeIndex: 0,
      partyOverrides: [
        {
          row: 'front',
          hp: 80,
          maxHp: 80,
          shield: 0,
          spd: 16,
          element: 'fire',
          statuses: [{ id: 'seal', stacks: 2, duration: 2 }],
        },
        { row: 'back', hp: 30, maxHp: 84, shield: 20, spd: 9, element: 'fire', statuses: [] },
        { row: 'back', hp: 84, maxHp: 84, shield: 0, spd: 10, element: 'fire', statuses: [] },
      ],
      enemies: [
        { ...templateFoe, uid: 'foe_cinnabar', element: 'fire', row: 'front', hp: 50, maxHp: 50, spd: 10, statuses: [] },
      ],
      enemyIntents: [
        {
          actorUid: 'foe_cinnabar',
          skillId: 'seal_cinnabar',
          targetSide: 'player',
          targetRow: 'front',
          estimatedDamage: 40,
        },
      ],
    });
    const cinnabarVm = projectRunStateToViewModel(cinnabarState, { content: CONTENT_PACK });
    const cinFc = cinnabarVm.party[1]?.switchForecast;
    expect(cinFc?.estimatedIncomingDamage).toBe(40);
    expect(cinFc?.estimatedNetDamage).toBe(20);
    expect(cinFc?.lethalRisk).toBe(false);
    expect(cinFc?.highRisk).toBe(true);
    expect(cinFc?.tooltip).toContain('含穿盾 14');
    expect(cinFc?.tooltip).toContain('护盾抵消 20');
    expect(cinFc?.tooltip).toContain('净伤 20');
    expect(findForbiddenTerm(cinFc!.tooltip)).toBeNull();
  });
});
