import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import {
  createRun,
  step,
  type BattleState,
  type CreatureInstance,
  type FloorThemeRuntimeState,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import type {
  BindingTelemetryView,
  DungeonView,
  FloorTelemetryView,
  FloorThemeRuleId,
  FloorThemeTone,
  FloorThemeView,
  MinimapCellView,
  UiViewModel,
} from '../src/ui/viewModel';

// =============================================================================
// Lightweight Headless DOM & Canvas Stub Harness
// =============================================================================

function createStubCanvasCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  const ctx = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    shadowBlur: 0,
    globalAlpha: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    miterLimit: 10,
    setLineDash: noop,
    getLineDash: () => [],
    save: noop,
    restore: noop,
    setTransform: noop,
    translate: noop,
    scale: noop,
    rotate: noop,
    clearRect: noop,
    fillRect: noop,
    strokeRect: noop,
    beginPath: noop,
    closePath: noop,
    moveTo: noop,
    lineTo: noop,
    arc: noop,
    ellipse: noop,
    quadraticCurveTo: noop,
    bezierCurveTo: noop,
    rect: noop,
    clip: noop,
    fill: noop,
    stroke: noop,
    fillText: noop,
    strokeText: noop,
    measureText: () => ({ width: 20 }),
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
  };
  return ctx as unknown as CanvasRenderingContext2D;
}

class FakeNode {
  public parentNode: FakeNode | null = null;
}

class FakeElement extends FakeNode {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = 0;
  public isContentEditable = false;
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string | undefined> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public textWriteCount = 0;
  private _text = '';

  public readonly classList = {
    add: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, true);
    },
    remove: (...tokens: string[]): void => {
      for (const token of tokens) this.classList.toggle(token, false);
    },
    contains: (token: string): boolean =>
      this.className.split(/\s+/).filter(Boolean).includes(token),
    toggle: (token: string, force?: boolean): boolean => {
      const list = this.className.split(/\s+/).filter(Boolean);
      const has = list.includes(token);
      const want = force === undefined ? !has : force;
      if (want && !has) list.push(token);
      if (!want && has) list.splice(list.indexOf(token), 1);
      this.className = list.join(' ');
      return want;
    },
  };

  constructor(tagName: string) {
    super();
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(val: string) {
    this.textWriteCount += 1;
    this._text = val;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    child.parentNode = this;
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
  }

  public setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
    if (name === 'id') this.id = value;
  }

  public getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public blur(): void {}
  public focus(): void {}
  public contains(other: FakeNode | null): boolean {
    let cur = other;
    while (cur !== null) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  public getContext(type: string): CanvasRenderingContext2D | null {
    if (this.tagName !== 'CANVAS' || type !== '2d') return null;
    return createStubCanvasCtx();
  }

  public findByClass(token: string): FakeElement | null {
    if (this.classList.contains(token)) return this;
    for (const c of this.children) {
      const found = c.findByClass(token);
      if (found) return found;
    }
    return null;
  }
}

interface InstalledFakeDom {
  readonly host: FakeElement;
  restore(): void;
}

function installFakeDom(): InstalledFakeDom {
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevHTMLElement = (globalThis as Record<string, unknown>).HTMLElement;

  const host = new FakeElement('div');
  const fakeDocument = {
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const fakeWindow = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
  };

  (globalThis as Record<string, unknown>).document = fakeDocument;
  (globalThis as Record<string, unknown>).window = fakeWindow;
  (globalThis as Record<string, unknown>).HTMLElement = FakeElement;

  return {
    host,
    restore() {
      (globalThis as Record<string, unknown>).window = prevWindow;
      (globalThis as Record<string, unknown>).document = prevDocument;
      (globalThis as Record<string, unknown>).HTMLElement = prevHTMLElement;
    },
  };
}

let activeDom: InstalledFakeDom | null = null;
afterEach(() => {
  if (activeDom) {
    activeDom.restore();
    activeDom = null;
  }
});

// =============================================================================
// Battle & Dungeon Fixture Builders (using live sim + real CONTENT_PACK)
// =============================================================================

