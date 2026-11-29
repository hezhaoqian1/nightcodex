import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { BATTLE_STAGE_SLOTS, VIEWPORT } from '../src/render/coords';
import { BattleVfxDirector } from '../src/render/vfx';
import { loadRunSave, saveRunState, type StorageLike } from '../src/save/storage';
import {
  createRun,
  stateHash,
  step,
  type BattleState,
  type ContentPack,
  type RunState,
  type SpeciesDef,
} from '../src/sim/index';
import { findPath } from '../src/sim/dungeon';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

function deepFreeze<T>(obj: T): T {
  if (obj === null || typeof obj !== 'object') {
    return obj;
  }
  Object.freeze(obj);
  for (const val of Object.values(obj as Record<string, unknown>)) {
    if (val !== null && typeof val === 'object' && !Object.isFrozen(val)) {
      deepFreeze(val);
    }
  }
  return obj;
}

class MemoryStorage implements StorageLike {
  public readonly map = new Map<string, string>();
  public getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  public setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  public removeItem(key: string): void {
    this.map.delete(key);
  }
}

function walkToFirstEncounter(initial: RunState, content: ContentPack): RunState {
  let state = initial;
  const targetEnc = state.dungeon.encounters.find((e) => !e.resolved);
  if (targetEnc === undefined) {
    throw new Error('Expected at least one unresolved encounter on Floor 1');
  }
  const targetId = targetEnc.id;
  for (let i = 0; i < 120 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => e.id === targetId && !e.resolved);
    if (enc === undefined) break;
    const p = findPath(state.dungeon, state.dungeon.playerPos, enc.pos);
    if (p === null || p.length < 2) {
      state = step(state, { type: 'wait' }, content);
      continue;
    }
    const next = p[1]!;
    const dx = next.x - state.dungeon.playerPos.x;
    const dy = next.y - state.dungeon.playerPos.y;
    const dir = dx > 0 ? 'right' : dx < 0 ? 'left' : dy > 0 ? 'down' : 'up';
    state = step(state, { type: 'move', dir }, content);
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle');
  }
  return state;
}

function makeSpecies(overrides: Partial<SpeciesDef> & { readonly id: string; readonly name: string }): SpeciesDef {
  return {
    id: overrides.id,
    name: overrides.name,
    title: overrides.title ?? '夜墟异兽',
    description: overrides.description ?? '测试用夜墟异兽。',
    element: overrides.element ?? 'earth',
    clan: overrides.clan ?? 'seal',
    rarity: overrides.rarity ?? 'uncommon',
    preferredRow: overrides.preferredRow ?? 'front',
    baseStats: overrides.baseStats ?? { maxHp: 120, atk: 14, def: 10, spd: 12 },
    startingShield: overrides.startingShield ?? 0,
    basePactBp: overrides.basePactBp ?? 9500,
    skillIds: overrides.skillIds ?? ['test_nudge'],
    baseHostility: overrides.baseHostility ?? 0,
    ...(overrides.bondCondition !== undefined ? { bondCondition: overrides.bondCondition } : {}),
    visualSeed: overrides.visualSeed ?? 101,
    silhouetteId: overrides.silhouetteId ?? 'seal_stele',
    accentToken: overrides.accentToken ?? 'seal',
  };
}

function createTextSpyCanvasCtx(): {
  readonly ctx: CanvasRenderingContext2D;
  readonly texts: Array<{ readonly text: string; readonly x: number; readonly y: number }>;
  clear(): void;
} {
  const texts: Array<{ readonly text: string; readonly x: number; readonly y: number }> = [];
  const noop = (): void => {};
  const ctx = {
    save: noop,
    restore: noop,
    translate: noop,
    rotate: noop,
    scale: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    quadraticCurveTo: noop,
    fill: noop,
    stroke: noop,
    fillRect: noop,
    strokeRect: noop,
    strokeText: noop,
    fillText: (text: string, x: number, y: number): void => {
      texts.push({ text, x, y });
    },
    setLineDash: noop,
    measureText: (txt: string) => ({ width: txt.length * 10 }),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    globalAlpha: 1,
    font: '700 16px sans-serif',
    textAlign: 'center',
    textBaseline: 'middle',
  } as unknown as CanvasRenderingContext2D;
  return {
    ctx,
    texts,
    clear: () => {
      texts.length = 0;
    },
  };
}

class FakeNode {
  public parentNode: FakeNode | null = null;
  public readonly children: FakeElement[] = [];

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public removeChild(child: FakeElement): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentNode = null;
    }
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const child of this.children) {
      child.parentNode = null;
    }
    this.children.length = 0;
    for (const node of nodes) {
      this.appendChild(node);
    }
  }

  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }

  public remove(): void {
    if (this.parentNode !== null && this instanceof FakeElement) {
      this.parentNode.removeChild(this);
    }
  }
}

