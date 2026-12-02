import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  resolveBossBattleTacticalHint,
  resolveExploreOnboardingHint,
} from '../src/scenes/sceneHelpers';
import {
  createRun,
  type BattleState,
  type ContentPack,
  type CreatureInstance,
  type RelicDef,
  type RunState,
  type SkillDef,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { projectRunStateToViewModel } from '../src/ui/liveAdapter';
import {
  mountPactReplaceModal,
  type PactReplaceRequest,
} from '../src/ui/pactReplaceModal';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type { BindingTelemetryView, UiViewModel, UnitView } from '../src/ui/viewModel';

// =============================================================================
// Helpers & Minimal Headless DOM Stub
// =============================================================================

function readWorkspaceFile(relPath: string): string {
  return fs.readFileSync(path.resolve(import.meta.dirname, '..', relPath), 'utf8');
}

const MODERN_SLANG_TERMS = ['面板', '破防', '大招', '真伤', '吃满'] as const;
const ENGLISH_STAT_ABBREVS = /\b(?:HP|ATK|DEF|SPD)\b/;

function assertCleanPlayerCopy(text: string, label: string): void {
  expect(findForbiddenTerm(text), `${label} must contain zero forbidden terms`).toBeNull();
  for (const slang of MODERN_SLANG_TERMS) {
    expect(text, `${label} must not contain modern slang "${slang}"`).not.toContain(slang);
  }
  expect(ENGLISH_STAT_ABBREVS.test(text), `${label} must not contain English stat abbreviations`).toBe(
    false,
  );
}

class FakeNode {
  public readonly children: FakeElement[] = [];
  public parentNode: FakeNode | null = null;
  public isConnected = true;

  public contains(other: unknown): boolean {
    if (other === this) return true;
    return this.children.some((c) => c.contains(other));
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) child.parentNode.removeChild(child);
    child.parentNode = this;
    child.isConnected = true;
    this.children.push(child);
    return child;
  }

  public removeChild<T extends FakeElement>(child: T): T {
    const idx = this.children.indexOf(child);
    if (idx >= 0) this.children.splice(idx, 1);
    child.parentNode = null;
    child.isConnected = false;
    return child;
  }

  public replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
}

class FakeElement extends FakeNode {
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
  public textWriteCount = 0;
  private _text = '';
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attrs = new Map<string, string>();
  public readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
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

  constructor(tag: string) {
    super();
    this.tagName = tag.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textWriteCount += 1;
    this._text = val;
    for (const c of this.children) {
      c.parentNode = null;
      c.isConnected = false;
    }
    this.children.length = 0;
  }

  public setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }

  public getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attrs.delete(name);
  }

  public addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  public removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    const idx = arr.indexOf(fn);
    if (idx >= 0) arr.splice(idx, 1);
  }

  public remove(): void {
    if (this.parentNode !== null) this.parentNode.removeChild(this);
  }

  public focus(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc) doc.activeElement = this;
  }

  public blur(): void {
    const doc = (globalThis as { document?: { activeElement?: unknown } }).document;
    if (doc && doc.activeElement === this) doc.activeElement = null;
  }

  public getContext(): null {
    return null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    const walk = (n: FakeElement): void => {
      if (pred(n)) out.push(n);
      for (const c of n.children) walk(c);
    };
    walk(this);
    return out;
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAll((el) => el.classList.contains(token))[0] ?? null;
  }
}

class FakeButtonElement extends FakeElement {
  constructor() {
    super('button');
  }
}

const DOM_KEYS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let restoreDom: (() => void) | null = null;

function installFakeDom(): FakeElement {
  const prev = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_KEYS) {
    prev.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const doc = {
    body: host,
    activeElement: null as unknown,
    createElement(tag: string): FakeElement {
      return tag.toLowerCase() === 'button' ? new FakeButtonElement() : new FakeElement(tag);
    },
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  const win = {
    devicePixelRatio: 1,
    innerWidth: 1280,
    innerHeight: 720,
    addEventListener(): void {},
    removeEventListener(): void {},
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Node', { value: FakeNode, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: FakeElement,
    configurable: true,
    writable: true,
  });
  Object.defineProperty(globalThis, 'HTMLButtonElement', {
    value: FakeButtonElement,
    configurable: true,
    writable: true,
  });

  restoreDom = () => {
    for (const key of DOM_KEYS) {
      const d = prev.get(key);
      if (d === undefined) delete (globalThis as Record<string, unknown>)[key];
      else Object.defineProperty(globalThis, key, d);
    }
  };
  return host;
}

afterEach(() => {
  restoreDom?.();
  restoreDom = null;
});

