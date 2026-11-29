import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  findWeaknessBenchAlly,
  resolveExploreOnboardingHint,
  unitHasWeaknessSkill,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type ContentPack,
  type CreatureInstance,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { mountCodexModal } from '../src/ui/codexModal';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { CodexView, UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub for Overlay & Codex Copy Tests
// =============================================================================

class StubElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public title = '';
  public type = '';
  public tabIndex = 0;
  public width = 0;
  public height = 0;
  public scrollTop = 0;
  public scrollHeight = 200;
  public clientHeight = 200;
  private _textContent = '';
  public parentNode: StubElement | null = null;
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly style: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: StubElement[] = [];
  public readonly listeners: Array<{ type: string; listener: (event: unknown) => void }> = [];
  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, true);
    },
    remove: (...tokens: string[]): void => {
      for (const t of tokens) this.classList.toggle(t, false);
    },
    toggle: (token: string, force?: boolean): boolean => {
      const tokens = this.className.split(/\s+/).filter(Boolean);
      const has = tokens.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) tokens.push(token);
      if (!want && has) tokens.splice(tokens.indexOf(token), 1);
      this.className = tokens.join(' ');
      return want;
    },
    contains: (token: string): boolean => this.className.split(/\s+/).filter(Boolean).includes(token),
  };

  constructor(tagName: string) {
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
  }

  public appendChild(child: StubElement): StubElement {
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

  public replaceChildren(...nodes: StubElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
    }
    this.children.length = 0;
    for (const n of nodes) {
      this.appendChild(n);
    }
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

  public focus(): void {
    // no-op
  }

  public scrollIntoView(): void {
    // no-op
  }

  public getContext(): CanvasRenderingContext2D {
    return {
      setTransform: () => {},
      resetTransform: () => {},
      clearRect: () => {},
      save: () => {},
      restore: () => {},
      translate: () => {},
      scale: () => {},
      rotate: () => {},
      beginPath: () => {},
      closePath: () => {},
      moveTo: () => {},
      lineTo: () => {},
      arc: () => {},
      ellipse: () => {},
      quadraticCurveTo: () => {},
      bezierCurveTo: () => {},
      rect: () => {},
      roundRect: () => {},
      fill: () => {},
      stroke: () => {},
      fillRect: () => {},
      strokeRect: () => {},
      fillText: () => {},
      strokeText: () => {},
      clip: () => {},
      setLineDash: () => {},
      drawImage: () => {},
      measureText: (t: string) => ({ width: t.length * 8 }) as TextMetrics,
      createLinearGradient: () => ({ addColorStop: () => {} }) as unknown as CanvasGradient,
      createRadialGradient: () => ({ addColorStop: () => {} }) as unknown as CanvasGradient,
    } as unknown as CanvasRenderingContext2D;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public querySelectorAll(): StubElement[] {
    return [];
  }

  public findByClass(token: string): StubElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(token);
      if (hit) return hit;
    }
    return null;
  }
}

function installFakeDom(): { host: StubElement; restore: () => void } {
  const host = new StubElement('div');
  const g = globalThis as Record<string, unknown>;
  const origDocument = g.document;
  const origWindow = g.window;
  const origHtmlElement = g.HTMLElement;
  const origHtmlButtonElement = g.HTMLButtonElement;
  const origNode = g.Node;
  const fakeDoc = {
    body: host,
    activeElement: null,
    createElement: (tag: string) => new StubElement(tag),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    addEventListener: () => {},
    removeEventListener: () => {},
    localStorage: {
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    },
  };
  g.document = fakeDoc;
  g.window = fakeWin;
  g.HTMLElement = StubElement;
  g.HTMLButtonElement = StubElement;
  g.Node = StubElement;

  return {
    host,
    restore: () => {
      if (origDocument === undefined) delete g.document;
      else g.document = origDocument;
      if (origWindow === undefined) delete g.window;
      else g.window = origWindow;
      if (origHtmlElement === undefined) delete g.HTMLElement;
      else g.HTMLElement = origHtmlElement;
      if (origHtmlButtonElement === undefined) delete g.HTMLButtonElement;
      else g.HTMLButtonElement = origHtmlButtonElement;
      if (origNode === undefined) delete g.Node;
      else g.Node = origNode;
    },
  };
}

