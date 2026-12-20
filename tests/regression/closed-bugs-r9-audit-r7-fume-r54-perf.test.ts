import { afterEach, describe, expect, it } from 'vitest';
import { CONTENT_PACK } from '../../src/data/content-pack';
import {
  step,
  type BattleState,
  type CreatureInstance,
  type RunState,
} from '../../src/sim/index';
import { mountEliteTrialModal } from '../../src/ui/eliteTrialModal';
import { mountHud } from '../../src/ui/hud';
import { projectRunStateToViewModel } from '../../src/ui/liveAdapter';
import { mountSettlementOverlay } from '../../src/ui/settlementOverlay';
import { SHOTS_ON_NON_COMPARABLE_TAG } from '../../tools/playtest/cdp';
import {
  PASSIVE_PROBE_SCRIPT,
  type BattleEntryMetric,
  type DomSnapshot,
  type FramePacingSummary,
  type LongTaskSummary,
  type WalkSampleMetrics,
} from '../../tools/playtest/probe';
import {
  serializeDomCheckpoint,
  validateCrossRunHzComparability,
  validateRunPerfBudget,
} from '../../tools/playtest/playthrough';
import {
  evaluateWalkBurstMetrics,
  formatBattleEntryLine,
  formatFramePacingLine,
  validateBattleEntries,
  validateWalkBurstPerf,
  type BattleEntryValidationTarget,
} from '../../tools/playtest/run';
import {
  BattleUiMirror,
  createShadowRun,
  decideBattleAction,
  verifyDomMatchesShadow,
} from '../../tools/playtest/strategy';

// =============================================================================
// Minimal Real-Tree DOM Harness for Mounting Real `mountHud` / `mountEliteTrialModal`
// / `mountSettlementOverlay` and Executing `PASSIVE_PROBE_SCRIPT.readDom()`
// =============================================================================

function createNoopCanvas2dContext(): CanvasRenderingContext2D {
  const base: Record<string, unknown> = {
    measureText: () => ({ width: 8 }),
    createLinearGradient: () => ({ addColorStop() {} }),
    createRadialGradient: () => ({ addColorStop() {} }),
    globalAlpha: 1,
    fillStyle: '#000',
    strokeStyle: '#000',
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'top',
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: 'transparent',
    shadowBlur: 0,
  };
  return new Proxy(base, {
    get(target, prop) {
      if (prop in target) return target[prop as string];
      return () => {};
    },
    set(target, prop, value) {
      target[prop as string] = value;
      return true;
    },
  }) as unknown as CanvasRenderingContext2D;
}

