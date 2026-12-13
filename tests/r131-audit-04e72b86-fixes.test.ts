import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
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
import { ExploreScene } from '../src/scenes/ExploreScene';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type RelicDef,
  type RelicInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';

function findBattleStep(seed: number): { preState: RunState; triggerDir: Direction } {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  const d = state.dungeon;
  const enc = d.encounters.find((e) => !e.resolved)!;
  const q: Array<{ x: number; y: number; path: Direction[] }> = [
    { x: d.playerPos.x, y: d.playerPos.y, path: [] },
  ];
  const seen = new Set<string>([`${d.playerPos.x},${d.playerPos.y}`]);
  const dirs: Array<{ dir: Direction; dx: number; dy: number }> = [
    { dir: 'up', dx: 0, dy: -1 },
    { dir: 'down', dx: 0, dy: 1 },
    { dir: 'left', dx: -1, dy: 0 },
    { dir: 'right', dx: 1, dy: 0 },
  ];
  let pathDirs: Direction[] = [];
  while (q.length > 0) {
    const cur = q.shift()!;
    if (cur.x === enc.pos.x && cur.y === enc.pos.y) {
      pathDirs = cur.path;
      break;
    }
    for (const entry of dirs) {
      const nx = cur.x + entry.dx;
      const ny = cur.y + entry.dy;
      const k = `${nx},${ny}`;
      if (
        nx >= 0 &&
        ny >= 0 &&
        nx < d.width &&
        ny < d.height &&
        d.tiles[ny * d.width + nx] !== 'wall' &&
        !seen.has(k)
      ) {
        seen.add(k);
        q.push({ x: nx, y: ny, path: [...cur.path, entry.dir] });
      }
    }
  }
  for (const dir of pathDirs) {
    const next = step(state, { type: 'move', dir }, CONTENT_PACK);
    if (next.phase === 'battle' && next.battle !== null) {
      return { preState: state, triggerDir: dir };
    }
    state = next;
  }
  throw new Error(`No battle found for seed ${seed}`);
}

function makeUnit(
  base: CreatureInstance,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  return { ...base, ...overrides };
}

function makeRelicInst(id: string): RelicInstance {
  return { id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 };
}

const BOSS_ON_BREAK_SMITE: SkillDef = {
  id: 'r131_boss_on_break_smite',
  name: '碎盾追击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 45,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_break',
  effects: [{ kind: 'damage', power: 45 }],
  description: '击破目标护盾时追击高伤',
};

const BENCH_LETHAL_ON_HIT_COUNTER: SkillDef = {
  id: 'r131_bench_lethal_on_hit_counter',
  name: '受击反斩',
  element: 'fire',
  effect: 'damage',
  target: 'enemy_active',
  power: 120,
  cost: { type: 'none', amount: 0 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 120 }],
  description: '受击时反斩敌首',
};

const ACTIVE_STRIP_COST_2_CHARGE: SkillDef = {
  id: 'r131_active_strip_c2',
  name: '耗能碎盾',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 10,
  cost: { type: 'charge', amount: 2 },
  trigger: 'active',
  effects: [
    { kind: 'strip_shield', power: 20 },
    { kind: 'damage', power: 10 },
  ],
  description: '耗2充能破盾并轻击',
};

const PASSIVE_ON_BREAK_COST_1_CHARGE: SkillDef = {
  id: 'r131_passive_on_break_c1',
  name: '余能追击',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 80,
  cost: { type: 'charge', amount: 1 },
  trigger: 'on_break',
  effects: [
    { kind: 'damage', power: 80 },
    { kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' },
  ],
  description: '破盾后耗1充能追打并施弱',
};

const ACTIVE_STACK_COST_EMBER_STRIKE: SkillDef = {
  id: 'r131_active_stack_cost_ember',
  name: '燃烬重斩',
  element: 'fire',
  clan: 'ember',
  effect: 'damage',
  target: 'enemy_active',
  power: 40,
  cost: { type: 'stacks', statusId: 'ember', from: 'self', amount: 3 },
  trigger: 'active',
  effects: [{ kind: 'damage', power: 40 }],
  description: '消耗自身3层烬后重斩',
};

const PASSIVE_ON_ENTER_HP_PCT_WEAK: SkillDef = {
  id: 'r131_passive_on_enter_hp_pct_weak',
  name: '血誓施弱',
  element: 'fire',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'hp_pct', amount: 2000 },
  trigger: 'on_enter',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 2, target: 'target' }],
  description: '入场耗20%气血施2层虚弱',
};