function createDefaultFloor1Run(options?: { readonly floorThemeMode?: boolean }): RunState {
  return createRun(2026048, {
    starterParty: [
      { speciesId: 'echo_eave' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ],
    content: CONTENT_PACK,
    ...(options?.floorThemeMode === true ? { floorThemeMode: true } : {}),
  });
}

function makeEnemyFromContent(
  speciesId: string,
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const sp = CONTENT_PACK.species.find((s) => s.id === speciesId);
  if (!sp) {
    throw new Error(`Unknown speciesId in test fixture: ${speciesId}`);
  }
  return {
    uid: overrides.uid ?? `enemy_${speciesId}`,
    speciesId: sp.id,
    element: overrides.element ?? sp.element,
    clan: overrides.clan ?? sp.clan,
    row: overrides.row ?? 'front',
    level: overrides.level ?? 1,
    hp: overrides.hp ?? 46,
    maxHp: overrides.maxHp ?? 46,
    shield: overrides.shield ?? 0,
    atk: overrides.atk ?? 10,
    def: overrides.def ?? 8,
    spd: overrides.spd ?? 10,
    charge: overrides.charge ?? 0,
    maxCharge: overrides.maxCharge ?? 4,
    weakness: overrides.weakness ?? 0,
    hostility: overrides.hostility ?? sp.baseHostility,
    skillIds: overrides.skillIds ?? [...sp.skillIds],
    affixes: overrides.affixes ?? [],
    statuses: overrides.statuses ?? [],
  };
}

function withSyntheticBattle(
  base: RunState,
  overrides: {
    readonly enemies: readonly CreatureInstance[];
    readonly chanceBp?: number;
    readonly conditionMet?: boolean;
    readonly pactAttempts?: number;
    readonly maxPactAttempts?: number;
    readonly skillCooldowns?: Readonly<Record<string, number>>;
    readonly enemyIntents?: BattleState['enemyIntents'];
    readonly activeIndex?: number;
    readonly partyMembers?: readonly CreatureInstance[];
    readonly codexEntries?: RunState['codex']['entries'];
    readonly floorHostility?: number;
    readonly relics?: RunState['relics'];
  },
): RunState {
  const primary = overrides.enemies[0]!;
  const floorHostility = overrides.floorHostility ?? base.floorHostility;
  const effectiveHostility = Math.max(0, floorHostility + primary.hostility);
  const sp = CONTENT_PACK.species.find((s) => s.id === primary.speciesId);
  const baseBp = sp?.basePactBp ?? 2500;
  const partyMembers = overrides.partyMembers ?? base.party.members;
  const activeIndex = overrides.activeIndex ?? base.party.activeIndex;
  const syncedMembers = partyMembers.map((m, idx) => ({
    ...m,
    row: idx === activeIndex ? ('front' as const) : ('back' as const),
  }));
  const relics = overrides.relics ?? base.relics;
  const sameClanCount = syncedMembers.filter((m) => m.hp > 0 && m.clan === primary.clan).length;
  const weaknessBp = primary.weakness * 800;
  const sameClanBp = sameClanCount * 800;
  const hostilityPenaltyBp = effectiveHostility * 50;
  let pactBonusBp = 0;
  const activeMember = syncedMembers[activeIndex];
  if (activeMember !== undefined && activeMember.hp > 0) {
    for (const affixId of activeMember.affixes) {
      const affixDef = CONTENT_PACK.affixes.find((a) => a.id === affixId);
      const val = affixDef?.statMod?.pactBonusBp;
      if (val !== undefined && Number.isFinite(val)) {
        pactBonusBp += Math.max(-5000, Math.min(5000, Math.floor(val)));
      }
    }
  }
  for (const relic of relics) {
    if (!relic.active) continue;
    const def = CONTENT_PACK.relics.find((r) => r.id === relic.id);
    if (!def) continue;
    const trigs = def.downside !== undefined ? [...def.effects, def.downside] : def.effects;
    for (const trig of trigs) {
      if (trig.hook === 'on_pact_calc' && trig.op.op === 'modify_pact_bp') {
        pactBonusBp += Math.max(-5000, Math.min(5000, Math.floor(trig.op.value)));
      }
    }
  }
  pactBonusBp = Math.max(-5000, Math.min(5000, pactBonusBp));
  const computedChanceBp = Math.max(
    500,
    Math.min(9500, baseBp + weaknessBp + sameClanBp - hostilityPenaltyBp + pactBonusBp),
  );
  const chanceBp = overrides.chanceBp ?? computedChanceBp;

  const battle: BattleState = {
    turn: 1,
    encounterId: 'enc_r48_test',
    enemies: overrides.enemies,
    enemyIntents: overrides.enemyIntents ?? [
      {
        actorUid: primary.uid,
        skillId: primary.skillIds[0] ?? 'basic_strike',
        targetSide: 'player',
        targetRow: 'front',
        estimatedDamage: 8,
      },
    ],
    enemyEnrageStacks: 0,
    enemyShieldBroken: false,
    enemyAdvantageHits: 0,
    skillCooldowns: overrides.skillCooldowns ?? {},
    pactAttempts: overrides.pactAttempts ?? 0,
    maxPactAttempts: overrides.maxPactAttempts ?? 3,
    pactTargetUid: primary.uid,
    pactFactors: {
      weakness: primary.weakness,
      sameClanCount,
      hostility: effectiveHostility,
      chanceBp,
      breakdown: {
        baseBp,
        weaknessBp,
        sameClanBp,
        hostilityPenaltyBp,
      },
      bondCondition: sp?.bondCondition ?? null,
      conditionMet: overrides.conditionMet ?? true,
    },
    awaitingAction: 'player',
    isBoss: false,
  };

  return {
    ...base,
    phase: 'battle',
    floorHostility,
    relics,
    party: {
      ...base.party,
      members: syncedMembers,
      activeIndex,
    },
    codex: overrides.codexEntries
      ? {
          ...base.codex,
          entries: overrides.codexEntries,
        }
      : base.codex,
    battle,
  };
}

function buildMinimalDungeonView(options?: {
  readonly floorTelemetry?: FloorTelemetryView;
  readonly floorTheme?: FloorThemeView;
}): DungeonView {
  const cells: MinimapCellView[] = [
    { x: 0, y: 0, walkable: true, fog: 'visible', marker: 'none', hasLantern: false },
    { x: 1, y: 0, walkable: true, fog: 'explored', marker: 'exit', hasLantern: false },
    { x: 0, y: 1, walkable: false, fog: 'explored', marker: 'none', hasLantern: false },
    { x: 1, y: 1, walkable: false, fog: 'hidden', marker: 'none', hasLantern: false },
  ];
  return {
    floor: 1,
    maxFloor: 5,
    floorTitle: '残灯外庭',
    width: 2,
    height: 2,
    playerX: 0,
    playerY: 0,
    turn: 1,
    exploredPct: options?.floorTelemetry?.exploredPct ?? 25,
    floorHostility: 0,
    stairsUnlocked: true,
    ...(options?.floorTelemetry !== undefined ? { floorTelemetry: options.floorTelemetry } : {}),
    ...(options?.floorTheme !== undefined ? { floorTheme: options.floorTheme } : {}),
    cells,
  };
}

// =============================================================================
// Task 1: Rank #1 Pact Setup Guidance (BindingTelemetryView.pactSetupHint)
// =============================================================================

describe('R48-A Task 1: BindingTelemetryView.pactSetupHint live projection & HUD', () => {
  it('recommends bench 苔蚀兽 -> [L]冷苔润契 (+21%) on a default Floor-1 unbound duo encounter, and appends · 遭克慎入 when countered by a metal foe', () => {
    const base = createDefaultFloor1Run();
    // seal_stele (earth, seal) + seal_ink (water, seal) — neither counters wood 苔蚀兽
    const frontStele = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele',
      row: 'front',
      hostility: 20,
    });
    const backInk = makeEnemyFromContent('seal_ink', {
      uid: 'enemy_ink',
      row: 'back',
      hostility: 18,
    });
    const safeBattleState = withSyntheticBattle(base, {
      enemies: [frontStele, backInk],
    });

    const vmSafe = projectRunStateToViewModel(safeBattleState, { content: CONTENT_PACK });
    expect(vmSafe.battle?.binding?.chancePct).toBeLessThan(55);
    expect(vmSafe.battle?.binding?.pactSetupHint).toBe('提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)');

    // Countered case: metal foe (echo_eave / corrode_rust) counters wood 苔蚀兽 -> appends · 遭克慎入
    const frontMetal = makeEnemyFromContent('corrode_rust', {
      uid: 'enemy_rust',
      row: 'front',
      element: 'metal',
      hostility: 24,
    });
    const counteredBattleState = withSyntheticBattle(base, {
      enemies: [frontMetal, backInk],
      chanceBp: 3000,
    });

    const vmCountered = projectRunStateToViewModel(counteredBattleState, { content: CONTENT_PACK });
    expect(vmCountered.battle?.binding?.pactSetupHint).toBe(
      '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%) · 遭克慎入',
    );
  });

  it('prefers active beast castable non-lethal pact skill without telling the player to switch, matching live sim step() chance delta exactly', () => {
    const base = createDefaultFloor1Run();
    const frontStele = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele',
      row: 'front',
      hostility: 20,
    });
    // Put 苔蚀兽 (index 1) as the active combatant
    const activeMossState = withSyntheticBattle(base, {
      enemies: [frontStele],
      activeIndex: 1,
    });

    const vmBefore = projectRunStateToViewModel(activeMossState, { content: CONTENT_PACK });
    expect(vmBefore.battle?.binding?.pactSetupHint).toBe('提契：[L]冷苔润契 (+21%)');

    // Verify exact parity by actually casting [L] 冷苔润契 (skillIndex 2) in the live sim
    const afterCast = step(activeMossState, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const vmAfter = projectRunStateToViewModel(afterCast, { content: CONTENT_PACK });
    const actualDeltaPct =
      (vmAfter.battle?.binding?.chancePct ?? 0) - (vmBefore.battle?.binding?.chancePct ?? 0);
    expect(actualDeltaPct).toBe(21);
  });

  it('clamps weakness at 5 stacks and hostility at 0 when projecting exact integer deltaPct', () => {
    const base = createDefaultFloor1Run();
    // weakness = 4 -> uni_moss_dew (+2 weakness) only adds +1 effective weakness (+800 bp)
    // hostility = 4 -> uni_moss_dew (-10 hostility) only drops 4 hostility (+200 bp) -> +1000 bp = +10%
    const clampedEnemy = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_clamped',
      row: 'front',
      weakness: 4,
      hostility: 4,
    });
    const state = withSyntheticBattle(base, {
      enemies: [clampedEnemy],
      activeIndex: 1,
      chanceBp: 4000,
    });

    const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
    expect(vm.battle?.binding?.pactSetupHint).toBe('提契：[L]冷苔润契 (+10%)');
  });

  it('respects active-vs-bench +8% threshold and deterministic tie-breaking', () => {
    const base = createDefaultFloor1Run();
    const frontStele = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_threshold',
      row: 'front',
      hostility: 20,
      hp: 200,
      maxHp: 200,
    });

    // Give active member (slot 0) a fallback probe_weakness (+1 weakness = +8%) while bench slot 1 has uni_moss_dew (+21% >= 8 + 8)
    const activeWithProbe: CreatureInstance = {
      ...base.party.members[0]!,
      skillIds: [], // fallback [J] basic_strike, [K] probe_weakness (+1 weakness = +8%)
    };
    const stateBenchWins = withSyntheticBattle(base, {
      enemies: [frontStele],
      partyMembers: [activeWithProbe, base.party.members[1]!, base.party.members[2]!],
      activeIndex: 0,
      chanceBp: 3000,
    });
    const vmBenchWins = projectRunStateToViewModel(stateBenchWins, { content: CONTENT_PACK });
    expect(vmBenchWins.battle?.binding?.pactSetupHint).toBe('提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)');

    // Now set target weakness = 4 and hostility = 0 -> both active probe (+8%) and bench uni_moss_dew (+8%) give +8% -> active wins (< +8 margin)
    const capEnemy = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_margin',
      row: 'front',
      weakness: 4,
      hostility: 0,
      hp: 200,
      maxHp: 200,
    });
    const stateActiveWins = withSyntheticBattle(base, {
      enemies: [capEnemy],
      partyMembers: [activeWithProbe, base.party.members[1]!, base.party.members[2]!],
      activeIndex: 0,
      chanceBp: 3000,
    });
    const vmActiveWins = projectRunStateToViewModel(stateActiveWins, { content: CONTENT_PACK });
    expect(vmActiveWins.battle?.binding?.pactSetupHint).toBe('提契：[K]压制破绽 (+8%)');
  });

  it('suppresses pactSetupHint (null) for all suppression gates: bound target, chance >= 55%, condition unmet, 0 attempts, lethal switch-in, lethal skill, and uncastable cooldown', () => {
    const base = createDefaultFloor1Run();
    const frontStele = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_gate',
      row: 'front',
      hostility: 20,
    });

    // 1. Target species already bound in codex (pactedCount >= 1)
    const boundState = withSyntheticBattle(base, {
      enemies: [frontStele],
      codexEntries: {
        ...base.codex.entries,
        seal_stele: {
          speciesId: 'seal_stele',
          seenCount: 2,
          pactedCount: 1,
          discoveredAffixes: [],
        },
      },
    });
    expect(projectRunStateToViewModel(boundState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint).toBeNull();

    // 2. chancePct >= 55 (5500 bp)
    const highChanceState = withSyntheticBattle(base, {
      enemies: [frontStele],
      chanceBp: 5500,
    });
    expect(
      projectRunStateToViewModel(highChanceState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 3. conditionMet === false
    const unmetConditionState = withSyntheticBattle(base, {
      enemies: [frontStele],
      conditionMet: false,
    });
    expect(
      projectRunStateToViewModel(unmetConditionState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 4. attemptsRemaining === 0
    const noAttemptsState = withSyntheticBattle(base, {
      enemies: [frontStele],
      pactAttempts: 3,
      maxPactAttempts: 3,
    });
    expect(
      projectRunStateToViewModel(noAttemptsState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 5. Bench switch-in would be lethal (moss has 1 HP, enemy deals >= 8 damage)
    const fragileMoss: CreatureInstance = {
      ...base.party.members[1]!,
      hp: 1,
      shield: 0,
    };
    const lethalSwitchState = withSyntheticBattle(base, {
      enemies: [frontStele],
      partyMembers: [base.party.members[0]!, fragileMoss, base.party.members[2]!],
      activeIndex: 0,
    });
    expect(
      projectRunStateToViewModel(lethalSwitchState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 6. Pact skill would KO target (probe_weakness deals damage >= target hp + shield)
    const oneHpStele = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_1hp',
      row: 'front',
      hp: 1,
      shield: 0,
      hostility: 20,
    });
    const lethalSkillParty: readonly CreatureInstance[] = [
      { ...base.party.members[0]!, skillIds: [] }, // only basic_strike & probe_weakness (lethal on 1 HP!)
    ];
    const lethalSkillState = withSyntheticBattle(base, {
      enemies: [oneHpStele],
      partyMembers: lethalSkillParty,
      activeIndex: 0,
      chanceBp: 3000,
    });
    expect(
      projectRunStateToViewModel(lethalSkillState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 7. Skill on cooldown -> skipped (no other pact skills available -> null)
    const mossUid = base.party.members[1]!.uid;
    const cooldownState = withSyntheticBattle(base, {
      enemies: [frontStele],
      skillCooldowns: { [`${mossUid}:uni_moss_dew`]: 2 },
    });
    expect(
      projectRunStateToViewModel(cooldownState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // 8. Charge / stacks / hp_pct cost gates & shield-piercing lethal guard
    const lanternCaster: CreatureInstance = {
      ...base.party.members[0]!,
      charge: 0, // uni_lantern_mend requires charge: 1
      skillIds: ['uni_lantern_mend'],
    };
    const lowChargeState = withSyntheticBattle(base, {
      enemies: [frontStele],
      partyMembers: [lanternCaster],
      activeIndex: 0,
      chanceBp: 3000,
    });
    expect(
      projectRunStateToViewModel(lowChargeState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // With charge = 1, uni_lantern_mend pierces shield! On a 1-HP, 30-shield enemy, it would KO target -> suppressed!
    const shielded1HpEnemy = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_pierce_ko',
      row: 'front',
      hp: 1,
      shield: 30,
      hostility: 20,
    });
    const pierceLethalState = withSyntheticBattle(base, {
      enemies: [shielded1HpEnemy],
      partyMembers: [{ ...lanternCaster, charge: 1 }],
      activeIndex: 0,
      chanceBp: 3000,
    });
    expect(
      projectRunStateToViewModel(pierceLethalState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    // With sufficient HP on target, uni_lantern_mend (calm -10 hostility = +5%) is recommended!
    const sturdyTarget = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_pierce_safe',
      row: 'front',
      hp: 80,
      maxHp: 80,
      shield: 10,
      hostility: 20,
    });
    const pierceSafeState = withSyntheticBattle(base, {
      enemies: [sturdyTarget],
      partyMembers: [{ ...lanternCaster, charge: 1 }],
      activeIndex: 0,
      chanceBp: 3000,
    });
    expect(
      projectRunStateToViewModel(pierceSafeState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBe('提契：[J]残灯汲息 (+5%)');

    // 9. Stacks cost gate (corrode_bloom requires target corrode >= 2)
    const bloomOnlyCaster: CreatureInstance = {
      ...base.party.members[1]!,
      skillIds: ['corrode_bloom'],
    };
    const noCorrodeState = withSyntheticBattle(base, {
      enemies: [sturdyTarget],
      partyMembers: [bloomOnlyCaster],
      activeIndex: 0,
      chanceBp: 3000,
    });
    expect(
      projectRunStateToViewModel(noCorrodeState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
    ).toBeNull();

    const corrodedTarget: CreatureInstance = {
      ...sturdyTarget,
      hp: 150,
      maxHp: 150,
      statuses: [{ id: 'corrode', stacks: 2, duration: 3 }],
    };
    const withCorrodeState = withSyntheticBattle(base, {
      enemies: [corrodedTarget],
      partyMembers: [bloomOnlyCaster],
      activeIndex: 0,
    });
    const vmBeforeBloom = projectRunStateToViewModel(withCorrodeState, { content: CONTENT_PACK });
    expect(vmBeforeBloom.battle?.binding?.pactSetupHint).toBe('提契：[J]腐渊溃爆 (+24%)');
    const afterBloom = step(withCorrodeState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const vmAfterBloom = projectRunStateToViewModel(afterBloom, { content: CONTENT_PACK });
    expect(
      (vmAfterBloom.battle?.binding?.chancePct ?? 0) -
        (vmBeforeBloom.battle?.binding?.chancePct ?? 0),
    ).toBe(24);

    // 10. hp_pct cost gate (ember_pyre / hp_pct weakness skill when caster hp <= hpCost)
    const hpCostSkill = CONTENT_PACK.skills.find(
      (sk) =>
        sk.trigger === 'active' &&
        sk.cost.type === 'hp_pct' &&
        (sk.effects?.some((e) => e.kind === 'apply_status' && e.statusId === 'weakness') ?? false),
    );
    if (hpCostSkill !== undefined) {
      const lowHpCaster: CreatureInstance = {
        ...base.party.members[2]!,
        hp: 1,
        maxHp: 100,
        skillIds: [hpCostSkill.id],
      };
      const lowHpState = withSyntheticBattle(base, {
        enemies: [corrodedTarget],
        partyMembers: [lowHpCaster],
        activeIndex: 0,
        chanceBp: 3000,
      });
      expect(
        projectRunStateToViewModel(lowHpState, { content: CONTENT_PACK }).battle?.binding?.pactSetupHint,
      ).toBeNull();
    }
  });

  it('renders .nc-pact-hint-strip between bindingBottom and battleActions, toggles --caution on 遭克慎入, memoizes DOM writes, and hides cleanly when absent', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const battleBaseVm = createPreviewViewModelSource('battle').getSnapshot();

    const makeBattleVm = (pactSetupHint: string | null | undefined): UiViewModel => {
      const baseBinding = battleBaseVm.battle!.binding!;
      const nextBinding: BindingTelemetryView = {
        ...baseBinding,
        ...(pactSetupHint !== undefined ? { pactSetupHint } : { pactSetupHint: undefined }),
      };
      return {
        ...battleBaseVm,
        phase: 'battle',
        battle: {
          ...battleBaseVm.battle!,
          binding: nextBinding,
        },
      };
    };

    const bindingBar = activeDom.host.findByClass('nc-binding-bar')!;
    const bindingBottom = activeDom.host.findByClass('nc-binding-bottom')!;
    const pactHintStrip = activeDom.host.findByClass('nc-pact-hint-strip')!;
    const battleActions = activeDom.host.findByClass('nc-battle-actions')!;

    // DOM order: bindingBottom -> pactHintStrip -> battleActions
    const bottomIdx = bindingBar.children.indexOf(bindingBottom);
    const hintIdx = bindingBar.children.indexOf(pactHintStrip);
    const actionsIdx = bindingBar.children.indexOf(battleActions);
    expect(bottomIdx).toBeGreaterThanOrEqual(0);
    expect(hintIdx).toBe(bottomIdx + 1);
    expect(actionsIdx).toBe(hintIdx + 1);

    // 1. Absent -> hidden
    hud.update(makeBattleVm(null), { isPreview: false });
    expect(pactHintStrip.hidden).toBe(true);

    // 2. Present (normal amber) -> visible with ◇ prefix, title, aria-label, NO --caution
    const normalHint = '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)';
    hud.update(makeBattleVm(normalHint), { isPreview: false });
    expect(pactHintStrip.hidden).toBe(false);
    expect(pactHintStrip.textContent).toBe(`◇ ${normalHint}`);
    expect(pactHintStrip.title).toBe(normalHint);
    expect(pactHintStrip.getAttribute('aria-label')).toBe(normalHint);
    expect(pactHintStrip.classList.contains('nc-pact-hint-strip--caution')).toBe(false);

    // 3. Memoization: identical hint triggers zero redundant textContent writes
    const writesAfterFirst = pactHintStrip.textWriteCount;
    hud.update(makeBattleVm(normalHint), { isPreview: false });
    expect(pactHintStrip.textWriteCount).toBe(writesAfterFirst);

    // 4. Caution hint (遭克慎入) -> adds --caution modifier
    const cautionHint = '提契：切[2]苔蚀兽→[L]冷苔润契 (+21%) · 遭克慎入';
    hud.update(makeBattleVm(cautionHint), { isPreview: false });
    expect(pactHintStrip.hidden).toBe(false);
    expect(pactHintStrip.textContent).toBe(`◇ ${cautionHint}`);
    expect(pactHintStrip.classList.contains('nc-pact-hint-strip--caution')).toBe(true);

    // 5. Cleared back to null -> hidden, class & aria reset
    hud.update(makeBattleVm(null), { isPreview: false });
    expect(pactHintStrip.hidden).toBe(true);
    expect(pactHintStrip.classList.contains('nc-pact-hint-strip--caution')).toBe(false);
    expect(pactHintStrip.getAttribute('aria-label')).toBeNull();

    hud.destroy();
  });
});

// =============================================================================
// Task 2: floorThemeMode Projection, Whispers & Telemetry Chip
// =============================================================================

describe('R48-A Task 2: floorThemeMode read-only projection, whispers & HUD telemetry chip', () => {
  it('omits DungeonView.floorTheme strictly when floorThemeMode is off or state.floorTheme is absent', () => {
    const legacyRun = createDefaultFloor1Run();
    expect(legacyRun.floorThemeMode).toBeUndefined();
    expect(legacyRun.floorTheme).toBeUndefined();

    const vm = projectRunStateToViewModel(legacyRun, { content: CONTENT_PACK });
    expect(vm.dungeon.floorTheme).toBeUndefined();
    expect('floorTheme' in vm.dungeon).toBe(false);

    // Even if floorThemeMode is explicitly false with stale floorTheme object, strictly omit
    const disabledState: RunState = {
      ...legacyRun,
      floorThemeMode: false,
      floorTheme: { ruleId: 'stele_mist', turn: 2 },
    };
    const vmDisabled = projectRunStateToViewModel(disabledState, { content: CONTENT_PACK });
    expect(vmDisabled.dungeon.floorTheme).toBeUndefined();
    expect('floorTheme' in vmDisabled.dungeon).toBe(false);
  });

  it('projects all 5 floor theme rules accurately and handles malformed theme inputs safely', () => {
    const themedRun = createDefaultFloor1Run({ floorThemeMode: true });
    // Real createRun({ floorThemeMode: true }) on Floor 1 starts with standard_lantern
    const vmF1 = projectRunStateToViewModel(themedRun, { content: CONTENT_PACK });
    expect(vmF1.dungeon.floorTheme).toEqual({
      ruleId: 'standard_lantern',
      turn: 0,
      chipLabel: '夜灯',
      title: '残庭夜灯',
      detail: '残灯外庭：常规提灯视野，稳定探明四邻',
      tone: 'neutral',
    });

    const cases: readonly {
      readonly theme: FloorThemeRuntimeState;
      readonly expected: Partial<FloorThemeView>;
    }[] = [
      {
        theme: { ruleId: 'stele_mist', turn: 4 },
        expected: {
          ruleId: 'stele_mist',
          turn: 4,
          chipLabel: '碑雾·视野5',
          title: '碑廊薄雾',
          tone: 'mist',
        },
      },
      {
        theme: {
          ruleId: 'patrol_lantern',
          turn: 7,
          patrolLanterns: [
            { id: 'lantern_1', route: [{ x: 1, y: 1 }, { x: 2, y: 1 }], routeIndex: 0, lightRadius: 3 },
            { id: 'lantern_2', route: [{ x: 3, y: 2 }, { x: 4, y: 2 }], routeIndex: 1, lightRadius: 3 },
          ],
        },
        expected: {
          ruleId: 'patrol_lantern',
          turn: 7,
          chipLabel: '巡灯×2',
          title: '镇印巡灯',
          tone: 'lantern',
        },
      },
      {
        theme: {
          ruleId: 'patrol_lantern',
          turn: 1,
          patrolLanterns: [],
        },
        expected: {
          ruleId: 'patrol_lantern',
          turn: 1,
          chipLabel: '巡灯',
          title: '镇印巡灯',
          tone: 'lantern',
        },
      },
      {
        theme: {
          ruleId: 'corrode_tide',
          turn: 0,
          corrodeTide: { period: 4, turn: 0, phase: 'calm', floodedMask: [] },
        },
        expected: {
          ruleId: 'corrode_tide',
          turn: 0,
          chipLabel: '蚀潮·平',
          title: '蚀潮漫阶',
          tone: 'tide_calm',
          tidePhase: 'calm',
        },
      },
      {
        theme: {
          ruleId: 'corrode_tide',
          turn: 2,
          corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: [] },
        },
        expected: {
          ruleId: 'corrode_tide',
          turn: 2,
          chipLabel: '蚀潮·警',
          title: '蚀潮漫阶',
          tone: 'tide_warning',
          tidePhase: 'warning',
        },
      },
      {
        theme: {
          ruleId: 'corrode_tide',
          turn: 3,
          corrodeTide: { period: 4, turn: 3, phase: 'surge', floodedMask: [] },
        },
        expected: {
          ruleId: 'corrode_tide',
          turn: 3,
          chipLabel: '蚀潮·涌',
          title: '蚀潮漫阶',
          tone: 'tide_surge',
          tidePhase: 'surge',
        },
      },
      {
        theme: { ruleId: 'bell_echo', turn: 12 },
        expected: {
          ruleId: 'bell_echo',
          turn: 12,
          chipLabel: '钟响·警+1',
          title: '钟廊回响',
          tone: 'echo',
        },
      },
    ];

    for (const c of cases) {
      const nextState: RunState = {
        ...themedRun,
        floorThemeMode: true,
        floorTheme: c.theme,
      };
      const vm = projectRunStateToViewModel(nextState, { content: CONTENT_PACK });
      expect(vm.dungeon.floorTheme).toBeDefined();
      expect(vm.dungeon.floorTheme).toMatchObject(c.expected);
      expect(vm.dungeon.floorTheme!.detail.length).toBeGreaterThan(6);
      expect(findForbiddenTerm(vm.dungeon.floorTheme!.chipLabel)).toBeNull();
      expect(findForbiddenTerm(vm.dungeon.floorTheme!.title)).toBeNull();
      expect(findForbiddenTerm(vm.dungeon.floorTheme!.detail)).toBeNull();
    }

    // Malformed resilience: unknown ruleId -> omitted; NaN turn & bad tide phase -> safe fallbacks
    const unknownRuleState = {
      ...themedRun,
      floorThemeMode: true,
      floorTheme: { ruleId: 'unknown_rule_xyz', turn: 5 },
    } as unknown as RunState;
    expect(projectRunStateToViewModel(unknownRuleState, { content: CONTENT_PACK }).dungeon.floorTheme).toBeUndefined();

    const malformedTideState = {
      ...themedRun,
      floorThemeMode: true,
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: Number.NaN,
        corrodeTide: { period: 4, turn: 0, phase: 'invalid_phase', floodedMask: [] },
      },
    } as unknown as RunState;
    const vmMalformedTide = projectRunStateToViewModel(malformedTideState, { content: CONTENT_PACK });
    expect(vmMalformedTide.dungeon.floorTheme?.turn).toBe(0);
    expect(vmMalformedTide.dungeon.floorTheme?.tidePhase).toBe('calm');
    expect(vmMalformedTide.dungeon.floorTheme?.chipLabel).toBe('蚀潮·平');
  });

  it('invalidates createLiveViewModelSource cached dungeon when floorTheme changes across turns', () => {
    const baseRun = createDefaultFloor1Run({ floorThemeMode: true });
    const fullFloodMask = new Array<boolean>(baseRun.dungeon.width * baseRun.dungeon.height).fill(false);
    let state: RunState = {
      ...baseRun,
      floor: 4,
      dungeon: { ...baseRun.dungeon, floorIndex: 4 },
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: 1,
        corrodeTide: { period: 4, turn: 1, phase: 'calm', floodedMask: fullFloodMask },
      },
    };
    const source = createLiveViewModelSource(() => state, { content: CONTENT_PACK });
    expect(source.getSnapshot().dungeon.floorTheme?.chipLabel).toBe('蚀潮·平');

    // Update ONLY floorTheme (same dungeon ref and stats.stepsTaken) -> cache MUST invalidate
    state = {
      ...state,
      floorTheme: {
        ruleId: 'corrode_tide',
        turn: 2,
        corrodeTide: { period: 4, turn: 2, phase: 'warning', floodedMask: fullFloodMask },
      },
    };
    expect(source.getSnapshot().dungeon.floorTheme?.chipLabel).toBe('蚀潮·警');
    expect(source.getSnapshot().dungeon.floorTheme?.tone).toBe('tide_warning');

    // Advance live sim wait step cleanly -> turn 3 enters surge phase
    state = step(state, { type: 'wait' }, CONTENT_PACK);
    expect(source.getSnapshot().dungeon.floorTheme?.tidePhase).toBe('surge');
    expect(source.getSnapshot().dungeon.floorTheme?.chipLabel).toBe('蚀潮·涌');
  });

  it('formats corrode_tide_surge whispers with headline priority for both damage > 0 and damage === 0 (1-HP floor)', () => {
    const base = createDefaultFloor1Run({ floorThemeMode: true });
    const active = base.party.members[0]!; // echo_eave -> 檐鸣兽

    const surgeHitEvents: readonly SimEvent[] = [
      {
        type: 'corrode_tide_surge',
        pos: { x: 2, y: 2 },
        actorUid: active.uid,
        damage: 7,
        floorTurn: 3,
      },
      { type: 'waited', tick: 9 }, // trailing non-headline event; headline surge MUST win
    ];
    const hitVm = projectRunStateToViewModel(
      { ...base, tick: 9, lastEvents: surgeHitEvents },
      { content: CONTENT_PACK },
    );
    expect(hitVm.latestEventLine).toBe('#9 蚀潮涌漫 · 檐鸣兽受蚀 -7 气血');

    const surgeFloorEvents: readonly SimEvent[] = [
      {
        type: 'corrode_tide_surge',
        pos: { x: 2, y: 2 },
        actorUid: active.uid,
        damage: 0,
        floorTurn: 7,
      },
      { type: 'waited', tick: 15 },
    ];
    const floorVm = projectRunStateToViewModel(
      { ...base, tick: 15, lastEvents: surgeFloorEvents },
      { content: CONTENT_PACK },
    );
    expect(floorVm.latestEventLine).toBe('#15 蚀潮涌漫 · 檐鸣兽 1 血保底未损');
  });

  it('renders conditional .nc-floor-chip--theme in HUD floor telemetry strip across all 7 tones, memoizes cleanly, and hides on legacy runs', () => {
    activeDom = installFakeDom();
    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    const baseVm = createPreviewViewModelSource('dungeon').getSnapshot();

    const baseTelemetry: FloorTelemetryView = {
      exploredPct: 30,
      remainingRoamers: 3,
      discoveredUnclaimedRelics: 0,
      discoveredUnclaimedSanctuaries: 0,
      stairsStatus: 'undiscovered',
      stairsLabel: '石阶·未寻',
    };

    const telemetryEl = activeDom.host.findByClass('nc-floor-telemetry')!;

    // 1. Legacy run (floorTheme === undefined): zero theme chip, exact legacy children preserved
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimalDungeonView({ floorTelemetry: baseTelemetry }),
      },
      { isPreview: false },
    );
    expect(telemetryEl.children.map((c) => c.textContent)).toEqual(['探索30%', '异兽3', '石阶·未寻']);
    expect(activeDom.host.findByClass('nc-floor-chip--theme')).toBeNull();

    // 2. Render all 7 FloorThemeTone variants
    const tones: readonly {
      readonly ruleId: FloorThemeRuleId;
      readonly tone: FloorThemeTone;
      readonly expectedClass: string;
      readonly chipLabel: string;
      readonly tidePhase?: 'calm' | 'warning' | 'surge';
    }[] = [
      { ruleId: 'standard_lantern', tone: 'neutral', expectedClass: 'nc-floor-chip--theme-neutral', chipLabel: '夜灯' },
      { ruleId: 'stele_mist', tone: 'mist', expectedClass: 'nc-floor-chip--theme-mist', chipLabel: '碑雾·视野5' },
      { ruleId: 'patrol_lantern', tone: 'lantern', expectedClass: 'nc-floor-chip--theme-lantern', chipLabel: '巡灯×2' },
      { ruleId: 'corrode_tide', tone: 'tide_calm', expectedClass: 'nc-floor-chip--theme-tide-calm', chipLabel: '蚀潮·平', tidePhase: 'calm' },
      { ruleId: 'corrode_tide', tone: 'tide_warning', expectedClass: 'nc-floor-chip--theme-tide-warning', chipLabel: '蚀潮·警', tidePhase: 'warning' },
      { ruleId: 'corrode_tide', tone: 'tide_surge', expectedClass: 'nc-floor-chip--theme-tide-surge', chipLabel: '蚀潮·涌', tidePhase: 'surge' },
      { ruleId: 'bell_echo', tone: 'echo', expectedClass: 'nc-floor-chip--theme-echo', chipLabel: '钟响·警+1' },
    ];

    let capturedThemeChip: FakeElement | null = null;
    for (const item of tones) {
      const theme: FloorThemeView = {
        ruleId: item.ruleId,
        turn: 2,
        chipLabel: item.chipLabel,
        title: `标题_${item.tone}`,
        detail: `说明_${item.tone}`,
        tone: item.tone,
        ...(item.tidePhase !== undefined ? { tidePhase: item.tidePhase } : {}),
      };
      hud.update(
        {
          ...baseVm,
          phase: 'explore',
          battle: null,
          dungeon: buildMinimalDungeonView({ floorTelemetry: baseTelemetry, floorTheme: theme }),
        },
        { isPreview: false },
      );
      const chip = activeDom.host.findByClass('nc-floor-chip--theme')!;
      expect(chip).not.toBeNull();
      expect(chip.hidden).toBe(false);
      expect(chip.textContent).toBe(item.chipLabel);
      expect(chip.classList.contains(item.expectedClass)).toBe(true);
      expect(chip.title).toContain(theme.detail);
      capturedThemeChip = chip;
    }

    // 3. Memoization: identical clone must NOT rewrite floorTelemetryEl
    const replaceSpy = vi.spyOn(telemetryEl, 'replaceChildren');
    const lastTheme: FloorThemeView = {
      ruleId: 'bell_echo',
      turn: 2,
      chipLabel: '钟响·警+1',
      title: '标题_echo',
      detail: '说明_echo',
      tone: 'echo',
    };
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimalDungeonView({
          floorTelemetry: { ...baseTelemetry },
          floorTheme: { ...lastTheme },
        }),
      },
      { isPreview: false },
    );
    expect(replaceSpy).not.toHaveBeenCalled();

    // 4. Clearing floorTheme hides the theme chip and restores exact legacy children
    hud.update(
      {
        ...baseVm,
        phase: 'explore',
        battle: null,
        dungeon: buildMinimalDungeonView({ floorTelemetry: baseTelemetry }),
      },
      { isPreview: false },
    );
    expect(capturedThemeChip!.hidden).toBe(true);
    expect(activeDom.host.findByClass('nc-floor-chip--theme')).toBeNull();
    expect(telemetryEl.children.map((c) => c.textContent)).toEqual(['探索30%', '异兽3', '石阶·未寻']);

    hud.destroy();
  });
});

// =============================================================================
// CSS, Responsive Ordering & Copy Redlines
// =============================================================================

describe('R48-A Redlines: CSS blur/pure-hex bans, responsive cascade, WCAG contrast & forbidden copy', () => {
  it('enforces styles.css redlines and defines .nc-pact-hint-strip + all 7 .nc-floor-chip--theme-* rules', () => {
    const css = fs.readFileSync(path.resolve(__dirname, '../src/ui/styles.css'), 'utf8');
    const stripped = css.replace(/\/\*[\s\S]*?\*\//g, '');

    // Zero blur, zero pure black/white hex literals
    expect(stripped).not.toMatch(/backdrop-filter:\s*blur\s*\(/i);
    expect(stripped).not.toMatch(/-webkit-backdrop-filter\s*:/i);
    expect(stripped).not.toMatch(/#(?:000000|ffffff)\b/i);
    expect(stripped).not.toMatch(/#(?:000|fff)(?![0-9a-f])/i);

    // Media query cascade ordering: lastIndexOf(780px) < indexOf(660px)
    const lastH780Idx = stripped.lastIndexOf('@media (max-height: 780px)');
    const firstH660Idx = stripped.indexOf('@media (max-height: 660px)');
    expect(lastH780Idx).toBeGreaterThan(-1);
    expect(firstH660Idx).toBeGreaterThan(lastH780Idx);

    // .nc-pact-hint-strip & --caution
    expect(stripped).toContain('.nc-pact-hint-strip');
    expect(stripped).toContain('.nc-pact-hint-strip--caution');
    const hintRule = /\.nc-pact-hint-strip\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(hintRule).toMatch(/font-size:\s*var\(--nc-fs-xs\)/);
    expect(hintRule).toMatch(/padding:\s*2px\s+8px/);
    const cautionRule = /\.nc-pact-hint-strip--caution\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(cautionRule).toMatch(/border-style:\s*dashed/);
    expect(cautionRule).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);
    expect(cautionRule).toMatch(/color:\s*var\(--nc-text-primary\)/);

    // All 7 floor theme chip modifiers
    for (const sel of [
      '.nc-floor-chip--theme-neutral',
      '.nc-floor-chip--theme-mist',
      '.nc-floor-chip--theme-lantern',
      '.nc-floor-chip--theme-tide-calm',
      '.nc-floor-chip--theme-tide-warning',
      '.nc-floor-chip--theme-tide-surge',
      '.nc-floor-chip--theme-echo',
    ] as const) {
      expect(stripped, `Missing CSS rule ${sel}`).toContain(sel);
    }

    const warningRule = /\.nc-floor-chip--theme-tide-warning\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(warningRule).toMatch(/border-style:\s*dashed/);
    expect(warningRule).toMatch(/border-color:\s*var\(--nc-amber-primary\)/);

    const surgeRule = /\.nc-floor-chip--theme-tide-surge\s*\{([^}]*)\}/.exec(stripped)?.[1] ?? '';
    expect(surgeRule).toMatch(/border-style:\s*dashed/);
    expect(surgeRule).toMatch(/border-color:\s*var\(--nc-danger-coral\)/);
    expect(surgeRule).toMatch(/color:\s*var\(--nc-text-primary\)/);

    // Compact responsive overrides inside @media (max-height: 780px) and @media (max-height: 660px)
    const extractBlockFrom = (src: string, startIdx: number): string => {
      const open = src.indexOf('{', startIdx);
      if (open < 0) return '';
      let depth = 0;
      for (let i = open; i < src.length; i += 1) {
        if (src[i] === '{') depth += 1;
        else if (src[i] === '}') {
          depth -= 1;
          if (depth === 0) return src.slice(open + 1, i);
        }
      }
      return '';
    };
    expect(extractBlockFrom(stripped, lastH780Idx)).toContain('.nc-pact-hint-strip');
    expect(extractBlockFrom(stripped, firstH660Idx)).toContain('.nc-pact-hint-strip');
  });

  it('contains zero forbidden terms across all owned R48-A source files', () => {
    const ownedFiles = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/styles.css',
    ] as const;

    for (const relPath of ownedFiles) {
      const raw = fs.readFileSync(path.resolve(__dirname, '..', relPath), 'utf8');
      const content = relPath.endsWith('.css') ? raw.replace(/\/\*[\s\S]*?\*\//g, '') : raw;
      expect(findForbiddenTerm(content), `${relPath} violated originality redline`).toBeNull();
      expect(content, `${relPath} must not contain 地牢`).not.toContain('地牢');
      expect(content, `${relPath} must not contain 三选一`).not.toContain('三选一');
    }

    // Dynamic species count check (never hardcoded)
    expect(CONTENT_PACK.species.length).toBeGreaterThan(0);
  });
});

// =============================================================================
// R49-Fix-A Regression Suite: LiveAdapter Pact Setup Parity & Whisper Clarity
// =============================================================================

function estimateMono12WidthPx(text: string): number {
  let width = 0;
  for (let i = 0; i < text.length; i += 1) {
    width += text.charCodeAt(i) > 0x2e7f ? 12.2 : 7.4;
  }
  return width;
}

describe('R49-Fix-A: Pact Setup Hint Sim Parity (P1-1..P1-3, R49 P1-1) & Concise Whispers (P2-6)', () => {
  it('[R48 P1-1] rejects bench hp_pct skills when switch-in damage leaves effectiveBenchHp <= hpCost, allows forced/healthy switches, and catches Ember missing-HP lethality', () => {
    const base = createDefaultFloor1Run();
    const activeNoSetup: CreatureInstance = {
      ...base.party.members[0]!, // echo_eave (spd 16)
      spd: 20,
      skillIds: ['echo_bell'],
    };
    const benchEmberBase: CreatureInstance = {
      ...base.party.members[2]!, // ember_candle (fire, ember)
      hp: 100,
      maxHp: 100,
      shield: 0,
      atk: 19,
      def: 10,
      spd: 11,
      skillIds: ['ember_sap'], // 8% maxHp = 8 HP cost, +1 weakness AoE
    };
    const sturdyFoe = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_hp_pct',
      row: 'front',
      hp: 140,
      maxHp: 140,
      shield: 0,
      atk: 16,
      def: 15,
      spd: 8,
      hostility: 20,
      skillIds: ['seal_etch'],
    });
    const seedProbe = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [{ ...activeNoSetup, skillIds: ['ember_kindle'] }, benchEmberBase],
      activeIndex: 0,
    });
    // Advance one real sim turn so sim populates exact enemyIntents[0].estimatedDamage against activeNoSetup
    const afterSeedTurn = step(seedProbe, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const realIntents = afterSeedTurn.battle!.enemyIntents;

    const probeState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [activeNoSetup, benchEmberBase],
      activeIndex: 0,
      enemyIntents: realIntents,
    });
    const probeVm = projectRunStateToViewModel(probeState, { content: CONTENT_PACK });
    const netDmg = probeVm.party[1]?.switchForecast?.estimatedNetDamage ?? 0;
    expect(netDmg).toBeGreaterThan(0);

    // 1. Bench starts at 8 + netDmg -> after switch-in takes netDmg -> post-switch HP === 8 <= hpCost(8) -> UNCASTABLE!
    const exactBlockedState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [activeNoSetup, { ...benchEmberBase, hp: 8 + netDmg }],
      activeIndex: 0,
      enemyIntents: probeState.battle!.enemyIntents,
    });
    const afterSwitchBlocked = step(
      exactBlockedState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchBlocked.party.members[1]!.hp).toBe(8);
    const afterTryCast = step(
      afterSwitchBlocked,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterTryCast.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_hp',
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(exactBlockedState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Bench starts at 9 + netDmg -> post-switch HP === 9 > hpCost(8) -> CASTABLE!
    const justCastableState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [activeNoSetup, { ...benchEmberBase, hp: 9 + netDmg }],
      activeIndex: 0,
      enemyIntents: probeState.battle!.enemyIntents,
    });
    const vmCastable = projectRunStateToViewModel(justCastableState, { content: CONTENT_PACK });
    expect(vmCastable.battle?.binding?.pactSetupHint).toBe('提契：切[2]烛烬兽→[J]灼松饲焰 (+8%)');
    const afterSwitchOk = step(
      justCastableState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const afterCastOk = step(afterSwitchOk, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const vmAfterCastOk = projectRunStateToViewModel(afterCastOk, { content: CONTENT_PACK });
    expect(
      (vmAfterCastOk.battle?.binding?.chancePct ?? 0) - (vmCastable.battle?.binding?.chancePct ?? 0),
    ).toBe(8);

    // 3. Forced switch (active HP === 0) takes 0 switch-in damage -> bench with 9 HP can still cast ember_sap
    const forcedState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [{ ...activeNoSetup, hp: 0 }, { ...benchEmberBase, hp: 9 }],
      activeIndex: 0,
      enemyIntents: probeState.battle!.enemyIntents,
    });
    expect(
      projectRunStateToViewModel(forcedState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBe('提契：切[2]烛烬兽→[J]灼松饲焰 (+8%)');

    // 4. Ember missing-HP lethality after heavy switch-in hit:
    // Measure exact full-HP vs post-switch-hit ember_sap damage via real step(), then pick
    // target HP === postSwitchDmg (> fullHpDmg) so full-HP cast survives while post-switch cast KOs!
    const heavyHitterBase = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_ember_lethal',
      row: 'front',
      hp: 140,
      maxHp: 140,
      shield: 0,
      atk: 65,
      def: 15,
      spd: 8,
      hostility: 20,
      skillIds: ['seal_etch'],
    });
    const benchEmberHeavy: CreatureInstance = {
      ...benchEmberBase,
      hp: 100,
      maxHp: 100,
      atk: 24,
    };
    const heavySeed = withSyntheticBattle(base, {
      enemies: [heavyHitterBase],
      partyMembers: [
        { ...activeNoSetup, hp: 200, maxHp: 200, skillIds: ['ember_kindle'] },
        benchEmberHeavy,
      ],
      activeIndex: 0,
    });
    const heavyIntents = step(heavySeed, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).battle!
      .enemyIntents;

    // Measure full-HP ember_sap damage directly (no switch-in damage)
    const fullHpCastState = withSyntheticBattle(base, {
      enemies: [heavyHitterBase],
      partyMembers: [benchEmberHeavy],
      activeIndex: 0,
    });
    const afterFullHpCast = step(fullHpCastState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const fullHpSapDmg = 140 - afterFullHpCast.battle!.enemies[0]!.hp;

    // Measure post-switch ember_sap damage after taking heavy switch-in hit
    const probeHeavySwitchState = withSyntheticBattle(base, {
      enemies: [heavyHitterBase],
      partyMembers: [activeNoSetup, benchEmberHeavy],
      activeIndex: 0,
      enemyIntents: heavyIntents,
    });
    const afterProbeHeavySwitch = step(
      probeHeavySwitchState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterProbeHeavySwitch.party.members[1]!.hp).toBeGreaterThan(8);
    expect(afterProbeHeavySwitch.party.members[1]!.hp).toBeLessThan(60);
    const afterProbeHeavyCast = step(
      afterProbeHeavySwitch,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const postSwitchSapDmg = 140 - afterProbeHeavyCast.battle!.enemies[0]!.hp;
    expect(postSwitchSapDmg).toBeGreaterThan(fullHpSapDmg);

    // Target HP === postSwitchSapDmg: forced switch (no switch-in hit -> fullHpSapDmg) survives & is recommended,
    // while living switch (heavy switch-in hit -> postSwitchSapDmg) KOs target -> MUST be suppressed!
    const exactBoundaryFoe: CreatureInstance = {
      ...heavyHitterBase,
      hp: postSwitchSapDmg,
    };
    const forcedSafeEmberState = withSyntheticBattle(base, {
      enemies: [exactBoundaryFoe],
      partyMembers: [{ ...activeNoSetup, hp: 0 }, benchEmberHeavy],
      activeIndex: 0,
      enemyIntents: heavyIntents,
    });
    expect(
      projectRunStateToViewModel(forcedSafeEmberState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBe('提契：切[2]烛烬兽→[J]灼松饲焰 (+8%)');

    const emberLethalState = withSyntheticBattle(base, {
      enemies: [exactBoundaryFoe],
      partyMembers: [activeNoSetup, benchEmberHeavy],
      activeIndex: 0,
      enemyIntents: heavyIntents,
    });
    const afterHeavySwitch = step(
      emberLethalState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const afterHeavyCast = step(
      afterHeavySwitch,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    // Verify real sim actually KOs the pact target (battle ends!)
    expect(afterHeavyCast.phase).toBe('explore');
    // And pactSetupHint MUST NOT recommend this lethal bench move!
    expect(
      projectRunStateToViewModel(emberLethalState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();
  });

  it('[R49 P1-1] accounts for living-switch turn-advance CD-1 unlock, corrode-1 stack decay, exact +24% bloom delta, and switch-turn corrode DoT KO', () => {
    const base = createDefaultFloor1Run();
    const activeNoSetup: CreatureInstance = {
      ...base.party.members[0]!,
      spd: 20,
      skillIds: ['echo_bell'],
    };
    const benchMoss = base.party.members[1]!; // corrode_moss
    const foeBase = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_turn_adv',
      row: 'front',
      hp: 160,
      maxHp: 160,
      shield: 0,
      spd: 8,
      hostility: 20,
      skillIds: ['basic_strike'],
    });

    // 1. Living switch with CD === 1 on [L]冷苔润契 -> ticks down to 0 on switch turn -> eligible!
    const cd1LivingState = withSyntheticBattle(base, {
      enemies: [foeBase],
      partyMembers: [activeNoSetup, benchMoss],
      activeIndex: 0,
      skillCooldowns: { [`${benchMoss.uid}:uni_moss_dew`]: 1 },
    });
    const vmCd1 = projectRunStateToViewModel(cd1LivingState, { content: CONTENT_PACK });
    expect(vmCd1.battle?.binding?.pactSetupHint).toBe('提契：切[2]苔蚀兽→[L]冷苔润契 (+21%)');
    const afterCd1Switch = step(
      cd1LivingState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterCd1Switch.battle?.skillCooldowns?.[`${benchMoss.uid}:uni_moss_dew`]).toBeUndefined();
    const afterCd1Cast = step(afterCd1Switch, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const vmAfterCd1 = projectRunStateToViewModel(afterCd1Cast, { content: CONTENT_PACK });
    expect(
      (vmAfterCd1.battle?.binding?.chancePct ?? 0) - (vmCd1.battle?.binding?.chancePct ?? 0),
    ).toBe(21);

    // 2. Forced switch (active HP === 0) with CD === 1 does NOT advance turn -> still locked!
    const cd1ForcedState = withSyntheticBattle(base, {
      enemies: [foeBase],
      partyMembers: [{ ...activeNoSetup, hp: 0 }, benchMoss],
      activeIndex: 0,
      skillCooldowns: { [`${benchMoss.uid}:uni_moss_dew`]: 1 },
    });
    expect(
      projectRunStateToViewModel(cd1ForcedState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 3. Living switch with target corrode === 2 decays to 1 -> bench corrode_bloom (cost >= 2) REJECTED!
    const benchBloomOnly: CreatureInstance = {
      ...benchMoss,
      skillIds: ['corrode_bloom'],
    };
    const corrode2State = withSyntheticBattle(base, {
      enemies: [{ ...foeBase, statuses: [{ id: 'corrode', stacks: 2, duration: 3 }] }],
      partyMembers: [activeNoSetup, benchBloomOnly],
      activeIndex: 0,
    });
    const afterCorrode2Switch = step(
      corrode2State,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const afterCorrode2TryCast = step(
      afterCorrode2Switch,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(
      afterCorrode2TryCast.lastEvents.some(
        (ev) => ev.type === 'action_ignored' && ev.reason === 'insufficient_stacks',
      ),
    ).toBe(true);
    expect(
      projectRunStateToViewModel(corrode2State, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 4. Living switch with target corrode === 3 decays to 2 -> bench corrode_bloom yields exact +24% (NOT +32%)!
    const corrode3State = withSyntheticBattle(base, {
      enemies: [{ ...foeBase, statuses: [{ id: 'corrode', stacks: 3, duration: 3 }] }],
      partyMembers: [activeNoSetup, benchBloomOnly],
      activeIndex: 0,
    });
    const vmCorrode3 = projectRunStateToViewModel(corrode3State, { content: CONTENT_PACK });
    expect(vmCorrode3.battle?.binding?.pactSetupHint).toBe('提契：切[2]苔蚀兽→[J]腐渊溃爆 (+24%)');
    const afterCorrode3Switch = step(
      corrode3State,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    const afterCorrode3Cast = step(
      afterCorrode3Switch,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    const vmAfterCorrode3 = projectRunStateToViewModel(afterCorrode3Cast, { content: CONTENT_PACK });
    expect(
      (vmAfterCorrode3.battle?.binding?.chancePct ?? 0) -
        (vmCorrode3.battle?.binding?.chancePct ?? 0),
    ).toBe(24);

    // 5. Switch-turn EOT corrode DoT ALREADY kills pact target (hp 6, shield 0, corrode 2 -> 6 DoT) -> excluded!
    const switchDotKoState = withSyntheticBattle(base, {
      enemies: [{ ...foeBase, hp: 6, shield: 0, statuses: [{ id: 'corrode', stacks: 2, duration: 2 }] }],
      partyMembers: [activeNoSetup, benchMoss],
      activeIndex: 0,
    });
    const afterDotKoSwitch = step(
      switchDotKoState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterDotKoSwitch.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(switchDotKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();
  });

  it('[R48 P1-2] excludes same-turn lethal pending_echo EOT discharge (with relic amp), switch-out pending_echo KO, and EOT corrode DoT KO', () => {
    const base = createDefaultFloor1Run();
    const echoWellSp = CONTENT_PACK.species.find((s) => s.id === 'echo_well')!;
    const activeWell: CreatureInstance = {
      uid: 'ally_well_r49',
      speciesId: echoWellSp.id,
      element: echoWellSp.element,
      clan: echoWellSp.clan,
      row: 'front',
      level: 1,
      hp: 102,
      maxHp: 102,
      shield: 10,
      atk: 15,
      def: 13,
      spd: 20,
      charge: 0,
      maxCharge: 4,
      weakness: 0,
      hostility: 0,
      skillIds: ['echo_ripple'], // power 13, echoRatio 0.45, calm -8 (+4%)
      affixes: [],
      statuses: [],
    };
    const waterFoe = makeEnemyFromContent('seal_ink', {
      uid: 'enemy_ink_echo',
      row: 'front',
      hp: 100,
      maxHp: 100,
      shield: 0,
      def: 11,
      spd: 8,
      hostility: 20,
      skillIds: ['basic_strike'],
    });
    // Measure exact direct + EOT echo damage in real sim on a 100-HP foe
    const probeEchoState = withSyntheticBattle(base, {
      enemies: [waterFoe],
      partyMembers: [activeWell],
      activeIndex: 0,
    });
    const afterProbeEcho = step(probeEchoState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const totalEchoTurnDmg = 100 - afterProbeEcho.battle!.enemies[0]!.hp;
    const attackEv = afterProbeEcho.lastEvents.find(
      (ev) => ev.type === 'attack_resolved' && ev.skillId === 'echo_ripple',
    );
    const directDmg = attackEv?.type === 'attack_resolved' ? attackEv.damage : 0;
    const eotEchoDmg = totalEchoTurnDmg - directDmg;
    expect(directDmg).toBeGreaterThan(0);
    expect(eotEchoDmg).toBeGreaterThan(0);

    // 1. Target HP === directDmg + eotEchoDmg -> survives direct hit, dies to EOT pending_echo!
    const echoKoState = withSyntheticBattle(base, {
      enemies: [{ ...waterFoe, hp: directDmg + eotEchoDmg }],
      partyMembers: [activeWell],
      activeIndex: 0,
    });
    const afterEchoKo = step(echoKoState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterEchoKo.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(echoKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 2. Target HP === directDmg + eotEchoDmg + 1 -> survives EOT with 1 HP -> recommended (+4%)!
    const echoSurviveState = withSyntheticBattle(base, {
      enemies: [{ ...waterFoe, hp: directDmg + eotEchoDmg + 1 }],
      partyMembers: [activeWell],
      activeIndex: 0,
    });
    const vmSurvive = projectRunStateToViewModel(echoSurviveState, { content: CONTENT_PACK });
    expect(vmSurvive.battle?.binding?.pactSetupHint).toBe('提契：[J]枯井余澜 (+4%)');
    const afterEchoSurvive = step(
      echoSurviveState,
      { type: 'use_skill', skillIndex: 0 },
      CONTENT_PACK,
    );
    expect(afterEchoSurvive.phase).toBe('battle');
    expect(afterEchoSurvive.battle!.enemies[0]!.hp).toBe(1);

    // 3. With relic_echo_bell (1.6x echo discharge), that same +1 HP target now dies at EOT -> excluded!
    const echoRelicKoState = withSyntheticBattle(base, {
      enemies: [{ ...waterFoe, hp: directDmg + eotEchoDmg + 1 }],
      partyMembers: [activeWell],
      activeIndex: 0,
      relics: [{ id: 'relic_echo_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    });
    const afterRelicKo = step(echoRelicKoState, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    expect(afterRelicKo.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(echoRelicKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 4. Switch-out pending_echo discharge KO (base & relic-amplified)
    const activeWithPendingEcho: CreatureInstance = {
      ...base.party.members[0]!, // echo_eave (echo clan)
      spd: 20,
      skillIds: ['echo_bell'],
      statuses: [{ id: 'pending_echo', stacks: 12, duration: 1 }],
    };
    const benchMoss = base.party.members[1]!;
    const lowFoe = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_switch_echo_ko',
      row: 'front',
      hp: 12,
      maxHp: 46,
      shield: 0,
      spd: 8,
      hostility: 20,
      skillIds: ['basic_strike'],
    });
    const switchEchoKoState = withSyntheticBattle(base, {
      enemies: [lowFoe],
      partyMembers: [activeWithPendingEcho, benchMoss],
      activeIndex: 0,
    });
    const afterSwitchEchoKo = step(
      switchEchoKoState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchEchoKo.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(switchEchoKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // Amplified switch-out pending_echo with relic_echo_bell: 10 * 1.6 = 16 >= 16 HP -> KO!
    const switchEchoRelicKoState = withSyntheticBattle(base, {
      enemies: [{ ...lowFoe, hp: 16 }],
      partyMembers: [
        { ...activeWithPendingEcho, statuses: [{ id: 'pending_echo', stacks: 10, duration: 1 }] },
        benchMoss,
      ],
      activeIndex: 0,
      relics: [{ id: 'relic_echo_bell', active: true, charges: 0, maxCharges: null, triggeredCount: 0 }],
    });
    const afterSwitchRelicKo = step(
      switchEchoRelicKoState,
      { type: 'switch_active', memberIndex: 1 },
      CONTENT_PACK,
    );
    expect(afterSwitchRelicKo.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(switchEchoRelicKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // 5. Same-turn EOT corrode DoT KO on active zero-damage cast ([L]冷苔润契)
    const activeCorrodeDotKoState = withSyntheticBattle(base, {
      enemies: [
        {
          ...lowFoe,
          hp: 6,
          shield: 0,
          statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        },
      ],
      partyMembers: [benchMoss],
      activeIndex: 0,
    });
    const afterCorrodeDotKo = step(
      activeCorrodeDotKoState,
      { type: 'use_skill', skillIndex: 2 },
      CONTENT_PACK,
    );
    expect(afterCorrodeDotKo.phase).toBe('explore');
    expect(
      projectRunStateToViewModel(activeCorrodeDotKoState, { content: CONTENT_PACK }).battle?.binding
        ?.pactSetupHint,
    ).toBeNull();

    // With 7 HP, target survives EOT corrode (6 DoT) with 1 HP -> recommended!
    const activeCorrodeSurviveState = withSyntheticBattle(base, {
      enemies: [
        {
          ...lowFoe,
          hp: 7,
          shield: 0,
          statuses: [{ id: 'corrode', stacks: 2, duration: 2 }],
        },
      ],
      partyMembers: [benchMoss],
      activeIndex: 0,
    });
    expect(
      projectRunStateToViewModel(activeCorrodeSurviveState, { content: CONTENT_PACK }).battle
        ?.binding?.pactSetupHint,
    ).toBe('提契：[L]冷苔润契 (+21%)');
  });

  it('[R48 P1-3] reflects active-slot bond affix pactBonusBp shift when switching away from or onto affix_gentle_aura', () => {
    const base = createDefaultFloor1Run();
    const sturdyFoe = makeEnemyFromContent('seal_stele', {
      uid: 'enemy_stele_affix',
      row: 'front',
      hp: 120,
      maxHp: 120,
      shield: 0,
      spd: 8,
      hostility: 20,
      skillIds: ['basic_strike'],
    });

    // 1. Active holds affix_gentle_aura (+5%), bench has NO bond affix and only +5% calm (uni_lantern_mend)
    // Switching loses +5% and casting gains +5% -> net deltaPct === 0 -> REJECTED!
    const activeGentle: CreatureInstance = {
      ...base.party.members[0]!,
      spd: 20,
      affixes: ['affix_gentle_aura'],
      skillIds: ['echo_bell'],
    };
    const benchPlainCalm: CreatureInstance = {
      ...base.party.members[1]!,
      affixes: [],
      charge: 1,
      skillIds: ['uni_lantern_mend'], // calm -10 hostility = +5%
    };
    const loseAffixState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [activeGentle, benchPlainCalm],
      activeIndex: 0,
    });
    const vmBeforeLose = projectRunStateToViewModel(loseAffixState, { content: CONTENT_PACK });
    const afterSwitchLose = step(loseAffixState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const afterCastLose = step(afterSwitchLose, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK);
    const vmAfterLose = projectRunStateToViewModel(afterCastLose, { content: CONTENT_PACK });
    expect(
      (vmAfterLose.battle?.binding?.chancePct ?? 0) -
        (vmBeforeLose.battle?.binding?.chancePct ?? 0),
    ).toBe(0);
    expect(vmBeforeLose.battle?.binding?.pactSetupHint).toBeNull();

    // 2. Active has NO bond affix, bench holds affix_gentle_aura (+5%) + [L]冷苔润契 (+21%) -> exact +26%!
    const activePlain: CreatureInstance = {
      ...base.party.members[0]!,
      spd: 20,
      affixes: [],
      skillIds: ['echo_bell'],
    };
    const benchGentleMoss: CreatureInstance = {
      ...base.party.members[1]!,
      affixes: ['affix_gentle_aura'],
    };
    const gainAffixState = withSyntheticBattle(base, {
      enemies: [sturdyFoe],
      partyMembers: [activePlain, benchGentleMoss],
      activeIndex: 0,
    });
    const vmBeforeGain = projectRunStateToViewModel(gainAffixState, { content: CONTENT_PACK });
    expect(vmBeforeGain.battle?.binding?.pactSetupHint).toBe('提契：切[2]苔蚀兽→[L]冷苔润契 (+26%)');
    const afterSwitchGain = step(gainAffixState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const afterCastGain = step(afterSwitchGain, { type: 'use_skill', skillIndex: 2 }, CONTENT_PACK);
    const vmAfterGain = projectRunStateToViewModel(afterCastGain, { content: CONTENT_PACK });
    expect(
      (vmAfterGain.battle?.binding?.chancePct ?? 0) -
        (vmBeforeGain.battle?.binding?.chancePct ?? 0),
    ).toBe(26);
  });

  it('[R49 P2-6] keeps Vault and Sanctuary whisper templates concise within 277px (1024x640) and 365px (1280x720) without dropping hotkeys or hostility numbers', () => {
    const base = createDefaultFloor1Run();
    const relicId = CONTENT_PACK.relics[0]!.id;

    // Pending sanctuary whisper
    const pendingSanctuaryState: RunState = {
      ...base,
      sanctuaryMode: true,
      pendingSanctuaryId: 'sanc_1',
      dungeon: {
        ...base.dungeon,
        sanctuaries: [{ id: 'sanc_1', pos: { x: 2, y: 2 }, used: false }],
      },
    };
    const vmPendingSanc = projectRunStateToViewModel(pendingSanctuaryState, { content: CONTENT_PACK });
    expect(vmPendingSanc.latestEventLine).toContain('憩息');
    expect(vmPendingSanc.latestEventLine).toContain('[1]');
    expect(vmPendingSanc.latestEventLine).toContain('[2]');
    expect(vmPendingSanc.latestEventLine).toContain('[0]');
    expect(estimateMono12WidthPx(vmPendingSanc.latestEventLine!)).toBeLessThanOrEqual(277);

    // Pending vault whisper (preserves r45 assertions: 藏器宝库 + 慎启偏匣)
    const pendingVaultState: RunState = {
      ...base,
      vaultMode: true,
      pendingVaultId: 'vault_1',
      dungeon: {
        ...base.dungeon,
        vaults: [{ id: 'vault_1', pos: { x: 3, y: 3 }, opened: false, alertRadius: 9 }],
      },
    };
    const vmPendingVault = projectRunStateToViewModel(pendingVaultState, { content: CONTENT_PACK });
    expect(vmPendingVault.latestEventLine).toContain('藏器宝库');
    expect(vmPendingVault.latestEventLine).toContain('慎启偏匣');
    expect(vmPendingVault.latestEventLine).toContain('[1]');
    expect(vmPendingVault.latestEventLine).toContain('[2]');
    expect(vmPendingVault.latestEventLine).toContain('[0]');
    expect(estimateMono12WidthPx(vmPendingVault.latestEventLine!)).toBeLessThanOrEqual(277);

    // Resolved & entered events with 2-digit tick prefix (#99 )
    // Relic-bearing vault_resolved whispers append compact ▲/▼ numeric cues (R119-Play-2) within 2-line 554px / <=56-char budget;
    // all non-relic vault & sanctuary whispers stay strictly within single-line 277px budget.
    const eventSamples: readonly {
      readonly event: SimEvent;
      readonly mustContain: readonly string[];
      readonly hasRelicCue?: boolean;
    }[] = [
      {
        event: {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          relicId,
          hostilityDelta: 8,
          alertedEncounterIds: ['e1', 'e2'],
        },
        mustContain: ['破印夺珍', '惊2兽·敌意+8', '▲', '▼'],
        hasRelicCue: true,
      },
      {
        event: {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'plunder',
          healed: 36,
          hostilityDelta: 8,
          alertedEncounterIds: ['e1', 'e2'],
        },
        mustContain: ['破印夺珍', '+36', '惊2兽·敌意+8'],
      },
      {
        event: {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'skim',
          relicId,
          hostilityDelta: 0,
        },
        mustContain: ['慎启偏匣', '零敌意', '▲', '▼'],
        hasRelicCue: true,
      },
      {
        event: {
          type: 'vault_resolved',
          vaultId: 'vault_1',
          choice: 'leave',
          hostilityDelta: 0,
        },
        mustContain: ['暂离', '[E]'],
      },
      {
        event: {
          type: 'sanctuary_resolved',
          sanctuaryId: 'sanc_1',
          choice: 'kindle',
          hostilityDelta: 10,
        },
        mustContain: ['燃灯疗伤', '+10'],
      },
      {
        event: {
          type: 'sanctuary_resolved',
          sanctuaryId: 'sanc_1',
          choice: 'meditate',
          hostilityDelta: -15,
        },
        mustContain: ['敛息镇魂', '-15', '+1'],
      },
      {
        event: {
          type: 'sanctuary_resolved',
          sanctuaryId: 'sanc_1',
          choice: 'leave',
          hostilityDelta: 0,
        },
        mustContain: ['暂留', '[E]'],
      },
      {
        event: {
          type: 'vault_entered',
          vaultId: 'vault_1',
          pos: { x: 12, y: 15 },
          alertRadius: 9,
        },
        mustContain: ['慎启偏匣'],
      },
      {
        event: {
          type: 'action_ignored',
          inputType: 'wait',
          reason: 'vault_choice_pending',
        },
        mustContain: ['慎启偏匣', '[1]', '[2]', '[0]'],
      },
      {
        event: {
          type: 'action_ignored',
          inputType: 'wait',
          reason: 'sanctuary_choice_pending',
        },
        mustContain: ['[1]', '[2]', '[0]'],
      },
    ];

    for (const sample of eventSamples) {
      const vm = projectRunStateToViewModel(
        {
          ...base,
          sanctuaryMode: true,
          vaultMode: true,
          tick: 99,
          lastEvents: [sample.event],
        },
        { content: CONTENT_PACK },
      );
      expect(vm.latestEventLine).toBeTruthy();
      for (const token of sample.mustContain) {
        expect(vm.latestEventLine).toContain(token);
      }
      expect(findForbiddenTerm(vm.latestEventLine!)).toBeNull();
      const maxWidthPx = sample.hasRelicCue ? 554 : 277;
      if (sample.hasRelicCue) {
        expect(vm.latestEventLine!.length).toBeLessThanOrEqual(56);
      }
      expect(
        estimateMono12WidthPx(vm.latestEventLine!),
        `Whisper too wide at 1024x640 (${maxWidthPx}px): ${vm.latestEventLine}`,
      ).toBeLessThanOrEqual(maxWidthPx);
    }
  });
});