// =============================================================================
// Battle Fixture Helpers
// =============================================================================

function walkIntoFirstBattle(
  starterParty: readonly { readonly speciesId: string }[] = [
    { speciesId: 'echo_eave' },
    { speciesId: 'corrode_moss' },
    { speciesId: 'ember_candle' },
  ],
): RunState {
  let state = createRun(20261128, {
    starterParty,
    content: CONTENT_PACK,
  });
  const dirs = ['up', 'right', 'down', 'left'] as const;
  for (let i = 0; i < 40 && state.phase !== 'battle'; i += 1) {
    const dir = i < 5 ? 'up' : i < 10 ? 'right' : dirs[i % dirs.length]!;
    state = step(state, { type: 'move', dir }, CONTENT_PACK);
  }
  expect(state.phase).toBe('battle');
  expect(state.battle).not.toBeNull();
  return state;
}

function withPrimaryFoeState(
  state: RunState,
  overrides: {
    readonly hp?: number;
    readonly weakness?: number;
    readonly chanceBp?: number;
    readonly conditionMet?: boolean;
    readonly turn?: number;
    readonly activeIndex?: number;
    readonly activeCharge?: number;
  },
): { readonly state: RunState; readonly snapshot: UiViewModel } {
  const battle = state.battle!;
  const activeIndex = overrides.activeIndex ?? state.party.activeIndex;
  const members = state.party.members.map((m, idx) =>
    idx === activeIndex && overrides.activeCharge !== undefined
      ? { ...m, charge: overrides.activeCharge }
      : m,
  );
  const enemies = battle.enemies.map((e, idx) =>
    idx === 0
      ? {
          ...e,
          hp: overrides.hp ?? e.hp,
          weakness: overrides.weakness ?? e.weakness,
        }
      : e,
  );
  const nextState: RunState = {
    ...state,
    party: {
      ...state.party,
      activeIndex,
      members,
    },
    battle: {
      ...battle,
      turn: overrides.turn ?? battle.turn,
      enemies,
      pactFactors: {
        ...battle.pactFactors,
        weakness: overrides.weakness ?? battle.pactFactors.weakness,
        chanceBp: overrides.chanceBp ?? battle.pactFactors.chanceBp,
        conditionMet: overrides.conditionMet ?? battle.pactFactors.conditionMet,
      },
    },
  };
  const snapshot = projectRunStateToViewModel(nextState, { content: CONTENT_PACK });
  return { state: nextState, snapshot };
}

// =============================================================================
// Track A: Option B Pact & Onboarding UX Honesty + Battle Switch Coach
// =============================================================================