const ACTIVE_HP_COST_WEAK: SkillDef = {
  id: 'r131_active_hp_cost_weak',
  name: '燃血施弱',
  element: 'fire',
  effect: 'apply_weakness',
  target: 'enemy_active',
  power: 0,
  cost: { type: 'hp_pct', amount: 200 },
  trigger: 'active',
  effects: [{ kind: 'apply_status', statusId: 'weakness', stacks: 1, target: 'target' }],
  description: '耗2%气血施1层虚弱',
};

const ACTIVE_AOE_COST_TARGET_CORRODE: SkillDef = {
  id: 'r131_active_aoe_cost_corrode',
  name: '蚀裂群扫',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_all',
  power: 40,
  cost: { type: 'stacks', from: 'target', statusId: 'corrode', amount: 3 },
  trigger: 'active',
  effects: [{ kind: 'damage', power: 40 }],
  description: '耗选中目标3层蚀后扫击敌方全体',
};

const ACTIVE_FREE_STRIP: SkillDef = {
  id: 'r131_active_free_strip',
  name: '轻敲破盾',
  element: 'earth',
  effect: 'damage',
  target: 'enemy_active',
  power: 10,
  cost: { type: 'none', amount: 0 },
  trigger: 'active',
  effects: [
    { kind: 'strip_shield', power: 20 },
    { kind: 'damage', power: 10 },
  ],
  description: '破盾并轻击',
};

const PASSIVE_ON_BREAK_SELF_SEAL_SHIELD: SkillDef = {
  id: 'r131_passive_on_break_self_seal_shield',
  name: '借印凝盾',
  element: 'earth',
  effect: 'shield',
  target: 'self',
  power: 20,
  cost: { type: 'stacks', from: 'target', statusId: 'seal', amount: 1 },
  trigger: 'on_break',
  effects: [{ kind: 'shield', power: 20 }],
  description: '破盾时耗目标1层印为自身叠盾',
};

const PASSIVE_ON_HIT_AOE_COST_TARGET_SEAL_LETHAL: SkillDef = {
  id: 'r131_passive_on_hit_aoe_seal_lethal',
  name: '印爆反扫',
  element: 'fire',
  effect: 'damage',
  target: 'enemy_all',
  power: 120,
  cost: { type: 'stacks', from: 'target', statusId: 'seal', amount: 2 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 120 }],
  description: '受击时耗首敌2层印反扫全体',
};

const PASSIVE_ON_HIT_COST_1_CHARGE_LETHAL: SkillDef = {
  id: 'r131_passive_on_hit_c1_lethal',
  name: '蓄能反斩',
  element: 'fire',
  effect: 'damage',
  target: 'enemy_active',
  power: 120,
  cost: { type: 'charge', amount: 1 },
  trigger: 'on_hit',
  effects: [{ kind: 'damage', power: 120 }],
  description: '受击时耗1充能反斩敌首',
};

const RELIC_HP_COST_UP_50: RelicDef = {
  id: 'r131_relic_hp_cost_up_50',
  name: '血契增耗印',
  description: '主动技燃血代价+50%（不影响被动）',
  category: 'combat',
  rarity: 'rare',
  synergyTags: ['ember'],
  upsideSummary: '测试用',
  downsideSummary: '主动技燃血+50%',
  effects: [
    {
      hook: 'on_hit',
      op: { op: 'modify_self_hp_cost_bp', value: 5000 },
    },
  ],
};

const TEST_PACK: ContentPack = {
  ...CONTENT_PACK,
  skills: [
    ...CONTENT_PACK.skills,
    BOSS_ON_BREAK_SMITE,
    BENCH_LETHAL_ON_HIT_COUNTER,
    ACTIVE_STRIP_COST_2_CHARGE,
    PASSIVE_ON_BREAK_COST_1_CHARGE,
    ACTIVE_STACK_COST_EMBER_STRIKE,
    PASSIVE_ON_ENTER_HP_PCT_WEAK,
    ACTIVE_HP_COST_WEAK,
    ACTIVE_AOE_COST_TARGET_CORRODE,
    ACTIVE_FREE_STRIP,
    PASSIVE_ON_BREAK_SELF_SEAL_SHIELD,
    PASSIVE_ON_HIT_AOE_COST_TARGET_SEAL_LETHAL,
    PASSIVE_ON_HIT_COST_1_CHARGE_LETHAL,
  ],
  relics: [...CONTENT_PACK.relics, RELIC_HP_COST_UP_50],
};