function makeCreature(overrides: Partial<CreatureInstance> = {}): CreatureInstance {
  return {
    uid: overrides.uid ?? 'unit_1',
    speciesId: overrides.speciesId ?? 'echo_eave',
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    maxHp: overrides.maxHp ?? 100,
    hp: overrides.hp ?? 80,
    atk: overrides.atk ?? 20,
    def: overrides.def ?? 10,
    spd: overrides.spd ?? 12,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    skillIds: overrides.skillIds ?? ['uni_quick_strike'],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function makeUnitView(overrides: Partial<UnitView> & { readonly speciesId: string; readonly name: string }): UnitView {
  return {
    instanceId: overrides.instanceId ?? `uid_${overrides.speciesId}`,
    speciesId: overrides.speciesId,
    name: overrides.name,
    clan: overrides.clan ?? 'echo',
    element: overrides.element ?? 'water',
    side: overrides.side ?? 'ally',
    row: overrides.row ?? 'front',
    isActive: overrides.isActive ?? false,
    isBoss: overrides.isBoss ?? false,
    hp: overrides.hp ?? 48,
    maxHp: overrides.maxHp ?? 60,
    shield: overrides.shield ?? 0,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? 0,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    affixes: overrides.affixes ?? [],
  };
}

function makeExploreRun(options: { readonly battleRewardMode?: boolean } = {}): RunState {
  return createRun(20261202, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    maxFloors: 5,
    ...(options.battleRewardMode !== undefined
      ? { battleRewardMode: options.battleRewardMode }
      : {}),
  });
}

// =============================================================================
// Part 1: R46 Core Audit Items ([R46-1], [R46-2], [R46-3], [R46-6])
// =============================================================================

describe('R61-A Part 1: Core R46 Audit Fixes ([R46-1], [R46-2], [R46-3], [R46-6])', () => {
  it('[R46-1][P1] liveAdapter gates pendingBattleReward shrineOffer & battle-reward whisper strictly on state.battleRewardMode === true', () => {
    const relicIds = CONTENT_PACK.relics.slice(0, 2).map((r) => r.id);
    const bossRelicIds = CONTENT_PACK.relics.slice(0, 3).map((r) => r.id);

    // 1. battleRewardMode omitted (undefined) with stale/injected pendingBattleReward -> MUST NOT project shrineOffer or battle-reward whisper
    const omittedBase = makeExploreRun();
    expect(omittedBase.battleRewardMode).toBeUndefined();
    const omittedElite: RunState = {
      ...omittedBase,
      phase: 'explore',
      pendingBattleReward: {
        encounterId: 'enc_f1_elite_r46',
        source: 'elite',
        relicIds,
      },
    };
    const vmOmittedElite = projectRunStateToViewModel(omittedElite, { content: CONTENT_PACK });
    expect(vmOmittedElite.shrineOffer ?? null).toBeNull();
    expect(vmOmittedElite.latestEventLine ?? '').not.toContain('精锐战利');

    // 2. battleRewardMode: false with boss pendingBattleReward -> MUST NOT project shrineOffer or 镇守战利 whisper
    const falseBase = makeExploreRun({ battleRewardMode: false });
    const falseBoss: RunState = {
      ...falseBase,
      phase: 'explore',
      battleRewardMode: false,
      pendingBattleReward: {
        encounterId: 'enc_f3_boss_r46',
        source: 'boss',
        relicIds: bossRelicIds,
      },
    };
    const vmFalseBoss = projectRunStateToViewModel(falseBoss, { content: CONTENT_PACK });
    expect(vmFalseBoss.shrineOffer ?? null).toBeNull();
    expect(vmFalseBoss.latestEventLine ?? '').not.toContain('镇守战利');

    // 3. Positive control: battleRewardMode: true -> projects both elite & boss shrineOffer and classical whispers
    const enabledBase = makeExploreRun({ battleRewardMode: true });
    const enabledElite: RunState = {
      ...enabledBase,
      phase: 'explore',
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'enc_f1_elite_r46',
        source: 'elite',
        relicIds,
      },
    };
    const vmEnabledElite = projectRunStateToViewModel(enabledElite, { content: CONTENT_PACK });
    expect(vmEnabledElite.shrineOffer?.shrineId).toBe('battle_reward:enc_f1_elite_r46');
    expect(vmEnabledElite.shrineOffer?.source).toBe('elite');
    expect(vmEnabledElite.shrineOffer?.options).toHaveLength(2);
    expect(vmEnabledElite.latestEventLine).toContain('精锐战利');
    assertCleanPlayerCopy(vmEnabledElite.latestEventLine ?? '', 'elite battle reward whisper');

    const enabledBoss: RunState = {
      ...enabledBase,
      phase: 'explore',
      battleRewardMode: true,
      pendingBattleReward: {
        encounterId: 'enc_f3_boss_r46',
        source: 'boss',
        relicIds: bossRelicIds,
      },
    };
    const vmEnabledBoss = projectRunStateToViewModel(enabledBoss, { content: CONTENT_PACK });
    expect(vmEnabledBoss.shrineOffer?.shrineId).toBe('battle_reward:enc_f3_boss_r46');
    expect(vmEnabledBoss.shrineOffer?.source).toBe('boss');
    expect(vmEnabledBoss.shrineOffer?.options).toHaveLength(3);
    expect(vmEnabledBoss.latestEventLine).toContain('镇守战利');
    assertCleanPlayerCopy(vmEnabledBoss.latestEventLine ?? '', 'boss battle reward whisper');
  });

  it('[R46-2][P1] sceneHelpers guards malformed bossCharge.interruptKinds and sparse/corrupt unit.statuses entries in resolveBossBattleTacticalHint', () => {
    const baseRun = makeExploreRun();
    const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();

    const detonateSkill: SkillDef = {
      id: 'test_r46_detonate',
      name: '裂蚀爆印',
      clan: 'corrode',
      element: 'wood',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'damage',
      power: 0,
      cost: { type: 'stacks', statusId: 'corrode', amount: 1 },
      effects: [
        {
          kind: 'detonate_status',
          statusId: 'corrode',
          from: 'target',
          consumeAll: true,
          powerPerStack: 18,
          bonusEffect: 'damage',
        },
      ],
      description: '引爆目标腐蚀层数造成伤害。',
    };

    const customContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, detonateSkill],
    };

    const activeAlly = makeCreature({
      uid: 'ally_0',
      speciesId: 'corrode_moss',
      clan: 'corrode',
      element: 'wood',
      hp: 70,
      maxHp: 80,
      skillIds: ['test_r46_detonate'],
      statuses: [
        null as unknown as CreatureInstance['statuses'][number],
        undefined as unknown as CreatureInstance['statuses'][number],
        { id: 'corrode', stacks: Number.NaN, duration: 2 },
        { id: 'corrode', stacks: 2, duration: 2 },
      ],
    });

    const bossUnit = makeCreature({
      uid: 'boss_0',
      speciesId: 'seal_stele',
      clan: 'seal',
      element: 'earth',
      hp: 180,
      maxHp: 200,
      shield: 24,
      statuses: [
        null as unknown as CreatureInstance['statuses'][number],
        { id: 'corrode', stacks: Number.POSITIVE_INFINITY, duration: 2 },
        { id: 'corrode', stacks: 2, duration: 2 },
      ],
    });

    const makeBossState = (malformedInterruptKinds: unknown): RunState => {
      const battle: BattleState = {
        encounterId: 'enc_boss_r46',
        encounterTier: 'boss',
        isBoss: true,
        turn: 2,
        enemies: [bossUnit],
        pactTargetUid: bossUnit.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        allowEvade: false,
        pactFactors: {
          chanceBp: 2500,
          conditionMet: false,
          bondCondition: { kind: 'shield_broken' },
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanCount: 0,
            sameClanBp: 0,
            hostilityBp: 0,
          },
        },
        bossState: {
          bossUid: bossUnit.uid,
          phase: 1,
          charge: {
            skillId: 'boss_ult',
            skillName: '镇岳崩碑',
            element: 'earth',
            remainingTurns: 1,
            interruptKinds: malformedInterruptKinds as NonNullable<
              NonNullable<BattleState['bossState']>['charge']
            >['interruptKinds'],
            pierceShield: false,
            targetRow: 'front',
          },
        },
      } as unknown as BattleState;

      return {
        ...baseRun,
        phase: 'battle',
        party: { ...baseRun.party, activeIndex: 0, members: [activeAlly] },
        battle,
      };
    };

    const bossParty: readonly UnitView[] = [
      {
        ...makeUnitView({
          instanceId: activeAlly.uid,
          speciesId: activeAlly.speciesId,
          name: '苔蚀兽',
          clan: 'corrode',
          element: 'wood',
          side: 'ally',
          isActive: true,
          hp: 70,
          maxHp: 80,
        }),
        skills: [
          {
            id: detonateSkill.id,
            skillIndex: 0,
            keyHint: 'J',
            name: detonateSkill.name,
            castable: true,
            description: detonateSkill.description,
          },
        ],
      },
    ];
    const bossVm: UiViewModel = {
      ...previewBattleVm,
      phase: 'battle',
      party: bossParty,
      battle: {
        ...previewBattleVm.battle!,
        isBoss: true,
        allies: bossParty,
        activeSkills: bossParty[0]!.skills,
        foes: [
          makeUnitView({
            instanceId: bossUnit.uid,
            speciesId: bossUnit.speciesId,
            name: '镇碑兽',
            clan: 'seal',
            element: 'earth',
            side: 'foe',
            isBoss: true,
            hp: 180,
            maxHp: 200,
            shield: 24,
          }),
        ],
        binding: {
          ...previewBattleVm.battle!.binding!,
          targetInstanceId: bossUnit.uid,
          targetName: '镇碑兽',
          conditionMet: false,
        },
      },
    };

    // 1. Malformed non-array bossCharge.interruptKinds must NEVER throw TypeError
    for (const badKinds of [null, undefined, 'shield_break', 42, {}]) {
      expect(() =>
        resolveBossBattleTacticalHint(makeBossState(badKinds), bossVm, customContent),
      ).not.toThrow();
    }

    // 2. Valid interruptKinds + sparse/corrupt statuses on boss & ally must NEVER throw TypeError
    const validInterruptState = makeBossState(['shield_break']);
    expect(() =>
      resolveBossBattleTacticalHint(validInterruptState, bossVm, customContent),
    ).not.toThrow();
    const hint = resolveBossBattleTacticalHint(validInterruptState, bossVm, customContent);
    expect(hint).not.toBeNull();
    expect(hint!.text).toContain('镇碑兽');
    expect(hint!.text).toContain('余盾 24');
    expect(hint!.text).toContain('裂蚀爆印');
  });

  it('[R46-3][P1] sceneHelpers guards malformed relics/def.effects/trig.op, reuses validated enemies array, and guards nullish party.members/codex/stats in resolveExploreOnboardingHint', () => {
    const baseRun = makeExploreRun();
    const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();

    const hpPctWeaknessSkill: SkillDef = {
      id: 'test_r46_hp_weak',
      name: '燃血蚀弱',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      weaknessStacks: 1,
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 },
      description: '自损气血并对敌施加虚弱。',
    };

    const malformedRelic: RelicDef = {
      ...(CONTENT_PACK.relics[0] as RelicDef),
      id: 'relic_r46_malformed',
      effects: [
        null as unknown as RelicDef['effects'][number],
        { hook: 'on_hit', op: null } as unknown as RelicDef['effects'][number],
      ],
    };
    const nonArrayEffectsRelic: RelicDef = {
      ...(CONTENT_PACK.relics[0] as RelicDef),
      id: 'relic_r46_non_array_effects',
      effects: {} as unknown as RelicDef['effects'],
      downside: { hook: 'on_hit', op: null } as unknown as RelicDef['downside'],
    };

    const malformedContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hpPctWeaknessSkill],
      relics: [...CONTENT_PACK.relics, malformedRelic, nonArrayEffectsRelic],
    };

    const allyWithHpPct = makeCreature({
      uid: 'ally_hp',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hp: 30,
      maxHp: 100,
      skillIds: ['test_r46_hp_weak'],
    });
    const foe = makeCreature({
      uid: 'foe_hp',
      speciesId: 'seal_stele',
      hp: 80,
      maxHp: 80,
      weakness: 0,
    });

    const baseBattleState: RunState = {
      ...baseRun,
      phase: 'battle',
      codex: { ...baseRun.codex, pactedSpeciesCount: 1 },
      stats: { ...baseRun.stats, battlesWon: 0, pactsSucceeded: 0, pactsAttempted: 0 },
      party: { ...baseRun.party, activeIndex: 0, members: [allyWithHpPct] },
      battle: {
        encounterId: 'enc_r46_hp',
        encounterTier: 'common',
        isBoss: false,
        turn: 1,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        allowEvade: true,
        triggeredOnceKeys: {} as unknown as readonly string[],
        pactFactors: {
          chanceBp: 2500,
          conditionMet: true,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanCount: 0,
            sameClanBp: 0,
            hostilityBp: 0,
          },
        },
      } as unknown as BattleState,
    };

    const strippedBattleVm: UiViewModel = {
      ...previewBattleVm,
      phase: 'battle',
      battle: {
        ...previewBattleVm.battle!,
        activeSkills: undefined,
        binding: {
          ...previewBattleVm.battle!.binding!,
          targetInstanceId: foe.uid,
          targetName: '碑印兽',
          chancePct: 25,
          conditionMet: true,
        },
      },
    };

    // 1. Non-array truthy relics object -> must NOT throw TypeError
    const nonArrayRelicsState: RunState = {
      ...baseBattleState,
      relics: { length: 1 } as unknown as RunState['relics'],
    };
    expect(() =>
      resolveExploreOnboardingHint(nonArrayRelicsState, strippedBattleVm, 0, false, malformedContent),
    ).not.toThrow();

    // 2. Sparse/null relic entries + malformed def.effects + null trig.op -> must NOT throw TypeError
    const corruptRelicsState: RunState = {
      ...baseBattleState,
      relics: [
        null as unknown as RunState['relics'][number],
        undefined as unknown as RunState['relics'][number],
        { id: 'relic_r46_malformed', charges: 0, maxCharges: null, active: true, triggeredCount: 0 },
        {
          id: 'relic_r46_non_array_effects',
          charges: 0,
          maxCharges: null,
          active: true,
          triggeredCount: 0,
        },
      ],
    };
    expect(() =>
      resolveExploreOnboardingHint(corruptRelicsState, strippedBattleVm, 0, false, malformedContent),
    ).not.toThrow();

    // 3. resolveExploreOnboardingHint with nullish/malformed party.members, codex, stats -> must NOT throw TypeError
    const malformedOnboardingStates: RunState[] = [
      {
        ...baseRun,
        phase: 'explore',
        party: { ...baseRun.party, members: null as unknown as RunState['party']['members'] },
      },
      {
        ...baseRun,
        phase: 'explore',
        party: undefined as unknown as RunState['party'],
        codex: undefined as unknown as RunState['codex'],
        stats: undefined as unknown as RunState['stats'],
      },
    ];
    for (const st of malformedOnboardingStates) {
      expect(() =>
        resolveExploreOnboardingHint(st, strippedBattleVm, 0, false, CONTENT_PACK),
      ).not.toThrow();
    }

    // 4. Static guard: resolveBossBattleTacticalHint reuses validated `enemies` instead of `(state.battle.enemies ?? []).some(`
    const helperSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    expect(helperSrc).not.toContain('(state.battle.enemies ?? []).some(');
  });

  it('[R46-6][P2] sceneHelpers caches ContentPack relic lookup in a module-level WeakMap buildRelicLookup helper and guards non-string ids', () => {
    const helperSrc = readWorkspaceFile('src/scenes/sceneHelpers.ts');
    expect(helperSrc).toContain('WeakMap<ContentPack, ReadonlyMap<string, RelicDef>>');
    expect(helperSrc).toContain('function buildRelicLookup(');
    expect(helperSrc).not.toContain('new Map(content.relics.map(');

    const baseRun = makeExploreRun();
    const previewBattleVm = createPreviewViewModelSource('battle').getSnapshot();

    const hpPctWeaknessSkill: SkillDef = {
      id: 'test_r46_cache_hp_weak',
      name: '微薪映弱',
      clan: 'ember',
      element: 'fire',
      trigger: 'active',
      target: 'enemy_active',
      effect: 'apply_weakness',
      weaknessStacks: 1,
      power: 0,
      cost: { type: 'hp_pct', amount: 2000 }, // rawCost = 20 on maxHp 100
      description: '自损气血并对敌施加虚弱。',
    };
    const hpDiscountRelic: RelicDef = {
      ...(CONTENT_PACK.relics[0] as RelicDef),
      id: 'relic_r46_hp_discount',
      effects: [
        {
          hook: 'on_hit',
          op: { op: 'modify_self_hp_cost_bp', value: -5000 }, // halves 20 -> 10
        },
      ],
    };

    const relicList: RelicDef[] = [
      null as unknown as RelicDef,
      { ...(CONTENT_PACK.relics[0] as RelicDef), id: 123 as unknown as string },
      hpDiscountRelic,
    ];
    let relicsGetterReads = 0;
    const trackedContent: ContentPack = {
      ...CONTENT_PACK,
      skills: [...CONTENT_PACK.skills, hpPctWeaknessSkill],
    };
    Object.defineProperty(trackedContent, 'relics', {
      configurable: true,
      enumerable: true,
      get() {
        relicsGetterReads += 1;
        return relicList;
      },
    });

    // Ally has hp=15 (<= rawCost 20, but > discounted cost 10 -> castable ONLY if relic lookup succeeded!)
    const ally = makeCreature({
      uid: 'ally_cache',
      speciesId: 'ember_candle',
      clan: 'ember',
      element: 'fire',
      hp: 15,
      maxHp: 100,
      skillIds: ['test_r46_cache_hp_weak'],
    });
    const foe = makeCreature({
      uid: 'foe_cache',
      speciesId: 'seal_stele',
      hp: 80,
      maxHp: 80,
      weakness: 0,
    });
    const battleState: RunState = {
      ...baseRun,
      phase: 'battle',
      codex: { ...baseRun.codex, pactedSpeciesCount: 1 },
      stats: { ...baseRun.stats, battlesWon: 0, pactsSucceeded: 0, pactsAttempted: 0 },
      party: { ...baseRun.party, activeIndex: 0, members: [ally] },
      relics: [
        {
          id: 'relic_r46_hp_discount',
          charges: 0,
          maxCharges: null,
          active: true,
          triggeredCount: 0,
        },
      ],
      battle: {
        encounterId: 'enc_r46_cache',
        encounterTier: 'common',
        isBoss: false,
        turn: 1,
        enemies: [foe],
        pactTargetUid: foe.uid,
        pactAttempts: 0,
        maxPactAttempts: 3,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        allowEvade: true,
        pactFactors: {
          chanceBp: 2500,
          conditionMet: true,
          breakdown: {
            baseBp: 2500,
            weaknessBp: 0,
            sameClanCount: 0,
            sameClanBp: 0,
            hostilityBp: 0,
          },
        },
      } as unknown as BattleState,
    };
    const vm: UiViewModel = {
      ...previewBattleVm,
      phase: 'battle',
      battle: {
        ...previewBattleVm.battle!,
        activeSkills: undefined,
        binding: {
          ...previewBattleVm.battle!.binding!,
          targetInstanceId: foe.uid,
          targetName: '碑印兽',
          chancePct: 25,
          conditionMet: true,
        },
      },
    };

    const hint1 = resolveExploreOnboardingHint(battleState, vm, 0, false, trackedContent);
    expect(hint1?.text).toContain('微薪映弱');
    const readsAfterFirst = relicsGetterReads;
    expect(readsAfterFirst).toBeGreaterThanOrEqual(1);

    // Repeated calls on the same ContentPack instance hit WeakMap cache (only Array.isArray check, NO rebuild loop)
    // Verify WeakMap hits by spying on Map.prototype.set during subsequent calls
    const mapSetSpy = vi.spyOn(Map.prototype, 'set');
    try {
      const hint2 = resolveExploreOnboardingHint(battleState, vm, 0, false, trackedContent);
      const hint3 = resolveExploreOnboardingHint(battleState, vm, 0, false, trackedContent);
      expect(hint2?.text).toContain('微薪映弱');
      expect(hint3?.text).toContain('微薪映弱');
      expect(mapSetSpy).not.toHaveBeenCalled();
    } finally {
      mapSetSpy.mockRestore();
    }
  });
});

