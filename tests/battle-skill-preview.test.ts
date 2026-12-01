import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { ELEMENT_LABELS, PALETTE, type ElementId } from '../src/render/palette';
import {
  createRun,
  stateHash,
  step,
  type ContentPack,
  type CreatureInstance,
  type Element,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import type { UiViewModel } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Stub with Mutation Tracking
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
      const next = tokens.join(' ');
      if (next !== this._className) {
        this.className = next;
      }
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
    this.attributes.set(name, value);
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

  public contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }

  public closest(selector: string): TrackedElement | null {
    let cur: TrackedElement | null = this;
    while (cur) {
      if (selector === '[data-skill-slot]' && cur.dataset.skillSlot !== undefined) {
        return cur;
      }
      if (selector === 'button[data-relic-id]' && cur.tagName === 'BUTTON' && cur.dataset.relicId !== undefined) {
        return cur;
      }
      cur = cur.parentNode;
    }
    return null;
  }

  public blur(): void {
    // no-op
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
      fillRect() {},
      strokeRect() {},
      clearRect() {},
      clip() {},
      translate() {},
      scale() {},
      rotate() {},
      setTransform() {},
      setLineDash() {},
      fillText() {},
      strokeText() {},
      createLinearGradient() {
        return { addColorStop() {} };
      },
      createRadialGradient() {
        return { addColorStop() {} };
      },
    };
  }

  public findByClass(cls: string): TrackedElement | null {
    if (this.classList.contains(cls)) return this;
    for (const c of this.children) {
      const hit = c.findByClass(cls);
      if (hit) return hit;
    }
    return null;
  }

  public findAll(pred: (el: TrackedElement) => boolean): TrackedElement[] {
    const out: TrackedElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) {
      out.push(...c.findAll(pred));
    }
    return out;
  }

  public dispatch(type: string, event: Record<string, unknown>): void {
    for (const entry of this.listeners) {
      if (entry.type === type) {
        entry.listener(event);
      }
    }
  }
}

interface FakeDomEnv {
  readonly host: TrackedElement;
  readonly restore: () => void;
}

