import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('phaser', () => ({
  default: {
    Scene: class MockPhaserScene {
      public readonly sys = {};
      public readonly textures = {
        exists: () => false,
        remove: () => {},
        createCanvas: () => null,
      };
      public readonly add = { image: () => null };
      public readonly input = {
        on: () => {},
        off: () => {},
        keyboard: { on: () => {}, off: () => {} },
      };
      public readonly events = {
        off: () => {},
        once: () => {},
      };
      public readonly game = { canvas: null };
      constructor(_cfg?: unknown) {}
    },
    Scenes: {
      Events: {
        SHUTDOWN: 'shutdown',
        DESTROY: 'destroy',
      },
    },
  },
}));

import { CONTENT_PACK } from '../src/data/content-pack';
import { ExploreScene } from '../src/scenes/ExploreScene';
import { createRun, step, type CreatureInstance, type RunState } from '../src/sim/index';

class MinimalEl {
  readonly tagName: string;
  readonly children: MinimalEl[] = [];
  readonly attributes = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(...args: unknown[]) => void>>();
  readonly classList = {
    add: () => {},
    remove: () => {},
    toggle: () => false,
    contains: () => false,
  };
  innerHTML = '';
  textContent = '';
  className = '';
  hidden = false;
  disabled = false;
  tabIndex = 0;
  width = 1280;
  height = 720;
  dataset: Record<string, string> = {};
  parentElement: MinimalEl | null = null;
  get parentNode(): MinimalEl | null {
    return this.parentElement;
  }
  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }
  appendChild(child: MinimalEl): MinimalEl {
    child.parentElement = this;
    this.children.push(child);
    return child;
  }
  replaceChildren(...nodes: MinimalEl[]): void {
    for (const c of this.children) c.parentElement = null;
    this.children.length = 0;
    for (const n of nodes) if (n && typeof n === 'object') this.appendChild(n);
  }
  removeChild(child: MinimalEl): MinimalEl {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parentElement = null;
    }
    return child;
  }
  remove(): void {
    this.parentElement?.removeChild(this);
  }
  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attributes.delete(k);
  }
  getAttributeNames(): string[] {
    return [...this.attributes.keys()];
  }
  addEventListener(type: string, fn: (...args: unknown[]) => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: (...args: unknown[]) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  querySelector(): MinimalEl | null {
    return null;
  }
  querySelectorAll(): MinimalEl[] {
    return [];
  }
  closest(sel: string): MinimalEl | null {
    let cur: MinimalEl | null = this;
    while (cur !== null) {
      if (sel === '[hidden]' && (cur.hidden === true || cur.attributes.has('hidden'))) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  contains(node: unknown): boolean {
    if (node === this) return true;
    for (const c of this.children) {
      if (c.contains(node)) return true;
    }
    return false;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 };
  }
  getContext() {
    const grad = { addColorStop: () => {} };
    return new Proxy(
      {
        canvas: this,
        save: () => {},
        restore: () => {},
        measureText: (t: string) => ({ width: t.length * 8 }),
        createLinearGradient: () => grad,
        createRadialGradient: () => grad,
      },
      {
        get(target, prop) {
          if (prop in target) return target[prop as keyof typeof target];
          return () => {};
        },
      },
    );
  }
  focus(): void {}
}

let restoreEnv: (() => void) | null = null;

function installMinimalBrowserEnv(search: string) {
  const prevWindow = (globalThis as Record<string, unknown>)['window'];
  const prevDocument = (globalThis as Record<string, unknown>)['document'];
  const prevLocalStorage = (globalThis as Record<string, unknown>)['localStorage'];
  const prevRaf = (globalThis as Record<string, unknown>)['requestAnimationFrame'];
  const prevCaf = (globalThis as Record<string, unknown>)['cancelAnimationFrame'];
  const prevHtmlEl = (globalThis as Record<string, unknown>)['HTMLElement'];
  const prevHtmlBtn = (globalThis as Record<string, unknown>)['HTMLButtonElement'];
  const prevNode = (globalThis as Record<string, unknown>)['Node'];

  const store = new Map<string, string>();
  const storage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => store.set(k, v),
    removeItem: (k: string) => store.delete(k),
  };
  const body = new MinimalEl('body');
  const host = new MinimalEl('div');
  body.appendChild(host);
  const fakeWin = {
    location: { search, href: `http://127.0.0.1:16780/${search}`, pathname: '/' },
    innerWidth: 1280,
    innerHeight: 720,
    devicePixelRatio: 1,
    localStorage: storage,
    matchMedia: () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
    addEventListener: () => {},
    removeEventListener: () => {},
    requestAnimationFrame: () => 1,
    cancelAnimationFrame: () => {},
  };
  const fakeDoc = {
    body,
    head: new MinimalEl('head'),
    documentElement: new MinimalEl('html'),
    defaultView: fakeWin,
    activeElement: null,
    createElement: (tag: string) => new MinimalEl(tag),
    getElementById: () => null,
    querySelector: () => null,
    querySelectorAll: () => [],
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as Record<string, unknown>)['window'] = fakeWin;
  (globalThis as Record<string, unknown>)['document'] = fakeDoc;
  (globalThis as Record<string, unknown>)['localStorage'] = storage;
  (globalThis as Record<string, unknown>)['requestAnimationFrame'] = fakeWin.requestAnimationFrame;
  (globalThis as Record<string, unknown>)['cancelAnimationFrame'] = fakeWin.cancelAnimationFrame;
  (globalThis as Record<string, unknown>)['HTMLElement'] = MinimalEl;
  (globalThis as Record<string, unknown>)['HTMLButtonElement'] = MinimalEl;
  (globalThis as Record<string, unknown>)['Node'] = MinimalEl;

  restoreEnv = () => {
    (globalThis as Record<string, unknown>)['window'] = prevWindow;
    (globalThis as Record<string, unknown>)['document'] = prevDocument;
    (globalThis as Record<string, unknown>)['localStorage'] = prevLocalStorage;
    (globalThis as Record<string, unknown>)['requestAnimationFrame'] = prevRaf;
    (globalThis as Record<string, unknown>)['cancelAnimationFrame'] = prevCaf;
    (globalThis as Record<string, unknown>)['HTMLElement'] = prevHtmlEl;
    (globalThis as Record<string, unknown>)['HTMLButtonElement'] = prevHtmlBtn;
    (globalThis as Record<string, unknown>)['Node'] = prevNode;
  };
  return { host, fakeDoc, fakeWin };
}