// =============================================================================
// Part 2: Core 840c8ff [Shift+P] Discoverability, Hostility Tip & Enriched Whispers
// =============================================================================

describe('R61-A Part 2: [Shift+P] Full-Party Discoverability, Hostility Disambiguation & Enriched Rare Whispers', () => {
  it('pactReplaceModal surfaces [Shift+P] skip-modal shortcut in subtitle, codexOnlyBtn title/aria-label, and footerHint title while preserving R51/R52 exact hint copy', () => {
    const host = installFakeDom();
    const modal = mountPactReplaceModal(host as unknown as HTMLElement, {
      onSelectSlot: vi.fn(),
    });

    const req: PactReplaceRequest = {
      targetIndex: 0,
      targetName: '碑印兽',
      targetSpeciesId: 'seal_stele',
      targetClan: 'seal',
      targetElement: 'earth',
      chancePct: 78,
      recommendedSlotIndex: 2,
      slots: [
        {
          slotIndex: 0,
          unit: makeUnitView({ speciesId: 'echo_eave', name: '檐鸣兽', isActive: true }),
          isLivingActive: true,
          isRecommended: false,
        },
        {
          slotIndex: 1,
          unit: makeUnitView({ speciesId: 'corrode_moss', name: '苔蚀兽', row: 'back' }),
          isLivingActive: false,
          isRecommended: false,
        },
        {
          slotIndex: 2,
          unit: makeUnitView({ speciesId: 'ember_candle', name: '残烛灵', row: 'back', hp: 0 }),
          isLivingActive: false,
          isRecommended: true,
        },
      ],
    };

    try {
      modal.open(req);

      const subtitle = host.findByClass('nc-pact-replace-subtitle')!;
      const footerHint = host.findByClass('nc-pact-replace-hint')!;
      const codexBtn = host.findByClass('nc-pact-replace-codex-btn')!;

      // Subtitle immediately teaches [Shift+P] while preserving [0] 仅入谱不换阵
      expect(subtitle.textContent).toContain('[0] 仅入谱不换阵');
      expect(subtitle.textContent).toContain('战中按 [Shift+P] 可跳过本窗直接仅入谱');
      assertCleanPlayerCopy(subtitle.textContent, 'pactReplaceModal subtitle');

      // codexOnlyBtn preserves exact button text while teaching [Shift+P] in title & aria-label
      expect(codexBtn.textContent).toBe('[0] 仅结契入谱（保留当前三兽）');
      expect(codexBtn.title).toContain('[Shift+P]');
      expect(codexBtn.title).toContain('跳过本窗直接仅入谱');
      expect(codexBtn.getAttribute('aria-label') ?? '').toContain('Shift+P');
      assertCleanPlayerCopy(codexBtn.title, 'codexOnlyBtn title');
      assertCleanPlayerCopy(codexBtn.getAttribute('aria-label') ?? '', 'codexOnlyBtn aria-label');

      // Footer hint preserves exact R51/R52 34-char 1-line copy and surfaces [Shift+P] in title
      expect(footerHint.textContent).toBe(
        '提示：出战存活兽不可换；按 [0] 仅入谱不换阵，按数字键立即结契。',
      );
      expect(footerHint.textContent.length).toBe(34);
      expect(footerHint.title).toContain('[Shift+P]');
      assertCleanPlayerCopy(footerHint.title, 'footerHint title');
    } finally {
      modal.destroy();
    }
  });

  it('hud.ts surfaces [Shift+P] for full-party battles in pactTooltip/aria-description, inline pactHintStrip fallback, and non-interactive battleActionHint without breaking existing copy', () => {
    const host = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const baseBattle = baseBattleVm.battle!;
    expect(baseBattle.allies.length).toBe(3);

    const makeBattleVm = (overrides: {
      readonly allyCount?: number;
      readonly conditionMet?: boolean;
      readonly canFlee?: boolean;
      readonly isBoss?: boolean;
      readonly isEliteTrial?: boolean;
      readonly pactSetupHint?: string | null;
      readonly onboarding?: UiViewModel['onboarding'];
    } = {}): UiViewModel => {
      const allies =
        overrides.allyCount !== undefined
          ? baseBattle.allies.slice(0, overrides.allyCount)
          : baseBattle.allies;
      const binding: BindingTelemetryView = {
        ...baseBattle.binding!,
        conditionMet: overrides.conditionMet ?? true,
        pactSetupHint: overrides.pactSetupHint ?? null,
      };
      return {
        ...baseBattleVm,
        phase: 'battle',
        onboarding: overrides.onboarding ?? null,
        battle: {
          ...baseBattle,
          allies,
          binding,
          canFlee: overrides.canFlee,
          isBoss: overrides.isBoss ?? false,
          isEliteTrial: overrides.isEliteTrial ?? false,
        },
      };
    };

    // 1. Interactive HUD
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
      onFlee: () => {},
    });
    try {
      // Full party (3/3), canPact, no pactSetupHint -> pactTooltip/aria-description + compact pactHintStrip teach [Shift+P]
      hud.update(makeBattleVm({ allyCount: 3, conditionMet: true, canFlee: true }), {
        isPreview: false,
      });

      const pactBtn = host.findByClass('nc-battle-action-btn--pact')!;
      const pactHintStrip = host.findByClass('nc-pact-hint-strip')!;

      // pactBtn textContent remains compact without overflow
      expect(pactBtn.textContent).toBe('[P] 结契 62%');
      expect(pactBtn.title).toContain('[P]');
      expect(pactBtn.title).toContain('[Shift+P]');
      expect(pactBtn.title).toContain('直接仅入谱');
      expect(pactBtn.title).toContain('跳过换位弹窗');
      expect(pactBtn.getAttribute('aria-description')).toBe(pactBtn.title);
      assertCleanPlayerCopy(pactBtn.title, 'interactive full-party pactBtn title');

      expect(pactHintStrip.hidden).toBe(false);
      expect(pactHintStrip.textContent).toBe('◇ 满编直投：[Shift+P] 跳过换位直接仅入谱');
      expect(pactHintStrip.title).toBe('满编直投：[Shift+P] 跳过换位直接仅入谱');
      expect(pactHintStrip.getAttribute('aria-label')).toBe('满编直投：[Shift+P] 跳过换位直接仅入谱');
      assertCleanPlayerCopy(pactHintStrip.textContent, 'interactive Shift+P pactHintStrip');

      // Memoization: identical update performs zero extra writes
      const writes = pactHintStrip.textWriteCount;
      hud.update(makeBattleVm({ allyCount: 3, conditionMet: true, canFlee: true }), {
        isPreview: false,
      });
      expect(pactHintStrip.textWriteCount).toBe(writes);

      // Tactical pactSetupHint takes precedence over [Shift+P] fallback
      hud.update(
        makeBattleVm({
          allyCount: 3,
          conditionMet: true,
          pactSetupHint: '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)',
        }),
        { isPreview: false },
      );
      expect(pactHintStrip.hidden).toBe(false);
      expect(pactHintStrip.textContent).toBe('◇ 提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)');

      // Battle onboarding coach active -> pactHintStrip stays suppressed
      hud.update(
        makeBattleVm({
          allyCount: 3,
          conditionMet: true,
          onboarding: { mode: 'battle_pact', stepTag: '首战指引', text: '按 [P] 结契' },
        }),
        { isPreview: false },
      );
      expect(pactHintStrip.hidden).toBe(true);

      // Non-full party (2/3) -> hides Shift+P fallback & omits Shift+P from pactTooltip
      hud.update(makeBattleVm({ allyCount: 2, conditionMet: true, canFlee: true }), {
        isPreview: false,
      });
      expect(pactHintStrip.hidden).toBe(true);
      expect(pactBtn.title).not.toContain('Shift+P');
      expect(pactBtn.getAttribute('aria-description')).toBe(pactBtn.title);

      // Full party but condition unmet -> hides Shift+P fallback & keeps unmet tooltip
      hud.update(makeBattleVm({ allyCount: 3, conditionMet: false, canFlee: true }), {
        isPreview: false,
      });
      expect(pactHintStrip.hidden).toBe(true);
      expect(pactBtn.title).toContain('尚未满足结契条件');
      expect(pactBtn.getAttribute('aria-description')).toBe(pactBtn.title);
    } finally {
      hud.destroy();
    }

    // 2. Non-interactive HUD battleActionHint
    const nonInteractiveHost = installFakeDom();
    const previewHud = mountHud(nonInteractiveHost as unknown as HTMLElement);
    try {
      // canFlee: true + isPartyFull + canPact -> includes [Shift+P] 仅入谱
      previewHud.update(makeBattleVm({ allyCount: 3, conditionMet: true, canFlee: true }), {
        isPreview: false,
      });
      const hint = nonInteractiveHost.findByClass('nc-battle-hint-pill')!;
      expect(hint.hidden).toBe(false);
      expect(hint.textContent).toContain('[F] 撤退');
      expect(hint.textContent).toContain('[Shift+P] 仅入谱');
      assertCleanPlayerCopy(hint.textContent, 'non-interactive battleActionHint');

      // Non-full party -> omits [Shift+P] 仅入谱
      previewHud.update(makeBattleVm({ allyCount: 2, conditionMet: true, canFlee: true }), {
        isPreview: false,
      });
      expect(hint.textContent).not.toContain('[Shift+P]');

      // canFlee: false -> preserves R55/R60 exact no-flee copy while surfacing [Shift+P] via title
      previewHud.update(
        makeBattleVm({ allyCount: 3, conditionMet: true, canFlee: false, isBoss: false }),
        { isPreview: false },
      );
      expect(hint.textContent).toBe('此战不可撤退 · [R] 重开');
      expect(hint.title).toContain('[Shift+P]');
      assertCleanPlayerCopy(hint.title, 'non-interactive no-flee hint title');
    } finally {
      previewHud.destroy();
    }
  });

  it('hud.ts explains combined binding hostility (floor + target) truthfully and exposes full title + aria-label on long enriched rare/boss whispers', () => {
    const host = installFakeDom();
    const baseBattleVm = createPreviewViewModelSource('battle').getSnapshot();
    const hud = mountHud(host as unknown as HTMLElement, {
      onUseSkill: () => {},
      onAttemptPact: () => {},
    });

    const longRareWhisper = '尚未满足稀有结契条件 · 镇碑兽：破除护盾（剩盾 24）';
    try {
      hud.update(
        {
          ...baseBattleVm,
          phase: 'battle',
          latestEventLine: longRareWhisper,
        },
        { isPreview: false },
      );

      // 1. Binding factor hostility chip truthfully explains combined hostility (floor + target)
      const bindingFactors = host.findByClass('nc-binding-factors')!;
      const factorHostChip = bindingFactors.children[3]!;
      expect(factorHostChip.title).toBe(
        '综合敌意（本层敌意 + 目标自身敌意）带来的结契减益（-12%；结契失败会推高敌意，可通过安抚技或火盆敛息降低）',
      );
      expect(factorHostChip.title).not.toContain('独立于顶栏本层敌意');
      expect(factorHostChip.title).not.toContain('随回合与承伤上升');
      expect(factorHostChip.getAttribute('aria-label')).toBe(factorHostChip.title);
      assertCleanPlayerCopy(factorHostChip.title, 'factorHostChip title');

      // 2. Long enriched 840c8ff rare/boss whisper preserves full text in textContent, title, AND aria-label
      const whisperBar = host.findByClass('nc-whisper-bar')!;
      expect(whisperBar.hidden).toBe(false);
      expect(whisperBar.textContent).toBe(longRareWhisper);
      expect(whisperBar.title).toBe(longRareWhisper);
      expect(whisperBar.getAttribute('aria-label')).toBe(longRareWhisper);
      assertCleanPlayerCopy(whisperBar.textContent, 'enriched rare pact whisper');

      // 3. Clearing whisper removes both title and aria-label cleanly
      hud.update(
        {
          ...baseBattleVm,
          phase: 'battle',
          latestEventLine: null,
        },
        { isPreview: false },
      );
      expect(whisperBar.hidden).toBe(true);
      expect(whisperBar.title).toBe('');
      expect(whisperBar.getAttribute('aria-label')).toBeNull();
    } finally {
      hud.destroy();
    }
  });

  it('enforces zero forbidden terms across all 4 modified UI/helper sources', () => {
    for (const rel of [
      'src/ui/liveAdapter.ts',
      'src/scenes/sceneHelpers.ts',
      'src/ui/hud.ts',
      'src/ui/pactReplaceModal.ts',
    ] as const) {
      const src = readWorkspaceFile(rel);
      expect(findForbiddenTerm(src), `${rel} must contain zero forbidden terms`).toBeNull();
    }
  });
});
