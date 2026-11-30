import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { buildEnemyIntents } from '../src/sim/battle/combat';
import {
  createRun,
  step,
  type CreatureInstance,
  type Direction,
  type RunState,
} from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { CodexEntryView, CodexView, RelicView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Battle Fixture & Parity Helpers
// =============================================================================

const DIRS: ReadonlyArray<{ readonly dir: Direction; readonly dx: number; readonly dy: number }> = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

function startRealBattle(
  seed: number,
  starterParty: readonly { readonly speciesId: string; readonly affixes?: readonly string[] }[],
): RunState {
  let state = createRun(seed, { starterParty, content: CONTENT_PACK, maxFloors: 5 });
  for (let steps = 0; steps < 120 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const visited = new Set<string>([`${playerPos.x},${playerPos.y}`]);
    const queue: Array<{ x: number; y: number; firstDir: Direction | null }> = [
      { x: playerPos.x, y: playerPos.y, firstDir: null },
    ];
    let chosenDir: Direction | null = null;
    while (queue.length > 0 && chosenDir === null) {
      const cur = queue.shift()!;
      for (const d of DIRS) {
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
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle for R15 test fixture');
  }
  return state;
}

function makeRelic(id: string, active = true): RunState['relics'][number] {
  return {
    id,
    active,
    charges: 0,
    maxCharges: null,
    triggeredCount: 0,
  };
}

function makePlayerSkillBattle(
  base: RunState,
  speciesId: string,
  attackerOverride: Partial<CreatureInstance>,
  enemiesOverride: readonly Partial<CreatureInstance>[],
  options?: {
    readonly relics?: RunState['relics'];
    readonly triggeredOnceKeys?: readonly string[];
  },
): RunState {
  const species = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!species) {
    throw new Error(`Unknown species: ${speciesId}`);
  }
  const baseAttacker = base.party.members[0]!;
  const baseEnemy = base.battle!.enemies[0]!;
  const attacker: CreatureInstance = {
    ...baseAttacker,
    speciesId: species.id,
    clan: species.clan,
    element: species.element,
    hp: 120,
    maxHp: 120,
    shield: 0,
    atk: 19,
    def: 12,
    spd: 30, // Act strictly before enemies so attack events are isolated cleanly
    charge: 4,
    maxCharge: 4,
    weakness: 0,
    affixes: [],
    statuses: [],
    skillIds: [...species.skillIds],
    powerScaleBp: 10000,
    ...attackerOverride,
  };
  const enemies: CreatureInstance[] = enemiesOverride.map((ov, idx) => ({
    ...baseEnemy,
    uid: `r15_foe_${idx}`,
    speciesId: idx === 0 ? 'seal_stele' : 'seal_slip',
    clan: 'seal',
    element: 'earth',
    row: idx === 0 ? 'front' : 'back',
    hp: 240,
    maxHp: 240,
    shield: 0,
    atk: 8,
    def: 12,
    spd: 5,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 25,
    affixes: [],
    statuses: [],
    skillIds: ['seal_etch'],
    powerScaleBp: 10000,
    ...ov,
  }));
  return {
    ...base,
    relics: options?.relics ?? [],
    party: {
      ...base.party,
      activeIndex: 0,
      members: [attacker, ...base.party.members.slice(1)],
    },
    battle: {
      ...base.battle!,
      turn: 1,
      enemies,
      pactTargetUid: enemies[0]?.uid ?? null,
      skillCooldowns: {},
      ...(options?.triggeredOnceKeys !== undefined
        ? { triggeredOnceKeys: options.triggeredOnceKeys }
        : { triggeredOnceKeys: undefined }),
    },
  };
}

function makeLiveIntentBattle(
  base: RunState,
  opts: {
    readonly activeIndex: number;
    readonly members: readonly CreatureInstance[];
    readonly enemies: readonly CreatureInstance[];
    readonly relics?: RunState['relics'];
  },
): RunState {
  const activePlayer = opts.members[opts.activeIndex];
  const livingPartyCount = opts.members.filter((m) => m.hp > 0).length;
  const enemyIntents = buildEnemyIntents(
    opts.enemies,
    activePlayer,
    1,
    CONTENT_PACK,
    {},
    livingPartyCount,
    opts.members,
  );
  return {
    ...base,
    relics: opts.relics ?? [],
    party: {
      ...base.party,
      activeIndex: opts.activeIndex,
      members: opts.members,
    },
    battle: {
      ...base.battle!,
      turn: 1,
      enemies: opts.enemies,
      enemyIntents,
      skillCooldowns: {},
      pactTargetUid: opts.enemies.find((e) => e.hp > 0)?.uid ?? null,
    },
  };
}

function parseSinglePreviewDamage(effectSummary: string): number {
  const match = /^约 (\d+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected single-target damage summary, got: "${effectSummary}"`);
  }
  return Number.parseInt(match[1]!, 10);
}

function parseAoePreviewDamages(effectSummary: string): readonly number[] {
  const match = /^约 ([\d+]+) 伤/.exec(effectSummary);
  if (!match) {
    throw new Error(`Expected AoE damage summary, got: "${effectSummary}"`);
  }
  return match[1]!.split('+').map((part) => Number.parseInt(part, 10));
}

function sumPlayerDirectAndPassiveDamageByTarget(
  nextState: RunState,
  actorUid: string,
  targetUid: string,
): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      ev.actorUid === actorUid &&
      ev.targetUid === targetUid &&
      ev.skillId !== 'echo_discharge'
    ) {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

function sumAppliedStatusStacks(
  nextState: RunState,
  targetUid: string,
  statusId: string,
): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (statusId === 'weakness') {
      if (ev.type === 'weakness_applied' && ev.targetUid === targetUid) {
        total += ev.stacks;
      }
    } else if (
      ev.type === 'status_applied' &&
      ev.targetUid === targetUid &&
      ev.statusId === statusId
    ) {
      total += ev.stacks;
    }
  }
  return total;
}

// =============================================================================
// Instrumented Headless DOM Harness for Codex & HUD Perf Audits
// =============================================================================

interface DomCounters {
  rectCalls: number;
  relicChildrenReads: number;
  relicAriaExpandedWrites: number;
  relicSelectedToggles: number;
}

class FakeNode {
  protected readonly _children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public get children(): FakeElement[] {
    return this._children;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this._children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    child.isConnected = true;
    this._children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this._children.indexOf(child);
    if (idx >= 0) {
      this._children.splice(idx, 1);
      child.parentNode = null;
      child.isConnected = false;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this._children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this._children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
    this.isConnected = false;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public value = '';
  public placeholder = '';
  public title = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  public rectOverride: { left: number; top: number; width: number; height: number } | null = null;

  private _className = '';
  private _textContent = '';
  private readonly counters: DomCounters;
  private readonly onFocusCb: (el: FakeElement) => void;

  public constructor(tag: string, counters: DomCounters, onFocusCb: (el: FakeElement) => void) {
    super();
    this.tagName = tag.toUpperCase();
    this.counters = counters;
    this.onFocusCb = onFocusCb;
  }

  public override get children(): FakeElement[] {
    if (this._className.includes('nc-relic-list')) {
      this.counters.relicChildrenReads += 1;
    }
    return this._children;
  }

  public get className(): string {
    return this._className;
  }

  public set className(val: string) {
    this._className = val;
  }

  public get textContent(): string {
    if (this._children.length === 0) return this._textContent;
    return this._textContent + this._children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this._children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this._children.length = 0;
  }

  public readonly classList = {
    add: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, true);
      }
    },
    remove: (...tokens: string[]) => {
      for (const t of tokens) {
        if (t) this.classList.toggle(t, false);
      }
    },
    toggle: (token: string, force?: boolean) => {
      if (token === 'nc-relic-slot--selected' && this.dataset.relicId !== undefined) {
        this.counters.relicSelectedToggles += 1;
      }
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this._className = list.join(' ');
      return want;
    },
    contains: (token: string) => this._className.split(/\s+/).filter(Boolean).includes(token),
  };

  public setAttribute(k: string, v: string): void {
    if (k === 'aria-expanded' && this.dataset.relicId !== undefined) {
      this.counters.relicAriaExpandedWrites += 1;
    }
    this.attrs.set(k, v);
  }

  public getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  public removeAttribute(k: string): void {
    this.attrs.delete(k);
  }

  public addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }

  public removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }

  public dispatch(type: string, eventObj: Record<string, unknown> = {}): void {
    const evt = {
      target: this,
      preventDefault: () => {},
      stopPropagation: () => {},
      ...eventObj,
    };
    const set = this.listeners.get(type);
    if (set) {
      for (const fn of [...set]) {
        fn(evt);
      }
    }
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeNode | null = this;
    while (cur instanceof FakeElement) {
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      if (selector === 'button[data-species-id]' && cur.tagName === 'BUTTON' && cur.dataset.speciesId !== undefined) {
        return cur;
      }
      if (selector === 'button[data-filter-kind]' && cur.tagName === 'BUTTON' && cur.dataset.filterKind !== undefined) {
        return cur;
      }
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelector(selector: string): FakeElement | null {
    for (const c of this._children) {
      if (c.matchesSimple(selector)) return c;
      const nested = c.querySelector(selector);
      if (nested) return nested;
    }
    return null;
  }

  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (node: FakeElement): void => {
      for (const c of node._children) {
        if (c.matchesSimple(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  private matchesSimple(selector: string): boolean {
    if (selector.startsWith('.')) {
      return this.classList.contains(selector.slice(1));
    }
    if (selector === 'button[data-species-id]') {
      return this.tagName === 'BUTTON' && this.dataset.speciesId !== undefined;
    }
    if (selector === 'button[data-relic-id]') {
      return this.tagName === 'BUTTON' && this.dataset.relicId !== undefined;
    }
    if (selector === 'button[data-filter-kind]') {
      return this.tagName === 'BUTTON' && this.dataset.filterKind !== undefined;
    }
    return false;
  }

  public focus(): void {
    this.onFocusCb(this);
  }

  public blur(): void {}
  public select(): void {}
  public scrollIntoView(): void {}

  public getBoundingClientRect(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    if (this.dataset.speciesId !== undefined) {
      this.counters.rectCalls += 1;
    }
    const r = this.rectOverride ?? { left: 0, top: 0, width: 0, height: 0 };
    return {
      left: r.left,
      top: r.top,
      right: r.left + r.width,
      bottom: r.top + r.height,
      width: r.width,
      height: r.height,
    };
  }

  public getContext(): unknown {
    return {
      save() {},
      restore() {},
      beginPath() {},
      closePath() {},
      moveTo() {},
      lineTo() {},
      arc() {},
      ellipse() {},
      rect() {},
      roundRect() {},
      quadraticCurveTo() {},
      bezierCurveTo() {},
      fill() {},
      stroke() {},
      clearRect() {},
      fillRect() {},
      strokeRect() {},
      fillText() {},
      strokeText() {},
      measureText: () => ({ width: 8 }),
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      clip() {},
      createLinearGradient: () => ({ addColorStop() {} }),
      createRadialGradient: () => ({ addColorStop() {} }),
      globalAlpha: 1,
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      font: '',
      textAlign: 'left',
      textBaseline: 'alphabetic',
      shadowColor: '',
      shadowBlur: 0,
    };
  }
}

interface FakeDomEnv {
  readonly host: FakeElement;
  readonly counters: DomCounters;
  readonly dispatchWindow: (type: string, evt?: Record<string, unknown>) => void;
  readonly dispatchDocument: (type: string, evt?: Record<string, unknown>) => void;
  readonly restore: () => void;
}

function installFakeDom(): FakeDomEnv {
  const prevDoc = globalThis.document;
  const prevWin = globalThis.window;
  const prevEl = globalThis.Element;
  const prevHtmlEl = globalThis.HTMLElement;
  const prevNode = globalThis.Node;
  const prevBtn = globalThis.HTMLButtonElement;

  const counters: DomCounters = {
    rectCalls: 0,
    relicChildrenReads: 0,
    relicAriaExpandedWrites: 0,
    relicSelectedToggles: 0,
  };

  let activeElement: FakeElement | null = null;
  const setActive = (el: FakeElement): void => {
    activeElement = el;
  };

  const host = new FakeElement('div', counters, setActive);
  const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
  const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();

  const addToMap = (
    map: Map<string, Set<(...args: unknown[]) => void>>,
    type: string,
    fn: (...args: unknown[]) => void,
  ): void => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };

  const fakeDoc = {
    createElement: (tag: string) => new FakeElement(tag, counters, setActive),
    get activeElement() {
      return activeElement;
    },
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => addToMap(docListeners, type, fn),
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => docListeners.get(type)?.delete(fn),
  };

  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (type: string, fn: (...args: unknown[]) => void) => addToMap(winListeners, type, fn),
    removeEventListener: (type: string, fn: (...args: unknown[]) => void) => winListeners.get(type)?.delete(fn),
    matchMedia: () => ({ matches: false }),
    requestAnimationFrame: (cb: () => void) => {
      cb();
      return 1;
    },
    cancelAnimationFrame: () => {},
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).Element = FakeElement;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).Node = FakeNode;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeElement;

  const dispatchFromMap = (
    map: Map<string, Set<(...args: unknown[]) => void>>,
    type: string,
    evtObj: Record<string, unknown> = {},
  ): void => {
    const evt = {
      target: host,
      preventDefault: () => {},
      stopPropagation: () => {},
      ...evtObj,
    };
    const set = map.get(type);
    if (set) {
      for (const fn of [...set]) {
        fn(evt);
      }
    }
  };

  return {
    host,
    counters,
    dispatchWindow: (type, evt) => dispatchFromMap(winListeners, type, evt),
    dispatchDocument: (type, evt) => dispatchFromMap(docListeners, type, evt),
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).Element = prevEl;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtmlEl;
      (globalThis as Record<string, unknown>).Node = prevNode;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevBtn;
    },
  };
}

let activeDom: FakeDomEnv | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// R15 #2 [P1]: computeSkillImpactPreview on_break passive parity with step()
// =============================================================================

describe('R15 #2 [P1]: computeSkillImpactPreview executes all 4 on_break passives with exact step() parity', () => {
  const baseBattle = startRealBattle(20261130, [
    { speciesId: 'ember_locust' },
    { speciesId: 'corrode_thorn' },
    { speciesId: 'echo_knell' },
  ]);

  it('ember_locust (ember_split_root & ember_bough + uni_root_crack) matches step() under relic_obsidian_jade + relic_kiln_hammer + affix_jagged_fang', () => {
    const relics = [makeRelic('relic_obsidian_jade'), makeRelic('relic_kiln_hammer')];

    // 1. ember_split_root: hp_pct recoil -> strip_shield(22) breaks 20 shield -> uni_root_crack fires
    //    (10 wood dmg + 2+1 vulnerable via affix_jagged_fang) -> damage(14) + detonate ember(2*8) see +3 vulnerable -> +2 vulnerable (total 5) + 12 shield
    const splitState = makePlayerSkillBattle(
      baseBattle,
      'ember_locust',
      {
        hp: 100,
        maxHp: 100,
        atk: 20,
        affixes: ['affix_jagged_fang'],
        statuses: [{ id: 'ember', stacks: 2, duration: 3 }],
      },
      [{ element: 'earth', def: 14, hp: 300, maxHp: 300, shield: 20 }],
      { relics },
    );
    const splitVm = projectRunStateToViewModel(splitState, { content: CONTENT_PACK });
    const splitSlot = splitVm.battle!.activeSkills!.find((s) => s.id === 'ember_split_root')!;
    const splitPreview = splitSlot.impactPreview!;
    const splitNext = step(splitState, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    const splitActualDmg = sumPlayerDirectAndPassiveDamageByTarget(
      splitNext,
      splitState.party.members[0]!.uid,
      splitState.battle!.enemies[0]!.uid,
    );
    const splitActualVuln = sumAppliedStatusStacks(
      splitNext,
      splitState.battle!.enemies[0]!.uid,
      'vulnerable',
    );
    expect(parseSinglePreviewDamage(splitPreview.effectSummary)).toBe(splitActualDmg);
    expect(splitPreview.effectSummary).toContain('破盾 20→0');
    expect(splitPreview.effectSummary).toContain('护盾 +12');
    expect(splitPreview.effectSummary).toContain(`+${splitActualVuln} 易伤`);
    expect(splitActualVuln).toBe(5);

    // 2A. ember_bough breaking shield via strip_shield(14) before 2-hit damage
    const boughStripState = makePlayerSkillBattle(
      baseBattle,
      'ember_locust',
      {
        hp: 80,
        maxHp: 100,
        atk: 20,
        affixes: ['affix_jagged_fang'],
      },
      [{ element: 'earth', def: 14, hp: 300, maxHp: 300, shield: 12 }],
      { relics },
    );
    const boughStripPreview = projectRunStateToViewModel(boughStripState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'ember_bough')!.impactPreview!;
    const boughStripNext = step(boughStripState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const boughStripActualDmg = sumPlayerDirectAndPassiveDamageByTarget(
      boughStripNext,
      boughStripState.party.members[0]!.uid,
      boughStripState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(boughStripPreview.effectSummary)).toBe(boughStripActualDmg);
    expect(boughStripPreview.effectSummary).toContain('破盾 12→0');
    expect(boughStripPreview.effectSummary).toContain('+5 易伤');

    // 2B. ember_bough breaking shield mid-multihit (strip_shield(14) leaves 6 shield -> hit 1 breaks -> uni_root_crack boosts hit 2!)
    const boughMidHitState = makePlayerSkillBattle(
      baseBattle,
      'ember_locust',
      {
        hp: 80,
        maxHp: 100,
        atk: 20,
        affixes: ['affix_jagged_fang'],
      },
      [{ element: 'earth', def: 14, hp: 300, maxHp: 300, shield: 20 }],
      { relics },
    );
    const boughMidPreview = projectRunStateToViewModel(boughMidHitState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'ember_bough')!.impactPreview!;
    const boughMidNext = step(boughMidHitState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const boughMidActualDmg = sumPlayerDirectAndPassiveDamageByTarget(
      boughMidNext,
      boughMidHitState.party.members[0]!.uid,
      boughMidHitState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(boughMidPreview.effectSummary)).toBe(boughMidActualDmg);
    expect(boughMidPreview.effectSummary).toContain('破盾 20→0');
    expect(boughMidPreview.effectSummary).toContain('+5 易伤');
  });

  it('corrode_thorn (corrode_briar + uni_root_crack) matches step() on strip break, mid-multihit break, and unshielded control', () => {
    // Strip break: shield 10 <= strip_shield(12)
    const stripState = makePlayerSkillBattle(
      baseBattle,
      'corrode_thorn',
      { atk: 18 },
      [{ element: 'earth', def: 13, hp: 240, maxHp: 240, shield: 10 }],
    );
    const stripPreview = projectRunStateToViewModel(stripState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'corrode_briar')!.impactPreview!;
    const stripNext = step(stripState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const stripActual = sumPlayerDirectAndPassiveDamageByTarget(
      stripNext,
      stripState.party.members[0]!.uid,
      stripState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(stripPreview.effectSummary)).toBe(stripActual);
    expect(stripPreview.effectSummary).toContain('+2 易伤');
    expect(stripPreview.effectSummary).toContain('+2 蚀');

    // Mid-multihit break: shield 15 -> strip 12 leaves 3 -> hit 1 breaks -> hit 2 sees +2 vulnerable
    const midState = makePlayerSkillBattle(
      baseBattle,
      'corrode_thorn',
      { atk: 18 },
      [{ element: 'earth', def: 13, hp: 240, maxHp: 240, shield: 15 }],
    );
    const midPreview = projectRunStateToViewModel(midState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'corrode_briar')!.impactPreview!;
    const midNext = step(midState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const midActual = sumPlayerDirectAndPassiveDamageByTarget(
      midNext,
      midState.party.members[0]!.uid,
      midState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(midPreview.effectSummary)).toBe(midActual);
    expect(midPreview.effectSummary).toContain('+2 易伤');

    // Unshielded control: uni_root_crack must NOT trigger
    const noShieldState = makePlayerSkillBattle(
      baseBattle,
      'corrode_thorn',
      { atk: 18 },
      [{ element: 'earth', def: 13, hp: 240, maxHp: 240, shield: 0 }],
    );
    const noShieldPreview = projectRunStateToViewModel(noShieldState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'corrode_briar')!.impactPreview!;
    const noShieldNext = step(noShieldState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const noShieldActual = sumPlayerDirectAndPassiveDamageByTarget(
      noShieldNext,
      noShieldState.party.members[0]!.uid,
      noShieldState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(noShieldPreview.effectSummary)).toBe(noShieldActual);
    expect(noShieldPreview.effectSummary).not.toContain('易伤');
  });

  it('echo_knell (echo_clapper + echo_knell_ring) matches step() including enemy_all AoE echo and cascade break', () => {
    // 1-enemy break: echo_knell_ring deals 8 metal damage + 1 echo before echo_clapper's 2x6 metal hits + 1 echo
    const singleState = makePlayerSkillBattle(
      baseBattle,
      'echo_knell',
      { atk: 19 },
      [{ element: 'wood', def: 12, hp: 240, maxHp: 240, shield: 12 }],
    );
    const singlePreview = projectRunStateToViewModel(singleState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'echo_clapper')!.impactPreview!;
    const singleNext = step(singleState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const singleActual = sumPlayerDirectAndPassiveDamageByTarget(
      singleNext,
      singleState.party.members[0]!.uid,
      singleState.battle!.enemies[0]!.uid,
    );
    const singleEchoApplied = sumAppliedStatusStacks(
      singleNext,
      singleState.battle!.enemies[0]!.uid,
      'echo',
    );
    expect(parseSinglePreviewDamage(singlePreview.effectSummary)).toBe(singleActual);
    expect(singleEchoApplied).toBe(2);
    expect(singlePreview.effectSummary).toContain('+2 鸣');

    // 2-enemy break with explicit [Tab] target on back enemy (shield 10) while front enemy alive:
    // echo_clapper deals 60% back-row damage, while echo_knell_ring (enemy_all) deals 85% back-row damage!
    const backTargetState = makePlayerSkillBattle(
      baseBattle,
      'echo_knell',
      { atk: 19 },
      [
        { uid: 'knell_front', row: 'front', element: 'earth', def: 14, hp: 240, maxHp: 240, shield: 0 },
        { uid: 'knell_back', row: 'back', element: 'earth', def: 12, hp: 240, maxHp: 240, shield: 10 },
      ],
    );
    const backPreview = projectRunStateToViewModel(backTargetState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    })
      .battle!.activeSkills!.find((s) => s.id === 'echo_clapper')!.impactPreview!;
    const backNext = step(
      backTargetState,
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      CONTENT_PACK,
    );
    const backActual = sumPlayerDirectAndPassiveDamageByTarget(
      backNext,
      backTargetState.party.members[0]!.uid,
      'knell_back',
    );
    expect(parseSinglePreviewDamage(backPreview.effectSummary)).toBe(backActual);
    expect(backPreview.effectSummary).toContain('+2 鸣');

    // 2-enemy cascade: front shield 10 breaks -> echo_knell_ring depth-1 breaks back shield 5 -> depth-2 echo_knell_ring hits front again!
    const cascadeState = makePlayerSkillBattle(
      baseBattle,
      'echo_knell',
      { atk: 19 },
      [
        { uid: 'cas_front', row: 'front', element: 'earth', def: 12, hp: 260, maxHp: 260, shield: 10 },
        { uid: 'cas_back', row: 'back', element: 'earth', def: 12, hp: 260, maxHp: 260, shield: 5 },
      ],
    );
    const cascadePreview = projectRunStateToViewModel(cascadeState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'echo_clapper')!.impactPreview!;
    const cascadeNext = step(cascadeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const cascadeFrontActual = sumPlayerDirectAndPassiveDamageByTarget(
      cascadeNext,
      cascadeState.party.members[0]!.uid,
      'cas_front',
    );
    expect(parseSinglePreviewDamage(cascadePreview.effectSummary)).toBe(cascadeFrontActual);
    expect(cascadePreview.effectSummary).toContain('+3 鸣');
  });

  it('corrode_rust (corrode_rend + uni_iron_break) matches step() with relic_moss_tassel + affix_pale_mist weakness bonus', () => {
    const rustState = makePlayerSkillBattle(
      baseBattle,
      'corrode_rust',
      {
        atk: 19,
        affixes: ['affix_pale_mist'],
      },
      [{ element: 'wood', def: 12, hp: 240, maxHp: 240, shield: 10, weakness: 0 }],
      { relics: [makeRelic('relic_moss_tassel')] },
    );
    const rustPreview = projectRunStateToViewModel(rustState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'corrode_rend')!.impactPreview!;
    const rustNext = step(rustState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const rustActualDmg = sumPlayerDirectAndPassiveDamageByTarget(
      rustNext,
      rustState.party.members[0]!.uid,
      rustState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(rustPreview.effectSummary)).toBe(rustActualDmg);
    expect(rustPreview.effectSummary).toContain('+5 虚弱');
    expect(rustPreview.effectSummary).toContain('+1 蚀');
    expect(rustNext.battle!.enemies[0]!.weakness).toBe(5);
  });

  it('seal_brand (seal_sear + uni_iron_break) and seal_inscribe (seal_engrave + seal_shatter_mark) match step() accurately', () => {
    // seal_brand AoE seal_sear breaking 2 shields -> +2 weakness per target (never double-counted to +4!) + 1 seal
    const brandState = makePlayerSkillBattle(
      baseBattle,
      'seal_brand',
      { atk: 19 },
      [
        { uid: 'brand_front', row: 'front', element: 'metal', def: 12, hp: 240, maxHp: 240, shield: 10 },
        { uid: 'brand_back', row: 'back', element: 'earth', def: 12, hp: 240, maxHp: 240, shield: 10 },
      ],
    );
    const brandPreview = projectRunStateToViewModel(brandState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'seal_sear')!.impactPreview!;
    const brandNext = step(brandState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const brandFrontDmg = sumPlayerDirectAndPassiveDamageByTarget(
      brandNext,
      brandState.party.members[0]!.uid,
      'brand_front',
    );
    const brandBackDmg = sumPlayerDirectAndPassiveDamageByTarget(
      brandNext,
      brandState.party.members[0]!.uid,
      'brand_back',
    );
    expect(parseAoePreviewDamages(brandPreview.effectSummary)).toEqual([brandFrontDmg, brandBackDmg]);
    expect(brandPreview.effectSummary).toContain('+2 虚弱');
    expect(brandPreview.effectSummary).not.toContain('+4 虚弱');
    expect(brandPreview.effectSummary).toContain('+1 印');
    expect(brandNext.battle!.enemies[0]!.weakness).toBe(2);
    expect(brandNext.battle!.enemies[1]!.weakness).toBe(2);

    // seal_inscribe (seal_engrave + seal_shatter_mark): derive expected shield/seal/charge_lock dynamically from CONTENT_PACK
    const engraveEffects = CONTENT_PACK.skills.find((s) => s.id === 'seal_engrave')?.effects ?? [];
    const shatterMarkEffects = CONTENT_PACK.skills.find((s) => s.id === 'seal_shatter_mark')?.effects ?? [];
    const expectedShatterShield = shatterMarkEffects.reduce(
      (sum, eff) => (eff.kind === 'shield' ? sum + eff.power : sum),
      0,
    );
    const expectedShatterChargeLock = shatterMarkEffects.reduce(
      (sum, eff) => (eff.kind === 'apply_status' && eff.statusId === 'charge_lock' ? sum + eff.stacks : sum),
      0,
    );
    const expectedTotalSeal = [...engraveEffects, ...shatterMarkEffects].reduce(
      (sum, eff) => (eff.kind === 'apply_status' && eff.statusId === 'seal' ? sum + eff.stacks : sum),
      0,
    );
    const expectedCalm = engraveEffects.reduce(
      (sum, eff) => (eff.kind === 'calm_hostility' ? sum + Math.abs(eff.delta) : sum),
      0,
    );
    expect(expectedShatterShield).toBeGreaterThan(0);
    expect(expectedShatterChargeLock).toBeGreaterThan(0);

    const inscribeState = makePlayerSkillBattle(
      baseBattle,
      'seal_inscribe',
      { atk: 19, shield: 0 },
      [{ element: 'earth', def: 12, hp: 240, maxHp: 240, shield: 10, skillIds: ['uni_moss_dew'] }],
    );
    const inscribePreview = projectRunStateToViewModel(inscribeState, { content: CONTENT_PACK })
      .battle!.activeSkills!.find((s) => s.id === 'seal_engrave')!.impactPreview!;
    const inscribeNext = step(inscribeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const inscribeDmg = sumPlayerDirectAndPassiveDamageByTarget(
      inscribeNext,
      inscribeState.party.members[0]!.uid,
      inscribeState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(inscribePreview.effectSummary)).toBe(inscribeDmg);
    expect(inscribePreview.effectSummary).toContain(`护盾 +${expectedShatterShield}`);
    expect(inscribePreview.effectSummary).toContain(`敌意 -${expectedCalm}`);
    expect(inscribeNext.party.members[0]!.shield).toBe(expectedShatterShield);
    expect(sumAppliedStatusStacks(inscribeNext, inscribeState.battle!.enemies[0]!.uid, 'seal')).toBe(
      expectedTotalSeal,
    );
    expect(
      sumAppliedStatusStacks(inscribeNext, inscribeState.battle!.enemies[0]!.uid, 'charge_lock'),
    ).toBe(expectedShatterChargeLock);
  });
});

// =============================================================================
// R15 #3 UI Side [P1]: estimateEnemyStructuredDamageView enemy hp_pct self-cost
// =============================================================================

describe('R15 #3 UI side [P1]: switch forecast accounts for enemy hp_pct self-recoil before Ember missing-HP scaling', () => {
  const baseBattle = startRealBattle(20261131, [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
  ]);

  function verifyEnemyHpPctSwitchLethality(opts: {
    readonly label: string;
    readonly enemySpeciesId: 'ember_candle' | 'ember_kiln' | 'ember_phosphor';
    readonly enemyElement: 'fire' | 'earth' | 'water';
    readonly enemySkillId: 'ember_sear' | 'ember_furnace' | 'ember_chill';
    readonly enemyHp: number;
    readonly enemyMaxHp: number;
    readonly enemyAtk: number;
    readonly enemyStatuses?: CreatureInstance['statuses'];
    readonly activeElement: 'metal' | 'wood' | 'water' | 'fire' | 'earth';
    readonly activeDef: number;
    readonly benchElement: 'metal' | 'wood' | 'water' | 'fire' | 'earth';
    readonly benchShield?: number;
  }): void {
    const foeTemplate = baseBattle.battle!.enemies[0]!;
    const baseActive: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'ally_active',
      element: opts.activeElement,
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: opts.activeDef,
      spd: 22, // Switch happens BEFORE enemy acts so bench unit takes the hit!
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const probeBench: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'ally_bench',
      element: opts.benchElement,
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: opts.benchShield ?? 0,
      def: 10,
      spd: 12,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const enemy: CreatureInstance = {
      ...foeTemplate,
      uid: `foe_${opts.enemySpeciesId}`,
      speciesId: opts.enemySpeciesId,
      clan: 'ember',
      element: opts.enemyElement,
      row: 'front',
      hp: opts.enemyHp,
      maxHp: opts.enemyMaxHp,
      shield: 0,
      atk: opts.enemyAtk,
      def: 10,
      spd: 10, // Slower than active -> hits newly switched-in bench unit
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: [opts.enemySkillId],
      statuses: opts.enemyStatuses ?? [],
      powerScaleBp: 10000,
    };

    // 0. Measure exact post-recoil intent damage vs baseActive via live step() (mirroring post-R15
    //    Sim buildEnemyIntents without double-deducting hp_pct after Sim merges!).
    const activeClone: CreatureInstance = {
      ...baseActive,
      uid: 'ally_active_clone',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
    };
    const activeProbeState = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [baseActive, activeClone],
      enemies: [enemy],
    });
    const afterActiveProbe = step(
      activeProbeState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const activeIntentDamage = activeClone.hp - afterActiveProbe.party.members[1]!.hp;
    expect(activeIntentDamage, `${opts.label}: live active intent damage > 0`).toBeGreaterThan(0);

    const buildSyncedBattle = (benchUnit: CreatureInstance): RunState => {
      const state = makeLiveIntentBattle(baseBattle, {
        activeIndex: 0,
        members: [baseActive, benchUnit],
        enemies: [enemy],
      });
      return {
        ...state,
        battle: {
          ...state.battle!,
          enemyIntents: state.battle!.enemyIntents.map((intent) =>
            intent.actorUid === enemy.uid
              ? { ...intent, estimatedDamage: activeIntentDamage }
              : intent,
          ),
        },
      };
    };

    // 1. Measure exact live damage from step(switch_active) with high-HP bench probe
    const probeState = buildSyncedBattle(probeBench);
    const afterProbe = step(probeState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const probeBenchAfter = afterProbe.party.members[1]!;
    const actualNetHpLoss = probeBench.hp - probeBenchAfter.hp;
    const actualShieldBlocked = probeBench.shield - probeBenchAfter.shield;
    const actualTotalDamage = actualNetHpLoss + actualShieldBlocked;
    expect(actualNetHpLoss, `${opts.label}: expected live HP loss > 0`).toBeGreaterThan(0);

    // 2. Set bench HP to EXACT lethal threshold (= actualNetHpLoss) and verify forecast matches step() KO!
    const lethalBench: CreatureInstance = {
      ...probeBench,
      hp: actualNetHpLoss,
    };
    const lethalState = buildSyncedBattle(lethalBench);
    const vm = projectRunStateToViewModel(lethalState, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast, `${opts.label}: switchForecast must exist`).toBeDefined();
    expect(forecast!.estimatedIncomingDamage, `${opts.label}: estimatedIncomingDamage parity`).toBe(actualTotalDamage);
    expect(forecast!.estimatedNetDamage, `${opts.label}: estimatedNetDamage parity`).toBe(actualNetHpLoss);
    expect(forecast!.lethalRisk, `${opts.label}: lethalRisk must be true at exact KO HP`).toBe(true);

    // Confirm step() really KOs the bench unit at this HP!
    const afterLethal = step(lethalState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterLethal.party.members[1]!.hp, `${opts.label}: live step() KOs bench unit`).toBe(0);
  }

  it('ember_candle (ember_sear, 10% hp_pct) reports exact incoming damage and lethalRisk: true', () => {
    verifyEnemyHpPctSwitchLethality({
      label: 'ember_candle/ember_sear',
      enemySpeciesId: 'ember_candle',
      enemyElement: 'fire',
      enemySkillId: 'ember_sear',
      enemyHp: 84,
      enemyMaxHp: 84,
      enemyAtk: 24,
      activeElement: 'water',
      activeDef: 18,
      benchElement: 'metal', // Fire counters Metal 1.35x -> amplifies missing-HP delta cleanly
    });
  });

  it('ember_kiln (ember_furnace, 11% hp_pct, pierceShield) reports exact lethalRisk: true even through shield', () => {
    verifyEnemyHpPctSwitchLethality({
      label: 'ember_kiln/ember_furnace',
      enemySpeciesId: 'ember_kiln',
      enemyElement: 'earth',
      enemySkillId: 'ember_furnace',
      enemyHp: 112,
      enemyMaxHp: 112,
      enemyAtk: 26,
      activeElement: 'wood',
      activeDef: 22,
      benchElement: 'water', // Earth counters Water 1.35x
      benchShield: 25, // Pierced completely by ember_furnace!
    });
  });

  it('ember_phosphor (ember_chill, 8% hp_pct, pierce + ember detonate) reports exact lethalRisk: true with 0 and 2 ember stacks', () => {
    verifyEnemyHpPctSwitchLethality({
      label: 'ember_phosphor/ember_chill(0 ember)',
      enemySpeciesId: 'ember_phosphor',
      enemyElement: 'water',
      enemySkillId: 'ember_chill',
      enemyHp: 88,
      enemyMaxHp: 88,
      enemyAtk: 22,
      enemyStatuses: [],
      activeElement: 'earth',
      activeDef: 12,
      benchElement: 'fire', // Water counters Fire 1.35x
      benchShield: 18,
    });

    verifyEnemyHpPctSwitchLethality({
      label: 'ember_phosphor/ember_chill(2 ember)',
      enemySpeciesId: 'ember_phosphor',
      enemyElement: 'water',
      enemySkillId: 'ember_chill',
      enemyHp: 88,
      enemyMaxHp: 88,
      enemyAtk: 22,
      enemyStatuses: [{ id: 'ember', stacks: 2, duration: 3 }],
      activeElement: 'earth',
      activeDef: 12,
      benchElement: 'fire',
      benchShield: 0,
    });
  });
  it('RedTeam R1 #1: pre-R15 pre-recoil hp_pct intent (ember_candle 46) still predicts post-recoil 47 and lethalRisk: true against bench echo_eave (hp 47)', () => {
    const foeTemplate = baseBattle.battle!.enemies[0]!;
    const activeAlly: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'r1_active_eave',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'front',
      hp: 82,
      maxHp: 82,
      shield: 0,
      def: 9,
      spd: 22,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const benchEave: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'r1_bench_eave',
      speciesId: 'echo_eave',
      element: 'metal',
      row: 'back',
      hp: 47,
      maxHp: 82,
      shield: 0,
      def: 9,
      spd: 14,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const candleEnemy: CreatureInstance = {
      ...foeTemplate,
      uid: 'r1_foe_candle',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 84,
      maxHp: 84,
      shield: 0,
      atk: 24,
      def: 9,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: ['ember_sear'],
      statuses: [],
      powerScaleBp: 10000,
    };

    // Simulate pre-R15 save / pre-Sim-merge intent where estimatedDamage is pre-recoil 46
    const preRecoilState = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [activeAlly, benchEave],
      enemies: [candleEnemy],
    });
    const stateWithPreRecoil46: RunState = {
      ...preRecoilState,
      battle: {
        ...preRecoilState.battle!,
        enemyIntents: preRecoilState.battle!.enemyIntents.map((intent) =>
          intent.actorUid === candleEnemy.uid ? { ...intent, estimatedDamage: 46 } : intent,
        ),
      },
    };

    const vm = projectRunStateToViewModel(stateWithPreRecoil46, { content: CONTENT_PACK });
    const forecast = vm.party[1]?.switchForecast;
    expect(forecast).toBeDefined();
    expect(forecast!.estimatedIncomingDamage).toBe(47);
    expect(forecast!.estimatedNetDamage).toBe(47);
    expect(forecast!.lethalRisk).toBe(true);

    // Live step() confirms exact 47 damage KO!
    const afterSwitch = step(
      stateWithPreRecoil46,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitch.party.members[1]!.hp).toBe(0);
  });

  it('RedTeam R1 #2: ember_slag with 6 ember stacks decrements 6->5 (52 detonate / 79 total) and pre-damage self-ember & target-corrode feed subsequent detonate_status', () => {
    const foeTemplate = baseBattle.battle!.enemies[0]!;

    // 2A: ember_slag (hp_pct 10%, damage 14 + detonate self ember consumeAll:false powerPerStack:6) with 6 ember stacks
    const activeAlly: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'r1_slag_active',
      element: 'earth',
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: 12,
      spd: 22,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const benchProbe: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'r1_slag_bench',
      element: 'earth',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 10,
      spd: 12,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const slagEnemy: CreatureInstance = {
      ...foeTemplate,
      uid: 'r1_foe_slag',
      speciesId: 'ember_kiln',
      clan: 'ember',
      element: 'metal',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: ['ember_slag'],
      statuses: [{ id: 'ember', stacks: 6, duration: 3 }],
      powerScaleBp: 10000,
    };

    const probeSlag = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [activeAlly, benchProbe],
      enemies: [slagEnemy],
    });
    const afterSlagProbe = step(probeSlag, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const actualSlagDmg = benchProbe.hp - afterSlagProbe.party.members[1]!.hp;
    expect(actualSlagDmg).toBe(79); // 27 direct (5 ember cap) + 52 detonate (6->5 ember cap) = 79!

    const lethalSlag = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [activeAlly, { ...benchProbe, hp: actualSlagDmg }],
      enemies: [slagEnemy],
    });
    const slagVm = projectRunStateToViewModel(lethalSlag, { content: CONTENT_PACK });
    const slagFc = slagVm.party[1]?.switchForecast;
    expect(slagFc?.estimatedIncomingDamage).toBe(79);
    expect(slagFc?.estimatedNetDamage).toBe(79);
    expect(slagFc?.lethalRisk).toBe(true);

    // 2B: Pre-damage apply_status(self ember +2) + detonate_status(self ember) AND
    //     pre-damage apply_status(target corrode +2) + detonate_status(target corrode)
    const customComboSkillId = 'test_r1_predmg_ember_corrode_detonate';
    const customPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: customComboSkillId,
          name: '赤蚀连爆',
          description: '自叠薪火并挂腐蚀后立刻引爆测试技',
          clan: 'ember' as const,
          element: 'fire' as const,
          trigger: 'active' as const,
          target: 'enemy_active' as const,
          effect: 'damage' as const,
          power: 10,
          cost: { type: 'none' as const, amount: 0 },
          effects: [
            { kind: 'apply_status' as const, statusId: 'ember', stacks: 2, target: 'self' as const },
            { kind: 'apply_status' as const, statusId: 'corrode', stacks: 2, target: 'target' as const },
            {
              kind: 'detonate_status' as const,
              statusId: 'ember',
              from: 'self' as const,
              consumeAll: true,
              powerPerStack: 8,
              bonusEffect: 'damage' as const,
            },
            {
              kind: 'detonate_status' as const,
              statusId: 'corrode',
              from: 'target' as const,
              consumeAll: false,
              powerPerStack: 7,
              bonusEffect: 'damage' as const,
            },
          ],
        },
      ],
    };
    const comboEnemy: CreatureInstance = {
      ...slagEnemy,
      uid: 'r1_foe_combo',
      element: 'fire',
      skillIds: [customComboSkillId],
      statuses: [{ id: 'ember', stacks: 1, duration: 3 }], // +2 pre-damage = 3 ember detonated!
    };
    const comboBench: CreatureInstance = {
      ...benchProbe,
      uid: 'r1_combo_bench',
      statuses: [{ id: 'corrode', stacks: 1, duration: 3 }], // +2 pre-damage = 3 corrode detonated!
    };
    const comboBaseIntents = buildEnemyIntents(
      [comboEnemy],
      activeAlly,
      1,
      customPack,
      {},
      2,
      [activeAlly, comboBench],
    );
    const comboState: RunState = {
      ...probeSlag,
      party: {
        ...probeSlag.party,
        activeIndex: 0,
        members: [activeAlly, comboBench],
      },
      battle: {
        ...probeSlag.battle!,
        enemies: [comboEnemy],
        enemyIntents: comboBaseIntents,
      },
    };
    const afterCombo = step(comboState, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualComboDirectDmg = afterCombo.lastEvents.reduce(
      (sum, ev) =>
        ev.type === 'attack_resolved' &&
        ev.actorUid === comboEnemy.uid &&
        ev.targetUid === comboBench.uid
          ? sum + ev.damage + ev.blockedByShield
          : sum,
      0,
    );
    const actualComboNetLoss = comboBench.hp - afterCombo.party.members[1]!.hp;
    expect(actualComboDirectDmg).toBeGreaterThan(0);

    const comboVm = projectRunStateToViewModel(comboState, { content: customPack });
    const comboFc = comboVm.party[1]?.switchForecast;
    expect(comboFc?.estimatedIncomingDamage).toBe(actualComboNetLoss);
  });

  it('RedTeam R1 #3: recordEnemyPendingEchoForCast uses exact post-recoil simulation on pre-R15 hp_pct + echoRatioBp skills', () => {
    const foeTemplate = baseBattle.battle!.enemies[0]!;
    const customEchoSkillId = 'test_r1_hp_pct_echo';
    const customPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: customEchoSkillId,
          name: '燃血鸣钟',
          description: '燃血并蓄积余响测试技',
          clan: 'ember' as const,
          element: 'fire' as const,
          trigger: 'active' as const,
          target: 'enemy_active' as const,
          effect: 'damage' as const,
          power: 26,
          cost: { type: 'hp_pct' as const, amount: 1000 },
          effects: [{ kind: 'damage' as const, power: 26, echoRatioBp: 5000 }],
        },
      ],
    };
    const activeAlly: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'r1_echo_active',
      element: 'metal',
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: 9,
      spd: 22,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const benchProbe: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'r1_echo_bench',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 9,
      spd: 14,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const echoEnemy: CreatureInstance = {
      ...foeTemplate,
      uid: 'r1_foe_hp_echo',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 84,
      maxHp: 84,
      shield: 0,
      atk: 24,
      def: 9,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: [customEchoSkillId],
      statuses: [],
      powerScaleBp: 10000,
    };

    const echoState: RunState = {
      ...baseBattle,
      relics: [],
      party: {
        ...baseBattle.party,
        activeIndex: 0,
        members: [activeAlly, benchProbe],
      },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        enemies: [echoEnemy],
        // Pre-R15 pre-recoil intent damage = 46 (whereas actual post-recoil direct hit is 47 -> 50% echo = 24, total = 71!)
        enemyIntents: [
          {
            actorUid: echoEnemy.uid,
            skillId: customEchoSkillId,
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 46,
          },
        ],
        skillCooldowns: {},
        pactTargetUid: echoEnemy.uid,
      },
    };

    const afterEcho = step(echoState, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualTotalLoss = benchProbe.hp - afterEcho.party.members[1]!.hp;
    expect(actualTotalLoss).toBe(71); // 47 post-recoil direct + Math.floor((47*5000+5000)/10000)=24 EOT echo!

    const lethalEchoState: RunState = {
      ...echoState,
      party: {
        ...echoState.party,
        members: [activeAlly, { ...benchProbe, hp: actualTotalLoss }],
      },
    };
    const echoVm = projectRunStateToViewModel(lethalEchoState, { content: customPack });
    const echoFc = echoVm.party[1]?.switchForecast;
    expect(echoFc?.estimatedIncomingDamage).toBe(71);
    expect(echoFc?.estimatedNetDamage).toBe(71);
    expect(echoFc?.lethalRisk).toBe(true);
  });

  it('RedTeam R2 #1: detonate_status with bonusEffect="shield" decrements ember/corrode before subsequent damage matching 09f4ea2 combat.ts', () => {
    const foeTemplate = baseBattle.battle!.enemies[0]!;
    const shieldDetSkillId = 'test_r2_shield_detonate_then_damage';
    const customPack = {
      ...CONTENT_PACK,
      skills: [
        ...CONTENT_PACK.skills,
        {
          id: shieldDetSkillId,
          name: '敛薪重击',
          description: '先清薪化盾再直击测试技',
          clan: 'ember' as const,
          element: 'fire' as const,
          trigger: 'active' as const,
          target: 'enemy_active' as const,
          effect: 'damage' as const,
          power: 20,
          cost: { type: 'none' as const, amount: 0 },
          effects: [
            {
              kind: 'detonate_status' as const,
              statusId: 'ember',
              from: 'self' as const,
              consumeAll: true,
              powerPerStack: 5,
              bonusEffect: 'shield' as const,
            },
            {
              kind: 'detonate_status' as const,
              statusId: 'corrode',
              from: 'target' as const,
              consumeAll: true,
              powerPerStack: 5,
              bonusEffect: 'shield' as const,
            },
            { kind: 'damage' as const, power: 24 },
          ],
        },
      ],
    };
    const activeAlly: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'r2_sdet_active',
      element: 'earth',
      row: 'front',
      hp: 150,
      maxHp: 150,
      shield: 0,
      def: 12,
      spd: 22,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    const benchProbe: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'r2_sdet_bench',
      element: 'metal',
      row: 'back',
      hp: 200,
      maxHp: 200,
      shield: 0,
      def: 18,
      spd: 12,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 6, duration: 3 }], // Cleared by shield detonate BEFORE damage(24)!
    };
    const sdetEnemy: CreatureInstance = {
      ...foeTemplate,
      uid: 'r2_foe_sdet',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 20,
      def: 10,
      spd: 10,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      skillIds: [shieldDetSkillId],
      statuses: [{ id: 'ember', stacks: 4, duration: 3 }], // Consumed by shield detonate BEFORE damage(24)!
      powerScaleBp: 10000,
    };
    const intents = buildEnemyIntents(
      [sdetEnemy],
      activeAlly,
      1,
      customPack,
      {},
      2,
      [activeAlly, benchProbe],
    );
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [activeAlly, benchProbe] },
      battle: {
        ...baseBattle.battle!,
        turn: 1,
        enemies: [sdetEnemy],
        enemyIntents: intents,
        skillCooldowns: {},
        pactTargetUid: sdetEnemy.uid,
      },
    };
    const afterSwitch = step(state, { type: 'switch_active', memberIndex: 1 }, customPack);
    const actualLoss = benchProbe.hp - afterSwitch.party.members[1]!.hp;
    const vm = projectRunStateToViewModel(state, { content: customPack });
    expect(vm.party[1]?.switchForecast?.estimatedIncomingDamage).toBe(actualLoss);
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(actualLoss);
  });

  it('RedTeam R2 #2: zero-damage corrode_salt (corrode_siphon) clears corroded bench ally stacks so switch forecast matches step() survival (no false lethalRisk)', () => {
    const foeTemplate = baseBattle.battle!.enemies[0]!;
    const activeAlly: CreatureInstance = {
      ...baseBattle.party.members[0]!,
      uid: 'r2_salt_active',
      element: 'earth',
      row: 'front',
      hp: 120,
      maxHp: 120,
      shield: 0,
      def: 12,
      spd: 22,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [],
    };
    // 5 corrode stacks would deal floor((5*9+2)/4) = 11 EOT dmg >= 10 HP unless corrode_siphon clears them!
    const corrodedBench: CreatureInstance = {
      ...baseBattle.party.members[1]!,
      uid: 'r2_salt_bench',
      element: 'earth',
      row: 'back',
      hp: 10,
      maxHp: 100,
      shield: 0,
      def: 10,
      spd: 12,
      weakness: 0,
      skillIds: ['uni_stone_step'],
      statuses: [{ id: 'corrode', stacks: 5, duration: 3 }],
    };
    const saltEnemy: CreatureInstance = {
      ...foeTemplate,
      uid: 'r2_foe_salt',
      speciesId: 'corrode_salt',
      clan: 'corrode',
      element: 'earth',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 16,
      atk: 13,
      def: 14,
      spd: 9,
      charge: 1,
      maxCharge: 4,
      weakness: 0,
      skillIds: ['corrode_siphon'],
      statuses: [],
      powerScaleBp: 10000,
    };

    const saltState = makeLiveIntentBattle(baseBattle, {
      activeIndex: 0,
      members: [activeAlly, corrodedBench],
      enemies: [saltEnemy],
    });
    expect(saltState.battle!.enemyIntents[0]?.skillId).toBe('corrode_siphon');
    expect(saltState.battle!.enemyIntents[0]?.targetSide).toBe('player');
    expect(saltState.battle!.enemyIntents[0]?.estimatedDamage).toBe(0);

    // Live step(): corrode_siphon consumes all 5 corrode -> 0 EOT damage -> bench ally survives at 10 HP!
    const afterSalt = step(saltState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    expect(afterSalt.party.members[1]!.hp).toBe(10);

    const saltVm = projectRunStateToViewModel(saltState, { content: CONTENT_PACK });
    const saltFc = saltVm.party[1]?.switchForecast;
    expect(saltFc).toBeDefined();
    expect(saltFc!.estimatedIncomingDamage).toBe(0);
    expect(saltFc!.estimatedNetDamage).toBe(0);
    expect(saltFc!.lethalRisk).toBe(false);
    expect(saltFc!.tooltip).toContain('敌方无直伤');
  });
});

// =============================================================================
// R15 #5 [P2]: projectUnitSkills scaled costTag under relic_ash_ladle / bowl
// =============================================================================

describe('R15 #5 [P2]: projectUnitSkills displays scaled hp_pct costTag under self_hp_cost_mult relics', () => {
  const baseBattle = startRealBattle(20261132, [{ speciesId: 'ember_candle' }]);

  it('scales ember_sear (10%), ember_furnace (11%), ember_chill (8%), and ember_split_root (10%) under relic_ash_ladle (-3500 bp) & relic_blood_wick_bowl (-5500 bp)', () => {
    const checkTag = (
      speciesId: string,
      skillId: string,
      relics: RunState['relics'],
    ): string | null | undefined => {
      const state = makePlayerSkillBattle(
        baseBattle,
        speciesId,
        { hp: 100, maxHp: 100 },
        [{ hp: 180, maxHp: 180 }],
        { relics },
      );
      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      return vm.battle!.activeSkills!.find((s) => s.id === skillId)?.costTag;
    };

    // Baseline without relics
    expect(checkTag('ember_candle', 'ember_sear', [])).toBe('血-10%');
    expect(checkTag('ember_kiln', 'ember_furnace', [])).toBe('血-11%');
    expect(checkTag('ember_phosphor', 'ember_chill', [])).toBe('血-8%');
    expect(checkTag('ember_locust', 'ember_split_root', [])).toBe('血-10%');

    // relic_ash_ladle (-3500 bp = 0.65x): 10%->7%, 11%->7%, 8%->5%, 10%->7%
    const ashLadle = [makeRelic('relic_ash_ladle')];
    expect(checkTag('ember_candle', 'ember_sear', ashLadle)).toBe('血-7%');
    expect(checkTag('ember_kiln', 'ember_furnace', ashLadle)).toBe('血-7%');
    expect(checkTag('ember_phosphor', 'ember_chill', ashLadle)).toBe('血-5%');
    expect(checkTag('ember_locust', 'ember_split_root', ashLadle)).toBe('血-7%');

    // relic_blood_wick_bowl (-5500 bp = 0.45x): 10%->5%, 8%->4%
    const wickBowl = [makeRelic('relic_blood_wick_bowl')];
    expect(checkTag('ember_candle', 'ember_sear', wickBowl)).toBe('血-5%');
    expect(checkTag('ember_phosphor', 'ember_chill', wickBowl)).toBe('血-4%');

    // Stacked clamp (-7500 bp = 0.25x): 10%->3%
    expect(
      checkTag('ember_candle', 'ember_sear', [
        makeRelic('relic_ash_ladle'),
        makeRelic('relic_blood_wick_bowl'),
      ]),
    ).toBe('血-3%');

    // Inactive relic must NOT alter displayed costTag
    expect(checkTag('ember_candle', 'ember_sear', [makeRelic('relic_ash_ladle', false)])).toBe('血-10%');
  });
});

// =============================================================================
// R15 #4 [P2]: codexModal.ts caches card grid geometry across ArrowUp/ArrowDown
// =============================================================================

describe('R15 #4 [P2]: codexModal caches card geometry across ArrowDown/ArrowUp key repeats', () => {
  function buildFullSpeciesCodex(): CodexView {
    const boundTarget = Math.floor(CONTENT_PACK.species.length / 2);
    const entries: CodexEntryView[] = CONTENT_PACK.species.map((sp, i) => ({
      speciesId: sp.id,
      name: sp.name,
      clan: sp.clan,
      element: sp.element,
      discovered: true,
      boundCount: i < boundTarget ? 1 : 0,
      rarity: sp.rarity,
      signatureAffixes: [],
      bondHint: null,
      lore: '夜雾古谱测试记载。',
      habitatLabel: `第 ${Math.min(5, Math.floor(i / 10) + 1)} 层`,
      floors: [Math.min(5, Math.floor(i / 10) + 1)],
    }));
    return {
      totalSpecies: entries.length,
      discoveredCount: entries.length,
      boundSpeciesCount: boundTarget,
      completionPct: Math.round((boundTarget * 100) / Math.max(1, entries.length)),
      globalBonusSummary: '测试共鸣',
      entries,
    };
  }

  function assignGridRects(cards: readonly FakeElement[], cols: number): void {
    for (let i = 0; i < cards.length; i += 1) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      cards[i]!.rectOverride = {
        left: 20 + col * 140,
        top: 100 + row * 120,
        width: 120,
        height: 100,
      };
    }
  }

  it('invokes getBoundingClientRect() once (all species cards) across 5 ArrowDown/ArrowUp repeats and invalidates on resize/close/re-render', () => {
    activeDom = installFakeDom();
    const modal = mountCodexModal(activeDom.host as unknown as HTMLElement, undefined, {
      persistSkipState: false,
    });
    const speciesCount = CONTENT_PACK.species.length;
    expect(speciesCount).toBeGreaterThanOrEqual(48);
    const codex = buildFullSpeciesCodex();
    expect(codex.entries.length).toBe(speciesCount);
    modal.open(codex);

    const cards = activeDom.host.querySelectorAll('button[data-species-id]');
    expect(cards.length).toBe(speciesCount);
    assignGridRects(cards, 6);

    activeDom.counters.rectCalls = 0;

    // 5 consecutive arrow presses (down, down, down, up, down)
    for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowDown'] as const) {
      activeDom.dispatchWindow('keydown', { key, altKey: false, ctrlKey: false, metaKey: false });
    }

    // Must measure all species cards strictly ONCE on first press, 0 on remaining 4 repeats!
    expect(activeDom.counters.rectCalls).toBe(speciesCount);

    // Verify navigation actually landed on index 18 (6-col grid: 0->6->12->18->12->18)
    const selectedAfter5 = cards.find((c) => c.classList.contains('nc-codex-card--selected'));
    expect(selectedAfter5).toBe(cards[18]);

    // Window resize invalidates geometry cache -> next ArrowUp re-measures once (+speciesCount), following ArrowDown adds 0!
    assignGridRects(cards, 4); // Simulate layout reflow to 4 columns
    activeDom.dispatchWindow('resize');
    activeDom.counters.rectCalls = 0;

    activeDom.dispatchWindow('keydown', { key: 'ArrowUp', altKey: false, ctrlKey: false, metaKey: false });
    expect(activeDom.counters.rectCalls).toBe(speciesCount);
    expect(cards.find((c) => c.classList.contains('nc-codex-card--selected'))).toBe(cards[14]); // 18 - 4 = 14!

    activeDom.dispatchWindow('keydown', { key: 'ArrowDown', altKey: false, ctrlKey: false, metaKey: false });
    expect(activeDom.counters.rectCalls).toBe(speciesCount); // Still speciesCount -> 0 extra reflows!
    expect(cards.find((c) => c.classList.contains('nc-codex-card--selected'))).toBe(cards[18]);

    // Close + reopen invalidates cache -> next arrow re-measures once
    modal.close();
    modal.open(codex);
    activeDom.counters.rectCalls = 0;
    activeDom.dispatchWindow('keydown', { key: 'ArrowUp', altKey: false, ctrlKey: false, metaKey: false });
    expect(activeDom.counters.rectCalls).toBe(speciesCount);

    modal.destroy();
  });
});

// =============================================================================
// R15 #6 [P2]: hud.ts skips idle relicList.children sweep in syncRelicPopover
// =============================================================================

describe('R15 #6 [P2]: hud.ts skips redundant relicList.children DOM sweeps when relic popover stays closed', () => {
  const baseBattle = startRealBattle(20261133, [{ speciesId: 'echo_eave' }]);

  function makeVmWithRelics(relics: readonly RelicView[]): UiViewModel {
    const vm = projectRunStateToViewModel(baseBattle, { content: CONTENT_PACK });
    return {
      ...vm,
      relics,
    };
  }

  const sampleRelics: readonly RelicView[] = [
    {
      id: 'relic_ash_ladle',
      name: '冷灰铜勺',
      category: 'combat',
      upside: '血耗 -35%',
      downside: '休整 -5%',
      charges: null,
      active: true,
    },
    {
      id: 'relic_obsidian_jade',
      name: '墨玉剑珌',
      category: 'combat',
      upside: '伤害 +22%',
      downside: '最大气血 -9%',
      charges: null,
      active: true,
    },
    {
      id: 'relic_moss_tassel',
      name: '蚀藤契穗',
      category: 'pact',
      upside: '虚弱 +2',
      downside: '最大气血 -5%',
      charges: null,
      active: true,
    },
  ];

  it('performs zero relicList.children sweeps across repeated idle hud.update() calls and still syncs hover/pin/close/rebuild accurately', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const vm = makeVmWithRelics(sampleRelics);

    // Initial render builds relic buttons
    hud.update(vm, { isPreview: false });

    const relicList = activeDom.host.querySelector('.nc-relic-list')!;
    const relicPopover = activeDom.host.querySelector('.nc-relic-popover')!;
    const buttons = activeDom.host.querySelectorAll('button[data-relic-id]');
    expect(buttons.length).toBe(3);
    expect(relicPopover.hidden).toBe(true);
    for (const btn of buttons) {
      expect(btn.getAttribute('aria-expanded')).toBe('false');
    }

    // Reset counters after initial mount and run 20 idle HUD updates with unchanged relics
    activeDom.counters.relicChildrenReads = 0;
    activeDom.counters.relicAriaExpandedWrites = 0;
    activeDom.counters.relicSelectedToggles = 0;

    for (let i = 0; i < 20; i += 1) {
      hud.update(vm, { isPreview: false });
    }

    expect(activeDom.counters.relicChildrenReads).toBe(0);
    expect(activeDom.counters.relicAriaExpandedWrites).toBe(0);
    expect(activeDom.counters.relicSelectedToggles).toBe(0);

    // Pin relic 0 -> opens popover & marks button selected
    relicList.dispatch('click', { target: buttons[0] });
    expect(relicPopover.hidden).toBe(false);
    expect(buttons[0]!.classList.contains('nc-relic-slot--selected')).toBe(true);
    expect(buttons[0]!.getAttribute('aria-expanded')).toBe('true');
    expect(buttons[1]!.getAttribute('aria-expanded')).toBe('false');

    // Rebuild relics while relic 0 is pinned (e.g. adding 4th relic) -> newly built button 0 stays selected!
    const vm4 = makeVmWithRelics([
      ...sampleRelics,
      {
        id: 'relic_kiln_hammer',
        name: '窑火铁锤',
        category: 'combat',
        upside: '残薪伤 +36%',
        downside: '承伤 +9%',
        charges: null,
        active: true,
      },
    ]);
    hud.update(vm4, { isPreview: false });
    const rebuiltBtns = activeDom.host.querySelectorAll('button[data-relic-id]');
    expect(rebuiltBtns.length).toBe(4);
    expect(relicPopover.hidden).toBe(false);
    expect(rebuiltBtns[0]!.classList.contains('nc-relic-slot--selected')).toBe(true);
    expect(rebuiltBtns[0]!.getAttribute('aria-expanded')).toBe('true');

    // Close popover by clicking outside -> clears selection & hides popover
    activeDom.dispatchDocument('mousedown', { target: activeDom.host });
    expect(relicPopover.hidden).toBe(true);
    expect(rebuiltBtns[0]!.classList.contains('nc-relic-slot--selected')).toBe(false);
    expect(rebuiltBtns[0]!.getAttribute('aria-expanded')).toBe('false');

    // 10 more idle updates after close -> strictly 0 DOM sweeps!
    activeDom.counters.relicChildrenReads = 0;
    activeDom.counters.relicAriaExpandedWrites = 0;
    activeDom.counters.relicSelectedToggles = 0;

    for (let i = 0; i < 10; i += 1) {
      hud.update(vm4, { isPreview: false });
    }

    expect(activeDom.counters.relicChildrenReads).toBe(0);
    expect(activeDom.counters.relicAriaExpandedWrites).toBe(0);
    expect(activeDom.counters.relicSelectedToggles).toBe(0);

    hud.destroy();
  });
});
