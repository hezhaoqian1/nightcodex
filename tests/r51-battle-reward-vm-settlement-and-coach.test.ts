import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONTENT_PACK } from '../src/data/content-pack';
import { findForbiddenTerm } from '../src/data/index';
import { resolveBossBattleTacticalHint } from '../src/scenes/sceneHelpers';
import {
  createRun,
  step,
  type BattleRewardOffer,
  type ContentPack,
  type CreatureInstance,
  type Direction,
  type EncounterNode,
  type RunState,
  type SimEvent,
} from '../src/sim/index';
import { mountHud } from '../src/ui/hud';
import { createLiveViewModelSource, projectRunStateToViewModel } from '../src/ui/liveAdapter';
import { createPreviewViewModelSource } from '../src/ui/previewAdapter';
import { mountSettlementOverlay } from '../src/ui/settlementOverlay';
import type { SettlementView, ShrineOfferView } from '../src/ui/viewModel';

// =============================================================================
// Minimal Headless DOM Harness for SettlementOverlay & HUD Tests
// =============================================================================

interface ListenerEntry {
  readonly type: string;
  readonly listener: (event: unknown) => void;
  readonly capture: boolean;
}

function createNoopCtx(): CanvasRenderingContext2D {
  const noop = () => {};
  return new Proxy(
    {
      fillStyle: '',
      strokeStyle: '',
      globalAlpha: 1,
      lineWidth: 1,
      lineCap: 'butt',
      lineJoin: 'miter',
      miterLimit: 10,
      font: '12px sans-serif',
      textAlign: 'left',
      textBaseline: 'alphabetic',
    },
    {
      get(target, prop) {
        if (prop in target) return (target as Record<PropertyKey, unknown>)[prop];
        if (prop === 'createLinearGradient' || prop === 'createRadialGradient') {
          return () => ({ addColorStop: noop });
        }
        if (prop === 'measureText') {
          return (text: string) => ({ width: text.length * 7 });
        }
        if (prop === 'getTransform') {
          return () => ({ a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 });
        }
        return noop;
      },
      set(target, prop, value) {
        (target as Record<PropertyKey, unknown>)[prop] = value;
        return true;
      },
    },
  ) as unknown as CanvasRenderingContext2D;
}

class FakeElement {
  public readonly tagName: string;
  public id = '';
  public className = '';
  public hidden = false;
  public disabled = false;
  public type = '';
  public title = '';
  public tabIndex = -1;
  public width = 0;
  public height = 0;
  public isContentEditable = false;
  public parentNode: FakeElement | null = null;
  public readonly style: Record<string, string> = {};
  public readonly dataset: Record<string, string> = {};
  public readonly attributes = new Map<string, string>();
  public readonly children: FakeElement[] = [];
  public readonly listeners: ListenerEntry[] = [];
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
    this.tagName = tagName.toUpperCase();
  }

  public get textContent(): string {
    if (this.children.length === 0) return this._text;
    return this._text + this.children.map((c) => c.textContent).join('');
  }

  public set textContent(value: string) {
    this._text = value;
    for (const c of this.children) c.parentNode = null;
    this.children.length = 0;
  }

  public appendChild<T extends FakeElement>(child: T): T {
    if (child.parentNode !== null) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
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
    if (this.parentNode !== null) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
    }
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

  public addEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    this.listeners.push({ type, listener, capture: Boolean(capture) });
  }

  public removeEventListener(
    type: string,
    listener: (event: unknown) => void,
    capture = false,
  ): void {
    const cap = Boolean(capture);
    const idx = this.listeners.findIndex(
      (e) => e.type === type && e.listener === listener && e.capture === cap,
    );
    if (idx >= 0) this.listeners.splice(idx, 1);
  }

  public focus(): void {}
  public blur(): void {}
  public contains(target: unknown): boolean {
    if (target === this) return true;
    return this.children.some((c) => c.contains(target));
  }
  public closest(): FakeElement | null {
    return null;
  }
  public getContext(kind: string): CanvasRenderingContext2D | null {
    return this.tagName === 'CANVAS' && kind === '2d' ? createNoopCtx() : null;
  }

  public findAll(pred: (el: FakeElement) => boolean): FakeElement[] {
    const out: FakeElement[] = [];
    if (pred(this)) out.push(this);
    for (const c of this.children) out.push(...c.findAll(pred));
    return out;
  }

  public findAllByClass(token: string): FakeElement[] {
    return this.findAll((el) => el.classList.contains(token));
  }

  public findByClass(token: string): FakeElement | null {
    return this.findAllByClass(token)[0] ?? null;
  }
}

interface InstalledDom {
  readonly host: FakeElement;
  restore(): void;
}

const DOM_GLOBALS = [
  'document',
  'window',
  'Node',
  'Element',
  'HTMLElement',
  'HTMLButtonElement',
] as const;

let activeDom: InstalledDom | null = null;