// Minimal DOM harness for Finding #5 ExploreScene integration tests
interface ListenerEntry {
  readonly type: string;
  readonly listener: (ev: unknown) => void;
}
class FakeElement {
  public readonly tagName: string;
  public className = '';
  public textContent = '';
  public title = '';
  public type = '';
  public value = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public scrollHeight = 120;
  public clientHeight = 130;
  public scrollTop = 0;
  public isConnected = true;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly children: FakeElement[] = [];
  public parentElement: FakeElement | null = null;
  public readonly attrs = new Map<string, string>();
  public readonly listeners: ListenerEntry[] = [];
  private readonly docRef: { activeElement: unknown; body: FakeElement };
  constructor(tag: string, docRef: { activeElement: unknown; body: FakeElement }) {
    this.tagName = tag.toUpperCase();
    this.docRef = docRef;
    if (this.tagName === 'BUTTON' || this.tagName === 'INPUT') this.tabIndex = 0;
  }
  public get parentNode() {
    return this.parentElement;
  }
  public get classList() {
    const self = this;
    return {
      add(...tokens: string[]) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        for (const t of tokens) if (t) set.add(t);
        self.className = Array.from(set).join(' ');
      },
      remove(...tokens: string[]) {
        const drop = new Set(tokens);
        self.className = self.className
          .split(/\s+/)
          .filter((t) => t && !drop.has(t))
          .join(' ');
      },
      toggle(token: string, force?: boolean) {
        const set = new Set(self.className.split(/\s+/).filter(Boolean));
        const next = force !== undefined ? force : !set.has(token);
        if (next) set.add(token);
        else set.delete(token);
        self.className = Array.from(set).join(' ');
        return next;
      },
      contains(token: string) {
        return self.className.split(/\s+/).includes(token);
      },
    };
  }
  public getContext(): null {
    return null;
  }
  public getBoundingClientRect() {
    return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 };
  }
  public append(...nodes: FakeElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }
  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentElement) {
      const idx = child.parentElement.children.indexOf(child);
      if (idx >= 0) child.parentElement.children.splice(idx, 1);
    }
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  public remove(): void {
    if (this.parentElement) {
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) this.parentElement.children.splice(idx, 1);
      this.parentElement = null;
    }
  }
  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
    if (name === 'class') this.className = value;
    if (name.startsWith('data-')) {
      const camel = name.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
      this.dataset[camel] = value;
    }
    if (name === 'tabindex') {
      const n = Number(value);
      if (Number.isFinite(n)) this.tabIndex = n;
    }
  }
  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }
  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) if (c.contains(target)) return true;
    return false;
  }
  public closest(selector: string): FakeElement | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : null;
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (cls !== null && cur.classList.contains(cls)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  public focus(): void {
    this.docRef.activeElement = this;
  }
  public blur(): void {
    if (this.docRef.activeElement === this) this.docRef.activeElement = this.docRef.body;
  }
  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }
  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((l) => l.type === type && l.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }
  public dispatch(type: string, extra: Record<string, unknown> = {}) {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const ev = {
      type,
      target: this,
      currentTarget: this,
      detail: 0,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    let cur: FakeElement | null = this;
    while (cur !== null && !propagationStopped) {
      for (const l of [...cur.listeners]) {
        if (l.type === type) {
          l.listener(ev);
          if (immediateStopped) break;
        }
      }
      cur = cur.parentElement;
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  }
  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.findAll(pred, out);
    return out;
  }
  public findByClass(cls: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(cls))[0] ?? null;
  }
  public querySelectorAll(selector: string): FakeElement[] {
    const out: FakeElement[] = [];
    for (const s of selector.split(',').map((x) => x.trim())) {
      const m = /^\.([a-zA-Z0-9_-]+)/.exec(s);
      if (m) {
        for (const el of this.findAll((e) => e.classList.contains(m[1]!))) {
          if (!out.includes(el)) out.push(el);
        }
      }
    }
    return out;
  }
}

