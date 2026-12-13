import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findForbiddenTerm } from '../src/data/index';
import { mountHud } from '../src/ui/hud';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleView,
  BossStageHudView,
  EnemyIntentView,
  UiViewModel,
  UnitView,
} from '../src/ui/viewModel';

// =============================================================================
// Instrumented Headless DOM Harness for Target Inspector Popover Tests
// =============================================================================

interface MutationLog {
  total: number;
  ops: string[];
  reset(): void;
}

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
}

function matchesSimpleSelector(el: FakeElement, selector: string): boolean {
  const s = selector.trim();
  if (s === '[hidden]') return el.hidden;
  if (s === '[role="dialog"]') return el.getAttribute('role') === 'dialog';
  if (s.startsWith('.')) return el.classList.contains(s.slice(1));
  if (s.startsWith('[data-skill-slot]')) return el.dataset.skillSlot !== undefined;
  if (s.startsWith('[data-slot-index]')) return el.dataset.slotIndex !== undefined;
  if (s === 'button[data-relic-id]') return el.tagName === 'BUTTON' && el.dataset.relicId !== undefined;
  if (s === 'button[data-synergy-tag]') return el.tagName === 'BUTTON' && el.dataset.synergyTag !== undefined;
  return el.tagName.toLowerCase() === s.toLowerCase();
}

function createNoopCanvasCtx(): CanvasRenderingContext2D {
  return {
    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    rotate() {},
    beginPath() {},
    closePath() {},
    moveTo() {},
    lineTo() {},
    quadraticCurveTo() {},
    bezierCurveTo() {},
    arc() {},
    ellipse() {},
    rect() {},
    clip() {},
    clearRect() {},
    fillRect() {},
    strokeRect() {},
    fill() {},
    stroke() {},
    setLineDash() {},
    fillText() {},
    strokeText() {},
    measureText: (t: string) => ({ width: t.length * 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    drawImage() {},
  } as unknown as CanvasRenderingContext2D;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public type = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public readonly children: FakeElement[] = [];
  public readonly attributes = new Map<string, string>();
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly listeners: ListenerEntry[] = [];
  public readonly style: Record<string, string>;
  private readonly rawStyle: Record<string, string> = {};
  private readonly counters: MutationLog;
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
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
      this._className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this._className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      const next = list.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
      return want;
    },
  };

  constructor(tagName: string, counters: MutationLog) {
    super();
    this.tagName = tagName.toUpperCase();
    this.counters = counters;
    this.style = new Proxy(this.rawStyle, {
      set: (target, prop, val) => {
        const key = String(prop);
        this.counters.total += 1;
        this.counters.ops.push(`${this.tagName}.${this._className}.style.${key}`);
        target[key] = String(val);
        return true;
      },
      get: (target, prop) => target[String(prop)] ?? '',
    });
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.className=${v}`);
    this._className = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.hidden=${v}`);
    this._hidden = Boolean(v);
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.disabled=${v}`);
    this._disabled = Boolean(v);
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.title`);
    this._title = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.textContent`);
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public get innerHTML(): string {
    throw new Error('innerHTML must never be accessed in HUD target inspector');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in HUD target inspector');
  }

  public appendChild<T extends FakeElement>(child: T): T {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.appendChild(${child.tagName})`);
    if (child.parentNode instanceof FakeElement) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    child.isConnected = this.isConnected;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.replaceChildren(${nodes.length})`);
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
    this.isConnected = false;
  }

  public setAttribute(name: string, value: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.setAttribute(${name})`);
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.counters.total += 1;
    this.counters.ops.push(`${this.tagName}.${this._className}.removeAttribute(${name})`);
    this.attributes.delete(name);
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    for (const c of this.children) {
      if (c.contains(target)) return true;
    }
    return false;
  }

  public closest(selector: string): FakeElement | null {
    let cur: FakeElement | null = this;
    while (cur !== null) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (entry) => entry.type === type && entry.listener === listener && entry.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public dispatch(type: string, extra: Record<string, unknown> = {}): void {
    const ev = { target: this, relatedTarget: null, ...extra };
    let cur: FakeElement | null = this;
    while (cur !== null) {
      for (const entry of [...cur.listeners]) {
        if (entry.type === type) {
          entry.listener(ev);
        }
      }
      cur = cur.parentElement;
    }
  }

  public click(): void {
    this.dispatch('click');
  }

  public blur(): void {}
  public focus(): void {}
  public scrollIntoView(): void {}
  public getContext(): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' ? createNoopCanvasCtx() : null;
  }

  public findAll(predicate: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const visit = (node: FakeElement): void => {
      if (predicate(node)) out.push(node);
      for (const child of node.children) visit(child);
    };
    visit(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }

  public getRawStyle(prop: string): string | undefined {
    return this.rawStyle[prop];
  }

  public collectStyleValues(): string[] {
    const values = Object.values(this.rawStyle);
    for (const c of this.children) {
      values.push(...c.collectStyleValues());
    }
    return values;
  }
}

class FakeButtonElement extends FakeElement {
  constructor(counters: MutationLog) {
    super('button', counters);
  }
}

const GLOBAL_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