describe('Track A: Option B Pact & Onboarding UX Honesty + Battle Switch Coach', () => {
  let dom: ReturnType<typeof installFakeDom> | null = null;

  afterEach(() => {
    dom?.restore();
    dom = null;
  });

  it('unitHasWeaknessSkill detects apply_status(weakness), detonate_status(weakness), weaknessStacks, and apply_weakness accurately', () => {
    const battleState = walkIntoFirstBattle();
    const [echoEave, corrodeMoss, emberCandle] = battleState.party.members;

    expect(unitHasWeaknessSkill(corrodeMoss!, CONTENT_PACK)).toBe(true);
    expect(unitHasWeaknessSkill(emberCandle!, CONTENT_PACK)).toBe(false);
    // echo_eave has charge-2-gated echo_shatter which applies weakness
    expect(unitHasWeaknessSkill(echoEave!, CONTENT_PACK)).toBe(true);

    // Null/empty safety
    expect(unitHasWeaknessSkill(null, CONTENT_PACK)).toBe(false);
    expect(unitHasWeaknessSkill(undefined, CONTENT_PACK)).toBe(false);
    expect(unitHasWeaknessSkill({ ...emberCandle!, skillIds: [] }, CONTENT_PACK)).toBe(false);

    // Custom ContentPack verifying legacy apply_weakness, weaknessStacks, and detonate_status(bonusEffect: 'weakness')
    const legacySkills: readonly SkillDef[] = [
      {
        id: 'sk_legacy_effect',
        name: '古法破势',
        description: '施加虚弱',
        element: 'wood',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'apply_weakness',
        power: 0,
        cost: { type: 'none', amount: 0 },
      },
      {
        id: 'sk_legacy_stacks',
        name: '余波叠弱',
        description: '附加虚弱',
        element: 'metal',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        cost: { type: 'none', amount: 0 },
        weaknessStacks: 1,
      },
      {
        id: 'sk_detonate_weak',
        name: '爆蚀转弱',
        description: '引爆转虚弱',
        element: 'water',
        trigger: 'active',
        target: 'enemy_active',
        effect: 'damage',
        power: 100,
        cost: { type: 'none', amount: 0 },
        effects: [
          {
            kind: 'detonate_status',
            statusId: 'corrode',
            from: 'target',
            consumeAll: true,
            powerPerStack: 10,
            bonusEffect: 'weakness',
          },
        ],
      },
    ];
    const customPack: ContentPack = {
      ...CONTENT_PACK,
      skills: legacySkills,
    };
    const makeUnit = (skillIds: readonly string[]): CreatureInstance => ({
      ...emberCandle!,
      skillIds,
    });
    expect(unitHasWeaknessSkill(makeUnit(['sk_legacy_effect']), customPack)).toBe(true);
    expect(unitHasWeaknessSkill(makeUnit(['sk_legacy_stacks']), customPack)).toBe(true);
    expect(unitHasWeaknessSkill(makeUnit(['sk_detonate_weak']), customPack)).toBe(true);
  });

  it('does NOT trigger battle_pact / 已现破绽 when foe is damaged with weakness=0 and chancePct=26%', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const { state, snapshot } = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 18),
      weakness: 0,
      chanceBp: 2600,
      conditionMet: true,
      turn: 2,
      activeIndex: 0,
      activeCharge: 1,
    });

    const hint = resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK);
    expect(hint).not.toBeNull();
    expect(hint?.mode).toBe('battle_attack');
    expect(hint?.highlightAction).toBe('skill0');
    expect(hint?.text).not.toContain('已现破绽');
    expect(hint?.text).not.toContain('压低敌兽血量');
    expect(hint?.text).not.toContain('血量压低');
    expect(findForbiddenTerm(hint!.text)).toBeNull();
  });

  it('coaches starter team ([1] 檐鸣兽 active, [2] 苔蚀兽 bench) to press [2] and cast 冷苔润契', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const { state, snapshot } = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 16),
      weakness: 0,
      chanceBp: 2600,
      conditionMet: true,
      turn: 2,
      activeIndex: 0,
      activeCharge: 1, // echo_eave needs 2 charge for 余音震律, cannot cast weakness now
    });

    const bench = findWeaknessBenchAlly(state, snapshot, CONTENT_PACK);
    expect(bench).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '冷苔润契',
    });

    const hint = resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK);
    expect(hint?.mode).toBe('battle_attack');
    expect(hint?.highlightAction).toBe('skill0');
    expect(hint?.text).toContain('[2]');
    expect(hint?.text).toContain('苔蚀兽');
    expect(hint?.text).toContain('冷苔润契');
    expect(hint?.text).toContain('+8%');
    expect(hint?.text).not.toContain('已现破绽');
    expect(hint?.text).not.toContain('压低');
    expect(findForbiddenTerm(hint!.text)).toBeNull();

    // Also verify Turn 1 untouched foe mentions [J]/[Tab] AND switching [2] to 苔蚀兽
    const untouched = withPrimaryFoeState(base, {
      hp: foe.maxHp,
      weakness: 0,
      chanceBp: 2600,
      conditionMet: true,
      turn: 1,
      activeIndex: 0,
      activeCharge: 0,
    });
    const turn1Hint = resolveExploreOnboardingHint(
      untouched.state,
      untouched.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(turn1Hint?.mode).toBe('battle_attack');
    expect(turn1Hint?.highlightAction).toBe('skill0');
    expect(turn1Hint?.text).toContain('[J]');
    expect(turn1Hint?.text).toContain('[2]');
    expect(turn1Hint?.text).toContain('苔蚀兽');
    expect(turn1Hint?.text).toContain('冷苔润契');
    expect(turn1Hint?.text).not.toContain('血量压低');
    expect(turn1Hint?.text).not.toContain('压低敌兽血量');
    expect(findForbiddenTerm(turn1Hint!.text)).toBeNull();
  });

  it('guides casting weakness skill directly instead of switching when [2] 苔蚀兽 is already active', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const { state, snapshot } = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 12),
      weakness: 0,
      chanceBp: 2600,
      conditionMet: true,
      turn: 2,
      activeIndex: 1, // 苔蚀兽 is active
    });

    expect(findWeaknessBenchAlly(state, snapshot, CONTENT_PACK)).toBeNull();

    const hint = resolveExploreOnboardingHint(state, snapshot, 0, false, CONTENT_PACK);
    expect(hint?.mode).toBe('battle_attack');
    expect(hint?.highlightAction).toBe('skill0');
    expect(hint?.text).not.toContain('切出');
    expect(hint?.text).toContain('冷苔润契');
    expect(hint?.text).toContain('虚弱');
    expect(hint?.text).toContain('+8%');
    expect(hint?.text).toContain('[P]');
    expect(hint?.text).not.toContain('已现破绽');
    expect(findForbiddenTerm(hint!.text)).toBeNull();

    // Similarly, when [1] 檐鸣兽 reaches 2 charge, [K] 余音震律 is castable directly (no switch needed)
    const chargedEcho = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 12),
      weakness: 0,
      chanceBp: 2600,
      conditionMet: true,
      turn: 3,
      activeIndex: 0,
      activeCharge: 2,
    });
    expect(findWeaknessBenchAlly(chargedEcho.state, chargedEcho.snapshot, CONTENT_PACK)).toBeNull();
    const chargedHint = resolveExploreOnboardingHint(
      chargedEcho.state,
      chargedEcho.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(chargedHint?.mode).toBe('battle_attack');
    expect(chargedHint?.text).not.toContain('切出');
    expect(chargedHint?.text).toContain('余音震律');
  });

  it('transitions cleanly to battle_pact when weakness >= 1 or chancePct >= 40 (with conditionMet=true), and respects conditionMet=false', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;

    // Case 1: weakness >= 1 (even at full HP, e.g. after zero-damage 冷苔润契!)
    const weakened = withPrimaryFoeState(base, {
      hp: foe.maxHp,
      weakness: 2,
      chanceBp: 3800,
      conditionMet: true,
      turn: 2,
      activeIndex: 1,
    });
    const weakHint = resolveExploreOnboardingHint(
      weakened.state,
      weakened.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(weakHint?.mode).toBe('battle_pact');
    expect(weakHint?.highlightAction).toBe('pact');
    expect(findForbiddenTerm(weakHint!.text)).toBeNull();

    // Case 2: damaged foe with weakness = 0 but chancePct >= 40 and conditionMet = true
    const highChance = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 10),
      weakness: 0,
      chanceBp: 4400,
      conditionMet: true,
      turn: 2,
      activeIndex: 0,
    });
    const highChanceHint = resolveExploreOnboardingHint(
      highChance.state,
      highChance.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(highChanceHint?.mode).toBe('battle_pact');
    expect(highChanceHint?.highlightAction).toBe('pact');

    // Case 3: conditionMet = false blocks battle_pact even when weakness >= 2 and chancePct >= 50
    const blockedCond = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 20),
      weakness: 2,
      chanceBp: 5200,
      conditionMet: false,
      turn: 2,
      activeIndex: 1,
    });
    const condHint = resolveExploreOnboardingHint(
      blockedCond.state,
      blockedCond.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(condHint?.mode).toBe('battle_attack');
    expect(condHint?.highlightAction).toBe('skill0');
    expect(condHint?.text).toContain('稀有结契条件');
    expect(condHint?.text).not.toContain('压低敌兽血量');
    expect(condHint?.text).not.toContain('已现破绽');
    expect(findForbiddenTerm(condHint!.text)).toBeNull();
  });

  it('handles empty party (members: []) and fainted bench allies without crashing', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const damaged = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 12),
      weakness: 0,
      chanceBp: 2400,
      conditionMet: true,
      turn: 2,
      activeIndex: 0,
      activeCharge: 0,
    });

    // Empty party (both default codex retirement and zero-codex battle branch must never crash)
    const emptyPartyState: RunState = {
      ...damaged.state,
      party: { ...damaged.state.party, members: [], activeIndex: 0 },
    };
    const emptyPartyZeroCodexState: RunState = {
      ...emptyPartyState,
      codex: { ...emptyPartyState.codex, pactedSpeciesCount: 0 },
    };
    const emptyVm: UiViewModel = {
      ...damaged.snapshot,
      party: [],
      battle: damaged.snapshot.battle
        ? { ...damaged.snapshot.battle, allies: [] }
        : null,
    };
    expect(() => findWeaknessBenchAlly(emptyPartyState, emptyVm, CONTENT_PACK)).not.toThrow();
    expect(findWeaknessBenchAlly(emptyPartyState, emptyVm, CONTENT_PACK)).toBeNull();
    expect(() =>
      resolveExploreOnboardingHint(emptyPartyState, emptyVm, 0, false, CONTENT_PACK),
    ).not.toThrow();
    const emptyHint = resolveExploreOnboardingHint(
      emptyPartyZeroCodexState,
      emptyVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(emptyHint?.mode).toBe('battle_attack');
    expect(emptyHint?.text).not.toContain('已现破绽');
    expect(findForbiddenTerm(emptyHint!.text)).toBeNull();

    // Active ally with zero weakness skills (ember_candle) coaches switching to living bench [2] 苔蚀兽
    const emberActive = withPrimaryFoeState(base, {
      hp: Math.max(1, foe.maxHp - 12),
      weakness: 0,
      chanceBp: 2400,
      conditionMet: true,
      turn: 2,
      activeIndex: 2,
    });
    expect(findWeaknessBenchAlly(emberActive.state, emberActive.snapshot, CONTENT_PACK)).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '冷苔润契',
    });
    const emberHint = resolveExploreOnboardingHint(
      emberActive.state,
      emberActive.snapshot,
      0,
      false,
      CONTENT_PACK,
    );
    expect(emberHint?.mode).toBe('battle_attack');
    expect(emberHint?.text).toContain('当前主战无挂弱技');
    expect(emberHint?.text).toContain('[2]');
    expect(emberHint?.text).toContain('苔蚀兽');
    expect(emberHint?.text).toContain('冷苔润契');
    expect(findForbiddenTerm(emberHint!.text)).toBeNull();

    // Fainted bench ally ([2] 苔蚀兽 has hp = 0)
    const faintedBenchState: RunState = {
      ...damaged.state,
      party: {
        ...damaged.state.party,
        members: damaged.state.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 0 } : m,
        ),
      },
    };
    const faintedBenchVm = projectRunStateToViewModel(faintedBenchState, {
      content: CONTENT_PACK,
    });
    expect(findWeaknessBenchAlly(faintedBenchState, faintedBenchVm, CONTENT_PACK)).toBeNull();
    const faintedHint = resolveExploreOnboardingHint(
      faintedBenchState,
      faintedBenchVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(faintedHint?.mode).toBe('battle_attack');
    expect(faintedHint?.text).not.toContain('苔蚀兽');
    expect(faintedHint?.text).not.toContain('已现破绽');
    expect(findForbiddenTerm(faintedHint!.text)).toBeNull();
  });

  it('settlementOverlay zero-pact copy and codexModal seen-unbound copy are honest Option B guidance and pass originality scan', () => {
    dom = installFakeDom();
    const base = walkIntoFirstBattle();
    const vm = projectRunStateToViewModel(base, { content: CONTENT_PACK });

    // 1. Settlement overlay with 0 newly bound beasts
    const settle = mountSettlementOverlay(dom.host as unknown as HTMLElement);
    settle.update(
      {
        outcome: 'defeat',
        floorReached: 1,
        maxFloor: 5,
        turnsElapsed: 18,
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
        relicsCollected: 0,
      },
      vm.codex,
      false,
    );
    const emptyTip = dom.host.findByClass('nc-settlement-bound-empty')?.textContent ?? '';
    expect(emptyTip.length).toBeGreaterThan(0);
    expect(emptyTip).not.toContain('压低敌兽血量');
    expect(emptyTip).not.toContain('血量压低');
    expect(emptyTip).toContain('[1]/[2]/[3]');
    expect(emptyTip).toContain('苔蚀兽');
    expect(emptyTip).toContain('虚弱');
    expect(emptyTip).toContain('+8%');
    expect(emptyTip).toContain('[P]');
    expect(findForbiddenTerm(emptyTip)).toBeNull();
    settle.destroy();

    // 2. Codex modal seen-but-unbound guidance
    const seenCodex: CodexView = {
      ...vm.codex,
      boundSpeciesCount: 0,
      entries: vm.codex.entries.map((entry) => ({
        ...entry,
        discovered: true,
        boundCount: 0,
        bondHint: null,
      })),
    };
    const codex = mountCodexModal(dom.host as unknown as HTMLElement);
    codex.open(seenCodex);
    const acqText = dom.host.findByClass('nc-codex-acq-text')?.textContent ?? '';
    expect(acqText.length).toBeGreaterThan(0);
    expect(acqText).not.toContain('压低血量');
    expect(acqText).not.toContain('压低敌兽血量');
    expect(acqText).toContain('虚弱');
    expect(acqText).toContain('+8%');
    expect(acqText).toContain('[P]');
    expect(findForbiddenTerm(acqText)).toBeNull();
    codex.destroy();
  });

  it('source guard: no UI or scene file claims lowering enemy HP raises pact chance, and ExploreScene wires CONTENT_PACK', () => {
    const repoRoot = path.resolve(process.cwd());
    const scanDirs = [path.join(repoRoot, 'src', 'ui'), path.join(repoRoot, 'src', 'scenes')];
    const falseHpClaims = ['压低敌兽血量', '血量压低', '压低血量'];

    for (const dir of scanDirs) {
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith('.ts')) continue;
        const fullPath = path.join(dir, entry);
        const src = fs.readFileSync(fullPath, 'utf8');
        for (const phrase of falseHpClaims) {
          expect(src, `${entry} must not contain false Option B HP claim "${phrase}"`).not.toContain(
            phrase,
          );
        }
      }
    }

    const exploreSrc = fs.readFileSync(
      path.join(repoRoot, 'src', 'scenes', 'ExploreScene.ts'),
      'utf8',
    );
    expect(exploreSrc).toMatch(
      /resolveExploreOnboardingHint\(\s*this\.runState,\s*snapshot,\s*this\.metaProgress\?\.runsAttempted \?\? 0,\s*this\.onboardingDismissed,\s*CONTENT_PACK,?\s*\)/,
    );
  });
});