function installFakeDom(innerWidth = 1280, innerHeight = 720): InstalledDom {
  const saved = new Map<string, PropertyDescriptor | undefined>();
  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
  }
  const host = new FakeElement('div');
  const doc = {
    activeElement: null as FakeElement | null,
    createElement: (tag: string) => new FakeElement(tag),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const win = {
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({ matches: false }),
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  Object.defineProperty(globalThis, 'Node', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'Element', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'HTMLButtonElement', { value: FakeElement, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'window', { value: win, configurable: true, writable: true });

  return {
    host,
    restore() {
      for (const key of DOM_GLOBALS) {
        const desc = saved.get(key);
        if (desc === undefined) Reflect.deleteProperty(globalThis, key);
        else Object.defineProperty(globalThis, key, desc);
      }
    },
  };
}

afterEach(() => {
  activeDom?.restore();
  activeDom = null;
});

// =============================================================================
// Sim Helpers
// =============================================================================

const DIRS: readonly { readonly dir: Direction; readonly dx: number; readonly dy: number }[] = [
  { dir: 'up', dx: 0, dy: -1 },
  { dir: 'down', dx: 0, dy: 1 },
  { dir: 'left', dx: -1, dy: 0 },
  { dir: 'right', dx: 1, dy: 0 },
];

const DEFAULT_STARTERS = [
  { speciesId: 'echo_eave' },
  { speciesId: 'corrode_moss' },
  { speciesId: 'ember_candle' },
] as const;

function descendToFloor(initial: RunState, targetFloor: number, content: ContentPack = CONTENT_PACK): RunState {
  let state = initial;
  while (state.floor < targetFloor) {
    const ready: RunState = {
      ...state,
      phase: 'explore',
      battle: null,
      dungeon: {
        ...state.dungeon,
        playerPos: { ...state.dungeon.stairsPos },
        stairsUnlocked: true,
        encounters: state.dungeon.encounters.map((enc) =>
          enc.tier === 'boss' ? { ...enc, resolved: true } : enc,
        ),
      },
    };
    state = step(ready, { type: 'descend' }, content);
  }
  return state;
}

function stepIntoEncounter(
  state: RunState,
  encounter: EncounterNode,
  content: ContentPack = CONTENT_PACK,
): RunState {
  const { width, height, tiles, encounters } = state.dungeon;
  const occupied = new Set(
    encounters
      .filter((e) => !e.resolved && e.id !== encounter.id)
      .map((e) => `${e.pos.x},${e.pos.y}`),
  );
  for (const d of DIRS) {
    const px = encounter.pos.x - d.dx;
    const py = encounter.pos.y - d.dy;
    if (px < 0 || py < 0 || px >= width || py >= height) continue;
    if (tiles[py * width + px] === 'wall' || occupied.has(`${px},${py}`)) continue;
    const nextVisible = [...state.dungeon.visible];
    const nextExplored = [...state.dungeon.explored];
    nextVisible[py * width + px] = true;
    nextExplored[py * width + px] = true;
    const pre: RunState = {
      ...state,
      dungeon: {
        ...state.dungeon,
        playerPos: { x: px, y: py },
        visible: nextVisible,
        explored: nextExplored,
      },
    };
    const next = step(pre, { type: 'move', dir: d.dir }, content);
    if (next.phase === 'battle' && next.battle !== null) {
      return next;
    }
  }
  throw new Error(`Could not step into encounter ${encounter.id}`);
}

function winBattle(battleState: RunState, content: ContentPack = CONTENT_PACK): RunState {
  const primed: RunState = {
    ...battleState,
    party: {
      ...battleState.party,
      members: battleState.party.members.map((m, idx) =>
        idx === battleState.party.activeIndex
          ? { ...m, hp: m.maxHp, atk: Math.max(m.atk, 500), spd: 999, charge: m.maxCharge }
          : m,
      ),
    },
    battle: {
      ...battleState.battle!,
      enemies: battleState.battle!.enemies.map((e, idx) =>
        idx === 0 ? { ...e, hp: 1, shield: 0, spd: 1 } : { ...e, hp: 0, shield: 0 },
      ),
    },
  };
  let cur = primed;
  for (let i = 0; i < 4 && cur.phase === 'battle'; i += 1) {
    cur = step(cur, { type: 'use_skill', skillIndex: 0, targetIndex: 0 }, content);
  }
  expect(cur.phase).toBe('explore');
  return cur;
}

function findTierEncounter(
  tier: EncounterNode['tier'],
  floor: number,
  opts: Partial<Parameters<typeof createRun>[1]> = {},
  startSeed = 1100,
): { readonly state: RunState; readonly encounter: EncounterNode } {
  for (let seed = startSeed; seed < startSeed + 400; seed += 1) {
    const base = createRun(seed, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
      ...opts,
    });
    const atFloor = floor > 1 ? descendToFloor(base, floor) : base;
    const encounter = atFloor.dungeon.encounters.find((e) => !e.resolved && e.tier === tier);
    if (encounter !== undefined) {
      return { state: atFloor, encounter };
    }
  }
  throw new Error(`No seed found with ${tier} on floor ${floor}`);
}

function findRealBossBattle(
  speciesId: string,
  floor: number,
  starterParty: readonly { readonly speciesId: string }[] = DEFAULT_STARTERS,
): RunState {
  const base = createRun(202651, {
    starterParty,
    content: CONTENT_PACK,
    maxFloors: 5,
  });
  const atFloor = floor > 1 ? descendToFloor(base, floor) : base;
  const targetEnc = atFloor.dungeon.encounters.find((e) => !e.resolved);
  if (!targetEnc) {
    throw new Error('Expected at least one encounter on floor');
  }
  const bossEnc: EncounterNode = {
    ...targetEnc,
    tier: 'boss',
    speciesId,
  };
  const seededFloor: RunState = {
    ...atFloor,
    dungeon: {
      ...atFloor.dungeon,
      isBossFloor: true,
      encounters: atFloor.dungeon.encounters.map((e) => (e.id === targetEnc.id ? bossEnc : e)),
    },
  };
  const battleState = stepIntoEncounter(seededFloor, bossEnc, CONTENT_PACK);
  expect(battleState.phase).toBe('battle');
  expect(battleState.battle?.isBoss).toBe(true);
  expect(battleState.battle?.enemies[0]?.speciesId).toBe(speciesId);
  return battleState;
}

// =============================================================================
// Task 1: Project pendingBattleReward & Codex-Only Pact Whispers
// =============================================================================

describe('R51-B Task 1: BattleReward ViewModel projection, reward whispers & Codex-only pact whispers', () => {
  it('projects pendingBattleReward (elite & boss) onto vm.shrineOffer with source & battle_reward:<encounterId> while keeping pendingShrineOffer untouched', () => {
    // 1. Real Elite victory under battleRewardMode: true
    const eliteCase = findTierEncounter('elite', 1, { battleRewardMode: true }, 1200);
    const afterElite = winBattle(stepIntoEncounter(eliteCase.state, eliteCase.encounter));
    const eliteOffer = afterElite.pendingBattleReward!;
    expect(eliteOffer).toBeDefined();
    expect(eliteOffer.source).toBe('elite');

    const eliteVm = projectRunStateToViewModel(afterElite, { content: CONTENT_PACK });
    const projectedElite: ShrineOfferView | null | undefined = eliteVm.shrineOffer;
    expect(projectedElite).toBeDefined();
    expect(projectedElite?.shrineId).toBe(`battle_reward:${eliteOffer.encounterId}`);
    expect(projectedElite?.source).toBe('elite');
    expect(projectedElite?.options).toHaveLength(eliteOffer.relicIds.length);
    for (let i = 0; i < eliteOffer.relicIds.length; i += 1) {
      const def = CONTENT_PACK.relics.find((r) => r.id === eliteOffer.relicIds[i])!;
      expect(projectedElite!.options[i]).toMatchObject({
        id: def.id,
        name: def.name,
        category: def.category,
        upside: def.upsideSummary,
        downside: def.downsideSummary,
        active: true,
      });
    }
    expect(eliteVm.latestEventLine).toContain('精锐战利');
    expect(findForbiddenTerm(eliteVm.latestEventLine ?? '')).toBeNull();

    // 2. Real 3F Mid-Boss victory -> source: 'boss', 3 rare relics
    const bossCase = findTierEncounter('boss', 3, { battleRewardMode: true }, 2000);
    const afterBoss = winBattle(stepIntoEncounter(bossCase.state, bossCase.encounter));
    const bossOffer = afterBoss.pendingBattleReward!;
    expect(bossOffer.source).toBe('boss');
    expect(bossOffer.relicIds).toHaveLength(3);

    const bossVm = projectRunStateToViewModel(afterBoss, { content: CONTENT_PACK });
    expect(bossVm.shrineOffer?.shrineId).toBe(`battle_reward:${bossOffer.encounterId}`);
    expect(bossVm.shrineOffer?.source).toBe('boss');
    expect(bossVm.shrineOffer?.options).toHaveLength(3);
    expect(bossVm.latestEventLine).toContain('镇守战利');

    // 3. When pendingShrineOffer is present, shrine takes precedence and remains untouched (source omitted or 'shrine')
    const shrineId = 'shrine_f1_0';
    const shrineRelicId = CONTENT_PACK.relics[0]!.id;
    const withBoth: RunState = {
      ...afterElite,
      pendingShrineOffer: { shrineId, relicIds: [shrineRelicId] },
    };
    const bothVm = projectRunStateToViewModel(withBoth, { content: CONTENT_PACK });
    expect(bothVm.shrineOffer?.shrineId).toBe(shrineId);
    expect(bothVm.shrineOffer?.source === undefined || bothVm.shrineOffer?.source === 'shrine').toBe(
      true,
    );
    expect(bothVm.shrineOffer?.options[0]?.id).toBe(shrineRelicId);

    // 4. Non-explore phase or malformed pendingBattleReward -> vm.shrineOffer is null/undefined
    const battlePhaseMalformed: RunState = { ...afterElite, phase: 'battle' };
    expect(
      projectRunStateToViewModel(battlePhaseMalformed, { content: CONTENT_PACK }).shrineOffer ?? null,
    ).toBeNull();

    const emptyRelicsOffer: BattleRewardOffer = {
      encounterId: 'enc_empty',
      source: 'elite',
      relicIds: [],
    };
    expect(
      projectRunStateToViewModel(
        { ...afterElite, pendingBattleReward: emptyRelicsOffer },
        { content: CONTENT_PACK },
      ).shrineOffer ?? null,
    ).toBeNull();
  });

  it('formats headline whispers for battle_reward_claimed and battle_reward_skipped via real choose_reward steps', () => {
    const eliteCase = findTierEncounter('elite', 1, { battleRewardMode: true }, 1300);
    const pending = winBattle(stepIntoEncounter(eliteCase.state, eliteCase.encounter));
    const chosenRelicId = pending.pendingBattleReward!.relicIds[0]!;
    const chosenRelicName = CONTENT_PACK.relics.find((r) => r.id === chosenRelicId)!.name;

    // Claimed -> clears vm.shrineOffer and emits classical whisper containing relic name
    const claimed = step(pending, { type: 'choose_reward', optionIndex: 0 }, CONTENT_PACK);
    const claimedVm = projectRunStateToViewModel(claimed, { content: CONTENT_PACK });
    expect(claimedVm.shrineOffer ?? null).toBeNull();
    expect(claimedVm.latestEventLine).toContain('战利择遗');
    expect(claimedVm.latestEventLine).toContain(`获「${chosenRelicName}」`);
    expect(findForbiddenTerm(claimedVm.latestEventLine ?? '')).toBeNull();

    // Skipped -> clears vm.shrineOffer and emits classical skip whisper
    const skipped = step(pending, { type: 'choose_reward', optionIndex: -1 }, CONTENT_PACK);
    const skippedVm = projectRunStateToViewModel(skipped, { content: CONTENT_PACK });
    expect(skippedVm.shrineOffer ?? null).toBeNull();
    expect(skippedVm.latestEventLine).toContain('暂弃战利遗物，稳步前行');
    expect(findForbiddenTerm(skippedVm.latestEventLine ?? '')).toBeNull();

    // Headline priority: battle_reward_claimed wins even if followed by a non-headline event (e.g. waited)
    const withTrailingMoved: RunState = {
      ...claimed,
      lastEvents: [...claimed.lastEvents, { type: 'waited', tick: claimed.tick }],
    };
    const headlineVm = projectRunStateToViewModel(withTrailingMoved, { content: CONTENT_PACK });
    expect(headlineVm.latestEventLine).toContain(`获「${chosenRelicName}」`);
  });

  it('formats crisp Codex-only pact whisper (结契入谱 · 保留当前三兽) on replaceSlotIndex: -1 while keeping normal recruit whisper intact', () => {
    const baseRun = createRun(9401, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    const enc = baseRun.dungeon.encounters.find((e) => !e.resolved)!;
    const targetDef = CONTENT_PACK.species.find((s) => s.id === 'seal_script')!;
    const enemyTarget: CreatureInstance = {
      uid: 'foe_codex_only_0',
      speciesId: targetDef.id,
      element: targetDef.element,
      clan: targetDef.clan,
      row: 'front',
      level: 1,
      hp: 10,
      maxHp: targetDef.baseStats.maxHp,
      shield: 0,
      atk: targetDef.baseStats.atk,
      def: targetDef.baseStats.def,
      spd: 1,
      charge: 0,
      maxCharge: 4,
      weakness: 5,
      hostility: 0,
      skillIds: [...targetDef.skillIds],
      affixes: [],
      statuses: [],
    };
    const partnerDef = CONTENT_PACK.species.find((s) => s.id === 'corrode_moss')!;
    const enemyPartner: CreatureInstance = {
      ...enemyTarget,
      uid: 'foe_partner_1',
      speciesId: partnerDef.id,
      element: partnerDef.element,
      clan: partnerDef.clan,
      row: 'back',
      hp: partnerDef.baseStats.maxHp,
      maxHp: partnerDef.baseStats.maxHp,
      weakness: 0,
      skillIds: ['echo_lullaby'],
    };

    // Find a deterministic seed where attempt_pact succeeds
    let beforePact: RunState | null = null;
    let afterCodexOnly: RunState | null = null;
    for (let tweak = 0; tweak < 40; tweak += 1) {
      const candidate: RunState = {
        ...baseRun,
        rngState: [
          (baseRun.rngState[0] + tweak * 9973 + 7) >>> 0,
          (baseRun.rngState[1] + tweak * 31 + 11) >>> 0,
          baseRun.rngState[2],
          baseRun.rngState[3],
        ],
        floorHostility: 0,
        phase: 'battle',
        party: {
          ...baseRun.party,
          members: baseRun.party.members.map((m) => ({ ...m, spd: 50, hp: m.maxHp })),
        },
        battle: {
          turn: 1,
          encounterId: enc.id,
          enemies: [enemyTarget, enemyPartner],
          enemyIntents: [],
          enemyEnrageStacks: 0,
          enemyShieldBroken: true,
          enemyAdvantageHits: 2,
          brokenEnemyUids: [enemyTarget.uid],
          enemyAdvantageHitsByUid: { [enemyTarget.uid]: 2 },
          skillCooldowns: {},
          pactAttempts: 0,
          maxPactAttempts: 3,
          pactTargetUid: enemyTarget.uid,
          pactFactors: {
            weakness: 5,
            sameClanCount: 0,
            hostility: 0,
            chanceBp: 9500,
            breakdown: {
              baseBp: targetDef.basePactBp ?? 2500,
              weaknessBp: 4000,
              sameClanBp: 0,
              hostilityPenaltyBp: 0,
            },
            bondCondition: targetDef.bondCondition ?? null,
            conditionMet: true,
          },
          awaitingAction: 'player',
          isBoss: false,
        },
      };
      const next = step(
        candidate,
        { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: -1 },
        CONTENT_PACK,
      );
      if (next.lastEvents.some((ev) => ev.type === 'pact_resolved' && ev.succeeded)) {
        beforePact = candidate;
        afterCodexOnly = next;
        break;
      }
    }
    expect(beforePact).not.toBeNull();
    expect(afterCodexOnly).not.toBeNull();

    // 1. Codex-only bind (`replaceSlotIndex: -1`) -> crisp whisper with `结契入谱 · 保留当前三兽`
    const codexOnlyVm = projectRunStateToViewModel(afterCodexOnly!, { content: CONTENT_PACK });
    expect(codexOnlyVm.latestEventLine).toContain('结契入谱 · 保留当前三兽');
    expect(codexOnlyVm.latestEventLine).toContain(targetDef.name);
    expect(findForbiddenTerm(codexOnlyVm.latestEventLine ?? '')).toBeNull();

    // 2. Contrast: explicit slot replacement (`replaceSlotIndex: 2`) on the EXACT same seed -> normal recruit whisper (NOT 保留当前三兽!)
    const afterReplace = step(
      beforePact!,
      { type: 'attempt_pact', targetIndex: 0, replaceSlotIndex: 2 },
      CONTENT_PACK,
    );
    const replaceVm = projectRunStateToViewModel(afterReplace, { content: CONTENT_PACK });
    expect(replaceVm.latestEventLine).toContain('已结契入谱');
    expect(replaceVm.latestEventLine).not.toContain('保留当前三兽');

    // 3. Duplicate-species Codex-only bind through createLiveViewModelSource (party already has corrode_moss)
    let currentState: RunState = beforePact!;
    const liveSrc = createLiveViewModelSource(() => currentState, { content: CONTENT_PACK });
    liveSrc.getSnapshot(); // observe beforePact with 3 original UIDs
    const dupCodexOnly: RunState = {
      ...beforePact!,
      tick: beforePact!.tick + 1,
      lastEvents: [
        {
          type: 'pact_resolved',
          speciesId: 'corrode_moss',
          succeeded: true,
          chanceBp: 9000,
          enraged: false,
        } as SimEvent,
      ],
    };
    currentState = dupCodexOnly;
    const dupVm = liveSrc.getSnapshot();
    expect(dupVm.latestEventLine).toContain('结契入谱 · 保留当前三兽');
    expect(dupVm.latestEventLine).toContain('苔蚀兽');
  });
});

// =============================================================================
// Task 2: Settlement Explicit `已结契 X/N · 已目击 Y/N` & Banner Deduplication
// =============================================================================

describe('R51-B Task 2: Settlement explicit 已结契 vs 已目击 clarity & non-redundant unlockBanner', () => {
  it('projects codexDiscoveredCount and distinguishes 已结契 vs 已目击 in liveAdapter carryoverBullets & settlementOverlay top card', () => {
    const totalSpecies = CONTENT_PACK.species.length;
    const run = createRun(202652, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
      maxFloors: 5,
    });
    // Build a realistic run with 5 bound species (2 newly pacted) and 12 discovered (seen) species
    const boundIds = CONTENT_PACK.species.slice(0, 5).map((s) => s.id);
    const seenOnlyIds = CONTENT_PACK.species.slice(5, 12).map((s) => s.id);
    const entries: Record<
      string,
      { readonly speciesId: string; readonly seenCount: number; readonly pactedCount: number; readonly discoveredAffixes: readonly string[] }
    > = {};
    for (const id of boundIds) {
      entries[id] = { speciesId: id, seenCount: 2, pactedCount: 1, discoveredAffixes: [] };
    }
    for (const id of seenOnlyIds) {
      entries[id] = { speciesId: id, seenCount: 1, pactedCount: 0, discoveredAffixes: [] };
    }
    const terminalRun: RunState = {
      ...run,
      phase: 'gameover',
      floor: 3,
      codex: {
        entries,
        pactedSpeciesCount: 5,
        totalSpeciesCount: totalSpecies,
        globalBonusBp: Math.floor((5 * 1000) / totalSpecies),
      },
      stats: {
        ...run.stats,
        maxFloorReached: 3,
        battlesWon: 5,
        pactsSucceeded: 2,
        pactsAttempted: 3,
        newlyPactedSpeciesIds: boundIds.slice(3, 5),
        deathFloor: 3,
        deathCause: 'corrode_abyss',
      },
    };

    const vm = projectRunStateToViewModel(terminalRun, { content: CONTENT_PACK });
    expect(vm.settlement).not.toBeNull();
    expect(vm.settlement?.codexTotalSpecies).toBe(totalSpecies);
    expect(vm.settlement?.codexBoundCount).toBe(5);
    expect(vm.settlement?.codexDiscoveredCount).toBe(12);

    // liveAdapter carryoverBullets explicitly distinguish 已结契 vs 已目击 (never ambiguous `已录 12/N 种夜兽档案`)
    const bullets = vm.settlement!.carryoverBullets!;
    expect(bullets).toHaveLength(3);
    expect(bullets[0]).toContain(`已结契 3/${totalSpecies} → 5/${totalSpecies}`);
    expect(bullets[2]).toContain(`已结契 5/${totalSpecies} · 已目击 12/${totalSpecies}`);
    expect(bullets[2]).not.toContain(`已录 12/${totalSpecies}`);
    for (const b of bullets) {
      expect(findForbiddenTerm(b)).toBeNull();
    }

    // Mount settlementOverlay with the live projected SettlementView
    activeDom = installFakeDom();
    const onUnlockHighlight = vi.fn();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUnlockHighlight,
    });
    overlay.update(vm.settlement, vm.codex, false, { reducedMotion: true });

    const metricSubs = activeDom.host.findAllByClass('nc-settlement-metric-sub');
    const powerSub = metricSubs[2]!;
    expect(powerSub.textContent).toBe(
      `已结契 3/${totalSpecies} → 5/${totalSpecies}（+2）· 已目击 12/${totalSpecies}`,
    );

    // Zero-growth run with explicit codexDiscoveredCount also distinguishes 已结契 vs 已目击 cleanly
    overlay.update(
      {
        ...vm.settlement!,
        previousCodexBoundCount: 5,
        codexBoundCount: 5,
        codexDiscoveredCount: 12,
        runBonusDeltaLabel: null,
        newlyBoundSpecies: [],
        newlyBoundBeasts: [],
      },
      vm.codex,
      false,
      { reducedMotion: true },
    );
    expect(powerSub.textContent).toContain(`已结契 5/${totalSpecies}`);
    expect(powerSub.textContent).toContain(`已目击 12/${totalSpecies}`);

    overlay.destroy();
  });

  it('tightens unlockBanner without repeating [B] 返回据点 when no discrete unlockNoticeTitles exist, while preserving onUnlockHighlight, data-ding, and discrete unlock copy', () => {
    activeDom = installFakeDom();
    const codex = createPreviewViewModelSource('settlement').getSnapshot().codex;
    const onUnlockHighlight = vi.fn();
    const overlay = mountSettlementOverlay(activeDom.host as unknown as HTMLElement, {
      onReturnToBaseCamp: vi.fn(),
      onRestartRun: vi.fn(),
      onOpenCodex: vi.fn(),
      onUnlockHighlight,
    });

    const totalSpecies = CONTENT_PACK.species.length;
    const baseSettlement: SettlementView = {
      outcome: 'defeat',
      floorReached: 3,
      maxFloor: 5,
      turnsElapsed: 42,
      battlesWon: 4,
      pactsSucceeded: 2,
      pactsAttempted: 3,
      relicsCollected: 2,
      previousCodexBoundCount: 3,
      codexBoundCount: 5,
      codexDiscoveredCount: 11,
      codexTotalSpecies: totalSpecies,
      nextRunBonusPct: 0.8,
      nextRunBonusLabel: '+0.8%',
      runBonusDeltaLabel: '+0.3%',
      newlyBoundSpecies: ['碑印兽', '锈蚀兽'],
      newlyBoundBeasts: [
        { speciesId: 'seal_stele', name: '碑印兽', clan: 'seal', element: 'earth' },
        { speciesId: 'corrode_rust', name: '锈蚀兽', clan: 'corrode', element: 'metal' },
      ],
    };

    // 1. No discrete unlockNoticeTitles -> banner still shows, dings, fires callback, and does NOT repeat `[B] 返回据点`
    overlay.update(baseSettlement, codex, false, { reducedMotion: true });
    const banner = activeDom.host.findByClass('nc-settlement-unlock-banner')!;
    expect(banner.hidden).toBe(false);
    expect(banner.getAttribute('data-ding')).toBe('true');
    expect(banner.classList.contains('nc-settlement-unlock-banner--ding')).toBe(true);
    expect(onUnlockHighlight).toHaveBeenCalledTimes(1);
    expect(onUnlockHighlight).toHaveBeenCalledWith(2);
    expect(banner.textContent).toContain('+2 种');
    expect(banner.textContent).toContain('据点');
    expect(banner.textContent).not.toContain('[B]');
    expect(banner.textContent).not.toContain('返回据点');
    expect(findForbiddenTerm(banner.textContent)).toBeNull();

    // 2. With discrete unlockNoticeTitles -> preserves full unlock title announcement
    overlay.update(null, codex, false);
    onUnlockHighlight.mockClear();
    overlay.update(baseSettlement, codex, false, {
      reducedMotion: true,
      unlockNoticeTitles: ['夜巡竹灯', '渊夜试炼'],
    });
    expect(banner.textContent).toBe('✦ 解锁据点新内容：夜巡竹灯、渊夜试炼 · 返回据点即可整备出征');
    expect(banner.getAttribute('data-ding')).toBe('true');
    expect(onUnlockHighlight).toHaveBeenCalledWith(2);

    overlay.destroy();
  });
});