function installFakeDom() {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const k of GLOBAL_KEYS) {
    prev.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
  }

  const counters: MutationLog = {
    total: 0,
    ops: [],
    reset() {
      counters.total = 0;
      counters.ops.length = 0;
    },
  };

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const body = new FakeElement('body', counters);
  const host = new FakeElement('div', counters);
  body.appendChild(host);

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button'
        ? new FakeButtonElement(counters)
        : new FakeElement(tag, counters);
    },
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      docListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = docListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) docListeners.splice(idx, 1);
    },
    querySelectorAll(selector: string): FakeElement[] {
      return body.findAll((el) => matchesSimpleSelector(el, selector));
    },
  };

  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      winListeners.push({ type, listener, capture: Boolean(capture) });
    },
    removeEventListener(type: string, listener: (event: unknown) => void, capture = false) {
      const cap = Boolean(capture);
      const idx = winListeners.findIndex(
        (e) => e.type === type && e.listener === listener && e.capture === cap,
      );
      if (idx >= 0) winListeners.splice(idx, 1);
    },
  };

  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeButtonElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: fakeDocument, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true, writable: true });

  const dispatchDocMouseDown = (target: FakeElement): void => {
    for (const entry of [...docListeners]) {
      if (entry.type === 'mousedown') {
        entry.listener({ target });
      }
    }
  };

  const dispatchWindowKeyDown = (
    key: string,
    opts: {
      readonly code?: string;
      readonly target?: FakeElement | null;
      readonly repeat?: boolean;
      readonly ctrlKey?: boolean;
      readonly metaKey?: boolean;
      readonly altKey?: boolean;
    } = {},
  ): { readonly defaultPrevented: boolean } => {
    let prevented = false;
    const ev = {
      key,
      code: opts.code,
      target: opts.target ?? body,
      repeat: opts.repeat ?? false,
      isComposing: false,
      ctrlKey: opts.ctrlKey ?? false,
      metaKey: opts.metaKey ?? false,
      altKey: opts.altKey ?? false,
      get defaultPrevented() {
        return prevented;
      },
      preventDefault() {
        prevented = true;
      },
    };
    for (const entry of [...winListeners]) {
      if (entry.type === 'keydown') {
        entry.listener(ev);
      }
    }
    return {
      get defaultPrevented() {
        return prevented;
      },
    };
  };

  return {
    body,
    host,
    counters,
    docListeners,
    winListeners,
    fakeDocument,
    dispatchDocMouseDown,
    dispatchWindowKeyDown,
    createElement: (tag: string) => fakeDocument.createElement(tag),
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

// =============================================================================
// Fixture Builders
// =============================================================================

type UnitWithOptionalCombatStats = UnitView & {
  readonly atk?: number;
  readonly def?: number;
};

function makeRichBattleVm(overrides?: {
  readonly phase?: UiViewModel['phase'];
  readonly battle?: BattleView | null;
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();

  const bossFoe: UnitWithOptionalCombatStats = {
    instanceId: 'foe_boss_1',
    speciesId: 'abyss_corrode',
    name: '渊蚀兽',
    clan: 'corrode',
    element: 'water',
    side: 'foe',
    row: 'front',
    isActive: true,
    isBoss: true,
    hp: 96,
    maxHp: 180,
    shield: 28,
    weakness: 2,
    hostility: 18,
    charge: 2,
    maxCharge: 3,
    atk: 26,
    def: 15,
    spd: 11,
    statuses: [
      { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 2, tone: 'corrode' },
      { id: 'seal', shortLabel: '印', stacks: 4, duration: 3, tone: 'seal' },
    ],
    clanTelemetry: {
      corrodeStacks: 3,
      corrodeDefShred: 6,
      corrodeEotDamage: 12,
      sealStacks: 4,
      sealSlow: 2,
      echoStacks: 0,
      pendingEcho: 0,
      emberStacks: 0,
      emberBonusPct: 0,
    },
    affixes: [
      {
        id: 'afx_mire_shell',
        name: '淤甲护身',
        summary: '回合初凝结 10 点护盾并降低所受侵蚀伤害',
        polarity: 'positive',
      },
      {
        id: 'afx_brittle_core',
        name: '裂核露隙',
        summary: '护盾击破后额外叠加 1 层虚弱',
        polarity: 'tradeoff',
      },
    ],
  };

  const backFoe: UnitView = {
    instanceId: 'foe_back_2',
    speciesId: 'seal_slip',
    name: '简印兽',
    clan: 'seal',
    element: 'wood',
    side: 'foe',
    row: 'back',
    isActive: false,
    isBoss: false,
    hp: 64,
    maxHp: 72,
    shield: 0,
    weakness: 0,
    hostility: 8,
    charge: 1,
    maxCharge: 2,
    // Intentionally omit atk/def/spd on UnitView; spd should resolve from turnOrder without fabricating atk/def!
    statuses: [],
    affixes: [],
  };

  const intents: readonly EnemyIntentView[] = [
    {
      actorUid: 'foe_boss_1',
      targetRow: 'all',
      estimatedDamage: 34,
      label: '蓄力引动浊渊覆坛，预计冲击全阵 34 伤',
      kind: 'charge',
      skillName: '渊潮覆坛',
      actsFirst: true,
      remainingTurns: 2,
    },
    {
      actorUid: 'foe_back_2',
      targetRow: 'front',
      estimatedDamage: 14,
      label: '竹简落印，击打前排并附加刻印',
      kind: 'debuff',
      skillName: '封简落印',
      actsFirst: false,
    },
  ];

  const bossStage: BossStageHudView = {
    archetypeId: 'f5_warden_brazier',
    bossName: '渊蚀兽',
    bossTitle: '渊蚀守坛',
    clan: 'corrode',
    element: 'water',
    hp: 96,
    maxHp: 180,
    shield: 28,
    phase: 2,
    maxPhases: 3,
    phaseTitle: '浊渊唤潮',
    phaseThresholdsBp: [6500, 3000],
    weakness: 2,
    enrageStacks: 1,
    effectiveHostility: 22,
    isSelectedTarget: true,
    hasLivingAdds: true,
    charge: {
      ultimateId: 'abyss_deluge',
      ultimateName: '渊潮覆坛',
      element: 'water',
      remainingTurns: 2,
      interruptLabel: '任一打断：击破护盾 或 土行命中',
      targetSummary: '全阵',
      targetRow: 'all',
      pierceShield: true,
    },
    intentSummary: '蓄力「渊潮覆坛」· 余 2 回合',
  };

  const battle: BattleView = {
    ...base.battle!,
    turn: 3,
    isBoss: true,
    foes: [bossFoe, backFoe],
    livingFoeCount: 2,
    selectedTargetName: bossFoe.name,
    selectedTargetRow: 'front',
    enemyIntents: intents,
    turnOrder: [
      {
        instanceId: 'foe_boss_1',
        speciesId: bossFoe.speciesId,
        name: bossFoe.name,
        side: 'foe',
        clan: bossFoe.clan,
        element: bossFoe.element,
        isCurrent: false,
        spd: 11,
        sealSlow: 2,
      },
      {
        instanceId: 'foe_back_2',
        speciesId: backFoe.speciesId,
        name: backFoe.name,
        side: 'foe',
        clan: backFoe.clan,
        element: backFoe.element,
        isCurrent: false,
        spd: 9,
      },
    ],
    binding: {
      ...base.battle!.binding!,
      targetInstanceId: 'foe_boss_1',
      targetSpeciesId: bossFoe.speciesId,
      targetName: bossFoe.name,
      targetElement: bossFoe.element,
      targetRow: bossFoe.row,
      targetHp: bossFoe.hp,
      targetMaxHp: bossFoe.maxHp,
      targetShield: bossFoe.shield,
    },
    bossStage,
  };

  return {
    ...base,
    phase: overrides?.phase ?? 'battle',
    battle: overrides && 'battle' in overrides ? (overrides.battle ?? null) : battle,
  };
}

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// M5-C Slice C2: Current Target Inspector Popover Tests
// =============================================================================

describe('M5-C Slice C2 — Battle Current Target Inspector Popover (HUD)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    vi.useRealTimers();
    dom?.restore();
    dom = null;
  });

  it('defaults to collapsed without occluding the battle canvas, hides outside battle or when target disappears, and auto-closes on exit', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const btn = dom.host.findByClass('nc-target-inspect-btn');
      const popover = dom.host.findByClass('nc-target-popover');
      expect(btn, 'Missing .nc-target-inspect-btn trigger button').not.toBeNull();
      expect(popover, 'Missing .nc-target-popover inspector container').not.toBeNull();
      expect(btn!.tagName).toBe('BUTTON');
      expect(btn!.hidden).toBe(true);
      expect(btn!.getAttribute('aria-expanded')).toBe('false');
      expect(popover!.hidden).toBe(true);

      // Explore phase keeps both trigger and popover hidden
      const exploreVm = makeRichBattleVm({ phase: 'explore', battle: null });
      hud.update(exploreVm);
      expect(btn!.hidden).toBe(true);
      expect(popover!.hidden).toBe(true);

      // Entering battle shows compact trigger beside bindingTargetWrap while popover stays collapsed
      const battleVm = makeRichBattleVm();
      hud.update(battleVm);
      expect(btn!.hidden).toBe(false);
      expect(btn!.getAttribute('aria-expanded')).toBe('false');
      expect(popover!.hidden).toBe(true);

      // Open popover by clicking trigger
      btn!.click();
      expect(popover!.hidden).toBe(false);
      expect(btn!.getAttribute('aria-expanded')).toBe('true');

      // Leaving battle auto-closes popover and hides trigger
      hud.update(exploreVm);
      expect(popover!.hidden).toBe(true);
      expect(btn!.hidden).toBe(true);
      expect(btn!.getAttribute('aria-expanded')).toBe('false');

      // Re-enter battle, open popover, then all foes defeated -> target disappears -> auto-closes & hides
      hud.update(battleVm);
      btn!.click();
      expect(popover!.hidden).toBe(false);
      hud.update({
        ...battleVm,
        battle: {
          ...battleVm.battle!,
          foes: battleVm.battle!.foes.map((f) => ({ ...f, hp: 0 })),
          livingFoeCount: 0,
        },
      });
      expect(popover!.hidden).toBe(true);
      expect(btn!.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('renders full locked-target telemetry (header, stats, intent, statuses, affixes, clan telemetry, boss stage) and live-refreshes on [Tab] target switch without fabricating missing stats', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vmBoss = makeRichBattleVm();
      hud.update(vmBoss);

      const btn = dom.host.findByClass('nc-target-inspect-btn')!;
      const popover = dom.host.findByClass('nc-target-popover')!;
      btn.click();
      expect(popover.hidden).toBe(false);

      const bossText = popover.textContent;
      // 1. Title + element + clan + row + vitals + atk/def/spd
      expect(bossText).toContain('渊蚀兽');
      expect(bossText).toContain('水行');
      expect(bossText).toContain('蚀渊族');
      expect(bossText).toContain('前排');
      expect(bossText).toContain('96/180');
      expect(bossText).toContain('护盾 28');
      expect(bossText).toContain('攻 26');
      expect(bossText).toContain('防 15');
      expect(bossText).toContain('速 11');

      // 2. Intent section (full label, skillName, actsFirst, charge remainingTurns)
      expect(bossText).toContain('渊潮覆坛');
      expect(bossText).toContain('先手');
      expect(bossText).toContain('蓄力余 2 回合');
      expect(bossText).toContain('蓄力引动浊渊覆坛，预计冲击全阵 34 伤');

      // 3. Statuses section (name, stacks, remaining turns)
      expect(bossText).toContain('侵蚀');
      expect(bossText).toContain('×3');
      expect(bossText).toContain('余 2 回合');
      expect(bossText).toContain('刻印');
      expect(bossText).toContain('×4');
      expect(bossText).toContain('余 3 回合');
      expect(bossText).not.toContain('无异常状态');

      // 4. Clan telemetry, affixes & Boss stage section (P2/3, thresholds, interrupt)
      expect(bossText).toContain('破甲-6');
      expect(bossText).toContain('回合末-12');
      expect(bossText).toContain('降速-2');
      expect(bossText).toContain('淤甲护身');
      expect(bossText).toContain('裂核露隙');
      expect(bossText).toContain('P2/3');
      expect(bossText).toContain('浊渊唤潮');
      // P2/3 must hide already-crossed P1->P2 threshold (65%) and display only remaining P2->P3 threshold (30%)
      expect(bossText).not.toContain('65%');
      expect(bossText).toContain('30%');
      expect(bossText).toContain('击破护盾 或 土行命中');

      // Copy & art redlines (zero ★, zero forbidden terms, zero slang, zero HP/ATK/DEF/SPD, zero pure black/white)
      expect(bossText).not.toContain('★');
      expect(btn.textContent).not.toContain('★');
      expect(findForbiddenTerm(bossText)).toBeNull();
      expect(bossText).not.toMatch(SLANG_RE);
      expect(ENG_STAT_RE.test(bossText)).toBe(false);
      for (const val of [...btn.collectStyleValues(), ...popover.collectStyleValues()]) {
        const lower = val.toLowerCase();
        expect(lower).not.toContain('#ffffff');
        expect(lower).not.toContain('#000000');
      }

      // Simulate [Tab] switching locked target to back-row non-Boss foe while popover is open
      const backFoe = vmBoss.battle!.foes[1]!;
      const vmBack: UiViewModel = {
        ...vmBoss,
        battle: {
          ...vmBoss.battle!,
          selectedTargetName: backFoe.name,
          selectedTargetRow: backFoe.row,
          binding: {
            ...vmBoss.battle!.binding!,
            targetInstanceId: backFoe.instanceId,
            targetSpeciesId: backFoe.speciesId,
            targetName: backFoe.name,
            targetElement: backFoe.element,
            targetRow: backFoe.row,
            targetHp: backFoe.hp,
            targetMaxHp: backFoe.maxHp,
            targetShield: backFoe.shield,
          },
        },
      };
      hud.update(vmBack);

      expect(popover.hidden).toBe(false);
      const backText = popover.textContent;
      expect(backText).toContain('简印兽');
      expect(backText).toContain('木行');
      expect(backText).toContain('刻印族');
      expect(backText).toContain('后排');
      expect(backText).toContain('64/72');
      // spd resolved from turnOrder (9); atk/def omitted honestly (never fabricated)
      expect(backText).toContain('速 9');
      expect(backText).not.toContain('攻 ');
      expect(backText).not.toContain('防 ');
      expect(backText).not.toContain('护盾');
      // Intent updated to back foe
      expect(backText).toContain('封简落印');
      expect(backText).toContain('竹简落印，击打前排并附加刻印');
      expect(backText).not.toContain('先手');
      // No statuses -> explicit empty copy
      expect(backText).toContain('无异常状态');
      // Non-boss target hides boss stage block
      expect(backText).not.toContain('P2/3');
      expect(backText).not.toContain('浊渊唤潮');
    } finally {
      hud.destroy();
    }
  });

  it('supports hover preview vs click-pin, mutual exclusion with skillPopover, outside click, and keyboard-safe Esc handling', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vm = makeRichBattleVm();
      hud.update(vm);

      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const skillBtn = dom.host.findByClass('nc-skill-inspect-btn')!;
      const skillPop = dom.host.findByClass('nc-skill-popover')!;

      // 1. Hover preview opens, moving into popover keeps open, mouseout outside closes after grace timer
      vi.useFakeTimers();
      targetBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('true');

      targetBtn.dispatch('mouseout', { relatedTarget: targetPop });
      expect(targetPop.hidden).toBe(false);

      targetPop.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(160);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');
      vi.useRealTimers();

      // 2. Click pins open -> mouseout does NOT close; clicking outside closes; clicking inside keeps open
      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.classList.contains('nc-btn--active')).toBe(true);
      targetBtn.dispatch('mouseout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(false);

      dom.dispatchDocMouseDown(targetPop);
      expect(targetPop.hidden).toBe(false);

      dom.dispatchDocMouseDown(dom.body);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');
      expect(targetBtn.classList.contains('nc-btn--active')).toBe(false);

      // 3. Mutual exclusion with skillPopover (both directions!)
      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(skillPop.hidden).toBe(true);

      skillBtn.click();
      expect(skillPop.hidden).toBe(false);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');

      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(skillPop.hidden).toBe(true);
      expect(skillBtn.getAttribute('aria-expanded')).toBe('false');

      // 4. Esc keyboard safety: editable input NOT intercepted
      const inputEl = dom.createElement('input');
      dom.body.appendChild(inputEl);
      const escInput = dom.dispatchWindowKeyDown('Escape', { target: inputEl });
      expect(escInput.defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(false);
      inputEl.remove();

      // 5. Esc keyboard safety: visible modal [role="dialog"] has priority over HUD popover
      const modalEl = dom.createElement('div');
      modalEl.setAttribute('role', 'dialog');
      dom.body.appendChild(modalEl);
      const escWithModal = dom.dispatchWindowKeyDown('Escape');
      expect(escWithModal.defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(false);
      modalEl.remove();

      // 6. Normal Esc closes open target popover & calls preventDefault()
      const escClose = dom.dispatchWindowKeyDown('Escape');
      expect(escClose.defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');

      // 7. Esc when already closed does NOT swallow key
      const escIdle = dom.dispatchWindowKeyDown('Escape');
      expect(escIdle.defaultPrevented).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('skips detail DOM rebuild while hidden, achieves 0 steady-frame writes, defends against XSS via textContent, and cleans up all listeners on destroy', () => {
    dom = installFakeDom();
    const docBefore = dom.docListeners.length;
    const winBefore = dom.winListeners.length;
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const vm = makeRichBattleVm();
    const xssPayload = '<img src=x onerror=alert(1)>';
    const xssVm: UiViewModel = {
      ...vm,
      battle: {
        ...vm.battle!,
        foes: [
          {
            ...vm.battle!.foes[0]!,
            name: xssPayload,
            affixes: [
              { id: 'afx_xss', name: xssPayload, summary: xssPayload, polarity: 'cursed' },
            ],
          },
          vm.battle!.foes[1]!,
        ],
        binding: {
          ...vm.battle!.binding!,
          targetInstanceId: '', // force fallback to selectedTargetName
          targetName: xssPayload,
        },
        selectedTargetName: xssPayload,
      },
    };

    // Initial update while popover is hidden: popover detail tree should remain empty/unbuilt
    hud.update(xssVm);
    const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
    const targetPop = dom.host.findByClass('nc-target-popover')!;
    expect(targetPop.hidden).toBe(true);

    // Changing foe HP while popover is hidden must NOT rebuild popover detail DOM
    dom.counters.reset();
    hud.update({
      ...xssVm,
      battle: {
        ...xssVm.battle!,
        foes: [
          { ...xssVm.battle!.foes[0]!, hp: 50 },
          xssVm.battle!.foes[1]!,
        ],
      },
    });
    const popoverOpsWhileHidden = dom.counters.ops.filter((op) => op.includes('nc-target-pop'));
    expect(popoverOpsWhileHidden).toEqual([]);

    // Steady-frame update while hidden -> 0 total HUD mutations
    dom.counters.reset();
    hud.update({
      ...xssVm,
      battle: {
        ...xssVm.battle!,
        foes: [
          { ...xssVm.battle!.foes[0]!, hp: 50 },
          xssVm.battle!.foes[1]!,
        ],
      },
    });
    expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

    // Open popover -> XSS payload rendered strictly via textContent (innerHTML setter would throw!)
    targetBtn.click();
    expect(targetPop.hidden).toBe(false);
    expect(targetPop.textContent).toContain(xssPayload);

    // Steady-frame update while OPEN -> 0 total HUD mutations
    dom.counters.reset();
    hud.update({
      ...xssVm,
      battle: {
        ...xssVm.battle!,
        foes: [
          { ...xssVm.battle!.foes[0]!, hp: 50 },
          xssVm.battle!.foes[1]!,
        ],
      },
    });
    expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

    // Destroy removes all document/window/button/popover listeners cleanly
    hud.destroy();
    expect(dom.docListeners.length).toBe(docBefore);
    expect(dom.winListeners.length).toBe(winBefore);
    expect(targetBtn.listeners.length).toBe(0);
    expect(targetPop.listeners.length).toBe(0);
  });

  it('[P1-1] moves layout/breakpoint CSS into styles.css with zero inline positioning/sizing in hud.ts, height caps for 720p/640p, narrow fold-back, and coach-strip guard', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');

    const extractMediaBody = (headerRe: RegExp, last = false): string => {
      const flags = headerRe.flags.includes('g') ? headerRe.flags : `${headerRe.flags}g`;
      const re = new RegExp(headerRe.source, flags);
      let result = '';
      let match: RegExpExecArray | null;
      while ((match = re.exec(css)) !== null) {
        const open = css.indexOf('{', match.index);
        if (open < 0) continue;
        let depth = 0;
        for (let i = open; i < css.length; i += 1) {
          if (css[i] === '{') depth += 1;
          else if (css[i] === '}') {
            depth -= 1;
            if (depth === 0) {
              result = css.slice(open + 1, i);
              break;
            }
          }
        }
        if (!last && result.length > 0) return result;
      }
      return result;
    };

    // Base .nc-target-popover rule caps max-height <= 164px (clears FOE_BACK_SLOTS at 1280x720)
    const basePopoverMatch = /(?:^|\})\s*\.nc-target-popover\s*\{([^}]*)\}/.exec(css);
    expect(basePopoverMatch, 'Missing base .nc-target-popover rule in styles.css').not.toBeNull();
    const baseMaxH = /max-height:\s*(\d+)px/.exec(basePopoverMatch![1]!);
    expect(baseMaxH, 'Missing base max-height on .nc-target-popover').not.toBeNull();
    expect(Number(baseMaxH![1])).toBeLessThanOrEqual(164);

    // Focus-visible outline for keyboard scrolling accessibility
    expect(css).toMatch(/\.nc-target-popover:focus-visible\s*\{[^}]*outline:/);

    // Coach strip overlap suppression when target inspector is open
    expect(css).toMatch(
      /\.nc-hud--target-open\s+\.nc-coach-strip--battle\s*\{[^}]*visibility:\s*hidden/,
    );

    // 1280x720 (@media max-height: 780px): max-height <= 164px
    const block780 = extractMediaBody(/@media\s*\(\s*max-height:\s*780px\s*\)/);
    const mh780 = /\.nc-target-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(block780);
    expect(mh780, 'Missing <=780px max-height cap for .nc-target-popover').not.toBeNull();
    expect(Number(mh780![1])).toBeLessThanOrEqual(164);

    // 1024x640 (@media max-height: 680px): max-height <= 122px
    const block680 = extractMediaBody(/@media\s*\(\s*max-height:\s*680px\s*\)/, true);
    const mh680 = /\.nc-target-popover\s*\{[^}]*max-height:\s*(\d+)px/.exec(block680);
    expect(mh680, 'Missing <=680px max-height cap for .nc-target-popover').not.toBeNull();
    expect(Number(mh680![1])).toBeLessThanOrEqual(122);

    // Compact <=1120px button alignment
    const block1120 = extractMediaBody(
      /@media\s*\(\s*max-width:\s*1120px\s*\)\s*,\s*\(\s*max-height:\s*680px\s*\)/,
    );
    expect(block1120).toMatch(/\.nc-target-inspect-btn\s*\{[^}]*min-height:\s*22px/);

    // Narrow viewport (@media max-width: 960px): folds back to left: 0 so right edge never clips
    const block960 = extractMediaBody(/@media\s*\(\s*max-width:\s*960px\s*\)/, true);
    expect(block960).toMatch(/\.nc-target-popover[^{]*\{[^}]*left:\s*0/);
    expect(block960).toMatch(/\.nc-target-popover[^{]*\{[^}]*bottom:\s*calc\(\s*100%\s*\+\s*8px\s*\)/);
    expect(block960).toMatch(/\.nc-target-popover[^{]*\{[^}]*width:\s*min\(\s*368px\s*,\s*100%\s*\)/);

    // Zero pure black/white hex across all target inspector rules in styles.css
    const targetCssMatches = css.match(/\.nc-target-[^{]+\{[^}]*\}/g) ?? [];
    expect(targetCssMatches.length).toBeGreaterThanOrEqual(4);
    for (const block of targetCssMatches) {
      expect(block.toLowerCase()).not.toContain('#ffffff');
      expect(block.toLowerCase()).not.toContain('#000000');
    }

    // hud.ts must NOT apply inline positioning/width/height styles to targetInspectBtn or targetPopover
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const btn = dom.host.findByClass('nc-target-inspect-btn')!;
      const pop = dom.host.findByClass('nc-target-popover')!;
      for (const prop of ['position', 'left', 'bottom', 'width', 'maxHeight', 'minHeight', 'padding']) {
        expect(pop.getRawStyle(prop), `targetPopover must not set inline style.${prop}`).toBeUndefined();
        expect(btn.getRawStyle(prop), `targetInspectBtn must not set inline style.${prop}`).toBeUndefined();
      }
    } finally {
      hud.destroy();
    }
  });

  it('[P1-2 & P1-3] bridges hover dead-zone with cancellable 160ms grace timer, supports keyboard focus on targetPopover, and keeps pinned popover open when clicking [Tab] target cycle button', () => {
    dom = installFakeDom();
    const onCycleTarget = vi.fn();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget,
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vmBoss = makeRichBattleVm();
      hud.update(vmBoss);

      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const cycleBtn = dom.host.findByClass('nc-battle-action-btn--target')!;
      const bindingBar = dom.host.findByClass('nc-binding-bar')!;

      // Popover must be keyboard-focusable for scrolling & focusout lifecycle
      expect(targetPop.tabIndex).toBe(0);

      // 1. Hover grace timer bridges crossing intermediate elements into targetPopover
      vi.useFakeTimers();
      targetBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(false);

      // Cursor leaves button across bindingBar dead-zone -> still open during grace period
      targetBtn.dispatch('mouseout', { relatedTarget: bindingBar });
      vi.advanceTimersByTime(100);
      expect(targetPop.hidden).toBe(false);

      // Cursor enters targetPopover before 160ms -> cancels close timer and stays open indefinitely
      targetPop.dispatch('mouseover');
      vi.advanceTimersByTime(400);
      expect(targetPop.hidden).toBe(false);

      // Leaving targetPopover without returning closes cleanly once 160ms elapses
      targetPop.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(100);
      expect(targetPop.hidden).toBe(false);
      vi.advanceTimersByTime(60);
      expect(targetPop.hidden).toBe(true);
      vi.useRealTimers();

      // 2. Keyboard focusin -> tabbing into targetPopover stays open -> focusout outside closes
      targetBtn.dispatch('focusin');
      expect(targetPop.hidden).toBe(false);
      targetBtn.dispatch('focusout', { relatedTarget: targetPop });
      expect(targetPop.hidden).toBe(false);
      targetPop.dispatch('focusout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(true);

      // 3. [P1-3] Pinning popover then dispatching mousedown + click on [Tab] cycle targetBtn keeps popover open & refreshes live
      targetBtn.click();
      expect(targetPop.hidden).toBe(false);

      dom.dispatchDocMouseDown(cycleBtn);
      expect(targetPop.hidden).toBe(false);
      cycleBtn.click();
      expect(onCycleTarget).toHaveBeenCalledTimes(1);
      expect(targetPop.hidden).toBe(false);

      const backFoe = vmBoss.battle!.foes[1]!;
      hud.update({
        ...vmBoss,
        battle: {
          ...vmBoss.battle!,
          selectedTargetName: backFoe.name,
          selectedTargetRow: backFoe.row,
          binding: {
            ...vmBoss.battle!.binding!,
            targetInstanceId: backFoe.instanceId,
            targetSpeciesId: backFoe.speciesId,
            targetName: backFoe.name,
          },
        },
      });
      expect(targetPop.hidden).toBe(false);
      expect(targetPop.textContent).toContain('简印兽');
    } finally {
      hud.destroy();
    }
  });

  it('[P2-1] guards sparse/malformed affixes and non-array phaseThresholdsBp, enforces mutual exclusion with partyAffixPopover & relicPopover, and blocks/closes during battleHudAlpha < 1', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeRichBattleVm();
      const malformedVm: UiViewModel = {
        ...baseVm,
        party: [
          {
            ...baseVm.party[0]!,
            affixes: [
              { id: 'afx_party_1', name: '青铜锋刃', summary: '首回合攻击提高', polarity: 'positive' },
            ],
          },
          ...baseVm.party.slice(1),
        ],
        relics: [
          {
            id: 'rel_lantern_test',
            name: '残灯玉扣',
            category: 'combat',
            upside: '每战首次出招增伤 15%',
            downside: '承受反震 2 点气血',
            charges: null,
            active: true,
          },
        ],
        battle: {
          ...baseVm.battle!,
          foes: [
            {
              ...baseVm.battle!.foes[0]!,
              affixes: [
                null,
                {
                  id: 'afx_malformed',
                  name: '残缺词条',
                  summary: undefined,
                  polarity: 'bogus_polarity',
                },
              ] as unknown as UnitView['affixes'],
            },
            baseVm.battle!.foes[1]!,
          ],
          bossStage: {
            ...baseVm.battle!.bossStage!,
            phaseThresholdsBp: 'not-an-array' as unknown as readonly number[],
          },
        },
      };

      hud.update(malformedVm);
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const partyAffixPop = dom.host.findByClass('nc-party-affix-popover')!;
      const relicPop = dom.host.findByClass('nc-relic-popover')!;

      // 1. Malformed affixes & non-array phaseThresholdsBp render safely with whitelisted polarity
      expect(() => targetBtn.click()).not.toThrow();
      expect(targetPop.hidden).toBe(false);
      expect(targetPop.textContent).toContain('残缺词条');
      const affixRow = targetPop.findByClass('nc-target-pop-affix-row')!;
      expect(affixRow).not.toBeNull();
      expect(affixRow.className).toContain('nc-party-affix-pop-row--tradeoff');
      expect(affixRow.className).not.toContain('bogus_polarity');

      // 2. Mutual exclusion with partyAffixPopover (both directions)
      const firstPartySlot = dom.host.findByClass('nc-party-slot-wrap')!;
      firstPartySlot.dispatch('mouseover');
      expect(partyAffixPop.hidden).toBe(false);
      expect(targetPop.hidden).toBe(true);

      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(partyAffixPop.hidden).toBe(true);

      // 3. Mutual exclusion with relicPopover (both directions)
      const relicBtn = dom.host.findByClass('nc-relic-slot')!;
      relicBtn.click();
      expect(relicPop.hidden).toBe(false);
      expect(targetPop.hidden).toBe(true);

      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(relicPop.hidden).toBe(true);

      // 4. battleHudAlpha < 1 entrance fade auto-closes open popover and blocks opening
      hud.update(malformedVm, { isPreview: false, battleHudAlpha: 0.4 });
      expect(targetPop.hidden).toBe(true);
      targetBtn.click();
      expect(targetPop.hidden).toBe(true);
      targetBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(true);
    } finally {
      hud.destroy();
    }
  });

  it('[P1-2] separates targetInspectorHovered vs targetInspectorFocused so hover leave never closes keyboard focus, focusout never closes active hover, and leaving both closes cleanly', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeRichBattleVm());
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;

      vi.useFakeTimers();

      // (a) Keyboard-focused popover stays open when pointer hovers and then leaves past 160ms grace timer
      targetBtn.dispatch('focusin');
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('true');

      targetBtn.dispatch('mouseover');
      targetBtn.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(200);
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('true');

      // Leaving keyboard focus after pointer already left closes cleanly
      targetBtn.dispatch('focusout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');

      // (b) Actively hovered popover stays open when keyboard focusin + focusout occurs
      targetBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(false);
      targetBtn.dispatch('focusin');
      targetBtn.dispatch('focusout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('true');

      // Leaving hover too closes cleanly after 160ms grace timer
      targetBtn.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(160);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');

      // (c) Race safety: mouseout schedules close timer, focusout happens mid-grace -> timer still finishes and closes cleanly
      targetBtn.dispatch('mouseover');
      targetBtn.dispatch('focusin');
      targetBtn.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(80);
      targetBtn.dispatch('focusout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(false);
      vi.advanceTimersByTime(80);
      expect(targetPop.hidden).toBe(true);

      // (d) Race safety: mouseout schedules close timer, focusin occurs mid-grace -> cancels hover timer & clears stale hover so later focusout closes cleanly
      targetBtn.dispatch('mouseover');
      targetBtn.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(80);
      targetBtn.dispatch('focusin');
      vi.advanceTimersByTime(200);
      expect(targetPop.hidden).toBe(false);
      targetBtn.dispatch('focusout', { relatedTarget: dom.body });
      expect(targetPop.hidden).toBe(true);

      // (e) Clicking to unpin while keyboard-focused closes cleanly; Escape & mutual exclusion reset both flags
      targetBtn.dispatch('focusin');
      targetBtn.click(); // pins
      expect(targetPop.hidden).toBe(false);
      targetBtn.click(); // unpins -> must close even if focusin was active
      expect(targetPop.hidden).toBe(true);

      targetBtn.dispatch('mouseover');
      targetBtn.dispatch('focusin');
      expect(targetPop.hidden).toBe(false);
      const esc = dom.dispatchWindowKeyDown('Escape');
      expect(esc.defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
      hud.destroy();
    }
  });

  it('[P2-8] sanitizes blank/malformed target unit.name to 未知目标 and omits 转阶阈值 row when Boss is already in its final phase', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeRichBattleVm();
      const blankNameFinalPhaseVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          foes: [
            {
              ...baseVm.battle!.foes[0]!,
              name: '   ',
            },
            baseVm.battle!.foes[1]!,
          ],
          bossStage: {
            ...baseVm.battle!.bossStage!,
            phase: 3,
            maxPhases: 3,
            phaseTitle: '终潮覆坛',
            phaseThresholdsBp: [6500, 3000],
          },
        },
      };

      hud.update(blankNameFinalPhaseVm);
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;

      targetBtn.click();
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe('未知目标');
      expect(targetPop.textContent).toContain('P3/3');
      expect(targetPop.findByClass('nc-target-pop-boss-threshold')).toBeNull();
      expect(targetPop.textContent).not.toContain('转阶阈值');

      // Undefined / non-string unit.name also falls back safely to 未知目标; 2-phase Boss at P2/2 also omits thresholds
      const undefinedNameP2Of2Vm: UiViewModel = {
        ...blankNameFinalPhaseVm,
        battle: {
          ...blankNameFinalPhaseVm.battle!,
          foes: [
            {
              ...blankNameFinalPhaseVm.battle!.foes[0]!,
              name: undefined as unknown as string,
            },
            blankNameFinalPhaseVm.battle!.foes[1]!,
          ],
          bossStage: {
            ...blankNameFinalPhaseVm.battle!.bossStage!,
            phase: 2,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
          },
        },
      };
      hud.update(undefinedNameP2Of2Vm);
      expect(titleEl.textContent).toBe('未知目标');
      expect(targetPop.textContent).toContain('P2/2');
      expect(targetPop.findByClass('nc-target-pop-boss-threshold')).toBeNull();
      expect(targetPop.textContent).not.toContain('转阶阈值');

      // Trimmed valid name + non-final phase (P1/2) renders trimmed title and restores 转阶阈值
      const trimmedNameP1Of2Vm: UiViewModel = {
        ...blankNameFinalPhaseVm,
        battle: {
          ...blankNameFinalPhaseVm.battle!,
          foes: [
            {
              ...blankNameFinalPhaseVm.battle!.foes[0]!,
              name: '  渊蚀兽  ',
            },
            blankNameFinalPhaseVm.battle!.foes[1]!,
          ],
          bossStage: {
            ...blankNameFinalPhaseVm.battle!.bossStage!,
            phase: 1,
            maxPhases: 2,
            phaseThresholdsBp: [5000],
          },
        },
      };
      hud.update(trimmedNameP1Of2Vm);
      expect(titleEl.textContent).toBe('渊蚀兽');
      expect(targetPop.findByClass('nc-target-pop-boss-threshold')?.textContent).toBe('转阶阈值：50%');

      // Audit 5640f7dd P2: 3-phase Boss in P2/3 must slice off already-crossed P1->P2 threshold (show only 30%, NOT 65% / 30%)
      const boss3PhaseP1Vm: UiViewModel = {
        ...trimmedNameP1Of2Vm,
        battle: {
          ...trimmedNameP1Of2Vm.battle!,
          bossStage: {
            ...trimmedNameP1Of2Vm.battle!.bossStage!,
            phase: 1,
            maxPhases: 3,
            phaseTitle: '潮起',
            phaseThresholdsBp: [6500, 3000],
          },
        },
      };
      hud.update(boss3PhaseP1Vm);
      expect(targetPop.findByClass('nc-target-pop-boss-threshold')?.textContent).toBe('转阶阈值：65% / 30%');

      const boss3PhaseP2Vm: UiViewModel = {
        ...boss3PhaseP1Vm,
        battle: {
          ...boss3PhaseP1Vm.battle!,
          bossStage: {
            ...boss3PhaseP1Vm.battle!.bossStage!,
            phase: 2,
            phaseTitle: '潮涌',
          },
        },
      };
      hud.update(boss3PhaseP2Vm);
      expect(targetPop.textContent).toContain('P2/3');
      expect(targetPop.findByClass('nc-target-pop-boss-threshold')?.textContent).toBe('转阶阈值：30%');
    } finally {
      hud.destroy();
    }
  });

  // ===========================================================================
  // [R116-Play-5][P2]: [T] 敌情 shortcut + Multi-Foe Switcher & Front-Lock Clarity
  // ===========================================================================

  it('[R116-Play-5] aligns [T] 敌情 trigger label with [I] 详解 / [H] 战报, toggles via [T] with full keyboard/modal/editable/alpha/outro safety, and enforces mutual exclusion', () => {
    dom = installFakeDom();
    const onUiSound = vi.fn();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
      onUiSound,
    });

    try {
      const hudRoot = dom.host.findByClass('nc-hud')!;
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const skillBtn = dom.host.findByClass('nc-skill-inspect-btn')!;
      const skillPop = dom.host.findByClass('nc-skill-popover')!;
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const logDrawer = dom.host.findByClass('nc-battle-log-drawer')!;

      // 1. Trigger button text aligned with [I] 详解 and [H] 战报
      expect(targetBtn.textContent).toBe('[T] 敌情');
      expect(skillBtn.textContent).toBe('[I] 详解');
      expect(logBtn.textContent).toBe('[H] 战报');
      expect(targetBtn.title).toContain('[T]');
      expect(targetBtn.getAttribute('aria-label')).toContain('[T]');
      expect(findForbiddenTerm(`${targetBtn.textContent} ${targetBtn.title}`)).toBeNull();
      expect(`${targetBtn.textContent} ${targetBtn.title}`).not.toMatch(SLANG_RE);
      expect(`${targetBtn.textContent} ${targetBtn.title}`).not.toContain('★');

      // 2. Explore phase blocks [T] completely
      const exploreVm = makeRichBattleVm({ phase: 'explore', battle: null });
      hud.update(exploreVm);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(false);
      expect(dom.dispatchWindowKeyDown('KeyT', { code: 'KeyT' }).defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(true);

      // 3. Battle phase: [t] / [T] / KeyT toggle pinned open and closed cleanly
      const battleVm = makeRichBattleVm();
      hud.update(battleVm);
      expect(targetPop.hidden).toBe(true);

      const tOpen = dom.dispatchWindowKeyDown('t');
      expect(tOpen.defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(false);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('true');
      expect(targetBtn.classList.contains('nc-btn--active')).toBe(true);
      expect(hudRoot.classList.contains('nc-hud--target-open')).toBe(true);
      expect(onUiSound).toHaveBeenCalledWith('focus');

      const tClose = dom.dispatchWindowKeyDown('T');
      expect(tClose.defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.getAttribute('aria-expanded')).toBe('false');
      expect(targetBtn.classList.contains('nc-btn--active')).toBe(false);
      expect(hudRoot.classList.contains('nc-hud--target-open')).toBe(false);

      const codeOpen = dom.dispatchWindowKeyDown('KeyT', { code: 'KeyT' });
      expect(codeOpen.defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(false);

      // Non-KeyT physical code (e.g. Dvorak KeyK sending key='t') must NOT misfire [T]
      const wrongCode = dom.dispatchWindowKeyDown('t', { code: 'KeyK' });
      expect(wrongCode.defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(false);

      // 4. Modifier keys & key repeat are ignored
      for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { repeat: true }] as const) {
        const res = dom.dispatchWindowKeyDown('t', mod);
        expect(res.defaultPrevented).toBe(false);
        expect(targetPop.hidden).toBe(false);
      }

      // 5. Connected visible editable blocks [T]; hidden/detached editables do NOT block [T]
      const liveInput = dom.createElement('input');
      dom.body.appendChild(liveInput);
      expect(dom.dispatchWindowKeyDown('t', { target: liveInput }).defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(false);
      dom.fakeDocument.activeElement = liveInput;
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(false);
      dom.fakeDocument.activeElement = null;
      liveInput.remove();

      const hiddenInput = dom.createElement('input');
      hiddenInput.hidden = true;
      dom.body.appendChild(hiddenInput);
      expect(dom.dispatchWindowKeyDown('t', { target: hiddenInput }).defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(true);
      hiddenInput.remove();

      // 6. Visible [role="dialog"] modal blocks [T]
      const modalEl = dom.createElement('div');
      modalEl.setAttribute('role', 'dialog');
      dom.body.appendChild(modalEl);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(true);
      modalEl.remove();

      // 7. Mutual exclusion when opening via [T] against skillPopover & battleLogDrawer
      skillBtn.click();
      expect(skillPop.hidden).toBe(false);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(false);
      expect(skillPop.hidden).toBe(true);

      logBtn.click();
      expect(logDrawer.hidden).toBe(false);
      expect(targetPop.hidden).toBe(true);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(false);
      expect(logDrawer.hidden).toBe(true);

      // 8. battleHudAlpha < 1 and inBattleOutro: true auto-close and block [T]; restoring alpha re-enables
      hud.update(battleVm, { isPreview: false, battleHudAlpha: 0.4 });
      expect(targetPop.hidden).toBe(true);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(false);
      expect(targetPop.hidden).toBe(true);

      hud.setBattleHudAlpha?.(1);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(true);
      expect(targetPop.hidden).toBe(false);

      hud.update(battleVm, { isPreview: false, inBattleOutro: true });
      expect(targetPop.hidden).toBe(true);
      expect(targetBtn.hidden).toBe(true);
      expect(dom.dispatchWindowKeyDown('t').defaultPrevented).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('[R116-Play-5] renders clickable multi-foe switcher tabs inside targetPopover, surfaces 1st-Tab front-lock transition for back-row snipe openers, distinguishes inspected vs locked foe, and maintains 0 steady-frame mutations', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeRichBattleVm();
      const backSnipeSkills = [
        {
          id: 'echo_bell',
          name: '檐铃震响',
          keyHint: 'J',
          skillIndex: 0,
          castable: true,
          rowTarget: 'back' as const,
          description: '越过前锋直击后排。',
        },
        ...baseVm.battle!.activeSkills!.slice(1),
      ];

      // 1. Back-row snipe opener enters 2-foe Boss battle (unlocked front target: hasExplicitTarget omitted)
      const snipeUnlockedVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          hasExplicitTarget: undefined,
          activeSkills: backSnipeSkills,
        },
      };
      hud.update(snipeUnlockedVm);

      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const switcher = targetPop.findByClass('nc-target-pop-switcher');
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs');
      const hintEl = targetPop.findByClass('nc-target-pop-switch-hint');
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      expect(switcher, 'Missing .nc-target-pop-switcher container').not.toBeNull();
      expect(tabsWrap, 'Missing .nc-target-pop-tabs container').not.toBeNull();
      expect(hintEl, 'Missing .nc-target-pop-switch-hint element').not.toBeNull();

      // Open via [T]: switcher shows 2 clickable tabs & clear auto-back-snipe + 1st-Tab front-lock cue
      dom.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      expect(switcher!.hidden).toBe(false);
      expect(tabsWrap!.getAttribute('role')).toBe('tablist');

      let tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs).toHaveLength(2);
      expect(tabs[0]!.textContent).toBe('◇ 前·渊蚀兽');
      expect(tabs[0]!.getAttribute('role')).toBe('tab');
      expect(tabs[0]!.getAttribute('aria-selected')).toBe('true');
      expect(tabs[0]!.classList.contains('nc-target-pop-tab--active')).toBe(true);
      expect(tabs[0]!.classList.contains('nc-target-pop-tab--locked')).toBe(false);
      expect(tabs[1]!.textContent).toBe('后·简印兽');
      expect(tabs[1]!.getAttribute('aria-selected')).toBe('false');
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--active')).toBe(false);
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--locked')).toBe(false);
      expect(titleEl.textContent).toBe('渊蚀兽');
      expect(targetPop.textContent).toContain('默认前排');
      expect(hintEl!.textContent).toContain('首按 [Tab] 锁前排');
      expect(hintEl!.textContent).toContain('点击页签');

      // 2. Simulate 1st [Tab] front-lock (same front targetInstanceId, hasExplicitTarget flips true!)
      //    Popover MUST visually update so players never think 1st [Tab] did nothing!
      const snipeFrontLockedBossVm: UiViewModel = {
        ...snipeUnlockedVm,
        battle: {
          ...snipeUnlockedVm.battle!,
          hasExplicitTarget: true,
        },
      };
      hud.update(snipeFrontLockedBossVm);
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe('渊蚀兽');
      expect(targetPop.textContent).toContain('◎ 已锁目标');
      expect(hintEl!.textContent).toContain('前排已锁');
      expect(hintEl!.textContent).toContain('再按 [Tab] 切护卫');

      // Non-boss 2-row battle says 切后排 on 1st-Tab front-lock
      const snipeFrontLockedNormalVm: UiViewModel = {
        ...snipeFrontLockedBossVm,
        battle: {
          ...snipeFrontLockedBossVm.battle!,
          isBoss: false,
          bossStage: undefined,
          foes: snipeFrontLockedBossVm.battle!.foes.map((f) => ({ ...f, isBoss: false })),
        },
      };
      hud.update(snipeFrontLockedNormalVm);
      expect(hintEl!.textContent).toContain('前排已锁');
      expect(hintEl!.textContent).toContain('再按 [Tab] 切后排');

      // Restore Boss front-locked VM and click back-row tab directly inside targetPopover!
      hud.update(snipeFrontLockedBossVm);
      tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      dom.dispatchDocMouseDown(tabs[1]!);
      tabs[1]!.click();

      // 3. Popover switches immediately to inspect 简印兽 while clearly marking 渊蚀兽 as the battle target
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe('简印兽');
      expect(targetPop.textContent).toContain('64/72');
      expect(targetPop.textContent).toContain('封简落印');
      expect(targetPop.textContent).toContain('仅检视');
      expect(targetPop.textContent).not.toContain('P2/3');
      expect(hintEl!.textContent).toContain('仅检视');
      expect(hintEl!.textContent).toContain('◎渊蚀兽');
      expect(hintEl!.textContent).toContain('前排');

      tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs[0]!.textContent).toBe('◎ 前·渊蚀兽');
      expect(tabs[0]!.getAttribute('aria-selected')).toBe('false');
      expect(tabs[0]!.classList.contains('nc-target-pop-tab--locked')).toBe(true);
      expect(tabs[0]!.classList.contains('nc-target-pop-tab--active')).toBe(false);
      expect(tabs[1]!.textContent).toBe('后·简印兽');
      expect(tabs[1]!.getAttribute('aria-selected')).toBe('true');
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--active')).toBe(true);
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--locked')).toBe(false);

      // Copy redline checks across inspected-override state
      expect(targetPop.textContent).not.toContain('★');
      expect(findForbiddenTerm(targetPop.textContent)).toBeNull();
      expect(targetPop.textContent).not.toMatch(SLANG_RE);
      expect(ENG_STAT_RE.test(targetPop.textContent)).toBe(false);

      // 4. Steady-frame update while inspecting overridden tab -> 0 total HUD DOM mutations!
      dom.counters.reset();
      hud.update(snipeFrontLockedBossVm);
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // Clicking already-active tab -> 0 DOM mutations!
      tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      dom.counters.reset();
      tabs[1]!.click();
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);

      // 5. Simulate 2nd [Tab] switching battle locked target to back foe -> override clears & syncs to locked back foe
      const backFoe = snipeFrontLockedBossVm.battle!.foes[1]!;
      const backLockedVm: UiViewModel = {
        ...snipeFrontLockedBossVm,
        battle: {
          ...snipeFrontLockedBossVm.battle!,
          selectedTargetName: backFoe.name,
          selectedTargetRow: backFoe.row,
          hasExplicitTarget: true,
          binding: {
            ...snipeFrontLockedBossVm.battle!.binding!,
            targetInstanceId: backFoe.instanceId,
            targetSpeciesId: backFoe.speciesId,
            targetName: backFoe.name,
            targetRow: backFoe.row,
          },
        },
      };
      hud.update(backLockedVm);
      expect(titleEl.textContent).toBe('简印兽');
      expect(targetPop.textContent).toContain('◎ 已锁目标');
      expect(hintEl!.textContent).toContain('◎ 当前锁定目标');
      tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs[1]!.textContent).toBe('◎ 后·简印兽');
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--active')).toBe(true);
      expect(tabs[1]!.classList.contains('nc-target-pop-tab--locked')).toBe(true);

      // 6. Click front tab to preview front foe, then close & reopen via [T] -> resets back to locked back foe
      tabs[0]!.click();
      expect(titleEl.textContent).toBe('渊蚀兽');
      expect(hintEl!.textContent).toContain('仅检视');
      dom.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(true);
      dom.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe('简印兽');
      expect(hintEl!.textContent).toContain('◎ 当前锁定目标');

      // 7. Hover preview -> click front tab -> pins popover so mouseout past 160ms does NOT close it
      dom.dispatchWindowKeyDown('Escape');
      expect(targetPop.hidden).toBe(true);
      vi.useFakeTimers();
      targetBtn.dispatch('mouseover');
      expect(targetPop.hidden).toBe(false);
      tabs = tabsWrap!.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      tabs[0]!.click();
      expect(titleEl.textContent).toBe('渊蚀兽');
      targetPop.dispatch('mouseout', { relatedTarget: dom.body });
      vi.advanceTimersByTime(300);
      expect(targetPop.hidden).toBe(false);
      vi.useRealTimers();

      // 8. Uncastable back-snipe skill (castable: false) must NOT show 1st-Tab front-lock hint
      const uncastableSnipeVm: UiViewModel = {
        ...snipeUnlockedVm,
        battle: {
          ...snipeUnlockedVm.battle!,
          activeSkills: [
            { ...backSnipeSkills[0]!, castable: false, blockedReason: '需充能 1' },
            ...backSnipeSkills.slice(1),
          ],
        },
      };
      hud.update(uncastableSnipeVm);
      expect(hintEl!.textContent).not.toContain('首按 [Tab] 锁前排');
      expect(hintEl!.textContent).toContain('◎ 当前锁定目标');

      // 9. When living foes drops to 1, switcher hides cleanly and popover shows sole surviving foe
      const oneFoeVm: UiViewModel = {
        ...snipeUnlockedVm,
        battle: {
          ...snipeUnlockedVm.battle!,
          livingFoeCount: 1,
          foes: [
            snipeUnlockedVm.battle!.foes[0]!,
            { ...snipeUnlockedVm.battle!.foes[1]!, hp: 0 },
          ],
        },
      };
      hud.update(oneFoeVm);
      expect(switcher!.hidden).toBe(true);
      expect(titleEl.textContent).toBe('渊蚀兽');
    } finally {
      vi.useRealTimers();
      hud.destroy();
    }
  });

  it('[R116-Play-5] enforces switcher CSS hygiene (>= 12px font, balanced braces, zero #FFF/#000), defends malformed/XSS foe tabs, and leaks 0 listeners on destroy', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Balanced braces across full styles.css
    const openBraces = (stripped.match(/\{/g) ?? []).length;
    const closeBraces = (stripped.match(/\}/g) ?? []).length;
    expect(openBraces).toBe(closeBraces);

    // Required switcher CSS selectors present with >= 12px font and zero pure black/white hex
    for (const sel of [
      '.nc-target-pop-switcher',
      '.nc-target-pop-tabs',
      '.nc-target-pop-tab',
      '.nc-target-pop-tab:focus-visible',
      '.nc-target-pop-tab--locked',
      '.nc-target-pop-tab--active',
      '.nc-target-pop-switch-hint',
      '.nc-target-pop-role-badge--locked',
      '.nc-target-pop-role-badge--inspect',
    ]) {
      expect(stripped, `Missing CSS selector ${sel}`).toContain(sel);
    }

    const switcherRules = stripped.match(/\.nc-target-pop-(?:switcher|tabs|tab|switch-hint|role-badge)[^{]*\{[^}]*\}/g) ?? [];
    expect(switcherRules.length).toBeGreaterThanOrEqual(8);
    for (const block of switcherRules) {
      expect(block.toLowerCase()).not.toContain('#ffffff');
      expect(block.toLowerCase()).not.toContain('#000000');
      expect(block.toLowerCase()).not.toMatch(/#fff\b|#000\b/);
      for (const fm of block.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
        expect(Number.parseFloat(fm[1]!)).toBeGreaterThanOrEqual(12);
      }
    }

    // Malformed foes (null entry, blank name, empty instanceId, XSS payload) + zero listener leaks
    dom = installFakeDom();
    const docBefore = dom.docListeners.length;
    const winBefore = dom.winListeners.length;
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const baseVm = makeRichBattleVm();
    const xssName = '<script>alert(1)</script>';
    const hostileVm: UiViewModel = {
      ...baseVm,
      battle: {
        ...baseVm.battle!,
        foes: [
          null as unknown as UnitView,
          { ...baseVm.battle!.foes[0]!, instanceId: '', name: '   ' },
          { ...baseVm.battle!.foes[1]!, instanceId: '', name: xssName },
        ],
        binding: {
          ...baseVm.battle!.binding!,
          targetInstanceId: '',
          targetName: '',
        },
        selectedTargetName: '',
      },
    };

    hud.update(hostileVm);
    const targetPop = dom.host.findByClass('nc-target-popover')!;
    const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
    const titleEl = targetPop.findByClass('nc-target-pop-title')!;

    const installedDom = dom;
    expect(() => installedDom.dispatchWindowKeyDown('t')).not.toThrow();
    expect(targetPop.hidden).toBe(false);
    const tabs = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
    expect(tabs).toHaveLength(2);
    expect(tabs[0]!.textContent).toContain('未知目标');
    expect(tabs[1]!.textContent).toContain(xssName);

    // Clicking the empty-instanceId second tab still switches cleanly via fallback key
    expect(() => tabs[1]!.click()).not.toThrow();
    expect(titleEl.textContent).toBe(xssName);

    hud.destroy();
    expect(dom.docListeners.length).toBe(docBefore);
    expect(dom.winListeners.length).toBe(winBefore);
    expect(targetPop.listeners.length).toBe(0);
    expect(tabsWrap.listeners.length).toBe(0);
  });

  it('[R116-Play-5 Hardening] handles tab clicks without global HTMLElement (including child Text-node target), preserves pin on real-browser synchronous blur->focusout, and clears switcher tabs on close', () => {
    dom = installFakeDom();
    const origHtmlElement = (globalThis as Record<string, unknown>).HTMLElement;
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      hud.update(makeRichBattleVm());
      const targetBtn = dom.host.findByClass('nc-target-inspect-btn')!;
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const switcher = targetPop.findByClass('nc-target-pop-switcher')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;

      // 1. Real-browser synchronous blur() -> focusout(relatedTarget: null) on trigger button click MUST stay pinned open
      targetBtn.blur = () => {
        targetBtn.dispatch('focusout', { target: targetBtn, relatedTarget: null });
      };
      targetBtn.click();
      expect(targetPop.hidden, 'targetInspectBtn click with synchronous blur->focusout MUST stay open').toBe(false);
      expect(titleEl.textContent).toBe('渊蚀兽');

      // 2. Delete globalThis.HTMLElement (pure Node/cross-realm environment) and click a child Text-like node inside tab 2
      (globalThis as Record<string, unknown>).HTMLElement = undefined;
      const tabs = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabs).toHaveLength(2);
      const fakeTextNode = { nodeType: 3, parentNode: tabs[1] };
      tabsWrap.dispatch('click', { target: fakeTextNode });
      expect(targetPop.hidden).toBe(false);
      expect(titleEl.textContent).toBe(makeRichBattleVm().battle!.foes[1]!.name);

      // 3. Closing target popover via Escape clears switcher & tab children (no stale detached nodes)
      dom.dispatchWindowKeyDown('Escape');
      expect(targetPop.hidden).toBe(true);
      expect(switcher.hidden).toBe(true);
      expect(tabsWrap.children.length).toBe(0);
    } finally {
      (globalThis as Record<string, unknown>).HTMLElement = origHtmlElement;
      hud.destroy();
    }
  });

  it('[RedTeam af5a498c P1 #1 & P2 #2/#3/#4] pointer tab click blurs instead of trapping Space/Enter focus, keyboard tab activation retains focus, [T]/[H] respect open mixer in detached/Shadow DOM, back-snipe cue respects cooldownRemaining/blockedReason, and locked target sig tracks foe index', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const baseVm = makeRichBattleVm();
      hud.update(baseVm);
      const targetPop = dom.host.findByClass('nc-target-popover')!;
      const tabsWrap = targetPop.findByClass('nc-target-pop-tabs')!;
      const titleEl = targetPop.findByClass('nc-target-pop-title')!;
      const switchHint = targetPop.findByClass('nc-target-pop-switch-hint')!;
      const mixerBtn = dom.host.findByClass('nc-audio-mixer-toggle')!;
      const mixerCloseBtn = dom.host.findByClass('nc-audio-mixer-close')!;
      const logDrawer = dom.host.findByClass('nc-battle-log-drawer')!;

      // 1. [P1 #1] Real-browser mouse click (detail: 1) focuses tabBtn on mousedown before click:
      //    must blur (NOT focusSafe(nextActiveTab)) so Space/Enter cast [J] instead of being swallowed!
      const localDom = dom;
      dom.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      const tabsInitial = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(tabsInitial).toHaveLength(2);
      const docRec = globalThis.document as unknown as { activeElement: unknown };
      const elemProto = Object.getPrototypeOf(Object.getPrototypeOf(tabsInitial[0]!)) as {
        focus: (this: unknown) => void;
      };
      const origProtoFocus = elemProto.focus;
      let blurredOldTab = false;
      elemProto.focus = function (this: unknown): void {
        docRec.activeElement = this;
      };
      try {
        tabsInitial[1]!.blur = () => {
          blurredOldTab = true;
          if (docRec.activeElement === tabsInitial[1]) {
            docRec.activeElement = localDom.body;
          }
        };
        docRec.activeElement = tabsInitial[1];
        tabsWrap.dispatch('click', { target: tabsInitial[1], detail: 1 });
        const tabsAfterPointer = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
        expect(titleEl.textContent).toBe(baseVm.battle!.foes[1]!.name);
        expect(
          tabsAfterPointer.some((tab) => docRec.activeElement === tab),
          'pointer tab click (detail=1) MUST NOT trap focus on any tab button',
        ).toBe(false);
        expect(blurredOldTab).toBe(true);

        // Keyboard activation (detail: 0) with focus in tabs MUST retain focus on newly active tab
        const tabsBeforeKey = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
        docRec.activeElement = tabsBeforeKey[0];
        tabsWrap.dispatch('click', { target: tabsBeforeKey[0], detail: 0 });
        const tabsAfterKey = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
        expect(
          tabsAfterKey[0]!.classList.contains('nc-target-pop-tab--active'),
        ).toBe(true);
        expect(
          docRec.activeElement === tabsAfterKey[0],
          'keyboard tab activation (detail=0) must keep focus on active tab',
        ).toBe(true);
      } finally {
        elemProto.focus = origProtoFocus;
        docRec.activeElement = localDom.body;
      }
      dom.dispatchWindowKeyDown('Escape');
      expect(targetPop.hidden).toBe(true);

      // 2. [P2 #2] Detached / Shadow-DOM mount (document.querySelectorAll returns []) with mixer open + focus on non-editable mixer button:
      //    [T] and [H] MUST NOT open while mixerOpen === true!
      const origQsa = globalThis.document.querySelectorAll;
      (globalThis.document as unknown as { querySelectorAll: () => readonly unknown[] }).querySelectorAll =
        () => [];
      try {
        mixerBtn.click();
        docRec.activeElement = mixerCloseBtn;
        const tWhileMixer = dom.dispatchWindowKeyDown('t');
        expect(tWhileMixer.defaultPrevented, '[T] must be blocked while mixerOpen in detached/Shadow DOM').toBe(false);
        expect(targetPop.hidden, '[T] must not open targetPopover while mixerOpen').toBe(true);
        const hWhileMixer = dom.dispatchWindowKeyDown('h');
        expect(hWhileMixer.defaultPrevented, '[H] must be blocked while mixerOpen in detached/Shadow DOM').toBe(false);
        expect(logDrawer.hidden, '[H] must not open battleLogDrawer while mixerOpen').toBe(true);
        mixerCloseBtn.click();
      } finally {
        globalThis.document.querySelectorAll = origQsa;
        docRec.activeElement = localDom.body;
      }

      // 3. [P2 #3] Back-snipe skill with omitted castable but cooldownRemaining > 0 or non-empty blockedReason must NOT show 默认前排 / snipe hint
      const backCooldownVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          hasExplicitTarget: false,
          activeSkills: [
            {
              id: 'sk_back_cd',
              skillIndex: 0,
              keyHint: 'J',
              name: '远袭',
              rowTarget: 'back',
              cooldownRemaining: 2,
              description: '冷却中',
            },
          ],
        },
      };
      hud.update(backCooldownVm);
      dom.dispatchWindowKeyDown('t');
      expect(targetPop.hidden).toBe(false);
      expect(
        switchHint.classList.contains('nc-target-pop-switch-hint--snipe'),
        'cooldownRemaining > 0 without explicit castable:false must NOT trigger back-snipe hint',
      ).toBe(false);
      expect(targetPop.textContent).not.toContain('默认前排');

      const backBlockedReasonVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          hasExplicitTarget: false,
          activeSkills: [
            {
              id: 'sk_back_blk',
              skillIndex: 0,
              keyHint: 'J',
              name: '远袭',
              rowTarget: 'back',
              blockedReason: '需充能 1',
              description: '充能不足',
            },
          ],
        },
      };
      hud.update(backBlockedReasonVm);
      expect(
        switchHint.classList.contains('nc-target-pop-switch-hint--snipe'),
        'non-empty blockedReason without explicit castable:false must NOT trigger back-snipe hint',
      ).toBe(false);
      expect(targetPop.textContent).not.toContain('默认前排');

      // 4. [P2 #4] Locked target moving between two same-name/same-row/empty-instanceId foes MUST reset inspectedTargetOverrideKey
      const dupFoe0: UnitView = {
        ...baseVm.battle!.foes[0]!,
        instanceId: '',
        name: '同影蚀兽',
        row: 'front',
        hp: 40,
      };
      const dupFoe1: UnitView = {
        ...baseVm.battle!.foes[0]!,
        instanceId: '',
        name: '同影蚀兽',
        row: 'front',
        hp: 35,
      };
      const dupFoe2: UnitView = {
        ...baseVm.battle!.foes[1]!,
        instanceId: '',
        name: '后排哨兽',
        row: 'back',
        hp: 28,
      };
      hud.update({
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          hasExplicitTarget: true,
          foes: [dupFoe0, dupFoe1, dupFoe2],
          binding: {
            ...baseVm.battle!.binding!,
            targetInstanceId: '',
            targetName: '',
          },
          selectedTargetName: '',
        },
      });
      const dupTabs = tabsWrap.findAll((el) => el.classList.contains('nc-target-pop-tab'));
      expect(dupTabs).toHaveLength(3);
      // Inspect 3rd foe (后排哨兽) via tab click
      tabsWrap.dispatch('click', { target: dupTabs[2], detail: 1 });
      expect(titleEl.textContent).toBe('后排哨兽');
      // Now foe[0] dies -> lock advances to foe[1] (same empty instanceId, same name, same front row, different array index!)
      hud.update({
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          hasExplicitTarget: true,
          foes: [{ ...dupFoe0, hp: 0 }, dupFoe1, dupFoe2],
          binding: {
            ...baseVm.battle!.binding!,
            targetInstanceId: '',
            targetName: '',
          },
          selectedTargetName: '',
        },
      });
      expect(
        titleEl.textContent,
        'locked target advancing across same-name/row empty-instanceId foes must reset override back to locked foe',
      ).toBe('同影蚀兽');
    } finally {
      hud.destroy();
    }
  });
});
