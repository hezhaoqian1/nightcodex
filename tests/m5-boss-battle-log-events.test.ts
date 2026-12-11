import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BossBattleState,
  type BossChargeState,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SimEvent,
  type SkillDef,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { BattleEventView, BattleView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Headless Fake DOM Harness (innerHTML throws to verify strict textContent XSS safety)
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
    throw new Error('innerHTML must never be accessed in HUD battle log drawer');
  }
  public set innerHTML(_v: string) {
    throw new Error('innerHTML must never be assigned in HUD battle log drawer');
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

  return {
    body,
    host,
    counters,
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
// Real Sim Boss Battle Fixture Builders
// =============================================================================

function makeUnit(
  overrides: Partial<CreatureInstance> & Pick<CreatureInstance, 'uid' | 'speciesId'>,
): CreatureInstance {
  const species = CONTENT_PACK.species.find((s) => s.id === overrides.speciesId);
  return {
    uid: overrides.uid,
    speciesId: overrides.speciesId,
    element: overrides.element ?? species?.element ?? 'earth',
    clan: overrides.clan ?? species?.clan ?? 'seal',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 4,
    hp: overrides.hp ?? 260,
    maxHp: overrides.maxHp ?? Math.max(260, overrides.hp ?? 260),
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 28,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 18,
    charge: overrides.charge ?? 2,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 20,
    skillIds: overrides.skillIds ?? species?.skillIds ?? ['basic_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
    powerScaleBp: overrides.powerScaleBp ?? 10000,
  };
}

function makeSkill(overrides: Partial<SkillDef> & Pick<SkillDef, 'id'>): SkillDef {
  return {
    name: overrides.name ?? overrides.id,
    description: overrides.description ?? overrides.id,
    element: 'earth',
    target: 'enemy_active',
    effect: 'damage',
    power: 0,
    cost: { type: 'none', amount: 0 },
    trigger: 'active',
    ...overrides,
  };
}

function withCustomSkills(extraSkills: readonly SkillDef[]): ContentPack {
  return {
    ...CONTENT_PACK,
    skills: [...CONTENT_PACK.skills, ...extraSkills],
  };
}

function makeBossState(
  bossUid: string,
  overrides: Partial<BossBattleState> = {},
): BossBattleState {
  return {
    archetypeId: overrides.archetypeId ?? 'f3_abyss',
    bossUid,
    phase: overrides.phase ?? 1,
    maxPhases: overrides.maxPhases ?? 2,
    phaseThresholdsBp: overrides.phaseThresholdsBp ?? [5000],
    turnsSinceCharge: overrides.turnsSinceCharge ?? 0,
    summonCount: overrides.summonCount ?? 0,
    charge: overrides.charge ?? null,
  };
}

function makeCharge(overrides: Partial<BossChargeState> = {}): BossChargeState {
  return {
    ultimateId: overrides.ultimateId ?? 'kiln_inferno',
    element: overrides.element ?? 'earth',
    targetRow: overrides.targetRow ?? 'all',
    basePower: overrides.basePower ?? 160,
    pierceShield: overrides.pierceShield ?? true,
    remainingTurns: overrides.remainingTurns ?? 2,
    totalTurns: overrides.totalTurns ?? 2,
    interruptKinds: overrides.interruptKinds ?? ['counter_element', 'min_weakness', 'charge_lock'],
    interruptMinWeakness: overrides.interruptMinWeakness ?? 2,
    backlashDamageBp: overrides.backlashDamageBp ?? 1000,
    backlashWeakness: overrides.backlashWeakness ?? 2,
    backlashVulnerable: overrides.backlashVulnerable ?? 2,
  };
}

function makeBossBattleRun(opts: {
  readonly party: readonly CreatureInstance[];
  readonly enemies: readonly CreatureInstance[];
  readonly bossState: BossBattleState;
  readonly encounterId?: string;
  readonly turn?: number;
  readonly floor?: number;
  readonly content?: ContentPack;
}): RunState {
  const pack = opts.content ?? CONTENT_PACK;
  const base = createRun(20261211, {
    starterParty: [{ speciesId: 'seal_stele' }],
    content: pack,
    maxFloors: 5,
  });
  const firstLiving = opts.enemies.find((e) => e.hp > 0) ?? opts.enemies[0] ?? null;
  return {
    ...base,
    floor: opts.floor ?? 3,
    phase: 'battle',
    party: {
      ...base.party,
      members: opts.party,
      activeIndex: 0,
    },
    battle: {
      encounterId: opts.encounterId ?? 'enc_f3_boss_abyss',
      isBoss: true,
      turn: opts.turn ?? 1,
      enemies: opts.enemies,
      enemyIntents: [],
      enemyEnrageStacks: 0,
      enemyShieldBroken: false,
      enemyAdvantageHits: 0,
      skillCooldowns: {},
      pactAttempts: 0,
      maxPactAttempts: 3,
      pactTargetUid: firstLiving?.uid ?? null,
      pactFactors: {
        weakness: firstLiving?.weakness ?? 0,
        sameClanCount: 0,
        hostility: 20,
        chanceBp: 2500,
        breakdown: {
          baseBp: 3000,
          weaknessBp: 0,
          sameClanBp: 0,
          hostilityPenaltyBp: 500,
        },
        bondCondition: null,
        conditionMet: true,
      },
      awaitingAction: 'player',
      bossState: opts.bossState,
    },
  };
}

const SLANG_RE = /(?:普攻|掉血|集火|面板|构筑|破防|大招|真伤|吃满|遗物池)/;
const ENG_STAT_RE = /\b(?:HP|ATK|DEF|SPD)\b/;

// =============================================================================
// M5-C Slice C3-B: Real Boss Battle Log Milestone Projection Tests
// =============================================================================

describe('M5-C Slice C3-B — [H] Battle Log Real Boss Milestone Projection', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('projects real F3 Abyss charge_started, shield_break interrupt, phase_changed, and summoned into combatLogEvents + HUD badges with 0 recentEvents VFX/SFX leakage', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const lightPoke = makeSkill({
      id: 'test_c3b_light_poke',
      name: '轻探试招',
      element: 'wood',
      power: 20,
      effects: [{ kind: 'damage', power: 20 }],
    });
    const shieldBreaker = makeSkill({
      id: 'test_c3b_shield_breaker',
      name: '碎盾重凿',
      element: 'earth',
      power: 45,
      effects: [{ kind: 'damage', power: 45 }],
    });
    const phasePusher = makeSkill({
      id: 'test_c3b_phase_pusher',
      name: '裂渊重斩',
      element: 'earth',
      power: 260,
      effects: [{ kind: 'damage', power: 260 }],
    });
    const bossWait = makeSkill({
      id: 'test_c3b_boss_wait',
      name: '镇渊凝气',
      element: 'water',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const pack = withCustomSkills([lightPoke, shieldBreaker, phasePusher, bossWait]);

    const ally = makeUnit({
      uid: 'ally_c3b_1',
      speciesId: 'seal_stele',
      element: 'earth',
      hp: 360,
      maxHp: 360,
      atk: 32,
      spd: 24,
      skillIds: [lightPoke.id, shieldBreaker.id, phasePusher.id],
    });
    const boss = makeUnit({
      uid: 'boss_c3b_abyss',
      speciesId: 'corrode_abyss',
      element: 'water',
      hp: 260,
      maxHp: 260,
      shield: 0,
      def: 6,
      spd: 8,
      skillIds: [bossWait.id],
    });

    try {
      // Turn 1: light poke keeps boss above 50% HP; end-of-Turn-1 triggers real boss_charge_started (firstChargeTurn=1)
      const turn1Run = makeBossBattleRun({
        party: [ally],
        enemies: [boss],
        bossState: makeBossState(boss.uid, {
          archetypeId: 'f3_abyss',
          phase: 1,
          phaseThresholdsBp: [5000],
        }),
        turn: 1,
        content: pack,
      });

      const afterT1 = step(turn1Run, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterT1.phase).toBe('battle');
      expect(afterT1.battle!.turn).toBe(2);
      const chargeStartSimEv = afterT1.lastEvents.find((e) => e.type === 'boss_charge_started');
      expect(chargeStartSimEv, 'Expected real boss_charge_started on Turn 1 end').toBeDefined();

      const vmT1 = projectRunStateToViewModel(afterT1, { content: pack });
      expect(vmT1.battle).not.toBeNull();
      // Zero VFX/SFX side effects: recentEvents MUST NOT carry boss_intro for charge_started
      expect(vmT1.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      expect(vmT1.battle!.recentEvents.some((e) => e.label.includes('蓄力'))).toBe(false);

      // combatLogEvents MUST contain boss_charge_started at exact turn=1
      expect(Array.isArray(vmT1.battle!.combatLogEvents)).toBe(true);
      const chargeLogEv = vmT1.battle!.combatLogEvents!.find((e) => e.label.includes('蓄力'));
      expect(chargeLogEv).toBeDefined();
      expect(chargeLogEv!.kind).toBe('boss_intro');
      expect(chargeLogEv!.targetId).toBe(boss.uid);
      expect(chargeLogEv!.turn).toBe(1);
      expect(chargeLogEv!.label).toContain('2 回合后释放');
      expect(chargeLogEv!.label).toContain('护盾 +46');
      hud.update(vmT1);

      // Turn 2: shieldBreaker breaks boss's 46 shield -> triggers real boss_charge_interrupted (reason='shield_break') while staying in Phase 1
      const afterT2 = step(afterT1, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
      expect(afterT2.phase).toBe('battle');
      expect(afterT2.battle!.turn).toBe(3);
      expect(afterT2.battle!.bossState!.phase).toBe(1);
      const interruptSimEv = afterT2.lastEvents.find(
        (e): e is Extract<SimEvent, { readonly type: 'boss_charge_interrupted' }> =>
          e.type === 'boss_charge_interrupted',
      );
      expect(interruptSimEv, 'Expected real boss_charge_interrupted via shield_break on Turn 2').toBeDefined();
      expect(interruptSimEv?.reason).toBe('shield_break');

      const vmT2 = projectRunStateToViewModel(afterT2, { content: pack });
      // Zero VFX/SFX side effects in recentEvents
      expect(vmT2.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      expect(vmT2.battle!.recentEvents.some((e) => e.label.includes('打断'))).toBe(false);

      // combatLogEvents has shield_break BEFORE boss_charge_interrupted (true event order), both turn=2
      const logT2 = vmT2.battle!.combatLogEvents!;
      expect(Array.isArray(logT2)).toBe(true);
      const shieldBreakIdx = logT2.findIndex((e) => e.kind === 'shield_break');
      const interruptIdx = logT2.findIndex((e) => e.label.includes('打断蓄力'));
      expect(shieldBreakIdx).toBeGreaterThanOrEqual(0);
      expect(interruptIdx).toBeGreaterThan(shieldBreakIdx);
      expect(logT2[interruptIdx]!.kind).toBe('boss_intro');
      expect(logT2[interruptIdx]!.targetId).toBe(boss.uid);
      expect(logT2[interruptIdx]!.turn).toBe(2);
      expect(logT2[interruptIdx]!.label).toContain('破盾');
      expect(interruptSimEv!.selfDamage).toBeGreaterThan(0);
      expect(logT2[interruptIdx]!.label).toContain(`反噬 -${interruptSimEv!.selfDamage}`);
      hud.update(vmT2);

      // Turn 3: phasePusher crosses 50% HP threshold -> triggers real boss_phase_changed + boss_summoned (corrode_silt)
      const afterT3 = step(afterT2, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, pack);
      expect(afterT3.phase).toBe('battle');
      expect(afterT3.battle!.turn).toBe(4);
      const phaseSimEv = afterT3.lastEvents.find((e) => e.type === 'boss_phase_changed');
      const summonSimEv = afterT3.lastEvents.find((e) => e.type === 'boss_summoned');
      expect(phaseSimEv, 'Expected real boss_phase_changed on Turn 3').toBeDefined();
      expect(summonSimEv, 'Expected real boss_summoned on Turn 3').toBeDefined();

      const vmT3 = projectRunStateToViewModel(afterT3, { content: pack });
      // Zero VFX/SFX side effects in recentEvents
      expect(vmT3.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      expect(vmT3.battle!.recentEvents.some((e) => e.label.includes('转阶') || e.label.includes('召唤'))).toBe(false);

      // combatLogEvents has boss_phase_changed BEFORE boss_summoned (true event order), both turn=3
      const logT3 = vmT3.battle!.combatLogEvents!;
      expect(Array.isArray(logT3)).toBe(true);
      const phaseLogIdx = logT3.findIndex((e) => e.label.includes('转阶'));
      const summonLogIdx = logT3.findIndex((e) => e.label.includes('召唤护卫'));
      expect(phaseLogIdx).toBeGreaterThanOrEqual(0);
      expect(summonLogIdx).toBeGreaterThan(phaseLogIdx);
      expect(logT3[phaseLogIdx]!.turn).toBe(3);
      expect(logT3[phaseLogIdx]!.targetId).toBe(boss.uid);
      expect(logT3[phaseLogIdx]!.label).toContain('二阶');
      expect(logT3[phaseLogIdx]!.label).toContain('护盾 +84');
      expect(logT3[summonLogIdx]!.turn).toBe(3);
      expect(logT3[summonLogIdx]!.sourceId).toBe(boss.uid);
      expect(logT3[summonLogIdx]!.label).toContain('淤蚀兽');
      hud.update(vmT3);

      // Open [H] 战报 drawer and verify rendered turns, semantic badges, clean actor text & copy redlines
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const turnHeaders = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-turn'))
        .map((el) => el.textContent);
      expect(turnHeaders).toEqual(['第 3 回合', '第 2 回合', '第 1 回合']);

      const badges = drawer.findAll((el) => el.classList.contains('nc-battle-log-badge'));
      const badgeTags = badges.map((b) => b.textContent);
      const badgeClasses = badges.map((b) => b.className);
      expect(badgeTags).toContain('✦ 打断');
      expect(badgeTags).toContain('◆ 转阶');
      expect(badgeTags).toContain('◆ 唤卫');
      expect(badgeTags).toContain('◆ 蓄力');
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--interrupt'))).toBe(true);
      expect(badgeClasses.some((c) => c.includes('nc-battle-log-badge--phase'))).toBe(true);

      const texts = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-text'))
        .map((el) => el.textContent);
      expect(texts.some((t) => t.startsWith('渊蚀兽：首领蓄力（2 回合后释放'))).toBe(true);
      expect(texts.some((t) => t.startsWith('渊蚀兽：打断蓄力（破盾'))).toBe(true);
      expect(texts.some((t) => t.startsWith('渊蚀兽：进入二阶（转阶 · 护盾 +84'))).toBe(true);
      expect(texts.some((t) => t === '渊蚀兽：召唤护卫「淤蚀兽」')).toBe(true);
      // No empty prefix (`：...`) or duplicated boss name (`渊蚀兽：渊蚀兽`)
      for (const line of texts) {
        expect(line.startsWith('：'), `Unexpected empty actor prefix: ${line}`).toBe(false);
        expect(line).not.toContain('渊蚀兽：渊蚀兽');
      }

      const fullText = drawer.textContent;
      expect(fullText).not.toContain('★');
      expect(fullText).not.toContain('⚠');
      expect(fullText).not.toContain('NaN');
      expect(findForbiddenTerm(fullText)).toBeNull();
      expect(fullText).not.toMatch(SLANG_RE);
      expect(ENG_STAT_RE.test(fullText)).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('projects real F3 Kiln charge_lock interrupt, element_shifted, and ultimate_unleashed into combatLogEvents + HUD with 0 recentEvents leakage', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    const lockSkill = makeSkill({
      id: 'test_c3b_lock_strike',
      name: '截脉封能',
      element: 'earth',
      power: 15,
      effects: [
        { kind: 'damage', power: 15 },
        { kind: 'apply_status', statusId: 'charge_lock', stacks: 2, target: 'target' },
      ],
    });
    const heavyPush = makeSkill({
      id: 'test_c3b_kiln_push',
      name: '碎窑重击',
      element: 'wood',
      power: 280,
      effects: [{ kind: 'damage', power: 280 }],
    });
    const guardWait = makeSkill({
      id: 'test_c3b_guard_wait',
      name: '固守凝盾',
      element: 'water',
      target: 'self',
      effect: 'shield',
      power: 40,
      effects: [{ kind: 'shield', power: 40 }],
    });
    const bossWait = makeSkill({
      id: 'test_c3b_kiln_wait',
      name: '古窑蓄气',
      element: 'earth',
      target: 'self',
      effect: 'heal',
      power: 0,
      effects: [{ kind: 'gain_charge', amount: 1 }],
    });
    const pack = withCustomSkills([lockSkill, heavyPush, guardWait, bossWait]);

    try {
      // 2A: Real charge_lock interrupt on charging f3_kiln -> 打断蓄力（封能 · 反噬 -...）
      const allyA = makeUnit({
        uid: 'ally_c3b_kiln',
        speciesId: 'seal_stele',
        element: 'earth',
        hp: 400,
        maxHp: 400,
        atk: 30,
        spd: 26,
        skillIds: [lockSkill.id, heavyPush.id, guardWait.id],
      });
      const kilnA = makeUnit({
        uid: 'boss_c3b_kiln',
        speciesId: 'ember_kiln',
        element: 'earth',
        hp: 260,
        maxHp: 260,
        shield: 0,
        def: 6,
        spd: 8,
        skillIds: [bossWait.id],
      });
      const runInterrupt = makeBossBattleRun({
        party: [allyA],
        enemies: [kilnA],
        encounterId: 'enc_f3_boss_kiln',
        bossState: makeBossState(kilnA.uid, {
          archetypeId: 'f3_kiln',
          phase: 1,
          phaseThresholdsBp: [5000],
          charge: makeCharge({
            ultimateId: 'kiln_inferno',
            element: 'earth',
            remainingTurns: 2,
            interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
          }),
        }),
        turn: 2,
        content: pack,
      });

      const afterLock = step(runInterrupt, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
      expect(afterLock.phase).toBe('battle');
      expect(afterLock.battle!.turn).toBe(3);
      const lockEv = afterLock.lastEvents.find(
        (e): e is Extract<SimEvent, { readonly type: 'boss_charge_interrupted' }> =>
          e.type === 'boss_charge_interrupted',
      );
      expect(lockEv).toBeDefined();
      expect(lockEv?.reason).toBe('charge_lock');

      const vmLock = projectRunStateToViewModel(afterLock, { content: pack });
      expect(vmLock.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      const lockLog = vmLock.battle!.combatLogEvents!.find((e) => e.label.includes('打断蓄力'));
      expect(lockLog).toBeDefined();
      expect(lockLog!.turn).toBe(2);
      expect(lockLog!.label).toContain('封能');
      hud.update(vmLock);

      // 2B: Push f3_kiln below 50% HP -> real boss_phase_changed + boss_element_shifted (earth -> fire)
      const afterShift = step(afterLock, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, pack);
      expect(afterShift.phase).toBe('battle');
      expect(afterShift.battle!.turn).toBe(4);
      expect(afterShift.lastEvents.some((e) => e.type === 'boss_phase_changed')).toBe(true);
      expect(afterShift.lastEvents.some((e) => e.type === 'boss_element_shifted')).toBe(true);

      const vmShift = projectRunStateToViewModel(afterShift, { content: pack });
      expect(vmShift.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      const shiftLog = vmShift.battle!.combatLogEvents!;
      const phaseIdx = shiftLog.findIndex((e) => e.label.includes('转阶'));
      const elementShiftIdx = shiftLog.findIndex((e) => e.label.includes('移相'));
      expect(phaseIdx).toBeGreaterThanOrEqual(0);
      expect(elementShiftIdx).toBeGreaterThan(phaseIdx);
      expect(shiftLog[elementShiftIdx]!.turn).toBe(3);
      expect(shiftLog[elementShiftIdx]!.targetId).toBe(kilnA.uid);
      expect(shiftLog[elementShiftIdx]!.label).toBe('移相切换为「火行」');
      hud.update(vmShift);

      // 2C: Remaining turns === 1 + non-interrupting guard -> real boss_ultimate_unleashed
      const readyUltimateRun: RunState = {
        ...afterShift,
        battle: {
          ...afterShift.battle!,
          bossState: {
            ...afterShift.battle!.bossState!,
            charge: makeCharge({
              ultimateId: 'kiln_inferno',
              element: 'fire',
              basePower: 80,
              remainingTurns: 1,
              totalTurns: 2,
              interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
            }),
          },
        },
      };
      const afterUlt = step(readyUltimateRun, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, pack);
      expect(afterUlt.phase).toBe('battle');
      expect(afterUlt.lastEvents.some((e) => e.type === 'boss_ultimate_unleashed')).toBe(true);

      const vmUlt = projectRunStateToViewModel(afterUlt, { content: pack });
      expect(vmUlt.battle!.recentEvents.some((e) => e.kind === 'boss_intro')).toBe(false);
      const ultLog = vmUlt.battle!.combatLogEvents!.find((e) => e.label.includes('释放首领绝技'));
      expect(ultLog).toBeDefined();
      expect(ultLog!.sourceId).toBe(kilnA.uid);
      expect(ultLog!.turn).toBe(4);
      expect(ultLog!.label).toBe('释放首领绝技「窑烬焚坛」');
      hud.update(vmUlt);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const badgeTags = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-badge'))
        .map((el) => el.textContent);
      expect(badgeTags).toContain('✦ 打断');
      expect(badgeTags).toContain('◆ 转阶');
      expect(badgeTags).toContain('◆ 移相');
      expect(badgeTags).toContain('◆ 首领');

      const texts = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-text'))
        .map((el) => el.textContent);
      expect(texts.some((t) => t.startsWith('窑烬兽：打断蓄力（封能'))).toBe(true);
      expect(texts.some((t) => t === '窑烬兽：移相切换为「火行」')).toBe(true);
      expect(texts.some((t) => t === '窑烬兽：释放首领绝技「窑烬焚坛」')).toBe(true);

      const fullText = drawer.textContent;
      expect(fullText).not.toContain('★');
      expect(fullText).not.toContain('⚠');
      expect(fullText).not.toContain('NaN');
      expect(findForbiddenTerm(fullText)).toBeNull();
      expect(fullText).not.toMatch(SLANG_RE);
      expect(ENG_STAT_RE.test(fullText)).toBe(false);
    } finally {
      hud.destroy();
    }
  });

  it('omits combatLogEvents on normal battles (0 overhead), safely sanitizes NaN/malformed boss events, and renders combatLogEvents XSS strictly via textContent', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      // 1. Normal non-Boss battle: combatLogEvents is omitted (undefined), HUD falls back to recentEvents
      let normalState = createRun(20261128, {
        starterParty: [
          { speciesId: 'echo_eaves' },
          { speciesId: 'corrode_moss' },
          { speciesId: 'ember_candle' },
        ],
        content: CONTENT_PACK,
      });
      for (let i = 0; i < 6; i += 1) {
        if (normalState.phase === 'battle') break;
        normalState = step(normalState, { type: 'move', dir: i < 5 ? 'up' : 'right' }, CONTENT_PACK);
      }
      expect(normalState.phase).toBe('battle');
      expect(normalState.battle!.isBoss).toBe(false);

      // Ensure enemy survives Turn 1 so the battle remains active and combatLogEvents omission is asserted unconditionally
      const tankyNormalState: RunState = {
        ...normalState,
        battle: {
          ...normalState.battle!,
          enemies: normalState.battle!.enemies.map((enemy) => ({
            ...enemy,
            hp: Math.max(enemy.hp, 260),
            maxHp: Math.max(enemy.maxHp, 260),
          })),
        },
      };

      const afterNormalT1 = step(tankyNormalState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterNormalT1.phase).toBe('battle');
      const normalVm = projectRunStateToViewModel(afterNormalT1, { content: CONTENT_PACK });
      expect(normalVm.battle!.combatLogEvents).toBeUndefined();
      hud.update(normalVm);

      // 2. Malformed / NaN numeric fields in boss milestone SimEvents never produce NaN or empty prefixes
      const bossUnit = makeUnit({
        uid: 'boss_nan_guard',
        speciesId: 'corrode_abyss',
        element: 'water',
      });
      const malformedBossRun = makeBossBattleRun({
        party: [makeUnit({ uid: 'ally_nan_guard', speciesId: 'seal_stele' })],
        enemies: [bossUnit],
        bossState: makeBossState(bossUnit.uid),
        turn: 3,
      });
      const malformedEvents: readonly SimEvent[] = [
        {
          type: 'boss_charge_interrupted',
          bossUid: bossUnit.uid,
          ultimateId: 'unknown_ult',
          reason: 'shield_break',
          selfDamage: Number.NaN,
          weaknessApplied: Number.NaN,
          vulnerableApplied: Number.NaN,
        },
        {
          type: 'boss_phase_changed',
          bossUid: bossUnit.uid,
          archetypeId: 'f3_abyss',
          fromPhase: 1,
          toPhase: 2,
          shieldGained: Number.POSITIVE_INFINITY,
          spdDelta: Number.NaN,
        },
        {
          type: 'boss_charge_started',
          bossUid: '',
          ultimateId: 'abyss_deluge',
          element: 'water',
          remainingTurns: Number.NaN,
          shieldGained: -10,
          interruptKinds: ['shield_break'],
        },
        {
          type: 'boss_summoned',
          bossUid: '',
          summonedUid: 'add_1',
          speciesId: 'nonexistent_species_id',
          row: 'back',
          scaleBp: Number.NaN,
        },
        {
          type: 'boss_ultimate_unleashed',
          bossUid: bossUnit.uid,
          ultimateId: 'nonexistent_ult_id',
          element: 'water',
          totalDamage: Number.NaN,
          targetsHit: 1,
        },
      ];
      const malformedState: RunState = {
        ...malformedBossRun,
        tick: 99,
        lastEvents: malformedEvents,
      };
      const vmMalformed = projectRunStateToViewModel(malformedState, { content: CONTENT_PACK });
      expect(vmMalformed.battle!.recentEvents).toEqual([]);
      expect(vmMalformed.battle!.combatLogEvents!.length).toBe(5);
      for (const ev of vmMalformed.battle!.combatLogEvents!) {
        expect(ev.label).not.toContain('NaN');
        expect(ev.label).not.toContain('Infinity');
        expect(ev.turn).toBe(2);
      }

      // 3. XSS payload in combatLogEvents rendered strictly via textContent (FakeElement.innerHTML throws)
      const xssPayload = '<img src=x onerror=alert(1)>';
      const xssBattle: BattleView = {
        ...vmMalformed.battle!,
        turn: 4,
        combatLogEvents: [
          ...vmMalformed.battle!.combatLogEvents!,
          {
            id: 'xss_boss_log_1',
            kind: 'boss_intro',
            sourceId: null,
            targetId: bossUnit.uid,
            value: null,
            effectiveness: null,
            label: `打断蓄力 ${xssPayload}`,
            turn: 4,
          } satisfies BattleEventView,
        ],
      };
      const xssVm: UiViewModel = { ...vmMalformed, battle: xssBattle };
      hud.update(xssVm);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);
      expect(drawer.textContent).toContain(xssPayload);
      expect(drawer.textContent).not.toContain('NaN');
      expect(drawer.textContent).not.toContain('Infinity');

      const lines = drawer
        .findAll((el) => el.classList.contains('nc-battle-log-text'))
        .map((el) => el.textContent);
      for (const line of lines) {
        expect(line.startsWith('：'), `Unexpected empty actor prefix: ${line}`).toBe(false);
      }

      // Steady-frame identical BattleView ref incurs 0 DOM mutations
      dom.counters.reset();
      hud.update(xssVm);
      expect(dom.counters.total, dom.counters.ops.join(', ')).toBe(0);
    } finally {
      hud.destroy();
    }
  });
});
