import { afterEach, describe, expect, it, vi } from 'vitest';
import { mapBattleEventToSfx } from '../src/audio/synth';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { BattleVfxDirector } from '../src/render/vfx';
import {
  createRun,
  step,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import {
  projectRunStateToViewModel,
  projectSimBattleEvents,
} from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BattleEventView,
  BattleView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless Fake DOM Harness (strict textContent-only)
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public isConnected = true;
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

function hasToken(className: string, token: string): boolean {
  return className.split(/\s+/).filter(Boolean).includes(token);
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
  public readonly style: Record<string, string> = {};
  private _className = '';
  private _hidden = false;
  private _disabled = false;
  private _title = '';
  private _text = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get parentElement(): FakeElement | null {
    return this.parentNode instanceof FakeElement ? this.parentNode : null;
  }

  public get className(): string {
    return this._className;
  }
  public set className(v: string) {
    this._className = v;
  }

  public get hidden(): boolean {
    return this._hidden;
  }
  public set hidden(v: boolean) {
    this._hidden = Boolean(v);
  }

  public get disabled(): boolean {
    return this._disabled;
  }
  public set disabled(v: boolean) {
    this._disabled = Boolean(v);
  }

  public get title(): string {
    return this._title;
  }
  public set title(v: string) {
    this._title = v;
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }
  public set textContent(v: string) {
    this._text = v;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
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
    this.attributes.set(name, String(value));
    if (name === 'id') this.id = String(value);
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(type: string, listener: (event: unknown) => void, capture = false): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public contains(other: FakeNode | null): boolean {
    let cur: FakeNode | null = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public click(): void {
    const ev = {
      type: 'click',
      target: this,
      currentTarget: this,
      preventDefault() {},
      stopPropagation() {},
    };
    for (const entry of [...this.listeners]) {
      if (entry.type === 'click') {
        entry.listener(ev);
      }
    }
  }

  public focus(): void {}

  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? createNoopCanvasCtx() : null;
  }

  public findAll(pred: (el: FakeElement) => boolean, out: FakeElement[] = []): FakeElement[] {
    if (pred(this)) out.push(this);
    for (const child of this.children) {
      child.findAll(pred, out);
    }
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => hasToken(el.className, token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
    this.type = 'submit';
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

  const docListeners: ListenerEntry[] = [];
  const winListeners: ListenerEntry[] = [];
  const body = new FakeElement('body');
  const host = new FakeElement('div');
  body.appendChild(host);

  const fakeDocument = {
    activeElement: null as FakeElement | null,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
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
    querySelectorAll(): FakeElement[] {
      return [];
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
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'document', {
    value: fakeDocument,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'window', {
    value: fakeWindow,
    configurable: true,
    writable: true,
  });

  return {
    body,
    host,
    restore() {
      for (const k of GLOBAL_KEYS) {
        const desc = prev.get(k);
        if (desc) Object.defineProperty(globalThis, k, desc);
        else Reflect.deleteProperty(globalThis, k);
      }
    },
  };
}

function enterFirstBattle(seed = 20261213): RunState {
  let state: RunState = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
  });
  for (let i = 0; i < 24; i += 1) {
    if (state.phase === 'battle') break;
    const dirs = ['up', 'right', 'down', 'left'] as const;
    const next = step(state, { type: 'move', dir: dirs[i % dirs.length]! }, CONTENT_PACK);
    state = next;
  }
  if (state.phase !== 'battle' || state.battle === null) {
    // Deterministic fallback: walk directly toward first unresolved encounter
    let cur = createRun(20261128, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: 'corrode_moss' },
        { speciesId: 'ember_candle' },
      ],
      content: CONTENT_PACK,
    });
    for (let i = 0; i < 6; i += 1) {
      if (cur.phase === 'battle') break;
      cur = step(cur, { type: 'move', dir: i < 5 ? 'up' : 'right' }, CONTENT_PACK);
    }
    return cur;
  }
  return state;
}

function makeBattleVm(overrides?: {
  readonly phase?: UiViewModel['phase'];
  readonly turn?: number;
  readonly recentEvents?: readonly BattleEventView[];
  readonly foeIdPrefix?: string;
  readonly battle?: BattleView | null;
}): UiViewModel {
  const base = createPreviewViewModelSource('battle').getSnapshot();
  const baseBattle = base.battle!;
  const prefix = overrides?.foeIdPrefix ?? 'foe';
  const foes = baseBattle.foes.map((f, idx) => ({
    ...f,
    instanceId: `${prefix}_${idx + 1}`,
  }));
  const battle: BattleView = {
    ...baseBattle,
    turn: overrides?.turn ?? 1,
    foes,
    binding: baseBattle.binding
      ? {
          ...baseBattle.binding,
          targetInstanceId: foes[0]?.instanceId ?? baseBattle.binding.targetInstanceId,
        }
      : null,
    recentEvents: overrides?.recentEvents ?? [],
  };
  return {
    ...base,
    phase: overrides?.phase ?? 'battle',
    battle: overrides && 'battle' in overrides ? (overrides.battle ?? null) : battle,
  };
}

function assertCleanPlayerCopy(text: string | null | undefined, label: string): void {
  expect(typeof text, `${label}: expected string`).toBe('string');
  const s = text ?? '';
  expect(s.length, `${label}: expected non-empty`).toBeGreaterThan(0);
  expect(s, `${label}: must not contain NaN`).not.toContain('NaN');
  expect(s, `${label}: must not contain banned star glyph`).not.toContain('\u2605');
  expect(findForbiddenTerm(s), `${label}: forbidden term in "${s}"`).toBeNull();
}

// =============================================================================
// [R120-Play-4a] Ambush Opener Grouping (`开场遭追袭` vs `第 1 回合`)
// =============================================================================

describe('[R120-Play-4a] Ambush Opener Grouping (turn=0 -> 开场遭追袭)', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('tags enemy-initiated encounter_triggered opener events with turn=0 while keeping player-initiated & boss intro on turn=1', () => {
    const base = enterFirstBattle(20261128);
    expect(base.phase).toBe('battle');
    expect(base.battle).not.toBeNull();
    const ally = base.party.members[0]!;
    const foe = base.battle!.enemies[0]!;

    const ambushEvents: readonly SimEvent[] = [
      {
        type: 'encounter_triggered',
        encounterId: base.battle!.encounterId,
        speciesId: foe.speciesId,
        tier: 'common',
        initiatedBy: 'enemy',
      },
      { type: 'phase_changed', from: 'explore', to: 'battle' },
      {
        type: 'attack_resolved',
        actorUid: foe.uid,
        targetUid: ally.uid,
        skillId: 'basic_strike',
        damage: 7,
        blockedByShield: 0,
        relation: 'neutral',
        isCrit: false,
      },
      {
        type: 'status_applied',
        targetUid: ally.uid,
        statusId: 'corrode',
        stacks: 1,
      },
    ];

    const ambushVm = projectRunStateToViewModel(
      { ...base, tick: 12, battle: { ...base.battle!, turn: 1 }, lastEvents: ambushEvents },
      { content: CONTENT_PACK },
    );
    expect(ambushVm.battle!.recentEvents.length).toBeGreaterThanOrEqual(2);
    for (const ev of ambushVm.battle!.recentEvents) {
      expect(ev.turn, `Ambush opener event "${ev.label}" must be tagged turn=0`).toBe(0);
    }

    // Player-initiated battle opener events remain turn=1
    const playerInitEvents: readonly SimEvent[] = [
      {
        type: 'encounter_triggered',
        encounterId: base.battle!.encounterId,
        speciesId: foe.speciesId,
        tier: 'common',
        initiatedBy: 'player',
      },
      { type: 'phase_changed', from: 'explore', to: 'battle' },
      {
        type: 'status_applied',
        targetUid: foe.uid,
        statusId: 'corrode',
        stacks: 1,
      },
    ];
    const playerVm = projectRunStateToViewModel(
      { ...base, tick: 13, battle: { ...base.battle!, turn: 1 }, lastEvents: playerInitEvents },
      { content: CONTENT_PACK },
    );
    expect(playerVm.battle!.recentEvents.length).toBeGreaterThanOrEqual(1);
    for (const ev of playerVm.battle!.recentEvents) {
      expect(ev.turn, `Player-initiated opener event "${ev.label}" must stay turn=1`).toBe(1);
    }

    // Boss intro without enemy ambush stays turn=1
    const bossIntroEvents: readonly SimEvent[] = [
      {
        type: 'boss_appeared',
        encounterId: base.battle!.encounterId,
        speciesId: foe.speciesId,
        floor: base.floor,
      },
      { type: 'phase_changed', from: 'explore', to: 'battle' },
    ];
    const bossVm = projectRunStateToViewModel(
      { ...base, tick: 14, battle: { ...base.battle!, turn: 1 }, lastEvents: bossIntroEvents },
      { content: CONTENT_PACK },
    );
    const introEv = bossVm.battle!.recentEvents.find((e) => e.kind === 'boss_intro');
    expect(introEv?.turn).toBe(1);
  });

  it('renders turn=0 group header as 开场遭追袭 (dataset.turn="0") below 第 1 回合 in [H] battle log drawer', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const base = enterFirstBattle(20261128);
      const tankyBattle = {
        ...base.battle!,
        turn: 1,
        enemies: base.battle!.enemies.map((e) => ({
          ...e,
          hp: Math.max(e.hp, 260),
          maxHp: Math.max(e.maxHp, 260),
        })),
      };
      const ally = base.party.members[0]!;
      const foe = tankyBattle.enemies[0]!;

      const ambushState: RunState = {
        ...base,
        tick: 20,
        battle: tankyBattle,
        lastEvents: [
          {
            type: 'encounter_triggered',
            encounterId: tankyBattle.encounterId,
            speciesId: foe.speciesId,
            tier: 'common',
            initiatedBy: 'enemy',
          },
          { type: 'phase_changed', from: 'explore', to: 'battle' },
          {
            type: 'attack_resolved',
            actorUid: foe.uid,
            targetUid: ally.uid,
            skillId: 'basic_strike',
            damage: 6,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
        ],
      };

      const vmAmbush = projectRunStateToViewModel(ambushState, { content: CONTENT_PACK });
      hud.update(vmAmbush);

      // Now execute Turn 1 via real sim step()
      const afterT1 = step(ambushState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      expect(afterT1.phase).toBe('battle');
      expect(afterT1.battle!.turn).toBe(2);
      const vmT1 = projectRunStateToViewModel(afterT1, { content: CONTENT_PACK });
      hud.update(vmT1);

      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.hidden).toBe(false);

      const groups = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(groups.map((g) => g.dataset.turn)).toEqual(['1', '0']);

      const headers = drawer
        .findAll((el) => hasToken(el.className, 'nc-battle-log-turn'))
        .map((el) => el.textContent);
      expect(headers).toEqual(['第 1 回合', '开场遭追袭']);
      assertCleanPlayerCopy(drawer.textContent, 'ambush battle log drawer');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [R120-Play-4b] Resisted Hit Badge (`▼ 受阻`) & Damage Unit Clarity (`造成 N 伤`)
// =============================================================================

describe('[R120-Play-4b] Resisted Hit Badge (▼ 受阻) & Explicit 伤 Unit in Battle Log', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('renders ▼ 受阻 (not ▼ 阻抑) for disadvantage hits and normalizes hit/crit labels to explicit 伤 units while preserving compact liveAdapter VFX labels', () => {
    // 1. liveAdapter keeps compact BattleEventView.label for canvas VFX
    const base = enterFirstBattle(20261128);
    const ally = base.party.members[0]!;
    const foe = base.battle!.enemies[0]!;
    const projected = projectSimBattleEvents(
      [
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 2,
          blockedByShield: 0,
          relation: 'disadvantage',
          isCrit: false,
        },
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 14,
          blockedByShield: 6,
          relation: 'neutral',
          isCrit: false,
        },
        {
          type: 'attack_resolved',
          actorUid: ally.uid,
          targetUid: foe.uid,
          skillId: 'basic_strike',
          damage: 29,
          blockedByShield: 4,
          relation: 'advantage',
          isCrit: true,
        },
      ],
      40,
      base.party.members,
      2,
    );
    expect(projected[0]?.label).toBe('命中 2');
    expect(projected[1]?.label).toBe('命中 14（破盾 6）');
    expect(projected[2]?.label).toBe('暴击 29（破盾 4）');

    // 2. HUD battle log renders ▼ 受阻 and explicit 造成 N 伤 / 暴击 N 伤
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });

    try {
      const vmBase = makeBattleVm({ turn: 1 });
      const allyId = vmBase.battle!.allies[0]!.instanceId;
      const foeId = vmBase.battle!.foes[0]!.instanceId;
      const events: readonly BattleEventView[] = [
        {
          id: 'r120_resisted',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 2,
          effectiveness: 'disadvantage',
          label: '命中 2',
          turn: 1,
        },
        {
          id: 'r120_break_hit',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 20,
          effectiveness: 'neutral',
          label: '命中 14（破盾 6）',
          turn: 1,
        },
        {
          id: 'r120_fallback_hit',
          kind: 'hit',
          sourceId: allyId,
          targetId: foeId,
          value: 9,
          effectiveness: 'neutral',
          label: '',
          turn: 1,
        },
        {
          id: 'r120_crit_plain',
          kind: 'crit',
          sourceId: allyId,
          targetId: foeId,
          value: 34,
          effectiveness: 'neutral',
          label: '暴击 34',
          turn: 1,
        },
        {
          id: 'r120_crit_break',
          kind: 'crit',
          sourceId: allyId,
          targetId: foeId,
          value: 30,
          effectiveness: 'advantage',
          label: '暴击 26（破盾 4）',
          turn: 1,
        },
        {
          id: 'r120_crit_fallback',
          kind: 'crit',
          sourceId: allyId,
          targetId: foeId,
          value: 15,
          effectiveness: 'neutral',
          label: '',
          turn: 1,
        },
        {
          id: 'r120_already_unit',
          kind: 'crit',
          sourceId: allyId,
          targetId: foeId,
          value: 22,
          effectiveness: 'neutral',
          label: '暴击 22 伤',
          turn: 1,
        },
      ];

      hud.update(makeBattleVm({ turn: 1, recentEvents: events }));
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();

      const badges = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-badge'));
      const badgeTags = badges.map((b) => b.textContent);
      expect(badgeTags).toContain('▼ 受阻');
      expect(badgeTags).not.toContain('▼ 阻抑');
      const resistedBadge = badges.find((b) => b.textContent === '▼ 受阻');
      expect(resistedBadge?.className).toContain('nc-battle-log-badge--disadvantage');

      const texts = drawer
        .findAll((el) => hasToken(el.className, 'nc-battle-log-text'))
        .map((el) => el.textContent);
      expect(texts.some((t) => t.endsWith('：造成 2 伤'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：造成 14 伤（破盾 6）'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：造成 9 伤'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：暴击 34 伤'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：暴击 26 伤（破盾 4）'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：暴击 15 伤'))).toBe(true);
      expect(texts.some((t) => t.endsWith('：暴击 22 伤'))).toBe(true);
      expect(texts.some((t) => t.includes('伤 伤'))).toBe(false);
      assertCleanPlayerCopy(drawer.textContent, 'R120-Play-4b battle log drawer');
    } finally {
      hud.destroy();
    }
  });
});

// =============================================================================
// [R120-Play-5] Combat Telemetry: Ally Faint & Pact Enrage Clarity
// =============================================================================

describe('[R120-Play-5] Ally Faint Announcements & Enrage Stack/Buff Clarity', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('projects unit_fainted into BattleEventView (kind="faint"), renders distinct ally/enemy faint badges in [H] drawer, and keeps VFX/SFX exhaustive and silent', () => {
    const base = enterFirstBattle(20261128);
    const ally = base.party.members[0]!;
    const foe = base.battle!.enemies[0]!;

    const faintState: RunState = {
      ...base,
      tick: 61,
      party: {
        ...base.party,
        members: [{ ...ally, hp: 0, shield: 0 }, ...base.party.members.slice(1)],
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: [{ ...foe, hp: 0, shield: 0 }, ...base.battle!.enemies.slice(1)],
      },
      lastEvents: [
        { type: 'unit_fainted', uid: ally.uid, side: 'player' },
        { type: 'unit_fainted', uid: foe.uid, side: 'enemy' },
      ],
    };

    const vm = projectRunStateToViewModel(faintState, { content: CONTENT_PACK });
    const faintEvents = vm.battle!.recentEvents.filter((e) => e.kind === 'faint');
    expect(faintEvents).toHaveLength(2);
    expect(faintEvents[0]!.targetId).toBe(ally.uid);
    expect(faintEvents[0]!.label).toContain('退场');
    expect(faintEvents[0]!.turn).toBe(1);
    expect(faintEvents[1]!.targetId).toBe(foe.uid);
    expect(faintEvents[1]!.label).toContain('击倒');
    expect(faintEvents[1]!.turn).toBe(1);

    // Exhaustive VFX & SFX handling: silent / no-op without throwing
    expect(mapBattleEventToSfx(faintEvents[0]!)).toBeNull();
    const vfx = new BattleVfxDirector();
    expect(() => vfx.trigger(faintEvents[0]!)).not.toThrow();
    expect(() => vfx.trigger(faintEvents[1]!)).not.toThrow();

    // HUD [H] battle log drawer renders ally faint (✕ 退场) & enemy faint (✦ 击倒)
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud.update(vm);
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();

      const badges = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-badge'));
      const badgeTags = badges.map((b) => b.textContent);
      expect(badgeTags).toContain('✕ 退场');
      expect(badgeTags).toContain('✦ 击倒');

      const texts = drawer
        .findAll((el) => hasToken(el.className, 'nc-battle-log-text'))
        .map((el) => el.textContent);
      const allyName = vm.battle!.allies[0]!.name;
      const foeName = vm.battle!.foes[0]!.name;
      expect(texts).toContain(`${allyName}：力竭退场`);
      expect(texts).toContain(`${foeName}：已被击倒`);
      assertCleanPlayerCopy(drawer.textContent, 'faint battle log drawer');
    } finally {
      hud.destroy();
    }
  });

  it('announces mid-battle ally faint in latestEventLine whisper (including killing blow cause) while preserving headline/gameover/enemy-KO priority', () => {
    const base = enterFirstBattle(20261128);
    const ally = base.party.members[0]!;
    const foe = base.battle!.enemies[0]!;
    const allyName = CONTENT_PACK.species.find((s) => s.id === ally.speciesId)!.name;

    // 1. Mid-battle ally faint caused by enemy attack -> includes allyName, skill name, damage & 力竭退场
    const killAllyState: RunState = {
      ...base,
      tick: 71,
      party: {
        ...base.party,
        members: [{ ...ally, hp: 0, shield: 0 }, ...base.party.members.slice(1)],
      },
      lastEvents: [
        {
          type: 'attack_resolved',
          actorUid: foe.uid,
          targetUid: ally.uid,
          skillId: 'basic_strike',
          damage: 24,
          blockedByShield: 0,
          relation: 'neutral',
          isCrit: false,
        },
        { type: 'unit_fainted', uid: ally.uid, side: 'player' },
        {
          type: 'heal_resolved',
          actorUid: foe.uid,
          targetUid: foe.uid,
          amount: 5,
          resultingHp: foe.hp,
        },
      ],
    };
    const killAllyVm = projectRunStateToViewModel(killAllyState, { content: CONTENT_PACK });
    assertCleanPlayerCopy(killAllyVm.latestEventLine, 'ally faint by attack');
    expect(killAllyVm.latestEventLine).toContain(allyName);
    expect(killAllyVm.latestEventLine).toContain('基础击');
    expect(killAllyVm.latestEventLine).toContain('24');
    expect(killAllyVm.latestEventLine).toContain('力竭退场');

    // 2. Mid-battle ally faint caused by corrode DoT -> announces corrode + 力竭退场
    const dotAllyState: RunState = {
      ...base,
      tick: 72,
      party: {
        ...base.party,
        members: [{ ...ally, hp: 0, shield: 0 }, ...base.party.members.slice(1)],
      },
      lastEvents: [
        {
          type: 'status_damage',
          targetUid: ally.uid,
          statusId: 'corrode',
          stacks: 2,
          damage: 6,
          blockedByShield: 0,
          remainingHp: 0,
        },
        { type: 'unit_fainted', uid: ally.uid, side: 'player' },
      ],
    };
    const dotAllyVm = projectRunStateToViewModel(dotAllyState, { content: CONTENT_PACK });
    assertCleanPlayerCopy(dotAllyVm.latestEventLine, 'ally faint by corrode');
    expect(dotAllyVm.latestEventLine).toContain(allyName);
    expect(dotAllyVm.latestEventLine).toContain('蚀渊侵蚀');
    expect(dotAllyVm.latestEventLine).toContain('力竭退场');

    // 3. Standalone ally faint without killing attack/status event -> `${prefix}${allyName} 力竭退场`
    const standaloneFaintVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 73,
        party: {
          ...base.party,
          members: [{ ...ally, hp: 0, shield: 0 }, ...base.party.members.slice(1)],
        },
        lastEvents: [{ type: 'unit_fainted', uid: ally.uid, side: 'player' }],
      },
      { content: CONTENT_PACK },
    );
    assertCleanPlayerCopy(standaloneFaintVm.latestEventLine, 'standalone ally faint');
    expect(standaloneFaintVm.latestEventLine).toBe(`#73 ${allyName} 力竭退场`);

    // 4. Headline event (pact_resolved) STILL beats ally unit_fainted
    const pactAndFaintVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 74,
        battle: { ...base.battle!, enemyEnrageStacks: 1 },
        lastEvents: [
          {
            type: 'pact_resolved',
            speciesId: foe.speciesId,
            succeeded: false,
            chanceBp: 3800,
            enraged: true,
          },
          { type: 'unit_fainted', uid: ally.uid, side: 'player' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(pactAndFaintVm.latestEventLine).toContain('结契未果');
    expect(pactAndFaintVm.latestEventLine).toContain('陷入激怒');

    // 5. Enemy unit_fainted does NOT hijack attack_resolved whisper
    const enemyFaintVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 75,
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: ally.uid,
            targetUid: foe.uid,
            skillId: 'basic_strike',
            damage: 20,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: foe.uid, side: 'enemy' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(enemyFaintVm.latestEventLine).toContain('基础击');
    expect(enemyFaintVm.latestEventLine).not.toContain('力竭退场');

    // 6. Gameover transition does NOT replace attack_resolved / gameover cause with bare ally faint
    const gameoverVm = projectRunStateToViewModel(
      {
        ...base,
        tick: 76,
        phase: 'gameover',
        battle: null,
        party: {
          ...base.party,
          members: base.party.members.map((m) => ({ ...m, hp: 0, shield: 0 })),
        },
        lastEvents: [
          {
            type: 'attack_resolved',
            actorUid: foe.uid,
            targetUid: ally.uid,
            skillId: 'basic_strike',
            damage: 30,
            blockedByShield: 0,
            relation: 'neutral',
            isCrit: false,
          },
          { type: 'unit_fainted', uid: ally.uid, side: 'player' },
          { type: 'phase_changed', from: 'battle', to: 'gameover' },
        ],
      },
      { content: CONTENT_PACK },
    );
    expect(gameoverVm.latestEventLine).toContain('基础击');
    expect(gameoverVm.latestEventLine).not.toContain('力竭退场');
  });

  it('discloses exact sim-verified enrage stack & ATK+25%/DEF+15% numbers in both pact_resolved whisper and bind_fail_rage battle log event', () => {
    const base = enterFirstBattle(20261128);
    const foe = base.battle!.enemies[0]!;

    // Stack 1 enrage
    const enrage1State: RunState = {
      ...base,
      tick: 81,
      battle: { ...base.battle!, turn: 2, enemyEnrageStacks: 1 },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: foe.speciesId,
          succeeded: false,
          chanceBp: 4200,
          enraged: true,
        },
      ],
    };
    const vm1 = projectRunStateToViewModel(enrage1State, { content: CONTENT_PACK });
    assertCleanPlayerCopy(vm1.latestEventLine, 'enrage stack 1 whisper');
    expect(vm1.latestEventLine).toContain('结契未果（42%）');
    expect(vm1.latestEventLine).toContain('陷入激怒');
    expect(vm1.latestEventLine).toContain('1层：攻+25%/防+15%');
    expect(vm1.latestEventLine).not.toContain('攻防跃升');

    const failEv1 = vm1.battle!.recentEvents.find((e) => e.kind === 'bind_fail_rage');
    expect(failEv1?.label).toBe('结契失败 · 激怒（1层：攻+25%/防+15%）');

    // Stack 2 enrage (mathematically honest per-stack copy matching compounding combat.ts)
    const enrage2State: RunState = {
      ...base,
      tick: 82,
      battle: { ...base.battle!, turn: 3, enemyEnrageStacks: 2 },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: foe.speciesId,
          succeeded: false,
          chanceBp: 3500,
          enraged: true,
        },
      ],
    };
    const vm2 = projectRunStateToViewModel(enrage2State, { content: CONTENT_PACK });
    assertCleanPlayerCopy(vm2.latestEventLine, 'enrage stack 2 whisper');
    expect(vm2.latestEventLine).toContain('陷入激怒');
    expect(vm2.latestEventLine).toContain('2层：每层攻+25%/防+15%');
    expect(vm2.latestEventLine).not.toContain('攻防跃升');

    const failEv2 = vm2.battle!.recentEvents.find((e) => e.kind === 'bind_fail_rage');
    expect(failEv2?.label).toBe('结契失败 · 激怒（2层：每层攻+25%/防+15%）');

    // Stack 0 fallback (e.g. battle counter unincremented in isolated event fixture)
    const enrage0State: RunState = {
      ...base,
      tick: 83,
      battle: { ...base.battle!, turn: 2, enemyEnrageStacks: 0 },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: foe.speciesId,
          succeeded: false,
          chanceBp: 3000,
          enraged: true,
        },
      ],
    };
    const vm0 = projectRunStateToViewModel(enrage0State, { content: CONTENT_PACK });
    assertCleanPlayerCopy(vm0.latestEventLine, 'enrage stack 0 whisper');
    expect(vm0.latestEventLine).toContain('陷入激怒（攻+25%/防+15%）');
    const failEv0 = vm0.battle!.recentEvents.find((e) => e.kind === 'bind_fail_rage');
    expect(failEv0?.label).toBe('结契失败 · 激怒（攻+25%/防+15%）');

    // Non-enraging pact failure (e.g. relic prevents first enrage) stays 挣脱封印
    const calmFailState: RunState = {
      ...base,
      tick: 84,
      battle: { ...base.battle!, turn: 4, enemyEnrageStacks: 0 },
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: foe.speciesId,
          succeeded: false,
          chanceBp: 4800,
          enraged: false,
        },
      ],
    };
    const vmCalm = projectRunStateToViewModel(calmFailState, { content: CONTENT_PACK });
    assertCleanPlayerCopy(vmCalm.latestEventLine, 'non-enraging pact failure');
    expect(vmCalm.latestEventLine).toContain('挣脱封印');
    expect(vmCalm.latestEventLine).not.toContain('激怒');
    const failEvCalm = vmCalm.battle!.recentEvents.find((e) => e.kind === 'bind_fail_rage');
    expect(failEvCalm?.label).toBe('结契失败 · 挣脱封印');

    // Render into HUD [H] battle log drawer and verify badges & concrete text
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      hud.update(vm1);
      hud.update(vm2);
      hud.update(vmCalm);
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();
      expect(drawer.textContent).toContain('结契失败 · 激怒（1层：攻+25%/防+15%）');
      expect(drawer.textContent).toContain('结契失败 · 激怒（2层：每层攻+25%/防+15%）');
      expect(drawer.textContent).toContain('结契失败 · 挣脱封印');
      expect(drawer.textContent).toContain('◇ 未成');
      assertCleanPlayerCopy(drawer.textContent, 'enrage battle log drawer');
    } finally {
      hud.destroy();
    }
  });

  it('[RedTeam 9f10c3bf P2-1 & P2-2] classifies only exact turn === 0 (or -0) as 开场遭追袭 (not fractional ±0.4) and preserves non-damage/decimal hit & crit labels without mangling', () => {
    dom = installFakeDom();
    const hud = mountHud(dom.host as unknown as HTMLElement, {
      onUseSkill: vi.fn(),
      onCycleTarget: vi.fn(),
      onAttemptPact: vi.fn(),
      onFlee: vi.fn(),
    });
    try {
      const baseState = enterFirstBattle(20261128);
      const baseVm = projectRunStateToViewModel(baseState, { content: CONTENT_PACK });
      const allyId = baseVm.battle!.allies[0]!.instanceId;
      const foeId = baseVm.battle!.foes[0]!.instanceId;

      const edgeVm: UiViewModel = {
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          turn: 1,
          recentEvents: [
            // P2-1: malformed fractional 0.4 and -0.4 MUST clamp monotonically to turn 1 (NOT 开场遭追袭!)
            {
              id: 'p2_1_pos_frac',
              kind: 'hit',
              sourceId: foeId,
              targetId: allyId,
              value: 5,
              effectiveness: 'neutral',
              label: '命中 5',
              turn: 0.4,
            },
            {
              id: 'p2_1_neg_frac',
              kind: 'hit',
              sourceId: foeId,
              targetId: allyId,
              value: 6,
              effectiveness: 'neutral',
              label: '命中 6',
              turn: -0.4,
            },
            // P2-2: non-damage counter & decimal hit/crit labels MUST NOT be mangled by unconstrained (.*)
            {
              id: 'p2_2_count',
              kind: 'hit',
              sourceId: allyId,
              targetId: foeId,
              value: 2,
              effectiveness: 'neutral',
              label: '命中 2 次',
              turn: 1,
            },
            {
              id: 'p2_2_foes',
              kind: 'hit',
              sourceId: allyId,
              targetId: foeId,
              value: 3,
              effectiveness: 'neutral',
              label: '命中 3 兽',
              turn: 1,
            },
            {
              id: 'p2_2_pct',
              kind: 'crit',
              sourceId: allyId,
              targetId: foeId,
              value: 100,
              effectiveness: 'neutral',
              label: '暴击 100%',
              turn: 1,
            },
            {
              id: 'p2_2_dec',
              kind: 'hit',
              sourceId: allyId,
              targetId: foeId,
              value: 14,
              effectiveness: 'neutral',
              label: '命中 14.5',
              turn: 1,
            },
          ],
        },
      };

      hud.update(edgeVm);
      const logBtn = dom.host.findByClass('nc-battle-log-btn')!;
      const drawer = dom.host.findByClass('nc-battle-log-drawer')!;
      logBtn.click();

      const groups = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(
        groups.map((g) => g.dataset.turn),
        'fractional ±0.4 turn MUST NOT produce dataset.turn="0" (开场遭追袭)',
      ).toEqual(['1']);
      expect(drawer.textContent).not.toContain('开场遭追袭');

      // Exact damage labels still normalize cleanly
      expect(drawer.textContent).toContain('造成 5 伤');
      expect(drawer.textContent).toContain('造成 6 伤');

      // Non-damage & decimal labels stay unmangled
      expect(drawer.textContent).toContain('命中 2 次');
      expect(drawer.textContent).not.toContain('造成 2 伤 次');
      expect(drawer.textContent).toContain('命中 3 兽');
      expect(drawer.textContent).not.toContain('造成 3 伤 兽');
      expect(drawer.textContent).toContain('暴击 100%');
      expect(drawer.textContent).not.toContain('暴击 100 伤%');
      expect(drawer.textContent).toContain('命中 14.5');
      expect(drawer.textContent).not.toContain('造成 14 伤.5');

      // Exact -0 still normalizes cleanly to literal +0 (开场遭追袭)
      hud.update({
        ...baseVm,
        battle: {
          ...baseVm.battle!,
          turn: 1,
          recentEvents: [
            {
              id: 'p2_1_neg_zero',
              kind: 'hit',
              sourceId: foeId,
              targetId: allyId,
              value: 7,
              effectiveness: 'neutral',
              label: '命中 7（破盾 3）',
              turn: -0,
            },
          ],
        },
      });
      const groupsAfterNegZero = drawer.findAll((el) => hasToken(el.className, 'nc-battle-log-group'));
      expect(groupsAfterNegZero.some((g) => g.dataset.turn === '0')).toBe(true);
      expect(drawer.textContent).toContain('开场遭追袭');
      expect(drawer.textContent).toContain('造成 7 伤（破盾 3）');
    } finally {
      hud.destroy();
    }
  });
});