const origWindow = (globalThis as { window?: unknown }).window;
const origDocument = (globalThis as { document?: unknown }).document;
const origRaf = (globalThis as { requestAnimationFrame?: unknown }).requestAnimationFrame;
const origCaf = (globalThis as { cancelAnimationFrame?: unknown }).cancelAnimationFrame;
const origNode = (globalThis as { Node?: unknown }).Node;
const origElement = (globalThis as { Element?: unknown }).Element;
const origHTMLElement = (globalThis as { HTMLElement?: unknown }).HTMLElement;
const origHTMLButtonElement = (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement;
const origHTMLCanvasElement = (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement;

function installDom() {
  const docRef: { activeElement: unknown; body: FakeElement } = {
    activeElement: null,
    body: null as unknown as FakeElement,
  };
  const docBody = new FakeElement('body', docRef);
  docRef.body = docBody;
  docRef.activeElement = docBody;
  const host = new FakeElement('div', docRef);
  docBody.appendChild(host);
  const store = new Map<string, string>();
  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const rafQueue = new Map<number, () => void>();
  let nextRafId = 1;
  const docObj = {
    body: docBody,
    documentElement: docBody,
    visibilityState: 'visible',
    get activeElement() {
      return docRef.activeElement;
    },
    set activeElement(v: unknown) {
      docRef.activeElement = v;
    },
    createElement: (tag: string) => new FakeElement(tag, docRef),
    getElementById: () => null,
    querySelectorAll: (sel: string) => docBody.querySelectorAll(sel),
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      docListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = docListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) docListeners.splice(idx, 1);
    },
  };
  const winObj = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    location: { search: '?new=1&seed=3' },
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
    addEventListener: (type: string, listener: (ev: unknown) => void) => {
      winListeners.push({ type, listener });
    },
    removeEventListener: (type: string, listener: (ev: unknown) => void) => {
      const idx = winListeners.findIndex((l) => l.type === type && l.listener === listener);
      if (idx >= 0) winListeners.splice(idx, 1);
    },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible', opacity: '1' }),
    matchMedia: (query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }),
  };
  Object.defineProperty(globalThis, 'document', { value: docObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: winObj, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    value: (cb: () => void) => {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'cancelAnimationFrame', {
    value: (id: number) => rafQueue.delete(id),
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLCanvasElement', { value: FakeElement, configurable: true, writable: true });

  const dispatchWindowKeyDown = (key: string, extra: Record<string, unknown> = {}) => {
    let defaultPrevented = false;
    let propagationStopped = false;
    let immediateStopped = false;
    const code =
      typeof extra.code === 'string'
        ? extra.code
        : key.length === 1 && /[a-z]/i.test(key)
          ? `Key${key.toUpperCase()}`
          : key;
    const ev = {
      type: 'keydown',
      key,
      code,
      target: docRef.activeElement ?? docBody,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      repeat: false,
      isComposing: false,
      preventDefault() {
        defaultPrevented = true;
      },
      stopPropagation() {
        propagationStopped = true;
      },
      stopImmediatePropagation() {
        propagationStopped = true;
        immediateStopped = true;
      },
      get defaultPrevented() {
        return defaultPrevented;
      },
      ...extra,
    };
    for (const l of [...winListeners]) {
      if (l.type === 'keydown') {
        l.listener(ev);
        if (immediateStopped) break;
      }
    }
    return { defaultPrevented, propagationStopped, immediateStopped };
  };
  return { host, docBody, docObj, dispatchWindowKeyDown };
}

afterEach(() => {
  const restore = (key: string, val: unknown) => {
    if (val === undefined) delete (globalThis as Record<string, unknown>)[key];
    else Object.defineProperty(globalThis, key, { value: val, configurable: true, writable: true });
  };
  restore('window', origWindow);
  restore('document', origDocument);
  restore('requestAnimationFrame', origRaf);
  restore('cancelAnimationFrame', origCaf);
  restore('Node', origNode);
  restore('Element', origElement);
  restore('HTMLElement', origHTMLElement);
  restore('HTMLButtonElement', origHTMLButtonElement);
  restore('HTMLCanvasElement', origHTMLCanvasElement);
});

describe('R131 Audit 04e72b86 (4 P1 + 1 P2): post-merge liveAdapter & ExploreScene parity', () => {
  const { preState, triggerDir } = findBattleStep(3);
  const baseBattle = step(preState, { type: 'move', dir: triggerDir }, CONTENT_PACK);

  it('1. [P1 #1] charging Boss with missing/stale enemyIntents keeps isLiveOwnedIntent=true so on_break passive triggers in switchForecast', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'a1_ally_0',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['basic_strike'],
    });
    const benchBase = makeUnit(baseBattle.party.members[1]!, {
      uid: 'a1_ally_1',
      element: 'earth',
      hp: 250,
      maxHp: 250,
      def: 10,
      shield: 1,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'a1_boss',
      speciesId: 'ember_kiln',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      atk: 24,
      def: 10,
      spd: 10,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike', BOSS_ON_BREAK_SMITE.id],
    });
    const probeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, benchBase] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        enemyIntents: [],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 35,
            pierceShield: false,
            targetRow: 'front',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 2,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const probeAfter = step(probeState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    const totalLoss = 250 - probeAfter.party.members[1]!.hp;
    // Both ultimate + on_break passive dealt damage
    const hitsOnBench = probeAfter.lastEvents.filter(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === benchBase.uid,
    );
    expect(hitsOnBench.length).toBeGreaterThanOrEqual(2);

    const lethalState: RunState = {
      ...probeState,
      party: { ...probeState.party, members: [active, makeUnit(benchBase, { hp: totalLoss })] },
    };
    const realAfter = step(lethalState, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    expect(realAfter.party.members[1]!.hp).toBe(0);

    const vm = projectRunStateToViewModel(lethalState, { content: TEST_PACK });
    expect(vm.party[1]?.switchForecast?.estimatedNetDamage).toBe(totalLoss);
    expect(vm.party[1]?.switchForecast?.lethalRisk).toBe(true);
  });

  it('2. [P1 #2] computePactSetupHint suppresses false switch hint when Boss ultimate triggers bench on_hit lethal counter', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'a2_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'a2_ally_1',
      element: 'fire',
      hp: 260,
      maxHp: 260,
      atk: 45,
      def: 12,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: [BENCH_LETHAL_ON_HIT_COUNTER.id, 'probe_weakness', 'basic_strike'],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'a2_boss',
      speciesId: 'ember_kiln',
      element: 'wood',
      hp: 20,
      maxHp: 260,
      atk: 20,
      def: 8,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'front',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 2,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // Boss ultimate hits bench -> bench's on_hit counter kills Boss immediately!
    expect(realAfter.phase === 'battle' ? (realAfter.battle?.enemies[0]?.hp ?? 0) : 0).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).not.toContain('切[2]');
  });

  it('3a. [P1 #3a] onSimShieldBreak checks live post-skill charge so charge-depleted active cast does not falsely preview on_break passive', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'a3a_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      atk: 20,
      charge: 2,
      maxCharge: 4,
      skillIds: [ACTIVE_STRIP_COST_2_CHARGE.id, PASSIVE_ON_BREAK_COST_1_CHARGE.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'a3a_foe_0',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 10,
      shield: 5,
      weakness: 0,
      statuses: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: { ...baseBattle.battle!, enemies: [foe], pactTargetUid: foe.uid },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const actualDmg = 300 - realAfter.battle!.enemies[0]!.hp;
    // Active skill spent all 2 charge, so PASSIVE_ON_BREAK_COST_1_CHARGE (cost 1 charge, +2 weakness & 80 power) did NOT fire!
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const summary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`约 ${actualDmg} 伤`);
    expect(summary).not.toContain('弱');
  });

  it('3b. [P1 #3b] simulateSkillImpact deducts non-detonate self stacks cost BEFORE ember damage calculation', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'a3b_ally_0',
      element: 'fire',
      clan: 'ember',
      hp: 150,
      maxHp: 150,
      atk: 26,
      statuses: [{ id: 'ember', stacks: 3, duration: -1 }],
      skillIds: [ACTIVE_STACK_COST_EMBER_STRIKE.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'a3b_foe_0',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 10,
      shield: 0,
      statuses: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: { ...baseBattle.battle!, enemies: [foe], pactTargetUid: foe.uid },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const actualDmg = 300 - realAfter.battle!.enemies[0]!.hp;

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const summary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`约 ${actualDmg} 伤`);
  });

  it('3c. [P1 #3c] isPassiveSimAffordable & passive simulateSkillImpact do NOT scale passive hp_pct cost by modify_self_hp_cost_bp relic', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'a3c_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['probe_weakness', 'basic_strike'],
    });
    // hp=25, maxHp=100, passive hp_pct=2000 -> base cost=20 (25 > 20, post-enter HP=5),
    // then active hp_pct=200 scaled +50% by relic = 3 HP (5 > 3 castable! vs buggy scaled passive=30 -> 1 HP <= 3 uncastable!).
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'a3c_ally_1',
      element: 'fire',
      hp: 25,
      maxHp: 100,
      def: 15,
      spd: 15,
      shield: 50,
      statuses: [],
      skillIds: [PASSIVE_ON_ENTER_HP_PCT_WEAK.id, ACTIVE_HP_COST_WEAK.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'a3c_foe_0',
      element: 'earth',
      hp: 250,
      maxHp: 250,
      atk: 8,
      def: 10,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 30,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [makeRelicInst(RELIC_HP_COST_UP_50.id)],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: foe.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 8,
          },
        ],
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // Real engine fires PASSIVE_ON_ENTER_HP_PCT_WEAK at base cost 20 -> bench survives at 5 HP & applies +2 weakness
    expect(realAfter.party.members[1]!.hp).toBe(5);
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(2);
    // Follow-up active skill ACTIVE_HP_COST_WEAK costs 2*1.5=3 HP -> bench drops 5->2 HP & applies +1 weakness (total 3)
    const realAfterFollowup = step(
      realAfter,
      { type: 'use_skill', skillIndex: 1, targetIndex: 0 },
      TEST_PACK,
    );
    expect(realAfterFollowup.party.members[1]!.hp).toBe(2);
    expect(realAfterFollowup.battle!.enemies[0]!.weakness).toBe(3);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
    expect(hint).toContain('燃血施弱');
  });

  it('4. [P2 #5] ExploreScene dismisses [T] popover when deferred full-party pact opens pactReplaceModal, and blocks HUD callbacks during entrance lock when modal is open', () => {
    const env = installDom();
    const uiContainer = env.host;
    const scene = new ExploreScene({
      uiContainer: uiContainer as unknown as HTMLElement,
    }) as unknown as {
      create: () => void;
      update: (time: number, delta: number) => void;
      runState: RunState | null;
      battleEntrance: { isActive: () => boolean };
      skipBattleEntrance: () => void;
      refreshViewModel: () => void;
      pactReplaceModal: { isOpen: () => boolean } | null;
      chronicleModal: { isOpen: () => boolean } | null;
      dispose: () => void;
    };

    try {
      scene.create();
      const dirToCode: Record<Direction, string> = {
        up: 'KeyW',
        down: 'KeyS',
        left: 'KeyA',
        right: 'KeyD',
      };
      scene.runState = preState;
      env.dispatchWindowKeyDown(dirToCode[triggerDir].slice(3).toLowerCase(), {
        code: dirToCode[triggerDir],
      });
      expect(scene.runState?.phase).toBe('battle');
      expect(scene.battleEntrance.isActive()).toBe(true);

      // 4b. During battle entrance lock, if chronicleModal is open, HUD button clicks MUST NOT call skipBattleEntrance
      const skipSpy = vi.spyOn(scene, 'skipBattleEntrance');
      const skillSlot0 = uiContainer.findByClass('nc-skill-slot')!;
      const skillBtn0 = skillSlot0.findByClass('nc-battle-action-btn')!;
      const targetBtn = uiContainer.findByClass('nc-battle-action-btn--target')!;
      const pactSlot = uiContainer.findByClass('nc-pact-slot')!;
      const pactBtn = pactSlot.findByClass('nc-battle-action-btn')!;
      const fleeBtn = uiContainer.findByClass('nc-battle-action-btn--flee')!;

      const origChronicle = scene.chronicleModal;
      try {
        scene.chronicleModal = { isOpen: () => true };
        skillBtn0.dispatch('click', { detail: 1 });
        targetBtn.dispatch('click', { detail: 1 });
        pactBtn.dispatch('click', { detail: 1 });
        fleeBtn.dispatch('click', { detail: 1 });
        expect(skipSpy).not.toHaveBeenCalled();
      } finally {
        scene.chronicleModal = origChronicle;
      }

      // Skip entrance normally & verify deferred full-party [P] opening pactReplaceModal closes [T] popover
      env.dispatchWindowKeyDown(' ', { code: 'Space' });
      scene.update(1016, 16.67);
      expect(scene.battleEntrance.isActive()).toBe(false);

      // Ensure full 3/3 party and conditionMet=true
      expect(scene.runState!.party.members.length).toBe(3);
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...scene.runState!.battle!,
          pactFactors: {
            ...scene.runState!.battle!.pactFactors!,
            conditionMet: true,
          },
        },
      };
      // Trigger turn 1 [J] to arm battleTurnCadence lock, buffer [P], then open [T], then flush cadence!
      env.dispatchWindowKeyDown('j', { code: 'KeyJ' });
      expect(scene.runState?.phase).toBe('battle');
      // Ensure target enemy meets real pact condition (low HP, 3 weakness, 0 shield, 0 hostility) and sync VM
      const battleAfterTurn1 = scene.runState!.battle!;
      scene.runState = {
        ...scene.runState!,
        battle: {
          ...battleAfterTurn1,
          enemies: battleAfterTurn1.enemies.map((e, idx) =>
            idx === 0
              ? {
                  ...e,
                  hp: Math.max(1, Math.floor(e.maxHp * 0.25)),
                  shield: 0,
                  weakness: 3,
                  hostility: 0,
                  statuses: [{ id: 'weakness', stacks: 3, duration: -1 }],
                }
              : e,
          ),
          pactFactors: {
            ...battleAfterTurn1.pactFactors!,
            weakness: 3,
            conditionMet: true,
          },
        },
      };
      scene.refreshViewModel();
      env.dispatchWindowKeyDown('p', { code: 'KeyP' });
      expect(scene.pactReplaceModal?.isOpen()).toBe(false);
      const targetPop = uiContainer.findByClass('nc-target-popover')!;
      env.dispatchWindowKeyDown('t', { code: 'KeyT' });
      expect(targetPop.hidden).toBe(false);

      // Advance clamped 50ms frames past battleTurnCadence lock -> deferred [P] opens pactReplaceModal & MUST close [T]!
      for (let stepIdx = 1; stepIdx <= 20; stepIdx += 1) {
        scene.update(1016 + stepIdx * 50, 50);
        if (scene.pactReplaceModal?.isOpen()) break;
      }
      expect(scene.pactReplaceModal?.isOpen()).toBe(true);
      expect(targetPop.hidden).toBe(true);
    } finally {
      scene.dispose();
    }
  });

  it('5. [R2-P1 #1] active enemy_all skill with target stack cost deducts from explicitly selected target (not targetSims[0])', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_1_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      atk: 30,
      spd: 30,
      skillIds: [ACTIVE_AOE_COST_TARGET_CORRODE.id],
    });
    const foe0Base = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_1_foe_0',
      element: 'earth',
      row: 'front',
      hp: 250,
      maxHp: 250,
      def: 24,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 3, duration: -1 }],
    });
    const foe1Base = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_1_foe_1',
      element: 'earth',
      row: 'back',
      hp: 250,
      maxHp: 250,
      def: 24,
      shield: 0,
      statuses: [{ id: 'corrode', stacks: 3, duration: -1 }],
    });
    const probeState: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe0Base, foe1Base],
        pactTargetUid: foe1Base.uid,
        enemyIntents: [],
      },
    };
    const probeAfter = step(probeState, { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, TEST_PACK);
    // Real engine deducts 3 corrode from explicitly selected foe1 (not foe0); foe0 keeps corrode & takes higher dmg
    const foe0HitEvent = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === foe0Base.uid,
    );
    const foe1HitEvent = probeAfter.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.targetUid === foe1Base.uid,
    );
    expect(foe0HitEvent?.type === 'attack_resolved' ? foe0HitEvent.damage : 0).toBeGreaterThan(
      foe1HitEvent?.type === 'attack_resolved' ? foe1HitEvent.damage : 999,
    );
    const realFoe0Dmg =
      foe0HitEvent?.type === 'attack_resolved'
        ? foe0HitEvent.damage + foe0HitEvent.blockedByShield
        : 0;
    const realFoe1Dmg =
      foe1HitEvent?.type === 'attack_resolved'
        ? foe1HitEvent.damage + foe1HitEvent.blockedByShield
        : 0;
    const foe1CorrodeAfter =
      probeAfter.battle!.enemies[1]!.statuses.find((s) => s.id === 'corrode')?.stacks ?? 0;
    expect(foe1CorrodeAfter).toBe(0);

    // With selectedTargetIndex: 1 (foe1), preview MUST deduct corrode from foe1 (keeping foe0's corrode)
    const vm = projectRunStateToViewModel(probeState, {
      content: TEST_PACK,
      selectedTargetIndex: 1,
    });
    const summary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`约 ${realFoe0Dmg}+${realFoe1Dmg} 伤`);
  });

  it('6. [R2-P1 #2] on_break passive with target:self and from:target stack cost resolves broken enemy target in preview', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_2_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      atk: 20,
      spd: 30,
      shield: 0,
      skillIds: [ACTIVE_FREE_STRIP.id, PASSIVE_ON_BREAK_SELF_SEAL_SHIELD.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_2_foe_0',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 10,
      shield: 5,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        isBoss: false,
        bossState: undefined,
        enemies: [foe],
        pactTargetUid: foe.uid,
        enemyIntents: [],
      },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const shieldAbsorbedByEnemy = realAfter.lastEvents
      .filter((ev) => ev.type === 'attack_resolved' && ev.targetUid === active.uid)
      .reduce((acc, ev) => acc + (ev.type === 'attack_resolved' ? ev.blockedByShield : 0), 0);
    const realShieldGain = realAfter.party.members[0]!.shield + shieldAbsorbedByEnemy;
    const realSealLeft =
      realAfter.battle!.enemies[0]!.statuses.find((s) => s.id === 'seal')?.stacks ?? 0;
    expect(realShieldGain).toBeGreaterThan(0);
    expect(realSealLeft).toBe(1);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const summary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`护盾 +${realShieldGain}`);
  });

  it('7. [R2-P1 #3] enemy_all on_hit passive checks cost against curEnemies[0] (not explicitTargetUid Boss) in computePactSetupHint', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_3_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      spd: 30,
      skillIds: ['basic_strike'],
    });
    const bench = makeUnit(baseBattle.party.members[1]!, {
      uid: 'r2_3_ally_1',
      element: 'fire',
      hp: 260,
      maxHp: 260,
      atk: 45,
      def: 12,
      spd: 20,
      shield: 0,
      statuses: [],
      skillIds: [PASSIVE_ON_HIT_AOE_COST_TARGET_SEAL_LETHAL.id, 'probe_weakness'],
    });
    // Slot 0 add has 0 seal; slot 1 Boss has 2 seal. enemy_all passive cost checks enemies[0] (0 < 2 -> does NOT fire!)
    const addFoe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_3_add_0',
      element: 'earth',
      row: 'front',
      hp: 200,
      maxHp: 200,
      atk: 5,
      def: 10,
      spd: 5,
      shield: 0,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_3_boss',
      speciesId: 'ember_kiln',
      element: 'wood',
      row: 'front',
      hp: 20,
      maxHp: 260,
      atk: 20,
      def: 8,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [{ id: 'seal', stacks: 2, duration: -1 }],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active, bench] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [addFoe, boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: addFoe.uid,
            skillId: 'basic_strike',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 5,
          },
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'front',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 2,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'switch_active', memberIndex: 1 }, TEST_PACK);
    // Passive checked enemies[0] (0 seal) -> did NOT fire -> Boss survives at 20 HP!
    expect(realAfter.battle!.enemies[1]!.hp).toBe(20);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toContain('切[2]');
  });

  it('8a. [R2-P1 #4a] built-in basic_strike grants default +1 charge before legacy on_break passive check', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_4a_ally_0',
      element: 'earth',
      hp: 150,
      maxHp: 150,
      atk: 20,
      spd: 30,
      charge: 0,
      maxCharge: 4,
      skillIds: ['basic_strike', PASSIVE_ON_BREAK_COST_1_CHARGE.id],
    });
    const foe = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_4a_foe_0',
      element: 'earth',
      hp: 300,
      maxHp: 300,
      def: 10,
      shield: 5,
      weakness: 0,
      statuses: [],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: { ...baseBattle.battle!, enemies: [foe], pactTargetUid: foe.uid, enemyIntents: [] },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    const actualRawDmg = realAfter.lastEvents
      .filter((ev) => ev.type === 'attack_resolved' && ev.actorUid === active.uid && ev.targetUid === foe.uid)
      .reduce((acc, ev) => acc + (ev.type === 'attack_resolved' ? ev.damage + ev.blockedByShield : 0), 0);
    // basic_strike gained +1 charge before on_break -> PASSIVE_ON_BREAK_COST_1_CHARGE fired (+2 weakness & 80 power)
    expect(realAfter.battle!.enemies[0]!.weakness).toBe(2);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const summary = vm.battle?.activeSkills?.[0]?.impactPreview?.effectSummary ?? '';
    expect(summary).toContain(`约 ${actualRawDmg} 伤`);
    expect(summary).toContain('+2 虚弱');
  });

  it('8b. [R2-P1 #4b] built-in probe_weakness grants default +1 charge so post-ult on_hit passive lethal counter suppresses false pactSetupHint', () => {
    const active = makeUnit(baseBattle.party.members[0]!, {
      uid: 'r2_4b_ally_0',
      element: 'fire',
      hp: 260,
      maxHp: 260,
      atk: 45,
      def: 12,
      spd: 30,
      shield: 0,
      charge: 0,
      maxCharge: 4,
      statuses: [],
      skillIds: ['probe_weakness', PASSIVE_ON_HIT_COST_1_CHARGE_LETHAL.id],
    });
    const boss = makeUnit(baseBattle.battle!.enemies[0]!, {
      uid: 'r2_4b_boss',
      speciesId: 'ember_kiln',
      element: 'wood',
      hp: 40,
      maxHp: 260,
      atk: 20,
      def: 8,
      spd: 10,
      shield: 0,
      weakness: 0,
      hostility: 40,
      statuses: [],
      skillIds: ['basic_strike'],
    });
    const state: RunState = {
      ...baseBattle,
      relics: [],
      party: { ...baseBattle.party, activeIndex: 0, members: [active] },
      battle: {
        ...baseBattle.battle!,
        isBoss: true,
        enemies: [boss],
        pactTargetUid: boss.uid,
        pactFactors: {
          ...baseBattle.battle!.pactFactors!,
          chanceBp: 2200,
          weakness: 0,
          conditionMet: true,
        },
        enemyIntents: [
          {
            actorUid: boss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 24,
          },
        ],
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: boss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'earth',
            basePower: 25,
            pierceShield: false,
            targetRow: 'front',
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['min_weakness'],
            interruptMinWeakness: 3,
            backlashDamageBp: 1200,
            backlashWeakness: 2,
            backlashVulnerable: 2,
          },
        },
      },
    };
    const realAfter = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, TEST_PACK);
    // probe_weakness hits boss (survives) & grants +1 charge -> Boss ult hits active -> 1-charge on_hit counter kills Boss!
    expect(realAfter.phase === 'battle' ? (realAfter.battle?.enemies[0]?.hp ?? 0) : 0).toBe(0);

    const vm = projectRunStateToViewModel(state, { content: TEST_PACK });
    const hint = vm.battle?.binding?.pactSetupHint ?? '';
    expect(hint).toBe('');
  });
});