class FakeClassList {
  private readonly el: FakeElement;
  constructor(el: FakeElement) {
    this.el = el;
  }
  public add(token: string): void {
    this.toggle(token, true);
  }
  public remove(token: string): void {
    this.toggle(token, false);
  }
  public toggle(token: string, force?: boolean): boolean {
    const tokens = new Set(this.el.className.split(/\s+/).filter(Boolean));
    const shouldHave = force !== undefined ? force : !tokens.has(token);
    if (shouldHave) {
      tokens.add(token);
    } else {
      tokens.delete(token);
    }
    this.el.className = Array.from(tokens).join(' ');
    return shouldHave;
  }
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly classList: FakeClassList;
  public readonly listeners: Array<{ readonly type: string; readonly listener: (ev: unknown) => void }> = [];
  private _textContent = '';

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
    this.classList = new FakeClassList(this);
  }

  public get textContent(): string {
    if (this.children.length === 0) {
      return this._textContent;
    }
    return this._textContent + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this._textContent = val;
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }
  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }
  public addEventListener(type: string, listener: (ev: unknown) => void): void {
    this.listeners.push({ type, listener });
  }
  public removeEventListener(type: string, listener: (ev: unknown) => void): void {
    const idx = this.listeners.findIndex((e) => e.type === type && e.listener === listener);
    if (idx >= 0) this.listeners.splice(idx, 1);
  }
  public blur(): void {}
  public focus(): void {}
  public getContext(): null {
    return null;
  }
  public closest(): null {
    return null;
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
    return this.findAll((el) => el.className.split(/\s+/).includes(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

interface FakeDomHandle {
  readonly host: FakeElement;
  restore(): void;
}

function installFakeDom(): FakeDomHandle {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevHtml = (globalThis as Record<string, unknown>).HTMLElement;
  const prevBtn = (globalThis as Record<string, unknown>).HTMLButtonElement;
  const host = new FakeElement('div');
  const fakeDoc = {
    createElement: (tag: string): FakeElement =>
      tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag),
    body: host,
    activeElement: null,
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: (): void => {},
    removeEventListener: (): void => {},
  };
  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = FakeButtonElement;
  return {
    host,
    restore: () => {
      (globalThis as Record<string, unknown>).document = prevDoc;
      (globalThis as Record<string, unknown>).window = prevWin;
      (globalThis as Record<string, unknown>).HTMLElement = prevHtml;
      (globalThis as Record<string, unknown>).HTMLButtonElement = prevBtn;
    },
  };
}

let activeDom: FakeDomHandle | null = null;
afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

function estimateMono12WidthPx(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12.2 : 7.4;
  }
  return width;
}

describe('Combat Clarity & Per-Enemy Pact Tracking (X-P2-1)', () => {
  it('[X-P2-1] isolates shield_broken bondCondition per enemy UID across direct attack, strip_shield, echo_discharge, and corrode DoT', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies({
          id: 'hero_breaker',
          name: '破盾试兽',
          element: 'water',
          clan: 'echo',
          baseStats: { maxHp: 220, atk: 24, def: 14, spd: 20 },
          skillIds: ['hero_slash', 'hero_strip', 'hero_echo_bolt', 'hero_corrode_cloud'],
        }),
        makeSpecies({
          id: 'foe_shield_a',
          name: '前盾石兽',
          element: 'earth',
          clan: 'seal',
          preferredRow: 'front',
          baseStats: { maxHp: 180, atk: 6, def: 10, spd: 8 },
          startingShield: 12,
          basePactBp: 9500,
          bondCondition: { kind: 'shield_broken' },
          skillIds: ['test_nudge'],
        }),
        makeSpecies({
          id: 'foe_shield_b',
          name: '后盾石兽',
          element: 'earth',
          clan: 'seal',
          preferredRow: 'back',
          baseStats: { maxHp: 180, atk: 6, def: 10, spd: 6 },
          startingShield: 12,
          basePactBp: 9500,
          bondCondition: { kind: 'shield_broken' },
          skillIds: ['test_nudge'],
        }),
      ],
      skills: [
        {
          id: 'test_nudge',
          name: '轻撞',
          description: '轻微撞击。',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 4 }],
        },
        {
          id: 'hero_slash',
          name: '破甲斩',
          description: '单体击破护盾。',
          element: 'water',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 22 }],
        },
        {
          id: 'hero_strip',
          name: '剥盾术',
          description: '剥除目标护盾。',
          element: 'water',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'strip_shield',
          power: 20,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'strip_shield', power: 30 }],
        },
        {
          id: 'hero_echo_bolt',
          name: '回声蓄击',
          description: '造成伤害并存储余响。',
          element: 'water',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 100,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 24, echoRatioBp: 10000 }],
        },
        {
          id: 'hero_corrode_cloud',
          name: '蚀雾',
          description: '零直伤附加 5 层蚀。',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'apply_status',
          power: 0,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'apply_status', statusId: 'corrode', stacks: 5, target: 'target' }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'foe_shield_a',
          partnerSpeciesId: 'foe_shield_b',
          weight: 10,
          tier: 'common',
        },
      ],
    };

    const run = createRun(4201, {
      starterParty: [{ speciesId: 'hero_breaker' }],
      content: pack,
    });
    const battle0 = walkToFirstEncounter(run, pack);
    expect(battle0.battle?.enemies).toHaveLength(2);
    const enemyA = battle0.battle!.enemies[0]!;
    const enemyB = battle0.battle!.enemies[1]!;
    expect(enemyA.shield).toBeGreaterThan(0);
    expect(enemyB.shield).toBeGreaterThan(0);
    // Omitted when empty
    expect(battle0.battle?.brokenEnemyUids).toBeUndefined();
    expect(battle0.battle?.pactFactors.conditionMet).toBe(false);

    // 1. Direct attack breaks Enemy A's shield ONLY -> A unlocked, untouched B still locked!
    const afterBreakA = step(
      deepFreeze(battle0),
      { type: 'use_skill', skillIndex: 0, targetIndex: 0 },
      pack,
    );
    expect(afterBreakA.battle?.enemyShieldBroken).toBe(true);
    expect(afterBreakA.battle?.brokenEnemyUids).toEqual([enemyA.uid]);
    expect(afterBreakA.battle?.pactTargetUid).toBe(enemyA.uid);
    expect(afterBreakA.battle?.pactFactors.conditionMet).toBe(true);

    // Attempt pact on untouched Enemy B MUST be rejected without advancing turn or RNG!
    const blockedB = step(
      deepFreeze(afterBreakA),
      { type: 'attempt_pact', targetIndex: 1 },
      pack,
    );
    expect(blockedB.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);
    expect(blockedB.battle?.turn).toBe(afterBreakA.battle?.turn);
    expect(blockedB.rngState).toEqual(afterBreakA.rngState);

    // Pacting Enemy A succeeds, promoting untouched Enemy B to primary -> conditionMet MUST flip false!
    const afterPactA = step(
      deepFreeze(afterBreakA),
      { type: 'attempt_pact', targetIndex: 0 },
      pack,
    );
    expect(afterPactA.phase).toBe('battle');
    expect(afterPactA.battle?.pactTargetUid).toBe(enemyB.uid);
    expect(afterPactA.battle?.brokenEnemyUids).toEqual([enemyA.uid]);
    expect(afterPactA.battle?.pactFactors.conditionMet).toBe(false);

    // 2. strip_shield breaks Enemy B's shield -> brokenEnemyUids contains both sorted unique UIDs and unlocks B!
    const afterStripB = step(
      deepFreeze(afterPactA),
      { type: 'use_skill', skillIndex: 1, targetIndex: 1 },
      pack,
    );
    const expectedSorted = [enemyA.uid, enemyB.uid].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(afterStripB.battle?.brokenEnemyUids).toEqual(expectedSorted);
    expect(afterStripB.battle?.pactFactors.conditionMet).toBe(true);

    // 3. echo_discharge breaking Enemy B's shield records B's UID into brokenEnemyUids
    const echoSetup: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemies: [
          { ...enemyA, hp: 1, shield: 0 },
          { ...enemyB, hp: 150, shield: 8 },
        ],
      },
    });
    const afterEchoBreakB = step(echoSetup, { type: 'use_skill', skillIndex: 2, targetIndex: 0 }, pack);
    // Attack KOs A (no shield break on A), then EOT echo_discharge hits B and breaks B's 8 shield!
    expect(afterEchoBreakB.battle?.brokenEnemyUids).toEqual([enemyB.uid]);
    expect(afterEchoBreakB.battle?.pactTargetUid).toBe(enemyB.uid);
    expect(afterEchoBreakB.battle?.pactFactors.conditionMet).toBe(true);

    // 4. Corrode DoT breaking Enemy A's shield records ONLY Enemy A into brokenEnemyUids
    // (attacker on_break passives still never fire on corrode DoT) and MUST keep untouched Enemy B locked!
    const afterCorrodeBreak = step(
      deepFreeze(battle0),
      { type: 'use_skill', skillIndex: 3, targetIndex: 0 },
      pack,
    );
    expect(afterCorrodeBreak.battle?.enemyShieldBroken).toBe(true);
    expect(afterCorrodeBreak.battle?.brokenEnemyUids).toEqual([enemyA.uid]);
    expect(afterCorrodeBreak.battle?.pactFactors.conditionMet).toBe(true);
    const blockedUntouchedB = step(
      deepFreeze(afterCorrodeBreak),
      { type: 'attempt_pact', targetIndex: 1 },
      pack,
    );
    expect(blockedUntouchedB.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);
    // Breaking Enemy B on a later turn preserves Enemy A's earlier corrode break in brokenEnemyUids!
    const afterLaterBreakB = step(
      deepFreeze(afterCorrodeBreak),
      { type: 'use_skill', skillIndex: 1, targetIndex: 1 },
      pack,
    );
    expect(afterLaterBreakB.battle?.brokenEnemyUids).toEqual(expectedSorted);

    // 5. Legacy synthetic BattleState without brokenEnemyUids still falls back cleanly to enemyShieldBroken
    const legacySynthetic: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemyShieldBroken: true,
      },
    });
    const legacyPact = step(legacySynthetic, { type: 'attempt_pact', targetIndex: 1 }, pack);
    expect(legacyPact.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
  });

  it('[X-P2-1] isolates advantage_hits bondCondition per enemy UID and preserves UTF-16 sorted canonical keys', () => {
    const pack: ContentPack = {
      version: 1,
      species: [
        makeSpecies({
          id: 'hero_wood',
          name: '青木试兽',
          element: 'wood', // wood > earth
          clan: 'corrode',
          baseStats: { maxHp: 220, atk: 12, def: 14, spd: 20 },
          skillIds: ['wood_tap'],
        }),
        makeSpecies({
          id: 'foe_earth_a',
          name: '前土试兽',
          element: 'earth',
          clan: 'echo',
          preferredRow: 'front',
          baseStats: { maxHp: 220, atk: 5, def: 12, spd: 8 },
          startingShield: 0,
          basePactBp: 9500,
          bondCondition: { kind: 'advantage_hits', value: 2 },
          skillIds: ['test_nudge'],
        }),
        makeSpecies({
          id: 'foe_earth_b',
          name: '后土试兽',
          element: 'earth',
          clan: 'echo',
          preferredRow: 'back',
          baseStats: { maxHp: 220, atk: 5, def: 12, spd: 6 },
          startingShield: 0,
          basePactBp: 9500,
          bondCondition: { kind: 'advantage_hits', value: 2 },
          skillIds: ['test_nudge'],
        }),
      ],
      skills: [
        {
          id: 'test_nudge',
          name: '轻撞',
          description: '轻微撞击。',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 4 }],
        },
        {
          id: 'wood_tap',
          name: '木刺',
          description: '木系单体攻击。',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 10 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'foe_earth_a',
          partnerSpeciesId: 'foe_earth_b',
          weight: 10,
          tier: 'common',
        },
      ],
    };

    const run = createRun(4202, {
      starterParty: [{ speciesId: 'hero_wood' }],
      content: pack,
    });
    const battle0 = walkToFirstEncounter(run, pack);
    const enemyA = battle0.battle!.enemies[0]!;
    const enemyB = battle0.battle!.enemies[1]!;
    expect(battle0.battle?.enemyAdvantageHitsByUid).toBeUndefined();
    expect(battle0.battle?.pactFactors.conditionMet).toBe(false);

    // Hit Enemy A twice with wood > earth advantage
    const after1 = step(deepFreeze(battle0), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(after1.battle?.enemyAdvantageHits).toBe(1);
    expect(after1.battle?.enemyAdvantageHitsByUid).toEqual({ [enemyA.uid]: 1 });
    expect(after1.battle?.pactFactors.conditionMet).toBe(false);

    const after2 = step(deepFreeze(after1), { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, pack);
    expect(after2.battle?.enemyAdvantageHits).toBe(2);
    expect(after2.battle?.enemyAdvantageHitsByUid).toEqual({ [enemyA.uid]: 2 });
    expect(after2.battle?.pactFactors.conditionMet).toBe(true);

    // Untouched Enemy B MUST stay locked even though battle-wide enemyAdvantageHits === 2!
    const blockedB = step(deepFreeze(after2), { type: 'attempt_pact', targetIndex: 1 }, pack);
    expect(blockedB.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);
    expect(blockedB.battle?.turn).toBe(after2.battle?.turn);

    // Pact Enemy A -> Enemy B becomes primary -> conditionMet MUST be false!
    const afterPactA = step(deepFreeze(after2), { type: 'attempt_pact', targetIndex: 0 }, pack);
    expect(afterPactA.phase).toBe('battle');
    expect(afterPactA.battle?.pactTargetUid).toBe(enemyB.uid);
    expect(afterPactA.battle?.pactFactors.conditionMet).toBe(false);

    // Hit Enemy B once -> still locked (1 < 2), keys sorted in UTF-16 code-unit order
    const afterB1 = step(deepFreeze(afterPactA), { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, pack);
    expect(afterB1.battle?.enemyAdvantageHits).toBe(3);
    expect(afterB1.battle?.enemyAdvantageHitsByUid).toEqual({ [enemyA.uid]: 2, [enemyB.uid]: 1 });
    expect(Object.keys(afterB1.battle!.enemyAdvantageHitsByUid!)).toEqual(
      [enemyA.uid, enemyB.uid].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
    expect(afterB1.battle?.pactFactors.conditionMet).toBe(false);

    // Hit Enemy B a 2nd time -> Enemy B unlocks!
    const afterB2 = step(deepFreeze(afterB1), { type: 'use_skill', skillIndex: 0, targetIndex: 1 }, pack);
    expect(afterB2.battle?.enemyAdvantageHitsByUid?.[enemyB.uid]).toBe(2);
    expect(afterB2.battle?.pactFactors.conditionMet).toBe(true);

    // Legacy synthetic state with enemyAdvantageHits === 2 and NO enemyAdvantageHitsByUid still works!
    const legacyState: RunState = deepFreeze({
      ...battle0,
      battle: {
        ...battle0.battle!,
        enemyAdvantageHits: 2,
      },
    });
    const legacyPact = step(legacyState, { type: 'attempt_pact', targetIndex: 1 }, pack);
    expect(legacyPact.lastEvents.some((ev) => ev.type === 'pact_attempted')).toBe(true);
  });

  it('[X-P2-1] populates brokenEnemyUids & enemyAdvantageHitsByUid on Turn-0 on_enter passives and preserves them on Turn 1', () => {
    const enterPack: ContentPack = {
      version: 1,
      species: [
        makeSpecies({
          id: 'hero_enter_wood',
          name: '入阵木兽',
          element: 'wood', // wood > earth
          clan: 'echo',
          baseStats: { maxHp: 220, atk: 24, def: 14, spd: 20 },
          skillIds: ['hero_enter_snipe', 'hero_enter_wood_pass'],
        }),
        makeSpecies({
          id: 'foe_enter_a',
          name: '前阵土兽',
          element: 'earth',
          clan: 'seal',
          preferredRow: 'front',
          baseStats: { maxHp: 220, atk: 5, def: 8, spd: 8 },
          startingShield: 10,
          basePactBp: 9500,
          bondCondition: { kind: 'shield_broken' },
          skillIds: ['enter_nudge'],
        }),
        makeSpecies({
          id: 'foe_enter_b',
          name: '后阵土兽',
          element: 'earth',
          clan: 'seal',
          preferredRow: 'back',
          baseStats: { maxHp: 220, atk: 5, def: 8, spd: 6 },
          startingShield: 10,
          basePactBp: 9500,
          bondCondition: { kind: 'advantage_hits', value: 2 },
          skillIds: ['enter_nudge'],
        }),
      ],
      skills: [
        {
          id: 'enter_nudge',
          name: '轻推',
          description: '轻微撞击。',
          element: 'earth',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 40,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 4 }],
        },
        {
          id: 'hero_enter_snipe',
          name: '木矢',
          description: '木系单体攻击。',
          element: 'wood',
          trigger: 'active',
          target: 'enemy_active',
          effect: 'damage',
          power: 80,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 14 }],
        },
        {
          id: 'hero_enter_wood_pass',
          name: '惊枝入阵',
          description: '入战时对前排敌兽连击两次木伤。',
          element: 'wood',
          trigger: 'on_enter',
          target: 'enemy_active',
          effect: 'damage',
          power: 60,
          cost: { type: 'none', amount: 0 },
          effects: [{ kind: 'damage', power: 10, hits: 2 }],
        },
      ],
      affixes: [],
      relics: [],
      encounters: [
        {
          floorMin: 1,
          floorMax: 1,
          speciesId: 'foe_enter_a',
          partnerSpeciesId: 'foe_enter_b',
          weight: 10,
          tier: 'common',
        },
      ],
    };

    const run = createRun(4204, {
      starterParty: [{ speciesId: 'hero_enter_wood' }],
      content: enterPack,
    });
    const battle0 = walkToFirstEncounter(run, enterPack);
    const enemyA = battle0.battle!.enemies[0]!;
    const enemyB = battle0.battle!.enemies[1]!;

    // Turn-0 on_enter broke Enemy A's shield and landed 2 wood>earth advantage hits ONLY on Enemy A
    expect(battle0.battle?.enemyShieldBroken).toBe(true);
    expect(battle0.battle?.enemyAdvantageHits).toBe(2);
    expect(battle0.battle?.brokenEnemyUids).toEqual([enemyA.uid]);
    expect(battle0.battle?.enemyAdvantageHitsByUid).toEqual({ [enemyA.uid]: 2 });
    expect(battle0.battle?.pactFactors.conditionMet).toBe(true);

    // Untouched Enemy B (requires 2 advantage hits) MUST stay locked on Turn 0!
    const blockedB0 = step(deepFreeze(battle0), { type: 'attempt_pact', targetIndex: 1 }, enterPack);
    expect(blockedB0.lastEvents).toEqual([
      { type: 'action_ignored', inputType: 'attempt_pact', reason: 'pact_condition_not_met' },
    ]);

    // Turn 1: hit Enemy B once -> preserves Enemy A's Turn-0 break & 2 advantage hits!
    const afterHitB = step(
      deepFreeze(battle0),
      { type: 'use_skill', skillIndex: 0, targetIndex: 1 },
      enterPack,
    );
    const sortedUids = [enemyA.uid, enemyB.uid].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(afterHitB.battle?.brokenEnemyUids).toEqual(sortedUids);
    expect(afterHitB.battle?.enemyAdvantageHitsByUid).toEqual({
      [enemyA.uid]: 2,
      [enemyB.uid]: 1,
    });
    expect(afterHitB.battle?.pactFactors.conditionMet).toBe(true);
  });

  it('[X-P2-1] round-trips brokenEnemyUids & enemyAdvantageHitsByUid through save storage and rejects corrupted payloads', () => {
    const base = walkToFirstEncounter(
      createRun(4203, {
        starterParty: [{ speciesId: 'corrode_moss' }],
        content: CONTENT_PACK,
      }),
      CONTENT_PACK,
    );
    const foeUid = base.battle!.enemies[0]!.uid;
    const validBattle: BattleState = {
      ...base.battle!,
      enemyShieldBroken: true,
      enemyAdvantageHits: 2,
      brokenEnemyUids: [foeUid],
      enemyAdvantageHitsByUid: { [foeUid]: 2 },
    };
    const validRun: RunState = { ...base, battle: validBattle };
    const storage = new MemoryStorage();
    expect(saveRunState(validRun, storage, () => 1000).ok).toBe(true);
    const loaded = loadRunSave(storage);
    expect(loaded.status).toBe('ok');
    if (loaded.status === 'ok') {
      expect(loaded.data.state.battle?.brokenEnemyUids).toEqual([foeUid]);
      expect(loaded.data.state.battle?.enemyAdvantageHitsByUid).toEqual({ [foeUid]: 2 });
      expect(stateHash(loaded.data.state)).toBe(stateHash(validRun));
    }

    const expectCorruptedBattle = (patch: Record<string, unknown>, label: string): void => {
      const badRun = {
        ...validRun,
        battle: { ...validRun.battle!, ...patch },
      } as unknown as RunState;
      storage.setItem(
        'nightcodex.run.v1',
        JSON.stringify({
          schemaVersion: 1,
          savedAt: 1000,
          stateHash: stateHash(badRun),
          state: badRun,
        }),
      );
      expect(loadRunSave(storage).status, label).toBe('corrupted');
    };

    // brokenEnemyUids corruption boundaries
    expectCorruptedBattle({ brokenEnemyUids: [] }, 'empty brokenEnemyUids');
    expectCorruptedBattle({ brokenEnemyUids: ['z_uid', 'a_uid'] }, 'unsorted brokenEnemyUids');
    expectCorruptedBattle({ brokenEnemyUids: ['a_uid', 'a_uid'] }, 'duplicate brokenEnemyUids');
    expectCorruptedBattle({ brokenEnemyUids: [''] }, 'empty string in brokenEnemyUids');
    expectCorruptedBattle({ brokenEnemyUids: [' e0'] }, 'untrimmed brokenEnemyUids');
    expectCorruptedBattle({ brokenEnemyUids: ['constructor'] }, 'unsafe key in brokenEnemyUids');
    expectCorruptedBattle(
      { brokenEnemyUids: Array.from({ length: 17 }, (_, i) => `u${String(i).padStart(2, '0')}`) },
      'brokenEnemyUids > 16',
    );
    expectCorruptedBattle(
      { enemyShieldBroken: false, brokenEnemyUids: [foeUid] },
      'brokenEnemyUids present while enemyShieldBroken=false',
    );

    // enemyAdvantageHitsByUid corruption boundaries
    expectCorruptedBattle({ enemyAdvantageHitsByUid: {} }, 'empty enemyAdvantageHitsByUid');
    expectCorruptedBattle(
      { enemyAdvantageHits: 2, enemyAdvantageHitsByUid: { z_uid: 1, a_uid: 1 } },
      'unsorted enemyAdvantageHitsByUid keys',
    );
    expectCorruptedBattle(
      { enemyAdvantageHits: 0, enemyAdvantageHitsByUid: { [foeUid]: 1 } },
      'enemyAdvantageHitsByUid sum > enemyAdvantageHits (0)',
    );
    expectCorruptedBattle(
      { enemyAdvantageHits: 1, enemyAdvantageHitsByUid: { a_uid: 1, z_uid: 1 } },
      'enemyAdvantageHitsByUid sum > enemyAdvantageHits (2 > 1)',
    );
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { [foeUid]: 0 } }, 'zero count');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { [foeUid]: -1 } }, 'negative count');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { [foeUid]: 1.5 } }, 'float count');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { [foeUid]: '2' } }, 'string count');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { '': 1 } }, 'empty key');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { ' e0': 1 } }, 'untrimmed key');
    expectCorruptedBattle({ enemyAdvantageHitsByUid: { constructor: 1 } }, 'unsafe constructor key');
    const oversizedHits: Record<string, number> = {};
    for (let i = 0; i < 17; i += 1) {
      oversizedHits[`u${String(i).padStart(2, '0')}`] = 1;
    }
    expectCorruptedBattle({ enemyAdvantageHitsByUid: oversizedHits }, 'enemyAdvantageHitsByUid > 16');

    // Explicit JSON "__proto__" key payload test
    const protoPayload = JSON.stringify({
      schemaVersion: 1,
      savedAt: 1000,
      stateHash: 'placeholder',
      state: validRun,
    }).replace(
      `"enemyAdvantageHitsByUid":{"${foeUid}":2}`,
      `"enemyAdvantageHitsByUid":{"__proto__":2}`,
    );
    storage.setItem('nightcodex.run.v1', protoPayload);
    expect(loadRunSave(storage).status, 'raw JSON __proto__ key').toBe('corrupted');
  });
});