function camelToKebab(prop: string): string {
  return prop.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function kebabToCamel(attr: string): string {
  return attr.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
}

class MiniElement {
  public readonly tagName: string;
  public parentNode: MiniElement | null = null;
  public readonly children: MiniElement[] = [];
  public id = '';
  public hidden = false;
  public disabled = false;
  public tabIndex = 0;
  public type = '';
  public title = '';
  public width = 0;
  public height = 0;
  public readonly style: Record<string, string> = {};
  private _textContent = '';
  private readonly _classes = new Set<string>();
  private readonly _attrs = new Map<string, string>();
  private readonly _datasetRaw: Record<string, string> = {};
  public readonly dataset: Record<string, string>;
  public readonly classList: {
    add(...tokens: string[]): void;
    remove(...tokens: string[]): void;
    toggle(token: string, force?: boolean): boolean;
    contains(token: string): boolean;
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
    const self = this;
    this.classList = {
      add(...tokens: string[]) {
        for (const t of tokens) {
          for (const part of t.split(/\s+/)) {
            if (part.length > 0) self._classes.add(part);
          }
        }
      },
      remove(...tokens: string[]) {
        for (const t of tokens) self._classes.delete(t);
      },
      toggle(token: string, force?: boolean) {
        const next = force ?? !self._classes.has(token);
        if (next) self._classes.add(token);
        else self._classes.delete(token);
        return next;
      },
      contains(token: string) {
        return self._classes.has(token);
      },
    };
    this.dataset = new Proxy(this._datasetRaw, {
      get(target, prop) {
        if (typeof prop !== 'string') return undefined;
        return target[prop];
      },
      set(target, prop, value) {
        if (typeof prop === 'string') {
          const str = String(value);
          target[prop] = str;
          self._attrs.set(`data-${camelToKebab(prop)}`, str);
        }
        return true;
      },
      deleteProperty(target, prop) {
        if (typeof prop === 'string') {
          delete target[prop];
          self._attrs.delete(`data-${camelToKebab(prop)}`);
        }
        return true;
      },
    });
  }

  public get className(): string {
    return Array.from(this._classes).join(' ');
  }

  public set className(value: string) {
    this._classes.clear();
    for (const part of String(value ?? '').split(/\s+/)) {
      if (part.length > 0) this._classes.add(part);
    }
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._textContent;
    return this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string | null) {
    this.children.length = 0;
    this._textContent = value ?? '';
  }

  public appendChild<T extends MiniElement>(child: T): T {
    if (child.parentNode) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  public replaceChildren(...nodes: MiniElement[]): void {
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
    this._textContent = '';
    for (const n of nodes) this.appendChild(n);
  }

  public remove(): void {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
  }

  public setAttribute(name: string, value: string): void {
    this._attrs.set(name, String(value));
    if (name === 'id') this.id = String(value);
    if (name === 'hidden') this.hidden = true;
    if (name.startsWith('data-')) {
      this._datasetRaw[kebabToCamel(name.slice(5))] = String(value);
    }
  }

  public getAttribute(name: string): string | null {
    if (name === 'hidden') return this.hidden ? '' : null;
    return this._attrs.get(name) ?? null;
  }

  public removeAttribute(name: string): void {
    this._attrs.delete(name);
    if (name === 'hidden') this.hidden = false;
    if (name.startsWith('data-')) {
      delete this._datasetRaw[kebabToCamel(name.slice(5))];
    }
  }

  public addEventListener(): void {}
  public removeEventListener(): void {}
  public focus(): void {}
  public blur(): void {}
  public getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 32, right: 100, bottom: 32 };
  }
  public getContext(type: string): CanvasRenderingContext2D | null {
    return type === '2d' ? createNoopCanvas2dContext() : null;
  }

  public contains(other: unknown): boolean {
    if (other === this) return true;
    for (const c of this.children) {
      if (c.contains(other)) return true;
    }
    return false;
  }

  public matchesSimple(part: string): boolean {
    let rest = part.trim();
    if (rest.length === 0) return false;
    // Support :not(...) negation pseudo-class
    const notRe = /:not\(([^)]+)\)/g;
    let notMatch: RegExpExecArray | null;
    while ((notMatch = notRe.exec(rest)) !== null) {
      if (this.matches(notMatch[1]!)) return false;
    }
    rest = rest.replace(notRe, '');
    if (rest.includes(':')) {
      throw new Error(`Unsupported pseudo-selector in MiniElement harness: "${part}"`);
    }
    // Attribute selectors: [attr] or [attr="val"]
    const attrRe = /\[([^\]=]+)(?:=["']?([^\]"']+)["']?)?\]/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rest)) !== null) {
      const attrName = m[1]!;
      const expected = m[2];
      const actual = this.getAttribute(attrName);
      if (actual === null) return false;
      if (expected !== undefined && actual !== expected) return false;
    }
    rest = rest.replace(attrRe, '');
    // Class selectors: .foo.bar
    const classes: string[] = [];
    rest = rest.replace(/\.([a-zA-Z0-9_-]+)/g, (_, cls: string) => {
      classes.push(cls);
      return '';
    });
    for (const cls of classes) {
      if (!this._classes.has(cls)) return false;
    }
    // Tag selector (optional)
    if (rest.length > 0 && rest !== '*') {
      if (this.tagName !== rest.toUpperCase()) return false;
    }
    return true;
  }

  private matchesSingleSelector(selector: string): boolean {
    const tokens = selector
      .trim()
      .replace(/\s*>\s*/g, ' > ')
      .split(/\s+/)
      .filter((t) => t.length > 0);
    if (tokens.length === 0) return false;
    let idx = tokens.length - 1;
    if (!this.matchesSimple(tokens[idx]!)) return false;
    idx -= 1;
    let cur: MiniElement | null = this.parentNode;
    while (idx >= 0) {
      if (tokens[idx] === '>') {
        idx -= 1;
        if (idx < 0 || cur === null || !cur.matchesSimple(tokens[idx]!)) {
          return false;
        }
        cur = cur.parentNode;
        idx -= 1;
      } else {
        const targetPart = tokens[idx]!;
        let found = false;
        while (cur !== null) {
          if (cur.matchesSimple(targetPart)) {
            found = true;
            cur = cur.parentNode;
            break;
          }
          cur = cur.parentNode;
        }
        if (!found) return false;
        idx -= 1;
      }
    }
    return true;
  }

  public matches(selector: string): boolean {
    return selector
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0)
      .some((branch) => this.matchesSingleSelector(branch));
  }

  public closest(selector: string): MiniElement | null {
    let cur: MiniElement | null = this;
    while (cur !== null) {
      if (cur.matches(selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  public querySelectorAll(selector: string): MiniElement[] {
    const out: MiniElement[] = [];
    const walk = (node: MiniElement): void => {
      for (const c of node.children) {
        if (c.matches(selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  public querySelector(selector: string): MiniElement | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

interface MountedUiEnv {
  readonly root: MiniElement;
  readonly doc: {
    readonly activeElement: MiniElement | null;
    createElement(tag: string): MiniElement;
    querySelector(sel: string): MiniElement | null;
    querySelectorAll(sel: string): MiniElement[];
    addEventListener(): void;
    removeEventListener(): void;
  };
  readonly win: Record<string, unknown>;
  readDom(): DomSnapshot;
  restore(): void;
}

function installMountedUiEnv(): MountedUiEnv {
  const savedDescriptors = {
    document: Object.getOwnPropertyDescriptor(globalThis, 'document'),
    window: Object.getOwnPropertyDescriptor(globalThis, 'window'),
    HTMLElement: Object.getOwnPropertyDescriptor(globalThis, 'HTMLElement'),
  };
  const root = new MiniElement('div');
  const doc = {
    activeElement: null as MiniElement | null,
    createElement: (tag: string) => new MiniElement(tag),
    querySelector: (sel: string) => root.querySelector(sel),
    querySelectorAll: (sel: string) => root.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  const win: Record<string, unknown> = {
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    matchMedia: () => ({ matches: false }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
    performance: { now: () => 100 },
  };
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', {
    value: MiniElement,
    configurable: true,
    writable: true,
  });

  new Function(
    'window',
    'document',
    'performance',
    'MutationObserver',
    'PerformanceObserver',
    'CanvasRenderingContext2D',
    PASSIVE_PROBE_SCRIPT,
  )(win, doc, win.performance, undefined, undefined, undefined);

  return {
    root,
    doc,
    win,
    readDom: () => (win.__ncPlaytestProbe as { readonly readDom: () => DomSnapshot }).readDom(),
    restore() {
      for (const key of ['document', 'window', 'HTMLElement'] as const) {
        const desc = savedDescriptors[key];
        if (desc === undefined) {
          delete (globalThis as Record<string, unknown>)[key];
        } else {
          Object.defineProperty(globalThis, key, desc);
        }
      }
    },
  };
}

// =============================================================================
// Battle Fixture Helpers for 3F-3 Boss `f3_fume`
// =============================================================================

const SPECIES_BY_ID = new Map(CONTENT_PACK.species.map((s) => [s.id, s]));

function makeUnit(
  speciesId: string,
  uid: string,
  row: 'front' | 'back',
  overrides: Partial<CreatureInstance> = {},
): CreatureInstance {
  const def = SPECIES_BY_ID.get(speciesId);
  if (!def) throw new Error(`Unknown species ${speciesId}`);
  return {
    uid,
    speciesId,
    clan: def.clan,
    element: def.element,
    row,
    level: 1,
    hp: def.baseStats.maxHp,
    maxHp: def.baseStats.maxHp,
    atk: def.baseStats.atk,
    def: def.baseStats.def,
    spd: def.baseStats.spd,
    shield: def.startingShield ?? 0,
    charge: 2,
    maxCharge: 4,
    weakness: 0,
    hostility: 0,
    skillIds: [...def.skillIds],
    statuses: [],
    affixes: [],
    ...overrides,
  };
}

function makeF3FumeBattleState(opts: {
  readonly party: readonly CreatureInstance[];
  readonly activeIndex?: number;
  readonly bossHp?: number;
  readonly bossShield?: number;
  readonly bossWeakness?: number;
  readonly addHp: number;
  readonly addShield?: number;
  readonly remainingTurns: number;
}): RunState {
  const base = createShadowRun(20260303, 5);
  const boss = makeUnit('corrode_fume', 'boss-f3-fume', 'front', {
    hp: opts.bossHp ?? 200,
    maxHp: 220,
    atk: 26,
    def: 12,
    spd: 12,
    shield: opts.bossShield ?? 18,
    weakness: opts.bossWeakness ?? 0,
    hostility: 0,
  });
  const add = makeUnit('corrode_thorn', 'add-corrode-thorn', 'back', {
    hp: opts.addHp,
    maxHp: 90,
    atk: 16,
    def: 8,
    spd: 11,
    shield: opts.addShield ?? 0,
    weakness: 0,
    hostility: 0,
  });
  const battle: BattleState = {
    encounterId: 'enc_f3_boss_fume',
    isBoss: true,
    turn: 2,
    enemies: [boss, add],
    enemyIntents: [],
    enemyShieldBroken: false,
    brokenEnemyUids: [],
    enemyAdvantageHits: 0,
    enemyAdvantageHitsByUid: {},
    enemyEnrageStacks: 0,
    awaitingAction: 'player',
    pactTargetUid: boss.uid,
    pactAttempts: 0,
    maxPactAttempts: 3,
    pactFactors: {
      weakness: boss.weakness,
      sameClanCount: 0,
      hostility: 0,
      chanceBp: 500,
      breakdown: { baseBp: 500, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
      bondCondition: { kind: 'clear_adds' },
      conditionMet: false,
    },
    bossState: {
      archetypeId: 'f3_fume',
      bossUid: boss.uid,
      phase: 1,
      maxPhases: 2,
      phaseThresholdsBp: [5000],
      turnsSinceCharge: 0,
      summonCount: 0,
      charge: {
        ultimateId: 'fume_blight',
        element: 'fire',
        targetRow: 'back',
        basePower: 46,
        pierceShield: false,
        remainingTurns: opts.remainingTurns,
        totalTurns: 2,
        interruptKinds: ['clear_adds', 'min_weakness', 'charge_lock'],
        interruptMinWeakness: 2,
        backlashDamageBp: 800,
        backlashWeakness: 2,
        backlashVulnerable: 1,
        applyCorrode: 2,
        applyVulnerable: 2,
      },
    },
    skillCooldowns: {},
  };
  return {
    ...base,
    phase: 'battle',
    floor: 3,
    floorHostility: 0,
    party: {
      members: [...opts.party],
      activeIndex: opts.activeIndex ?? 0,
      maxSize: 3,
    },
    battle,
  };
}

describe('Round 9 Regression Guards — Audit R7 (#1–#5: R54 Real-DOM Settlement/EliteTrial, f3_fume clear_adds, Canonical 60Hz Perf)', () => {
  let mountedEnv: MountedUiEnv | null = null;

  afterEach(() => {
    mountedEnv?.restore();
    mountedEnv = null;
  });

  it('Finding #1 [P0] + #3 [P1] + #4 [P1]: real mountHud + mountEliteTrialModal + mountSettlementOverlay stay 100% synced across explore (pending eliteTrial), battle, and victory/gameover settlement', () => {
    mountedEnv = installMountedUiEnv();
    let hud: ReturnType<typeof mountHud> | null = null;
    let eliteTrialModal: ReturnType<typeof mountEliteTrialModal> | null = null;
    let settlementOverlay: ReturnType<typeof mountSettlementOverlay> | null = null;
    try {
      hud = mountHud(mountedEnv.root as unknown as HTMLElement, {
        onUseSkill() {},
        onAttemptPact() {},
      });
      eliteTrialModal = mountEliteTrialModal(mountedEnv.root as unknown as HTMLElement, {
        onChoose() {},
      });
      settlementOverlay = mountSettlementOverlay(mountedEnv.root as unknown as HTMLElement);

      // Build a real 11-mode run with 2 active `corrode` relics (1 active synergy) + explored pending Elite Trial
      // Scan deterministic seeds 1..64 instead of hardcoding seed=42 so dungeon-gen RNG changes never flake.
      let base9: RunState | null = null;
      for (let seed = 1; seed <= 64; seed += 1) {
        const cand = createShadowRun(seed, 5);
        if ((cand.dungeon.eliteTrials ?? []).length > 0) {
          base9 = cand;
          break;
        }
      }
      expect(base9).not.toBeNull();
      const trial = (base9!.dungeon.eliteTrials ?? [])[0];
      expect(trial).toBeDefined();
      const explored = [...base9!.dungeon.explored];
      const visible = [...base9!.dungeon.visible];
      const trialIdx = trial!.pos.y * base9!.dungeon.width + trial!.pos.x;
      explored[trialIdx] = true;
      visible[trialIdx] = true;
      const activeRelics = [
        { id: 'relic_corrode_censer', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        { id: 'relic_shatter_net', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
      ];
      const exploreState: RunState = {
        ...base9!,
        relics: activeRelics,
        pendingEliteTrialId: trial!.id,
        dungeon: {
          ...base9!.dungeon,
          explored,
          visible,
          playerPos: { ...trial!.pos },
        },
      };

      const renderAll = (state: RunState): DomSnapshot => {
        const vm = projectRunStateToViewModel(state, { content: CONTENT_PACK });
        hud!.update(vm);
        // Let real `projectRunStateToViewModel` (not synthetic test logic) decide modal offer projection
        eliteTrialModal!.update(vm.eliteTrialOffer ?? null);
        settlementOverlay!.update(vm.settlement, vm.codex, false);
        return mountedEnv!.readDom();
      };

      // (1) Explore with explored pending Elite Trial + 1 active synergy:
      //     R54 renders `.nc-synergy-strip` (1 pill), `.nc-floor-chip--elite-trial` ("试炼1"),
      //     `.nc-elite-trial-backdrop` (2 `.nc-elite-trial-options button`), and hides `.nc-whisper-bar`.
      const exploreDom = renderAll(exploreState);
      expect(exploreDom.relicSynergyActiveCount).toBe(1);
      expect(exploreDom.eliteTrialOpen).toBe(true);
      expect(exploreDom.eliteTrialOptionCount).toBe(2);
      expect(exploreDom.floorTelemetryEliteTrialCount).toBe(1);
      expect(exploreDom.whisperBarVisible).toBe(false);
      expect(verifyDomMatchesShadow(exploreDom, exploreState)).toEqual([]);

      // Checkpoint digest encodes `:et=1` and `syn=1`
      const exploreDigest = serializeDomCheckpoint('r54-explore', exploreDom);
      expect(exploreDigest).toContain(':et=1');
      expect(exploreDigest).toContain('syn=1');

      // Negative controls for Finding #3 [P1]
      expect(
        verifyDomMatchesShadow({ ...exploreDom, eliteTrialOptionCount: 1 }, exploreState).some((e) =>
          e.includes('elite trial option count'),
        ),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow({ ...exploreDom, whisperBarVisible: true }, exploreState).some((e) =>
          e.includes('.nc-whisper-bar hidden'),
        ),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow({ ...exploreDom, floorTelemetryEliteTrialCount: 0 }, exploreState).some(
          (e) => e.includes('floor telemetry elite trial count'),
        ),
      ).toBe(true);

      // (1b) Real mounted `battle` phase with active synergies (`relicSynergyMode: true`):
      //      verifies `.nc-binding-bar` visible, minimap/telemetry/eliteTrial hidden, `.nc-synergy-strip` = 1 pill.
      const battleStateBase = makeF3FumeBattleState({
        party: exploreState.party.members,
        addHp: 40,
        remainingTurns: 2,
      });
      const battleState: RunState = {
        ...battleStateBase,
        relicSynergyMode: true,
        relics: activeRelics,
      };
      const battleDom = renderAll(battleState);
      expect(battleDom.bindingBarVisible).toBe(true);
      expect(battleDom.minimapHidden).toBe(true);
      expect(battleDom.floorTelemetryVisible).toBe(false);
      expect(battleDom.eliteTrialOpen).toBe(false);
      expect(battleDom.relicSynergyActiveCount).toBe(1);
      expect(verifyDomMatchesShadow(battleDom, battleState)).toEqual([]);
      expect(
        verifyDomMatchesShadow({ ...battleDom, relicSynergyActiveCount: 0 }, battleState).some((e) =>
          e.includes('relic synergy HUD count'),
        ),
      ).toBe(true);

      // (1c) R55 (`9fe4af0`) `[Tab]` non-default target pact parity: 2pc `bond` + `high_bond_sigil`.
      //      Strip random starter affixes on `party.members` so expanding the affix pool
      //      (96 -> 132 -> 144+) can never roll a `+bond` starter affix onto `seed=42`, contaminate
      //      `baseTabBattleState`, or hit the 95% pact chance clamp before comparing raw bonus diff.
      //      Compute expected base & boosted chances dynamically from live `step()` (zero hardcoded
      //      balance constants) to lock 3-way parity: live sim `step()` === mounted HUD DOM === `verifyDomMatchesShadow`.
      const cleanParty = {
        ...battleState.party,
        members: battleState.party.members.map((m) => ({ ...m, affixes: [] })),
      };
      const baseTabBattleState: RunState = {
        ...battleState,
        party: cleanParty,
        relics: [],
      };
      const tabBattleState: RunState = {
        ...battleState,
        party: cleanParty,
        relics: [
          { id: 'relic_seal_tablet', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
          { id: 'relic_well_chime', active: true, charges: 0, maxCharges: null, triggeredCount: 0 },
        ],
        battle: {
          ...battleState.battle!,
          eliteTrialId: 'elite_trial_f2_0',
          eliteTrialKind: 'echo_duel',
          eliteTrialRewardKind: 'high_bond_sigil',
        },
      };
      const basePactEvt = step(
        baseTabBattleState,
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      ).lastEvents.find((ev) => ev.type === 'pact_attempted');
      const boostedPactEvt = step(
        tabBattleState,
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      ).lastEvents.find((ev) => ev.type === 'pact_attempted');
      expect(basePactEvt).toBeDefined();
      expect(boostedPactEvt).toBeDefined();
      const baseChanceBp = (basePactEvt as Extract<typeof basePactEvt, { type: 'pact_attempted' }>)
        .chanceBp;
      const boostedChanceBp = (
        boostedPactEvt as Extract<typeof boostedPactEvt, { type: 'pact_attempted' }>
      ).chanceBp;
      const expectedBaseChancePct = Math.round(baseChanceBp / 100);
      const expectedBoostedChancePct = Math.round(boostedChanceBp / 100);
      const rawBoostedBonusBp = boostedChanceBp - baseChanceBp;
      const expectedBonusPct = Math.round(rawBoostedBonusBp / 100);
      expect(expectedBaseChancePct).toBeGreaterThan(5);
      expect(expectedBoostedChancePct).toBeLessThan(95);
      expect(expectedBonusPct).toBeGreaterThan(0);
      expect(expectedBoostedChancePct).toBeGreaterThan(expectedBaseChancePct);

      const tabVm = projectRunStateToViewModel(tabBattleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      hud.update(tabVm);
      const tabBattleDom = mountedEnv!.readDom();
      expect(tabBattleDom.bindingBonusPct).toBe(expectedBonusPct);
      expect(tabBattleDom.bindingChancePct).toBe(expectedBoostedChancePct);
      expect(
        verifyDomMatchesShadow(tabBattleDom, tabBattleState, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }),
      ).toEqual([]);
      // Negative controls: mismatched `bindingBonusPct` or `bindingChancePct` on `[Tab]` target MUST fail!
      expect(
        verifyDomMatchesShadow({ ...tabBattleDom, bindingBonusPct: null }, tabBattleState, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }).some((e) => e.includes('binding bonusBp chip mismatch')),
      ).toBe(true);
      expect(
        verifyDomMatchesShadow(
          { ...tabBattleDom, bindingChancePct: expectedBaseChancePct },
          tabBattleState,
          {
            selectedTargetIndex: 1,
            checkBindingChance: true,
          },
        ).some((e) => e.includes('binding chance mismatch')),
      ).toBe(true);

      // (1d) `+bond` affix inclusion + clamped 95% ceiling parity (`@mon-content [04:22]` regression lock):
      //      1. When starter carries a `+bond` affix (like `affix_clear_dew` under 132/144 affixes),
      //         the HUD bonus chip MUST include the affix's `pactBonusBp` alongside `2pc bond + high_bond_sigil`.
      //      2. When `weakness: 4` + 2 `+bond` affixes push `base + totalBonus > 95%`, the effective
      //         pact chance clamps to `95%`, while the HUD bonus chip MUST still display the
      //         exact `bonusBp` sum (clamped only by `MAX_PACT_BONUS_BP = 5000`, NOT `95 - base`),
      //         matching `verifyDomMatchesShadow`.
      const MAX_PACT_BONUS_BP = 5000;
      const bondAffixes = CONTENT_PACK.affixes
        .filter((a) => Number.isFinite(a.statMod?.pactBonusBp) && (a.statMod?.pactBonusBp ?? 0) >= 100)
        .slice(0, 2);
      expect(bondAffixes.length).toBeGreaterThanOrEqual(2);
      const activeIdx = tabBattleState.party.activeIndex;

      // (1d-i) Unclamped 1 `+bond` affix case (`base + 2pc bond + high_bond_sigil + 1 bond affix < 95%`)
      const singleAffix = bondAffixes[0]!;
      const singleAffixBp = Math.min(
        MAX_PACT_BONUS_BP,
        Math.floor(singleAffix.statMod?.pactBonusBp ?? 0),
      );
      const affixTabBattleState: RunState = {
        ...tabBattleState,
        party: {
          ...tabBattleState.party,
          members: tabBattleState.party.members.map((m, idx) =>
            idx === activeIdx ? { ...m, affixes: [singleAffix.id] } : m,
          ),
        },
      };
      const affixPactEvt = step(
        affixTabBattleState,
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      ).lastEvents.find((ev) => ev.type === 'pact_attempted');
      expect(affixPactEvt).toBeDefined();
      const expectedAffixChancePct = Math.round(
        (affixPactEvt as Extract<typeof affixPactEvt, { type: 'pact_attempted' }>).chanceBp / 100,
      );
      const expectedAffixBonusPct = Math.round(
        Math.min(MAX_PACT_BONUS_BP, rawBoostedBonusBp + singleAffixBp) / 100,
      );
      expect(expectedAffixChancePct).toBeLessThan(95);
      expect(expectedAffixBonusPct).toBeGreaterThan(expectedBonusPct);
      const affixTabVm = projectRunStateToViewModel(affixTabBattleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      hud.update(affixTabVm);
      const affixTabDom = mountedEnv!.readDom();
      expect(affixTabDom.bindingChancePct).toBe(expectedAffixChancePct);
      expect(affixTabDom.bindingBonusPct).toBe(expectedAffixBonusPct);
      expect(
        verifyDomMatchesShadow(affixTabDom, affixTabBattleState, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }),
      ).toEqual([]);
      // Negative control: omitting the starter `+bond` affix from `bindingBonusPct` MUST fail!
      expect(
        verifyDomMatchesShadow(
          { ...affixTabDom, bindingBonusPct: expectedBonusPct },
          affixTabBattleState,
          {
            selectedTargetIndex: 1,
            checkBindingChance: true,
          },
        ).some((e) => e.includes('binding bonusBp chip mismatch')),
      ).toBe(true);

      // (1d-ii) Clamped 95% ceiling case (`weakness: 4` + 2 `+bond` affixes push chance past 95%)
      const bondAffixIds = bondAffixes.map((a) => a.id);
      const bondAffixBpSum = bondAffixes.reduce(
        (sum, a) => sum + Math.min(MAX_PACT_BONUS_BP, Math.floor(a.statMod?.pactBonusBp ?? 0)),
        0,
      );
      const weakEnemies = tabBattleState.battle!.enemies.map((e, idx) =>
        idx === 1 ? { ...e, weakness: 4 } : e,
      );
      const cappedBaseState: RunState = {
        ...baseTabBattleState,
        battle: {
          ...baseTabBattleState.battle!,
          enemies: weakEnemies,
        },
      };
      const cappedBaseEvt = step(
        cappedBaseState,
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      ).lastEvents.find((ev) => ev.type === 'pact_attempted');
      expect(cappedBaseEvt).toBeDefined();
      const expectedCappedBasePct = Math.round(
        (cappedBaseEvt as Extract<typeof cappedBaseEvt, { type: 'pact_attempted' }>).chanceBp / 100,
      );
      const cappedTabBattleState: RunState = {
        ...tabBattleState,
        party: {
          ...tabBattleState.party,
          members: tabBattleState.party.members.map((m, idx) =>
            idx === activeIdx ? { ...m, affixes: bondAffixIds } : m,
          ),
        },
        battle: {
          ...tabBattleState.battle!,
          enemies: weakEnemies,
        },
      };
      const cappedPactEvt = step(
        cappedTabBattleState,
        { type: 'attempt_pact', targetIndex: 1 },
        CONTENT_PACK,
      ).lastEvents.find((ev) => ev.type === 'pact_attempted');
      expect(cappedPactEvt).toBeDefined();
      const expectedCappedChancePct = Math.round(
        (cappedPactEvt as Extract<typeof cappedPactEvt, { type: 'pact_attempted' }>).chanceBp / 100,
      );
      const expectedCappedBonusPct = Math.round(
        Math.min(MAX_PACT_BONUS_BP, rawBoostedBonusBp + bondAffixBpSum) / 100,
      );
      expect(expectedCappedBasePct).toBeLessThan(95);
      expect(expectedCappedChancePct).toBe(95);
      expect(expectedCappedBonusPct).toBeGreaterThan(
        expectedCappedChancePct - expectedCappedBasePct,
      );
      const cappedTabVm = projectRunStateToViewModel(cappedTabBattleState, {
        content: CONTENT_PACK,
        selectedTargetIndex: 1,
      });
      hud.update(cappedTabVm);
      const cappedTabDom = mountedEnv!.readDom();
      expect(cappedTabDom.bindingChancePct).toBe(expectedCappedChancePct);
      expect(cappedTabDom.bindingBonusPct).toBe(expectedCappedBonusPct);
      expect(
        verifyDomMatchesShadow(cappedTabDom, cappedTabBattleState, {
          selectedTargetIndex: 1,
          checkBindingChance: true,
        }),
      ).toEqual([]);
      // Negative control: using clamped `95 - base` as `bindingBonusPct` MUST be rejected!
      expect(
        verifyDomMatchesShadow(
          { ...cappedTabDom, bindingBonusPct: expectedCappedChancePct - expectedCappedBasePct },
          cappedTabBattleState,
          {
            selectedTargetIndex: 1,
            checkBindingChance: true,
          },
        ).some((e) => e.includes('binding bonusBp chip mismatch')),
      ).toBe(true);

      // (2) Settlement (`victory` AND `gameover`) with active synergies (Finding #1 [P0]!):
      //     Real R54 `mountHud` keeps `.nc-synergy-strip` visible behind `.nc-settlement-backdrop`!
      //     Previously `verifyDomMatchesShadow` expected `0` -> aborted 11/11 real runs at settlement!
      for (const endPhase of ['victory', 'gameover'] as const) {
        const endState: RunState = {
          ...exploreState,
          phase: endPhase,
          pendingEliteTrialId: undefined,
          battle: null,
        };
        const endDom = renderAll(endState);
        expect(endDom.settlementOpen).toBe(true);
        expect(endDom.settlementOutcome).toBe(endPhase);
        expect(endDom.relicSynergyActiveCount).toBe(1);
        expect(verifyDomMatchesShadow(endDom, endState)).toEqual([]);
        // Negative control: bogus count `0` or `2` at settlement MUST fail!
        expect(
          verifyDomMatchesShadow({ ...endDom, relicSynergyActiveCount: 0 }, endState).some((e) =>
            e.includes('relic synergy HUD count'),
          ),
        ).toBe(true);
        expect(
          verifyDomMatchesShadow({ ...endDom, relicSynergyActiveCount: 2 }, endState).some((e) =>
            e.includes('relic synergy HUD count'),
          ),
        ).toBe(true);
      }

      // (3) `relicSynergyMode: false` renders 0 pills and verifies cleanly
      const legacyOffState: RunState = {
        ...exploreState,
        relicSynergyMode: false,
        pendingEliteTrialId: undefined,
      };
      const legacyOffDom = renderAll(legacyOffState);
      expect(legacyOffDom.relicSynergyActiveCount).toBe(0);
      expect(verifyDomMatchesShadow(legacyOffDom, legacyOffState)).toEqual([]);
      expect(
        verifyDomMatchesShadow({ ...legacyOffDom, relicSynergyActiveCount: 1 }, legacyOffState).some(
          (e) => e.includes('relic synergy HUD count'),
        ),
      ).toBe(true);
    } finally {
      settlementOverlay?.destroy();
      eliteTrialModal?.destroy();
      hud?.destroy();
    }
  });

  it('Finding #2 [P0]: 3F-3 Boss f3_fume clear_adds Cases A–D + tanky-add negative control', () => {
    // Case A (Wrap-Tab self-sabotage): active holds `ember_wisp` (`rowTarget: 'back'`) at remainingTurns=1.
    // Auto-sniping kills the 8-HP add -> `boss_charge_interrupted:clear_adds`, while manual lock on boss
    // deals more direct boss damage without interrupting and eats `fume_blight`.
    const emberWispAlly = makeUnit('ember_candle', 'ally-wisp', 'front', {
      hp: 120,
      maxHp: 120,
      atk: 34,
      charge: 2,
      skillIds: ['ember_wisp'],
    });
    const benchTank = makeUnit('seal_stele', 'ally-bench-tank', 'back', {
      hp: 120,
      maxHp: 120,
    });
    const caseAState = makeF3FumeBattleState({
      party: [emberWispAlly, benchTank],
      addHp: 8,
      remainingTurns: 1,
    });
    const mirrorA = new BattleUiMirror();
    const planA = decideBattleAction(caseAState, mirrorA);
    expect(planA.keys.filter((k) => k === 'Tab').length).toBe(0);
    const afterA = step(caseAState, planA.simInput, CONTENT_PACK);
    expect(
      afterA.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(afterA.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    // Case B (Tab to killable add): active holds single-target attack (`selectedTargetIndex=0`).
    // Must emit `['Tab', ...]` to targetIndex 1 and kill add -> `boss_charge_interrupted:clear_adds`!
    const strikeAlly = makeUnit('ember_candle', 'ally-strike', 'front', {
      hp: 110,
      maxHp: 110,
      atk: 32,
      charge: 0,
      skillIds: ['ember_kindle'],
    });
    const caseBState = makeF3FumeBattleState({
      party: [strikeAlly, benchTank],
      addHp: 8,
      remainingTurns: 1,
    });
    const mirrorB = new BattleUiMirror();
    const planB = decideBattleAction(caseBState, mirrorB);
    expect(planB.keys[0]).toBe('Tab');
    expect(planB.simInput).toMatchObject({ type: 'use_skill', targetIndex: 1 });
    const afterB = step(caseBState, planB.simInput, CONTENT_PACK);
    expect(
      afterB.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(afterB.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    // Case C (Do NOT Tab OFF killable add): mirror already targets add (`selectedTargetIndex=1, manual=true`).
    // Must stay on targetIndex 1 with 0 Tab presses and kill add -> `boss_charge_interrupted:clear_adds`!
    const mirrorC = new BattleUiMirror();
    mirrorC.selectedTargetIndex = 1;
    mirrorC.hasManualTargetSelection = true;
    const planC = decideBattleAction(caseBState, mirrorC);
    expect(planC.keys.filter((k) => k === 'Tab').length).toBe(0);
    expect(planC.simInput).toMatchObject({ type: 'use_skill', targetIndex: 1 });
    const afterC = step(caseBState, planC.simInput, CONTENT_PACK);
    expect(
      afterC.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);

    // Case D (Bench add-killer switch at remainingTurns=2): weak active (`seal_stele` with only shield skill)
    // cannot interrupt boss or kill add, while healthy bench ally (`echo_bell` high ATK, uncountered by fire/wood)
    // CAN kill the add on the follow-up turn -> must switch in bench add-killer!
    const passiveSupportActive = makeUnit('seal_stele', 'ally-passive', 'front', {
      hp: 100,
      maxHp: 110,
      atk: 6,
      charge: 0,
      skillIds: ['seal_guard'],
    });
    const benchAddKiller = makeUnit('ember_candle', 'ally-bench-killer', 'back', {
      hp: 110,
      maxHp: 110,
      atk: 42,
      charge: 1,
      skillIds: ['ember_kindle'],
    });
    const caseDState = makeF3FumeBattleState({
      party: [passiveSupportActive, benchAddKiller],
      addHp: 10,
      remainingTurns: 2,
    });
    const mirrorD = new BattleUiMirror();
    const planD = decideBattleAction(caseDState, mirrorD);
    expect(planD.simInput).toEqual({ type: 'switch_active', memberIndex: 1 });
    expect(planD.reason).toContain('switch_boss_charge_interrupter');
    // Step turn 1 -> turn 2 end-to-end: switched-in bench add-killer MUST Tab to add & fire clear_adds interrupt!
    const afterSwitchD = step(caseDState, planD.simInput, CONTENT_PACK);
    expect(afterSwitchD.phase).toBe('battle');
    expect(afterSwitchD.party.activeIndex).toBe(1);
    const planD2 = decideBattleAction(afterSwitchD, mirrorD);
    const afterD2 = step(afterSwitchD, planD2.simInput, CONTENT_PACK);
    expect(
      afterD2.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'clear_adds',
      ),
    ).toBe(true);
    expect(afterD2.lastEvents.some((ev) => ev.type === 'boss_ultimate_unleashed')).toBe(false);

    // Negative control: add is tanky (150 HP + 30 shield, unkillable in 1 hit) AND active has `min_weakness`
    // skill (`corrode_mire` with `corrode_seep` / `uni_moss_dew` bringing boss weakness 1 -> 2):
    // Must stay locked on boss (targetIndex 0) and interrupt via `min_weakness`!
    const weakInterrupter = makeUnit('corrode_moss', 'ally-weak-int', 'front', {
      hp: 110,
      maxHp: 110,
      atk: 16,
      charge: 2,
      skillIds: ['corrode_seep', 'uni_moss_dew'],
    });
    const negControlState = makeF3FumeBattleState({
      party: [weakInterrupter, benchTank],
      bossWeakness: 1,
      addHp: 150,
      addShield: 30,
      remainingTurns: 1,
    });
    const mirrorNeg = new BattleUiMirror();
    mirrorNeg.selectedTargetIndex = 1;
    mirrorNeg.hasManualTargetSelection = true;
    const planNeg = decideBattleAction(negControlState, mirrorNeg);
    expect(planNeg.simInput).toMatchObject({ type: 'use_skill', targetIndex: 0 });
    const afterNeg = step(negControlState, planNeg.simInput, CONTENT_PACK);
    expect(
      afterNeg.lastEvents.some(
        (ev) => ev.type === 'boss_charge_interrupted' && ev.reason === 'min_weakness',
      ),
    ).toBe(true);
  });

  it('Finding #5 [P1]: canonical software-60hz (requireCanonical60Hz=true) hard-fails <50Hz degradation and >50ms stalls instead of auto-relaxing thresholds', () => {
    const degraded24HzPacing: FramePacingSummary = {
      totalFrames: 420,
      medianMs: 41.7,
      effectiveHz: 24,
      maxFrameMs: 95,
      p95Ms: 44,
      p99Ms: 83.4,
      over20ms: 420,
      over33ms: 420,
      over50ms: 5,
      droppedFramesVsMedian: 5,
      maxExcessOverMedianMs: 53.3,
      bootFrames: 20,
      bootMaxFrameMs: 45,
    };
    const zeroLongTasks: LongTaskSummary = {
      supported: true,
      bootCount: 0,
      bootMaxMs: 0,
      gameplayCount: 0,
      gameplayMaxMs: 0,
      gameplayTotalMs: 0,
      totalCount: 0,
      maxDurationMs: 0,
    };
    const degradedBattleEntry: BattleEntryMetric = {
      battleIndex: 2,
      segmentBattleIndex: 2,
      floor: 1,
      speciesId: 'corrode_mire',
      isBoss: false,
      hudVisibleMs: 120,
      entranceDurationMs: 1850,
      expectedTotalMs: 1080,
      expectedInputUnlockMs: 1080,
      frameCount: 44,
      medianMs: 41.7,
      segmentMedianMs: 41.7,
      segmentEffectiveHz: 24,
      p95FrameMs: 44,
      maxFrameMs: 95,
      droppedFramesVsMedian: 2,
      maxExcessOverMedianMs: 53.3,
      framesOver20ms: 44,
      framesOver33ms: 44,
      framesOver50ms: 2,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    };
    const degradedRunTarget: BattleEntryValidationTarget = {
      runLabel: 'seed42-normal-run1',
      motion: 'normal',
      framePacing: degraded24HzPacing,
      battleEntries: [degradedBattleEntry],
    };

    // Under explicit `--gpu` (`requireCanonical60Hz: false`): 24Hz with 95ms (< 104.25ms) passes,
    // while 125ms stall still fails!
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'seed42-normal-run1',
          framePacing: degraded24HzPacing,
          longTasks: zeroLongTasks,
        },
        undefined,
        { requireCanonical60Hz: false },
      ),
    ).toEqual([]);
    expect(
      validateRunPerfBudget(
        {
          runLabel: 'seed42-normal-run1',
          framePacing: { ...degraded24HzPacing, maxFrameMs: 125 },
          longTasks: zeroLongTasks,
        },
        undefined,
        { requireCanonical60Hz: false },
      ).length,
    ).toBeGreaterThan(0);
    expect(
      validateBattleEntries([degradedRunTarget], 'normal', { requireCanonical60Hz: false }),
    ).toEqual([]);

    // Under canonical `software-60hz` (`requireCanonical60Hz: true`): ALL 4 validators MUST hard-fail!
    const runErrs = validateRunPerfBudget(
      {
        runLabel: 'seed42-normal-run1',
        framePacing: degraded24HzPacing,
        longTasks: zeroLongTasks,
      },
      undefined,
      { requireCanonical60Hz: true },
    );
    expect(runErrs.some((e) => e.includes('canonical 60Hz'))).toBe(true);
    expect(runErrs.some((e) => e.includes('> 50ms'))).toBe(true);

    const wbErrs = validateWalkBurstPerf(
      {
        seed: 42,
        motion: 'normal',
        framePacing: degraded24HzPacing,
        longTasks: zeroLongTasks,
      },
      { requireCanonical60Hz: true },
    );
    expect(wbErrs.some((e) => e.includes('canonical 60Hz'))).toBe(true);
    expect(wbErrs.some((e) => e.includes('> 50ms'))).toBe(true);

    const battleErrs = validateBattleEntries([degradedRunTarget], 'normal', {
      requireCanonical60Hz: true,
    });
    expect(battleErrs.some((e) => e.includes('canonical 60Hz'))).toBe(true);
    expect(battleErrs.some((e) => e.includes('> 50ms'))).toBe(true);

    const hzErrs = validateCrossRunHzComparability(
      [{ label: 'seed42-normal-run1', effectiveHz: 24 }],
      'playtest-suite',
      { requireCanonical60Hz: true },
    );
    expect(hzErrs.some((e) => e.includes('canonical 60Hz'))).toBe(true);

    // Reload segments (`preReload`/`postReload`) under canonical 60Hz MUST also fail on <50Hz & >50ms
    const reloadSegErrs = validateRunPerfBudget(
      {
        runLabel: 'campaign-run2',
        framePacing: { ...degraded24HzPacing, medianMs: 16.7, effectiveHz: 60, maxFrameMs: 16.8, over50ms: 0 },
        longTasks: zeroLongTasks,
      },
      {
        preReload: {
          frames: 120,
          medianMs: 16.7,
          effectiveHz: 60,
          p95Ms: 16.8,
          p99Ms: 16.9,
          maxFrameMs: 17.1,
          over50ms: 0,
          droppedFramesVsMedian: 0,
          bootMaxFrameMs: 25,
          gameplayLongTasks: 0,
          bootLongTasks: 0,
          longTasksSupported: true,
        },
        postReload: {
          frames: 120,
          medianMs: 41.7,
          effectiveHz: 24,
          p95Ms: 44,
          p99Ms: 83.4,
          maxFrameMs: 95,
          over50ms: 2,
          droppedFramesVsMedian: 2,
          bootMaxFrameMs: 45,
          gameplayLongTasks: 0,
          bootLongTasks: 0,
          longTasksSupported: true,
        },
      },
      { requireCanonical60Hz: true },
    );
    expect(reloadSegErrs.some((e) => e.includes('postReload') && e.includes('canonical 60Hz'))).toBe(
      true,
    );
    expect(reloadSegErrs.some((e) => e.includes('postReload') && e.includes('> 50ms'))).toBe(true);
  });

  it('Batch 8B v2 (>=84 species / >=180 skills / >=150 unique encounters incl. enc_f3_boss_fume) sanity guard', () => {
    expect(CONTENT_PACK.species.length).toBeGreaterThanOrEqual(84);
    expect(CONTENT_PACK.skills.length).toBeGreaterThanOrEqual(180);
    const uniqueEncounterIds = new Set(
      CONTENT_PACK.encounters.map((e) => e.encounterId).filter((id): id is string => Boolean(id)),
    );
    expect(uniqueEncounterIds.size).toBeGreaterThanOrEqual(150);
    expect(uniqueEncounterIds.has('enc_f3_boss_fume')).toBe(true);
  });

  it('QA-4 [P1]: installMountedUiEnv().restore() deletes absent globalThis DOM keys instead of leaving undefined own-properties', () => {
    // Even after earlier mounted-UI tests ran and called restore(), Node globalThis must stay clean!
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);
    expect('HTMLElement' in globalThis).toBe(false);

    const env = installMountedUiEnv();
    try {
      expect('window' in globalThis).toBe(true);
      expect('document' in globalThis).toBe(true);
      expect('HTMLElement' in globalThis).toBe(true);
    } finally {
      env.restore();
    }
    expect('window' in globalThis).toBe(false);
    expect('document' in globalThis).toBe(false);
    expect('HTMLElement' in globalThis).toBe(false);
  });

  it('QA-7 [P1]: validateBattleEntries rejects mixed screenshotsEnabled=true/false runs under motion=both and passes when uniform', () => {
    const clean60HzPacing: FramePacingSummary = {
      totalFrames: 360,
      medianMs: 16.67,
      effectiveHz: 60,
      maxFrameMs: 22,
      p95Ms: 17.5,
      p99Ms: 19.2,
      over20ms: 1,
      over33ms: 0,
      over50ms: 0,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 5.33,
      bootFrames: 10,
      bootMaxFrameMs: 24,
    };
    const makeEntry = (entranceDurationMs: number, expectedTotalMs: number): BattleEntryMetric => ({
      battleIndex: 1,
      segmentBattleIndex: 1,
      floor: 1,
      speciesId: 'corrode_moss',
      isBoss: false,
      hudVisibleMs: 90,
      entranceDurationMs,
      expectedTotalMs,
      expectedInputUnlockMs: expectedTotalMs,
      frameCount: Math.max(12, Math.round(entranceDurationMs / 16.67)),
      medianMs: 16.67,
      segmentMedianMs: 16.67,
      segmentEffectiveHz: 60,
      p95FrameMs: 17.4,
      maxFrameMs: 22,
      droppedFramesVsMedian: 0,
      maxExcessOverMedianMs: 5.33,
      framesOver20ms: 1,
      framesOver33ms: 0,
      framesOver50ms: 0,
      longTasksCount: 0,
      longTasksMaxMs: 0,
    });
    const makeTarget = (
      runLabel: string,
      motion: 'normal' | 'os-reduced' | 'ui-reduced',
      screenshotsEnabled?: boolean,
    ): BattleEntryValidationTarget => ({
      runLabel,
      motion,
      framePacing: clean60HzPacing,
      battleEntries:
        motion === 'ui-reduced' ? [makeEntry(460, 420)] : [makeEntry(1120, 1080)],
      ...(screenshotsEnabled !== undefined ? { screenshotsEnabled } : {}),
    });

    // Mixed shots=ON (run1, os-reduced, ui-reduced) + shots=OFF (normal-run2) MUST fail under motion=both
    const mixedErrs = validateBattleEntries(
      [
        makeTarget('seed42-normal-run1', 'normal', true),
        makeTarget('seed42-normal-run2', 'normal', false),
        makeTarget('seed42-os-reduced-run1', 'os-reduced', true),
        makeTarget('seed42-ui-reduced-run1', 'ui-reduced', true),
      ],
      'both',
      { requireCanonical60Hz: true },
    );
    expect(mixedErrs.some((e) => e.includes('motion=both:') && e.includes('screenshotsEnabled'))).toBe(
      true,
    );
    // Audit cea7679f #4 [P1]: mixed shots=ON vs shots=OFF MUST ALSO fail under motion=normal / multi-seed!
    const normalMixedErrs = validateBattleEntries(
      [
        makeTarget('seed42-normal-run1', 'normal', true),
        makeTarget('seed99-normal-run1', 'normal', false),
      ],
      'normal',
      { requireCanonical60Hz: true },
    );
    expect(
      normalMixedErrs.some((e) => e.includes('battleEntries:') && e.includes('screenshotsEnabled')),
    ).toBe(true);

    // Audit a7ef3e7f #7 [P2]: shots=ON runs stamp explicit SHOTS_ON_NON_COMPARABLE_TAG on rAF & battleEntry lines
    expect(formatFramePacingLine(clean60HzPacing, false, true)).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(formatFramePacingLine(clean60HzPacing, false, false)).not.toContain(
      SHOTS_ON_NON_COMPARABLE_TAG,
    );
    const shotEntryLine = formatBattleEntryLine({
      battleEntries: [makeEntry(1120, 1080)],
      battleEntryMaxFrameMs: 17.2,
      battleEntryColdMaxFrameMs: 17.2,
      battleEntrySteadyMaxFrameMs: 0,
      battleEntryFramesOver33ms: 0,
      battleEntryFramesOver50ms: 0,
      framePacing: clean60HzPacing,
      screenshotsEnabled: true,
    });
    expect(shotEntryLine).toContain(SHOTS_ON_NON_COMPARABLE_TAG);
    expect(
      formatBattleEntryLine({
        battleEntries: [makeEntry(1120, 1080)],
        battleEntryMaxFrameMs: 17.2,
        battleEntryColdMaxFrameMs: 17.2,
        battleEntrySteadyMaxFrameMs: 0,
        battleEntryFramesOver33ms: 0,
        battleEntryFramesOver50ms: 0,
        framePacing: clean60HzPacing,
        screenshotsEnabled: false,
      }),
    ).not.toContain(SHOTS_ON_NON_COMPARABLE_TAG);

    // Uniform shots=ON, uniform shots=OFF, and omitted (undefined) MUST all pass!
    expect(
      validateBattleEntries(
        [
          makeTarget('seed42-normal-run1', 'normal', true),
          makeTarget('seed42-normal-run2', 'normal', true),
          makeTarget('seed42-os-reduced-run1', 'os-reduced', true),
          makeTarget('seed42-ui-reduced-run1', 'ui-reduced', true),
        ],
        'both',
        { requireCanonical60Hz: true },
      ),
    ).toEqual([]);
    expect(
      validateBattleEntries(
        [
          makeTarget('seed42-normal-run1', 'normal', false),
          makeTarget('seed42-normal-run2', 'normal', false),
          makeTarget('seed42-os-reduced-run1', 'os-reduced', false),
          makeTarget('seed42-ui-reduced-run1', 'ui-reduced', false),
        ],
        'both',
        { requireCanonical60Hz: true },
      ),
    ).toEqual([]);
    expect(
      validateBattleEntries(
        [
          makeTarget('seed42-normal-run1', 'normal'),
          makeTarget('seed42-os-reduced-run1', 'os-reduced'),
          makeTarget('seed42-ui-reduced-run1', 'ui-reduced'),
        ],
        'both',
        { requireCanonical60Hz: true },
      ),
    ).toEqual([]);
  });

  it('QA-9 [P2]: evaluateWalkBurstMetrics fails when zeroMoveFrames > 0 or cacheFullRebuilds > 0 on hold or single-step', () => {
    const makeWalkSample = (
      kind: 'single-step' | 'continuous-hold',
      overrides: Partial<WalkSampleMetrics> = {},
    ): WalkSampleMetrics => ({
      kind,
      snapThresholdPx: 28,
      activeFrames: kind === 'continuous-hold' ? 18 : 6,
      totalSessionFrames: kind === 'continuous-hold' ? 20 : 8,
      frameDeltasPx: kind === 'continuous-hold' ? [6, 6, 6, 6, 6, 6] : [6, 6, 6],
      totalDistancePx: kind === 'continuous-hold' ? 144 : 48,
      meanPxPerFrame: 8,
      maxPxPerFrame: 10,
      zeroMoveFrames: 0,
      snapFrames: 0,
      selfShiftCount: 0,
      cacheFullRebuilds: 0,
      tilesWalked: kind === 'continuous-hold' ? 3 : 1,
      syncVerified: true,
      ...overrides,
    });

    const clean = evaluateWalkBurstMetrics({
      preset: 'normal',
      tilesWalked: 3,
      minRequiredHoldTiles: 3,
      continuousHold: makeWalkSample('continuous-hold'),
      singleStep: makeWalkSample('single-step'),
    });
    expect(clean.holdOk).toBe(true);
    expect(clean.singleOk).toBe(true);
    expect(clean.errors).toEqual([]);

    const holdZeroMove = evaluateWalkBurstMetrics({
      preset: 'normal',
      tilesWalked: 3,
      minRequiredHoldTiles: 3,
      continuousHold: makeWalkSample('continuous-hold', { zeroMoveFrames: 1 }),
      singleStep: makeWalkSample('single-step'),
    });
    expect(holdZeroMove.holdOk).toBe(false);
    expect(holdZeroMove.errors.some((e) => e.includes('zeroMoveFrames=1'))).toBe(true);

    const holdRebuild = evaluateWalkBurstMetrics({
      preset: 'normal',
      tilesWalked: 3,
      minRequiredHoldTiles: 3,
      continuousHold: makeWalkSample('continuous-hold', { cacheFullRebuilds: 2 }),
      singleStep: makeWalkSample('single-step'),
    });
    expect(holdRebuild.holdOk).toBe(false);
    expect(holdRebuild.errors.some((e) => e.includes('cacheFullRebuilds=2'))).toBe(true);

    const singleZeroMove = evaluateWalkBurstMetrics({
      preset: 'ui-reduced',
      tilesWalked: 3,
      minRequiredHoldTiles: 3,
      continuousHold: makeWalkSample('continuous-hold'),
      singleStep: makeWalkSample('single-step', { zeroMoveFrames: 1 }),
    });
    expect(singleZeroMove.singleOk).toBe(false);
    expect(singleZeroMove.errors.some((e) => e.includes('zeroMoveFrames=1'))).toBe(true);

    const singleRebuild = evaluateWalkBurstMetrics({
      preset: 'ui-reduced',
      tilesWalked: 3,
      minRequiredHoldTiles: 3,
      continuousHold: makeWalkSample('continuous-hold'),
      singleStep: makeWalkSample('single-step', { cacheFullRebuilds: 1 }),
    });
    expect(singleRebuild.singleOk).toBe(false);
    expect(singleRebuild.errors.some((e) => e.includes('cacheFullRebuilds=1'))).toBe(true);
  });
});