function installFakeDom(): FakeDomEnv {
  const prevDoc = (globalThis as Record<string, unknown>).document;
  const prevWin = (globalThis as Record<string, unknown>).window;
  const prevEl = (globalThis as Record<string, unknown>).Element;
  const prevHtmlEl = (globalThis as Record<string, unknown>).HTMLElement;
  const prevNode = (globalThis as Record<string, unknown>).Node;
  const prevBtn = (globalThis as Record<string, unknown>).HTMLButtonElement;

  const host = new TrackedElement('DIV');
  const fakeDoc = {
    createElement: (tag: string) => new TrackedElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWin = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
  };

  (globalThis as Record<string, unknown>).document = fakeDoc;
  (globalThis as Record<string, unknown>).window = fakeWin;
  (globalThis as Record<string, unknown>).Element = TrackedElement;
  (globalThis as Record<string, unknown>).HTMLElement = TrackedElement;
  (globalThis as Record<string, unknown>).Node = TrackedElement;
  (globalThis as Record<string, unknown>).HTMLButtonElement = TrackedElement;

  return {
    host,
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
// Battle Fixture & Parity Helpers
// =============================================================================

function walkIntoFirstBattle(seed = 20261129): RunState {
  let state = createRun(seed, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const dirs = ['up', 'right', 'down', 'left'] as const;
  for (let i = 0; i < 240 && state.phase === 'explore'; i += 1) {
    const enc = state.dungeon.encounters.find((e) => !e.resolved);
    if (!enc) break;
    const dx = enc.pos.x - state.dungeon.playerPos.x;
    const dy = enc.pos.y - state.dungeon.playerPos.y;
    const pref: Array<(typeof dirs)[number]> = [];
    if (dx > 0) pref.push('right');
    if (dx < 0) pref.push('left');
    if (dy > 0) pref.push('down');
    if (dy < 0) pref.push('up');
    for (const d of dirs) {
      if (!pref.includes(d)) pref.push(d);
    }
    for (const dir of pref) {
      const next = step(state, { type: 'move', dir }, CONTENT_PACK);
      if (next.phase !== 'explore' || next.dungeon.playerPos.x !== state.dungeon.playerPos.x || next.dungeon.playerPos.y !== state.dungeon.playerPos.y) {
        state = next;
        break;
      }
    }
  }
  if (state.phase !== 'battle' || state.battle === null) {
    throw new Error('Failed to enter battle for test fixture');
  }
  return state;
}

function makeBattleState(
  base: RunState,
  attackerOverride: Partial<CreatureInstance>,
  enemiesOverride: readonly Partial<CreatureInstance>[],
  options?: {
    readonly relics?: RunState['relics'];
    readonly triggeredOnceKeys?: readonly string[];
  },
): RunState {
  const baseAttacker = base.party.members[0]!;
  const baseEnemy = base.battle!.enemies[0]!;
  // Keep attacker SPD high (30) so player always acts BEFORE enemy in speed-ordered resolution
  // for clean 1-to-1 damage parity verification!
  const attacker: CreatureInstance = {
    ...baseAttacker,
    hp: 120,
    maxHp: 120,
    shield: 0,
    atk: 16,
    def: 10,
    spd: 30,
    charge: 4,
    maxCharge: 4,
    weakness: 0,
    affixes: [],
    statuses: [],
    ...attackerOverride,
  };
  const enemies: CreatureInstance[] = enemiesOverride.map((ov, idx) => ({
    ...baseEnemy,
    uid: `test_foe_${idx}`,
    speciesId: idx === 0 ? 'seal_stele' : 'seal_slip',
    clan: 'seal',
    element: 'earth',
    row: idx === 0 ? 'front' : 'back',
    hp: 160,
    maxHp: 160,
    shield: 0,
    atk: 8,
    def: 12,
    spd: 5,
    charge: 0,
    maxCharge: 4,
    weakness: 0,
    hostility: 20,
    affixes: [],
    statuses: [],
    skillIds: ['seal_etch'],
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
      enemies,
      pactTargetUid: enemies[0]?.uid ?? null,
      skillCooldowns: {},
      ...(options?.triggeredOnceKeys !== undefined
        ? { triggeredOnceKeys: options.triggeredOnceKeys }
        : { triggeredOnceKeys: undefined }),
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

function sumActualSkillDamageByTarget(
  nextState: RunState,
  actorUid: string,
  skillId: string,
  targetUid: string,
): number {
  let total = 0;
  for (const ev of nextState.lastEvents) {
    if (
      ev.type === 'attack_resolved' &&
      ev.actorUid === actorUid &&
      ev.skillId === skillId &&
      ev.targetUid === targetUid
    ) {
      total += ev.damage + ev.blockedByShield;
    }
  }
  return total;
}

// =============================================================================
// 1. Exact Integer Damage Parity vs Live Engine Execution (`step`)
// =============================================================================

describe('Track E — Battle Skill Impact Preview Integer Parity', () => {
  const baseBattle = walkIntoFirstBattle(20261129);

  it('matches step() damage bit-for-bit across all 5 WuXing elements (1.35x advantage, 0.75x disadvantage, 1.0x neutral)', () => {
    const cases: readonly {
      readonly skillId: string;
      readonly attackElement: Element;
      readonly advDefender: Element;
      readonly disDefender: Element;
      readonly neuDefender: Element;
    }[] = [
      { skillId: 'corrode_rend', attackElement: 'metal', advDefender: 'wood', disDefender: 'fire', neuDefender: 'water' },
      { skillId: 'corrode_spore', attackElement: 'wood', advDefender: 'earth', disDefender: 'metal', neuDefender: 'fire' },
      { skillId: 'seal_etch', attackElement: 'earth', advDefender: 'water', disDefender: 'wood', neuDefender: 'metal' },
      { skillId: 'echo_ripple', attackElement: 'water', advDefender: 'fire', disDefender: 'earth', neuDefender: 'wood' },
      { skillId: 'ember_kindle', attackElement: 'fire', advDefender: 'metal', disDefender: 'water', neuDefender: 'earth' },
    ];

    for (const c of cases) {
      const matchups: readonly {
        readonly defenderElement: Element;
        readonly expectedTag: string | null;
        readonly expectedTone: 'advantage' | 'disadvantage' | 'neutral';
      }[] = [
        { defenderElement: c.advDefender, expectedTag: '克制 1.35×', expectedTone: 'advantage' },
        { defenderElement: c.disDefender, expectedTag: '被克 0.75×', expectedTone: 'disadvantage' },
        { defenderElement: c.neuDefender, expectedTag: null, expectedTone: 'neutral' },
      ];

      for (const m of matchups) {
        const state = makeBattleState(
          baseBattle,
          { clan: 'corrode', element: c.attackElement, atk: 17, skillIds: [c.skillId] },
          [{ element: m.defenderElement, def: 13, hp: 180, maxHp: 180, shield: 0 }],
        );
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        const slot = vm.battle?.activeSkills?.[0];
        expect(slot?.impactPreview).toBeDefined();
        expect(slot?.impactPreview?.matchupTag).toBe(m.expectedTag);
        expect(slot?.impactPreview?.matchupTone).toBe(m.expectedTone);

        const predicted = parseSinglePreviewDamage(slot!.impactPreview!.effectSummary);
        const next = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
        const actual = sumActualSkillDamageByTarget(
          next,
          state.party.members[0]!.uid,
          c.skillId,
          state.battle!.enemies[0]!.uid,
        );
        expect(
          predicted,
          `${c.skillId} (${c.attackElement} -> ${m.defenderElement}) preview must equal engine damage`,
        ).toBe(actual);
      }
    }
  });

  it('matches step() exact damage for back-row auto-snipe (100%), manual [Tab] back-row single-target (60%), manual front override, and enemy_all AoE (85% back)', () => {
    // Active ally has [J] echo_bell (back-snipe, 2 hits, metal), [K] corrode_spore (single, wood), [L] corrode_miasma (enemy_all, water)
    const state = makeBattleState(
      baseBattle,
      {
        clan: 'echo',
        element: 'metal',
        atk: 18,
        charge: 4,
        skillIds: ['echo_bell', 'corrode_spore', 'corrode_miasma'],
      },
      [
        { uid: 'foe_front', speciesId: 'seal_stele', row: 'front', element: 'earth', def: 14, hp: 180, maxHp: 180, shield: 0 },
        { uid: 'foe_back', speciesId: 'seal_slip', row: 'back', element: 'wood', def: 10, hp: 180, maxHp: 180, shield: 13 },
      ],
    );

    // 1. Default (no manual target selection):
    //    [J] echo_bell auto-snipes back foe (seal_slip, wood -> metal counters wood 1.35x, 100% row weight, breaks 13 shield!)
    //    [K] corrode_spore targets front foe (seal_stele, earth -> wood counters earth 1.35x)
    //    [L] corrode_miasma hits BOTH enemies (front 100%, back 85%!)
    const vmDefault = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    const [slotJ, slotK, slotL] = vmDefault.battle!.activeSkills!;

    expect(slotJ?.impactPreview?.targetSummary).toBe('命中 简印兽·后排');
    expect(slotJ?.impactPreview?.matchupTag).toBe('克制 1.35×');
    expect(slotJ?.impactPreview?.matchupTone).toBe('advantage');
    expect(slotJ?.impactPreview?.effectSummary).toContain('破盾 13→0');

    const nextJ = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const actualJ = sumActualSkillDamageByTarget(nextJ, state.party.members[0]!.uid, 'echo_bell', 'foe_back');
    expect(parseSinglePreviewDamage(slotJ!.impactPreview!.effectSummary)).toBe(actualJ);

    expect(slotK?.impactPreview?.targetSummary).toBe('命中 碑印兽·前排');
    expect(slotK?.impactPreview?.matchupTag).toBe('克制 1.35×');
    const nextKFront = step(state, { type: 'use_skill', skillIndex: 1, targetIndex: 0 }, CONTENT_PACK);
    const actualKFront = sumActualSkillDamageByTarget(nextKFront, state.party.members[0]!.uid, 'corrode_spore', 'foe_front');
    expect(parseSinglePreviewDamage(slotK!.impactPreview!.effectSummary)).toBe(actualKFront);

    expect(slotL?.impactPreview?.targetSummary).toBe('命中 敌方全体(2)');
    expect(slotL?.impactPreview?.matchupTag).toBe('被克 1/2');
    expect(slotL?.impactPreview?.matchupTone).toBe('disadvantage');
    expect(slotL?.impactPreview?.effectSummary).toContain('+1 虚弱');
    const nextL = step(state, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const actualLFront = sumActualSkillDamageByTarget(nextL, state.party.members[0]!.uid, 'corrode_miasma', 'foe_front');
    const actualLBack = sumActualSkillDamageByTarget(nextL, state.party.members[0]!.uid, 'corrode_miasma', 'foe_back');
    expect(parseAoePreviewDamages(slotL!.impactPreview!.effectSummary)).toEqual([actualLFront, actualLBack]);

    // 2. [Tab] selects back-row enemy (selectedTargetIndex: 1):
    //    - BindingTelemetryView exposes full back-target telemetry (wood, back, shield 13, hp/maxHp)
    //    - [K] corrode_spore now targets back foe with 60% back-row mitigation!
    const vmBackSelected = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(vmBackSelected.battle?.binding?.targetName).toBe('简印兽');
    expect(vmBackSelected.battle?.binding?.targetElement).toBe('wood');
    expect(vmBackSelected.battle?.binding?.targetRow).toBe('back');
    expect(vmBackSelected.battle?.binding?.targetShield).toBe(13);
    expect(vmBackSelected.battle?.binding?.targetHp).toBe(180);
    expect(vmBackSelected.battle?.binding?.targetMaxHp).toBe(180);

    const slotKBack = vmBackSelected.battle!.activeSkills![1]!;
    expect(slotKBack.impactPreview?.targetSummary).toBe('命中 简印兽·后排');
    expect(slotKBack.impactPreview?.matchupTag).toBeNull(); // wood vs wood = neutral
    expect(slotKBack.impactPreview?.matchupTone).toBe('neutral');
    const nextKBack = step(state, { type: 'use_skill', skillIndex: 1, targetIndex: 1 }, CONTENT_PACK);
    const actualKBack = sumActualSkillDamageByTarget(nextKBack, state.party.members[0]!.uid, 'corrode_spore', 'foe_back');
    const predictedKBack = parseSinglePreviewDamage(slotKBack.impactPreview!.effectSummary);
    expect(predictedKBack).toBe(actualKBack);
    expect(predictedKBack).toBeLessThan(actualKFront);

    // 3. Manual override back to front (selectedTargetIndex: 0) overrides [J] echo_bell onto front foe
    const vmManualFront = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 0,
    });
    const slotJFront = vmManualFront.battle!.activeSkills![0]!;
    expect(slotJFront.impactPreview?.targetSummary).toBe('命中 碑印兽·前排');
    const nextJFront = step(state, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, CONTENT_PACK);
    const actualJFront = sumActualSkillDamageByTarget(nextJFront, state.party.members[0]!.uid, 'echo_bell', 'foe_front');
    expect(parseSinglePreviewDamage(slotJFront.impactPreview!.effectSummary)).toBe(actualJFront);
  });

  it('matches step() exact damage across shield absorption, shield break, pierceShield, strip_shield, corrode armor shred, vulnerable, weakness, ember recoil+detonate, and combat relics', () => {
    // A. Corrode armor shred + vulnerable + attacker weakness
    const shredState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 19, weakness: 2, skillIds: ['corrode_spore'] },
      [{
        element: 'water',
        def: 20,
        hp: 180,
        maxHp: 180,
        shield: 10,
        statuses: [
          { id: 'corrode', stacks: 4, duration: 3 },
          { id: 'vulnerable', stacks: 2, duration: 2 },
        ],
      }],
    );
    const shredVm = projectRunStateToViewModel(shredState, { content: CONTENT_PACK });
    const shredPreview = shredVm.battle!.activeSkills![0]!.impactPreview!;
    const shredNext = step(shredState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const shredActual = sumActualSkillDamageByTarget(
      shredNext,
      shredState.party.members[0]!.uid,
      'corrode_spore',
      shredState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(shredPreview.effectSummary)).toBe(shredActual);
    expect(shredPreview.effectSummary).toContain('破盾 10→0');

    // Compare against 0 corrode stacks: preview must reflect armor shred boost!
    const noCorrodeState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 19, weakness: 2, skillIds: ['corrode_spore'] },
      [{
        element: 'water',
        def: 20,
        hp: 180,
        maxHp: 180,
        shield: 40,
        statuses: [{ id: 'vulnerable', stacks: 2, duration: 2 }],
      }],
    );
    const noCorrodePreview = projectRunStateToViewModel(noCorrodeState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    const noCorrodeDmg = parseSinglePreviewDamage(noCorrodePreview.effectSummary);
    expect(shredActual).toBeGreaterThan(noCorrodeDmg);
    expect(noCorrodePreview.effectSummary).toContain(`削盾 40→${40 - noCorrodeDmg}`);

    // B. pierceShield skill (uni_cinder_thrust) against shielded enemy
    const pierceState = makeBattleState(
      baseBattle,
      { clan: 'ember', element: 'fire', atk: 15, hp: 90, maxHp: 120, skillIds: ['uni_cinder_thrust'] },
      [{ element: 'metal', def: 12, hp: 180, maxHp: 180, shield: 25 }],
    );
    const piercePreview = projectRunStateToViewModel(pierceState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    const pierceNext = step(pierceState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const pierceActual = sumActualSkillDamageByTarget(
      pierceNext,
      pierceState.party.members[0]!.uid,
      'uni_cinder_thrust',
      pierceState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(piercePreview.effectSummary)).toBe(pierceActual);
    expect(piercePreview.effectSummary).toContain(`穿盾 ${pierceActual}`);
    expect(pierceNext.battle!.enemies[0]!.shield).toBe(25);

    // C. strip_shield + damage skill (corrode_dissolve) breaking shield
    const stripState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 16, charge: 2, skillIds: ['corrode_dissolve'] },
      [{ element: 'earth', def: 14, hp: 180, maxHp: 180, shield: 30 }],
    );
    const stripPreview = projectRunStateToViewModel(stripState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    const stripNext = step(stripState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const stripActual = sumActualSkillDamageByTarget(
      stripNext,
      stripState.party.members[0]!.uid,
      'corrode_dissolve',
      stripState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(stripPreview.effectSummary)).toBe(stripActual);
    expect(stripPreview.effectSummary).toContain('破盾 30→0');

    // D. Ember hp_pct recoil + self-detonate ember (ember_chill: pierce 18 + detonate ember*9)
    //    Verifies hp_pct recoil updates missingHpBp BEFORE damage AND ember stacks clear BEFORE detonate hit!
    const emberState = makeBattleState(
      baseBattle,
      {
        clan: 'ember',
        element: 'water',
        atk: 18,
        hp: 100,
        maxHp: 100,
        statuses: [{ id: 'ember', stacks: 3, duration: 3 }],
        skillIds: ['ember_chill'],
      },
      [{ element: 'fire', def: 12, hp: 200, maxHp: 200, shield: 15 }],
    );
    const emberPreview = projectRunStateToViewModel(emberState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    const emberNext = step(emberState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const emberActual = sumActualSkillDamageByTarget(
      emberNext,
      emberState.party.members[0]!.uid,
      'ember_chill',
      emberState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(emberPreview.effectSummary)).toBe(emberActual);
    expect(emberPreview.matchupTag).toBe('克制 1.35×');
    expect(emberPreview.effectSummary).toContain('破盾 15→0');

    // E. Target-detonate corrode (corrode_bloom: clears target corrode BEFORE detonate damage calc + +3 weakness)
    const bloomState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 16, skillIds: ['corrode_bloom'] },
      [{
        element: 'earth',
        def: 18,
        hp: 200,
        maxHp: 200,
        shield: 0,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      }],
    );
    const bloomPreview = projectRunStateToViewModel(bloomState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    const bloomNext = step(bloomState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const bloomActual = sumActualSkillDamageByTarget(
      bloomNext,
      bloomState.party.members[0]!.uid,
      'corrode_bloom',
      bloomState.battle!.enemies[0]!.uid,
    );
    expect(parseSinglePreviewDamage(bloomPreview.effectSummary)).toBe(bloomActual);
    expect(bloomPreview.effectSummary).toContain('+3 虚弱');

    // F. Combat relic offenseBp modifier parity
    const damageRelic = CONTENT_PACK.relics.find((r) =>
      r.effects.some((e) => e.hook === 'on_hit' && e.op.op === 'add_damage_bp' && e.clanFilter === undefined && e.elementFilter === undefined),
    );
    if (damageRelic) {
      const relicState = makeBattleState(
        baseBattle,
        { clan: 'seal', element: 'earth', atk: 17, skillIds: ['seal_etch'] },
        [{ element: 'water', def: 12, hp: 180, maxHp: 180, shield: 0 }],
        {
          relics: [
            { id: damageRelic.id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          ],
        },
      );
      const relicPreview = projectRunStateToViewModel(relicState, { content: CONTENT_PACK })
        .battle!.activeSkills![0]!.impactPreview!;
      const relicNext = step(relicState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const relicActual = sumActualSkillDamageByTarget(
        relicNext,
        relicState.party.members[0]!.uid,
        'seal_etch',
        relicState.battle!.enemies[0]!.uid,
      );
      expect(parseSinglePreviewDamage(relicPreview.effectSummary)).toBe(relicActual);
    }

    // G. Legacy strip_shield (1.5x shield break) & fallback basic_strike/probe_weakness without structured effects[]
    const legacyStripDef: SkillDef = {
      id: 'test_legacy_strip',
      name: '裂盾测试',
      description: '遗留破盾测试技',
      element: 'metal',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'strip_shield',
      power: 100,
      cost: { type: 'none', amount: 0 },
    };
    const legacyPack: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, legacyStripDef],
    };
    const legacyState = makeBattleState(
      baseBattle,
      { clan: 'seal', element: 'metal', atk: 16, skillIds: ['test_legacy_strip'] },
      [{ element: 'wood', def: 10, hp: 180, maxHp: 180, shield: 18 }],
    );
    const legacyPreview = projectRunStateToViewModel(legacyState, { content: legacyPack })
      .battle!.activeSkills![0]!.impactPreview!;
    const legacyNext = step(legacyState, { type: 'use_skill', skillIndex: 0 }, legacyPack);
    const legacyAttack = legacyNext.lastEvents.find((e) => e.type === 'attack_resolved');
    expect(legacyAttack?.type).toBe('attack_resolved');
    expect(legacyNext.battle!.enemies[0]!.shield).toBe(0);
    expect(legacyPreview.effectSummary).toContain('破盾 18→0');

    const fallbackState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'water', atk: 18, skillIds: [] },
      [{ element: 'fire', def: 12, hp: 180, maxHp: 180, shield: 0 }],
    );
    const fallbackVm = projectRunStateToViewModel(fallbackState, { content: CONTENT_PACK });
    const basicPreview = fallbackVm.battle!.activeSkills![0]!.impactPreview!;
    const probePreview = fallbackVm.battle!.activeSkills![1]!.impactPreview!;
    const nextBasic = step(fallbackState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const nextProbe = step(fallbackState, { type: 'use_skill', skillIndex: 1 }, CONTENT_PACK);
    expect(parseSinglePreviewDamage(basicPreview.effectSummary)).toBe(
      sumActualSkillDamageByTarget(nextBasic, fallbackState.party.members[0]!.uid, 'basic_strike', fallbackState.battle!.enemies[0]!.uid),
    );
    expect(parseSinglePreviewDamage(probePreview.effectSummary)).toBe(
      sumActualSkillDamageByTarget(nextProbe, fallbackState.party.members[0]!.uid, 'probe_weakness', fallbackState.battle!.enemies[0]!.uid),
    );
    expect(probePreview.effectSummary).toContain('+1 虚弱');
  });

  it('accurately previews zero-damage support/debuff skills (uni_moss_dew, seal_bulwark, echo_lullaby, 0-stack echo_shatter) without "约 0 伤" and keeps projection 100% pure', () => {
    const state = makeBattleState(
      baseBattle,
      {
        clan: 'seal',
        element: 'earth',
        charge: 4,
        skillIds: ['uni_moss_dew', 'seal_bulwark', 'echo_lullaby'],
      },
      [{ element: 'water', def: 12, hp: 120, maxHp: 120, shield: 14 }],
    );
    const hashBefore = stateHash(state);
    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(stateHash(state)).toBe(hashBefore);

    const [dew, bulwark, lullaby] = vm.battle!.activeSkills!;

    expect(dew?.impactPreview?.targetSummary).toBe('作用于 碑印兽·前排');
    expect(dew?.impactPreview?.matchupTag).toBeNull();
    expect(dew?.impactPreview?.matchupTone).toBe('neutral');
    expect(dew?.impactPreview?.effectSummary).toBe('零伤 · +2 虚弱 · 敌意 -10 · 回血 +12');
    expect(dew?.impactPreview?.effectSummary).not.toContain('约 0 伤');

    expect(bulwark?.impactPreview?.targetSummary).toBe('作用于 自身');
    expect(bulwark?.impactPreview?.matchupTag).toBeNull();
    expect(bulwark?.impactPreview?.matchupTone).toBe('neutral');
    expect(bulwark?.impactPreview?.effectSummary).toContain('护盾 +22');
    expect(bulwark?.impactPreview?.effectSummary).not.toContain('约 0 伤');

    expect(lullaby?.impactPreview?.targetSummary).toBe('作用于 我方全队');
    expect(lullaby?.impactPreview?.matchupTag).toBeNull();
    expect(lullaby?.impactPreview?.matchupTone).toBe('neutral');
    expect(lullaby?.impactPreview?.effectSummary).toContain('回血 +16');
    expect(lullaby?.impactPreview?.effectSummary).toContain('充能 +1');
    expect(lullaby?.impactPreview?.effectSummary).toContain('敌意 -14');
    expect(lullaby?.impactPreview?.effectSummary).not.toContain('约 0 伤');

    // 0-stack detonate skill (echo_shatter) warns player clearly instead of showing "约 0 伤"
    const shatterState = makeBattleState(
      baseBattle,
      { clan: 'echo', element: 'earth', charge: 4, skillIds: ['echo_shatter'] },
      [{ element: 'water', def: 12, hp: 120, maxHp: 120, shield: 0, statuses: [] }],
    );
    const shatterPreview = projectRunStateToViewModel(shatterState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    expect(shatterPreview.matchupTag).toBeNull();
    expect(shatterPreview.effectSummary).toContain('零伤（无鸣可爆）');
    expect(shatterPreview.effectSummary).toContain('+1 虚弱');

    // Explore phase omits impactPreview cleanly
    const exploreRun = createRun(20261129, {
      starterParty: [{ speciesId: 'echo_eave' }],
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const exploreVm = projectRunStateToViewModel(exploreRun, { content: CONTENT_PACK });
    expect(exploreVm.phase).toBe('explore');
    expect(exploreVm.party[0]?.skills?.[0]?.impactPreview).toBeUndefined();
  });

  it('achieves 100% exact integer damage parity with step() across EVERY active skill in CONTENT_PACK.skills (dual-enemy + pre-seeded stacks)', () => {
    const activeSkills = CONTENT_PACK.skills.filter((sk) => sk.trigger === 'active');
    expect(activeSkills.length).toBeGreaterThanOrEqual(40);

    for (const sk of activeSkills) {
      const state = makeBattleState(
        baseBattle,
        {
          clan: sk.clan ?? 'corrode',
          element: sk.element,
          atk: 17,
          hp: 120,
          maxHp: 140,
          charge: 4,
          statuses: [{ id: 'ember', stacks: 3, duration: 3 }],
          skillIds: [sk.id],
        },
        [
          {
            uid: 'cat_front',
            speciesId: 'seal_stele',
            row: 'front',
            element: 'earth',
            def: 14,
            hp: 300,
            maxHp: 300,
            shield: 12,
            statuses: [
              { id: 'corrode', stacks: 3, duration: 3 },
              { id: 'seal', stacks: 3, duration: 3 },
              { id: 'echo', stacks: 3, duration: 3 },
            ],
          },
          {
            uid: 'cat_back',
            speciesId: 'seal_slip',
            row: 'back',
            element: 'wood',
            def: 11,
            hp: 300,
            maxHp: 300,
            shield: 8,
            statuses: [
              { id: 'corrode', stacks: 2, duration: 3 },
              { id: 'seal', stacks: 2, duration: 3 },
              { id: 'echo', stacks: 2, duration: 3 },
            ],
          },
        ],
      );

      const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
      const slot = vm.battle?.activeSkills?.[0];
      expect(slot?.castable, `${sk.id} should be castable in catalog parity harness`).toBe(true);
      const preview = slot?.impactPreview;
      expect(preview, `${sk.id} must produce impactPreview`).toBeDefined();
      expect(preview!.targetSummary.length).toBeGreaterThan(0);
      expect(preview!.effectSummary.length).toBeGreaterThan(0);
      expect(preview!.effectSummary).not.toContain('约 0 伤');
      expect(preview!.effectSummary).not.toContain('NaN');

      const next = step(state, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
      const actorUid = state.party.members[0]!.uid;
      const frontActual = sumActualSkillDamageByTarget(next, actorUid, sk.id, 'cat_front');
      const backActual = sumActualSkillDamageByTarget(next, actorUid, sk.id, 'cat_back');

      if (sk.target === 'enemy_all') {
        if (frontActual > 0 || backActual > 0) {
          expect(
            parseAoePreviewDamages(preview!.effectSummary),
            `${sk.id} AoE preview must equal [front, back] step() damage`,
          ).toEqual([frontActual, backActual]);
        } else {
          expect(preview!.matchupTag).toBeNull();
          expect(preview!.effectSummary).toContain('零伤');
        }
      } else if (sk.target === 'enemy_active') {
        const expectedTargetUid = sk.rowTarget === 'back' ? 'cat_back' : 'cat_front';
        const actual = expectedTargetUid === 'cat_back' ? backActual : frontActual;
        if (actual > 0) {
          expect(
            parseSinglePreviewDamage(preview!.effectSummary),
            `${sk.id} single-target preview must equal step() damage`,
          ).toBe(actual);
        } else {
          expect(preview!.matchupTag).toBeNull();
          expect(preview!.effectSummary).toContain('零伤');
        }
      } else {
        expect(frontActual).toBe(0);
        expect(backActual).toBe(0);
        expect(preview!.matchupTag).toBeNull();
      }
    }
  });
});

// =============================================================================
// 2. HUD DOM Rendering, Memoization, CSS Hygiene & Originality Checks
// =============================================================================

describe('Track E — HUD .nc-skill-popover-impact & .nc-binding-target-meta DOM + CSS', () => {
  const baseBattle = walkIntoFirstBattle(20261129);

  it('renders .nc-skill-popover-impact and .nc-binding-target-meta cleanly, updates live on [Tab] back-row selection, and memoizes steady frames', () => {
    activeDom = installFakeDom();
    const state = makeBattleState(
      baseBattle,
      {
        clan: 'echo',
        element: 'metal',
        atk: 18,
        charge: 4,
        skillIds: ['echo_bell', 'corrode_spore', 'uni_moss_dew'],
      },
      [
        { uid: 'foe_front', speciesId: 'seal_stele', row: 'front', element: 'earth', def: 12, hp: 120, maxHp: 120, shield: 14 },
        { uid: 'foe_back', speciesId: 'seal_slip', row: 'back', element: 'wood', def: 10, hp: 90, maxHp: 110, shield: 13 },
      ],
    );

    const hud = mountHud(activeDom.host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onCycleTarget: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });

    // 1. Default front-selected frame
    const vmFront = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    hud.update(vmFront, { isPreview: false });

    const targetMeta = activeDom.host.findByClass('nc-binding-target-meta')!;
    expect(targetMeta.hidden).toBe(false);
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.earth}行 · 前排 · 盾14`);
    expect(targetMeta.classList.contains('nc-binding-target-meta--back')).toBe(false);
    expect(targetMeta.title).toContain('气血 120/120');

    // Hover [J] (echo_bell: auto-snipes back row wood enemy -> metal advantage 1.35x)
    const actionsEl = activeDom.host.findByClass('nc-battle-actions')!;
    const skillSlots = activeDom.host.findAll((el) => el.classList.contains('nc-skill-slot'));
    actionsEl.dispatch('mouseover', { target: skillSlots[0]! });

    const popover = activeDom.host.findByClass('nc-skill-popover')!;
    const impactEl = popover.findByClass('nc-skill-popover-impact')!;
    const impactTarget = popover.findByClass('nc-skill-impact-target')!;
    const impactMatchup = popover.findByClass('nc-skill-impact-matchup')!;
    const impactEffect = popover.findByClass('nc-skill-impact-effect')!;

    expect(popover.hidden).toBe(false);
    expect(popover.classList.contains('nc-skill-popover--has-impact')).toBe(true);
    expect(impactEl.hidden).toBe(false);
    expect(impactTarget.textContent).toBe('命中 简印兽·后排');
    expect(impactMatchup.hidden).toBe(false);
    expect(impactMatchup.textContent).toBe('▲ 克制 1.35×');
    expect(impactMatchup.classList.contains('nc-skill-impact-matchup--advantage')).toBe(true);
    expect(impactEffect.textContent).toContain('破盾 13→0');

    // Preserves R11 DOM child indices (head=0, status=1, desc=2, impact=3)
    const childClasses = popover.children.map((c) => c.className);
    expect(childClasses[0]).toContain('nc-skill-pop-head');
    expect(childClasses[1]).toContain('nc-skill-pop-status');
    expect(childClasses[2]).toContain('nc-skill-pop-desc');
    expect(childClasses[3]).toContain('nc-skill-popover-impact');

    // Memoization check: repeated unchanged hud.update() performs ZERO extra DOM writes on meta & impact
    const metaWritesBefore = targetMeta.textContentWrites;
    const effectWritesBefore = impactEffect.textContentWrites;
    hud.update(vmFront, { isPreview: false });
    expect(targetMeta.textContentWrites).toBe(metaWritesBefore);
    expect(impactEffect.textContentWrites).toBe(effectWritesBefore);

    // 2. Pin [K] via [I] cycle (corrode_spore: currently targets front earth enemy -> wood advantage 1.35x)
    // (Unpinned mouseover popovers auto-close on [Tab] target switch since R49-Fix-B, while [I]-pinned popovers live-update!)
    hud.cycleSkillInspect?.(); // cycles from slot 0 (hovered) -> slot 1 ([K]) pinned!
    expect(popover.hidden).toBe(false);
    expect(impactTarget.textContent).toBe('命中 碑印兽·前排');
    expect(impactMatchup.hidden).toBe(false);
    expect(impactMatchup.textContent).toBe('▲ 克制 1.35×');

    // 3. Simulate [Tab] selecting back-row enemy while [I]-pinned [K] popover stays open!
    const vmBack = projectRunStateToViewModel(state, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    hud.update(vmBack, { isPreview: false });

    // Binding bar target meta immediately updates to back enemy (wood · 后60%·越排满 · 盾13 since [J] echo_bell snipes back row + dashed back class)
    expect(targetMeta.hidden).toBe(false);
    expect(targetMeta.textContent).toBe(`${ELEMENT_LABELS.wood}行 · 后60%·越排满 · 盾13`);
    expect(targetMeta.classList.contains('nc-binding-target-meta--back')).toBe(true);
    expect(targetMeta.title).toContain('后排');
    expect(targetMeta.title).toContain('气血 90/110');

    // Open [I]-pinned [K] popover live-updates to back enemy (wood vs wood = neutral -> matchup hidden!)
    expect(popover.hidden).toBe(false);
    expect(impactTarget.textContent).toBe('命中 简印兽·后排');
    expect(impactMatchup.hidden).toBe(true);
    expect(impactEffect.textContent).toContain('削盾 13→');

    // 4. Hover [L] (uni_moss_dew: zero-damage support skill)
    actionsEl.dispatch('mouseover', { target: skillSlots[2]! });
    expect(impactTarget.textContent).toBe('作用于 简印兽·后排');
    expect(impactMatchup.hidden).toBe(true);
    expect(impactEffect.textContent).toBe('零伤 · +2 虚弱 · 敌意 -10 · 回血 +12');

    // 5. Disadvantage matchup renders ▼ symbol + dashed modifier class
    const disState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 16, skillIds: ['corrode_spore'] },
      [{ uid: 'foe_metal', speciesId: 'echo_eave', row: 'front', element: 'metal', def: 12, hp: 120, maxHp: 120, shield: 0 }],
    );
    hud.update(projectRunStateToViewModel(disState, { content: CONTENT_PACK }), { isPreview: false });
    actionsEl.dispatch('mouseover', { target: skillSlots[0]! });
    expect(impactMatchup.hidden).toBe(false);
    expect(impactMatchup.textContent).toBe('▼ 被克 0.75×');
    expect(impactMatchup.classList.contains('nc-skill-impact-matchup--disadvantage')).toBe(true);

    // 6. Transition out of battle hides target meta, clears aria-label, and closes skill popover cleanly
    const exploreVm: UiViewModel = {
      ...vmBack,
      phase: 'explore',
      battle: null,
    };
    hud.update(exploreVm, { isPreview: false });
    expect(targetMeta.hidden).toBe(true);
    expect(targetMeta.getAttribute('aria-label')).toBeNull();
    expect(popover.hidden).toBe(true);
    expect(popover.classList.contains('nc-skill-popover--has-impact')).toBe(false);

    hud.destroy();
  });

  it('RedTeam R1 regressions: caps previewed weakness at 5 (P2-2), enforces 720p <=122px back-row mini-plate clearance (P2-1), inline-block ellipsis on target meta (P2-3), and NaN-safe selectedTargetIndex HP guards', () => {
    // P2-2a: uni_moss_dew (2) + relic_fracture_mirror (+3) + relic_well_chime (+1) -> hard-capped at +5 虚弱
    const dewStackedState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', skillIds: ['uni_moss_dew'] },
      [{ element: 'earth', def: 12, hp: 140, maxHp: 140, shield: 0, weakness: 0 }],
      {
        relics: [
          { id: 'relic_fracture_mirror', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_well_chime', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      },
    );
    const dewStackedPreview = projectRunStateToViewModel(dewStackedState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    expect(dewStackedPreview.effectSummary).toContain('+5 虚弱');
    expect(dewStackedPreview.effectSummary).not.toContain('+6 虚弱');
    const dewStackedNext = step(dewStackedState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(dewStackedNext.battle!.enemies[0]!.weakness).toBe(5);

    // P2-2b: corrode_bloom (detonate 2 corrode + apply_status 1) + relic_fracture_mirror (+3) -> capped at +5 虚弱
    const bloomStackedState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 16, skillIds: ['corrode_bloom'] },
      [{
        element: 'earth',
        def: 14,
        hp: 240,
        maxHp: 240,
        shield: 0,
        weakness: 0,
        statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
      }],
      {
        relics: [
          { id: 'relic_fracture_mirror', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
      },
    );
    const bloomStackedPreview = projectRunStateToViewModel(bloomStackedState, { content: CONTENT_PACK })
      .battle!.activeSkills![0]!.impactPreview!;
    expect(bloomStackedPreview.effectSummary).toContain('+5 虚弱');
    expect(bloomStackedPreview.effectSummary).not.toMatch(/\+[6-9]\s*虚弱/);
    const bloomStackedNext = step(bloomStackedState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(bloomStackedNext.battle!.enemies[0]!.weakness).toBe(5);

    // P2-2c: Stacked on_break weakness relics breaking shield never exceed +5 虚弱
    const breakRelicIds = CONTENT_PACK.relics
      .filter((r) => r.effects.some((e) => e.hook === 'on_break' && e.op.op === 'apply_weakness' && e.op.target === 'enemy'))
      .map((r) => r.id);
    if (breakRelicIds.length > 0) {
      const breakStackedState = makeBattleState(
        baseBattle,
        { clan: 'corrode', element: 'metal', atk: 20, skillIds: ['corrode_rend'] },
        [{ element: 'wood', def: 10, hp: 180, maxHp: 180, shield: 5, weakness: 0 }],
        {
          relics: [
            ...breakRelicIds,
            ...breakRelicIds,
            ...breakRelicIds,
            ...breakRelicIds,
          ].map((id) => ({ id, active: true, charges: 0, maxCharges: null, triggeredCount: 0 })),
        },
      );
      const breakPreview = projectRunStateToViewModel(breakStackedState, { content: CONTENT_PACK })
        .battle!.activeSkills![0]!.impactPreview!;
      expect(breakPreview.effectSummary).not.toMatch(/\+(?:[6-9]|\d{2,})\s*虚弱/);
    }

    // Minor hardening: NaN/non-finite HP on selectedTargetIndex falls back to living enemy cleanly
    const nanTargetState = makeBattleState(
      baseBattle,
      { clan: 'corrode', element: 'wood', atk: 16, skillIds: ['corrode_spore'] },
      [
        { uid: 'foe_alive', speciesId: 'seal_stele', row: 'front', element: 'earth', hp: 120, maxHp: 120 },
        { uid: 'foe_nan', speciesId: 'seal_slip', row: 'back', element: 'wood', hp: Number.POSITIVE_INFINITY, maxHp: 100 },
      ],
    );
    const nanVm = projectRunStateToViewModel(nanTargetState, {
      content: CONTENT_PACK,
      selectedTargetIndex: 1,
    });
    expect(nanVm.battle?.binding?.targetInstanceId).toBe('foe_alive');
    expect(nanVm.battle?.activeSkills?.[0]?.impactPreview?.targetSummary).toBe('命中 碑印兽·前排');

    // P2-1 + P2-3 CSS regressions
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');
    const extractMediaBlock = (source: string, headerRe: RegExp): string => {
      const m = headerRe.exec(source);
      if (!m || m.index === undefined) return '';
      const open = source.indexOf('{', m.index);
      if (open < 0) return '';
      let depth = 0;
      for (let i = open; i < source.length; i += 1) {
        if (source[i] === '{') depth += 1;
        else if (source[i] === '}') {
          depth -= 1;
          if (depth === 0) return source.slice(open + 1, i);
        }
      }
      return '';
    };

    // P2-1 + R44-R2: Base rule keeps 164px (>780px), while @media (max-height: 780px) caps <= 122px to clear back mini-plate (444px)!
    const baseImpactMatch = /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/.exec(css);
    expect(baseImpactMatch?.[1]).toMatch(/max-height:\s*164px/);

    const block780 = extractMediaBlock(css, /@media\s*\(\s*max-height:\s*780px\s*\)/);
    const impact780Match = /\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{([^}]*)\}/.exec(block780);
    expect(impact780Match).not.toBeNull();
    const maxH780 = /max-height:\s*(\d+)px/.exec(impact780Match![1]!)?.[1];
    expect(Number.parseInt(maxH780 ?? '999', 10)).toBeLessThanOrEqual(122);
    expect(impact780Match![1]).not.toMatch(/overflow-y:\s*auto/);
    expect(impact780Match![1]).toMatch(/padding:\s*5px\s+9px/);
    expect(impact780Match![1]).toMatch(/gap:\s*2px/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-popover-impact\s*\{[^}]*padding:\s*2px\s+6px/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*2/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\s+\.nc-skill-pop-desc\s*\{[^}]*line-clamp:\s*2/);
    expect(block780).toMatch(/\.nc-skill-popover--has-impact\.nc-skill-popover--impact-compact\s+\.nc-skill-pop-desc\s*\{[^}]*-webkit-line-clamp:\s*3/);

    // P2-3: .nc-binding-target-meta uses inline-block (never inline-flex) so text-overflow: ellipsis actually works
    const metaBlock = /\.nc-binding-target-meta\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(metaBlock).toMatch(/display:\s*inline-block/);
    expect(metaBlock).toMatch(/vertical-align:\s*middle/);
    expect(metaBlock).toMatch(/flex:\s*0\s+1\s+auto/);
    expect(metaBlock).not.toMatch(/display:\s*inline-flex/);
  });

  it('enforces >=12px typography, 164px impact-popover height cap, colorblind-safe CSS cues, WCAG AA palette contrast, and zero forbidden terms across all owned files', () => {
    const css = fs.readFileSync(path.resolve('src/ui/styles.css'), 'utf8');

    expect(css).toMatch(/\.nc-skill-popover\.nc-skill-popover--has-impact\s*\{[^}]*max-height:\s*164px/);
    expect(css).toMatch(/\.nc-skill-popover-impact\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/);
    expect(css).toMatch(/\.nc-skill-impact-matchup--advantage\s*\{[^}]*border-style:\s*solid/);
    expect(css).toMatch(/\.nc-skill-impact-matchup--disadvantage\s*\{[^}]*border-style:\s*dashed/);
    expect(css).toMatch(/\.nc-binding-target-meta\s*\{[^}]*font-size:\s*var\(--nc-fs-xs\)/);
    expect(css).toMatch(/\.nc-binding-target-meta--back\s*\{[^}]*border-style:\s*dashed/);

    // Minimum font floor >= 12px across entire stylesheet
    const strippedCss = css.replace(/\/\*[\s\S]*?\*\//g, '');
    for (const m of strippedCss.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/gi)) {
      expect(Number.parseFloat(m[1] ?? '0')).toBeGreaterThanOrEqual(12);
    }

    // Verify WCAG AA contrast of key text/border palette tokens used in impact strip & target meta
    const relativeLuminance = (hex: string): number => {
      const clean = hex.replace('#', '');
      const toLin = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      const r = toLin(Number.parseInt(clean.slice(0, 2), 16));
      const g = toLin(Number.parseInt(clean.slice(2, 4), 16));
      const b = toLin(Number.parseInt(clean.slice(4, 6), 16));
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const contrastRatio = (fg: string, bg: string): number => {
      const l1 = relativeLuminance(fg);
      const l2 = relativeLuminance(bg);
      return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
    };

    expect(contrastRatio(PALETTE.textPrimary, PALETTE.bgPanel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.amberBright, PALETTE.bgPanel)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.jadeBright, '#0E2226')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.dangerCoral, '#2A141C')).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(PALETTE.borderStrong, PALETTE.inkDeep)).toBeGreaterThanOrEqual(3.0);

    // Zero forbidden originality terms across all Track E owned files
    const ownedFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
      'tests/battle-skill-preview.test.ts',
    ];
    for (const rel of ownedFiles) {
      const content = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(content), `${rel} must contain zero forbidden terms`).toBeNull();
    }

    // Verify all 5 ElementId labels exist cleanly
    const allElements: readonly ElementId[] = ['metal', 'wood', 'water', 'fire', 'earth'];
    for (const el of allElements) {
      expect(ELEMENT_LABELS[el].length).toBeGreaterThan(0);
    }
  });
});