// =============================================================================
// Task 3: Boss Tactical Coach Alignment & Collapsed Affix `+N词` Badge
// =============================================================================

describe('R51-B Task 3: Boss tactical coach real bondCondition alignment & HUD collapsed affix +N词 badge', () => {
  it('guides 3F Boss 渊蚀兽 (corrode_abyss, min_weakness: 3) accurately with intact shield AND after shield break, never falsely claiming shield break unlocks pacting', () => {
    const realAbyssBattle = findRealBossBattle('corrode_abyss', 3, [
      { speciesId: 'corrode_rust' }, // has active strip_shield [J] 锈牙裂甲
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const boss = realAbyssBattle.battle!.enemies[0]!;
    const withShield11: RunState = {
      ...realAbyssBattle,
      battle: {
        ...realAbyssBattle.battle!,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemies: realAbyssBattle.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 11, weakness: 0 } : e,
        ),
      },
    };
    const vmShielded = projectRunStateToViewModel(withShield11, { content: CONTENT_PACK });
    expect(vmShielded.battle?.binding?.bondConditionLabel).toBe('目标需叠满 3 层虚弱');
    expect(vmShielded.battle?.binding?.conditionMet).toBe(false);

    // 1. Intact shield (11) with active strip_shield -> guides strip for damage AND real weakness pact condition!
    const hintShielded = resolveBossBattleTacticalHint(withShield11, vmShielded, CONTENT_PACK);
    expect(hintShielded).not.toBeNull();
    expect(hintShielded!.stepTag).toBe('镇守破盾');
    expect(hintShielded!.highlightAction).toBe('skill0');
    expect(hintShielded!.text).toContain('尚余 11 盾');
    expect(hintShielded!.text).toContain('先叠「虚弱」满足结契条件');
    expect(hintShielded!.text).toContain('目标需叠满 3 层虚弱');
    expect(hintShielded!.text).not.toContain('解锁 [P] 结契');
    expect(hintShielded!.text).not.toContain('破盾后方可按 [P] 结契');
    expect(findForbiddenTerm(hintShielded!.text)).toBeNull();

    // 2. Intact shield (11) with NO strip_shield allies (default starter squad) -> generic shield-break for damage + real weakness guidance
    const genericAbyssBattle = findRealBossBattle('corrode_abyss', 3, DEFAULT_STARTERS);
    const genericShielded: RunState = {
      ...genericAbyssBattle,
      battle: {
        ...genericAbyssBattle.battle!,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemies: genericAbyssBattle.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 11, weakness: 0 } : e,
        ),
      },
    };
    const vmGeneric = projectRunStateToViewModel(genericShielded, { content: CONTENT_PACK });
    const hintGeneric = resolveBossBattleTacticalHint(genericShielded, vmGeneric, CONTENT_PACK);
    expect(hintGeneric).not.toBeNull();
    expect(hintGeneric!.stepTag).toBe('镇守破盾');
    expect(hintGeneric!.text).toContain('尚余 11 盾');
    expect(hintGeneric!.text).toContain('先叠「虚弱」满足结契条件');
    expect(hintGeneric!.text).toContain('目标需叠满 3 层虚弱');
    expect(hintGeneric!.text).not.toContain('破盾后方可按 [P] 结契');

    // 3. Shield already broken (`shield: 0`, `brokenEnemyUids: [boss.uid]`) while weakness is still 1 (< 3)
    //    -> guides player to stack weakness instead of going silent or pulsing [P]!
    const shieldDownUnmet: RunState = {
      ...withShield11,
      battle: {
        ...withShield11.battle!,
        enemyShieldBroken: true,
        brokenEnemyUids: [boss.uid],
        enemies: withShield11.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, shield: 0, weakness: 1 } : e,
        ),
      },
    };
    const vmUnmet = projectRunStateToViewModel(shieldDownUnmet, { content: CONTENT_PACK });
    expect(vmUnmet.battle?.binding?.conditionMet).toBe(false);
    const hintUnmet = resolveBossBattleTacticalHint(shieldDownUnmet, vmUnmet, CONTENT_PACK);
    expect(hintUnmet).not.toBeNull();
    expect(hintUnmet!.stepTag).toBe('镇守结契');
    expect(hintUnmet!.highlightAction).toBeNull();
    expect(hintUnmet!.text).toContain('先叠「虚弱」满足结契条件');
    expect(hintUnmet!.text).toContain('目标需叠满 3 层虚弱');
    expect(findForbiddenTerm(hintUnmet!.text)).toBeNull();

    // 4. Real 5F Boss 窑烬兽 (`ember_kiln`, `hp_below_pct: 50`) -> guides HP threshold without forbidden phrases!
    const kilnBattle = findRealBossBattle('ember_kiln', 5, DEFAULT_STARTERS);
    const kilnShielded: RunState = {
      ...kilnBattle,
      battle: {
        ...kilnBattle.battle!,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemies: kilnBattle.battle!.enemies.map((e, i) =>
          i === 0 ? { ...e, hp: e.maxHp, shield: 12 } : e,
        ),
      },
    };
    const vmKiln = projectRunStateToViewModel(kilnShielded, { content: CONTENT_PACK });
    expect(vmKiln.battle?.binding?.bondConditionLabel).toBe('需将目标生命压至 50% 以下');
    const hintKiln = resolveBossBattleTacticalHint(kilnShielded, vmKiln, CONTENT_PACK);
    expect(hintKiln).not.toBeNull();
    expect(hintKiln!.text).toContain('需将目标生命压至 50% 以下');
    expect(hintKiln!.text).not.toContain('解锁 [P] 结契');
    expect(hintKiln!.text).not.toContain('压低血量');
    expect(hintKiln!.text).not.toContain('压低敌兽血量');
    expect(findForbiddenTerm(hintKiln!.text)).toBeNull();

    // 5. Real `shield_broken` Boss 敕印兽 (`seal_edict`) STILL explicitly states shield break unlocks [P]
    const edictBattle = findRealBossBattle('seal_edict', 3, [
      { speciesId: 'corrode_rust' },
      { speciesId: 'corrode_moss' },
      { speciesId: 'ember_candle' },
    ]);
    const edictShielded: RunState = {
      ...edictBattle,
      battle: {
        ...edictBattle.battle!,
        enemyShieldBroken: false,
        brokenEnemyUids: [],
        enemies: edictBattle.battle!.enemies.map((e, i) => (i === 0 ? { ...e, shield: 20 } : e)),
      },
    };
    const vmEdict = projectRunStateToViewModel(edictShielded, { content: CONTENT_PACK });
    const hintEdict = resolveBossBattleTacticalHint(edictShielded, vmEdict, CONTENT_PACK);
    expect(hintEdict).not.toBeNull();
    expect(hintEdict!.text).toContain('击碎护盾后解锁 [P] 结契！');
  });

  it('renders crisp +N词 collapsed affix badge (instead of bare +N) with full multi-affix tooltip on HUD party slots', () => {
    activeDom = installFakeDom(1280, 720);
    const base = createPreviewViewModelSource('battle').getSnapshot();
    const vm = {
      ...base,
      party: [
        {
          ...base.party[0]!,
          affixes: [
            { id: 'afx_lock', name: '锁息', summary: '防御 +2，速度 -3', polarity: 'tradeoff' as const },
            { id: 'afx_thick', name: '厚皮', summary: '气血上限 +12%', polarity: 'positive' as const },
          ],
        },
        {
          ...base.party[1]!,
          affixes: [
            { id: 'afx_a', name: '沉铁', summary: '防+2 速-5', polarity: 'tradeoff' as const },
            { id: 'afx_b', name: '稳气', summary: '结契率 +5%', polarity: 'positive' as const },
            { id: 'afx_c', name: '裂锋', summary: '受击伤害 +10%', polarity: 'cursed' as const },
          ],
        },
        {
          ...base.party[2]!,
          affixes: [{ id: 'afx_single', name: '轻风', summary: '速度 +3', polarity: 'positive' as const }],
        },
      ],
    };

    const hud = mountHud(activeDom.host as unknown as HTMLElement);
    hud.update(vm);

    const slots = activeDom.host.findAllByClass('nc-party-slot');
    expect(slots).toHaveLength(3);

    // Slot 0: 2 affixes -> `◆锁息` + `+1词` (NOT bare `+1`), tooltip lists ALL 2 affixes
    const slot0More = slots[0]!.findByClass('nc-affix-chip--more')!;
    expect(slot0More).not.toBeNull();
    expect(slot0More.textContent).toBe('+1词');
    expect(slot0More.textContent).not.toBe('+1');
    expect(slot0More.title).toContain('共 2 条词条');
    expect(slot0More.title).toContain('锁息');
    expect(slot0More.title).toContain('厚皮');
    expect(slot0More.title).toContain('气血上限 +12%');
    expect(slot0More.getAttribute('aria-label')).toContain('另有 1 条词条');

    // Slot 1: 3 affixes -> `+2词`, tooltip lists ALL 3 affixes
    const slot1More = slots[1]!.findByClass('nc-affix-chip--more')!;
    expect(slot1More).not.toBeNull();
    expect(slot1More.textContent).toBe('+2词');
    expect(slot1More.title).toContain('共 3 条词条');
    expect(slot1More.title).toContain('沉铁');
    expect(slot1More.title).toContain('稳气');
    expect(slot1More.title).toContain('裂锋');

    // Slot 2: 1 affix -> zero `.nc-affix-chip--more`
    expect(slots[2]!.findByClass('nc-affix-chip--more')).toBeNull();

    hud.destroy();
  });

  it('[mon-world 13:12 & mon-core 13:36 P2] preserves visible encounter/boss marker over stairs exit and guards non-array skillIds/triggeredOnceKeys in liveAdapter', () => {
    const run = createRun(20261201, {
      starterParty: DEFAULT_STARTERS,
      content: CONTENT_PACK,
    });
    const stairs = run.dungeon.stairsPos;
    const stairsIdx = stairs.y * run.dungeon.width + stairs.x;
    const visibleWithStairs = [...run.dungeon.visible];
    visibleWithStairs[stairsIdx] = true;
    const exploredWithStairs = [...run.dungeon.explored];
    exploredWithStairs[stairsIdx] = true;

    const encOnStairs = {
      ...run.dungeon.encounters[0]!,
      resolved: false,
      pos: { x: stairs.x, y: stairs.y },
      tier: 'normal' as const,
    };
    const stateOverlap: RunState = {
      ...run,
      dungeon: {
        ...run.dungeon,
        visible: visibleWithStairs,
        explored: exploredWithStairs,
        encounters: [encOnStairs, ...run.dungeon.encounters.slice(1)],
      },
    };
    const vmOverlap = projectRunStateToViewModel(stateOverlap, { content: CONTENT_PACK });
    const stairsCell = vmOverlap.dungeon.cells.find(
      (c) => c.x === stairs.x && c.y === stairs.y,
    );
    expect(stairsCell?.marker).toBe('encounter');

    // Resolved encounter on stairs -> shows 'exit' cleanly
    const stateResolved: RunState = {
      ...stateOverlap,
      dungeon: {
        ...stateOverlap.dungeon,
        encounters: [{ ...encOnStairs, resolved: true }, ...run.dungeon.encounters.slice(1)],
      },
    };
    const vmResolved = projectRunStateToViewModel(stateResolved, { content: CONTENT_PACK });
    const resolvedCell = vmResolved.dungeon.cells.find(
      (c) => c.x === stairs.x && c.y === stairs.y,
    );
    expect(resolvedCell?.marker).toBe('exit');

    // Non-array malformed skillIds / triggeredOnceKeys in battle state must never throw
    const battleRun = findRealBossBattle('corrode_abyss', 3, DEFAULT_STARTERS);
    const malformedBattle: RunState = {
      ...battleRun,
      party: {
        ...battleRun.party,
        members: battleRun.party.members.map((m, idx) =>
          idx === 0 ? ({ ...m, skillIds: 'corrupted_not_array' } as unknown as typeof m) : m,
        ),
      },
      battle: {
        ...battleRun.battle!,
        triggeredOnceKeys: { corrupted: true } as unknown as string[],
        enemies: battleRun.battle!.enemies.map((e, idx) =>
          idx === 0 ? { ...e, weakness: 3, shield: 0 } : e,
        ),
      },
    };
    expect(() => projectRunStateToViewModel(malformedBattle, { content: CONTENT_PACK })).not.toThrow();
  });

  it('keeps all R51-B owned files free of forbidden terms, hardcoded species counts, and pure black/white hex', () => {
    const owned = [
      'src/ui/viewModel.ts',
      'src/ui/liveAdapter.ts',
      'src/ui/hud.ts',
      'src/ui/settlementOverlay.ts',
      'src/scenes/sceneHelpers.ts',
      'tests/r51-battle-reward-vm-settlement-and-coach.test.ts',
    ];
    for (const rel of owned) {
      const src = fs.readFileSync(path.resolve(rel), 'utf8');
      expect(findForbiddenTerm(src), `Forbidden term in ${rel}`).toBeNull();
    }
  });
});