afterEach(() => {
  restoreEnv?.();
  restoreEnv = null;
});

describe('R37 RedTeam Deep Quality Audit Fixes (mon-core)', () => {
  it('[R37-1] restores Relic Synergy HUD immediately when Codex closes via Esc/× onClose callback (not just toggleCodex)', () => {
    const { host } = installMinimalBrowserEnv('?new=1&seed=42');
    const scene = new ExploreScene({
      uiContainer: host as unknown as HTMLElement,
    }) as unknown as {
      create(): void;
      dispose(): void;
      runState: RunState | null;
      refreshViewModel(): void;
      toggleCodex(): void;
      codexModal: { isOpen(): boolean; close(): void } | null;
    };
    scene.create();
    try {
      const corrodeRelics = CONTENT_PACK.relics
        .filter((r) => r.synergyTags.includes('corrode'))
        .slice(0, 2)
        .map((r) => ({ id: r.id, charges: 0, maxCharges: null, active: true, triggeredCount: 0 }));
      scene.runState = {
        ...scene.runState!,
        relicSynergyMode: true,
        relics: corrodeRelics,
      };
      scene.refreshViewModel();

      const synHost = host.children.find((c) => c.className === 'nc-relic-synergy-hud');
      expect(synHost?.getAttribute('data-relic-synergy-hud')).toBe('active');

      // Open Codex via toggleCodex -> hides synergy pill
      scene.toggleCodex();
      expect(scene.codexModal?.isOpen()).toBe(true);
      expect(synHost?.getAttribute('data-relic-synergy-hud')).toBe('empty');

      // Close Codex via Escape / × (invokes codexModal.close() -> onClose callback, NOT toggleCodex!)
      scene.codexModal!.close();
      expect(scene.codexModal?.isOpen()).toBe(false);
      // Must immediately restore the active Relic Synergy HUD pill!
      expect(synHost?.getAttribute('data-relic-synergy-hud')).toBe('active');
    } finally {
      scene.dispose();
    }
  });

  it('[R37-2] propagates state.relicSynergyMode on forced-switch boss interrupt so breaker 2pc synergy interrupts f3_kiln at 5/5 weakness cap', () => {
    // Pick 2 breaker relics that do NOT themselves have native on_break weakness effects
    const breakerRelics = CONTENT_PACK.relics
      .filter(
        (r) =>
          r.synergyTags.includes('breaker') &&
          !(r.effects ?? []).some(
            (e) =>
              e.hook === 'on_break' &&
              e.op.op === 'apply_status' &&
              e.op.statusId === 'weakness',
          ),
      )
      .slice(0, 2);
    expect(breakerRelics.length).toBe(2);

    // Find a species with a non-water (non-counter vs fire) damaging on_enter passive & no native weakness
    const benchSpecies = CONTENT_PACK.species.find((sp) => {
      if (sp.element === 'water') return false;
      return sp.skillIds.some((sid) => {
        const sk = CONTENT_PACK.skills.find((k) => k.id === sid);
        return (
          sk !== undefined &&
          sk.trigger === 'on_enter' &&
          sk.effect === 'damage' &&
          sk.statusId !== 'weakness' &&
          !(sk.effects ?? []).some((e) => 'statusId' in e && e.statusId === 'weakness')
        );
      });
    });
    expect(benchSpecies).toBeDefined();

    const base = createRun(42, {
      starterParty: [
        { speciesId: 'echo_eave' },
        { speciesId: benchSpecies!.id },
        { speciesId: 'corrode_moss' },
      ],
      maxFloors: 5,
      content: CONTENT_PACK,
      relicSynergyMode: true,
    });

    const faintedLead: CreatureInstance = { ...base.party.members[0]!, hp: 0 };
    const benchUnit: CreatureInstance = {
      ...base.party.members[1]!,
      hp: base.party.members[1]!.maxHp,
      atk: 40,
      row: 'back',
    };
    const thirdUnit: CreatureInstance = { ...base.party.members[2]!, row: 'back' };

    const kilnBoss: CreatureInstance = {
      uid: 'enemy_boss_kiln',
      speciesId: 'ember_kiln',
      clan: 'ember',
      element: 'fire',
      level: 3,
      hp: 120,
      maxHp: 260,
      atk: 18,
      def: 8,
      spd: 6,
      shield: 2, // low shield broken by bench on_enter damage
      weakness: 5, // already at 5/5 weakness cap!
      hostility: 20,
      charge: 0,
      maxCharge: 4,
      affixes: [],
      skillIds: [],
      row: 'front',
      statuses: [{ id: 'weakness', stacks: 5, duration: 2 }],
    };

    const battleState: RunState = {
      ...base,
      floor: 3,
      phase: 'battle',
      relicSynergyMode: true,
      relics: breakerRelics.map((r) => ({
        id: r.id,
        charges: 0,
        maxCharges: null,
        active: true,
        triggeredCount: 0,
      })),
      party: {
        ...base.party,
        activeIndex: 0,
        members: [faintedLead, benchUnit, thirdUnit],
      },
      battle: {
        encounterId: 'boss_kiln_test',
        isBoss: true,
        turn: 2,
        awaitingAction: 'player',
        enemies: [kilnBoss],
        enemyIntents: [
          {
            actorUid: kilnBoss.uid,
            skillId: 'kiln_inferno',
            targetSide: 'player',
            targetRow: 'front',
            estimatedDamage: 40,
          },
        ],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: kilnBoss.uid,
        pactFactors: {
          weakness: 5,
          sameClanCount: 0,
          hostility: 20,
          chanceBp: 0,
          breakdown: {
            baseBp: 0,
            weaknessBp: 0,
            sameClanBp: 0,
            hostilityPenaltyBp: 0,
          },
          bondCondition: null,
          conditionMet: false,
        },
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
        bossState: {
          archetypeId: 'f3_kiln',
          bossUid: kilnBoss.uid,
          phase: 2,
          maxPhases: 2,
          phaseThresholdsBp: [5000],
          turnsSinceCharge: 1,
          summonCount: 0,
          charge: {
            ultimateId: 'kiln_inferno',
            element: 'fire',
            targetRow: 'all',
            basePower: 42,
            pierceShield: true,
            remainingTurns: 1,
            totalTurns: 2,
            interruptKinds: ['counter_element', 'min_weakness', 'charge_lock'],
            interruptMinWeakness: 2,
            backlashDamageBp: 800,
            backlashWeakness: 2,
            backlashVulnerable: 1,
          },
        },
      },
    };

    const next = step(battleState, { type: 'switch_active', memberIndex: 1 }, CONTENT_PACK);
    const interrupted = next.lastEvents.some((ev) => ev.type === 'boss_charge_interrupted');
    expect(interrupted).toBe(true);
    expect(next.battle?.bossState?.charge).toBeNull();
  });

  it('[R37-4] never throws uncaught TypeError when malformed RunState has null/non-array party.members', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      content: CONTENT_PACK,
    });
    const malformedExplore = {
      ...base,
      party: { ...base.party, members: null as unknown as readonly CreatureInstance[] },
    } as RunState;

    const afterMove = step(malformedExplore, { type: 'move', dir: 'up' }, CONTENT_PACK);
    expect(afterMove.phase).toBe('gameover');

    // Recovery path: restarting from malformed gameover (members=null, party=null, sparse [null]) must never crash!
    const restartedFromNullMembers = step(afterMove, { type: 'restart', seed: 99 }, CONTENT_PACK);
    expect(restartedFromNullMembers.phase).toBe('explore');
    expect(restartedFromNullMembers.party.members.length).toBeGreaterThanOrEqual(1);

    const malformedNullParty = { ...afterMove, party: null as unknown as RunState['party'] };
    const restartedFromNullParty = step(malformedNullParty, { type: 'restart', seed: 100 }, CONTENT_PACK);
    expect(restartedFromNullParty.phase).toBe('explore');
    expect(restartedFromNullParty.party.members.length).toBeGreaterThanOrEqual(1);

    const malformedSparseParty = {
      ...afterMove,
      party: { ...base.party, members: [null as unknown as CreatureInstance] },
    };
    const restartedFromSparse = step(malformedSparseParty, { type: 'restart', seed: 101 }, CONTENT_PACK);
    expect(restartedFromSparse.phase).toBe('explore');
    expect(restartedFromSparse.party.members.length).toBeGreaterThanOrEqual(1);

    // switch_active with phase='battle', battle=null, party.members=null must not throw
    const malformedNullBattle = {
      ...malformedExplore,
      phase: 'battle' as const,
      battle: null,
    } as RunState;
    expect(() =>
      step(malformedNullBattle, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK),
    ).not.toThrow();

    const malformedBattle = {
      ...malformedExplore,
      phase: 'battle' as const,
      battle: {
        encounterId: 'enc_malformed',
        isBoss: false,
        turn: 1,
        awaitingAction: 'player' as const,
        enemies: [base.party.members[0]!],
        enemyIntents: [],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: base.party.members[0]!.uid,
        pactFactors: {
          weakness: 0,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 0,
          breakdown: { baseBp: 0, weaknessBp: 0, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        enemyShieldBroken: false,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
      },
    } as RunState;

    expect(step(malformedBattle, { type: 'use_skill', skillIndex: 0 }, CONTENT_PACK).phase).toBe('gameover');
    expect(step(malformedBattle, { type: 'attempt_pact', targetIndex: 0 }, CONTENT_PACK).phase).toBe('gameover');
    expect(step(malformedBattle, { type: 'switch_active', memberIndex: 0 }, CONTENT_PACK).phase).toBe('gameover');
    expect(step(malformedBattle, { type: 'flee' }, CONTENT_PACK).phase).toBe('gameover');
  });

  it('[R37-7] preserves elite tier stats when recruiting an Elite Trial enemy without ContentPack speciesDef', () => {
    const base = createRun(42, {
      starterParty: [{ speciesId: 'echo_eave' }],
      maxFloors: 5,
      eliteTrialMode: true,
    });

    const trialEnemy: CreatureInstance = {
      uid: 'trial_foe_0',
      speciesId: 'unknown_trial_species',
      clan: 'corrode',
      element: 'water',
      level: 1,
      hp: 30,
      maxHp: 52,
      atk: 14,
      def: 9,
      spd: 7,
      shield: 0,
      weakness: 5,
      hostility: 0,
      charge: 0,
      maxCharge: 4,
      affixes: [],
      skillIds: [],
      row: 'front',
      statuses: [{ id: 'weakness', stacks: 5, duration: 2 }],
    };

    const trialBattle: RunState = {
      ...base,
      phase: 'battle',
      battle: {
        encounterId: 'elite_trial_f1_0',
        eliteTrialId: 'elite_trial_f1_0',
        eliteTrialKind: 'iron_gauntlet',
        eliteTrialRewardKind: 'high_bond_sigil',
        isBoss: false,
        turn: 1,
        awaitingAction: 'player',
        enemies: [trialEnemy],
        enemyIntents: [],
        pactAttempts: 0,
        maxPactAttempts: 3,
        pactTargetUid: trialEnemy.uid,
        pactFactors: {
          weakness: 5,
          sameClanCount: 0,
          hostility: 0,
          chanceBp: 10000,
          breakdown: { baseBp: 5000, weaknessBp: 5000, sameClanBp: 0, hostilityPenaltyBp: 0 },
          bondCondition: null,
          conditionMet: true,
        },
        enemyShieldBroken: true,
        enemyAdvantageHits: 0,
        enemyEnrageStacks: 0,
        skillCooldowns: {},
      },
    };

    const afterPact = step(trialBattle, { type: 'attempt_pact', targetIndex: 0 });
    expect(afterPact.party.members.length).toBe(2);
    const recruited = afterPact.party.members[1]!;
    // Without speciesDef, fallback 'common' on F1 is maxHp=34 (28+6*1), whereas 'elite' is maxHp=52 (44+8*1)
    expect(recruited.maxHp).toBeGreaterThanOrEqual(52);
  });
});