describe('HUD Hygiene, Side-Aware Whispers & VFX Callout Coalescing', () => {
  it('hides player-side weakness badge, clears hidden shield/weakness DOM text, and sets plain-Chinese tooltips on clan chips', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onSelectPartySlot: vi.fn(),
      onOpenCodex: vi.fn(),
      onToggleMute: vi.fn(),
    });
    const baseVm = createPreviewViewModelSource('battle').getSnapshot();
    const slot0Unit = baseVm.party[0]!;

    // 1. Render party slot with weakness: 2, shield: 19, and seal (slowed) + echo + corrode + ember telemetry
    const withStatusVm: UiViewModel = {
      ...baseVm,
      party: [
        {
          ...slot0Unit,
          shield: 19,
          weakness: 2,
          statuses: [
            { id: 'seal', shortLabel: '印', stacks: 4, duration: 0, tone: 'seal' },
            { id: 'echo', shortLabel: '鸣', stacks: 2, duration: 0, tone: 'echo' },
            { id: 'corrode', shortLabel: '蚀', stacks: 3, duration: 0, tone: 'corrode' },
          ],
          clanTelemetry: {
            corrodeStacks: 3,
            corrodeDefShred: 4,
            corrodeEotDamage: 7,
            sealStacks: 4,
            sealSlow: 2,
            echoStacks: 2,
            pendingEcho: 0,
            emberStacks: 0,
            emberBonusPct: 0,
          },
        },
        {
          ...slot0Unit,
          instanceId: 'p_ember',
          clan: 'ember',
          isActive: false,
          row: 'back',
          hp: 50,
          maxHp: 100,
          shield: 0,
          weakness: 3,
          statuses: [],
          clanTelemetry: {
            corrodeStacks: 0,
            corrodeDefShred: 0,
            corrodeEotDamage: 0,
            sealStacks: 0,
            sealSlow: 0,
            echoStacks: 0,
            pendingEcho: 0,
            emberStacks: 0,
            emberBonusPct: 12,
          },
        },
      ],
    };

    hud.update(withStatusVm, { isPreview: false });

    const slots = activeDom.host.findAll((el) =>
      el.className.split(/\s+/).includes('nc-party-slot'),
    );
    expect(slots).toHaveLength(3);

    // Player party cards MUST NEVER show 虚弱 even when unit.weakness > 0
    expect(slots[0]!.textContent).not.toContain('虚弱');
    expect(slots[1]!.textContent).not.toContain('虚弱');
    expect(slots[0]!.textContent).toContain('+19');

    // Clan telemetry chips have plain-Chinese self-explanatory hover titles
    const slot0Pills = slots[0]!.findByClass('nc-status-pills');
    expect(slot0Pills?.children[0]?.textContent).toBe('印4↓');
    expect(slot0Pills?.children[0]?.title).toContain('刻印 4 层');
    expect(slot0Pills?.children[0]?.title).toContain('速度降低 2');
    expect(slot0Pills?.children[1]?.textContent).toBe('鸣2');
    expect(slot0Pills?.children[1]?.title).toContain('回声标记 2 层');
    expect(slot0Pills?.children[2]?.title).toContain('蚀×3');
    expect(slot0Pills?.children[2]?.title).toContain('回合末侵蚀');

    const slot1Pills = slots[1]!.findByClass('nc-status-pills');
    expect(slot1Pills?.children[0]?.textContent).toBe('燃+12%');
    expect(slot1Pills?.children[0]?.title).toContain('残薪增伤 +12%');

    // 2. When shield drops to 0 (and slot 1 is removed), hidden shield/weakness DOM text MUST be cleared to ''
    hud.update(
      {
        ...withStatusVm,
        party: [
          {
            ...slot0Unit,
            shield: 0,
            weakness: 0,
            statuses: [],
          },
        ],
      },
      { isPreview: false },
    );

    const slot0ShieldWrap = slots[0]!.findByClass('nc-shield-text');
    expect(slot0ShieldWrap?.hidden).toBe(true);
    expect(slot0ShieldWrap?.textContent).toBe('');
    expect(slots[0]!.textContent).not.toContain('+19');
    expect(slots[0]!.textContent).not.toContain('虚弱');

    // Empty slot 1 must also carry zero stale shield/weakness text
    const slot1ShieldWrap = slots[1]!.findByClass('nc-shield-text');
    expect(slot1ShieldWrap?.hidden).toBe(true);
    expect(slot1ShieldWrap?.textContent).toBe('');
    expect(slots[1]!.textContent).not.toContain('虚弱');

    hud.destroy();
  });

  it('distinguishes ally vs enemy shield_broken whispers and fits opening explore whispers cleanly within 286px', () => {
    const run = createRun(4204, {
      starterParty: [{ speciesId: 'echo_eave' }, { speciesId: 'corrode_moss' }, { speciesId: 'ember_candle' }],
      content: CONTENT_PACK,
    });

    // Opening explore whisper (3/24 codex with +1.3% resonance) fits cleanly inside 286px (263px text width)
    const startVm = projectRunStateToViewModel(run, { content: CONTENT_PACK });
    expect(startVm.latestEventLine).toBeTruthy();
    expect(startVm.latestEventLine).toContain('兽谱');
    expect(startVm.latestEventLine).toContain('共鸣 +');
    expect(estimateMono12WidthPx(startVm.latestEventLine!)).toBeLessThanOrEqual(256);

    // Restarted explore whisper preserves existing contract assertions ('已继承兽谱', '共鸣 +') and fits cleanly
    const restartVm = projectRunStateToViewModel(
      { ...run, lastEvents: [{ type: 'run_restarted', seed: run.seed }] },
      { content: CONTENT_PACK },
    );
    expect(restartVm.latestEventLine).toContain('已继承兽谱');
    expect(restartVm.latestEventLine).toContain('共鸣 +');
    expect(estimateMono12WidthPx(restartVm.latestEventLine!)).toBeLessThanOrEqual(256);

    // Fresh 0-bonus run opening whisper also fits cleanly within 286px
    const zeroCodexVm = projectRunStateToViewModel(
      {
        ...run,
        codex: { entries: {}, pactedSpeciesCount: 0, totalSpeciesCount: 24, globalBonusBp: 0 },
      },
      { content: CONTENT_PACK },
    );
    expect(zeroCodexVm.latestEventLine).toBeTruthy();
    expect(estimateMono12WidthPx(zeroCodexVm.latestEventLine!)).toBeLessThanOrEqual(256);

    // Battle shield_broken whisper is side-aware!
    const inBattle = walkToFirstEncounter(run, CONTENT_PACK);
    const allyUid = inBattle.party.members[0]!.uid;
    const enemyUid = inBattle.battle!.enemies[0]!.uid;

    const allyBreakVm = projectRunStateToViewModel(
      { ...inBattle, lastEvents: [{ type: 'shield_broken', targetUid: allyUid }] },
      { content: CONTENT_PACK },
    );
    expect(allyBreakVm.latestEventLine).toContain('我方');
    expect(allyBreakVm.latestEventLine).toContain('护盾碎裂');
    expect(allyBreakVm.latestEventLine).not.toContain('破绽大开');

    const enemyBreakVm = projectRunStateToViewModel(
      { ...inBattle, lastEvents: [{ type: 'shield_broken', targetUid: enemyUid }] },
      { content: CONTENT_PACK },
    );
    expect(enemyBreakVm.latestEventLine).toContain('敌兽');
    expect(enemyBreakVm.latestEventLine).toContain('护盾碎裂');
    expect(enemyBreakVm.latestEventLine).toContain('破绽大开');
    expect(enemyBreakVm.latestEventLine).not.toContain('我方');
  });

  it('coalesces fresh identical stack-delta micro-callouts on the same targetId in-place without merging distinct targets or stale callouts', () => {
    const vfx = new BattleVfxDirector({ reducedMotion: false });
    const spy = createTextSpyCanvasCtx();
    const foePos = BATTLE_STAGE_SLOTS.foeFront;
    const foeBackPos = BATTLE_STAGE_SLOTS.foeBack;

    // 1. Back-to-back 印 +1 on same target f0 within 60ms (< 140ms) coalesces into a single 印 +2
    vfx.trigger(
      { id: 'c_seal_1', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '印 +1' },
      { targetPos: foePos },
    );
    vfx.update(0.06);
    vfx.trigger(
      { id: 'c_seal_2', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '印 +1' },
      { targetPos: foePos },
    );

    spy.clear();
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    const f0SealTexts = spy.texts.filter((t) => t.text.startsWith('印'));
    expect(f0SealTexts.map((t) => t.text)).toEqual(['印 +2']);

    // 2. Different target f1 getting 印 +1 at the same moment does NOT merge with f0
    vfx.trigger(
      { id: 'c_seal_other', kind: 'weakness_add', sourceId: 'a0', targetId: 'f1', value: 1, effectiveness: null, label: '印 +1' },
      { targetPos: foeBackPos },
    );
    // 3. Different status 鸣 +1 on f0 does NOT merge with 印 +2
    vfx.trigger(
      { id: 'c_echo_1', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '鸣 +1' },
      { targetPos: foePos },
    );
    vfx.trigger(
      { id: 'c_echo_2', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 2, effectiveness: null, label: '鸣 +2' },
      { targetPos: foePos },
    );

    spy.clear();
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(spy.texts.map((t) => t.text).sort()).toEqual(['印 +1', '印 +2', '鸣 +3']);

    // 4. After >= 140ms (150ms), a new 印 +1 on f0 spawns as a separate callout instead of coalescing
    vfx.update(0.15);
    vfx.trigger(
      { id: 'c_seal_late', kind: 'weakness_add', sourceId: 'a0', targetId: 'f0', value: 1, effectiveness: null, label: '印 +1' },
      { targetPos: foePos },
    );
    spy.clear();
    vfx.draw(spy.ctx, VIEWPORT.width, VIEWPORT.height, 'overlay');
    expect(spy.texts.filter((t) => t.text.startsWith('印')).length).toBe(3);

    // 5. All callouts and stage effects expire cleanly
    vfx.update(2.0);
    expect(vfx.getActiveEffectCount()).toBe(0);
    expect(vfx.getActiveParticleCount()).toBe(0);
  });
});
