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
  const dirs = [
    { dir: 'up' as const, dx: 0, dy: -1 },
    { dir: 'down' as const, dx: 0, dy: 1 },
    { dir: 'left' as const, dx: -1, dy: 0 },
    { dir: 'right' as const, dx: 1, dy: 0 },
  ];
  for (let steps = 0; steps < 60 && state.phase !== 'battle'; steps += 1) {
    const { width, height, tiles, playerPos, encounters } = state.dungeon;
    const targets = new Set(
      encounters.filter((e) => !e.resolved).map((e) => `${e.pos.x},${e.pos.y}`),
    );
    const startKey = `${playerPos.x},${playerPos.y}`;
    const visited = new Set<string>([startKey]);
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
        if (visited.has(key)) continue;
        const tile = tiles[ny * width + nx];
        if (tile === 'wall') continue;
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

    // Null safety + empty skillIds fallback (combat.ts:452-478 grants [K] probe_weakness)
    expect(unitHasWeaknessSkill(null, CONTENT_PACK)).toBe(false);
    expect(unitHasWeaknessSkill(undefined, CONTENT_PACK)).toBe(false);
    expect(unitHasWeaknessSkill({ ...emberCandle!, skillIds: [] }, CONTENT_PACK)).toBe(true);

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
    expect(hint?.highlightAction).toBe('skill2');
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
    expect(chargedHint?.highlightAction).toBe('skill1');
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

  // ===========================================================================
  // RedTeam Review Regression Suite (Blocking Issues #1-#4 + Polish)
  // ===========================================================================

  it('fainted active ally (hp <= 0) never gets coached to cast skills, and forced switch respects zero turn-advance', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const mossUid = base.party.members[1]!.uid;

    // Case A: [2] 苔蚀兽 is active with hp=0, [1] 檐鸣兽 has 2 charge (ready on forced switch!)
    const deadMossChargedEchoState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 1,
        members: base.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 0 } : idx === 0 ? { ...m, charge: 2 } : m,
        ),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 12), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const deadMossVm = projectRunStateToViewModel(deadMossChargedEchoState, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(deadMossChargedEchoState, deadMossVm, CONTENT_PACK),
    ).toEqual({
      slotNumber: 1,
      name: '檐鸣兽',
      skillName: '余音震律',
    });
    const deadMossHint = resolveExploreOnboardingHint(
      deadMossChargedEchoState,
      deadMossVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(deadMossHint?.mode).toBe('battle_attack');
    expect(deadMossHint?.text).not.toContain('冷苔润契');
    expect(deadMossHint?.text).toContain('[1]');
    expect(deadMossHint?.text).toContain('檐鸣兽');
    expect(deadMossHint?.text).toContain('余音震律');
    expect(findForbiddenTerm(deadMossHint!.text)).toBeNull();

    // Case B: [1] 檐鸣兽 is active with hp=0 (forced switch does NOT advance turn):
    // - bench [2] 苔蚀兽 has uni_moss_dew on cd=1 -> NOT ready on forced switch!
    const deadEchoMossCd1State: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, hp: 0 } : m)),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 1 },
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 12), weakness: 0, statuses: [] } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const deadEchoMossCd1Vm = projectRunStateToViewModel(deadEchoMossCd1State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(deadEchoMossCd1State, deadEchoMossCd1Vm, CONTENT_PACK),
    ).toBeNull();
    const deadEchoHint = resolveExploreOnboardingHint(
      deadEchoMossCd1State,
      deadEchoMossCd1Vm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(deadEchoHint?.mode).toBe('battle_attack');
    expect(deadEchoHint?.text).not.toContain('按 [J]');
    expect(deadEchoHint?.text).not.toContain('冷苔润契');
    expect(deadEchoHint?.text).toContain('[2]');
    expect(findForbiddenTerm(deadEchoHint!.text)).toBeNull();

    // Case C: forced switch does NOT decay enemy corrode -> foe corrode=2 IS enough for bench corrode_bloom!
    const deadEchoCorrode2State: RunState = {
      ...deadEchoMossCd1State,
      battle: {
        ...deadEchoMossCd1State.battle!,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 2 },
        enemies: deadEchoMossCd1State.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] }
            : e,
        ),
      },
    };
    const deadEchoCorrode2Vm = projectRunStateToViewModel(deadEchoCorrode2State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(deadEchoCorrode2State, deadEchoCorrode2Vm, CONTENT_PACK),
    ).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '腐渊溃爆',
    });

    // Case D: fainted active ally + weakened foe -> combat.ts:3897 blocks [P] with no_active_creature,
    // so onboarding must coach switching in a living ally before [P] instead of returning battle_pact!
    const deadActiveWeakenedFoeState: RunState = {
      ...deadMossChargedEchoState,
      battle: {
        ...deadMossChargedEchoState.battle!,
        enemies: deadMossChargedEchoState.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 2 } : e,
        ),
        pactFactors: {
          ...deadMossChargedEchoState.battle!.pactFactors,
          weakness: 2,
          chanceBp: 4800,
          conditionMet: true,
        },
      },
    };
    const deadActiveWeakenedVm = projectRunStateToViewModel(deadActiveWeakenedFoeState, {
      content: CONTENT_PACK,
    });
    const deadPactHint = resolveExploreOnboardingHint(
      deadActiveWeakenedFoeState,
      deadActiveWeakenedVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(deadPactHint?.mode).toBe('battle_attack');
    expect(deadPactHint?.text).toContain('[1]');
    expect(deadPactHint?.text).toContain('[P]');
    expect(findForbiddenTerm(deadPactHint!.text)).toBeNull();
  });

  it('bench switch coach never recommends unready bench skills and mirrors living-switch CD decrement & corrode EOT decay', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const mossUid = base.party.members[1]!.uid;

    // 1. Active ember_candle (0 weakness skills), bench moss fainted, bench echo_eave has charge=0 (NOT castable!)
    // -> must NOT return echo_eave or falsely claim "切出「檐鸣兽」施放「余音震律」"
    const unreadyBenchState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 2,
        members: base.party.members.map((m, idx) =>
          idx === 1 ? { ...m, hp: 0 } : idx === 0 ? { ...m, charge: 0 } : m,
        ),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const unreadyBenchVm = projectRunStateToViewModel(unreadyBenchState, {
      content: CONTENT_PACK,
    });
    expect(findWeaknessBenchAlly(unreadyBenchState, unreadyBenchVm, CONTENT_PACK)).toBeNull();
    const unreadyHint = resolveExploreOnboardingHint(
      unreadyBenchState,
      unreadyBenchVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(unreadyHint?.mode).toBe('battle_attack');
    expect(unreadyHint?.text).not.toContain('切出「檐鸣兽」');
    expect(unreadyHint?.text).not.toContain('余音震律');
    expect(findForbiddenTerm(unreadyHint!.text)).toBeNull();

    // 2. Living switch advances a turn: bench moss uni_moss_dew with cd=1 WILL be ready next turn -> returned!
    const livingSwitchCd1State: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, charge: 0 } : m)),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 1 },
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0, statuses: [] } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const livingSwitchCd1Vm = projectRunStateToViewModel(livingSwitchCd1State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(livingSwitchCd1State, livingSwitchCd1Vm, CONTENT_PACK),
    ).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '冷苔润契',
    });

    // 3. Living switch with bench moss uni_moss_dew cd=2 -> STILL on CD (cd=1) next turn -> null!
    const livingSwitchCd2State: RunState = {
      ...livingSwitchCd1State,
      battle: {
        ...livingSwitchCd1State.battle!,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 2 },
      },
    };
    const livingSwitchCd2Vm = projectRunStateToViewModel(livingSwitchCd2State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(livingSwitchCd2State, livingSwitchCd2Vm, CONTENT_PACK),
    ).toBeNull();

    // 4. Living switch decays enemy corrode by 1 at EOT:
    // - enemy corrode=2 -> decays to 1 (< 2 required by corrode_bloom) -> NOT ready!
    const livingSwitchCorrode2State: RunState = {
      ...livingSwitchCd2State,
      battle: {
        ...livingSwitchCd2State.battle!,
        enemies: livingSwitchCd2State.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] } : e,
        ),
      },
    };
    const livingSwitchCorrode2Vm = projectRunStateToViewModel(livingSwitchCorrode2State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(livingSwitchCorrode2State, livingSwitchCorrode2Vm, CONTENT_PACK),
    ).toBeNull();

    // - enemy corrode=3 -> decays to 2 (>= 2 required by corrode_bloom) -> READY!
    const livingSwitchCorrode3State: RunState = {
      ...livingSwitchCd2State,
      battle: {
        ...livingSwitchCd2State.battle!,
        enemies: livingSwitchCd2State.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, statuses: [{ id: 'corrode', stacks: 3, duration: 2 }] } : e,
        ),
      },
    };
    const livingSwitchCorrode3Vm = projectRunStateToViewModel(livingSwitchCorrode3State, {
      content: CONTENT_PACK,
    });
    expect(
      findWeaknessBenchAlly(livingSwitchCorrode3State, livingSwitchCorrode3Vm, CONTENT_PACK),
    ).toEqual({
      slotNumber: 2,
      name: '苔蚀兽',
      skillName: '腐渊溃爆',
    });
  });

  it('active gated weakness coaching respects real gate reason (stacks, cooldown, charge_lock, hp_pct) without falsely saying 按 [J] 蓄能', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;
    const mossUid = base.party.members[1]!.uid;

    // 1. corrode_moss active with uni_moss_dew on cd=2 and enemy corrode=0 -> stack-gated (腐渊溃爆 needs 腐蚀)
    const mossOnCdState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 1,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, charge: 0 } : m)),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 2 },
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 12), weakness: 0, statuses: [] } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const mossOnCdVm = projectRunStateToViewModel(mossOnCdState, { content: CONTENT_PACK });
    const mossOnCdHint = resolveExploreOnboardingHint(
      mossOnCdState,
      mossOnCdVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(mossOnCdHint?.mode).toBe('battle_attack');
    expect(mossOnCdHint?.text).not.toContain('蓄能');
    expect(mossOnCdHint?.text).toContain('腐蚀');
    expect(findForbiddenTerm(mossOnCdHint!.text)).toBeNull();

    // 2. echo_well active with uni_night_tide on cd=2 -> cooldown-gated (no "蓄能")
    const wellBase = walkIntoFirstBattle([{ speciesId: 'echo_well' }]);
    const wellUid = wellBase.party.members[0]!.uid;
    const wellFoe = wellBase.battle!.enemies[0]!;
    const wellCdState: RunState = {
      ...wellBase,
      battle: {
        ...wellBase.battle!,
        turn: 2,
        skillCooldowns: { [`${wellUid}:uni_night_tide`]: 2 },
        enemies: wellBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, wellFoe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...wellBase.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const wellCdVm = projectRunStateToViewModel(wellCdState, { content: CONTENT_PACK });
    const wellCdHint = resolveExploreOnboardingHint(wellCdState, wellCdVm, 0, false, CONTENT_PACK);
    expect(wellCdHint?.mode).toBe('battle_attack');
    expect(wellCdHint?.text).not.toContain('蓄能');
    expect(wellCdHint?.text).toContain('冷却');
    expect(findForbiddenTerm(wellCdHint!.text)).toBeNull();

    // 3. echo_eave active at charge=0 WITH charge_lock status (and bench moss fainted) -> no "按 [J] 蓄能"
    const chargeLockedState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) =>
          idx === 0
            ? { ...m, charge: 0, statuses: [{ id: 'charge_lock', stacks: 1, duration: 1 }] }
            : idx === 1
              ? { ...m, hp: 0 }
              : m,
        ),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 12), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const chargeLockedVm = projectRunStateToViewModel(chargeLockedState, { content: CONTENT_PACK });
    const chargeLockedHint = resolveExploreOnboardingHint(
      chargeLockedState,
      chargeLockedVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(chargeLockedHint?.mode).toBe('battle_attack');
    expect(chargeLockedHint?.text).not.toContain('按 [J] 蓄能');
    expect(chargeLockedHint?.text).toContain('封能');
    expect(findForbiddenTerm(chargeLockedHint!.text)).toBeNull();

    // 4. ember_pine active with hp too low to pay hp_pct cost of 灼松饲焰 -> no "蓄能", mentions 气血不足
    const pineBase = walkIntoFirstBattle([{ speciesId: 'ember_pine' }]);
    const pineFoe = pineBase.battle!.enemies[0]!;
    const pineLowHpState: RunState = {
      ...pineBase,
      party: {
        ...pineBase.party,
        members: pineBase.party.members.map((m) => ({ ...m, hp: 5 })),
      },
      battle: {
        ...pineBase.battle!,
        turn: 2,
        enemies: pineBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, pineFoe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...pineBase.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const pineLowHpVm = projectRunStateToViewModel(pineLowHpState, { content: CONTENT_PACK });
    const pineLowHpHint = resolveExploreOnboardingHint(
      pineLowHpState,
      pineLowHpVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(pineLowHpHint?.mode).toBe('battle_attack');
    expect(pineLowHpHint?.text).not.toContain('蓄能');
    expect(pineLowHpHint?.text).toContain('气血不足');
    expect(findForbiddenTerm(pineLowHpHint!.text)).toBeNull();
  });

  it('recognizes default [K] probe_weakness (压制破绽) on empty skillIds, enforces 3-slot cap, checks detonate target stacks, avoids corrode_dissolve false-positive, and falls back when snapshot.battle is null', () => {
    const base = walkIntoFirstBattle();
    const foe = base.battle!.enemies[0]!;

    // 1. Empty skillIds defaults to [J] basic_strike + [K] probe_weakness (压制破绽) even with CONTENT_PACK passed
    const emptySkillIdsState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 0,
        members: base.party.members.map((m, idx) => (idx === 0 ? { ...m, skillIds: [] } : m)),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const emptySkillIdsVm = projectRunStateToViewModel(emptySkillIdsState, {
      content: CONTENT_PACK,
    });
    expect(findWeaknessBenchAlly(emptySkillIdsState, emptySkillIdsVm, CONTENT_PACK)).toBeNull();
    const probeHint = resolveExploreOnboardingHint(
      emptySkillIdsState,
      emptySkillIdsVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(probeHint?.mode).toBe('battle_attack');
    expect(probeHint?.text).toContain('[K]');
    expect(probeHint?.text).toContain('压制破绽');
    expect(probeHint?.text).not.toContain('探破虚实');
    expect(findForbiddenTerm(probeHint!.text)).toBeNull();

    // 2. 3-slot active cap: a 4th active skill (slot index 3) beyond [J]/[K]/[L] is NOT coached
    const fourSkillState: RunState = {
      ...base,
      party: {
        ...base.party,
        activeIndex: 2,
        members: base.party.members.map((m, idx) =>
          idx === 2
            ? {
                ...m,
                skillIds: ['ember_kindle', 'ember_sear', 'ember_pyre', 'uni_moss_dew'],
              }
            : idx === 1
              ? { ...m, hp: 0 }
              : { ...m, charge: 0 },
        ),
      },
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const fourSkillVm = projectRunStateToViewModel(fourSkillState, { content: CONTENT_PACK });
    const fourSkillHint = resolveExploreOnboardingHint(
      fourSkillState,
      fourSkillVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(fourSkillHint?.mode).toBe('battle_attack');
    expect(fourSkillHint?.text).not.toContain('[4]');
    expect(fourSkillHint?.text).not.toContain('冷苔润契');

    // 3. detonate_status(bonusEffect: 'weakness') without stack cost (corrode_sulfur) needs foe corrode > 0
    const fumeBase = walkIntoFirstBattle([
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_fume' },
    ]);
    const fumeFoe = fumeBase.battle!.enemies[0]!;
    const fumeNoCorrodeState: RunState = {
      ...fumeBase,
      party: {
        ...fumeBase.party,
        activeIndex: 0,
        members: fumeBase.party.members.map((m, idx) => (idx === 1 ? { ...m, charge: 1 } : m)),
      },
      battle: {
        ...fumeBase.battle!,
        turn: 2,
        enemies: fumeBase.battle!.enemies.map((e, idx) =>
          idx === 0
            ? { ...e, hp: Math.max(1, fumeFoe.maxHp - 10), weakness: 0, statuses: [] }
            : e,
        ),
        pactFactors: {
          ...fumeBase.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const fumeNoCorrodeVm = projectRunStateToViewModel(fumeNoCorrodeState, {
      content: CONTENT_PACK,
    });
    expect(findWeaknessBenchAlly(fumeNoCorrodeState, fumeNoCorrodeVm, CONTENT_PACK)).toBeNull();

    // With corrode=2 (decays to 1 after living switch -> > 0!), corrode_sulfur IS ready on switch!
    const fumeCorrode2State: RunState = {
      ...fumeNoCorrodeState,
      battle: {
        ...fumeNoCorrodeState.battle!,
        enemies: fumeNoCorrodeState.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] } : e,
        ),
      },
    };
    const fumeCorrode2Vm = projectRunStateToViewModel(fumeCorrode2State, {
      content: CONTENT_PACK,
    });
    expect(findWeaknessBenchAlly(fumeCorrode2State, fumeCorrode2Vm, CONTENT_PACK)).toEqual({
      slotNumber: 2,
      name: '瘴蚀兽',
      skillName: '硫烟燃蚀',
    });

    // 4. content === undefined fallback must NOT false-positive on corrode_dissolve (化盾溶骨)
    const rustBase = walkIntoFirstBattle([
      { speciesId: 'ember_candle' },
      { speciesId: 'corrode_rust' },
    ]);
    const rustFoe = rustBase.battle!.enemies[0]!;
    const rustBenchState: RunState = {
      ...rustBase,
      party: {
        ...rustBase.party,
        activeIndex: 0,
        members: rustBase.party.members.map((m, idx) => (idx === 1 ? { ...m, charge: 1 } : m)),
      },
      battle: {
        ...rustBase.battle!,
        turn: 2,
        enemies: rustBase.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, rustFoe.maxHp - 10), weakness: 0 } : e,
        ),
        pactFactors: {
          ...rustBase.battle!.pactFactors,
          weakness: 0,
          chanceBp: 2400,
          conditionMet: true,
        },
      },
    };
    const rustBenchVm = projectRunStateToViewModel(rustBenchState, { content: CONTENT_PACK });
    expect(findWeaknessBenchAlly(rustBenchState, rustBenchVm, undefined)).toBeNull();

    // 5. snapshot.battle === null falls back to state.battle.pactFactors (conditionMet & chanceBp)
    const highChanceState: RunState = {
      ...base,
      battle: {
        ...base.battle!,
        turn: 2,
        enemies: base.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, hp: Math.max(1, foe.maxHp - 12), weakness: 0 } : e,
        ),
        pactFactors: {
          ...base.battle!.pactFactors,
          weakness: 0,
          chanceBp: 4600,
          conditionMet: true,
        },
      },
    };
    const nullBattleVm: UiViewModel = {
      ...projectRunStateToViewModel(highChanceState, { content: CONTENT_PACK }),
      battle: null,
    };
    const fallbackPactHint = resolveExploreOnboardingHint(
      highChanceState,
      nullBattleVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(fallbackPactHint?.mode).toBe('battle_pact');
    expect(fallbackPactHint?.highlightAction).toBe('pact');

    const unmetCondState: RunState = {
      ...highChanceState,
      battle: {
        ...highChanceState.battle!,
        pactFactors: {
          ...highChanceState.battle!.pactFactors,
          chanceBp: 5200,
          conditionMet: false,
        },
      },
    };
    const fallbackCondHint = resolveExploreOnboardingHint(
      unmetCondState,
      nullBattleVm,
      0,
      false,
      CONTENT_PACK,
    );
    expect(fallbackCondHint?.mode).toBe('battle_attack');
    expect(fallbackCondHint?.text).toContain('稀有结契条件');
  });
});
